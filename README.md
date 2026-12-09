# 3F Secure Share — Chrome Extension & Gmail Integration

Chrome Manifest V3 extension bringing **3F Secure Share** (`https://share.3fconstruction.net`) directly into **Gmail Compose** and the browser toolbar — eliminating Gmail's 25 MB attachment limit while preserving zero-knowledge AES-256-GCM STREAM (`3FSHARE-V1`) encryption up to **1.00 GiB / 50 files**.

## Features

- **Gmail Compose "Orange Paperclip" (`#E6511A`)**: Mounts beside Gmail's native Attach Files button across modal compose, popped-out compose, and inline reply/forward windows.
- **Shadow-DOM Compose Popover**:
  - **Send Files**: Drag & drop up to 50 files / 1.00 GiB, choose `Open Link`, `Email OTP` (auto-populated from Gmail `To`/`Cc` chips), or `Password` (stackable with Email OTP), set expiry / One-Click Burn / download receipts, and insert a clean email-client-safe HTML attachment card directly above your Gmail signature.
  - **Request Files**: Generate one-time `/r/:requestId` upload cards (`Standard SSE-C` or `Zero-Knowledge Passphrase`) directly inside Gmail.
  - **Large-File Nudge**: Detects `> 20 MB` drag-and-drop or Gmail's 25 MB Google Drive warning and offers 3F Secure Share instead.
- **Browser Toolbar Popup**: Standalone **Send Files** (with locally-generated QR code), **Request a File**, and **Recent Activity** (view status, copy links, revoke shares/requests, or open dashboard).
- **MV3 Security Architecture**:
  - Zero tokens in the Gmail content script — all OAuth PKCE S256 tokens live exclusively in the Background Service Worker (`chrome.storage.session` for access tokens, `chrome.storage.local` for single-use rotating refresh tokens with a single-flight refresh mutex).
  - Non-blocking `4 MiB` STREAM encryption and `600,000`-iteration PBKDF2 run inside an Offscreen Document Web Worker, batched into `16 MiB + 64 B` R2 multipart parts over a persistent `chrome.runtime.Port`.

## Development

```bash
npm install
npm test          # Run Vitest unit & golden-vector compatibility suite
npm run typecheck # TypeScript strict check
npm run build     # Build MV3 extension into .output/chrome-mv3/
npm run zip       # Package Chrome Web Store zip
```

## Loading Unpacked in Chrome (Multiple Computers)

This extension pins a public `"key"` in `wxt.config.ts` so every computer that loads it unpacked gets the exact same Extension ID (`noanicankdlcfljlblfalbbdhggoiiaa`, redirect origin `https://noanicankdlcfljlblfalbbdhggoiiaa.chromiumapp.org`), already registered on `share.3fconstruction.net`.

1. Run `npm install && npm run build` (or copy the built `.output/chrome-mv3/` folder to another computer).
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**.
3. Select `.output/chrome-mv3/`.
4. Click the **3F** toolbar icon (or the orange paperclip in Gmail Compose) and sign in with **3F Google SSO**.

When you are ready to publish to the Chrome Web Store, run `npm run zip` (which automatically strips `"key"` for CWS submission) and add the Store-assigned Extension ID to `ALLOWED_EXTENSION_REDIRECT_ORIGINS`.
