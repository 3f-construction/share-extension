// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  buildShareCardHtml,
  insertCardIntoComposeBody,
} from '../entrypoints/gmail.content/card-template';
import { createOrangePaperclipButton } from '../entrypoints/gmail.content/OrangePaperclip';
import {
  MOUNTED_ATTR,
  extractComposeRecipients,
  extractComposeSubject,
  findComposeRegions,
  resolveAttachMountAnchor,
} from '../entrypoints/gmail.content/selectors';

const SAMPLE_SHARE_URL =
  'https://share.3fconstruction.net/s/AbCdEfGh12345678#AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA';

function buildGmailModalComposeHtml(signatureHtml: string): string {
  return `
    <div role="dialog" class="nH Hd" data-compose-id="c1">
      <div class="to-field">
        <span email="Alice.Smith@Subcontractor.com">Alice</span>
        <span data-hovercard-id="bob@client.org">Bob</span>
        <div data-hovercard-id="carol.bcc@architect.com">Carol</div>
        <input name="bcc" value="dave.bcc@engineer.com" />
        <span email="alice.smith@subcontractor.com">Alice Duplicate</span>
        <span email="not-an-email">Bad</span>
        <div aria-label="From"><span email="me@3fconstruction.net">Me</span></div>
      </div>
      <input name="subjectbox" value="Structural Drawings — Lot 14" />
      <div role="textbox" contenteditable="true" aria-label="Message Body">
        <div>Hi team, please review the attached plans.</div>
        ${signatureHtml}
      </div>
      <div class="toolbar-row">
        <div role="button" data-tooltip="Send (⌘Enter)">Send</div>
        <table><tr>
          <td class="wG">
            <div command="Files" role="button" aria-label="Attach files"></div>
          </td>
        </tr></table>
      </div>
    </div>
  `;
}

describe('Gmail DOM Integration — Compose detection, recipients, paperclip mounting & signature preservation', () => {
  it('detects modal compose and inline reply containers, extracts deduplicated To/Cc chips and Subject', () => {
    document.body.innerHTML = `
      ${buildGmailModalComposeHtml('<div class="gmail_signature">--<br>Drew Friestedt</div>')}
      <div class="M9 inline-reply">
        <input name="cc" value="estimator@vendor.com, invalid@@bad" />
        <div role="textbox" contenteditable="true" aria-label="Message Body">Inline reply</div>
        <div class="reply-toolbar">
          <div role="button" aria-label="Send">Send</div>
          <div role="button" data-tooltip="Attach files"></div>
        </div>
      </div>
    `;

    const regions = findComposeRegions(document);
    expect(regions).toHaveLength(2);

    const modal = regions[0]!;
    expect(extractComposeSubject(modal.container)).toBe('Structural Drawings — Lot 14');
    // Normalizes lowercase, deduplicates, includes To/Cc/Bcc, ignores invalid email & ignores From field
    expect(extractComposeRecipients(modal.container)).toEqual([
      'alice.smith@subcontractor.com',
      'bob@client.org',
      'carol.bcc@architect.com',
      'dave.bcc@engineer.com',
    ]);

    const inlineReply = regions[1]!;
    expect(extractComposeRecipients(inlineReply.container)).toEqual(['estimator@vendor.com']);
  });

  it('mounts the Orange Paperclip immediately after the native attach anchor without duplicating', () => {
    document.body.innerHTML = buildGmailModalComposeHtml('');
    const [region] = findComposeRegions(document);
    expect(region).toBeDefined();

    const anchor = resolveAttachMountAnchor(region!.nativeAttachButton);
    expect(anchor.tagName).toBe('TD');

    const onClick = vi.fn();
    const mountOnce = () => {
      if (anchor.getAttribute(MOUNTED_ATTR) === 'true') return;
      anchor.setAttribute(MOUNTED_ATTR, 'true');
      const btn = createOrangePaperclipButton(onClick);
      anchor.insertAdjacentElement('afterend', btn.element);
    };

    // Call twice to verify idempotency across Gmail re-renders
    mountOnce();
    mountOnce();

    const buttons = document.querySelectorAll('[data-threef-paperclip="true"]');
    expect(buttons).toHaveLength(1);
    expect(anchor.nextElementSibling).toBe(buttons[0]);

    (buttons[0] as HTMLElement).click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('inserts the 3F HTML card directly ABOVE .gmail_signature and dispatches an input event for Gmail auto-save', () => {
    document.body.innerHTML = buildGmailModalComposeHtml(
      '<div class="gmail_signature"><strong>Drew Friestedt</strong><br>3F Construction</div>',
    );
    const [region] = findComposeRegions(document);
    const bodyEl = region!.body;

    const inputSpy = vi.fn();
    bodyEl.addEventListener('input', inputSpy);

    const cardHtml = buildShareCardHtml({
      shareUrl: SAMPLE_SHARE_URL,
      files: [{ name: 'Foundation-Set.pdf', size: 42_000_000 }],
      totalPlaintextBytes: 42_000_000,
      expiresAt: 1797465600,
      accessMode: 'unprotected',
      isOneClick: false,
    });

    const inserted = insertCardIntoComposeBody(bodyEl, cardHtml);
    const sigEl = bodyEl.querySelector('.gmail_signature')!;

    // Card must appear strictly BEFORE the signature and leave signature DOM intact
    expect(inserted.nextElementSibling).toBe(sigEl);
    expect(sigEl.innerHTML).toContain('<strong>Drew Friestedt</strong>');
    expect(bodyEl.innerHTML).toContain('Foundation-Set.pdf');
    expect(inputSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves div[data-smartmail="gmail_signature"] and trailing -- signature blocks', () => {
    document.body.innerHTML = buildGmailModalComposeHtml(
      '<div data-smartmail="gmail_signature">Smartmail Signature</div>',
    );
    const [region1] = findComposeRegions(document);
    const cardHtml = buildShareCardHtml({
      shareUrl: SAMPLE_SHARE_URL,
      files: [{ name: 'plan.pdf', size: 1024 }],
      totalPlaintextBytes: 1024,
      expiresAt: 1797465600,
      accessMode: 'unprotected',
      isOneClick: false,
    });
    const inserted1 = insertCardIntoComposeBody(region1!.body, cardHtml);
    expect(inserted1.nextElementSibling?.getAttribute('data-smartmail')).toBe('gmail_signature');

    // Trailing "--" delimiter fallback
    document.body.innerHTML = buildGmailModalComposeHtml('<div>--</div><div>Plain Sig</div>');
    const [region2] = findComposeRegions(document);
    const inserted2 = insertCardIntoComposeBody(region2!.body, cardHtml);
    expect(inserted2.nextElementSibling?.textContent?.trim()).toBe('--');
  });
});
