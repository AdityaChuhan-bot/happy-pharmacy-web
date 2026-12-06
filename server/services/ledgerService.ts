import crypto from 'node:crypto';
import type { KhataDatabase } from '../db';
import type { SyncEventBus } from '../events';
import {
  calculateInvoiceTotals,
  computeSignedBalanceDelta,
  formatInvoiceNumber,
  getFinancialYear,
} from '../../src/shared/money';
import { normalizeIndianPhone } from '../../src/shared/migrationLogic';
import type {
  Account,
  AccountType,
  BusinessSettings,
  DashboardSummary,
  Invoice,
  InvoiceItem,
  InvoiceItemInput,
  LedgerDirection,
  LedgerEntry,
  LedgerEntryType,
  PaymentMode,
} from '../../src/shared/types';

export interface HttpError extends Error {
  status?: number;
  code?: string;
  details?: unknown;
}

function makeError(status: number, code: string, message: string, details?: unknown): HttpError {
  return Object.assign(new Error(message), { status, code, details });
}

export class LedgerService {
  constructor(
    private readonly db: KhataDatabase,
    private readonly events: SyncEventBus,
  ) {}

  private nextLedgerSeq(conn: KhataDatabase['raw']): number {
    const row = conn.prepare('SELECT COALESCE(MAX(seq_no), 0) AS s FROM ledger_entries').get() as { s: number };
    return row.s + 1;
  }

  public getSettings(): BusinessSettings {
    return this.db.raw.prepare('SELECT * FROM business_settings WHERE id = 1').get() as BusinessSettings;
  }

  public updateSettings(
    patch: Partial<BusinessSettings>,
    expectedVersion: number | undefined,
    sourceDeviceId: string,
  ): { settings: BusinessSettings; cursor: number } {
    const result = this.db.runImmediate((conn) => {
      const current = conn.prepare('SELECT * FROM business_settings WHERE id = 1').get() as BusinessSettings;
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw makeError(409, 'VERSION_CONFLICT', 'Business settings were updated on another device.', {
          server: current,
          expected_version: expectedVersion,
        });
      }

      const now = new Date().toISOString();
      const nextVersion = current.version + 1;
      const merged: BusinessSettings = {
        ...current,
        shop_name: String(patch.shop_name ?? current.shop_name).trim() || current.shop_name,
        tagline: String(patch.tagline ?? current.tagline).trim(),
        address: String(patch.address ?? current.address).trim(),
        city: String(patch.city ?? current.city).trim(),
        state: String(patch.state ?? current.state).trim(),
        state_code: String(patch.state_code ?? current.state_code).trim(),
        pincode: String(patch.pincode ?? current.pincode).trim(),
        phone: String(patch.phone ?? current.phone).trim(),
        email: String(patch.email ?? current.email).trim(),
        gstin: String(patch.gstin ?? current.gstin).trim().toUpperCase(),
        dl_number_1: String(patch.dl_number_1 ?? current.dl_number_1).trim(),
        dl_number_2: String(patch.dl_number_2 ?? current.dl_number_2).trim(),
        invoice_prefix: String(patch.invoice_prefix ?? current.invoice_prefix).trim().toUpperCase() || 'HP',
        fy_start_month: Number(patch.fy_start_month ?? current.fy_start_month) || 4,
        terms_text: String(patch.terms_text ?? current.terms_text),
        bank_name: String(patch.bank_name ?? current.bank_name).trim(),
        bank_account_no: String(patch.bank_account_no ?? current.bank_account_no).trim(),
        bank_ifsc: String(patch.bank_ifsc ?? current.bank_ifsc).trim().toUpperCase(),
        upi_id: String(patch.upi_id ?? current.upi_id).trim(),
        version: nextVersion,
        updated_at: now,
      };

      conn
        .prepare(
          `UPDATE business_settings SET
            shop_name = ?, tagline = ?, address = ?, city = ?, state = ?, state_code = ?,
            pincode = ?, phone = ?, email = ?, gstin = ?, dl_number_1 = ?, dl_number_2 = ?,
            invoice_prefix = ?, fy_start_month = ?, terms_text = ?, bank_name = ?,
            bank_account_no = ?, bank_ifsc = ?, upi_id = ?, version = ?, updated_at = ?
           WHERE id = 1`,
        )
        .run(
          merged.shop_name,
          merged.tagline,
          merged.address,
          merged.city,
          merged.state,
          merged.state_code,
          merged.pincode,
          merged.phone,
          merged.email,
          merged.gstin,
          merged.dl_number_1,
          merged.dl_number_2,
          merged.invoice_prefix,
          merged.fy_start_month,
          merged.terms_text,
          merged.bank_name,
          merged.bank_account_no,
          merged.bank_ifsc,
          merged.upi_id,
          merged.version,
          merged.updated_at,
        );

      const cursor = this.db.appendChangeLog('SETTINGS', '1', 'UPDATE', { settings: merged }, sourceDeviceId);
      return { settings: merged, cursor };
    });

    this.events.broadcast(
      'change',
      { cursor: result.cursor, entity_type: 'SETTINGS', entity_id: '1', operation: 'UPDATE', source_device_id: sourceDeviceId },
      result.cursor,
    );
    return result;
  }

  public listAccounts(filters?: {
    type?: AccountType;
    q?: string;
    dueOnly?: boolean;
    includeArchived?: boolean;
  }): Account[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.type) {
      clauses.push('account_type = ?');
      params.push(filters.type);
    }
    if (!filters?.includeArchived) {
      clauses.push('is_archived = 0');
    }
    if (filters?.dueOnly) {
      clauses.push('current_balance_paise > 0');
    }
    if (filters?.q && filters.q.trim()) {
      const like = `%${filters.q.trim()}%`;
      clauses.push('(name LIKE ? OR phone LIKE ? OR gstin LIKE ? OR address LIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.raw
      .prepare(`SELECT * FROM accounts ${where} ORDER BY current_balance_paise DESC, name ASC`)
      .all(...params) as Account[];
  }

  public getAccountById(id: string): Account | undefined {
    return this.db.raw.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Account | undefined;
  }

  public createAccount(
    input: {
      id?: string;
      account_type: AccountType;
      name: string;
      phone?: string;
      alt_phone?: string;
      address?: string;
      gstin?: string;
      notes?: string;
      opening_balance_paise?: number;
      legacy_android_id?: string | null;
    },
    sourceDeviceId: string,
  ): { account: Account; cursor: number } {
    if (input.account_type !== 'CUSTOMER' && input.account_type !== 'SUPPLIER') {
      throw makeError(400, 'INVALID_ACCOUNT_TYPE', 'Account type must be CUSTOMER or SUPPLIER.');
    }
    const name = String(input.name || '').trim();
    if (!name) {
      throw makeError(400, 'NAME_REQUIRED', 'Account name is required.');
    }
    const openingPaise = Math.round(Number(input.opening_balance_paise || 0));

    const result = this.db.runImmediate((conn) => {
      const id = input.id && input.id.trim() ? input.id.trim() : crypto.randomUUID();
      const now = new Date().toISOString();
      const todayIso = now.slice(0, 10);

      conn
        .prepare(
          `INSERT INTO accounts (
            id, account_type, name, phone, alt_phone, address, gstin, notes,
            opening_balance_paise, current_balance_paise, is_archived, version, legacy_android_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`,
        )
        .run(
          id,
          input.account_type,
          name,
          String(input.phone || '').trim(),
          String(input.alt_phone || '').trim(),
          String(input.address || '').trim(),
          String(input.gstin || '').trim().toUpperCase(),
          String(input.notes || '').trim(),
          openingPaise,
          openingPaise,
          input.legacy_android_id ?? null,
          now,
          now,
        );

      let openingEntryId: string | null = null;
      if (openingPaise !== 0) {
        const direction: LedgerDirection =
          input.account_type === 'CUSTOMER'
            ? openingPaise > 0
              ? 'DR'
              : 'CR'
            : openingPaise > 0
              ? 'CR'
              : 'DR';
        const seqNo = this.nextLedgerSeq(conn);
        openingEntryId = crypto.randomUUID();
        conn
          .prepare(
            `INSERT INTO ledger_entries (
              id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
              running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
              entry_date, notes, source_device_id, legacy_android_id, created_at
            ) VALUES (?, ?, ?, 'OPENING', ?, ?, ?, ?, NULL, 'OPENING', NULL, NULL, ?, 'Opening khata balance', ?, NULL, ?)`,
          )
          .run(
            openingEntryId,
            seqNo,
            id,
            direction,
            Math.abs(openingPaise),
            openingPaise,
            openingPaise,
            todayIso,
            sourceDeviceId,
            now,
          );
      }

      const account = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Account;
      const cursor = this.db.appendChangeLog(
        'ACCOUNT',
        id,
        'INSERT',
        { account, ...(openingEntryId ? { opening_entry_id: openingEntryId } : {}) },
        sourceDeviceId,
      );
      return { account, cursor };
    });

    this.events.broadcast(
      'change',
      {
        cursor: result.cursor,
        entity_type: 'ACCOUNT',
        entity_id: result.account.id,
        operation: 'INSERT',
        source_device_id: sourceDeviceId,
      },
      result.cursor,
    );
    return result;
  }

  public updateAccount(
    id: string,
    patch: {
      name?: string;
      phone?: string;
      alt_phone?: string;
      address?: string;
      gstin?: string;
      notes?: string;
      is_archived?: number;
    },
    expectedVersion: number | undefined,
    sourceDeviceId: string,
  ): { account: Account; cursor: number } {
    const result = this.db.runImmediate((conn) => {
      const current = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Account | undefined;
      if (!current) {
        throw makeError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
      }
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw makeError(409, 'VERSION_CONFLICT', 'Account was modified on another device.', {
          server: current,
          expected_version: expectedVersion,
        });
      }

      const name = String(patch.name ?? current.name).trim();
      if (!name) {
        throw makeError(400, 'NAME_REQUIRED', 'Account name cannot be empty.');
      }

      const now = new Date().toISOString();
      const nextVersion = current.version + 1;
      conn
        .prepare(
          `UPDATE accounts SET
            name = ?, phone = ?, alt_phone = ?, address = ?, gstin = ?, notes = ?,
            is_archived = ?, version = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          name,
          String(patch.phone ?? current.phone).trim(),
          String(patch.alt_phone ?? current.alt_phone).trim(),
          String(patch.address ?? current.address).trim(),
          String(patch.gstin ?? current.gstin).trim().toUpperCase(),
          String(patch.notes ?? current.notes).trim(),
          patch.is_archived !== undefined ? (patch.is_archived ? 1 : 0) : current.is_archived,
          nextVersion,
          now,
          id,
        );

      const updated = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Account;
      const cursor = this.db.appendChangeLog('ACCOUNT', id, 'UPDATE', { account: updated }, sourceDeviceId);
      return { account: updated, cursor };
    });

    this.events.broadcast(
      'change',
      {
        cursor: result.cursor,
        entity_type: 'ACCOUNT',
        entity_id: id,
        operation: 'UPDATE',
        source_device_id: sourceDeviceId,
      },
      result.cursor,
    );
    return result;
  }

  public getAccountLedger(accountId: string, options?: { from?: string; to?: string }): LedgerEntry[] {
    const clauses = ['le.account_id = ?'];
    const params: unknown[] = [accountId];
    if (options?.from) {
      clauses.push('le.entry_date >= ?');
      params.push(options.from);
    }
    if (options?.to) {
      clauses.push('le.entry_date <= ?');
      params.push(options.to);
    }

    const rows = this.db.raw
      .prepare(
        `SELECT le.*, i.invoice_number,
          EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id) AS is_reversed_flag
         FROM ledger_entries le
         LEFT JOIN invoices i ON i.id = le.invoice_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY le.seq_no DESC`,
      )
      .all(...params) as Array<LedgerEntry & { is_reversed_flag: number }>;

    return rows.map(({ is_reversed_flag, ...rest }) => ({
      ...rest,
      is_reversed: Boolean(is_reversed_flag),
    }));
  }

  /**
   * Append-only ledger write + atomic balance & invoice paid update inside BEGIN IMMEDIATE.
   */
  public createLedgerEntry(
    input: {
      id?: string;
      account_id: string;
      entry_type: Exclude<LedgerEntryType, 'REVERSAL' | 'OPENING'>;
      direction: LedgerDirection;
      amount_paise: number;
      payment_mode?: PaymentMode | null;
      reference_no?: string;
      invoice_id?: string | null;
      entry_date?: string;
      notes?: string;
      legacy_android_id?: string | null;
    },
    sourceDeviceId: string,
  ): { entry: LedgerEntry; account: Account; cursor: number } {
    const amountPaise = Math.round(Number(input.amount_paise));
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw makeError(400, 'INVALID_AMOUNT', 'Transaction amount must be greater than zero.');
    }
    if (input.direction !== 'DR' && input.direction !== 'CR') {
      throw makeError(400, 'INVALID_DIRECTION', 'Direction must be DR or CR.');
    }

    const result = this.db.runImmediate((conn) => {
      const account = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(input.account_id) as Account | undefined;
      if (!account) {
        throw makeError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
      }

      const delta = computeSignedBalanceDelta(account.account_type, input.direction, amountPaise);
      const nextBalance = account.current_balance_paise + delta;
      const now = new Date().toISOString();
      const entryDate = input.entry_date && /^\d{4}-\d{2}-\d{2}$/.test(input.entry_date)
        ? input.entry_date
        : now.slice(0, 10);
      const entryId = input.id && input.id.trim() ? input.id.trim() : crypto.randomUUID();
      const seqNo = this.nextLedgerSeq(conn);

      if (input.invoice_id) {
        const inv = conn.prepare('SELECT * FROM invoices WHERE id = ?').get(input.invoice_id) as Invoice | undefined;
        if (!inv) {
          throw makeError(404, 'INVOICE_NOT_FOUND', 'Linked invoice does not exist.');
        }
        if (inv.account_id !== account.id) {
          throw makeError(400, 'INVOICE_ACCOUNT_MISMATCH', 'Linked invoice belongs to a different account.');
        }
        if (input.entry_type === 'PAYMENT') {
          const newPaid = inv.paid_paise + amountPaise;
          const newDue = Math.max(0, inv.grand_total_paise - newPaid);
          conn
            .prepare('UPDATE invoices SET paid_paise = ?, balance_due_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
            .run(newPaid, newDue, now, inv.id);
        }
      }

      conn
        .prepare(
          `INSERT INTO ledger_entries (
            id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
            running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
            entry_date, notes, source_device_id, legacy_android_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        )
        .run(
          entryId,
          seqNo,
          account.id,
          input.entry_type,
          input.direction,
          amountPaise,
          delta,
          nextBalance,
          input.payment_mode || null,
          String(input.reference_no || '').trim(),
          input.invoice_id || null,
          entryDate,
          String(input.notes || '').trim(),
          sourceDeviceId,
          input.legacy_android_id ?? null,
          now,
        );

      conn
        .prepare('UPDATE accounts SET current_balance_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(nextBalance, now, account.id);

      const entry = conn.prepare('SELECT * FROM ledger_entries WHERE id = ?').get(entryId) as LedgerEntry;
      const updatedAccount = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(account.id) as Account;
      const cursor = this.db.appendChangeLog(
        'LEDGER_ENTRY',
        entryId,
        'INSERT',
        { entry, account: updatedAccount },
        sourceDeviceId,
      );
      return { entry, account: updatedAccount, cursor };
    });

    this.events.broadcast(
      'change',
      {
        cursor: result.cursor,
        entity_type: 'LEDGER_ENTRY',
        entity_id: result.entry.id,
        account_id: result.account.id,
        operation: 'INSERT',
        source_device_id: sourceDeviceId,
      },
      result.cursor,
    );
    return result;
  }

  /**
   * Append-only reversal: never deletes or edits the original ledger row.
   */
  public reverseLedgerEntry(
    entryId: string,
    reason: string,
    sourceDeviceId: string,
    customReversalId?: string,
  ): { reversal: LedgerEntry; account: Account; cursor: number } {
    const cleanReason = String(reason || '').trim() || 'Entry reversed by operator';
    const result = this.db.runImmediate((conn) => {
      const original = conn.prepare('SELECT * FROM ledger_entries WHERE id = ?').get(entryId) as
        | LedgerEntry
        | undefined;
      if (!original) {
        throw makeError(404, 'ENTRY_NOT_FOUND', 'Ledger entry not found.');
      }
      if (original.entry_type === 'REVERSAL') {
        throw makeError(400, 'CANNOT_REVERSE_REVERSAL', 'A reversal entry cannot be reversed again.');
      }
      const alreadyReversed = conn
        .prepare('SELECT id FROM ledger_entries WHERE reverses_entry_id = ?')
        .get(entryId);
      if (alreadyReversed) {
        throw makeError(409, 'ALREADY_REVERSED', 'This ledger entry has already been reversed.');
      }

      const account = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(original.account_id) as Account;
      const reverseDir: LedgerDirection = original.direction === 'DR' ? 'CR' : 'DR';
      const reverseDelta = -original.signed_delta_paise;
      const nextBalance = account.current_balance_paise + reverseDelta;
      const now = new Date().toISOString();
      const reversalId = customReversalId && customReversalId.trim() ? customReversalId.trim() : crypto.randomUUID();
      const seqNo = this.nextLedgerSeq(conn);

      if (original.invoice_id && original.entry_type === 'PAYMENT') {
        const inv = conn.prepare('SELECT * FROM invoices WHERE id = ?').get(original.invoice_id) as Invoice | undefined;
        if (inv) {
          const newPaid = Math.max(0, inv.paid_paise - original.amount_paise);
          const newDue = Math.max(0, inv.grand_total_paise - newPaid);
          conn
            .prepare('UPDATE invoices SET paid_paise = ?, balance_due_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
            .run(newPaid, newDue, now, inv.id);
        }
      }

      conn
        .prepare(
          `INSERT INTO ledger_entries (
            id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
            running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
            entry_date, notes, source_device_id, legacy_android_id, created_at
          ) VALUES (?, ?, ?, 'REVERSAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          reversalId,
          seqNo,
          account.id,
          reverseDir,
          original.amount_paise,
          reverseDelta,
          nextBalance,
          original.payment_mode,
          original.reference_no ? `REV-${original.reference_no}` : 'REVERSAL',
          original.invoice_id,
          original.id,
          now.slice(0, 10),
          `Reversal of #${original.seq_no}: ${cleanReason}`,
          sourceDeviceId,
          now,
        );

      conn
        .prepare('UPDATE accounts SET current_balance_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(nextBalance, now, account.id);

      const reversal = conn.prepare('SELECT * FROM ledger_entries WHERE id = ?').get(reversalId) as LedgerEntry;
      const updatedAccount = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(account.id) as Account;
      const cursor = this.db.appendChangeLog(
        'LEDGER_ENTRY',
        reversalId,
        'REVERSAL',
        { reversal, reversed_entry_id: original.id, account: updatedAccount },
        sourceDeviceId,
      );
      return { reversal, account: updatedAccount, cursor };
    });

    this.events.broadcast(
      'change',
      {
        cursor: result.cursor,
        entity_type: 'LEDGER_ENTRY',
        entity_id: result.reversal.id,
        account_id: result.account.id,
        operation: 'REVERSAL',
        source_device_id: sourceDeviceId,
      },
      result.cursor,
    );
    return result;
  }

  /**
   * Centrally allocates sequential GST invoice number, stores invoice + items + ledger entry (+ optional immediate payment)
   * atomically inside BEGIN IMMEDIATE. Optionally creates (or auto-picks by phone) a new customer account in the same transaction.
   */
  public createInvoice(
    input: {
      id?: string;
      ledger_entry_id?: string | null;
      legacy_android_id?: string | null;
      account_id?: string;
      new_customer?: {
        name: string;
        phone?: string;
        alt_phone?: string;
        address?: string;
        gstin?: string;
        notes?: string;
      };
      invoice_date?: string;
      due_date?: string | null;
      place_of_supply?: string;
      is_interstate?: boolean;
      provisional_number?: string | null;
      items: InvoiceItemInput[];
      paid_paise?: number;
      mark_paid_in_full?: boolean;
      payment_mode?: PaymentMode;
      payment_reference?: string;
      notes?: string;
    },
    sourceDeviceId: string,
  ): { invoice: Invoice; account: Account; customer_created: boolean; cursor: number } {
    const calc = calculateInvoiceTotals(input.items, Boolean(input.is_interstate), true);
    const paidPaise = input.mark_paid_in_full
      ? calc.grand_total_paise
      : Math.max(0, Math.round(Number(input.paid_paise || 0)));
    if (paidPaise > calc.grand_total_paise) {
      throw makeError(400, 'OVERPAYMENT', 'Immediate payment cannot exceed the invoice grand total.');
    }

    const rawAccountId = String(input.account_id || '').trim();
    const inlineCustomer = input.new_customer;
    if (!rawAccountId && !String(inlineCustomer?.name || '').trim()) {
      throw makeError(
        400,
        'CUSTOMER_REQUIRED',
        'Select an existing customer or enter a new customer name.',
      );
    }

    const result = this.db.runImmediate((conn) => {
      const now = new Date().toISOString();
      let account: Account | undefined;
      let customerCreated = false;
      let createdAccountCursor: number | null = null;

      if (rawAccountId) {
        account = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(rawAccountId) as Account | undefined;
        if (!account) {
          throw makeError(404, 'ACCOUNT_NOT_FOUND', 'Customer account not found.');
        }
      } else if (inlineCustomer) {
        const cleanName = String(inlineCustomer.name || '').trim();
        if (!cleanName) {
          throw makeError(400, 'NAME_REQUIRED', 'Customer name is required.');
        }
        const cleanPhone = String(inlineCustomer.phone || '').trim();
        const normPhone = normalizeIndianPhone(cleanPhone);

        if (normPhone.length === 10) {
          const activeCustomers = conn
            .prepare("SELECT * FROM accounts WHERE account_type = 'CUSTOMER' AND is_archived = 0")
            .all() as Account[];
          account = activeCustomers.find((c) => normalizeIndianPhone(c.phone) === normPhone);
        }

        if (!account) {
          const newAccountId = crypto.randomUUID();
          conn
            .prepare(
              `INSERT INTO accounts (
                id, account_type, name, phone, alt_phone, address, gstin, notes,
                opening_balance_paise, current_balance_paise, is_archived, version, legacy_android_id, created_at, updated_at
              ) VALUES (?, 'CUSTOMER', ?, ?, ?, ?, ?, ?, 0, 0, 0, 1, NULL, ?, ?)`,
            )
            .run(
              newAccountId,
              cleanName,
              cleanPhone,
              String(inlineCustomer.alt_phone || '').trim(),
              String(inlineCustomer.address || '').trim(),
              String(inlineCustomer.gstin || '').trim().toUpperCase(),
              String(inlineCustomer.notes || '').trim(),
              now,
              now,
            );

          account = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(newAccountId) as Account;
          createdAccountCursor = this.db.appendChangeLog(
            'ACCOUNT',
            newAccountId,
            'INSERT',
            { account },
            sourceDeviceId,
          );
          customerCreated = true;
        }
      }

      if (!account) {
        throw makeError(404, 'ACCOUNT_NOT_FOUND', 'Customer account not found.');
      }

      const settings = conn.prepare('SELECT * FROM business_settings WHERE id = 1').get() as BusinessSettings;
      const invoiceDate =
        input.invoice_date && /^\d{4}-\d{2}-\d{2}$/.test(input.invoice_date)
          ? input.invoice_date
          : now.slice(0, 10);
      const fy = getFinancialYear(invoiceDate, settings.fy_start_month || 4);

      const seqRow = conn
        .prepare('SELECT last_number, prefix FROM invoice_sequences WHERE financial_year = ?')
        .get(fy) as { last_number: number; prefix: string } | undefined;

      const nextSeq = (seqRow?.last_number || 0) + 1;
      const prefix = settings.invoice_prefix || seqRow?.prefix || 'HP';
      conn
        .prepare(
          `INSERT INTO invoice_sequences (financial_year, prefix, last_number, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(financial_year) DO UPDATE SET last_number = excluded.last_number, prefix = excluded.prefix, updated_at = excluded.updated_at`,
        )
        .run(fy, prefix, nextSeq, now);

      const invoiceNumber = formatInvoiceNumber(prefix, fy, nextSeq);
      const invoiceId = input.id && input.id.trim() ? input.id.trim() : crypto.randomUUID();
      const balanceDuePaise = calc.grand_total_paise - paidPaise;
      const placeOfSupply =
        String(input.place_of_supply || '').trim() ||
        (settings.state ? `${settings.state}${settings.state_code ? ` (${settings.state_code})` : ''}` : '');

      conn
        .prepare(
          `INSERT INTO invoices (
            id, invoice_number, provisional_number, status, account_id, invoice_date, due_date,
            place_of_supply, is_interstate, subtotal_paise, discount_paise, cgst_paise, sgst_paise,
            igst_paise, round_off_paise, grand_total_paise, paid_paise, balance_due_paise,
            notes, source_device_id, version, legacy_android_id, created_at, updated_at
          ) VALUES (?, ?, ?, 'FINALIZED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          invoiceId,
          invoiceNumber,
          input.provisional_number || null,
          account.id,
          invoiceDate,
          input.due_date || null,
          placeOfSupply,
          input.is_interstate ? 1 : 0,
          calc.subtotal_paise,
          calc.discount_paise,
          calc.cgst_paise,
          calc.sgst_paise,
          calc.igst_paise,
          calc.round_off_paise,
          calc.grand_total_paise,
          paidPaise,
          balanceDuePaise,
          String(input.notes || '').trim(),
          sourceDeviceId,
          input.legacy_android_id ?? null,
          now,
          now,
        );

      const insertItem = conn.prepare(
        `INSERT INTO invoice_items (
          id, invoice_id, line_order, description, hsn_code, quantity_milli, unit,
          rate_paise, discount_bps, gst_rate_bps, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      calc.lines.forEach((line, idx) => {
        insertItem.run(
          crypto.randomUUID(),
          invoiceId,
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

      // Post append-only INVOICE ledger entry
      let runningBal = account.current_balance_paise;
      const invoiceDirection: LedgerDirection = account.account_type === 'CUSTOMER' ? 'DR' : 'CR';
      const invDelta = computeSignedBalanceDelta(account.account_type, invoiceDirection, calc.grand_total_paise);
      runningBal += invDelta;

      conn
        .prepare(
          `INSERT INTO ledger_entries (
            id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
            running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
            entry_date, notes, source_device_id, legacy_android_id, created_at
          ) VALUES (?, ?, ?, 'INVOICE', ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
        )
        .run(
          input.ledger_entry_id && input.ledger_entry_id.trim() ? input.ledger_entry_id.trim() : crypto.randomUUID(),
          this.nextLedgerSeq(conn),
          account.id,
          invoiceDirection,
          calc.grand_total_paise,
          invDelta,
          runningBal,
          invoiceNumber,
          invoiceId,
          invoiceDate,
          `GST Invoice ${invoiceNumber}`,
          sourceDeviceId,
          now,
        );

      // Optional immediate partial/full payment
      if (paidPaise > 0) {
        const payDir: LedgerDirection = account.account_type === 'CUSTOMER' ? 'CR' : 'DR';
        const payDelta = computeSignedBalanceDelta(account.account_type, payDir, paidPaise);
        runningBal += payDelta;

        conn
          .prepare(
            `INSERT INTO ledger_entries (
              id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
              running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
              entry_date, notes, source_device_id, legacy_android_id, created_at
            ) VALUES (?, ?, ?, 'PAYMENT', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
          )
          .run(
            crypto.randomUUID(),
            this.nextLedgerSeq(conn),
            account.id,
            payDir,
            paidPaise,
            payDelta,
            runningBal,
            input.payment_mode || 'CASH',
            String(input.payment_reference || '').trim() || `RCPT-${nextSeq}`,
            invoiceId,
            invoiceDate,
            `Payment received with ${invoiceNumber}`,
            sourceDeviceId,
            now,
          );
      }

      conn
        .prepare('UPDATE accounts SET current_balance_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(runningBal, now, account.id);

      const invoice = this.hydrateInvoice(conn, invoiceId)!;
      const updatedAccount = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(account.id) as Account;
      const cursor = this.db.appendChangeLog(
        'INVOICE',
        invoiceId,
        'INSERT',
        { invoice, account: updatedAccount },
        sourceDeviceId,
      );
      return {
        invoice,
        account: updatedAccount,
        customer_created: customerCreated,
        created_account_cursor: createdAccountCursor,
        cursor,
      };
    });

    if (result.customer_created && result.created_account_cursor !== null) {
      this.events.broadcast(
        'change',
        {
          cursor: result.created_account_cursor,
          entity_type: 'ACCOUNT',
          entity_id: result.account.id,
          operation: 'INSERT',
          source_device_id: sourceDeviceId,
        },
        result.created_account_cursor,
      );
    }

    this.events.broadcast(
      'change',
      {
        cursor: result.cursor,
        entity_type: 'INVOICE',
        entity_id: result.invoice.id,
        invoice_number: result.invoice.invoice_number,
        account_id: result.account.id,
        operation: 'INSERT',
        source_device_id: sourceDeviceId,
      },
      result.cursor,
    );
    return {
      invoice: result.invoice,
      account: result.account,
      customer_created: result.customer_created,
      cursor: result.cursor,
    };
  }

  public cancelInvoice(invoiceId: string, reason: string, sourceDeviceId: string): { invoice: Invoice; cursor: number } {
    const cleanReason = String(reason || '').trim() || 'Invoice cancelled by operator';
    const result = this.db.runImmediate((conn) => {
      const inv = conn.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as Invoice | undefined;
      if (!inv) {
        throw makeError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
      }
      if (inv.status === 'CANCELLED') {
        throw makeError(409, 'ALREADY_CANCELLED', 'Invoice is already cancelled.');
      }

      const account = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(inv.account_id) as Account;
      const invLedger = conn
        .prepare("SELECT * FROM ledger_entries WHERE invoice_id = ? AND entry_type = 'INVOICE'")
        .get(invoiceId) as LedgerEntry | undefined;

      const now = new Date().toISOString();
      let runningBal = account.current_balance_paise;

      if (invLedger) {
        const alreadyRev = conn
          .prepare('SELECT id FROM ledger_entries WHERE reverses_entry_id = ?')
          .get(invLedger.id);
        if (!alreadyRev) {
          const revDelta = -invLedger.signed_delta_paise;
          runningBal += revDelta;
          conn
            .prepare(
              `INSERT INTO ledger_entries (
                id, seq_no, account_id, entry_type, direction, amount_paise, signed_delta_paise,
                running_balance_paise, payment_mode, reference_no, invoice_id, reverses_entry_id,
                entry_date, notes, source_device_id, legacy_android_id, created_at
              ) VALUES (?, ?, ?, 'REVERSAL', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?)`,
            )
            .run(
              crypto.randomUUID(),
              this.nextLedgerSeq(conn),
              account.id,
              invLedger.direction === 'DR' ? 'CR' : 'DR',
              invLedger.amount_paise,
              revDelta,
              runningBal,
              `CANCEL-${inv.invoice_number}`,
              inv.id,
              invLedger.id,
              now.slice(0, 10),
              `Cancelled ${inv.invoice_number}: ${cleanReason}`,
              sourceDeviceId,
              now,
            );
        }
      }

      conn
        .prepare("UPDATE invoices SET status = 'CANCELLED', balance_due_paise = 0, version = version + 1, updated_at = ? WHERE id = ?")
        .run(now, inv.id);
      conn
        .prepare('UPDATE accounts SET current_balance_paise = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(runningBal, now, account.id);

      const updatedInv = this.hydrateInvoice(conn, inv.id)!;
      const updatedAccount = conn.prepare('SELECT * FROM accounts WHERE id = ?').get(account.id) as Account;
      const cursor = this.db.appendChangeLog(
        'INVOICE',
        inv.id,
        'REVERSAL',
        { invoice: updatedInv, account: updatedAccount },
        sourceDeviceId,
      );
      return { invoice: updatedInv, account: updatedAccount, cursor };
    });

    this.events.broadcast(
      'change',
      {
        cursor: result.cursor,
        entity_type: 'INVOICE',
        entity_id: invoiceId,
        account_id: result.account.id,
        operation: 'REVERSAL',
        source_device_id: sourceDeviceId,
      },
      result.cursor,
    );
    return { invoice: result.invoice, cursor: result.cursor };
  }

  private hydrateInvoice(conn: KhataDatabase['raw'], invoiceId: string): Invoice | undefined {
    const inv = conn
      .prepare(
        `SELECT i.*, a.name AS account_name, a.phone AS account_phone, a.address AS account_address, a.gstin AS account_gstin
         FROM invoices i
         JOIN accounts a ON a.id = i.account_id
         WHERE i.id = ?`,
      )
      .get(invoiceId) as Invoice | undefined;
    if (!inv) return undefined;
    const items = conn
      .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY line_order ASC')
      .all(invoiceId) as InvoiceItem[];
    return { ...inv, items };
  }

  public getInvoiceById(invoiceId: string): Invoice | undefined {
    return this.hydrateInvoice(this.db.raw, invoiceId);
  }

  public listInvoices(filters?: {
    accountId?: string;
    status?: string;
    q?: string;
    from?: string;
    to?: string;
  }): Invoice[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.accountId) {
      clauses.push('i.account_id = ?');
      params.push(filters.accountId);
    }
    if (filters?.status && filters.status !== 'ALL') {
      clauses.push('i.status = ?');
      params.push(filters.status);
    }
    if (filters?.from) {
      clauses.push('i.invoice_date >= ?');
      params.push(filters.from);
    }
    if (filters?.to) {
      clauses.push('i.invoice_date <= ?');
      params.push(filters.to);
    }
    if (filters?.q && filters.q.trim()) {
      const like = `%${filters.q.trim()}%`;
      clauses.push('(i.invoice_number LIKE ? OR a.name LIKE ? OR a.phone LIKE ?)');
      params.push(like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.raw
      .prepare(
        `SELECT i.*, a.name AS account_name, a.phone AS account_phone
         FROM invoices i
         JOIN accounts a ON a.id = i.account_id
         ${where}
         ORDER BY i.invoice_date DESC, i.created_at DESC`,
      )
      .all(...params) as Invoice[];
  }

  public getDashboardSummary(): DashboardSummary {
    const today = new Date().toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 7)}-01`;

    const totals = this.db.raw
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN account_type = 'CUSTOMER' AND current_balance_paise > 0 THEN current_balance_paise ELSE 0 END), 0) AS total_receivable,
          COALESCE(SUM(CASE WHEN account_type = 'SUPPLIER' AND current_balance_paise > 0 THEN current_balance_paise ELSE 0 END), 0) AS total_payable,
          COUNT(CASE WHEN account_type = 'CUSTOMER' AND is_archived = 0 THEN 1 END) AS customer_count,
          COUNT(CASE WHEN account_type = 'SUPPLIER' AND is_archived = 0 THEN 1 END) AS supplier_count,
          COUNT(CASE WHEN account_type = 'CUSTOMER' AND current_balance_paise > 0 AND is_archived = 0 THEN 1 END) AS overdue_customers
         FROM accounts`,
      )
      .get() as {
      total_receivable: number;
      total_payable: number;
      customer_count: number;
      supplier_count: number;
      overdue_customers: number;
    };

    const todayCol = this.db.raw
      .prepare(
        `SELECT COALESCE(SUM(le.amount_paise), 0) AS total
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         WHERE a.account_type = 'CUSTOMER' AND le.entry_type = 'PAYMENT' AND le.entry_date = ?
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)`,
      )
      .get(today) as { total: number };

    const invStats = this.db.raw
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN invoice_date = ? THEN grand_total_paise ELSE 0 END), 0) AS today_billed,
          COALESCE(SUM(CASE WHEN invoice_date >= ? THEN grand_total_paise ELSE 0 END), 0) AS month_billed,
          COALESCE(SUM(CASE WHEN invoice_date >= ? THEN (cgst_paise + sgst_paise + igst_paise) ELSE 0 END), 0) AS month_gst,
          COUNT(CASE WHEN invoice_date >= ? THEN 1 END) AS inv_month_count
         FROM invoices
         WHERE status = 'FINALIZED'`,
      )
      .get(today, monthStart, monthStart, monthStart) as {
      today_billed: number;
      month_billed: number;
      month_gst: number;
      inv_month_count: number;
    };

    const recentEntries = this.db.raw
      .prepare(
        `SELECT le.*, a.name AS account_name, a.account_type, i.invoice_number
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         LEFT JOIN invoices i ON i.id = le.invoice_id
         ORDER BY le.seq_no DESC
         LIMIT 12`,
      )
      .all() as LedgerEntry[];

    const topDueCustomers = this.db.raw
      .prepare(
        `SELECT * FROM accounts
         WHERE account_type = 'CUSTOMER' AND is_archived = 0 AND current_balance_paise > 0
         ORDER BY current_balance_paise DESC
         LIMIT 6`,
      )
      .all() as Account[];

    const topDueSuppliers = this.db.raw
      .prepare(
        `SELECT * FROM accounts
         WHERE account_type = 'SUPPLIER' AND is_archived = 0 AND current_balance_paise > 0
         ORDER BY current_balance_paise DESC
         LIMIT 6`,
      )
      .all() as Account[];

    const paymentModeBreakdown = this.db.raw
      .prepare(
        `SELECT COALESCE(le.payment_mode, 'OTHER') AS mode,
                COALESCE(SUM(le.amount_paise), 0) AS total_paise,
                COUNT(*) AS count
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         WHERE a.account_type = 'CUSTOMER' AND le.entry_type = 'PAYMENT' AND le.entry_date >= ?
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
         GROUP BY COALESCE(le.payment_mode, 'OTHER')
         ORDER BY total_paise DESC`,
      )
      .all(monthStart) as Array<{ mode: string; total_paise: number; count: number }>;

    return {
      total_receivable_paise: totals.total_receivable,
      total_payable_paise: totals.total_payable,
      today_collections_paise: todayCol.total,
      today_billed_paise: invStats.today_billed,
      month_billed_paise: invStats.month_billed,
      month_gst_paise: invStats.month_gst,
      customer_count: totals.customer_count,
      supplier_count: totals.supplier_count,
      overdue_customers_count: totals.overdue_customers,
      invoice_count_month: invStats.inv_month_count,
      recent_entries: recentEntries,
      top_due_customers: topDueCustomers,
      top_due_suppliers: topDueSuppliers,
      payment_mode_breakdown: paymentModeBreakdown,
    };
  }

  public getFinancialReports(from: string, to: string) {
    const gstSummary = this.db.raw
      .prepare(
        `SELECT
          COUNT(*) AS invoice_count,
          COALESCE(SUM(subtotal_paise - discount_paise), 0) AS taxable_paise,
          COALESCE(SUM(cgst_paise), 0) AS cgst_paise,
          COALESCE(SUM(sgst_paise), 0) AS sgst_paise,
          COALESCE(SUM(igst_paise), 0) AS igst_paise,
          COALESCE(SUM(grand_total_paise), 0) AS grand_total_paise,
          COALESCE(SUM(paid_paise), 0) AS paid_paise,
          COALESCE(SUM(balance_due_paise), 0) AS balance_due_paise
         FROM invoices
         WHERE status = 'FINALIZED' AND invoice_date >= ? AND invoice_date <= ?`,
      )
      .get(from, to) as Record<string, number>;

    const customerCollections = this.db.raw
      .prepare(
        `SELECT COALESCE(le.payment_mode, 'OTHER') AS mode,
                COALESCE(SUM(le.amount_paise), 0) AS total_paise,
                COUNT(*) AS count
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         WHERE a.account_type = 'CUSTOMER' AND le.entry_type = 'PAYMENT'
           AND le.entry_date >= ? AND le.entry_date <= ?
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
         GROUP BY COALESCE(le.payment_mode, 'OTHER')`,
      )
      .all(from, to) as Array<{ mode: string; total_paise: number; count: number }>;

    const supplierPayments = this.db.raw
      .prepare(
        `SELECT COALESCE(le.payment_mode, 'OTHER') AS mode,
                COALESCE(SUM(le.amount_paise), 0) AS total_paise,
                COUNT(*) AS count
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         WHERE a.account_type = 'SUPPLIER' AND le.entry_type = 'PAYMENT'
           AND le.entry_date >= ? AND le.entry_date <= ?
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
         GROUP BY COALESCE(le.payment_mode, 'OTHER')`,
      )
      .all(from, to) as Array<{ mode: string; total_paise: number; count: number }>;

    const outstandingCustomers = this.listAccounts({ type: 'CUSTOMER', dueOnly: true });
    const outstandingSuppliers = this.listAccounts({ type: 'SUPPLIER', dueOnly: true });

    const integrity = this.verifyLedgerBalances();

    return {
      range: { from, to },
      gst_summary: gstSummary,
      customer_collections: customerCollections,
      supplier_payments: supplierPayments,
      outstanding_customers: outstandingCustomers,
      outstanding_suppliers: outstandingSuppliers,
      ledger_integrity: integrity,
    };
  }

  public getAccountStatement(accountId: string, from: string, to: string) {
    const account = this.getAccountById(accountId);
    if (!account) {
      throw makeError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }

    const openingRow = this.db.raw
      .prepare(
        `SELECT COALESCE(SUM(signed_delta_paise), 0) AS prior_delta
         FROM ledger_entries
         WHERE account_id = ? AND entry_date < ?`,
      )
      .get(accountId, from) as { prior_delta: number };

    const entries = this.db.raw
      .prepare(
        `SELECT le.*, i.invoice_number
         FROM ledger_entries le
         LEFT JOIN invoices i ON i.id = le.invoice_id
         WHERE le.account_id = ? AND le.entry_date >= ? AND le.entry_date <= ?
         ORDER BY le.entry_date ASC, le.seq_no ASC`,
      )
      .all(accountId, from, to) as LedgerEntry[];

    let totalDebit = 0;
    let totalCredit = 0;
    for (const e of entries) {
      if (e.direction === 'DR') totalDebit += e.amount_paise;
      else totalCredit += e.amount_paise;
    }

    const openingBalance = openingRow.prior_delta;
    const closingBalance =
      entries.length > 0 ? entries[entries.length - 1].running_balance_paise : openingBalance;

    return {
      account,
      settings: this.getSettings(),
      from,
      to,
      opening_balance_paise: openingBalance,
      total_debit_paise: totalDebit,
      total_credit_paise: totalCredit,
      closing_balance_paise: closingBalance,
      entries,
    };
  }

  /**
   * Verifies SQLite PRAGMA integrity_check and guarantees every account's current_balance_paise
   * equals the exact sum of its append-only ledger_entries.
   */
  public verifyLedgerBalances(targetDb?: KhataDatabase['raw']): {
    sqlite_ok: boolean;
    balances_ok: boolean;
    mismatches: Array<{ account_id: string; name: string; stored_paise: number; sum_paise: number }>;
  } {
    const conn = targetDb || this.db.raw;
    const checkRow = conn.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    const sqliteOk = checkRow.integrity_check === 'ok';

    const rows = conn
      .prepare(
        `SELECT a.id AS account_id, a.name, a.current_balance_paise AS stored_paise,
                COALESCE(SUM(le.signed_delta_paise), 0) AS sum_paise
         FROM accounts a
         LEFT JOIN ledger_entries le ON le.account_id = a.id
         GROUP BY a.id
         HAVING a.current_balance_paise != COALESCE(SUM(le.signed_delta_paise), 0)`,
      )
      .all() as Array<{ account_id: string; name: string; stored_paise: number; sum_paise: number }>;

    return {
      sqlite_ok: sqliteOk,
      balances_ok: rows.length === 0,
      mismatches: rows,
    };
  }
}
