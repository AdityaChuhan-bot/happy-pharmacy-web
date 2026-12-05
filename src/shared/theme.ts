/**
 * Cross-platform theme tokens and preference resolution shared between
 * Khata Pro Web and Android applications.
 */

export type ThemePaletteId = 'navy-platinum' | 'midnight-emerald';
export type ThemeAppearance = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';

export interface ThemePreference {
  palette: ThemePaletteId;
  appearance: ThemeAppearance;
}

export interface PaletteColorTokens {
  background: string;
  surface: string;
  elevatedSurface: string;
  primary: string;
  primaryHover: string;
  onPrimary: string;
  secondary: string;
  accent: string;
  textPrimary: string;
  textSecondary: string;
  border: string;
  success: string;
  danger: string;
}

export interface ThemePaletteDefinition {
  id: ThemePaletteId;
  name: string;
  subtitle: string;
  isDefault: boolean;
  light: PaletteColorTokens;
  dark: PaletteColorTokens;
}

export const THEME_STORAGE_KEY = 'khata_pro_theme_v1';
export const LEGACY_THEME_STORAGE_KEY = 'hpk_theme';

export const DEFAULT_THEME_PREFERENCE: ThemePreference = {
  palette: 'navy-platinum',
  appearance: 'system',
};

export const THEME_PALETTES: Record<ThemePaletteId, ThemePaletteDefinition> = {
  'navy-platinum': {
    id: 'navy-platinum',
    name: 'Navy & Platinum',
    subtitle: 'Executive fintech navy with crisp platinum neutrals',
    isDefault: true,
    light: {
      background: '#F5F7FA',
      surface: '#FFFFFF',
      elevatedSurface: '#EDF2F7',
      primary: '#142B46',
      primaryHover: '#0F2136',
      onPrimary: '#FFFFFF',
      secondary: '#416A91',
      accent: '#AAB7C5',
      textPrimary: '#192638',
      textSecondary: '#718096',
      border: '#E2E8F0',
      success: '#16865D',
      danger: '#D45B5B',
    },
    dark: {
      background: '#101A29',
      surface: '#192638',
      elevatedSurface: '#223248',
      primary: '#54799F',
      primaryHover: '#46698D',
      onPrimary: '#FFFFFF',
      secondary: '#8CA9C5',
      accent: '#C5CED8',
      textPrimary: '#F1F5F9',
      textSecondary: '#AAB7C5',
      border: '#304156',
      success: '#40C995',
      danger: '#F07878',
    },
  },
  'midnight-emerald': {
    id: 'midnight-emerald',
    name: 'Midnight Emerald',
    subtitle: 'Refined pharmacy emerald with warm gold accents',
    isDefault: false,
    light: {
      background: '#F7F8F5',
      surface: '#FFFFFF',
      elevatedSurface: '#EEF3EF',
      primary: '#087F5B',
      primaryHover: '#06684A',
      onPrimary: '#FFFFFF',
      secondary: '#A8C5B5',
      accent: '#C6A66B',
      textPrimary: '#202A26',
      textSecondary: '#77827C',
      border: '#E6EBE7',
      success: '#16865D',
      danger: '#D45B5B',
    },
    dark: {
      background: '#101714',
      surface: '#18231E',
      elevatedSurface: '#202C26',
      primary: '#25A879',
      primaryHover: '#1E9268',
      onPrimary: '#0B1511',
      secondary: '#83B6A0',
      accent: '#D5B779',
      textPrimary: '#EDF3EF',
      textSecondary: '#9BAAA1',
      border: '#2C3932',
      success: '#40C995',
      danger: '#F07878',
    },
  },
};

export const THEME_PALETTE_LIST: ThemePaletteDefinition[] = [
  THEME_PALETTES['navy-platinum'],
  THEME_PALETTES['midnight-emerald'],
];

export function isValidPaletteId(value: unknown): value is ThemePaletteId {
  return value === 'navy-platinum' || value === 'midnight-emerald';
}

export function isValidAppearance(value: unknown): value is ThemeAppearance {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function resolveThemeMode(
  appearance: ThemeAppearance,
  systemPrefersDark: boolean,
): ResolvedThemeMode {
  if (appearance === 'dark') return 'dark';
  if (appearance === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function getPaletteTokens(
  palette: ThemePaletteId,
  mode: ResolvedThemeMode,
): PaletteColorTokens {
  const def = THEME_PALETTES[palette] || THEME_PALETTES['navy-platinum'];
  return mode === 'dark' ? def.dark : def.light;
}

export function parseStoredThemePreference(
  rawJson: string | null | undefined,
  legacyTheme?: string | null,
): ThemePreference {
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      return {
        palette: isValidPaletteId(parsed.palette) ? parsed.palette : DEFAULT_THEME_PREFERENCE.palette,
        appearance: isValidAppearance(parsed.appearance)
          ? parsed.appearance
          : DEFAULT_THEME_PREFERENCE.appearance,
      };
    } catch {
      // Fall through to legacy/defaults
    }
  }

  if (legacyTheme === 'dark' || legacyTheme === 'light') {
    return {
      palette: DEFAULT_THEME_PREFERENCE.palette,
      appearance: legacyTheme,
    };
  }

  return { ...DEFAULT_THEME_PREFERENCE };
}

export function serializeThemePreference(preference: ThemePreference): string {
  return JSON.stringify({
    palette: isValidPaletteId(preference.palette) ? preference.palette : DEFAULT_THEME_PREFERENCE.palette,
    appearance: isValidAppearance(preference.appearance)
      ? preference.appearance
      : DEFAULT_THEME_PREFERENCE.appearance,
  });
}
