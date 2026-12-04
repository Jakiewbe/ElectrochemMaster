import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, RotateCcw } from 'lucide-react';
import { fmtSci, niceTicks } from '../../components/eis/plotAxis';
import {
  fitConductivityArrhenius, partitionConductivityArrheniusSamples,
  type ConductivityArrheniusForm, type ConductivityArrheniusResult,
  type ConductivityArrheniusSample, type ExcludedConductivitySample,
} from '../../eis/arrhenius';
import { arrayMinMax } from '../../eis/arrayBounds';
import type { SpectrumData } from '../../eis/types';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import {
  areaToCm2, computeIonicConductivity, estimateHfRealInterceptOhm, lengthToCm, resolveTopSeriesRsFromFit,
  type AreaUnit, type BulkResistanceSource, type ConductivityGeometryInput, type LengthUnit,
} from '../../science/eisDerived';
import { fmtCrossVal, type CrossModalEisPoint } from './crossModalExport';

export type ConductivityRbSourceOption = Exclude<BulkResistanceSource, 'manual'>;

export interface ConductivityArrheniusPanelState {
  form: ConductivityArrheniusForm;
  rbSource: ConductivityRbSourceOption;
  geometryMode: 'pellet_area_thickness' | 'cell_constant';
  thicknessValue: string; thicknessUnit: LengthUnit;
  areaValue: string; areaUnit: AreaUnit;
  cellConstantCmInv: string;
  minTempC: string; maxTempC: string;
  deselectedKeys: string[];
}

export const DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE: ConductivityArrheniusPanelState = {
  form: 'ln_sigma', rbSource: 'fit_Rs', geometryMode: 'pellet_area_thickness',
  thicknessValue: '500', thicknessUnit: 'um', areaValue: '1.13', areaUnit: 'cm2',
  cellConstantCmInv: '0.10', minTempC: '', maxTempC: '', deselectedKeys: [],
};

function parseOptNum(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

const ICON_BOX = {
  width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
} as const;

export interface ConductivitySampleRow {
  key: string; label: string; temperatureC: number | null;
  rbOhm: number | null; rbSource: ConductivityRbSourceOption;
  sigmaMsPerCm: number | null; sigmaSPerM: number | null;
  isDirty: boolean; selected: boolean; ordinateY: number | null; inv1000TK: number | null;
}

export interface ConductivityArrheniusEvaluation {
  geometry: ConductivityGeometryInput;
  rows: ConductivitySampleRow[];
  fitResult: ConductivityArrheniusResult | null;
  excludedSamples: ExcludedConductivitySample[];
}

export function evaluateConductivityArrheniusFromCrossModal(params: {
  eisPoints: readonly CrossModalEisPoint[];
  eisSpectra?: readonly SpectrumData[];
  state: ConductivityArrheniusPanelState;
}): ConductivityArrheniusEvaluation {
  const { eisPoints, eisSpectra = [], state } = params;
  const spectrumByKey = new Map(eisSpectra.map((sp) => [sp.metadata.file_path, sp]));
  const deselectedSet = new Set(state.deselectedKeys);

  const thickVal = parseOptNum(state.thicknessValue);
  const areaVal = parseOptNum(state.areaValue);
  const kCellVal = parseOptNum(state.cellConstantCmInv);
  const geometry: ConductivityGeometryInput =
    state.geometryMode === 'pellet_area_thickness'
      ? { mode: 'pellet_area_thickness', thicknessCm: thickVal !== null ? lengthToCm(thickVal, state.thicknessUnit) : Number.NaN, areaCm2: areaVal !== null ? areaToCm2(areaVal, state.areaUnit) : Number.NaN }
      : { mode: 'cell_constant', cellConstantCmInv: kCellVal ?? Number.NaN };

  const samples: ConductivityArrheniusSample[] = [];
  const rows: ConductivitySampleRow[] = [];

  for (const pt of eisPoints) {
    const sp = spectrumByKey.get(pt.key);
    const rbOhm =
      state.rbSource === 'fit_Rs' ? (pt.fit ? resolveTopSeriesRsFromFit(pt.fit.model_key, pt.fit.parameters) : null)
        : state.rbSource === 'fit_Rsei' ? pt.fit?.parameters.Rsei ?? null
        : state.rbSource === 'fit_Rct' ? pt.fit?.parameters.Rct ?? null
        : sp ? estimateHfRealInterceptOhm(sp.freq_hz, sp.z_real_ohm, sp.z_imag_ohm) : null;

    const isDirty = state.rbSource === 'hf_real_intercept' ? false : pt.isDirty;
    const cond = computeIonicConductivity({ rbOhm, rbSource: state.rbSource, isFitDirty: isDirty, geometry });
    const tempK = pt.temperatureC !== null && Number.isFinite(pt.temperatureC) ? pt.temperatureC + 273.15 : null;
    const inv1000TK = tempK !== null && tempK > 0 ? 1000 / tempK : null;
    const ordinateY =
      cond.sigmaSPerCm !== null && tempK !== null && tempK > 0
        ? state.form === 'ln_sigma_t' ? Math.log(cond.sigmaSPerCm * tempK) : Math.log(cond.sigmaSPerCm)
        : null;

    samples.push({ key: pt.key, label: pt.shortLabel, temperatureC: pt.temperatureC, rbOhm, geometry, rbSource: state.rbSource, isDirty });
    rows.push({
      key: pt.key, label: pt.shortLabel, temperatureC: pt.temperatureC, rbOhm, rbSource: state.rbSource,
      sigmaMsPerCm: cond.sigmaMsPerCm, sigmaSPerM: cond.sigmaSPerM, isDirty,
      selected: !deselectedSet.has(pt.key), ordinateY, inv1000TK,
    });
  }

  const options = {
    form: state.form,
    selectedKeys: eisPoints.filter((p) => !deselectedSet.has(p.key)).map((p) => p.key),
    minTemperatureC: parseOptNum(state.minTempC),
    maxTemperatureC: parseOptNum(state.maxTempC),
  };
  const { excludedSamples } = partitionConductivityArrheniusSamples(samples, options);
  return { geometry, rows, fitResult: fitConductivityArrhenius(samples, options), excludedSamples };
}

export function buildConductivityArrheniusSheet(evaluation: ConductivityArrheniusEvaluation): XlsxSheet {
  const { fitResult, rows, excludedSamples } = evaluation;
  const fitByKey = new Map(fitResult?.points.map((p) => [p.key, p]) ?? []);
  const exclByKey = new Map(excludedSamples.map((e) => [e.key, e]));
  const cols = [
    'Label', 'Selected', 'Temperature_C', 'Inv_1000_T_K', 'Rb_Source', 'Rb_Ohm',
    'Sigma_mS_cm', 'Sigma_S_m', 'Form', 'Ordinate_Y', 'Fitted_Y', 'Residual_Y',
    'Diagnostic_Eligible', 'Ea_kJ_mol', 'Ea_eV', 'Uncertainty_eV', 'R_Squared', 'Exclusion_Reason',
  ];
  const sheetRows: Record<string, XlsxCellValue>[] = rows.map((r, idx) => {
    const fp = fitByKey.get(r.key) ?? null;
    const ex = exclByKey.get(r.key) ?? null;
    return {
      Label: r.label, Selected: r.selected, Temperature_C: r.temperatureC,
      Inv_1000_T_K: fp?.inv1000TK ?? r.inv1000TK, Rb_Source: r.rbSource, Rb_Ohm: r.rbOhm,
      Sigma_mS_cm: r.sigmaMsPerCm, Sigma_S_m: r.sigmaSPerM,
      Form: fitResult?.form ?? null, Ordinate_Y: fp?.ordinateY ?? r.ordinateY,
      Fitted_Y: fp?.fittedOrdinateY ?? null, Residual_Y: fp?.residualY ?? null,
      Diagnostic_Eligible: idx === 0 && fitResult ? fitResult.diagnosticEligible : null,
      Ea_kJ_mol: idx === 0 && fitResult ? fitResult.activationEnergyKjPerMol : null,
      Ea_eV: idx === 0 && fitResult ? fitResult.activationEnergyEv : null,
      Uncertainty_eV: idx === 0 && fitResult ? fitResult.uncertaintyEv : null,
      R_Squared: idx === 0 && fitResult ? fitResult.rSquared : null,
      Exclusion_Reason: ex ? `${ex.reasonCode}: ${ex.message}` : null,
    };
  });
  return { name: '6_Conductivity_Arrhenius', columns: cols, rows: sheetRows };
}

export interface ConductivityArrheniusSectionProps {
  eisPoints: readonly CrossModalEisPoint[];
  eisSpectra?: readonly SpectrumData[];
  state?: ConductivityArrheniusPanelState;
  onChangeState?: (updater: (prev: ConductivityArrheniusPanelState) => ConductivityArrheniusPanelState) => void;
  projectEpoch?: number;
  onExportSheet?: (sheet: XlsxSheet) => void;
  onNotify?: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err') => void;
}

export function ConductivityArrheniusSection({
  eisPoints, eisSpectra, state: externalState, onChangeState: externalSetState, projectEpoch = 0, onExportSheet, onNotify,
}: ConductivityArrheniusSectionProps) {
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [internalState, setInternalState] = useState<ConductivityArrheniusPanelState>(DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE);
  const state = externalState ?? internalState;
  const updateState = externalSetState ?? setInternalState;
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [hoveredRowKey, setHoveredRowKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const ev = useMemo(
    () => evaluateConductivityArrheniusFromCrossModal({ eisPoints, eisSpectra, state }),
    [eisPoints, eisSpectra, state],
  );
  const { fitResult, rows, excludedSamples } = ev;
  const fittedKeys = useMemo(() => new Set(fitResult?.points.map((p) => p.key) ?? []), [fitResult]);

  const W = 760;
  const H = 304;
  const pad = { l: 64, r: 24, t: 20, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const plotCandidates = useMemo(() => rows.filter((r) => r.inv1000TK !== null && r.ordinateY !== null && !r.isDirty), [rows]);
  const xs = plotCandidates.map((r) => r.inv1000TK as number);
  const ys = [...plotCandidates.map((r) => r.ordinateY as number), ...(fitResult ? fitResult.points.map((p) => p.fittedOrdinateY) : [])];
  const [rx0, rx1] = xs.length > 0 ? arrayMinMax(xs, 3.0, 3.6) : [3.0, 3.6];
  const [ry0, ry1] = ys.length > 0 ? arrayMinMax(ys, -8, -2) : [-8, -2];
  const dx = Math.max((rx1 - rx0) * 0.12, 0.05);
  const dy = Math.max((ry1 - ry0) * 0.14, 0.25);
  const minX = rx0 - dx;
  const maxX = rx1 + dx;
  const minY = ry0 - dy;
  const maxY = ry1 + dy;
  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;
  const xTicks = useMemo(() => niceTicks(minX, maxX, 6), [minX, maxX]);
  const yTicks = useMemo(() => niceTicks(minY, maxY, 5), [minY, maxY]);

  const toggleKey = (key: string) =>
    updateState((s) => ({
      ...s,
      deselectedKeys: s.deselectedKeys.includes(key) ? s.deselectedKeys.filter((k) => k !== key) : [...s.deselectedKeys, key],
    }));

  const handleExport = async () => {
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;
    const sheet = buildConductivityArrheniusSheet(ev);
    if (onExportSheet) {
      onExportSheet(sheet);
      return;
    }
    try {
      setExporting(true);
      const { createXlsxWorkbook } = await import('../../platform/xlsx');
      if (!canContinue()) return;
      const blob = await createXlsxWorkbook([sheet]);
      if (!canContinue()) return;
      const saved = await saveBlobWithNativeDialog(
        'conductivity_arrhenius.xlsx',
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (!canContinue()) return;
      if (saved) onNotify?.(`已导出变温电导率工作簿: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) {
        onNotify?.(`导出失败: ${String(err)}`, 'err');
      }
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const activeRow = hoverKey ? rows.find((r) => r.key === hoverKey) ?? null : null;
  const yLabel = state.form === 'ln_sigma_t' ? 'ln(σ·T / S·K·cm⁻¹)' : 'ln(σ / S·cm⁻¹)';

  return (
    <div className="ecm-stack" style={{ gap: 12 }}>
      <div className="ecm-chart-card" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
        <div className="ecm-section-head" style={{ flexWrap: 'wrap', gap: 12 }}>
          <strong style={{ fontSize: 18, fontWeight: 600 }}>变温离子电导率 σ = L / (R_b · A) 与 Arrhenius 拟合</strong>
          <div className="ecm-row-gap" style={{ gap: 8 }}>
            <button type="button" className="ecm-chip-btn" onClick={() => updateState((s) => ({ ...s, deselectedKeys: [], minTempC: '', maxTempC: '' }))}>
              <span style={ICON_BOX}><RotateCcw size={18} strokeWidth={1.5} /></span>重置温区选点
            </button>
            <button type="button" className="ecm-btn ecm-btn--primary" style={{ padding: '8px 12px', gap: 8, borderRadius: 8 }} disabled={rows.length === 0 || exporting} onClick={handleExport}>
              <span style={ICON_BOX}><Download size={18} strokeWidth={1.5} /></span>导出电导率表 (.xlsx)
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(176px, 1fr))', gap: 12 }}>
          <label className="ecm-field" style={{ minWidth: 0 }}>
            <span>拟合方程形式</span>
            <select className="ecm-select" value={state.form} onChange={(e) => updateState((s) => ({ ...s, form: e.target.value as ConductivityArrheniusForm }))}>
              <option value="ln_sigma">标准 ln(σ) vs 1000/T</option>
              <option value="ln_sigma_t">跳跃传导 ln(σ·T) vs 1000/T</option>
            </select>
          </label>
          <label className="ecm-field" style={{ minWidth: 0 }}>
            <span>体相电阻 R_b 来源</span>
            <select className="ecm-select" value={state.rbSource} onChange={(e) => updateState((s) => ({ ...s, rbSource: e.target.value as ConductivityRbSourceOption }))}>
              <option value="fit_Rs">拟合欧姆电阻 Rs</option><option value="fit_Rsei">拟合界面/晶界 Rsei</option>
              <option value="fit_Rct">拟合极化电阻 Rct</option><option value="hf_real_intercept">高频实轴截距</option>
            </select>
          </label>
          <label className="ecm-field" style={{ minWidth: 0 }}>
            <span>几何标定方式</span>
            <select className="ecm-select" value={state.geometryMode} onChange={(e) => updateState((s) => ({ ...s, geometryMode: e.target.value as 'pellet_area_thickness' | 'cell_constant' }))}>
              <option value="pellet_area_thickness">样片厚度 L + 面积 A</option>
              <option value="cell_constant">池常数 K_cell (cm⁻¹)</option>
            </select>
          </label>
          {state.geometryMode === 'pellet_area_thickness' ? (
            <>
              <label className="ecm-field" style={{ minWidth: 0 }}>
                <span>厚度 L ({state.thicknessUnit})</span>
                <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                  <input className="ecm-input" style={{ flex: 1, minWidth: 0 }} value={state.thicknessValue} onChange={(e) => updateState((s) => ({ ...s, thicknessValue: e.target.value }))} />
                  <select className="ecm-select ecm-select--compact" style={{ flexShrink: 0 }} value={state.thicknessUnit} onChange={(e) => updateState((s) => ({ ...s, thicknessUnit: e.target.value as LengthUnit }))}>
                    <option value="um">μm</option><option value="mm">mm</option><option value="cm">cm</option>
                  </select>
                </div>
              </label>
              <label className="ecm-field" style={{ minWidth: 0 }}>
                <span>面积 A (cm²)</span>
                <input className="ecm-input" style={{ minWidth: 0 }} value={state.areaValue} onChange={(e) => updateState((s) => ({ ...s, areaValue: e.target.value }))} />
              </label>
            </>
          ) : (
            <label className="ecm-field" style={{ minWidth: 0 }}>
              <span>K_cell (cm⁻¹)</span>
              <input className="ecm-input" style={{ minWidth: 0 }} value={state.cellConstantCmInv} onChange={(e) => updateState((s) => ({ ...s, cellConstantCmInv: e.target.value }))} />
            </label>
          )}
          <label className="ecm-field" style={{ minWidth: 0 }}>
            <span>T_min (°C)</span>
            <input className="ecm-input" style={{ minWidth: 0 }} placeholder="不限" value={state.minTempC} onChange={(e) => updateState((s) => ({ ...s, minTempC: e.target.value }))} />
          </label>
          <label className="ecm-field" style={{ minWidth: 0 }}>
            <span>T_max (°C)</span>
            <input className="ecm-input" style={{ minWidth: 0 }} placeholder="不限" value={state.maxTempC} onChange={(e) => updateState((s) => ({ ...s, maxTempC: e.target.value }))} />
          </label>
        </div>

        {state.geometryMode === 'pellet_area_thickness' &&
          state.thicknessValue.trim() === '500' &&
          state.areaValue.trim() === '1.13' && (
            <div className="ecm-row-gap" style={{ gap: 8 }}>
              <span className="ecm-meta-chip">
                当前为默认样片尺寸 (500 μm, 1.13 cm²)，绝对电导率 σ 请按实测尺寸核对
              </span>
            </div>
          )}

        <div className="ecm-row-gap" style={{ gap: 12, fontVariantNumeric: 'tabular-nums' }}>
          {fitResult ? (
            <>
              <span className="ecm-meta-chip">Ea = <strong>{fitResult.activationEnergyKjPerMol.toFixed(2)}{fitResult.uncertaintyKjPerMol !== null ? ` ± ${fitResult.uncertaintyKjPerMol.toFixed(2)}` : ''} kJ·mol⁻¹</strong></span>
              <span className="ecm-meta-chip"><strong>{fitResult.activationEnergyEv.toFixed(3)}{fitResult.uncertaintyEv !== null ? ` ± ${fitResult.uncertaintyEv.toFixed(3)}` : ''} eV</strong></span>
              {fitResult.diagnosticEligible && fitResult.rSquared !== null ? (
                <span className="ecm-mini-pill is-ok">R² = {fitResult.rSquared.toFixed(4)} ({fitResult.distinctTemperatureCount} 温点)</span>
              ) : (
                <span className="ecm-mini-pill is-warn">{fitResult.diagnosticMessage}</span>
              )}
            </>
          ) : (
            <span className="ecm-diag-note">至少需勾选 2 个已完成最新拟合且具备不同温度 T (°C) 的有效谱图。</span>
          )}
        </div>

        <div className="ecm-svg-wrap">
          <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Ionic conductivity Arrhenius plot">
            <rect x={0} y={0} width={W} height={H} rx={8} fill="var(--ecm-plot-frame)" />
            <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
            {xTicks.map((t) => (
              <g key={`ax-${t}`}><line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" /><text x={toX(t)} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">{fmtSci(t, 3)}</text></g>
            ))}
            {yTicks.map((t) => (
              <g key={`ay-${t}`}><line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" /><text x={pad.l - 8} y={toY(t) + 4} textAnchor="end" className="ecm-axis-tick">{fmtSci(t, 3)}</text></g>
            ))}
            {fitResult && fitResult.points.length >= 2 && (
              <line x1={toX(fitResult.points[0].inv1000TK)} y1={toY(fitResult.points[0].fittedOrdinateY)} x2={toX(fitResult.points[fitResult.points.length - 1].inv1000TK)} y2={toY(fitResult.points[fitResult.points.length - 1].fittedOrdinateY)} stroke="var(--ecm-accent)" strokeWidth={2.2} strokeDasharray="6 4" />
            )}
            {plotCandidates.map((r) => {
              const inFit = fittedKeys.has(r.key);
              return (
                <circle
                  key={r.key} cx={toX(r.inv1000TK as number)} cy={toY(r.ordinateY as number)} r={hoverKey === r.key ? 6 : 4.5}
                  fill={inFit ? 'var(--ecm-accent)' : 'var(--ecm-plot-canvas)'}
                  stroke={inFit ? 'var(--ecm-plot-marker-bg)' : 'var(--ecm-plot-tick)'} strokeWidth={1.6}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHoverKey(r.key)} onMouseLeave={() => setHoverKey(null)} onClick={() => toggleKey(r.key)}
                />
              );
            })}
            <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth={1.25} />
            <text x={pad.l + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">1000 / T / K⁻¹</text>
            <text x={16} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(-90 16 ${pad.t + plotH / 2})`} className="ecm-axis-label">{yLabel}</text>
          </svg>
          <div className={`ecm-hover-readout ${activeRow ? '' : 'is-idle'}`} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {activeRow ? (
              <><span>{activeRow.label}</span><span>T = {activeRow.temperatureC ?? '—'} °C</span><span>R_b = {fmtCrossVal(activeRow.rbOhm, 4)} Ω</span><span>σ = {fmtCrossVal(activeRow.sigmaMsPerCm, 4)} mS·cm⁻¹</span></>
            ) : (
              <span>点击图上温度点可快速剔除或纳入相变折点前后子温区</span>
            )}
          </div>
        </div>
      </div>

      <div className="ecm-chart-card ecm-table-scroll" style={{ padding: 16, borderRadius: 12 }}>
        <table className="ecm-data-table">
          <thead>
            <tr>
              <th>纳入</th><th>样品</th><th className="is-num">T / °C</th><th className="is-num">R_b / Ω</th>
              <th className="is-num">σ / mS·cm⁻¹</th><th className="is-num">σ / S·m⁻¹</th><th>状态 / 温区切分</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ex = excludedSamples.find((e) => e.key === r.key);
              const showRowAct = hoveredRowKey === r.key && r.temperatureC !== null;
              return (
                <tr key={r.key} onMouseEnter={() => setHoveredRowKey(r.key)} onMouseLeave={() => setHoveredRowKey(null)} onFocus={() => setHoveredRowKey(r.key)} onBlur={() => setHoveredRowKey(null)}>
                  <td><input type="checkbox" checked={r.selected} disabled={r.isDirty} onChange={() => toggleKey(r.key)} /></td>
                  <td>{r.label}</td>
                  <td className="is-num">{r.temperatureC ?? '—'}</td>
                  <td className="is-num">{fmtCrossVal(r.rbOhm, 4)}</td>
                  <td className="is-num">{fmtCrossVal(r.sigmaMsPerCm, 4)}</td>
                  <td className="is-num">{fmtCrossVal(r.sigmaSPerM, 4)}</td>
                  <td>
                    <div className="ecm-row-gap" style={{ gap: 8 }}>
                      <span className={`ecm-mini-pill is-${r.isDirty ? 'warn' : fittedKeys.has(r.key) ? 'ok' : 'warn'}`}>
                        {r.isDirty ? '待重算已剔除' : fittedKeys.has(r.key) ? '参与回归' : ex?.reasonCode === 'deselected_key' ? '手动排除' : '未就绪'}
                      </span>
                      {r.temperatureC !== null && (
                        <button type="button" className="ecm-chip-btn" style={{ opacity: showRowAct ? 1 : 0, pointerEvents: showRowAct ? 'auto' : 'none' }} onClick={() => updateState((s) => ({ ...s, minTempC: String(r.temperatureC) }))}>
                          仅选 ≥{r.temperatureC}°C
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
