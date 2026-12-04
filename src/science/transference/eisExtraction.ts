import {
  extractModelBranchesFromFit,
  resolveTopSeriesRsFromFit,
} from '../eisDerived';
import type {
  InterfacialResistanceMode,
  TransferenceEisFitSnapshot,
  TransferenceEisPairExtraction,
  TransferenceEisPairInput,
  TransferenceEisSingleExtraction,
  TransferenceQcCode,
} from './types';

function pushUniqueCode(list: TransferenceQcCode[], code: TransferenceQcCode): void {
  if (!list.includes(code)) list.push(code);
}

function finitePositiveOrNull(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

type CustomDcNode =
  | { kind: 'elem'; elemKind: string; id: string }
  | { kind: 'series'; items: CustomDcNode[] }
  | { kind: 'parallel'; branches: CustomDcNode[] };

function classifyCustomToken(tok: string): string | null {
  const m = /^(tlmsf|tlmf|tlms|tlm|wo|ws|r|c|l|q|w)([A-Za-z0-9_]*)$/i.exec(tok);
  if (!m) return null;
  const pfx = m[1].toLowerCase();
  const map: Record<string, string> = {
    tlmsf: 'Tlmsf',
    tlmf: 'Tlmf',
    tlms: 'Tlms',
    tlm: 'Tlm',
    wo: 'Wo',
    ws: 'Ws',
    r: 'R',
    c: 'C',
    l: 'L',
    q: 'Q',
    w: 'W',
  };
  return map[pfx] ?? null;
}

function flattenCustomDcNode(node: CustomDcNode): CustomDcNode {
  if (node.kind === 'elem') return node;
  if (node.kind === 'series') {
    const flat: CustomDcNode[] = [];
    for (let i = 0; i < node.items.length; i += 1) {
      const f = flattenCustomDcNode(node.items[i]);
      if (f.kind === 'series') {
        for (let j = 0; j < f.items.length; j += 1) flat.push(f.items[j]);
      } else {
        flat.push(f);
      }
    }
    return flat.length === 1 ? flat[0] : { kind: 'series', items: flat };
  }
  const flat: CustomDcNode[] = [];
  for (let i = 0; i < node.branches.length; i += 1) {
    const f = flattenCustomDcNode(node.branches[i]);
    if (f.kind === 'parallel') {
      for (let j = 0; j < f.branches.length; j += 1) flat.push(f.branches[j]);
    } else {
      flat.push(f);
    }
  }
  return flat.length === 1 ? flat[0] : { kind: 'parallel', branches: flat };
}

function parseCustomCircuitAst(rawBody: string): CustomDcNode | null {
  const tokens = rawBody.match(/parallel|shared|\|\||[@+\-(),]|[A-Za-z][A-Za-z0-9_]*/gi);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;

  const parseSeries = (): CustomDcNode | null => {
    const first = parseParallel();
    if (!first) return null;
    const items = [first];
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      pos += 1;
      const next = parseParallel();
      if (!next) return null;
      items.push(next);
    }
    return items.length === 1 ? items[0] : { kind: 'series', items };
  };

  const parseParallel = (): CustomDcNode | null => {
    const first = parsePrimary();
    if (!first) return null;
    const branches = [first];
    while (pos < tokens.length && tokens[pos] === '||') {
      pos += 1;
      const next = parsePrimary();
      if (!next) return null;
      branches.push(next);
    }
    return branches.length === 1 ? branches[0] : { kind: 'parallel', branches };
  };

  const parsePrimary = (): CustomDcNode | null => {
    const tok = tokens[pos];
    if (!tok) return null;
    if (tok.toLowerCase() === 'parallel' && tokens[pos + 1] === '(') {
      pos += 2;
      const branches: CustomDcNode[] = [];
      const b0 = parseSeries();
      if (!b0) return null;
      branches.push(b0);
      while (tokens[pos] === ',') {
        pos += 1;
        const bi = parseSeries();
        if (!bi) return null;
        branches.push(bi);
      }
      if (tokens[pos] !== ')' || branches.length < 2) return null;
      pos += 1;
      return { kind: 'parallel', branches };
    }
    if (tok.toLowerCase() === 'shared' && tokens[pos + 1] === '(') {
      const id = tokens[pos + 2];
      const kind = id ? classifyCustomToken(id) : null;
      if (!id || !kind || tokens[pos + 3] !== ')') return null;
      pos += 4;
      return { kind: 'elem', elemKind: kind, id };
    }
    if (tok === '@') {
      const id = tokens[pos + 1];
      const kind = id ? classifyCustomToken(id) : null;
      if (!id || !kind) return null;
      pos += 2;
      return { kind: 'elem', elemKind: kind, id };
    }
    if (tok === '(') {
      pos += 1;
      const inner = parseSeries();
      if (!inner || tokens[pos] !== ')') return null;
      pos += 1;
      return inner;
    }
    const kind = classifyCustomToken(tok);
    if (!kind) return null;
    pos += 1;
    return { kind: 'elem', elemKind: kind, id: tok };
  };

  const ast = parseSeries();
  return ast && pos === tokens.length ? flattenCustomDcNode(ast) : null;
}

function isPureDiffusionNode(node: CustomDcNode): boolean {
  return node.kind === 'elem' && (node.elemKind === 'Ws' || node.elemKind === 'W' || node.elemKind === 'Wo');
}

function evalCustomInterfacialDcOhm(
  node: CustomDcNode,
  params: Readonly<Record<string, number>>,
): number | null {
  if (node.kind === 'elem') {
    switch (node.elemKind) {
      case 'R': {
        const r = params[node.id];
        return Number.isFinite(r) && r > 0 ? r : null;
      }
      case 'L':
        return 0;
      case 'Tlmf': {
        const rIon = params[`${node.id}_Rion`];
        const rCt = params[`${node.id}_Rct`] ?? params[`${node.id}_R_ct`];
        if (!(Number.isFinite(rIon) && rIon > 0 && Number.isFinite(rCt) && rCt > 0)) return null;
        const g = Math.sqrt(rIon / rCt);
        return g < 1e-6 ? rCt + rIon / 3 : Math.sqrt(rIon * rCt) / Math.tanh(g);
      }
      case 'Tlmsf': {
        const rIon = params[`${node.id}_Rion`];
        const rCt = params[`${node.id}_Rct`] ?? params[`${node.id}_R_ct`];
        if (!(Number.isFinite(rIon) && rIon > 0 && Number.isFinite(rCt) && rCt > 0)) return null;
        const g = Math.sqrt(rIon / rCt);
        return g < 1e-6 ? rIon : Math.sqrt(rIon * rCt) * Math.tanh(g);
      }
      case 'C':
      case 'Q':
      case 'W':
      case 'Wo':
      case 'Ws':
      case 'Tlm':
      case 'Tlms':
        return Number.POSITIVE_INFINITY;
      default:
        return null;
    }
  }
  if (node.kind === 'series') {
    const nonDiffItems = node.items.filter((item) => !isPureDiffusionNode(item));
    if (nonDiffItems.length === 0) return Number.POSITIVE_INFINITY;
    let sum = 0;
    for (let i = 0; i < nonDiffItems.length; i += 1) {
      const sub = evalCustomInterfacialDcOhm(nonDiffItems[i], params);
      if (sub === null) return null;
      if (!Number.isFinite(sub)) return Number.POSITIVE_INFINITY;
      sum += sub;
    }
    return sum;
  }
  let gSum = 0;
  for (let i = 0; i < node.branches.length; i += 1) {
    const sub = evalCustomInterfacialDcOhm(node.branches[i], params);
    if (sub === null) return null;
    if (sub === 0) return 0;
    if (Number.isFinite(sub) && sub > 0) gSum += 1 / sub;
  }
  return gSum > 0 ? 1 / gSum : Number.POSITIVE_INFINITY;
}

function resolveRbFromFit(
  modelKey: string,
  parameters: Readonly<Record<string, number>>,
): number | null {
  const fromTop = resolveTopSeriesRsFromFit(modelKey, parameters);
  if (fromTop !== null && Number.isFinite(fromTop) && fromTop > 0) return fromTop;
  for (const key of ['Rs', 'R0', 'R_s', 'Rsol', 'R_sol']) {
    const v = parameters[key];
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

function failExtraction(
  rbOhm: number | null,
  qcCode: TransferenceQcCode,
  errorMessage: string,
  warnStatus: boolean,
): TransferenceEisSingleExtraction {
  return { ok: false, rIntOhm: null, rbOhm, formulaUsed: null, qcCode, errorMessage, warnStatus };
}

function okExtraction(
  rIntOhm: number,
  rbOhm: number | null,
  formulaUsed: string,
  warnStatus: boolean,
): TransferenceEisSingleExtraction {
  return { ok: true, rIntOhm, rbOhm, formulaUsed, qcCode: null, errorMessage: null, warnStatus };
}

/**
 * Extract interfacial resistance `R_int` and bulk ohmic resistance `R_b` from a single EIS fit,
 * strictly enforcing fit freshness (`!needsRefit`), fit convergence (`status !== 'failed'`),
 * and rejecting pure blocking electrode topologies lacking interfacial resistance.
 */
export function extractSingleEisInterfacialResistance(
  fit: TransferenceEisFitSnapshot | null | undefined,
  mode: InterfacialResistanceMode,
  roleLabel = 'EIS',
): TransferenceEisSingleExtraction {
  if (!fit) {
    return failExtraction(
      null,
      'missing_eis_fit',
      `${roleLabel}尚未完成等效电路拟合，请先在阻抗工作台执行拟合或切换为手动输入电阻模式。`,
      false,
    );
  }
  if (fit.needsRefit === true) {
    const detail = fit.staleReason ? `（${fit.staleReason}）` : '';
    return failExtraction(
      null,
      'stale_eis_fit',
      `${roleLabel}拟合结果已过期${detail}，已拦截过期参数计算；请返回阻抗工作台重新拟合或切为手动模式。`,
      false,
    );
  }
  const statusLower = (fit.status || '').toLowerCase();
  if (statusLower === 'failed' || statusLower === 'error') {
    return failExtraction(
      null,
      'eis_fit_failed',
      `${roleLabel}等效电路拟合状态为失败 (${fit.status})，无法提取可靠界面电阻。`,
      false,
    );
  }

  const warnStatus = statusLower === 'warn' || statusLower === 'warning';
  const modelKey = (fit.model_key || '').trim();
  const modelLower = modelKey.toLowerCase();
  const params = fit.parameters ?? {};
  const rbOhm = resolveRbFromFit(modelKey, params);

  if (
    modelLower === 'blocking' ||
    modelLower === 'pure_blocking' ||
    modelLower === 'r_q' ||
    modelLower === 'r_c' ||
    modelLower === 'zview_tlm_blocking'
  ) {
    return failExtraction(
      rbOhm,
      'blocking_or_missing_interfacial_resistance',
      `${roleLabel}使用了无界面电荷转移通路的纯阻塞电极模型 (${modelKey})，不满足 Bruce–Vincent 可逆对称电极前提。`,
      warnStatus,
    );
  }

  if (modelKey === 'zview_double_rq_qrwo' || modelKey === 'zview_inductive_double_lrqqrwo') {
    const rSei = finitePositiveOrNull(params.Rsei);
    const rCt = finitePositiveOrNull(params.Rct);
    if (mode === 'Rct_only') {
      return rCt !== null
        ? okExtraction(rCt, rbOhm, 'Rct (双弧仅电荷转移)', warnStatus)
        : failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}双弧模型缺少有效正值 Rct 参数。`, warnStatus);
    }
    return rSei !== null && rCt !== null
      ? okExtraction(rSei + rCt, rbOhm, 'Rsei + Rct (总界面电阻)', warnStatus)
      : failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}双弧模型缺少有效正值 Rsei 或 Rct 参数。`, warnStatus);
  }

  if (modelKey === 'zview_segmented_rq_rwo' || modelKey === 'zview_blocking_rq_q') {
    const rCt = finitePositiveOrNull(params.Rct);
    return rCt !== null
      ? okExtraction(rCt, rbOhm, 'Rct', warnStatus)
      : failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}模型 (${modelKey}) 缺少有效正值 Rct 参数。`, warnStatus);
  }

  if (modelKey === 'zview_tlm_faradaic') {
    const rCt = finitePositiveOrNull(params.R_ct ?? params.Rct);
    const rIon = finitePositiveOrNull(params.R_ion);
    if (rCt === null) {
      return failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}多孔法拉第 TLM 模型缺少有效 R_ct 参数。`, warnStatus);
    }
    if (mode === 'Rct_only' || rIon === null) {
      return okExtraction(rCt, rbOhm, 'R_ct', warnStatus);
    }
    const g = Math.sqrt(rIon / rCt);
    const zDc = g < 1e-6 ? rCt + rIon / 3 : Math.sqrt(rIon * rCt) / Math.tanh(g);
    return okExtraction(zDc, rbOhm, 'Z_TLM,DC(R_ion, R_ct)', warnStatus);
  }

  if (modelLower.startsWith('custom:')) {
    const rawBody = modelKey.slice('custom:'.length).trim();
    const ast = parseCustomCircuitAst(rawBody);
    if (!ast) {
      return failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}自定义电路表达式 (${modelKey}) 无法解析出界面电阻拓扑。`, warnStatus);
    }
    if (mode === 'Rct_only') {
      const explicitRctKey = Object.keys(params).find((k) => /^r_?ct$/i.test(k));
      if (explicitRctKey) {
        const rCtVal = finitePositiveOrNull(params[explicitRctKey]);
        if (rCtVal !== null) {
          return okExtraction(rCtVal, rbOhm, `${explicitRctKey} (自定义电路显式 Rct)`, warnStatus);
        }
      }
      const branches = extractModelBranchesFromFit(modelKey, params);
      if (branches.length === 1 && Number.isFinite(branches[0].rpOhm) && branches[0].rpOhm > 0) {
        return okExtraction(branches[0].rpOhm, rbOhm, '单并联极化弧 R_eq', warnStatus);
      }
      return failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}自定义电路在 Rct_only 口径下需命名 Rct 元件，或切换至总界面电阻 (total_interfacial) 口径。`, warnStatus);
    }

    const interfacialRp = evalCustomInterfacialDcOhm(ast, params);
    const subRs = rbOhm ?? 0;
    if (interfacialRp !== null && Number.isFinite(interfacialRp)) {
      const rInt = interfacialRp - subRs;
      if (rInt > 1e-12) {
        return okExtraction(rInt, rbOhm, 'R_interfacial (排除扩散尾与 Rs)', warnStatus);
      }
    }

    const branches = extractModelBranchesFromFit(modelKey, params);
    let branchSum = 0;
    let validBranches = 0;
    for (let i = 0; i < branches.length; i += 1) {
      if (Number.isFinite(branches[i].rpOhm) && branches[i].rpOhm > 0) {
        branchSum += branches[i].rpOhm;
        validBranches += 1;
      }
    }
    if (validBranches > 0 && branchSum > 0) {
      return okExtraction(branchSum, rbOhm, 'ΣR_arc (去扩散尾并联界面弧)', warnStatus);
    }
    return failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}自定义电路 (${modelKey}) 无有限界面极化电阻（纯阻塞电容或纯欧姆电路），无法用于 Bruce–Vincent 计算。`, warnStatus);
  }

  const rSei = finitePositiveOrNull(params.Rsei);
  const rCt = finitePositiveOrNull(params.Rct ?? params.R_ct);
  if (mode === 'total_interfacial' && rSei !== null && rCt !== null) {
    return okExtraction(rSei + rCt, rbOhm, 'Rsei + Rct', warnStatus);
  }
  if (rCt !== null) {
    return okExtraction(rCt, rbOhm, 'Rct', warnStatus);
  }
  return failExtraction(rbOhm, 'blocking_or_missing_interfacial_resistance', `${roleLabel}模型 (${modelKey || '未知模型'}) 未包含可提取的界面电阻参数 (Rct / Rsei)。`, warnStatus);
}

/**
 * Extract paired `(R0, Rss)` and `(Rb,0, Rb,ss)` from pre- and post-polarization EIS fits
 * enforcing identical `interfacialMode` across both spectra.
 */
export function extractEisResistancePair(
  input: TransferenceEisPairInput,
): TransferenceEisPairExtraction {
  const qcCodes: TransferenceQcCode[] = [];
  const diagnostics: string[] = [];

  if (input.beforeMissingSpectrum || input.afterMissingSpectrum) {
    pushUniqueCode(qcCodes, 'missing_eis_fit');
    diagnostics.push(
      '尚未完整选择极化前与极化后 EIS 阻抗谱；请在下拉框中配对两张阻抗谱或切换为手动输入 R0 / Rss。',
    );
    return {
      ok: false,
      interfacialMode: input.interfacialMode,
      r0Ohm: null,
      rssOhm: null,
      rb0Ohm: null,
      rbSsOhm: null,
      beforeFormula: null,
      afterFormula: null,
      qcCodes,
      diagnostics,
    };
  }

  const before = extractSingleEisInterfacialResistance(input.beforeFit, input.interfacialMode, '极化前 EIS');
  const after = extractSingleEisInterfacialResistance(input.afterFit, input.interfacialMode, '极化后 EIS');

  if (!before.ok && before.qcCode) {
    pushUniqueCode(qcCodes, before.qcCode);
    if (before.errorMessage) diagnostics.push(before.errorMessage);
  }
  if (!after.ok && after.qcCode) {
    pushUniqueCode(qcCodes, after.qcCode);
    if (after.errorMessage) diagnostics.push(after.errorMessage);
  }

  const identicalSpectrumPair = Boolean(
    input.beforeFit?.spectrumKey &&
      input.afterFit?.spectrumKey &&
      input.beforeFit.spectrumKey === input.afterFit.spectrumKey,
  );
  if (identicalSpectrumPair) {
    pushUniqueCode(qcCodes, 'identical_eis_pair_selected');
    diagnostics.push(
      '极化前与极化后选择了同一张 EIS 阻抗谱，缺少极化后的独立界面阻抗测量，已拒绝作为有效配对。',
    );
  }

  if (before.ok && after.ok && !identicalSpectrumPair && (before.warnStatus || after.warnStatus)) {
    pushUniqueCode(qcCodes, 'eis_fit_warn_status');
    diagnostics.push('配对的 EIS 拟合包含告警状态 (warn)，建议检查 Nyquist 残差与置信区间。');
  }

  return {
    ok:
      !identicalSpectrumPair &&
      before.ok &&
      after.ok &&
      before.rIntOhm !== null &&
      after.rIntOhm !== null,
    interfacialMode: input.interfacialMode,
    r0Ohm: identicalSpectrumPair ? null : before.rIntOhm,
    rssOhm: identicalSpectrumPair ? null : after.rIntOhm,
    rb0Ohm: before.rbOhm,
    rbSsOhm: after.rbOhm,
    beforeFormula: before.formulaUsed,
    afterFormula: after.formulaUsed,
    qcCodes,
    diagnostics,
  };
}
