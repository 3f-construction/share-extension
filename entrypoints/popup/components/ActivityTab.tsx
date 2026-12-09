import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { DASHBOARD_URL, formatBytes, formatRelativeExpiry } from '../../../lib/config';
import type { ActivityPayload } from '../../../lib/messages';
import { bgClient } from '../../../lib/runtime-client';

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    active: 'bg-green-100 text-green-800',
    pending: 'bg-amber-100 text-amber-800',
    fulfilled: 'bg-blue-100 text-blue-800',
    uploading: 'bg-orange-100 text-orange-800',
    expired: 'bg-gray-100 text-gray-600',
    revoked: 'bg-red-100 text-red-700',
    exhausted: 'bg-gray-100 text-gray-600',
    burned: 'bg-gray-100 text-gray-600',
    locked: 'bg-red-100 text-red-700',
  };
  return (
    <span
      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
        styles[status] ?? 'bg-gray-100 text-gray-700'
      }`}
    >
      {status}
    </span>
  );
}

export const ActivityTab: React.FC<{ onAuthRequired?: () => void }> = ({ onAuthRequired }) => {
  const [subTab, setSubTab] = useState<'shares' | 'requests'>('shares');
  const [data, setData] = useState<ActivityPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bgClient.listActivity(25);
      setData(res);
    } catch (err) {
      const eObj = err as Error & { authRequired?: boolean };
      if (eObj.authRequired) {
        onAuthRequired?.();
      }
      setError(eObj.message || 'Failed to load recent activity');
    } finally {
      setLoading(false);
    }
  }, [onAuthRequired]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCopy = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // ignore
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    setRevokingId(shareId);
    try {
      await bgClient.revokeShare(shareId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke share');
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeRequest = async (requestId: string) => {
    setRevokingId(requestId);
    try {
      await bgClient.revokeFileRequest(requestId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke request');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[#E5E2DC] bg-white p-0.5">
          <button
            type="button"
            onClick={() => setSubTab('shares')}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
              subTab === 'shares' ? 'bg-[#FFF3EE] text-[#E6511A]' : 'text-[#525866]'
            }`}
          >
            Sent Shares ({data?.shares.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('requests')}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
              subTab === 'requests' ? 'bg-[#FFF3EE] text-[#E6511A]' : 'text-[#525866]'
            }`}
          >
            File Requests ({data?.requests.length ?? 0})
          </button>
        </div>

        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          title="Refresh activity"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E5E2DC] bg-white text-[#525866] hover:text-[#141413] cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="py-10 text-center text-[12px] text-[#525866]">Loading activity…</div>
      ) : subTab === 'shares' ? (
        <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
          {!data?.shares.length ? (
            <div className="rounded-xl border border-[#E5E2DC] bg-white p-6 text-center text-[12px] text-[#525866]">
              No sent shares yet.
            </div>
          ) : (
            data.shares.map((share) => {
              const cachedUrl = data.recentShareUrls[share.id];
              const canRevoke =
                share.status === 'active' ||
                share.status === 'locked' ||
                share.status === 'uploading';
              return (
                <div
                  key={share.id}
                  className="rounded-lg border border-[#E5E2DC] bg-white p-2.5 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-semibold text-[#141413]">
                        {share.senderLabel || `Share ${share.id.slice(0, 8)}`}
                      </div>
                      <div className="text-[11px] text-[#525866]">
                        {share.fileCount} {share.fileCount === 1 ? 'file' : 'files'} ·{' '}
                        {formatBytes(share.totalCiphertextBytes)} · {share.downloadsUsed} dl
                        {share.status === 'active'
                          ? ` · ${formatRelativeExpiry(share.expiresAt)}`
                          : ''}
                      </div>
                    </div>
                    <StatusBadge status={share.status} />
                  </div>

                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    {cachedUrl && share.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => handleCopy(share.id, cachedUrl)}
                        className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] px-2 py-1 text-[11px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
                      >
                        {copiedId === share.id ? (
                          <Check className="h-3 w-3 text-green-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === share.id ? 'Copied' : 'Copy Link'}
                      </button>
                    )}
                    {canRevoke && (
                      <button
                        type="button"
                        disabled={revokingId === share.id}
                        onClick={() => handleRevokeShare(share.id)}
                        className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
          {!data?.requests.length ? (
            <div className="rounded-xl border border-[#E5E2DC] bg-white p-6 text-center text-[12px] text-[#525866]">
              No file requests yet.
            </div>
          ) : (
            data.requests.map((req) => {
              const canRevoke =
                req.status === 'pending' ||
                req.status === 'uploading' ||
                req.status === 'fulfilled';
              return (
                <div
                  key={req.id}
                  className="rounded-lg border border-[#E5E2DC] bg-white p-2.5 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-semibold text-[#141413]">
                        {req.title}
                      </div>
                      <div className="text-[11px] text-[#525866]">
                        {req.status === 'fulfilled'
                          ? `${req.fileCount} uploaded (${formatBytes(req.totalBytes)})`
                          : req.status === 'pending'
                            ? `Waiting · ${formatRelativeExpiry(req.linkExpiresAt)}`
                            : req.encryptionMode === 'e2ee_passphrase'
                              ? 'Zero-Knowledge'
                              : 'Standard SSE-C'}
                      </div>
                    </div>
                    <StatusBadge status={req.status} />
                  </div>

                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    {req.status === 'pending' && (
                      <button
                        type="button"
                        onClick={() => handleCopy(req.id, req.requestUrl)}
                        className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] px-2 py-1 text-[11px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
                      >
                        {copiedId === req.id ? (
                          <Check className="h-3 w-3 text-green-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === req.id ? 'Copied' : 'Copy Link'}
                      </button>
                    )}
                    {req.status === 'fulfilled' && (
                      <a
                        href={DASHBOARD_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded border border-[#E6511A]/40 bg-[#FFF3EE] px-2 py-1 text-[11px] font-semibold text-[#C84312] hover:bg-[#FFE5D9]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Download
                      </a>
                    )}
                    {canRevoke && (
                      <button
                        type="button"
                        disabled={revokingId === req.id}
                        onClick={() => handleRevokeRequest(req.id)}
                        className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      <a
        href={DASHBOARD_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5E2DC] bg-white px-3 py-2 text-[12px] font-semibold text-[#141413] hover:bg-[#F6F4F0]"
      >
        <ExternalLink className="h-3.5 w-3.5 text-[#E6511A]" />
        Open Full Dashboard
      </a>
    </div>
  );
};
