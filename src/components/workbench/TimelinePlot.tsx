import { memo, useId, useMemo, useState } from 'react';
import type { CanonicalRowV1 } from '../../science/contracts';
import { arrayMinMax } from '../../eis/arrayBounds';
import { PlotHoverTooltip } from './PlotHoverTooltip';

type TimelinePlotProps = {
  rows: CanonicalRowV1[];
};

type PlotPoint = {
  timeS: number;
  voltageV: number;
  currentMa: number;
};

const WIDTH = 960;
const HEIGHT = 320;
const LEFT = 66;
const RIGHT = 68;
const TOP = 28;
const BOTTOM = 48;

function extent(values: number[]): [number, number] {
  const [minimum, maximum] = arrayMinMax(values, 0, 1);
  if (minimum === maximum) return [minimum - 0.5, maximum + 0.5];
  const margin = (maximum - minimum) * 0.06;
  return [minimum - margin, maximum + margin];
}

const MAX_SAMPLED_TIMELINE_POINTS = 24000;
const PER_BUCKET_EXTREMA_FLOOR = 12;

export function downsample(rows: CanonicalRowV1[], maximumPoints = 1400): PlotPoint[] {
  if (rows.length <= maximumPoints) {
    return rows.map((row) => ({
      timeS: row.elapsedTimeS,
      voltageV: row.voltageV,
      currentMa: row.currentA * 1000,
    }));
  }

  const bucketSize = Math.ceil(rows.length / maximumPoints);
  const buckets: Array<{
    anchors: Set<number>;
    extrema: Array<{ idx: number; prominence: number }>;
  }> = [];
  let totalUniqueCount = 0;

  for (let start = 0; start < rows.length; start += bucketSize) {
    const end = Math.min(rows.length, start + bucketSize);
    let voltageMinIdx = start;
    let voltageMaxIdx = start;
    let currentMinIdx = start;
    let currentMaxIdx = start;
    const extrema: Array<{ idx: number; prominence: number }> = [];

    for (let i = start; i < end; i += 1) {
      const row = rows[i];
      if (row.voltageV < rows[voltageMinIdx].voltageV) voltageMinIdx = i;
      if (row.voltageV > rows[voltageMaxIdx].voltageV) voltageMaxIdx = i;
      if (row.currentA < rows[currentMinIdx].currentA) currentMinIdx = i;
      if (row.currentA > rows[currentMaxIdx].currentA) currentMaxIdx = i;

      if (i > start && i < end - 1) {
        const prevC = rows[i - 1].currentA;
        const currC = row.currentA;
        const nextC = rows[i + 1].currentA;
        const isLocalMinOrCorner = (currC < prevC && currC <= nextC) || (currC <= prevC && currC < nextC);
        const isLocalMaxOrCorner = (currC > prevC && currC >= nextC) || (currC >= prevC && currC > nextC);
        if (isLocalMinOrCorner || isLocalMaxOrCorner) {
          const prominence = Math.max(
            Math.abs(currC - prevC),
            Math.abs(currC - nextC),
            Math.abs(currC - rows[start].currentA),
          );
          if (prominence > 0) {
            extrema.push({ idx: i, prominence });
          }
        }
      }
    }

    const anchors = new Set<number>([
      start,
      voltageMinIdx,
      voltageMaxIdx,
      currentMinIdx,
      currentMaxIdx,
      end - 1,
    ]);
    let uniqueCount = anchors.size;
    for (const item of extrema) {
      if (!anchors.has(item.idx)) uniqueCount += 1;
    }
    totalUniqueCount += uniqueCount;
    buckets.push({ anchors, extrema });
  }

  if (totalUniqueCount > MAX_SAMPLED_TIMELINE_POINTS) {
    let totalAfterFloor = 0;
    const overflowCandidates: Array<{ bucketIdx: number; idx: number; prominence: number }> = [];

    buckets.forEach((b, bucketIdx) => {
      const sortedLocal =
        b.extrema.length <= PER_BUCKET_EXTREMA_FLOOR
          ? b.extrema
          : [...b.extrema].sort((left, right) => right.prominence - left.prominence);
      for (let k = 0; k < sortedLocal.length; k += 1) {
        const item = sortedLocal[k];
        if (k < PER_BUCKET_EXTREMA_FLOOR) {
          b.anchors.add(item.idx);
        } else if (!b.anchors.has(item.idx)) {
          overflowCandidates.push({ bucketIdx, idx: item.idx, prominence: item.prominence });
        }
      }
      totalAfterFloor += b.anchors.size;
    });

    const remainingBudget = Math.max(0, MAX_SAMPLED_TIMELINE_POINTS - totalAfterFloor);
    if (remainingBudget > 0 && overflowCandidates.length > 0) {
      overflowCandidates.sort((a, b) => b.prominence - a.prominence);
      for (let i = 0; i < Math.min(remainingBudget, overflowCandidates.length); i += 1) {
        buckets[overflowCandidates[i].bucketIdx].anchors.add(overflowCandidates[i].idx);
      }
    }
  } else {
    for (const b of buckets) {
      for (const item of b.extrema) {
        b.anchors.add(item.idx);
      }
    }
  }

  const sampled: PlotPoint[] = [];
  let lastRowPushed: CanonicalRowV1 | null = null;
  for (const b of buckets) {
    const orderedIndices = [...b.anchors].sort((left, right) => left - right);
    for (const idx of orderedIndices) {
      const row = rows[idx];
      if (row === lastRowPushed) continue;
      lastRowPushed = row;
      sampled.push({
        timeS: row.elapsedTimeS,
        voltageV: row.voltageV,
        currentMa: row.currentA * 1000,
      });
    }
  }
  return sampled;
}

export const downsampleTimelineRows = downsample;

function pathFor(
  points: PlotPoint[],
  x: (value: number) => number,
  y: (value: number) => number,
  accessor: (point: PlotPoint) => number,
) {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.timeS).toFixed(2)},${y(accessor(point)).toFixed(2)}`)
    .join(' ');
}

export const TimelinePlot = memo(function TimelinePlot({ rows }: TimelinePlotProps) {
  const titleId = useId();
  const descriptionId = useId();
  const clipId = useId();
  const [hoverSvgX, setHoverSvgX] = useState<number | null>(null);
  const plot = useMemo(() => {
    if (rows.length === 0) return null;
    const points = downsample(rows);
    const [timeMinimum, timeMaximum] = extent(points.map((point) => point.timeS));
    const [voltageMinimum, voltageMaximum] = extent(points.map((point) => point.voltageV));
    const [currentMinimum, currentMaximum] = extent(points.map((point) => point.currentMa));
    const innerWidth = WIDTH - LEFT - RIGHT;
    const innerHeight = HEIGHT - TOP - BOTTOM;
    const x = (value: number) => LEFT + (((value / 60) - (timeMinimum / 60)) / ((timeMaximum - timeMinimum) / 60)) * innerWidth;
    const voltageY = (value: number) => TOP + (1 - (value - voltageMinimum) / (voltageMaximum - voltageMinimum)) * innerHeight;
    const currentY = (value: number) => TOP + (1 - (value - currentMinimum) / (currentMaximum - currentMinimum)) * innerHeight;
    return {
      points,
      timeMinimum,
      timeMaximum,
      voltageMinimum,
      voltageMaximum,
      currentMinimum,
      currentMaximum,
      x,
      voltageY,
      currentY,
    };
  }, [rows]);

  const hoveredSample = useMemo(() => {
    if (hoverSvgX === null || !plot || plot.points.length === 0) return null;
    let best = plot.points[0];
    let bestDist = Math.abs(plot.x(best.timeS) - hoverSvgX);
    for (let index = 1; index < plot.points.length; index += 1) {
      const candidate = plot.points[index];
      const dist = Math.abs(plot.x(candidate.timeS) - hoverSvgX);
      if (dist < bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }
    return {
      point: best,
      svgX: plot.x(best.timeS),
      voltageSvgY: plot.voltageY(best.voltageV),
      currentSvgY: plot.currentY(best.currentMa),
    };
  }, [hoverSvgX, plot]);

  if (!plot) {
    return (
      <div className="plot-empty" style={{ padding: '14px 0', color: 'var(--ecm-muted)', fontSize: '12px' }}>
        没有可绘制的 Canonical 记录。
      </div>
    );
  }

  const gridFractions = [0, 0.25, 0.5, 0.75, 1];
  const voltagePath = pathFor(plot.points, plot.x, plot.voltageY, (point) => point.voltageV);
  const currentPath = pathFor(plot.points, plot.x, plot.currentY, (point) => point.currentMa);
  const durationHours = (plot.timeMaximum - plot.timeMinimum) / 3600;
  const innerWidth = WIDTH - LEFT - RIGHT;
  const innerHeight = HEIGHT - TOP - BOTTOM;

  return (
    <div
      className="timeline-plot"
      role="region"
      aria-label="Canonical 电压与电流图，可使用方向键横向滚动"
      tabIndex={0}
    >
      <div className="ecm-plot-stage">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-labelledby={`${titleId} ${descriptionId}`}
          style={{ display: 'block', width: '100%', height: 'auto', fontFamily: 'var(--ecm-font-plot)', cursor: 'crosshair' }}
          onMouseMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
            const svgY = ((event.clientY - rect.top) / rect.height) * HEIGHT;
            if (svgX < LEFT || svgX > WIDTH - RIGHT || svgY < TOP || svgY > HEIGHT - BOTTOM) {
              if (hoverSvgX !== null) setHoverSvgX(null);
              return;
            }
            setHoverSvgX(svgX);
          }}
          onMouseLeave={() => setHoverSvgX(null)}
        >
        <title id={titleId}>Canonical 电压与电流时间序列</title>
        <desc id={descriptionId}>
          共 {rows.length} 条记录，持续 {durationHours.toFixed(2)} 小时。电压范围
          {plot.voltageMinimum.toFixed(3)} 至 {plot.voltageMaximum.toFixed(3)} V；电流范围
          {plot.currentMinimum.toFixed(3)} 至 {plot.currentMaximum.toFixed(3)} mA。
        </desc>
        <defs>
          <clipPath id={clipId}>
            <rect x={LEFT} y={TOP} width={innerWidth} height={innerHeight} />
          </clipPath>
        </defs>
        <rect x={0} y={0} width={WIDTH} height={HEIGHT} rx={6} fill="var(--ecm-plot-frame)" />
        <rect x={LEFT} y={TOP} width={innerWidth} height={innerHeight} fill="var(--ecm-plot-canvas)" />
        {gridFractions.map((fraction) => {
          const y = TOP + fraction * innerHeight;
          return (
            <g key={`horizontal-${fraction}`}>
              <line
                className="plot-grid"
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
              <line
                x1={WIDTH - RIGHT}
                x2={WIDTH - RIGHT + 4}
                y1={y}
                y2={y}
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1.1"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        })}
        {gridFractions.map((fraction) => {
          const x = LEFT + fraction * innerWidth;
          return (
            <g key={`vertical-${fraction}`}>
              <line
                className="plot-grid"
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
            </g>
          );
        })}
        <g clipPath={`url(#${clipId})`}>
          <path
            className="plot-line plot-line--voltage"
            d={voltagePath}
            fill="none"
            stroke="var(--ecm-accent)"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          <path
            className="plot-line plot-line--current"
            d={currentPath}
            fill="none"
            stroke="var(--ecm-warn)"
            strokeWidth="1.45"
            strokeOpacity="0.88"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {hoveredSample !== null && (
            <g pointerEvents="none">
              <line
                x1={hoveredSample.svgX}
                y1={TOP}
                x2={hoveredSample.svgX}
                y2={HEIGHT - BOTTOM}
                stroke="var(--ecm-plot-crosshair)"
                strokeWidth="1.1"
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={hoveredSample.svgX}
                cy={hoveredSample.voltageSvgY}
                r="3.8"
                fill="var(--ecm-accent)"
                stroke="var(--ecm-plot-marker-bg)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={hoveredSample.svgX}
                cy={hoveredSample.currentSvgY}
                r="3.4"
                fill="var(--ecm-warn)"
                stroke="var(--ecm-plot-marker-bg)"
                strokeWidth="1.4"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}
        </g>
        <rect
          x={LEFT}
          y={TOP}
          width={innerWidth}
          height={innerHeight}
          fill="none"
          stroke="var(--ecm-plot-axis)"
          strokeWidth="1.2"
          vectorEffect="non-scaling-stroke"
        />
        <text
          className="plot-axis plot-axis--left"
          x={LEFT - 8}
          y={TOP + 6}
          textAnchor="end"
          style={{ fill: 'var(--ecm-plot-tick)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          {plot.voltageMaximum.toFixed(2)} V
        </text>
        <text
          className="plot-axis plot-axis--left"
          x={LEFT - 8}
          y={HEIGHT - BOTTOM}
          textAnchor="end"
          style={{ fill: 'var(--ecm-plot-tick)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          {plot.voltageMinimum.toFixed(2)} V
        </text>
        <text
          className="plot-axis plot-axis--right"
          x={WIDTH - RIGHT + 8}
          y={TOP + 6}
          style={{ fill: 'var(--ecm-plot-tick)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          {plot.currentMaximum.toFixed(2)} mA
        </text>
        <text
          className="plot-axis plot-axis--right"
          x={WIDTH - RIGHT + 8}
          y={HEIGHT - BOTTOM}
          style={{ fill: 'var(--ecm-plot-tick)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          {plot.currentMinimum.toFixed(2)} mA
        </text>
        <text
          className="plot-axis"
          x={LEFT}
          y={HEIGHT - BOTTOM + 16}
          style={{ fill: 'var(--ecm-plot-tick)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          {(plot.timeMinimum / 60).toFixed(1)} min
        </text>
        <text
          className="plot-axis"
          x={WIDTH - RIGHT}
          y={HEIGHT - BOTTOM + 16}
          textAnchor="end"
          style={{ fill: 'var(--ecm-plot-tick)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          {(plot.timeMaximum / 60).toFixed(1)} min
        </text>
        <text
          x={LEFT}
          y={17}
          fontSize="11"
          fontWeight="600"
          style={{ fill: 'var(--ecm-plot-label)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          Voltage / V
        </text>
        <text
          x={WIDTH - RIGHT}
          y={17}
          textAnchor="end"
          fontSize="11"
          fontWeight="600"
          style={{ fill: 'var(--ecm-plot-label)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          Current / mA
        </text>
        <text
          x={LEFT + innerWidth / 2}
          y={HEIGHT - 6}
          textAnchor="middle"
          fontSize="11"
          fontWeight="600"
          style={{ fill: 'var(--ecm-plot-label)', fontFamily: 'var(--ecm-font-plot)' }}
        >
          Time / min
        </text>
        </svg>
        {hoveredSample !== null && (
          <PlotHoverTooltip
            svgX={hoveredSample.svgX}
            svgY={hoveredSample.voltageSvgY}
            viewWidth={WIDTH}
            viewHeight={HEIGHT}
            title="原始记录点"
            swatchColor="var(--ecm-accent)"
            rows={[
              {
                label: '时间',
                value: `${(hoveredSample.point.timeS / 60).toFixed(2)} min (${hoveredSample.point.timeS.toFixed(1)} s)`,
              },
              { label: '电压', value: `${hoveredSample.point.voltageV.toFixed(4)} V` },
              { label: '电流', value: `${hoveredSample.point.currentMa.toFixed(4)} mA` },
            ]}
          />
        )}
      </div>
      <div
        className="plot-legend"
        aria-hidden="true"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px 16px',
          marginTop: '8px',
          color: 'var(--ecm-muted)',
          fontSize: '11px',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <i
            className="legend-line legend-line--voltage"
            style={{
              display: 'inline-block',
              width: '16px',
              height: '2px',
              borderRadius: '99px',
              background: 'var(--ecm-accent)',
            }}
          />
          电压 / V
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <i
            className="legend-line legend-line--current"
            style={{
              display: 'inline-block',
              width: '16px',
              height: '2px',
              borderRadius: '99px',
              background: 'var(--ecm-warn)',
            }}
          />
          电流 / mA
        </span>
      </div>
    </div>
  );
});
