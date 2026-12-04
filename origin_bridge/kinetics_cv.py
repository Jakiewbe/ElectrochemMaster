"""Multi-scan-rate CV, power-law b-value, Dunn capacitive deconvolution, and Randles-Sevcik OriginPro builder."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from origin_styles import (
    OriginStylePreset,
    bold_wrap,
    choose_open_legend_anchor,
    compact_gradient_legend_text,
    discrete_hex,
    gradient_hex,
    hex_to_ocolor,
    hex_to_rgb,
    legend_entry,
    nice_bounds,
    nice_tick_step,
    nice_upper,
    short_label,
    style_2d_layer,
    style_borderless_legend,
    symbol_kind_for,
)
from pulse_data import _clean_xy, _downsample_trace_extrema, _linear_ols

# Exact two-sided 95% Student-t critical values t_{0.975, df} for df = 1..30
_T975_TABLE: Dict[int, float] = {
    1: 12.7062,
    2: 4.3027,
    3: 3.1824,
    4: 2.7764,
    5: 2.5706,
    6: 2.4469,
    7: 2.3646,
    8: 2.3060,
    9: 2.2622,
    10: 2.2281,
    11: 2.2010,
    12: 2.1788,
    13: 2.1604,
    14: 2.1448,
    15: 2.1314,
    16: 2.1199,
    17: 2.1098,
    18: 2.1009,
    19: 2.0930,
    20: 2.0860,
    25: 2.0595,
    30: 2.0423,
}


def _t975(df: int) -> float:
    if df <= 0:
        return float("nan")
    if df in _T975_TABLE:
        return _T975_TABLE[df]
    if df < 30:
        lo = max(k for k in _T975_TABLE if k < df)
        hi = min(k for k in _T975_TABLE if k > df)
        u = (df - lo) / float(hi - lo)
        return _T975_TABLE[lo] + u * (_T975_TABLE[hi] - _T975_TABLE[lo])
    return 1.95996 + 2.372 / float(df)


def _pick(mapping: Dict[str, Any], *keys: str) -> Any:
    for k in keys:
        if k in mapping and mapping[k] is not None:
            return mapping[k]
    return None


def _finite_float(val: Any) -> Optional[float]:
    try:
        fv = float(val)
    except (TypeError, ValueError):
        return None
    return fv if math.isfinite(fv) else None


def _finite_or_nan(val: Any) -> float:
    fv = _finite_float(val)
    return fv if fv is not None else float("nan")


def _ols_with_ci95(xs: List[float], ys: List[float]) -> Optional[Tuple[float, float, float, float]]:
    """Return `(slope, intercept, r_squared, slope_ci95)` via exact OLS."""
    base = _linear_ols(xs, ys)
    if base is None:
        return None
    slope, intercept, r2 = base
    n = len(xs)
    if n < 3:
        return slope, intercept, r2, float("nan")
    mx = sum(xs) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx <= 1e-18:
        return slope, intercept, r2, float("nan")
    ss_res = sum((y - (intercept + slope * x)) ** 2 for x, y in zip(xs, ys))
    se_slope = math.sqrt(max(0.0, ss_res / float(n - 2)) / sxx)
    ci95 = _t975(n - 2) * se_slope
    return slope, intercept, r2, ci95


def _extract_cv_sweeps(cv: Dict[str, Any]) -> List[Tuple[str, Optional[float], List[float], List[float]]]:
    raw_sweeps = _pick(cv, "sweeps", "loops", "curves", "scans")
    if not isinstance(raw_sweeps, list):
        return []
    out: List[Tuple[str, Optional[float], List[float], List[float]]] = []
    for idx, sw in enumerate(raw_sweeps):
        if not isinstance(sw, dict):
            continue
        v_rate = _finite_float(_pick(sw, "scan_rate_mv_s", "scanRateMvS", "scan_rate", "v_mv_s"))
        raw_e = _pick(sw, "potential_v", "potentialV", "voltage_v", "voltageV", "e_v") or []
        raw_i_ma = _pick(sw, "current_ma", "currentMa", "i_ma", "current")
        if raw_i_ma is None:
            raw_i_a = _pick(sw, "current_a", "currentA", "i_a") or []
            scaled_i: List[Any] = []
            for v in raw_i_a:
                fv = _finite_float(v)
                scaled_i.append(fv * 1000.0 if fv is not None else float("nan"))
        else:
            scaled_i = list(raw_i_ma) if isinstance(raw_i_ma, list) else []

        ex, iy = _clean_xy(raw_e, scaled_i)
        if len(ex) < 2:
            continue
        ex, iy = _downsample_trace_extrema(ex, iy, max_points=3500)
        lbl_raw = _pick(sw, "label", "name")
        if lbl_raw and str(lbl_raw).strip():
            lbl = short_label(str(lbl_raw).strip(), 26)
        elif v_rate is not None and v_rate > 0:
            lbl = f"{v_rate:g} mV s\\+(-1)"
        else:
            lbl = f"Sweep {idx + 1}"
        out.append((lbl, v_rate, ex, iy))
    return out


def _normalize_branch_list(raw_obj: Any, default_keys: Tuple[str, str] = ("anodic", "cathodic")) -> List[Dict[str, Any]]:
    if isinstance(raw_obj, list):
        return [b for b in raw_obj if isinstance(b, dict)]
    if isinstance(raw_obj, dict):
        sub_list = _pick(raw_obj, "branches", "peaks", "series")
        if isinstance(sub_list, list):
            return [b for b in sub_list if isinstance(b, dict)]
        out: List[Dict[str, Any]] = []
        for key in default_keys:
            sub = raw_obj.get(key)
            if isinstance(sub, dict):
                merged = dict(sub)
                merged.setdefault("branch", key.capitalize())
                out.append(merged)
        if out:
            return out
        return [raw_obj]
    return []


def _extract_power_law_branches(
    cv: Dict[str, Any],
    sweeps: List[Tuple[str, Optional[float], List[float], List[float]]],
) -> List[Dict[str, Any]]:
    raw_pl = _pick(cv, "power_law", "powerLaw", "b_values", "bValues", "peaks")
    candidates = _normalize_branch_list(raw_pl)
    branches: List[Dict[str, Any]] = []

    for idx, br in enumerate(candidates):
        name = short_label(str(_pick(br, "branch", "label", "name", "polarity") or f"Peak {idx + 1}"), 22)
        ln_v_raw = _pick(br, "ln_v", "lnV", "log_v")
        ln_ip_raw = _pick(br, "ln_abs_ip", "lnAbsIp", "ln_ip", "log_ip")

        if isinstance(ln_v_raw, list) and isinstance(ln_ip_raw, list) and ln_v_raw:
            lx, ly = _clean_xy(ln_v_raw, ln_ip_raw)
        else:
            v_list = _pick(br, "scan_rate_mv_s", "scanRateMvS", "scan_rates", "v_mv_s") or []
            ip_list = _pick(br, "peak_current_ma", "peakCurrentMa", "abs_ip_ma", "ip_ma") or []
            lx, ly = [], []
            for rv, rip in zip(v_list, ip_list):
                fv = _finite_float(rv)
                fip = _finite_float(rip)
                if fv is not None and fip is not None and fv > 0.0 and abs(fip) > 0.0:
                    lx.append(math.log(fv))
                    ly.append(math.log(abs(fip)))

        if len(lx) < 2:
            continue
        pairs = sorted(zip(lx, ly), key=lambda kv: kv[0])
        sx = [p[0] for p in pairs]
        sy = [p[1] for p in pairs]

        ols = _ols_with_ci95(sx, sy)
        b_val = _finite_float(_pick(br, "b", "b_value", "bValue", "slope"))
        intercept = _finite_float(_pick(br, "intercept", "ln_a", "lnA"))
        r2_val = _finite_float(_pick(br, "r_squared", "rSquared", "r2"))
        ci95_val = _finite_float(
            _pick(br, "ci95_half_width", "ci95HalfWidth", "b_ci95", "bCi95", "ci95", "b_err", "uncertainty")
        )

        if ols is not None:
            if b_val is None:
                b_val = ols[0]
            if intercept is None:
                intercept = ols[1]
            if r2_val is None:
                r2_val = ols[2]
            if ci95_val is None and math.isfinite(ols[3]):
                ci95_val = ols[3]

        if b_val is None or intercept is None:
            continue

        fit_raw = _pick(br, "fit_ln_abs_ip", "fitLnAbsIp", "fitted_y")
        if isinstance(fit_raw, list) and len(fit_raw) == len(sx) and all(_finite_float(v) is not None for v in fit_raw):
            fit_y = [float(v) for v in fit_raw]
        else:
            fit_y = [intercept + b_val * x for x in sx]

        branches.append(
            {
                "label": name,
                "ln_v": sx,
                "ln_ip": sy,
                "fit_y": fit_y,
                "b": b_val,
                "ci95": ci95_val if ci95_val is not None else float("nan"),
                "r2": r2_val if r2_val is not None else float("nan"),
                "intercept": intercept,
            }
        )

    if not branches and len(sweeps) >= 2 and raw_pl is None:
        # Auto-extract anodic (max I > 0) and cathodic (min I < 0) peak currents across scan rates
        an_pts: List[Tuple[float, float]] = []
        ca_pts: List[Tuple[float, float]] = []
        for _, v_rate, _, iy in sweeps:
            if v_rate is None or v_rate <= 0.0 or not iy:
                continue
            max_i = max(iy)
            min_i = min(iy)
            if max_i > 0.0:
                an_pts.append((math.log(v_rate), math.log(abs(max_i))))
            if min_i < 0.0:
                ca_pts.append((math.log(v_rate), math.log(abs(min_i))))
        for auto_name, pts in (("Anodic", an_pts), ("Cathodic", ca_pts)):
            if len(pts) < 2:
                continue
            pts_s = sorted(pts, key=lambda kv: kv[0])
            sx = [p[0] for p in pts_s]
            sy = [p[1] for p in pts_s]
            ols = _ols_with_ci95(sx, sy)
            if ols is None:
                continue
            b_val, intercept, r2_val, ci95_val = ols
            branches.append(
                {
                    "label": auto_name,
                    "ln_v": sx,
                    "ln_ip": sy,
                    "fit_y": [intercept + b_val * x for x in sx],
                    "b": b_val,
                    "ci95": ci95_val,
                    "r2": r2_val,
                    "intercept": intercept,
                }
            )
    return branches


def _clean_dunn_segment(
    seg: Dict[str, Any], v_ref: float
) -> Tuple[List[float], List[float], List[float], List[float], List[float], List[float], List[float]]:
    raw_e = _pick(seg, "potential_v", "potentialV", "voltage_v", "voltageV", "e_v") or []
    raw_tot = _pick(seg, "total_current_ma", "totalCurrentMa", "i_total_ma", "current_ma") or []
    raw_env = _pick(seg, "i_cap_env_ma", "iCapEnvMa", "capacitive_current_ma", "capacitiveCurrentMa", "k1_v_ma", "i_cap_ma")
    raw_reg = _pick(seg, "i_cap_reg_ma", "iCapRegMa")
    raw_diff = _pick(seg, "i_diff_reg_ma", "iDiffRegMa", "diffusion_current_ma", "diffusionCurrentMa", "k2_sqrt_v_ma", "i_diff_ma")
    raw_k1 = _pick(seg, "k1", "k1_values")
    raw_k2 = _pick(seg, "k2", "k2_values")

    ex: List[float] = []
    tot_y: List[float] = []
    env_y: List[float] = []
    reg_y: List[float] = []
    diff_y: List[float] = []
    k1_col: List[float] = []
    k2_col: List[float] = []

    sqrt_v_ref = math.sqrt(v_ref) if v_ref > 0.0 else 0.0
    n_max = len(raw_e) if isinstance(raw_e, list) else 0
    for idx in range(n_max):
        fe = _finite_float(raw_e[idx])
        ftot = _finite_float(raw_tot[idx] if isinstance(raw_tot, list) and idx < len(raw_tot) else None)
        fk1 = _finite_float(raw_k1[idx] if isinstance(raw_k1, list) and idx < len(raw_k1) else None)
        fk2 = _finite_float(raw_k2[idx] if isinstance(raw_k2, list) and idx < len(raw_k2) else None)
        freg = _finite_float(raw_reg[idx] if isinstance(raw_reg, list) and idx < len(raw_reg) else None)
        if freg is None and fk1 is not None and v_ref > 0.0:
            freg = fk1 * v_ref
        fenv = _finite_float(raw_env[idx] if isinstance(raw_env, list) and idx < len(raw_env) else None)
        if fenv is None and freg is not None:
            fenv = freg
        if freg is None and fenv is not None:
            freg = fenv
        if fe is None or ftot is None or fenv is None or freg is None:
            continue
        fdiff = _finite_float(raw_diff[idx] if isinstance(raw_diff, list) and idx < len(raw_diff) else None)
        if fdiff is None:
            if fk2 is not None and sqrt_v_ref > 0.0:
                fdiff = fk2 * sqrt_v_ref
            else:
                fdiff = ftot - freg

        ex.append(fe)
        tot_y.append(ftot)
        env_y.append(fenv)
        reg_y.append(freg)
        diff_y.append(fdiff)
        k1_col.append(fk1 if fk1 is not None else (freg / v_ref if v_ref > 0 else float("nan")))
        k2_col.append(fk2 if fk2 is not None else (fdiff / sqrt_v_ref if sqrt_v_ref > 0 else float("nan")))
    return ex, tot_y, env_y, reg_y, diff_y, k1_col, k2_col


def _extract_dunn_grid(cv: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    raw_dunn = _pick(cv, "dunn", "dunn_grid", "dunnGrid", "capacitive_deconvolution")
    if not isinstance(raw_dunn, dict):
        return None
    v_ref = _finite_float(_pick(raw_dunn, "reference_scan_rate_mv_s", "referenceScanRateMvS", "scan_rate_mv_s", "v_ref_mv_s"))
    if v_ref is None or v_ref <= 0.0:
        v_ref = 1.0
    cap_frac = _finite_float(
        _pick(raw_dunn, "capacitive_fraction_pct", "capacitiveFractionPct", "bounded_cap_pct", "cap_ratio_pct")
    )
    raw_cap_frac = _finite_float(
        _pick(raw_dunn, "raw_capacitive_fraction_pct", "rawCapacitiveFractionPct")
    )

    an_seg = raw_dunn.get("anodic")
    ca_seg = raw_dunn.get("cathodic")
    if not isinstance(an_seg, dict) and not isinstance(ca_seg, dict) and isinstance(raw_dunn.get("potential_v"), list):
        if isinstance(raw_dunn.get("i_total_anodic_ma"), list):
            an_seg = {
                "potential_v": raw_dunn.get("potential_v"),
                "total_current_ma": raw_dunn.get("i_total_anodic_ma"),
                "i_cap_env_ma": raw_dunn.get("i_cap_anodic_ma"),
                "i_cap_reg_ma": raw_dunn.get("i_cap_reg_anodic_ma"),
                "i_diff_reg_ma": raw_dunn.get("i_diff_anodic_ma"),
                "k1": raw_dunn.get("k1_anodic"),
                "k2": raw_dunn.get("k2_anodic"),
            }
        if isinstance(raw_dunn.get("i_total_cathodic_ma"), list):
            ca_seg = {
                "potential_v": raw_dunn.get("potential_v"),
                "total_current_ma": raw_dunn.get("i_total_cathodic_ma"),
                "i_cap_env_ma": raw_dunn.get("i_cap_cathodic_ma"),
                "i_cap_reg_ma": raw_dunn.get("i_cap_reg_cathodic_ma"),
                "i_diff_reg_ma": raw_dunn.get("i_diff_cathodic_ma"),
                "k1": raw_dunn.get("k1_cathodic"),
                "k2": raw_dunn.get("k2_cathodic"),
            }

    empty_seg: Tuple[List[float], List[float], List[float], List[float], List[float], List[float], List[float]] = (
        [],
        [],
        [],
        [],
        [],
        [],
        [],
    )
    if isinstance(an_seg, dict) or isinstance(ca_seg, dict):
        a_res = _clean_dunn_segment(an_seg, v_ref) if isinstance(an_seg, dict) else empty_seg
        c_res = _clean_dunn_segment(ca_seg, v_ref) if isinstance(ca_seg, dict) else empty_seg
        if a_res[0] and c_res[0]:
            ex = a_res[0] + [float("nan")] + c_res[0]
            tot_y = a_res[1] + [float("nan")] + c_res[1]
            env_y = a_res[2] + [float("nan")] + c_res[2]
            reg_y = a_res[3] + [float("nan")] + c_res[3]
            diff_y = a_res[4] + [float("nan")] + c_res[4]
            k1_c = a_res[5] + [float("nan")] + c_res[5]
            k2_c = a_res[6] + [float("nan")] + c_res[6]
        elif a_res[0]:
            ex, tot_y, env_y, reg_y, diff_y, k1_c, k2_c = a_res
        else:
            ex, tot_y, env_y, reg_y, diff_y, k1_c, k2_c = c_res
    else:
        ex, tot_y, env_y, reg_y, diff_y, k1_c, k2_c = _clean_dunn_segment(raw_dunn, v_ref)

    finite_cnt = sum(1 for x, y in zip(ex, tot_y) if math.isfinite(x) and math.isfinite(y))
    if finite_cnt < 2:
        return None
    return {
        "v_ref": v_ref,
        "cap_frac_pct": cap_frac,
        "raw_cap_frac_pct": raw_cap_frac,
        "e_v": ex,
        "i_tot": tot_y,
        "i_cap": env_y,
        "i_cap_env": env_y,
        "i_cap_reg": reg_y,
        "i_diff": diff_y,
        "k1": k1_c,
        "k2": k2_c,
    }


def _extract_randles_branches(
    cv: Dict[str, Any],
    sweeps: List[Tuple[str, Optional[float], List[float], List[float]]],
) -> Tuple[List[Dict[str, Any]], str]:
    raw_rs = _pick(cv, "randles", "randles_sevcik", "randlesSevcik")
    v_unit = "mV/s"
    if isinstance(raw_rs, dict) and str(_pick(raw_rs, "scan_rate_unit", "v_unit") or "").strip().lower() in ("v/s", "v s^-1"):
        v_unit = "V/s"

    candidates = _normalize_branch_list(raw_rs)
    branches: List[Dict[str, Any]] = []

    for idx, br in enumerate(candidates):
        name = short_label(str(_pick(br, "branch", "label", "name", "polarity") or f"Branch {idx + 1}"), 22)
        raw_sq = _pick(br, "sqrt_v", "sqrtV", "v_half")
        raw_ip = _pick(br, "abs_ip_ma", "absIpMa", "peak_current_ma", "peakCurrentMa", "ip_ma")
        sx: List[float] = []
        sy: List[float] = []
        if isinstance(raw_sq, list) and isinstance(raw_ip, list) and raw_sq:
            for rsq, rip in zip(raw_sq, raw_ip):
                fsq = _finite_float(rsq)
                fip = _finite_float(rip)
                if fsq is not None and fip is not None and fsq > 0.0:
                    sx.append(fsq)
                    sy.append(abs(fip))
        else:
            raw_v = _pick(br, "scan_rate_mv_s", "scanRateMvS", "scan_rate_v_s", "scan_rates", "v") or []
            for rv, rip in zip(raw_v, raw_ip or []):
                fv = _finite_float(rv)
                fip = _finite_float(rip)
                if fv is not None and fip is not None and fv > 0.0:
                    sx.append(math.sqrt(fv))
                    sy.append(abs(fip))

        if len(sx) < 2:
            continue
        pairs = sorted(zip(sx, sy), key=lambda kv: kv[0])
        sx_s = [p[0] for p in pairs]
        sy_s = [p[1] for p in pairs]

        ols = _linear_ols(sx_s, sy_s)
        slope = _finite_float(_pick(br, "slope"))
        intercept = _finite_float(_pick(br, "intercept"))
        r2_val = _finite_float(_pick(br, "r_squared", "rSquared", "r2"))
        d_cv = _finite_float(_pick(br, "d_cv_cm2_s", "dCvCm2S", "diffusivity_cm2_s", "d_cm2_s"))

        if ols is not None:
            if slope is None:
                slope = ols[0]
            if intercept is None:
                intercept = ols[1]
            if r2_val is None:
                r2_val = ols[2]

        if slope is None or intercept is None:
            continue

        if d_cv is None:
            n_el = _finite_float(_pick(br, "n_electrons", "n") or _pick(cv, "n_electrons", "n")) or 1.0
            area = _finite_float(_pick(br, "area_cm2", "areaCm2") or _pick(cv, "area_cm2", "areaCm2"))
            conc = _finite_float(
                _pick(br, "concentration_mol_cm3", "conc_mol_cm3")
                or _pick(cv, "concentration_mol_cm3", "conc_mol_cm3")
            )
            temp_k = _finite_float(_pick(br, "temperature_k") or _pick(cv, "temperature_k")) or 298.15
            if area and area > 0 and conc and conc > 0 and n_el > 0 and temp_k > 0:
                # Convert slope from mA/(mV/s)^0.5 (or mA/(V/s)^0.5) to A/(V/s)^0.5
                slope_si = abs(slope) * (1e-3 / math.sqrt(1e-3) if v_unit == "mV/s" else 1e-3)
                faraday = 96485.33212
                gas_r = 8.314462618
                const_rs = 0.4463 * faraday * area * conc * math.sqrt((n_el ** 3) * faraday / (gas_r * temp_k))
                if const_rs > 0:
                    d_cv = (slope_si / const_rs) ** 2

        fit_raw = _pick(br, "fit_abs_ip_ma", "fitAbsIpMa", "fitted_y")
        if isinstance(fit_raw, list) and len(fit_raw) == len(sx_s) and all(_finite_float(v) is not None for v in fit_raw):
            fit_y = [float(v) for v in fit_raw]
        else:
            fit_y = [intercept + slope * x for x in sx_s]

        branches.append(
            {
                "label": name,
                "sqrt_v": sx_s,
                "abs_ip": sy_s,
                "fit_y": fit_y,
                "slope": slope,
                "intercept": intercept,
                "r2": r2_val if r2_val is not None else float("nan"),
                "d_cv": d_cv if (d_cv is not None and d_cv > 0.0) else float("nan"),
            }
        )

    if not branches and len(sweeps) >= 2 and raw_rs is None:
        an_pts: List[Tuple[float, float]] = []
        ca_pts: List[Tuple[float, float]] = []
        for _, v_rate, _, iy in sweeps:
            if v_rate is None or v_rate <= 0.0 or not iy:
                continue
            max_i = max(iy)
            min_i = min(iy)
            if max_i > 0.0:
                an_pts.append((math.sqrt(v_rate), abs(max_i)))
            if min_i < 0.0:
                ca_pts.append((math.sqrt(v_rate), abs(min_i)))
        for auto_name, pts in (("Anodic", an_pts), ("Cathodic", ca_pts)):
            if len(pts) < 2:
                continue
            pts_s = sorted(pts, key=lambda kv: kv[0])
            sx_s = [p[0] for p in pts_s]
            sy_s = [p[1] for p in pts_s]
            ols = _linear_ols(sx_s, sy_s)
            if ols is None:
                continue
            slope, intercept, r2_val = ols
            branches.append(
                {
                    "label": auto_name,
                    "sqrt_v": sx_s,
                    "abs_ip": sy_s,
                    "fit_y": [intercept + slope * x for x in sx_s],
                    "slope": slope,
                    "intercept": intercept,
                    "r2": r2_val,
                    "d_cv": float("nan"),
                }
            )
    return branches, v_unit


def has_cv_payload(cv: Any) -> bool:
    if not isinstance(cv, dict):
        return False
    sweeps = _extract_cv_sweeps(cv)
    if sweeps:
        return True
    if _extract_power_law_branches(cv, sweeps):
        return True
    if _extract_dunn_grid(cv) is not None:
        return True
    rs_branches, _ = _extract_randles_branches(cv, sweeps)
    return bool(rs_branches)


def _add_corner_annotation(
    gl: Any,
    name: str,
    text: str,
    xlim: Tuple[float, float],
    ylim: Tuple[float, float],
    preset: OriginStylePreset,
    u_frac: float = 0.06,
    v_frac: float = 0.90,
) -> None:
    try:
        x_pos = xlim[0] + u_frac * (xlim[1] - xlim[0])
        y_pos = ylim[0] + v_frac * (ylim[1] - ylim[0])
        lbl = gl.add_label(text, x_pos, y_pos)
        nm = getattr(lbl, "name", name)
        fsize = max(13, preset.legend_pt - 2)
        for cmd in (
            f"{nm}.attach = 2;",
            f'"{nm}".font = font("{preset.font_family}");' if " " in nm else f'{nm}.font = font("{preset.font_family}");',
            f"{nm}.fsize = {fsize};",
            f"{nm}.background = 0;",
        ):
            gl.lt_exec(cmd)
    except Exception:
        pass


def _build_cv_section(
    op: Any,
    cv: Any,
    preset: OriginStylePreset,
) -> int:
    if not isinstance(cv, dict):
        return 0

    sweeps = _extract_cv_sweeps(cv)
    pl_branches = _extract_power_law_branches(cv, sweeps)
    dunn = _extract_dunn_grid(cv)
    rs_branches, rs_v_unit = _extract_randles_branches(cv, sweeps)

    lw_main = f"-w {int(round(preset.line_width_pt * 1000))}"
    lw_sub = f"-w {int(round(max(1.5, preset.line_width_pt * 0.85) * 1000))}"
    sym_sz = preset.symbol_size_base + 1
    built = 0

    # -------------------------------------------------------------------------
    # 1. `CvLoops` + `G1CvLoop`: Multi-Scan-Rate CV Overlay (IUPAC Polarity)
    # -------------------------------------------------------------------------
    if sweeps:
        polarity_note = str(
            _pick(cv, "polarity_convention", "polarityConvention") or "IUPAC (Anodic I > 0)"
        ).strip()
        wb_lp = op.new_book("w", lname="CV_Multi_Scan_Loops")
        wb_lp.name = "CvLoops"
        wks_lp = wb_lp[0]
        wks_lp.name = "CvLoops"
        wks_lp.cols = len(sweeps) * 2

        gp_lp = op.new_graph(lname="CV_Multi_Scan_Rate_Overlay", template="origin")
        gp_lp.name = "G1CvLoop"
        gl_lp = gp_lp[0]

        n_sw = len(sweeps)
        use_grad = n_sw > 5
        all_e: List[float] = []
        all_i: List[float] = []
        leg_lp: List[str] = []

        for slot, (lbl, _, ex, iy) in enumerate(sweeps):
            wks_lp.from_list(
                slot * 2,
                ex,
                lname="Potential",
                units="V",
                comments=f"{lbl} | {polarity_note}",
                axis="X",
            )
            wks_lp.from_list(
                slot * 2 + 1,
                iy,
                lname="Current",
                units="mA",
                comments=f"{lbl} | {polarity_note}",
                axis="Y",
            )
            p = gl_lp.add_plot(wks_lp, coly=slot * 2 + 1, colx=slot * 2, type="l")
            frac = slot / max(1, n_sw - 1)
            c_hex = gradient_hex(preset, frac) if use_grad else discrete_hex(preset, slot)
            p.color = hex_to_ocolor(op, c_hex)
            p.set_cmd(lw_main if n_sw <= 6 else lw_sub)
            leg_lp.append(legend_entry(slot + 1, lbl, preset))
            all_e.extend(ex)
            all_i.extend(iy)

        e_lo, e_hi = nice_bounds(all_e, pad_ratio=0.04)
        i_lo, i_hi = nice_bounds(all_i, pad_ratio=0.10)
        gl_lp.rescale()
        gl_lp.set_xlim(e_lo, e_hi)
        gl_lp.set_ylim(i_lo, i_hi)
        style_2d_layer(
            gl_lp,
            preset,
            r"Potential, \i(E) (V)",
            r"Current, \i(I) (mA)",
            x_inc=nice_tick_step(e_hi - e_lo, 5),
            y_inc=nice_tick_step(i_hi - i_lo, 5),
            adjust_layer_box=True,
        )
        if i_lo < 0.0 < i_hi:
            for zcmd in (
                f"draw -n ZeroCvLine -l {{{e_lo:.8g}, 0, {e_hi:.8g}, 0}};",
                "ZeroCvLine.attach = 2;",
                "ZeroCvLine.lineType = 2;",
                "ZeroCvLine.lineWidth = 1.1;",
                "ZeroCvLine.color = color(145, 145, 145);",
            ):
                try:
                    gl_lp.lt_exec(zcmd)
                except Exception:
                    pass

        if n_sw > 7:
            lp_leg_text = compact_gradient_legend_text(
                sweeps[0][0], sweeps[-1][0], list(range(1, n_sw + 1)), preset.legend_bold
            )
        else:
            lp_leg_text = "\r\n".join(leg_lp)
        lp_fsize = max(14, preset.legend_pt - (2 if n_sw > 4 else 0))
        lp_anchor = choose_open_legend_anchor(
            all_e,
            all_i,
            (e_lo, e_hi),
            (i_lo, i_hi),
            legend_text=lp_leg_text,
            fsize=lp_fsize,
            preferred="top-left",
        )
        style_borderless_legend(gl_lp, preset, lp_leg_text, fsize=lp_fsize, anchor=lp_anchor)

        note_u = 0.72 if lp_anchor in ("top-left", "bottom-left") else 0.18
        note_v = 0.10 if "top" in lp_anchor else 0.90
        _add_corner_annotation(
            gl_lp,
            "IupacPolarityLbl",
            bold_wrap(polarity_note, False),
            (e_lo, e_hi),
            (i_lo, i_hi),
            preset,
            u_frac=note_u,
            v_frac=note_v,
        )
        built += 1

    # -------------------------------------------------------------------------
    # 2. `CvPowerLaw` + `G2CvBval`: ln|i_p| vs ln(v) Power-Law b-Value Fit
    # -------------------------------------------------------------------------
    if pl_branches:
        wb_pl = op.new_book("w", lname="CV_PowerLaw_bValue_Data")
        wb_pl.name = "CvPowerLaw"
        wks_pl = wb_pl[0]
        wks_pl.name = "CvPowerLaw"
        sum_offset = len(pl_branches) * 3
        wks_pl.cols = sum_offset + 5

        gp_pl = op.new_graph(lname="CV_PowerLaw_b_Value", template="origin")
        gp_pl.name = "G2CvBval"
        gl_pl = gp_pl[0]

        all_lx: List[float] = []
        all_ly: List[float] = []
        leg_pl: List[str] = []
        plot_cnt = 0

        sum_names: List[str] = []
        sum_b: List[float] = []
        sum_ci: List[float] = []
        sum_r2: List[float] = []
        sum_eq: List[str] = []

        for slot, br in enumerate(pl_branches):
            base = slot * 3
            lbl = br["label"]
            sx = br["ln_v"]
            sy = br["ln_ip"]
            fy = br["fit_y"]
            b_val = br["b"]
            ci95 = br["ci95"]
            r2_val = br["r2"]

            ci_str = f" ± {ci95:.3f}" if math.isfinite(ci95) else ""
            r2_str = f", R²={r2_val:.4f}" if math.isfinite(r2_val) else ""
            stat_cmt = f"{lbl}: b={b_val:.3f}{ci_str}{r2_str}"

            wks_pl.from_list(base + 0, sx, lname="ln(v)", units="ln(mV s^-1)", comments=lbl, axis="X")
            wks_pl.from_list(base + 1, sy, lname=f"{lbl} ln|ip|", units="ln(mA)", comments=stat_cmt, axis="Y")
            wks_pl.from_list(base + 2, fy, lname=f"{lbl} Fit", units="ln(mA)", comments=stat_cmt, axis="Y")

            c_hex = discrete_hex(preset, slot)
            p_pts = gl_pl.add_plot(wks_pl, coly=base + 1, colx=base + 0, type="s")
            plot_cnt += 1
            p_pts.color = hex_to_ocolor(op, c_hex)
            p_pts.symbol_kind = symbol_kind_for(preset, slot)
            p_pts.symbol_size = sym_sz + 1

            p_fit = gl_pl.add_plot(wks_pl, coly=base + 2, colx=base + 0, type="l")
            plot_cnt += 1
            p_fit.color = hex_to_ocolor(op, c_hex)
            p_fit.set_cmd(lw_main)

            ci_rich = f" \\g(\\pm) {ci95:.2f}" if math.isfinite(ci95) else ""
            r2_rich = f" (\\i(R)\\+(2) = {r2_val:.4f})" if math.isfinite(r2_val) else ""
            b_inner = f"{lbl}: \\i(b) = {b_val:.2f}{ci_rich}{r2_rich}"
            leg_pl.append(
                f"\\l({plot_cnt - 1})\\l({plot_cnt}) {bold_wrap(b_inner, preset.legend_bold)}"
            )
            all_lx.extend(sx)
            all_ly.extend(sy + fy)

            sum_names.append(lbl)
            sum_b.append(b_val)
            sum_ci.append(ci95)
            sum_r2.append(r2_val)
            sum_eq.append(f"ln|ip| = {b_val:.4f}*ln(v) + {br['intercept']:.4f}")

        wks_pl.from_list(sum_offset + 0, sum_names, lname="Branch", axis="N")
        wks_pl.from_list(sum_offset + 1, sum_b, lname="b Value", axis="N")
        wks_pl.from_list(sum_offset + 2, sum_ci, lname="b CI95", axis="N")
        wks_pl.from_list(sum_offset + 3, sum_r2, lname="R Squared", axis="N")
        wks_pl.from_list(sum_offset + 4, sum_eq, lname="Regression Equation", axis="N")

        lx_lo, lx_hi = nice_bounds(all_lx, pad_ratio=0.08)
        ly_lo, ly_hi = nice_bounds(all_ly, pad_ratio=0.10)
        gl_pl.rescale()
        gl_pl.set_xlim(lx_lo, lx_hi)
        gl_pl.set_ylim(ly_lo, ly_hi)
        style_2d_layer(
            gl_pl,
            preset,
            r"\i(ln)(\i(v) / mV s\+(-1))",
            r"\i(ln)(|\i(i)\-(p)| / mA)",
            x_inc=nice_tick_step(lx_hi - lx_lo, 5),
            y_inc=nice_tick_step(ly_hi - ly_lo, 5),
            adjust_layer_box=True,
        )
        pl_leg_text = "\r\n".join(leg_pl)
        pl_fsize = max(14, preset.legend_pt - 2)
        pl_anchor = choose_open_legend_anchor(
            all_lx,
            all_ly,
            (lx_lo, lx_hi),
            (ly_lo, ly_hi),
            legend_text=pl_leg_text,
            fsize=pl_fsize,
            preferred="top-left",
        )
        style_borderless_legend(gl_pl, preset, pl_leg_text, fsize=pl_fsize, anchor=pl_anchor)
        built += 1

    # -------------------------------------------------------------------------
    # 3. `CvDunnGrid` + `G3CvDunn`: Reference-Scan Total vs Capacitive k1(E)v
    # -------------------------------------------------------------------------
    if dunn is not None:
        wb_dn = op.new_book("w", lname="CV_Dunn_Deconvolution_Grid")
        wb_dn.name = "CvDunnGrid"
        wks_dn = wb_dn[0]
        wks_dn.name = "CvDunnGrid"
        wks_dn.cols = 7

        v_ref = dunn["v_ref"]
        cap_frac = dunn["cap_frac_pct"]
        v_cmt = f"v_ref = {v_ref:g} mV/s"

        wks_dn.from_list(0, dunn["e_v"], lname="Potential", units="V", comments=v_cmt, axis="X")
        wks_dn.from_list(1, dunn["i_tot"], lname="Total Current", units="mA", comments=v_cmt, axis="Y")
        wks_dn.from_list(2, dunn["i_cap_env"], lname="Bounded Capacitive Envelope", units="mA", comments=f"{v_cmt} | Clamped to measured loop", axis="Y")
        wks_dn.from_list(3, dunn["i_cap_reg"], lname="Capacitive Current k1(E)v", units="mA", comments=f"{v_cmt} | OLS regression", axis="Y")
        wks_dn.from_list(4, dunn["i_diff"], lname="Diffusion Current k2(E)v^(1/2)", units="mA", comments=f"{v_cmt} | OLS regression", axis="Y")
        wks_dn.from_list(5, dunn["k1"], lname="k1(E)", units="mA s mV^-1", comments="Capacitive coeff (F)", axis="N")
        wks_dn.from_list(6, dunn["k2"], lname="k2(E)", units="mA s^(1/2) mV^(-1/2)", comments="Diffusion coeff", axis="N")

        gp_dn = op.new_graph(lname="CV_Dunn_Capacitive_Contribution", template="origin")
        gp_dn.name = "G3CvDunn"
        gl_dn = gp_dn[0]

        p_tot = gl_dn.add_plot(wks_dn, coly=1, colx=0, type="l")
        p_tot.color = hex_to_ocolor(op, discrete_hex(preset, 0))
        p_tot.set_cmd(lw_main)

        p_cap = gl_dn.add_plot(wks_dn, coly=2, colx=0, type="l")
        p_cap.color = hex_to_ocolor(op, discrete_hex(preset, 1))
        p_cap.set_cmd(f"-w {int(round((preset.line_width_pt + 0.2) * 1000))}")
        try:
            r_c, g_c, b_c = hex_to_rgb(discrete_hex(preset, 1))
            gl_dn.lt_exec(f"set %C -pf 1; set %C -pfc color({r_c}, {g_c}, {b_c}); set %C -t 72;")
        except Exception:
            pass

        fin_e = [v for v in dunn["e_v"] if math.isfinite(v)]
        fin_i = [v for v in dunn["i_tot"] + dunn["i_cap"] if math.isfinite(v)]
        de_lo, de_hi = nice_bounds(fin_e, pad_ratio=0.04)
        di_lo, di_hi = nice_bounds(fin_i, pad_ratio=0.10)
        gl_dn.rescale()
        gl_dn.set_xlim(de_lo, de_hi)
        gl_dn.set_ylim(di_lo, di_hi)
        style_2d_layer(
            gl_dn,
            preset,
            r"Potential, \i(E) (V)",
            r"Current, \i(I) (mA)",
            x_inc=nice_tick_step(de_hi - de_lo, 5),
            y_inc=nice_tick_step(di_hi - di_lo, 5),
            adjust_layer_box=True,
        )

        cap_tag = f" ({cap_frac:.1f}%)" if cap_frac is not None and math.isfinite(cap_frac) else ""
        dn_leg_lines = [
            legend_entry(1, f"Total Current ({v_ref:g} mV s\\+(-1))", preset),
            legend_entry(2, f"Capacitive Envelope{cap_tag}", preset),
        ]
        dn_leg_text = "\r\n".join(dn_leg_lines)
        dn_fsize = max(14, preset.legend_pt - 2)
        dn_anchor = choose_open_legend_anchor(
            fin_e,
            fin_i,
            (de_lo, de_hi),
            (di_lo, di_hi),
            legend_text=dn_leg_text,
            fsize=dn_fsize,
            preferred="top-left",
        )
        style_borderless_legend(gl_dn, preset, dn_leg_text, fsize=dn_fsize, anchor=dn_anchor)
        built += 1

    # -------------------------------------------------------------------------
    # 4. `CvRandles` + `G4CvRs`: |i_p| vs v^(1/2) Linear Fit & D_CV Summary
    # -------------------------------------------------------------------------
    if rs_branches:
        wb_rs = op.new_book("w", lname="CV_Randles_Sevcik_Data")
        wb_rs.name = "CvRandles"
        wks_rs = wb_rs[0]
        wks_rs.name = "CvRandles"
        rs_sum_off = len(rs_branches) * 3
        wks_rs.cols = rs_sum_off + 5

        gp_rs = op.new_graph(lname="CV_Randles_Sevcik_Fit", template="origin")
        gp_rs.name = "G4CvRs"
        gl_rs = gp_rs[0]

        sq_unit_plain = "(V s^-1)^(1/2)" if rs_v_unit == "V/s" else "(mV s^-1)^(1/2)"
        sq_axis_title = (
            r"\i(v)\+(1/2) ((V s\+(-1))\+(1/2))"
            if rs_v_unit == "V/s"
            else r"\i(v)\+(1/2) ((mV s\+(-1))\+(1/2))"
        )

        all_sq: List[float] = []
        all_ip: List[float] = []
        leg_rs: List[str] = []
        rs_plot_cnt = 0

        r_names: List[str] = []
        r_slopes: List[float] = []
        r_ints: List[float] = []
        r_r2s: List[float] = []
        r_dcvs: List[float] = []

        for slot, br in enumerate(rs_branches):
            base = slot * 3
            lbl = br["label"]
            sx = br["sqrt_v"]
            sy = br["abs_ip"]
            fy = br["fit_y"]
            d_cv = br["d_cv"]
            r2_val = br["r2"]

            d_cmt = f"D_CV={d_cv:.3e} cm^2/s" if math.isfinite(d_cv) else f"slope={br['slope']:.4g}"
            wks_rs.from_list(base + 0, sx, lname="v^(1/2)", units=sq_unit_plain, comments=lbl, axis="X")
            wks_rs.from_list(base + 1, sy, lname=f"{lbl} |ip|", units="mA", comments=d_cmt, axis="Y")
            wks_rs.from_list(base + 2, fy, lname=f"{lbl} Linear Fit", units="mA", comments=d_cmt, axis="Y")

            c_hex = discrete_hex(preset, slot)
            p_s = gl_rs.add_plot(wks_rs, coly=base + 1, colx=base + 0, type="s")
            rs_plot_cnt += 1
            p_s.color = hex_to_ocolor(op, c_hex)
            p_s.symbol_kind = symbol_kind_for(preset, slot)
            p_s.symbol_size = sym_sz + 1

            p_l = gl_rs.add_plot(wks_rs, coly=base + 2, colx=base + 0, type="l")
            rs_plot_cnt += 1
            p_l.color = hex_to_ocolor(op, c_hex)
            p_l.set_cmd(lw_main)

            d_rich = f", \\i(D)\\-(CV) = {d_cv:.2e}" if math.isfinite(d_cv) else ""
            r2_rich = f" (\\i(R)\\+(2) = {r2_val:.4f})" if math.isfinite(r2_val) else ""
            leg_rs.append(
                f"\\l({rs_plot_cnt - 1})\\l({rs_plot_cnt}) {bold_wrap(f'{lbl}{d_rich}{r2_rich}', preset.legend_bold)}"
            )
            all_sq.extend(sx)
            all_ip.extend(sy + fy)

            r_names.append(lbl)
            r_slopes.append(br["slope"])
            r_ints.append(br["intercept"])
            r_r2s.append(r2_val)
            r_dcvs.append(d_cv)

        wks_rs.from_list(rs_sum_off + 0, r_names, lname="Branch", axis="N")
        wks_rs.from_list(rs_sum_off + 1, r_slopes, lname="Slope", units=f"mA / {sq_unit_plain}", axis="N")
        wks_rs.from_list(rs_sum_off + 2, r_ints, lname="Intercept", units="mA", axis="N")
        wks_rs.from_list(rs_sum_off + 3, r_r2s, lname="R Squared", axis="N")
        wks_rs.from_list(rs_sum_off + 4, r_dcvs, lname="D_CV", units="cm^2 s^-1", axis="N")

        rx_lo = 0.0 if all_sq and min(all_sq) >= 0.0 else nice_bounds(all_sq, 0.08)[0]
        rx_hi = nice_upper(max(all_sq) * 1.06 if all_sq else 10.0, 10.0)
        ry_lo, ry_hi = nice_bounds(all_ip, pad_ratio=0.10)
        if all_ip and min(all_ip) >= 0.0:
            ry_lo = max(0.0, ry_lo)
        gl_rs.rescale()
        gl_rs.set_xlim(rx_lo, rx_hi)
        gl_rs.set_ylim(ry_lo, ry_hi)
        style_2d_layer(
            gl_rs,
            preset,
            sq_axis_title,
            r"Peak Current, |\i(i)\-(p)| (mA)",
            x_inc=nice_tick_step(rx_hi - rx_lo, 5),
            y_inc=nice_tick_step(ry_hi - ry_lo, 5),
            adjust_layer_box=True,
        )
        rs_leg_text = "\r\n".join(leg_rs)
        rs_fsize = max(14, preset.legend_pt - 2)
        rs_anchor = choose_open_legend_anchor(
            all_sq,
            all_ip,
            (rx_lo, rx_hi),
            (ry_lo, ry_hi),
            legend_text=rs_leg_text,
            fsize=rs_fsize,
            preferred="top-left",
        )
        style_borderless_legend(gl_rs, preset, rs_leg_text, fsize=rs_fsize, anchor=rs_anchor)
        built += 1

    return built
