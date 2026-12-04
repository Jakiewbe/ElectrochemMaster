#!/usr/bin/env python3
"""Generate publication-ready OriginPro (.opju) workbooks for ElectrochemMaster EIS + Rct + DRT.

Supports selectable built-in publication style presets (`classic_heavy`, `acs_modern`, `nature_clean`)
via `origin_styles.py` while keeping `classic_heavy` as the default for full backwards compatibility
with the finalized 62-spectrum EIS + DRT templates.
"""

from __future__ import annotations

import argparse
from bisect import bisect_right
import json
import math
from pathlib import Path
import re
import shutil
import sys
import tempfile
from typing import Any, Dict, List, Optional, Sequence, Tuple

_BRIDGE_DIR = str(Path(__file__).resolve().parent)
if _BRIDGE_DIR not in sys.path:
    sys.path.insert(0, _BRIDGE_DIR)

from origin_styles import (
    OriginStylePreset,
    cleanup_staged_opju,
    compact_gradient_legend_text,
    discrete_hex,
    evenly_spaced_indices,
    finalize_staged_opju,
    gradient_hex,
    hex_to_ocolor,
    hex_to_rgb,
    legend_entry,
    nice_tick_step,
    nice_upper,
    origin_lock,
    resolve_style_preset,
    short_label,
    staged_opju_path,
    style_2d_layer,
    style_borderless_legend,
    symbol_kind_for,
    update_graph_object_text,
    win_path,
)


def _to_float(v: Any) -> float:
    """Safely convert JSON scalars (including serde_json `null` from Rust NaN/Inf) to float."""
    if v is None or isinstance(v, bool):
        return float("nan")
    try:
        return float(v)
    except (TypeError, ValueError):
        return float("nan")


def _percentile(values: Sequence[float], q: float) -> float:
    """Linear-interpolated percentile matching numpy.percentile(..., q, method='linear')."""
    s = sorted(fv for fv in (_to_float(v) for v in values) if math.isfinite(fv))
    if not s:
        return 0.0
    n = len(s)
    if n == 1:
        return s[0]
    pos = max(0.0, min(1.0, q / 100.0)) * (n - 1)
    lo = int(math.floor(pos))
    hi = min(lo + 1, n - 1)
    frac = pos - lo
    return s[lo] + (s[hi] - s[lo]) * frac


def _interp_linear(xs: Sequence[float], xp: Sequence[float], fp: Sequence[float]) -> List[float]:
    """1D piecewise linear interpolation returning NaN outside [min(xp), max(xp)]."""
    if not xp or not fp:
        return [float("nan") for _ in xs]
    raw_pairs = [(_to_float(rx), _to_float(ry)) for rx, ry in zip(xp, fp)]
    pairs = sorted(
        ((fx, fy) for fx, fy in raw_pairs if math.isfinite(fx) and math.isfinite(fy)),
        key=lambda kv: kv[0],
    )
    if not pairs:
        return [float("nan") for _ in xs]
    sx = [p[0] for p in pairs]
    sy = [p[1] for p in pairs]
    n = len(sx)
    tol = 1e-9
    out: List[float] = []
    for raw_x in xs:
        x = _to_float(raw_x)
        if not math.isfinite(x):
            out.append(float("nan"))
        elif n == 1:
            out.append(sy[0] if abs(x - sx[0]) <= tol else float("nan"))
        elif x < sx[0] - tol or x > sx[-1] + tol:
            out.append(float("nan"))
        elif x <= sx[0]:
            out.append(sy[0])
        elif x >= sx[-1]:
            out.append(sy[-1])
        else:
            idx = bisect_right(sx, x)
            i0 = max(0, idx - 1)
            i1 = min(i0 + 1, n - 1)
            dx = sx[i1] - sx[i0]
            if abs(dx) <= 1e-15:
                out.append(sy[i0])
            else:
                out.append(sy[i0] + (sy[i1] - sy[i0]) * ((x - sx[i0]) / dx))
    return out


def _linspace(start: float, stop: float, num: int) -> List[float]:
    if num <= 0:
        return []
    if num == 1:
        return [float(start)]
    step = (float(stop) - float(start)) / float(num - 1)
    return [float(start) + step * i for i in range(num)]


def _robust_eis_axis_limit(spectra: List[Dict[str, Any]], indices: List[int]) -> float:
    """Compute a clean equal-scale Z'/-Z'' upper limit that keeps semicircles prominent
    even when a single OCV blocking tail shoots far above the active semicircle regime."""
    all_pts: List[float] = []
    per_spec_max: List[float] = []
    for idx in indices:
        sp = spectra[idx]
        zr = [fv for fv in (_to_float(v) for v in sp.get("z_real_ohm", [])) if math.isfinite(fv) and fv >= 0]
        nzi = [-fv for fv in (_to_float(v) for v in sp.get("z_imag_ohm", [])) if math.isfinite(fv) and -fv >= 0]
        comb = zr + nzi
        if comb:
            all_pts.extend(comb)
            per_spec_max.append(max(comb))
    if not all_pts:
        return 100.0
    abs_max = max(all_pts)
    p95 = _percentile(all_pts, 95.0)
    med_max = _percentile(per_spec_max, 50.0) if per_spec_max else abs_max
    if abs_max > max(med_max * 3.0, p95 * 2.5) and p95 > 0:
        target = max(med_max * 1.15, p95 * 1.35)
    else:
        target = abs_max * 1.08
    return nice_upper(target, 100.0)


def _eis_inductive_ymin(spectra: List[Dict[str, Any]], indices: List[int], axis_max: float) -> float:
    """Return 0.0 for purely capacitive spectra, or a negative `-Z''` lower bound when inductive points exist."""
    min_nzi = 0.0
    for idx in indices:
        sp = spectra[idx]
        for v in sp.get("z_imag_ohm", []) or []:
            fv = _to_float(v)
            if math.isfinite(fv) and -fv < min_nzi:
                min_nzi = -fv
        fit = sp.get("fit") or {}
        for v in fit.get("predicted_imag_ohm") or []:
            fv = _to_float(v)
            if math.isfinite(fv) and -fv < min_nzi:
                min_nzi = -fv
    if min_nzi >= -1e-6:
        return 0.0
    return -min(abs(min_nzi) * 1.12, max(axis_max * 0.35, abs(min_nzi)))


def _parse_discharge_time_min(raw: str) -> Optional[float]:
    """Extract discharge time in minutes from labels like OCV, T5M, T300M, 30min, 1.5h, 60s."""
    s = str(raw or "").strip()
    if not s:
        return None
    if re.search(r"\bocv\b", s, flags=re.IGNORECASE):
        return 0.0
    m = re.search(r"(?:^|[_\-\sT])(\d+(?:\.\d+)?)\s*(min|m|h|hr|s)\b", s, flags=re.IGNORECASE)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2).lower()
    if unit in ("h", "hr"):
        return val * 60.0
    if unit == "s":
        return val / 60.0
    return val


def _partition_drt_regions(x0: float, x1: float) -> List[Tuple[str, str, float, float]]:
    """Return 4 DRT tau-domain partitions:
    (code_suffix, long_suffix, lo, hi).
    Uses electrochemical boundaries (-3.0, -0.5) when contained in [x0, x1];
    otherwise splits [x0, x1] into 3 equal sub-bands.
    """
    regions: List[Tuple[str, str, float, float]] = [
        ("Full", "Full", x0, x1),
    ]
    if x0 < -3.2 and x1 > -0.3:
        b1, b2 = -3.0, -0.5
    else:
        span = max(x1 - x0, 1e-3)
        b1 = round(x0 + span / 3.0, 2)
        b2 = round(x0 + 2.0 * span / 3.0, 2)
    regions.append(("HF", f"HF_{x0:.1f}_to_{b1:.1f}", x0, b1))
    regions.append(("MF", f"MF_{b1:.1f}_to_{b2:.1f}", b1, b2))
    regions.append(("LF", f"LF_{b2:.1f}_to_{x1:.1f}", b2, x1))
    return regions


def _build_3d_section(
    op: Any,
    tpl_dir: Path,
    spectra: List[Dict[str, Any]],
    preset: OriginStylePreset,
) -> Tuple[Any, Any]:
    """Open `tpl_3d_eis.opju`, populate ALL N spectra into `Book1[0]` (`AllSpectra3D`),
    and wire ALL N spectra onto both `A1Eis3DVert` and `A2Eis3DHoriz`."""
    tpl_3d = tpl_dir / "tpl_3d_eis.opju"
    if not tpl_3d.exists():
        raise FileNotFoundError(f"Missing 3D Origin template: {tpl_3d}")

    op.open(win_path(tpl_3d))
    wb = op.find_book("w", "Book1")
    if wb is None:
        raise RuntimeError(f"OriginPro failed to open 3D template (Book1 not found): {win_path(tpl_3d)}")
    wb.lname = "EIS_3D_Data"
    wks = wb[0]
    wks.name = "AllSpectra3D"

    n_spec = len(spectra)
    wks.cols = max(n_spec * 2, 24)
    for k, sp in enumerate(spectra):
        zr = [_to_float(v) for v in sp.get("z_real_ohm", [])]
        nzi = [-_to_float(v) for v in sp.get("z_imag_ohm", [])]
        lbl = short_label(sp.get("label") or sp.get("file_name") or f"S{k+1:02d}", 16)
        wks.from_list(k * 2, zr, lname="Z' (Ω)", comments=lbl, axis="X")
        wks.from_list(k * 2 + 1, nzi, lname=lbl, comments=lbl, axis="Y")
    for slot in range(n_spec, 12):
        wks.from_list(slot * 2, [], axis="X")
        wks.from_list(slot * 2 + 1, [], axis="Y")

    lim_xy = _robust_eis_axis_limit(spectra, list(range(n_spec)))
    ymin_3d = _eis_inductive_ymin(spectra, list(range(n_spec)), lim_xy)
    tick_step = nice_tick_step(lim_xy, 4)
    first_lbl = short_label(spectra[0].get("label") or "Start", 12)
    last_lbl = short_label(spectra[-1].get("label") or f"S{n_spec}", 12)
    sym_sz = 5 if n_spec > 24 else (6 if n_spec > 12 else 8)
    t_bold = 1 if preset.tick_bold else 0

    def _sync_3d_layer(gl: Any, z_tuple: Tuple[float, float, float]) -> None:
        while len(gl.plot_list()) > n_spec:
            gl.remove_plot(len(gl.plot_list()) - 1)
        existing = len(gl.plot_list())
        for k in range(existing, n_spec):
            gl.add_plot(wks, coly=k * 2 + 1, colx=k * 2)
        for k, p in enumerate(gl.plot_list()):
            try:
                chex = gradient_hex(preset, k / max(n_spec - 1, 1))
                r, g, b = hex_to_rgb(chex)
                p.color = hex_to_ocolor(op, chex)
                p.symbol_kind = 20
                p.symbol_size = sym_sz
                p.set_cmd(f"-cf color({r},{g},{b})")
                p.set_cmd(f"-ce color({r},{g},{b})")
            except Exception:
                pass
        gl.set_xlim(0.0, lim_xy)
        gl.set_ylim(ymin_3d, lim_xy)
        gl.zlim = z_tuple
        for cmd in (
            f"layer.x.inc = {tick_step:.6g};",
            f"layer.y.inc = {tick_step:.6g};",
            f"layer.x.thickness = {preset.frame_thickness:.2f};",
            f"layer.y.thickness = {preset.frame_thickness:.2f};",
            "layer.x.showMinorTicks = 0;",
            "layer.y.showMinorTicks = 0;",
            f'layer.x.label.font = font("{preset.font_family}");',
            f'layer.y.label.font = font("{preset.font_family}");',
            f"layer.x.label.pt = {preset.tick_pt};",
            f"layer.y.label.pt = {preset.tick_pt};",
            f"layer.x.label.bold = {t_bold};",
            f"layer.y.label.bold = {t_bold};",
        ):
            try:
                gl.lt_exec(cmd)
            except Exception:
                pass

    g_vert = op.find_graph("Graph1")
    if g_vert:
        g_vert.name = "A1Eis3DVert"
        g_vert.lname = "3D_EIS_Vertical"
        gl1 = g_vert[0]
        _sync_3d_layer(gl1, (n_spec + 0.5, 0.5, -1.0))
        try:
            for go in gl1.obj.GraphObjects:
                txt = getattr(go, "Text", "") or ""
                if "1 C" in txt or "Discharge" in txt:
                    go.Text = f"{first_lbl} - {last_lbl}"
        except Exception:
            pass

    g_horiz = op.find_graph("Graph2")
    if g_horiz:
        g_horiz.name = "A2Eis3DHoriz"
        g_horiz.lname = "3D_EIS_Horizontal"
        gl2 = g_horiz[0]
        _sync_3d_layer(gl2, (0.5, n_spec + 0.5, 1.0))
        update_graph_object_text(gl2, "Text", first_lbl)
        update_graph_object_text(gl2, "Text6", last_lbl)

    return g_vert, g_horiz


def _build_nyquist_and_rct_section(
    op: Any,
    spectra: List[Dict[str, Any]],
    preset: OriginStylePreset,
) -> None:
    """Create publication-grade Nyquist+Fitting graph (`B1NyquistFit` with ALL N spectra)
    and Fitted Rct graph (`B2RctFitted`)."""
    n_spec = len(spectra)

    # 1. Fit Overlay Book (Raw + Fitted XY columns for all N spectra)
    wb_fit = op.new_book("w", lname="EIS_Fit_Overlay")
    wb_fit.name = "EisFitData"
    wks_fit = wb_fit[0]
    wks_fit.name = "RawAndFit"
    cols_per_spec = 5
    wks_fit.cols = n_spec * cols_per_spec

    for k, sp in enumerate(spectra):
        lbl = short_label(sp.get("label") or sp.get("file_name") or f"S{k+1:02d}", 16)
        freq = [_to_float(v) for v in sp.get("freq_hz", [])]
        zr = [_to_float(v) for v in sp.get("z_real_ohm", [])]
        nzi = [-_to_float(v) for v in sp.get("z_imag_ohm", [])]
        fit = sp.get("fit") or {}
        f_zr = [_to_float(v) for v in (fit.get("predicted_real_ohm") or [])]
        f_nzi = [-_to_float(v) for v in (fit.get("predicted_imag_ohm") or [])]

        base = k * cols_per_spec
        wks_fit.from_list(base + 0, freq, lname=f"Freq_{lbl}", axis="N")
        wks_fit.from_list(base + 1, zr, lname="Z' (Ω)", comments=lbl, axis="X")
        wks_fit.from_list(base + 2, nzi, lname=lbl, comments=lbl, axis="Y")
        if len(f_zr) == len(zr) and len(f_nzi) == len(nzi):
            wks_fit.from_list(base + 3, f_zr, lname="Z' fit (Ω)", comments=f"{lbl} Fit", axis="X")
            wks_fit.from_list(base + 4, f_nzi, lname=f"{lbl} Fit", comments=f"{lbl} Fit", axis="Y")
        else:
            wks_fit.from_list(base + 3, [], lname="Z' fit (Ω)", axis="X")
            wks_fit.from_list(base + 4, [], lname=f"{lbl} Fit", axis="Y")

    # 2. Rct / Rs / Rsei Summary Book
    wb_rct = op.new_book("w", lname="Rct_Summary")
    wb_rct.name = "RctSummary"
    wks_rct = wb_rct[0]
    wks_rct.name = "FittedParams"
    wks_rct.cols = 7

    seq_vals: List[int] = []
    lbl_vals: List[str] = []
    rs_vals: List[float] = []
    rsei_vals: List[float] = []
    rct_vals: List[float] = []
    wor_vals: List[float] = []
    chi2_vals: List[float] = []
    has_rsei = False

    for k, sp in enumerate(spectra):
        lbl = short_label(sp.get("label") or sp.get("file_name") or f"S{k+1:02d}", 16)
        params = (sp.get("fit") or {}).get("parameters") or {}
        stats = (sp.get("fit") or {}).get("statistics") or {}
        seq_vals.append(k + 1)
        lbl_vals.append(lbl)
        rs_vals.append(_to_float(params.get("Rs")))
        rsei_candidate = _to_float(params.get("Rsei"))
        if math.isfinite(rsei_candidate):
            has_rsei = True
            rsei_vals.append(rsei_candidate)
        else:
            rsei_vals.append(float("nan"))
        raw_rct = params.get("Rct") if params.get("Rct") is not None else params.get("R_ct")
        rct_vals.append(_to_float(raw_rct))
        wor_vals.append(_to_float(params.get("Wo_R")))
        chi2_vals.append(_to_float(stats.get("chi2_reduced")))

    parsed_times = [_parse_discharge_time_min(lbl) for lbl in lbl_vals]
    valid_time_count = sum(1 for t in parsed_times if t is not None)
    use_parsed_time = n_spec >= 2 and valid_time_count >= max(2, int(0.6 * n_spec))
    if use_parsed_time:
        x_vals: List[float] = []
        last_t = 0.0
        for i, t in enumerate(parsed_times):
            if t is not None:
                x_vals.append(t)
                last_t = t
            else:
                last_t += 5.0 if i > 0 else 0.0
                x_vals.append(last_t)
        x_title = "Discharge Time (min)"
    else:
        x_vals = [float(v) for v in seq_vals]
        x_title = "Spectrum Index (#)"

    wks_rct.from_list(0, x_vals, lname=x_title, axis="X")
    wks_rct.from_list(1, lbl_vals, lname="Sample", axis="N")
    wks_rct.from_list(2, rct_vals, lname="Rct (Ω)", axis="Y")
    wks_rct.from_list(3, rs_vals, lname="Rs (Ω)", axis="Y")
    wks_rct.from_list(4, rsei_vals, lname="Rsei (Ω)", axis="Y")
    wks_rct.from_list(5, wor_vals, lname="Wo_R (Ω)", axis="Y")
    wks_rct.from_list(6, chi2_vals, lname="Chi2_red", axis="Y")

    # 3. Nyquist + Fitting Graph (`B1NyquistFit`) — ALL N spectra plotted
    gp_nyq = op.new_graph(lname="Nyquist_Fitting", template="origin")
    gp_nyq.name = "B1NyquistFit"
    gl_nyq = gp_nyq[0]

    legend_lines: List[str] = []
    exp_plot_indices: List[int] = []
    plot_counter = 0
    nyq_sym_sz = 5 if n_spec > 20 else (7 if n_spec > 8 else preset.symbol_size_base)
    lw_thin = int(round(max(1.4, preset.line_width_pt * 0.72) * 1000))
    lw_std = int(round(preset.line_width_pt * 1000))
    nyq_line_w = f"-w {lw_thin}" if n_spec > 20 else f"-w {lw_std}"

    for idx, sp in enumerate(spectra):
        lbl = short_label(sp.get("label") or sp.get("file_name") or f"S{idx+1:02d}", 16)
        color_hex = (
            discrete_hex(preset, idx)
            if n_spec <= 5
            else gradient_hex(preset, idx / max(n_spec - 1, 1))
        )
        oc = hex_to_ocolor(op, color_hex)
        base = idx * cols_per_spec

        p_exp = gl_nyq.add_plot(wks_fit, coly=base + 2, colx=base + 1, type="s")
        plot_counter += 1
        exp_plot_indices.append(plot_counter)
        p_exp.color = oc
        p_exp.symbol_kind = symbol_kind_for(preset, idx) if n_spec <= 5 else 20
        p_exp.symbol_size = nyq_sym_sz
        if n_spec <= 6:
            legend_lines.append(legend_entry(plot_counter, lbl, preset))

        fit = sp.get("fit") or {}
        if fit.get("predicted_real_ohm"):
            p_fit = gl_nyq.add_plot(wks_fit, coly=base + 4, colx=base + 3, type="l")
            plot_counter += 1
            p_fit.color = hex_to_ocolor(op, discrete_hex(preset, 1) if n_spec == 1 else color_hex)
            p_fit.set_cmd(nyq_line_w)

    axis_max = _robust_eis_axis_limit(spectra, list(range(n_spec)))
    ymin_nyq = _eis_inductive_ymin(spectra, list(range(n_spec)), axis_max)
    nyq_step = nice_tick_step(axis_max, 4)
    gl_nyq.rescale()
    gl_nyq.set_xlim(0.0, axis_max)
    gl_nyq.set_ylim(ymin_nyq, axis_max)
    style_2d_layer(gl_nyq, preset, "Z' (Ω)", "-Z'' (Ω)", x_inc=nyq_step, y_inc=nyq_step)
    if n_spec > 6:
        nyq_leg_txt = compact_gradient_legend_text(
            lbl_vals[0], lbl_vals[-1], exp_plot_indices, bold=preset.legend_bold
        )
        style_borderless_legend(gl_nyq, preset, nyq_leg_txt, fsize=max(16, preset.legend_pt - 2), anchor="bottom-right")
    else:
        style_borderless_legend(gl_nyq, preset, "\r\n".join(legend_lines), fsize=max(16, preset.legend_pt - 2), anchor="bottom-right")

    # 4. Dedicated Fitted Rct Result Graph (`B2RctFitted`)
    valid_rct_entries = [(lbl_vals[i], rct_vals[i]) for i in range(n_spec) if math.isfinite(rct_vals[i])]
    if len(valid_rct_entries) >= 1:
        gp_rct = op.new_graph(lname="Rct_Fitted_Result", template="origin")
        gp_rct.name = "B2RctFitted"
        gl_rct = gp_rct[0]
        if n_spec == 1:
            wb_comp = op.new_book("w", lname="R_Components")
            wb_comp.name = "RCompData"
            ws_comp = wb_comp[0]
            ws_comp.name = "Components"
            ws_comp.cols = 2
            comp_names = ["Rs"]
            comp_vals = [rs_vals[0]]
            if has_rsei and math.isfinite(rsei_vals[0]):
                comp_names.append("Rsei")
                comp_vals.append(rsei_vals[0])
            comp_names.append("Rct")
            comp_vals.append(rct_vals[0])
            if math.isfinite(wor_vals[0]):
                comp_names.append("Wo_R")
                comp_vals.append(wor_vals[0])
            ws_comp.from_list(0, comp_names, lname="Element", axis="X")
            ws_comp.from_list(1, comp_vals, lname="Resistance (Ω)", axis="Y")
            p_cb = gl_rct.add_plot(ws_comp, coly=1, colx=0, type="c")
            p_cb.color = hex_to_ocolor(op, discrete_hex(preset, 0))
            y_top = nice_upper(max(v for v in comp_vals if math.isfinite(v)) * 1.22, 10.0)
            gl_rct.rescale()
            gl_rct.set_ylim(0.0, y_top)
            style_2d_layer(gl_rct, preset, "Circuit Element", "Resistance (Ω)", y_inc=nice_tick_step(y_top, 4))
            gl_rct.lt_exec("label -r legend;")
        elif n_spec <= 5:
            p_b = gl_rct.add_plot(wks_rct, coly=2, colx=1, type="c")
            p_b.color = hex_to_ocolor(op, discrete_hex(preset, 0))
            y_top = nice_upper(max(v for _, v in valid_rct_entries) * 1.22, 10.0)
            gl_rct.rescale()
            gl_rct.set_ylim(0.0, y_top)
            style_2d_layer(gl_rct, preset, "Sample", "\\i(R)\\-(ct) (Ω)", y_inc=nice_tick_step(y_top, 4))
            gl_rct.lt_exec("label -r legend;")
        else:
            p_rct = gl_rct.add_plot(wks_rct, coly=2, colx=0, type="y")
            p_rct.color = hex_to_ocolor(op, discrete_hex(preset, 1))
            p_rct.symbol_kind = symbol_kind_for(preset, 0)
            p_rct.symbol_size = preset.symbol_size_base + 2
            p_rct.set_cmd(f"-w {int(round((preset.line_width_pt + 0.2) * 1000))}")
            leg_entries = [legend_entry(1, "\\i(R)\\-(ct)", preset)]
            p_cnt = 1
            if has_rsei:
                p_sei = gl_rct.add_plot(wks_rct, coly=4, colx=0, type="y")
                p_cnt += 1
                p_sei.color = hex_to_ocolor(op, discrete_hex(preset, 0))
                p_sei.symbol_kind = symbol_kind_for(preset, 1)
                p_sei.symbol_size = preset.symbol_size_base
                p_sei.set_cmd(f"-w {lw_std}")
                leg_entries.append(legend_entry(p_cnt, "\\i(R)\\-(SEI)", preset))
            p_rs = gl_rct.add_plot(wks_rct, coly=3, colx=0, type="y")
            p_cnt += 1
            p_rs.color = hex_to_ocolor(op, discrete_hex(preset, 2))
            p_rs.symbol_kind = symbol_kind_for(preset, 2)
            p_rs.symbol_size = preset.symbol_size_base + 1
            p_rs.set_cmd(f"-w {lw_std}")
            leg_entries.append(legend_entry(p_cnt, "\\i(R)\\-(s)", preset))

            core_y = [v for v in rct_vals + rs_vals if math.isfinite(v)]
            core_max = max(core_y) if core_y else 10.0
            if has_rsei:
                sei_finite = [v for v in rsei_vals if math.isfinite(v)]
                if sei_finite and max(sei_finite) <= core_max * 2.5:
                    core_max = max(core_max, max(sei_finite))
            y_top = nice_upper(core_max * 1.15, 10.0)
            x_min_val = min(x_vals) if x_vals else 0.0
            x_max_val = max(x_vals) if x_vals else float(n_spec)
            x_pad = max((x_max_val - x_min_val) * 0.03, 0.5)
            gl_rct.rescale()
            gl_rct.set_xlim(x_min_val - x_pad, x_max_val + x_pad)
            gl_rct.set_ylim(0.0, y_top)
            style_2d_layer(
                gl_rct,
                preset,
                x_title,
                "Resistance (Ω)",
                y_inc=nice_tick_step(y_top, 4),
                show_x_labels=(preset.key != "classic_heavy"),
                show_y_labels=True,
            )
            style_borderless_legend(gl_rct, preset, "\r\n".join(leg_entries), fsize=preset.legend_pt + 2, anchor="top-right")


def _append_drt_section(
    op: Any,
    tpl_dir: Path,
    drt_curves: List[Dict[str, Any]],
    preset: OriginStylePreset,
) -> None:
    """Create partitioned DRT Line Graphs (Full + HF + MF + LF, ALL N curves plotted)
    and partitioned DRT 2D Contour Heatmaps (Full + HF + MF + LF, ALL N spectra)."""
    n_drt = len(drt_curves)
    all_finite_taus: List[float] = []
    for cur in drt_curves:
        for v in cur.get("log10_tau") or []:
            ft = _to_float(v)
            if math.isfinite(ft):
                all_finite_taus.append(ft)
    if not all_finite_taus:
        return
    x0, x1 = float(min(all_finite_taus)), float(max(all_finite_taus))
    first_taus = [ft for ft in (_to_float(v) for v in (drt_curves[0].get("log10_tau") or [])) if math.isfinite(ft)]
    max_cols = max((len(cur.get("log10_tau") or []) for cur in drt_curves), default=0)
    n_grid = max(max_cols, len(first_taus), 2)
    uniform_tau = _linspace(x0, x1, n_grid) if x1 > x0 else [x0] * n_grid
    if (
        len(first_taus) == n_grid
        and x1 > x0
        and abs(first_taus[0] - x0) < 1e-6
        and abs(first_taus[-1] - x1) < 1e-6
        and all(abs(a - b) < 1e-5 for a, b in zip(first_taus, uniform_tau))
    ):
        log_tau = first_taus
    else:
        log_tau = uniform_tau

    wb_drt = op.new_book("w", lname="DRT_Curves_Data")
    wb_drt.name = "DrtData"
    wks_d = wb_drt[0]
    wks_d.name = "DrtSpectra"
    wks_d.cols = 1 + n_drt
    wks_d.from_list(0, log_tau, lname="log(τ / s)", axis="X")

    grid_rows: List[List[float]] = []
    contour_rows: List[List[float]] = []
    labels: List[str] = []
    for k, cur in enumerate(drt_curves):
        lbl = short_label(cur.get("file_label") or f"S{k+1:02d}", 16)
        labels.append(lbl)
        cur_tau = [_to_float(v) for v in (cur.get("log10_tau") or [])]
        cur_gam = [_to_float(v) for v in (cur.get("gamma_ohm") or [])]
        if len(cur_tau) == len(log_tau) and all(
            math.isfinite(a) and abs(a - b) < 1e-6 for a, b in zip(cur_tau, log_tau)
        ):
            aligned = cur_gam
        elif cur_tau and cur_gam:
            aligned = _interp_linear(log_tau, cur_tau, cur_gam)
        else:
            aligned = [float("nan")] * len(log_tau)
        wks_d.from_list(k + 1, aligned, lname=lbl, comments=lbl, axis="Y")
        grid_rows.append(aligned)
        if log_tau is uniform_tau:
            contour_rows.append(aligned)
        elif cur_tau and cur_gam:
            contour_rows.append(_interp_linear(uniform_tau, cur_tau, cur_gam))
        else:
            contour_rows.append([float("nan")] * len(uniform_tau))

    regions = _partition_drt_regions(x0, x1)

    lw_many = int(round(max(1.5, preset.line_width_pt * 0.75) * 1000))
    lw_few = int(round(preset.line_width_pt * 1000))
    line_w = f"-w {lw_many}" if n_drt > 20 else f"-w {lw_few}"

    for reg_i, (code_sfx, long_sfx, lo, hi) in enumerate(regions, start=1):
        col_indices = [j for j, t in enumerate(log_tau) if lo <= t <= hi]
        if not col_indices:
            col_indices = list(range(len(log_tau)))
        finite_sub = [
            row[j]
            for row in grid_rows
            for j in col_indices
            if j < len(row) and math.isfinite(row[j])
        ]
        if finite_sub:
            raw_max = float(max(finite_sub))
            p99 = _percentile(finite_sub, 99.2)
            if code_sfx != "Full" and raw_max > max(p99 * 3.5, 1e-6) and p99 > 0:
                y_target = p99 * 1.30
            else:
                y_target = raw_max * 1.12
        else:
            y_target = 10.0
        y_top = nice_upper(max(y_target, 1e-3), 10.0)

        gp_lines = op.new_graph(lname=f"DRT_Line_{long_sfx}", template="origin")
        gp_lines.name = f"C{reg_i}DrtLine{code_sfx}"
        gl_l = gp_lines[0]

        leg_lines: List[str] = []
        for k in range(n_drt):
            p = gl_l.add_plot(wks_d, coly=k + 1, colx=0, type="l")
            chex = discrete_hex(preset, k) if n_drt <= 5 else gradient_hex(preset, k / max(n_drt - 1, 1))
            p.color = hex_to_ocolor(op, chex)
            p.set_cmd(line_w)
            if n_drt <= 6:
                leg_lines.append(legend_entry(k + 1, labels[k], preset))

        span_x = max(hi - lo, 0.5)
        x_inc = 1.0 if span_x >= 3.5 else 0.5
        gl_l.rescale()
        gl_l.set_xlim(lo, hi)
        gl_l.set_ylim(0.0, y_top)
        style_2d_layer(
            gl_l,
            preset,
            "Log(\\g(t) / s)",
            "\\g(g)(ln\\g(t)) (\\g(W))",
            x_inc=x_inc,
            y_inc=nice_tick_step(y_top, 4),
            show_y_labels=True,
        )
        if code_sfx == "Full":
            if n_drt > 6:
                drt_leg_txt = compact_gradient_legend_text(
                    labels[0], labels[-1], list(range(1, n_drt + 1)), bold=preset.legend_bold
                )
                style_borderless_legend(gl_l, preset, drt_leg_txt, fsize=max(16, preset.legend_pt - 2), anchor="top-left")
            else:
                style_borderless_legend(gl_l, preset, "\r\n".join(leg_lines), fsize=max(16, preset.legend_pt - 2), anchor="top-left")
        else:
            try:
                gl_l.lt_exec("label -r legend;")
            except Exception:
                pass

    # 2. Partitioned DRT 2D Contour Heatmaps (D1..D4) when N >= 2
    if n_drt >= 2:
        mb = op.new_book("m", lname="DRT_Contour_Grid")
        mb.name = "DrtGrid"
        ms = mb[0]
        ms.lname = "DRT (Ohm)"
        ms.depth = 1
        ms.shape = (len(contour_rows), len(uniform_tau))
        mo = ms.obj.MatrixObjects(0)
        mo.DataFormat = op.po.DF_DOUBLE
        if not mo.SetData(contour_rows):
            raise RuntimeError("Failed to populate DRT matrix sheet via MatrixObject.SetData")
        ms.xymap = (x0, x1, 1.0, float(n_drt))

        pal_bwr = tpl_dir / "blue_white_red_256.pal"
        pal_path = pal_bwr if pal_bwr.exists() else (tpl_dir / "drt_warm_cool.pal")
        tpl_drt_contour = tpl_dir / "tpl_drt_contour.otpu"
        use_user_tpl = tpl_drt_contour.exists()

        for reg_i, (code_sfx, long_sfx, lo, hi) in enumerate(regions, start=1):
            col_indices = [j for j, t in enumerate(log_tau) if lo <= t <= hi]
            if not col_indices:
                col_indices = list(range(len(log_tau)))
            finite_sub = [
                row[j]
                for row in grid_rows
                for j in col_indices
                if j < len(row) and math.isfinite(row[j])
            ]
            if finite_sub:
                z_hi = _percentile(finite_sub, 98.5 if code_sfx != "Full" else 99.0)
                if z_hi <= 1e-6:
                    z_hi = float(max(finite_sub))
            else:
                z_hi = 10.0
            top_z = nice_upper(max(z_hi, 1e-3) * 1.05, 10.0)

            gp_cont = op.new_graph(
                lname=f"DRT_Map_{long_sfx}",
                template=win_path(tpl_drt_contour) if use_user_tpl else "contour",
            )
            gp_cont.name = f"D{reg_i}DrtMap{code_sfx}"
            gl_c = gp_cont[0]
            mp = gl_c.add_mplot(ms, z=0, type=226)
            mp.zlevels = {
                "minors": 7,
                "levels": [round(v, 4) for v in _linspace(0.0, top_z, 7)],
            }
            if pal_path.exists():
                mp.colormap = win_path(pal_path)
            else:
                mp.colormap = "Beach.pal"

            span_x = max(hi - lo, 0.5)
            x_inc = 1.0 if span_x >= 3.5 else 0.5
            gl_c.set_xlim(lo, hi)
            gl_c.set_ylim(1.0, float(n_drt))
            if use_user_tpl:
                cmds_c = [
                    f"layer.x.inc = {x_inc:.6g};",
                    f"layer.x.thickness = {preset.frame_thickness:.2f};",
                    f"layer.y.thickness = {preset.frame_thickness:.2f};",
                    f"layer.x2.thickness = {preset.frame_thickness:.2f};",
                    f"layer.y2.thickness = {preset.frame_thickness:.2f};",
                    f'layer.x.label.font = font("{preset.font_family}");',
                    f'xb.font = font("{preset.font_family}");',
                    f'SPECTRUM1.label.font = font("{preset.font_family}");',
                ]
                for cmd in cmds_c:
                    try:
                        gl_c.lt_exec(cmd)
                    except Exception:
                        pass
            else:
                try:
                    mp.set_cmd("-cl 0")
                except Exception:
                    pass
                style_2d_layer(
                    gl_c,
                    preset,
                    "Log(\\g(t) / s)",
                    "Spectrum Index (#)",
                    x_inc=x_inc,
                    y_inc=nice_tick_step(float(n_drt), 4),
                    show_y_labels=False,
                    force_closed_box=True,
                )
                t_bold = 1 if preset.tick_bold else 0
                for ccmd in (
                    "SPECTRUM1.title.show = 0;",
                    f'SPECTRUM1.label.font = font("{preset.font_family}");',
                    f"SPECTRUM1.label.pt = {max(16, preset.tick_pt - 6)};",
                    f"SPECTRUM1.label.bold = {t_bold};",
                ):
                    try:
                        gl_c.lt_exec(ccmd)
                    except Exception:
                        pass


def build_eis_origin_project(payload: Dict[str, Any], out_opju: Path) -> str:
    import originpro as op

    spectra = payload.get("spectra") or []
    if not spectra:
        raise ValueError("No EIS spectra provided for Origin export.")
    drt_curves = payload.get("drt") or []
    preset = resolve_style_preset(
        payload.get("style_preset"),
        default_key="classic_heavy",
        font_override=payload.get("plot_font"),
    )

    src_tpl_dir = Path(__file__).resolve().parent / "templates"
    out_p = out_opju.resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)
    tmp_p = staged_opju_path(out_p)

    work_root = Path(tempfile.mkdtemp(prefix="ecm_eis_tpl_"))
    try:
        tpl_dir = work_root / "templates"
        if src_tpl_dir.is_dir():
            shutil.copytree(src_tpl_dir, tpl_dir)
        else:
            tpl_dir = src_tpl_dir

        with origin_lock():
            op.set_show(False)
            try:
                if len(spectra) >= 2:
                    _build_3d_section(op, tpl_dir, spectra, preset)
                else:
                    op.new()
                op.pe.cd("/")

                _build_nyquist_and_rct_section(op, spectra, preset)

                if drt_curves:
                    _append_drt_section(op, tpl_dir, drt_curves, preset)

                op.pe.cd("/")
                saved_ok = op.save(win_path(tmp_p))
                if not saved_ok:
                    raise RuntimeError(
                        f"OriginPro reported save failure for staged project: {tmp_p}"
                    )
            finally:
                op.exit()
        return finalize_staged_opju(tmp_p, out_p)
    except BaseException:
        cleanup_staged_opju(tmp_p)
        raise
    finally:
        shutil.rmtree(work_root, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Build ElectrochemMaster EIS/Rct/DRT OriginPro project (.opju)")
    parser.add_argument("--input", required=True, help="Input JSON payload path")
    parser.add_argument("--output", required=True, help="Output .opju path")
    args = parser.parse_args()

    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    saved = build_eis_origin_project(payload, Path(args.output))
    print(json.dumps({"ok": True, "output": saved}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
