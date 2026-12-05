import { useEffect, useState } from 'react';
import { Database, HardDrive, Monitor, Moon, Palette, Save, Store, Sun, Wifi } from 'lucide-react';
import { api, ApiError, type ConnectionState } from '../lib/api';
import type { ResolvedThemeMode, ThemeAppearance, ThemePaletteId } from '../shared/theme';
import type { BusinessSettings } from '../shared/types';
import { BackupView } from './BackupView';
import { MigrationView } from './MigrationView';
import { SyncPairingView } from './SyncPairingView';
import { ThemeSettingsPanel } from './ThemeSettingsPanel';
import { SegmentedControl, SurfaceCard } from './ui/ThemePrimitives';

type SettingsSection = 'appearance' | 'profile' | 'sync' | 'migration' | 'backups';

interface SettingsViewProps {
  connectionState: ConnectionState;
  refreshSignal: number;
  onDataMutated: (msg: string) => void;
  palette: ThemePaletteId;
  appearance: ThemeAppearance;
  resolvedMode: ResolvedThemeMode;
  systemPrefersDark: boolean;
  onChangePalette: (next: ThemePaletteId) => void;
  onChangeAppearance: (next: ThemeAppearance) => void;
}

const SETTINGS_TABS: Array<{ id: SettingsSection; label: string; icon: typeof Store }> = [
  { id: 'appearance', label: 'Appearance & Theme', icon: Palette },
  { id: 'profile', label: 'Business Profile', icon: Store },
  { id: 'sync', label: 'Wi-Fi & Android Sync', icon: Wifi },
  { id: 'migration', label: 'Android Migration', icon: Database },
  { id: 'backups', label: 'Backup & Restore', icon: HardDrive },
];

export function SettingsView({
  connectionState,
  refreshSignal,
  onDataMutated,
  palette,
  appearance,
  resolvedMode,
  systemPrefersDark,
  onChangePalette,
  onChangeAppearance,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>('appearance');
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .getSettings()
      .then((res) => setSettings(res.settings))
      .catch((err) => setError((err as Error).message));
  }, [refreshSignal]);

  const updateField = <K extends keyof BusinessSettings>(key: K, value: BusinessSettings[K]) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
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
    <div className="space-y-5">
      {/* Lightweight Settings Navigation & Quick Appearance Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <nav className="flex flex-wrap items-center gap-1" aria-label="Settings Sections">
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 text-teal-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`} />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Quick Light / Dark / System Switcher on other Settings sub-tabs */}
        {section !== 'appearance' && (
          <SegmentedControl
            ariaLabel="Quick display appearance"
            value={appearance}
            onChange={onChangeAppearance}
            options={[
              { value: 'light', label: 'Light', icon: <Sun className="h-3.5 w-3.5" /> },
              { value: 'dark', label: 'Dark', icon: <Moon className="h-3.5 w-3.5" /> },
              { value: 'system', label: 'System', icon: <Monitor className="h-3.5 w-3.5" /> },
            ]}
          />
        )}
      </div>

      {/* Section 1: Theme & Palette Customization */}
      {section === 'appearance' && (
        <ThemeSettingsPanel
          palette={palette}
          appearance={appearance}
          resolvedMode={resolvedMode}
          systemPrefersDark={systemPrefersDark}
          onChangePalette={onChangePalette}
          onChangeAppearance={onChangeAppearance}
        />
      )}

      {/* Section 2: Business Profile & GST Identity */}
      {section === 'profile' && (
        <>
          {!settings ? (
            <div className="h-64 rounded-lg border border-slate-200 bg-white animate-pulse" />
          ) : (
            <form onSubmit={handleSave} className="max-w-4xl space-y-5">
              {error && (
                <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                  {error}
                </div>
              )}

              <SurfaceCard className="p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Pharmacy Profile &amp; GST Invoice Identity</h2>
                    <p className="text-xs text-slate-500">
                      Printed on Happy Pharmacy GST Invoice PDFs and Account Statements
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="set-name" className="mb-1 block text-xs font-medium text-slate-700">
                      Pharmacy Name
                    </label>
                    <input
                      id="set-name"
                      required
                      value={settings.shop_name}
                      onChange={(e) => updateField('shop_name', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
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
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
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
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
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
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="set-state" className="mb-1 block text-xs font-medium text-slate-700">
                        State
                      </label>
                      <input
                        id="set-state"
                        value={settings.state}
                        onChange={(e) => updateField('state', e.target.value)}
                        className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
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
                        className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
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
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-email" className="mb-1 block text-xs font-medium text-slate-700">
                      Email Address
                    </label>
                    <input
                      id="set-email"
                      value={settings.email}
                      onChange={(e) => updateField('email', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 border-t border-slate-100 pt-4">
                  <div>
                    <label htmlFor="set-gstin" className="mb-1 block text-xs font-medium text-slate-700">
                      GSTIN
                    </label>
                    <input
                      id="set-gstin"
                      value={settings.gstin}
                      onChange={(e) => updateField('gstin', e.target.value.toUpperCase())}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular uppercase"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-dl1" className="mb-1 block text-xs font-medium text-slate-700">
                      Drug License 1 (Form 20B)
                    </label>
                    <input
                      id="set-dl1"
                      value={settings.dl_number_1}
                      onChange={(e) => updateField('dl_number_1', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-dl2" className="mb-1 block text-xs font-medium text-slate-700">
                      Drug License 2 (Form 21B)
                    </label>
                    <input
                      id="set-dl2"
                      value={settings.dl_number_2}
                      onChange={(e) => updateField('dl_number_2', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-prefix" className="mb-1 block text-xs font-medium text-slate-700">
                      Invoice Prefix
                    </label>
                    <input
                      id="set-prefix"
                      value={settings.invoice_prefix}
                      onChange={(e) => updateField('invoice_prefix', e.target.value.toUpperCase())}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular uppercase"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-statecode" className="mb-1 block text-xs font-medium text-slate-700">
                      GST State Code
                    </label>
                    <input
                      id="set-statecode"
                      value={settings.state_code}
                      onChange={(e) => updateField('state_code', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-upi" className="mb-1 block text-xs font-medium text-slate-700">
                      UPI ID (Reminders &amp; Bills)
                    </label>
                    <input
                      id="set-upi"
                      value={settings.upi_id}
                      onChange={(e) => updateField('upi_id', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 border-t border-slate-100 pt-4">
                  <div>
                    <label htmlFor="set-bank" className="mb-1 block text-xs font-medium text-slate-700">
                      Bank Name
                    </label>
                    <input
                      id="set-bank"
                      value={settings.bank_name}
                      onChange={(e) => updateField('bank_name', e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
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
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-ifsc" className="mb-1 block text-xs font-medium text-slate-700">
                      IFSC Code
                    </label>
                    <input
                      id="set-ifsc"
                      value={settings.bank_ifsc}
                      onChange={(e) => updateField('bank_ifsc', e.target.value.toUpperCase())}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono-tabular uppercase"
                    />
                  </div>
                </div>

                <div className="border-t border-slate-100 pt-4">
                  <label htmlFor="set-terms" className="mb-1 block text-xs font-medium text-slate-700">
                    Invoice Terms &amp; Conditions
                  </label>
                  <textarea
                    id="set-terms"
                    rows={3}
                    value={settings.terms_text}
                    onChange={(e) => updateField('terms_text', e.target.value)}
                    className="w-full rounded-md border border-slate-300 p-2.5 text-xs leading-relaxed"
                  />
                </div>
              </SurfaceCard>
            </form>
          )}
        </>
      )}

      {/* Section 3: Wi-Fi & Android Sync */}
      {section === 'sync' && (
        <SyncPairingView
          connectionState={connectionState}
          refreshSignal={refreshSignal}
          onDataMutated={onDataMutated}
        />
      )}

      {/* Section 4: Android Migration */}
      {section === 'migration' && <MigrationView onDataMutated={onDataMutated} />}

      {/* Section 5: Backup & Restore */}
      {section === 'backups' && <BackupView onDataMutated={onDataMutated} />}
    </div>
  );
}
