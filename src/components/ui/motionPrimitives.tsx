import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function useReducedMotionPreference(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    onChange();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return reduced;
}

/**
 * Keeps an element mounted just long enough for its exit transition to finish,
 * while letting an open signal interrupt an in-flight exit cleanly.
 */
export function usePresence(
  open: boolean,
  exitDurationMs = 160,
): { mounted: boolean; phase: 'enter' | 'exit' } {
  const reducedMotion = useReducedMotionPreference();
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<'enter' | 'exit'>(open ? 'enter' : 'exit');

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (reducedMotion || exitDurationMs <= 0) {
        setPhase('enter');
        return undefined;
      }
      setPhase('enter');
      return undefined;
    }
    if (!mounted) return undefined;
    if (reducedMotion || exitDurationMs <= 0) {
      setMounted(false);
      setPhase('exit');
      return undefined;
    }
    setPhase('exit');
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, exitDurationMs);
    return () => window.clearTimeout(timer);
  }, [open, mounted, exitDurationMs, reducedMotion]);

  return { mounted: open ? true : mounted, phase: open ? 'enter' : phase };
}

export interface SlidingIndicatorMetrics {
  ready: boolean;
  animate: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Tracks the active element (`[data-tab-key="..."]`) inside a relatively
 * positioned container to drive a compositor-only sliding background pill.
 * Initial placement and container resizes snap at 0ms; active-key changes slide smoothly.
 */
export function useSlidingIndicator(
  containerRef: React.RefObject<HTMLElement | null>,
  activeKey: string | null | undefined,
  remeasureDeps: readonly unknown[] = [],
): SlidingIndicatorMetrics {
  const reducedMotion = useReducedMotionPreference();
  const [metrics, setMetrics] = useState<SlidingIndicatorMetrics>({
    ready: false,
    animate: false,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  const initializedKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !activeKey) {
      initializedKeyRef.current = null;
      setMetrics((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }

    const measure = (shouldAnimate: boolean) => {
      const candidates = container.querySelectorAll<HTMLElement>('[data-tab-key]');
      let target: HTMLElement | null = null;
      for (const el of candidates) {
        if (el.getAttribute('data-tab-key') === activeKey) {
          target = el;
          break;
        }
      }
      if (!target || target.offsetWidth === 0 || target.offsetHeight === 0) {
        setMetrics((prev) => (prev.ready ? { ...prev, ready: false } : prev));
        return;
      }
      const nextX = target.offsetLeft;
      const nextY = target.offsetTop;
      const nextW = target.offsetWidth;
      const nextH = target.offsetHeight;
      setMetrics((prev) => {
        if (
          prev.ready &&
          prev.x === nextX &&
          prev.y === nextY &&
          prev.width === nextW &&
          prev.height === nextH
        ) {
          return prev;
        }
        return {
          ready: true,
          animate: shouldAnimate && !reducedMotion,
          x: nextX,
          y: nextY,
          width: nextW,
          height: nextH,
        };
      });
    };

    const isKeyChange =
      initializedKeyRef.current !== null && initializedKeyRef.current !== activeKey;
    initializedKeyRef.current = activeKey;
    measure(isKeyChange);

    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      measure(false);
    });
    ro.observe(container);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, activeKey, reducedMotion, ...remeasureDeps]);

  return metrics;
}

export function SlidingIndicator({
  metrics,
  className = '',
}: {
  metrics: SlidingIndicatorMetrics;
  className?: string;
}) {
  if (!metrics.ready) return null;
  return (
    <span
      aria-hidden="true"
      className={`ecm-sliding-pill ${metrics.animate ? 'is-animated' : 'is-instant'} ${className}`.trim()}
      style={{
        width: `${metrics.width}px`,
        height: `${metrics.height}px`,
        transform: `translate3d(${metrics.x}px, ${metrics.y}px, 0)`,
      }}
    />
  );
}

export function CollapsibleSection({
  open,
  children,
  className = '',
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`ecm-collapsible ${open ? 'is-open' : 'is-closed'} ${className}`.trim()}
      aria-hidden={!open}
    >
      <div className="ecm-collapsible__inner">{children}</div>
    </div>
  );
}

export function CollapsibleChevron({ open }: { open: boolean }) {
  return (
    <ChevronDown
      size={14}
      aria-hidden="true"
      className={`ecm-chevron ${open ? 'is-open' : ''}`}
    />
  );
}

/**
 * Two-stage in-place confirmation for destructive bulk actions.
 * First click arms a localized danger prompt that auto-resets after 3.5s or Escape;
 * second click fires `onConfirm`.
 */
export function ConfirmActionButton({
  label,
  confirmLabel,
  onConfirm,
  disabled = false,
  className = 'ecm-btn ecm-btn--ghost',
  icon,
  confirmTimeoutMs = 3500,
  title,
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
  icon?: ReactNode;
  confirmTimeoutMs?: number;
  title?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (disabled) setConfirming(false);
  }, [disabled]);

  useEffect(() => {
    if (!confirming) return undefined;
    const timer = window.setTimeout(() => setConfirming(false), confirmTimeoutMs);
    const onPointerDown = (event: MouseEvent) => {
      if (buttonRef.current && !buttonRef.current.contains(event.target as Node)) {
        setConfirming(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setConfirming(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [confirming, confirmTimeoutMs]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`${className} ${confirming ? 'is-confirming-danger' : ''}`.trim()}
      disabled={disabled}
      title={confirming ? '再次点击确认执行（3.5 秒后自动取消）' : title}
      aria-live="polite"
      onClick={() => {
        if (!confirming) {
          setConfirming(true);
          return;
        }
        setConfirming(false);
        onConfirm();
      }}
    >
      {icon}
      <span>{confirming ? confirmLabel : label}</span>
    </button>
  );
}
