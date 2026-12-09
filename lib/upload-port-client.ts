import { bytesToBase64 } from './config';
import {
  UPLOAD_PORT_NAME,
  type UploadCompletePayload,
  type UploadFileDescriptor,
  type UploadPortClientMessage,
  type UploadPortServerMessage,
  type UploadProgressPayload,
  type UploadStartConfig,
} from './messages';
import {
  CRYPTO_FRAME_PLAINTEXT_BYTES,
  createStoreZipStream,
  type AccessMode,
} from './shared-crypto';

export interface StartStreamingUploadOptions {
  source: 'gmail' | 'popup';
  files: File[];
  accessMode: AccessMode;
  password?: string;
  recipients?: string[];
  expiresInSeconds: number;
  maxDownloads: number | null;
  title?: string;
  note?: string;
  senderLabel?: string;
  notifyOnDownload: boolean;
  emailLinkDirectly?: boolean;
  directNotifyEmails?: string[];
  onProgress?: (progress: UploadProgressPayload) => void;
  signal?: AbortSignal;
}

async function readExactFromStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  targetBytes: number,
  carry: { buf: Uint8Array },
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let collected = 0;

  if (carry.buf.byteLength > 0) {
    if (carry.buf.byteLength >= targetBytes) {
      const out = new Uint8Array(targetBytes);
      out.set(carry.buf.subarray(0, targetBytes), 0);
      carry.buf = carry.buf.subarray(targetBytes);
      return out;
    }
    chunks.push(carry.buf);
    collected += carry.buf.byteLength;
    carry.buf = new Uint8Array(0);
  }

  while (collected < targetBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    const needed = targetBytes - collected;
    if (value.byteLength > needed) {
      chunks.push(value.subarray(0, needed));
      carry.buf = value.subarray(needed);
      collected += needed;
    } else {
      chunks.push(value);
      collected += value.byteLength;
    }
  }

  if (collected === 0) return null;
  const out = new Uint8Array(collected);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Streams File handles lazily in 4 MiB slices over a persistent chrome.runtime.Port
 * to the Background Service Worker with pull-driven ack backpressure.
 */
export function runStreamingUpload(
  options: StartStreamingUploadOptions,
): Promise<UploadCompletePayload> {
  return new Promise<UploadCompletePayload>((resolve, reject) => {
    if (options.files.length === 0) {
      reject(new Error('Please select at least one file'));
      return;
    }
    if (options.signal?.aborted) {
      reject(new Error('Upload cancelled'));
      return;
    }

    const bundleAsZip = options.maxDownloads === 1 && options.files.length > 1;
    const zipBundleName = options.title?.trim()
      ? `${options.title.trim().replace(/[^A-Za-z0-9._ -]/g, '_')}.zip`
      : `3F-Secure-Transfer-${new Date().toISOString().slice(0, 10)}.zip`;

    let zipStream: ReadableStream<Uint8Array> | null = null;
    let fileDescriptors: UploadFileDescriptor[];

    if (bundleAsZip) {
      const zipEntries = options.files.map((f) => ({
        name: f.webkitRelativePath || f.name,
        size: f.size,
        lastModified: f.lastModified,
        stream: () => f.stream() as ReadableStream<Uint8Array>,
      }));
      const zip = createStoreZipStream(zipEntries);
      zipStream = zip.stream;
      fileDescriptors = [
        {
          index: 0,
          name: zipBundleName,
          mimeType: 'application/zip',
          plaintextSize: zip.totalSize,
          isZipBundle: true,
        },
      ];
    } else {
      fileDescriptors = options.files.map((f, index) => ({
        index,
        name: f.name,
        mimeType: f.type || 'application/octet-stream',
        plaintextSize: f.size,
      }));
    }

    const port = chrome.runtime.connect({ name: UPLOAD_PORT_NAME });
    let settled = false;
    let readyResolve: (() => void) | null = null;
    let readyReject: ((err: Error) => void) | null = null;
    let ackResolve: (() => void) | null = null;
    let ackReject: ((err: Error) => void) | null = null;

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
      try {
        port.disconnect();
      } catch {
        // already disconnected
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      readyReject?.(err);
      ackReject?.(err);
      readyResolve = readyReject = ackResolve = ackReject = null;
      cleanup();
      reject(err);
    };

    const succeed = (result: UploadCompletePayload) => {
      if (settled) return;
      settled = true;
      readyResolve = readyReject = ackResolve = ackReject = null;
      cleanup();
      resolve(result);
    };

    const post = (msg: UploadPortClientMessage) => {
      if (!settled) {
        port.postMessage(msg);
      }
    };

    const onAbort = () => {
      if (settled) return;
      try {
        post({ type: 'cancel' });
      } catch {
        // ignore
      }
      fail(new Error('Upload cancelled'));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    port.onDisconnect.addListener(() => {
      if (!settled) {
        const lastErr = chrome.runtime.lastError?.message;
        fail(new Error(lastErr || 'Upload connection closed unexpectedly'));
      }
    });

    port.onMessage.addListener((rawMsg: unknown) => {
      const msg = rawMsg as UploadPortServerMessage;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        readyResolve?.();
        readyResolve = readyReject = null;
      } else if (msg.type === 'frame_ack') {
        ackResolve?.();
        ackResolve = ackReject = null;
      } else if (msg.type === 'progress') {
        options.onProgress?.(msg.progress);
      } else if (msg.type === 'complete') {
        succeed(msg.result);
      } else if (msg.type === 'error') {
        fail(new Error(msg.error || 'Upload failed'));
      }
    });

    const waitForReady = () =>
      new Promise<void>((res, rej) => {
        readyResolve = res;
        readyReject = rej;
      });

    const sendFrameAndWaitAck = (
      fileIndex: number,
      chunkIndex: number,
      isLast: boolean,
      bytes: Uint8Array,
    ) =>
      new Promise<void>((res, rej) => {
        if (settled) {
          rej(new Error('Upload cancelled'));
          return;
        }
        ackResolve = res;
        ackReject = rej;
        post({
          type: 'frame',
          fileIndex,
          chunkIndex,
          isLast,
          dataB64: bytesToBase64(bytes),
        });
      });

    const startConfig: UploadStartConfig = {
      source: options.source,
      accessMode: options.accessMode,
      password: options.password,
      recipients: options.recipients,
      expiresInSeconds: options.expiresInSeconds,
      maxDownloads: options.maxDownloads,
      title: options.title,
      note: options.note,
      senderLabel: options.senderLabel,
      notifyOnDownload: options.notifyOnDownload,
      emailLinkDirectly: options.source === 'gmail' ? false : options.emailLinkDirectly,
      directNotifyEmails: options.source === 'gmail' ? undefined : options.directNotifyEmails,
      files: fileDescriptors,
    };

    void (async () => {
      try {
        const readyPromise = waitForReady();
        post({ type: 'start', config: startConfig });
        await readyPromise;

        if (bundleAsZip && zipStream) {
          const totalSize = fileDescriptors[0]!.plaintextSize;
          const totalChunks =
            totalSize === 0 ? 1 : Math.ceil(totalSize / CRYPTO_FRAME_PLAINTEXT_BYTES);
          const reader = zipStream.getReader();
          const carry = { buf: new Uint8Array(0) };
          try {
            let chunkIndex = 0;
            while (chunkIndex < totalChunks) {
              if (settled) break;
              const frameBytes =
                totalSize === 0
                  ? new Uint8Array(0)
                  : await readExactFromStream(reader, CRYPTO_FRAME_PLAINTEXT_BYTES, carry);
              if (!frameBytes) break;
              const isLast = chunkIndex === totalChunks - 1;
              await sendFrameAndWaitAck(0, chunkIndex, isLast, frameBytes);
              chunkIndex++;
            }
          } finally {
            await reader.cancel().catch(() => undefined);
            reader.releaseLock();
          }
        } else {
          for (let fileIndex = 0; fileIndex < options.files.length; fileIndex++) {
            if (settled) break;
            const file = options.files[fileIndex]!;
            if (file.size === 0) {
              await sendFrameAndWaitAck(fileIndex, 0, true, new Uint8Array(0));
            } else {
              const totalChunks = Math.ceil(file.size / CRYPTO_FRAME_PLAINTEXT_BYTES);
              for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
                if (settled) break;
                const offset = chunkIndex * CRYPTO_FRAME_PLAINTEXT_BYTES;
                const end = Math.min(offset + CRYPTO_FRAME_PLAINTEXT_BYTES, file.size);
                const sliceBuf = await file.slice(offset, end).arrayBuffer();
                const isLast = chunkIndex === totalChunks - 1;
                await sendFrameAndWaitAck(fileIndex, chunkIndex, isLast, new Uint8Array(sliceBuf));
              }
            }
          }
        }
      } catch (err) {
        fail(err instanceof Error ? err : new Error('Failed reading file during upload'));
      }
    })();
  });
}
