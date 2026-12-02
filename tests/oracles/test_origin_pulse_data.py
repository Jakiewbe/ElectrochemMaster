"""Pure-Python unit tests for origin_bridge (no OriginPro COM required)."""

from __future__ import annotations

import ast
import builtins
import importlib
import math
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest import mock

BRIDGE_DIR = str(Path(__file__).resolve().parents[2] / "origin_bridge")
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

import export_eis_origin  # noqa: E402
import export_pulse_origin  # noqa: E402
import pulse_data  # noqa: E402


_BUILTIN_NAMES = set(dir(builtins)) | {
    "__file__",
    "__name__",
    "__doc__",
    "__package__",
    "__spec__",
}


def find_undefined_symbols_in_source(source: str, filename: str = "<memory>") -> list[tuple[int, str]]:
    """Static AST checker that detects unbound Name(Load) references across Python scopes."""
    tree = ast.parse(source, filename=filename)
    missing: list[tuple[int, str]] = []

    def collect_targets(node: ast.AST, target_set: set[str]) -> None:
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            target_set.add(node.id)
        elif isinstance(node, (ast.Tuple, ast.List)):
            for elt in node.elts:
                collect_targets(elt, target_set)
        elif isinstance(node, ast.Starred):
            collect_targets(node.value, target_set)

    def collect_defs(parent: ast.AST, target_set: set[str]) -> None:
        for ch in ast.iter_child_nodes(parent):
            if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                target_set.add(ch.name)
            elif isinstance(ch, ast.Import):
                for alias in ch.names:
                    target_set.add(alias.asname or alias.name.split(".")[0])
            elif isinstance(ch, ast.ImportFrom):
                for alias in ch.names:
                    target_set.add(alias.asname or alias.name)
            elif isinstance(ch, ast.Assign):
                for tgt in ch.targets:
                    collect_targets(tgt, target_set)
            elif isinstance(ch, ast.AnnAssign):
                collect_targets(ch.target, target_set)
            elif isinstance(ch, (ast.For, ast.AsyncFor)):
                collect_targets(ch.target, target_set)
                collect_defs(ch, target_set)
            elif isinstance(ch, (ast.With, ast.AsyncWith)):
                for item in ch.items:
                    if item.optional_vars is not None:
                        collect_targets(item.optional_vars, target_set)
                collect_defs(ch, target_set)
            elif isinstance(ch, ast.ExceptHandler):
                if ch.name:
                    target_set.add(ch.name)
                collect_defs(ch, target_set)
            elif isinstance(ch, ast.NamedExpr):
                collect_targets(ch.target, target_set)
            elif isinstance(
                ch,
                (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp, ast.Lambda),
            ):
                pass
            else:
                collect_defs(ch, target_set)

    module_scope = set(_BUILTIN_NAMES)
    collect_defs(tree, module_scope)

    def collect_declared_globals_nonlocals(parent: ast.AST) -> tuple[set[str], set[str]]:
        globals_set: set[str] = set()
        nonlocals_set: set[str] = set()
        for ch in ast.iter_child_nodes(parent):
            if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
                continue
            if isinstance(ch, ast.Global):
                globals_set.update(ch.names)
            elif isinstance(ch, ast.Nonlocal):
                nonlocals_set.update(ch.names)
            else:
                g, nl = collect_declared_globals_nonlocals(ch)
                globals_set.update(g)
                nonlocals_set.update(nl)
        return globals_set, nonlocals_set

    def check_node(
        node: ast.AST,
        cur: set[str],
        method_outer: set[str] | None = None,
        defined_for_aug: set[str] | None = None,
    ) -> None:
        enclosing_for_methods = cur if method_outer is None else method_outer

        if isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Load) and node.id not in cur:
                missing.append((node.lineno, node.id))
            return

        if isinstance(node, ast.AugAssign):
            if isinstance(node.target, ast.Name):
                allowed = defined_for_aug if defined_for_aug is not None else cur
                if node.target.id not in allowed:
                    missing.append((node.target.lineno, node.target.id))
            else:
                check_node(node.target, cur, defined_for_aug=defined_for_aug)
            check_node(node.value, cur, defined_for_aug=defined_for_aug)
            return

        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for dec in node.decorator_list:
                check_node(dec, cur, defined_for_aug=defined_for_aug)
            for default in node.args.defaults + node.args.kw_defaults:
                if default is not None:
                    check_node(default, cur, defined_for_aug=defined_for_aug)
            visit_function_scope(node, enclosing_for_methods)
            return

        if isinstance(node, ast.ClassDef):
            for dec in node.decorator_list:
                check_node(dec, cur, defined_for_aug=defined_for_aug)
            for base in node.bases:
                check_node(base, cur, defined_for_aug=defined_for_aug)
            for kw in node.keywords:
                check_node(kw.value, cur, defined_for_aug=defined_for_aug)
            # Python class body is NOT a lexical closure for methods (PEP 227):
            # class-body statements see class locals, but methods inside resolve against `cur`.
            class_scope = set(cur)
            collect_defs(node, class_scope)
            for stmt in node.body:
                check_node(stmt, class_scope, method_outer=cur)
            return

        if isinstance(node, ast.Lambda):
            for default in node.args.defaults + node.args.kw_defaults:
                if default is not None:
                    check_node(default, cur, defined_for_aug=defined_for_aug)
            visit_function_scope(node, cur)
            return

        if isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            comp_scope = set(cur)
            for gen in node.generators:
                check_node(gen.iter, comp_scope)
                collect_targets(gen.target, comp_scope)
                for if_cond in gen.ifs:
                    check_node(if_cond, comp_scope)
            if isinstance(node, ast.DictComp):
                check_node(node.key, comp_scope)
                check_node(node.value, comp_scope)
            else:
                check_node(node.elt, comp_scope)
            return

        if isinstance(node, ast.AnnAssign):
            # Skip stringified / postponed type annotations (`from __future__ import annotations`).
            if not isinstance(node.target, ast.Name):
                check_node(node.target, cur, defined_for_aug=defined_for_aug)
            if node.value is not None:
                check_node(node.value, cur, defined_for_aug=defined_for_aug)
            if defined_for_aug is not None and node.value is not None:
                collect_targets(node.target, defined_for_aug)
            return

        if isinstance(node, ast.Assign):
            check_node(node.value, cur, defined_for_aug=defined_for_aug)
            for tgt in node.targets:
                if not isinstance(tgt, ast.Name):
                    check_node(tgt, cur, defined_for_aug=defined_for_aug)
                if defined_for_aug is not None:
                    collect_targets(tgt, defined_for_aug)
            return

        if isinstance(node, (ast.For, ast.AsyncFor)):
            check_node(node.iter, cur, defined_for_aug=defined_for_aug)
            if defined_for_aug is not None:
                collect_targets(node.target, defined_for_aug)
            for stmt in node.body:
                check_node(stmt, cur, defined_for_aug=defined_for_aug)
            for stmt in node.orelse:
                check_node(stmt, cur, defined_for_aug=defined_for_aug)
            return

        if isinstance(node, (ast.With, ast.AsyncWith)):
            for item in node.items:
                check_node(item.context_expr, cur, defined_for_aug=defined_for_aug)
                if item.optional_vars is not None and defined_for_aug is not None:
                    collect_targets(item.optional_vars, defined_for_aug)
            for stmt in node.body:
                check_node(stmt, cur, defined_for_aug=defined_for_aug)
            return

        if isinstance(node, ast.ExceptHandler):
            if node.type is not None:
                check_node(node.type, cur, defined_for_aug=defined_for_aug)
            if node.name and defined_for_aug is not None:
                defined_for_aug.add(node.name)
            for stmt in node.body:
                check_node(stmt, cur, defined_for_aug=defined_for_aug)
            return

        for ch in ast.iter_child_nodes(node):
            check_node(ch, cur, defined_for_aug=defined_for_aug)

    def visit_function_scope(
        node: ast.FunctionDef | ast.AsyncFunctionDef | ast.Lambda,
        outer: set[str],
    ) -> None:
        own_params: set[str] = set()
        for arg in node.args.posonlyargs + node.args.args + node.args.kwonlyargs:
            own_params.add(arg.arg)
        if node.args.vararg:
            own_params.add(node.args.vararg.arg)
        if node.args.kwarg:
            own_params.add(node.args.kwarg.arg)
        if isinstance(node, ast.Lambda):
            check_node(node.body, outer | own_params, defined_for_aug=set(own_params))
        else:
            all_own_locals = set(own_params)
            collect_defs(node, all_own_locals)
            declared_globals, declared_nonlocals = collect_declared_globals_nonlocals(node)
            valid_globals = declared_globals & module_scope
            valid_nonlocals = declared_nonlocals & outer
            # Seed sequential aug-assign tracker with params + validated globals/nonlocals + nested defs.
            defined_so_far = set(own_params) | valid_globals | valid_nonlocals
            for stmt in node.body:
                if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    defined_so_far.add(stmt.name)
                elif isinstance(stmt, ast.Import):
                    for alias in stmt.names:
                        defined_so_far.add(alias.asname or alias.name.split(".")[0])
                elif isinstance(stmt, ast.ImportFrom):
                    for alias in stmt.names:
                        defined_so_far.add(alias.asname or alias.name)
            local = outer | all_own_locals
            for stmt in node.body:
                check_node(stmt, local, defined_for_aug=defined_so_far)

    for stmt in tree.body:
        check_node(stmt, module_scope)

    return sorted(set(missing))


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

    def test_ast_guard_catches_undefined_in_comprehensions_defaults_and_class_methods(self) -> None:
        comp_missing = find_undefined_symbols_in_source(
            "def f():\n    return [missing_elt for x in missing_iter if missing_cond]\n"
        )
        self.assertEqual(
            [name for _, name in comp_missing],
            ["missing_cond", "missing_elt", "missing_iter"],
        )

        default_missing = find_undefined_symbols_in_source(
            "def f(a=missing_default):\n    val: int = missing_val\n    return a + val\n"
        )
        self.assertEqual(
            [name for _, name in default_missing],
            ["missing_default", "missing_val"],
        )

        class_method_missing = find_undefined_symbols_in_source(
            "class Box:\n    attr = 1\n    def method(self):\n        return attr\n"
        )
        self.assertEqual([name for _, name in class_method_missing], ["attr"])

        aug_assign_unbound = find_undefined_symbols_in_source(
            "count = 0\n"
            "def bump():\n"
            "    count += 1\n"
            "    other += 1\n"
            "    late += 1\n"
            "    late = 0\n"
            "    global ghost\n"
            "    ghost += 1\n"
            "    return count + late\n"
        )
        self.assertEqual([name for _, name in aug_assign_unbound], ["count", "other", "late", "ghost"])

    def test_staged_opju_path_stays_short_even_for_long_target_filenames(self) -> None:
        import origin_styles

        long_target = Path("C:/tmp") / ("x" * 220 + ".opju")
        staged = origin_styles.staged_opju_path(long_target)
        self.assertLess(len(staged.name), 50)
        nested = origin_styles.staged_opju_path(staged)
        self.assertLess(len(nested.name), 50)
        self.assertTrue(nested.name.endswith("_py.opju"))

    def test_all_origin_bridge_modules_import_and_have_no_undefined_symbols(self) -> None:
        bridge_root = Path(BRIDGE_DIR)
        for py_path in sorted(bridge_root.glob("*.py")):
            self.assertEqual(
                find_undefined_symbols_in_source(py_path.read_text(encoding="utf-8"), str(py_path)),
                [],
                f"Undefined symbols detected in {py_path.name}",
            )
            importlib.import_module(py_path.stem)

    def test_pulse_and_eis_origin_overwrite_preserve_target_on_com_error_and_replace_on_success(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_root = Path(tmpdir)
            pulse_target = tmp_root / "existing_pulse.opju"
            eis_target = tmp_root / "existing_eis.opju"
            pulse_target.write_bytes(b"ORIGINAL_PULSE_OPJU")
            eis_target.write_bytes(b"ORIGINAL_EIS_OPJU")

            # 1) Failing COM session must preserve existing .opju and leave zero temp files.
            failing_op = types.ModuleType("originpro")
            failing_op.set_show = lambda _flag: None
            failing_op.new = lambda: (_ for _ in ()).throw(RuntimeError("simulated COM failure"))
            failing_op.exit = lambda: None
            failing_op.pe = types.SimpleNamespace(cd=lambda _p: None)

            pulse_payload = {"scope": "dcr", "dcr_samples": [{"label": "S1"}]}
            eis_payload = {"spectra": [{"name": "S1", "freq_hz": [1.0], "z_real_ohm": [1.0], "z_imag_ohm": [-0.5]}]}

            with mock.patch.dict(sys.modules, {"originpro": failing_op}):
                with self.assertRaisesRegex(RuntimeError, "simulated COM failure"):
                    export_pulse_origin.build_pulse_origin_project(pulse_payload, pulse_target)
                with self.assertRaisesRegex(RuntimeError, "simulated COM failure"):
                    export_eis_origin.build_eis_origin_project(eis_payload, eis_target)

            self.assertEqual(pulse_target.read_bytes(), b"ORIGINAL_PULSE_OPJU")
            self.assertEqual(eis_target.read_bytes(), b"ORIGINAL_EIS_OPJU")
            self.assertEqual(list(tmp_root.glob("*__ecmtmp_*")), [])

            # 2) save() creating partial file and returning False must fail and preserve original.
            def fake_save_false(dest: str) -> bool:
                Path(dest).write_bytes(b"CORRUPT_PARTIAL")
                return False

            save_false_op = types.ModuleType("originpro")
            save_false_op.set_show = lambda _flag: None
            save_false_op.new = lambda: None
            save_false_op.save = fake_save_false
            save_false_op.exit = lambda: None
            save_false_op.pe = types.SimpleNamespace(cd=lambda _p: None)

            with (
                mock.patch.dict(sys.modules, {"originpro": save_false_op}),
                mock.patch.object(export_pulse_origin, "_build_dcr_section", lambda *_a, **_kw: None),
                mock.patch.object(export_eis_origin, "_build_nyquist_and_rct_section", lambda *_a, **_kw: None),
            ):
                with self.assertRaisesRegex(RuntimeError, "save failure"):
                    export_pulse_origin.build_pulse_origin_project(pulse_payload, pulse_target)
                with self.assertRaisesRegex(RuntimeError, "save failure"):
                    export_eis_origin.build_eis_origin_project(eis_payload, eis_target)

            self.assertEqual(pulse_target.read_bytes(), b"ORIGINAL_PULSE_OPJU")
            self.assertEqual(eis_target.read_bytes(), b"ORIGINAL_EIS_OPJU")
            self.assertEqual(list(tmp_root.glob("*__ecmtmp_*")), [])

            # 3) Exception in op.exit() AFTER save() succeeded must preserve target and clean temp file.
            def fake_save_true(dest: str) -> bool:
                Path(dest).write_bytes(b"STAGED_BEFORE_EXIT_FAIL")
                return True

            exit_fail_op = types.ModuleType("originpro")
            exit_fail_op.set_show = lambda _flag: None
            exit_fail_op.new = lambda: None
            exit_fail_op.save = fake_save_true
            exit_fail_op.exit = lambda: (_ for _ in ()).throw(RuntimeError("simulated exit error"))
            exit_fail_op.pe = types.SimpleNamespace(cd=lambda _p: None)

            with (
                mock.patch.dict(sys.modules, {"originpro": exit_fail_op}),
                mock.patch.object(export_pulse_origin, "_build_dcr_section", lambda *_a, **_kw: None),
                mock.patch.object(export_eis_origin, "_build_nyquist_and_rct_section", lambda *_a, **_kw: None),
            ):
                with self.assertRaisesRegex(RuntimeError, "simulated exit error"):
                    export_pulse_origin.build_pulse_origin_project(pulse_payload, pulse_target)
                with self.assertRaisesRegex(RuntimeError, "simulated exit error"):
                    export_eis_origin.build_eis_origin_project(eis_payload, eis_target)

            self.assertEqual(pulse_target.read_bytes(), b"ORIGINAL_PULSE_OPJU")
            self.assertEqual(eis_target.read_bytes(), b"ORIGINAL_EIS_OPJU")
            self.assertEqual(list(tmp_root.glob("*__ecmtmp_*")), [])

            # 4) Successful COM session saves to staging path and atomically replaces target.
            saved_paths: list[str] = []

            def fake_save(dest: str) -> bool:
                saved_paths.append(dest)
                Path(dest).write_bytes(b"NEW_OPJU_CONTENT")
                return True

            ok_op = types.ModuleType("originpro")
            ok_op.set_show = lambda _flag: None
            ok_op.new = lambda: None
            ok_op.save = fake_save
            ok_op.exit = lambda: None
            ok_op.pe = types.SimpleNamespace(cd=lambda _p: None)

            with (
                mock.patch.dict(sys.modules, {"originpro": ok_op}),
                mock.patch.object(export_pulse_origin, "_build_dcr_section", lambda *_a, **_kw: None),
                mock.patch.object(export_eis_origin, "_build_nyquist_and_rct_section", lambda *_a, **_kw: None),
            ):
                export_pulse_origin.build_pulse_origin_project(pulse_payload, pulse_target)
                export_eis_origin.build_eis_origin_project(eis_payload, eis_target)

            self.assertEqual(len(saved_paths), 2)
            self.assertTrue(all("__ecmtmp_" in Path(p).name for p in saved_paths))
            self.assertEqual(pulse_target.read_bytes(), b"NEW_OPJU_CONTENT")
            self.assertEqual(eis_target.read_bytes(), b"NEW_OPJU_CONTENT")
            self.assertEqual(list(tmp_root.glob("*__ecmtmp_*")), [])


if __name__ == "__main__":
    unittest.main()
