import type { NotifyOptions } from '../app/workbenchTypes';
import { fitBatchSpectra } from '../eis/bridge';
import { buildOperandoDemoBundle } from '../eis/metadata';
import {
  defaultSpectrumSettings,
  mergeSafeFitResults,
  normalizeIndices,
  serializeSpectrumSettings,
  spectrumContentSignature,
  spectrumKey,
} from '../eis/spectrumState';
import type { CCCurve, EisSpectrumSettings, FitOutcome, LinKkResult, SpectrumData } from '../eis/types';
import { UNIFIED_PROJECT_SCHEMA, type UnifiedWorkbenchStateV2 } from '../eis/unifiedProject';
import { isTauriRuntime } from '../platform/tauriRuntime';
import {
  DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
  type ConductivityArrheniusPanelState,
} from '../workspaces/crossModal/ConductivityArrheniusSection';
import { DEFAULT_EIS_DERIVED_STATE, type EisDerivedState } from '../workspaces/eis/EisDerivedViews';
import type { ToastNotice } from './AppOverlays';

export interface DemoOverwriteSnapshot {
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  eisSettingsByKey: Record<string, EisSpectrumSettings>;
  eisDirtyByKey: Record<string, boolean>;
  eisLinKkByKey: Record<string, LinKkResult>;
  eisDerivedStateByKey: Record<string, EisDerivedState>;
  conductivityState: ConductivityArrheniusPanelState;
  ccCurves: CCCurve[];
  ccCurrentMaInput: string;
  ccActiveMassMgInput: string;
}

export function captureDemoOverwriteSnapshot(
  cur: DemoOverwriteSnapshot,
): DemoOverwriteSnapshot | null {
  if (cur.eisSpectra.length === 0 && cur.ccCurves.length === 0) return null;
  return { ...cur };
}

export async function executeOperandoDemoLoad(params: {
  prevSnapshot: DemoOverwriteSnapshot | null;
  applyState: (snap: DemoOverwriteSnapshot) => void;
  setFitsAndDirty: (fits: Record<string, FitOutcome>, dirty: Record<string, boolean>) => void;
  getLiveState: () => LiveDemoMergeState;
  isStillValid: () => boolean;
  invalidateDemoSeq: () => void;
  onBeforeFit: () => void;
  notify: (text: string, tone?: ToastNotice['tone'], options?: NotifyOptions) => void;
}): Promise<void> {
  const {
    prevSnapshot,
    applyState,
    setFitsAndDirty,
    getLiveState,
    isStillValid,
    invalidateDemoSeq,
    onBeforeFit,
    notify,
  } = params;
  const prepared = prepareOperandoDemoSession();
  applyState({
    eisSpectra: prepared.spectra,
    eisFitsByKey: {},
    eisSettingsByKey: prepared.demoSettings,
    eisDirtyByKey: {},
    eisLinKkByKey: {},
    eisDerivedStateByKey: {},
    conductivityState: DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
    ccCurves: prepared.ccCurves,
    ccCurrentMaInput: '',
    ccActiveMassMgInput: '',
  });
  onBeforeFit();

  const undoOpts: NotifyOptions | undefined = prevSnapshot
    ? {
        actionLabel: '撤销覆盖',
        onAction: () => {
          if (!isStillValid()) return;
          invalidateDemoSeq();
          applyState(prevSnapshot);
          notify('已撤销演示覆盖，恢复原有 EIS 与 CC 数据', 'info');
        },
      }
    : undefined;

  if (isTauriRuntime()) {
    try {
      const merged = await runOperandoDemoTauriFit({ prepared, getLiveState, isStillValid });
      if (!merged) return;
      setFitsAndDirty(merged.nextFits, merged.nextDirty);
      notify(
        merged.acceptedCount > 0
          ? `已加载 5 阶段原位双弧 EIS + 4 分段 CC 演示数据并完成 ${merged.acceptedCount} 组拟合`
          : '已加载原位演示数据集',
        'ok',
        undoOpts,
      );
      return;
    } catch {
      // Fall through to raw load
    }
  }
  if (!isStillValid()) return;
  notify('已加载 5 阶段原位双弧 EIS + 4 分段 CC 演示数据集', 'ok', undoOpts);
}

export interface OperandoDemoPrepared {
  spectra: SpectrumData[];
  ccCurves: CCCurve[];
  demoSettings: Record<string, EisSpectrumSettings>;
  submittedSignatures: Record<string, string>;
  submittedContentSignatures: Record<string, string>;
}

export interface LiveDemoMergeState {
  liveSpectra: SpectrumData[];
  currentFits: Record<string, FitOutcome>;
  currentDirty: Record<string, boolean>;
  currentSettingsByKey: Record<string, EisSpectrumSettings>;
}

export function prepareOperandoDemoSession(): OperandoDemoPrepared {
  const demo = buildOperandoDemoBundle();
  const demoSettings: Record<string, EisSpectrumSettings> = {};
  const submittedSignatures: Record<string, string> = {};
  const submittedContentSignatures: Record<string, string> = {};
  for (const sp of demo.spectra) {
    const k = spectrumKey(sp);
    demoSettings[k] = {
      ...defaultSpectrumSettings(),
      modelKey: 'zview_double_rq_qrwo',
    };
    submittedSignatures[k] = serializeSpectrumSettings(demoSettings[k]);
    submittedContentSignatures[k] = spectrumContentSignature(sp);
  }
  return {
    spectra: demo.spectra,
    ccCurves: demo.ccCurves,
    demoSettings,
    submittedSignatures,
    submittedContentSignatures,
  };
}

export async function runOperandoDemoTauriFit(params: {
  prepared: OperandoDemoPrepared;
  getLiveState: () => LiveDemoMergeState;
  isStillValid: () => boolean;
}): Promise<{
  nextFits: Record<string, FitOutcome>;
  nextDirty: Record<string, boolean>;
  acceptedCount: number;
} | null> {
  const { prepared, getLiveState, isStillValid } = params;
  const batch = await fitBatchSpectra(prepared.spectra, 'zview_double_rq_qrwo');
  if (!isStillValid()) return null;
  // Read live refs AFTER await so initial state updates and any mid-flight edits/deletions are honored.
  const live = getLiveState();
  const activeKeys = new Set(live.liveSpectra.map(spectrumKey));
  const currentSpectraByKey = Object.fromEntries(
    live.liveSpectra.map((s) => [spectrumKey(s), s]),
  );
  const incoming = batch.items
    .map((it, idx) => ({
      key: prepared.spectra[idx] ? spectrumKey(prepared.spectra[idx]) : '',
      fit: it.fit,
      error: it.error,
      clearDirtyToFalse: false,
    }))
    .filter((it) => it.key !== '');
  const merged = mergeSafeFitResults({
    activeKeys,
    currentFits: live.currentFits,
    currentDirty: live.currentDirty,
    currentErrors: {},
    currentSettingsByKey: live.currentSettingsByKey,
    submittedSignatures: prepared.submittedSignatures,
    submittedContentSignatures: prepared.submittedContentSignatures,
    currentSpectraByKey,
    preserveExistingFits: true,
    incoming,
  });
  return {
    nextFits: merged.nextFits,
    nextDirty: merged.nextDirty,
    acceptedCount: merged.acceptedCount,
  };
}

export function decodeRestoredUnifiedSettings(workbench: UnifiedWorkbenchStateV2): {
  restoredSettings: Record<string, EisSpectrumSettings>;
  restoredDerived: Record<string, EisDerivedState>;
  restoredConductivity: ConductivityArrheniusPanelState;
} {
  const restoredSettings: Record<string, EisSpectrumSettings> = {};
  if (workbench.eisSettingsByKey) {
    for (const [k, v] of Object.entries(workbench.eisSettingsByKey)) {
      restoredSettings[k] = {
        ...defaultSpectrumSettings(),
        ...v,
        excludedIndices: normalizeIndices(v.excludedIndices),
      };
    }
  }
  for (const [k, ex] of Object.entries(workbench.eisExcludedByKey ?? {})) {
    const clean = normalizeIndices(ex);
    if (!restoredSettings[k]) {
      restoredSettings[k] = { ...defaultSpectrumSettings(), excludedIndices: clean };
    } else if (restoredSettings[k].excludedIndices.length === 0 && clean.length > 0) {
      restoredSettings[k] = { ...restoredSettings[k], excludedIndices: clean };
    }
  }
  const restoredDerived: Record<string, EisDerivedState> = {};
  if (workbench.eisDerivedByKey) {
    for (const [k, raw] of Object.entries(workbench.eisDerivedByKey)) {
      if (raw && typeof raw === 'object') {
        restoredDerived[k] = { ...DEFAULT_EIS_DERIVED_STATE, ...(raw as Partial<EisDerivedState>) };
      }
    }
  }
  const restoredConductivity = workbench.conductivityArrhenius
    ? {
        ...DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
        ...(workbench.conductivityArrhenius as Partial<ConductivityArrheniusPanelState>),
      }
    : DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE;
  return { restoredSettings, restoredDerived, restoredConductivity };
}

export function buildUnifiedProjectStateSnapshot(params: {
  version: string;
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  eisSettingsByKey: Record<string, EisSpectrumSettings>;
  eisDirtyByKey: Record<string, boolean>;
  eisBatchConfig: UnifiedWorkbenchStateV2['eisBatchConfig'];
  eisLinKkByKey: UnifiedWorkbenchStateV2['eisLinKkByKey'];
  ccCurves: CCCurve[];
  ccCurrentMaInput: string;
  ccActiveMassMgInput: string;
  voltageOverrides: Record<string, string>;
  tempOverrides: Record<string, string>;
  eisDerivedStateByKey: Record<string, EisDerivedState>;
  conductivityState: ConductivityArrheniusPanelState;
}): UnifiedWorkbenchStateV2 {
  const legacyExcluded: Record<string, number[]> = {};
  for (const [k, s] of Object.entries(params.eisSettingsByKey)) {
    if (s.excludedIndices.length > 0) legacyExcluded[k] = s.excludedIndices;
  }
  return {
    kind: UNIFIED_PROJECT_SCHEMA,
    version: params.version,
    savedAtIso: new Date().toISOString(),
    eisSpectra: params.eisSpectra,
    eisFitsByKey: params.eisFitsByKey,
    eisExcludedByKey: legacyExcluded,
    eisSettingsByKey: params.eisSettingsByKey,
    eisDirtyByKey: params.eisDirtyByKey,
    eisBatchConfig: params.eisBatchConfig,
    eisLinKkByKey: params.eisLinKkByKey,
    ccCurves: params.ccCurves,
    ccParams: { currentMaInput: params.ccCurrentMaInput, activeMassMgInput: params.ccActiveMassMgInput },
    voltageOverrides: params.voltageOverrides,
    tempOverrides: params.tempOverrides,
    eisDerivedByKey:
      Object.keys(params.eisDerivedStateByKey).length > 0
        ? (params.eisDerivedStateByKey as unknown as Record<string, Record<string, unknown>>)
        : undefined,
    conductivityArrhenius: params.conductivityState as unknown as Record<string, unknown>,
  };
}
