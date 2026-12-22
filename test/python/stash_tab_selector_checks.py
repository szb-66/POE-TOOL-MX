import importlib.util
import json
import sys

import cv2
import numpy as np


def load_module(path):
    spec = importlib.util.spec_from_file_location("stash_tab_selector", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


selector = load_module(sys.argv[1])

assert selector.normalize_text(" Ｔｏ p \n") == "top"
assert selector.stitch_rows(["临时", "地图", "通货"], ["地图", "通货", "碎片"]) == ["临时", "地图", "通货", "碎片"]
assert selector.stitch_rows(["通货"], ["通货", "碎片", "通货"]).count("通货") == 2


class FakeOutput:
    boxes = [
        [[4, 2], [20, 2], [20, 22], [4, 22]],
        [[45, 2], [105, 2], [105, 24], [45, 24]],
        [[45, 32], [118, 32], [118, 56], [45, 56]],
    ]
    txts = ["图", "通 货", "通货2"]
    scores = [0.99, 0.99, 0.65]


filtered = selector.filter_ocr_rows(FakeOutput(), 180, 200, 0.72)
assert [row["normalizedText"] for row in filtered] == ["通货", "通货2"]
assert selector.exact_target_rows(filtered, "通货")
assert not selector.exact_target_rows(filtered, "通货2")


def row(text, y=0, confidence=0.99):
    return {
        "text": text, "normalizedText": selector.normalize_text(text),
        "confidence": confidence, "lowConfidence": confidence < 0.72,
        "box": {"x": 40, "y": y, "width": 50, "height": 20}
    }


class FakeMouse:
    def __init__(self):
        self.position = (0, 0)
        self.clicks = 0

    def press(self, _button):
        pass

    def release(self, _button):
        self.clicks += 1


class SimulatedSelector(selector.StashTabSelector):
    def __init__(self, sequence):
        super().__init__({
            "rootRegion": {"x": 100, "y": 200, "width": 160, "height": 500},
            "names": {"currency": "通货"}, "targetName": "通货", "hasScrollbar": True
        }, ocr_engine=lambda _image: None)
        self.sequence = sequence
        self.top_calls = 0
        self.scroll_calls = []
        self.fake_mouse = FakeMouse()

    def validate_environment(self):
        return selector.result(True)

    def scroll_to_top(self):
        self.top_calls += 1
        return selector.result(True, steps=2)

    def scan_from_top(self):
        pages = [{"step": index, "rows": [row(text, 40)]} for index, text in enumerate(self.sequence)]
        return selector.result(True, sequence=list(self.sequence), pages=pages, bottomStep=len(pages) - 1)

    def scroll(self, notches):
        self.scroll_calls.append(notches)

    def capture(self):
        return np.zeros((500, 160, 4), dtype=np.uint8)

    def recognize(self, _image):
        return [row("通货", 40)]

    def _mouse_controller(self):
        return self.fake_mouse

    def _wait_for_frame_change(self, _before):
        return True


successful = SimulatedSelector(["临时", "地图", "通货", "碎片"])
selected = successful.select()
assert selected["success"] and selected["scrollStep"] == 2
assert successful.top_calls == 2 and successful.scroll_calls == [-selector.SCROLL_NOTCHES] * 2
assert successful.fake_mouse.clicks == 1

duplicate = SimulatedSelector(["通货", "地图", "通货"])
rejected = duplicate.select()
assert not rejected["success"] and rejected["code"] == "target-not-unique"
assert duplicate.fake_mouse.clicks == 0 and duplicate.top_calls == 2


class LosingFocusSelector(SimulatedSelector):
    def __init__(self):
        super().__init__(["临时", "地图", "通货"])
        self.environment_checks = 0

    def validate_environment(self):
        self.environment_checks += 1
        if self.environment_checks >= 3:
            return selector.fail("game-not-foreground", "游戏不在前台，已停止仓库页选择")
        return selector.result(True)


losing_focus = LosingFocusSelector()
focus_result = losing_focus.select()
assert not focus_result["success"] and focus_result["code"] == "game-not-foreground"
assert losing_focus.fake_mouse.clicks == 0


class OcrErrorPreviewSelector(SimulatedSelector):
    def __init__(self):
        super().__init__(["通货"])

    def recognize(self, _image):
        raise RuntimeError("mock rapidocr failure")


ocr_error_preview = OcrErrorPreviewSelector().preview()
assert not ocr_error_preview["success"] and ocr_error_preview["code"] == "ocr-failed"


class FocusLostPreviewSelector(SimulatedSelector):
    def __init__(self):
        super().__init__(["通货"])

    def capture(self):
        raise selector.SelectorSafetyError(selector.fail("game-not-foreground", "游戏不在前台"))


focus_lost_preview = FocusLostPreviewSelector().preview()
assert not focus_lost_preview["success"] and focus_lost_preview["code"] == "game-not-foreground"


# 无滚动条模式：成功路径只识别 1 次、不滚动；失败路径同样绝不触发 restore_top / 滚轮
class NoScrollbarSelector(selector.StashTabSelector):
    def __init__(self, rows):
        super().__init__({
            "rootRegion": {"x": 100, "y": 200, "width": 160, "height": 500},
            "names": {"currency": "通货"}, "targetName": "通货", "hasScrollbar": False
        }, ocr_engine=lambda _image: None)
        self._rows = rows
        self.capture_calls = 0
        self.recognize_calls = 0
        self.top_calls = 0
        self.scroll_calls = []
        self.fake_mouse = FakeMouse()

    def validate_environment(self):
        return selector.result(True)

    def scroll_to_top(self):
        self.top_calls += 1
        return selector.result(True, steps=0)

    def scroll(self, notches):
        self.scroll_calls.append(notches)

    def capture(self):
        self.capture_calls += 1
        return np.zeros((500, 160, 4), dtype=np.uint8)

    def recognize(self, _image):
        self.recognize_calls += 1
        return list(self._rows)

    def _mouse_controller(self):
        return self.fake_mouse

    def _wait_for_frame_change(self, _before):
        return True


no_scroll_ok = NoScrollbarSelector([row("地图", 10), row("通货", 40)])
no_scroll_res = no_scroll_ok.select()
assert no_scroll_res["success"] is True and no_scroll_res["scrollStep"] == 0
assert no_scroll_ok.recognize_calls == 1, f"无滚动条不应重复整图 OCR，实际 {no_scroll_ok.recognize_calls}"
assert no_scroll_ok.top_calls == 0 and no_scroll_ok.scroll_calls == []
assert no_scroll_ok.fake_mouse.clicks == 1

no_scroll_missing = NoScrollbarSelector([row("地图", 10), row("碎片", 40)])
missing_res = no_scroll_missing.select()
assert not missing_res["success"] and missing_res["code"] == "target-not-found"
assert no_scroll_missing.top_calls == 0 and no_scroll_missing.scroll_calls == []
assert no_scroll_missing.fake_mouse.clicks == 0

no_scroll_dup = NoScrollbarSelector([row("通货", 10), row("通货", 40)])
dup_res = no_scroll_dup.select()
assert not dup_res["success"] and dup_res["code"] == "target-not-unique"
assert no_scroll_dup.top_calls == 0 and no_scroll_dup.scroll_calls == []
assert no_scroll_dup.fake_mouse.clicks == 0


# 110% 非标准缩放环境校验：允许 ±2px 物理边界舍入误差，并按显示器 DPI 缩放比对
class FakeMssContext:
    def __init__(self, monitors):
        self.monitors = monitors

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


orig_window_matches = selector.window_matches_game
orig_get_monitor_scale = selector.get_window_monitor_scale_factor
orig_mss = selector.mss.mss
try:
    selector.window_matches_game = lambda _hwnd: True
    # 模拟 1920x1080 显示器开启 Windows 110% 缩放：Electron 算得 1921x1080，mss 返回 1920x1080；显示器 DPI=106/96≈1.104
    selector.mss.mss = lambda: FakeMssContext([
        {"left": 0, "top": 0, "width": 1920, "height": 1080},
        {"left": 0, "top": 0, "width": 1920, "height": 1080},
    ])
    selector.get_window_monitor_scale_factor = lambda _hwnd: 106.0 / 96.0
    env_110 = selector.StashTabSelector({
        "rootRegion": {
            "x": 100, "y": 120, "width": 160, "height": 600,
            "scaleFactor": 1.100000023841858,
            "displayPhysicalBounds": {"x": 0, "y": 0, "width": 1921, "height": 1080},
        },
        "names": {"currency": "通货"}, "targetName": "通货", "hasScrollbar": False,
    }).validate_environment()
    assert env_110["success"] is True, f"110% 缩放 ±1px 与显示器 DPI 应通过校验: {env_110}"

    # 真实分辨率变化（1920 -> 2560）仍必须拦截
    selector.mss.mss = lambda: FakeMssContext([
        {"left": 0, "top": 0, "width": 2560, "height": 1440},
        {"left": 0, "top": 0, "width": 2560, "height": 1440},
    ])
    env_res_changed = selector.StashTabSelector({
        "rootRegion": {
            "x": 100, "y": 120, "width": 160, "height": 600,
            "scaleFactor": 1.100000023841858,
            "displayPhysicalBounds": {"x": 0, "y": 0, "width": 1921, "height": 1080},
        },
        "names": {"currency": "通货"}, "targetName": "通货", "hasScrollbar": False,
    }).validate_environment()
    assert not env_res_changed["success"] and env_res_changed["code"] == "display-environment-changed"

    # 真实系统缩放倍率变化（110% -> 125%）仍必须拦截
    selector.mss.mss = lambda: FakeMssContext([
        {"left": 0, "top": 0, "width": 1920, "height": 1080},
        {"left": 0, "top": 0, "width": 1920, "height": 1080},
    ])
    selector.get_window_monitor_scale_factor = lambda _hwnd: 1.25
    env_dpi_changed = selector.StashTabSelector({
        "rootRegion": {
            "x": 100, "y": 120, "width": 160, "height": 600,
            "scaleFactor": 1.100000023841858,
            "displayPhysicalBounds": {"x": 0, "y": 0, "width": 1921, "height": 1080},
        },
        "names": {"currency": "通货"}, "targetName": "通货", "hasScrollbar": False,
    }).validate_environment()
    assert not env_dpi_changed["success"] and env_dpi_changed["code"] == "dpi-environment-changed"
finally:
    selector.window_matches_game = orig_window_matches
    selector.get_window_monitor_scale_factor = orig_get_monitor_scale
    selector.mss.mss = orig_mss


# 验证 RapidOCR 引擎参数已启用 max 限制与关闭方向分类
engine_for_fixtures = selector.create_rapidocr_engine()
assert getattr(engine_for_fixtures.text_det, "limit_type", None) == "max"
assert getattr(engine_for_fixtures, "use_cls", None) is False


def fixture_result(path):
    image = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert image is not None
    cropped = image[:, 58:min(image.shape[1], 255)]
    output = engine_for_fixtures(cropped)
    rows = selector.filter_ocr_rows(output, cropped.shape[1], cropped.shape[0], 0.72)
    values = [row["normalizedText"] for row in rows]
    currency_rows = [row for row in rows if row["normalizedText"] in ("通货", "通货2")]
    assert all(row["box"]["width"] > 0 and row["box"]["height"] > 0 for row in currency_rows)
    assert "碎片" in values and "药剂" in values
    return {
        "currency": values.count("通货"), "currency2": values.count("通货2"),
        "currencyBoxes": [row["box"] for row in currency_rows], "rows": values
    }


print(json.dumps({
    "pureChecks": True,
    "withScrollbar": fixture_result(sys.argv[2]),
    "withoutScrollbar": fixture_result(sys.argv[3])
}, ensure_ascii=False))
