"""Pure-Python unit tests for origin_bridge.pulse_data (no OriginPro COM required)."""

from __future__ import annotations

import ast
import builtins
import importlib
import math
from pathlib import Path
import sys
import unittest

BRIDGE_DIR = str(Path(__file__).resolve().parents[2] / "origin_bridge")
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

import pulse_data  # noqa: E402


class PulseDataTests(unittest.TestCase):
    def test_clean_xy_and_positive_y_filter_non_finite_and_non_positive(self) -> None:
        xs, ys = pulse_data._clean_xy([1, "2.5", "bad", float("nan"), 4], [10, 0, 5, 6, -3])
        self.assertEqual(xs, [1.0, 2.5, 4.0])
        self.assertEqual(ys, [10.0, 0.0, -3.0])

        px, py = pulse_data._clean_positive_y([1, 2, 3, 4], [1e-12, 0.0, -1e-12, 5e-11])
        self.assertEqual(px, [1.0, 4.0])
        self.assertEqual(py, [1e-12, 5e-11])

    def test_split_polarity_runs_inserts_nan_separator_between_half_cycles(self) -> None:
        xs = [1.0, 2.0, 3.0, 4.0, 5.0]
        ys = [10.0, 20.0, 30.0, 40.0, 50.0]
        pols = ["discharge", "discharge", "charge", "discharge", "discharge"]
        col_x, col_y, runs = pulse_data._split_polarity_runs(xs, ys, pols, "discharge")
        self.assertEqual(len(runs), 2)
        self.assertEqual(len(col_x), 5)
        self.assertTrue(math.isnan(col_x[2]) and math.isnan(col_y[2]))
        self.assertEqual([col_x[0], col_x[1], col_x[3], col_x[4]], [1.0, 2.0, 4.0, 5.0])

    def test_linear_ols_and_first_five_tau_fit_exact_line(self) -> None:
        tx = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
        ty = [3.2 - 0.015 * x for x in tx]
        res = pulse_data._select_first_five_tau_fit(tx, ty)
        self.assertIsNotNone(res)
        fx, fy, r2, win, slope, intercept = res
        self.assertEqual(fx, [1.0, 2.0, 3.0, 4.0, 5.0])
        self.assertAlmostEqual(slope, -0.015, places=10)
        self.assertAlmostEqual(intercept, 3.2, places=10)
        self.assertAlmostEqual(r2, 1.0, places=10)
        self.assertEqual(win, "1-25 s")
        self.assertEqual(len(fy), 5)

    def test_downsample_trace_extrema_preserves_narrow_spike(self) -> None:
        xs = [float(i) for i in range(1000)]
        ys = [3.3] * 1000
        ys[333] = 1.9
        ys[777] = 4.2
        dx, dy = pulse_data._downsample_trace_extrema(xs, ys, max_points=120)
        self.assertLessEqual(len(dx), 200)
        self.assertIn(1.9, dy)
        self.assertIn(4.2, dy)

    def test_downsample_dcr_trace_splits_pulse_zone_and_tail(self) -> None:
        xs = [float(i) * 0.5 for i in range(600)]
        ys = [3.0 - 0.001 * i for i in range(600)]
        ys[50] = 2.1
        dx, dy = pulse_data._downsample_dcr_trace(
            xs, ys, pulse_zoom_end_min=100.0, max_zoom_points=80, max_tail_points=80
        )
        self.assertIn(2.1, dy)
        self.assertEqual(dx[0], 0.0)
        self.assertEqual(dx[-1], xs[-1])

    def test_tau_formatters_and_contrast_color(self) -> None:
        self.assertEqual(pulse_data._format_tau_eq_plain(-0.01234, 3.1), "Y=-0.01234τ^(1/2)+3.10000")
        self.assertIn(r"\g(t)\+(1/2)", pulse_data._format_tau_eq_origin(-0.01234, 3.1, bold=True))
        self.assertEqual(pulse_data._contrast_fit_hex("#D84B5C"), "#1F5AA6")
        self.assertEqual(pulse_data._contrast_fit_hex("#1F5AA6"), "#D84B5C")

    def test_all_origin_bridge_modules_import_and_have_no_undefined_symbols(self) -> None:
        builtin_names = set(dir(builtins)) | {
            "__file__",
            "__name__",
            "__doc__",
            "__package__",
            "__spec__",
        }
        bridge_root = Path(BRIDGE_DIR)

        def collect_targets(node: ast.AST, target_set: set[str]) -> None:
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                target_set.add(node.id)
            elif isinstance(node, (ast.Tuple, ast.List)):
                for elt in node.elts:
                    collect_targets(elt, target_set)
            elif isinstance(node, ast.Starred):
                collect_targets(node.value, target_set)

        def find_undefined(path: Path) -> list[tuple[int, str]]:
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            missing: list[tuple[int, str]] = []

            def visit_scope(node: ast.AST, outer: set[str]) -> None:
                local = set(outer)
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                    for arg in (
                        node.args.posonlyargs + node.args.args + node.args.kwonlyargs
                    ):
                        local.add(arg.arg)
                    if node.args.vararg:
                        local.add(node.args.vararg.arg)
                    if node.args.kwarg:
                        local.add(node.args.kwarg.arg)

                def collect_defs(parent: ast.AST) -> None:
                    for ch in ast.iter_child_nodes(parent):
                        if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                            local.add(ch.name)
                        elif isinstance(ch, ast.Import):
                            for alias in ch.names:
                                local.add(alias.asname or alias.name.split(".")[0])
                        elif isinstance(ch, ast.ImportFrom):
                            for alias in ch.names:
                                local.add(alias.asname or alias.name)
                        elif isinstance(ch, ast.Assign):
                            for tgt in ch.targets:
                                collect_targets(tgt, local)
                        elif isinstance(ch, ast.AnnAssign):
                            collect_targets(ch.target, local)
                        elif isinstance(ch, ast.AugAssign):
                            collect_targets(ch.target, local)
                        elif isinstance(ch, (ast.For, ast.AsyncFor)):
                            collect_targets(ch.target, local)
                            collect_defs(ch)
                        elif isinstance(ch, (ast.With, ast.AsyncWith)):
                            for item in ch.items:
                                if item.optional_vars is not None:
                                    collect_targets(item.optional_vars, local)
                            collect_defs(ch)
                        elif isinstance(ch, ast.ExceptHandler):
                            if ch.name:
                                local.add(ch.name)
                            collect_defs(ch)
                        elif isinstance(ch, ast.NamedExpr):
                            collect_targets(ch.target, local)
                        elif isinstance(
                            ch,
                            (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp, ast.Lambda),
                        ):
                            pass
                        else:
                            collect_defs(ch)

                if not isinstance(node, ast.Lambda):
                    collect_defs(node)

                def check_loads(parent: ast.AST, cur: set[str]) -> None:
                    for ch in ast.iter_child_nodes(parent):
                        if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)):
                            for dec in ch.decorator_list:
                                check_loads(dec, cur)
                            for default in ch.args.defaults + ch.args.kw_defaults:
                                if default is not None:
                                    check_loads(default, cur)
                            visit_scope(ch, cur)
                        elif isinstance(ch, ast.ClassDef):
                            for base in ch.bases:
                                check_loads(base, cur)
                            for kw in ch.keywords:
                                check_loads(kw, cur)
                            visit_scope(ch, cur)
                        elif isinstance(ch, ast.Lambda):
                            visit_scope(ch, cur)
                        elif isinstance(
                            ch, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
                        ):
                            comp_scope = set(cur)
                            for gen in ch.generators:
                                check_loads(gen.iter, comp_scope)
                                collect_targets(gen.target, comp_scope)
                                for if_cond in gen.ifs:
                                    check_loads(if_cond, comp_scope)
                            if isinstance(ch, ast.DictComp):
                                check_loads(ch.key, comp_scope)
                                check_loads(ch.value, comp_scope)
                            else:
                                check_loads(ch.elt, comp_scope)
                        elif isinstance(ch, ast.AnnAssign):
                            if ch.value is not None:
                                check_loads(ch.value, cur)
                        elif isinstance(ch, ast.Name) and isinstance(ch.ctx, ast.Load):
                            if ch.id not in cur:
                                missing.append((ch.lineno, ch.id))
                        else:
                            check_loads(ch, cur)

                check_loads(node, local)

            visit_scope(tree, builtin_names)
            return sorted(set(missing))

        for py_path in sorted(bridge_root.glob("*.py")):
            self.assertEqual(
                find_undefined(py_path),
                [],
                f"Undefined symbols detected in {py_path.name}",
            )
            importlib.import_module(py_path.stem)


if __name__ == "__main__":
    unittest.main()
