import importlib.util
import contextlib
import io
import json
import pathlib
import types
import unittest
from unittest.mock import patch


ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "src" / "assets" / "scripts" / "faustus_market_repricing.py"


def load_module():
    spec = importlib.util.spec_from_file_location("faustus_market_repricing", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeAdapter:
    def __init__(self, clipboard_values=None, currencies=None):
        self.actions = []
        self.clipboard_values = iter(clipboard_values or [])
        self.currencies = iter(currencies or [])
        self.window_open = True

    def double_click_price(self):
        self.actions.append("double_click_price")

    def hotkey(self, *keys):
        self.actions.append("hotkey:" + "+".join(keys))

    def read_clipboard(self):
        self.actions.append("read_clipboard")
        return next(self.clipboard_values)

    def write_clipboard(self, value):
        self.actions.append("write_clipboard:" + str(value))

    def recognize_current_currency(self, force_refresh=False):
        self.actions.append("recognize_currency")
        return next(self.currencies)

    def choose_currency(self, currency):
        self.actions.append("choose_currency:" + currency)

    def click_submit_once(self):
        self.actions.append("click_submit")

    def price_window_open(self):
        self.actions.append("price_window_open")
        return self.window_open

    def press_escape(self):
        self.actions.append("press_escape")
        self.window_open = False


class FakeRunAdapter(FakeAdapter):
    ITEM_TEXT = "物品类别: 护甲\n稀有度: 稀有\n测试物品\n--------\n护甲: 100"

    def validate_page(self):
        self.actions.append("validate_page")

    def validate_grid_structure(self):
        self.actions.append("validate_grid")

    def clear_grid_hover(self):
        self.actions.append("clear_grid_hover")

    def copy_item_at(self, column, row):
        return self.ITEM_TEXT if (column, row) == (0, 0) else ""

    def open_price_at(self, column, row):
        self.actions.append(f"open:{column},{row}")
        self.window_open = True

    def click_submit_once(self):
        super().click_submit_once()
        self.window_open = False

    def submission_result(self):
        self.actions.append("submission_result")
        return "repriced"


class GridRunAdapter(FakeRunAdapter):
    ITEM_TEXT = "物品类别: 护甲\n稀有度: 稀有\n测试物品\n术士长袍\n--------\n护甲: 100"

    def __init__(self, cells, *, shared_item=True, mutate_text=True):
        super().__init__()
        self.cells = list(cells)
        self.shared_item = shared_item
        self.mutate_text = mutate_text
        self.shared_price = 100
        self.cell_prices = {cell: 100 for cell in self.cells}
        self.current_cell = None
        self.pending_price = None

    def candidate_cells(self):
        return list(self.cells)

    def copy_item_at(self, column, row):
        cell = (column, row)
        if cell not in self.cell_prices:
            return ""
        price = self.shared_price if self.shared_item else self.cell_prices[cell]
        suffix = f"\n价格: {price}" if self.mutate_text else ""
        return self.ITEM_TEXT + suffix

    def open_price_at(self, column, row):
        self.current_cell = (column, row)
        self.actions.append(f"open:{column},{row}")
        self.window_open = True

    def read_clipboard(self):
        self.actions.append("read_clipboard")
        if self.pending_price is not None:
            return str(self.pending_price)
        return str(self.shared_price if self.shared_item else self.cell_prices[self.current_cell])

    def write_clipboard(self, value):
        self.pending_price = int(value)
        self.actions.append("write_clipboard:" + str(value))

    def recognize_current_currency(self, force_refresh=False):
        self.actions.append("recognize_currency")
        return "chaos"

    def click_submit_once(self):
        self.actions.append("click_submit")
        if self.shared_item:
            self.shared_price = self.pending_price
        else:
            self.cell_prices[self.current_cell] = self.pending_price
        self.pending_price = None
        self.window_open = False


class ProbeGridRunAdapter(GridRunAdapter):
    OTHER_ITEM_TEXT = "物品类别: 护甲\n稀有度: 稀有\n其他物品\n术士长袍\n--------\n护甲: 200"

    def __init__(self, candidates, item_text_by_cell, *, copy_sequences=None):
        super().__init__(candidates, shared_item=False, mutate_text=False)
        self.item_text_by_cell = dict(item_text_by_cell)
        self.copy_sequences = {
            cell: iter(values) for cell, values in (copy_sequences or {}).items()
        }
        self.cell_prices = {cell: 100 for cell in self.item_text_by_cell}

    def copy_item_at(self, column, row):
        cell = (column, row)
        self.actions.append(f"copy:{column},{row}")
        sequence = self.copy_sequences.get(cell)
        if sequence is not None:
            try:
                return next(sequence)
            except StopIteration:
                self.copy_sequences.pop(cell, None)
        return self.item_text_by_cell.get(cell, "")


class FakePreflightAdapter:
    def __init__(self):
        self.actions = []

    def validate_page(self):
        self.actions.append("validate_page")

    def validate_grid_structure(self):
        self.actions.append("validate_grid")


class FaustusAutomationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_module()

    def make_counting_game_adapter(self, ocr_batches, clipboard_values):
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.grid = {"left": 0, "top": 0, "width": 1200, "height": 1200}
        adapter.Button = types.SimpleNamespace(left="left", right="right")
        adapter.Key = types.SimpleNamespace(esc="esc")
        adapter.keyboard = types.SimpleNamespace(press=lambda key: None, release=lambda key: None)
        adapter._price_context = None
        adapter._price_window_open_observation = None
        adapter._price_layout = None
        adapter._price_open_started = None
        adapter.ocr_count = 0
        adapter.actions = []
        batches = iter(ocr_batches)
        clipboard = iter(clipboard_values)

        def capture_ocr(region):
            adapter.ocr_count += 1
            adapter.actions.append(("ocr", dict(region)))
            return next(batches)

        adapter._popup_region = lambda: {"left": 0, "top": 0, "width": 1000, "height": 800}
        adapter.capture_ocr = capture_ocr
        adapter.click = lambda point, button=None, count=1: adapter.actions.append(
            ("click", tuple(round(value) for value in point), button, count)
        )
        adapter.sleep = lambda _seconds=0.08: None
        adapter.hotkey = lambda *keys: adapter.actions.append(("hotkey", keys))
        adapter.read_clipboard = lambda: next(clipboard)
        adapter.write_clipboard = lambda value: adapter.actions.append(("write", str(value)))
        return adapter

    def test_game_window_match_requires_both_title_and_process_name(self):
        self.mod.game_window_titles = lambda: ("流放之路", "Path of Exile")
        self.mod.game_window_process_names = lambda: ("PathOfExile.exe",)

        self.mod._window_title = lambda _hwnd: "流放之路攻略 - 浏览器"
        self.mod.window_process_name = lambda _hwnd: "msedge.exe"
        self.assertFalse(self.mod.window_matches_game(101))

        self.mod._window_title = lambda _hwnd: "流放之路"
        self.mod.window_process_name = lambda _hwnd: "pathofexile.exe"
        self.assertTrue(self.mod.window_matches_game(202))

    @staticmethod
    def repricing_config(item_name="术士长袍", width=2, height=2):
        return {
            "chaosPerDivine": "200",
            "bands": [{
                "start": "1", "end": "", "rangeCurrency": "chaos",
                "discountPercent": "10", "outputCurrency": "chaos",
            }],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {f"*\x1f{item_name}": {"width": width, "height": height}},
                "categories": {},
            },
        }

    def test_probe_text_reused_by_next_candidate_but_not_next_run(self):
        neighbor = "物品类别: 通货\n稀有度: 通货\n混沌石\n--------"
        config = self.repricing_config(width=2, height=1)
        config["item_footprints"]["items"]["*\x1f混沌石"] = {"width": 1, "height": 1}
        adapter = ProbeGridRunAdapter([(0, 0), (1, 0)], {
            (0, 0): GridRunAdapter.ITEM_TEXT, (1, 0): neighbor,
        })
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(io.StringIO()):
            self.mod.run_repricing(config, adapter, preflight_done=True)
            self.assertEqual(adapter.actions.count("copy:1,0"), 1)
            self.assertEqual(adapter.actions.count("open:1,0"), 1)
            self.mod.run_repricing(config, adapter, preflight_done=True)
        self.assertEqual(adapter.actions.count("copy:1,0"), 2)
        self.assertEqual(adapter.actions.count("open:1,0"), 2)

    def test_preflight_done_skips_first_check_but_retains_periodic_check(self):
        adapter = GridRunAdapter([(column, 0) for column in range(12)] + [(0, 1)],
                                 shared_item=False, mutate_text=False)
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(io.StringIO()):
            self.mod.run_repricing(self.repricing_config(width=1, height=1), adapter, preflight_done=True)
        self.assertEqual(adapter.actions.count("validate_page"), 1)
        self.assertEqual(adapter.actions.count("validate_grid"), 1)
        self.assertEqual(adapter.actions.count("clear_grid_hover"), 1)
        self.assertEqual(adapter.actions.count("click_submit"), 13)

    def test_run_stages_and_opt_in_timing_preserve_submission_checks(self):
        output, timing = io.StringIO(), io.StringIO()
        adapter = GridRunAdapter([(0, 0), (1, 0)], shared_item=False, mutate_text=False)
        with patch.object(self.mod, "require_game_foreground", lambda: None), \
                patch.dict(self.mod.os.environ, {"FAUSTUS_TIMING": "1"}), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(timing):
            self.mod.run_repricing(self.repricing_config(width=1, height=1), adapter, preflight_done=True)
        events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
        stages = [event["stage"] for event in events if event["event"] == "stage"]
        self.assertEqual(stages, ["scanning"] + ["probing", "opening", "pricing", "submitting"] * 2)
        measurements = [json.loads(line[len("FAUSTUS_TIMING "):]) for line in timing.getvalue().splitlines()]
        self.assertTrue({"occupancy_scan", "footprint_probe", "open_price_window", "submission_check", "submit_to_next_window"}
                        .issubset({entry["stage"] for entry in measurements}))
        self.assertNotIn("术士长袍", timing.getvalue())
        for measurement in measurements:
            self.assertTrue(set(measurement).issubset({"stage", "ms", "cached"}))
        silent = io.StringIO()
        with patch.dict(self.mod.os.environ, {"FAUSTUS_TIMING": "0"}), contextlib.redirect_stderr(silent):
            self.mod.trace_run_timing("probe", self.mod.time.perf_counter())
        self.assertEqual(silent.getvalue(), "")

    @staticmethod
    def price_candidates(currency="混沌石"):
        def box(left, top, right, bottom):
            return [[left, top], [right, top], [right, bottom], [left, bottom]]

        return [
            {"text": "设置物品价格", "score": 0.99, "box": box(300, 100, 450, 125)},
            {"text": currency, "score": 0.99, "box": box(600, 200, 680, 225)},
            {"text": "上架物品", "score": 0.99, "box": box(550, 350, 680, 380)},
        ]

    def test_page_and_grid_anchors_fail_closed(self):
        valid = [
            {"text": "商人", "score": 0.99, "box": [[0, 0], [10, 0], [10, 10], [0, 10]]},
            {"text": "商店", "score": 0.98, "box": [[0, 12], [10, 12], [10, 22], [0, 22]]},
        ]
        self.assertEqual(self.mod.validate_page_anchors(valid), (True, "page_ok"))
        self.assertEqual(self.mod.validate_page_anchors(valid[:1]), (False, "page_anchor_missing"))
        self.assertEqual(
            self.mod.validate_grid_calibration({"left": 10, "top": 20, "right": 1210, "bottom": 1220, "scaleFactor": 1}),
            (True, "grid_ok"),
        )
        self.assertEqual(self.mod.validate_grid_calibration({"left": 10, "top": 20, "right": 1210, "bottom": 900, "scaleFactor": 1})[0], False)

    def test_recognition_preflight_only_checks_foreground_before_any_adapter_input(self):
        config = {
            "gridCalibration": {"left": 10, "top": 20, "right": 1210, "bottom": 1220, "scaleFactor": 1},
        }
        original_foreground = self.mod.is_game_foreground
        try:
            adapter = FakePreflightAdapter()
            self.mod.is_game_foreground = lambda: True
            self.mod.perform_readonly_preflight(config, adapter)
            self.assertEqual(adapter.actions, ["validate_page", "validate_grid"])

            blocked = FakePreflightAdapter()
            self.mod.is_game_foreground = lambda: False
            with self.assertRaises(self.mod.PageAbort) as failure:
                self.mod.perform_readonly_preflight(config, blocked)
            self.assertEqual(failure.exception.reason_code, "game_not_foreground")
            self.assertEqual(blocked.actions, [])
        finally:
            self.mod.is_game_foreground = original_foreground

    def test_item_identity_returns_only_safe_display_name(self):
        copied = "物品类别: 护甲\n稀 有 度: 稀有\n测试物品\n术士长袍\n--------\n品质: +20%"
        item = self.mod.identify_copied_item(copied)
        self.assertEqual(item["itemName"], "测试物品")
        self.assertNotIn("clipboard", item)
        self.assertNotIn("fingerprint", item)
        self.assertEqual(self.mod.best_effort_item_name(copied), "测试物品")
        self.assertEqual(self.mod.identify_copied_item("任意非空文本")["itemName"], "任意非空文本")

    def test_price_window_test_mode_and_helpers_are_removed(self):
        source = SCRIPT.read_text(encoding="utf-8")
        self.assertNotIn('"price-window-test"', source)
        self.assertFalse(hasattr(self.mod, "run_price_window_test"))
        self.assertFalse(hasattr(self.mod, "_find_first_item"))

    def test_generic_model_only_skips_high_confidence_empty_cells(self):
        probabilities = [[0.0005, 0.0005, 0.999] for _ in range(144)]
        probabilities[0] = [0.90, 0.05, 0.05]
        probabilities[1] = [0.05, 0.90, 0.05]
        probabilities[2] = [0.10, 0.10, 0.80]
        cells, skipped = self.mod.select_market_candidate_cells(probabilities)
        self.assertEqual(cells, [(0, 0), (1, 0), (2, 0)])
        self.assertEqual(skipped, 141)

    def test_clipboard_probe_recovers_multicell_item_from_internal_visual_hit(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            occupied = {
                (column, row): GridRunAdapter.ITEM_TEXT
                for row in range(2) for column in range(2)
            }
            adapter = ProbeGridRunAdapter([(1, 1)], occupied)
            with contextlib.redirect_stdout(io.StringIO()):
                self.mod.run_repricing(self.repricing_config(), adapter)
            self.assertEqual(adapter.actions.count("click_submit"), 1)
            self.assertEqual(sum(action.startswith("open:") for action in adapter.actions), 1)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_clipboard_probe_separates_adjacent_items_with_different_text(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            occupied = {
                **{(column, row): GridRunAdapter.ITEM_TEXT for row in range(2) for column in range(2)},
                **{(column, row): ProbeGridRunAdapter.OTHER_ITEM_TEXT for row in range(2) for column in range(2, 4)},
            }
            adapter = ProbeGridRunAdapter([(1, 0), (2, 0)], occupied)
            with contextlib.redirect_stdout(io.StringIO()):
                self.mod.run_repricing(self.repricing_config(), adapter)
            self.assertEqual(adapter.actions.count("click_submit"), 2)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_clipboard_probe_keeps_identical_multicell_multiple_placements_ambiguous(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            occupied = {(column, 0): GridRunAdapter.ITEM_TEXT for column in range(3)}
            adapter = ProbeGridRunAdapter([(1, 0)], occupied)
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(self.repricing_config(width=2, height=1), adapter)
            self.assertFalse(any(action.startswith("open:") for action in adapter.actions))
            self.assertIn('"reasonCode": "item_footprint_ambiguous"', output.getvalue())
        finally:
            self.mod.require_game_foreground = original_gate

    def test_clipboard_probe_retries_one_transient_empty_result(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            occupied = {(0, 0): GridRunAdapter.ITEM_TEXT, (1, 0): GridRunAdapter.ITEM_TEXT}
            adapter = ProbeGridRunAdapter(
                [(0, 0)], occupied,
                copy_sequences={(1, 0): ["", GridRunAdapter.ITEM_TEXT]},
            )
            with contextlib.redirect_stdout(io.StringIO()):
                self.mod.run_repricing(self.repricing_config(width=2, height=1), adapter)
            self.assertEqual(adapter.actions.count("copy:1,0"), 2)
            self.assertEqual(adapter.actions.count("click_submit"), 1)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_clipboard_probe_persistent_empty_is_cached_and_safely_skipped(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            occupied = {(0, 0): GridRunAdapter.ITEM_TEXT}
            adapter = ProbeGridRunAdapter([(0, 0)], occupied)
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(self.repricing_config(width=2, height=1), adapter)
            self.assertEqual(adapter.actions.count("copy:1,0"), 2)
            self.assertFalse(any(action.startswith("open:") for action in adapter.actions))
            self.assertIn('"reasonCode": "item_footprint_ambiguous"', output.getvalue())
        finally:
            self.mod.require_game_foreground = original_gate

    def test_multicell_item_is_repriced_once_even_when_copied_text_changes_after_submit(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            for width, height in ((2, 2), (1, 4), (2, 3), (2, 4)):
                cells = [(column, row) for row in range(height) for column in range(width)]
                adapter = GridRunAdapter(list(reversed(cells)), shared_item=True, mutate_text=True)
                with self.subTest(width=width, height=height), contextlib.redirect_stdout(io.StringIO()):
                    self.mod.run_repricing(self.repricing_config(width=width, height=height), adapter)
                self.assertEqual(adapter.actions.count("click_submit"), 1)
                self.assertEqual(sum(action.startswith("open:") for action in adapter.actions), 1)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_identical_independent_single_cell_items_are_each_repriced_once(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            adapter = GridRunAdapter([(0, 0), (1, 0)], shared_item=False, mutate_text=False)
            with contextlib.redirect_stdout(io.StringIO()):
                self.mod.run_repricing(self.repricing_config(width=1, height=1), adapter)
            self.assertEqual(adapter.actions.count("click_submit"), 2)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_unknown_or_visually_incomplete_footprint_never_opens_price_window(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            unknown = GridRunAdapter([(0, 0)], shared_item=True)
            unknown_output = io.StringIO()
            config = self.repricing_config()
            config["item_footprints"] = {"schemaVersion": 1, "items": {}, "categories": {}}
            with contextlib.redirect_stdout(unknown_output):
                self.mod.run_repricing(config, unknown)
            self.assertFalse(any(action.startswith("open:") for action in unknown.actions))
            self.assertIn('"reasonCode": "item_footprint_unknown"', unknown_output.getvalue())

            incomplete = GridRunAdapter([(0, 0), (1, 0), (0, 1)], shared_item=True)
            incomplete_output = io.StringIO()
            with contextlib.redirect_stdout(incomplete_output):
                self.mod.run_repricing(self.repricing_config(), incomplete)
            self.assertFalse(any(action.startswith("open:") for action in incomplete.actions))
            self.assertIn('"reasonCode": "item_footprint_ambiguous"', incomplete_output.getvalue())
        finally:
            self.mod.require_game_foreground = original_gate

    def test_locked_item_without_price_window_is_skipped_and_next_item_is_repriced(self):
        self_module = self.mod

        class LockedFirstAdapter(GridRunAdapter):
            def __init__(self):
                super().__init__([(0, 0), (1, 0)], shared_item=False, mutate_text=False)

            def open_price_at(self, column, row):
                if (column, row) == (0, 0):
                    self.actions.append("open:0,0")
                    self.window_open = False
                    raise self_module.ItemSkip("price_window_anchor_missing")
                super().open_price_at(column, row)

        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            adapter = LockedFirstAdapter()
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(self.repricing_config(width=1, height=1), adapter)
            events = [json.loads(line[6:]) for line in output.getvalue().splitlines()
                      if line.startswith("EVENT ")]
            items = [event for event in events if event["event"] == "item"]
            self.assertEqual([item["reasonCode"] for item in items],
                             ["price_window_anchor_missing", "repriced"])
            self.assertEqual(adapter.actions.count("click_submit"), 1)
            self.assertEqual(events[-1]["event"], "completed")
        finally:
            self.mod.require_game_foreground = original_gate

    def test_periodic_validation_clears_hover_after_skipped_item(self):
        self_module = self.mod

        class HoverSensitiveAdapter(GridRunAdapter):
            UNKNOWN_TEXT = "物品类别: 未知\n稀有度: 稀有\n未知物品\n--------"

            def __init__(self):
                super().__init__([(column, 0) for column in range(12)] + [(0, 1)],
                                 shared_item=False, mutate_text=False)
                self.hovering_grid = False

            def copy_item_at(self, column, row):
                self.hovering_grid = True
                if (column, row) == (11, 0):
                    return self.UNKNOWN_TEXT
                return super().copy_item_at(column, row)

            def clear_grid_hover(self):
                self.actions.append("clear_grid_hover")
                self.hovering_grid = False

            def validate_grid_structure(self):
                if self.hovering_grid:
                    raise self_module.PageAbort("grid_structure_invalid")
                super().validate_grid_structure()

        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            adapter = HoverSensitiveAdapter()
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(self.repricing_config(width=1, height=1), adapter)
            events = [json.loads(line[6:]) for line in output.getvalue().splitlines()
                      if line.startswith("EVENT ")]
            reasons = [event.get("reasonCode") for event in events if event["event"] == "item"]
            self.assertIn("item_footprint_unknown", reasons)
            self.assertEqual(adapter.actions.count("clear_grid_hover"), 2)
            self.assertEqual(events[-1]["event"], "completed")
        finally:
            self.mod.require_game_foreground = original_gate

    def test_footprint_geometry_enumerates_in_bounds_non_overlapping_rectangles(self):
        footprint = {"width": 2, "height": 2}
        rectangles = self.mod.candidate_footprint_rectangles((4, 4), footprint, set())
        self.assertEqual(len(rectangles), 4)
        self.assertIn({(4, 4), (5, 4), (4, 5), (5, 5)}, rectangles)
        self.assertEqual(
            self.mod.candidate_footprint_rectangles((0, 0), footprint, set()),
            [{(0, 0), (1, 0), (0, 1), (1, 1)}],
        )
        self.assertNotIn(
            {(4, 4), (5, 4), (4, 5), (5, 5)},
            self.mod.candidate_footprint_rectangles((4, 4), footprint, {(5, 5)}),
        )

    def test_failed_multicell_item_is_not_retried_from_another_covered_cell(self):
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            adapter = GridRunAdapter([(0, 0), (1, 0), (0, 1), (1, 1)], shared_item=True)
            config = self.repricing_config()
            config["bands"][0]["start"] = "200"
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(config, adapter)
            self.assertEqual(sum(action.startswith("open:") for action in adapter.actions), 1)
            self.assertEqual(adapter.actions.count("click_submit"), 0)
            self.assertEqual(output.getvalue().count('"reasonCode": "no_matching_band"'), 1)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_read_price_uses_exact_double_click_select_copy_order_and_full_clipboard_integer(self):
        adapter = FakeAdapter(clipboard_values=["1000"])
        self.assertEqual(self.mod.read_full_price(adapter), 1000)
        self.assertEqual(adapter.actions, [
            "double_click_price", "hotkey:ctrl+a", "hotkey:ctrl+c", "read_clipboard"
        ])
        for invalid in ("000", "0", "1,000", "1000 混沌石", ""):
            with self.assertRaises(self.mod.ItemSkip):
                self.mod.parse_positive_price(invalid)
        self.assertEqual(self.mod.parse_positive_price("1000"), 1000)

    def test_currency_ocr_requires_exact_unique_high_confidence_text(self):
        box = [[0, 0], [20, 0], [20, 10], [0, 10]]
        self.assertEqual(self.mod.select_unique_currency([{"text": "混沌石", "score": 0.99, "box": box}]), "chaos")
        self.assertEqual(self.mod.select_unique_currency([{"text": "神圣石", "score": 0.99, "box": box}]), "divine")
        for candidates in (
            [{"text": "混沌石", "score": 0.70, "box": box}],
            [{"text": "混沌石", "score": 0.99, "box": box}, {"text": "混沌石", "score": 0.98, "box": box}],
            [{"text": "点金石", "score": 0.99, "box": box}],
        ):
            with self.assertRaises(self.mod.ItemSkip):
                self.mod.select_unique_currency(candidates)

    def test_fixture_ocr_finds_currency_words_but_never_uses_visual_price(self):
        fixture = ROOT / "test" / "fixtures" / "faustus"
        current = self.mod.ocr_image(fixture / "current-chaos-control.png")
        dropdown = self.mod.ocr_image(fixture / "currency-dropdown.png")
        truncated = self.mod.ocr_image(fixture / "truncated-1000-control.png")
        self.assertIn("混沌石", [item["text"] for item in current])
        self.assertEqual(self.mod.select_unique_currency(current), "chaos")
        self.assertIn("chaos", self.mod.find_dropdown_currencies(dropdown))
        self.assertIn("divine", self.mod.find_dropdown_currencies(dropdown))
        self.assertIn("000", [item["text"] for item in truncated])
        self.assertEqual(self.mod.read_full_price(FakeAdapter(clipboard_values=["1000"])), 1000)

    def test_currency_change_writes_price_then_selects_currency_and_submits_once(self):
        for old, new in (("divine", "chaos"), ("chaos", "divine")):
            with self.subTest(old=old, new=new):
                adapter = FakeAdapter()
                result = self.mod.execute_price_transaction(adapter, {
                    "newPrice": 360, "newCurrency": new, "oldCurrency": old})
                self.assertEqual(result, "repriced")
                self.assertEqual(adapter.actions, [
                    "write_clipboard:360", "hotkey:ctrl+v",
                    "choose_currency:" + new, "click_submit",
                ])

    def test_same_currency_writes_price_and_submits_without_rechecking(self):
        adapter = FakeAdapter()
        result = self.mod.execute_price_transaction(adapter, {
            "newPrice": 90, "newCurrency": "chaos", "oldCurrency": "chaos",
        })
        self.assertEqual(result, "repriced")
        self.assertEqual(adapter.actions, [
            "write_clipboard:90", "hotkey:ctrl+v",
            "click_submit",
        ])

    def test_successful_same_currency_repricing_uses_two_ocr_passes(self):
        adapter = self.make_counting_game_adapter([
            self.price_candidates("混沌石"),
            [],
        ], ["100"])

        adapter.open_price_at(0, 0)
        old_price = self.mod.read_full_price(adapter)
        old_currency = adapter.recognize_current_currency()
        self.assertEqual((old_price, old_currency), (100, "chaos"))
        self.mod.execute_price_transaction(adapter, {
            "newPrice": 90, "newCurrency": "chaos", "oldCurrency": "chaos",
        })
        self.assertEqual(adapter.submission_result(), "repriced")

        self.assertEqual(adapter.ocr_count, 2)
        self.assertIsNone(adapter._price_context)
        self.assertFalse(adapter.price_window_open())
        self.assertEqual(adapter.ocr_count, 2)

    def test_successful_currency_change_repricing_uses_three_ocr_passes(self):
        divine_option = self.price_candidates("神圣石")[1]
        divine_option["box"] = [[600, 270], [680, 270], [680, 295], [600, 295]]
        adapter = self.make_counting_game_adapter([
            self.price_candidates("混沌石"),
            [divine_option],
            [],
        ], ["200"])

        adapter.open_price_at(0, 0)
        self.assertEqual(self.mod.read_full_price(adapter), 200)
        self.assertEqual(adapter.recognize_current_currency(), "chaos")
        self.mod.execute_price_transaction(adapter, {
            "newPrice": 1, "newCurrency": "divine", "oldCurrency": "chaos",
        })
        self.assertEqual(adapter.submission_result(), "repriced")

        self.assertEqual(adapter.ocr_count, 3)
        self.assertIsNone(adapter._price_context)

    def test_submission_result_reuses_one_snapshot_for_warning_and_window_state(self):
        warning = {"text": "操作太频繁，请等待冷却", "score": 0.99,
                   "box": [[100, 50], [300, 50], [300, 80], [100, 80]]}
        adapter = self.make_counting_game_adapter([
            [*self.price_candidates("混沌石"), warning],
        ], [])

        self.assertEqual(adapter.submission_result(), "submit_warning")
        self.assertTrue(adapter.price_window_open())
        self.assertEqual(adapter.ocr_count, 1)

        abnormal = self.make_counting_game_adapter([
            self.price_candidates("混沌石"),
        ], [])
        self.assertEqual(abnormal.submission_result(), "submit_abnormal")
        self.assertTrue(abnormal.price_window_open())
        self.assertEqual(abnormal.ocr_count, 1)

    def test_price_context_is_invalidated_between_items_and_after_close(self):
        adapter = self.make_counting_game_adapter([
            self.price_candidates("混沌石"),
            self.price_candidates("混沌石")[:2],
        ], [])
        adapter.open_price_at(0, 0)
        first_context = adapter._price_context
        adapter.open_price_at(1, 0)
        self.assertEqual(adapter.ocr_count, 2)
        self.assertIsNot(adapter._price_context, first_context)

        closing = self.make_counting_game_adapter([
            self.price_candidates("混沌石"),
            [],
        ], [])
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            closing.open_price_at(0, 0)
            self.assertTrue(self.mod.safe_close_price_window(closing))
            self.assertEqual(closing.ocr_count, 2)
            self.assertIsNone(closing._price_context)
            self.assertFalse(closing._price_window_open_observation)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_layout_reuse_reads_each_items_currency_and_price_in_small_regions(self):
        first, second = self.price_candidates(), self.price_candidates("神圣石")
        adapter = self.make_counting_game_adapter([first, [], second[:2]], ["1000", "2"])
        adapter.open_price_at(0, 0)
        self.assertEqual(self.mod.read_full_price(adapter), 1000)
        self.assertEqual(adapter.recognize_current_currency(), "chaos")
        self.mod.execute_price_transaction(adapter, {"oldCurrency": "chaos", "newCurrency": "chaos", "newPrice": 900})
        self.assertEqual(adapter.submission_result(), "repriced")
        layout = adapter._price_layout
        adapter.open_price_at(1, 0)
        self.assertEqual(self.mod.read_full_price(adapter), 2)
        self.assertEqual(adapter.recognize_current_currency(), "divine")
        self.assertIs(adapter._price_layout, layout)
        self.assertNotIn("currencyCode", layout)
        regions = [action[1] for action in adapter.actions if action[0] == "ocr"]
        # 提交快速关闭 OCR 与第二件合并局部 OCR 均远小于整弹窗区。
        self.assertEqual(len(regions), 3)
        self.assertLess(regions[1]["width"] * regions[1]["height"], 800000 * 0.1)
        self.assertLess(regions[2]["width"] * regions[2]["height"], 800000 * 0.15)
        fresh = self.make_counting_game_adapter([second], [])
        fresh.open_price_at(0, 0)
        self.assertEqual(fresh.actions[1], ("ocr", fresh._popup_region()))

    def test_local_uncertainty_and_geometry_changes_fall_back_to_full_recognition(self):
        first = self.price_candidates()
        moved = self.price_candidates("神圣石")
        for candidate in moved:
            candidate["box"] = [[x + 15, y + 15] for x, y in candidate["box"]]
        low = {**first[1], "score": 0.2}
        cases = ([], [moved[0], first[1]], [first[0]],
                 [first[0], low], [first[0], first[1], first[1]],
                 [first[0], moved[1]])
        for local in cases:
            with self.subTest(local=local):
                adapter = self.make_counting_game_adapter([first, local, moved], [])
                adapter.open_price_at(0, 0)
                old_layout = adapter._price_layout
                adapter.open_price_at(1, 0)
                self.assertEqual(adapter.recognize_current_currency(), "divine")
                self.assertIsNot(adapter._price_layout, old_layout)
                self.assertEqual(adapter._price_layout["title"]["box"], moved[0]["box"])
                self.assertEqual(adapter.actions[-1], ("ocr", adapter._popup_region()))

    def test_submission_fast_close_avoids_full_ocr_and_falls_back_on_open_window(self):
        first = self.price_candidates("混沌石")
        warning = {"text": "操作太频繁，请等待冷却", "score": 0.99,
                   "box": [[100, 50], [300, 50], [300, 80], [100, 80]]}
        # 正常关闭：仅扫极小标题框即返回 repriced，不触发整弹窗区 OCR。
        fast = self.make_counting_game_adapter([first, []], ["100"])
        fast.open_price_at(0, 0)
        self.mod.execute_price_transaction(fast, {"oldCurrency": "chaos", "newCurrency": "chaos", "newPrice": 90})
        self.assertEqual(fast.submission_result(), "repriced")
        fast_ocr_regions = [action[1] for action in fast.actions if action[0] == "ocr"]
        self.assertEqual(len(fast_ocr_regions), 2)
        self.assertNotEqual(fast_ocr_regions[1], fast._popup_region())

        # 提交后标题仍在：先扫局部标题框发现未关闭，随即回退全区 OCR 捕获警告。
        fallback = self.make_counting_game_adapter([first, [first[0]], [*first, warning]], ["100"])
        fallback.open_price_at(0, 0)
        self.mod.execute_price_transaction(fallback, {"oldCurrency": "chaos", "newCurrency": "chaos", "newPrice": 90})
        self.assertEqual(fallback.submission_result(), "submit_warning")
        self.assertTrue(fallback.price_window_open())
        fallback_ocr_regions = [action[1] for action in fallback.actions if action[0] == "ocr"]
        self.assertEqual(len(fallback_ocr_regions), 3)
        self.assertEqual(fallback_ocr_regions[-1], fallback._popup_region())

    def test_worker_loop_resets_state_across_runs_and_exits_on_shutdown(self):
        import tempfile

        class StubWorkerAdapter:
            def __init__(self):
                self.resets = []
                self.closed = False
                self.released = 0
                self._price_layout = {"stale": True}

            def reset_run(self, config):
                self.resets.append(config.get("chaosPerDivine"))
                self._price_layout = None

            def read_clipboard(self):
                return "prev"

            def write_clipboard(self, _value):
                pass

            def validate_page(self):
                pass

            def validate_grid_structure(self):
                pass

            def candidate_cells(self):
                return []

            def release_inputs(self):
                self.released += 1

            def close(self):
                self.closed = True

        with tempfile.TemporaryDirectory() as tmpdir:
            cfg1 = pathlib.Path(tmpdir) / "run1.json"
            cfg2 = pathlib.Path(tmpdir) / "run2.json"
            base = {
                "bands": [{"start": "1", "end": "", "rangeCurrency": "chaos", "discountPercent": "10", "outputCurrency": "chaos"}],
                "gridCalibration": {"left": 0, "top": 0, "right": 600, "bottom": 600, "scaleFactor": 1},
            }
            cfg1.write_text(json.dumps({**base, "chaosPerDivine": "200"}), encoding="utf-8")
            cfg2.write_text(json.dumps({**base, "chaosPerDivine": "180"}), encoding="utf-8")
            adapter = StubWorkerAdapter()
            commands = io.StringIO(
                json.dumps({"cmd": "run", "configPath": str(cfg1)}) + "\n"
                + json.dumps({"cmd": "run", "configPath": str(cfg2)}) + "\n"
                + json.dumps({"cmd": "shutdown"}) + "\n"
            )
            output = io.StringIO()
            with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
                code = self.mod.run_worker_loop(stdin_stream=commands, adapter_factory=lambda: adapter)
            self.assertEqual(code, 0)
            self.assertEqual(adapter.resets, ["200", "180"])
            self.assertIsNone(adapter._price_layout)
            self.assertTrue(adapter.closed)
            events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
            self.assertEqual(events[0]["event"], "worker-ready")
            self.assertEqual(sum(1 for e in events if e["event"] == "completed"), 2)

    def test_popup_bounds_change_bypasses_local_layout_and_failure_never_types(self):
        adapter = self.make_counting_game_adapter([self.price_candidates(), []], [])
        adapter.open_price_at(0, 0)
        adapter._popup_region = lambda: {"left": 10, "top": 0, "width": 1000, "height": 800}
        with self.assertRaises(self.mod.ItemSkip):
            adapter.open_price_at(1, 0)
        self.assertIsNone(adapter._price_context)
        self.assertIsNone(adapter._price_layout)
        self.assertFalse(any(action[0] in ("hotkey", "write") for action in adapter.actions))
        self.assertEqual(adapter.ocr_count, 2)

    def test_local_and_full_failure_clear_layout_without_price_input(self):
        adapter = self.make_counting_game_adapter([self.price_candidates(), [], []], [])
        adapter.open_price_at(0, 0)
        with self.assertRaises(self.mod.ItemSkip):
            adapter.open_price_at(1, 0)
        self.assertIsNone(adapter._price_layout)
        self.assertIsNone(adapter._price_context)
        self.assertFalse(any(action[0] in ("hotkey", "write") for action in adapter.actions))

    def test_direct_paste_replaces_selected_price_before_changing_currency(self):
        class SelectedPriceAdapter(FakeAdapter):
            def __init__(self, price):
                super().__init__()
                self.value, self.clipboard, self.selected = price, "", False

            def hotkey(self, *keys):
                super().hotkey(*keys)
                if keys == ("ctrl", "a"):
                    self.selected = True
                elif keys == ("ctrl", "c"):
                    self.clipboard = self.value if self.selected else ""
                elif keys == ("ctrl", "v"):
                    self.value = self.clipboard if self.selected else self.value + self.clipboard
                    self.selected = False

            def read_clipboard(self):
                return self.clipboard

            def write_clipboard(self, value):
                self.clipboard = value

        for old_price, new_price in (("1000", 9), ("2", 360), ("100", 90)):
            for old, new in (("chaos", "chaos"), ("chaos", "divine"), ("divine", "chaos")):
                with self.subTest(price=old_price, old=old, new=new):
                    adapter = SelectedPriceAdapter(old_price)
                    self.assertEqual(self.mod.read_full_price(adapter), int(old_price))
                    self.mod.execute_price_transaction(adapter, {
                        "oldCurrency": old, "newCurrency": new, "newPrice": new_price})
                    self.assertEqual(adapter.value, str(new_price))
                    self.assertEqual(adapter.actions.count("double_click_price"), 1)
                    self.assertEqual(adapter.actions.count("hotkey:ctrl+a"), 1)
                    self.assertEqual(adapter.actions.count("click_submit"), 1)

    def test_timing_is_opt_in_and_contains_only_numeric_metrics(self):
        adapter = self.make_counting_game_adapter([], [])
        with patch.dict(self.mod.os.environ, {"FAUSTUS_TIMING": "0"}), contextlib.redirect_stderr(io.StringIO()) as output:
            adapter.trace_timing("ocr", self.mod.time.perf_counter(), pixels=100)
        self.assertEqual(output.getvalue(), "")
        with patch.dict(self.mod.os.environ, {"FAUSTUS_TIMING": "1"}), contextlib.redirect_stderr(io.StringIO()) as output:
            adapter.trace_timing("ocr", self.mod.time.perf_counter(), pixels=100)
        data = json.loads(output.getvalue().removeprefix("FAUSTUS_TIMING "))
        self.assertEqual(set(data), {"stage", "ms", "pixels"})
        self.assertGreaterEqual(data["ms"], 0)

    def test_currency_dropdown_failure_never_submits(self):
        adapter = self.make_counting_game_adapter([
            self.price_candidates("混沌石"),
            [],
        ], [])
        adapter.open_price_at(0, 0)
        with self.assertRaises(self.mod.ItemSkip) as failure:
            adapter.choose_currency("divine")
        self.assertEqual(failure.exception.reason_code, "currency_option_uncertain")
        submit_point = tuple(round(value) for value in self.mod._box_center(
            adapter._price_context["submit"]["box"]
        ))
        self.assertFalse(any(action[0] == "click" and action[1] == submit_point
                             for action in adapter.actions if isinstance(action, tuple)))

    def test_safe_close_requires_known_window_and_confirms_it_closed(self):
        adapter = FakeAdapter()
        self.assertTrue(self.mod.safe_close_price_window(adapter))
        self.assertEqual(adapter.actions, ["price_window_open", "press_escape", "price_window_open"])
        unknown = FakeAdapter()
        unknown.window_open = False
        with self.assertRaises(self.mod.PageAbort):
            self.mod.safe_close_price_window(unknown)

        close_failed = FakeAdapter()
        close_failed.press_escape = lambda: close_failed.actions.append("press_escape")
        with self.assertRaises(self.mod.PageAbort) as failure:
            self.mod.safe_close_price_window(close_failed)
        self.assertEqual(failure.exception.reason_code, "price_window_close_failed")
        self.assertEqual(close_failed.actions.count("press_escape"), 2)

    def test_run_emits_only_structured_success_and_stable_skip_events(self):
        config = {
            "chaosPerDivine": "200",
            "bands": [{
                "start": "1", "end": "", "rangeCurrency": "chaos",
                "discountPercent": "10", "outputCurrency": "chaos",
            }],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {"*\x1f测试物品": {"width": 1, "height": 1}},
                "categories": {},
            },
        }
        original_gate = self.mod.require_game_foreground
        self.mod.require_game_foreground = lambda: None
        try:
            adapter = FakeRunAdapter(clipboard_values=["100", "90"], currencies=["chaos", "chaos"])
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(config, adapter)
            events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
            items = [event for event in events if event["event"] == "item"]
            self.assertEqual(items, [{
                "event": "item", "itemName": "测试物品", "grid": "1,1",
                "oldPrice": 100, "oldCurrency": "chaos", "newPrice": 90,
                "newCurrency": "chaos", "reasonCode": "repriced",
            }])
            self.assertEqual(events[-1]["event"], "completed")
            self.assertEqual(adapter.actions.count("click_submit"), 1)
            self.assertNotIn("clipboard", items[0])
            self.assertNotIn("fingerprint", items[0])

            skipped = FakeRunAdapter(clipboard_values=["100"], currencies=["chaos"])
            skip_config = {**config, "bands": [{**config["bands"][0], "start": "200"}]}
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.mod.run_repricing(skip_config, skipped)
            item = next(json.loads(line[6:]) for line in output.getvalue().splitlines()
                        if line.startswith("EVENT ") and json.loads(line[6:])["event"] == "item")
            self.assertEqual(item["reasonCode"], "no_matching_band")
            self.assertNotIn("click_submit", skipped.actions)
        finally:
            self.mod.require_game_foreground = original_gate

    def test_script_loads_occupancy_classifier_under_isolated_sys_path(self):
        import subprocess
        import sys
        import tempfile

        weights_path = ROOT / "src" / "assets" / "models" / "slot-highlight" / "weights.npz"
        probe = (
            "import importlib.util, numpy as np, pathlib; "
            f"spec = importlib.util.spec_from_file_location('faustus_iso', {str(SCRIPT)!r}); "
            "mod = importlib.util.module_from_spec(spec); "
            "spec.loader.exec_module(mod); "
            f"clf = mod.load_occupancy_model({{'weights_path': {str(weights_path)!r}}}); "
            "assert clf is not None; "
            "from slot_highlight_classifier import classify_empty_slots; "
            "probs, _ = classify_empty_slots(np.zeros((240, 240, 3), dtype=np.uint8), 12, 12, clf, order='row-major'); "
            "assert probs.shape == (144, 3); "
            "print('OK')"
        )
        result = subprocess.run(
            [sys.executable, "-I", "-c", probe],
            cwd=tempfile.gettempdir(),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        self.assertEqual(result.stdout.strip(), "OK")

    def test_page_candidates_clamps_header_region_to_monitor_bounds(self):
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.config = {
            "gridCalibration": {
                "left": 30, "top": 359, "right": 1223, "bottom": 1554,
                "displayId": "1693291493", "scaleFactor": 1.75,
            }
        }
        adapter.grid = self.mod._grid_region(adapter.config["gridCalibration"])
        adapter._monitor = lambda: {"left": 0, "top": 0, "width": 3840, "height": 2160}
        captured = []
        adapter.capture_ocr = lambda region: (captured.append(region) or [])
        adapter.page_candidates()
        self.assertEqual(captured, [{"left": 30, "top": 0, "width": 1193, "height": 359}])

    def test_ocr_engine_uses_max_det_limit_and_bounded_threads(self):
        captured_params = {}

        class StubRapidOCR:
            def __init__(self, params=None):
                captured_params.update(params or {})

        fake_rapidocr = types.SimpleNamespace(
            __file__=str(ROOT / "fake_rapidocr" / "__init__.py"),
            RapidOCR=StubRapidOCR,
        )
        original_engine = self.mod._OCR_ENGINE
        try:
            self.mod._OCR_ENGINE = None
            with patch.dict("sys.modules", {"rapidocr": fake_rapidocr}):
                self.mod._ocr_engine()
        finally:
            self.mod._OCR_ENGINE = original_engine

        self.assertEqual(captured_params.get("Det.limit_type"), "max")
        self.assertEqual(captured_params.get("Global.use_cls"), False)
        self.assertEqual(captured_params.get("EngineConfig.onnxruntime.inter_op_num_threads"), 1)
        threads = captured_params.get("EngineConfig.onnxruntime.intra_op_num_threads")
        self.assertIsInstance(threads, int)
        self.assertGreaterEqual(threads, 1)
        self.assertLessEqual(threads, 4)

    def test_ocr_downscale_restores_coordinates_and_falls_back_to_native_resolution(self):
        import numpy as np

        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.config = {
            "gridCalibration": {
                "left": 0, "top": 0, "right": 1200, "bottom": 1200, "scaleFactor": 1.75,
            }
        }
        adapter._price_context = None
        adapter._price_window_open_observation = None
        adapter._price_layout = None
        adapter._price_open_started = None
        adapter._force_native_ocr = False
        adapter._last_ocr_was_downscaled = False
        adapter._popup_region = lambda: {"left": 100, "top": 200, "width": 2000, "height": 1200}
        adapter.capture = lambda region: np.zeros((region["height"], region["width"], 3), dtype=np.uint8)

        calls = []

        def fake_ocr_image(image, offset=(0, 0), scale=1.0):
            calls.append(scale)
            if scale < 0.999:
                # 模拟下采样未识别出完整锚点，触发原图回退。
                return []
            return self.price_candidates("混沌石")

        with patch.object(self.mod, "ocr_image", fake_ocr_image):
            ctx = adapter.price_context()

        self.assertEqual(len(calls), 2)
        self.assertLess(calls[0], 0.95)
        self.assertEqual(calls[1], 1.0)
        self.assertEqual(ctx["currencyCode"], "chaos")

        # 验证 _unpack_ocr 按缩放比精确还原坐标。
        fake_output = types.SimpleNamespace(
            boxes=[[[50.0, 25.0], [100.0, 25.0], [100.0, 40.0], [50.0, 40.0]]],
            txts=["混沌石"],
            scores=[0.99],
        )
        unpacked = self.mod._unpack_ocr(fake_output, offset=(10, 20), scale_xy=(0.5, 0.5))
        self.assertEqual(unpacked[0]["box"], [[110.0, 70.0], [210.0, 70.0], [210.0, 100.0], [110.0, 100.0]])

    def test_move_skips_redundant_sleep_when_already_at_target(self):
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.mouse = types.SimpleNamespace(position=(300, 400))
        sleeps = []
        adapter.sleep = lambda seconds=0.05: sleeps.append(seconds)
        with patch.object(self.mod, "require_game_foreground", lambda: None):
            adapter.move((301, 399))
        self.assertEqual(sleeps, [])

    def test_open_price_at_exits_early_on_dark_background_text_change(self):
        import numpy as np

        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.np = np
        adapter.cv2 = object()
        adapter.mss = object()
        adapter.grid = {"left": 0, "top": 0, "width": 1200, "height": 1200}
        adapter.Button = types.SimpleNamespace(left="left", right="right")
        adapter._price_context = None
        adapter._price_window_open_observation = None
        adapter._price_layout = None
        adapter._price_open_started = None
        adapter._popup_region = lambda: {"left": 0, "top": 0, "width": 1000, "height": 800}

        dark_before = np.full((60, 200, 3), 20, dtype=np.uint8)
        dark_after = dark_before.copy()
        # 仅 3% 像素变亮（模拟暗底色弹出标题文字），全图平均差不足 6.0，但显著变化占比 >= 1.5%。
        dark_after[20:26, 40:100, :] = 180
        frames = iter([dark_before, dark_after])
        adapter.capture = lambda _region: next(frames)
        sleeps = []
        adapter.sleep = lambda seconds=0.05: sleeps.append(seconds)
        adapter.click = lambda _point, button=None, count=1: None
        adapter.price_context = lambda: {"ok": True}

        adapter.open_price_at(0, 0)
        self.assertEqual(sleeps, [0.01])

    def test_diagonal_fast_path_probes_only_two_cells_for_multicell_item(self):
        occupied = {
            (column, row): GridRunAdapter.ITEM_TEXT
            for row in range(4, 8) for column in range(4, 6)
        }
        adapter = ProbeGridRunAdapter(list(occupied.keys()), occupied)
        # 将其他 136 格标记为视觉高置信空格，验证 2x4 仅复制左上 (4,4) 与右下 (5,7) 共 2 格。
        adapter._high_confidence_empty_slots = {
            (c, r) for r in range(12) for c in range(12) if (c, r) not in occupied
        }
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(io.StringIO()):
            self.mod.run_repricing(self.repricing_config(width=2, height=4), adapter, preflight_done=True)
        copies = [action for action in adapter.actions if action.startswith("copy:")]
        self.assertEqual(copies, ["copy:4,4", "copy:5,7"])
        self.assertEqual(adapter.actions.count("click_submit"), 1)

    def test_diagonal_fast_path_falls_back_on_visual_false_empty_and_keeps_ambiguity_safe(self):
        # 场景 A：视觉高置信空格误判了 2x2 左上角 (0,0)，扫描从 (1,0) 开始时自动回退完整探测并救回。
        occupied = {
            (column, row): GridRunAdapter.ITEM_TEXT
            for row in range(2) for column in range(2)
        }
        adapter = ProbeGridRunAdapter([(1, 0), (0, 1), (1, 1)], occupied)
        adapter._high_confidence_empty_slots = {
            (c, r) for r in range(12) for c in range(12) if (c, r) not in {(1, 0), (0, 1), (1, 1)}
        }
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(io.StringIO()):
            self.mod.run_repricing(self.repricing_config(width=2, height=2), adapter, preflight_done=True)
        self.assertEqual(adapter.actions.count("click_submit"), 1)
        self.assertEqual(sum(action.startswith("open:") for action in adapter.actions), 1)

        # 场景 B：紧邻未处理同文本 2x1 物品（从中间格 (1,0) 进入）时，仍保持安全歧义跳过。
        ambiguous_occupied = {(c, 0): GridRunAdapter.ITEM_TEXT for c in range(3)}
        ambiguous_adapter = ProbeGridRunAdapter([(1, 0)], ambiguous_occupied)
        ambiguous_adapter._high_confidence_empty_slots = {
            (c, r) for r in range(12) for c in range(12) if (c, r) not in ambiguous_occupied
        }
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(self.repricing_config(width=2, height=1), ambiguous_adapter, preflight_done=True)
        self.assertFalse(any(action.startswith("open:") for action in ambiguous_adapter.actions))
        self.assertIn('"reasonCode": "item_footprint_ambiguous"', output.getvalue())

    def test_input_point_stays_inside_price_box_when_currency_box_includes_icon(self):
        # 复现真实游戏截图：196 输入框在 [391, 421]，混沌石检测框包含左侧图标导致 left 左偏且高度膨胀。
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        def box(left, top, right, bottom):
            return [[left, top], [right, top], [right, bottom], [left, bottom]]

        context = {
            "title": {"text": "设置物品价格", "score": 1.0, "box": box(476, 196, 548, 217)},
            "currency": {"text": "混沌石", "score": 0.993, "box": box(425, 313, 477, 337)},
            "submit": {"text": "上架物品", "score": 1.0, "box": box(571, 317, 616, 334)},
        }
        x, y = adapter._input_point(context)
        self.assertGreaterEqual(x, 391)
        self.assertLessEqual(x, 421)
        self.assertGreaterEqual(y, 317)
        self.assertLessEqual(y, 334)

    def test_price_context_ignores_background_sales_history_currency_text(self):
        # 复现开着“销售历史”面板时，弹窗外部出现额外“混沌石”文本不应干扰价格弹窗识别。
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        def box(left, top, right, bottom):
            return [[left, top], [right, top], [right, bottom], [left, bottom]]

        candidates = [
            {"text": "混沌石", "score": 0.99, "box": box(340, 120, 390, 140)},  # 销售历史上方干扰
            {"text": "混沌石", "score": 0.99, "box": box(340, 380, 390, 400)},  # 销售历史下方干扰
            {"text": "设置物品价格", "score": 1.0, "box": box(476, 196, 548, 217)},
            {"text": "混沌石", "score": 0.993, "box": box(425, 313, 477, 337)},  # 真实弹窗通货
            {"text": "上架物品", "score": 1.0, "box": box(571, 317, 616, 334)},
        ]
        ctx = adapter._price_context_from_candidates(candidates)
        self.assertEqual(ctx["currencyCode"], "chaos")
        self.assertEqual(self.mod._box_rect(ctx["currency"]["box"])["left"], 425.0)

    def test_candidate_cells_clears_hover_when_mouse_starts_inside_grid(self):
        import numpy as np

        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.config = {"weights_path": str(ROOT / "src" / "assets" / "models" / "slot-highlight" / "weights.npz")}
        adapter.grid = {"left": 100, "top": 100, "width": 360, "height": 360}
        adapter.mouse = types.SimpleNamespace(position=(180, 200))
        events = []
        adapter.clear_grid_hover = lambda: events.append("clear_grid_hover")
        adapter.sleep = lambda seconds=0.05: events.append(("sleep", seconds))
        adapter.capture = lambda region: (events.append("capture") or np.zeros((360, 360, 3), dtype=np.uint8))

        with contextlib.redirect_stdout(io.StringIO()):
            adapter.candidate_cells()

        self.assertIn("clear_grid_hover", events)
        self.assertLess(events.index("clear_grid_hover"), events.index("capture"))

    def test_choose_currency_supports_upward_opening_dropdown_for_tall_items(self):
        def box(left, top, right, bottom):
            return [[left, top], [right, top], [right, bottom], [left, bottom]]

        tall_context_candidates = [
            {"text": "设置物品价格", "score": 1.0, "box": box(476, 175, 548, 196)},
            {"text": "神圣石", "score": 0.998, "box": box(437, 341, 477, 362)},
            {"text": "上架物品", "score": 1.0, "box": box(572, 344, 614, 362)},
        ]
        upward_dropdown_candidates = [
            {"text": "混沌石", "score": 0.961, "box": box(429, 160, 477, 180)},
            {"text": "神圣石", "score": 0.998, "box": box(428, 174, 477, 195)},
            {"text": "神圣石", "score": 0.998, "box": box(437, 341, 477, 362)},  # 选择器本体
        ]
        adapter = self.make_counting_game_adapter([
            tall_context_candidates,
            upward_dropdown_candidates,
        ], [])
        adapter.open_price_at(0, 0)
        dropdown_region = adapter._currency_dropdown_region(adapter._price_context)
        self.assertLessEqual(dropdown_region["top"], 160)
        self.assertGreaterEqual(dropdown_region["top"] + dropdown_region["height"], 362)

        adapter.choose_currency("chaos")
        clicks = [action for action in adapter.actions if action[0] == "click"]
        self.assertEqual(clicks[-1][1], (453, 170))

    def test_price_window_open_falls_back_to_native_resolution_when_downscaled_misses_title(self):
        import numpy as np

        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.config = {
            "gridCalibration": {
                "left": 0, "top": 0, "right": 1200, "bottom": 1200, "scaleFactor": 1.75,
            }
        }
        adapter._price_context = None
        adapter._price_window_open_observation = None
        adapter._price_layout = None
        adapter._price_open_started = None
        adapter._force_native_ocr = False
        adapter._last_ocr_was_downscaled = False
        adapter._popup_region = lambda: {"left": 100, "top": 200, "width": 2000, "height": 1200}
        adapter.capture = lambda region: np.zeros((region["height"], region["width"], 3), dtype=np.uint8)

        scales = []

        def fake_ocr_image(image, offset=(0, 0), scale=1.0):
            scales.append(scale)
            if scale < 0.999:
                return []
            return self.price_candidates("混沌石")

        with patch.object(self.mod, "ocr_image", fake_ocr_image):
            self.assertTrue(adapter.price_window_open())

        self.assertEqual(len(scales), 2)
        self.assertLess(scales[0], 0.95)
        self.assertEqual(scales[1], 1.0)
        self.assertIsNotNone(adapter._price_context)

    def test_v2_continuous_bands_retain_percent_and_max_price(self):
        cfg = {
            "version": 2,
            "chaosPerDivine": "187",
            "autoWithdraw": {"enabled": False, "threshold": "", "currency": "chaos"},
            "maxPrice": {"value": "20", "currency": "divine"},
            "bands": [
                {"id": "high", "start": "5", "rangeCurrency": "divine", "retainPercent": "90", "outputCurrency": "divine"},
                {"id": "low", "start": "10", "rangeCurrency": "chaos", "retainPercent": "80", "outputCurrency": "chaos"},
                {"id": "mid", "start": "1", "rangeCurrency": "divine", "retainPercent": "85", "outputCurrency": "chaos"},
            ],
        }
        plan_low = self.mod.build_price_plan(cfg, 186, "chaos")
        self.assertEqual(plan_low["action"], "reprice")
        self.assertEqual(plan_low["newPrice"], 148)
        self.assertEqual(plan_low["newCurrency"], "chaos")

        plan_mid = self.mod.build_price_plan(cfg, 187, "chaos")
        self.assertEqual(plan_mid["newPrice"], 158)
        self.assertEqual(plan_mid["newCurrency"], "chaos")

        with self.assertRaises(self.mod.ItemSkip) as capped:
            self.mod.build_price_plan(cfg, 20, "divine")
        self.assertEqual(capped.exception.reason_code, "no_matching_band")

        dup_cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "bands": [
                {"id": "c", "start": "200", "rangeCurrency": "chaos", "retainPercent": "90", "outputCurrency": "chaos"},
                {"id": "d", "start": "1", "rangeCurrency": "divine", "retainPercent": "80", "outputCurrency": "divine"},
            ],
        }
        with self.assertRaises(self.mod.ItemSkip) as dup:
            self.mod.validate_pricing_config(dup_cfg)
        self.assertEqual(dup.exception.reason_code, "duplicate_band_start")

    def test_low_price_withdraw_closes_window_and_prioritizes_over_bands(self):
        ring_low = "物品类别: 戒指\n稀有度: 稀有\n低价戒指\n珊瑚戒指\n--------\n生命: 20"
        ring_mid = "物品类别: 戒指\n稀有度: 稀有\n改价戒指\n珊瑚戒指\n--------\n生命: 40"

        class WithdrawRunAdapter(ProbeGridRunAdapter):
            def __init__(self):
                super().__init__(
                    [(0, 0), (1, 0)],
                    {(0, 0): ring_low, (1, 0): ring_mid},
                )
                self.cell_prices = {(0, 0): 10, (1, 0): 12}
                self.withdrawn_calls = []

            def withdraw_item_at(self, column, row, original_identity=""):
                self.withdrawn_calls.append((column, row))
                self.actions.append(f"withdraw:{column},{row}")
                return True

        adapter = WithdrawRunAdapter()
        cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "autoWithdraw": {"enabled": True, "threshold": "10", "currency": "chaos"},
            "maxPrice": {"value": "", "currency": "divine"},
            "bands": [
                {"id": "low", "start": "10", "rangeCurrency": "chaos", "retainPercent": "75", "outputCurrency": "chaos"},
            ],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {},
                "categories": {"戒指": {"width": 1, "height": 1}},
            },
        }
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(cfg, adapter, preflight_done=True)

        events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
        items = [event for event in events if event.get("event") == "item"]
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["reasonCode"], "withdrawn")
        self.assertEqual(items[0]["oldPrice"], 10)
        self.assertIsNone(items[0]["newPrice"])
        self.assertEqual(items[1]["reasonCode"], "repriced")
        self.assertEqual(items[1]["oldPrice"], 12)
        self.assertEqual(items[1]["newPrice"], 9)
        # 取出前必须先按 Escape 关闭价格窗口，再执行取出，且不对低价物品提交改价
        esc_index = adapter.actions.index("press_escape")
        withdraw_index = adapter.actions.index("withdraw:0,0")
        self.assertLess(esc_index, withdraw_index)
        self.assertEqual(adapter.withdrawn_calls, [(0, 0)])

    def test_inventory_full_prunes_larger_footprints_but_continues_smaller_and_repricing(self):
        armour_2x3 = "物品类别: 胸甲\n稀有度: 稀有\n低价胸甲\n术士长袍\n--------\n护甲: 100"
        weapon_2x4 = "物品类别: 双手剑\n稀有度: 稀有\n低价大剑\n巨剑\n--------\n物理伤害: 100"
        ring_1x1 = "物品类别: 戒指\n稀有度: 稀有\n低价戒指\n珊瑚戒指\n--------\n生命: 20"
        high_ring = "物品类别: 戒指\n稀有度: 稀有\n高价戒指\n珊瑚戒指\n--------\n生命: 90"

        item_map = {}
        for x in range(0, 2):
            for y in range(0, 3):
                item_map[(x, y)] = armour_2x3
        for x in range(2, 4):
            for y in range(0, 4):
                item_map[(x, y)] = weapon_2x4
        item_map[(4, 0)] = ring_1x1
        item_map[(5, 0)] = high_ring

        class PruneAdapter(ProbeGridRunAdapter):
            def __init__(self):
                super().__init__(list(item_map.keys()), item_map)
                self.cell_prices = {
                    **{cell: 5 for cell in item_map},
                    (5, 0): 100,
                }
                self.withdraw_attempts = []

            def withdraw_item_at(self, column, row, original_identity=""):
                self.withdraw_attempts.append((column, row))
                # 2x3 胸甲放不下，1x1 戒指放得下
                return (column, row) == (4, 0)

        adapter = PruneAdapter()
        cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "autoWithdraw": {"enabled": True, "threshold": "10", "currency": "chaos"},
            "maxPrice": {"value": "", "currency": "divine"},
            "bands": [
                {"id": "high", "start": "50", "rangeCurrency": "chaos", "retainPercent": "90", "outputCurrency": "chaos"},
            ],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {},
                "categories": {
                    "胸甲": {"width": 2, "height": 3},
                    "双手剑": {"width": 2, "height": 4},
                    "戒指": {"width": 1, "height": 1},
                },
            },
        }
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(cfg, adapter, preflight_done=True)

        events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
        items = [event for event in events if event.get("event") == "item"]
        self.assertEqual([item["reasonCode"] for item in items], [
            "withdraw_inventory_full",
            "withdraw_inventory_full",
            "withdrawn",
            "repriced",
        ])
        # 2x4 双手剑 (2,0) 已被 2x3 失败记录剪枝，不再调用 withdraw_item_at；1x1 戒指 (4,0) 仍尝试取出
        self.assertEqual(adapter.withdraw_attempts, [(0, 0), (4, 0)])
        self.assertEqual(items[-1]["newPrice"], 90)

    def test_withdraw_only_mode_stops_early_when_1x1_cannot_fit(self):
        ring_a = "物品类别: 戒指\n稀有度: 稀有\n低价戒指A\n珊瑚戒指\n--------\n生命: 10"
        ring_b = "物品类别: 戒指\n稀有度: 稀有\n低价戒指B\n珊瑚戒指\n--------\n生命: 20"

        class FullBagAdapter(ProbeGridRunAdapter):
            def __init__(self):
                super().__init__([(0, 0), (1, 0)], {(0, 0): ring_a, (1, 0): ring_b})
                self.cell_prices = {(0, 0): 5, (1, 0): 5}
                self.opened = []

            def open_price_at(self, column, row):
                self.opened.append((column, row))
                super().open_price_at(column, row)

            def withdraw_item_at(self, column, row, original_identity=""):
                return False

        adapter = FullBagAdapter()
        cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "autoWithdraw": {"enabled": True, "threshold": "10", "currency": "chaos"},
            "maxPrice": {"value": "", "currency": "divine"},
            "bands": [],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {},
                "categories": {"戒指": {"width": 1, "height": 1}},
            },
        }
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(cfg, adapter, preflight_done=True)

        events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
        items = [event for event in events if event.get("event") == "item"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["reasonCode"], "withdraw_inventory_full")
        self.assertEqual(adapter.opened, [(0, 0)])
        self.assertTrue(any(event.get("event") == "completed" for event in events))

    def test_game_adapter_withdraw_item_verifies_removal_and_ctrl_state(self):
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.grid = {"left": 0, "top": 0, "width": 1200, "height": 1200}
        adapter.sleep = lambda _s=0: None
        adapter.Key = types.SimpleNamespace(ctrl="CTRL")
        adapter.Button = types.SimpleNamespace(left="LEFT")
        events = []

        class FakeKeyboard:
            def press(self, key):
                events.append(("key_down", key))

            def release(self, key):
                events.append(("key_up", key))

        class FakeMouse:
            def press(self, button):
                events.append(("mouse_down", button))

            def release(self, button):
                events.append(("mouse_up", button))

        adapter.keyboard = FakeKeyboard()
        adapter.mouse = FakeMouse()
        adapter.move = lambda point: events.append(("move", point))

        # 场景 1：Ctrl 未确认按下时安全中止且绝不发送左键
        with patch.object(self.mod, "require_game_foreground", lambda: None), \
                patch.object(self.mod, "is_ctrl_pressed", lambda: False):
            with self.assertRaises(self.mod.PageAbort) as abort:
                adapter.ctrl_left_click((50, 50))
            self.assertEqual(abort.exception.reason_code, "input_privilege_mismatch")
        self.assertFalse(any(kind == "mouse_down" for kind, _ in events))
        self.assertIn(("key_up", "CTRL"), events)

        # 场景 2：第 2 次点击后原地复制为空，确认成功移出
        copies = iter(["物品A", ""])
        adapter.copy_item_at = lambda _c, _r: next(copies)
        clicks = []
        adapter.ctrl_left_click = lambda point: clicks.append(point)
        self.assertTrue(adapter.withdraw_item_at(0, 0, "物品A", max_attempts=3))
        self.assertEqual(len(clicks), 2)

        # 场景 3：3 次点击后原地仍为同一物品，返回 False（背包满）
        adapter.copy_item_at = lambda _c, _r: "物品A"
        clicks.clear()
        self.assertFalse(adapter.withdraw_item_at(0, 0, "物品A", max_attempts=3))
        self.assertEqual(len(clicks), 3)

    def test_map_footprint_resolves_for_international_and_localized_maps(self):
        intl_catalog = {
            "schemaVersion": 1,
            "strictKnownItems": True,
            "items": {"*\x1fmap": {"width": 1, "height": 1}},
            "categories": {},
        }
        aliases = {"map": "map", "地图": "map"}
        samples = [
            "Item Class: Maps\nRarity: Rare\nDoom Domain\nMap (Tier 16)\n--------\nMap Tier: 16",
            "Item Class: Maps\nRarity: Rare\nDoom Domain\nFortress Map\n--------\nMap Tier: 17",
            "物品类别: 地图\n稀 有 度: 稀有\n昏暗坚定\n地图（16阶）\n--------\n物品等级: 85",
            "物品类别: 地图\n稀 有 度: 普通\n菌潮灭绝 地图（16阶）\n------------\n物品等级: 83",
            "物品種類：地圖\n稀有度：稀有\n災厄之域\n地圖（16階）\n--------\n物品等級: 85",
            "物品类别: 异界地图\n稀 有 度: 普通\n精良的 地图（16 阶）\n--------\n地图阶级: 16",
        ]
        for text in samples:
            with self.subTest(sample=text.splitlines()[0] + "/" + text.splitlines()[2]):
                parsed = self.mod.parse_item_header(text, aliases)
                self.assertIsNotNone(parsed)
                self.assertEqual(self.mod.resolve_item_footprint(parsed, intl_catalog), {"width": 1, "height": 1})

        # 空目录仍安全拒绝；非地图未知物品仍严格拒绝。
        empty_catalog = {"schemaVersion": 1, "items": {}, "categories": {}}
        parsed_map = self.mod.parse_item_header(samples[0], aliases)
        self.assertIsNone(self.mod.resolve_item_footprint(parsed_map, empty_catalog))
        unknown_gear = self.mod.parse_item_header("Item Class: Body Armours\nRarity: Rare\nX\nUnknown Plate\n--------", aliases)
        self.assertIsNone(self.mod.resolve_item_footprint(unknown_gear, intl_catalog))

    def test_viscera_header_and_footprint_resolve_for_cn_and_international_without_rarity(self):
        cn_catalog = {
            "schemaVersion": 1,
            "items": {"*\x1f斗士头盔": {"width": 2, "height": 2}},
            "categories": {"内脏": {"width": 2, "height": 2}, "viscera": {"width": 2, "height": 2}},
        }
        intl_catalog = {
            "schemaVersion": 1,
            "strictKnownItems": True,
            "items": {
                "*\x1fpit fighter's helm": {"width": 2, "height": 2},
                "*\x1fprimate foot": {"width": 2, "height": 2},
            },
            "categories": {},
        }
        real_cn = (
            "物品类别: 内脏\n斗士头盔\n--------\n头部\n--------\n物品等级: 83\n--------\n"
            "{ 基底属性 }\n格挡时 19(10-20)% 的几率获得耐力球\n--------\n"
            "将此物带到城镇或藏身处的柳条人处进行附着。\n--------\n出售获得通货:非绑定"
        )
        parsed_cn = self.mod.parse_item_header(real_cn)
        self.assertEqual(parsed_cn, {"category": "内脏", "name": "斗士头盔", "baseName": "斗士头盔"})
        self.assertEqual(self.mod.resolve_item_footprint(parsed_cn, cn_catalog), {"width": 2, "height": 2})

        for text in (
            "物品类别: 内脏\n高级 斗士头盔\n--------\n头部\n--------\n物品等级: 83",
            "物品类别: 内脏\n未知新内脏\n--------\n躯干\n--------\n物品等级: 83",
        ):
            parsed = self.mod.parse_item_header(text)
            self.assertIsNotNone(parsed)
            self.assertEqual(self.mod.resolve_item_footprint(parsed, cn_catalog), {"width": 2, "height": 2})

        for text in (
            "Item Class: Viscera\nPit Fighter's Helm\n--------\nHead\n--------\nItem Level: 83",
            "Item Class: Viscera\nGreater Pit Fighter's Helm\n--------\nHead\n--------\nItem Level: 83",
            "Item Class: Viscera\nLesser Primate Foot\n--------\nLower Limb\n--------\nItem Level: 83",
        ):
            parsed = self.mod.parse_item_header(text)
            self.assertIsNotNone(parsed)
            self.assertEqual(self.mod.resolve_item_footprint(parsed, intl_catalog), {"width": 2, "height": 2})

        # 缺少合法部位段的无稀有度文本必须安全拒绝
        self.assertIsNone(self.mod.parse_item_header("物品类别: 内脏\n斗士头盔\n--------\n未知部位\n--------\n物品等级: 83"))
        self.assertIsNone(self.mod.parse_item_header("物品类别: 戒指\n未知物品\n--------\n头部\n--------\n物品等级: 83"))

    def test_ctrl_left_click_uses_ctrl_l_safe_timing_and_copy_does_not_double_release(self):
        adapter = self.mod.GameAdapter.__new__(self.mod.GameAdapter)
        adapter.grid = {"left": 0, "top": 0, "width": 1200, "height": 1200}
        adapter.Key = types.SimpleNamespace(ctrl="CTRL", ctrl_l="CTRL_L")
        adapter.Button = types.SimpleNamespace(left="LEFT")
        events = []

        class RecordingKeyboard:
            def press(self, key):
                events.append(("key_down", key))

            def release(self, key):
                events.append(("key_up", key))

        class RecordingMouse:
            def press(self, button):
                events.append(("mouse_down", button))

            def release(self, button):
                events.append(("mouse_up", button))

        adapter.keyboard = RecordingKeyboard()
        adapter.mouse = RecordingMouse()
        adapter.move = lambda point: events.append(("move", point))
        adapter.sleep = lambda seconds=0.05: events.append(("sleep", seconds))
        adapter.pyperclip = types.SimpleNamespace(copy=lambda _v: None, paste=lambda: "物品A")
        adapter._wait_clipboard = lambda timeout=0.11, interval=0.015: "物品A"

        with patch.object(self.mod, "require_game_foreground", lambda: None), \
                patch.object(self.mod, "is_ctrl_pressed", lambda: True):
            adapter.ctrl_left_click((50, 50))

        key_down_idx = events.index(("key_down", "CTRL_L"))
        mouse_down_idx = events.index(("mouse_down", "LEFT"))
        mouse_up_idx = events.index(("mouse_up", "LEFT"))
        key_up_idx = events.index(("key_up", "CTRL_L"))
        self.assertLess(key_down_idx, mouse_down_idx)
        self.assertLess(mouse_down_idx, mouse_up_idx)
        self.assertLess(mouse_up_idx, key_up_idx)
        pre_click_sleep = sum(v for kind, v in events[key_down_idx:mouse_down_idx] if kind == "sleep")
        post_click_sleep = sum(v for kind, v in events[mouse_up_idx:key_up_idx] if kind == "sleep")
        self.assertGreaterEqual(pre_click_sleep, 0.04)
        self.assertGreaterEqual(post_click_sleep, 0.035)
        self.assertEqual(events.count(("key_up", "CTRL_L")), 1)

        # copy_item_at 不应重复释放 Ctrl 或 c。
        events.clear()
        with patch.object(self.mod, "require_game_foreground", lambda: None):
            self.assertEqual(adapter.copy_item_at(0, 0), "物品A")
        self.assertEqual(sum(1 for kind, key in events if kind == "key_up" and key in ("CTRL", "CTRL_L")), 1)
        self.assertEqual(events.count(("key_up", "c")), 1)

        # withdraw_item_at 点击后应等待足够服务端回包时间再复制核验。
        sleeps = []
        adapter.sleep = lambda seconds=0.05: sleeps.append(seconds)
        adapter.ctrl_left_click = lambda _point: None
        adapter.copy_item_at = lambda _c, _r: ""
        self.assertTrue(adapter.withdraw_item_at(0, 0, "物品A", max_attempts=3))
        self.assertTrue(any(delay >= 0.12 for delay in sleeps))

    def test_auto_withdraw_item_type_filtering_and_classification(self):
        self.assertEqual(self.mod.classify_item_category("胸甲"), "armour")
        self.assertEqual(self.mod.classify_item_category("Body Armours"), "armour")
        self.assertEqual(self.mod.classify_item_category("双手剑"), "weapon")
        self.assertEqual(self.mod.classify_item_category("Rings"), "accessory")
        self.assertEqual(self.mod.classify_item_category("饰品"), "heist")
        self.assertEqual(self.mod.classify_item_category("Trinkets"), "heist")
        self.assertEqual(self.mod.classify_item_category("Maps (Uber)"), "map")
        self.assertEqual(self.mod.classify_item_category("先祖秘藏日志"), "other")
        self.assertEqual(self.mod.classify_item_category(""), "")

        # 非法 itemTypes 应被校验拒绝
        bad_cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "autoWithdraw": {"enabled": True, "threshold": "10", "currency": "chaos", "itemTypes": ["invalid_type"]},
            "bands": [],
        }
        with self.assertRaises(self.mod.ItemSkip) as exc:
            self.mod.validate_pricing_config(bad_cfg)
        self.assertEqual(exc.exception.reason_code, "invalid_withdraw_item_types")

        # 混合模式：限定仅取出护甲；低价胸甲取出，低价戒指不取出而按分段改价
        armour_item = "物品类别: 胸甲\n稀有度: 稀有\n低价胸甲\n术士长袍\n--------\n护甲: 100"
        ring_item = "物品类别: 戒指\n稀有度: 稀有\n低价戒指\n珊瑚戒指\n--------\n生命: 10"
        high_armour = "物品类别: 胸甲\n稀有度: 稀有\n高价胸甲\n术士长袍\n--------\n护甲: 300"
        item_map = {
            (0, 0): armour_item, (1, 0): armour_item,
            (0, 1): armour_item, (1, 1): armour_item,
            (0, 2): armour_item, (1, 2): armour_item,
            (2, 0): ring_item,
            (3, 0): high_armour, (4, 0): high_armour,
            (3, 1): high_armour, (4, 1): high_armour,
            (3, 2): high_armour, (4, 2): high_armour,
        }

        class TypedMixedAdapter(ProbeGridRunAdapter):
            def __init__(self):
                super().__init__(list(item_map.keys()), item_map)
                self.cell_prices = {
                    **{cell: 10 for cell in item_map},
                    (3, 0): 100, (4, 0): 100,
                    (3, 1): 100, (4, 1): 100,
                    (3, 2): 100, (4, 2): 100,
                }
                self.withdrawn = []

            def withdraw_item_at(self, column, row, original_identity=""):
                self.withdrawn.append((column, row))
                return True

        adapter = TypedMixedAdapter()
        mixed_cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "autoWithdraw": {"enabled": True, "threshold": "10", "currency": "chaos", "itemTypes": ["armour"]},
            "maxPrice": {"value": "", "currency": "divine"},
            "bands": [
                {"id": "low", "start": "5", "rangeCurrency": "chaos", "retainPercent": "80", "outputCurrency": "chaos"},
            ],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {},
                "categories": {
                    "胸甲": {"width": 2, "height": 3},
                    "戒指": {"width": 1, "height": 1},
                },
            },
        }
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(mixed_cfg, adapter, preflight_done=True)

        events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
        items = [event for event in events if event.get("event") == "item"]
        self.assertEqual([(i["itemName"], i["reasonCode"], i["newPrice"]) for i in items], [
            ("低价胸甲", "withdrawn", None),
            ("低价戒指", "repriced", 8),
            ("高价胸甲", "repriced", 80),
        ])
        self.assertEqual(adapter.withdrawn, [(0, 0)])

        # 纯清仓模式：限定仅取出护甲；遇到戒指不打开价格窗口直接跳过并记录 withdraw_type_unmatched
        class TypedWithdrawOnlyAdapter(ProbeGridRunAdapter):
            def __init__(self):
                super().__init__(
                    [(0, 0), (1, 0), (0, 1), (1, 1), (0, 2), (1, 2), (2, 0)],
                    {
                        (0, 0): armour_item, (1, 0): armour_item,
                        (0, 1): armour_item, (1, 1): armour_item,
                        (0, 2): armour_item, (1, 2): armour_item,
                        (2, 0): ring_item,
                    },
                )
                self.cell_prices = {cell: 10 for cell in self.item_text_by_cell}
                self.opened = []
                self.withdrawn = []

            def open_price_at(self, column, row):
                self.opened.append((column, row))
                super().open_price_at(column, row)

            def withdraw_item_at(self, column, row, original_identity=""):
                self.withdrawn.append((column, row))
                return True

        only_adapter = TypedWithdrawOnlyAdapter()
        only_cfg = {**mixed_cfg, "bands": []}
        output_only = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output_only):
            self.mod.run_repricing(only_cfg, only_adapter, preflight_done=True)

        only_events = [json.loads(line[6:]) for line in output_only.getvalue().splitlines() if line.startswith("EVENT ")]
        only_items = [event for event in only_events if event.get("event") == "item"]
        self.assertEqual([(i["itemName"], i["reasonCode"]) for i in only_items], [
            ("低价胸甲", "withdrawn"),
            ("低价戒指", "withdraw_type_unmatched"),
        ])
        self.assertEqual(only_adapter.opened, [(0, 0)])
        self.assertEqual(only_adapter.withdrawn, [(0, 0)])

    def test_multiple_auto_withdraw_rules_apply_simultaneously(self):
        # 校验空策略列表拒绝
        with self.assertRaises(self.mod.ItemSkip) as exc:
            self.mod.validate_pricing_config({
                "version": 2,
                "chaosPerDivine": "200",
                "autoWithdraw": {"enabled": True, "rules": []},
                "bands": [],
            })
        self.assertEqual(exc.exception.reason_code, "invalid_withdraw")

        flask_low = "物品类别: 功能药剂\n稀有度: 魔法\n低价水银\n水银药剂\n--------\n持续时间: 4 秒"
        flask_high = "物品类别: 功能药剂\n稀有度: 魔法\n高价水银\n水银药剂\n--------\n持续时间: 5 秒"
        armour_mid = "物品类别: 胸甲\n稀有度: 稀有\n中价胸甲\n术士长袍\n--------\n护甲: 150"
        ring_mid = "物品类别: 戒指\n稀有度: 稀有\n中价戒指\n珊瑚戒指\n--------\n生命: 40"
        item_map = {
            (0, 0): flask_low, (0, 1): flask_low,
            (1, 0): flask_high, (1, 1): flask_high,
            (2, 0): armour_mid, (3, 0): armour_mid,
            (2, 1): armour_mid, (3, 1): armour_mid,
            (2, 2): armour_mid, (3, 2): armour_mid,
            (4, 0): ring_mid,
        }

        class MultiRuleAdapter(ProbeGridRunAdapter):
            def __init__(self):
                super().__init__(list(item_map.keys()), item_map)
                self.cell_prices = {
                    (0, 0): 8, (0, 1): 8,
                    (1, 0): 20, (1, 1): 20,
                    (2, 0): 40, (3, 0): 40, (2, 1): 40, (3, 1): 40, (2, 2): 40, (3, 2): 40,
                    (4, 0): 40,
                }
                self.opened = []
                self.withdrawn = []

            def open_price_at(self, column, row):
                self.opened.append((column, row))
                super().open_price_at(column, row)

            def withdraw_item_at(self, column, row, original_identity=""):
                self.withdrawn.append((column, row))
                return True

        multi_cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "autoWithdraw": {
                "enabled": True,
                "rules": [
                    {"id": "r-flask", "threshold": "10", "currency": "chaos", "itemTypes": ["flask"]},
                    {"id": "r-gear", "threshold": "50", "currency": "chaos", "itemTypes": ["weapon", "armour"]},
                ],
            },
            "maxPrice": {"value": "", "currency": "divine"},
            "bands": [
                {"id": "low", "start": "5", "rangeCurrency": "chaos", "retainPercent": "80", "outputCurrency": "chaos"},
            ],
            "item_footprints": {
                "schemaVersion": 1,
                "items": {},
                "categories": {
                    "功能药剂": {"width": 1, "height": 2},
                    "胸甲": {"width": 2, "height": 3},
                    "戒指": {"width": 1, "height": 1},
                },
            },
        }

        # 混合模式：药剂 8C 取出、药剂 20C 改价 16C、胸甲 40C 取出、戒指 40C 改价 32C
        mixed_adapter = MultiRuleAdapter()
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(multi_cfg, mixed_adapter, preflight_done=True)
        items = [
            json.loads(line[6:]) for line in output.getvalue().splitlines()
            if line.startswith("EVENT ") and json.loads(line[6:]).get("event") == "item"
        ]
        self.assertEqual([(i["itemName"], i["reasonCode"], i["newPrice"]) for i in items], [
            ("低价水银", "withdrawn", None),
            ("高价水银", "repriced", 16),
            ("中价胸甲", "withdrawn", None),
            ("中价戒指", "repriced", 32),
        ])
        self.assertEqual(mixed_adapter.withdrawn, [(0, 0), (2, 0)])

        # 纯清仓模式：戒指未被任何策略覆盖，不打开价格窗口直接 withdraw_type_unmatched；高价水银高于药剂阈值记 no_matching_band
        only_adapter = MultiRuleAdapter()
        output_only = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output_only):
            self.mod.run_repricing({**multi_cfg, "bands": []}, only_adapter, preflight_done=True)
        only_items = [
            json.loads(line[6:]) for line in output_only.getvalue().splitlines()
            if line.startswith("EVENT ") and json.loads(line[6:]).get("event") == "item"
        ]
        self.assertEqual([(i["itemName"], i["reasonCode"]) for i in only_items], [
            ("低价水银", "withdrawn"),
            ("高价水银", "no_matching_band"),
            ("中价胸甲", "withdrawn"),
            ("中价戒指", "withdraw_type_unmatched"),
        ])
        self.assertEqual(only_adapter.opened, [(0, 0), (1, 0), (2, 0)])
        self.assertEqual(only_adapter.withdrawn, [(0, 0), (2, 0)])

    def test_fated_warlock_boots_and_prefixed_unidentified_items_resolve_footprint_and_reprice_once(self):
        real_fated_boots = (
            "物品类别: 靴子\n"
            "稀 有 度: 稀有\n"
            "命定的 咒士之靴\n"
            "--------\n"
            "能量护盾: 72\n"
            "--------\n"
            "需求:\n"
            "智慧: 177\n"
            "--------\n"
            "插槽: W \n"
            "--------\n"
            "物品等级: 85\n"
            "--------\n"
            "未鉴定\n"
            "--------\n"
            "塑界之器\n"
            "--------\n"
            "出售获得通货:非绑定"
        )
        cn_raw = json.loads((ROOT / "electron" / "assets" / "item-footprints.json").read_text(encoding="utf-8"))
        cn_items = {}
        for entry in cn_raw["items"]:
            fp = {"width": entry["width"], "height": entry["height"]}
            cn_items[self.mod.footprint_key("", entry["name"])] = fp
            for cat in entry.get("categories") or ([entry["category"]] if entry.get("category") else []):
                cn_items[self.mod.footprint_key(cat, entry["name"])] = fp
        cn_catalog = {
            "schemaVersion": 1,
            "items": cn_items,
            "categories": {
                self.mod.normalize_footprint_text(alias): {"width": entry["width"], "height": entry["height"]}
                for entry in cn_raw["categories"]
                for alias in entry["aliases"]
            },
        }
        intl_raw = json.loads((ROOT / "electron" / "assets" / "item-footprints.international.json").read_text(encoding="utf-8"))
        intl_items = {}
        for entry in intl_raw["items"]:
            fp = {"width": entry["width"], "height": entry["height"]}
            intl_items[self.mod.footprint_key("", entry["name"])] = fp
            for cat in entry.get("categories") or ([entry["category"]] if entry.get("category") else []):
                intl_items[self.mod.footprint_key(cat, entry["name"])] = fp
        intl_catalog = {
            "schemaVersion": 1,
            "strictKnownItems": True,
            "items": intl_items,
            "categories": {},
        }

        # 1. 现场原文在真实国服目录、仅底材目录、仅类别目录（靴子/鞋子）下均精确解析为 2x2
        parsed_boots = self.mod.parse_item_header(real_fated_boots)
        self.assertIsNotNone(parsed_boots)
        self.assertEqual(self.mod.resolve_item_footprint(parsed_boots, cn_catalog), {"width": 2, "height": 2})
        self.assertEqual(
            self.mod.resolve_item_footprint(
                parsed_boots,
                {"schemaVersion": 1, "items": {"*\x1f咒士之靴": {"width": 2, "height": 2}}, "categories": {}},
            ),
            {"width": 2, "height": 2},
        )
        self.assertEqual(
            self.mod.resolve_item_footprint(
                parsed_boots,
                {"schemaVersion": 1, "items": {}, "categories": {"鞋子": {"width": 2, "height": 2}}},
            ),
            {"width": 2, "height": 2},
        )
        self.assertEqual(self.mod.classify_item_category(parsed_boots["category"]), "armour")

        # 2. 两双 2x2 命定的 咒士之靴在 12x12 市集格内各仅改价一次，其余 3 格自动标记已访问不重复报错
        boot_a = real_fated_boots
        boot_b = real_fated_boots.replace("能量护盾: 72", "能量护盾: 88")
        item_map = {
            (2, 10): boot_a, (3, 10): boot_a, (2, 11): boot_a, (3, 11): boot_a,
            (3, 0): boot_b, (4, 0): boot_b, (3, 1): boot_b, (4, 1): boot_b,
        }
        adapter = ProbeGridRunAdapter(list(item_map.keys()), item_map)
        cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "bands": [{"id": "b1", "start": "10", "rangeCurrency": "chaos", "retainPercent": "80", "outputCurrency": "chaos"}],
            "item_footprints": cn_catalog,
        }
        output = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(output):
            self.mod.run_repricing(cfg, adapter, preflight_done=True)
        events = [json.loads(line[6:]) for line in output.getvalue().splitlines() if line.startswith("EVENT ")]
        items = [event for event in events if event.get("event") == "item"]
        self.assertEqual(len(items), 2)
        self.assertEqual([item["reasonCode"] for item in items], ["repriced", "repriced"])
        self.assertEqual([item["grid"] for item in items], ["4,1", "3,11"])
        self.assertEqual(adapter.actions.count("click_submit"), 2)

        # 3. 覆盖未鉴定稀有/传奇、多层中英文前缀、3.25~3.30 新底材、可变占位武器/盾牌与固定占位类别兜底
        cn_cases = [
            ("物品类别: 靴子\n稀 有 度: 传奇\n精良的 命定的 咒士之靴\n--------\n未鉴定", {"width": 2, "height": 2}),
            ("物品类别: 胸甲\n稀 有 度: 稀有\n命定的 暮光法衣\n--------\n未鉴定", {"width": 2, "height": 3}),
            ("物品类别: 盾\n稀 有 度: 稀有\n精良的 忆境 巨型塔盾\n--------\n未鉴定", {"width": 2, "height": 4}),
            ("物品类别: 盾\n稀 有 度: 稀有\n退化 威能鸢盾\n--------\n未鉴定", {"width": 2, "height": 3}),
            ("物品类别: 盾\n稀 有 度: 稀有\n破晓壁垒\n忆境 巨型塔盾\n--------\n格挡几率: 25%", {"width": 2, "height": 4}),
            ("物品类别: 盾\n稀 有 度: 魔法\n精良的 坚固之巨型塔盾\n--------\n物品等级: 85", {"width": 2, "height": 4}),
            ("物品类别: 双手剑\n稀 有 度: 稀有\n命定的 虎牙巨剑\n--------\n未鉴定", {"width": 2, "height": 4}),
            ("物品类别: 弓\n稀 有 度: 稀有\n分裂的 短弓\n--------\n未鉴定", {"width": 2, "height": 3}),
            ("物品类别: 胸甲\n稀 有 度: 普通\n瓦尔法衣\n--------\n物品等级: 85", {"width": 2, "height": 3}),
            ("物品类别: 胸甲\n稀 有 度: 普通\n命运皮甲\n--------\n物品等级: 85", {"width": 2, "height": 3}),
            ("物品类别: 靴子\n稀 有 度: 稀有\n未知未来新鞋底\n--------\n未鉴定", {"width": 2, "height": 2}),
            ("物品类别: 身体护甲\n稀 有 度: 稀有\n未知未来新胸甲\n--------\n未鉴定", {"width": 2, "height": 3}),
            ("物品类别: 护身符\n稀 有 度: 稀有\n未知未来新护身符\n--------\n未鉴定", {"width": 1, "height": 1}),
            ("物品类别: 暴击药剂\n稀 有 度: 魔法\n未知暴击药剂\n--------\n物品等级: 85", {"width": 1, "height": 2}),
            ("物品类别: 酊剂\n稀 有 度: 魔法\n未知酊剂\n--------\n物品等级: 85", {"width": 1, "height": 2}),
            ("物品类别: 符文匕首\n稀 有 度: 稀有\n未知符文匕首\n--------\n未鉴定", {"width": 1, "height": 3}),
            ("物品类别: 战杖\n稀 有 度: 稀有\n未知战杖\n--------\n未鉴定", {"width": 2, "height": 4}),
            ("物品类别: 盾\n稀 有 度: 稀有\n未知未来新盾牌\n--------\n未鉴定", None),
            ("物品类别: 盾\n稀 有 度: 稀有\n未知狂风\n--------\n未鉴定", None),
            ("物品类别: 盾\n稀 有 度: 稀有\n残存的 威能鸢盾\n--------\n未鉴定", {"width": 2, "height": 3}),
            ("物品类别: 双手剑\n稀 有 度: 稀有\n未知未来新双手剑\n--------\n未鉴定", None),
        ]
        for text, expected in cn_cases:
            with self.subTest(case=text.splitlines()[0] + "/" + text.splitlines()[2]):
                parsed = self.mod.parse_item_header(text)
                self.assertEqual(self.mod.resolve_item_footprint(parsed, cn_catalog), expected)

        # 4. 国际服 strictKnownItems：带中英文前缀与全部 10 例红队跨类词缀魔法装均精确隔离且不击穿拒识
        full_intl_aliases = {entry["name"].lower(): entry["name"].lower() for entry in intl_raw["items"]}
        full_intl_aliases.update({
            "咒士之靴": "warlock boots",
            "巨型塔盾": "colossal tower shield",
        })
        intl_cases = [
            ("Item Class: Boots\nRarity: Rare\nFated Warlock Boots\n--------\nUnidentified", {"width": 2, "height": 2}),
            ("Item Class: Boots\nRarity: Unique\nSuperior Synthesised Warlock Boots\n--------\nUnidentified", {"width": 2, "height": 2}),
            ("Item Class: Body Armours\nRarity: Rare\nVestigial Twilight Regalia\n--------\nUnidentified", {"width": 2, "height": 3}),
            ("Item Class: Shields\nRarity: Rare\nDoom Wall\nSynthesised Colossal Tower Shield\n--------", {"width": 2, "height": 4}),
            ("Item Class: Shields\nRarity: Magic\nSuperior Stout Colossal Tower Shield of the Bear\n--------", {"width": 2, "height": 4}),
            (real_fated_boots, {"width": 2, "height": 2}),
            ("Item Class: Boots\nRarity: Rare\nFated Unknown Future Boots\n--------\nUnidentified", None),
            ("Item Class: Boots\nRarity: Rare\nFated Unknown Keyring\n--------\nUnidentified", None),
            # 红队盲审 10 例国际服魔法装备（命运卡/灵柩跨类词条绝不可反杀）
            ("Item Class: Boots\nRarity: Magic\nWarlock Boots of Acclimatisation\n--------", {"width": 2, "height": 2}),
            ("Item Class: Body Armours\nRarity: Magic\nVaal Regalia of the Enlightened\n--------", {"width": 2, "height": 3}),
            ("Item Class: Body Armours\nRarity: Magic\nVaal Regalia of the Gladiator\n--------", {"width": 2, "height": 3}),
            ("Item Class: Bows\nRarity: Magic\nShort Bow of the Dragon\n--------", {"width": 2, "height": 3}),
            ("Item Class: One Hand Swords\nRarity: Magic\nRusted Sword of Acclimatisation\n--------", {"width": 1, "height": 3}),
            ("Item Class: One Hand Swords\nRarity: Magic\nWarlord's Sabre\n--------", {"width": 1, "height": 3}),
            ("Item Class: Claws\nRarity: Magic\nWarlord's Awl\n--------", {"width": 2, "height": 2}),
            ("Item Class: Shields\nRarity: Magic\nOak Buckler of the Summoner\n--------", {"width": 2, "height": 2}),
            ("Item Class: Boots\nRarity: Magic\nUnknown Future Boots of the Fox\n--------", None),
            ("Item Class: Shields\nRarity: Magic\nWarlord's Unknown Shield\n--------", None),
        ]
        for text, expected in intl_cases:
            for alias_mode, aliases_arg in (("with_aliases", full_intl_aliases), ("no_aliases", None)):
                if text == real_fated_boots and aliases_arg is None:
                    continue
                with self.subTest(intl_case=f"{alias_mode}:{text.splitlines()[0]}/{text.splitlines()[2]}"):
                    parsed = self.mod.parse_item_header(text, aliases_arg)
                    self.assertEqual(self.mod.resolve_item_footprint(parsed, intl_catalog), expected)

        # 5. 端到端防回归：2x3 胸甲 Vaal Regalia of the Enlightened 在市集内只改价 1 次，绝不误判 1x1 连续打折 6 次
        regalia_text = "Item Class: Body Armours\nRarity: Magic\nVaal Regalia of the Enlightened\n--------\nEnergy Shield: 200"
        regalia_cells = [(col, row) for row in range(3) for col in range(2)]
        regalia_adapter = ProbeGridRunAdapter(regalia_cells, {cell: regalia_text for cell in regalia_cells})
        regalia_cfg = {
            "version": 2,
            "chaosPerDivine": "200",
            "bands": [{"id": "b1", "start": "10", "rangeCurrency": "chaos", "retainPercent": "80", "outputCurrency": "chaos"}],
            "runtime_language": {"itemBaseAliases": full_intl_aliases},
            "item_footprints": intl_catalog,
        }
        regalia_out = io.StringIO()
        with patch.object(self.mod, "require_game_foreground", lambda: None), contextlib.redirect_stdout(regalia_out):
            self.mod.run_repricing(regalia_cfg, regalia_adapter, preflight_done=True)
        regalia_events = [
            json.loads(line[6:]) for line in regalia_out.getvalue().splitlines()
            if line.startswith("EVENT ") and json.loads(line[6:]).get("event") == "item"
        ]
        self.assertEqual(len(regalia_events), 1)
        self.assertEqual(regalia_events[0]["reasonCode"], "repriced")
        self.assertEqual(regalia_adapter.actions.count("click_submit"), 1)

        # 6. 歧义翻译底材必须 fail-closed，绝不绕过置空保护强行匹配
        ambiguous_parsed = self.mod.parse_item_header(
            "物品类别: 头部\n稀有度: 魔法\n坚固的 君主之盔\n--------",
            {"君主之盔": None, "royal burgonet": "royal burgonet"},
        )
        self.assertTrue(ambiguous_parsed.get("ambiguousBase"))
        self.assertIsNone(self.mod.resolve_item_footprint(ambiguous_parsed, intl_catalog))


if __name__ == "__main__":
    unittest.main()
