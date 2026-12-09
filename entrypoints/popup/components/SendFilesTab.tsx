import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Lock,
  Mail,
  Paperclip,
  QrCode,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { EXPIRY_OPTIONS, formatBytes, formatExpiryDate, formatSpeed } from '../../../lib/config';
import type { UploadCompletePayload, UploadProgressPayload } from '../../../lib/messages';
import {
  DEFAULT_MAX_SHARE_BYTES,
  MAX_FILES_PER_SHARE,
  RecipientInputSchema,
  StrictEmailSchema,
  generateStrongPassphrase,
  type AccessMode,
} from '../../../lib/shared-crypto';
import { runStreamingUpload } from '../../../lib/upload-port-client';

type PrimaryProtection = 'open' | 'email_otp' | 'password';

export const SendFilesTab: React.FC<{ onAuthRequired?: () => void }> = ({ onAuthRequired }) => {
  const [files, setFiles] = useState<File[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [title, setTitle] = useState('');
  const [protection, setProtection] = useState<PrimaryProtection>('open');
  const [stackPassword, setStackPassword] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [emailLinkDirectly, setEmailLinkDirectly] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [expiresInSeconds, setExpiresInSeconds] = useState<number>(7 * 24 * 60 * 60);
  const [oneClickBurn, setOneClickBurn] = useState(false);
  const [notifyOnDownload, setNotifyOnDownload] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<UploadProgressPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [completed, setCompleted] = useState<{
    result: UploadCompletePayload;
    password?: string;
  } | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedPwd, setCopiedPwd] = useState(false);

  const totalBytes = useMemo(() => files.reduce((s, f) => s + f.size, 0), [files]);

  const effectiveAccessMode: AccessMode = useMemo(() => {
    if (protection === 'open') return 'unprotected';
    if (protection === 'password') return 'password';
    return stackPassword ? 'email_otp_and_password' : 'email_otp';
  }, [protection, stackPassword]);

  const needsPassword =
    effectiveAccessMode === 'password' || effectiveAccessMode === 'email_otp_and_password';

  // Generate QR code locally (never sends secret #fragment over the network)
  useEffect(() => {
    if (!completed || !showQr) {
      setQrDataUrl(null);
      return;
    }
    let active = true;
    QRCode.toDataURL(completed.result.shareUrl, {
      width: 176,
      margin: 1,
      color: { dark: '#141413', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [completed, showQr]);

  const addFiles = useCallback((incoming: FileList | File[]) => {
    setError(null);
    const list = Array.from(incoming);
    if (list.length === 0) return;
    setFiles((prev) => {
      const merged = [...prev, ...list];
      if (merged.length > MAX_FILES_PER_SHARE) {
        setError(`Maximum ${MAX_FILES_PER_SHARE} files per share.`);
        return merged.slice(0, MAX_FILES_PER_SHARE);
      }
      const total = merged.reduce((s, f) => s + f.size, 0);
      if (total > DEFAULT_MAX_SHARE_BYTES) {
        setError('Total file size exceeds the 1.00 GB limit.');
      }
      return merged;
    });
  }, []);

  const commitRecipients = (): string[] | null => {
    const raw = recipientInput.trim();
    if (!raw) return recipients;
    const tokens = raw.split(/[,;\s]+/).filter(Boolean);
    const next = new Set(recipients);
    for (const token of tokens) {
      const parsed = RecipientInputSchema.safeParse(token);
      if (!parsed.success) {
        setError(`Invalid email or @domain rule: ${token}`);
        return null;
      }
      next.add(parsed.data);
    }
    const arr = Array.from(next);
    setRecipients(arr);
    setRecipientInput('');
    return arr;
  };

  const handleUpload = async () => {
    setError(null);
    if (files.length === 0) {
      setError('Select at least one file to upload.');
      return;
    }
    if (totalBytes > DEFAULT_MAX_SHARE_BYTES) {
      setError('Total file size exceeds the 1.00 GB limit.');
      return;
    }

    let finalRecipients = recipients;
    if (effectiveAccessMode === 'email_otp' || effectiveAccessMode === 'email_otp_and_password') {
      const committed = commitRecipients();
      if (!committed) return;
      finalRecipients = committed;
      if (finalRecipients.length === 0) {
        setError('Add at least one recipient email or @domain.com rule.');
        return;
      }
    }

    if (needsPassword && password.length < 4) {
      setError('Enter a password (at least 4 characters) or click Generate.');
      return;
    }

    const directEmails = finalRecipients.filter(
      (r) => StrictEmailSchema.safeParse(r).success,
    );

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setProgress({
      phase: 'preparing',
      uploadedBytes: 0,
      totalBytes,
      speedBytesPerSec: 0,
      activeFileName: files[0]!.name,
    });

    try {
      const result = await runStreamingUpload({
        source: 'popup',
        files,
        accessMode: effectiveAccessMode,
        password: needsPassword ? password : undefined,
        recipients:
          effectiveAccessMode === 'email_otp' || effectiveAccessMode === 'email_otp_and_password'
            ? finalRecipients
            : undefined,
        expiresInSeconds,
        maxDownloads: oneClickBurn ? 1 : null,
        title: title.trim() || undefined,
        senderLabel: title.trim() || files[0]?.name,
        notifyOnDownload,
        emailLinkDirectly:
          (effectiveAccessMode === 'email_otp' ||
            effectiveAccessMode === 'email_otp_and_password') &&
          emailLinkDirectly &&
          directEmails.length > 0,
        directNotifyEmails: emailLinkDirectly ? directEmails : undefined,
        signal: controller.signal,
        onProgress: setProgress,
      });

      setUploading(false);
      setCompleted({ result, password: needsPassword ? password : undefined });
      setShowQr(false);
    } catch (err) {
      setUploading(false);
      setProgress(null);
      const msg = err instanceof Error ? err.message : 'Upload failed';
      if (msg.toLowerCase().includes('sign in')) {
        onAuthRequired?.();
      }
      if (msg !== 'Upload cancelled') {
        setError(msg);
      }
    } finally {
      abortRef.current = null;
    }
  };

  const resetForm = () => {
    setCompleted(null);
    setFiles([]);
    setTitle('');
    setPassword('');
    setShowQr(false);
    setQrDataUrl(null);
    setError(null);
  };

  const copyText = async (val: string, kind: 'url' | 'pwd') => {
    try {
      await navigator.clipboard.writeText(val);
      if (kind === 'url') {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      } else {
        setCopiedPwd(true);
        setTimeout(() => setCopiedPwd(false), 2000);
      }
    } catch {
      // ignore
    }
  };

  if (completed) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-green-100 text-green-700">
              <Check className="h-3.5 w-3.5" />
            </span>
            <div>
              <div className="text-[13px] font-bold text-[#141413]">Encrypted Share Ready</div>
              <div className="text-[11px] text-[#525866]">
                {completed.result.files.length}{' '}
                {completed.result.files.length === 1 ? 'file' : 'files'} ·{' '}
                {formatBytes(completed.result.totalPlaintextBytes)} · Expires{' '}
                {formatExpiryDate(completed.result.expiresAt)}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[#E5E2DC] bg-[#F6F4F0] p-2.5 font-mono text-[11px] break-all text-[#141413]">
            {completed.result.shareUrl}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => copyText(completed.result.shareUrl, 'url')}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#E6511A] px-3 py-2 text-[12px] font-semibold text-white hover:bg-[#C84312] cursor-pointer"
            >
              {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedUrl ? 'Link Copied!' : 'Copy Secure Link'}
            </button>
            <button
              type="button"
              onClick={() => setShowQr((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-[12px] font-semibold cursor-pointer ${
                showQr
                  ? 'border-[#E6511A] bg-[#FFF3EE] text-[#E6511A]'
                  : 'border-[#E5E2DC] bg-white text-[#141413] hover:bg-[#F6F4F0]'
              }`}
              title="Toggle QR code"
            >
              <QrCode className="h-3.5 w-3.5" />
              QR
            </button>
          </div>

          {showQr && qrDataUrl && (
            <div className="flex flex-col items-center rounded-lg border border-[#E5E2DC] bg-white p-3">
              <img
                src={qrDataUrl}
                alt="3F Secure Share QR code"
                className="h-44 w-44 rounded"
              />
              <span className="mt-1.5 text-[10px] text-[#525866]">
                Generated locally — encryption key never leaves your browser
              </span>
            </div>
          )}

          {completed.password && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 space-y-2">
              <div className="text-[11px] font-semibold text-amber-900">
                Share this password separately (SMS / phone):
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-white px-2 py-1 font-mono text-[11px] text-[#141413]">
                  {completed.password}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(completed.password!, 'pwd')}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
                >
                  {copiedPwd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedPwd ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={resetForm}
          className="w-full rounded-lg border border-[#E5E2DC] bg-white px-3 py-2 text-[12px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
        >
          Send More Files
        </button>
      </div>
    );
  }

  if (uploading) {
    const pct =
      progress?.phase === 'finalizing'
        ? 100
        : progress?.phase === 'preparing'
          ? 5
          : progress && progress.totalBytes > 0
            ? Math.min(99, Math.round((progress.uploadedBytes / progress.totalBytes) * 100))
            : 0;
    const speed = progress ? formatSpeed(progress.speedBytesPerSec) : '';

    return (
      <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-semibold text-[#141413]">
            {progress?.phase === 'preparing'
              ? 'Encrypting locally…'
              : progress?.phase === 'finalizing'
                ? 'Finalizing share…'
                : 'Encrypting & Uploading…'}
          </span>
          <span className="text-[13px] font-bold text-[#E6511A]">{pct}%</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-[#F6F4F0]">
          <div
            className="h-full rounded-full bg-[#E6511A] transition-all duration-150"
            style={{ width: `${pct}%` }}
          />
        </div>
        {progress && (
          <div className="text-[11px] text-[#525866]">
            {formatBytes(progress.uploadedBytes)} / {formatBytes(progress.totalBytes)}
            {speed ? ` · ${speed}` : ''}
          </div>
        )}
        {progress?.activeFileName && (
          <div className="flex items-center gap-1.5 rounded-md bg-[#F6F4F0] px-2.5 py-1.5 text-[11px] text-[#525866]">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#E6511A]" />
            <span className="truncate">{progress.activeFileName}</span>
          </div>
        )}
        <button
          type="button"
          onClick={() => abortRef.current?.abort()}
          className="w-full rounded-lg border border-red-200 bg-white px-3 py-2 text-[12px] font-semibold text-red-600 hover:bg-red-50 cursor-pointer"
        >
          Cancel Upload
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
          {error}
        </div>
      )}

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          if (e.dataTransfer?.files) addFiles(e.dataTransfer.files);
        }}
        className={`rounded-xl border-2 border-dashed p-3.5 text-center transition-colors ${
          isDragOver
            ? 'border-[#E6511A] bg-[#FFF3EE]'
            : 'border-[#D9D4CB] bg-white hover:border-[#E6511A]/60'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <Upload className="mx-auto mb-1 h-4 w-4 text-[#E6511A]" />
        <div className="text-[12px] font-medium text-[#141413]">
          Drop files here or{' '}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="font-semibold text-[#E6511A] underline hover:text-[#C84312] cursor-pointer"
          >
            Browse files
          </button>
        </div>
        <div className="mt-0.5 text-[11px] text-[#525866]">
          Up to {MAX_FILES_PER_SHARE} files · {formatBytes(totalBytes)} / 1.00 GB
        </div>
      </div>

      {/* File List */}
      {files.length > 0 && (
        <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-[#E5E2DC] bg-white p-2">
          {files.map((file, idx) => (
            <div
              key={`${file.name}-${file.size}-${idx}`}
              className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-[#F6F4F0]"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-[#E6511A]" />
                <span className="truncate text-[12px]">{file.name}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="text-[11px] text-[#525866]">{formatBytes(file.size)}</span>
                <button
                  type="button"
                  onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded p-0.5 text-[#525866] hover:bg-red-50 hover:text-red-600 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Optional Label */}
      <input
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={120}
        placeholder="Label / title (optional, e.g. Permit Set Rev 3)"
        className="w-full rounded-lg border border-[#E5E2DC] bg-white px-3 py-2 text-[12px] text-[#141413] outline-none focus:border-[#E6511A]"
      />

      {/* Access Protection */}
      <div className="rounded-lg border border-[#E5E2DC] bg-white p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[#525866]">
            Access Protection
          </span>
          <span className="text-[10px] text-[#525866]">Zero-Knowledge</span>
        </div>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F6F4F0] p-0.5">
          {(
            [
              { id: 'open', label: 'Open Link', icon: Shield },
              { id: 'email_otp', label: 'Email OTP', icon: Mail },
              { id: 'password', label: 'Password', icon: Lock },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = protection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setError(null);
                  setProtection(item.id);
                }}
                className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold cursor-pointer ${
                  active ? 'bg-white text-[#E6511A] shadow-xs' : 'text-[#525866] hover:text-[#141413]'
                }`}
              >
                <Icon className="h-3 w-3" />
                {item.label}
              </button>
            );
          })}
        </div>

        {protection === 'email_otp' && (
          <div className="space-y-2 pt-1">
            {recipients.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {recipients.map((email) => (
                  <span
                    key={email}
                    className="inline-flex items-center gap-1 rounded-full bg-[#FFF3EE] px-2 py-0.5 text-[11px] font-medium text-[#C84312]"
                  >
                    {email}
                    <button
                      type="button"
                      onClick={() => setRecipients((prev) => prev.filter((r) => r !== email))}
                      className="cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <input
              type="text"
              value={recipientInput}
              onChange={(e) => setRecipientInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  commitRecipients();
                }
              }}
              onBlur={() => commitRecipients()}
              placeholder="Recipient email or @domain.com (Enter to add)"
              className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] outline-none focus:border-[#E6511A] focus:bg-white"
            />
            <label className="flex items-center gap-1.5 text-[11px] text-[#525866] cursor-pointer">
              <input
                type="checkbox"
                checked={emailLinkDirectly}
                onChange={(e) => setEmailLinkDirectly(e.target.checked)}
                className="accent-[#E6511A]"
              />
              Email secure link directly to exact recipients
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-[#525866] cursor-pointer">
              <input
                type="checkbox"
                checked={stackPassword}
                onChange={(e) => setStackPassword(e.target.checked)}
                className="accent-[#E6511A]"
              />
              Also require a password
            </label>
          </div>
        )}

        {needsPassword && (
          <div className="flex gap-1 pt-1">
            <div className="relative flex-1">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter passphrase"
                className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] py-1.5 pl-2.5 pr-8 text-[12px] outline-none focus:border-[#E6511A] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#525866] cursor-pointer"
              >
                {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setPassword(generateStrongPassphrase());
                setShowPassword(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[#E5E2DC] bg-white px-2 py-1.5 text-[11px] font-semibold hover:bg-[#F6F4F0] cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              Generate
            </button>
          </div>
        )}
      </div>

      {/* Options */}
      <div className="rounded-lg border border-[#E5E2DC] bg-white p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#525866]">Expires in</span>
          <select
            value={expiresInSeconds}
            onChange={(e) => setExpiresInSeconds(Number(e.target.value))}
            className="rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2 py-1 text-[12px] font-medium outline-none focus:border-[#E6511A]"
          >
            {EXPIRY_OPTIONS.map((opt) => (
              <option key={opt.seconds} value={opt.seconds}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center justify-between text-[12px] cursor-pointer">
          <span>One-Click (Burn after 1 download)</span>
          <input
            type="checkbox"
            checked={oneClickBurn}
            onChange={(e) => setOneClickBurn(e.target.checked)}
            className="accent-[#E6511A]"
          />
        </label>
        <label className="flex items-center justify-between text-[12px] cursor-pointer">
          <span>Email me a receipt when downloaded</span>
          <input
            type="checkbox"
            checked={notifyOnDownload}
            onChange={(e) => setNotifyOnDownload(e.target.checked)}
            className="accent-[#E6511A]"
          />
        </label>
      </div>

      <button
        type="button"
        onClick={handleUpload}
        disabled={files.length === 0 || totalBytes > DEFAULT_MAX_SHARE_BYTES}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#E6511A] px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-[#C84312] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        <Lock className="h-3.5 w-3.5" />
        Encrypt &amp; Generate Link
      </button>
    </div>
  );
};
