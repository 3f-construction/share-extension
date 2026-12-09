import { API_BASE_URL, formatBytes, formatExpiryDate } from '../../lib/config';
import type { AccessMode, FileRequestEncryptionMode } from '../../lib/shared-crypto';
import { findSignatureNode } from './selectors';

const ALLOWED_ORIGIN = new URL(API_BASE_URL).origin;
const MAX_DISPLAY_FILES = 5;

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function validateServiceUrl(rawUrl: string, kind: 'share' | 'request'): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid 3F Secure Share URL');
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== ALLOWED_ORIGIN) {
    throw new Error('URL origin does not match 3F Secure Share');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('URL must not contain credentials');
  }
  if (kind === 'share') {
    if (!/^\/s\/[A-Za-z0-9_-]{8,64}$/.test(parsed.pathname)) {
      throw new Error('Invalid share URL path');
    }
    if (!/^#[A-Za-z0-9_-]{43}$/.test(parsed.hash)) {
      throw new Error('Share URL is missing valid encryption key fragment');
    }
  } else {
    if (!/^\/r\/[A-Za-z0-9_-]{8,64}$/.test(parsed.pathname)) {
      throw new Error('Invalid file request URL path');
    }
  }
  return parsed.toString();
}

export interface ShareCardParams {
  shareUrl: string;
  files: Array<{ name: string; size: number }>;
  totalPlaintextBytes: number;
  expiresAt: number;
  accessMode: AccessMode;
  isOneClick: boolean;
  title?: string;
}

function describeAccessBadges(accessMode: AccessMode, isOneClick: boolean): string[] {
  const badges: string[] = ['AES-256-GCM Encrypted'];
  if (accessMode === 'email_otp' || accessMode === 'email_otp_and_password') {
    badges.push('Email Verified');
  }
  if (accessMode === 'password' || accessMode === 'email_otp_and_password') {
    badges.push('Password Protected');
  }
  if (isOneClick) {
    badges.push('One-Click Burn');
  }
  return badges;
}

/**
 * Builds a self-contained, email-client-safe HTML attachment card using <table> layout
 * and inline CSS only (compatible with Gmail web/iOS/Android, Outlook Desktop/Web, Apple Mail).
 * Strictly escapes all user-supplied strings and NEVER includes passwords.
 */
export function buildShareCardHtml(params: ShareCardParams): string {
  const safeUrl = validateServiceUrl(params.shareUrl, 'share');
  const escapedUrl = escapeHtml(safeUrl);
  const expiryText = escapeHtml(formatExpiryDate(params.expiresAt));
  const totalSizeText = escapeHtml(formatBytes(params.totalPlaintextBytes));
  const badges = describeAccessBadges(params.accessMode, params.isOneClick);
  const metaLine = escapeHtml(`${badges.join(' · ')} · Expires ${formatExpiryDate(params.expiresAt)} · ${formatBytes(params.totalPlaintextBytes)}`);

  const visibleFiles = params.files.slice(0, MAX_DISPLAY_FILES);
  const hiddenCount = Math.max(0, params.files.length - MAX_DISPLAY_FILES);

  const fileRowsHtml = visibleFiles
    .map(
      (f) =>
        `<tr>` +
        `<td style="padding:4px 0;font-size:13px;line-height:18px;color:#141413;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;word-break:break-word;">` +
        `<span style="color:#E6511A;font-weight:700;margin-right:6px;">&#9679;</span>${escapeHtml(f.name)}` +
        `</td>` +
        `<td align="right" style="padding:4px 0 4px 12px;font-size:12px;line-height:18px;color:#525866;white-space:nowrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
        `${escapeHtml(formatBytes(f.size))}` +
        `</td>` +
        `</tr>`,
    )
    .join('');

  const overflowRowHtml =
    hiddenCount > 0
      ? `<tr><td colspan="2" style="padding:4px 0 0 0;font-size:12px;line-height:16px;color:#525866;font-style:italic;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">+ ${hiddenCount} more ${hiddenCount === 1 ? 'file' : 'files'} (${totalSizeText} total)</td></tr>`
      : '';

  const titleHtml = params.title?.trim()
    ? `<tr><td style="padding:0 0 8px 0;font-size:14px;font-weight:600;line-height:20px;color:#141413;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">${escapeHtml(params.title.trim())}</td></tr>`
    : '';

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;border-collapse:separate;border-spacing:0;background-color:#FFFFFF;border:1px solid #E5E2DC;border-radius:10px;overflow:hidden;margin:8px 0;">` +
    `<tr><td style="background-color:#F6F4F0;padding:12px 16px;border-bottom:1px solid #E5E2DC;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>` +
    `<td width="28" valign="middle" style="padding-right:10px;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td width="26" height="26" align="center" valign="middle" style="background-color:#E6511A;border-radius:6px;color:#FFFFFF;font-size:12px;font-weight:800;letter-spacing:-0.3px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">3F</td>` +
    `</tr></table>` +
    `</td>` +
    `<td valign="middle" style="font-size:13px;font-weight:700;line-height:18px;color:#141413;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `3F Secure Share <span style="color:#8C8A84;font-weight:400;">&middot;</span> <span style="color:#525866;font-weight:600;">Encrypted Files</span>` +
    `</td>` +
    `<td align="right" valign="middle" style="font-size:11px;color:#525866;white-space:nowrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `Expires ${expiryText}` +
    `</td>` +
    `</tr></table>` +
    `</td></tr>` +
    `<tr><td style="padding:14px 16px;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">` +
    titleHtml +
    `<tr><td style="padding:0 0 10px 0;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">` +
    fileRowsHtml +
    overflowRowHtml +
    `</table>` +
    `</td></tr>` +
    `<tr><td style="padding:0 0 14px 0;font-size:12px;line-height:17px;color:#525866;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    metaLine +
    `</td></tr>` +
    `<tr><td style="padding:0 0 10px 0;">` +
    `<a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#E6511A;color:#FFFFFF;font-size:13px;font-weight:600;line-height:18px;text-decoration:none;padding:10px 18px;border-radius:7px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `Download Encrypted Files` +
    `</a>` +
    `</td></tr>` +
    `<tr><td style="padding:0;font-size:11px;line-height:16px;color:#6B7280;word-break:break-all;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `Direct link: <a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="color:#C84312;text-decoration:underline;">${escapedUrl}</a>` +
    `</td></tr>` +
    `</table>` +
    `</td></tr>` +
    `</table>`
  );
}

export interface FileRequestCardParams {
  requestUrl: string;
  title: string;
  instructions?: string;
  linkExpiresAt: number;
  encryptionMode: FileRequestEncryptionMode;
}

/**
 * Builds an email-client-safe HTML card inviting a subcontractor or client to upload files
 * via a one-time 3F Secure Share File Request link (/r/:requestId).
 */
export function buildFileRequestCardHtml(params: FileRequestCardParams): string {
  const safeUrl = validateServiceUrl(params.requestUrl, 'request');
  const escapedUrl = escapeHtml(safeUrl);
  const escapedTitle = escapeHtml(params.title.trim());
  const expiryText = escapeHtml(formatExpiryDate(params.linkExpiresAt));
  const modeLabel =
    params.encryptionMode === 'e2ee_passphrase'
      ? 'Zero-Knowledge E2EE'
      : 'Encrypted Upload (SSE-C)';
  const metaLine = escapeHtml(`One-Time Upload Link · ${modeLabel} · Expires ${formatExpiryDate(params.linkExpiresAt)} · Up to 1 GB`);

  const instructionsHtml = params.instructions?.trim()
    ? `<tr><td style="padding:0 0 10px 0;font-size:13px;line-height:19px;color:#374151;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;white-space:pre-line;">${escapeHtml(params.instructions.trim())}</td></tr>`
    : '';

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;border-collapse:separate;border-spacing:0;background-color:#FFFFFF;border:1px solid #E5E2DC;border-radius:10px;overflow:hidden;margin:8px 0;">` +
    `<tr><td style="background-color:#F6F4F0;padding:12px 16px;border-bottom:1px solid #E5E2DC;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>` +
    `<td width="28" valign="middle" style="padding-right:10px;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td width="26" height="26" align="center" valign="middle" style="background-color:#E6511A;border-radius:6px;color:#FFFFFF;font-size:12px;font-weight:800;letter-spacing:-0.3px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">3F</td>` +
    `</tr></table>` +
    `</td>` +
    `<td valign="middle" style="font-size:13px;font-weight:700;line-height:18px;color:#141413;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `3F Secure Share <span style="color:#8C8A84;font-weight:400;">&middot;</span> <span style="color:#525866;font-weight:600;">File Request</span>` +
    `</td>` +
    `<td align="right" valign="middle" style="font-size:11px;color:#525866;white-space:nowrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `Expires ${expiryText}` +
    `</td>` +
    `</tr></table>` +
    `</td></tr>` +
    `<tr><td style="padding:14px 16px;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">` +
    `<tr><td style="padding:0 0 6px 0;font-size:15px;font-weight:700;line-height:21px;color:#141413;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">${escapedTitle}</td></tr>` +
    instructionsHtml +
    `<tr><td style="padding:0 0 14px 0;font-size:12px;line-height:17px;color:#525866;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    metaLine +
    `</td></tr>` +
    `<tr><td style="padding:0 0 10px 0;">` +
    `<a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#E6511A;color:#FFFFFF;font-size:13px;font-weight:600;line-height:18px;text-decoration:none;padding:10px 18px;border-radius:7px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `Upload Requested Files` +
    `</a>` +
    `</td></tr>` +
    `<tr><td style="padding:0;font-size:11px;line-height:16px;color:#6B7280;word-break:break-all;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">` +
    `Direct link: <a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="color:#C84312;text-decoration:underline;">${escapedUrl}</a>` +
    `</td></tr>` +
    `</table>` +
    `</td></tr>` +
    `</table>`
  );
}

/**
 * Inserts the 3F HTML card into a Gmail compose body immediately above the user's signature
 * (falling back to the saved caret/selection inside bodyEl, or the end of bodyEl) and
 * dispatches an InputEvent so Gmail marks the draft dirty and auto-saves immediately.
 */
export function insertCardIntoComposeBody(
  bodyEl: HTMLElement,
  cardHtml: string,
  savedRange?: Range | null,
): HTMLElement {
  const doc = bodyEl.ownerDocument;
  const wrapper = doc.createElement('div');
  wrapper.setAttribute('data-threef-card', 'true');
  wrapper.innerHTML = `<br>${cardHtml}<br>`;

  const sigNode = findSignatureNode(bodyEl);
  if (sigNode) {
    // Walk up to the direct child of bodyEl containing the signature so we never break nested wrapper divs
    let anchor: Node = sigNode;
    while (anchor.parentNode && anchor.parentNode !== bodyEl) {
      anchor = anchor.parentNode;
    }
    if (anchor.parentNode === bodyEl) {
      bodyEl.insertBefore(wrapper, anchor);
    } else {
      bodyEl.appendChild(wrapper);
    }
  } else if (savedRange && bodyEl.contains(savedRange.commonAncestorContainer)) {
    const range = savedRange.cloneRange();
    range.collapse(false);
    range.insertNode(wrapper);
  } else {
    bodyEl.appendChild(wrapper);
  }

  // Trigger Gmail's draft dirty detection & auto-save
  try {
    const inputEvt = new InputEvent('input', {
      bubbles: true,
      cancelable: false,
      inputType: 'insertReplacementText',
    });
    bodyEl.dispatchEvent(inputEvt);
  } catch {
    bodyEl.dispatchEvent(new Event('input', { bubbles: true }));
  }

  return wrapper;
}
