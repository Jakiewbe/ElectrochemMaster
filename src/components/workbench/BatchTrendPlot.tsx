import { memo, useId, useMemo, useState } from 'react';
import { PlotHoverTooltip, type PlotTooltipRow } from './PlotHoverTooltip';

/**
 * A deliberately small, science-core-independent point contract for batch
 * result trends.  `y: null` represents a result that must remain absent from
 * the plotted numeric trend (for example, rejected or not-computable data).
 */
export type BatchTrendPoint = {
  id: string;
  x: number;
  y: number | null;
  label: string;
  seriesLabel: string;
  seriesId?: string;
  seriesColor?: string;
  seriesOrder?: number;
  state: BatchTrendPointState;
  tooltipTitle?: string;
  tooltipRows?: readonly PlotTooltipRow[];
  tooltipHint?: string | null;
};

export type BatchTrendPointState =
  | 'valid'
  | 'review'
  | 'rejected'
  | 'not_computable'
  | 'neutral'
  | 'unknown';

export type BatchTrendPlotProps = {
  points: readonly BatchTrendPoint[];
  ariaLabel: string;
  xLabel?: string;
  yLabel?: string;
  selectedId?: string | null;
  onPointClick?: (point: BatchTrendPoint) => void;
  formatX?: (value: number) => string;
  formatY?: (value: number) => string;
  /** Optional physical lower bound, e.g. 0 for a non-negative metric. */
  minimumY?: number;
  /** Optional physical lower bound, e.g. 0 for elapsed time. */
  minimumX?: number;
  yScale?: 'linear' | 'log10';
  reverseX?: boolean;
  reverseY?: boolean;
  showMarkers?: boolean;
  /** Set false for a scatter-style comparison where adjacent points are not a measured path. */
  showLines?: boolean;
  markerColorMode?: 'state' | 'series';
  hiddenSeriesIds?: ReadonlySet<string>;
  onToggleSeries?: (seriesId: string, event: { altKey: boolean }) => void;
  emptyMessage?: string;
  className?: string;
};

export type BatchTrendLegendSeries = {
  id: string;
  label: string;
  color: string;
};

type PlottablePoint = BatchTrendPoint & {
  xPosition: number;
  yPosition: number;
};

export type PlottableTrendSeries = {
  id: string;
  label: string;
  color: string;
  points: readonly PlottablePoint[];
};

export type BatchTrendPlotModel = {
  xMinimum: number;
  xMaximum: number;
  yMinimum: number;
  yMaximum: number;
  series: readonly PlottableTrendSeries[];
};

export type BatchTrendPlotComputation = {
  legendSeries: readonly BatchTrendLegendSeries[];
  model: BatchTrendPlotModel | null;
  allNumericHidden: boolean;
  visibleSourcePointCount: number;
};

export type TrendHoverMatch = {
  point: PlottablePoint;
  seriesId: string;
  seriesLabel: string;
  seriesColor: string;
  distancePx: number;
};

export function findNearestTrendHoverPoint(
  seriesList: readonly PlottableTrendSeries[],
  svgX: number,
  svgY: number,
  bounds = { left: LEFT, right: WIDTH - RIGHT, top: TOP, bottom: HEIGHT - BOTTOM },
): TrendHoverMatch | null {
  if (
    !Number.isFinite(svgX) ||
    !Number.isFinite(svgY) ||
    svgX < bounds.left ||
    svgX > bounds.right ||
    svgY < bounds.top ||
    svgY > bounds.bottom
  ) {
    return null;
  }

  let best: TrendHoverMatch | null = null;
  let bestDistSq = Infinity;
  for (const series of seriesList) {
    for (const point of series.points) {
      const dx = point.xPosition - svgX;
      const dy = point.yPosition - svgY;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = {
          point,
          seriesId: series.id,
          seriesLabel: series.label,
          seriesColor: series.color,
          distancePx: Math.sqrt(distSq),
        };
      }
    }
  }
  return best;
}

const WIDTH = 960;
const HEIGHT = 320;
const LEFT = 64;
const RIGHT = 24;
const TOP = 28;
const BOTTOM = 54;
const SERIES_COLORS = ['#43b5c5', '#d5a755', '#8bbd9a', '#b29ee8', '#d98282'] as const;

function finite(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

export function trendExtent(values: readonly number[]): [number, number] {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const value of values) { minimum = Math.min(minimum, value); maximum = Math.max(maximum, value); }
  if (minimum === maximum) {
    const padding = Math.max(Math.abs(minimum) * 0.05, 1);
    return [minimum - padding, maximum + padding];
  }
  const padding = (maximum - minimum) * 0.06;
  return [minimum - padding, maximum + padding];
}

export function computeLog10YBounds(transformedYValues: readonly number[]): [number, number] {
  let minLog = Infinity;
  let maxLog = -Infinity;
  for (const value of transformedYValues) {
    minLog = Math.min(minLog, value);
    maxLog = Math.max(maxLog, value);
  }
  let eLo = Math.floor(minLog + 1e-9);
  let eHi = Math.ceil(maxLog - 1e-9);
  if (eHi <= eLo) {
    eLo -= 1;
    eHi += 1;
  }
  return [eLo, eHi];
}

function formatDefault(value: number): string {
  return new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 4 }).format(value);
}

export function getTrendYTickValues(
  yMinimum: number,
  yMaximum: number,
  yScale: 'linear' | 'log10',
  reverseY = false,
): number[] {
  const fractions = [0, 0.25, 0.5, 0.75, 1];
  if (yScale === 'log10') {
    const minimumLog = Math.log10(yMinimum);
    const maximumLog = Math.log10(yMaximum);
    const ticks: number[] = [];
    for (let exponent = Math.ceil(minimumLog - 1e-10); exponent <= Math.floor(maximumLog + 1e-10); exponent += 1) {
      ticks.push(10 ** exponent);
    }
    return reverseY ? ticks : ticks.reverse();
  }
  return fractions.map((fraction) => reverseY
    ? yMinimum + fraction * (yMaximum - yMinimum)
    : yMaximum - fraction * (yMaximum - yMinimum));
}

function markerFill(state: BatchTrendPointState): string {
  if (state === 'valid') return '#65b98b';
  if (state === 'review') return '#d5a755';
  if (state === 'rejected') return '#dc7373';
  return '#77838c';
}

function linePath(points: readonly PlottablePoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.xPosition.toFixed(2)},${point.yPosition.toFixed(2)}`)
    .join(' ');
}

export function shouldRenderTrendLines(showLines: boolean, pointCount: number): boolean {
  return showLines && pointCount >= 2;
}

export function collectBatchTrendLegendSeries(
  points: readonly BatchTrendPoint[],
): BatchTrendLegendSeries[] {
  const entries = new Map<string, { label: string; explicitColor?: string; index: number }>();
  for (const point of points) {
    const id = point.seriesId ?? point.seriesLabel;
    const existing = entries.get(id);
    if (!existing) {
      entries.set(id, {
        label: point.seriesLabel,
        explicitColor: point.seriesColor,
        index: entries.size,
      });
    } else if (!existing.explicitColor && point.seriesColor) {
      existing.explicitColor = point.seriesColor;
    }
  }
  return [...entries.entries()].map(([id, entry]) => ({
    id,
    label: entry.label,
    color: entry.explicitColor ?? SERIES_COLORS[entry.index % SERIES_COLORS.length],
  }));
}

export function buildBatchTrendPlotModel(options: {
  points: readonly BatchTrendPoint[];
  hiddenSeriesIds?: ReadonlySet<string>;
  minimumX?: number;
  minimumY?: number;
  yScale?: 'linear' | 'log10';
  reverseX?: boolean;
  reverseY?: boolean;
}): BatchTrendPlotComputation {
  const {
    points,
    hiddenSeriesIds,
    minimumX,
    minimumY,
    yScale = 'linear',
    reverseX = false,
    reverseY = false,
  } = options;

  const legendSeries = collectBatchTrendLegendSeries(points);
  const colorById = new Map(legendSeries.map((series) => [series.id, series.color]));
  const hasHiddenFilter = Boolean(hiddenSeriesIds && hiddenSeriesIds.size > 0);
  const isPointHidden = (point: BatchTrendPoint) =>
    hasHiddenFilter && Boolean(hiddenSeriesIds?.has(point.seriesId ?? point.seriesLabel));

  const visibleSourcePointCount = hasHiddenFilter
    ? points.reduce((count, point) => count + (isPointHidden(point) ? 0 : 1), 0)
    : points.length;

  const allNumericPoints = points.filter((point) =>
    finite(point.x) && finite(point.y) && (yScale === 'linear' || (point.y as number) > 0),
  );
  const numericPoints = hasHiddenFilter
    ? allNumericPoints.filter((point) => !isPointHidden(point))
    : allNumericPoints;

  if (numericPoints.length === 0) {
    const hasHiddenLegendSeries =
      hasHiddenFilter && legendSeries.some((series) => hiddenSeriesIds?.has(series.id));
    const allNumericHidden =
      points.length > 0 &&
      legendSeries.length > 0 &&
      (allNumericPoints.length > 0 || hasHiddenLegendSeries);
    return {
      legendSeries,
      model: null,
      allNumericHidden,
      visibleSourcePointCount,
    };
  }

  const xValues = numericPoints.map((point) => point.x);
  const [automaticXMinimum, xMaximum] = trendExtent(xValues);
  const xMinimum = Number.isFinite(minimumX)
    ? Math.min(minimumX as number, xValues.reduce((value, item) => Math.min(value, item), Infinity))
    : automaticXMinimum;
  const yValues = numericPoints.map((point) => point.y as number);
  const transformY = (value: number) => yScale === 'log10' ? Math.log10(value) : value;
  const restoreY = (value: number) => yScale === 'log10' ? 10 ** value : value;
  const transformedYValues = yValues.map(transformY);
  const [automaticYMinimum, automaticYMaximum] = yScale === 'log10'
    ? computeLog10YBounds(transformedYValues)
    : trendExtent(transformedYValues);
  const transformedMinimumY = Number.isFinite(minimumY) &&
    (yScale === 'linear' || (minimumY as number) > 0)
    ? Math.min(transformY(minimumY as number), transformedYValues.reduce((value, item) => Math.min(value, item), Infinity))
    : automaticYMinimum;
  const innerWidth = WIDTH - LEFT - RIGHT;
  const innerHeight = HEIGHT - TOP - BOTTOM;
  const xPosition = (value: number) => {
    const fraction = (value - xMinimum) / (xMaximum - xMinimum);
    return LEFT + (reverseX ? 1 - fraction : fraction) * innerWidth;
  };
  const yPosition = (value: number) => {
    const fraction = (transformY(value) - transformedMinimumY) /
      (automaticYMaximum - transformedMinimumY);
    return TOP + (reverseY ? fraction : 1 - fraction) * innerHeight;
  };

  const series = new Map<string, PlottablePoint[]>();
  for (const point of numericPoints) {
    const item: PlottablePoint = {
      ...point,
      xPosition: xPosition(point.x),
      yPosition: yPosition(point.y as number),
    };
    const key = point.seriesId ?? point.seriesLabel;
    const existing = series.get(key);
    if (existing) existing.push(item);
    else series.set(key, [item]);
  }

  return {
    legendSeries,
    allNumericHidden: false,
    visibleSourcePointCount,
    model: {
      xMinimum,
      xMaximum,
      yMinimum: restoreY(transformedMinimumY),
      yMaximum: restoreY(automaticYMaximum),
      series: [...series.entries()].map(([id, items], index) => ({
        id,
        label: items[0].seriesLabel,
        color: colorById.get(id) ?? items[0]?.seriesColor ?? SERIES_COLORS[index % SERIES_COLORS.length],
        points: [...items].sort((left, right) =>
          (left.seriesOrder ?? left.x) - (right.seriesOrder ?? right.x) ||
          left.id.localeCompare(right.id),
        ),
      })),
    },
  };
}

export const BatchTrendPlot = memo(function BatchTrendPlot({
  points,
  ariaLabel,
  xLabel = 'X',
  yLabel = 'Y',
  selectedId = null,
  onPointClick,
  formatX = formatDefault,
  formatY = formatDefault,
  minimumY,
  minimumX,
  yScale = 'linear',
  reverseX = false,
  reverseY = false,
  showMarkers = true,
  showLines = true,
  markerColorMode = 'state',
  hiddenSeriesIds,
  onToggleSeries,
  emptyMessage = '暂无可绘制的数值结果。',
  className,
}: BatchTrendPlotProps) {
  const titleId = useId();
  const descriptionId = useId();
  const clipId = useId();
  const [hoverSvgPos, setHoverSvgPos] = useState<{ svgX: number; svgY: number } | null>(null);
  const { legendSeries, model, allNumericHidden, visibleSourcePointCount } = useMemo(
    () =>
      buildBatchTrendPlotModel({
        points,
        hiddenSeriesIds,
        minimumX,
        minimumY,
        yScale,
        reverseX,
        reverseY,
      }),
    [hiddenSeriesIds, minimumX, minimumY, points, reverseX, reverseY, yScale],
  );

  const showLegend =
    legendSeries.length > 1 ||
    (onToggleSeries !== undefined && legendSeries.length >= 1) ||
    (allNumericHidden && legendSeries.length >= 1);

  const legendElement = showLegend ? (
    <div className="batch-trend-plot__legend" aria-label="图例">
      {legendSeries.map((series) => {
        const isHidden = Boolean(hiddenSeriesIds?.has(series.id));
        if (onToggleSeries) {
          return (
            <button
              key={series.id}
              type="button"
              className={`batch-trend-plot__legend-btn ${isHidden ? 'is-hidden' : 'is-visible'}`}
              aria-pressed={!isHidden}
              onClick={(event) => onToggleSeries(series.id, { altKey: event.altKey })}
              title="点击显示/隐藏该曲线；按住 Alt 点击可单独查看该曲线"
            >
              <i aria-hidden="true" style={{ background: series.color }} />
              <span className="batch-trend-plot__legend-label">{series.label}</span>
            </button>
          );
        }
        return (
          <span
            key={series.id}
            className={isHidden ? 'is-hidden' : undefined}
            title={series.label}
          >
            <i aria-hidden="true" style={{ background: series.color }} />
            {series.label}
          </span>
        );
      })}
    </div>
  ) : null;

  if (!model) {
    if (allNumericHidden) {
      return (
        <section
          className={['batch-trend-plot', 'batch-trend-plot--empty', className].filter(Boolean).join(' ')}
          aria-label={ariaLabel}
        >
          <div className="batch-trend-plot__empty-box">
            {onToggleSeries
              ? '当前已隐藏全部曲线，点击下方图例或上方曲线栏可恢复显示。'
              : emptyMessage}
          </div>
          {legendElement}
        </section>
      );
    }
    return <div className={['batch-trend-plot', className].filter(Boolean).join(' ')}>{emptyMessage}</div>;
  }

  const hoverMatch = hoverSvgPos !== null
    ? findNearestTrendHoverPoint(model.series, hoverSvgPos.svgX, hoverSvgPos.svgY)
    : null;
  const tickFractions = [0, 0.25, 0.5, 0.75, 1];
  const interactive = onPointClick !== undefined;
  const canClickHovered = interactive && hoverMatch !== null && hoverMatch.distancePx <= 44;
  const missingCount = visibleSourcePointCount - model.series.reduce((count, series) => count + series.points.length, 0);

  const handleSvgMouseMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const svgY = ((event.clientY - rect.top) / rect.height) * HEIGHT;
    if (svgX < LEFT || svgX > WIDTH - RIGHT || svgY < TOP || svgY > HEIGHT - BOTTOM) {
      if (hoverSvgPos !== null) setHoverSvgPos(null);
      return;
    }
    setHoverSvgPos({ svgX, svgY });
  };

  const tooltipRows: readonly PlotTooltipRow[] = hoverMatch === null
    ? []
    : hoverMatch.point.tooltipRows ?? [
      { label: xLabel, value: formatX(hoverMatch.point.x) },
      { label: yLabel, value: formatY(hoverMatch.point.y as number) },
    ];

  const hoverDotColor = hoverMatch === null
    ? undefined
    : (markerColorMode === 'series' || !showMarkers
      ? hoverMatch.seriesColor
      : markerFill(hoverMatch.point.state));

  return (
    <section className={['batch-trend-plot', className].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      <div className="ecm-plot-stage">
        <svg
          className="batch-trend-plot__svg"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-labelledby={`${titleId} ${descriptionId}`}
          onMouseMove={handleSvgMouseMove}
          onMouseLeave={() => setHoverSvgPos(null)}
          onClick={canClickHovered ? () => onPointClick(hoverMatch.point) : undefined}
          style={{
            display: 'block',
            width: '100%',
            height: 'auto',
            cursor: canClickHovered ? 'pointer' : 'crosshair',
          }}
        >
        <title id={titleId}>{ariaLabel}</title>
        <desc id={descriptionId}>
          {`${model.series.reduce((count, series) => count + series.points.length, 0)} 个数值点，${model.series.length} 条系列。`}
          {missingCount > 0 ? ` 另有 ${missingCount} 个无数值点未进入趋势线。` : ''}
        </desc>
        <defs>
          <clipPath id={clipId}>
            <rect
              x={LEFT - 7}
              y={TOP - 7}
              width={WIDTH - LEFT - RIGHT + 14}
              height={HEIGHT - TOP - BOTTOM + 14}
            />
          </clipPath>
        </defs>

        <rect x={0} y={0} width={WIDTH} height={HEIGHT} rx={6} fill="var(--ecm-plot-frame)" />
        <rect x={LEFT} y={TOP} width={WIDTH - LEFT - RIGHT} height={HEIGHT - TOP - BOTTOM} fill="var(--ecm-plot-canvas)" />

        {getTrendYTickValues(model.yMinimum, model.yMaximum, yScale, reverseY).map((yValue) => {
          const minimum = yScale === 'log10' ? Math.log10(model.yMinimum) : model.yMinimum;
          const maximum = yScale === 'log10' ? Math.log10(model.yMaximum) : model.yMaximum;
          const value = yScale === 'log10' ? Math.log10(yValue) : yValue;
          const fraction = reverseY ? (value - minimum) / (maximum - minimum) : (maximum - value) / (maximum - minimum);
          const y = TOP + fraction * (HEIGHT - TOP - BOTTOM);
          return (
            <g key={`horizontal-${fraction}`}>
              <line
                x1={LEFT}
                x2={WIDTH - RIGHT}
                y1={y}
                y2={y}
                stroke="var(--ecm-plot-grid)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={LEFT - 4}
                x2={LEFT}
                y1={y}
                y2={y}
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1.1"
                vectorEffect="non-scaling-stroke"
              />
              <text x={LEFT - 8} y={y + 3.5} textAnchor="end" fill="var(--ecm-plot-tick)" fontSize="10.5" fontFamily="var(--ecm-font-plot)">
                {formatY(yValue)}
              </text>
            </g>
          );
        })}
        {tickFractions.map((fraction) => {
          const x = LEFT + fraction * (WIDTH - LEFT - RIGHT);
          const xValue = reverseX
            ? model.xMaximum - fraction * (model.xMaximum - model.xMinimum)
            : model.xMinimum + fraction * (model.xMaximum - model.xMinimum);
          return (
            <g key={`vertical-${fraction}`}>
              <line
                x1={x}
                x2={x}
                y1={TOP}
                y2={HEIGHT - BOTTOM}
                stroke="var(--ecm-plot-grid)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={x}
                x2={x}
                y1={HEIGHT - BOTTOM}
                y2={HEIGHT - BOTTOM + 4}
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1.1"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={x}
                y={HEIGHT - BOTTOM + 16}
                textAnchor={fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle'}
                fill="var(--ecm-plot-tick)"
                fontSize="10.5"
                fontFamily="var(--ecm-font-plot)"
              >
                {formatX(xValue)}
              </text>
            </g>
          );
        })}

        <g clipPath={`url(#${clipId})`}>
          {model.series.map((series) => {
            if (!shouldRenderTrendLines(showLines, series.points.length)) return null;
            const isHoveredSeries = hoverMatch !== null && hoverMatch.seriesId === series.id;
            const dimOtherSeries = hoverMatch !== null && model.series.length > 1 && !isHoveredSeries;
            return (
              <path
                key={`line-${series.id}`}
                d={linePath(series.points)}
                fill="none"
                stroke={series.color}
                strokeWidth={isHoveredSeries ? '2.2' : '1.5'}
                strokeOpacity={dimOtherSeries ? 0.38 : 1}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
          {showMarkers && model.series.flatMap((series) => series.points.map((point) => {
            const isSelected = point.id === selectedId;
            const title = `${point.label}: ${formatX(point.x)}, ${formatY(point.y as number)} (${point.state})`;
            return (
              <g
                key={point.id}
                className="batch-trend-plot__point"
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : undefined}
                aria-label={interactive ? `选择 ${title}` : title}
                onClick={interactive ? (event) => {
                  event.stopPropagation();
                  onPointClick(point);
                } : undefined}
                onKeyDown={interactive ? (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onPointClick(point);
                  }
                } : undefined}
                style={interactive ? { cursor: 'pointer' } : undefined}
              >
                <title>{title}</title>
                {isSelected && <circle cx={point.xPosition} cy={point.yPosition} r="7" fill="none" stroke="var(--ecm-plot-label)" strokeWidth="1.5" />}
                <circle
                  cx={point.xPosition}
                  cy={point.yPosition}
                  r={isSelected ? '4.2' : '3.1'}
                  fill={markerColorMode === 'series' ? series.color : markerFill(point.state)}
                  stroke="var(--ecm-plot-marker-bg)"
                  strokeWidth="1.2"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          }))}
          {hoverMatch !== null && (
            <g pointerEvents="none">
              <line
                x1={hoverMatch.point.xPosition}
                y1={TOP}
                x2={hoverMatch.point.xPosition}
                y2={HEIGHT - BOTTOM}
                stroke="var(--ecm-plot-crosshair)"
                strokeWidth="1.1"
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={LEFT}
                y1={hoverMatch.point.yPosition}
                x2={WIDTH - RIGHT}
                y2={hoverMatch.point.yPosition}
                stroke="var(--ecm-plot-crosshair)"
                strokeWidth="1"
                strokeDasharray="3 3"
                strokeOpacity="0.72"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={hoverMatch.point.xPosition}
                cy={hoverMatch.point.yPosition}
                r="6.4"
                fill="none"
                stroke={hoverDotColor}
                strokeOpacity="0.45"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={hoverMatch.point.xPosition}
                cy={hoverMatch.point.yPosition}
                r="3.8"
                fill={hoverDotColor}
                stroke="var(--ecm-plot-marker-bg)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}
        </g>

        <rect
          x={LEFT}
          y={TOP}
          width={WIDTH - LEFT - RIGHT}
          height={HEIGHT - TOP - BOTTOM}
          fill="none"
          stroke="var(--ecm-plot-axis)"
          strokeWidth="1.2"
          vectorEffect="non-scaling-stroke"
        />

        <text x={LEFT} y={17} fill="var(--ecm-plot-label)" fontSize="11" fontWeight="600" fontFamily="var(--ecm-font-plot)">{yLabel}</text>
        <text x={WIDTH - RIGHT} y={HEIGHT - 6} textAnchor="end" fill="var(--ecm-plot-label)" fontSize="11" fontWeight="600" fontFamily="var(--ecm-font-plot)">{xLabel}</text>
        </svg>
        {hoverMatch !== null && (
          <PlotHoverTooltip
            svgX={hoverMatch.point.xPosition}
            svgY={hoverMatch.point.yPosition}
            viewWidth={WIDTH}
            viewHeight={HEIGHT}
            title={hoverMatch.point.tooltipTitle ?? hoverMatch.seriesLabel}
            swatchColor={hoverDotColor}
            rows={tooltipRows}
            hint={hoverMatch.point.tooltipHint}
          />
        )}
      </div>
      {legendElement}
    </section>
  );
});
