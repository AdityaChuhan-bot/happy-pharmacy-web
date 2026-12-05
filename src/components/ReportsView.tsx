import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { api } from '../lib/api';
import { formatRupees } from '../shared/money';
import type { Account } from '../shared/types';

interface ReportsViewProps {
  refreshSignal: number;
  onNavigateAccount: (acc: Account) => void;
}

export function ReportsView({ refreshSignal, onNavigateAccount }: ReportsViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getReports>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getReports(from, to);
      setData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    loadReports();
  }, [loadReports, refreshSignal]);

  const totalCollected = (data?.customer_collections || []).reduce((s, r) => s + r.total_paise, 0);
  const totalSupplierPaid = (data?.supplier_payments || []).reduce((s, r) => s + r.total_paise, 0);
  const totalRecDue = (data?.outstanding_customers || []).reduce((s, a) => s + a.current_balance_paise, 0);
  const totalPayDue = (data?.outstanding_suppliers || []).reduce((s, a) => s + a.current_balance_paise, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="rep-from" className="mb-1 block text-xs font-medium text-slate-600">
              From Date
            </label>
            <input
              id="rep-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-mono-tabular"
            />
          </div>
          <div>
            <label htmlFor="rep-to" className="mb-1 block text-xs font-medium text-slate-600">
              To Date
            </label>
            <input
              id="rep-to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-mono-tabular"
            />
          </div>
          <button
            type="button"
            onClick={loadReports}
            className="rounded-md bg-teal-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
          >
            Update Report
          </button>
        </div>

        {data && (
          <div className="flex items-center gap-2 text-xs">
            {data.ledger_integrity.sqlite_ok && data.ledger_integrity.balances_ok ? (
              <>
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                <span className="font-medium text-emerald-800">
                  SQLite &amp; Ledger Balance Integrity Verified
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-4 w-4 text-red-700" />
                <span className="font-medium text-red-700">
                  Integrity Warning ({data.ledger_integrity.mismatches.length} mismatch)
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="h-64 rounded-lg border border-slate-200 bg-white animate-pulse" />
      ) : (
        data && (
          <>
            {/* GST Billing Summary */}
            <section className="rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-slate-900">
                GST Sales Summary ({data.range.from} to {data.range.to})
              </h2>
              <div className="mt-4 grid grid-cols-2 md:grid-cols-6 gap-4 text-xs">
                <div>
                  <p className="text-slate-500">Invoices</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-slate-900">
                    {data.gst_summary.invoice_count || 0}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Taxable Value</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-slate-900">
                    {formatRupees(data.gst_summary.taxable_paise || 0)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">CGST</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-slate-900">
                    {formatRupees(data.gst_summary.cgst_paise || 0)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">SGST</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-slate-900">
                    {formatRupees(data.gst_summary.sgst_paise || 0)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">IGST</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-slate-900">
                    {formatRupees(data.gst_summary.igst_paise || 0)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Grand Billed</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-teal-800">
                    {formatRupees(data.gst_summary.grand_total_paise || 0)}
                  </p>
                </div>
              </div>
            </section>

            {/* Collections vs Supplier Payments */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <section className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">Customer Collections by Mode</h2>
                  <span className="font-mono-tabular text-sm font-semibold text-emerald-700">
                    {formatRupees(totalCollected)}
                  </span>
                </div>
                <div className="mt-4 divide-y divide-slate-100 text-xs">
                  {data.customer_collections.length === 0 ? (
                    <p className="py-4 text-slate-500">No customer payments in selected range.</p>
                  ) : (
                    data.customer_collections.map((row) => (
                      <div key={row.mode} className="flex items-center justify-between py-2.5">
                        <span className="font-medium text-slate-800">
                          {row.mode} · {row.count} receipt{row.count === 1 ? '' : 's'}
                        </span>
                        <span className="font-mono-tabular font-semibold text-slate-900">
                          {formatRupees(row.total_paise)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">Supplier Payouts by Mode</h2>
                  <span className="font-mono-tabular text-sm font-semibold text-slate-900">
                    {formatRupees(totalSupplierPaid)}
                  </span>
                </div>
                <div className="mt-4 divide-y divide-slate-100 text-xs">
                  {data.supplier_payments.length === 0 ? (
                    <p className="py-4 text-slate-500">No supplier payments in selected range.</p>
                  ) : (
                    data.supplier_payments.map((row) => (
                      <div key={row.mode} className="flex items-center justify-between py-2.5">
                        <span className="font-medium text-slate-800">
                          {row.mode} · {row.count} payout{row.count === 1 ? '' : 's'}
                        </span>
                        <span className="font-mono-tabular font-semibold text-slate-900">
                          {formatRupees(row.total_paise)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>

            {/* Outstanding Receivables & Payables */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <section className="rounded-lg border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                  <h2 className="text-sm font-semibold text-slate-900">Outstanding Receivables</h2>
                  <span className="font-mono-tabular text-sm font-semibold text-amber-700">
                    {formatRupees(totalRecDue)}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  {data.outstanding_customers.length === 0 ? (
                    <p className="p-5 text-slate-500">No pending customer receivables.</p>
                  ) : (
                    data.outstanding_customers.map((acc) => (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => onNavigateAccount(acc)}
                        className="flex w-full items-center justify-between px-5 py-3 text-left hover:bg-slate-50"
                      >
                        <div>
                          <p className="font-medium text-slate-900">{acc.name}</p>
                          <p className="font-mono-tabular text-slate-500">{acc.phone || '—'}</p>
                        </div>
                        <span className="font-mono-tabular font-semibold text-amber-700">
                          {formatRupees(acc.current_balance_paise)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </section>

              <section className="rounded-lg border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                  <h2 className="text-sm font-semibold text-slate-900">Outstanding Supplier Payables</h2>
                  <span className="font-mono-tabular text-sm font-semibold text-slate-900">
                    {formatRupees(totalPayDue)}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  {data.outstanding_suppliers.length === 0 ? (
                    <p className="p-5 text-slate-500">No pending supplier payables.</p>
                  ) : (
                    data.outstanding_suppliers.map((acc) => (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => onNavigateAccount(acc)}
                        className="flex w-full items-center justify-between px-5 py-3 text-left hover:bg-slate-50"
                      >
                        <div>
                          <p className="font-medium text-slate-900">{acc.name}</p>
                          <p className="font-mono-tabular text-slate-500">{acc.phone || '—'}</p>
                        </div>
                        <span className="font-mono-tabular font-semibold text-slate-900">
                          {formatRupees(acc.current_balance_paise)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </section>
            </div>
          </>
        )
      )}
    </div>
  );
}
