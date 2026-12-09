import type { AuthStateSnapshot } from './auth';
import type {
  ActivityPayload,
  BackgroundRequest,
  BackgroundResponse,
  CreateFileRequestResult,
} from './messages';
import type { AuthMeResponse, FileRequestEncryptionMode } from './shared-crypto';

export async function sendBackgroundRequest<T>(req: BackgroundRequest): Promise<T> {
  const res = (await chrome.runtime.sendMessage(req)) as BackgroundResponse<T> | undefined;
  if (!res) {
    throw new Error('Extension background service did not respond');
  }
  if (!res.ok) {
    const err = new Error(res.error || 'Request failed') as Error & { authRequired?: boolean };
    err.authRequired = res.authRequired;
    throw err;
  }
  return res.data;
}

export const bgClient = {
  getAuthState: () => sendBackgroundRequest<AuthStateSnapshot>({ type: 'AUTH_GET_STATE' }),
  login: () => sendBackgroundRequest<AuthStateSnapshot>({ type: 'AUTH_LOGIN' }),
  logout: () => sendBackgroundRequest<{ ok: true }>({ type: 'AUTH_LOGOUT' }),
  getMe: () => sendBackgroundRequest<AuthMeResponse>({ type: 'API_GET_ME' }),
  listActivity: (limit = 25) =>
    sendBackgroundRequest<ActivityPayload>({ type: 'API_LIST_ACTIVITY', limit }),
  revokeShare: (shareId: string) =>
    sendBackgroundRequest<{ id: string; status: string; deleted: boolean }>({
      type: 'API_REVOKE_SHARE',
      shareId,
    }),
  revokeFileRequest: (requestId: string) =>
    sendBackgroundRequest<{ status: string; deleted: boolean }>({
      type: 'API_REVOKE_REQUEST',
      requestId,
    }),
  createFileRequest: (payload: {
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
  }) =>
    sendBackgroundRequest<CreateFileRequestResult>({
      type: 'API_CREATE_FILE_REQUEST',
      payload,
    }),
};
