import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Download, FilePlus2, FlaskConical, Trash2, X } from 'lucide-react';
import {
  derivePittDatasetId,
  normalizePittFileKey,
  parsePittDataset,
} from '../../adapters/potentiostatic/parsePittDataset';
import { createPittCathodeDemoDataset } from '../../adapters/potentiostatic/pittDemo';
import type { NotifyOptions } from '../../app/workbenchTypes';
import { formatCompactNumber, formatShortFileName } from '../../components/formatters';
import {
  PittCottrellChart,
  PittDiffusivityProfileChart,
  PittEigenmodeChart,
  PittTitrationStaircaseChart,
} from '../../components/kinetics/PittCharts';
import { ConfirmActionButton } from '../../components/ui/motionPrimitives';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import { exportKineticsOriginOpju, parseOriginStylePreset } from '../../platform/originBridge';
import { STORAGE_KEYS, readStorageString } from '../../platform/storage';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import {
  DEFAULT_PITT_ANALYSIS_CONFIG,
  analyzePittDataset,
  type PittAnalysisConfig,
  type PittAnalysisResult,
  type PittAreaUnit,
  type PittBackgroundMode,
  type PittConcentrationUnit,
  type PittCottrellEstimator,
  type PittDataset,
  type PittShortTimeChargeMode,
  type PittStepWindowOverride,
  type PittThicknessUnit,
} from '../../science/pitt';
import {
  buildPittOriginPayload,
  buildPittWorkbookSheets,
  extractPittCrossModalSeries,
} from './pittExport';
import {
  pickNativeKineticsPayloads,
  readBrowserKineticsFilePayloads,
  type KineticsRawFilePayload,
} from './kineticsState';

export { buildPittOriginPayload, buildPittWorkbookSheets, extractPittCrossModalSeries };

const SUPPORTED_PITT_EXT_RE = /\.(mpt|csv|tsv|txt)$/i;
const PROJECT_ARCHIVE_EXT_RE = /\.(ecproject|pulselab|ecmaster|gittdcr|json)$/i;

const HEADING_18_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.35 } as const;
const BODY_14_STYLE = { fontSize: 14 } as const;
const NUM_14_STYLE = { fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;

function IconBox({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 24,
        height: 24,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {children}
    </span>
  );
}

export interface PittDatasetSettings {
  datasetId: string;
  contentSignature: string;
  config: PittAnalysisConfig;
}

export function createDefaultPittDatasetSettings(
  dataset: PittDataset,
  overrides?: Partial<PittAnalysisConfig>,
): PittDatasetSettings {
  return {
    datasetId: dataset.datasetId,
    contentSignature: dataset.contentSignature,
    config: {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: dataset.headerThicknessUm,
      thicknessUnit: 'um',
      electrodeAreaValue: dataset.headerElectrodeAreaCm2,
      electrodeAreaUnit: 'cm2',
      ...overrides,
      stepOverrides: overrides?.stepOverrides ?? {},
    },
  };
}

function findMatchingPittSettings(
  allDatasets: readonly PittDataset[],
  settingsMap: Record<string, PittDatasetSettings>,
  nextDs: PittDataset,
): PittDatasetSettings | undefined {
  const direct = settingsMap[nextDs.datasetId];
  if (direct && direct.contentSignature === nextDs.contentSignature) return direct;
  const bareLower = nextDs.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase();
  const distinctPathedKeys = new Set<string>();
  let sameCount = 0;
  let hasAmbiguousLegacy = false;
  for (const d of allDatasets) {
    if (d.contentSignature !== nextDs.contentSignature) continue;
    if (d.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase() !== bareLower) continue;
    sameCount += 1;
    if ((d as PittDataset & { ambiguousLegacy?: boolean }).ambiguousLegacy) hasAmbiguousLegacy = true;
    const sp = (d.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) distinctPathedKeys.add(sp.toLowerCase());
  }
  if (sameCount !== 1 || distinctPathedKeys.size > 1 || hasAmbiguousLegacy) return undefined;
  const activeIds = new Set(allDatasets.map((d) => d.datasetId));
  const bareLegacyId = derivePittDatasetId(bareLower);
  for (const [oldKey, entry] of Object.entries(settingsMap)) {
    if (activeIds.has(oldKey)) continue;
    if (!entry || entry.contentSignature !== nextDs.contentSignature) continue;
    if (oldKey === bareLower || oldKey === bareLegacyId) {
      return { ...entry, datasetId: nextDs.datasetId };
    }
  }
  return undefined;
}

function parsePositiveOrNull(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseFiniteOrNull(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export interface PittTabProps {
  datasets?: PittDataset[];
  setDatasets?: React.Dispatch<React.SetStateAction<PittDataset[]>>;
  settingsByDatasetId?: Record<string, PittDatasetSettings>;
  setSettingsByDatasetId?: React.Dispatch<React.SetStateAction<Record<string, PittDatasetSettings>>>;
  selectedDatasetId?: string | null;
  setSelectedDatasetId?: React.Dispatch<React.SetStateAction<string | null>>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export function PittTab({
  datasets: externalDatasets,
  setDatasets: externalSetDatasets,
  settingsByDatasetId: externalSettings,
  setSettingsByDatasetId: externalSetSettings,
  selectedDatasetId: externalSelectedId,
  setSelectedDatasetId: externalSetSelectedId,
  projectEpoch = 0,
  onNotify,
}: PittTabProps) {
  const [internalDatasets, setInternalDatasets] = useState<PittDataset[]>([]);
  const [internalSettings, setInternalSettings] = useState<Record<string, PittDatasetSettings>>({});
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);

  const datasets = externalDatasets ?? internalDatasets;
  const setDatasets = externalSetDatasets ?? setInternalDatasets;
  const settingsByDatasetId = externalSettings ?? internalSettings;
  const setSettingsByDatasetId = externalSetSettings ?? setInternalSettings;
  const selectedDatasetId = externalSelectedId !== undefined ? externalSelectedId : internalSelectedId;
  const setSelectedDatasetId = externalSetSelectedId ?? setInternalSelectedId;

  const mountedRef = useRef(true);
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const datasetsRef = useRef(datasets);
  datasetsRef.current = datasets;

  const importSeqRef = useRef(0);
  const importAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [selectedStepNumber, setSelectedStepNumber] = useState<number>(1);
  const [hoveredQueueId, setHoveredQueueId] = useState<string | null>(null);
  const [focusedQueueId, setFocusedQueueId] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      importAbortRef.current?.abort();
      importAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    importSeqRef.current += 1;
    setBusy(false);
  }, [projectEpoch]);

  useEffect(() => {
    if (datasets.length === 0) {
      if (selectedDatasetId !== null) setSelectedDatasetId(null);
      return;
    }
    if (!selectedDatasetId || !datasets.some((d) => d.datasetId === selectedDatasetId)) {
      setSelectedDatasetId(datasets[0].datasetId);
    }
    setSettingsByDatasetId((prev) => {
      let mutated = false;
      const next: Record<string, PittDatasetSettings> = {};
      for (let i = 0; i < datasets.length; i += 1) {
        const ds = datasets[i];
        const matched = findMatchingPittSettings(datasets, prev, ds);
        if (matched) {
          next[ds.datasetId] = matched;
          if (prev[ds.datasetId] !== matched) mutated = true;
        } else {
          next[ds.datasetId] = createDefaultPittDatasetSettings(ds);
          mutated = true;
        }
      }
      if (Object.keys(prev).length !== Object.keys(next).length) mutated = true;
      return mutated ? next : prev;
    });
  }, [datasets, selectedDatasetId, setSelectedDatasetId, setSettingsByDatasetId]);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.datasetId === selectedDatasetId) ?? datasets[0] ?? null,
    [datasets, selectedDatasetId],
  );
  const activeSettings = useMemo<PittDatasetSettings | null>(() => {
    if (!activeDataset) return null;
    return (
      findMatchingPittSettings(datasets, settingsByDatasetId, activeDataset) ??
      createDefaultPittDatasetSettings(activeDataset)
    );
  }, [activeDataset, datasets, settingsByDatasetId]);

  const activeAnalysis = useMemo<PittAnalysisResult | null>(
    () => (activeDataset && activeSettings ? analyzePittDataset(activeDataset, activeSettings.config) : null),
    [activeDataset, activeSettings],
  );

  useEffect(() => {
    if (!activeAnalysis || activeAnalysis.steps.length === 0) return;
    if (!activeAnalysis.steps.some((s) => s.stepNumber === selectedStepNumber)) {
      setSelectedStepNumber(activeAnalysis.steps[0].stepNumber);
    }
  }, [activeAnalysis, selectedStepNumber]);

  const activeStepResult = useMemo(() => {
    if (!activeAnalysis || activeAnalysis.steps.length === 0) return null;
    return activeAnalysis.steps.find((s) => s.stepNumber === selectedStepNumber) ?? activeAnalysis.steps[0];
  }, [activeAnalysis, selectedStepNumber]);

  const updateActiveConfig = (patch: Partial<PittAnalysisConfig>) => {
    if (!activeDataset) return;
    setSettingsByDatasetId((prev) => {
      const base =
        prev[activeDataset.datasetId]?.contentSignature === activeDataset.contentSignature
          ? prev[activeDataset.datasetId]
          : createDefaultPittDatasetSettings(activeDataset);
      return {
        ...prev,
        [activeDataset.datasetId]: {
          datasetId: activeDataset.datasetId,
          contentSignature: activeDataset.contentSignature,
          config: { ...base.config, ...patch },
        },
      };
    });
  };

  const updateStepOverride = (stepNum: number, patch: Partial<PittStepWindowOverride>) => {
    if (!activeSettings) return;
    const curStep = activeSettings.config.stepOverrides[stepNum] ?? {};
    updateActiveConfig({
      stepOverrides: { ...activeSettings.config.stepOverrides, [stepNum]: { ...curStep, ...patch } },
    });
  };

  const resetStepOverride = (stepNum: number) => {
    if (!activeSettings || !(stepNum in activeSettings.config.stepOverrides)) return;
    const nextOverrides = { ...activeSettings.config.stepOverrides };
    delete nextOverrides[stepNum];
    updateActiveConfig({ stepOverrides: nextOverrides });
  };

  const commitPittPayloads = (
    payloads: readonly KineticsRawFilePayload[],
    canCommit: () => boolean,
  ) => {
    const imported: PittDataset[] = [];
    const errors: string[] = [];
    for (let i = 0; i < payloads.length; i += 1) {
      if (!canCommit()) return;
      const item = payloads[i];
      if (item.readError !== undefined) {
        errors.push(`${item.displayName}: ${item.readError}`);
        continue;
      }
      try {
        imported.push(parsePittDataset(item.name, item.bytes));
      } catch (err) {
        if (!canCommit() || (err instanceof Error && err.name === 'AbortError')) return;
        errors.push(`${item.displayName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!canCommit()) return;
    if (imported.length > 0) {
      const replacedKeys = new Set(imported.map((ds) => normalizePittFileKey(ds)));
      const pathedKeysBySigBase = new Map<string, Set<string>>();
      for (const ds of [...datasetsRef.current, ...imported]) {
        const sp = (ds.sourcePath ?? '').trim().replace(/\\/g, '/');
        if (sp.includes('/')) {
          const k = `${ds.contentSignature}\0${ds.fileName.toLowerCase()}`;
          const s = pathedKeysBySigBase.get(k) ?? new Set<string>();
          s.add(sp.toLowerCase());
          pathedKeysBySigBase.set(k, s);
        }
      }
      const unpathedPrevCountBySigBase = new Map<string, number>();
      for (const d of datasetsRef.current) {
        const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
        if (!hasDir) {
          const k = `${d.contentSignature}\0${d.fileName.toLowerCase()}`;
          unpathedPrevCountBySigBase.set(k, (unpathedPrevCountBySigBase.get(k) ?? 0) + 1);
        }
      }
      const keptPrev = datasetsRef.current
        .filter((d) => {
          if (replacedKeys.has(normalizePittFileKey(d))) return false;
          const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
          const isAmb = Boolean((d as PittDataset & { ambiguousLegacy?: boolean }).ambiguousLegacy);
          const k = `${d.contentSignature}\0${d.fileName.toLowerCase()}`;
          if (
            !hasDir &&
            !isAmb &&
            (pathedKeysBySigBase.get(k)?.size ?? 0) === 1 &&
            unpathedPrevCountBySigBase.get(k) === 1 &&
            imported.some((inc) => `${inc.contentSignature}\0${inc.fileName.toLowerCase()}` === k)
          ) {
            return false;
          }
          return !imported.some((inc) => inc.datasetId === d.datasetId);
        })
        .map((d) => {
          const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
          const k = `${d.contentSignature}\0${d.fileName.toLowerCase()}`;
          return !hasDir && (pathedKeysBySigBase.get(k)?.size ?? 0) > 1
            ? ({ ...d, ambiguousLegacy: true } as PittDataset)
            : d;
        });
      const nextDatasets = [...keptPrev, ...imported];
      datasetsRef.current = nextDatasets;
      setDatasets(nextDatasets);
      setSettingsByDatasetId((prev) => {
        const next: Record<string, PittDatasetSettings> = {};
        for (let i = 0; i < nextDatasets.length; i += 1) {
          const ds = nextDatasets[i];
          next[ds.datasetId] =
            findMatchingPittSettings(nextDatasets, prev, ds) ??
            createDefaultPittDatasetSettings(ds);
        }
        return next;
      });
      const lastDs = imported[imported.length - 1];
      setSelectedDatasetId(lastDs.datasetId);
      setSelectedStepNumber(1);
      onNotify(
        `已导入 ${imported.length} 组 PITT 滴定数据 (${lastDs.steps.length} 个阶跃)${errors.length > 0 ? `；${errors.length} 个文件跳过` : ''}`,
        errors.length > 0 ? 'warn' : 'ok',
      );
    } else if (errors.length > 0) {
      onNotify(errors[0], 'err');
    }
  };

  const handleImportFiles = async (fileList: File[]) => {
    const validFiles = fileList.filter((f) => SUPPORTED_PITT_EXT_RE.test(f.name));
    if (validFiles.length === 0) {
      if (fileList.length > 0) {
        onNotify('请选择受支持的恒电位滴定文件 (.mpt / .txt / .csv / .tsv)', 'warn');
      }
      return;
    }
    const mySeq = ++importSeqRef.current;
    const startedEpoch = projectEpochRef.current;
    importAbortRef.current?.abort();
    const abortController = new AbortController();
    importAbortRef.current = abortController;
    const canCommit = () =>
      mountedRef.current &&
      projectEpochRef.current === startedEpoch &&
      importSeqRef.current === mySeq &&
      !abortController.signal.aborted;
    try {
      setBusy(true);
      const payloads = await readBrowserKineticsFilePayloads(validFiles, datasetsRef.current, canCommit);
      if (!payloads) return;
      commitPittPayloads(payloads, canCommit);
    } finally {
      if (canCommit()) setBusy(false);
    }
  };

  const handleOpenPittFiles = async () => {
    const mySeq = ++importSeqRef.current;
    const startedEpoch = projectEpochRef.current;
    importAbortRef.current?.abort();
    const abortController = new AbortController();
    importAbortRef.current = abortController;
    const canCommit = () =>
      mountedRef.current &&
      projectEpochRef.current === startedEpoch &&
      importSeqRef.current === mySeq &&
      !abortController.signal.aborted;
    try {
      setBusy(true);
      const picked = await pickNativeKineticsPayloads(
        [{ name: 'PITT Data', extensions: ['mpt', 'csv', 'tsv', 'txt'] }],
        canCommit,
      );
      if (picked === 'fallback_input') {
        setBusy(false);
        fileInputRef.current?.click();
        return;
      }
      if (!picked) return;
      commitPittPayloads(picked, canCommit);
    } finally {
      if (canCommit()) setBusy(false);
    }
  };

  const handleLoadDemo = () => {
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    importSeqRef.current += 1;
    setBusy(false);
    if (!mountedRef.current) return;

    const demo = createPittCathodeDemoDataset();
    const demoSettings = createDefaultPittDatasetSettings(demo.dataset, demo.config);
    setDatasets((prev) => [...prev.filter((d) => d.datasetId !== demo.dataset.datasetId), demo.dataset]);
    setSettingsByDatasetId((prev) => ({
      ...prev,
      [demo.dataset.datasetId]:
        prev[demo.dataset.datasetId]?.contentSignature === demo.dataset.contentSignature
          ? prev[demo.dataset.datasetId]
          : demoSettings,
    }));
    setSelectedDatasetId(demo.dataset.datasetId);
    setSelectedStepNumber(1);
    onNotify(`已加载 ${demo.description}`, 'ok');
  };

  const handleRemoveDataset = (datasetId: string) => {
    setDatasets((prev) => {
      const remaining = prev.filter((d) => d.datasetId !== datasetId);
      if (selectedDatasetId === datasetId) setSelectedDatasetId(remaining[0]?.datasetId ?? null);
      return remaining;
    });
    setSettingsByDatasetId((prev) => {
      if (!(datasetId in prev)) return prev;
      const next = { ...prev };
      delete next[datasetId];
      return next;
    });
  };

  const handleExportWorkbook = async () => {
    if (!activeDataset || !activeAnalysis) return;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;
    try {
      setBusy(true);
      const { createXlsxWorkbook } = await import('../../platform/xlsx');
      if (!canContinue()) return;
      const blob = await createXlsxWorkbook(buildPittWorkbookSheets(activeDataset, activeAnalysis));
      if (!canContinue()) return;
      const stem = activeDataset.fileName.replace(/\.[^.]+$/, '') || 'pitt_diffusion';
      const saved = await saveBlobWithNativeDialog(
        `${stem}_pitt_report.xlsx`,
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (canContinue() && saved) onNotify(`已导出 PITT 动力学工作簿：${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) onNotify(`导出 PITT 工作簿失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      if (mountedRef.current && projectEpochRef.current === startedEpoch && !importAbortRef.current) setBusy(false);
    }
  };

  const handleExportOrigin = async () => {
    if (!activeDataset || !activeAnalysis) return;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;
    try {
      setBusy(true);
      const stylePreset = parseOriginStylePreset(
        readStorageString(STORAGE_KEYS.originStylePresetKinetics),
        'acs_modern',
      );
      const payload = buildPittOriginPayload(activeDataset, activeAnalysis, {
        selectedStepNumber,
        stylePreset,
      });
      const stem = activeDataset.fileName.replace(/\.[^.]+$/, '') || 'ElectrochemMaster_PITT';
      const saved = await exportKineticsOriginOpju(payload, `${stem}_Origin`, canContinue);
      if (canContinue() && saved) onNotify(`已导出 PITT Origin 工程：${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) onNotify(`导出 Origin 失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      if (mountedRef.current && projectEpochRef.current === startedEpoch && !importAbortRef.current) setBusy(false);
    }
  };

  const stepOverride =
    activeStepResult && activeSettings ? activeSettings.config.stepOverrides[activeStepResult.stepNumber] : undefined;

  return (
    <div
      className="ecm-eis-studio"
      style={{ background: 'var(--ecm-surface)', fontSize: 14 }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        const dropped = Array.from(e.dataTransfer.files ?? []);
        if (
          dropped.length === 0 ||
          dropped.some((f) => PROJECT_ARCHIVE_EXT_RE.test(f.name)) ||
          !dropped.some((f) => SUPPORTED_PITT_EXT_RE.test(f.name))
        ) {
          setDragOver(false);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        void handleImportFiles(dropped);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mpt,.csv,.tsv,.txt"
        className="sr-only"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) void handleImportFiles(picked);
        }}
      />

      <aside className="ecm-pane ecm-queue-pane">
        <div className="ecm-pane__header" style={{ padding: 16, gap: 8 }}>
          <div>
            <h2 style={HEADING_18_STYLE}>PITT 滴定队列</h2>
            <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--ecm-muted)', fontVariantNumeric: 'tabular-nums' }}>
              {datasets.length} 组恒电位阶跃数据
            </p>
          </div>
        </div>

        <div className="ecm-queue-actions" style={{ gap: 8, padding: '12px 12px 8px' }}>
          <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleOpenPittFiles()}>
            <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>导入数据
          </button>
          <button type="button" className="ecm-btn" style={BODY_14_STYLE} disabled={busy} onClick={handleLoadDemo}>
            <IconBox><FlaskConical size={18} strokeWidth={1.5} /></IconBox>加载演示
          </button>
        </div>

        <div className="ecm-queue-list" style={{ gap: 8, padding: '8px 12px' }}>
          {datasets.length === 0 ? (
            <div className="ecm-empty-box" style={{ margin: '16px 4px', padding: 16, fontSize: 14 }}>
              支持拖入或选择 BioLogic `.mpt`、CHI 多阶跃 `.txt/.csv` 及通用 `.csv/.tsv` 恒电位间歇滴定记录。
            </div>
          ) : (
            datasets.map((ds) => {
              const selected = ds.datasetId === activeDataset?.datasetId;
              const showRemove = hoveredQueueId === ds.datasetId || focusedQueueId === ds.datasetId;
              return (
                <div
                  key={ds.datasetId}
                  className={`ecm-queue-item ${selected ? 'is-selected' : ''}`}
                  style={{ padding: 12, gap: 4 }}
                  onMouseEnter={() => setHoveredQueueId(ds.datasetId)}
                  onMouseLeave={() => setHoveredQueueId((cur) => (cur === ds.datasetId ? null : cur))}
                  onFocus={() => setFocusedQueueId(ds.datasetId)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setFocusedQueueId((cur) => (cur === ds.datasetId ? null : cur));
                    }
                  }}
                  onClick={() => {
                    setSelectedDatasetId(ds.datasetId);
                    setSelectedStepNumber(1);
                  }}
                >
                  <div className="ecm-queue-item__top" style={{ gap: 8 }}>
                    <span className="ecm-queue-name" style={BODY_14_STYLE} title={ds.sourcePath ?? ds.fileName}>
                      {formatShortFileName(ds.fileName, 24)}
                    </span>
                    <button
                      type="button"
                      className="ecm-icon-btn"
                      aria-label={`移除 ${ds.fileName}`}
                      style={{
                        width: 24,
                        height: 24,
                        padding: 0,
                        border: 'none',
                        background: 'transparent',
                        boxShadow: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: showRemove ? 1 : 0,
                        pointerEvents: showRemove ? 'auto' : 'none',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveDataset(ds.datasetId);
                      }}
                    >
                      <X size={18} strokeWidth={1.5} />
                    </button>
                  </div>
                  <div className="ecm-queue-item__meta" style={{ gap: 8, fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>
                    <span>{ds.steps.length} 阶跃</span>
                    <span>
                      {ds.steps[0]?.targetPotentialV.toFixed(2)} ~ {ds.steps[ds.steps.length - 1]?.targetPotentialV.toFixed(2)} V
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {datasets.length > 0 && (
          <div className="ecm-queue-footer" style={{ padding: 12 }}>
            <ConfirmActionButton
              label="清空 PITT 队列"
              confirmLabel={`确认清空 ${datasets.length} 组数据？`}
              icon={<IconBox><Trash2 size={18} strokeWidth={1.5} /></IconBox>}
              onConfirm={() => {
                importAbortRef.current?.abort();
                importAbortRef.current = null;
                importSeqRef.current += 1;
                setBusy(false);
                const clearedEpoch = projectEpochRef.current;
                const snapDatasets = [...datasets];
                const snapSettings = { ...settingsByDatasetId };
                const snapSelected = selectedDatasetId;
                setDatasets([]);
                setSettingsByDatasetId({});
                setSelectedDatasetId(null);
                onNotify(`已清空 ${snapDatasets.length} 组 PITT 数据`, 'info', {
                  actionLabel: '撤销清空',
                  durationMs: 6000,
                  onAction: () => {
                    if (!mountedRef.current || projectEpochRef.current !== clearedEpoch) return;
                    setDatasets(snapDatasets);
                    setSettingsByDatasetId(snapSettings);
                    setSelectedDatasetId(snapSelected);
                  },
                });
              }}
            />
          </div>
        )}
      </aside>

      <section
        className="ecm-canvas-pane"
        style={{ gap: 16, padding: '16px 20px 24px', outline: dragOver ? '2px dashed var(--ecm-accent)' : 'none', outlineOffset: -8 }}
      >
        {!activeDataset || !activeAnalysis || !activeSettings ? (
          <div className="ecm-canvas-empty" style={{ padding: 32, gap: 16 }}>
            <IconBox><Activity size={18} strokeWidth={1.5} /></IconBox>
            <h3 style={HEADING_18_STYLE}>平面阻塞薄膜 PITT 短/长时化学扩散系数联合反演</h3>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>
              基于 Wen, Boukamp, Huggins, Weppner (1979) 有限平板单侧阻塞扩散理论，同步解析短时 Cottrell 平台 D_short 与长时第一本征模单指数衰减 D_long，内置未完全弛豫电量审计与截断步硬拒算门禁。
            </p>
            <div className="ecm-row-gap" style={{ gap: 12 }}>
              <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} disabled={busy} onClick={handleLoadDemo}>
                <IconBox><FlaskConical size={18} strokeWidth={1.5} /></IconBox>加载 6 阶跃正极薄膜演示
              </button>
              <button type="button" className="ecm-btn" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleOpenPittFiles()}>
                <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>选择本地测试文件
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ecm-spectrum-bar" style={{ padding: '12px 16px', gap: 12 }}>
              <div className="ecm-spectrum-bar__title" style={{ gap: 8 }}>
                <strong style={HEADING_18_STYLE}>{activeDataset.fileName}</strong>
                <span className="ecm-meta-chip" style={NUM_14_STYLE}>{activeAnalysis.steps.length} Steps</span>
                <span className="ecm-meta-chip" style={NUM_14_STYLE}>
                  L = {activeAnalysis.thicknessUm !== null ? `${formatCompactNumber(activeAnalysis.thicknessUm, 4)} μm` : '未设置'}
                </span>
              </div>
              <div className="ecm-row-gap" style={{ gap: 8 }}>
                {isTauriRuntime() && (
                  <button type="button" className="ecm-btn" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleExportOrigin()}>
                    <IconBox><Download size={18} strokeWidth={1.5} /></IconBox>导出 Origin (.opju)
                  </button>
                )}
                <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleExportWorkbook()}>
                  <IconBox><Download size={18} strokeWidth={1.5} /></IconBox>导出工作簿 (.xlsx)
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
              <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                <small style={BODY_14_STYLE}>平均短时 D_short</small>
                <strong style={NUM_14_STYLE}>
                  {activeAnalysis.meanDShortCm2PerS !== null ? `${activeAnalysis.meanDShortCm2PerS.toExponential(3)} cm²/s` : '—'}
                </strong>
              </div>
              <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                <small style={BODY_14_STYLE}>平均长时 D_long</small>
                <strong style={NUM_14_STYLE}>
                  {activeAnalysis.meanDLongCm2PerS !== null ? `${activeAnalysis.meanDLongCm2PerS.toExponential(3)} cm²/s` : '—'}
                </strong>
              </div>
              <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                <small style={NUM_14_STYLE}>当前阶跃 (#{activeStepResult?.stepNumber ?? 1}) 比值</small>
                <strong style={NUM_14_STYLE}>
                  {activeStepResult?.dLongOverDShortRatio !== null && activeStepResult?.dLongOverDShortRatio !== undefined
                    ? `${activeStepResult.dLongOverDShortRatio.toFixed(3)} (D_L / D_S)`
                    : '—'}
                </strong>
              </div>
              <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                <small style={BODY_14_STYLE}>质控通过 / 复核 / 拒算</small>
                <strong style={NUM_14_STYLE}>
                  {activeAnalysis.passedStepCount} / {activeAnalysis.reviewStepCount} / {activeAnalysis.rejectedStepCount}
                </strong>
              </div>
            </div>

            <PittTitrationStaircaseChart
              dataset={activeDataset}
              selectedStepNumber={activeStepResult?.stepNumber ?? 1}
              onSelectStep={setSelectedStepNumber}
            />

            {activeStepResult && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
                <PittCottrellChart step={activeStepResult} />
                <PittEigenmodeChart step={activeStepResult} />
              </div>
            )}

            <PittDiffusivityProfileChart
              steps={activeAnalysis.steps}
              selectedStepNumber={activeStepResult?.stepNumber ?? 1}
              onSelectStep={setSelectedStepNumber}
            />

            <div className="ecm-chart-card" style={{ padding: 16, gap: 12 }}>
              <div className="ecm-chart-card__head" style={{ gap: 12 }}>
                <h3 style={HEADING_18_STYLE}>逐阶跃短/长时扩散系数与质控审计表</h3>
              </div>
              <div className="ecm-table-scroll">
                <table className="ecm-data-table" style={NUM_14_STYLE}>
                  <thead>
                    <tr>
                      <th>阶跃</th>
                      <th className="is-num">E_start → E_target (V)</th>
                      <th className="is-num">|ΔQ_F| (mC)</th>
                      <th className="is-num">M (mA·s^½)</th>
                      <th className="is-num">D_short (cm²/s)</th>
                      <th className="is-num">D_long (cm²/s)</th>
                      <th className="is-num">D_L / D_S</th>
                      <th className="is-num">R²_long</th>
                      <th className="is-num">|I_end|/|I_pk|</th>
                      <th>质控</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeAnalysis.steps.map((row) => {
                      const isSelected = row.stepNumber === activeStepResult?.stepNumber;
                      const tone = row.qcStatus === 'pass' ? 'ok' : row.qcStatus === 'review' ? 'warn' : 'err';
                      const badgeLabel = row.qcStatus === 'pass' ? '通过' : row.qcStatus === 'review' ? '需复核' : '已拒算';
                      return (
                        <tr
                          key={row.stepNumber}
                          className={isSelected ? 'is-selected-row' : ''}
                          style={{ cursor: 'pointer' }}
                          onClick={() => setSelectedStepNumber(row.stepNumber)}
                        >
                          <td className="is-num">#{row.stepNumber}</td>
                          <td className="is-num">{row.startPotentialV.toFixed(3)} → {row.targetPotentialV.toFixed(3)}</td>
                          <td className="is-num">{formatCompactNumber(Math.abs(row.faradaicChargeC) * 1e3, 4)}</td>
                          <td className="is-num">
                            {row.shortTime.cottrellSlopeM !== null ? formatCompactNumber(row.shortTime.cottrellSlopeM * 1e3, 4) : '—'}
                          </td>
                          <td className="is-num">{row.dShortCm2PerS !== null ? row.dShortCm2PerS.toExponential(3) : '—'}</td>
                          <td className="is-num">{row.dLongCm2PerS !== null ? row.dLongCm2PerS.toExponential(3) : '—'}</td>
                          <td className="is-num">{row.dLongOverDShortRatio !== null ? row.dLongOverDShortRatio.toFixed(3) : '—'}</td>
                          <td className="is-num">{row.longTime.rSquared !== null ? row.longTime.rSquared.toFixed(4) : '—'}</td>
                          <td className="is-num">{(row.backgroundAudit.endToPeakRatio * 100).toFixed(2)}%</td>
                          <td><span className={`ecm-mini-pill is-${tone}`}>{badgeLabel}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>

      <aside className="ecm-pane ecm-inspector-pane">
        <div className="ecm-pane__header" style={{ padding: 16, gap: 8 }}>
          <div>
            <h2 style={HEADING_18_STYLE}>薄膜几何与窗口参数</h2>
            <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--ecm-muted)' }}>参数修改后实时重算全阶跃</p>
          </div>
        </div>

        <div className="ecm-inspector-body" style={{ padding: 12 }}>
          {!activeDataset || !activeSettings || !activeAnalysis ? (
            <div className="ecm-empty-inline" style={BODY_14_STYLE}>
              导入或加载一组 PITT 数据后设置扩散特征厚度 L 与单步拟合窗口。
            </div>
          ) : (
            <div className="ecm-stack" style={{ gap: 12 }}>
              <div className="ecm-section-box" style={{ padding: 12, gap: 12 }}>
                <div className="ecm-section-head"><strong style={HEADING_18_STYLE}>平面薄膜特征厚度 L</strong></div>
                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>厚度数值 (L &gt; 0)</span>
                    <input
                      type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE} placeholder="必填，如 40"
                      value={activeSettings.config.thicknessValue ?? ''}
                      onChange={(e) => updateActiveConfig({ thicknessValue: parsePositiveOrNull(e.target.value) })}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>厚度单位</span>
                    <select
                      className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.thicknessUnit}
                      onChange={(e) => updateActiveConfig({ thicknessUnit: e.target.value as PittThicknessUnit })}
                    >
                      <option value="um">微米 (μm)</option>
                      <option value="nm">纳米 (nm)</option>
                      <option value="mm">毫米 (mm)</option>
                      <option value="cm">厘米 (cm)</option>
                    </select>
                  </label>
                </div>

                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>短时 Cottrell 电量基准</span>
                  <select
                    className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.shortTimeChargeMode}
                    onChange={(e) => updateActiveConfig({ shortTimeChargeMode: e.target.value as PittShortTimeChargeMode })}
                  >
                    <option value="integrated_charge">阶跃法拉第积分电量 ΔQ = ∫I_F dτ</option>
                    <option value="concentration_increment">电极面积 A 与浓度增量 Δc (nFALΔc)</option>
                  </select>
                </label>

                {activeSettings.config.shortTimeChargeMode === 'concentration_increment' && (
                  <div className="ecm-stack" style={{ gap: 8 }}>
                    <div className="ecm-two-col" style={{ gap: 8 }}>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>电极面积 A</span>
                        <input
                          type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE}
                          value={activeSettings.config.electrodeAreaValue ?? ''}
                          onChange={(e) => updateActiveConfig({ electrodeAreaValue: parsePositiveOrNull(e.target.value) })}
                        />
                      </label>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>面积单位</span>
                        <select
                          className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.electrodeAreaUnit}
                          onChange={(e) => updateActiveConfig({ electrodeAreaUnit: e.target.value as PittAreaUnit })}
                        >
                          <option value="cm2">cm²</option>
                          <option value="mm2">mm²</option>
                          <option value="m2">m²</option>
                        </select>
                      </label>
                    </div>
                    <div className="ecm-two-col" style={{ gap: 8 }}>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>步浓度增量 |Δc|</span>
                        <input
                          type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE}
                          value={activeSettings.config.deltaConcentrationValue ?? ''}
                          onChange={(e) => updateActiveConfig({ deltaConcentrationValue: parsePositiveOrNull(e.target.value) })}
                        />
                      </label>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>浓度单位</span>
                        <select
                          className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.concentrationUnit}
                          onChange={(e) => updateActiveConfig({ concentrationUnit: e.target.value as PittConcentrationUnit })}
                        >
                          <option value="mol/cm3">mol/cm³</option>
                          <option value="mol/L">mol/L</option>
                          <option value="mol/m3">mol/m³</option>
                        </select>
                      </label>
                    </div>
                  </div>
                )}

                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>短时斜率提取方式</span>
                  <select
                    className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.cottrellEstimator}
                    onChange={(e) => updateActiveConfig({ cottrellEstimator: e.target.value as PittCottrellEstimator })}
                  >
                    <option value="plateau_mean">|I_F|·τ^½ 水平平台均值</option>
                    <option value="ols_inv_sqrt_tau">|I_F| vs τ^(-1/2) 线性回归斜率</option>
                  </select>
                </label>

                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>背景/稳态漏电流扣除</span>
                  <select
                    className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.backgroundMode}
                    onChange={(e) => updateActiveConfig({ backgroundMode: e.target.value as PittBackgroundMode })}
                  >
                    <option value="none">不扣除背景电流 (默认防截断伪影)</option>
                    <option value="auto_tail_steady">末段近零斜率且 ≤2% 峰值时自动扣除</option>
                    <option value="manual">手动指定稳态漏电流 I_bg</option>
                  </select>
                </label>

                {activeSettings.config.backgroundMode === 'manual' && (
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>手动背景电流 I_bg (A)</span>
                    <input
                      type="number" step="any" className="ecm-input" style={NUM_14_STYLE}
                      value={activeSettings.config.manualBackgroundCurrentA ?? ''}
                      onChange={(e) => updateActiveConfig({ manualBackgroundCurrentA: parseFiniteOrNull(e.target.value) })}
                    />
                  </label>
                )}
              </div>

              {activeStepResult && (
                <div className="ecm-section-box" style={{ padding: 12, gap: 12 }}>
                  <div className="ecm-section-head">
                    <strong style={HEADING_18_STYLE}>单步窗口微调 (Step #{activeStepResult.stepNumber})</strong>
                    {stepOverride && (
                      <button
                        type="button" className="ecm-chip-btn" style={{ padding: '4px 8px', fontSize: 14 }}
                        onClick={() => resetStepOverride(activeStepResult.stepNumber)}
                      >
                        恢复自动窗口
                      </button>
                    )}
                  </div>

                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>当前诊断阶跃</span>
                    <select
                      className="ecm-select" style={NUM_14_STYLE} value={activeStepResult.stepNumber}
                      onChange={(e) => setSelectedStepNumber(Number(e.target.value))}
                    >
                      {activeAnalysis.steps.map((st) => (
                        <option key={st.stepNumber} value={st.stepNumber}>
                          Step #{st.stepNumber}: {st.startPotentialV.toFixed(3)} → {st.targetPotentialV.toFixed(3)} V
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="ecm-two-col" style={{ gap: 8 }}>
                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>短时 τ_min (s)</span>
                      <input
                        type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE}
                        placeholder={activeStepResult.shortTime.tauMinS !== null ? activeStepResult.shortTime.tauMinS.toFixed(2) : '自动'}
                        value={stepOverride?.shortTauMinS ?? ''}
                        onChange={(e) => updateStepOverride(activeStepResult.stepNumber, { shortTauMinS: parsePositiveOrNull(e.target.value) })}
                      />
                    </label>
                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>短时 τ_max (s)</span>
                      <input
                        type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE}
                        placeholder={activeStepResult.shortTime.tauMaxS !== null ? activeStepResult.shortTime.tauMaxS.toFixed(2) : '自动'}
                        value={stepOverride?.shortTauMaxS ?? ''}
                        onChange={(e) => updateStepOverride(activeStepResult.stepNumber, { shortTauMaxS: parsePositiveOrNull(e.target.value) })}
                      />
                    </label>
                  </div>

                  <div className="ecm-two-col" style={{ gap: 8 }}>
                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>长时 τ_min (s)</span>
                      <input
                        type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE}
                        placeholder={activeStepResult.longTime.tauMinS !== null ? activeStepResult.longTime.tauMinS.toFixed(1) : '自动'}
                        value={stepOverride?.longTauMinS ?? ''}
                        onChange={(e) => updateStepOverride(activeStepResult.stepNumber, { longTauMinS: parsePositiveOrNull(e.target.value) })}
                      />
                    </label>
                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>长时 τ_max (s)</span>
                      <input
                        type="number" min="0" step="any" className="ecm-input" style={NUM_14_STYLE}
                        placeholder={activeStepResult.longTime.tauMaxS !== null ? activeStepResult.longTime.tauMaxS.toFixed(1) : '自动'}
                        value={stepOverride?.longTauMaxS ?? ''}
                        onChange={(e) => updateStepOverride(activeStepResult.stepNumber, { longTauMaxS: parsePositiveOrNull(e.target.value) })}
                      />
                    </label>
                  </div>

                  {activeStepResult.qcMessages.length > 0 && (
                    <div className="ecm-stack" style={{ gap: 8 }}>
                      {activeStepResult.qcMessages.map((msg, idx) => (
                        <p key={idx} className="ecm-diag-note" style={BODY_14_STYLE}>{msg}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
