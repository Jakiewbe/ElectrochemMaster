"""Pure-Python unit tests for kinetics OriginPro (.opju) bridge (no OriginPro COM required)."""

from __future__ import annotations

import math
from pathlib import Path
import sys
import tempfile
import types
from typing import Any, Dict, List
import unittest
from unittest import mock

BRIDGE_DIR = str(Path(__file__).resolve().parents[2] / "origin_bridge")
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

import export_kinetics_origin  # noqa: E402


class _FakeLabel:
    def __init__(self, text: str = "") -> None:
        self.text = text
        self.fsize = 16
        self.color = 0

    def set_int(self, _k: str, _v: int) -> None:
        pass

    def remove(self) -> None:
        pass


class _FakeAxis:
    def __init__(self) -> None:
        self.scale = "linear"
        self.title = ""


class _FakePlot:
    def __init__(self, wks: "_FakeWks", coly: int, colx: int, ptype: str) -> None:
        self.wks = wks
        self.coly = coly
        self.colx = colx
        self.ptype = ptype
        self.color = 0
        self.symbol_kind = 1
        self.symbol_size = 8
        self.symbol_interior = 0
        self.cmds: List[str] = []

    def set_cmd(self, cmd: str) -> None:
        self.cmds.append(cmd)


class _FakeLayer:
    def __init__(self) -> None:
        self.plots: List[_FakePlot] = []
        self.xlim = (0.0, 1.0)
        self.ylim = (0.0, 1.0)
        self.axes = {"x": _FakeAxis(), "y": _FakeAxis(), "r": _FakeAxis()}
        self.labels: Dict[str, _FakeLabel] = {"Legend": _FakeLabel()}
        self.lt_cmds: List[str] = []

    def add_plot(self, wks: "_FakeWks", coly: int, colx: int = 0, type: str = "l") -> _FakePlot:
        p = _FakePlot(wks, coly, colx, type)
        self.plots.append(p)
        return p

    def rescale(self, *_args: Any) -> None:
        pass

    def set_xlim(self, lo: float, hi: float, *_args: Any) -> None:
        self.xlim = (lo, hi)

    def set_ylim(self, lo: float, hi: float, *_args: Any) -> None:
        self.ylim = (lo, hi)

    def axis(self, key: str) -> _FakeAxis:
        return self.axes.setdefault(key, _FakeAxis())

    def label(self, name: str) -> _FakeLabel:
        return self.labels.setdefault(name, _FakeLabel())

    def add_label(self, text: str, *_args: Any) -> _FakeLabel:
        lbl = _FakeLabel(text)
        self.labels[f"lbl_{len(self.labels)}"] = lbl
        return lbl

    def lt_exec(self, cmd: str) -> None:
        self.lt_cmds.append(cmd)


class _FakeWks:
    def __init__(self, name: str = "Sheet1") -> None:
        self.name = name
        self.cols = 0
        self.columns: Dict[int, Dict[str, Any]] = {}

    def from_list(
        self,
        col: int,
        data: List[Any],
        lname: str = "",
        units: str = "",
        comments: str = "",
        axis: str = "",
    ) -> None:
        self.columns[col] = {
            "data": list(data),
            "lname": lname,
            "units": units,
            "comments": comments,
            "axis": axis,
        }
        if col + 1 > self.cols:
            self.cols = col + 1


class _FakeBook:
    def __init__(self, lname: str) -> None:
        self.lname = lname
        self.name = lname[:10]
        self.sheets = [_FakeWks(self.name)]

    def __getitem__(self, idx: int) -> _FakeWks:
        while len(self.sheets) <= idx:
            self.sheets.append(_FakeWks(f"Sheet{len(self.sheets) + 1}"))
        return self.sheets[idx]

    def add_sheet(self, name: str = "Sheet") -> _FakeWks:
        s = _FakeWks(name)
        self.sheets.append(s)
        return s


class _FakeGraph:
    def __init__(self, lname: str) -> None:
        self.lname = lname
        self.name = lname[:10]
        self.layers = [_FakeLayer(), _FakeLayer()]

    def __getitem__(self, idx: int) -> _FakeLayer:
        while len(self.layers) <= idx:
            self.layers.append(_FakeLayer())
        return self.layers[idx]

    def lt_exec(self, _cmd: str) -> None:
        pass


def _make_fake_originpro(save_return: bool = True) -> tuple[types.ModuleType, Dict[str, Any]]:
    state: Dict[str, Any] = {
        "books": [],
        "graphs": [],
        "folders": [],
        "saved_paths": [],
        "exited": False,
    }
    mod = types.ModuleType("originpro")
    mod.set_show = lambda _flag: None
    mod.new = lambda: None
    mod.ocolor = lambda *_args: 0x112233
    mod.lt_exec = lambda _cmd: None

    def new_book(_kind: str = "w", lname: str = "Book") -> _FakeBook:
        b = _FakeBook(lname)
        state["books"].append(b)
        return b

    def new_graph(lname: str = "Graph", template: str = "origin") -> _FakeGraph:
        _ = template
        g = _FakeGraph(lname)
        state["graphs"].append(g)
        return g

    def save(dest: str) -> bool:
        state["saved_paths"].append(dest)
        Path(dest).write_bytes(b"FAKE_KINETICS_OPJU_V1")
        return save_return

    def exit_fn() -> None:
        state["exited"] = True

    def mkdir_fn(name: str, *_args: Any) -> str:
        folder = f"/{name.strip('/')}"
        state["folders"].append(folder)
        return folder

    mod.new_book = new_book
    mod.new_graph = new_graph
    mod.save = save
    mod.exit = exit_fn
    mod.pe = types.SimpleNamespace(cd=lambda _p: None, mkdir=mkdir_fn)
    return mod, state


def _sample_full_payload(style_preset: str = "acs_modern") -> Dict[str, Any]:
    return {
        "style_preset": style_preset,
        "cycling": {
            "capacity_unit": "mAh/g",
            "cycle_rows": [
                {"cycle_number": 1, "q_charge": 185.0, "q_discharge": 168.0, "ce_pct": 90.81, "retention_pct": 100.0},
                {"cycle_number": 2, "q_charge": 170.0, "q_discharge": 167.2, "ce_pct": 98.35, "retention_pct": 99.52},
                {"cycle_number": 5, "q_charge": 166.0, "q_discharge": 165.0, "ce_pct": 99.40, "retention_pct": 98.21},
            ],
            "rate_stages": [
                {"stage_number": 1, "c_rate_label": "0.2C", "mean_capacity": 167.5, "retention_pct": 100.0},
                {"stage_number": 2, "c_rate_label": "1C", "mean_capacity": 148.2, "retention_pct": 88.48},
            ],
            "voltage_profiles": [
                {"cycle_number": 1, "polarity": "charge", "capacity": [0.0, 80.0, 168.0], "voltage_v": [3.0, 3.75, 4.2]},
                {"cycle_number": 1, "polarity": "discharge", "capacity": [0.0, 85.0, 168.0], "voltage_v": [4.2, 3.70, 3.0]},
            ],
            "ica_curves": [
                {
                    "cycle_number": 1,
                    "polarity": "charge",
                    "voltage_v": [3.4, 3.6, 3.75, 3.9, 4.1],
                    "dq_dv": [20.0, 85.0, 310.0, 90.0, 25.0],
                    "q_grid": [10.0, 60.0, 120.0, 160.0],
                    "dv_dq": [0.012, 0.004, 0.009, 0.02],
                }
            ],
        },
        "cv": {
            "curves": [
                {"label": "1 mV/s", "scan_rate_mv_s": 1.0, "potential_v": [3.0, 3.5, 4.0, 3.5, 3.0], "current_ma": [-0.05, 0.42, 0.10, -0.38, -0.05]},
                {"label": "2 mV/s", "scan_rate_mv_s": 2.0, "potential_v": [3.0, 3.5, 4.0, 3.5, 3.0], "current_ma": [-0.08, 0.65, 0.16, -0.60, -0.08]},
                {"label": "5 mV/s", "scan_rate_mv_s": 5.0, "potential_v": [3.0, 3.5, 4.0, 3.5, 3.0], "current_ma": [-0.15, 1.18, 0.30, -1.10, -0.15]},
            ],
            "b_value": {
                "anodic": {
                    "scan_rate_mv_s": [1.0, 2.0, 5.0],
                    "peak_current_ma": [0.42, 0.65, 1.18],
                    "b_value": 0.64,
                    "ci95_half_width": 0.05,
                    "r_squared": 0.998,
                }
            },
            "dunn": {
                "reference_scan_rate_mv_s": 2.0,
                "bounded_cap_pct": 58.4,
                "potential_v": [3.2, 3.4, 3.6, 3.8],
                "i_total_anodic_ma": [0.12, 0.55, 0.48, 0.20],
                "i_cap_anodic_ma": [0.09, 0.28, 0.26, 0.15],
                "i_total_cathodic_ma": [-0.11, -0.50, -0.44, -0.18],
                "i_cap_cathodic_ma": [-0.08, -0.26, -0.24, -0.14],
            },
            "randles_sevcik": {
                "anodic": {
                    "scan_rate_v_s": [0.001, 0.002, 0.005],
                    "peak_current_ma": [0.42, 0.65, 1.18],
                    "d_cv_cm2_s": 2.4e-10,
                    "r_squared": 0.995,
                }
            },
        },
        "transference": {
            "delta_v_mv": 10.0,
            "i0_ua": 100.0,
            "iss_ua": 50.0,
            "r0_ohm": 20.0,
            "rss_ohm": 40.0,
            "t_plus_bv": 0.5,
            "time_s": [0.0, 60.0, 300.0, 900.0, 1800.0, 3600.0, float("nan")],
            "current_ua": [100.0, 74.0, 58.0, 51.5, 50.2, 50.0, float("inf")],
            "ss_start_s": 1800.0,
            "ss_end_s": 3600.0,
            "before_eis": {"z_real_ohm": [10.0, 20.0, 30.0], "z_imag_ohm": [-0.5, -8.0, -0.8]},
            "after_eis": {"z_real_ohm": [10.0, 30.0, 50.0], "z_imag_ohm": [-0.6, -16.0, -1.2]},
        },
        "pitt": {
            "steps": [
                {"step_number": 1, "potential_v": 3.70, "d_short_cm2_s": 4.2e-11, "d_long_cm2_s": 3.9e-11},
                {"step_number": 2, "potential_v": 3.80, "d_short_cm2_s": 8.5e-11, "d_long_cm2_s": 8.1e-11},
                {"step_number": 3, "potential_v": 3.90, "d_short_cm2_s": 6.1e-11, "d_long_cm2_s": None},
            ],
            "representative_step": {
                "label": "Step 2 (3.80 V)",
                "tau_s": [1.0, 4.0, 9.0, 25.0, 64.0, 144.0, 256.0],
                "current_ma": [0.60, 0.30, 0.20, 0.118, 0.065, 0.028, 0.011],
                "cottrell_start_s": 1.0,
                "cottrell_end_s": 25.0,
                "eigenmode_start_s": 64.0,
                "eigenmode_end_s": 256.0,
            },
        },
        "cross_modal": {
            "conductivity_arrhenius": {
                "form": "modified",
                "points": [
                    {"temperature_c": 0.0, "conductivity_s_cm": 1.2e-4},
                    {"temperature_c": 25.0, "conductivity_s_cm": 4.8e-4},
                    {"temperature_c": 45.0, "conductivity_s_cm": 1.1e-3},
                    {"temperature_c": 60.0, "conductivity_s_cm": 1.9e-3},
                ],
            },
            "multi_d": [
                {"label": "D_GITT", "potential_v": [3.70, 3.80, 3.90], "d_cm2_s": [4.0e-11, 8.2e-11, 6.0e-11]},
                {"label": "D_PITT", "potential_v": [3.70, 3.80, 3.90], "d_cm2_s": [4.2e-11, 8.5e-11, 6.1e-11]},
                {"label": "D_EIS", "potential_v": [3.75, 3.85], "d_cm2_s": [6.5e-11, 7.4e-11]},
            ],
        },
    }


class KineticsOriginBridgeTest(unittest.TestCase):
    def test_builds_all_five_sections_across_all_three_style_presets_and_cleans_nan(self) -> None:
        for preset_key in ("classic_heavy", "acs_modern", "nature_clean"):
            with self.subTest(preset=preset_key), tempfile.TemporaryDirectory() as tmpdir:
                out_opju = Path(tmpdir) / f"kinetics_{preset_key}.opju"
                fake_op, state = _make_fake_originpro(save_return=True)
                payload = _sample_full_payload(style_preset=preset_key)
                with mock.patch.dict(sys.modules, {"originpro": fake_op}):
                    saved = export_kinetics_origin.build_kinetics_origin_project(payload, out_opju)

                self.assertEqual(Path(saved), out_opju.resolve())
                self.assertTrue(out_opju.is_file())
                self.assertEqual(out_opju.read_bytes(), b"FAKE_KINETICS_OPJU_V1")
                self.assertTrue(state["exited"])
                self.assertEqual(
                    state["folders"],
                    ["/Cycling_ICA", "/CV_Dunn", "/Transference_BV", "/PITT_Diffusion", "/CrossModal_Joint"],
                )
                self.assertGreaterEqual(len(state["books"]), 10)
                self.assertGreaterEqual(len(state["graphs"]), 10)
                self.assertEqual(list(Path(tmpdir).glob("*__ecmtmp_*")), [])

                # Verify NaN/Inf in transference trace were sanitized out
                bv_book = next(b for b in state["books"] if b.name == "BvPolTrace")
                bv_t = bv_book[0].columns[0]["data"]
                self.assertTrue(all(math.isfinite(v) for v in bv_t))

                # Verify BOTH G3CycIca (colx=0, coly=1) AND G4CycDva (colx=2, coly=3) are plotted
                ica_graph = next(g for g in state["graphs"] if g.name == "G3CycIca")
                dva_graph = next(g for g in state["graphs"] if g.name == "G4CycDva")
                self.assertTrue(any(p.colx == 0 and p.coly == 1 for p in ica_graph[0].plots))
                self.assertTrue(any(p.colx == 2 and p.coly == 3 for p in dva_graph[0].plots))

    def test_rejects_empty_payload_and_preserves_target_on_save_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_opju = Path(tmpdir) / "existing_kinetics.opju"
            out_opju.write_bytes(b"KEEP_EXISTING_OPJU")

            fake_op_ok, _ = _make_fake_originpro(save_return=True)
            with mock.patch.dict(sys.modules, {"originpro": fake_op_ok}):
                with self.assertRaisesRegex(ValueError, "No kinetics"):
                    export_kinetics_origin.build_kinetics_origin_project({}, out_opju)

            fake_op_fail, fail_state = _make_fake_originpro(save_return=False)
            with mock.patch.dict(sys.modules, {"originpro": fake_op_fail}):
                with self.assertRaisesRegex(RuntimeError, "save failure"):
                    export_kinetics_origin.build_kinetics_origin_project(
                        {"scope": "transference", "transference": _sample_full_payload()["transference"]},
                        out_opju,
                    )

            self.assertTrue(fail_state["exited"])
            self.assertEqual(out_opju.read_bytes(), b"KEEP_EXISTING_OPJU")
            self.assertEqual(list(Path(tmpdir).glob("*__ecmtmp_*")), [])

    def test_preserves_rejected_states_ss_window_and_separate_dva_q_grid(self) -> None:
        from kinetics_cycling import _extract_ica_dva_curves
        from kinetics_transient import _extract_bv_data, _extract_pitt_rep_step

        # #15a: Rejected BV payload must NOT recompute t_plus, and ss_window_s=[3,5] must be honored
        rej_bv = _extract_bv_data(
            {
                "qc_status": "rejected",
                "delta_v_mv": 10.0,
                "i0_ua": 100.0,
                "i_ss_ua": 50.0,
                "r0_ohm": 20.0,
                "rss_ohm": 40.0,
                "t_plus_bv": None,
                "ss_window_s": [3.0, 5.0],
                "time_s": [0.0, 1.0, 3.0, 4.0, 5.0, 8.0, 10.0],
                "current_ua": [100.0, 80.0, 60.0, 55.0, 52.0, 50.5, 50.0],
            }
        )
        self.assertIsNotNone(rej_bv)
        assert rej_bv is not None
        self.assertTrue(math.isnan(rej_bv["t_plus"]))
        self.assertEqual(rej_bv["ss_tx"], [3.0, 4.0, 5.0])

        # #15a-nested: Outer qc_status="rejected" with values inside summary dict must NOT recompute t_plus
        rej_bv_nested = _extract_bv_data(
            {
                "qc_status": "rejected",
                "summary": {
                    "delta_v_mv": 10.0,
                    "i0_ua": 100.0,
                    "i_ss_ua": 50.0,
                    "r0_ohm": 20.0,
                    "rss_ohm": 40.0,
                },
                "time_s": [0.0, 5.0, 10.0],
                "current_ua": [100.0, 60.0, 50.0],
            }
        )
        self.assertIsNotNone(rej_bv_nested)
        assert rej_bv_nested is not None
        self.assertTrue(math.isnan(rej_bv_nested["t_plus"]))

        # #15b-explicit-null-intercept: Passing slope & window with explicit eigen_intercept=None must NOT fabricate fit line
        null_int_pitt = _extract_pitt_rep_step(
            {
                "representative_step": {
                    "short_qc_status": "pass",
                    "long_qc_status": "pass",
                    "tau_s": [1.0, 2.0, 3.0, 4.0],
                    "current_ma": [1.0, 0.7, 0.5, 0.35],
                    "i_sqrt_tau": [1.0, 0.99, 0.87, 0.70],
                    "ln_abs_i": [0.0, -0.35, -0.69, -1.05],
                    "eigen_slope": -0.35,
                    "eigen_intercept": None,
                    "eigen_window_s": [2.0, 4.0],
                }
            }
        )
        self.assertIsNotNone(null_int_pitt)
        assert null_int_pitt is not None
        self.assertEqual(null_int_pitt["eig_fit_t"], [])
        self.assertEqual(null_int_pitt["eig_fit_y"], [])

        # #15c-outer-rejected: Top-level rejected status must override inner representative_step pass
        outer_rej_pitt = _extract_pitt_rep_step(
            {
                "short_qc_status": "rejected",
                "long_qc_status": "rejected",
                "representative_step": {
                    "short_qc_status": "pass",
                    "long_qc_status": "pass",
                    "tau_s": [1.0, 2.0, 3.0, 4.0],
                    "current_ma": [1.0, 0.7, 0.5, 0.35],
                    "i_sqrt_tau": [1.0, 0.99, 0.87, 0.70],
                    "ln_abs_i": [0.0, -0.35, -0.69, -1.05],
                    "cottrell_window_s": [1.0, 2.0],
                    "cottrell_plateau": 1.0,
                    "eigen_window_s": [3.0, 4.0],
                    "eigen_slope": -0.35,
                    "eigen_intercept": 0.4,
                },
            }
        )
        self.assertIsNotNone(outer_rej_pitt)
        assert outer_rej_pitt is not None
        self.assertEqual(outer_rej_pitt["cot_fit_t"], [])
        self.assertEqual(outer_rej_pitt["eig_fit_t"], [])

        # #15d-same-level-overall-rejected: qc_status="rejected" alongside short/long="pass" on same level must still suppress fit lines
        for wrap_inner in (False, True):
            base_fields = {
                "qc_status": "rejected",
                "short_qc_status": "pass",
                "long_qc_status": "pass",
                "tau_s": [1.0, 2.0, 3.0, 4.0],
                "current_ma": [1.0, 0.7, 0.5, 0.35],
                "i_sqrt_tau": [1.0, 0.99, 0.87, 0.70],
                "ln_abs_i": [0.0, -0.35, -0.69, -1.05],
                "cottrell_window_s": [1.0, 2.0],
                "cottrell_plateau": 1.0,
                "eigen_window_s": [3.0, 4.0],
                "eigen_slope": -0.35,
                "eigen_intercept": 0.4,
            }
            same_lvl = {"representative_step": base_fields} if wrap_inner else {
                "qc_status": "rejected",
                "short_qc_status": "pass",
                "long_qc_status": "pass",
                "representative_step": {k: v for k, v in base_fields.items() if k != "qc_status"},
            }
            extracted = _extract_pitt_rep_step(same_lvl)
            self.assertIsNotNone(extracted)
            assert extracted is not None
            self.assertEqual(extracted["cot_fit_t"], [])
            self.assertEqual(extracted["eig_fit_t"], [])

        # #15b: Cleared/rejected PITT eigenmode must NOT re-fit Cottrell tail
        rej_pitt = _extract_pitt_rep_step(
            {
                "representative_step": {
                    "short_qc_status": "pass",
                    "long_qc_status": "rejected",
                    "tau_s": [1.0, 4.0, 9.0, 16.0, 25.0, 36.0],
                    "current_ma": [1.0, 0.5, 0.333, 0.25, 0.20, 0.167],
                    "i_sqrt_tau": [1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
                    "ln_abs_i": [0.0, -0.693, -1.099, -1.386, -1.609, -1.791],
                    "cottrell_plateau": 1.0,
                    "cottrell_window_s": [1.0, 25.0],
                    "eigen_slope": None,
                    "eigen_intercept": None,
                    "eigen_window_s": None,
                }
            }
        )
        self.assertIsNotNone(rej_pitt)
        assert rej_pitt is not None
        self.assertEqual(rej_pitt["cot_fit_t"], [1.0, 25.0])
        self.assertEqual(rej_pitt["eig_fit_t"], [])
        self.assertTrue(math.isnan(rej_pitt["eig_slope"]))
        self.assertTrue(math.isnan(rej_pitt["eig_r2"]))

        # #16: 73 ICA voltage points vs 181 DVA capacity points stay on independent X grids
        v73 = [3.0 + i * 0.015 for i in range(73)]
        dq73 = [50.0 + (i % 10) for i in range(73)]
        q181 = [float(i) for i in range(181)]
        dv181 = [0.005 + i * 1e-5 for i in range(181)]
        curves = _extract_ica_dva_curves(
            [
                {
                    "label": "Cell1",
                    "ica_curves": [
                        {
                            "cycle_index": 1,
                            "charge_voltage_v": v73,
                            "charge_dq_dv": dq73,
                            "charge_q_grid": q181,
                            "charge_dv_dq": dv181,
                        }
                    ],
                }
            ]
        )
        self.assertEqual(len(curves), 1)
        _, vx, dqy, qx, dvy = curves[0]
        self.assertEqual(len(vx), 73)
        self.assertEqual(len(dqy), 73)
        self.assertEqual(len(qx), 181)
        self.assertEqual(len(dvy), 181)


if __name__ == "__main__":
    unittest.main()
