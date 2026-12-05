/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  Database,
  FileSpreadsheet,
  HardDrive,
  LayoutDashboard,
  Plus,
  Settings,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, openEventStream, type ConnectionState } from './lib/api';
import type { Account, BusinessSettings, DashboardSummary, Invoice } from './shared/types';
import { AccountsView } from './components/AccountsView';
import { BackupView } from './components/BackupView';
import { DashboardView } from './components/DashboardView';
import { InvoicePreviewModal } from './components/InvoicePreviewModal';
import { InvoicesView } from './components/InvoicesView';
import { MessagePrepModal } from './components/MessagePrepModal';
import { MigrationView } from './components/MigrationView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { SyncPairingView } from './components/SyncPairingView';

type NavTab =
  | 'dashboard'
  | 'customers'
  | 'suppliers'
  | 'invoices'
  | 'reports'
  | 'sync'
  | 'migration'
  | 'backups'
  | 'settings';

const NAV_ITEMS: Array<{ id: NavTab; label: string; group: 'Ledger' | 'System'; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', group: 'Ledger', icon: LayoutDashboard },
  { id: 'customers', label: 'Customers Khata', group: 'Ledger', icon: BookOpen },
  { id: 'suppliers', label: 'Suppliers Khata', group: 'Ledger', icon: Building2 },
  { id: 'invoices', label: 'GST Invoices', group: 'Ledger', icon: FileSpreadsheet },
  { id: 'reports', label: 'Financial Reports', group: 'Ledger', icon: BarChart3 },
  { id: 'sync', label: 'Wi-Fi & Android Sync', group: 'System', icon: Wifi },
  { id: 'migration', label: 'Android Migration', group: 'System', icon: Database },
  { id: 'backups', label: 'Backup & Restore', group: 'System', icon: HardDrive },
  { id: 'settings', label: 'Business Settings', group: 'System', icon: Settings },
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

  const handleOpenInvoicePreview = useCallback(async (invoiceId: string) => {
    try {
      const res = await api.getInvoice(invoiceId);
      setPreviewInvoice(res);
    } catch (err) {
      showToast((err as Error).message);
    }
  }, [showToast]);

  const handleStartNewInvoice = useCallback((accountId?: string) => {
    setActiveTab('invoices');
    setInvoiceBuilderTrigger(accountId || '__NEW__');
  }, []);

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Left Navigation Sidebar (256px) */}
      <aside className="no-print hidden md:flex md:w-64 md:flex-col md:sticky md:top-0 md:h-screen border-r border-slate-200 bg-white shrink-0">
        <div className="flex h-16 items-center px-5 border-b border-slate-200">
          <span className="font-display text-base font-bold tracking-tight text-teal-800 whitespace-nowrap">
            Happy Pharmacy Khata
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6" aria-label="Main Navigation">
          {(['Ledger', 'System'] as const).map((group) => (
            <div key={group} className="space-y-1">
              <p className="px-2.5 text-[11px] font-medium text-slate-400">{group}</p>
              {NAV_ITEMS.filter((item) => item.group === group).map((item) => {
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
            </div>
          ))}
        </nav>

        {/* Live Local Server Connection Status */}
        <div className="border-t border-slate-200 px-4 py-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
              {connectionState === 'connected' ? (
                <>
                  <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
                  Local Host Connected
                </>
              ) : connectionState === 'reconnecting' ? (
                <>
                  <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
                  Reconnecting...
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-red-600" />
                  Server Unavailable
                </>
              )}
            </span>
          </div>
          <p className="mt-1 font-mono-tabular text-[11px] text-slate-500">
            SQLite WAL · Sync #{latestCursor}
          </p>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-Zone Top Bar */}
        <header className="no-print sticky top-0 z-20 flex h-16 items-center justify-between gap-6 border-b border-slate-200 bg-white px-6">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-lg font-semibold text-slate-900 truncate">{activeNavMeta.label}</h1>
          </div>

          {/* Mobile quick tab switcher */}
          <div className="md:hidden">
            <select
              aria-label="Navigate section"
              value={activeTab}
              onChange={(e) => setActiveTab(e.target.value as NavTab)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              {NAV_ITEMS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => handleStartNewInvoice()}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              New GST Invoice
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

          {activeTab === 'sync' && (
            <SyncPairingView
              connectionState={connectionState}
              refreshSignal={refreshSignal}
              onDataMutated={handleDataMutated}
            />
          )}

          {activeTab === 'migration' && <MigrationView onDataMutated={handleDataMutated} />}

          {activeTab === 'backups' && <BackupView onDataMutated={handleDataMutated} />}

          {activeTab === 'settings' && (
            <SettingsView refreshSignal={refreshSignal} onDataMutated={handleDataMutated} />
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
