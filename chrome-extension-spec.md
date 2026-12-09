# 3F Secure Share — Chrome Extension & Gmail Integration Specification

**Target Service:** `https://share.3fconstruction.net`  
**Extension Platform:** Chrome Manifest V3 (Chromium browsers: Chrome, Edge, Brave, Arc)  
**Target Users:** Authenticated `@3fconstruction.net` team members (WorkOS SSO / Google Workspace)  
**Purpose:** Standalone blueprint for developing the Chrome Extension in a separate repository (or workspace package) without modifying the core web service.

---

## 1. Product Overview & User Flows

The extension brings **3F Secure Share** directly into the browser and into **Gmail Compose**, eliminating the 25 MB Gmail attachment limit while preserving zero-knowledge AES-256-GCM encryption.

### Two Core Entry Points
1. **Gmail Compose "Orange Paperclip" (Primary Workflow):**
   - Injects a 3F-branded **orange paperclip (`#E6511A`)** directly beside Gmail's native gray paperclip in every Compose window, popped-out Compose window, and Inline Reply/Forward toolbar.
   - Clicking it opens a compact, Shadow-DOM-isolated upload popover anchored to that compose window.
   - Users select/drop files (up to **50 files / 1.00 GiB**), pick protection settings, encrypt & upload directly from the browser, and automatically insert a clean, mobile-friendly **3F Secure Share HTML Attachment Card** right above their Gmail signature.
   - Includes a secondary tab in the popover to insert a **One-Time File Request link** (`/r/:requestId`) when asking a subcontractor or client to upload files back.
2. **Browser Toolbar Popup (Standalone Workflow):**
   - Click the 3F toolbar icon from any browser tab to:
     - **Send Files:** Encrypt & upload files and copy the secure link (with optional QR code).
     - **Request a File:** Generate a one-time `/r/:requestId` upload link (Standard SSE-C or Zero-Knowledge Passphrase).
     - **Recent Activity:** View recent Sent Shares and File Requests, check download/upload status, copy links, revoke active shares, or jump to `https://share.3fconstruction.net/dashboard`.

---

## 2. Gmail Compose Integration UX & Visual Design

### 2.1 Toolbar Button Placement & Styling
Based on the standard Gmail Compose formatting/action bar (`Send | Aa | Help me write | [Native Paperclip] | [Link] | Emoji | Drive | Photo | Confidential | Signature | ...`):

- **Position:** Immediately to the **right of Gmail's native Attach Files paperclip** (so muscle memory stays right on the attachment area, while visually distinct in 3F orange).
- **Icon:** Crisp `20x20` SVG paperclip in 3F Construction Orange:
  - Default stroke: `#E6511A`
  - Hover stroke: `#C84312` with circular `28x28` hover background `#FFF3EE` (matching Gmail's icon button hit target and spacing)
  - Active/Uploading state: subtle orange pulse ring or circular progress ring around the paperclip
- **Tooltip (`aria-label` & Gmail-style hover tooltip):**  
  `Attach large encrypted file via 3F Secure Share (up to 1 GB)`
- **Optional Large-File Nudge (Phase 3):** When a user drags a file `> 20 MB` onto a Gmail compose box or Gmail displays its "Large files must be shared with Google Drive" warning, show a subtle dismissible 3F banner: *"Send up to 1 GB encrypted with 3F Secure Share instead."*

### 2.2 Compose Popover UI (Shadow DOM Isolated)
Clicking the orange paperclip opens a `380px`-wide floating card anchored above the toolbar (auto-flipping within viewport bounds) matching the `share.3fconstruction.net` visual system (`#F6F4F0` warm surface, `#FFFFFF` cards, `#141413` ink, `#E6511A` primary CTA, `Urbanist` headings + `Public Sans` body):

- **Header:** 3F Orange square badge + `3F Secure Share` + Mode pill switch (`Send Files` | `Request Files`) + Close `×`.
- **Auth Gate (if signed out):** Single CTA button **"Sign in with 3F Google SSO"** launching `chrome.identity.launchWebAuthFlow`.
- **Send Files View:**
  - **Dropzone / File Picker:** Multi-file drop area + `Browse files` button; displays list of selected files with individual remove buttons and total size (`e.g., 142.4 MB / 1.00 GB`).
  - **Access Protection (3-way segmented control):**
    - `Open Link` *(default for frictionless Gmail attachments; key stays in URL `#fragment`)*
    - `Email OTP` *(auto-populates allowed recipients by reading the active Gmail compose window's `To` / `Cc` chips — editable before upload)*
    - `Password` *(optional stack with Email OTP; prompts for passphrase)*
  - **Options Row (compact):**
    - Expiry dropdown: `24 hours`, `7 days` *(default)*, `14 days`, `30 days`
    - Toggle: `One-Click (Burn after 1 download)`
    - Checkbox: `Email me a receipt when downloaded`
  - **Primary CTA:** `Encrypt & Insert into Email`
  - **Progress State:** Per-phase indicator (`Encrypting locally…` → `Uploading 42% (60 / 142 MB)` → `Finalizing…`) + **Cancel** button (calls `DELETE /api/shares/:shareId` to abort multipart uploads cleanly).
- **Request Files View:**
  - Title (auto-suggested from Gmail Subject line if present), Instructions (optional), Link Expiry (`7 days`), Retention (`14 days`), Encryption Mode (`Standard SSE-C` | `Zero-Knowledge Passphrase`).
  - CTA: `Create & Insert Upload Link` → inserts a clean 3F "Upload Requested Files" card above the Gmail signature.

### 2.3 Inserted Gmail HTML Attachment Card
When finalization succeeds, the extension inserts a self-contained, email-client-safe HTML snippet (`<table>` layout with inline CSS only — compatible with Gmail web/iOS/Android, Outlook Desktop/Web, and Apple Mail) **above the user's signature** (detecting `.gmail_signature`, `div[data-smartmail="gmail_signature"]`, or a trailing `--` signature delimiter, falling back to cursor position or end of compose body).

**Card Contents:**
- 3F Construction orange square emblem + **"3F Secure Share · Encrypted Files"** header
- File list (up to 5 filenames + human-readable sizes; `+ N more files` summary if > 5)
- Protection & expiry metadata line (e.g., `AES-256-GCM Encrypted · Expires Dec 16, 2026 · 142.4 MB`)
- Prominent `#E6511A` CTA button: **`Download Encrypted Files`** → `https://share.3fconstruction.net/s/<shareId>#<43-char-urlKey>`
- Subtle secondary plain-text link underneath for strict corporate email gateways that strip styled buttons
- **Important:** Always set `notifyRecipients: { enabled: false }` when uploading from Gmail Compose so the server does *not* send a duplicate notification email alongside the Gmail message the user is about to send.

> [!NOTE]
> **Password-protected shares:** Never insert the user's share password into the Gmail body automatically. If the user chose Password protection, show a small confirmation toast in the popover ("Card inserted — share the password separately via SMS/phone") with a one-click "Copy Password" button.

---

## 3. Architecture & Security Model (Manifest V3)

### 3.1 Privilege Separation (Zero Tokens in Gmail Page Context)
Gmail runs third-party scripts and untrusted email HTML inside `mail.google.com`. To prevent any page-level XSS or DOM script from ever accessing 3F tokens:

```mermaid
flowchart LR
    subgraph GmailTab["Gmail Tab (mail.google.com)"]
        CS["Content Script (Isolated World)<br/>• Injects Orange Paperclip<br/>• Shadow DOM Popover UI<br/>• Reads To/Cc chips & Subject<br/>• Inserts HTML Card into Compose"]
    end

    subgraph ExtOrigin["Extension Origin (chrome-extension://<ID>)"]
        SW["Background Service Worker<br/>• Sole Token Custodian (PKCE + Refresh)<br/>• Authenticated API Calls (Bearer)<br/>• Multipart Upload Orchestrator"]
        OFF["Offscreen Document + Crypto Worker<br/>• 4 MiB AES-256-GCM STREAM Encryption<br/>• PBKDF2 (600k) & HKDF Key Derivation<br/>• Prevents SW 30s Idle Termination"]
        POP["Toolbar Popup / Side Panel<br/>• Send Files / Request Files / Activity"]
    end

    subgraph Backend["Cloudflare Worker (share.3fconstruction.net)"]
        API["/api/auth/extension/*<br/>/api/shares/*<br/>/api/requests/*"]
    end

    CS <-->|"chrome.runtime.Port<br/>(4 MiB file chunks + progress events)"| SW
    SW <-->|"Internal Messages"| OFF
    POP <-->|"chrome.runtime.sendMessage"| SW
    SW -->|"HTTPS + Authorization: Bearer"| API
```

### 3.2 Critical MV3 Engineering Detail: Large Files (Up to 1 GiB)
1. **Never pass an entire 1 GiB `ArrayBuffer` in a single `chrome.runtime.sendMessage` call** (Chrome IPC limit is ~64 MiB and cloning wastes RAM).
2. **Streaming Chunk Pipeline:**
   - The Content Script holds the native browser `File` handle and reads it lazily via `file.slice(offset, offset + 4 MiB).arrayBuffer()` — **one 4 MiB frame at a time** (bounded memory!).
   - **Recommended Crypto Location:** Run `src/client/crypto/engine.ts` inside a dedicated Web Worker (or Offscreen Document) so PBKDF2 (600,000 iterations) and AES-GCM never block Gmail's UI thread.
   - Each encrypted 4 MiB + 16 B frame is batched into **4 frames per R2 multipart part (`16 MiB + 64 B`)** and handed to the Background Service Worker (which holds the Bearer token and `host_permissions` for `https://share.3fconstruction.net/*`) to `PUT /api/shares/:id/files/:fileId/parts/:partNumber`.
   - Keeping an open `chrome.runtime.Port` (with heartbeat progress messages) between the Content Script / Offscreen Document and the Service Worker prevents MV3 from terminating the Service Worker during a multi-minute 1 GiB upload.
3. **Strict Isolation:**
   - `accessToken` and `refreshToken` **never** cross into the Gmail content script.
   - All extension UI inside Gmail is mounted inside a **Shadow DOM root** so Gmail's styles cannot break layout and Gmail scripts cannot inspect internal UI state.
   - All user-provided strings (filenames, titles, instructions, Gmail `To` chips) inserted into the Gmail HTML card MUST be strictly HTML-escaped (no raw string interpolation).

### 3.3 Minimal `manifest.json` Permissions
Keep permissions razor-thin for Chrome Web Store review speed and enterprise security:

```json
{
  "manifest_version": 3,
  "name": "3F Secure Share for Gmail",
  "version": "1.0.0",
  "description": "Attach and request encrypted files up to 1 GB directly in Gmail via 3F Secure Share.",
  "permissions": [
    "identity",
    "storage",
    "offscreen"
  ],
  "host_permissions": [
    "https://share.3fconstruction.net/*"
  ],
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "action": {
    "default_popup": "popup.html",
    "default_title": "3F Secure Share"
  },
  "content_scripts": [
    {
      "matches": ["https://mail.google.com/*"],
      "js": ["gmail-content.js"],
      "run_at": "document_idle"
    }
  ],
  "icons": {
    "16": "icons/icon-16.png",
    "32": "icons/icon-32.png",
    "48": "icons/icon-48.png",
    "128": "icons/icon-128.png"
  }
}
```

**Explicitly NOT requested:** `<all_urls>`, `tabs`, `cookies`, `history`, `webRequest`, or any Google/Gmail OAuth API scopes.

---

## 4. Backend Integration Contract (Already Built in `share.3fconstruction.net`)

All extension authentication, share upload, and file-request endpoints **already exist and are deployed** in `share.3fconstruction.net`.

### 4.1 One-Time Cloudflare Deployment Configuration
Once the Chrome Extension has a pinned Extension ID (from `"key"` in `manifest.json` during development, or from Chrome Web Store upon publishing):

1. Compute the extension's redirect origin:  
   `https://<CHROME_EXTENSION_ID>.chromiumapp.org`  
   *(Matches `chrome.identity.getRedirectURL('callback')`)*
2. Set the Worker environment variable on `share.3fconstruction.net` (via Cloudflare Dashboard or `wrangler.toml`):
   ```text
   ALLOWED_EXTENSION_REDIRECT_ORIGINS=https://<CHROME_EXTENSION_ID>.chromiumapp.org
   ```
   *(Comma-separated if supporting both a local dev extension ID and the production Chrome Web Store ID.)*

> [!IMPORTANT]
> Because the MV3 Background Service Worker makes `fetch()` requests directly to `https://share.3fconstruction.net/api/*` using `host_permissions` and `Authorization: Bearer <token>`, Chrome automatically allows cross-origin requests without needing `Access-Control-Allow-Origin` headers on the Worker. Do **not** call `share.3fconstruction.net` from the Gmail content script.

### 4.2 Extension OAuth 2.0 + PKCE (S256) Authentication Flow
Implemented in [auth.ts](file:///Users/user/Github/share/src/worker/routes/auth.ts#L192-L506) and [auth.ts (middleware)](file:///Users/user/Github/share/src/worker/middleware/auth.ts#L26-L67):

1. **Generate PKCE pair & state in Background Service Worker:**
   - `codeVerifier`: 48 random bytes → base64url (64 chars, matches `/^[A-Za-z0-9._~-]{43,128}$/`)
   - `codeChallenge`: `base64url(SHA-256(codeVerifier))`
   - `state`: 32 random bytes → base64url (matches `/^[A-Za-z0-9._~-]{16,128}$/`)
   - `redirectUri`: `chrome.identity.getRedirectURL('callback')`
2. **Launch Interactive Auth Window:**
   ```ts
   const authUrl = new URL('https://share.3fconstruction.net/api/auth/extension/login');
   authUrl.searchParams.set('code_challenge', codeChallenge);
   authUrl.searchParams.set('state', state);
   authUrl.searchParams.set('redirect_uri', redirectUri);

   const callbackUrl = await chrome.identity.launchWebAuthFlow({
     url: authUrl.toString(),
     interactive: true,
   });
   ```
3. **Validate `state` and Exchange Code for Tokens:**
   - Parse `code` and `state` from `callbackUrl`, verify constant-time equality with original `state`.
   - `POST https://share.3fconstruction.net/api/auth/extension/token`
     ```json
     {
       "grant_type": "authorization_code",
       "code": "<code from callback>",
       "code_verifier": "<codeVerifier>",
       "redirect_uri": "<redirectUri>"
     }
     ```
   - **Response (`200 OK`):**
     ```json
     {
       "accessToken": "<43-char base64url>",
       "refreshToken": "<43-char base64url>",
       "expiresIn": 43200,
       "user": { "id": "...", "email": "drew@3fconstruction.net", "domain": "3fconstruction.net", "firstName": "Drew", "lastName": "Friestedt" }
     }
     ```
4. **Token Lifetimes & Silent Refresh Rotation:**
   - Access token TTL: **12 hours** (`SESSION_TTL_SECONDS = 43200`)
   - Refresh token TTL: **14 days** (`EXTENSION_REFRESH_TTL_SECONDS`) — **single-use, rotating on every refresh**
   - Hard session ceiling: **30 days** (`EXTENSION_ABSOLUTE_SESSION_TTL_SECONDS`) — prompts re-login cleanly
   - Serialize concurrent refreshes with a single in-flight promise mutex in the Background Service Worker so two simultaneous API calls never race and burn the single-use refresh token!
   - Refresh call: `POST /api/auth/extension/token` with `{ "grant_type": "refresh_token", "refresh_token": "<current>" }` → store both new `accessToken` and new `refreshToken`.
   - Storage: keep `accessToken` + `expiresAt` in `chrome.storage.session` (memory-only, cleared on browser exit) and `refreshToken` + cached `user` profile in `chrome.storage.local`.
5. **Sign Out:**
   - `POST /api/auth/logout` with `Authorization: Bearer <accessToken>`
   - `POST /api/auth/extension/revoke` with `{ "refresh_token": "<refreshToken>" }`
   - Clear both `chrome.storage.session` and `chrome.storage.local`.

### 4.3 Authenticated API Endpoints Used by the Extension
All requests include `Authorization: Bearer <accessToken>`:

| Action | Method & Path | Notes |
|---|---|---|
| Session & server config | `GET /api/auth/me` | Returns `user` + `config.maxShareBytes`, `maxExpiryDays`, `defaultOneClickExpiryDays` |
| Initialize share upload | `POST /api/shares` | Returns `{ shareId, files: [{ fileId, fileIndex, uploadId }] }` |
| Upload encrypted part | `PUT /api/shares/:shareId/files/:fileId/parts/:partNumber` | Headers: `X-Upload-Id`, `Content-Length` (max 20 MiB; target 16 MiB + 64 B) → returns `{ partNumber, etag }` |
| Finalize share | `POST /api/shares/:shareId/finalize` | Sends `manifestIvB64`, `manifestCiphertextB64`, `files[].parts` (max 256 parts/file); set `notifyRecipients: { enabled: false }` from Gmail |
| Abort / delete share | `DELETE /api/shares/:shareId` | Always call on user Cancel or unrecoverable upload error |
| List user's shares | `GET /api/shares?limit=25` | Powers Popup Activity tab |
| Create file request | `POST /api/requests` | Returns `{ request: { id, requestUrl, ... }, inviteSent }` |
| List file requests | `GET /api/requests?limit=25` | Powers Popup Activity tab |
| Revoke file request | `DELETE /api/requests/:requestId` | Quick revoke from Popup |

---

## 5. Wire Protocol & Zero-Knowledge Crypto Compatibility (`3FSHARE-V1`)

Shares created by the Chrome Extension **must decrypt seamlessly** on `https://share.3fconstruction.net/s/:shareId`. Reuse these exact files (or publish them as a small shared package) from this repo:

- [constants.ts](file:///Users/user/Github/share/src/shared/constants.ts)
- [crypto-format.ts](file:///Users/user/Github/share/src/shared/crypto-format.ts)
- [types.ts](file:///Users/user/Github/share/src/shared/types.ts)
- [engine.ts](file:///Users/user/Github/share/src/client/crypto/engine.ts)
- [request-e2ee.ts](file:///Users/user/Github/share/src/client/crypto/request-e2ee.ts) *(for Zero-Knowledge File Requests)*

**Invariants to preserve verbatim:**
- `CRYPTO_VERSION = 1`
- `CRYPTO_FRAME_PLAINTEXT_BYTES = 4 * 1024 * 1024` (4 MiB) → `4 MiB + 16 B` ciphertext frame
- `FRAMES_PER_MULTIPART_PART = 4` → `16 MiB + 64 B` per R2 multipart part (max 256 parts/file)
- `SHARE_KEY_BYTES = 32` (43-char base64url in URL fragment `#<urlKey>`)
- `SHARE_SALT_BYTES = 16`, `STREAM_NONCE_PREFIX_BYTES = 7`, `PBKDF2_ITERATIONS = 600_000`
- HKDF info labels: `3f-share-v1-meta`, `3f-share-v1-auth`, `3f-share-v1-file-<index>`
- AAD prefixes: `3FSHARE-V1`, `3FSHARE-V1-MANIFEST`
- Canonical share URL: `https://share.3fconstruction.net/s/${shareId}#${toBase64Url(urlKey)}`
- Verify compatibility by running the existing golden test vectors in [crypto-vectors.json](file:///Users/user/Github/share/test/fixtures/crypto-vectors.json) inside the extension's Vitest suite.

---

## 6. Resilient Gmail DOM Integration Strategy

Gmail's obfuscated CSS class names change periodically. Isolate all Gmail DOM selectors inside a single module (`src/gmail/selectors.ts`) with ARIA-first and structural fallbacks:

1. **Compose Detection:**
   - Use a debounced `MutationObserver` on `document.body` (childList + subtree) scanning for compose regions (`div[role="dialog"]` or inline reply containers containing a contenteditable message body `div[role="textbox"][contenteditable="true"]` and a Send button `div[role="button"][data-tooltip*="Send"]` / `[aria-label*="Send"]`).
   - Tag each processed toolbar with `data-threef-mounted="true"` so re-renders never duplicate the orange paperclip.
   - Clean up per-compose listeners/popovers when a compose dialog is removed from the DOM.
2. **Finding the Native Paperclip Anchor:**
   - Locate the toolbar row containing the native Attach Files button (`div[command="Files"]`, `[aria-label*="Attach files"]`, or `[data-tooltip*="Attach files"]`).
   - Insert the 3F Orange Paperclip wrapper (`role="button"`, `tabindex="0"`) immediately after the native attach button's container (`insertAdjacentElement('afterend', btn)`).
3. **Reading `To` / `Cc` Recipients & Subject:**
   - Query email chips (`[email]`, `span[data-hovercard-id*="@"]`) scoped strictly to the active compose dialog, normalize to lowercase, deduplicate, and validate against `StrictEmailSchema`.
   - Read `input[name="subjectbox"]` value for optional default label / File Request title.
4. **Inserting the HTML Attachment Card:**
   - Locate the compose `div[role="textbox"][contenteditable="true"]`.
   - Find `.gmail_signature` (or `div[data-smartmail="gmail_signature"]`). Insert a blank line + card wrapper `<div>` + blank line *immediately before* the signature node (or at the current selection/end of body if no signature exists).
   - Dispatch an `input` event (`new InputEvent('input', { bubbles: true })`) so Gmail marks the draft dirty and auto-saves immediately!

---

## 7. Recommended Tech Stack & Project Structure

- **Framework / Bundler:** **WXT** (`wxt.dev`, Vite-based MV3 framework with built-in Shadow DOM content-script UI, Offscreen support, and HMR) + **React 19** + **TypeScript** + **Tailwind CSS v4** (scoped inside Shadow DOM)
- **Testing:** **Vitest** (crypto golden vectors, PKCE + refresh mutex, HTML card escaping) + **Playwright** (extension loading + mocked Gmail DOM fixture E2E)

```text
3f-share-extension/
├── entrypoints/
│   ├── background.ts              # Token vault, PKCE login, refresh mutex, API client
│   ├── offscreen/                 # Offscreen document + Web Worker for 4 MiB STREAM crypto
│   │   ├── index.html
│   │   ├── main.ts
│   │   └── crypto.worker.ts
│   ├── gmail.content/             # Content script for https://mail.google.com/*
│   │   ├── index.ts               # MutationObserver + compose lifecycle
│   │   ├── selectors.ts           # Isolated ARIA-first Gmail DOM selectors
│   │   ├── card-template.ts       # Escaped, email-client-safe HTML card builder
│   │   ├── OrangePaperclip.tsx    # 3F Orange paperclip button (#E6511A)
│   │   └── ComposePopover.tsx     # Shadow-DOM Send & Request popover
│   └── popup/                     # Browser toolbar popup (Send / Request / Activity)
│       ├── index.html
│       ├── App.tsx
│       └── components/
├── lib/
│   ├── shared-crypto/             # Synced/shared 3FSHARE-V1 engine & constants
│   ├── api.ts                     # Typed client for share.3fconstruction.net
│   ├── auth.ts                    # PKCE S256 + single-flight refresh manager
│   └── upload-orchestrator.ts     # 4 MiB streaming slice -> 16 MiB multipart uploader
├── public/icons/                  # 3F Orange square SVG-derived PNGs (16/32/48/128)
└── test/
    ├── crypto-compat.test.ts      # Validates against share repo golden vectors
    ├── auth-refresh.test.ts       # Refresh mutex & revocation tests
    ├── card-template.test.ts      # XSS escaping & Outlook/Gmail HTML safety
    └── gmail-dom.test.ts          # Toolbar mounting & signature preservation
```

---

## 8. Phased Implementation Plan & Acceptance Criteria

### Phase 1 — MV3 Scaffold, Auth & Toolbar Popup
- Set up WXT + TypeScript + shared `3FSHARE-V1` crypto module + golden vector tests.
- Implement `chrome.identity.launchWebAuthFlow` PKCE login, single-flight refresh mutex, and sign-out/revoke.
- Build Toolbar Popup with **Send Files**, **Request a File**, and **Recent Activity** tabs.
- **Done when:** A 50 MB file uploaded from the Popup decrypts cleanly on `https://share.3fconstruction.net/s/:shareId`.

### Phase 2 — Gmail Orange Paperclip & Attachment Card
- Implement `MutationObserver` compose detector for modal compose, popped-out compose, and inline reply/forward.
- Render the `#E6511A` Orange Paperclip beside Gmail's native paperclip without duplicating on Gmail re-renders.
- Build Shadow-DOM `ComposePopover` with streaming encryption/upload, Cancel (`DELETE /api/shares/:id`), and HTML card insertion above the Gmail signature.
- **Done when:** Clicking the orange paperclip in Gmail uploads a >25 MB PDF, inserts the branded card above the signature without disturbing signature formatting, triggers Gmail draft auto-save, and the recipient receives a working download link.

### Phase 3 — Gmail Smart Features & 1 GiB Stress Testing
- Auto-populate `Email OTP` recipients from Gmail `To`/`Cc` chips and default label/title from Gmail Subject.
- Add **Request a File** tab inside the Gmail popover to insert one-time `/r/:requestId` upload cards.
- Add optional `> 20 MB` drag-and-drop nudge banner in Gmail.
- Stress-test a **500 MB–1 GiB** upload to verify bounded RAM (< 100 MB), Service Worker keep-alive via `chrome.runtime.Port`, and clean retry/abort behavior.

### Phase 4 — Enterprise Rollout (Google Workspace)
- Publish to the **Chrome Web Store** as **Private (Domain-Restricted to `3fconstruction.net`)** — fast review, invisible to the public, fixed Extension ID.
- Register `https://<PUBLISHED_ID>.chromiumapp.org` in `ALLOWED_EXTENSION_REDIRECT_ORIGINS` on `share.3fconstruction.net`.
- Optionally force-install for the entire team via **Google Workspace Admin Console → Devices → Chrome → Apps & extensions**.

---

## 9. Security & Privacy Verification Checklist
- [ ] Gmail content script has **zero** access to `accessToken` or `refreshToken`.
- [ ] All filenames, titles, and recipient strings inserted into Gmail HTML are strictly HTML-escaped (no XSS via malicious filenames).
- [ ] `urlKey` is generated with `crypto.getRandomValues(new Uint8Array(32))` and never sent in any API request body, query string, or log.
- [ ] `notifyRecipients.enabled` is always `false` for Gmail-inserted shares.
- [ ] Password-protected share passphrases are never auto-inserted into the email body.
- [ ] Refresh token rotation uses a single-flight mutex and revokes cleanly on Sign Out.
- [ ] Canceling an in-progress upload immediately aborts active requests and calls `DELETE /api/shares/:shareId`.
- [ ] No Gmail API scopes or non-essential Chrome permissions are requested.
