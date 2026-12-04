import { describe, expect, it } from 'vitest';
import {
  MAX_CUSTOM_ELEMENTS,
  MAX_CUSTOM_PAREN_DEPTH,
  classifyCustomElementIdent,
  isCustomCircuitKey,
  parseCustomCircuitPreview,
} from './customCircuitPreview';

describe('customCircuitPreview AST validator', () => {
  it('recognizes all 11 Rust element primitives including Tlms, Tlmf, and Tlmsf', () => {
    expect(isCustomCircuitKey('custom:R0-Q1')).toBe(true);
    expect(isCustomCircuitKey('CUSTOM:R0-Q1')).toBe(true);
    expect(isCustomCircuitKey('zview_double_rq_qrwo')).toBe(false);

    expect(classifyCustomElementIdent('Rs')).toBe('R');
    expect(classifyCustomElementIdent('Rct')).toBe('R');
    expect(classifyCustomElementIdent('Cdl')).toBe('C');
    expect(classifyCustomElementIdent('L_lead')).toBe('L');
    expect(classifyCustomElementIdent('Qsei')).toBe('Q');
    expect(classifyCustomElementIdent('W1')).toBe('W');
    expect(classifyCustomElementIdent('Wo_diff')).toBe('Wo');
    expect(classifyCustomElementIdent('Ws1')).toBe('Ws');
    expect(classifyCustomElementIdent('Tlm1')).toBe('Tlm');
    expect(classifyCustomElementIdent('Tlms1')).toBe('Tlms');
    expect(classifyCustomElementIdent('Tlmf1')).toBe('Tlmf');
    expect(classifyCustomElementIdent('Tlmsf_cath')).toBe('Tlmsf');

    expect(classifyCustomElementIdent('Unknown9')).toBeNull();
    expect(classifyCustomElementIdent('Rbad')).toBeNull();
    expect(classifyCustomElementIdent('Wdiff')).toBeNull();
  });

  it('parses series-parallel circuits, flattens chains, and maps exact parameter names', () => {
    const res = parseCustomCircuitPreview('custom:L0 - Rs - (Rsei || Q1) - parallel(Q2, Rct + Wo1) - Tlmf1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.hasInductor).toBe(true);
    expect(res.elements.map((e) => `${e.id}:${e.kind}`)).toEqual([
      'L0:L',
      'Rs:R',
      'Rsei:R',
      'Q1:Q',
      'Q2:Q',
      'Rct:R',
      'Wo1:Wo',
      'Tlmf1:Tlmf',
    ]);
    expect(res.paramNames).toEqual([
      'L0',
      'Rs',
      'Rsei',
      'Q1_T',
      'Q1_P',
      'Q2_T',
      'Q2_P',
      'Rct',
      'Wo1_R',
      'Wo1_T',
      'Wo1_P',
      'Tlmf1_Rion',
      'Tlmf1_Rct',
      'Tlmf1_Q',
      'Tlmf1_n',
    ]);
    expect(res.root.type).toBe('series');
    if (res.root.type === 'series') {
      expect(res.root.items).toHaveLength(5);
    }
  });

  it('supports forward-defined @Id and shared(Id) references while rejecting duplicate or undeclared IDs', () => {
    const validShared = parseCustomCircuitPreview('R0 - (R1 || Q1) - (@R1 || shared(Q1))');
    expect(validShared.ok).toBe(true);
    if (validShared.ok) {
      expect(validShared.elements).toHaveLength(3);
      expect(validShared.paramNames).toEqual(['R0', 'R1', 'Q1_T', 'Q1_P']);
    }

    const dup = parseCustomCircuitPreview('R0 - R1 - R1');
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error).toContain('重复出现');
      expect(dup.error).toContain('@R1');
    }

    const undeclared = parseCustomCircuitPreview('@R1 - R1');
    expect(undeclared.ok).toBe(false);
    if (!undeclared.ok) {
      expect(undeclared.error).toContain('尚未在前文定义');
    }

    const undeclaredFn = parseCustomCircuitPreview('R0 - shared(Q9)');
    expect(undeclaredFn.ok).toBe(false);
    if (!undeclaredFn.ok) {
      expect(undeclaredFn.error).toContain('尚未在前文定义');
    }
  });

  it('reports actionable Chinese diagnostics on syntax, operator, bracket, and cap violations', () => {
    const badCases: Array<[string, string]> = [
      ['custom:   ', '请输入自定义等效电路表达式'],
      ['R0-(R1||)-Unknown9', '缺少并联支路元件'],
      ['R0-(R1||Q1)-Unknown9', "未知元件 'Unknown9'"],
      ['R0 | Q1', "单个 '|'"],
      ['R0 - () - Q1', "空括号 '()'"],
      ['R0 - (R1 || Q1', "缺少闭合右括号 ')'"],
      ['R0 - (R1 || Q1))', "多余的右括号 ')'"],
      ['parallel(R1)', '至少需要 2 条'],
      ['parallel()', '不能为空'],
      ['R0 R1', '缺少串并联运算符'],
      ['R0 - （R1||Q1）', '全角符号'],
    ];

    for (const [expr, expectedSubstr] of badCases) {
      const res = parseCustomCircuitPreview(expr);
      expect(res.ok, `expected "${expr}" to fail`).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain(expectedSubstr);
      }
    }

    const sixteen = Array.from({ length: MAX_CUSTOM_ELEMENTS }, (_, i) => `R${i}`).join('-');
    expect(parseCustomCircuitPreview(sixteen).ok).toBe(true);

    const seventeen = Array.from({ length: MAX_CUSTOM_ELEMENTS + 1 }, (_, i) => `R${i}`).join('-');
    const overCap = parseCustomCircuitPreview(seventeen);
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) {
      expect(overCap.error).toContain(`${MAX_CUSTOM_ELEMENTS}`);
    }

    const exactDepth = `${'('.repeat(MAX_CUSTOM_PAREN_DEPTH)}R0${')'.repeat(MAX_CUSTOM_PAREN_DEPTH)}`;
    expect(parseCustomCircuitPreview(exactDepth).ok).toBe(true);

    const tooDeep = `${'('.repeat(MAX_CUSTOM_PAREN_DEPTH + 1)}R0${')'.repeat(MAX_CUSTOM_PAREN_DEPTH + 1)}`;
    const deepRes = parseCustomCircuitPreview(tooDeep);
    expect(deepRes.ok).toBe(false);
    if (!deepRes.ok) {
      expect(deepRes.error).toContain(`${MAX_CUSTOM_PAREN_DEPTH}`);
    }
  });
});
