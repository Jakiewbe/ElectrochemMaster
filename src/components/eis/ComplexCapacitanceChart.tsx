import { useMemo, useState } from 'react';
import { arrayMinMax } from '../../eis/arrayBounds';
import type { SpectrumData } from '../../eis/types';
import type {
  ComplexCapacitancePoint,
  ComplexCapacitanceResult,
  WarburgDiffusionResult,
} from '../../science/eisDerived';
import { fmtSci, niceTicks } from './plotAxis';

export type CapacitanceUnitMode = 'F' | 'uF_cm2' | 'mF_g';

export interface WarburgRegressionChartProps {
  spectrum: SpectrumData;
  warburg: WarburgDiffusionResult;
  excludedIndices?: ReadonlySet<number>;
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
}

export function WarburgRegressionChart({
  spectrum,
  warburg,
  excludedIndices,
  selectedPointIdx = null,
  onSelectPoint,
}: WarburgRegressionChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 740;
  const H = 312;
  const pad = { l: 64, r: 24, t: 20, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const { bgPts, winMap, minX, maxX, minY, maxY } = useMemo(() => {
    const winBySpec = new Map<number, (typeof warburg.points)[number]>();
    for (const p of warburg.points) winBySpec.set(p.specIndex, p);

    const bg: Array<{ specIdx: number; freq: number; x: number; zr: number; negZi: number }> = [];
    const nTotal = Math.min(
      spectrum.freq_hz.length,
      spectrum.z_real_ohm.length,
      spectrum.z_imag_ohm.length,
    );
    for (let i = 0; i < nTotal; i += 1) {
      if (excludedIndices?.has(i)) continue;
      const f = spectrum.freq_hz[i];
      const zr = spectrum.z_real_ohm[i];
      const zi = spectrum.z_imag_ohm[i];
      if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(zr) || !Number.isFinite(zi)) continue;
      bg.push({ specIdx: i, freq: f, x: 1 / Math.sqrt(2 * Math.PI * f), zr, negZi: -zi });
    }

    const focusPts = warburg.points.length > 0 ? warburg.points : [];
    const xs =
      focusPts.length > 0 ? focusPts.map((p) => p.invSqrtOmegaS05) : bg.map((p) => p.x);
    const ys =
      focusPts.length > 0
        ? focusPts.flatMap((p) => [
            p.zRealOhm,
            p.negZImagOhm,
            ...(p.fittedZRealOhm !== null ? [p.fittedZRealOhm] : []),
            ...(p.fittedNegZImagOhm !== null ? [p.fittedNegZImagOhm] : []),
          ])
        : bg.flatMap((p) => [p.zr, p.negZi]);

    const [rx0, rx1] = xs.length > 0 ? arrayMinMax(xs, 0, 1) : [0, 1];
    const [ry0, ry1] = ys.length > 0 ? arrayMinMax(ys, 0, 10) : [0, 10];
    const dx = Math.max((rx1 - rx0) * 0.1, 0.02);
    const dy = Math.max((ry1 - ry0) * 0.12, 0.5);
    return {
      bgPts: bg,
      winMap: winBySpec,
      minX: Math.max(0, rx0 - dx),
      maxX: rx1 + dx,
      minY: ry0 - dy,
      maxY: ry1 + dy,
    };
  }, [spectrum, warburg, excludedIndices]);

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;
  const xTicks = useMemo(() => niceTicks(minX, maxX, 6), [minX, maxX]);
  const yTicks = useMemo(() => niceTicks(minY, maxY, 5), [minY, maxY]);

  const lineSpan = useMemo(() => {
    if (warburg.points.length < 2) return null;
    const xStart = warburg.points[0].invSqrtOmegaS05;
    const xEnd = warburg.points[warburg.points.length - 1].invSqrtOmegaS05;
    return { xStart, xEnd };
  }, [warburg.points]);

  const activeIdx = hoverIdx !== null ? hoverIdx : selectedPointIdx;
  const activePt = activeIdx !== null ? bgPts.find((p) => p.specIdx === activeIdx) ?? null : null;

  return (
    <div className="ecm-chart-card">
      <div className="ecm-chart-card__head" style={{ gap: 12, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 16, fontWeight: 600 }}>Warburg 阻抗实虚部双线回归</strong>
        <div className="ecm-row-gap" style={{ gap: 12, fontVariantNumeric: 'tabular-nums' }}>
          <span style={{ fontSize: 12, color: 'var(--ecm-accent)' }}>
            ● Z′ 斜率 σ_real = {warburg.sigmaRealOhmS05 !== null ? fmtSci(warburg.sigmaRealOhmS05, 4) : '—'} Ω·s⁻¹ᐟ²
          </span>
          <span style={{ fontSize: 12, color: 'var(--ecm-coral)' }}>
            ◆ −Z″ 斜率 σ_imag = {warburg.sigmaImagOhmS05 !== null ? fmtSci(warburg.sigmaImagOhmS05, 4) : '—'} Ω·s⁻¹ᐟ²
          </span>
        </div>
      </div>

      <div className="ecm-svg-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Warburg dual-line regression plot">
          <rect x={0} y={0} width={W} height={H} rx={8} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          <defs>
            <clipPath id="ecm-warburg-clip">
              <rect x={pad.l} y={pad.t} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {xTicks.map((t) => (
            <g key={`wx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" />
              <text x={toX(t)} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={`wy-${t}`}>
              <line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" />
              <line x1={pad.l - 4} y1={toY(t)} x2={pad.l} y2={toY(t)} stroke="var(--ecm-plot-axis)" />
              <text x={pad.l - 8} y={toY(t) + 4} textAnchor="end" className="ecm-axis-tick">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}

          <g clipPath="url(#ecm-warburg-clip)">
            {bgPts
              .filter((p) => !winMap.has(p.specIdx))
              .map((p) => (
                <g key={`bg-${p.specIdx}`} opacity={0.28}>
                  <circle cx={toX(p.x)} cy={toY(p.zr)} r={2.4} fill="var(--ecm-plot-tick)" />
                  <circle cx={toX(p.x)} cy={toY(p.negZi)} r={2.4} fill="var(--ecm-plot-sublabel)" />
                </g>
              ))}

            {lineSpan && warburg.interceptRealOhm !== null && warburg.sigmaRealOhmS05 !== null && (
              <line
                x1={toX(lineSpan.xStart)}
                y1={toY(warburg.interceptRealOhm + warburg.sigmaRealOhmS05 * lineSpan.xStart)}
                x2={toX(lineSpan.xEnd)}
                y2={toY(warburg.interceptRealOhm + warburg.sigmaRealOhmS05 * lineSpan.xEnd)}
                stroke="var(--ecm-accent)"
                strokeWidth={2}
              />
            )}
            {lineSpan && warburg.interceptImagOhm !== null && warburg.sigmaImagOhmS05 !== null && (
              <line
                x1={toX(lineSpan.xStart)}
                y1={toY(warburg.interceptImagOhm + warburg.sigmaImagOhmS05 * lineSpan.xStart)}
                x2={toX(lineSpan.xEnd)}
                y2={toY(warburg.interceptImagOhm + warburg.sigmaImagOhmS05 * lineSpan.xEnd)}
                stroke="var(--ecm-coral)"
                strokeWidth={2}
                strokeDasharray="6 4"
              />
            )}

            {warburg.points.map((p) => {
              const active = activeIdx === p.specIndex;
              const cx = toX(p.invSqrtOmegaS05);
              const cyR = toY(p.zRealOhm);
              const cyI = toY(p.negZImagOhm);
              return (
                <g
                  key={`win-${p.specIndex}`}
                  style={{ cursor: onSelectPoint ? 'pointer' : 'default' }}
                  onMouseEnter={() => setHoverIdx(p.specIndex)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onClick={() => onSelectPoint?.(selectedPointIdx === p.specIndex ? null : p.specIndex)}
                >
                  {active && (
                    <line x1={cx} y1={pad.t} x2={cx} y2={pad.t + plotH} stroke="var(--ecm-plot-crosshair)" strokeDasharray="3 3" />
                  )}
                  <circle cx={cx} cy={cyR} r={active ? 5 : 3.6} fill="var(--ecm-accent)" stroke="var(--ecm-plot-marker-bg)" strokeWidth={1.2} />
                  <rect
                    x={cx - (active ? 4.2 : 3.1)} y={cyI - (active ? 4.2 : 3.1)}
                    width={active ? 8.4 : 6.2} height={active ? 8.4 : 6.2}
                    transform={`rotate(45 ${cx} ${cyI})`} fill="var(--ecm-coral)" stroke="var(--ecm-plot-marker-bg)" strokeWidth={1.2}
                  />
                </g>
              );
            })}
          </g>

          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth={1.25} />
          <text x={pad.l + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">ω⁻¹ᐟ² / s¹ᐟ²</text>
          <text x={16} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(-90 16 ${pad.t + plotH / 2})`} className="ecm-axis-label">
            Z′, −Z″ / Ω
          </text>
        </svg>

        <div className={`ecm-hover-readout ${activePt ? '' : 'is-idle'}`} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {activePt ? (
            <>
              <span>#{activePt.specIdx + 1}</span>
              <span>f = {fmtSci(activePt.freq, 4)} Hz</span>
              <span>ω⁻¹ᐟ² = {fmtSci(activePt.x, 4)} s¹ᐟ²</span>
              <span>Z′ = {fmtSci(activePt.zr, 4)} Ω</span>
              <span>−Z″ = {fmtSci(activePt.negZi, 4)} Ω</span>
            </>
          ) : (
            <span>悬停或点击低频回归频点核查实虚部残差</span>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ComplexCapacitanceChartProps {
  result: ComplexCapacitanceResult;
  unitMode?: CapacitanceUnitMode;
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
}

function pickCapValues(pt: ComplexCapacitancePoint, mode: CapacitanceUnitMode): [number, number] {
  if (mode === 'uF_cm2' && pt.cRealUfPerCm2 !== null && pt.cImagUfPerCm2 !== null) {
    return [pt.cRealUfPerCm2, pt.cImagUfPerCm2];
  }
  if (mode === 'mF_g' && pt.cRealMfPerG !== null && pt.cImagMfPerG !== null) {
    return [pt.cRealMfPerG, pt.cImagMfPerG];
  }
  return [pt.cRealF * 1e6, pt.cImagF * 1e6];
}

export function ComplexCapacitanceChart({
  result,
  unitMode = 'F',
  selectedPointIdx = null,
  onSelectPoint,
}: ComplexCapacitanceChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 740;
  const H = 312;
  const pad = { l: 64, r: 24, t: 20, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const effectiveUnitLabel = useMemo(() => {
    const sample = result.points[0];
    if (unitMode === 'uF_cm2' && sample?.cRealUfPerCm2 !== null && sample !== undefined) {
      return 'μF·cm⁻²';
    }
    if (unitMode === 'mF_g' && sample?.cRealMfPerG !== null && sample !== undefined) {
      return 'mF·g⁻¹';
    }
    return 'μF';
  }, [result.points, unitMode]);

  const { seriesPts, minX, maxX, minY, maxY } = useMemo(() => {
    const pts = result.points.map((pt) => {
      const [cRe, cIm] = pickCapValues(pt, unitMode);
      return { pt, lx: Math.log10(pt.freqHz), cRe, cIm };
    });
    const xs = pts.map((p) => p.lx);
    const ys = pts.flatMap((p) => [p.cRe, p.cIm]);
    const [rx0, rx1] = xs.length > 0 ? arrayMinMax(xs, -2, 5) : [-2, 5];
    const [ry0, ry1] = ys.length > 0 ? arrayMinMax(ys, 0, 10) : [0, 10];
    const dy = Math.max((ry1 - ry0) * 0.12, 0.2);
    return {
      seriesPts: pts,
      minX: rx0 - 0.15,
      maxX: rx1 + 0.15,
      minY: Math.min(0, ry0) - dy * 0.4,
      maxY: ry1 + dy,
    };
  }, [result.points, unitMode]);

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;
  const xTicks = useMemo(() => niceTicks(minX, maxX, 6), [minX, maxX]);
  const yTicks = useMemo(() => niceTicks(minY, maxY, 5), [minY, maxY]);

  const pathReal = seriesPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.lx).toFixed(2)},${toY(p.cRe).toFixed(2)}`)
    .join(' ');
  const pathImag = seriesPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.lx).toFixed(2)},${toY(p.cIm).toFixed(2)}`)
    .join(' ');

  const activeIdx = hoverIdx !== null ? hoverIdx : selectedPointIdx;
  const activeItem =
    activeIdx !== null ? seriesPts.find((p) => p.pt.specIndex === activeIdx) ?? null : null;

  return (
    <div className="ecm-chart-card">
      <div className="ecm-chart-card__head" style={{ gap: 12, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 16, fontWeight: 600 }}>复电容频谱 C′(f) 与 C″(f)</strong>
        <div className="ecm-row-gap" style={{ gap: 12, fontVariantNumeric: 'tabular-nums' }}>
          <span style={{ fontSize: 12, color: 'var(--ecm-accent)' }}>● 实部储能电容 C′</span>
          <span style={{ fontSize: 12, color: 'var(--ecm-coral)' }}>◆ 虚部耗散电容 C″</span>
          {result.f0Hz !== null && result.tau0S !== null && (
            <span className="ecm-meta-chip">
              f₀ = {fmtSci(result.f0Hz, 4)} Hz · τ₀ = {fmtSci(result.tau0S, 4)} s
            </span>
          )}
        </div>
      </div>

      <div className="ecm-svg-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Complex capacitance spectrum">
          <rect x={0} y={0} width={W} height={H} rx={8} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />

          {xTicks.map((t) => (
            <g key={`cx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" />
              <text x={toX(t)} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={`cy-${t}`}>
              <line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" />
              <line x1={pad.l - 4} y1={toY(t)} x2={pad.l} y2={toY(t)} stroke="var(--ecm-plot-axis)" />
              <text x={pad.l - 8} y={toY(t) + 4} textAnchor="end" className="ecm-axis-tick">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}

          {result.f0Hz !== null && (
            <line
              x1={toX(Math.log10(result.f0Hz))}
              y1={pad.t}
              x2={toX(Math.log10(result.f0Hz))}
              y2={pad.t + plotH}
              stroke="var(--ecm-coral)"
              strokeWidth={1.3}
              strokeDasharray="4 4"
            />
          )}

          {pathReal && <path d={pathReal} fill="none" stroke="var(--ecm-accent)" strokeWidth={2} />}
          {pathImag && <path d={pathImag} fill="none" stroke="var(--ecm-coral)" strokeWidth={2} />}

          {seriesPts.map(({ pt, lx, cRe, cIm }) => {
            const active = activeIdx === pt.specIndex;
            return (
              <g
                key={pt.specIndex}
                style={{ cursor: onSelectPoint ? 'pointer' : 'default' }}
                onMouseEnter={() => setHoverIdx(pt.specIndex)}
                onMouseLeave={() => setHoverIdx(null)}
                onClick={() => onSelectPoint?.(selectedPointIdx === pt.specIndex ? null : pt.specIndex)}
              >
                <circle cx={toX(lx)} cy={toY(cRe)} r={active ? 4.4 : 2.8} fill="var(--ecm-accent)" />
                <circle cx={toX(lx)} cy={toY(cIm)} r={active ? 4.4 : 2.8} fill="var(--ecm-coral)" />
              </g>
            );
          })}

          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth={1.25} />
          <text x={pad.l + plotW / 2} y={H - 8} textAnchor="middle" className="ecm-axis-label">
            log₁₀(f / Hz)
          </text>
          <text
            x={16}
            y={pad.t + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 16 ${pad.t + plotH / 2})`}
            className="ecm-axis-label"
          >
            {`C′, C″ / ${effectiveUnitLabel}`}
          </text>
        </svg>

        <div className={`ecm-hover-readout ${activeItem ? '' : 'is-idle'}`} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {activeItem ? (
            <>
              <span>#{activeItem.pt.specIndex + 1}</span>
              <span>f = {fmtSci(activeItem.pt.freqHz, 4)} Hz</span>
              <span>C′ = {fmtSci(activeItem.cRe, 4)} {effectiveUnitLabel}</span>
              <span>C″ = {fmtSci(activeItem.cIm, 4)} {effectiveUnitLabel}</span>
            </>
          ) : (
            <span>悬停频点读取实部储能电容 C′ 与虚部弛豫损耗 C″</span>
          )}
        </div>
      </div>
    </div>
  );
}
