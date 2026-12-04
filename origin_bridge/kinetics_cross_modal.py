"""Cross-modal conductivity Arrhenius and multi-method diffusivity OriginPro builder."""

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
    pulse_symbol_kind,
    short_label,
    style_2d_layer,
    style_borderless_legend,
    symbol_kind_for,
)
from pulse_data import (
    _clean_positive_y,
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


def _extract_arrhenius_series(raw_arr: Any) -> Tuple[List[Dict[str, Any]], str]:
    if isinstance(raw_arr, list):
        items = [x for x in raw_arr if isinstance(x, dict)]
    elif isinstance(raw_arr, dict):
        sub = _pick(raw_arr, "series", "samples")
        items = [x for x in sub if isinstance(x, dict)] if isinstance(sub, list) else [raw_arr]
    else:
        return [], "standard"

    out: List[Dict[str, Any]] = []
    global_form = "standard"

    for idx, item in enumerate(items):
        form_str = str(_pick(item, "form", "mode") or "standard").strip().lower()
        is_mod = form_str in ("modified", "ln_sigma_t", "nernst_einstein")
        if is_mod:
            global_form = "modified"

        min_t_c = _finite_float(_pick(item, "min_temperature_c", "minTemperatureC"))
        max_t_c = _finite_float(_pick(item, "max_temperature_c", "maxTemperatureC"))
        pts_raw = item.get("points")
        tc_list: List[float] = []
        inv_x: List[float] = []
        sig_list: List[float] = []
        lny_list: List[float] = []

        if isinstance(pts_raw, list) and pts_raw:
            for pt in pts_raw:
                if not isinstance(pt, dict):
                    continue
                if bool(_pick(pt, "is_dirty", "isDirty", "excluded")) or _pick(pt, "included", "selected") is False:
                    continue
                tc = _finite_float(_pick(pt, "temperature_c", "temperatureC", "temp_c"))
                tk = _finite_float(_pick(pt, "temperature_k", "temperatureK", "temp_k"))
                if tk is None and tc is not None:
                    tk = tc + 273.15
                elif tc is None and tk is not None:
                    tc = tk - 273.15
                inv = _finite_float(_pick(pt, "inv_1000_t_k", "inv1000TK", "inv_1000_t"))
                if inv is None and tk is not None and tk > 0.0:
                    inv = 1000.0 / tk
                if inv is None or inv <= 0.0:
                    continue
                if tk is None:
                    tk = 1000.0 / inv
                if tc is None:
                    tc = tk - 273.15
                if min_t_c is not None and tc < min_t_c - 1e-9:
                    continue
                if max_t_c is not None and tc > max_t_c + 1e-9:
                    continue

                sig = _finite_float(_pick(pt, "conductivity_s_cm", "conductivitySCm", "sigma_s_cm", "sigma"))
                lny = _finite_float(
                    _pick(pt, "ln_sigma_t", "lnSigmaT", "ln_y", "ln_sigma", "lnSigma", "ln_conductance", "lnConductance")
                )
                if lny is None and sig is not None and sig > 0.0:
                    lny = math.log(sig * tk) if is_mod else math.log(sig)
                if lny is None:
                    continue

                tc_list.append(tc)
                inv_x.append(inv)
                sig_list.append(sig if (sig is not None and sig > 0.0) else float("nan"))
                lny_list.append(lny)
        else:
            raw_inv = _pick(item, "inv_1000_t_k", "inv1000TK", "inv_1000_t") or []
            raw_tc = _pick(item, "temperature_c", "temperatureC") or []
            raw_tk = _pick(item, "temperature_k", "temperatureK") or []
            raw_sig = _pick(item, "conductivity_s_cm", "conductivitySCm", "sigma_s_cm", "sigma") or []
            raw_lny = _pick(item, "ln_sigma_t", "lnSigmaT", "ln_sigma", "lnSigma", "ln_y") or []

            n_len = max(len(raw_inv), len(raw_tc), len(raw_tk))
            for j in range(n_len):
                tc = _finite_float(raw_tc[j] if j < len(raw_tc) else None)
                tk = _finite_float(raw_tk[j] if j < len(raw_tk) else None)
                inv = _finite_float(raw_inv[j] if j < len(raw_inv) else None)
                if tk is None and tc is not None:
                    tk = tc + 273.15
                if inv is None and tk is not None and tk > 0.0:
                    inv = 1000.0 / tk
                if inv is None or inv <= 0.0:
                    continue
                if tk is None:
                    tk = 1000.0 / inv
                if tc is None:
                    tc = tk - 273.15
                sig = _finite_float(raw_sig[j] if j < len(raw_sig) else None)
                lny = _finite_float(raw_lny[j] if j < len(raw_lny) else None)
                if lny is None and sig is not None and sig > 0.0:
                    lny = math.log(sig * tk) if is_mod else math.log(sig)
                if lny is None:
                    continue
                tc_list.append(tc)
                inv_x.append(inv)
                sig_list.append(sig if (sig is not None and sig > 0.0) else float("nan"))
                lny_list.append(lny)

        if len(inv_x) < 2:
            continue

        order = sorted(range(len(inv_x)), key=lambda i: inv_x[i])
        inv_s = [inv_x[i] for i in order]
        tc_s = [tc_list[i] for i in order]
        sig_s = [sig_list[i] for i in order]
        lny_s = [lny_list[i] for i in order]

        explicit_fit_none = any(
            (k in item and item[k] is None)
            for k in ("slope", "intercept", "ea_ev", "ea_kj_mol")
        )
        slope = _finite_float(_pick(item, "slope", "arrhenius_slope", "slope_k"))
        intercept = _finite_float(_pick(item, "intercept", "arrhenius_intercept"))
        r2_val = _finite_float(_pick(item, "r_squared", "rSquared", "r2"))
        if explicit_fit_none:
            slope = None
            intercept = None
            r2_val = None
        else:
            ols = _linear_ols(inv_s, lny_s)
            if ols is not None:
                if slope is None:
                    slope = ols[0]
                if intercept is None:
                    intercept = ols[1]
                if r2_val is None:
                    r2_val = ols[2]
            if slope is None or intercept is None:
                continue

        ea_kj = (
            None
            if explicit_fit_none
            else _finite_float(_pick(item, "ea_kj_mol", "activation_energy_kj_mol", "activationEnergyKjPerMol"))
        )
        ea_ev = (
            None
            if explicit_fit_none
            else _finite_float(_pick(item, "ea_ev", "activation_energy_ev", "activationEnergyEv"))
        )
        if not explicit_fit_none and slope is not None:
            if ea_kj is None:
                ea_kj = -slope * _GAS_R_J_MOL_K
            if ea_ev is None and ea_kj is not None:
                ea_ev = (ea_kj * 1000.0) / _FARADAY_C_MOL

        fit_y = [intercept + slope * x for x in inv_s] if (slope is not None and intercept is not None) else []
        lbl = short_label(str(_pick(item, "label", "name", "sample_id") or f"Electrolyte {idx + 1}"), 24)
        out.append(
            {
                "label": lbl,
                "tc": tc_s,
                "inv_t": inv_s,
                "sigma": sig_s,
                "ln_y": lny_s,
                "fit_y": fit_y,
                "ea_ev": ea_ev if ea_ev is not None else float("nan"),
                "ea_kj": ea_kj if ea_kj is not None else float("nan"),
                "r2": r2_val if r2_val is not None else float("nan"),
            }
        )
    return out, global_form


def _extract_multi_d_series(raw_md: Any) -> List[Tuple[str, List[float], List[float], bool]]:
    if raw_md is None:
        return []
    method_defs = (
        ("gitt", "D_GITT", ("d_gitt_cm2_s", "dGittCm2S")),
        ("pitt", "D_PITT", ("d_pitt_cm2_s", "dPittCm2S")),
        ("eis", "D_EIS", ("d_eis_cm2_s", "dEisCm2S")),
        ("cv", "D_CV", ("d_cv_cm2_s", "dCvCm2S")),
    )
    out: List[Tuple[str, List[float], List[float], bool]] = []

    if isinstance(raw_md, list):
        items = [x for x in raw_md if isinstance(x, dict)]
    elif isinstance(raw_md, dict) and isinstance(raw_md.get("series"), list):
        items = [x for x in raw_md["series"] if isinstance(x, dict)]
    else:
        items = []

    if items:
        for idx, it in enumerate(items):
            lbl = short_label(str(_pick(it, "label", "method", "name") or f"Method {idx + 1}"), 22)
            raw_e = _pick(it, "potential_v", "potentialV", "voltage_v", "e_v") or []
            raw_d = _pick(it, "d_cm2_s", "dCm2S", "diffusivity_cm2_s", "d_app_cm2_s") or []
            ex, dy = _clean_positive_y(raw_e, raw_d)
            if ex:
                scatter_only = (
                    bool(_pick(it, "scatter_only", "scatterOnly"))
                    or str(_pick(it, "plot_type", "plotType") or "").strip().lower() in ("s", "scatter")
                    or len(ex) < 2
                )
                out.append((lbl, ex, dy, scatter_only))
        return out

    if isinstance(raw_md, dict):
        shared_e = _pick(raw_md, "potential_v", "potentialV", "voltage_v")
        for key, disp_lbl, col_keys in method_defs:
            sub = raw_md.get(key) or raw_md.get(key.upper())
            if isinstance(sub, dict):
                re_v = _pick(sub, "potential_v", "potentialV", "voltage_v", "e_v") or []
                rd_v = _pick(sub, "d_cm2_s", "dCm2S", "diffusivity_cm2_s", "d_app_cm2_s", "d") or []
                ex, dy = _clean_positive_y(re_v, rd_v)
                if ex:
                    lbl = short_label(str(_pick(sub, "label") or disp_lbl), 22)
                    scatter_only = (
                        bool(_pick(sub, "scatter_only", "scatterOnly"))
                        or str(_pick(sub, "plot_type", "plotType") or "").strip().lower() in ("s", "scatter")
                        or len(ex) < 2
                    )
                    out.append((lbl, ex, dy, scatter_only))
            elif isinstance(shared_e, list):
                rd_col = _pick(raw_md, *col_keys)
                if isinstance(rd_col, list):
                    ex, dy = _clean_positive_y(shared_e, rd_col)
                    if ex:
                        out.append((disp_lbl, ex, dy, len(ex) < 2))
    return out


def has_cross_modal_payload(cross_modal: Any) -> bool:
    if not isinstance(cross_modal, dict):
        return False
    arr_s, _ = _extract_arrhenius_series(_pick(cross_modal, "conductivity_arrhenius", "conductivityArrhenius", "arrhenius"))
    if arr_s:
        return True
    return bool(_extract_multi_d_series(_pick(cross_modal, "multi_d", "multiD", "diffusivity_comparison")))


def _build_cross_modal_section(
    op: Any,
    cross_modal: Any,
    preset: OriginStylePreset,
) -> int:
    if not isinstance(cross_modal, dict):
        return 0

    arr_series, arr_form = _extract_arrhenius_series(
        _pick(cross_modal, "conductivity_arrhenius", "conductivityArrhenius", "arrhenius")
    )
    md_series = _extract_multi_d_series(_pick(cross_modal, "multi_d", "multiD", "diffusivity_comparison"))

    lw_main = f"-w {int(round(preset.line_width_pt * 1000))}"
    sym_sz = preset.symbol_size_base + 1
    built = 0

    if arr_series:
        wb_ar = op.new_book("w", lname="CrossModal_Conductivity_Arrhenius")
        wb_ar.name = "CmCondArrh"
        wks_ar = wb_ar[0]
        wks_ar.name = "CmCondArrh"
        sum_off = len(arr_series) * 5
        wks_ar.cols = sum_off + 4

        gp_ar = op.new_graph(lname="CrossModal_Arrhenius_Conductivity", template="origin")
        gp_ar.name = "G1CmArrh"
        gl_ar = gp_ar[0]

        y_lname = "ln(sigma*T)" if arr_form == "modified" else "ln(sigma)"
        y_units = "ln(S K cm^-1)" if arr_form == "modified" else "ln(S cm^-1)"
        y_axis_title = (
            r"\i(ln)(\g(s)\i(T) / S K cm\+(-1))"
            if arr_form == "modified"
            else r"\i(ln)(\g(s) / S cm\+(-1))"
        )

        all_ix: List[float] = []
        all_ly: List[float] = []
        leg_ar: List[str] = []
        p_cnt = 0

        s_lbls: List[str] = []
        s_ev: List[float] = []
        s_kj: List[float] = []
        s_r2: List[float] = []

        for slot, sr in enumerate(arr_series):
            base = slot * 5
            lbl = sr["label"]
            ea_cmt = (
                f"Ea={sr['ea_ev']:.3f} eV ({sr['ea_kj']:.2f} kJ/mol)"
                if math.isfinite(sr["ea_ev"]) and math.isfinite(sr["ea_kj"])
                else "Fit Omitted"
            )
            wks_ar.from_list(base + 0, sr["tc"], lname="Temperature", units="°C", comments=lbl, axis="N")
            wks_ar.from_list(base + 1, sr["inv_t"], lname="1000 / T", units="K^-1", comments=lbl, axis="X")
            wks_ar.from_list(base + 2, sr["sigma"], lname="Conductivity", units="S cm^-1", comments=lbl, axis="N")
            wks_ar.from_list(base + 3, sr["ln_y"], lname=y_lname, units=y_units, comments=ea_cmt, axis="Y")
            wks_ar.from_list(base + 4, sr["fit_y"], lname="Arrhenius Fit", units=y_units, comments=ea_cmt, axis="Y")

            c_hex = discrete_hex(preset, slot)
            p_pt = gl_ar.add_plot(wks_ar, coly=base + 3, colx=base + 1, type="s")
            p_cnt += 1
            p_pt.color = hex_to_ocolor(op, c_hex)
            p_pt.symbol_kind = symbol_kind_for(preset, slot)
            p_pt.symbol_size = sym_sz + 1

            r2_str = f", \\i(R)\\+(2) = {sr['r2']:.4f}" if math.isfinite(sr["r2"]) else ""
            ea_str = (
                f": \\i(E)\\-(a) = {sr['ea_ev']:.3f} eV ({sr['ea_kj']:.1f} kJ mol\\+(-1)){r2_str}"
                if math.isfinite(sr["ea_ev"])
                else r2_str
            )
            arr_item_txt = f"{lbl}{ea_str}"
            if len(sr["fit_y"]) >= 2:
                p_ln = gl_ar.add_plot(wks_ar, coly=base + 4, colx=base + 1, type="l")
                p_cnt += 1
                p_ln.color = hex_to_ocolor(op, c_hex)
                p_ln.set_cmd(lw_main)
                leg_ar.append(
                    f"\\l({p_cnt - 1})\\l({p_cnt}) {bold_wrap(arr_item_txt, preset.legend_bold)}"
                )
            else:
                leg_ar.append(f"\\l({p_cnt}) {bold_wrap(arr_item_txt, preset.legend_bold)}")
            all_ix.extend(sr["inv_t"])
            all_ly.extend(sr["ln_y"] + sr["fit_y"])

            s_lbls.append(lbl)
            s_ev.append(sr["ea_ev"])
            s_kj.append(sr["ea_kj"])
            s_r2.append(sr["r2"])

        wks_ar.from_list(sum_off + 0, s_lbls, lname="Sample", axis="N")
        wks_ar.from_list(sum_off + 1, s_ev, lname="Ea (eV)", units="eV", axis="N")
        wks_ar.from_list(sum_off + 2, s_kj, lname="Ea (kJ/mol)", units="kJ mol^-1", axis="N")
        wks_ar.from_list(sum_off + 3, s_r2, lname="R Squared", axis="N")

        ax_lo, ax_hi = nice_bounds(all_ix, pad_ratio=0.08)
        ay_lo, ay_hi = nice_bounds(all_ly, pad_ratio=0.10)
        gl_ar.rescale()
        gl_ar.set_xlim(ax_lo, ax_hi)
        gl_ar.set_ylim(ay_lo, ay_hi)
        style_2d_layer(
            gl_ar,
            preset,
            r"1000 / \i(T) (K\+(-1))",
            y_axis_title,
            x_inc=nice_tick_step(ax_hi - ax_lo, 5),
            y_inc=nice_tick_step(ay_hi - ay_lo, 5),
            adjust_layer_box=True,
        )
        ar_txt = "\r\n".join(leg_ar)
        ar_fsz = max(14, preset.legend_pt - 2)
        ar_anc = choose_open_legend_anchor(
            all_ix, all_ly, (ax_lo, ax_hi), (ay_lo, ay_hi), legend_text=ar_txt, fsize=ar_fsz, preferred="top-right"
        )
        style_borderless_legend(gl_ar, preset, ar_txt, fsize=ar_fsz, anchor=ar_anc)
        built += 1

    if md_series:
        wb_md = op.new_book("w", lname="CrossModal_MultiMethod_Diffusivity")
        wb_md.name = "CmMultiDiff"
        wks_md = wb_md[0]
        wks_md.name = "CmMultiDiff"
        wks_md.cols = len(md_series) * 2

        gp_md = op.new_graph(lname="CrossModal_Diffusivity_Comparison", template="origin")
        gp_md.name = "G2CmDiff"
        gl_md = gp_md[0]

        all_me: List[float] = []
        all_md: List[float] = []
        poly_e: List[float] = []
        poly_d: List[float] = []
        leg_md: List[str] = []

        for slot, (m_lbl, ex, dy, scatter_only) in enumerate(md_series):
            wks_md.from_list(slot * 2, ex, lname="Potential", units="V", comments=m_lbl, axis="X")
            wks_md.from_list(slot * 2 + 1, dy, lname=m_lbl, units="cm^2 s^-1", comments=m_lbl, axis="Y")
            ptype = "s" if (scatter_only or len(ex) < 2) else "y"
            p = gl_md.add_plot(wks_md, coly=slot * 2 + 1, colx=slot * 2, type=ptype)
            p.color = hex_to_ocolor(op, discrete_hex(preset, slot))
            p.symbol_kind = pulse_symbol_kind(preset, slot) if slot == 0 else symbol_kind_for(preset, slot + 1)
            p.symbol_size = sym_sz + (2 if ptype == "s" else 0)
            if ptype == "y":
                p.set_cmd(lw_main)
            rich_lbl = m_lbl.replace("D_", r"\i(D)\-(") + (")" if "D_" in m_lbl else "")
            leg_md.append(legend_entry(slot + 1, rich_lbl, preset))
            all_me.extend(ex)
            all_md.extend(dy)
            if ptype == "y":
                sx, sy = _sample_polyline(ex, dy, log_y=True, subdiv=6)
                poly_e.extend(sx)
                poly_d.extend(sy)
            else:
                poly_e.extend(ex)
                poly_d.extend(dy)

        mx_lo, mx_hi = nice_bounds(all_me, pad_ratio=0.06)
        log_d = [math.log10(v) for v in all_md if v > 0.0]
        e_lo = math.floor(min(log_d) + 1e-9) if log_d else -13
        e_hi = math.ceil(max(log_d) - 1e-9) if log_d else -8
        if e_hi <= e_lo:
            e_lo -= 1
            e_hi += 1

        gl_md.rescale()
        try:
            gl_md.axis("y").scale = "log10"
        except Exception:
            try:
                gl_md.lt_exec("layer.y.type = 2;")
            except Exception:
                pass

        md_ylim = (10.0 ** e_lo, 10.0 ** e_hi)
        gl_md.set_xlim(mx_lo, mx_hi)
        gl_md.set_ylim(*md_ylim)
        style_2d_layer(
            gl_md,
            preset,
            r"Potential, \i(E) (V)",
            r"Apparent Diffusivity, \i(D) (cm\+(2) s\+(-1))",
            x_inc=nice_tick_step(mx_hi - mx_lo, 5),
            adjust_layer_box=True,
        )
        minor_tick_mask = 5 if preset.tick_style == 1 else 10
        for lcmd in (
            "layer.y.inc = 1;",
            f"layer.y.ticks = {minor_tick_mask};",
            "layer.y.minorTicks = 8;",
        ):
            try:
                gl_md.lt_exec(lcmd)
            except Exception:
                pass

        md_txt = "\r\n".join(leg_md)
        md_fsz = max(14, preset.legend_pt - 2)
        md_anc = choose_open_legend_anchor(
            poly_e if poly_e else all_me,
            poly_d if poly_d else all_md,
            (mx_lo, mx_hi),
            md_ylim,
            log_y=True,
            legend_text=md_txt,
            fsize=md_fsz,
            preferred="bottom-left",
        )
        style_borderless_legend(gl_md, preset, md_txt, fsize=md_fsz, anchor=md_anc)
        built += 1

    return built
