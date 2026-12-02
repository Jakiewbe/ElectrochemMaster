# ElectrochemMaster Architecture Map

> Living architectural map of ElectrochemMaster (`v0.5.1`). Updated alongside every governance batch.

## 1. System Overview & Target Layer DAG

ElectrochemMaster is a Tauri v2 + Rust + React 19 + TypeScript + Python desktop scientific workbench integrating four electrochemical workflows: **EIS / DRT**, **Pulse Kinetics (GITT / DCR / HPPC)**, **CHI Constant-Current (CC)**, and **Cross-Modal Kinetics**.

```mermaid
flowchart TD
    Main["src/main.tsx + src/App.tsx\n(Root Shell & Router)"]
    WS["src/workspaces/\n(Eis, Pulse, Cc, CrossModal)"]
    COMP["src/components/\n(Reusable Plots & Controls)"]
    APP["src/app/ + src/workers/\n(Orchestration, Exports, Workers, Recipes)"]
    PROD["src/product/\n(GITT/DCR Domain Projections & Profiles)"]
    EIS["src/eis/\n(EIS/CC Domain State, Unified Archive, Bridge)"]
    PLAT["src/platform/\n(Tauri Runtime, Native IO, Storage, File Classifier, Origin IPC)"]
    ADAPT["src/adapters/\n(Neware, LAND, BioLogic, Tabular Parsers)"]
    SCI["src/science/\n(Pure Physics, Exact Time, Contracts, Hash, GITT/DCR Solvers)"]
    TAURI["src-tauri/src/commands/\n(Thin IPC Layer)"]
    CORE["crates/eismaster-core/src/\n(CNLS Fit, Lin-KK, Native DRT, CC, Exports)"]
    PY["origin_bridge/\n(OriginPro COM Export Scripts)"]

    Main --> WS & COMP & APP & EIS & PLAT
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
| EIS spectra, fits, per-spectrum settings, dirty flags, Lin-KK, batch config | `App.tsx` (session state) + `src/eis/spectrumState.ts` | `.ecproject` (`workbench-state.json`) |
| CHI CC merged curves & mass/current parameters | `App.tsx` + `CcWorkbench` | `.ecproject` (`workbench-state.json`) |
| Cross-modal potential & temperature overrides | `App.tsx` + `CrossModalWorkbench` | `.ecproject` (`workbench-state.json`) |
| Pulse datasets, canonical rows, workbench recipe, GITT/DCR analysis cache | `PulseWorkbench` + `src/app/useBatchAnalysis.ts` + `src/app/analysisCache.ts` | `.pulselab` & embedded `pulse-archive.pulselab` inside `.ecproject` |
| UI preferences (`themeMode`, `plotSurface`, `plotSurfacePinned`, `lastModule`, `railCollapsed`, queue collapses, Origin style presets, pulse recipe habits) | `src/platform/storage.ts` (`ecm.*` keys) | `window.localStorage` |
| Atomic file write staging sessions | `src-tauri/src/commands/io.rs` (`OnceLock<Mutex<HashMap>>`) | Same-directory `.ecmtmp` atomic rename |
| Origin COM process lock & fallback Python cache | `origin_bridge/origin_styles.py` & `crates/eismaster-core/src/origin_export.rs` | Temp lockfile & process `OnceLock` |

## 3. Baseline Entropy Inventory (Captured at `6cce573`)

### A. Circular Dependencies (4 SCCs — Target: 0)
1. `src/adapters/land/cex.ts` ↔ `src/adapters/neware/normalize.ts`
2. `src/product/recipe/materialAdaptation.ts` ↔ `src/product/recipe/index.ts` ↔ `src/app/recipe.ts`
3. `src/workers/project.worker.ts` ↔ `src/app/projectWorker.ts`
4. `src/workspaces/{Cc,CrossModal,Eis,Pulse}Workbench.tsx` ↔ `src/App.tsx`

### B. Dead & Orphan Code (Target: Deleted)
- `src/utils/dcrSolver.js` (206 lines) and `src/utils/gittSolver.js` (742 lines) — zero callers, kept `allowJs: true` alive.
- `src/science/index.ts` — zero prod/test importers.

### C. Cross-Layer / Parallel Implementation Seams
- Duplicate Tauri runtime detection: `isTauriRuntime()` (`src/eis/bridge.ts`) vs `isDesktopRuntime()` (`src/app/fileExport.ts`).
- Overloaded `src/eis/bridge.ts` (1,137 lines) creating bidirectional `app ↔ eis` coupling.
- Direct `@tauri-apps/api` calls in `src/App.tsx` and `src/workspaces/EisWorkbench.tsx`.
- Scattered `window.localStorage` calls across 5 files with mixed boolean encodings (`'true'`/`'false'` vs `'1'`/`'0'`).
- Parallel TS (`classifyFileHeader`) and Rust (`classify_name_and_header`) file classifiers without a shared golden parity test.
- Duplicated helpers across `science/`, `adapters/`, `product/gitt/`, `app/*PlotExport.ts`, `components/`, and `workspaces/`.
- Duplicated resource-root discovery in `src-tauri/src/commands.rs`.

### D. Monolithic God-Files (Baseline Line Counts)
| File | Baseline Lines | Target Structure |
|---|---:|---|
| `src/workspaces/PulseWorkbench.tsx` | 6,748 | Coordinator + `src/workspaces/pulse/{helpers,pages,hooks}/*` |
| `src/workspaces/EisWorkbench.tsx` | 3,516 | Coordinator + `src/workspaces/eis/{hooks,views,modals}/*` |
| `crates/eismaster-core/src/fitting.rs` | 3,266 | `fitting/{mod,optimizer,models,batch,export,tests}.rs` |
| `src/index.css` + `src/product-workbench.css` | 5,063 | Unified `--ecm-*` token SSOT (zero visual drift) |
| `src/components/eis/EisPlots.tsx` | 1,985 | `components/eis/{plotAxis,NyquistChart,BodeChart,ResidualChart,BatchEisTrendChart,NativeDrtChart}.tsx` + thin barrel |
| `origin_bridge/export_pulse_origin.py` | 1,837 | Thin entry + `pulse_common.py`, `pulse_gitt.py`, `pulse_dcr.py` |
| `src/App.tsx` | 1,532 | Thin shell + session/import/project hooks & navigation components |
| `src/workspaces/CrossModalWorkbench.tsx` | 1,430 | Coordinator + chart/table panels & helpers |
| `src-tauri/src/commands.rs` | 1,294 | `commands/{mod,io,classify,eis,drt,cc,origin,resources}.rs` |
| `src/eis/bridge.ts` | 1,137 | `src/platform/*` + `src/eis/fallbackParsers.ts` + focused `src/eis/bridge.ts` |
