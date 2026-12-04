import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Download, FilePlus2, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { createCvHybridDemoDataset } from '../../adapters/cv/cvDemo';
import {
  computeExpectedCvCurveId,
  extractCvBaseName,
  normalizeCvFileKey,
  parseCvFileBytes,
} from '../../adapters/cv/parseCvDataset';
import type { NotifyOptions } from '../../app/workbenchTypes';
import { formatCompactNumber, formatShortFileName } from '../../components/formatters';
import {
  BValueLogLogChart,
  DunnEnvelopeChart,
  MultiScanCvChart,
  RandlesSevcikChart,
} from '../../components/kinetics/CvCharts';
import { ConfirmActionButton, SlidingIndicator, useSlidingIndicator } from '../../components/ui/motionPrimitives';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import {
  DEFAULT_CV_SUITE_CONFIG,
  analyzeCvSuite,
  type CvBaselineMode,
  type CvParsedCurve,
  type CvScanRateOverride,
  type CvScanRateOverrideMap,
  type CvSignConventionMode,
  type CvSuiteAnalysisResult,
  type CvSuiteConfig,
  type CvTargetCycleMode,
} from '../../science/cv';
import {
  pickNativeKineticsPayloads,
  pruneCvScanRateOverrides,
  readBrowserKineticsFilePayloads,
  type KineticsRawFilePayload,
} from './kineticsState';

export { DEFAULT_CV_SUITE_CONFIG, pruneCvScanRateOverrides };
export type { CvParsedCurve, CvScanRateOverride, CvScanRateOverrideMap, CvSuiteAnalysisResult, CvSuiteConfig };

const PROJECT_ARCHIVE_EXT_RE = /\.(ecproject|pulselab|ecmaster|gittdcr|json)$/i;
const SUPPORTED_CV_EXT_RE = /\.(mpt|txt|csv|tsv|bin)$/i;
const B_VALUE_CI95_STATISTICAL_NOTE =
  '回归样本数 N 为参与拟合的独立曲线数，95% 置信区间按独立回归观测 t_{0.975, N-2} × SE_b 计算';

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

export interface CvTabProps {
  curves: CvParsedCurve[];
  setCurves: React.Dispatch<React.SetStateAction<CvParsedCurve[]>>;
  config?: CvSuiteConfig;
  setConfig?: React.Dispatch<React.SetStateAction<CvSuiteConfig>>;
  scanRateOverrides?: CvScanRateOverrideMap;
  setScanRateOverrides?: React.Dispatch<React.SetStateAction<CvScanRateOverrideMap>>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

const SECTION_TITLE_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.3 } as const;
const INLINE_ICON_BTN_STYLE = {
  width: 24,
  height: 24,
  padding: 0,
  border: 'none',
  background: 'transparent',
  borderRadius: 8,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
} as const;

function parseCurveOrdinal(curveId: string): number {
  const m = /-(\d+)$/.exec(curveId);
  return m ? Number(m[1]) : 0;
}

function isLegacySameCurveMatch(
  oldCurve: CvParsedCurve & { ambiguousLegacy?: boolean },
  newCurve: CvParsedCurve,
): boolean {
  if (oldCurve.ambiguousLegacy) return false;
  if (oldCurve.curveId === newCurve.curveId) return false;
  if (oldCurve.sourcePath) return false;
  if (oldCurve.contentSignature !== newCurve.contentSignature) return false;
  if (parseCurveOrdinal(oldCurve.curveId) !== parseCurveOrdinal(newCurve.curveId)) return false;
  if (
    extractCvBaseName(oldCurve.fileName).toLowerCase() !==
    extractCvBaseName(newCurve.fileName).toLowerCase()
  ) {
    return false;
  }
  const expectedOldId = computeExpectedCvCurveId(oldCurve, parseCurveOrdinal(oldCurve.curveId));
  return oldCurve.curveId !== expectedOldId || Boolean(newCurve.sourcePath?.replace(/\\/g, '/').includes('/'));
}

function isGloballyUnambiguousLegacyCurveMatch(
  legacyOld: CvParsedCurve,
  newCurve: CvParsedCurve,
  prevCurves: readonly CvParsedCurve[],
  importedCurves: readonly CvParsedCurve[],
): boolean {
  if (!isLegacySameCurveMatch(legacyOld, newCurve)) return false;
  const prevMatches = prevCurves.filter((oldC) => isLegacySameCurveMatch(oldC, newCurve));
  if (prevMatches.length !== 1) return false;
  const ord = parseCurveOrdinal(newCurve.curveId);
  const baseLower = extractCvBaseName(newCurve.fileName).toLowerCase();
  const distinctPathedKeys = new Set<string>();
  for (const item of [...prevCurves, ...importedCurves]) {
    if (item.contentSignature !== newCurve.contentSignature) continue;
    if (parseCurveOrdinal(item.curveId) !== ord) continue;
    if (extractCvBaseName(item.fileName).toLowerCase() !== baseLower) continue;
    const sp = (item.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) distinctPathedKeys.add(sp.toLowerCase());
  }
  if (distinctPathedKeys.size > 1) return false;
  const incomingMatches = importedCurves.filter((inc) => isLegacySameCurveMatch(legacyOld, inc));
  return incomingMatches.length === 1;
}

export function migrateCvOverridesForReimport(
  prevCurves: readonly CvParsedCurve[],
  prevOverrides: CvScanRateOverrideMap,
  importedCurves: readonly CvParsedCurve[],
): CvScanRateOverrideMap {
  if (importedCurves.length === 0 || prevCurves.length === 0) return prevOverrides;
  let changed = false;
  const next: CvScanRateOverrideMap = { ...prevOverrides };
  for (const newCurve of importedCurves) {
    const legacyOld = prevCurves.find((oldC) =>
      isGloballyUnambiguousLegacyCurveMatch(oldC, newCurve, prevCurves, importedCurves),
    );
    if (!legacyOld) continue;
    const legacyOv = prevOverrides[legacyOld.curveId];
    if (legacyOv && legacyOv.contentSignature === legacyOld.contentSignature) {
      if (!(newCurve.curveId in next)) {
        next[newCurve.curveId] = { ...legacyOv, contentSignature: newCurve.contentSignature };
      }
      delete next[legacyOld.curveId];
      changed = true;
    } else if (legacyOld.curveId in next) {
      delete next[legacyOld.curveId];
      changed = true;
    }
  }
  return changed ? next : prevOverrides;
}

export function mergeImportedCvCurves(
  prevCurves: readonly CvParsedCurve[],
  importedCurves: readonly CvParsedCurve[],
): CvParsedCurve[] {
  if (importedCurves.length === 0) return [...prevCurves];
  const replacedFileKeys = new Set(importedCurves.map((c) => normalizeCvFileKey(c)));
  const retained = prevCurves
    .filter((c) => {
      if (replacedFileKeys.has(normalizeCvFileKey(c))) return false;
      return !importedCurves.some((nc) =>
        isGloballyUnambiguousLegacyCurveMatch(c, nc, prevCurves, importedCurves),
      );
    })
    .map((c) => {
      if (c.sourcePath) return c;
      const ord = parseCurveOrdinal(c.curveId);
      const baseLower = extractCvBaseName(c.fileName).toLowerCase();
      const pathedSameSig = new Set<string>();
      for (const item of [...prevCurves, ...importedCurves]) {
        if (item.contentSignature !== c.contentSignature) continue;
        if (parseCurveOrdinal(item.curveId) !== ord) continue;
        if (extractCvBaseName(item.fileName).toLowerCase() !== baseLower) continue;
        const sp = (item.sourcePath ?? '').trim().replace(/\\/g, '/');
        if (sp.includes('/')) pathedSameSig.add(sp.toLowerCase());
      }
      return pathedSameSig.size > 1 ? ({ ...c, ambiguousLegacy: true } as CvParsedCurve) : c;
    });
  const byId = new Map(retained.map((c) => [c.curveId, c]));
  for (const nextC of importedCurves) {
    byId.set(nextC.curveId, nextC);
  }
  return [...byId.values()];
}

export function evaluateCvSuite(
  curves: readonly CvParsedCurve[],
  config?: Partial<CvSuiteConfig>,
  scanRateOverrides?: CvScanRateOverrideMap,
): CvSuiteAnalysisResult {
  return analyzeCvSuite({ curves, config, scanRateOverrides });
}

export function buildCvWorkbookSheets(
  result: CvSuiteAnalysisResult,
  config: CvSuiteConfig = DEFAULT_CV_SUITE_CONFIG,
): XlsxSheet[] {
  if (result.curves.length === 0) return [];

  const peakRows: Record<string, XlsxCellValue>[] = result.curves.map((c) => ({
    Curve_ID: c.curveId,
    File_Name: c.fileName,
    Label: c.label,
    Scan_Rate_mV_s: c.effectiveScanRateMvPerS,
    Scan_Rate_V_s: c.effectiveScanRateVs,
    Scan_Rate_Source: c.scanRateSource,
    Effective_Sign: c.effectiveSignConvention,
    Cycle_Used: c.selectedCycleNumber,
    Included_In_Fit: c.includedInFit,
    Epa_V: c.epaV,
    Ipa_mA: c.ipaA !== null ? c.ipaA * 1000 : null,
    Epc_V: c.epcV,
    Ipc_mA: c.ipcA !== null ? c.ipcA * 1000 : null,
    E_half_V: c.eHalfV,
    Delta_Ep_mV: c.deltaEpMv,
    Abs_Ipa_Ipc_Ratio: c.peakCurrentRatio,
    QC_Status: c.qcStatus,
    Warnings: c.warnings,
  }));

  const summaryRow: Record<string, XlsxCellValue> = {
    Distinct_Scan_Rates: result.distinctScanRates,
    Baseline_Mode: config.baselineMode,
    b_Anodic_N: result.bValue.anodic.points.length,
    b_Anodic: result.bValue.anodic.bValue,
    b_Anodic_CI95: result.bValue.anodic.ci95HalfWidth,
    b_Anodic_R2: result.bValue.anodic.rSquared,
    b_Anodic_LOO_MaxDelta: result.bValue.anodic.looMaxAbsDeltaB,
    b_Cathodic_N: result.bValue.cathodic.points.length,
    b_Cathodic: result.bValue.cathodic.bValue,
    b_Cathodic_CI95: result.bValue.cathodic.ci95HalfWidth,
    b_Cathodic_R2: result.bValue.cathodic.rSquared,
    b_QC_Status: result.bValue.qcStatus,
    b_CI95_Statistical_Note: B_VALUE_CI95_STATISTICAL_NOTE,
    Dunn_Label: result.dunn.label,
    Dunn_Ref_Scan_Rate_mV_s: result.dunn.referenceScanRateMvPerS,
    Dunn_Bounded_Envelope_Cap_Pct: result.dunn.boundedEnvelopeCapPct,
    Dunn_Raw_Algebraic_Cap_Pct: result.dunn.rawAlgebraicCapPct,
    Dunn_Overshoot_Grid_Pct:
      result.dunn.overshootGridFraction !== null ? result.dunn.overshootGridFraction * 100 : null,
    Dunn_Median_R2: result.dunn.medianR2,
    Dunn_QC_Status: result.dunn.qcStatus,
    RS_Slope_Anodic_A_sqrtVs: result.randlesSevcik.anodic.slopeAmpPerSqrtVs,
    RS_R2_Anodic: result.randlesSevcik.anodic.rSquared,
    D_CV_Anodic_cm2_s: result.randlesSevcik.anodic.dCvCm2PerS,
    D_CV_Anodic_m2_s: result.randlesSevcik.anodic.dCvM2PerS,
    RS_Slope_Cathodic_A_sqrtVs: result.randlesSevcik.cathodic.slopeAmpPerSqrtVs,
    RS_R2_Cathodic: result.randlesSevcik.cathodic.rSquared,
    D_CV_Cathodic_cm2_s: result.randlesSevcik.cathodic.dCvCm2PerS,
    D_CV_Cathodic_m2_s: result.randlesSevcik.cathodic.dCvM2PerS,
    Mean_D_CV_cm2_s: result.randlesSevcik.meanDCvCm2PerS,
    Reversible_DeltaEp_mV: result.randlesSevcik.reversibleDeltaEpMv,
    Max_Observed_DeltaEp_mV: result.randlesSevcik.maxObservedDeltaEpMv,
    RS_QC_Status: result.randlesSevcik.qcStatus,
  };

  const summaryNoteRow: Record<string, XlsxCellValue> = {
    Baseline_Mode: '统计口径说明',
    b_Anodic_N: result.bValue.anodic.points.length,
    b_Cathodic_N: result.bValue.cathodic.points.length,
    b_CI95_Statistical_Note: B_VALUE_CI95_STATISTICAL_NOTE,
  };

  const regColumns = [
    'Branch',
    'Curve_ID',
    'Scan_Rate_mV_s',
    'Scan_Rate_V_s',
    'ln_v',
    'sqrt_v',
    'Abs_Ip_A',
    'ln_Abs_Ip',
    'Fitted_ln_Ip',
    'Fitted_Abs_Ip_A',
    'Statistical_Note',
  ];
  const regRows: Record<string, XlsxCellValue>[] = [];
  for (const branchKey of ['anodic', 'cathodic'] as const) {
    const rsById = new Map(result.randlesSevcik[branchKey].points.map((p) => [p.curveId, p]));
    const bPts = result.bValue[branchKey].points;
    bPts.forEach((bp, idx) => {
      const rp = rsById.get(bp.curveId);
      regRows.push({
        Branch: branchKey,
        Curve_ID: bp.curveId,
        Scan_Rate_mV_s: bp.scanRateMvPerS,
        Scan_Rate_V_s: bp.scanRateVs,
        ln_v: bp.lnScanRateVs,
        sqrt_v: rp?.sqrtScanRateVs ?? Math.sqrt(bp.scanRateVs),
        Abs_Ip_A: bp.absPeakCurrentA,
        ln_Abs_Ip: bp.lnAbsPeakCurrentA,
        Fitted_ln_Ip: bp.fittedLnCurrent,
        Fitted_Abs_Ip_A: rp?.fittedAbsPeakCurrentA ?? null,
        Statistical_Note:
          idx === 0 ? `N = ${bPts.length}；${B_VALUE_CI95_STATISTICAL_NOTE}` : null,
      });
    });
  }

  const sheets: XlsxSheet[] = [
    { name: 'CV_Peak_Summary', columns: Object.keys(peakRows[0]), rows: peakRows },
    {
      name: 'CV_Kinetics_Summary',
      columns: Object.keys(summaryRow),
      rows: [summaryRow, summaryNoteRow],
    },
    { name: 'CV_Regressions', columns: regColumns, rows: regRows },
  ];

  if (result.dunn.gridPoints.length > 0) {
    const dunnRows: Record<string, XlsxCellValue>[] = result.dunn.gridPoints.map((g) => ({
      Potential_V: g.potentialV,
      k1_Anodic_F: g.k1AnodicF,
      k2_Anodic: g.k2AnodicAmpSqrtSPerSqrtV,
      R2_Anodic: g.r2Anodic,
      I_Total_Anodic_mA: g.iTotalAnodicA * 1000,
      I_Cap_Raw_Anodic_mA: g.iCapAnodicA * 1000,
      I_Cap_Env_Anodic_mA: g.iCapEnvAnodicA * 1000,
      I_Diff_Anodic_mA: g.iDiffAnodicA * 1000,
      Anodic_Overshoot: g.anodicOvershoot,
      k1_Cathodic_F: g.k1CathodicF,
      k2_Cathodic: g.k2CathodicAmpSqrtSPerSqrtV,
      R2_Cathodic: g.r2Cathodic,
      I_Total_Cathodic_mA: g.iTotalCathodicA * 1000,
      I_Cap_Raw_Cathodic_mA: g.iCapCathodicA * 1000,
      I_Cap_Env_Cathodic_mA: g.iCapEnvCathodicA * 1000,
      I_Diff_Cathodic_mA: g.iDiffCathodicA * 1000,
      Cathodic_Overshoot: g.cathodicOvershoot,
    }));
    sheets.push({ name: 'CV_Dunn_Grid', columns: Object.keys(dunnRows[0]), rows: dunnRows });
  }

  const loopRows: Record<string, XlsxCellValue>[] = [];
  for (const c of result.curves) {
    for (let i = 0; i < c.fullLoop.potentialV.length; i += 1) {
      loopRows.push({
        Curve_ID: c.curveId,
        File_Name: c.fileName,
        Scan_Rate_mV_s: c.effectiveScanRateMvPerS,
        Cycle: c.selectedCycleNumber ?? 1,
        Potential_V: c.fullLoop.potentialV[i],
        Current_mA: c.fullLoop.currentA[i] * 1000,
        Current_A: c.fullLoop.currentA[i],
      });
    }
  }
  sheets.push({
    name: 'CV_Cycles_Normalized',
    columns: ['Curve_ID', 'File_Name', 'Scan_Rate_mV_s', 'Cycle', 'Potential_V', 'Current_mA', 'Current_A'],
    rows: loopRows,
  });
  return sheets;
}

const parseNullablePositive = (raw: string): number | null => {
  const v = raw.trim() ? Number(raw.trim()) : Number.NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
};

const parseNullableFinite = (raw: string): number | null => {
  const v = raw.trim() ? Number(raw.trim()) : Number.NaN;
  return Number.isFinite(v) ? v : null;
};

function isDefaultOverrideEntry(entry: CvScanRateOverride): boolean {
  return (
    !(entry.scanRateMvPerS ?? '').trim() &&
    !entry.excluded &&
    (entry.customCycleNumber === undefined || entry.customCycleNumber === null) &&
    (!entry.signConventionOverride || entry.signConventionOverride === 'auto')
  );
}

export function CvTab({
  curves,
  setCurves,
  config: externalConfig,
  setConfig: externalSetConfig,
  scanRateOverrides: externalOverrides,
  setScanRateOverrides: externalSetOverrides,
  projectEpoch = 0,
  onNotify,
}: CvTabProps) {
  const mountedRef = useRef(true);
  const importSeqRef = useRef(0);
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const curvesRef = useRef(curves);
  curvesRef.current = curves;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [internalConfig, setInternalConfig] = useState<CvSuiteConfig>(DEFAULT_CV_SUITE_CONFIG);
  const [internalOverrides, setInternalOverrides] = useState<CvScanRateOverrideMap>({});
  const config = externalConfig ?? internalConfig;
  const setConfig = externalSetConfig ?? setInternalConfig;
  const scanRateOverrides = externalOverrides ?? internalOverrides;
  const setScanRateOverrides = externalSetOverrides ?? setInternalOverrides;

  const [busy, setBusy] = useState(false);
  const [normalizeByMass, setNormalizeByMass] = useState(false);
  const [activeChartView, setActiveChartView] = useState<'all' | 'dunn' | 'kinetics'>('all');
  const [activeRowId, setActiveRowId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chartTabRef = useRef<HTMLDivElement | null>(null);
  const chartTabIndicator = useSlidingIndicator(chartTabRef, curves.length > 0 ? activeChartView : null, [curves.length]);

  useEffect(() => {
    setBusy(false);
  }, [projectEpoch]);

  useEffect(() => {
    setScanRateOverrides((prev) => pruneCvScanRateOverrides(prev, curves));
  }, [curves, setScanRateOverrides]);

  const suiteResult = useMemo(
    () => evaluateCvSuite(curves, config, scanRateOverrides),
    [curves, config, scanRateOverrides],
  );

  const commitRawCvPayloads = (
    rawPayloads: readonly KineticsRawFilePayload[],
    canContinue: () => boolean,
  ) => {
    const parsedCurves: CvParsedCurve[] = [];
    const errors: string[] = [];
    for (const item of rawPayloads) {
      if (item.readError !== undefined) {
        errors.push(`${item.displayName}: ${item.readError}`);
        continue;
      }
      try {
        parsedCurves.push(...parseCvFileBytes(item.name, item.bytes));
      } catch (err) {
        errors.push(`${item.displayName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!canContinue()) return;

    if (parsedCurves.length > 0) {
      const baseCurves = curvesRef.current;
      const merged = mergeImportedCvCurves(baseCurves, parsedCurves);
      curvesRef.current = merged;
      setCurves(merged);
      setScanRateOverrides((ov) =>
        pruneCvScanRateOverrides(
          migrateCvOverridesForReimport(baseCurves, ov, parsedCurves),
          merged,
        ),
      );

      const foundArea = parsedCurves.find((c) => c.electrodeAreaCm2 && c.electrodeAreaCm2 > 0)?.electrodeAreaCm2;
      if (foundArea && config.electrodeAreaValue === null) {
        setConfig((prev) => ({ ...prev, electrodeAreaValue: foundArea, electrodeAreaUnit: 'cm2' }));
      }
      const polaroCount = parsedCurves.filter((c) => c.detectedSignConvention === 'polarographic_cathodic_pos').length;
      const signNote = polaroCount > 0 ? `（${polaroCount} 条文件头声明极谱，已按 IUPAC 解析）` : '';
      onNotify(
        `已导入 ${parsedCurves.length} 条 CV 曲线${signNote}${errors.length > 0 ? `；${errors.length} 个文件跳过` : ''}`,
        errors.length > 0 ? 'warn' : 'ok',
      );
    } else if (errors.length > 0) {
      onNotify(errors[0], 'err');
    }
  };

  const importFilesList = async (files: File[]) => {
    if (files.length === 0) return;
    const seq = ++importSeqRef.current;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () =>
      mountedRef.current &&
      projectEpochRef.current === startedEpoch &&
      importSeqRef.current === seq;

    try {
      setBusy(true);
      const rawPayloads = await readBrowserKineticsFilePayloads(
        files,
        curvesRef.current,
        canContinue,
      );
      if (!rawPayloads) return;
      commitRawCvPayloads(rawPayloads, canContinue);
    } catch (err) {
      if (canContinue()) onNotify(`导入 CV 文件失败: ${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      if (canContinue()) setBusy(false);
    }
  };

  const handleOpenCvFiles = async () => {
    const seq = ++importSeqRef.current;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () =>
      mountedRef.current &&
      projectEpochRef.current === startedEpoch &&
      importSeqRef.current === seq;
    try {
      setBusy(true);
      const picked = await pickNativeKineticsPayloads(
        [{ name: 'CV Data', extensions: ['mpt', 'txt', 'csv', 'tsv', 'bin'] }],
        canContinue,
      );
      if (picked === 'fallback_input') {
        setBusy(false);
        fileInputRef.current?.click();
        return;
      }
      if (!picked) return;
      commitRawCvPayloads(picked, canContinue);
    } catch (err) {
      if (canContinue()) onNotify(`导入 CV 文件失败: ${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      if (canContinue()) setBusy(false);
    }
  };

  const handleLoadDemo = () => {
    importSeqRef.current += 1;
    const demo = createCvHybridDemoDataset();
    setScanRateOverrides({});
    setCurves(demo.curves);
    setConfig(demo.config);
    onNotify(`已加载 ${demo.description}`, 'ok');
  };

  const handleRemoveCurve = (curveId: string) => {
    setCurves((prev) => prev.filter((c) => c.curveId !== curveId));
    setScanRateOverrides((ov) => {
      if (!(curveId in ov)) return ov;
      const copy = { ...ov };
      delete copy[curveId];
      return copy;
    });
  };

  const upsertCurveOverride = (
    curve: CvParsedCurve,
    patch: Partial<Omit<CvScanRateOverride, 'contentSignature'>>,
  ) => {
    setScanRateOverrides((prev) => {
      const existing =
        prev[curve.curveId]?.contentSignature === curve.contentSignature
          ? prev[curve.curveId]
          : { contentSignature: curve.contentSignature, scanRateMvPerS: '' };
      const updated: CvScanRateOverride = {
        ...existing,
        ...patch,
        contentSignature: curve.contentSignature,
      };
      if (isDefaultOverrideEntry(updated)) {
        if (!(curve.curveId in prev)) return prev;
        const copy = { ...prev };
        delete copy[curve.curveId];
        return copy;
      }
      return { ...prev, [curve.curveId]: updated };
    });
  };

  const handleExportWorkbook = async () => {
    if (suiteResult.curves.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;

    try {
      setBusy(true);
      const { createXlsxWorkbook } = await import('../../platform/xlsx');
      if (!canContinue()) return;
      const sheets = buildCvWorkbookSheets(suiteResult, config);
      if (sheets.length === 0) {
        onNotify('暂无可导出的 CV 动力学结果', 'warn');
        return;
      }
      const blob = await createXlsxWorkbook(sheets);
      if (!canContinue()) return;
      const defaultName = `cv_kinetics_dunn_${new Date().toISOString().slice(0, 10)}.xlsx`;
      const saved = await saveBlobWithNativeDialog(defaultName, blob, 'Excel Workbook', undefined, undefined, canContinue);
      if (!canContinue()) return;
      if (saved) onNotify(`已导出多扫速 CV 动力学工作簿: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) onNotify(`导出 CV 工作簿失败: ${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const allQcNotes = useMemo(
    () => [
      ...new Set([
        ...suiteResult.bValue.qcMessages,
        ...suiteResult.dunn.qcMessages,
        ...suiteResult.randlesSevcik.qcMessages,
      ]),
    ],
    [suiteResult],
  );

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        padding: '16px 20px 24px',
        outline: dragOver ? '2px dashed var(--ecm-accent)' : 'none',
        outlineOffset: -8,
      }}
      onDragOver={(ev) => {
        ev.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(ev) => {
        const files = Array.from(ev.dataTransfer.files ?? []);
        if (
          files.length === 0 ||
          files.some((f) => PROJECT_ARCHIVE_EXT_RE.test(f.name)) ||
          !files.some((f) => SUPPORTED_CV_EXT_RE.test(f.name))
        ) {
          setDragOver(false);
          return;
        }
        ev.preventDefault();
        setDragOver(false);
        void importFilesList(files.filter((f) => SUPPORTED_CV_EXT_RE.test(f.name)));
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mpt,.txt,.csv,.tsv,.bin"
        style={{ display: 'none' }}
        onChange={(ev) => {
          const files = Array.from(ev.target.files ?? []);
          ev.target.value = '';
          void importFilesList(files);
        }}
      />

      {curves.length === 0 ? (
        <div className="ecm-canvas-empty" style={{ margin: '24px auto', padding: 32, gap: 16 }}>
          <IconBox>
            <Activity size={18} strokeWidth={1.5} style={{ color: 'var(--ecm-accent)' }} />
          </IconBox>
          <h3 style={{ fontSize: 18, fontWeight: 600 }}>
            多扫速 CV 幂律 b 值、Dunn 赝电容解卷积与 Randles-Ševčík 扩散
          </h3>
          <p>
            支持 BioLogic EC-Lab <code>.mpt</code>（保留原始周次并拆多扫速）、辰华 CHI <code>.txt/.csv</code>
            （支持全局或逐条切换极谱/IUPAC 电流符号）及标准双引号 <code>.csv/.tsv</code>。
          </p>
          <div className="ecm-row-gap" style={{ gap: 12 }}>
            <button type="button" className="ecm-btn ecm-btn--primary" disabled={busy} onClick={() => void handleOpenCvFiles()}>
              <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>
              导入 CV 曲线文件
            </button>
            <button type="button" className="ecm-btn" disabled={busy} onClick={handleLoadDemo}>
              <IconBox><Sparkles size={18} strokeWidth={1.5} /></IconBox>
              加载多扫速 CV 演示
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="ecm-spectrum-bar" style={{ padding: '12px 16px', gap: 12 }}>
            <div className="ecm-row-gap" style={{ gap: 8 }}>
              <div ref={chartTabRef} className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill">
                <SlidingIndicator metrics={chartTabIndicator} />
                {([
                  ['all', '全览四联图'],
                  ['dunn', 'Dunn 包络聚焦'],
                  ['kinetics', 'b 值与 D_CV 回归'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    data-tab-key={key}
                    className={activeChartView === key ? 'is-active' : ''}
                    onClick={() => setActiveChartView(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`ecm-chip-btn ${normalizeByMass ? 'is-active' : ''}`}
                disabled={suiteResult.curves.some((c) => !c.activeMassMg)}
                title={suiteResult.curves.some((c) => !c.activeMassMg) ? '部分曲线缺少活性质量 (mg)' : '按活性质量归一化为比电流 A/g'}
                onClick={() => setNormalizeByMass((v) => !v)}
              >
                比电流 A·g⁻¹
              </button>
            </div>

            <div className="ecm-row-gap" style={{ gap: 8 }}>
              <button type="button" className="ecm-btn" disabled={busy} onClick={() => void handleOpenCvFiles()}>
                <IconBox><FilePlus2 size={18} strokeWidth={1.5} /></IconBox>
                追加导入
              </button>
              <button type="button" className="ecm-btn" disabled={busy} onClick={handleLoadDemo}>
                <IconBox><Sparkles size={18} strokeWidth={1.5} /></IconBox>
                加载多扫速 CV 演示
              </button>
              <ConfirmActionButton
                label="清空"
                confirmLabel="确认清空全部 CV？"
                className="ecm-btn"
                icon={<IconBox><Trash2 size={18} strokeWidth={1.5} /></IconBox>}
                onConfirm={() => {
                  importSeqRef.current += 1;
                  setBusy(false);
                  const clearedEpoch = projectEpochRef.current;
                  const snapCurves = [...curves];
                  const snapOverrides = { ...scanRateOverrides };
                  curvesRef.current = [];
                  setCurves([]);
                  setScanRateOverrides({});
                  onNotify(`已清空 ${snapCurves.length} 条 CV 曲线`, 'info', {
                    actionLabel: '撤销清空',
                    durationMs: 6000,
                    onAction: () => {
                      if (!mountedRef.current || projectEpochRef.current !== clearedEpoch) return;
                      curvesRef.current = snapCurves;
                      setCurves(snapCurves);
                      setScanRateOverrides(snapOverrides);
                    },
                  });
                }}
              />
              <button type="button" className="ecm-btn ecm-btn--primary" disabled={busy} onClick={handleExportWorkbook}>
                <IconBox><Download size={18} strokeWidth={1.5} /></IconBox>
                导出工作簿 (.xlsx)
              </button>
            </div>
          </div>

          <div className="ecm-cc-kpi-bar" style={{ gap: 8 }}>
            <div className="ecm-cc-summary-pill">
              <span>独立扫速数</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{suiteResult.distinctScanRates} 档</strong>
            </div>
            <div className="ecm-cc-summary-pill">
              <span>阳极 / 阴极幂律 b</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                {suiteResult.bValue.anodic.bValue !== null
                  ? `${suiteResult.bValue.anodic.bValue.toFixed(3)} ± ${suiteResult.bValue.anodic.ci95HalfWidth?.toFixed(3) ?? '—'}`
                  : '—'}{' '}
                / {suiteResult.bValue.cathodic.bValue !== null ? suiteResult.bValue.cathodic.bValue.toFixed(3) : '—'}
              </strong>
            </div>
            <div className="ecm-cc-summary-pill">
              <span>电容型电流贡献 ({formatCompactNumber(suiteResult.dunn.referenceScanRateMvPerS, 4)} mV/s)</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                {suiteResult.dunn.boundedEnvelopeCapPct !== null ? `${suiteResult.dunn.boundedEnvelopeCapPct.toFixed(1)}% (包络)` : '—'}
              </strong>
            </div>
            <div className="ecm-cc-summary-pill">
              <span>表观 D_CV (均值)</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                {suiteResult.randlesSevcik.meanDCvCm2PerS !== null
                  ? `${suiteResult.randlesSevcik.meanDCvCm2PerS.toExponential(2)} cm²/s`
                  : '待填 A, c'}
              </strong>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 304px', gap: 16, alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
              {activeChartView === 'all' && (
                <>
                  <div className="ecm-bode-grid" style={{ gap: 16 }}>
                    <MultiScanCvChart curves={suiteResult.curves} normalizeByMass={normalizeByMass} />
                    <DunnEnvelopeChart
                      dunn={suiteResult.dunn}
                      availableRatesMvS={suiteResult.availableScanRatesMvPerS}
                      onSelectReferenceRate={(r) => setConfig((prev) => ({ ...prev, referenceScanRateMvPerS: r }))}
                    />
                  </div>
                  <div className="ecm-bode-grid" style={{ gap: 16 }}>
                    <BValueLogLogChart bValue={suiteResult.bValue} />
                    <RandlesSevcikChart randlesSevcik={suiteResult.randlesSevcik} />
                  </div>
                </>
              )}
              {activeChartView === 'dunn' && (
                <>
                  <DunnEnvelopeChart
                    dunn={suiteResult.dunn}
                    availableRatesMvS={suiteResult.availableScanRatesMvPerS}
                    onSelectReferenceRate={(r) => setConfig((prev) => ({ ...prev, referenceScanRateMvPerS: r }))}
                  />
                  <MultiScanCvChart curves={suiteResult.curves} normalizeByMass={normalizeByMass} />
                </>
              )}
              {activeChartView === 'kinetics' && (
                <div className="ecm-bode-grid" style={{ gap: 16 }}>
                  <BValueLogLogChart bValue={suiteResult.bValue} />
                  <RandlesSevcikChart randlesSevcik={suiteResult.randlesSevcik} />
                </div>
              )}
            </div>

            <aside style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="ecm-section-box" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
                <div className="ecm-section-head">
                  <h3 style={SECTION_TITLE_STYLE}>循环、极性与定峰基线</h3>
                </div>
                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>全局电流极性</span>
                    <select
                      className="ecm-select ecm-input--sm"
                      value={config.signConvention}
                      onChange={(e) => setConfig((p) => ({ ...p, signConvention: e.target.value as CvSignConventionMode }))}
                    >
                      <option value="auto">自动 (按表头)</option>
                      <option value="iupac_anodic_pos">IUPAC (阳极+)</option>
                      <option value="polarographic_cathodic_pos">极谱 (阴极+)</option>
                    </select>
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>代表循环选取</span>
                    <select
                      className="ecm-select ecm-input--sm"
                      value={config.targetCycleMode}
                      onChange={(e) => setConfig((p) => ({ ...p, targetCycleMode: e.target.value as CvTargetCycleMode }))}
                    >
                      <option value="last_complete">末个完整循环</option>
                      <option value="cycle_1">首循环</option>
                      <option value="custom">指定循环号</option>
                    </select>
                  </label>
                </div>

                {config.targetCycleMode === 'custom' && (
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>目标循环号</span>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      value={config.customCycleNumber}
                      onChange={(e) => setConfig((p) => ({ ...p, customCycleNumber: Math.max(0, Math.round(Number(e.target.value) || 0)) }))}
                    />
                  </label>
                )}

                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>峰电流基线</span>
                    <select
                      className="ecm-select ecm-input--sm"
                      value={config.baselineMode}
                      onChange={(e) => setConfig((p) => ({ ...p, baselineMode: e.target.value as CvBaselineMode }))}
                    >
                      <option value="raw_zero">零电流基线</option>
                      <option value="linear_prepeak">峰前线性切线</option>
                    </select>
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>Dunn 步长 / mV</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      step={1}
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      value={config.gridStepMv}
                      onChange={(e) => setConfig((p) => ({ ...p, gridStepMv: Math.max(1, Number(e.target.value) || 5) }))}
                    />
                  </label>
                </div>

                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>寻峰下限 E_min / V</span>
                    <input
                      type="text"
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="自动全窗"
                      value={config.peakWindowMinV ?? ''}
                      onChange={(e) => setConfig((p) => ({ ...p, peakWindowMinV: parseNullableFinite(e.target.value) }))}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>寻峰上限 E_max / V</span>
                    <input
                      type="text"
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="自动全窗"
                      value={config.peakWindowMaxV ?? ''}
                      onChange={(e) => setConfig((p) => ({ ...p, peakWindowMaxV: parseNullableFinite(e.target.value) }))}
                    />
                  </label>
                </div>
              </div>

              <div className="ecm-section-box" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
                <div className="ecm-section-head">
                  <h3 style={SECTION_TITLE_STYLE}>Randles-Ševčík 参数</h3>
                </div>
                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>转移电子数 n</span>
                    <input
                      type="text"
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="例如 1"
                      value={config.electronCount ?? ''}
                      onChange={(e) => setConfig((p) => ({ ...p, electronCount: parseNullablePositive(e.target.value) }))}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>温度 T / °C</span>
                    <input
                      type="text"
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="25"
                      value={config.temperatureC ?? ''}
                      onChange={(e) => setConfig((p) => ({ ...p, temperatureC: parseNullableFinite(e.target.value) }))}
                    />
                  </label>
                </div>

                <div className="ecm-two-col" style={{ gap: 8 }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>电极面积 A</span>
                    <input
                      type="text"
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="必填（正数）"
                      value={config.electrodeAreaValue ?? ''}
                      onChange={(e) => setConfig((p) => ({ ...p, electrodeAreaValue: parseNullablePositive(e.target.value) }))}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>面积单位</span>
                    <select
                      className="ecm-select ecm-input--sm"
                      value={config.electrodeAreaUnit}
                      onChange={(e) => setConfig((p) => ({ ...p, electrodeAreaUnit: e.target.value as CvSuiteConfig['electrodeAreaUnit'] }))}
                    >
                      <option value="cm2">cm²</option>
                      <option value="mm2">mm²</option>
                      <option value="m2">m²</option>
                    </select>
                  </label>
                </div>

                <div className="ecm-two-col" style={{ gap: 8, gridTemplateColumns: 'minmax(0, 0.82fr) minmax(0, 1.18fr)' }}>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>体相活性浓度 c</span>
                    <input
                      type="text"
                      className="ecm-input ecm-input--sm"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="必填（正数）"
                      value={config.concentrationValue ?? ''}
                      onChange={(e) => setConfig((p) => ({ ...p, concentrationValue: parseNullablePositive(e.target.value) }))}
                    />
                  </label>
                  <label className="ecm-field" style={{ gap: 4 }}>
                    <span>浓度单位</span>
                    <select
                      className="ecm-select ecm-input--sm"
                      value={config.concentrationUnit}
                      onChange={(e) => setConfig((p) => ({ ...p, concentrationUnit: e.target.value as CvSuiteConfig['concentrationUnit'] }))}
                    >
                      <option value="mol_cm3">mol/cm³ (固相)</option>
                      <option value="mol_L">mol/L (液相)</option>
                      <option value="mol_m3">mol/m³</option>
                    </select>
                  </label>
                </div>
              </div>

              {allQcNotes.length > 0 && (
                <div className="ecm-section-box" style={{ padding: 16, gap: 8, borderRadius: 12 }}>
                  <div className="ecm-section-head">
                    <h3 style={SECTION_TITLE_STYLE}>物理质控提示</h3>
                  </div>
                  {allQcNotes.map((msg) => (
                    <p key={msg} className="ecm-diag-note">
                      {msg}
                    </p>
                  ))}
                </div>
              )}
            </aside>
          </div>

          <div className="ecm-chart-card" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
            <div className="ecm-chart-card__head" style={{ gap: 12, alignItems: 'center' }}>
              <h3 style={SECTION_TITLE_STYLE}>多扫速特征峰与队列核验明细</h3>
            </div>
            <div className="ecm-table-scroll">
              <table className="ecm-data-table" style={{ fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ whiteSpace: 'nowrap' }}>
                    <th style={{ padding: 8 }}>纳入</th>
                    <th style={{ padding: 8 }}>曲线</th>
                    <th className="is-num" style={{ padding: 8 }}>扫速 (mV/s)</th>
                    <th style={{ padding: 8 }}>来源</th>
                    <th style={{ padding: 8 }}>极性</th>
                    <th className="is-num" style={{ padding: 8 }}>周次</th>
                    <th className="is-num" style={{ padding: 8 }}>E_pa (V)</th>
                    <th className="is-num" style={{ padding: 8 }}>i_pa (mA)</th>
                    <th className="is-num" style={{ padding: 8 }}>E_pc (V)</th>
                    <th className="is-num" style={{ padding: 8 }}>i_pc (mA)</th>
                    <th className="is-num" style={{ padding: 8 }}>ΔE_p (mV)</th>
                    <th className="is-num" style={{ padding: 8 }}>|i_pa/i_pc|</th>
                    <th style={{ padding: 8 }}>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {suiteResult.curves.map((entry, idx) => {
                    const rawCurve = curves[idx];
                    const ov =
                      rawCurve && scanRateOverrides[entry.curveId]?.contentSignature === entry.contentSignature
                        ? scanRateOverrides[entry.curveId]
                        : undefined;
                    const rowActive = activeRowId === entry.curveId;
                    const tone = entry.qcStatus === 'pass' ? 'ok' : entry.qcStatus === 'review' ? 'warn' : 'err';
                    const srcText =
                      entry.scanRateSource === 'override' ? '手动' : entry.scanRateSource === 'header' ? '表头' : entry.scanRateSource === 'filename' ? '文件名' : entry.scanRateSource === 'empirical_dt' ? 'dE/dt' : '缺失';
                    return (
                      <tr
                        key={entry.curveId}
                        style={{ whiteSpace: 'nowrap' }}
                        onMouseEnter={() => setActiveRowId(entry.curveId)}
                        onMouseLeave={() => setActiveRowId((cur) => (cur === entry.curveId ? null : cur))}
                        onFocus={() => setActiveRowId(entry.curveId)}
                        onBlur={(ev) => {
                          if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
                            setActiveRowId((cur) => (cur === entry.curveId ? null : cur));
                          }
                        }}
                      >
                        <td style={{ padding: 8 }}>
                          <input
                            type="checkbox"
                            className="ecm-queue-overlay-check"
                            checked={entry.includedInFit}
                            disabled={!rawCurve}
                            onChange={(e) => rawCurve && upsertCurveOverride(rawCurve, { excluded: !e.target.checked })}
                            aria-label={`纳入拟合 ${entry.label}`}
                          />
                        </td>
                        <td style={{ padding: 8 }} title={rawCurve?.sourcePath ?? entry.fileName}>{formatShortFileName(entry.label, 18)}</td>
                        <td className="is-num" style={{ padding: 8 }}>
                          <input
                            type="text"
                            className="ecm-inline-input"
                            style={{ width: 56, padding: '4px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                            placeholder={entry.effectiveScanRateMvPerS !== null ? formatCompactNumber(entry.effectiveScanRateMvPerS, 4) : '必填'}
                            value={ov?.scanRateMvPerS ?? ''}
                            onChange={(e) => rawCurve && upsertCurveOverride(rawCurve, { scanRateMvPerS: e.target.value })}
                            aria-label={`${entry.label} 扫速覆盖`}
                          />
                        </td>
                        <td style={{ padding: 8 }}>{srcText}</td>
                        <td style={{ padding: 8 }}>
                          <select
                            className="ecm-select ecm-select--compact"
                            style={{ padding: '4px 8px' }}
                            value={ov?.signConventionOverride ?? 'auto'}
                            disabled={!rawCurve}
                            onChange={(e) =>
                              rawCurve &&
                              upsertCurveOverride(rawCurve, {
                                signConventionOverride: e.target.value as CvSignConventionMode,
                              })
                            }
                            aria-label={`${entry.label} 单条极性约定`}
                          >
                            <option value="auto">
                              自动 ({entry.effectiveSignConvention === 'polarographic_cathodic_pos' ? '极谱' : 'IUPAC'})
                            </option>
                            <option value="iupac_anodic_pos">IUPAC (+)</option>
                            <option value="polarographic_cathodic_pos">极谱 (+)</option>
                          </select>
                        </td>
                        <td className="is-num" style={{ padding: 8 }}>#{entry.selectedCycleNumber ?? 1}</td>
                        <td className="is-num" style={{ padding: 8 }}>{entry.epaV !== null ? entry.epaV.toFixed(4) : '—'}</td>
                        <td className="is-num" style={{ padding: 8 }}>{entry.ipaA !== null ? formatCompactNumber(entry.ipaA * 1000, 4) : '—'}</td>
                        <td className="is-num" style={{ padding: 8 }}>{entry.epcV !== null ? entry.epcV.toFixed(4) : '—'}</td>
                        <td className="is-num" style={{ padding: 8 }}>{entry.ipcA !== null ? formatCompactNumber(entry.ipcA * 1000, 4) : '—'}</td>
                        <td className="is-num" style={{ padding: 8 }}>{entry.deltaEpMv !== null ? entry.deltaEpMv.toFixed(1) : '—'}</td>
                        <td className="is-num" style={{ padding: 8 }}>{entry.peakCurrentRatio !== null ? entry.peakCurrentRatio.toFixed(3) : '—'}</td>
                        <td style={{ padding: 8 }}>
                          <div className="ecm-row-gap" style={{ gap: 8 }}>
                            <span className={`ecm-mini-pill is-${tone}`} title={entry.warnings.join(' | ') || undefined}>
                              {entry.qcStatus === 'pass' ? '正常' : entry.qcStatus === 'review' ? '复核' : '缺扫速'}
                            </span>
                            <div className="ecm-row-gap" style={{ gap: 4, opacity: rowActive ? 1 : 0, pointerEvents: rowActive ? 'auto' : 'none' }}>
                              {(ov?.scanRateMvPerS || (ov?.signConventionOverride && ov.signConventionOverride !== 'auto')) && rawCurve && (
                                <button
                                  type="button"
                                  className="ecm-icon-btn"
                                  style={INLINE_ICON_BTN_STYLE}
                                  title="恢复自动扫速与全局极性"
                                  aria-label={`恢复默认设置 ${entry.label}`}
                                  onClick={() =>
                                    upsertCurveOverride(rawCurve, {
                                      scanRateMvPerS: '',
                                      signConventionOverride: 'auto',
                                    })
                                  }
                                >
                                  <RotateCcw size={18} strokeWidth={1.5} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="ecm-icon-btn"
                                style={INLINE_ICON_BTN_STYLE}
                                title="移除该曲线"
                                aria-label={`移除曲线 ${entry.label}`}
                                onClick={() => handleRemoveCurve(entry.curveId)}
                              >
                                <Trash2 size={18} strokeWidth={1.5} />
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default CvTab;
