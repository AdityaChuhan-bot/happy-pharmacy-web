import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  Edit3,
  FileText,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { api, ApiError, downloadProtectedFile } from '../lib/api';
import { formatRupees, rupeesToPaise } from '../shared/money';
import type {
  Account,
  AccountType,
  Invoice,
  LedgerDirection,
  LedgerEntry,
  PaymentMode,
} from '../shared/types';
import { MessagePrepModal } from './MessagePrepModal';

interface AccountsViewProps {
  accountType: AccountType;
  selectedAccountId: string | null;
  onSelectAccountId: (id: string | null) => void;
  refreshSignal: number;
  onDataMutated: (toastMessage: string) => void;
  onCreateInvoiceForAccount: (accountId: string) => void;
  onViewInvoice: (invoiceId: string) => void;
}

export function AccountsView({
  accountType,
  selectedAccountId,
  onSelectAccountId,
  refreshSignal,
  onDataMutated,
  onCreateInvoiceForAccount,
  onViewInvoice,
}: AccountsViewProps) {
  const isCustomer = accountType === 'CUSTOMER';
  const label = isCustomer ? 'Customer' : 'Supplier';

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [search, setSearch] = useState('');
  const [dueOnly, setDueOnly] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState('');

  const [selectedAccount, setSelectedAccount] = useState<Account | null>(null);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [accountInvoices, setAccountInvoices] = useState<Invoice[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Modals
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [showEntryModal, setShowEntryModal] = useState<'PAYMENT' | 'MANUAL' | null>(null);
  const [reversingEntry, setReversingEntry] = useState<LedgerEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [messageModal, setMessageModal] = useState<{
    account: Account;
    template: 'PAYMENT_REMINDER' | 'PAYMENT_RECEIPT';
    amountPaise?: number;
    entryDate?: string;
  } | null>(null);
  const [showStatementModal, setShowStatementModal] = useState(false);

  // Statement state
  const today = new Date().toISOString().slice(0, 10);
  const [stmtFrom, setStmtFrom] = useState(`${today.slice(0, 4)}-04-01`);
  const [stmtTo, setStmtTo] = useState(today);
  const [statementData, setStatementData] = useState<Awaited<ReturnType<typeof api.getAccountStatement>> | null>(null);

  // Account form state
  const [formName, setFormName] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formAddress, setFormAddress] = useState('');
  const [formGstin, setFormGstin] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formOpening, setFormOpening] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  // Ledger Entry form state
  const [entryAmount, setEntryAmount] = useState('');
  const [entryDirection, setEntryDirection] = useState<LedgerDirection>(isCustomer ? 'CR' : 'DR');
  const [entryMode, setEntryMode] = useState<PaymentMode>('CASH');
  const [entryRef, setEntryRef] = useState('');
  const [entryDate, setEntryDate] = useState(today);
  const [entryNotes, setEntryNotes] = useState('');
  const [entryInvoiceId, setEntryInvoiceId] = useState('');

  const loadAccounts = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const res = await api.listAccounts({ type: accountType, q: search, dueOnly });
      setAccounts(res.accounts);
      if (selectedAccountId && !res.accounts.some((a) => a.id === selectedAccountId)) {
        // keep detail loaded even if filtered out, or select first when empty
      } else if (!selectedAccountId && res.accounts.length > 0) {
        onSelectAccountId(res.accounts[0].id);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingList(false);
    }
  }, [accountType, search, dueOnly, selectedAccountId, onSelectAccountId]);

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    try {
      const res = await api.getAccountLedger(id);
      setSelectedAccount(res.account);
      setEntries(res.entries);
      setAccountInvoices(res.invoices);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts, refreshSignal]);

  useEffect(() => {
    if (selectedAccountId) {
      loadDetail(selectedAccountId);
    } else {
      setSelectedAccount(null);
      setEntries([]);
      setAccountInvoices([]);
    }
  }, [selectedAccountId, loadDetail, refreshSignal]);

  const openCreateModal = () => {
    setEditingAccount(null);
    setFormName('');
    setFormPhone('');
    setFormAddress('');
    setFormGstin('');
    setFormNotes('');
    setFormOpening('');
    setModalError('');
    setShowAccountModal(true);
  };

  const openEditModal = (acc: Account) => {
    setEditingAccount(acc);
    setFormName(acc.name);
    setFormPhone(acc.phone);
    setFormAddress(acc.address);
    setFormGstin(acc.gstin);
    setFormNotes(acc.notes);
    setFormOpening('');
    setModalError('');
    setShowAccountModal(true);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      setModalError(`${label} name is required.`);
      return;
    }
    setSubmitting(true);
    setModalError('');
    try {
      if (editingAccount) {
        const res = await api.updateAccount(
          editingAccount.id,
          {
            name: formName.trim(),
            phone: formPhone.trim(),
            address: formAddress.trim(),
            gstin: formGstin.trim(),
            notes: formNotes.trim(),
          },
          editingAccount.version,
        );
        setSelectedAccount(res.account);
        setShowAccountModal(false);
        onDataMutated(`${label} "${res.account.name}" updated.`);
      } else {
        const openingPaise = formOpening.trim() ? rupeesToPaise(formOpening) : 0;
        const res = await api.createAccount({
          account_type: accountType,
          name: formName.trim(),
          phone: formPhone.trim(),
          address: formAddress.trim(),
          gstin: formGstin.trim(),
          notes: formNotes.trim(),
          opening_balance_paise: openingPaise,
        });
        setShowAccountModal(false);
        onSelectAccountId(res.account.id);
        onDataMutated(`${label} "${res.account.name}" added to central khata.`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setModalError(
          'Version conflict: this account was edited on Android while you had this form open. Close and reopen to see the latest version.',
        );
      } else {
        setModalError((err as Error).message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openEntryDialog = (mode: 'PAYMENT' | 'MANUAL') => {
    setEntryAmount('');
    setEntryDirection(mode === 'PAYMENT' ? (isCustomer ? 'CR' : 'DR') : isCustomer ? 'DR' : 'CR');
    setEntryMode('CASH');
    setEntryRef('');
    setEntryDate(today);
    setEntryNotes('');
    setEntryInvoiceId('');
    setModalError('');
    setShowEntryModal(mode);
  };

  const handleSaveLedgerEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccount) return;
    let amountPaise = 0;
    try {
      amountPaise = rupeesToPaise(entryAmount);
    } catch {
      setModalError('Enter a valid amount in rupees.');
      return;
    }
    if (amountPaise <= 0) {
      setModalError('Amount must be greater than zero.');
      return;
    }

    setSubmitting(true);
    setModalError('');
    try {
      const entryType =
        showEntryModal === 'PAYMENT' ? 'PAYMENT' : entryDirection === 'DR' ? 'DEBIT' : 'CREDIT';
      const res = await api.createLedgerEntry({
        account_id: selectedAccount.id,
        entry_type: entryType,
        direction: entryDirection,
        amount_paise: amountPaise,
        payment_mode: showEntryModal === 'PAYMENT' ? entryMode : null,
        reference_no: entryRef.trim(),
        invoice_id: showEntryModal === 'PAYMENT' && entryInvoiceId ? entryInvoiceId : null,
        entry_date: entryDate,
        notes: entryNotes.trim() || (showEntryModal === 'PAYMENT' ? 'Payment recorded' : 'Manual khata entry'),
      });
      setShowEntryModal(null);
      setSelectedAccount(res.account);
      await loadDetail(selectedAccount.id);
      onDataMutated(
        `${entryType === 'PAYMENT' ? 'Payment' : 'Ledger entry'} of ${formatRupees(amountPaise)} saved.`,
      );
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reversingEntry || !selectedAccount) return;
    setSubmitting(true);
    setModalError('');
    try {
      const res = await api.reverseLedgerEntry(
        reversingEntry.id,
        reverseReason.trim() || 'Corrected mistaken entry',
      );
      setReversingEntry(null);
      setReverseReason('');
      setSelectedAccount(res.account);
      await loadDetail(selectedAccount.id);
      onDataMutated(`Reversal entry posted for #${reversingEntry.seq_no}.`);
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const loadStatement = async (accId: string, from: string, to: string) => {
    try {
      const data = await api.getAccountStatement(accId, from, to);
      setStatementData(data);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const openStatement = () => {
    if (!selectedAccount) return;
    setShowStatementModal(true);
    loadStatement(selectedAccount.id, stmtFrom, stmtTo);
  };

  const totalDue = accounts.reduce(
    (sum, a) => sum + (a.current_balance_paise > 0 ? a.current_balance_paise : 0),
    0,
  );
  const unpaidInvoices = accountInvoices.filter(
    (i) => i.status === 'FINALIZED' && i.balance_due_paise > 0,
  );

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Directory Rail */}
        <section className="lg:col-span-4 rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">{label} Directory</h2>
                <p className="text-xs text-slate-500">
                  {accounts.length} accounts · Total {isCustomer ? 'receivable' : 'payable'}{' '}
                  <span className="font-mono-tabular font-medium text-slate-800">{formatRupees(totalDue)}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add {label}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  aria-label={`Search ${label.toLowerCase()}s`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${label.toLowerCase()} name or phone...`}
                  className="w-full rounded-md border border-slate-300 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setDueOnly((d) => !d)}
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  dueOnly
                    ? 'border-teal-700 bg-teal-50 text-teal-800'
                    : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                Due Only
              </button>
            </div>
          </div>

          <div className="max-h-[640px] overflow-y-auto divide-y divide-slate-100">
            {loadingList && accounts.length === 0 ? (
              <div className="p-5 space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-12 rounded bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : accounts.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-xs text-slate-500">No {label.toLowerCase()} accounts match your filter.</p>
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Create {label}
                </button>
              </div>
            ) : (
              accounts.map((acc) => {
                const active = selectedAccountId === acc.id;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => onSelectAccountId(acc.id)}
                    className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors ${
                      active ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className={`truncate text-sm font-medium ${active ? 'text-teal-900' : 'text-slate-900'}`}>
                        {acc.name}
                      </p>
                      <p className="truncate font-mono-tabular text-xs text-slate-500">
                        {acc.phone || 'No phone'}
                        {acc.gstin ? ` · ${acc.gstin}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`font-mono-tabular text-sm font-semibold ${
                          acc.current_balance_paise > 0
                            ? isCustomer
                              ? 'text-amber-700'
                              : 'text-slate-900'
                            : 'text-emerald-700'
                        }`}
                      >
                        {formatRupees(acc.current_balance_paise)}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {acc.current_balance_paise > 0
                          ? isCustomer
                            ? 'Due'
                            : 'Payable'
                          : acc.current_balance_paise < 0
                            ? 'Advance'
                            : 'Settled'}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right Ledger Workspace */}
        <section className="lg:col-span-8 rounded-lg border border-slate-200 bg-white">
          {!selectedAccount ? (
            <div className="p-12 text-center text-sm text-slate-500">
              Select a {label.toLowerCase()} from the directory to view their khata ledger and payment history.
            </div>
          ) : (
            <div>
              {/* Account Header */}
              <div className="border-b border-slate-200 p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-semibold text-slate-900">{selectedAccount.name}</h2>
                      <button
                        type="button"
                        onClick={() => openEditModal(selectedAccount)}
                        aria-label={`Edit ${selectedAccount.name}`}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-slate-600">
                      <span className="font-mono-tabular">{selectedAccount.phone || 'No phone'}</span>
                      {selectedAccount.address ? ` · ${selectedAccount.address}` : ''}
                      {selectedAccount.gstin ? ` · GSTIN ${selectedAccount.gstin}` : ''}
                    </p>
                    {selectedAccount.notes && (
                      <p className="text-xs text-slate-500">{selectedAccount.notes}</p>
                    )}
                  </div>

                  <div className="text-right">
                    <p className="text-xs text-slate-500">
                      {isCustomer ? 'Current Receivable Balance' : 'Current Payable Balance'}
                    </p>
                    <p
                      className={`mt-0.5 font-mono-tabular text-2xl font-semibold ${
                        selectedAccount.current_balance_paise > 0
                          ? isCustomer
                            ? 'text-amber-700'
                            : 'text-slate-900'
                          : 'text-emerald-700'
                      }`}
                    >
                      {formatRupees(selectedAccount.current_balance_paise)}
                    </p>
                  </div>
                </div>

                {/* Action Bar */}
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={() => openEntryDialog('PAYMENT')}
                    className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
                  >
                    {isCustomer ? 'Record Payment' : 'Pay Supplier'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEntryDialog('MANUAL')}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    Credit / Debit
                  </button>
                  {isCustomer && (
                    <button
                      type="button"
                      onClick={() => onCreateInvoiceForAccount(selectedAccount.id)}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      New GST Invoice
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={openStatement}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Statement
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMessageModal({
                        account: selectedAccount,
                        template: 'PAYMENT_REMINDER',
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    WhatsApp / SMS
                  </button>
                </div>
              </div>

              {/* Chronological Append-Only Ledger Table */}
              <div className="overflow-x-auto">
                {loadingDetail && entries.length === 0 ? (
                  <div className="p-6 space-y-2">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-10 rounded bg-slate-100 animate-pulse" />
                    ))}
                  </div>
                ) : entries.length === 0 ? (
                  <div className="p-10 text-center text-xs text-slate-500">
                    No ledger entries yet for {selectedAccount.name}. Record a payment, credit/debit, or invoice above.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                        <th className="px-4 py-2.5 font-medium">Date · #</th>
                        <th className="px-4 py-2.5 font-medium">Particulars</th>
                        <th className="px-4 py-2.5 text-right font-medium">Debit (DR)</th>
                        <th className="px-4 py-2.5 text-right font-medium">Credit (CR)</th>
                        <th className="px-4 py-2.5 text-right font-medium">Running Bal</th>
                        <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {entries.map((entry) => (
                        <tr
                          key={entry.id}
                          className={`hover:bg-slate-50/70 ${entry.is_reversed ? 'opacity-60' : ''}`}
                        >
                          <td className="px-4 py-2.5 font-mono-tabular whitespace-nowrap text-slate-600">
                            <div>{entry.entry_date}</div>
                            <div className="text-[11px] text-slate-400">#{entry.seq_no}</div>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`font-medium ${
                                  entry.entry_type === 'REVERSAL'
                                    ? 'text-red-700'
                                    : entry.entry_type === 'PAYMENT'
                                      ? 'text-emerald-700'
                                      : 'text-slate-900'
                                }`}
                              >
                                {entry.entry_type}
                              </span>
                              {entry.payment_mode && (
                                <span className="text-slate-500">· {entry.payment_mode}</span>
                              )}
                              {entry.invoice_id && entry.invoice_number && (
                                <button
                                  type="button"
                                  onClick={() => onViewInvoice(entry.invoice_id!)}
                                  className="font-mono-tabular text-teal-700 underline hover:text-teal-800"
                                >
                                  {entry.invoice_number}
                                </button>
                              )}
                              {entry.is_reversed && (
                                <span className="text-[11px] font-medium text-red-600">· Reversed</span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {entry.notes || entry.reference_no || '—'}
                              {entry.source_device_id !== 'desktop-web' ? ` · via ${entry.source_device_id}` : ''}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono-tabular whitespace-nowrap text-slate-900">
                            {entry.direction === 'DR' ? formatRupees(entry.amount_paise) : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono-tabular whitespace-nowrap text-emerald-700">
                            {entry.direction === 'CR' ? formatRupees(entry.amount_paise) : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono-tabular font-medium whitespace-nowrap text-slate-900">
                            {formatRupees(entry.running_balance_paise)}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {entry.entry_type === 'PAYMENT' && !entry.is_reversed && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMessageModal({
                                      account: selectedAccount,
                                      template: 'PAYMENT_RECEIPT',
                                      amountPaise: entry.amount_paise,
                                      entryDate: entry.entry_date,
                                    })
                                  }
                                  aria-label={`Send receipt for entry #${entry.seq_no}`}
                                  className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:border-teal-600 hover:text-teal-700"
                                >
                                  Receipt
                                </button>
                              )}
                              {entry.entry_type !== 'REVERSAL' && entry.entry_type !== 'OPENING' && !entry.is_reversed && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReversingEntry(entry);
                                    setReverseReason('');
                                    setModalError('');
                                  }}
                                  aria-label={`Reverse entry #${entry.seq_no}`}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-red-700 hover:border-red-300 hover:bg-red-50"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Reverse
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Create / Edit Account Modal */}
      {showAccountModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={editingAccount ? `Edit ${label}` : `Add ${label}`}
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingAccount ? `Edit ${label}` : `New ${label} Account`}
              </h3>
              <button
                type="button"
                onClick={() => setShowAccountModal(false)}
                aria-label="Close account dialog"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveAccount} className="space-y-3.5 p-5">
              {modalError && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label htmlFor="acc-name" className="mb-1 block text-xs font-medium text-slate-700">
                  {label} Name *
                </label>
                <input
                  id="acc-name"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="acc-phone" className="mb-1 block text-xs font-medium text-slate-700">
                    Phone Number
                  </label>
                  <input
                    id="acc-phone"
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="10-digit mobile"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-teal-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="acc-gstin" className="mb-1 block text-xs font-medium text-slate-700">
                    GSTIN (optional)
                  </label>
                  <input
                    id="acc-gstin"
                    value={formGstin}
                    onChange={(e) => setFormGstin(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular uppercase focus:border-teal-700 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="acc-address" className="mb-1 block text-xs font-medium text-slate-700">
                  Address
                </label>
                <input
                  id="acc-address"
                  value={formAddress}
                  onChange={(e) => setFormAddress(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
              </div>
              {!editingAccount && (
                <div>
                  <label htmlFor="acc-opening" className="mb-1 block text-xs font-medium text-slate-700">
                    Opening Balance (₹, optional)
                  </label>
                  <input
                    id="acc-opening"
                    type="number"
                    step="0.01"
                    value={formOpening}
                    onChange={(e) => setFormOpening(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-teal-700 focus:outline-none"
                  />
                </div>
              )}
              <div>
                <label htmlFor="acc-notes" className="mb-1 block text-xs font-medium text-slate-700">
                  Notes
                </label>
                <input
                  id="acc-notes"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAccountModal(false)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : editingAccount ? 'Save Changes' : `Create ${label}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Payment / Add Credit-Debit Modal */}
      {showEntryModal && selectedAccount && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={showEntryModal === 'PAYMENT' ? 'Record Payment' : 'Add Credit or Debit Entry'}
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {showEntryModal === 'PAYMENT'
                    ? isCustomer
                      ? 'Record Customer Payment'
                      : 'Record Supplier Payment'
                    : 'Add Credit / Debit Entry'}
                </h3>
                <p className="text-xs text-slate-500">
                  {selectedAccount.name} · Current balance{' '}
                  <span className="font-mono-tabular">{formatRupees(selectedAccount.current_balance_paise)}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowEntryModal(null)}
                aria-label="Close entry dialog"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveLedgerEntry} className="space-y-3.5 p-5">
              {modalError && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {modalError}
                </div>
              )}

              {showEntryModal === 'MANUAL' && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-700">Transaction Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setEntryDirection('DR')}
                      className={`rounded-md border px-3 py-2 text-xs font-medium ${
                        entryDirection === 'DR'
                          ? 'border-teal-700 bg-teal-50 text-teal-900'
                          : 'border-slate-300 bg-white text-slate-700'
                      }`}
                    >
                      Debit (DR){isCustomer ? ' — Adds Due' : ' — Reduces Payable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEntryDirection('CR')}
                      className={`rounded-md border px-3 py-2 text-xs font-medium ${
                        entryDirection === 'CR'
                          ? 'border-teal-700 bg-teal-50 text-teal-900'
                          : 'border-slate-300 bg-white text-slate-700'
                      }`}
                    >
                      Credit (CR){isCustomer ? ' — Reduces Due' : ' — Adds Payable'}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="entry-amount" className="mb-1 block text-xs font-medium text-slate-700">
                    Amount (₹) *
                  </label>
                  <input
                    id="entry-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={entryAmount}
                    onChange={(e) => setEntryAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-teal-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="entry-date" className="mb-1 block text-xs font-medium text-slate-700">
                    Date
                  </label>
                  <input
                    id="entry-date"
                    type="date"
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-teal-700 focus:outline-none"
                  />
                </div>
              </div>

              {showEntryModal === 'PAYMENT' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="entry-mode" className="mb-1 block text-xs font-medium text-slate-700">
                      Payment Mode
                    </label>
                    <select
                      id="entry-mode"
                      value={entryMode}
                      onChange={(e) => setEntryMode(e.target.value as PaymentMode)}
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                    >
                      <option value="CASH">Cash</option>
                      <option value="UPI">UPI</option>
                      <option value="BANK">Bank Transfer</option>
                      <option value="CHEQUE">Cheque</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="entry-ref" className="mb-1 block text-xs font-medium text-slate-700">
                      Reference / UTR
                    </label>
                    <input
                      id="entry-ref"
                      value={entryRef}
                      onChange={(e) => setEntryRef(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {showEntryModal === 'PAYMENT' && isCustomer && unpaidInvoices.length > 0 && (
                <div>
                  <label htmlFor="entry-inv" className="mb-1 block text-xs font-medium text-slate-700">
                    Allocate Against Invoice (optional)
                  </label>
                  <select
                    id="entry-inv"
                    value={entryInvoiceId}
                    onChange={(e) => setEntryInvoiceId(e.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs focus:border-teal-700 focus:outline-none"
                  >
                    <option value="">General account payment</option>
                    {unpaidInvoices.map((inv) => (
                      <option key={inv.id} value={inv.id}>
                        {inv.invoice_number} — Due {formatRupees(inv.balance_due_paise)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="entry-notes" className="mb-1 block text-xs font-medium text-slate-700">
                  Notes
                </label>
                <input
                  id="entry-notes"
                  value={entryNotes}
                  onChange={(e) => setEntryNotes(e.target.value)}
                  placeholder="Receipt note or bill reference"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowEntryModal(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Save Transaction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reversal Confirmation Modal */}
      {reversingEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Reverse Ledger Entry"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                Reverse Entry #{reversingEntry.seq_no}
              </h3>
              <button
                type="button"
                onClick={() => setReversingEntry(null)}
                aria-label="Close reversal dialog"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmReverse} className="space-y-4 p-5">
              {modalError && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {modalError}
                </div>
              )}
              <p className="text-xs leading-relaxed text-slate-600">
                Financial entries are append-only and never silently deleted. Reversing{' '}
                <strong className="text-slate-900">
                  {reversingEntry.entry_type} ({reversingEntry.direction}{' '}
                  {formatRupees(reversingEntry.amount_paise)})
                </strong>{' '}
                will post an equal opposing REVERSAL entry and restore the account balance.
              </p>
              <div>
                <label htmlFor="reverse-reason" className="mb-1 block text-xs font-medium text-slate-700">
                  Reason for Reversal *
                </label>
                <input
                  id="reverse-reason"
                  required
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  placeholder="e.g. Wrong amount entered"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReversingEntry(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
                >
                  {submitting ? 'Posting Reversal...' : 'Post Reversal Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Statement Modal */}
      {showStatementModal && selectedAccount && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="Account Statement"
        >
          <div className="my-6 w-full max-w-3xl rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {label} Statement — {selectedAccount.name}
                </h3>
                <p className="text-xs text-slate-500">Chronological khata extract with opening and closing balance</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadProtectedFile(
                      `/accounts/${selectedAccount.id}/statement?from=${encodeURIComponent(stmtFrom)}&to=${encodeURIComponent(stmtTo)}&format=pdf`,
                      `Statement_${selectedAccount.name.replace(/\s+/g, '_')}.pdf`,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowStatementModal(false)}
                  aria-label="Close statement dialog"
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label htmlFor="stmt-from" className="mb-1 block text-xs font-medium text-slate-600">
                    From Date
                  </label>
                  <input
                    id="stmt-from"
                    type="date"
                    value={stmtFrom}
                    onChange={(e) => setStmtFrom(e.target.value)}
                    className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono-tabular"
                  />
                </div>
                <div>
                  <label htmlFor="stmt-to" className="mb-1 block text-xs font-medium text-slate-600">
                    To Date
                  </label>
                  <input
                    id="stmt-to"
                    type="date"
                    value={stmtTo}
                    onChange={(e) => setStmtTo(e.target.value)}
                    className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono-tabular"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => loadStatement(selectedAccount.id, stmtFrom, stmtTo)}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Apply Period
                </button>
              </div>

              {statementData && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
                    <div>
                      <span className="text-slate-500">Opening</span>
                      <p className="mt-0.5 font-mono-tabular font-semibold text-slate-900">
                        {formatRupees(statementData.opening_balance_paise)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Total Debit</span>
                      <p className="mt-0.5 font-mono-tabular font-semibold text-slate-900">
                        {formatRupees(statementData.total_debit_paise)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Total Credit</span>
                      <p className="mt-0.5 font-mono-tabular font-semibold text-emerald-700">
                        {formatRupees(statementData.total_credit_paise)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Closing Balance</span>
                      <p className="mt-0.5 font-mono-tabular font-semibold text-slate-900">
                        {formatRupees(statementData.closing_balance_paise)}
                      </p>
                    </div>
                  </div>

                  <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                          <th className="px-3 py-2 font-medium">Date</th>
                          <th className="px-3 py-2 font-medium">Details</th>
                          <th className="px-3 py-2 text-right font-medium">Debit</th>
                          <th className="px-3 py-2 text-right font-medium">Credit</th>
                          <th className="px-3 py-2 text-right font-medium">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {statementData.entries.map((e) => (
                          <tr key={e.id}>
                            <td className="px-3 py-2 font-mono-tabular text-slate-600">{e.entry_date}</td>
                            <td className="px-3 py-2 text-slate-800">
                              {e.entry_type}
                              {e.reference_no ? ` · ${e.reference_no}` : ''}
                              {e.notes ? ` — ${e.notes}` : ''}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-tabular">
                              {e.direction === 'DR' ? formatRupees(e.amount_paise) : '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-tabular text-emerald-700">
                              {e.direction === 'CR' ? formatRupees(e.amount_paise) : '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-tabular font-medium">
                              {formatRupees(e.running_balance_paise)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {messageModal && (
        <MessagePrepModal
          account={messageModal.account}
          defaultTemplate={messageModal.template}
          amountPaise={messageModal.amountPaise}
          entryDate={messageModal.entryDate}
          onClose={() => setMessageModal(null)}
        />
      )}
    </div>
  );
}
