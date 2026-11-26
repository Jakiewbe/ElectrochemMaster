import { memo } from 'react';

export type PlotTooltipRow = {
  label: string;
  value: string;
};

export type PlotTooltipPlacement = {
  leftPct: number;
  topPct: number;
  availXPct: number;
  sideX: 'left' | 'right';
  sideY: 'above' | 'center' | 'below';
};

export function resolvePlotTooltipPlacement(
  svgX: number,
  svgY: number,
  viewWidth: number,
  viewHeight: number,
): PlotTooltipPlacement {
  const safeWidth = viewWidth > 0 ? viewWidth : 1;
  const safeHeight = viewHeight > 0 ? viewHeight : 1;
  const leftPct = Math.min(100, Math.max(0, (svgX / safeWidth) * 100));
  const rawTopPct = Math.min(100, Math.max(0, (svgY / safeHeight) * 100));
  const topPct = Math.min(92, Math.max(8, rawTopPct));
  const sideX = leftPct >= 50 ? 'left' : 'right';
  const availXPct = sideX === 'right' ? Math.max(0, 100 - leftPct) : leftPct;
  const sideY = topPct < 35 ? 'below' : topPct > 65 ? 'above' : 'center';
  return { leftPct, topPct, availXPct, sideX, sideY };
}

export type PlotHoverTooltipProps = {
  svgX: number;
  svgY: number;
  viewWidth: number;
  viewHeight: number;
  title: string;
  swatchColor?: string;
  rows: readonly PlotTooltipRow[];
  hint?: string | null;
};

export const PlotHoverTooltip = memo(function PlotHoverTooltip({
  svgX,
  svgY,
  viewWidth,
  viewHeight,
  title,
  swatchColor,
  rows,
  hint,
}: PlotHoverTooltipProps) {
  const placement = resolvePlotTooltipPlacement(svgX, svgY, viewWidth, viewHeight);
  return (
    <div
      className="ecm-plot-tooltip"
      data-side-x={placement.sideX}
      data-side-y={placement.sideY}
      style={{
        left: `${placement.leftPct.toFixed(3)}%`,
        ...(placement.sideY === 'above'
          ? { bottom: '6px', top: 'auto' }
          : placement.sideY === 'below'
            ? { top: '6px' }
            : { top: '50%' }),
        ['--ecm-tooltip-avail-x' as string]: `${placement.availXPct.toFixed(3)}%`,
      }}
      role="status"
      aria-live="polite"
    >
      <div className="ecm-plot-tooltip__head">
        {swatchColor ? (
          <i
            className="ecm-plot-tooltip__swatch"
            style={{ background: swatchColor }}
            aria-hidden="true"
          />
        ) : null}
        <strong className="ecm-plot-tooltip__title">{title}</strong>
      </div>
      <dl className="ecm-plot-tooltip__list">
        {rows.map((row) => (
          <div className="ecm-plot-tooltip__row" key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      {hint ? <p className="ecm-plot-tooltip__hint">{hint}</p> : null}
    </div>
  );
});
