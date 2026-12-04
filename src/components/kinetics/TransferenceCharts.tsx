import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CaTransientDataset,
  TransferenceAnalysisResult,
  TransferenceQcStatus,
} from '../../science/transference';
import { fmtSci, niceTicks } from '../eis/plotAxis';

function usePlotWidth(defaultWidth = 560): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w >= 260) setWidth((prev) => (Math.abs(prev - w) >= 2 ? w : prev));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}

function QcBadge({ status }: { status: TransferenceQcStatus }) {
  const tone = status === 'pass' ? 'ok' : status === 'review' ? 'warn' : 'err';
  const text = status === 'pass' ? '通过' : status === 'review' ? '需复核' : '已拒判';
  return (
    <span className={`ecm-mini-pill is-${tone}`} style={{ fontSize: 14 }}>
      {text}
    </span>
  );
}

function paddedBounds(
  values: readonly number[],
  fallbackLo = 0,
  fallbackHi = 1,
  padFrac = 0.08,
): [number, number] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [fallbackLo, fallbackHi];
  if (Math.abs(hi - lo) < 1e-12) {
    const d = Math.max(1e-3, Math.abs(lo) * 0.1);
    return [lo - d, hi + d];
  }
  const pad = (hi - lo) * padFrac;
  return [lo - pad, hi + pad];
}

/**
 * Extrema-preserving min/max bucket decimator so 150,000-point transients render smoothly
 * without dropping initial current spikes or noise bounds. Zero array spread.
 */
function decimateMinMaxIndices(
  xs: readonly number[],
  ys: readonly number[],
  maxBuckets = 900,
): number[] {
  const n = Math.min(xs.length, ys.length);
  if (n <= maxBuckets * 2) {
    const all = new Array<number>(n);
    for (let i = 0; i < n; i += 1) all[i] = i;
    return all;
  }
  const indices: number[] = [0];
  const interiorCount = n - 2;
  const bucketSize = interiorCount / maxBuckets;

  for (let b = 0; b < maxBuckets; b += 1) {
    const start = 1 + Math.floor(b * bucketSize);
    const end = Math.min(n - 1, 1 + Math.floor((b + 1) * bucketSize));
    if (start >= end) continue;
    let minIdx = start;
    let maxIdx = start;
    let minVal = ys[start];
    let maxVal = ys[start];
    for (let k = start + 1; k < end; k += 1) {
      const y = ys[k];
      if (!Number.isFinite(y)) continue;
      if (y < minVal) {
        minVal = y;
        minIdx = k;
      }
      if (y > maxVal) {
        maxVal = y;
        maxIdx = k;
      }
    }
    if (minIdx === maxIdx) {
      indices.push(minIdx);
    } else if (minIdx < maxIdx) {
      indices.push(minIdx, maxIdx);
    } else {
      indices.push(maxIdx, minIdx);
    }
  }

  if (indices[indices.length - 1] !== n - 1) {
    indices.push(n - 1);
  }
  return indices;
}

function findNearestTimeIndex(timeS: readonly number[], targetT: number): number {
  let lo = 0;
  let hi = timeS.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timeS[mid] < targetT) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(timeS[lo - 1] - targetT) <= Math.abs(timeS[lo] - targetT)) {
    return lo - 1;
  }
  return lo;
}

const PAD = { l: 68, r: 20, t: 16, b: 44 } as const;
const CHART_CARD_STYLE = { padding: 16, gap: 12, borderRadius: 12 } as const;
const CHART_HEAD_STYLE = { gap: 12, alignItems: 'center' } as const;
const CHART_TITLE_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.3 } as const;
const CHART_LEGEND_STYLE = { gap: 12, fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;
const CHART_READOUT_STYLE = { gap: 12, fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;

function ScientificSvgFrame({
  width,
  height,
  xMin,
  xMax,
  yMin,
  yMax,
  xLabel,
  yLabel,
  showZeroLine = false,
  tickDigits = 4,
  onMouseMove,
  onMouseLeave,
  children,
}: {
  width: number;
  height: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  xLabel: string;
  yLabel: string;
  showZeroLine?: boolean;
  tickDigits?: number;
  onMouseMove?: (ev: React.MouseEvent<SVGSVGElement>) => void;
  onMouseLeave?: () => void;
  children: ReactNode;
}) {
  const clipId = useId();
  const plotW = Math.max(120, width - PAD.l - PAD.r);
  const plotH = Math.max(120, height - PAD.t - PAD.b);
  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;
  const xTicks = useMemo(() => niceTicks(xMin, xMax, 6), [xMin, xMax]);
  const yTicks = useMemo(() => niceTicks(yMin, yMax, 6), [yMin, yMax]);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="ecm-svg"
      role="img"
      aria-label={`${yLabel} vs ${xLabel}`}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={PAD.l} y={PAD.t} width={plotW} height={plotH} />
        </clipPath>
      </defs>
      <rect x={0} y={0} width={width} height={height} fill="var(--ecm-plot-frame)" />
      <rect x={PAD.l} y={PAD.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />

      {xTicks.map((t) => (
        <g key={`x-${t}`}>
          <line
            x1={toX(t)}
            x2={toX(t)}
            y1={PAD.t}
            y2={PAD.t + plotH}
            stroke="var(--ecm-plot-grid)"
            strokeWidth={1}
          />
          <text x={toX(t)} y={PAD.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">
            {fmtSci(t, tickDigits)}
          </text>
        </g>
      ))}

      {yTicks.map((t) => {
        const isZero = showZeroLine && Math.abs(t) < 1e-9;
        return (
          <g key={`y-${t}`}>
            <line
              x1={PAD.l}
              x2={PAD.l + plotW}
              y1={toY(t)}
              y2={toY(t)}
              stroke={isZero ? 'var(--ecm-plot-zero)' : 'var(--ecm-plot-grid)'}
              strokeDasharray={isZero ? '4 3' : undefined}
              strokeWidth={1}
            />
            <text x={PAD.l - 8} y={toY(t) + 4} textAnchor="end" className="ecm-axis-tick">
              {fmtSci(t, tickDigits)}
            </text>
          </g>
        );
      })}

      <g clipPath={`url(#${clipId})`}>{children}</g>

      <rect
        x={PAD.l}
        y={PAD.t}
        width={plotW}
        height={plotH}
        fill="none"
        stroke="var(--ecm-plot-axis)"
        strokeWidth={1.25}
      />
      <text x={PAD.l + plotW / 2} y={height - 8} textAnchor="middle" className="ecm-axis-label">
        {xLabel}
      </text>
      <text
        x={16}
        y={PAD.t + plotH / 2}
        textAnchor="middle"
        transform={`rotate(-90 16 ${PAD.t + plotH / 2})`}
        className="ecm-axis-label"
      >
        {yLabel}
      </text>
    </svg>
  );
}

export interface PolarizationTransientChartProps {
  dataset: CaTransientDataset;
  result: TransferenceAnalysisResult;
}

export function PolarizationTransientChart({
  dataset,
  result,
}: PolarizationTransientChartProps) {
  const [wrapRef, W] = usePlotWidth(600);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const H = Math.round(Math.min(360, Math.max(268, W * 0.52)));
  const plotW = Math.max(120, W - PAD.l - PAD.r);
  const plotH = Math.max(120, H - PAD.t - PAD.b);

  const { useMicroAmp, scaleFactor, unitLabel } = useMemo(() => {
    let maxAbsA = 0;
    const arr = result.normalizedCurrentA;
    for (let i = 0; i < arr.length; i += 1) {
      const a = Math.abs(arr[i]);
      if (Number.isFinite(a) && a > maxAbsA) maxAbsA = a;
    }
    if (result.i0EffA > maxAbsA) maxAbsA = result.i0EffA;
    if (maxAbsA < 2e-3) {
      return { useMicroAmp: true, scaleFactor: 1e6, unitLabel: 'µA' };
    }
    return { useMicroAmp: false, scaleFactor: 1e3, unitLabel: 'mA' };
  }, [result.normalizedCurrentA, result.i0EffA]);

  const decimatedIndices = useMemo(
    () => decimateMinMaxIndices(dataset.timeS, result.normalizedCurrentA, 900),
    [dataset.timeS, result.normalizedCurrentA],
  );

  const [xMin, xMax, yMin, yMax] = useMemo(() => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let k = 0; k < decimatedIndices.length; k += 1) {
      const idx = decimatedIndices[k];
      const t = dataset.timeS[idx];
      const y = result.normalizedCurrentA[idx] * scaleFactor;
      if (Number.isFinite(t) && Number.isFinite(y)) {
        xs.push(t);
        ys.push(y);
      }
    }
    if (result.i0EffA > 0) ys.push(result.i0EffA * scaleFactor);
    if (result.issEffA > 0) ys.push(result.issEffA * scaleFactor);
    if (result.i0OhmicCeilingA !== null && result.i0OhmicCeilingA > 0) {
      ys.push(result.i0OhmicCeilingA * scaleFactor);
    }
    const [x0, x1] = paddedBounds(xs, 0, 3600, 0.02);
    const [y0, y1] = paddedBounds(ys, 0, 100, 0.09);
    return [Math.min(0, x0), x1, y0, y1] as const;
  }, [
    dataset.timeS,
    decimatedIndices,
    result.i0EffA,
    result.i0OhmicCeilingA,
    result.issEffA,
    result.normalizedCurrentA,
    scaleFactor,
  ]);

  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const tracePath = useMemo(() => {
    const parts: string[] = [];
    for (let k = 0; k < decimatedIndices.length; k += 1) {
      const idx = decimatedIndices[k];
      const t = dataset.timeS[idx];
      const y = result.normalizedCurrentA[idx] * scaleFactor;
      if (!Number.isFinite(t) || !Number.isFinite(y)) continue;
      parts.push(`${parts.length === 0 ? 'M' : 'L'}${toX(t).toFixed(2)},${toY(y).toFixed(2)}`);
    }
    return parts.join(' ');
  }, [dataset.timeS, decimatedIndices, result.normalizedCurrentA, scaleFactor, xMin, xMax, yMin, yMax, plotW, plotH]);

  const handleMouseMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (dataset.timeS.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((ev.clientX - rect.left) / rect.width) * W;
    const clampedX = Math.max(PAD.l, Math.min(PAD.l + plotW, svgX));
    const targetT = xMin + ((clampedX - PAD.l) / plotW) * (xMax - xMin);
    const idx = findNearestTimeIndex(dataset.timeS, targetT);
    setHoverIdx(idx >= 0 ? idx : null);
  };

  const ssWin = result.steadyStateAudit;
  const i0MarkerT = result.i0SampleTimeS ?? 0;
  const fmtCur = (amp: number) =>
    useMicroAmp ? (amp * 1e6).toFixed(2) : (amp * 1e3).toFixed(4);

  const hoverPoint =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < dataset.timeS.length
      ? {
          t: dataset.timeS[hoverIdx],
          iNorm: result.normalizedCurrentA[hoverIdx],
        }
      : null;

  return (
    <div className="ecm-chart-card" style={CHART_CARD_STYLE}>
      <div className="ecm-chart-card__head" style={CHART_HEAD_STYLE}>
        <h3 style={CHART_TITLE_STYLE}>恒电位极化瞬态曲线 (I–t)</h3>
        <div className="ecm-chart-card__legend" style={CHART_LEGEND_STYLE}>
          <span>
            I_0 = {fmtCur(result.i0EffA)} {unitLabel}
          </span>
          <span>
            I_ss = {fmtCur(result.issEffA)} {unitLabel}
          </span>
          <QcBadge status={result.qcStatus} />
        </div>
      </div>

      <div ref={wrapRef} className="ecm-svg-wrap">
        <ScientificSvgFrame
          width={W}
          height={H}
          xMin={xMin}
          xMax={xMax}
          yMin={yMin}
          yMax={yMax}
          xLabel="t / s"
          yLabel={`I / ${unitLabel}`}
          showZeroLine
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {ssWin && ssWin.windowEndS > ssWin.windowStartS && (
            <g>
              <rect
                x={toX(ssWin.windowStartS)}
                y={PAD.t}
                width={Math.max(2, toX(ssWin.windowEndS) - toX(ssWin.windowStartS))}
                height={plotH}
                fill="var(--ecm-accent)"
                fillOpacity={0.1}
              />
              <line
                x1={toX(ssWin.windowStartS)}
                x2={toX(ssWin.windowStartS)}
                y1={PAD.t}
                y2={PAD.t + plotH}
                stroke="var(--ecm-accent)"
                strokeDasharray="4 4"
                strokeWidth={1.2}
              />
              <line
                x1={toX(ssWin.windowEndS)}
                x2={toX(ssWin.windowEndS)}
                y1={PAD.t}
                y2={PAD.t + plotH}
                stroke="var(--ecm-accent)"
                strokeDasharray="4 4"
                strokeWidth={1.2}
              />
            </g>
          )}

          {result.issEffA > 0 && (
            <line
              x1={PAD.l}
              x2={PAD.l + plotW}
              y1={toY(result.issEffA * scaleFactor)}
              y2={toY(result.issEffA * scaleFactor)}
              stroke="var(--ecm-accent-strong)"
              strokeDasharray="6 4"
              strokeWidth={1.4}
            />
          )}

          {tracePath && (
            <path d={tracePath} fill="none" stroke="var(--ecm-text)" strokeWidth={1.8} />
          )}

          {result.i0OhmicCeilingA !== null && result.i0OhmicCeilingA > 0 && (
            <circle
              cx={toX(0)}
              cy={toY(result.i0OhmicCeilingA * scaleFactor)}
              r={4.5}
              fill="none"
              stroke="var(--ecm-muted)"
              strokeDasharray="2 2"
              strokeWidth={1.5}
            />
          )}

          {result.i0EffA > 0 && (
            <circle
              cx={toX(i0MarkerT)}
              cy={toY(result.i0EffA * scaleFactor)}
              r={5}
              fill="var(--ecm-accent-strong)"
              stroke="var(--ecm-plot-marker-bg)"
              strokeWidth={1.5}
            />
          )}

          {hoverPoint && (
            <g>
              <line
                x1={toX(hoverPoint.t)}
                x2={toX(hoverPoint.t)}
                y1={PAD.t}
                y2={PAD.t + plotH}
                stroke="var(--ecm-muted)"
                strokeDasharray="3 3"
                strokeWidth={1}
              />
              <circle
                cx={toX(hoverPoint.t)}
                cy={toY(hoverPoint.iNorm * scaleFactor)}
                r={4}
                fill="var(--ecm-accent)"
                stroke="var(--ecm-plot-marker-bg)"
                strokeWidth={1.4}
              />
            </g>
          )}
        </ScientificSvgFrame>

        <div
          className={`ecm-hover-readout ${hoverPoint ? '' : 'is-idle'}`}
          style={CHART_READOUT_STYLE}
        >
          {hoverPoint ? (
            <>
              <span>t = {hoverPoint.t.toFixed(2)} s</span>
              <span>
                I = {fmtCur(hoverPoint.iNorm)} {unitLabel}
              </span>
              {ssWin && (
                <span>
                  稳态窗口 [{ssWin.windowStartS.toFixed(0)} ~ {ssWin.windowEndS.toFixed(0)} s] 漂移{' '}
                  {(ssWin.relativeDrift * 100).toFixed(2)}%
                </span>
              )}
            </>
          ) : (
            <span>
              高亮带为稳态电流评估窗口，实心圆点标识采信初值 I_0
              {result.i0OhmicCeilingA !== null
                ? `（虚线圆圈为欧姆参考初值 ${fmtCur(result.i0OhmicCeilingA)} ${unitLabel}）`
                : ''}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ShortTimeLogDecayChartProps {
  result: TransferenceAnalysisResult;
}

export function ShortTimeLogDecayChart({ result }: ShortTimeLogDecayChartProps) {
  const [wrapRef, W] = usePlotWidth(540);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const H = Math.round(Math.min(360, Math.max(268, W * 0.52)));
  const plotW = Math.max(120, W - PAD.l - PAD.r);
  const plotH = Math.max(120, H - PAD.t - PAD.b);

  const trace = result.logDecayTrace;
  const decimatedIndices = useMemo(
    () => decimateMinMaxIndices(trace.timeS, trace.lnDeltaCurrent, 500),
    [trace.timeS, trace.lnDeltaCurrent],
  );

  const [xMin, xMax, yMin, yMax] = useMemo(() => {
    const xs: number[] = [0];
    const ys: number[] = [];
    for (let k = 0; k < decimatedIndices.length; k += 1) {
      const idx = decimatedIndices[k];
      xs.push(trace.timeS[idx]);
      ys.push(trace.lnDeltaCurrent[idx]);
    }
    if (trace.fitInterceptLnA !== null) ys.push(trace.fitInterceptLnA);
    const [x0, x1] = paddedBounds(xs, 0, 300, 0.04);
    const [y0, y1] = paddedBounds(ys, -14, -8, 0.1);
    return [Math.min(0, x0), x1, y0, y1] as const;
  }, [decimatedIndices, trace.fitInterceptLnA, trace.lnDeltaCurrent, trace.timeS]);

  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const fitLineEndT = useMemo(() => {
    let lastFitT = 0;
    for (let i = 0; i < trace.timeS.length; i += 1) {
      if (trace.usedInRegression[i] && trace.timeS[i] > lastFitT) {
        lastFitT = trace.timeS[i];
      }
    }
    return lastFitT;
  }, [trace.timeS, trace.usedInRegression]);

  const curvePath = useMemo(() => {
    const parts: string[] = [];
    for (let k = 0; k < decimatedIndices.length; k += 1) {
      const idx = decimatedIndices[k];
      const t = trace.timeS[idx];
      const y = trace.lnDeltaCurrent[idx];
      if (!Number.isFinite(t) || !Number.isFinite(y)) continue;
      parts.push(`${parts.length === 0 ? 'M' : 'L'}${toX(t).toFixed(2)},${toY(y).toFixed(2)}`);
    }
    return parts.join(' ');
  }, [decimatedIndices, trace.lnDeltaCurrent, trace.timeS, xMin, xMax, yMin, yMax, plotW, plotH]);

  const handleMouseMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (trace.timeS.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((ev.clientX - rect.left) / rect.width) * W;
    const clampedX = Math.max(PAD.l, Math.min(PAD.l + plotW, svgX));
    const targetT = xMin + ((clampedX - PAD.l) / plotW) * (xMax - xMin);
    const idx = findNearestTimeIndex(trace.timeS, targetT);
    setHoverIdx(idx >= 0 ? idx : null);
  };

  const hoverPoint =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < trace.timeS.length
      ? {
          t: trace.timeS[hoverIdx],
          lnVal: trace.lnDeltaCurrent[hoverIdx],
          inFit: trace.usedInRegression[hoverIdx],
        }
      : null;

  return (
    <div className="ecm-chart-card" style={CHART_CARD_STYLE}>
      <div className="ecm-chart-card__head" style={CHART_HEAD_STYLE}>
        <h3 style={CHART_TITLE_STYLE}>短时弛豫对数诊断 (ln|I − I_ss| vs t)</h3>
        <div className="ecm-chart-card__legend" style={CHART_LEGEND_STYLE}>
          {trace.fitTauS !== null && <span>τ = {trace.fitTauS.toFixed(1)} s</span>}
          {trace.fitRSquared !== null && <span>R² = {trace.fitRSquared.toFixed(3)}</span>}
          {trace.extrapolatedI0EffA !== null && (
            <span>I_0,extrap = {(trace.extrapolatedI0EffA * 1e6).toFixed(2)} µA</span>
          )}
        </div>
      </div>

      <div ref={wrapRef} className="ecm-svg-wrap">
        <ScientificSvgFrame
          width={W}
          height={H}
          xMin={xMin}
          xMax={xMax}
          yMin={yMin}
          yMax={yMax}
          xLabel="t − t_0 / s"
          yLabel="ln(|I − I_ss| / A)"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {curvePath && (
            <path d={curvePath} fill="none" stroke="var(--ecm-muted)" strokeWidth={1.5} />
          )}

          {trace.timeS.map((t, idx) =>
            trace.usedInRegression[idx] ? (
              <circle
                key={`fit-${idx}`}
                cx={toX(t)}
                cy={toY(trace.lnDeltaCurrent[idx])}
                r={3.5}
                fill="var(--ecm-accent)"
                stroke="var(--ecm-plot-marker-bg)"
                strokeWidth={1}
              />
            ) : null,
          )}

          {trace.fitSlopePerS !== null &&
            trace.fitInterceptLnA !== null &&
            fitLineEndT > 0 && (
              <g>
                <line
                  x1={toX(0)}
                  y1={toY(trace.fitInterceptLnA)}
                  x2={toX(fitLineEndT)}
                  y2={toY(trace.fitInterceptLnA + trace.fitSlopePerS * fitLineEndT)}
                  stroke="var(--ecm-accent-strong)"
                  strokeWidth={2}
                />
                <circle
                  cx={toX(0)}
                  cy={toY(trace.fitInterceptLnA)}
                  r={4.5}
                  fill="var(--ecm-plot-marker-bg)"
                  stroke="var(--ecm-accent-strong)"
                  strokeWidth={1.8}
                />
              </g>
            )}

          {hoverPoint && (
            <circle
              cx={toX(hoverPoint.t)}
              cy={toY(hoverPoint.lnVal)}
              r={4.5}
              fill="var(--ecm-accent-strong)"
              stroke="var(--ecm-plot-marker-bg)"
              strokeWidth={1.4}
            />
          )}
        </ScientificSvgFrame>

        <div
          className={`ecm-hover-readout ${hoverPoint ? '' : 'is-idle'}`}
          style={CHART_READOUT_STYLE}
        >
          {hoverPoint ? (
            <>
              <span>t − t_0 = {hoverPoint.t.toFixed(2)} s</span>
              <span>ln|I − I_ss| = {hoverPoint.lnVal.toFixed(3)}</span>
              <span>{hoverPoint.inFit ? '纳入前段线性反推' : '平台逼近区'}</span>
            </>
          ) : (
            <span>
              高亮圆点为前段指数衰减线性拟合区间，空心端点标识 t → t_0⁺ 反推截距 ln(I_0 − I_ss)
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
