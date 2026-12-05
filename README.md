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

### Clone the Web Repository

```bash
git clone https://github.com/AdityaChuhan-bot/happy-pharmacy-web.git
cd happy-pharmacy-web
```

### Clone the Android Repository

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
