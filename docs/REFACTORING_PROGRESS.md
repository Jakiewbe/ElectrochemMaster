# Architecture Governance Progress & Task Pool

- **Baseline Commit (`main`)**: `6cce573`
- **Isolated Worktree Branch**: `oc/arch-governance-20261202-165800-f63f`
- **Baseline Verification**:
  - Frontend `npm run check`: 57 test files, 455 passed / 5 skipped, `tsc` 0 errors, `vite build` clean.
  - Rust `cargo test --workspace`: 106 passed (99 `eismaster-core` + 3 `real_data_parity` + 4 `src-tauri`).
  - Python `py_compile`: 3/3 `origin_bridge/*.py` clean.

## Batch Execution Log

| Batch | Scope | Status | Commit | Notes |
|---|---|---|---|---|
| B0 | Governance docs (`AGENTS.md`, `docs/ARCHITECTURE.md`, ADRs, progress, pending decisions) + delete dead `src/utils/{dcrSolver,gittSolver}.js` & orphan `src/science/index.ts` + harden `tsconfig.json` (`allowJs: false`) + fix `vitest.config.ts` Windows root casing | Done | B0 commit | 57/57 Vitest files pass (incl. lowercase drive cwd); `tsc --noEmit` & `vite build` clean |
| B1 | Eliminate all 4 circular dependencies (`workspaces ↔ App`, `workers ↔ app`, `adapters/land ↔ adapters/neware`, `product/recipe ↔ app/recipe`) | Done | B1 commit | 0 SCC cycles, 0 orphan prod files, 0 `product → app` edges, 0 `workspaces → App` edges; 57/57 Vitest pass |
| B2 | Add automated architecture guard suite (`tests/architecture/architecture.guard.test.ts`), shared file-classification golden (`tests/fixtures/file-classification-golden.json`), IPC manifest parity, version sync, and line-budget ratchet | Done | B2 commit | 8/8 TS architecture guards + Rust shared-golden classifier test pass (`npm run check` + `cargo test`) |
| B3 | Create canonical `src/platform/` layer (Tauri runtime, native file IO/save, preferences storage, file classifier, Origin types/IPC), split `src/eis/bridge.ts` (`fallbackParsers.ts`), break `app ↔ eis` coupling | Done | B3 commit | `bridge.ts` 1137→442L; 0 `app→eis`; `@tauri-apps/*` & `localStorage` locked to `platform/` |
| B4 | Deduplicate canonical helpers across `science/`, `adapters/`, `product/gitt/`, `app/*PlotExport.ts`, and shared UI formatters | Done | B4 commit | Canonicalized `science/time.ts`, `adapters/shared.ts`, `app/plotExportShared.ts`, `components/formatters.ts`, and GITT step helpers |
| B5 | Modularize Rust `src-tauri/src/commands.rs` (`commands/*.rs` + unified `resources.rs`) and `crates/eismaster-core/src/fitting.rs` (`fitting/{mod,optimizer,models,batch,export,tests}.rs`) | Done | B5A + B5B | 0 Rust warnings; all Rust unit + parity tests + TS architecture guards green |
| B6 | Decompose `src/components/eis/EisPlots.tsx` (5 charts + `plotAxis.ts`) and `src/App.tsx` (1481→437L; `src/shell/{useWorkbenchSession,NavigationRail,AppOverlays}`) + deduplicate native/browser import routing | Done | `7a5bbb7` + B6B | 58/58 Vitest pass; `shell/` unidirectional guard added; `App.tsx` line budget locked to 450L |
| B7 | Decompose `src/workspaces/EisWorkbench.tsx` (3482→1672L) into `workspaces/eis/{eisShared,useMatlabDrtBridge,EisQueueSidebar,EisSingleCanvas,EisSingleInspector,EisBatchViews,EisDrtViews}` + deduplicate 4x spectrum import commit paths | Done | B7 commit | `EisWorkbench.tsx` cut by 52%; all EIS subviews & MATLAB bridge isolated under `workspaces/eis/` |
| B8 | Decompose `src/workspaces/PulseWorkbench.tsx` (6697→4186L) into `app/normalizeWorker.ts` + `workspaces/pulse/{pulseHelpers,pulseExportBuilders,PulseEmptyState,PulseAuditDrawer,PulseDataPage,PulseDcrPage,PulseGittPage,PulseReportPage}` + deduplicate 3x GITT export eligibility & plot bundle assembly | Done | `21f6845` + B8B | Eliminated last `workspaces→workers` edge (guarded); deduplicated 3x GITT export builders; all 4 Pulse pages & audit drawer isolated |
| B9 | Decompose `src/workspaces/CrossModalWorkbench.tsx` (1426→539L; `workspaces/crossModal/{crossModalExport,ArrheniusPanel,SynchronizedKineticsCanvas}`) + modularize `origin_bridge/export_pulse_origin.py` (1836→116L; `pulse_data.py`, `pulse_gitt.py`, `pulse_dcr.py` + 6 Python unit tests) + consolidate 19 `--product-*` CSS aliases into canonical `--ecm-*` tokens | Done | B9 commit | `CrossModalWorkbench` -62%; `export_pulse_origin.py` -94%; 0 `--product-*` aliases (guarded); 6/6 Python unit tests pass |
| B10 | Tighten line-budget ratchet, full regression suite (`npm run check`, `cargo test --workspace`, `py_compile`), live browser render check, and independent `agy-worker` commit review | Pending | — | — |
