#!/usr/bin/env python3
"""Shared OriginPro (.opju) publication style presets and COM helpers for ElectrochemMaster.

Provides three distinct built-in publication style presets so EIS, DRT, GITT, and DCR
workbooks avoid visual homogenization while maintaining strict data-graph binding:
- `classic_heavy`: Times New Roman Bold, 3.0 pt 4-sided frame, inward ticks, sapphire->wine gradient
- `acs_modern`:    Arial Bold, 2.2 pt 4-sided frame, inward ticks, Okabe-Ito high-contrast discrete palette
- `nature_clean`:  Arial Regular/Bold, 1.5 pt open L-frame, outward ticks, NPG discrete palette
"""

from __future__ import annotations

import contextlib
from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
import sys
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple
import uuid


_LOCK_PATH = Path(os.environ.get("TEMP", r"C:\Windows\Temp")) / "electrochemmaster_origin_com.lock"


@dataclass(frozen=True)
class OriginStylePreset:
    key: str
    display_name: str
    font_family: str
    frame_thickness: float
    show_axes_mode: int  # 1 = bottom+left (open L), 3 = 4-sided closed box
    tick_style: int  # 1 = inward, 2 = outward
    tick_pt: int
    tick_bold: bool
    title_pt: int
    title_bold: bool
    legend_pt: int
    legend_bold: bool
    line_width_pt: float  # Origin LabTalk -w uses 1/1000 pt (e.g. 2.4 pt -> -w 2400)
    symbol_size_base: int
    discrete_palette: Tuple[str, ...]
    gradient_stops: Tuple[Tuple[float, Tuple[int, int, int]], ...]
    symbol_cycle: Tuple[int, ...]  # Origin symbol_kind codes


ORIGIN_STYLE_PRESETS: Dict[str, OriginStylePreset] = {
    "classic_heavy": OriginStylePreset(
        key="classic_heavy",
        display_name="Classic Bold (Times New Roman · 3.0 pt)",
        font_family="Times New Roman",
        frame_thickness=3.0,
        show_axes_mode=3,
        tick_style=1,
        tick_pt=24,
        tick_bold=True,
        title_pt=28,
        title_bold=True,
        legend_pt=20,
        legend_bold=True,
        line_width_pt=2.4,
        symbol_size_base=9,
        discrete_palette=(
            "#3E86DE",  # sapphire blue
            "#D84B5C",  # rose red
            "#2B7A78",  # deep teal
            "#E07A5F",  # warm terracotta
            "#6579BE",  # indigo
            "#A02333",  # deep wine
            "#4A6FA5",  # steel blue
            "#B56576",  # dusty plum
        ),
        gradient_stops=(
            (0.00, (62, 134, 222)),   # #3E86DE sapphire
            (0.35, (101, 121, 190)),  # #6579BE indigo
            (0.68, (216, 75, 92)),    # #D84B5C rose
            (1.00, (160, 35, 51)),    # #A02333 deep wine
        ),
        symbol_cycle=(20, 1, 3, 5, 4, 2),
    ),
    "acs_modern": OriginStylePreset(
        key="acs_modern",
        display_name="ACS / AM Modern (Arial · 2.2 pt)",
        font_family="Arial",
        frame_thickness=2.2,
        show_axes_mode=3,
        tick_style=1,
        tick_pt=22,
        tick_bold=True,
        title_pt=26,
        title_bold=True,
        legend_pt=18,
        legend_bold=True,
        line_width_pt=2.2,
        symbol_size_base=9,
        discrete_palette=(
            "#0072B2",  # Okabe-Ito deep blue
            "#D55E00",  # Okabe-Ito vermilion
            "#009E73",  # Okabe-Ito bluish green
            "#CC79A7",  # Okabe-Ito reddish purple
            "#E69F00",  # Okabe-Ito amber
            "#56B4E9",  # Okabe-Ito sky blue
            "#332288",  # indigo
            "#882255",  # wine
        ),
        gradient_stops=(
            (0.00, (0, 114, 178)),    # #0072B2 ocean
            (0.38, (0, 158, 115)),    # #009E73 emerald
            (0.72, (230, 159, 0)),    # #E69F00 amber
            (1.00, (213, 94, 0)),     # #D55E00 vermilion
        ),
        symbol_cycle=(1, 2, 5, 3, 4, 20),
    ),
    "nature_clean": OriginStylePreset(
        key="nature_clean",
        display_name="Nature / Science Clean (Arial · 1.5 pt)",
        font_family="Arial",
        frame_thickness=1.5,
        show_axes_mode=1,  # open L-axes (bottom + left only)
        tick_style=2,      # outward major ticks
        tick_pt=20,
        tick_bold=False,
        title_pt=24,
        title_bold=True,
        legend_pt=16,
        legend_bold=False,
        line_width_pt=2.0,
        symbol_size_base=8,
        discrete_palette=(
            "#3C5488",  # NPG slate cobalt
            "#E64B35",  # NPG coral vermilion
            "#00A087",  # NPG teal
            "#F39B7F",  # NPG salmon
            "#4DBBD5",  # NPG cyan
            "#8491B4",  # NPG steel lavender
            "#DC0000",  # NPG crimson
            "#7E6148",  # NPG bronze
        ),
        gradient_stops=(
            (0.00, (60, 84, 136)),    # #3C5488 cobalt
            (0.38, (0, 160, 135)),    # #00A087 teal
            (0.72, (230, 75, 53)),    # #E64B35 coral
            (1.00, (158, 42, 43)),    # #9E2A2B crimson
        ),
        symbol_cycle=(2, 1, 3, 5, 4, 6),
    ),
}


def resolve_style_preset(
    preset_key: Optional[str],
    default_key: str = "classic_heavy",
    font_override: Optional[str] = None,
) -> OriginStylePreset:
    raw = str(preset_key or "").strip().lower()
    preset = ORIGIN_STYLE_PRESETS.get(raw) or ORIGIN_STYLE_PRESETS.get(default_key) or ORIGIN_STYLE_PRESETS["classic_heavy"]
    if font_override:
        f_low = str(font_override).strip().lower()
        if "arial" in f_low:
            override_name = "Arial"
        elif "times" in f_low or "roman" in f_low:
            override_name = "Times New Roman"
        else:
            override_name = ""
        if override_name and override_name != preset.font_family:
            preset = OriginStylePreset(
                key=preset.key,
                display_name=preset.display_name,
                font_family=override_name,
                frame_thickness=preset.frame_thickness,
                show_axes_mode=preset.show_axes_mode,
                tick_style=preset.tick_style,
                tick_pt=preset.tick_pt,
                tick_bold=preset.tick_bold,
                title_pt=preset.title_pt,
                title_bold=preset.title_bold,
                legend_pt=preset.legend_pt,
                legend_bold=preset.legend_bold,
                line_width_pt=preset.line_width_pt,
                symbol_size_base=preset.symbol_size_base,
                discrete_palette=preset.discrete_palette,
                gradient_stops=preset.gradient_stops,
                symbol_cycle=preset.symbol_cycle,
            )
    return preset


@contextlib.contextmanager
def origin_lock(timeout_s: float = 180.0):
    start = time.monotonic()
    fd: Optional[int] = None
    while True:
        try:
            fd = os.open(str(_LOCK_PATH), os.O_CREAT | os.O_EXCL | os.O_RDWR)
            os.write(fd, str(os.getpid()).encode("ascii"))
            break
        except FileExistsError:
            try:
                if time.time() - _LOCK_PATH.stat().st_mtime > 300.0:
                    _LOCK_PATH.unlink(missing_ok=True)
                    continue
            except OSError:
                pass
            if time.monotonic() - start > timeout_s:
                raise TimeoutError("Timed out waiting for OriginPro COM lock.")
            time.sleep(0.5)
    try:
        yield
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            _LOCK_PATH.unlink(missing_ok=True)
        except OSError:
            pass


def win_path(p: Path) -> str:
    """Convert Path to a normal Windows path without the `\\\\?\\` extended-length prefix,
    because OriginPro COM (`op.open`, `op.save`, `template=`, `colormap=`) rejects `\\\\?\\`."""
    s = str(p)
    if s.startswith("\\\\?\\UNC\\"):
        return "\\\\" + s[8:]
    if s.startswith("\\\\?\\"):
        return s[4:]
    return s


def hex_to_rgb(hex_str: str) -> Tuple[int, int, int]:
    h = hex_str.lstrip("#")
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    if r == 0 and g == 0 and b == 0:
        return (1, 1, 1)
    return (r, g, b)


def hex_to_ocolor(op: Any, hex_str: str) -> int:
    r, g, b = hex_to_rgb(hex_str)
    return int(op.ocolor(f"#{r:02x}{g:02x}{b:02x}"))


def gradient_hex(preset: OriginStylePreset, frac: float) -> str:
    t = max(0.0, min(1.0, float(frac)))
    stops = preset.gradient_stops
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        if t <= t1:
            u = (t - t0) / max(t1 - t0, 1e-9)
            r = round(c0[0] + u * (c1[0] - c0[0]))
            g = round(c0[1] + u * (c1[1] - c0[1]))
            b = round(c0[2] + u * (c1[2] - c0[2]))
            return f"#{r:02X}{g:02X}{b:02X}"
    r, g, b = stops[-1][1]
    return f"#{r:02X}{g:02X}{b:02X}"


def discrete_hex(preset: OriginStylePreset, index: int) -> str:
    pal = preset.discrete_palette
    return pal[index % len(pal)]


def symbol_kind_for(preset: OriginStylePreset, index: int) -> int:
    cyc = preset.symbol_cycle
    return cyc[index % len(cyc)]


def pulse_symbol_kind(preset: OriginStylePreset, index: int) -> int:
    """Use glossy 3D spheres (kind 20) in classic_heavy for publication GITT/DCR templates."""
    if preset.key == "classic_heavy":
        return 20
    return symbol_kind_for(preset, index)


def nice_upper(val: float, fallback: float = 100.0) -> float:
    if not math.isfinite(val) or val <= 0:
        return fallback
    exp = math.floor(math.log10(val))
    base = 10.0 ** exp
    for step in (1.0, 1.2, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0):
        if step * base >= val:
            return step * base
    return 10.0 * base


def nice_tick_step(span: float, target_ticks: int = 5) -> float:
    if not math.isfinite(span) or span <= 0:
        return 10.0
    raw = span / max(target_ticks, 2)
    exp = math.floor(math.log10(raw))
    base = 10.0 ** exp
    for step in (1.0, 2.0, 5.0, 10.0):
        if step * base >= raw * 0.98:
            return step * base
    return 10.0 * base


def nice_bounds(values: Sequence[float], pad_ratio: float = 0.08) -> Tuple[float, float]:
    finite = [float(v) for v in values if math.isfinite(float(v))]
    if not finite:
        return (0.0, 1.0)
    lo = min(finite)
    hi = max(finite)
    span = hi - lo
    if span <= 1e-12:
        delta = abs(lo) * 0.1 if abs(lo) > 1e-6 else 1.0
        return (lo - delta, hi + delta)
    step = nice_tick_step(span, 5)
    b_lo = math.floor((lo - span * pad_ratio) / step) * step
    b_hi = math.ceil((hi + span * pad_ratio) / step) * step
    return (b_lo, b_hi)


def evenly_spaced_indices(n: int, max_count: int) -> List[int]:
    if n <= max_count:
        return list(range(n))
    return sorted({round(i * (n - 1) / max(max_count - 1, 1)) for i in range(max_count)})


def short_label(raw: str, max_len: int = 28) -> str:
    s = str(raw or "").strip()
    for ext in (".ndax", ".ndc", ".cex", ".bin", ".txt", ".csv", ".xlsx"):
        if s.lower().endswith(ext):
            s = s[: -len(ext)]
    for prefix in ("CFx_", "S01_EIS_", "EIS_"):
        if s.startswith(prefix) and len(s) > len(prefix):
            s = s[len(prefix):]
    # Trim verbose Neware machine IP suffixes (`_127.0.0.1-...` or `_127.0.0.1_...`)
    for marker in ("_127.0.0.1-", "_127.0.0.1_", "_192.168.", "_10.0."):
        idx = s.find(marker)
        if idx > 2:
            s = s[:idx]
            break
    return s[:max_len].rstrip("_- ") if len(s) > max_len else s


def bold_wrap(text: str, bold: bool) -> str:
    """Wrap Origin rich text with `\\b(...)` when bold is enabled (since `xb.bold`/`legend.bold` return nan in LabTalk)."""
    if not bold or not text or text.startswith("\\b("):
        return text
    return f"\\b({text})"


def _visible_legend_metrics(text: str) -> Tuple[int, int]:
    """Return (n_lines, max_visible_chars) ignoring Origin LabTalk format escapes."""
    if not text:
        return (1, 14)
    lines = [ln for ln in text.replace("\r\n", "\n").split("\n") if ln.strip()]
    if not lines:
        return (1, 14)
    max_chars = 8
    for ln in lines:
        vis = re.sub(r"\\l\(\d+\)", "WWWWWW", ln)
        vis = re.sub(r"\\[biugp]\(", "", vis)
        vis = re.sub(r"\\[-+]\(", "", vis)
        vis = re.sub(r"\\g\(([^)]+)\)", r"\1", vis)
        vis = vis.replace(")", "")
        eff = sum(1.5 if ord(ch) > 127 else 1.0 for ch in vis.strip())
        max_chars = max(max_chars, int(math.ceil(eff)))
    return (len(lines), max_chars)


def choose_open_legend_anchor(
    xs: Sequence[float],
    ys: Sequence[float],
    xlim: Tuple[float, float],
    ylim: Tuple[float, float],
    *,
    log_y: bool = False,
    is_bar: bool = False,
    n_lines: int = 2,
    max_chars: int = 20,
    legend_text: Optional[str] = None,
    fsize: int = 18,
    preferred: str = "top-right",
) -> str:
    """Pick the corner with fewest data points/bars inside and maximum distance to plotted data."""
    x0, x1 = float(xlim[0]), float(xlim[1])
    y0, y1 = float(ylim[0]), float(ylim[1])
    if x1 == x0 or y1 == y0:
        return preferred
    if log_y:
        if y0 <= 0 or y1 <= 0:
            return preferred
        ly0, ly1 = math.log10(y0), math.log10(y1)
        if ly1 == ly0:
            return preferred

    pts: List[Tuple[float, float]] = []
    step = max(1, len(xs) // 450)
    for x, y in list(zip(xs, ys))[::step]:
        fx, fy = float(x), float(y)
        if not (math.isfinite(fx) and math.isfinite(fy)):
            continue
        u = (fx - x0) / (x1 - x0)
        if log_y:
            if fy <= 0:
                continue
            v = (math.log10(fy) - ly0) / (ly1 - ly0)
        else:
            v = (fy - y0) / (y1 - y0)
        if is_bar:
            uc = min(max(u, 0.0), 1.0)
            vc = min(max(v, 0.0), 1.0)
            for du in (-0.10, 0.0, 0.10):
                for s in range(6):
                    pts.append((uc + du, vc * (s / 5.0)))
        elif -0.02 <= u <= 1.02 and -0.02 <= v <= 1.02:
            pts.append((u, v))

    if not pts:
        return preferred

    if legend_text:
        n_lines, max_chars = _visible_legend_metrics(legend_text)
    scale = fsize / 20.0
    hw = min(0.40, max(0.14, max_chars * scale * 0.009 + 0.02))
    hh = min(0.30, max(0.08, n_lines * scale * 0.048 + 0.025))
    mx, my = 0.04, 0.06
    candidates = {
        "top-right": (1.0 - mx - 2 * hw, 1.0 - mx, 1.0 - my - 2 * hh, 1.0 - my),
        "top-left": (mx, mx + 2 * hw, 1.0 - my - 2 * hh, 1.0 - my),
        "bottom-right": (1.0 - mx - 2 * hw, 1.0 - mx, my, my + 2 * hh),
        "bottom-left": (mx, mx + 2 * hw, my, my + 2 * hh),
    }

    best_name = preferred
    best_score = -1e18
    pad = 0.03
    for name, (bx0, bx1, by0, by1) in candidates.items():
        inside = 0
        min_d = 10.0
        for u, v in pts:
            if (bx0 - pad) <= u <= (bx1 + pad) and (by0 - pad) <= v <= (by1 + pad):
                inside += 1
            du = max(bx0 - u, 0.0, u - bx1)
            dv = max(by0 - v, 0.0, v - by1)
            d = math.hypot(du, dv)
            if d < min_d:
                min_d = d
        score = (100.0 if inside == 0 else -15.0 * inside) + min_d + (0.02 if name == preferred else 0.0)
        if score > best_score:
            best_score = score
            best_name = name
    return best_name


def compact_gradient_legend_text(
    first_lbl: str,
    last_lbl: str,
    plot_indices: List[int],
    bold: bool = True,
) -> str:
    """Build a crisp 1-line start-to-end color-ramp legend for large cohorts (N > 6).
    Note: Bold styling is controlled via `legend.bold = 1`, NOT `\\b(...)` (which draws an overline in Origin)."""
    if not plot_indices:
        return f"{first_lbl} - {last_lbl}"
    stops = evenly_spaced_indices(len(plot_indices), 5)
    swatches = "".join(f"\\l({plot_indices[i]})" for i in stops)
    return f"{first_lbl}  {swatches}  {last_lbl}"


def update_graph_object_text(gl: Any, name: str, text: str) -> None:
    try:
        for go in gl.obj.GraphObjects:
            if getattr(go, "Name", "") == name:
                go.Text = text
                return
    except Exception:
        pass


def style_2d_layer(
    gl: Any,
    preset: OriginStylePreset,
    x_title: str,
    y_title: str,
    x_inc: Optional[float] = None,
    y_inc: Optional[float] = None,
    show_x_labels: bool = True,
    show_y_labels: bool = True,
    force_closed_box: bool = False,
    adjust_layer_box: bool = False,
) -> None:
    """Apply preset-driven publication 2D axis, frame, tick, and typography styling."""
    if adjust_layer_box:
        for bcmd in (
            "layer.unit = 1;",
            "layer.left = 25.5;",
            "layer.top = 10.0;",
            "layer.width = 65.5;",
            "layer.height = 70.0;",
        ):
            try:
                gl.lt_exec(bcmd)
            except Exception:
                pass

    try:
        gl.axis("x").title = bold_wrap(x_title, preset.title_bold)
        gl.axis("y").title = bold_wrap(y_title, preset.title_bold)
    except Exception:
        pass

    axes_mode = 3 if force_closed_box else preset.show_axes_mode
    th = preset.frame_thickness
    fnt = preset.font_family
    t_bold = 1 if preset.tick_bold else 0
    tick_code = preset.tick_style

    cmds = [
        f"layer.x.showAxes = {axes_mode};",
        f"layer.y.showAxes = {axes_mode};",
        f"layer.x.thickness = {th:.2f};",
        f"layer.y.thickness = {th:.2f};",
        f"layer.x2.thickness = {th:.2f};",
        f"layer.y2.thickness = {th:.2f};",
        f"layer.x.ticks = {tick_code};" if show_x_labels else "layer.x.ticks = 0;",
        f"layer.y.ticks = {tick_code};" if show_y_labels else "layer.y.ticks = 0;",
        "layer.x.showMinorTicks = 0;",
        "layer.y.showMinorTicks = 0;",
        "layer.x2.ticks = 0;",
        "layer.y2.ticks = 0;",
        "layer.x2.showMinorTicks = 0;",
        "layer.y2.showMinorTicks = 0;",
        "layer.x.showLabels = 1;" if show_x_labels else "layer.x.showLabels = 0;",
        "layer.y.showLabels = 1;" if show_y_labels else "layer.y.showLabels = 0;",
        "xt.show = 0;",
        "yr.show = 0;",
        f'layer.x.label.font = font("{fnt}");',
        f'layer.y.label.font = font("{fnt}");',
        f"layer.x.label.pt = {preset.tick_pt};",
        f"layer.y.label.pt = {preset.tick_pt};",
        f"layer.x.label.bold = {t_bold};",
        f"layer.y.label.bold = {t_bold};",
        f'xb.font = font("{fnt}");',
        f'yl.font = font("{fnt}");',
        f"xb.fsize = {preset.title_pt};",
        f"yl.fsize = {preset.title_pt};",
    ]
    if x_inc is not None and math.isfinite(x_inc) and x_inc > 0:
        cmds.append(f"layer.x.inc = {x_inc:.6g};")
    if y_inc is not None and math.isfinite(y_inc) and y_inc > 0:
        cmds.append(f"layer.y.inc = {y_inc:.6g};")
    for cmd in cmds:
        try:
            gl.lt_exec(cmd)
        except Exception:
            pass


def style_borderless_legend(
    gl: Any,
    preset: OriginStylePreset,
    custom_text: Optional[str] = None,
    fsize: Optional[int] = None,
    anchor: str = "top-right",
) -> None:
    """Style a clean borderless legend inset safely inside all 4 axis spines."""
    pt = fsize if fsize is not None else preset.legend_pt
    try:
        if custom_text:
            go = gl.obj.GraphObjects("Legend")
            if go:
                go.Text = custom_text
        else:
            gl.lt_exec("legend -r;")
        cmds = [
            "legend.background = 0;",
            "legend.box = 0;",
            f'legend.font = font("{preset.font_family}");',
            f"legend.fsize = {pt};",
            "legend.attach = 2;",  # attach to layer frame
        ]
        for cmd in cmds:
            gl.lt_exec(cmd)
        x0 = gl.get_float("x.from")
        x1 = gl.get_float("x.to")
        y0 = gl.get_float("y.from")
        y1 = gl.get_float("y.to")
        if all(math.isfinite(v) for v in (x0, x1, y0, y1)) and x1 != x0 and y1 != y0:
            y_type = int(round(gl.get_float("y.type") or 0))
            if y_type == 2 and y0 > 0 and y1 > 0:
                ly0, ly1 = math.log10(y0), math.log10(y1)
                y_at = lambda frac: 10.0 ** (ly0 + frac * (ly1 - ly0))
            else:
                y_at = lambda frac: y0 + frac * (y1 - y0)

            x_at = lambda frac: x0 + frac * (x1 - x0)

            n_lines, vis_chars = _visible_legend_metrics(custom_text or "")
            scale = pt / 20.0
            hw = min(0.40, max(0.14, vis_chars * scale * 0.009 + 0.02))
            hh = min(0.30, max(0.07, n_lines * scale * 0.045 + 0.02))
            u_left = min(0.46, 0.04 + hw)
            u_right = max(0.54, 0.96 - hw)
            v_bot = min(0.42, 0.06 + hh)
            v_top = max(0.58, 0.94 - hh)

            if anchor == "top-left":
                gl.lt_exec(f"legend.x = {x_at(u_left):.6g};")
                gl.lt_exec(f"legend.y = {y_at(v_top):.6g};")
            elif anchor == "bottom-left":
                gl.lt_exec(f"legend.x = {x_at(u_left):.6g};")
                gl.lt_exec(f"legend.y = {y_at(v_bot):.6g};")
            elif anchor == "bottom-center":
                gl.lt_exec(f"legend.x = {x_at(0.50):.6g};")
                gl.lt_exec(f"legend.y = {y_at(v_bot):.6g};")
            elif anchor == "bottom-right":
                gl.lt_exec(f"legend.x = {x_at(u_right):.6g};")
                gl.lt_exec(f"legend.y = {y_at(v_bot):.6g};")
            elif anchor == "top-center":
                gl.lt_exec(f"legend.x = {x_at(0.50):.6g};")
                gl.lt_exec(f"legend.y = {y_at(v_top):.6g};")
            else:
                gl.lt_exec(f"legend.x = {x_at(u_right):.6g};")
                gl.lt_exec(f"legend.y = {y_at(v_top):.6g};")
    except Exception:
        pass


def legend_entry(plot_idx: int, label: str, preset: OriginStylePreset) -> str:
    return f"\\l({plot_idx}) {bold_wrap(label, preset.legend_bold)}"


def staged_opju_path(out_p: Path) -> Path:
    """Return a short, unique same-directory temporary .opju path safe under NTFS 255-char limits."""
    suffix = out_p.suffix if out_p.suffix else ".opju"
    if out_p.stem.startswith("__ecmtmp_"):
        return out_p.with_name(f"{out_p.stem}_py{suffix}")
    token = f"{os.getpid()}_{uuid.uuid4().hex[:8]}"
    return out_p.with_name(f"__ecmtmp_{token}{suffix}")


def finalize_staged_opju(tmp_p: Path, out_p: Path) -> str:
    """Atomically replace `out_p` with `tmp_p` after OriginPro has exited cleanly."""
    if not tmp_p.is_file():
        raise RuntimeError(f"OriginPro did not produce staged project file: {tmp_p}")
    os.replace(str(tmp_p), str(out_p))
    return win_path(out_p)


def cleanup_staged_opju(tmp_p: Path) -> None:
    """Best-effort retry cleanup for a failed staged .opju without hiding the caller's error."""
    last_err: Optional[OSError] = None
    for attempt in range(4):
        try:
            if not tmp_p.exists():
                return
            tmp_p.unlink()
            return
        except OSError as exc:
            last_err = exc
            if attempt < 3:
                time.sleep(0.05)
    if last_err is not None:
        print(
            f"[origin_bridge] warning: failed to remove staged file {tmp_p}: {last_err}",
            file=sys.stderr,
        )
