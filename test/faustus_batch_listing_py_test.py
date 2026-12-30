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

    def _make_stub_game_adapter(self):
        adapter = object.__new__(self.faustus.GameAdapter)
        adapter.config = {"gridCalibration": {"left": 16, "top": 171, "right": 648, "bottom": 803, "scaleFactor": 1}}
        adapter.grid = self.faustus._grid_region(adapter.config["gridCalibration"])
        adapter._monitor_cache = {"left": 0, "top": 0, "width": 1920, "height": 1080}
        adapter._monitor_grid_key = (adapter.grid["left"], adapter.grid["top"], adapter.grid["width"], adapter.grid["height"])
        adapter._price_context = None
        adapter._price_window_open_observation = None
        adapter._price_layout = None
        adapter._price_open_started = None
        adapter._last_submit_title_region = None
        adapter._last_submit_title_frame = None
        adapter._expect_clipboard_copy = False
        adapter._high_confidence_empty_slots = set()
        adapter._force_native_ocr = False
        adapter._last_ocr_was_downscaled = False
        adapter.sleeps = []
        adapter.sleep = lambda seconds=0.05: adapter.sleeps.append(float(seconds))
        return adapter

    def test_p1_1_wait_for_listing_price_window_raises_and_closes_when_popup_open_with_unknown_currency(self):
        # 复现盲审场景：弹窗已出现（标题=设置物品价格，按钮=上架物品），但当前记住的通货是“崇高石”
        # wait_for_listing_price_window 绝不能吞掉 ItemSkip 按超时处理，必须上抛并由外层 Esc 关窗。
        adapter = self._make_stub_game_adapter()
        popup_candidates = [
            {"text": "设置物品价格", "score": 0.99, "box": [[500, 300], [660, 300], [660, 324], [500, 324]]},
            {"text": "崇高石", "score": 0.98, "box": [[530, 380], [600, 380], [600, 404], [530, 404]]},
            {"text": "上架物品", "score": 0.99, "box": [[630, 380], [720, 380], [720, 404], [630, 404]]},
        ]
        adapter.capture_ocr = lambda _region: popup_candidates

        with patch.object(self.faustus, "is_game_foreground", return_value=True):
            with self.assertRaises(self.faustus.ItemSkip) as ctx:
                adapter.wait_for_listing_price_window(timeout=0.5)
        self.assertEqual(ctx.exception.reason_code, "currency_ocr_uncertain")
        self.assertTrue(adapter._price_window_open_observation)

        # 端到端验证 run_batch_listing：遇弹窗内 ItemSkip 必须执行 safe_close_price_window 按 Esc 关窗后再处理下一件
        escaped = []
        listed_calls = []

        class OpenPopupSkipAdapter(MockBatchListingAdapter):
            def __init__(self):
                super().__init__([
                    {"popup": (True, "opened"), "submit": "item_listed"},
                ])
                self.first = True

            def wait_for_listing_price_window(self, timeout=1.4):
                if self.first:
                    self.first = False
                    self.window_open = True
                    raise self.faustus_mod.ItemSkip("currency_ocr_uncertain")
                self.window_open = True
                return True, "opened"

            def press_escape(self):
                escaped.append("esc")
                self.window_open = False

            def apply_listing_price_and_submit(self, price, currency):
                listed_calls.append((price, currency))
                self.window_open = False
                return "item_listed"

        e2e_adapter = OpenPopupSkipAdapter()
        e2e_adapter.faustus_mod = self.faustus
        config = {
            "gridCalibration": {"left": 16, "top": 171, "right": 648, "bottom": 803, "scaleFactor": 1},
            "items": [
                {"id": "bad-cur", "itemName": "旧通货弹窗件", "slot": {"column": 0, "row": 0}, "price": 20, "currency": "chaos"},
                {"id": "good-next", "itemName": "下一件正常", "slot": {"column": 1, "row": 0}, "price": 15, "currency": "chaos"},
            ],
        }
        with patch.object(self.faustus, "is_game_foreground", return_value=True):
            events = capture_events(self.faustus.run_batch_listing, config, e2e_adapter, True)

        self.assertEqual(len(escaped), 1, "弹窗内 ItemSkip 后必须先按 Esc 安全关窗")
        self.assertEqual(listed_calls, [(15, "chaos")])
        by_id = {e["id"]: e for e in events if e["event"] == "batch-list-item"}
        self.assertEqual(by_id["bad-cur"]["status"], "skipped")
        self.assertEqual(by_id["bad-cur"]["reasonCode"], "currency_ocr_uncertain")
        self.assertEqual(by_id["good-next"]["status"], "listed")

    def test_p1_1_apply_listing_price_clipboard_readback_verification(self):
        # 1. 回读一致：先清空剪贴板再 Ctrl+A / Ctrl+C 读回精确整数，允许提交
        adapter = self._make_stub_game_adapter()
        state = {"clipboard": "", "input_box": "1", "submitted": 0, "actions": []}

        class DummyPyperclip:
            @staticmethod
            def copy(val):
                state["clipboard"] = str(val)
                state["actions"].append(("clip_copy", str(val)))

            @staticmethod
            def paste():
                return state["clipboard"]

        adapter.pyperclip = DummyPyperclip()
        adapter.double_click_price = lambda: state["actions"].append("double_click")
        def fake_hotkey(*keys):
            combo = "+".join(keys)
            state["actions"].append(("hotkey", combo))
            if combo == "ctrl+v":
                state["input_box"] = state["clipboard"]
            elif combo == "ctrl+c":
                state["clipboard"] = state["input_box"]
        adapter.hotkey = fake_hotkey
        adapter.recognize_current_currency = lambda: "chaos"
        adapter.click_submit_once = lambda: state.__setitem__("submitted", state["submitted"] + 1)
        adapter.submission_result = lambda: "repriced"

        res = adapter.apply_listing_price_and_submit(42, "chaos")
        self.assertEqual(res, "item_listed")
        self.assertEqual(state["submitted"], 1)
        # 必须在 ctrl+v 后清空剪贴板再 ctrl+a + ctrl+c 回读
        v_idx = state["actions"].index(("hotkey", "ctrl+v"))
        clear_idx = state["actions"].index(("clip_copy", ""), v_idx + 1)
        c_idx = state["actions"].index(("hotkey", "ctrl+c"), clear_idx + 1)
        self.assertGreater(c_idx, clear_idx)

        # 2. 回读不一致（例如输入框未聚焦，仍残留旧价 "1"）：抛 price_verify_mismatch 且绝不点提交！
        state2 = {"clipboard": "", "input_box": "1", "submitted": 0}

        class StaleInputPyperclip:
            @staticmethod
            def copy(val):
                state2["clipboard"] = str(val)

            @staticmethod
            def paste():
                return state2["clipboard"]

        adapter2 = self._make_stub_game_adapter()
        adapter2.pyperclip = StaleInputPyperclip()
        adapter2.double_click_price = lambda: None
        def fake_hotkey_unfocused(*keys):
            combo = "+".join(keys)
            if combo == "ctrl+c":
                # 粘贴未生效，输入框仍是旧价 "1"
                state2["clipboard"] = state2["input_box"]
        adapter2.hotkey = fake_hotkey_unfocused
        adapter2.recognize_current_currency = lambda: "chaos"
        adapter2.click_submit_once = lambda: state2.__setitem__("submitted", state2["submitted"] + 1)
        adapter2.submission_result = lambda: "repriced"

        with self.assertRaises(self.faustus.ItemSkip) as ctx:
            adapter2.apply_listing_price_and_submit(42, "chaos")
        self.assertEqual(ctx.exception.reason_code, "price_verify_mismatch")
        self.assertEqual(state2["submitted"], 0, "剪贴板回读与目标价不一致时严禁点击上架按钮")

    def test_p1_1_all_input_timings_have_safe_frame_margin(self):
        self.assertGreaterEqual(self.faustus.INPUT_CLICK_HOLD_SECONDS, 0.025)
        self.assertGreaterEqual(self.faustus.INPUT_DOUBLE_CLICK_GAP_SECONDS, 0.025)
        self.assertGreaterEqual(self.faustus.INPUT_KEY_HOLD_SECONDS, 0.025)
        self.assertGreaterEqual(self.faustus.INPUT_CLIPBOARD_SETTLE_SECONDS, 0.025)

        adapter = self._make_stub_game_adapter()
        events = []

        class FakeMouse:
            position = (100, 100)
            def press(self, btn):
                events.append(("mouse_press", btn))
            def release(self, btn):
                events.append(("mouse_release", btn))
            def click(self, btn, count=1):
                events.append(("mouse_click", btn, count))

        class FakeKeyboard:
            def press(self, key):
                events.append(("key_press", key))
            def release(self, key):
                events.append(("key_release", key))

        class FakeKey:
            ctrl = "ctrl"
            ctrl_l = "ctrl_l"
            shift = "shift"
            alt = "alt"
            esc = "esc"

        class FakeButton:
            left = "left"
            right = "right"

        class FakePyperclip:
            def copy(self, _v): pass
            def paste(self): return "item text"

        adapter.mouse = FakeMouse()
        adapter.keyboard = FakeKeyboard()
        adapter.Key = FakeKey
        adapter.Button = FakeButton
        adapter.pyperclip = FakePyperclip()
        adapter.move = lambda _pt: None

        with patch.object(self.faustus, "is_game_foreground", return_value=True), \
             patch.object(self.faustus, "is_ctrl_pressed", return_value=True):
            adapter.click((100, 100), FakeButton.left, count=2)
            adapter.hotkey("ctrl", "a")
            adapter.hotkey("ctrl", "c")
            adapter.press_escape()
            adapter.copy_item_at_point((100, 100))

        # 双击必须通过 press/release 带按住时长执行，而非 0ms 的 mouse.click(left, 2)
        self.assertEqual(events.count(("mouse_press", "left")), 2)
        self.assertEqual(events.count(("mouse_release", "left")), 2)
        self.assertFalse(any(e[0] == "mouse_click" for e in events))
        # 所有点击/按键/悬停等待必须 >= 25ms，彻底消除 15ms 单帧边界
        self.assertTrue(len(adapter.sleeps) > 0)
        for sec in adapter.sleeps:
            self.assertGreaterEqual(sec, 0.025, f"检测到不安全帧等待 {sec}s < 25ms")


if __name__ == "__main__":
    unittest.main()
