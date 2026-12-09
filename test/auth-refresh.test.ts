import { describe, expect, it, vi } from 'vitest';
import {
  AuthManager,
  AuthRequiredError,
  constantTimeEqual,
  generatePkceParams,
  pkceChallengeS256,
  type StorageAreaLike,
} from '../lib/auth';
import type { AuthUser } from '../lib/shared-crypto';

function createMemoryStorage(): StorageAreaLike & { store: Map<string, unknown> } {
  const store = new Map<string, unknown>();
  return {
    store,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
      }
    },
  };
}

const sampleUser: AuthUser = {
  id: 'usr_123',
  email: 'drew@3fconstruction.net',
  domain: '3fconstruction.net',
  firstName: 'Drew',
  lastName: 'Friestedt',
};

describe('AuthManager — PKCE S256, single-flight refresh mutex, and revocation', () => {
  it('generates spec-compliant PKCE S256 verifier, challenge, and state', async () => {
    const { codeVerifier, codeChallenge, state } = await generatePkceParams();
    expect(codeVerifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state).toMatch(/^[A-Za-z0-9._~-]{16,128}$/);
    expect(await pkceChallengeS256(codeVerifier)).toBe(codeChallenge);
    expect(constantTimeEqual(state, state)).toBe(true);
    expect(constantTimeEqual(state, `${state}x`)).toBe(false);
  });

  it('completes interactive PKCE login, verifies state, and stores session/local tokens separately', async () => {
    const sessionStorage = createMemoryStorage();
    const localStorage = createMemoryStorage();
    let capturedChallenge = '';
    let capturedRedirect = '';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe('https://share.3fconstruction.net/api/auth/extension/token');
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      expect(body.grant_type).toBe('authorization_code');
      expect(body.code).toBe('auth_code_xyz');
      expect(body.redirect_uri).toBe(capturedRedirect);
      expect(await pkceChallengeS256(body.code_verifier!)).toBe(capturedChallenge);

      return new Response(
        JSON.stringify({
          accessToken: 'acc_initial_token',
          refreshToken: 'ref_initial_token',
          expiresIn: 43200,
          user: sampleUser,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const auth = new AuthManager({
      sessionStorage,
      localStorage,
      fetchFn: fetchMock as unknown as typeof fetch,
      identity: {
        getRedirectURL: (p) => `https://abcdef123456.chromiumapp.org/${p ?? ''}`,
        launchWebAuthFlow: async ({ url }) => {
          const parsed = new URL(url);
          capturedChallenge = parsed.searchParams.get('code_challenge') ?? '';
          capturedRedirect = parsed.searchParams.get('redirect_uri') ?? '';
          const state = parsed.searchParams.get('state') ?? '';
          return `${capturedRedirect}?code=auth_code_xyz&state=${encodeURIComponent(state)}`;
        },
      },
    });

    const user = await auth.loginInteractive();
    expect(user).toEqual(sampleUser);
    expect(await auth.getValidAccessToken()).toBe('acc_initial_token');

    // Verify accessToken is only in session storage and refreshToken is only in local storage
    const sessionRaw = JSON.stringify(Array.from(sessionStorage.store.entries()));
    const localRaw = JSON.stringify(Array.from(localStorage.store.entries()));
    expect(sessionRaw).toContain('acc_initial_token');
    expect(sessionRaw).not.toContain('ref_initial_token');
    expect(localRaw).toContain('ref_initial_token');
    expect(localRaw).not.toContain('acc_initial_token');
  });

  it('rejects OAuth callback with mismatched state', async () => {
    const auth = new AuthManager({
      sessionStorage: createMemoryStorage(),
      localStorage: createMemoryStorage(),
      fetchFn: vi.fn() as unknown as typeof fetch,
      identity: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/callback',
        launchWebAuthFlow: async () =>
          'https://ext.chromiumapp.org/callback?code=abc&state=tampered_state',
      },
    });

    await expect(auth.loginInteractive()).rejects.toThrow(/Invalid OAuth callback state/);
  });

  it('serializes concurrent refreshes through a single-flight mutex without double-spending single-use refresh tokens', async () => {
    const sessionStorage = createMemoryStorage();
    const localStorage = createMemoryStorage();
    let now = 1_000_000;

    // Seed expired access token + valid single-use refresh token
    await sessionStorage.set({
      threef_auth_session: { accessToken: 'acc_expired', expiresAtMs: now - 1000 },
    });
    await localStorage.set({
      threef_auth_local: { refreshToken: 'ref_single_use_1', user: sampleUser },
    });

    const seenRefreshTokens: string[] = [];
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { grant_type: string; refresh_token: string };
      seenRefreshTokens.push(body.refresh_token);
      // Simulate network latency so all 5 concurrent callers overlap
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          accessToken: 'acc_rotated_2',
          refreshToken: 'ref_single_use_2',
          expiresIn: 43200,
          user: sampleUser,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const auth = new AuthManager({
      sessionStorage,
      localStorage,
      fetchFn: fetchMock as unknown as typeof fetch,
      nowMs: () => now,
      identity: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/callback',
        launchWebAuthFlow: async () => undefined,
      },
    });

    // Fire 5 concurrent calls requiring a refreshed token
    const tokens = await Promise.all([
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
    ]);

    expect(tokens).toEqual([
      'acc_rotated_2',
      'acc_rotated_2',
      'acc_rotated_2',
      'acc_rotated_2',
      'acc_rotated_2',
    ]);
    // Exactly ONE token endpoint request must have been issued!
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(seenRefreshTokens).toEqual(['ref_single_use_1']);

    // Verify rotated refresh token was stored
    const storedLocal = (await localStorage.get('threef_auth_local'))[
      'threef_auth_local'
    ] as { refreshToken: string };
    expect(storedLocal.refreshToken).toBe('ref_single_use_2');

    // Subsequent call before expiry should use cached access token without calling fetch
    now += 10_000;
    expect(await auth.getValidAccessToken()).toBe('acc_rotated_2');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('clears stored tokens and throws AuthRequiredError when refresh returns 401', async () => {
    const sessionStorage = createMemoryStorage();
    const localStorage = createMemoryStorage();
    await localStorage.set({
      threef_auth_local: { refreshToken: 'ref_expired', user: sampleUser },
    });

    const auth = new AuthManager({
      sessionStorage,
      localStorage,
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'Invalid or expired refresh token' }), {
            status: 401,
          }),
      ) as unknown as typeof fetch,
      identity: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/callback',
        launchWebAuthFlow: async () => undefined,
      },
    });

    await expect(auth.getValidAccessToken()).rejects.toBeInstanceOf(AuthRequiredError);
    expect(await auth.getAuthState()).toEqual({ authenticated: false, user: null });
    expect(localStorage.store.size).toBe(0);
  });

  it('revokes both access and refresh tokens and clears storage on signOut', async () => {
    const sessionStorage = createMemoryStorage();
    const localStorage = createMemoryStorage();
    await sessionStorage.set({
      threef_auth_session: { accessToken: 'acc_live', expiresAtMs: Date.now() + 60_000 },
    });
    await localStorage.set({
      threef_auth_local: { refreshToken: 'ref_live', user: sampleUser },
    });

    const calls: Array<{ url: string; authHeader: string | null; body: string | null }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        authHeader: headers.get('Authorization'),
        body: init?.body ? String(init.body) : null,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const auth = new AuthManager({
      sessionStorage,
      localStorage,
      fetchFn: fetchMock as unknown as typeof fetch,
      identity: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/callback',
        launchWebAuthFlow: async () => undefined,
      },
    });

    await auth.signOut();

    expect(calls).toContainEqual({
      url: 'https://share.3fconstruction.net/api/auth/logout',
      authHeader: 'Bearer acc_live',
      body: null,
    });
    expect(calls).toContainEqual({
      url: 'https://share.3fconstruction.net/api/auth/extension/revoke',
      authHeader: null,
      body: JSON.stringify({ refresh_token: 'ref_live' }),
    });
    expect(sessionStorage.store.size).toBe(0);
    expect(localStorage.store.size).toBe(0);
  });
});
