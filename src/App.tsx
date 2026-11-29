import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  FolderOpen,
  GitCompareArrows,
  Info,
  Layers,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Save,
  Sun,
  Upload,
  Waves,
  X,
} from 'lucide-react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { APP_VERSION } from './app/buildInfo';
import {
  SlidingIndicator,
  usePresence,
  useSlidingIndicator,
} from './components/ui/motionPrimitives';
import {
  classifyFileHeader,
  classifyNativePaths,
  fitBatchSpectra,
  isTauriRuntime,
  loadCcFromFiles,
  loadCcFromPaths,
  parseEisBytes,
  parseEisFilePath,
  readNativeFileBytes,
  saveBlobWithNativeDialog,
} from './eis/bridge';
import { buildOperandoDemoBundle } from './eis/metadata';
import {
  defaultBatchConfig,
  defaultSpectrumSettings,
  mergeSafeFitResults,
  mergeUniqueSpectra,
  normalizeIndices,
  serializeSpectrumSettings,
  spectrumContentSignature,
  spectrumKey,
} from './eis/spectrumState';
import type {
  CCCurve,
  EisBatchConfig,
  EisSpectrumSettings,
  FitOutcome,
  LinKkResult,
  SpectrumData,
} from './eis/types';
import {
  UNIFIED_PROJECT_SCHEMA,
  isUnifiedProjectFileName,
  packUnifiedWorkbenchProject,
  unpackUnifiedWorkbenchProject,
} from './eis/unifiedProject';
import {
  PLOT_SURFACE_PINNED_STORAGE_KEY,
  PLOT_SURFACE_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
  getSystemPrefersLight,
  loadSavedPlotSurface,
  loadSavedPlotSurfacePinned,
  loadSavedThemeMode,
  resolveThemeMode,
  type PlotSurfaceMode,
  type ThemeMode,
} from './theme';
import type { PulseCrossModalPayload } from './workspaces/CrossModalWorkbench';
import type {
  PulseFileBatchHandoff,
  PulseProjectBridge,
  PulseProjectHandoff,
} from './workspaces/PulseWorkbench';

const EisWorkbench = lazy(() => import('./workspaces/EisWorkbench'));
const PulseWorkbench = lazy(() => import('./workspaces/PulseWorkbench'));
const CcWorkbench = lazy(() => import('./workspaces/CcWorkbench'));
const CrossModalWorkbench = lazy(() => import('./workspaces/CrossModalWorkbench'));

type MainModule = 'eis' | 'pulse' | 'cc' | 'cross';

const LAST_MODULE_STORAGE_KEY = 'ecm.lastModule';
const RAIL_COLLAPSED_STORAGE_KEY = 'ecm.railCollapsed.v1';
const VALID_MODULES: ReadonlySet<MainModule> = new Set(['eis', 'pulse', 'cc', 'cross']);

function loadSavedLastModule(): MainModule {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'eis';
    const raw = window.localStorage.getItem(LAST_MODULE_STORAGE_KEY) as MainModule | null;
    if (raw && VALID_MODULES.has(raw)) return raw;
  } catch {
    // Ignore storage unavailability in headless tests
  }
  return 'eis';
}

function loadSavedRailCollapsed(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(RAIL_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export interface NotifyOptions {
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

interface ToastNotice {
  id: number;
  text: string;
  tone: 'info' | 'ok' | 'warn' | 'err';
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

interface EcmSessionSnapshotV1 {
  kind: 'electrochemmaster_session_v1';
  savedAtIso: string;
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  ccCurves: CCCurve[];
}

function WorkspaceSkeleton() {
  return (
    <div className="ecm-skeleton-wrap" aria-busy="true">
      <div className="ecm-skeleton-bar" />
      <div className="ecm-skeleton-grid">
        <div className="ecm-skeleton-card" />
        <div className="ecm-skeleton-card ecm-skeleton-card--tall" />
      </div>
    </div>
  );
}

export default function App() {
  const [activeModule, setActiveModule] = useState<MainModule>(() => loadSavedLastModule());
  const [mountedModules, setMountedModules] = useState<Set<MainModule>>(
    () => new Set([loadSavedLastModule()]),
  );
  const [isRailCollapsed, setIsRailCollapsed] = useState<boolean>(() => loadSavedRailCollapsed());
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadSavedThemeMode());
  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() => getSystemPrefersLight());
  const resolvedTheme = resolveThemeMode(themeMode, systemPrefersLight);
  const [plotSurfacePinned, setPlotSurfacePinned] = useState<boolean>(() =>
    loadSavedPlotSurfacePinned(),
  );
  const [plotSurface, setPlotSurface] = useState<PlotSurfaceMode>(() =>
    loadSavedPlotSurface(resolveThemeMode(loadSavedThemeMode(), getSystemPrefersLight())),
  );
  const [isGlobalDragging, setIsGlobalDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const [projectEpoch, setProjectEpoch] = useState(0);
  const projectEpochRef = useRef(0);
  const unifiedRestoreSeqRef = useRef(0);
  const navOpSeqRef = useRef(0);
  const latestProjectSwitchSeqRef = useRef(0);
  const advanceProjectEpoch = useCallback(() => {
    const nextEpoch = projectEpochRef.current + 1;
    projectEpochRef.current = nextEpoch;
    setProjectEpoch(nextEpoch);
    return nextEpoch;
  }, []);

  // Shared top-level state for EIS, CC & Cross-Modal Telemetry
  const [eisSpectra, setEisSpectra] = useState<SpectrumData[]>([]);
  const eisSpectraRef = useRef(eisSpectra);
  eisSpectraRef.current = eisSpectra;
  const [eisFitsByKey, setEisFitsByKey] = useState<Record<string, FitOutcome>>({});
  const eisFitsByKeyRef = useRef(eisFitsByKey);
  eisFitsByKeyRef.current = eisFitsByKey;
  const [eisSettingsByKey, setEisSettingsByKey] = useState<Record<string, EisSpectrumSettings>>({});
  const eisSettingsByKeyRef = useRef(eisSettingsByKey);
  eisSettingsByKeyRef.current = eisSettingsByKey;
  const [eisDirtyByKey, setEisDirtyByKey] = useState<Record<string, boolean>>({});
  const eisDirtyByKeyRef = useRef(eisDirtyByKey);
  eisDirtyByKeyRef.current = eisDirtyByKey;
  const [eisBatchConfig, setEisBatchConfig] = useState<EisBatchConfig>(() => defaultBatchConfig());
  const [eisLinKkByKey, setEisLinKkByKey] = useState<Record<string, LinKkResult>>({});
  const [eisAutoFitBatch, setEisAutoFitBatch] = useState<{ token: number; keys: string[] } | null>(
    null,
  );
  const [ccCurves, setCcCurves] = useState<CCCurve[]>([]);
  const [ccCurrentMaInput, setCcCurrentMaInput] = useState('');
  const [ccActiveMassMgInput, setCcActiveMassMgInput] = useState('');
  const [voltageOverrides, setVoltageOverrides] = useState<Record<string, string>>({});
  const [tempOverrides, setTempOverrides] = useState<Record<string, string>>({});
  const [pulseStats, setPulseStats] = useState({ total: 0, gitt: 0, dcr: 0 });
  const [pulsePayload, setPulsePayload] = useState<PulseCrossModalPayload>({
    gittSeries: [],
    dcrRows: [],
  });

  // Tokenized, epoch-stamped external handoff queues into PulseWorkbench
  const handoffSeqRef = useRef(1);
  const [incomingPulseBatches, setIncomingPulseBatches] = useState<PulseFileBatchHandoff[]>([]);
  const [incomingProjectHandoffs, setIncomingProjectHandoffs] = useState<PulseProjectHandoff[]>([]);
  const pulseBridgeRef = useRef<PulseProjectBridge | null>(null);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [toastHovered, setToastHovered] = useState(false);
  const toastIdRef = useRef(1);
  const lastToastRef = useRef<ToastNotice | null>(null);
  if (toast) lastToastRef.current = toast;
  const renderedToast = toast ?? lastToastRef.current;
  const toastPresence = usePresence(Boolean(toast), 160);
  const dropPresence = usePresence(isGlobalDragging, 130);

  const [isSavingProject, setIsSavingProject] = useState(false);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const railNavRef = useRef<HTMLDivElement | null>(null);
  const themeSwitchRef = useRef<HTMLDivElement | null>(null);

  const railIndicator = useSlidingIndicator(railNavRef, activeModule, [
    isRailCollapsed,
    eisSpectra.length,
    pulseStats.total,
    ccCurves.length,
  ]);
  const themeIndicator = useSlidingIndicator(themeSwitchRef, themeMode, [isRailCollapsed]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setSystemPrefersLight(mq.matches);
    onChange();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (!plotSurfacePinned) {
      setPlotSurface(resolvedTheme === 'light' ? 'paper' : 'instrument');
    }
  }, [resolvedTheme, plotSurfacePinned]);

  useEffect(() => {
    if (!isSavingProject) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isSavingProject]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = resolvedTheme;
      document.documentElement.dataset.plotSurface = plotSurface;
      document.documentElement.style.colorScheme = resolvedTheme;
    }
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(THEME_MODE_STORAGE_KEY, themeMode);
        window.localStorage.setItem(PLOT_SURFACE_STORAGE_KEY, plotSurface);
        window.localStorage.setItem(PLOT_SURFACE_PINNED_STORAGE_KEY, String(plotSurfacePinned));
      }
    } catch {
      // Ignore storage failures
    }
  }, [resolvedTheme, themeMode, plotSurface, plotSurfacePinned]);

  useEffect(() => {
    if (!toast || toast.tone === 'err' || toastHovered) return undefined;
    const durationMs =
      toast.durationMs ?? (toast.actionLabel ? 6200 : toast.tone === 'warn' ? 7000 : 4200);
    const timer = window.setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [toast, toastHovered]);

  const toggleRailCollapsed = useCallback(() => {
    setIsRailCollapsed((prev) => {
      const next = !prev;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(RAIL_COLLAPSED_STORAGE_KEY, String(next));
        }
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  }, []);

  const togglePlotSurface = useCallback(() => {
    setPlotSurfacePinned(true);
    setPlotSurface((prev) => (prev === 'instrument' ? 'paper' : 'instrument'));
  }, []);

  const cycleThemeMode = useCallback(() => {
    setThemeMode((prev) => (prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system'));
  }, []);

  const switchModule = useCallback((next: MainModule) => {
    setMountedModules((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
    setActiveModule(next);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(LAST_MODULE_STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage failures
    }
  }, []);

  const notify = useCallback(
    (text: string, tone: ToastNotice['tone'] = 'info', options?: NotifyOptions) => {
      toastIdRef.current += 1;
      setToast({
        id: toastIdRef.current,
        text,
        tone,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
        durationMs: options?.durationMs,
      });
    },
    [],
  );

  const restoreUnifiedProjectBlob = useCallback(
    async (blob: Blob, fileName: string, callerOpSeq?: number) => {
      const opSeq = callerOpSeq ?? ++navOpSeqRef.current;
      latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, opSeq);
      const restoreSeq = ++unifiedRestoreSeqRef.current;
      const { workbench, pulseArchiveBlob, recoveryWarning } =
        await unpackUnifiedWorkbenchProject(blob);
      if (restoreSeq !== unifiedRestoreSeqRef.current || opSeq < latestProjectSwitchSeqRef.current) {
        return;
      }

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

      const nextEpoch = advanceProjectEpoch();
      setEisAutoFitBatch(null);
      setEisSpectra(workbench.eisSpectra);
      setEisFitsByKey(workbench.eisFitsByKey);
      setEisSettingsByKey(restoredSettings);
      setEisDirtyByKey(workbench.eisDirtyByKey ?? {});
      setEisBatchConfig(workbench.eisBatchConfig ?? defaultBatchConfig());
      setEisLinKkByKey(workbench.eisLinKkByKey ?? {});
      setCcCurves(workbench.ccCurves);
      setCcCurrentMaInput(workbench.ccParams?.currentMaInput ?? '');
      setCcActiveMassMgInput(workbench.ccParams?.activeMassMgInput ?? '');
      setVoltageOverrides(workbench.voltageOverrides);
      setTempOverrides(workbench.tempOverrides);

      // Always wipe prior project pulse state and pending handoff queues before queueing B
      pulseBridgeRef.current?.resetProject();
      setIncomingPulseBatches([]);
      setPulseStats({ total: 0, gitt: 0, dcr: 0 });
      setPulsePayload({ gittSeries: [], dcrRows: [] });

      const toMount: MainModule[] = ['eis', 'cc', 'cross'];
      if (pulseArchiveBlob !== null) {
        toMount.push('pulse');
        const handoffId = handoffSeqRef.current++;
        setIncomingProjectHandoffs([
          {
            id: handoffId,
            epoch: nextEpoch,
            file: new File([pulseArchiveBlob], 'restored-pulse.pulselab'),
          },
        ]);
      } else {
        setIncomingProjectHandoffs([]);
      }
      setMountedModules((prev) => new Set([...prev, ...toMount]));

      const target: MainModule =
        workbench.eisSpectra.length > 0
          ? 'eis'
          : pulseArchiveBlob !== null
            ? 'pulse'
            : workbench.ccCurves.length > 0
              ? 'cc'
              : 'eis';
      switchModule(target);
      if (recoveryWarning) {
        notify(
          `已抢救恢复工程 ${fileName}：EIS ${workbench.eisSpectra.length} 张 · CC ${workbench.ccCurves.length} 条。${recoveryWarning}`,
          'warn',
        );
      } else {
        notify(
          `已恢复一体化工程 ${fileName}：EIS ${workbench.eisSpectra.length} 张 · CC ${workbench.ccCurves.length} 条${
            pulseArchiveBlob !== null ? ' · 含脉冲动力学数据集' : ''
          }`,
          'ok',
        );
      }
    },
    [notify, switchModule],
  );

  const handleLoadDemo = useCallback(async () => {
    const demo = buildOperandoDemoBundle();
    const demoSettings: Record<string, EisSpectrumSettings> = {};
    for (const sp of demo.spectra) {
      demoSettings[spectrumKey(sp)] = {
        ...defaultSpectrumSettings(),
        modelKey: 'zview_double_rq_qrwo',
      };
    }
    const opSeq = ++navOpSeqRef.current;
    latestProjectSwitchSeqRef.current = opSeq;
    unifiedRestoreSeqRef.current += 1;
    const demoEpoch = advanceProjectEpoch();
    setEisAutoFitBatch(null);
    setEisSpectra(demo.spectra);
    setEisFitsByKey({});
    setEisSettingsByKey(demoSettings);
    setEisDirtyByKey({});
    setEisLinKkByKey({});
    setCcCurves(demo.ccCurves);
    setCcCurrentMaInput('');
    setCcActiveMassMgInput('');
    setMountedModules((prev) => new Set([...prev, 'eis', 'cc', 'cross']));
    switchModule('eis');

    if (isTauriRuntime()) {
      const submittedSignatures: Record<string, string> = {};
      const submittedContentSignatures: Record<string, string> = {};
      for (const sp of demo.spectra) {
        const k = spectrumKey(sp);
        submittedSignatures[k] = serializeSpectrumSettings(demoSettings[k]);
        submittedContentSignatures[k] = spectrumContentSignature(sp);
      }
      try {
        const batch = await fitBatchSpectra(demo.spectra, 'zview_double_rq_qrwo');
        if (
          projectEpochRef.current !== demoEpoch ||
          opSeq < latestProjectSwitchSeqRef.current
        ) {
          return;
        }
        const activeKeys = new Set(eisSpectraRef.current.map(spectrumKey));
        const currentSpectraByKey = Object.fromEntries(
          eisSpectraRef.current.map((s) => [spectrumKey(s), s]),
        );
        const incoming = batch.items
          .map((it, idx) => ({
            key: demo.spectra[idx] ? spectrumKey(demo.spectra[idx]) : '',
            fit: it.fit,
            error: it.error,
            clearDirtyToFalse: false,
          }))
          .filter((it) => it.key !== '');
        const merged = mergeSafeFitResults({
          activeKeys,
          currentFits: eisFitsByKeyRef.current,
          currentDirty: eisDirtyByKeyRef.current,
          currentErrors: {},
          currentSettingsByKey: eisSettingsByKeyRef.current,
          submittedSignatures,
          submittedContentSignatures,
          currentSpectraByKey,
          preserveExistingFits: true,
          incoming,
        });
        setEisFitsByKey(merged.nextFits);
        setEisDirtyByKey(merged.nextDirty);
        notify('已加载 5 阶段原位双弧 EIS + 4 分段 CC 演示数据并完成全谱拟合', 'ok');
        return;
      } catch {
        // Fall through to raw load
      }
    }
    if (projectEpochRef.current !== demoEpoch || opSeq < latestProjectSwitchSeqRef.current) {
      return;
    }
    notify('已加载 5 阶段原位双弧 EIS + 4 分段 CC 演示数据集', 'ok');
  }, [advanceProjectEpoch, notify, switchModule]);

  const hasAnyWorkbenchData =
    eisSpectra.length > 0 ||
    ccCurves.length > 0 ||
    pulseStats.total > 0 ||
    (pulseBridgeRef.current?.hasDatasets() ?? false);

  const handleSaveUnifiedProject = useCallback(async () => {
    if (isSavingProject) return;
    const hasPulse = pulseBridgeRef.current?.hasDatasets() ?? false;
    if (eisSpectra.length === 0 && ccCurves.length === 0 && !hasPulse) {
      notify('当前尚无 EIS、GITT/DCR 或 CC 实验数据可保存', 'warn');
      return;
    }
    const saveEpoch = projectEpochRef.current;
    const saveSwitchSeq = latestProjectSwitchSeqRef.current;
    const canContinueSave = () =>
      projectEpochRef.current === saveEpoch && latestProjectSwitchSeqRef.current === saveSwitchSeq;

    setIsSavingProject(true);
    notify('正在压缩打包工程文件，请稍候…', 'info');
    try {
      const legacyExcluded: Record<string, number[]> = {};
      for (const [k, s] of Object.entries(eisSettingsByKey)) {
        if (s.excludedIndices.length > 0) {
          legacyExcluded[k] = s.excludedIndices;
        }
      }
      const pulseBlob = hasPulse ? await pulseBridgeRef.current!.exportArchiveBlob() : null;
      if (!canContinueSave()) return;
      const archiveBlob = await packUnifiedWorkbenchProject(
        {
          kind: UNIFIED_PROJECT_SCHEMA,
          version: APP_VERSION,
          savedAtIso: new Date().toISOString(),
          eisSpectra,
          eisFitsByKey,
          eisExcludedByKey: legacyExcluded,
          eisSettingsByKey,
          eisDirtyByKey,
          eisBatchConfig,
          eisLinKkByKey,
          ccCurves,
          ccParams: {
            currentMaInput: ccCurrentMaInput,
            activeMassMgInput: ccActiveMassMgInput,
          },
          voltageOverrides,
          tempOverrides,
        },
        pulseBlob,
      );
      if (!canContinueSave()) return;
      const defaultName = `electrochem-project-${new Date().toISOString().slice(0, 10)}.ecproject`;
      const savedPath = await saveBlobWithNativeDialog(
        defaultName,
        archiveBlob,
        'ElectrochemMaster Unified Project',
        undefined,
        (written, total) => {
          if (!canContinueSave()) return;
          if (total > 4 * 1024 * 1024 && written < total) {
            const pct = Math.min(99, Math.round((written / total) * 100));
            notify(`正在写入工程文件 (${pct}%)…`, 'info');
          }
        },
        canContinueSave,
      );
      if (!canContinueSave()) return;
      if (savedPath) {
        notify(
          `已保存一体化工程: ${savedPath}（EIS ${eisSpectra.length} · CC ${ccCurves.length}${
            pulseBlob ? ` · 脉冲数据集 ${pulseStats.total}` : ''
          }）`,
          'ok',
        );
      } else {
        setToast(null);
      }
    } catch (err) {
      if (canContinueSave()) {
        notify(`保存工程失败: ${String(err)}`, 'err');
      }
    } finally {
      setIsSavingProject(false);
    }
  }, [
    isSavingProject,
    eisSpectra,
    eisFitsByKey,
    eisSettingsByKey,
    eisDirtyByKey,
    eisBatchConfig,
    eisLinKkByKey,
    ccCurves,
    ccCurrentMaInput,
    ccActiveMassMgInput,
    voltageOverrides,
    tempOverrides,
    pulseStats.total,
    notify,
  ]);

  const applyLegacyJsonSession = useCallback(
    (parsedJson: Partial<EcmSessionSnapshotV1>, callerOpSeq?: number) => {
      const opSeq = callerOpSeq ?? ++navOpSeqRef.current;
      if (opSeq < latestProjectSwitchSeqRef.current) return;
      latestProjectSwitchSeqRef.current = opSeq;
      unifiedRestoreSeqRef.current += 1;
      advanceProjectEpoch();
      setEisAutoFitBatch(null);
      setEisSpectra(parsedJson.eisSpectra ?? []);
      setEisFitsByKey(parsedJson.eisFitsByKey ?? {});
      setEisSettingsByKey({});
      setEisDirtyByKey({});
      setEisLinKkByKey({});
      setCcCurves(parsedJson.ccCurves ?? []);
      setCcCurrentMaInput('');
      setCcActiveMassMgInput('');
      setIncomingPulseBatches([]);
      setIncomingProjectHandoffs([]);
      pulseBridgeRef.current?.resetProject();
      setPulseStats({ total: 0, gitt: 0, dcr: 0 });
      setPulsePayload({ gittSeries: [], dcrRows: [] });
      setMountedModules((prev) => new Set([...prev, 'eis', 'cc', 'cross']));
      switchModule((parsedJson.eisSpectra?.length ?? 0) > 0 ? 'eis' : 'cc');
      notify(
        `已恢复工作台旧版会话：EIS ${parsedJson.eisSpectra?.length ?? 0} 张 · CC ${parsedJson.ccCurves?.length ?? 0} 条`,
        'ok',
      );
    },
    [advanceProjectEpoch, notify, switchModule],
  );

  const routeNativePaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const myOpSeq = ++navOpSeqRef.current;
      const startEpoch = projectEpochRef.current;
      if (paths.some((p) => isUnifiedProjectFileName(p.replace(/^.*[\\/]/, '')))) {
        latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
      }
      const isStaleProjectSwitch = () => myOpSeq < latestProjectSwitchSeqRef.current;
      const isStaleDataImport = () =>
        projectEpochRef.current !== startEpoch || myOpSeq < latestProjectSwitchSeqRef.current;

      try {
        const classified = await classifyNativePaths(paths);
        if (isStaleProjectSwitch()) return;
        const eisPaths: string[] = [];
        const ccPaths: string[] = [];
        const pulseFiles: File[] = [];
        let projectFile: File | null = null;
        const unsupported: string[] = [];

        for (const item of classified) {
          if (isUnifiedProjectFileName(item.name)) {
            latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
            const raw = await readNativeFileBytes(item.path);
            if (isStaleProjectSwitch()) return;
            await restoreUnifiedProjectBlob(new Blob([raw as BlobPart]), item.name, myOpSeq);
            return;
          }

          if (item.name.toLowerCase().endsWith('.json')) {
            try {
              const raw = await readNativeFileBytes(item.path);
              if (isStaleProjectSwitch()) return;
              const parsedJson = JSON.parse(
                new TextDecoder().decode(raw),
              ) as Partial<EcmSessionSnapshotV1>;
              if (parsedJson.kind === 'electrochemmaster_session_v1') {
                applyLegacyJsonSession(parsedJson, myOpSeq);
                return;
              }
            } catch {
              // Not an ecmaster JSON snapshot, continue
            }
          }

          if (isStaleDataImport()) return;

          if (item.domain === 'eis') {
            eisPaths.push(item.path);
          } else if (item.domain === 'cc') {
            ccPaths.push(item.path);
          } else if (item.domain === 'pulse') {
            const raw = await readNativeFileBytes(item.path);
            if (isStaleDataImport()) return;
            pulseFiles.push(new File([raw as BlobPart], item.name));
          } else if (item.domain === 'project') {
            const raw = await readNativeFileBytes(item.path);
            if (isStaleDataImport()) return;
            projectFile = new File([raw as BlobPart], item.name);
          } else {
            unsupported.push(item.name);
          }
        }

        if (isStaleDataImport()) return;

        const summaryParts: string[] = [];
        let targetModule: MainModule | null = null;

        if (eisPaths.length > 0) {
          const parsed: SpectrumData[] = [];
          for (const p of eisPaths) {
            try {
              const sp = await parseEisFilePath(p);
              if (isStaleDataImport()) return;
              parsed.push(sp);
            } catch (err) {
              if (isStaleDataImport()) return;
              unsupported.push(`${p.replace(/^.*[\\/]/, '')} (${String(err)})`);
            }
          }
          if (isStaleDataImport()) return;
          if (parsed.length > 0) {
            const existingKeys = new Set(eisSpectraRef.current.map(spectrumKey));
            const mergedPreview = mergeUniqueSpectra(eisSpectraRef.current, parsed);
            const addedKeys = mergedPreview.next
              .map(spectrumKey)
              .filter((key) => !existingKeys.has(key));
            setEisSpectra((prev) => mergeUniqueSpectra(prev, parsed).next);
            if (addedKeys.length > 0) {
              const dropStaleKeys = <T,>(prev: Record<string, T>) => {
                const next = { ...prev };
                for (const key of addedKeys) delete next[key];
                return next;
              };
              setEisFitsByKey(dropStaleKeys);
              setEisDirtyByKey(dropStaleKeys);
              setEisLinKkByKey(dropStaleKeys);
            }
            if (isTauriRuntime()) {
              setEisAutoFitBatch({
                token: Date.now(),
                keys: addedKeys.length > 0 ? addedKeys : parsed.map(spectrumKey),
              });
            }
            summaryParts.push(`EIS 阻抗谱 ${parsed.length} 个`);
            targetModule = 'eis';
          }
        }

        if (ccPaths.length > 0) {
          try {
            const merged = await loadCcFromPaths(ccPaths);
            if (isStaleDataImport()) return;
            setCcCurves(merged);
            summaryParts.push(`CC 拼接曲线 ${merged.length} 条`);
            targetModule = targetModule ?? 'cc';
          } catch (err) {
            if (isStaleDataImport()) return;
            unsupported.push(`CC 解析: ${String(err)}`);
          }
        }

        if (isStaleDataImport()) return;

        if (pulseFiles.length > 0) {
          const handoffId = handoffSeqRef.current++;
          setMountedModules((prev) => new Set([...prev, 'pulse']));
          setIncomingPulseBatches((prev) => [
            ...prev,
            { id: handoffId, epoch: startEpoch, files: pulseFiles },
          ]);
          summaryParts.push(`GITT/DCR 脉冲数据 ${pulseFiles.length} 个`);
          targetModule = targetModule ?? 'pulse';
        }

        if (projectFile) {
          const handoffId = handoffSeqRef.current++;
          setMountedModules((prev) => new Set([...prev, 'pulse']));
          setIncomingProjectHandoffs((prev) => [
            ...prev,
            { id: handoffId, epoch: startEpoch, file: projectFile },
          ]);
          summaryParts.push(`项目归档 ${projectFile.name}`);
          targetModule = 'pulse';
        }

        if (targetModule) {
          switchModule(targetModule);
          notify(
            `已按文件类型导入：${summaryParts.join(' · ')}${
              unsupported.length ? `（跳过: ${unsupported.join(', ')}）` : ''
            }`,
            unsupported.length ? 'warn' : 'ok',
          );
        } else if (unsupported.length > 0) {
          notify(`未能识别所选文件格式: ${unsupported.join(', ')}`, 'warn');
        }
      } catch (err) {
        if (!isStaleProjectSwitch() && !isStaleDataImport()) {
          notify(`文件导入失败: ${String(err)}`, 'err');
        }
      }
    },
    [applyLegacyJsonSession, notify, restoreUnifiedProjectBlob, switchModule],
  );

  const triggerOpenProject = useCallback(() => {
    projectInputRef.current?.click();
  }, []);

  // Global keyboard shortcuts (Ctrl+1..4 for modules, Ctrl+B for rail toggle, Ctrl+S to save project)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveUnifiedProject();
        return;
      }
      if (isEditable) return;

      if (e.key === '1') {
        e.preventDefault();
        switchModule('eis');
      } else if (e.key === '2') {
        e.preventDefault();
        switchModule('pulse');
      } else if (e.key === '3') {
        e.preventDefault();
        switchModule('cc');
      } else if (e.key === '4') {
        e.preventDefault();
        switchModule('cross');
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleRailCollapsed();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [switchModule, toggleRailCollapsed, handleSaveUnifiedProject]);

  // Native Tauri OS file drag-and-drop routing by file type
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const payload = event.payload;
        if (payload.type === 'enter' || payload.type === 'over') {
          setIsGlobalDragging(true);
        } else if (payload.type === 'leave') {
          setIsGlobalDragging(false);
        } else if (payload.type === 'drop') {
          setIsGlobalDragging(false);
          if (payload.paths.length > 0) {
            void routeNativePaths(payload.paths);
          }
        }
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {
        // Ignore if webview drag-drop listener is unavailable in test environment
      });
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, [routeNativePaths]);

  const routeDroppedFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const myOpSeq = ++navOpSeqRef.current;
      const startEpoch = projectEpochRef.current;
      if (files.some((f) => isUnifiedProjectFileName(f.name))) {
        latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
      }
      const isStaleProjectSwitch = () => myOpSeq < latestProjectSwitchSeqRef.current;
      const isStaleDataImport = () =>
        projectEpochRef.current !== startEpoch || myOpSeq < latestProjectSwitchSeqRef.current;

      const eisCandidates: Array<{ name: string; bytes: Uint8Array }> = [];
      const ccCandidates: Array<{ name: string; bytes: Uint8Array }> = [];
      const pulseCandidates: File[] = [];
      let projectCandidate: File | null = null;
      const unsupported: string[] = [];

      for (const f of files) {
        if (isUnifiedProjectFileName(f.name)) {
          latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
          try {
            await restoreUnifiedProjectBlob(f, f.name, myOpSeq);
            return;
          } catch (err) {
            if (!isStaleProjectSwitch()) {
              notify(`恢复一体化工程失败: ${String(err)}`, 'err');
            }
            return;
          }
        }

        const buf = new Uint8Array(await f.arrayBuffer());
        if (isStaleProjectSwitch()) return;
        if (f.name.toLowerCase().endsWith('.json')) {
          try {
            const parsedJson = JSON.parse(
              new TextDecoder().decode(buf),
            ) as Partial<EcmSessionSnapshotV1>;
            if (parsedJson.kind === 'electrochemmaster_session_v1') {
              applyLegacyJsonSession(parsedJson, myOpSeq);
              return;
            }
          } catch {
            // Not an ecmaster JSON snapshot, continue normal classification
          }
        }

        if (isStaleDataImport()) return;

        const domain = classifyFileHeader(f.name, buf.subarray(0, 65536));
        if (domain === 'eis') {
          eisCandidates.push({ name: f.name, bytes: buf });
        } else if (domain === 'cc') {
          ccCandidates.push({ name: f.name, bytes: buf });
        } else if (domain === 'pulse') {
          pulseCandidates.push(f);
        } else if (domain === 'project') {
          projectCandidate = f;
        } else {
          unsupported.push(f.name);
        }
      }

      if (isStaleDataImport()) return;

      const summaryParts: string[] = [];
      let targetModule: MainModule | null = null;

      if (eisCandidates.length > 0) {
        const parsed: SpectrumData[] = [];
        for (const item of eisCandidates) {
          try {
            const sp = await parseEisBytes(item.name, item.bytes);
            if (isStaleDataImport()) return;
            parsed.push(sp);
          } catch (err) {
            if (isStaleDataImport()) return;
            unsupported.push(`${item.name} (${String(err)})`);
          }
        }
        if (isStaleDataImport()) return;
        if (parsed.length > 0) {
          const existingKeys = new Set(eisSpectraRef.current.map(spectrumKey));
          const mergedPreview = mergeUniqueSpectra(eisSpectraRef.current, parsed);
          const addedKeys = mergedPreview.next
            .map(spectrumKey)
            .filter((key) => !existingKeys.has(key));
          setEisSpectra((prev) => mergeUniqueSpectra(prev, parsed).next);
          if (addedKeys.length > 0) {
            const dropStaleKeys = <T,>(prev: Record<string, T>) => {
              const next = { ...prev };
              for (const key of addedKeys) delete next[key];
              return next;
            };
            setEisFitsByKey(dropStaleKeys);
            setEisDirtyByKey(dropStaleKeys);
            setEisLinKkByKey(dropStaleKeys);
          }
          if (isTauriRuntime()) {
            setEisAutoFitBatch({
              token: Date.now(),
              keys: addedKeys.length > 0 ? addedKeys : parsed.map(spectrumKey),
            });
          }
          summaryParts.push(`EIS 阻抗谱 ${parsed.length} 个`);
          targetModule = 'eis';
        }
      }

      if (ccCandidates.length > 0) {
        try {
          const merged = await loadCcFromFiles(ccCandidates);
          if (isStaleDataImport()) return;
          setCcCurves(merged);
          summaryParts.push(`CC 拼接曲线 ${merged.length} 条`);
          targetModule = targetModule ?? 'cc';
        } catch (err) {
          if (isStaleDataImport()) return;
          unsupported.push(`CC 解析: ${String(err)}`);
        }
      }

      if (isStaleDataImport()) return;

      if (pulseCandidates.length > 0) {
        const handoffId = handoffSeqRef.current++;
        setMountedModules((prev) => new Set([...prev, 'pulse']));
        setIncomingPulseBatches((prev) => [
          ...prev,
          { id: handoffId, epoch: startEpoch, files: pulseCandidates },
        ]);
        summaryParts.push(`GITT/DCR 脉冲数据 ${pulseCandidates.length} 个`);
        targetModule = targetModule ?? 'pulse';
      }

      if (projectCandidate) {
        const handoffId = handoffSeqRef.current++;
        setMountedModules((prev) => new Set([...prev, 'pulse']));
        setIncomingProjectHandoffs((prev) => [
          ...prev,
          { id: handoffId, epoch: startEpoch, file: projectCandidate },
        ]);
        summaryParts.push(`项目归档 ${projectCandidate.name}`);
        targetModule = 'pulse';
      }

      if (targetModule) {
        switchModule(targetModule);
        notify(
          `已按文件类型导入：${summaryParts.join(' · ')}${
            unsupported.length ? `（跳过: ${unsupported.join(', ')}）` : ''
          }`,
          unsupported.length ? 'warn' : 'ok',
        );
      } else if (unsupported.length > 0) {
        notify(`未能识别所选文件格式: ${unsupported.join(', ')}`, 'warn');
      }
    },
    [applyLegacyJsonSession, notify, restoreUnifiedProjectBlob, switchModule],
  );

  // Browser window file drag-and-drop overlay & fallback routing
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current += 1;
      setIsGlobalDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setIsGlobalDragging(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0 || e.relatedTarget === null) {
        dragDepthRef.current = 0;
        setIsGlobalDragging(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
      if (e.defaultPrevented) return;
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        e.preventDefault();
        void routeDroppedFiles(files);
      }
    };

    const onWindowBlur = () => {
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [routeDroppedFiles]);

  const readyModalCount =
    (eisSpectra.length > 0 ? 1 : 0) +
    (pulseStats.total > 0 || pulsePayload.gittSeries.length > 0 || pulsePayload.dcrRows.length > 0
      ? 1
      : 0) +
    (ccCurves.length > 0 ? 1 : 0);

  return (
    <div className={`ecm-app-shell ${isRailCollapsed ? 'is-rail-collapsed' : ''}`}>
      <a className="skip-link" href="#ecm-main-stage">
        跳到主工作区
      </a>

      <input
        ref={projectInputRef}
        type="file"
        accept=".ecproject,.pulselab,.ecmaster,.gittdcr,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) void routeDroppedFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* LEFT PRIMARY NAVIGATION RAIL */}
      <nav className={`ecm-rail ${isRailCollapsed ? 'is-collapsed' : ''}`} aria-label="电化学工作台主导航">
        <div className="ecm-rail__header">
          <button
            type="button"
            className="ecm-rail__brand"
            onClick={() => switchModule('eis')}
            title="ElectrochemMaster (Ctrl+1)"
          >
            <span className="ecm-rail__logo">
              <Layers size={18} />
            </span>
            <span className="ecm-rail__brand-copy">
              <strong>ElectrochemMaster</strong>
              <small>v0.5 · EIS / GITT·DCR / CC</small>
            </span>
          </button>
          <button
            type="button"
            className="ecm-rail__collapse-btn"
            onClick={toggleRailCollapsed}
            title={isRailCollapsed ? '展开左侧主导航栏 (Ctrl+B)' : '收起左侧主导航栏 (Ctrl+B)'}
            aria-label={isRailCollapsed ? '展开主导航栏' : '收起主导航栏'}
            aria-expanded={!isRailCollapsed}
          >
            {isRailCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>

        <div className="ecm-rail__group ecm-has-sliding-pill" ref={railNavRef}>
          <SlidingIndicator metrics={railIndicator} className="ecm-sliding-pill--rail" />
          <span className="ecm-rail__section-title">实验工作台</span>
          <button
            type="button"
            data-tab-key="eis"
            className={`ecm-rail__item ${activeModule === 'eis' ? 'is-active' : ''}`}
            onClick={() => switchModule('eis')}
            aria-label="交流阻抗 EIS / DRT"
            aria-current={activeModule === 'eis' ? 'page' : undefined}
            title="交流阻抗 EIS / DRT (Ctrl+1)"
          >
            <Waves size={17} />
            <span>交流阻抗 EIS / DRT</span>
            {eisSpectra.length > 0 && <b className="ecm-rail__badge">{eisSpectra.length}</b>}
          </button>

          <button
            type="button"
            data-tab-key="pulse"
            className={`ecm-rail__item ${activeModule === 'pulse' ? 'is-active' : ''}`}
            onClick={() => switchModule('pulse')}
            aria-label="脉冲动力学 GITT / DCR"
            aria-current={activeModule === 'pulse' ? 'page' : undefined}
            title="脉冲动力学 GITT / DCR (Ctrl+2)"
          >
            <Activity size={17} />
            <span>脉冲动力学 GITT / DCR</span>
            {pulseStats.total > 0 && <b className="ecm-rail__badge">{pulseStats.total}</b>}
          </button>

          <button
            type="button"
            data-tab-key="cc"
            className={`ecm-rail__item ${activeModule === 'cc' ? 'is-active' : ''}`}
            onClick={() => switchModule('cc')}
            aria-label="恒流充放电拼接 CC"
            aria-current={activeModule === 'cc' ? 'page' : undefined}
            title="恒流充放电拼接 CC (Ctrl+3)"
          >
            <BatteryCharging size={17} />
            <span>恒流充放电拼接 CC</span>
            {ccCurves.length > 0 && <b className="ecm-rail__badge">{ccCurves.length}</b>}
          </button>

          <span className="ecm-rail__section-title" style={{ marginTop: 10 }}>
            多模态联动
          </span>
          <button
            type="button"
            data-tab-key="cross"
            className={`ecm-rail__item ${activeModule === 'cross' ? 'is-active' : ''}`}
            onClick={() => switchModule('cross')}
            aria-label="跨表征动力学联合"
            aria-current={activeModule === 'cross' ? 'page' : undefined}
            title="跨表征动力学联合 (Ctrl+4)"
          >
            <GitCompareArrows size={17} />
            <span>跨表征动力学联合</span>
            {readyModalCount > 0 && (
              <b className="ecm-rail__badge" title={`已就绪 ${readyModalCount}/3 类实验模态`}>
                {readyModalCount}/3
              </b>
            )}
          </button>
        </div>

        <div className="ecm-rail__footer">
          <div
            className="ecm-theme-switch ecm-has-sliding-pill"
            ref={themeSwitchRef}
            role="group"
            aria-label="界面外观模式"
          >
            <SlidingIndicator metrics={themeIndicator} />
            <button
              type="button"
              data-tab-key="system"
              className={themeMode === 'system' ? 'is-active' : ''}
              onClick={() => {
                setThemeMode('system');
                setPlotSurfacePinned(false);
              }}
              aria-pressed={themeMode === 'system'}
              title="外观与图谱底色跟随系统"
            >
              <Monitor size={12} />
              自动
            </button>
            <button
              type="button"
              data-tab-key="light"
              className={themeMode === 'light' ? 'is-active' : ''}
              onClick={() => setThemeMode('light')}
              aria-pressed={themeMode === 'light'}
              title="切换浅色实验纸面外观"
            >
              <Sun size={12} />
              浅色
            </button>
            <button
              type="button"
              data-tab-key="dark"
              className={themeMode === 'dark' ? 'is-active' : ''}
              onClick={() => setThemeMode('dark')}
              aria-pressed={themeMode === 'dark'}
              title="切换深色仪器外观"
            >
              <Moon size={12} />
              深色
            </button>
          </div>

          {isRailCollapsed && (
            <button
              type="button"
              className="ecm-btn ecm-btn--ghost ecm-theme-cycle-btn"
              onClick={cycleThemeMode}
              aria-label={`界面外观：${themeMode === 'system' ? '跟随系统' : themeMode === 'light' ? '浅色' : '深色'}`}
              title={`外观模式：${themeMode === 'system' ? '跟随系统' : themeMode === 'light' ? '浅色' : '深色'}（点击切换）`}
            >
              {themeMode === 'system' ? (
                <Monitor size={14} />
              ) : themeMode === 'light' ? (
                <Sun size={14} />
              ) : (
                <Moon size={14} />
              )}
            </button>
          )}

          <button
            type="button"
            className="ecm-btn ecm-btn--ghost"
            onClick={togglePlotSurface}
            aria-pressed={plotSurface === 'paper'}
            aria-label={plotSurface === 'paper' ? '图谱底色：白底论文' : '图谱底色：深色仪器'}
            title={
              plotSurface === 'instrument'
                ? '图谱底色：深色仪器（点击切换白底论文预览；点击外观「自动」恢复跟随）'
                : '图谱底色：白底论文（点击切换深色仪器；点击外观「自动」恢复跟随）'
            }
          >
            {plotSurface === 'paper' ? <Sun size={14} /> : <Moon size={14} />}
            <span>
              {plotSurface === 'paper' ? '图谱：白底论文' : '图谱：深色仪器'}
              {plotSurfacePinned ? ' (固定)' : ''}
            </span>
          </button>
          {plotSurfacePinned && !isRailCollapsed && (
            <button
              type="button"
              className="ecm-chip-btn"
              style={{ justifyContent: 'center' }}
              onClick={() => setPlotSurfacePinned(false)}
              title="解除固定，恢复图谱底色自动跟随浅色/深色外观"
            >
              恢复图谱随外观联动
            </button>
          )}

          <button
            type="button"
            className="ecm-btn ecm-btn--ghost"
            onClick={triggerOpenProject}
            aria-label="打开工程"
            title="打开已保存的 .ecproject / .pulselab / .gittdcr 工程"
          >
            <FolderOpen size={14} />
            <span>打开工程</span>
          </button>

          <button
            type="button"
            className="ecm-btn ecm-btn--ghost"
            onClick={() => void handleSaveUnifiedProject()}
            disabled={isSavingProject || !hasAnyWorkbenchData}
            aria-label={isSavingProject ? '保存中…' : '保存工程'}
            title={
              !hasAnyWorkbenchData
                ? '请先在任意工作台导入实验数据后再保存工程'
                : '保存全工作台工程为 .ecproject (Ctrl+S)'
            }
          >
            <Save size={14} />
            <span>{isSavingProject ? '保存中…' : '保存工程'}</span>
          </button>

          <div className="ecm-rail__meta">
            <span>离线本地计算 · 各模块独立导出</span>
          </div>
        </div>
      </nav>

      {/* MAIN WORKSPACE STAGE */}
      <main className="ecm-stage" id="ecm-main-stage">
        {dropPresence.mounted && (
          <div
            className={`ecm-drop-overlay ${dropPresence.phase === 'exit' ? 'is-exit' : ''}`}
            aria-hidden="true"
          >
            <div className="ecm-drop-overlay__card">
              <Upload size={28} />
              <strong>松开导入实验数据或工程归档</strong>
              <span>支持 EIS (.bin / .txt / .csv)、GITT / DCR (.ndax / .cex / .mpt / .csv / .txt / .tsv / .xlsx)、CC 分段及 .ecproject / .pulselab / .gittdcr 工程</span>
            </div>
          </div>
        )}

        {toastPresence.mounted && renderedToast && (
          <div
            className={`ecm-toast is-${renderedToast.tone} ${
              toastPresence.phase === 'exit' ? 'is-exit' : ''
            }`}
            role="status"
            onMouseEnter={() => setToastHovered(true)}
            onMouseLeave={() => setToastHovered(false)}
          >
            {renderedToast.tone === 'ok' ? (
              <CheckCircle2 size={15} />
            ) : renderedToast.tone === 'warn' ? (
              <AlertTriangle size={15} />
            ) : renderedToast.tone === 'err' ? (
              <AlertCircle size={15} />
            ) : (
              <Info size={15} />
            )}
            <span>{renderedToast.text}</span>
            {renderedToast.actionLabel && renderedToast.onAction && (
              <button
                type="button"
                className="ecm-toast__action"
                onClick={() => {
                  const act = renderedToast.onAction;
                  setToast(null);
                  act?.();
                }}
              >
                {renderedToast.actionLabel}
              </button>
            )}
            <button
              type="button"
              className="ecm-toast__close"
              onClick={() => setToast(null)}
              aria-label="关闭消息"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* VIEW 1: EIS & DRT */}
        {mountedModules.has('eis') && (
          <div
            className={activeModule === 'eis' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'eis' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <EisWorkbench
                spectra={eisSpectra}
                setSpectra={setEisSpectra}
                fitsByKey={eisFitsByKey}
                setFitsByKey={setEisFitsByKey}
                settingsByKey={eisSettingsByKey}
                setSettingsByKey={setEisSettingsByKey}
                dirtyByKey={eisDirtyByKey}
                setDirtyByKey={setEisDirtyByKey}
                batchConfig={eisBatchConfig}
                setBatchConfig={setEisBatchConfig}
                linKkByKey={eisLinKkByKey}
                setLinKkByKey={setEisLinKkByKey}
                voltageOverrides={voltageOverrides}
                setVoltageOverrides={setVoltageOverrides}
                projectEpoch={projectEpoch}
                externalAutoFitBatch={eisAutoFitBatch}
                onExternalAutoFitConsumed={() => setEisAutoFitBatch(null)}
                onLoadDemo={handleLoadDemo}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}

        {/* VIEW 2: PULSELAB GITT & DCR */}
        {mountedModules.has('pulse') && (
          <div
            className={activeModule === 'pulse' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'pulse' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <PulseWorkbench
                projectEpoch={projectEpoch}
                externalPulseBatches={incomingPulseBatches}
                externalProjectHandoffs={incomingProjectHandoffs}
                onConsumePulseBatch={(id) =>
                  setIncomingPulseBatches((cur) => cur.filter((b) => b.id !== id))
                }
                onConsumeProjectHandoff={(id) =>
                  setIncomingProjectHandoffs((cur) => cur.filter((h) => h.id !== id))
                }
                onStatsChange={setPulseStats}
                onCrossModalChange={setPulsePayload}
                projectBridgeRef={pulseBridgeRef}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}

        {/* VIEW 3: CHI CC CURVES */}
        {mountedModules.has('cc') && (
          <div
            className={activeModule === 'cc' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'cc' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <CcWorkbench
                curves={ccCurves}
                setCurves={setCcCurves}
                currentMaInput={ccCurrentMaInput}
                setCurrentMaInput={setCcCurrentMaInput}
                activeMassMgInput={ccActiveMassMgInput}
                setActiveMassMgInput={setCcActiveMassMgInput}
                projectEpoch={projectEpoch}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}

        {/* VIEW 4: CROSS-MODAL KINETIC CORRELATION */}
        {mountedModules.has('cross') && (
          <div
            className={activeModule === 'cross' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'cross' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <CrossModalWorkbench
                eisSpectra={eisSpectra}
                eisFitsByKey={eisFitsByKey}
                eisDirtyByKey={eisDirtyByKey}
                ccCurves={ccCurves}
                pulsePayload={pulsePayload}
                voltageOverrides={voltageOverrides}
                setVoltageOverrides={setVoltageOverrides}
                tempOverrides={tempOverrides}
                setTempOverrides={setTempOverrides}
                projectEpoch={projectEpoch}
                onLoadDemo={handleLoadDemo}
                onJumpToModule={(m) => switchModule(m)}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}
      </main>
    </div>
  );
}
