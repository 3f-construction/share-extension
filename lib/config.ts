import { toBase64Url } from './shared-crypto';

export const API_BASE_URL = 'https://share.3fconstruction.net';
export const DASHBOARD_URL = `${API_BASE_URL}/dashboard`;

export const EXPIRY_OPTIONS = [
  { label: '24 hours', seconds: 24 * 60 * 60 },
  { label: '7 days', seconds: 7 * 24 * 60 * 60 },
  { label: '14 days', seconds: 14 * 24 * 60 * 60 },
  { label: '30 days', seconds: 30 * 24 * 60 * 60 },
] as const;

export const RETENTION_OPTIONS = [
  { label: '7 days', days: 7 },
  { label: '14 days', days: 14 },
  { label: '30 days', days: 30 },
] as const;

export const LARGE_FILE_NUDGE_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MB

export function buildCanonicalShareUrl(shareId: string, urlKey: Uint8Array): string {
  return `${API_BASE_URL}/s/${encodeURIComponent(shareId)}#${toBase64Url(urlKey)}`;
}

export function buildCanonicalRequestUrl(requestId: string): string {
  return `${API_BASE_URL}/r/${encodeURIComponent(requestId)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const decimals = val >= 100 ? 0 : val >= 10 ? 1 : 2;
  return `${val.toFixed(decimals)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatExpiryDate(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatRelativeExpiry(unixSeconds: number, nowSec = Math.floor(Date.now() / 1000)): string {
  const diff = unixSeconds - nowSec;
  if (diff <= 0) return 'Expired';
  const hours = Math.floor(diff / 3600);
  if (hours < 1) return '< 1 hr left';
  if (hours < 24) return `${hours}h left`;
  const days = Math.ceil(diff / 86400);
  return `${days}d left`;
}

/**
 * Chunked binary-to-base64 conversion safe for 4 MiB buffers (avoids call stack overflow
 * and guarantees lossless transfer across Chrome MV3 JSON-serialized runtime ports).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000; // 32 KiB
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (!b64) return new Uint8Array(new ArrayBuffer(0));
  const binary = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
