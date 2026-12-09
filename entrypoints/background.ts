import { ShareApiClient } from '../lib/api';
import { AuthRequiredError, createChromeAuthManager, type AuthStateSnapshot } from '../lib/auth';
import { base64ToBytes, bytesToBase64 } from '../lib/config';
import {
  OFFSCREEN_TARGET,
  UPLOAD_PORT_NAME,
  type ActivityPayload,
  type BackgroundRequest,
  type BackgroundResponse,
  type BroadcastEvent,
  type OffscreenCryptoRequest,
  type OffscreenCryptoResponse,
  type UploadPortClientMessage,
  type UploadPortServerMessage,
} from '../lib/messages';
import {
  toBase64Url,
  type EncryptedManifest,
  type PassphraseWrappedKeypair,
} from '../lib/shared-crypto';
import { StreamingUploadSession, type CryptoBackend } from '../lib/upload-orchestrator';

const RECENT_SHARE_URLS_SESSION_KEY = 'threef_recent_share_urls';
const MAX_CACHED_SHARE_URLS = 50;

let creatingOffscreen: Promise<void> | null = null;
let nextGenerationId = 1;

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL('/offscreen.html');

  if ('getContexts' in chrome.runtime) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) {
      return;
    }
  }

  if (creatingOffscreen) {
    return creatingOffscreen;
  }

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: offscreenUrl,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification:
        'Run non-blocking 4 MiB AES-256-GCM STREAM encryption and 600k PBKDF2 key derivation in a Web Worker.',
    })
    .catch((err) => {
      // Ignore if another call already created the single offscreen document
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('single offscreen document')) {
        throw err;
      }
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  return creatingOffscreen;
}

async function sendOffscreenRequest(
  req: OffscreenCryptoRequest,
): Promise<OffscreenCryptoResponse> {
  await ensureOffscreenDocument();
  const res = (await chrome.runtime.sendMessage(req)) as OffscreenCryptoResponse | undefined;
  if (!res) {
    return { ok: false, error: 'Crypto worker did not respond' };
  }
  return res;
}

class OffscreenCryptoBackend implements CryptoBackend {
  async init(params: {
    generationId: number;
    urlKey: Uint8Array;
    shareSalt: Uint8Array;
    password?: string;
  }): Promise<{ authKeyB64: string }> {
    const res = await sendOffscreenRequest({
      target: OFFSCREEN_TARGET,
      op: 'init',
      generationId: params.generationId,
      urlKeyB64: toBase64Url(params.urlKey),
      shareSaltB64: toBase64Url(params.shareSalt),
      password: params.password,
    });
    if (!res.ok || res.op !== 'init') {
      throw new Error(res.ok ? 'Unexpected init response' : res.error);
    }
    return { authKeyB64: res.authKeyB64 };
  }

  async encryptFrame(params: {
    generationId: number;
    shareId: string;
    fileIndex: number;
    chunkIndex: number;
    totalChunks: number;
    noncePrefix: Uint8Array;
    plaintext: Uint8Array;
    frameSize?: number;
  }): Promise<Uint8Array<ArrayBuffer>> {
    const res = await sendOffscreenRequest({
      target: OFFSCREEN_TARGET,
      op: 'encryptFrame',
      generationId: params.generationId,
      shareId: params.shareId,
      fileIndex: params.fileIndex,
      chunkIndex: params.chunkIndex,
      totalChunks: params.totalChunks,
      noncePrefixB64: toBase64Url(params.noncePrefix),
      plaintextB64: bytesToBase64(params.plaintext),
      frameSize: params.frameSize,
    });
    if (!res.ok || res.op !== 'encryptFrame') {
      throw new Error(res.ok ? 'Unexpected encryptFrame response' : res.error);
    }
    return base64ToBytes(res.ciphertextB64);
  }

  async encryptManifest(params: {
    generationId: number;
    shareId: string;
    manifest: EncryptedManifest;
  }): Promise<{ manifestIvB64: string; manifestCiphertextB64: string }> {
    const res = await sendOffscreenRequest({
      target: OFFSCREEN_TARGET,
      op: 'encryptManifest',
      generationId: params.generationId,
      shareId: params.shareId,
      manifest: params.manifest,
    });
    if (!res.ok || res.op !== 'encryptManifest') {
      throw new Error(res.ok ? 'Unexpected encryptManifest response' : res.error);
    }
    return {
      manifestIvB64: res.manifestIvB64,
      manifestCiphertextB64: res.manifestCiphertextB64,
    };
  }

  async clear(generationId: number): Promise<void> {
    await sendOffscreenRequest({
      target: OFFSCREEN_TARGET,
      op: 'clear',
      generationId,
    }).catch(() => undefined);
  }

  async createRequestKeypair(passphrase: string): Promise<PassphraseWrappedKeypair> {
    const res = await sendOffscreenRequest({
      target: OFFSCREEN_TARGET,
      op: 'createRequestKeypair',
      passphrase,
    });
    if (!res.ok || res.op !== 'createRequestKeypair') {
      throw new Error(res.ok ? 'Unexpected keypair response' : res.error);
    }
    return res.keypair;
  }
}

async function getRecentShareUrls(): Promise<Record<string, string>> {
  const res = await chrome.storage.session.get(RECENT_SHARE_URLS_SESSION_KEY);
  const map = res[RECENT_SHARE_URLS_SESSION_KEY];
  if (map && typeof map === 'object') {
    return map as Record<string, string>;
  }
  return {};
}

async function rememberShareUrl(shareId: string, shareUrl: string): Promise<void> {
  const current = await getRecentShareUrls();
  const entries = Object.entries(current).filter(([id]) => id !== shareId);
  entries.unshift([shareId, shareUrl]);
  const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHED_SHARE_URLS));
  await chrome.storage.session.set({ [RECENT_SHARE_URLS_SESSION_KEY]: trimmed });
}

async function forgetShareUrl(shareId: string): Promise<void> {
  const current = await getRecentShareUrls();
  if (shareId in current) {
    delete current[shareId];
    await chrome.storage.session.set({ [RECENT_SHARE_URLS_SESSION_KEY]: current });
  }
}

export default defineBackground(() => {
  const broadcastAuthState = (state: AuthStateSnapshot) => {
    const event: BroadcastEvent = { type: 'AUTH_STATE_CHANGED', state };
    void chrome.runtime.sendMessage(event).catch(() => undefined);
  };

  const auth = createChromeAuthManager(broadcastAuthState);
  const api = new ShareApiClient({ auth });
  const cryptoBackend = new OffscreenCryptoBackend();

  async function handleRpc(req: BackgroundRequest): Promise<BackgroundResponse> {
    try {
      switch (req.type) {
        case 'AUTH_GET_STATE': {
          const state = await auth.getAuthState();
          return { ok: true, data: state };
        }
        case 'AUTH_LOGIN': {
          const user = await auth.loginInteractive();
          return { ok: true, data: { authenticated: true, user } satisfies AuthStateSnapshot };
        }
        case 'AUTH_LOGOUT': {
          await auth.signOut();
          await chrome.storage.session.remove(RECENT_SHARE_URLS_SESSION_KEY).catch(() => undefined);
          return { ok: true, data: { ok: true } };
        }
        case 'API_GET_ME': {
          const me = await api.getMe();
          return { ok: true, data: me };
        }
        case 'API_LIST_ACTIVITY': {
          const limit = req.limit ?? 25;
          const [shares, requests, recentShareUrls] = await Promise.all([
            api.listShares(limit),
            api.listFileRequests(limit),
            getRecentShareUrls(),
          ]);
          return {
            ok: true,
            data: { shares, requests, recentShareUrls } satisfies ActivityPayload,
          };
        }
        case 'API_REVOKE_SHARE': {
          const res = await api.deleteShare(req.shareId);
          await forgetShareUrl(req.shareId);
          return { ok: true, data: res };
        }
        case 'API_REVOKE_REQUEST': {
          const res = await api.revokeFileRequest(req.requestId);
          return { ok: true, data: res };
        }
        case 'API_CREATE_FILE_REQUEST': {
          const { payload } = req;
          let e2eeFields:
            | {
                publicKeyJwk: string;
                wrappedPrivateKeyB64: string;
                privateKeyIvB64: string;
                passphraseSaltB64: string;
              }
            | undefined;

          if (payload.encryptionMode === 'e2ee_passphrase') {
            if (!payload.passphrase || payload.passphrase.trim().length < 6) {
              throw new Error('Passphrase must be at least 6 characters for zero-knowledge requests');
            }
            e2eeFields = await cryptoBackend.createRequestKeypair(payload.passphrase);
          }

          const created = await api.createFileRequest({
            title: payload.title,
            instructions: payload.instructions?.trim() || undefined,
            recipientEmail: payload.recipientEmail?.trim() || undefined,
            sendInviteEmail: Boolean(payload.sendInviteEmail && payload.recipientEmail?.trim()),
            linkExpiresInSeconds: payload.linkExpiresInSeconds,
            retentionDays: payload.retentionDays,
            burnAfterDownload: Boolean(payload.burnAfterDownload),
            notifyOnUpload: payload.notifyOnUpload ?? true,
            encryptionMode: payload.encryptionMode,
            ...e2eeFields,
          });
          return { ok: true, data: created };
        }
        default:
          return { ok: false, error: 'Unknown background request' };
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Request failed',
        authRequired: err instanceof AuthRequiredError,
      };
    }
  }

  chrome.runtime.onMessage.addListener((rawMsg: unknown, _sender, sendResponse) => {
    const msg = rawMsg as Partial<BackgroundRequest & { target?: string }> | undefined;
    // Ignore messages targeted at the offscreen document or broadcast events
    if (!msg || msg.target === OFFSCREEN_TARGET || !msg.type || msg.type === ('AUTH_STATE_CHANGED' as string)) {
      return false;
    }
    void handleRpc(msg as BackgroundRequest).then(sendResponse);
    return true;
  });

  // Persistent streaming upload port — keeps MV3 service worker alive during multi-minute 1 GiB uploads
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== UPLOAD_PORT_NAME) return;

    let disconnected = false;
    const generationId = nextGenerationId++;

    const safePost = (msg: UploadPortServerMessage) => {
      if (disconnected) return;
      try {
        port.postMessage(msg);
      } catch {
        disconnected = true;
      }
    };

    const session = new StreamingUploadSession({
      api,
      crypto: cryptoBackend,
      generationId,
      onProgress: (progress) => {
        safePost({ type: 'progress', progress });
      },
    });

    // Strictly serialize incoming messages on this port so frames never race out of order
    let queue: Promise<void> = Promise.resolve();

    const enqueue = (fn: () => Promise<void>) => {
      queue = queue.then(fn).catch((err) => {
        const message = err instanceof Error ? err.message : 'Upload failed';
        safePost({
          type: 'error',
          error: message,
          authRequired: err instanceof AuthRequiredError,
          cancelled: message === 'Upload cancelled',
        });
      });
    };

    port.onDisconnect.addListener(() => {
      disconnected = true;
      void session.cancel();
    });

    port.onMessage.addListener((rawMsg: unknown) => {
      const msg = rawMsg as UploadPortClientMessage;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'cancel') {
        void session.cancel().then(() => {
          safePost({ type: 'error', error: 'Upload cancelled', cancelled: true });
        });
        return;
      }

      if (msg.type === 'start') {
        enqueue(async () => {
          const { shareId } = await session.start(msg.config);
          safePost({ type: 'ready', shareId });
        });
        return;
      }

      if (msg.type === 'frame') {
        enqueue(async () => {
          const plaintext = base64ToBytes(msg.dataB64);
          const completed = await session.pushFrame({
            fileIndex: msg.fileIndex,
            chunkIndex: msg.chunkIndex,
            isLast: msg.isLast,
            plaintext,
          });
          safePost({
            type: 'frame_ack',
            fileIndex: msg.fileIndex,
            chunkIndex: msg.chunkIndex,
          });
          if (completed) {
            await rememberShareUrl(completed.shareId, completed.shareUrl);
            safePost({ type: 'complete', result: completed });
          }
        });
      }
    });
  });
});
