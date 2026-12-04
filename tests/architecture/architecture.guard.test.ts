import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { classifyFileHeader } from '../../src/platform/fileClassification';
import goldenFixture from '../fixtures/file-classification-golden.json';
import lineBudget from './line-budget.json';

const REPO_ROOT = path.resolve(__dirname, '../..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');

interface ImportEdge {
  target: string;
  isTypeOnly: boolean;
}

interface ExternalImport {
  specifier: string;
  isTypeOnly: boolean;
}

function walkFiles(dir: string, predicate: (absPath: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(abs, predicate));
    } else if (predicate(abs)) {
      results.push(abs);
    }
  }
  return results;
}

function toPosixRel(base: string, absPath: string): string {
  return path.relative(base, absPath).replace(/\\/g, '/');
}

function parseSourceFile(absPath: string, source: string): ts.SourceFile {
  const scriptKind = absPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(absPath, source, ts.ScriptTarget.Latest, true, scriptKind);
}

function isImportDeclarationTypeOnly(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false; // side-effect import
  if (clause.isTypeOnly) return true;
  if (clause.name) return false; // runtime default import
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
}

function isExportDeclarationTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    return (
      node.exportClause.elements.length > 0 &&
      node.exportClause.elements.every((el) => el.isTypeOnly)
    );
  }
  return false;
}

function extractImportsFromAst(sf: ts.SourceFile): ExternalImport[] {
  const specs: ExternalImport[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push({
        specifier: node.moduleSpecifier.text,
        isTypeOnly: isImportDeclarationTypeOnly(node),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push({
        specifier: node.moduleSpecifier.text,
        isTypeOnly: isExportDeclarationTypeOnly(node),
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push({ specifier: node.arguments[0].text, isTypeOnly: false });
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments &&
      node.arguments.length >= 2 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      ts.isPropertyAccessExpression(node.arguments[1]) &&
      node.arguments[1].name.text === 'url' &&
      ts.isMetaProperty(node.arguments[1].expression)
    ) {
      specs.push({ specifier: node.arguments[0].text, isTypeOnly: false });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      specs.push({ specifier: node.argument.literal.text, isTypeOnly: true });
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return specs;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
  } else {
    for (const el of name.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(el.name, out);
      }
    }
  }
}

function extractInvokedTauriCommands(sf: ts.SourceFile): string[] {
  const invokeAliases = new Set<string>(['invoke', 'tauriInvoke']);
  const namespaceAliases = new Set<string>();

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const mod = stmt.moduleSpecifier.text;
    const isInvokeProvider =
      mod === '@tauri-apps/api/core' ||
      mod === './tauriRuntime' ||
      mod.endsWith('/tauriRuntime');
    if (!isInvokeProvider) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaceAliases.add(bindings.name.text);
    } else if (ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        const imported = (el.propertyName ?? el.name).text;
        if (imported === 'invoke' || imported === 'tauriInvoke') {
          invokeAliases.add(el.name.text);
        }
      }
    }
  }

  const wrapperFns = new Set<string>();
  const subtreeCallsAlias = (node: ts.Node, aliases: ReadonlySet<string>): boolean => {
    let found = false;
    const scan = (n: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(n) && aliases.has(n.text)) {
        found = true;
        return;
      }
      ts.forEachChild(n, scan);
    };
    scan(node);
    return found;
  };
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body && subtreeCallsAlias(stmt.body, invokeAliases)) {
      wrapperFns.add(stmt.name.text);
    }
  }
  const invokeProviders = new Set<string>([...invokeAliases, ...wrapperFns]);

  const cmds: string[] = [];

  const visit = (
    node: ts.Node,
    shadowed: ReadonlySet<string>,
    activeAliases: ReadonlySet<string>,
  ): void => {
    if (
      ts.isFunctionLike(node) &&
      'body' in node &&
      node.body
    ) {
      const nextShadowed = new Set(shadowed);
      const nextAliases = new Set(activeAliases);
      for (const param of node.parameters) {
        if (param.initializer) visit(param.initializer, nextShadowed, nextAliases);
        const paramNames = new Set<string>();
        collectBindingNames(param.name, paramNames);
        for (const pName of paramNames) {
          nextShadowed.add(pName);
          nextAliases.delete(pName);
        }
      }
      visit(node.body, nextShadowed, nextAliases);
      return;
    }

    if (ts.isBlock(node)) {
      const nextShadowed = new Set(shadowed);
      const nextAliases = new Set(activeAliases);
      for (const stmt of node.statements) {
        if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (decl.initializer) visit(decl.initializer, nextShadowed, nextAliases);
            const names = new Set<string>();
            collectBindingNames(decl.name, names);
            const delegatesToInvoke =
              decl.initializer !== undefined &&
              !ts.isFunctionLike(decl.initializer) &&
              subtreeCallsAlias(decl.initializer, invokeProviders);
            for (const vName of names) {
              if (delegatesToInvoke) {
                nextShadowed.delete(vName);
                nextAliases.add(vName);
              } else {
                nextShadowed.add(vName);
                nextAliases.delete(vName);
              }
            }
          }
        } else {
          if (ts.isFunctionDeclaration(stmt) && stmt.name) {
            nextShadowed.add(stmt.name.text);
            nextAliases.delete(stmt.name.text);
          }
          visit(stmt, nextShadowed, nextAliases);
        }
      }
      return;
    }

    if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0])) {
      const expr = node.expression;
      const isDirectInvoke =
        ts.isIdentifier(expr) && activeAliases.has(expr.text) && !shadowed.has(expr.text);
      const isDotInvoke =
        ts.isPropertyAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        namespaceAliases.has(expr.expression.text) &&
        !shadowed.has(expr.expression.text) &&
        (expr.name.text === 'invoke' || expr.name.text === 'tauriInvoke');
      const isBracketInvoke =
        ts.isElementAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        namespaceAliases.has(expr.expression.text) &&
        !shadowed.has(expr.expression.text) &&
        ts.isStringLiteralLike(expr.argumentExpression) &&
        (expr.argumentExpression.text === 'invoke' ||
          expr.argumentExpression.text === 'tauriInvoke');
      if (isDirectInvoke || isDotInvoke || isBracketInvoke) {
        cmds.push(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, (child) => visit(child, shadowed, activeAliases));
  };

  visit(sf, new Set(), invokeAliases);
  return cmds;
}

let cachedProductionGraph: {
  prodAbsFiles: string[];
  prodRelSet: Set<string>;
  edges: Map<string, Map<string, boolean>>;
  externalImports: Map<string, Map<string, boolean>>;
  incoming: Map<string, Set<string>>;
  sourceFiles: Map<string, ts.SourceFile>;
} | null = null;

function buildProductionImportGraph() {
  if (cachedProductionGraph) return cachedProductionGraph;
  const prodAbsFiles = walkFiles(
    SRC_ROOT,
    (abs) => /\.(ts|tsx)$/.test(abs) && !/\.test\.(ts|tsx)$/.test(abs),
  );
  const prodRelSet = new Set(prodAbsFiles.map((abs) => toPosixRel(SRC_ROOT, abs)));
  const edges = new Map<string, Map<string, boolean>>(); // from -> (to -> isTypeOnly; false wins if any runtime import)
  const externalImports = new Map<string, Map<string, boolean>>();
  const incoming = new Map<string, Set<string>>();
  const sourceFiles = new Map<string, ts.SourceFile>();

  for (const rel of prodRelSet) {
    edges.set(rel, new Map());
    externalImports.set(rel, new Map());
    incoming.set(rel, new Set());
  }

  for (const abs of prodAbsFiles) {
    const fromRel = toPosixRel(SRC_ROOT, abs);
    const source = fs.readFileSync(abs, 'utf8');
    const sf = parseSourceFile(abs, source);
    sourceFiles.set(fromRel, sf);

    for (const { specifier, isTypeOnly } of extractImportsFromAst(sf)) {
      if (!specifier.startsWith('.')) {
        const extMap = externalImports.get(fromRel)!;
        const prev = extMap.get(specifier);
        extMap.set(specifier, prev === undefined ? isTypeOnly : prev && isTypeOnly);
        continue;
      }
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), specifier));
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
      ];
      const resolved = candidates.find((candidate) => prodRelSet.has(candidate));
      if (resolved && resolved !== fromRel) {
        const edgeMap = edges.get(fromRel)!;
        const prev = edgeMap.get(resolved);
        edgeMap.set(resolved, prev === undefined ? isTypeOnly : prev && isTypeOnly);
        incoming.get(resolved)!.add(fromRel);
      }
    }
  }

  cachedProductionGraph = { prodAbsFiles, prodRelSet, edges, externalImports, incoming, sourceFiles };
  return cachedProductionGraph;
}

function findStronglyConnectedCycles(edges: Map<string, Map<string, boolean>>): string[][] {
  let nextIndex = 0;
  const indexByNode = new Map<string, number>();
  const lowlinkByNode = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  function visit(node: string) {
    indexByNode.set(node, nextIndex);
    lowlinkByNode.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const target of (edges.get(node) ?? new Map()).keys()) {
      if (!indexByNode.has(target)) {
        visit(target);
        lowlinkByNode.set(node, Math.min(lowlinkByNode.get(node)!, lowlinkByNode.get(target)!));
      } else if (onStack.has(target)) {
        lowlinkByNode.set(node, Math.min(lowlinkByNode.get(node)!, indexByNode.get(target)!));
      }
    }

    if (lowlinkByNode.get(node) === indexByNode.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) {
        cycles.push(component.sort());
      }
    }
  }

  for (const node of edges.keys()) {
    if (!indexByNode.has(node)) visit(node);
  }
  return cycles;
}

function decodeHexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

describe('ElectrochemMaster enforceable architecture guards', () => {
  it('forbids circular dependencies across all production TypeScript modules', () => {
    const { edges } = buildProductionImportGraph();
    const cycles = findStronglyConnectedCycles(edges);
    expect(cycles, `Found circular dependencies:\n${cycles.map((c) => c.join(' <-> ')).join('\n')}`).toEqual([]);
  }, 15_000);

  it('forbids JavaScript source files inside src/ and enforces allowJs: false', () => {
    const jsFiles = walkFiles(SRC_ROOT, (abs) => /\.(js|jsx|mjs|cjs)$/.test(abs)).map((abs) =>
      toPosixRel(REPO_ROOT, abs),
    );
    expect(jsFiles).toEqual([]);

    const tsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8'));
    expect(tsconfig.compilerOptions.allowJs).toBe(false);
  });

  it('has zero orphan production files inside src/', () => {
    const { prodRelSet, incoming } = buildProductionImportGraph();
    const entryPoints = new Set(['main.tsx']);
    const orphans = [...prodRelSet]
      .filter((rel) => !entryPoints.has(rel) && (incoming.get(rel)?.size ?? 0) === 0)
      .sort();
    expect(orphans, `Orphan production files:\n${orphans.join('\n')}`).toEqual([]);
  });

  it('enforces unidirectional layer boundaries across src/ (TypeScript AST)', () => {
    const { edges, externalImports } = buildProductionImportGraph();
    const violations: string[] = [];

    const layerOf = (rel: string) => (rel.includes('/') ? rel.split('/')[0] : 'root');
    const WORKER_ALLOWED_APP_RUNTIME = new Set([
      'app/analyze.ts',
      'app/project.ts',
      'app/projectArchive.ts',
      'app/recipe.ts',
    ]);
    const WORKER_PROTOCOL_RE = /^app\/[A-Za-z0-9]+WorkerProtocol\.ts$/;

    for (const [from, targets] of edges.entries()) {
      const fromLayer = layerOf(from);
      const externals = externalImports.get(from) ?? new Map<string, boolean>();

      for (const [ext] of externals.entries()) {
        if (
          (fromLayer === 'science' || fromLayer === 'adapters' || fromLayer === 'product') &&
          (ext === 'react' || ext.startsWith('react/') || ext.startsWith('@tauri-apps/'))
        ) {
          violations.push(`${from} (pure layer) must not import ${ext}`);
        }
        if (ext.startsWith('@tauri-apps/') && fromLayer !== 'platform' && from !== 'eis/bridge.ts') {
          violations.push(`${from} must not import ${ext} directly; route through src/platform/`);
        }
      }

      for (const [to, isTypeOnly] of targets.entries()) {
        const toLayer = layerOf(to);
        const edge: ImportEdge = { target: to, isTypeOnly };

        if (fromLayer === 'science' && toLayer !== 'science') {
          violations.push(`science/ leaf violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'adapters' && toLayer !== 'adapters' && toLayer !== 'science') {
          violations.push(`adapters/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'product' && !['product', 'adapters', 'science'].includes(toLayer)) {
          violations.push(`product/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'app' && ['workspaces', 'components', 'root', 'eis', 'shell'].includes(toLayer)) {
          violations.push(`app/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'platform') {
          const allowedEisTypeOnly = to === 'eis/types.ts' && edge.isTypeOnly;
          if (toLayer !== 'platform' && !allowedEisTypeOnly) {
            violations.push(
              `platform/ may only import platform/ or type-only eis/types.ts: ${from} -> ${to} (typeOnly=${edge.isTypeOnly})`,
            );
          }
        }
        if (fromLayer === 'eis' && !['eis', 'platform', 'science'].includes(toLayer)) {
          violations.push(`eis/ boundary violation (allowlist: eis, platform, science): ${from} -> ${to}`);
        }
        if (fromLayer === 'workers') {
          const allowedWorkerLayer = ['workers', 'science', 'adapters', 'product'].includes(toLayer);
          const allowedWorkerAppRuntime = WORKER_ALLOWED_APP_RUNTIME.has(to);
          const allowedWorkerProtocol = WORKER_PROTOCOL_RE.test(to) && edge.isTypeOnly;
          if (!allowedWorkerLayer && !allowedWorkerAppRuntime && !allowedWorkerProtocol) {
            violations.push(
              `workers/ boundary violation (pure layers, protocol types, or whitelisted pure app executors only): ${from} -> ${to}`,
            );
          }
        }
        if (fromLayer === 'components' && ['workspaces', 'root', 'shell', 'workers'].includes(toLayer)) {
          violations.push(`components/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'workspaces' && ['root', 'shell', 'workers'].includes(toLayer)) {
          violations.push(`workspaces/ must not import root, shell/, or workers/: ${from} -> ${to}`);
        }
        if (fromLayer === 'shell' && toLayer === 'root' && !(to === 'theme.ts' && edge.isTypeOnly)) {
          violations.push(`shell/ must not import root modules (except type-only theme.ts): ${from} -> ${to}`);
        }
      }
    }

    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('isolates direct window.localStorage access to src/platform/storage.ts', () => {
    const prodFiles = walkFiles(
      SRC_ROOT,
      (abs) => /\.(ts|tsx)$/.test(abs) && !/\.test\.(ts|tsx)$/.test(abs),
    );
    const offenders: string[] = [];
    for (const abs of prodFiles) {
      const rel = toPosixRel(SRC_ROOT, abs);
      if (rel === 'platform/storage.ts') continue;
      const source = fs.readFileSync(abs, 'utf8');
      if (/\blocalStorage\b/.test(source)) {
        offenders.push(rel);
      }
    }
    expect(offenders, 'Direct localStorage access outside src/platform/storage.ts').toEqual([]);
  });

  it('uses canonical --ecm-* design tokens instead of legacy --product-* CSS aliases', () => {
    const cssAndTsx = walkFiles(
      SRC_ROOT,
      (abs) => /\.(css|ts|tsx)$/.test(abs) && !/\.test\.(ts|tsx)$/.test(abs),
    );
    const offenders: string[] = [];
    for (const abs of cssAndTsx) {
      const content = fs.readFileSync(abs, 'utf8');
      if (/--product-/.test(content)) {
        offenders.push(toPosixRel(SRC_ROOT, abs));
      }
    }
    expect(offenders, 'Found legacy --product-* CSS token aliases').toEqual([]);
  });

  it('keeps Rust CNLS optimizer and model modules decoupled from workbook export crates', () => {
    for (const rel of [
      'crates/eismaster-core/src/fitting/optimizer.rs',
      'crates/eismaster-core/src/fitting/models.rs',
      'crates/eismaster-core/src/fitting/identifiability.rs',
      'crates/eismaster-core/src/circuit_expr.rs',
    ]) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      expect(content, `${rel} must not depend on rust_xlsxwriter`).not.toContain('rust_xlsxwriter');
      expect(content, `${rel} must not depend on fitting::export`).not.toContain('super::export');
    }
  });

  it('keeps frontend Tauri invoke() commands strictly in sync with src-tauri/src/lib.rs', () => {
    const libRs = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri/src/lib.rs'), 'utf8');
    const handlerMatch = /tauri::generate_handler!\[([\s\S]*?)\]/.exec(libRs);
    expect(handlerMatch, 'generate_handler![] not found in src-tauri/src/lib.rs').not.toBeNull();

    const registered = new Set<string>();
    for (const match of handlerMatch![1].matchAll(/commands::(?:[a-z0-9_]+::)*([a-z0-9_]+)/g)) {
      registered.add(match[1]);
    }
    expect(registered.size).toBeGreaterThan(10);

    const { sourceFiles } = buildProductionImportGraph();
    const invoked = new Set<string>();
    for (const sf of sourceFiles.values()) {
      for (const cmd of extractInvokedTauriCommands(sf)) {
        invoked.add(cmd);
      }
    }

    const phantomFrontendInvokes = [...invoked].filter((cmd) => !registered.has(cmd)).sort();
    expect(phantomFrontendInvokes, 'Frontend invokes unregistered Tauri command(s)').toEqual([]);

    // Legacy commands intentionally retained for wire compatibility (see docs/PENDING_DECISIONS.md)
    const legacyUninvokedAllowlist = new Set([
      'read_file_bytes_cmd',
      'write_file_bytes_to_path_cmd',
    ]);
    const uninvokedBackendCommands = [...registered]
      .filter((cmd) => !invoked.has(cmd) && !legacyUninvokedAllowlist.has(cmd))
      .sort();
    expect(uninvokedBackendCommands, 'Uninvoked Tauri command(s) missing from allowlist').toEqual([]);
  });

  it('matches the shared cross-language file-classification golden fixture', () => {
    const encoder = new TextEncoder();
    for (const item of goldenFixture.cases) {
      const bytes =
        'headHex' in item && typeof item.headHex === 'string'
          ? decodeHexBytes(item.headHex)
          : encoder.encode(item.headUtf8 ?? '');
      expect(classifyFileHeader(item.name, bytes), `Golden mismatch for ${item.name}`).toBe(
        item.expected,
      );
    }
  });

  it('keeps package.json, Cargo manifests, tauri.conf.json, and README version synchronized', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri/tauri.conf.json'), 'utf8'),
    );
    const coreCargo = fs.readFileSync(path.join(REPO_ROOT, 'crates/eismaster-core/Cargo.toml'), 'utf8');
    const tauriCargo = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri/Cargo.toml'), 'utf8');
    const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');

    const coreVersion = /^version\s*=\s*"([^"]+)"/m.exec(coreCargo)?.[1];
    const tauriVersion = /^version\s*=\s*"([^"]+)"/m.exec(tauriCargo)?.[1];
    const readmeBadge = /Version-([0-9]+\.[0-9]+\.[0-9]+)/.exec(readme)?.[1];

    expect(tauriConf.version).toBe(pkg.version);
    expect(coreVersion).toBe(pkg.version);
    expect(tauriVersion).toBe(pkg.version);
    expect(readmeBadge).toBe(pkg.version);
  });

  it('enforces file line-count ratchet budgets across TS, Rust, and Python modules', () => {
    const budgetFiles = lineBudget.files as Record<string, number>;
    const dirCeilings = (lineBudget.defaultMaxDirLines ?? {}) as Record<string, number>;
    const violations: string[] = [];

    for (const [relPath, maxLines] of Object.entries(budgetFiles)) {
      const abs = path.join(REPO_ROOT, relPath);
      if (!fs.existsSync(abs)) {
        violations.push(`${relPath}: configured in line-budget.json but file does not exist (stale budget entry)`);
        continue;
      }
      const lineCount = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
      if (lineCount > maxLines) {
        violations.push(`${relPath}: ${lineCount} lines exceeds budget ${maxLines}`);
      }
    }

    const prodFiles = walkFiles(
      SRC_ROOT,
      (abs) => /\.(ts|tsx)$/.test(abs) && !/\.test\.(ts|tsx)$/.test(abs),
    );
    for (const abs of prodFiles) {
      const rel = toPosixRel(REPO_ROOT, abs);
      if (rel in budgetFiles) continue;
      const lineCount = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
      if (lineCount > lineBudget.defaultMaxSrcTsLines) {
        violations.push(`${rel}: ${lineCount} lines exceeds default ceiling ${lineBudget.defaultMaxSrcTsLines}`);
      }
    }

    for (const [dirRel, maxLines] of Object.entries(dirCeilings)) {
      const dirAbs = path.join(REPO_ROOT, dirRel);
      if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
        violations.push(
          `${dirRel}: configured in defaultMaxDirLines but directory does not exist (stale budget entry)`,
        );
        continue;
      }
      const files = walkFiles(dirAbs, (abs) => /\.(rs|py)$/.test(abs));
      for (const abs of files) {
        const rel = toPosixRel(REPO_ROOT, abs);
        if (rel in budgetFiles) continue;
        const lineCount = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
        if (lineCount > maxLines) {
          violations.push(`${rel}: ${lineCount} lines exceeds directory ceiling ${maxLines}`);
        }
      }
    }

    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('extracts ImportTypeNode dependencies and aliased invoke calls accurately (self-test)', () => {
    const sample = parseSourceFile(
      'sample.ts',
      [
        "import { invoke as callNative } from '@tauri-apps/api/core';",
        "import * as core from '@tauri-apps/api/core';",
        "type Hidden = typeof import('../workspaces/EisWorkbench').EisWorkbench;",
        "type HiddenTpl = typeof import(`../workspaces/PulseWorkbench`).PulseWorkbench;",
        "export async function probe(): Promise<Hidden | HiddenTpl> {",
        "  await callNative<Record<string, number>>('cmd_via_alias');",
        "  await core['invoke']<Hidden>('cmd_via_bracket');",
        "  const shadowed = (callNative: (cmd: string) => void) => callNative('shadowed_not_ipc');",
        "  shadowed('noop');",
        "  return core.invoke<Hidden>('cmd_via_namespace');",
        '}',
      ].join('\n'),
    );

    const imports = extractImportsFromAst(sample);
    expect(imports).toContainEqual({
      specifier: '../workspaces/EisWorkbench',
      isTypeOnly: true,
    });
    expect(imports).toContainEqual({
      specifier: '../workspaces/PulseWorkbench',
      isTypeOnly: true,
    });
    expect(extractInvokedTauriCommands(sample)).toEqual([
      'cmd_via_alias',
      'cmd_via_bracket',
      'cmd_via_namespace',
    ]);
  });
});
