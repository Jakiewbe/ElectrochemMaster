import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  BatchTrendPlot,
  buildBatchTrendPlotModel,
  collectBatchTrendLegendSeries,
  computeLog10YBounds,
  findNearestTrendHoverPoint,
  getTrendYTickValues,
  shouldRenderTrendLines,
  trendExtent,
  type BatchTrendPoint,
  type PlottableTrendSeries,
} from './BatchTrendPlot';
import { resolvePlotTooltipPlacement } from './PlotHoverTooltip';
import { SeriesVisibilityBar } from './SeriesVisibilityBar';

describe('BatchTrendPlot Y-axis direction', () => {
  it('computes a large-series extent without spreading an unbounded argument list', () => {
    expect(trendExtent(Array.from({ length: 300_000 }, (_, index) => index))).toEqual([-17999.94, 317998.94]);
  });
  it('uses whole powers of ten even for non-decade data bounds', () => {
    expect(getTrendYTickValues(9.3e-15, 1.9e-11, 'log10', true)).toEqual([1e-14, 1e-13, 1e-12, 1e-11]);
  });
  it('returns low-to-high ticks when reverseY is enabled', () => {
    expect(getTrendYTickValues(1e-17, 1e-9, 'log10', true)).toEqual([
      1e-17,
      1e-16,
      1e-15,
      1e-14,
      1e-13,
      1e-12,
      1e-11,
      1e-10,
      1e-9,
    ]);
  });

  it('keeps high-to-low ticks in the normal direction', () => {
    expect(getTrendYTickValues(1e-17, 1e-9, 'log10', false)).toEqual([
      1e-9,
      1e-10,
      1e-11,
      1e-12,
      1e-13,
      1e-14,
      1e-15,
      1e-16,
      1e-17,
    ]);
  });

  it('supports a scatter-only mode without connecting independent voltage points', () => {
    expect(shouldRenderTrendLines(false, 6)).toBe(false);
    expect(shouldRenderTrendLines(true, 1)).toBe(false);
    expect(shouldRenderTrendLines(true, 2)).toBe(true);
  });

  it('snaps to the closest point across overlaid multi-file series and rejects out-of-canvas coordinates', () => {
    const seriesList: PlottableTrendSeries[] = [
      {
        id: 'cfx',
        label: 'CFx',
        color: '#43b5c5',
        points: [
          {
            id: 'cfx:1',
            x: 120,
            y: 2.85,
            label: 'CFx 120',
            seriesLabel: 'CFx',
            state: 'neutral',
            xPosition: 220,
            yPosition: 90,
          },
          {
            id: 'cfx:2',
            x: 240,
            y: 2.62,
            label: 'CFx 240',
            seriesLabel: 'CFx',
            state: 'neutral',
            xPosition: 410,
            yPosition: 145,
          },
        ],
      },
      {
        id: 'sample-b',
        label: 'Sample-B',
        color: '#d5a755',
        points: [
          {
            id: 'sample-b:1',
            x: 240,
            y: 1.92,
            label: 'Sample-B 240',
            seriesLabel: 'Sample-B',
            state: 'neutral',
            xPosition: 412,
            yPosition: 215,
          },
        ],
      },
    ];

    const nearUpperCurve = findNearestTrendHoverPoint(seriesList, 408, 150);
    expect(nearUpperCurve?.seriesId).toBe('cfx');
    expect(nearUpperCurve?.point.id).toBe('cfx:2');

    const nearLowerCurve = findNearestTrendHoverPoint(seriesList, 415, 208);
    expect(nearLowerCurve?.seriesId).toBe('sample-b');
    expect(nearLowerCurve?.point.id).toBe('sample-b:1');

    expect(findNearestTrendHoverPoint(seriesList, 12, 150)).toBeNull();
    expect(findNearestTrendHoverPoint(seriesList, 400, 310)).toBeNull();
  });

  it('keeps exact decade log10 bounds for 1E-15..1E-10 endpoints without pushing ticks into 1E-16..1E-9', () => {
    const [eLo, eHi] = computeLog10YBounds([Math.log10(1e-15), Math.log10(1e-10)]);
    expect([eLo, eHi]).toEqual([-15, -10]);
    const reversedTicks = getTrendYTickValues(10 ** eLo, 10 ** eHi, 'log10', true);
    expect(reversedTicks[0]).toBe(1e-15);
    expect(reversedTicks[reversedTicks.length - 1]).toBe(1e-10);
    expect(computeLog10YBounds([Math.log10(1e-12)])).toEqual([-13, -11]);
  });

  it('flips tooltip placement quadrants and exposes available width so narrow 320px containers never overflow', () => {
    expect(resolvePlotTooltipPlacement(120, 48, 960, 320)).toEqual({
      leftPct: 12.5,
      topPct: 15,
      availXPct: 87.5,
      sideX: 'right',
      sideY: 'below',
    });
    expect(resolvePlotTooltipPlacement(840, 280, 960, 320)).toEqual({
      leftPct: 87.5,
      topPct: 87.5,
      availXPct: 87.5,
      sideX: 'left',
      sideY: 'above',
    });
    expect(resolvePlotTooltipPlacement(640, 160, 960, 320)).toEqual({
      leftPct: (640 / 960) * 100,
      topPct: 50,
      availXPct: (640 / 960) * 100,
      sideX: 'left',
      sideY: 'center',
    });
    // Narrow 320px drawer at 53%: flips left (availXPct = 53% >= 50%), CSS max-width caps to calc(53% - 18px) = 151.6px -> left edge = +8px >= 0
    const narrowMid = resolvePlotTooltipPlacement(53, 50, 100, 100);
    expect(narrowMid.sideX).toBe('left');
    expect(narrowMid.availXPct).toBe(53);
    const drawerWidthPx = 320;
    const anchorX = (narrowMid.leftPct / 100) * drawerWidthPx;
    const maxTooltipWidth = Math.min(264, (narrowMid.availXPct / 100) * drawerWidthPx - 18);
    expect(anchorX - 10 - maxTooltipWidth).toBeGreaterThanOrEqual(8 - 1e-6);
  });

  it('filters hiddenSeriesIds, rescales X/Y axes to visible curves, and preserves fallback series colors and legend metadata', () => {
    const multiSeriesPoints: BatchTrendPoint[] = [
      {
        id: 'curve-1:p1',
        x: 0,
        y: 3.4,
        label: 'C1 P1',
        seriesId: 'curve-1',
        seriesLabel: 'CFx-Sample-1',
        state: 'valid',
      },
      {
        id: 'curve-1:p2',
        x: 1200,
        y: 1.5,
        label: 'C1 P2',
        seriesId: 'curve-1',
        seriesLabel: 'CFx-Sample-1',
        state: 'valid',
      },
      {
        id: 'curve-2:p1',
        x: 100,
        y: 2.8,
        label: 'C2 P1',
        seriesId: 'curve-2',
        seriesLabel: 'Sample-B-2',
        state: 'valid',
      },
      {
        id: 'curve-2:p2',
        x: 300,
        y: 2.4,
        label: 'C2 P2',
        seriesId: 'curve-2',
        seriesLabel: 'Sample-B-2',
        state: 'valid',
      },
      {
        id: 'curve-3:p1',
        x: 150,
        y: 2.6,
        label: 'C3 P1',
        seriesId: 'curve-3',
        seriesLabel: 'Custom-Sample-3',
        seriesColor: '#eb7359',
        state: 'valid',
      },
    ];

    const baseline = buildBatchTrendPlotModel({ points: multiSeriesPoints });
    expect(baseline.legendSeries).toEqual([
      { id: 'curve-1', label: 'CFx-Sample-1', color: '#43b5c5' },
      { id: 'curve-2', label: 'Sample-B-2', color: '#d5a755' },
      { id: 'curve-3', label: 'Custom-Sample-3', color: '#eb7359' },
    ]);
    expect(baseline.model?.series.map((s) => ({ id: s.id, color: s.color }))).toEqual([
      { id: 'curve-1', color: '#43b5c5' },
      { id: 'curve-2', color: '#d5a755' },
      { id: 'curve-3', color: '#eb7359' },
    ]);

    // Hide curve #1: curve #2 MUST retain its slot #2 fallback color (#d5a755),
    // legend MUST still contain all 3 curves, and X/Y bounds MUST rescale tightly to curves #2 & #3!
    const hiddenFirst = buildBatchTrendPlotModel({
      points: multiSeriesPoints,
      hiddenSeriesIds: new Set(['curve-1']),
    });
    expect(hiddenFirst.legendSeries).toEqual(baseline.legendSeries);
    expect(hiddenFirst.model?.series.map((s) => ({ id: s.id, color: s.color }))).toEqual([
      { id: 'curve-2', color: '#d5a755' },
      { id: 'curve-3', color: '#eb7359' },
    ]);
    expect(hiddenFirst.model!.xMaximum).toBeLessThan(350);
    expect(hiddenFirst.model!.yMinimum).toBeGreaterThan(2.3);
    expect(hiddenFirst.model!.yMaximum).toBeLessThan(2.9);

    // Interactive legend markup keeps hidden curve as dimmed toggle button while omitting static span fallback
    const interactiveHtml = renderToStaticMarkup(
      createElement(BatchTrendPlot, {
        points: multiSeriesPoints,
        ariaLabel: '多曲线对比',
        hiddenSeriesIds: new Set(['curve-1']),
        onToggleSeries: vi.fn(),
      }),
    );
    expect(interactiveHtml).toContain('batch-trend-plot__legend-btn is-hidden');
    expect(interactiveHtml).toContain('aria-pressed="false"');
    expect(interactiveHtml).toContain('CFx-Sample-1');
    expect(interactiveHtml).toContain('batch-trend-plot__legend-btn is-visible');
    expect(interactiveHtml).toContain('Sample-B-2');

    // Backwards-compatible static span legend when onToggleSeries is omitted
    const staticHtml = renderToStaticMarkup(
      createElement(BatchTrendPlot, {
        points: multiSeriesPoints,
        ariaLabel: '静态图例对比',
      }),
    );
    expect(staticHtml).not.toContain('batch-trend-plot__legend-btn');
    expect(staticHtml).toContain('batch-trend-plot__legend');

    // Edge case: ALL curves hidden -> renders empty-state message box PLUS interactive legend so user can unhide
    const allHiddenHtml = renderToStaticMarkup(
      createElement(BatchTrendPlot, {
        points: multiSeriesPoints,
        ariaLabel: '全部隐藏状态',
        hiddenSeriesIds: new Set(['curve-1', 'curve-2', 'curve-3']),
        onToggleSeries: vi.fn(),
      }),
    );
    expect(allHiddenHtml).not.toContain('<svg');
    expect(allHiddenHtml).toContain('batch-trend-plot__empty-box');
    expect(allHiddenHtml).toContain('batch-trend-plot__legend-btn is-hidden');
    expect(allHiddenHtml).toContain('CFx-Sample-1');
    expect(allHiddenHtml).toContain('Sample-B-2');
    expect(allHiddenHtml).toContain('Custom-Sample-3');

    expect(collectBatchTrendLegendSeries([])).toEqual([]);
  });

  it('renders SeriesVisibilityBar count badge, quick actions, and accessible chip states', () => {
    const html = renderToStaticMarkup(
      createElement(SeriesVisibilityBar, {
        label: 'GITT 导出曲线',
        items: [
          { id: 'a', label: 'CFx · sample-a.xlsx', color: '#43b5c5', meta: '18 段' },
          { id: 'b', label: 'Mod-CFx · sample-b.xlsx', color: '#d5a755', fullTitle: 'Mod-CFx-full-name.xlsx' },
        ],
        visibleIds: new Set(['a']),
        onToggle: vi.fn(),
        onSelectAll: vi.fn(),
        onInvert: vi.fn(),
        hint: '勾选状态同步用于对比图及导出',
      }),
    );

    expect(html).toContain('role="region"');
    expect(html).toContain('GITT 导出曲线');
    expect(html).toContain('已选 1 / 2');
    expect(html).toContain('全选');
    expect(html).toContain('反选');
    expect(html).toContain('ecm-series-chip is-visible');
    expect(html).toContain('ecm-series-chip is-hidden');
    expect(html).toContain('点击显示/隐藏（并同步导出选择）；按住 Alt 点击或双击可单独查看此曲线');
  });
});
