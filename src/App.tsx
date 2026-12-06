/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  FileSpreadsheet,
  LayoutDashboard,
  Plus,
  Settings,
  WifiOff,
} from 'lucide-react';
import { api, openEventStream, type ConnectionState } from './lib/api';
import { useTheme } from './lib/useTheme';
import type { Account, BusinessSettings, DashboardSummary, Invoice } from './shared/types';
import { AccountsView } from './components/AccountsView';
import { DashboardView } from './components/DashboardView';
import { InvoicePreviewModal } from './components/InvoicePreviewModal';
import { InvoicesView } from './components/InvoicesView';
import { MessagePrepModal } from './components/MessagePrepModal';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';

type NavTab = 'dashboard' | 'customers' | 'suppliers' | 'invoices' | 'reports' | 'settings';

const NAV_ITEMS: Array<{ id: Exclude<NavTab, 'settings'>; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'customers', label: 'Customers Khata', icon: BookOpen },
  { id: 'suppliers', label: 'Suppliers Khata', icon: Building2 },
  { id: 'invoices', label: 'GST Invoices', icon: FileSpreadsheet },
  { id: 'reports', label: 'Financial Reports', icon: BarChart3 },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('reconnecting');
  const [latestCursor, setLatestCursor] = useState(0);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummary | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(true);
  const [serverError, setServerError] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const [invoiceBuilderTrigger, setInvoiceBuilderTrigger] = useState<string | null>(null);
  const [previewInvoice, setPreviewInvoice] = useState<{ invoice: Invoice; settings: BusinessSettings } | null>(null);
  const [quickRemindAccount, setQuickRemindAccount] = useState<Account | null>(null);
  const { palette, appearance, resolvedMode, systemPrefersDark, setPalette, setAppearance } = useTheme();

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3500);
  }, []);

  const refreshDashboard = useCallback(async () => {
    setLoadingDashboard(true);
    setServerError('');
    try {
      const res = await api.getDashboard();
      setDashboardSummary(res.summary);
      setLatestCursor(res.latest_cursor);
    } catch (err) {
      setServerError((err as Error).message);
    } finally {
      setLoadingDashboard(false);
    }
  }, []);

  useEffect(() => {
    refreshDashboard();
  }, [refreshDashboard, refreshSignal]);

  // Real SSE live sync subscription
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    openEventStream({
      onStateChange: (state) => {
        setConnectionState(state);
        if (state === 'connected') {
          setServerError('');
        }
      },
      onSyncEvent: (evt) => {
        if (typeof evt.data.latest_cursor === 'number') {
          setLatestCursor(evt.data.latest_cursor);
        }
        if (typeof evt.data.cursor === 'number') {
          setLatestCursor(evt.data.cursor);
        }
        if (evt.type === 'change' || evt.type === 'sync:reset') {
          setRefreshSignal((s) => s + 1);
          if (evt.data.source_device_id && evt.data.source_device_id !== 'desktop-web') {
            showToast(`Synced update from Android (${String(evt.data.entity_type || 'khata')}).`);
          }
        } else if (evt.type === 'device:status') {
          setRefreshSignal((s) => s + 1);
        }
      },
    }).then((fn) => {
      cleanup = fn;
    });

    return () => {
      cleanup?.();
    };
  }, [showToast]);

  const handleDataMutated = useCallback(
    (msg: string) => {
      setRefreshSignal((s) => s + 1);
      showToast(msg);
    },
    [showToast],
  );

  const handleNavigateAccount = useCallback((acc: Account) => {
    if (acc.account_type === 'CUSTOMER') {
      setSelectedCustomerId(acc.id);
      setActiveTab('customers');
    } else {
      setSelectedSupplierId(acc.id);
      setActiveTab('suppliers');
    }
  }, []);

  const handleOpenInvoicePreview = useCallback(
    async (invoiceId: string) => {
      try {
        const res = await api.getInvoice(invoiceId);
        setPreviewInvoice(res);
      } catch (err) {
        showToast((err as Error).message);
      }
    },
    [showToast],
  );

  const handleStartNewInvoice = useCallback((accountId?: string) => {
    setActiveTab('invoices');
    setInvoiceBuilderTrigger(accountId || '__NEW__');
  }, []);

  const pageTitle =
    activeTab === 'settings'
      ? 'Settings'
      : NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Dashboard';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Left Navigation Sidebar (256px) */}
      <aside className="no-print hidden md:flex md:w-64 md:flex-col md:sticky md:top-0 md:h-screen border-r border-slate-200 bg-white shrink-0">
        <div className="flex h-16 items-center px-5 border-b border-slate-200">
          <span className="font-display text-base font-bold tracking-tight text-teal-800 whitespace-nowrap">
            Happy Pharmacy Khata
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Main Navigation">
          <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-400">Ledger</p>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 text-teal-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Live Local Server Status & Settings Icon */}
        <div className="border-t border-slate-200 px-3 py-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 px-1">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                {connectionState === 'connected' ? (
                  <>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" aria-hidden="true" />
                    <span className="truncate">Local Host Connected</span>
                  </>
                ) : connectionState === 'reconnecting' ? (
                  <>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                    <span className="truncate">Reconnecting...</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3.5 w-3.5 shrink-0 text-red-600" />
                    <span className="truncate">Server Unavailable</span>
                  </>
                )}
              </span>
              <p className="mt-0.5 font-mono-tabular text-[11px] text-slate-500">
                SQLite WAL · Sync #{latestCursor}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              aria-label="Open Settings"
              title="Settings"
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border transition-colors ${
                activeTab === 'settings'
                  ? 'border-teal-700 bg-teal-50 text-teal-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean Responsive Top Bar */}
        <header className="no-print sticky top-0 z-20 flex h-16 items-center justify-between gap-3 sm:gap-6 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-base sm:text-lg font-semibold text-slate-900 truncate">{pageTitle}</h1>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {/* Mobile & small tablet quick nav */}
            <div className="md:hidden flex items-center gap-1.5">
              <select
                aria-label="Navigate section"
                value={activeTab}
                onChange={(e) => setActiveTab(e.target.value as NavTab)}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                {NAV_ITEMS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
                <option value="settings">Settings</option>
              </select>
              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                aria-label="Mobile Settings"
                title="Settings"
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
                  activeTab === 'settings'
                    ? 'border-teal-700 bg-teal-50 text-teal-800'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                <Settings className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleStartNewInvoice()}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3 sm:px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New GST Invoice</span>
              <span className="sm:hidden">New Bill</span>
            </button>
          </div>
        </header>

        {/* Server Offline Banner */}
        {serverError && (
          <div className="no-print border-b border-red-200 bg-red-50 px-6 py-3 text-xs text-red-800 flex items-center justify-between gap-4">
            <span>{serverError}</span>
            <button
              type="button"
              onClick={refreshDashboard}
              className="rounded border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
            >
              Retry Connection
            </button>
          </div>
        )}

        {/* Main Workspace Canvas */}
        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'dashboard' && (
            <DashboardView
              summary={dashboardSummary}
              loading={loadingDashboard}
              onNavigateAccount={handleNavigateAccount}
              onRemindAccount={(acc) => setQuickRemindAccount(acc)}
              onOpenNewInvoice={() => handleStartNewInvoice()}
              onNavigateTab={(t) => setActiveTab(t as NavTab)}
            />
          )}

          {activeTab === 'customers' && (
            <AccountsView
              accountType="CUSTOMER"
              selectedAccountId={selectedCustomerId}
              onSelectAccountId={setSelectedCustomerId}
              refreshSignal={refreshSignal}
              onDataMutated={handleDataMutated}
              onCreateInvoiceForAccount={(accId) => handleStartNewInvoice(accId)}
              onViewInvoice={handleOpenInvoicePreview}
            />
          )}

          {activeTab === 'suppliers' && (
            <AccountsView
              accountType="SUPPLIER"
              selectedAccountId={selectedSupplierId}
              onSelectAccountId={setSelectedSupplierId}
              refreshSignal={refreshSignal}
              onDataMutated={handleDataMutated}
              onCreateInvoiceForAccount={(accId) => handleStartNewInvoice(accId)}
              onViewInvoice={handleOpenInvoicePreview}
            />
          )}

          {activeTab === 'invoices' && (
            <InvoicesView
              refreshSignal={refreshSignal}
              initialOpenCreateForAccountId={invoiceBuilderTrigger}
              onConsumedInitialCreate={() => setInvoiceBuilderTrigger(null)}
              onViewInvoice={handleOpenInvoicePreview}
              onDataMutated={handleDataMutated}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsView refreshSignal={refreshSignal} onNavigateAccount={handleNavigateAccount} />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              connectionState={connectionState}
              refreshSignal={refreshSignal}
              onDataMutated={handleDataMutated}
              palette={palette}
              appearance={appearance}
              resolvedMode={resolvedMode}
              systemPrefersDark={systemPrefersDark}
              onChangePalette={setPalette}
              onChangeAppearance={setAppearance}
            />
          )}
        </main>
      </div>

      {/* Live Completion Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed bottom-5 right-5 z-50 rounded-md border border-slate-800 bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}

      {previewInvoice && (
        <InvoicePreviewModal
          invoice={previewInvoice.invoice}
          settings={previewInvoice.settings}
          onClose={() => setPreviewInvoice(null)}
        />
      )}

      {quickRemindAccount && (
        <MessagePrepModal
          account={quickRemindAccount}
          defaultTemplate="PAYMENT_REMINDER"
          onClose={() => setQuickRemindAccount(null)}
        />
      )}
    </div>
  );
}
