import type {
  Account,
  AccountType,
  BackupRecord,
  BusinessSettings,
  ChangeLogEvent,
  DashboardSummary,
  Invoice,
  InvoiceItemInput,
  LedgerDirection,
  LedgerEntry,
  LedgerEntryType,
  MigrationAnalysisResult,
  NetworkInfo,
  PairedDevice,
  PairingSessionResponse,
  PaymentMode,
  PreparedMessage,
  SyncErrorRecord,
} from '../shared/types';
import type { MessageTemplateType } from '../shared/messaging';

// Session token held strictly in JS memory (never localStorage or sessionStorage)
let memoryBearerToken: string | null = null;
let bootstrapPromise: Promise<string> | null = null;

export type ConnectionState = 'connected' | 'reconnecting' | 'offline';

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function ensureDesktopSession(): Promise<string> {
  if (memoryBearerToken) return memoryBearerToken;
  if (!bootstrapPromise) {
    bootstrapPromise = fetch('/api/v1/session/desktop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err?.error?.message || 'Unable to connect to local Happy Pharmacy Khata server.');
        }
        const data = (await res.json()) as { token: string };
        memoryBearerToken = data.token;
        return data.token;
      })
      .finally(() => {
        bootstrapPromise = null;
      });
  }
  return bootstrapPromise;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function apiFetch<T>(
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    formData?: FormData;
    idempotent?: boolean;
    expectedVersion?: number;
  },
): Promise<T> {
  const token = await ensureDesktopSession();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'X-Device-Id': 'desktop-web',
  };

  if (options?.idempotent) {
    headers['Idempotency-Key'] = makeIdempotencyKey();
  }
  if (options?.expectedVersion !== undefined) {
    headers['X-Expected-Version'] = String(options.expectedVersion);
  }
  if (!options?.formData && options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: options?.method || 'GET',
      headers,
      body: options?.formData ? options.formData : options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(
      0,
      'SERVER_UNREACHABLE',
      'Local Happy Pharmacy Khata server is unavailable. Verify the Windows service is running.',
    );
  }

  if (res.status === 401) {
    // Re-bootstrap once in case server restarted with a fresh in-memory session key
    memoryBearerToken = null;
    const freshToken = await ensureDesktopSession();
    headers.Authorization = `Bearer ${freshToken}`;
    res = await fetch(`/api/v1${path}`, {
      method: options?.method || 'GET',
      headers,
      body: options?.formData ? options.formData : options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  }

  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    throw new ApiError(
      res.status,
      payload?.error?.code || 'API_ERROR',
      payload?.error?.message || `Request failed with status ${res.status}`,
      payload?.error?.details,
    );
  }

  return (await res.json()) as T;
}

export async function downloadProtectedFile(path: string, fallbackFilename: string): Promise<void> {
  const token = await ensureDesktopSession();
  const res = await fetch(`/api/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'File download failed');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="([^"]+)"/);
  a.download = match ? match[1] : fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function openEventStream(handlers: {
  onStateChange: (state: ConnectionState) => void;
  onSyncEvent: (event: { type: string; data: Record<string, unknown> }) => void;
}): Promise<() => void> {
  let closed = false;
  let es: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async () => {
    if (closed) return;
    try {
      const token = await ensureDesktopSession();
      if (closed) return;
      es = new EventSource(`/api/v1/events?token=${encodeURIComponent(token)}`);

      es.addEventListener('connected', (evt) => {
        handlers.onStateChange('connected');
        try {
          handlers.onSyncEvent({ type: 'connected', data: JSON.parse((evt as MessageEvent).data) });
        } catch {
          // ignore
        }
      });

      es.addEventListener('change', (evt) => {
        try {
          handlers.onSyncEvent({ type: 'change', data: JSON.parse((evt as MessageEvent).data) });
        } catch {
          // ignore
        }
      });

      es.addEventListener('device:status', (evt) => {
        try {
          handlers.onSyncEvent({ type: 'device:status', data: JSON.parse((evt as MessageEvent).data) });
        } catch {
          // ignore
        }
      });

      es.addEventListener('sync:reset', (evt) => {
        try {
          handlers.onSyncEvent({ type: 'sync:reset', data: JSON.parse((evt as MessageEvent).data) });
        } catch {
          // ignore
        }
      });

      es.onerror = () => {
        if (closed) return;
        es?.close();
        es = null;
        memoryBearerToken = null;
        handlers.onStateChange('reconnecting');
        retryTimer = setTimeout(connect, 3000);
      };
    } catch {
      if (closed) return;
      handlers.onStateChange('offline');
      retryTimer = setTimeout(connect, 4000);
    }
  };

  await connect();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    es?.close();
  };
}

export const api = {
  getDashboard: () => apiFetch<{ summary: DashboardSummary; latest_cursor: number }>('/dashboard'),
  getSettings: () => apiFetch<{ settings: BusinessSettings }>('/settings'),
  updateSettings: (patch: Partial<BusinessSettings>, expectedVersion: number) =>
    apiFetch<{ settings: BusinessSettings; cursor: number }>('/settings', {
      method: 'PUT',
      body: patch,
      expectedVersion,
    }),

  listAccounts: (params?: { type?: AccountType; q?: string; dueOnly?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.type) qs.set('type', params.type);
    if (params?.q) qs.set('q', params.q);
    if (params?.dueOnly) qs.set('dueOnly', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ accounts: Account[]; latest_cursor: number }>(`/accounts${suffix}`);
  },
  createAccount: (input: {
    account_type: AccountType;
    name: string;
    phone?: string;
    alt_phone?: string;
    address?: string;
    gstin?: string;
    notes?: string;
    opening_balance_paise?: number;
  }) =>
    apiFetch<{ account: Account; cursor: number }>('/accounts', {
      method: 'POST',
      body: input,
      idempotent: true,
    }),
  updateAccount: (id: string, patch: Partial<Account>, expectedVersion: number) =>
    apiFetch<{ account: Account; cursor: number }>(`/accounts/${id}`, {
      method: 'PATCH',
      body: patch,
      expectedVersion,
    }),
  getAccountLedger: (id: string, from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ account: Account; entries: LedgerEntry[]; invoices: Invoice[] }>(
      `/accounts/${id}/ledger${suffix}`,
    );
  },
  getAccountStatement: (id: string, from: string, to: string) =>
    apiFetch<{
      account: Account;
      settings: BusinessSettings;
      from: string;
      to: string;
      opening_balance_paise: number;
      total_debit_paise: number;
      total_credit_paise: number;
      closing_balance_paise: number;
      entries: LedgerEntry[];
    }>(`/accounts/${id}/statement?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  createLedgerEntry: (input: {
    account_id: string;
    entry_type: Exclude<LedgerEntryType, 'REVERSAL' | 'OPENING'>;
    direction: LedgerDirection;
    amount_paise: number;
    payment_mode?: PaymentMode | null;
    reference_no?: string;
    invoice_id?: string | null;
    entry_date?: string;
    notes?: string;
  }) =>
    apiFetch<{ entry: LedgerEntry; account: Account; cursor: number }>('/ledger/entries', {
      method: 'POST',
      body: input,
      idempotent: true,
    }),
  reverseLedgerEntry: (entryId: string, reason: string) =>
    apiFetch<{ reversal: LedgerEntry; account: Account; cursor: number }>(`/ledger/entries/${entryId}/reverse`, {
      method: 'POST',
      body: { reason },
      idempotent: true,
    }),

  listInvoices: (params?: { q?: string; status?: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.status) qs.set('status', params.status);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ invoices: Invoice[]; latest_cursor: number }>(`/invoices${suffix}`);
  },
  getInvoice: (id: string) => apiFetch<{ invoice: Invoice; settings: BusinessSettings }>(`/invoices/${id}`),
  createInvoice: (input: {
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
    items: InvoiceItemInput[];
    paid_paise?: number;
    payment_mode?: PaymentMode;
    payment_reference?: string;
    notes?: string;
  }) =>
    apiFetch<{ invoice: Invoice; account: Account; customer_created: boolean; cursor: number }>('/invoices', {
      method: 'POST',
      body: input,
      idempotent: true,
    }),
  cancelInvoice: (id: string, reason: string) =>
    apiFetch<{ invoice: Invoice; cursor: number }>(`/invoices/${id}/cancel`, {
      method: 'POST',
      body: { reason },
    }),

  getReports: (from: string, to: string) =>
    apiFetch<{
      range: { from: string; to: string };
      gst_summary: Record<string, number>;
      customer_collections: Array<{ mode: string; total_paise: number; count: number }>;
      supplier_payments: Array<{ mode: string; total_paise: number; count: number }>;
      outstanding_customers: Account[];
      outstanding_suppliers: Account[];
      ledger_integrity: {
        sqlite_ok: boolean;
        balances_ok: boolean;
        mismatches: Array<{ account_id: string; name: string; stored_paise: number; sum_paise: number }>;
      };
    }>(`/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  prepareMessage: (input: {
    account_id: string;
    channel: 'WHATSAPP' | 'SMS';
    template: MessageTemplateType;
    amount_paise?: number;
    invoice_number?: string;
    entry_date?: string;
  }) =>
    apiFetch<{ prepared: PreparedMessage }>('/messages/prepare', {
      method: 'POST',
      body: input,
    }),

  getNetworkInfo: () => apiFetch<NetworkInfo>('/system/network'),
  createPairingSession: () => apiFetch<PairingSessionResponse>('/pairing/session', { method: 'POST' }),
  listDevices: () => apiFetch<{ devices: PairedDevice[] }>('/devices'),
  revokeDevice: (id: string) => apiFetch<{ revoked: boolean }>(`/devices/${id}/revoke`, { method: 'POST' }),
  getSyncChanges: (since = 0) =>
    apiFetch<{ since: number; latest_cursor: number; has_more: boolean; changes: ChangeLogEvent[] }>(
      `/sync/changes?since=${since}&limit=50`,
    ),
  getSyncErrors: () => apiFetch<{ errors: SyncErrorRecord[] }>('/sync/errors'),

  listMigrationRuns: () =>
    apiFetch<{
      runs: Array<{
        id: string;
        source_type: string;
        source_filename: string;
        status: string;
        summary_json: string;
        created_at: string;
        committed_at: string | null;
      }>;
    }>('/migration/runs'),
  analyzeMigrationFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return apiFetch<{ analysis: MigrationAnalysisResult }>('/migration/analyze', {
      method: 'POST',
      formData: fd,
    });
  },
  commitMigration: (input: {
    run_id: string;
    resolutions: Record<string, 'IMPORT' | 'SKIP' | 'MERGE'>;
    backup_passphrase: string;
  }) =>
    apiFetch<{
      summary: {
        accounts_imported: number;
        accounts_merged: number;
        invoices_imported: number;
        entries_imported: number;
        safety_backup_filename: string;
        post_migration_totals: Record<string, number>;
      };
    }>('/migration/commit', {
      method: 'POST',
      body: input,
    }),

  listBackups: () =>
    apiFetch<{
      backups: BackupRecord[];
      backups_dir: string;
      auto_backup_enabled: boolean;
      auto_backup_hour: number;
    }>('/backups'),
  createBackup: (passphrase: string) =>
    apiFetch<{ backup: BackupRecord }>('/backups/create', {
      method: 'POST',
      body: { passphrase },
    }),
  verifyBackup: (id: string, passphrase: string) =>
    apiFetch<{
      verification: {
        integrity_ok: boolean;
        balances_ok: boolean;
        sha256: string;
        accounts_count: number;
        invoices_count: number;
        ledger_entries_count: number;
        total_receivable_paise: number;
        total_payable_paise: number;
      };
    }>(`/backups/${id}/verify`, {
      method: 'POST',
      body: { passphrase },
    }),
  restoreBackup: (params: { passphrase: string; backupId?: string; file?: File }) => {
    if (params.file) {
      const fd = new FormData();
      fd.append('file', params.file);
      fd.append('passphrase', params.passphrase);
      return apiFetch<{ restored: boolean; safety_backup_filename: string }>('/backups/restore', {
        method: 'POST',
        formData: fd,
      });
    }
    return apiFetch<{ restored: boolean; safety_backup_filename: string }>('/backups/restore', {
      method: 'POST',
      body: { backup_id: params.backupId, passphrase: params.passphrase },
    });
  },
};
