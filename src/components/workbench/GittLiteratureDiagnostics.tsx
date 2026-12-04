import { memo, useId, useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { GittResultV1 } from '../../science/contracts';
import type { GittPulsePlotModelV1 } from '../../product/gitt';
import { formatTauFitEquation, formatTauFitSlope } from '../../product/gitt/literaturePlotModel';
import { formatPotentialV } from '../formatters';
import { PlotHoverTooltip } from './PlotHoverTooltip';
import { StatusBadge } from './StatusBadge';

type GittLiteratureDiagnosticsProps = {
  model: GittPulsePlotModelV1;
  result: GittResultV1;
  pulseOrder: number;
  sourceLabel: string;
  onOpenAudit: () => void;
};

const WIDTH = 720;
const HEIGHT = 334;
const LEFT = 64;
const TIMELINE_RIGHT = 112;
const TAU_RIGHT = 26;
const TOP = 30;
const BOTTOM = 52;

export type AxisTickSpec = {
  ticks: number[];
  step: number;
};

export function buildLinearAxisTicks(
  minValue: number,
  maxValue: number,
  targetCount = 5,
): AxisTickSpec {
  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue) || maxValue <= minValue) {
    return { ticks: Number.isFinite(minValue) ? [minValue] : [0], step: 1 };
  }
  const span = maxValue - minValue;
  const rawStep = span / Math.max(2, targetCount - 1);
  const baseExp = Math.floor(Math.log10(rawStep));
  const multipliers = [1, 2, 5, 2.5];

  type Candidate = { ticks: number[]; step: number; countDiff: number; mRank: number };
  const inPrimaryBand: Candidate[] = [];
  const inFallbackBand: Candidate[] = [];

  for (let exp = baseExp - 1; exp <= baseExp + 1; exp += 1) {
    const scale = 10 ** exp;
    for (let mRank = 0; mRank < multipliers.length; mRank += 1) {
      const step = multipliers[mRank] * scale;
      if (!(step > 0) || !Number.isFinite(step)) continue;
      const firstIdx = Math.ceil((minValue - step * 1e-9) / step);
      const lastIdx = Math.floor((maxValue + step * 1e-9) / step);
      const count = lastIdx - firstIdx + 1;
      if (count < 3 || count > 8) continue;
      const ticks: number[] = [];
      for (let idx = firstIdx; idx <= lastIdx; idx += 1) {
        const raw = idx * step;
        ticks.push(Math.abs(raw) < step * 1e-9 ? 0 : Number(raw.toPrecision(12)));
      }
      const cand: Candidate = {
        ticks,
        step,
        countDiff: Math.abs(count - targetCount),
        mRank,
      };
      if (count >= 4 && count <= 6) {
        inPrimaryBand.push(cand);
      } else {
        inFallbackBand.push(cand);
      }
    }
  }

  const compareCandidates = (a: Candidate, b: Candidate) =>
    a.countDiff - b.countDiff || a.mRank - b.mRank;
  inPrimaryBand.sort(compareCandidates);
  if (inPrimaryBand.length > 0) {
    return { ticks: inPrimaryBand[0].ticks, step: inPrimaryBand[0].step };
  }
  inFallbackBand.sort(compareCandidates);
  if (inFallbackBand.length > 0) {
    return { ticks: inFallbackBand[0].ticks, step: inFallbackBand[0].step };
  }
  const fallbackStep = span / 4;
  return {
    ticks: [0, 0.25, 0.5, 0.75, 1].map((f) => Number((minValue + f * span).toPrecision(12))),
    step: fallbackStep,
  };
}

function stepDecimals(step: number, minDecimals = 0, maxDecimals = 4): number {
  if (!(step > 0) || !Number.isFinite(step)) return minDecimals;
  for (let d = minDecimals; d <= maxDecimals; d += 1) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return d;
  }
  return maxDecimals;
}

function formatVoltageTick(value: number, step: number): string {
  const decimals = stepDecimals(step, 2, 4);
  return value.toFixed(decimals);
}

function formatXAxisTick(value: number, step: number): string {
  if (Math.abs(value) < 1e-12) return '0';
  const decimals = stepDecimals(step, 0, 2);
  return value.toFixed(decimals);
}

function finite(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

export function resolveReferenceLabelPositions<T extends { rawY: number }>(
  items: readonly T[],
  minY: number,
  maxY: number,
  minGap = 14,
): Array<T & { labelY: number }> {
  if (items.length === 0) return [];
  const indexed = items
    .map((item, order) => ({ item, order }))
    .sort((a, b) => (a.item.rawY - b.item.rawY) || (a.order - b.order));

  type Block = { startIdx: number; count: number; sumRawY: number };
  const blocks: Block[] = [];
  const blockStart = (b: Block) => {
    const span = (b.count - 1) * minGap;
    const idealStart = b.sumRawY / b.count - span / 2;
    return Math.min(maxY - span, Math.max(minY, idealStart));
  };
  const blockEnd = (b: Block) => blockStart(b) + (b.count - 1) * minGap;

  for (let idx = 0; idx < indexed.length; idx += 1) {
    blocks.push({ startIdx: idx, count: 1, sumRawY: indexed[idx].item.rawY });
    while (blocks.length >= 2) {
      const curr = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (blockEnd(prev) + minGap <= blockStart(curr) + 1e-9) break;
      blocks.splice(blocks.length - 2, 2, {
        startIdx: prev.startIdx,
        count: prev.count + curr.count,
        sumRawY: prev.sumRawY + curr.sumRawY,
      });
    }
  }

  const resolvedY = new Array<number>(indexed.length);
  for (const block of blocks) {
    const start = blockStart(block);
    for (let offset = 0; offset < block.count; offset += 1) {
      resolvedY[block.startIdx + offset] = start + offset * minGap;
    }
  }

  return indexed.map(({ item }, idx) => ({
    ...item,
    labelY: resolvedY[idx],
  }));
}

function minMaxBounds(values: readonly number[]): [number, number] {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v < minimum) minimum = v;
    if (v > maximum) maximum = v;
  }
  return minimum <= maximum ? [minimum, maximum] : [0, 1];
}

function extent(values: readonly number[], relativePadding = 0.06): [number, number] {
  const [minimum, maximum] = minMaxBounds(values);
  if (minimum === maximum) {
    const padding = Math.max(Math.abs(minimum) * relativePadding, 0.001);
    return [minimum - padding, maximum + padding];
  }
  const padding = (maximum - minimum) * relativePadding;
  return [minimum - padding, maximum + padding];
}

function pathFor<T>(
  points: readonly T[],
  x: (point: T) => number,
  y: (point: T) => number,
): string {
  return points.map((point, index) =>
    `${index === 0 ? 'M' : 'L'}${x(point).toFixed(2)},${y(point).toFixed(2)}`,
  ).join(' ');
}

const formatPotential = (value: number | null): string => formatPotentialV(value, 4);

function formatScientific(value: number | null): string {
  return finite(value) ? value.toExponential(3) : '—';
}

export const GittLiteratureDiagnostics = memo(function GittLiteratureDiagnostics({
  model,
  result,
  pulseOrder,
  sourceLabel,
  onOpenAudit,
}: GittLiteratureDiagnosticsProps) {
  const timelineTitleId = useId();
  const tauTitleId = useId();
  const timelineClipId = useId();
  const tauClipId = useId();
  const tauArrowId = useId();
  const [timelineHoverSvg, setTimelineHoverSvg] = useState<{ svgX: number; svgY: number } | null>(null);
  const [tauHoverSvg, setTauHoverSvg] = useState<{ svgX: number; svgY: number } | null>(null);
  const timelinePlot = useMemo(() => {
    if (model.timeline.length === 0) return null;
    const xValues = model.timeline.map((point) => point.timeMinutes);
    const [dataXMin, dataXMax] = minMaxBounds(xValues);
    const annotationVoltages = [
      model.preRestEndPotentialV,
      model.pulseStartVoltageV,
      model.pulseBaselineExtrapolatedV,
      model.pulseEndVoltageV,
      model.postRestEndPotentialV,
    ].filter(finite);
    const [rawXMinimum, rawXMaximum] = extent(xValues, 0.04);
    const xMinimum = dataXMin >= 0 && dataXMin <= Math.max(1e-6, dataXMax * 0.05) ? 0 : rawXMinimum;
    const xMaximum = dataXMax > xMinimum ? Math.max(rawXMaximum, xMinimum + (dataXMax - xMinimum) * 1.03) : rawXMaximum;
    const [yMinimum, yMaximum] = extent(
      [
        ...model.timeline.map((point) => point.voltageV),
        ...annotationVoltages,
      ],
      0.10,
    );
    const xAxis = buildLinearAxisTicks(xMinimum, xMaximum, 5);
    const yAxis = buildLinearAxisTicks(yMinimum, yMaximum, 5);
    const plotWidth = WIDTH - LEFT - TIMELINE_RIGHT;
    const innerHeight = HEIGHT - TOP - BOTTOM;
    const x = (value: number) => LEFT + ((value - xMinimum) / (xMaximum - xMinimum)) * plotWidth;
    const y = (value: number) => TOP + (1 - (value - yMinimum) / (yMaximum - yMinimum)) * innerHeight;
    const segments = (['pre_rest', 'pulse', 'post_rest'] as const).map((segment) => ({
      segment,
      points: model.timeline.filter((point) => point.segment === segment),
    }));
    const rawRefs = ([
      {
        label: 'Epre',
        value: model.preRestEndPotentialV,
        className: 'gitt-reference-line--pre',
        color: 'var(--gitt-ref-pre)',
      },
      {
        label: 'Et,0 loaded',
        value: model.pulseStartVoltageV,
        className: 'gitt-reference-line--baseline',
        color: 'var(--gitt-ref-loaded)',
      },
      {
        label: 'Eτ',
        value: model.pulseEndVoltageV,
        className: 'gitt-reference-line--pulse',
        color: 'var(--gitt-ref-tau)',
      },
      {
        label: 'Epost',
        value: model.postRestEndPotentialV,
        className: 'gitt-reference-line--post',
        color: 'var(--gitt-ref-post)',
      },
    ] as const)
      .filter((item): item is (typeof item) & { value: number } => finite(item.value))
      .map((item) => ({ ...item, rawY: y(item.value) }));
    const referenceLabels = resolveReferenceLabelPositions(
      rawRefs,
      TOP + 10,
      HEIGHT - BOTTOM - 6,
      14.5,
    );
    return {
      xMinimum,
      xMaximum,
      dataXMin,
      dataXMax,
      yMinimum,
      yMaximum,
      xAxis,
      yAxis,
      plotWidth,
      x,
      y,
      segments,
      referenceLabels,
    };
  }, [model]);
  const fitPointIds = useMemo(
    () => new Set(model.sqrtTimePoints.filter((point) => point.inFitWindow).map((point) => point.id)),
    [model.sqrtTimePoints],
  );
  const tauPlot = useMemo(() => {
    if (model.tauVoltagePoints.length === 0) return null;
    const xValues = model.tauVoltagePoints.map((point) => Math.sqrt(point.tauS));
    const yValues = [
      ...model.tauVoltagePoints.map((point) => point.voltageV),
      ...(model.fitLine !== null ? [model.fitLine.startVoltageV, model.fitLine.endVoltageV] : []),
    ].filter(finite);
    const [, xMaximum] = extent(xValues, 0.05);
    const xMinimum = 0;
    const [yMinimum, yMaximum] = extent(yValues, 0.08);
    const xAxis = buildLinearAxisTicks(xMinimum, xMaximum, 5);
    const yAxis = buildLinearAxisTicks(yMinimum, yMaximum, 5);
    const plotWidth = WIDTH - LEFT - TAU_RIGHT;
    const innerHeight = HEIGHT - TOP - BOTTOM;
    const x = (value: number) => LEFT + ((value - xMinimum) / (xMaximum - xMinimum)) * plotWidth;
    const y = (value: number) => TOP + (1 - (value - yMinimum) / (yMaximum - yMinimum)) * innerHeight;
    return { xMinimum, xMaximum, yMinimum, yMaximum, xAxis, yAxis, plotWidth, x, y };
  }, [model]);
  const fit = result.fitDiagnostics;
  const activeAuxWindowId = result.activeAuxiliarySlopeWindowId ?? 'cfx_10s';
  const activeAuxWindow =
    result.regressionWindows.find((window) => window.windowId === activeAuxWindowId) ??
    result.regressionWindows.find((window) => window.windowId === 'cfx_10s') ??
    null;
  const isCustomAuxWindow = result.activeAuxiliarySlopeWindowId !== undefined && result.activeAuxiliarySlopeWindowId !== null;
  const displayFitRSquared = activeAuxWindow !== null ? activeAuxWindow.rSquared : fit.rSquared;
  const activeTauRSquared = model.fitRSquared;
  const activeTauSlope = model.fitSlopeVPerSqrtS;
  const activeTauIntercept = model.fitInterceptV;
  const tauFitWindowLabel = model.fitWindowLabel;
  const tauFitEquation = finite(activeTauSlope) && finite(activeTauIntercept)
    ? formatTauFitEquation(activeTauSlope, activeTauIntercept)
    : null;
  const tauEquationCallout = useMemo(() => {
    if (tauPlot === null || model.fitLine === null || !finite(activeTauSlope) || !finite(activeTauIntercept)) {
      return null;
    }
    const x1 = tauPlot.x(model.fitLine.startSqrtTime);
    const y1 = tauPlot.y(model.fitLine.startVoltageV);
    const x2 = tauPlot.x(model.fitLine.endSqrtTime);
    const y2 = tauPlot.y(model.fitLine.endVoltageV);
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const plotLeft = LEFT;
    const plotRight = WIDTH - TAU_RIGHT;
    const plotTop = TOP;
    const plotBottom = HEIGHT - BOTTOM;
    const estTextW = 166;
    const placeRight = midX + 34 + estTextW <= plotRight - 6;
    const textX = placeRight
      ? Math.max(Math.max(x1, x2) + 22, midX + 38)
      : Math.max(plotLeft + 10, Math.min(x1, x2) - 26 - estTextW);
    const clampedTextX = Math.min(Math.max(textX, plotLeft + 10), plotRight - estTextW - 6);
    const preferredTextY = Math.min(Math.max(midY - 22, plotTop + 22), plotBottom - 16);
    const arrowStartX = placeRight ? clampedTextX - 6 : clampedTextX + estTextW + 6;
    const arrowStartY = preferredTextY - 3;
    const dx = midX - arrowStartX;
    const dy = midY - arrowStartY;
    const dist = Math.hypot(dx, dy) || 1;
    const padTarget = Math.min(7, dist * 0.25);
    const arrowEndX = midX - (dx / dist) * padTarget;
    const arrowEndY = midY - (dy / dist) * padTarget;
    return {
      slopeText: formatTauFitSlope(activeTauSlope),
      interceptSign: (Object.is(activeTauIntercept, -0) ? 0 : activeTauIntercept) >= 0 ? '+' : '-',
      interceptAbsText: Math.abs(Object.is(activeTauIntercept, -0) ? 0 : activeTauIntercept).toFixed(5),
      textX: clampedTextX,
      textY: preferredTextY,
      arrowStartX,
      arrowStartY,
      arrowEndX,
      arrowEndY,
    };
  }, [activeTauIntercept, activeTauSlope, model.fitLine, tauPlot]);
  const deltaObserved = finite(result.observedDeltaEAtTauV)
    ? result.observedDeltaEAtTauV * 1_000
    : null;
  const deltaSteady = finite(result.deltaEsV) ? result.deltaEsV * 1_000 : null;
  const timelineInnerWidth = WIDTH - LEFT - TIMELINE_RIGHT;
  const tauInnerWidth = WIDTH - LEFT - TAU_RIGHT;
  const innerHeight = HEIGHT - TOP - BOTTOM;

  const hoveredTimelinePoint = useMemo(() => {
    if (timelineHoverSvg === null || timelinePlot === null) return null;
    let best: (typeof model.timeline)[number] | null = null;
    let bestDistSq = Infinity;
    for (const point of model.timeline) {
      const dx = timelinePlot.x(point.timeMinutes) - timelineHoverSvg.svgX;
      const dy = timelinePlot.y(point.voltageV) - timelineHoverSvg.svgY;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = point;
      }
    }
    return best === null
      ? null
      : {
        point: best,
        svgX: timelinePlot.x(best.timeMinutes),
        svgY: timelinePlot.y(best.voltageV),
      };
  }, [model.timeline, timelineHoverSvg, timelinePlot]);

  const hoveredTauPoint = useMemo(() => {
    if (tauHoverSvg === null || tauPlot === null) return null;
    let best: (typeof model.tauVoltagePoints)[number] | null = null;
    let bestDistSq = Infinity;
    for (const point of model.tauVoltagePoints) {
      const sqrtTau = Math.sqrt(point.tauS);
      const dx = tauPlot.x(sqrtTau) - tauHoverSvg.svgX;
      const dy = tauPlot.y(point.voltageV) - tauHoverSvg.svgY;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = point;
      }
    }
    if (best === null) return null;
    const sqrtTau = Math.sqrt(best.tauS);
    const inFit = fitPointIds.size > 0
      ? fitPointIds.has(best.id)
      : (model.fitLine !== null &&
        sqrtTau >= model.fitLine.startSqrtTime - 1e-9 &&
        sqrtTau <= model.fitLine.endSqrtTime + 1e-9);
    const fitSpan = model.fitLine !== null
      ? model.fitLine.endSqrtTime - model.fitLine.startSqrtTime
      : 0;
    const fittedVoltageV = inFit && model.fitLine !== null && fitSpan > 1e-9
      ? model.fitLine.startVoltageV +
        ((sqrtTau - model.fitLine.startSqrtTime) / fitSpan) *
        (model.fitLine.endVoltageV - model.fitLine.startVoltageV)
      : null;
    return {
      point: best,
      sqrtTau,
      inFit,
      fittedVoltageV,
      svgX: tauPlot.x(sqrtTau),
      svgY: tauPlot.y(best.voltageV),
    };
  }, [fitPointIds, model.fitLine, model.tauVoltagePoints, tauHoverSvg, tauPlot]);

  return (
    <section className="gitt-diagnostic-workspace" id="gitt-pulse-diagnostics" aria-label={`脉冲 ${pulseOrder} 文献作图诊断`}>
      <header className="gitt-diagnostic-workspace__header">
        <div>
          <h3>脉冲 #{pulseOrder} · 手算法结果与作图数据</h3>
          <p>{sourceLabel}</p>
        </div>
        <div className="gitt-diagnostic-workspace__status">
          <span className="product-state product-state--comparative">端点手算法</span>
          <button type="button" className="product-button product-button--secondary" onClick={onOpenAudit}>
            <ExternalLink aria-hidden="true" />高级诊断
          </button>
        </div>
      </header>

      <div className="gitt-diagnostic-summary" aria-label="所选脉冲关键量">
        <div><span>τ</span><strong>{finite(result.pulseDurationS) ? `${(result.pulseDurationS / 60).toFixed(2)} min` : '—'}</strong></div>
        <div><span>ΔEₜ（loaded t=0→末端）</span><strong>{deltaObserved === null ? '—' : `${deltaObserved.toFixed(2)} mV`}</strong></div>
        <div><span>ΔEs（静置末端）</span><strong>{deltaSteady === null ? '—' : `${deltaSteady.toFixed(2)} mV`}</strong></div>
        <div><span>{result.diffusionGeometryMode === 'spherical_particle' ? 'L (R_s/3)' : 'L_equivalent'}</span><strong>{finite(result.characteristicDiffusionLengthCm ?? result.activeMaterialEquivalentThicknessCm) ? `${(result.characteristicDiffusionLengthCm ?? result.activeMaterialEquivalentThicknessCm)!.toExponential(3)} cm` : '—'}</strong></div>
        <div><span>{isCustomAuxWindow ? '早期 √t R²' : 'CFx 10 s R²'}</span><strong>{finite(displayFitRSquared) ? displayFitRSquared.toFixed(5) : '—'}</strong></div>
        <div><span>WH 手算法结果</span><strong>{formatScientific(result.metricValueCm2PerS)}</strong></div>
        <div><span>{isCustomAuxWindow ? '早期 √t slope D_app' : 'CFx 10 s slope D_app'}</span><strong>{formatScientific(activeAuxWindow?.metricValueCm2PerS ?? null)}</strong></div>
        <div><span>窗口稳定性</span><strong>{finite(result.windowStabilityDecades) ? `${result.windowStabilityDecades.toFixed(3)} decade` : '—'}</strong></div>
        <div><span>Endpoint 与斜率偏差</span><strong>{finite(result.absMethodDivergenceDecades) ? `${result.absMethodDivergenceDecades.toFixed(3)} decade` : '—'}</strong></div>
        <div><span>Rest→loaded t=0</span><strong>{finite(result.onsetObservedDropV) ? `${(result.onsetObservedDropV * 1_000).toFixed(2)} mV` : '—'}</strong></div>
        <div><span>Endpoint QC</span><strong><StatusBadge kind="qc" value={result.primaryEndpointQcStatus} /></strong></div>
        <div><span>{isCustomAuxWindow ? '早期 √t 辅助斜率 QC' : 'CFx10s QC'}</span><strong><StatusBadge kind="qc" value={result.auxiliarySlopeQcStatus ?? result.cfx10SlopeQcStatus} /></strong></div>
        <div><span>主比较资格</span><strong><StatusBadge kind="qc" value={result.primaryComparisonEligibility} /></strong></div>
      </div>

      <p className="product-insight product-insight--information">
        {result.diffusionGeometryMode === 'spherical_particle'
          ? '主值按球形颗粒短时公式 D = 4/(πτ) × (R_s/3)² × (ΔEs/ΔEₜ)² 计算；辅助早期 √t 斜率仅用于线性诊断，不参与主值。'
          : '主值按 D = 4/(πτ) × L_equivalent² × (ΔEs/ΔEₜ)² 计算；ΔEₜ 使用 pulse 内 loaded t=0 到 pulse 末端。早期 √t 斜率仅用于早期响应诊断，不参与主值。'}
      </p>

      <details className="product-audit-details">
        <summary>查看 Endpoint 起点与早期响应诊断</summary>
        <dl className="product-provenance-list">
          <div><dt>Pulse start (loaded t=0)</dt><dd>{formatPotential(result.pulseT0VoltageV)}</dd></div>
          <div><dt>Pulse t=0 current</dt><dd>{finite(result.pulseT0CurrentA) ? `${result.pulseT0CurrentA.toExponential(3)} A` : '—'}</dd></div>
          <div><dt>Pulse end</dt><dd>{formatPotential(result.pulseEndVoltageV)}</dd></div>
          <div><dt>Pre-rest window end</dt><dd>{formatPotential(result.preRestEndPotentialV)}</dd></div>
          <div><dt>Post-rest window end</dt><dd>{formatPotential(result.postRestEndPotentialV)}</dd></div>
          <div><dt>t=0→first positive-time</dt><dd>{finite(result.earlyPolarizationDropV) ? `${(result.earlyPolarizationDropV * 1_000).toFixed(2)} mV` : '—'}</dd></div>
          <div><dt>First positive sample</dt><dd>{finite(result.firstPositivePulseTimeS) && finite(result.firstPositivePulseVoltageV) ? `${result.firstPositivePulseTimeS.toFixed(2)} s · ${formatPotential(result.firstPositivePulseVoltageV)}` : '—'}</dd></div>
          <div><dt>Legacy first-positive ΔEₜ</dt><dd>{formatPotential(result.legacyFirstPositiveDeltaEtV)}</dd></div>
          <div><dt>New / legacy Endpoint D</dt><dd>{finite(result.endpointDRatioVsLegacy) ? result.endpointDRatioVsLegacy.toFixed(4) : '—'}</dd></div>
        </dl>
      </details>

      <details className="product-audit-details">
        <summary>查看 Rest-end 窗口敏感性（仅审计，不改变主值）</summary>
        <div className="product-table-wrap">
          <table className="product-table">
            <thead>
              <tr>
                <th>静置段</th>
                <th className="product-table__number">当前窗口 / s</th>
                <th className="product-table__number">当前 20%</th>
                <th className="product-table__number">15 min</th>
                <th className="product-table__number">5 min</th>
                <th className="product-table__number">最后原始点</th>
                <th className="product-table__number">window spread</th>
              </tr>
            </thead>
            <tbody>
              {([
                ['Pre-rest', result.restEndSensitivityAudit.preRest],
                ['Post-rest', result.restEndSensitivityAudit.postRest],
              ] as const).map(([label, audit]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="product-table__number">{finite(audit.restEndCurrentWindowS) ? audit.restEndCurrentWindowS.toFixed(1) : '—'}</td>
                  <td className="product-table__number">{formatPotential(audit.restEndCurrentWindowV)}</td>
                  <td className="product-table__number">{formatPotential(audit.restEnd15minV)}</td>
                  <td className="product-table__number">{formatPotential(audit.restEnd5minV)}</td>
                  <td className="product-table__number">{formatPotential(audit.restEndRawLastPointV)}</td>
                  <td className="product-table__number">{formatPotential(audit.restEndRobustSpreadV)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="product-provenance-list">
          <div><dt>ΔEs current / 15 min / 5 min</dt><dd>{formatPotential(result.restEndSensitivityAudit.deltaEsCurrentV)} / {formatPotential(result.restEndSensitivityAudit.deltaEs15minV)} / {formatPotential(result.restEndSensitivityAudit.deltaEs5minV)}</dd></div>
          <div><dt>D current / 15 min / 5 min</dt><dd>{formatScientific(result.restEndSensitivityAudit.dCurrentCm2PerS)} / {formatScientific(result.restEndSensitivityAudit.d15minCm2PerS)} / {formatScientific(result.restEndSensitivityAudit.d5minCm2PerS)}</dd></div>
          <div><dt>log₁₀(D current / D 15 min)</dt><dd>{finite(result.restEndSensitivityAudit.log10DCurrentVs15min) ? result.restEndSensitivityAudit.log10DCurrentVs15min.toFixed(4) : '—'}</dd></div>
          <div><dt>log₁₀(D 15 min / D 5 min)</dt><dd>{finite(result.restEndSensitivityAudit.log10D15minVs5min) ? result.restEndSensitivityAudit.log10D15minVs5min.toFixed(4) : '—'}</dd></div>
          <div><dt>log₁₀(D current / D 5 min)</dt><dd>{finite(result.restEndSensitivityAudit.log10DCurrentVs5min) ? result.restEndSensitivityAudit.log10DCurrentVs5min.toFixed(4) : '—'}</dd></div>
        </dl>
      </details>

      <div className="product-table-wrap" aria-label="回归验证窗口比较">
        <table className="product-table">
          <thead>
            <tr>
              <th>窗口</th>
              <th className="product-table__number">实际范围 / s</th>
              <th className="product-table__number">唯一点数</th>
              <th className="product-table__number">斜率 / V·s⁻¹ᐟ²</th>
              <th className="product-table__number">R²</th>
              <th className="product-table__number">D_app / cm²·s⁻¹</th>
              <th>采样覆盖</th>
              <th>线性分类</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {result.regressionWindows.map((window) => (
              <tr key={window.windowId}>
                <td>{window.windowLabel}</td>
                <td className="product-table__number">
                  {finite(window.actualStartS) && finite(window.actualEndS)
                    ? `${window.actualStartS.toFixed(2)}–${window.actualEndS.toFixed(2)}`
                    : '—'}
                </td>
                <td className="product-table__number">{window.uniqueTimePointCount}</td>
                <td className="product-table__number">{formatScientific(window.slopeVPerSqrtS)}</td>
                <td className="product-table__number">{finite(window.rSquared) ? window.rSquared.toFixed(5) : '—'}</td>
                <td className="product-table__number">{formatScientific(window.metricValueCm2PerS)}</td>
                <td>{window.samplingCoverage === 'full' ? '完整' : window.samplingCoverage === 'partial' ? '部分' : window.samplingCoverage === 'infeasible' ? '不可计算' : '—'}</td>
                <td>{window.linearityClass === 'strong_linearity' ? '强线性' : window.linearityClass === 'acceptable_review' ? '可接受/复核' : window.linearityClass === 'early_response_nonlinear' ? '早期响应非线性' : '—'}</td>
                <td>{window.status === 'valid' ? '可用' : window.status === 'review' ? '需复核' : '不可计算'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(result.primaryEndpointQcReasons.length > 0 || (result.auxiliarySlopeQcReasons ?? result.cfx10SlopeQcReasons).length > 0) && (
        <details className="gitt-qc-reasons">
          <summary>查看结构化 QC 原因（旧 qcStatus 仅为兼容字段）</summary>
          <div className="gitt-qc-reasons__grid">
            {[...result.primaryEndpointQcReasons, ...(result.auxiliarySlopeQcReasons ?? result.cfx10SlopeQcReasons)].map((reason, index) => (
              <div className="gitt-qc-reason" key={`${reason.code}-${index}`}>
                <strong>{reason.code}</strong>
                <span>{reason.message}</span>
                <small>{reason.domain} / {reason.severity}（值={reason.value ?? '无'}，阈值={reason.threshold ?? '无'}，规则={reason.sourceRule}）</small>
              </div>
            ))}
          </div>
        </details>
      )}

      <div className="gitt-diagnostic-grid">
        <article className="gitt-science-plot">
          <div className="gitt-science-plot__heading">
            <div><h4>静置 / 脉冲 / 静置电压响应 (E 对 t)</h4></div>
            <span>关键电位来自同一分析收据</span>
          </div>
          {timelinePlot === null ? <p className="plot-empty">没有可绘制的脉冲时间序列。</p> : (
            <div className="ecm-plot-stage">
              <svg
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                role="img"
                aria-labelledby={timelineTitleId}
                style={{ cursor: 'crosshair' }}
                onMouseMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0 || rect.height <= 0) return;
                  const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
                  const svgY = ((event.clientY - rect.top) / rect.height) * HEIGHT;
                  if (svgX < LEFT || svgX > WIDTH - TIMELINE_RIGHT || svgY < TOP || svgY > HEIGHT - BOTTOM) {
                    if (timelineHoverSvg !== null) setTimelineHoverSvg(null);
                    return;
                  }
                  setTimelineHoverSvg({ svgX, svgY });
                }}
                onMouseLeave={() => setTimelineHoverSvg(null)}
              >
              <title id={timelineTitleId}>脉冲 {pulseOrder} 的静置、脉冲与后静置电压时间响应</title>
              <defs>
                <clipPath id={timelineClipId}>
                  <rect x={LEFT} y={TOP} width={timelineInnerWidth} height={innerHeight} />
                </clipPath>
              </defs>
              <rect x={0} y={0} width={WIDTH} height={HEIGHT} rx={6} fill="var(--ecm-plot-frame)" />
              <rect x={LEFT} y={TOP} width={timelineInnerWidth} height={innerHeight} fill="var(--ecm-plot-canvas)" />
              {timelinePlot.yAxis.ticks.map((yVal) => {
                const y = timelinePlot.y(yVal);
                return (
                  <g key={`timeline-y-${yVal}`}>
                    <line
                      className="gitt-plot-grid"
                      style={{ stroke: 'var(--ecm-plot-grid)' }}
                      x1={LEFT}
                      x2={WIDTH - TIMELINE_RIGHT}
                      y1={y}
                      y2={y}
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
                    <text className="gitt-plot-axis" x={LEFT - 8} y={y + 3.5} textAnchor="end">
                      {formatVoltageTick(yVal, timelinePlot.yAxis.step)}
                    </text>
                  </g>
                );
              })}
              {timelinePlot.xAxis.ticks.map((xVal) => {
                const x = timelinePlot.x(xVal);
                const anchor = x - LEFT < 10 ? 'start' : (WIDTH - TIMELINE_RIGHT) - x < 10 ? 'end' : 'middle';
                return (
                  <g key={`timeline-x-${xVal}`}>
                    <line
                      className="gitt-plot-grid"
                      style={{ stroke: 'var(--ecm-plot-grid)' }}
                      x1={x}
                      x2={x}
                      y1={TOP}
                      y2={HEIGHT - BOTTOM}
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
                    <text className="gitt-plot-axis" x={x} y={HEIGHT - BOTTOM + 17} textAnchor={anchor}>
                      {formatXAxisTick(xVal, timelinePlot.xAxis.step)}
                    </text>
                  </g>
                );
              })}
              <g clipPath={`url(#${timelineClipId})`}>
                <rect
                  x={timelinePlot.x(model.pulseStartMinutes)}
                  y={TOP}
                  width={Math.max(1, timelinePlot.x(model.pulseEndMinutes) - timelinePlot.x(model.pulseStartMinutes))}
                  height={innerHeight}
                  className="gitt-pulse-window"
                />
                {timelinePlot.segments.map(({ segment, points }) => points.length > 0 && (
                  <path
                    key={segment}
                    className={`gitt-voltage-path gitt-voltage-path--${segment}`}
                    d={pathFor(points, (point) => timelinePlot.x(point.timeMinutes), (point) => timelinePlot.y(point.voltageV))}
                  />
                ))}
                {timelinePlot.referenceLabels.map((ref) => (
                  <line
                    key={`line-${ref.label}`}
                    className={`gitt-reference-line ${ref.className}`}
                    x1={LEFT}
                    x2={WIDTH - TIMELINE_RIGHT}
                    y1={ref.rawY}
                    y2={ref.rawY}
                  />
                ))}
                {hoveredTimelinePoint !== null && (
                  <g pointerEvents="none">
                    <line
                      x1={hoveredTimelinePoint.svgX}
                      y1={TOP}
                      x2={hoveredTimelinePoint.svgX}
                      y2={HEIGHT - BOTTOM}
                      stroke="var(--ecm-plot-crosshair)"
                      strokeWidth="1.1"
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                    />
                    <line
                      x1={LEFT}
                      y1={hoveredTimelinePoint.svgY}
                      x2={WIDTH - TIMELINE_RIGHT}
                      y2={hoveredTimelinePoint.svgY}
                      stroke="var(--ecm-plot-crosshair)"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                      strokeOpacity="0.72"
                      vectorEffect="non-scaling-stroke"
                    />
                    <circle
                      cx={hoveredTimelinePoint.svgX}
                      cy={hoveredTimelinePoint.svgY}
                      r="3.8"
                      fill={hoveredTimelinePoint.point.segment === 'pulse' ? 'var(--ecm-accent-strong)' : 'var(--gitt-ref-pre)'}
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
                width={timelineInnerWidth}
                height={innerHeight}
                fill="none"
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1.2"
                vectorEffect="non-scaling-stroke"
              />
              {timelinePlot.referenceLabels.map((ref) => {
                const axisRightX = WIDTH - TIMELINE_RIGHT;
                const dotX = axisRightX + 12;
                const dotY = ref.labelY - 3.5;
                return (
                  <g key={`callout-${ref.label}`}>
                    <line
                      className="gitt-reference-leader"
                      stroke={ref.color}
                      x1={axisRightX}
                      y1={ref.rawY}
                      x2={dotX - 2.5}
                      y2={dotY}
                    />
                    <circle cx={dotX} cy={dotY} r={2.4} fill={ref.color} />
                    <text
                      className="gitt-reference-label"
                      style={{ fill: ref.color }}
                      x={dotX + 5.5}
                      y={ref.labelY}
                      textAnchor="start"
                    >
                      {ref.label}
                    </text>
                  </g>
                );
              })}
              <text fill="var(--ecm-plot-label)" fontSize="11" fontWeight="600" fontFamily="var(--ecm-font-plot)" x={LEFT} y={17}>Voltage / V</text>
              <text fill="var(--ecm-plot-label)" fontSize="11" fontWeight="600" fontFamily="var(--ecm-font-plot)" x={LEFT + timelineInnerWidth / 2} y={HEIGHT - 8} textAnchor="middle">Time / min</text>
              </svg>
              {hoveredTimelinePoint !== null && (
                <PlotHoverTooltip
                  svgX={hoveredTimelinePoint.svgX}
                  svgY={hoveredTimelinePoint.svgY}
                  viewWidth={WIDTH}
                  viewHeight={HEIGHT}
                  title={`脉冲 #${pulseOrder} (${
                    hoveredTimelinePoint.point.segment === 'pre_rest'
                      ? '前静置'
                      : hoveredTimelinePoint.point.segment === 'pulse'
                        ? '恒流脉冲'
                        : '后静置'
                  })`}
                  swatchColor={hoveredTimelinePoint.point.segment === 'pulse' ? 'var(--ecm-accent-strong)' : 'var(--gitt-ref-pre)'}
                  rows={[
                    { label: '时间', value: `${hoveredTimelinePoint.point.timeMinutes.toFixed(3)} min` },
                    ...(hoveredTimelinePoint.point.segment === 'pulse'
                      ? [{
                        label: '脉冲内 τ',
                        value: `${Math.max(0, (hoveredTimelinePoint.point.timeMinutes - model.pulseStartMinutes) * 60).toFixed(1)} s`,
                      }]
                      : []),
                    { label: '电压', value: `${hoveredTimelinePoint.point.voltageV.toFixed(4)} V` },
                  ]}
                />
              )}
            </div>
          )}
          <div className="gitt-plot-legend">
            <span><i className="gitt-legend-line gitt-legend-line--rest" />Rest</span>
            <span><i className="gitt-legend-line gitt-legend-line--pulse" />Pulse</span>
            <span>Epre {formatPotential(model.preRestEndPotentialV)}</span>
            <span>Epost {formatPotential(model.postRestEndPotentialV)}</span>
          </div>
        </article>

        <article className="gitt-science-plot">
          <div className="gitt-science-plot__heading">
            <div><h4>τ¹ᐟ² 对电压与短时线性扩散拟合</h4></div>
            <span>
              {tauFitEquation !== null
                ? `${model.fitIsManual ? '手动窗口' : `前 ${model.fitPointCount} 点拟合`}${tauFitWindowLabel !== null ? ` (${tauFitWindowLabel})` : ''} · ${tauFitEquation}${finite(activeTauRSquared) ? ` · R² = ${activeTauRSquared.toFixed(4)}` : ''}`
                : '已去掉 loaded t=0 点；默认取前 5 个正时间点线性拟合'}
            </span>
          </div>
          {tauPlot === null ? <p className="plot-empty">没有可绘制的 τ¹ᐟ² 对电压数据。</p> : (
            <div className="ecm-plot-stage">
              <svg
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                role="img"
                aria-labelledby={tauTitleId}
                style={{ cursor: 'crosshair' }}
                onMouseMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0 || rect.height <= 0) return;
                  const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
                  const svgY = ((event.clientY - rect.top) / rect.height) * HEIGHT;
                  if (svgX < LEFT || svgX > WIDTH - TAU_RIGHT || svgY < TOP || svgY > HEIGHT - BOTTOM) {
                    if (tauHoverSvg !== null) setTauHoverSvg(null);
                    return;
                  }
                  setTauHoverSvg({ svgX, svgY });
                }}
                onMouseLeave={() => setTauHoverSvg(null)}
              >
              <title id={tauTitleId}>
                脉冲 {pulseOrder} 的 τ¹ᐟ² 对电压与{model.fitIsManual ? '手动窗口' : `前 ${model.fitPointCount || 5} 点`}线性拟合图
              </title>
              <defs>
                <clipPath id={tauClipId}>
                  <rect x={LEFT - 6} y={TOP - 6} width={tauInnerWidth + 12} height={innerHeight + 12} />
                </clipPath>
                <marker
                  id={tauArrowId}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.2 L 9.5 5 L 0 8.8 z" className="gitt-fit-arrowhead" />
                </marker>
              </defs>
              <rect x={0} y={0} width={WIDTH} height={HEIGHT} rx={6} fill="var(--ecm-plot-frame)" />
              <rect x={LEFT} y={TOP} width={tauInnerWidth} height={innerHeight} fill="var(--ecm-plot-canvas)" />
              {tauPlot.yAxis.ticks.map((yVal) => {
                const y = tauPlot.y(yVal);
                return (
                  <g key={`tau-y-${yVal}`}>
                    <line
                      className="gitt-plot-grid"
                      x1={LEFT}
                      x2={WIDTH - TAU_RIGHT}
                      y1={y}
                      y2={y}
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
                    <text className="gitt-plot-axis" x={LEFT - 8} y={y + 3.5} textAnchor="end">
                      {formatVoltageTick(yVal, tauPlot.yAxis.step)}
                    </text>
                  </g>
                );
              })}
              {tauPlot.xAxis.ticks.map((xVal) => {
                const x = tauPlot.x(xVal);
                const anchor = x - LEFT < 10 ? 'start' : (WIDTH - TAU_RIGHT) - x < 10 ? 'end' : 'middle';
                return (
                  <g key={`tau-x-${xVal}`}>
                    <line
                      className="gitt-plot-grid"
                      x1={x}
                      x2={x}
                      y1={TOP}
                      y2={HEIGHT - BOTTOM}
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
                    <text className="gitt-plot-axis" x={x} y={HEIGHT - BOTTOM + 17} textAnchor={anchor}>
                      {formatXAxisTick(xVal, tauPlot.xAxis.step)}
                    </text>
                  </g>
                );
              })}
              <g clipPath={`url(#${tauClipId})`}>
                <path
                  className="gitt-tau-path"
                  d={pathFor(model.tauVoltagePoints, (point) => tauPlot.x(Math.sqrt(point.tauS)), (point) => tauPlot.y(point.voltageV))}
                />
                {model.tauVoltagePoints.map((point) => {
                  const sqrtTau = Math.sqrt(point.tauS);
                  const inFitWindow = fitPointIds.size > 0
                    ? fitPointIds.has(point.id)
                    : (model.fitLine !== null &&
                      sqrtTau >= model.fitLine.startSqrtTime - 1e-9 &&
                      sqrtTau <= model.fitLine.endSqrtTime + 1e-9);
                  return (
                    <circle
                      key={point.id}
                      className={inFitWindow ? 'gitt-tau-point gitt-tau-point--fit' : 'gitt-tau-point'}
                      cx={tauPlot.x(sqrtTau)}
                      cy={tauPlot.y(point.voltageV)}
                      r={inFitWindow ? 3.5 : 2.8}
                    />
                  );
                })}
                {model.fitLine !== null && (
                  <line
                    className="gitt-fit-line"
                    x1={tauPlot.x(model.fitLine.startSqrtTime)}
                    y1={tauPlot.y(model.fitLine.startVoltageV)}
                    x2={tauPlot.x(model.fitLine.endSqrtTime)}
                    y2={tauPlot.y(model.fitLine.endVoltageV)}
                  />
                )}
                {tauEquationCallout !== null && (
                  <g pointerEvents="none" className="gitt-fit-callout">
                    <line
                      className="gitt-fit-arrow"
                      x1={tauEquationCallout.arrowStartX}
                      y1={tauEquationCallout.arrowStartY}
                      x2={tauEquationCallout.arrowEndX}
                      y2={tauEquationCallout.arrowEndY}
                      markerEnd={`url(#${tauArrowId})`}
                    />
                    <text
                      className="gitt-fit-equation"
                      x={tauEquationCallout.textX}
                      y={tauEquationCallout.textY}
                      textAnchor="start"
                    >
                      {`Y=${tauEquationCallout.slopeText}τ`}
                      <tspan dy="-3.5" fontSize="8.5">1/2</tspan>
                      <tspan dy="3.5">{`${tauEquationCallout.interceptSign}${tauEquationCallout.interceptAbsText}`}</tspan>
                    </text>
                  </g>
                )}
                {hoveredTauPoint !== null && (
                  <g pointerEvents="none">
                    <line
                      x1={hoveredTauPoint.svgX}
                      y1={TOP}
                      x2={hoveredTauPoint.svgX}
                      y2={HEIGHT - BOTTOM}
                      stroke="var(--ecm-plot-crosshair)"
                      strokeWidth="1.1"
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                    />
                    <line
                      x1={LEFT}
                      y1={hoveredTauPoint.svgY}
                      x2={WIDTH - TAU_RIGHT}
                      y2={hoveredTauPoint.svgY}
                      stroke="var(--ecm-plot-crosshair)"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                      strokeOpacity="0.72"
                      vectorEffect="non-scaling-stroke"
                    />
                    <circle
                      cx={hoveredTauPoint.svgX}
                      cy={hoveredTauPoint.svgY}
                      r="5.6"
                      fill="none"
                      stroke={hoveredTauPoint.inFit ? 'var(--ecm-warn)' : 'var(--ecm-accent-strong)'}
                      strokeWidth="1.5"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                )}
              </g>
              <rect
                x={LEFT}
                y={TOP}
                width={tauInnerWidth}
                height={innerHeight}
                fill="none"
                stroke="var(--ecm-plot-axis)"
                strokeWidth="1.2"
                vectorEffect="non-scaling-stroke"
              />
              <text fill="var(--ecm-plot-label)" fontSize="11" fontWeight="600" fontFamily="var(--ecm-font-plot)" x={LEFT} y={17}>Voltage / V</text>
              <text fill="var(--ecm-plot-label)" fontSize="11" fontWeight="600" fontFamily="var(--ecm-font-plot)" x={LEFT + tauInnerWidth / 2} y={HEIGHT - 8} textAnchor="middle">τ¹ᐟ² / s¹ᐟ²</text>
              </svg>
              {hoveredTauPoint !== null && (
                <PlotHoverTooltip
                  svgX={hoveredTauPoint.svgX}
                  svgY={hoveredTauPoint.svgY}
                  viewWidth={WIDTH}
                  viewHeight={HEIGHT}
                  title={`脉冲 #${pulseOrder} (${hoveredTauPoint.inFit ? '短时拟合窗口点' : '平台/后段点'})`}
                  swatchColor={hoveredTauPoint.inFit ? 'var(--ecm-warn)' : 'var(--ecm-accent-strong)'}
                  rows={[
                    { label: 'τ¹ᐟ²', value: `${hoveredTauPoint.sqrtTau.toFixed(3)} s¹ᐟ²` },
                    { label: '脉冲时间 τ', value: `${hoveredTauPoint.point.tauS.toFixed(1)} s` },
                    { label: '实测电压', value: `${hoveredTauPoint.point.voltageV.toFixed(4)} V` },
                    ...(hoveredTauPoint.fittedVoltageV !== null
                      ? [{ label: '线性拟合值', value: `${hoveredTauPoint.fittedVoltageV.toFixed(4)} V` }]
                      : []),
                  ]}
                />
              )}
            </div>
          )}
          <div className="gitt-plot-legend">
            <span><i className="gitt-legend-line gitt-legend-line--pulse" />全脉冲轨迹</span>
            <span><i className="gitt-legend-dot" />后段点</span>
            <span><i className="gitt-legend-dot gitt-legend-dot--fit" />{model.fitIsManual ? '手动拟合点' : `前 ${model.fitPointCount || 5} 点`}</span>
            {model.fitLine !== null ? (
              <span>
                <i className="gitt-legend-line gitt-legend-line--fit" />
                {tauFitEquation !== null
                  ? `${tauFitEquation} (斜率 ${formatTauFitSlope(activeTauSlope!)} V·s⁻¹ᐟ², 截距 ${(Object.is(activeTauIntercept!, -0) ? 0 : activeTauIntercept!).toFixed(5)} V${finite(activeTauRSquared) ? `, R² = ${activeTauRSquared.toFixed(4)}` : ''})`
                  : '线性拟合'}
              </span>
            ) : (
              <span>当前脉冲暂无有效线性拟合</span>
            )}
          </div>
        </article>
      </div>
    </section>
  );
});
