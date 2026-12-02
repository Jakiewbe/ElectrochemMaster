# ElectrochemMaster Agent Architecture & Development Guide

This repository is organized as a layered, acyclic architecture so multiple engineers and AI agents can work in parallel within clear module boundaries.

## Verification Commands

- Frontend typecheck, tests, and production bundle:
  ```powershell
  npm run check
  ```
- Architecture guard tests only (fast ~200 ms):
  ```powershell
  npx vitest run tests/architecture
  ```
- Rust core & Tauri tests:
  ```powershell
  cargo test --workspace
  ```
- Python Origin bridge syntax check:
  ```powershell
  .\origin_runtime\python.exe -m py_compile origin_bridge\origin_styles.py origin_bridge\export_eis_origin.py origin_bridge\export_pulse_origin.py
  ```

## Layer Dependency Rules (Enforced by `tests/architecture/architecture.guard.test.ts`)

Dependencies must flow strictly downward with **zero circular dependencies**:

1. `src/science/` — Pure electrochemical physics, exact integer time, canonical contracts, material presets, hashing, statistics, GITT & DCR solvers.
   - **Must not** import React, DOM, `@tauri-apps/*`, `adapters/`, `platform/`, `eis/`, `product/`, `app/`, `components/`, or `workspaces/`.
2. `src/adapters/` — Pure instrument parsers (Neware `.ndax`/`.ndc`, LAND `.cex`, BioLogic `.mpt`, Tabular `.csv`/`.tsv`/`.xlsx`).
   - **May import** `science/` and shared `adapters/` helpers only (no cycles between vendor adapters).
3. `src/platform/` — Single Source of Truth for OS/runtime abstractions (`isTauriRuntime`, native file dialogs, atomic file streaming, `localStorage` preferences, file-header domain classification, Origin style/IPC bridge).
   - **Only layer** permitted to import `@tauri-apps/*` or read/write `window.localStorage` / `__TAURI_INTERNALS__` (with `src/theme.ts` delegating to `src/platform/storage.ts`).
4. `src/eis/` — Pure EIS/CC/Arrhenius domain logic, spectrum state, `.ecproject` unified archive, browser fallback parsers, and EIS/DRT/CC bridge wrappers.
5. `src/product/` — Pure GITT/DCR domain models, protocols, minimal experiment recipe rules, series visibility, and project status projections.
6. `src/app/` — Application orchestration: analysis pipeline, recipe management, project persistence/archives, XLSX/CSV/Origin export builders, worker protocols (`*WorkerProtocol.ts`) & worker clients, shared UI formatters, and workbench shell contracts.
7. `src/workers/` — Web Workers importing only `*WorkerProtocol.ts` and pure execution modules (never worker client wrappers).
8. `src/components/` — Reusable UI and scientific plot components (never import `workspaces/` or `App.tsx`).
9. `src/workspaces/` — Feature workbenches (`eis/`, `pulse/`, `crossModal/`, `CcWorkbench.tsx`). Never import `App.tsx`.
10. `src/App.tsx`, `src/main.tsx` — Thin root shell and module router.

## Rust & Python Boundaries

- `crates/eismaster-core/src/`: Pure scientific Rust core. `fitting/` (CNLS solver) must stay decoupled from workbook/Origin export modules.
- `src-tauri/src/commands/`: Thin Tauri IPC layer organized by domain (`io`, `classify`, `eis`, `drt`, `cc`, `origin`, `resources`). All command names in `src-tauri/src/lib.rs` must stay wire-compatible and match frontend `invoke()` calls.
- `origin_bridge/`: Keep stable CLI entry points `export_eis_origin.py` and `export_pulse_origin.py` (resolved by filename in Rust `origin_export.rs`).

## Invariant Compatibility Contracts (Never Break Without Explicit Approval)

- Persisted schema identifiers & versions: `electrochemmaster_unified_v2`, `electrochemmaster_session_v1`, `gitt-dcr-workbench-project-v1`, `gitt-dcr-workbench-recipe-v1` (`1.2.0`), `.ecproject` ZIP entry names (`workbench-state.json`, `pulse-archive.pulselab`), and `.ecmtmp` staging suffix.
- Supported archive/data extensions: `.ecproject`, `.pulselab`, `.gittdcr`, `.ecmaster`, `.ndax`, `.ndc`, `.cex`, `.mpt`, `.bin`, `.txt`, `.csv`, `.tsv`, `.xlsx`, `.json`.
- `localStorage` keys (`ecm.*`), `OriginStylePreset` values (`classic_heavy`, `acs_modern`, `nature_clean`), Origin sheet/graph names, and `science/` mathematical formulas, QC thresholds, and canonical hash inputs.
- UI design baseline in `DESIGN.md`.
