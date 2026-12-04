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

export type KineticsSubTab = 'cycling' | 'cv';

export interface CyclingDatasetSettings {
  datasetId: string;
  contentSignature: string;
  config: CyclingAnalysisConfig;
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
  };
}

export function hasAnyKineticsData(state: KineticsPersistedStateV1): boolean {
  return state.cyclingDatasets.length > 0 || state.cvCurves.length > 0;
}

export function normalizeKineticsPersistedState(raw: unknown): KineticsPersistedStateV1 {
  const empty = createEmptyKineticsState();
  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as Partial<KineticsPersistedStateV1>;
  const activeSubTab: KineticsSubTab = obj.activeSubTab === 'cv' ? 'cv' : 'cycling';
  const cyclingDatasets = Array.isArray(obj.cyclingDatasets)
    ? obj.cyclingDatasets
        .filter(
          (d): d is CyclingDataset =>
            Boolean(d && typeof d === 'object' && typeof d.datasetId === 'string' && Array.isArray(d.branches)),
        )
        .map((d) =>
          !d.datasetId.startsWith('cyc-')
            ? {
                ...d,
                branches: d.branches.map((b) =>
                  b.cvTailStartIsExclusive === undefined ? { ...b, cvTailStartIsExclusive: true } : b,
                ),
              }
            : d,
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
        if (ds) {
          cyclingSettingsById[id] = createDefaultCyclingDatasetSettings(ds, entry.config);
        }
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

  return {
    schemaVersion: 'electrochemmaster_kinetics_v1',
    activeSubTab,
    cyclingDatasets,
    cyclingSettingsById,
    selectedCyclingId,
    cvCurves,
    cvConfig,
    cvScanRateOverrides,
  };
}
