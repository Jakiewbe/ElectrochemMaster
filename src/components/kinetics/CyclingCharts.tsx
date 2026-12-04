import { useMemo, useRef, useState } from 'react';
import { SERIES_PALETTE, fmtSci, niceTicks } from '../eis/plotAxis';
import { formatCompactNumber } from '../formatters';
import { SlidingIndicator, useSlidingIndicator } from '../ui/motionPrimitives';
import type {
  BranchIcaDvaCurve,
  CycleSummaryRow,
  IcaPeakRow,
  RateStageSummary,
  ResolvedCeConvention,
  VoltageProfileCurve,
} from '../../science/cycling';

function finiteBounds(values: readonly number[], fallbackMin: number, fallbackMax: number): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [fallbackMin, fallbackMax];
  if (Math.abs(max - min) < 1e-9) {
    const pad = Math.max(Math.abs(min) * 0.05, 0.5);
    return [min - pad, max + pad];
  }
  return [min, max];
}

function decimateIndices(length: number, maxPoints: number): number[] {
  if (length <= maxPoints) return Array.from({ length }, (_, i) => i);
  const stride = Math.ceil(length / maxPoints);
  const out: number[] = [];
  for (let i = 0; i < length; i += stride) out.push(i);
  if (out[out.length - 1] !== length - 1) out.push(length - 1);
  return out;
}

const HOVER_OVERLAY_STYLE = {
  position: 'absolute',
  top: 20,
  right: 24,
  zIndex: 2,
  minHeight: 0,
  padding: '4px 8px',
  gap: 8,
  borderRadius: 8,
  fontSize: 14,
  fontVariantNumeric: 'tabular-nums',
  pointerEvents: 'none',
  maxWidth: 'calc(100% - 96px)',
} as const;

export interface CycleRetentionChartProps {
  cycleRows: readonly CycleSummaryRow[];
  rateStages: readonly RateStageSummary[];
  capacityUnit: 'mAh/g' | 'mAh';
  resolvedCeConvention: ResolvedCeConvention;
  selectedOverlayCycles: readonly number[];
  onToggleOverlayCycle?: (cycleNumber: number) => void;
}

export function CycleRetentionChart({
  cycleRows,
  rateStages,
  capacityUnit,
  resolvedCeConvention,
  selectedOverlayCycles,
  onToggleOverlayCycle,
}: CycleRetentionChartProps) {
  const [leftAxisMode, setLeftAxisMode] = useState<'capacity' | 'retention'>('capacity');
  const [rightAxisMode, setRightAxisMode] = useState<'ce' | 'ee'>('ce');
  const [hoverCycle, setHoverCycle] = useState<number | null>(null);

  const leftModeRef = useRef<HTMLDivElement | null>(null);
  const rightModeRef = useRef<HTMLDivElement | null>(null);
  const leftIndicator = useSlidingIndicator(leftModeRef, cycleRows.length > 0 ? leftAxisMode : null, [cycleRows.length]);
  const rightIndicator = useSlidingIndicator(rightModeRef, cycleRows.length > 0 ? rightAxisMode : null, [cycleRows.length]);

  const useSpecific = capacityUnit === 'mAh/g';
  const selectedSet = useMemo(() => new Set(selectedOverlayCycles), [selectedOverlayCycles]);

  const plotModel = useMemo(() => {
    const xs = cycleRows.map((r) => r.cycleNumber);
    const [rawX0, rawX1] = finiteBounds(xs, 1, 10);
    const padX = cycleRows.length > 1 ? Math.max(0.4, Math.max(1, rawX1 - rawX0) * 0.03) : 0.8;
    const minX = rawX0 - padX;
    const maxX = rawX1 + padX;

    const leftVals: number[] = [];
    const rightVals: number[] = [];
    for (const r of cycleRows) {
      if (leftAxisMode === 'capacity') {
        const qc = useSpecific ? r.qChargeMahPerG : r.qChargeMah;
        const qd = useSpecific ? r.qDischargeMahPerG : r.qDischargeMah;
        if (qc !== null && Number.isFinite(qc)) leftVals.push(qc);
        if (qd !== null && Number.isFinite(qd)) leftVals.push(qd);
      } else if (r.retentionPct !== null && Number.isFinite(r.retentionPct)) {
        leftVals.push(r.retentionPct);
      }
      const eff = rightAxisMode === 'ce' ? r.coulombicEfficiencyPct : r.energyEfficiencyPct;
      if (eff !== null && Number.isFinite(eff)) rightVals.push(eff);
    }

    const [l0, l1] = finiteBounds(leftVals, 0, leftAxisMode === 'retention' ? 105 : 200);
    const lPad = Math.max((l1 - l0) * 0.12, leftAxisMode === 'retention' ? 2 : l1 * 0.04 || 1);
    const minLeftY = Math.max(0, l0 - lPad);
    const maxLeftY = l1 + lPad;

    const [r0, r1] = finiteBounds(rightVals, 85, 102);
    const rPad = Math.max((r1 - r0) * 0.15, 1.5);
    const minRightY = Math.max(0, Math.min(r0 - rPad, rightAxisMode === 'ce' ? 92 : 75));
    const maxRightY = Math.max(r1 + rPad, rightAxisMode === 'ce' ? 102 : 100);

    return {
      minX,
      maxX,
      xTicks:
        cycleRows.length <= 12
          ? cycleRows.map((r) => r.cycleNumber)
          : niceTicks(rawX0, rawX1, 7).filter((t) => Number.isInteger(t) && t >= rawX0 && t <= rawX1),
      minLeftY,
      maxLeftY,
      leftTicks: niceTicks(minLeftY, maxLeftY, 5),
      minRightY,
      maxRightY,
      rightTicks: niceTicks(minRightY, maxRightY, 5),
    };
  }, [cycleRows, leftAxisMode, rightAxisMode, useSpecific]);

  if (cycleRows.length === 0) {
    return <div className="ecm-empty-inline">暂无循环汇总数据。</div>;
  }

  const W = 760;
  const H = 320;
  const pad = { l: 64, r: 60, t: 28, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const spanX = Math.max(plotModel.maxX - plotModel.minX, 1e-6);
  const spanLY = Math.max(plotModel.maxLeftY - plotModel.minLeftY, 1e-6);
  const spanRY = Math.max(plotModel.maxRightY - plotModel.minRightY, 1e-6);
  const toX = (cyc: number) => pad.l + ((cyc - plotModel.minX) / spanX) * plotW;
  const toLY = (val: number) => pad.t + plotH - ((val - plotModel.minLeftY) / spanLY) * plotH;
  const toRY = (val: number) => pad.t + plotH - ((val - plotModel.minRightY) / spanRY) * plotH;

  const inspectedRow = hoverCycle !== null ? cycleRows.find((r) => r.cycleNumber === hoverCycle) ?? null : null;
  const chgPathParts: string[] = [];
  const dchgPathParts: string[] = [];
  const retPathParts: string[] = [];
  const effPathParts: string[] = [];

  for (const r of cycleRows) {
    const x = toX(r.cycleNumber);
    if (leftAxisMode === 'capacity') {
      const qc = useSpecific ? r.qChargeMahPerG : r.qChargeMah;
      const qd = useSpecific ? r.qDischargeMahPerG : r.qDischargeMah;
      if (qc !== null && Number.isFinite(qc)) {
        chgPathParts.push(`${chgPathParts.length === 0 ? 'M' : 'L'}${x.toFixed(2)},${toLY(qc).toFixed(2)}`);
      }
      if (qd !== null && Number.isFinite(qd)) {
        dchgPathParts.push(`${dchgPathParts.length === 0 ? 'M' : 'L'}${x.toFixed(2)},${toLY(qd).toFixed(2)}`);
      }
    } else if (r.retentionPct !== null && Number.isFinite(r.retentionPct)) {
      retPathParts.push(`${retPathParts.length === 0 ? 'M' : 'L'}${x.toFixed(2)},${toLY(r.retentionPct).toFixed(2)}`);
    }
    const eff = rightAxisMode === 'ce' ? r.coulombicEfficiencyPct : r.energyEfficiencyPct;
    if (eff !== null && Number.isFinite(eff)) {
      effPathParts.push(`${effPathParts.length === 0 ? 'M' : 'L'}${x.toFixed(2)},${toRY(eff).toFixed(2)}`);
    }
  }

  return (
    <div className="ecm-chart-card" style={{ padding: 16, gap: 12 }}>
      <div className="ecm-chart-card__head" style={{ gap: 12 }}>
        <div className="ecm-row-gap" style={{ gap: 12 }}>
          <strong style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>循环保持率与效率演变</strong>
          <div className="ecm-chart-card__legend" style={{ gap: 12, fontSize: 14 }}>
            {leftAxisMode === 'capacity' ? (
              <>
                <div className="ecm-legend-dot is-cyan" style={{ fontSize: 14 }}>放电容量 ({capacityUnit})</div>
                <div className="ecm-legend-dot is-coral" style={{ fontSize: 14 }}>充电容量 ({capacityUnit})</div>
              </>
            ) : (
              <div className="ecm-legend-dot is-cyan" style={{ fontSize: 14 }}>容量保持率 (%)</div>
            )}
            <div className="ecm-legend-chip" style={{ fontSize: 14 }}>
              <i style={{ background: 'var(--ecm-ok)' }} />
              {rightAxisMode === 'ce' ? 'CE (%)' : 'EE (%)'}
            </div>
          </div>
        </div>

        <div className="ecm-row-gap" style={{ gap: 8 }}>
          <div ref={leftModeRef} className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill">
            <SlidingIndicator metrics={leftIndicator} />
            <button
              type="button"
              data-tab-key="capacity"
              style={{ fontSize: 14 }}
              className={leftAxisMode === 'capacity' ? 'is-active' : ''}
              onClick={() => setLeftAxisMode('capacity')}
            >
              容量 ({capacityUnit})
            </button>
            <button
              type="button"
              data-tab-key="retention"
              style={{ fontSize: 14 }}
              className={leftAxisMode === 'retention' ? 'is-active' : ''}
              onClick={() => setLeftAxisMode('retention')}
            >
              保持率 (%)
            </button>
          </div>

          <div ref={rightModeRef} className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill">
            <SlidingIndicator metrics={rightIndicator} />
            <button
              type="button"
              data-tab-key="ce"
              style={{ fontSize: 14 }}
              className={rightAxisMode === 'ce' ? 'is-active' : ''}
              onClick={() => setRightAxisMode('ce')}
            >
              库仑效率 CE
            </button>
            <button
              type="button"
              data-tab-key="ee"
              style={{ fontSize: 14 }}
              className={rightAxisMode === 'ee' ? 'is-active' : ''}
              onClick={() => setRightAxisMode('ee')}
            >
              能量效率 EE
            </button>
          </div>
        </div>
      </div>

      <div className="ecm-svg-wrap" style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label="Cycling capacity retention and Coulombic efficiency chart"
          onMouseLeave={() => setHoverCycle(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const sx = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * W;
            let nearest: CycleSummaryRow | null = null;
            let bestDx = Infinity;
            for (const r of cycleRows) {
              const dx = Math.abs(toX(r.cycleNumber) - sx);
              if (dx < bestDx) {
                bestDx = dx;
                nearest = r;
              }
            }
            setHoverCycle(nearest ? nearest.cycleNumber : null);
          }}
        >
          <rect x={0} y={0} width={W} height={H} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" stroke="var(--ecm-plot-axis)" strokeWidth={1} />

          {plotModel.leftTicks.map((t) => {
            const y = toLY(t);
            if (y < pad.t - 1 || y > pad.t + plotH + 1) return null;
            return (
              <g key={`ly-${t}`}>
                <line x1={pad.l} x2={pad.l + plotW} y1={y} y2={y} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
                <text x={pad.l - 8} y={y + 4} textAnchor="end" className="ecm-axis-tick">{fmtSci(t, 4)}</text>
              </g>
            );
          })}

          {plotModel.rightTicks.map((t) => {
            const y = toRY(t);
            if (y < pad.t - 1 || y > pad.t + plotH + 1) return null;
            return (
              <text key={`ry-${t}`} x={pad.l + plotW + 8} y={y + 4} textAnchor="start" className="ecm-axis-tick">
                {fmtSci(t, 4)}
              </text>
            );
          })}

          {plotModel.xTicks.map((t) => {
            const x = toX(t);
            if (x < pad.l - 1 || x > pad.l + plotW + 1) return null;
            return (
              <g key={`xt-${t}`}>
                <line x1={x} x2={x} y1={pad.t} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
                <text x={x} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">{t}</text>
              </g>
            );
          })}

          {rateStages.length > 1 &&
            rateStages.map((stage, idx) => {
              const xMid = 0.5 * (Math.max(pad.l, toX(stage.startCycle)) + Math.min(pad.l + plotW, toX(stage.endCycle)));
              return (
                <g key={`stage-${stage.stageNumber}`}>
                  {idx > 0 && (
                    <line
                      x1={toX(stage.startCycle - 0.5)}
                      x2={toX(stage.startCycle - 0.5)}
                      y1={pad.t}
                      y2={pad.t + plotH}
                      stroke="var(--ecm-plot-zero)"
                      strokeDasharray="4 3"
                      strokeWidth={1}
                    />
                  )}
                  <text
                    x={xMid}
                    y={pad.t - 8}
                    textAnchor="middle"
                    fill="var(--ecm-plot-sublabel)"
                    fontSize={10.5}
                    fontWeight={600}
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {stage.cRateLabel}
                  </text>
                </g>
              );
            })}

          {plotModel.minRightY <= 100 && plotModel.maxRightY >= 100 && (
            <line x1={pad.l} x2={pad.l + plotW} y1={toRY(100)} y2={toRY(100)} stroke="var(--ecm-plot-zero)" strokeDasharray="3 3" strokeWidth={1} />
          )}

          {leftAxisMode === 'capacity' ? (
            <>
              {chgPathParts.length > 1 && (
                <path d={chgPathParts.join(' ')} fill="none" stroke="var(--ecm-coral)" strokeWidth={1.6} opacity={0.85} />
              )}
              {dchgPathParts.length > 1 && (
                <path d={dchgPathParts.join(' ')} fill="none" stroke="var(--ecm-accent)" strokeWidth={2} />
              )}
            </>
          ) : (
            retPathParts.length > 1 && <path d={retPathParts.join(' ')} fill="none" stroke="var(--ecm-accent)" strokeWidth={2} />
          )}

          {effPathParts.length > 1 && (
            <path d={effPathParts.join(' ')} fill="none" stroke="var(--ecm-ok)" strokeWidth={1.5} strokeDasharray="4 2" />
          )}

          {(cycleRows.length > 120
            ? cycleRows.filter((r, idx) => {
                const stride = Math.ceil(cycleRows.length / 96);
                return (
                  idx === 0 ||
                  idx === cycleRows.length - 1 ||
                  idx % stride === 0 ||
                  selectedSet.has(r.cycleNumber) ||
                  hoverCycle === r.cycleNumber
                );
              })
            : cycleRows
          ).map((r) => {
            const x = toX(r.cycleNumber);
            const isSelected = selectedSet.has(r.cycleNumber);
            const isHover = hoverCycle === r.cycleNumber;
            const eff = rightAxisMode === 'ce' ? r.coulombicEfficiencyPct : r.energyEfficiencyPct;
            const qc = useSpecific ? r.qChargeMahPerG : r.qChargeMah;
            const qd = useSpecific ? r.qDischargeMahPerG : r.qDischargeMah;

            return (
              <g
                key={`pts-${r.cycleNumber}`}
                style={{ cursor: onToggleOverlayCycle ? 'pointer' : 'default' }}
                onClick={() => onToggleOverlayCycle?.(r.cycleNumber)}
              >
                {isHover && (
                  <line x1={x} x2={x} y1={pad.t} y2={pad.t + plotH} stroke="var(--ecm-plot-crosshair)" strokeDasharray="3 3" strokeWidth={1} />
                )}
                {leftAxisMode === 'capacity' ? (
                  <>
                    {qc !== null && Number.isFinite(qc) && (
                      <circle cx={x} cy={toLY(qc)} r={isHover ? 4.5 : isSelected ? 3.8 : 2.8} fill="var(--ecm-plot-marker-bg)" stroke="var(--ecm-coral)" strokeWidth={1.6} />
                    )}
                    {qd !== null && Number.isFinite(qd) && (
                      <circle cx={x} cy={toLY(qd)} r={isHover ? 4.8 : isSelected ? 4 : 3} fill="var(--ecm-accent)" stroke="var(--ecm-plot-marker-bg)" strokeWidth={isSelected ? 1.5 : 0.8} />
                    )}
                  </>
                ) : (
                  r.retentionPct !== null &&
                  Number.isFinite(r.retentionPct) && (
                    <circle cx={x} cy={toLY(r.retentionPct)} r={isHover ? 4.8 : isSelected ? 4 : 3} fill="var(--ecm-accent)" stroke="var(--ecm-plot-marker-bg)" strokeWidth={1.2} />
                  )
                )}
                {eff !== null && Number.isFinite(eff) && (
                  <rect x={x - 2.4} y={toRY(eff) - 2.4} width={4.8} height={4.8} fill="var(--ecm-ok)" rx={1} />
                )}
              </g>
            );
          })}

          <text x={pad.l + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">
            循环圈数 Cycle #
          </text>
          <text x={16} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(-90 16 ${pad.t + plotH / 2})`} className="ecm-axis-label">
            {leftAxisMode === 'capacity' ? (useSpecific ? '比容量 q / (mAh·g⁻¹)' : '容量 Q / mAh') : '容量保持率 Retention / %'}
          </text>
          <text x={W - 12} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(90 ${W - 12} ${pad.t + plotH / 2})`} className="ecm-axis-label">
            {rightAxisMode === 'ce' ? 'CE / %' : 'EE / %'}
          </text>
        </svg>

        {inspectedRow && (
          <div className="ecm-hover-readout" style={HOVER_OVERLAY_STYLE}>
            <span>Cycle #{inspectedRow.cycleNumber}</span>
            <span>Q_dchg: {formatCompactNumber(useSpecific ? inspectedRow.qDischargeMahPerG : inspectedRow.qDischargeMah, 4)} {capacityUnit}</span>
            <span>Q_chg: {formatCompactNumber(useSpecific ? inspectedRow.qChargeMahPerG : inspectedRow.qChargeMah, 4)} {capacityUnit}</span>
            <span>CE: {formatCompactNumber(inspectedRow.coulombicEfficiencyPct, 4)}%</span>
            <span>保持率: {formatCompactNumber(inspectedRow.retentionPct, 4)}%</span>
            {inspectedRow.deltaVMidV !== null && <span>ΔV_mid: {(inspectedRow.deltaVMidV * 1000).toFixed(1)} mV</span>}
          </div>
        )}
      </div>
    </div>
  );
}

export interface VoltageProfileOverlayChartProps {
  profiles: readonly VoltageProfileCurve[];
  capacityUnit: 'mAh/g' | 'mAh';
}

export function VoltageProfileOverlayChart({ profiles, capacityUnit }: VoltageProfileOverlayChartProps) {
  const [hoverInfo, setHoverInfo] = useState<{
    cycleNumber: number;
    polarity: 'charge' | 'discharge';
    q: number;
    v: number;
    svgX: number;
    svgY: number;
    color: string;
  } | null>(null);

  const useSpecific = capacityUnit === 'mAh/g';
  const cycleOrder = useMemo(() => [...new Set(profiles.map((p) => p.cycleNumber))].sort((a, b) => a - b), [profiles]);
  const colorByCycle = useMemo(() => {
    const map = new Map<number, string>();
    cycleOrder.forEach((cyc, idx) => map.set(cyc, SERIES_PALETTE[idx % SERIES_PALETTE.length]));
    return map;
  }, [cycleOrder]);

  const seriesModel = useMemo(() => {
    const allQ: number[] = [];
    const allV: number[] = [];
    const decimated = profiles.map((prof) => {
      const qArr = useSpecific && prof.specificCapacityMahPerG ? prof.specificCapacityMahPerG : prof.capacityMah;
      const keep = decimateIndices(Math.min(qArr.length, prof.voltageV.length), 450);
      const pts = keep.map((i) => {
        const q = qArr[i];
        const v = prof.voltageV[i];
        if (Number.isFinite(q)) allQ.push(q);
        if (Number.isFinite(v)) allV.push(v);
        return { q, v };
      });
      return {
        cycleNumber: prof.cycleNumber,
        polarity: prof.polarity,
        color: colorByCycle.get(prof.cycleNumber) ?? SERIES_PALETTE[0],
        pts,
      };
    });

    const [q0, q1] = finiteBounds(allQ, 0, 200);
    const [v0, v1] = finiteBounds(allV, 2.5, 4.3);
    const dq = Math.max((q1 - q0) * 0.04, 1e-3);
    const dv = Math.max((v1 - v0) * 0.06, 0.04);

    return {
      minQ: Math.max(0, q0 - dq * 0.25),
      maxQ: q1 + dq,
      minV: v0 - dv,
      maxV: v1 + dv,
      qTicks: niceTicks(Math.max(0, q0), q1 + dq, 6),
      vTicks: niceTicks(v0 - dv, v1 + dv, 5),
      decimated,
    };
  }, [profiles, useSpecific, colorByCycle]);

  if (profiles.length === 0) {
    return <div className="ecm-empty-inline">请至少勾选一圈以展示充放电电压曲线叠加。</div>;
  }

  const W = 760;
  const H = 316;
  const pad = { l: 64, r: 24, t: 20, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const spanQ = Math.max(seriesModel.maxQ - seriesModel.minQ, 1e-6);
  const spanV = Math.max(seriesModel.maxV - seriesModel.minV, 1e-6);
  const toX = (q: number) => pad.l + ((q - seriesModel.minQ) / spanQ) * plotW;
  const toY = (v: number) => pad.t + plotH - ((v - seriesModel.minV) / spanV) * plotH;

  return (
    <div className="ecm-chart-card" style={{ padding: 16, gap: 12 }}>
      <div className="ecm-chart-card__head" style={{ gap: 12 }}>
        <strong style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>多圈充放电曲线叠加 V(Q)</strong>
        <div className="ecm-chart-card__legend" style={{ gap: 8, fontSize: 14 }}>
          {cycleOrder.map((cyc) => (
            <div key={cyc} className="ecm-legend-chip" style={{ fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>
              <i style={{ background: colorByCycle.get(cyc) }} />
              C{cyc}
            </div>
          ))}
        </div>
      </div>

      <div className="ecm-svg-wrap" style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label="Multi-cycle voltage versus capacity overlay chart"
          onMouseLeave={() => setHoverInfo(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const sx = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * W;
            const sy = ((e.clientY - rect.top) / Math.max(rect.height, 1)) * H;
            let best: typeof hoverInfo = null;
            let bestDist = Infinity;
            for (const s of seriesModel.decimated) {
              for (const p of s.pts) {
                const px = toX(p.q);
                const py = toY(p.v);
                const d2 = (px - sx) * (px - sx) + (py - sy) * (py - sy);
                if (d2 < bestDist) {
                  bestDist = d2;
                  best = { cycleNumber: s.cycleNumber, polarity: s.polarity, q: p.q, v: p.v, svgX: px, svgY: py, color: s.color };
                }
              }
            }
            setHoverInfo(best);
          }}
        >
          <rect x={0} y={0} width={W} height={H} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" stroke="var(--ecm-plot-axis)" strokeWidth={1} />

          {seriesModel.vTicks.map((t) => {
            const y = toY(t);
            if (y < pad.t - 1 || y > pad.t + plotH + 1) return null;
            return (
              <g key={`vt-${t}`}>
                <line x1={pad.l} x2={pad.l + plotW} y1={y} y2={y} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
                <text x={pad.l - 8} y={y + 4} textAnchor="end" className="ecm-axis-tick">{t.toFixed(2)}</text>
              </g>
            );
          })}

          {seriesModel.qTicks.map((t) => {
            const x = toX(t);
            if (x < pad.l - 1 || x > pad.l + plotW + 1) return null;
            return (
              <g key={`qt-${t}`}>
                <line x1={x} x2={x} y1={pad.t} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
                <text x={x} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">{fmtSci(t, 4)}</text>
              </g>
            );
          })}

          {seriesModel.decimated.map((s) => {
            if (s.pts.length < 2) return null;
            const d = s.pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p.q).toFixed(2)},${toY(p.v).toFixed(2)}`).join(' ');
            return (
              <path
                key={`${s.cycleNumber}-${s.polarity}`}
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={1.8}
                strokeDasharray={s.polarity === 'discharge' ? '5 3' : undefined}
              />
            );
          })}

          {hoverInfo && (
            <circle cx={hoverInfo.svgX} cy={hoverInfo.svgY} r={4.5} fill={hoverInfo.color} stroke="var(--ecm-plot-marker-bg)" strokeWidth={1.5} />
          )}

          <text x={pad.l + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">
            {useSpecific ? '比容量 q / (mAh·g⁻¹)' : '容量 Q / mAh'}
          </text>
          <text x={16} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(-90 16 ${pad.t + plotH / 2})`} className="ecm-axis-label">
            电位 E / V
          </text>
        </svg>

        {hoverInfo && (
          <div className="ecm-hover-readout" style={HOVER_OVERLAY_STYLE}>
            <span>Cycle #{hoverInfo.cycleNumber} ({hoverInfo.polarity === 'charge' ? '充电' : '放电'})</span>
            <span>E = {hoverInfo.v.toFixed(4)} V</span>
            <span>Q = {formatCompactNumber(hoverInfo.q, 4)} {capacityUnit}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export interface IcaDvaOverlayChartProps {
  curves: readonly BranchIcaDvaCurve[];
  peaks: readonly IcaPeakRow[];
}

export function IcaDvaOverlayChart({ curves, peaks }: IcaDvaOverlayChartProps) {
  const [mode, setMode] = useState<'ica' | 'dva'>('ica');
  const [hoverPoint, setHoverPoint] = useState<{
    cycleNumber: number;
    polarity: 'charge' | 'discharge';
    x: number;
    y: number;
    svgX: number;
    svgY: number;
    color: string;
    peakShiftMv?: number | null;
  } | null>(null);

  const modeTabRef = useRef<HTMLDivElement | null>(null);
  const modeIndicator = useSlidingIndicator(modeTabRef, curves.length > 0 ? mode : null, [curves.length]);

  const cycleOrder = useMemo(() => [...new Set(curves.map((c) => c.cycleNumber))].sort((a, b) => a - b), [curves]);
  const colorByCycle = useMemo(() => {
    const map = new Map<number, string>();
    cycleOrder.forEach((cyc, idx) => map.set(cyc, SERIES_PALETTE[idx % SERIES_PALETTE.length]));
    return map;
  }, [cycleOrder]);

  const model = useMemo(() => {
    const xs: number[] = [];
    const ys: number[] = [];
    const firstValid = curves.find((c) => (mode === 'ica' ? c.voltageGridV.length > 1 : c.capacityGridQ.length > 1));

    const series = curves.map((c) => {
      const xRaw = mode === 'ica' ? c.voltageGridV : c.capacityGridQ;
      const yRaw = mode === 'ica' ? c.dQdV : c.dVdQ;
      const keep = decimateIndices(Math.min(xRaw.length, yRaw.length), 500);
      const pts = keep.map((i) => {
        const x = xRaw[i];
        const y = yRaw[i];
        if (Number.isFinite(x)) xs.push(x);
        if (Number.isFinite(y)) ys.push(y);
        return { x, y };
      });
      return {
        cycleNumber: c.cycleNumber,
        polarity: c.polarity,
        color: colorByCycle.get(c.cycleNumber) ?? SERIES_PALETTE[0],
        pts,
      };
    });

    const [x0, x1] = finiteBounds(xs, mode === 'ica' ? 3.0 : 0, mode === 'ica' ? 4.3 : 200);
    const [y0, y1] = finiteBounds(ys, -10, 10);
    const dx = Math.max((x1 - x0) * 0.04, 1e-3);
    const dy = Math.max((y1 - y0) * 0.1, 1e-3);
    const minX = x0 - dx;
    const maxX = x1 + dx;
    const minY = y0 - dy;
    const maxY = y1 + dy;

    return {
      minX,
      maxX,
      minY,
      maxY,
      xTicks: niceTicks(minX, maxX, 6),
      yTicks: niceTicks(minY, maxY, 6),
      xUnitLabel:
        mode === 'ica' ? '电位 E / V' : firstValid?.capacityUnit === 'mAh/g' ? '比容量 q / (mAh·g⁻¹)' : '容量 Q / mAh',
      yUnitLabel:
        mode === 'ica'
          ? `dQ/dV / (${firstValid?.icaUnit ?? 'mAh/V'})`
          : `dV/dQ / (${firstValid?.dvaUnit ?? 'V/mAh'})`,
      series,
    };
  }, [curves, mode, colorByCycle]);

  if (curves.length === 0) {
    return <div className="ecm-empty-inline">暂无可微分的恒流分支曲线。</div>;
  }

  const W = 760;
  const H = 332;
  const pad = { l: 68, r: 24, t: 20, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const spanX = Math.max(model.maxX - model.minX, 1e-6);
  const spanY = Math.max(model.maxY - model.minY, 1e-6);
  const toX = (x: number) => pad.l + ((x - model.minX) / spanX) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - model.minY) / spanY) * plotH;

  return (
    <div className="ecm-chart-card" style={{ padding: 16, gap: 12 }}>
      <div className="ecm-chart-card__head" style={{ gap: 12 }}>
        <strong style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
          {mode === 'ica' ? '多圈微分容量分析 ICA (dQ/dV)' : '多圈微分电压分析 DVA (dV/dQ)'}
        </strong>

        <div ref={modeTabRef} className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill">
          <SlidingIndicator metrics={modeIndicator} />
          <button type="button" data-tab-key="ica" style={{ fontSize: 14 }} className={mode === 'ica' ? 'is-active' : ''} onClick={() => setMode('ica')}>
            ICA (dQ/dV–V)
          </button>
          <button type="button" data-tab-key="dva" style={{ fontSize: 14 }} className={mode === 'dva' ? 'is-active' : ''} onClick={() => setMode('dva')}>
            DVA (dV/dQ–Q)
          </button>
        </div>
      </div>

      <div className="ecm-svg-wrap" style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label={mode === 'ica' ? 'Multi-cycle dQ/dV butterfly chart' : 'Multi-cycle dV/dQ chart'}
          onMouseLeave={() => setHoverPoint(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const sx = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * W;
            const sy = ((e.clientY - rect.top) / Math.max(rect.height, 1)) * H;
            let best: typeof hoverPoint = null;
            let bestDist = Infinity;

            if (mode === 'ica') {
              for (const pk of peaks) {
                const px = toX(pk.peakVoltageV);
                const py = toY(pk.peakHeight);
                const d2 = (px - sx) * (px - sx) + (py - sy) * (py - sy);
                if (d2 < 144 && d2 < bestDist) {
                  bestDist = d2;
                  best = {
                    cycleNumber: pk.cycleNumber,
                    polarity: pk.polarity,
                    x: pk.peakVoltageV,
                    y: pk.peakHeight,
                    svgX: px,
                    svgY: py,
                    color: colorByCycle.get(pk.cycleNumber) ?? SERIES_PALETTE[0],
                    peakShiftMv: pk.shiftMvVsRefCycle,
                  };
                }
              }
            }

            if (!best) {
              for (const s of model.series) {
                for (const p of s.pts) {
                  const px = toX(p.x);
                  const py = toY(p.y);
                  const d2 = (px - sx) * (px - sx) + (py - sy) * (py - sy);
                  if (d2 < bestDist) {
                    bestDist = d2;
                    best = { cycleNumber: s.cycleNumber, polarity: s.polarity, x: p.x, y: p.y, svgX: px, svgY: py, color: s.color };
                  }
                }
              }
            }
            setHoverPoint(best);
          }}
        >
          <rect x={0} y={0} width={W} height={H} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" stroke="var(--ecm-plot-axis)" strokeWidth={1} />

          {model.yTicks.map((t) => {
            const y = toY(t);
            if (y < pad.t - 1 || y > pad.t + plotH + 1) return null;
            return (
              <g key={`yt-${t}`}>
                <line x1={pad.l} x2={pad.l + plotW} y1={y} y2={y} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
                <text x={pad.l - 8} y={y + 4} textAnchor="end" className="ecm-axis-tick">{fmtSci(t, 4)}</text>
              </g>
            );
          })}

          {model.xTicks.map((t) => {
            const x = toX(t);
            if (x < pad.l - 1 || x > pad.l + plotW + 1) return null;
            return (
              <g key={`xt-${t}`}>
                <line x1={x} x2={x} y1={pad.t} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
                <text x={x} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">
                  {mode === 'ica' ? t.toFixed(2) : fmtSci(t, 4)}
                </text>
              </g>
            );
          })}

          {model.minY <= 0 && model.maxY >= 0 && (
            <line x1={pad.l} x2={pad.l + plotW} y1={toY(0)} y2={toY(0)} stroke="var(--ecm-plot-zero)" strokeWidth={1.2} />
          )}

          {model.series.map((s) => {
            if (s.pts.length < 2) return null;
            const d = s.pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p.x).toFixed(2)},${toY(p.y).toFixed(2)}`).join(' ');
            return (
              <path
                key={`${mode}-${s.cycleNumber}-${s.polarity}`}
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={1.75}
                strokeDasharray={mode === 'dva' && s.polarity === 'discharge' ? '5 3' : undefined}
              />
            );
          })}

          {mode === 'ica' &&
            peaks.map((pk) => {
              const px = toX(pk.peakVoltageV);
              const py = toY(pk.peakHeight);
              if (px < pad.l || px > pad.l + plotW || py < pad.t || py > pad.t + plotH) return null;
              return (
                <circle
                  key={`pk-${pk.cycleNumber}-${pk.polarity}-${pk.peakOrder}`}
                  cx={px}
                  cy={py}
                  r={3.4}
                  fill="var(--ecm-plot-marker-bg)"
                  stroke={colorByCycle.get(pk.cycleNumber) ?? SERIES_PALETTE[0]}
                  strokeWidth={1.8}
                />
              );
            })}

          {hoverPoint && (
            <circle cx={hoverPoint.svgX} cy={hoverPoint.svgY} r={4.8} fill={hoverPoint.color} stroke="var(--ecm-plot-marker-bg)" strokeWidth={1.6} />
          )}

          <text x={pad.l + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">{model.xUnitLabel}</text>
          <text x={16} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(-90 16 ${pad.t + plotH / 2})`} className="ecm-axis-label">
            {model.yUnitLabel}
          </text>
        </svg>

        {hoverPoint && (
          <div className="ecm-hover-readout" style={HOVER_OVERLAY_STYLE}>
            <span>Cycle #{hoverPoint.cycleNumber} ({hoverPoint.polarity === 'charge' ? '充电支路' : '放电支路'})</span>
            <span>{mode === 'ica' ? `E = ${hoverPoint.x.toFixed(4)} V` : `Q = ${formatCompactNumber(hoverPoint.x, 4)}`}</span>
            <span>{mode === 'ica' ? 'dQ/dV' : 'dV/dQ'} = {formatCompactNumber(hoverPoint.y, 4)}</span>
            {hoverPoint.peakShiftMv !== undefined && hoverPoint.peakShiftMv !== null && (
              <span>ΔE = {hoverPoint.peakShiftMv >= 0 ? '+' : ''}{hoverPoint.peakShiftMv.toFixed(1)} mV</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
