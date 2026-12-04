"""Bruce-Vincent transference, planar PITT, and cross-modal Arrhenius/diffusivity OriginPro builder."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

from origin_styles import (
    OriginStylePreset,
    bold_wrap,
    choose_open_legend_anchor,
    discrete_hex,
    hex_to_ocolor,
    legend_entry,
    nice_bounds,
    nice_tick_step,
    nice_upper,
    pulse_symbol_kind,
    short_label,
    style_2d_layer,
    style_borderless_legend,
    symbol_kind_for,
)
from pulse_data import (
    _clean_positive_y,
    _clean_xy,
    _contrast_fit_hex,
    _downsample_trace_extrema,
    _linear_ols,
    _sample_polyline,
)

_GAS_R_J_MOL_K = 8.314462618
_FARADAY_C_MOL = 96485.33212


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


# =============================================================================
# 1. Bruce-Vincent Transference Number (`/Transference_BV`)
# =============================================================================


def _extract_eis_nyquist(eis_obj: Any) -> Tuple[List[float], List[float], List[float], List[float]]:
    """Return `(zr, neg_zi, fit_zr, fit_neg_zi)` with non-finite entries removed."""
    if not isinstance(eis_obj, dict):
        return [], [], [], []
    raw_zr = _pick(eis_obj, "z_real_ohm", "zRealOhm", "z_re", "z_real") or []
    raw_nzi = _pick(eis_obj, "neg_z_imag_ohm", "negZImagOhm")
    if isinstance(raw_nzi, list) and raw_nzi:
        zr, nzi = _clean_xy(raw_zr, raw_nzi)
    else:
        raw_zi = _pick(eis_obj, "z_imag_ohm", "zImagOhm", "z_im", "z_imag") or []
        zr_tmp, zi_tmp = _clean_xy(raw_zr, raw_zi)
        zr = zr_tmp
        nzi = [-v for v in zi_tmp]

    f_raw_zr = _pick(eis_obj, "fit_z_real_ohm", "fitZRealOhm", "fit_z_re") or []
    f_raw_nzi = _pick(eis_obj, "fit_neg_z_imag_ohm", "fitNegZImagOhm")
    if isinstance(f_raw_nzi, list) and f_raw_nzi:
        fzr, fnzi = _clean_xy(f_raw_zr, f_raw_nzi)
    else:
        f_raw_zi = _pick(eis_obj, "fit_z_imag_ohm", "fitZImagOhm", "fit_z_im") or []
        fzr_t, fzi_t = _clean_xy(f_raw_zr, f_raw_zi)
        fzr = fzr_t
        fnzi = [-v for v in fzi_t]
    return zr, nzi, fzr, fnzi


def _extract_bv_data(transference: Any) -> Optional[Dict[str, Any]]:
    if isinstance(transference, list):
        first = next((x for x in transference if isinstance(x, dict)), None)
        if first is None:
            return None
        bv = first
    elif isinstance(transference, dict):
        bv = transference
    else:
        return None

    # Polarization trace
    t_unit = "s"
    raw_t = _pick(bv, "time_s", "timeS", "t_s")
    if raw_t is None:
        raw_t = _pick(bv, "time_min", "timeMin")
        if raw_t is not None:
            t_unit = "min"
        else:
            raw_t = _pick(bv, "time", "t") or []

    i_unit = str(_pick(bv, "current_unit", "currentUnit") or "").strip()
    raw_i = _pick(bv, "current_ua", "currentUa")
    if raw_i is not None:
        i_unit = i_unit or "uA"
        i_scale_to_a = 1e-6
    else:
        raw_i = _pick(bv, "current_ma", "currentMa")
        if raw_i is not None:
            i_unit = i_unit or "mA"
            i_scale_to_a = 1e-3
        else:
            raw_i = _pick(bv, "current_a", "currentA", "current") or []
            if not i_unit:
                i_unit = "A" if "current_a" in bv or "currentA" in bv else "mA"
            i_scale_to_a = 1.0 if i_unit == "A" else (1e-6 if i_unit.lower() in ("ua", "μa") else 1e-3)

    tx, iy = _clean_xy(raw_t if isinstance(raw_t, list) else [], raw_i if isinstance(raw_i, list) else [])
    if tx:
        tx, iy = _downsample_trace_extrema(tx, iy, max_points=4000)

    # EIS before & after polarization
    bef_zr, bef_nzi, bef_fzr, bef_fnzi = _extract_eis_nyquist(
        _pick(bv, "before_eis", "beforeEis", "initial_eis", "eis_before")
    )
    aft_zr, aft_nzi, aft_fzr, aft_fnzi = _extract_eis_nyquist(
        _pick(bv, "after_eis", "afterEis", "steady_eis", "eis_after")
    )

    # Summary parameters (inspect both summary dict and outer bv dict so rejected/None flags never leak)
    summary_src = bv.get("summary") if isinstance(bv.get("summary"), dict) else bv
    sources = (summary_src, bv) if summary_src is not bv else (bv,)

    def _pick_sources(*keys: str) -> Any:
        for src in sources:
            val = _pick(src, *keys)
            if val is not None:
                return val
        return None

    def _has_explicit_none(*keys: str) -> bool:
        return any((k in src and src[k] is None) for src in sources for k in keys)

    dv_mv = _finite_float(_pick_sources("delta_v_mv", "deltaVMv"))
    dv_v = _finite_float(_pick_sources("delta_v_v", "deltaVV", "delta_v", "polarization_v"))
    if dv_mv is None and dv_v is not None:
        dv_mv = dv_v * 1000.0
    elif dv_v is None and dv_mv is not None:
        dv_v = dv_mv / 1000.0

    i0_keys = ("i0_ua", "i0_ma", "i0_a", "i0", "initial_current")
    iss_keys = ("i_ss_ua", "i_ss_ma", "i_ss_a", "i_ss", "iss", "steady_current")
    i0_val = _finite_float(_pick_sources(*i0_keys))
    iss_val = _finite_float(_pick_sources(*iss_keys))
    if i0_val is None and not _has_explicit_none(*i0_keys) and iy:
        i0_val = iy[0]
    if iss_val is None and not _has_explicit_none(*iss_keys) and len(iy) >= 2:
        tail_n = max(1, len(iy) // 10)
        iss_val = sum(iy[-tail_n:]) / float(tail_n)

    r0_ohm = _finite_float(_pick_sources("r0_ohm", "r0Ohm", "r_initial_ohm", "r0"))
    rss_ohm = _finite_float(_pick_sources("r_ss_ohm", "rss_ohm", "rSsOhm", "r_steady_ohm", "rss"))
    is_rejected = any(
        str(_pick(src, "qc_status", "qcStatus") or "").strip().lower() == "rejected"
        for src in sources
    )
    t_plus_keys = ("t_plus_bv", "tPlusBv", "t_plus", "transference_number")
    explicit_t_plus_none = _has_explicit_none(*t_plus_keys)
    t_plus = _finite_float(_pick_sources(*t_plus_keys))

    if is_rejected or explicit_t_plus_none:
        t_plus = None
    elif t_plus is None and all(v is not None for v in (dv_v, i0_val, iss_val, r0_ohm, rss_ohm)):
        i0_a = float(i0_val) * i_scale_to_a
        iss_a = float(iss_val) * i_scale_to_a
        denom = i0_a * (float(dv_v) - iss_a * float(rss_ohm))
        if abs(denom) > 1e-18:
            cand = (iss_a * (float(dv_v) - i0_a * float(r0_ohm))) / denom
            if math.isfinite(cand) and 0.0 < cand < 1.0:
                t_plus = cand

    ideal_keys = ("t_plus_ideal", "tPlusIdeal", "simple_ratio", "iss_over_i0")
    explicit_ideal_none = _has_explicit_none(*ideal_keys)
    ideal_val = _finite_float(_pick_sources(*ideal_keys))
    if is_rejected or explicit_ideal_none:
        simple_ratio = float("nan")
    elif ideal_val is not None:
        simple_ratio = ideal_val
    else:
        pol_sign = -1.0 if (dv_v is not None and dv_v < 0.0) else 1.0
        if (
            i0_val is not None
            and iss_val is not None
            and i0_val * pol_sign > 1e-18
            and iss_val * pol_sign >= 0.0
        ):
            simple_ratio = iss_val / i0_val
        else:
            simple_ratio = float("nan")

    has_summary = any(v is not None for v in (dv_mv, i0_val, iss_val, r0_ohm, rss_ohm, t_plus))
    if len(tx) < 2 and len(bef_zr) < 2 and len(aft_zr) < 2 and not has_summary:
        return None

    # Steady-state window points
    win_keys = ("ss_window_s", "ssWindowS", "steady_window", "steady_window_s", "steadyWindowS", "steady_state_window")
    win_raw = _pick_sources(*win_keys)
    explicit_win_none = win_raw is None and (_has_explicit_none(*win_keys) or is_rejected)
    ss_tx: List[float] = []
    ss_iy: List[float] = []
    if len(tx) >= 2 and not explicit_win_none:
        t_start: Optional[float] = None
        t_end: Optional[float] = None
        if isinstance(win_raw, (list, tuple)) and len(win_raw) >= 2:
            t_start = _finite_float(win_raw[0])
            t_end = _finite_float(win_raw[1])
        elif isinstance(win_raw, dict):
            t_start = _finite_float(_pick(win_raw, "start", "start_s", "t_start"))
            t_end = _finite_float(_pick(win_raw, "end", "end_s", "t_end"))
        if t_start is None or t_end is None or t_end <= t_start:
            t_min_v, t_max_v = min(tx), max(tx)
            t_start = t_min_v + 0.80 * (t_max_v - t_min_v)
            t_end = t_max_v
        for x_pt, y_pt in zip(tx, iy):
            if t_start <= x_pt <= t_end:
                ss_tx.append(x_pt)
                ss_iy.append(y_pt)

    lbl = short_label(str(_pick(bv, "label", "sample_id", "name") or "BV_Cell"), 24)
    return {
        "label": lbl,
        "t_unit": t_unit,
        "i_unit": i_unit,
        "tx": tx,
        "iy": iy,
        "ss_tx": ss_tx,
        "ss_iy": ss_iy,
        "bef_zr": bef_zr,
        "bef_nzi": bef_nzi,
        "bef_fzr": bef_fzr,
        "bef_fnzi": bef_fnzi,
        "aft_zr": aft_zr,
        "aft_nzi": aft_nzi,
        "aft_fzr": aft_fzr,
        "aft_fnzi": aft_fnzi,
        "dv_mv": dv_mv if dv_mv is not None else float("nan"),
        "i0": i0_val if i0_val is not None else float("nan"),
        "iss": iss_val if iss_val is not None else float("nan"),
        "r0": r0_ohm if r0_ohm is not None else float("nan"),
        "rss": rss_ohm if rss_ohm is not None else float("nan"),
        "t_plus": t_plus if t_plus is not None else float("nan"),
        "simple_ratio": simple_ratio,
    }


def has_transference_payload(transference: Any) -> bool:
    return _extract_bv_data(transference) is not None


def _build_transference_section(
    op: Any,
    transference: Any,
    preset: OriginStylePreset,
) -> int:
    bv = _extract_bv_data(transference)
    if bv is None:
        return 0

    lw_main = f"-w {int(round(preset.line_width_pt * 1000))}"
    lw_bold = f"-w {int(round((preset.line_width_pt + 0.6) * 1000))}"
    sym_sz = preset.symbol_size_base + 1
    built = 0

    i_unit_disp = r"\g(m)A" if bv["i_unit"].lower() in ("ua", "μa") else bv["i_unit"]

    # 1. `BvPolTrace` + `G1BvIt`: DC Polarization Current Decay & Steady Window
    if len(bv["tx"]) >= 2:
        wb_pol = op.new_book("w", lname="BV_Polarization_Trace_Data")
        wb_pol.name = "BvPolTrace"
        wks_pol = wb_pol[0]
        wks_pol.name = "BvPolTrace"
        has_ss = len(bv["ss_tx"]) >= 2
        wks_pol.cols = 4 if has_ss else 2

        wks_pol.from_list(0, bv["tx"], lname="Time", units=bv["t_unit"], comments=bv["label"], axis="X")
        wks_pol.from_list(1, bv["iy"], lname="Polarization Current", units=bv["i_unit"], comments=bv["label"], axis="Y")
        if has_ss:
            wks_pol.from_list(2, bv["ss_tx"], lname="Steady Window Time", units=bv["t_unit"], comments="Steady-State Window", axis="X")
            wks_pol.from_list(3, bv["ss_iy"], lname="Steady Window Current", units=bv["i_unit"], comments="Steady-State Window", axis="Y")

        gp_it = op.new_graph(lname="BV_Polarization_It_Curve", template="origin")
        gp_it.name = "G1BvIt"
        gl_it = gp_it[0]

        c_main = discrete_hex(preset, 0)
        p_it = gl_it.add_plot(wks_pol, coly=1, colx=0, type="l")
        p_it.color = hex_to_ocolor(op, c_main)
        p_it.set_cmd(lw_main)

        leg_it = [legend_entry(1, f"{bv['label']} \\i(I)(\\i(t))", preset)]
        if has_ss:
            c_ss = _contrast_fit_hex(c_main)
            p_ss = gl_it.add_plot(wks_pol, coly=3, colx=2, type="l")
            p_ss.color = hex_to_ocolor(op, c_ss)
            p_ss.set_cmd(lw_bold)
            ss_tag = (
                f"Steady Window (\\i(I)\\-(ss) = {bv['iss']:.3g} {i_unit_disp})"
                if math.isfinite(bv["iss"])
                else "Steady-State Window"
            )
            leg_it.append(legend_entry(2, ss_tag, preset))

        x_lo = 0.0 if min(bv["tx"]) >= 0.0 else nice_bounds(bv["tx"], 0.04)[0]
        x_hi = nice_upper(max(bv["tx"]) * 1.03, 100.0)
        y_lo, y_hi = nice_bounds(bv["iy"], pad_ratio=0.10)
        if min(bv["iy"]) >= 0.0:
            y_lo = max(0.0, y_lo)
        gl_it.rescale()
        gl_it.set_xlim(x_lo, x_hi)
        gl_it.set_ylim(y_lo, y_hi)
        style_2d_layer(
            gl_it,
            preset,
            f"Time ({bv['t_unit']})",
            f"Current ({i_unit_disp})",
            x_inc=nice_tick_step(x_hi - x_lo, 5),
            y_inc=nice_tick_step(y_hi - y_lo, 5),
            adjust_layer_box=True,
        )

        if math.isfinite(bv["iss"]):
            for cmd in (
                f"draw -n IssRefLine -l {{{x_lo:.8g}, {bv['iss']:.8g}, {x_hi:.8g}, {bv['iss']:.8g}}};",
                "IssRefLine.attach = 2;",
                "IssRefLine.lineType = 2;",
                "IssRefLine.lineWidth = 1.3;",
                "IssRefLine.color = color(120, 120, 120);",
            ):
                try:
                    gl_it.lt_exec(cmd)
                except Exception:
                    pass

        if math.isfinite(bv["t_plus"]):
            try:
                lbl_tp = gl_it.add_label(
                    bold_wrap(f"\\i(t)\\-(+,BV) = {bv['t_plus']:.3f}", preset.legend_bold),
                    x_lo + 0.62 * (x_hi - x_lo),
                    y_lo + 0.55 * (y_hi - y_lo),
                )
                nm = getattr(lbl_tp, "name", "BvTpLbl")
                gl_it.lt_exec(f'{nm}.attach = 2; {nm}.font = font("{preset.font_family}"); {nm}.fsize = {preset.legend_pt}; {nm}.background = 0;')
            except Exception:
                pass

        it_leg = "\r\n".join(leg_it)
        it_fsize = max(14, preset.legend_pt - 2)
        it_anchor = choose_open_legend_anchor(
            bv["tx"], bv["iy"], (x_lo, x_hi), (y_lo, y_hi), legend_text=it_leg, fsize=it_fsize, preferred="top-right"
        )
        style_borderless_legend(gl_it, preset, it_leg, fsize=it_fsize, anchor=it_anchor)
        built += 1

    # 2. `BvNyquist` + `G2BvNyq`: Before/After Polarization EIS Nyquist
    has_bef = len(bv["bef_zr"]) >= 2
    has_aft = len(bv["aft_zr"]) >= 2
    if has_bef or has_aft:
        nyq_series: List[Tuple[str, List[float], List[float], str, int]] = []
        if has_bef:
            nyq_series.append(("Before Polarization", bv["bef_zr"], bv["bef_nzi"], "s" if len(bv["bef_fzr"]) >= 2 else "y", 0))
            if len(bv["bef_fzr"]) >= 2:
                nyq_series.append(("Before CNLS Fit", bv["bef_fzr"], bv["bef_fnzi"], "l", 0))
        if has_aft:
            nyq_series.append(("After Polarization", bv["aft_zr"], bv["aft_nzi"], "s" if len(bv["aft_fzr"]) >= 2 else "y", 1))
            if len(bv["aft_fzr"]) >= 2:
                nyq_series.append(("After CNLS Fit", bv["aft_fzr"], bv["aft_fnzi"], "l", 1))

        wb_nyq = op.new_book("w", lname="BV_EIS_Before_After_Data")
        wb_nyq.name = "BvNyquist"
        wks_nyq = wb_nyq[0]
        wks_nyq.name = "BvNyquist"
        wks_nyq.cols = len(nyq_series) * 2

        gp_nyq = op.new_graph(lname="BV_Before_After_Nyquist", template="origin")
        gp_nyq.name = "G2BvNyq"
        gl_nyq = gp_nyq[0]

        all_zr: List[float] = []
        all_nzi: List[float] = []
        leg_nyq: List[str] = []

        for slot, (s_name, zr, nzi, ptype, c_idx) in enumerate(nyq_series):
            wks_nyq.from_list(slot * 2, zr, lname="Z'", units="Ω", comments=s_name, axis="X")
            wks_nyq.from_list(slot * 2 + 1, nzi, lname="-Z''", units="Ω", comments=s_name, axis="Y")
            p = gl_nyq.add_plot(wks_nyq, coly=slot * 2 + 1, colx=slot * 2, type=ptype)
            p.color = hex_to_ocolor(op, discrete_hex(preset, c_idx))
            if ptype in ("s", "y"):
                p.symbol_kind = symbol_kind_for(preset, c_idx)
                p.symbol_size = sym_sz
            if ptype in ("l", "y"):
                p.set_cmd(lw_main)
            leg_nyq.append(legend_entry(slot + 1, s_name, preset))
            all_zr.extend(zr)
            all_nzi.extend(nzi)

        pos_vals = [v for v in all_zr + all_nzi if math.isfinite(v) and v >= 0.0]
        lim_xy = nice_upper(max(pos_vals) * 1.10 if pos_vals else 100.0, 100.0)
        z_lo = min(0.0, nice_bounds(all_zr, 0.04)[0]) if all_zr and min(all_zr) < 0 else 0.0
        nzi_lo = min(0.0, nice_bounds(all_nzi, 0.04)[0]) if all_nzi and min(all_nzi) < -1e-3 else 0.0
        gl_nyq.rescale()
        gl_nyq.set_xlim(z_lo, lim_xy)
        gl_nyq.set_ylim(nzi_lo, lim_xy)
        step_xy = nice_tick_step(lim_xy, 5)
        style_2d_layer(
            gl_nyq,
            preset,
            r"\i(Z)' (\g(W))",
            r"-\i(Z)'' (\g(W))",
            x_inc=step_xy,
            y_inc=step_xy,
            adjust_layer_box=True,
        )
        nyq_leg_txt = "\r\n".join(leg_nyq)
        nyq_fsize = max(14, preset.legend_pt - 2)
        nyq_anchor = choose_open_legend_anchor(
            all_zr, all_nzi, (z_lo, lim_xy), (nzi_lo, lim_xy), legend_text=nyq_leg_txt, fsize=nyq_fsize, preferred="top-left"
        )
        style_borderless_legend(gl_nyq, preset, nyq_leg_txt, fsize=nyq_fsize, anchor=nyq_anchor)
        built += 1

    # 3. `BvSummary`: Bruce-Vincent Parameter Results Table
    wb_sum = op.new_book("w", lname="BV_Summary_Parameters")
    wb_sum.name = "BvSummary"
    wks_sum = wb_sum[0]
    wks_sum.name = "BvSummary"
    wks_sum.cols = 8
    wks_sum.from_list(0, [bv["label"]], lname="Sample", axis="N")
    wks_sum.from_list(1, [bv["dv_mv"]], lname="Delta V", units="mV", axis="N")
    wks_sum.from_list(2, [bv["i0"]], lname="I_0", units=bv["i_unit"], axis="N")
    wks_sum.from_list(3, [bv["iss"]], lname="I_ss", units=bv["i_unit"], axis="N")
    wks_sum.from_list(4, [bv["r0"]], lname="R_0", units="Ω", axis="N")
    wks_sum.from_list(5, [bv["rss"]], lname="R_ss", units="Ω", axis="N")
    wks_sum.from_list(6, [bv["t_plus"]], lname="t_+,BV", axis="Y")
    wks_sum.from_list(7, [bv["simple_ratio"]], lname="I_ss / I_0", axis="Y")
    built += 1

    return built


# =============================================================================
# 2. Planar PITT (`/PITT_Diffusion`)
# =============================================================================


def _extract_pitt_steps(pitt: Dict[str, Any]) -> List[Dict[str, Any]]:
    raw_steps = _pick(pitt, "steps", "step_summary", "stepSummary")
    out: List[Dict[str, Any]] = []

    if isinstance(raw_steps, list):
        for idx, st in enumerate(raw_steps):
            if not isinstance(st, dict):
                continue
            pot = _finite_float(_pick(st, "potential_v", "potentialV", "voltage_v", "target_voltage_v", "median_voltage_v"))
            if pot is None:
                continue
            d_s = _finite_float(_pick(st, "d_short_cm2_s", "dShortCm2S", "d_cottrell_cm2_s", "d_short"))
            d_l = _finite_float(_pick(st, "d_long_cm2_s", "dLongCm2S", "d_eigen_cm2_s", "d_long"))
            log_ds = _finite_float(_pick(st, "log10_d_short", "log10DShort"))
            log_dl = _finite_float(_pick(st, "log10_d_long", "log10DLong"))

            if log_ds is None and d_s is not None and d_s > 0.0:
                log_ds = math.log10(d_s)
            elif d_s is None and log_ds is not None:
                d_s = 10.0 ** log_ds

            if log_dl is None and d_l is not None and d_l > 0.0:
                log_dl = math.log10(d_l)
            elif d_l is None and log_dl is not None:
                d_l = 10.0 ** log_dl

            if log_ds is None and log_dl is None:
                continue

            step_no = _finite_float(_pick(st, "step_index", "stepIndex", "step")) or float(idx + 1)
            cot_r2 = _finite_or_nan(_pick(st, "cottrell_r2", "cottrellR2", "short_r2"))
            eig_r2 = _finite_or_nan(_pick(st, "eigen_r2", "long_time_r2", "longTimeR2", "long_r2"))
            out.append(
                {
                    "step": step_no,
                    "pot": pot,
                    "d_short": d_s if (d_s is not None and d_s > 0.0) else float("nan"),
                    "d_long": d_l if (d_l is not None and d_l > 0.0) else float("nan"),
                    "log_ds": log_ds if log_ds is not None else float("nan"),
                    "log_dl": log_dl if log_dl is not None else float("nan"),
                    "cot_r2": cot_r2,
                    "eig_r2": eig_r2,
                }
            )
    else:
        raw_pot = _pick(pitt, "potential_v", "potentialV", "voltage_v") or []
        raw_ds = _pick(pitt, "d_short_cm2_s", "dShortCm2S") or []
        raw_dl = _pick(pitt, "d_long_cm2_s", "dLongCm2S") or []
        raw_lds = _pick(pitt, "log10_d_short", "log10DShort") or []
        raw_ldl = _pick(pitt, "log10_d_long", "log10DLong") or []
        for idx, rp in enumerate(raw_pot if isinstance(raw_pot, list) else []):
            pot = _finite_float(rp)
            if pot is None:
                continue
            d_s = _finite_float(raw_ds[idx] if idx < len(raw_ds) else None)
            d_l = _finite_float(raw_dl[idx] if idx < len(raw_dl) else None)
            log_ds = _finite_float(raw_lds[idx] if idx < len(raw_lds) else None)
            log_dl = _finite_float(raw_ldl[idx] if idx < len(raw_ldl) else None)
            if log_ds is None and d_s is not None and d_s > 0.0:
                log_ds = math.log10(d_s)
            if log_dl is None and d_l is not None and d_l > 0.0:
                log_dl = math.log10(d_l)
            if log_ds is None and log_dl is None:
                continue
            out.append(
                {
                    "step": float(idx + 1),
                    "pot": pot,
                    "d_short": d_s if (d_s is not None and d_s > 0.0) else float("nan"),
                    "d_long": d_l if (d_l is not None and d_l > 0.0) else float("nan"),
                    "log_ds": log_ds if log_ds is not None else float("nan"),
                    "log_dl": log_dl if log_dl is not None else float("nan"),
                    "cot_r2": float("nan"),
                    "eig_r2": float("nan"),
                }
            )
    return out


def _extract_pitt_rep_step(pitt: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    rep = _pick(pitt, "representative_step", "representativeStep", "rep_step", "repStep")
    if not isinstance(rep, dict):
        steps = _pick(pitt, "steps")
        if isinstance(steps, list):
            rep = next(
                (
                    s
                    for s in steps
                    if isinstance(s, dict) and _pick(s, "tau_s", "tauS", "time_s") is not None
                ),
                None,
            )
    if not isinstance(rep, dict):
        return None

    raw_tau = _pick(rep, "tau_s", "tauS", "time_s", "timeS", "tau") or []
    i_unit = str(_pick(rep, "current_unit", "currentUnit") or "mA").strip()
    raw_i = _pick(rep, "current_ma", "currentMa", "current")
    if raw_i is None:
        raw_ia = _pick(rep, "current_a", "currentA") or []
        raw_i = []
        for v in raw_ia:
            fv = _finite_float(v)
            raw_i.append(fv * 1000.0 if fv is not None else float("nan"))
        i_unit = "mA"

    raw_cot = _pick(rep, "i_sqrt_tau", "iSqrtTau", "cottrell_product")
    raw_ln = _pick(rep, "ln_abs_i", "lnAbsI", "ln_current")

    tau_out: List[float] = []
    i_out: List[float] = []
    cot_out: List[float] = []
    ln_out: List[float] = []

    n_pts = len(raw_tau) if isinstance(raw_tau, list) else 0
    for idx in range(n_pts):
        ft = _finite_float(raw_tau[idx])
        if ft is None or ft <= 0.0:
            continue
        fi = _finite_float(raw_i[idx] if isinstance(raw_i, list) and idx < len(raw_i) else None)
        fcot = _finite_float(raw_cot[idx] if isinstance(raw_cot, list) and idx < len(raw_cot) else None)
        fln = _finite_float(raw_ln[idx] if isinstance(raw_ln, list) and idx < len(raw_ln) else None)

        if fcot is None and fi is not None:
            fcot = abs(fi) * math.sqrt(ft)
        if fln is None and fi is not None and abs(fi) > 0.0:
            fln = math.log(abs(fi))
        if fcot is None and fln is None:
            continue

        tau_out.append(ft)
        i_out.append(fi if fi is not None else float("nan"))
        cot_out.append(fcot if fcot is not None else float("nan"))
        ln_out.append(fln if fln is not None else float("nan"))

    if len(tau_out) < 2:
        return None

    # Cottrell plateau fit segment
    rep_sources = (rep, pitt) if rep is not pitt else (rep,)

    def _rep_explicit_none(*keys: str) -> bool:
        return any((k in src and src[k] is None) for src in rep_sources for k in keys)

    def _branch_is_rejected(specific_keys: Tuple[str, ...], sibling_keys: Tuple[str, ...]) -> bool:
        for src in rep_sources:
            spec_str = str(_pick(src, *specific_keys) or "").strip().lower()
            if spec_str == "rejected":
                return True
            gen_str = str(_pick(src, "qc_status", "qcStatus") or "").strip().lower()
            if gen_str == "rejected":
                sib_str = str(_pick(src, *sibling_keys) or "").strip().lower()
                if not (spec_str == "pass" and sib_str == "rejected"):
                    return True
        return False

    short_rejected = _branch_is_rejected(("short_qc_status", "shortQcStatus"), ("long_qc_status", "longQcStatus"))
    explicit_no_cot = short_rejected or _rep_explicit_none(
        "cottrell_window_s",
        "cottrellWindowS",
        "short_window_s",
        "cottrell_plateau",
        "cottrellPlateau",
        "i_sqrt_tau_plateau",
        "d_short_cm2_s",
        "dShortCm2PerS",
    )
    cot_pairs = [(t, c) for t, c in zip(tau_out, cot_out) if math.isfinite(c)]
    cot_fit_t: List[float] = []
    cot_fit_y: List[float] = []
    if len(cot_pairs) >= 2 and not explicit_no_cot:
        c_win = _pick(rep, "cottrell_window_s", "cottrellWindowS", "short_window_s")
        if isinstance(c_win, (list, tuple)) and len(c_win) >= 2:
            w0, w1 = _finite_float(c_win[0]), _finite_float(c_win[1])
        else:
            w0, w1 = None, None
        if w0 is None or w1 is None or w1 <= w0:
            t_sorted = sorted(t for t, _ in cot_pairs)
            w0 = t_sorted[0]
            w1 = t_sorted[max(1, min(len(t_sorted) - 1, len(t_sorted) // 3))]
        plateau_val = _finite_float(_pick(rep, "cottrell_plateau", "cottrellPlateau", "i_sqrt_tau_plateau"))
        if plateau_val is None:
            in_win = [c for t, c in cot_pairs if w0 <= t <= w1]
            use_vals = in_win if in_win else [c for _, c in cot_pairs[: max(2, len(cot_pairs) // 3)]]
            plateau_val = sum(use_vals) / float(len(use_vals))
        cot_fit_t = [w0, w1]
        cot_fit_y = [plateau_val, plateau_val]

    # Eigenmode long-time linear fit
    long_rejected = _branch_is_rejected(("long_qc_status", "longQcStatus"), ("short_qc_status", "shortQcStatus"))
    explicit_no_eig = long_rejected or _rep_explicit_none(
        "eigen_window_s",
        "eigenWindowS",
        "long_window_s",
        "eigen_slope",
        "long_time_slope",
        "eigen_intercept",
        "long_time_intercept",
        "d_long_cm2_s",
        "dLongCm2PerS",
    )
    ln_pairs = [(t, lv) for t, lv in zip(tau_out, ln_out) if math.isfinite(lv)]
    eig_fit_t: List[float] = []
    eig_fit_y: List[float] = []
    eig_r2 = float("nan") if explicit_no_eig else _finite_or_nan(_pick(rep, "eigen_r2", "long_time_r2", "longTimeR2"))
    eig_slope = None if explicit_no_eig else _finite_float(_pick(rep, "eigen_slope", "long_time_slope"))
    eig_int = None if explicit_no_eig else _finite_float(_pick(rep, "eigen_intercept", "long_time_intercept"))
    if len(ln_pairs) >= 2 and not explicit_no_eig:
        e_win = _pick(rep, "eigen_window_s", "eigenWindowS", "long_window_s")
        if isinstance(e_win, (list, tuple)) and len(e_win) >= 2:
            ew0, ew1 = _finite_float(e_win[0]), _finite_float(e_win[1])
        else:
            ew0, ew1 = None, None
        if ew0 is None or ew1 is None or ew1 <= ew0:
            t_all = sorted(t for t, _ in ln_pairs)
            ew0 = t_all[len(t_all) // 2]
            ew1 = t_all[-1]
        sub_pts = [(t, lv) for t, lv in ln_pairs if ew0 <= t <= ew1]
        if len(sub_pts) < 2:
            sub_pts = ln_pairs[-max(2, len(ln_pairs) // 2) :]
        sx = [p[0] for p in sub_pts]
        sy = [p[1] for p in sub_pts]
        ols = _linear_ols(sx, sy)
        if ols is not None:
            if eig_slope is None:
                eig_slope = ols[0]
            if eig_int is None:
                eig_int = ols[1]
            if not math.isfinite(eig_r2):
                eig_r2 = ols[2]
        if eig_slope is not None and eig_int is not None:
            eig_fit_t = [min(sx), max(sx)]
            eig_fit_y = [eig_int + eig_slope * eig_fit_t[0], eig_int + eig_slope * eig_fit_t[1]]

    step_lbl = short_label(str(_pick(rep, "label") or f"E = {_pick(rep, 'potential_v') or 'Rep'} V"), 24)
    return {
        "label": step_lbl,
        "i_unit": i_unit,
        "tau": tau_out,
        "current": i_out,
        "cot": cot_out,
        "cot_fit_t": cot_fit_t,
        "cot_fit_y": cot_fit_y,
        "ln_i": ln_out,
        "eig_fit_t": eig_fit_t,
        "eig_fit_y": eig_fit_y,
        "eig_slope": eig_slope if eig_slope is not None else float("nan"),
        "eig_r2": eig_r2,
    }


def has_pitt_payload(pitt: Any) -> bool:
    if not isinstance(pitt, dict):
        return False
    return bool(_extract_pitt_steps(pitt)) or (_extract_pitt_rep_step(pitt) is not None)


def _build_pitt_section(
    op: Any,
    pitt: Any,
    preset: OriginStylePreset,
) -> int:
    if not isinstance(pitt, dict):
        return 0

    steps = _extract_pitt_steps(pitt)
    rep = _extract_pitt_rep_step(pitt)
    lw_main = f"-w {int(round(preset.line_width_pt * 1000))}"
    lw_fit = f"-w {int(round((preset.line_width_pt + 0.5) * 1000))}"
    sym_sz = preset.symbol_size_base + 1
    built = 0

    # 1. `PittSteps` + `G1PittDiff`: Potential vs log10(D_short) & log10(D_long)
    if steps:
        wb_st = op.new_book("w", lname="PITT_Step_Diffusivity_Summary")
        wb_st.name = "PittSteps"
        wks_st = wb_st[0]
        wks_st.name = "PittSteps"
        wks_st.cols = 8

        pots = [r["pot"] for r in steps]
        lds = [r["log_ds"] for r in steps]
        ldl = [r["log_dl"] for r in steps]

        wks_st.from_list(0, [r["step"] for r in steps], lname="Step", units="#", axis="N")
        wks_st.from_list(1, pots, lname="Potential", units="V", axis="X")
        wks_st.from_list(2, [r["d_short"] for r in steps], lname="D_short (Cottrell)", units="cm^2 s^-1", axis="Y")
        wks_st.from_list(3, [r["d_long"] for r in steps], lname="D_long (Eigenmode)", units="cm^2 s^-1", axis="Y")
        wks_st.from_list(4, lds, lname="log10(D_short)", units="log10(cm^2 s^-1)", axis="Y")
        wks_st.from_list(5, ldl, lname="log10(D_long)", units="log10(cm^2 s^-1)", axis="Y")
        wks_st.from_list(6, [r["cot_r2"] for r in steps], lname="Cottrell R^2", axis="N")
        wks_st.from_list(7, [r["eig_r2"] for r in steps], lname="Eigenmode R^2", axis="N")

        gp_df = op.new_graph(lname="PITT_Short_vs_Long_Diffusivity", template="origin")
        gp_df.name = "G1PittDiff"
        gl_df = gp_df[0]

        leg_df: List[str] = []
        p_idx = 0
        fin_logs: List[float] = []

        if any(math.isfinite(v) for v in lds):
            p_ds = gl_df.add_plot(wks_st, coly=4, colx=1, type="y")
            p_idx += 1
            p_ds.color = hex_to_ocolor(op, discrete_hex(preset, 0))
            p_ds.symbol_kind = symbol_kind_for(preset, 0)
            p_ds.symbol_size = sym_sz
            p_ds.set_cmd(lw_main)
            leg_df.append(legend_entry(p_idx, r"\i(D)\-(short) (Cottrell)", preset))
            fin_logs.extend(v for v in lds if math.isfinite(v))

        if any(math.isfinite(v) for v in ldl):
            p_dl = gl_df.add_plot(wks_st, coly=5, colx=1, type="y")
            p_idx += 1
            p_dl.color = hex_to_ocolor(op, discrete_hex(preset, 1))
            p_dl.symbol_kind = symbol_kind_for(preset, 1)
            p_dl.symbol_size = sym_sz
            p_dl.set_cmd(lw_main)
            leg_df.append(legend_entry(p_idx, r"\i(D)\-(long) (Eigenmode)", preset))
            fin_logs.extend(v for v in ldl if math.isfinite(v))

        px_lo, px_hi = nice_bounds(pots, pad_ratio=0.06)
        py_lo, py_hi = nice_bounds(fin_logs if fin_logs else [-12.0, -9.0], pad_ratio=0.12)
        gl_df.rescale()
        gl_df.set_xlim(px_lo, px_hi)
        gl_df.set_ylim(py_lo, py_hi)
        style_2d_layer(
            gl_df,
            preset,
            r"Potential, \i(E) (V)",
            r"\i(log)\-(10)(\i(D) / cm\+(2) s\+(-1))",
            x_inc=nice_tick_step(px_hi - px_lo, 5),
            y_inc=nice_tick_step(py_hi - py_lo, 5),
            adjust_layer_box=True,
        )
        if leg_df:
            df_leg_txt = "\r\n".join(leg_df)
            df_fsize = max(14, preset.legend_pt - 2)
            df_anchor = choose_open_legend_anchor(
                pots, fin_logs if fin_logs else [py_lo], (px_lo, px_hi), (py_lo, py_hi), legend_text=df_leg_txt, fsize=df_fsize
            )
            style_borderless_legend(gl_df, preset, df_leg_txt, fsize=df_fsize, anchor=df_anchor)
        built += 1

    # 2. `PittRepStep` + `G2PittCot` + `G3PittEig`
    if rep is not None:
        wb_rp = op.new_book("w", lname="PITT_Representative_Step_Data")
        wb_rp.name = "PittRepStep"
        wks_rp = wb_rp[0]
        wks_rp.name = "PittRepStep"
        wks_rp.cols = 8

        cot_unit = f"{rep['i_unit']} s^(1/2)"
        cot_axis = f"|\\i(I)|\\g(t)\\+(1/2) ({rep['i_unit']} s\\+(1/2))"
        ln_unit = f"ln({rep['i_unit']})"
        ln_axis = f"\\i(ln)(|\\i(I)| / {rep['i_unit']})"

        wks_rp.from_list(0, rep["tau"], lname="tau", units="s", comments=rep["label"], axis="X")
        wks_rp.from_list(1, rep["current"], lname="Current", units=rep["i_unit"], comments=rep["label"], axis="Y")
        wks_rp.from_list(2, rep["cot"], lname="|I|*tau^(1/2)", units=cot_unit, comments=rep["label"], axis="Y")
        wks_rp.from_list(3, rep["cot_fit_t"], lname="Cottrell Window tau", units="s", comments="Cottrell Plateau", axis="X")
        wks_rp.from_list(4, rep["cot_fit_y"], lname="Cottrell Plateau Fit", units=cot_unit, comments="Cottrell Plateau", axis="Y")
        wks_rp.from_list(5, rep["ln_i"], lname="ln|I|", units=ln_unit, comments=rep["label"], axis="Y")
        wks_rp.from_list(6, rep["eig_fit_t"], lname="Eigenmode Fit tau", units="s", comments="Long-Time Fit", axis="X")
        wks_rp.from_list(7, rep["eig_fit_y"], lname="Eigenmode Linear Fit", units=ln_unit, comments="Long-Time Fit", axis="Y")

        # G2PittCot: I*sqrt(tau) vs tau
        fin_cot = [v for v in rep["cot"] if math.isfinite(v)]
        if len(fin_cot) >= 2:
            gp_cot = op.new_graph(lname="PITT_Cottrell_Plateau", template="origin")
            gp_cot.name = "G2PittCot"
            gl_cot = gp_cot[0]

            c0 = discrete_hex(preset, 0)
            p_raw_c = gl_cot.add_plot(wks_rp, coly=2, colx=0, type="y" if len(rep["tau"]) <= 80 else "l")
            p_raw_c.color = hex_to_ocolor(op, c0)
            p_raw_c.set_cmd(lw_main)
            if len(rep["tau"]) <= 80:
                p_raw_c.symbol_kind = symbol_kind_for(preset, 0)
                p_raw_c.symbol_size = max(6, sym_sz - 1)

            cot_legs = [legend_entry(1, f"{rep['label']} |\\i(I)|\\g(t)\\+(1/2)", preset)]
            if len(rep["cot_fit_t"]) >= 2:
                p_fc = gl_cot.add_plot(wks_rp, coly=4, colx=3, type="l")
                p_fc.color = hex_to_ocolor(op, _contrast_fit_hex(c0))
                p_fc.set_cmd(lw_fit)
                cot_legs.append(legend_entry(2, f"Cottrell Plateau ({rep['cot_fit_y'][0]:.3g})", preset))

            cx_hi = nice_upper(max(rep["tau"]) * 1.04, 100.0)
            cy_lo, cy_hi = nice_bounds(fin_cot + rep["cot_fit_y"], pad_ratio=0.12)
            if min(fin_cot) >= 0.0:
                cy_lo = max(0.0, cy_lo)
            gl_cot.rescale()
            gl_cot.set_xlim(0.0, cx_hi)
            gl_cot.set_ylim(cy_lo, cy_hi)
            style_2d_layer(
                gl_cot,
                preset,
                r"Step Time, \g(t) (s)",
                cot_axis,
                x_inc=nice_tick_step(cx_hi, 5),
                y_inc=nice_tick_step(cy_hi - cy_lo, 5),
                adjust_layer_box=True,
            )
            cot_txt = "\r\n".join(cot_legs)
            cot_fsz = max(14, preset.legend_pt - 2)
            cot_anc = choose_open_legend_anchor(
                rep["tau"], fin_cot, (0.0, cx_hi), (cy_lo, cy_hi), legend_text=cot_txt, fsize=cot_fsz, preferred="top-right"
            )
            style_borderless_legend(gl_cot, preset, cot_txt, fsize=cot_fsz, anchor=cot_anc)

        # G3PittEig: ln|I| vs tau
        fin_ln = [v for v in rep["ln_i"] if math.isfinite(v)]
        if len(fin_ln) >= 2:
            gp_eig = op.new_graph(lname="PITT_Eigenmode_Linear_Fit", template="origin")
            gp_eig.name = "G3PittEig"
            gl_eig = gp_eig[0]

            c2 = discrete_hex(preset, 2)
            p_raw_e = gl_eig.add_plot(wks_rp, coly=5, colx=0, type="s" if len(rep["tau"]) <= 120 else "l")
            p_raw_e.color = hex_to_ocolor(op, c2)
            if len(rep["tau"]) <= 120:
                p_raw_e.symbol_kind = symbol_kind_for(preset, 2)
                p_raw_e.symbol_size = max(6, sym_sz - 1)
            else:
                p_raw_e.set_cmd(lw_main)

            eig_legs = [legend_entry(1, f"{rep['label']} \\i(ln)|\\i(I)|", preset)]
            if len(rep["eig_fit_t"]) >= 2:
                p_fe = gl_eig.add_plot(wks_rp, coly=7, colx=6, type="l")
                p_fe.color = hex_to_ocolor(op, _contrast_fit_hex(c2))
                p_fe.set_cmd(lw_fit)
                r2_tag = f" (\\i(R)\\+(2) = {rep['eig_r2']:.4f})" if math.isfinite(rep["eig_r2"]) else ""
                eig_legs.append(legend_entry(2, f"Eigenmode Fit{r2_tag}", preset))

            ex_hi = nice_upper(max(rep["tau"]) * 1.04, 100.0)
            ey_lo, ey_hi = nice_bounds(fin_ln + rep["eig_fit_y"], pad_ratio=0.10)
            gl_eig.rescale()
            gl_eig.set_xlim(0.0, ex_hi)
            gl_eig.set_ylim(ey_lo, ey_hi)
            style_2d_layer(
                gl_eig,
                preset,
                r"Step Time, \g(t) (s)",
                ln_axis,
                x_inc=nice_tick_step(ex_hi, 5),
                y_inc=nice_tick_step(ey_hi - ey_lo, 5),
                adjust_layer_box=True,
            )
            eig_txt = "\r\n".join(eig_legs)
            eig_fsz = max(14, preset.legend_pt - 2)
            eig_anc = choose_open_legend_anchor(
                rep["tau"], fin_ln, (0.0, ex_hi), (ey_lo, ey_hi), legend_text=eig_txt, fsize=eig_fsz, preferred="top-right"
            )
            style_borderless_legend(gl_eig, preset, eig_txt, fsize=eig_fsz, anchor=eig_anc)

        built += 1

    return built
