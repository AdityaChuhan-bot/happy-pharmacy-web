import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, MessageSquare, X } from 'lucide-react';
import { api } from '../lib/api';
import type { Account, PreparedMessage } from '../shared/types';
import type { MessageTemplateType } from '../shared/messaging';

interface MessagePrepModalProps {
  account: Account;
  defaultTemplate?: MessageTemplateType;
  amountPaise?: number;
  invoiceNumber?: string;
  entryDate?: string;
  onClose: () => void;
}

export function MessagePrepModal({
  account,
  defaultTemplate = 'PAYMENT_REMINDER',
  amountPaise,
  invoiceNumber,
  entryDate,
  onClose,
}: MessagePrepModalProps) {
  const [channel, setChannel] = useState<'WHATSAPP' | 'SMS'>('WHATSAPP');
  const [template, setTemplate] = useState<MessageTemplateType>(defaultTemplate);
  const [prepared, setPrepared] = useState<PreparedMessage | null>(null);
  const [customText, setCustomText] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setError('');
    api
      .prepareMessage({
        account_id: account.id,
        channel,
        template,
        amount_paise: amountPaise,
        invoice_number: invoiceNumber,
        entry_date: entryDate,
      })
      .then((res) => {
        if (!active) return;
        setPrepared(res.prepared);
        setCustomText(res.prepared.message_text);
      })
      .catch((err) => {
        if (active) setError((err as Error).message);
      });
    return () => {
      active = false;
    };
  }, [account.id, channel, template, amountPaise, invoiceNumber, entryDate]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(customText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy automatically. Select the text and press Ctrl+C.');
    }
  };

  const phoneDigits = prepared?.phone_normalized || '';
  const launchHref =
    channel === 'WHATSAPP'
      ? `https://wa.me/${phoneDigits.length === 10 ? `91${phoneDigits}` : phoneDigits}?text=${encodeURIComponent(customText)}`
      : `sms:${phoneDigits ? `+91${phoneDigits}` : ''}?body=${encodeURIComponent(customText)}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Prepare WhatsApp or SMS Message"
    >
      <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <MessageSquare className="h-4 w-4 text-teal-700" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">
              Prepare Message — {account.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close message dialog"
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setChannel('WHATSAPP')}
                className={`rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  channel === 'WHATSAPP' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                WhatsApp
              </button>
              <button
                type="button"
                onClick={() => setChannel('SMS')}
                className={`rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  channel === 'SMS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                SMS
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="msg-template" className="text-xs font-medium text-slate-600">
                Template
              </label>
              <select
                id="msg-template"
                value={template}
                onChange={(e) => setTemplate(e.target.value as MessageTemplateType)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              >
                <option value="PAYMENT_REMINDER">Balance Reminder</option>
                <option value="PAYMENT_RECEIPT">Payment Receipt</option>
                <option value="INVOICE_SHARE">GST Invoice Summary</option>
              </select>
            </div>
          </div>

          <div className="text-xs text-slate-600">
            Recipient phone:{' '}
            <span className="font-mono-tabular font-medium text-slate-900">
              {account.phone || 'Not recorded (add phone in account details)'}
            </span>
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="msg-text-area" className="mb-1.5 block text-xs font-medium text-slate-700">
              Message Preview (editable before sending)
            </label>
            <textarea
              id="msg-text-area"
              rows={6}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              className="w-full rounded-md border border-slate-300 p-3 text-sm leading-relaxed text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy Text'}
            </button>

            <a
              href={launchHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open in {channel === 'WHATSAPP' ? 'WhatsApp' : 'SMS'}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
