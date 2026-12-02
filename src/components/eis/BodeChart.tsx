import { useMemo, useState } from 'react';
import { arrayMinMax } from '../../eis/arrayBounds';
import type { FitOutcome, SpectrumData } from '../../eis/types';
import { fmtSci, niceTicks } from './plotAxis';

export function BodeChart({
  spectrum,
  fit,
  mode,
  selectedPointIdx,
  onSelectPoint,
}: {
  spectrum: SpectrumData;
  fit: FitOutcome | null;
  mode: 'magnitude' | 'phase';
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
}) {
  const [hoverSpecIdx, setHoverSpecIdx] = useState<number | null>(null);

  const W = 380;
  const H = 216;
  const pad = { l: 58, r: 16, t: 16, b: 38 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const { ptsExp, ptsFit, minX, maxX, minY, maxY } = useMemo(() => {
    const exp: Array<{ lx: number; y: number; specIdx: number; freq: number; rawVal: number }> = [];
    for (let i = 0; i < spectrum.freq_hz.length; i++) {
      const f = spectrum.freq_hz[i];
      if (!Number.isFinite(f) || f <= 0) continue;
      const lx = Math.log10(f);
      const rawVal = mode === 'magnitude' ? spectrum.z_mod_ohm[i] : -spectrum.phase_deg[i];
      const y = mode === 'magnitude' ? Math.log10(Math.max(rawVal, 1e-9)) : rawVal;
      if (Number.isFinite(y)) exp.push({ lx, y, specIdx: i, freq: f, rawVal });
    }
    const fp: Array<[number, number]> = [];
    if (fit?.predicted_real_ohm && fit?.predicted_imag_ohm) {
      for (let i = 0; i < spectrum.freq_hz.length; i++) {
        const f = spectrum.freq_hz[i];
        const re = fit.predicted_real_ohm[i];
        const im = fit.predicted_imag_ohm[i];
        if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(re) || !Number.isFinite(im)) continue;
        const lx = Math.log10(f);
        const y =
          mode === 'magnitude'
            ? Math.log10(Math.max(Math.hypot(re, im), 1e-9))
            : -(Math.atan2(im, re) * 180) / Math.PI;
        if (Number.isFinite(y)) fp.push([lx, y]);
      }
    }
    const allX = [...exp.map((p) => p.lx), ...fp.map((p) => p[0])];
    const allY = [...exp.map((p) => p.y), ...fp.map((p) => p[1])];
    const [x0, x1] = allX.length ? arrayMinMax(allX, -2, 5) : [-2, 5];
    let [y0, y1] = allY.length ? arrayMinMax(allY, 0, 1) : [0, 1];
    const padY = Math.max((y1 - y0) * 0.1, 0.2);
    y0 -= padY;
    y1 += padY;
    return { ptsExp: exp, ptsFit: fp, minX: x0, maxX: x1, minY: y0, maxY: y1 };
  }, [spectrum, fit, mode]);

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;

  const xTicks = useMemo(() => niceTicks(minX, maxX, 5), [minX, maxX]);
  const yTicks = useMemo(() => niceTicks(minY, maxY, 4), [minY, maxY]);

  const fitD = ptsFit
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p[0]).toFixed(2)},${toY(p[1]).toFixed(2)}`)
    .join(' ');

  const activeSpecIdx = hoverSpecIdx !== null ? hoverSpecIdx : selectedPointIdx ?? null;
  const activePoint =
    activeSpecIdx !== null ? ptsExp.find((p) => p.specIdx === activeSpecIdx) ?? null : null;

  return (
    <div className="ecm-chart-card ecm-chart-card--compact">
      <div className="ecm-chart-card__head">
        <div>
          <strong>{mode === 'magnitude' ? 'Bode 模值图' : 'Bode 相频图'}</strong>
          <span>{mode === 'magnitude' ? '|Z| (Ω) vs log₁₀f' : '−Phase (°) vs log₁₀f'}</span>
        </div>
      </div>
      <div className="ecm-svg-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label={mode === 'magnitude' ? 'Bode magnitude plot' : 'Bode phase plot'}
        >
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          {xTicks.map((t) => (
            <g key={`bx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={toX(t)} y={pad.t + plotH + 15} textAnchor="middle" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={`by-${t}`}>
              <line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" />
              <line x1={pad.l - 4} y1={toY(t)} x2={pad.l} y2={toY(t)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={pad.l - 8} y={toY(t) + 3.5} textAnchor="end" className="ecm-axis-tick ecm-axis-tick--light">
                {mode === 'magnitude' ? fmtSci(Math.pow(10, t), 3) : fmtSci(t, 3)}
              </text>
            </g>
          ))}
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={pad.l + plotW / 2} y={H - 4} textAnchor="middle" className="ecm-axis-label ecm-axis-label--light">
            log₁₀(f / Hz)
          </text>
          {activePoint && (
            <line
              x1={toX(activePoint.lx)}
              y1={pad.t}
              x2={toX(activePoint.lx)}
              y2={pad.t + plotH}
              stroke="#0EA5E9"
              strokeWidth="1.1"
              strokeDasharray="3 2"
              strokeOpacity="0.65"
            />
          )}
          {fitD && <path d={fitD} fill="none" stroke="#EF4444" strokeWidth="2.1" />}
          {ptsExp.map((p) => {
            const isSel = selectedPointIdx === p.specIdx;
            const isHov = hoverSpecIdx === p.specIdx;
            return (
              <circle
                key={p.specIdx}
                cx={toX(p.lx)}
                cy={toY(p.y)}
                r={isSel ? 4.4 : isHov ? 3.8 : 2.6}
                fill={isSel || isHov ? '#0EA5E9' : '#0891B2'}
                stroke={isSel || isHov ? 'var(--ecm-plot-marker-bg)' : 'none'}
                strokeWidth={1.2}
                style={{ cursor: onSelectPoint ? 'pointer' : 'default' }}
                onMouseEnter={() => setHoverSpecIdx(p.specIdx)}
                onMouseLeave={() => setHoverSpecIdx(null)}
                onClick={() => onSelectPoint?.(isSel ? null : p.specIdx)}
              />
            );
          })}
        </svg>
        {activePoint ? (
          <div className="ecm-hover-readout">
            <span>#{activePoint.specIdx + 1}</span>
            <span>f = {fmtSci(activePoint.freq, 4)} Hz</span>
            <span>
              {mode === 'magnitude'
                ? `|Z| = ${fmtSci(activePoint.rawVal, 4)} Ω`
                : `−Phase = ${fmtSci(activePoint.rawVal, 3)}°`}
            </span>
          </div>
        ) : (
          <div className="ecm-hover-readout is-idle">
            <span>悬停或点击频点与 Nyquist 图联动定位</span>
          </div>
        )}
      </div>
    </div>
  );
}
