import { Download, Printer, X } from 'lucide-react';
import { downloadProtectedFile } from '../lib/api';
import { amountInIndianWords, formatRupees } from '../shared/money';
import type { BusinessSettings, Invoice } from '../shared/types';

interface InvoicePreviewModalProps {
  invoice: Invoice;
  settings: BusinessSettings;
  onClose: () => void;
}

export function InvoicePreviewModal({ invoice, settings, onClose }: InvoicePreviewModalProps) {
  const handleDownloadPdf = async () => {
    const safe = invoice.invoice_number.replace(/[^a-zA-Z0-9_-]/g, '-');
    await downloadProtectedFile(`/invoices/${invoice.id}/pdf`, `HappyPharmacy_${safe}.pdf`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`GST Invoice ${invoice.invoice_number}`}
    >
      <div className="my-6 w-full max-w-4xl rounded-lg border border-slate-200 bg-white shadow-2xl">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              GST Invoice · {invoice.invoice_number}
            </h2>
            <p className="text-xs text-slate-500">
              {invoice.status === 'CANCELLED' ? 'Cancelled Invoice' : 'Finalized Tax Invoice'} · {invoice.invoice_date}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download GST PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close invoice preview"
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Printable Happy Pharmacy GST Invoice Sheet */}
        <div className="invoice-paper rounded-b-lg bg-white p-8 text-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-6 border-b border-slate-300 pb-5">
            <div className="space-y-1">
              <h3 className="text-2xl font-bold tracking-tight text-teal-800">{settings.shop_name}</h3>
              {settings.tagline && <p className="text-xs text-slate-600">{settings.tagline}</p>}
              <p className="text-xs text-slate-700">
                {settings.address}, {settings.city}, {settings.state} - {settings.pincode}
              </p>
              <p className="text-xs text-slate-700">
                Phone: {settings.phone}
                {settings.email ? ` · ${settings.email}` : ''}
              </p>
            </div>
            <div className="text-right space-y-1 text-xs">
              <p className="text-sm font-bold text-slate-900">
                {invoice.status === 'CANCELLED' ? 'TAX INVOICE (CANCELLED)' : 'TAX INVOICE (GST)'}
              </p>
              <p className="font-mono-tabular text-slate-700">GSTIN: {settings.gstin || '—'}</p>
              <p className="font-mono-tabular text-slate-700">DL 1: {settings.dl_number_1 || '—'}</p>
              <p className="font-mono-tabular text-slate-700">DL 2: {settings.dl_number_2 || '—'}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-b border-slate-200 py-4 text-xs">
            <div className="space-y-1">
              <p className="font-semibold text-slate-500">Bill To</p>
              <p className="text-sm font-semibold text-slate-900">{invoice.account_name}</p>
              <p className="text-slate-600">{invoice.account_address || 'Address not recorded'}</p>
              <p className="font-mono-tabular text-slate-700">
                Phone: {invoice.account_phone || '—'}
                {invoice.account_gstin ? ` · GSTIN: ${invoice.account_gstin}` : ''}
              </p>
            </div>
            <div className="space-y-1 md:text-right">
              <p className="font-semibold text-slate-500">Invoice Details</p>
              <p className="font-mono-tabular text-sm font-semibold text-slate-900">{invoice.invoice_number}</p>
              <p className="font-mono-tabular text-slate-700">
                Date: {invoice.invoice_date}
                {invoice.due_date ? ` · Due: ${invoice.due_date}` : ''}
              </p>
              <p className="text-slate-600">
                Place of Supply: {invoice.place_of_supply || `${settings.state} (${settings.state_code})`}
              </p>
              {invoice.provisional_number && (
                <p className="font-mono-tabular text-slate-500">
                  Android Draft Ref: {invoice.provisional_number}
                </p>
              )}
            </div>
          </div>

          <div className="mt-5 overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-y border-slate-300 bg-slate-50 text-left text-slate-700">
                  <th className="px-2.5 py-2 font-semibold">#</th>
                  <th className="px-2.5 py-2 font-semibold">Particulars</th>
                  <th className="px-2.5 py-2 font-semibold">HSN</th>
                  <th className="px-2.5 py-2 text-right font-semibold">Qty</th>
                  <th className="px-2.5 py-2 text-right font-semibold">Rate</th>
                  <th className="px-2.5 py-2 text-right font-semibold">Disc %</th>
                  <th className="px-2.5 py-2 text-right font-semibold">GST %</th>
                  <th className="px-2.5 py-2 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(invoice.items || []).map((item, idx) => (
                  <tr key={item.id}>
                    <td className="px-2.5 py-2 font-mono-tabular text-slate-500">{idx + 1}</td>
                    <td className="px-2.5 py-2 font-medium text-slate-900">{item.description}</td>
                    <td className="px-2.5 py-2 font-mono-tabular text-slate-600">{item.hsn_code}</td>
                    <td className="px-2.5 py-2 text-right font-mono-tabular">
                      {(item.quantity_milli / 1000).toFixed(item.quantity_milli % 1000 === 0 ? 0 : 2)} {item.unit}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono-tabular">{formatRupees(item.rate_paise)}</td>
                    <td className="px-2.5 py-2 text-right font-mono-tabular">{(item.discount_bps / 100).toFixed(1)}%</td>
                    <td className="px-2.5 py-2 text-right font-mono-tabular">{(item.gst_rate_bps / 100).toFixed(1)}%</td>
                    <td className="px-2.5 py-2 text-right font-mono-tabular font-medium">
                      {formatRupees(item.line_total_paise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-slate-200 pt-5 text-xs">
            <div className="space-y-3">
              <div>
                <p className="font-semibold text-slate-500">Amount in Words</p>
                <p className="mt-0.5 text-sm font-medium text-slate-900">
                  {amountInIndianWords(invoice.grand_total_paise)}
                </p>
              </div>
              {(settings.bank_name || settings.upi_id) && (
                <div className="space-y-0.5 text-slate-600">
                  <p className="font-semibold text-slate-500">Bank &amp; UPI Details</p>
                  {settings.bank_name && (
                    <p>
                      {settings.bank_name} · A/C {settings.bank_account_no} · IFSC {settings.bank_ifsc}
                    </p>
                  )}
                  {settings.upi_id && <p className="font-mono-tabular">UPI: {settings.upi_id}</p>}
                </div>
              )}
              {settings.terms_text && (
                <div className="space-y-0.5 text-slate-500">
                  <p className="font-semibold">Terms &amp; Conditions</p>
                  <p className="whitespace-pre-line leading-relaxed">{settings.terms_text}</p>
                </div>
              )}
            </div>

            <div className="space-y-1.5 md:pl-10">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span className="font-mono-tabular">{formatRupees(invoice.subtotal_paise)}</span>
              </div>
              {invoice.discount_paise > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Discount</span>
                  <span className="font-mono-tabular">- {formatRupees(invoice.discount_paise)}</span>
                </div>
              )}
              {invoice.is_interstate ? (
                <div className="flex justify-between text-slate-600">
                  <span>IGST</span>
                  <span className="font-mono-tabular">{formatRupees(invoice.igst_paise)}</span>
                </div>
              ) : (
                <>
                  <div className="flex justify-between text-slate-600">
                    <span>CGST</span>
                    <span className="font-mono-tabular">{formatRupees(invoice.cgst_paise)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>SGST</span>
                    <span className="font-mono-tabular">{formatRupees(invoice.sgst_paise)}</span>
                  </div>
                </>
              )}
              {invoice.round_off_paise !== 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Round Off</span>
                  <span className="font-mono-tabular">
                    {formatRupees(invoice.round_off_paise, { showSign: true })}
                  </span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-300 pt-2 text-sm font-bold text-slate-900">
                <span>Grand Total</span>
                <span className="font-mono-tabular">{formatRupees(invoice.grand_total_paise)}</span>
              </div>
              <div className="flex justify-between text-emerald-700">
                <span>Paid</span>
                <span className="font-mono-tabular">{formatRupees(invoice.paid_paise)}</span>
              </div>
              <div className="flex justify-between font-semibold text-slate-900">
                <span>Balance Due</span>
                <span className="font-mono-tabular">{formatRupees(invoice.balance_due_paise)}</span>
              </div>

              <div className="pt-8 text-right">
                <p className="font-semibold text-slate-900">For {settings.shop_name}</p>
                <p className="mt-6 text-slate-500">Authorized Signatory</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
