"""Pure data cleaning, downsampling, OLS fitting, and formatting helpers for Pulse Origin export."""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

from origin_styles import hex_to_rgb


def _clean_xy(xs: List[Any], ys: List[Any]) -> Tuple[List[float], List[float]]:
    out_x: List[float] = []
    out_y: List[float] = []
    for x, y in zip(xs or [], ys or []):
        try:
            fx = float(x)
            fy = float(y)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fx) and math.isfinite(fy):
            out_x.append(fx)
            out_y.append(fy)
    return out_x, out_y


def _clean_positive_y(xs: List[Any], ys: List[Any]) -> Tuple[List[float], List[float]]:
    out_x: List[float] = []
    out_y: List[float] = []
    for x, y in zip(xs or [], ys or []):
        try:
            fx = float(x)
            fy = float(y)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fx) and math.isfinite(fy) and fy > 0.0:
            out_x.append(fx)
            out_y.append(fy)
    return out_x, out_y


def _downsample_trace_extrema(
    xs: List[float],
    ys: List[float],
    max_points: int = 8000,
) -> Tuple[List[float], List[float]]:
    """Extrema-preserving decimation for very dense multi-day cycler traces so Origin remains snappy."""
    n = len(xs)
    if n <= max_points:
        return xs, ys
    bucket_size = max(1, math.ceil(n / max(1, max_points // 4)))
    out_x: List[float] = []
    out_y: List[float] = []
    last_idx = -1
    for start in range(0, n, bucket_size):
        end = min(n, start + bucket_size)
        min_i = start
        max_i = start
        for i in range(start + 1, end):
            if ys[i] < ys[min_i]:
                min_i = i
            if ys[i] > ys[max_i]:
                max_i = i
        picked = sorted({start, min_i, max_i, end - 1})
        for idx in picked:
            if idx != last_idx:
                out_x.append(xs[idx])
                out_y.append(ys[idx])
                last_idx = idx
    return out_x, out_y


_ION_ORIGIN_SYMBOLS: Dict[str, str] = {
    "Li+": r"\i(D)\-(Li\+(+))",
    "Na+": r"\i(D)\-(Na\+(+))",
    "K+": r"\i(D)\-(K\+(+))",
    "Zn2+": r"\i(D)\-(Zn\+(2+))",
    "Mg2+": r"\i(D)\-(Mg\+(2+))",
    "H+": r"\i(D)\-(H\+(+))",
    "app": r"\i(D)\-(app)",
}


def _clean_dli_series(
    xs: List[Any],
    ys: List[Any],
    polarities: Optional[List[Any]],
    require_positive_y: bool = True,
) -> Tuple[List[float], List[float], List[str]]:
    out_x: List[float] = []
    out_y: List[float] = []
    out_p: List[str] = []
    pol_list = polarities or []
    for idx, (x, y) in enumerate(zip(xs or [], ys or [])):
        try:
            fx = float(x)
            fy = float(y)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fx) and math.isfinite(fy) and (not require_positive_y or fy > 0.0):
            out_x.append(fx)
            out_y.append(fy)
            raw_p = str(pol_list[idx]).lower() if idx < len(pol_list) else "discharge"
            out_p.append("charge" if raw_p == "charge" else "discharge")
    return out_x, out_y, out_p


def _split_polarity_runs(
    xs: List[float],
    ys: List[float],
    polarities: List[str],
    target_polarity: str,
) -> Tuple[List[float], List[float], List[Tuple[List[float], List[float]]]]:
    """Collect points matching `target_polarity`, inserting NaN between separate half-cycle runs."""
    runs: List[Tuple[List[float], List[float]]] = []
    cur_x: List[float] = []
    cur_y: List[float] = []
    for x, y, pol in zip(xs, ys, polarities):
        if pol == target_polarity:
            cur_x.append(x)
            cur_y.append(y)
        elif cur_x:
            runs.append((cur_x, cur_y))
            cur_x = []
            cur_y = []
    if cur_x:
        runs.append((cur_x, cur_y))

    col_x: List[float] = []
    col_y: List[float] = []
    for run_idx, (rx, ry) in enumerate(runs):
        if run_idx > 0:
            col_x.append(float("nan"))
            col_y.append(float("nan"))
        col_x.extend(rx)
        col_y.extend(ry)
    return col_x, col_y, runs


def _clean_dcr_series(
    xs: List[Any],
    ys: List[Any],
    polarities: Optional[List[Any]],
) -> Tuple[List[float], List[float], List[str]]:
    out_x: List[float] = []
    out_y: List[float] = []
    out_p: List[str] = []
    pol_list = polarities or []
    for idx, (x, y) in enumerate(zip(xs or [], ys or [])):
        try:
            fx = float(x)
            fy = float(y)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fx) and math.isfinite(fy):
            out_x.append(fx)
            out_y.append(fy)
            raw_p = str(pol_list[idx]).lower() if idx < len(pol_list) else "discharge"
            out_p.append("charge" if raw_p == "charge" else "discharge")
    return out_x, out_y, out_p


def _linear_ols(xs: List[float], ys: List[float]) -> Optional[Tuple[float, float, float]]:
    """Return (slope, intercept, r_squared) using ordinary least squares."""
    n = len(xs)
    if n < 2:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    if sxx <= 1e-18:
        return None
    slope = sxy / sxx
    intercept = my - slope * mx
    if syy <= 1e-18:
        r2 = 1.0
    else:
        ss_res = sum((y - (intercept + slope * x)) ** 2 for x, y in zip(xs, ys))
        r2 = max(0.0, min(1.0, 1.0 - ss_res / syy))
    return slope, intercept, r2


def _select_first_five_tau_fit(
    tx_s: List[float],
    ty_s: List[float],
) -> Optional[Tuple[List[float], List[float], float, str, float, float]]:
    """Fit the first 5 positive-time points (`x = sqrt(t) > 0`) using exact OLS.

    Matches TypeScript `selectShortTimeDiffusionPlotFit` default behavior (first 5 positive points,
    or all points when `2 <= n < 5`). Returns `(fit_tx, fit_ty, r_squared, window_label, slope, intercept)`.
    """
    pts = [
        (float(x), float(y))
        for x, y in zip(tx_s, ty_s)
        if math.isfinite(x) and math.isfinite(y) and x > 1e-9
    ]
    if len(pts) < 2:
        return None
    pts.sort(key=lambda item: item[0])
    sub = pts[:5]
    fx = [p[0] for p in sub]
    ols = _linear_ols(fx, [p[1] for p in sub])
    if ols is None:
        return None
    slope, intercept, r2 = ols
    fy = [intercept + slope * x for x in fx]
    win = f"{int(round(fx[0] ** 2))}-{int(round(fx[-1] ** 2))} s"
    return fx, fy, r2, win, slope, intercept


# Backward-compatible alias for any external caller
_select_short_time_diffusion_fit = _select_first_five_tau_fit


def _format_tau_slope(slope: float) -> str:
    if slope == 0.0:
        return "0.00000"
    if abs(slope) < 0.00005:
        return re.sub(r"e([+-])0+(\d)", r"e\1\2", f"{slope:.2e}")
    return f"{slope:.5f}"


def _format_tau_eq_plain(slope: float, intercept: float) -> str:
    safe_b = 0.0 if intercept == 0.0 else intercept
    sign = "+" if safe_b >= 0.0 else "-"
    return f"Y={_format_tau_slope(slope)}τ^(1/2){sign}{abs(safe_b):.5f}"


def _format_tau_eq_origin(slope: float, intercept: float, bold: bool = True) -> str:
    safe_b = 0.0 if intercept == 0.0 else intercept
    sign = "+" if safe_b >= 0.0 else "-"
    inner = f"Y={_format_tau_slope(slope)}\\g(t)\\+(1/2){sign}{abs(safe_b):.5f}"
    return f"\\b({inner})" if bold else inner



def _safe_long_suffix(lbl: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|]+', "_", lbl).strip(" _")
    return cleaned or "Sample"


def _contrast_fit_hex(sample_hex: str) -> str:
    """Pick a high-contrast fit line color (#D84B5C rose red, or #1F5AA6 deep blue when sample is warm/red)."""
    r, g, b = hex_to_rgb(sample_hex)
    if r >= 130 and r > g * 1.35 and r > b * 1.15:
        return "#1F5AA6"
    return "#D84B5C"


def _sample_polyline(
    xs: List[float],
    ys: List[float],
    log_y: bool = False,
    subdiv: int = 8,
) -> Tuple[List[float], List[float]]:
    if len(xs) < 2 or subdiv <= 1:
        return xs, ys
    sx: List[float] = []
    sy: List[float] = []
    for i in range(len(xs) - 1):
        x0, x1 = xs[i], xs[i + 1]
        y0, y1 = ys[i], ys[i + 1]
        for s in range(subdiv):
            u = s / subdiv
            sx.append(x0 + u * (x1 - x0))
            if log_y and y0 > 0 and y1 > 0:
                sy.append(10.0 ** (math.log10(y0) + u * (math.log10(y1) - math.log10(y0))))
            else:
                sy.append(y0 + u * (y1 - y0))
    sx.append(xs[-1])
    sy.append(ys[-1])
    return sx, sy



def _downsample_dcr_trace(
    xs: List[float],
    ys: List[float],
    pulse_zoom_end_min: Optional[float] = None,
    max_zoom_points: int = 5500,
    max_tail_points: int = 5500,
) -> Tuple[List[float], List[float]]:
    """Preserve dense pulse-region sampling while keeping multi-day constant-current tails snappy."""
    if not xs:
        return xs, ys
    if (
        pulse_zoom_end_min is None
        or not math.isfinite(pulse_zoom_end_min)
        or pulse_zoom_end_min <= 0.0
        or max(xs) <= pulse_zoom_end_min * 1.05
    ):
        return _downsample_trace_extrema(xs, ys, max_points=max_zoom_points + max_tail_points)

    hx: List[float] = []
    hy: List[float] = []
    tx: List[float] = []
    ty: List[float] = []
    for x, y in zip(xs, ys):
        if x <= pulse_zoom_end_min:
            hx.append(x)
            hy.append(y)
        else:
            tx.append(x)
            ty.append(y)
    hx_d, hy_d = _downsample_trace_extrema(hx, hy, max_points=max_zoom_points) if hx else ([], [])
    tx_d, ty_d = _downsample_trace_extrema(tx, ty, max_points=max_tail_points) if tx else ([], [])
    return hx_d + tx_d, hy_d + ty_d

