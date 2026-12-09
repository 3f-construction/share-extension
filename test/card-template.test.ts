import { describe, expect, it } from 'vitest';
import {
  buildFileRequestCardHtml,
  buildShareCardHtml,
  escapeHtml,
  validateServiceUrl,
} from '../entrypoints/gmail.content/card-template';

const VALID_SHARE_URL =
  'https://share.3fconstruction.net/s/AbCdEfGh12345678#AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA';
const VALID_REQUEST_URL = 'https://share.3fconstruction.net/r/ReqId1234567890';

describe('Gmail HTML Attachment Card Template — XSS escaping & email-client safety', () => {
  it('strictly escapes malicious HTML and script injection in filenames and titles', () => {
    const html = buildShareCardHtml({
      shareUrl: VALID_SHARE_URL,
      title: '<img src=x onerror="alert(1)"> & "Quotes"',
      files: [
        { name: '<script>alert("xss")</script>.pdf', size: 2_500_000 },
        { name: `bid's "final" & <rev2>.dwg`, size: 15_000_000 },
      ],
      totalPlaintextBytes: 17_500_000,
      expiresAt: 1797465600,
      accessMode: 'password',
      isOneClick: true,
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;.pdf');
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;Quotes&quot;');
    expect(html).toContain('bid&#39;s &quot;final&quot; &amp; &lt;rev2&gt;.dwg');
    expect(html).toContain('Download Encrypted Files');
    expect(html).toContain('Password Protected');
    expect(html).toContain('One-Click Burn');
    // Email-client safe table layout with inline CSS only (no <style> tags or external scripts)
    expect(html).toContain('<table');
    expect(html).not.toContain('<style');
  });

  it('truncates file lists beyond 5 files with a "+ N more files" summary', () => {
    const files = Array.from({ length: 8 }, (_, i) => ({
      name: `sheet-A10${i}.pdf`,
      size: 1_048_576,
    }));
    const html = buildShareCardHtml({
      shareUrl: VALID_SHARE_URL,
      files,
      totalPlaintextBytes: 8 * 1_048_576,
      expiresAt: 1797465600,
      accessMode: 'unprotected',
      isOneClick: false,
    });

    expect(html).toContain('sheet-A100.pdf');
    expect(html).toContain('sheet-A104.pdf');
    expect(html).not.toContain('sheet-A105.pdf');
    expect(html).toContain('+ 3 more files');
  });

  it('rejects non-3F origins, javascript: URLs, and missing key fragments', () => {
    expect(() => validateServiceUrl('javascript:alert(1)', 'share')).toThrow();
    expect(() =>
      validateServiceUrl(
        'https://evil.example.com/s/AbCdEfGh12345678#AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA',
        'share',
      ),
    ).toThrow();
    expect(() =>
      validateServiceUrl('https://share.3fconstruction.net/s/AbCdEfGh12345678', 'share'),
    ).toThrow();
    expect(validateServiceUrl(VALID_SHARE_URL, 'share')).toBe(VALID_SHARE_URL);
    expect(validateServiceUrl(VALID_REQUEST_URL, 'request')).toBe(VALID_REQUEST_URL);
  });

  it('escapes user-provided title and instructions in File Request cards', () => {
    const html = buildFileRequestCardHtml({
      requestUrl: VALID_REQUEST_URL,
      title: 'Subcontract <b>Docs</b>',
      instructions: 'Please upload <a href="http://evil">here</a> & sign.',
      linkExpiresAt: 1797465600,
      encryptionMode: 'e2ee_passphrase',
    });

    expect(html).not.toContain('<b>Docs</b>');
    expect(html).not.toContain('<a href="http://evil">');
    expect(html).toContain('Subcontract &lt;b&gt;Docs&lt;/b&gt;');
    expect(html).toContain('Upload Requested Files');
    expect(html).toContain('Zero-Knowledge E2EE');
    expect(escapeHtml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
  });
});
