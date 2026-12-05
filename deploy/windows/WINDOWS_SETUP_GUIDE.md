# Happy Pharmacy Khata — Windows Local Host & LAN Deployment Guide

> **Important:** An AI Studio web preview runs in a temporary sandbox and does **not** prove persistent Windows background service hosting or local Wi-Fi reachability. Follow this guide to deploy the real server on your pharmacy's Windows desktop PC.

## 1. Prerequisites on the Pharmacy Windows PC
- Windows 10 or Windows 11 desktop computer connected to the shop Wi-Fi router (Ethernet cable recommended for the PC).
- **Node.js 22 LTS** (free, from `https://nodejs.org`).
- **WinSW-x64.exe** (free MIT Windows Service Wrapper from `https://github.com/winsw/winsw/releases`) renamed to `deploy\windows\HappyPharmacyKhataServer.exe`.

## 2. Install as an Always-On Windows Service
1. Set your shop Wi-Fi/Ethernet network profile in Windows Settings → Network & Internet to **Private network** (never Public).
2. Open PowerShell as **Administrator** and run:
   ```powershell
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
   .\deploy\windows\install-windows-service.ps1
   ```
3. The script automatically:
   - Builds the desktop web app bundle.
   - Creates `C:\ProgramData\HappyPharmacyKhata\db\khata.sqlite` (separate from code files).
   - Generates your pharmacy's Local Private Root CA + Server SAN TLS certificate and computes its SHA-256 SPKI pin.
   - Installs your Local Root CA into Windows Trusted Root store so Chrome opens `https://localhost:8443` with zero certificate warnings.
   - Adds a Windows Firewall rule opening TCP port `8443` **strictly on the Private network profile** (never exposed to the public internet).
   - Registers `HappyPharmacyKhataServer` as an **Automatic (Delayed Start)** Windows Service with automatic crash restart recovery.
4. Open Chrome via the new **Happy Pharmacy Khata** desktop shortcut (`https://localhost:8443`). Closing Chrome does **not** stop the server. Rebooting Windows automatically restarts the server before login.

## 3. Stabilize Local Wi-Fi IP Address (Router DHCP Reservation)
1. Log into your pharmacy Wi-Fi router admin page (typically `192.168.1.1` or `192.168.0.1`).
2. Under **LAN → DHCP Address Reservation**, bind the Windows desktop PC's MAC address to a fixed local IP (for example `192.168.1.50`).
3. If the LAN IP ever changes, regenerate the server certificate by deleting `C:\ProgramData\HappyPharmacyKhata\certs\server.*` and restarting the service (or pair again via QR).

## 4. Pair the Existing Happy Pharmacy Khata Android App
1. Ensure the Android phone is connected to the **same shop Wi-Fi**.
2. On Desktop Chrome, open **Wi-Fi & Android Sync** → click **Generate Pairing QR Code**.
3. On Android, scan the QR code (which provides the LAN URL, port `8443`, 6-digit single-use code, and `spki_sha256_pin`).
4. Android configures OkHttp `CertificatePinner` + custom `X509TrustManager` pinning that exact `spki_sha256_pin` and exchanges the code via `POST /api/v1/pairing/claim` for a persistent 256-bit Bearer token stored in `EncryptedSharedPreferences`.

## 5. Real Windows Acceptance Verification Checklist
- [ ] **Browser-Close Survival**: Close Chrome completely → record a payment on Android → reopen Chrome → verify the payment is immediately visible in the desktop ledger.
- [ ] **Windows Reboot Auto-Start**: Restart Windows → wait 30 seconds without opening Chrome → verify `https://<LAN-IP>:8443/api/v1/health` responds from Android.
- [ ] **Offline Queue & Provisional Invoices**: Put Android into Airplane Mode → enter a payment and a provisional draft invoice → restore Wi-Fi → confirm both sync automatically with zero duplicates and the draft receives an official sequential `HP/2026-27/XXXX` invoice number.
- [ ] **Backup & Restore Drill**: Open **Backup & Restore** → create an AES-256-GCM encrypted backup → click **Test Restore** and confirm `PRAGMA integrity_check: OK` and matching totals.
