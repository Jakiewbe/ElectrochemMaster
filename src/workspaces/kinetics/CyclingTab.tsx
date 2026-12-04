import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Download, FilePlus2, FlaskConical, Trash2, X } from 'lucide-react';
import {
  CYCLING_DEMO_NOMINAL_ONE_C_MA,
  createCyclingRateDemoDataset,
} from '../../adapters/cycling/cyclingDemo';
import { deriveCyclingDatasetId } from '../../adapters/cycling/parseCyclingDataset';
import { parseAndAnalyzeCyclingBytes, runCyclingAnalysisInWorker } from '../../app/cyclingWorker';
import type { NotifyOptions } from '../../app/workbenchTypes';
import { formatCompactNumber, formatShortFileName } from '../../components/formatters';
import {
  CycleRetentionChart,
  IcaDvaOverlayChart,
  VoltageProfileOverlayChart,
} from '../../components/kinetics/CyclingCharts';
import {
  ConfirmActionButton,
  SlidingIndicator,
  useSlidingIndicator,
} from '../../components/ui/motionPrimitives';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import {
  analyzeCyclingDataset,
  selectDefaultOverlayCycles,
  type CeConventionMode,
  type CyclingAnalysisConfig,
  type CyclingAnalysisResult,
  type CyclingDataset,
  type RetentionBaselineMode,
  type SavitzkyGolayWindow,
} from '../../science/cycling';
import {
  createDefaultCyclingDatasetSettings,
  pickNativeKineticsPayloads,
  readBrowserKineticsFilePayloads,
  type CyclingDatasetSettings,
  type KineticsRawFilePayload,
} from './kineticsState';

export { createDefaultCyclingDatasetSettings };
export type { CyclingDatasetSettings };

const SUPPORTED_CYCLING_EXT_RE = /\.(ndax|cex|mpt|csv|tsv|txt|xlsx)$/i;
const PROJECT_ARCHIVE_EXT_RE = /\.(ecproject|pulselab|ecmaster|gittdcr|json)$/i;
const SG_WINDOW_OPTIONS: readonly SavitzkyGolayWindow[] = [5, 7, 9, 11, 15, 21];

const HEADING_18_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.35 } as const;
const BODY_14_STYLE = { fontSize: 14 } as const;
const NUM_14_STYLE = { fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;

function IconBox({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      {children}
    </span>
  );
}

export interface CyclingTabProps {
  datasets: CyclingDataset[];
  setDatasets: React.Dispatch<React.SetStateAction<CyclingDataset[]>>;
  settingsByDatasetId: Record<string, CyclingDatasetSettings>;
  setSettingsByDatasetId: React.Dispatch<React.SetStateAction<Record<string, CyclingDatasetSettings>>>;
  selectedDatasetId: string | null;
  setSelectedDatasetId: React.Dispatch<React.SetStateAction<string | null>>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

function matrixToXlsxSheet(name: string, matrix: XlsxCellValue[][]): XlsxSheet {
  const columns = (matrix[0] ?? []).map((cell, idx) =>
    cell !== null && cell !== undefined && String(cell).trim() !== '' ? String(cell) : `Col_${idx + 1}`,
  );
  const rows = matrix.slice(1).map((row) => {
    const rec: Record<string, XlsxCellValue> = {};
    for (let c = 0; c < columns.length; c += 1) rec[columns[c]] = row[c] ?? null;
    return rec;
  });
  return { name, columns, rows };
}

export function buildCyclingWorkbookSheets(
  dataset: CyclingDataset,
  analysis: CyclingAnalysisResult,
): XlsxSheet[] {
  const ceFormulaLabel = analysis.resolvedCeConvention === 'chg_over_dchg' ? 'Q_chg / Q_dchg' : 'Q_dchg / Q_chg';
  const summaryRows: XlsxCellValue[][] = [
    [
      'Cycle', 'Q_charge (mAh)', 'Q_discharge (mAh)', 'q_charge (mAh/g)', 'q_discharge (mAh/g)',
      `CE (%) [${ceFormulaLabel}]`, 'E_charge (mWh)', 'E_discharge (mWh)', 'e_charge (Wh/kg)',
      'e_discharge (Wh/kg)', 'EE (%)', 'V_mid_charge (V)', 'V_mid_discharge (V)', 'Delta_V_mid (V)',
      'Mean_I_charge (mA)', 'Mean_I_discharge (mA)', 'Approx_C_Rate', 'Retention (%)', 'Is_Partial_Cycle', 'QC_Flags',
    ],
    ...analysis.cycleRows.map((r) => [
      r.cycleNumber, r.qChargeMah, r.qDischargeMah, r.qChargeMahPerG, r.qDischargeMahPerG,
      r.coulombicEfficiencyPct, r.energyChargeMwh, r.energyDischargeMwh,
      r.specificEnergyChargeWhPerKg, r.specificEnergyDischargeWhPerKg, r.energyEfficiencyPct,
      r.vMidChargeV, r.vMidDischargeV, r.deltaVMidV, r.meanChargeCurrentMa, r.meanDischargeCurrentMa,
      r.cRateApprox, r.retentionPct, r.isPartialCycle, r.qcFlags.join(';'),
    ]),
  ];
  const rateRows: XlsxCellValue[][] = [
    [
      'Stage', 'Start_Cycle', 'End_Cycle', 'Cycle_Count', 'Median_Current (mA)', 'Approx_C_Rate', 'Rate_Label',
      'Mean_Capacity (mAh)', 'Std_Capacity (mAh)', 'Mean_Specific_Capacity (mAh/g)',
      'Std_Specific_Capacity (mAh/g)', 'Retention_vs_Stage1 (%)', 'Recovery_vs_Initial_Low_Rate (%)',
    ],
    ...analysis.rateStages.map((s) => [
      s.stageNumber, s.startCycle, s.endCycle, s.cycleCount, s.medianCurrentMa, s.cRateApprox,
      s.cRateLabel, s.meanCapacityMah, s.stdCapacityMah, s.meanSpecificCapacityMahPerG,
      s.stdSpecificCapacityMahPerG, s.retentionVsStage1Pct, s.recoveryVsInitialLowRatePct,
    ]),
  ];
  const profileRows: XlsxCellValue[][] = [
    ['Cycle', 'Polarity', 'Point_Index', 'Voltage (V)', 'Capacity (mAh)', 'Specific_Capacity (mAh/g)'],
  ];
  for (const prof of analysis.voltageProfiles) {
    for (let i = 0; i < prof.voltageV.length; i += 1) {
      profileRows.push([
        prof.cycleNumber, prof.polarity, i + 1, prof.voltageV[i], prof.capacityMah[i] ?? null,
        prof.specificCapacityMahPerG ? prof.specificCapacityMahPerG[i] ?? null : null,
      ]);
    }
  }
  const icaRows: XlsxCellValue[][] = [[
    'Cycle', 'Polarity', 'Voltage_Grid (V)', `dQ_dV (${analysis.icaDvaCurves[0]?.icaUnit ?? 'mAh/V'})`,
    `Capacity_Grid (${analysis.capacityUnit})`, `dV_dQ (${analysis.icaDvaCurves[0]?.dvaUnit ?? 'V/mAh'})`,
    'Effective_Bin (mV)', 'SG_Window', 'Stripped_CV_Points', 'QC_Flags',
  ]];
  for (const curve of analysis.icaDvaCurves) {
    const maxLen = Math.max(curve.voltageGridV.length, curve.capacityGridQ.length);
    const qcText = curve.qcFlags.join(';');
    for (let i = 0; i < maxLen; i += 1) {
      icaRows.push([
        curve.cycleNumber, curve.polarity, curve.voltageGridV[i] ?? null, curve.dQdV[i] ?? null,
        curve.capacityGridQ[i] ?? null, curve.dVdQ[i] ?? null,
        i === 0 ? curve.effectiveBinMv : null, i === 0 ? curve.effectiveSgWindow : null,
        i === 0 ? curve.strippedCvPoints : null, i === 0 ? qcText : null,
      ]);
    }
  }
  const peakRows: XlsxCellValue[][] = [
    ['Cycle', 'Polarity', 'Peak_Order', 'Peak_Voltage (V)', 'Peak_Height', 'Height_Unit', 'FWHM (mV)', 'Peak_Area', 'Area_Unit', 'Shift_vs_Ref_Cycle (mV)'],
    ...analysis.icaPeaks.map((p) => [
      p.cycleNumber, p.polarity, p.peakOrder, p.peakVoltageV, p.peakHeight, p.heightUnit,
      p.fwhmMv, p.area, p.areaUnit, p.shiftMvVsRefCycle,
    ]),
  ];
  const metaRows: XlsxCellValue[][] = [
    ['Property', 'Value'], ['File_Name', dataset.fileName], ['Dataset_ID', dataset.datasetId],
    ['Content_Signature', dataset.contentSignature], ['Source_Format', dataset.sourceFormat],
    ['Capacity_Accumulation_Convention', dataset.capacityConvention], ['Cycle_Number_Source', dataset.cycleNumberSource],
    ['Resolved_CE_Convention', ceFormulaLabel], ['Effective_Active_Mass_mg', analysis.effectiveActiveMassMg],
    ['Baseline_Cycle_Used', analysis.baselineCycleUsed], ['Total_Cycles', dataset.cycleNumbers.length],
  ];
  return [
    matrixToXlsxSheet('Cycle_Summary', summaryRows), matrixToXlsxSheet('Rate_Stages', rateRows),
    matrixToXlsxSheet('ICA_Peaks', peakRows), matrixToXlsxSheet('ICA_DVA_Curves', icaRows),
    matrixToXlsxSheet('Voltage_Profiles', profileRows), matrixToXlsxSheet('Metadata', metaRows),
  ];
}

const CONVENTION_LABELS: Record<CyclingDataset['capacityConvention'], string> = {
  per_step_or_half_cycle: '单步清零容量',
  per_cycle_reset: '单圈清零容量',
  experiment_cumulative: '跨圈累计容量差分',
  integrated_current_time: 'I–t 梯形积分容量',
};

const cyclingDatasetKey = (ds: CyclingDataset): string =>
  (ds.sourcePath && ds.sourcePath.trim() ? ds.sourcePath : ds.fileName).trim().replace(/\\/g, '/').toLowerCase();

function findMatchingSettingsEntry(
  allDatasets: readonly CyclingDataset[],
  settingsMap: Record<string, CyclingDatasetSettings>,
  nextDs: CyclingDataset,
  batchPeers: readonly CyclingDataset[] = [nextDs],
): CyclingDatasetSettings | undefined {
  const direct = settingsMap[nextDs.datasetId];
  if (direct && direct.contentSignature === nextDs.contentSignature) return direct;
  const bareLower = nextDs.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase();
  const matchesSigBase = (p: CyclingDataset) =>
    p.contentSignature === nextDs.contentSignature && p.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase() === bareLower;
  if (batchPeers.filter(matchesSigBase).length !== 1) return undefined;
  const isUnpathed = (d: CyclingDataset) => !d.sourcePath || !d.sourcePath.replace(/\\/g, '/').includes('/');
  if (allDatasets.filter((d) => isUnpathed(d) && matchesSigBase(d)).length > 1) return undefined;
  const distinctPathedKeys = new Set<string>();
  for (const item of [...allDatasets, ...batchPeers]) {
    if (!matchesSigBase(item)) continue;
    const sp = (item.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) distinctPathedKeys.add(sp.toLowerCase());
  }
  if (distinctPathedKeys.size > 1) return undefined;
  if (allDatasets.some((d) => (d as CyclingDataset & { ambiguousLegacy?: boolean }).ambiguousLegacy && matchesSigBase(d))) {
    return undefined;
  }
  const activeIds = new Set(allDatasets.map((d) => d.datasetId));
  const bareLegacyHashedId = deriveCyclingDatasetId(bareLower);
  for (const [oldKey, entry] of Object.entries(settingsMap)) {
    if (activeIds.has(oldKey) || !entry || entry.contentSignature !== nextDs.contentSignature) continue;
    if (oldKey === bareLower || oldKey === bareLegacyHashedId) return { ...entry, datasetId: nextDs.datasetId };
  }
  return undefined;
}

export function CyclingTab({
  datasets, setDatasets, settingsByDatasetId, setSettingsByDatasetId,
  selectedDatasetId, setSelectedDatasetId, projectEpoch = 0, onNotify,
}: CyclingTabProps) {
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
  const tableTabRef = useRef<HTMLDivElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [activeTable, setActiveTable] = useState<'cycles' | 'stages' | 'peaks'>('cycles');
  const [hoveredQueueId, setHoveredQueueId] = useState<string | null>(null);
  const [focusedQueueId, setFocusedQueueId] = useState<string | null>(null);
  const [hoveredCycleRow, setHoveredCycleRow] = useState<number | null>(null);
  const [focusedCycleRow, setFocusedCycleRow] = useState<number | null>(null);
  const [analysisByKey, setAnalysisByKey] = useState<Record<string, CyclingAnalysisResult>>({});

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
    setAnalysisByKey({});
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
      const next: Record<string, CyclingDatasetSettings> = {};
      for (const ds of datasets) {
        const matched = findMatchingSettingsEntry(datasets, prev, ds);
        if (matched) {
          next[ds.datasetId] = matched;
          if (prev[ds.datasetId] !== matched) mutated = true;
        } else {
          next[ds.datasetId] = createDefaultCyclingDatasetSettings(ds);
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
  const activeSettings = useMemo<CyclingDatasetSettings | null>(() => {
    if (!activeDataset) return null;
    return (
      findMatchingSettingsEntry(datasets, settingsByDatasetId, activeDataset) ??
      createDefaultCyclingDatasetSettings(activeDataset)
    );
  }, [activeDataset, datasets, settingsByDatasetId]);
  const cacheKey = useMemo(
    () => (activeDataset && activeSettings ? `${activeDataset.datasetId}:${activeDataset.contentSignature}:${JSON.stringify(activeSettings.config)}` : null),
    [activeDataset, activeSettings],
  );

  useEffect(() => {
    if (!activeDataset || !activeSettings || !cacheKey || analysisByKey[cacheKey]) return;
    const startedEpoch = projectEpochRef.current;
    const abortCtrl = new AbortController();
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch && !abortCtrl.signal.aborted;
    void (async () => {
      try {
        const result = await runCyclingAnalysisInWorker({ dataset: activeDataset, config: activeSettings.config, signal: abortCtrl.signal });
        if (canContinue()) setAnalysisByKey((prev) => ({ ...prev, [cacheKey]: result }));
      } catch {
        if (canContinue()) {
          const fallback = analyzeCyclingDataset(activeDataset, activeSettings.config);
          setAnalysisByKey((prev) => ({ ...prev, [cacheKey]: fallback }));
        }
      }
    })();
    return () => abortCtrl.abort();
  }, [activeDataset, activeSettings, cacheKey, analysisByKey]);

  const activeAnalysis = useMemo<CyclingAnalysisResult | null>(
    () => (activeDataset && activeSettings && cacheKey ? analysisByKey[cacheKey] ?? analyzeCyclingDataset(activeDataset, activeSettings.config) : null),
    [activeDataset, activeSettings, cacheKey, analysisByKey],
  );
  const tableIndicator = useSlidingIndicator(tableTabRef, activeDataset ? activeTable : null, [Boolean(activeDataset)]);

  const updateActiveConfig = (patch: Partial<CyclingAnalysisConfig>) => {
    if (!activeDataset) return;
    setSettingsByDatasetId((prev) => {
      const base = prev[activeDataset.datasetId]?.contentSignature === activeDataset.contentSignature
        ? prev[activeDataset.datasetId] : createDefaultCyclingDatasetSettings(activeDataset);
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

  const toggleOverlayCycle = (cycleNumber: number) => {
    if (!activeSettings) return;
    const current = new Set(activeSettings.config.selectedOverlayCycles);
    if (current.has(cycleNumber)) {
      if (current.size <= 1) return;
      current.delete(cycleNumber);
    } else {
      current.add(cycleNumber);
    }
    updateActiveConfig({ selectedOverlayCycles: [...current].sort((a, b) => a - b) });
  };

  const importRawPayloads = async (
    payloads: readonly KineticsRawFilePayload[],
    abortController: AbortController,
    canCommit: () => boolean,
  ) => {
    const imported: Array<{
      dataset: CyclingDataset;
      defaultSettings: CyclingDatasetSettings;
      analysisForConfig: { config: CyclingAnalysisConfig; analysis: CyclingAnalysisResult };
    }> = [];
    const errors: string[] = [];

    for (const item of payloads) {
      if (!canCommit()) return;
      if (item.readError !== undefined) {
        errors.push(`${item.displayName}: ${item.readError}`);
        continue;
      }
      try {
        const candidateId = deriveCyclingDatasetId(item.name);
        const priorEntry = settingsRef.current[candidateId];
        const { dataset, analysis } = await parseAndAnalyzeCyclingBytes({
          fileName: item.name,
          bytes: item.bytes,
          configOverrides: priorEntry?.config,
          signal: abortController.signal,
        });
        if (!canCommit()) return;
        const defaultSettings = createDefaultCyclingDatasetSettings(dataset);
        imported.push({
          dataset,
          defaultSettings,
          analysisForConfig: {
            config: priorEntry?.config ?? defaultSettings.config,
            analysis,
          },
        });
      } catch (err) {
        if (!canCommit() || (err instanceof Error && err.name === 'AbortError')) return;
        errors.push(`${item.displayName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (!canCommit()) return;
    if (imported.length > 0) {
      const batchDatasets = imported.map((item) => item.dataset);
      const replacedKeys = new Set(batchDatasets.map((ds) => cyclingDatasetKey(ds)));
      const pathedKeysBySigBase = new Map<string, Set<string>>();
      for (const ds of [...datasetsRef.current, ...batchDatasets]) {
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
          if (replacedKeys.has(cyclingDatasetKey(d))) return false;
          const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
          const isAmb = Boolean((d as CyclingDataset & { ambiguousLegacy?: boolean }).ambiguousLegacy);
          const k = `${d.contentSignature}\0${d.fileName.toLowerCase()}`;
          if (
            !hasDir &&
            !isAmb &&
            (pathedKeysBySigBase.get(k)?.size ?? 0) === 1 &&
            unpathedPrevCountBySigBase.get(k) === 1 &&
            batchDatasets.some((inc) => `${inc.contentSignature}\0${inc.fileName.toLowerCase()}` === k)
          ) {
            return false;
          }
          return !batchDatasets.some((ds) => ds.datasetId === d.datasetId);
        })
        .map((d) => {
          const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
          const k = `${d.contentSignature}\0${d.fileName.toLowerCase()}`;
          return !hasDir && (pathedKeysBySigBase.get(k)?.size ?? 0) > 1
            ? ({ ...d, ambiguousLegacy: true } as CyclingDataset)
            : d;
        });
      const nextDatasets = [...keptPrev, ...batchDatasets];
      datasetsRef.current = nextDatasets;
      setDatasets(nextDatasets);
      setSettingsByDatasetId((prev) => {
        const next: Record<string, CyclingDatasetSettings> = {};
        for (const d of keptPrev) {
          const ex = prev[d.datasetId];
          next[d.datasetId] =
            ex && ex.contentSignature === d.contentSignature
              ? ex
              : createDefaultCyclingDatasetSettings(d);
        }
        for (const item of imported) {
          const id = item.dataset.datasetId;
          const matched = findMatchingSettingsEntry(keptPrev, prev, item.dataset, batchDatasets);
          next[id] = matched ?? item.defaultSettings;
        }
        return next;
      });
      setAnalysisByKey((prev) => {
        const next = { ...prev };
        for (const item of imported) {
          const id = item.dataset.datasetId;
          const matched = findMatchingSettingsEntry(
            keptPrev,
            settingsRef.current,
            item.dataset,
            batchDatasets,
          );
          const finalConfig = matched ? matched.config : item.defaultSettings.config;
          const finalAnalysis =
            finalConfig === item.analysisForConfig.config
              ? item.analysisForConfig.analysis
              : analyzeCyclingDataset(item.dataset, finalConfig);
          const k = `${id}:${item.dataset.contentSignature}:${JSON.stringify(finalConfig)}`;
          next[k] = finalAnalysis;
        }
        return next;
      });
      setSelectedDatasetId(imported[imported.length - 1].dataset.datasetId);
      onNotify(
        `成功导入 ${imported.length} 组循环/倍率测试数据${errors.length > 0 ? `（${errors.length} 个文件失败）` : ''}`,
        errors.length > 0 ? 'warn' : 'ok',
      );
    } else if (errors.length > 0) {
      onNotify(`循环数据解析失败：${errors[0]}`, 'err');
    }
  };

  const handleImportFiles = async (fileList: File[]) => {
    const validFiles = fileList.filter((f) => SUPPORTED_CYCLING_EXT_RE.test(f.name));
    if (validFiles.length === 0) {
      if (fileList.length > 0) {
        onNotify('请选择受支持的充放电数据文件 (.ndax / .cex / .mpt / .csv / .tsv / .txt / .xlsx)', 'warn');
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
      await importRawPayloads(payloads, abortController, canCommit);
    } finally {
      if (canCommit()) setBusy(false);
    }
  };

  const handleOpenCyclingFiles = async () => {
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
        [{ name: 'Cycling Data', extensions: ['ndax', 'cex', 'mpt', 'csv', 'tsv', 'txt', 'xlsx'] }],
        canCommit,
      );
      if (picked === 'fallback_input') {
        setBusy(false);
        fileInputRef.current?.click();
        return;
      }
      if (!picked) return;
      await importRawPayloads(picked, abortController, canCommit);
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

    const demoDataset = createCyclingRateDemoDataset();
    const defaultDemoSettings = createDefaultCyclingDatasetSettings(demoDataset, {
      nominalOneCMa: CYCLING_DEMO_NOMINAL_ONE_C_MA,
      selectedOverlayCycles: [1, 4, 7, 10, 14, 25],
    });
    const existing = settingsRef.current[demoDataset.datasetId];
    const effectiveSettings =
      existing && existing.contentSignature === demoDataset.contentSignature
        ? existing
        : defaultDemoSettings;
    const demoAnalysis = analyzeCyclingDataset(demoDataset, effectiveSettings.config);

    setDatasets((prev) => [...prev.filter((d) => d.datasetId !== demoDataset.datasetId), demoDataset]);
    setSettingsByDatasetId((prev) => ({
      ...prev,
      [demoDataset.datasetId]:
        prev[demoDataset.datasetId]?.contentSignature === demoDataset.contentSignature
          ? prev[demoDataset.datasetId]
          : defaultDemoSettings,
    }));
    const demoKey = `${demoDataset.datasetId}:${demoDataset.contentSignature}:${JSON.stringify(effectiveSettings.config)}`;
    setAnalysisByKey((prev) => ({ ...prev, [demoKey]: demoAnalysis }));
    setSelectedDatasetId(demoDataset.datasetId);
    onNotify('已加载 25 圈双平台正极倍率恢复 + 循环极化演变演示数据', 'ok');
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

  const handleExportXlsx = async () => {
    if (!activeDataset || !activeAnalysis) return;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;

    try {
      setBusy(true);
      const { createXlsxWorkbook } = await import('../../platform/xlsx');
      if (!canContinue()) return;

      const sheets = buildCyclingWorkbookSheets(activeDataset, activeAnalysis);
      const blob = await createXlsxWorkbook(sheets);
      if (!canContinue()) return;

      const stem = activeDataset.fileName.replace(/\.[^.]+$/, '') || 'cycling_analysis';
      const savedPath = await saveBlobWithNativeDialog(
        `${stem}_cycling_ica_report.xlsx`,
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (!canContinue() || !savedPath) return;
      onNotify(`已导出循环与微分容量分析工作簿：${savedPath}`, 'ok');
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

  const kpiSummary = useMemo(() => {
    if (!activeAnalysis || activeAnalysis.cycleRows.length === 0) return null;
    const completeRows = activeAnalysis.cycleRows.filter((r) => !r.isPartialCycle);
    const firstRow = completeRows[0] ?? activeAnalysis.cycleRows[0];
    const lastRow = completeRows[completeRows.length - 1] ?? activeAnalysis.cycleRows[activeAnalysis.cycleRows.length - 1];
    const useSpecific = activeAnalysis.capacityUnit === 'mAh/g';
    const capOf = (row: typeof firstRow) =>
      activeAnalysis.primaryReversiblePolarity === 'charge'
        ? useSpecific ? row.qChargeMahPerG : row.qChargeMah
        : useSpecific ? row.qDischargeMahPerG : row.qDischargeMah;

    const recoveryStage = activeAnalysis.rateStages.find((s) => s.recoveryVsInitialLowRatePct !== null);
    const steadyCeVals = completeRows
      .slice(completeRows.length > 1 ? 1 : 0)
      .map((r) => r.coulombicEfficiencyPct)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const meanCe =
      steadyCeVals.length > 0
        ? steadyCeVals.reduce((a, b) => a + b, 0) / steadyCeVals.length
        : firstRow.coulombicEfficiencyPct;

    return {
      initialCap: capOf(firstRow),
      finalCap: capOf(lastRow),
      finalCycle: lastRow.cycleNumber,
      finalRetentionPct: lastRow.retentionPct,
      meanCePct: meanCe,
      recoveryPct: recoveryStage?.recoveryVsInitialLowRatePct ?? null,
    };
  }, [activeAnalysis]);

  return (
    <div
      className="ecm-eis-studio"
      style={{ background: 'var(--ecm-surface)', fontSize: 14 }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        const dropped = Array.from(e.dataTransfer.files);
        if (
          dropped.some((f) => PROJECT_ARCHIVE_EXT_RE.test(f.name)) ||
          !dropped.some((f) => SUPPORTED_CYCLING_EXT_RE.test(f.name))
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
        accept=".ndax,.cex,.mpt,.csv,.tsv,.txt,.xlsx"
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
            <h2 style={HEADING_18_STYLE}>循环与倍率队列</h2>
            <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--ecm-muted)', fontVariantNumeric: 'tabular-nums' }}>
              {datasets.length} 组测试数据
            </p>
          </div>
        </div>

        <div className="ecm-queue-actions" style={{ gap: 8, padding: '12px 12px 8px' }}>
          <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleOpenCyclingFiles()}>
            <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>导入数据
          </button>
          <button type="button" className="ecm-btn" style={BODY_14_STYLE} disabled={busy} onClick={handleLoadDemo}>
            <IconBox><FlaskConical size={18} strokeWidth={1.5} /></IconBox>加载演示
          </button>
        </div>

        <div className="ecm-queue-list" style={{ gap: 8, padding: '8px 12px' }}>
          {datasets.length === 0 ? (
            <div className="ecm-empty-box" style={{ margin: '16px 4px', padding: 16, fontSize: 14 }}>
              支持拖入或选择新威 `.ndax`、蓝电 `.cex`、BioLogic `.mpt` 及 `.csv/.xlsx` 多圈充放电记录。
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
                      onClick={(e) => { e.stopPropagation(); handleRemoveDataset(ds.datasetId); }}
                    >
                      <X size={18} strokeWidth={1.5} />
                    </button>
                  </div>
                  <div className="ecm-queue-item__meta" style={{ gap: 8, fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>
                    <span>{ds.cycleNumbers.length} 圈</span>
                    <span>{CONVENTION_LABELS[ds.capacityConvention]}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {datasets.length > 0 && (
          <div className="ecm-queue-footer" style={{ padding: 12 }}>
            <ConfirmActionButton
              label="清空循环队列"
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
                onNotify(`已清空 ${snapDatasets.length} 组循环数据`, 'info', {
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
            <h3 style={HEADING_18_STYLE}>长循环寿命、倍率阶梯恢复与微分容量极化诊断</h3>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>
              自动识别单步清零、单圈清零、跨圈累计容量差分与电流积分四类仪器记录范式，同步解析循环保持率、倍率恢复率、多圈 V–Q 极化演变与 Savitzky–Golay 二阶解析导数 ICA (dQ/dV) / DVA (dV/dQ)。
            </p>
            <div className="ecm-row-gap" style={{ gap: 12 }}>
              <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} disabled={busy} onClick={handleLoadDemo}>
                <IconBox><FlaskConical size={18} strokeWidth={1.5} /></IconBox>加载循环与倍率演示
              </button>
              <button type="button" className="ecm-btn" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleOpenCyclingFiles()}>
                <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>选择本地测试文件
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ecm-spectrum-bar" style={{ padding: '12px 16px', gap: 12 }}>
              <div className="ecm-spectrum-bar__title" style={{ gap: 8 }}>
                <strong style={HEADING_18_STYLE}>{activeDataset.fileName}</strong>
                <span className="ecm-meta-chip" style={NUM_14_STYLE}>{activeDataset.cycleNumbers.length} Cycles</span>
                <span className="ecm-meta-chip" style={BODY_14_STYLE}>{CONVENTION_LABELS[activeDataset.capacityConvention]}</span>
                <span className="ecm-meta-chip" style={NUM_14_STYLE}>
                  CE: {activeAnalysis.resolvedCeConvention === 'chg_over_dchg' ? 'Q_chg / Q_dchg' : 'Q_dchg / Q_chg'}
                </span>
              </div>
              <button type="button" className="ecm-btn ecm-btn--primary" style={BODY_14_STYLE} disabled={busy} onClick={() => void handleExportXlsx()}>
                <IconBox><Download size={18} strokeWidth={1.5} /></IconBox>导出分析工作簿 (.xlsx)
              </button>
            </div>

            {kpiSummary && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(156px, 1fr))', gap: 12 }}>
                <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                  <small style={BODY_14_STYLE}>首圈可逆容量</small>
                  <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {formatCompactNumber(kpiSummary.initialCap, 4)} {activeAnalysis.capacityUnit}
                  </strong>
                </div>
                <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                  <small style={NUM_14_STYLE}>末圈容量 (C{kpiSummary.finalCycle})</small>
                  <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {formatCompactNumber(kpiSummary.finalCap, 4)} {activeAnalysis.capacityUnit}
                  </strong>
                </div>
                <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                  <small style={NUM_14_STYLE}>容量保持率 (vs C{activeAnalysis.baselineCycleUsed ?? 1})</small>
                  <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {formatCompactNumber(kpiSummary.finalRetentionPct, 4)}%
                  </strong>
                </div>
                <div className="ecm-kpi-tile" style={{ padding: '12px 16px', gap: 4 }}>
                  <small style={BODY_14_STYLE}>{kpiSummary.recoveryPct !== null ? '低倍率容量恢复率' : '稳定期平均库仑效率'}</small>
                  <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {formatCompactNumber(kpiSummary.recoveryPct !== null ? kpiSummary.recoveryPct : kpiSummary.meanCePct, 4)}%
                  </strong>
                </div>
              </div>
            )}

            <CycleRetentionChart
              cycleRows={activeAnalysis.cycleRows}
              rateStages={activeAnalysis.rateStages}
              capacityUnit={activeAnalysis.capacityUnit}
              resolvedCeConvention={activeAnalysis.resolvedCeConvention}
              selectedOverlayCycles={activeAnalysis.selectedOverlayCycles}
              onToggleOverlayCycle={toggleOverlayCycle}
            />
            <VoltageProfileOverlayChart profiles={activeAnalysis.voltageProfiles} capacityUnit={activeAnalysis.capacityUnit} />
            <IcaDvaOverlayChart curves={activeAnalysis.icaDvaCurves} peaks={activeAnalysis.icaPeaks} />

            <div className="ecm-chart-card" style={{ padding: 16, gap: 12 }}>
              <div className="ecm-chart-card__head" style={{ gap: 12 }}>
                <strong style={HEADING_18_STYLE}>定量指标汇总表</strong>
                <div ref={tableTabRef} className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill">
                  <SlidingIndicator metrics={tableIndicator} />
                  <button type="button" data-tab-key="cycles" style={NUM_14_STYLE} className={activeTable === 'cycles' ? 'is-active' : ''} onClick={() => setActiveTable('cycles')}>
                    逐圈指标 ({activeAnalysis.cycleRows.length})
                  </button>
                  <button type="button" data-tab-key="stages" style={NUM_14_STYLE} className={activeTable === 'stages' ? 'is-active' : ''} onClick={() => setActiveTable('stages')}>
                    倍率阶梯 ({activeAnalysis.rateStages.length})
                  </button>
                  <button type="button" data-tab-key="peaks" style={NUM_14_STYLE} className={activeTable === 'peaks' ? 'is-active' : ''} onClick={() => setActiveTable('peaks')}>
                    ICA 相变峰追踪 ({activeAnalysis.icaPeaks.length})
                  </button>
                </div>
              </div>

              <div className="ecm-table-scroll">
                {activeTable === 'cycles' && (
                  <table className="ecm-data-table" style={NUM_14_STYLE}>
                    <thead>
                      <tr>
                        <th>圈数</th>
                        <th className="is-num">充电 ({activeAnalysis.capacityUnit})</th>
                        <th className="is-num">放电 ({activeAnalysis.capacityUnit})</th>
                        <th className="is-num">CE (%)</th>
                        <th className="is-num">保持率 (%)</th>
                        <th className="is-num">EE (%)</th>
                        <th className="is-num">ΔV_mid (mV)</th>
                        <th className="is-num">叠加</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeAnalysis.cycleRows.map((row) => {
                        const useSpec = activeAnalysis.capacityUnit === 'mAh/g';
                        const isChecked = activeAnalysis.selectedOverlayCycles.includes(row.cycleNumber);
                        const showAction = isChecked || hoveredCycleRow === row.cycleNumber || focusedCycleRow === row.cycleNumber;
                        return (
                          <tr
                            key={row.cycleNumber}
                            className={isChecked ? 'is-selected-row' : ''}
                            onMouseEnter={() => setHoveredCycleRow(row.cycleNumber)}
                            onMouseLeave={() => setHoveredCycleRow((c) => (c === row.cycleNumber ? null : c))}
                            onFocus={() => setFocusedCycleRow(row.cycleNumber)}
                            onBlur={(e) => {
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                setFocusedCycleRow((c) => (c === row.cycleNumber ? null : c));
                              }
                            }}
                          >
                            <td className="is-num">#{row.cycleNumber}</td>
                            <td className="is-num">{formatCompactNumber(useSpec ? row.qChargeMahPerG : row.qChargeMah, 4)}</td>
                            <td className="is-num">{formatCompactNumber(useSpec ? row.qDischargeMahPerG : row.qDischargeMah, 4)}</td>
                            <td className="is-num">{formatCompactNumber(row.coulombicEfficiencyPct, 4)}</td>
                            <td className="is-num">{formatCompactNumber(row.retentionPct, 4)}</td>
                            <td className="is-num">{formatCompactNumber(row.energyEfficiencyPct, 4)}</td>
                            <td className="is-num">{row.deltaVMidV !== null ? (row.deltaVMidV * 1000).toFixed(1) : '—'}</td>
                            <td className="is-num">
                              <button
                                type="button"
                                className={`ecm-chip-btn ${isChecked ? 'is-active' : ''}`}
                                style={{ padding: '4px 8px', fontSize: 14, opacity: showAction ? 1 : 0, pointerEvents: showAction ? 'auto' : 'none' }}
                                onClick={() => toggleOverlayCycle(row.cycleNumber)}
                              >
                                {isChecked ? '已叠加' : '叠加'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}

                {activeTable === 'stages' && (
                  <table className="ecm-data-table" style={NUM_14_STYLE}>
                    <thead>
                      <tr>
                        <th>阶段</th><th>圈数范围</th><th>倍率 / 电流</th>
                        <th className="is-num">均值 ({activeAnalysis.capacityUnit})</th>
                        <th className="is-num">标准差</th><th className="is-num">相对首阶 (%)</th><th className="is-num">恢复率 (%)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeAnalysis.rateStages.map((s) => {
                        const useSpec = activeAnalysis.capacityUnit === 'mAh/g';
                        return (
                          <tr key={s.stageNumber}>
                            <td>Stage {s.stageNumber}</td>
                            <td>C{s.startCycle}–C{s.endCycle} ({s.cycleCount})</td>
                            <td>{s.cRateLabel}</td>
                            <td className="is-num">{formatCompactNumber(useSpec ? s.meanSpecificCapacityMahPerG : s.meanCapacityMah, 4)}</td>
                            <td className="is-num">{formatCompactNumber(useSpec ? s.stdSpecificCapacityMahPerG : s.stdCapacityMah, 3)}</td>
                            <td className="is-num">{formatCompactNumber(s.retentionVsStage1Pct, 4)}</td>
                            <td className="is-num">
                              {s.recoveryVsInitialLowRatePct !== null ? `${formatCompactNumber(s.recoveryVsInitialLowRatePct, 4)}%` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}

                {activeTable === 'peaks' && (
                  <table className="ecm-data-table" style={NUM_14_STYLE}>
                    <thead>
                      <tr>
                        <th>圈数</th><th>方向</th><th>峰序</th>
                        <th className="is-num">峰电位 E (V)</th>
                        <th className="is-num">峰高 ({activeAnalysis.icaPeaks[0]?.heightUnit ?? 'dQ/dV'})</th>
                        <th className="is-num">FWHM (mV)</th>
                        <th className="is-num">峰面积 ({activeAnalysis.capacityUnit})</th>
                        <th className="is-num">漂移 ΔE (mV)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeAnalysis.icaPeaks.map((pk) => (
                        <tr key={`${pk.cycleNumber}-${pk.polarity}-${pk.peakOrder}`}>
                          <td className="is-num">#{pk.cycleNumber}</td>
                          <td>{pk.polarity === 'charge' ? '充电支路' : '放电支路'}</td>
                          <td className="is-num">P{pk.peakOrder}</td>
                          <td className="is-num">{pk.peakVoltageV.toFixed(4)}</td>
                          <td className="is-num">{formatCompactNumber(pk.peakHeight, 4)}</td>
                          <td className="is-num">{pk.fwhmMv.toFixed(1)}</td>
                          <td className="is-num">{formatCompactNumber(pk.area, 4)}</td>
                          <td className="is-num">
                            {pk.shiftMvVsRefCycle !== null ? `${pk.shiftMvVsRefCycle >= 0 ? '+' : ''}${pk.shiftMvVsRefCycle.toFixed(1)}` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      <aside className="ecm-pane ecm-inspector-pane">
        <div className="ecm-pane__header" style={{ padding: 16, gap: 8 }}>
          <div>
            <h2 style={HEADING_18_STYLE}>分析参数与代表圈</h2>
            <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--ecm-muted)' }}>修改后由后台 Worker 实时重算</p>
          </div>
        </div>

        <div className="ecm-inspector-body" style={{ padding: 12 }}>
          {!activeDataset || !activeSettings || !activeAnalysis ? (
            <div className="ecm-empty-inline" style={BODY_14_STYLE}>选择或加载一组循环数据后配置活性质量与 ICA 微分参数。</div>
          ) : (
            <div className="ecm-stack" style={{ gap: 12 }}>
              <div className="ecm-section-box" style={{ padding: 12, gap: 12 }}>
                <div className="ecm-section-head"><strong style={HEADING_18_STYLE}>归一化与效率口径</strong></div>
                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>活性质量 m (mg)</span>
                    <input
                      type="number" min="0" step="0.1" className="ecm-input" style={NUM_14_STYLE} placeholder="未填按 mAh"
                      value={activeSettings.config.activeMassMg ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const val = raw === '' ? null : Number(raw);
                        updateActiveConfig({ activeMassMg: val !== null && Number.isFinite(val) && val > 0 ? val : null });
                      }}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>标称 1C 电流 (mA)</span>
                    <input
                      type="number" min="0" step="0.1" className="ecm-input" style={NUM_14_STYLE} placeholder="选填折算 C 倍率"
                      value={activeSettings.config.nominalOneCMa ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const val = raw === '' ? null : Number(raw);
                        updateActiveConfig({ nominalOneCMa: val !== null && Number.isFinite(val) && val > 0 ? val : null });
                      }}
                    />
                  </label>
                </div>

                <label className="ecm-field" style={{ gap: 4 }}>
                  <span style={BODY_14_STYLE}>库仑效率与主可逆支路口径</span>
                  <select
                    className="ecm-select" style={BODY_14_STYLE}
                    value={activeSettings.config.ceConvention === 'chg_over_dchg' ? 'chg_over_dchg' : 'dchg_over_chg'}
                    onChange={(e) => updateActiveConfig({ ceConvention: e.target.value as CeConventionMode })}
                  >
                    <option value="dchg_over_chg">全电池 / 正极标准口径：Q_dchg / Q_chg</option>
                    <option value="chg_over_dchg">负极半电池（嵌锂后脱锂口径）：Q_chg / Q_dchg</option>
                  </select>
                </label>

                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>保持率基准圈</span>
                    <select
                      className="ecm-select" style={BODY_14_STYLE} value={activeSettings.config.retentionBaselineMode}
                      onChange={(e) => updateActiveConfig({ retentionBaselineMode: e.target.value as RetentionBaselineMode })}
                    >
                      <option value="cycle_1">第 1 圈 (Cycle 1)</option>
                      <option value="cycle_2_post_formation">第 2 圈 (扣除首圈化成)</option>
                      <option value="custom">自定义圈数</option>
                    </select>
                  </label>

                  {activeSettings.config.retentionBaselineMode === 'custom' && (
                    <label className="ecm-field" style={{ gap: 4 }}>
                      <span style={BODY_14_STYLE}>指定基准圈 #</span>
                      <input
                        type="number" min="1" step="1" className="ecm-input" style={NUM_14_STYLE}
                        value={activeSettings.config.customBaselineCycle}
                        onChange={(e) => updateActiveConfig({ customBaselineCycle: Math.max(1, Math.trunc(Number(e.target.value) || 1)) })}
                      />
                    </label>
                  )}
                </div>
              </div>

              <div className="ecm-section-box" style={{ padding: 12, gap: 12 }}>
                <div className="ecm-section-head"><strong style={HEADING_18_STYLE}>ICA / DVA 微分滤波设置</strong></div>
                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>电压分箱 ΔV (mV)</span>
                    <input
                      type="number" min="0.5" max="50" step="0.5" className="ecm-input" style={NUM_14_STYLE}
                      value={activeSettings.config.icaBinMv}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val >= 0.5) updateActiveConfig({ icaBinMv: Math.min(50, val) });
                      }}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span style={BODY_14_STYLE}>SG 多项式窗口</span>
                    <select
                      className="ecm-select" style={NUM_14_STYLE} value={activeSettings.config.sgWindow}
                      onChange={(e) => updateActiveConfig({ sgWindow: Number(e.target.value) as SavitzkyGolayWindow })}
                    >
                      {SG_WINDOW_OPTIONS.map((w) => (
                        <option key={w} value={w}>{w} 点二次拟合法向导数</option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="ecm-check-row" style={{ gap: 8, fontSize: 14 }}>
                  <input
                    type="checkbox" checked={activeSettings.config.icaMagnitudeMode}
                    onChange={(e) => updateActiveConfig({ icaMagnitudeMode: e.target.checked })}
                  />
                  <span>取绝对幅值 |dQ/dV| 同侧对比（关闭则保留真实数学导数正负号）</span>
                </label>
              </div>

              <div className="ecm-section-box" style={{ padding: 12, gap: 12 }}>
                <div className="ecm-section-head">
                  <strong style={HEADING_18_STYLE}>代表圈叠加 ({activeAnalysis.selectedOverlayCycles.length})</strong>
                  <button
                    type="button" className="ecm-chip-btn" style={{ padding: '4px 8px', fontSize: 14 }}
                    onClick={() => updateActiveConfig({ selectedOverlayCycles: selectDefaultOverlayCycles(activeDataset.cycleNumbers) })}
                  >
                    重置推荐圈
                  </button>
                </div>

                <div className="ecm-row-gap" style={{ gap: 8 }}>
                  {activeDataset.cycleNumbers.map((cyc) => {
                    const active = activeAnalysis.selectedOverlayCycles.includes(cyc);
                    return (
                      <button
                        key={cyc} type="button" className={`ecm-chip-btn ${active ? 'is-active' : ''}`}
                        style={{ padding: '4px 8px', fontSize: 14, fontVariantNumeric: 'tabular-nums' }}
                        onClick={() => toggleOverlayCycle(cyc)}
                      >
                        C{cyc}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeAnalysis.warnings.length > 0 && (
                <div className="ecm-section-box" style={{ padding: 12, gap: 8 }}>
                  <div className="ecm-section-head"><strong style={HEADING_18_STYLE}>数据质量与解析提示</strong></div>
                  {activeAnalysis.warnings.map((w, idx) => (
                    <p key={idx} className="ecm-diag-note" style={BODY_14_STYLE}>{w}</p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
