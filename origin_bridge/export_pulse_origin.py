#!/usr/bin/env python3
"""Generate publication-ready OriginPro (.opju) workbooks for ElectrochemMaster GITT & DCR.

Graph architecture (domain-differentiated from EIS, avoiding visual homogenization):
- GITT section (when `gitt_samples` is non-empty):
  1. `G1GittTrace`   (GITT_Full_Trace):        Full E-t discharge profile (discrete palette)
  2. `G2GittDli`     (GITT_MedianV_DLi):       Median Voltage (high->low) vs D_Li (log10 Y-axis, inverted 1E-15 top -> 1E-10 bottom by default),
                                               discrete high-contrast palette + differentiated geometric symbols
                                               (NO Common Voltage Window duplicate chart per user specification)
  3. `G3Pulse1..N`   (GITT_Pulse_<Sample>):    Representative single pulse anatomy (full Pre-rest + Pulse + Post-rest 3-segment view, 0 ~ T_total min)
  4. `G4Tau1..N`     (GITT_SqrtTau_<Sample>):  Raw E vs tau^(1/2) + short-time linear diffusion fit (4 cols/sample in `GittTauData`)
- DCR section (when `dcr_samples` is non-empty):
  1. `D1DcrTrace`     (DCR_Voltage_Profile):     Full discharge E-t trace
  2. `D1bDcrPulseZoom`(DCR_Pulse_Window_Zoom):   Zoomed E-t comparison across the 4 two-current DCR pulse cycles
  3. `D2DcrBar`       (DCR_Grouped_Bar):         Grouped column chart across 50/150/250/350 min (or event steps)
  4. `D3DcrTrend`     (DCR_Evolution_Line):      Line + differentiated symbol comparison across discharge time
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any, Dict

_BRIDGE_DIR = str(Path(__file__).resolve().parent)
if _BRIDGE_DIR not in sys.path:
    sys.path.insert(0, _BRIDGE_DIR)

from origin_styles import (
    cleanup_staged_opju,
    finalize_staged_opju,
    origin_lock,
    resolve_style_preset,
    staged_opju_path,
    win_path,
)
from pulse_data import (  # noqa: F401 - preserved for direct helper callers/tests
    _clean_dcr_series,
    _clean_dli_series,
    _clean_positive_y,
    _clean_xy,
    _contrast_fit_hex,
    _downsample_dcr_trace,
    _downsample_trace_extrema,
    _format_tau_eq_origin,
    _format_tau_eq_plain,
    _format_tau_slope,
    _linear_ols,
    _safe_long_suffix,
    _sample_polyline,
    _select_first_five_tau_fit,
    _select_short_time_diffusion_fit,
    _split_polarity_runs,
)
from pulse_dcr import _build_dcr_section
from pulse_gitt import _add_tau_equation_callout, _build_gitt_section  # noqa: F401


def build_pulse_origin_project(payload: Dict[str, Any], out_opju: Path) -> str:
    import originpro as op

    scope = str(payload.get("scope") or "project").strip().lower()
    gitt_samples = payload.get("gitt_samples") or []
    dcr_samples = payload.get("dcr_samples") or []
    raw_rev_dli = payload.get("reverse_dli_y", True)
    reverse_dli_y = True if raw_rev_dli is None else bool(raw_rev_dli)

    if scope == "gitt":
        dcr_samples = []
    elif scope == "dcr":
        gitt_samples = []

    if not gitt_samples and not dcr_samples:
        raise ValueError("No GITT or DCR datasets provided for Origin export.")

    preset = resolve_style_preset(
        payload.get("style_preset"),
        default_key="classic_heavy",
        font_override=payload.get("plot_font"),
    )

    out_p = out_opju.resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)
    tmp_p = staged_opju_path(out_p)

    try:
        with origin_lock():
            op.set_show(False)
            try:
                op.new()
                op.pe.cd("/")

                if gitt_samples:
                    _build_gitt_section(op, gitt_samples, preset, reverse_dli_y=reverse_dli_y)
                    op.pe.cd("/")

                if dcr_samples:
                    _build_dcr_section(op, dcr_samples, preset)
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


def main() -> int:
    parser = argparse.ArgumentParser(description="Build ElectrochemMaster GITT & DCR OriginPro project (.opju)")
    parser.add_argument("--input", required=True, help="Input JSON payload path")
    parser.add_argument("--output", required=True, help="Output .opju path")
    args = parser.parse_args()

    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    saved = build_pulse_origin_project(payload, Path(args.output))
    print(json.dumps({"ok": True, "output": saved}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
