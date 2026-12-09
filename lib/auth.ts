import { API_BASE_URL } from './config';
import { toBase64Url, type AuthUser } from './shared-crypto';

const SESSION_KEY = 'threef_auth_session';
const LOCAL_KEY = 'threef_auth_local';
const ACCESS_TOKEN_REFRESH_BUFFER_MS = 60_000; // refresh 60s before expiry

export interface StoredSessionAuth {
  accessToken: string;
  expiresAtMs: number;
}

export interface StoredLocalAuth {
  refreshToken: string;
  user: AuthUser;
}

export interface AuthStateSnapshot {
  authenticated: boolean;
  user: AuthUser | null;
}

export interface StorageAreaLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface IdentityAdapter {
  getRedirectURL(path?: string): string;
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
}

export interface AuthManagerDeps {
  apiBaseUrl?: string;
  sessionStorage: StorageAreaLike;
  localStorage: StorageAreaLike;
  identity: IdentityAdapter;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  onAuthChanged?: (state: AuthStateSnapshot) => void;
}

export class AuthRequiredError extends Error {
  constructor(message = 'Please sign in with your 3F Google account') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function pkceChallengeS256(codeVerifier: string): Promise<string> {
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toBase64Url(new Uint8Array(digest));
}

export async function generatePkceParams(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}> {
  const codeVerifier = randomBase64Url(48); // 64 base64url chars
  const codeChallenge = await pkceChallengeS256(codeVerifier);
  const state = randomBase64Url(32); // 43 base64url chars
  return { codeVerifier, codeChallenge, state };
}

/**
 * Constant-time equality comparison for OAuth state verification.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

interface TokenEndpointResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: AuthUser;
  error?: string;
}

/**
 * Sole custodian of extension OAuth tokens inside the Background Service Worker.
 * Access tokens live in memory-only session storage; single-use rotating refresh tokens
 * live in local storage and are strictly serialized via a single-flight mutex.
 */
export class AuthManager {
  private readonly apiBaseUrl: string;
  private readonly sessionStorage: StorageAreaLike;
  private readonly localStorage: StorageAreaLike;
  private readonly identity: IdentityAdapter;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;
  private readonly onAuthChanged?: (state: AuthStateSnapshot) => void;

  private inFlightRefresh: Promise<string> | null = null;
  private inFlightLogin: Promise<AuthUser> | null = null;

  constructor(deps: AuthManagerDeps) {
    this.apiBaseUrl = (deps.apiBaseUrl ?? API_BASE_URL).replace(/\/$/, '');
    this.sessionStorage = deps.sessionStorage;
    this.localStorage = deps.localStorage;
    this.identity = deps.identity;
    this.fetchFn = deps.fetchFn ?? ((input, init) => fetch(input, init));
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.onAuthChanged = deps.onAuthChanged;
  }

  private async readSession(): Promise<StoredSessionAuth | null> {
    const res = await this.sessionStorage.get(SESSION_KEY);
    const val = res[SESSION_KEY] as StoredSessionAuth | undefined;
    if (!val || typeof val.accessToken !== 'string' || typeof val.expiresAtMs !== 'number') {
      return null;
    }
    return val;
  }

  private async readLocal(): Promise<StoredLocalAuth | null> {
    const res = await this.localStorage.get(LOCAL_KEY);
    const val = res[LOCAL_KEY] as StoredLocalAuth | undefined;
    if (!val || typeof val.refreshToken !== 'string' || !val.user) {
      return null;
    }
    return val;
  }

  private async persistTokens(data: TokenEndpointResponse): Promise<void> {
    const expiresAtMs = this.nowMs() + Math.max(0, data.expiresIn) * 1000;
    await Promise.all([
      this.sessionStorage.set({
        [SESSION_KEY]: {
          accessToken: data.accessToken,
          expiresAtMs,
        } satisfies StoredSessionAuth,
      }),
      this.localStorage.set({
        [LOCAL_KEY]: {
          refreshToken: data.refreshToken,
          user: data.user,
        } satisfies StoredLocalAuth,
      }),
    ]);
    this.onAuthChanged?.({ authenticated: true, user: data.user });
  }

  async clearTokens(): Promise<void> {
    await Promise.all([
      this.sessionStorage.remove(SESSION_KEY),
      this.localStorage.remove(LOCAL_KEY),
    ]);
    this.onAuthChanged?.({ authenticated: false, user: null });
  }

  async getAuthState(): Promise<AuthStateSnapshot> {
    const [session, local] = await Promise.all([this.readSession(), this.readLocal()]);
    if (local?.user && (session?.accessToken || local.refreshToken)) {
      return { authenticated: true, user: local.user };
    }
    return { authenticated: false, user: null };
  }

  async loginInteractive(): Promise<AuthUser> {
    if (this.inFlightLogin) {
      return this.inFlightLogin;
    }
    const promise = this.performInteractiveLogin().finally(() => {
      if (this.inFlightLogin === promise) {
        this.inFlightLogin = null;
      }
    });
    this.inFlightLogin = promise;
    return promise;
  }

  private async performInteractiveLogin(): Promise<AuthUser> {
    const { codeVerifier, codeChallenge, state } = await generatePkceParams();
    const redirectUri = this.identity.getRedirectURL('callback');

    const authUrl = new URL(`${this.apiBaseUrl}/api/auth/extension/login`);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('redirect_uri', redirectUri);

    const callbackUrlRaw = await this.identity.launchWebAuthFlow({
      url: authUrl.toString(),
      interactive: true,
    });
    if (!callbackUrlRaw) {
      throw new Error('Sign-in was cancelled.');
    }

    const callbackUrl = new URL(callbackUrlRaw);
    const error = callbackUrl.searchParams.get('error');
    if (error) {
      throw new Error(`Sign-in failed: ${error}`);
    }

    const code = callbackUrl.searchParams.get('code');
    const returnedState = callbackUrl.searchParams.get('state');
    if (!code || !returnedState || !constantTimeEqual(state, returnedState)) {
      throw new Error('Invalid OAuth callback state.');
    }

    const tokenRes = await this.fetchFn(`${this.apiBaseUrl}/api/auth/extension/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      }),
    });

    const body = (await tokenRes.json().catch(() => ({}))) as Partial<TokenEndpointResponse>;
    if (!tokenRes.ok || !body.accessToken || !body.refreshToken || !body.user) {
      throw new Error(body.error || `Authentication failed (${tokenRes.status})`);
    }

    await this.persistTokens(body as TokenEndpointResponse);
    return body.user;
  }

  async getValidAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh) {
      const session = await this.readSession();
      if (session && session.expiresAtMs - ACCESS_TOKEN_REFRESH_BUFFER_MS > this.nowMs()) {
        return session.accessToken;
      }
    }
    return this.refreshAccessToken();
  }

  /**
   * Single-flight mutex ensures concurrent callers never race and double-spend
   * the single-use rotating refresh token.
   */
  async refreshAccessToken(): Promise<string> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }
    const promise = this.executeRefresh().finally(() => {
      if (this.inFlightRefresh === promise) {
        this.inFlightRefresh = null;
      }
    });
    this.inFlightRefresh = promise;
    return promise;
  }

  private async executeRefresh(): Promise<string> {
    const local = await this.readLocal();
    if (!local?.refreshToken) {
      await this.clearTokens();
      throw new AuthRequiredError();
    }

    const res = await this.fetchFn(`${this.apiBaseUrl}/api/auth/extension/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: local.refreshToken,
      }),
    });

    const body = (await res.json().catch(() => ({}))) as Partial<TokenEndpointResponse>;
    if (res.status === 401 || res.status === 403) {
      await this.clearTokens();
      throw new AuthRequiredError(body.error || 'Session expired. Please sign in again.');
    }
    if (!res.ok || !body.accessToken || !body.refreshToken || !body.user) {
      throw new Error(body.error || `Failed to refresh session (${res.status})`);
    }

    await this.persistTokens(body as TokenEndpointResponse);
    return body.accessToken;
  }

  async signOut(): Promise<void> {
    const [session, local] = await Promise.all([this.readSession(), this.readLocal()]);

    // Best-effort remote logout and refresh token revocation
    const ops: Promise<unknown>[] = [];
    if (session?.accessToken) {
      ops.push(
        this.fetchFn(`${this.apiBaseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${session.accessToken}` },
        }).catch(() => undefined),
      );
    }
    if (local?.refreshToken) {
      ops.push(
        this.fetchFn(`${this.apiBaseUrl}/api/auth/extension/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: local.refreshToken }),
        }).catch(() => undefined),
      );
    }
    await Promise.allSettled(ops);
    await this.clearTokens();
  }
}

export function createChromeAuthManager(
  onAuthChanged?: (state: AuthStateSnapshot) => void,
): AuthManager {
  return new AuthManager({
    sessionStorage: chrome.storage.session,
    localStorage: chrome.storage.local,
    identity: {
      getRedirectURL: (path) => chrome.identity.getRedirectURL(path),
      launchWebAuthFlow: (details) => chrome.identity.launchWebAuthFlow(details),
    },
    onAuthChanged,
  });
}
