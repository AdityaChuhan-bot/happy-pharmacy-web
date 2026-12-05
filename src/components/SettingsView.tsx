import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { BusinessSettings } from '../shared/types';

interface SettingsViewProps {
  refreshSignal: number;
  onDataMutated: (msg: string) => void;
}

export function SettingsView({ refreshSignal, onDataMutated }: SettingsViewProps) {
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .getSettings()
      .then((res) => setSettings(res.settings))
      .catch((err) => setError((err as Error).message));
  }, [refreshSignal]);

  if (!settings) {
    return <div className="h-80 rounded-lg border border-slate-200 bg-white animate-pulse" />;
  }

  const updateField = <K extends keyof BusinessSettings>(key: K, value: BusinessSettings[K]) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await api.updateSettings(settings, settings.version);
      setSettings(res.settings);
      onDataMutated('Happy Pharmacy business settings saved and synced.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError('Business settings were modified on another device. Reloading latest values.');
        const latest = await api.getSettings();
        setSettings(latest.settings);
      } else {
        setError((err as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="max-w-4xl space-y-6">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Pharmacy Profile &amp; GST Invoice Identity</h2>
            <p className="text-xs text-slate-500">
              All fields appear on generated Happy Pharmacy GST Invoice PDFs and Account Statements
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Business Settings'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="set-name" className="mb-1 block text-xs font-medium text-slate-700">
              Pharmacy Name
            </label>
            <input
              id="set-name"
              required
              value={settings.shop_name}
              onChange={(e) => updateField('shop_name', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="set-tagline" className="mb-1 block text-xs font-medium text-slate-700">
              Header Subtitle / Tagline
            </label>
            <input
              id="set-tagline"
              value={settings.tagline}
              onChange={(e) => updateField('tagline', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="set-address" className="mb-1 block text-xs font-medium text-slate-700">
              Street Address
            </label>
            <input
              id="set-address"
              value={settings.address}
              onChange={(e) => updateField('address', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="set-city" className="mb-1 block text-xs font-medium text-slate-700">
              City
            </label>
            <input
              id="set-city"
              value={settings.city}
              onChange={(e) => updateField('city', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-1">
              <label htmlFor="set-state" className="mb-1 block text-xs font-medium text-slate-700">
                State
              </label>
              <input
                id="set-state"
                value={settings.state}
                onChange={(e) => updateField('state', e.target.value)}
                className="w-full rounded-md border border-slate-300 px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="set-statecode" className="mb-1 block text-xs font-medium text-slate-700">
                State Code
              </label>
              <input
                id="set-statecode"
                value={settings.state_code}
                onChange={(e) => updateField('state_code', e.target.value)}
                className="w-full rounded-md border border-slate-300 px-2.5 py-2 text-sm font-mono-tabular"
              />
            </div>
            <div>
              <label htmlFor="set-pin" className="mb-1 block text-xs font-medium text-slate-700">
                PIN Code
              </label>
              <input
                id="set-pin"
                value={settings.pincode}
                onChange={(e) => updateField('pincode', e.target.value)}
                className="w-full rounded-md border border-slate-300 px-2.5 py-2 text-sm font-mono-tabular"
              />
            </div>
          </div>

          <div>
            <label htmlFor="set-phone" className="mb-1 block text-xs font-medium text-slate-700">
              Phone Number
            </label>
            <input
              id="set-phone"
              value={settings.phone}
              onChange={(e) => updateField('phone', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
            />
          </div>
          <div>
            <label htmlFor="set-email" className="mb-1 block text-xs font-medium text-slate-700">
              Email
            </label>
            <input
              id="set-email"
              value={settings.email}
              onChange={(e) => updateField('email', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 border-t border-slate-100 pt-4">
          <div>
            <label htmlFor="set-gstin" className="mb-1 block text-xs font-medium text-slate-700">
              GSTIN
            </label>
            <input
              id="set-gstin"
              value={settings.gstin}
              onChange={(e) => updateField('gstin', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular uppercase"
            />
          </div>
          <div>
            <label htmlFor="set-dl1" className="mb-1 block text-xs font-medium text-slate-700">
              Drug License 1 (20B)
            </label>
            <input
              id="set-dl1"
              value={settings.dl_number_1}
              onChange={(e) => updateField('dl_number_1', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
            />
          </div>
          <div>
            <label htmlFor="set-dl2" className="mb-1 block text-xs font-medium text-slate-700">
              Drug License 2 (21B)
            </label>
            <input
              id="set-dl2"
              value={settings.dl_number_2}
              onChange={(e) => updateField('dl_number_2', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
            />
          </div>
          <div>
            <label htmlFor="set-prefix" className="mb-1 block text-xs font-medium text-slate-700">
              Invoice Prefix
            </label>
            <input
              id="set-prefix"
              value={settings.invoice_prefix}
              onChange={(e) => updateField('invoice_prefix', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular uppercase"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 border-t border-slate-100 pt-4">
          <div>
            <label htmlFor="set-bank" className="mb-1 block text-xs font-medium text-slate-700">
              Bank Name
            </label>
            <input
              id="set-bank"
              value={settings.bank_name}
              onChange={(e) => updateField('bank_name', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="set-ac" className="mb-1 block text-xs font-medium text-slate-700">
              Account No
            </label>
            <input
              id="set-ac"
              value={settings.bank_account_no}
              onChange={(e) => updateField('bank_account_no', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
            />
          </div>
          <div>
            <label htmlFor="set-ifsc" className="mb-1 block text-xs font-medium text-slate-700">
              IFSC Code
            </label>
            <input
              id="set-ifsc"
              value={settings.bank_ifsc}
              onChange={(e) => updateField('bank_ifsc', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular uppercase"
            />
          </div>
          <div>
            <label htmlFor="set-upi" className="mb-1 block text-xs font-medium text-slate-700">
              UPI ID (for Reminders &amp; Bills)
            </label>
            <input
              id="set-upi"
              value={settings.upi_id}
              onChange={(e) => updateField('upi_id', e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular"
            />
          </div>
        </div>

        <div className="border-t border-slate-100 pt-4">
          <label htmlFor="set-terms" className="mb-1 block text-xs font-medium text-slate-700">
            Invoice Terms &amp; Conditions
          </label>
          <textarea
            id="set-terms"
            rows={4}
            value={settings.terms_text}
            onChange={(e) => updateField('terms_text', e.target.value)}
            className="w-full rounded-md border border-slate-300 p-3 text-xs leading-relaxed"
          />
        </div>
      </section>
    </form>
  );
}
