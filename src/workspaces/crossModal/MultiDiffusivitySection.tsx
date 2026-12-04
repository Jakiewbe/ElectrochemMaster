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
import { analyzePittDataset, extractPittCrossModalSeries } from '../../science/pitt';
import {
  evaluateEisDerivedBundle,
  resolveSpectrumDerivedState,
  type EisDerivedState,
} from '../eis/EisDerivedViews';
import { createEmptyKineticsState, type KineticsPersistedStateV1 } from '../kinetics/kineticsState';
import {
  evaluateConductivityArrheniusFromCrossModal,
  type ConductivityArrheniusPanelState,
} from './ConductivityArrheniusSection';
import type { CrossModalEisPoint, CrossModalGittSeries } from './crossModalExport';

export interface MultiDiffSeries {
  id: string;
  method: 'GITT' | 'PITT_short' | 'PITT_long' | 'EIS_Warburg' | 'CV_Randles';
  label: string;
  color: string;
  points: Array<{ potentialV: number; dCm2PerS: number; note?: string }>;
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
        label: `D_GITT · ${s.seriesLabel}`,
        color: s.color || SERIES_PALETTE[idx % SERIES_PALETTE.length],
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
    const crossPts = extractPittCrossModalSeries(activePitt, pittRes);
    const shortPts = crossPts
      .filter((p) => p.dShortCm2PerS !== null && p.dShortCm2PerS > 0)
      .map((p) => ({ potentialV: p.equilibriumPotentialV, dCm2PerS: p.dShortCm2PerS as number }))
      .sort((a, b) => a.potentialV - b.potentialV);
    const longPts = crossPts
      .filter((p) => p.dLongCm2PerS !== null && p.dLongCm2PerS > 0)
      .map((p) => ({ potentialV: p.equilibriumPotentialV, dCm2PerS: p.dLongCm2PerS as number }))
      .sort((a, b) => a.potentialV - b.potentialV);
    if (shortPts.length > 0) {
      out.push({
        id: `pitt-short-${activePitt.datasetId}`,
        method: 'PITT_short',
        label: `D_PITT(短时 Cottrell) · ${activePitt.fileName}`,
        color: '#0E7490',
        points: shortPts,
      });
    }
    if (longPts.length > 0) {
      out.push({
        id: `pitt-long-${activePitt.datasetId}`,
        method: 'PITT_long',
        label: `D_PITT(长时本征模) · ${activePitt.fileName}`,
        color: '#059669',
        points: longPts,
      });
    }
  }

  const spByKey = new Map(eisSpectra.map((sp) => [sp.metadata.file_path, sp]));
  const eisDiffPts: Array<{ potentialV: number; dCm2PerS: number; note?: string }> = [];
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
      eisDiffPts.push({ potentialV: ep.voltageV, dCm2PerS: dCm2, note: ep.shortLabel });
    }
  }
  if (eisDiffPts.length > 0) {
    eisDiffPts.sort((a, b) => a.potentialV - b.potentialV);
    out.push({
      id: 'eis-warburg',
      method: 'EIS_Warburg',
      label: 'D_EIS (低频 Warburg)',
      color: '#D97706',
      points: eisDiffPts,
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
          label: 'D_CV (Randles–Ševčík)',
          color: '#7C3AED',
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

  const handleExportCrossOrigin = async () => {
    const startedEpoch = epochRef.current;
    const canContinue = () => mountedRef.current && epochRef.current === startedEpoch;
    const condEval = evaluateConductivityArrheniusFromCrossModal({
      eisPoints,
      eisSpectra,
      state: conductivityState,
    });
    const hasCond = condEval.fitResult !== null && condEval.fitResult.points.length >= 2;
    if (series.length === 0 && !hasCond) {
      onNotify('当前尚无跨表征多方法扩散系数或变温电导率数据可导出至 Origin', 'warn');
      return;
    }

    const crossModalPayload: Record<string, unknown> = {};
    if (hasCond && condEval.fitResult) {
      crossModalPayload.conductivity_arrhenius = {
        form: conductivityState.form === 'ln_sigma_t' ? 'modified' : 'standard',
        points: condEval.rows
          .filter(
            (r) =>
              r.selected &&
              r.temperatureC !== null &&
              r.sigmaMsPerCm !== null &&
              r.sigmaMsPerCm > 0,
          )
          .map((r) => ({
            temperature_c: r.temperatureC,
            conductivity_s_cm: (r.sigmaMsPerCm as number) * 1e-3,
          })),
        ea_ev: condEval.fitResult.activationEnergyEv,
        ea_kj_mol: condEval.fitResult.activationEnergyKjPerMol,
        r_squared: condEval.fitResult.rSquared,
      };
    }
    if (series.length > 0) {
      crossModalPayload.multi_d = series.map((s) => ({
        label: s.label,
        potential_v: s.points.map((p) => p.potentialV),
        d_cm2_s: s.points.map((p) => p.dCm2PerS),
      }));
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

  const allE = series.flatMap((s) => s.points.map((p) => p.potentialV));
  const allLogD = series.flatMap((s) => s.points.map((p) => Math.log10(p.dCm2PerS)));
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

        <div className="ecm-chart-card__legend" style={{ gap: 12 }}>
          {series.map((s) => (
            <span key={s.id} className="ecm-legend-chip" style={{ fontSize: 14, gap: 8 }}>
              <i
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 999,
                  background: s.color,
                  display: 'inline-block',
                }}
              />
              {s.label} ({s.points.length})
            </span>
          ))}
        </div>

        <div className="ecm-svg-wrap">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="ecm-svg"
            role="img"
            aria-label="共电位多方法表观扩散系数对比图"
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

            {series.map((s) => {
              const pathD =
                s.points.length >= 2
                  ? s.points
                      .map(
                        (pt, i) =>
                          `${i === 0 ? 'M' : 'L'}${toX(pt.potentialV).toFixed(2)},${toY(Math.log10(pt.dCm2PerS)).toFixed(2)}`,
                      )
                      .join(' ')
                  : '';
              return (
                <g key={s.id}>
                  {pathD && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2}
                      strokeDasharray={s.method === 'PITT_long' ? '6 4' : undefined}
                    />
                  )}
                  {s.points.map((pt, idx) => (
                    <circle
                      key={`${s.id}-${idx}`}
                      cx={toX(pt.potentialV)}
                      cy={toY(Math.log10(pt.dCm2PerS))}
                      r={s.points.length === 1 ? 6 : 4.5}
                      fill={s.color}
                      stroke="var(--ecm-surface-card)"
                      strokeWidth={1.5}
                    />
                  ))}
                </g>
              );
            })}
          </svg>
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
              {series.flatMap((s) =>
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
