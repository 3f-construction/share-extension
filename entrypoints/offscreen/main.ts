import { base64ToBytes, bytesToBase64 } from '../../lib/config';
import {
  OFFSCREEN_TARGET,
  type OffscreenCryptoRequest,
  type OffscreenCryptoResponse,
} from '../../lib/messages';
import {
  fromBase64Url,
  type CryptoWorkerRequest,
  type CryptoWorkerResponse,
} from '../../lib/shared-crypto';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WorkerReqWithoutId = DistributiveOmit<CryptoWorkerRequest, 'id'>;

class OffscreenWorkerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (res: CryptoWorkerResponse) => void; reject: (err: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL('./crypto.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<CryptoWorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        entry.reject(new Error(msg.error));
      }
    };
    this.worker.onerror = (err) => {
      const error = new Error(err.message || 'Crypto worker encountered an error');
      for (const entry of this.pending.values()) {
        entry.reject(error);
      }
      this.pending.clear();
    };
  }

  send(req: WorkerReqWithoutId, transfer: Transferable[] = []): Promise<CryptoWorkerResponse> {
    const id = this.nextId++;
    const full = { ...req, id } as CryptoWorkerRequest;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage(full, transfer);
    });
  }
}

const workerClient = new OffscreenWorkerClient();

async function handleOffscreenRequest(
  msg: OffscreenCryptoRequest,
): Promise<OffscreenCryptoResponse> {
  try {
    if (msg.op === 'init') {
      const res = await workerClient.send({
        type: 'init',
        generationId: msg.generationId,
        urlKey: fromBase64Url(msg.urlKeyB64),
        shareSalt: fromBase64Url(msg.shareSaltB64),
        password: msg.password,
      });
      if (!res.ok || res.type !== 'init') {
        return { ok: false, error: 'Failed to initialize encryption keys' };
      }
      return { ok: true, op: 'init', authKeyB64: res.authKeyB64 };
    }

    if (msg.op === 'encryptFrame') {
      const plaintext = base64ToBytes(msg.plaintextB64);
      const res = await workerClient.send(
        {
          type: 'encryptPart',
          generationId: msg.generationId,
          shareId: msg.shareId,
          fileIndex: msg.fileIndex,
          startChunkIndex: msg.chunkIndex,
          totalChunks: msg.totalChunks,
          noncePrefix: fromBase64Url(msg.noncePrefixB64),
          plaintextPart: plaintext.buffer,
          frameSize: msg.frameSize,
        },
        [plaintext.buffer],
      );
      if (!res.ok || res.type !== 'encryptPart') {
        return { ok: false, error: 'Failed to encrypt file frame' };
      }
      return {
        ok: true,
        op: 'encryptFrame',
        ciphertextB64: bytesToBase64(new Uint8Array(res.ciphertextPart)),
      };
    }

    if (msg.op === 'encryptManifest') {
      const res = await workerClient.send({
        type: 'encryptManifest',
        generationId: msg.generationId,
        shareId: msg.shareId,
        manifest: msg.manifest,
      });
      if (!res.ok || res.type !== 'encryptManifest') {
        return { ok: false, error: 'Failed to encrypt manifest' };
      }
      return {
        ok: true,
        op: 'encryptManifest',
        manifestIvB64: res.manifestIvB64,
        manifestCiphertextB64: res.manifestCiphertextB64,
      };
    }

    if (msg.op === 'clear') {
      await workerClient.send({
        type: 'clear',
        generationId: msg.generationId,
      });
      return { ok: true, op: 'clear' };
    }

    if (msg.op === 'createRequestKeypair') {
      const res = await workerClient.send({
        type: 'createRequestKeypair',
        passphrase: msg.passphrase,
      });
      if (!res.ok || res.type !== 'createRequestKeypair') {
        return { ok: false, error: 'Failed to generate zero-knowledge keypair' };
      }
      return { ok: true, op: 'createRequestKeypair', keypair: res.keypair };
    }

    return { ok: false, error: 'Unsupported offscreen crypto operation' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Offscreen crypto error',
    };
  }
}

chrome.runtime.onMessage.addListener((rawMsg: unknown, _sender, sendResponse) => {
  const msg = rawMsg as Partial<OffscreenCryptoRequest> | undefined;
  if (!msg || msg.target !== OFFSCREEN_TARGET) {
    return false;
  }
  void handleOffscreenRequest(msg as OffscreenCryptoRequest).then(sendResponse);
  return true;
});
