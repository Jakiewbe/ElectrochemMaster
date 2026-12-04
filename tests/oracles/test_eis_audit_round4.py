"""Unit tests for EIS / Rct / DRT OriginPro (.opju) bridge fixes (Round 4 audit)."""

from __future__ import annotations

import math
from pathlib import Path
import sys
import tempfile
import types
from typing import Any, Dict, List, Optional, Tuple
import unittest
from unittest import mock

BRIDGE_DIR = str(Path(__file__).resolve().parents[2] / "origin_bridge")
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

import export_eis_origin  # noqa: E402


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
    def __init__(self, wks: Any, coly: int, colx: int, ptype: str) -> None:
        self.wks = wks
        self.coly = coly
        self.colx = colx
        self.ptype = ptype
        self.color = 0
        self.symbol_kind = 1
        self.symbol_size = 8
        self.zlevels: Dict[str, Any] = {}
        self.colormap = ""
        self.cmds: List[str] = []

    def set_cmd(self, cmd: str) -> None:
        self.cmds.append(cmd)


class _FakeLayerObj:
    def __init__(self) -> None:
        self.GraphObjects: List[Any] = []


class _FakeLayer:
    def __init__(self) -> None:
        self.plots: List[_FakePlot] = []
        self.xlim = (0.0, 1.0)
        self.ylim = (0.0, 1.0)
        self.zlim = (0.0, 1.0, 1.0)
        self.axes = {"x": _FakeAxis(), "y": _FakeAxis(), "r": _FakeAxis()}
        self.labels: Dict[str, _FakeLabel] = {"Legend": _FakeLabel()}
        self.lt_cmds: List[str] = []
        self.obj = _FakeLayerObj()

    def plot_list(self) -> List[_FakePlot]:
        return self.plots

    def remove_plot(self, idx: int) -> None:
        del self.plots[idx]

    def add_plot(self, wks: Any, coly: int, colx: int = 0, type: str = "l") -> _FakePlot:
        p = _FakePlot(wks, coly, colx, type)
        self.plots.append(p)
        return p

    def add_mplot(self, ms: Any, z: int = 0, type: int = 226) -> _FakePlot:
        p = _FakePlot(ms, z, 0, str(type))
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
        values: List[Any],
        lname: str = "",
        comments: str = "",
        axis: str = "Y",
    ) -> None:
        self.columns[col] = {
            "values": list(values),
            "lname": lname,
            "comments": comments,
            "axis": axis,
        }


class _FakeBook:
    def __init__(self, name: str = "Book1", lname: str = "") -> None:
        self.name = name
        self.lname = lname
        self.sheets = [_FakeWks()]

    def __getitem__(self, idx: int) -> _FakeWks:
        return self.sheets[idx]


class _FakeMatrixObject:
    def __init__(self) -> None:
        self.DataFormat = 0
        self.data: List[List[float]] = []

    def SetData(self, rows: List[List[float]]) -> bool:
        self.data = [list(r) for r in rows]
        return True


class _FakeMatrixSheetObj:
    def __init__(self) -> None:
        self._mo = _FakeMatrixObject()

    def MatrixObjects(self, _idx: int) -> _FakeMatrixObject:
        return self._mo


class _FakeMatrixSheet:
    def __init__(self) -> None:
        self.lname = ""
        self.depth = 1
        self.shape: Tuple[int, int] = (0, 0)
        self.xymap: Tuple[float, float, float, float] = (0.0, 1.0, 0.0, 1.0)
        self.obj = _FakeMatrixSheetObj()


class _FakeMatrixBook:
    def __init__(self, lname: str = "") -> None:
        self.name = "MBook1"
        self.lname = lname
        self.sheets = [_FakeMatrixSheet()]

    def __getitem__(self, idx: int) -> _FakeMatrixSheet:
        return self.sheets[idx]


class _FakeGraph:
    def __init__(self, name: str = "Graph1", lname: str = "") -> None:
        self.name = name
        self.lname = lname
        self.layers = [_FakeLayer()]

    def __getitem__(self, idx: int) -> _FakeLayer:
        return self.layers[idx]


class _FakePe:
    def cd(self, _path: str) -> None:
        pass


class _FakePo:
    DF_DOUBLE = 0


class _FakeOriginModule(types.ModuleType):
    def __init__(self) -> None:
        super().__init__("originpro")
        self.pe = _FakePe()
        self.po = _FakePo()
        self.books: List[_FakeBook] = []
        self.mbooks: List[_FakeMatrixBook] = []
        self.graphs: List[_FakeGraph] = []

    def set_show(self, _flag: bool) -> None:
        pass

    def new(self) -> None:
        pass

    def open(self, _path: str) -> bool:
        b = _FakeBook("Book1", "Tpl3D")
        self.books.append(b)
        self.graphs.append(_FakeGraph("Graph1", "3DV"))
        self.graphs.append(_FakeGraph("Graph2", "3DH"))
        return True

    def find_book(self, _kind: str, name: str) -> Optional[_FakeBook]:
        for b in self.books:
            if b.name == name:
                return b
        return None

    def find_graph(self, name: str) -> Optional[_FakeGraph]:
        for g in self.graphs:
            if g.name == name:
                return g
        return None

    def new_book(self, kind: str = "w", lname: str = "") -> Any:
        if kind == "m":
            mb = _FakeMatrixBook(lname=lname)
            self.mbooks.append(mb)
            return mb
        b = _FakeBook(name=f"Book{len(self.books) + 1}", lname=lname)
        self.books.append(b)
        return b

    def new_graph(self, lname: str = "", template: str = "origin") -> _FakeGraph:
        _ = template
        g = _FakeGraph(name=f"Graph{len(self.graphs) + 1}", lname=lname)
        self.graphs.append(g)
        return g

    def ocolor(self, *_args: Any) -> int:
        return 0x112233

    def save(self, path: str) -> bool:
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"CPYA" + b"\x00" * 512)
        return True

    def exit(self) -> None:
        pass


class TestEisOriginAuditRound4(unittest.TestCase):
    def test_to_float_and_out_of_domain_interp_linear(self) -> None:
        self.assertTrue(math.isnan(export_eis_origin._to_float(None)))
        self.assertTrue(math.isnan(export_eis_origin._to_float(True)))
        self.assertTrue(math.isnan(export_eis_origin._to_float("bad")))
        self.assertAlmostEqual(export_eis_origin._to_float("12.5"), 12.5)

        # Out-of-domain x must yield NaN rather than flat endpoint extrapolation!
        vals = export_eis_origin._interp_linear(
            [-4.0, -3.0, -2.0, -1.0, 0.0],
            [-3.0, -1.0],
            [2.0, 6.0],
        )
        self.assertTrue(math.isnan(vals[0]))
        self.assertAlmostEqual(vals[1], 2.0)
        self.assertAlmostEqual(vals[2], 4.0)
        self.assertAlmostEqual(vals[3], 6.0)
        self.assertTrue(math.isnan(vals[4]))

    def test_build_project_handles_json_nulls_tlm_r_ct_inductive_ylim_and_uniform_contour(self) -> None:
        fake_op = _FakeOriginModule()
        payload: Dict[str, Any] = {
            "style_preset": "acs_modern",
            "spectra": [
                {
                    "label": "OCV",
                    "freq_hz": [100000.0, None, 100.0, 1.0],
                    "z_real_ohm": [2.0, 3.0, 15.0, 45.0],
                    # Leading inductive point (z_imag_ohm = +4.0 -> -Z'' = -4.0 < 0)
                    "z_imag_ohm": [4.0, None, -8.0, -22.0],
                    "fit": {
                        "model_key": "zview_tlm_faradaic",
                        "parameters": {
                            "Rs": 2.0,
                            "R_ion": 12.0,
                            "R_ct": 38.5,
                            "Q_dl": 1e-4,
                            "n_dl": 0.9,
                        },
                        "statistics": {"chi2_reduced": None},
                        "correlation_matrix_max": None,
                        "predicted_real_ohm": [2.0, None, 14.8, 44.9],
                        "predicted_imag_ohm": [3.8, None, -7.9, -21.8],
                    },
                },
                {
                    "label": "T10M",
                    "freq_hz": [100000.0, 100.0, 1.0],
                    "z_real_ohm": [2.2, 18.0, 52.0],
                    "z_imag_ohm": [-0.5, -10.0, -25.0],
                    "fit": {
                        "model_key": "zview_tlm_faradaic",
                        "parameters": {"Rs": 2.2, "R_ion": 14.0, "R_ct": 46.0},
                        "statistics": {"chi2_reduced": 1e-4},
                        "predicted_real_ohm": [2.2, 18.0, 52.0],
                        "predicted_imag_ohm": [-0.5, -10.0, -25.0],
                    },
                },
            ],
            "drt": [
                # Non-uniform spacing on [-4, -1]
                {
                    "file_label": "OCV",
                    "log10_tau": [-4.0, -3.7, -2.5, -1.0],
                    "gamma_ohm": [0.5, 2.0, 12.0, 1.0],
                },
                # Narrower range [-3.0, 0.0] with a JSON null entry
                {
                    "file_label": "T10M",
                    "log10_tau": [-3.0, -1.5, 0.0],
                    "gamma_ohm": [1.5, None, 3.0],
                },
            ],
        }

        with tempfile.TemporaryDirectory() as tmp_str:
            tmp_dir = Path(tmp_str)
            fake_tpl_dir = tmp_dir / "tpl"
            fake_tpl_dir.mkdir()
            (fake_tpl_dir / "tpl_3d_eis.opju").write_bytes(b"TPL")
            out_opju = tmp_dir / "eis_audit_out.opju"

            with mock.patch.dict(sys.modules, {"originpro": fake_op}), mock.patch.object(
                export_eis_origin, "shutil"
            ) as mock_shutil:
                mock_shutil.copytree.side_effect = lambda _src, dst: (
                    Path(dst).mkdir(parents=True, exist_ok=True),
                    (Path(dst) / "tpl_3d_eis.opju").write_bytes(b"TPL"),
                )
                mock_shutil.rmtree = lambda *_a, **_kw: None
                saved = export_eis_origin.build_eis_origin_project(payload, out_opju)

            self.assertTrue(Path(saved).is_file())

            # 1. RctSummary must resolve `R_ct` fallback for Faradaic TLM
            rct_book = next(b for b in fake_op.books if b.name == "RctSummary")
            rct_col = rct_book[0].columns[2]["values"]
            self.assertAlmostEqual(rct_col[0], 38.5)
            self.assertAlmostEqual(rct_col[1], 46.0)
            self.assertTrue(any(g.name == "B2RctFitted" for g in fake_op.graphs))

            # 2. Nyquist graph ylim extends below 0.0 for inductive points (`-Z'' = -4.0`)
            nyq_graph = next(g for g in fake_op.graphs if g.name == "B1NyquistFit")
            self.assertLess(nyq_graph[0].ylim[0], -3.9)

            # 3. Contour matrix uses uniform grid over [-4.0, 0.0] with NaN outside each curve's domain
            self.assertEqual(len(fake_op.mbooks), 1)
            ms = fake_op.mbooks[0][0]
            self.assertAlmostEqual(ms.xymap[0], -4.0)
            self.assertAlmostEqual(ms.xymap[1], 0.0)
            matrix_data = ms.obj.MatrixObjects(0).data
            self.assertEqual(len(matrix_data), 2)
            # Curve 0 covers [-4, -1] -> value at x = 0.0 (last column) must be NaN!
            self.assertTrue(math.isnan(matrix_data[0][-1]))
            # Curve 1 covers [-3, 0] -> value at x = -4.0 (first column) must be NaN!
            self.assertTrue(math.isnan(matrix_data[1][0]))


if __name__ == "__main__":
    unittest.main()
