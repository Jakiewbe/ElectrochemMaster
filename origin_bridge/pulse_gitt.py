"""GITT OriginPro workbook and publication-graph builder."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

from origin_styles import (
    OriginStylePreset,
    bold_wrap,
    choose_open_legend_anchor,
    discrete_hex,
    hex_to_ocolor,
    hex_to_rgb,
    legend_entry,
    nice_bounds,
    nice_tick_step,
    nice_upper,
    pulse_symbol_kind,
    short_label,
    style_2d_layer,
    style_borderless_legend,
)
from pulse_data import (
    _ION_ORIGIN_SYMBOLS,
    _clean_dli_series,
    _clean_xy,
    _contrast_fit_hex,
    _downsample_trace_extrema,
    _format_tau_eq_origin,
    _format_tau_eq_plain,
    _format_tau_slope,
    _linear_ols,
    _safe_long_suffix,
    _sample_polyline,
    _select_first_five_tau_fit,
    _split_polarity_runs,
)


def _add_tau_equation_callout(
    op: Any,
    gl: Any,
    idx: int,
    eq_rich: str,
    color_hex: str,
    target_x: float,
    target_y: float,
    label_left_x: float,
    label_y: float,
    x_bounds: Tuple[float, float],
    y_bounds: Tuple[float, float],
    font_family: str,
    fsize: int = 18,
    max_right_x: Optional[float] = None,
) -> Tuple[float, float]:
    """Add a colored bold equation label and colored leader arrow pointing to the fit segment.

    Returns `(actual_width_scale, actual_height_scale)` measured directly from OriginPro.
    """
    r, g, b = hex_to_rgb(color_hex)
    x_lo, x_hi = x_bounds
    y_lo, y_hi = y_bounds
    x_span = max(x_hi - x_lo, 1e-6)
    y_span = max(y_hi - y_lo, 1e-6)
    arr_name = f"EqArr{idx}"

    ldx = x_span * 0.34
    ldy = y_span * 0.06
    try:
        lbl = gl.add_label(eq_rich, label_left_x, label_y)
        nm = lbl.name
        for cmd in (
            f"{nm}.attach = 2;",
            f"{nm}.fsize = {int(fsize)};",
            f"{nm}.font = font({font_family});",
            f"{nm}.color = color({r}, {g}, {b});",
            f"{nm}.background = 0;",
        ):
            gl.lt_exec(cmd)
        gl.lt_exec(f"double _eqdx = {nm}.dx; double _eqdy = {nm}.dy;")
        measured_dx = op.lt_float("_eqdx")
        measured_dy = op.lt_float("_eqdy")
        if math.isfinite(measured_dx) and measured_dx > 0:
            ldx = measured_dx
        if math.isfinite(measured_dy) and measured_dy > 0:
            ldy = measured_dy

        right_cap = max_right_x if max_right_x is not None else (x_hi - 0.025 * x_span)
        clamped_left = min(label_left_x, right_cap - ldx)
        clamped_left = max(x_lo + 0.03 * x_span, clamped_left)
        clamped_y = min(max(label_y, y_lo + 0.06 * y_span), y_hi - 0.05 * y_span)
        gl.lt_exec(f"{nm}.x = {clamped_left + ldx * 0.5:.12g};")
        gl.lt_exec(f"{nm}.y = {clamped_y:.12g};")

        # Arrow from strictly outside the equation box straight to fit midpoint
        # Note: in OriginPro 2024+, arrowEndShape=1 is None (plain line) and arrowEndShape=2 is filled solid triangle
        gap_x = 0.015 * x_span
        min_edge_gap = 0.004 * x_span
        arr_y1 = clamped_y
        if clamped_left >= target_x:
            outer_edge = clamped_left - min_edge_gap
            arr_x1 = max(target_x, min(outer_edge, max(target_x + 0.025 * x_span, clamped_left - gap_x)))
        elif clamped_left + ldx <= target_x:
            outer_edge = clamped_left + ldx + min_edge_gap
            arr_x1 = min(target_x, max(outer_edge, min(target_x - 0.025 * x_span, clamped_left + ldx + gap_x)))
        else:
            # Label box horizontally spans target_x: anchor from top/bottom edge if vertically separated,
            # otherwise anchor strictly outside the nearer horizontal edge
            min_v_gap = 0.5 * ldy + 0.012 * y_span
            if abs(clamped_y - target_y) > min_v_gap:
                arr_x1 = target_x
                arr_y1 = clamped_y - min_v_gap if clamped_y > target_y else clamped_y + min_v_gap
            elif (target_x - clamped_left) <= (clamped_left + ldx - target_x):
                arr_x1 = clamped_left - gap_x
            else:
                arr_x1 = clamped_left + ldx + gap_x
        if math.hypot((arr_x1 - target_x) / x_span, (arr_y1 - target_y) / y_span) > 1e-6:
            for cmd in (
                f"draw -n {arr_name} -l {{{arr_x1:.12g}, {arr_y1:.12g}, {target_x:.12g}, {target_y:.12g}}};",
                f"{arr_name}.attach = 2;",
                f"{arr_name}.color = color({r}, {g}, {b});",
                f"{arr_name}.lineWidth = 1.6;",
                f"{arr_name}.arrowBeginShape = 1;",
                f"{arr_name}.arrowEndShape = 2;",
                f"{arr_name}.arrowEndWidth = 7;",
                f"{arr_name}.arrowEndLength = 11;",
            ):
                gl.lt_exec(cmd)
    except Exception:
        pass
    return ldx, ldy



def _build_gitt_section(
    op: Any,
    gitt_samples: List[Dict[str, Any]],
    preset: OriginStylePreset,
    reverse_dli_y: bool = True,
) -> None:
    if not gitt_samples:
        return

    labels = [
        short_label(s.get("label") or s.get("file_name") or f"GITT{k+1}", 28)
        for k, s in enumerate(gitt_samples)
    ]
    lw_cmd = f"-w {int(round(preset.line_width_pt * 1000))}"
    lw_trace = f"-w {int(round(max(1.5, preset.line_width_pt * 0.82) * 1000))}"
    sym_size_main = 11 if preset.key == "classic_heavy" else (preset.symbol_size_base + 1)

    # -------------------------------------------------------------------------
    # 1. Full GITT Time-Voltage Trace (`GittTraceData` + `G1GittTrace`)
    # -------------------------------------------------------------------------
    trace_series: List[Tuple[int, str, List[float], List[float]]] = []
    for k, s in enumerate(gitt_samples):
        tx, ty = _clean_xy(s.get("time_min") or [], s.get("voltage_v") or [])
        if tx:
            tx, ty = _downsample_trace_extrema(tx, ty, max_points=10000)
            trace_series.append((k, labels[k], tx, ty))

    if trace_series:
        wb_tr = op.new_book("w", lname="GITT_Full_Trace_Data")
        wb_tr.name = "GittTraceData"
        wks_tr = wb_tr[0]
        wks_tr.name = "TimeVoltage"
        wks_tr.cols = len(trace_series) * 2

        gp_tr = op.new_graph(lname="GITT_Full_Trace", template="origin")
        gp_tr.name = "G1GittTrace"
        gl_tr = gp_tr[0]

        all_tx: List[float] = []
        all_ty: List[float] = []
        leg_lines: List[str] = []

        for slot, (orig_k, lbl, tx, ty) in enumerate(trace_series):
            wks_tr.from_list(slot * 2, tx, lname="Time", units="min", comments=lbl, axis="X")
            wks_tr.from_list(slot * 2 + 1, ty, lname=lbl, units="V", comments=lbl, axis="Y")
            p = gl_tr.add_plot(wks_tr, coly=slot * 2 + 1, colx=slot * 2, type="l")
            p.color = hex_to_ocolor(op, discrete_hex(preset, orig_k))
            p.set_cmd(lw_trace)
            leg_lines.append(legend_entry(slot + 1, lbl, preset))
            all_tx.extend(tx)
            all_ty.extend(ty)

        x_hi = nice_upper(max(all_tx) * 1.03, 100.0)
        y_lo, y_hi = nice_bounds(all_ty, pad_ratio=0.06)
        gl_tr.rescale()
        gl_tr.set_xlim(0.0, x_hi)
        gl_tr.set_ylim(y_lo, y_hi)
        style_2d_layer(
            gl_tr,
            preset,
            "Time (min)",
            "Voltage (V)",
            x_inc=nice_tick_step(x_hi, 5),
            y_inc=nice_tick_step(y_hi - y_lo, 5),
            adjust_layer_box=True,
        )
        tr_leg_text = "\r\n".join(leg_lines)
        tr_leg_fsize = max(14, preset.legend_pt - (2 if len(trace_series) > 4 else 0))
        tr_anchor = choose_open_legend_anchor(
            all_tx,
            all_ty,
            (0.0, x_hi),
            (y_lo, y_hi),
            legend_text=tr_leg_text,
            fsize=tr_leg_fsize,
            preferred="top-right",
        )
        style_borderless_legend(
            gl_tr,
            preset,
            tr_leg_text,
            fsize=tr_leg_fsize,
            anchor=tr_anchor,
        )

    # -------------------------------------------------------------------------
    # 2. Median Voltage (or Capacity/SOC) vs D_app (`GittDliData` + `G2GittDli`)
    #    Respects UI `reverse_dli_y` direction (default True = bottom-high 10^-10 -> top-low 10^-15).
    #    Splits charge vs discharge branches per sample when bidirectional so curves do not cross-connect.
    # -------------------------------------------------------------------------
    x_axis_mode = next(
        (str(s.get("x_axis_mode")).strip().lower() for s in gitt_samples if s.get("x_axis_mode")),
        "voltage",
    )
    if x_axis_mode not in ("voltage", "specific_capacity", "soc", "progress"):
        x_axis_mode = "voltage"

    explicit_x_label = next(
        (str(s.get("x_axis_label")).strip() for s in gitt_samples if str(s.get("x_axis_label") or "").strip()),
        "",
    )
    if explicit_x_label:
        x_axis_label = explicit_x_label
    elif x_axis_mode == "specific_capacity":
        x_axis_label = r"Specific Capacity (mAh g\+(-1))"
    elif x_axis_mode == "soc":
        x_axis_label = "SOC (%)"
    elif x_axis_mode == "progress":
        x_axis_label = "Half-Cycle Progress (%)"
    else:
        x_axis_label = "Voltage (V)"

    y_scale = next(
        (str(s.get("y_scale")).strip().lower() for s in gitt_samples if s.get("y_scale")),
        "log10",
    )
    if y_scale not in ("log10", "linear"):
        y_scale = "log10"
    y_metric_mode = next(
        (str(s.get("y_metric_mode")).strip().lower() for s in gitt_samples if s.get("y_metric_mode")),
        "d_app",
    )

    explicit_y_labels = [
        str(s.get("y_axis_label")).strip()
        for s in gitt_samples
        if str(s.get("y_axis_label") or "").strip()
    ]
    explicit_ions = [
        str(s.get("mobile_ion")).strip()
        for s in gitt_samples
        if str(s.get("mobile_ion") or "").strip()
    ]
    if y_metric_mode == "overpotential":
        y_axis_label = explicit_y_labels[0] if explicit_y_labels else r"Overpotential \g(h) (mV)"
        wks_y_lname, wks_y_units = "Overpotential", "mV"
    elif y_metric_mode == "apparent_r":
        y_axis_label = explicit_y_labels[0] if explicit_y_labels else r"Apparent Pulse R (\g(W))"
        wks_y_lname, wks_y_units = "Apparent Pulse R", "Ω"
    elif y_scale == "linear":
        y_axis_label = explicit_y_labels[0] if explicit_y_labels else "Value"
        wks_y_lname, wks_y_units = None, ""
    else:
        wks_y_lname, wks_y_units = None, "cm^2 s^-1"
        if len(set(explicit_y_labels)) > 1 or len(set(explicit_ions)) > 1:
            y_axis_label = r"\i(D)\-(app) (cm\+(2) s\+(-1))"
        elif explicit_y_labels:
            y_axis_label = explicit_y_labels[0]
        elif explicit_ions and explicit_ions[0] in _ION_ORIGIN_SYMBOLS:
            y_axis_label = f"{_ION_ORIGIN_SYMBOLS[explicit_ions[0]]} (cm\\+(2) s\\+(-1))"
        else:
            y_axis_label = r"\i(D)\-(Li\+(+)) (cm\+(2) s\+(-1))"

    if x_axis_mode == "specific_capacity":
        wks_x_lname, wks_x_units = "Specific Capacity", "mAh/g"
    elif x_axis_mode == "soc":
        wks_x_lname, wks_x_units = "SOC", "%"
    elif x_axis_mode == "progress":
        wks_x_lname, wks_x_units = "Half-Cycle Progress", "%"
    else:
        wks_x_lname, wks_x_units = "Median Voltage", "V"

    # (orig_k, lbl, col_vx, col_dy, sym_kind, finite_runs)
    dli_series: List[Tuple[int, str, List[float], List[float], int, List[Tuple[List[float], List[float]]]]] = []
    all_polarities: List[str] = []
    for k, s in enumerate(gitt_samples):
        raw_x_vals = s["d_li_x_values"] if s.get("d_li_x_values") is not None else (s.get("median_voltage_v") or [])
        vx, dy, pol = _clean_dli_series(
            raw_x_vals,
            s.get("d_li_cm2_s") or [],
            s.get("d_li_polarity"),
            require_positive_y=(y_scale != "linear"),
        )
        if not vx:
            continue
        all_polarities.extend(pol)
        has_chg = any(p == "charge" for p in pol)
        has_dchg = any(p == "discharge" for p in pol)
        if has_chg and has_dchg:
            vx_c, dy_c, runs_c = _split_polarity_runs(vx, dy, pol, "charge")
            vx_d, dy_d, runs_d = _split_polarity_runs(vx, dy, pol, "discharge")
            if runs_c:
                dli_series.append((k, f"{labels[k]} (Chg)", vx_c, dy_c, 2, runs_c))
            if runs_d:
                dli_series.append((k, f"{labels[k]} (DChg)", vx_d, dy_d, pulse_symbol_kind(preset, k), runs_d))
        else:
            dli_series.append((k, labels[k], vx, dy, pulse_symbol_kind(preset, k), [(vx, dy)]))

    if dli_series:
        wb_dli = op.new_book("w", lname="GITT_MedianV_DLi_Data")
        wb_dli.name = "GittDliData"
        wks_dli = wb_dli[0]
        wks_dli.name = "MedianV_DLi"
        wks_dli.cols = len(dli_series) * 2

        gp_dli = op.new_graph(lname="GITT_MedianV_DLi", template="origin")
        gp_dli.name = "G2GittDli"
        gl_dli = gp_dli[0]

        all_vx: List[float] = []
        all_dy: List[float] = []
        leg_dli: List[str] = []

        for slot, (orig_k, lbl, vx, dy, sym_kind, runs) in enumerate(dli_series):
            wks_dli.from_list(slot * 2, vx, lname=wks_x_lname, units=wks_x_units, comments=lbl, axis="X")
            wks_dli.from_list(
                slot * 2 + 1,
                dy,
                lname=wks_y_lname or lbl,
                units=wks_y_units,
                comments=lbl,
                axis="Y",
            )
            p = gl_dli.add_plot(wks_dli, coly=slot * 2 + 1, colx=slot * 2, type="y")
            p.color = hex_to_ocolor(op, discrete_hex(preset, orig_k))
            p.symbol_kind = sym_kind
            p.symbol_size = sym_size_main
            p.set_cmd(lw_cmd)
            leg_dli.append(legend_entry(slot + 1, lbl, preset))
            for rx, ry in runs:
                all_vx.extend(rx)
                all_dy.extend(ry)

        v_lo, v_hi = nice_bounds(all_vx, pad_ratio=0.05)
        charge_only = len(all_polarities) > 0 and all(p == "charge" for p in all_polarities)
        has_both_polarities = any(p == "charge" for p in all_polarities) and any(p == "discharge" for p in all_polarities)
        reverse_x = (
            x_axis_mode == "voltage"
            and not charge_only
            and not has_both_polarities
            and min(all_vx) >= 1.2
        )
        dli_xlim = (v_hi, v_lo) if reverse_x else (v_lo, v_hi)

        if y_scale == "linear":
            y_lo, y_hi = nice_bounds(all_dy, pad_ratio=0.10)
            if all_dy and min(all_dy) >= 0.0:
                y_lo = max(0.0, y_lo)
            if y_hi <= y_lo:
                y_hi = y_lo + 1.0
            dli_ylim = (y_lo, y_hi)
            gl_dli.rescale()
            gl_dli.set_xlim(*dli_xlim)
            gl_dli.set_ylim(*dli_ylim)
            style_2d_layer(
                gl_dli,
                preset,
                x_axis_label,
                y_axis_label,
                x_inc=nice_tick_step(abs(v_hi - v_lo), 5),
                y_inc=nice_tick_step(y_hi - y_lo, 5),
                adjust_layer_box=True,
            )
            poly_vx: List[float] = []
            poly_dy: List[float] = []
            for _, _, _, _, _, runs in dli_series:
                for rx, ry in runs:
                    sx, sy = _sample_polyline(rx, ry, log_y=False, subdiv=8)
                    poly_vx.extend(sx)
                    poly_dy.extend(sy)
            dli_leg_text = "\r\n".join(leg_dli)
            dli_leg_fsize = max(14, preset.legend_pt - (3 if len(dli_series) > 4 else 2))
            leg_anchor = choose_open_legend_anchor(
                poly_vx,
                poly_dy,
                dli_xlim,
                dli_ylim,
                log_y=False,
                legend_text=dli_leg_text,
                fsize=dli_leg_fsize,
                preferred="top-right",
            )
        else:
            log_vals = [math.log10(v) for v in all_dy]
            e_lo = math.floor(min(log_vals) + 1e-9)
            e_hi = math.ceil(max(log_vals) - 1e-9)
            if e_hi <= e_lo:
                e_lo -= 1
                e_hi += 1

            gl_dli.rescale()
            try:
                gl_dli.axis("y").scale = "log10"
            except Exception:
                try:
                    gl_dli.lt_exec("layer.y.type = 2;")
                except Exception:
                    pass

            dli_ylim = (10.0 ** e_hi, 10.0 ** e_lo) if reverse_dli_y else (10.0 ** e_lo, 10.0 ** e_hi)
            gl_dli.set_xlim(*dli_xlim)
            gl_dli.set_ylim(*dli_ylim)

            style_2d_layer(
                gl_dli,
                preset,
                x_axis_label,
                y_axis_label,
                x_inc=nice_tick_step(abs(v_hi - v_lo), 5),
                adjust_layer_box=True,
            )
            minor_tick_mask = 5 if preset.tick_style == 1 else 10
            for lcmd in (
                f"layer.y.inc = {-1 if reverse_dli_y else 1};",
                f"layer.y.ticks = {minor_tick_mask};",
                "layer.y.minorTicks = 8;",
            ):
                try:
                    gl_dli.lt_exec(lcmd)
                except Exception:
                    pass
            poly_vx = []
            poly_dy = []
            for _, _, _, _, _, runs in dli_series:
                for rx, ry in runs:
                    sx, sy = _sample_polyline(rx, ry, log_y=True, subdiv=8)
                    poly_vx.extend(sx)
                    poly_dy.extend(sy)
            dli_leg_text = "\r\n".join(leg_dli)
            dli_leg_fsize = max(14, preset.legend_pt - (3 if len(dli_series) > 4 else 2))
            leg_anchor = choose_open_legend_anchor(
                poly_vx,
                poly_dy,
                dli_xlim,
                dli_ylim,
                log_y=True,
                legend_text=dli_leg_text,
                fsize=dli_leg_fsize,
                preferred="top-right" if reverse_dli_y else "bottom-left",
            )
        style_borderless_legend(
            gl_dli,
            preset,
            dli_leg_text,
            fsize=dli_leg_fsize,
            anchor=leg_anchor,
        )

    # -------------------------------------------------------------------------
    # 3. Per-Sample Independent Single-Pulse Anatomy (`GittPulseData` + `G3Pulse1..N`)
    #    Time shifted relative to Pre-rest start (0 ~ T_total min, full 3-segment view).
    # -------------------------------------------------------------------------
    pulse_entries: List[Tuple[int, str, Dict[str, Any], List[float], List[float]]] = []
    for k, s in enumerate(gitt_samples):
        pr = s.get("pulse_response") or {}
        raw_t = (
            list(pr.get("pre_rest_time_min") or [])
            + list(pr.get("pulse_time_min") or [])
            + list(pr.get("post_rest_time_min") or [])
        )
        raw_v = (
            list(pr.get("pre_rest_voltage_v") or [])
            + list(pr.get("pulse_voltage_v") or [])
            + list(pr.get("post_rest_voltage_v") or [])
        )
        cx, cy = _clean_xy(raw_t, raw_v)
        if not cx:
            continue
        t_base = cx[0]
        rel_x = [t - t_base for t in cx]
        rel_x, cy = _downsample_trace_extrema(rel_x, cy, max_points=1500)
        pulse_entries.append((k, labels[k], s, rel_x, cy))

    if pulse_entries:
        wb_p = op.new_book("w", lname="GITT_Single_Pulse_Data")
        wb_p.name = "GittPulseData"
        wks_p = wb_p[0]
        wks_p.name = "SinglePulse"
        wks_p.cols = len(pulse_entries) * 2

        for slot, (orig_k, lbl, s, rel_x, cy) in enumerate(pulse_entries):
            wks_p.from_list(slot * 2, rel_x, lname="Time", units="min", comments=f"{lbl} (Pre-rest=0)", axis="X")
            wks_p.from_list(slot * 2 + 1, cy, lname=lbl, units="V", comments=lbl, axis="Y")

            safe_lbl = _safe_long_suffix(lbl)
            gp_p = op.new_graph(lname=f"GITT_Pulse_{safe_lbl}", template="origin")
            gp_p.name = f"G3Pulse{slot + 1}"
            gl_p = gp_p[0]

            plot_type = "y" if len(rel_x) <= 220 else "l"
            p = gl_p.add_plot(wks_p, coly=slot * 2 + 1, colx=slot * 2, type=plot_type)
            p.color = hex_to_ocolor(op, discrete_hex(preset, orig_k))
            p.set_cmd(f"-w {int(round((preset.line_width_pt + 0.3) * 1000))}")
            if plot_type == "y":
                p.symbol_kind = pulse_symbol_kind(preset, orig_k)
                p.symbol_size = max(5, sym_size_main - (4 if len(rel_x) > 80 else 2))

            x_min_rel = min(rel_x)
            x_max_rel = max(rel_x)
            x_span = max(x_max_rel - x_min_rel, 1.0)
            x_inc = nice_tick_step(x_span, 5)
            snap = max(x_inc * 0.1, 1e-3)
            pad_left = round(max(x_span * 0.04, snap * 2.0) / snap) * snap
            pad_right = max(x_span * 0.042, snap * 2.0)
            px_lo = math.floor((x_min_rel - pad_left + 1e-9) / snap) * snap
            px_hi = math.ceil((x_max_rel + pad_right - 1e-9) / snap) * snap
            py_lo, py_hi = nice_bounds(cy, pad_ratio=0.12)
            gl_p.rescale()
            gl_p.set_xlim(px_lo, px_hi)
            gl_p.set_ylim(py_lo, py_hi)
            style_2d_layer(
                gl_p,
                preset,
                "Time (min)",
                "Voltage (V)",
                x_inc=x_inc,
                y_inc=nice_tick_step(py_hi - py_lo, 5),
                adjust_layer_box=True,
            )
            note_lines: List[str] = [legend_entry(1, lbl, preset)]
            d_es = s.get("pulse_delta_es_v")
            d_et = s.get("pulse_delta_et_v")
            meta_parts: List[str] = []
            if s.get("pulse_order") is not None:
                meta_parts.append(f"Pulse #{s['pulse_order']}")
            if isinstance(d_es, (int, float)) and math.isfinite(d_es):
                meta_parts.append(f"\\g(D)E\\-(s) = {abs(d_es)*1000:.1f} mV")
            if meta_parts:
                note_lines.append(bold_wrap(", ".join(meta_parts), preset.legend_bold))
            if isinstance(d_et, (int, float)) and math.isfinite(d_et):
                note_lines.append(bold_wrap(f"\\g(D)E\\-(\\g(t)) = {abs(d_et)*1000:.1f} mV", preset.legend_bold))
            is_charge_pulse = isinstance(d_et, (int, float)) and math.isfinite(d_et) and d_et > 0
            p_leg_text = "\r\n".join(note_lines)
            p_leg_fsize = max(13, preset.legend_pt - 6)
            poly_px, poly_py = _sample_polyline(rel_x, cy, log_y=False, subdiv=8)
            anchor = choose_open_legend_anchor(
                poly_px,
                poly_py,
                (px_lo, px_hi),
                (py_lo, py_hi),
                legend_text=p_leg_text,
                fsize=p_leg_fsize,
                preferred="top-right" if is_charge_pulse else "bottom-right",
            )
            style_borderless_legend(
                gl_p,
                preset,
                p_leg_text,
                fsize=p_leg_fsize,
                anchor=anchor,
            )

    # -------------------------------------------------------------------------
    # 4. E vs sqrt(tau) + First-5-Point Linear Fit with Equation & Arrow Callout
    #    (`GittTauData` 4 cols/sample + per-sample `G4Tau1..N` + combined `G4TauAll`)
    # -------------------------------------------------------------------------
    tau_series: List[
        Tuple[
            int,
            str,
            List[float],
            List[float],
            List[float],
            List[float],
            Optional[float],
            str,
            Optional[float],
            Optional[float],
            bool,
        ]
    ] = []
    for k, s in enumerate(gitt_samples):
        tx, ty = _clean_xy(s.get("tau_sqrt_s") or [], s.get("tau_voltage_v") or [])
        if not tx:
            continue
        pairs = sorted(zip(tx, ty), key=lambda item: item[0])
        tx_s = [p[0] for p in pairs]
        ty_s = [p[1] for p in pairs]

        auto_fit = _select_first_five_tau_fit(tx_s, ty_s)
        raw_fx, raw_fy = _clean_xy(s.get("tau_fit_sqrt_s") or [], s.get("tau_fit_voltage_v") or [])
        fit_tx: List[float] = []
        fit_ty: List[float] = []
        fit_r2: Optional[float] = None
        fit_slope: Optional[float] = None
        fit_intercept: Optional[float] = None
        is_manual = bool(s.get("tau_fit_is_manual"))
        raw_win = s.get("tau_fit_window_label")
        win_lbl = (
            str(raw_win).strip().replace("\u2013", "-").replace("\u2014", "-")
            if raw_win
            else ""
        )

        use_incoming = False
        if len(raw_fx) >= 2:
            fpairs = sorted(zip(raw_fx, raw_fy), key=lambda item: item[0])
            in_fx = [p[0] for p in fpairs]
            in_fy = [p[1] for p in fpairs]
            matches_first_five = (
                auto_fit is None
                or (
                    len(in_fx) == len(auto_fit[0])
                    and abs(in_fx[0] - auto_fit[0][0]) <= 1e-4
                    and abs(in_fx[-1] - auto_fit[0][-1]) <= 1e-4
                )
            )
            if is_manual or matches_first_five:
                use_incoming = True
                fit_tx = in_fx
                fit_ty = in_fy
                raw_slope = s.get("tau_fit_slope")
                raw_intercept = s.get("tau_fit_intercept")
                if isinstance(raw_slope, (int, float)) and math.isfinite(float(raw_slope)):
                    fit_slope = float(raw_slope)
                if isinstance(raw_intercept, (int, float)) and math.isfinite(float(raw_intercept)):
                    fit_intercept = float(raw_intercept)
                if fit_slope is None or fit_intercept is None:
                    dx_fit = fit_tx[-1] - fit_tx[0]
                    if dx_fit > 1e-12:
                        calc_slope = (fit_ty[-1] - fit_ty[0]) / dx_fit
                        calc_intercept = fit_ty[0] - calc_slope * fit_tx[0]
                        fit_slope = calc_slope if fit_slope is None else fit_slope
                        fit_intercept = calc_intercept if fit_intercept is None else fit_intercept
                raw_r2 = s.get("tau_fit_r2")
                if isinstance(raw_r2, (int, float)) and math.isfinite(float(raw_r2)):
                    fit_r2 = float(raw_r2)
                else:
                    sub_pts = [
                        (x, y)
                        for x, y in zip(tx_s, ty_s)
                        if fit_tx[0] - 1e-5 <= x <= fit_tx[-1] + 1e-5
                    ]
                    sub_ols = (
                        _linear_ols([p[0] for p in sub_pts], [p[1] for p in sub_pts])
                        if len(sub_pts) >= 2
                        else _linear_ols(fit_tx, fit_ty)
                    )
                    if sub_ols is not None:
                        fit_r2 = sub_ols[2]
                if not win_lbl:
                    win_lbl = f"{int(round(fit_tx[0] ** 2))}-{int(round(fit_tx[-1] ** 2))} s"

        if not use_incoming and auto_fit is not None:
            fit_tx, fit_ty, fit_r2, win_lbl, fit_slope, fit_intercept = auto_fit
            is_manual = False

        tau_series.append(
            (k, labels[k], tx_s, ty_s, fit_tx, fit_ty, fit_r2, win_lbl, fit_slope, fit_intercept, is_manual)
        )

    if tau_series:
        wb_tau = op.new_book("w", lname="GITT_SqrtTau_Data")
        wb_tau.name = "GittTauData"
        wks_tau = wb_tau[0]
        wks_tau.name = "SqrtTauVoltage"
        wks_tau.cols = len(tau_series) * 4

        for slot, (
            orig_k,
            lbl,
            tx,
            ty,
            fit_tx,
            fit_ty,
            fit_r2,
            win_lbl,
            fit_slope,
            fit_intercept,
            is_manual,
        ) in enumerate(tau_series):
            has_eq = (
                fit_slope is not None
                and fit_intercept is not None
                and math.isfinite(fit_slope)
                and math.isfinite(fit_intercept)
            )
            if has_eq:
                eq_plain = _format_tau_eq_plain(fit_slope, fit_intercept)
                r2_part = f", R²={fit_r2:.4f}" if fit_r2 is not None else ""
                fit_comment = (
                    f"{eq_plain} | Slope={_format_tau_slope(fit_slope)}, "
                    f"Intercept={(0.0 if fit_intercept == 0.0 else fit_intercept):.5f}{r2_part}"
                )
            elif fit_r2 is not None:
                fit_comment = f"{lbl} Linear Fit (R²={fit_r2:.4f})"
            else:
                fit_comment = f"{lbl} Linear Fit"

            fit_src_comment = (
                f"{lbl} Manual ({len(fit_tx)} pts)" if is_manual else f"{lbl} First {len(fit_tx)} pts"
            )
            wks_tau.from_list(slot * 4 + 0, tx, lname="τ^(1/2)", units="s^(1/2)", comments=lbl, axis="X")
            wks_tau.from_list(slot * 4 + 1, ty, lname=lbl, units="V", comments=f"{lbl} Raw", axis="Y")
            wks_tau.from_list(slot * 4 + 2, fit_tx, lname="τ_fit^(1/2)", units="s^(1/2)", comments=fit_src_comment, axis="X")
            wks_tau.from_list(slot * 4 + 3, fit_ty, lname=f"{lbl}_Fit", units="V", comments=fit_comment, axis="Y")

            safe_lbl = _safe_long_suffix(lbl)
            gp_tau = op.new_graph(lname=f"GITT_SqrtTau_{safe_lbl}", template="origin")
            gp_tau.name = f"G4Tau{slot + 1}"
            gl_tau = gp_tau[0]

            sample_hex = discrete_hex(preset, orig_k)
            sample_color = hex_to_ocolor(op, sample_hex)
            p_raw = gl_tau.add_plot(wks_tau, coly=slot * 4 + 1, colx=slot * 4 + 0, type="s")
            p_raw.color = sample_color
            p_raw.symbol_kind = 20 if preset.key == "classic_heavy" else pulse_symbol_kind(preset, orig_k)
            p_raw.symbol_size = max(8, sym_size_main - (1 if len(tx) > 80 else 0))

            leg_tau = [legend_entry(1, lbl, preset)]
            if len(fit_tx) >= 2 and len(fit_ty) >= 2:
                p_fit = gl_tau.add_plot(wks_tau, coly=slot * 4 + 3, colx=slot * 4 + 2, type="l")
                p_fit.color = sample_color
                p_fit.set_cmd(f"-w {int(round(preset.line_width_pt * 1000))}")
                fit_desc_parts = [f"Manual ({len(fit_tx)} pts)" if is_manual else f"First {len(fit_tx)} pts"]
                if win_lbl:
                    fit_desc_parts.append(win_lbl)
                if fit_r2 is not None:
                    fit_desc_parts.append(f"R\\+(2) = {fit_r2:.4f}")
                leg_tau.append(legend_entry(2, f"Linear Fit ({', '.join(fit_desc_parts)})", preset))

            all_tau_y = ty + fit_ty
            x_hi = nice_upper(max(tx) * 1.06, 10.0)
            y_lo, y_hi = nice_bounds(all_tau_y, pad_ratio=0.14)
            y_span_raw = max(max(all_tau_y) - min(all_tau_y), 1e-4)
            y_step_tau = nice_tick_step(y_hi - y_lo, 5)
            while y_hi - max(all_tau_y) < y_span_raw * 0.42:
                y_hi = round(y_hi + y_step_tau, 6)
            gl_tau.rescale()
            gl_tau.set_xlim(0.0, x_hi)
            gl_tau.set_ylim(y_lo, y_hi)
            style_2d_layer(
                gl_tau,
                preset,
                "\\g(t)\\+(1/2) (s\\+(1/2))",
                "Voltage (V)",
                x_inc=nice_tick_step(x_hi, 5),
                y_inc=nice_tick_step(y_hi - y_lo, 5),
                adjust_layer_box=True,
            )
            tau_xs = list(tx) + list(fit_tx)
            tau_ys = list(ty) + list(fit_ty)
            tau_leg_text = "\r\n".join(leg_tau)
            tau_leg_fsize = max(13, preset.legend_pt - (4 if len(lbl) > 20 else 1))
            tau_anchor = choose_open_legend_anchor(
                tau_xs,
                tau_ys,
                (0.0, x_hi),
                (y_lo, y_hi),
                legend_text=tau_leg_text,
                fsize=tau_leg_fsize,
                preferred="top-left" if (fit_slope or 0.0) > 0 else "top-right",
            )
            style_borderless_legend(
                gl_tau,
                preset,
                tau_leg_text,
                fsize=tau_leg_fsize,
                anchor=tau_anchor,
            )

            if has_eq and len(fit_tx) >= 2 and len(fit_ty) >= 2:
                y_span = max(y_hi - y_lo, 1e-6)
                mid_x = 0.5 * (fit_tx[0] + fit_tx[-1])
                mid_y = 0.5 * (fit_ty[0] + fit_ty[-1])
                eq_left_x = max(fit_tx[-1] + 0.08 * x_hi, 0.25 * x_hi)
                # Keep clear of top-right legend (top ~25% of plot) and low flat plateau
                if tau_anchor.startswith("top"):
                    eq_y = min(max(mid_y + 0.06 * y_span, y_lo + 0.45 * y_span), y_hi - 0.30 * y_span)
                else:
                    eq_y = min(max(mid_y + 0.10 * y_span, y_lo + 0.55 * y_span), y_hi - 0.14 * y_span)
                _add_tau_equation_callout(
                    op=op,
                    gl=gl_tau,
                    idx=1,
                    eq_rich=_format_tau_eq_origin(fit_slope, fit_intercept, bold=True),
                    color_hex=sample_hex,
                    target_x=mid_x,
                    target_y=mid_y,
                    label_left_x=eq_left_x,
                    label_y=eq_y,
                    x_bounds=(0.0, x_hi),
                    y_bounds=(y_lo, y_hi),
                    font_family=preset.font_family,
                    fsize=18,
                )

        # Combined reference-style comparison graph (`G4TauAll`) when >= 2 GITT samples exist
        if len(tau_series) >= 2:
            gp_all = op.new_graph(lname="GITT_SqrtTau_Compare", template="origin")
            gp_all.name = "G4TauAll"
            gl_all = gp_all[0]

            all_x_comb: List[float] = []
            all_y_comb: List[float] = []
            leg_comb: List[str] = []
            callout_specs: List[Tuple[float, float, str, str, float, float, float, float]] = []
            plot_idx = 0

            for slot, (
                orig_k,
                lbl,
                tx,
                ty,
                fit_tx,
                fit_ty,
                _fit_r2,
                _win_lbl,
                fit_slope,
                fit_intercept,
                _is_manual,
            ) in enumerate(tau_series):
                sample_hex = discrete_hex(preset, orig_k)
                sample_color = hex_to_ocolor(op, sample_hex)
                p_raw = gl_all.add_plot(wks_tau, coly=slot * 4 + 1, colx=slot * 4 + 0, type="s")
                plot_idx += 1
                p_raw.color = sample_color
                p_raw.symbol_kind = 20 if preset.key == "classic_heavy" else pulse_symbol_kind(preset, orig_k)
                p_raw.symbol_size = max(8, sym_size_main - (1 if len(tx) > 80 else 0))
                leg_comb.append(legend_entry(plot_idx, lbl, preset))
                all_x_comb.extend(tx)
                all_y_comb.extend(ty)

                if (
                    len(fit_tx) >= 2
                    and len(fit_ty) >= 2
                    and fit_slope is not None
                    and fit_intercept is not None
                    and math.isfinite(fit_slope)
                    and math.isfinite(fit_intercept)
                ):
                    p_fit = gl_all.add_plot(wks_tau, coly=slot * 4 + 3, colx=slot * 4 + 2, type="l")
                    plot_idx += 1
                    p_fit.color = sample_color
                    p_fit.set_cmd(f"-w {int(round(preset.line_width_pt * 1000))}")
                    all_x_comb.extend(fit_tx)
                    all_y_comb.extend(fit_ty)
                    mid_x = 0.5 * (fit_tx[0] + fit_tx[-1])
                    mid_y = 0.5 * (fit_ty[0] + fit_ty[-1])
                    callout_specs.append((
                        mid_y,
                        mid_x,
                        sample_hex,
                        _format_tau_eq_origin(fit_slope, fit_intercept, bold=True),
                        fit_tx[0],
                        fit_tx[-1],
                        fit_slope,
                        fit_intercept,
                    ))

            x_hi_all = nice_upper(max(all_x_comb) * 1.06, 10.0)
            y_lo_all, y_hi_all = nice_bounds(all_y_comb, pad_ratio=0.10)
            y_span_all = max(y_hi_all - y_lo_all, 1e-4)
            y_step_all = nice_tick_step(y_span_all, 5)
            if y_hi_all - max(all_y_comb) < y_span_all * 0.14:
                y_hi_all = round(y_hi_all + y_step_all, 6)
            y_span_all = max(y_hi_all - y_lo_all, 1e-4)

            gl_all.rescale()
            gl_all.set_xlim(0.0, x_hi_all)
            gl_all.set_ylim(y_lo_all, y_hi_all)
            style_2d_layer(
                gl_all,
                preset,
                "\\g(t)\\+(1/2) (s\\+(1/2))",
                "Voltage (V)",
                x_inc=nice_tick_step(x_hi_all, 5),
                y_inc=nice_tick_step(y_span_all, 5),
                adjust_layer_box=True,
            )
            comb_leg_text = "\r\n".join(leg_comb)
            comb_leg_fsize = max(13, preset.legend_pt - (3 if len(tau_series) > 4 else 1))
            style_borderless_legend(
                gl_all,
                preset,
                comb_leg_text,
                fsize=comb_leg_fsize,
                anchor="top-right",
            )

            # Measure actual rendered legend box in scale coordinates so equations NEVER touch the legend
            leg_left_x = x_hi_all * 0.62
            leg_bot_y = y_hi_all - 0.28 * y_span_all
            leg_top_y = y_hi_all
            try:
                gl_all.lt_exec(
                    "double _lgx = legend.x; double _lgy = legend.y; "
                    "double _lgdx = legend.dx; double _lgdy = legend.dy;"
                )
                lgx = op.lt_float("_lgx")
                lgy = op.lt_float("_lgy")
                lgdx = op.lt_float("_lgdx")
                lgdy = op.lt_float("_lgdy")
                if (
                    math.isfinite(lgx)
                    and math.isfinite(lgy)
                    and math.isfinite(lgdx)
                    and math.isfinite(lgdy)
                    and lgdx > 0
                    and lgdy > 0
                ):
                    leg_left_x = lgx - 0.5 * lgdx
                    leg_bot_y = lgy - 0.5 * lgdy
                    leg_top_y = lgy + 0.5 * lgdy
            except Exception:
                pass

            # Sort callouts descending by fit midpoint voltage so arrows never cross
            callout_specs.sort(key=lambda item: item[0], reverse=True)
            n_eq = len(callout_specs)
            eq_fsize = 18 if n_eq <= 3 else (16 if n_eq <= 5 else (13 if n_eq <= 8 else 10))
            y_ceil = y_hi_all - 0.065 * y_span_all
            y_floor = y_lo_all + 0.075 * y_span_all
            avail_y = max(y_ceil - y_floor, 1e-6)
            base_gap_y = max(0.088 * y_span_all, (eq_fsize / 20.0) * 0.085 * y_span_all)
            # Guarantee (n_eq - 1) * min_gap_y <= avail_y so equations NEVER clamp onto identical Y
            min_gap_y = min(base_gap_y, avail_y / max(n_eq - 1, 1)) if n_eq > 1 else 0.0

            # Anchor each equation near its own curve's fit midpoint
            placed: List[Dict[str, Any]] = []
            for rank, (
                mid_y,
                mid_x,
                sample_hex,
                eq_rich,
                fit_x0,
                fit_x1,
                f_slope,
                f_intercept,
            ) in enumerate(callout_specs):
                placed.append({
                    "rank": rank,
                    "mid_y": mid_y,
                    "mid_x": mid_x,
                    "sample_hex": sample_hex,
                    "eq_rich": eq_rich,
                    "fit_x0": fit_x0,
                    "fit_x1": fit_x1,
                    "slope": f_slope,
                    "intercept": f_intercept,
                    "eq_y": min(max(mid_y + 0.055 * y_span_all, y_floor), y_ceil),
                    "target_x": mid_x,
                    "target_y": mid_y,
                })

            # Spread exact on-line targets when adjacent curves share nearly identical fit midpoints
            i_grp = 0
            while i_grp < len(placed):
                j_grp = i_grp + 1
                while j_grp < len(placed) and abs(placed[j_grp]["mid_y"] - placed[i_grp]["mid_y"]) < 0.07 * y_span_all:
                    j_grp += 1
                grp_len = j_grp - i_grp
                if grp_len >= 2:
                    for g_off in range(grp_len):
                        u = 0.20 + (g_off / max(grp_len - 1, 1)) * 0.60
                        item = placed[i_grp + g_off]
                        tx_pt = item["fit_x0"] + u * (item["fit_x1"] - item["fit_x0"])
                        ty_pt = item["intercept"] + item["slope"] * tx_pt
                        item["target_x"] = tx_pt
                        item["target_y"] = ty_pt
                        item["eq_y"] = min(max(ty_pt + 0.06 * y_span_all, y_floor), y_ceil)
                i_grp = j_grp

            # Avoid top-right legend vertical band whenever equation would enter legend X span
            est_eq_w = x_hi_all * (0.36 * (eq_fsize / 18.0))
            base_eq_left = max(max((p["fit_x1"] for p in placed), default=7.0) + 0.065 * x_hi_all, 0.24 * x_hi_all)
            conflicts_legend_x = (base_eq_left + est_eq_w) > (leg_left_x - 0.02 * x_hi_all)

            if conflicts_legend_x:
                safe_below_leg = leg_bot_y - 0.055 * y_span_all
                if safe_below_leg - y_floor >= max(n_eq - 1, 0) * min_gap_y:
                    for item in placed:
                        if item["eq_y"] > safe_below_leg and item["eq_y"] < leg_top_y + 0.05 * y_span_all:
                            item["eq_y"] = min(item["eq_y"], safe_below_leg)

            # Enforce strictly distinct vertical spacing inside [y_floor, y_ceil]
            for idx_p in range(1, len(placed)):
                if placed[idx_p]["eq_y"] > placed[idx_p - 1]["eq_y"] - min_gap_y:
                    placed[idx_p]["eq_y"] = placed[idx_p - 1]["eq_y"] - min_gap_y
            if placed and placed[-1]["eq_y"] < y_floor:
                placed[-1]["eq_y"] = y_floor
                for idx_p in range(len(placed) - 2, -1, -1):
                    placed[idx_p]["eq_y"] = max(placed[idx_p]["eq_y"], placed[idx_p + 1]["eq_y"] + min_gap_y)
                if placed[0]["eq_y"] > y_ceil:
                    # Fallback uniform spacing across [y_floor, y_ceil] (guaranteed strictly distinct)
                    for idx_p in range(len(placed)):
                        placed[idx_p]["eq_y"] = y_ceil - idx_p * (avail_y / max(n_eq - 1, 1))

            for rank, item in enumerate(placed):
                eq_y = item["eq_y"]
                in_leg_y = (eq_y >= leg_bot_y - 0.04 * y_span_all) and (eq_y <= leg_top_y + 0.04 * y_span_all)
                eq_right_cap = (leg_left_x - 0.025 * x_hi_all) if in_leg_y else (x_hi_all - 0.03 * x_hi_all)
                eq_left_x = base_eq_left + (rank % 2) * 0.015 * x_hi_all
                _add_tau_equation_callout(
                    op=op,
                    gl=gl_all,
                    idx=rank + 1,
                    eq_rich=item["eq_rich"],
                    color_hex=item["sample_hex"],
                    target_x=item["target_x"],
                    target_y=item["target_y"],
                    label_left_x=eq_left_x,
                    label_y=eq_y,
                    x_bounds=(0.0, x_hi_all),
                    y_bounds=(y_lo_all, y_hi_all),
                    font_family=preset.font_family,
                    fsize=eq_fsize,
                    max_right_x=eq_right_cap,
                )

