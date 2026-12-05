# Happy Pharmacy

**Pharmacy Management & Digital Khata Platform**

Happy Pharmacy is a digital pharmacy management platform designed to streamline routine business operations through a unified and structured application ecosystem.

The project focuses on customer account management, GST billing, product and inventory workflows, business record management, and synchronization between desktop and Android environments.

## 1. Project Overview

Happy Pharmacy consists of two complementary applications:

| Application | Purpose |
|---|---|
| **Happy Pharmacy Web** | Desktop-oriented pharmacy management interface |
| **Happy Pharmacy App** | Companion Android application for mobile access and supported workflows |

Both applications are developed as parts of the same ecosystem, with the objective of providing a consistent and connected pharmacy management experience.

## 2. Applications & Repositories

### A. Happy Pharmacy Web — Desktop Application

The web application provides the desktop environment for managing pharmacy operations, customer accounts, billing and other supported business workflows.

**Repository:**  
[happy-pharmacy-web](https://github.com/AdityaChuhan-bot/happy-pharmacy-web)

Key areas:
- Customer Khata and account management.
- GST billing and invoicing.
- Product and inventory management.
- Business record management.
- Desktop-side Wi-Fi Android Sync functionality.

### B. Happy Pharmacy App — Android Companion Application

The Android application extends the Happy Pharmacy ecosystem to mobile devices.

**Repository:**  
[happy-pharmacy-App](https://github.com/AdityaChuhan-bot/happy-pharmacy-App)

Its development focuses on:
- Mobile access to supported pharmacy workflows.
- Customer and transaction management.
- Billing-related functionality.
- Integration with the desktop web application.
- Local Wi-Fi device pairing and data synchronization.

The Android application is intended to work with the existing synchronization functionality provided by the desktop application.

## 3. Core Functional Modules

### Customer Account Management
- Maintain structured customer records.
- Track transactions and outstanding balances.
- Access customer account information and transaction history.

### GST Billing & Invoicing
- Create and manage GST invoices.
- Associate invoices with customer records.
- Support streamlined customer selection and billing workflows.

### Product & Inventory Management
- Maintain pharmacy product information.
- Support inventory-related operations.
- Organize product records for efficient access and management.

### Desktop–Android Synchronization
The desktop web application includes a Wi-Fi Android Sync capability designed to facilitate communication with the companion Android application over a local network.

The integration aims to support:
- Device pairing.
- Communication with the existing desktop synchronization service.
- Synchronization of supported business records.
- Consistent data handling across connected devices.
- Connection recovery and synchronization management.

Actual synchronization capabilities depend on the implemented integration and supported data contracts.

## 4. Platform Architecture

Happy Pharmacy follows a complementary desktop–mobile architecture.

```text
             HAPPY PHARMACY ECOSYSTEM
                       |
          +------------+------------+
          |                         |
    Desktop Web App           Android App
          |                         |
    Web Management            Mobile Interface
          |                         |
          +------ Local Wi-Fi ------+
                     |
             Data Synchronization
```

The desktop and Android applications maintain separate repositories while contributing to the same overall product ecosystem.

The Android integration is designed around the existing desktop synchronization implementation rather than introducing a competing desktop synchronization system.

## 5. Technology Stack

The technology stack, application architecture, dependencies and runtime requirements are defined by each application's source code.

Refer to the respective repository configuration files for implementation-specific details.

## 6. Installation & Setup

### Portable Windows Laptop Setup (No Admin Access, No Node.js Required)

Use this method on any standard Windows laptop without installing Node.js system-wide:

1. **Download the project ZIP** (from Google AI Studio or GitHub).
2. **Extract the ZIP** into a normal folder such as `Downloads\Happy Pharmacy Web` or `Desktop\Happy Pharmacy Web` (folder paths with spaces are supported).
3. **Open the extracted folder** and locate **`run-happy-pharmacy-no-nodejs.bat`** next to `package.json`.
4. **Double-click `run-happy-pharmacy-no-nodejs.bat`** to start.
   - On the first run, it automatically downloads official portable **Node.js 22 LTS** into `.runtime\node-portable` (inside the project folder only — no Administrator access and no Windows system PATH changes).
   - It installs dependencies cleanly and auto-generates valid local TLS certificates inside `data\certs\` for Android HTTPS certificate pinning.
5. **Allow Windows Firewall on Private Networks**: if Windows Defender Firewall prompts when Node.js starts, allow **Private networks** so your Android phone on the same Wi-Fi can connect.
6. **Use the Desktop Web App**: your browser opens automatically to **`http://127.0.0.1:3000`** once the server is ready. Keep the terminal window open while working and press **`Ctrl+C`** to stop safely.
7. **Pair your Android phone**: open **Settings** (gear icon at the bottom-left of the sidebar) → **Wi-Fi & Android Sync** → **Generate Pairing QR Code**, then scan the QR code from the **Happy Pharmacy Khata** Android app on the same Wi-Fi network.

> **Updating later without losing data:** Your SQLite database lives in `data\db\khata.sqlite`. When updating files from a newer ZIP, keep your existing `data\db\` and `data\backups\` folders — the server preserves existing records on every startup.

### Troubleshooting (Windows Portable & Wi-Fi Sync)

- **Dependency install fails (`npm install`)**:
  - Verify your laptop has internet access on first launch and re-run `run-happy-pharmacy-no-nodejs.bat`.
  - If Windows Security / antivirus locks files inside `node_modules`, allow the extracted folder and retry.
  - Close any other running Happy Pharmacy terminal window before retrying.
- **Certificate startup error (`ERR_OSSL_PEM_NO_START_LINE` or invalid PEM)**:
  - The server automatically detects missing, 0-byte, or corrupted files in `data\certs\` and regenerates a fresh Local Root CA + Server SAN certificate with SPKI pinning on startup.
  - After a certificate regeneration, scan a fresh QR code in Android so the app pins the new SPKI hash.
- **Windows Firewall blocks Android phone from connecting**:
  - Confirm both the laptop and Android phone are on the **same Wi-Fi network** (avoid Guest Wi-Fi with AP/client isolation).
  - Set the laptop Wi-Fi network profile to **Private** in Windows Settings → Network & internet → Wi-Fi.
  - Allow inbound TCP traffic on ports **3000** (local web UI) and **8443** (Android pinned HTTPS) for Private networks.
- **Wrong LAN IP or no LAN IP detected**:
  - Disconnect VPNs or connect to your pharmacy Wi-Fi, then click **Generate Fresh Code**.
  - The server automatically prioritizes real Wi-Fi/Ethernet adapters over virtual adapters (WSL/Hyper-V/VirtualBox). You can also explicitly set `HOST_LAN_IP=192.168.x.y` in `.env`.

### Developer / Git Clone Setup

#### Clone the Web Repository

```bash
git clone https://github.com/AdityaChuhan-bot/happy-pharmacy-web.git
cd happy-pharmacy-web
npm install
npm run dev
```

#### Clone the Android Repository

```bash
git clone https://github.com/AdityaChuhan-bot/happy-pharmacy-App.git
cd happy-pharmacy-App
```

Each application has its own dependencies, configuration and development environment. Follow the setup instructions and configuration files provided in the respective repository.

## 7. Security & Data Integrity

Security and data consistency are important considerations for a pharmacy management platform.

Development considerations include:
- Secure handling of application credentials.
- Appropriate authentication for device communication.
- Protection of customer and business records.
- Prevention of duplicate records during synchronization.
- Reliable handling of interrupted connections.
- Consistent data across supported platforms.

## 8. Development Status

**Project Status: Active Development**

Happy Pharmacy is under active development. Its applications, modules and integrations are being implemented and refined progressively.

Development priorities include:
- Pharmacy management workflows.
- Customer Khata and transaction management.
- GST billing and invoicing.
- Product and inventory workflows.
- Android application development.
- Desktop–Android integration.
- Reliable local-network synchronization.
- Application stability and usability.

## 9. Project Repositories

| Component | Repository |
|---|---|
| Desktop Web Application | [happy-pharmacy-web](https://github.com/AdityaChuhan-bot/happy-pharmacy-web) |
| Android Companion Application | [happy-pharmacy-App](https://github.com/AdityaChuhan-bot/happy-pharmacy-App) |

---

<p align="center">
  <strong>Happy Pharmacy</strong><br>
  Pharmacy Management & Digital Khata Platform<br>
  <em>One ecosystem. Desktop and mobile.</em>
</p>
