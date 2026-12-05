#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Installs Happy Pharmacy Khata as a persistent Windows background service with local HTTPS,
  Windows Trusted Root CA for Chrome, and a Private-network-only Windows Firewall rule.
#>

$ErrorActionPreference = "Stop"
$AppRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$DataDir = "C:\ProgramData\HappyPharmacyKhata"
$ServiceName = "HappyPharmacyKhataServer"
$WinSwExe = Join-Path $PSScriptRoot "HappyPharmacyKhataServer.exe"
$WinSwXml = Join-Path $PSScriptRoot "HappyPharmacyKhataServer.xml"
$HttpsPort = 8443

Write-Host "=== Happy Pharmacy Khata — Windows Host Installer ===" -ForegroundColor Cyan

# 1. Verify Node.js
$nodeVer = & node -v 2>$null
if (-not $nodeVer) {
  throw "Node.js 20+ LTS is required. Install Node.js from https://nodejs.org and re-run this script."
}
Write-Host "Detected Node.js $nodeVer"

# 2. Ensure persistent data folders exist outside the application directory
New-Item -ItemType Directory -Force -Path "$DataDir\db", "$DataDir\backups", "$DataDir\certs", "$DataDir\logs", "$DataDir\tmp" | Out-Null

# 3. Install dependencies and build production desktop web bundle
Push-Location $AppRoot
try {
  Write-Host "Installing npm dependencies..."
  npm install
  Write-Host "Building desktop web application bundle..."
  npm run build

  # Generate local Private Root CA & SAN server cert on first run if missing
  $env:DATA_DIR = $DataDir
  Write-Host "Initializing SQLite database and local TLS certificates..."
  node -e "import('./server/config.ts').then(async ({ loadServerConfig }) => { const { ensureLocalTlsCertificates } = await import('./server/security.ts'); const cfg = loadServerConfig('$($DataDir -replace '\\','\\\\')'); ensureLocalTlsCertificates(cfg.certsDir); console.log('Certificates ready at ' + cfg.certsDir); })" 2>$null
  if (-not (Test-Path "$DataDir\certs\happy-pharmacy-root-ca.crt")) {
    npx tsx -e "import { loadServerConfig } from './server/config'; import { ensureLocalTlsCertificates } from './server/security'; const cfg = loadServerConfig(); const tls = ensureLocalTlsCertificates(cfg.certsDir); console.log('SPKI PIN:', tls.spkiSha256Pin);"
  }
} finally {
  Pop-Location
}

# 4. Trust the Pharmacy's Local Root CA on this desktop PC so Chrome shows no HTTPS warning
$CaCertPath = "$DataDir\certs\happy-pharmacy-root-ca.crt"
if (Test-Path $CaCertPath) {
  Write-Host "Installing Happy Pharmacy Local Root CA into Windows Trusted Root store..."
  Import-Certificate -FilePath $CaCertPath -CertStoreLocation "Cert:\LocalMachine\Root" | Out-Null
}

# 5. Open Windows Firewall strictly on Private network profile (NEVER Public)
Write-Host "Configuring Windows Firewall (TCP $HttpsPort, Private Wi-Fi profile only)..."
Remove-NetFirewallRule -DisplayName "Happy Pharmacy Khata Local LAN HTTPS" -ErrorAction SilentlyContinue
New-NetFirewallRule `
  -DisplayName "Happy Pharmacy Khata Local LAN HTTPS" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort $HttpsPort `
  -Profile Private `
  -Action Allow | Out-Null

# 6. Register and start WinSW Windows Service
if (-not (Test-Path $WinSwExe)) {
  Write-Host ""
  Write-Host "NOTE: Place the free WinSW-x64.exe binary (from https://github.com/winsw/winsw/releases)" -ForegroundColor Yellow
  Write-Host "at: $WinSwExe" -ForegroundColor Yellow
  Write-Host "Then run: `"$WinSwExe`" install && `"$WinSwExe`" start" -ForegroundColor Yellow
} else {
  Write-Host "Installing and starting Windows service '$ServiceName'..."
  & $WinSwExe stop 2>$null
  & $WinSwExe uninstall 2>$null
  & $WinSwExe install $WinSwXml
  & $WinSwExe start
}

# 7. Create Desktop shortcut for Chrome
$DesktopShortcut = Join-Path ([Environment]::GetFolderPath("Desktop")) "Happy Pharmacy Khata.url"
@"
[InternetShortcut]
URL=https://localhost:$HttpsPort
"@ | Set-Content -Path $DesktopShortcut -Encoding ASCII

Write-Host ""
Write-Host "Installation complete!" -ForegroundColor Green
Write-Host "Desktop Web App URL : https://localhost:$HttpsPort"
Write-Host "Persistent Data Dir : $DataDir"
Write-Host "Closing Chrome will NOT stop the background server or Android sync."
