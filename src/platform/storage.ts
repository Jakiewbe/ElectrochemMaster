/**
 * Single Source of Truth for persisted UI preferences in `window.localStorage`.
 * Key names and value encodings are frozen for backward compatibility across upgrades.
 */
export const STORAGE_KEYS = {
  themeMode: 'ecm.themeMode.v1',
  plotSurface: 'ecm.plotSurface.v1',
  plotSurfacePinned: 'ecm.plotSurfacePinned.v1',
  lastModule: 'ecm.lastModule',
  railCollapsed: 'ecm.railCollapsed.v1',
  eisQueueCollapsed: 'ecm.eisQueueCollapsed.v1',
  ccQueueCollapsed: 'ecm.ccQueueCollapsed.v1',
  originStylePresetEis: 'ecm.originStylePreset.eis.v1',
  originStylePresetPulse: 'ecm.originStylePreset.pulse.v2',
  originStylePresetKinetics: 'ecm.originStylePreset.kinetics.v1',
  pulseRecipe: 'ecm.pulseRecipe.v2',
} as const;

export function readStorageString(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageString(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage unavailability / quota errors
  }
}

export function readStorageBool(key: string, fallback = false): boolean {
  const raw = readStorageString(key);
  if (raw === null) return fallback;
  return raw === 'true' || raw === '1';
}

export function writeStorageBool(
  key: string,
  value: boolean,
  encoding: 'boolean' | 'binary' = 'boolean',
): void {
  const serialized = encoding === 'binary' ? (value ? '1' : '0') : String(value);
  writeStorageString(key, serialized);
}

export function readStorageJson<T>(key: string): T | null {
  const raw = readStorageString(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeStorageJson(key: string, value: unknown): void {
  try {
    writeStorageString(key, JSON.stringify(value));
  } catch {
    // Ignore serialization errors
  }
}
