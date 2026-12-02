import { useState } from 'react';
import { SERIES_PALETTE } from '../../components/eis/plotAxis';
import { arrayMinMax, decimateTimeVoltagePath } from '../../eis/arrayBounds';
import type { CCCurve } from '../../eis/types';
import {
  fmtCrossVal,
  type CrossModalEisMetric,
  type CrossModalEisPoint,
  type CrossModalGittSeries,
} from './crossModalExport';

const EIS_GROUP_COLORS = ['#DC2626', '#7C3AED', '#EA580C', '#0D9488'];

function extractSampleToken(text: string): string | null {
  const m = /(?:^|[_\-\s])(S\d+|Cell\d+|C\d+)(?:$|[_\-\s.])/i.exec(text);
  return m ? m[1].toUpperCase() : null;
}

export interface SynchronizedKineticsCanvasProps {
  eisSpectraCount: number;
  validEisVoltagePts: readonly CrossModalEisPoint[];
  eisMetric: CrossModalEisMetric;
  sharedVoltageBounds: { minV: number; maxV: number };
  effectiveBottomMode: 'gitt' | 'cc';
  ccCurves: readonly CCCurve[];
  allGittSeries: readonly CrossModalGittSeries[];
  syncedGittSeries: readonly CrossModalGittSeries[];
  candidateGittSeries: readonly CrossModalGittSeries[];
  visibleGittSeries: readonly CrossModalGittSeries[];
  visibleGittPts: ReadonlyArray<CrossModalGittSeries['points'][number]>;
  effectiveGittScope: string;
  hiddenCrossGittIds: ReadonlySet<string>;
  previewSingleModal: boolean;
  onExitPreviewSingleModal: () => void;
  onChangeBottomPanelMode: (mode: 'gitt' | 'cc') => void;
  onChangeGittScope: (scope: string) => void;
  onToggleLegendSeries: (seriesId: string) => void;
  onChangeEisMetric: (metric: CrossModalEisMetric) => void;
}

export function SynchronizedKineticsCanvas({
  eisSpectraCount,
  validEisVoltagePts,
  eisMetric,
  sharedVoltageBounds,
  effectiveBottomMode,
  ccCurves,
  allGittSeries,
  syncedGittSeries,
  candidateGittSeries,
  visibleGittSeries,
  visibleGittPts,
  effectiveGittScope,
  hiddenCrossGittIds,
  previewSingleModal,
  onExitPreviewSingleModal,
  onChangeBottomPanelMode,
  onChangeGittScope,
  onToggleLegendSeries,
  onChangeEisMetric,
}: SynchronizedKineticsCanvasProps) {
  const [hoveredSyncPt, setHoveredSyncPt] = useState<{
    key: string;
    source: string;
    label: string;
    voltageV: number;
    metricText: string;
    dirty?: boolean;
  } | null>(null);

  const W = 780;
  const H = 440;
  const padL = 82;
  const padR = 26;
  const plotW = W - padL - padR;

  const topY0 = 26;
  const topH = 156;
  const botY0 = 236;
  const botH = 158;

  const { minV, maxV } = sharedVoltageBounds;
  const showCcInBottom = effectiveBottomMode === 'cc' && ccCurves.length > 0;
  const activeGittSeries = showCcInBottom ? [] : visibleGittSeries;
  const activeGittPts = showCcInBottom ? [] : visibleGittPts;

  const isAnodeOnly =
    activeGittSeries.length > 0 &&
    activeGittSeries.some((s) => s.electrodeRole === 'anode') &&
    !activeGittSeries.some((s) => s.electrodeRole === 'cathode');
  const uniqueDiffLabels = new Set(
    activeGittSeries.map((s) => s.diffusivityLabel).filter((v): v is string => Boolean(v)),
  );
  const hasMixedMetricKinds =
    new Set(activeGittSeries.map((s) => s.metricKind).filter(Boolean)).size > 1 ||
    activeGittSeries.some((s) => s.interpretationScope === 'comparative_index_only');
  const activeDiffLabel =
    !hasMixedMetricKinds && uniqueDiffLabels.size === 1 ? [...uniqueDiffLabels][0] : 'D_app';
  const hasBidirectionalGitt =
    activeGittSeries.some((s) => s.polarity === 'charge') &&
    activeGittSeries.some((s) => s.polarity === 'discharge');

  const toVX = (v: number) =>
    isAnodeOnly
      ? padL + ((v - minV) / (maxV - minV || 1)) * plotW
      : padL + ((maxV - v) / (maxV - minV || 1)) * plotW;

  const eisVals = validEisVoltagePts.map((p) => p.metricVal as number);
  const [rawMinEis, rawMaxEis] = arrayMinMax(eisVals, 0, 100);
  const minEis = eisVals.length ? Math.max(0, rawMinEis * 0.85) : 0;
  const maxEis = eisVals.length ? rawMaxEis * 1.15 : 100;
  const toTopY = (y: number) => topY0 + topH - ((y - minEis) / (maxEis - minEis || 1)) * topH;

  const logDs = activeGittPts
    .filter((p) => p.dAppCm2PerS > 0)
    .map((p) => Math.log10(p.dAppCm2PerS));
  const [rawMinLogD, rawMaxLogD] = arrayMinMax(logDs, -14, -9);
  const minLogD = logDs.length ? Math.floor(rawMinLogD) - 0.3 : -14;
  const maxLogD = logDs.length ? Math.ceil(rawMaxLogD) + 0.3 : -9;
  const toBotLogY = (ld: number) =>
    botY0 + botH - ((ld - minLogD) / (maxLogD - minLogD || 1)) * botH;

  const vTicks = [0, 0.25, 0.5, 0.75, 1].map((f) =>
    isAnodeOnly ? minV + (maxV - minV) * f : maxV - (maxV - minV) * f,
  );

  const eisSortedByX = [...validEisVoltagePts].sort((a, b) =>
    isAnodeOnly ? (a.voltageV ?? 0) - (b.voltageV ?? 0) : (b.voltageV ?? 0) - (a.voltageV ?? 0),
  );
  const singleSelectedGitt =
    effectiveGittScope !== 'synced' && effectiveGittScope !== 'all'
      ? visibleGittSeries[0] ?? null
      : null;
  const singleGittSampleToken = singleSelectedGitt
    ? extractSampleToken(singleSelectedGitt.seriesLabel)
    : null;

  const eisGroupMap = new Map<string, { explicit: boolean; pts: CrossModalEisPoint[] }>();
  for (const p of eisSortedByX) {
    const gKey = p.hasExplicitSampleId ? p.sampleId : '__unpaired__';
    const existing = eisGroupMap.get(gKey);
    if (existing) existing.pts.push(p);
    else eisGroupMap.set(gKey, { explicit: p.hasExplicitSampleId, pts: [p] });
  }
  const eisGroups = [...eisGroupMap.entries()];
  const hasMatchedGittSample =
    singleGittSampleToken !== null && eisGroupMap.has(singleGittSampleToken);
  const hasUnpairedOrMultiSampleEis =
    eisGroups.some(
      ([k, g]) => !g.explicit || (singleGittSampleToken !== null && k !== singleGittSampleToken),
    ) || eisGroups.filter(([, g]) => g.explicit).length > 1;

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
          <span>
            {isAnodeOnly ? '负极电位方向：低电位 → 高电位对齐' : '正极放电方向：高电位 → 低电位对齐'}
            {hasBidirectionalGitt ? ' · 虚线为充电分支' : ''}
            {hasUnpairedOrMultiSampleEis ? ' · EIS 按样品分别连线（未配对谱仅作散点）' : ''}
          </span>
        </div>
        <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
          {eisSpectraCount === 0 && previewSingleModal && (
            <button type="button" className="ecm-btn" onClick={onExitPreviewSingleModal}>
              返回引导
            </button>
          )}
          {allGittSeries.length > 0 && ccCurves.length > 0 && (
            <div className="ecm-cross-panel-switch" role="group" aria-label="切换下方联合模态">
              <button
                type="button"
                className={!showCcInBottom ? 'is-active' : ''}
                aria-pressed={!showCcInBottom}
                onClick={() => onChangeBottomPanelMode('gitt')}
              >
                GITT 扩散
              </button>
              <button
                type="button"
                className={showCcInBottom ? 'is-active' : ''}
                aria-pressed={showCcInBottom}
                onClick={() => onChangeBottomPanelMode('cc')}
              >
                CC 曲线
              </button>
            </div>
          )}
          {!showCcInBottom && allGittSeries.length > 0 && (
            <select
              className="ecm-select ecm-select--compact"
              aria-label="选择参与联合的 GITT 曲线"
              value={effectiveGittScope}
              onChange={(e) => onChangeGittScope(e.target.value)}
            >
              <option value="synced">
                同步 GITT 页勾选 ({syncedGittSeries.length}/{allGittSeries.length})
              </option>
              <option value="all">全部 GITT 曲线 ({allGittSeries.length})</option>
              {allGittSeries.map((s) => (
                <option key={s.seriesId} value={s.seriesId}>
                  单曲线: {s.seriesLabel.replace(/\.(ndax|cex|mpt|csv|txt|tsv|xlsx)$/i, '')}
                </option>
              ))}
            </select>
          )}
          <select
            className="ecm-select ecm-select--compact"
            aria-label="选择 EIS 演化指标"
            value={eisMetric}
            onChange={(e) => onChangeEisMetric(e.target.value as CrossModalEisMetric)}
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
                  {fmtCrossVal(val, 3)}
                </text>
              </g>
            );
          })}
          <rect x={padL} y={topY0} width={plotW} height={topH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text
            x={18}
            y={topY0 + topH / 2}
            textAnchor="middle"
            transform={`rotate(-90 18 ${topY0 + topH / 2})`}
            className="ecm-axis-label"
          >
            {eisMetric} / Ω
          </text>
          <text x={padL + 10} y={topY0 + 16} fill="var(--ecm-plot-label)" fontFamily="var(--ecm-font-plot)" fontSize="11" fontWeight="700">
            (a) 交流阻抗提取参数 {eisMetric}(E)
          </text>

          {eisSortedByX.length > 0 ? (
            <>
              {eisGroups.map(([groupKey, group], gIdx) => {
                const isConnected =
                  group.explicit &&
                  group.pts.length >= 2 &&
                  (!hasMatchedGittSample || groupKey === singleGittSampleToken);
                const dimmed = hasMatchedGittSample && groupKey !== singleGittSampleToken;
                const strokeColor =
                  !group.explicit || dimmed
                    ? '#94A3B8'
                    : EIS_GROUP_COLORS[gIdx % EIS_GROUP_COLORS.length];
                const pathD = isConnected
                  ? group.pts
                      .map(
                        (p, idx) =>
                          `${idx === 0 ? 'M' : 'L'}${toVX(p.voltageV as number).toFixed(2)},${toTopY(
                            p.metricVal as number,
                          ).toFixed(2)}`,
                      )
                      .join(' ')
                  : '';
                return (
                  <g key={groupKey} opacity={dimmed ? 0.42 : 1}>
                    {pathD && <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="2.2" />}
                    {group.pts.map((p) => {
                      const ptKey = `eis:${p.key}`;
                      const hovered = hoveredSyncPt?.key === ptKey;
                      const fillColor = p.isDirty ? '#D97706' : strokeColor;
                      return (
                        <circle
                          key={p.key}
                          cx={toVX(p.voltageV as number)}
                          cy={toTopY(p.metricVal as number)}
                          r={hovered ? 6.2 : 4.5}
                          fill={fillColor}
                          stroke="var(--ecm-plot-marker-bg)"
                          strokeWidth="1.4"
                          style={{ cursor: 'pointer' }}
                          onMouseEnter={() =>
                            setHoveredSyncPt({
                              key: ptKey,
                              source: 'EIS',
                              label: p.shortLabel,
                              voltageV: p.voltageV as number,
                              metricText: `${eisMetric} = ${fmtCrossVal(p.metricVal, 4)} Ω`,
                              dirty: p.isDirty,
                            })
                          }
                          onMouseLeave={() => setHoveredSyncPt(null)}
                        >
                          <title>{`${p.fileName} (${p.hasExplicitSampleId ? p.sampleId : '未标注样品'}): E=${p.voltageV}V, ${eisMetric}=${fmtCrossVal(p.metricVal, 4)} Ω${p.isDirty ? '（参数待重算）' : ''}`}</title>
                        </circle>
                      );
                    })}
                  </g>
                );
              })}
            </>
          ) : (
            <text
              x={padL + plotW / 2}
              y={topY0 + topH / 2}
              textAnchor="middle"
              fill="var(--ecm-plot-sublabel)"
              fontFamily="var(--ecm-font-plot)"
              fontSize="12"
            >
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
                x={18}
                y={botY0 + botH / 2}
                textAnchor="middle"
                transform={`rotate(-90 18 ${botY0 + botH / 2})`}
                className="ecm-axis-label"
              >
                {activeDiffLabel} / cm²·s⁻¹
              </text>
              <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" className="ecm-axis-label">
                电极电位 / 脉冲中值电压 E / V
              </text>
              <text x={padL + 10} y={botY0 + 16} fill="var(--ecm-plot-label)" fontFamily="var(--ecm-font-plot)" fontSize="11" fontWeight="700">
                (b) GITT WH 端点法表观扩散系数 {activeDiffLabel}(E)
              </text>

              {activeGittSeries.length > 0 ? (
                activeGittSeries.map((s, sIdx) => {
                  const color = s.color || SERIES_PALETTE[sIdx % SERIES_PALETTE.length];
                  const seriesDiffLabel = s.diffusivityLabel ?? activeDiffLabel;
                  const isChargeBranch = hasBidirectionalGitt && s.polarity === 'charge';
                  const valid = s.points
                    .filter((pt) => pt.dAppCm2PerS > 0)
                    .sort((a, b) => a.pulseOrder - b.pulseOrder);
                  const d = valid
                    .map(
                      (pt, i) =>
                        `${i === 0 ? 'M' : 'L'}${toVX(pt.xValue ?? pt.medianVoltageV).toFixed(2)},${toBotLogY(
                          Math.log10(pt.dAppCm2PerS),
                        ).toFixed(2)}`,
                    )
                    .join(' ');
                  return (
                    <g key={s.seriesId}>
                      {d && (
                        <path
                          d={d}
                          fill="none"
                          stroke={color}
                          strokeWidth="2.1"
                          strokeDasharray={isChargeBranch ? '4 3' : undefined}
                        />
                      )}
                      {valid.map((pt) => {
                        const xVal = pt.xValue ?? pt.medianVoltageV;
                        const ptKey = `gitt:${s.seriesId}:${pt.pulseOrder}`;
                        const hovered = hoveredSyncPt?.key === ptKey;
                        return (
                          <circle
                            key={`${s.seriesId}-${pt.pulseOrder}`}
                            cx={toVX(xVal)}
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
                                metricText: `${seriesDiffLabel} = ${pt.dAppCm2PerS.toExponential(3)} cm²·s⁻¹`,
                              })
                            }
                            onMouseLeave={() => setHoveredSyncPt(null)}
                          >
                            <title>{`${s.seriesLabel} #${pt.pulseOrder}: E=${pt.medianVoltageV.toFixed(3)}V, ${seriesDiffLabel}=${pt.dAppCm2PerS.toExponential(3)}`}</title>
                          </circle>
                        );
                      })}
                    </g>
                  );
                })
              ) : (
                <text
                  x={padL + plotW / 2}
                  y={botY0 + botH / 2}
                  textAnchor="middle"
                  fill="var(--ecm-plot-sublabel)"
                  fontFamily="var(--ecm-font-plot)"
                  fontSize="12"
                >
                  {allGittSeries.length === 0
                    ? `在「脉冲动力学 GITT / DCR」模块导入脉冲数据并确认计算后，将自动同步绘制 ${activeDiffLabel}(E)`
                    : '当前筛选下无可见 GITT 曲线；请点击下方图例或切换筛选范围恢复显示'}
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
                x={18}
                y={botY0 + botH / 2}
                textAnchor="middle"
                transform={`rotate(-90 18 ${botY0 + botH / 2})`}
                className="ecm-axis-label"
              >
                CC 电压 / V
              </text>
              <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" className="ecm-axis-label">
                恒流充放电时间 / min（红色虚线对应上方原位 EIS 采样电位）
              </text>
              <text x={padL + plotW - 10} y={botY0 + 16} textAnchor="end" fill="var(--ecm-plot-label)" fontFamily="var(--ecm-font-plot)" fontSize="11" fontWeight="700">
                (b) 同步恒流充放电曲线 E(t) ({ccFirst.sample_id})
              </text>
            </>
          )}
        </svg>
        {!showCcInBottom && candidateGittSeries.length > 0 && (
          <div className="ecm-cross-gitt-legend" role="group" aria-label="GITT 联合图例显隐控制">
            {candidateGittSeries.map((s, idx) => {
              const color = s.color || SERIES_PALETTE[idx % SERIES_PALETTE.length];
              const hidden = hiddenCrossGittIds.has(s.seriesId);
              const isCharge = s.polarity === 'charge';
              const shortTitle = s.seriesLabel.replace(/\.(ndax|cex|mpt|csv|txt|tsv|xlsx)$/i, '');
              return (
                <button
                  key={s.seriesId}
                  type="button"
                  className={`ecm-cross-gitt-legend__item ${hidden ? 'is-hidden' : ''}`}
                  aria-pressed={!hidden}
                  onClick={() => onToggleLegendSeries(s.seriesId)}
                  title={hidden ? `显示 ${s.seriesLabel}` : `隐藏 ${s.seriesLabel}`}
                >
                  <span
                    className={`ecm-cross-gitt-legend__swatch ${isCharge ? 'is-dashed' : ''}`}
                    style={{
                      borderColor: color,
                      backgroundColor: isCharge ? 'transparent' : color,
                    }}
                    aria-hidden="true"
                  />
                  <span>{shortTitle}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className={`ecm-hover-readout ${hoveredSyncPt ? '' : 'is-idle'}`}>
          {hoveredSyncPt ? (
            <>
              <span>
                [{hoveredSyncPt.source}] {hoveredSyncPt.label}
              </span>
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
}
