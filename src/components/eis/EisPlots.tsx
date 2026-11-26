import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, ZoomIn } from 'lucide-react';
import { arrayMinMax } from '../../eis/arrayBounds';
import { extractSpectrumCoords } from '../../eis/metadata';
import {
  computeHighFreqFocusBounds,
  enforceNyquistEqualAspectBounds,
  panNyquistBounds,
  shouldDefaultFocusHighFreqArc,
  zoomNyquistBounds,
  type LiveBatchRowItem,
  type ZoomBox,
} from '../../eis/spectrumState';
import type { BatchSummary, FitOutcome, LinKkResult, NativeDrtResult, SpectrumData } from '../../eis/types';

function fmtSci(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 1e-2 || abs >= 1e4)) return v.toExponential(digits - 1);
  return Number(v.toPrecision(digits)).toString();
}

function ticksWithStep(min: number, max: number, step: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || step <= 0) {
    return [0, 1];
  }
  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = start; t <= max + step * 1e-6; t += step) {
    const clean = Math.abs(t) < step * 1e-9 ? 0 : Number(t.toPrecision(10));
    ticks.push(clean);
    if (ticks.length > 20) break;
  }
  return ticks.length >= 2 ? ticks : [min, max];
}

function niceStep(span: number, targetCount = 5): number {
  if (!Number.isFinite(span) || span <= 1e-12) return 1;
  const rawStep = span / Math.max(2, targetCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  return (norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10) * mag;
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (Math.abs(max - min) < 1e-12) return [min - 1, min, min + 1];
  const step = niceStep(max - min, count);
  return ticksWithStep(min, max, step);
}

/**
 * Pick one common grid step so Z' and -Z'' share equal geometric tick intervals
 * whenever Nyquist 1:1 aspect ratio is enabled.
 */
function sharedNiceStep(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  plotW: number,
  plotH: number,
): number {
  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);
  const stepX = niceStep(spanX, 6);
  const stepY = niceStep(spanY, Math.max(4, Math.round((6 * plotH) / Math.max(plotW, 1))));
  return Math.max(stepX, stepY);
}

export const SERIES_PALETTE = [
  '#0891B2',
  '#EF4444',
  '#059669',
  '#D97706',
  '#8B5CF6',
  '#DB2777',
  '#3B82F6',
  '#EA580C',
];

// ============================================================================
// 1. Interactive Nyquist Plot (1:1 Lock, Box Zoom, High-Freq Focus, Multi-Overlay, SVG Export)
// ============================================================================

export function NyquistChart({
  spectrum,
  fit,
  splitIndices,
  canAdjustSplits = false,
  onSetSplitAtPoint,
  equalAspect,
  onToggleEqualAspect,
  overlayMode = false,
  onToggleOverlayMode,
  overlaySeries = [],
  totalSpectraCount = 0,
  onToggleOverlayKey,
  onSelectAllOverlay,
  onClearOverlay,
  fitsByKey = {},
  excludedIndices,
  onToggleExcludePoint,
  selectedPointIdx,
  onSelectPoint,
  compact = false,
}: {
  spectrum: SpectrumData;
  fit: FitOutcome | null;
  splitIndices?: number[];
  canAdjustSplits?: boolean;
  onSetSplitAtPoint?: (splitPos: number, pointIndex: number) => void;
  equalAspect: boolean;
  onToggleEqualAspect: () => void;
  overlayMode?: boolean;
  onToggleOverlayMode?: () => void;
  overlaySeries?: SpectrumData[];
  totalSpectraCount?: number;
  onToggleOverlayKey?: (key: string) => void;
  onSelectAllOverlay?: () => void;
  onClearOverlay?: () => void;
  fitsByKey?: Record<string, FitOutcome>;
  excludedIndices?: ReadonlySet<number>;
  onToggleExcludePoint?: (idx: number) => void;
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
  compact?: boolean;
}) {
  const svgWrapRef = useRef<HTMLDivElement | null>(null);
  const manualViewRef = useRef(false);
  const [measuredWidth, setMeasuredWidth] = useState(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [internalSelectedIdx, setInternalSelectedIdx] = useState<number | null>(null);
  const [zoomBox, setZoomBox] = useState<ZoomBox | null>(null);
  const [animBounds, setAnimBounds] = useState<ZoomBox | null>(null);
  const animRafRef = useRef<number | null>(null);
  const animBoundsRef = useRef<ZoomBox | null>(null);
  const [arcFocusActive, setArcFocusActive] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [panOrigin, setPanOrigin] = useState<{ x: number; y: number; box: ZoomBox } | null>(null);

  const activeSelectedIdx =
    selectedPointIdx !== undefined ? selectedPointIdx : internalSelectedIdx;
  const selectPoint = (idx: number | null) => {
    if (onSelectPoint) onSelectPoint(idx);
    else setInternalSelectedIdx(idx);
  };

  useEffect(() => {
    if (compact) return undefined;
    const el = svgWrapRef.current;
    if (!el) return undefined;
    const updateWidth = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w >= 260) {
        setMeasuredWidth((prev) => (Math.abs(prev - w) >= 2 ? w : prev));
      }
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact]);

  const W = compact ? 420 : measuredWidth;
  const H = compact ? 250 : Math.round(Math.min(440, Math.max(300, W * 0.58)));
  const pad = compact ? { l: 50, r: 12, t: 12, b: 34 } : { l: 60, r: 16, t: 16, b: 40 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const activeSeries =
    overlayMode && overlaySeries.length > 0 ? overlaySeries : [spectrum];

  const splits = !overlayMode
    ? (splitIndices ?? []).filter((idx) => idx >= 0 && idx < spectrum.freq_hz.length)
    : [];

  // Base default arc focus strictly on intrinsic spectrum geometry so dragging splits never rescales the viewport
  const defaultArcDecision = useMemo(
    () => shouldDefaultFocusHighFreqArc(spectrum, undefined, equalAspect, plotW / plotH),
    [spectrum, equalAspect, plotW, plotH],
  );

  const cancelViewportAnim = () => {
    if (animRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
    setAnimBounds(null);
  };

  useEffect(() => {
    manualViewRef.current = false;
    cancelViewportAnim();
    setHoverIdx(null);
    if (selectedPointIdx === undefined) setInternalSelectedIdx(null);
  }, [spectrum.metadata.file_path, selectedPointIdx]);

  useEffect(() => () => cancelViewportAnim(), []);

  // Release pan cleanly even if mouse is released outside the SVG
  useEffect(() => {
    if (panOrigin === null) return undefined;
    const onWinUp = () => {
      setPanOrigin(null);
    };
    window.addEventListener('mouseup', onWinUp);
    return () => window.removeEventListener('mouseup', onWinUp);
  }, [panOrigin]);

  // Default to high-frequency arc view for long diffusion tails unless user manually changed view
  useEffect(() => {
    if (overlayMode) {
      setArcFocusActive(false);
      setZoomBox(null);
      return;
    }
    if (manualViewRef.current) {
      if (arcFocusActive) {
        const next = computeHighFreqFocusBounds(spectrum, undefined, equalAspect, plotW / plotH);
        setZoomBox(next);
      }
      return;
    }
    if (defaultArcDecision.shouldFocus && defaultArcDecision.focusBounds) {
      setArcFocusActive(true);
      setZoomBox(defaultArcDecision.focusBounds);
    } else {
      setArcFocusActive(false);
      setZoomBox(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spectrum.metadata.file_path, equalAspect, overlayMode, defaultArcDecision]);

  const autoBounds = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const scanSeries = (reArr: readonly number[], imArr: readonly number[]) => {
      const n = Math.min(reArr.length, imArr.length);
      for (let i = 0; i < n; i += 1) {
        const rx = reArr[i];
        const ry = -imArr[i];
        if (Number.isFinite(rx)) {
          if (rx < minX) minX = rx;
          if (rx > maxX) maxX = rx;
        }
        if (Number.isFinite(ry)) {
          if (ry < minY) minY = ry;
          if (ry > maxY) maxY = ry;
        }
      }
    };
    for (const sp of activeSeries) {
      scanSeries(sp.z_real_ohm, sp.z_imag_ohm);
      const spFit = overlayMode ? fitsByKey[sp.metadata.file_path] : fit;
      if (spFit?.predicted_real_ohm && spFit?.predicted_imag_ohm) {
        scanSeries(spFit.predicted_real_ohm, spFit.predicted_imag_ohm);
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
      minX = 0;
      maxX = 1;
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
      minY = 0;
      maxY = 1;
    }

    const dx = Math.max((maxX - minX) * 0.06, 1e-3);
    const dy = Math.max((maxY - minY) * 0.08, 1e-3);
    minX = minX >= 0 ? Math.max(0, minX - dx * 0.5) : minX - dx;
    maxX += dx;
    minY = minY >= 0 ? 0 : minY - dy;
    maxY += dy;

    return enforceNyquistEqualAspectBounds({ minX, maxX, minY, maxY }, equalAspect, plotW / plotH);
  }, [activeSeries, fit, fitsByKey, overlayMode, equalAspect, plotW, plotH]);

  const targetBounds = useMemo(
    () => (zoomBox ? enforceNyquistEqualAspectBounds(zoomBox, equalAspect, plotW / plotH) : autoBounds),
    [zoomBox, autoBounds, equalAspect, plotW, plotH],
  );
  const bounds = animBounds ?? targetBounds;
  animBoundsRef.current = bounds;

  const toX = (x: number) => pad.l + ((x - bounds.minX) / (bounds.maxX - bounds.minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - bounds.minY) / (bounds.maxY - bounds.minY || 1)) * plotH;
  const fromX = (px: number) => bounds.minX + ((px - pad.l) / plotW) * (bounds.maxX - bounds.minX);
  const fromY = (py: number) => bounds.minY + ((pad.t + plotH - py) / plotH) * (bounds.maxY - bounds.minY);

  const animateViewportTo = (nextBox: ZoomBox | null, aspect = equalAspect) => {
    if (animRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
    const reduced =
      compact ||
      typeof window === 'undefined' ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const to = nextBox
      ? enforceNyquistEqualAspectBounds(nextBox, aspect, plotW / plotH)
      : enforceNyquistEqualAspectBounds(autoBounds, aspect, plotW / plotH);
    const from = animBoundsRef.current ?? bounds;
    setZoomBox(nextBox);
    if (reduced) {
      setAnimBounds(null);
      return;
    }
    const startTime = performance.now();
    const durationMs = 200;
    const step = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        animRafRef.current = null;
        setAnimBounds(null);
        return;
      }
      setAnimBounds({
        minX: from.minX + (to.minX - from.minX) * ease,
        maxX: from.maxX + (to.maxX - from.maxX) * ease,
        minY: from.minY + (to.minY - from.minY) * ease,
        maxY: from.maxY + (to.maxY - from.maxY) * ease,
      });
      animRafRef.current = window.requestAnimationFrame(step);
    };
    setAnimBounds(from);
    animRafRef.current = window.requestAnimationFrame(step);
  };

  const { xTicks, yTicks } = useMemo(() => {
    if (equalAspect) {
      const step = sharedNiceStep(bounds.minX, bounds.maxX, bounds.minY, bounds.maxY, plotW, plotH);
      return {
        xTicks: ticksWithStep(bounds.minX, bounds.maxX, step),
        yTicks: ticksWithStep(bounds.minY, bounds.maxY, step),
      };
    }
    return {
      xTicks: niceTicks(bounds.minX, bounds.maxX, 6),
      yTicks: niceTicks(bounds.minY, bounds.maxY, 5),
    };
  }, [bounds, equalAspect, plotW, plotH]);

  const toggleFocusHighFreqArc = () => {
    manualViewRef.current = true;
    if (arcFocusActive) {
      setArcFocusActive(false);
      animateViewportTo(null);
      return;
    }
    const next = computeHighFreqFocusBounds(spectrum, splits, equalAspect, plotW / plotH);
    if (next) {
      setArcFocusActive(true);
      animateViewportTo(next);
    }
  };

  const switchToFullSpectrum = () => {
    manualViewRef.current = true;
    setArcFocusActive(false);
    animateViewportTo(null);
  };

  const getSvgCoords = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    const y = ((e.clientY - rect.top) / rect.height) * H;
    return { x, y };
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = getSvgCoords(e);
    if (pt.x < pad.l || pt.x > pad.l + plotW || pt.y < pad.t || pt.y > pad.t + plotH) return;
    // Right button, middle button, or Alt+Left starts 0ms direct pan, interrupting any animation
    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      cancelViewportAnim();
      manualViewRef.current = true;
      setArcFocusActive(false);
      setPanOrigin({ x: pt.x, y: pt.y, box: bounds });
      return;
    }
    if (e.button !== 0 || compact) return;
    cancelViewportAnim();
    setDragStart(pt);
    setDragCurrent(pt);
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = getSvgCoords(e);
    if (panOrigin) {
      const dxPx = pt.x - panOrigin.x;
      const dyPx = pt.y - panOrigin.y;
      const spanX = panOrigin.box.maxX - panOrigin.box.minX;
      const spanY = panOrigin.box.maxY - panOrigin.box.minY;
      const dxData = -(dxPx / plotW) * spanX;
      const dyData = (dyPx / plotH) * spanY;
      setZoomBox(panNyquistBounds(panOrigin.box, dxData, dyData));
      return;
    }
    if (!dragStart) return;
    setDragCurrent(pt);
  };

  const handleMouseUp = () => {
    if (panOrigin) {
      setPanOrigin(null);
      return;
    }
    if (dragStart && dragCurrent) {
      const dx = Math.abs(dragCurrent.x - dragStart.x);
      const dy = Math.abs(dragCurrent.y - dragStart.y);
      if (dx > 28 && dy > 28) {
        const x1 = fromX(Math.min(dragStart.x, dragCurrent.x));
        const x2 = fromX(Math.max(dragStart.x, dragCurrent.x));
        const y1 = fromY(Math.max(dragStart.y, dragCurrent.y));
        const y2 = fromY(Math.min(dragStart.y, dragCurrent.y));
        const minAllowSpanX = Math.max((autoBounds.maxX - autoBounds.minX) * 0.03, 0.2);
        const minAllowSpanY = Math.max((autoBounds.maxY - autoBounds.minY) * 0.03, 0.2);
        if (x2 - x1 >= minAllowSpanX && y2 - y1 >= minAllowSpanY) {
          manualViewRef.current = true;
          setArcFocusActive(false);
          setZoomBox(
            enforceNyquistEqualAspectBounds(
              { minX: x1, maxX: x2, minY: y1, maxY: y2 },
              equalAspect,
              plotW / plotH,
            ),
          );
        }
      }
    }
    setDragStart(null);
    setDragCurrent(null);
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    if (compact || !(e.ctrlKey || e.metaKey)) return;
    const pt = getSvgCoords(e);
    if (pt.x < pad.l || pt.x > pad.l + plotW || pt.y < pad.t || pt.y > pad.t + plotH) return;
    e.preventDefault();
    cancelViewportAnim();
    const scaleFactor = e.deltaY < 0 ? 0.85 : 1.18;
    const next = zoomNyquistBounds(
      bounds,
      autoBounds,
      fromX(pt.x),
      fromY(pt.y),
      scaleFactor,
      equalAspect,
      plotW / plotH,
    );
    manualViewRef.current = true;
    setArcFocusActive(false);
    setZoomBox(next);
  };

  const inspectPointIdx =
    hoverIdx !== null ? hoverIdx : activeSelectedIdx !== null ? activeSelectedIdx : null;

  const clipId = compact ? 'ecm-nyquist-clip-compact' : 'ecm-nyquist-clip';

  return (
    <div className={`ecm-chart-card ${compact ? 'ecm-chart-card--compact' : ''}`}>
      <div className="ecm-chart-card__head">
        <div>
          <strong>{compact ? '当前选中谱图预览' : 'Nyquist 复平面阻抗图'}</strong>
          {!compact && (
            <span>
              {canAdjustSplits && splits.length > 0
                ? 'Ctrl+滚轮缩放 · 右键平移 · 框选放大 · 图下双滑块精调分界 · 点击频点操作'
                : 'Ctrl+滚轮缩放 · 右键平移 · 框选放大 · 双击/点按钮复位'}
            </span>
          )}
        </div>
        <div className="ecm-chart-card__legend">
          {!compact && totalSpectraCount > 1 && onToggleOverlayMode && (
            <button
              type="button"
              className={`ecm-chip-btn ${overlayMode ? 'is-active' : ''}`}
              onClick={() => {
                manualViewRef.current = false;
                setArcFocusActive(false);
                setZoomBox(null);
                onToggleOverlayMode();
              }}
              title="按需叠加左侧队列中勾选的谱图与拟合曲线"
            >
              按需叠图 ({overlaySeries.length}/{totalSpectraCount})
            </button>
          )}
          {!overlayMode && (
            <button
              type="button"
              className={`ecm-chip-btn ${arcFocusActive ? 'is-active' : ''}`}
              onClick={toggleFocusHighFreqArc}
              title="切换高频弧区放大 / 全谱视图（仅改变视图显示，不改变拟合频段）"
            >
              <ZoomIn size={12} />
              {arcFocusActive ? '高频弧区' : '放大弧区'}
            </button>
          )}
          {zoomBox && (
            <button
              type="button"
              className="ecm-chip-btn is-active"
              onClick={switchToFullSpectrum}
            >
              <Maximize2 size={12} />
              全谱视图
            </button>
          )}
          {!compact && (
            <button
              type="button"
              className={`ecm-chip-btn ${equalAspect ? 'is-active' : ''}`}
              onClick={onToggleEqualAspect}
              title="锁定实部 Z′ 与虚部 −Z″ 等比例 1:1 坐标"
            >
              1:1
            </button>
          )}
        </div>
      </div>

      {overlayMode && (
        <div className="ecm-overlay-legend">
          {overlaySeries.map((sp, idx) => {
            const c = extractSpectrumCoords(sp.metadata.file_path);
            return (
              <span
                key={`${sp.metadata.file_path}-${idx}`}
                className="ecm-legend-chip"
                style={onToggleOverlayKey ? { cursor: 'pointer' } : undefined}
                title="点击移出叠图"
                onClick={() => onToggleOverlayKey?.(sp.metadata.file_path)}
              >
                <i style={{ background: SERIES_PALETTE[idx % SERIES_PALETTE.length] }} />
                {c.shortLabel} ×
              </span>
            );
          })}
          {onSelectAllOverlay && (
            <button type="button" className="ecm-chip-btn" onClick={onSelectAllOverlay}>
              全选
            </button>
          )}
          {onClearOverlay && (
            <button type="button" className="ecm-chip-btn" onClick={onClearOverlay}>
              仅看当前
            </button>
          )}
        </div>
      )}

      <div className="ecm-svg-wrap" ref={svgWrapRef}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label="Nyquist plot"
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onWheel={handleWheel}
          onContextMenu={(ev) => {
            if (!compact) ev.preventDefault();
          }}
          onDoubleClick={switchToFullSpectrum}
          style={{ userSelect: 'none', cursor: panOrigin ? 'grabbing' : undefined }}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={pad.l} y={pad.t} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {/* Adaptive plot canvas (dark instrument / white paper) via CSS variables */}
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />

          {/* Grid & Ticks */}
          {xTicks.map((t) => (
            <g key={`gx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={toX(t)} y={pad.t + plotH + 16} textAnchor="middle" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 4)}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={`gy-${t}`}>
              <line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" />
              <line x1={pad.l - 4} y1={toY(t)} x2={pad.l} y2={toY(t)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={pad.l - 8} y={toY(t) + 4} textAnchor="end" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 4)}
              </text>
            </g>
          ))}

          <g clipPath={`url(#${clipId})`}>
            {splits.length >= 1 && (() => {
              const buildSegmentPath = (fromIdx: number, toIdx: number) => {
                const start = Math.max(0, fromIdx);
                const end = Math.min(spectrum.z_real_ohm.length - 1, toIdx);
                if (end <= start) return '';
                const cmds: string[] = [];
                for (let i = start; i <= end; i += 1) {
                  const re = spectrum.z_real_ohm[i];
                  const im = -spectrum.z_imag_ohm[i];
                  if (!Number.isFinite(re) || !Number.isFinite(im)) continue;
                  cmds.push(`${cmds.length === 0 ? 'M' : 'L'}${toX(re).toFixed(2)},${toY(im).toFixed(2)}`);
                }
                return cmds.join(' ');
              };

              const renderSplitMarker = (splitPos: number, ptIdx: number, color: string) => {
                const sx = toX(spectrum.z_real_ohm[ptIdx]);
                const sy = toY(-spectrum.z_imag_ohm[ptIdx]);
                const freqHz = spectrum.freq_hz[ptIdx];
                return (
                  <g key={`sp-guide-${splitPos}`}>
                    <line
                      x1={sx}
                      y1={pad.t}
                      x2={sx}
                      y2={pad.t + plotH}
                      stroke={color}
                      strokeWidth={1.1}
                      strokeDasharray="4 3"
                      strokeOpacity={0.55}
                    />
                    <circle
                      cx={sx}
                      cy={sy}
                      r={6.5}
                      fill="var(--ecm-plot-marker-bg)"
                      stroke={color}
                      strokeWidth={2.4}
                    >
                      <title>{`分界 ${splitPos + 1}: #${ptIdx + 1} (${fmtSci(freqHz, 3)} Hz)`}</title>
                    </circle>
                  </g>
                );
              };

              const s1 = splits[0];
              const lastIdx = spectrum.z_real_ohm.length - 1;
              if (splits.length === 1) {
                const d1 = buildSegmentPath(0, s1);
                const d2 = buildSegmentPath(s1, lastIdx);
                return (
                  <g>
                    {d1 && <path d={d1} fill="none" stroke="#0284C7" strokeWidth="2.2" strokeOpacity="0.85" />}
                    {d2 && <path d={d2} fill="none" stroke="#059669" strokeWidth="2.2" strokeOpacity="0.85" />}
                    {renderSplitMarker(0, s1, '#0284C7')}
                  </g>
                );
              }
              const s2 = splits[1];
              const hi = Math.min(s1, s2);
              const lo = Math.max(s1, s2);
              const d1 = buildSegmentPath(0, hi);
              const d2 = buildSegmentPath(hi, lo);
              const d3 = buildSegmentPath(lo, lastIdx);
              return (
                <g>
                  {d1 && <path d={d1} fill="none" stroke="#0284C7" strokeWidth="2.2" strokeOpacity="0.85" />}
                  {d2 && <path d={d2} fill="none" stroke="#D97706" strokeWidth="2.2" strokeOpacity="0.85" />}
                  {d3 && <path d={d3} fill="none" stroke="#059669" strokeWidth="2.2" strokeOpacity="0.85" />}
                  {renderSplitMarker(0, hi, '#0284C7')}
                  {renderSplitMarker(1, lo, '#D97706')}
                </g>
              );
            })()}

            {bounds.minY < 0 && (
              <line x1={pad.l} y1={toY(0)} x2={pad.l + plotW} y2={toY(0)} stroke="var(--ecm-plot-zero)" strokeDasharray="3 3" />
            )}

            {/* Render Single or Multi-Overlay Spectra */}
            {activeSeries.map((sp, sIdx) => {
              const color = overlayMode ? SERIES_PALETTE[sIdx % SERIES_PALETTE.length] : '#0891B2';
              const fitColor = overlayMode ? color : '#EF4444';
              const spFit = overlayMode ? fitsByKey[sp.metadata.file_path] ?? null : fit;
              const fitD =
                spFit?.predicted_real_ohm && spFit?.predicted_imag_ohm
                  ? spFit.predicted_real_ohm
                      .map((re, i) => {
                        const im = -spFit.predicted_imag_ohm![i];
                        if (!Number.isFinite(re) || !Number.isFinite(im)) return '';
                        return `${i === 0 ? 'M' : 'L'}${toX(re).toFixed(2)},${toY(im).toFixed(2)}`;
                      })
                      .filter(Boolean)
                      .join(' ')
                  : '';
              const rawConnectD = overlayMode && !fitD
                ? sp.z_real_ohm
                    .map((re, i) => `${i === 0 ? 'M' : 'L'}${toX(re).toFixed(2)},${toY(-sp.z_imag_ohm[i]).toFixed(2)}`)
                    .join(' ')
                : '';

              return (
                <g key={`${sp.metadata.file_path}-${sIdx}`}>
                  {rawConnectD && <path d={rawConnectD} fill="none" stroke={color} strokeWidth="1.4" strokeOpacity="0.7" />}
                  {fitD && <path d={fitD} fill="none" stroke={fitColor} strokeWidth="2.3" />}
                  {sp.z_real_ohm.map((re, i) => {
                    const im = -sp.z_imag_ohm[i];
                    if (!Number.isFinite(re) || !Number.isFinite(im)) return null;
                    const isHover = !overlayMode && hoverIdx === i;
                    const isSelected = !overlayMode && activeSelectedIdx === i;
                    const isSplit = !overlayMode && splits.includes(i);
                    const splitColor =
                      splits.length >= 2 && i === Math.max(splits[0], splits[1])
                        ? '#D97706'
                        : '#0284C7';
                    const isExcluded = !overlayMode && Boolean(excludedIndices?.has(i));
                    const cx = toX(re);
                    const cy = toY(im);
                    return (
                      <g
                        key={i}
                        onMouseEnter={() => !overlayMode && setHoverIdx(i)}
                        onMouseLeave={() => !overlayMode && setHoverIdx(null)}
                        onClick={(ev) => {
                          if (!overlayMode) {
                            ev.stopPropagation();
                            selectPoint(activeSelectedIdx === i ? null : i);
                          }
                        }}
                        style={{ cursor: !overlayMode ? 'pointer' : 'crosshair' }}
                      >
                        {isSelected && (
                          <circle
                            cx={cx}
                            cy={cy}
                            r={8}
                            fill="rgba(14, 165, 233, 0.2)"
                            stroke="#0EA5E9"
                            strokeWidth={1.8}
                          />
                        )}
                        <circle
                          cx={cx}
                          cy={cy}
                          r={isSelected ? 5.2 : isHover ? 4.8 : isSplit ? 4.4 : overlayMode ? 2.6 : 3.4}
                          fill={
                            isExcluded
                              ? 'var(--ecm-plot-marker-bg)'
                              : isSplit
                                ? splitColor
                                : isSelected || isHover
                                  ? '#0EA5E9'
                                  : color
                          }
                          stroke={
                            isExcluded
                              ? '#EA580C'
                              : isSelected || isHover || isSplit
                                ? 'var(--ecm-plot-marker-bg)'
                                : 'none'
                          }
                          strokeWidth={isExcluded ? 1.5 : 1.4}
                          strokeDasharray={isExcluded ? '2 1' : undefined}
                          opacity={isExcluded ? 0.72 : 1}
                        />
                        {isExcluded && (
                          <path
                            d={`M${cx - 2.9},${cy - 2.9} L${cx + 2.9},${cy + 2.9} M${cx + 2.9},${cy - 2.9} L${cx - 2.9},${cy + 2.9}`}
                            stroke="#EA580C"
                            strokeWidth="1.4"
                          />
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {/* Box Zoom Rubberband */}
            {dragStart && dragCurrent && (
              <rect
                x={Math.min(dragStart.x, dragCurrent.x)}
                y={Math.min(dragStart.y, dragCurrent.y)}
                width={Math.abs(dragCurrent.x - dragStart.x)}
                height={Math.abs(dragCurrent.y - dragStart.y)}
                fill="rgba(14, 165, 233, 0.16)"
                stroke="#0EA5E9"
                strokeDasharray="4 2"
              />
            )}
          </g>

          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />

          <text x={pad.l + plotW / 2} y={H - 5} textAnchor="middle" className="ecm-axis-label ecm-axis-label--light">
            Z′ / Ω
          </text>
          <text
            x={15}
            y={pad.t + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 15 ${pad.t + plotH / 2})`}
            className="ecm-axis-label ecm-axis-label--light"
          >
            −Z″ / Ω
          </text>
        </svg>

        {!compact && !overlayMode && (
          inspectPointIdx !== null && spectrum.freq_hz[inspectPointIdx] !== undefined ? (() => {
            const isInspectedSelected = activeSelectedIdx === inspectPointIdx;
            const isExcluded = Boolean(excludedIndices?.has(inspectPointIdx));
            const hasActions = Boolean(
              isInspectedSelected &&
                (onToggleExcludePoint ||
                  (canAdjustSplits && onSetSplitAtPoint && splits.length > 0) ||
                  activeSelectedIdx !== null),
            );
            return (
              <div className={`ecm-point-inspector ${isInspectedSelected ? 'is-pinned' : ''}`}>
                <div className="ecm-point-inspector__coords">
                  <strong>#{inspectPointIdx + 1}</strong>
                  <span>f = {fmtSci(spectrum.freq_hz[inspectPointIdx], 4)} Hz</span>
                  <span>Z′ = {fmtSci(spectrum.z_real_ohm[inspectPointIdx], 4)} Ω</span>
                  <span>−Z″ = {fmtSci(-spectrum.z_imag_ohm[inspectPointIdx], 4)} Ω</span>
                  {!hasActions && <span>|Z| = {fmtSci(spectrum.z_mod_ohm[inspectPointIdx], 4)} Ω</span>}
                  {isExcluded && <span className="ecm-badge-excluded">已排除</span>}
                </div>
                {hasActions ? (
                  <div className="ecm-point-inspector__actions">
                    {canAdjustSplits && onSetSplitAtPoint && splits.length >= 1 && (
                      <button
                        type="button"
                        className={`ecm-chip-btn ${splits[0] === inspectPointIdx ? 'is-active' : ''}`}
                        onClick={() => onSetSplitAtPoint(0, inspectPointIdx)}
                        title="将当前频点设为第一段与第二段的分界点"
                      >
                        分界1
                      </button>
                    )}
                    {canAdjustSplits && onSetSplitAtPoint && splits.length >= 2 && (
                      <button
                        type="button"
                        className={`ecm-chip-btn ${splits[1] === inspectPointIdx ? 'is-active' : ''}`}
                        onClick={() => onSetSplitAtPoint(1, inspectPointIdx)}
                        title="将当前频点设为第二段与扩散尾段的分界点"
                      >
                        分界2
                      </button>
                    )}
                    {onToggleExcludePoint && (
                      <button
                        type="button"
                        className={`ecm-chip-btn ${isExcluded ? 'is-active' : 'is-danger'}`}
                        onClick={() => onToggleExcludePoint(inspectPointIdx)}
                      >
                        {isExcluded ? '恢复该点' : '排除该点'}
                      </button>
                    )}
                    {activeSelectedIdx !== null && (
                      <button
                        type="button"
                        className="ecm-chip-btn"
                        onClick={() => selectPoint(null)}
                      >
                        取消
                      </button>
                    )}
                  </div>
                ) : (
                  <span style={{ color: 'var(--ecm-muted)', fontSize: 11 }}>
                    点击该频点锁定操作
                  </span>
                )}
              </div>
            );
          })() : (
            <div className="ecm-point-inspector is-idle">
              <span>移动指针查看频点坐标 · 点击频点可锁定、设为分界或排除异常点（再次点击取消锁定）</span>
            </div>
          )
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 2. Bode Magnitude & Phase Plot
// ============================================================================

export function BodeChart({
  spectrum,
  fit,
  mode,
  selectedPointIdx,
  onSelectPoint,
}: {
  spectrum: SpectrumData;
  fit: FitOutcome | null;
  mode: 'magnitude' | 'phase';
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
}) {
  const [hoverSpecIdx, setHoverSpecIdx] = useState<number | null>(null);

  const W = 380;
  const H = 216;
  const pad = { l: 58, r: 16, t: 16, b: 38 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const { ptsExp, ptsFit, minX, maxX, minY, maxY } = useMemo(() => {
    const exp: Array<{ lx: number; y: number; specIdx: number; freq: number; rawVal: number }> = [];
    for (let i = 0; i < spectrum.freq_hz.length; i++) {
      const f = spectrum.freq_hz[i];
      if (!Number.isFinite(f) || f <= 0) continue;
      const lx = Math.log10(f);
      const rawVal = mode === 'magnitude' ? spectrum.z_mod_ohm[i] : -spectrum.phase_deg[i];
      const y = mode === 'magnitude' ? Math.log10(Math.max(rawVal, 1e-9)) : rawVal;
      if (Number.isFinite(y)) exp.push({ lx, y, specIdx: i, freq: f, rawVal });
    }
    const fp: Array<[number, number]> = [];
    if (fit?.predicted_real_ohm && fit?.predicted_imag_ohm) {
      for (let i = 0; i < spectrum.freq_hz.length; i++) {
        const f = spectrum.freq_hz[i];
        const re = fit.predicted_real_ohm[i];
        const im = fit.predicted_imag_ohm[i];
        if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(re) || !Number.isFinite(im)) continue;
        const lx = Math.log10(f);
        const y =
          mode === 'magnitude'
            ? Math.log10(Math.max(Math.hypot(re, im), 1e-9))
            : -(Math.atan2(im, re) * 180) / Math.PI;
        if (Number.isFinite(y)) fp.push([lx, y]);
      }
    }
    const allX = [...exp.map((p) => p.lx), ...fp.map((p) => p[0])];
    const allY = [...exp.map((p) => p.y), ...fp.map((p) => p[1])];
    const [x0, x1] = allX.length ? arrayMinMax(allX, -2, 5) : [-2, 5];
    let [y0, y1] = allY.length ? arrayMinMax(allY, 0, 1) : [0, 1];
    const padY = Math.max((y1 - y0) * 0.1, 0.2);
    y0 -= padY;
    y1 += padY;
    return { ptsExp: exp, ptsFit: fp, minX: x0, maxX: x1, minY: y0, maxY: y1 };
  }, [spectrum, fit, mode]);

  const toX = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * plotW;
  const toY = (y: number) => pad.t + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;

  const xTicks = useMemo(() => niceTicks(minX, maxX, 5), [minX, maxX]);
  const yTicks = useMemo(() => niceTicks(minY, maxY, 4), [minY, maxY]);

  const fitD = ptsFit
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p[0]).toFixed(2)},${toY(p[1]).toFixed(2)}`)
    .join(' ');

  const activeSpecIdx = hoverSpecIdx !== null ? hoverSpecIdx : selectedPointIdx ?? null;
  const activePoint =
    activeSpecIdx !== null ? ptsExp.find((p) => p.specIdx === activeSpecIdx) ?? null : null;

  return (
    <div className="ecm-chart-card ecm-chart-card--compact">
      <div className="ecm-chart-card__head">
        <div>
          <strong>{mode === 'magnitude' ? 'Bode 模值图' : 'Bode 相频图'}</strong>
          <span>{mode === 'magnitude' ? '|Z| (Ω) vs log₁₀f' : '−Phase (°) vs log₁₀f'}</span>
        </div>
      </div>
      <div className="ecm-svg-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="ecm-svg"
          role="img"
          aria-label={mode === 'magnitude' ? 'Bode magnitude plot' : 'Bode phase plot'}
        >
          <rect x={0} y={0} width={W} height={H} rx={6} fill="var(--ecm-plot-frame)" />
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="var(--ecm-plot-canvas)" />
          {xTicks.map((t) => (
            <g key={`bx-${t}`}>
              <line x1={toX(t)} y1={pad.t} x2={toX(t)} y2={pad.t + plotH} stroke="var(--ecm-plot-grid)" />
              <line x1={toX(t)} y1={pad.t + plotH} x2={toX(t)} y2={pad.t + plotH + 4} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={toX(t)} y={pad.t + plotH + 15} textAnchor="middle" className="ecm-axis-tick ecm-axis-tick--light">
                {fmtSci(t, 3)}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={`by-${t}`}>
              <line x1={pad.l} y1={toY(t)} x2={pad.l + plotW} y2={toY(t)} stroke="var(--ecm-plot-grid)" />
              <line x1={pad.l - 4} y1={toY(t)} x2={pad.l} y2={toY(t)} stroke="var(--ecm-plot-axis)" strokeWidth="1.1" />
              <text x={pad.l - 8} y={toY(t) + 3.5} textAnchor="end" className="ecm-axis-tick ecm-axis-tick--light">
                {mode === 'magnitude' ? fmtSci(Math.pow(10, t), 3) : fmtSci(t, 3)}
              </text>
            </g>
          ))}
          <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--ecm-plot-axis)" strokeWidth="1.25" />
          <text x={pad.l + plotW / 2} y={H - 4} textAnchor="middle" className="ecm-axis-label ecm-axis-label--light">
            log₁₀(f / Hz)
          </text>
          {activePoint && (
            <line
              x1={toX(activePoint.lx)}
              y1={pad.t}
              x2={toX(activePoint.lx)}
              y2={pad.t + plotH}
              stroke="#0EA5E9"
              strokeWidth="1.1"
              strokeDasharray="3 2"
              strokeOpacity="0.65"
            />
          )}
          {fitD && <path d={fitD} fill="none" stroke="#EF4444" strokeWidth="2.1" />}
          {ptsExp.map((p) => {
            const isSel = selectedPointIdx === p.specIdx;
            const isHov = hoverSpecIdx === p.specIdx;
            return (
              <circle
                key={p.specIdx}
                cx={toX(p.lx)}
                cy={toY(p.y)}
                r={isSel ? 4.4 : isHov ? 3.8 : 2.6}
                fill={isSel || isHov ? '#0EA5E9' : '#0891B2'}
                stroke={isSel || isHov ? 'var(--ecm-plot-marker-bg)' : 'none'}
                strokeWidth={1.2}
                style={{ cursor: onSelectPoint ? 'pointer' : 'default' }}
                onMouseEnter={() => setHoverSpecIdx(p.specIdx)}
                onMouseLeave={() => setHoverSpecIdx(null)}
                onClick={() => onSelectPoint?.(isSel ? null : p.specIdx)}
              />
            );
          })}
        </svg>
        {activePoint ? (
          <div className="ecm-hover-readout">
            <span>#{activePoint.specIdx + 1}</span>
            <span>f = {fmtSci(activePoint.freq, 4)} Hz</span>
            <span>
              {mode === 'magnitude'
                ? `|Z| = ${fmtSci(activePoint.rawVal, 4)} Ω`
                : `−Phase = ${fmtSci(activePoint.rawVal, 3)}°`}
            </span>
          </div>
        ) : (
          <div className="ecm-hover-readout is-idle">
            <span>悬停或点击频点与 Nyquist 图联动定位</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 3. Relative Residual Plot (Circuit Fit or Lin-KK)
// ============================================================================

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

// ============================================================================
// 4. Batch EIS Parameter Trend Plot (Supports Sequence # / Voltage V / Time min)
// ============================================================================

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

// ============================================================================
// 5. Built-in Native DRT Multi-Curve Plot (with SVG Export)
// ============================================================================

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
