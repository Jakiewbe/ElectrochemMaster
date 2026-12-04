import { useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Upload, X } from 'lucide-react';
import { usePresence } from '../components/ui/motionPrimitives';

export interface ToastNotice {
  id: number;
  text: string;
  tone: 'info' | 'ok' | 'warn' | 'err';
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

export function WorkspaceSkeleton() {
  return (
    <div className="ecm-skeleton-wrap" aria-busy="true">
      <div className="ecm-skeleton-bar" />
      <div className="ecm-skeleton-grid">
        <div className="ecm-skeleton-card" />
        <div className="ecm-skeleton-card ecm-skeleton-card--tall" />
      </div>
    </div>
  );
}

export function GlobalDropOverlay({ active }: { active: boolean }) {
  const dropPresence = usePresence(active, 130);
  if (!dropPresence.mounted) return null;

  return (
    <div
      className={`ecm-drop-overlay ${dropPresence.phase === 'exit' ? 'is-exit' : ''}`}
      aria-hidden="true"
    >
      <div className="ecm-drop-overlay__card">
        <i className="ecm-icon-box" aria-hidden="true">
          <Upload size={18} strokeWidth={1.5} />
        </i>
        <strong>松开导入实验数据或工程归档</strong>
        <span>
          支持 EIS (.bin / .txt / .csv)、GITT / DCR (.ndax / .cex / .mpt / .csv / .txt / .tsv / .xlsx)、长循环与倍率 / 多扫速 CV / 恒压极化 CA (t+) / 平面 PITT、CC 分段及 .ecproject / .pulselab / .gittdcr 工程
        </span>
      </div>
    </div>
  );
}

export function AppToastBanner({
  toast,
  onDismiss,
}: {
  toast: ToastNotice | null;
  onDismiss: (id?: number) => void;
}) {
  const [toastHovered, setToastHovered] = useState(false);
  const lastToastRef = useRef<ToastNotice | null>(null);
  if (toast) lastToastRef.current = toast;
  const renderedToast = toast ?? lastToastRef.current;
  const toastPresence = usePresence(Boolean(toast), 160);

  useEffect(() => {
    if (!toast || toast.tone === 'err' || toastHovered) return undefined;
    const durationMs =
      toast.durationMs ?? (toast.actionLabel ? 6200 : toast.tone === 'warn' ? 7000 : 4200);
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [toast, toastHovered, onDismiss]);

  if (!toastPresence.mounted || !renderedToast) return null;

  return (
    <div
      className={`ecm-toast is-${renderedToast.tone} ${toastPresence.phase === 'exit' ? 'is-exit' : ''}`}
      role="status"
      onMouseEnter={() => setToastHovered(true)}
      onMouseLeave={() => setToastHovered(false)}
    >
      <i className="ecm-icon-box" aria-hidden="true">
        {renderedToast.tone === 'ok' ? (
          <CheckCircle2 size={18} strokeWidth={1.5} />
        ) : renderedToast.tone === 'warn' ? (
          <AlertTriangle size={18} strokeWidth={1.5} />
        ) : renderedToast.tone === 'err' ? (
          <AlertCircle size={18} strokeWidth={1.5} />
        ) : (
          <Info size={18} strokeWidth={1.5} />
        )}
      </i>
      <span>{renderedToast.text}</span>
      {renderedToast.actionLabel && renderedToast.onAction && (
        <button
          type="button"
          className="ecm-toast__action"
          onClick={() => {
            const act = renderedToast.onAction;
            onDismiss();
            act?.();
          }}
        >
          {renderedToast.actionLabel}
        </button>
      )}
      <button
        type="button"
        className="ecm-toast__close"
        onClick={() => onDismiss()}
        aria-label="关闭消息"
      >
        <i className="ecm-icon-box" aria-hidden="true">
          <X size={18} strokeWidth={1.5} />
        </i>
      </button>
    </div>
  );
}
