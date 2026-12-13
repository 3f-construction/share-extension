<#
.SYNOPSIS
    Downloads, verifies, and installs (or updates) the 3F Secure Share for Gmail Chrome Extension on Windows.

.DESCRIPTION
    Fetches the latest unpacked release (pinned Extension ID: noanicankdlcfljlblfalbbdhggoiiaa)
    from GitHub Releases, verifies its SHA-256 checksum, extracts it to a permanent per-user
    directory (%LOCALAPPDATA%\3FConstruction\3f-secure-share-chrome), copies the install path
    to the clipboard, and opens Chrome to chrome://extensions.

    Compatible with Windows PowerShell 5.1 (built into Windows 10/11) and PowerShell 7+.
    No Administrator privileges, Node.js, or Git required.

.EXAMPLE
    # One-line install / update from PowerShell:
    irm https://raw.githubusercontent.com/3f-construction/share-extension/main/scripts/install-windows.ps1 | iex

.EXAMPLE
    # Install a specific release tag:
    .\install-windows.ps1 -Tag v1.0.0

.EXAMPLE
    # Remove the local extension files:
    .\install-windows.ps1 -Uninstall
#>

[CmdletBinding()]
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA '3FConstruction\3f-secure-share-chrome'),
    [string]$Tag = 'latest',
    [switch]$SkipBrowserLaunch,
    [switch]$Uninstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Repo = '3f-construction/share-extension'
$AssetName = '3f-secure-share-chrome-unpacked.zip'
$ChecksumAssetName = 'checksums.txt'
$PinnedExtensionId = 'noanicankdlcfljlblfalbbdhggoiiaa'

function Write-Header {
    param([string]$Text)
    Write-Host ''
    Write-Host '============================================================' -ForegroundColor DarkYellow
    Write-Host "  $Text" -ForegroundColor White
    Write-Host '============================================================' -ForegroundColor DarkYellow
}

function Write-Step {
    param([string]$Text)
    Write-Host "--> $Text" -ForegroundColor Cyan
}

function Find-ChromiumBrowser {
    $roots = @(
        [Environment]::GetEnvironmentVariable('ProgramFiles'),
        [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'),
        [Environment]::GetEnvironmentVariable('LOCALAPPDATA')
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }

    $relativePaths = @(
        'Google\Chrome\Application\chrome.exe',
        'BraveSoftware\Brave-Browser\Application\brave.exe',
        'Microsoft\Edge\Application\msedge.exe'
    )

    foreach ($rel in $relativePaths) {
        foreach ($root in $roots) {
            $candidate = Join-Path $root $rel
            if (Test-Path -LiteralPath $candidate) {
                return $candidate
            }
        }
    }
    return $null
}

Write-Header '3F Secure Share for Gmail - Windows Installer'

if ($Uninstall) {
    if (Test-Path -LiteralPath $InstallDir) {
        Write-Step "Removing extension directory: $InstallDir"
        Remove-Item -LiteralPath $InstallDir -Recurse -Force
        Write-Host 'Done. Also click "Remove" on the extension card in chrome://extensions.' -ForegroundColor Green
    } else {
        Write-Host "Extension directory not found at: $InstallDir" -ForegroundColor Yellow
    }
    return
}

# Ensure TLS 1.2 for Windows PowerShell 5.1
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # PowerShell 7+ manages TLS automatically
}

$isUpdate = Test-Path -LiteralPath (Join-Path $InstallDir 'manifest.json')

if ($Tag -eq 'latest' -or [string]::IsNullOrWhiteSpace($Tag)) {
    $baseUrl = "https://github.com/$Repo/releases/latest/download"
} else {
    $baseUrl = "https://github.com/$Repo/releases/download/$Tag"
}

$zipUrl = "$baseUrl/$AssetName"
$checksumUrl = "$baseUrl/$ChecksumAssetName"

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("3f-share-ext-" + [System.Guid]::NewGuid().ToString('N'))
$zipPath = Join-Path $tempRoot $AssetName
$checksumPath = Join-Path $tempRoot $ChecksumAssetName
$extractDir = Join-Path $tempRoot 'extracted'

try {
    New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null

    Write-Step "Downloading $AssetName ($Tag)..."
    Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing

    Write-Step 'Verifying SHA-256 checksum...'
    $checksumVerified = $false
    try {
        Invoke-WebRequest -Uri $checksumUrl -OutFile $checksumPath -UseBasicParsing
        $lines = Get-Content -LiteralPath $checksumPath
        $expectedLine = $lines | Where-Object { $_ -match [regex]::Escape($AssetName) } | Select-Object -First 1
        if ($expectedLine) {
            $expectedHash = ($expectedLine -split '\s+')[0].Trim().ToLowerInvariant()
            $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualHash -ne $expectedHash) {
                throw "SHA-256 mismatch! Expected $expectedHash, got $actualHash. Aborting."
            }
            Write-Host "    SHA-256 verified: $actualHash" -ForegroundColor Green
            $checksumVerified = $true
        }
    } catch {
        if ($_.Exception.Message -like 'SHA-256 mismatch*') {
            throw
        }
        Write-Host "    Warning: Could not download checksums.txt ($($_.Exception.Message)). Continuing." -ForegroundColor Yellow
    }

    if (-not $checksumVerified) {
        Write-Host '    Note: Checksum file not matched; proceeding with downloaded release archive.' -ForegroundColor Yellow
    }

    Write-Step 'Extracting archive...'
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

    # Locate folder containing manifest.json (supports either root or nested folder inside zip)
    $manifestFile = Get-ChildItem -LiteralPath $extractDir -Filter 'manifest.json' -Recurse | Select-Object -First 1
    if (-not $manifestFile) {
        throw 'Downloaded archive does not contain manifest.json.'
    }
    $sourceDir = $manifestFile.Directory.FullName

    # Verify manifest metadata before installing (StrictMode-safe property lookup)
    $manifestJson = Get-Content -LiteralPath $manifestFile.FullName -Raw | ConvertFrom-Json
    $extVersion = $manifestJson.version
    if (-not $manifestJson.PSObject.Properties['key'] -or [string]::IsNullOrWhiteSpace($manifestJson.key)) {
        Write-Host '    Warning: manifest.json does not include a pinned key.' -ForegroundColor Yellow
    }

    Write-Step "Installing version $extVersion to $InstallDir..."
    if (Test-Path -LiteralPath $InstallDir) {
        Remove-Item -LiteralPath $InstallDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    Copy-Item -Path (Join-Path $sourceDir '*') -Destination $InstallDir -Recurse -Force

    # Copy path to clipboard so user can paste directly into Chrome's Load Unpacked dialog
    $copiedToClipboard = $false
    try {
        Set-Clipboard -Value $InstallDir
        $copiedToClipboard = $true
    } catch {
        $copiedToClipboard = $false
    }

    Write-Host ''
    Write-Host "SUCCESS! 3F Secure Share v$extVersion installed to:" -ForegroundColor Green
    Write-Host "  $InstallDir" -ForegroundColor White
    if ($copiedToClipboard) {
        Write-Host '  (Folder path has been copied to your clipboard!)' -ForegroundColor DarkGray
    }
    Write-Host "  Expected Extension ID: $PinnedExtensionId" -ForegroundColor DarkGray
    Write-Host ''

    if ($isUpdate) {
        Write-Host 'NEXT STEPS (Update):' -ForegroundColor Yellow
        Write-Host '  1. In Chrome (chrome://extensions), click the Reload icon on "3F Secure Share for Gmail".'
        Write-Host '  2. Refresh any open Gmail tabs. Your login session is preserved.'
    } else {
        Write-Host 'NEXT STEPS (First-Time Setup in Chrome):' -ForegroundColor Yellow
        Write-Host '  1. In chrome://extensions, toggle "Developer mode" ON (top-right corner).'
        Write-Host '  2. Click "Load unpacked" (top-left corner).'
        if ($copiedToClipboard) {
            Write-Host '  3. Press Ctrl+V in the Folder box (path is on your clipboard), press Enter, and click "Select Folder".'
        } else {
            Write-Host "  3. Select this folder: $InstallDir"
        }
        Write-Host '  4. Pin the orange 3F icon to your Chrome toolbar, open Gmail, and sign in with 3F Google SSO.'
    }

    if (-not $SkipBrowserLaunch) {
        $browserExe = Find-ChromiumBrowser
        if ($browserExe) {
            Write-Host ''
            Write-Step "Opening extensions page in $([System.IO.Path]::GetFileName($browserExe))..."
            $extUrl = if ($browserExe -match 'msedge\.exe$') { 'edge://extensions' } else { 'chrome://extensions' }
            Start-Process -FilePath $browserExe -ArgumentList $extUrl | Out-Null
        } else {
            Write-Host ''
            Write-Host 'Open Chrome and navigate to chrome://extensions to finish setup.' -ForegroundColor Yellow
        }
    }
}
finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
