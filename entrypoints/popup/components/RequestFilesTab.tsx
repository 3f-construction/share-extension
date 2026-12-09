import React, { useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Upload } from 'lucide-react';
import { EXPIRY_OPTIONS, RETENTION_OPTIONS, formatExpiryDate } from '../../../lib/config';
import { bgClient } from '../../../lib/runtime-client';
import {
  StrictEmailSchema,
  generateStrongPassphrase,
  type FileRequestEncryptionMode,
  type OwnerFileRequestSummary,
} from '../../../lib/shared-crypto';

export const RequestFilesTab: React.FC<{ onAuthRequired?: () => void }> = ({ onAuthRequired }) => {
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [sendInviteEmail, setSendInviteEmail] = useState(false);
  const [linkExpiresInSeconds, setLinkExpiresInSeconds] = useState<number>(7 * 24 * 60 * 60);
  const [retentionDays, setRetentionDays] = useState<number>(14);
  const [encryptionMode, setEncryptionMode] = useState<FileRequestEncryptionMode>('r2_ssec');
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [burnAfterDownload, setBurnAfterDownload] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    request: OwnerFileRequestSummary;
    inviteSent: boolean;
    passphrase?: string;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Enter a title for this file request.');
      return;
    }

    const trimmedEmail = recipientEmail.trim();
    if (trimmedEmail && !StrictEmailSchema.safeParse(trimmedEmail).success) {
      setError('Enter a valid recipient email address.');
      return;
    }
    if (sendInviteEmail && !trimmedEmail) {
      setError('Recipient email is required to send an invitation email.');
      return;
    }
    if (encryptionMode === 'e2ee_passphrase' && passphrase.trim().length < 6) {
      setError('Passphrase must be at least 6 characters for Zero-Knowledge mode.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await bgClient.createFileRequest({
        title: trimmedTitle,
        instructions: instructions.trim() || undefined,
        recipientEmail: trimmedEmail || undefined,
        sendInviteEmail: Boolean(sendInviteEmail && trimmedEmail),
        linkExpiresInSeconds,
        retentionDays,
        burnAfterDownload,
        notifyOnUpload: true,
        encryptionMode,
        passphrase: encryptionMode === 'e2ee_passphrase' ? passphrase : undefined,
      });

      setCreated({
        request: res.request,
        inviteSent: res.inviteSent,
        passphrase: encryptionMode === 'e2ee_passphrase' ? passphrase : undefined,
      });
    } catch (err) {
      const eObj = err as Error & { authRequired?: boolean };
      if (eObj.authRequired) {
        onAuthRequired?.();
      }
      setError(eObj.message || 'Failed to create file request');
    } finally {
      setSubmitting(false);
    }
  };

  const copy = async (text: string, which: 'url' | 'pass') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'url') {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      } else {
        setCopiedPass(true);
        setTimeout(() => setCopiedPass(false), 2000);
      }
    } catch {
      // ignore
    }
  };

  if (created) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-green-100 text-green-700">
              <Check className="h-3.5 w-3.5" />
            </span>
            <div>
              <div className="text-[13px] font-bold text-[#141413]">One-Time Upload Link Ready</div>
              <div className="text-[11px] text-[#525866]">
                Expires {formatExpiryDate(created.request.linkExpiresAt)}
                {created.inviteSent ? ' · Invite email sent' : ''}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[#E5E2DC] bg-[#F6F4F0] p-2.5 font-mono text-[11px] break-all">
            {created.request.requestUrl}
          </div>

          <button
            type="button"
            onClick={() => copy(created.request.requestUrl, 'url')}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E6511A] px-3 py-2 text-[12px] font-semibold text-white hover:bg-[#C84312] cursor-pointer"
          >
            {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedUrl ? 'Upload Link Copied!' : 'Copy Upload Link'}
          </button>

          {created.passphrase && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 space-y-2">
              <div className="text-[11px] font-semibold text-amber-900">
                Save your decryption passphrase (never stored on server):
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-white px-2 py-1 font-mono text-[11px]">
                  {created.passphrase}
                </code>
                <button
                  type="button"
                  onClick={() => copy(created.passphrase!, 'pass')}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
                >
                  {copiedPass ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedPass ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setCreated(null);
            setTitle('');
            setInstructions('');
            setRecipientEmail('');
            setPassphrase('');
          }}
          className="w-full rounded-lg border border-[#E5E2DC] bg-white px-3 py-2 text-[12px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
        >
          Create Another Request
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-[#E5E2DC] bg-white p-3 space-y-2.5">
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
            Request Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={140}
            placeholder="e.g., Signed W-9 & COI — Oak Ridge"
            className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] outline-none focus:border-[#E6511A] focus:bg-white"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
            Instructions (optional)
          </label>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder="Let the uploader know what files to send…"
            className="w-full resize-none rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] outline-none focus:border-[#E6511A] focus:bg-white"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
            Recipient Email (optional)
          </label>
          <input
            type="email"
            value={recipientEmail}
            onChange={(e) => setRecipientEmail(e.target.value)}
            placeholder="subcontractor@company.com"
            className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] outline-none focus:border-[#E6511A] focus:bg-white"
          />
          {recipientEmail.trim().length > 0 && (
            <label className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#525866] cursor-pointer">
              <input
                type="checkbox"
                checked={sendInviteEmail}
                onChange={(e) => setSendInviteEmail(e.target.checked)}
                className="accent-[#E6511A]"
              />
              Send one-time invite email automatically
            </label>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
              Link Expiry
            </label>
            <select
              value={linkExpiresInSeconds}
              onChange={(e) => setLinkExpiresInSeconds(Number(e.target.value))}
              className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2 py-1.5 text-[12px] outline-none focus:border-[#E6511A]"
            >
              {EXPIRY_OPTIONS.map((opt) => (
                <option key={opt.seconds} value={opt.seconds}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-[#525866]">Retention</label>
            <select
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value))}
              className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2 py-1.5 text-[12px] outline-none focus:border-[#E6511A]"
            >
              {RETENTION_OPTIONS.map((opt) => (
                <option key={opt.days} value={opt.days}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
            Encryption Mode
          </label>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#F6F4F0] p-0.5">
            <button
              type="button"
              onClick={() => setEncryptionMode('r2_ssec')}
              className={`rounded-md px-2 py-1.5 text-[11px] font-semibold cursor-pointer ${
                encryptionMode === 'r2_ssec'
                  ? 'bg-white text-[#E6511A] shadow-xs'
                  : 'text-[#525866]'
              }`}
            >
              Standard SSE-C
            </button>
            <button
              type="button"
              onClick={() => setEncryptionMode('e2ee_passphrase')}
              className={`rounded-md px-2 py-1.5 text-[11px] font-semibold cursor-pointer ${
                encryptionMode === 'e2ee_passphrase'
                  ? 'bg-white text-[#E6511A] shadow-xs'
                  : 'text-[#525866]'
              }`}
            >
              Zero-Knowledge
            </button>
          </div>
        </div>

        {encryptionMode === 'e2ee_passphrase' && (
          <div className="flex gap-1">
            <div className="relative flex-1">
              <input
                type={showPassphrase ? 'text' : 'password'}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Your decryption passphrase"
                className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] py-1.5 pl-2.5 pr-8 text-[12px] outline-none focus:border-[#E6511A] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => setShowPassphrase((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#525866] cursor-pointer"
              >
                {showPassphrase ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setPassphrase(generateStrongPassphrase());
                setShowPassphrase(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[#E5E2DC] bg-white px-2 py-1.5 text-[11px] font-semibold hover:bg-[#F6F4F0] cursor-pointer"
            >
              <KeyRound className="h-3 w-3" />
              Generate
            </button>
          </div>
        )}

        <label className="flex items-center justify-between text-[12px] cursor-pointer">
          <span>Burn files after I download them</span>
          <input
            type="checkbox"
            checked={burnAfterDownload}
            onChange={(e) => setBurnAfterDownload(e.target.checked)}
            className="accent-[#E6511A]"
          />
        </label>
      </div>

      <button
        type="submit"
        disabled={submitting || !title.trim()}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#E6511A] px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-[#C84312] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        <Upload className="h-3.5 w-3.5" />
        {submitting ? 'Generating Link…' : 'Create One-Time Request Link'}
      </button>
    </form>
  );
};
