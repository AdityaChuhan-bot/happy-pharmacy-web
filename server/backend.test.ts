import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from './sqlite';
import { buildKhataApp } from '../server';
import { executeWithIdempotency } from './security';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('concurrent sequential invoices, partial payments, and reversals preserve exact SQLite ledger invariants', () => {
  const dir = makeTempDir('hpk-ledger-');
  const { db, ledger, events } = buildKhataApp(dir, { seedIfEmpty: false });

  try {
    const { account } = ledger.createAccount(
      { account_type: 'CUSTOMER', name: 'Test Patient', phone: '9876543210' },
      'desktop-web',
    );

    // Create 10 sequential invoices
    const numbers: string[] = [];
    for (let i = 0; i < 10; i++) {
      const { invoice } = ledger.createInvoice(
        {
          account_id: account.id,
          invoice_date: '2026-05-10',
          items: [
            {
              description: `Medicine ${i + 1}`,
              hsn_code: '3004',
              quantity: 1,
              unit: 'Strip',
              rate_paise: 10000,
              discount_bps: 0,
              gst_rate_bps: 1200,
            },
          ],
          paid_paise: 5000,
          payment_mode: 'UPI',
        },
        i % 2 === 0 ? 'desktop-web' : 'android-phone-1',
      );
      numbers.push(invoice.invoice_number);
    }

    assert.equal(new Set(numbers).size, 10);
    assert.equal(numbers[0], 'HP/2026-27/0001');
    assert.equal(numbers[9], 'HP/2026-27/0010');

    // Each invoice: 100 + 12% GST = 112.00 (11200 paise), paid 50.00 (5000 paise) => net due 6200 * 10 = 62000 paise
    const afterInvoices = ledger.getAccountById(account.id)!;
    assert.equal(afterInvoices.current_balance_paise, 62000);

    // Record extra payment and then reverse it
    const { entry: payEntry } = ledger.createLedgerEntry(
      {
        account_id: account.id,
        entry_type: 'PAYMENT',
        direction: 'CR',
        amount_paise: 12000,
        payment_mode: 'CASH',
        notes: 'Extra payment',
      },
      'android-phone-1',
    );
    assert.equal(ledger.getAccountById(account.id)!.current_balance_paise, 50000);

    ledger.reverseLedgerEntry(payEntry.id, 'Duplicate entry', 'desktop-web');
    assert.equal(ledger.getAccountById(account.id)!.current_balance_paise, 62000);

    // Double-reversal must fail
    assert.throws(() => ledger.reverseLedgerEntry(payEntry.id, 'Again', 'desktop-web'), /already been reversed/);

    // Optimistic version conflict must fail with 409
    assert.throws(
      () => ledger.updateAccount(account.id, { phone: '9000000000' }, 1, 'android-phone-1'),
      /modified on another device/,
    );

    const integrity = ledger.verifyLedgerBalances();
    assert.equal(integrity.sqlite_ok, true);
    assert.equal(integrity.balances_ok, true);
    assert.equal(integrity.mismatches.length, 0);
  } finally {
    events.destroy();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('idempotency prevents duplicate financial postings on network retries', () => {
  const dir = makeTempDir('hpk-idemp-');
  const { db, ledger, events } = buildKhataApp(dir, { seedIfEmpty: false });

  try {
    const { account } = ledger.createAccount(
      { account_type: 'CUSTOMER', name: 'Retry Test Customer', phone: '9811111111' },
      'android-1',
    );
    const body = {
      account_id: account.id,
      entry_type: 'DEBIT' as const,
      direction: 'DR' as const,
      amount_paise: 25000,
    };

    const first = executeWithIdempotency(
      db,
      { idempotencyKey: 'uuid-retry-1', method: 'POST', path: '/api/v1/ledger/entries', requestBody: body },
      () => ({ status: 201, body: ledger.createLedgerEntry(body, 'android-1') }),
    );
    const second = executeWithIdempotency(
      db,
      { idempotencyKey: 'uuid-retry-1', method: 'POST', path: '/api/v1/ledger/entries', requestBody: body },
      () => ({ status: 201, body: ledger.createLedgerEntry(body, 'android-1') }),
    );

    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.equal(ledger.getAccountById(account.id)!.current_balance_paise, 25000);
  } finally {
    events.destroy();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pairing code is single-use and produces valid TLS SPKI pin', async () => {
  const dir = makeTempDir('hpk-pair-');
  const { db, security, events } = buildKhataApp(dir, { seedIfEmpty: false });

  try {
    const session = await security.createPairingSession(['192.168.1.42']);
    assert.match(session.code, /^\d{6}$/);
    assert.equal(session.qr_payload.v, 1);
    assert.deepEqual(session.qr_payload.urls, ['https://192.168.1.42:8443']);
    assert.equal(session.qr_payload.urls.some((u) => u.includes('.local')), false);
    assert.match(session.qr_payload.pin, /^sha256\/[A-Za-z0-9+/=]+$/);

    const claimed = security.claimPairingCode({ code: session.code, deviceName: 'Counter Pixel' });
    assert.ok(claimed.device_token.startsWith('hpk_'));

    // Reusing the same pairing code must fail
    assert.throws(
      () => security.claimPairingCode({ code: session.code, deviceName: 'Second Phone' }),
      /already (?:been )?used|invalid/i,
    );
  } finally {
    events.destroy();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('encrypted backup verify and atomic restore recover prior database state cleanly', async () => {
  const dir = makeTempDir('hpk-backup-');
  const { db, ledger, backups, events } = buildKhataApp(dir, { seedIfEmpty: false });

  try {
    const { account } = ledger.createAccount(
      { account_type: 'CUSTOMER', name: 'Before Backup Customer', phone: '9911223344', opening_balance_paise: 15000 },
      'desktop-web',
    );
    const bk = await backups.createEncryptedBackup('strong-pass-123', 'MANUAL');
    const { filePath } = backups.getBackupFilePath(bk.id);
    const envelope = fs.readFileSync(filePath);

    const verified = backups.verifyBackupBuffer(envelope, 'strong-pass-123', bk.id);
    assert.equal(verified.integrity_ok, true);
    assert.equal(verified.balances_ok, true);
    assert.equal(verified.accounts_count, 1);
    assert.equal(verified.total_receivable_paise, 15000);

    // Mutate live DB after backup
    ledger.createAccount({ account_type: 'CUSTOMER', name: 'After Backup Customer' }, 'desktop-web');
    assert.equal(ledger.listAccounts().length, 2);

    // Restore from backup and verify live DB reverted to 1 account
    const restored = await backups.restoreFromBuffer(envelope, 'strong-pass-123');
    assert.equal(restored.restored, true);
    assert.equal(ledger.listAccounts().length, 1);
    assert.equal(ledger.getAccountById(account.id)!.name, 'Before Backup Customer');
  } finally {
    events.destroy();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Android SQLite .db migration analyzer and atomic commit import data read-only without duplicates', async () => {
  const dir = makeTempDir('hpk-mig-');
  const { db, ledger, migration, events } = buildKhataApp(dir, { seedIfEmpty: false });

  try {
    // Build a realistic legacy Android Room/SQLite .db file
    const legacyDbPath = path.join(dir, 'legacy-android.db');
    const legacyConn = new Database(legacyDbPath);
    legacyConn.exec(`
      CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT, phone TEXT, address TEXT, opening_balance REAL);
      CREATE TABLE transactions (id TEXT PRIMARY KEY, customer_id TEXT, type TEXT, direction TEXT, amount REAL, date TEXT, notes TEXT);
      INSERT INTO customers VALUES ('old-c1', 'Sita Devi', '9829099887', 'Sodala Jaipur', 0);
      INSERT INTO transactions VALUES ('old-t1', 'old-c1', 'DEBIT', 'DR', 425.50, '2026-04-02', 'Legacy prescription');
      INSERT INTO transactions VALUES ('old-t2', 'old-c1', 'PAYMENT', 'CR', 125.50, '2026-04-03', 'Cash paid');
    `);
    legacyConn.close();

    const buf = fs.readFileSync(legacyDbPath);
    const analysis = migration.analyzeUpload({ buffer: buf, filename: 'legacy-android.db' });
    assert.equal(analysis.source_type, 'SQLITE');
    assert.equal(analysis.counts.accounts_new, 1);
    assert.equal(analysis.counts.ledger_entries_new, 2);
    assert.equal(analysis.totals.imported_receivable_paise, 30000);

    const summary = await migration.commitMigration({
      runId: analysis.run_id,
      resolutions: {},
      backupPassphrase: 'mig-backup-pass',
    });
    assert.equal(summary.accounts_imported, 1);
    assert.equal(summary.entries_imported, 2);

    const importedAccounts = ledger.listAccounts({ type: 'CUSTOMER' });
    assert.equal(importedAccounts.length, 1);
    assert.equal(importedAccounts[0].current_balance_paise, 30000);

    // Re-running analysis on the exact same .db file detects everything as ALREADY_IMPORTED
    const secondAnalysis = migration.analyzeUpload({ buffer: buf, filename: 'legacy-android.db' });
    assert.equal(secondAnalysis.counts.accounts_new, 0);
    assert.equal(secondAnalysis.counts.ledger_entries_new, 0);
  } finally {
    events.destroy();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createInvoice atomically creates a new customer when absent and auto-picks existing customer by phone', () => {
  const dir = makeTempDir('hpk-inline-cust-');
  const { db, ledger, events } = buildKhataApp(dir, { seedIfEmpty: false });

  try {
    // 1. Create GST invoice directly with brand-new customer details
    const first = ledger.createInvoice(
      {
        new_customer: {
          name: 'Meera Nair',
          phone: '+91 98290-77665',
          address: '42 Vaishali Nagar, Jaipur',
          gstin: '08abcde1234f1z5',
        },
        invoice_date: '2026-06-01',
        items: [
          {
            description: 'Augmentin 625 Duo',
            hsn_code: '3004',
            quantity: 2,
            unit: 'Strip',
            rate_paise: 20000,
            discount_bps: 0,
            gst_rate_bps: 1200,
          },
        ],
        paid_paise: 10000,
        payment_mode: 'UPI',
      },
      'desktop-web',
    );

    assert.equal(first.customer_created, true);
    assert.equal(first.account.name, 'Meera Nair');
    assert.equal(first.account.gstin, '08ABCDE1234F1Z5');
    // 400 + 12% GST = 448.00 (44800 paise), paid 100.00 (10000 paise) => due 34800 paise
    assert.equal(first.invoice.grand_total_paise, 44800);
    assert.equal(first.account.current_balance_paise, 34800);

    // Both ACCOUNT INSERT and INVOICE INSERT must be in change_log for Android sync
    const changes = db.raw
      .prepare('SELECT entity_type, entity_id, operation FROM change_log ORDER BY cursor ASC')
      .all() as Array<{ entity_type: string; entity_id: string; operation: string }>;
    assert.equal(
      changes.some((c) => c.entity_type === 'ACCOUNT' && c.entity_id === first.account.id && c.operation === 'INSERT'),
      true,
    );
    assert.equal(
      changes.some((c) => c.entity_type === 'INVOICE' && c.entity_id === first.invoice.id && c.operation === 'INSERT'),
      true,
    );

    // 2. Submitting another bill with new_customer carrying the same normalized 10-digit phone must reuse existing customer
    const second = ledger.createInvoice(
      {
        new_customer: {
          name: 'Meera N.',
          phone: '09829077665',
        },
        invoice_date: '2026-06-02',
        items: [
          {
            description: 'Dolo 650',
            hsn_code: '3004',
            quantity: 1,
            unit: 'Strip',
            rate_paise: 10000,
            discount_bps: 0,
            gst_rate_bps: 1200,
          },
        ],
        paid_paise: 0,
      },
      'desktop-web',
    );

    assert.equal(second.customer_created, false);
    assert.equal(second.account.id, first.account.id);
    assert.equal(ledger.listAccounts({ type: 'CUSTOMER' }).length, 1);
    assert.equal(second.account.current_balance_paise, 34800 + 11200);

    // 3. Invalid invoice items must NOT leave behind an orphan customer record
    assert.throws(
      () =>
        ledger.createInvoice(
          {
            new_customer: { name: 'Orphan Check', phone: '9829088899' },
            items: [],
          },
          'desktop-web',
        ),
      /at least one line item/i,
    );
    assert.equal(ledger.listAccounts({ type: 'CUSTOMER' }).length, 1);

    const integrity = ledger.verifyLedgerBalances();
    assert.equal(integrity.sqlite_ok, true);
    assert.equal(integrity.balances_ok, true);
  } finally {
    events.destroy();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TLS certificate loader recovers from corrupted PEMs and updates LAN IP SANs while preserving Root CA', async () => {
  const { ensureLocalTlsCertificates } = await import('./security');
  const dir = makeTempDir('hpk-certs-');

  try {
    // 1. Simulate the exact zero-byte cert files that triggered ERR_OSSL_PEM_NO_START_LINE
    for (const filename of [
      'happy-pharmacy-root-ca.crt',
      'happy-pharmacy-root-ca.key',
      'server.crt',
      'server.key',
    ]) {
      fs.writeFileSync(path.join(dir, filename), '');
    }

    const recoveredFromEmpty = ensureLocalTlsCertificates(dir, ['192.168.1.42']);
    assert.equal(recoveredFromEmpty.regenerated, true);
    assert.match(recoveredFromEmpty.regenerationReason || '', /empty|0-byte/i);
    assert.match(recoveredFromEmpty.spkiSha256Pin, /^sha256\/[A-Za-z0-9+/]{43}=$/);
    assert.match(recoveredFromEmpty.visualFingerprintHex, /^([0-9A-F]{4} ){15}[0-9A-F]{4}$/);
    assert.equal(recoveredFromEmpty.sanIps.includes('192.168.1.42'), true);
    assert.equal(recoveredFromEmpty.serverCertPem.includes('happy-pharmacy.local'), false);

    // 2. Subsequent load with the same LAN IP must reuse existing valid certs and preserve identical SPKI pin
    const reused = ensureLocalTlsCertificates(dir, ['192.168.1.42']);
    assert.equal(reused.regenerated, false);
    assert.equal(reused.spkiSha256Pin, recoveredFromEmpty.spkiSha256Pin);
    assert.equal(reused.visualFingerprintHex, recoveredFromEmpty.visualFingerprintHex);

    // 3. When the laptop's Wi-Fi DHCP LAN IP changes, leaf server cert must regenerate with new IP SAN while preserving Root CA
    const updatedForNewIp = ensureLocalTlsCertificates(dir, ['192.168.1.99']);
    assert.equal(updatedForNewIp.regenerated, true);
    assert.match(updatedForNewIp.regenerationReason || '', /SAN list does not include current LAN IP/i);
    assert.equal(updatedForNewIp.sanIps.includes('192.168.1.99'), true);
    assert.equal(updatedForNewIp.caCertPem, recoveredFromEmpty.caCertPem);
    assert.notEqual(updatedForNewIp.spkiSha256Pin, recoveredFromEmpty.spkiSha256Pin);

    // 4. Simulate corrupted/truncated PEM content -> must auto-regenerate cleanly
    fs.writeFileSync(path.join(dir, 'server.crt'), '-----BEGIN CERTIFICATE-----\nCORRUPTED\n-----END CERTIFICATE-----\n');
    const recoveredFromCorrupt = ensureLocalTlsCertificates(dir, ['192.168.1.99']);
    assert.equal(recoveredFromCorrupt.regenerated, true);
    assert.match(recoveredFromCorrupt.spkiSha256Pin, /^sha256\/[A-Za-z0-9+/]{43}=$/);
    assert.equal(recoveredFromCorrupt.caCertPem, recoveredFromEmpty.caCertPem);
    assert.notEqual(recoveredFromCorrupt.spkiSha256Pin, updatedForNewIp.spkiSha256Pin);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Android QR pairing payload contract, LAN IP filtering, NO_LAN_IP refusal, live HTTPS SPKI pin reload, and restart persistence', async () => {
  const { detectLanIpv4Addresses } = await import('./config');
  const crypto = await import('node:crypto');
  const http = await import('node:http');
  const https = await import('node:https');
  const tls = await import('node:tls');
  const dir = makeTempDir('hpk-pair-');

  // 1. Verify LAN IP detection excludes virtual/VPN/loopback/APIPA/public adapters and ranks physical Wi-Fi ahead of Ethernet
  const mockIfaces = {
    Loopback: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4' as const, mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
    'vEthernet (WSL)': [{ address: '172.24.16.1', netmask: '255.255.240.0', family: 'IPv4' as const, mac: '00:15:5d:00:00:01', internal: false, cidr: '172.24.16.1/20' }],
    'VirtualBox Host-Only': [{ address: '192.168.56.1', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '0a:00:27:00:00:00', internal: false, cidr: '192.168.56.1/24' }],
    'VMware Network Adapter VMnet8': [{ address: '192.168.122.1', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '00:50:56:c0:00:08', internal: false, cidr: '192.168.122.1/24' }],
    'WireGuard Tunnel': [{ address: '10.66.0.2', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '00:00:00:00:00:01', internal: false, cidr: '10.66.0.2/24' }],
    'Local Area Connection* 11 (Wi-Fi Direct)': [{ address: '192.168.137.1', netmask: '255.255.255.0', family: 'IPv4' as const, mac: 'aa:bb:cc:dd:ee:01', internal: false, cidr: '192.168.137.1/24' }],
    'Link-Local': [{ address: '169.254.44.55', netmask: '255.255.0.0', family: 'IPv4' as const, mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '169.254.44.55/16' }],
    'Public WAN': [{ address: '8.8.8.8', netmask: '255.255.255.0', family: 'IPv4' as const, mac: 'aa:bb:cc:dd:ee:02', internal: false, cidr: '8.8.8.8/24' }],
    Ethernet: [{ address: '10.0.0.15', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '11:22:33:44:55:00', internal: false, cidr: '10.0.0.15/24' }],
    'Wi-Fi': [{ address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '11:22:33:44:55:66', internal: false, cidr: '192.168.1.42/24' }],
  };
  const rankedIps = detectLanIpv4Addresses(mockIfaces, '');
  assert.deepEqual(rankedIps, ['192.168.1.42', '10.0.0.15']);

  // Valid RFC-1918 HOST_LAN_IP override is prioritized first; invalid/public/loopback overrides are ignored
  assert.equal(detectLanIpv4Addresses(mockIfaces, '192.168.1.77')[0], '192.168.1.77');
  assert.deepEqual(detectLanIpv4Addresses(mockIfaces, '127.0.0.1'), ['192.168.1.42', '10.0.0.15']);
  assert.deepEqual(detectLanIpv4Addresses(mockIfaces, '8.8.8.8'), ['192.168.1.42', '10.0.0.15']);
  assert.deepEqual(detectLanIpv4Addresses(mockIfaces, 'happy-pharmacy.local'), ['192.168.1.42', '10.0.0.15']);

  const firstInstance = buildKhataApp(dir, { seedIfEmpty: false });
  const httpServer = http.createServer(firstInstance.app);
  const httpsServer = https.createServer(
    {
      cert: firstInstance.security.tlsMaterial.serverCertPem,
      key: firstInstance.security.tlsMaterial.serverKeyPem,
    },
    firstInstance.app,
  );
  firstInstance.security.setTlsUpdateListener((material) => {
    httpsServer.setSecureContext({ cert: material.serverCertPem, key: material.serverKeyPem });
  });

  const inspectLiveTlsPeer = (port: number) =>
    new Promise<{ spkiPin: string; subjectAltName: string }>((resolve, reject) => {
      const socket = tls.connect(
        {
          host: '127.0.0.1',
          port,
          rejectUnauthorized: false,
        },
        () => {
          try {
            const peerCert = socket.getPeerX509Certificate();
            if (!peerCert) {
              socket.destroy();
              reject(new Error('No peer X509Certificate returned by HTTPS listener'));
              return;
            }
            const spkiDer = peerCert.publicKey.export({ type: 'spki', format: 'der' });
            const spkiPin = `sha256/${crypto.createHash('sha256').update(spkiDer).digest('base64')}`;
            const subjectAltName = peerCert.subjectAltName || '';
            socket.end();
            resolve({ spkiPin, subjectAltName });
          } catch (err) {
            socket.destroy();
            reject(err);
          }
        },
      );
      socket.on('error', reject);
    });

  try {
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));
    const httpAddress = httpServer.address();
    const httpsAddress = httpsServer.address();
    assert.ok(httpAddress && typeof httpAddress === 'object');
    assert.ok(httpsAddress && typeof httpsAddress === 'object');
    const baseUrl = `http://127.0.0.1:${httpAddress.port}`;

    // 2. When no valid private LAN IPv4 exists, createPairingSession must refuse with NO_LAN_IP (never emit .local)
    await assert.rejects(
      () => firstInstance.security.createPairingSession([]),
      (err: unknown) => {
        const httpErr = err as { code?: string; status?: number };
        return httpErr?.code === 'NO_LAN_IP' && httpErr?.status === 422;
      },
    );

    // 3. Verify createPairingSession emits exact Android PairingQrPayload using ONLY private LAN IPv4 HTTPS URLs
    const session = await firstInstance.security.createPairingSession(['192.168.1.42', '10.0.0.15']);
    assert.equal(session.qr_payload.v, 1);
    assert.equal(session.qr_payload.desktopId, firstInstance.security.desktopId);
    assert.equal(session.qr_payload.serviceName, 'HappyPharmacyDesktop');
    assert.deepEqual(session.qr_payload.urls, [
      `https://192.168.1.42:${firstInstance.config.httpsPort}`,
      `https://10.0.0.15:${firstInstance.config.httpsPort}`,
    ]);
    assert.match(session.qr_payload.code, /^\d{6}$/);
    assert.equal(session.qr_payload.pin, firstInstance.security.tlsMaterial.spkiSha256Pin);
    assert.equal(typeof session.qr_payload.exp, 'number');
    assert.ok(session.qr_payload.exp > Date.now());
    assert.equal(
      session.qr_payload.urls.some(
        (u) => u.includes('.local') || u.includes('127.0.0.1') || u.includes('localhost') || u.startsWith('http://'),
      ),
      false,
    );

    // 4. Verify live HTTPS listener serves a leaf certificate whose SPKI pin and SANs match the QR payload
    const liveTls1 = await inspectLiveTlsPeer(httpsAddress.port);
    assert.equal(liveTls1.spkiPin, session.qr_payload.pin);
    assert.equal(liveTls1.subjectAltName.includes('IP Address:192.168.1.42'), true);
    assert.equal(liveTls1.subjectAltName.includes('IP Address:10.0.0.15'), true);
    assert.equal(liveTls1.subjectAltName.includes('happy-pharmacy.local'), false);

    // 5. Verify GET /api/v1/health returns exact Android HealthResponseDto fields and matching certPinSha256
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.service, 'HappyPharmacyDesktop');
    assert.equal(health.apiVersion, 1);
    assert.equal(health.desktopId, firstInstance.security.desktopId);
    assert.equal(health.certPinSha256, session.qr_payload.pin);
    assert.equal(typeof health.serverTimeMs, 'number');

    // 6. Simulate laptop DHCP LAN IP change -> cert refreshes SANs and live HTTPS listener hot-reloads to serve matching pin
    const sessionAfterIpChange = await firstInstance.security.createPairingSession(['192.168.1.99']);
    assert.deepEqual(sessionAfterIpChange.qr_payload.urls, [
      `https://192.168.1.99:${firstInstance.config.httpsPort}`,
    ]);
    const liveTls2 = await inspectLiveTlsPeer(httpsAddress.port);
    assert.equal(liveTls2.spkiPin, sessionAfterIpChange.qr_payload.pin);
    assert.equal(liveTls2.subjectAltName.includes('IP Address:192.168.1.99'), true);

    // 7. Verify Android POST /api/v1/pair/claim handshake using the latest pairing code
    const claimRes = await fetch(`${baseUrl}/api/v1/pair/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'android-claim-1',
      },
      body: JSON.stringify({
        pairingCode: sessionAfterIpChange.qr_payload.code,
        androidDeviceId: 'android-device-uuid-1',
        deviceName: 'Samsung Galaxy A54',
        appVersion: '1.0',
      }),
    });
    assert.equal(claimRes.status, 201);
    const claimBody = (await claimRes.json()) as Record<string, unknown>;
    assert.equal(typeof claimBody.deviceToken, 'string');
    assert.equal(claimBody.desktopId, firstInstance.security.desktopId);
    assert.equal(claimBody.certPinSha256, sessionAfterIpChange.qr_payload.pin);
    assert.equal(typeof claimBody.tokenIssuedAtMs, 'number');
    assert.equal(typeof claimBody.currentCursor, 'number');

    // Reusing the same pairing code with a new idempotency key must fail with 409 PAIRING_CODE_USED
    const reuseRes = await fetch(`${baseUrl}/api/v1/pair/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'android-claim-2',
      },
      body: JSON.stringify({
        pairingCode: sessionAfterIpChange.qr_payload.code,
        androidDeviceId: 'android-device-uuid-2',
        deviceName: 'Other Phone',
        appVersion: '1.0',
      }),
    });
    assert.equal(reuseRes.status, 409);
    const reuseBody = (await reuseRes.json()) as { error: { code: string } };
    assert.equal(reuseBody.error.code, 'PAIRING_CODE_USED');

    // Verify Android token rotation endpoint works with the claimed device token
    const rotateRes = await fetch(`${baseUrl}/api/v1/pair/rotate-token`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${claimBody.deviceToken as string}`,
        'Idempotency-Key': 'rotate-1',
      },
    });
    assert.equal(rotateRes.status, 200);
    const rotateBody = (await rotateRes.json()) as { deviceToken: string; tokenIssuedAtMs: number };
    assert.ok(rotateBody.deviceToken && rotateBody.deviceToken !== claimBody.deviceToken);

    // 8. Create customer before simulated restart to verify SQLite persistence
    firstInstance.ledger.createAccount(
      { account_type: 'CUSTOMER', name: 'Persistent Customer', phone: '9829000111' },
      'desktop-web',
    );
    const savedDesktopId = firstInstance.security.desktopId;
    const savedPin = firstInstance.security.tlsMaterial.spkiSha256Pin;

    httpServer.close();
    httpsServer.close();
    firstInstance.events.destroy();
    firstInstance.db.close();

    // Restart app against same data dir: DB records, desktopId, and TLS SPKI pin must survive intact
    const restarted = buildKhataApp(dir, { seedIfEmpty: false });
    try {
      assert.equal(restarted.security.desktopId, savedDesktopId);
      assert.equal(restarted.security.tlsMaterial.spkiSha256Pin, savedPin);
      assert.equal(restarted.security.tlsMaterial.regenerated, false);
      const customers = restarted.ledger.listAccounts({ type: 'CUSTOMER' });
      assert.equal(customers.length, 1);
      assert.equal(customers[0].name, 'Persistent Customer');
    } finally {
      restarted.events.destroy();
      restarted.db.close();
    }
  } finally {
    try {
      httpServer.close();
    } catch {
      // already closed
    }
    try {
      httpsServer.close();
    } catch {
      // already closed
    }
    try {
      firstInstance.events.destroy();
      firstInstance.db.close();
    } catch {
      // already closed
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});



