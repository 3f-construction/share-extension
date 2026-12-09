import { StrictEmailSchema } from '../../lib/shared-crypto';

export const MOUNTED_ATTR = 'data-threef-mounted';
export const BUTTON_ATTR = 'data-threef-paperclip';

const MESSAGE_BODY_SELECTORS = [
  'div[role="textbox"][contenteditable="true"][aria-label*="Message Body" i]',
  'div[role="textbox"][contenteditable="true"][g_editable="true"]',
  'div.Am.Al.editable[contenteditable="true"]',
  'div[role="textbox"][contenteditable="true"]',
];

const SEND_BUTTON_SELECTORS = [
  '[role="button"][data-tooltip*="Send" i]',
  '[role="button"][aria-label*="Send" i]',
  'div[role="button"].T-I-atl',
];

const NATIVE_ATTACH_SELECTORS = [
  'div[command="Files"]',
  '[role="button"][aria-label*="Attach files" i]',
  '[role="button"][data-tooltip*="Attach files" i]',
  '[aria-label*="Attach files" i]',
  '[data-tooltip*="Attach files" i]',
];

const SIGNATURE_SELECTORS = [
  'div[data-smartmail="gmail_signature"]',
  '.gmail_signature',
  '.gmail_signature_prefix',
];

export interface DetectedComposeRegion {
  container: HTMLElement;
  body: HTMLElement;
  nativeAttachButton: HTMLElement;
}

export function findComposeBody(container: ParentNode): HTMLElement | null {
  for (const selector of MESSAGE_BODY_SELECTORS) {
    const el = container.querySelector<HTMLElement>(selector);
    if (el) return el;
  }
  return null;
}

export function findSendButton(container: ParentNode): HTMLElement | null {
  for (const selector of SEND_BUTTON_SELECTORS) {
    const el = container.querySelector<HTMLElement>(selector);
    if (el) return el;
  }
  return null;
}

export function findNativeAttachButton(container: ParentNode): HTMLElement | null {
  for (const selector of NATIVE_ATTACH_SELECTORS) {
    const el = container.querySelector<HTMLElement>(selector);
    if (el && !el.hasAttribute(BUTTON_ATTR)) {
      return el;
    }
  }
  return null;
}

/**
 * Walks upward from a compose message body to find the tightest enclosing compose container
 * (modal dialog, popped-out compose window, or inline reply/forward container) that also
 * contains a Send button and native Attach Files button.
 */
function findEnclosingComposeContainer(body: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = body.parentElement;
  let fallback: HTMLElement | null = null;

  while (node && node !== document.documentElement) {
    const hasSend = Boolean(findSendButton(node));
    const hasAttach = Boolean(findNativeAttachButton(node));

    if (hasSend && hasAttach) {
      if (!fallback) fallback = node;
      if (
        node.getAttribute('role') === 'dialog' ||
        node.classList.contains('M9') ||
        node.classList.contains('AD') ||
        node.tagName === 'FORM' ||
        node.hasAttribute('data-compose-id')
      ) {
        return node;
      }
      // Stop climbing if we reach a parent containing multiple distinct compose bodies
      const bodiesInNode = node.querySelectorAll('div[role="textbox"][contenteditable="true"]');
      if (bodiesInNode.length > 1) {
        return fallback;
      }
      return node;
    }
    node = node.parentElement;
  }
  return fallback;
}

/**
 * Scans the document for all active Gmail compose regions (modal compose, popped-out compose,
 * and inline reply/forward). Returns deduplicated containers with their body and attach button.
 */
export function findComposeRegions(root: ParentNode = document): DetectedComposeRegion[] {
  const bodies = root.querySelectorAll<HTMLElement>('div[role="textbox"][contenteditable="true"]');
  const seenContainers = new Set<HTMLElement>();
  const regions: DetectedComposeRegion[] = [];

  for (const body of bodies) {
    const container = findEnclosingComposeContainer(body);
    if (!container || seenContainers.has(container)) continue;

    const nativeAttachButton = findNativeAttachButton(container);
    if (!nativeAttachButton) continue;

    seenContainers.add(container);
    regions.push({ container, body, nativeAttachButton });
  }

  return regions;
}

/**
 * Finds the best toolbar anchor node immediately adjacent to Gmail's native Attach Files button.
 * Gmail often wraps each toolbar icon in a `<td>` or `.a8X` / `.wG` wrapper; mounting after the
 * immediate sibling wrapper keeps visual alignment consistent with Gmail's toolbar.
 */
export function resolveAttachMountAnchor(nativeAttachButton: HTMLElement): HTMLElement {
  const parent = nativeAttachButton.parentElement;
  if (
    parent &&
    parent.children.length === 1 &&
    (parent.tagName === 'TD' || parent.classList.contains('wG') || parent.classList.contains('a8X'))
  ) {
    return parent;
  }
  return nativeAttachButton;
}

/**
 * Locates the user's Gmail signature node inside a compose message body.
 * Checks explicit Gmail signature attributes/classes first, then falls back to a trailing `--`
 * signature delimiter block.
 */
export function findSignatureNode(bodyEl: HTMLElement): HTMLElement | null {
  for (const selector of SIGNATURE_SELECTORS) {
    const el = bodyEl.querySelector<HTMLElement>(selector);
    if (el) {
      // If `.gmail_signature_prefix` exists right before `.gmail_signature`, insert above the prefix
      const prev = el.previousElementSibling as HTMLElement | null;
      if (
        prev &&
        (prev.classList.contains('gmail_signature_prefix') ||
          prev.textContent?.trim() === '--')
      ) {
        return prev;
      }
      return el;
    }
  }

  // Fallback: detect a trailing `--` delimiter block near the end of the compose body
  const children = Array.from(bodyEl.children) as HTMLElement[];
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]!;
    const text = (child.textContent ?? '').trim();
    if (text === '--' || text.startsWith('--\n')) {
      return child;
    }
  }
  return null;
}

function collectValidEmail(raw: string | null | undefined, out: Set<string>): void {
  if (!raw) return;
  // Support comma/semicolon-separated values or "Name <email@domain.com>"
  const tokens = raw.split(/[,;\n]/);
  for (const token of tokens) {
    const angleMatch = /<([^<>]+)>/.exec(token);
    const candidate = (angleMatch ? angleMatch[1]! : token).trim().toLowerCase();
    const parsed = StrictEmailSchema.safeParse(candidate);
    if (parsed.success) {
      out.add(parsed.data);
    }
  }
}

/**
 * Extracts, normalizes, deduplicates, and validates To/Cc/Bcc recipient emails strictly
 * scoped to the active compose container.
 */
export function extractComposeRecipients(container: ParentNode): string[] {
  const emails = new Set<string>();

  const isFromField = (el: HTMLElement): boolean =>
    Boolean(
      el.closest('[aria-label="From"]') ||
        el.closest('[name="from"]') ||
        el.getAttribute('name') === 'from',
    );

  // 1. Gmail recipient chips with [email] attribute (To / Cc / Bcc chips)
  const chipNodes = container.querySelectorAll<HTMLElement>('[email]');
  for (const node of chipNodes) {
    if (isFromField(node)) continue;
    collectValidEmail(node.getAttribute('email'), emails);
  }

  // 2. Hovercard & PeopleKit chips (span/div/li with data-hovercard-id containing "@")
  const hoverNodes = container.querySelectorAll<HTMLElement>('[data-hovercard-id*="@"]');
  for (const node of hoverNodes) {
    if (isFromField(node)) continue;
    collectValidEmail(node.getAttribute('data-hovercard-id'), emails);
  }

  // 3. Hidden & visible To / Cc / Bcc inputs (including uncommitted combobox text)
  const inputs = container.querySelectorAll<HTMLInputElement>(
    [
      'input[name="to"]',
      'input[name="cc"]',
      'input[name="bcc"]',
      'input[aria-label*="To recipients" i]',
      'input[aria-label*="Cc recipients" i]',
      'input[aria-label*="Bcc recipients" i]',
      'input[role="combobox"]',
    ].join(', '),
  );
  for (const input of inputs) {
    if (isFromField(input)) continue;
    collectValidEmail(input.value, emails);
  }

  return Array.from(emails);
}

/**
 * Extracts the active compose window's Subject line (if present).
 */
export function extractComposeSubject(container: ParentNode): string {
  const subjectInput = container.querySelector<HTMLInputElement>('input[name="subjectbox"]');
  if (subjectInput?.value) {
    return subjectInput.value.trim();
  }
  const ariaSubject = container.querySelector<HTMLInputElement>(
    'input[aria-label="Subject" i], input[placeholder="Subject" i]',
  );
  return ariaSubject?.value?.trim() ?? '';
}

/**
 * Checks whether Gmail has rendered a Drive / 25 MB large-file warning inside the container or alerts.
 */
export function hasGmailLargeFileWarning(root: ParentNode = document): boolean {
  const candidates = root.querySelectorAll<HTMLElement>(
    '[role="alert"], [role="alertdialog"], .vh, .aT',
  );
  for (const el of candidates) {
    const text = (el.textContent ?? '').toLowerCase();
    if (
      text.includes('google drive') &&
      (text.includes('25 mb') || text.includes('large files') || text.includes('exceeds'))
    ) {
      return true;
    }
  }
  return false;
}
