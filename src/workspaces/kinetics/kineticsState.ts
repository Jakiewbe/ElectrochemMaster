import {
  pickNativeFilePaths,
  readNativeFileBytes,
} from '../../platform/nativeFiles';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import {
  createDefaultCyclingAnalysisConfig,
  type CyclingAnalysisConfig,
  type CyclingDataset,
} from '../../science/cycling';
import {
  DEFAULT_CV_SUITE_CONFIG,
  type CvParsedCurve,
  type CvScanRateOverrideMap,
  type CvSuiteConfig,
} from '../../science/cv';
import { sha256Hex } from '../../science/hash';
import {
  DEFAULT_PITT_ANALYSIS_CONFIG,
  type PittAnalysisConfig,
  type PittDataset,
} from '../../science/pitt';
import {
  createDefaultTransferenceConfig,
  type CaTransientDataset,
  type TransferenceAnalysisConfig,
} from '../../science/transference';

export type KineticsSubTab = 'cycling' | 'cv' | 'transference' | 'pitt';

export interface CyclingDatasetSettings {
  datasetId: string;
  contentSignature: string;
  config: CyclingAnalysisConfig;
}

export interface TransferenceStateSettings {
  datasetId: string;
  contentSignature: string;
  config: TransferenceAnalysisConfig;
}

export interface PittStateSettings {
  datasetId: string;
  contentSignature: string;
  config: PittAnalysisConfig;
}

export function createDefaultCyclingDatasetSettings(
  dataset: CyclingDataset,
  configOverrides?: Partial<CyclingAnalysisConfig>,
): CyclingDatasetSettings {
  return {
    datasetId: dataset.datasetId,
    contentSignature: dataset.contentSignature,
    config: { ...createDefaultCyclingAnalysisConfig(dataset), ...configOverrides },
  };
}

export function createDefaultCaStateSettings(
  dataset: CaTransientDataset,
  configOverrides?: Partial<TransferenceAnalysisConfig>,
): TransferenceStateSettings {
  const base = createDefaultTransferenceConfig(dataset);
  return {
    datasetId: dataset.datasetId,
    contentSignature: dataset.contentSignature,
    config: {
      ...base,
      ...configOverrides,
      deltaVConfirmed:
        dataset.detectedDeltaVMv !== null
          ? true
          : Boolean(configOverrides?.deltaVConfirmed),
    },
  };
}

export function createDefaultPittStateSettings(
  dataset: PittDataset,
  configOverrides?: Partial<PittAnalysisConfig>,
): PittStateSettings {
  return {
    datasetId: dataset.datasetId,
    contentSignature: dataset.contentSignature,
    config: {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: dataset.headerThicknessUm,
      thicknessUnit: 'um',
      electrodeAreaValue: dataset.headerElectrodeAreaCm2,
      electrodeAreaUnit: 'cm2',
      ...configOverrides,
      stepOverrides: configOverrides?.stepOverrides ?? {},
    },
  };
}

export function pruneCvScanRateOverrides(
  overrides: CvScanRateOverrideMap,
  curves: readonly CvParsedCurve[],
): CvScanRateOverrideMap {
  const sigById = new Map(curves.map((c) => [c.curveId, c.contentSignature]));
  let changed = false;
  const next: CvScanRateOverrideMap = {};
  for (const [curveId, entry] of Object.entries(overrides)) {
    if (sigById.get(curveId) === entry.contentSignature) next[curveId] = entry;
    else changed = true;
  }
  return changed ? next : overrides;
}

export interface KineticsPersistedStateV1 {
  schemaVersion: 'electrochemmaster_kinetics_v1';
  activeSubTab: KineticsSubTab;
  cyclingDatasets: CyclingDataset[];
  cyclingSettingsById: Record<string, CyclingDatasetSettings>;
  selectedCyclingId: string | null;
  cvCurves: CvParsedCurve[];
  cvConfig: CvSuiteConfig;
  cvScanRateOverrides: CvScanRateOverrideMap;
  caDatasets: CaTransientDataset[];
  caSettingsById: Record<string, TransferenceStateSettings>;
  selectedCaId: string | null;
  pittDatasets: PittDataset[];
  pittSettingsById: Record<string, PittStateSettings>;
  selectedPittId: string | null;
}

export function createEmptyKineticsState(): KineticsPersistedStateV1 {
  return {
    schemaVersion: 'electrochemmaster_kinetics_v1',
    activeSubTab: 'cycling',
    cyclingDatasets: [],
    cyclingSettingsById: {},
    selectedCyclingId: null,
    cvCurves: [],
    cvConfig: { ...DEFAULT_CV_SUITE_CONFIG },
    cvScanRateOverrides: {},
    caDatasets: [],
    caSettingsById: {},
    selectedCaId: null,
    pittDatasets: [],
    pittSettingsById: {},
    selectedPittId: null,
  };
}

export function countKineticsItems(state: KineticsPersistedStateV1): number {
  return (
    state.cyclingDatasets.length +
    state.cvCurves.length +
    state.caDatasets.length +
    state.pittDatasets.length
  );
}

export function hasAnyKineticsData(state: KineticsPersistedStateV1): boolean {
  return countKineticsItems(state) > 0;
}

export function normalizeKineticsPersistedState(raw: unknown): KineticsPersistedStateV1 {
  const empty = createEmptyKineticsState();
  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as Partial<KineticsPersistedStateV1>;
  const activeSubTab: KineticsSubTab =
    obj.activeSubTab === 'cv' ||
    obj.activeSubTab === 'transference' ||
    obj.activeSubTab === 'pitt'
      ? obj.activeSubTab
      : 'cycling';

  const cyclingDatasets = Array.isArray(obj.cyclingDatasets)
    ? obj.cyclingDatasets.filter(
        (d): d is CyclingDataset =>
          Boolean(d && typeof d === 'object' && typeof d.datasetId === 'string' && Array.isArray(d.branches)),
      )
    : [];
  const validDatasetSig = new Map(cyclingDatasets.map((d) => [d.datasetId, d.contentSignature]));
  const cyclingSettingsById: Record<string, CyclingDatasetSettings> = {};
  if (obj.cyclingSettingsById && typeof obj.cyclingSettingsById === 'object') {
    for (const [id, entry] of Object.entries(obj.cyclingSettingsById)) {
      if (
        entry &&
        typeof entry === 'object' &&
        validDatasetSig.get(id) === entry.contentSignature &&
        entry.config &&
        typeof entry.config === 'object'
      ) {
        const ds = cyclingDatasets.find((d) => d.datasetId === id);
        if (ds) cyclingSettingsById[id] = createDefaultCyclingDatasetSettings(ds, entry.config);
      }
    }
  }
  const selectedCyclingId =
    typeof obj.selectedCyclingId === 'string' && validDatasetSig.has(obj.selectedCyclingId)
      ? obj.selectedCyclingId
      : cyclingDatasets[0]?.datasetId ?? null;

  const cvCurves = Array.isArray(obj.cvCurves)
    ? obj.cvCurves.filter(
        (c): c is CvParsedCurve =>
          Boolean(c && typeof c === 'object' && typeof c.curveId === 'string' && Array.isArray(c.cycles)),
      )
    : [];
  const cvConfig: CvSuiteConfig =
    obj.cvConfig && typeof obj.cvConfig === 'object'
      ? { ...DEFAULT_CV_SUITE_CONFIG, ...obj.cvConfig }
      : { ...DEFAULT_CV_SUITE_CONFIG };
  const rawOverrides =
    obj.cvScanRateOverrides && typeof obj.cvScanRateOverrides === 'object'
      ? obj.cvScanRateOverrides
      : {};
  const cvScanRateOverrides = pruneCvScanRateOverrides(rawOverrides, cvCurves);

  const caDatasets = Array.isArray(obj.caDatasets)
    ? obj.caDatasets.filter(
        (d): d is CaTransientDataset =>
          Boolean(
            d &&
              typeof d === 'object' &&
              typeof d.datasetId === 'string' &&
              Array.isArray(d.timeS) &&
              Array.isArray(d.currentA),
          ),
      )
    : [];
  const validCaSig = new Map(caDatasets.map((d) => [d.datasetId, d.contentSignature]));
  const caSettingsById: Record<string, TransferenceStateSettings> = {};
  if (obj.caSettingsById && typeof obj.caSettingsById === 'object') {
    for (const [id, entry] of Object.entries(obj.caSettingsById)) {
      if (
        entry &&
        typeof entry === 'object' &&
        validCaSig.get(id) === entry.contentSignature &&
        entry.config &&
        typeof entry.config === 'object'
      ) {
        const ds = caDatasets.find((d) => d.datasetId === id);
        if (ds) {
          const restoredCfg: Partial<TransferenceAnalysisConfig> = { ...entry.config };
          if (ds.detectedDeltaVMv === null && restoredCfg.deltaVConfirmed !== true) {
            restoredCfg.deltaVMv = null;
            restoredCfg.deltaVConfirmed = false;
          }
          caSettingsById[id] = createDefaultCaStateSettings(ds, restoredCfg);
        }
      }
    }
  }
  const selectedCaId =
    typeof obj.selectedCaId === 'string' && validCaSig.has(obj.selectedCaId)
      ? obj.selectedCaId
      : caDatasets[0]?.datasetId ?? null;

  const pittDatasets = Array.isArray(obj.pittDatasets)
    ? obj.pittDatasets.filter(
        (d): d is PittDataset =>
          Boolean(d && typeof d === 'object' && typeof d.datasetId === 'string' && Array.isArray(d.steps)),
      )
    : [];
  const validPittSig = new Map(pittDatasets.map((d) => [d.datasetId, d.contentSignature]));
  const pittSettingsById: Record<string, PittStateSettings> = {};
  if (obj.pittSettingsById && typeof obj.pittSettingsById === 'object') {
    for (const [id, entry] of Object.entries(obj.pittSettingsById)) {
      if (
        entry &&
        typeof entry === 'object' &&
        validPittSig.get(id) === entry.contentSignature &&
        entry.config &&
        typeof entry.config === 'object'
      ) {
        const ds = pittDatasets.find((d) => d.datasetId === id);
        if (ds) pittSettingsById[id] = createDefaultPittStateSettings(ds, entry.config);
      }
    }
  }
  const selectedPittId =
    typeof obj.selectedPittId === 'string' && validPittSig.has(obj.selectedPittId)
      ? obj.selectedPittId
      : pittDatasets[0]?.datasetId ?? null;

  return {
    schemaVersion: 'electrochemmaster_kinetics_v1',
    activeSubTab,
    cyclingDatasets,
    cyclingSettingsById,
    selectedCyclingId,
    cvCurves,
    cvConfig,
    cvScanRateOverrides,
    caDatasets,
    caSettingsById,
    selectedCaId,
    pittDatasets,
    pittSettingsById,
    selectedPittId,
  };
}

export interface KineticsPathIdentityItem {
  fileName: string;
  sourcePath?: string;
  contentSignature: string;
}

export function resolveKineticsImportFileKey(
  file: { name: string; path?: string; webkitRelativePath?: string },
  bytes: Uint8Array,
  existingItems: readonly KineticsPathIdentityItem[],
  assignedKeys: Set<string>,
): string {
  const explicitRel = (file.path || file.webkitRelativePath || '').trim();
  if (explicitRel) {
    assignedKeys.add(explicitRel.replace(/\\/g, '/').toLowerCase());
    return explicitRel;
  }
  const sig = sha256Hex(bytes);
  const baseLower = file.name.trim().replace(/^.*[\\/]/, '').toLowerCase();
  const existingKeySet = new Set(
    existingItems.map((item) =>
      (item.sourcePath && item.sourcePath.trim() ? item.sourcePath : item.fileName)
        .trim()
        .replace(/\\/g, '/')
        .toLowerCase(),
    ),
  );
  const sigCurve0 = sha256Hex(`${sig}#curve-0`);
  const candidateKeyMap = new Map<string, string>();
  for (const item of existingItems) {
    if (item.contentSignature !== sig && item.contentSignature !== sigCurve0) continue;
    if (item.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase() !== baseLower) continue;
    const rawKey = (item.sourcePath && item.sourcePath.trim() ? item.sourcePath : item.fileName)
      .trim()
      .replace(/\\/g, '/');
    const normLower = rawKey.toLowerCase();
    if (assignedKeys.has(normLower)) continue;
    if (!rawKey.includes('/') || normLower.startsWith('picker-')) {
      if (!candidateKeyMap.has(normLower)) candidateKeyMap.set(normLower, rawKey);
    }
  }
  if (candidateKeyMap.size === 1) {
    const [normLower, reused] = [...candidateKeyMap.entries()][0];
    assignedKeys.add(normLower);
    return reused;
  }
  let candidate = `picker-${sig.slice(0, 8)}/${file.name}`;
  let dup = 2;
  while (
    assignedKeys.has(candidate.toLowerCase()) ||
    existingKeySet.has(candidate.toLowerCase())
  ) {
    candidate = `picker-${sig.slice(0, 8)}-${dup}/${file.name}`;
    dup += 1;
  }
  assignedKeys.add(candidate.toLowerCase());
  return candidate;
}

export interface KineticsRawFilePayload {
  name: string;
  displayName: string;
  bytes: Uint8Array;
  readError?: string;
}

export async function readBrowserKineticsFilePayloads(
  files: readonly File[],
  existingItems: readonly KineticsPathIdentityItem[],
  canContinue: () => boolean,
): Promise<KineticsRawFilePayload[] | null> {
  const assignedKeys = new Set<string>();
  const payloads: KineticsRawFilePayload[] = [];
  for (const f of files) {
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (!canContinue()) return null;
      const withMeta = f as File & { path?: string; webkitRelativePath?: string };
      const name = resolveKineticsImportFileKey(withMeta, bytes, existingItems, assignedKeys);
      payloads.push({ name, displayName: f.name, bytes });
    } catch (err) {
      if (!canContinue()) return null;
      payloads.push({
        name: f.name,
        displayName: f.name,
        bytes: new Uint8Array(0),
        readError: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return payloads;
}

export async function pickNativeKineticsPayloads(
  filters: Array<{ name: string; extensions: string[] }>,
  canContinue: () => boolean,
): Promise<KineticsRawFilePayload[] | 'fallback_input' | null> {
  if (!isTauriRuntime()) return 'fallback_input';
  const paths = await pickNativeFilePaths(filters);
  if (!paths || paths.length === 0 || !canContinue()) return null;
  const payloads: KineticsRawFilePayload[] = [];
  for (const p of paths) {
    const displayName = p.replace(/^.*[\\/]/, '') || p;
    try {
      const bytes = await readNativeFileBytes(p);
      if (!canContinue()) return null;
      payloads.push({ name: p, displayName, bytes });
    } catch (err) {
      if (!canContinue()) return null;
      payloads.push({
        name: p,
        displayName,
        bytes: new Uint8Array(0),
        readError: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return payloads;
}
