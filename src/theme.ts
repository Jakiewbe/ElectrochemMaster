import {
  STORAGE_KEYS,
  readStorageBool,
  readStorageString,
} from './platform/storage';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type PlotSurfaceMode = 'instrument' | 'paper';

export const THEME_MODE_STORAGE_KEY = STORAGE_KEYS.themeMode;
export const PLOT_SURFACE_STORAGE_KEY = STORAGE_KEYS.plotSurface;
export const PLOT_SURFACE_PINNED_STORAGE_KEY = STORAGE_KEYS.plotSurfacePinned;

export function loadSavedThemeMode(): ThemeMode {
  const raw = readStorageString(THEME_MODE_STORAGE_KEY);
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return 'system';
}

export function getSystemPrefersLight(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: light)').matches;
    }
  } catch {
    // Default to dark instrument in headless environments
  }
  return false;
}

export function resolveThemeMode(mode: ThemeMode, systemPrefersLight: boolean): ResolvedTheme {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  return systemPrefersLight ? 'light' : 'dark';
}

export function loadSavedPlotSurfacePinned(): boolean {
  return readStorageBool(PLOT_SURFACE_PINNED_STORAGE_KEY, false);
}

export function loadSavedPlotSurface(resolvedTheme?: ResolvedTheme): PlotSurfaceMode {
  const pinned = readStorageBool(PLOT_SURFACE_PINNED_STORAGE_KEY, false);
  const raw = readStorageString(PLOT_SURFACE_STORAGE_KEY);
  if (pinned && (raw === 'paper' || raw === 'instrument')) {
    return raw;
  }
  if (!pinned && resolvedTheme) {
    return resolvedTheme === 'light' ? 'paper' : 'instrument';
  }
  if (raw === 'paper' || raw === 'instrument') {
    return raw;
  }
  return resolvedTheme === 'light' ? 'paper' : 'instrument';
}

export function applyInitialDocumentTheme(): void {
  if (typeof document === 'undefined') return;
  const mode = loadSavedThemeMode();
  const resolvedTheme = resolveThemeMode(mode, getSystemPrefersLight());
  const surface = loadSavedPlotSurface(resolvedTheme);
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.dataset.plotSurface = surface;
  document.documentElement.style.colorScheme = resolvedTheme;
}
