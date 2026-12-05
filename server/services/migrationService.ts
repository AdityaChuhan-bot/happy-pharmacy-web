import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { ServerConfig } from '../config';
import type { KhataDatabase } from '../db';
import type { SyncEventBus } from '../events';
import type { BackupService } from './backupService';
import {
  analyzeLegacyDataset,
  type LegacyAccountRecord,
  type LegacyDataset,
  type LegacyInvoiceRecord,
  type LegacyLedgerEntryRecord,
} from '../../src/shared/migrationLogic';
import { calculateInvoiceTotals, computeSignedBalanceDelta, rupeesToPaise } from '../../src/shared/money';
import type {
  AccountType,
  LedgerDirection,
  LedgerEntryType,
  MigrationAnalysisResult,
  PaymentMode,
} from '../../src/shared/types';

interface StagedMigration {
  runId: string;
  sourceType: 'JSON' | 'SQLITE';
  sourceFilename: string;
  sourceSha256: string;
  dataset: LegacyDataset;
  analysis: MigrationAnalysisResult;
  createdAt: number;
}

function toPaiseFlexible(row: Record<string, unknown>, paiseKeys: string[], rupeeKeys: string[]): number {
  for (const k of paiseKeys) {
    if (row[k] !== undefined && row[k] !== null && row[k] !== '') {
      return Math.round(Number(row[k]));
    }
  }
  for (const k of rupeeKeys) {
    if (row[k] !== undefined && row[k] !== null && row[k] !== '') {
      return rupeesToPaise(Number(row[k]));
    }
  }
  return 0;
}

function parseJsonExport(buffer: Buffer): LegacyDataset {
  const raw = JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;

  const rawAccounts: Array<Record<string, unknown>> = [
    ...((Array.isArray(raw.accounts) ? raw.accounts : []) as Array<Record<string, unknown>>),
    ...((Array.isArray(raw.customers) ? raw.customers : []) as Array<Record<string, unknown>>).map((c) => ({
      ...c,
      account_type: 'CUSTOMER',
    })),
    ...((Array.isArray(raw.suppliers) ? raw.suppliers : []) as Array<Record<string, unknown>>).map((s) => ({
      ...s,
      account_type: 'SUPPLIER',
    })),
  ];

  const accounts: LegacyAccountRecord[] = rawAccounts.map((r, idx) => {
    const rawType = String(r.account_type || r.type || 'CUSTOMER').toUpperCase();
    const account_type: AccountType = rawType.includes('SUPP') ? 'SUPPLIER' : 'CUSTOMER';
    return {
      legacy_id: String(r.legacy_id ?? r.id ?? `acc-${idx + 1}`),
      account_type,
      name: String(r.name || r.party_name || `Account ${idx + 1}`).trim(),
      phone: String(r.phone || r.mobile || '').trim(),
      address: String(r.address || '').trim(),
      gstin: String(r.gstin || '').trim().toUpperCase(),
      notes: String(r.notes || '').trim(),
      opening_balance_paise: toPaiseFlexible(r, ['opening_balance_paise'], ['opening_balance', 'openingBalance']),
      reported_balance_paise:
        r.current_balance_paise !== undefined || r.balance !== undefined || r.current_balance !== undefined
          ? toPaiseFlexible(r, ['current_balance_paise', 'reported_balance_paise'], ['current_balance', 'balance'])
          : null,
    };
  });

  const rawInvoices = (Array.isArray(raw.invoices) ? raw.invoices : Array.isArray(raw.bills) ? raw.bills : []) as Array<
    Record<string, unknown>
  >;
  const invoices: LegacyInvoiceRecord[] = rawInvoices.map((r, idx) => {
    const rawItems = (Array.isArray(r.items) ? r.items : []) as Array<Record<string, unknown>>;
    const items = rawItems.map((it) => ({
      description: String(it.description || it.name || 'Pharmacy Item').trim(),
      hsn_code: String(it.hsn_code || it.hsn || '3004').trim(),
      quantity: Number(it.quantity ?? it.qty ?? 1) || 1,
      unit: String(it.unit || 'Nos').trim(),
      rate_paise: toPaiseFlexible(it, ['rate_paise'], ['rate', 'price']),
      discount_bps: Math.round(Number(it.discount_bps ?? (Number(it.discount_pct || 0) * 100))),
      gst_rate_bps: Math.round(Number(it.gst_rate_bps ?? (Number(it.gst_pct ?? 12) * 100))),
    }));
    const grandTotal = toPaiseFlexible(r, ['grand_total_paise'], ['grand_total', 'total', 'amount']);
    return {
      legacy_id: String(r.legacy_id ?? r.id ?? `inv-${idx + 1}`),
      invoice_number: String(r.invoice_number || r.bill_no || `LEGACY-${idx + 1}`).trim(),
      account_legacy_id: String(r.account_legacy_id ?? r.account_id ?? r.customer_id ?? ''),
      invoice_date: String(r.invoice_date || r.date || new Date().toISOString().slice(0, 10)).slice(0, 10),
      due_date: r.due_date ? String(r.due_date).slice(0, 10) : null,
      is_interstate: Boolean(r.is_interstate),
      grand_total_paise: grandTotal,
      paid_paise: toPaiseFlexible(r, ['paid_paise'], ['paid', 'paid_amount']),
      notes: String(r.notes || '').trim(),
      items:
        items.length > 0
          ? items
          : [
              {
                description: `Migrated Bill ${String(r.invoice_number || idx + 1)}`,
                hsn_code: '3004',
                quantity: 1,
                unit: 'Bill',
                rate_paise: grandTotal,
                discount_bps: 0,
                gst_rate_bps: 0,
              },
            ],
    };
  });

  const rawLedger = (
    Array.isArray(raw.ledger_entries)
      ? raw.ledger_entries
      : Array.isArray(raw.transactions)
        ? raw.transactions
        : []
  ) as Array<Record<string, unknown>>;

  const ledger_entries: LegacyLedgerEntryRecord[] = rawLedger.map((r, idx) => {
    const rawEntryType = String(r.entry_type || r.type || 'DEBIT').toUpperCase();
    const entry_type: LedgerEntryType =
      rawEntryType === 'PAYMENT' || rawEntryType === 'INVOICE' || rawEntryType === 'CREDIT' || rawEntryType === 'DEBIT'
        ? (rawEntryType as LedgerEntryType)
        : rawEntryType.includes('PAY')
          ? 'PAYMENT'
          : rawEntryType.includes('CR')
            ? 'CREDIT'
            : 'DEBIT';
    const rawDir = String(r.direction || (entry_type === 'PAYMENT' || entry_type === 'CREDIT' ? 'CR' : 'DR')).toUpperCase();
    const direction: LedgerDirection = rawDir === 'CR' ? 'CR' : 'DR';

    return {
      legacy_id: String(r.legacy_id ?? r.id ?? `led-${idx + 1}`),
      account_legacy_id: String(r.account_legacy_id ?? r.account_id ?? r.customer_id ?? r.supplier_id ?? ''),
      entry_type,
      direction,
      amount_paise: toPaiseFlexible(r, ['amount_paise'], ['amount']),
      payment_mode: r.payment_mode ? (String(r.payment_mode).toUpperCase() as PaymentMode) : null,
      reference_no: String(r.reference_no || r.ref || '').trim(),
      invoice_legacy_id: r.invoice_legacy_id ? String(r.invoice_legacy_id) : r.invoice_id ? String(r.invoice_id) : null,
      entry_date: String(r.entry_date || r.date || new Date().toISOString().slice(0, 10)).slice(0, 10),
      notes: String(r.notes || r.description || '').trim(),
    };
  });

  return { accounts, invoices, ledger_entries };
}

function parseSqliteExport(buffer: Buffer, tmpDir: string): LegacyDataset {
  const tempPath = path.join(tmpDir, `migrate-src-${crypto.randomBytes(6).toString('hex')}.sqlite`);
  fs.writeFileSync(tempPath, buffer, { mode: 0o600 });

  try {
    const src = new Database(tempPath, { readonly: true });
    try {
      const tables = (
        src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
      ).map((t) => t.name);

      const findTable = (candidates: string[]) =>
        tables.find((t) => candidates.includes(t.toLowerCase()));

      const payload: Record<string, unknown> = {
        accounts: [],
        customers: [],
        suppliers: [],
        invoices: [],
        ledger_entries: [],
      };

      const accountsTable = findTable(['accounts', 'parties', 'khata_accounts']);
      if (accountsTable) payload.accounts = src.prepare(`SELECT * FROM "${accountsTable}"`).all();

      const customersTable = findTable(['customers', 'customer']);
      if (customersTable) payload.customers = src.prepare(`SELECT * FROM "${customersTable}"`).all();

      const suppliersTable = findTable(['suppliers', 'supplier', 'vendors']);
      if (suppliersTable) payload.suppliers = src.prepare(`SELECT * FROM "${suppliersTable}"`).all();

      const invoicesTable = findTable(['invoices', 'invoice', 'bills']);
      if (invoicesTable) {
        const invRows = src.prepare(`SELECT * FROM "${invoicesTable}"`).all() as Array<Record<string, unknown>>;
        const itemsTable = findTable(['invoice_items', 'bill_items']);
        if (itemsTable) {
          const allItems = src.prepare(`SELECT * FROM "${itemsTable}"`).all() as Array<Record<string, unknown>>;
          const byInv = new Map<string, Array<Record<string, unknown>>>();
          for (const it of allItems) {
            const k = String(it.invoice_id ?? it.bill_id ?? '');
            if (!byInv.has(k)) byInv.set(k, []);
            byInv.get(k)!.push(it);
          }
          for (const inv of invRows) {
            inv.items = byInv.get(String(inv.id ?? '')) || [];
          }
        }
        payload.invoices = invRows;
      }

      const ledgerTable = findTable(['ledger_entries', 'ledger', 'transactions', 'payments']);
      if (ledgerTable) payload.ledger_entries = src.prepare(`SELECT * FROM "${ledgerTable}"`).all();

      return parseJsonExport(Buffer.from(JSON.stringify(payload), 'utf8'));
    } finally {
      src.close();
    }
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
}

export class MigrationService {
  private stagedRuns = new Map<string, StagedMigration>();

  constructor(
    private readonly db: KhataDatabase,
    private readonly config: ServerConfig,
    private readonly backupService: BackupService,
    private readonly events: SyncEventBus,
  ) {}

  public listRuns() {
    return this.db.raw
      .prepare('SELECT id, source_type, source_filename, source_sha256, status, summary_json, created_at, committed_at FROM migration_runs ORDER BY created_at DESC LIMIT 20')
      .all();
  }

  /**
   * Read-only dry-run analysis of an Android JSON or SQLite (.db) file.
   * Never alters the uploaded source or live database.
   */
  public analyzeUpload(params: {
    buffer: Buffer;
    filename: string;
    sourceType?: 'JSON' | 'SQLITE';
  }): MigrationAnalysisResult {
    const ext = path.extname(params.filename || '').toLowerCase();
    const isSqliteMagic = params.buffer.subarray(0, 16).toString('ascii').startsWith('SQLite format 3');
    const sourceType: 'JSON' | 'SQLITE' =
      params.sourceType || (isSqliteMagic || ext === '.db' || ext === '.sqlite' ? 'SQLITE' : 'JSON');

    let dataset: LegacyDataset;
    try {
      dataset =
        sourceType === 'SQLITE'
          ? parseSqliteExport(params.buffer, this.config.tmpDir)
          : parseJsonExport(params.buffer);
    } catch (err) {
      throw Object.assign(
        new Error(`Could not parse ${sourceType} Android export: ${(err as Error).message}`),
        { status: 400, code: 'MIGRATION_PARSE_ERROR' },
      );
    }

    const existing = {
      accounts: this.db.raw
        .prepare('SELECT id, account_type, name, phone, legacy_android_id FROM accounts')
        .all() as Array<{ id: string; account_type: AccountType; name: string; phone: string; legacy_android_id: string | null }>,
      invoices: this.db.raw
        .prepare('SELECT id, invoice_number, grand_total_paise, legacy_android_id FROM invoices')
        .all() as Array<{ id: string; invoice_number: string; grand_total_paise: number; legacy_android_id: string | null }>,
      ledger_entries: this.db.raw
        .prepare('SELECT id, legacy_android_id FROM ledger_entries')
        .all() as Array<{ id: string; legacy_android_id: string | null }>,
    };

    const analyzed = analyzeLegacyDataset(dataset, existing);
    const runId = crypto.randomUUID();
    const sourceSha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');

    const result: MigrationAnalysisResult = {
      run_id: runId,
      source_type: sourceType,
      source_filename: path.basename(params.filename || `android-export.${sourceType.toLowerCase()}`),
      source_sha256: sourceSha256,
      counts: analyzed.counts,
      totals: analyzed.totals,
      items: analyzed.items,
    };

    this.stagedRuns.set(runId, {
      runId,
      sourceType,
      sourceFilename: result.source_filename,
      sourceSha256,
      dataset,
      analysis: result,
      createdAt: Date.now(),
    });

    this.db.raw
      .prepare(
        `INSERT INTO migration_runs (id, source_type, source_filename, source_sha256, status, summary_json, created_at, committed_at)
         VALUES (?, ?, ?, ?, 'ANALYZED', ?, ?, NULL)`,
      )
      .run(runId, sourceType, result.source_filename, sourceSha256, JSON.stringify(result.counts), new Date().toISOString());

    return result;
  }

  /**
   * Commits approved migration items atomically after taking a pre-migration encrypted backup.
   */
  public async commitMigration(params: {
    runId: string;
    resolutions: Record<string, 'IMPORT' | 'SKIP' | 'MERGE'>;
    backupPassphrase: string;
  }) {
    const staged = this.stagedRuns.get(params.runId);
    if (!staged) {
      throw Object.assign(new Error('Migration session expired or not found. Please re-run dry-run analysis.'), {
        status: 404,
        code: 'MIGRATION_NOT_FOUND',
      });
    }

    // Mandatory pre-migration safety backup
    const safetyBackup = await this.backupService.createEncryptedBackup(
      params.backupPassphrase || 'happy-pharmacy-pre-migration',
      'PRE_MIGRATION',
    );

    const summary = this.db.runImmediate((conn) => {
      const now = new Date().toISOString();
      const legacyToDesktopAccount = new Map<string, { id: string; type: AccountType }>();
      const legacyToDesktopInvoice = new Map<string, string>();

      let accountsImported = 0;
      let accountsMerged = 0;
      let invoicesImported = 0;
      let entriesImported = 0;

      const itemLookup = new Map(staged.analysis.items.map((it) => [it.item_key, it]));

      const nextSeq = () => {
        const r = conn.prepare('SELECT COALESCE(MAX(seq_no), 0) AS s FROM ledger_entries').get() as { s: number };
        return r.s + 1;
      };

      // 1. Accounts
      for (const acc of staged.dataset.accounts) {
        const key = `ACCOUNT:${acc.legacy_id}`;
        const analyzedItem = itemLookup.get(key);
        const action = params.resolutions[key] || analyzedItem?.recommended_action || 'IMPORT';

        if (action === 'SKIP') {
          if (analyzedItem?.matched_existing_id) {
            legacyToDesktopAccount.set(acc.legacy_id, { id: analyzedItem.matched_existing_id, type: acc.account_type });
          }
          continue;
        }

        if (action === 'MERGE' && analyzedItem?.matched_existing_id) {
          conn
            .prepare('UPDATE accounts SET legacy_android_id = COALESCE(legacy_android_id, ?), updated_at = ? WHERE id = ?')
            .run(acc.legacy_id, now, analyzedItem.matched_existing_id);
          legacyToDesktopAccount.set(acc.legacy_id, { id: analyzedItem.matched_existing_id, type: acc.account_type });
          accountsMerged++;
          continue;
        }

        const newId = /^[0-9a-f-]{36}$/i.test(acc.legacy_id) ? acc.legacy_id : crypto.randomUUID();
        conn
          .prepare(
            `INSERT INTO accounts (
              id, account_type, name, phone, alt_phone, address, gstin, notes,
              opening_balance_paise, current_balance_paise, is_archived, version, legacy_android_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`,
          )
          .run(
            newId,
            acc.account_type,
            acc.name,
            acc.phone,
            acc.address,
            acc.gstin,
            acc.notes,
            acc.opening_balance_paise,
            acc.opening_balance_paise,
            acc.legacy_id,
            now,
            now,
          );

        if (acc.opening_balance_paise !== 0) {
          const dir: LedgerDirection =
            acc.account_type === 'CUSTOMER'
              ? acc.opening_balance_paise > 0
                ? 'DR'
                : 'CR'
              : acc.opening_balance_paise > 0
                ? 'CR'
                : 'DR';
          conn
            .prepare(
              `INSERT INTO ledger_entries (
                id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
                running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
                entry_date, notes, source_device_id, legacy_android_id, created_at
              ) VALUES (?, ?, ?, 'OPENING', ?, ?, ?, ?, NULL, 'MIGRATED-OPENING', NULL, NULL, ?, 'Migrated opening balance', 'android-migration', ?, ?)`,
            )
            .run(
              crypto.randomUUID(),
              nextSeq(),
              newId,
              dir,
              Math.abs(acc.opening_balance_paise),
              acc.opening_balance_paise,
              acc.opening_balance_paise,
              now.slice(0, 10),
              `open:${acc.legacy_id}`,
              now,
            );
        }

        legacyToDesktopAccount.set(acc.legacy_id, { id: newId, type: acc.account_type });
        accountsImported++;
      }

      // 2. Invoices
      for (const inv of staged.dataset.invoices) {
        const key = `INVOICE:${inv.legacy_id}`;
        const analyzedItem = itemLookup.get(key);
        const action = params.resolutions[key] || analyzedItem?.recommended_action || 'IMPORT';
        if (action !== 'IMPORT') continue;

        const targetAcc = legacyToDesktopAccount.get(inv.account_legacy_id);
        if (!targetAcc) continue;

        const calc = calculateInvoiceTotals(inv.items, Boolean(inv.is_interstate), true);
        const invId = crypto.randomUUID();
        const duePaise = Math.max(0, calc.grand_total_paise - inv.paid_paise);

        conn
          .prepare(
            `INSERT INTO invoices (
              id, invoice_number, provisional_number, status, account_id, invoice_date, due_date,
              place_of_supply, is_interstate, subtotal_paise, discount_paise, cgst_paise, sgst_paise,
              igst_paise, round_off_paise, grand_total_paise, paid_paise, balance_due_paise,
              notes, source_device_id, version, legacy_android_id, created_at, updated_at
            ) VALUES (?, ?, NULL, 'FINALIZED', ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'android-migration', 1, ?, ?, ?)`,
          )
          .run(
            invId,
            inv.invoice_number,
            targetAcc.id,
            inv.invoice_date,
            inv.due_date || null,
            inv.is_interstate ? 1 : 0,
            calc.subtotal_paise,
            calc.discount_paise,
            calc.cgst_paise,
            calc.sgst_paise,
            calc.igst_paise,
            calc.round_off_paise,
            calc.grand_total_paise,
            inv.paid_paise,
            duePaise,
            inv.notes || '',
            inv.legacy_id,
            now,
            now,
          );

        calc.lines.forEach((line, idx) => {
          conn
            .prepare(
              `INSERT INTO invoice_items (
                id, invoice_id, line_order, description, hsn_code, quantity_milli, unit,
                rate_paise, discount_bps, gst_rate_bps, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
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

        legacyToDesktopInvoice.set(inv.legacy_id, invId);
        invoicesImported++;
      }

      // 3. Append-only Ledger Entries (ordered chronologically)
      const sortedEntries = [...staged.dataset.ledger_entries].sort((a, b) =>
        a.entry_date.localeCompare(b.entry_date),
      );
      for (const entry of sortedEntries) {
        const key = `LEDGER_ENTRY:${entry.legacy_id}`;
        const analyzedItem = itemLookup.get(key);
        const action = params.resolutions[key] || analyzedItem?.recommended_action || 'IMPORT';
        if (action !== 'IMPORT' || entry.amount_paise <= 0) continue;

        const targetAcc = legacyToDesktopAccount.get(entry.account_legacy_id);
        if (!targetAcc) continue;

        const accRow = conn.prepare('SELECT current_balance_paise FROM accounts WHERE id = ?').get(targetAcc.id) as {
          current_balance_paise: number;
        };
        const delta = computeSignedBalanceDelta(targetAcc.type, entry.direction, entry.amount_paise);
        const nextBal = accRow.current_balance_paise + delta;

        conn
          .prepare(
            `INSERT INTO ledger_entries (
              id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
              running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
              entry_date, notes, source_device_id, legacy_android_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'android-migration', ?, ?)`,
          )
          .run(
            crypto.randomUUID(),
            nextSeq(),
            targetAcc.id,
            entry.entry_type,
            entry.direction,
            entry.amount_paise,
            delta,
            nextBal,
            entry.payment_mode || null,
            entry.reference_no || '',
            entry.invoice_legacy_id ? legacyToDesktopInvoice.get(entry.invoice_legacy_id) || null : null,
            entry.entry_date,
            entry.notes || 'Migrated from Android Khata',
            entry.legacy_id,
            now,
          );

        conn
          .prepare('UPDATE accounts SET current_balance_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
          .run(nextBal, now, targetAcc.id);
        entriesImported++;
      }

      const postTotals = conn
        .prepare(
          `SELECT
            COUNT(CASE WHEN account_type = 'CUSTOMER' THEN 1 END) AS customers,
            COUNT(CASE WHEN account_type = 'SUPPLIER' THEN 1 END) AS suppliers,
            COALESCE(SUM(CASE WHEN account_type = 'CUSTOMER' AND current_balance_paise > 0 THEN current_balance_paise ELSE 0 END), 0) AS total_receivable_paise,
            COALESCE(SUM(CASE WHEN account_type = 'SUPPLIER' AND current_balance_paise > 0 THEN current_balance_paise ELSE 0 END), 0) AS total_payable_paise
           FROM accounts`,
        )
        .get() as Record<string, number>;

      const commitSummary = {
        accounts_imported: accountsImported,
        accounts_merged: accountsMerged,
        invoices_imported: invoicesImported,
        entries_imported: entriesImported,
        safety_backup_filename: safetyBackup.filename,
        post_migration_totals: postTotals,
      };

      conn
        .prepare("UPDATE migration_runs SET status = 'COMMITTED', summary_json = ?, committed_at = ? WHERE id = ?")
        .run(JSON.stringify(commitSummary), now, staged.runId);

      this.db.appendChangeLog('MIGRATION', staged.runId, 'INSERT', commitSummary, 'android-migration');
      return commitSummary;
    });

    this.stagedRuns.delete(params.runId);
    this.events.broadcast('sync:reset', {
      reason: 'MIGRATION_COMMITTED',
      latest_cursor: this.db.getLatestCursor(),
      ts: new Date().toISOString(),
    });

    return summary;
  }
}
