import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { PaletteColorTokens, ThemePaletteDefinition } from '../../shared/theme';

export type CardAccent = 'none' | 'primary' | 'secondary' | 'success' | 'accent';

interface SurfaceCardProps {
  children: ReactNode;
  accent?: CardAccent;
  className?: string;
}

const ACCENT_CLASS: Record<CardAccent, string> = {
  none: '',
  primary: 'kpi-accent-primary',
  secondary: 'kpi-accent-secondary',
  success: 'kpi-accent-success',
  accent: 'kpi-accent-accent',
};

/**
 * Theme-aware fintech surface card backed exclusively by CSS variable tokens.
 */
export function SurfaceCard({ children, accent = 'none', className = '' }: SurfaceCardProps) {
  return (
    <div
      className={`rounded-lg border border-slate-200 bg-white ${ACCENT_CLASS[accent]} ${className}`.trim()}
    >
      {children}
    </div>
  );
}

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface SegmentedControlProps<T extends string> {
  ariaLabel: string;
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (next: T) => void;
}

/**
 * Reusable accessible segmented control for theme appearance and ledger filters.
 */
export function SegmentedControl<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex items-center gap-1 rounded-md bg-slate-100 p-1"
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              active ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {opt.icon}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface PalettePreviewCardProps {
  definition: ThemePaletteDefinition;
  tokens: PaletteColorTokens;
  selected: boolean;
  onSelect: () => void;
}

/**
 * Visual theme palette selector card displaying live Light/Dark swatches for
 * cross-platform Web & Android palette parity.
 */
export function PalettePreviewCard({
  definition,
  tokens,
  selected,
  onSelect,
}: PalettePreviewCardProps) {
  const swatches = [
    { label: 'Background', color: tokens.background },
    { label: 'Surface', color: tokens.surface },
    { label: 'Primary', color: tokens.primary },
    { label: 'Secondary', color: tokens.secondary },
    { label: 'Accent', color: tokens.accent },
    { label: 'Success', color: tokens.success },
    { label: 'Danger', color: tokens.danger },
  ];

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`group w-full rounded-lg border p-4 text-left transition-colors ${
        selected
          ? 'border-teal-700 bg-teal-50/70'
          : 'border-slate-200 bg-white hover:bg-slate-50'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-display text-sm font-semibold text-slate-900">
              {definition.name}
            </span>
            {definition.isDefault && (
              <span className="text-[11px] font-medium text-slate-500">· Default</span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{definition.subtitle}</p>
        </div>

        <span
          aria-hidden="true"
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
            selected
              ? 'border-teal-700 bg-teal-700 text-white'
              : 'border-slate-300 bg-white text-transparent'
          }`}
        >
          <Check className="h-3 w-3" />
        </span>
      </div>

      {/* Live mini UI preview strip using exact palette tokens */}
      <div
        className="mt-3.5 overflow-hidden rounded-md border"
        style={{
          backgroundColor: tokens.background,
          borderColor: tokens.border,
        }}
      >
        <div
          className="flex items-center justify-between border-b px-3 py-2"
          style={{
            backgroundColor: tokens.surface,
            borderColor: tokens.border,
          }}
        >
          <span className="text-[11px] font-semibold" style={{ color: tokens.primary }}>
            Khata Pro
          </span>
          <span
            className="rounded px-2 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: tokens.primary,
              color: tokens.onPrimary,
            }}
          >
            New Bill
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2 p-2.5">
          <div
            className="rounded border p-2"
            style={{
              backgroundColor: tokens.surface,
              borderColor: tokens.border,
            }}
          >
            <div className="text-[9px]" style={{ color: tokens.textSecondary }}>
              Receivable
            </div>
            <div className="mt-0.5 font-mono-tabular text-[11px] font-semibold" style={{ color: tokens.textPrimary }}>
              ₹4,052
            </div>
          </div>
          <div
            className="rounded border p-2"
            style={{
              backgroundColor: tokens.surface,
              borderColor: tokens.border,
            }}
          >
            <div className="text-[9px]" style={{ color: tokens.textSecondary }}>
              Collected
            </div>
            <div className="mt-0.5 font-mono-tabular text-[11px] font-semibold" style={{ color: tokens.success }}>
              ₹1,100
            </div>
          </div>
          <div
            className="rounded border p-2"
            style={{
              backgroundColor: tokens.surface,
              borderColor: tokens.border,
            }}
          >
            <div className="text-[9px]" style={{ color: tokens.textSecondary }}>
              Reversal
            </div>
            <div className="mt-0.5 font-mono-tabular text-[11px] font-semibold" style={{ color: tokens.danger }}>
              ₹200
            </div>
          </div>
        </div>
      </div>

      {/* Semantic token swatch row */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {swatches.map((s) => (
          <div key={s.label} className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
            <span
              className="h-3.5 w-3.5 rounded-sm border border-slate-300"
              style={{ backgroundColor: s.color }}
              title={`${s.label}: ${s.color}`}
            />
            <span>{s.label}</span>
          </div>
        ))}
      </div>
    </button>
  );
}
