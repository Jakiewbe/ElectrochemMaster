import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyFileHeader } from '../../src/platform/fileClassification';
import goldenFixture from '../fixtures/file-classification-golden.json';
import lineBudget from './line-budget.json';

const REPO_ROOT = path.resolve(__dirname, '../..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');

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

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const patterns = [
    /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm,
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
    /new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

function buildProductionImportGraph() {
  const prodAbsFiles = walkFiles(
    SRC_ROOT,
    (abs) => /\.(ts|tsx)$/.test(abs) && !/\.test\.(ts|tsx)$/.test(abs),
  );
  const prodRelSet = new Set(prodAbsFiles.map((abs) => toPosixRel(SRC_ROOT, abs)));
  const edges = new Map<string, Set<string>>();
  const externalImports = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();

  for (const rel of prodRelSet) {
    edges.set(rel, new Set());
    externalImports.set(rel, new Set());
    incoming.set(rel, new Set());
  }

  for (const abs of prodAbsFiles) {
    const fromRel = toPosixRel(SRC_ROOT, abs);
    const source = fs.readFileSync(abs, 'utf8');
    for (const spec of extractImportSpecifiers(source)) {
      if (!spec.startsWith('.')) {
        externalImports.get(fromRel)!.add(spec);
        continue;
      }
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
      ];
      const resolved = candidates.find((candidate) => prodRelSet.has(candidate));
      if (resolved && resolved !== fromRel) {
        edges.get(fromRel)!.add(resolved);
        incoming.get(resolved)!.add(fromRel);
      }
    }
  }

  return { prodAbsFiles, prodRelSet, edges, externalImports, incoming };
}

function findStronglyConnectedCycles(edges: Map<string, Set<string>>): string[][] {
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

    for (const target of edges.get(node) ?? []) {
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
  });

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

  it('enforces unidirectional layer boundaries across src/', () => {
    const { edges, externalImports } = buildProductionImportGraph();
    const violations: string[] = [];

    const layerOf = (rel: string) => (rel.includes('/') ? rel.split('/')[0] : 'root');

    for (const [from, targets] of edges.entries()) {
      const fromLayer = layerOf(from);
      const externals = externalImports.get(from) ?? new Set<string>();

      for (const ext of externals) {
        if ((fromLayer === 'science' || fromLayer === 'adapters' || fromLayer === 'product') && (ext === 'react' || ext.startsWith('react/') || ext.startsWith('@tauri-apps/'))) {
          violations.push(`${from} (pure layer) must not import ${ext}`);
        }
        if (ext.startsWith('@tauri-apps/') && fromLayer !== 'platform' && from !== 'eis/bridge.ts') {
          violations.push(`${from} must not import ${ext} directly; route through src/platform/`);
        }
      }

      for (const to of targets) {
        const toLayer = layerOf(to);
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
        if (fromLayer === 'platform' && !['platform', 'eis'].includes(toLayer)) {
          violations.push(`platform/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'platform' && toLayer === 'eis' && to !== 'eis/types.ts') {
          violations.push(`platform/ may only import type contracts from eis/types.ts: ${from} -> ${to}`);
        }
        if (fromLayer === 'components' && ['workspaces', 'root', 'shell'].includes(toLayer)) {
          violations.push(`components/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'workspaces' && (to === 'App.tsx' || toLayer === 'shell' || toLayer === 'workers')) {
          violations.push(`workspaces/ must not import root App.tsx, shell/, or workers/: ${from} -> ${to}`);
        }
        if (fromLayer === 'shell' && to === 'App.tsx') {
          violations.push(`shell/ must not import root App.tsx: ${from} -> ${to}`);
        }
        if (fromLayer === 'eis' && ['workspaces', 'shell', 'root'].includes(toLayer)) {
          violations.push(`eis/ boundary violation: ${from} -> ${to}`);
        }
        if (fromLayer === 'workers' && ['app/projectWorker.ts', 'app/useBatchAnalysis.ts'].includes(to)) {
          violations.push(`workers/ must import protocol types, not worker clients: ${from} -> ${to}`);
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

    const invoked = new Set<string>();
    const prodFiles = walkFiles(
      SRC_ROOT,
      (abs) => /\.(ts|tsx)$/.test(abs) && !/\.test\.(ts|tsx)$/.test(abs),
    );
    for (const abs of prodFiles) {
      const source = fs.readFileSync(abs, 'utf8');
      for (const match of source.matchAll(/\b(?:invoke|tauriInvoke)(?:<[^>\n]+>)?\(\s*['"]([a-z0-9_]+)['"]/g)) {
        invoked.add(match[1]);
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

  it('enforces file line-count ratchet budgets so monoliths only shrink', () => {
    const budgetFiles = lineBudget.files as Record<string, number>;
    const violations: string[] = [];

    for (const [relPath, maxLines] of Object.entries(budgetFiles)) {
      const abs = path.join(REPO_ROOT, relPath);
      if (!fs.existsSync(abs)) continue;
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

    expect(violations, violations.join('\n')).toEqual([]);
  });
});
