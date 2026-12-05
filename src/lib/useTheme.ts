import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_THEME_PREFERENCE,
  LEGACY_THEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
  parseStoredThemePreference,
  resolveThemeMode,
  serializeThemePreference,
  type ResolvedThemeMode,
  type ThemeAppearance,
  type ThemePaletteId,
  type ThemePreference,
} from '../shared/theme';

function readSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function readInitialPreference(): ThemePreference {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_THEME_PREFERENCE };
  }
  try {
    return parseStoredThemePreference(
      window.localStorage.getItem(THEME_STORAGE_KEY),
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY),
    );
  } catch {
    return { ...DEFAULT_THEME_PREFERENCE };
  }
}

export function applyThemeToDocument(palette: ThemePaletteId, mode: ResolvedThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.palette = palette;
  root.dataset.theme = mode;
  root.classList.toggle('dark', mode === 'dark');
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(readInitialPreference);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(readSystemPrefersDark);

  const resolvedMode = resolveThemeMode(preference.appearance, systemPrefersDark);

  // Sync DOM attributes & classes whenever palette or resolved mode changes
  useEffect(() => {
    applyThemeToDocument(preference.palette, resolvedMode);
  }, [preference.palette, resolvedMode]);

  // Listen to OS/browser prefers-color-scheme changes live
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    setSystemPrefersDark(mql.matches);
    mql.addEventListener('change', handleChange);
    return () => mql.removeEventListener('change', handleChange);
  }, []);

  // Keep multiple tabs in sync cleanly
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) {
        setPreference(parseStoredThemePreference(event.newValue));
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const persistPreference = useCallback((next: ThemePreference) => {
    setPreference(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, serializeThemePreference(next));
      window.localStorage.removeItem(LEGACY_THEME_STORAGE_KEY);
    } catch {
      // Ignore storage quota/privacy restrictions
    }
  }, []);

  const setPalette = useCallback(
    (palette: ThemePaletteId) => {
      persistPreference({ ...preference, palette });
    },
    [preference, persistPreference],
  );

  const setAppearance = useCallback(
    (appearance: ThemeAppearance) => {
      persistPreference({ ...preference, appearance });
    },
    [preference, persistPreference],
  );

  return {
    palette: preference.palette,
    appearance: preference.appearance,
    resolvedMode,
    systemPrefersDark,
    setPalette,
    setAppearance,
  };
}
