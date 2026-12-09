/**
 * Crypto worker message handler supporting:
 * - 3FSHARE-V1 AES-256-GCM STREAM share encryption (generation-isolated)
 * - Zero-Knowledge File Request ECDH P-256 passphrase-wrapped keypair creation
 */

import { AES_GCM_TAG_BYTES, CRYPTO_FRAME_PLAINTEXT_BYTES } from './constants';
import type { EncryptedManifest } from './types';
import { deriveShareKeys, encryptChunk, encryptManifest, type DerivedShareKeys } from './engine';
import {
  createPassphraseWrappedKeypair,
  type PassphraseWrappedKeypair,
} from './request-e2ee';

export type CryptoWorkerRequest =
  | {
      id: number;
      type: 'init';
      generationId: number;
      urlKey: Uint8Array;
      shareSalt: Uint8Array;
      password?: string;
    }
  | {
      id: number;
      type: 'encryptPart';
      generationId: number;
      shareId: string;
      fileIndex: number;
      startChunkIndex: number;
      totalChunks: number;
      noncePrefix: Uint8Array;
      plaintextPart: ArrayBuffer;
      frameSize?: number;
    }
  | {
      id: number;
      type: 'encryptManifest';
      generationId: number;
      shareId: string;
      manifest: EncryptedManifest;
    }
  | {
      id: number;
      type: 'clear';
      generationId: number;
    }
  | {
      id: number;
      type: 'createRequestKeypair';
      passphrase: string;
    };

export type CryptoWorkerResponse =
  | {
      id: number;
      ok: true;
      type: 'init';
      generationId: number;
      authKeyB64: string;
    }
  | {
      id: number;
      ok: true;
      type: 'encryptPart';
      generationId: number;
      ciphertextPart: ArrayBuffer;
      chunksEncrypted: number;
    }
  | {
      id: number;
      ok: true;
      type: 'encryptManifest';
      generationId: number;
      manifestIvB64: string;
      manifestCiphertextB64: string;
    }
  | {
      id: number;
      ok: true;
      type: 'clear';
      generationId: number;
    }
  | {
      id: number;
      ok: true;
      type: 'createRequestKeypair';
      keypair: PassphraseWrappedKeypair;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

export interface WorkerLikeScope {
  onmessage: ((event: MessageEvent<CryptoWorkerRequest>) => void) | null;
  postMessage(message: CryptoWorkerResponse, transfer?: Transferable[]): void;
}

export function createCryptoWorkerHandler() {
  // Support multiple concurrent or sequential generations keyed by generationId
  // while still enforcing strict per-generation isolation and cleanup.
  const sessions = new Map<
    number,
    {
      derivedKeys: DerivedShareKeys;
      fileKeyCache: Map<number, CryptoKey>;
    }
  >();

  return async function handleMessage(
    msg: CryptoWorkerRequest,
  ): Promise<{ response: CryptoWorkerResponse; transfer?: Transferable[] }> {
    try {
      if (msg.type === 'init') {
        if (!Number.isInteger(msg.generationId) || msg.generationId <= 0) {
          throw new Error('Invalid crypto worker generationId');
        }
        const keys = await deriveShareKeys({
          urlKey: msg.urlKey,
          shareSalt: msg.shareSalt,
          password: msg.password,
        });
        sessions.set(msg.generationId, {
          derivedKeys: keys,
          fileKeyCache: new Map(),
        });
        return {
          response: {
            id: msg.id,
            ok: true,
            type: 'init',
            generationId: msg.generationId,
            authKeyB64: keys.authKeyB64,
          },
        };
      }

      if (msg.type === 'clear') {
        sessions.delete(msg.generationId);
        return {
          response: {
            id: msg.id,
            ok: true,
            type: 'clear',
            generationId: msg.generationId,
          },
        };
      }

      if (msg.type === 'encryptPart') {
        const session = sessions.get(msg.generationId);
        if (!session) {
          throw new Error('Crypto worker session mismatch or uninitialized');
        }
        const frameSize = msg.frameSize ?? CRYPTO_FRAME_PLAINTEXT_BYTES;
        if (
          !Number.isSafeInteger(frameSize) ||
          frameSize <= 0 ||
          frameSize > CRYPTO_FRAME_PLAINTEXT_BYTES
        ) {
          throw new Error('Invalid frameSize');
        }
        if (
          !Number.isInteger(msg.totalChunks) ||
          msg.totalChunks < 1 ||
          !Number.isInteger(msg.startChunkIndex) ||
          msg.startChunkIndex < 0 ||
          msg.startChunkIndex >= msg.totalChunks
        ) {
          throw new Error('Invalid chunk index bounds');
        }

        const input = new Uint8Array(msg.plaintextPart);
        const expectedFrames =
          input.byteLength === 0 ? 1 : Math.ceil(input.byteLength / frameSize);

        if (input.byteLength === 0 && !(msg.startChunkIndex === 0 && msg.totalChunks === 1)) {
          throw new Error('Empty plaintext part is only valid for a 0-byte single-chunk file');
        }
        if (msg.startChunkIndex + expectedFrames > msg.totalChunks) {
          throw new Error('Plaintext part exceeds declared totalChunks');
        }
        const endsAtFinalChunk = msg.startChunkIndex + expectedFrames === msg.totalChunks;
        if (!endsAtFinalChunk && input.byteLength % frameSize !== 0) {
          throw new Error('Non-final plaintext part must be an exact multiple of frameSize');
        }

        let fileKey = session.fileKeyCache.get(msg.fileIndex);
        if (!fileKey) {
          fileKey = await session.derivedKeys.deriveFileKey(msg.fileIndex);
          session.fileKeyCache.set(msg.fileIndex, fileKey);
        }

        const totalCipherLen = input.byteLength + expectedFrames * AES_GCM_TAG_BYTES;
        const combined = new Uint8Array(new ArrayBuffer(totalCipherLen));
        let writePos = 0;

        if (input.byteLength === 0) {
          const ct = await encryptChunk({
            fileKey,
            shareId: msg.shareId,
            fileIndex: msg.fileIndex,
            chunkIndex: 0,
            isLast: true,
            noncePrefix: msg.noncePrefix,
            plaintext: input,
          });
          combined.set(ct, 0);
        } else {
          let offset = 0;
          let idx = msg.startChunkIndex;
          while (offset < input.byteLength) {
            const end = Math.min(offset + frameSize, input.byteLength);
            const slice = input.subarray(offset, end);
            const ct = await encryptChunk({
              fileKey,
              shareId: msg.shareId,
              fileIndex: msg.fileIndex,
              chunkIndex: idx,
              isLast: idx === msg.totalChunks - 1,
              noncePrefix: msg.noncePrefix,
              plaintext: slice,
            });
            combined.set(ct, writePos);
            writePos += ct.byteLength;
            offset = end;
            idx++;
          }
        }

        return {
          response: {
            id: msg.id,
            ok: true,
            type: 'encryptPart',
            generationId: msg.generationId,
            ciphertextPart: combined.buffer,
            chunksEncrypted: expectedFrames,
          },
          transfer: [combined.buffer],
        };
      }

      if (msg.type === 'encryptManifest') {
        const session = sessions.get(msg.generationId);
        if (!session) {
          throw new Error('Crypto worker session mismatch or uninitialized');
        }
        const { manifestIvB64, manifestCiphertextB64 } = await encryptManifest(
          session.derivedKeys.metaKey,
          msg.shareId,
          msg.manifest,
        );
        return {
          response: {
            id: msg.id,
            ok: true,
            type: 'encryptManifest',
            generationId: msg.generationId,
            manifestIvB64,
            manifestCiphertextB64,
          },
        };
      }

      if (msg.type === 'createRequestKeypair') {
        const keypair = await createPassphraseWrappedKeypair(msg.passphrase);
        return {
          response: {
            id: msg.id,
            ok: true,
            type: 'createRequestKeypair',
            keypair,
          },
        };
      }

      throw new Error('Unknown crypto worker message type');
    } catch (err) {
      return {
        response: {
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : 'Crypto worker error',
        },
      };
    }
  };
}
