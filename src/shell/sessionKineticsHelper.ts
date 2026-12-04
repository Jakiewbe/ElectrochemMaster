import type { MainModule } from '../app/workbenchTypes';
import { decodeHeaderPreview } from '../platform/fileClassification';
import type { CvParsedCurve } from '../science/cv';
import type { CyclingDataset } from '../science/cycling';
import {
  createDefaultCyclingDatasetSettings,
  createEmptyKineticsState,
  hasAnyKineticsData,
  normalizeKineticsPersistedState,
  pruneCvScanRateOverrides,
  type KineticsPersistedStateV1,
  type KineticsSubTab,
} from '../workspaces/kinetics/kineticsState';

export function serializeKineticsStateForArchive(state: KineticsPersistedStateV1): string | null {
  if (!hasAnyKineticsData(state)) return null;
  return JSON.stringify(state);
}

export function deserializeKineticsStateFromArchive(rawJson?: string | null): KineticsPersistedStateV1 {
  if (!rawJson || !rawJson.trim()) return createEmptyKineticsState();
  try {
    return normalizeKineticsPersistedState(JSON.parse(rawJson));
  } catch {
    return createEmptyKineticsState();
  }
}

export function hasExplicitCvHeaderSignature(fileName: string, headerBytes: Uint8Array): boolean {
  const lower = fileName.toLowerCase();
  if (!/\.(mpt|txt|csv|tsv)$/i.test(lower)) return false;
  const head = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  if (
    head.includes('cyclic voltammetry') ||
    head.includes('linear sweep voltammetry') ||
    head.includes('scan rate (v/s)')
  ) {
    return true;
  }
  if (head.includes('potential/v') && (head.includes('current/a') || head.includes('current/ma'))) {
    return true;
  }
  return false;
}

export function shouldInterceptDropForKinetics(
  fileName: string,
  headerBytes: Uint8Array,
  activeModule: MainModule,
): KineticsSubTab | null {
  if (hasExplicitCvHeaderSignature(fileName, headerBytes)) {
    return 'cv';
  }
  if (activeModule !== 'kinetics') return null;
  if (/\.(ndax|cex|mpt|csv|tsv|txt|xlsx)$/i.test(fileName)) {
    return 'cycling';
  }
  return null;
}

export async function parseRoutedKineticsItems(
  items: ReadonlyArray<{ name: string; bytes: Uint8Array; targetTab: KineticsSubTab }>,
  preferredSubTab: KineticsSubTab,
): Promise<{
  cyclingDatasets: CyclingDataset[];
  cvCurves: CvParsedCurve[];
  errors: string[];
}> {
  const cyclingDatasets: CyclingDataset[] = [];
  const cvCurves: CvParsedCurve[] = [];
  const errors: string[] = [];

  for (const item of items) {
    const effectiveTab: KineticsSubTab =
      item.targetTab === 'cv' || (preferredSubTab === 'cv' && /\.(mpt|txt|csv|tsv)$/i.test(item.name))
        ? 'cv'
        : 'cycling';
    try {
      if (effectiveTab === 'cv') {
        const { parseCvFileBytes } = await import('../adapters/cv/parseCvDataset');
        cvCurves.push(...parseCvFileBytes(item.name, item.bytes));
      } else {
        const { parseCyclingDatasetBytes } = await import('../adapters/cycling/parseCyclingDataset');
        cyclingDatasets.push(await parseCyclingDatasetBytes(item.name, item.bytes));
      }
    } catch (err) {
      errors.push(`${item.name} (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  return { cyclingDatasets, cvCurves, errors };
}

export function mergeImportedKineticsState(
  prev: KineticsPersistedStateV1,
  imported: { cyclingDatasets: CyclingDataset[]; cvCurves: CvParsedCurve[] },
): KineticsPersistedStateV1 {
  const nextCycling = [...prev.cyclingDatasets];
  const nextCyclingSettings = { ...prev.cyclingSettingsById };
  let nextSelectedCycling = prev.selectedCyclingId;

  for (const ds of imported.cyclingDatasets) {
    const existingIdx = nextCycling.findIndex((x) => x.datasetId === ds.datasetId);
    if (existingIdx >= 0) {
      nextCycling[existingIdx] = ds;
    } else {
      nextCycling.push(ds);
    }
    nextCyclingSettings[ds.datasetId] = createDefaultCyclingDatasetSettings(ds);
    nextSelectedCycling = ds.datasetId;
  }

  const nextCv = [...prev.cvCurves];
  for (const curve of imported.cvCurves) {
    const existingIdx = nextCv.findIndex((x) => x.curveId === curve.curveId);
    if (existingIdx >= 0) nextCv[existingIdx] = curve;
    else nextCv.push(curve);
  }
  const nextCvOverrides = pruneCvScanRateOverrides(prev.cvScanRateOverrides, nextCv);

  const activeSubTab: KineticsSubTab =
    imported.cvCurves.length > 0 && imported.cyclingDatasets.length === 0
      ? 'cv'
      : imported.cyclingDatasets.length > 0 && imported.cvCurves.length === 0
        ? 'cycling'
        : prev.activeSubTab;

  return {
    ...prev,
    activeSubTab,
    cyclingDatasets: nextCycling,
    cyclingSettingsById: nextCyclingSettings,
    selectedCyclingId: nextSelectedCycling ?? nextCycling[0]?.datasetId ?? null,
    cvCurves: nextCv,
    cvScanRateOverrides: nextCvOverrides,
  };
}
