import { memo } from 'react';

export type SeriesVisibilityItem = {
  id: string;
  label: string;
  fullTitle?: string;
  color: string;
  meta?: string;
};

export type SeriesVisibilityBarProps = {
  label?: string;
  items: readonly SeriesVisibilityItem[];
  visibleIds: ReadonlySet<string>;
  onToggle: (id: string, options?: { solo?: boolean }) => void;
  onSelectAll: () => void;
  onInvert?: () => void;
  hint?: string;
  className?: string;
};

const CHIP_ACTION_TITLE = '点击显示/隐藏（并同步导出选择）；按住 Alt 点击或双击可单独查看此曲线';

export const SeriesVisibilityBar = memo(function SeriesVisibilityBar({
  label = '显示与导出曲线',
  items,
  visibleIds,
  onToggle,
  onSelectAll,
  onInvert,
  hint,
  className,
}: SeriesVisibilityBarProps) {
  if (items.length === 0) return null;

  const selectedCount = items.reduce(
    (count, item) => count + (visibleIds.has(item.id) ? 1 : 0),
    0,
  );

  return (
    <div
      role="region"
      aria-label={label}
      className={['ecm-series-bar', className].filter(Boolean).join(' ')}
    >
      <div className="ecm-series-bar__header">
        <div className="ecm-series-bar__title-group">
          <span className="ecm-series-bar__label">{label}</span>
          <span
            className={`ecm-series-bar__count ${selectedCount === 0 ? 'is-zero' : ''}`}
          >
            {`已选 ${selectedCount} / ${items.length}`}
          </span>
          {hint && <span className="ecm-series-bar__hint">{hint}</span>}
        </div>
        <div className="ecm-series-bar__actions">
          <button
            type="button"
            className="ecm-series-bar__action-btn"
            disabled={selectedCount === items.length}
            onClick={onSelectAll}
          >
            全选
          </button>
          {onInvert && items.length >= 2 && (
            <button
              type="button"
              className="ecm-series-bar__action-btn"
              onClick={onInvert}
            >
              反选
            </button>
          )}
        </div>
      </div>
      <div className="ecm-series-bar__chips">
        {items.map((item) => {
          const isVisible = visibleIds.has(item.id);
          const title = item.fullTitle
            ? `${item.fullTitle} — ${CHIP_ACTION_TITLE}`
            : CHIP_ACTION_TITLE;
          return (
            <button
              key={item.id}
              type="button"
              className={`ecm-series-chip ${isVisible ? 'is-visible' : 'is-hidden'}`}
              aria-pressed={isVisible}
              onClick={(event) => onToggle(item.id, { solo: event.altKey })}
              onDoubleClick={() => onToggle(item.id, { solo: true })}
              title={title}
            >
              <span
                className="ecm-series-chip__dot"
                style={{ background: item.color }}
                aria-hidden="true"
              />
              {isVisible ? (
                <svg
                  className="ecm-series-chip__icon"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M3.2 8.4L6.4 11.6L12.8 4.6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg
                  className="ecm-series-chip__icon"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M2.2 8C3.6 5.3 5.7 4 8 4C10.3 4 12.4 5.3 13.8 8C12.4 10.7 10.3 12 8 12C5.7 12 3.6 10.7 2.2 8Z"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M2.5 2.5L13.5 13.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              )}
              <span className="ecm-series-chip__label">{item.label}</span>
              {item.meta && (
                <span className="ecm-series-chip__meta">{item.meta}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});
