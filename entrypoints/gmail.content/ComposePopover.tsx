import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Lock,
  Mail,
  Paperclip,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AuthStateSnapshot } from '../../lib/auth';
import {
  EXPIRY_OPTIONS,
  RETENTION_OPTIONS,
  formatBytes,
  formatSpeed,
} from '../../lib/config';
import type { UploadProgressPayload } from '../../lib/messages';
import { bgClient } from '../../lib/runtime-client';
import {
  DEFAULT_MAX_SHARE_BYTES,
  MAX_FILES_PER_SHARE,
  RecipientInputSchema,
  generateStrongPassphrase,
  type AccessMode,
  type FileRequestEncryptionMode,
} from '../../lib/shared-crypto';
import { runStreamingUpload } from '../../lib/upload-port-client';
import { buildFileRequestCardHtml, buildShareCardHtml } from './card-template';

export interface ComposePopoverProps {
  anchorRect: DOMRect;
  initialRecipients: string[];
  initialSubject: string;
  initialFiles?: File[];
  onInsertHtml: (html: string) => void;
  onUploadStateChange: (uploading: boolean, percent: number) => void;
  onClose: () => void;
}

type PopoverMode = 'send' | 'request';
type PrimaryProtection = 'open' | 'email_otp' | 'password';

const POPOVER_WIDTH = 380;
const VIEWPORT_MARGIN = 12;

export function BrandBadge() {
  return (
    <span
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#E6511A] text-[11px] font-extrabold tracking-tight text-white shadow-xs"
      style={{ fontFamily: 'var(--font-display)' }}
    >
      3F
    </span>
  );
}

export const ComposePopover: React.FC<ComposePopoverProps> = ({
  anchorRect,
  initialRecipients,
  initialSubject,
  initialFiles,
  onInsertHtml,
  onUploadStateChange,
  onClose,
}) => {
  const [auth, setAuth] = useState<AuthStateSnapshot | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);

  const [mode, setMode] = useState<PopoverMode>('send');
  const [error, setError] = useState<string | null>(null);

  // Send Files state
  const [files, setFiles] = useState<File[]>(() => initialFiles ?? []);
  const [isDragOver, setIsDragOver] = useState(false);
  const [protection, setProtection] = useState<PrimaryProtection>('open');
  const [stackPassword, setStackPassword] = useState(false);
  const [recipients, setRecipients] = useState<string[]>(() => initialRecipients);
  const [recipientInput, setRecipientInput] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [expiresInSeconds, setExpiresInSeconds] = useState<number>(7 * 24 * 60 * 60);
  const [oneClickBurn, setOneClickBurn] = useState(false);
  const [notifyOnDownload, setNotifyOnDownload] = useState(false);

  // Upload progress state
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<UploadProgressPayload | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Post-insert secret toast (password / E2EE passphrase — NEVER auto-inserted into Gmail!)
  const [secretToast, setSecretToast] = useState<{
    message: string;
    secretLabel: string;
    secretValue: string;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Request Files state
  const [reqTitle, setReqTitle] = useState(() => initialSubject || '');
  const [reqInstructions, setReqInstructions] = useState('');
  const [reqExpirySeconds, setReqExpirySeconds] = useState<number>(7 * 24 * 60 * 60);
  const [reqRetentionDays, setReqRetentionDays] = useState<number>(14);
  const [reqEncryptionMode, setReqEncryptionMode] =
    useState<FileRequestEncryptionMode>('r2_ssec');
  const [reqPassphrase, setReqPassphrase] = useState('');
  const [showReqPassphrase, setShowReqPassphrase] = useState(false);
  const [reqBurnAfterDownload, setReqBurnAfterDownload] = useState(false);
  const [creatingRequest, setCreatingRequest] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number }>({
    top: Math.max(VIEWPORT_MARGIN, anchorRect.top - 440),
    left: Math.max(VIEWPORT_MARGIN, anchorRect.left - POPOVER_WIDTH + 28),
  });

  // Load auth state on mount
  useEffect(() => {
    let active = true;
    bgClient
      .getAuthState()
      .then((state) => {
        if (active) {
          setAuth(state);
          setAuthLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setAuth({ authenticated: false, user: null });
          setAuthLoading(false);
        }
      });

    const listener = (msg: unknown) => {
      const evt = msg as { type?: string; state?: AuthStateSnapshot } | undefined;
      if (evt?.type === 'AUTH_STATE_CHANGED' && evt.state && active) {
        setAuth(evt.state);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      active = false;
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  // Recompute floating position cleanly within viewport bounds
  const updatePosition = useCallback(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardHeight = cardRef.current?.offsetHeight ?? 440;

    let left = anchorRect.left - POPOVER_WIDTH / 2 + anchorRect.width / 2;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - POPOVER_WIDTH - VIEWPORT_MARGIN));

    // Prefer opening above the Gmail toolbar; flip below if insufficient space
    let top = anchorRect.top - cardHeight - 10;
    if (top < VIEWPORT_MARGIN) {
      top = Math.min(anchorRect.bottom + 10, vh - cardHeight - VIEWPORT_MARGIN);
    }
    top = Math.max(VIEWPORT_MARGIN, top);
    setPosition({ top, left });
  }, [anchorRect]);

  useEffect(() => {
    updatePosition();
    const id = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('resize', updatePosition);
    };
  }, [updatePosition, mode, files.length, protection, stackPassword, reqEncryptionMode, auth, secretToast, error]);

  // Escape key closes popover unless actively uploading
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !uploading && !creatingRequest) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, uploading, creatingRequest]);

  const totalPlaintextBytes = useMemo(
    () => files.reduce((sum, f) => sum + f.size, 0),
    [files],
  );

  const effectiveAccessMode: AccessMode = useMemo(() => {
    if (protection === 'open') return 'unprotected';
    if (protection === 'password') return 'password';
    return stackPassword ? 'email_otp_and_password' : 'email_otp';
  }, [protection, stackPassword]);

  const needsPassword =
    effectiveAccessMode === 'password' || effectiveAccessMode === 'email_otp_and_password';

  const handleSignIn = async () => {
    setError(null);
    setSigningIn(true);
    try {
      const state = await bgClient.login();
      setAuth(state);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSigningIn(false);
    }
  };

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

  const removeFile = (index: number) => {
    setError(null);
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const commitRecipientInput = () => {
    const raw = recipientInput.trim();
    if (!raw) return;
    const tokens = raw.split(/[,;\s]+/).filter(Boolean);
    const invalid: string[] = [];
    const next = new Set(recipients);

    for (const token of tokens) {
      const parsed = RecipientInputSchema.safeParse(token);
      if (parsed.success) {
        next.add(parsed.data);
      } else {
        invalid.push(token);
      }
    }

    setRecipients(Array.from(next));
    if (invalid.length > 0) {
      setError(`Invalid email or @domain rule: ${invalid.join(', ')}`);
      setRecipientInput(invalid.join(', '));
    } else {
      setError(null);
      setRecipientInput('');
    }
  };

  const handleEncryptAndInsert = async () => {
    setError(null);

    if (files.length === 0) {
      setError('Select at least one file to attach.');
      return;
    }
    if (files.length > MAX_FILES_PER_SHARE) {
      setError(`Maximum ${MAX_FILES_PER_SHARE} files allowed per share.`);
      return;
    }
    if (totalPlaintextBytes > DEFAULT_MAX_SHARE_BYTES) {
      setError('Total file size exceeds the 1.00 GB limit.');
      return;
    }

    // Flush any uncommitted recipient text before validating
    let finalRecipients = [...recipients];
    if (
      (effectiveAccessMode === 'email_otp' || effectiveAccessMode === 'email_otp_and_password') &&
      recipientInput.trim()
    ) {
      const tokens = recipientInput.trim().split(/[,;\s]+/).filter(Boolean);
      for (const token of tokens) {
        const parsed = RecipientInputSchema.safeParse(token);
        if (!parsed.success) {
          setError(`Invalid email or @domain rule: ${token}`);
          return;
        }
        if (!finalRecipients.includes(parsed.data)) {
          finalRecipients.push(parsed.data);
        }
      }
      setRecipients(finalRecipients);
      setRecipientInput('');
    }

    if (
      (effectiveAccessMode === 'email_otp' || effectiveAccessMode === 'email_otp_and_password') &&
      finalRecipients.length === 0
    ) {
      setError('Add at least one recipient email or @domain.com rule.');
      return;
    }
    if (needsPassword && password.length < 4) {
      setError('Enter a password (at least 4 characters) or click Generate.');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setProgress({
      phase: 'preparing',
      uploadedBytes: 0,
      totalBytes: totalPlaintextBytes,
      speedBytesPerSec: 0,
      activeFileName: files[0]!.name,
    });
    onUploadStateChange(true, 4);

    try {
      const result = await runStreamingUpload({
        source: 'gmail',
        files,
        accessMode: effectiveAccessMode,
        password: needsPassword ? password : undefined,
        recipients:
          effectiveAccessMode === 'email_otp' || effectiveAccessMode === 'email_otp_and_password'
            ? finalRecipients
            : undefined,
        expiresInSeconds,
        maxDownloads: oneClickBurn ? 1 : null,
        title: initialSubject || undefined,
        senderLabel: initialSubject || files[0]?.name,
        notifyOnDownload,
        // Always false from Gmail Compose (user sends the email themselves)
        emailLinkDirectly: false,
        signal: controller.signal,
        onProgress: (p) => {
          setProgress(p);
          const pct =
            p.phase === 'finalizing'
              ? 98
              : p.totalBytes > 0
                ? Math.min(95, Math.max(5, Math.round((p.uploadedBytes / p.totalBytes) * 100)))
                : 10;
          onUploadStateChange(true, pct);
        },
      });

      const cardHtml = buildShareCardHtml({
        shareUrl: result.shareUrl,
        files: result.files,
        totalPlaintextBytes: result.totalPlaintextBytes,
        expiresAt: result.expiresAt,
        accessMode: effectiveAccessMode,
        isOneClick: oneClickBurn,
        title: initialSubject || undefined,
      });

      onInsertHtml(cardHtml);
      onUploadStateChange(false, 0);
      setUploading(false);

      // Never auto-insert password into Gmail body; show copy-password confirmation toast instead
      if (needsPassword) {
        setSecretToast({
          message: 'Card inserted — share the password separately via SMS/phone.',
          secretLabel: 'Copy Password',
          secretValue: password,
        });
      } else {
        onClose();
      }
    } catch (err) {
      onUploadStateChange(false, 0);
      setUploading(false);
      setProgress(null);
      const msg = err instanceof Error ? err.message : 'Upload failed';
      if (msg !== 'Upload cancelled') {
        setError(msg);
      }
    } finally {
      abortRef.current = null;
    }
  };

  const handleCancelUpload = () => {
    abortRef.current?.abort();
  };

  const handleCreateRequest = async () => {
    setError(null);
    const trimmedTitle = reqTitle.trim();
    if (!trimmedTitle) {
      setError('Enter a title for the file request.');
      return;
    }
    if (reqEncryptionMode === 'e2ee_passphrase' && reqPassphrase.trim().length < 6) {
      setError('Passphrase must be at least 6 characters for Zero-Knowledge mode.');
      return;
    }

    setCreatingRequest(true);
    try {
      const created = await bgClient.createFileRequest({
        title: trimmedTitle,
        instructions: reqInstructions.trim() || undefined,
        linkExpiresInSeconds: reqExpirySeconds,
        retentionDays: reqRetentionDays,
        burnAfterDownload: reqBurnAfterDownload,
        notifyOnUpload: true,
        encryptionMode: reqEncryptionMode,
        passphrase: reqEncryptionMode === 'e2ee_passphrase' ? reqPassphrase : undefined,
        sendInviteEmail: false,
      });

      const cardHtml = buildFileRequestCardHtml({
        requestUrl: created.request.requestUrl,
        title: created.request.title,
        instructions: created.request.instructions ?? undefined,
        linkExpiresAt: created.request.linkExpiresAt,
        encryptionMode: created.request.encryptionMode,
      });

      onInsertHtml(cardHtml);
      setCreatingRequest(false);

      if (reqEncryptionMode === 'e2ee_passphrase') {
        setSecretToast({
          message:
            'Request card inserted — save your decryption passphrase! It is never stored on the server.',
          secretLabel: 'Copy Passphrase',
          secretValue: reqPassphrase,
        });
      } else {
        onClose();
      }
    } catch (err) {
      setCreatingRequest(false);
      setError(err instanceof Error ? err.message : 'Failed to create file request');
    }
  };

  const handleCopySecret = async () => {
    if (!secretToast) return;
    try {
      await navigator.clipboard.writeText(secretToast.secretValue);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // ignore clipboard denial
    }
  };

  const progressPercent = useMemo(() => {
    if (!progress) return 0;
    if (progress.phase === 'finalizing') return 100;
    if (progress.phase === 'preparing') return 5;
    if (progress.totalBytes <= 0) return 0;
    return Math.min(99, Math.round((progress.uploadedBytes / progress.totalBytes) * 100));
  }, [progress]);

  const progressStatusLabel = useMemo(() => {
    if (!progress) return '';
    if (progress.phase === 'preparing') return 'Encrypting locally…';
    if (progress.phase === 'finalizing') return 'Finalizing…';
    const speed = formatSpeed(progress.speedBytesPerSec);
    return `Uploading ${progressPercent}% (${formatBytes(progress.uploadedBytes)} / ${formatBytes(progress.totalBytes)})${speed ? ` · ${speed}` : ''}`;
  }, [progress, progressPercent]);

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label="3F Secure Share"
      style={{
        position: 'fixed',
        top: `${position.top}px`,
        left: `${position.left}px`,
        width: `${POPOVER_WIDTH}px`,
        zIndex: 2147483640,
      }}
      className="overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F6F4F0] text-[#141413] shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[#E5E2DC] bg-white px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <BrandBadge />
          <span
            className="text-[13px] font-bold tracking-tight text-[#141413]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            3F Secure Share
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {auth?.authenticated && !uploading && !secretToast && (
            <div className="inline-flex rounded-lg bg-[#F6F4F0] p-0.5 border border-[#E5E2DC]">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('send');
                }}
                className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  mode === 'send'
                    ? 'bg-white text-[#141413] shadow-xs'
                    : 'text-[#525866] hover:text-[#141413]'
                }`}
              >
                Send Files
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('request');
                }}
                className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  mode === 'request'
                    ? 'bg-white text-[#141413] shadow-xs'
                    : 'text-[#525866] hover:text-[#141413]'
                }`}
              >
                Request Files
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={uploading ? handleCancelUpload : onClose}
            aria-label="Close 3F Secure Share"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#525866] hover:bg-[#F6F4F0] hover:text-[#141413] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="max-h-[75vh] overflow-y-auto p-3.5">
        {error && (
          <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
            {error}
          </div>
        )}

        {authLoading ? (
          <div className="flex items-center justify-center py-8 text-[12px] text-[#525866]">
            Checking 3F session…
          </div>
        ) : !auth?.authenticated ? (
          /* Auth Gate */
          <div className="rounded-lg border border-[#E5E2DC] bg-white p-4 text-center">
            <div className="mx-auto mb-2.5 inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#FFF3EE] text-[#E6511A]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h3
              className="mb-1 text-[14px] font-bold text-[#141413]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Sign in to attach encrypted files
            </h3>
            <p className="mb-4 text-[12px] text-[#525866]">
              Send up to 1 GB with zero-knowledge AES-256-GCM encryption directly from Gmail.
            </p>
            <button
              type="button"
              onClick={handleSignIn}
              disabled={signingIn}
              className="w-full rounded-lg bg-[#E6511A] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#C84312] disabled:opacity-60 cursor-pointer"
            >
              {signingIn ? 'Signing in…' : 'Sign in with 3F Google SSO'}
            </button>
          </div>
        ) : secretToast ? (
          /* Post-insert confirmation toast for password / E2EE passphrase */
          <div className="rounded-lg border border-[#E5E2DC] bg-white p-4">
            <div className="mb-2 flex items-center gap-2 text-[#16A34A]">
              <Check className="h-4 w-4 shrink-0" />
              <span className="text-[13px] font-semibold text-[#141413]">
                Secure card inserted
              </span>
            </div>
            <p className="mb-3 text-[12px] text-[#525866]">{secretToast.message}</p>
            <div className="mb-3 flex items-center justify-between rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-2 font-mono text-[12px] text-[#141413]">
              <span className="truncate">{secretToast.secretValue}</span>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCopySecret}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#E6511A] px-3 py-2 text-[12px] font-semibold text-white hover:bg-[#C84312] cursor-pointer"
              >
                {copiedSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedSecret ? 'Copied!' : secretToast.secretLabel}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#E5E2DC] bg-white px-3 py-2 text-[12px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        ) : uploading ? (
          /* Active Upload Progress View */
          <div className="rounded-lg border border-[#E5E2DC] bg-white p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#141413]">
                {progress?.phase === 'preparing'
                  ? 'Encrypting locally…'
                  : progress?.phase === 'finalizing'
                    ? 'Finalizing secure share…'
                    : 'Encrypting & Uploading…'}
              </span>
              <span className="text-[12px] font-bold text-[#E6511A]">{progressPercent}%</span>
            </div>
            <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-[#F6F4F0]">
              <div
                className="h-full rounded-full bg-[#E6511A] transition-all duration-150"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="mb-3 truncate text-[11px] text-[#525866]">{progressStatusLabel}</div>
            {progress?.activeFileName && (
              <div className="mb-3 flex items-center gap-1.5 truncate rounded-md bg-[#F6F4F0] px-2.5 py-1.5 text-[11px] text-[#525866]">
                <FileText className="h-3.5 w-3.5 shrink-0 text-[#E6511A]" />
                <span className="truncate">{progress.activeFileName}</span>
              </div>
            )}
            <button
              type="button"
              onClick={handleCancelUpload}
              className="w-full rounded-lg border border-red-200 bg-white px-3 py-2 text-[12px] font-semibold text-red-600 hover:bg-red-50 cursor-pointer"
            >
              Cancel Upload
            </button>
          </div>
        ) : mode === 'send' ? (
          /* Send Files View */
          <div className="space-y-3">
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
                if (e.dataTransfer?.files) {
                  addFiles(e.dataTransfer.files);
                }
              }}
              className={`rounded-lg border-2 border-dashed p-3 text-center transition-colors ${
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
                  className="font-semibold text-[#E6511A] underline decoration-[#E6511A]/40 hover:text-[#C84312] cursor-pointer"
                >
                  Browse files
                </button>
              </div>
              <div className="mt-0.5 text-[11px] text-[#525866]">
                Up to {MAX_FILES_PER_SHARE} files · {formatBytes(totalPlaintextBytes)} / 1.00 GB
              </div>
            </div>

            {/* Selected Files List */}
            {files.length > 0 && (
              <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-[#E5E2DC] bg-white p-2">
                {files.map((file, idx) => (
                  <div
                    key={`${file.name}-${file.size}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 hover:bg-[#F6F4F0]"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Paperclip className="h-3.5 w-3.5 shrink-0 text-[#E6511A]" />
                      <span className="truncate text-[12px] text-[#141413]">{file.name}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="text-[11px] text-[#525866]">{formatBytes(file.size)}</span>
                      <button
                        type="button"
                        onClick={() => removeFile(idx)}
                        aria-label={`Remove ${file.name}`}
                        className="rounded p-0.5 text-[#525866] hover:bg-red-50 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Access Protection 3-way Segmented Control */}
            <div className="rounded-lg border border-[#E5E2DC] bg-white p-2.5">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-[#525866]">
                  Access Protection
                </span>
                <span className="text-[10px] text-[#525866]">AES-256-GCM</span>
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
                      className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'bg-white text-[#E6511A] shadow-xs'
                          : 'text-[#525866] hover:text-[#141413]'
                      }`}
                    >
                      <Icon className="h-3 w-3" />
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* Email OTP Recipients */}
              {protection === 'email_otp' && (
                <div className="mt-2.5 space-y-2">
                  <div className="flex flex-wrap gap-1">
                    {recipients.map((email) => (
                      <span
                        key={email}
                        className="inline-flex items-center gap-1 rounded-full bg-[#FFF3EE] px-2 py-0.5 text-[11px] font-medium text-[#C84312]"
                      >
                        {email}
                        <button
                          type="button"
                          onClick={() =>
                            setRecipients((prev) => prev.filter((r) => r !== email))
                          }
                          aria-label={`Remove ${email}`}
                          className="hover:text-[#141413] cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex gap-1">
                    <input
                      type="text"
                      value={recipientInput}
                      onChange={(e) => setRecipientInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          commitRecipientInput();
                        }
                      }}
                      onBlur={commitRecipientInput}
                      placeholder="Add email or @domain.com"
                      className="min-w-0 flex-1 rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] text-[#141413] outline-none focus:border-[#E6511A] focus:bg-white"
                    />
                  </div>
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

              {/* Password Field */}
              {needsPassword && (
                <div className="mt-2.5 space-y-1.5">
                  <div className="flex gap-1">
                    <div className="relative flex-1">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter passphrase"
                        className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] py-1.5 pl-2.5 pr-8 text-[12px] text-[#141413] outline-none focus:border-[#E6511A] focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label="Toggle password visibility"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[#525866] hover:text-[#141413] cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPassword(generateStrongPassphrase());
                        setShowPassword(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#E5E2DC] bg-white px-2 py-1.5 text-[11px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Generate
                    </button>
                  </div>
                  <p className="text-[10px] text-[#525866]">
                    Never inserted into the email body — share separately via SMS or phone.
                  </p>
                </div>
              )}
            </div>

            {/* Compact Options Row */}
            <div className="rounded-lg border border-[#E5E2DC] bg-white p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-[#525866]">Expires in</label>
                <select
                  value={expiresInSeconds}
                  onChange={(e) => setExpiresInSeconds(Number(e.target.value))}
                  className="rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2 py-1 text-[12px] font-medium text-[#141413] outline-none focus:border-[#E6511A]"
                >
                  {EXPIRY_OPTIONS.map((opt) => (
                    <option key={opt.seconds} value={opt.seconds}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center justify-between text-[12px] text-[#141413] cursor-pointer">
                <span>One-Click (Burn after 1 download)</span>
                <input
                  type="checkbox"
                  checked={oneClickBurn}
                  onChange={(e) => setOneClickBurn(e.target.checked)}
                  className="accent-[#E6511A]"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#141413] cursor-pointer">
                <span>Email me a receipt when downloaded</span>
                <input
                  type="checkbox"
                  checked={notifyOnDownload}
                  onChange={(e) => setNotifyOnDownload(e.target.checked)}
                  className="accent-[#E6511A]"
                />
              </label>
            </div>

            {/* Primary CTA */}
            <button
              type="button"
              onClick={handleEncryptAndInsert}
              disabled={files.length === 0 || totalPlaintextBytes > DEFAULT_MAX_SHARE_BYTES}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#E6511A] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#C84312] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" />
              Encrypt &amp; Insert into Email
            </button>
          </div>
        ) : (
          /* Request Files View */
          <div className="space-y-3">
            <div className="rounded-lg border border-[#E5E2DC] bg-white p-3 space-y-2.5">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
                  Request Title
                </label>
                <input
                  type="text"
                  value={reqTitle}
                  onChange={(e) => setReqTitle(e.target.value)}
                  maxLength={140}
                  placeholder="e.g., Signed Subcontract & COI"
                  className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] text-[#141413] outline-none focus:border-[#E6511A] focus:bg-white"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
                  Instructions (optional)
                </label>
                <textarea
                  value={reqInstructions}
                  onChange={(e) => setReqInstructions(e.target.value)}
                  rows={2}
                  maxLength={2000}
                  placeholder="Upload PDF drawings or certificates here…"
                  className="w-full resize-none rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2.5 py-1.5 text-[12px] text-[#141413] outline-none focus:border-[#E6511A] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
                    Link Expiry
                  </label>
                  <select
                    value={reqExpirySeconds}
                    onChange={(e) => setReqExpirySeconds(Number(e.target.value))}
                    className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2 py-1.5 text-[12px] text-[#141413] outline-none focus:border-[#E6511A]"
                  >
                    {EXPIRY_OPTIONS.map((opt) => (
                      <option key={opt.seconds} value={opt.seconds}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
                    Retention
                  </label>
                  <select
                    value={reqRetentionDays}
                    onChange={(e) => setReqRetentionDays(Number(e.target.value))}
                    className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] px-2 py-1.5 text-[12px] text-[#141413] outline-none focus:border-[#E6511A]"
                  >
                    {RETENTION_OPTIONS.map((opt) => (
                      <option key={opt.days} value={opt.days}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Encryption Mode */}
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#525866]">
                  Encryption Mode
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#F6F4F0] p-0.5">
                  <button
                    type="button"
                    onClick={() => setReqEncryptionMode('r2_ssec')}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                      reqEncryptionMode === 'r2_ssec'
                        ? 'bg-white text-[#E6511A] shadow-xs'
                        : 'text-[#525866] hover:text-[#141413]'
                    }`}
                  >
                    Standard SSE-C
                  </button>
                  <button
                    type="button"
                    onClick={() => setReqEncryptionMode('e2ee_passphrase')}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                      reqEncryptionMode === 'e2ee_passphrase'
                        ? 'bg-white text-[#E6511A] shadow-xs'
                        : 'text-[#525866] hover:text-[#141413]'
                    }`}
                  >
                    Zero-Knowledge
                  </button>
                </div>
              </div>

              {reqEncryptionMode === 'e2ee_passphrase' && (
                <div className="space-y-1.5">
                  <div className="flex gap-1">
                    <div className="relative flex-1">
                      <input
                        type={showReqPassphrase ? 'text' : 'password'}
                        value={reqPassphrase}
                        onChange={(e) => setReqPassphrase(e.target.value)}
                        placeholder="Decryption passphrase (you keep this)"
                        className="w-full rounded-md border border-[#E5E2DC] bg-[#F6F4F0] py-1.5 pl-2.5 pr-8 text-[12px] text-[#141413] outline-none focus:border-[#E6511A] focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowReqPassphrase((v) => !v)}
                        aria-label="Toggle passphrase visibility"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[#525866] hover:text-[#141413] cursor-pointer"
                      >
                        {showReqPassphrase ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setReqPassphrase(generateStrongPassphrase());
                        setShowReqPassphrase(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#E5E2DC] bg-white px-2 py-1.5 text-[11px] font-semibold text-[#141413] hover:bg-[#F6F4F0] cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      Generate
                    </button>
                  </div>
                  <p className="text-[10px] text-[#525866]">
                    Only you need this passphrase to decrypt the uploaded files later.
                  </p>
                </div>
              )}

              <label className="flex items-center justify-between text-[12px] text-[#141413] cursor-pointer">
                <span>Burn files after I download them</span>
                <input
                  type="checkbox"
                  checked={reqBurnAfterDownload}
                  onChange={(e) => setReqBurnAfterDownload(e.target.checked)}
                  className="accent-[#E6511A]"
                />
              </label>
            </div>

            <button
              type="button"
              onClick={handleCreateRequest}
              disabled={creatingRequest || !reqTitle.trim()}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#E6511A] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#C84312] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              {creatingRequest ? 'Creating Upload Link…' : 'Create & Insert Upload Link'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export interface LargeFileNudgeBannerProps {
  onUseThreeF: () => void;
  onDismiss: () => void;
}

export const LargeFileNudgeBanner: React.FC<LargeFileNudgeBannerProps> = ({
  onUseThreeF,
  onDismiss,
}) => {
  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        bottom: '20px',
        right: '24px',
        zIndex: 2147483635,
      }}
      className="flex max-w-sm items-center gap-3 rounded-xl border border-[#E6511A]/30 bg-white px-3.5 py-2.5 text-[#141413] shadow-xl"
    >
      <BrandBadge />
      <div className="min-w-0 flex-1 text-[12px] leading-snug">
        <span className="font-semibold">Large file detected.</span> Send up to 1 GB encrypted with{' '}
        <span className="font-semibold text-[#E6511A]">3F Secure Share</span> instead.
      </div>
      <button
        type="button"
        onClick={onUseThreeF}
        className="shrink-0 rounded-md bg-[#E6511A] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#C84312] cursor-pointer"
      >
        Attach
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss large file suggestion"
        className="shrink-0 rounded p-0.5 text-[#525866] hover:bg-[#F6F4F0] hover:text-[#141413] cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
