import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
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
    const session = await security.createPairingSession();
    assert.match(session.code, /^\d{6}$/);
    assert.match(session.qr_payload.spki_sha256_pin, /^sha256\/[A-Za-z0-9+/=]+$/);

    const claimed = security.claimPairingCode({ code: session.code, deviceName: 'Counter Pixel' });
    assert.ok(claimed.device_token.startsWith('hpk_'));

    // Reusing the same pairing code must fail
    assert.throws(
      () => security.claimPairingCode({ code: session.code, deviceName: 'Second Phone' }),
      /already been used|invalid/i,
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

