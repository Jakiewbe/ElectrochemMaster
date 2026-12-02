import { useMemo, useState } from 'react';
import { arrayMinMax } from '../../eis/arrayBounds';
import type { FitOutcome, LinKkResult, SpectrumData } from '../../eis/types';
import { fmtSci, niceTicks } from './plotAxis';

export function ResidualChart({
  spectrum,
  fit,
  linKk,
  activeMask,
  selectedPointIdx,
  onSelectPoint,
}: {
  spectrum: SpectrumData;
  fit: FitOutcome | null;
  linKk?: LinKkResult | null;
  activeMask?: readonly boolean[];
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
}) {
  const [hoverSampleIdx, setHoverSampleIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    if (linKk) {
      const specIndices = linKk.freq_hz.map((f) => {
        if (!Number.isFinite(f) || f <= 0 || spectrum.freq_hz.length === 0) return -1;
        const targetLog = Math.log10(f);
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let j = 0; j < spectrum.freq_hz.length; j += 1) {
          const fj = spectrum.freq_hz[j];
          if (!Number.isFinite(fj) || fj <= 0) continue;
          const d = Math.abs(Math.log10(fj) - targetLog);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        return bestIdx;
      });
      return {
        title: 'Lin-KK 稳健性残差分布 (±1% 阈值带)',
        xs: linKk.freq_hz.map((f) => Math.log10(Math.max(f, 1e-9))),
        freqs: linKk.freq_hz,
        rePct: linKk.residual_real_pct,
        imPct: linKk.residual_imag_pct,
        specIndices,
      };
    }
    if (!fit?.predicted_real_ohm || !fit?.predicted_imag_ohm) return null;
    const xs: number[] = [];
    const freqs: number[] = [];
    const rePct: number[] = [];
    const imPct: number[] = [];
    const specIndices: number[] = [];
    for (let i = 0; i < spectrum.freq_hz.length; i++) {
      if (activeMask && activeMask[i] === false) continue;
      const f = spectrum.freq_hz[i];
      const mag = Math.max(spectrum.z_mod_ohm[i], 1e-6);
      const pr = fit.predicted_real_ohm[i];
      const pi = fit.predicted_imag_ohm[i];
      if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(pr) || !Number.isFinite(pi)) continue;
      xs.push(Math.log10(f));
      freqs.push(f);
      // Unified residual convention: (exp - fit) / |Z| * 100% for both Z' and Z''
      rePct.push(((spectrum.z_real_ohm[i] - pr) / mag) * 100);
      imPct.push(((spectrum.z_imag_ohm[i] - pi) / mag) * 100);
      specIndices.push(i);
    }
    return {
      title: '电路拟合相对残差 (Z_exp − Z_fit) / |Z| (%)',
      xs,
      freqs,
      rePct,
      imPct,
      specIndices,
    };
  }, [spectrum, fit, linKk, activeMask]);

  if (!series || series.xs.length === 0) return null;

  const W = 640;
  const H = 176;
  const pad = { l: 58, r: 16, t: 16, b: 36 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const [minX, maxX] = arrayMinMax(series.xs, -2, 5);
  let maxAbs = 1.5;
  for (let i = 0; i < series.rePct.length; i += 1) {
    const ar = Math.abs(series.rePct[i]);
    if (Number.isFinite(ar) && ar > maxAbs) maxAbs = ar;
  }
  for (let i = 0; i < series.imPct.length; i += 1) {
    const ai = Math.abs(series.imPct[i]);
    if (Number.isFinite(ai) && ai > maxAbs) maxAbs = ai;
  }
  const maxAbsY = maxAbs * 1.15;

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y + maxAbsY) / (2 * maxAbsY || 1)) * plotH;
  const xTicks = niceTicks(minX, maxX, 6);

  const pathRe = series.xs
    .map((x, i) => `${i === 0 ? 'M' : 'L'}${toX(x).toFixed(2)},${toY(series.rePct[i]).toFixed(2)}`)
    .join(' ');
  const pathIm = series.xs
    .map((x, i) => `${i === 0 ? 'M' : 'L'}${toX(x).toFixed(2)},${toY(series.imPct[i]).toFixed(2)}`)
    .join(' ');

  const selectedSampleIdx =
    selectedPointIdx !== null && selectedPointIdx !== undefined
      ? series.specIndices.indexOf(selectedPointIdx)
      : -1;
  const activeSampleIdx =
    hoverSampleIdx !== null && hoverSampleIdx >= 0 && hoverSampleIdx < series.xs.length
      ? hoverSampleIdx
      : selectedSampleIdx >= 0
        ? selectedSampleIdx
        : null;

  return (
    <div className="ecm-chart-card ecm-chart-card--compact">
      <div className="ecm-chart-card__head">
        <strong>{series.title}</strong>
        <div className="ecm-chart-card__legend">
          <span className="ecm-legend-dot is-cyan">实部 ΔZ′%</span>
          <span className="ecm-legend-dot is-coral">虚部 ΔZ″%</span>
          {onSelectPoint && <span className="ecm-muted">点击残差点定位主图频点</span>}
        </div>
      </div>
      <div className="ecm-svg-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Relative residuals plot">
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          <rect
            x={pad.l}
            y={toY(1)}
            width={plotW}
            height={Math.max(1, toY(-1) - toY(1))}
            fill="rgba(16, 185, 129, 0.11)"
          />
          {xTicks.map((t) => (
            <g key={`rx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={toX(t)} y={pad.t + plotH + 15} textAnchor="middle" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}
          <line x1={pad.l} y1={toY(0)} x2={pad.l + plotW} y2={toY(0)} stroke="var(--ecm-plot-zero)" strokeDasharray="3 2" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={pad.l - 8} y={toY(maxAbsY * 0.8) + 3.5} textAnchor="end" className="ecm-axis-tick ecm-axis-tick--light">
            +{fmtSci(maxAbsY * 0.8, 2)}%
          </text>
          <text
            x={pad.l - 8}
            y={toY(0) + 3.5}
            textAnchor="end"
            fill="var(--ecm-plot-sublabel)"
            fontFamily="var(--ecm-font-plot)"
            fontSize="11"
            fontWeight="500"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            0%
          </text>
          <text x={pad.l - 8} y={toY(-maxAbsY * 0.8) + 3.5} textAnchor="end" className="ecm-axis-tick ecm-axis-tick--light">
            −{fmtSci(maxAbsY * 0.8, 2)}%
          </text>
          <text x={pad.l + plotW / 2} y={H - 3} textAnchor="middle" className="ecm-axis-label ecm-axis-label--light">
            log₁₀(f / Hz)
          </text>
          <path d={pathRe} fill="none" stroke="#0891B2" strokeWidth="1.6" />
          <path d={pathIm} fill="none" stroke="#EF4444" strokeWidth="1.6" />

          {activeSampleIdx !== null && (
            <line
              x1={toX(series.xs[activeSampleIdx])}
              y1={pad.t}
              x2={toX(series.xs[activeSampleIdx])}
              y2={pad.t + plotH}
              stroke="var(--ecm-plot-sublabel)"
              strokeOpacity="0.6"
              strokeDasharray="3 2"
            />
          )}

          {series.xs.map((x, k) => {
            const cx = toX(x);
            const cyRe = toY(series.rePct[k]);
            const cyIm = toY(series.imPct[k]);
            const specIdx = series.specIndices[k];
            const isSelected = selectedPointIdx !== null && selectedPointIdx !== undefined && specIdx === selectedPointIdx;
            const isHover = hoverSampleIdx === k;
            return (
              <g
                key={k}
                onMouseEnter={() => setHoverSampleIdx(k)}
                onMouseLeave={() => setHoverSampleIdx(null)}
                onClick={() => {
                  if (onSelectPoint && specIdx >= 0) {
                    onSelectPoint(selectedPointIdx === specIdx ? null : specIdx);
                  }
                }}
                style={{ cursor: onSelectPoint && specIdx >= 0 ? 'pointer' : 'default' }}
              >
                <line x1={cx} y1={pad.t} x2={cx} y2={pad.t + plotH} stroke="transparent" strokeWidth={8} />
                <circle
                  cx={cx}
                  cy={cyRe}
                  r={isSelected ? 4.4 : isHover ? 3.8 : 2.3}
                  fill="#0891B2"
                  stroke={isSelected || isHover ? 'var(--ecm-plot-marker-bg)' : 'none'}
                  strokeWidth={1.1}
                />
                <circle
                  cx={cx}
                  cy={cyIm}
                  r={isSelected ? 4.4 : isHover ? 3.8 : 2.3}
                  fill="#EF4444"
                  stroke={isSelected || isHover ? 'var(--ecm-plot-marker-bg)' : 'none'}
                  strokeWidth={1.1}
                />
              </g>
            );
          })}
        </svg>

        {activeSampleIdx !== null ? (
          <div className="ecm-hover-readout">
            <span>
              {series.specIndices[activeSampleIdx] >= 0 ? `#${series.specIndices[activeSampleIdx] + 1}` : '—'}
            </span>
            <span>f = {fmtSci(series.freqs[activeSampleIdx], 4)} Hz</span>
            <span>ΔZ′ = {series.rePct[activeSampleIdx].toFixed(2)}%</span>
            <span>ΔZ″ = {series.imPct[activeSampleIdx].toFixed(2)}%</span>
          </div>
        ) : (
          <div className="ecm-hover-readout is-idle">
            <span>悬停或点击残差点反向定位主图对应频点</span>
          </div>
        )}
      </div>
    </div>
  );
}
