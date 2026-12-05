import { ArrowRight, MessageSquare } from 'lucide-react';
import { formatRupees } from '../shared/money';
import type { Account, DashboardSummary } from '../shared/types';
import { SurfaceCard } from './ui/ThemePrimitives';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  onNavigateAccount: (account: Account) => void;
  onRemindAccount: (account: Account) => void;
  onOpenNewInvoice: () => void;
  onNavigateTab: (tab: string) => void;
}

export function DashboardView({
  summary,
  loading,
  onNavigateAccount,
  onRemindAccount,
  onOpenNewInvoice,
  onNavigateTab,
}: DashboardViewProps) {
  if (loading && !summary) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-lg border border-slate-200 bg-white p-5 animate-pulse" />
          ))}
        </div>
        <div className="h-80 rounded-lg border border-slate-200 bg-white animate-pulse" />
      </div>
    );
  }

  if (!summary) return null;

  return (
    <div className="space-y-6">
      {/* 4-Column Financial KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <SurfaceCard accent="primary" className="p-5">
          <p className="text-xs font-medium text-slate-500">Customer Receivables</p>
          <p className="mt-2 font-mono-tabular text-2xl font-semibold text-slate-900">
            {formatRupees(summary.total_receivable_paise)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {summary.overdue_customers_count} due accounts · {summary.customer_count} total customers
          </p>
        </SurfaceCard>

        <SurfaceCard accent="secondary" className="p-5">
          <p className="text-xs font-medium text-slate-500">Supplier Payables</p>
          <p className="mt-2 font-mono-tabular text-2xl font-semibold text-slate-900">
            {formatRupees(summary.total_payable_paise)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {summary.supplier_count} active suppliers
          </p>
        </SurfaceCard>

        <SurfaceCard accent="success" className="p-5">
          <p className="text-xs font-medium text-slate-500">Today&apos;s Collections</p>
          <p className="mt-2 font-mono-tabular text-2xl font-semibold text-emerald-700">
            {formatRupees(summary.today_collections_paise)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            Today&apos;s GST billed: <span className="font-mono-tabular">{formatRupees(summary.today_billed_paise)}</span>
          </p>
        </SurfaceCard>

        <SurfaceCard accent="accent" className="p-5">
          <p className="text-xs font-medium text-slate-500">This Month Billed</p>
          <p className="mt-2 font-mono-tabular text-2xl font-semibold text-slate-900">
            {formatRupees(summary.month_billed_paise)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {summary.invoice_count_month} {summary.invoice_count_month === 1 ? 'invoice' : 'invoices'} · GST{' '}
            <span className="font-mono-tabular">{formatRupees(summary.month_gst_paise)}</span>
          </p>
        </SurfaceCard>
      </div>

      {/* Main Split: Recent Activity + Due Follow-ups */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <section className="xl:col-span-2 rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recent Khata Activity</h2>
              <p className="text-xs text-slate-500">Append-only entries synced across desktop and Android</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('reports')}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
            >
              View Reports
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {summary.recent_entries.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <p className="text-sm text-slate-600">No ledger transactions recorded yet.</p>
              <button
                type="button"
                onClick={onOpenNewInvoice}
                className="mt-3 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                Create First GST Invoice
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="px-4 py-2.5 font-medium">Date</th>
                    <th className="px-4 py-2.5 font-medium">Account</th>
                    <th className="px-4 py-2.5 font-medium">Entry</th>
                    <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                    <th className="px-4 py-2.5 text-right font-medium">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.recent_entries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono-tabular text-slate-600 whitespace-nowrap">
                        {entry.entry_date}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{entry.account_name}</div>
                        <div className="text-[11px] text-slate-500">
                          {entry.account_type === 'CUSTOMER' ? 'Customer' : 'Supplier'}
                          {entry.reference_no ? ` · ${entry.reference_no}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        <span
                          className={
                            entry.entry_type === 'REVERSAL'
                              ? 'font-medium text-red-700'
                              : entry.entry_type === 'PAYMENT'
                                ? 'font-medium text-emerald-700'
                                : 'text-slate-700'
                          }
                        >
                          {entry.entry_type}
                        </span>
                        {entry.payment_mode ? ` · ${entry.payment_mode}` : ''}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono-tabular font-medium whitespace-nowrap ${
                          entry.signed_delta_paise < 0 ? 'text-emerald-700' : 'text-slate-900'
                        }`}
                      >
                        {entry.direction} {formatRupees(entry.amount_paise)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular text-slate-700 whitespace-nowrap">
                        {formatRupees(entry.running_balance_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="space-y-6">
          <section className="rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Outstanding Customers</h2>
              <button
                type="button"
                onClick={() => onNavigateTab('customers')}
                className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
              >
                All Customers
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {summary.top_due_customers.length === 0 ? (
                <p className="px-5 py-6 text-xs text-slate-500">All customer accounts are settled.</p>
              ) : (
                summary.top_due_customers.map((acc) => (
                  <div key={acc.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <button
                      type="button"
                      onClick={() => onNavigateAccount(acc)}
                      className="min-w-0 text-left hover:text-teal-700"
                    >
                      <p className="truncate text-sm font-medium text-slate-900">{acc.name}</p>
                      <p className="font-mono-tabular text-xs text-slate-500">{acc.phone || 'No phone'}</p>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono-tabular text-sm font-semibold text-amber-700">
                        {formatRupees(acc.current_balance_paise)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemindAccount(acc)}
                        aria-label={`Send reminder to ${acc.name}`}
                        className="rounded border border-slate-200 p-1.5 text-slate-600 hover:border-teal-600 hover:text-teal-700"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Supplier Dues</h2>
              <button
                type="button"
                onClick={() => onNavigateTab('suppliers')}
                className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
              >
                All Suppliers
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {summary.top_due_suppliers.length === 0 ? (
                <p className="px-5 py-6 text-xs text-slate-500">No pending supplier balances.</p>
              ) : (
                summary.top_due_suppliers.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => onNavigateAccount(acc)}
                    className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{acc.name}</p>
                      <p className="font-mono-tabular text-xs text-slate-500">{acc.phone || 'No phone'}</p>
                    </div>
                    <span className="font-mono-tabular text-sm font-semibold text-slate-900 shrink-0">
                      {formatRupees(acc.current_balance_paise)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
