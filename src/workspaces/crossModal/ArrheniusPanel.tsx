import { useState } from 'react';
import type { ArrheniusFitResult, ArrheniusForm } from '../../eis/arrhenius';
import { arrayMinMax } from '../../eis/arrayBounds';
import { fmtCrossVal, type CrossModalEisMetric } from './crossModalExport';

export interface ArrheniusPanelProps {
  arrheniusResult: ArrheniusFitResult | null;
  arrheniusForm: ArrheniusForm;
  eisMetric: CrossModalEisMetric;
  eisDirtyByKey: Record<string, boolean>;
  onChangeEisMetric: (metric: CrossModalEisMetric) => void;
  onChangeArrheniusForm: (form: ArrheniusForm) => void;
}

export function ArrheniusPanel({
  arrheniusResult,
  arrheniusForm,
  eisMetric,
  eisDirtyByKey,
  onChangeEisMetric,
  onChangeArrheniusForm,
}: ArrheniusPanelProps) {
  const [hoveredArrKey, setHoveredArrKey] = useState<string | null>(null);

  const W = 780;
  const H = 410;
  const padL = 68;
  const padR = 28;
  const padT = 32;
  const padB = 50;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const pts = arrheniusResult?.points ?? [];
  const xs = pts.map((p) => p.inv1000TK);
  const ys = pts.flatMap((p) => [p.lnConductance, p.fittedLnConductance]);
  const [rawX0, rawX1] = arrayMinMax(xs, 3.0, 3.6);
  const [rawY0, rawY1] = arrayMinMax(ys, -5, 0);
  const dx = Math.max((rawX1 - rawX0) * 0.12, 0.05);
  const dy = Math.max((rawY1 - rawY0) * 0.14, 0.25);
  const minX = rawX0 - dx;
  const maxX = rawX1 + dx;
  const minY = rawY0 - dy;
  const maxY = rawY1 + dy;

  const toX = (x: number) => padL + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => padT + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;

  const yAxisTitle =
    arrheniusForm === 'modified' ? `ln(T / ${eisMetric}) [K·Ω⁻¹]` : `ln(1 / ${eisMetric}) [Ω⁻¹]`;
  const activePt = arrheniusResult?.points.find((pt) => pt.key === hoveredArrKey) ?? null;

  return (
    <div className="ecm-chart-card">
      <div className="ecm-chart-card__head" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong>变温阻抗 Arrhenius 线性拟合与表观活化能提取</strong>
          <span>
            自动识别文件名 `25C`/`-10degC` 温度标签，或直接在右侧表格输入各谱实测温度
          </span>
        </div>
        <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
          <select
            className="ecm-select ecm-select--compact"
            value={eisMetric}
            onChange={(e) => onChangeEisMetric(e.target.value as CrossModalEisMetric)}
          >
            <option value="Rct">目标电阻: Rct</option>
            <option value="Rsei">目标电阻: Rsei</option>
            <option value="Rs">目标电阻: Rs</option>
            <option value="Wo_R">目标电阻: Wo_R</option>
          </select>
          <select
            className="ecm-select ecm-select--compact"
            value={arrheniusForm}
            onChange={(e) => onChangeArrheniusForm(e.target.value as ArrheniusForm)}
          >
            <option value="standard">标准形式 ln(1/R) vs 1000/T</option>
            <option value="modified">修正形式 ln(T/R) vs 1000/T</option>
          </select>
        </div>
      </div>

      {arrheniusResult ? (
        <div className="ecm-row-gap" style={{ padding: '4px 14px 6px', flexWrap: 'wrap' }}>
          <span className="ecm-meta-chip">
            活化能 Ea ={' '}
            <strong>
              {arrheniusResult.activationEnergyKjPerMol.toFixed(2)}
              {arrheniusResult.uncertaintyKjPerMol !== null
                ? ` ± ${arrheniusResult.uncertaintyKjPerMol.toFixed(2)}`
                : ''}{' '}
              kJ·mol⁻¹
            </strong>
          </span>
          <span className="ecm-meta-chip">
            电子伏特 Ea ={' '}
            <strong>
              {arrheniusResult.activationEnergyEv.toFixed(3)}
              {arrheniusResult.uncertaintyEv !== null
                ? ` ± ${arrheniusResult.uncertaintyEv.toFixed(3)}`
                : ''}{' '}
              eV
            </strong>
          </span>
          <span className="ecm-meta-chip">
            线性度 R² = <strong>{arrheniusResult.rSquared.toFixed(4)}</strong>（N ={' '}
            {arrheniusResult.points.length} 温度点）
          </span>
        </div>
      ) : (
        <div className="ecm-row-gap" style={{ padding: '4px 14px 6px' }}>
          <span className="ecm-diag-note">
            需至少 2 个已完成拟合且具备不同实测温度 T (°C) 的阻抗谱（可在右侧表格输入真实温度）。
          </span>
        </div>
      )}

      <div className="ecm-svg-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="ecm-svg" role="img" aria-label="Arrhenius activation energy fit">
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={padL} y={padT} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const xv = minX + (maxX - minX) * f;
            const yv = minY + (maxY - minY) * f;
            return (
              <g key={f}>
                <line x1={toX(xv)} y1={padT} x2={toX(xv)} y2={padT + plotH} stroke="var(--ecm-plot-grid)" />
                <line x1={toX(xv)} y1={padT + plotH} x2={toX(xv)} y2={padT + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={toX(xv)} y={padT + plotH + 17} textAnchor="middle" className="ecm-axis-tick">
                  {xv.toFixed(3)}
                </text>
                <line x1={padL} y1={toY(yv)} x2={padL + plotW} y2={toY(yv)} stroke="var(--ecm-plot-grid)" />
                <line x1={padL - 4} y1={toY(yv)} x2={padL} y2={toY(yv)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                <text x={padL - 8} y={toY(yv) + 4} textAnchor="end" className="ecm-axis-tick">
                  {yv.toFixed(2)}
                </text>
              </g>
            );
          })}
          <rect x={padL} y={padT} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={padL + plotW / 2} y={H - 5} textAnchor="middle" className="ecm-axis-label">
            1000 / T / K⁻¹
          </text>
          <text
            x={17}
            y={padT + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 17 ${padT + plotH / 2})`}
            className="ecm-axis-label"
          >
            {yAxisTitle}
          </text>

          {arrheniusResult ? (
            <>
              <line
                x1={toX(minX + dx * 0.35)}
                y1={toY(arrheniusResult.intercept + arrheniusResult.slope * (minX + dx * 0.35))}
                x2={toX(maxX - dx * 0.35)}
                y2={toY(arrheniusResult.intercept + arrheniusResult.slope * (maxX - dx * 0.35))}
                stroke="#0284C7"
                strokeWidth="2.2"
                strokeDasharray="6 4"
              />
              {arrheniusResult.points.map((pt) => {
                const hovered = hoveredArrKey === pt.key;
                const ptDirty = Boolean(eisDirtyByKey[pt.key]);
                return (
                  <g
                    key={pt.key}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredArrKey(pt.key)}
                    onMouseLeave={() => setHoveredArrKey(null)}
                  >
                    {hovered && (
                      <line
                        x1={toX(pt.inv1000TK)}
                        y1={padT}
                        x2={toX(pt.inv1000TK)}
                        y2={padT + plotH}
                        stroke="var(--ecm-plot-axis)"
                        strokeDasharray="3 3"
                        strokeOpacity={0.55}
                      />
                    )}
                    <circle
                      cx={toX(pt.inv1000TK)}
                      cy={toY(pt.lnConductance)}
                      r={hovered ? 6.8 : 5.2}
                      fill={ptDirty ? '#D97706' : '#DC2626'}
                      stroke="var(--ecm-plot-marker-bg)"
                      strokeWidth="1.5"
                    >
                      <title>{`${pt.label}: T=${pt.temperatureC}°C (1000/T=${pt.inv1000TK.toFixed(3)} K⁻¹), ${eisMetric}=${fmtCrossVal(pt.resistanceOhm, 4)} Ω${ptDirty ? '（参数待重算）' : ''}`}</title>
                    </circle>
                    <text
                      x={toX(pt.inv1000TK)}
                      y={toY(pt.lnConductance) - 9}
                      textAnchor="middle"
                      fill="var(--ecm-plot-label)"
                      fontFamily="var(--ecm-font-plot)"
                      fontSize="10.5"
                      fontWeight="600"
                    >
                      {pt.temperatureC}°C
                    </text>
                  </g>
                );
              })}
              <text
                x={padL + plotW - 12}
                y={padT + 22}
                textAnchor="end"
                fill="#0284C7"
                fontFamily="var(--ecm-font-plot)"
                fontSize="12"
                fontWeight="700"
              >
                {`Ea = ${arrheniusResult.activationEnergyEv.toFixed(3)} eV (${arrheniusResult.activationEnergyKjPerMol.toFixed(1)} kJ/mol), R² = ${arrheniusResult.rSquared.toFixed(4)}`}
              </text>
            </>
          ) : (
            <text
              x={padL + plotW / 2}
              y={padT + plotH / 2}
              textAnchor="middle"
              fill="var(--ecm-plot-sublabel)"
              fontFamily="var(--ecm-font-plot)"
              fontSize="12"
            >
              在右侧表格填入各谱图对应的实验温度 T (°C) 并完成阻抗拟合后，自动绘制 Arrhenius 回归直线与活化能 Ea
            </text>
          )}
        </svg>
        <div className={`ecm-hover-readout ${activePt ? '' : 'is-idle'}`}>
          {activePt ? (
            <>
              <span>{activePt.label}</span>
              <span>
                T = {activePt.temperatureC} °C (1000/T = {activePt.inv1000TK.toFixed(3)} K⁻¹)
              </span>
              <span>
                {eisMetric} = {fmtCrossVal(activePt.resistanceOhm, 4)} Ω
              </span>
              {eisDirtyByKey[activePt.key] && <span className="ecm-status-text--warn">参数待重算</span>}
            </>
          ) : (
            <span>悬停 Arrhenius 数据点查看温度与实测电阻明细</span>
          )}
        </div>
      </div>
    </div>
  );
}
