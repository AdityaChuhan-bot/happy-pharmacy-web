import type {
  Account,
  AccountType,
  BackupRecord,
  BusinessSettings,
  Invoice,
  InvoiceItem,
  LedgerDirection,
  LedgerEntry,
  LedgerEntryType,
  PaymentMode,
} from '../src/shared/types';
import { amountInIndianWords } from '../src/shared/money';

export interface AndroidAccountDto {
  id: string;
  category: 'CUSTOMER' | 'SUPPLIER';
  name: string;
  phone: string;
  address: string;
  gstin: string;
  notes: string;
  balancePaise: number;
  isActive: boolean;
  recordVersion: number;
  serverRevision: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AndroidLedgerTransactionDto {
  id: string;
  idempotencyKey: string;
  accountId: string;
  accountCategory: 'CUSTOMER' | 'SUPPLIER';
  type: 'CUSTOMER_CREDIT' | 'CUSTOMER_PAYMENT' | 'SUPPLIER_CREDIT' | 'SUPPLIER_PAYMENT' | 'REVERSAL';
  signedDeltaPaise: number;
  amountPaise: number;
  transactionDateMs: number;
  description: string;
  paymentMethod: 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT_BILL';
  invoiceId: string | null;
  invoiceNumber: string | null;
  reversesTransactionId: string | null;
  isReversed: boolean;
  reversalReason: string | null;
  serverRevision: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AndroidInvoiceItemDto {
  id: string;
  invoiceId: string;
  serialNo: number;
  productName: string;
  packSize: string;
  hsnCode: string;
  batchNo: string;
  expiryText: string;
  quantity: number;
  mrpPaise: number;
  discountBps: number;
  sgstBps: number;
  cgstBps: number;
  grossPaise: number;
  discountPaise: number;
  netAmountPaise: number;
  taxablePaise: number;
  sgstPaise: number;
  cgstPaise: number;
}

export interface AndroidInvoiceDto {
  id: string;
  idempotencyKey: string;
  invoiceNumber: string;
  provisionalNumber: string | null;
  status: 'PROVISIONAL' | 'FINAL' | 'CANCELLED';
  isProvisional: boolean;
  invoiceDateMs: number;
  customerAccountId: string | null;
  patientName: string;
  patientAddress: string;
  patientPhone: string;
  doctorName: string;
  doctorRegNo: string;
  subTotalPaise: number;
  discountTotalPaise: number;
  taxableTotalPaise: number;
  sgstTotalPaise: number;
  cgstTotalPaise: number;
  roundOffPaise: number;
  grandTotalPaise: number;
  amountInWords: string;
  remark: string;
  postedToLedger: boolean;
  ledgerTransactionId: string | null;
  cancelledAtMs: number | null;
  cancellationReason: string | null;
  reversalTransactionId: string | null;
  serverRevision: number;
  createdAtMs: number;
}

export interface AndroidInvoiceWithItemsDto {
  invoice: AndroidInvoiceDto;
  items: AndroidInvoiceItemDto[];
}

export interface AndroidBusinessSettingsDto {
  businessName: string;
  addressLine1: string;
  addressLine2: string;
  phone: string;
  gstin: string;
  drugLicenceNo: string;
  invoicePrefix: string;
  nextInvoiceSequence: number;
  invoiceSequencePadding: number;
  defaultSgstBps: number;
  defaultCgstBps: number;
  upiId: string;
  upiPayeeName: string;
  showPaymentQr: boolean;
  dynamicQrAmount: boolean;
  termsText: string;
  footerGreeting: string;
  recordVersion: number;
  serverRevision: number;
  updatedAtMs: number;
}

export interface AndroidBackupMetadataDto {
  id: string;
  fileName: string;
  recordCount: number;
  checksumSha256: string;
  createdAtMs: number;
  note: string;
}

function parseTimestampMs(value?: string | null): number {
  if (!value) return Date.now();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

export function isoDateFromMs(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return new Date().toISOString().slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10);
}

export function mapWebPaymentModeToAndroid(
  mode?: PaymentMode | string | null,
  entryType?: LedgerEntryType,
): 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT_BILL' {
  if (mode === 'UPI') return 'UPI';
  if (mode === 'BANK' || mode === 'CHEQUE') return 'BANK_TRANSFER';
  if (mode === 'OTHER') return 'CARD';
  if (mode === 'CASH') return 'CASH';
  if (entryType === 'INVOICE' || entryType === 'CREDIT' || entryType === 'DEBIT') return 'CREDIT_BILL';
  return 'CASH';
}

export function mapAndroidPaymentMethodToWeb(method?: string | null): PaymentMode | null {
  const norm = String(method || '').trim().toUpperCase();
  if (norm === 'UPI') return 'UPI';
  if (norm === 'BANK_TRANSFER' || norm === 'BANK') return 'BANK';
  if (norm === 'CHEQUE') return 'CHEQUE';
  if (norm === 'CARD' || norm === 'OTHER') return 'OTHER';
  if (norm === 'CASH') return 'CASH';
  if (norm === 'CREDIT_BILL') return null;
  return 'CASH';
}

export function mapAndroidTransactionTypeToWeb(
  type: string,
  accountType: AccountType,
): { entry_type: Exclude<LedgerEntryType, 'REVERSAL' | 'OPENING'>; direction: LedgerDirection } {
  const norm = String(type || '').trim().toUpperCase();
  if (norm === 'CUSTOMER_CREDIT') return { entry_type: 'DEBIT', direction: 'DR' };
  if (norm === 'CUSTOMER_PAYMENT') return { entry_type: 'PAYMENT', direction: 'CR' };
  if (norm === 'SUPPLIER_CREDIT') return { entry_type: 'CREDIT', direction: 'CR' };
  if (norm === 'SUPPLIER_PAYMENT') return { entry_type: 'PAYMENT', direction: 'DR' };
  if (accountType === 'CUSTOMER') {
    return { entry_type: 'DEBIT', direction: 'DR' };
  }
  return { entry_type: 'CREDIT', direction: 'CR' };
}

export function mapWebEntryToAndroidType(
  entry: LedgerEntry,
  accountType: AccountType,
): AndroidLedgerTransactionDto['type'] {
  if (entry.entry_type === 'REVERSAL') return 'REVERSAL';
  if (accountType === 'CUSTOMER') {
    return entry.signed_delta_paise >= 0 ? 'CUSTOMER_CREDIT' : 'CUSTOMER_PAYMENT';
  }
  return entry.signed_delta_paise >= 0 ? 'SUPPLIER_CREDIT' : 'SUPPLIER_PAYMENT';
}

export function toAndroidAccountDto(account: Account, serverRevision: number): AndroidAccountDto {
  return {
    id: account.id,
    category: account.account_type,
    name: account.name,
    phone: account.phone || '',
    address: account.address || '',
    gstin: account.gstin || '',
    notes: account.notes || '',
    balancePaise: account.current_balance_paise,
    isActive: !account.is_archived,
    recordVersion: account.version,
    serverRevision,
    createdAtMs: parseTimestampMs(account.created_at),
    updatedAtMs: parseTimestampMs(account.updated_at),
  };
}

export function toAndroidTransactionDto(
  entry: LedgerEntry,
  accountType: AccountType,
  serverRevision: number,
  options?: { idempotencyKey?: string; invoiceNumber?: string | null; reversalReason?: string | null },
): AndroidLedgerTransactionDto {
  const createdAtMs = parseTimestampMs(entry.created_at);
  const txnDateMs = entry.entry_date ? parseTimestampMs(`${entry.entry_date}T00:00:00.000Z`) : createdAtMs;
  return {
    id: entry.id,
    idempotencyKey: options?.idempotencyKey || entry.legacy_android_id || entry.id,
    accountId: entry.account_id,
    accountCategory: accountType,
    type: mapWebEntryToAndroidType(entry, accountType),
    signedDeltaPaise: entry.signed_delta_paise,
    amountPaise: entry.amount_paise,
    transactionDateMs: txnDateMs,
    description: entry.notes || '',
    paymentMethod: mapWebPaymentModeToAndroid(entry.payment_mode, entry.entry_type),
    invoiceId: entry.invoice_id ?? null,
    invoiceNumber: options?.invoiceNumber ?? entry.invoice_number ?? null,
    reversesTransactionId: entry.reverses_entry_id ?? null,
    isReversed: Boolean(entry.is_reversed),
    reversalReason: options?.reversalReason ?? null,
    serverRevision,
    createdAtMs,
    updatedAtMs: createdAtMs,
  };
}

export function toAndroidInvoiceItemDto(item: InvoiceItem): AndroidInvoiceItemDto {
  const qty = Math.max(1, Math.round(item.quantity_milli / 1000));
  const grossPaise = Math.round((item.quantity_milli * item.rate_paise) / 1000);
  const discountPaise = Math.round((grossPaise * item.discount_bps) / 10000);
  const halfGstBps = Math.round(item.gst_rate_bps / 2);
  return {
    id: item.id,
    invoiceId: item.invoice_id,
    serialNo: item.line_order,
    productName: item.description,
    packSize: item.unit || '',
    hsnCode: item.hsn_code || '3004',
    batchNo: '',
    expiryText: '',
    quantity: qty,
    mrpPaise: item.rate_paise,
    discountBps: item.discount_bps,
    sgstBps: halfGstBps,
    cgstBps: item.gst_rate_bps - halfGstBps,
    grossPaise,
    discountPaise,
    netAmountPaise: item.line_total_paise,
    taxablePaise: item.taxable_paise,
    sgstPaise: item.sgst_paise,
    cgstPaise: item.cgst_paise,
  };
}

export function toAndroidInvoiceWithItemsDto(
  invoice: Invoice,
  serverRevision: number,
  options?: {
    account?: Account;
    ledgerTransactionId?: string | null;
    reversalTransactionId?: string | null;
  },
): AndroidInvoiceWithItemsDto {
  const createdAtMs = parseTimestampMs(invoice.created_at);
  const invoiceDateMs = invoice.invoice_date
    ? parseTimestampMs(`${invoice.invoice_date}T00:00:00.000Z`)
    : createdAtMs;
  const taxableTotal = Math.max(0, invoice.subtotal_paise - invoice.discount_paise);
  const isCancelled = invoice.status === 'CANCELLED';

  return {
    invoice: {
      id: invoice.id,
      idempotencyKey: invoice.legacy_android_id || invoice.id,
      invoiceNumber: invoice.invoice_number,
      provisionalNumber: invoice.provisional_number ?? null,
      status: isCancelled ? 'CANCELLED' : 'FINAL',
      isProvisional: false,
      invoiceDateMs,
      customerAccountId: invoice.account_id,
      patientName: invoice.account_name || options?.account?.name || 'Customer',
      patientAddress: options?.account?.address || '',
      patientPhone: invoice.account_phone || options?.account?.phone || '',
      doctorName: '',
      doctorRegNo: '',
      subTotalPaise: invoice.subtotal_paise,
      discountTotalPaise: invoice.discount_paise,
      taxableTotalPaise: taxableTotal,
      sgstTotalPaise: invoice.sgst_paise,
      cgstTotalPaise: invoice.cgst_paise,
      roundOffPaise: invoice.round_off_paise,
      grandTotalPaise: invoice.grand_total_paise,
      amountInWords: amountInIndianWords(invoice.grand_total_paise),
      remark: invoice.notes || '',
      postedToLedger: Boolean(options?.ledgerTransactionId),
      ledgerTransactionId: options?.ledgerTransactionId ?? null,
      cancelledAtMs: isCancelled ? parseTimestampMs(invoice.updated_at) : null,
      cancellationReason: isCancelled ? invoice.notes || 'Cancelled' : null,
      reversalTransactionId: options?.reversalTransactionId ?? null,
      serverRevision,
      createdAtMs,
    },
    items: (invoice.items || []).map(toAndroidInvoiceItemDto),
  };
}

export function toAndroidSettingsDto(
  settings: BusinessSettings,
  nextInvoiceSequence: number,
  serverRevision: number,
): AndroidBusinessSettingsDto {
  const line2Parts = [settings.city, settings.state, settings.pincode].filter((v) => Boolean(v && v.trim()));
  const dlParts = [settings.dl_number_1, settings.dl_number_2].filter((v) => Boolean(v && v.trim()));
  return {
    businessName: settings.shop_name || 'Happy Pharmacy',
    addressLine1: settings.address || '',
    addressLine2: line2Parts.join(', '),
    phone: settings.phone || '',
    gstin: settings.gstin || '',
    drugLicenceNo: dlParts.join(' / '),
    invoicePrefix: settings.invoice_prefix || 'HP',
    nextInvoiceSequence,
    invoiceSequencePadding: 4,
    defaultSgstBps: 600,
    defaultCgstBps: 600,
    upiId: settings.upi_id || '',
    upiPayeeName: settings.shop_name || 'Happy Pharmacy',
    showPaymentQr: Boolean(settings.upi_id),
    dynamicQrAmount: true,
    termsText: settings.terms_text || '',
    footerGreeting: settings.tagline || 'Thank you for visiting!',
    recordVersion: settings.version,
    serverRevision,
    updatedAtMs: parseTimestampMs(settings.updated_at),
  };
}

export function toAndroidBackupMetadataDto(record: BackupRecord, recordCount: number): AndroidBackupMetadataDto {
  return {
    id: record.id,
    fileName: record.filename,
    recordCount,
    checksumSha256: record.sha256,
    createdAtMs: parseTimestampMs(record.created_at),
    note: record.trigger_type,
  };
}
