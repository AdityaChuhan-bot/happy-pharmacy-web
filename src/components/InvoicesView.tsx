import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, Eye, Plus, Search, Trash2, UserPlus, X } from 'lucide-react';
import { api, downloadProtectedFile } from '../lib/api';
import { filterMatchingCustomers, findAutoMatchCustomer } from '../shared/customerMatch';
import { calculateInvoiceTotals, formatRupees, rupeesToPaise } from '../shared/money';
import type { Account, Invoice, PaymentMode } from '../shared/types';

interface InvoicesViewProps {
  refreshSignal: number;
  initialOpenCreateForAccountId?: string | null;
  onConsumedInitialCreate: () => void;
  onViewInvoice: (invoiceId: string) => void;
  onDataMutated: (toastMessage: string) => void;
}

interface DraftLine {
  key: string;
  description: string;
  hsn_code: string;
  quantity: string;
  unit: string;
  rate: string;
  discountPct: string;
  gstPct: string;
}

function createEmptyLine(): DraftLine {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    description: '',
    hsn_code: '3004',
    quantity: '1',
    unit: 'Strip',
    rate: '',
    discountPct: '0',
    gstPct: '12',
  };
}

export function InvoicesView({
  refreshSignal,
  initialOpenCreateForAccountId,
  onConsumedInitialCreate,
  onViewInvoice,
  onDataMutated,
}: InvoicesViewProps) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<Account[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create Invoice Modal
  const [showCreate, setShowCreate] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [selectedCustomer, setSelectedCustomer] = useState<Account | null>(null);
  const [autoMatchedBy, setAutoMatchedBy] = useState<'PHONE' | 'NAME' | 'SELECTED' | null>(null);
  const [pendingPrefillAccountId, setPendingPrefillAccountId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [activeSuggestField, setActiveSuggestField] = useState<'name' | 'phone' | null>(null);
  const customerNameInputRef = useRef<HTMLInputElement | null>(null);

  const [invoiceDate, setInvoiceDate] = useState(today);
  const [dueDate, setDueDate] = useState('');
  const [isInterstate, setIsInterstate] = useState(false);
  const [lines, setLines] = useState<DraftLine[]>([createEmptyLine()]);
  const [paidAmount, setPaidAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('CASH');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Cancel Invoice Modal
  const [cancellingInvoice, setCancellingInvoice] = useState<Invoice | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [invRes, custRes] = await Promise.all([
        api.listInvoices({ q: search, status: statusFilter }),
        api.listAccounts({ type: 'CUSTOMER' }),
      ]);
      setInvoices(invRes.invoices);
      setCustomers(custRes.accounts);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshSignal]);

  const applySelectedCustomer = useCallback((customer: Account, reason: 'PHONE' | 'NAME' | 'SELECTED') => {
    setSelectedCustomer(customer);
    setAutoMatchedBy(reason);
    setCustomerName(customer.name);
    setCustomerPhone(customer.phone || '');
    setCustomerAddress(customer.address || '');
    setCustomerGstin(customer.gstin || '');
    setActiveSuggestField(null);
    setFormError('');
  }, []);

  const clearSelectedCustomer = useCallback((focusName = false) => {
    setSelectedCustomer(null);
    setAutoMatchedBy(null);
    setPendingPrefillAccountId(null);
    setCustomerName('');
    setCustomerPhone('');
    setCustomerAddress('');
    setCustomerGstin('');
    setActiveSuggestField(null);
    if (focusName) {
      setTimeout(() => customerNameInputRef.current?.focus(), 0);
    }
  }, []);

  const openCreateModal = useCallback(
    (prefillAccountId?: string) => {
      if (prefillAccountId) {
        const match = customers.find((c) => c.id === prefillAccountId);
        if (match) {
          applySelectedCustomer(match, 'SELECTED');
          setPendingPrefillAccountId(null);
        } else {
          clearSelectedCustomer(false);
          setPendingPrefillAccountId(prefillAccountId);
        }
      } else {
        clearSelectedCustomer(false);
      }
      setInvoiceDate(today);
      setDueDate('');
      setIsInterstate(false);
      setLines([createEmptyLine()]);
      setPaidAmount('');
      setPaymentMode('CASH');
      setNotes('');
      setFormError('');
      setShowCreate(true);
    },
    [customers, today, applySelectedCustomer, clearSelectedCustomer],
  );

  useEffect(() => {
    if (initialOpenCreateForAccountId) {
      openCreateModal(initialOpenCreateForAccountId === '__NEW__' ? undefined : initialOpenCreateForAccountId);
      onConsumedInitialCreate();
    }
  }, [initialOpenCreateForAccountId, openCreateModal, onConsumedInitialCreate]);

  useEffect(() => {
    if (showCreate && pendingPrefillAccountId && customers.length > 0) {
      const match = customers.find((c) => c.id === pendingPrefillAccountId);
      if (match) {
        applySelectedCustomer(match, 'SELECTED');
      }
      setPendingPrefillAccountId(null);
    }
  }, [showCreate, pendingPrefillAccountId, customers, applySelectedCustomer]);

  const nameSuggestions = useMemo(() => {
    if (selectedCustomer || activeSuggestField !== 'name') return [];
    return filterMatchingCustomers(customers, customerName, 6);
  }, [customers, customerName, selectedCustomer, activeSuggestField]);

  const phoneSuggestions = useMemo(() => {
    if (selectedCustomer || activeSuggestField !== 'phone') return [];
    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length < 3) return [];
    return filterMatchingCustomers(customers, customerPhone, 5);
  }, [customers, customerPhone, selectedCustomer, activeSuggestField]);

  const handleCustomerNameChange = (value: string) => {
    setCustomerName(value);
    if (selectedCustomer && value.trim().toLowerCase() !== selectedCustomer.name.trim().toLowerCase()) {
      setSelectedCustomer(null);
      setAutoMatchedBy(null);
      setCustomerPhone('');
      setCustomerAddress('');
      setCustomerGstin('');
    }
    setActiveSuggestField('name');
  };

  const handleCustomerNameBlur = () => {
    setActiveSuggestField((prev) => (prev === 'name' ? null : prev));
    if (!selectedCustomer && customerName.trim().length >= 3) {
      const auto = findAutoMatchCustomer(
        customers,
        { name: customerName, phone: customerPhone },
        { allowNameMatch: true },
      );
      if (auto) {
        applySelectedCustomer(auto.customer, auto.matchedBy);
      }
    }
  };

  const handleCustomerPhoneChange = (value: string) => {
    setCustomerPhone(value);
    let nextName = customerName;
    if (selectedCustomer && value.trim() !== (selectedCustomer.phone || '').trim()) {
      setSelectedCustomer(null);
      setAutoMatchedBy(null);
      setCustomerName('');
      setCustomerAddress('');
      setCustomerGstin('');
      nextName = '';
    }
    const auto = findAutoMatchCustomer(
      customers,
      { name: nextName, phone: value },
      { allowNameMatch: false },
    );
    if (auto) {
      applySelectedCustomer(auto.customer, auto.matchedBy);
      return;
    }
    setActiveSuggestField('phone');
  };

  const handleCustomerPhoneBlur = () => {
    setActiveSuggestField((prev) => (prev === 'phone' ? null : prev));
  };

  const liveTotals = useMemo(() => {
    try {
      const parsed = lines
        .filter((l) => l.description.trim() && Number(l.quantity) > 0 && Number(l.rate) >= 0)
        .map((l) => ({
          description: l.description.trim(),
          hsn_code: l.hsn_code.trim() || '3004',
          quantity: Number(l.quantity) || 1,
          unit: l.unit.trim() || 'Nos',
          rate_paise: rupeesToPaise(Number(l.rate) || 0),
          discount_bps: Math.round((Number(l.discountPct) || 0) * 100),
          gst_rate_bps: Math.round((Number(l.gstPct) || 0) * 100),
        }));
      if (parsed.length === 0) return null;
      return calculateInvoiceTotals(parsed, isInterstate, true);
    } catch {
      return null;
    }
  }, [lines, isInterstate]);

  const updateLine = (key: string, field: keyof DraftLine, value: string) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, [field]: value } : l)));
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = customerName.trim();
    if (!selectedCustomer && !trimmedName) {
      setFormError('Enter a customer name or select an existing customer.');
      return;
    }
    const validLines = lines.filter((l) => l.description.trim() !== '');
    if (validLines.length === 0) {
      setFormError('Add at least one medicine or billing line item.');
      return;
    }

    let items;
    try {
      items = validLines.map((l) => {
        const qty = Number(l.quantity);
        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error(`Invalid quantity for "${l.description}".`);
        }
        const ratePaise = rupeesToPaise(l.rate || '0');
        return {
          description: l.description.trim(),
          hsn_code: l.hsn_code.trim() || '3004',
          quantity: qty,
          unit: l.unit.trim() || 'Nos',
          rate_paise: ratePaise,
          discount_bps: Math.round((Number(l.discountPct) || 0) * 100),
          gst_rate_bps: Math.round((Number(l.gstPct) || 0) * 100),
        };
      });
    } catch (err) {
      setFormError((err as Error).message);
      return;
    }

    // Final auto-match check right before submit (e.g., if user typed exact phone/name and pressed Enter)
    const resolvedExisting =
      selectedCustomer ||
      findAutoMatchCustomer(
        customers,
        { name: trimmedName, phone: customerPhone },
        { allowNameMatch: true },
      )?.customer ||
      null;

    const paidPaise = paidAmount.trim() ? rupeesToPaise(paidAmount) : 0;
    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.createInvoice({
        ...(resolvedExisting
          ? { account_id: resolvedExisting.id }
          : {
              new_customer: {
                name: trimmedName,
                phone: customerPhone.trim(),
                address: customerAddress.trim(),
                gstin: customerGstin.trim().toUpperCase(),
              },
            }),
        invoice_date: invoiceDate,
        due_date: dueDate || null,
        is_interstate: isInterstate,
        items,
        paid_paise: paidPaise,
        payment_mode: paymentMode,
        notes: notes.trim(),
      });
      setShowCreate(false);
      onDataMutated(
        res.customer_created
          ? `GST Invoice ${res.invoice.invoice_number} finalized & ${res.account.name} added to Customer Khata.`
          : `GST Invoice ${res.invoice.invoice_number} finalized.`,
      );
      onViewInvoice(res.invoice.id);
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingInvoice) return;
    setSubmitting(true);
    try {
      await api.cancelInvoice(cancellingInvoice.id, cancelReason.trim() || 'Cancelled by operator');
      const invNum = cancellingInvoice.invoice_number;
      setCancellingInvoice(null);
      setCancelReason('');
      onDataMutated(`Invoice ${invNum} cancelled and ledger reversed.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                aria-label="Search invoices"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search invoice # or customer..."
                className="w-64 rounded-md border border-slate-300 py-1.5 pl-8 pr-3 text-xs focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
              {(['ALL', 'FINALIZED', 'CANCELLED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                    statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'ALL' ? 'All' : st === 'FINALIZED' ? 'Finalized' : 'Cancelled'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => openCreateModal()}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            New GST Invoice
          </button>
        </div>

        <div className="overflow-x-auto">
          {loading && invoices.length === 0 ? (
            <div className="p-6 space-y-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-10 rounded bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : invoices.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm text-slate-600">No invoices found.</p>
              <button
                type="button"
                onClick={() => openCreateModal()}
                className="mt-3 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                Create GST Invoice
              </button>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="px-4 py-2.5 font-medium">Invoice No</th>
                  <th className="px-4 py-2.5 font-medium">Date</th>
                  <th className="px-4 py-2.5 font-medium">Customer</th>
                  <th className="px-4 py-2.5 text-right font-medium">GST</th>
                  <th className="px-4 py-2.5 text-right font-medium">Total</th>
                  <th className="px-4 py-2.5 text-right font-medium">Paid</th>
                  <th className="px-4 py-2.5 text-right font-medium">Due</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => {
                  const totalGst = inv.cgst_paise + inv.sgst_paise + inv.igst_paise;
                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono-tabular font-medium text-slate-900 whitespace-nowrap">
                        {inv.invoice_number}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tabular text-slate-600 whitespace-nowrap">
                        {inv.invoice_date}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{inv.account_name}</div>
                        <div className="font-mono-tabular text-[11px] text-slate-500">
                          {inv.account_phone || '—'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular text-slate-600 whitespace-nowrap">
                        {formatRupees(totalGst)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular font-medium text-slate-900 whitespace-nowrap">
                        {formatRupees(inv.grand_total_paise)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular text-emerald-700 whitespace-nowrap">
                        {formatRupees(inv.paid_paise)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular font-medium whitespace-nowrap text-amber-700">
                        {inv.status === 'CANCELLED' ? '—' : formatRupees(inv.balance_due_paise)}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {inv.status === 'CANCELLED' ? (
                          <span className="font-medium text-red-700">Cancelled</span>
                        ) : inv.balance_due_paise === 0 ? (
                          <span className="font-medium text-emerald-700">Paid</span>
                        ) : inv.paid_paise > 0 ? (
                          <span className="font-medium text-amber-700">Partial</span>
                        ) : (
                          <span className="font-medium text-slate-700">Unpaid</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onViewInvoice(inv.id)}
                            aria-label={`Preview invoice ${inv.invoice_number}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-700 hover:border-teal-600 hover:text-teal-700"
                          >
                            <Eye className="h-3 w-3" />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadProtectedFile(
                                `/invoices/${inv.id}/pdf`,
                                `HappyPharmacy_${inv.invoice_number.replace(/[^a-zA-Z0-9_-]/g, '-')}.pdf`,
                              )
                            }
                            aria-label={`Download PDF for ${inv.invoice_number}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-700 hover:border-teal-600 hover:text-teal-700"
                          >
                            <Download className="h-3 w-3" />
                            PDF
                          </button>
                          {inv.status === 'FINALIZED' && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancellingInvoice(inv);
                                setCancelReason('');
                              }}
                              aria-label={`Cancel invoice ${inv.invoice_number}`}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] text-red-700 hover:border-red-300 hover:bg-red-50"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Create GST Invoice Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="Create GST Invoice"
        >
          <div className="my-6 w-full max-w-5xl rounded-lg border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Create Happy Pharmacy GST Invoice</h3>
                <p className="text-xs text-slate-500">
                  Sequential invoice number is assigned atomically by the central local server
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="Close invoice builder"
                className="rounded p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateInvoice} className="space-y-5 p-6">
              {formError && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {formError}
                </div>
              )}

              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-800">Customer Details</span>
                    <span className="text-slate-300">·</span>
                    {selectedCustomer ? (
                      <span
                        data-testid="customer-match-status"
                        className="inline-flex items-center gap-1.5 font-medium text-teal-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        {autoMatchedBy === 'PHONE'
                          ? 'Auto-matched by phone'
                          : autoMatchedBy === 'NAME'
                            ? 'Auto-matched existing customer'
                            : 'Existing customer linked'}
                        <span className="text-slate-400">·</span>
                        <span className="font-mono-tabular text-slate-700">
                          Balance {formatRupees(selectedCustomer.current_balance_paise)}
                        </span>
                      </span>
                    ) : customerName.trim() ? (
                      <span
                        data-testid="customer-match-status"
                        className="inline-flex items-center gap-1.5 font-medium text-amber-800"
                      >
                        <UserPlus className="h-3.5 w-3.5 shrink-0" />
                        New customer · Will be added to Customer Khata automatically
                      </span>
                    ) : (
                      <span data-testid="customer-match-status" className="text-slate-500">
                        Type name or phone — existing customers auto-fill, or enter a new customer directly
                      </span>
                    )}
                  </div>

                  {selectedCustomer && (
                    <button
                      type="button"
                      onClick={() => clearSelectedCustomer(true)}
                      className="text-xs font-medium text-teal-700 hover:text-teal-900 underline-offset-2 hover:underline"
                    >
                      Switch / New Customer
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div className="relative md:col-span-2">
                    <label htmlFor="inv-customer-name" className="mb-1 block text-xs font-medium text-slate-700">
                      Customer Name *
                    </label>
                    <input
                      ref={customerNameInputRef}
                      id="inv-customer-name"
                      type="text"
                      required
                      autoComplete="off"
                      value={customerName}
                      onFocus={() => {
                        if (!selectedCustomer) setActiveSuggestField('name');
                      }}
                      onBlur={handleCustomerNameBlur}
                      onChange={(e) => handleCustomerNameChange(e.target.value)}
                      placeholder="Search existing customer or type new name..."
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                    />
                    {nameSuggestions.length > 0 && (
                      <div
                        role="listbox"
                        aria-label="Matching existing customers"
                        onMouseDown={(e) => e.preventDefault()}
                        className="absolute left-0 right-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg divide-y divide-slate-100"
                      >
                        {nameSuggestions.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            role="option"
                            aria-selected={false}
                            onClick={() => applySelectedCustomer(c, 'SELECTED')}
                            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-teal-50/70"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-slate-900">{c.name}</div>
                              <div className="truncate font-mono-tabular text-[11px] text-slate-500">
                                {c.phone || 'No phone'}
                                {c.address ? ` · ${c.address}` : ''}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 font-mono-tabular text-[11px] font-medium ${
                                c.current_balance_paise > 0 ? 'text-amber-700' : 'text-slate-500'
                              }`}
                            >
                              {c.current_balance_paise > 0
                                ? `Due ${formatRupees(c.current_balance_paise)}`
                                : 'Settled'}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="relative md:col-span-2">
                    <label htmlFor="inv-customer-phone" className="mb-1 block text-xs font-medium text-slate-700">
                      Phone Number
                    </label>
                    <input
                      id="inv-customer-phone"
                      type="tel"
                      autoComplete="off"
                      value={customerPhone}
                      onFocus={() => {
                        if (!selectedCustomer && customerPhone.replace(/\D/g, '').length >= 3) {
                          setActiveSuggestField('phone');
                        }
                      }}
                      onBlur={handleCustomerPhoneBlur}
                      onChange={(e) => handleCustomerPhoneChange(e.target.value)}
                      placeholder="10-digit mobile (auto-picks if saved)"
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-mono-tabular focus:border-teal-700 focus:outline-none"
                    />
                    {phoneSuggestions.length > 0 && (
                      <div
                        role="listbox"
                        aria-label="Matching customers by phone"
                        onMouseDown={(e) => e.preventDefault()}
                        className="absolute left-0 right-0 top-full z-20 mt-1 max-h-52 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg divide-y divide-slate-100"
                      >
                        {phoneSuggestions.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            role="option"
                            aria-selected={false}
                            onClick={() => applySelectedCustomer(c, 'SELECTED')}
                            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-teal-50/70"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-slate-900">{c.name}</div>
                              <div className="font-mono-tabular text-[11px] text-slate-500">{c.phone}</div>
                            </div>
                            <span className="shrink-0 font-mono-tabular text-[11px] text-slate-600">
                              {formatRupees(c.current_balance_paise)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="md:col-span-2">
                    <label htmlFor="inv-customer-address" className="mb-1 block text-xs font-medium text-slate-700">
                      Address
                    </label>
                    <input
                      id="inv-customer-address"
                      type="text"
                      readOnly={Boolean(selectedCustomer)}
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      placeholder="Street, locality, city (optional)"
                      className={`w-full rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-teal-700 focus:outline-none ${
                        selectedCustomer ? 'bg-slate-100 text-slate-600' : 'bg-white text-slate-900'
                      }`}
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label htmlFor="inv-customer-gstin" className="mb-1 block text-xs font-medium text-slate-700">
                      Customer GSTIN (optional)
                    </label>
                    <input
                      id="inv-customer-gstin"
                      type="text"
                      readOnly={Boolean(selectedCustomer)}
                      value={customerGstin}
                      onChange={(e) => setCustomerGstin(e.target.value.toUpperCase())}
                      placeholder="15-character GSTIN (if applicable)"
                      className={`w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono-tabular uppercase focus:border-teal-700 focus:outline-none ${
                        selectedCustomer ? 'bg-slate-100 text-slate-600' : 'bg-white text-slate-900'
                      }`}
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="inv-date" className="mb-1 block text-xs font-medium text-slate-700">
                    Invoice Date
                  </label>
                  <input
                    id="inv-date"
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
                  />
                </div>

                <div>
                  <label htmlFor="inv-due" className="mb-1 block text-xs font-medium text-slate-700">
                    Due Date (optional)
                  </label>
                  <input
                    id="inv-due"
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700">Invoice Line Items</h4>
                <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={isInterstate}
                    onChange={(e) => setIsInterstate(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Inter-state supply (apply IGST instead of CGST + SGST)
                </label>
              </div>

              <div className="overflow-x-auto rounded-md border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-2.5 py-2 font-medium">Description *</th>
                      <th className="px-2 py-2 font-medium w-20">HSN</th>
                      <th className="px-2 py-2 font-medium w-20">Qty</th>
                      <th className="px-2 py-2 font-medium w-20">Unit</th>
                      <th className="px-2 py-2 font-medium w-24">Rate (₹)</th>
                      <th className="px-2 py-2 font-medium w-20">Disc %</th>
                      <th className="px-2 py-2 font-medium w-20">GST %</th>
                      <th className="px-2 py-2 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lines.map((line, index) => (
                      <tr key={line.key}>
                        <td className="p-2">
                          <input
                            aria-label={`Line ${index + 1} description`}
                            value={line.description}
                            onChange={(e) => updateLine(line.key, 'description', e.target.value)}
                            placeholder="Medicine / healthcare item name"
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs focus:border-teal-700 focus:outline-none"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={`Line ${index + 1} HSN`}
                            value={line.hsn_code}
                            onChange={(e) => updateLine(line.key, 'hsn_code', e.target.value)}
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono-tabular"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={`Line ${index + 1} quantity`}
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={line.quantity}
                            onChange={(e) => updateLine(line.key, 'quantity', e.target.value)}
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono-tabular"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={`Line ${index + 1} unit`}
                            value={line.unit}
                            onChange={(e) => updateLine(line.key, 'unit', e.target.value)}
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={`Line ${index + 1} rate`}
                            type="number"
                            step="0.01"
                            min="0"
                            value={line.rate}
                            onChange={(e) => updateLine(line.key, 'rate', e.target.value)}
                            placeholder="0.00"
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono-tabular"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={`Line ${index + 1} discount`}
                            type="number"
                            step="0.1"
                            min="0"
                            max="100"
                            value={line.discountPct}
                            onChange={(e) => updateLine(line.key, 'discountPct', e.target.value)}
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono-tabular"
                          />
                        </td>
                        <td className="p-2">
                          <select
                            aria-label={`Line ${index + 1} GST`}
                            value={line.gstPct}
                            onChange={(e) => updateLine(line.key, 'gstPct', e.target.value)}
                            className="w-full rounded border border-slate-300 bg-white px-1.5 py-1.5 text-xs font-mono-tabular"
                          >
                            <option value="0">0%</option>
                            <option value="5">5%</option>
                            <option value="12">12%</option>
                            <option value="18">18%</option>
                            <option value="28">28%</option>
                          </select>
                        </td>
                        <td className="p-2 text-center">
                          {lines.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remove line ${index + 1}`}
                              onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <button
                type="button"
                onClick={() => setLines((prev) => [...prev, createEmptyLine()])}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Line Item
              </button>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-slate-200 pt-4">
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="inv-paid" className="mb-1 block text-xs font-medium text-slate-700">
                        Immediate Payment (₹)
                      </label>
                      <input
                        id="inv-paid"
                        type="number"
                        step="0.01"
                        min="0"
                        value={paidAmount}
                        onChange={(e) => setPaidAmount(e.target.value)}
                        placeholder="0.00 (leave blank for credit)"
                        className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label htmlFor="inv-paymode" className="mb-1 block text-xs font-medium text-slate-700">
                        Payment Mode
                      </label>
                      <select
                        id="inv-paymode"
                        value={paymentMode}
                        onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs"
                      >
                        <option value="CASH">Cash</option>
                        <option value="UPI">UPI</option>
                        <option value="BANK">Bank Transfer</option>
                        <option value="CHEQUE">Cheque</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="inv-notes" className="mb-1 block text-xs font-medium text-slate-700">
                      Notes
                    </label>
                    <input
                      id="inv-notes"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Doctor name or bill notes (optional)"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 p-4 text-xs space-y-1.5">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-mono-tabular">
                      {formatRupees(liveTotals?.subtotal_paise || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Discount</span>
                    <span className="font-mono-tabular">
                      - {formatRupees(liveTotals?.discount_paise || 0)}
                    </span>
                  </div>
                  {isInterstate ? (
                    <div className="flex justify-between text-slate-600">
                      <span>IGST</span>
                      <span className="font-mono-tabular">{formatRupees(liveTotals?.igst_paise || 0)}</span>
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between text-slate-600">
                        <span>CGST</span>
                        <span className="font-mono-tabular">{formatRupees(liveTotals?.cgst_paise || 0)}</span>
                      </div>
                      <div className="flex justify-between text-slate-600">
                        <span>SGST</span>
                        <span className="font-mono-tabular">{formatRupees(liveTotals?.sgst_paise || 0)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-slate-600">
                    <span>Round Off</span>
                    <span className="font-mono-tabular">
                      {formatRupees(liveTotals?.round_off_paise || 0, { showSign: true })}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-slate-300 pt-2 text-sm font-bold text-slate-900">
                    <span>Grand Total</span>
                    <span className="font-mono-tabular">
                      {formatRupees(liveTotals?.grand_total_paise || 0)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-teal-700 px-5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {submitting
                    ? 'Finalizing GST Invoice...'
                    : !selectedCustomer && customerName.trim()
                      ? 'Add Customer & Finalize Invoice'
                      : 'Finalize & Save Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cancel Invoice Modal */}
      {cancellingInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Cancel GST Invoice"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                Cancel {cancellingInvoice.invoice_number}
              </h3>
              <button
                type="button"
                onClick={() => setCancellingInvoice(null)}
                aria-label="Close cancel dialog"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCancelInvoice} className="space-y-4 p-5">
              <p className="text-xs text-slate-600">
                The sequential GST invoice number is preserved for audit compliance. Cancelling will automatically
                post an opposing REVERSAL ledger entry for{' '}
                <strong className="text-slate-900">{formatRupees(cancellingInvoice.grand_total_paise)}</strong>.
              </p>
              <div>
                <label htmlFor="cancel-reason" className="mb-1 block text-xs font-medium text-slate-700">
                  Cancellation Reason *
                </label>
                <input
                  id="cancel-reason"
                  required
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g. Customer returned medicines / billing error"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCancellingInvoice(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Keep Invoice
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800"
                >
                  {submitting ? 'Cancelling...' : 'Cancel Invoice & Reverse'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
