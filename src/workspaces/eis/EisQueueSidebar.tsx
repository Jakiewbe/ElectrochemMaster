import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  FilePlus2,
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
  Waves,
} from 'lucide-react';
import { ConfirmActionButton } from '../../components/ui/motionPrimitives';
import {
  formatSpectrumConditionTag,
  getSpectrumFitBadgeState,
  getSpectrumSettings,
  resolveSpectrumPotential,
  spectrumKey,
  type LiveBatchRowItem,
  type QueueSortMode,
} from '../../eis/spectrumState';
import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../../eis/types';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import { fmtEisVal, shortEisName } from './eisShared';

export interface EisQueueSidebarProps {
  spectra: SpectrumData[];
  filteredQueue: Array<{ spec: SpectrumData; idx: number }>;
  liveBatchItems: LiveBatchRowItem[];
  fitsByKey: Record<string, FitOutcome>;
  settingsByKey: Record<string, EisSpectrumSettings>;
  dirtyByKey: Record<string, boolean>;
  voltageOverrides: Record<string, string>;
  overlayKeySet: ReadonlySet<string>;
  selectedIdx: number | null;
  isQueueCollapsed: boolean;
  searchTerm: string;
  busyText: string | null;
  onToggleCollapse: () => void;
  onSearchTermChange: (value: string) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onSortQueue: (mode: QueueSortMode) => void;
  onMoveSelected: (delta: -1 | 1) => void;
  onRemoveSelected: () => void;
  onSelectIdx: (idx: number) => void;
  onToggleOverlayKey: (key: string) => void;
  onClearAll: () => void;
}

export function EisQueueSidebar({
  spectra,
  filteredQueue,
  liveBatchItems,
  fitsByKey,
  settingsByKey,
  dirtyByKey,
  voltageOverrides,
  overlayKeySet,
  selectedIdx,
  isQueueCollapsed,
  searchTerm,
  busyText,
  onToggleCollapse,
  onSearchTermChange,
  onImportFiles,
  onImportFolder,
  onSortQueue,
  onMoveSelected,
  onRemoveSelected,
  onSelectIdx,
  onToggleOverlayKey,
  onClearAll,
}: EisQueueSidebarProps) {
  return (
    <aside className="ecm-pane ecm-queue-pane">
      <div className="ecm-pane__header">
        {!isQueueCollapsed && (
          <div>
            <h2>阻抗谱队列</h2>
            <p>{spectra.length} 张谱图 · 支持拖放文件导入</p>
          </div>
        )}
        <button
          type="button"
          className="ecm-icon-btn"
          onClick={onToggleCollapse}
          title={isQueueCollapsed ? '展开阻抗谱队列' : '折叠阻抗谱队列（释放画布空间）'}
          aria-label={isQueueCollapsed ? '展开阻抗谱队列' : '折叠阻抗谱队列'}
          aria-expanded={!isQueueCollapsed}
        >
          {isQueueCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
        </button>
      </div>

      {isQueueCollapsed && (
        <div
          className="ecm-queue-collapsed-strip"
          title={`当前队列共 ${spectra.length} 张谱图`}
        >
          <span className="ecm-queue-collapsed-count">{spectra.length} 张谱图</span>
          <button
            type="button"
            className="ecm-icon-btn"
            onClick={onImportFiles}
            disabled={!!busyText}
            title="导入 EIS 文件"
            aria-label="导入 EIS 文件"
          >
            <FilePlus2 size={14} />
          </button>
        </div>
      )}

      <div className="ecm-queue-actions">
        <button
          type="button"
          className="ecm-btn ecm-btn--primary"
          onClick={onImportFiles}
          disabled={!!busyText}
        >
          <FilePlus2 size={15} />
          导入文件
        </button>
        {isTauriRuntime() && (
          <button type="button" className="ecm-btn" onClick={onImportFolder} disabled={!!busyText}>
            <FolderOpen size={15} />
            导入目录
          </button>
        )}
      </div>

      {spectra.length > 0 && (
        <div className="ecm-queue-toolbar">
          <input
            type="search"
            placeholder="按文件名筛选…"
            value={searchTerm}
            onChange={(e) => onSearchTermChange(e.target.value)}
            className="ecm-input ecm-input--sm"
          />
          <div className="ecm-icon-group">
            <button
              type="button"
              className="ecm-icon-btn"
              title="按文件名自然序整理（如 T5M < T10M < T100M）"
              onClick={() => onSortQueue('natural')}
              disabled={spectra.length < 2}
            >
              <ArrowUpDown size={14} />
            </button>
            <button
              type="button"
              className="ecm-icon-btn"
              title="上移"
              onClick={() => onMoveSelected(-1)}
              disabled={selectedIdx === null || selectedIdx === 0}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              className="ecm-icon-btn"
              title="下移"
              onClick={() => onMoveSelected(1)}
              disabled={selectedIdx === null || selectedIdx >= spectra.length - 1}
            >
              <ArrowDown size={14} />
            </button>
            <button
              type="button"
              className="ecm-icon-btn"
              title="移除选中"
              onClick={onRemoveSelected}
              disabled={selectedIdx === null}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      )}
      {spectra.length >= 2 && (
        <div className="ecm-queue-sort-row">
          <span>快速排序：</span>
          <button type="button" className="ecm-chip-btn" onClick={() => onSortQueue('natural')}>
            自然序
          </button>
          <button type="button" className="ecm-chip-btn" onClick={() => onSortQueue('time')}>
            按时间
          </button>
          <button type="button" className="ecm-chip-btn" onClick={() => onSortQueue('voltage')}>
            按偏压
          </button>
        </div>
      )}

      <div className="ecm-queue-list">
        {filteredQueue.length === 0 ? (
          <div className="ecm-empty-box">
            <Waves size={22} />
            <p>导入辰华 `.bin`、`.txt` 或三列 `.csv` 阻抗文件开始分析</p>
          </div>
        ) : (
          filteredQueue.map(({ spec, idx }) => {
            const name = shortEisName(spec.metadata.file_path);
            const k = spectrumKey(spec);
            const fit = fitsByKey[k];
            const itemSettings = getSpectrumSettings(settingsByKey, k);
            const badge = getSpectrumFitBadgeState(fit, itemSettings, dirtyByKey[k]);
            const pot = resolveSpectrumPotential(k, voltageOverrides);
            const active = idx === selectedIdx;
            const pillLabel =
              badge.state === 'stale'
                ? '待重算'
                : badge.state === 'ok'
                  ? '已拟合'
                  : badge.state === 'warn'
                    ? '警告'
                    : badge.state === 'failed'
                      ? '失败'
                      : null;
            const pillClass =
              badge.state === 'stale'
                ? 'warn'
                : badge.state === 'ok'
                  ? 'ok'
                  : badge.state === 'warn'
                    ? 'warn'
                    : 'err';
            return (
              <button
                key={`${k}-${idx}`}
                type="button"
                className={`ecm-queue-item ${active ? 'is-selected' : ''}`}
                onClick={() => onSelectIdx(idx)}
              >
                <div className="ecm-queue-item__top">
                  <input
                    type="checkbox"
                    className="ecm-queue-overlay-check"
                    checked={overlayKeySet.has(k)}
                    title="勾选加入多谱叠图"
                    aria-label={`勾选叠加 ${name}`}
                    onClick={(ev) => ev.stopPropagation()}
                    onChange={() => onToggleOverlayKey(k)}
                  />
                  <span className="ecm-queue-idx">#{idx + 1}</span>
                  <strong className="ecm-queue-name" title={name}>
                    {name}
                  </strong>
                  {pillLabel && (
                    <span className={`ecm-mini-pill is-${pillClass}`}>{pillLabel}</span>
                  )}
                </div>
                <div className="ecm-queue-item__meta">
                  <span>{spec.metadata.instrument_model || 'EIS'}</span>
                  <span>{spec.freq_hz.length} pts</span>
                  {(() => {
                    const rowMeta = liveBatchItems[idx];
                    const tag = rowMeta
                      ? formatSpectrumConditionTag(rowMeta.coords, rowMeta.potential)
                      : pot.source !== 'missing' && pot.voltageV !== null
                        ? `${pot.voltageV.toFixed(2)} V`
                        : null;
                    return tag ? <span className="ecm-mono">{tag}</span> : null;
                  })()}
                  {fit?.parameters.Rct !== undefined && (
                    <span className="ecm-mono">Rct={fmtEisVal(fit.parameters.Rct, 3)}Ω</span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>

      {spectra.length > 0 && (
        <div className="ecm-queue-footer">
          <ConfirmActionButton
            label="清空全部队列"
            confirmLabel={`确认清空 ${spectra.length} 张谱图？`}
            onConfirm={onClearAll}
            icon={<Trash2 size={13} />}
          />
        </div>
      )}
    </aside>
  );
}
