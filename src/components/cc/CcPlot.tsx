import { useMemo, useState } from 'react';
import { arrayMinMax } from '../../eis/arrayBounds';
import {
  ccXAxisLabel,
  computeDifferentialCapacityCurve,
  convertTimeSecondsToCcAxis,
  type CcXAxisUnit,
} from '../../eis/ccCapacity';
import type { CCCurve } from '../../eis/types';

const CC_COLORS = ['#0284C7', '#DC2626', '#059669', '#D97706', '#7C3AED', '#0D9488'];

export type TimeUnit = CcXAxisUnit;

interface CcHoverPoint {
  curveKey: string;
  svgX: number;
  svgY: number;
  x: number;
  y: number;
  label: string;
  color: string;
  seg?: number;
  file?: string;
}

function formatCurveXReadout(x: number, unit: TimeUnit): string {
  switch (unit) {
    case 's':
      return `t = ${x.toFixed(1)} s`;
    case 'min':
      return `t = ${x.toFixed(2)} min`;
    case 'h':
      return `t = ${x.toFixed(3)} h`;
    case 'mAh':
      return `Q = ${x.toFixed(4)} mAh`;
    case 'mAh_g':
      return `q = ${x.toFixed(2)} mAh·g⁻¹`;
  }
}

export function CcCurveChart({
  curves,
  visibleKeys,
  timeUnit,
  currentMa = 1.0,
  activeMassMg = null,
  plotMode = 'curve',
}: {
  curves: CCCurve[];
  visibleKeys: Set<string>;
  timeUnit: TimeUnit;
  currentMa?: number;
  activeMassMg?: number | null;
  plotMode?: 'curve' | 'dqdv';
}) {
  const [hoverSvgPos, setHoverSvgPos] = useState<{ sx: number; sy: number } | null>(null);
  const activeCurves = useMemo(
    () => curves.filter((c) => visibleKeys.has(`${c.sample_id}__${c.mode}`)),
    [curves, visibleKeys],
  );

  const W = 740;
  const H = 350;
  const pad = { l: 64, r: 22, t: 22, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const curveModel = useMemo(() => {
    if (plotMode !== 'curve') {
      return { minX: 0, maxX: 10, minY: 2, maxY: 4.5, decimated: [] };
    }
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;

    const series = activeCurves.map((c, idx) => {
      const n = c.voltage_v.length;
      const stride = Math.max(1, Math.ceil(n / 1800));
      const pts: Array<{ x: number; v: number; seg: number; file: string }> = [];
      for (let i = 0; i < n; i += stride) {
        const x = convertTimeSecondsToCcAxis(c.total_time_s[i], timeUnit, currentMa, activeMassMg);
        const v = c.voltage_v[i];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (v < y0) y0 = v;
        if (v > y1) y1 = v;
        pts.push({ x, v, seg: c.segment_index[i], file: c.source_file[i] });
      }
      if (n > 1 && (n - 1) % stride !== 0) {
        const x = convertTimeSecondsToCcAxis(
          c.total_time_s[n - 1],
          timeUnit,
          currentMa,
          activeMassMg,
        );
        const v = c.voltage_v[n - 1];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (v < y0) y0 = v;
        if (v > y1) y1 = v;
        pts.push({ x, v, seg: c.segment_index[n - 1], file: c.source_file[n - 1] });
      }
      // Compute segment boundary X coordinates
      const boundaries: number[] = [];
      let accSec = 0;
      for (let s = 0; s < c.segments.length - 1; s++) {
        accSec += c.segments[s].voltage_v.length * c.segments[s].sample_interval_s;
        boundaries.push(convertTimeSecondsToCcAxis(accSec, timeUnit, currentMa, activeMassMg));
      }
      return {
        key: `${c.sample_id}__${c.mode}`,
        label: `${c.sample_id} (${c.mode === 'charge' ? '充电' : '放电'})`,
        color: CC_COLORS[idx % CC_COLORS.length],
        pts,
        boundaries,
      };
    });

    if (!Number.isFinite(x0)) {
      return { minX: 0, maxX: 10, minY: 2, maxY: 4.5, decimated: [] };
    }
    const dy = Math.max((y1 - y0) * 0.08, 0.05);
    return {
      minX: 0,
      maxX: Math.max(x1 * 1.03, 1e-4),
      minY: y0 - dy,
      maxY: y1 + dy,
      decimated: series,
    };
  }, [activeCurves, plotMode, timeUnit, currentMa, activeMassMg]);

  const dqdvModel = useMemo(() => {
    if (plotMode !== 'dqdv') {
      return { minX: 2.0, maxX: 4.2, minY: -10, maxY: 10, unitLabel: 'dQ/dV / mAh·V⁻¹', series: [] };
    }
    const computed = activeCurves
      .map((c, idx) => {
        const res = computeDifferentialCapacityCurve(c, currentMa, activeMassMg);
        if (!res) return null;
        return {
          ...res,
          color: CC_COLORS[idx % CC_COLORS.length],
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    if (computed.length === 0) {
      return { minX: 2.0, maxX: 4.2, minY: -10, maxY: 10, unitLabel: 'dQ/dV / mAh·V⁻¹', series: [] };
    }
    const allV = computed.flatMap((s) => s.voltageV);
    const allY = computed.flatMap((s) => s.dQdV);
    const [vx0, vx1] = arrayMinMax(allV, 2.0, 4.2);
    const [vy0, vy1] = arrayMinMax(allY, -1, 1);
    const dx = Math.max((vx1 - vx0) * 0.06, 0.04);
    const dy = Math.max((vy1 - vy0) * 0.1, 0.05);
    return {
      minX: vx0 - dx,
      maxX: vx1 + dx,
      minY: vy0 - dy,
      maxY: vy1 + dy,
      unitLabel: computed[0].unitLabel,
      series: computed,
    };
  }, [activeCurves, plotMode, currentMa, activeMassMg]);

  const minX = plotMode === 'dqdv' ? dqdvModel.minX : curveModel.minX;
  const maxX = plotMode === 'dqdv' ? dqdvModel.maxX : curveModel.maxX;
  const minY = plotMode === 'dqdv' ? dqdvModel.minY : curveModel.minY;
  const maxY = plotMode === 'dqdv' ? dqdvModel.maxY : curveModel.maxY;

  const hoverPoint = useMemo<CcHoverPoint | null>(() => {
    if (!hoverSvgPos || activeCurves.length === 0) return null;
    const { sx, sy } = hoverSvgPos;
    let best: CcHoverPoint | null = null;
    let bestDistSq = Infinity;
    const spanX = maxX - minX || 1;
    const spanY = maxY - minY || 1;

    if (plotMode === 'curve') {
      for (const s of curveModel.decimated) {
        for (const p of s.pts) {
          const px = pad.l + ((p.x - minX) / spanX) * plotW;
          const py = pad.t + plotH - ((p.v - minY) / spanY) * plotH;
          const dx = px - sx;
          const dy = py - sy;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            best = {
              curveKey: s.key,
              svgX: px,
              svgY: py,
              x: p.x,
              y: p.v,
              label: s.label,
              color: s.color,
              seg: p.seg,
              file: p.file,
            };
          }
        }
      }
    } else {
      for (const s of dqdvModel.series) {
        for (let i = 0; i < s.voltageV.length; i += 1) {
          const vx = s.voltageV[i];
          const qy = s.dQdV[i];
          if (!Number.isFinite(vx) || !Number.isFinite(qy)) continue;
          const px = pad.l + ((vx - minX) / spanX) * plotW;
          const py = pad.t + plotH - ((qy - minY) / spanY) * plotH;
          const dx = px - sx;
          const dy = py - sy;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            best = {
              curveKey: s.key,
              svgX: px,
              svgY: py,
              x: vx,
              y: qy,
              label: s.label,
              color: s.color,
            };
          }
        }
      }
    }
    return best;
  }, [
    hoverSvgPos,
    activeCurves.length,
    plotMode,
    curveModel.decimated,
    dqdvModel.series,
    minX,
    maxX,
    minY,
    maxY,
    pad.l,
    pad.t,
    plotW,
    plotH,
  ]);

  if (activeCurves.length === 0) {
    return <div className="ecm-empty-inline">请在左侧勾选至少一条样品充放电曲线。</div>;
  }

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const sx = ((e.clientX - rect.left) / rect.width) * W;
    const sy = ((e.clientY - rect.top) / rect.height) * H;
    if (sx < pad.l || sx > pad.l + plotW || sy < pad.t || sy > pad.t + plotH) {
      setHoverSvgPos(null);
      return;
    }
    setHoverSvgPos({ sx, sy });
  };

  const legendItems =
    plotMode === 'dqdv'
      ? dqdvModel.series.map((s) => ({ key: s.key, label: s.label, color: s.color }))
      : curveModel.decimated.map((s) => ({ key: s.key, label: s.label, color: s.color }));

  return (
    <div className="ecm-chart-card">
      <div className="ecm-chart-card__head">
        <div>
          <strong>
            {plotMode === 'dqdv'
              ? '微分容量曲线 (dQ/dV vs E) 相变峰识别'
              : '连续拼接恒流充放电曲线'}
          </strong>
          <span>
            {plotMode === 'dqdv'
              ? '抗量化噪声 5 mV 电位步长门限 + 3 点平滑 · 悬停查看坐标'
              : '虚线标记原始分段文件衔接位置 · 悬停查看坐标'}
          </span>
        </div>
        <div className="ecm-row-gap">
          <div className="ecm-chart-card__legend">
            {legendItems.map((s) => (
              <span key={s.key} className="ecm-legend-chip">
                <i style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="ecm-svg-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label="CC electrochemical curve plot"
          onMouseMove={handleSvgMouseMove}
          onMouseLeave={() => setHoverSvgPos(null)}
        >
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const xv = minX + (maxX - minX) * f;
            const yv = minY + (maxY - minY) * f;
            return (
              <g key={f}>
                <line x1={toX(xv)} y1={pad.t} x2={toX(xv)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
                <line x1={toX(xv)} y1={pad.t + plotH} x2={toX(xv)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={toX(xv)} y={pad.t + plotH + 18} textAnchor="middle" className="ecm-axis-tick">
                  {plotMode === 'dqdv' ? xv.toFixed(2) : xv.toFixed(xv >= 100 ? 0 : xv >= 10 ? 1 : 3)}
                </text>
                <line x1={pad.l} y1={toY(yv)} x2={pad.l + plotW} y2={toY(yv)} stroke="var(--ecm-plot-grid)" />
                <line x1={pad.l - 4} y1={toY(yv)} x2={pad.l} y2={toY(yv)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={pad.l - 8} y={toY(yv) + 4} textAnchor="end" className="ecm-axis-tick">
                  {plotMode === 'dqdv' ? yv.toFixed(Math.abs(yv) >= 100 ? 0 : 2) : yv.toFixed(3)}
                </text>
              </g>
            );
          })}
          {plotMode === 'dqdv' && minY < 0 && maxY > 0 && (
            <line
              x1={pad.l}
              y1={toY(0)}
              x2={pad.l + plotW}
              y2={toY(0)}
              stroke="var(--ecm-plot-zero)"
              strokeDasharray="4 4"
            />
          )}
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={pad.l + plotW / 2} y={H - 5} textAnchor="middle" className="ecm-axis-label">
            {plotMode === 'dqdv' ? '电极电位 E / V' : ccXAxisLabel(timeUnit)}
          </text>
          <text
            x={16}
            y={pad.t + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 16 ${pad.t + plotH / 2})`}
            className="ecm-axis-label"
          >
            {plotMode === 'dqdv' ? dqdvModel.unitLabel : '电压 E / V'}
          </text>

          {plotMode === 'curve' ? (
            curveModel.decimated.map((s) => {
              const d = s.pts
                .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.x).toFixed(2)},${toY(p.v).toFixed(2)}`)
                .join(' ');
              return (
                <g key={s.key}>
                  {s.boundaries.map((bx, bi) => (
                    <line
                      key={bi}
                      x1={toX(bx)}
                      y1={pad.t}
                      x2={toX(bx)}
                      y2={pad.t + plotH}
                      stroke={s.color}
                      strokeOpacity={0.35}
                      strokeDasharray="4 4"
                    />
                  ))}
                  <path
                    d={d}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={hoverPoint?.curveKey === s.key ? '2.8' : '2.1'}
                    strokeOpacity={hoverPoint && hoverPoint.curveKey !== s.key ? 0.52 : 1}
                  />
                </g>
              );
            })
          ) : dqdvModel.series.length > 0 ? (
            dqdvModel.series.map((s) => {
              const d = s.voltageV
                .map(
                  (v, i) =>
                    `${i === 0 ? 'M' : 'L'}${toX(v).toFixed(2)},${toY(s.dQdV[i]).toFixed(2)}`,
                )
                .join(' ');
              return (
                <path
                  key={s.key}
                  d={d}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={hoverPoint?.curveKey === s.key ? '2.8' : '2.2'}
                  strokeOpacity={hoverPoint && hoverPoint.curveKey !== s.key ? 0.52 : 1}
                />
              );
            })
          ) : (
            <text x={pad.l + plotW / 2} y={pad.t + plotH / 2} textAnchor="middle" fill="var(--ecm-plot-sublabel)" fontFamily="var(--ecm-font-plot)" fontSize="12">
              请确认恒流幅值 I &gt; 0 mA 且充放电曲线电位单调变化超过 15 mV
            </text>
          )}

          {hoverPoint && (
            <g pointerEvents="none">
              <line
                x1={hoverPoint.svgX}
                y1={pad.t}
                x2={hoverPoint.svgX}
                y2={pad.t + plotH}
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1.2"
                strokeDasharray="4 3"
                strokeOpacity="0.85"
              />
              <line
                x1={pad.l}
                y1={hoverPoint.svgY}
                x2={pad.l + plotW}
                y2={hoverPoint.svgY}
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1"
                strokeDasharray="3 3"
                strokeOpacity="0.45"
              />
              <circle
                cx={hoverPoint.svgX}
                cy={hoverPoint.svgY}
                r={4.8}
                fill={hoverPoint.color}
                stroke="var(--ecm-plot-canvas)"
                strokeWidth={1.8}
              />
            </g>
          )}
        </svg>
        <div className={`ecm-hover-readout ${hoverPoint ? '' : 'is-idle'}`}>
          {hoverPoint ? (
            <>
              <span>{hoverPoint.label}</span>
              {plotMode === 'curve' ? (
                <>
                  <span>{formatCurveXReadout(hoverPoint.x, timeUnit)}</span>
                  <span>E = {hoverPoint.y.toFixed(4)} V</span>
                  {hoverPoint.seg !== undefined && (
                    <span>
                      第 {hoverPoint.seg} 段{hoverPoint.file ? ` · ${hoverPoint.file}` : ''}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span>E = {hoverPoint.x.toFixed(4)} V</span>
                  <span>
                    {activeMassMg && activeMassMg > 0 ? 'dq/dV' : 'dQ/dV'} = {hoverPoint.y.toFixed(3)}{' '}
                    {activeMassMg && activeMassMg > 0 ? 'mAh·g⁻¹·V⁻¹' : 'mAh·V⁻¹'}
                  </span>
                </>
              )}
            </>
          ) : (
            <span>悬停曲线任意位置查看实时坐标、分段号与电压详情</span>
          )}
        </div>
      </div>
    </div>
  );
}
