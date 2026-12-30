import contextlib
import importlib.util
import io
import json
import pathlib
import unittest
from unittest.mock import patch


ROOT = pathlib.Path(__file__).resolve().parents[1]
FAUSTUS_SCRIPT = ROOT / "src" / "assets" / "scripts" / "faustus_market_repricing.py"
BAG_SCRIPT = ROOT / "src" / "assets" / "scripts" / "bag_auto_stash_template.py"


def load_module(name, script_path):
    spec = importlib.util.spec_from_file_location(name, script_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def capture_events(fn, *args, **kwargs):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        fn(*args, **kwargs)
    events = []
    for line in buf.getvalue().splitlines():
        if line.startswith("EVENT "):
            events.append(json.loads(line[6:]))
    return events


class MockBatchListingAdapter:
    def __init__(self, behaviors=None):
        """behaviors: list of dicts per item call:
        { 'popup': (True, 'opened') | (False, 'timeout'|'shop_full'|'item_untradeable'),
          'submit': 'item_listed' | 'submit_warning',
          'copy_after': '' | 'still_item_text',
          'current_currency': 'chaos' | 'divine' }
        """
        self.behaviors = list(behaviors or [])
        self.call_index = 0
        self.actions = []
        self.window_open = False
        self.clipboard = ""

    def validate_page(self):
        self.actions.append("validate_page")

    def validate_grid_structure(self):
        self.actions.append("validate_grid")

    def resolve_listing_point(self, entry):
        slot = entry["slot"]
        return (1300 + slot["column"] * 52, 610 + slot["row"] * 52)

    def ctrl_left_click_for_listing(self, point):
        self.actions.append(("ctrl_left_click", point))

    def wait_for_listing_price_window(self, timeout=1.4):
        idx = min(self.call_index, len(self.behaviors) - 1)
        behavior = self.behaviors[idx] if self.behaviors else {}
        self.call_index += 1
        self._last_behavior = behavior
        popup = behavior.get("popup", (True, "opened"))
        self.window_open = bool(popup[0])
        self.actions.append(("wait_popup", popup))
        return popup

    def double_click_price(self):
        self.actions.append("double_click_price")

    def hotkey(self, *keys):
        self.actions.append(("hotkey", "+".join(keys)))

    def write_clipboard(self, value):
        self.clipboard = str(value)
        self.actions.append(("write_clipboard", str(value)))

    def recognize_current_currency(self):
        return self._last_behavior.get("current_currency", "chaos")

    def choose_currency(self, currency):
        self.actions.append(("choose_currency", currency))

    def click_submit_once(self):
        self.actions.append("click_submit")
        self.window_open = False

    def submission_result(self):
        return self._last_behavior.get("submit_raw", "repriced")

    def apply_listing_price_and_submit(self, price, currency):
        self.actions.append(("apply_price", price, currency))
        self.write_clipboard(str(price))
        if self.recognize_current_currency() != currency:
            self.choose_currency(currency)
        self.click_submit_once()
        return self._last_behavior.get("submit", "item_listed")

    def copy_item_at_point(self, point):
        self.actions.append(("copy_after", point))
        return self._last_behavior.get("copy_after", "")

    def price_window_open(self):
        return self.window_open

    def press_escape(self):
        self.actions.append("press_escape")
        self.window_open = False


class FaustusBatchListingPythonTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.faustus = load_module("faustus_market_repricing_batch_test", FAUSTUS_SCRIPT)
        cls.bag = load_module("bag_auto_stash_template_batch_test", BAG_SCRIPT)

    def test_frame_settle_constants_safe_margin(self):
        # 严守点击时序红线：避开 16.7ms 单帧边界
        self.assertGreaterEqual(self.faustus.BATCH_LIST_HOVER_SETTLE_SECONDS, 0.025)
        self.assertGreaterEqual(self.faustus.BATCH_LIST_CLICK_HOLD_SECONDS, 0.025)
        self.assertGreaterEqual(self.faustus.BATCH_LIST_POST_CLICK_SETTLE_SECONDS, 0.025)
        self.assertGreaterEqual(self.faustus.BATCH_LIST_POPUP_TIMEOUT_SECONDS, 1.0)

    def test_batch_listing_happy_path_and_currency_switch(self):
        adapter = MockBatchListingAdapter([
            {"popup": (True, "opened"), "current_currency": "chaos", "submit": "item_listed"},
            {"popup": (True, "opened"), "current_currency": "chaos", "submit": "item_listed"},
        ])
        config = {
            "gridCalibration": {"left": 16, "top": 171, "right": 648, "bottom": 803, "scaleFactor": 1},
            "items": [
                {"id": "a", "itemName": "伏击圣甲虫", "slot": {"column": 0, "row": 0}, "price": 25, "currency": "chaos"},
                {"id": "b", "itemName": "高价传奇", "slot": {"column": 1, "row": 0}, "price": 3, "currency": "divine"},
            ],
        }
        with patch.object(self.faustus, "is_game_foreground", return_value=True):
            events = capture_events(self.faustus.run_batch_listing, config, adapter, False)

        self.assertIn("validate_page", adapter.actions)
        self.assertIn("validate_grid", adapter.actions)
        self.assertIn(("write_clipboard", "25"), adapter.actions)
        self.assertIn(("write_clipboard", "3"), adapter.actions)
        self.assertIn(("choose_currency", "divine"), adapter.actions)

        item_events = [e for e in events if e["event"] == "batch-list-item"]
        self.assertEqual(len(item_events), 2)
        self.assertEqual([e["status"] for e in item_events], ["listed", "listed"])
        completed = [e for e in events if e["event"] == "batch-list-completed"]
        self.assertEqual(len(completed), 1)
        self.assertEqual(completed[0]["listedCount"], 2)

    def test_batch_listing_shop_full_stops_and_preserves_remaining(self):
        # 第1件成功，第2件和第3件未弹价格窗且物品仍在背包 -> 连续2次判定满页停机，第2/3/4件全部记为 remaining
        adapter = MockBatchListingAdapter([
            {"popup": (True, "opened"), "submit": "item_listed"},
            {"popup": (False, "timeout"), "copy_after": "物品类别: 护甲\n仍在背包2"},
            {"popup": (False, "timeout"), "copy_after": "物品类别: 护甲\n仍在背包3"},
            {"popup": (True, "opened"), "submit": "item_listed"},
        ])
        config = {
            "gridCalibration": {"left": 16, "top": 171, "right": 648, "bottom": 803, "scaleFactor": 1},
            "items": [
                {"id": "i1", "itemName": "物1", "slot": {"column": 0, "row": 0}, "price": 10, "currency": "chaos"},
                {"id": "i2", "itemName": "物2", "slot": {"column": 1, "row": 0}, "price": 10, "currency": "chaos"},
                {"id": "i3", "itemName": "物3", "slot": {"column": 2, "row": 0}, "price": 10, "currency": "chaos"},
                {"id": "i4", "itemName": "物4", "slot": {"column": 3, "row": 0}, "price": 10, "currency": "chaos"},
            ],
        }
        with patch.object(self.faustus, "is_game_foreground", return_value=True):
            events = capture_events(self.faustus.run_batch_listing, config, adapter, True)

        full_events = [e for e in events if e["event"] == "batch-list-shop-full"]
        self.assertEqual(len(full_events), 1)
        self.assertEqual(full_events[0]["remainingIds"], ["i2", "i3", "i4"])
        self.assertEqual(full_events[0]["listedCount"], 1)
        # 第4件绝不会被点击
        ctrl_clicks = [a for a in adapter.actions if isinstance(a, tuple) and a[0] == "ctrl_left_click"]
        self.assertEqual(len(ctrl_clicks), 3)

    def test_batch_listing_skip_empty_and_untradeable_and_large_item_no_space(self):
        # 第1件大装备放不进（但在背包），第2件小件成功 -> 第1件标 skipped (no_space_for_item)
        # 第3件空槽 -> slot_empty；第4件不可交易 -> item_untradeable
        adapter = MockBatchListingAdapter([
            {"popup": (False, "timeout"), "copy_after": "物品类别: 护甲\n大胸甲"},
            {"popup": (True, "opened"), "submit": "item_listed"},
            {"popup": (False, "timeout"), "copy_after": ""},
            {"popup": (False, "item_untradeable"), "copy_after": "账号绑定"},
        ])
        config = {
            "gridCalibration": {"left": 16, "top": 171, "right": 648, "bottom": 803, "scaleFactor": 1},
            "items": [
                {"id": "big", "itemName": "大胸甲", "slot": {"column": 0, "row": 0}, "price": 20, "currency": "chaos"},
                {"id": "small", "itemName": "圣甲虫", "slot": {"column": 2, "row": 0}, "price": 10, "currency": "chaos"},
                {"id": "empty", "itemName": "空格", "slot": {"column": 3, "row": 0}, "price": 10, "currency": "chaos"},
                {"id": "bound", "itemName": "绑定物", "slot": {"column": 4, "row": 0}, "price": 10, "currency": "chaos"},
            ],
        }
        with patch.object(self.faustus, "is_game_foreground", return_value=True):
            events = capture_events(self.faustus.run_batch_listing, config, adapter, True)

        by_id = {e["id"]: e for e in events if e["event"] == "batch-list-item"}
        self.assertEqual(by_id["big"]["status"], "skipped")
        self.assertEqual(by_id["big"]["reasonCode"], "no_space_for_item")
        self.assertEqual(by_id["small"]["status"], "listed")
        self.assertEqual(by_id["empty"]["status"], "skipped")
        self.assertEqual(by_id["empty"]["reasonCode"], "slot_empty")
        self.assertEqual(by_id["bound"]["status"], "skipped")
        self.assertEqual(by_id["bound"]["reasonCode"], "item_untradeable")
        self.assertTrue(any(e["event"] == "batch-list-completed" for e in events))

    def test_generic_bag_scan_item_allows_currency_and_extracts_stack_size(self):
        raw_text = "物品类别: 可堆叠通货\n稀有度: 通货\n远古石\n--------\n堆叠数量: 1,234/20\n"
        parsed = {"category": "可堆叠通货", "rarity": "通货", "name": "远古石", "baseName": "远古石"}

        # 传统批量制作模式仍拦截非制作类
        legacy = self.bag._scan_item({"column": 2, "row": 1}, parsed, "fp1", {})
        self.assertFalse(legacy["selectable"])
        self.assertEqual(legacy["issueCode"], "UNSUPPORTED_CATEGORY")

        # 通用模式放行全部物品并附带 stackSize / rawText / slot / footprint
        generic = self.bag._scan_item(
            {"column": 2, "row": 1},
            parsed,
            "fp1",
            {},
            footprint={"width": 1, "height": 1},
            generic_mode=True,
            raw_text=raw_text,
            screen_center=(1399.6, 661.2),
        )
        self.assertTrue(generic["selectable"])
        self.assertEqual(generic["issueCode"], "")
        self.assertEqual(generic["stackSize"], 1234)
        self.assertEqual(generic["rawText"], raw_text)
        self.assertEqual(generic["slot"], {"column": 2, "row": 1, "x": 1400, "y": 661})
        self.assertEqual(generic["footprint"], {"width": 1, "height": 1})

        # 保护格解析
        excluded = self.bag._resolve_scan_excluded_slots({
            "excludedSlots": [{"column": 0, "row": 4}, {"column": -1, "row": 0}, {"column": 11, "row": 0}]
        })
        self.assertEqual(excluded, {(0, 4), (11, 0)})


if __name__ == "__main__":
    unittest.main()
