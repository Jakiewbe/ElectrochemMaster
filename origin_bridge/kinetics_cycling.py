"""Cycling stability, C-rate stages, V-Q profiles, and ICA/DVA OriginPro builder."""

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
from pulse_data import _clean_xy, _downsample_trace_extrema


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


def _has_any_finite(vals: Sequence[float]) -> bool:
    return any(math.isfinite(v) for v in vals)


def _normalize_samples(cycling: Any) -> List[Dict[str, Any]]:
    if isinstance(cycling, list):
        return [item for item in cycling if isinstance(item, dict)]
    if isinstance(cycling, dict):
        samples = cycling.get("samples")
        if isinstance(samples, list):
            out = [item for item in samples if isinstance(item, dict)]
            if out:
                return out
        return [cycling]
    return []


def _resolve_capacity_units(samples: List[Dict[str, Any]]) -> Tuple[str, str, str, str]:
    """Return `(wks_cap_unit, axis_cap_title, wks_ica_unit, axis_ica_title)`."""
    raw_unit = ""
    for s in samples:
        u = _pick(s, "capacity_unit", "capacityUnit")
        if u:
            raw_unit = str(u).strip()
            break
    u_low = raw_unit.lower()
    if u_low in ("mah", "ma h", "ah"):
        unit = "Ah" if u_low == "ah" else "mAh"
        return (
            unit,
            f"Capacity ({unit})",
            f"{unit} V^-1",
            f"d\\i(Q)/d\\i(V) ({unit} V\\+(-1))",
        )
    if "cm" in u_low:
        return (
            "mAh cm^-2",
            r"Areal Capacity (mAh cm\+(-2))",
            "mAh cm^-2 V^-1",
            r"d\i(Q)/d\i(V) (mAh cm\+(-2) V\+(-1))",
        )
    return (
        "mAh g^-1",
        r"Specific Capacity (mAh g\+(-1))",
        "mAh g^-1 V^-1",
        r"d\i(Q)/d\i(V) (mAh g\+(-1) V\+(-1))",
    )


def _extract_summary_series(
    sample: Dict[str, Any],
) -> Optional[Tuple[List[float], List[float], List[float], List[float], List[float]]]:
    """Return `(cycles, chg_cap, dchg_cap, ce_pct, ret_pct)` with NaN for missing cells."""
    rows_raw = _pick(sample, "cycles", "summary", "cycle_summary", "cycleSummary")
    cyc_out: List[float] = []
    chg_out: List[float] = []
    dchg_out: List[float] = []
    ce_out: List[float] = []
    ret_out: List[float] = []

    if isinstance(rows_raw, list) and rows_raw and isinstance(rows_raw[0], dict):
        for idx, row in enumerate(rows_raw):
            if not isinstance(row, dict):
                continue
            c_val = _finite_float(_pick(row, "cycle_index", "cycleIndex", "cycle", "cycle_number"))
            if c_val is None:
                c_val = float(idx + 1)
            chg = _finite_or_nan(
                _pick(
                    row,
                    "charge_specific_capacity_mah_g",
                    "charge_capacity",
                    "chargeCapacity",
                    "charge_capacity_mah",
                    "q_charge",
                )
            )
            dchg = _finite_or_nan(
                _pick(
                    row,
                    "discharge_specific_capacity_mah_g",
                    "discharge_capacity",
                    "dischargeCapacity",
                    "discharge_capacity_mah",
                    "q_discharge",
                )
            )
            ce = _finite_or_nan(
                _pick(row, "coulombic_efficiency_pct", "coulombicEfficiencyPct", "ce_pct", "ce")
            )
            ret = _finite_or_nan(
                _pick(row, "capacity_retention_pct", "capacityRetentionPct", "retention_pct", "retention")
            )
            if not any(math.isfinite(v) for v in (chg, dchg, ce, ret)):
                continue
            cyc_out.append(c_val)
            chg_out.append(chg)
            dchg_out.append(dchg)
            ce_out.append(ce)
            ret_out.append(ret)
    else:
        raw_cyc = _pick(sample, "cycle_index", "cycleIndex", "cycle_numbers", "cycles")
        raw_chg = _pick(
            sample,
            "charge_specific_capacity_mah_g",
            "charge_capacity",
            "chargeCapacity",
            "charge_capacity_mah",
        ) or []
        raw_dchg = _pick(
            sample,
            "discharge_specific_capacity_mah_g",
            "discharge_capacity",
            "dischargeCapacity",
            "discharge_capacity_mah",
        ) or []
        raw_ce = _pick(sample, "coulombic_efficiency_pct", "coulombicEfficiencyPct", "ce_pct", "ce") or []
        raw_ret = _pick(sample, "capacity_retention_pct", "capacityRetentionPct", "retention_pct") or []

        if not isinstance(raw_cyc, list):
            max_len = max(
                len(raw_chg) if isinstance(raw_chg, list) else 0,
                len(raw_dchg) if isinstance(raw_dchg, list) else 0,
                len(raw_ce) if isinstance(raw_ce, list) else 0,
            )
            raw_cyc = list(range(1, max_len + 1))

        for i, raw_c in enumerate(raw_cyc):
            c_val = _finite_float(raw_c)
            if c_val is None:
                continue
            chg = _finite_or_nan(raw_chg[i] if isinstance(raw_chg, list) and i < len(raw_chg) else None)
            dchg = _finite_or_nan(raw_dchg[i] if isinstance(raw_dchg, list) and i < len(raw_dchg) else None)
            ce = _finite_or_nan(raw_ce[i] if isinstance(raw_ce, list) and i < len(raw_ce) else None)
            ret = _finite_or_nan(raw_ret[i] if isinstance(raw_ret, list) and i < len(raw_ret) else None)
            if not any(math.isfinite(v) for v in (chg, dchg, ce, ret)):
                continue
            cyc_out.append(c_val)
            chg_out.append(chg)
            dchg_out.append(dchg)
            ce_out.append(ce)
            ret_out.append(ret)

    if not cyc_out or not (_has_any_finite(chg_out) or _has_any_finite(dchg_out) or _has_any_finite(ce_out)):
        return None

    if not _has_any_finite(ret_out) and _has_any_finite(dchg_out):
        first_dchg = next((v for v in dchg_out if math.isfinite(v) and v > 0.0), None)
        if first_dchg is not None:
            ret_out = [(v / first_dchg) * 100.0 if math.isfinite(v) else float("nan") for v in dchg_out]

    return cyc_out, chg_out, dchg_out, ce_out, ret_out


def _extract_rate_stages(samples: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    stages_out: List[Dict[str, Any]] = []
    for s_idx, sample in enumerate(samples):
        s_lbl = short_label(_pick(sample, "label", "sample_id", "file_name") or f"S{s_idx + 1}", 24)
        raw_stages = _pick(sample, "rate_stages", "rateStages", "c_rate_stages")
        if not isinstance(raw_stages, list):
            continue
        for k, st in enumerate(raw_stages):
            if not isinstance(st, dict):
                continue
            c_rate_raw = _pick(st, "c_rate_label", "rate_label", "rateLabel", "c_rate", "cRate")
            c_rate_num = _finite_float(_pick(st, "c_rate", "cRate"))
            if c_rate_raw is not None and str(c_rate_raw).strip():
                rate_str = str(c_rate_raw).strip()
                if c_rate_num is not None and not rate_str.upper().endswith("C"):
                    rate_str = f"{c_rate_num:g}C"
            elif c_rate_num is not None:
                rate_str = f"{c_rate_num:g}C"
            else:
                rate_str = f"Stage-{k + 1}"

            start_cyc = _finite_or_nan(_pick(st, "start_cycle", "startCycle"))
            end_cyc = _finite_or_nan(_pick(st, "end_cycle", "endCycle"))
            n_cyc = _finite_or_nan(_pick(st, "n_cycles", "cycle_count", "cycleCount"))
            if not math.isfinite(n_cyc) and math.isfinite(start_cyc) and math.isfinite(end_cyc) and end_cyc >= start_cyc:
                n_cyc = end_cyc - start_cyc + 1.0
            mean_chg = _finite_or_nan(_pick(st, "mean_charge_capacity", "meanChargeCapacity"))
            mean_dchg = _finite_or_nan(
                _pick(st, "mean_discharge_capacity", "meanDischargeCapacity", "mean_capacity", "discharge_capacity")
            )
            std_dchg = _finite_or_nan(_pick(st, "std_discharge_capacity", "stdDischargeCapacity", "std_capacity"))
            mean_ce = _finite_or_nan(_pick(st, "mean_ce_pct", "meanCePct", "coulombic_efficiency_pct"))
            rec_pct = _finite_or_nan(
                _pick(st, "recovery_pct", "recoveryPct", "retention_pct", "retentionPct")
            )
            if not any(math.isfinite(v) for v in (start_cyc, end_cyc, mean_chg, mean_dchg, mean_ce, rec_pct)):
                continue
            stages_out.append(
                {
                    "sample": s_lbl,
                    "stage_index": float(k + 1),
                    "rate_label": rate_str,
                    "c_rate": c_rate_num if c_rate_num is not None else float("nan"),
                    "start_cycle": start_cyc,
                    "end_cycle": end_cyc,
                    "n_cycles": n_cyc,
                    "mean_chg": mean_chg,
                    "mean_dchg": mean_dchg,
                    "std_dchg": std_dchg,
                    "mean_ce": mean_ce,
                    "recovery_pct": rec_pct,
                }
            )
    return stages_out


def _split_vq_polarity(
    cap: List[Any],
    volt: List[Any],
    polarities: Optional[List[Any]],
) -> Tuple[List[float], List[float]]:
    if not isinstance(polarities, list) or not polarities:
        cx, cy = _clean_xy(cap, volt)
        return _downsample_trace_extrema(cx, cy, max_points=3000)

    runs_x: List[List[float]] = []
    runs_y: List[List[float]] = []
    cur_x: List[float] = []
    cur_y: List[float] = []
    cur_pol: Optional[str] = None
    for idx, (rx, ry) in enumerate(zip(cap or [], volt or [])):
        fx = _finite_float(rx)
        fy = _finite_float(ry)
        if fx is None or fy is None:
            continue
        p_str = str(polarities[idx]).strip().lower() if idx < len(polarities) else "discharge"
        if cur_pol is not None and p_str != cur_pol and cur_x:
            dx, dy = _downsample_trace_extrema(cur_x, cur_y, max_points=1800)
            runs_x.append(dx)
            runs_y.append(dy)
            cur_x, cur_y = [], []
        cur_pol = p_str
        cur_x.append(fx)
        cur_y.append(fy)
    if cur_x:
        dx, dy = _downsample_trace_extrema(cur_x, cur_y, max_points=1800)
        runs_x.append(dx)
        runs_y.append(dy)

    out_x: List[float] = []
    out_y: List[float] = []
    for r_i, (rx_seg, ry_seg) in enumerate(zip(runs_x, runs_y)):
        if r_i > 0:
            out_x.append(float("nan"))
            out_y.append(float("nan"))
        out_x.extend(rx_seg)
        out_y.extend(ry_seg)
    return out_x, out_y


def _extract_vq_curves(samples: List[Dict[str, Any]]) -> List[Tuple[str, List[float], List[float]]]:
    multi = len(samples) > 1
    curves_out: List[Tuple[str, List[float], List[float]]] = []
    for s_idx, sample in enumerate(samples):
        s_lbl = short_label(_pick(sample, "label", "sample_id", "file_name") or f"S{s_idx + 1}", 18)
        raw_list = _pick(sample, "vq_curves", "vqCurves", "voltage_profiles", "representative_cycles")
        if not isinstance(raw_list, list):
            continue
        for c_idx, item in enumerate(raw_list):
            if not isinstance(item, dict):
                continue
            cyc_num = _finite_float(_pick(item, "cycle_index", "cycleIndex", "cycle"))
            base_lbl = str(_pick(item, "label") or (f"Cycle {int(round(cyc_num))}" if cyc_num is not None else f"Curve {c_idx + 1}")).strip()
            lbl = f"{s_lbl} {base_lbl}" if multi and not base_lbl.startswith(s_lbl) else base_lbl

            chg_q_raw = _pick(item, "charge_capacity", "chargeCapacity", "charge_q")
            chg_v_raw = _pick(item, "charge_voltage_v", "chargeVoltageV", "charge_v")
            dchg_q_raw = _pick(item, "discharge_capacity", "dischargeCapacity", "discharge_q")
            dchg_v_raw = _pick(item, "discharge_voltage_v", "dischargeVoltageV", "discharge_v")

            cq, cv = _clean_xy(chg_q_raw or [], chg_v_raw or [])
            dq, dv = _clean_xy(dchg_q_raw or [], dchg_v_raw or [])
            if cq or dq:
                cq, cv = _downsample_trace_extrema(cq, cv, max_points=1800) if cq else ([], [])
                dq, dv = _downsample_trace_extrema(dq, dv, max_points=1800) if dq else ([], [])
                if cq and dq:
                    qx = cq + [float("nan")] + dq
                    vy = cv + [float("nan")] + dv
                elif cq:
                    qx, vy = cq, cv
                else:
                    qx, vy = dq, dv
            else:
                raw_q = _pick(item, "capacity", "specific_capacity", "q") or []
                raw_v = _pick(item, "voltage_v", "voltageV", "voltage", "v") or []
                raw_pol = _pick(item, "polarity", "polarities")
                qx, vy = _split_vq_polarity(raw_q, raw_v, raw_pol)

            finite_pts = sum(1 for x, y in zip(qx, vy) if math.isfinite(x) and math.isfinite(y))
            if finite_pts >= 2:
                curves_out.append((short_label(lbl, 28), qx, vy))
    return curves_out


def _clean_ica_only_branch(
    raw_v: List[Any],
    raw_dq_dv: List[Any],
) -> Tuple[List[float], List[float]]:
    vx, dq_y = _clean_xy(raw_v or [], raw_dq_dv or [])
    if len(vx) > 2500:
        return _downsample_trace_extrema(vx, dq_y, max_points=2000)
    return vx, dq_y


def _clean_dva_only_branch(
    raw_q: Optional[List[Any]],
    raw_dv_dq: Optional[List[Any]],
) -> Tuple[List[float], List[float]]:
    if not isinstance(raw_q, list) or not isinstance(raw_dv_dq, list) or not raw_q or not raw_dv_dq:
        return [], []
    qx, dv_y = _clean_xy(raw_q, raw_dv_dq)
    if len(qx) > 2500:
        return _downsample_trace_extrema(qx, dv_y, max_points=2000)
    return qx, dv_y


def _extract_ica_dva_curves(
    samples: List[Dict[str, Any]],
) -> List[Tuple[str, List[float], List[float], List[float], List[float]]]:
    multi = len(samples) > 1
    curves_out: List[Tuple[str, List[float], List[float], List[float], List[float]]] = []
    for s_idx, sample in enumerate(samples):
        s_lbl = short_label(_pick(sample, "label", "sample_id", "file_name") or f"S{s_idx + 1}", 18)
        raw_list = _pick(sample, "ica_dva_curves", "icaDvaCurves", "ica_curves", "icaCurves")
        if not isinstance(raw_list, list):
            continue
        for c_idx, item in enumerate(raw_list):
            if not isinstance(item, dict):
                continue
            cyc_num = _finite_float(_pick(item, "cycle_index", "cycleIndex", "cycle", "cycle_number"))
            base_lbl = str(_pick(item, "label") or (f"Cycle {int(round(cyc_num))}" if cyc_num is not None else f"ICA {c_idx + 1}")).strip()
            lbl = f"{s_lbl} {base_lbl}" if multi and not base_lbl.startswith(s_lbl) else base_lbl

            chg_v = _pick(item, "charge_voltage_v", "chargeVoltageV")
            chg_dq = _pick(item, "charge_dq_dv", "chargeDqDv")
            chg_qg = _pick(item, "charge_q_grid", "chargeQGrid", "charge_capacity_grid_q")
            chg_dv = _pick(item, "charge_dv_dq", "chargeDvDq")
            dchg_v = _pick(item, "discharge_voltage_v", "dischargeVoltageV")
            dchg_dq = _pick(item, "discharge_dq_dv", "dischargeDqDv")
            dchg_qg = _pick(item, "discharge_q_grid", "dischargeQGrid", "discharge_capacity_grid_q")
            dchg_dv = _pick(item, "discharge_dv_dq", "dischargeDvDq")

            cv, cdq = _clean_ica_only_branch(chg_v or [], chg_dq or [])
            dv_x, ddq = _clean_ica_only_branch(dchg_v or [], dchg_dq or [])
            cqg, cdv = _clean_dva_only_branch(chg_qg, chg_dv)
            dqg, ddv = _clean_dva_only_branch(dchg_qg, dchg_dv)

            if cv or dv_x:
                if cv and dv_x:
                    vx = cv + [float("nan")] + dv_x
                    dq_y = cdq + [float("nan")] + ddq
                elif cv:
                    vx, dq_y = cv, cdq
                else:
                    vx, dq_y = dv_x, ddq
                if cqg and dqg:
                    qx = cqg + [float("nan")] + dqg
                    dv_y = cdv + [float("nan")] + ddv
                elif cqg:
                    qx, dv_y = cqg, cdv
                elif dqg:
                    qx, dv_y = dqg, ddv
                else:
                    qx, dv_y = [], []
            else:
                raw_v = _pick(item, "voltage_v", "voltageV", "voltage", "v") or []
                raw_dq = _pick(item, "dq_dv", "dqDv", "ica") or []
                raw_qg = _pick(item, "q_grid", "qGrid", "capacity_grid_q", "capacityGridQ")
                raw_dv = _pick(item, "dv_dq", "dvDq", "dva")
                vx, dq_y = _clean_ica_only_branch(raw_v, raw_dq)
                qx, dv_y = _clean_dva_only_branch(raw_qg, raw_dv)

            finite_pts = sum(1 for x, y in zip(vx, dq_y) if math.isfinite(x) and math.isfinite(y))
            if finite_pts >= 2:
                curves_out.append((short_label(lbl, 28), vx, dq_y, qx, dv_y))
    return curves_out


def has_cycling_payload(cycling: Any) -> bool:
    samples = _normalize_samples(cycling)
    if not samples:
        return False
    if any(_extract_summary_series(s) is not None for s in samples):
        return True
    if _extract_rate_stages(samples):
        return True
    if _extract_vq_curves(samples):
        return True
    if _extract_ica_dva_curves(samples):
        return True
    return False


def _style_right_y_layer(
    gl_right: Any,
    preset: OriginStylePreset,
    y_title: str,
    y_inc: Optional[float] = None,
    accent_hex: Optional[str] = None,
) -> None:
    th = preset.frame_thickness
    fnt = preset.font_family
    t_bold = 1 if preset.tick_bold else 0
    tick_code = preset.tick_style
    try:
        gl_right.axis("y").title = bold_wrap(y_title, preset.title_bold)
    except Exception:
        pass
    cmds = [
        "layer.x.showAxes = 0;",
        "layer.x.ticks = 0;",
        "layer.x.showLabels = 0;",
        "xb.show = 0;",
        "xt.show = 0;",
        "yl.show = 0;",
        "yr.show = 1;",
        "layer.y.showAxes = 2;",
        f"layer.y2.thickness = {th:.2f};",
        f"layer.y2.ticks = {tick_code};",
        "layer.y2.showMinorTicks = 0;",
        "layer.y2.showLabels = 1;",
        f'layer.y2.label.font = font("{fnt}");',
        f"layer.y2.label.pt = {preset.tick_pt};",
        f"layer.y2.label.bold = {t_bold};",
        f'yr.font = font("{fnt}");',
        f"yr.fsize = {preset.title_pt};",
        "label -r legend;",
    ]
    if y_inc is not None and math.isfinite(y_inc) and y_inc > 0:
        cmds.append(f"layer.y.inc = {y_inc:.6g};")
    if accent_hex:
        r, g, b = hex_to_rgb(accent_hex)
        cmds.extend(
            [
                f"layer.y2.color = color({r}, {g}, {b});",
                f"layer.y2.label.color = color({r}, {g}, {b});",
                f"yr.color = color({r}, {g}, {b});",
            ]
        )
    for cmd in cmds:
        try:
            gl_right.lt_exec(cmd)
        except Exception:
            pass


def _build_cycling_section(
    op: Any,
    cycling: Any,
    preset: OriginStylePreset,
) -> int:
    samples = _normalize_samples(cycling)
    if not samples:
        return 0

    cap_unit, cap_axis_title, ica_unit, ica_axis_title = _resolve_capacity_units(samples)
    dva_unit = "V mAh^-1" if cap_unit == "mAh" else ("V Ah^-1" if cap_unit == "Ah" else "V g mAh^-1")
    lw_main = f"-w {int(round(preset.line_width_pt * 1000))}"
    lw_curve = f"-w {int(round(max(1.5, preset.line_width_pt * 0.88) * 1000))}"
    sym_sz = preset.symbol_size_base + 1
    built = 0

    # -------------------------------------------------------------------------
    # 1. `CycSummary` + `G1CycRet`: Cycle vs Charge/Discharge Capacity & CE (%)
    # -------------------------------------------------------------------------
    summary_items: List[Tuple[int, str, List[float], List[float], List[float], List[float], List[float]]] = []
    for k, s in enumerate(samples):
        extracted = _extract_summary_series(s)
        if extracted is None:
            continue
        lbl = short_label(_pick(s, "label", "sample_id", "file_name") or f"Cell{k + 1}", 22)
        summary_items.append((k, lbl, *extracted))

    if summary_items:
        wb_sum = op.new_book("w", lname="Cycling_Summary_Data")
        wb_sum.name = "CycSummary"
        wks_sum = wb_sum[0]
        wks_sum.name = "CycSummary"
        wks_sum.cols = len(summary_items) * 5

        gp_ret = op.new_graph(lname="Cycling_Capacity_CE_Retention", template="origin")
        gp_ret.name = "G1CycRet"
        gl_ret = gp_ret[0]

        all_cyc: List[float] = []
        all_cap: List[float] = []
        all_ce: List[float] = []
        leg_lines: List[str] = []
        plot_idx = 0
        ce_slots: List[Tuple[int, str, int]] = []
        multi_sum = len(summary_items) > 1

        for slot, (orig_k, lbl, cyc, chg, dchg, ce, ret) in enumerate(summary_items):
            base = slot * 5
            wks_sum.from_list(base + 0, cyc, lname="Cycle Number", units="#", comments=lbl, axis="X")
            wks_sum.from_list(base + 1, chg, lname="Charge Capacity", units=cap_unit, comments=lbl, axis="Y")
            wks_sum.from_list(base + 2, dchg, lname="Discharge Capacity", units=cap_unit, comments=lbl, axis="Y")
            wks_sum.from_list(base + 3, ce, lname="Coulombic Efficiency", units="%", comments=lbl, axis="Y")
            wks_sum.from_list(base + 4, ret, lname="Capacity Retention", units="%", comments=lbl, axis="Y")
            all_cyc.extend(v for v in cyc if math.isfinite(v))

            col_hex = discrete_hex(preset, orig_k)
            if _has_any_finite(dchg):
                p_d = gl_ret.add_plot(wks_sum, coly=base + 2, colx=base + 0, type="y")
                plot_idx += 1
                p_d.color = hex_to_ocolor(op, col_hex)
                p_d.symbol_kind = symbol_kind_for(preset, orig_k)
                p_d.symbol_size = sym_sz
                p_d.set_cmd(lw_main)
                d_name = f"{lbl} Discharge" if multi_sum else "Discharge Capacity"
                leg_lines.append(legend_entry(plot_idx, d_name, preset))
                all_cap.extend(v for v in dchg if math.isfinite(v))

            if _has_any_finite(chg):
                p_c = gl_ret.add_plot(wks_sum, coly=base + 1, colx=base + 0, type="y")
                plot_idx += 1
                chg_hex = discrete_hex(preset, orig_k + 3) if not multi_sum else col_hex
                p_c.color = hex_to_ocolor(op, chg_hex)
                p_c.symbol_kind = symbol_kind_for(preset, orig_k + 1)
                p_c.symbol_size = max(6, sym_sz - 1)
                p_c.set_cmd(lw_curve)
                try:
                    p_c.symbol_interior = 1  # open symbol for charge capacity distinction
                except Exception:
                    pass
                c_name = f"{lbl} Charge" if multi_sum else "Charge Capacity"
                leg_lines.append(legend_entry(plot_idx, c_name, preset))
                all_cap.extend(v for v in chg if math.isfinite(v))

            if _has_any_finite(ce):
                ce_slots.append((orig_k, lbl, base))
                all_ce.extend(v for v in ce if math.isfinite(v))

        x_lo = 0.0 if all_cyc and min(all_cyc) <= 5.0 else (min(all_cyc) - 1.0 if all_cyc else 0.0)
        x_hi = nice_upper(max(all_cyc) * 1.04 if all_cyc else 50.0, 50.0)
        if all_cap:
            y_lo, y_hi = nice_bounds(all_cap, pad_ratio=0.10)
            if min(all_cap) >= 0.0:
                y_lo = max(0.0, y_lo)
        else:
            y_lo, y_hi = 0.0, 200.0

        gl_ret.rescale()
        gl_ret.set_xlim(x_lo, x_hi)
        gl_ret.set_ylim(y_lo, y_hi)
        style_2d_layer(
            gl_ret,
            preset,
            "Cycle Number",
            cap_axis_title,
            x_inc=nice_tick_step(x_hi - x_lo, 5),
            y_inc=nice_tick_step(y_hi - y_lo, 5),
            adjust_layer_box=True,
        )

        if ce_slots:
            add_layer_fn = getattr(gp_ret, "add_layer", None)
            gl_ce = add_layer_fn(2) if callable(add_layer_fn) else None
            if gl_ce is not None:
                try:
                    gl_ret.lt_exec("layer.y.showAxes = 1;")
                except Exception:
                    pass
                ce_accent = discrete_hex(preset, 1 if not multi_sum else 2)
                for ce_idx, (orig_k, lbl, base) in enumerate(ce_slots, start=1):
                    p_ce = gl_ce.add_plot(wks_sum, coly=base + 3, colx=base + 0, type="y")
                    c_hex = discrete_hex(preset, orig_k + 2) if multi_sum else ce_accent
                    p_ce.color = hex_to_ocolor(op, c_hex)
                    p_ce.symbol_kind = symbol_kind_for(preset, orig_k + 2)
                    p_ce.symbol_size = max(6, sym_sz - 1)
                    p_ce.set_cmd(lw_curve)
                    ce_lbl = f"{lbl} CE (%)" if multi_sum else "Coulombic Efficiency (%)"
                    leg_lines.append(f"\\l(2.{ce_idx}) {bold_wrap(ce_lbl, preset.legend_bold)}")

                ce_min = min(all_ce) if all_ce else 90.0
                ce_max = max(all_ce) if all_ce else 100.0
                ce_lo = max(0.0, math.floor((min(ce_min, 95.0) - 2.0) / 5.0) * 5.0)
                ce_hi = max(102.0, math.ceil((ce_max + 1.5) / 2.0) * 2.0)
                gl_ce.rescale()
                gl_ce.set_xlim(x_lo, x_hi)
                gl_ce.set_ylim(ce_lo, ce_hi)
                _style_right_y_layer(
                    gl_ce,
                    preset,
                    "Coulombic Efficiency (%)",
                    y_inc=nice_tick_step(ce_hi - ce_lo, 5),
                    accent_hex=ce_accent if not multi_sum else None,
                )

        if leg_lines:
            leg_text = "\r\n".join(leg_lines)
            leg_fsize = max(14, preset.legend_pt - (2 if len(leg_lines) > 3 else 0))
            anchor = choose_open_legend_anchor(
                all_cyc,
                all_cap if all_cap else [0.5 * (y_lo + y_hi)],
                (x_lo, x_hi),
                (y_lo, y_hi),
                legend_text=leg_text,
                fsize=leg_fsize,
                preferred="bottom-left",
            )
            style_borderless_legend(gl_ret, preset, leg_text, fsize=leg_fsize, anchor=anchor)
        built += 1

    # -------------------------------------------------------------------------
    # 2. `CycRateStages`: Optional C-rate Stage Summary Worksheet
    # -------------------------------------------------------------------------
    rate_stages = _extract_rate_stages(samples)
    if rate_stages:
        wb_rs = op.new_book("w", lname="Cycling_Rate_Stages_Summary")
        wb_rs.name = "CycRateStages"
        wks_rs = wb_rs[0]
        wks_rs.name = "CycRateStages"
        wks_rs.cols = 11
        wks_rs.from_list(0, [r["sample"] for r in rate_stages], lname="Sample", axis="N")
        wks_rs.from_list(1, [r["stage_index"] for r in rate_stages], lname="Stage", units="#", axis="X")
        wks_rs.from_list(2, [r["rate_label"] for r in rate_stages], lname="Rate Label", axis="N")
        wks_rs.from_list(3, [r["c_rate"] for r in rate_stages], lname="C-Rate", units="C", axis="Y")
        wks_rs.from_list(4, [r["start_cycle"] for r in rate_stages], lname="Start Cycle", units="#", axis="N")
        wks_rs.from_list(5, [r["end_cycle"] for r in rate_stages], lname="End Cycle", units="#", axis="N")
        wks_rs.from_list(6, [r["n_cycles"] for r in rate_stages], lname="Cycles", units="#", axis="N")
        wks_rs.from_list(7, [r["mean_chg"] for r in rate_stages], lname="Mean Charge Cap", units=cap_unit, axis="Y")
        wks_rs.from_list(8, [r["mean_dchg"] for r in rate_stages], lname="Mean Discharge Cap", units=cap_unit, axis="Y")
        wks_rs.from_list(9, [r["std_dchg"] for r in rate_stages], lname="Std Discharge Cap", units=cap_unit, axis="E")
        wks_rs.from_list(10, [r["mean_ce"] for r in rate_stages], lname="Mean CE", units="%", axis="Y")
        built += 1

    # -------------------------------------------------------------------------
    # 3. `CycVqOverlay` + `G2CycVq`: Representative V-Q Profiles Overlay
    # -------------------------------------------------------------------------
    vq_curves = _extract_vq_curves(samples)
    if vq_curves:
        wb_vq = op.new_book("w", lname="Cycling_VQ_Profiles_Data")
        wb_vq.name = "CycVqOverlay"
        wks_vq = wb_vq[0]
        wks_vq.name = "CycVqOverlay"
        wks_vq.cols = len(vq_curves) * 2

        gp_vq = op.new_graph(lname="Cycling_Voltage_Capacity_Overlay", template="origin")
        gp_vq.name = "G2CycVq"
        gl_vq = gp_vq[0]

        n_vq = len(vq_curves)
        use_grad_vq = n_vq > 5
        all_qx: List[float] = []
        all_vy: List[float] = []
        leg_vq: List[str] = []

        for slot, (lbl, qx, vy) in enumerate(vq_curves):
            wks_vq.from_list(slot * 2, qx, lname="Capacity", units=cap_unit, comments=lbl, axis="X")
            wks_vq.from_list(slot * 2 + 1, vy, lname=lbl, units="V", comments=lbl, axis="Y")
            p = gl_vq.add_plot(wks_vq, coly=slot * 2 + 1, colx=slot * 2, type="l")
            frac = slot / max(1, n_vq - 1)
            c_hex = gradient_hex(preset, frac) if use_grad_vq else discrete_hex(preset, slot)
            p.color = hex_to_ocolor(op, c_hex)
            p.set_cmd(lw_main if n_vq <= 6 else lw_curve)
            leg_vq.append(legend_entry(slot + 1, lbl, preset))
            all_qx.extend(v for v in qx if math.isfinite(v))
            all_vy.extend(v for v in vy if math.isfinite(v))

        qx_hi = nice_upper(max(all_qx) * 1.05 if all_qx else 200.0, 200.0)
        qx_lo = 0.0 if not all_qx or min(all_qx) >= -1e-6 else nice_bounds(all_qx, 0.05)[0]
        vy_lo, vy_hi = nice_bounds(all_vy, pad_ratio=0.06)
        gl_vq.rescale()
        gl_vq.set_xlim(qx_lo, qx_hi)
        gl_vq.set_ylim(vy_lo, vy_hi)
        style_2d_layer(
            gl_vq,
            preset,
            cap_axis_title,
            "Voltage (V)",
            x_inc=nice_tick_step(qx_hi - qx_lo, 5),
            y_inc=nice_tick_step(vy_hi - vy_lo, 5),
            adjust_layer_box=True,
        )
        if n_vq > 7:
            vq_leg_text = compact_gradient_legend_text(
                vq_curves[0][0], vq_curves[-1][0], list(range(1, n_vq + 1)), preset.legend_bold
            )
        else:
            vq_leg_text = "\r\n".join(leg_vq)
        vq_fsize = max(14, preset.legend_pt - (2 if n_vq > 4 else 0))
        vq_anchor = choose_open_legend_anchor(
            all_qx,
            all_vy,
            (qx_lo, qx_hi),
            (vy_lo, vy_hi),
            legend_text=vq_leg_text,
            fsize=vq_fsize,
            preferred="top-right",
        )
        style_borderless_legend(gl_vq, preset, vq_leg_text, fsize=vq_fsize, anchor=vq_anchor)
        built += 1

    # -------------------------------------------------------------------------
    # 4. `CycIcaDva` + `G3CycIca`: Differential Capacity dQ/dV & dV/dQ Evolution
    # -------------------------------------------------------------------------
    ica_curves = _extract_ica_dva_curves(samples)
    if ica_curves:
        wb_ica = op.new_book("w", lname="Cycling_ICA_DVA_Data")
        wb_ica.name = "CycIcaDva"
        wks_ica = wb_ica[0]
        wks_ica.name = "CycIcaDva"
        wks_ica.cols = len(ica_curves) * 4

        gp_ica = op.new_graph(lname="Cycling_Differential_Capacity_ICA", template="origin")
        gp_ica.name = "G3CycIca"
        gl_ica = gp_ica[0]

        n_ica = len(ica_curves)
        use_grad_ica = n_ica > 5
        all_vx: List[float] = []
        all_dq: List[float] = []
        leg_ica: List[str] = []

        for slot, (lbl, vx, dq_y, qx, dv_y) in enumerate(ica_curves):
            base = slot * 4
            wks_ica.from_list(base + 0, vx, lname="Voltage", units="V", comments=lbl, axis="X")
            wks_ica.from_list(base + 1, dq_y, lname=f"{lbl} dQ/dV", units=ica_unit, comments=lbl, axis="Y")
            wks_ica.from_list(base + 2, qx, lname="Capacity", units=cap_unit, comments=f"{lbl} (DVA X)", axis="X")
            wks_ica.from_list(base + 3, dv_y, lname=f"{lbl} dV/dQ", units=dva_unit, comments=f"{lbl} (DVA)", axis="Y")

            p_ica = gl_ica.add_plot(wks_ica, coly=base + 1, colx=base + 0, type="l")
            frac = slot / max(1, n_ica - 1)
            c_hex = gradient_hex(preset, frac) if use_grad_ica else discrete_hex(preset, slot)
            p_ica.color = hex_to_ocolor(op, c_hex)
            p_ica.set_cmd(lw_main if n_ica <= 6 else lw_curve)
            leg_ica.append(legend_entry(slot + 1, lbl, preset))
            all_vx.extend(v for v in vx if math.isfinite(v))
            all_dq.extend(v for v in dq_y if math.isfinite(v))

        vx_lo, vx_hi = nice_bounds(all_vx, pad_ratio=0.04)
        dq_lo, dq_hi = nice_bounds(all_dq, pad_ratio=0.10)
        gl_ica.rescale()
        gl_ica.set_xlim(vx_lo, vx_hi)
        gl_ica.set_ylim(dq_lo, dq_hi)
        style_2d_layer(
            gl_ica,
            preset,
            "Voltage (V)",
            ica_axis_title,
            x_inc=nice_tick_step(vx_hi - vx_lo, 5),
            y_inc=nice_tick_step(dq_hi - dq_lo, 5),
            adjust_layer_box=True,
        )

        if dq_lo < 0.0 < dq_hi:
            for zcmd in (
                f"draw -n ZeroIcaLine -l {{{vx_lo:.8g}, 0, {vx_hi:.8g}, 0}};",
                "ZeroIcaLine.attach = 2;",
                "ZeroIcaLine.lineType = 2;",
                "ZeroIcaLine.lineWidth = 1.2;",
                "ZeroIcaLine.color = color(140, 140, 140);",
            ):
                try:
                    gl_ica.lt_exec(zcmd)
                except Exception:
                    pass

        if n_ica > 7:
            ica_leg_text = compact_gradient_legend_text(
                ica_curves[0][0], ica_curves[-1][0], list(range(1, n_ica + 1)), preset.legend_bold
            )
        else:
            ica_leg_text = "\r\n".join(leg_ica)
        ica_fsize = max(14, preset.legend_pt - (2 if n_ica > 4 else 0))
        ica_anchor = choose_open_legend_anchor(
            all_vx,
            all_dq,
            (vx_lo, vx_hi),
            (dq_lo, dq_hi),
            legend_text=ica_leg_text,
            fsize=ica_fsize,
            preferred="top-left",
        )
        style_borderless_legend(gl_ica, preset, ica_leg_text, fsize=ica_fsize, anchor=ica_anchor)
        built += 1

        dva_slots = [
            (slot, lbl, qx, dv_y)
            for slot, (lbl, _vx, _dq_y, qx, dv_y) in enumerate(ica_curves)
            if sum(1 for q, y in zip(qx, dv_y) if math.isfinite(q) and math.isfinite(y)) >= 2
        ]
        if dva_slots:
            gp_dva = op.new_graph(lname="Cycling_Differential_Voltage_DVA", template="origin")
            gp_dva.name = "G4CycDva"
            gl_dva = gp_dva[0]
            all_qx: List[float] = []
            all_dva: List[float] = []
            leg_dva: List[str] = []
            for plot_i, (slot, lbl, qx, dv_y) in enumerate(dva_slots, start=1):
                base = slot * 4
                p_dva = gl_dva.add_plot(wks_ica, coly=base + 3, colx=base + 2, type="l")
                frac = slot / max(1, n_ica - 1)
                c_hex = gradient_hex(preset, frac) if use_grad_ica else discrete_hex(preset, slot)
                p_dva.color = hex_to_ocolor(op, c_hex)
                p_dva.set_cmd(lw_main if len(dva_slots) <= 6 else lw_curve)
                leg_dva.append(legend_entry(plot_i, lbl, preset))
                all_qx.extend(v for v in qx if math.isfinite(v))
                all_dva.extend(v for v in dv_y if math.isfinite(v))

            qx_lo, qx_hi = nice_bounds(all_qx, pad_ratio=0.04)
            dv_lo, dv_hi = nice_bounds(all_dva, pad_ratio=0.10)
            gl_dva.rescale()
            gl_dva.set_xlim(qx_lo, qx_hi)
            gl_dva.set_ylim(dv_lo, dv_hi)
            style_2d_layer(
                gl_dva,
                preset,
                cap_axis_title,
                f"dV/dQ ({dva_unit})",
                x_inc=nice_tick_step(qx_hi - qx_lo, 5),
                y_inc=nice_tick_step(dv_hi - dv_lo, 5),
                adjust_layer_box=True,
            )
            if len(dva_slots) > 7:
                dva_leg_text = compact_gradient_legend_text(
                    dva_slots[0][1], dva_slots[-1][1], list(range(1, len(dva_slots) + 1)), preset.legend_bold
                )
            else:
                dva_leg_text = "\r\n".join(leg_dva)
            dva_anchor = choose_open_legend_anchor(
                all_qx,
                all_dva,
                (qx_lo, qx_hi),
                (dv_lo, dv_hi),
                legend_text=dva_leg_text,
                fsize=ica_fsize,
                preferred="top-left",
            )
            style_borderless_legend(gl_dva, preset, dva_leg_text, fsize=ica_fsize, anchor=dva_anchor)
            built += 1

    return built
