import { describe, expect, it, vi } from 'vitest';
import type { ShareApiClient } from '../lib/api';
import {
  createCryptoWorkerHandler,
  createDecryptTransformStream,
  decryptManifest,
  deriveShareKeys,
  extractShareKeyFromHash,
  fromBase64Url,
  type CreateShareRequest,
  type FinalizeShareRequest,
} from '../lib/shared-crypto';
import { StreamingUploadSession, type CryptoBackend } from '../lib/upload-orchestrator';

function createLocalCryptoBackend(): CryptoBackend {
  const handler = createCryptoWorkerHandler();
  let nextId = 1;
  return {
    async init(params) {
      const { response } = await handler({
        id: nextId++,
        type: 'init',
        generationId: params.generationId,
        urlKey: params.urlKey,
        shareSalt: params.shareSalt,
        password: params.password,
      });
      if (!response.ok || response.type !== 'init') {
        throw new Error(response.ok ? 'bad init' : response.error);
      }
      return { authKeyB64: response.authKeyB64 };
    },
    async encryptFrame(params) {
      const owned = new Uint8Array(new ArrayBuffer(params.plaintext.byteLength));
      owned.set(params.plaintext);
      const { response } = await handler({
        id: nextId++,
        type: 'encryptPart',
        generationId: params.generationId,
        shareId: params.shareId,
        fileIndex: params.fileIndex,
        startChunkIndex: params.chunkIndex,
        totalChunks: params.totalChunks,
        noncePrefix: params.noncePrefix,
        plaintextPart: owned.buffer,
        frameSize: params.frameSize,
      });
      if (!response.ok || response.type !== 'encryptPart') {
        throw new Error(response.ok ? 'bad encrypt' : response.error);
      }
      return new Uint8Array(response.ciphertextPart);
    },
    async encryptManifest(params) {
      const { response } = await handler({
        id: nextId++,
        type: 'encryptManifest',
        generationId: params.generationId,
        shareId: params.shareId,
        manifest: params.manifest,
      });
      if (!response.ok || response.type !== 'encryptManifest') {
        throw new Error(response.ok ? 'bad manifest' : response.error);
      }
      return {
        manifestIvB64: response.manifestIvB64,
        manifestCiphertextB64: response.manifestCiphertextB64,
      };
    },
    async clear(generationId) {
      await handler({ id: nextId++, type: 'clear', generationId });
    },
  };
}

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

describe('StreamingUploadSession — 4-frame batching, decryption compat, Gmail notify=false & abort cleanup', () => {
  it('batches 4 encrypted frames per R2 multipart part, decrypts cleanly, never leaks urlKey, and enforces notifyRecipients=false for Gmail', async () => {
    const uploadedParts = new Map<number, Uint8Array>();
    let capturedCreate: CreateShareRequest | null = null;
    let capturedFinalize: FinalizeShareRequest | null = null;

    const mockApi = {
      createShare: vi.fn(async (payload: CreateShareRequest) => {
        capturedCreate = payload;
        return {
          shareId: 'shareStream00001',
          expiresAt: 1797465600,
          files: payload.files.map((f) => ({
            fileId: `f_test_${f.fileIndex}`,
            fileIndex: f.fileIndex,
            uploadId: `up_${f.fileIndex}`,
          })),
        };
      }),
      uploadPart: vi.fn(
        async (params: {
          partNumber: number;
          ciphertext: Uint8Array<ArrayBuffer>;
        }) => {
          uploadedParts.set(params.partNumber, new Uint8Array(params.ciphertext));
          return { partNumber: params.partNumber, etag: `"etag-${params.partNumber}"` };
        },
      ),
      finalizeShare: vi.fn(async (_shareId: string, payload: FinalizeShareRequest) => {
        capturedFinalize = payload;
        return {
          id: 'shareStream00001',
          status: 'active',
          expiresAt: 1797465600,
          notifiedCount: 0,
          notifyFailedCount: 0,
        };
      }),
      deleteShare: vi.fn(async () => ({ id: 'shareStream00001', status: 'abandoned', deleted: true })),
    };

    const frameSize = 64;
    const totalPlaintext = 64 * 5 + 17; // 6 frames -> 2 multipart parts (4 frames + 2 frames)
    const originalPlaintext = new Uint8Array(totalPlaintext).map((_, i) => (i * 19 + 7) & 0xff);

    const session = new StreamingUploadSession({
      api: mockApi as unknown as ShareApiClient,
      crypto: createLocalCryptoBackend(),
      generationId: 1,
      frameSize,
      framesPerPart: 4,
      retryDelayMs: () => 1,
    });

    await session.start({
      source: 'gmail',
      accessMode: 'email_otp',
      recipients: ['sub@vendor.com'],
      expiresInSeconds: 7 * 86400,
      maxDownloads: null,
      notifyOnDownload: true,
      // Even if someone tried to enable emailLinkDirectly on gmail source, orchestrator must force false!
      emailLinkDirectly: true,
      directNotifyEmails: ['sub@vendor.com'],
      files: [
        {
          index: 0,
          name: 'drawing-set.pdf',
          mimeType: 'application/pdf',
          plaintextSize: totalPlaintext,
        },
      ],
    });

    let completed = null;
    for (let chunkIndex = 0; chunkIndex < 6; chunkIndex++) {
      const start = chunkIndex * frameSize;
      const end = Math.min(start + frameSize, totalPlaintext);
      completed = await session.pushFrame({
        fileIndex: 0,
        chunkIndex,
        isLast: chunkIndex === 5,
        plaintext: originalPlaintext.subarray(start, end),
      });
    }

    expect(completed).not.toBeNull();
    expect(mockApi.uploadPart).toHaveBeenCalledTimes(2); // 4 frames + 2 frames
    expect(mockApi.deleteShare).not.toHaveBeenCalled();

    // Verify Gmail source enforced notifyRecipients.enabled === false
    expect(capturedFinalize!.notifyRecipients).toEqual({ enabled: false });

    // Verify urlKey fragment never appeared in create or finalize payloads
    const urlFragment = new URL(completed!.shareUrl).hash.slice(1);
    expect(urlFragment).toHaveLength(43);
    expect(JSON.stringify(capturedCreate)).not.toContain(urlFragment);
    expect(JSON.stringify(capturedFinalize)).not.toContain(urlFragment);

    // End-to-end decrypt the concatenated R2 multipart ciphertext using canonical share URL key!
    const urlKey = extractShareKeyFromHash(new URL(completed!.shareUrl).hash)!;
    const shareSalt = fromBase64Url(capturedCreate!.shareSaltB64);
    const keys = await deriveShareKeys({ urlKey, shareSalt });

    const manifest = await decryptManifest(
      keys.metaKey,
      completed!.shareId,
      capturedFinalize!.manifestIvB64,
      capturedFinalize!.manifestCiphertextB64,
    );
    expect(manifest.files[0]!.name).toBe('drawing-set.pdf');
    expect(manifest.files[0]!.plaintextSize).toBe(totalPlaintext);

    const p1 = uploadedParts.get(1)!;
    const p2 = uploadedParts.get(2)!;
    const fullCiphertext = new Uint8Array(p1.byteLength + p2.byteLength);
    fullCiphertext.set(p1, 0);
    fullCiphertext.set(p2, p1.byteLength);

    const fileKey0 = await keys.deriveFileKey(0);
    const decrypted = await collectStream(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(fullCiphertext);
          c.close();
        },
      }).pipeThrough(
        createDecryptTransformStream({
          fileKey: fileKey0,
          shareId: completed!.shareId,
          fileIndex: 0,
          noncePrefix: fromBase64Url(manifest.files[0]!.noncePrefixB64),
          chunkCount: manifest.files[0]!.chunkCount,
          expectedPlaintextSize: totalPlaintext,
          frameSize,
        }),
      ),
    );
    expect(decrypted).toEqual(originalPlaintext);
  });

  it('calls DELETE /api/shares/:shareId cleanly when cancelled mid-upload', async () => {
    const deleteShare = vi.fn(async () => ({
      id: 'shareCancel00001',
      status: 'abandoned',
      deleted: true,
    }));

    const mockApi = {
      createShare: vi.fn(async () => ({
        shareId: 'shareCancel00001',
        expiresAt: 1797465600,
        files: [{ fileId: 'f_cancel_0', fileIndex: 0, uploadId: 'up_0' }],
      })),
      uploadPart: vi.fn(async () => ({ partNumber: 1, etag: '"e1"' })),
      finalizeShare: vi.fn(),
      deleteShare,
    };

    const session = new StreamingUploadSession({
      api: mockApi as unknown as ShareApiClient,
      crypto: createLocalCryptoBackend(),
      generationId: 2,
      frameSize: 64,
      framesPerPart: 4,
    });

    await session.start({
      source: 'gmail',
      accessMode: 'unprotected',
      expiresInSeconds: 86400,
      maxDownloads: null,
      notifyOnDownload: false,
      files: [{ index: 0, name: 'large.zip', mimeType: 'application/zip', plaintextSize: 256 }],
    });

    // Push 1 of 4 frames, then cancel
    await session.pushFrame({
      fileIndex: 0,
      chunkIndex: 0,
      isLast: false,
      plaintext: new Uint8Array(64),
    });

    await session.cancel();
    expect(deleteShare).toHaveBeenCalledTimes(1);
    expect(deleteShare).toHaveBeenCalledWith('shareCancel00001');
  });
});
