import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Download, FilePlus2, FlaskConical, Trash2, X } from 'lucide-react';
import { createPotentiostaticDemoDataset } from '../../adapters/potentiostatic/caDemo';
import { parseCaTransientBytes } from '../../adapters/potentiostatic/parseCaTransient';
import type { NotifyOptions } from '../../app/workbenchTypes';
import { formatCompactNumber, formatShortFileName } from '../../components/formatters';
import {
  PolarizationTransientChart,
  ShortTimeLogDecayChart,
} from '../../components/kinetics/TransferenceCharts';
import { ConfirmActionButton } from '../../components/ui/motionPrimitives';
import {
  getSpectrumFitBadgeState,
  getSpectrumSettings,
  spectrumKey,
} from '../../eis/spectrumState';
import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../../eis/types';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import {
  IDEAL_RATIO_REFERENCE_LABEL,
  type CaTransientDataset,
  type InitialCurrentMode,
  type InterfacialResistanceMode,
  type ResistanceSourceMode,
  type TransferenceAnalysisConfig,
  type TransferenceAnalysisResult,
} from '../../science/transference';
import {
  pickNativeKineticsPayloads,
  readBrowserKineticsFilePayloads,
  type KineticsRawFilePayload,
} from './kineticsState';
import {
  buildTransferenceEisPairInput,
  buildTransferenceOriginPayload,
  buildTransferenceWorkbookSheets,
  createDefaultTransferenceDatasetSettings,
  evaluateTransferenceDataset,
  findMatchingTransferenceSettings,
  mergeImportedCaDatasets,
  type TransferenceDatasetSettings,
  type TransferenceOriginPayloadV1,
} from './transferenceExport';

export {
  buildTransferenceEisPairInput,
  buildTransferenceOriginPayload,
  buildTransferenceWorkbookSheets,
  createDefaultTransferenceDatasetSettings,
  evaluateTransferenceDataset,
  findMatchingTransferenceSettings,
  mergeImportedCaDatasets,
  type TransferenceDatasetSettings,
  type TransferenceOriginPayloadV1,
};

const PROJECT_ARCHIVE_EXT_RE = /\.(?:ecproject|pulselab|ecmaster|gittdcr|json)$/i;
const SUPPORTED_CA_EXT_RE = /\.(?:mpt|txt|csv|tsv)$/i;

const HEADING_18_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.3 } as const;
const BODY_14_STYLE = { fontSize: 14, lineHeight: 1.5 } as const;
const NUM_14_STYLE = { fontSize: 14, lineHeight: 1.5, fontVariantNumeric: 'tabular-nums' } as const;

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

function parseOptionalNonNegNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const v = Number(s);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

function parseOptionalSignedNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

export interface TransferenceTabProps {
  datasets?: CaTransientDataset[];
  setDatasets?: React.Dispatch<React.SetStateAction<CaTransientDataset[]>>;
  settingsByDatasetId?: Record<string, TransferenceDatasetSettings>;
  setSettingsByDatasetId?: React.Dispatch<
    React.SetStateAction<Record<string, TransferenceDatasetSettings>>
  >;
  selectedDatasetId?: string | null;
  setSelectedDatasetId?: React.Dispatch<React.SetStateAction<string | null>>;
  eisSpectra?: readonly SpectrumData[];
  eisFitsByKey?: Record<string, FitOutcome>;
  eisSettingsByKey?: Record<string, EisSpectrumSettings>;
  eisDirtyByKey?: Record<string, boolean>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export function TransferenceTab({
  datasets: controlledDatasets,
  setDatasets: controlledSetDatasets,
  settingsByDatasetId: controlledSettings,
  setSettingsByDatasetId: controlledSetSettings,
  selectedDatasetId: controlledSelectedId,
  setSelectedDatasetId: controlledSetSelectedId,
  eisSpectra = [],
  eisFitsByKey = {},
  eisSettingsByKey = {},
  eisDirtyByKey = {},
  projectEpoch = 0,
  onNotify,
}: TransferenceTabProps) {
  const [localDatasets, setLocalDatasets] = useState<CaTransientDataset[]>([]);
  const [localSettings, setLocalSettings] = useState<Record<string, TransferenceDatasetSettings>>(
    {},
  );
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);

  const datasets = controlledDatasets ?? localDatasets;
  const setDatasets = controlledSetDatasets ?? setLocalDatasets;
  const settingsByDatasetId = controlledSettings ?? localSettings;
  const setSettingsByDatasetId = controlledSetSettings ?? setLocalSettings;
  const selectedDatasetId =
    controlledSelectedId !== undefined ? controlledSelectedId : localSelectedId;
  const setSelectedDatasetId = controlledSetSelectedId ?? setLocalSelectedId;

  const mountedRef = useRef(true);
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const datasetsRef = useRef(datasets);
  datasetsRef.current = datasets;
  const settingsRef = useRef(settingsByDatasetId);
  settingsRef.current = settingsByDatasetId;

  const importSeqRef = useRef(0);
  const importAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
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
  }, [datasets, selectedDatasetId, setSelectedDatasetId]);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.datasetId === selectedDatasetId) ?? datasets[0] ?? null,
    [datasets, selectedDatasetId],
  );

  const activeSettings = useMemo<TransferenceDatasetSettings | null>(() => {
    if (!activeDataset) return null;
    return (
      findMatchingTransferenceSettings(datasets, settingsByDatasetId, activeDataset) ??
      createDefaultTransferenceDatasetSettings(activeDataset)
    );
  }, [activeDataset, datasets, settingsByDatasetId]);

  const activeResult = useMemo<TransferenceAnalysisResult | null>(() => {
    if (!activeDataset || !activeSettings) return null;
    return evaluateTransferenceDataset({
      dataset: activeDataset,
      config: activeSettings.config,
      eisSpectra,
      eisFitsByKey,
      eisSettingsByKey,
      eisDirtyByKey,
    });
  }, [activeDataset, activeSettings, eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey]);

  const eisOptions = useMemo(
    () =>
      eisSpectra.map((sp) => {
        const key = spectrumKey(sp);
        const fit = eisFitsByKey[key] ?? null;
        const st = getSpectrumSettings(eisSettingsByKey, key);
        const badge = getSpectrumFitBadgeState(fit, st, eisDirtyByKey[key]);
        const stateTag =
          badge.state === 'unfitted'
            ? '未拟合'
            : badge.needsRefit
              ? '拟合过期需重算'
              : badge.state === 'failed'
                ? '拟合失败'
                : fit?.model_key ?? '已拟合';
        return {
          key,
          shortName: formatShortFileName(sp.metadata.file_path, 26),
          stateTag,
        };
      }),
    [eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey],
  );

  const updateActiveConfig = (patch: Partial<TransferenceAnalysisConfig>) => {
    if (!activeDataset) return;
    setSettingsByDatasetId((prev) => {
      const existing = prev[activeDataset.datasetId];
      const base =
        existing && existing.contentSignature === activeDataset.contentSignature
          ? existing
          : createDefaultTransferenceDatasetSettings(activeDataset);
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

  const commitCaPayloads = (
    payloads: readonly KineticsRawFilePayload[],
    abortController: AbortController,
    canCommit: () => boolean,
  ) => {
    const parsedList: CaTransientDataset[] = [];
    const errors: string[] = [];
    for (let i = 0; i < payloads.length; i += 1) {
      if (!canCommit()) return;
      const item = payloads[i];
      if (item.readError !== undefined) {
        errors.push(`${item.displayName}: ${item.readError}`);
        continue;
      }
      try {
        parsedList.push(
          parseCaTransientBytes(item.bytes, {
            fileName: item.displayName,
            sourcePath: item.name,
            signal: abortController.signal,
          }),
        );
      } catch (err) {
        if (!canCommit() || (err instanceof Error && err.name === 'AbortError')) return;
        errors.push(`${item.displayName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!canCommit()) return;
    if (parsedList.length > 0) {
      const merged = mergeImportedCaDatasets(datasetsRef.current, settingsRef.current, parsedList);
      datasetsRef.current = merged.datasets;
      settingsRef.current = merged.settingsByDatasetId;
      setDatasets(merged.datasets);
      setSettingsByDatasetId(merged.settingsByDatasetId);
      setSelectedDatasetId(parsedList[parsedList.length - 1].datasetId);
      onNotify(
        `成功导入 ${parsedList.length} 组恒电位极化数据${errors.length > 0 ? `（${errors.length} 个文件失败）` : ''}`,
        errors.length > 0 ? 'warn' : 'ok',
      );
    } else if (errors.length > 0) {
      onNotify(`恒电位极化文件解析失败：${errors[0]}`, 'err');
    }
  };

  const handleImportFiles = async (fileList: File[]) => {
    const validFiles = fileList.filter((f) => SUPPORTED_CA_EXT_RE.test(f.name));
    if (validFiles.length === 0) {
      if (fileList.length > 0) {
        onNotify('请选择恒电位极化文本文件 (.mpt / .txt / .csv / .tsv)', 'warn');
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
      commitCaPayloads(payloads, abortController, canCommit);
    } finally {
      if (canCommit()) setBusy(false);
    }
  };

  const handleOpenCaFiles = async () => {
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
        [{ name: 'CA Data', extensions: ['mpt', 'txt', 'csv', 'tsv'] }],
        canCommit,
      );
      if (picked === 'fallback_input') {
        setBusy(false);
        fileInputRef.current?.click();
        return;
      }
      if (!picked) return;
      commitCaPayloads(picked, abortController, canCommit);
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

    const demo = createPotentiostaticDemoDataset();
    const merged = mergeImportedCaDatasets(datasetsRef.current, settingsRef.current, [demo]);
    setDatasets(merged.datasets);
    setSettingsByDatasetId(merged.settingsByDatasetId);
    setSelectedDatasetId(demo.datasetId);
    onNotify('已加载锂对称电池 10 mV 恒电位极化与界面阻抗配对演示数据', 'ok');
  };

  const handleRemoveDataset = (datasetId: string) => {
    setDatasets((prev) => {
      const remaining = prev.filter((d) => d.datasetId !== datasetId);
      if (selectedDatasetId === datasetId) setSelectedDatasetId(remaining[0]?.datasetId ?? null);
      return remaining;
    });
    setSettingsByDatasetId((prev) => {
      const next = { ...prev };
      delete next[datasetId];
      return next;
    });
  };

  const handleExportWorkbook = async () => {
    if (!activeDataset || !activeResult) return;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;

    try {
      setBusy(true);
      const { createXlsxWorkbook } = await import('../../platform/xlsx');
      if (!canContinue()) return;
      const sheets = buildTransferenceWorkbookSheets(activeDataset, activeResult);
      const blob = await createXlsxWorkbook(sheets);
      if (!canContinue()) return;
      const stem = activeDataset.fileName.replace(/\.[^.]+$/, '') || 'bruce_vincent';
      const saved = await saveBlobWithNativeDialog(
        `${stem}_bruce_vincent_report.xlsx`,
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (!canContinue() || !saved) return;
      onNotify(`已导出 Bruce–Vincent 迁移数工作簿：${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) {
        onNotify(`导出 Excel 失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      }
    } finally {
      if (mountedRef.current && projectEpochRef.current === startedEpoch && !importAbortRef.current) {
        setBusy(false);
      }
    }
  };

  const qcTone =
    activeResult?.qcStatus === 'pass' ? 'ok' : activeResult?.qcStatus === 'review' ? 'warn' : 'err';

  return (
    <div
      className={`ecm-eis-studio ${dragOver ? 'is-drag-over' : ''}`}
      style={{ background: 'var(--ecm-surface)', fontSize: 14, height: '100%', minHeight: 0 }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        const dropped = Array.from(e.dataTransfer.files);
        if (
          dropped.some((f) => PROJECT_ARCHIVE_EXT_RE.test(f.name)) ||
          !dropped.some((f) => SUPPORTED_CA_EXT_RE.test(f.name))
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
        accept=".mpt,.txt,.csv,.tsv"
        className="sr-only"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) void handleImportFiles(picked);
        }}
      />

      <aside className="ecm-pane ecm-queue-pane">
        <div
          className="ecm-pane__header"
          style={{ padding: 16, gap: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
        >
          <h2 style={HEADING_18_STYLE}>恒电位极化队列</h2>
          <span style={{ ...NUM_14_STYLE, color: 'var(--ecm-muted)' }}>{datasets.length} 组</span>
        </div>

        <div className="ecm-queue-actions" style={{ gap: 8, padding: '12px 12px 8px' }}>
          <button
            type="button"
            className="ecm-btn ecm-btn--primary"
            style={BODY_14_STYLE}
            disabled={busy}
            onClick={() => void handleOpenCaFiles()}
          >
            <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>导入极化
          </button>
          <button type="button" className="ecm-btn" style={BODY_14_STYLE} disabled={busy} onClick={handleLoadDemo}>
            <IconBox><FlaskConical size={18} strokeWidth={1.5} /></IconBox>加载演示
          </button>
        </div>

        <div className="ecm-queue-list" style={{ gap: 8, padding: '8px 12px' }}>
          {datasets.length === 0 ? (
            <div className="ecm-empty-box" style={{ margin: '16px 4px', padding: 16, fontSize: 14 }}>
              拖入或选择 BioLogic .mpt、CHI 计时电流 .txt 或通用 .csv / .tsv 恒电位极化曲线。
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
                  onMouseLeave={() => setHoveredQueueId((c) => (c === ds.datasetId ? null : c))}
                  onFocus={() => setFocusedQueueId(ds.datasetId)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setFocusedQueueId((c) => (c === ds.datasetId ? null : c));
                    }
                  }}
                  onClick={() => setSelectedDatasetId(ds.datasetId)}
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
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleRemoveDataset(ds.datasetId);
                      }}
                    >
                      <X size={18} strokeWidth={1.5} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, color: 'var(--ecm-muted)', ...NUM_14_STYLE }}>
                    <span>{ds.timeS.length} 点</span>
                    <span>{ds.detectedDeltaVMv !== null ? `${ds.detectedDeltaVMv} mV` : '待填 ΔV'}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {datasets.length > 0 && (
          <div className="ecm-queue-footer" style={{ padding: 12 }}>
            <ConfirmActionButton
              label="清空极化队列"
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
                datasetsRef.current = [];
                settingsRef.current = {};
                setDatasets([]);
                setSettingsByDatasetId({});
                setSelectedDatasetId(null);
                onNotify(`已清空 ${snapDatasets.length} 组恒电位极化数据`, 'info', {
                  actionLabel: '撤销清空',
                  durationMs: 6000,
                  onAction: () => {
                    if (!mountedRef.current || projectEpochRef.current !== clearedEpoch) return;
                    datasetsRef.current = snapDatasets;
                    settingsRef.current = snapSettings;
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
        style={{ padding: '16px 20px 24px', gap: 16, display: 'flex', flexDirection: 'column', minWidth: 0 }}
      >
        {!activeDataset || !activeSettings || !activeResult ? (
          <div
            className="ecm-canvas-empty"
            style={{ padding: 32, gap: 16 }}
          >
            <IconBox><Activity size={18} strokeWidth={1.5} /></IconBox>
            <h3 style={HEADING_18_STYLE}>Bruce-Vincent 阳离子迁移数工作台</h3>
            <p style={{ margin: 0, color: 'var(--ecm-muted)', ...BODY_14_STYLE }}>
              导入对称电池恒电位极化 I-t 数据并配对极化前后界面电阻 R_0 / R_ss，自动完成稳态漂移与欧姆压降审计。
            </p>
            <div className="ecm-row-gap" style={{ gap: 12 }}>
              <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} onClick={() => void handleOpenCaFiles()}>
                <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>选择极化数据文件
              </button>
              <button type="button" className="ecm-btn" style={BODY_14_STYLE} onClick={handleLoadDemo}>
                <IconBox><FlaskConical size={18} strokeWidth={1.5} /></IconBox>一键加载 10 mV 锂对称电池演示
              </button>
            </div>
          </div>
        ) : (
          <>
            <div
              className="ecm-spectrum-bar"
              style={{ padding: '12px 16px', gap: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <h2 style={HEADING_18_STYLE} title={activeDataset.sourcePath ?? activeDataset.fileName}>
                  {formatShortFileName(activeDataset.fileName, 36)}
                </h2>
                <span className={`ecm-mini-pill is-${qcTone}`} style={BODY_14_STYLE}>
                  {activeResult.qcStatus === 'pass' ? '质控通过' : activeResult.qcStatus === 'review' ? '需人工复核' : '物理质控拒判'}
                </span>
              </div>
              <button
                type="button"
                className="ecm-btn ecm-btn--primary"
                style={BODY_14_STYLE}
                disabled={busy}
                onClick={() => void handleExportWorkbook()}
              >
                <IconBox><Download size={18} strokeWidth={1.5} /></IconBox>导出工作簿 (.xlsx)
              </button>
            </div>

            <div className="ecm-cc-kpi-bar" style={{ gap: 12 }}>
              <div className="ecm-cc-summary-pill" style={{ padding: '12px 16px', gap: 4 }}>
                <span style={BODY_14_STYLE}>采信迁移数 t_+,BV</span>
                <strong style={NUM_14_STYLE}>
                  {activeResult.tPlusBv !== null ? activeResult.tPlusBv.toFixed(4) : '已拒判 (—)'}
                </strong>
              </div>
              <div className="ecm-cc-summary-pill" style={{ padding: '12px 16px', gap: 4 }}>
                <span style={BODY_14_STYLE}>{IDEAL_RATIO_REFERENCE_LABEL}</span>
                <strong style={NUM_14_STYLE}>
                  {activeResult.tPlusIdeal !== null ? activeResult.tPlusIdeal.toFixed(4) : '—'}
                </strong>
              </div>
              <div className="ecm-cc-summary-pill" style={{ padding: '12px 16px', gap: 4 }}>
                <span style={BODY_14_STYLE}>I_0 → I_ss (µA)</span>
                <strong style={NUM_14_STYLE}>
                  {(activeResult.i0EffA * 1e6).toFixed(2)} → {(activeResult.issEffA * 1e6).toFixed(2)}
                </strong>
              </div>
              <div className="ecm-cc-summary-pill" style={{ padding: '12px 16px', gap: 4 }}>
                <span style={BODY_14_STYLE}>界面电阻 R_0 → R_ss (Ω)</span>
                <strong style={NUM_14_STYLE}>
                  {activeResult.r0Ohm !== null ? formatCompactNumber(activeResult.r0Ohm, 4) : '—'} →{' '}
                  {activeResult.rssOhm !== null ? formatCompactNumber(activeResult.rssOhm, 4) : '—'}
                </strong>
              </div>
            </div>

            {activeResult.diagnostics.length > 0 && (
              <div
                role="status"
                style={{
                  padding: '12px 16px',
                  borderRadius: 8,
                  border: '1px solid var(--ecm-border)',
                  background: 'var(--ecm-surface-alt, var(--ecm-surface))',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  ...NUM_14_STYLE,
                }}
              >
                {activeResult.qcStatus === 'rejected' && activeResult.rawUnclampedTPlus !== null && (
                  <strong>
                    原始未钳制代数比值 t_+,raw = {activeResult.rawUnclampedTPlus.toFixed(4)}（已拒绝采信，严禁钳制到 [0, 1]）
                  </strong>
                )}
                {activeResult.diagnostics.map((msg, i) => (
                  <div key={`diag-${i}`}>{msg}</div>
                ))}
              </div>
            )}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 372px), 1fr))',
                gap: 16,
                minWidth: 0,
              }}
            >
              <PolarizationTransientChart dataset={activeDataset} result={activeResult} />
              <ShortTimeLogDecayChart result={activeResult} />
            </div>

            <div className="ecm-table-scroll">
              <table className="ecm-data-table" style={NUM_14_STYLE}>
                <thead>
                  <tr>
                    <th>物理量 / 审计指标</th>
                    <th className="is-num">数值</th>
                    <th>来源与判据说明</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>极化偏压 ΔV</td>
                    <td className="is-num">{(activeResult.deltaVEffV * 1000 * activeResult.polaritySign).toFixed(2)} mV</td>
                    <td>|ΔV| ≤ 25 mV 满足线性小偏压区</td>
                  </tr>
                  <tr>
                    <td>初始有效驱动压差 ΔV − I_0·R_0</td>
                    <td className="is-num">
                      {activeResult.effectiveInitialDriveV !== null ? `${(activeResult.effectiveInitialDriveV * 1000).toFixed(3)} mV` : '—'}
                    </td>
                    <td>须严格 &gt; 0 mV</td>
                  </tr>
                  <tr>
                    <td>稳态有效驱动压差 ΔV − I_ss·R_ss</td>
                    <td className="is-num">
                      {activeResult.effectiveSteadyDriveV !== null ? `${(activeResult.effectiveSteadyDriveV * 1000).toFixed(3)} mV` : '—'}
                    </td>
                    <td>
                      占外加偏压比例{' '}
                      {activeResult.denominatorConditionRatio !== null
                        ? `${(activeResult.denominatorConditionRatio * 100).toFixed(2)}% (阈值 ≥ 2.0%)`
                        : '—'}
                    </td>
                  </tr>
                  <tr>
                    <td>稳态窗口漂移与噪声 RSD</td>
                    <td className="is-num">
                      {activeResult.steadyStateAudit
                        ? `${(activeResult.steadyStateAudit.relativeDrift * 100).toFixed(2)}% / ${(activeResult.steadyStateAudit.rsd * 100).toFixed(2)}%`
                        : '—'}
                    </td>
                    <td>
                      {activeResult.steadyStateAudit
                        ? `窗口 [${activeResult.steadyStateAudit.windowStartS.toFixed(1)} s, ${activeResult.steadyStateAudit.windowEndS.toFixed(1)} s] 共 ${activeResult.steadyStateAudit.pointCount} 点`
                        : '采样点不足'}
                    </td>
                  </tr>
                  <tr>
                    <td>体相欧姆电阻 R_b,0 → R_b,ss</td>
                    <td className="is-num">
                      {activeResult.rb0Ohm !== null ? `${activeResult.rb0Ohm.toFixed(2)} Ω` : '—'} →{' '}
                      {activeResult.rbSsOhm !== null ? `${activeResult.rbSsOhm.toFixed(2)} Ω` : '—'}
                    </td>
                    <td>
                      {activeResult.i0OhmicCeilingA !== null
                        ? `欧姆初值上限 ΔV/(R_b,0+R_0) = ${(activeResult.i0OhmicCeilingA * 1e6).toFixed(2)} µA`
                        : '选填 R_b,0 可核查首点采样损耗'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <aside className="ecm-pane ecm-inspector-pane">
        <div className="ecm-pane__header" style={{ padding: 16, gap: 8 }}>
          <h2 style={HEADING_18_STYLE}>迁移数模型与配对设置</h2>
        </div>

        <div className="ecm-inspector-body" style={{ padding: 16 }}>
          {!activeDataset || !activeSettings ? (
            <div style={{ color: 'var(--ecm-muted)', ...BODY_14_STYLE }}>
              选择或导入恒电位极化数据后配置偏压、界面电阻与稳态窗口。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <h3 style={HEADING_18_STYLE}>偏压与初值 I_0 口径</h3>
                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>极化偏压 ΔV (mV)</span>
                  <input
                    type="number"
                    step="0.5"
                    className="ecm-input"
                    style={NUM_14_STYLE}
                    placeholder="请输入实测偏压，如 10"
                    value={activeSettings.config.deltaVMv ?? ''}
                    onChange={(e) => {
                      const nextBias = parseOptionalSignedNumber(e.target.value);
                      updateActiveConfig({ deltaVMv: nextBias, deltaVConfirmed: nextBias !== null });
                    }}
                  />
                </label>

                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>初始电流 I_0 提取方式</span>
                  <select
                    className="ecm-select"
                    style={BODY_14_STYLE}
                    value={activeSettings.config.i0Mode}
                    onChange={(e) => updateActiveConfig({ i0Mode: e.target.value as InitialCurrentMode })}
                  >
                    <option value="header_or_first_sample">首点有效采样 / 表头初值</option>
                    <option value="short_time_log_extrapolation">短时 ln|I − I_ss| 线性反推 t → t_0⁺</option>
                  </select>
                </label>

                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>手动覆盖 I_0 (mA，留空自动提取)</span>
                  <input
                    type="number"
                    step="0.001"
                    className="ecm-input"
                    style={NUM_14_STYLE}
                    placeholder="例如 0.100"
                    value={activeSettings.config.manualI0Ma ?? ''}
                    onChange={(e) => updateActiveConfig({ manualI0Ma: parseOptionalSignedNumber(e.target.value) })}
                  />
                </label>
              </section>

              <section style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 16, borderTop: '1px solid var(--ecm-border)' }}>
                <h3 style={HEADING_18_STYLE}>极化前后界面电阻 R_0 / R_ss</h3>
                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>电阻数据来源</span>
                  <select
                    className="ecm-select"
                    style={BODY_14_STYLE}
                    value={activeSettings.config.resistanceSource}
                    onChange={(e) => updateActiveConfig({ resistanceSource: e.target.value as ResistanceSourceMode })}
                  >
                    <option value="manual">手动输入 R_0 / R_ss (Ω)</option>
                    <option value="eis_pair">配对工程 EIS 阻抗谱拟合结果</option>
                  </select>
                </label>

                {activeSettings.config.resistanceSource === 'manual' ? (
                  <>
                    <div className="ecm-two-col" style={{ gap: 8 }}>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>极化前 R_0 (Ω)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          className="ecm-input"
                          style={NUM_14_STYLE}
                          placeholder="必填"
                          value={activeSettings.config.manualR0Ohm ?? ''}
                          onChange={(e) => updateActiveConfig({ manualR0Ohm: parseOptionalNonNegNumber(e.target.value) })}
                        />
                      </label>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>极化后 R_ss (Ω)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          className="ecm-input"
                          style={NUM_14_STYLE}
                          placeholder="必填"
                          value={activeSettings.config.manualRssOhm ?? ''}
                          onChange={(e) => updateActiveConfig({ manualRssOhm: parseOptionalNonNegNumber(e.target.value) })}
                        />
                      </label>
                    </div>
                    <div className="ecm-two-col" style={{ gap: 8 }}>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>体相 R_b,0 (Ω，选填)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          className="ecm-input"
                          style={NUM_14_STYLE}
                          value={activeSettings.config.manualRb0Ohm ?? ''}
                          onChange={(e) => updateActiveConfig({ manualRb0Ohm: parseOptionalNonNegNumber(e.target.value) })}
                        />
                      </label>
                      <label className="ecm-field" style={{ gap: 4 }}>
                        <span style={BODY_14_STYLE}>体相 R_b,ss (Ω，选填)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          className="ecm-input"
                          style={NUM_14_STYLE}
                          value={activeSettings.config.manualRbSsOhm ?? ''}
                          onChange={(e) => updateActiveConfig({ manualRbSsOhm: parseOptionalNonNegNumber(e.target.value) })}
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>极化前 EIS 谱</span>
                      <select
                        className="ecm-select"
                        style={BODY_14_STYLE}
                        value={activeSettings.config.beforeEisKey ?? ''}
                        onChange={(e) => updateActiveConfig({ beforeEisKey: e.target.value || null })}
                      >
                        <option value="">请选择极化前 EIS 阻抗谱</option>
                        {eisOptions.map((opt) => (
                          <option key={`pre-${opt.key}`} value={opt.key}>
                            {opt.shortName} ({opt.stateTag})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>极化后 EIS 谱</span>
                      <select
                        className="ecm-select"
                        style={BODY_14_STYLE}
                        value={activeSettings.config.afterEisKey ?? ''}
                        onChange={(e) => updateActiveConfig({ afterEisKey: e.target.value || null })}
                      >
                        <option value="">请选择极化后 EIS 阻抗谱</option>
                        {eisOptions.map((opt) => (
                          <option key={`post-${opt.key}`} value={opt.key}>
                            {opt.shortName} ({opt.stateTag})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>统一界面电阻提取口径</span>
                      <select
                        className="ecm-select"
                        style={BODY_14_STYLE}
                        value={activeSettings.config.interfacialResistanceMode}
                        onChange={(e) =>
                          updateActiveConfig({
                            interfacialResistanceMode: e.target.value as InterfacialResistanceMode,
                          })
                        }
                      >
                        <option value="total_interfacial">总界面电阻 (Rsei + Rct / pureDcRp − Rs)</option>
                        <option value="Rct_only">仅电荷转移电阻 (Rct)</option>
                      </select>
                    </label>
                  </>
                )}
              </section>

              <section style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 16, borderTop: '1px solid var(--ecm-border)' }}>
                <h3 style={HEADING_18_STYLE}>稳态平台时间窗口</h3>
                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>起点 t_start (s)</span>
                    <input
                      type="number"
                      min="0"
                      step="10"
                      className="ecm-input"
                      style={NUM_14_STYLE}
                      placeholder="默认末 15%"
                      value={activeSettings.config.ssWindowStartS ?? ''}
                      onChange={(e) => updateActiveConfig({ ssWindowStartS: parseOptionalNonNegNumber(e.target.value) })}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>终点 t_end (s)</span>
                    <input
                      type="number"
                      min="0"
                      step="10"
                      className="ecm-input"
                      style={NUM_14_STYLE}
                      placeholder="默认曲线末端"
                      value={activeSettings.config.ssWindowEndS ?? ''}
                      onChange={(e) => updateActiveConfig({ ssWindowEndS: parseOptionalNonNegNumber(e.target.value) })}
                    />
                  </label>
                </div>
              </section>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
