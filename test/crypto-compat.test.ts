import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createCryptoWorkerHandler,
  createDecryptTransformStream,
  createPassphraseWrappedKeypair,
  decryptManifest,
  deriveShareKeys,
  encryptChunk,
  encryptManifest,
  encryptRequestManifest,
  fromBase64Url,
  generateNoncePrefix,
  generateShareKey,
  generateShareSalt,
  toBase64Url,
  toHex,
  unlockRequestSubmission,
  wrapFileKeyForRequester,
  type EncryptedManifest,
  type EncryptedRequestManifest,
} from '../lib/shared-crypto';

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const owned = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  owned.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', owned);
  return toHex(new Uint8Array(digest));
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

function streamFromBytes(bytes: Uint8Array, packetSize: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + packetSize, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}

describe('3FSHARE-V1 crypto compatibility against share repo golden vectors', () => {
  it('matches every deterministic vector in test/fixtures/crypto-vectors.json (including 600k PBKDF2)', async () => {
    const vectors = JSON.parse(
      readFileSync(resolve(process.cwd(), 'test/fixtures/crypto-vectors.json'), 'utf8'),
    ) as {
      shareId: string;
      urlKeyB64: string;
      shareSaltB64: string;
      noncePrefixB64: string;
      manifestIvB64: string;
      manifest: EncryptedManifest;
      unprotected: {
        authKeyB64: string;
        manifestCiphertextB64: string;
        frame0PlaintextB64: string;
        frame0CiphertextB64: string;
        frame1PlaintextB64: string;
        frame1CiphertextB64: string;
        fullStreamCiphertextB64: string;
        zeroByteFileCiphertextB64: string;
      };
      passwordProtected600k: {
        password: string;
        pbkdf2Iterations: number;
        authKeyB64: string;
        authVerifierHashHex: string;
        manifestCiphertextB64: string;
        singleFramePlaintextB64: string;
        singleFrameCiphertextB64: string;
      };
    };

    const urlKey = fromBase64Url(vectors.urlKeyB64);
    const shareSalt = fromBase64Url(vectors.shareSaltB64);
    const noncePrefix = fromBase64Url(vectors.noncePrefixB64);
    const manifestIv = fromBase64Url(vectors.manifestIvB64);

    // 1. Unprotected vectors
    const unprot = await deriveShareKeys({ urlKey, shareSalt });
    expect(unprot.authKeyB64).toBe(vectors.unprotected.authKeyB64);

    const encManifest = await encryptManifest(
      unprot.metaKey,
      vectors.shareId,
      vectors.manifest,
      manifestIv,
    );
    expect(encManifest.manifestCiphertextB64).toBe(vectors.unprotected.manifestCiphertextB64);

    const decManifest = await decryptManifest(
      unprot.metaKey,
      vectors.shareId,
      vectors.manifestIvB64,
      vectors.unprotected.manifestCiphertextB64,
    );
    expect(decManifest).toEqual(vectors.manifest);

    const fileKey0 = await unprot.deriveFileKey(0);
    const pt0 = fromBase64Url(vectors.unprotected.frame0PlaintextB64);
    const pt1 = fromBase64Url(vectors.unprotected.frame1PlaintextB64);

    const c0 = await encryptChunk({
      fileKey: fileKey0,
      shareId: vectors.shareId,
      fileIndex: 0,
      chunkIndex: 0,
      isLast: false,
      noncePrefix,
      plaintext: pt0,
    });
    expect(toBase64Url(c0)).toBe(vectors.unprotected.frame0CiphertextB64);

    const c1 = await encryptChunk({
      fileKey: fileKey0,
      shareId: vectors.shareId,
      fileIndex: 0,
      chunkIndex: 1,
      isLast: true,
      noncePrefix,
      plaintext: pt1,
    });
    expect(toBase64Url(c1)).toBe(vectors.unprotected.frame1CiphertextB64);

    // Full concatenated stream decrypt
    const fullDecrypted = await collectStream(
      streamFromBytes(fromBase64Url(vectors.unprotected.fullStreamCiphertextB64), 11).pipeThrough(
        createDecryptTransformStream({
          fileKey: fileKey0,
          shareId: vectors.shareId,
          fileIndex: 0,
          noncePrefix,
          chunkCount: vectors.manifest.files[0]!.chunkCount,
          expectedPlaintextSize: vectors.manifest.files[0]!.plaintextSize,
          frameSize: vectors.manifest.frameSize,
        }),
      ),
    );
    const expectedCombined = new Uint8Array(pt0.byteLength + pt1.byteLength);
    expectedCombined.set(pt0, 0);
    expectedCombined.set(pt1, pt0.byteLength);
    expect(fullDecrypted).toEqual(expectedCombined);

    // Zero-byte vector
    const zeroDec = await collectStream(
      streamFromBytes(fromBase64Url(vectors.unprotected.zeroByteFileCiphertextB64), 5).pipeThrough(
        createDecryptTransformStream({
          fileKey: fileKey0,
          shareId: vectors.shareId,
          fileIndex: 0,
          noncePrefix,
          chunkCount: 1,
          expectedPlaintextSize: 0,
          frameSize: vectors.manifest.frameSize,
        }),
      ),
    );
    expect(zeroDec.byteLength).toBe(0);

    // 2. Production 600,000-iteration PBKDF2 vector
    const pwd = await deriveShareKeys({
      urlKey,
      shareSalt,
      password: vectors.passwordProtected600k.password,
    });
    expect(pwd.authKeyB64).toBe(vectors.passwordProtected600k.authKeyB64);
    expect(await sha256Hex(pwd.authKeyBytes)).toBe(
      vectors.passwordProtected600k.authVerifierHashHex,
    );

    const pwdManifest = await decryptManifest(
      pwd.metaKey,
      vectors.shareId,
      vectors.manifestIvB64,
      vectors.passwordProtected600k.manifestCiphertextB64,
    );
    expect(pwdManifest).toEqual(vectors.manifest);

    const pwdFileKey = await pwd.deriveFileKey(0);
    const p0 = await encryptChunk({
      fileKey: pwdFileKey,
      shareId: vectors.shareId,
      fileIndex: 0,
      chunkIndex: 0,
      isLast: true,
      noncePrefix,
      plaintext: fromBase64Url(vectors.passwordProtected600k.singleFramePlaintextB64),
    });
    expect(toBase64Url(p0)).toBe(vectors.passwordProtected600k.singleFrameCiphertextB64);
  });

  it('supports Zero-Knowledge File Request ECDH P-256 keypair wrap/unlock round-trip', async () => {
    const requestId = 'reqVector00001';
    const passphrase = 'steel-beam-concrete-anchor';
    const keypair = await createPassphraseWrappedKeypair(passphrase);

    // Public JWK must NEVER include private key parameter "d"
    const pubObj = JSON.parse(keypair.publicKeyJwk) as Record<string, unknown>;
    expect(pubObj.kty).toBe('EC');
    expect(pubObj.crv).toBe('P-256');
    expect('d' in pubObj).toBe(false);

    const urlKey = generateShareKey();
    const shareSalt = generateShareSalt();
    const wrapped = await wrapFileKeyForRequester({
      requesterPublicKeyJwk: keypair.publicKeyJwk,
      urlKey,
      requestId,
    });

    const uploadKeys = await deriveShareKeys({ urlKey, shareSalt });
    const reqManifest: EncryptedRequestManifest = {
      version: 1,
      submitterName: 'Subcontractor Co',
      fileDescription: 'Signed COI',
      createdAt: '2026-12-09T00:00:00Z',
      frameSize: 64,
      files: [
        {
          index: 0,
          id: 'rf_01',
          name: 'coi.pdf',
          mimeType: 'application/pdf',
          plaintextSize: 12,
          ciphertextSize: 28,
          chunkCount: 1,
          noncePrefixB64: toBase64Url(generateNoncePrefix()),
        },
      ],
    };
    const encReqManifest = await encryptRequestManifest(uploadKeys.metaKey, requestId, reqManifest);

    const unlocked = await unlockRequestSubmission({
      passphrase,
      requestId,
      wrappedPrivateKeyB64: keypair.wrappedPrivateKeyB64,
      privateKeyIvB64: keypair.privateKeyIvB64,
      passphraseSaltB64: keypair.passphraseSaltB64,
      ephemeralPublicKeyJwk: wrapped.ephemeralPublicKeyJwk,
      wrappedFileKeyB64: wrapped.wrappedFileKeyB64,
      wrappedFileKeyIvB64: wrapped.wrappedFileKeyIvB64,
      shareSaltB64: toBase64Url(shareSalt),
      manifestIvB64: encReqManifest.manifestIvB64,
      manifestCiphertextB64: encReqManifest.manifestCiphertextB64,
    });
    expect(unlocked.manifest).toEqual(reqManifest);

    await expect(
      unlockRequestSubmission({
        passphrase: 'wrong-passphrase',
        requestId,
        wrappedPrivateKeyB64: keypair.wrappedPrivateKeyB64,
        privateKeyIvB64: keypair.privateKeyIvB64,
        passphraseSaltB64: keypair.passphraseSaltB64,
        ephemeralPublicKeyJwk: wrapped.ephemeralPublicKeyJwk,
        wrappedFileKeyB64: wrapped.wrappedFileKeyB64,
        wrappedFileKeyIvB64: wrapped.wrappedFileKeyIvB64,
        shareSaltB64: toBase64Url(shareSalt),
        manifestIvB64: encReqManifest.manifestIvB64,
        manifestCiphertextB64: encReqManifest.manifestCiphertextB64,
      }),
    ).rejects.toThrow(/Incorrect passphrase/);
  });

  it('isolates crypto worker sessions and clears keys cleanly', async () => {
    const handler = createCryptoWorkerHandler();
    const urlKey = generateShareKey();
    const shareSalt = generateShareSalt();
    const noncePrefix = generateNoncePrefix();

    const init = await handler({
      id: 1,
      type: 'init',
      generationId: 10,
      urlKey,
      shareSalt,
    });
    expect(init.response.ok).toBe(true);

    const clear = await handler({ id: 2, type: 'clear', generationId: 10 });
    expect(clear.response.ok).toBe(true);

    const afterClear = await handler({
      id: 3,
      type: 'encryptPart',
      generationId: 10,
      shareId: 'shareCleared001',
      fileIndex: 0,
      startChunkIndex: 0,
      totalChunks: 1,
      noncePrefix,
      plaintextPart: new Uint8Array([1, 2, 3]).buffer,
      frameSize: 32,
    });
    expect(afterClear.response.ok).toBe(false);
  });
});
