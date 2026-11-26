export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type PlotSurfaceMode = 'instrument' | 'paper';

export const THEME_MODE_STORAGE_KEY = 'ecm.themeMode.v1';
export const PLOT_SURFACE_STORAGE_KEY = 'ecm.plotSurface.v1';
export const PLOT_SURFACE_PINNED_STORAGE_KEY = 'ecm.plotSurfacePinned.v1';

export function loadSavedThemeMode(): ThemeMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'system';
    const raw = window.localStorage.getItem(THEME_MODE_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage unavailability
  }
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
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(PLOT_SURFACE_PINNED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function loadSavedPlotSurface(resolvedTheme?: ResolvedTheme): PlotSurfaceMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const pinned = window.localStorage.getItem(PLOT_SURFACE_PINNED_STORAGE_KEY) === 'true';
      const raw = window.localStorage.getItem(PLOT_SURFACE_STORAGE_KEY);
      if (pinned && (raw === 'paper' || raw === 'instrument')) {
        return raw;
      }
      if (!pinned && resolvedTheme) {
        return resolvedTheme === 'light' ? 'paper' : 'instrument';
      }
      if (raw === 'paper' || raw === 'instrument') {
        return raw;
      }
    }
  } catch {
    // Ignore storage errors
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
