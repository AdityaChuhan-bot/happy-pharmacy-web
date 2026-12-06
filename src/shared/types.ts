export type AccountType = 'CUSTOMER' | 'SUPPLIER';
export type LedgerEntryType =
  | 'INVOICE'
  | 'PAYMENT'
  | 'CREDIT'
  | 'DEBIT'
  | 'OPENING'
  | 'REVERSAL';
export type LedgerDirection = 'DR' | 'CR';
export type PaymentMode = 'CASH' | 'UPI' | 'BANK' | 'CHEQUE' | 'OTHER';
export type InvoiceStatus = 'FINALIZED' | 'CANCELLED';

export interface BusinessSettings {
  id: number;
  shop_name: string;
  tagline: string;
  address: string;
  city: string;
  state: string;
  state_code: string;
  pincode: string;
  phone: string;
  email: string;
  gstin: string;
  dl_number_1: string;
  dl_number_2: string;
  invoice_prefix: string;
  fy_start_month: number;
  terms_text: string;
  bank_name: string;
  bank_account_no: string;
  bank_ifsc: string;
  upi_id: string;
  version: number;
  updated_at: string;
}

export interface Account {
  id: string;
  account_type: AccountType;
  name: string;
  phone: string;
  alt_phone: string;
  address: string;
  gstin: string;
  notes: string;
  opening_balance_paise: number;
  current_balance_paise: number;
  is_archived: number;
  version: number;
  legacy_android_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface LedgerEntry {
  id: string;
  seq_no: number;
  account_id: string;
  account_name?: string;
  account_type?: AccountType;
  entry_type: LedgerEntryType;
  direction: LedgerDirection;
  amount_paise: number;
  signed_delta_paise: number;
  running_balance_paise: number;
  payment_mode: PaymentMode | null;
  reference_no: string;
  invoice_id: string | null;
  invoice_number?: string | null;
  reverses_entry_id: string | null;
  is_reversed?: boolean;
  entry_date: string;
  notes: string;
  source_device_id: string;
  legacy_android_id: string | null;
  created_at: string;
}

export interface InvoiceItemInput {
  description: string;
  hsn_code: string;
  quantity: number;
  unit: string;
  rate_paise: number;
  discount_bps: number; // 100 = 1%
  gst_rate_bps: number; // 1200 = 12%
}

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  line_order: number;
  description: string;
  hsn_code: string;
  quantity_milli: number; // quantity * 1000
  unit: string;
  rate_paise: number;
  discount_bps: number;
  gst_rate_bps: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  line_total_paise: number;
}

export interface Invoice {
  id: string;
  invoice_number: string;
  provisional_number: string | null;
  status: InvoiceStatus;
  account_id: string;
  account_name?: string;
  account_phone?: string;
  account_address?: string;
  account_gstin?: string;
  invoice_date: string;
  due_date: string | null;
  place_of_supply: string;
  is_interstate: number;
  subtotal_paise: number;
  discount_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  round_off_paise: number;
  grand_total_paise: number;
  paid_paise: number;
  balance_due_paise: number;
  notes: string;
  source_device_id: string;
  version: number;
  legacy_android_id: string | null;
  created_at: string;
  updated_at: string;
  items?: InvoiceItem[];
}

export interface ChangeLogEvent {
  cursor: number;
  entity_type: string;
  entity_id: string;
  operation: 'INSERT' | 'UPDATE' | 'REVERSAL';
  payload: Record<string, unknown>;
  source_device_id: string;
  created_at: string;
}

export interface PairedDevice {
  id: string;
  device_name: string;
  platform: string;
  token_prefix: string;
  paired_at: string;
  last_seen_at: string | null;
  last_cursor: number;
  last_acked_cursor?: number;
  last_sync_at?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
  revoked_at: string | null;
  is_online?: boolean;
  sse_connected?: boolean;
  recently_active?: boolean;
  connection_mode?: 'SSE_LIVE' | 'REST_ACTIVE' | 'STANDBY' | 'REVOKED';
  pending_changes?: number;
}

export interface SyncErrorRecord {
  id: number;
  device_id: string | null;
  method: string;
  path: string;
  status_code: number;
  error_code: string;
  message: string;
  created_at: string;
}

export interface PairingQrPayload {
  v: 1;
  desktopId: string;
  serviceName: string;
  urls: string[];
  code: string;
  pin: string;
  exp: number;
}

export interface PairingSessionResponse {
  code: string;
  expires_at: string;
  qr_data_url: string;
  qr_payload: PairingQrPayload;
  visual_fingerprint: string;
  lan_warning: string | null;
}

export interface NetworkInfo {
  desktop_id: string;
  desktop_name: string;
  hostname: string;
  lan_ips: string[];
  lan_interfaces: Array<{ name: string; address: string; is_override: boolean }>;
  primary_lan_ip: string | null;
  pairing_url: string | null;
  has_usable_lan_ip: boolean;
  http_port: number;
  https_port: number;
  https_enabled: boolean;
  spki_sha256_pin: string;
  visual_fingerprint: string;
  cert_fingerprint_sha256: string;
  cert_status: 'VALID' | 'REGENERATED';
  cert_san_ips: string[];
  cert_covers_lan_ip: boolean;
  cert_valid_until: string;
  data_dir: string;
  enforce_lan_only: boolean;
  latest_cursor: number;
  connected_sse_clients: number;
}

export interface DashboardSummary {
  total_receivable_paise: number;
  total_payable_paise: number;
  today_collections_paise: number;
  today_billed_paise: number;
  month_billed_paise: number;
  month_gst_paise: number;
  customer_count: number;
  supplier_count: number;
  overdue_customers_count: number;
  invoice_count_month: number;
  recent_entries: LedgerEntry[];
  top_due_customers: Account[];
  top_due_suppliers: Account[];
  payment_mode_breakdown: Array<{ mode: string; total_paise: number; count: number }>;
}

export interface BackupRecord {
  id: string;
  filename: string;
  size_bytes: number;
  sha256: string;
  encrypted: number;
  trigger_type: 'AUTO' | 'MANUAL' | 'PRE_MIGRATION' | 'PRE_RESTORE';
  integrity_ok: number;
  verified_at: string | null;
  created_at: string;
}

export interface MigrationConflictItem {
  item_key: string;
  entity_type: 'ACCOUNT' | 'INVOICE' | 'LEDGER_ENTRY';
  status: 'NEW' | 'ALREADY_IMPORTED' | 'POTENTIAL_DUPLICATE' | 'CONFLICT';
  source_id: string;
  display_label: string;
  detail: string;
  matched_existing_id: string | null;
  recommended_action: 'IMPORT' | 'SKIP' | 'MERGE';
}

export interface MigrationAnalysisResult {
  run_id: string;
  source_type: 'JSON' | 'SQLITE';
  source_filename: string;
  source_sha256: string;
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
  items: MigrationConflictItem[];
}

export interface PreparedMessage {
  channel: 'WHATSAPP' | 'SMS';
  phone_normalized: string;
  recipient_name: string;
  message_text: string;
  launch_url: string;
}
