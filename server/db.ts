import crypto from 'node:crypto';
import SqliteDatabase from './sqlite';
import { calculateInvoiceTotals, computeSignedBalanceDelta, formatInvoiceNumber, getFinancialYear } from '../src/shared/money';

export class KhataDatabase {
  private db: SqliteDatabase;
  public readonly dbPath: string;

  constructor(dbPath: string, options?: { seedIfEmpty?: boolean }) {
    this.dbPath = dbPath;
    this.db = this.openConnection(dbPath);
    this.initSchema();
    if (options?.seedIfEmpty === true) {
      this.seedInitialDataIfEmpty();
    }
  }

  private openConnection(dbPath: string): SqliteDatabase {
    const conn = new SqliteDatabase(dbPath);
    conn.pragma('journal_mode = WAL');
    conn.pragma('synchronous = FULL');
    conn.pragma('foreign_keys = ON');
    conn.pragma('busy_timeout = 5000');
    return conn;
  }

  public get raw(): SqliteDatabase {
    return this.db;
  }

  public close(): void {
    if (this.db && this.db.open) {
      this.db.close();
    }
  }

  public reopen(): void {
    this.close();
    this.db = this.openConnection(this.dbPath);
    this.initSchema();
  }

  /**
   * Executes fn inside a SQLite BEGIN IMMEDIATE transaction so concurrent writes
   * from Desktop and Android serialize safely with zero lost updates or deadlocks.
   */
  public runImmediate<T>(fn: (db: SqliteDatabase) => T): T {
    const tx = this.db.transaction(() => fn(this.db));
    return tx.immediate();
  }

  public getLatestCursor(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(cursor), 0) AS c FROM change_log').get() as { c: number };
    return row.c;
  }

  public getOrCreateDesktopId(): string {
    const existing = this.db
      .prepare('SELECT value FROM server_meta WHERE key = ?')
      .get('desktop_id') as { value: string } | undefined;
    if (existing?.value && existing.value.trim().length > 0) {
      return existing.value.trim();
    }
    const desktopId = `hpk-desktop-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT OR REPLACE INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)')
      .run('desktop_id', desktopId, now);
    return desktopId;
  }

  public appendChangeLog(
    entityType: string,
    entityId: string,
    operation: 'INSERT' | 'UPDATE' | 'REVERSAL',
    payload: Record<string, unknown>,
    sourceDeviceId: string,
  ): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO change_log (entity_type, entity_id, operation, payload_json, source_device_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(entityType, entityId, operation, JSON.stringify(payload), sourceDeviceId, now);
    return Number(res.lastInsertRowid);
  }

  public recordSyncError(params: {
    deviceId: string | null;
    method: string;
    path: string;
    statusCode: number;
    errorCode: string;
    message: string;
  }): void {
    try {
      const now = new Date().toISOString();
      const safeMessage = String(params.message || 'Synchronization error').slice(0, 500);
      this.db
        .prepare(
          `INSERT INTO sync_errors (device_id, method, path, status_code, error_code, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.deviceId,
          params.method,
          params.path.slice(0, 200),
          params.statusCode,
          String(params.errorCode || 'SYNC_ERROR').slice(0, 64),
          safeMessage,
          now,
        );
      if (params.deviceId && params.deviceId !== 'desktop-web') {
        this.db
          .prepare('UPDATE paired_devices SET last_error = ?, last_error_at = ? WHERE id = ?')
          .run(`[${params.errorCode}] ${safeMessage}`, now, params.deviceId);
      }
      // Keep sync_errors table bounded to latest 100 entries
      this.db
        .prepare(
          `DELETE FROM sync_errors WHERE id NOT IN (SELECT id FROM sync_errors ORDER BY id DESC LIMIT 100)`,
        )
        .run();
    } catch {
      // Never throw from error logging
    }
  }

  public listRecentSyncErrors(limit = 25): Array<{
    id: number;
    device_id: string | null;
    method: string;
    path: string;
    status_code: number;
    error_code: string;
    message: string;
    created_at: string;
  }> {
    return this.db
      .prepare('SELECT * FROM sync_errors ORDER BY id DESC LIMIT ?')
      .all(Math.max(1, Math.min(100, limit))) as Array<{
      id: number;
      device_id: string | null;
      method: string;
      path: string;
      status_code: number;
      error_code: string;
      message: string;
      created_at: string;
    }>;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS business_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        shop_name TEXT NOT NULL,
        tagline TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT '',
        state_code TEXT NOT NULL DEFAULT '',
        pincode TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        gstin TEXT NOT NULL DEFAULT '',
        dl_number_1 TEXT NOT NULL DEFAULT '',
        dl_number_2 TEXT NOT NULL DEFAULT '',
        invoice_prefix TEXT NOT NULL DEFAULT 'HP',
        fy_start_month INTEGER NOT NULL DEFAULT 4,
        terms_text TEXT NOT NULL DEFAULT '',
        bank_name TEXT NOT NULL DEFAULT '',
        bank_account_no TEXT NOT NULL DEFAULT '',
        bank_ifsc TEXT NOT NULL DEFAULT '',
        upi_id TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        account_type TEXT NOT NULL CHECK (account_type IN ('CUSTOMER', 'SUPPLIER')),
        name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        alt_phone TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        gstin TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        opening_balance_paise INTEGER NOT NULL DEFAULT 0,
        current_balance_paise INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        legacy_android_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_accounts_type_name ON accounts(account_type, is_archived, name);
      CREATE INDEX IF NOT EXISTS idx_accounts_phone ON accounts(phone);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_legacy ON accounts(legacy_android_id) WHERE legacy_android_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT NOT NULL UNIQUE,
        provisional_number TEXT,
        status TEXT NOT NULL DEFAULT 'FINALIZED' CHECK (status IN ('FINALIZED', 'CANCELLED')),
        account_id TEXT NOT NULL REFERENCES accounts(id),
        invoice_date TEXT NOT NULL,
        due_date TEXT,
        place_of_supply TEXT NOT NULL DEFAULT '',
        is_interstate INTEGER NOT NULL DEFAULT 0,
        subtotal_paise INTEGER NOT NULL DEFAULT 0,
        discount_paise INTEGER NOT NULL DEFAULT 0,
        cgst_paise INTEGER NOT NULL DEFAULT 0,
        sgst_paise INTEGER NOT NULL DEFAULT 0,
        igst_paise INTEGER NOT NULL DEFAULT 0,
        round_off_paise INTEGER NOT NULL DEFAULT 0,
        grand_total_paise INTEGER NOT NULL DEFAULT 0,
        paid_paise INTEGER NOT NULL DEFAULT 0,
        balance_due_paise INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        source_device_id TEXT NOT NULL DEFAULT 'desktop-web',
        version INTEGER NOT NULL DEFAULT 1,
        legacy_android_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_invoices_account_date ON invoices(account_id, invoice_date DESC);
      CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_legacy ON invoices(legacy_android_id) WHERE legacy_android_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS invoice_items (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        line_order INTEGER NOT NULL,
        description TEXT NOT NULL,
        hsn_code TEXT NOT NULL DEFAULT '3004',
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        unit TEXT NOT NULL DEFAULT 'Nos',
        rate_paise INTEGER NOT NULL CHECK (rate_paise >= 0),
        discount_bps INTEGER NOT NULL DEFAULT 0,
        gst_rate_bps INTEGER NOT NULL DEFAULT 1200,
        taxable_paise INTEGER NOT NULL DEFAULT 0,
        cgst_paise INTEGER NOT NULL DEFAULT 0,
        sgst_paise INTEGER NOT NULL DEFAULT 0,
        igst_paise INTEGER NOT NULL DEFAULT 0,
        line_total_paise INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_invoice_items_inv ON invoice_items(invoice_id, line_order);

      CREATE TABLE IF NOT EXISTS ledger_entries (
        id TEXT PRIMARY KEY,
        seq_no INTEGER UNIQUE,
        account_id TEXT NOT NULL REFERENCES accounts(id),
        entry_type TEXT NOT NULL CHECK (entry_type IN ('INVOICE', 'PAYMENT', 'CREDIT', 'DEBIT', 'OPENING', 'REVERSAL')),
        direction TEXT NOT NULL CHECK (direction IN ('DR', 'CR')),
        amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
        signed_delta_paise INTEGER NOT NULL,
        running_balance_paise INTEGER NOT NULL,
        payment_mode TEXT CHECK (payment_mode IS NULL OR payment_mode IN ('CASH', 'UPI', 'BANK', 'CHEQUE', 'OTHER')),
        reference_no TEXT NOT NULL DEFAULT '',
        invoice_id TEXT REFERENCES invoices(id),
        reverses_entry_id TEXT REFERENCES ledger_entries(id),
        entry_date TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        source_device_id TEXT NOT NULL DEFAULT 'desktop-web',
        legacy_android_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ledger_account_seq ON ledger_entries(account_id, seq_no DESC);
      CREATE INDEX IF NOT EXISTS idx_ledger_date ON ledger_entries(entry_date DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_reverses ON ledger_entries(reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_legacy ON ledger_entries(legacy_android_id) WHERE legacy_android_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS invoice_sequences (
        financial_year TEXT PRIMARY KEY,
        prefix TEXT NOT NULL,
        last_number INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS change_log (
        cursor INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        operation TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'REVERSAL')),
        payload_json TEXT NOT NULL,
        source_device_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_changelog_entity ON change_log(entity_type, entity_id);

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        response_status INTEGER NOT NULL,
        response_body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paired_devices (
        id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'android',
        token_hash TEXT NOT NULL,
        token_prefix TEXT NOT NULL,
        paired_at TEXT NOT NULL,
        last_seen_at TEXT,
        last_cursor INTEGER NOT NULL DEFAULT 0,
        last_acked_cursor INTEGER NOT NULL DEFAULT 0,
        last_sync_at TEXT,
        last_error TEXT,
        last_error_at TEXT,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sync_errors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        error_code TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sync_errors_created ON sync_errors(created_at DESC);

      CREATE TABLE IF NOT EXISTS pairing_sessions (
        code TEXT PRIMARY KEY,
        secret_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS migration_runs (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_filename TEXT NOT NULL,
        source_sha256 TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ANALYZED', 'COMMITTED', 'FAILED')),
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        committed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS backup_history (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 1,
        trigger_type TEXT NOT NULL CHECK (trigger_type IN ('AUTO', 'MANUAL', 'PRE_MIGRATION', 'PRE_RESTORE')),
        integrity_ok INTEGER NOT NULL DEFAULT 1,
        verified_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS server_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // Backward-compatible column migrations for existing databases
    const pairedCols = new Set(
      (this.db.prepare('PRAGMA table_info(paired_devices)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!pairedCols.has('last_acked_cursor')) {
      this.db.exec('ALTER TABLE paired_devices ADD COLUMN last_acked_cursor INTEGER NOT NULL DEFAULT 0');
      this.db.exec('UPDATE paired_devices SET last_acked_cursor = last_cursor WHERE last_acked_cursor = 0 AND last_cursor > 0');
    }
    if (!pairedCols.has('last_sync_at')) {
      this.db.exec('ALTER TABLE paired_devices ADD COLUMN last_sync_at TEXT');
    }
    if (!pairedCols.has('last_error')) {
      this.db.exec('ALTER TABLE paired_devices ADD COLUMN last_error TEXT');
    }
    if (!pairedCols.has('last_error_at')) {
      this.db.exec('ALTER TABLE paired_devices ADD COLUMN last_error_at TEXT');
    }

    const settingsExists = this.db.prepare('SELECT id FROM business_settings WHERE id = 1').get();
    if (!settingsExists) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO business_settings (
            id, shop_name, tagline, address, city, state, state_code, pincode,
            phone, email, gstin, dl_number_1, dl_number_2, invoice_prefix,
            fy_start_month, terms_text, bank_name, bank_account_no, bank_ifsc, upi_id,
            version, updated_at
          ) VALUES (
            1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 4, ?, ?, ?, ?, ?, 1, ?
          )`,
        )
        .run(
          'Happy Pharmacy',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          'HP',
          '1. Goods once sold will not be taken back or exchanged without original bill.\n2. Please verify medicines and bill amount at the counter.',
          '',
          '',
          '',
          '',
          now,
        );
    }
  }

  private seedInitialDataIfEmpty(): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number };
    if (countRow.cnt > 0) return;

    this.runImmediate((db) => {
      const now = new Date();
      const todayIso = now.toISOString().slice(0, 10);
      const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000).toISOString().slice(0, 10);
      const ts = (d: number) => new Date(now.getTime() - d * 86400000).toISOString();

      const insertAccount = db.prepare(`
        INSERT INTO accounts (
          id, account_type, name, phone, alt_phone, address, gstin, notes,
          opening_balance_paise, current_balance_paise, is_archived, version, legacy_android_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, '', ?, ?, ?, 0, 0, 0, 1, NULL, ?, ?)
      `);

      const customers = [
        { id: 'cust-01', name: 'Rajeshwar Sharma', phone: '9829145021', address: '42 Bapu Nagar, Jaipur', gstin: '', notes: 'Monthly chronic prescription khata', days: 14 },
        { id: 'cust-02', name: 'Dr. Meenakshi Clinic', phone: '9414077823', address: '18 Tonk Road, Jaipur', gstin: '08AAECM2219K1Z2', notes: 'Weekly clinic consumables & billing', days: 12 },
        { id: 'cust-03', name: 'Suresh Kumar Agarwal', phone: '9828033419', address: 'Plot 9 Malviya Nagar, Jaipur', gstin: '', notes: 'Family regular account', days: 9 },
        { id: 'cust-04', name: 'Kavita Verma', phone: '9784512098', address: 'C-24 Vaishali Nagar, Jaipur', gstin: '', notes: 'Prefers WhatsApp receipt', days: 6 },
      ];

      const suppliers = [
        { id: 'supp-01', name: 'Shree Balaji Pharma Distributors', phone: '9414011900', address: 'Film Colony, Chaura Rasta, Jaipur', gstin: '08AADCS9081N1Z7', notes: 'Primary wholesale distributor (21-day credit)', days: 18 },
        { id: 'supp-02', name: 'Medline Healthcare Agencies', phone: '9829088441', address: 'Johari Bazar Pharma Market, Jaipur', gstin: '08ABBFM6123E1Z1', notes: 'Cardiac & diabetic supply partner', days: 15 },
        { id: 'supp-03', name: 'Arogya Surgical & Medical Depot', phone: '9314567012', address: 'MI Road, Jaipur', gstin: '08AAACR5510L1Z4', notes: 'Surgical dressings & diagnostics', days: 10 },
      ];

      for (const c of customers) {
        insertAccount.run(c.id, 'CUSTOMER', c.name, c.phone, c.address, c.gstin, c.notes, ts(c.days), ts(c.days));
      }
      for (const s of suppliers) {
        insertAccount.run(s.id, 'SUPPLIER', s.name, s.phone, s.address, s.gstin, s.notes, ts(s.days), ts(s.days));
      }

      let seq = 0;
      const balances = new Map<string, number>();

      const addLedger = (params: {
        accountId: string;
        accountType: 'CUSTOMER' | 'SUPPLIER';
        entryType: 'INVOICE' | 'PAYMENT' | 'CREDIT' | 'DEBIT' | 'OPENING';
        direction: 'DR' | 'CR';
        amountPaise: number;
        paymentMode: string | null;
        referenceNo: string;
        invoiceId: string | null;
        entryDate: string;
        notes: string;
        createdAt: string;
        sourceDevice?: string;
      }) => {
        seq += 1;
        const delta = computeSignedBalanceDelta(params.accountType, params.direction, params.amountPaise);
        const nextBal = (balances.get(params.accountId) || 0) + delta;
        balances.set(params.accountId, nextBal);
        const entryId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO ledger_entries (
            id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
            running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
            entry_date, notes, source_device_id, legacy_android_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)
        `).run(
          entryId,
          seq,
          params.accountId,
          params.entryType,
          params.direction,
          params.amountPaise,
          delta,
          nextBal,
          params.paymentMode,
          params.referenceNo,
          params.invoiceId,
          params.entryDate,
          params.notes,
          params.sourceDevice || 'desktop-web',
          params.createdAt,
        );
        db.prepare('UPDATE accounts SET current_balance_paise = ?, updated_at = ? WHERE id = ?').run(
          nextBal,
          params.createdAt,
          params.accountId,
        );
        return entryId;
      };

      const fy = getFinancialYear(todayIso, 4);
      let invSeq = 0;

      const addInvoice = (params: {
        accountId: string;
        invoiceDate: string;
        dueDate: string;
        items: Array<{
          description: string;
          hsn_code: string;
          quantity: number;
          unit: string;
          rate_paise: number;
          discount_bps: number;
          gst_rate_bps: number;
        }>;
        paidPaise: number;
        paymentMode?: string;
        notes: string;
        createdAt: string;
      }) => {
        invSeq += 1;
        const invNum = formatInvoiceNumber('HP', fy, invSeq);
        const calc = calculateInvoiceTotals(params.items, false, true);
        const invId = crypto.randomUUID();
        const duePaise = Math.max(0, calc.grand_total_paise - params.paidPaise);

        db.prepare(`
          INSERT INTO invoices (
            id, invoice_number, provisional_number, status, account_id, invoice_date, due_date,
            place_of_supply, is_interstate, subtotal_paise, discount_paise, cgst_paise, sgst_paise,
            igst_paise, round_off_paise, grand_total_paise, paid_paise, balance_due_paise,
            notes, source_device_id, version, legacy_android_id, created_at, updated_at
          ) VALUES (?, ?, NULL, 'FINALIZED', ?, ?, ?, 'Rajasthan (08)', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'desktop-web', 1, NULL, ?, ?)
        `).run(
          invId,
          invNum,
          params.accountId,
          params.invoiceDate,
          params.dueDate,
          calc.subtotal_paise,
          calc.discount_paise,
          calc.cgst_paise,
          calc.sgst_paise,
          calc.igst_paise,
          calc.round_off_paise,
          calc.grand_total_paise,
          params.paidPaise,
          duePaise,
          params.notes,
          params.createdAt,
          params.createdAt,
        );

        calc.lines.forEach((line, idx) => {
          db.prepare(`
            INSERT INTO invoice_items (
              id, invoice_id, line_order, description, hsn_code, quantity_milli, unit,
              rate_paise, discount_bps, gst_rate_bps, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            crypto.randomUUID(),
            invId,
            idx + 1,
            line.description,
            line.hsn_code,
            line.quantity_milli,
            line.unit,
            line.rate_paise,
            line.discount_bps,
            line.gst_rate_bps,
            line.taxable_paise,
            line.cgst_paise,
            line.sgst_paise,
            line.igst_paise,
            line.line_total_paise,
          );
        });

        addLedger({
          accountId: params.accountId,
          accountType: 'CUSTOMER',
          entryType: 'INVOICE',
          direction: 'DR',
          amountPaise: calc.grand_total_paise,
          paymentMode: null,
          referenceNo: invNum,
          invoiceId: invId,
          entryDate: params.invoiceDate,
          notes: `GST Invoice ${invNum}`,
          createdAt: params.createdAt,
        });

        if (params.paidPaise > 0) {
          addLedger({
            accountId: params.accountId,
            accountType: 'CUSTOMER',
            entryType: 'PAYMENT',
            direction: 'CR',
            amountPaise: params.paidPaise,
            paymentMode: params.paymentMode || 'CASH',
            referenceNo: `RCPT-${invSeq}`,
            invoiceId: invId,
            entryDate: params.invoiceDate,
            notes: `Payment received against ${invNum}`,
            createdAt: params.createdAt,
          });
        }
      };

      // Seed Customer Invoices & Payments
      addInvoice({
        accountId: 'cust-01',
        invoiceDate: daysAgo(10),
        dueDate: daysAgo(3),
        items: [
          { description: 'Telma 40mg Tablet (Strip of 15)', hsn_code: '3004', quantity: 3, unit: 'Strip', rate_paise: 24500, discount_bps: 500, gst_rate_bps: 1200 },
          { description: 'Glycomet-GP 1 Tablet (Strip of 15)', hsn_code: '3004', quantity: 2, unit: 'Strip', rate_paise: 14800, discount_bps: 0, gst_rate_bps: 1200 },
          { description: 'Shelcal 500 Tablet (Strip of 15)', hsn_code: '3004', quantity: 2, unit: 'Strip', rate_paise: 13200, discount_bps: 0, gst_rate_bps: 1200 },
        ],
        paidPaise: 50000,
        paymentMode: 'UPI',
        notes: 'Monthly chronic prescription refill',
        createdAt: ts(10),
      });

      addInvoice({
        accountId: 'cust-02',
        invoiceDate: daysAgo(5),
        dueDate: daysAgo(0),
        items: [
          { description: 'Dispovan 5ml Syringe Box (100s)', hsn_code: '9018', quantity: 2, unit: 'Box', rate_paise: 48000, discount_bps: 500, gst_rate_bps: 1200 },
          { description: 'Betadine 10% Solution 500ml', hsn_code: '3004', quantity: 4, unit: 'Bottle', rate_paise: 32000, discount_bps: 0, gst_rate_bps: 1200 },
          { description: 'Sterile Surgical Gloves Pair (Box of 50)', hsn_code: '4015', quantity: 2, unit: 'Box', rate_paise: 95000, discount_bps: 1000, gst_rate_bps: 1200 },
        ],
        paidPaise: 200000,
        paymentMode: 'BANK',
        notes: 'Clinic weekly supply bill',
        createdAt: ts(5),
      });

      addInvoice({
        accountId: 'cust-03',
        invoiceDate: todayIso,
        dueDate: daysAgo(-7),
        items: [
          { description: 'Augmentin 625 Duo Tablet (Strip of 10)', hsn_code: '3004', quantity: 2, unit: 'Strip', rate_paise: 22300, discount_bps: 0, gst_rate_bps: 1200 },
          { description: 'Pan-D Capsule (Strip of 15)', hsn_code: '3004', quantity: 2, unit: 'Strip', rate_paise: 19900, discount_bps: 500, gst_rate_bps: 1200 },
        ],
        paidPaise: 40000,
        paymentMode: 'CASH',
        notes: 'Counter prescription bill',
        createdAt: ts(0),
      });

      // Partial payment today from Rajeshwar Sharma
      addLedger({
        accountId: 'cust-01',
        accountType: 'CUSTOMER',
        entryType: 'PAYMENT',
        direction: 'CR',
        amountPaise: 40000,
        paymentMode: 'UPI',
        referenceNo: 'UPI-6482910',
        invoiceId: null,
        entryDate: todayIso,
        notes: 'Part payment via Google Pay',
        createdAt: ts(0),
      });

      // Seed Supplier Credit Bills & Payments
      addLedger({
        accountId: 'supp-01',
        accountType: 'SUPPLIER',
        entryType: 'CREDIT',
        direction: 'CR',
        amountPaise: 1850000,
        paymentMode: null,
        referenceNo: 'SBP/26-27/4412',
        invoiceId: null,
        entryDate: daysAgo(12),
        notes: 'Wholesale medicine purchase invoice',
        createdAt: ts(12),
      });
      addLedger({
        accountId: 'supp-01',
        accountType: 'SUPPLIER',
        entryType: 'PAYMENT',
        direction: 'DR',
        amountPaise: 1000000,
        paymentMode: 'BANK',
        referenceNo: 'NEFT-882104',
        invoiceId: null,
        entryDate: daysAgo(4),
        notes: 'Part settlement via NEFT',
        createdAt: ts(4),
      });

      addLedger({
        accountId: 'supp-02',
        accountType: 'SUPPLIER',
        entryType: 'CREDIT',
        direction: 'CR',
        amountPaise: 925000,
        paymentMode: null,
        referenceNo: 'MHA/2026/1198',
        invoiceId: null,
        entryDate: daysAgo(7),
        notes: 'Cardiac & diabetic stock purchase bill',
        createdAt: ts(7),
      });
      addLedger({
        accountId: 'supp-02',
        accountType: 'SUPPLIER',
        entryType: 'PAYMENT',
        direction: 'DR',
        amountPaise: 325000,
        paymentMode: 'UPI',
        referenceNo: 'UPI-910442',
        invoiceId: null,
        entryDate: todayIso,
        notes: 'Advance payment towards bill MHA/2026/1198',
        createdAt: ts(0),
      });

      db.prepare(
        `INSERT OR REPLACE INTO invoice_sequences (financial_year, prefix, last_number, updated_at)
         VALUES (?, 'HP', ?, ?)`,
      ).run(fy, invSeq, ts(0));

      this.appendChangeLog('SYSTEM', 'seed', 'INSERT', { seeded: true }, 'desktop-web');
    });
  }
}
