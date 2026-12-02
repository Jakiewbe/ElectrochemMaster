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
  type ZoomBox,
} from '../../eis/spectrumState';
import type { FitOutcome, SpectrumData } from '../../eis/types';
import {
  SERIES_PALETTE,
  fmtSci,
  niceTicks,
  sharedNiceStep,
  ticksWithStep,
} from './plotAxis';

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
