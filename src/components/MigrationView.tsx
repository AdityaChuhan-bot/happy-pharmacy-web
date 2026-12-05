import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Database, Download, Upload } from 'lucide-react';
import { api } from '../lib/api';
import { formatRupees } from '../shared/money';
import type { MigrationAnalysisResult } from '../shared/types';

interface MigrationViewProps {
  onDataMutated: (msg: string) => void;
}

const SAMPLE_ANDROID_EXPORT = {
  exported_from: 'Happy Pharmacy Khata Android',
  exported_at: new Date().toISOString(),
  customers: [
    {
      id: 'and-cust-101',
      name: 'Mahesh Chandra Joshi',
      phone: '9829055411',
      address: '21 Adarsh Nagar, Jaipur',
      opening_balance: 0,
      current_balance: 720.0,
    },
    {
      id: 'and-cust-102',
      name: 'Rajeshwar Sharma',
      phone: '9829145021',
      address: '42 Bapu Nagar, Jaipur',
      opening_balance: 0,
    },
  ],
  suppliers: [
    {
      id: 'and-supp-201',
      name: 'Navkar Pharma Wholesale',
      phone: '9414277890',
      gstin: '08AAACN9044D1Z3',
      opening_balance: 0,
      current_balance: 4500.0,
    },
  ],
  invoices: [
    {
      id: 'and-inv-301',
      invoice_number: 'HP/2025-26/0891',
      customer_id: 'and-cust-101',
      invoice_date: '2026-03-22',
      grand_total: 1120.0,
      paid_amount: 400.0,
      items: [
        { description: 'Atorva 20mg Tablet (Strip of 15)', hsn: '3004', qty: 4, unit: 'Strip', rate: 250, gst_pct: 12 },
      ],
    },
  ],
  ledger_entries: [
    {
      id: 'and-led-401',
      account_id: 'and-cust-101',
      entry_type: 'INVOICE',
      direction: 'DR',
      amount: 1120.0,
      entry_date: '2026-03-22',
      reference_no: 'HP/2025-26/0891',
      invoice_id: 'and-inv-301',
      notes: 'Legacy Android bill',
    },
    {
      id: 'and-led-402',
      account_id: 'and-cust-101',
      entry_type: 'PAYMENT',
      direction: 'CR',
      amount: 400.0,
      payment_mode: 'UPI',
      entry_date: '2026-03-25',
      invoice_id: 'and-inv-301',
      notes: 'Partial UPI payment on Android',
    },
    {
      id: 'and-led-403',
      account_id: 'and-supp-201',
      entry_type: 'CREDIT',
      direction: 'CR',
      amount: 4500.0,
      entry_date: '2026-03-20',
      reference_no: 'NPW-882',
      notes: 'Wholesale purchase credit',
    },
  ],
};

export function MigrationView({ onDataMutated }: MigrationViewProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<MigrationAnalysisResult | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, 'IMPORT' | 'SKIP' | 'MERGE'>>({});
  const [passphrase, setPassphrase] = useState('');
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<{
    accounts_imported: number;
    accounts_merged: number;
    invoices_imported: number;
    entries_imported: number;
    safety_backup_filename: string;
    post_migration_totals: Record<string, number>;
  } | null>(null);
  const [runs, setRuns] = useState<
    Array<{ id: string; source_type: string; source_filename: string; status: string; created_at: string }>
  >([]);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .listMigrationRuns()
      .then((res) => setRuns(res.runs))
      .catch(() => {
        // ignore
      });
  }, [commitResult]);

  const handleAnalyze = async (fileToRun: File) => {
    setAnalyzing(true);
    setError('');
    setCommitResult(null);
    try {
      const res = await api.analyzeMigrationFile(fileToRun);
      setAnalysis(res.analysis);
      const defaults: Record<string, 'IMPORT' | 'SKIP' | 'MERGE'> = {};
      for (const item of res.analysis.items) {
        defaults[item.item_key] = item.recommended_action;
      }
      setResolutions(defaults);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleLoadSampleDryRun = async () => {
    const blob = new Blob([JSON.stringify(SAMPLE_ANDROID_EXPORT, null, 2)], { type: 'application/json' });
    const sampleFile = new File([blob], 'sample-android-khata-export.json', { type: 'application/json' });
    setSelectedFile(sampleFile);
    await handleAnalyze(sampleFile);
  };

  const handleDownloadSample = () => {
    const blob = new Blob([JSON.stringify(SAMPLE_ANDROID_EXPORT, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'happy-pharmacy-android-sample-export.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!analysis) return;
    if (passphrase.length < 6) {
      setError('Enter a backup passphrase (minimum 6 characters) for the mandatory pre-migration safety backup.');
      return;
    }
    setCommitting(true);
    setError('');
    try {
      const res = await api.commitMigration({
        run_id: analysis.run_id,
        resolutions,
        backup_passphrase: passphrase,
      });
      setCommitResult(res.summary);
      setAnalysis(null);
      setPassphrase('');
      onDataMutated(
        `Migration committed: ${res.summary.accounts_imported} accounts, ${res.summary.invoices_imported} invoices, ${res.summary.entries_imported} ledger entries imported.`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Step 1: Upload / Dry Run */}
      <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              One-Time Android Database Migration (JSON &amp; SQLite .db)
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600 max-w-2xl">
              Safely import existing customers, suppliers, invoices, and ledger entries from your Android Happy Pharmacy
              Khata app into the central desktop database. The source Android file is opened read-only and is never
              erased or altered.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadSample}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Sample JSON Schema
            </button>
            <button
              type="button"
              onClick={handleLoadSampleDryRun}
              disabled={analyzing}
              className="inline-flex items-center gap-1.5 rounded-md border border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100 whitespace-nowrap"
            >
              <Database className="h-3.5 w-3.5" />
              Run Sample Dry-Run
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-slate-300 bg-slate-50 p-4">
          <input
            type="file"
            accept=".db,.sqlite,.sqlite3,.json"
            aria-label="Upload Android SQLite or JSON export"
            onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
            className="text-xs text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-slate-800"
          />
          <button
            type="button"
            disabled={!selectedFile || analyzing}
            onClick={() => selectedFile && handleAnalyze(selectedFile)}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {analyzing ? 'Analyzing...' : 'Run Read-Only Dry-Run Analysis'}
          </button>
        </div>
      </section>

      {/* Step 2: Dry-Run Review & Conflict Resolution */}
      {analysis && (
        <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Dry-Run Reconciliation Report — {analysis.source_filename} ({analysis.source_type})
              </h3>
              <p className="font-mono-tabular text-[11px] text-slate-500">
                Source SHA-256: {analysis.source_sha256.slice(0, 24)}… · Nothing has been written yet
              </p>
            </div>
            <div className="text-xs text-slate-600">
              Detected receivables:{' '}
              <strong className="font-mono-tabular text-slate-900">
                {formatRupees(analysis.totals.imported_receivable_paise)}
              </strong>{' '}
              · Payables:{' '}
              <strong className="font-mono-tabular text-slate-900">
                {formatRupees(analysis.totals.imported_payable_paise)}
              </strong>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <p className="text-slate-500">Accounts</p>
              <p className="mt-1 font-mono-tabular font-semibold text-slate-900">
                {analysis.counts.accounts_new} new · {analysis.counts.accounts_duplicate} matched
              </p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <p className="text-slate-500">Invoices</p>
              <p className="mt-1 font-mono-tabular font-semibold text-slate-900">
                {analysis.counts.invoices_new} new · {analysis.counts.invoices_duplicate} matched
              </p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <p className="text-slate-500">Ledger Entries</p>
              <p className="mt-1 font-mono-tabular font-semibold text-slate-900">
                {analysis.counts.ledger_entries_new} new · {analysis.counts.ledger_entries_duplicate} matched
              </p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <p className="text-slate-500">Conflicts / Duplicates</p>
              <p
                className={`mt-1 font-mono-tabular font-semibold ${
                  analysis.counts.conflicts_count > 0 ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {analysis.counts.conflicts_count} require review
              </p>
            </div>
          </div>

          {analysis.totals.balance_discrepancies.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4" />
                Legacy Balance Discrepancies Detected
              </div>
              {analysis.totals.balance_discrepancies.map((d) => (
                <p key={d.account_name}>
                  {d.account_name}: Android reported{' '}
                  <span className="font-mono-tabular font-semibold">{formatRupees(d.reported_balance_paise)}</span>,
                  computed from ledger entries{' '}
                  <span className="font-mono-tabular font-semibold">{formatRupees(d.computed_balance_paise)}</span>.
                </p>
              ))}
            </div>
          )}

          <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Record</th>
                  <th className="px-3 py-2 font-medium">Detection</th>
                  <th className="px-3 py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {analysis.items.map((item) => (
                  <tr key={item.item_key}>
                    <td className="px-3 py-2 font-mono-tabular text-slate-600">{item.entity_type}</td>
                    <td className="px-3 py-2">
                      <p className="font-medium text-slate-900">{item.display_label}</p>
                      <p className="text-[11px] text-slate-500">{item.detail}</p>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span
                        className={
                          item.status === 'NEW'
                            ? 'font-medium text-emerald-700'
                            : item.status === 'ALREADY_IMPORTED'
                              ? 'text-slate-500'
                              : 'font-medium text-amber-700'
                        }
                      >
                        {item.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <select
                        aria-label={`Action for ${item.display_label}`}
                        value={resolutions[item.item_key] || item.recommended_action}
                        onChange={(e) =>
                          setResolutions((prev) => ({
                            ...prev,
                            [item.item_key]: e.target.value as 'IMPORT' | 'SKIP' | 'MERGE',
                          }))
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        <option value="IMPORT">Import New</option>
                        {item.entity_type === 'ACCOUNT' && item.matched_existing_id && (
                          <option value="MERGE">Merge Into Existing</option>
                        )}
                        <option value="SKIP">Skip</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={handleCommit} className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 pt-4">
            <div className="flex-1 min-w-[240px]">
              <label htmlFor="mig-pass" className="mb-1 block text-xs font-medium text-slate-700">
                Pre-Migration Encrypted Safety Backup Passphrase *
              </label>
              <input
                id="mig-pass"
                type="password"
                required
                minLength={6}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Minimum 6 characters (auto-backs up desktop DB first)"
                className="w-full max-w-sm rounded-md border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={committing}
              className="rounded-md bg-teal-700 px-5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
            >
              {committing ? 'Backing Up & Importing...' : 'Take Safety Backup & Commit Migration'}
            </button>
          </form>
        </section>
      )}

      {/* Step 3: Post-Migration Verification Scorecard */}
      {commitResult && (
        <section className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-5 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-emerald-900">
            <CheckCircle2 className="h-4 w-4 text-emerald-700" />
            <h3 className="text-sm font-semibold">Migration Committed — Verify Before Retiring Old Android DB</h3>
          </div>
          <p className="text-emerald-900">
            Imported <strong>{commitResult.accounts_imported}</strong> accounts ({commitResult.accounts_merged}{' '}
            merged), <strong>{commitResult.invoices_imported}</strong> invoices, and{' '}
            <strong>{commitResult.entries_imported}</strong> ledger entries. Pre-migration safety backup saved as{' '}
            <code className="font-mono-tabular">{commitResult.safety_backup_filename}</code>.
          </p>
          <p className="text-emerald-900">
            Current Desktop Totals: Receivables{' '}
            <strong className="font-mono-tabular">
              {formatRupees(commitResult.post_migration_totals.total_receivable_paise || 0)}
            </strong>{' '}
            · Payables{' '}
            <strong className="font-mono-tabular">
              {formatRupees(commitResult.post_migration_totals.total_payable_paise || 0)}
            </strong>
            . Compare these figures against your Android app before switching Android to Connected Sync Mode.
          </p>
        </section>
      )}

      {/* Previous Runs */}
      {runs.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-sm font-semibold text-slate-900">Migration Audit History</h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {runs.map((r) => (
              <div key={r.id} className="flex items-center justify-between px-5 py-3">
                <div>
                  <span className="font-medium text-slate-900">{r.source_filename}</span>
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span className="font-mono-tabular text-slate-500">{r.source_type}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className={r.status === 'COMMITTED' ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                    {r.status}
                  </span>
                  <span className="font-mono-tabular text-slate-400">
                    {new Date(r.created_at).toLocaleString()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
