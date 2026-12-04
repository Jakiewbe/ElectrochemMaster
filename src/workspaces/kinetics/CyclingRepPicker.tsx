import { useMemo, useState } from 'react';

export const MAX_DIRECT_CYCLE_CHIPS = 32;
const TARGET_SAMPLED_CHIPS = 14;

const HEADING_18_STYLE = { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.35 } as const;
const NUM_14_STYLE = { fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;

export function buildRepresentativeCycleChipList(
  cycleNumbers: readonly number[],
  selectedOverlayCycles: readonly number[],
): number[] {
  const n = cycleNumbers.length;
  if (n <= MAX_DIRECT_CYCLE_CHIPS) {
    return [...cycleNumbers];
  }

  const validSet = new Set(cycleNumbers);
  const picked = new Set<number>();

  for (let i = 0; i < selectedOverlayCycles.length; i += 1) {
    const cyc = selectedOverlayCycles[i];
    if (validSet.has(cyc)) {
      picked.add(cyc);
      if (picked.size >= MAX_DIRECT_CYCLE_CHIPS) break;
    }
  }

  const anchors = [
    cycleNumbers[0],
    cycleNumbers[1],
    cycleNumbers[n - 1],
  ];
  for (let i = 0; i < anchors.length; i += 1) {
    const c = anchors[i];
    if (c !== undefined && picked.size < MAX_DIRECT_CYCLE_CHIPS) {
      picked.add(c);
    }
  }

  const maxCyc = cycleNumbers[n - 1] ?? 1;
  const rawStep = Math.max(10, Math.round(maxCyc / 12));
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const niceStep = (norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10) * mag;

  for (let c = niceStep; c < maxCyc && picked.size < TARGET_SAMPLED_CHIPS; c += niceStep) {
    if (validSet.has(c)) {
      picked.add(c);
    }
  }

  for (let k = 1; k < 12 && picked.size < TARGET_SAMPLED_CHIPS; k += 1) {
    const idx = Math.round((k * (n - 1)) / 12);
    picked.add(cycleNumbers[idx]);
  }

  return [...picked].sort((a, b) => a - b);
}

export interface CyclingRepPickerProps {
  cycleNumbers: readonly number[];
  selectedOverlayCycles: readonly number[];
  onToggleCycle: (cycleNumber: number) => void;
  onResetRecommended: () => void;
}

export function CyclingRepPicker({
  cycleNumbers,
  selectedOverlayCycles,
  onToggleCycle,
  onResetRecommended,
}: CyclingRepPickerProps) {
  const [cycleInput, setCycleInput] = useState('');
  const [inputHint, setInputHint] = useState<string | null>(null);

  const isLargeCycleSet = cycleNumbers.length > MAX_DIRECT_CYCLE_CHIPS;
  const validSet = useMemo(() => new Set(cycleNumbers), [cycleNumbers]);
  const selectedSet = useMemo(() => new Set(selectedOverlayCycles), [selectedOverlayCycles]);
  const displayedCycles = useMemo(
    () => buildRepresentativeCycleChipList(cycleNumbers, selectedOverlayCycles),
    [cycleNumbers, selectedOverlayCycles],
  );

  const minCycle = cycleNumbers[0] ?? 1;
  const maxCycle = cycleNumbers[cycleNumbers.length - 1] ?? 1;

  const handleApplyInput = () => {
    const raw = cycleInput.trim();
    if (!raw) return;
    const parsed = Math.trunc(Number(raw));
    if (!Number.isFinite(parsed) || !validSet.has(parsed)) {
      setInputHint(`该数据不含第 ${raw} 圈（有效范围 C${minCycle} ~ C${maxCycle}）`);
      return;
    }
    setInputHint(null);
    setCycleInput('');
    onToggleCycle(parsed);
  };

  return (
    <div className="ecm-section-box" style={{ padding: 12, gap: 12 }}>
      <div className="ecm-section-head">
        <strong style={HEADING_18_STYLE}>代表圈叠加 ({selectedOverlayCycles.length})</strong>
        <button
          type="button"
          className="ecm-chip-btn"
          style={{ padding: '4px 8px', fontSize: 14 }}
          onClick={() => {
            setInputHint(null);
            onResetRecommended();
          }}
        >
          重置推荐圈
        </button>
      </div>

      {isLargeCycleSet && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="number"
              min={minCycle}
              max={maxCycle}
              step={1}
              className="ecm-input ecm-input--sm"
              style={{ flex: 1, minWidth: 0, padding: '4px 8px', ...NUM_14_STYLE }}
              placeholder={`输入圈号 (${minCycle}~${maxCycle})`}
              aria-label="输入代表圈号切换叠加"
              value={cycleInput}
              onChange={(e) => {
                setCycleInput(e.target.value);
                if (inputHint) setInputHint(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleApplyInput();
                }
              }}
            />
            <button
              type="button"
              className="ecm-chip-btn"
              style={{ padding: '4px 12px', fontSize: 14, whiteSpace: 'nowrap' }}
              onClick={handleApplyInput}
            >
              切换圈号
            </button>
          </div>
          <p
            style={{
              margin: 0,
              color: inputHint ? 'var(--ecm-warn)' : 'var(--ecm-muted)',
              ...NUM_14_STYLE,
            }}
          >
            {inputHint ?? `共 ${cycleNumbers.length} 圈，显示已选与抽样圈 (${displayedCycles.length})`}
          </p>
        </div>
      )}

      <div className="ecm-row-gap" style={{ gap: 8 }}>
        {displayedCycles.map((cyc) => {
          const active = selectedSet.has(cyc);
          return (
            <button
              key={cyc}
              type="button"
              className={`ecm-chip-btn ${active ? 'is-active' : ''}`}
              style={{ padding: '4px 8px', ...NUM_14_STYLE }}
              onClick={() => onToggleCycle(cyc)}
            >
              C{cyc}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export const CYCLING_TABLE_PAGE_SIZE = 50;

export function sliceCycleRowsPage<T>(rows: readonly T[], page: number): readonly T[] {
  if (rows.length <= CYCLING_TABLE_PAGE_SIZE) return rows;
  const totalPages = Math.ceil(rows.length / CYCLING_TABLE_PAGE_SIZE);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  return rows.slice(safePage * CYCLING_TABLE_PAGE_SIZE, (safePage + 1) * CYCLING_TABLE_PAGE_SIZE);
}

export function CyclingTablePager({
  totalRows,
  page,
  onChangePage,
}: {
  totalRows: number;
  page: number;
  onChangePage: (nextPage: number) => void;
}) {
  if (totalRows <= CYCLING_TABLE_PAGE_SIZE) return null;
  const totalPages = Math.ceil(totalRows / CYCLING_TABLE_PAGE_SIZE);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const start = safePage * CYCLING_TABLE_PAGE_SIZE + 1;
  const end = Math.min(totalRows, (safePage + 1) * CYCLING_TABLE_PAGE_SIZE);
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ color: 'var(--ecm-muted)', ...NUM_14_STYLE }}>
        显示第 {start} ~ {end} 圈 / 共 {totalRows} 圈
      </span>
      <div className="ecm-row-gap" style={{ gap: 8 }}>
        <button
          type="button"
          className="ecm-chip-btn"
          style={{ padding: '4px 12px', ...NUM_14_STYLE }}
          disabled={safePage <= 0}
          onClick={() => onChangePage(Math.max(0, safePage - 1))}
        >
          上一页
        </button>
        <span style={NUM_14_STYLE}>
          {safePage + 1} / {totalPages}
        </span>
        <button
          type="button"
          className="ecm-chip-btn"
          style={{ padding: '4px 12px', ...NUM_14_STYLE }}
          disabled={safePage >= totalPages - 1}
          onClick={() => onChangePage(Math.min(totalPages - 1, safePage + 1))}
        >
          下一页
        </button>
      </div>
    </div>
  );
}
