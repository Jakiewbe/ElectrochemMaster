"""Independent multi-chemistry Python physics Oracle for ElectrochemMaster.

Pure standard-library implementation (Python 3.7+) that never imports any
production TypeScript module. Recomputes first-principles GITT (single-side
planar, double-side planar, spherical particle, two-phase plateau diagnostics,
and model-free polarization companions) and DCR (single-pulse with nanosecond
tolerance matching and bidirectional HPPC discharge/charge differential DCR).

Usage:
    python tests/oracles/multi_chemistry_oracle.py --emit
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from typing import Any, Dict, List, Optional, Tuple

NANOSECONDS_PER_SECOND = 1_000_000_000


def _median(values: List[float]) -> float:
    if not values:
        raise ValueError("median requires at least one value")
    return float(statistics.median(values))


def theil_sen_endpoint(points: List[Tuple[float, float]]) -> float:
    """Computes Theil-Sen regression on (t, V) and evaluates at the last t."""
    n = len(points)
    if n < 2:
        raise ValueError("Theil-Sen requires at least two points")
    t0 = points[0][0]
    x = [t - t0 for t, _ in points]
    y = [v for _, v in points]
    slopes: List[float] = []
    for i in range(n - 1):
        for j in range(i + 1, n):
            dx = x[j] - x[i]
            if dx != 0.0:
                slopes.append((y[j] - y[i]) / dx)
    if not slopes:
        raise ValueError("Theil-Sen x values are singular")
    slope = _median(slopes)
    intercept = _median([y[i] - slope * x[i] for i in range(n)])
    return intercept + slope * x[-1]


def estimate_rest_end(rows: List[Dict[str, Any]]) -> float:
    """Matches the formal rest-tail window min(duration, max(60 s, 20% duration))."""
    by_tick: Dict[int, List[float]] = {}
    for row in rows:
        t_ns = int(row["elapsedTimeTicks"]) * int(row["timeResolutionNs"])
        by_tick.setdefault(t_ns, []).append(float(row["voltageV"]))
    ticks = sorted((t_ns, math.fsum(vs) / len(vs)) for t_ns, vs in by_tick.items())
    first_ns = ticks[0][0]
    last_ns = ticks[-1][0]
    duration_s = max(0.0, (last_ns - first_ns) / NANOSECONDS_PER_SECOND)
    requested_tail_s = max(60.0, duration_s * 0.2)
    effective_tail_s = min(duration_s, requested_tail_s)
    tail_start_ns = last_ns - int(round(effective_tail_s * NANOSECONDS_PER_SECOND))
    tail = [
        ((t_ns - first_ns) / NANOSECONDS_PER_SECOND, v)
        for t_ns, v in ticks
        if t_ns >= tail_start_ns
    ]
    return theil_sen_endpoint(tail)


def ols_slope_and_r2(points: List[Tuple[float, float]]) -> Tuple[float, float, float]:
    n = len(points)
    if n < 2:
        raise ValueError("OLS requires at least two points")
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    mx = math.fsum(xs) / n
    my = math.fsum(ys) / n
    sxx = math.fsum((x - mx) ** 2 for x in xs)
    sxy = math.fsum((x - mx) * (y - my) for x, y in points)
    slope = sxy / sxx
    intercept = my - slope * mx
    sse = math.fsum((y - (intercept + slope * x)) ** 2 for x, y in points)
    sst = math.fsum((y - my) ** 2 for y in ys)
    r2 = 1.0 if sst == 0.0 and sse == 0.0 else 1.0 - sse / sst
    return slope, intercept, r2


def compute_gitt_scenario(scenario: Dict[str, Any]) -> Dict[str, Any]:
    mat = scenario["material"]
    cfg = scenario["config"]
    mode = cfg.get("diffusionGeometryMode", "planar_equivalent")
    coated_sides = int(cfg.get("coatedSides", 1))
    particle_radius_um = cfg.get("particleRadiusUm")

    diameter_cm = float(cfg.get("electrodeDiameterCm", 0.0))
    single_face_area_cm2 = (
        math.pi * (diameter_cm / 2.0) ** 2 if diameter_cm > 0.0 else None
    )

    planar_thickness_cm: Optional[float] = None
    active_mass_g = float(cfg.get("activeMassG", 0.0))
    molar_mass = float(mat["molarMassGPerMol"])
    molar_volume = float(mat["molarVolumeCm3PerMol"])
    if (
        single_face_area_cm2 is not None
        and active_mass_g > 0.0
        and molar_mass > 0.0
        and molar_volume > 0.0
    ):
        total_area_cm2 = single_face_area_cm2 * coated_sides
        planar_thickness_cm = (active_mass_g * molar_volume) / (molar_mass * total_area_cm2)

    if mode == "spherical_particle":
        r_s_cm = float(particle_radius_um) * 1e-4
        char_length_cm = r_s_cm / 3.0
        fourier_length_cm = r_s_cm
        model_family = "WEPPNER_HUGGINS_SPHERICAL"
        calc_method = "wh_spherical_manual_endpoint"
    else:
        assert planar_thickness_cm is not None
        char_length_cm = planar_thickness_cm
        fourier_length_cm = planar_thickness_cm
        model_family = "WEPPNER_HUGGINS_PLANAR"
        calc_method = "wh_planar_manual_endpoint"

    pre_rest_end_v = estimate_rest_end(scenario["preRestRows"])
    post_rest_end_v = estimate_rest_end(scenario["postRestRows"])
    delta_es_v = post_rest_end_v - pre_rest_end_v

    pulse_rows = scenario["pulseRows"]
    by_step_tick: Dict[int, List[Tuple[float, float]]] = {}
    for row in pulse_rows:
        t_ns = int(row["stepElapsedTimeTicks"]) * int(row["timeResolutionNs"])
        by_step_tick.setdefault(t_ns, []).append((float(row["voltageV"]), float(row["currentA"])))
    timeline = sorted(
        (
            t_ns / NANOSECONDS_PER_SECOND,
            math.fsum(v for v, _ in items) / len(items),
            math.fsum(c for _, c in items) / len(items),
        )
        for t_ns, items in by_step_tick.items()
    )

    t0_point = next(pt for pt in timeline if pt[0] == 0.0)
    pulse_end_point = timeline[-1]
    pulse_duration_s = pulse_end_point[0]
    pulse_t0_v = t0_point[1]
    pulse_end_v = pulse_end_point[1]
    delta_et_v = pulse_end_v - pulse_t0_v
    median_current_a = _median([pt[2] for pt in timeline])

    d_endpoint = (
        (4.0 / (math.pi * pulse_duration_s))
        * (char_length_cm ** 2)
        * ((delta_es_v / delta_et_v) ** 2)
    )

    # First 5 positive-time points for auxiliary regression
    pos_points = [(t, v) for t, v, _ in timeline if t > 0.0][:5]
    slope, intercept, r2 = ols_slope_and_r2([(math.sqrt(t), v) for t, v in pos_points])
    d_regression = (4.0 / math.pi) * (
        (char_length_cm * delta_es_v) / (pulse_duration_s * slope)
    ) ** 2
    fit_end_s = pos_points[-1][0]

    fo_pulse = (d_endpoint * pulse_duration_s) / (fourier_length_cm ** 2)
    fo_fit = (d_endpoint * fit_end_s) / (fourier_length_cm ** 2)

    ir_drop_v = pulse_t0_v - pre_rest_end_v
    polarization_overpotential_v = abs(delta_et_v - delta_es_v)
    apparent_pulse_resistance_ohm = abs(pulse_end_v - pre_rest_end_v) / abs(median_current_a)

    noise_floor_v = float(cfg.get("voltageResolutionV") or 0.0)
    two_phase_dominant = bool(mat.get("twoPhaseDominant", False))
    two_phase_plateau_suspected = (
        (abs(delta_es_v) < max(3.0 * noise_floor_v, 0.0015) and abs(delta_et_v) >= max(5.0 * noise_floor_v, 0.005))
        or (two_phase_dominant and abs(delta_et_v) > 0.0 and abs(delta_es_v / delta_et_v) < 0.04)
    )

    return {
        "modelFamily": model_family,
        "calculationMethod": calc_method,
        "singleFaceAreaCm2": single_face_area_cm2,
        "activeMaterialEquivalentThicknessCm": planar_thickness_cm,
        "characteristicDiffusionLengthCm": char_length_cm,
        "preRestEndPotentialV": pre_rest_end_v,
        "postRestEndPotentialV": post_rest_end_v,
        "deltaEsV": delta_es_v,
        "deltaEtV": delta_et_v,
        "metricValueCm2PerS": d_endpoint,
        "regressionCandidateMetricValueCm2PerS": d_regression,
        "fitSlopeVPerSqrtS": slope,
        "fitInterceptV": intercept,
        "fitRSquared": r2,
        "dimensionlessPulseTime": fo_pulse,
        "dimensionlessFitTime": fo_fit,
        "irDropV": ir_drop_v,
        "polarizationOverpotentialV": polarization_overpotential_v,
        "apparentPulseResistanceOhm": apparent_pulse_resistance_ohm,
        "twoPhasePlateauSuspected": two_phase_plateau_suspected,
    }


def compute_single_pulse_dcr(event: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    rest_rows = sorted(
        event["preRestRows"],
        key=lambda r: (int(r["elapsedTimeTicks"]) * int(r["timeResolutionNs"]), int(r["recordSequence"])),
    )
    baseline = rest_rows[-1]
    base_v = float(baseline["voltageV"])
    base_i = float(baseline["currentA"])

    by_offset_ns: Dict[int, List[Tuple[float, float]]] = {}
    for r in event["pulseRows"]:
        offset_ns = int(r["stepElapsedTimeTicks"]) * int(r["timeResolutionNs"])
        by_offset_ns.setdefault(offset_ns, []).append((float(r["voltageV"]), float(r["currentA"])))

    points = [
        {
            "offsetNs": offset_ns,
            "voltageV": math.fsum(v for v, _ in items) / len(items),
            "currentA": math.fsum(c for _, c in items) / len(items),
        }
        for offset_ns, items in sorted(by_offset_ns.items(), key=lambda kv: kv[0])
    ]

    results: Dict[str, Dict[str, Any]] = {}
    for req in event["requests"]:
        kind = req["kind"]
        label = "DCR_first_sample" if kind == "first_sample" else req["label"]
        selected: Optional[Dict[str, Any]] = None
        if kind == "first_sample":
            selected = points[0]
        elif kind == "pulse_terminal":
            selected = points[-1]
        elif kind == "exact_time":
            target_ns = int(req["offsetTicks"]) * int(req["offsetResolutionNs"])
            tol_ns = int(req.get("toleranceNs", 0))
            if tol_ns > 0:
                best_diff: Optional[int] = None
                for pt in points:
                    diff = abs(pt["offsetNs"] - target_ns)
                    if diff <= tol_ns and (best_diff is None or diff < best_diff):
                        selected = pt
                        best_diff = diff
            else:
                for pt in points:
                    if pt["offsetNs"] == target_ns:
                        selected = pt
                        break
        if selected is None:
            results[label] = {"calculationState": "not_computable", "resistanceOhm": None}
        else:
            dv = selected["voltageV"] - base_v
            di = selected["currentA"] - base_i
            r_ohm = dv / di
            results[label] = {
                "calculationState": "computed",
                "actualElapsedFromTransitionS": selected["offsetNs"] / NANOSECONDS_PER_SECOND,
                "deltaVoltageV": dv,
                "deltaCurrentA": di,
                "resistanceOhm": r_ohm,
                "ocvBaselineV": event.get("ocvBaselineV", base_v),
            }
    return results


def compute_differential_dcr(event: Dict[str, Any]) -> Dict[str, Any]:
    small_rows = sorted(
        event["smallDischargeRows"],
        key=lambda r: (int(r["elapsedTimeTicks"]) * int(r["timeResolutionNs"]), int(r["recordSequence"])),
    )
    large_rows = sorted(
        event["largeDischargeRows"],
        key=lambda r: (int(r["elapsedTimeTicks"]) * int(r["timeResolutionNs"]), int(r["recordSequence"])),
    )
    small_i = _median([float(r["currentA"]) for r in small_rows])
    large_i = _median([float(r["currentA"]) for r in large_rows])
    small_v = float(small_rows[-1]["voltageV"])
    large_v = float(large_rows[-1]["voltageV"])
    dv = small_v - large_v
    di = small_i - large_i
    return {
        "smallCurrentA": small_i,
        "largeCurrentA": large_i,
        "smallTerminalVoltageV": small_v,
        "largeTerminalVoltageV": large_v,
        "deltaVoltageV": dv,
        "deltaCurrentA": di,
        "resistanceOhm": dv / di,
    }


def _make_gitt_rows(
    step_prefix: str,
    pre_v: float,
    pulse_t0_v: float,
    pulse_slope: float,
    post_v: float,
    current_a: float,
    step_type: str,
    pulse_times_s: List[int],
    curvature_v_per_s: float = 0.0,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    seq = 1
    pre_rows: List[Dict[str, Any]] = []
    for t in range(0, 101, 10):
        pre_rows.append(
            {
                "rowId": f"{step_prefix}-pre-{seq}",
                "elapsedTimeTicks": t,
                "stepElapsedTimeTicks": t,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": seq,
                "voltageV": pre_v,
                "currentA": 0.0,
                "analysisStepId": f"{step_prefix}-pre",
                "canonicalStepType": "rest",
            }
        )
        seq += 1

    pulse_rows: List[Dict[str, Any]] = []
    for t in pulse_times_s:
        v = pulse_t0_v + pulse_slope * math.sqrt(t) + curvature_v_per_s * t
        pulse_rows.append(
            {
                "rowId": f"{step_prefix}-pulse-{seq}",
                "elapsedTimeTicks": 100 + t,
                "stepElapsedTimeTicks": t,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": seq,
                "voltageV": v,
                "currentA": current_a,
                "analysisStepId": f"{step_prefix}-pulse",
                "canonicalStepType": step_type,
            }
        )
        seq += 1

    post_rows: List[Dict[str, Any]] = []
    tau = pulse_times_s[-1]
    for t in range(0, 101, 10):
        post_rows.append(
            {
                "rowId": f"{step_prefix}-post-{seq}",
                "elapsedTimeTicks": 100 + tau + t,
                "stepElapsedTimeTicks": t,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": seq,
                "voltageV": post_v,
                "currentA": 0.0,
                "analysisStepId": f"{step_prefix}-post",
                "canonicalStepType": "rest",
            }
        )
        seq += 1

    return pre_rows, pulse_rows, post_rows


def build_scenarios() -> Dict[str, Any]:
    pulse_times_600 = [0, 1, 2, 3, 4, 5, 10, 20, 40, 60, 120, 300, 600]

    # 1. NCM811 planar single-sided & double-sided
    ncm_material = {
        "materialPresetId": "NCM811_V1",
        "materialFamily": "layered_insertion",
        "displayName": "NCM811",
        "molarMassGPerMol": 97.28,
        "densityGPerCm3": 4.75,
        "densitySource": "literature_standard_reference",
        "densityMethod": "reference_literature_preset",
        "densityStandardUncertainty": None,
        "molarVolumeCm3PerMol": 97.28 / 4.75,
        "molarVolumeAuthority": "derived_from_density",
        "theoreticalSpecificCapacityMahPerG": 275.0,
        "presetVersion": "1.0.0",
        "userOverridden": False,
        "mobileIon": "Li+",
        "electrodeRole": "cathode",
    }
    pre1, pulse1, post1 = _make_gitt_rows(
        "ncm811-planar",
        pre_v=3.700,
        pulse_t0_v=3.708,
        pulse_slope=0.0025,
        post_v=3.715,
        current_a=0.0002,
        step_type="charge",
        pulse_times_s=pulse_times_600,
    )
    ncm_single = {
        "pulseId": "ncm811-planar-1side",
        "preRestRows": pre1,
        "pulseRows": pulse1,
        "postRestRows": post1,
        "material": ncm_material,
        "config": {
            "qcPolicyId": "GITT_QC_POLICY_CFX_1_1_0",
            "currentResolutionA": 1e-7,
            "voltageResolutionV": 1e-5,
            "fitWindowOverride": None,
            "qrefAh": 0.006 * 275.0 / 1000.0,
            "activeMassG": 0.006,
            "electrodeDiameterCm": 1.2,
            "diffusionGeometryMode": "planar_equivalent",
            "coatedSides": 1,
        },
    }
    ncm_double = {
        "pulseId": "ncm811-planar-2side",
        "preRestRows": pre1,
        "pulseRows": pulse1,
        "postRestRows": post1,
        "material": ncm_material,
        "config": {
            **ncm_single["config"],
            "coatedSides": 2,
        },
    }

    # 2. NCM811 spherical particle Rs = 5 um (activeMassG = 0, no qrefAh)
    ncm_spherical = {
        "pulseId": "ncm811-spherical-5um",
        "preRestRows": pre1,
        "pulseRows": pulse1,
        "postRestRows": post1,
        "material": ncm_material,
        "config": {
            "qcPolicyId": "GITT_QC_POLICY_CFX_1_1_0",
            "currentResolutionA": 1e-7,
            "voltageResolutionV": 1e-5,
            "fitWindowOverride": None,
            "qrefAh": None,
            "activeMassG": 0.0,
            "electrodeDiameterCm": 0.0,
            "diffusionGeometryMode": "spherical_particle",
            "particleRadiusUm": 5.0,
        },
    }

    # 3. LFP 3.40 V two-phase plateau
    lfp_material = {
        "materialPresetId": "LFP_V1",
        "materialFamily": "two_phase_insertion",
        "displayName": "LFP",
        "molarMassGPerMol": 157.76,
        "densityGPerCm3": 3.60,
        "densitySource": "literature_standard_reference",
        "densityMethod": "reference_literature_preset",
        "densityStandardUncertainty": None,
        "molarVolumeCm3PerMol": 157.76 / 3.60,
        "molarVolumeAuthority": "derived_from_density",
        "theoreticalSpecificCapacityMahPerG": 170.0,
        "presetVersion": "1.0.0",
        "userOverridden": False,
        "mobileIon": "Li+",
        "electrodeRole": "cathode",
        "twoPhaseDominant": True,
    }
    pre3, pulse3, post3 = _make_gitt_rows(
        "lfp-plateau",
        pre_v=3.4000,
        pulse_t0_v=3.3720,
        pulse_slope=-0.027 / math.sqrt(600.0),
        post_v=3.3992,
        current_a=-0.0005,
        step_type="discharge",
        pulse_times_s=pulse_times_600,
    )
    lfp_plateau = {
        "pulseId": "lfp-3p40v-plateau",
        "preRestRows": pre3,
        "pulseRows": pulse3,
        "postRestRows": post3,
        "material": lfp_material,
        "config": {
            "qcPolicyId": "GITT_QC_POLICY_CFX_1_1_0",
            "currentResolutionA": 1e-7,
            "voltageResolutionV": 1e-5,
            "fitWindowOverride": None,
            "qrefAh": 0.008 * 170.0 / 1000.0,
            "activeMassG": 0.008,
            "electrodeDiameterCm": 1.2,
            "diffusionGeometryMode": "spherical_particle",
            "particleRadiusUm": 0.5,
        },
    }

    # 4. Graphite 0.08 V bidirectional lithiation (discharge) & delithiation (charge)
    graphite_material = {
        "materialPresetId": "GRAPHITE_V1",
        "materialFamily": "staged_insertion",
        "displayName": "Graphite",
        "molarMassGPerMol": 72.07,
        "densityGPerCm3": 2.26,
        "densitySource": "literature_standard_reference",
        "densityMethod": "reference_literature_preset",
        "densityStandardUncertainty": None,
        "molarVolumeCm3PerMol": 72.07 / 2.26,
        "molarVolumeAuthority": "derived_from_density",
        "theoreticalSpecificCapacityMahPerG": 372.0,
        "presetVersion": "1.0.0",
        "userOverridden": False,
        "mobileIon": "Li+",
        "electrodeRole": "anode",
        "twoPhaseDominant": True,
    }
    pre4d, pulse4d, post4d = _make_gitt_rows(
        "graphite-lithiation",
        pre_v=0.0850,
        pulse_t0_v=0.0810,
        pulse_slope=-0.0012,
        post_v=0.0842,
        current_a=-0.0001,
        step_type="discharge",
        pulse_times_s=pulse_times_600,
    )
    graphite_discharge = {
        "pulseId": "graphite-0p08v-lithiation",
        "preRestRows": pre4d,
        "pulseRows": pulse4d,
        "postRestRows": post4d,
        "material": graphite_material,
        "config": {
            "qcPolicyId": "GITT_QC_POLICY_CFX_1_1_0",
            "currentResolutionA": 1e-7,
            "voltageResolutionV": 1e-5,
            "fitWindowOverride": None,
            "qrefAh": 0.005 * 372.0 / 1000.0,
            "activeMassG": 0.005,
            "electrodeDiameterCm": 1.2,
            "diffusionGeometryMode": "planar_equivalent",
            "coatedSides": 1,
        },
    }
    pre4c, pulse4c, post4c = _make_gitt_rows(
        "graphite-delithiation",
        pre_v=0.0800,
        pulse_t0_v=0.0835,
        pulse_slope=0.0011,
        post_v=0.0808,
        current_a=0.0001,
        step_type="charge",
        pulse_times_s=pulse_times_600,
    )
    graphite_charge = {
        "pulseId": "graphite-0p08v-delithiation",
        "preRestRows": pre4c,
        "pulseRows": pulse4c,
        "postRestRows": post4c,
        "material": graphite_material,
        "config": graphite_discharge["config"],
    }

    # 5. Hard Carbon Na+ anode
    hc_material = {
        "materialPresetId": "HARD_CARBON_V1",
        "materialFamily": "disordered_carbon",
        "displayName": "Hard Carbon",
        "molarMassGPerMol": 12.01,
        "densityGPerCm3": 1.55,
        "densitySource": "literature_standard_reference",
        "densityMethod": "reference_literature_preset",
        "densityStandardUncertainty": None,
        "molarVolumeCm3PerMol": 12.01 / 1.55,
        "molarVolumeAuthority": "derived_from_density",
        "theoreticalSpecificCapacityMahPerG": 300.0,
        "presetVersion": "1.0.0",
        "userOverridden": False,
        "mobileIon": "Na+",
        "electrodeRole": "anode",
        "twoPhaseDominant": True,
    }
    pre5, pulse5, post5 = _make_gitt_rows(
        "hard-carbon-na",
        pre_v=0.2500,
        pulse_t0_v=0.2380,
        pulse_slope=-0.033 / math.sqrt(600.0),
        post_v=0.2420,
        current_a=-0.00015,
        step_type="discharge",
        pulse_times_s=pulse_times_600,
    )
    hard_carbon = {
        "pulseId": "hard-carbon-na-slope",
        "preRestRows": pre5,
        "pulseRows": pulse5,
        "postRestRows": post5,
        "material": hc_material,
        "config": {
            "qcPolicyId": "GITT_QC_POLICY_CFX_1_1_0",
            "currentResolutionA": 1e-7,
            "voltageResolutionV": 1e-5,
            "fitWindowOverride": None,
            "qrefAh": 0.004 * 300.0 / 1000.0,
            "activeMassG": 0.004,
            "electrodeDiameterCm": 1.2,
            "diffusionGeometryMode": "planar_equivalent",
            "coatedSides": 1,
        },
    }

    # 6. Single-pulse DCR with +/- 3 ms jitter + HPPC discharge/charge pair
    ms_ns = 1_000_000
    tol_ns = 250_000_000
    rest_offsets_ms = [-60_000, -45_000, -30_000, -15_000, 0]
    transition_ms = 100_000

    def _dcr_pulse_event(
        event_id: str,
        polarity: str,
        base_v: float,
        current_a: float,
        r_by_idx: List[float],
        offsets_ms: List[int],
        hppc_pair_id: str,
    ) -> Dict[str, Any]:
        pre = [
            {
                "rowId": f"{event_id}-rest-{i}",
                "elapsedTimeTicks": transition_ms + off_ms,
                "stepElapsedTimeTicks": 60_000 + off_ms,
                "timeResolutionNs": ms_ns,
                "recordSequence": i + 1,
                "voltageV": base_v,
                "currentA": 0.0,
                "analysisStepId": f"{event_id}-rest",
                "canonicalStepType": "rest",
            }
            for i, off_ms in enumerate(rest_offsets_ms)
        ]
        pulse = [
            {
                "rowId": f"{event_id}-pulse-{i}",
                "elapsedTimeTicks": transition_ms + off_ms,
                "stepElapsedTimeTicks": off_ms,
                "timeResolutionNs": ms_ns,
                "recordSequence": 100 + i,
                "voltageV": base_v + current_a * r_ohm,
                "currentA": current_a,
                "analysisStepId": f"{event_id}-pulse",
                "canonicalStepType": polarity,
            }
            for i, (off_ms, r_ohm) in enumerate(zip(offsets_ms, r_by_idx))
        ]
        requests = [
            {"kind": "first_sample"},
            {"kind": "exact_time", "offsetTicks": 1, "offsetResolutionNs": NANOSECONDS_PER_SECOND, "label": "DCR_1s", "toleranceNs": tol_ns},
            {"kind": "exact_time", "offsetTicks": 2, "offsetResolutionNs": NANOSECONDS_PER_SECOND, "label": "DCR_2s", "toleranceNs": tol_ns},
            {"kind": "exact_time", "offsetTicks": 5, "offsetResolutionNs": NANOSECONDS_PER_SECOND, "label": "DCR_5s", "toleranceNs": tol_ns},
            {"kind": "exact_time", "offsetTicks": 10, "offsetResolutionNs": NANOSECONDS_PER_SECOND, "label": "DCR_10s", "toleranceNs": tol_ns},
            {"kind": "exact_time", "offsetTicks": 18, "offsetResolutionNs": NANOSECONDS_PER_SECOND, "label": "DCR_18s", "toleranceNs": tol_ns},
            {"kind": "exact_time", "offsetTicks": 30, "offsetResolutionNs": NANOSECONDS_PER_SECOND, "label": "DCR_30s", "toleranceNs": tol_ns},
            {"kind": "pulse_terminal", "label": "DCR_pulse_end"},
        ]
        return {
            "eventId": event_id,
            "preRestRows": pre,
            "pulseRows": pulse,
            "requests": requests,
            "pulsePolarity": polarity,
            "ocvBaselineV": base_v,
            "socPrePulsePct": 50.0,
            "temperatureC": 25.0,
            "hppcPairId": hppc_pair_id,
        }

    jitter_offsets_ms = [0, 997, 2003, 4998, 10002, 17997, 29998, 30003]
    jitter_r_discharge = [0.025, 0.032, 0.036, 0.041, 0.046, 0.051, 0.056, 0.0565]
    jitter_r_charge = [0.024, 0.031, 0.035, 0.040, 0.045, 0.050, 0.055, 0.0555]

    dcr_jitter_discharge = _dcr_pulse_event(
        "hppc-soc50-discharge", "discharge", 3.720, -2.0, jitter_r_discharge, jitter_offsets_ms, "hppc-soc50"
    )
    dcr_jitter_charge = _dcr_pulse_event(
        "hppc-soc50-charge", "charge", 3.712, 1.5, jitter_r_charge, jitter_offsets_ms, "hppc-soc50"
    )

    hppc_diff_discharge = {
        "eventId": "hppc-diff-discharge",
        "smallDischargeRows": [
            {
                "rowId": "diff-d-s1",
                "elapsedTimeTicks": 10,
                "stepElapsedTimeTicks": 0,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 1,
                "voltageV": 3.68,
                "currentA": -0.5,
                "analysisStepId": "diff-d-small",
                "canonicalStepType": "discharge",
            },
            {
                "rowId": "diff-d-s2",
                "elapsedTimeTicks": 20,
                "stepElapsedTimeTicks": 10,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 2,
                "voltageV": 3.66,
                "currentA": -0.5,
                "analysisStepId": "diff-d-small",
                "canonicalStepType": "discharge",
            },
        ],
        "largeDischargeRows": [
            {
                "rowId": "diff-d-l1",
                "elapsedTimeTicks": 40,
                "stepElapsedTimeTicks": 0,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 3,
                "voltageV": 3.60,
                "currentA": -2.0,
                "analysisStepId": "diff-d-large",
                "canonicalStepType": "discharge",
            },
            {
                "rowId": "diff-d-l2",
                "elapsedTimeTicks": 50,
                "stepElapsedTimeTicks": 10,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 4,
                "voltageV": 3.57,
                "currentA": -2.0,
                "analysisStepId": "diff-d-large",
                "canonicalStepType": "discharge",
            },
        ],
        "pulsePolarity": "discharge",
        "hppcPairId": "hppc-diff-pair",
    }

    hppc_diff_charge = {
        "eventId": "hppc-diff-charge",
        "smallDischargeRows": [
            {
                "rowId": "diff-c-s1",
                "elapsedTimeTicks": 60,
                "stepElapsedTimeTicks": 0,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 5,
                "voltageV": 3.74,
                "currentA": 0.4,
                "analysisStepId": "diff-c-small",
                "canonicalStepType": "charge",
            },
            {
                "rowId": "diff-c-s2",
                "elapsedTimeTicks": 70,
                "stepElapsedTimeTicks": 10,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 6,
                "voltageV": 3.755,
                "currentA": 0.4,
                "analysisStepId": "diff-c-small",
                "canonicalStepType": "charge",
            },
        ],
        "largeDischargeRows": [
            {
                "rowId": "diff-c-l1",
                "elapsedTimeTicks": 80,
                "stepElapsedTimeTicks": 0,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 7,
                "voltageV": 3.80,
                "currentA": 1.6,
                "analysisStepId": "diff-c-large",
                "canonicalStepType": "charge",
            },
            {
                "rowId": "diff-c-l2",
                "elapsedTimeTicks": 90,
                "stepElapsedTimeTicks": 10,
                "timeResolutionNs": NANOSECONDS_PER_SECOND,
                "recordSequence": 8,
                "voltageV": 3.827,
                "currentA": 1.6,
                "analysisStepId": "diff-c-large",
                "canonicalStepType": "charge",
            },
        ],
        "pulsePolarity": "charge",
        "hppcPairId": "hppc-diff-pair",
    }

    gitt_scenarios = {
        "ncm811Planar1Side": ncm_single,
        "ncm811Planar2Side": ncm_double,
        "ncm811Spherical5um": ncm_spherical,
        "lfpTwoPhasePlateau": lfp_plateau,
        "graphiteDischarge": graphite_discharge,
        "graphiteCharge": graphite_charge,
        "hardCarbonNa": hard_carbon,
    }
    dcr_pulse_scenarios = {
        "hppcDischargeJitter": dcr_jitter_discharge,
        "hppcChargeJitter": dcr_jitter_charge,
    }
    dcr_diff_scenarios = {
        "hppcDiffDischarge": hppc_diff_discharge,
        "hppcDiffCharge": hppc_diff_charge,
    }

    return {
        "oracleVersion": "multi_chemistry_oracle_v1",
        "gitt": {
            key: {"input": scenario, "expected": compute_gitt_scenario(scenario)}
            for key, scenario in gitt_scenarios.items()
        },
        "dcrPulse": {
            key: {"input": event, "expected": compute_single_pulse_dcr(event)}
            for key, event in dcr_pulse_scenarios.items()
        },
        "dcrDifferential": {
            key: {"input": event, "expected": compute_differential_dcr(event)}
            for key, event in dcr_diff_scenarios.items()
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Independent multi-chemistry Python physics Oracle")
    parser.add_argument("--emit", action="store_true", help="emit scenario inputs and expected physics JSON")
    args = parser.parse_args()
    if not args.emit:
        parser.print_help(sys.stderr)
        return 2
    payload = build_scenarios()
    print(json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
