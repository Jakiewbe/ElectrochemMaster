import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus2, FolderOpen, LoaderCircle, Sparkles, Waves } from 'lucide-react';
import type { NotifyOptions } from '../app/workbenchTypes';
import type { TrendXAxisMode } from '../components/eis/BatchEisTrendChart';
import { SlidingIndicator, useSlidingIndicator } from '../components/ui/motionPrimitives';
import {
  computeNativeDrt, fitBatchWithSpecs, fitSpectrum, inspectSpectrum,
  parseEisBytes, pickAndParseEisFiles, pickAndParseEisFolder, runLinKk,
} from '../eis/bridge';
import {
  buildBatchSpecs, canonicalSpectrumPathKey, computeActiveFitPointMask, countActiveFitPoints,
  defaultBatchConfig, defaultSpectrumSettings, deriveLiveBatchItems, expectedSplitCountForModel,
  getSpectrumFitBadgeState, getSpectrumSettings, hasCanonicalSpectrumConflict,
  inferDefaultTrendXAxisMode, mergeSafeFitResults, mergeUniqueSpectra, normalizeIndices,
  normalizeManualSplits, resolveSpectrumPotential, serializeSpectrumSettings,
  sortSpectraList, spectrumContentSignature, spectrumKey, type QueueSortMode,
} from '../eis/spectrumState';
import type {
  EisBatchConfig,
  EisSpectrumSettings,
  FitOutcome,
  InspectDataResult,
  LinKkResult,
  NativeDrtLambdaMode,
  NativeDrtResult,
  SpectrumData,
} from '../eis/types';
import { isUnifiedProjectFileName } from '../eis/unifiedProject';
import {
  parseOriginStylePreset,
  type OriginStylePreset,
} from '../platform/originBridge';
import {
  STORAGE_KEYS,
  readStorageBool,
  readStorageString,
  writeStorageBool,
  writeStorageString,
} from '../platform/storage';
import { isTauriRuntime } from '../platform/tauriRuntime';
import { EisBatchCanvas, EisBatchInspector } from './eis/EisBatchViews';
import {
  EisDerivedCanvas,
  EisDerivedInspector,
  resolveSpectrumDerivedState,
  type EisDerivedState,
} from './eis/EisDerivedViews';
import { EisDrtCanvas, EisDrtInspector } from './eis/EisDrtViews';
import { EisQueueSidebar } from './eis/EisQueueSidebar';
import { EisSingleCanvas } from './eis/EisSingleCanvas';
import { EisSingleInspector } from './eis/EisSingleInspector';
import {
  buildDrtCacheSignature,
  buildDrtOptionTag,
  fmtEisVal,
  shortEisName,
  spectrumDrtIdentity,
  type BottomChartTab,
  type DrtEngineMode,
  type EisSubTab,
  type NativeDrtEntry,
} from './eis/eisShared';
import {
  useEisExportAndDrtActions,
  validateDrtLambdaConfig,
} from './eis/useEisExportAndDrtActions';
import { useMatlabDrtBridge } from './eis/useMatlabDrtBridge';

export interface EisWorkbenchProps {
  spectra: SpectrumData[];
  setSpectra: React.Dispatch<React.SetStateAction<SpectrumData[]>>;
  fitsByKey: Record<string, FitOutcome>;
  setFitsByKey: React.Dispatch<React.SetStateAction<Record<string, FitOutcome>>>;
  settingsByKey?: Record<string, EisSpectrumSettings>;
  setSettingsByKey?: React.Dispatch<React.SetStateAction<Record<string, EisSpectrumSettings>>>;
  dirtyByKey?: Record<string, boolean>;
  setDirtyByKey?: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  batchConfig?: EisBatchConfig;
  setBatchConfig?: React.Dispatch<React.SetStateAction<EisBatchConfig>>;
  linKkByKey?: Record<string, LinKkResult>;
  setLinKkByKey?: React.Dispatch<React.SetStateAction<Record<string, LinKkResult>>>;
  voltageOverrides?: Record<string, string>;
  setVoltageOverrides?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  derivedStateByKey?: Record<string, EisDerivedState>;
  setDerivedStateByKey?: React.Dispatch<React.SetStateAction<Record<string, EisDerivedState>>>;
  projectEpoch?: number;
  externalAutoFitBatch?: { token: number; keys: string[] } | null;
  onExternalAutoFitConsumed?: () => void;
  onLoadDemo?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export { spectrumKey };

export function EisWorkbench({
  spectra,
  setSpectra,
  fitsByKey,
  setFitsByKey,
  settingsByKey: externalSettingsByKey,
  setSettingsByKey: externalSetSettingsByKey,
  dirtyByKey: externalDirtyByKey,
  setDirtyByKey: externalSetDirtyByKey,
  batchConfig: externalBatchConfig,
  setBatchConfig: externalSetBatchConfig,
  linKkByKey: externalLinKkByKey,
  setLinKkByKey: externalSetLinKkByKey,
  voltageOverrides: externalVoltageOverrides,
  setVoltageOverrides: externalSetVoltageOverrides,
  derivedStateByKey: externalDerivedByKey,
  setDerivedStateByKey: externalSetDerivedByKey,
  projectEpoch = 0,
  externalAutoFitBatch,
  onExternalAutoFitConsumed,
  onLoadDemo,
  onNotify,
}: EisWorkbenchProps) {
  const [selectedKeyState, setSelectedKeyState] = useState<string | null>(() =>
    spectra.length > 0 ? spectrumKey(spectra[0]) : null,
  );
  const [subTab, setSubTab] = useState<EisSubTab>('single');
  const [isQueueCollapsed, setIsQueueCollapsed] = useState<boolean>(() =>
    readStorageBool(STORAGE_KEYS.eisQueueCollapsed, false),
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [equalAspect, setEqualAspect] = useState(true);
  const [overlayMode, setOverlayMode] = useState(false);
  const [overlayKeys, setOverlayKeys] = useState<string[]>([]);
  const [selectedPointIdx, setSelectedPointIdx] = useState<number | null>(null);
  const [bottomChartTab, setBottomChartTab] = useState<BottomChartTab>('residual');
  const [showOutliersList, setShowOutliersList] = useState(false);
  const [showSecondaryPanel, setShowSecondaryPanel] = useState(false);

  // Per-spectrum fit, frequency filter, point mask, and split settings (lifted to App when mounted)
  const [internalSettingsByKey, setInternalSettingsByKey] = useState<
    Record<string, EisSpectrumSettings>
  >({});
  const settingsByKey = externalSettingsByKey ?? internalSettingsByKey;
  const setSettingsByKey = externalSetSettingsByKey ?? setInternalSettingsByKey;

  const [internalDirtyByKey, setInternalDirtyByKey] = useState<Record<string, boolean>>({});
  const dirtyByKey = externalDirtyByKey ?? internalDirtyByKey;
  const setDirtyByKey = externalSetDirtyByKey ?? setInternalDirtyByKey;

  const [internalBatchConfig, setInternalBatchConfig] = useState<EisBatchConfig>(() =>
    defaultBatchConfig(),
  );
  const batchConfig = externalBatchConfig ?? internalBatchConfig;
  const setBatchConfig = externalSetBatchConfig ?? setInternalBatchConfig;

  const [internalLinKkByKey, setInternalLinKkByKey] = useState<Record<string, LinKkResult>>({});
  const linKkByKey = externalLinKkByKey ?? internalLinKkByKey;
  const setLinKkByKey = externalSetLinKkByKey ?? setInternalLinKkByKey;

  const [internalVoltageOverrides, setInternalVoltageOverrides] = useState<Record<string, string>>(
    {},
  );
  const voltageOverrides = externalVoltageOverrides ?? internalVoltageOverrides;
  const setVoltageOverrides = externalSetVoltageOverrides ?? setInternalVoltageOverrides;

  const [fMinDraft, setFMinDraft] = useState<string>('');
  const [fMaxDraft, setFMaxDraft] = useState<string>('');
  const [inspectInfo, setInspectInfo] = useState<InspectDataResult | null>(null);
  const [exportFmt, setExportFmt] = useState<'xlsx' | 'csv' | 'txt'>('xlsx');
  const [originStylePreset, setOriginStylePreset] = useState<OriginStylePreset>(() =>
    parseOriginStylePreset(readStorageString(STORAGE_KEYS.originStylePresetEis)),
  );
  const [busyText, setBusyText] = useState<string | null>(null);

  useEffect(() => {
    writeStorageString(STORAGE_KEYS.originStylePresetEis, originStylePreset);
  }, [originStylePreset]);

  useEffect(() => {
    writeStorageBool(STORAGE_KEYS.eisQueueCollapsed, isQueueCollapsed, 'binary');
  }, [isQueueCollapsed]);

  // Batch runtime metadata & trend UI state
  const [batchErrorsByKey, setBatchErrorsByKey] = useState<Record<string, string>>({});
  const [trendParams, setTrendParams] = useState<string[]>(['Rs', 'Rct', 'Rsei']);
  const [trendXAxisMode, setTrendXAxisMode] = useState<TrendXAxisMode>('index');
  const [trendAxisManual, setTrendAxisManual] = useState(false);
  const [dragOverFiles, setDragOverFiles] = useState(false);

  const [internalDerivedByKey, setInternalDerivedByKey] = useState<Record<string, EisDerivedState>>(
    {},
  );
  const derivedStateByKey = externalDerivedByKey ?? internalDerivedByKey;
  const setDerivedStateByKey = externalSetDerivedByKey ?? setInternalDerivedByKey;

  // Native DRT controls
  const [drtMode, setDrtMode] = useState<DrtEngineMode>('native');
  const [drtScope, setDrtScope] = useState<'selected' | 'all'>('selected');
  const [drtLambdaMode, setDrtLambdaMode] = useState<NativeDrtLambdaMode>('gcv');
  const [drtManualLambda, setDrtManualLambda] = useState('1e-3');
  const [drtPpd, setDrtPpd] = useState(15);
  const [drtInductanceMode, setDrtInductanceMode] = useState(1);
  const [batchIncludeDrt, setBatchIncludeDrt] = useState(true);
  const [nativeDrtEntries, setNativeDrtEntries] = useState<NativeDrtEntry[]>([]);
  const [nativeDrtByIdentity, setNativeDrtByIdentity] = useState<Record<string, NativeDrtResult>>(
    {},
  );
  const [nativeDrtTagByIdentity, setNativeDrtTagByIdentity] = useState<Record<string, string>>({});
  const currentDrtOptionTag = useMemo(
    () => buildDrtOptionTag(drtPpd, drtLambdaMode, drtManualLambda, drtInductanceMode),
    [drtPpd, drtLambdaMode, drtManualLambda, drtInductanceMode],
  );
  const nativeDrtResults = useMemo(
    () => nativeDrtEntries.map((entry) => entry.result),
    [nativeDrtEntries],
  );
  const [copiedSummary, setCopiedSummary] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const centerTabBarRef = useRef<HTMLDivElement | null>(null);
  const centerTabIndicator = useSlidingIndicator(
    centerTabBarRef,
    spectra.length > 0 ? subTab : null,
    [spectra.length],
  );

  // Live refs prevent stale async fit/DRT completions from resurrecting deleted spectra or wrong projects
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const spectraRef = useRef(spectra);
  spectraRef.current = spectra;
  const settingsByKeyRef = useRef(settingsByKey);
  settingsByKeyRef.current = settingsByKey;
  const fitsByKeyRef = useRef(fitsByKey);
  fitsByKeyRef.current = fitsByKey;
  const dirtyByKeyRef = useRef(dirtyByKey);
  dirtyByKeyRef.current = dirtyByKey;
  const batchErrorsByKeyRef = useRef(batchErrorsByKey);
  batchErrorsByKeyRef.current = batchErrorsByKey;
  const nativeDrtByIdentityRef = useRef(nativeDrtByIdentity);
  nativeDrtByIdentityRef.current = nativeDrtByIdentity;
  const nativeDrtTagByIdentityRef = useRef<Record<string, string>>({});
  nativeDrtTagByIdentityRef.current = nativeDrtTagByIdentity;
  const drtCacheMetaRef = useRef<string>('');
  const drtRunSeqRef = useRef(0);
  const lastConsumedAutoFitTokenRef = useRef<number>(0);

  const recordDrtBatch = useCallback(
    (targets: SpectrumData[], results: NativeDrtResult[], optionTag: string) => {
      drtRunSeqRef.current += 1;
      const liveIdentities = new Set(spectraRef.current.map(spectrumDrtIdentity));
      const entries: NativeDrtEntry[] = [];
      const patch: Record<string, NativeDrtResult> = {};
      const tagPatch: Record<string, string> = {};
      targets.forEach((sp, i) => {
        const result = results[i];
        if (!result) return;
        const identity = spectrumDrtIdentity(sp);
        if (!liveIdentities.has(identity)) return;
        entries.push({ identity, key: spectrumKey(sp), result, optionTag });
        patch[identity] = result;
        tagPatch[identity] = optionTag;
        nativeDrtTagByIdentityRef.current[identity] = optionTag;
      });
      setNativeDrtEntries(entries);
      if (Object.keys(patch).length > 0) {
        setNativeDrtByIdentity((prev) => ({ ...prev, ...patch }));
        setNativeDrtTagByIdentity((prev) => ({ ...prev, ...tagPatch }));
      }
      return { entries, allTargetsStillLive: entries.length === targets.length };
    },
    [],
  );

  const selectedIdx = useMemo(() => {
    if (spectra.length === 0) return null;
    if (selectedKeyState) {
      const idx = spectra.findIndex((s) => spectrumKey(s) === selectedKeyState);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [spectra, selectedKeyState]);

  const setSelectedIdx = useCallback((next: number | null) => {
    if (next === null || next < 0 || next >= spectraRef.current.length) {
      setSelectedKeyState(null);
      return;
    }
    setSelectedKeyState(spectrumKey(spectraRef.current[next]));
  }, []);

  useEffect(() => {
    if (spectra.length === 0) {
      if (selectedKeyState !== null) setSelectedKeyState(null);
    } else if (!selectedKeyState || !spectra.some((s) => spectrumKey(s) === selectedKeyState)) {
      setSelectedKeyState(spectrumKey(spectra[0]));
    }
  }, [spectra, selectedKeyState]);

  useEffect(() => {
    drtCacheMetaRef.current = '';
    nativeDrtTagByIdentityRef.current = {};
    drtRunSeqRef.current += 1;
    setNativeDrtEntries([]);
    setNativeDrtByIdentity({});
    setNativeDrtTagByIdentity({});
    setBatchErrorsByKey({});
    setInternalDerivedByKey({});
    setCopiedSummary(false);
  }, [projectEpoch]);

  const selected = selectedIdx !== null ? spectra[selectedIdx] ?? null : null;
  const selectedKey = selected ? spectrumKey(selected) : null;

  const matlabBridge = useMatlabDrtBridge({
    spectra,
    selected,
    drtScope,
    projectEpoch,
    projectEpochRef,
    spectraRef,
    setBusyText,
    onNotify,
  });

  const selectedSettings = useMemo(
    () => (selectedKey ? getSpectrumSettings(settingsByKey, selectedKey) : defaultSpectrumSettings()),
    [selectedKey, settingsByKey],
  );
  const currentFit = selectedKey ? fitsByKey[selectedKey] ?? null : null;
  const currentBadge = useMemo(
    () =>
      getSpectrumFitBadgeState(
        currentFit,
        selectedSettings,
        selectedKey ? dirtyByKey[selectedKey] : undefined,
      ),
    [currentFit, selectedSettings, selectedKey, dirtyByKey],
  );
  const currentPotential = useMemo(
    () =>
      selectedKey
        ? resolveSpectrumPotential(selectedKey, voltageOverrides)
        : { voltageV: null, source: 'missing' as const, overrideRaw: '' },
    [selectedKey, voltageOverrides],
  );
  const currentLinKk = selectedKey ? linKkByKey[selectedKey] ?? null : null;
  const currentExcludedSet = useMemo(
    () => new Set(selectedSettings.excludedIndices),
    [selectedSettings.excludedIndices],
  );
  const activeFitMask = useMemo(
    () => (selected ? computeActiveFitPointMask(selected, selectedSettings) : []),
    [selected, selectedSettings],
  );
  const activePointCounts = useMemo(
    () => (selected ? countActiveFitPoints(selected, selectedSettings) : { used: 0, total: 0 }),
    [selected, selectedSettings],
  );
  const freqValidationError = useMemo(() => {
    const fMinTrim = fMinDraft.trim();
    const fMaxTrim = fMaxDraft.trim();
    if (fMinTrim !== '') {
      const parsed = Number(fMinTrim);
      if (!Number.isFinite(parsed) || parsed <= 0) return '下限频率 f_min 须为大于 0 的正数';
    }
    if (fMaxTrim !== '') {
      const parsed = Number(fMaxTrim);
      if (!Number.isFinite(parsed) || parsed <= 0) return '上限频率 f_max 须为大于 0 的正数';
    }
    if (
      selectedSettings.fMinHz !== null &&
      selectedSettings.fMaxHz !== null &&
      selectedSettings.fMinHz >= selectedSettings.fMaxHz
    ) {
      return '下限频率 f_min 必须小于上限频率 f_max';
    }
    if (selected && activePointCounts.used < 5) {
      return '当前过滤条件下有效频点少于 5 个，无法稳定拟合等效电路';
    }
    return null;
  }, [
    fMinDraft,
    fMaxDraft,
    selectedSettings.fMinHz,
    selectedSettings.fMaxHz,
    selected,
    activePointCounts.used,
  ]);

  useEffect(() => {
    setFMinDraft(selectedSettings.fMinHz !== null ? String(selectedSettings.fMinHz) : '');
    setFMaxDraft(selectedSettings.fMaxHz !== null ? String(selectedSettings.fMaxHz) : '');
    setSelectedPointIdx(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);

  const updateSettingsForKey = useCallback(
    (key: string, updater: (prev: EisSpectrumSettings) => EisSpectrumSettings) => {
      setSettingsByKey((prev) => {
        const cur = getSpectrumSettings(prev, key);
        return { ...prev, [key]: updater(cur) };
      });
      setDirtyByKey((prev) => (prev[key] === false ? { ...prev, [key]: true } : prev));
    },
    [setSettingsByKey, setDirtyByKey],
  );

  const toggleExcludePoint = useCallback(
    (ptIdx: number) => {
      if (!selectedKey) return;
      updateSettingsForKey(selectedKey, (cur) => {
        const set = new Set(cur.excludedIndices);
        if (set.has(ptIdx)) set.delete(ptIdx);
        else set.add(ptIdx);
        return { ...cur, excludedIndices: normalizeIndices([...set]) };
      });
    },
    [selectedKey, updateSettingsForKey],
  );

  const currentFilter = useMemo(
    () => ({
      fMinHz: selectedSettings.fMinHz,
      fMaxHz: selectedSettings.fMaxHz,
      excludedIndices: selectedSettings.excludedIndices,
    }),
    [selectedSettings.fMinHz, selectedSettings.fMaxHz, selectedSettings.excludedIndices],
  );

  useEffect(() => {
    if (!selected) {
      setInspectInfo(null);
      return;
    }
    const splitCount = expectedSplitCountForModel(selectedSettings.modelKey);
    const segMode = splitCount === 2 ? 'double' : splitCount === 1 ? 'single' : 'auto';
    inspectSpectrum(selected, segMode, selectedSettings.manualSplits ?? undefined)
      .then(setInspectInfo)
      .catch(() => setInspectInfo(null));
  }, [selected, selectedSettings.modelKey, selectedSettings.manualSplits]);

  const activeSplits =
    selectedSettings.modelKey !== 'auto' && expectedSplitCountForModel(selectedSettings.modelKey) === 0
      ? []
      : (selectedSettings.manualSplits ?? inspectInfo?.segmentation.split_indices ?? []);

  const overlayKeySet = useMemo(() => new Set(overlayKeys), [overlayKeys]);
  const overlaySeries = useMemo(() => {
    const checked = spectra.filter((sp) => overlayKeySet.has(spectrumKey(sp)));
    if (checked.length > 0) return checked;
    return selected ? [selected] : [];
  }, [spectra, overlayKeySet, selected]);

  const toggleOverlayKey = useCallback((key: string) => {
    setOverlayKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }, []);

  const handleToggleOverlayMode = useCallback(() => {
    setOverlayMode((prev) => {
      const next = !prev;
      if (next && overlayKeys.length === 0 && spectra.length > 0) {
        const seed = selectedKey ? [selectedKey] : [];
        for (const sp of spectra) {
          const k = spectrumKey(sp);
          if (!seed.includes(k)) seed.push(k);
          if (seed.length >= 6) break;
        }
        setOverlayKeys(seed);
      }
      return next;
    });
  }, [overlayKeys.length, spectra, selectedKey]);

  const handleUpdateSplit = useCallback(
    (splitPos: number, pointIndex: number) => {
      if (!selectedKey) return;
      updateSettingsForKey(selectedKey, (cur) => {
        const current = [...(cur.manualSplits ?? activeSplits)];
        if (splitPos < 0 || splitPos >= current.length) return cur;
        current[splitPos] = pointIndex;
        const nextModelKey =
          cur.modelKey === 'auto'
            ? current.length >= 2
              ? 'zview_double_rq_qrwo'
              : 'zview_segmented_rq_rwo'
            : cur.modelKey;
        return {
          ...cur,
          modelKey: nextModelKey,
          manualSplits: normalizeManualSplits(current, nextModelKey),
        };
      });
    },
    [selectedKey, activeSplits, updateSettingsForKey],
  );

  const handleResetManualSplits = useCallback(() => {
    if (!selectedKey) return;
    const splitEpoch = projectEpochRef.current;
    const prevSplits = selectedSettings.manualSplits ? [...selectedSettings.manualSplits] : null;
    const targetKey = selectedKey;
    updateSettingsForKey(targetKey, (cur) => ({ ...cur, manualSplits: null }));
    onNotify(
      '已恢复自动阻抗弧分界',
      'info',
      prevSplits
        ? {
            actionLabel: '撤销',
            onAction: () => {
              if (
                projectEpochRef.current !== splitEpoch ||
                !spectraRef.current.some((s) => spectrumKey(s) === targetKey)
              ) {
                return;
              }
              updateSettingsForKey(targetKey, (cur) => ({ ...cur, manualSplits: prevSplits }));
            },
          }
        : undefined,
    );
  }, [selectedKey, selectedSettings.manualSplits, updateSettingsForKey, onNotify]);

  const triggerAutoFitNewSpectra = useCallback(async (newSpectra: SpectrumData[]) => {
    if (newSpectra.length === 0 || !isTauriRuntime()) return;
    await runBatchForTargetsRef.current?.(newSpectra, '导入自动拟合', {
      ...defaultBatchConfig(),
      mode: 'per_spectrum',
    });
  }, []);

  const commitLoadedSpectra = useCallback(
    (loaded: SpectrumData[]) => {
      const seen = new Set(spectraRef.current.map(spectrumKey));
      const res = mergeUniqueSpectra(spectraRef.current, loaded);
      const addedSpectra = res.next.filter((sp) => !seen.has(spectrumKey(sp)));
      setSpectra((prev) => mergeUniqueSpectra(prev, loaded).next);
      if (addedSpectra.length > 0) {
        const addedSet = new Set(addedSpectra.map(spectrumKey));
        const dropAdded = <T,>(prev: Record<string, T>) => {
          const next = { ...prev };
          for (const k of addedSet) delete next[k];
          return next;
        };
        setFitsByKey(dropAdded);
        setDirtyByKey(dropAdded);
        setLinKkByKey(dropAdded);
        setBatchErrorsByKey(dropAdded);
        setDerivedStateByKey(dropAdded);
        setSelectedKeyState(spectrumKey(addedSpectra[0]));
      }
      return { addedSpectra, skippedCount: res.skippedCount };
    },
    [setSpectra, setFitsByKey, setDirtyByKey, setLinKkByKey, setDerivedStateByKey],
  );

  // Handlers: Import (duplicate-safe & epoch-guarded)
  const handleImportFiles = async () => {
    if (isTauriRuntime()) {
      const startedEpoch = projectEpochRef.current;
      try {
        setBusyText('正在读取阻抗文件…');
        const loaded = await pickAndParseEisFiles();
        if (projectEpochRef.current !== startedEpoch) return;
        if (loaded && loaded.length > 0) {
          const { addedSpectra, skippedCount } = commitLoadedSpectra(loaded);
          onNotify(
            skippedCount > 0
              ? `成功导入 ${addedSpectra.length} 个 EIS 谱图（跳过 ${skippedCount} 个重复文件）`
              : `成功导入 ${addedSpectra.length} 个 EIS 谱图文件`,
            'ok',
          );
          if (addedSpectra.length > 0) void triggerAutoFitNewSpectra(addedSpectra);
        }
      } catch (err) {
        if (projectEpochRef.current === startedEpoch) onNotify(`导入失败: ${String(err)}`, 'err');
      } finally {
        setBusyText(null);
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleBrowserFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText('正在解析谱图文件…');
      const loaded: SpectrumData[] = [];
      for (const f of files) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (projectEpochRef.current !== startedEpoch) return;
        const sp = await parseEisBytes(f.name, bytes);
        if (projectEpochRef.current !== startedEpoch) return;
        loaded.push(sp);
      }
      if (projectEpochRef.current !== startedEpoch) return;
      const { addedSpectra, skippedCount } = commitLoadedSpectra(loaded);
      onNotify(
        skippedCount > 0
          ? `成功导入 ${addedSpectra.length} 个 EIS 谱图（跳过 ${skippedCount} 个重复文件）`
          : `成功导入 ${addedSpectra.length} 个 EIS 谱图`,
        'ok',
      );
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) onNotify(`解析失败: ${String(err)}`, 'err');
    } finally {
      setBusyText(null);
    }
  };

  const handleImportFolder = async () => {
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText('正在扫描并排序目录谱图…');
      const loaded = await pickAndParseEisFolder();
      if (projectEpochRef.current !== startedEpoch) return;
      if (loaded && loaded.length > 0) {
        const { addedSpectra, skippedCount } = commitLoadedSpectra(loaded);
        onNotify(
          skippedCount > 0
            ? `已按采集时间与文件名导入 ${addedSpectra.length} 个谱图（跳过 ${skippedCount} 个重复文件）`
            : `已按采集时间与文件名顺序导入 ${addedSpectra.length} 个谱图`,
          'ok',
        );
        if (addedSpectra.length > 0) void triggerAutoFitNewSpectra(addedSpectra);
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`目录导入失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const moveSelected = (delta: -1 | 1) => {
    if (selectedIdx === null) return;
    const target = selectedIdx + delta;
    if (target < 0 || target >= spectra.length) return;
    const curKey = spectrumKey(spectra[selectedIdx]);
    setSpectra((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(selectedIdx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
    setSelectedKeyState(curKey);
  };

  const removeSelected = () => {
    if (selectedIdx === null) return;
    const removedIdx = selectedIdx;
    const removed = spectra[removedIdx];
    if (!removed) return;
    const removedEpoch = projectEpochRef.current;
    const drtSeqAtRemove = drtRunSeqRef.current;
    const k = spectrumKey(removed);
    const removedIdentity = spectrumDrtIdentity(removed);
    const snapFit = fitsByKey[k];
    const snapSettings = settingsByKey[k];
    const snapDirty = dirtyByKey[k];
    const snapLinKk = linKkByKey[k];
    const snapErr = batchErrorsByKey[k];
    const snapDerived = derivedStateByKey[k];
    const snapDrtById = nativeDrtByIdentity[removedIdentity];
    const snapDrtTag = nativeDrtTagByIdentity[removedIdentity];
    const snapDrtEntryIdx = nativeDrtEntries.findIndex((e) => e.identity === removedIdentity);
    const snapDrtEntry = snapDrtEntryIdx >= 0 ? nativeDrtEntries[snapDrtEntryIdx] : undefined;
    const snapDrtCacheMeta = drtCacheMetaRef.current;
    const wasInOverlay = overlayKeys.includes(k);
    const neighbor = spectra[removedIdx + 1] ?? spectra[removedIdx - 1] ?? null;

    const dropKey = <T,>(prev: Record<string, T>) => {
      const next = { ...prev };
      delete next[k];
      return next;
    };
    setSpectra((prev) => prev.filter((s) => spectrumKey(s) !== k));
    setFitsByKey(dropKey);
    setSettingsByKey(dropKey);
    setDirtyByKey(dropKey);
    setLinKkByKey(dropKey);
    setBatchErrorsByKey(dropKey);
    setDerivedStateByKey(dropKey);
    setOverlayKeys((prev) => prev.filter((x) => x !== k));
    setNativeDrtByIdentity((prev) => {
      if (!(removedIdentity in prev)) return prev;
      const next = { ...prev };
      delete next[removedIdentity];
      return next;
    });
    setNativeDrtTagByIdentity((prev) => {
      if (!(removedIdentity in prev)) return prev;
      const next = { ...prev };
      delete next[removedIdentity];
      return next;
    });
    delete nativeDrtTagByIdentityRef.current[removedIdentity];
    setNativeDrtEntries((prev) => prev.filter((e) => e.identity !== removedIdentity));
    drtCacheMetaRef.current = '';
    setSelectedKeyState(neighbor ? spectrumKey(neighbor) : null);

    onNotify(`已从队列移除 ${shortEisName(removed.metadata.file_path)}`, 'info', {
      actionLabel: '撤销',
      onAction: () => {
        if (projectEpochRef.current !== removedEpoch) return;
        if (hasCanonicalSpectrumConflict(spectraRef.current, removed.metadata.file_path)) {
          onNotify('队列中已存在同名路径谱图，已跳过恢复旧结果', 'warn');
          return;
        }
        setSpectra((prev) => {
          if (hasCanonicalSpectrumConflict(prev, removed.metadata.file_path)) return prev;
          const next = [...prev];
          next.splice(Math.min(removedIdx, next.length), 0, removed);
          return next;
        });
        if (snapFit) setFitsByKey((prev) => ({ ...prev, [k]: snapFit }));
        if (snapSettings) setSettingsByKey((prev) => ({ ...prev, [k]: snapSettings }));
        if (snapDirty !== undefined) setDirtyByKey((prev) => ({ ...prev, [k]: snapDirty }));
        if (snapLinKk) setLinKkByKey((prev) => ({ ...prev, [k]: snapLinKk }));
        if (snapErr) setBatchErrorsByKey((prev) => ({ ...prev, [k]: snapErr }));
        if (snapDerived) setDerivedStateByKey((prev) => ({ ...prev, [k]: snapDerived }));
        if (wasInOverlay) setOverlayKeys((prev) => (prev.includes(k) ? prev : [...prev, k]));
        if (snapDrtById) {
          setNativeDrtByIdentity((prev) => ({ ...prev, [removedIdentity]: snapDrtById }));
          if (snapDrtTag) {
            nativeDrtTagByIdentityRef.current[removedIdentity] = snapDrtTag;
            setNativeDrtTagByIdentity((prev) => ({ ...prev, [removedIdentity]: snapDrtTag }));
          }
        }
        if (snapDrtEntry) {
          setNativeDrtEntries((prev) => {
            if (prev.some((e) => e.identity === removedIdentity)) return prev;
            const next = [...prev];
            next.splice(Math.min(snapDrtEntryIdx, next.length), 0, snapDrtEntry);
            return next;
          });
        }
        if (snapDrtCacheMeta && drtRunSeqRef.current === drtSeqAtRemove) {
          drtCacheMetaRef.current = snapDrtCacheMeta;
        }
        setSelectedKeyState(k);
      },
    });
  };

  const clearAll = () => {
    if (spectra.length === 0) return;
    const clearedEpoch = projectEpochRef.current;
    const drtSeqAtClear = drtRunSeqRef.current;
    const snap = {
      spectra: [...spectra],
      fitsByKey: { ...fitsByKey },
      settingsByKey: { ...settingsByKey },
      dirtyByKey: { ...dirtyByKey },
      linKkByKey: { ...linKkByKey },
      batchErrorsByKey: { ...batchErrorsByKey },
      derivedStateByKey: { ...derivedStateByKey },
      overlayKeys: [...overlayKeys],
      nativeDrtEntries: [...nativeDrtEntries],
      nativeDrtByIdentity: { ...nativeDrtByIdentity },
      nativeDrtTagByIdentity: { ...nativeDrtTagByIdentity },
      drtCacheMeta: drtCacheMetaRef.current,
      selectedKeyState,
    };
    setSpectra([]);
    setFitsByKey({});
    setSettingsByKey({});
    setDirtyByKey({});
    setLinKkByKey({});
    setBatchErrorsByKey({});
    setDerivedStateByKey({});
    setOverlayKeys([]);
    setNativeDrtEntries([]);
    setNativeDrtByIdentity({});
    setNativeDrtTagByIdentity({});
    nativeDrtTagByIdentityRef.current = {};
    drtCacheMetaRef.current = '';
    setSelectedKeyState(null);
    onNotify(`已清空全部 ${snap.spectra.length} 张 EIS 谱图队列`, 'info', {
      actionLabel: '撤销清空',
      durationMs: 6500,
      onAction: () => {
        if (projectEpochRef.current !== clearedEpoch) return;
        const existingCanon = new Set(
          spectraRef.current.map((s) => canonicalSpectrumPathKey(s.metadata.file_path)),
        );
        const isCanonFree = (rawPath: string) =>
          !existingCanon.has(canonicalSpectrumPathKey(rawPath));
        const pickSafeMap = <T,>(source: Record<string, T>): Record<string, T> => {
          const safe: Record<string, T> = {};
          for (const [entryKey, val] of Object.entries(source)) {
            if (isCanonFree(entryKey)) safe[entryKey] = val;
          }
          return safe;
        };
        setSpectra((prev) => mergeUniqueSpectra(prev, snap.spectra).next);
        setFitsByKey((prev) => ({ ...pickSafeMap(snap.fitsByKey), ...prev }));
        setSettingsByKey((prev) => ({ ...pickSafeMap(snap.settingsByKey), ...prev }));
        setDirtyByKey((prev) => ({ ...pickSafeMap(snap.dirtyByKey), ...prev }));
        setLinKkByKey((prev) => ({ ...pickSafeMap(snap.linKkByKey), ...prev }));
        setBatchErrorsByKey((prev) => ({ ...pickSafeMap(snap.batchErrorsByKey), ...prev }));
        setDerivedStateByKey((prev) => ({ ...pickSafeMap(snap.derivedStateByKey), ...prev }));
        setOverlayKeys((prev) => [
          ...new Set([...prev, ...snap.overlayKeys.filter((k) => isCanonFree(k))]),
        ]);
        const safeDrtEntries = snap.nativeDrtEntries.filter((e) => isCanonFree(e.key));
        const safeDrtByIdentity: Record<string, NativeDrtResult> = {};
        const safeDrtTagByIdentity: Record<string, string> = {};
        for (const e of snap.nativeDrtEntries) {
          if (isCanonFree(e.key) && snap.nativeDrtByIdentity[e.identity]) {
            safeDrtByIdentity[e.identity] = snap.nativeDrtByIdentity[e.identity];
            if (snap.nativeDrtTagByIdentity[e.identity]) safeDrtTagByIdentity[e.identity] = snap.nativeDrtTagByIdentity[e.identity];
          }
        }
        for (const [identity, val] of Object.entries(snap.nativeDrtByIdentity)) {
          const sepIdx = identity.lastIndexOf('#');
          const entryKey = sepIdx >= 0 ? identity.slice(0, sepIdx) : identity;
          if (isCanonFree(entryKey)) {
            safeDrtByIdentity[identity] = val;
            if (snap.nativeDrtTagByIdentity[identity]) safeDrtTagByIdentity[identity] = snap.nativeDrtTagByIdentity[identity];
          }
        }
        Object.assign(nativeDrtTagByIdentityRef.current, safeDrtTagByIdentity);
        setNativeDrtByIdentity((prev) => ({ ...safeDrtByIdentity, ...prev }));
        setNativeDrtTagByIdentity((prev) => ({ ...safeDrtTagByIdentity, ...prev }));
        setNativeDrtEntries((prev) => (prev.length > 0 ? prev : safeDrtEntries));
        if (snap.drtCacheMeta && drtRunSeqRef.current === drtSeqAtClear && existingCanon.size === 0) {
          drtCacheMetaRef.current = snap.drtCacheMeta;
        }
        setSelectedKeyState((cur) => cur ?? snap.selectedKeyState);
      },
    });
  };

  // Single Fit (epoch & content/settings-signature guarded against in-flight edits or replacements)
  const handleRunSingleFit = useCallback(async () => {
    if (!selected || !selectedKey) return;
    const startedEpoch = projectEpochRef.current;
    const targetKey = selectedKey;
    const submittedSig = serializeSpectrumSettings(selectedSettings);
    const submittedContent = spectrumContentSignature(selected);
    const targetLabel = shortEisName(selected.metadata.file_path);
    try {
      setBusyText(`正在拟合 ${targetLabel}…`);
      const res = await fitSpectrum(
        selected,
        selectedSettings.modelKey,
        selectedSettings.manualSplits,
        selectedSettings.removeInductive,
        currentFilter,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      const activeKeys = new Set(spectraRef.current.map(spectrumKey));
      const currentSpectraByKey = Object.fromEntries(
        spectraRef.current.map((s) => [spectrumKey(s), s]),
      );
      const merged = mergeSafeFitResults({
        activeKeys,
        currentFits: fitsByKeyRef.current,
        currentDirty: dirtyByKeyRef.current,
        currentErrors: batchErrorsByKeyRef.current,
        currentSettingsByKey: settingsByKeyRef.current,
        submittedSignatures: { [targetKey]: submittedSig },
        submittedContentSignatures: { [targetKey]: submittedContent },
        currentSpectraByKey,
        incoming: [{ key: targetKey, fit: res }],
      });
      if (merged.droppedCount > 0) return;
      setFitsByKey(merged.nextFits);
      setDirtyByKey(merged.nextDirty);
      setBatchErrorsByKey(merged.nextErrors);
      setBottomChartTab('residual');
      onNotify(
        `${targetLabel}: ${res.message}`,
        res.status === 'ok' ? 'ok' : res.status === 'warn' ? 'warn' : 'err',
      );
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) onNotify(`拟合失败: ${String(err)}`, 'err');
    } finally {
      setBusyText(null);
    }
  }, [
    selected,
    selectedKey,
    selectedSettings,
    currentFilter,
    setFitsByKey,
    setDirtyByKey,
    onNotify,
  ]);

  const handleRunLinKk = async () => {
    if (!selected || !selectedKey) return;
    try {
      setBusyText('正在执行 Schönleber 线性 Kramers–Kronig 校验…');
      const kk = await runLinKk(selected, currentFilter);
      setLinKkByKey((prev) => ({ ...prev, [selectedKey]: kk }));
      setBottomChartTab('linkk');
      onNotify(kk.message, kk.status === 'pass' ? 'ok' : kk.status === 'warn' ? 'warn' : 'err');
    } catch (err) {
      onNotify(`Lin-KK 校验失败: ${String(err)}`, 'err');
    } finally {
      setBusyText(null);
    }
  };

  const selectedDerivedState = useMemo(
    () => resolveSpectrumDerivedState(derivedStateByKey, selected, currentFit),
    [derivedStateByKey, selected, currentFit],
  );

  const updateSelectedDerivedState = useCallback(
    (updater: (prev: EisDerivedState) => EisDerivedState) => {
      if (!selectedKey || !selected) return;
      const liveSig = spectrumContentSignature(selected);
      setDerivedStateByKey((prev) => {
        const base = resolveSpectrumDerivedState(prev, selected, currentFit);
        return { ...prev, [selectedKey]: { ...updater(base), contentSig: liveSig } };
      });
    },
    [selectedKey, selected, currentFit, setDerivedStateByKey],
  );

  const liveBatchItems = useMemo(
    () =>
      deriveLiveBatchItems(
        spectra,
        fitsByKey,
        settingsByKey,
        dirtyByKey,
        voltageOverrides,
        batchErrorsByKey,
      ),
    [spectra, fitsByKey, settingsByKey, dirtyByKey, voltageOverrides, batchErrorsByKey],
  );

  const missingPotentialItems = useMemo(
    () => liveBatchItems.filter((it) => it.potential.source === 'missing'),
    [liveBatchItems],
  );

  const staleOrUnfittedItems = useMemo(
    () => liveBatchItems.filter((it) => it.needsRefit || !it.fit),
    [liveBatchItems],
  );

  useEffect(() => {
    if (trendAxisManual || liveBatchItems.length === 0) return;
    setTrendXAxisMode(inferDefaultTrendXAxisMode(liveBatchItems));
  }, [liveBatchItems, trendAxisManual]);

  const handleSortQueue = (mode: QueueSortMode) => {
    if (spectra.length < 2) return;
    const activeKeyBefore = selectedKey;
    const sorted = sortSpectraList(spectra, mode, voltageOverrides);
    setSpectra(sorted);
    if (activeKeyBefore) {
      const nextIdx = sorted.findIndex((s) => spectrumKey(s) === activeKeyBefore);
      if (nextIdx >= 0) setSelectedIdx(nextIdx);
    }
    const modeName = mode === 'natural' ? '文件名自然序' : mode === 'time' ? '测试时间' : '测试偏压';
    onNotify(`已按「${modeName}」整理队列顺序`, 'info');
  };

  const handleCopyFitSummary = async () => {
    if (!selected || !currentFit) return;
    const keys = ['Rs', 'Rsei', 'Rct', 'Wo_R'] as const;
    const header = ['Sample', 'Model', ...keys, 'chi2_red'].join('\t');
    const row = [
      shortEisName(selected.metadata.file_path),
      currentFit.model_label,
      ...keys.map((k) =>
        currentFit.parameters[k] !== undefined ? fmtEisVal(currentFit.parameters[k], 5) : '',
      ),
      fmtEisVal(currentFit.statistics.chi2_reduced, 4),
    ].join('\t');
    try {
      await navigator.clipboard.writeText(`${header}\n${row}`);
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 1600);
      onNotify('已复制核心拟合参数（可直接粘贴至 Excel / Origin）', 'ok');
    } catch {
      onNotify('剪贴板写入失败，请使用导出功能', 'warn');
    }
  };

  const handleDropFiles = async (ev: React.DragEvent<HTMLDivElement>) => {
    const rawFiles = Array.from(ev.dataTransfer.files ?? []);
    if (
      rawFiles.some(
        (f) =>
          isUnifiedProjectFileName(f.name) ||
          /\.(pulselab|ecmaster|gittdcr|json|ndax|cex)$/i.test(f.name),
      )
    ) {
      setDragOverFiles(false);
      return;
    }
    ev.preventDefault();
    setDragOverFiles(false);
    const files = rawFiles.filter((f) => /\.(bin|txt|csv)$/i.test(f.name));
    if (files.length === 0) {
      if (rawFiles.length > 0) onNotify('仅支持拖放 .bin / .txt / .csv 格式的阻抗文件', 'warn');
      return;
    }
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText(`正在解析拖入的 ${files.length} 个阻抗文件…`);
      const loaded: SpectrumData[] = [];
      for (const f of files) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (projectEpochRef.current !== startedEpoch) return;
        const sp = await parseEisBytes(f.name, bytes);
        if (projectEpochRef.current !== startedEpoch) return;
        loaded.push(sp);
      }
      if (projectEpochRef.current !== startedEpoch) return;
      const { addedSpectra, skippedCount } = commitLoadedSpectra(loaded);
      onNotify(
        skippedCount > 0
          ? `拖放导入 ${addedSpectra.length} 张谱图（跳过 ${skippedCount} 个重复文件）`
          : `拖放导入 ${addedSpectra.length} 张谱图`,
        'ok',
      );
      if (addedSpectra.length > 0) void triggerAutoFitNewSpectra(addedSpectra);
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`拖放导入失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  // Batch Fit (epoch & active-key/content-signature guarded)
  const runBatchForTargets = async (
    targetSpectra: SpectrumData[],
    modeLabel: string,
    overrideConfig?: EisBatchConfig,
  ) => {
    if (targetSpectra.length === 0) return;
    const cfg = overrideConfig ?? batchConfig;
    const summaryKey = cfg.mode === 'per_spectrum' ? 'per_spectrum' : cfg.uniformModelKey;
    const startedEpoch = projectEpochRef.current;
    const submittedSignatures: Record<string, string> = {};
    const submittedContentSignatures: Record<string, string> = {};
    for (const sp of targetSpectra) {
      const k = spectrumKey(sp);
      submittedSignatures[k] = serializeSpectrumSettings(
        getSpectrumSettings(settingsByKeyRef.current, k),
      );
      submittedContentSignatures[k] = spectrumContentSignature(sp);
    }

    try {
      setBusyText(`正在批量拟合 ${targetSpectra.length} 张谱图（${modeLabel}）…`);
      const specs = buildBatchSpecs(targetSpectra, settingsByKeyRef.current, cfg);
      const summary = await fitBatchWithSpecs(specs, summaryKey);
      if (projectEpochRef.current !== startedEpoch) return;

      const activeKeys = new Set(spectraRef.current.map(spectrumKey));
      const currentSpectraByKey = Object.fromEntries(
        spectraRef.current.map((s) => [spectrumKey(s), s]),
      );
      const incoming = summary.items
        .map((it, idx) => ({
          key: targetSpectra[idx] ? spectrumKey(targetSpectra[idx]) : '',
          fit: it.fit,
          error: it.error,
          clearDirtyToFalse: cfg.mode === 'uniform',
        }))
        .filter((it) => it.key !== '');

      const merged = mergeSafeFitResults({
        activeKeys,
        currentFits: fitsByKeyRef.current,
        currentDirty: dirtyByKeyRef.current,
        currentErrors: batchErrorsByKeyRef.current,
        currentSettingsByKey: settingsByKeyRef.current,
        submittedSignatures,
        submittedContentSignatures,
        currentSpectraByKey,
        incoming,
      });

      setFitsByKey(merged.nextFits);
      setDirtyByKey(merged.nextDirty);
      setBatchErrorsByKey(merged.nextErrors);

      let drtComputedCount = 0;
      let drtWarnNote: string | null = null;
      const liveSpectra = spectraRef.current;
      if (
        batchIncludeDrt &&
        isTauriRuntime() &&
        targetSpectra.length === liveSpectra.length &&
        liveSpectra.every((sp) => activeKeys.has(spectrumKey(sp)))
      ) {
        const lamCheck = validateDrtLambdaConfig(drtLambdaMode, drtManualLambda);
        if (!lamCheck.ok) {
          drtWarnNote = lamCheck.message;
        } else {
          try {
            setBusyText(`正在同步计算 ${liveSpectra.length} 张谱图的内置 Gaussian-RBF DRT…`);
            const optTag = buildDrtOptionTag(
              drtPpd,
              drtLambdaMode,
              drtManualLambda,
              drtInductanceMode,
            );
            const drtRes = await computeNativeDrt(liveSpectra, lamCheck.lambda, drtPpd, true, {
              inductanceMode: drtInductanceMode,
              lambdaMode: drtLambdaMode,
            });
            if (projectEpochRef.current !== startedEpoch) return;
            const recorded = recordDrtBatch(liveSpectra, drtRes, optTag);
            drtCacheMetaRef.current = recorded.allTargetsStillLive
              ? buildDrtCacheSignature(liveSpectra, optTag)
              : '';
            drtComputedCount = recorded.entries.length;
          } catch (drtErr) {
            drtWarnNote = String(drtErr);
          }
        }
        if (projectEpochRef.current !== startedEpoch) return;
      }

      onNotify(
        `批量拟合完成（${modeLabel}）：正常 ${summary.n_ok} · 需复核 ${summary.n_warn} · 失败 ${summary.n_failed}${
          drtComputedCount > 0 ? ` · 已同步计算 DRT ${drtComputedCount} 组` : ''
        }${drtWarnNote ? ` · 附带 DRT 未生成（${drtWarnNote}）` : ''}`,
        summary.n_failed > 0 || Boolean(drtWarnNote) ? 'warn' : 'ok',
      );
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`批量拟合失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const runBatchForTargetsRef = useRef(runBatchForTargets);
  runBatchForTargetsRef.current = runBatchForTargets;

  useEffect(() => {
    if (!externalAutoFitBatch || externalAutoFitBatch.keys.length === 0) return;
    if (lastConsumedAutoFitTokenRef.current === externalAutoFitBatch.token) return;
    const keySet = new Set(externalAutoFitBatch.keys);
    const targets = spectra.filter((sp) => keySet.has(spectrumKey(sp)) && !fitsByKey[spectrumKey(sp)]);
    lastConsumedAutoFitTokenRef.current = externalAutoFitBatch.token;
    onExternalAutoFitConsumed?.();
    if (targets.length > 0 && isTauriRuntime()) {
      void runBatchForTargetsRef.current(targets, '导入自动拟合', {
        ...defaultBatchConfig(),
        mode: 'per_spectrum',
      });
    }
  }, [externalAutoFitBatch, spectra, fitsByKey, onExternalAutoFitConsumed]);

  const handleRunBatchFit = () =>
    runBatchForTargets(
      spectra,
      batchConfig.mode === 'per_spectrum'
        ? '逐谱设置'
        : `统一设定 ${batchConfig.uniformModelKey}`,
    );

  const handleRefitStaleOnly = () => {
    const targets = staleOrUnfittedItems.map((it) => it.spectrum);
    if (targets.length === 0) return;
    return runBatchForTargets(targets, '仅重算待更新', {
      ...defaultBatchConfig(),
      mode: 'per_spectrum',
    });
  };

  const {
    handleExportSingle,
    handleRunNativeDrt,
    handleExportNativeDrt,
    handleExportBatch,
    handleExportOriginOpju,
  } = useEisExportAndDrtActions({
    spectra,
    selected,
    currentFit,
    currentPotential,
    currentNeedsRefit: currentBadge.needsRefit,
    fitsByKey,
    liveBatchItems,
    exportFmt,
    originStylePreset,
    batchIncludeDrt,
    drtScope,
    drtLambdaMode,
    drtManualLambda,
    drtPpd,
    drtInductanceMode,
    nativeDrtEntries,
    nativeDrtResults,
    nativeDrtByIdentityRef,
    nativeDrtTagByIdentityRef,
    drtCacheMetaRef,
    projectEpochRef,
    recordDrtBatch,
    setBusyText,
    onNotify,
  });

  const filteredQueue = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return spectra
      .map((spec, idx) => ({ spec, idx }))
      .filter(({ spec }) => !q || shortEisName(spec.metadata.file_path).toLowerCase().includes(q));
  }, [spectra, searchTerm]);

  return (
    <div
      className={`ecm-eis-studio ${dragOverFiles ? 'is-drop-target' : ''} ${
        isQueueCollapsed ? 'is-queue-collapsed' : ''
      }`}
      onDragOver={(ev) => {
        ev.preventDefault();
        if (!dragOverFiles) setDragOverFiles(true);
      }}
      onDragLeave={(ev) => {
        if (ev.currentTarget === ev.target) setDragOverFiles(false);
      }}
      onDrop={handleDropFiles}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".bin,.txt,.csv"
        style={{ display: 'none' }}
        onChange={handleBrowserFileChange}
      />

      <EisQueueSidebar
        spectra={spectra}
        filteredQueue={filteredQueue}
        liveBatchItems={liveBatchItems}
        fitsByKey={fitsByKey}
        settingsByKey={settingsByKey}
        dirtyByKey={dirtyByKey}
        voltageOverrides={voltageOverrides}
        overlayKeySet={overlayKeySet}
        selectedIdx={selectedIdx}
        isQueueCollapsed={isQueueCollapsed}
        searchTerm={searchTerm}
        busyText={busyText}
        onToggleCollapse={() => setIsQueueCollapsed((v) => !v)}
        onSearchTermChange={setSearchTerm}
        onImportFiles={handleImportFiles}
        onImportFolder={handleImportFolder}
        onSortQueue={handleSortQueue}
        onMoveSelected={moveSelected}
        onRemoveSelected={removeSelected}
        onSelectIdx={(idx) => setSelectedIdx(idx)}
        onToggleOverlayKey={toggleOverlayKey}
        onClearAll={clearAll}
      />

      {/* CENTER COLUMN: Interactive Multi-Plot Canvas */}
      <section className="ecm-canvas-pane">
        {busyText && (
          <div className="ecm-busy-banner">
            <LoaderCircle size={14} className="spinner" aria-hidden="true" />
            <span>{busyText}</span>
          </div>
        )}

        {!selected ? (
          <>
            <div className="ecm-spectrum-bar">
              <div className="ecm-spectrum-bar__title">
                <strong>交流阻抗 EIS / DRT</strong>
                <span className="ecm-meta-chip">0 张谱图</span>
              </div>
            </div>
            <div className="ecm-canvas-empty">
              <Waves size={36} />
              <h3>选择或导入一张交流阻抗谱图</h3>
              <p>
                在同一视图内联动查看 Nyquist（支持 1:1 等比例轴锁定与交互分界）、Bode 模值/相位、残差分布及原始频点数据，无需在「看谱」与「拟合」之间反复切页。
              </p>
              <div className="ecm-row-gap">
                <button
                  type="button"
                  className="ecm-btn ecm-btn--primary"
                  title="支持导入 .bin、.txt 或三列 .csv 阻抗文件"
                  onClick={handleImportFiles}
                >
                  <FilePlus2 size={15} />
                  选择 EIS 阻抗文件
                </button>
                {isTauriRuntime() && (
                  <button type="button" className="ecm-btn" onClick={handleImportFolder}>
                    <FolderOpen size={15} />
                    导入整个实验文件夹
                  </button>
                )}
                {onLoadDemo && (
                  <button type="button" className="ecm-btn" onClick={onLoadDemo}>
                    <Sparkles size={15} />
                    加载原位双弧演示序列
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="ecm-spectrum-bar">
              <div className="ecm-spectrum-bar__title">
                {subTab === 'single' && (
                  <>
                    <strong>{shortEisName(selected.metadata.file_path)}</strong>
                    <span className="ecm-meta-chip">{selected.metadata.source_format.toUpperCase()}</span>
                    <span className="ecm-meta-chip">{selected.metadata.instrument_model || 'CHI'}</span>
                    <span className="ecm-meta-chip">{selected.freq_hz.length} 频点</span>
                  </>
                )}
                {subTab === 'derived' && (
                  <>
                    <strong>物理派生量分析</strong>
                    <span className="ecm-meta-chip">{shortEisName(selected.metadata.file_path)}</span>
                    <span className="ecm-meta-chip">Warburg / C_eff / σ / C*(ω)</span>
                  </>
                )}
                {subTab === 'batch' && (
                  <>
                    <strong>批量拟合与趋势分析</strong>
                    <span className="ecm-meta-chip">{spectra.length} 张谱图</span>
                    <span className="ecm-meta-chip" title={selected.metadata.file_path}>
                      当前: #{(selectedIdx ?? 0) + 1} {shortEisName(selected.metadata.file_path)}
                    </span>
                  </>
                )}
                {subTab === 'drt' && (
                  <>
                    <strong>弛豫时间分布 (DRT)</strong>
                    <span className="ecm-meta-chip">
                      {drtMode === 'native' ? '内置 Gaussian-RBF' : 'MATLAB DRTtools'}
                    </span>
                    <span className="ecm-meta-chip">{spectra.length} 张谱图</span>
                  </>
                )}
              </div>
              <div className="ecm-row-gap">
                {subTab === 'single' && inspectInfo && (
                  <span
                    className={`ecm-mini-pill is-${
                      inspectInfo.quality.status === 'pass'
                        ? 'ok'
                        : inspectInfo.quality.status === 'warn'
                          ? 'warn'
                          : 'err'
                    }`}
                  >
                    质量:{' '}
                    {inspectInfo.quality.status === 'pass'
                      ? '良好'
                      : inspectInfo.quality.status === 'warn'
                        ? '提示'
                        : '异常'}
                  </span>
                )}
                <div
                  ref={centerTabBarRef}
                  className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
                  role="tablist"
                  aria-label="中间画布视图同步切换"
                >
                  <SlidingIndicator metrics={centerTabIndicator} />
                  <button
                    type="button"
                    role="tab"
                    data-tab-key="single"
                    aria-selected={subTab === 'single'}
                    className={subTab === 'single' ? 'is-active' : ''}
                    onClick={() => setSubTab('single')}
                  >
                    单谱精修
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-tab-key="derived"
                    aria-selected={subTab === 'derived'}
                    className={subTab === 'derived' ? 'is-active' : ''}
                    onClick={() => setSubTab('derived')}
                  >
                    物理派生量
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-tab-key="batch"
                    aria-selected={subTab === 'batch'}
                    className={subTab === 'batch' ? 'is-active' : ''}
                    onClick={() => setSubTab('batch')}
                  >
                    批量与趋势
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-tab-key="drt"
                    aria-selected={subTab === 'drt'}
                    className={subTab === 'drt' ? 'is-active' : ''}
                    onClick={() => setSubTab('drt')}
                  >
                    DRT 弛豫
                  </button>
                </div>
              </div>
            </div>

            {subTab === 'batch' && (
              <EisBatchCanvas
                spectra={spectra}
                liveBatchItems={liveBatchItems}
                nativeDrtByIdentity={nativeDrtByIdentity}
                nativeDrtTagByIdentity={nativeDrtTagByIdentity}
                currentDrtOptionTag={currentDrtOptionTag}
                voltageOverrides={voltageOverrides}
                trendXAxisMode={trendXAxisMode}
                trendParams={trendParams}
                selectedIdx={selectedIdx}
                onChangeTrendXAxisMode={(mode) => {
                  setTrendAxisManual(true);
                  setTrendXAxisMode(mode);
                }}
                onToggleTrendParam={(param, checked) =>
                  setTrendParams((prev) =>
                    checked ? [...prev, param] : prev.filter((x) => x !== param),
                  )
                }
                onSelectIndex={(i) => setSelectedIdx(i)}
                onChangeVoltageOverride={(key, val) =>
                  setVoltageOverrides((prev) => ({ ...prev, [key]: val }))
                }
                onInspectSingle={(idx) => {
                  setSelectedIdx(idx);
                  setSubTab('single');
                }}
              />
            )}

            {subTab === 'drt' && (
              <EisDrtCanvas
                drtMode={drtMode}
                nativeDrtEntries={nativeDrtEntries}
                nativeDrtResults={nativeDrtResults}
                currentDrtOptionTag={currentDrtOptionTag}
                matlabResult={matlabBridge.matlabResult}
                matlabLambda={matlabBridge.matlabLambda}
                selected={selected}
                currentFit={currentFit}
                activeSplits={activeSplits}
                equalAspect={equalAspect}
                fitsByKey={fitsByKey}
                currentExcludedSet={currentExcludedSet}
                onToggleEqualAspect={() => setEqualAspect((v) => !v)}
              />
            )}

            {subTab === 'derived' && (
              <EisDerivedCanvas
                spectrum={selected}
                fit={currentFit}
                isFitDirty={currentBadge.needsRefit}
                excludedIndices={currentExcludedSet}
                state={selectedDerivedState}
                onChangeState={updateSelectedDerivedState}
                selectedPointIdx={selectedPointIdx}
                onSelectPoint={setSelectedPointIdx}
              />
            )}

            {subTab === 'single' && (
              <EisSingleCanvas
                selected={selected}
                selectedKey={selectedKey}
                selectedSettings={selectedSettings}
                currentFit={currentFit}
                currentLinKk={currentLinKk}
                activeSplits={activeSplits}
                activeFitMask={activeFitMask}
                currentExcludedSet={currentExcludedSet}
                equalAspect={equalAspect}
                overlayMode={overlayMode}
                overlaySeries={overlaySeries}
                totalSpectraCount={spectra.length}
                fitsByKey={fitsByKey}
                selectedPointIdx={selectedPointIdx}
                bottomChartTab={bottomChartTab}
                busyText={busyText}
                onUpdateSplit={handleUpdateSplit}
                onResetManualSplits={handleResetManualSplits}
                onToggleEqualAspect={() => setEqualAspect((v) => !v)}
                onToggleOverlayMode={handleToggleOverlayMode}
                onToggleOverlayKey={toggleOverlayKey}
                onSelectAllOverlay={() => setOverlayKeys(spectra.map(spectrumKey))}
                onClearOverlay={() => {
                  setOverlayKeys(selectedKey ? [selectedKey] : []);
                  setOverlayMode(false);
                }}
                onToggleExcludePoint={toggleExcludePoint}
                onSelectPoint={setSelectedPointIdx}
                onSelectBottomChartTab={setBottomChartTab}
                onRunLinKk={handleRunLinKk}
              />
            )}
          </>
        )}
      </section>

      {/* RIGHT COLUMN: Analysis & Export Control Panel */}
      <aside className="ecm-pane ecm-inspector-pane">
        <div className="ecm-pane__header">
          <div>
            <h2>
              {subTab === 'single'
                ? '单谱模型与诊断'
                : subTab === 'derived'
                  ? '物理派生量参数'
                  : subTab === 'batch'
                    ? '批量条件与队列统计'
                    : 'DRT 反演参数'}
            </h2>
            <p>
              {spectra.length === 0
                ? '导入谱图后自动激活对应参数面板'
                : subTab === 'single'
                  ? '等效电路、频段过滤与拟合诊断'
                  : subTab === 'derived'
                    ? 'Warburg 窗口、几何标定与复电容配置'
                    : subTab === 'batch'
                      ? '批量拟合策略、缺失标记与预览'
                      : drtMode === 'native'
                        ? 'L-DRT 电感联合与 GCV/L-curve 选参'
                        : 'MATLAB DRTtools 桥接参数'}
            </p>
          </div>
        </div>

        <div className="ecm-inspector-body">
          {spectra.length === 0 ? (
            <div className="ecm-section-box">
              <div className="ecm-section-head">
                <strong>三步完成 EIS / DRT 分析</strong>
                <span className="ecm-mini-pill is-warn">待导入</span>
              </div>
              <ol
                className="ecm-workflow-steps"
                style={{
                  margin: '8px 0 0',
                  paddingLeft: 20,
                  fontSize: 12,
                  lineHeight: 1.7,
                  color: 'var(--ecm-muted)',
                }}
              >
                <li>在左侧队列或中央区域导入 .bin、.txt 或 .csv 阻抗文件（支持直接拖放）。</li>
                <li>单谱界面可交互微调单/双弧分界、过滤高频感抗点并运行等效电路拟合。</li>
                <li>多张谱图可在「批量与趋势」同步参数演化，并在「DRT 弛豫」反演计算时间常数分布。</li>
              </ol>
            </div>
          ) : (
            <>
              {subTab === 'single' && (
                <EisSingleInspector
                  selected={selected}
                  selectedKey={selectedKey}
                  selectedSettings={selectedSettings}
                  currentFit={currentFit}
                  currentBadge={currentBadge}
                  currentLinKk={currentLinKk}
                  currentExcludedSet={currentExcludedSet}
                  inspectInfo={inspectInfo}
                  activePointCounts={activePointCounts}
                  fMinDraft={fMinDraft}
                  fMaxDraft={fMaxDraft}
                  freqValidationError={freqValidationError}
                  selectedPointIdx={selectedPointIdx}
                  exportFmt={exportFmt}
                  busyText={busyText}
                  copiedSummary={copiedSummary}
                  showOutliersList={showOutliersList}
                  showSecondaryPanel={showSecondaryPanel}
                  onToggleOutliersList={() => setShowOutliersList((v) => !v)}
                  onToggleSecondaryPanel={() => setShowSecondaryPanel((v) => !v)}
                  onFMinDraftChange={setFMinDraft}
                  onFMaxDraftChange={setFMaxDraft}
                  onUpdateSettings={updateSettingsForKey}
                  onRunSingleFit={handleRunSingleFit}
                  onSelectPoint={setSelectedPointIdx}
                  onToggleExcludePoint={toggleExcludePoint}
                  onCopyFitSummary={handleCopyFitSummary}
                  onExportFmtChange={setExportFmt}
                  onExportSingle={handleExportSingle}
                  onRunLinKk={handleRunLinKk}
                />
              )}

              {subTab === 'derived' && (
                <EisDerivedInspector
                  spectrum={selected}
                  fit={currentFit}
                  isFitDirty={currentBadge.needsRefit}
                  excludedIndices={currentExcludedSet}
                  state={selectedDerivedState}
                  onChangeState={updateSelectedDerivedState}
                  projectEpoch={projectEpoch}
                  busyText={busyText}
                  onNotify={(msg, tone) => onNotify(msg, tone)}
                />
              )}

              {subTab === 'batch' && (
                <EisBatchInspector
                  spectra={spectra}
                  selected={selected}
                  selectedIdx={selectedIdx}
                  currentFit={currentFit}
                  activeSplits={activeSplits}
                  equalAspect={equalAspect}
                  fitsByKey={fitsByKey}
                  currentExcludedSet={currentExcludedSet}
                  batchConfig={batchConfig}
                  batchIncludeDrt={batchIncludeDrt}
                  liveBatchItems={liveBatchItems}
                  missingPotentialItems={missingPotentialItems}
                  staleOrUnfittedItems={staleOrUnfittedItems}
                  trendXAxisMode={trendXAxisMode}
                  originStylePreset={originStylePreset}
                  busyText={busyText}
                  onChangeBatchConfig={setBatchConfig}
                  onChangeBatchIncludeDrt={setBatchIncludeDrt}
                  onChangeOriginStylePreset={setOriginStylePreset}
                  onRunBatchFit={handleRunBatchFit}
                  onRefitStaleOnly={handleRefitStaleOnly}
                  onExportBatch={handleExportBatch}
                  onExportOriginOpju={handleExportOriginOpju}
                  onToggleEqualAspect={() => setEqualAspect((v) => !v)}
                  onSwitchToSingle={() => setSubTab('single')}
                />
              )}

              {subTab === 'drt' && (
                <EisDrtInspector
                  spectraCount={spectra.length}
                  drtMode={drtMode}
                  drtScope={drtScope}
                  drtLambdaMode={drtLambdaMode}
                  drtManualLambda={drtManualLambda}
                  drtPpd={drtPpd}
                  drtInductanceMode={drtInductanceMode}
                  nativeDrtResultsCount={nativeDrtResults.length}
                  nativeDrtGridPointCount={nativeDrtResults[0]?.tau_s.length ?? null}
                  busyText={busyText}
                  matlab={matlabBridge}
                  onChangeDrtMode={setDrtMode}
                  onChangeDrtScope={setDrtScope}
                  onChangeDrtLambdaMode={setDrtLambdaMode}
                  onChangeDrtManualLambda={setDrtManualLambda}
                  onChangeDrtPpd={setDrtPpd}
                  onChangeDrtInductanceMode={setDrtInductanceMode}
                  onRunNativeDrt={handleRunNativeDrt}
                  onExportNativeDrt={handleExportNativeDrt}
                />
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

export default EisWorkbench;
