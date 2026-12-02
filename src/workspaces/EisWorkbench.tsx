import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  Layers,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Waves,
} from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import type { NotifyOptions } from '../app/workbenchTypes';
import {
  CollapsibleChevron,
  CollapsibleSection,
  ConfirmActionButton,
  SlidingIndicator,
  useSlidingIndicator,
} from '../components/ui/motionPrimitives';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  computeNativeDrt,
  exportDrtDirectoryWorkbook,
  exportEisData,
  exportEisOriginOpju,
  exportNativeDrt,
  fitBatchWithSpecs,
  fitSpectrum,
  getMatlabResourcePaths,
  inspectSpectrum,
  isTauriRuntime,
  parseEisBytes,
  pickAndParseEisFiles,
  pickAndParseEisFolder,
  pickDirectoryPath,
  pickExecutablePath,
  runLinKk,
  runMatlabDrtBridge,
  type OriginStylePreset,
} from '../eis/bridge';
import {
  buildBatchSpecs,
  computeActiveFitPointMask,
  computeSplitSliderMaxIndex,
  countActiveFitPoints,
  defaultBatchConfig,
  defaultSpectrumSettings,
  canonicalSpectrumPathKey,
  deriveLiveBatchItems,
  describeAppliedConditions,
  expectedSplitCountForModel,
  formatSpectrumConditionTag,
  getSpectrumFitBadgeState,
  getSpectrumSettings,
  hasCanonicalSpectrumConflict,
  inferDefaultTrendXAxisMode,
  mergeSafeFitResults,
  mergeUniqueSpectra,
  normalizeIndices,
  normalizeManualSplits,
  normalizePositiveHz,
  resolveSpectrumPotential,
  serializeSpectrumSettings,
  sortSpectraList,
  spectrumContentSignature,
  spectrumKey,
  type QueueSortMode,
} from '../eis/spectrumState';
import { isUnifiedProjectFileName } from '../eis/unifiedProject';
import type {
  EisBatchConfig,
  EisSpectrumSettings,
  FitOutcome,
  InspectDataResult,
  LinKkResult,
  MatlabDrtResult,
  NativeDrtResult,
  SpectrumData,
} from '../eis/types';
import {
  BatchEisTrendChart,
  BodeChart,
  NativeDrtChart,
  NyquistChart,
  ResidualChart,
  type TrendXAxisMode,
} from '../components/eis/EisPlots';
import { CircuitDiagram } from '../components/eis/CircuitDiagram';

type EisSubTab = 'single' | 'batch' | 'drt';
type DrtEngineMode = 'native' | 'matlab';

function fmtVal(v: number | undefined | null, digits = 4): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-3 || a >= 1e5)) return v.toExponential(digits - 1);
  return Number(v.toPrecision(digits)).toString();
}

function shortName(filePath: string): string {
  return filePath.replace(/^.*[\\/]/, '');
}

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
  const [isQueueCollapsed, setIsQueueCollapsed] = useState<boolean>(() => {
    try {
      const saved = window.localStorage?.getItem('ecm.eisQueueCollapsed.v1');
      return saved === '1' || saved === 'true';
    } catch {
      return false;
    }
  });
  const [searchTerm, setSearchTerm] = useState('');
  const [equalAspect, setEqualAspect] = useState(true);
  const [overlayMode, setOverlayMode] = useState(false);
  const [overlayKeys, setOverlayKeys] = useState<string[]>([]);
  const [selectedPointIdx, setSelectedPointIdx] = useState<number | null>(null);
  const [bottomChartTab, setBottomChartTab] = useState<'residual' | 'bode' | 'linkk' | 'table'>('residual');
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
  const [originStylePreset, setOriginStylePreset] = useState<OriginStylePreset>(() => {
    try {
      const saved = window.localStorage?.getItem('ecm.originStylePreset.eis.v1');
      if (saved === 'classic_heavy' || saved === 'acs_modern' || saved === 'nature_clean') {
        return saved;
      }
    } catch {
      // Ignore storage error
    }
    return 'classic_heavy';
  });
  const [busyText, setBusyText] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage?.setItem('ecm.originStylePreset.eis.v1', originStylePreset);
    } catch {
      // Ignore storage error
    }
  }, [originStylePreset]);

  useEffect(() => {
    try {
      window.localStorage?.setItem('ecm.eisQueueCollapsed.v1', isQueueCollapsed ? '1' : '0');
    } catch {
      // Ignore storage error
    }
  }, [isQueueCollapsed]);

  // Batch runtime metadata & trend UI state
  const [batchErrorsByKey, setBatchErrorsByKey] = useState<Record<string, string>>({});
  const [trendParams, setTrendParams] = useState<string[]>(['Rs', 'Rct', 'Rsei']);
  const [trendXAxisMode, setTrendXAxisMode] = useState<TrendXAxisMode>('index');
  const [trendAxisManual, setTrendAxisManual] = useState(false);
  const [dragOverFiles, setDragOverFiles] = useState(false);

  // DRT controls
  const [drtMode, setDrtMode] = useState<DrtEngineMode>('native');
  const [drtScope, setDrtScope] = useState<'selected' | 'all'>('selected');
  const [drtAutoLambda, setDrtAutoLambda] = useState(true);
  const [drtManualLambda, setDrtManualLambda] = useState('1e-3');
  const [drtPpd, setDrtPpd] = useState(15);
  const [batchIncludeDrt, setBatchIncludeDrt] = useState(true);
  const [nativeDrtEntries, setNativeDrtEntries] = useState<
    Array<{ identity: string; key: string; result: NativeDrtResult }>
  >([]);
  const [nativeDrtByIdentity, setNativeDrtByIdentity] = useState<Record<string, NativeDrtResult>>(
    {},
  );
  const nativeDrtResults = useMemo(
    () => nativeDrtEntries.map((entry) => entry.result),
    [nativeDrtEntries],
  );

  // MATLAB DRT bridge state
  const [matlabExe, setMatlabExe] = useState('');
  const [drttoolsDir, setDrttoolsDir] = useState('');
  const [bridgeDir, setBridgeDir] = useState('');
  const [matlabOutDir, setMatlabOutDir] = useState('');
  const [matlabMethod, setMatlabMethod] = useState('simple');
  const [matlabDrtType, setMatlabDrtType] = useState(2);
  const [matlabLambda, setMatlabLambda] = useState('1e-3');
  const [matlabCoeff, setMatlabCoeff] = useState('0.5');
  const [matlabInductance, setMatlabInductance] = useState(1);
  const [matlabBreaks, setMatlabBreaks] = useState('-3.0, 0.0');
  const [matlabResult, setMatlabResult] = useState<MatlabDrtResult | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const centerTabBarRef = useRef<HTMLDivElement | null>(null);
  const bottomTabBarRef = useRef<HTMLDivElement | null>(null);
  const drtModeTabBarRef = useRef<HTMLDivElement | null>(null);

  const centerTabIndicator = useSlidingIndicator(centerTabBarRef, spectra.length > 0 ? subTab : null, [
    spectra.length,
  ]);
  const bottomTabIndicator = useSlidingIndicator(
    bottomTabBarRef,
    spectra.length > 0 && subTab === 'single' ? bottomChartTab : null,
    [subTab, spectra.length],
  );
  const drtModeIndicator = useSlidingIndicator(
    drtModeTabBarRef,
    spectra.length > 0 && subTab === 'drt' ? drtMode : null,
    [subTab, spectra.length],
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
  const nativeDrtEntriesRef = useRef(nativeDrtEntries);
  nativeDrtEntriesRef.current = nativeDrtEntries;
  const nativeDrtByIdentityRef = useRef(nativeDrtByIdentity);
  nativeDrtByIdentityRef.current = nativeDrtByIdentity;
  const drtCacheMetaRef = useRef<string>('');
  const drtRunSeqRef = useRef(0);
  const lastConsumedAutoFitTokenRef = useRef<number>(0);

  const spectrumDrtIdentity = useCallback(
    (sp: SpectrumData) => `${spectrumKey(sp)}#${spectrumContentSignature(sp)}`,
    [],
  );

  const recordDrtBatch = useCallback(
    (targets: SpectrumData[], results: NativeDrtResult[]) => {
      drtRunSeqRef.current += 1;
      const liveIdentities = new Set(spectraRef.current.map(spectrumDrtIdentity));
      const entries: Array<{ identity: string; key: string; result: NativeDrtResult }> = [];
      const patch: Record<string, NativeDrtResult> = {};
      targets.forEach((sp, i) => {
        const result = results[i];
        if (!result) return;
        const identity = spectrumDrtIdentity(sp);
        if (!liveIdentities.has(identity)) return;
        entries.push({ identity, key: spectrumKey(sp), result });
        patch[identity] = result;
      });
      setNativeDrtEntries(entries);
      if (Object.keys(patch).length > 0) {
        setNativeDrtByIdentity((prev) => ({ ...prev, ...patch }));
      }
      return { entries, allTargetsStillLive: entries.length === targets.length };
    },
    [spectrumDrtIdentity],
  );

  const selectedIdx = useMemo(() => {
    if (spectra.length === 0) return null;
    if (selectedKeyState) {
      const idx = spectra.findIndex((s) => spectrumKey(s) === selectedKeyState);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [spectra, selectedKeyState]);

  const setSelectedIdx = useCallback(
    (next: number | null) => {
      if (next === null || next < 0 || next >= spectraRef.current.length) {
        setSelectedKeyState(null);
        return;
      }
      setSelectedKeyState(spectrumKey(spectraRef.current[next]));
    },
    [],
  );

  // Keep selectedKeyState synchronized with list mutations or project switches
  useEffect(() => {
    if (spectra.length === 0) {
      if (selectedKeyState !== null) setSelectedKeyState(null);
    } else if (!selectedKeyState || !spectra.some((s) => spectrumKey(s) === selectedKeyState)) {
      setSelectedKeyState(spectrumKey(spectra[0]));
    }
  }, [spectra, selectedKeyState]);

  useEffect(() => {
    drtCacheMetaRef.current = '';
    drtRunSeqRef.current += 1;
    setNativeDrtEntries([]);
    setNativeDrtByIdentity({});
    setMatlabResult(null);
    setBatchErrorsByKey({});
    setCopiedSummary(false);
  }, [projectEpoch]);

  // Load default MATLAB executable, DRTtools, bridge & output paths + live progress listener
  useEffect(() => {
    getMatlabResourcePaths()
      .then((res) => {
        if (res.matlab_exe) setMatlabExe((prev) => prev || res.matlab_exe!);
        if (res.matlab_bridge_dir) setBridgeDir((prev) => prev || res.matlab_bridge_dir!);
        if (res.drttools_dir) setDrttoolsDir((prev) => prev || res.drttools_dir!);
        if (res.default_output_dir) setMatlabOutDir((prev) => prev || res.default_output_dir!);
      })
      .catch(() => undefined);

    if (!isTauriRuntime()) return undefined;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void listen<{ message: string }>('matlab-drt-progress', (ev) => {
      if (!disposed && ev.payload?.message) {
        setBusyText(ev.payload.message);
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenFn = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, []);

  const selected = selectedIdx !== null ? spectra[selectedIdx] ?? null : null;
  const selectedKey = selected ? spectrumKey(selected) : null;
  const selectedSettings = useMemo(
    () =>
      selectedKey ? getSpectrumSettings(settingsByKey, selectedKey) : defaultSpectrumSettings(),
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
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return '下限频率 f_min 须为大于 0 的正数';
      }
    }
    if (fMaxTrim !== '') {
      const parsed = Number(fMaxTrim);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return '上限频率 f_max 须为大于 0 的正数';
      }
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
  }, [fMinDraft, fMaxDraft, selectedSettings.fMinHz, selectedSettings.fMaxHz, selected, activePointCounts.used]);

  // Sync draft text inputs & point selection when switching to a different spectrum
  useEffect(() => {
    setFMinDraft(selectedSettings.fMinHz !== null ? String(selectedSettings.fMinHz) : '');
    setFMaxDraft(selectedSettings.fMaxHz !== null ? String(selectedSettings.fMaxHz) : '');
    setSelectedPointIdx(null);
    // Only re-sync drafts when selectedKey changes (so typing decimals/exponents stays uninterrupted)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);

  const updateSettingsForKey = useCallback(
    (
      key: string,
      updater: (prev: EisSpectrumSettings) => EisSpectrumSettings,
    ) => {
      setSettingsByKey((prev) => {
        const cur = getSpectrumSettings(prev, key);
        const nextVal = updater(cur);
        return { ...prev, [key]: nextVal };
      });
      setDirtyByKey((prev) => {
        if (prev[key] === false) {
          return { ...prev, [key]: true };
        }
        return prev;
      });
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
    selectedSettings.manualSplits ?? inspectInfo?.segmentation.split_indices ?? [];

  const overlayKeySet = useMemo(() => new Set(overlayKeys), [overlayKeys]);
  const overlaySeries = useMemo(() => {
    const checked = spectra.filter((sp) => overlayKeySet.has(spectrumKey(sp)));
    if (checked.length > 0) return checked;
    return selected ? [selected] : [];
  }, [spectra, overlayKeySet, selected]);

  const toggleOverlayKey = useCallback((key: string) => {
    setOverlayKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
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

  const triggerAutoFitNewSpectra = useCallback(
    async (newSpectra: SpectrumData[]) => {
      if (newSpectra.length === 0 || !isTauriRuntime()) return;
      await runBatchForTargetsRef.current?.(newSpectra, '导入自动拟合', {
        ...defaultBatchConfig(),
        mode: 'per_spectrum',
      });
    },
    [],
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
          const seen = new Set(spectraRef.current.map(spectrumKey));
          const res = mergeUniqueSpectra(spectraRef.current, loaded);
          const addedSpectra = res.next.filter((sp) => !seen.has(spectrumKey(sp)));
          const skippedCount = res.skippedCount;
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
            setSelectedKeyState(spectrumKey(addedSpectra[0]));
          }
          onNotify(
            skippedCount > 0
              ? `成功导入 ${addedSpectra.length} 个 EIS 谱图（跳过 ${skippedCount} 个重复文件）`
              : `成功导入 ${addedSpectra.length} 个 EIS 谱图文件`,
            'ok',
          );
          if (addedSpectra.length > 0) {
            void triggerAutoFitNewSpectra(addedSpectra);
          }
        }
      } catch (err) {
        if (projectEpochRef.current === startedEpoch) {
          onNotify(`导入失败: ${String(err)}`, 'err');
        }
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
      const seen = new Set(spectraRef.current.map(spectrumKey));
      const res = mergeUniqueSpectra(spectraRef.current, loaded);
      const addedSpectra = res.next.filter((sp) => !seen.has(spectrumKey(sp)));
      const skippedCount = res.skippedCount;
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
        setSelectedKeyState(spectrumKey(addedSpectra[0]));
      }
      onNotify(
        skippedCount > 0
          ? `成功导入 ${addedSpectra.length} 个 EIS 谱图（跳过 ${skippedCount} 个重复文件）`
          : `成功导入 ${addedSpectra.length} 个 EIS 谱图`,
        'ok',
      );
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`解析失败: ${String(err)}`, 'err');
      }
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
        const seen = new Set(spectraRef.current.map(spectrumKey));
        const res = mergeUniqueSpectra(spectraRef.current, loaded);
        const addedSpectra = res.next.filter((sp) => !seen.has(spectrumKey(sp)));
        const skippedCount = res.skippedCount;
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
          setSelectedKeyState(spectrumKey(addedSpectra[0]));
        }
        onNotify(
          skippedCount > 0
            ? `已按采集时间与文件名导入 ${addedSpectra.length} 个谱图（跳过 ${skippedCount} 个重复文件）`
            : `已按采集时间与文件名顺序导入 ${addedSpectra.length} 个谱图`,
          'ok',
        );
        if (addedSpectra.length > 0) {
          void triggerAutoFitNewSpectra(addedSpectra);
        }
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
    const snapDrtById = nativeDrtByIdentity[removedIdentity];
    const snapDrtEntryIdx = nativeDrtEntries.findIndex((e) => e.identity === removedIdentity);
    const snapDrtEntry = snapDrtEntryIdx >= 0 ? nativeDrtEntries[snapDrtEntryIdx] : undefined;
    const snapDrtCacheMeta = drtCacheMetaRef.current;
    const wasInOverlay = overlayKeys.includes(k);
    const neighbor = spectra[removedIdx + 1] ?? spectra[removedIdx - 1] ?? null;

    setSpectra((prev) => prev.filter((s) => spectrumKey(s) !== k));
    setFitsByKey((prev) => {
      const next = { ...prev };
      delete next[k];
      return next;
    });
    setSettingsByKey((prev) => {
      const next = { ...prev };
      delete next[k];
      return next;
    });
    setDirtyByKey((prev) => {
      const next = { ...prev };
      delete next[k];
      return next;
    });
    setLinKkByKey((prev) => {
      const next = { ...prev };
      delete next[k];
      return next;
    });
    setBatchErrorsByKey((prev) => {
      const next = { ...prev };
      delete next[k];
      return next;
    });
    setOverlayKeys((prev) => prev.filter((x) => x !== k));
    setNativeDrtByIdentity((prev) => {
      if (!(removedIdentity in prev)) return prev;
      const next = { ...prev };
      delete next[removedIdentity];
      return next;
    });
    setNativeDrtEntries((prev) => prev.filter((e) => e.identity !== removedIdentity));
    drtCacheMetaRef.current = '';
    setSelectedKeyState(neighbor ? spectrumKey(neighbor) : null);

    onNotify(`已从队列移除 ${shortName(removed.metadata.file_path)}`, 'info', {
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
        if (wasInOverlay) setOverlayKeys((prev) => (prev.includes(k) ? prev : [...prev, k]));
        if (snapDrtById) {
          setNativeDrtByIdentity((prev) => ({ ...prev, [removedIdentity]: snapDrtById }));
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
      overlayKeys: [...overlayKeys],
      nativeDrtEntries: [...nativeDrtEntries],
      nativeDrtByIdentity: { ...nativeDrtByIdentity },
      drtCacheMeta: drtCacheMetaRef.current,
      selectedKeyState,
    };
    setSpectra([]);
    setFitsByKey({});
    setSettingsByKey({});
    setDirtyByKey({});
    setLinKkByKey({});
    setBatchErrorsByKey({});
    setOverlayKeys([]);
    setNativeDrtEntries([]);
    setNativeDrtByIdentity({});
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
        setOverlayKeys((prev) => [
          ...new Set([...prev, ...snap.overlayKeys.filter((k) => isCanonFree(k))]),
        ]);
        const safeDrtEntries = snap.nativeDrtEntries.filter((e) => isCanonFree(e.key));
        const safeDrtByIdentity: Record<string, NativeDrtResult> = {};
        for (const e of snap.nativeDrtEntries) {
          if (isCanonFree(e.key) && snap.nativeDrtByIdentity[e.identity]) {
            safeDrtByIdentity[e.identity] = snap.nativeDrtByIdentity[e.identity];
          }
        }
        for (const [identity, val] of Object.entries(snap.nativeDrtByIdentity)) {
          const sepIdx = identity.lastIndexOf('#');
          const entryKey = sepIdx >= 0 ? identity.slice(0, sepIdx) : identity;
          if (isCanonFree(entryKey)) {
            safeDrtByIdentity[identity] = val;
          }
        }
        setNativeDrtByIdentity((prev) => ({ ...safeDrtByIdentity, ...prev }));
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
    const targetLabel = shortName(selected.metadata.file_path);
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
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`拟合失败: ${String(err)}`, 'err');
      }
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

  // Lin-KK Check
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

  // Export Single (includes actual applied conditions & potential)
  const handleExportSingle = async () => {
    if (!selected) return;
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText('正在导出单谱数据与分析条件…');
      const stem = shortName(selected.metadata.file_path).replace(/\.[^.]+$/, '');
      const written = await exportEisData(
        [selected],
        [currentFit],
        exportFmt,
        true,
        `${stem}_eis_fit`,
        {
          potentials: [currentPotential.voltageV],
          potentialSources: [currentPotential.source],
          needsRefits: [currentBadge.needsRefit],
        },
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (written) onNotify(`已导出单谱结果: ${written}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`导出失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  // Derived live batch items bound to original spectra order + keys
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

  // Auto-select the most meaningful batch trend X-axis (time / voltage / index) until user picks manually
  useEffect(() => {
    if (trendAxisManual || liveBatchItems.length === 0) return;
    const inferred = inferDefaultTrendXAxisMode(liveBatchItems);
    setTrendXAxisMode(inferred);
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
      shortName(selected.metadata.file_path),
      currentFit.model_label,
      ...keys.map((k) =>
        currentFit.parameters[k] !== undefined ? fmtVal(currentFit.parameters[k], 5) : '',
      ),
      fmtVal(currentFit.statistics.chi2_reduced, 4),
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
      if (rawFiles.length > 0) {
        onNotify('仅支持拖放 .bin / .txt / .csv 格式的阻抗文件', 'warn');
      }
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
      const seen = new Set(spectraRef.current.map(spectrumKey));
      const res = mergeUniqueSpectra(spectraRef.current, loaded);
      const addedSpectra = res.next.filter((sp) => !seen.has(spectrumKey(sp)));
      const skippedCount = res.skippedCount;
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
        setSelectedKeyState(spectrumKey(addedSpectra[0]));
      }
      onNotify(
        skippedCount > 0
          ? `拖放导入 ${addedSpectra.length} 张谱图（跳过 ${skippedCount} 个重复文件）`
          : `拖放导入 ${addedSpectra.length} 张谱图`,
        'ok',
      );
      if (addedSpectra.length > 0) {
        void triggerAutoFitNewSpectra(addedSpectra);
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`拖放导入失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  // Batch Fit (epoch & active-key/content-signature guarded against deletions, replacements, or edits while in flight)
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
      const incoming = summary.items.map((it, idx) => ({
        key: targetSpectra[idx] ? spectrumKey(targetSpectra[idx]) : '',
        fit: it.fit,
        error: it.error,
        clearDirtyToFalse: cfg.mode === 'uniform',
      })).filter((it) => it.key !== '');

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
      const liveSpectra = spectraRef.current;
      if (
        batchIncludeDrt &&
        isTauriRuntime() &&
        targetSpectra.length === liveSpectra.length &&
        liveSpectra.every((sp) => activeKeys.has(spectrumKey(sp)))
      ) {
        try {
          setBusyText(`正在同步计算 ${liveSpectra.length} 张谱图的内置 Gaussian-RBF DRT…`);
          const drtRes = await computeNativeDrt(liveSpectra, null, drtPpd, true);
          if (projectEpochRef.current !== startedEpoch) return;
          const recorded = recordDrtBatch(liveSpectra, drtRes);
          drtCacheMetaRef.current = recorded.allTargetsStillLive
            ? `${liveSpectra.map(spectrumDrtIdentity).join('||')}@${drtPpd}@auto`
            : '';
          drtComputedCount = recorded.entries.length;
        } catch {
          // Non-fatal: circuit fit results remain saved
        }
        if (projectEpochRef.current !== startedEpoch) return;
      }

      onNotify(
        `批量拟合完成（${modeLabel}）：正常 ${summary.n_ok} · 需复核 ${summary.n_warn} · 失败 ${summary.n_failed}${
          drtComputedCount > 0 ? ` · 已同步计算 DRT ${drtComputedCount} 组` : ''
        }`,
        summary.n_failed > 0 ? 'warn' : 'ok',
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

  const handleExportBatch = async () => {
    if (liveBatchItems.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      const targetSpectra = liveBatchItems.map((it) => it.spectrum);
      const expectedSig = `${targetSpectra.map(spectrumDrtIdentity).join('||')}@${drtPpd}@auto`;
      const existingMappedDrt = targetSpectra.map(
        (sp) => nativeDrtByIdentityRef.current[spectrumDrtIdentity(sp)],
      );
      let drtForExport: NativeDrtResult[] =
        existingMappedDrt.every((d): d is NativeDrtResult => Boolean(d)) &&
        drtCacheMetaRef.current === expectedSig
          ? existingMappedDrt
          : [];
      if (isTauriRuntime() && drtForExport.length !== targetSpectra.length) {
        setBusyText(`正在补算 ${targetSpectra.length} 张谱图的内置 DRT 以纳入汇总表…`);
        drtForExport = await computeNativeDrt(targetSpectra, null, drtPpd, true);
        if (projectEpochRef.current !== startedEpoch) return;
        const recorded = recordDrtBatch(targetSpectra, drtForExport);
        if (!recorded.allTargetsStillLive) {
          drtCacheMetaRef.current = '';
          return;
        }
        drtForExport = recorded.entries.map((e) => e.result);
        drtCacheMetaRef.current = expectedSig;
      }
      setBusyText('正在生成批量阻抗、拟合参数与 DRT 汇总表…');
      const written = await exportEisData(
        targetSpectra,
        liveBatchItems.map((it) => it.fit),
        exportFmt,
        false,
        'eis_batch_summary',
        {
          potentials: liveBatchItems.map((it) => it.potential.voltageV),
          potentialSources: liveBatchItems.map((it) => it.potential.source),
          needsRefits: liveBatchItems.map((it) => it.needsRefit),
          drtResults: drtForExport,
        },
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (written) onNotify(`已导出批量汇总（含 DRT 峰表与曲线）: ${written}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`批量导出失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  // Native DRT
  const handleRunNativeDrt = async () => {
    const targets = drtScope === 'all' ? spectra : selected ? [selected] : [];
    if (targets.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText(`正在计算 ${targets.length} 张谱图的原生 Debye–Tikhonov DRT…`);
      const lam = drtAutoLambda ? null : Number(drtManualLambda);
      const res = await computeNativeDrt(targets, lam, drtPpd, true);
      if (projectEpochRef.current !== startedEpoch) return;
      const recorded = recordDrtBatch(targets, res);
      drtCacheMetaRef.current =
        drtScope === 'all' && recorded.allTargetsStillLive
          ? `${targets.map(spectrumDrtIdentity).join('||')}@${drtPpd}@${drtAutoLambda ? 'auto' : lam}`
          : '';
      if (recorded.entries.length > 0) {
        onNotify(`已完成 ${recorded.entries.length} 张谱图的弛豫时间分布反演`, 'ok');
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`DRT 计算失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const handleExportNativeDrt = async () => {
    if (nativeDrtResults.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      const out = await exportNativeDrt(
        nativeDrtResults,
        'eis',
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (out) onNotify(`已导出原生 DRT 工作簿: ${out}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`导出 DRT 失败: ${String(err)}`, 'err');
      }
    }
  };

  const handleExportOriginOpju = async () => {
    const targetSpectra =
      liveBatchItems.length > 0 ? liveBatchItems.map((it) => it.spectrum) : spectra;
    if (targetSpectra.length < 2) {
      onNotify('至少需要 2 张谱图，才可导出 3D 原位阻抗与演化 Origin 工程 (.opju)。', 'warn');
      return;
    }

    const startedEpoch = projectEpochRef.current;
    const targetFits = targetSpectra.map((sp) => fitsByKey[spectrumKey(sp)] ?? null);
    const matchingDrt = targetSpectra
      .map((sp) => nativeDrtByIdentity[spectrumDrtIdentity(sp)])
      .filter((x): x is NativeDrtResult => Boolean(x));

    try {
      setBusyText('正在调用本机 OriginPro 生成 .opju 工程（3D 原位阻抗 + Rct + DRT）…');
      const saved = await exportEisOriginOpju(
        targetSpectra,
        targetFits,
        matchingDrt,
        'ElectrochemMaster_EIS_Origin',
        undefined,
        originStylePreset,
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (saved) onNotify(`已生成 Origin 工程 (.opju): ${saved}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        const msg = err instanceof Error ? err.message : String(err);
        onNotify(`Origin (.opju) 导出失败: ${msg}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  // MATLAB DRT
  const handleRunMatlabDrt = async () => {
    if (!matlabExe.trim()) {
      onNotify('请先指定 MATLAB 可执行文件 (matlab.exe) 路径', 'warn');
      return;
    }
    if (!drttoolsDir.trim() || !matlabOutDir.trim()) {
      onNotify('请先配置 DRTtools 目录与输出目录', 'warn');
      return;
    }
    const targets = drtScope === 'all' ? spectra : selected ? [selected] : [];
    if (targets.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    const submittedIdentities = targets.map(spectrumDrtIdentity);
    try {
      setBusyText('正在调用外部 MATLAB DRTtools 执行弛豫反演…');
      const breaks = matlabBreaks
        .split(',')
        .map((s) => Number(s.trim()))
        .filter(Number.isFinite);
      const res = await runMatlabDrtBridge({
        spectra: targets,
        output_dir: matlabOutDir,
        matlab_exe: matlabExe,
        drttools_dir: drttoolsDir,
        matlab_bridge_dir: bridgeDir,
        method: matlabMethod,
        drt_type: matlabDrtType,
        lambda_value: Number(matlabLambda) || 1e-3,
        coeff_value: Number(matlabCoeff) || 0.5,
        inductance_mode: matlabInductance,
        line_x_axis: 'logtau',
        logtau_breaks: breaks.length ? breaks : [-3, 0],
      });
      if (projectEpochRef.current !== startedEpoch) return;
      const liveIdentities = new Set(spectraRef.current.map(spectrumDrtIdentity));
      if (submittedIdentities.every((id) => !liveIdentities.has(id))) {
        return;
      }
      const filteredRes: MatlabDrtResult =
        res.curves.length === submittedIdentities.length
          ? {
              ...res,
              curves: res.curves.filter((_, idx) => liveIdentities.has(submittedIdentities[idx])),
              output_files:
                res.output_files.length === submittedIdentities.length
                  ? res.output_files.filter((_, idx) => liveIdentities.has(submittedIdentities[idx]))
                  : res.output_files,
            }
          : res;
      setMatlabResult(filteredRes);
      onNotify(
        filteredRes.return_code === 0
          ? `MATLAB DRT 完成，已生成 ${filteredRes.output_files.length} 个输出文件`
          : `MATLAB 进程返回码 ${filteredRes.return_code ?? 'N/A'}，请检查日志`,
        filteredRes.return_code === 0 ? 'ok' : 'warn',
      );
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`MATLAB DRT 执行失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const filteredQueue = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return spectra
      .map((spec, idx) => ({ spec, idx }))
      .filter(({ spec }) => !q || shortName(spec.metadata.file_path).toLowerCase().includes(q));
  }, [spectra, searchTerm]);

  const renderCenterViewSwitcher = () => (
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
  );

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

      {/* LEFT COLUMN: Spectrum Queue */}
      <aside className="ecm-pane ecm-queue-pane">
        <div className="ecm-pane__header">
          {!isQueueCollapsed && (
            <div>
              <h2>阻抗谱队列</h2>
              <p>{spectra.length} 张谱图 · 支持拖放文件导入</p>
            </div>
          )}
          <button
            type="button"
            className="ecm-icon-btn"
            onClick={() => setIsQueueCollapsed((v) => !v)}
            title={isQueueCollapsed ? '展开阻抗谱队列' : '折叠阻抗谱队列（释放画布空间）'}
            aria-label={isQueueCollapsed ? '展开阻抗谱队列' : '折叠阻抗谱队列'}
            aria-expanded={!isQueueCollapsed}
          >
            {isQueueCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>
        </div>

        {isQueueCollapsed && (
          <div
            className="ecm-queue-collapsed-strip"
            title={`当前队列共 ${spectra.length} 张谱图`}
          >
            <span className="ecm-queue-collapsed-count">{spectra.length} 张谱图</span>
            <button
              type="button"
              className="ecm-icon-btn"
              onClick={handleImportFiles}
              disabled={!!busyText}
              title="导入 EIS 文件"
              aria-label="导入 EIS 文件"
            >
              <FilePlus2 size={14} />
            </button>
          </div>
        )}

        <div className="ecm-queue-actions">
          <button type="button" className="ecm-btn ecm-btn--primary" onClick={handleImportFiles} disabled={!!busyText}>
            <FilePlus2 size={15} />
            导入文件
          </button>
          {isTauriRuntime() && (
            <button type="button" className="ecm-btn" onClick={handleImportFolder} disabled={!!busyText}>
              <FolderOpen size={15} />
              导入目录
            </button>
          )}
        </div>

        {spectra.length > 0 && (
          <div className="ecm-queue-toolbar">
            <input
              type="search"
              placeholder="按文件名筛选…"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="ecm-input ecm-input--sm"
            />
            <div className="ecm-icon-group">
              <button
                type="button"
                className="ecm-icon-btn"
                title="按文件名自然序整理（如 T5M < T10M < T100M）"
                onClick={() => handleSortQueue('natural')}
                disabled={spectra.length < 2}
              >
                <ArrowUpDown size={14} />
              </button>
              <button type="button" className="ecm-icon-btn" title="上移" onClick={() => moveSelected(-1)} disabled={selectedIdx === null || selectedIdx === 0}>
                <ArrowUp size={14} />
              </button>
              <button type="button" className="ecm-icon-btn" title="下移" onClick={() => moveSelected(1)} disabled={selectedIdx === null || selectedIdx >= spectra.length - 1}>
                <ArrowDown size={14} />
              </button>
              <button type="button" className="ecm-icon-btn" title="移除选中" onClick={removeSelected} disabled={selectedIdx === null}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        )}
        {spectra.length >= 2 && (
          <div className="ecm-queue-sort-row">
            <span>快速排序：</span>
            <button type="button" className="ecm-chip-btn" onClick={() => handleSortQueue('natural')}>
              自然序
            </button>
            <button type="button" className="ecm-chip-btn" onClick={() => handleSortQueue('time')}>
              按时间
            </button>
            <button type="button" className="ecm-chip-btn" onClick={() => handleSortQueue('voltage')}>
              按偏压
            </button>
          </div>
        )}

        <div className="ecm-queue-list">
          {filteredQueue.length === 0 ? (
            <div className="ecm-empty-box">
              <Waves size={22} />
              <p>导入辰华 `.bin`、`.txt` 或三列 `.csv` 阻抗文件开始分析</p>
            </div>
          ) : (
            filteredQueue.map(({ spec, idx }) => {
              const name = shortName(spec.metadata.file_path);
              const k = spectrumKey(spec);
              const fit = fitsByKey[k];
              const itemSettings = getSpectrumSettings(settingsByKey, k);
              const badge = getSpectrumFitBadgeState(fit, itemSettings, dirtyByKey[k]);
              const pot = resolveSpectrumPotential(k, voltageOverrides);
              const active = idx === selectedIdx;
              const pillLabel =
                badge.state === 'stale'
                  ? '待重算'
                  : badge.state === 'ok'
                    ? '已拟合'
                    : badge.state === 'warn'
                      ? '警告'
                      : badge.state === 'failed'
                        ? '失败'
                        : null;
              const pillClass =
                badge.state === 'stale'
                  ? 'warn'
                  : badge.state === 'ok'
                    ? 'ok'
                    : badge.state === 'warn'
                      ? 'warn'
                      : 'err';
              return (
                <button
                  key={`${k}-${idx}`}
                  type="button"
                  className={`ecm-queue-item ${active ? 'is-selected' : ''}`}
                  onClick={() => setSelectedIdx(idx)}
                >
                  <div className="ecm-queue-item__top">
                    <input
                      type="checkbox"
                      className="ecm-queue-overlay-check"
                      checked={overlayKeySet.has(k)}
                      title="勾选加入多谱叠图"
                      aria-label={`勾选叠加 ${name}`}
                      onClick={(ev) => ev.stopPropagation()}
                      onChange={() => toggleOverlayKey(k)}
                    />
                    <span className="ecm-queue-idx">#{idx + 1}</span>
                    <strong className="ecm-queue-name" title={name}>
                      {name}
                    </strong>
                    {pillLabel && (
                      <span className={`ecm-mini-pill is-${pillClass}`}>{pillLabel}</span>
                    )}
                  </div>
                  <div className="ecm-queue-item__meta">
                    <span>{spec.metadata.instrument_model || 'EIS'}</span>
                    <span>{spec.freq_hz.length} pts</span>
                    {(() => {
                      const rowMeta = liveBatchItems[idx];
                      const tag = rowMeta
                        ? formatSpectrumConditionTag(rowMeta.coords, rowMeta.potential)
                        : pot.source !== 'missing' && pot.voltageV !== null
                          ? `${pot.voltageV.toFixed(2)} V`
                          : null;
                      return tag ? <span className="ecm-mono">{tag}</span> : null;
                    })()}
                    {fit?.parameters.Rct !== undefined && (
                      <span className="ecm-mono">Rct={fmtVal(fit.parameters.Rct, 3)}Ω</span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {spectra.length > 0 && (
          <div className="ecm-queue-footer">
            <ConfirmActionButton
              label="清空全部队列"
              confirmLabel={`确认清空 ${spectra.length} 张谱图？`}
              onConfirm={clearAll}
              icon={<Trash2 size={13} />}
            />
          </div>
        )}
      </aside>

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
                <button type="button" className="ecm-btn ecm-btn--primary" onClick={handleImportFiles}>
                  <FilePlus2 size={15} />
                  选择 EIS 文件 (.bin / .txt / .csv)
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
                    <strong>{shortName(selected.metadata.file_path)}</strong>
                    <span className="ecm-meta-chip">{selected.metadata.source_format.toUpperCase()}</span>
                    <span className="ecm-meta-chip">{selected.metadata.instrument_model || 'CHI'}</span>
                    <span className="ecm-meta-chip">{selected.freq_hz.length} 频点</span>
                  </>
                )}
                {subTab === 'batch' && (
                  <>
                    <strong>批量拟合与趋势分析</strong>
                    <span className="ecm-meta-chip">{spectra.length} 张谱图</span>
                    <span className="ecm-meta-chip" title={selected.metadata.file_path}>
                      当前: #{(selectedIdx ?? 0) + 1} {shortName(selected.metadata.file_path)}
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
                    质量: {inspectInfo.quality.status === 'pass' ? '良好' : inspectInfo.quality.status === 'warn' ? '提示' : '异常'}
                  </span>
                )}
                {renderCenterViewSwitcher()}
              </div>
            </div>

            {/* BATCH MODE: large trend canvas + full-width comparison table in center pane */}
            {subTab === 'batch' && (
              <div key="batch" className="ecm-view-panel">

                <div className="ecm-chart-card ecm-batch-canvas">
                  <div className="ecm-chart-card__head">
                    <div>
                      <strong>批量参数演变趋势</strong>
                      <span>点击数据点可在右侧预览对应 Nyquist 拟合 · 横轴已按文件名特征自动匹配</span>
                    </div>
                    <div className="ecm-row-gap">
                      <select
                        className="ecm-select ecm-select--compact"
                        value={trendXAxisMode}
                        onChange={(e) => {
                          setTrendAxisManual(true);
                          setTrendXAxisMode(e.target.value as TrendXAxisMode);
                        }}
                      >
                        <option value="index">横轴: 样品序号</option>
                        <option value="time">横轴: 测试时间 min</option>
                        <option value="voltage">横轴: 测试偏压 V</option>
                      </select>
                      {(['Rs', 'Rsei', 'Rct', 'Wo_R'] as const).map((p) => (
                        <label key={p} className="ecm-inline-check">
                          <input
                            type="checkbox"
                            checked={trendParams.includes(p)}
                            onChange={(e) =>
                              setTrendParams((prev) =>
                                e.target.checked ? [...prev, p] : prev.filter((x) => x !== p),
                              )
                            }
                          />
                          {p}
                        </label>
                      ))}
                    </div>
                  </div>
                  <BatchEisTrendChart
                    liveItems={liveBatchItems}
                    spectra={spectra}
                    xAxisMode={trendXAxisMode}
                    activeParams={trendParams}
                    selectedIdx={selectedIdx}
                    onSelectIndex={(i) => setSelectedIdx(i)}
                  />
                </div>

                {liveBatchItems.length > 0 && (
                  <div className="ecm-chart-card ecm-table-scroll">
                    <div className="ecm-chart-card__head">
                      <div>
                        <strong>批量拟合结果对照总表（{liveBatchItems.length} 张谱图）</strong>
                        <span>点击任意行在右侧预览拟合曲线，点「精调」直接进入单谱拟合页</span>
                      </div>
                    </div>
                    <table className="ecm-data-table ecm-data-table--dense">
                      <thead>
                        <tr>
                          <th className="is-num">#</th>
                          <th>谱图名称</th>
                          <th>
                            {trendXAxisMode === 'voltage' ? '测试偏压 (V)' : '实验标注'}
                          </th>
                          <th>采用模型</th>
                          <th className="is-num">Rs (Ω)</th>
                          <th className="is-num">Rsei (Ω)</th>
                          <th className="is-num">Rct (Ω)</th>
                          <th className="is-num">Wo_R (Ω)</th>
                          <th className="is-num">χ²_red</th>
                          <th className="is-num">DRT τ₁ (s)</th>
                          <th className="is-num">R₁ (Ω)</th>
                          <th className="is-num">τ₂ (s)</th>
                          <th className="is-num">R₂ (Ω)</th>
                          <th>状态</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {liveBatchItems.map((it) => {
                          const stateText =
                            it.badgeState === 'stale'
                              ? '待重算'
                              : it.badgeState === 'ok'
                                ? '正常'
                                : it.badgeState === 'warn'
                                  ? '警告'
                                  : it.badgeState === 'failed'
                                    ? '失败'
                                    : '未拟合';
                          const statusClassName =
                            it.needsRefit || it.badgeState === 'warn'
                              ? 'ecm-status-text--warn'
                              : it.badgeState === 'ok'
                                ? 'ecm-status-text--ok'
                                : it.badgeState === 'failed'
                                  ? 'ecm-status-text--err'
                                  : undefined;
                          const condTag = formatSpectrumConditionTag(it.coords, it.potential);
                          return (
                            <tr
                              key={it.key}
                              className={selectedIdx === it.index ? 'is-selected' : ''}
                              style={{ cursor: 'pointer' }}
                              onClick={() => setSelectedIdx(it.index)}
                            >
                              <td className="is-num">{it.index + 1}</td>
                              <td title={it.fileName}>{it.fileName}</td>
                              <td onClick={(e) => e.stopPropagation()}>
                                {trendXAxisMode === 'voltage' ? (
                                  <input
                                    type="number"
                                    step="0.01"
                                    className="ecm-input ecm-input--sm"
                                    style={{ width: 78, padding: '2px 6px' }}
                                    placeholder={
                                      it.potential.source === 'filename' &&
                                      it.potential.voltageV !== null
                                        ? it.potential.voltageV.toFixed(2)
                                        : '输入 V'
                                    }
                                    value={
                                      voltageOverrides[it.key] ??
                                      (it.potential.source === 'filename' &&
                                      it.potential.voltageV !== null
                                        ? String(it.potential.voltageV)
                                        : '')
                                    }
                                    onChange={(e) =>
                                      setVoltageOverrides((prev) => ({
                                        ...prev,
                                        [it.key]: e.target.value,
                                      }))
                                    }
                                  />
                                ) : (
                                  <span className="ecm-mono">{condTag ?? '—'}</span>
                                )}
                              </td>
                              <td title={describeAppliedConditions(it.fit, it.settings)}>
                                {it.fit?.model_label ?? '—'}
                              </td>
                              <td className="is-num">{fmtVal(it.fit?.parameters.Rs, 4)}</td>
                              <td className="is-num">{fmtVal(it.fit?.parameters.Rsei, 4)}</td>
                              <td className="is-num">{fmtVal(it.fit?.parameters.Rct, 4)}</td>
                              <td className="is-num">{fmtVal(it.fit?.parameters.Wo_R, 4)}</td>
                              <td className="is-num">{fmtVal(it.fit?.statistics.chi2_reduced, 3)}</td>
                              {(() => {
                                const drtRow =
                                  nativeDrtByIdentity[spectrumDrtIdentity(it.spectrum)];
                                const p1 = drtRow?.peaks?.[0];
                                const p2 = drtRow?.peaks?.[1];
                                return (
                                  <>
                                    <td className="is-num">{p1 ? fmtVal(p1.tau_s, 3) : '—'}</td>
                                    <td className="is-num">{p1 ? fmtVal(p1.area_r_ohm, 3) : '—'}</td>
                                    <td className="is-num">{p2 ? fmtVal(p2.tau_s, 3) : '—'}</td>
                                    <td className="is-num">{p2 ? fmtVal(p2.area_r_ohm, 3) : '—'}</td>
                                  </>
                                );
                              })()}
                              <td>
                                <span
                                  className={statusClassName}
                                  style={it.needsRefit ? { fontWeight: 600 } : undefined}
                                >
                                  {stateText}
                                </span>
                                {it.fit?.applied_conditions && (
                                  <small style={{ marginLeft: 5, opacity: 0.72, fontSize: 10 }}>
                                    {it.fit.applied_conditions.used_points}/
                                    {it.fit.applied_conditions.total_points}pt
                                  </small>
                                )}
                              </td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  className="ecm-chip-btn"
                                  onClick={() => {
                                    setSelectedIdx(it.index);
                                    setSubTab('single');
                                  }}
                                >
                                  精调
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* DRT MODE: full-width high-contrast DRT plot & peak table in center pane */}
            {subTab === 'drt' && (() => {
              const matlabCurvesAsNative: NativeDrtResult[] =
                drtMode === 'matlab' && matlabResult?.curves?.length
                  ? matlabResult.curves.map((c) => ({
                      file_label: c.file_label,
                      lambda_used: Number(matlabLambda) || 1e-3,
                      lambda_source: 'matlab_drttools',
                      rs_ohm: 0,
                      tau_s: c.tau_s,
                      log10_tau: c.log10_tau,
                      gamma_ohm: c.gamma_ohm,
                      pred_real_ohm: [],
                      pred_imag_ohm: [],
                      rms_rel_residual_pct: 0,
                      peaks: [],
                    }))
                  : [];
              const activeDrtCurves =
                drtMode === 'native' ? nativeDrtResults : matlabCurvesAsNative;
              return (
                <div key="drt" className="ecm-view-panel">

                  {activeDrtCurves.length > 0 ? (
                    <>
                      <NativeDrtChart
                        results={activeDrtCurves}
                        title={
                          drtMode === 'native'
                            ? '内置弛豫时间分布曲线 γ(ln τ)'
                            : 'MATLAB DRTtools 弛豫分布曲线 γ(ln τ)'
                        }
                        subtitle={
                          drtMode === 'native'
                            ? 'Lawson–Hanson 非负最小二乘 · 多谱同图高对比展示'
                            : '外部 MATLAB DRTtools 反演结果'
                        }
                      />
                      {drtMode === 'native' && (
                        <div className="ecm-chart-card ecm-table-scroll">
                          <div className="ecm-chart-card__head">
                            <strong>识别到的弛豫特征峰汇总</strong>
                            <span>对应高频至低频各电化学极化过程</span>
                          </div>
                          <table className="ecm-data-table ecm-data-table--dense">
                            <thead>
                              <tr>
                                <th>样品</th>
                                <th className="is-num">特征时间 τ / s</th>
                                <th className="is-num">log₁₀(τ / s)</th>
                                <th className="is-num">特征频率 f / Hz</th>
                                <th className="is-num">峰积分极化电阻 R / Ω</th>
                                <th className="is-num">CPE 估算指数 n_est</th>
                              </tr>
                            </thead>
                            <tbody>
                              {nativeDrtEntries.flatMap((entry) =>
                                entry.result.peaks.map((pk, idx) => (
                                  <tr key={`${entry.identity}-${idx}`}>
                                    <td>{entry.result.file_label}</td>
                                    <td className="is-num">{fmtVal(pk.tau_s, 4)}</td>
                                    <td className="is-num">{pk.log10_tau.toFixed(2)}</td>
                                    <td className="is-num">{fmtVal(pk.characteristic_freq_hz, 4)}</td>
                                    <td className="is-num">{fmtVal(pk.area_r_ohm, 4)}</td>
                                    <td className="is-num">{fmtVal(pk.cpe_n_est, 3)}</td>
                                  </tr>
                                )),
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="ecm-empty-inline">
                        在右侧点击「{drtMode === 'native' ? '反演计算 DRT' : '运行 MATLAB DRT'}」后，将在此全宽大画布展示多谱弛豫分布曲线与特征峰积分表。
                      </div>
                      <NyquistChart
                        spectrum={selected}
                        fit={currentFit}
                        splitIndices={activeSplits}
                        canAdjustSplits={false}
                        equalAspect={equalAspect}
                        onToggleEqualAspect={() => setEqualAspect((v) => !v)}
                        fitsByKey={fitsByKey}
                        excludedIndices={currentExcludedSet}
                      />
                    </>
                  )}
                </div>
              );
            })()}

            {subTab === 'single' && (
            <div key="single" className="ecm-view-panel">

            {/* Nyquist Main Plot */}
            <NyquistChart
              spectrum={selected}
              fit={currentFit}
              splitIndices={activeSplits}
              canAdjustSplits={selected.freq_hz.length >= 10 && activeSplits.length >= 1}
              onSetSplitAtPoint={handleUpdateSplit}
              equalAspect={equalAspect}
              onToggleEqualAspect={() => setEqualAspect((v) => !v)}
              overlayMode={overlayMode}
              onToggleOverlayMode={handleToggleOverlayMode}
              overlaySeries={overlaySeries}
              totalSpectraCount={spectra.length}
              onToggleOverlayKey={toggleOverlayKey}
              onSelectAllOverlay={() => setOverlayKeys(spectra.map(spectrumKey))}
              onClearOverlay={() => {
                setOverlayKeys(selectedKey ? [selectedKey] : []);
                setOverlayMode(false);
              }}
              fitsByKey={fitsByKey}
              excludedIndices={currentExcludedSet}
              onToggleExcludePoint={toggleExcludePoint}
              selectedPointIdx={selectedPointIdx}
              onSelectPoint={setSelectedPointIdx}
            />

            {/* Permanent Frequency-Segment Split Sliders Directly Below Nyquist */}
            {selected.freq_hz.length >= 10 &&
              activeSplits.length >= 1 &&
              selectedKey && (
                <div className="ecm-split-bar">
                  <div className="ecm-split-sliders">
                    <div className="ecm-split-slider-row is-arc1">
                      <span>
                        <i className="ecm-split-dot ecm-split-dot--arc1" aria-hidden="true" />
                        分界 1: #{activeSplits[0] + 1} (
                        {fmtVal(selected.freq_hz[activeSplits[0]], 3)} Hz)
                      </span>
                      <div className="ecm-split-stepper">
                        <button
                          type="button"
                          className="ecm-chip-btn"
                          disabled={activeSplits[0] <= 2}
                          onClick={() => handleUpdateSplit(0, Math.max(2, activeSplits[0] - 1))}
                          title="向高频微调 1 个频点"
                        >
                          ◀ -1点
                        </button>
                        <input
                          type="range"
                          min={2}
                          max={
                            activeSplits.length > 1
                              ? Math.max(3, activeSplits[1] - 2)
                              : computeSplitSliderMaxIndex(selected, activeSplits)
                          }
                          value={activeSplits[0]}
                          onChange={(e) => handleUpdateSplit(0, Number(e.target.value))}
                        />
                        <button
                          type="button"
                          className="ecm-chip-btn"
                          disabled={
                            activeSplits[0] >=
                            (activeSplits.length > 1
                              ? Math.max(3, activeSplits[1] - 2)
                              : Math.max(3, selected.freq_hz.length - 4))
                          }
                          onClick={() =>
                            handleUpdateSplit(
                              0,
                              Math.min(
                                activeSplits.length > 1
                                  ? Math.max(3, activeSplits[1] - 2)
                                  : Math.max(3, selected.freq_hz.length - 4),
                                activeSplits[0] + 1,
                              ),
                            )
                          }
                          title="向低频微调 1 个频点"
                        >
                          +1点 ▶
                        </button>
                      </div>
                    </div>
                    {activeSplits.length > 1 && (
                      <div className="ecm-split-slider-row is-arc2">
                        <span>
                          <i className="ecm-split-dot ecm-split-dot--arc2" aria-hidden="true" />
                          分界 2: #{activeSplits[1] + 1} (
                          {fmtVal(selected.freq_hz[activeSplits[1]], 3)} Hz)
                        </span>
                        <div className="ecm-split-stepper">
                          <button
                            type="button"
                            className="ecm-chip-btn"
                            disabled={activeSplits[1] <= activeSplits[0] + 2}
                            onClick={() =>
                              handleUpdateSplit(
                                1,
                                Math.max(activeSplits[0] + 2, activeSplits[1] - 1),
                              )
                            }
                            title="向高频微调 1 个频点"
                          >
                            ◀ -1点
                          </button>
                          <input
                            type="range"
                            min={Math.min(selected.freq_hz.length - 4, activeSplits[0] + 2)}
                            max={computeSplitSliderMaxIndex(selected, activeSplits)}
                            value={activeSplits[1]}
                            onChange={(e) => handleUpdateSplit(1, Number(e.target.value))}
                          />
                          <button
                            type="button"
                            className="ecm-chip-btn"
                            disabled={activeSplits[1] >= Math.max(4, selected.freq_hz.length - 3)}
                            onClick={() =>
                              handleUpdateSplit(
                                1,
                                Math.min(
                                  Math.max(4, selected.freq_hz.length - 3),
                                  activeSplits[1] + 1,
                                ),
                              )
                            }
                            title="向低频微调 1 个频点"
                          >
                            +1点 ▶
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

            {/* Bottom Tabbed Diagnostics: Residual Default, Bode / Lin-KK / Table on Demand */}
            <div className="ecm-bottom-tabs-bar">
              <div
                ref={bottomTabBarRef}
                className="ecm-bottom-tabs ecm-has-sliding-pill"
                role="tablist"
                aria-label="单谱附图表切换"
              >
                <SlidingIndicator metrics={bottomTabIndicator} />
                <button
                  type="button"
                  role="tab"
                  data-tab-key="residual"
                  aria-selected={bottomChartTab === 'residual'}
                  className={bottomChartTab === 'residual' ? 'is-active' : ''}
                  onClick={() => setBottomChartTab('residual')}
                >
                  电路拟合残差
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="bode"
                  aria-selected={bottomChartTab === 'bode'}
                  className={bottomChartTab === 'bode' ? 'is-active' : ''}
                  onClick={() => setBottomChartTab('bode')}
                >
                  Bode 幅相图
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="linkk"
                  aria-selected={bottomChartTab === 'linkk'}
                  className={bottomChartTab === 'linkk' ? 'is-active' : ''}
                  onClick={() => setBottomChartTab('linkk')}
                >
                  Lin-KK 校验
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="table"
                  aria-selected={bottomChartTab === 'table'}
                  className={bottomChartTab === 'table' ? 'is-active' : ''}
                  onClick={() => setBottomChartTab('table')}
                >
                  频点明细 ({selected.freq_hz.length})
                </button>
              </div>
              {selected.freq_hz.length >= 10 && activeSplits.length >= 1 && selectedKey && selectedSettings.manualSplits && (
                <div className="ecm-row-gap">
                  <button
                    type="button"
                    className="ecm-chip-btn"
                    onClick={() => {
                      const splitEpoch = projectEpochRef.current;
                      const prevSplits = selectedSettings.manualSplits
                        ? [...selectedSettings.manualSplits]
                        : null;
                      const targetKey = selectedKey;
                      updateSettingsForKey(targetKey, (cur) => ({
                        ...cur,
                        manualSplits: null,
                      }));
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
                                updateSettingsForKey(targetKey, (cur) => ({
                                  ...cur,
                                  manualSplits: prevSplits,
                                }));
                              },
                            }
                          : undefined,
                      );
                    }}
                  >
                    <RotateCcw size={11} />
                    重置分界
                  </button>
                </div>
              )}
            </div>

            {bottomChartTab === 'residual' && (
              currentFit ? (
                <ResidualChart
                  spectrum={selected}
                  fit={currentFit}
                  activeMask={activeFitMask}
                  selectedPointIdx={selectedPointIdx}
                  onSelectPoint={setSelectedPointIdx}
                />
              ) : (
                <div className="ecm-empty-inline">
                  点击右侧「开始拟合」后在此显示电路拟合相对残差；点击残差曲线可反向定位主图频点。
                </div>
              )
            )}

            {bottomChartTab === 'bode' && (
              <div className="ecm-bode-grid">
                <BodeChart
                  spectrum={selected}
                  fit={currentFit}
                  mode="magnitude"
                  selectedPointIdx={selectedPointIdx}
                  onSelectPoint={setSelectedPointIdx}
                />
                <BodeChart
                  spectrum={selected}
                  fit={currentFit}
                  mode="phase"
                  selectedPointIdx={selectedPointIdx}
                  onSelectPoint={setSelectedPointIdx}
                />
              </div>
            )}

            {bottomChartTab === 'linkk' && (
              currentLinKk ? (
                <ResidualChart
                  spectrum={selected}
                  fit={null}
                  linKk={currentLinKk}
                  selectedPointIdx={selectedPointIdx}
                  onSelectPoint={setSelectedPointIdx}
                />
              ) : (
                <div className="ecm-empty-inline" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>尚未运行 Schönleber Lin-KK 线性稳健性检验。</span>
                  <button
                    type="button"
                    className="ecm-chip-btn"
                    onClick={handleRunLinKk}
                    disabled={!!busyText}
                  >
                    <ShieldCheck size={12} />
                    运行 Lin-KK
                  </button>
                </div>
              )
            )}

            {bottomChartTab === 'table' && (
              <div className="ecm-chart-card ecm-table-scroll">
                <table className="ecm-data-table">
                  <thead>
                    <tr>
                      <th className="is-num">#</th>
                      <th className="is-num">Freq / Hz</th>
                      <th className="is-num">Z′ / Ω</th>
                      <th className="is-num">−Z″ / Ω</th>
                      <th className="is-num">|Z| / Ω</th>
                      <th className="is-num">Phase / °</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.freq_hz.map((f, i) => {
                      const isExcluded = currentExcludedSet.has(i);
                      const isSelectedRow = selectedPointIdx === i;
                      return (
                        <tr
                          key={i}
                          className={isSelectedRow ? 'is-selected' : undefined}
                          onClick={() => setSelectedPointIdx(isSelectedRow ? null : i)}
                          style={{ cursor: 'pointer', opacity: isExcluded ? 0.55 : 1 }}
                        >
                          <td className="is-num">{i + 1}</td>
                          <td className="is-num">{fmtVal(f, 5)}</td>
                          <td className="is-num">{fmtVal(selected.z_real_ohm[i], 5)}</td>
                          <td className="is-num">{fmtVal(-selected.z_imag_ohm[i], 5)}</td>
                          <td className="is-num">{fmtVal(selected.z_mod_ohm[i], 5)}</td>
                          <td className="is-num">{fmtVal(selected.phase_deg[i], 4)}</td>
                          <td>{isExcluded ? '已排除' : activeFitMask[i] ? '参与' : '频段外'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            </div>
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
                : subTab === 'batch'
                  ? '批量条件与队列统计'
                  : 'DRT 反演参数'}
            </h2>
            <p>
              {spectra.length === 0
                ? '导入谱图后自动激活对应参数面板'
                : subTab === 'single'
                  ? '等效电路、频段过滤与拟合诊断'
                  : subTab === 'batch'
                    ? '批量拟合策略、缺失标记与预览'
                    : drtMode === 'native'
                      ? '正则化与离散网格密度设定'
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
                style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, lineHeight: 1.7, color: 'var(--ecm-muted)' }}
              >
                <li>在左侧队列或中央区域导入 `.bin`、`.txt` 或 `.csv` 阻抗文件（支持直接拖放）。</li>
                <li>单谱界面可交互微调单/双弧分界、过滤高频感抗点并运行等效电路拟合。</li>
                <li>多张谱图可在「批量与趋势」同步参数演化，并在「DRT 弛豫」反演计算时间常数分布。</li>
              </ol>
            </div>
          ) : (
            <>
          {/* TAB 1: SINGLE SPECTRUM FIT */}
          {subTab === 'single' && (() => {
            const outlierIndices = inspectInfo?.quality.suspected_outlier_indices ?? [];
            return (
              <div className="ecm-stack">
                {/* PRIMARY FIRST-FOLD FIT PANEL (Visible cleanly beside Nyquist at 1366x768) */}
                <div className="ecm-section-box">
                  <div className="ecm-section-head">
                    <strong style={{ fontSize: 12.5 }}>等效电路模型与拟合</strong>
                    {selectedKey && (
                      <span
                        className={`ecm-mini-pill is-${
                          currentBadge.needsRefit
                            ? 'warn'
                            : currentBadge.state === 'ok'
                              ? 'ok'
                              : currentBadge.state === 'warn'
                                ? 'warn'
                                : currentBadge.state === 'failed'
                                  ? 'err'
                                  : 'warn'
                        }`}
                      >
                        {currentBadge.needsRefit
                          ? '待重算'
                          : currentBadge.state === 'ok'
                            ? '已拟合'
                            : currentBadge.state === 'warn'
                              ? '警告'
                              : currentBadge.state === 'failed'
                                ? '失败'
                                : '未拟合'}
                      </span>
                    )}
                  </div>

                  <label className="ecm-field">
                    <span>等效电路模型</span>
                    <select
                      className="ecm-select"
                      aria-label="等效电路模板"
                      value={selectedSettings.modelKey}
                      disabled={!selectedKey}
                      onChange={(e) => {
                        if (!selectedKey) return;
                        const nextModel = e.target.value;
                        updateSettingsForKey(selectedKey, (cur) => {
                          const prevCount = expectedSplitCountForModel(cur.modelKey);
                          const nextCount = expectedSplitCountForModel(nextModel);
                          return {
                            ...cur,
                            modelKey: nextModel,
                            manualSplits:
                              prevCount === nextCount && nextCount > 0 ? cur.manualSplits : null,
                          };
                        });
                      }}
                    >
                      <option value="auto">Auto 自动识别单弧 / 双弧 (AICc + DRT)</option>
                      <option value="zview_segmented_rq_rwo">单弧 Single-arc R(QRWo)</option>
                      <option value="zview_double_rq_qrwo">双弧 Double-arc R(QR)(Q(RWo))</option>
                      <option value="zview_inductive_double_lrqqrwo">高频电感双弧 L-R(QR)(Q(RWo))</option>
                      <option value="zview_blocking_rq_q">阻塞/对称电极 R(QR)Q</option>
                    </select>
                  </label>

                  <div className="ecm-two-col">
                    <label className="ecm-field">
                      <span>f_min (Hz)</span>
                      <input
                        className="ecm-input"
                        placeholder="不限"
                        disabled={!selectedKey}
                        value={fMinDraft}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setFMinDraft(raw);
                          if (!selectedKey) return;
                          const trimmed = raw.trim();
                          if (trimmed === '') {
                            updateSettingsForKey(selectedKey, (cur) => ({ ...cur, fMinHz: null }));
                          } else {
                            const parsed = Number(trimmed);
                            if (Number.isFinite(parsed) && parsed > 0) {
                              updateSettingsForKey(selectedKey, (cur) => ({
                                ...cur,
                                fMinHz: normalizePositiveHz(parsed),
                              }));
                            }
                          }
                        }}
                      />
                    </label>
                    <label className="ecm-field">
                      <span>f_max (Hz)</span>
                      <input
                        className="ecm-input"
                        placeholder="不限"
                        disabled={!selectedKey}
                        value={fMaxDraft}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setFMaxDraft(raw);
                          if (!selectedKey) return;
                          const trimmed = raw.trim();
                          if (trimmed === '') {
                            updateSettingsForKey(selectedKey, (cur) => ({ ...cur, fMaxHz: null }));
                          } else {
                            const parsed = Number(trimmed);
                            if (Number.isFinite(parsed) && parsed > 0) {
                              updateSettingsForKey(selectedKey, (cur) => ({
                                ...cur,
                                fMaxHz: normalizePositiveHz(parsed),
                              }));
                            }
                          }
                        }}
                      />
                    </label>
                  </div>

                  <div className="ecm-fit-meta-row">
                    <span className="ecm-active-pts-badge" data-testid="active-fit-points">
                      参与点数：<strong>{activePointCounts.used}</strong> / {activePointCounts.total}
                    </span>
                    <label className="ecm-check-row" style={{ margin: 0 }}>
                      <input
                        type="checkbox"
                        disabled={!selectedKey}
                        checked={selectedSettings.removeInductive}
                        onChange={(e) => {
                          if (!selectedKey) return;
                          const checked = e.target.checked;
                          updateSettingsForKey(selectedKey, (cur) => ({
                            ...cur,
                            removeInductive: checked,
                          }));
                        }}
                      />
                      <span>剔除感抗点 (Z″&gt;0)</span>
                    </label>
                  </div>

                  {freqValidationError && (
                    <div className="ecm-busy-banner ecm-banner--stale">{freqValidationError}</div>
                  )}

                  <button
                    type="button"
                    className="ecm-btn ecm-btn--primary"
                    style={{ width: '100%', justifyContent: 'center' }}
                    disabled={!selected || !!busyText || Boolean(freqValidationError)}
                    onClick={handleRunSingleFit}
                  >
                    <Play size={15} />
                    {currentBadge.needsRefit ? '重新拟合' : '开始拟合'}
                  </button>

                  {currentBadge.needsRefit && !freqValidationError && (
                    <div className="ecm-busy-banner ecm-banner--stale">
                      待重算：{currentBadge.reason ?? '分析条件已修改'}
                    </div>
                  )}

                  {/* Clickable Suspected Outliers Toggle + Restore Excluded Button */}
                  {selected && (
                    <div className="ecm-row-gap" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`ecm-chip-btn ${showOutliersList ? 'is-active' : ''}`}
                        disabled={outlierIndices.length === 0}
                        aria-expanded={showOutliersList}
                        onClick={() => setShowOutliersList((v) => !v)}
                        title="点开逐个定位可能异常的频点，并在图上或列表中决定是否排除"
                      >
                        {outlierIndices.length > 0
                          ? `${outlierIndices.length} 个可能异常点 (${showOutliersList ? '收起' : '点开定位'})`
                          : '未检出明显飞点'}
                      </button>
                      {currentExcludedSet.size > 0 && selectedKey && (
                        <button
                          type="button"
                          className="ecm-chip-btn"
                          onClick={() =>
                            updateSettingsForKey(selectedKey, (cur) => ({
                              ...cur,
                              excludedIndices: [],
                            }))
                          }
                        >
                          <RotateCcw size={11} />
                          恢复全部 ({currentExcludedSet.size})
                        </button>
                      )}
                    </div>
                  )}

                  {selected && outlierIndices.length > 0 && (
                    <CollapsibleSection open={showOutliersList}>
                      <div className="ecm-outlier-list">
                        {outlierIndices.map((ptIdx) => {
                          const isEx = currentExcludedSet.has(ptIdx);
                          const isSel = selectedPointIdx === ptIdx;
                          const freq = selected.freq_hz[ptIdx];
                          const zr = selected.z_real_ohm[ptIdx];
                          const zim = -selected.z_imag_ohm[ptIdx];
                          return (
                            <div
                              key={ptIdx}
                              className={`ecm-outlier-item ${isSel ? 'is-selected' : ''} ${isEx ? 'is-excluded' : ''}`}
                              onClick={() => setSelectedPointIdx(ptIdx)}
                            >
                              <span className="ecm-outlier-item__info">
                                <strong>#{ptIdx + 1}</strong>
                                <span>{fmtVal(freq, 3)} Hz</span>
                                <small>Z′={fmtVal(zr, 3)}, −Z″={fmtVal(zim, 3)}</small>
                              </span>
                              <button
                                type="button"
                                className={`ecm-chip-btn ${isEx ? 'is-active' : ''}`}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setSelectedPointIdx(ptIdx);
                                  toggleExcludePoint(ptIdx);
                                }}
                              >
                                {isEx ? '恢复' : '排除'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </CollapsibleSection>
                  )}
                </div>

                {/* FIRST-FOLD POST-FIT SUMMARY: ACTUAL MODEL, KEY RESISTANCES & STATUS */}
                {currentFit && (
                  <div className="ecm-section-box">
                    <div className="ecm-section-head">
                      <strong>{currentFit.model_label}</strong>
                      <span
                        className={`ecm-mini-pill is-${
                          currentBadge.needsRefit
                            ? 'warn'
                            : currentFit.status === 'ok'
                              ? 'ok'
                              : currentFit.status === 'warn'
                                ? 'warn'
                                : 'err'
                        }`}
                      >
                        {currentBadge.needsRefit
                          ? '待重算'
                          : currentFit.status === 'ok'
                            ? '正常'
                            : currentFit.status === 'warn'
                              ? '需复核'
                              : '失败'}
                      </span>
                    </div>
                    <p className="ecm-diag-note">
                      实效条件：{describeAppliedConditions(currentFit, selectedSettings)}
                    </p>
                    <div className="ecm-kpi-grid">
                      {(['Rs', 'Rsei', 'Rct', 'Wo_R'] as const).map((k) =>
                        currentFit.parameters[k] !== undefined ? (
                          <div key={k} className="ecm-kpi-tile">
                            <small>{k}</small>
                            <strong>{fmtVal(currentFit.parameters[k], 4)} Ω</strong>
                            {currentFit.statistics[`se_pct_${k}`] !== undefined && (
                              <span>±{fmtVal(currentFit.statistics[`se_pct_${k}`], 2)}%</span>
                            )}
                          </div>
                        ) : null,
                      )}
                    </div>
                    <div className="ecm-stat-inline">
                      <span>χ²_red = {fmtVal(currentFit.statistics.chi2_reduced, 4)}</span>
                      <span>max|ρ| = {fmtVal(currentFit.correlation_matrix_max, 3)}</span>
                    </div>
                    <div className="ecm-row-gap" style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className={`ecm-chip-btn ${copiedSummary ? 'is-active' : ''}`}
                        style={{ flex: 1, justifyContent: 'center' }}
                        onClick={handleCopyFitSummary}
                        title="复制模型与 Rs / Rsei / Rct / Wo_R / χ²_red（制表符分隔，可直接粘进 Excel/Origin）"
                      >
                        {copiedSummary ? <Check size={12} className="ecm-icon-pop" /> : <Copy size={12} />}
                        {copiedSummary ? '已复制参数' : '复制核心参数'}
                      </button>
                      <button
                        type="button"
                        className="ecm-chip-btn"
                        style={{ flex: 1, justifyContent: 'center' }}
                        disabled={!!busyText}
                        onClick={handleExportSingle}
                      >
                        <Download size={12} />
                        导出 ({exportFmt.toUpperCase()})
                      </button>
                    </div>
                  </div>
                )}

                {/* SECONDARY CONTROLS & FULL DETAILS (Export Format, Circuit Diagram, Full Table) */}
                {selected && (
                  <div className="ecm-section-box">
                    <div className="ecm-section-head">
                      <button
                        type="button"
                        className={`ecm-chip-btn ${showSecondaryPanel ? 'is-active' : ''}`}
                        style={{ width: '100%', justifyContent: 'space-between' }}
                        aria-expanded={showSecondaryPanel}
                        onClick={() => setShowSecondaryPanel((v) => !v)}
                      >
                        <span>导出设置与完整诊断明细</span>
                        <CollapsibleChevron open={showSecondaryPanel} />
                      </button>
                    </div>

                    <CollapsibleSection open={showSecondaryPanel}>
                      <div className="ecm-stack" style={{ marginTop: 6 }}>
                        <div className="ecm-row-gap">
                          <select
                            className="ecm-select ecm-select--compact"
                            value={exportFmt}
                            onChange={(e) => setExportFmt(e.target.value as 'xlsx' | 'csv' | 'txt')}
                            aria-label="导出格式"
                          >
                            <option value="xlsx">XLSX 工作簿</option>
                            <option value="csv">CSV 文本</option>
                            <option value="txt">TXT 文本</option>
                          </select>
                          <button
                            type="button"
                            className="ecm-btn ecm-btn--grow"
                            disabled={!selected || !!busyText}
                            onClick={handleExportSingle}
                          >
                            <Download size={14} />
                            导出当前谱数据
                          </button>
                        </div>

                        {currentFit && (
                          <>
                            <CircuitDiagram modelKey={selectedSettings.modelKey} fit={currentFit} />
                            <table className="ecm-data-table ecm-data-table--dense">
                              <thead>
                                <tr>
                                  <th>参数</th>
                                  <th className="is-num">拟合值</th>
                                  <th className="is-num">SE%</th>
                                  <th className="is-num">95% 区间</th>
                                </tr>
                              </thead>
                              <tbody>
                                {Object.entries(currentFit.parameters).map(([k, val]) => {
                                  const ci = currentFit.confidence_intervals?.[k];
                                  const sePct = currentFit.statistics?.[`se_pct_${k}`];
                                  const isPrimary = ['Rs', 'Rsei', 'Rct'].includes(k);
                                  return (
                                    <tr key={k}>
                                      <td style={{ fontWeight: isPrimary ? 700 : 500 }}>{k}</td>
                                      <td className="is-num">{fmtVal(val, 5)}</td>
                                      <td className="is-num">{sePct !== undefined ? `${fmtVal(sePct, 2)}%` : '—'}</td>
                                      <td className="is-num">
                                        {ci ? `[${fmtVal(ci[0], 3)}, ${fmtVal(ci[1], 3)}]` : '—'}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                            <div className="ecm-stat-pairs">
                              <div>
                                <span>AICc</span>
                                <strong>{fmtVal(currentFit.statistics.aicc ?? currentFit.statistics.aic, 4)}</strong>
                              </div>
                              <div>
                                <span>BIC</span>
                                <strong>{fmtVal(currentFit.statistics.bic, 4)}</strong>
                              </div>
                              {currentFit.statistics.c_eff_sei_f !== undefined && (
                                <>
                                  <div>
                                    <span>C_eff(SEI)</span>
                                    <strong>{fmtVal(currentFit.statistics.c_eff_sei_f * 1e6, 3)} μF</strong>
                                  </div>
                                  <div>
                                    <span>τ_SEI</span>
                                    <strong>{fmtVal(currentFit.statistics.tau_sei_s, 3)} s</strong>
                                  </div>
                                </>
                              )}
                              {(currentFit.statistics.c_eff_ct_f !== undefined ||
                                currentFit.statistics.c_eff_f !== undefined) && (
                                <>
                                  <div>
                                    <span>C_eff(ct)</span>
                                    <strong>
                                      {fmtVal(
                                        (currentFit.statistics.c_eff_ct_f ??
                                          currentFit.statistics.c_eff_f) * 1e6,
                                        3,
                                      )}{' '}
                                      μF
                                    </strong>
                                  </div>
                                  <div>
                                    <span>τ_ct</span>
                                    <strong>
                                      {fmtVal(
                                        currentFit.statistics.tau_ct_s ??
                                          currentFit.statistics.tau_eff_s,
                                        3,
                                      )}{' '}
                                      s
                                    </strong>
                                  </div>
                                </>
                              )}
                            </div>
                            <p className="ecm-diag-note">{currentFit.diagnosis_explanation || currentFit.message}</p>
                          </>
                        )}

                        <div className="ecm-section-head">
                          <strong>数据质量与线性 KK 校验</strong>
                          <button
                            type="button"
                            className="ecm-chip-btn"
                            onClick={handleRunLinKk}
                            disabled={!!busyText}
                          >
                            <ShieldCheck size={13} />
                            运行 Lin-KK
                          </button>
                        </div>
                        {inspectInfo && inspectInfo.quality.issues.length === 0 ? (
                          <p className="ecm-diag-note">
                            <CheckCircle2 size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                            频点单调性与幅相数值检查未发现异常。
                          </p>
                        ) : (
                          inspectInfo?.quality.issues.map((iss, idx) => (
                            <p key={idx} className="ecm-diag-note">
                              [{iss.severity === 'error' ? '异常' : iss.severity === 'warn' ? '警告' : '提示'}] {iss.message}
                            </p>
                          ))
                        )}
                        {currentLinKk && (
                          <div className="ecm-kk-box">
                            <strong>{currentLinKk.message}</strong>
                          </div>
                        )}
                      </div>
                    </CollapsibleSection>
                  </div>
                )}
              </div>
            );
          })()}

          {/* TAB 2: BATCH FIT & TREND */}
          {subTab === 'batch' && (
            <div className="ecm-stack">
              <div className="ecm-section-box">
                <label className="ecm-field">
                  <span>批量拟合条件模式</span>
                  <select
                    className="ecm-select"
                    value={batchConfig.mode}
                    onChange={(e) =>
                      setBatchConfig((prev) => ({
                        ...prev,
                        mode: e.target.value === 'uniform' ? 'uniform' : 'per_spectrum',
                      }))
                    }
                  >
                    <option value="per_spectrum">
                      默认：沿用各谱独立设置（模型 / 频段 / 剔除点 / 分界）
                    </option>
                    <option value="uniform">改用统一设定（指定统一模型或频段）</option>
                  </select>
                </label>

                {batchConfig.mode === 'uniform' && (
                  <>
                    <label className="ecm-field">
                      <span>统一等效电路模型</span>
                      <select
                        className="ecm-select"
                        value={batchConfig.uniformModelKey}
                        onChange={(e) =>
                          setBatchConfig((prev) => ({
                            ...prev,
                            uniformModelKey: e.target.value,
                          }))
                        }
                      >
                        <option value="auto">Auto 自动识别单 / 双弧</option>
                        <option value="zview_segmented_rq_rwo">统一单弧 R(QRWo)</option>
                        <option value="zview_double_rq_qrwo">统一双弧 R(QR)(Q(RWo))</option>
                        <option value="zview_inductive_double_lrqqrwo">
                          统一电感双弧 L-R(QR)(Q(RWo))
                        </option>
                        <option value="zview_blocking_rq_q">统一阻塞/对称电极 R(QR)Q</option>
                      </select>
                    </label>
                    <label className="ecm-check-row">
                      <input
                        type="checkbox"
                        checked={batchConfig.keepPerSpectrumMasks}
                        onChange={(e) =>
                          setBatchConfig((prev) => ({
                            ...prev,
                            keepPerSpectrumMasks: e.target.checked,
                          }))
                        }
                      />
                      <span>保留各谱已设置的截断频段与手动剔除点</span>
                    </label>
                  </>
                )}

                <label className="ecm-check-row" style={{ marginBottom: 4 }}>
                  <input
                    type="checkbox"
                    checked={batchIncludeDrt}
                    onChange={(e) => setBatchIncludeDrt(e.target.checked)}
                  />
                  <span>同时计算内置 DRT（自动写入下方总表与汇总导出）</span>
                </label>

                <div className="ecm-row-gap">
                  <button
                    type="button"
                    className="ecm-btn ecm-btn--primary ecm-btn--grow"
                    disabled={spectra.length === 0 || !!busyText}
                    onClick={handleRunBatchFit}
                  >
                    <Layers size={15} />
                    批量拟合队列 ({spectra.length})
                  </button>
                  {staleOrUnfittedItems.length > 0 && staleOrUnfittedItems.length < spectra.length && (
                    <button
                      type="button"
                      className="ecm-btn"
                      disabled={!!busyText}
                      onClick={handleRefitStaleOnly}
                      title="仅按逐谱设置重新计算待重算或未拟合的谱图"
                    >
                      重算待更新 ({staleOrUnfittedItems.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="ecm-btn"
                    disabled={spectra.length === 0 || !!busyText}
                    onClick={handleExportBatch}
                  >
                    <Download size={15} />
                    导出汇总
                  </button>
                  <select
                    className="ecm-select ecm-select--compact"
                    aria-label="Origin 导出期刊样式预设"
                    value={originStylePreset}
                    onChange={(e) => setOriginStylePreset(e.target.value as OriginStylePreset)}
                    title={ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
                    disabled={!!busyText}
                  >
                    {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        风格: {opt.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="ecm-btn"
                    disabled={spectra.length < 2 || !!busyText}
                    onClick={handleExportOriginOpju}
                    title="至少 2 张谱图可导出 OriginPro 工程 (.opju)：3D 原位阻抗 (横/竖) + 拟合 Rct + DRT 线/云图"
                  >
                    <Download size={15} />
                    导出 Origin (.opju)
                  </button>
                </div>
              </div>

              {liveBatchItems.length > 0 && (
                <>
                  <div className="ecm-stat-pairs">
                    <div>
                      <span>队列总数</span>
                      <strong>{liveBatchItems.length}</strong>
                    </div>
                    <div>
                      <span>最新正常</span>
                      <strong className="ecm-status-text--ok">
                        {liveBatchItems.filter((it) => it.badgeState === 'ok').length}
                      </strong>
                    </div>
                    <div>
                      <span>待重算 / 警告</span>
                      <strong className="ecm-status-text--warn">
                        {
                          liveBatchItems.filter(
                            (it) => it.badgeState === 'stale' || it.badgeState === 'warn',
                          ).length
                        }
                      </strong>
                    </div>
                    <div>
                      <span>未拟合 / 失败</span>
                      <strong className="ecm-status-text--err">
                        {
                          liveBatchItems.filter(
                            (it) => it.badgeState === 'unfitted' || it.badgeState === 'failed',
                          ).length
                        }
                      </strong>
                    </div>
                  </div>

                  {trendXAxisMode === 'voltage' && missingPotentialItems.length > 0 && (
                    <div className="ecm-section-box ecm-banner--stale">
                      <div className="ecm-section-head">
                        <strong className="ecm-status-text--warn">
                          {missingPotentialItems.length} 张谱图未含偏压标记
                        </strong>
                      </div>
                      <p className="ecm-diag-note" style={{ fontWeight: 400 }}>
                        当前趋势图横轴为「测试偏压 V」，请在中央对照表的「测试偏压 (V)」列直接补录对应电压，或切回「样品序号 / 测试时间」横轴。
                      </p>
                    </div>
                  )}

                  {selected && (
                    <div className="ecm-stack">
                      <NyquistChart
                        spectrum={selected}
                        fit={currentFit}
                        splitIndices={activeSplits}
                        canAdjustSplits={false}
                        equalAspect={equalAspect}
                        onToggleEqualAspect={() => setEqualAspect((v) => !v)}
                        fitsByKey={fitsByKey}
                        excludedIndices={currentExcludedSet}
                        compact
                      />
                      <div className="ecm-section-box">
                        <div className="ecm-section-head">
                          <strong title={selected.metadata.file_path} style={{ fontSize: 12 }}>
                            #{selectedIdx !== null ? selectedIdx + 1 : 1}{' '}
                            {shortName(selected.metadata.file_path)}
                          </strong>
                          <button
                            type="button"
                            className="ecm-chip-btn is-active"
                            onClick={() => setSubTab('single')}
                          >
                            进入单谱精调
                          </button>
                        </div>
                        {currentFit ? (
                          <div className="ecm-stat-inline">
                            <span>Rs={fmtVal(currentFit.parameters.Rs, 3)}Ω</span>
                            {currentFit.parameters.Rsei !== undefined && (
                              <span>Rsei={fmtVal(currentFit.parameters.Rsei, 3)}Ω</span>
                            )}
                            <span>Rct={fmtVal(currentFit.parameters.Rct, 3)}Ω</span>
                          </div>
                        ) : (
                          <p className="ecm-diag-note">该谱尚未拟合，可点击上方「批量拟合队列」或进入单谱拟合。</p>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB 3: DRT RELAXATION */}
          {subTab === 'drt' && (
            <div className="ecm-stack">
              <div ref={drtModeTabBarRef} className="ecm-segmented-tabs ecm-has-sliding-pill" role="tablist" aria-label="DRT 反演引擎选择">
                <SlidingIndicator metrics={drtModeIndicator} />
                <button
                  type="button"
                  role="tab"
                  data-tab-key="native"
                  aria-selected={drtMode === 'native'}
                  className={drtMode === 'native' ? 'is-active' : ''}
                  onClick={() => setDrtMode('native')}
                >
                  内置快速 DRT (免 MATLAB)
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="matlab"
                  aria-selected={drtMode === 'matlab'}
                  className={drtMode === 'matlab' ? 'is-active' : ''}
                  onClick={() => setDrtMode('matlab')}
                >
                  MATLAB DRTtools
                </button>
              </div>

              <div className="ecm-section-box">
                <label className="ecm-field">
                  <span>分析范围</span>
                  <select
                    className="ecm-select"
                    value={drtScope}
                    onChange={(e) => setDrtScope(e.target.value as 'selected' | 'all')}
                  >
                    <option value="selected">仅当前选中谱图</option>
                    <option value="all">队列全部谱图 ({spectra.length} 张对比)</option>
                  </select>
                </label>

                {drtMode === 'native' ? (
                  <>
                    <label className="ecm-check-row">
                      <input
                        type="checkbox"
                        checked={drtAutoLambda}
                        onChange={(e) => setDrtAutoLambda(e.target.checked)}
                      />
                      <span>使用离散 L-curve 最大曲率自动选择正则化参数 λ</span>
                    </label>
                    <CollapsibleSection open={!drtAutoLambda}>
                      <label className="ecm-field">
                        <span>手动正则化系数 λ</span>
                        <input
                          type="text"
                          className="ecm-input"
                          value={drtManualLambda}
                          onChange={(e) => setDrtManualLambda(e.target.value)}
                        />
                      </label>
                    </CollapsibleSection>
                    <label className="ecm-field">
                      <span>每十倍频时间常数网格密度 ({drtPpd} pts/dec)</span>
                      <input
                        type="range"
                        min={10}
                        max={25}
                        value={drtPpd}
                        onChange={(e) => setDrtPpd(Number(e.target.value))}
                      />
                    </label>
                    <div className="ecm-row-gap">
                      <button
                        type="button"
                        className="ecm-btn ecm-btn--primary ecm-btn--grow"
                        disabled={spectra.length === 0 || !!busyText}
                        onClick={handleRunNativeDrt}
                      >
                        <Sparkles size={15} />
                        反演计算 DRT
                      </button>
                      <button
                        type="button"
                        className="ecm-btn"
                        disabled={nativeDrtResults.length === 0}
                        onClick={handleExportNativeDrt}
                      >
                        <Download size={15} />
                        导出 XLSX
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <label className="ecm-field">
                      <span>MATLAB 可执行文件 (matlab.exe)</span>
                      <div className="ecm-row-gap">
                        <input
                          className="ecm-input"
                          value={matlabExe}
                          onChange={(e) => setMatlabExe(e.target.value)}
                          placeholder="C:\Program Files\MATLAB\...\bin\matlab.exe"
                        />
                        <button
                          type="button"
                          className="ecm-btn"
                          onClick={async () => {
                            const p = await pickExecutablePath();
                            if (p) setMatlabExe(p);
                          }}
                        >
                          浏览
                        </button>
                      </div>
                    </label>
                    <label className="ecm-field">
                      <span>DRTtools 脚本目录</span>
                      <div className="ecm-row-gap">
                        <input
                          className="ecm-input"
                          value={drttoolsDir}
                          onChange={(e) => setDrttoolsDir(e.target.value)}
                        />
                        <button
                          type="button"
                          className="ecm-btn"
                          onClick={async () => {
                            const p = await pickDirectoryPath();
                            if (p) setDrttoolsDir(p);
                          }}
                        >
                          浏览
                        </button>
                      </div>
                    </label>
                    <label className="ecm-field">
                      <span>结果输出目录</span>
                      <div className="ecm-row-gap">
                        <input
                          className="ecm-input"
                          value={matlabOutDir}
                          onChange={(e) => {
                            setMatlabOutDir(e.target.value);
                            setMatlabResult(null);
                          }}
                        />
                        <button
                          type="button"
                          className="ecm-btn"
                          onClick={async () => {
                            const p = await pickDirectoryPath();
                            if (p) {
                              setMatlabOutDir(p);
                              setMatlabResult(null);
                            }
                          }}
                        >
                          浏览
                        </button>
                      </div>
                    </label>
                    <div className="ecm-two-col">
                      <label className="ecm-field">
                        <span>计算方法</span>
                        <select
                          className="ecm-select"
                          value={matlabMethod}
                          onChange={(e) => setMatlabMethod(e.target.value)}
                        >
                          <option value="simple">标准法 (Tikhonov RBF)</option>
                          <option value="credit">贝叶斯置信区间</option>
                          <option value="bht">Bayesian Hilbert (BHT)</option>
                          <option value="peak">峰拟合分析</option>
                        </select>
                      </label>
                      <label className="ecm-field">
                        <span>电感处理</span>
                        <select
                          className="ecm-select"
                          value={matlabInductance}
                          onChange={(e) => setMatlabInductance(Number(e.target.value))}
                        >
                          <option value={1}>保留电感</option>
                          <option value={2}>忽略电感</option>
                          <option value={3}>去除高频电感</option>
                        </select>
                      </label>
                    </div>
                    <div className="ecm-two-col">
                      <label className="ecm-field">
                        <span>正则化 λ</span>
                        <input
                          className="ecm-input"
                          value={matlabLambda}
                          onChange={(e) => setMatlabLambda(e.target.value)}
                        />
                      </label>
                      <label className="ecm-field">
                        <span>FWHM Coeff</span>
                        <input
                          className="ecm-input"
                          value={matlabCoeff}
                          onChange={(e) => setMatlabCoeff(e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="ecm-field">
                      <span>积分分区断点 log₁₀τ (逗号分隔)</span>
                      <input
                        className="ecm-input"
                        value={matlabBreaks}
                        onChange={(e) => setMatlabBreaks(e.target.value)}
                      />
                    </label>
                    <div className="ecm-row-gap">
                      <button
                        type="button"
                        className="ecm-btn ecm-btn--primary ecm-btn--grow"
                        disabled={spectra.length === 0 || !!busyText}
                        onClick={handleRunMatlabDrt}
                      >
                        运行 MATLAB DRT
                      </button>
                      <button
                        type="button"
                        className="ecm-btn"
                        disabled={!matlabOutDir.trim()}
                        onClick={async () => {
                          const startedEpoch = projectEpochRef.current;
                          const breaks = matlabBreaks
                            .split(',')
                            .map((s) => Number(s.trim()))
                            .filter(Number.isFinite);
                          const targetDrtDir = matlabResult?.output_dir || matlabOutDir;
                          const res = await exportDrtDirectoryWorkbook(
                            targetDrtDir,
                            'logtau',
                            breaks,
                            () => projectEpochRef.current === startedEpoch,
                          );
                          if (projectEpochRef.current !== startedEpoch) return;
                          if (res) onNotify(res, 'ok');
                        }}
                      >
                        重导三表
                      </button>
                    </div>
                  </>
                )}
              </div>

              {drtMode === 'native' && nativeDrtResults.length > 0 && (
                <div className="ecm-section-box">
                  <div className="ecm-section-head">
                    <strong>内置 DRT 计算结果</strong>
                    <span className="ecm-mini-pill is-ok">{nativeDrtResults.length} 条曲线</span>
                  </div>
                  <p className="ecm-diag-note">
                    多谱弛豫分布曲线与特征峰积分表已在中央大画布全宽展示，可直接导出 Excel 工作簿，并在「批量与趋势」统一导出 Origin 工程 (.opju)。
                  </p>
                </div>
              )}

              {drtMode === 'matlab' && matlabResult && (
                <div className="ecm-section-box">
                  <strong>MATLAB 执行输出 (返回码 {matlabResult.return_code ?? 'N/A'})</strong>
                  {matlabResult.workbook_path && (
                    <div className="ecm-status-text--ok" style={{ fontSize: 12, marginTop: 4 }}>
                      已自动生成三表汇总工作簿: {matlabResult.workbook_path}
                    </div>
                  )}
                  <pre className="ecm-log-pre">
                    {(matlabResult.stdout || '') + '\n' + (matlabResult.stderr || '')}
                  </pre>
                </div>
              )}
            </div>
          )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

export default EisWorkbench;

