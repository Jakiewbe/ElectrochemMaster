/**
 * Pure client-side equivalent circuit AST validator and topology preview builder.
 *
 * Mirrors `crates/eismaster-core/src/circuit_expr.rs` lexical, syntactic, element-uniqueness,
 * forward `@Id` / `shared(Id)` reference, element-cap (`<= 16`), and parenthesis-depth (`<= 32`)
 * rules so invalid expressions are caught immediately before invoking CNLS fitting.
 */

export const MAX_CUSTOM_ELEMENTS = 16;
export const MAX_CUSTOM_PAREN_DEPTH = 32;

export type CustomElementKind =
  | 'R'
  | 'C'
  | 'L'
  | 'Q'
  | 'W'
  | 'Wo'
  | 'Ws'
  | 'Tlm'
  | 'Tlms'
  | 'Tlmf'
  | 'Tlmsf';

export interface CustomElementPreviewDef {
  id: string;
  kind: CustomElementKind;
  paramOffset: number;
  paramNames: string[];
}

export type CustomCircuitAstNode =
  | {
      type: 'element';
      elementIndex: number;
      id: string;
      kind: CustomElementKind;
      shared: boolean;
    }
  | {
      type: 'series';
      items: CustomCircuitAstNode[];
    }
  | {
      type: 'parallel';
      branches: CustomCircuitAstNode[];
    };

export type CustomCircuitPreviewResult =
  | {
      ok: true;
      rawExpr: string;
      root: CustomCircuitAstNode;
      elements: CustomElementPreviewDef[];
      paramNames: string[];
      hasInductor: boolean;
    }
  | {
      ok: false;
      rawExpr: string;
      error: string;
      errorCharPos: number;
    };

type LexToken =
  | { kind: 'plus' | 'minus' | 'pipe_pipe' | 'lparen' | 'rparen' | 'comma' | 'at'; raw: string; pos: number }
  | { kind: 'ident'; value: string; raw: string; pos: number };

interface ParseFail {
  error: string;
  errorCharPos: number;
}

const ELEMENT_PREFIXES: ReadonlyArray<readonly [string, CustomElementKind]> = [
  ['tlmsf', 'Tlmsf'],
  ['tlmf', 'Tlmf'],
  ['tlms', 'Tlms'],
  ['tlm', 'Tlm'],
  ['wo', 'Wo'],
  ['ws', 'Ws'],
  ['r', 'R'],
  ['c', 'C'],
  ['l', 'L'],
  ['q', 'Q'],
  ['w', 'W'],
];

const R_NAMED_SUFFIXES = new Set(['s', 'ct', 'sei', 'ion', 'sol', 'inf', 'blk', 'diff']);
const C_NAMED_SUFFIXES = new Set(['dl', 'sei', 'blk', 'geo']);
const L_NAMED_SUFFIXES = new Set(['s', 'lead', 'cab']);
const Q_NAMED_SUFFIXES = new Set(['dl', 'sei', 'ct', 'blk']);
const FULLWIDTH_HINT_CHARS = new Set(['（', '）', '，', '｜', '＋', '－', '；', '：']);

export function isCustomCircuitKey(modelKey: string): boolean {
  return modelKey.startsWith('custom:') || modelKey.startsWith('CUSTOM:');
}

export function stripCustomCircuitPrefix(modelKeyOrExpr: string): string {
  if (modelKeyOrExpr.startsWith('custom:') || modelKeyOrExpr.startsWith('CUSTOM:')) {
    return modelKeyOrExpr.slice(7).trim();
  }
  return modelKeyOrExpr.trim();
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiIdentChar(code: number): boolean {
  return isAsciiAlpha(code) || isAsciiDigit(code) || code === 95;
}

function tokenizeCustomExpr(input: string): { ok: true; tokens: LexToken[] } | ({ ok: false } & ParseFail) {
  const tokens: LexToken[] = [];
  let i = 0;
  let parenDepth = 0;

  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '+') {
      tokens.push({ kind: 'plus', raw: '+', pos: i });
      i += 1;
      continue;
    }
    if (ch === '-') {
      tokens.push({ kind: 'minus', raw: '-', pos: i });
      i += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      if (parenDepth > MAX_CUSTOM_PAREN_DEPTH) {
        return {
          ok: false,
          error: `第 ${i + 1} 字符处括号嵌套超过上限（最多支持 ${MAX_CUSTOM_PAREN_DEPTH} 层）。`,
          errorCharPos: i + 1,
        };
      }
      tokens.push({ kind: 'lparen', raw: '(', pos: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      tokens.push({ kind: 'rparen', raw: ')', pos: i });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', raw: ',', pos: i });
      i += 1;
      continue;
    }
    if (ch === '@') {
      tokens.push({ kind: 'at', raw: '@', pos: i });
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (i + 1 < input.length && input[i + 1] === '|') {
        tokens.push({ kind: 'pipe_pipe', raw: '||', pos: i });
        i += 2;
        continue;
      }
      return {
        ok: false,
        error: `第 ${i + 1} 字符处存在单个 '|'，并联请改用 '||' 或 parallel(a, b)。`,
        errorCharPos: i + 1,
      };
    }

    const code = input.charCodeAt(i);
    if (isAsciiAlpha(code)) {
      const start = i;
      while (i < input.length && isAsciiIdentChar(input.charCodeAt(i))) {
        i += 1;
      }
      const ident = input.slice(start, i);
      tokens.push({ kind: 'ident', value: ident, raw: ident, pos: start });
      continue;
    }

    if (FULLWIDTH_HINT_CHARS.has(ch)) {
      return {
        ok: false,
        error: `第 ${i + 1} 字符 '${ch}' 为全角符号，请改用英文半角括号与运算符。`,
        errorCharPos: i + 1,
      };
    }

    if (isAsciiDigit(code)) {
      const snippet = input.slice(i, i + 8);
      return {
        ok: false,
        error: `第 ${i + 1} 字符 '${snippet}' 格式无效：元件名称须以字母开头（如 R0、Q1）。`,
        errorCharPos: i + 1,
      };
    }

    const snippet = input.slice(i, i + 8);
    return {
      ok: false,
      error: `第 ${i + 1} 字符处包含非法符号 '${snippet}'。`,
      errorCharPos: i + 1,
    };
  }

  return { ok: true, tokens };
}

function isValidElementSuffix(kind: CustomElementKind, suffix: string): boolean {
  if (suffix.length === 0) return true;
  if (isAsciiDigit(suffix.charCodeAt(0))) return true;
  if (suffix.startsWith('_') && suffix.length > 1) return true;
  const lower = suffix.toLowerCase();
  switch (kind) {
    case 'R':
      return R_NAMED_SUFFIXES.has(lower);
    case 'C':
      return C_NAMED_SUFFIXES.has(lower);
    case 'L':
      return L_NAMED_SUFFIXES.has(lower);
    case 'Q':
      return Q_NAMED_SUFFIXES.has(lower);
    default:
      return false;
  }
}

export function classifyCustomElementIdent(ident: string): CustomElementKind | null {
  const lower = ident.toLowerCase();
  for (let i = 0; i < ELEMENT_PREFIXES.length; i += 1) {
    const [prefix, kind] = ELEMENT_PREFIXES[i];
    if (lower.startsWith(prefix) && isValidElementSuffix(kind, ident.slice(prefix.length))) {
      return kind;
    }
  }
  return null;
}

export function customElementParamNames(id: string, kind: CustomElementKind): string[] {
  switch (kind) {
    case 'R':
    case 'C':
    case 'L':
      return [id];
    case 'Q':
      return [`${id}_T`, `${id}_P`];
    case 'W':
      return [`${id}_sigma`];
    case 'Wo':
    case 'Ws':
      return [`${id}_R`, `${id}_T`, `${id}_P`];
    case 'Tlm':
    case 'Tlms':
      return [`${id}_Rion`, `${id}_Q`, `${id}_n`];
    case 'Tlmf':
    case 'Tlmsf':
      return [`${id}_Rion`, `${id}_Rct`, `${id}_Q`, `${id}_n`];
  }
}

function flattenCircuitAst(node: CustomCircuitAstNode): CustomCircuitAstNode {
  if (node.type === 'element') return node;
  if (node.type === 'series') {
    const flat: CustomCircuitAstNode[] = [];
    for (let i = 0; i < node.items.length; i += 1) {
      const child = flattenCircuitAst(node.items[i]);
      if (child.type === 'series') {
        for (let j = 0; j < child.items.length; j += 1) flat.push(child.items[j]);
      } else {
        flat.push(child);
      }
    }
    return flat.length === 1 ? flat[0] : { type: 'series', items: flat };
  }
  const flat: CustomCircuitAstNode[] = [];
  for (let i = 0; i < node.branches.length; i += 1) {
    const child = flattenCircuitAst(node.branches[i]);
    if (child.type === 'parallel') {
      for (let j = 0; j < child.branches.length; j += 1) flat.push(child.branches[j]);
    } else {
      flat.push(child);
    }
  }
  return flat.length === 1 ? flat[0] : { type: 'parallel', branches: flat };
}

export function parseCustomCircuitPreview(modelKeyOrExpr: string): CustomCircuitPreviewResult {
  const rawExpr = stripCustomCircuitPrefix(modelKeyOrExpr);
  if (rawExpr.length === 0) {
    return {
      ok: false,
      rawExpr,
      error: '请输入自定义等效电路表达式（例如 R0-(R1||Q1)-W1）。',
      errorCharPos: 1,
    };
  }

  const lexed = tokenizeCustomExpr(rawExpr);
  if (!lexed.ok) {
    return {
      ok: false,
      rawExpr,
      error: lexed.error,
      errorCharPos: lexed.errorCharPos,
    };
  }

  const { tokens } = lexed;
  if (tokens.length === 0) {
    return {
      ok: false,
      rawExpr,
      error: '请输入自定义等效电路表达式（例如 R0-(R1||Q1)-W1）。',
      errorCharPos: 1,
    };
  }

  let pos = 0;
  const elements: CustomElementPreviewDef[] = [];
  const paramNames: string[] = [];

  const peek = (): LexToken | undefined => tokens[pos];
  const next = (): LexToken | undefined => {
    const tok = tokens[pos];
    if (tok !== undefined) pos += 1;
    return tok;
  };

  const registerElement = (
    id: string,
    charPos: number,
  ): { ok: true; index: number; kind: CustomElementKind } | ({ ok: false } & ParseFail) => {
    if (elements.some((e) => e.id === id)) {
      return {
        ok: false,
        error: `第 ${charPos} 字符处元件 '${id}' 重复出现；如需共享同一参数请改用 @${id} 或 shared(${id})。`,
        errorCharPos: charPos,
      };
    }
    const kind = classifyCustomElementIdent(id);
    if (!kind) {
      return {
        ok: false,
        error: `第 ${charPos} 字符处未知元件 '${id}'（支持 R, C, L, Q, W, Wo, Ws, Tlm, Tlms, Tlmf, Tlmsf）。`,
        errorCharPos: charPos,
      };
    }
    if (elements.length >= MAX_CUSTOM_ELEMENTS) {
      return {
        ok: false,
        error: `独立元件数量超过上限（最多支持 ${MAX_CUSTOM_ELEMENTS} 个元件）。`,
        errorCharPos: charPos,
      };
    }
    const names = customElementParamNames(id, kind);
    const offset = paramNames.length;
    for (let i = 0; i < names.length; i += 1) paramNames.push(names[i]);
    const index = elements.length;
    elements.push({ id, kind, paramOffset: offset, paramNames: names });
    return { ok: true, index, kind };
  };

  const resolveShared = (
    id: string,
    charPos: number,
  ): { ok: true; index: number; def: CustomElementPreviewDef } | ({ ok: false } & ParseFail) => {
    const index = elements.findIndex((e) => e.id === id);
    if (index < 0) {
      return {
        ok: false,
        error: `第 ${charPos} 字符处共享引用的元件 '${id}' 尚未在前文定义。`,
        errorCharPos: charPos,
      };
    }
    return { ok: true, index, def: elements[index] };
  };

  const parseSeries = (
    depth: number,
  ): { ok: true; node: CustomCircuitAstNode } | ({ ok: false } & ParseFail) => {
    const first = parseParallel(depth);
    if (!first.ok) return first;
    const items: CustomCircuitAstNode[] = [first.node];

    while (peek()?.kind === 'plus' || peek()?.kind === 'minus') {
      const opTok = next()!;
      const look = peek();
      if (
        !look ||
        look.kind === 'rparen' ||
        look.kind === 'comma' ||
        look.kind === 'plus' ||
        look.kind === 'minus' ||
        look.kind === 'pipe_pipe'
      ) {
        return {
          ok: false,
          error: `第 ${opTok.pos + 1} 字符串联符号 '${opTok.raw}' 后缺少元件或支路表达式。`,
          errorCharPos: opTok.pos + 1,
        };
      }
      const rhs = parseParallel(depth);
      if (!rhs.ok) return rhs;
      items.push(rhs.node);
    }

    return {
      ok: true,
      node: items.length === 1 ? items[0] : { type: 'series', items },
    };
  };

  const parseParallel = (
    depth: number,
  ): { ok: true; node: CustomCircuitAstNode } | ({ ok: false } & ParseFail) => {
    const first = parsePrimary(depth);
    if (!first.ok) return first;
    const branches: CustomCircuitAstNode[] = [first.node];

    while (peek()?.kind === 'pipe_pipe') {
      const opTok = next()!;
      const look = peek();
      if (
        !look ||
        look.kind === 'rparen' ||
        look.kind === 'comma' ||
        look.kind === 'plus' ||
        look.kind === 'minus' ||
        look.kind === 'pipe_pipe'
      ) {
        return {
          ok: false,
          error: `第 ${opTok.pos + 1} 字符并联符号 '||' 后缺少并联支路元件。`,
          errorCharPos: opTok.pos + 1,
        };
      }
      const rhs = parsePrimary(depth);
      if (!rhs.ok) return rhs;
      branches.push(rhs.node);
    }

    return {
      ok: true,
      node: branches.length === 1 ? branches[0] : { type: 'parallel', branches },
    };
  };

  const parsePrimary = (
    depth: number,
  ): { ok: true; node: CustomCircuitAstNode } | ({ ok: false } & ParseFail) => {
    const tok = next();
    if (!tok) {
      return {
        ok: false,
        error: '表达式末尾缺少元件。',
        errorCharPos: rawExpr.length,
      };
    }

    if (tok.kind === 'lparen') {
      if (depth + 1 > MAX_CUSTOM_PAREN_DEPTH) {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符处括号嵌套超过上限（最多支持 ${MAX_CUSTOM_PAREN_DEPTH} 层）。`,
          errorCharPos: tok.pos + 1,
        };
      }
      if (peek()?.kind === 'rparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符处存在空括号 '()'。`,
          errorCharPos: tok.pos + 1,
        };
      }
      const inner = parseSeries(depth + 1);
      if (!inner.ok) return inner;
      const close = next();
      if (close?.kind !== 'rparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符处的左括号 '(' 缺少闭合右括号 ')'。`,
          errorCharPos: tok.pos + 1,
        };
      }
      return inner;
    }

    if (tok.kind === 'at') {
      const target = next();
      if (
        target?.kind !== 'ident' ||
        target.value.toLowerCase() === 'parallel' ||
        target.value.toLowerCase() === 'shared'
      ) {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 '@' 后必须紧跟已定义的元件名称。`,
          errorCharPos: tok.pos + 1,
        };
      }
      const resolved = resolveShared(target.value, target.pos + 1);
      if (!resolved.ok) return resolved;
      return {
        ok: true,
        node: {
          type: 'element',
          elementIndex: resolved.index,
          id: resolved.def.id,
          kind: resolved.def.kind,
          shared: true,
        },
      };
    }

    if (tok.kind === 'ident' && tok.value.toLowerCase() === 'parallel') {
      const open = next();
      if (open?.kind !== 'lparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 'parallel' 后必须紧跟 '('。`,
          errorCharPos: tok.pos + 1,
        };
      }
      if (depth + 1 > MAX_CUSTOM_PAREN_DEPTH) {
        return {
          ok: false,
          error: `第 ${open.pos + 1} 字符处括号嵌套超过上限（最多支持 ${MAX_CUSTOM_PAREN_DEPTH} 层）。`,
          errorCharPos: open.pos + 1,
        };
      }
      if (peek()?.kind === 'rparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 parallel() 内部不能为空，至少需要 2 条并联支路。`,
          errorCharPos: tok.pos + 1,
        };
      }
      const b0 = parseSeries(depth + 1);
      if (!b0.ok) return b0;
      const branches: CustomCircuitAstNode[] = [b0.node];
      while (peek()?.kind === 'comma') {
        const commaTok = next()!;
        if (!peek() || peek()?.kind === 'rparen' || peek()?.kind === 'comma') {
          return {
            ok: false,
            error: `第 ${commaTok.pos + 1} 字符逗号 ',' 后缺少并联支路表达式。`,
            errorCharPos: commaTok.pos + 1,
          };
        }
        const bi = parseSeries(depth + 1);
        if (!bi.ok) return bi;
        branches.push(bi.node);
      }
      const close = next();
      if (close?.kind !== 'rparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 parallel(...) 缺少闭合右括号 ')'。`,
          errorCharPos: tok.pos + 1,
        };
      }
      if (branches.length < 2) {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 parallel(...) 至少需要 2 条逗号分隔的支路。`,
          errorCharPos: tok.pos + 1,
        };
      }
      return { ok: true, node: { type: 'parallel', branches } };
    }

    if (tok.kind === 'ident' && tok.value.toLowerCase() === 'shared') {
      const open = next();
      if (open?.kind !== 'lparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 'shared' 后必须紧跟 '('。`,
          errorCharPos: tok.pos + 1,
        };
      }
      const target = next();
      if (
        target?.kind !== 'ident' ||
        target.value.toLowerCase() === 'parallel' ||
        target.value.toLowerCase() === 'shared'
      ) {
        return {
          ok: false,
          error: `第 ${open.pos + 1} 字符 shared(...) 内必须指定已定义的元件名称。`,
          errorCharPos: open.pos + 1,
        };
      }
      const close = next();
      if (close?.kind !== 'rparen') {
        return {
          ok: false,
          error: `第 ${tok.pos + 1} 字符 shared(${target.value}) 缺少闭合右括号 ')'。`,
          errorCharPos: tok.pos + 1,
        };
      }
      const resolved = resolveShared(target.value, target.pos + 1);
      if (!resolved.ok) return resolved;
      return {
        ok: true,
        node: {
          type: 'element',
          elementIndex: resolved.index,
          id: resolved.def.id,
          kind: resolved.def.kind,
          shared: true,
        },
      };
    }

    if (tok.kind === 'ident') {
      const reg = registerElement(tok.value, tok.pos + 1);
      if (!reg.ok) return reg;
      return {
        ok: true,
        node: {
          type: 'element',
          elementIndex: reg.index,
          id: tok.value,
          kind: reg.kind,
          shared: false,
        },
      };
    }

    if (tok.kind === 'rparen') {
      return {
        ok: false,
        error: `第 ${tok.pos + 1} 字符处存在多余的右括号 ')'。`,
        errorCharPos: tok.pos + 1,
      };
    }

    if (tok.kind === 'comma') {
      return {
        ok: false,
        error: `第 ${tok.pos + 1} 字符处逗号 ',' 仅可用于 parallel(a, b) 内部。`,
        errorCharPos: tok.pos + 1,
      };
    }

    return {
      ok: false,
      error: `第 ${tok.pos + 1} 字符运算符 '${tok.raw}' 前缺少元件表达式。`,
      errorCharPos: tok.pos + 1,
    };
  };

  const parsed = parseSeries(0);
  if (!parsed.ok) {
    return {
      ok: false,
      rawExpr,
      error: parsed.error,
      errorCharPos: parsed.errorCharPos,
    };
  }

  const rem = peek();
  if (rem) {
    if (rem.kind === 'rparen') {
      return {
        ok: false,
        rawExpr,
        error: `第 ${rem.pos + 1} 字符处存在多余的右括号 ')'。`,
        errorCharPos: rem.pos + 1,
      };
    }
    if (rem.kind === 'comma') {
      return {
        ok: false,
        rawExpr,
        error: `第 ${rem.pos + 1} 字符处逗号 ',' 仅可用于 parallel(a, b) 内部。`,
        errorCharPos: rem.pos + 1,
      };
    }
    if (rem.kind === 'ident') {
      return {
        ok: false,
        rawExpr,
        error: `第 ${rem.pos + 1} 字符元件 '${rem.value}' 前缺少串并联运算符（'+'、'-' 或 '||'）。`,
        errorCharPos: rem.pos + 1,
      };
    }
    if (rem.kind === 'lparen') {
      return {
        ok: false,
        rawExpr,
        error: `第 ${rem.pos + 1} 字符左括号 '(' 前缺少串并联运算符（'+'、'-' 或 '||'）。`,
        errorCharPos: rem.pos + 1,
      };
    }
    return {
      ok: false,
      rawExpr,
      error: `第 ${rem.pos + 1} 字符 '${rem.raw}' 前缺少串并联运算符（'+'、'-' 或 '||'）。`,
      errorCharPos: rem.pos + 1,
    };
  }

  if (elements.length === 0) {
    return {
      ok: false,
      rawExpr,
      error: '自定义等效电路未包含任何有效电化学元件。',
      errorCharPos: 1,
    };
  }

  return {
    ok: true,
    rawExpr,
    root: flattenCircuitAst(parsed.node),
    elements,
    paramNames,
    hasInductor: elements.some((e) => e.kind === 'L'),
  };
}
