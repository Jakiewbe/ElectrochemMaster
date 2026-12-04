import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  PittDataset,
  PittQcStatus,
  PittStepAnalysisResult,
} from '../../science/pitt';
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

function QcBadge({ status }: { status: PittQcStatus }) {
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

const PAD = { l: 68, r: 20, t: 16, b: 40 } as const;
const CARD_STYLE = { padding: 16, gap: 12, borderRadius: 12 } as const;
const HEAD_STYLE = { gap: 12, alignItems: 'center' } as const;
const TITLE_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.35 } as const;
const READOUT_STYLE = { gap: 12, fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;

function ScientificSvgFrame({
  width,
  height,
  xMin,
  xMax,
  yMin,
  yMax,
  xLabel,
  yLabel,
  tickDigits = 4,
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
  tickDigits?: number;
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
      {yTicks.map((t) => (
        <g key={`y-${t}`}>
          <line
            x1={PAD.l}
            x2={PAD.l + plotW}
            y1={toY(t)}
            y2={toY(t)}
            stroke="var(--ecm-plot-grid)"
            strokeWidth={1}
          />
          <text x={PAD.l - 8} y={toY(t) + 4} textAnchor="end" className="ecm-axis-tick">
            {fmtSci(t, tickDigits)}
          </text>
        </g>
      ))}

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

export function PittTitrationStaircaseChart({
  dataset,
  selectedStepNumber,
  onSelectStep,
}: {
  dataset: PittDataset;
  selectedStepNumber: number;
  onSelectStep: (stepNumber: number) => void;
}) {
  const [wrapRef, width] = usePlotWidth(640);
  const height = 272;
  const dualPad = { l: 64, r: 64, t: 16, b: 40 };
  const plotW = Math.max(120, width - dualPad.l - dualPad.r);
  const plotH = Math.max(120, height - dualPad.t - dualPad.b);
  const clipId = useId();

  const useHours = useMemo(() => {
    const n = dataset.fullTimeS.length;
    return n > 0 && dataset.fullTimeS[n - 1] >= 7200;
  }, [dataset.fullTimeS]);
  const tScale = useHours ? 1 / 3600 : 1 / 60;
  const tUnitLabel = useHours ? 'Time t (h)' : 'Time t (min)';

  const tScaled = useMemo(
    () => dataset.fullTimeS.map((t) => t * tScale),
    [dataset.fullTimeS, tScale],
  );
  const iMa = useMemo(
    () => dataset.fullCurrentA.map((c) => c * 1e3),
    [dataset.fullCurrentA],
  );

  const [xMin, xMax] = useMemo(() => paddedBounds(tScaled, 0, 1, 0.02), [tScaled]);
  const [eMin, eMax] = useMemo(() => paddedBounds(dataset.fullPotentialV, 3.0, 4.2, 0.1), [dataset.fullPotentialV]);
  const [iMin, iMax] = useMemo(() => paddedBounds(iMa, -1, 1, 0.1), [iMa]);

  const toX = (v: number) => dualPad.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toYE = (v: number) => dualPad.t + (1 - (v - eMin) / Math.max(1e-12, eMax - eMin)) * plotH;
  const toYI = (v: number) => dualPad.t + (1 - (v - iMin) / Math.max(1e-12, iMax - iMin)) * plotH;

  const xTicks = useMemo(() => niceTicks(xMin, xMax, 6), [xMin, xMax]);
  const eTicks = useMemo(() => niceTicks(eMin, eMax, 5), [eMin, eMax]);
  const iTicks = useMemo(() => niceTicks(iMin, iMax, 5), [iMin, iMax]);

  const ePath = useMemo(() => {
    const pts: string[] = [];
    for (let k = 0; k < tScaled.length; k += 1) {
      pts.push(`${k === 0 ? 'M' : 'L'}${toX(tScaled[k]).toFixed(1)},${toYE(dataset.fullPotentialV[k]).toFixed(1)}`);
    }
    return pts.join(' ');
  }, [tScaled, dataset.fullPotentialV, xMin, xMax, eMin, eMax, plotW, plotH]);

  const iPath = useMemo(() => {
    const pts: string[] = [];
    for (let k = 0; k < tScaled.length; k += 1) {
      pts.push(`${k === 0 ? 'M' : 'L'}${toX(tScaled[k]).toFixed(1)},${toYI(iMa[k]).toFixed(1)}`);
    }
    return pts.join(' ');
  }, [tScaled, iMa, xMin, xMax, iMin, iMax, plotW, plotH]);

  return (
    <div ref={wrapRef} className="ecm-chart-card" style={CARD_STYLE}>
      <div className="ecm-chart-card__head" style={HEAD_STYLE}>
        <h3 style={TITLE_STYLE}>恒电位滴定阶梯与电流响应曲线</h3>
        <div className="ecm-row-gap" style={READOUT_STYLE}>
          <span>{dataset.steps.length} 个阶跃</span>
          <span>点击阶跃带切换单步诊断</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="ecm-svg"
        role="img"
        aria-label="PITT potential staircase and current transient"
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={dualPad.l} y={dualPad.t} width={plotW} height={plotH} />
          </clipPath>
        </defs>
        <rect x={0} y={0} width={width} height={height} fill="var(--ecm-plot-frame)" />
        <rect x={dualPad.l} y={dualPad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />

        {xTicks.map((t) => (
          <g key={`tx-${t}`}>
            <line x1={toX(t)} x2={toX(t)} y1={dualPad.t} y2={dualPad.t + plotH} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
            <text x={toX(t)} y={dualPad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">
              {fmtSci(t, 4)}
            </text>
          </g>
        ))}
        {eTicks.map((ev) => (
          <g key={`ey-${ev}`}>
            <line x1={dualPad.l} x2={dualPad.l + plotW} y1={toYE(ev)} y2={toYE(ev)} stroke="var(--ecm-plot-grid)" strokeWidth={1} />
            <text x={dualPad.l - 8} y={toYE(ev) + 4} textAnchor="end" className="ecm-axis-tick">
              {ev.toFixed(2)}
            </text>
          </g>
        ))}
        {iTicks.map((iv) => (
          <text key={`iy-${iv}`} x={dualPad.l + plotW + 8} y={toYI(iv) + 4} textAnchor="start" className="ecm-axis-tick">
            {fmtSci(iv, 3)}
          </text>
        ))}

        <g clipPath={`url(#${clipId})`}>
          {dataset.steps.map((st) => {
            const x0 = toX(st.stepStartTimeS * tScale);
            const x1 = toX((st.stepStartTimeS + st.stepDurationS) * tScale);
            const active = st.stepNumber === selectedStepNumber;
            return (
              <rect
                key={st.stepNumber}
                x={Math.min(x0, x1)}
                y={dualPad.t}
                width={Math.max(4, Math.abs(x1 - x0))}
                height={plotH}
                fill={active ? 'var(--ecm-accent-soft)' : 'transparent'}
                stroke={active ? 'var(--ecm-accent)' : 'transparent'}
                strokeWidth={active ? 1 : 0}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelectStep(st.stepNumber)}
              />
            );
          })}
          {iPath && (
            <path d={iPath} fill="none" stroke={SERIES_PALETTE[1]} strokeWidth={1.5} opacity={0.88} pointerEvents="none" />
          )}
          {ePath && (
            <path d={ePath} fill="none" stroke={SERIES_PALETTE[0]} strokeWidth={2} pointerEvents="none" />
          )}
        </g>

        <rect x={dualPad.l} y={dualPad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth={1.25} />
        <text x={dualPad.l + plotW / 2} y={height - 8} textAnchor="middle" className="ecm-axis-label">
          {tUnitLabel}
        </text>
        <text
          x={16}
          y={dualPad.t + plotH / 2}
          textAnchor="middle"
          transform={`rotate(-90 16 ${dualPad.t + plotH / 2})`}
          className="ecm-axis-label"
        >
          Potential E (V)
        </text>
        <text
          x={width - 12}
          y={dualPad.t + plotH / 2}
          textAnchor="middle"
          transform={`rotate(90 ${width - 12} ${dualPad.t + plotH / 2})`}
          className="ecm-axis-label"
        >
          Current I (mA)
        </text>
      </svg>
    </div>
  );
}

export function PittCottrellChart({ step }: { step: PittStepAnalysisResult }) {
  const [wrapRef, width] = usePlotWidth(540);
  const height = 276;

  const { logTau, yMaSqrtS, inWin } = useMemo(() => {
    const d = step.diagnostics;
    const xs: number[] = [];
    const ys: number[] = [];
    const ws: boolean[] = [];
    const stride = d.tauS.length > 600 ? Math.ceil(d.tauS.length / 600) : 1;
    for (let i = 0; i < d.tauS.length; i += stride) {
      if (d.tauS[i] > 0 && Number.isFinite(d.iSqrtTau[i])) {
        xs.push(Math.log10(d.tauS[i]));
        ys.push(d.iSqrtTau[i] * 1e3);
        ws.push(d.inShortWindow[i]);
      }
    }
    return { logTau: xs, yMaSqrtS: ys, inWin: ws };
  }, [step]);

  const [xMin, xMax] = useMemo(() => paddedBounds(logTau, -0.5, 3.5, 0.06), [logTau]);
  const [yMin, yMax] = useMemo(() => paddedBounds(yMaSqrtS, 0, 1, 0.12), [yMaSqrtS]);

  const plotW = Math.max(120, width - PAD.l - PAD.r);
  const plotH = Math.max(120, height - PAD.t - PAD.b);
  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const curvePath = useMemo(() => {
    const p: string[] = [];
    for (let i = 0; i < logTau.length; i += 1) {
      p.push(`${i === 0 ? 'M' : 'L'}${toX(logTau[i]).toFixed(1)},${toY(yMaSqrtS[i]).toFixed(1)}`);
    }
    return p.join(' ');
  }, [logTau, yMaSqrtS, xMin, xMax, yMin, yMax, plotW, plotH]);

  const mMa = step.shortTime.cottrellSlopeM !== null ? step.shortTime.cottrellSlopeM * 1e3 : null;
  const winX0 =
    step.shortTime.tauMinS !== null && step.shortTime.tauMinS > 0
      ? toX(Math.log10(step.shortTime.tauMinS))
      : null;
  const winX1 =
    step.shortTime.tauMaxS !== null && step.shortTime.tauMaxS > 0
      ? toX(Math.log10(step.shortTime.tauMaxS))
      : null;

  return (
    <div ref={wrapRef} className="ecm-chart-card" style={CARD_STYLE}>
      <div className="ecm-chart-card__head" style={HEAD_STYLE}>
        <h3 style={TITLE_STYLE}>Step #{step.stepNumber} 短时 Cottrell 平台 (|I_F|·τ^½)</h3>
        <QcBadge status={step.shortTime.qcStatus} />
      </div>

      <div className="ecm-row-gap" style={READOUT_STYLE}>
        <span>M = {mMa !== null ? `${formatCompactNumber(mMa, 4)} mA·s^½` : '—'}</span>
        <span>
          D_short ={' '}
          {step.dShortCm2PerS !== null ? `${step.dShortCm2PerS.toExponential(3)} cm²/s` : '—'}
        </span>
        <span>
          θ_max = {step.shortTime.thetaMaxShort !== null ? step.shortTime.thetaMaxShort.toFixed(4) : '—'}
        </span>
      </div>

      <ScientificSvgFrame
        width={width}
        height={height}
        xMin={xMin}
        xMax={xMax}
        yMin={yMin}
        yMax={yMax}
        xLabel="log₁₀(τ / s)"
        yLabel="|I_F(τ)|·τ^(1/2) (mA·s^(1/2))"
      >
        {winX0 !== null && winX1 !== null && (
          <rect
            x={Math.min(winX0, winX1)}
            y={PAD.t}
            width={Math.max(2, Math.abs(winX1 - winX0))}
            height={plotH}
            fill="var(--ecm-accent-soft)"
          />
        )}
        {curvePath && (
          <path d={curvePath} fill="none" stroke="var(--ecm-muted)" strokeWidth={1.5} opacity={0.75} />
        )}
        {logTau.map((lx, idx) =>
          inWin[idx] ? (
            <circle
              key={idx}
              cx={toX(lx)}
              cy={toY(yMaSqrtS[idx])}
              r={3}
              fill="var(--ecm-accent)"
            />
          ) : null,
        )}
        {mMa !== null && winX0 !== null && winX1 !== null && (
          <line
            x1={PAD.l}
            x2={PAD.l + plotW}
            y1={toY(mMa)}
            y2={toY(mMa)}
            stroke="var(--ecm-coral)"
            strokeWidth={1.75}
            strokeDasharray="6 4"
          />
        )}
      </ScientificSvgFrame>
    </div>
  );
}

export function PittEigenmodeChart({ step }: { step: PittStepAnalysisResult }) {
  const [wrapRef, width] = usePlotWidth(540);
  const height = 276;

  const { tauPts, lnIPts, inWin } = useMemo(() => {
    const d = step.diagnostics;
    const xs: number[] = [];
    const ys: number[] = [];
    const ws: boolean[] = [];
    const stride = d.tauS.length > 600 ? Math.ceil(d.tauS.length / 600) : 1;
    for (let i = 0; i < d.tauS.length; i += stride) {
      const lnVal = d.lnAbsFaradaicCurrent[i];
      if (lnVal !== null && Number.isFinite(lnVal)) {
        xs.push(d.tauS[i]);
        ys.push(lnVal);
        ws.push(d.inLongWindow[i]);
      }
    }
    return { tauPts: xs, lnIPts: ys, inWin: ws };
  }, [step]);

  const [xMin, xMax] = useMemo(() => paddedBounds(tauPts, 0, 100, 0.05), [tauPts]);
  const [yMin, yMax] = useMemo(() => paddedBounds(lnIPts, -14, -4, 0.08), [lnIPts]);

  const plotW = Math.max(120, width - PAD.l - PAD.r);
  const plotH = Math.max(120, height - PAD.t - PAD.b);
  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const curvePath = useMemo(() => {
    const p: string[] = [];
    for (let i = 0; i < tauPts.length; i += 1) {
      p.push(`${i === 0 ? 'M' : 'L'}${toX(tauPts[i]).toFixed(1)},${toY(lnIPts[i]).toFixed(1)}`);
    }
    return p.join(' ');
  }, [tauPts, lnIPts, xMin, xMax, yMin, yMax, plotW, plotH]);

  const lt = step.longTime;
  const hasValidFitLine =
    lt.qcStatus !== 'rejected' &&
    lt.slopeMPerS !== null &&
    lt.interceptB0 !== null &&
    lt.tauMinS !== null &&
    lt.tauMaxS !== null;

  return (
    <div ref={wrapRef} className="ecm-chart-card" style={CARD_STYLE}>
      <div className="ecm-chart-card__head" style={HEAD_STYLE}>
        <h3 style={TITLE_STYLE}>Step #{step.stepNumber} 长时第一本征模拟合 (ln|I_F|–τ)</h3>
        <QcBadge status={lt.qcStatus} />
      </div>

      <div className="ecm-row-gap" style={READOUT_STYLE}>
        <span>
          m = {lt.slopeMPerS !== null ? `${lt.slopeMPerS.toExponential(3)} s⁻¹` : '—'}
        </span>
        <span>R² = {lt.rSquared !== null ? lt.rSquared.toFixed(4) : '—'}</span>
        <span>
          D_long ={' '}
          {step.dLongCm2PerS !== null ? `${step.dLongCm2PerS.toExponential(3)} cm²/s` : '已拒算'}
        </span>
      </div>

      <ScientificSvgFrame
        width={width}
        height={height}
        xMin={xMin}
        xMax={xMax}
        yMin={yMin}
        yMax={yMax}
        xLabel="Step Elapsed Time τ (s)"
        yLabel="ln |I_F(τ) / A|"
      >
        {hasValidFitLine && (
          <rect
            x={toX(lt.tauMinS!)}
            y={PAD.t}
            width={Math.max(2, toX(lt.tauMaxS!) - toX(lt.tauMinS!))}
            height={plotH}
            fill="var(--ecm-accent-soft)"
          />
        )}
        {curvePath && (
          <path d={curvePath} fill="none" stroke="var(--ecm-muted)" strokeWidth={1.5} opacity={0.75} />
        )}
        {tauPts.map((tx, idx) =>
          inWin[idx] ? (
            <circle key={idx} cx={toX(tx)} cy={toY(lnIPts[idx])} r={3} fill="var(--ecm-accent)" />
          ) : null,
        )}
        {hasValidFitLine && (
          <line
            x1={toX(lt.tauMinS!)}
            x2={toX(lt.tauMaxS!)}
            y1={toY(lt.interceptB0! + lt.slopeMPerS! * lt.tauMinS!)}
            y2={toY(lt.interceptB0! + lt.slopeMPerS! * lt.tauMaxS!)}
            stroke="var(--ecm-coral)"
            strokeWidth={2}
          />
        )}
      </ScientificSvgFrame>
    </div>
  );
}

export function PittDiffusivityProfileChart({
  steps,
  selectedStepNumber,
  onSelectStep,
}: {
  steps: readonly PittStepAnalysisResult[];
  selectedStepNumber: number;
  onSelectStep: (stepNumber: number) => void;
}) {
  const [wrapRef, width] = usePlotWidth(640);
  const height = 272;

  const { shortPts, longPts, allE, allLogD } = useMemo(() => {
    const sp: Array<{ stepNumber: number; eV: number; logD: number }> = [];
    const lp: Array<{ stepNumber: number; eV: number; logD: number }> = [];
    const es: number[] = [];
    const lds: number[] = [];

    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      es.push(s.equilibriumPotentialV);
      if (s.dShortCm2PerS !== null && s.dShortCm2PerS > 0 && s.shortTime.qcStatus !== 'rejected') {
        const ld = Math.log10(s.dShortCm2PerS);
        sp.push({ stepNumber: s.stepNumber, eV: s.equilibriumPotentialV, logD: ld });
        lds.push(ld);
      }
      if (s.dLongCm2PerS !== null && s.dLongCm2PerS > 0 && s.longTime.qcStatus !== 'rejected') {
        const ld = Math.log10(s.dLongCm2PerS);
        lp.push({ stepNumber: s.stepNumber, eV: s.equilibriumPotentialV, logD: ld });
        lds.push(ld);
      }
    }
    return { shortPts: sp, longPts: lp, allE: es, allLogD: lds };
  }, [steps]);

  const [xMin, xMax] = useMemo(() => paddedBounds(allE, 3.5, 4.2, 0.08), [allE]);
  const [yMin, yMax] = useMemo(() => paddedBounds(allLogD, -12, -8, 0.14), [allLogD]);

  const plotW = Math.max(120, width - PAD.l - PAD.r);
  const plotH = Math.max(120, height - PAD.t - PAD.b);
  const toX = (v: number) => PAD.l + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  const toY = (v: number) => PAD.t + (1 - (v - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;

  const shortPath = useMemo(
    () =>
      shortPts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p.eV).toFixed(1)},${toY(p.logD).toFixed(1)}`)
        .join(' '),
    [shortPts, xMin, xMax, yMin, yMax, plotW, plotH],
  );
  const longPath = useMemo(
    () =>
      longPts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p.eV).toFixed(1)},${toY(p.logD).toFixed(1)}`)
        .join(' '),
    [longPts, xMin, xMax, yMin, yMax, plotW, plotH],
  );

  return (
    <div ref={wrapRef} className="ecm-chart-card" style={CARD_STYLE}>
      <div className="ecm-chart-card__head" style={HEAD_STYLE}>
        <h3 style={TITLE_STYLE}>随电位演变的化学扩散系数 D_short(E) 与 D_long(E)</h3>
        <div className="ecm-row-gap" style={READOUT_STYLE}>
          <span style={{ color: SERIES_PALETTE[0] }}>● D_short (Cottrell)</span>
          <span style={{ color: SERIES_PALETTE[1] }}>■ D_long (Eigenmode)</span>
        </div>
      </div>

      <ScientificSvgFrame
        width={width}
        height={height}
        xMin={xMin}
        xMax={xMax}
        yMin={yMin}
        yMax={yMax}
        xLabel="Equilibrium / Target Potential E (V)"
        yLabel="log₁₀(D / cm²·s⁻¹)"
      >
        {shortPath && (
          <path d={shortPath} fill="none" stroke={SERIES_PALETTE[0]} strokeWidth={1.75} />
        )}
        {longPath && (
          <path
            d={longPath}
            fill="none"
            stroke={SERIES_PALETTE[1]}
            strokeWidth={1.75}
            strokeDasharray="5 3"
          />
        )}
        {shortPts.map((pt) => {
          const active = pt.stepNumber === selectedStepNumber;
          return (
            <circle
              key={`s-${pt.stepNumber}`}
              cx={toX(pt.eV)}
              cy={toY(pt.logD)}
              r={active ? 6 : 4}
              fill={SERIES_PALETTE[0]}
              stroke="var(--ecm-surface-card)"
              strokeWidth={1.5}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelectStep(pt.stepNumber)}
            />
          );
        })}
        {longPts.map((pt) => {
          const active = pt.stepNumber === selectedStepNumber;
          const sz = active ? 10 : 7;
          const cx = toX(pt.eV);
          const cy = toY(pt.logD);
          return (
            <rect
              key={`l-${pt.stepNumber}`}
              x={cx - sz / 2}
              y={cy - sz / 2}
              width={sz}
              height={sz}
              fill={SERIES_PALETTE[1]}
              stroke="var(--ecm-surface-card)"
              strokeWidth={1.5}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelectStep(pt.stepNumber)}
            />
          );
        })}
      </ScientificSvgFrame>
    </div>
  );
}
