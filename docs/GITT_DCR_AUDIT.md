# GITT & DCR Underlying Algorithm Audit Report

- **Audit Date**: 2026-11-20 (v0.4.0 baseline) · 2026-11-27 (v0.5.0 multi-chemistry addendum)
- **Scope**: `ElectrochemMaster` v0.4.0 – v0.5.0 (`src/science/gitt/*`, `src/science/dcr/*`, `src/science/material.ts`, `src/science/materialPresets.ts`, `src/science/soc.ts`, `src/adapters/neware/*`, `src/adapters/land/*`, `src/adapters/biologic/*`, `src/adapters/tabular/*`)
- **Verification Basis**:
  1. Direct line-by-line inspection of all GITT, DCR, geometry, material, SOC, and adapter implementations.
  2. Independent dependency-free Python oracles (`tests/oracles/reference_oracles.py` + `tests/oracles/multi_chemistry_oracle.py`) cross-checked against `tests/oracles/oracle_pack_v1.json` (`oraclePackVersion: 1.1.0`) and multi-chemistry regression fixtures.
  3. Full Vitest suite (`npm run test:run`, including `tests/oracles/oracle_pack.test.ts`, `tests/oracles/multi_chemistry_oracle.test.ts`, `src/science/gitt/analyze.test.ts`, and `src/science/dcr/analyze.test.ts`).

---

## 1. Executive Verdict

**No mathematical or unit-conversion bugs were found in the core GITT or DCR algorithms.** All formulas, sign conventions, unit conversions, error-propagation expressions, and numerical outputs match independent first-principles derivations to machine precision (`rel_err <= 1e-14`).

Two deliberate **modeling / policy choices** are documented in Section 3 below for transparency (neither is a bug, and no QC thresholds were altered).

---

## 2. Formula & Numerical Verification Table

| Quantity | Formula | Code Location | Independent Value | App / Oracle Value | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Single-face electrode area $A$ | $A = \pi (d/2)^2$ ($d$ in cm) | [geometry.ts](../src/science/gitt/geometry.ts#L41) | `1.130973 cm²` ($d=1.2\text{ cm}$) | Exact match (`0` diff) | **PASS** |
| Equivalent thickness $L$ | $L = \frac{m V_m}{M A}$ (consistent with $V_m = M/\rho \Rightarrow L = \frac{m}{\rho A}$) | [geometry.ts](../src/science/gitt/geometry.ts#L42-L44) | `5.305165e-4 cm` ($m=1.5\text{ mg}, \rho=2.5$) | `5.305165e-4 cm` (`err < 1e-15`) | **PASS** |
| Relative thickness uncertainty $u_r(L)$ | $\sqrt{(u_m/m)^2 + (2 u_d/d)^2 + (u_\rho/\rho)^2}$ | [geometry.ts](../src/science/gitt/geometry.ts#L120-L124) | Exact 1st-order Gaussian propagation ($\partial \ln A / \partial \ln d = 2$) | Exact match | **PASS** |
| GITT Weppner–Huggins endpoint $D_{\text{ep}}$ | $D = \frac{4}{\pi \tau} L^2 \left(\frac{\Delta E_s}{\Delta E_t}\right)^2$ | [analyze.ts](../src/science/gitt/analyze.ts), [endpoint.ts](../src/science/gitt/endpoint.ts) | `1.000000000000e-10 cm²/s` | `1.000000000000e-10 cm²/s` (`rel_err = 0.00`) | **PASS** |
| GITT $\sqrt{t}$-regression $D_{\text{reg}}$ | $D = \frac{4}{\pi} \left(\frac{L \Delta E_s}{\tau \cdot \mathrm{d}E/\mathrm{d}\sqrt{t}}\right)^2$ | [regressionMetric.ts](../src/science/gitt/regressionMetric.ts), [fit.ts](../src/science/gitt/fit.ts) | `1.000000000000e-10 cm²/s` (`slope = 0.01128379 V/s^0.5`) | `1.000000000000e-10 cm²/s` (`rel_err = 7.88e-15`) | **PASS** |
| GITT dimensionless Fourier numbers | $F_{\text{pulse}} = D\tau/L^2$, $F_{\text{fit}} = D t_{\text{fit,end}}/L^2$ | [analyze.ts](../src/science/gitt/analyze.ts) | `0.04` / `0.01` | `0.04` / `0.01` (`rel_err < 1e-15`) | **PASS** |
| GITT endpoint consistency error | $\frac{\lvert \Delta E_{\text{obs}} - \text{slope}\cdot\sqrt{\tau} \rvert}{\max(\lvert \Delta E_{\text{obs}} \rvert, \lvert \Delta E_{\text{pred}} \rvert, 5\sigma_V)}$ | [analyze.ts](../src/science/gitt/analyze.ts) | `3.9356e-15` | `3.9356e-15` | **PASS** |
| Single-pulse DCR (`DCR_first_sample`, `5s`, `10s`, `30s`) | $R(t) = \frac{V(t) - V_{\text{base}}}{I(t) - I_{\text{base}}}$ (both charge & discharge yield $R > 0$) | [analyze.ts](../src/science/dcr/analyze.ts#L161-L250) | `50.0`, `50.0`, `75.0`, `100.0 Ω` (`DCR_1s`: `not_computable`) | `50.0`, `50.0`, `75.0`, `100.0 Ω` (`rel_err < 1e-14`) | **PASS** |
| Two-current differential DCR | $R_{\text{diff}} = \frac{E_{\text{small,end}} - E_{\text{large,end}}}{I_{\text{small,med}} - I_{\text{large,med}}}$ with $\lvert I_{\text{large}} \rvert > \lvert I_{\text{small}} \rvert$ | [analyzeDifferential.ts](../src/science/dcr/analyzeDifferential.ts#L123-L141) | `50.0 Ω` ($I_1=-1\text{ mA}, I_2=-10\text{ mA}, \Delta E=0.45\text{ V}$) | Exact match (`R > 0`, rejects $\lvert I_2 \rvert \le \lvert I_1 \rvert$) | **PASS** |
| Baseline drift & quantization noise | Theil–Sen slope ($\times 60{,}000 \to \text{mV/min}$); $\sigma_{\text{quant}} = \Delta V_{\text{res}} / \sqrt{12}$ | [analyze.ts](../src/science/dcr/analyze.ts#L199-L215) | Standard uniform quantization variance $\Delta^2/12$ | Exact match | **PASS** |
| SOC / DOD integration & duplicate-tick handling | Trapezoidal integration with boundary skip + duplicate-tick deduplication | [soc.ts](../src/science/soc.ts) | `net = -0.011111 Ah`, `throughput = 0.016667 Ah`, `SOC = 50.0% -> 49.444%` | Exact match (`oracle_pack.test.ts` PASS) | **PASS** |

---

## 3. Documented Modeling & Policy Choices (Verified Intentional, Not Bugs)

1. **Two-current differential DCR is restricted to discharge steps (`analyzeDifferential.ts:75`)**:
   - Single-pulse DCR (`src/science/dcr/analyze.ts`) supports both `'charge'` and `'discharge'` pulses with symmetric sign handling ($R > 0$ for both).
   - Two-current differential DCR (`src/science/dcr/analyzeDifferential.ts`) explicitly requires `canonicalStepType === 'discharge'` because it models the standard CFx / primary-cell two-rate discharge pulse protocol (`I1` low-rate -> `I2` high-rate). If two-current charge DCR is ever needed in the future, it can be enabled via an explicit protocol option without affecting existing discharge QC.
2. **Molar volume authority consistency check (`geometry.ts:47-65`)**:
   - When `molarVolumeAuthority === 'derived_from_density'`, `geometry.ts` verifies $\lvert V_m - M/\rho \rvert / (M/\rho)$ against `2%` (`valid`) / `5%` (`review`) / `>5%` (`rejected`), and requires positive density provenance. This cleanly prevents silent unit mismatches between `molarMassGPerMol`, `densityGPerCm3`, and `molarVolumeCm3PerMol`.
3. **GITT $t_0$ pulse-start anchor & duplicate-tick aggregation**:
   - Both `pulse_first_loaded` and `first_positive_time` modes are explicitly tested in `src/science/gitt/endpointSelection.test.ts`, and rest-end extrapolation sensitivity is audited via Theil–Sen regression in `src/science/gitt/restSensitivity.test.ts`.

---

## 4. v0.5.0 Multi-Chemistry & Protocol Extension Addendum

1. **Independent Multi-Chemistry Python Oracle (`tests/oracles/multi_chemistry_oracle.py`)**:
   - Verified machine-precision parity (`multi_chemistry_oracle.test.ts`) across single-side and double-side planar equivalent thickness ( $L = \frac{m}{N_{\text{sides}} \thinspace \rho A}$ ), spherical particle characteristic diffusion length ( $L = R_p / 3$ ), two-phase plateau diagnostics, model-free companion polarization metrics ( $\Delta E_{iR}$ , $\eta_{\text{diff}}$ ), nanosecond-tolerance single-pulse DCIR, and bidirectional HPPC pairing.
2. **Transition Boundary & Sampling Robustness**:
   - **Mixed `t=0` tick separation (`src/science/gitt/aggregation.ts`)**: `aggregatePulseUniqueTicks` inspects any duplicate `stepElapsedTimeTicks === 0n` tick group and strips residual zero-current/unloaded samples before computing $V(t_0^+)$ .
   - **Unknown transition latency worst-case bound (`src/science/dcr/analyze.ts`)**: When step-boundary transition latency is unknown, candidate timing targets accept `gap <= 2 * tol` upfront and require `selectExactTimePoint` to satisfy `<= tol` simultaneously against both `firstPulse` and `lastPreRest` bounds.
   - **Per-step LAND CEX current range inference (`src/adapters/neware/normalize.ts`)**: Resolves range codes per `analysisStepId` (preventing pooled-step underestimation on legacy saved mixed-range differential DCR files) alongside isolated `0x33` glitch filtering in `src/adapters/land/cex.ts`.
   - **Sparse rest-tail & short-pulse adaptation (`src/science/gitt/rest.ts`, `src/app/analyze.ts`)**: Falls back to a minimum two-tick rest tail when sampling intervals are sparse (recording `restEndActualTailSpanS`), and assigns adaptive unrounded early $\sqrt{t}$ regression windows `clamp(0.25 * tau, 5, 64)` s for short non-CFx pulses.
