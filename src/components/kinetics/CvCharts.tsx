import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CvBValueSuiteResult,
  CvCurveAnalysisEntry,
  CvDunnDeconvolutionResult,
  CvQcStatus,
  CvRandlesSevcikSuiteResult,
} from '../../science/cv';
import { SERIES_PALETTE, fmtSci, niceTicks } from '../eis/plotAxis';
import { formatCompactNumber } from '../formatters';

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

function QcBadge({ status }: { status: CvQcStatus }) {
  const tone = status === 'pass' ? 'ok' : status === 'review' ? 'warn' : 'err';
  const text = status === 'pass' ? '通过' : status === 'review' ? '需复核' : '已拒算';
  return <span className={`ecm-mini-pill is-${tone}`}>{text}</span>;
}

function paddedBounds(
  values: readonly number[],
  fallbackLo = 0,
  fallbackHi = 1,
  padFrac = 0.08,
): [number, number] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const v of values) {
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

const PAD = { l: 64, r: 20, t: 16, b: 40 } as const;
const CHART_CARD_STYLE = { padding: 16, gap: 12, borderRadius: 12 } as const;
const CHART_HEAD_STYLE = { gap: 12, alignItems: 'center' } as const;
const CHART_TITLE_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.3 } as const;
const CHART_LEGEND_STYLE = { gap: 8, fontVariantNumeric: 'tabular-nums' } as const;
const CHART_READOUT_STYLE = { gap: 12, fontVariantNumeric: 'tabular-nums' } as const;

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
          <line x1={toX(t)} x2={toX(t)} y1={PAD.t} y2={PAD.t + plotH} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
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

      <rect x={PAD.l} y={PAD.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth={1.25} />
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

export function MultiScanCvChart({
  curves,
  normalizeByMass = false,
}: {
  curves: readonly CvCurveAnalysisEntry[];
  normalizeByMass?: boolean;
}) {
  const [wrapRef, W] = usePlotWidth(600);
  const [hoverInfo, setHoverInfo] = useState<{ label: string; eV: number; yVal: number; deltaEpMv: number | null } | null>(null);

  const visible = useMemo(
    () => curves.filter((c) => c.includedInFit && c.fullLoop.potentialV.length >= 2),
    [curves],
  );
  const canMassNorm = normalizeByMass && visible.length > 0 && visible.every((c) => c.activeMassMg !== null && c.activeMassMg > 0);
  const yUnit = canMassNorm ? 'A·g⁻¹' : 'mA';
  const scaleY = (c: CvCurveAnalysisEntry, iAmp: number) =>
    canMassNorm && c.activeMassMg ? iAmp / (c.activeMassMg * 1e-3) : iAmp * 1000;

  const H = Math.round(Math.min(380, Math.max(280, W * 0.54)));
  const plotW = Math.max(120, W - PAD.l - PAD.r);
  const plotH = Math.max(120, H - PAD.t - PAD.b);

  const [xMin, xMax, yMin, yMax] = useMemo(() => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const c of visible) {
      for (let i = 0; i < c.fullLoop.potentialV.length; i += 1) {
        xs.push(c.fullLoop.potentialV[i]);
        ys.push(scaleY(c, c.fullLoop.currentA[i]));
      }
    }
    const [x0, x1] = paddedBounds(xs, 1.0, 2.5, 0.04);
    const [y0, y1] = paddedBounds(ys, -1, 1, 0.1);
    return [x0, x1, y0, y1];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, canMassNorm]);

  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const handleMouseMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (visible.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const py = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * H;
    if (px < PAD.l || px > PAD.l + plotW || py < PAD.t || py > PAD.t + plotH) {
      setHoverInfo(null);
      return;
    }
    let bestDist = Number.POSITIVE_INFINITY;
    let best: typeof hoverInfo = null;
    for (const c of visible) {
      const step = Math.max(1, Math.floor(c.fullLoop.potentialV.length / 250));
      for (let i = 0; i < c.fullLoop.potentialV.length; i += step) {
        const e = c.fullLoop.potentialV[i];
        const yv = scaleY(c, c.fullLoop.currentA[i]);
        const d2 = (toX(e) - px) ** 2 + (toY(yv) - py) ** 2;
        if (d2 < bestDist) {
          bestDist = d2;
          best = { label: c.label, eV: e, yVal: yv, deltaEpMv: c.deltaEpMv };
        }
      }
    }
    setHoverInfo(best);
  };

  return (
    <div className="ecm-chart-card" style={CHART_CARD_STYLE}>
      <div className="ecm-chart-card__head" style={CHART_HEAD_STYLE}>
        <h3 style={CHART_TITLE_STYLE}>多扫速循环伏安叠图</h3>
        <div className="ecm-chart-card__legend" style={CHART_LEGEND_STYLE}>
          {visible.slice(0, 6).map((c, idx) => (
            <span key={c.curveId} className="ecm-legend-chip">
              <i style={{ background: SERIES_PALETTE[idx % SERIES_PALETTE.length] }} />
              {c.effectiveScanRateMvPerS !== null ? `${formatCompactNumber(c.effectiveScanRateMvPerS, 4)} mV/s` : c.label}
            </span>
          ))}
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
          xLabel="E / V"
          yLabel={`I / ${yUnit}`}
          showZeroLine
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverInfo(null)}
        >
          {visible.map((c, sIdx) => {
            const color = SERIES_PALETTE[sIdx % SERIES_PALETTE.length];
            const d = c.fullLoop.potentialV
              .map((e, i) => `${i === 0 ? 'M' : 'L'}${toX(e).toFixed(2)},${toY(scaleY(c, c.fullLoop.currentA[i])).toFixed(2)}`)
              .join(' ');
            return (
              <g key={c.curveId}>
                <path d={d} fill="none" stroke={color} strokeWidth={1.8} />
                {c.anodicPeak && !c.anodicPeak.isBoundaryFallback && (
                  <circle
                    cx={toX(c.anodicPeak.potentialV)}
                    cy={toY(scaleY(c, c.anodicPeak.rawCurrentA))}
                    r={4}
                    fill={color}
                    stroke="var(--ecm-plot-marker-bg)"
                    strokeWidth={1.4}
                  />
                )}
                {c.cathodicPeak && !c.cathodicPeak.isBoundaryFallback && (
                  <circle
                    cx={toX(c.cathodicPeak.potentialV)}
                    cy={toY(scaleY(c, c.cathodicPeak.rawCurrentA))}
                    r={4}
                    fill="var(--ecm-plot-marker-bg)"
                    stroke={color}
                    strokeWidth={1.8}
                  />
                )}
              </g>
            );
          })}
        </ScientificSvgFrame>

        <div className={`ecm-hover-readout ${hoverInfo ? '' : 'is-idle'}`} style={CHART_READOUT_STYLE}>
          {hoverInfo ? (
            <>
              <strong>{hoverInfo.label}</strong>
              <span>E = {hoverInfo.eV.toFixed(4)} V</span>
              <span>I = {fmtSci(hoverInfo.yVal, 4)} {yUnit}</span>
              {hoverInfo.deltaEpMv !== null && <span>ΔE_p = {hoverInfo.deltaEpMv.toFixed(1)} mV</span>}
            </>
          ) : (
            <span>悬停查看各扫速伏安点电位、电流及氧化还原峰圆点标记（实心阳极峰 / 空心阴极峰）</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function BValueLogLogChart({ bValue }: { bValue: CvBValueSuiteResult }) {
  const [wrapRef, W] = usePlotWidth(540);
  const [hoverText, setHoverText] = useState<string | null>(null);
  const H = Math.round(Math.min(340, Math.max(260, W * 0.54)));
  const plotW = Math.max(120, W - PAD.l - PAD.r);
  const plotH = Math.max(120, H - PAD.t - PAD.b);

  const [xMin, xMax, yMin, yMax] = useMemo(() => {
    const xs = [...bValue.anodic.points, ...bValue.cathodic.points].map((p) => p.lnScanRateVs);
    const ys = [...bValue.anodic.points, ...bValue.cathodic.points].map((p) => p.lnAbsPeakCurrentA);
    return [...paddedBounds(xs, -9, -5, 0.1), ...paddedBounds(ys, -12, -6, 0.12)] as const;
  }, [bValue]);

  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const renderLine = (branch: CvBValueSuiteResult['anodic'], stroke: string) => {
    if (branch.bValue === null || branch.lnA === null || branch.points.length < 2) return null;
    const lx0 = branch.points[0].lnScanRateVs;
    const lx1 = branch.points[branch.points.length - 1].lnScanRateVs;
    return <line x1={toX(lx0)} y1={toY(branch.lnA + branch.bValue * lx0)} x2={toX(lx1)} y2={toY(branch.lnA + branch.bValue * lx1)} stroke={stroke} strokeWidth={2} />;
  };

  const fmtB = (br: CvBValueSuiteResult['anodic']) =>
    br.bValue !== null ? `${br.bValue.toFixed(3)}${br.ci95HalfWidth !== null ? ` ± ${br.ci95HalfWidth.toFixed(3)}` : ''}` : '—';

  return (
    <div className="ecm-chart-card" style={CHART_CARD_STYLE}>
      <div className="ecm-chart-card__head" style={CHART_HEAD_STYLE}>
        <h3 style={CHART_TITLE_STYLE}>幂律 b 值双对数拟合 (ln|i_p| vs ln v)</h3>
        <div className="ecm-chart-card__legend" style={CHART_LEGEND_STYLE}>
          <span className="ecm-legend-dot is-cyan">阳极 b_a = {fmtB(bValue.anodic)}</span>
          <span className="ecm-legend-dot is-coral">阴极 b_c = {fmtB(bValue.cathodic)}</span>
          <QcBadge status={bValue.qcStatus} />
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
          xLabel="ln(v / V·s⁻¹)"
          yLabel="ln(|i_p| / A)"
          onMouseLeave={() => setHoverText(null)}
        >
          {renderLine(bValue.anodic, 'var(--ecm-accent)')}
          {renderLine(bValue.cathodic, 'var(--ecm-coral)')}
          {bValue.anodic.points.map((pt) => (
            <circle
              key={`ba-${pt.curveId}`}
              cx={toX(pt.lnScanRateVs)}
              cy={toY(pt.lnAbsPeakCurrentA)}
              r={4.5}
              fill="var(--ecm-accent)"
              stroke="var(--ecm-plot-marker-bg)"
              strokeWidth={1.4}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() =>
                setHoverText(`阳极峰 (${pt.scanRateMvPerS} mV/s): ln(v) = ${pt.lnScanRateVs.toFixed(3)}, ln|i_pa| = ${pt.lnAbsPeakCurrentA.toFixed(3)}, |i_pa| = ${fmtSci(pt.absPeakCurrentA * 1000, 4)} mA`)
              }
            />
          ))}
          {bValue.cathodic.points.map((pt) => (
            <circle
              key={`bc-${pt.curveId}`}
              cx={toX(pt.lnScanRateVs)}
              cy={toY(pt.lnAbsPeakCurrentA)}
              r={4.5}
              fill="var(--ecm-coral)"
              stroke="var(--ecm-plot-marker-bg)"
              strokeWidth={1.4}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() =>
                setHoverText(`阴极峰 (${pt.scanRateMvPerS} mV/s): ln(v) = ${pt.lnScanRateVs.toFixed(3)}, ln|i_pc| = ${pt.lnAbsPeakCurrentA.toFixed(3)}, |i_pc| = ${fmtSci(pt.absPeakCurrentA * 1000, 4)} mA`)
              }
            />
          ))}
        </ScientificSvgFrame>

        <div className={`ecm-hover-readout ${hoverText ? '' : 'is-idle'}`} style={CHART_READOUT_STYLE}>
          <span>
            {hoverText ??
              (bValue.anodic.bValue !== null
                ? `${bValue.anodic.regimeLabel} · R²(阳) = ${bValue.anodic.rSquared?.toFixed(4) ?? '—'} · LOO max|Δb| = ${bValue.anodic.looMaxAbsDeltaB?.toFixed(4) ?? '—'}`
                : bValue.qcMessages[0] ?? '需至少 3 个检出真峰的独立正扫速 (跨度 ≥ 0.30 decades) 拟合 b 值')}
          </span>
        </div>
      </div>
    </div>
  );
}

export function DunnEnvelopeChart({
  dunn,
  availableRatesMvS,
  onSelectReferenceRate,
}: {
  dunn: CvDunnDeconvolutionResult;
  availableRatesMvS: readonly number[];
  onSelectReferenceRate?: (rateMvS: number) => void;
}) {
  const [wrapRef, W] = usePlotWidth(580);
  const [showRawK1v, setShowRawK1v] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const H = Math.round(Math.min(360, Math.max(270, W * 0.54)));
  const plotW = Math.max(120, W - PAD.l - PAD.r);
  const plotH = Math.max(120, H - PAD.t - PAD.b);

  const pts = dunn.gridPoints;
  const [xMin, xMax, yMin, yMax] = useMemo(() => {
    const xs = pts.map((p) => p.potentialV);
    const ys: number[] = [];
    for (const p of pts) {
      ys.push(
        p.iTotalAnodicA * 1000,
        p.iTotalCathodicA * 1000,
        (showRawK1v ? p.iCapAnodicA : p.iCapEnvAnodicA) * 1000,
        (showRawK1v ? p.iCapCathodicA : p.iCapEnvCathodicA) * 1000,
      );
    }
    return [...paddedBounds(xs, 1.0, 2.5, 0.04), ...paddedBounds(ys, -1, 1, 0.1)] as const;
  }, [pts, showRawK1v]);

  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const paths = useMemo(() => {
    if (pts.length < 2) return { totalLoop: '', capLoop: '' };
    const loopPath = (getA: (p: (typeof pts)[number]) => number, getC: (p: (typeof pts)[number]) => number) => {
      const fwd = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.potentialV).toFixed(2)},${toY(getA(p) * 1000).toFixed(2)}`);
      const rev = [...pts].reverse().map((p) => `L${toX(p.potentialV).toFixed(2)},${toY(getC(p) * 1000).toFixed(2)}`);
      return `${fwd.join(' ')} ${rev.join(' ')} Z`;
    };
    return {
      totalLoop: loopPath((p) => p.iTotalAnodicA, (p) => p.iTotalCathodicA),
      capLoop: loopPath(
        (p) => (showRawK1v ? p.iCapAnodicA : p.iCapEnvAnodicA),
        (p) => (showRawK1v ? p.iCapCathodicA : p.iCapEnvCathodicA),
      ),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pts, showRawK1v, xMin, xMax, yMin, yMax, W, H]);

  const handleMouseMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (pts.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
    if (px < PAD.l || px > PAD.l + plotW) {
      setHoverIdx(null);
      return;
    }
    const targetE = xMin + ((px - PAD.l) / plotW) * (xMax - xMin);
    let bestI = 0;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < pts.length; i += 1) {
      const d = Math.abs(pts[i].potentialV - targetE);
      if (d < bestD) { bestD = d; bestI = i; }
    }
    setHoverIdx(bestI);
  };

  const hp = hoverIdx !== null ? pts[hoverIdx] : null;

  return (
    <div className="ecm-chart-card" style={CHART_CARD_STYLE}>
      <div className="ecm-chart-card__head" style={CHART_HEAD_STYLE}>
        <h3 style={CHART_TITLE_STYLE}>{dunn.label}</h3>
        <div className="ecm-chart-card__legend" style={CHART_LEGEND_STYLE}>
          <span className="ecm-legend-dot is-cyan">
            包络 {dunn.boundedEnvelopeCapPct !== null ? `${dunn.boundedEnvelopeCapPct.toFixed(1)}%` : '—'} · 代数{' '}
            {dunn.rawAlgebraicCapPct !== null ? `${dunn.rawAlgebraicCapPct.toFixed(1)}%` : '—'}
          </span>
          {availableRatesMvS.length > 0 && onSelectReferenceRate && (
            <select
              className="ecm-select ecm-select--compact"
              value={dunn.referenceScanRateMvPerS ?? availableRatesMvS[0]}
              onChange={(e) => onSelectReferenceRate(Number(e.target.value))}
              aria-label="选择 Dunn 参考扫速"
            >
              {availableRatesMvS.map((r) => (
                <option key={r} value={r}>
                  v_ref = {formatCompactNumber(r, 4)} mV/s
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={`ecm-chip-btn ${showRawK1v ? 'is-active' : ''}`}
            onClick={() => setShowRawK1v((v) => !v)}
          >
            {showRawK1v ? '显示物理截断包络' : '查看未截断 k₁v'}
          </button>
          <QcBadge status={dunn.qcStatus} />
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
          xLabel="E / V"
          yLabel="I / mA"
          showZeroLine
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {paths.totalLoop && <path d={paths.totalLoop} fill="none" stroke="var(--ecm-plot-label)" strokeWidth={1.8} />}
          {paths.capLoop && (
            <path
              d={paths.capLoop}
              fill="var(--ecm-accent-soft)"
              stroke="var(--ecm-accent)"
              strokeWidth={1.8}
              strokeDasharray={showRawK1v ? '5 3' : undefined}
            />
          )}
          {hp && (
            <line
              x1={toX(hp.potentialV)}
              x2={toX(hp.potentialV)}
              y1={PAD.t}
              y2={PAD.t + plotH}
              stroke="var(--ecm-plot-crosshair)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          )}
        </ScientificSvgFrame>

        <div className={`ecm-hover-readout ${hp ? '' : 'is-idle'}`} style={CHART_READOUT_STYLE}>
          {hp ? (
            <>
              <strong>E = {hp.potentialV.toFixed(4)} V</strong>
              <span>i_总(阳) = {fmtSci(hp.iTotalAnodicA * 1000, 4)} mA</span>
              <span>k₁v(阳) = {fmtSci(hp.iCapAnodicA * 1000, 4)} mA</span>
              <span>R²(阳/阴) = {hp.r2Anodic.toFixed(3)} / {hp.r2Cathodic.toFixed(3)}</span>
            </>
          ) : (
            <span>
              {pts.length > 0
                ? `等电位回归中位 R² = ${dunn.medianR2?.toFixed(3) ?? '—'} · 越界网格占比 ${
                    dunn.overshootGridFraction !== null ? `${(dunn.overshootGridFraction * 100).toFixed(1)}%` : '—'
                  }`
                : dunn.qcMessages[0] ?? '需至少 3 个独立正扫速及公共电位窗口 ≥ 0.15 V'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function RandlesSevcikChart({ randlesSevcik }: { randlesSevcik: CvRandlesSevcikSuiteResult }) {
  const [wrapRef, W] = usePlotWidth(540);
  const [hoverText, setHoverText] = useState<string | null>(null);
  const H = Math.round(Math.min(340, Math.max(260, W * 0.54)));
  const plotW = Math.max(120, W - PAD.l - PAD.r);
  const plotH = Math.max(120, H - PAD.t - PAD.b);

  const [xMin, xMax, yMin, yMax] = useMemo(() => {
    const xs = [...randlesSevcik.anodic.points, ...randlesSevcik.cathodic.points].map((p) => p.sqrtScanRateVs);
    const ys = [...randlesSevcik.anodic.points, ...randlesSevcik.cathodic.points].map((p) => p.absPeakCurrentA * 1000);
    const [x0, x1] = paddedBounds(xs, 0, 0.05, 0.1);
    const [y0, y1] = paddedBounds(ys, 0, 1, 0.12);
    return [Math.max(0, x0), x1, Math.max(0, y0), y1] as const;
  }, [randlesSevcik]);

  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const renderFit = (branch: CvRandlesSevcikSuiteResult['anodic'], stroke: string) => {
    if (branch.slopeAmpPerSqrtVs === null || branch.interceptAmp === null || branch.points.length < 2) return null;
    const sx0 = branch.points[0].sqrtScanRateVs;
    const sx1 = branch.points[branch.points.length - 1].sqrtScanRateVs;
    return (
      <line
        x1={toX(sx0)}
        y1={toY((branch.interceptAmp + branch.slopeAmpPerSqrtVs * sx0) * 1000)}
        x2={toX(sx1)}
        y2={toY((branch.interceptAmp + branch.slopeAmpPerSqrtVs * sx1) * 1000)}
        stroke={stroke}
        strokeWidth={2}
      />
    );
  };

  const fmtD = (d: number | null) => (d !== null ? `${d.toExponential(2)} cm²/s` : '待补参数');

  return (
    <div className="ecm-chart-card" style={CHART_CARD_STYLE}>
      <div className="ecm-chart-card__head" style={CHART_HEAD_STYLE}>
        <h3 style={CHART_TITLE_STYLE}>Randles–Ševčík 线性回归 (|i_p| vs v¹ᐟ²)</h3>
        <div className="ecm-chart-card__legend" style={CHART_LEGEND_STYLE}>
          <span className="ecm-legend-dot is-cyan">
            S_a = {randlesSevcik.anodic.slopeAmpPerSqrtVs !== null ? `${fmtSci(randlesSevcik.anodic.slopeAmpPerSqrtVs * 1000, 4)} mA·s¹ᐟ²·V⁻¹ᐟ²` : '—'} ({fmtD(randlesSevcik.anodic.dCvCm2PerS)})
          </span>
          <span className="ecm-legend-dot is-coral">
            S_c = {randlesSevcik.cathodic.slopeAmpPerSqrtVs !== null ? `${fmtSci(randlesSevcik.cathodic.slopeAmpPerSqrtVs * 1000, 4)} mA·s¹ᐟ²·V⁻¹ᐟ²` : '—'} ({fmtD(randlesSevcik.cathodic.dCvCm2PerS)})
          </span>
          <QcBadge status={randlesSevcik.qcStatus} />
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
          xLabel="v¹ᐟ² / V¹ᐟ²·s⁻¹ᐟ²"
          yLabel="|i_p| / mA"
          tickDigits={3}
          onMouseLeave={() => setHoverText(null)}
        >
          {renderFit(randlesSevcik.anodic, 'var(--ecm-accent)')}
          {renderFit(randlesSevcik.cathodic, 'var(--ecm-coral)')}
          {randlesSevcik.anodic.points.map((pt) => (
            <circle
              key={`ra-${pt.curveId}`}
              cx={toX(pt.sqrtScanRateVs)}
              cy={toY(pt.absPeakCurrentA * 1000)}
              r={4.5}
              fill="var(--ecm-accent)"
              stroke="var(--ecm-plot-marker-bg)"
              strokeWidth={1.4}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() =>
                setHoverText(`阳极 (${pt.scanRateMvPerS} mV/s): v^(1/2) = ${pt.sqrtScanRateVs.toFixed(4)}, |i_pa| = ${fmtSci(pt.absPeakCurrentA * 1000, 4)} mA`)
              }
            />
          ))}
          {randlesSevcik.cathodic.points.map((pt) => (
            <circle
              key={`rc-${pt.curveId}`}
              cx={toX(pt.sqrtScanRateVs)}
              cy={toY(pt.absPeakCurrentA * 1000)}
              r={4.5}
              fill="var(--ecm-coral)"
              stroke="var(--ecm-plot-marker-bg)"
              strokeWidth={1.4}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() =>
                setHoverText(`阴极 (${pt.scanRateMvPerS} mV/s): v^(1/2) = ${pt.sqrtScanRateVs.toFixed(4)}, |i_pc| = ${fmtSci(pt.absPeakCurrentA * 1000, 4)} mA`)
              }
            />
          ))}
        </ScientificSvgFrame>

        <div className={`ecm-hover-readout ${hoverText ? '' : 'is-idle'}`} style={CHART_READOUT_STYLE}>
          <span>
            {hoverText ??
              (randlesSevcik.qcMessages[0] ??
                `R²(阳/阴) = ${randlesSevcik.anodic.rSquared?.toFixed(4) ?? '—'} / ${randlesSevcik.cathodic.rSquared?.toFixed(4) ?? '—'} · Nernst 可逆判据 ${randlesSevcik.reversibleDeltaEpMv !== null ? `${randlesSevcik.reversibleDeltaEpMv.toFixed(1)} mV` : '—'}`)}
          </span>
        </div>
      </div>
    </div>
  );
}
