# Architecture Decision Records (ADRs)

## ADR-001: Preserve All Persisted Data Formats, Wire Contracts, and Scientific Math
- **Status**: Accepted
- **Context**: ElectrochemMaster v0.5.1 has audited scientific math (`<= 1e-14` vs dual Python oracles), live `.ecproject` / `.pulselab` user files, 29 registered Tauri commands, and OriginPro COM scripts resolved by filename.
- **Decision**: Architectural refactoring must preserve 100% wire compatibility for all Tauri commands, persisted project/recipe schemas, `localStorage` key names and encodings, `OriginStylePreset` identifiers, Python entry point filenames, and `science/` numerical outputs & QC thresholds.
- **Consequences**: Internal module organization can converge cleanly to a Day-1 architecture without breaking existing projects, tests, or oracle parity.

## ADR-002: Zero-Dependency Enforceable Architecture Guards in Vitest
- **Status**: Accepted
- **Context**: Adding external lint/dependency-graph packages changes `package.json` / lockfiles and requires toolchain decisions.
- **Decision**: Implement fast, deterministic architecture guards directly as Vitest tests in `tests/architecture/architecture.guard.test.ts` (static import graph + Tarjan SCC cycle detection, unidirectional layer rules, IPC manifest parity against `src-tauri/src/lib.rs`, cross-language file-classification golden parity, version sync, and line-budget ratchets).
- **Consequences**: Every `npm run test:run` and `npm run check` automatically blocks architectural regressions in `< 200 ms` with zero new dependencies.

## ADR-003: Single `src/platform/` Boundary for Tauri Runtime, Storage, File Classification, and Origin IPC
- **Status**: Accepted
- **Context**: `src/eis/bridge.ts` (1,137 lines) mixed EIS IPC with generic Tauri detection, atomic file I/O, universal file classification, browser fallback parsers, and Pulse Origin export, while `src/app/fileExport.ts`, `src/App.tsx`, and `src/workspaces/EisWorkbench.tsx` also imported `@tauri-apps/*` directly.
- **Decision**: Consolidate OS/Tauri runtime detection, native file dialogs & atomic writes, typed `localStorage` preferences, universal file classification, and Origin style/IPC contracts into `src/platform/`. Keep `src/eis/bridge.ts` focused on EIS/DRT/CC operations and `src/eis/fallbackParsers.ts` for browser fallback parsing.
- **Consequences**: Breaks `app ↔ eis` bidirectional coupling, eliminates dual `isTauriRuntime()` implementations, and ensures `@tauri-apps/*` and `window.localStorage` have one clear owner.

## ADR-004: Acyclic Pulse Domain Layering (`science` ← `adapters` ← `product` ← `app` ← `workspaces`)
- **Status**: Accepted
- **Context**: Four circular dependencies existed: `adapters/land ↔ adapters/neware`, `product/recipe ↔ app/recipe`, `workers/project.worker ↔ app/projectWorker`, and `workspaces/* ↔ App.tsx`.
- **Decision**:
  1. Extract canonical pulse dataset contracts (`src/adapters/contracts.ts`) and unified adapter resolution dispatch (`src/adapters/resolution.ts`) so vendor adapters never import each other.
  2. Extract `src/app/projectWorkerProtocol.ts` matching `analysisWorkerProtocol.ts` and `normalizeWorkerProtocol.ts`.
  3. Extract `src/app/workbenchTypes.ts` (`NotifyOptions`, `MainModule`) so workspaces never import `App.tsx`.
  4. Separate `minimalExperimentRecipe` (pure domain) from `materialAdaptation` (operates on `WorkbenchRecipeV1`), breaking `app/recipe ↔ product/recipe`.
- **Consequences**: All 4 cycles drop to 0 and stay mechanically enforced.

## ADR-005: Modularize Monolithic Files Along Domain Seams Without Shallow Forwarding
- **Status**: Accepted
- **Context**: Eight files exceeded 1,100–6,700 lines across TS, Rust, and Python, creating merge conflicts and preventing parallel agent work.
- **Decision**: Split monoliths only along genuine cohesive boundaries (domain commands, CNLS solver vs workbook export, independent chart components, workspace pages & hooks, GITT vs DCR Origin builders) and apply the Deletion Test so every extracted module encapsulates real complexity rather than acting as a pass-through wrapper. Migrate callers directly and delete obsolete wrappers (e.g., `src/components/eis/EisPlots.tsx` was deleted rather than kept as a pass-through barrel).
- **Consequences**: Preserves external public entry points (`crate::fitting::*`, `commands::*`, `export_pulse_origin.py`) while eliminating shallow forwarding layers and sharply reducing per-file blast radius.

## ADR-006: Canonical `--ecm-*` CSS Design Token Single Source of Truth
- **Status**: Accepted
- **Context**: `src/product-workbench.css` re-aliased 19 `--ecm-*` tokens under `--product-*` names, creating parallel token vocabularies and hiding a dangling reference to undefined `var(--product-text-secondary)`.
- **Decision**: Replace all `--product-*` references with their canonical `--ecm-*` equivalents (mapping the undefined `--product-text-secondary` on `.product-method-pill` to `var(--ecm-muted)`), delete the alias layer, and enforce via architecture guard that `--product-*` never returns.
- **Consequences**: One authoritative design-token vocabulary across light/dark themes and plot surfaces with zero visual regressions.
