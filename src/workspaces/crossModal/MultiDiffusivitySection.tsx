import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { SERIES_PALETTE, niceTicks } from '../../components/eis/plotAxis';
import { formatCompactNumber } from '../../components/formatters';
import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../../eis/types';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  exportKineticsOriginOpju,
  parseOriginStylePreset,
  type OriginStylePreset,
} from '../../platform/originBridge';
import { STORAGE_KEYS, readStorageString, writeStorageString } from '../../platform/storage';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import { analyzeCvSuite } from '../../science/cv';
import {
  analyzePittDataset,
  extractPittCrossModalSeries,
  type PittCrossModalStepPoint,
} from '../../science/pitt';
import {
  evaluateEisDerivedBundle,
  resolveSpectrumDerivedState,
  type EisDerivedState,
} from '../eis/EisDerivedViews';
import { createEmptyKineticsState, type KineticsPersistedStateV1 } from '../kinetics/kineticsState';
import {
  evaluateConductivityArrheniusFromCrossModal,
  type ConductivityArrheniusEvaluation,
  type ConductivityArrheniusPanelState,
} from './ConductivityArrheniusSection';
import type { CrossModalEisPoint, CrossModalGittSeries } from './crossModalExport';

export interface MultiDiffSeries {
  id: string;
  method: 'GITT' | 'PITT_short' | 'PITT_long' | 'EIS_Warburg' | 'CV_Randles';
  label: string;
  color: string;
  scatterOnly?: boolean;
  polarity?: 'charge' | 'discharge';
  points: Array<{ potentialV: number; dCm2PerS: number; note?: string }>;
}

const PITT_SHORT_COLORS = ['#0E7490', '#0284C7', '#0369A1', '#1D4ED8'];
const PITT_LONG_COLORS = ['#059669', '#0D9488', '#15803D', '#047857'];
const EIS_WARBURG_COLORS = ['#D97706', '#EA580C', '#B45309', '#DC2626'];

function isCoordinateOnlyToken(raw: string): boolean {
  return /^[-+]?\d+(?:[p.]\d+)?(?:V|(?:deg)?C|M|MIN|H|HR|S)$/i.test(raw.trim());
}

function hasDuplicatePotentials(pts: ReadonlyArray<{ potentialV: number }>): boolean {
  for (let i = 1; i < pts.length; i += 1) {
    if (Math.abs(pts[i].potentialV - pts[i - 1].potentialV) < 1e-6) {
      return true;
    }
  }
  return false;
}

export function collectMultiMethodDiffusivitySeries(params: {
  visibleGittSeries: readonly CrossModalGittSeries[];
  eisPoints: readonly CrossModalEisPoint[];
  eisSpectra: readonly SpectrumData[];
  eisFitsByKey: Readonly<Record<string, FitOutcome>>;
  eisSettingsByKey: Readonly<Record<string, EisSpectrumSettings>>;
  eisDerivedStateByKey: Readonly<Record<string, EisDerivedState>>;
  kineticsState: KineticsPersistedStateV1;
}): MultiDiffSeries[] {
  const {
    visibleGittSeries,
    eisPoints,
    eisSpectra,
    eisFitsByKey,
    eisSettingsByKey,
    eisDerivedStateByKey,
    kineticsState,
  } = params;
  const out: MultiDiffSeries[] = [];

  visibleGittSeries.forEach((s, idx) => {
    const pts = s.points
      .filter((p) => Number.isFinite(p.medianVoltageV) && Number.isFinite(p.dAppCm2PerS) && p.dAppCm2PerS > 0)
      .map((p) => ({ potentialV: p.medianVoltageV, dCm2PerS: p.dAppCm2PerS }))
      .sort((a, b) => a.potentialV - b.potentialV);
    if (pts.length > 0) {
      out.push({
        id: `gitt-${s.seriesId}`,
        method: 'GITT',
        label: `D_GITT (${s.seriesLabel})`,
        color: s.color || SERIES_PALETTE[idx % SERIES_PALETTE.length],
        scatterOnly: pts.length < 2,
        polarity: s.polarity === 'charge' || s.polarity === 'discharge' ? s.polarity : undefined,
        points: pts,
      });
    }
  });

  const activePitt =
    kineticsState.pittDatasets.find((d) => d.datasetId === kineticsState.selectedPittId) ??
    kineticsState.pittDatasets[0] ??
    null;
  if (activePitt) {
    const saved = kineticsState.pittSettingsById[activePitt.datasetId];
    const cfg = saved && saved.contentSignature === activePitt.contentSignature ? saved.config : undefined;
    const pittRes = analyzePittDataset(activePitt, cfg);
    const crossPts = [...extractPittCrossModalSeries(activePitt, pittRes)].sort(
      (a, b) => a.stepNumber - b.stepNumber,
    );
    const stepResByNum = new Map(pittRes.steps.map((st) => [st.stepNumber, st]));
    const rawStepByNum = new Map(activePitt.steps.map((st) => [st.stepNumber, st]));

    interface PittBranchBucket {
      polarity: 'charge' | 'discharge';
      items: PittCrossModalStepPoint[];
    }
    const pittBranches: PittBranchBucket[] = [];

    for (let i = 0; i < crossPts.length; i += 1) {
      const cp = crossPts[i];
      const st = stepResByNum.get(cp.stepNumber);
      const rawSt = rawStepByNum.get(cp.stepNumber);
      const deltaEV = st?.deltaPotentialV ?? rawSt?.deltaPotentialV ?? 0;
      const pol: 'charge' | 'discharge' = deltaEV >= 0 ? 'charge' : 'discharge';
      const lastBranch = pittBranches[pittBranches.length - 1];
      const prevEqV = lastBranch?.items[lastBranch.items.length - 1]?.equilibriumPotentialV;
      const reversesMonotonic =
        prevEqV !== undefined &&
        (pol === 'charge'
          ? cp.equilibriumPotentialV < prevEqV - 1e-4
          : cp.equilibriumPotentialV > prevEqV + 1e-4);

      if (!lastBranch || lastBranch.polarity !== pol || reversesMonotonic) {
        pittBranches.push({ polarity: pol, items: [cp] });
      } else {
        lastBranch.items.push(cp);
      }
    }

    const totalBranches = pittBranches.length;
    const chargeBranchTotal = pittBranches.filter((b) => b.polarity === 'charge').length;
    const dischargeBranchTotal = pittBranches.filter((b) => b.polarity === 'discharge').length;
    let chargeSeen = 0;
    let dischargeSeen = 0;

    pittBranches.forEach((branch, bIdx) => {
      if (branch.polarity === 'charge') chargeSeen += 1;
      else dischargeSeen += 1;
      const samePolTotal = branch.polarity === 'charge' ? chargeBranchTotal : dischargeBranchTotal;
      const samePolOrd = branch.polarity === 'charge' ? chargeSeen : dischargeSeen;
      const dirText = branch.polarity === 'charge' ? '正扫' : '反扫';
      const branchSuffix =
        totalBranches > 1
          ? ` [${dirText}${samePolTotal > 1 ? ` #${samePolOrd}` : ''}]`
          : '';
      const idSuffix = totalBranches > 1 ? `-b${bIdx + 1}` : '';

      const shortPts = branch.items
        .filter((p) => p.dShortCm2PerS !== null && p.dShortCm2PerS > 0)
        .map((p) => ({
          potentialV: p.equilibriumPotentialV,
          dCm2PerS: p.dShortCm2PerS as number,
          note: `Step ${p.stepNumber} (${dirText})`,
        }))
        .sort((a, b) => a.potentialV - b.potentialV);

      const longPts = branch.items
        .filter((p) => p.dLongCm2PerS !== null && p.dLongCm2PerS > 0)
        .map((p) => ({
          potentialV: p.equilibriumPotentialV,
          dCm2PerS: p.dLongCm2PerS as number,
          note: `Step ${p.stepNumber} (${dirText})`,
        }))
        .sort((a, b) => a.potentialV - b.potentialV);

      if (shortPts.length > 0) {
        out.push({
          id: `pitt-short-${activePitt.datasetId}${idSuffix}`,
          method: 'PITT_short',
          label: `D_PITT 短时 (${activePitt.fileName})${branchSuffix}`,
          color: PITT_SHORT_COLORS[bIdx % PITT_SHORT_COLORS.length],
          scatterOnly: shortPts.length < 2 || hasDuplicatePotentials(shortPts),
          polarity: branch.polarity,
          points: shortPts,
        });
      }
      if (longPts.length > 0) {
        out.push({
          id: `pitt-long-${activePitt.datasetId}${idSuffix}`,
          method: 'PITT_long',
          label: `D_PITT 长时 (${activePitt.fileName})${branchSuffix}`,
          color: PITT_LONG_COLORS[bIdx % PITT_LONG_COLORS.length],
          scatterOnly: longPts.length < 2 || hasDuplicatePotentials(longPts),
          polarity: branch.polarity,
          points: longPts,
        });
      }
    });
  }

  const spByKey = new Map(eisSpectra.map((sp) => [sp.metadata.file_path, sp]));
  interface ValidEisWarburgEntry {
    potentialV: number;
    dCm2PerS: number;
    sampleId: string;
    hasExplicitSampleId: boolean;
    temperatureC: number | null;
    shortLabel: string;
  }
  const validEisEntries: ValidEisWarburgEntry[] = [];

  for (const ep of eisPoints) {
    if (ep.voltageV === null || !Number.isFinite(ep.voltageV) || ep.isDirty) continue;
    const sp = spByKey.get(ep.key);
    if (!sp) continue;
    const fit = eisFitsByKey[ep.key] ?? null;
    const st = resolveSpectrumDerivedState(eisDerivedStateByKey, sp, fit);
    const excluded = eisSettingsByKey[ep.key]?.excludedIndices;
    const evalBundle = evaluateEisDerivedBundle({
      spectrum: sp,
      fit,
      isFitDirty: ep.isDirty,
      excludedIndices: excluded,
      state: st,
    });
    const dCm2 = evalBundle.warburg.diffusivityCm2PerS;
    if (evalBundle.warburg.qcStatus !== 'rejected' && dCm2 !== null && Number.isFinite(dCm2) && dCm2 > 0) {
      validEisEntries.push({
        potentialV: ep.voltageV,
        dCm2PerS: dCm2,
        sampleId: ep.sampleId,
        hasExplicitSampleId: ep.hasExplicitSampleId,
        temperatureC: ep.temperatureC,
        shortLabel: ep.shortLabel,
      });
    }
  }

  if (validEisEntries.length > 0) {
    const distinctTemps = new Set(
      validEisEntries
        .map((e) => (e.temperatureC !== null && Number.isFinite(e.temperatureC) ? e.temperatureC : null))
        .filter((t): t is number => t !== null),
    );
    const showTempInLabel = distinctTemps.size > 1;

    interface EisWarburgBucket {
      groupKey: string;
      sampleLabel: string | null;
      explicitSample: boolean;
      temperatureC: number | null;
      pts: Array<{ potentialV: number; dCm2PerS: number; note?: string }>;
    }
    const bucketMap = new Map<string, EisWarburgBucket>();

    for (let i = 0; i < validEisEntries.length; i += 1) {
      const item = validEisEntries[i];
      const tempKey =
        item.temperatureC !== null && Number.isFinite(item.temperatureC)
          ? `${item.temperatureC}C`
          : 'noT';
      const hasSamplePrefix = item.hasExplicitSampleId || !isCoordinateOnlyToken(item.sampleId);
      const normSample = hasSamplePrefix ? item.sampleId : '__unpaired__';
      const groupKey = `${item.hasExplicitSampleId ? 'exp' : 'unp'}:${normSample.toLowerCase()}:${tempKey}`;
      const existing = bucketMap.get(groupKey);
      const pt = { potentialV: item.potentialV, dCm2PerS: item.dCm2PerS, note: item.shortLabel };
      if (existing) {
        existing.pts.push(pt);
      } else {
        bucketMap.set(groupKey, {
          groupKey,
          sampleLabel: hasSamplePrefix ? item.sampleId : null,
          explicitSample: item.hasExplicitSampleId,
          temperatureC: item.temperatureC,
          pts: [pt],
        });
      }
    }

    const buckets = [...bucketMap.values()];
    const hasMultiBuckets = buckets.length > 1;

    buckets.forEach((b, bIdx) => {
      b.pts.sort((x, y) => x.potentialV - y.potentialV);
      const scatterOnly =
        !b.explicitSample ||
        b.pts.length < 2 ||
        hasDuplicatePotentials(b.pts);
      const tempTag =
        showTempInLabel && b.temperatureC !== null ? ` ${b.temperatureC}°C` : '';
      const qualifiers = [
        hasMultiBuckets || b.explicitSample ? b.sampleLabel : null,
        tempTag ? tempTag.trim() : null,
      ]
        .filter(Boolean)
        .join(', ');
      out.push({
        id: buckets.length === 1 ? 'eis-warburg' : `eis-warburg-${bIdx + 1}`,
        method: 'EIS_Warburg',
        label: qualifiers ? `D_EIS (${qualifiers})` : 'D_EIS (低频 Warburg)',
        color: EIS_WARBURG_COLORS[bIdx % EIS_WARBURG_COLORS.length],
        scatterOnly,
        points: b.pts,
      });
    });
  }

  if (kineticsState.cvCurves.length >= 3) {
    const cvRes = analyzeCvSuite({
      curves: kineticsState.cvCurves,
      config: kineticsState.cvConfig,
      scanRateOverrides: kineticsState.cvScanRateOverrides,
    });
    const rs = cvRes.randlesSevcik;
    if (rs.qcStatus !== 'rejected' && rs.meanDCvCm2PerS !== null && rs.meanDCvCm2PerS > 0) {
      const eHalves = cvRes.curves
        .filter((c) => c.includedInFit && c.eHalfV !== null && Number.isFinite(c.eHalfV))
        .map((c) => c.eHalfV as number);
      if (eHalves.length > 0) {
        const refE = eHalves.reduce((s, v) => s + v, 0) / eHalves.length;
        out.push({
          id: 'cv-randles',
          method: 'CV_Randles',
          label: 'D_CV (Randles-Ševčík)',
          color: '#7C3AED',
          scatterOnly: true,
          points: [{ potentialV: refE, dCm2PerS: rs.meanDCvCm2PerS, note: 'E_1/2 表观扩散' }],
        });
      }
    }
  }

  return out;
}

export function buildMultiDiffusivitySheet(series: readonly MultiDiffSeries[]): XlsxSheet | null {
  if (series.length === 0) return null;
  const cols = ['Method', 'Series', 'Potential_V', 'D_cm2_s', 'log10_D_cm2_s', 'Note'];
  const rows: Record<string, XlsxCellValue>[] = series.flatMap((s) =>
    s.points.map((pt) => ({
      Method: s.method,
      Series: s.label,
      Potential_V: pt.potentialV,
      D_cm2_s: pt.dCm2PerS,
      log10_D_cm2_s: Math.log10(pt.dCm2PerS),
      Note: pt.note ?? null,
    })),
  );
  return rows.length > 0 ? { name: '7_Multi_Method_D', columns: cols, rows } : null;
}

export function buildCrossModalOriginPayload(params: {
  condEval: ConductivityArrheniusEvaluation;
  conductivityForm: ConductivityArrheniusPanelState['form'];
  series: readonly MultiDiffSeries[];
}): Record<string, unknown> | null {
  const { condEval, conductivityForm, series } = params;
  const hasCond = condEval.fitResult !== null && condEval.fitResult.points.length >= 2;
  if (series.length === 0 && !hasCond) return null;

  const crossModalPayload: Record<string, unknown> = {};
  if (hasCond && condEval.fitResult) {
    crossModalPayload.conductivity_arrhenius = {
      form: conductivityForm === 'ln_sigma_t' ? 'modified' : 'standard',
      points: condEval.fitResult.points.map((pt) => ({
        temperature_c: pt.temperatureC,
        temperature_k: pt.temperatureK,
        inv_1000_t_k: pt.inv1000TK,
        conductivity_s_cm: pt.sigmaSPerCm,
        ln_y: pt.ordinateY,
      })),
      slope: condEval.fitResult.slope,
      intercept: condEval.fitResult.intercept,
      ea_ev: condEval.fitResult.activationEnergyEv,
      ea_kj_mol: condEval.fitResult.activationEnergyKjPerMol,
      r_squared: condEval.fitResult.rSquared,
    };
  }
  if (series.length > 0) {
    crossModalPayload.multi_d = series.map((s) => ({
      label: s.label,
      method: s.method,
      scatter_only: Boolean(s.scatterOnly || s.points.length < 2),
      potential_v: s.points.map((p) => p.potentialV),
      d_cm2_s: s.points.map((p) => p.dCm2PerS),
    }));
  }
  return crossModalPayload;
}

function SeriesMarkerGlyph({
  method,
  cx,
  cy,
  color,
  active,
  singleton,
}: {
  method: MultiDiffSeries['method'];
  cx: number;
  cy: number;
  color: string;
  active?: boolean;
  singleton?: boolean;
}) {
  const bump = active ? 1.4 : singleton ? 1.0 : 0;
  if (method === 'PITT_long') {
    const r = 6.0 + bump;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={active ? 2.4 : 2}
      />
    );
  }
  if (method === 'EIS_Warburg') {
    const half = 4.4 + bump;
    return (
      <polygon
        points={`${cx},${cy - half} ${cx + half},${cy} ${cx},${cy + half} ${cx - half},${cy}`}
        fill={color}
        stroke="var(--ecm-surface-card)"
        strokeWidth={1.4}
      />
    );
  }
  if (method === 'CV_Randles') {
    const half = 4.4 + bump;
    return (
      <rect
        x={cx - half}
        y={cy - half}
        width={half * 2}
        height={half * 2}
        rx={1.5}
        fill={color}
        stroke="var(--ecm-surface-card)"
        strokeWidth={1.4}
      />
    );
  }
  const r = (method === 'PITT_short' ? 3.6 : 4.4) + bump;
  return (
    <circle
      cx={cx}
      cy={cy}
      r={r}
      fill={color}
      stroke="var(--ecm-surface-card)"
      strokeWidth={1.4}
    />
  );
}

export interface MultiDiffusivitySectionProps {
  visibleGittSeries: readonly CrossModalGittSeries[];
  eisPoints: readonly CrossModalEisPoint[];
  eisSpectra: readonly SpectrumData[];
  eisFitsByKey: Readonly<Record<string, FitOutcome>>;
  eisSettingsByKey: Readonly<Record<string, EisSpectrumSettings>>;
  eisDerivedStateByKey?: Readonly<Record<string, EisDerivedState>>;
  kineticsState?: KineticsPersistedStateV1;
  conductivityState: ConductivityArrheniusPanelState;
  projectEpoch?: number;
  onJumpToModule: (mod: 'eis' | 'pulse' | 'cc' | 'kinetics') => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err') => void;
}

export function MultiDiffusivitySection({
  visibleGittSeries,
  eisPoints,
  eisSpectra,
  eisFitsByKey,
  eisSettingsByKey,
  eisDerivedStateByKey = {},
  kineticsState = createEmptyKineticsState(),
  conductivityState,
  projectEpoch = 0,
  onJumpToModule,
  onNotify,
}: MultiDiffusivitySectionProps) {
  const mountedRef = useRef(true);
  const epochRef = useRef(projectEpoch);
  epochRef.current = projectEpoch;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [originPreset, setOriginPreset] = useState<OriginStylePreset>(() =>
    parseOriginStylePreset(readStorageString(STORAGE_KEYS.originStylePresetKinetics), 'acs_modern'),
  );
  const [exportingOrigin, setExportingOrigin] = useState(false);
  const [hiddenSeriesIds, setHiddenSeriesIds] = useState<Set<string>>(() => new Set());
  const [hoveredPoint, setHoveredPoint] = useState<{
    seriesId: string;
    pointIdx: number;
    method: MultiDiffSeries['method'];
    seriesLabel: string;
    potentialV: number;
    dCm2PerS: number;
  } | null>(null);

  const series = useMemo(
    () =>
      collectMultiMethodDiffusivitySeries({
        visibleGittSeries,
        eisPoints,
        eisSpectra,
        eisFitsByKey,
        eisSettingsByKey,
        eisDerivedStateByKey,
        kineticsState,
      }),
    [
      visibleGittSeries,
      eisPoints,
      eisSpectra,
      eisFitsByKey,
      eisSettingsByKey,
      eisDerivedStateByKey,
      kineticsState,
    ],
  );

  const visibleSeries = useMemo(
    () => series.filter((s) => !hiddenSeriesIds.has(s.id)),
    [series, hiddenSeriesIds],
  );
  const plottedSeries = visibleSeries.length > 0 ? visibleSeries : series;

  const toggleSeriesVisibility = (id: string) => {
    setHoveredPoint(null);
    setHiddenSeriesIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExportCrossOrigin = async () => {
    const startedEpoch = epochRef.current;
    const canContinue = () => mountedRef.current && epochRef.current === startedEpoch;
    const condEval = evaluateConductivityArrheniusFromCrossModal({
      eisPoints,
      eisSpectra,
      state: conductivityState,
    });
    const crossModalPayload = buildCrossModalOriginPayload({
      condEval,
      conductivityForm: conductivityState.form,
      series: plottedSeries,
    });
    if (!crossModalPayload) {
      onNotify('当前尚无跨表征多方法扩散系数或变温电导率数据可导出至 Origin', 'warn');
      return;
    }

    try {
      setExportingOrigin(true);
      const saved = await exportKineticsOriginOpju(
        {
          scope: 'cross_modal',
          style_preset: originPreset,
          cross_modal: crossModalPayload,
        },
        'ElectrochemMaster_CrossModal_Kinetics',
        canContinue,
      );
      if (!canContinue() || !saved) return;
      onNotify(`已导出跨表征 OriginPro 工程: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) {
        onNotify(`Origin 导出失败: ${err instanceof Error ? err.message : String(err)}`, 'err');
      }
    } finally {
      if (mountedRef.current) setExportingOrigin(false);
    }
  };

  if (series.length === 0) {
    return (
      <div
        className="ecm-chart-card ecm-multi-diff-section"
        style={{ padding: 20, gap: 12, borderRadius: 12 }}
      >
        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
          共电位多方法表观扩散系数联合对比（GITT / PITT / EIS / CV）
        </h3>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--ecm-muted)' }}>
          当前尚未汇聚到带电极电位的扩散系数点。可在脉冲页运行 GITT、在动力学页运行平面 PITT / 多扫速 CV，或在 EIS 物理派生页计算低频 Warburg D_EIS 后自动在此同轴对比。
        </p>
        <div className="ecm-row-gap" style={{ gap: 8 }}>
          <button type="button" className="ecm-btn" onClick={() => onJumpToModule('pulse')}>
            前往 GITT 脉冲页
          </button>
          <button type="button" className="ecm-btn" onClick={() => onJumpToModule('kinetics')}>
            前往 PITT / CV 动力学页
          </button>
          <button type="button" className="ecm-btn" onClick={() => onJumpToModule('eis')}>
            前往 EIS 派生页
          </button>
        </div>
      </div>
    );
  }

  const allE = plottedSeries.flatMap((s) => s.points.map((p) => p.potentialV));
  const allLogD = plottedSeries.flatMap((s) => s.points.map((p) => Math.log10(p.dCm2PerS)));
  let eMin = Infinity;
  let eMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < allE.length; i += 1) {
    if (allE[i] < eMin) eMin = allE[i];
    if (allE[i] > eMax) eMax = allE[i];
  }
  for (let i = 0; i < allLogD.length; i += 1) {
    if (allLogD[i] < yMin) yMin = allLogD[i];
    if (allLogD[i] > yMax) yMax = allLogD[i];
  }
  const ePad = Math.max(0.05, (eMax - eMin) * 0.08);
  const xLo = eMin - ePad;
  const xHi = eMax + ePad;
  const yLo = Math.floor(yMin - 0.3);
  const yHi = Math.ceil(yMax + 0.3);

  const W = 760;
  const H = 320;
  const padL = 76;
  const padR = 24;
  const padT = 20;
  const padB = 48;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const toX = (v: number) => padL + ((v - xLo) / Math.max(1e-9, xHi - xLo)) * plotW;
  const toY = (lv: number) => padT + ((yHi - lv) / Math.max(1e-9, yHi - yLo)) * plotH;
  const xTicks = niceTicks(xLo, xHi, 6);
  const yTicks = niceTicks(yLo, yHi, 5);

  const handleSvgPointerMove = (ev: React.PointerEvent<SVGSVGElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const svgX = ((ev.clientX - rect.left) / rect.width) * W;
    const svgY = ((ev.clientY - rect.top) / rect.height) * H;
    let best: typeof hoveredPoint = null;
    let bestDistSq = 44 * 44;

    for (let si = 0; si < visibleSeries.length; si += 1) {
      const s = visibleSeries[si];
      for (let pi = 0; pi < s.points.length; pi += 1) {
        const pt = s.points[pi];
        const dx = toX(pt.potentialV) - svgX;
        const dy = toY(Math.log10(pt.dCm2PerS)) - svgY;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          best = {
            seriesId: s.id,
            pointIdx: pi,
            method: s.method,
            seriesLabel: s.label,
            potentialV: pt.potentialV,
            dCm2PerS: pt.dCm2PerS,
          };
        }
      }
    }
    setHoveredPoint(best);
  };

  return (
    <div className="ecm-stack ecm-multi-diff-section" style={{ gap: 16 }}>
      <div className="ecm-chart-card" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
        <div
          className="ecm-chart-card__head"
          style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
        >
          <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
            共电位多方法扩散系数对数对比 log₁₀ D(E)
          </h3>
          <div className="ecm-row-gap" style={{ gap: 8 }}>
            <select
              className="ecm-select ecm-select--compact"
              aria-label="Origin 出版样式预设"
              value={originPreset}
              onChange={(e) => {
                const next = parseOriginStylePreset(e.target.value, 'acs_modern');
                setOriginPreset(next);
                writeStorageString(STORAGE_KEYS.originStylePresetKinetics, next);
              }}
            >
              {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ecm-btn"
              disabled={!isTauriRuntime() || exportingOrigin}
              onClick={() => void handleExportCrossOrigin()}
              title={
                isTauriRuntime()
                  ? '导出变温电导率与多方法扩散对比至 OriginPro (.opju)'
                  : '桌面端应用中支持直接调用 OriginPro 导出 (.opju)'
              }
            >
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
                <FileSpreadsheet size={18} strokeWidth={1.5} />
              </span>
              <span>{exportingOrigin ? '正在生成 .opju…' : '导出 Origin (.opju)'}</span>
            </button>
          </div>
        </div>

        <div className="ecm-chart-card__legend" style={{ gap: 8, flexWrap: 'wrap' }}>
          {series.map((s) => {
            const isHidden = hiddenSeriesIds.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                className={`ecm-chip-btn ${isHidden ? '' : 'is-active'}`}
                aria-pressed={!isHidden}
                onClick={() => toggleSeriesVisibility(s.id)}
                title={`${s.label} (${s.points.length}) — ${isHidden ? '点击恢复显示该序列' : '点击临时隐藏该序列并自适应缩放坐标轴'}`}
                style={{
                  gap: 8,
                  padding: '4px 12px',
                  borderRadius: 8,
                  maxWidth: '100%',
                  opacity: isHidden ? 0.48 : 1,
                }}
              >
                <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true" style={{ flexShrink: 0 }}>
                  {!s.scatterOnly && (
                    <line
                      x1={1}
                      y1={8}
                      x2={15}
                      y2={8}
                      stroke={s.color}
                      strokeWidth={1.8}
                      strokeDasharray={s.method === 'PITT_long' ? '3 2' : undefined}
                    />
                  )}
                  <SeriesMarkerGlyph method={s.method} cx={8} cy={8} color={s.color} />
                </svg>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.label} ({s.points.length})
                </span>
              </button>
            );
          })}
          {hiddenSeriesIds.size > 0 && (
            <button
              type="button"
              className="ecm-chip-btn"
              onClick={() => setHiddenSeriesIds(new Set())}
              style={{ padding: '4px 12px', borderRadius: 8 }}
            >
              显示全部 ({series.length})
            </button>
          )}
        </div>

        <div className="ecm-svg-wrap">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="ecm-svg"
            role="img"
            aria-label="共电位多方法表观扩散系数对比图"
            onPointerMove={handleSvgPointerMove}
            onPointerLeave={() => setHoveredPoint(null)}
          >
            <rect x={0} y={0} width={W} height={H} fill="var(--ecm-plot-frame)" rx={8} />
            <rect
              x={padL}
              y={padT}
              width={plotW}
              height={plotH}
              className="ecm-plot-canvas"
              fill="var(--ecm-plot-canvas)"
              stroke="var(--ecm-plot-frame)"
            />
            {xTicks.map((xt) => (
              <g key={`x-${xt}`}>
                <line
                  x1={toX(xt)}
                  x2={toX(xt)}
                  y1={padT}
                  y2={padT + plotH}
                  className="ecm-plot-grid"
                />
                <text x={toX(xt)} y={padT + plotH + 20} textAnchor="middle" className="ecm-axis-tick">
                  {xt.toFixed(2)}
                </text>
              </g>
            ))}
            {yTicks.map((yt) => (
              <g key={`y-${yt}`}>
                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={toY(yt)}
                  y2={toY(yt)}
                  className="ecm-plot-grid"
                />
                <text
                  x={padL - 8}
                  y={toY(yt) + 4}
                  textAnchor="end"
                  className="ecm-axis-tick"
                >
                  {yt.toFixed(1)}
                </text>
              </g>
            ))}

            {hoveredPoint && (
              <g pointerEvents="none">
                <line
                  x1={toX(hoveredPoint.potentialV)}
                  x2={toX(hoveredPoint.potentialV)}
                  y1={padT}
                  y2={padT + plotH}
                  stroke="var(--ecm-plot-crosshair)"
                  strokeWidth={1.2}
                  strokeDasharray="4 4"
                />
                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={toY(Math.log10(hoveredPoint.dCm2PerS))}
                  y2={toY(Math.log10(hoveredPoint.dCm2PerS))}
                  stroke="var(--ecm-plot-crosshair)"
                  strokeWidth={1.2}
                  strokeDasharray="4 4"
                />
              </g>
            )}

            <text x={padL + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">
              电极电位 E (V)
            </text>
            <text
              x={18}
              y={padT + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 18 ${padT + plotH / 2})`}
              className="ecm-axis-label"
            >
              log₁₀(D / cm²·s⁻¹)
            </text>

            {visibleSeries.map((s) => {
              const pathD =
                !s.scatterOnly && s.points.length >= 2
                  ? s.points
                      .map(
                        (pt, i) =>
                          `${i === 0 ? 'M' : 'L'}${toX(pt.potentialV).toFixed(2)},${toY(Math.log10(pt.dCm2PerS)).toFixed(2)}`,
                      )
                      .join(' ')
                  : '';
              const dash =
                s.method === 'PITT_long'
                  ? '6 4'
                  : s.polarity === 'charge' && s.method === 'GITT'
                    ? '5 3'
                    : undefined;
              return (
                <g key={s.id}>
                  {pathD && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2}
                      strokeDasharray={dash}
                    />
                  )}
                  {s.points.map((pt, idx) => {
                    const isHovered =
                      hoveredPoint?.seriesId === s.id && hoveredPoint?.pointIdx === idx;
                    return (
                      <g
                        key={`${s.id}-${idx}`}
                        style={{ cursor: 'crosshair' }}
                        onMouseEnter={() =>
                          setHoveredPoint({
                            seriesId: s.id,
                            pointIdx: idx,
                            method: s.method,
                            seriesLabel: s.label,
                            potentialV: pt.potentialV,
                            dCm2PerS: pt.dCm2PerS,
                          })
                        }
                      >
                        <SeriesMarkerGlyph
                          method={s.method}
                          cx={toX(pt.potentialV)}
                          cy={toY(Math.log10(pt.dCm2PerS))}
                          color={s.color}
                          active={isHovered}
                          singleton={s.points.length === 1}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </svg>

          <div
            className={`ecm-hover-readout ${hoveredPoint ? '' : 'is-idle'}`}
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {hoveredPoint ? (
              <>
                <span>{hoveredPoint.seriesLabel}</span>
                <span>E = {hoveredPoint.potentialV.toFixed(3)} V</span>
                <span>D = {formatCompactNumber(hoveredPoint.dCm2PerS, 4)} cm²·s⁻¹</span>
                <span>log₁₀ D = {Math.log10(hoveredPoint.dCm2PerS).toFixed(3)}</span>
              </>
            ) : (
              <span>悬停数据点读取方法、电极电位 E 与表观扩散系数 D</span>
            )}
          </div>
        </div>
      </div>

      <div className="ecm-chart-card" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>多方法扩散系数逐点对照表</h3>
        <div className="ecm-table-scroll">
          <table className="ecm-data-table" style={{ fontVariantNumeric: 'tabular-nums' }}>
            <thead>
              <tr>
                <th>表征方法</th>
                <th>序列来源</th>
                <th className="is-num">电极电位 E (V)</th>
                <th className="is-num">D (cm²/s)</th>
                <th className="is-num">log₁₀(D / cm²·s⁻¹)</th>
              </tr>
            </thead>
            <tbody>
              {plottedSeries.flatMap((s) =>
                s.points.map((pt, idx) => (
                  <tr key={`${s.id}-row-${idx}`}>
                    <td>{s.method}</td>
                    <td>{s.label}</td>
                    <td className="is-num">{pt.potentialV.toFixed(3)}</td>
                    <td className="is-num">{formatCompactNumber(pt.dCm2PerS, 4)}</td>
                    <td className="is-num">{Math.log10(pt.dCm2PerS).toFixed(3)}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
