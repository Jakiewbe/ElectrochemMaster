"""DCR / HPPC OriginPro workbook and publication-graph builder."""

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
)
from pulse_data import (
    _clean_dcr_series,
    _clean_xy,
    _downsample_dcr_trace,
    _sample_polyline,
    _split_polarity_runs,
)


def _build_dcr_section(
    op: Any,
    dcr_samples: List[Dict[str, Any]],
    preset: OriginStylePreset,
) -> None:
    if not dcr_samples:
        return

    labels = [
        short_label(s.get("label") or s.get("file_name") or f"DCR{k+1}", 28)
        for k, s in enumerate(dcr_samples)
    ]
    lw_cmd = f"-w {int(round(preset.line_width_pt * 1000))}"
    lw_trace = f"-w {int(round(max(1.5, preset.line_width_pt * 0.82) * 1000))}"

    # -------------------------------------------------------------------------
    # 1. DCR Full Voltage-Time Trace (`DcrTraceData` + `D1DcrTrace`)
    #    & Pulse-Region Zoomed Comparison (`D1bDcrPulseZoom`)
    # -------------------------------------------------------------------------
    trace_series: List[Tuple[int, str, List[float], List[float]]] = []
    sample_zoom_ends: List[float] = []
    sample_dcr_max_t: List[float] = []

    for k, s in enumerate(dcr_samples):
        raw_ze = s.get("pulse_zoom_end_min")
        ze_val: Optional[float] = None
        if raw_ze is not None:
            try:
                fze = float(raw_ze)
                if math.isfinite(fze) and fze > 0:
                    ze_val = fze
                    sample_zoom_ends.append(fze)
            except (TypeError, ValueError):
                pass
        raw_dx_tmp = s["dcr_time_min"] if s.get("dcr_time_min") is not None else (s.get("dcr_x_values") or [])
        raw_dy_tmp = s["dcr_ohm"] if s.get("dcr_ohm") is not None else (s.get("dcr_y_values") or [])
        dx_tmp, _ = _clean_xy(raw_dx_tmp, raw_dy_tmp)
        if dx_tmp:
            sample_dcr_max_t.append(max(dx_tmp))

        tx, ty = _clean_xy(s.get("time_min") or [], s.get("voltage_v") or [])
        if tx:
            tx, ty = _downsample_dcr_trace(tx, ty, pulse_zoom_end_min=ze_val)
            trace_series.append((k, labels[k], tx, ty))

    if trace_series:
        wb_tr = op.new_book("w", lname="DCR_Voltage_Trace_Data")
        wb_tr.name = "DcrTraceData"
        wks_tr = wb_tr[0]
        wks_tr.name = "TimeVoltage"
        wks_tr.cols = len(trace_series) * 2

        for slot, (_, lbl, tx, ty) in enumerate(trace_series):
            wks_tr.from_list(slot * 2, tx, lname="Time", units="min", comments=lbl, axis="X")
            wks_tr.from_list(slot * 2 + 1, ty, lname=lbl, units="V", comments=lbl, axis="Y")

        gp_tr = op.new_graph(lname="DCR_Voltage_Profile", template="origin")
        gp_tr.name = "D1DcrTrace"
        gl_tr = gp_tr[0]

        all_tx: List[float] = []
        all_ty: List[float] = []
        leg_tr: List[str] = []

        for slot, (orig_k, lbl, tx, ty) in enumerate(trace_series):
            p = gl_tr.add_plot(wks_tr, coly=slot * 2 + 1, colx=slot * 2, type="l")
            p.color = hex_to_ocolor(op, discrete_hex(preset, orig_k))
            p.set_cmd(lw_trace)
            leg_tr.append(legend_entry(slot + 1, lbl, preset))
            all_tx.extend(tx)
            all_ty.extend(ty)

        max_tx = max(all_tx)
        x_hi = nice_upper(max_tx * 1.03, 100.0)
        y_lo, y_hi = nice_bounds(all_ty, pad_ratio=0.06)
        if all_ty and min(all_ty) >= -0.05:
            y_lo = max(0.0, y_lo)
        max_ty = max(all_ty)
        if y_lo == 0.0 and 2.5 <= max_ty <= 3.38:
            y_hi = 3.5
            y_tick_tr = 0.5
        else:
            y_tick_tr = nice_tick_step(y_hi - y_lo, 5)

        gl_tr.rescale()
        gl_tr.lt_exec("layer.clip = 1;")
        gl_tr.set_xlim(0.0, x_hi)
        gl_tr.set_ylim(y_lo, y_hi)
        style_2d_layer(
            gl_tr,
            preset,
            "Time (min)",
            "Voltage (V)",
            x_inc=nice_tick_step(x_hi, 5),
            y_inc=y_tick_tr,
            adjust_layer_box=True,
        )
        dtr_leg_text = "\r\n".join(leg_tr)
        dtr_leg_fsize = max(14, preset.legend_pt - 2)
        dtr_anchor = choose_open_legend_anchor(
            all_tx,
            all_ty,
            (0.0, x_hi),
            (y_lo, y_hi),
            legend_text=dtr_leg_text,
            fsize=dtr_leg_fsize,
            preferred="top-right",
        )
        style_borderless_legend(gl_tr, preset, dtr_leg_text, fsize=dtr_leg_fsize, anchor=dtr_anchor)

        # 1b. DCR Pulse-Region Zoomed Voltage Comparison (`D1bDcrPulseZoom`)
        if sample_zoom_ends:
            raw_zoom_end = max(sample_zoom_ends)
        elif sample_dcr_max_t:
            raw_zoom_end = min(max_tx, max(sample_dcr_max_t) + 50.0)
        else:
            raw_zoom_end = min(max_tx, 400.0)

        if max_tx <= raw_zoom_end * 1.08:
            zoom_x_hi = x_hi
        elif 340.0 <= raw_zoom_end <= 405.0:
            zoom_x_hi = 400.0
        elif 440.0 <= raw_zoom_end <= 510.0:
            zoom_x_hi = 500.0
        else:
            zoom_x_hi = nice_upper(raw_zoom_end * 1.04, 100.0)

        gp_zoom = op.new_graph(lname="DCR_Pulse_Window_Zoom", template="origin")
        gp_zoom.name = "D1bDcrPulseZoom"
        gl_zoom = gp_zoom[0]

        zoom_xs: List[float] = []
        zoom_ys: List[float] = []
        for slot, (orig_k, lbl, tx, ty) in enumerate(trace_series):
            pz = gl_zoom.add_plot(wks_tr, coly=slot * 2 + 1, colx=slot * 2, type="l")
            pz.color = hex_to_ocolor(op, discrete_hex(preset, orig_k))
            pz.set_cmd(lw_trace)
            for x_pt, y_pt in zip(tx, ty):
                if 0.0 <= x_pt <= zoom_x_hi:
                    zoom_xs.append(x_pt)
                    zoom_ys.append(y_pt)

        zy_source = zoom_ys if len(zoom_ys) >= 2 else all_ty
        zy_lo, zy_hi = nice_bounds(zy_source, pad_ratio=0.08)
        if zy_source and min(zy_source) >= -0.05:
            zy_lo = max(0.0, zy_lo)

        gl_zoom.rescale()
        gl_zoom.lt_exec("layer.clip = 1;")
        gl_zoom.set_xlim(0.0, zoom_x_hi)
        gl_zoom.set_ylim(zy_lo, zy_hi)
        style_2d_layer(
            gl_zoom,
            preset,
            "Time (min)",
            "Voltage (V)",
            x_inc=nice_tick_step(zoom_x_hi, 5),
            y_inc=nice_tick_step(zy_hi - zy_lo, 5),
            adjust_layer_box=True,
        )
        zoom_anchor = choose_open_legend_anchor(
            zoom_xs if zoom_xs else all_tx,
            zoom_ys if zoom_ys else all_ty,
            (0.0, zoom_x_hi),
            (zy_lo, zy_hi),
            legend_text=dtr_leg_text,
            fsize=dtr_leg_fsize,
            preferred="bottom-left",
        )
        style_borderless_legend(gl_zoom, preset, dtr_leg_text, fsize=dtr_leg_fsize, anchor=zoom_anchor)

    # -------------------------------------------------------------------------
    # 2. DCR Comparison Table (`DcrSummaryData`) + Grouped Column Chart (`D2DcrBar`)
    #    + Evolution Line-Symbol Chart (`D3DcrTrend`)
    # -------------------------------------------------------------------------
    dcr_x_label = next(
        (str(s.get("dcr_x_label")).strip() for s in dcr_samples if str(s.get("dcr_x_label") or "").strip()),
        "Discharge Time (min)",
    )
    dcr_y_label = next(
        (str(s.get("dcr_y_label")).strip() for s in dcr_samples if str(s.get("dcr_y_label") or "").strip()),
        "DCR (\\g(W))",
    )
    x_label_low = dcr_x_label.lower()
    y_label_low = dcr_y_label.lower()
    if "soc" in x_label_low:
        x_col_lname, x_col_units, cat_col_lname, bar_x_title = "SOC", "%", "SOC", "SOC (%)"
        format_cat = lambda v: f"{int(round(v))}%" if abs(v - round(v)) < 1e-3 else f"{v:g}%"
    elif "ocv" in x_label_low:
        x_col_lname, x_col_units, cat_col_lname, bar_x_title = "OCV", "V", "OCV", "OCV (V)"
        format_cat = lambda v: f"{v:g} V"
    elif "pulse" in x_label_low:
        x_col_lname, x_col_units, cat_col_lname, bar_x_title = "Pulse", "", "Pulse #", "Pulse #"
        format_cat = lambda v: f"#{int(round(v))}" if abs(v - round(v)) < 1e-3 else f"#{v:g}"
    else:
        is_discharge_time = "discharge" in x_label_low
        x_col_lname = "Discharge Time" if is_discharge_time else "Time"
        x_col_units = "min"
        cat_col_lname = "Time Point"
        bar_x_title = "Discharge Time" if is_discharge_time else "Time (min)"
        format_cat = lambda v: f"{int(round(v))} min" if abs(v - round(v)) < 1e-3 else f"{v:g} min"

    y_col_units = "Ω·cm²" if ("asr" in y_label_low or "cm" in y_label_low) else "Ω"

    def _index_dcr_occurrences(pts: List[Tuple[float, float]]) -> Tuple[Dict[Tuple[float, int], float], bool]:
        counts_for_x: Dict[float, int] = {}
        indexed: Dict[Tuple[float, int], float] = {}
        has_dup = False
        for t, r in pts:
            rt = round(t, 4)
            occ = counts_for_x.get(rt, 0)
            if occ > 0:
                has_dup = True
            counts_for_x[rt] = occ + 1
            indexed[(rt, occ)] = r
        return indexed, has_dup

    # Build union of sorted (rounded_x, occurrence_index) keys across all series
    all_t_keys: set[Tuple[float, int]] = set()
    # (orig_k, lbl, mp, sym_kind, chron_pts)
    sample_maps: List[Tuple[int, str, Dict[Tuple[float, int], float], int, List[Tuple[float, float]]]] = []
    any_bidirectional = False
    any_duplicate_x = False
    for k, s in enumerate(dcr_samples):
        raw_xs = s["dcr_x_values"] if s.get("dcr_x_values") is not None else (s.get("dcr_time_min") or [])
        raw_ys = s["dcr_y_values"] if s.get("dcr_y_values") is not None else (s.get("dcr_ohm") or [])
        dx, dy, pol = _clean_dcr_series(raw_xs, raw_ys, s.get("dcr_polarity"))
        if not dx:
            continue
        has_chg = any(p == "charge" for p in pol)
        has_dchg = any(p == "discharge" for p in pol)
        if has_chg and has_dchg:
            any_bidirectional = True
            pts_dchg = [(t, r) for t, r, p in zip(dx, dy, pol) if p == "discharge"]
            pts_chg = [(t, r) for t, r, p in zip(dx, dy, pol) if p == "charge"]
            if pts_dchg:
                mp_dchg, dup_d = _index_dcr_occurrences(pts_dchg)
                any_duplicate_x = any_duplicate_x or dup_d
                all_t_keys.update(mp_dchg.keys())
                sample_maps.append((k, f"{labels[k]} (DChg)", mp_dchg, pulse_symbol_kind(preset, k), pts_dchg))
            if pts_chg:
                mp_chg, dup_c = _index_dcr_occurrences(pts_chg)
                any_duplicate_x = any_duplicate_x or dup_c
                all_t_keys.update(mp_chg.keys())
                sample_maps.append((k, f"{labels[k]} (Chg)", mp_chg, 2, pts_chg))
        else:
            pts_all = list(zip(dx, dy))
            mp, dup_u = _index_dcr_occurrences(pts_all)
            any_duplicate_x = any_duplicate_x or dup_u
            all_t_keys.update(mp.keys())
            sample_maps.append((k, labels[k], mp, pulse_symbol_kind(preset, k), pts_all))

    if sample_maps and all_t_keys:
        sorted_keys = sorted(all_t_keys)
        sorted_times = [t_val for t_val, _ in sorted_keys]
        time_labels = [
            format_cat(t_val) if occ_idx == 0 else f"{format_cat(t_val)} (#{occ_idx + 1})"
            for t_val, occ_idx in sorted_keys
        ]

        wb_dcr = op.new_book("w", lname="DCR_Summary_Data")
        wb_dcr.name = "DcrSummaryData"
        wks_dcr = wb_dcr[0]
        wks_dcr.name = "TimeDCR"
        # Col 0: numeric X (for trend line when X is unique), Col 1: categorical X label (for grouped bars),
        # Col 2..2+N-1: samples, and when duplicate X exists, Trend_X_<i>/Trend_Y_<i> pairs follow.
        n_series = len(sample_maps)
        wks_dcr.cols = (2 + n_series * 3) if any_duplicate_x else (2 + n_series)
        wks_dcr.from_list(0, sorted_times, lname=x_col_lname, units=x_col_units, axis="X")
        wks_dcr.from_list(1, time_labels, lname=cat_col_lname, axis="X")

        all_dcr_vals: List[float] = []
        bar_xs: List[float] = []
        bar_ys: List[float] = []
        for slot, (_, lbl, mp, _, chron_pts) in enumerate(sample_maps):
            col_vals = [mp.get(key, float("nan")) for key in sorted_keys]
            wks_dcr.from_list(2 + slot, col_vals, lname=lbl, units=y_col_units, comments=lbl, axis="Y")
            for cat_i, v in enumerate(col_vals):
                if math.isfinite(v):
                    all_dcr_vals.append(v)
                    bar_xs.append(float(cat_i + 1))
                    bar_ys.append(v)
            if any_duplicate_x:
                tx_col = 2 + n_series + slot * 2
                ty_col = tx_col + 1
                wks_dcr.from_list(
                    tx_col,
                    [pt_x for pt_x, _ in chron_pts],
                    lname=f"Trend_X_{slot + 1}",
                    units=x_col_units,
                    comments=f"{lbl} {x_col_lname}",
                    axis="X",
                )
                wks_dcr.from_list(
                    ty_col,
                    [pt_y for _, pt_y in chron_pts],
                    lname=f"Trend_Y_{slot + 1}",
                    units=y_col_units,
                    comments=f"{lbl} Trend",
                    axis="Y",
                )

        y_top = nice_upper(max(all_dcr_vals) * 1.35, 10.0) if all_dcr_vals else 10.0
        y_step = nice_tick_step(y_top, 4)

        # 2a. Grouped Bar / Column Chart (`D2DcrBar`) — visually distinct from EIS/GITT line plots
        gp_bar = op.new_graph(lname="DCR_Grouped_Bar", template="column")
        gp_bar.name = "D2DcrBar"
        gl_bar = gp_bar[0]

        leg_bar: List[str] = []
        bar_plots: List[Tuple[int, Any]] = []
        for slot, (orig_k, lbl, _, _, _) in enumerate(sample_maps):
            color_idx = slot if any_bidirectional else orig_k
            p_bar = gl_bar.add_plot(wks_dcr, coly=2 + slot, colx=1, type="c")
            p_bar.color = hex_to_ocolor(op, discrete_hex(preset, color_idx))
            bar_plots.append((color_idx, p_bar))
            leg_bar.append(legend_entry(slot + 1, lbl, preset))

        # Group multiple column plots cleanly side-by-side AND switch group edit mode to
        # Independent (`layer -gi 1`) so custom preset discrete colors are preserved.
        if len(sample_maps) >= 2:
            try:
                gl_bar.group(True, 0, len(sample_maps) - 1)
                gl_bar.lt_exec("layer -gi 1;")
                gl_bar.lt_exec("layer.plot1.gap = 30;")
            except Exception:
                pass
            for color_idx, p_bar in bar_plots:
                try:
                    p_bar.color = hex_to_ocolor(op, discrete_hex(preset, color_idx))
                except Exception:
                    pass

        gl_bar.rescale()
        gl_bar.set_ylim(0.0, y_top)
        style_2d_layer(
            gl_bar,
            preset,
            bar_x_title,
            dcr_y_label,
            y_inc=y_step,
            adjust_layer_box=True,
        )
        bar_leg_text = "\r\n".join(leg_bar)
        bar_leg_fsize = max(14, preset.legend_pt - 2)
        bar_anchor = choose_open_legend_anchor(
            bar_xs,
            bar_ys,
            (0.5, len(sorted_keys) + 0.5),
            (0.0, y_top),
            is_bar=True,
            legend_text=bar_leg_text,
            fsize=bar_leg_fsize,
            preferred="top-left",
        )
        style_borderless_legend(gl_bar, preset, bar_leg_text, fsize=bar_leg_fsize, anchor=bar_anchor)

        # 2b. DCR Evolution Line + Differentiated Symbols (`D3DcrTrend`)
        gp_ln = op.new_graph(lname="DCR_Evolution_Line", template="origin")
        gp_ln.name = "D3DcrTrend"
        gl_ln = gp_ln[0]

        leg_ln: List[str] = []
        trend_px: List[float] = []
        trend_py: List[float] = []
        all_trend_xs: List[float] = []
        for slot, (orig_k, lbl, mp, sym_kind, chron_pts) in enumerate(sample_maps):
            color_idx = slot if any_bidirectional else orig_k
            if any_duplicate_x:
                tx_col = 2 + n_series + slot * 2
                ty_col = tx_col + 1
                p_ln = gl_ln.add_plot(wks_dcr, coly=ty_col, colx=tx_col, type="y")
                s_xs = [pt_x for pt_x, _ in chron_pts]
                s_ys = [pt_y for _, pt_y in chron_pts]
            else:
                p_ln = gl_ln.add_plot(wks_dcr, coly=2 + slot, colx=0, type="y")
                s_xs = [t_val for t_val, occ_idx in sorted_keys if math.isfinite(mp.get((t_val, occ_idx), float("nan")))]
                s_ys = [mp[(t_val, occ_idx)] for t_val, occ_idx in sorted_keys if math.isfinite(mp.get((t_val, occ_idx), float("nan")))]
            p_ln.color = hex_to_ocolor(op, discrete_hex(preset, color_idx))
            p_ln.symbol_kind = sym_kind
            p_ln.symbol_size = 11 if preset.key == "classic_heavy" else (preset.symbol_size_base + 2)
            p_ln.set_cmd(lw_cmd)
            leg_ln.append(legend_entry(slot + 1, lbl, preset))
            all_trend_xs.extend(s_xs)
            sx, sy = _sample_polyline(s_xs, s_ys, log_y=False, subdiv=8)
            trend_px.extend(sx)
            trend_py.extend(sy)

        bound_xs = all_trend_xs if all_trend_xs else sorted_times
        x_min_t = min(bound_xs)
        x_max_t = max(bound_xs)
        raw_x_span = x_max_t - x_min_t
        if raw_x_span > 1e-9:
            x_span = raw_x_span
        else:
            x_span = 50.0 if x_col_units == "min" else max(abs(x_max_t) * 0.2, 1.0)
        x_pad = x_span * 0.08
        ln_x_lo = x_min_t - x_pad
        if x_min_t >= 0.0 and ln_x_lo < 0.0:
            ln_x_lo = 0.0
        ln_xlim = (ln_x_lo, x_max_t + x_pad)
        gl_ln.rescale()
        gl_ln.set_xlim(*ln_xlim)
        gl_ln.set_ylim(0.0, y_top)
        style_2d_layer(
            gl_ln,
            preset,
            dcr_x_label,
            dcr_y_label,
            x_inc=nice_tick_step(x_span, 4),
            y_inc=y_step,
            adjust_layer_box=True,
        )
        ln_leg_text = "\r\n".join(leg_ln)
        ln_leg_fsize = max(14, preset.legend_pt - 2)
        ln_anchor = choose_open_legend_anchor(
            trend_px,
            trend_py,
            ln_xlim,
            (0.0, y_top),
            legend_text=ln_leg_text,
            fsize=ln_leg_fsize,
            preferred="bottom-left",
        )
        style_borderless_legend(gl_ln, preset, ln_leg_text, fsize=ln_leg_fsize, anchor=ln_anchor)

