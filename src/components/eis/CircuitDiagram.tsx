import type { ReactNode } from 'react';
import {
  isCustomCircuitKey,
  parseCustomCircuitPreview,
  type CustomCircuitAstNode,
} from '../../eis/customCircuitPreview';
import type { FitOutcome } from '../../eis/types';

function fmtShortOhm(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return '';
  if (Math.abs(v) >= 1e4 || (Math.abs(v) > 0 && Math.abs(v) < 1e-2)) {
    return `${v.toExponential(2)}Ω`;
  }
  return `${Number(v.toPrecision(3))}Ω`;
}

function fmtShortHenry(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return '';
  return `${(v * 1e6).toPrecision(2)}μH`;
}

function fmtShortCpe(q: number | undefined, n: number | undefined): string {
  if (q === undefined || !Number.isFinite(q)) return '';
  const qStr = q.toExponential(1).replace('e-0', 'e-');
  const nStr = n !== undefined && Number.isFinite(n) ? ` n=${n.toFixed(2)}` : '';
  return `${qStr}${nStr}`;
}

/** Standard electrochemistry CPE double-chevron symbol centered at (cx, cy). */
function CpeChevrons({ cx, cy, color }: { cx: number; cy: number; color: string }) {
  return (
    <g>
      <path
        d={`M${cx - 5},${cy - 7} L${cx},${cy} L${cx - 5},${cy + 7}`}
        fill="none"
        stroke={color}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d={`M${cx + 1},${cy - 7} L${cx + 6},${cy} L${cx + 1},${cy + 7}`}
        fill="none"
        stroke={color}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
}

interface LayoutBox {
  w: number;
  h: number;
  children?: LayoutBox[];
}

function measureCustomAst(node: CustomCircuitAstNode): LayoutBox {
  if (node.type === 'element') {
    const isTlm =
      node.kind === 'Tlm' ||
      node.kind === 'Tlms' ||
      node.kind === 'Tlmf' ||
      node.kind === 'Tlmsf';
    return { w: isTlm ? 68 : 58, h: 38 };
  }
  if (node.type === 'series') {
    const children = node.items.map(measureCustomAst);
    const totalW =
      children.reduce((acc, b) => acc + b.w, 0) + Math.max(0, children.length - 1) * 10;
    const maxH = children.reduce((acc, b) => Math.max(acc, b.h), 38);
    return { w: totalW, h: maxH, children };
  }
  const children = node.branches.map(measureCustomAst);
  const maxW = children.reduce((acc, b) => Math.max(acc, b.w), 58);
  const totalH =
    children.reduce((acc, b) => acc + b.h, 0) + Math.max(0, children.length - 1) * 10;
  return { w: maxW + 24, h: totalH, children };
}

function renderCustomAst(
  node: CustomCircuitAstNode,
  box: LayoutBox,
  x: number,
  cy: number,
  params: Record<string, number>,
  keyPrefix: string,
): ReactNode {
  if (node.type === 'element') {
    const w = box.w;
    const cx = x + w / 2;
    const label = node.shared ? `@${node.id}` : node.id;

    if (node.kind === 'Q') {
      const sub = fmtShortCpe(params[`${node.id}_T`], params[`${node.id}_P`]);
      return (
        <g key={keyPrefix}>
          <line x1={x} y1={cy} x2={cx - 5} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <CpeChevrons cx={cx} cy={cy} color="var(--ecm-circuit-cpe)" />
          <line x1={cx + 6} y1={cy} x2={x + w} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <text x={cx} y={cy - 10} textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="9" fontWeight="600">
            {label}
          </text>
          {sub && (
            <text x={cx} y={cy + 17} textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="7.4" fontFamily="var(--ecm-font-plot)">
              {sub}
            </text>
          )}
        </g>
      );
    }

    if (node.kind === 'C') {
      return (
        <g key={keyPrefix}>
          <line x1={x} y1={cy} x2={cx - 3} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <line x1={cx - 3} y1={cy - 8} x2={cx - 3} y2={cy + 8} stroke="var(--ecm-circuit-cpe)" strokeWidth="1.8" />
          <line x1={cx + 3} y1={cy - 8} x2={cx + 3} y2={cy + 8} stroke="var(--ecm-circuit-cpe)" strokeWidth="1.8" />
          <line x1={cx + 3} y1={cy} x2={x + w} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <text x={cx} y={cy - 11} textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="9" fontWeight="600">
            {label}
          </text>
        </g>
      );
    }

    if (node.kind === 'L') {
      const sub = fmtShortHenry(params[node.id]);
      return (
        <g key={keyPrefix}>
          <line x1={x} y1={cy} x2={x + 8} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <path
            d={`M${x + 8},${cy} Q${x + 15},${cy - 11} ${x + 22},${cy} Q${x + 29},${cy - 11} ${x + 36},${cy} Q${x + 43},${cy - 11} ${x + 50},${cy}`}
            fill="none"
            stroke="var(--ecm-circuit-ind)"
            strokeWidth="1.6"
          />
          <line x1={x + 50} y1={cy} x2={x + w} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <text x={cx} y={cy - 12} textAnchor="middle" fill="var(--ecm-circuit-ind)" fontSize="9" fontWeight="600">
            {label}
          </text>
          {sub && (
            <text x={cx} y={cy + 16} textAnchor="middle" fill="var(--ecm-circuit-ind)" fontSize="7.8" fontFamily="var(--ecm-font-plot)">
              {sub}
            </text>
          )}
        </g>
      );
    }

    const isDiff = node.kind === 'W' || node.kind === 'Wo' || node.kind === 'Ws';
    const isTlm =
      node.kind === 'Tlm' ||
      node.kind === 'Tlms' ||
      node.kind === 'Tlmf' ||
      node.kind === 'Tlmsf';
    const boxW = w - 14;
    const strokeColor = isDiff
      ? 'var(--ecm-circuit-wo)'
      : isTlm
        ? 'var(--ecm-circuit-cpe)'
        : 'var(--ecm-circuit-rct)';
    const subVal =
      node.kind === 'R'
        ? fmtShortOhm(params[node.id])
        : node.kind === 'Wo' || node.kind === 'Ws'
          ? fmtShortOhm(params[`${node.id}_R`])
          : isTlm
            ? fmtShortOhm(params[`${node.id}_Rion`])
            : '';

    return (
      <g key={keyPrefix}>
        <line x1={x} y1={cy} x2={x + 7} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <rect
          x={x + 7}
          y={cy - 8}
          width={boxW}
          height={16}
          rx={isTlm ? 4 : 2}
          fill="var(--ecm-surface-card)"
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeDasharray={isDiff || isTlm ? '3 2' : undefined}
        />
        <line x1={x + 7 + boxW} y1={cy} x2={x + w} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <text x={cx} y={cy + 3.2} textAnchor="middle" fill="var(--ecm-text)" fontSize="9" fontWeight="600">
          {label}
        </text>
        {subVal && (
          <text x={cx} y={cy + 18} textAnchor="middle" fill={strokeColor} fontSize="7.8" fontFamily="var(--ecm-font-plot)">
            {subVal}
          </text>
        )}
      </g>
    );
  }

  if (node.type === 'series') {
    const childBoxes = box.children ?? [];
    const out: ReactNode[] = [];
    let curX = x;
    for (let i = 0; i < node.items.length; i += 1) {
      const cb = childBoxes[i];
      out.push(renderCustomAst(node.items[i], cb, curX, cy, params, `${keyPrefix}-s${i}`));
      curX += cb.w;
      if (i < node.items.length - 1) {
        out.push(
          <line
            key={`${keyPrefix}-sw${i}`}
            x1={curX}
            y1={cy}
            x2={curX + 10}
            y2={cy}
            stroke="var(--ecm-circuit-wire)"
            strokeWidth="1.5"
          />,
        );
        curX += 10;
      }
    }
    return <g key={keyPrefix}>{out}</g>;
  }

  const childBoxes = box.children ?? [];
  const xL = x + 5;
  const xR = x + box.w - 5;
  const innerSpan = xR - xL;
  let curTop = cy - box.h / 2;
  const branchCenters: number[] = [];
  for (let i = 0; i < childBoxes.length; i += 1) {
    branchCenters.push(curTop + childBoxes[i].h / 2);
    curTop += childBoxes[i].h + 10;
  }
  const topRailY = branchCenters[0] ?? cy;
  const botRailY = branchCenters[branchCenters.length - 1] ?? cy;

  return (
    <g key={keyPrefix}>
      <line x1={x} y1={cy} x2={xL} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
      <line x1={xL} y1={topRailY} x2={xL} y2={botRailY} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
      <line x1={xR} y1={topRailY} x2={xR} y2={botRailY} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
      <line x1={xR} y1={cy} x2={x + box.w} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
      {node.branches.map((br, i) => {
        const cb = childBoxes[i];
        const bCy = branchCenters[i];
        const bx = xL + (innerSpan - cb.w) / 2;
        return (
          <g key={`${keyPrefix}-p${i}`}>
            {bx > xL && (
              <line x1={xL} y1={bCy} x2={bx} y2={bCy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
            )}
            {renderCustomAst(br, cb, bx, bCy, params, `${keyPrefix}-b${i}`)}
            {bx + cb.w < xR && (
              <line x1={bx + cb.w} y1={bCy} x2={xR} y2={bCy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
            )}
          </g>
        );
      })}
    </g>
  );
}

export function CircuitDiagram({
  modelKey,
  fit,
  inline = false,
}: {
  modelKey: string;
  fit: FitOutcome | null;
  inline?: boolean;
}) {
  const fitMatchesModel = Boolean(fit && (modelKey === 'auto' || fit.model_key === modelKey));
  const resolved =
    fitMatchesModel && fit
      ? fit.model_key
      : modelKey === 'auto'
        ? 'zview_segmented_rq_rwo'
        : modelKey;
  const p = fitMatchesModel && fit ? fit.parameters : {};
  const cardStyle = inline
    ? ({ padding: '4px 0 0', border: 'none', background: 'transparent' } as const)
    : undefined;

  if (resolved === 'zview_tlm_blocking' || resolved === 'zview_tlm_faradaic') {
    const isFaradaic = resolved === 'zview_tlm_faradaic';
    return (
      <div className="ecm-circuit-card" style={cardStyle} aria-label="多孔电极传输线等效电路拓扑图">
        <div className="ecm-circuit-card__head">
          <span>
            等效电路拓扑：{isFaradaic ? 'Rs + TLM_faradaic (R_ion, R_ct∥Q_dl)' : 'Rs + TLM_blocking (R_ion, Q_dl)'}
          </span>
        </div>
        <svg viewBox="0 0 360 96" className="ecm-svg" aria-hidden="true">
          <circle cx="14" cy="48" r="3" fill="var(--ecm-accent)" />
          <line x1="17" y1="48" x2="36" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="36" y="40" width="40" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-accent)" strokeWidth="1.5" />
          <text x="56" y="51" textAnchor="middle" fill="var(--ecm-text)" fontSize="10" fontWeight="600">Rs</text>
          {p.Rs !== undefined && (
            <text x="56" y="69" textAnchor="middle" fill="var(--ecm-circuit-rs)" fontSize="8.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortOhm(p.Rs)}
            </text>
          )}
          <line x1="76" y1="48" x2="108" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="108" y="20" width="212" height="56" rx="4" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-cpe)" strokeWidth="1.5" strokeDasharray="4 2" />
          <text x="214" y="38" textAnchor="middle" fill="var(--ecm-text)" fontSize="10" fontWeight="600">
            {isFaradaic ? '单轨闭端多孔传输线 (r_ion ∥ [R_ct ∥ Q_dl])' : '单轨闭端阻塞传输线 (r_ion ∥ Q_dl)'}
          </text>
          <text x="214" y="56" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="8.8" fontFamily="var(--ecm-font-plot)">
            {p.R_ion !== undefined ? `R_ion=${fmtShortOhm(p.R_ion)}` : 'R_ion'}
            {isFaradaic && p.R_ct !== undefined ? ` / R_ct=${fmtShortOhm(p.R_ct)}` : ''}
            {p.Q_dl !== undefined ? ` / Q=${fmtShortCpe(p.Q_dl, p.n_dl)}` : ''}
          </text>
          <line x1="320" y1="48" x2="342" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <circle cx="345" cy="48" r="3" fill="var(--ecm-accent)" />
        </svg>
      </div>
    );
  }

  if (isCustomCircuitKey(resolved)) {
    const preview = parseCustomCircuitPreview(resolved);
    if (!preview.ok) {
      return (
        <div className="ecm-circuit-card" style={cardStyle} aria-label="自定义串并联等效电路拓扑">
          <div className="ecm-circuit-card__head">
            <span>自定义等效电路：{preview.rawExpr || '待输入'}</span>
          </div>
          <div style={{ padding: '8px 0', fontSize: 12, color: 'var(--ecm-muted)' }}>
            {preview.error}
          </div>
        </div>
      );
    }

    const rootBox = measureCustomAst(preview.root);
    const svgW = Math.max(320, rootBox.w + 40);
    const svgH = Math.max(76, rootBox.h + 24);
    const cy = svgH / 2;
    const startX = (svgW - rootBox.w) / 2;

    return (
      <div className="ecm-circuit-card" style={cardStyle} aria-label="自定义串并联等效电路拓扑">
        <div className="ecm-circuit-card__head">
          <span>
            自定义电路拓扑 ({preview.elements.length} 元件 / {preview.paramNames.length} 参数)
          </span>
        </div>
        <svg viewBox={`0 0 ${svgW} ${svgH}`} className="ecm-svg" aria-hidden="true">
          <circle cx="10" cy={cy} r="3" fill="var(--ecm-accent)" />
          <line x1="13" y1={cy} x2={startX} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          {renderCustomAst(preview.root, rootBox, startX, cy, p, 'root')}
          <line x1={startX + rootBox.w} y1={cy} x2={svgW - 13} y2={cy} stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          <circle cx={svgW - 10} cy={cy} r="3" fill="var(--ecm-accent)" />
        </svg>
      </div>
    );
  }

  if (resolved === 'zview_blocking_rq_q') {
    return (
      <div className="ecm-circuit-card" style={cardStyle} aria-label="阻塞/对称电池等效电路拓扑图">
        <div className="ecm-circuit-card__head">
          <span>等效电路拓扑：R(QR)Q（阻塞/对称电极）</span>
        </div>
        <svg viewBox="0 0 360 96" className="ecm-svg" aria-hidden="true">
          <circle cx="14" cy="48" r="3" fill="var(--ecm-accent)" />
          <line x1="17" y1="48" x2="34" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="34" y="40" width="38" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-accent)" strokeWidth="1.5" />
          <text x="53" y="51" textAnchor="middle" fill="var(--ecm-text)" fontSize="10" fontWeight="600">Rs</text>
          {p.Rs !== undefined && (
            <text x="53" y="69" textAnchor="middle" fill="var(--ecm-circuit-rs)" fontSize="8.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortOhm(p.Rs)}
            </text>
          )}
          <line x1="72" y1="48" x2="100" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />

          {/* CPE1 || Rct */}
          <line x1="100" y1="22" x2="100" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <line x1="100" y1="22" x2="150" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <CpeChevrons cx={155} cy={22} color="var(--ecm-circuit-cpe)" />
          <text x="155" y="10" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="9.5" fontWeight="600">CPE1</text>
          {p.Q1 !== undefined && (
            <text x="155" y="37" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="7.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortCpe(p.Q1, p.n1)}
            </text>
          )}
          <line x1="162" y1="22" x2="216" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />

          <line x1="100" y1="72" x2="136" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="136" y="64" width="46" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-rct)" strokeWidth="1.5" />
          <text x="159" y="75" textAnchor="middle" fill="var(--ecm-text)" fontSize="10" fontWeight="600">Rct</text>
          {p.Rct !== undefined && (
            <text x="159" y="92" textAnchor="middle" fill="var(--ecm-circuit-rct)" fontSize="8.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortOhm(p.Rct)}
            </text>
          )}
          <line x1="182" y1="72" x2="216" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <line x1="216" y1="22" x2="216" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />

          {/* Series blocking CPE_blk */}
          <line x1="216" y1="48" x2="270" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <CpeChevrons cx={275} cy={48} color="var(--ecm-circuit-wo)" />
          <text x="275" y="34" textAnchor="middle" fill="var(--ecm-circuit-wo)" fontSize="9.5" fontWeight="600">CPE_blk</text>
          {p.Q_blk !== undefined && (
            <text x="275" y="67" textAnchor="middle" fill="var(--ecm-circuit-wo)" fontSize="7.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortCpe(p.Q_blk, p.n_blk)}
            </text>
          )}
          <line x1="282" y1="48" x2="342" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <circle cx="345" cy="48" r="3" fill="var(--ecm-accent)" />
        </svg>
      </div>
    );
  }

  if (resolved === 'zview_segmented_rq_rwo') {
    return (
      <div className="ecm-circuit-card" style={cardStyle} aria-label="单弧等效电路拓扑图">
        <div className="ecm-circuit-card__head">
          <span>等效电路拓扑：R(CPE(RWo))</span>
          {modelKey === 'auto' && !fit && <small>自动模式（拟合前展示单弧参考拓扑）</small>}
        </div>
        <svg viewBox="0 0 360 96" className="ecm-svg" aria-hidden="true">
          <circle cx="14" cy="48" r="3" fill="var(--ecm-accent)" />
          <line x1="17" y1="48" x2="36" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="36" y="40" width="38" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-accent)" strokeWidth="1.5" />
          <text x="55" y="51" textAnchor="middle" fill="var(--ecm-text)" fontSize="10" fontWeight="600">Rs</text>
          {p.Rs !== undefined && (
            <text x="55" y="69" textAnchor="middle" fill="var(--ecm-circuit-rs)" fontSize="8.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortOhm(p.Rs)}
            </text>
          )}

          <line x1="74" y1="48" x2="104" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <line x1="104" y1="22" x2="104" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />

          <line x1="104" y1="22" x2="192" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <CpeChevrons cx={198} cy={22} color="var(--ecm-circuit-cpe)" />
          <text x="198" y="10" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="9.5" fontWeight="600">CPE</text>
          {p.Q !== undefined && (
            <text x="198" y="37" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="7.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortCpe(p.Q, p.n)}
            </text>
          )}
          <line x1="205" y1="22" x2="306" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />

          <line x1="104" y1="72" x2="134" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="134" y="64" width="44" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-rct)" strokeWidth="1.5" />
          <text x="156" y="75" textAnchor="middle" fill="var(--ecm-text)" fontSize="10" fontWeight="600">Rct</text>
          {p.Rct !== undefined && (
            <text x="156" y="92" textAnchor="middle" fill="var(--ecm-circuit-rct)" fontSize="8.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortOhm(p.Rct)}
            </text>
          )}

          <line x1="178" y1="72" x2="216" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <rect x="216" y="64" width="46" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-wo)" strokeWidth="1.5" strokeDasharray="3 2" />
          <text x="239" y="75" textAnchor="middle" fill="var(--ecm-circuit-wo)" fontSize="10" fontWeight="600">Wo</text>
          {p.Wo_R !== undefined && (
            <text x="239" y="92" textAnchor="middle" fill="var(--ecm-circuit-wo)" fontSize="8.5" fontFamily="var(--ecm-font-plot)">
              {fmtShortOhm(p.Wo_R)}
            </text>
          )}
          <line x1="262" y1="72" x2="306" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />

          <line x1="306" y1="22" x2="306" y2="72" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <line x1="306" y1="48" x2="342" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.6" />
          <circle cx="345" cy="48" r="3" fill="var(--ecm-accent)" />
        </svg>
      </div>
    );
  }

  const hasInductor = resolved === 'zview_inductive_double_lrqqrwo';
  return (
    <div className="ecm-circuit-card" style={cardStyle} aria-label="双弧等效电路拓扑图">
      <div className="ecm-circuit-card__head">
        <span>
          等效电路拓扑：{hasInductor ? 'L-R(CPE1 R)(CPE2(RWo))' : 'R(CPE1 R)(CPE2(RWo))'}
        </span>
      </div>
      <svg viewBox="0 0 388 98" className="ecm-svg" aria-hidden="true">
        <circle cx="8" cy="48" r="3" fill="var(--ecm-accent)" />
        <line x1="11" y1="48" x2="20" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        {hasInductor ? (
          <>
            <path
              d="M20,48 Q25,36 30,48 Q35,36 40,48 Q45,36 50,48"
              fill="none"
              stroke="var(--ecm-circuit-ind)"
              strokeWidth="1.7"
            />
            <text x="35" y="34" textAnchor="middle" fill="var(--ecm-circuit-ind)" fontSize="9" fontWeight="600">L</text>
            {p.L !== undefined && (
              <text x="35" y="66" textAnchor="middle" fill="var(--ecm-circuit-ind)" fontSize="8" fontFamily="var(--ecm-font-plot)">
                {fmtShortHenry(p.L)}
              </text>
            )}
            <line x1="50" y1="48" x2="58" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
          </>
        ) : (
          <line x1="20" y1="48" x2="54" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        )}

        {/* Rs */}
        <rect x={hasInductor ? 58 : 42} y="40" width="30" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-accent)" strokeWidth="1.5" />
        <text x={hasInductor ? 73 : 57} y="51" textAnchor="middle" fill="var(--ecm-text)" fontSize="9.5" fontWeight="600">Rs</text>
        {p.Rs !== undefined && (
          <text x={hasInductor ? 73 : 57} y="69" textAnchor="middle" fill="var(--ecm-circuit-rs)" fontSize="8.2" fontFamily="var(--ecm-font-plot)">
            {fmtShortOhm(p.Rs)}
          </text>
        )}
        <line x1={hasInductor ? 88 : 72} y1="48" x2="102" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />

        {/* Loop 1: CPE1 || Rsei */}
        <line x1="102" y1="22" x2="102" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <line x1="102" y1="22" x2="136" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <CpeChevrons cx={142} cy={22} color="var(--ecm-circuit-cpe)" />
        <text x="142" y="10" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="9" fontWeight="600">CPE1</text>
        {p.Q1 !== undefined && (
          <text x="142" y="37" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="7.3" fontFamily="var(--ecm-font-plot)">
            {fmtShortCpe(p.Q1, p.n1)}
          </text>
        )}
        <line x1="149" y1="22" x2="184" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />

        <line x1="102" y1="74" x2="122" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <rect x="122" y="66" width="42" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-cpe)" strokeWidth="1.5" />
        <text x="143" y="77" textAnchor="middle" fill="var(--ecm-text)" fontSize="9.5" fontWeight="600">Rsei</text>
        {p.Rsei !== undefined && (
          <text x="143" y="94" textAnchor="middle" fill="var(--ecm-circuit-cpe)" fontSize="8.2" fontFamily="var(--ecm-font-plot)">
            {fmtShortOhm(p.Rsei)}
          </text>
        )}
        <line x1="164" y1="74" x2="184" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <line x1="184" y1="22" x2="184" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />

        <line x1="184" y1="48" x2="204" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />

        {/* Loop 2: CPE2 || (Rct + Wo) */}
        <line x1="204" y1="22" x2="204" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <line x1="204" y1="22" x2="274" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <CpeChevrons cx={280} cy={22} color="var(--ecm-circuit-cpe2)" />
        <text x="280" y="10" textAnchor="middle" fill="var(--ecm-circuit-cpe2)" fontSize="9" fontWeight="600">CPE2</text>
        {p.Q2 !== undefined && (
          <text x="280" y="37" textAnchor="middle" fill="var(--ecm-circuit-cpe2)" fontSize="7.3" fontFamily="var(--ecm-font-plot)">
            {fmtShortCpe(p.Q2, p.n2)}
          </text>
        )}
        <line x1="287" y1="22" x2="360" y2="22" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />

        <line x1="204" y1="74" x2="222" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <rect x="222" y="66" width="42" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-rct)" strokeWidth="1.5" />
        <text x="243" y="77" textAnchor="middle" fill="var(--ecm-text)" fontSize="9.5" fontWeight="600">Rct</text>
        {p.Rct !== undefined && (
          <text x="243" y="94" textAnchor="middle" fill="var(--ecm-circuit-rct)" fontSize="8.2" fontFamily="var(--ecm-font-plot)">
            {fmtShortOhm(p.Rct)}
          </text>
        )}
        <line x1="264" y1="74" x2="290" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <rect x="290" y="66" width="44" height="16" rx="2" fill="var(--ecm-surface-card)" stroke="var(--ecm-circuit-wo)" strokeWidth="1.5" strokeDasharray="3 2" />
        <text x="312" y="77" textAnchor="middle" fill="var(--ecm-circuit-wo)" fontSize="9.5" fontWeight="600">Wo</text>
        {p.Wo_R !== undefined && (
          <text x="312" y="94" textAnchor="middle" fill="var(--ecm-circuit-wo)" fontSize="8.2" fontFamily="var(--ecm-font-plot)">
            {fmtShortOhm(p.Wo_R)}
          </text>
        )}
        <line x1="334" y1="74" x2="360" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />

        <line x1="360" y1="22" x2="360" y2="74" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <line x1="360" y1="48" x2="376" y2="48" stroke="var(--ecm-circuit-wire)" strokeWidth="1.5" />
        <circle cx="379" cy="48" r="3" fill="var(--ecm-accent)" />
      </svg>
    </div>
  );
}
