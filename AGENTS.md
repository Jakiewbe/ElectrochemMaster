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
- Python Origin bridge syntax check & unit tests:
  ```powershell
  .\origin_runtime\python.exe -m py_compile origin_bridge\origin_styles.py origin_bridge\export_eis_origin.py origin_bridge\export_pulse_origin.py origin_bridge\export_kinetics_origin.py origin_bridge\pulse_data.py origin_bridge\pulse_gitt.py origin_bridge\pulse_dcr.py origin_bridge\kinetics_cycling.py origin_bridge\kinetics_cv.py origin_bridge\kinetics_transient.py origin_bridge\kinetics_cross_modal.py
  .\origin_runtime\python.exe -m unittest discover -s tests\oracles -p "test_*.py" -v
  ```

## Layer Dependency Rules (Enforced by `tests/architecture/architecture.guard.test.ts`)

Dependencies must flow strictly downward with **zero circular dependencies**:

1. `src/science/` — Pure electrochemical physics, exact integer time (`time.ts`), canonical contracts, material presets, hashing, statistics, GITT & DCR solvers, EIS physical derived metrics (`eisDerived.ts`), long-term cycling & ICA/DVA (`cycling/`), multi-scan CV & Dunn separation (`cv/`), Bruce-Vincent transference (`transference/`), and planar Wen-1979 PITT (`pitt/`).
   - **Must not** import React, DOM, `@tauri-apps/*`, `adapters/`, `platform/`, `eis/`, `product/`, `app/`, `components/`, `workspaces/`, or `shell/`.
2. `src/adapters/` — Pure instrument parsers (Neware `.ndax`/`.ndc`, LAND `.cex`, BioLogic `.mpt`, Tabular `.csv`/`.tsv`/`.xlsx`, plus multi-cycle `cycling/`, multi-scan `cv/`, and potentiostatic CA/PITT `potentiostatic/`), canonical `contracts.ts`, `resolution.ts`, and `shared.ts`.
   - **May import** `science/` and shared `adapters/` helpers only (no cycles between vendor adapters).
3. `src/platform/` — Single Source of Truth for OS/runtime abstractions (`tauriRuntime.ts`, `nativeFiles.ts`, `fileExport.ts`, `storage.ts`, `fileClassification.ts`, `originBridge.ts`, `xlsx.ts`).
   - **Only layer** permitted to import `@tauri-apps/*` (plus `src/eis/bridge.ts` for EIS/DRT/CC IPC) or read/write `window.localStorage` / `__TAURI_INTERNALS__` (with `src/theme.ts` delegating to `src/platform/storage.ts`).
4. `src/eis/` — Pure EIS/CC/Arrhenius domain logic, spectrum state, `.ecproject` unified archive, browser `fallbackParsers.ts`, and focused EIS/DRT/CC `bridge.ts`.
   - **May import** `eis/`, `platform/`, and `science/` only.
5. `src/product/` — Pure GITT/DCR domain models, protocols, minimal experiment recipe rules, series visibility, and project status projections.
6. `src/app/` — Application orchestration: analysis pipeline, recipe management, `materialAdaptation.ts`, `demo/`, project persistence/archives, XLSX/CSV/Origin export builders (`plotExportShared.ts`), worker protocols (`*WorkerProtocol.ts`) & worker clients (`normalizeWorker.ts`, `projectWorker.ts`, `useBatchAnalysis.ts`), and `workbenchTypes.ts`.
   - **Must not** import `eis/`, `components/`, `workspaces/`, `shell/`, or `App.tsx`.
7. `src/workers/` — Web Workers importing only `*WorkerProtocol.ts` and pure execution modules (never worker client wrappers).
8. `src/components/` — Reusable UI, shared `formatters.ts`, and focused scientific plots (`components/eis/*`, `components/kinetics/*`). Never import `workspaces/`, `shell/`, or `App.tsx`.
9. `src/workspaces/` — Feature workbenches (`EisWorkbench` + `workspaces/eis/*`, `PulseWorkbench` + `workspaces/pulse/*`, `KineticsWorkbench` + `workspaces/kinetics/*`, `CrossModalWorkbench` + `workspaces/crossModal/*`, `CcWorkbench.tsx`). Never import `App.tsx`, `shell/`, or `workers/`.
10. `src/shell/` — Root shell session hook (`useWorkbenchSession.ts`), `sessionKineticsHelper.ts`, `WorkbenchStageViews.tsx`, `NavigationRail.tsx`, and `AppOverlays.tsx`. Never import `App.tsx`.
11. `src/App.tsx`, `src/main.tsx` — Thin root shell and module router.

## Rust, Python & CSS Boundaries

- `crates/eismaster-core/src/`: Pure scientific Rust core (`fitting/{mod,optimizer,models,custom_ast,batch,export,tests}`, `drt`, `lin_kk`, `cc`, `origin_export`). Keeps `optimizer.rs` and `models.rs` strictly decoupled from `rust_xlsxwriter` and `fitting::export`.
- `src-tauri/src/commands/`: Thin Tauri IPC layer organized by domain (`mod`, `resources`, `io`, `classify`, `eis`, `drt`, `cc`, `origin`, incl. `export_kinetics_origin_opju_cmd`). All command names in `src-tauri/src/lib.rs` must stay wire-compatible and match frontend `invoke()` calls.
- `origin_bridge/`: Keep stable CLI entry points `export_eis_origin.py`, `export_pulse_origin.py`, and `export_kinetics_origin.py` (resolved by filename in Rust `origin_export.rs`), delegating shared Pulse builders (`pulse_{data,gitt,dcr}.py`) and Kinetics builders (`kinetics_{cycling,cv,transient,cross_modal}.py`).
- `src/index.css` & `src/product-workbench.css`: Use canonical `--ecm-*` CSS custom properties exclusively (legacy `--product-*` token aliases are forbidden by architecture guard).

## Invariant Compatibility Contracts (Never Break Without Explicit Approval)

- Persisted schema identifiers & versions: `electrochemmaster_unified_v2`, `electrochemmaster_kinetics_v1`, `electrochemmaster_session_v1`, `gitt-dcr-workbench-project-v1`, `gitt-dcr-workbench-recipe-v1` (`1.2.0`), `.ecproject` ZIP entry names (`workbench-state.json` at offset `0`, `pulse-archive.pulselab`, optional `kinetics-state.json`), and `.ecmtmp` staging suffix.
- Supported archive/data extensions: `.ecproject`, `.pulselab`, `.gittdcr`, `.ecmaster`, `.ndax`, `.ndc`, `.cex`, `.mpt`, `.bin`, `.txt`, `.csv`, `.tsv`, `.xlsx`, `.json`.
- `localStorage` keys (`ecm.*`), `OriginStylePreset` values (`classic_heavy`, `acs_modern`, `nature_clean`), Origin sheet/graph names, and `science/` mathematical formulas, QC thresholds, and canonical hash inputs.
- UI design baseline in `DESIGN.md`.
