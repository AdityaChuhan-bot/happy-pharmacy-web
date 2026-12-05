import { Monitor, Moon, Sun } from 'lucide-react';
import {
  THEME_PALETTE_LIST,
  getPaletteTokens,
  type ResolvedThemeMode,
  type ThemeAppearance,
  type ThemePaletteId,
} from '../shared/theme';
import { PalettePreviewCard, SegmentedControl, SurfaceCard } from './ui/ThemePrimitives';

interface ThemeSettingsPanelProps {
  palette: ThemePaletteId;
  appearance: ThemeAppearance;
  resolvedMode: ResolvedThemeMode;
  systemPrefersDark: boolean;
  onChangePalette: (next: ThemePaletteId) => void;
  onChangeAppearance: (next: ThemeAppearance) => void;
}

export function ThemeSettingsPanel({
  palette,
  appearance,
  resolvedMode,
  systemPrefersDark,
  onChangePalette,
  onChangeAppearance,
}: ThemeSettingsPanelProps) {
  const activeTokens = getPaletteTokens(palette, resolvedMode);

  return (
    <div className="max-w-4xl space-y-5">
      <SurfaceCard className="p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Appearance Mode</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Choose Light, Dark, or match your device automatically. Changes apply instantly and stay local to this browser.
            </p>
          </div>
          <SegmentedControl
            ariaLabel="Appearance mode"
            value={appearance}
            onChange={onChangeAppearance}
            options={[
              { value: 'light', label: 'Light', icon: <Sun className="h-3.5 w-3.5" /> },
              { value: 'dark', label: 'Dark', icon: <Moon className="h-3.5 w-3.5" /> },
              { value: 'system', label: 'System Default', icon: <Monitor className="h-3.5 w-3.5" /> },
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            Active mode:{' '}
            <strong className="font-medium text-slate-900">
              {resolvedMode === 'dark' ? 'Dark Mode' : 'Light Mode'}
            </strong>
            {appearance === 'system' && (
              <> · Following OS preference ({systemPrefersDark ? 'Dark' : 'Light'})</>
            )}
          </span>
          <span className="font-mono-tabular text-[11px] text-slate-500">
            Primary {activeTokens.primary} · Surface {activeTokens.surface}
          </span>
        </div>
      </SurfaceCard>

      <SurfaceCard className="p-5 space-y-4">
        <div className="border-b border-slate-200 pb-3.5">
          <h2 className="text-sm font-semibold text-slate-900">Color Palette</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Shared visual language across Khata Pro Web and Android. Switching palettes preserves all ledger data and sync sessions.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {THEME_PALETTE_LIST.map((def) => (
            <PalettePreviewCard
              key={def.id}
              definition={def}
              tokens={resolvedMode === 'dark' ? def.dark : def.light}
              selected={palette === def.id}
              onSelect={() => onChangePalette(def.id)}
            />
          ))}
        </div>
      </SurfaceCard>
    </div>
  );
}
