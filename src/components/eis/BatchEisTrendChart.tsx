import { useMemo, useState } from 'react';
import { arrayMinMax } from '../../eis/arrayBounds';
import { extractSpectrumCoords } from '../../eis/metadata';
import type { LiveBatchRowItem } from '../../eis/spectrumState';
import type { BatchSummary, SpectrumData } from '../../eis/types';
import { fmtSci, niceTicks } from './plotAxis';

const PARAM_COLORS: Record<string, string> = {
  Rs: '#0284C7',
  Rsei: '#D97706',
  Rct: '#EF4444',
  Wo_R: '#8B5CF6',
};

const PARAM_LABELS: Record<string, string> = {
  Rs: 'Rs 欧姆内阻 (Ω)',
  Rsei: 'Rsei 界面膜电阻 (Ω)',
  Rct: 'Rct 电荷转移电阻 (Ω)',
  Wo_R: 'Wo_R 扩散电阻 (Ω)',
};

export type TrendXAxisMode = 'index' | 'voltage' | 'time';

export function BatchEisTrendChart({
  liveItems,
  summary,
  spectra = [],
  xAxisMode = 'index',
  activeParams,
  selectedIdx,
  onSelectIndex,
}: {
  liveItems?: LiveBatchRowItem[];
  summary?: BatchSummary | null;
  spectra?: SpectrumData[];
  xAxisMode?: TrendXAxisMode;
  activeParams: string[];
  selectedIdx: number | null;
  onSelectIndex: (idx: number) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [scaleMode, setScaleMode] = useState<'faceted' | 'combined'>('faceted');

  const normalizedRows = useMemo(() => {
    if (liveItems) {
      return liveItems.map((it) => ({
        idx: it.index,
        label: it.label,
        fileName: it.fileName,
        fit: it.fit,
        needsRefit: it.needsRefit,
        xVal:
          xAxisMode === 'voltage'
            ? it.potential.voltageV
            : xAxisMode === 'time'
              ? it.coords.timeMin
              : it.index + 1,
      }));
    }
    return (summary?.items ?? []).map((it, idx) => {
      const srcPath = spectra[idx]?.metadata.file_path ?? it.file;
      const coords = extractSpectrumCoords(srcPath);
      const xVal =
        xAxisMode === 'voltage'
          ? coords.voltageV
          : xAxisMode === 'time'
            ? coords.timeMin
            : idx + 1;
      return {
        idx,
        label: it.label,
        fileName: it.file,
        fit: it.fit,
        needsRefit: Boolean(it.needs_refit),
        xVal,
      };
    });
  }, [liveItems, summary, spectra, xAxisMode]);

  const validXValues = normalizedRows
    .map((r) => r.xVal)
    .filter((x): x is number => x !== null && Number.isFinite(x));

  const populatedParams = useMemo(
    () =>
      activeParams.filter((k) =>
        normalizedRows.some((r) => {
          if (r.xVal === null || !Number.isFinite(r.xVal)) return false;
          const v = r.fit?.parameters[k];
          return v !== undefined && Number.isFinite(v);
        }),
      ),
    [activeParams, normalizedRows],
  );

  const allVals: number[] = [];
  normalizedRows.forEach((r) => {
    if (r.xVal === null || !Number.isFinite(r.xVal)) return;
    populatedParams.forEach((k) => {
      const v = r.fit?.parameters[k];
      if (v !== undefined && Number.isFinite(v)) allVals.push(v);
    });
  });

  if (validXValues.length === 0) {
    return (
      <div className="ecm-empty-inline">
        {xAxisMode === 'voltage'
          ? '当前队列文件名未包含偏压标记（如 3.5V），可切换为「横轴：样品序号」或「横轴：测试时间」，或在下方表格补充测试偏压。'
          : xAxisMode === 'time'
            ? '当前队列文件名未包含时间标记（如 T5M / 10min），请切换为「横轴：样品序号」。'
            : '导入并完成批量拟合后，将在此大画布展示各阻抗参数演变趋势。'}
      </div>
    );
  }

  if (allVals.length === 0 || populatedParams.length === 0) {
    return (
      <div className="ecm-empty-inline">
        请点击「批量拟合队列」并勾选上方参数（Rs / Rsei / Rct / Wo_R），在此生成参数对比趋势图。
      </div>
    );
  }

  const useFaceted = scaleMode === 'faceted' && populatedParams.length > 1;
  const W = 720;
  const laneCount = useFaceted ? populatedParams.length : 1;
  const laneH = useFaceted ? (populatedParams.length >= 4 ? 76 : populatedParams.length === 3 ? 90 : 112) : 228;
  const laneGap = useFaceted ? 14 : 0;
  const pad = { l: 68, r: 24, t: 18, b: 46 };
  const plotW = W - pad.l - pad.r;
  const totalPlotH = laneCount * laneH + (laneCount - 1) * laneGap;
  const H = pad.t + totalPlotH + pad.b;

  const [rawMinX, rawMaxX] = arrayMinMax(validXValues, 0, 1);
  const xPad = validXValues.length > 1 ? Math.max((rawMaxX - rawMinX) * 0.05, 1e-4) : 0.5;
  const minX = validXValues.length > 1 ? rawMinX - xPad : rawMinX - 0.5;
  const maxX = validXValues.length > 1 ? rawMaxX + xPad : rawMaxX + 0.5;
  const spanX = Math.max(maxX - minX, 1e-6);

  const toX = (x: number) =>
    validXValues.length <= 1 ? pad.l + plotW / 2 : pad.l + ((x - minX) / spanX) * plotW;

  const xTicks =
    xAxisMode === 'index' && normalizedRows.length <= 16
      ? normalizedRows.map((r) => r.idx + 1)
      : niceTicks(rawMinX, rawMaxX, 6);

  const xAxisTitle =
    xAxisMode === 'voltage'
      ? '测试偏压电位 E / V（点击数据点定位对应谱图）'
      : xAxisMode === 'time'
        ? '静置 / 反应时间 t / min（点击数据点定位对应谱图）'
        : '样品序号 #（点击数据点定位对应谱图）';

  const activeInspectIdx = hoverIdx !== null ? hoverIdx : selectedIdx;
  const inspectRow =
    activeInspectIdx !== null ? normalizedRows.find((r) => r.idx === activeInspectIdx) ?? null : null;

  return (
    <div className="ecm-trend-figure">
      <div className="ecm-trend-figure__toolbar">
        <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
          {populatedParams.map((p) => (
            <span key={p} className="ecm-trend-legend-pill">
              <i style={{ background: PARAM_COLORS[p] ?? PARAM_COLORS.Rs }} />
              {PARAM_LABELS[p] ?? p}
            </span>
          ))}
        </div>
        <div className="ecm-row-gap">
          {populatedParams.length > 1 && (
            <div className="ecm-bottom-tabs" role="group" aria-label="纵轴量程模式">
              <button
                type="button"
                className={scaleMode === 'faceted' ? 'is-active' : ''}
                onClick={() => setScaleMode('faceted')}
                title="每个电阻参数使用独立纵坐标子图，避免小阻值 Rs 被大阻值 Rct / Wo_R 压扁"
              >
                分栏独立量程
              </button>
              <button
                type="button"
                className={scaleMode === 'combined' ? 'is-active' : ''}
                onClick={() => setScaleMode('combined')}
                title="将所有勾选参数绘制在同一纵坐标轴内对比绝对大小"
              >
                同图合并坐标
              </button>
            </div>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="ecm-svg"
        role="img"
        aria-label="Batch EIS parameter trend plot"
      >
        <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />

        {/* Render 1 combined lane or N independent parameter lanes */}
        {(useFaceted ? populatedParams.map((p) => [p]) : [populatedParams]).map((laneParams, laneIdx) => {
          const laneTop = pad.t + laneIdx * (laneH + laneGap);
          const laneBot = laneTop + laneH;
          const laneVals: number[] = [];
          normalizedRows.forEach((r) => {
            if (r.xVal === null || !Number.isFinite(r.xVal)) return;
            laneParams.forEach((k) => {
              const v = r.fit?.parameters[k];
              if (v !== undefined && Number.isFinite(v)) laneVals.push(v);
            });
          });
          let [lMinY, lMaxY] = arrayMinMax(laneVals, 0, 1);
          const lSpan = Math.max(lMaxY - lMinY, Math.abs(lMaxY) * 0.12, 0.2);
          lMinY = Math.max(0, lMinY - lSpan * 0.18);
          lMaxY = lMaxY + lSpan * 0.22;
          const toLaneY = (v: number) =>
            laneBot - ((v - lMinY) / Math.max(lMaxY - lMinY, 1e-9)) * laneH;
          const yTicks = niceTicks(lMinY, lMaxY, useFaceted ? 3 : 5);

          return (
            <g key={`lane-${laneIdx}`}>
              <rect x={pad.l} y={laneTop} width={plotW} height={laneH} fill="var(--ecm-plot-canvas)" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />

              {xTicks.map((tx) => (
                <line
                  key={`gx-${laneIdx}-${tx}`}
                  x1={toX(tx)}
                  y1={laneTop}
                  x2={toX(tx)}
                  y2={laneBot}
                  stroke="var(--ecm-plot-grid)"
                />
              ))}

              {yTicks.map((ty) => (
                <g key={`gy-${laneIdx}-${ty}`}>
                  <line
                    x1={pad.l}
                    y1={toLaneY(ty)}
                    x2={pad.l + plotW}
                    y2={toLaneY(ty)}
                    stroke="var(--ecm-plot-grid)"
                  />
                  <line x1={pad.l - 4} y1={toLaneY(ty)} x2={pad.l} y2={toLaneY(ty)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
                  <text
                    x={pad.l - 8}
                    y={toLaneY(ty) + 3.5}
                    textAnchor="end"
                    className="ecm-axis-tick ecm-axis-tick--light"
                  >
                    {fmtSci(ty, 4)}
                  </text>
                </g>
              ))}

              {/* Active / Hovered vertical alignment guide */}
              {inspectRow && inspectRow.xVal !== null && Number.isFinite(inspectRow.xVal) && (
                <line
                  x1={toX(inspectRow.xVal)}
                  y1={laneTop}
                  x2={toX(inspectRow.xVal)}
                  y2={laneBot}
                  stroke="#0EA5E9"
                  strokeWidth="1.2"
                  strokeDasharray="3 3"
                  strokeOpacity="0.65"
                />
              )}

              {/* Subplot title badge */}
              {useFaceted && (
                <g>
                  <rect
                    x={pad.l + 8}
                    y={laneTop + 6}
                    width={138}
                    height={16}
                    rx={3}
                    fill="var(--ecm-plot-frame)"
                    fillOpacity="0.92"
                    stroke={PARAM_COLORS[laneParams[0]] ?? '#0284C7'}
                    strokeWidth="0.9"
                  />
                  <text
                    x={pad.l + 15}
                    y={laneTop + 17}
                    fontFamily="var(--ecm-font-plot)"
                    fontSize="10.5"
                    fontWeight="700"
                    fill={PARAM_COLORS[laneParams[0]] ?? 'var(--ecm-plot-label)'}
                  >
                    {PARAM_LABELS[laneParams[0]] ?? laneParams[0]}
                  </text>
                </g>
              )}

              {laneParams.map((param) => {
                const color = PARAM_COLORS[param] ?? '#0284C7';
                const pts: Array<{
                  i: number;
                  x: number;
                  y: number;
                  v: number;
                  label: string;
                  stale: boolean;
                }> = [];
                normalizedRows.forEach((r) => {
                  if (r.xVal === null || !Number.isFinite(r.xVal)) return;
                  const v = r.fit?.parameters[param];
                  if (v !== undefined && Number.isFinite(v)) {
                    pts.push({
                      i: r.idx,
                      x: toX(r.xVal),
                      y: toLaneY(v),
                      v,
                      label: r.label,
                      stale: r.needsRefit,
                    });
                  }
                });
                const sortedForLine = [...pts].sort((a, b) => a.x - b.x);
                const d = sortedForLine
                  .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`)
                  .join(' ');
                // Prevent dense data labels from colliding horizontally
                const visibleLabelIndices = new Set<number>();
                let lastLabelX = -Infinity;
                for (const p of sortedForLine) {
                  if (selectedIdx === p.i || hoverIdx === p.i) {
                    visibleLabelIndices.add(p.i);
                    lastLabelX = p.x;
                  } else if (sortedForLine.length <= 12 && p.x - lastLabelX >= 36) {
                    visibleLabelIndices.add(p.i);
                    lastLabelX = p.x;
                  }
                }
                return (
                  <g key={param}>
                    {d && <path d={d} fill="none" stroke={color} strokeWidth="2.2" />}
                    {pts.map((p) => {
                      const isSel = selectedIdx === p.i;
                      const isHov = hoverIdx === p.i;
                      return (
                        <g
                          key={`${param}-${p.i}`}
                          style={{ cursor: 'pointer' }}
                          onMouseEnter={() => setHoverIdx(p.i)}
                          onMouseLeave={() => setHoverIdx(null)}
                          onClick={() => onSelectIndex(p.i)}
                        >
                          {(isSel || isHov) && (
                            <circle
                              cx={p.x}
                              cy={p.y}
                              r={7.5}
                              fill="rgba(14, 165, 233, 0.16)"
                              stroke={color}
                              strokeWidth={1.4}
                            />
                          )}
                          <circle
                            cx={p.x}
                            cy={p.y}
                            r={isSel ? 5 : isHov ? 4.6 : p.stale ? 4.2 : 3.8}
                            fill={p.stale ? 'var(--ecm-plot-marker-bg)' : color}
                            stroke={p.stale ? '#D97706' : 'var(--ecm-plot-marker-bg)'}
                            strokeWidth={p.stale ? 2 : 1.3}
                            strokeDasharray={p.stale ? '2 1' : undefined}
                          >
                            <title>
                              {`#${p.i + 1} ${p.label} · ${param} = ${fmtSci(p.v, 5)} Ω${p.stale ? '（待重算）' : ''}`}
                            </title>
                          </circle>
                          {visibleLabelIndices.has(p.i) && (
                            <text
                              x={p.x}
                              y={Math.max(laneTop + 12, p.y - 8)}
                              textAnchor="middle"
                              fontFamily="var(--ecm-font-plot)"
                              fontSize="10"
                              fontWeight={isSel || isHov ? '700' : '600'}
                              fill="var(--ecm-plot-label)"
                            >
                              {fmtSci(p.v, 3)}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
          );
        })}

        {/* Shared X-Axis Ticks & Sample Labels at Bottom */}
        {xTicks.map((tx) => {
          const matchingRow =
            xAxisMode === 'index' ? normalizedRows.find((r) => r.idx + 1 === tx) : null;
          const tickText =
            matchingRow && normalizedRows.length <= 12
              ? `#${tx} ${matchingRow.label.slice(0, 8)}`
              : fmtSci(tx, 4);
          return (
            <g key={`xtick-${tx}`}>
              <line x1={toX(tx)} y1={pad.t + totalPlotH} x2={toX(tx)} y2={pad.t + totalPlotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text
                x={toX(tx)}
                y={pad.t + totalPlotH + 17}
                textAnchor="middle"
                className="ecm-axis-tick ecm-axis-tick--light"
              >
                {tickText}
              </text>
            </g>
          );
        })}

        <text
          x={pad.l + plotW / 2}
          y={H - 5}
          textAnchor="middle"
          className="ecm-axis-label ecm-axis-label--light"
        >
          {xAxisTitle}
        </text>
        {!useFaceted && (
          <text
            x={15}
            y={pad.t + totalPlotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 15 ${pad.t + totalPlotH / 2})`}
            className="ecm-axis-label ecm-axis-label--light"
          >
            阻抗参数 R / Ω
          </text>
        )}
      </svg>

      {inspectRow && (
        <div className="ecm-point-inspector is-pinned">
          <div className="ecm-point-inspector__coords">
            <strong>#{inspectRow.idx + 1}</strong>
            <span>{inspectRow.fileName}</span>
            {populatedParams.map((k) =>
              inspectRow.fit?.parameters[k] !== undefined ? (
                <span key={k}>
                  {k} = <strong>{fmtSci(inspectRow.fit.parameters[k], 4)} Ω</strong>
                </span>
              ) : null,
            )}
            {inspectRow.needsRefit && <span className="ecm-badge-excluded">待重算</span>}
          </div>
        </div>
      )}
    </div>
  );
}
