import { useMemo, useRef, useState } from 'react';
import { arrayMinMax } from '../../eis/arrayBounds';
import type { NativeDrtResult } from '../../eis/types';
import { fmtSci, niceTicks } from './plotAxis';

const DRT_LIGHT_PALETTE = [
  '#0284C7',
  '#EF4444',
  '#059669',
  '#D97706',
  '#8B5CF6',
  '#DB2777',
  '#0D9488',
  '#6366F1',
];

export function NativeDrtChart({
  results,
  title,
  subtitle,
}: {
  results: NativeDrtResult[];
  title?: string;
  subtitle?: string;
}) {
  const [hoverLogTau, setHoverLogTau] = useState<number | null>(null);
  if (results.length === 0) return null;

  const W = 720;
  const H = 316;
  const pad = { l: 64, r: 22, t: 18, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const xs = results.flatMap((r) => r.log10_tau);
  const ys = results.flatMap((r) => r.gamma_ohm);
  const [minX, maxX] = arrayMinMax(xs, -6, 2);
  const minY = 0;
  const [, rawMaxY] = arrayMinMax(ys, 0, 0.1);
  const maxY = Math.max(rawMaxY, 0.1) * 1.12;

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;
  const fromX = (px: number) => minX + ((px - pad.l) / plotW) * (maxX - minX);

  const xTicks = niceTicks(minX, maxX, 7);
  const yTicks = niceTicks(minY, maxY, 5);

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * W;
    if (sx < pad.l || sx > pad.l + plotW) {
      setHoverLogTau(null);
      return;
    }
    setHoverLogTau(fromX(sx));
  };

  const sampleAtLogTau = (res: NativeDrtResult, lt: number): number | null => {
    if (res.log10_tau.length === 0) return null;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < res.log10_tau.length; i += 1) {
      const d = Math.abs(res.log10_tau[i] - lt);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return res.gamma_ohm[bestIdx] ?? null;
  };

  return (
    <div className="ecm-chart-card">
      <div className="ecm-chart-card__head">
        <div>
          <strong>{title || '弛豫时间分布曲线 γ(ln τ)'}</strong>
          <span>{subtitle || '高对比弛豫时间谱 · 悬停查看特征弛豫时间 τ 与等效频率 f'}</span>
        </div>
      </div>

      <div className="ecm-overlay-legend">
        {results.map((res, rIdx) => {
          const color = DRT_LIGHT_PALETTE[rIdx % DRT_LIGHT_PALETTE.length];
          return (
            <span key={`${res.file_label}-${rIdx}`} className="ecm-legend-chip">
              <i style={{ background: color }} />
              {res.file_label}
              {Number.isFinite(res.lambda_used) && res.lambda_used > 0
                ? ` (λ=${res.lambda_used.toExponential(1)})`
                : ''}
            </span>
          );
        })}
      </div>

      <div className="ecm-svg-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label="DRT relaxation time distribution plot"
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverLogTau(null)}
        >
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          {xTicks.map((t) => (
            <g key={`dx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={toX(t)} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={`dy-${t}`}>
              <line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" />
              <line x1={pad.l - 4} y1={toY(t)} x2={pad.l} y2={toY(t)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={pad.l - 8} y={toY(t) + 3.5} textAnchor="end" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 4)}
              </text>
            </g>
          ))}
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={pad.l + plotW / 2} y={H - 5} textAnchor="middle" className="ecm-axis-label ecm-axis-label--light">
            log₁₀(τ / s)
          </text>
          <text
            x={15}
            y={pad.t + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 15 ${pad.t + plotH / 2})`}
            className="ecm-axis-label ecm-axis-label--light"
          >
            γ(ln τ) / Ω
          </text>

          {hoverLogTau !== null && (
            <line
              x1={toX(hoverLogTau)}
              y1={pad.t}
              x2={toX(hoverLogTau)}
              y2={pad.t + plotH}
              stroke="var(--ecm-plot-sublabel)"
              strokeOpacity="0.6"
              strokeDasharray="3 2"
            />
          )}

          {results.map((res, rIdx) => {
            const color = DRT_LIGHT_PALETTE[rIdx % DRT_LIGHT_PALETTE.length];
            const d = res.log10_tau
              .map((lt, i) => `${i === 0 ? 'M' : 'L'}${toX(lt).toFixed(2)},${toY(res.gamma_ohm[i]).toFixed(2)}`)
              .join(' ');
            return (
              <g key={`${res.file_label}-${rIdx}`}>
                <path d={d} fill="none" stroke={color} strokeWidth="2.3" />
                {res.peaks.map((pk, pIdx) => (
                  <g key={pIdx}>
                    <circle
                      cx={toX(pk.log10_tau)}
                      cy={toY(pk.gamma_peak_ohm)}
                      r={4.5}
                      fill={color}
                      stroke="var(--ecm-plot-marker-bg)"
                      strokeWidth="1.5"
                    >
                      <title>{`${res.file_label} 峰${pIdx + 1}: τ=${fmtSci(pk.tau_s, 3)} s (${fmtSci(pk.characteristic_freq_hz, 3)} Hz), R=${fmtSci(pk.area_r_ohm, 4)} Ω`}</title>
                    </circle>
                    {results.length <= 3 && (
                      <text
                        x={toX(pk.log10_tau)}
                        y={Math.max(pad.t + 12, toY(pk.gamma_peak_ohm) - 8)}
                        textAnchor="middle"
                        fontFamily="var(--ecm-font-plot)"
                        fontSize="10"
                        fontWeight="600"
                        fill={color}
                      >
                        {fmtSci(pk.characteristic_freq_hz, 2)} Hz
                      </text>
                    )}
                  </g>
                ))}
              </g>
            );
          })}
        </svg>

        {hoverLogTau !== null ? (
          <div className="ecm-hover-readout">
            <span>log₁₀τ = {hoverLogTau.toFixed(2)}</span>
            <span>τ = {fmtSci(Math.pow(10, hoverLogTau), 3)} s</span>
            <span>f ≈ {fmtSci(1 / (2 * Math.PI * Math.pow(10, hoverLogTau)), 3)} Hz</span>
            {results.slice(0, 4).map((res, idx) => {
              const g = sampleAtLogTau(res, hoverLogTau);
              return g !== null ? (
                <span key={idx}>
                  {res.file_label.slice(0, 12)}: {fmtSci(g, 3)} Ω
                </span>
              ) : null;
            })}
          </div>
        ) : (
          <div className="ecm-hover-readout is-idle">
            <span>沿弛豫分布曲线移动指针查看 τ、等效特征频率 f 与 γ(ln τ) 幅值</span>
          </div>
        )}
      </div>
    </div>
  );
}

