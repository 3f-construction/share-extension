import type { OwnerShareSummary } from './api';
import type { AuthStateSnapshot } from './auth';
import type {
  AccessMode,
  EncryptedManifest,
  FileRequestEncryptionMode,
  OwnerFileRequestSummary,
  PassphraseWrappedKeypair,
} from './shared-crypto';

export const UPLOAD_PORT_NAME = 'threef-upload';
export const OFFSCREEN_TARGET = 'threef-offscreen';

// ============================================================================
// UI (Gmail Content Script / Popup) -> Background Service Worker RPC
// Zero tokens ever cross this boundary!
// ============================================================================

export type BackgroundRequest =
  | { type: 'AUTH_GET_STATE' }
  | { type: 'AUTH_LOGIN' }
  | { type: 'AUTH_LOGOUT' }
  | { type: 'API_GET_ME' }
  | { type: 'API_LIST_ACTIVITY'; limit?: number }
  | { type: 'API_REVOKE_SHARE'; shareId: string }
  | { type: 'API_REVOKE_REQUEST'; requestId: string }
  | {
      type: 'API_CREATE_FILE_REQUEST';
      payload: {
        title: string;
        instructions?: string;
        recipientEmail?: string;
        sendInviteEmail?: boolean;
        linkExpiresInSeconds: number;
        retentionDays: number;
        burnAfterDownload?: boolean;
        notifyOnUpload?: boolean;
        encryptionMode: FileRequestEncryptionMode;
        passphrase?: string;
      };
    };

export type BackgroundResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; authRequired?: boolean };

export interface ActivityPayload {
  shares: OwnerShareSummary[];
  requests: OwnerFileRequestSummary[];
  /** Cached canonical share URLs (with #fragment) created in this browser session */
  recentShareUrls: Record<string, string>;
}

export interface CreateFileRequestResult {
  request: OwnerFileRequestSummary;
  inviteSent: boolean;
  inviteFailed: boolean;
}

export type BroadcastEvent = {
  type: 'AUTH_STATE_CHANGED';
  state: AuthStateSnapshot;
};

// ============================================================================
// Streaming Upload Port Protocol (UI <-> Background Service Worker)
// Strictly bounded 4 MiB plaintext frames with pull-driven ack backpressure.
// ============================================================================

export interface UploadFileDescriptor {
  index: number;
  name: string;
  mimeType: string;
  plaintextSize: number;
  isZipBundle?: boolean;
}

export interface UploadStartConfig {
  source: 'gmail' | 'popup';
  accessMode: AccessMode;
  password?: string;
  recipients?: string[];
  expiresInSeconds: number;
  maxDownloads: number | null;
  title?: string;
  note?: string;
  senderLabel?: string;
  notifyOnDownload: boolean;
  /** Ignored and forced false when source === 'gmail' */
  emailLinkDirectly?: boolean;
  directNotifyEmails?: string[];
  files: UploadFileDescriptor[];
}

export type UploadPortClientMessage =
  | { type: 'start'; config: UploadStartConfig }
  | {
      type: 'frame';
      fileIndex: number;
      chunkIndex: number;
      isLast: boolean;
      dataB64: string;
    }
  | { type: 'cancel' };

export type UploadPhase = 'preparing' | 'encrypting_and_uploading' | 'finalizing';

export interface UploadProgressPayload {
  phase: UploadPhase;
  uploadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  activeFileName: string;
}

export interface UploadCompletePayload {
  shareId: string;
  shareUrl: string;
  expiresAt: number;
  notifiedCount: number;
  notifyFailedCount: number;
  bundledAsZip: boolean;
  files: Array<{ name: string; size: number }>;
  totalPlaintextBytes: number;
}

export type UploadPortServerMessage =
  | { type: 'ready'; shareId: string }
  | { type: 'frame_ack'; fileIndex: number; chunkIndex: number }
  | { type: 'progress'; progress: UploadProgressPayload }
  | { type: 'complete'; result: UploadCompletePayload }
  | { type: 'error'; error: string; authRequired?: boolean; cancelled?: boolean };

// ============================================================================
// Background Service Worker <-> Offscreen Document (Crypto Worker Host)
// ============================================================================

export type OffscreenCryptoRequest =
  | {
      target: typeof OFFSCREEN_TARGET;
      op: 'init';
      generationId: number;
      urlKeyB64: string;
      shareSaltB64: string;
      password?: string;
    }
  | {
      target: typeof OFFSCREEN_TARGET;
      op: 'encryptFrame';
      generationId: number;
      shareId: string;
      fileIndex: number;
      chunkIndex: number;
      totalChunks: number;
      noncePrefixB64: string;
      plaintextB64: string;
      frameSize?: number;
    }
  | {
      target: typeof OFFSCREEN_TARGET;
      op: 'encryptManifest';
      generationId: number;
      shareId: string;
      manifest: EncryptedManifest;
    }
  | {
      target: typeof OFFSCREEN_TARGET;
      op: 'clear';
      generationId: number;
    }
  | {
      target: typeof OFFSCREEN_TARGET;
      op: 'createRequestKeypair';
      passphrase: string;
    };

export type OffscreenCryptoResponse =
  | { ok: true; op: 'init'; authKeyB64: string }
  | { ok: true; op: 'encryptFrame'; ciphertextB64: string }
  | { ok: true; op: 'encryptManifest'; manifestIvB64: string; manifestCiphertextB64: string }
  | { ok: true; op: 'clear' }
  | { ok: true; op: 'createRequestKeypair'; keypair: PassphraseWrappedKeypair }
  | { ok: false; error: string };
