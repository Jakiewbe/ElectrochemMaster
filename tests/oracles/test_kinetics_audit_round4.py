"""Round-4 scientific & TS-Python OriginPro parity regression tests (B11-B15, I05)."""

from __future__ import annotations

import math
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

BRIDGE_DIR = str(Path(__file__).resolve().parents[2] / "origin_bridge")
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

import export_kinetics_origin  # noqa: E402
import export_pulse_origin  # noqa: E402
import kinetics_cross_modal  # noqa: E402
import kinetics_cv  # noqa: E402
import kinetics_transient  # noqa: E402
from test_origin_kinetics import _make_fake_originpro  # noqa: E402


class KineticsAuditRound4OriginTest(unittest.TestCase):
    def test_b11_multi_d_honors_scatter_only_flag_and_singletons(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_opju = Path(tmpdir) / "b11_cross_modal.opju"
            fake_op, state = _make_fake_originpro(save_return=True)
            payload = {
                "style_preset": "nature_clean",
                "cross_modal": {
                    "multi_d": [
                        {
                            "label": "D_PITT_cathodic",
                            "potential_v": [3.80, 3.70, 3.60],
                            "d_cm2_s": [5.0e-11, 4.2e-11, 3.8e-11],
                        },
                        {
                            "label": "D_EIS_multi_sample",
                            "potential_v": [3.65, 3.75, 3.85],
                            "d_cm2_s": [6.1e-11, 7.0e-11, 5.5e-11],
                            "scatter_only": True,
                        },
                        {
                            "label": "D_CV_single",
                            "potential_v": [3.72],
                            "d_cm2_s": [8.4e-11],
                        },
                    ]
                },
            }
            with mock.patch.dict(sys.modules, {"originpro": fake_op}):
                export_kinetics_origin.build_kinetics_origin_project(payload, out_opju)

            diff_graph = next(g for g in state["graphs"] if g.name == "G2CmDiff")
            plots = diff_graph[0].plots
            self.assertEqual(len(plots), 3)
            self.assertEqual(plots[0].ptype, "y")
            self.assertEqual(plots[1].ptype, "s")
            self.assertEqual(plots[2].ptype, "s")

    def test_b12_arrhenius_uses_ts_slope_intercept_and_filters_dirty_or_out_of_window_points(self) -> None:
        series, form = kinetics_cross_modal._extract_arrhenius_series(
            {
                "form": "standard",
                "min_temperature_c": 0.0,
                "max_temperature_c": 60.0,
                "slope": -4.2,
                "intercept": 6.5,
                "ea_ev": 0.362,
                "ea_kj_mol": 34.92,
                "r_squared": 0.9991,
                "points": [
                    {"temperature_c": -20.0, "conductivity_s_cm": 1.0e-6},  # out of window
                    {"temperature_c": 25.0, "conductivity_s_cm": 5.0e-4},
                    {"temperature_c": 50.0, "conductivity_s_cm": 1.5e-3},
                    {"temperature_c": 40.0, "conductivity_s_cm": 9.0e-2, "is_dirty": True},  # dirty
                ],
            }
        )
        self.assertEqual(form, "standard")
        self.assertEqual(len(series), 1)
        sr = series[0]
        self.assertEqual(len(sr["inv_t"]), 2)
        for x, fy in zip(sr["inv_t"], sr["fit_y"]):
            self.assertAlmostEqual(fy, 6.5 + (-4.2) * x, places=10)
        self.assertAlmostEqual(sr["ea_ev"], 0.362, places=6)

        # Explicit slope=None must NOT fabricate a fallback OLS line
        no_fit_series, _ = kinetics_cross_modal._extract_arrhenius_series(
            {
                "form": "standard",
                "slope": None,
                "intercept": None,
                "ea_ev": None,
                "points": [
                    {"temperature_c": 25.0, "conductivity_s_cm": 5.0e-4},
                    {"temperature_c": 50.0, "conductivity_s_cm": 1.5e-3},
                ],
            }
        )
        self.assertEqual(len(no_fit_series), 1)
        self.assertEqual(no_fit_series[0]["fit_y"], [])
        self.assertTrue(math.isnan(no_fit_series[0]["ea_ev"]))

    def test_b13_gitt_origin_preserves_adaptive_non_first5_fit_and_honors_tau_fit_omitted(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_opju = Path(tmpdir) / "b13_pulse.opju"
            fake_op, state = _make_fake_originpro(save_return=True)
            tx = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0]
            # Early points curved; TS adaptive window chose [3.0, 4.0, 5.0, 6.0] (not first 5!)
            ty = [3.90, 3.82, 3.79, 3.75, 3.73, 3.71, 3.69, 3.67]
            adaptive_fx = [3.0, 4.0, 5.0, 6.0]
            adaptive_slope = -0.02
            adaptive_intercept = 3.81
            adaptive_fy = [adaptive_intercept + adaptive_slope * x for x in adaptive_fx]

            payload = {
                "scope": "gitt",
                "style_preset": "acs_modern",
                "gitt_samples": [
                    {
                        "label": "AdaptiveAuto",
                        "file_name": "adaptive.csv",
                        "time_min": [0.0, 1.0, 2.0],
                        "voltage_v": [3.9, 3.7, 3.8],
                        "pulse_order": 1,
                        "pulse_start_time_min": 0.0,
                        "pulse_delta_es_v": -0.05,
                        "pulse_delta_et_v": -0.15,
                        "pulse_response": {
                            "pre_rest_time_min": [-1.0, 0.0],
                            "pre_rest_voltage_v": [3.9, 3.9],
                            "pulse_time_min": [0.0, 1.0],
                            "pulse_voltage_v": [3.85, 3.70],
                            "post_rest_time_min": [1.0, 5.0],
                            "post_rest_voltage_v": [3.75, 3.85],
                        },
                        "tau_sqrt_s": tx,
                        "tau_voltage_v": ty,
                        "tau_fit_sqrt_s": adaptive_fx,
                        "tau_fit_voltage_v": adaptive_fy,
                        "tau_fit_slope": adaptive_slope,
                        "tau_fit_intercept": adaptive_intercept,
                        "tau_fit_r2": 0.9998,
                        "tau_fit_window_label": "9-36 s",
                        "tau_fit_is_manual": False,
                        "median_voltage_v": [3.78, 3.72],
                        "d_li_cm2_s": [1.2e-10, 1.5e-10],
                    },
                    {
                        "label": "RejectedFit",
                        "file_name": "rejected.csv",
                        "time_min": [0.0, 1.0, 2.0],
                        "voltage_v": [3.9, 3.7, 3.8],
                        "pulse_order": 1,
                        "pulse_start_time_min": 0.0,
                        "pulse_delta_es_v": -0.05,
                        "pulse_delta_et_v": -0.15,
                        "pulse_response": {
                            "pre_rest_time_min": [-1.0, 0.0],
                            "pre_rest_voltage_v": [3.9, 3.9],
                            "pulse_time_min": [0.0, 1.0],
                            "pulse_voltage_v": [3.85, 3.70],
                            "post_rest_time_min": [1.0, 5.0],
                            "post_rest_voltage_v": [3.75, 3.85],
                        },
                        "tau_sqrt_s": tx,
                        "tau_voltage_v": ty,
                        "tau_fit_omitted": True,
                        "median_voltage_v": [3.78, 3.72],
                        "d_li_cm2_s": [1.2e-10, 1.5e-10],
                    },
                ],
                "dcr_samples": [],
            }
            with mock.patch.dict(sys.modules, {"originpro": fake_op}):
                export_pulse_origin.build_pulse_origin_project(payload, out_opju)

            tau_book = next(b for b in state["books"] if b.name == "GittTauData")
            wks = tau_book[0]
            # Slot 0: AdaptiveAuto must retain [3, 4, 5, 6], NOT first 5 [1..5]
            self.assertEqual(wks.columns[2]["data"], adaptive_fx)
            self.assertEqual(wks.columns[3]["data"], adaptive_fy)
            # Slot 1: RejectedFit with tau_fit_omitted=True must NOT fabricate a 5-point fit
            self.assertEqual(wks.columns[6]["data"], [])
            self.assertEqual(wks.columns[7]["data"], [])

            tau_graph_2 = next(g for g in state["graphs"] if g.name == "G4Tau2")
            self.assertEqual(len(tau_graph_2[0].plots), 1)  # raw scatter only, no fabricated line

    def test_b14_and_i05_cv_dunn_preserves_unclamped_regression_k1_k2_and_ci95_half_width(self) -> None:
        # I05: ci95_half_width is read verbatim without fallback recomputation
        pl_branches = kinetics_cv._extract_power_law_branches(
            {
                "power_law": {
                    "anodic": {
                        "scan_rate_mv_s": [1.0, 2.0, 5.0, 10.0],
                        "peak_current_ma": [0.20, 0.35, 0.72, 1.25],
                        "b_value": 0.795,
                        "ci95_half_width": 0.04123,
                        "r_squared": 0.9992,
                    }
                }
            },
            [],
        )
        self.assertEqual(len(pl_branches), 1)
        self.assertAlmostEqual(pl_branches[0]["ci95"], 0.04123, places=8)

        # B14: Overshoot peak point where i_cap_reg_ma (0.62) > total_current_ma (0.50) so i_cap_env_ma == 0.50
        v_ref = 4.0  # sqrt(v_ref) = 2.0
        k1_true = 0.155  # k1 * v_ref = 0.62 mA
        k2_true = -0.05  # k2 * sqrt(v_ref) = -0.10 mA -> OLS sum = 0.52 mA vs measured 0.50 mA
        dunn = kinetics_cv._extract_dunn_grid(
            {
                "dunn": {
                    "reference_scan_rate_mv_s": v_ref,
                    "capacitive_fraction_pct": 78.5,
                    "anodic": {
                        "potential_v": [3.4, 3.6],
                        "total_current_ma": [0.30, 0.50],
                        "i_cap_env_ma": [0.20, 0.50],
                        "capacitive_current_ma": [0.20, 0.50],
                        "i_cap_reg_ma": [0.20, 0.62],
                        "i_diff_reg_ma": [0.10, -0.10],
                        "k1": [0.05, k1_true],
                        "k2": [0.05, k2_true],
                    },
                }
            }
        )
        self.assertIsNotNone(dunn)
        assert dunn is not None
        self.assertEqual(dunn["i_cap_env"], [0.20, 0.50])
        self.assertEqual(dunn["i_cap_reg"], [0.20, 0.62])
        self.assertEqual(dunn["i_diff"], [0.10, -0.10])
        self.assertEqual(dunn["k1"], [0.05, k1_true])
        self.assertEqual(dunn["k2"], [0.05, k2_true])

    def test_b15_transference_origin_honors_null_t_plus_ideal_on_reversed_polarity_currents(self) -> None:
        bv = kinetics_transient._extract_bv_data(
            {
                "qc_status": "rejected",
                "delta_v_mv": 10.0,
                "i0_ua": -100.0,
                "iss_ua": -50.0,
                "r0_ohm": 20.0,
                "rss_ohm": 30.0,
                "t_plus_bv": None,
                "t_plus_ideal": None,
                "time_s": [0.0, 100.0, 200.0],
                "current_ua": [-100.0, -60.0, -50.0],
            }
        )
        self.assertIsNotNone(bv)
        assert bv is not None
        self.assertTrue(math.isnan(bv["t_plus"]))
        self.assertTrue(math.isnan(bv["simple_ratio"]))

        # Even on legacy payload lacking qc_status/t_plus_ideal, reversed sign relative to delta_v must be NaN
        bv_legacy_rev = kinetics_transient._extract_bv_data(
            {
                "delta_v_mv": 10.0,
                "i0_ua": -100.0,
                "iss_ua": -50.0,
                "time_s": [0.0, 100.0, 200.0],
                "current_ua": [-100.0, -60.0, -50.0],
            }
        )
        self.assertIsNotNone(bv_legacy_rev)
        assert bv_legacy_rev is not None
        self.assertTrue(math.isnan(bv_legacy_rev["simple_ratio"]))


if __name__ == "__main__":
    unittest.main()
