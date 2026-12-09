import { AuthManager } from './auth';
import { API_BASE_URL } from './config';
import type {
  AccessMode,
  AuthMeResponse,
  CreateFileRequestInput,
  CreateShareRequest,
  FinalizeShareRequest,
  OwnerFileRequestSummary,
  ShareStatus,
} from './shared-crypto';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface CreateShareResponse {
  shareId: string;
  expiresAt: number;
  files: Array<{
    fileId: string;
    fileIndex: number;
    uploadId: string;
  }>;
}

export interface UploadPartResponse {
  partNumber: number;
  etag: string;
}

export interface FinalizeShareResponse {
  id: string;
  status: string;
  expiresAt: number;
  notifiedCount: number;
  notifyFailedCount: number;
  notifyRateLimited?: boolean;
}

export interface OwnerShareSummary {
  id: string;
  status: ShareStatus;
  createdAt: number;
  finalizedAt: number | null;
  expiresAt: number;
  revokedAt: number | null;
  maxDownloads: number | null;
  downloadsUsed: number;
  lastDownloadedAt: number | null;
  accessMode: AccessMode;
  senderLabel: string | null;
  fileCount: number;
  totalCiphertextBytes: number;
  notifyOnDownload: boolean;
}

export interface CreateFileRequestResponse {
  request: OwnerFileRequestSummary;
  inviteSent: boolean;
  inviteFailed: boolean;
}

export class ShareApiClient {
  private readonly apiBaseUrl: string;
  private readonly auth: AuthManager;
  private readonly fetchFn: typeof fetch;

  constructor(params: {
    auth: AuthManager;
    apiBaseUrl?: string;
    fetchFn?: typeof fetch;
  }) {
    this.auth = params.auth;
    this.apiBaseUrl = (params.apiBaseUrl ?? API_BASE_URL).replace(/\/$/, '');
    this.fetchFn = params.fetchFn ?? ((input, init) => fetch(input, init));
  }

  private async authedFetch(
    path: string,
    init: RequestInit = {},
    allowRefreshRetry = true,
  ): Promise<Response> {
    const token = await this.auth.getValidAccessToken(false);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);

    const res = await this.fetchFn(`${this.apiBaseUrl}${path}`, {
      ...init,
      headers,
    });

    if (res.status === 401 && allowRefreshRetry) {
      const freshToken = await this.auth.getValidAccessToken(true);
      const retryHeaders = new Headers(init.headers);
      retryHeaders.set('Authorization', `Bearer ${freshToken}`);
      return this.fetchFn(`${this.apiBaseUrl}${path}`, {
        ...init,
        headers: retryHeaders,
      });
    }

    return res;
  }

  private async parseJson<T>(res: Response, fallbackMsg: string): Promise<T> {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      throw new ApiError(res.status, body.error || `${fallbackMsg} (${res.status})`);
    }
    return body as T;
  }

  async getMe(): Promise<AuthMeResponse> {
    const res = await this.authedFetch('/api/auth/me', { method: 'GET' });
    return this.parseJson<AuthMeResponse>(res, 'Failed to load account session');
  }

  async createShare(
    payload: CreateShareRequest,
    signal?: AbortSignal,
  ): Promise<CreateShareResponse> {
    const res = await this.authedFetch('/api/shares', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    return this.parseJson<CreateShareResponse>(res, 'Failed to initialize share');
  }

  async uploadPart(params: {
    shareId: string;
    fileId: string;
    uploadId: string;
    partNumber: number;
    ciphertext: Uint8Array<ArrayBuffer>;
    signal?: AbortSignal;
  }): Promise<UploadPartResponse> {
    const path = `/api/shares/${encodeURIComponent(params.shareId)}/files/${encodeURIComponent(params.fileId)}/parts/${params.partNumber}`;
    const res = await this.authedFetch(path, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': params.uploadId,
      },
      body: params.ciphertext,
      signal: params.signal,
    });
    return this.parseJson<UploadPartResponse>(res, 'Failed to upload encrypted part');
  }

  async finalizeShare(
    shareId: string,
    payload: FinalizeShareRequest,
    signal?: AbortSignal,
  ): Promise<FinalizeShareResponse> {
    const res = await this.authedFetch(`/api/shares/${encodeURIComponent(shareId)}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    return this.parseJson<FinalizeShareResponse>(res, 'Failed to finalize share');
  }

  async deleteShare(shareId: string): Promise<{ id: string; status: string; deleted: boolean }> {
    const res = await this.authedFetch(`/api/shares/${encodeURIComponent(shareId)}`, {
      method: 'DELETE',
    });
    return this.parseJson<{ id: string; status: string; deleted: boolean }>(
      res,
      'Failed to revoke share',
    );
  }

  async listShares(limit = 25): Promise<OwnerShareSummary[]> {
    const res = await this.authedFetch(`/api/shares?limit=${limit}`, { method: 'GET' });
    const data = await this.parseJson<{ shares: OwnerShareSummary[] }>(
      res,
      'Failed to load shares',
    );
    return data.shares ?? [];
  }

  async createFileRequest(payload: CreateFileRequestInput): Promise<CreateFileRequestResponse> {
    const res = await this.authedFetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return this.parseJson<CreateFileRequestResponse>(res, 'Failed to create file request');
  }

  async listFileRequests(limit = 25): Promise<OwnerFileRequestSummary[]> {
    const res = await this.authedFetch(`/api/requests?limit=${limit}`, { method: 'GET' });
    const data = await this.parseJson<{ requests: OwnerFileRequestSummary[] }>(
      res,
      'Failed to load file requests',
    );
    return data.requests ?? [];
  }

  async revokeFileRequest(
    requestId: string,
  ): Promise<{ status: string; deleted: boolean }> {
    const res = await this.authedFetch(`/api/requests/${encodeURIComponent(requestId)}`, {
      method: 'DELETE',
    });
    return this.parseJson<{ status: string; deleted: boolean }>(
      res,
      'Failed to revoke file request',
    );
  }
}
