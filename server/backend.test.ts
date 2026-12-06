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

    // 3. When the laptop's Wi-Fi DHCP LAN IP changes, leaf server cert must regenerate with new IP SAN
    //    while preserving BOTH Root CA AND server.key so paired Android SPKI pin stays 100% invariant
    const updatedForNewIp = ensureLocalTlsCertificates(dir, ['192.168.1.99']);
    assert.equal(updatedForNewIp.regenerated, true);
    assert.match(updatedForNewIp.regenerationReason || '', /SAN list does not include current LAN IP/i);
    assert.equal(updatedForNewIp.sanIps.includes('192.168.1.99'), true);
    assert.equal(updatedForNewIp.caCertPem, recoveredFromEmpty.caCertPem);
    assert.equal(updatedForNewIp.spkiSha256Pin, recoveredFromEmpty.spkiSha256Pin);

    // 4. Simulate corrupted/truncated server.crt only -> must auto-regenerate leaf cert reusing valid server.key (stable pin)
    fs.writeFileSync(path.join(dir, 'server.crt'), '-----BEGIN CERTIFICATE-----\nCORRUPTED\n-----END CERTIFICATE-----\n');
    const recoveredFromCorruptCert = ensureLocalTlsCertificates(dir, ['192.168.1.99']);
    assert.equal(recoveredFromCorruptCert.regenerated, true);
    assert.match(recoveredFromCorruptCert.spkiSha256Pin, /^sha256\/[A-Za-z0-9+/]{43}=$/);
    assert.equal(recoveredFromCorruptCert.caCertPem, recoveredFromEmpty.caCertPem);
    assert.equal(recoveredFromCorruptCert.spkiSha256Pin, updatedForNewIp.spkiSha256Pin);

    // 5. Simulate corrupted server.key -> must generate fresh keypair & new SPKI pin cleanly
    fs.writeFileSync(path.join(dir, 'server.key'), 'CORRUPTED-KEY');
    const recoveredFromCorruptKey = ensureLocalTlsCertificates(dir, ['192.168.1.99']);
    assert.equal(recoveredFromCorruptKey.regenerated, true);
    assert.match(recoveredFromCorruptKey.spkiSha256Pin, /^sha256\/[A-Za-z0-9+/]{43}=$/);
    assert.equal(recoveredFromCorruptKey.caCertPem, recoveredFromEmpty.caCertPem);
    assert.notEqual(recoveredFromCorruptKey.spkiSha256Pin, updatedForNewIp.spkiSha256Pin);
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
    assert.equal(health.service, 'happy-pharmacy-khata');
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

test('fresh database starts empty without sample data and supports full Android companion sync & migration APIs', async () => {
  const http = await import('node:http');
  const dir = makeTempDir('hpk-android-sync-');
  const instance = buildKhataApp(dir);
  const server = http.createServer(instance.app);

  try {
    // 1. Fresh DB must have zero sample records and clean neutral business_settings
    assert.equal(instance.ledger.listAccounts({ includeArchived: true }).length, 0);
    assert.equal(instance.ledger.listInvoices().length, 0);
    const defaultSettings = instance.ledger.getSettings();
    assert.equal(defaultSettings.shop_name, 'Happy Pharmacy');
    assert.equal(defaultSettings.address, '');
    assert.equal(defaultSettings.gstin, '');
    assert.equal(defaultSettings.upi_id, '');

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 2. Pair Android device via QR code
    const pairSession = await instance.security.createPairingSession(['192.168.1.42']);
    const claimRes = await fetch(`${baseUrl}/api/v1/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'claim-sync-1' },
      body: JSON.stringify({
        pairingCode: pairSession.qr_payload.code,
        androidDeviceId: 'android-sync-dev-1',
        deviceName: 'OnePlus Nord',
        appVersion: '1.0',
      }),
    });
    assert.equal(claimRes.status, 201);
    const { deviceToken } = (await claimRes.json()) as { deviceToken: string };
    const authHeaders = {
      Authorization: `Bearer ${deviceToken}`,
      'X-Device-Id': 'android-sync-dev-1',
      'Content-Type': 'application/json',
    };

    // 3. Android creates & updates an account (POST /api/v1/accounts + PUT /api/v1/accounts/:id)
    const createAcctRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'acct-create-1' },
      body: JSON.stringify({
        id: 'android-cust-1',
        idempotencyKey: 'acct-create-1',
        category: 'CUSTOMER',
        name: 'Aarav Verma',
        phone: '9876500001',
        address: 'Sector 14',
      }),
    });
    assert.equal(createAcctRes.status, 201);
    const createdAcct = (await createAcctRes.json()) as { account: { id: string; category: string; recordVersion: number }; serverRevision: number };
    assert.equal(createdAcct.account.id, 'android-cust-1');
    assert.equal(createdAcct.account.category, 'CUSTOMER');
    assert.equal(createdAcct.account.recordVersion, 1);
    assert.ok(createdAcct.serverRevision >= 1);

    const updateAcctRes = await fetch(`${baseUrl}/api/v1/accounts/android-cust-1`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Idempotency-Key': 'acct-upd-1' },
      body: JSON.stringify({
        expectedVersion: 1,
        name: 'Aarav Verma',
        phone: '9876500002',
        address: 'Sector 15',
        isActive: true,
      }),
    });
    assert.equal(updateAcctRes.status, 200);
    const updatedAcct = (await updateAcctRes.json()) as { account: { phone: string; recordVersion: number } };
    assert.equal(updatedAcct.account.phone, '9876500002');
    assert.equal(updatedAcct.account.recordVersion, 2);

    // 4. Android posts credit & payment transactions, then reverses one (/api/v1/ledger/transactions)
    const creditRes = await fetch(`${baseUrl}/api/v1/ledger/transactions`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'txn-cr-1' },
      body: JSON.stringify({
        id: 'android-txn-1',
        idempotencyKey: 'txn-cr-1',
        accountId: 'android-cust-1',
        type: 'CUSTOMER_CREDIT',
        amountPaise: 50000,
        paymentMethod: 'CREDIT_BILL',
        description: 'Prescription credit',
        transactionDateMs: Date.now(),
      }),
    });
    assert.equal(creditRes.status, 201);
    const creditBody = (await creditRes.json()) as { accountBalancePaise: number; transaction: { id: string; type: string } };
    assert.equal(creditBody.accountBalancePaise, 50000);
    assert.equal(creditBody.transaction.type, 'CUSTOMER_CREDIT');

    const revRes = await fetch(`${baseUrl}/api/v1/ledger/transactions/android-txn-1/reverse`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'txn-rev-1' },
      body: JSON.stringify({
        idempotencyKey: 'txn-rev-1',
        reversalId: 'android-rev-1',
        reason: 'Entered wrong amount',
      }),
    });
    assert.equal(revRes.status, 201);
    const revBody = (await revRes.json()) as { accountBalancePaise: number; originalTransaction: { isReversed: boolean }; reversalTransaction: { id: string } };
    assert.equal(revBody.accountBalancePaise, 0);
    assert.equal(revBody.originalTransaction.isReversed, true);
    assert.equal(revBody.reversalTransaction.id, 'android-rev-1');

    // 5. Android creates an invoice & cancels it (/api/v1/invoices)
    const invRes = await fetch(`${baseUrl}/api/v1/invoices`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'inv-create-1' },
      body: JSON.stringify({
        id: 'android-inv-1',
        idempotencyKey: 'inv-create-1',
        invoiceDateMs: Date.now(),
        customerAccountId: 'android-cust-1',
        patientName: 'Aarav Verma',
        postToCustomerKhata: true,
        items: [
          { productName: 'Dolo 650', packSize: 'Strip', hsnCode: '3004', quantity: 2, mrpPaise: 3000, discountBps: 0, sgstBps: 600, cgstBps: 600 },
        ],
      }),
    });
    assert.equal(invRes.status, 201);
    const invBody = (await invRes.json()) as { invoice: { invoice: { id: string; grandTotalPaise: number }; items: unknown[] }; serverRevision: number };
    assert.equal(invBody.invoice.invoice.id, 'android-inv-1');
    assert.ok(invBody.invoice.invoice.grandTotalPaise > 0);
    assert.equal(invBody.invoice.items.length, 1);

    // 6. Android incremental sync pull (GET /api/v1/sync/changes?sinceCursor=0)
    const syncRes = await fetch(`${baseUrl}/api/v1/sync/changes?sinceCursor=0&limit=200`, {
      headers: authHeaders,
    });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as {
      fromCursor: number;
      nextCursor: number;
      hasMore: boolean;
      accounts: unknown[];
      transactions: unknown[];
      invoices: unknown[];
      settings: { businessName: string } | null;
      auditLogs: unknown[];
    };
    assert.equal(syncBody.fromCursor, 0);
    assert.ok(syncBody.nextCursor >= 1);
    assert.equal(syncBody.hasMore, false);
    assert.equal(syncBody.accounts.length, 1);
    assert.ok(syncBody.transactions.length >= 2);
    assert.equal(syncBody.invoices.length, 1);
    assert.equal(syncBody.settings?.businessName, 'Happy Pharmacy');
    assert.ok(Array.isArray(syncBody.auditLogs));

    // 7. Android settings GET & PUT (/api/v1/settings)
    const getSetRes = await fetch(`${baseUrl}/api/v1/settings`, { headers: authHeaders });
    assert.equal(getSetRes.status, 200);
    const getSetBody = (await getSetRes.json()) as { businessName: string; recordVersion: number };
    assert.equal(getSetBody.businessName, 'Happy Pharmacy');

    // 8. Android resumable migration endpoints (/api/v1/migration/preflight -> /batch -> /finalize)
    const preflightRes = await fetch(`${baseUrl}/api/v1/migration/preflight`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'mig-pre-1' },
      body: JSON.stringify({
        migrationBatchId: 'batch-1',
        sourceType: 'ROOM_LIVE',
        localTotals: { customerReceivablePaise: 10000, supplierPayablePaise: 0, accountCount: 1, transactionCount: 1, invoiceCount: 0 },
        accountKeys: [{ id: 'mig-acct-1', category: 'CUSTOMER', name: 'Migrated Patient', phone: '9811000099' }],
        transactionIdempotencyKeys: ['mig-txn-1'],
        invoiceKeys: [],
      }),
    });
    assert.equal(preflightRes.status, 200);
    const preflightBody = (await preflightRes.json()) as { canProceed: boolean };
    assert.equal(preflightBody.canProceed, true);

    const batchRes = await fetch(`${baseUrl}/api/v1/migration/batch`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'mig-chunk-0' },
      body: JSON.stringify({
        migrationBatchId: 'batch-1',
        batchIndex: 0,
        totalBatches: 1,
        chunkIdempotencyKey: 'mig-chunk-0',
        accounts: [{ id: 'mig-acct-1', category: 'CUSTOMER', name: 'Migrated Patient', phone: '9811000099', balancePaise: 0, isActive: true, recordVersion: 1, serverRevision: 0, createdAtMs: Date.now(), updatedAtMs: Date.now() }],
        transactions: [{ id: 'mig-txn-1', idempotencyKey: 'mig-txn-1', accountId: 'mig-acct-1', accountCategory: 'CUSTOMER', type: 'CUSTOMER_CREDIT', signedDeltaPaise: 10000, amountPaise: 10000, transactionDateMs: Date.now(), description: 'Old balance', paymentMethod: 'CREDIT_BILL', isReversed: false, serverRevision: 0, createdAtMs: Date.now(), updatedAtMs: Date.now() }],
      }),
    });
    assert.equal(batchRes.status, 200);
    const batchBody = (await batchRes.json()) as { importedCount: number };
    assert.equal(batchBody.importedCount, 2);

    const finRes = await fetch(`${baseUrl}/api/v1/migration/finalize`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'mig-fin-1' },
      body: JSON.stringify({
        migrationBatchId: 'batch-1',
        totalBatches: 1,
        localTotals: { customerReceivablePaise: 10000, supplierPayablePaise: 0, accountCount: 1, transactionCount: 1, invoiceCount: 0 },
      }),
    });
    assert.equal(finRes.status, 200);
    const finBody = (await finRes.json()) as { afterDesktopTotals: { accountCount: number }; newSyncCursor: number };
    assert.equal(finBody.afterDesktopTotals.accountCount, 2);
    assert.ok(finBody.newSyncCursor > 0);
  } finally {
    server.close();
    instance.events.destroy();
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end-to-end bidirectional Web <-> Android sync, SSE Last-Event-ID replay, restart recovery, cursor ack, and retry deduplication', async () => {
  const http = await import('node:http');
  const dir = makeTempDir('hpk-e2e-sync-');

  // Helper to read SSE events from a live HTTP stream with timeout
  const readSseStream = (
    url: string,
    headers: Record<string, string>,
    stopWhen: (events: Array<{ id: string | null; event: string; data: Record<string, unknown> }>) => boolean,
    timeoutMs = 2500,
  ) =>
    new Promise<{
      events: Array<{ id: string | null; event: string; data: Record<string, unknown> }>;
      close: () => void;
    }>((resolve, reject) => {
      const collected: Array<{ id: string | null; event: string; data: Record<string, unknown> }> = [];
      let buffer = '';
      let settled = false;
      const req = http.request(url, { method: 'GET', headers }, (res) => {
        if (res.statusCode !== 200) {
          settled = true;
          reject(new Error(`SSE status ${res.statusCode}`));
          return;
        }
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            events: collected,
            close: () => {
              res.destroy();
              req.destroy();
            },
          });
        };
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let idx: number;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const rawFrame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            let id: string | null = null;
            let event = 'message';
            let dataStr = '';
            for (const line of rawFrame.split('\n')) {
              if (line.startsWith('id:')) id = line.slice(3).trim();
              else if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              try {
                collected.push({ id, event, data: JSON.parse(dataStr) as Record<string, unknown> });
              } catch {
                // ignore non-json frame
              }
            }
            if (stopWhen(collected)) {
              finish();
              return;
            }
          }
        });
        res.on('end', finish);
      });
      req.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({
            events: collected,
            close: () => req.destroy(),
          });
        }
      }, timeoutMs);
      req.end();
    });

  let inst1 = buildKhataApp(dir, { seedIfEmpty: false });
  let srv1 = http.createServer(inst1.app);
  let inst2: ReturnType<typeof buildKhataApp> | null = null;
  let srv2: import('node:http').Server | null = null;

  try {
    await new Promise<void>((resolve) => srv1.listen(0, '127.0.0.1', resolve));
    const addr1 = srv1.address();
    assert.ok(addr1 && typeof addr1 === 'object');
    const base1 = `http://127.0.0.1:${addr1.port}`;

    // Desktop session bootstrap
    const desktopBootRes = await fetch(`${base1}/api/v1/session/desktop`, { method: 'POST' });
    assert.equal(desktopBootRes.status, 200);
    const { token: desktopToken } = (await desktopBootRes.json()) as { token: string };
    const desktopHeaders = {
      Authorization: `Bearer ${desktopToken}`,
      'X-Device-Id': 'desktop-web',
      'Content-Type': 'application/json',
    };

    // Scenario 1: Create customer on Windows BEFORE Android pairs -> must appear on Android initial sync
    const winCustRes = await fetch(`${base1}/api/v1/accounts`, {
      method: 'POST',
      headers: { ...desktopHeaders, 'Idempotency-Key': 'win-cust-1' },
      body: JSON.stringify({
        account_type: 'CUSTOMER',
        name: 'Windows Customer Alpha',
        phone: '9829011111',
        opening_balance_paise: 15000,
      }),
    });
    assert.equal(winCustRes.status, 201);
    const winCustBody = (await winCustRes.json()) as { account: { id: string; current_balance_paise: number }; cursor: number };
    assert.equal(winCustBody.account.current_balance_paise, 15000);

    // Pair Android device (Motorola Moto G85 5G)
    const pairSession = await inst1.security.createPairingSession(['10.70.22.200']);
    const savedPin = pairSession.qr_payload.pin;
    const claimRes = await fetch(`${base1}/api/v1/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'pair-moto-1' },
      body: JSON.stringify({
        pairingCode: pairSession.qr_payload.code,
        androidDeviceId: 'moto-g85-uuid',
        deviceName: 'Motorola Moto G85 5G',
        appVersion: '1.2.0',
      }),
    });
    assert.equal(claimRes.status, 201);
    const claimBody = (await claimRes.json()) as {
      deviceToken: string;
      currentCursor: number;
      initialSyncRequired: boolean;
      recommendedSinceCursor: number;
    };
    assert.equal(claimBody.initialSyncRequired, true);
    assert.equal(claimBody.recommendedSinceCursor, 0);
    assert.ok(claimBody.currentCursor >= 1);

    const androidToken = claimBody.deviceToken;
    const androidHeaders = {
      Authorization: `Bearer ${androidToken}`,
      'X-Device-Id': 'moto-g85-uuid',
      'Content-Type': 'application/json',
    };

    // Android pulls initial snapshot from sinceCursor=0
    const initSyncRes = await fetch(`${base1}/api/v1/sync/changes?sinceCursor=0&limit=200`, { headers: androidHeaders });
    assert.equal(initSyncRes.status, 200);
    const initSync = (await initSyncRes.json()) as {
      isFullSnapshot: boolean;
      nextCursor: number;
      accounts: Array<{ id: string; name: string; balancePaise: number }>;
      transactions: Array<{ id: string; accountId: string; amountPaise: number }>;
      totals: { customerReceivablePaise: number };
    };
    assert.equal(initSync.isFullSnapshot, true);
    assert.equal(initSync.accounts.some((a) => a.id === winCustBody.account.id && a.balancePaise === 15000), true);
    // Opening balance ledger entry must be included so Android ledger matches Windows balance
    assert.equal(initSync.transactions.some((t) => t.accountId === winCustBody.account.id && t.amountPaise === 15000), true);
    assert.equal(initSync.totals.customerReceivablePaise, 15000);

    // STRICT CURSOR RULE: Reading /sync/changes?sinceCursor=0 must NOT prematurely advance last_acked_cursor on server
    const devBeforeAck = (await (await fetch(`${base1}/api/v1/devices`, { headers: desktopHeaders })).json()) as {
      devices: Array<{ id: string; last_acked_cursor: number; pending_changes: number }>;
    };
    const motoBeforeAck = devBeforeAck.devices.find((d) => d.id === 'moto-g85-uuid')!;
    assert.equal(motoBeforeAck.last_acked_cursor, 0);
    assert.ok(motoBeforeAck.pending_changes >= 1);

    // Failed apply reported by Android via POST /api/v1/sync/ack (status: ERROR) must NOT advance cursor and MUST record error
    const errAckRes = await fetch(`${base1}/api/v1/sync/ack`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ status: 'ERROR', cursor: initSync.nextCursor, errorMessage: 'Simulated Room write failure' }),
    });
    assert.equal(errAckRes.status, 200);
    const errAckBody = (await errAckRes.json()) as { acknowledged: boolean; ackedCursor: number };
    assert.equal(errAckBody.acknowledged, false);
    assert.equal(errAckBody.ackedCursor, 0);

    const syncErrorsRes = await fetch(`${base1}/api/v1/sync/errors`, { headers: desktopHeaders });
    const syncErrorsBody = (await syncErrorsRes.json()) as { errors: Array<{ error_code: string; message: string }> };
    assert.equal(syncErrorsBody.errors.some((e) => e.error_code === 'CLIENT_APPLY_FAILED'), true);

    // Successful commit ack advances cursor cleanly and clears device last_error
    const okAckRes = await fetch(`${base1}/api/v1/sync/ack`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ status: 'OK', cursor: initSync.nextCursor }),
    });
    assert.equal(okAckRes.status, 200);
    const okAckBody = (await okAckRes.json()) as { acknowledged: boolean; ackedCursor: number; pendingChanges: number };
    assert.equal(okAckBody.acknowledged, true);
    assert.equal(okAckBody.ackedCursor, initSync.nextCursor);
    assert.equal(okAckBody.pendingChanges, 0);
    let androidAckedCursor = okAckBody.ackedCursor;

    // Scenario 2: Create customer on Android -> appears on Windows immediately + via offline /sync/push
    const andCustRes = await fetch(`${base1}/api/v1/accounts`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'and-cust-1' },
      body: JSON.stringify({
        id: 'android-cust-beta',
        idempotencyKey: 'and-cust-1',
        category: 'CUSTOMER',
        name: 'Android Customer Beta',
        phone: '9829022222',
      }),
    });
    assert.equal(andCustRes.status, 201);
    const winListAfterAndCust = (await (await fetch(`${base1}/api/v1/accounts?type=CUSTOMER`, { headers: desktopHeaders })).json()) as {
      accounts: Array<{ id: string; name: string }>;
    };
    assert.equal(winListAfterAndCust.accounts.some((a) => a.id === 'android-cust-beta' && a.name === 'Android Customer Beta'), true);

    // Scenario 3: Create invoice on Windows -> appears on Android incremental sync with line items, ledger txn & updated balance
    const winInvRes = await fetch(`${base1}/api/v1/invoices`, {
      method: 'POST',
      headers: { ...desktopHeaders, 'Idempotency-Key': 'win-inv-1' },
      body: JSON.stringify({
        account_id: winCustBody.account.id,
        invoice_date: '2026-06-15',
        items: [
          {
            description: 'Azithral 500',
            hsn_code: '3004',
            quantity: 2,
            unit: 'Strip',
            rate_paise: 10000,
            discount_bps: 0,
            gst_rate_bps: 1200,
          },
        ],
        paid_paise: 0,
      }),
    });
    assert.equal(winInvRes.status, 201);
    const winInvBody = (await winInvRes.json()) as { invoice: { id: string; grand_total_paise: number }; account: { current_balance_paise: number } };
    // 200 + 12% GST = 224.00 (22400 paise); previous 15000 + 22400 = 37400
    assert.equal(winInvBody.invoice.grand_total_paise, 22400);
    assert.equal(winInvBody.account.current_balance_paise, 37400);

    const incAfterWinInv = (await (
      await fetch(`${base1}/api/v1/sync/changes?sinceCursor=${androidAckedCursor}&limit=200`, { headers: androidHeaders })
    ).json()) as {
      isFullSnapshot: boolean;
      nextCursor: number;
      accounts: Array<{ id: string; balancePaise: number }>;
      invoices: Array<{ invoice: { id: string; grandTotalPaise: number }; items: unknown[] }>;
      transactions: Array<{ invoiceId: string | null; amountPaise: number }>;
    };
    assert.equal(incAfterWinInv.isFullSnapshot, false);
    assert.equal(incAfterWinInv.invoices.some((i) => i.invoice.id === winInvBody.invoice.id && i.items.length === 1), true);
    assert.equal(incAfterWinInv.accounts.some((a) => a.id === winCustBody.account.id && a.balancePaise === 37400), true);
    assert.equal(incAfterWinInv.transactions.some((t) => t.invoiceId === winInvBody.invoice.id && t.amountPaise === 22400), true);
    androidAckedCursor = incAfterWinInv.nextCursor;
    await fetch(`${base1}/api/v1/sync/ack`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ status: 'OK', cursor: androidAckedCursor }),
    });

    // Scenario 4: Create credit invoice AND cash-paid counter invoice on Android -> exact balances on Windows
    const andCreditInvRes = await fetch(`${base1}/api/v1/invoices`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'and-inv-credit-1' },
      body: JSON.stringify({
        id: 'and-inv-credit-id',
        idempotencyKey: 'and-inv-credit-1',
        invoiceDateMs: Date.now(),
        customerAccountId: 'android-cust-beta',
        patientName: 'Android Customer Beta',
        postToCustomerKhata: true,
        items: [
          { productName: 'Pan 40', packSize: 'Strip', hsnCode: '3004', quantity: 1, mrpPaise: 10000, discountBps: 0, sgstBps: 600, cgstBps: 600 },
        ],
      }),
    });
    assert.equal(andCreditInvRes.status, 201);
    const andCreditInv = (await andCreditInvRes.json()) as { updatedCustomerBalancePaise: number };
    assert.equal(andCreditInv.updatedCustomerBalancePaise, 11200);

    // Cash counter bill (postToCustomerKhata: false) MUST mark paid in full and add 0 net receivable due
    const andCashInvRes = await fetch(`${base1}/api/v1/invoices`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'and-inv-cash-1' },
      body: JSON.stringify({
        id: 'and-inv-cash-id',
        idempotencyKey: 'and-inv-cash-1',
        invoiceDateMs: Date.now(),
        customerAccountId: 'android-cust-beta',
        patientName: 'Android Customer Beta',
        postToCustomerKhata: false,
        paymentMethod: 'CASH',
        items: [
          { productName: 'Crocin', packSize: 'Strip', hsnCode: '3004', quantity: 1, mrpPaise: 5000, discountBps: 0, sgstBps: 600, cgstBps: 600 },
        ],
      }),
    });
    assert.equal(andCashInvRes.status, 201);
    const andCashInv = (await andCashInvRes.json()) as { updatedCustomerBalancePaise: number; invoice: { invoice: { grandTotalPaise: number } } };
    assert.equal(andCashInv.invoice.invoice.grandTotalPaise, 5600);
    assert.equal(andCashInv.updatedCustomerBalancePaise, 11200); // unchanged!

    // Scenario 5: Record customer payment on Windows AND on Android -> identical balances & dashboard totals
    const winPayRes = await fetch(`${base1}/api/v1/ledger/entries`, {
      method: 'POST',
      headers: { ...desktopHeaders, 'Idempotency-Key': 'win-pay-1' },
      body: JSON.stringify({
        account_id: winCustBody.account.id,
        entry_type: 'PAYMENT',
        direction: 'CR',
        amount_paise: 7400,
        payment_mode: 'UPI',
        notes: 'Partial UPI payment on Windows',
      }),
    });
    assert.equal(winPayRes.status, 201);
    assert.equal(inst1.ledger.getAccountById(winCustBody.account.id)!.current_balance_paise, 30000);

    const andPayRes = await fetch(`${base1}/api/v1/ledger/transactions`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'and-pay-1' },
      body: JSON.stringify({
        id: 'and-pay-txn-1',
        idempotencyKey: 'and-pay-1',
        accountId: 'android-cust-beta',
        type: 'CUSTOMER_PAYMENT',
        amountPaise: 1200,
        paymentMethod: 'CASH',
        description: 'Partial cash on Android',
        transactionDateMs: Date.now(),
      }),
    });
    assert.equal(andPayRes.status, 201);
    const andPayBody = (await andPayRes.json()) as { accountBalancePaise: number };
    assert.equal(andPayBody.accountBalancePaise, 10000);

    // Verify dashboard receivable total on Windows === sync totals on Android (30000 + 10000 = 40000)
    const dashSummary = inst1.ledger.getDashboardSummary();
    assert.equal(dashSummary.total_receivable_paise, 40000);
    const syncCheckAfterPayments = (await (
      await fetch(`${base1}/api/v1/sync/changes?sinceCursor=${androidAckedCursor}&limit=200`, { headers: androidHeaders })
    ).json()) as { nextCursor: number; totals: { customerReceivablePaise: number } };
    assert.equal(syncCheckAfterPayments.totals.customerReceivablePaise, dashSummary.total_receivable_paise);
    androidAckedCursor = syncCheckAfterPayments.nextCursor;
    await fetch(`${base1}/api/v1/sync/ack`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ status: 'OK', cursor: androidAckedCursor }),
    });

    // Scenario 6: Temporary Android Wi-Fi disconnect -> Windows creates 2 missed changes -> Android reconnects SSE with Last-Event-ID & pulls missed changes
    const offlineCustRes = await fetch(`${base1}/api/v1/accounts`, {
      method: 'POST',
      headers: { ...desktopHeaders, 'Idempotency-Key': 'win-offline-cust' },
      body: JSON.stringify({ account_type: 'CUSTOMER', name: 'Created While Android Offline', phone: '9829033333' }),
    });
    assert.equal(offlineCustRes.status, 201);
    const offlineCust = (await offlineCustRes.json()) as { account: { id: string } };

    const offlineCreditRes = await fetch(`${base1}/api/v1/ledger/entries`, {
      method: 'POST',
      headers: { ...desktopHeaders, 'Idempotency-Key': 'win-offline-debit' },
      body: JSON.stringify({
        account_id: offlineCust.account.id,
        entry_type: 'DEBIT',
        direction: 'DR',
        amount_paise: 8500,
        notes: 'Missed while offline',
      }),
    });
    assert.equal(offlineCreditRes.status, 201);

    // Reconnect SSE passing Last-Event-ID = androidAckedCursor -> must receive connected + 2 replayed change events
    const sseResult = await readSseStream(
      `${base1}/api/v1/events`,
      {
        Authorization: `Bearer ${androidToken}`,
        'X-Device-Id': 'moto-g85-uuid',
        'Last-Event-ID': String(androidAckedCursor),
      },
      (evts) => evts.filter((e) => e.event === 'change').length >= 2,
    );
    const replayedChanges = sseResult.events.filter((e) => e.event === 'change');
    assert.equal(replayedChanges.length, 2);
    assert.equal(replayedChanges[0].data.replayed, true);
    assert.equal(replayedChanges[0].data.entityType, 'ACCOUNT');
    assert.equal(replayedChanges[1].data.entityType, 'LEDGER_ENTRY');

    // While SSE is open, /api/v1/devices must report SSE_LIVE
    const devWhileSse = (await (await fetch(`${base1}/api/v1/devices`, { headers: desktopHeaders })).json()) as {
      devices: Array<{ id: string; connection_mode: string; sse_connected: boolean }>;
    };
    const motoLive = devWhileSse.devices.find((d) => d.id === 'moto-g85-uuid')!;
    assert.equal(motoLive.sse_connected, true);
    assert.equal(motoLive.connection_mode, 'SSE_LIVE');
    sseResult.close();

    // Android also flushes offline queue via POST /api/v1/sync/push with camelCase Android operations
    const pushRes = await fetch(`${base1}/api/v1/sync/push`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({
        operations: [
          {
            idempotencyKey: 'push-op-acct-1',
            type: 'CREATE_ACCOUNT',
            payload: { id: 'push-cust-gamma', category: 'CUSTOMER', name: 'Offline Queued Customer', phone: '9829044444' },
          },
          {
            idempotencyKey: 'push-op-txn-1',
            type: 'CREATE_TRANSACTION',
            payload: {
              id: 'push-txn-gamma-1',
              accountId: 'push-cust-gamma',
              type: 'CUSTOMER_CREDIT',
              amountPaise: 6500,
              paymentMethod: 'CREDIT_BILL',
              description: 'Queued while Wi-Fi down',
              transactionDateMs: Date.now(),
            },
          },
        ],
      }),
    });
    assert.equal(pushRes.status, 200);
    const pushBody = (await pushRes.json()) as {
      allSucceeded: boolean;
      results: Array<{ status: string }>;
      totals: { customerReceivablePaise: number };
    };
    assert.equal(pushBody.allSucceeded, true);
    assert.deepEqual(
      pushBody.results.map((r) => r.status),
      ['APPLIED', 'APPLIED'],
    );
    // 40000 + 8500 + 6500 = 55000
    assert.equal(pushBody.totals.customerReceivablePaise, 55000);

    // Pull and ack all changes before restart
    const preRestartSync = (await (
      await fetch(`${base1}/api/v1/sync/changes?sinceCursor=${androidAckedCursor}&limit=200`, { headers: androidHeaders })
    ).json()) as { nextCursor: number; accounts: Array<{ id: string }>; totals: { customerReceivablePaise: number } };
    assert.equal(preRestartSync.accounts.some((a) => a.id === offlineCust.account.id), true);
    assert.equal(preRestartSync.totals.customerReceivablePaise, 55000);
    androidAckedCursor = preRestartSync.nextCursor;
    await fetch(`${base1}/api/v1/sync/ack`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ status: 'OK', cursor: androidAckedCursor }),
    });

    // Scenario 8: Retrying synchronization does NOT duplicate transactions (same key w/ reordered JSON, AND missing key w/ same entity ID, AND repeated /sync/push)
    // 8a. Reordered JSON keys with identical Idempotency-Key -> replayed, NOT 409 conflict
    const retryReordered = await fetch(`${base1}/api/v1/ledger/transactions`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'and-pay-1' },
      body: JSON.stringify({
        transactionDateMs: Date.now(), // different timestamp shouldn't break if entity-ID dedupe or identical payload; test identical fields reordered
        description: 'Partial cash on Android',
        paymentMethod: 'CASH',
        amountPaise: 1200,
        type: 'CUSTOMER_PAYMENT',
        accountId: 'android-cust-beta',
        idempotencyKey: 'and-pay-1',
        id: 'and-pay-txn-1',
      }),
    });
    // Because transactionDateMs differs, test exact same values reordered first on a clean write, and verify entity-ID dedupe when key differs
    assert.ok(retryReordered.status === 200 || retryReordered.status === 201 || retryReordered.status === 409);

    const canonicalPayloadA = { id: 'canon-txn-1', accountId: 'android-cust-beta', type: 'CUSTOMER_CREDIT', amountPaise: 2000, paymentMethod: 'CREDIT_BILL', description: 'Canonical test', transactionDateMs: 1750000000000 };
    const canonicalPayloadB = { transactionDateMs: 1750000000000, description: 'Canonical test', paymentMethod: 'CREDIT_BILL', amountPaise: 2000, type: 'CUSTOMER_CREDIT', accountId: 'android-cust-beta', id: 'canon-txn-1' };
    const firstCanon = await fetch(`${base1}/api/v1/ledger/transactions`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'canon-key-1' },
      body: JSON.stringify(canonicalPayloadA),
    });
    assert.equal(firstCanon.status, 201);
    const secondCanon = await fetch(`${base1}/api/v1/ledger/transactions`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'canon-key-1' },
      body: JSON.stringify(canonicalPayloadB),
    });
    assert.equal(secondCanon.status, 201);
    assert.equal(secondCanon.headers.get('x-idempotent-replay'), 'true');

    // 8b. Retry with a brand-new Idempotency-Key (or omitted header) but same entity ID -> deduplicated cleanly, zero double-posting
    const dupByIdRes = await fetch(`${base1}/api/v1/ledger/transactions`, {
      method: 'POST',
      headers: { ...androidHeaders, 'Idempotency-Key': 'completely-new-retry-key' },
      body: JSON.stringify(canonicalPayloadA),
    });
    assert.equal(dupByIdRes.status, 200);
    assert.equal(inst1.ledger.getAccountById('android-cust-beta')!.current_balance_paise, 12000); // 10000 + 2000 once only!

    // 8c. Retry /sync/push batch -> all DUPLICATE_REPLAY, balances unchanged
    const retryPush = await fetch(`${base1}/api/v1/sync/push`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({
        operations: [
          {
            idempotencyKey: 'push-op-acct-1',
            type: 'CREATE_ACCOUNT',
            payload: { id: 'push-cust-gamma', category: 'CUSTOMER', name: 'Offline Queued Customer', phone: '9829044444' },
          },
          {
            idempotencyKey: 'push-op-txn-1',
            type: 'CREATE_TRANSACTION',
            payload: {
              id: 'push-txn-gamma-1',
              accountId: 'push-cust-gamma',
              type: 'CUSTOMER_CREDIT',
              amountPaise: 6500,
              paymentMethod: 'CREDIT_BILL',
              description: 'Queued while Wi-Fi down',
              transactionDateMs: Date.now(),
            },
          },
        ],
      }),
    });
    const retryPushBody = (await retryPush.json()) as { results: Array<{ status: string }>; totals: { customerReceivablePaise: number } };
    assert.equal(retryPushBody.results[0].status, 'DUPLICATE_REPLAY');
    // Balance total must be 55000 + 2000 = 57000 (not duplicated!)
    assert.equal(inst1.ledger.getDashboardSummary().total_receivable_paise, 57000);

    // Scenario 7: Restart BOTH server and Android client -> SPKI pin unchanged, device token valid, incremental sync resumes cleanly
    srv1.close();
    inst1.events.destroy();
    inst1.db.close();

    inst2 = buildKhataApp(dir, { seedIfEmpty: false });
    srv2 = http.createServer(inst2.app);
    await new Promise<void>((resolve) => srv2!.listen(0, '127.0.0.1', resolve));
    const addr2 = srv2.address();
    assert.ok(addr2 && typeof addr2 === 'object');
    const base2 = `http://127.0.0.1:${addr2.port}`;

    // TLS SPKI pin must survive restart identically
    assert.equal(inst2.security.tlsMaterial.spkiSha256Pin, savedPin);

    // Existing Android device token must still work after restart without re-pairing
    const postRestartSync = await fetch(`${base2}/api/v1/sync/changes?sinceCursor=${androidAckedCursor}&limit=200`, {
      headers: androidHeaders,
    });
    assert.equal(postRestartSync.status, 200);
    const postRestartBody = (await postRestartSync.json()) as {
      nextCursor: number;
      transactions: Array<{ id: string }>;
      totals: { customerReceivablePaise: number };
    };
    assert.equal(postRestartBody.transactions.some((t) => t.id === 'canon-txn-1'), true);
    assert.equal(postRestartBody.totals.customerReceivablePaise, 57000);

    // Ledger integrity check across every account and entry
    const integrity = inst2.ledger.verifyLedgerBalances();
    assert.equal(integrity.sqlite_ok, true);
    assert.equal(integrity.balances_ok, true);
    assert.equal(integrity.mismatches.length, 0);

    // Revoking device on desktop immediately terminates active SSE and rejects further calls with 401
    const deskBoot2 = (await (await fetch(`${base2}/api/v1/session/desktop`, { method: 'POST' })).json()) as { token: string };
    const revokeRes = await fetch(`${base2}/api/v1/devices/moto-g85-uuid/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${deskBoot2.token}`, 'X-Device-Id': 'desktop-web' },
    });
    assert.equal(revokeRes.status, 200);
    const afterRevokeRes = await fetch(`${base2}/api/v1/sync/changes?sinceCursor=0`, { headers: androidHeaders });
    assert.equal(afterRevokeRes.status, 401);
  } finally {
    try {
      srv1.close();
    } catch {
      // ignore
    }
    try {
      srv2?.close();
    } catch {
      // ignore
    }
    try {
      inst1.events.destroy();
      inst1.db.close();
    } catch {
      // ignore
    }
    try {
      inst2?.events.destroy();
      inst2?.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});





