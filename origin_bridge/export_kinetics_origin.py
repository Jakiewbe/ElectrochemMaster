#!/usr/bin/env python3
"""Generate publication-ready OriginPro (.opju) workbooks for ElectrochemMaster Kinetics & Derived Analysis.

Project Explorer folder architecture (strict worksheet-to-graph binding):
- `/Cycling_ICA`     : `CycSummary` + `G1CycRet`, optional `CycRateStages`, `CycVqOverlay` + `G2CycVq`, `CycIcaDva` + `G3CycIca`
- `/CV_Dunn`         : `CvLoops` + `G1CvLoop`, `CvPowerLaw` + `G2CvBval`, `CvDunnGrid` + `G3CvDunn`, `CvRandles` + `G4CvRs`
- `/Transference_BV` : `BvPolTrace` + `G1BvIt`, optional `BvNyquist` + `G2BvNyq`, `BvSummary`
- `/PITT_Diffusion`  : `PittSteps` + `G1PittDiff`, `PittRepStep` + `G2PittCot` + `G3PittEig`
- `/CrossModal_Joint`: `CmCondArrh` + `G1CmArrh`, `CmMultiDiff` + `G2CmDiff`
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

from kinetics_cross_modal import _build_cross_modal_section, has_cross_modal_payload
from kinetics_cv import _build_cv_section, has_cv_payload
from kinetics_cycling import _build_cycling_section, has_cycling_payload
from kinetics_transient import (
    _build_pitt_section,
    _build_transference_section,
    has_pitt_payload,
    has_transference_payload,
)
from origin_styles import (
    cleanup_staged_opju,
    finalize_staged_opju,
    origin_lock,
    resolve_style_preset,
    staged_opju_path,
    win_path,
)

_EMPTY_MSG = "No kinetics or derived datasets provided for Origin export."


def _enter_pe_folder(op: Any, folder_path: str) -> None:
    """Create (if absent) and enter a top-level Project Explorer subfolder from `/`."""
    op.pe.cd("/")
    clean = folder_path.strip("/")
    if not clean:
        return
    mkdir_fn = getattr(op.pe, "mkdir", None)
    created = ""
    if callable(mkdir_fn):
        try:
            res = mkdir_fn(clean, True)
            if isinstance(res, str):
                created = res.strip()
        except TypeError:
            res = mkdir_fn(clean)
            if isinstance(res, str):
                created = res.strip()
    target = created if created else f"/{clean}"
    op.pe.cd(target)


def _extract_sections(payload: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError(_EMPTY_MSG)
    scope = str(payload.get("scope") or "project").strip().lower()
    transient_grp = payload.get("transient") if isinstance(payload.get("transient"), dict) else {}

    sections: Dict[str, Any] = {
        "cycling": payload.get("cycling"),
        "cv": payload.get("cv"),
        "transference": (
            payload.get("transference")
            if payload.get("transference") is not None
            else transient_grp.get("transference")
        ),
        "pitt": (
            payload.get("pitt")
            if payload.get("pitt") is not None
            else transient_grp.get("pitt")
        ),
        "cross_modal": (
            payload.get("cross_modal")
            if payload.get("cross_modal") is not None
            else (
                payload.get("crossModal")
                if payload.get("crossModal") is not None
                else transient_grp.get("cross_modal")
            )
        ),
    }

    if scope in sections:
        for key in list(sections.keys()):
            if key != scope:
                sections[key] = None
    return sections


def build_kinetics_origin_project(payload: Dict[str, Any], out_opju: Path) -> str:
    import originpro as op

    sections = _extract_sections(payload)
    do_cycling = has_cycling_payload(sections["cycling"])
    do_cv = has_cv_payload(sections["cv"])
    do_bv = has_transference_payload(sections["transference"])
    do_pitt = has_pitt_payload(sections["pitt"])
    do_cm = has_cross_modal_payload(sections["cross_modal"])

    if not (do_cycling or do_cv or do_bv or do_pitt or do_cm):
        raise ValueError(_EMPTY_MSG)

    style_key = payload.get("style_preset")
    if style_key is None:
        style_key = payload.get("stylePreset")
    font_override = payload.get("plot_font")
    if font_override is None:
        font_override = payload.get("plotFont")

    preset = resolve_style_preset(
        style_key,
        default_key="classic_heavy",
        font_override=font_override,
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
                built_count = 0

                if do_cycling:
                    _enter_pe_folder(op, "/Cycling_ICA")
                    built_count += _build_cycling_section(op, sections["cycling"], preset)
                    op.pe.cd("/")

                if do_cv:
                    _enter_pe_folder(op, "/CV_Dunn")
                    built_count += _build_cv_section(op, sections["cv"], preset)
                    op.pe.cd("/")

                if do_bv:
                    _enter_pe_folder(op, "/Transference_BV")
                    built_count += _build_transference_section(op, sections["transference"], preset)
                    op.pe.cd("/")

                if do_pitt:
                    _enter_pe_folder(op, "/PITT_Diffusion")
                    built_count += _build_pitt_section(op, sections["pitt"], preset)
                    op.pe.cd("/")

                if do_cm:
                    _enter_pe_folder(op, "/CrossModal_Joint")
                    built_count += _build_cross_modal_section(op, sections["cross_modal"], preset)
                    op.pe.cd("/")

                if built_count <= 0:
                    raise ValueError(_EMPTY_MSG)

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
    parser = argparse.ArgumentParser(
        description="Build ElectrochemMaster Kinetics & Derived OriginPro project (.opju)"
    )
    parser.add_argument("--input", required=True, help="Input JSON payload path")
    parser.add_argument("--output", required=True, help="Output .opju path")
    args = parser.parse_args()

    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    saved = build_kinetics_origin_project(payload, Path(args.output))
    print(json.dumps({"ok": True, "output": saved}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
