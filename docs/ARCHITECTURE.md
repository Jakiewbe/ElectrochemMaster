# ElectrochemMaster Architecture Map

> Living architectural map of ElectrochemMaster (`v0.5.1`). Updated alongside every governance batch.

## 1. System Overview & Target Layer DAG

ElectrochemMaster is a Tauri v2 + Rust + React 19 + TypeScript + Python desktop scientific workbench integrating four electrochemical workflows: **EIS / DRT**, **Pulse Kinetics (GITT / DCR / HPPC)**, **CHI Constant-Current (CC)**, and **Cross-Modal Kinetics**.

```mermaid
flowchart TD
    Main["src/main.tsx + src/App.tsx\n(Thin Root Entry & Router)"]
    SHELL["src/shell/\n(useWorkbenchSession, NavigationRail, AppOverlays)"]
    WS["src/workspaces/\n(Eis + eis/*, Pulse + pulse/*, CrossModal + crossModal/*, Cc)"]
    COMP["src/components/\n(Reusable Plots, components/eis/*, formatters)"]
    APP["src/app/ + src/workers/\n(Orchestration, Exports, Workers, Recipes)"]
    PROD["src/product/\n(GITT/DCR Domain Projections & Profiles)"]
    EIS["src/eis/\n(EIS/CC Domain State, Unified Archive, Bridge, Fallback Parsers)"]
    PLAT["src/platform/\n(Tauri Runtime, Native IO, Storage, File Classifier, Origin IPC, XLSX)"]
    ADAPT["src/adapters/\n(Neware, LAND, BioLogic, Tabular Parsers, Shared Contracts)"]
    SCI["src/science/\n(Pure Physics, Exact Time, Contracts, Hash, GITT/DCR Solvers)"]
    TAURI["src-tauri/src/commands/\n(mod, resources, io, classify, eis, drt, cc, origin)"]
    CORE["crates/eismaster-core/src/\n(fitting/{mod,optimizer,models,batch,export,tests}, Lin-KK, DRT, CC)"]
    PY["origin_bridge/\n(export_eis_origin, export_pulse_origin -> pulse_{data,gitt,dcr})"]

    Main --> SHELL & WS & COMP & APP & EIS & PLAT
    SHELL --> WS & COMP & APP & EIS & PLAT
    WS --> COMP & APP & PROD & EIS & PLAT & SCI
    COMP --> PROD & EIS & SCI
    APP --> PROD & ADAPT & PLAT & SCI
    PROD --> ADAPT & SCI
    EIS --> PLAT
    ADAPT --> SCI
    PLAT --> TAURI
    TAURI --> CORE
    CORE --> PY
```

## 2. State Ownership Map

| State Domain | Owner | Persistence |
|---|---|---|
| EIS spectra, fits, per-spectrum settings, dirty flags, Lin-KK, batch config | `src/shell/useWorkbenchSession.ts` + `src/eis/spectrumState.ts` | `.ecproject` (`workbench-state.json`) |
| CHI CC merged curves & mass/current parameters | `src/shell/useWorkbenchSession.ts` + `CcWorkbench` | `.ecproject` (`workbench-state.json`) |
| Cross-modal potential & temperature overrides | `src/shell/useWorkbenchSession.ts` + `CrossModalWorkbench` | `.ecproject` (`workbench-state.json`) |
| Pulse datasets, canonical rows, workbench recipe, GITT/DCR analysis cache | `PulseWorkbench` + `src/app/useBatchAnalysis.ts` + `src/app/analysisCache.ts` | `.pulselab` & embedded `pulse-archive.pulselab` inside `.ecproject` |
| UI preferences (`themeMode`, `plotSurface`, `plotSurfacePinned`, `lastModule`, `railCollapsed`, queue collapses, Origin style presets, pulse recipe habits) | `src/platform/storage.ts` (`ecm.*` keys) | `window.localStorage` |
| Atomic file write staging sessions | `src-tauri/src/commands/io.rs` (`OnceLock<Mutex<HashMap>>`) | Same-directory `.ecmtmp` atomic rename |
| Origin COM process lock & fallback Python cache | `origin_bridge/origin_styles.py` & `crates/eismaster-core/src/origin_export.rs` | Temp lockfile & process `OnceLock` |

## 3. Governance Convergence Ledger (`6cce573` → Current)

### A. Structural Invariants Achieved (All Mechanically Guarded)
- **Circular dependencies**: `4 SCCs → 0 SCCs` (Tarjan SCC guard across all `src/**/*.{ts,tsx}`).
- **Orphan / legacy JS code**: Deleted `src/utils/{dcrSolver,gittSolver}.js` (948 lines) and orphan `src/science/index.ts`; `allowJs: false` locked.
- **Layer inversions eliminated**: `5 product → app → 0`, `app → eis → 0`, `workspaces → App/shell/workers → 0`, direct `@tauri-apps/*` outside `platform/`/`eis/bridge.ts → 0`, direct `window.localStorage` outside `platform/storage.ts → 0`.
- **Cross-language SSOT**: Shared `tests/fixtures/file-classification-golden.json` verified identically by TS Vitest and Rust `cargo test`; IPC manifest parity verified between frontend `invoke()`/`tauriInvoke()` and `src-tauri/src/lib.rs`.
- **CSS Design Token SSOT**: Deleted all 19 `--product-*` aliases and fixed the dangling `--product-text-secondary` token; canonical `--ecm-*` tokens locked by architecture guard.

### B. Monolith Decomposition Results
| File | Baseline (`6cce573`) | Current Lines | Resulting Module Layout |
|---|---:|---:|---|
| `src/workspaces/PulseWorkbench.tsx` | 6,748 | 4,186 | Coordinator + `app/normalizeWorker.ts` + `workspaces/pulse/{pulseHelpers,pulseExportBuilders,PulseEmptyState,PulseAuditDrawer,PulseDataPage,PulseDcrPage,PulseGittPage,PulseReportPage}` |
| `src/workspaces/EisWorkbench.tsx` | 3,516 | 1,673 | Coordinator + `workspaces/eis/{eisShared,useMatlabDrtBridge,EisQueueSidebar,EisSingleCanvas,EisSingleInspector,EisBatchViews,EisDrtViews}` |
| `crates/eismaster-core/src/fitting.rs` | 3,266 | 886 (`mod.rs`) | `fitting/{mod,optimizer,models,batch,export,tests}.rs` (`optimizer`/`models` decoupled from `rust_xlsxwriter`) |
| `src/components/eis/EisPlots.tsx` | 1,985 | Deleted (0) | `components/eis/{plotAxis,NyquistChart,BodeChart,ResidualChart,BatchEisTrendChart,NativeDrtChart}` |
| `origin_bridge/export_pulse_origin.py` | 1,837 | 116 | Thin CLI + `origin_bridge/{pulse_data,pulse_gitt,pulse_dcr}.py` + `tests/oracles/test_origin_pulse_data.py` |
| `src/App.tsx` | 1,532 | 437 | Thin router + `src/shell/{useWorkbenchSession,NavigationRail,AppOverlays}` |
| `src/workspaces/CrossModalWorkbench.tsx` | 1,430 | 539 | Coordinator + `workspaces/crossModal/{crossModalExport,ArrheniusPanel,SynchronizedKineticsCanvas}` |
| `src-tauri/src/commands.rs` | 1,294 | 18 (`mod.rs`) | `commands/{mod,resources,io,classify,eis,drt,cc,origin}.rs` |
| `src/eis/bridge.ts` | 1,137 | 442 | `src/platform/{tauriRuntime,nativeFiles,fileExport,storage,fileClassification,originBridge}.ts` + `src/eis/fallbackParsers.ts` + focused `src/eis/bridge.ts` |

## 4. Enforceable Architecture Guards (`tests/architecture/architecture.guard.test.ts`)

1. Zero circular dependencies across all production TypeScript modules (Tarjan SCC).
2. Zero JavaScript source files in `src/` and `tsconfig.json` `allowJs === false`.
3. Zero orphan production files inside `src/` (only `main.tsx` may have 0 incoming edges).
4. Strict unidirectional layer boundaries across `science`, `adapters`, `platform`, `product`, `eis`, `app`, `workers`, `components`, `workspaces`, and `shell` (parsed via TypeScript AST with type-only vs runtime distinction).
5. Direct `window.localStorage` isolated exclusively to `src/platform/storage.ts`.
6. Canonical `--ecm-*` CSS design tokens only (forbids legacy `--product-*` aliases across CSS/TS/TSX).
7. Rust `fitting/optimizer.rs` and `fitting/models.rs` decoupled from `rust_xlsxwriter` and `fitting::export`.
8. Frontend Tauri `invoke()`/`tauriInvoke()` commands strictly synchronized with `src-tauri/src/lib.rs` `generate_handler![]` (parsed via TypeScript AST).
9. Shared cross-language file-classification golden parity (`tests/fixtures/file-classification-golden.json`, incl. `.bin` minimum-length boundaries, also tested in Rust).
10. Synchronized app version across `package.json`, `Cargo.toml` manifests, `tauri.conf.json`, and `README.md`.
11. Line-count ratchet budgets (`tests/architecture/line-budget.json`, failing on stale paths) plus default ceilings for unbudgeted `src/` TS/TSX (`1,200`), Rust `fitting/` (`900`), Tauri `commands/` (`400`), and `origin_bridge/` Python (`1,100`).
