# 3F Secure Share for Gmail — Chrome Extension

Attach and request zero-knowledge encrypted files up to **1.00 GB (50 files)** directly inside **Gmail Compose** and your browser toolbar using **[3F Secure Share](https://share.3fconstruction.net)** — no 25 MB Gmail attachment limit, no Google Drive links, and full end-to-end AES-256-GCM encryption (`3FSHARE-V1`).

Compatible with **Google Chrome**, **Microsoft Edge**, **Brave**, and **Arc** (Chromium Manifest V3).

---

## Quick Install (Recommended — No Developer Tools Required)

### Windows (PowerShell One-Liner)

Open **PowerShell** (Start → type `PowerShell`) and paste:

```powershell
irm https://raw.githubusercontent.com/3f-construction/share-extension/main/scripts/install-windows.ps1 | iex
```

**What this script does** ([scripts/install-windows.ps1](scripts/install-windows.ps1)):
1. Downloads the latest release zip from GitHub and verifies its **SHA-256 checksum** (no Admin rights, Node.js, or Git required).
2. Extracts it cleanly to `%LOCALAPPDATA%\3FConstruction\3f-secure-share-chrome` (safe from Downloads cleanup, and supports clean in-place updates).
3. Copies the install folder path to your clipboard and opens Chrome to `chrome://extensions`.
4. In Chrome: toggle **Developer mode** ON → click **Load unpacked** → press **`Ctrl+V`** → press **Enter** → click **Select Folder**.
5. Pin **3F Secure Share** to your Chrome toolbar, refresh Gmail, and click **Sign in with 3F Google SSO**.

*(To update later on Windows, just re-run the same PowerShell command and click **Reload (`↻`)** in `chrome://extensions`. To uninstall local files, download `install-windows.ps1` and run `.\install-windows.ps1 -Uninstall`.)*

---

### Mac & Manual Windows Install (Direct Download)

Use the permanent download link below on any Mac or Windows computer. No Node.js, Git, or terminal is required:

> **[Download Latest Extension (`3f-secure-share-chrome-unpacked.zip`)](https://github.com/3f-construction/share-extension/releases/latest/download/3f-secure-share-chrome-unpacked.zip)**

1. **Download & Unzip**
   - Click the download link above to save `3f-secure-share-chrome-unpacked.zip`.
   - Unzip it and move the extracted **`3f-secure-share-chrome`** folder to a permanent location you won't accidentally delete (for example, `Documents/3f-secure-share-chrome` — *do not leave it in Downloads if you clear Downloads periodically*).
2. **Open Chrome Extensions**
   - In Chrome, type `chrome://extensions` into the address bar and press **Enter** *(in Edge use `edge://extensions`, in Brave use `brave://extensions`)*.
3. **Enable Developer Mode**
   - Toggle **Developer mode** ON in the top-right corner.
4. **Load the Extension**
   - Click **Load unpacked** in the top-left corner.
   - Select the unzipped **`3f-secure-share-chrome`** folder (the folder containing `manifest.json`) and click **Select**.
   - You should see **3F Secure Share for Gmail** appear with Extension ID `noanicankdlcfljlblfalbbdhggoiiaa`.
5. **Pin to Toolbar (Optional but Recommended)**
   - Click the puzzle-piece **Extensions** icon in Chrome's top-right toolbar and click the **Pin** icon next to **3F Secure Share for Gmail**.
6. **Sign In**
   - Click the orange **3F** icon in your toolbar (or open Gmail, click **Compose**, and click the **orange paperclip** beside Gmail's gray paperclip).
   - Click **Sign in with 3F Google SSO** and sign in with your `@3fconstruction.net` or `@monroeresidential.com` Google account.
   - If Gmail was already open before you installed the extension, **refresh the Gmail tab once**.

---

## How to Update to a New Version

1. Download the latest zip from the same permanent link:
   **[Download Latest Extension](https://github.com/3f-construction/share-extension/releases/latest/download/3f-secure-share-chrome-unpacked.zip)**
2. Unzip it and replace the files in your existing `3f-secure-share-chrome` folder.
3. Open `chrome://extensions` and click the **Reload (`↻`)** icon on the **3F Secure Share for Gmail** card.
4. Refresh any open Gmail tabs. Your login session is preserved automatically.

---

## How to Use

### 1. Inside Gmail Compose (Orange Paperclip)
- Open **Compose**, **Reply**, or **Forward** in Gmail (`https://mail.google.com`).
- Click the **3F Orange Paperclip** immediately to the right of Gmail's native gray paperclip.
- **Send Files tab:**
  - Drag and drop or browse up to **50 files / 1.00 GB**.
  - Choose protection:
    - **Open Link** — frictionless download; the 256-bit encryption key lives solely in the URL `#fragment`.
    - **Email OTP** — automatically locks downloads to the email addresses in Gmail's **To, Cc, and Bcc** fields (synced live, read-only). Optionally check **Also require a password** for two-factor protection.
    - **Password** — requires a passphrase to decrypt (includes a strong passphrase generator; passphrases are *never* inserted into the email body — use the one-click **Copy Password** toast to share separately via SMS/phone).
  - Configure expiry (`24 hours` / `7 days` / `14 days` / `30 days`), **One-Click (Burn after 1 download)**, and **Email me a receipt when downloaded**.
  - Click **Encrypt & Insert into Email** — files encrypt locally in 4 MiB AES-256-GCM frames, stream to `share.3fconstruction.net`, and insert a clean, email-client-safe 3F attachment card right above your Gmail signature.
- **Request Files tab:**
  - Create a one-time `/r/:requestId` upload link (title auto-filled from your Gmail Subject) in **Standard SSE-C** or **Zero-Knowledge Passphrase** mode and insert an "Upload Requested Files" card above your signature.
- **Large-File Nudge:**
  - Dropping a file over 20 MB onto Gmail Compose (or triggering Gmail's 25 MB Google Drive warning) shows a dismissible 3F banner offering to send it encrypted with 3F Secure Share instead.

### 2. Browser Toolbar Popup
Click the **3F** icon in Chrome's toolbar from any tab to:
- **Send Files:** Encrypt & upload files, copy the secure link, or display a locally generated **QR code** (never sent to any external service).
- **Request File:** Generate a one-time upload link (optionally emailing an invite directly).
- **Activity:** View recent Sent Shares and File Requests, check download/upload status, copy links, revoke active items immediately, or jump to `https://share.3fconstruction.net/dashboard`.

---

## One-Click & Company-Wide Deployment (When Ready)

Chrome blocks direct one-click extension installs from arbitrary URLs for security. When you're ready to replace manual "Load unpacked" installs with one-click or zero-click installs across the team:

1. **Private Chrome Web Store Listing (One-Click "Add to Chrome" Link):**
   - Download **`3f-secure-share-cws-upload.zip`** from the [latest GitHub Release](https://github.com/3f-construction/share-extension/releases/latest) (this build automatically strips `"key"` as required by the Chrome Web Store).
   - Upload it in the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) and set visibility to **Private → Trusted Testers / Domain (`3fconstruction.net`)**.
   - Add the Store-assigned Extension ID (`https://<STORE_ID>.chromiumapp.org`) to `ALLOWED_EXTENSION_REDIRECT_ORIGINS` in `share`'s `wrangler.jsonc` (comma-separated alongside the unpacked ID) and redeploy `share.3fconstruction.net`.
2. **Google Workspace Force-Install (Zero-Click for Everyone):**
   - In **Google Workspace Admin Console → Devices → Chrome → Apps & extensions → Users & browsers**, add the published Chrome Web Store Extension ID and set installation policy to **Force install + pin to browser toolbar**.

---

## Security & Privacy Architecture

- **Zero Tokens in Gmail Page Context:** OAuth access tokens (`chrome.storage.session`, memory-only) and rotating single-use refresh tokens (`chrome.storage.local`, serialized by a single-flight mutex) live exclusively in the MV3 Background Service Worker. The Gmail content script has zero access to tokens.
- **Shadow DOM UI Isolation:** All Gmail UI (popover and large-file nudge) renders inside a Shadow DOM root; inserted HTML cards strictly HTML-escape all filenames, titles, and instructions.
- **Zero-Knowledge `3FSHARE-V1` Compatibility:** Uses the exact wire format (`4 MiB` STREAM AEAD frames, `16 MiB + 64 B` multipart parts, `600,000`-iteration PBKDF2-SHA256, HKDF-SHA256) verified against the `share` repo's golden test vectors in [test/fixtures/crypto-vectors.json](test/fixtures/crypto-vectors.json).
- **Bounded Memory Streaming:** Files up to 1.00 GB are sliced lazily 4 MiB at a time over a persistent `chrome.runtime.Port` with pull-based backpressure and encrypted in an Offscreen Document Web Worker so Gmail never freezes and the Service Worker stays alive.
- **Minimal Permissions:** Only `identity`, `storage`, `offscreen`, and `host_permissions: ["https://share.3fconstruction.net/*"]`. No Gmail API scopes, no `<all_urls>`, no `tabs`, and no `cookies`.

---

## For Developers

### Prerequisites
- Node.js 20+ and npm

### Commands
```bash
npm install        # Install dependencies & generate WXT types
npm run dev        # Run WXT dev server with HMR
npm run typecheck  # Strict TypeScript check
npm test           # Run Vitest suite (crypto vectors, PKCE mutex, XSS, Gmail DOM, uploader)
npm run build      # Build unpacked MV3 extension (with pinned key) into .output/chrome-mv3/
npm run zip        # Build Chrome Web Store zip (CWS_PACKAGE=1 strips manifest.key)
```

### Publishing a New Release (GitHub Actions)

Every push and PR to `main` runs the CI workflow ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

To publish a new downloadable release (which automatically updates the permanent `releases/latest/download/3f-secure-share-chrome-unpacked.zip` link):

- **Via Git Tag:**
  1. Bump `"version"` in `package.json` and `wxt.config.ts`.
  2. Tag and push:
     ```bash
     git tag v1.0.1
     git push origin v1.0.1
     ```
- **Or Manually from GitHub:**
  Go to **Actions → Release Chrome Extension → Run workflow** and click **Run workflow**.

### Pinned Unpacked Extension ID
Unpacked builds (`npm run build` / `npm run dev`) include a public RSA `"key"` in [wxt.config.ts](wxt.config.ts), pinning the Extension ID to:
- **ID:** `noanicankdlcfljlblfalbbdhggoiiaa`
- **OAuth Redirect Origin:** `https://noanicankdlcfljlblfalbbdhggoiiaa.chromiumapp.org` (pre-configured in `ALLOWED_EXTENSION_REDIRECT_ORIGINS` on `share.3fconstruction.net`)
