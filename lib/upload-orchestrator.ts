import { ApiError, type ShareApiClient } from './api';
import { AuthRequiredError } from './auth';
import { buildCanonicalShareUrl } from './config';
import type {
  UploadCompletePayload,
  UploadProgressPayload,
  UploadStartConfig,
} from './messages';
import {
  CRYPTO_FRAME_PLAINTEXT_BYTES,
  DEFAULT_MAX_SHARE_BYTES,
  FRAMES_PER_MULTIPART_PART,
  MAX_FILES_PER_SHARE,
  computeExpectedChunkCount,
  computeExpectedCiphertextSize,
  generateNoncePrefix,
  generateShareKey,
  generateShareSalt,
  toBase64Url,
  type EncryptedManifest,
  type EncryptedManifestFile,
} from './shared-crypto';

const MAX_PART_RETRIES = 3;
const MAX_FINALIZE_RETRIES = 3;
const MAX_CONCURRENT_UPLOADS = 3;

export interface CryptoBackend {
  init(params: {
    generationId: number;
    urlKey: Uint8Array;
    shareSalt: Uint8Array;
    password?: string;
  }): Promise<{ authKeyB64: string }>;
  encryptFrame(params: {
    generationId: number;
    shareId: string;
    fileIndex: number;
    chunkIndex: number;
    totalChunks: number;
    noncePrefix: Uint8Array;
    plaintext: Uint8Array;
    frameSize?: number;
  }): Promise<Uint8Array<ArrayBuffer>>;
  encryptManifest(params: {
    generationId: number;
    shareId: string;
    manifest: EncryptedManifest;
  }): Promise<{ manifestIvB64: string; manifestCiphertextB64: string }>;
  clear(generationId: number): Promise<void>;
}

interface ActiveFileState {
  index: number;
  name: string;
  mimeType: string;
  plaintextSize: number;
  expectedCiphertextSize: number;
  chunkCount: number;
  noncePrefix: Uint8Array<ArrayBuffer>;
  isZipBundle: boolean;
  fileId: string;
  uploadId: string;
  nextChunkIndex: number;
  nextPartNumber: number;
  bufferedFrames: Uint8Array<ArrayBuffer>[];
  bufferedBytes: number;
  uploadedParts: Array<{ partNumber: number; etag: string }>;
  completed: boolean;
}

export interface UploadSessionDeps {
  api: ShareApiClient;
  crypto: CryptoBackend;
  generationId: number;
  frameSize?: number;
  framesPerPart?: number;
  retryDelayMs?: (attempt: number) => number;
  onProgress?: (progress: UploadProgressPayload) => void;
}

/**
 * Bounded-memory streaming upload orchestrator (4 MiB encrypted frames -> 16 MiB R2 multipart parts).
 * Lives exclusively in the Background Service Worker so tokens never leave the extension origin.
 */
export class StreamingUploadSession {
  private readonly api: ShareApiClient;
  private readonly crypto: CryptoBackend;
  private readonly generationId: number;
  private readonly frameSize: number;
  private readonly framesPerPart: number;
  private readonly retryDelayMs: (attempt: number) => number;
  private readonly onProgress?: (progress: UploadProgressPayload) => void;

  private readonly abortController = new AbortController();
  private config: UploadStartConfig | null = null;
  private urlKey: Uint8Array<ArrayBuffer> | null = null;
  private shareId: string | null = null;
  private expiresAt = 0;
  private files = new Map<number, ActiveFileState>();
  private totalCiphertextBytes = 0;
  private totalPlaintextBytes = 0;
  private uploadedBytes = 0;
  private startTimeMs = 0;

  private inFlight = new Set<Promise<void>>();
  private allPartPromises: Promise<void>[] = [];
  private firstPartError: Error | null = null;
  private finalized = false;
  private cleanedUp = false;

  constructor(deps: UploadSessionDeps) {
    this.api = deps.api;
    this.crypto = deps.crypto;
    this.generationId = deps.generationId;
    this.frameSize = deps.frameSize ?? CRYPTO_FRAME_PLAINTEXT_BYTES;
    this.framesPerPart = deps.framesPerPart ?? FRAMES_PER_MULTIPART_PART;
    this.retryDelayMs = deps.retryDelayMs ?? ((attempt) => 500 * 2 ** (attempt - 1));
    this.onProgress = deps.onProgress;
  }

  getShareId(): string | null {
    return this.shareId;
  }

  private assertNotAborted(): void {
    if (this.firstPartError) {
      throw this.firstPartError;
    }
    if (this.abortController.signal.aborted) {
      throw new Error('Upload cancelled');
    }
  }

  async start(config: UploadStartConfig): Promise<{ shareId: string }> {
    if (config.files.length === 0) {
      throw new Error('Please select at least one file');
    }
    if (config.files.length > MAX_FILES_PER_SHARE) {
      throw new Error(`Maximum ${MAX_FILES_PER_SHARE} files per share`);
    }

    const totalPlaintext = config.files.reduce((sum, f) => sum + f.plaintextSize, 0);
    if (totalPlaintext > DEFAULT_MAX_SHARE_BYTES) {
      throw new Error('Total file size exceeds the 1.00 GiB limit');
    }

    const needsPassword =
      config.accessMode === 'password' || config.accessMode === 'email_otp_and_password';
    if (needsPassword && (!config.password || config.password.length === 0)) {
      throw new Error('Password is required for this security mode');
    }

    const needsEmail =
      config.accessMode === 'email_otp' || config.accessMode === 'email_otp_and_password';
    if (needsEmail && (!config.recipients || config.recipients.length === 0)) {
      throw new Error('At least one recipient email or @domain rule is required');
    }

    this.config = config;
    this.totalPlaintextBytes = totalPlaintext;

    const prepared = config.files.map((f, idx) => {
      const expectedCiphertextSize = computeExpectedCiphertextSize(f.plaintextSize, this.frameSize);
      const chunkCount = computeExpectedChunkCount(f.plaintextSize, this.frameSize);
      return {
        ...f,
        index: idx,
        expectedCiphertextSize,
        chunkCount,
        noncePrefix: generateNoncePrefix(),
      };
    });

    this.totalCiphertextBytes = prepared.reduce((sum, f) => sum + f.expectedCiphertextSize, 0);
    this.onProgress?.({
      phase: 'preparing',
      uploadedBytes: 0,
      totalBytes: this.totalCiphertextBytes,
      speedBytesPerSec: 0,
      activeFileName: prepared[0]!.name,
    });

    const urlKey = generateShareKey();
    const shareSalt = generateShareSalt();
    this.urlKey = urlKey;

    try {
      const initRes = await this.crypto.init({
        generationId: this.generationId,
        urlKey,
        shareSalt,
        password: needsPassword ? config.password : undefined,
      });

      this.assertNotAborted();

      const createRes = await this.api.createShare(
        {
          accessMode: config.accessMode,
          expiresInSeconds: config.expiresInSeconds,
          maxDownloads: config.maxDownloads,
          shareSaltB64: toBase64Url(shareSalt),
          passwordVerifierB64: needsPassword ? initRes.authKeyB64 : undefined,
          recipients: needsEmail ? config.recipients : undefined,
          senderLabel: config.senderLabel?.trim() || undefined,
          notifyOnDownload: config.notifyOnDownload,
          files: prepared.map((f) => ({
            fileIndex: f.index,
            expectedCiphertextSize: f.expectedCiphertextSize,
            chunkCount: f.chunkCount,
          })),
        },
        this.abortController.signal,
      );

      this.shareId = createRes.shareId;
      this.expiresAt = createRes.expiresAt;
      this.startTimeMs = performance.now();

      const remoteByIndex = new Map(createRes.files.map((rf) => [rf.fileIndex, rf]));
      for (const pf of prepared) {
        const remote = remoteByIndex.get(pf.index);
        if (!remote) {
          throw new Error(`Missing server file mapping for index ${pf.index}`);
        }
        this.files.set(pf.index, {
          index: pf.index,
          name: pf.name,
          mimeType: pf.mimeType || 'application/octet-stream',
          plaintextSize: pf.plaintextSize,
          expectedCiphertextSize: pf.expectedCiphertextSize,
          chunkCount: pf.chunkCount,
          noncePrefix: pf.noncePrefix,
          isZipBundle: Boolean(pf.isZipBundle),
          fileId: remote.fileId,
          uploadId: remote.uploadId,
          nextChunkIndex: 0,
          nextPartNumber: 1,
          bufferedFrames: [],
          bufferedBytes: 0,
          uploadedParts: [],
          completed: false,
        });
      }

      return { shareId: createRes.shareId };
    } catch (err) {
      await this.abortAndCleanup();
      throw err;
    }
  }

  async pushFrame(params: {
    fileIndex: number;
    chunkIndex: number;
    isLast: boolean;
    plaintext: Uint8Array;
  }): Promise<UploadCompletePayload | null> {
    try {
      this.assertNotAborted();
      if (!this.shareId || !this.config) {
        throw new Error('Upload session has not started');
      }

      const file = this.files.get(params.fileIndex);
      if (!file) {
        throw new Error(`Unknown fileIndex: ${params.fileIndex}`);
      }
      if (params.chunkIndex !== file.nextChunkIndex) {
        throw new Error(
          `Out-of-order chunk for file ${params.fileIndex}: expected ${file.nextChunkIndex}, got ${params.chunkIndex}`,
        );
      }
      const expectedIsLast = params.chunkIndex === file.chunkCount - 1;
      if (params.isLast !== expectedIsLast) {
        throw new Error(`Unexpected isLast flag for chunk ${params.chunkIndex}`);
      }

      const encryptedFrame = await this.crypto.encryptFrame({
        generationId: this.generationId,
        shareId: this.shareId,
        fileIndex: file.index,
        chunkIndex: params.chunkIndex,
        totalChunks: file.chunkCount,
        noncePrefix: file.noncePrefix,
        plaintext: params.plaintext,
        frameSize: this.frameSize,
      });

      this.assertNotAborted();

      file.bufferedFrames.push(encryptedFrame);
      file.bufferedBytes += encryptedFrame.byteLength;
      file.nextChunkIndex++;

      const shouldFlushPart =
        file.bufferedFrames.length >= this.framesPerPart || params.isLast;

      if (shouldFlushPart) {
        const partBytes = this.drainBufferedFrames(file);
        const partNumber = file.nextPartNumber++;

        if (this.inFlight.size >= MAX_CONCURRENT_UPLOADS) {
          await Promise.race(this.inFlight);
          this.assertNotAborted();
        }
        this.schedulePartUpload(file, partNumber, partBytes);
      }

      if (params.isLast) {
        file.completed = true;
      }

      // Check if all files have pushed their final frame
      const allCompleted = [...this.files.values()].every((f) => f.completed);
      if (allCompleted) {
        return await this.finalize();
      }
      return null;
    } catch (err) {
      await this.abortAndCleanup();
      throw err;
    }
  }

  private drainBufferedFrames(file: ActiveFileState): Uint8Array<ArrayBuffer> {
    if (file.bufferedFrames.length === 1) {
      const single = file.bufferedFrames[0]!;
      file.bufferedFrames = [];
      file.bufferedBytes = 0;
      return single;
    }
    const merged = new Uint8Array(new ArrayBuffer(file.bufferedBytes));
    let offset = 0;
    for (const frame of file.bufferedFrames) {
      merged.set(frame, offset);
      offset += frame.byteLength;
    }
    file.bufferedFrames = [];
    file.bufferedBytes = 0;
    return merged;
  }

  private schedulePartUpload(
    file: ActiveFileState,
    partNumber: number,
    ciphertext: Uint8Array<ArrayBuffer>,
  ): void {
    const shareId = this.shareId!;
    const byteLen = ciphertext.byteLength;

    const task = this.uploadPartWithRetry({
      shareId,
      fileId: file.fileId,
      uploadId: file.uploadId,
      partNumber,
      ciphertext,
    })
      .then((uploaded) => {
        file.uploadedParts.push(uploaded);
        this.uploadedBytes += byteLen;
        const elapsedSec = Math.max(0.05, (performance.now() - this.startTimeMs) / 1000);
        this.onProgress?.({
          phase: 'encrypting_and_uploading',
          uploadedBytes: this.uploadedBytes,
          totalBytes: this.totalCiphertextBytes,
          speedBytesPerSec: this.uploadedBytes / elapsedSec,
          activeFileName: file.name,
        });
      })
      .catch((err) => {
        if (!this.firstPartError) {
          this.firstPartError = err instanceof Error ? err : new Error('Part upload failed');
          this.abortController.abort();
        }
      });

    this.inFlight.add(task);
    this.allPartPromises.push(task);
    void task.finally(() => this.inFlight.delete(task));
  }

  private async uploadPartWithRetry(params: {
    shareId: string;
    fileId: string;
    uploadId: string;
    partNumber: number;
    ciphertext: Uint8Array<ArrayBuffer>;
  }): Promise<{ partNumber: number; etag: string }> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt++) {
      if (this.abortController.signal.aborted) {
        throw new Error('Upload cancelled');
      }
      try {
        return await this.api.uploadPart({
          ...params,
          signal: this.abortController.signal,
        });
      } catch (err) {
        if (this.abortController.signal.aborted) {
          throw new Error('Upload cancelled');
        }
        if (err instanceof AuthRequiredError) throw err;
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        lastErr = err;
        if (attempt < MAX_PART_RETRIES) {
          await new Promise((r) => setTimeout(r, this.retryDelayMs(attempt)));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Failed to upload encrypted part');
  }

  private async finalize(): Promise<UploadCompletePayload> {
    await Promise.all(this.allPartPromises);
    this.assertNotAborted();

    const shareId = this.shareId!;
    const config = this.config!;
    const urlKey = this.urlKey!;
    const orderedFiles = [...this.files.values()].sort((a, b) => a.index - b.index);

    this.onProgress?.({
      phase: 'finalizing',
      uploadedBytes: this.totalCiphertextBytes,
      totalBytes: this.totalCiphertextBytes,
      speedBytesPerSec: 0,
      activeFileName: orderedFiles[0]!.name,
    });

    const manifestFiles: EncryptedManifestFile[] = orderedFiles.map((f) => ({
      index: f.index,
      id: f.fileId,
      name: f.name,
      mimeType: f.mimeType,
      plaintextSize: f.plaintextSize,
      ciphertextSize: f.expectedCiphertextSize,
      chunkCount: f.chunkCount,
      noncePrefixB64: toBase64Url(f.noncePrefix),
      isZipBundle: f.isZipBundle || undefined,
    }));

    const manifest: EncryptedManifest = {
      version: 1,
      title: config.title?.trim() || undefined,
      note: config.note?.trim() || undefined,
      createdAt: new Date().toISOString(),
      frameSize: this.frameSize,
      files: manifestFiles,
    };

    const { manifestIvB64, manifestCiphertextB64 } = await this.crypto.encryptManifest({
      generationId: this.generationId,
      shareId,
      manifest,
    });

    this.assertNotAborted();

    const shareUrl = buildCanonicalShareUrl(shareId, urlKey);

    // Security invariant: Gmail-inserted shares MUST ALWAYS disable server recipient notification emails
    const notifyRecipients =
      config.source === 'gmail'
        ? { enabled: false }
        : config.emailLinkDirectly && config.directNotifyEmails?.length
          ? {
              enabled: true,
              shareUrl,
              emails: config.directNotifyEmails,
            }
          : { enabled: false };

    const finalizePayload = {
      manifestIvB64,
      manifestCiphertextB64,
      files: orderedFiles.map((f) => {
        const sortedParts = [...f.uploadedParts].sort((a, b) => a.partNumber - b.partNumber);
        return {
          fileId: f.fileId,
          uploadId: f.uploadId,
          ciphertextSize: f.expectedCiphertextSize,
          chunkCount: f.chunkCount,
          parts: sortedParts,
        };
      }),
      notifyRecipients,
    };

    let finalizeData = null;
    let lastErr: unknown = null;

    for (let attempt = 1; attempt <= MAX_FINALIZE_RETRIES; attempt++) {
      this.assertNotAborted();
      try {
        finalizeData = await this.api.finalizeShare(
          shareId,
          finalizePayload,
          this.abortController.signal,
        );
        lastErr = null;
        break;
      } catch (err) {
        if (this.abortController.signal.aborted) {
          throw new Error('Upload cancelled');
        }
        if (err instanceof AuthRequiredError) throw err;
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        lastErr = err;
        if (attempt < MAX_FINALIZE_RETRIES) {
          await new Promise((r) => setTimeout(r, this.retryDelayMs(attempt)));
        }
      }
    }

    if (lastErr || !finalizeData) {
      throw lastErr instanceof Error ? lastErr : new Error('Failed to finalize share');
    }

    this.finalized = true;
    await this.crypto.clear(this.generationId).catch(() => undefined);

    return {
      shareId,
      shareUrl,
      expiresAt: finalizeData.expiresAt ?? this.expiresAt,
      notifiedCount: finalizeData.notifiedCount ?? 0,
      notifyFailedCount: finalizeData.notifyFailedCount ?? 0,
      bundledAsZip: orderedFiles.some((f) => f.isZipBundle),
      files: orderedFiles.map((f) => ({ name: f.name, size: f.plaintextSize })),
      totalPlaintextBytes: this.totalPlaintextBytes,
    };
  }

  async cancel(): Promise<void> {
    await this.abortAndCleanup();
  }

  private async abortAndCleanup(): Promise<void> {
    if (this.cleanedUp) return;
    this.cleanedUp = true;
    this.abortController.abort();

    await this.crypto.clear(this.generationId).catch(() => undefined);

    if (this.shareId && !this.finalized) {
      const idToDelete = this.shareId;
      await this.api.deleteShare(idToDelete).catch(() => undefined);
    }
  }
}
