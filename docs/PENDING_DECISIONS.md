# Pending Decisions Requiring Product or Breaking-Change Confirmation

Items listed below were identified during architectural governance and intentionally deferred because they involve product behavior changes, breaking wire/file compatibility, visual changes, or new external toolchain dependencies. Independent non-breaking governance continues without waiting on these items.

1. **Browser-only Preview & Fallback Parsers (`src/eis/fallbackParsers.ts`, `inspectSpectrum` heuristic fallback)**
   - **Current state**: Browser-mode fallback parsers for CHI/BioLogic EIS & CC files and heuristic `inspectSpectrum` remain active and are covered by existing unit tests (`src/eis/bridge.test.ts`, `src/eis/bridgeAndBounds.test.ts`, `src/app/uiWorkbench.test.ts`).
   - **Decision needed**: Confirm whether pure browser preview (outside Tauri WebView) is still a product requirement. If desktop-only is chosen, heuristic `inspectSpectrum` and browser fallback parsers can be deleted.

2. **Legacy Tauri IPC Commands (`read_file_bytes_cmd`, `write_file_bytes_to_path_cmd`)**
   - **Current state**: Registered in `src-tauri/src/lib.rs`, currently have 0 frontend `invoke()` call sites (`read_file_binary_cmd` and atomic write commands replaced them). Kept registered for wire compatibility and covered by allowlist in IPC manifest test.
   - **Decision needed**: Confirm whether external scripts or plugins depend on these commands before removing them.

3. **Legacy Project Formats & Dual-Write Fields (`.gittdcr`, `.ecmaster`, `session_v1`, `eisExcludedByKey`)**
   - **Current state**: Preserved intact for backward compatibility with user archives created in earlier versions.
   - **Decision needed**: Confirm deprecation timeline before removing legacy archive loaders or stopping `eisExcludedByKey` dual-write.

4. **Visual Polish vs `DESIGN.md` / `sloplint` Findings (Gradients, Color Literals Outside Tokens, 4px Grid, Minor Narrow-Pane Clipping)**
   - **Current state**: `sloplint src --scope app` flags existing gradients, hardcoded color literals in `src/index.css` / `src/product-workbench.css`, and minor copy formatting (`–`, `·`). Live browser inspection (`1440×900` / `1280×800`) also noted 3 minor pre-existing narrow-pane horizontal clippings (EIS Bode 2-column grid when both sidebars are open, EIS queue filter placeholder truncation, and CC segment table rightmost header overflow). Changing these alters visible UI appearance.
   - **Decision needed**: Confirm whether to keep pixel-identical current visuals or execute a dedicated visual-refinement pass with `browser` before/after comparison.

5. **External Toolchain & Remote CI (`.github/workflows/ci.yml`, ESLint, `dependency-cruiser`, `ts-rs`)**
   - **Current state**: Architecture boundaries are enforced with zero extra npm dependencies via `tests/architecture/architecture.guard.test.ts`. No `.github/workflows/` CI file was added to avoid unapproved repo/CI workflow changes.
   - **Decision needed**: Confirm whether to add GitHub Actions CI (`npm run check` + `cargo test --workspace`) and/or ESLint/Clippy CI checks.

6. **IPC Binary Transfer & Structured Rust Errors (`parse_eis_bytes_cmd`, `load_cc_payloads_cmd`)**
   - **Current state**: Some byte-passing IPC commands still serialize `Vec<u8>` via JSON arrays (`Array.from(bytes)`) and return `Result<T, String>`.
   - **Decision needed**: Confirm whether to migrate these to Tauri raw binary `Request`/`Response` and typed `{ code, message }` error envelopes in a future minor release.

7. **Further `PulseWorkbench.tsx` State/Recipe Decomposition & Branch Merge into `main`**
   - **Current state**: `PulseWorkbench.tsx` has been reduced from `6,748` to `4,186` lines with all 4 pages, audit drawer, export builders, normalization worker client, and helpers extracted under `src/workspaces/pulse/` and `src/app/normalizeWorker.ts`. The remaining lines coordinate tightly coupled React state/effects across project IO, material adaptation, and inline recipe dialogs.
   - **Decision needed**: Confirm whether to merge the current isolated branch (`oc/arch-governance-20261202-165800-f63f`) into `main` now (clean, fully verified) or continue a follow-up state-hook extraction pass for `PulseWorkbench.tsx` first.
