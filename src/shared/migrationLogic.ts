import type { AccountType, LedgerDirection, LedgerEntryType, MigrationConflictItem, PaymentMode } from './types';
import { computeSignedBalanceDelta } from './money';

export interface LegacyAccountRecord {
  legacy_id: string;
  account_type: AccountType;
  name: string;
  phone: string;
  address: string;
  gstin: string;
  notes: string;
  opening_balance_paise: number;
  reported_balance_paise?: number | null;
}

export interface LegacyInvoiceItemRecord {
  description: string;
  hsn_code: string;
  quantity: number;
  unit: string;
  rate_paise: number;
  discount_bps: number;
  gst_rate_bps: number;
}

export interface LegacyInvoiceRecord {
  legacy_id: string;
  invoice_number: string;
  account_legacy_id: string;
  invoice_date: string;
  due_date?: string | null;
  is_interstate?: boolean;
  grand_total_paise: number;
  paid_paise: number;
  notes?: string;
  items: LegacyInvoiceItemRecord[];
}

export interface LegacyLedgerEntryRecord {
  legacy_id: string;
  account_legacy_id: string;
  entry_type: LedgerEntryType;
  direction: LedgerDirection;
  amount_paise: number;
  payment_mode?: PaymentMode | null;
  reference_no?: string;
  invoice_legacy_id?: string | null;
  entry_date: string;
  notes?: string;
}

export interface LegacyDataset {
  accounts: LegacyAccountRecord[];
  invoices: LegacyInvoiceRecord[];
  ledger_entries: LegacyLedgerEntryRecord[];
}

export interface ExistingSnapshot {
  accounts: Array<{
    id: string;
    account_type: AccountType;
    name: string;
    phone: string;
    legacy_android_id: string | null;
  }>;
  invoices: Array<{
    id: string;
    invoice_number: string;
    grand_total_paise: number;
    legacy_android_id: string | null;
  }>;
  ledger_entries: Array<{
    id: string;
    legacy_android_id: string | null;
  }>;
}

export function normalizeIndianPhone(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

export function analyzeLegacyDataset(
  dataset: LegacyDataset,
  existing: ExistingSnapshot,
): {
  items: MigrationConflictItem[];
  counts: {
    accounts_total: number;
    accounts_new: number;
    accounts_duplicate: number;
    invoices_total: number;
    invoices_new: number;
    invoices_duplicate: number;
    ledger_entries_total: number;
    ledger_entries_new: number;
    ledger_entries_duplicate: number;
    conflicts_count: number;
  };
  totals: {
    imported_receivable_paise: number;
    imported_payable_paise: number;
    balance_discrepancies: Array<{
      account_name: string;
      reported_balance_paise: number;
      computed_balance_paise: number;
    }>;
  };
} {
  const items: MigrationConflictItem[] = [];
  const existingByLegacyAccount = new Map(
    existing.accounts.filter((a) => a.legacy_android_id).map((a) => [a.legacy_android_id!, a]),
  );
  const existingByPhone = new Map<string, (typeof existing.accounts)[number]>();
  for (const acc of existing.accounts) {
    const norm = normalizeIndianPhone(acc.phone);
    if (norm.length >= 10) {
      existingByPhone.set(`${acc.account_type}:${norm}`, acc);
    }
  }
  const existingByName = new Map(
    existing.accounts.map((a) => [`${a.account_type}:${a.name.trim().toLowerCase()}`, a]),
  );

  const existingInvByLegacy = new Map(
    existing.invoices.filter((i) => i.legacy_android_id).map((i) => [i.legacy_android_id!, i]),
  );
  const existingInvByNum = new Map(
    existing.invoices.map((i) => [i.invoice_number.trim().toUpperCase(), i]),
  );
  const existingLedgerByLegacy = new Set(
    existing.ledger_entries.filter((e) => e.legacy_android_id).map((e) => e.legacy_android_id!),
  );

  let accountsNew = 0;
  let accountsDup = 0;
  let invoicesNew = 0;
  let invoicesDup = 0;
  let ledgerNew = 0;
  let ledgerDup = 0;
  let conflictsCount = 0;

  const accountByLegacy = new Map<string, LegacyAccountRecord>();
  const computedBalanceByLegacy = new Map<string, number>();

  for (const acc of dataset.accounts) {
    accountByLegacy.set(acc.legacy_id, acc);
    computedBalanceByLegacy.set(acc.legacy_id, acc.opening_balance_paise || 0);

    const normPhone = normalizeIndianPhone(acc.phone);
    const byLegacy = existingByLegacyAccount.get(acc.legacy_id);
    const byPhone = normPhone.length >= 10 ? existingByPhone.get(`${acc.account_type}:${normPhone}`) : undefined;
    const byName = existingByName.get(`${acc.account_type}:${acc.name.trim().toLowerCase()}`);

    if (byLegacy) {
      accountsDup++;
      items.push({
        item_key: `ACCOUNT:${acc.legacy_id}`,
        entity_type: 'ACCOUNT',
        status: 'ALREADY_IMPORTED',
        source_id: acc.legacy_id,
        display_label: `${acc.name} (${acc.account_type})`,
        detail: `Already migrated earlier as "${byLegacy.name}".`,
        matched_existing_id: byLegacy.id,
        recommended_action: 'SKIP',
      });
    } else if (byPhone || byName) {
      accountsDup++;
      conflictsCount++;
      const matched = byPhone || byName!;
      items.push({
        item_key: `ACCOUNT:${acc.legacy_id}`,
        entity_type: 'ACCOUNT',
        status: 'POTENTIAL_DUPLICATE',
        source_id: acc.legacy_id,
        display_label: `${acc.name} (${acc.account_type})`,
        detail: `Matches existing "${matched.name}" by ${byPhone ? 'phone number' : 'account name'}.`,
        matched_existing_id: matched.id,
        recommended_action: 'MERGE',
      });
    } else {
      accountsNew++;
      items.push({
        item_key: `ACCOUNT:${acc.legacy_id}`,
        entity_type: 'ACCOUNT',
        status: 'NEW',
        source_id: acc.legacy_id,
        display_label: `${acc.name} (${acc.account_type})`,
        detail: `New ${acc.account_type.toLowerCase()} record (${acc.phone || 'no phone'}).`,
        matched_existing_id: null,
        recommended_action: 'IMPORT',
      });
    }
  }

  for (const inv of dataset.invoices) {
    const byLegacy = existingInvByLegacy.get(inv.legacy_id);
    const byNum = existingInvByNum.get(inv.invoice_number.trim().toUpperCase());

    if (byLegacy) {
      invoicesDup++;
      items.push({
        item_key: `INVOICE:${inv.legacy_id}`,
        entity_type: 'INVOICE',
        status: 'ALREADY_IMPORTED',
        source_id: inv.legacy_id,
        display_label: `Invoice ${inv.invoice_number}`,
        detail: 'Invoice already imported from Android.',
        matched_existing_id: byLegacy.id,
        recommended_action: 'SKIP',
      });
    } else if (byNum) {
      invoicesDup++;
      if (byNum.grand_total_paise !== inv.grand_total_paise) {
        conflictsCount++;
        items.push({
          item_key: `INVOICE:${inv.legacy_id}`,
          entity_type: 'INVOICE',
          status: 'CONFLICT',
          source_id: inv.legacy_id,
          display_label: `Invoice ${inv.invoice_number}`,
          detail: `Invoice number exists with different total (desktop ₹${(byNum.grand_total_paise / 100).toFixed(2)} vs Android ₹${(inv.grand_total_paise / 100).toFixed(2)}).`,
          matched_existing_id: byNum.id,
          recommended_action: 'SKIP',
        });
      } else {
        items.push({
          item_key: `INVOICE:${inv.legacy_id}`,
          entity_type: 'INVOICE',
          status: 'ALREADY_IMPORTED',
          source_id: inv.legacy_id,
          display_label: `Invoice ${inv.invoice_number}`,
          detail: 'Exact invoice number and grand total already exist.',
          matched_existing_id: byNum.id,
          recommended_action: 'SKIP',
        });
      }
    } else {
      invoicesNew++;
      items.push({
        item_key: `INVOICE:${inv.legacy_id}`,
        entity_type: 'INVOICE',
        status: 'NEW',
        source_id: inv.legacy_id,
        display_label: `Invoice ${inv.invoice_number}`,
        detail: `${inv.invoice_date} · ₹${(inv.grand_total_paise / 100).toFixed(2)}`,
        matched_existing_id: null,
        recommended_action: 'IMPORT',
      });
    }
  }

  for (const entry of dataset.ledger_entries) {
    const acc = accountByLegacy.get(entry.account_legacy_id);
    if (acc && entry.amount_paise > 0) {
      const delta = computeSignedBalanceDelta(acc.account_type, entry.direction, entry.amount_paise);
      computedBalanceByLegacy.set(
        entry.account_legacy_id,
        (computedBalanceByLegacy.get(entry.account_legacy_id) || 0) + delta,
      );
    }

    if (existingLedgerByLegacy.has(entry.legacy_id)) {
      ledgerDup++;
      items.push({
        item_key: `LEDGER_ENTRY:${entry.legacy_id}`,
        entity_type: 'LEDGER_ENTRY',
        status: 'ALREADY_IMPORTED',
        source_id: entry.legacy_id,
        display_label: `${entry.entry_type} · ${entry.entry_date}`,
        detail: 'Ledger entry already imported.',
        matched_existing_id: null,
        recommended_action: 'SKIP',
      });
    } else {
      ledgerNew++;
      items.push({
        item_key: `LEDGER_ENTRY:${entry.legacy_id}`,
        entity_type: 'LEDGER_ENTRY',
        status: 'NEW',
        source_id: entry.legacy_id,
        display_label: `${entry.entry_type} (${entry.direction}) · ${entry.entry_date}`,
        detail: `₹${(entry.amount_paise / 100).toFixed(2)} — ${entry.notes || 'Ledger entry'}`,
        matched_existing_id: null,
        recommended_action: 'IMPORT',
      });
    }
  }

  let importedReceivable = 0;
  let importedPayable = 0;
  const balanceDiscrepancies: Array<{
    account_name: string;
    reported_balance_paise: number;
    computed_balance_paise: number;
  }> = [];

  for (const acc of dataset.accounts) {
    const computed = computedBalanceByLegacy.get(acc.legacy_id) || 0;
    if (acc.account_type === 'CUSTOMER' && computed > 0) importedReceivable += computed;
    if (acc.account_type === 'SUPPLIER' && computed > 0) importedPayable += computed;

    if (
      acc.reported_balance_paise !== undefined &&
      acc.reported_balance_paise !== null &&
      acc.reported_balance_paise !== computed
    ) {
      balanceDiscrepancies.push({
        account_name: acc.name,
        reported_balance_paise: acc.reported_balance_paise,
        computed_balance_paise: computed,
      });
    }
  }

  return {
    items,
    counts: {
      accounts_total: dataset.accounts.length,
      accounts_new: accountsNew,
      accounts_duplicate: accountsDup,
      invoices_total: dataset.invoices.length,
      invoices_new: invoicesNew,
      invoices_duplicate: invoicesDup,
      ledger_entries_total: dataset.ledger_entries.length,
      ledger_entries_new: ledgerNew,
      ledger_entries_duplicate: ledgerDup,
      conflicts_count: conflictsCount,
    },
    totals: {
      imported_receivable_paise: importedReceivable,
      imported_payable_paise: importedPayable,
      balance_discrepancies: balanceDiscrepancies,
    },
  };
}
