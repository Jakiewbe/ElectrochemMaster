import { useMemo, useRef, useState } from 'react';
import { Download, GitCompareArrows, RotateCcw, Sparkles } from 'lucide-react';
import type { NotifyOptions } from '../App';
import { SlidingIndicator, useSlidingIndicator } from '../components/ui/motionPrimitives';
import type { XlsxCellValue, XlsxSheet } from '../app/xlsx';
import { fitArrheniusActivationEnergy, type ArrheniusForm } from '../eis/arrhenius';
import { arrayMinMax, decimateTimeVoltagePath } from '../eis/arrayBounds';
import { saveBlobWithNativeDialog } from '../eis/bridge';
import { extractSpectrumCoords } from '../eis/metadata';
import type { CCCurve, FitOutcome, SpectrumData } from '../eis/types';
import { SERIES_PALETTE } from '../components/eis/EisPlots';

export interface CrossModalGittSeries {
  seriesId: string;
  seriesLabel: string;
  color: string;
  points: Array<{ pulseOrder: number; medianVoltageV: number; dAppCm2PerS: number }>;
}

export interface CrossModalDcrRow {
  fileName: string;
  eventIndex: number;
  terminalOhm: number | null;
}

export interface PulseCrossModalPayload {
  gittSeries: CrossModalGittSeries[];
  dcrRows: CrossModalDcrRow[];
}

export function mergeUndoOverrides(
  snapshot: Record<string, string>,
  currentAfterClear: Record<string, string>,
): Record<string, string> {
  return { ...snapshot, ...currentAfterClear };
}

export interface CrossModalWorkbenchProps {
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  eisDirtyByKey?: Record<string, boolean>;
  ccCurves: CCCurve[];
  pulsePayload: PulseCrossModalPayload;
  voltageOverrides?: Record<string, string>;
  setVoltageOverrides?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  tempOverrides?: Record<string, string>;
  setTempOverrides?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  projectEpoch?: number;
  onLoadDemo: () => void;
  onJumpToModule: (mod: 'eis' | 'pulse' | 'cc') => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

function fmtVal(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-2 || a >= 1e4)) return v.toExponential(digits - 1);
  return Number(v.toPrecision(digits)).toString();
}

export function CrossModalWorkbench({
  eisSpectra,
  eisFitsByKey,
  eisDirtyByKey = {},
  ccCurves,
  pulsePayload,
  voltageOverrides: externalVoltageOverrides,
  setVoltageOverrides: externalSetVoltageOverrides,
  tempOverrides: externalTempOverrides,
  setTempOverrides: externalSetTempOverrides,
  projectEpoch = 0,
  onLoadDemo,
  onJumpToModule,
  onNotify,
}: CrossModalWorkbenchProps) {
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const [analysisView, setAnalysisView] = useState<'potential' | 'arrhenius'>('potential');
  const [arrheniusForm, setArrheniusForm] = useState<ArrheniusForm>('standard');
  const [eisMetric, setEisMetric] = useState<'Rct' | 'Rsei' | 'Rs' | 'Wo_R'>('Rct');
  const [internalVoltageOverrides, setInternalVoltageOverrides] = useState<Record<string, string>>({});
  const [internalTempOverrides, setInternalTempOverrides] = useState<Record<string, string>>({});
  const voltageOverrides = externalVoltageOverrides ?? internalVoltageOverrides;
  const setVoltageOverrides = externalSetVoltageOverrides ?? setInternalVoltageOverrides;
  const tempOverrides = externalTempOverrides ?? internalTempOverrides;
  const setTempOverrides = externalSetTempOverrides ?? setInternalTempOverrides;
  const [exportBusy, setExportBusy] = useState(false);
  const [hoveredArrKey, setHoveredArrKey] = useState<string | null>(null);
  const [hoveredSyncPt, setHoveredSyncPt] = useState<{
    key: string;
    source: string;
    label: string;
    voltageV: number;
    metricText: string;
    dirty?: boolean;
  } | null>(null);
  const viewTabBarRef = useRef<HTMLDivElement | null>(null);

  const eisPoints = useMemo(() => {
    return eisSpectra.map((sp, idx) => {
      const key = sp.metadata.file_path;
      const auto = extractSpectrumCoords(key);
      const overrideStr = voltageOverrides[key];
      const overrideNum =
        overrideStr !== undefined && overrideStr.trim() !== '' ? Number(overrideStr) : null;
      const voltageV =
        overrideNum !== null && Number.isFinite(overrideNum) ? overrideNum : auto.voltageV;

      const tempStr = tempOverrides[key];
      const tempNum =
        tempStr !== undefined && tempStr.trim() !== '' ? Number(tempStr) : null;
      const temperatureC =
        tempNum !== null && Number.isFinite(tempNum) ? tempNum : auto.temperatureC;

      const fit = eisFitsByKey[key] ?? null;
      return {
        idx,
        key,
        fileName: key.replace(/^.*[\\/]/, ''),
        sampleId: auto.sampleId,
        shortLabel: auto.shortLabel,
        voltageV,
        temperatureC,
        timeMin: auto.timeMin,
        fit,
        isDirty: Boolean(eisDirtyByKey[key] && fit),
        metricVal: fit?.parameters[eisMetric] ?? null,
      };
    });
  }, [eisSpectra, eisFitsByKey, eisDirtyByKey, eisMetric, voltageOverrides, tempOverrides]);

  const validEisVoltagePts = useMemo(
    () =>
      eisPoints
        .filter((p) => p.voltageV !== null && p.metricVal !== null && Number.isFinite(p.metricVal))
        .sort((a, b) => (a.voltageV ?? 0) - (b.voltageV ?? 0)),
    [eisPoints],
  );

  const arrheniusResult = useMemo(() => {
    const samples = eisPoints
      .filter(
        (p) =>
          p.temperatureC !== null &&
          p.metricVal !== null &&
          Number.isFinite(p.metricVal) &&
          p.metricVal > 0,
      )
      .map((p) => ({
        key: p.key,
        label: p.shortLabel,
        temperatureC: p.temperatureC as number,
        resistanceOhm: p.metricVal as number,
      }));
    return fitArrheniusActivationEnergy(samples, arrheniusForm);
  }, [eisPoints, arrheniusForm]);

  const gittAllPts = useMemo(
    () => pulsePayload.gittSeries.flatMap((s) => s.points),
    [pulsePayload.gittSeries],
  );

  const hasAnyData =
    eisSpectra.length > 0 ||
    ccCurves.length > 0 ||
    pulsePayload.gittSeries.length > 0 ||
    pulsePayload.dcrRows.length > 0;

  // Shared voltage domain across EIS, GITT & CC
  const sharedVoltageBounds = useMemo(() => {
    const vs: number[] = [
      ...validEisVoltagePts.map((p) => p.voltageV as number),
      ...gittAllPts.map((p) => p.medianVoltageV),
    ];
    if (gittAllPts.length === 0 && ccCurves[0]?.voltage_v.length) {
      const [ccLo, ccHi] = arrayMinMax(ccCurves[0].voltage_v, 1.5, 3.5);
      vs.push(ccLo, ccHi);
    }
    if (vs.length === 0) return { minV: 1.5, maxV: 3.5 };
    const [lo, hi] = arrayMinMax(vs, 1.5, 3.5);
    const pad = Math.max((hi - lo) * 0.08, 0.08);
    return { minV: lo - pad, maxV: hi + pad };
  }, [validEisVoltagePts, gittAllPts, ccCurves]);

  const hasManualOverrides =
    Object.values(voltageOverrides).some((v) => v.trim() !== '') ||
    Object.values(tempOverrides).some((v) => v.trim() !== '');

  const viewTabIndicator = useSlidingIndicator(
    viewTabBarRef,
    analysisView,
    [hasAnyData, eisSpectra.length, ccCurves.length],
  );

  const handleClearManualOverrides = () => {
    const clearedEpoch = projectEpochRef.current;
    const snapVoltages = { ...voltageOverrides };
    const snapTemps = { ...tempOverrides };
    setVoltageOverrides({});
    setTempOverrides({});
    onNotify('已清空电位与温度手动覆盖，恢复文件名自动解析', 'info', {
      actionLabel: '撤销',
      durationMs: 6500,
      onAction: () => {
        if (projectEpochRef.current !== clearedEpoch) return;
        setVoltageOverrides((cur) => mergeUndoOverrides(snapVoltages, cur));
        setTempOverrides((cur) => mergeUndoOverrides(snapTemps, cur));
      },
    });
  };

  const handleExportJointWorkbook = async () => {
    const startedEpoch = projectEpochRef.current;
    try {
      setExportBusy(true);
      const { createXlsxWorkbook } = await import('../app/xlsx');
      const sheets: XlsxSheet[] = [];

      if (eisPoints.length > 0) {
        const cols = [
          'Index',
          'Sample',
          'File',
          'Voltage_V',
          'Temperature_C',
          'Time_min',
          'Model',
          'Rs_Ohm',
          'Rsei_Ohm',
          'Rct_Ohm',
          'C_eff_ct_F',
          'Tau_ct_s',
          'Wo_R_Ohm',
          'Wo_T_s',
          'Wo_P',
          'Chi2_Reduced',
        ];
        const rows: Record<string, XlsxCellValue>[] = eisPoints.map((p) => ({
          Index: p.idx + 1,
          Sample: p.sampleId,
          File: p.fileName,
          Voltage_V: p.voltageV,
          Temperature_C: p.temperatureC,
          Time_min: p.timeMin,
          Model: p.fit?.model_label ?? '未拟合',
          Rs_Ohm: p.fit?.parameters.Rs ?? null,
          Rsei_Ohm: p.fit?.parameters.Rsei ?? null,
          Rct_Ohm: p.fit?.parameters.Rct ?? null,
          C_eff_ct_F: p.fit?.statistics.c_eff_ct_f ?? p.fit?.statistics.c_eff_f ?? null,
          Tau_ct_s: p.fit?.statistics.tau_ct_s ?? p.fit?.statistics.tau_eff_s ?? null,
          Wo_R_Ohm: p.fit?.parameters.Wo_R ?? null,
          Wo_T_s: p.fit?.parameters.Wo_T ?? null,
          Wo_P: p.fit?.parameters.Wo_P ?? null,
          Chi2_Reduced: p.fit?.statistics.chi2_reduced ?? null,
        }));
        sheets.push({ name: '1_EIS_Kinetics', columns: cols, rows });
      }

      if (pulsePayload.gittSeries.length > 0) {
        const cols = ['Series', 'Pulse_Order', 'Median_Voltage_V', 'D_app_cm2_s', 'log10_D_app'];
        const rows: Record<string, XlsxCellValue>[] = pulsePayload.gittSeries.flatMap((s) =>
          s.points.map((pt) => ({
            Series: s.seriesLabel,
            Pulse_Order: pt.pulseOrder,
            Median_Voltage_V: pt.medianVoltageV,
            D_app_cm2_s: pt.dAppCm2PerS,
            log10_D_app: pt.dAppCm2PerS > 0 ? Math.log10(pt.dAppCm2PerS) : null,
          })),
        );
        sheets.push({ name: '2_GITT_Diffusion', columns: cols, rows });
      }

      if (pulsePayload.dcrRows.length > 0) {
        const cols = ['File', 'Event_Index', 'Terminal_DCR_Ohm'];
        const rows: Record<string, XlsxCellValue>[] = pulsePayload.dcrRows.map((r) => ({
          File: r.fileName,
          Event_Index: r.eventIndex,
          Terminal_DCR_Ohm: r.terminalOhm,
        }));
        sheets.push({ name: '3_DCR_Resistance', columns: cols, rows });
      }

      if (ccCurves.length > 0) {
        const cols = [
          'Sample',
          'Mode',
          'Segment_Index',
          'Start_V',
          'End_V',
          'Target_V',
          'Points',
          'Duration_s',
          'Source_File',
        ];
        const rows: Record<string, XlsxCellValue>[] = ccCurves.flatMap((c) =>
          c.segments.map((seg, idx) => ({
            Sample: c.sample_id,
            Mode: c.mode,
            Segment_Index: idx + 1,
            Start_V: seg.voltage_v[0] ?? null,
            End_V: seg.voltage_v[seg.voltage_v.length - 1] ?? null,
            Target_V: seg.target_voltage_v,
            Points: seg.voltage_v.length,
            Duration_s: Math.max(0, (seg.voltage_v.length - 1) * seg.sample_interval_s),
            Source_File: seg.source_name,
          })),
        );
        sheets.push({ name: '4_CC_Segments', columns: cols, rows });
      }

      if (arrheniusResult) {
        const cols = [
          'Label',
          'Metric',
          'Form',
          'Temperature_C',
          'Temperature_K',
          'Inv_1000_T_K',
          'Resistance_Ohm',
          'Ln_Conductance',
          'Fitted_Ln_Conductance',
          'Ea_kJ_mol',
          'Ea_eV',
          'Uncertainty_eV',
          'R_Squared',
        ];
        const rows: Record<string, XlsxCellValue>[] = arrheniusResult.points.map((pt, idx) => ({
          Label: pt.label,
          Metric: eisMetric,
          Form: arrheniusResult.form,
          Temperature_C: pt.temperatureC,
          Temperature_K: pt.temperatureK,
          Inv_1000_T_K: pt.inv1000TK,
          Resistance_Ohm: pt.resistanceOhm,
          Ln_Conductance: pt.lnConductance,
          Fitted_Ln_Conductance: pt.fittedLnConductance,
          Ea_kJ_mol: idx === 0 ? arrheniusResult.activationEnergyKjPerMol : null,
          Ea_eV: idx === 0 ? arrheniusResult.activationEnergyEv : null,
          Uncertainty_eV: idx === 0 ? arrheniusResult.uncertaintyEv : null,
          R_Squared: idx === 0 ? arrheniusResult.rSquared : null,
        }));
        sheets.push({ name: '5_EIS_Arrhenius', columns: cols, rows });
      }

      if (sheets.length === 0) {
        onNotify('暂无可导出的跨表征分析数据', 'warn');
        return;
      }

      const blob = await createXlsxWorkbook(sheets);
      if (projectEpochRef.current !== startedEpoch) return;
      const defaultName = `electrochem_joint_kinetics_${new Date().toISOString().slice(0, 10)}.xlsx`;
      const savedPath = await saveBlobWithNativeDialog(
        defaultName,
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (savedPath) {
        onNotify(`已导出多维联合工作簿: ${savedPath}`, 'ok');
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`联合工作簿导出失败: ${String(err)}`, 'err');
      }
    } finally {
      setExportBusy(false);
    }
  };

  // Render Arrhenius linear regression SVG: ln(1/R) or ln(T/R) vs 1000 / T [K^-1]
  const renderArrheniusCanvas = () => {
    const W = 780;
    const H = 410;
    const padL = 68;
    const padR = 28;
    const padT = 32;
    const padB = 50;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const pts = arrheniusResult?.points ?? [];
    const xs = pts.map((p) => p.inv1000TK);
    const ys = pts.flatMap((p) => [p.lnConductance, p.fittedLnConductance]);
    const [rawX0, rawX1] = arrayMinMax(xs, 3.0, 3.6);
    const [rawY0, rawY1] = arrayMinMax(ys, -5, 0);
    const dx = Math.max((rawX1 - rawX0) * 0.12, 0.05);
    const dy = Math.max((rawY1 - rawY0) * 0.14, 0.25);
    const minX = rawX0 - dx;
    const maxX = rawX1 + dx;
    const minY = rawY0 - dy;
    const maxY = rawY1 + dy;

    const toX = (x: number) => padL + ((x - minX) / (maxX - minX || 1)) * plotW;
    const toY = (y: number) => padT + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;

    const yAxisTitle =
      arrheniusForm === 'modified' ? `ln(T / ${eisMetric}) [K·Ω⁻¹]` : `ln(1 / ${eisMetric}) [Ω⁻¹]`;

    return (
      <div className="ecm-chart-card">
        <div className="ecm-chart-card__head" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong>变温阻抗 Arrhenius 线性拟合与表观活化能提取</strong>
            <span>
              自动识别文件名 `25C`/`-10degC` 温度标签，或直接在右侧表格输入各谱实测温度
            </span>
          </div>
          <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
            <select
              className="ecm-select ecm-select--compact"
              value={eisMetric}
              onChange={(e) => setEisMetric(e.target.value as 'Rct' | 'Rsei' | 'Rs' | 'Wo_R')}
            >
              <option value="Rct">目标电阻: Rct</option>
              <option value="Rsei">目标电阻: Rsei</option>
              <option value="Rs">目标电阻: Rs</option>
              <option value="Wo_R">目标电阻: Wo_R</option>
            </select>
            <select
              className="ecm-select ecm-select--compact"
              value={arrheniusForm}
              onChange={(e) => setArrheniusForm(e.target.value as ArrheniusForm)}
            >
              <option value="standard">标准形式 ln(1/R) vs 1000/T</option>
              <option value="modified">修正形式 ln(T/R) vs 1000/T</option>
            </select>
          </div>
        </div>

        {arrheniusResult ? (
          <div className="ecm-row-gap" style={{ padding: '4px 14px 6px', flexWrap: 'wrap' }}>
            <span className="ecm-meta-chip">
              活化能 Ea ={' '}
              <strong>
                {arrheniusResult.activationEnergyKjPerMol.toFixed(2)}
                {arrheniusResult.uncertaintyKjPerMol !== null
                  ? ` ± ${arrheniusResult.uncertaintyKjPerMol.toFixed(2)}`
                  : ''}{' '}
                kJ·mol⁻¹
              </strong>
            </span>
            <span className="ecm-meta-chip">
              电子伏特 Ea ={' '}
              <strong>
                {arrheniusResult.activationEnergyEv.toFixed(3)}
                {arrheniusResult.uncertaintyEv !== null
                  ? ` ± ${arrheniusResult.uncertaintyEv.toFixed(3)}`
                  : ''}{' '}
                eV
              </strong>
            </span>
            <span className="ecm-meta-chip">
              线性度 R² = <strong>{arrheniusResult.rSquared.toFixed(4)}</strong>（N ={' '}
              {arrheniusResult.points.length} 温度点）
            </span>
          </div>
        ) : (
          <div className="ecm-row-gap" style={{ padding: '4px 14px 6px' }}>
            <span className="ecm-diag-note">
              需至少 2 个已完成拟合且具备不同实测温度 T (°C) 的阻抗谱（可在右侧表格输入真实温度）。
            </span>
          </div>
        )}

        <div className="ecm-svg-wrap">
          <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Arrhenius activation energy fit">
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={padL} y={padT} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const xv = minX + (maxX - minX) * f;
            const yv = minY + (maxY - minY) * f;
            return (
              <g key={f}>
                <line x1={toX(xv)} y1={padT} x2={toX(xv)} y2={padT + plotH} stroke="var(--ecm-plot-grid)" />
                <line x1={toX(xv)} y1={padT + plotH} x2={toX(xv)} y2={padT + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={toX(xv)} y={padT + plotH + 17} textAnchor="middle" className="ecm-axis-tick">
                  {xv.toFixed(3)}
                </text>
                <line x1={padL} y1={toY(yv)} x2={padL + plotW} y2={toY(yv)} stroke="var(--ecm-plot-grid)" />
                <line x1={padL - 4} y1={toY(yv)} x2={padL} y2={toY(yv)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={padL - 8} y={toY(yv) + 4} textAnchor="end" className="ecm-axis-tick">
                  {yv.toFixed(2)}
                </text>
              </g>
            );
          })}
          <rect x={padL} y={padT} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={padL + plotW / 2} y={H - 5} textAnchor="middle" className="ecm-axis-label">
            1000 / T / K⁻¹
          </text>
          <text
            x={17}
            y={padT + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 17 ${padT + plotH / 2})`}
            className="ecm-axis-label"
          >
            {yAxisTitle}
          </text>

          {arrheniusResult ? (
            <>
              <line
                x1={toX(minX + dx * 0.35)}
                y1={toY(
                  arrheniusResult.intercept + arrheniusResult.slope * (minX + dx * 0.35),
                )}
                x2={toX(maxX - dx * 0.35)}
                y2={toY(
                  arrheniusResult.intercept + arrheniusResult.slope * (maxX - dx * 0.35),
                )}
                stroke="#0284C7"
                strokeWidth="2.2"
                strokeDasharray="6 4"
              />
              {arrheniusResult.points.map((pt) => {
                const hovered = hoveredArrKey === pt.key;
                const ptDirty = Boolean(eisDirtyByKey[pt.key]);
                return (
                  <g
                    key={pt.key}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredArrKey(pt.key)}
                    onMouseLeave={() => setHoveredArrKey(null)}
                  >
                    {hovered && (
                      <line
                        x1={toX(pt.inv1000TK)}
                        y1={padT}
                        x2={toX(pt.inv1000TK)}
                        y2={padT + plotH}
                        stroke="var(--ecm-plot-axis)"
                        strokeDasharray="3 3"
                        strokeOpacity={0.55}
                      />
                    )}
                    <circle
                      cx={toX(pt.inv1000TK)}
                      cy={toY(pt.lnConductance)}
                      r={hovered ? 6.8 : 5.2}
                      fill={ptDirty ? '#D97706' : '#DC2626'}
                      stroke="var(--ecm-plot-marker-bg)"
                      strokeWidth="1.5"
                    >
                      <title>{`${pt.label}: T=${pt.temperatureC}°C (1000/T=${pt.inv1000TK.toFixed(3)} K⁻¹), ${eisMetric}=${fmtVal(pt.resistanceOhm, 4)} Ω${ptDirty ? '（参数待重算）' : ''}`}</title>
                    </circle>
                    <text
                      x={toX(pt.inv1000TK)}
                      y={toY(pt.lnConductance) - 9}
                      textAnchor="middle"
                      fill="var(--ecm-plot-label)"
                      fontFamily="var(--ecm-font-plot)"
                      fontSize="10.5"
                      fontWeight="600"
                    >
                      {pt.temperatureC}°C
                    </text>
                  </g>
                );
              })}
              <text
                x={padL + plotW - 12}
                y={padT + 22}
                textAnchor="end"
                fill="#0284C7"
                fontFamily="var(--ecm-font-plot)"
                fontSize="12"
                fontWeight="700"
              >
                {`Ea = ${arrheniusResult.activationEnergyEv.toFixed(3)} eV (${arrheniusResult.activationEnergyKjPerMol.toFixed(1)} kJ/mol), R² = ${arrheniusResult.rSquared.toFixed(4)}`}
              </text>
            </>
          ) : (
            <text x={padL + plotW / 2} y={padT + plotH / 2} textAnchor="middle" fill="var(--ecm-plot-sublabel)" fontFamily="var(--ecm-font-plot)" fontSize="12">
              在右侧表格填入各谱图对应的实验温度 T (°C) 并完成阻抗拟合后，自动绘制 Arrhenius 回归直线与活化能 Ea
            </text>
          )}
          </svg>
          {(() => {
            const activePt = arrheniusResult?.points.find((pt) => pt.key === hoveredArrKey) ?? null;
            return (
              <div className={`ecm-hover-readout ${activePt ? '' : 'is-idle'}`}>
                {activePt ? (
                  <>
                    <span>{activePt.label}</span>
                    <span>T = {activePt.temperatureC} °C (1000/T = {activePt.inv1000TK.toFixed(3)} K⁻¹)</span>
                    <span>{eisMetric} = {fmtVal(activePt.resistanceOhm, 4)} Ω</span>
                    {eisDirtyByKey[activePt.key] && <span className="ecm-status-text--warn">参数待重算</span>}
                  </>
                ) : (
                  <span>悬停 Arrhenius 数据点查看温度与实测电阻明细</span>
                )}
              </div>
            );
          })()}
        </div>
      </div>
    );
  };

  // Render synchronized dual-panel SVG (Top: EIS R vs V; Bottom: GITT log10 D vs V or CC E(t))
  const renderSynchronizedCanvas = () => {
    const W = 780;
    const H = 430;
    const padL = 66;
    const padR = 26;
    const plotW = W - padL - padR;

    const topY0 = 26;
    const topH = 162;
    const botY0 = 232;
    const botH = 158;

    const { minV, maxV } = sharedVoltageBounds;
    // Standard battery discharge direction: high voltage on left -> low voltage on right
    const toVX = (v: number) => padL + ((maxV - v) / (maxV - minV || 1)) * plotW;

    const eisVals = validEisVoltagePts.map((p) => p.metricVal as number);
    const [rawMinEis, rawMaxEis] = arrayMinMax(eisVals, 0, 100);
    const minEis = eisVals.length ? Math.max(0, rawMinEis * 0.85) : 0;
    const maxEis = eisVals.length ? rawMaxEis * 1.15 : 100;
    const toTopY = (y: number) => topY0 + topH - ((y - minEis) / (maxEis - minEis || 1)) * topH;

    const logDs = gittAllPts
      .filter((p) => p.dAppCm2PerS > 0)
      .map((p) => Math.log10(p.dAppCm2PerS));
    const [rawMinLogD, rawMaxLogD] = arrayMinMax(logDs, -14, -9);
    const minLogD = logDs.length ? Math.floor(rawMinLogD) - 0.3 : -14;
    const maxLogD = logDs.length ? Math.ceil(rawMaxLogD) + 0.3 : -9;
    const toBotLogY = (ld: number) =>
      botY0 + botH - ((ld - minLogD) / (maxLogD - minLogD || 1)) * botH;

    const vTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => maxV - (maxV - minV) * f);

    const eisSortedByX = [...validEisVoltagePts].sort(
      (a, b) => (b.voltageV ?? 0) - (a.voltageV ?? 0),
    );
    const eisPath = eisSortedByX
      .map(
        (p, idx) =>
          `${idx === 0 ? 'M' : 'L'}${toVX(p.voltageV as number).toFixed(2)},${toTopY(
            p.metricVal as number,
          ).toFixed(2)}`,
      )
      .join(' ');

    // If no GITT loaded yet, bottom panel shows merged CC discharge curve E vs t with EIS sampling lines!
    const showCcInBottom = gittAllPts.length === 0 && ccCurves.length > 0;
    const ccFirst = ccCurves[0];
    const maxCcMin = ccFirst
      ? Math.max((ccFirst.total_time_s[ccFirst.total_time_s.length - 1] ?? 60) / 60, 1e-3)
      : 60;
    const toCcX = (tMin: number) => padL + (tMin / maxCcMin) * plotW;
    const toCcY = (v: number) => botY0 + botH - ((v - minV) / (maxV - minV || 1)) * botH;

    return (
      <div className="ecm-chart-card">
        <div className="ecm-chart-card__head" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong>
              {showCcInBottom
                ? '原位阻抗动力学参数 vs 恒流充放电平台联合图'
                : '共电位轴界面阻抗与固相表观扩散系数联合演化图'}
            </strong>
            <span>放电方向：高电位 → 低电位对齐</span>
          </div>
          <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
            <select
              className="ecm-select ecm-select--compact"
              value={eisMetric}
              onChange={(e) => setEisMetric(e.target.value as 'Rct' | 'Rsei' | 'Rs' | 'Wo_R')}
            >
              <option value="Rct">EIS 指标: Rct (电荷转移阻抗)</option>
              <option value="Rsei">EIS 指标: Rsei (界面膜阻抗)</option>
              <option value="Rs">EIS 指标: Rs (欧姆内阻)</option>
              <option value="Wo_R">EIS 指标: Wo_R (扩散阻抗幅值)</option>
            </select>
          </div>
        </div>

        <div className="ecm-svg-wrap">
          <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Cross-modal synchronized kinetics plot">
            <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
            <rect x={padL} y={topY0} width={plotW} height={topH} fill="var(--ecm-plot-canvas)" />
            <rect x={padL} y={botY0} width={plotW} height={botH} fill="var(--ecm-plot-canvas)" />
            {/* TOP PANEL: EIS Metric vs Voltage */}
            {vTicks.map((v, idx) => (
              <g key={`vt-${idx}`}>
                <line x1={toVX(v)} y1={topY0} x2={toVX(v)} y2={topY0 + topH} stroke="var(--ecm-plot-grid)" />
                <line x1={toVX(v)} y1={topY0 + topH} x2={toVX(v)} y2={topY0 + topH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={toVX(v)} y={topY0 + topH + 16} textAnchor="middle" className="ecm-axis-tick">
                  {v.toFixed(2)} V
                </text>
              </g>
            ))}
            {[0, 0.5, 1].map((f) => {
              const val = minEis + (maxEis - minEis) * f;
              return (
                <g key={`et-${f}`}>
                  <line x1={padL} y1={toTopY(val)} x2={padL + plotW} y2={toTopY(val)} stroke="var(--ecm-plot-grid)" />
                  <line x1={padL - 4} y1={toTopY(val)} x2={padL} y2={toTopY(val)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                  <text x={padL - 8} y={toTopY(val) + 3.5} textAnchor="end" className="ecm-axis-tick">
                    {fmtVal(val, 3)}
                  </text>
                </g>
              );
            })}
            <rect x={padL} y={topY0} width={plotW} height={topH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
            <text
              x={16}
              y={topY0 + topH / 2}
              textAnchor="middle"
              transform={`rotate(-90 16 ${topY0 + topH / 2})`}
              className="ecm-axis-label"
            >
              {eisMetric} / Ω
            </text>
            <text x={padL + 10} y={topY0 + 16} fill="var(--ecm-plot-label)" fontFamily="var(--ecm-font-plot)" fontSize="11" fontWeight="700">
              (a) 交流阻抗提取参数 {eisMetric}(E)
            </text>

            {eisPath ? (
              <>
                <path d={eisPath} fill="none" stroke="#DC2626" strokeWidth="2.2" />
                {eisSortedByX.map((p) => {
                  const ptKey = `eis:${p.key}`;
                  const hovered = hoveredSyncPt?.key === ptKey;
                  return (
                    <circle
                      key={p.key}
                      cx={toVX(p.voltageV as number)}
                      cy={toTopY(p.metricVal as number)}
                      r={hovered ? 6.2 : 4.5}
                      fill={p.isDirty ? '#D97706' : '#DC2626'}
                      stroke="var(--ecm-plot-marker-bg)"
                      strokeWidth="1.4"
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() =>
                        setHoveredSyncPt({
                          key: ptKey,
                          source: 'EIS',
                          label: p.shortLabel,
                          voltageV: p.voltageV as number,
                          metricText: `${eisMetric} = ${fmtVal(p.metricVal, 4)} Ω`,
                          dirty: p.isDirty,
                        })
                      }
                      onMouseLeave={() => setHoveredSyncPt(null)}
                    >
                      <title>{`${p.fileName}: E=${p.voltageV}V, ${eisMetric}=${fmtVal(p.metricVal, 4)} Ω${p.isDirty ? '（参数待重算）' : ''}`}</title>
                    </circle>
                  );
                })}
              </>
            ) : (
            <text x={padL + plotW / 2} y={topY0 + topH / 2} textAnchor="middle" fill="var(--ecm-plot-sublabel)" fontFamily="var(--ecm-font-plot)" fontSize="12">
              完成 EIS 谱图拟合并确认电位坐标后，在此绘制 {eisMetric}-电位演化曲线
            </text>
          )}

          {/* BOTTOM PANEL: Either GITT log10(D_app) vs Shared Voltage OR CC E(t) Plateau */}
          <rect x={padL} y={botY0} width={plotW} height={botH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          {!showCcInBottom ? (
            <>
              {vTicks.map((v, idx) => (
                <g key={`vb-${idx}`}>
                  <line x1={toVX(v)} y1={botY0} x2={toVX(v)} y2={botY0 + botH} stroke="var(--ecm-plot-grid)" />
                  <line x1={toVX(v)} y1={botY0 + botH} x2={toVX(v)} y2={botY0 + botH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                  <text x={toVX(v)} y={botY0 + botH + 17} textAnchor="middle" className="ecm-axis-tick">
                    {v.toFixed(2)}
                  </text>
                </g>
              ))}
              {[0, 0.5, 1].map((f) => {
                const ld = minLogD + (maxLogD - minLogD) * f;
                return (
                  <g key={`gd-${f}`}>
                    <line x1={padL} y1={toBotLogY(ld)} x2={padL + plotW} y2={toBotLogY(ld)} stroke="var(--ecm-plot-grid)" />
                    <line x1={padL - 4} y1={toBotLogY(ld)} x2={padL} y2={toBotLogY(ld)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                    <text x={padL - 8} y={toBotLogY(ld) + 3.5} textAnchor="end" className="ecm-axis-tick">
                      10^{ld.toFixed(1)}
                    </text>
                  </g>
                );
              })}
              <text
                x={16}
                y={botY0 + botH / 2}
                textAnchor="middle"
                transform={`rotate(-90 16 ${botY0 + botH / 2})`}
                className="ecm-axis-label"
              >
                D_app / cm²·s⁻¹
              </text>
              <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" className="ecm-axis-label">
                电极电位 / 放电中值电压 E / V
              </text>
              <text x={padL + 10} y={botY0 + 16} fill="var(--ecm-plot-label)" fontFamily="var(--ecm-font-plot)" fontSize="11" fontWeight="700">
                (b) GITT WH 端点法表观扩散系数 D_app(E)
              </text>

              {pulsePayload.gittSeries.length > 0 ? (
                pulsePayload.gittSeries.map((s, sIdx) => {
                  const color = s.color || SERIES_PALETTE[sIdx % SERIES_PALETTE.length];
                  const valid = s.points
                    .filter((pt) => pt.dAppCm2PerS > 0)
                    .sort((a, b) => b.medianVoltageV - a.medianVoltageV);
                  const d = valid
                    .map(
                      (pt, i) =>
                        `${i === 0 ? 'M' : 'L'}${toVX(pt.medianVoltageV).toFixed(2)},${toBotLogY(
                          Math.log10(pt.dAppCm2PerS),
                        ).toFixed(2)}`,
                    )
                    .join(' ');
                  return (
                    <g key={s.seriesId}>
                      {d && <path d={d} fill="none" stroke={color} strokeWidth="2.1" />}
                      {valid.map((pt) => {
                        const ptKey = `gitt:${s.seriesId}:${pt.pulseOrder}`;
                        const hovered = hoveredSyncPt?.key === ptKey;
                        return (
                          <circle
                            key={`${s.seriesId}-${pt.pulseOrder}`}
                            cx={toVX(pt.medianVoltageV)}
                            cy={toBotLogY(Math.log10(pt.dAppCm2PerS))}
                            r={hovered ? 5.2 : 3.5}
                            fill={color}
                            stroke="var(--ecm-plot-marker-bg)"
                            strokeWidth="1"
                            style={{ cursor: 'pointer' }}
                            onMouseEnter={() =>
                              setHoveredSyncPt({
                                key: ptKey,
                                source: 'GITT',
                                label: `${s.seriesLabel} #${pt.pulseOrder}`,
                                voltageV: pt.medianVoltageV,
                                metricText: `D_app = ${pt.dAppCm2PerS.toExponential(3)} cm²·s⁻¹`,
                              })
                            }
                            onMouseLeave={() => setHoveredSyncPt(null)}
                          >
                            <title>{`${s.seriesLabel} #${pt.pulseOrder}: E=${pt.medianVoltageV.toFixed(3)}V, D=${pt.dAppCm2PerS.toExponential(3)}`}</title>
                          </circle>
                        );
                      })}
                    </g>
                  );
                })
              ) : (
                <text x={padL + plotW / 2} y={botY0 + botH / 2} textAnchor="middle" fill="var(--ecm-plot-sublabel)" fontFamily="var(--ecm-font-plot)" fontSize="12">
                  在「脉冲动力学 GITT / DCR」模块导入 NDAX/CEX 并确认配方后，将自动同步绘制 D_app(E)
                </text>
              )}
            </>
          ) : (
            <>
              {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                const tm = maxCcMin * f;
                return (
                  <g key={`cct-${f}`}>
                    <line x1={toCcX(tm)} y1={botY0} x2={toCcX(tm)} y2={botY0 + botH} stroke="var(--ecm-plot-grid)" />
                    <line x1={toCcX(tm)} y1={botY0 + botH} x2={toCcX(tm)} y2={botY0 + botH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                    <text x={toCcX(tm)} y={botY0 + botH + 17} textAnchor="middle" className="ecm-axis-tick">
                      {tm.toFixed(0)} min
                    </text>
                  </g>
                );
              })}
              {[0, 0.5, 1].map((f) => {
                const vv = minV + (maxV - minV) * f;
                return (
                  <g key={`ccv-${f}`}>
                    <line x1={padL} y1={toCcY(vv)} x2={padL + plotW} y2={toCcY(vv)} stroke="var(--ecm-plot-grid)" />
                    <line x1={padL - 4} y1={toCcY(vv)} x2={padL} y2={toCcY(vv)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                    <text x={padL - 8} y={toCcY(vv) + 3.5} textAnchor="end" className="ecm-axis-tick">
                      {vv.toFixed(2)} V
                    </text>
                  </g>
                );
              })}
              {eisSortedByX.map((p) => (
                <line
                  key={`ref-${p.key}`}
                  x1={padL}
                  y1={toCcY(p.voltageV as number)}
                  x2={padL + plotW}
                  y2={toCcY(p.voltageV as number)}
                  stroke="rgba(220, 38, 38, 0.5)"
                  strokeDasharray="3 3"
                />
              ))}
              {ccFirst && (
                <path
                  d={decimateTimeVoltagePath(
                    ccFirst.total_time_s,
                    ccFirst.voltage_v,
                    toCcX,
                    toCcY,
                    1800,
                  )}
                  fill="none"
                  stroke="#0284C7"
                  strokeWidth="2.1"
                />
              )}
              <text
                x={16}
                y={botY0 + botH / 2}
                textAnchor="middle"
                transform={`rotate(-90 16 ${botY0 + botH / 2})`}
                className="ecm-axis-label"
              >
                CC 电压 / V
              </text>
              <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" className="ecm-axis-label">
                恒流充放电时间 / min（红色虚线对应上方原位 EIS 采样电位）
              </text>
              <text x={padL + 10} y={botY0 + 16} fill="var(--ecm-plot-label)" fontFamily="var(--ecm-font-plot)" fontSize="11" fontWeight="700">
                (b) 同步恒流充放电曲线 E(t) ({ccFirst.sample_id})
              </text>
            </>
          )}
          </svg>
          <div className={`ecm-hover-readout ${hoveredSyncPt ? '' : 'is-idle'}`}>
            {hoveredSyncPt ? (
              <>
                <span>[{hoveredSyncPt.source}] {hoveredSyncPt.label}</span>
                <span>E = {hoveredSyncPt.voltageV.toFixed(3)} V</span>
                <span>{hoveredSyncPt.metricText}</span>
                {hoveredSyncPt.dirty && <span className="ecm-status-text--warn">参数待重算</span>}
              </>
            ) : (
              <span>悬停 EIS 或 GITT 数据点查看跨表征电位对齐数值</span>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="ecm-cross-studio-wrap">
      <div className="ecm-cross-studio">
        <div className="ecm-spectrum-bar" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
            <strong>跨表征电化学动力学与变温活化能</strong>
            <div
              ref={viewTabBarRef}
              className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
              role="tablist"
              aria-label="跨表征分析视图切换"
            >
              <SlidingIndicator metrics={viewTabIndicator} />
              <button
                type="button"
                role="tab"
                data-tab-key="potential"
                aria-selected={analysisView === 'potential'}
                className={analysisView === 'potential' ? 'is-active' : ''}
                onClick={() => setAnalysisView('potential')}
              >
                共电位动力学 E(V)
              </button>
              <button
                type="button"
                role="tab"
                data-tab-key="arrhenius"
                aria-selected={analysisView === 'arrhenius'}
                className={analysisView === 'arrhenius' ? 'is-active' : ''}
                onClick={() => setAnalysisView('arrhenius')}
              >
                变温 Arrhenius 活化能 Ea
              </button>
            </div>
            <span className="ecm-meta-chip">
              EIS {eisSpectra.length} | GITT {pulsePayload.gittSeries.length} 组 | DCR {pulsePayload.dcrRows.length} 点 | CC {ccCurves.length} 条
            </span>
          </div>
          <div className="ecm-row-gap">
            <button type="button" className="ecm-btn" onClick={onLoadDemo}>
              <Sparkles size={14} />
              加载原位演示序列
            </button>
            <button
              type="button"
              className="ecm-btn ecm-btn--primary"
              disabled={!hasAnyData || exportBusy}
              onClick={handleExportJointWorkbook}
            >
              <Download size={15} />
              导出跨模块联合工作簿 (.xlsx)
            </button>
          </div>
        </div>

        {!hasAnyData ? (
          <div className="ecm-canvas-empty">
            <GitCompareArrows size={36} />
            <h3>连接频域界面阻抗、变温活化能与时域脉冲扩散动力学</h3>
            <p>
              当你在「交流阻抗 EIS」、「脉冲动力学 GITT / DCR」或「恒流充放电 CC」中完成分析后，此处会自动按电极电位或温度对齐绘制联合演化图与 Arrhenius 线性回归，并合并输出同一个多工作表 Origin Excel 文件。
            </p>
            <div className="ecm-row-gap">
              <button type="button" className="ecm-btn ecm-btn--primary" onClick={onLoadDemo}>
                <Sparkles size={15} />
                一键体验内置原位 EIS + CC 联合示例
              </button>
              <button type="button" className="ecm-btn" onClick={() => onJumpToModule('eis')}>
                前往 EIS 模块
              </button>
              <button type="button" className="ecm-btn" onClick={() => onJumpToModule('pulse')}>
                前往 GITT / DCR 模块
              </button>
            </div>
          </div>
        ) : (
          <div className="ecm-cross-grid">
            <div className="ecm-stack">
              {analysisView === 'arrhenius' ? renderArrheniusCanvas() : renderSynchronizedCanvas()}
            </div>

            <div className="ecm-section-box">
              <div className="ecm-section-head" style={{ flexWrap: 'wrap' }}>
                <strong>EIS 谱图电位 E(V) 与温度 T(°C) 坐标映射表</strong>
                <div className="ecm-row-gap">
                  {hasManualOverrides && (
                    <button
                      type="button"
                      className="ecm-chip-btn"
                      onClick={handleClearManualOverrides}
                    >
                      <RotateCcw size={12} />
                      清空手动覆盖
                    </button>
                  )}
                  {eisSpectra.length > 0 && Object.keys(eisFitsByKey).length === 0 && (
                    <button
                      type="button"
                      className="ecm-chip-btn is-active"
                      onClick={() => onJumpToModule('eis')}
                    >
                      前往执行批量拟合
                    </button>
                  )}
                </div>
              </div>
              {eisPoints.length === 0 ? (
                <p className="ecm-diag-note">尚未加载 EIS 谱图。</p>
              ) : (
                <div className="ecm-table-scroll">
                  <table className="ecm-data-table">
                    <thead>
                      <tr>
                        <th className="is-num">#</th>
                        <th>文件名</th>
                        <th>电位 E / V</th>
                        <th>温度 T / °C</th>
                        <th className="is-num">Rs / Ω</th>
                        <th className="is-num">Rsei / Ω</th>
                        <th className="is-num">Rct / Ω</th>
                      </tr>
                    </thead>
                    <tbody>
                      {eisPoints.map((p) => (
                        <tr key={p.key}>
                          <td className="is-num">{p.idx + 1}</td>
                          <td title={p.fileName}>
                            <span>{p.shortLabel}</span>
                            {p.isDirty && (
                              <span
                                className="ecm-mini-pill is-warn"
                                style={{ marginLeft: 6 }}
                                title="谱图拟合条件已变更，建议回 EIS 重新拟合"
                              >
                                参数待重算
                              </span>
                            )}
                          </td>
                          <td>
                            <input
                              type="text"
                              className="ecm-inline-input"
                              style={{ width: 54 }}
                              placeholder={p.voltageV !== null ? String(p.voltageV) : '电压'}
                              value={voltageOverrides[p.key] ?? (p.voltageV !== null ? String(p.voltageV) : '')}
                              onChange={(e) =>
                                setVoltageOverrides((prev) => ({ ...prev, [p.key]: e.target.value }))
                              }
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              className="ecm-inline-input"
                              style={{ width: 54 }}
                              placeholder={p.temperatureC !== null ? String(p.temperatureC) : '温度'}
                              value={tempOverrides[p.key] ?? (p.temperatureC !== null ? String(p.temperatureC) : '')}
                              onChange={(e) =>
                                setTempOverrides((prev) => ({ ...prev, [p.key]: e.target.value }))
                              }
                            />
                          </td>
                          <td className="is-num">{fmtVal(p.fit?.parameters.Rs, 4)}</td>
                          <td className="is-num">{fmtVal(p.fit?.parameters.Rsei, 4)}</td>
                          <td className="is-num">{fmtVal(p.fit?.parameters.Rct, 4)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default CrossModalWorkbench;
