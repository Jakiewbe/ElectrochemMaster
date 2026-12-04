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

function stripCommentNoteLines(head: string): string {
  return head
    .split(/\r\n|\n|\r/)
    .filter((line) => !/^\s*(?:note|remark|comment|备注|说明)\s*[:=]/i.test(line))
    .join('\n');
}

function hasCyclerOrPulseStepSignature(fileName: string, headerBytes: Uint8Array): boolean {
  const lower = fileName.toLowerCase();
  if (/\.(ndax|cex|xlsx)$/i.test(lower)) return true;
  if (!/\.(mpt|txt|csv|tsv)$/i.test(lower)) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('step_type') ||
    cleanHead.includes('step type') ||
    cleanHead.includes('step_index') ||
    cleanHead.includes('step index') ||
    cleanHead.includes('step_id') ||
    cleanHead.includes('step id') ||
    cleanHead.includes('step_no') ||
    cleanHead.includes('step no') ||
    cleanHead.includes('step_time') ||
    cleanHead.includes('step time') ||
    cleanHead.includes('prog. time') ||
    cleanHead.includes('charge_cap') ||
    cleanHead.includes('discharge_cap') ||
    cleanHead.includes('工步') ||
    cleanHead.includes('充电容量') ||
    cleanHead.includes('放电容量') ||
    cleanHead.includes('modulo bat') ||
    cleanHead.includes('galvanostatic cycling with potential limitation')
  );
}

export function hasExplicitCvHeaderSignature(fileName: string, headerBytes: Uint8Array): boolean {
  const lower = fileName.toLowerCase();
  if (!/\.(mpt|txt|csv|tsv)$/i.test(lower)) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  if (hasCyclerOrPulseStepSignature(fileName, headerBytes)) return false;
  return (
    cleanHead.includes('cyclic voltammetry') ||
    cleanHead.includes('linear sweep voltammetry') ||
    cleanHead.includes('scan rate (v/s)')
  );
}

function normalizeKineticsFileKey(pathOrName: string): string {
  return pathOrName.trim().replace(/\\/g, '/').toLowerCase();
}

function fileBasenameKey(pathOrName: string): string {
  return normalizeKineticsFileKey(pathOrName).replace(/^.*\//, '');
}

export interface KineticsImportGate {
  nextCallOrder(): number;
  invalidateAll(): void;
  beginParse(callOrder: number): AbortSignal | null;
  canCommit(callOrder: number, signal?: AbortSignal | null): boolean;
}

export function createKineticsImportGate(): KineticsImportGate {
  let seq = 0;
  let highestStartedOrder = 0;
  let activeAbort: AbortController | null = null;
  return {
    nextCallOrder() {
      seq += 1;
      return seq;
    },
    invalidateAll() {
      seq += 1;
      highestStartedOrder = seq;
      activeAbort?.abort();
      activeAbort = null;
    },
    beginParse(callOrder: number): AbortSignal | null {
      if (callOrder < highestStartedOrder) return null;
      if (callOrder > highestStartedOrder) {
        activeAbort?.abort();
      }
      highestStartedOrder = callOrder;
      const controller = new AbortController();
      activeAbort = controller;
      return controller.signal;
    },
    canCommit(callOrder: number, signal?: AbortSignal | null): boolean {
      if (signal?.aborted) return false;
      return callOrder >= highestStartedOrder && !(activeAbort?.signal.aborted ?? false);
    },
  };
}

function cyclingIdentityKey(ds: CyclingDataset): string {
  const withPath = (ds as CyclingDataset & { sourcePath?: string }).sourcePath;
  return normalizeKineticsFileKey(withPath && withPath.trim() ? withPath : ds.fileName);
}

function cvIdentityKey(curve: CvParsedCurve): string {
  const withPath = (curve as CvParsedCurve & { sourcePath?: string }).sourcePath;
  return normalizeKineticsFileKey(withPath && withPath.trim() ? withPath : curve.fileName);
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
  signal?: AbortSignal,
): Promise<{
  cyclingDatasets: CyclingDataset[];
  cvCurves: CvParsedCurve[];
  errors: string[];
}> {
  const cyclingDatasets: CyclingDataset[] = [];
  const cvCurves: CvParsedCurve[] = [];
  const errors: string[] = [];

  for (const item of items) {
    if (signal?.aborted) break;
    const isCyclerStep = hasCyclerOrPulseStepSignature(item.name, item.bytes);
    const effectiveTab: KineticsSubTab =
      !isCyclerStep &&
      (item.targetTab === 'cv' ||
        (preferredSubTab === 'cv' && /\.(mpt|txt|csv|tsv)$/i.test(item.name)))
        ? 'cv'
        : 'cycling';
    try {
      if (effectiveTab === 'cv') {
        const { parseCvFileBytes } = await import('../adapters/cv/parseCvDataset');
        if (signal?.aborted) break;
        cvCurves.push(...parseCvFileBytes(item.name, item.bytes));
      } else {
        const { parseAndAnalyzeCyclingBytes } = await import('../app/cyclingWorker');
        if (signal?.aborted) break;
        const { dataset } = await parseAndAnalyzeCyclingBytes({
          fileName: item.name,
          bytes: item.bytes,
          signal,
        });
        if (signal?.aborted) break;
        cyclingDatasets.push(dataset);
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) break;
      const shortName = item.name.replace(/^.*[\\/]/, '');
      errors.push(`${shortName} (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  return { cyclingDatasets, cvCurves, errors };
}

function isLegacySingleNameMatch(
  oldPath: string | undefined,
  oldName: string,
  oldSig: string,
  _newPath: string | undefined,
  newName: string,
  newSig: string,
): boolean {
  if (oldSig !== newSig) return false;
  if (oldPath) return false;
  return fileBasenameKey(oldName) === fileBasenameKey(newName);
}

export function mergeImportedKineticsState(
  prev: KineticsPersistedStateV1,
  imported: { cyclingDatasets: CyclingDataset[]; cvCurves: CvParsedCurve[] },
): KineticsPersistedStateV1 {
  const replacedCyclingKeys = new Set(imported.cyclingDatasets.map(cyclingIdentityKey));
  const nextCycling = prev.cyclingDatasets.filter((ds) => {
    if (replacedCyclingKeys.has(cyclingIdentityKey(ds))) return false;
    return !imported.cyclingDatasets.some((inc) =>
      isLegacySingleNameMatch(
        ds.sourcePath,
        ds.fileName,
        ds.contentSignature,
        inc.sourcePath,
        inc.fileName,
        inc.contentSignature,
      ),
    );
  });

  const nextCyclingSettings = { ...prev.cyclingSettingsById };
  let nextSelectedCycling = prev.selectedCyclingId;

  for (const ds of imported.cyclingDatasets) {
    const existingIdx = nextCycling.findIndex((x) => x.datasetId === ds.datasetId);
    if (existingIdx >= 0) {
      nextCycling[existingIdx] = ds;
    } else {
      nextCycling.push(ds);
    }
    const directPrior = prev.cyclingSettingsById[ds.datasetId];
    let migratedPrior =
      directPrior && directPrior.contentSignature === ds.contentSignature ? directPrior : undefined;
    if (!migratedPrior) {
      const legacyOldDs = prev.cyclingDatasets.find(
        (oldDs) =>
          oldDs.datasetId !== ds.datasetId &&
          isLegacySingleNameMatch(
            oldDs.sourcePath,
            oldDs.fileName,
            oldDs.contentSignature,
            ds.sourcePath,
            ds.fileName,
            ds.contentSignature,
          ),
      );
      if (legacyOldDs) {
        const cand = prev.cyclingSettingsById[legacyOldDs.datasetId];
        if (cand && cand.contentSignature === ds.contentSignature) {
          migratedPrior = cand;
        }
      }
    }
    nextCyclingSettings[ds.datasetId] = migratedPrior
      ? { ...migratedPrior, datasetId: ds.datasetId }
      : createDefaultCyclingDatasetSettings(ds);
    nextSelectedCycling = ds.datasetId;
  }
  const activeCyclingIds = new Set(nextCycling.map((d) => d.datasetId));
  for (const id of Object.keys(nextCyclingSettings)) {
    if (!activeCyclingIds.has(id)) delete nextCyclingSettings[id];
  }

  const replacedCvKeys = new Set(imported.cvCurves.map(cvIdentityKey));
  const nextCv = prev.cvCurves.filter((c) => {
    if (replacedCvKeys.has(cvIdentityKey(c))) return false;
    return !imported.cvCurves.some((inc) =>
      isLegacySingleNameMatch(
        c.sourcePath,
        c.fileName,
        c.contentSignature,
        inc.sourcePath,
        inc.fileName,
        inc.contentSignature,
      ),
    );
  });

  const migratedRawOverrides = { ...prev.cvScanRateOverrides };
  for (const curve of imported.cvCurves) {
    const existingIdx = nextCv.findIndex((x) => x.curveId === curve.curveId);
    if (existingIdx >= 0) nextCv[existingIdx] = curve;
    else nextCv.push(curve);

    const directOv = migratedRawOverrides[curve.curveId];
    if (!directOv || directOv.contentSignature !== curve.contentSignature) {
      const legacyOldCurve = prev.cvCurves.find(
        (oldC) =>
          oldC.curveId !== curve.curveId &&
          isLegacySingleNameMatch(
            oldC.sourcePath,
            oldC.fileName,
            oldC.contentSignature,
            curve.sourcePath,
            curve.fileName,
            curve.contentSignature,
          ),
      );
      if (legacyOldCurve) {
        const legacyOv = prev.cvScanRateOverrides[legacyOldCurve.curveId];
        if (legacyOv && legacyOv.contentSignature === curve.contentSignature) {
          migratedRawOverrides[curve.curveId] = {
            ...legacyOv,
            contentSignature: curve.contentSignature,
          };
        }
      }
    }
  }
  const nextCvOverrides = pruneCvScanRateOverrides(migratedRawOverrides, nextCv);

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
