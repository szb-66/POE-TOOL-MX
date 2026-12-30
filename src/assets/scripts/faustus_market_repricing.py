#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""浮士德当前市集页安全分段改价。

仅接受 Electron 主进程写入的固定配置文件，通过 ``EVENT <json>`` 输出有限事件。
价格数值只从已聚焦输入框的剪贴板读取；OCR 不参与数字定价。
"""

import argparse
import ctypes
from ctypes import wintypes
from decimal import Decimal, InvalidOperation, ROUND_FLOOR
import hashlib
import io
import json
import os
from pathlib import Path
import re
import signal
import sys
import time
import unicodedata

# 内置 Python 使用隔离的 sys.path，不会自动加入脚本所在目录。
SCRIPT_DIRECTORY = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIRECTORY not in sys.path:
    sys.path.insert(0, SCRIPT_DIRECTORY)

from poe_runtime_common import (
    FOOTPRINT_VISCERA_CATEGORY_KEYS as VISCERA_CATEGORY_KEYS,
    FOOTPRINT_VISCERA_GRADE_PREFIXES as VISCERA_GRADE_PREFIXES,
    footprint_key,
    is_excluded_poe2_process_name,
    is_excluded_poe2_window_title,
    is_map_footprint_category,
    magic_english_head_candidates,
    normalize_footprint_text,
    normalized_copied_item_name,
    resolve_item_footprint_common,
    strip_footprint_name_prefixes,
    strip_viscera_grade_prefix,
    valid_footprint as _valid_footprint_common,
)


CURRENCY_TEXT = {"混沌石": "chaos", "神圣石": "divine"}
CURRENCY_NAME = {value: key for key, value in CURRENCY_TEXT.items()}
DEFAULT_LANGUAGE = {
    "anchors": {"merchant": ["商人"], "shop": ["商店"],
                "priceTitle": ["设置物品价格"], "submit": ["上架物品"]},
    "currencies": {"chaos": ["混沌石"], "divine": ["神圣石"]},
    "itemBaseAliases": {},
}
MIN_OCR_SCORE = 0.85
EMPTY_SLOT_CONFIDENCE = 0.995
GRID_COLUMNS = 12
GRID_ROWS = 12
GAME_WINDOW_TITLES = ("流放之路", "Path of Exile", "流亡黯道")
_game_window_titles_cache = GAME_WINDOW_TITLES
_game_window_titles_mtime_ns = None
GAME_WINDOW_PROCESS_NAMES = (
    "PathOfExile.exe",
    "PathOfExile_x64.exe",
    "PathOfExileSteam.exe",
    "PathOfExile_x64Steam.exe",
    "PathOfExileEGS.exe",
    "PathOfExile_x64EGS.exe",
    "PathOfExile_x64Tencent.exe",
    "PathOfExileTencent.exe",
    "PathOfExile_KG.exe",
    "PathOfExile_x64_KG.exe",
    "PathOfExile_x64KG.exe",
    "PathOfExile_x64Garena.exe",
    "PathOfExileGarena.exe",
    "PathOfExileTW.exe",
    "PathOfExile_x64TW.exe",
)
_game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
_game_window_process_names_mtime_ns = None
OCCUPANCY_LABELS = ("highlighted", "dimmed", "empty")
STOP_REQUESTED = False

# 批量上架与通用输入单帧渲染余量常量（均 >= 25~30ms，避开 16.7ms 单帧边界防误点走位）
INPUT_CLICK_HOLD_SECONDS = 0.028
INPUT_DOUBLE_CLICK_GAP_SECONDS = 0.035
INPUT_KEY_HOLD_SECONDS = 0.028
INPUT_CLIPBOARD_SETTLE_SECONDS = 0.025
BATCH_LIST_HOVER_SETTLE_SECONDS = 0.032
BATCH_LIST_CTRL_HOLD_SECONDS = 0.045
BATCH_LIST_CLICK_HOLD_SECONDS = 0.030
BATCH_LIST_POST_CLICK_SETTLE_SECONDS = 0.035
BATCH_LIST_POPUP_TIMEOUT_SECONDS = 1.40
BATCH_LIST_POPUP_POLL_INTERVAL_SECONDS = 0.06
BATCH_LIST_CONSECUTIVE_FULL_FAILURES = 2

SHOP_FULL_WARNING_WORDS = (
    "没有足够的空间",
    "沒有足夠的空間",
    "空间不足",
    "空間不足",
    "无法放入",
    "無法放入",
    "已满",
    "已滿",
    "notenoughspace",
    "noenoughspace",
    "nospace",
    "stashisfull",
    "tabisfull",
    "shopisfull",
)

UNTRADEABLE_WARNING_WORDS = (
    "无法交易",
    "無法交易",
    "不可交易",
    "账号绑定",
    "帳號綁定",
    "任务物品",
    "任務物品",
    "cannotbetraded",
    "untradeable",
    "accountbound",
    "questitem",
)


class ItemSkip(RuntimeError):
    def __init__(self, reason_code):
        super().__init__(reason_code)
        self.reason_code = str(reason_code)


class PageAbort(RuntimeError):
    def __init__(self, reason_code):
        super().__init__(reason_code)
        self.reason_code = str(reason_code)


def enable_per_monitor_dpi_awareness():
    if sys.platform != "win32":
        return False
    try:
        if ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return True
    except Exception:
        pass
    try:
        return ctypes.windll.shcore.SetProcessDpiAwareness(2) == 0
    except Exception:
        try:
            return bool(ctypes.windll.user32.SetProcessDPIAware())
        except Exception:
            return False


enable_per_monitor_dpi_awareness()
try:
    if sys.version_info >= (3, 7):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    elif sys.platform == "win32":
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8", errors="replace")
except Exception:
    pass


def emit(event, **payload):
    print("EVENT " + json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


def normalize_text(value):
    return "".join(unicodedata.normalize("NFKC", str(value or "")).split()).casefold()


def normalize_currency_text(value, decoration_rules=None):
    return normalize_text(
        normalized_copied_item_name(
            value,
            strip_fullwidth_brackets=True,
            decoration_rules=decoration_rules,
        )
    )


def _language_decoration_rules(language=None):
    if isinstance(language, dict):
        rules = language.get("decorationRules")
        if isinstance(rules, dict):
            return rules
    return None


def currency_text_map(language=None):
    decoration_rules = _language_decoration_rules(language)
    result = {}
    for code, aliases in (language or DEFAULT_LANGUAGE)["currencies"].items():
        for alias in aliases:
            key = normalize_currency_text(alias, decoration_rules=decoration_rules)
            if key in result and result[key] != code:
                raise PageAbort("currency_ocr_uncertain")
            result[key] = code
    return result


def _box_rect(box):
    points = [[float(point[0]), float(point[1])] for point in box]
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    return {"left": min(xs), "top": min(ys), "right": max(xs), "bottom": max(ys)}


def _box_center(box):
    rect = _box_rect(box)
    return ((rect["left"] + rect["right"]) / 2, (rect["top"] + rect["bottom"]) / 2)


_OCR_ENGINE = None
_OCCUPANCY_MODEL_CACHE = {}


def _ocr_engine():
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        import rapidocr
        from rapidocr import RapidOCR
        model_root = str(Path(rapidocr.__file__).resolve().parent / "models")
        threads = min(4, max(1, os.cpu_count() or 1))
        _OCR_ENGINE = RapidOCR(params={
            "Global.model_root_dir": model_root,
            "Global.use_cls": False,
            "Det.limit_type": "max",
            "EngineConfig.onnxruntime.intra_op_num_threads": threads,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        })
    return _OCR_ENGINE


def _unpack_ocr(output, offset=(0, 0), scale_xy=(1.0, 1.0)):
    if output is None:
        return []
    boxes = getattr(output, "boxes", None)
    texts = getattr(output, "txts", getattr(output, "texts", None))
    scores = getattr(output, "scores", None)
    if boxes is None or texts is None:
        return []
    score_values = [1.0] * len(texts) if scores is None else scores
    ox, oy = offset
    sx, sy = scale_xy
    inv_x = 1.0 / sx if sx and sx > 0 else 1.0
    inv_y = 1.0 / sy if sy and sy > 0 else 1.0
    candidates = []
    for box, text, score in zip(boxes, texts, score_values):
        shifted = [[float(point[0]) * inv_x + ox, float(point[1]) * inv_y + oy] for point in box]
        candidates.append({"text": normalize_text(text), "score": float(score), "box": shifted})
    return candidates


def ocr_image(image_or_path, offset=(0, 0), scale=1.0):
    target = str(image_or_path) if isinstance(image_or_path, Path) else image_or_path
    scale_xy = (1.0, 1.0)
    if (not isinstance(target, str) and hasattr(target, "shape")
            and len(target.shape) >= 2 and 0 < float(scale) < 0.999):
        import cv2
        height, width = int(target.shape[0]), int(target.shape[1])
        resized_w = max(1, int(round(width * float(scale))))
        resized_h = max(1, int(round(height * float(scale))))
        if resized_w < width or resized_h < height:
            target = cv2.resize(target, (resized_w, resized_h), interpolation=cv2.INTER_AREA)
            scale_xy = (resized_w / float(width), resized_h / float(height))
    return _unpack_ocr(_ocr_engine()(target), offset, scale_xy)


def _unique_exact(candidates, expected, reason_code, min_score=MIN_OCR_SCORE, normalizer=normalize_text):
    expected = {normalizer(value) for value in (expected if isinstance(expected, (list, tuple)) else [expected])}
    matches = [candidate for candidate in candidates
               if normalizer(candidate.get("text")) in expected and float(candidate.get("score", 0)) >= min_score]
    if len(matches) != 1:
        raise ItemSkip(reason_code)
    return matches[0]


def select_unique_currency(candidates, min_score=MIN_OCR_SCORE, language=None):
    decoration_rules = _language_decoration_rules(language)
    names = currency_text_map(language)
    matches = [candidate for candidate in candidates
               if normalize_currency_text(candidate.get("text"), decoration_rules=decoration_rules) in names
               and float(candidate.get("score", 0)) >= min_score]
    if len(matches) != 1:
        raise ItemSkip("currency_ocr_uncertain")
    return names[normalize_currency_text(matches[0]["text"], decoration_rules=decoration_rules)]


def find_dropdown_currencies(candidates, min_score=MIN_OCR_SCORE, language=None):
    decoration_rules = _language_decoration_rules(language)
    names = currency_text_map(language)
    return sorted({names[normalize_currency_text(candidate.get("text"), decoration_rules=decoration_rules)]
                   for candidate in candidates
                   if normalize_currency_text(candidate.get("text"), decoration_rules=decoration_rules) in names
                   and float(candidate.get("score", 0)) >= min_score})


def validate_page_anchors(candidates, language=None):
    trusted = {normalize_text(candidate.get("text")) for candidate in candidates
               if float(candidate.get("score", 0)) >= 0.75}
    anchors = (language or DEFAULT_LANGUAGE)["anchors"]
    if not all(any(normalize_text(alias) in trusted for alias in anchors[key]) for key in ("merchant", "shop")):
        return False, "page_anchor_missing"
    return True, "page_ok"


def validate_grid_calibration(grid):
    try:
        left, top, right, bottom = (float(grid[key]) for key in ("left", "top", "right", "bottom"))
        scale = float(grid["scaleFactor"])
    except (KeyError, TypeError, ValueError):
        return False, "grid_invalid"
    width, height = right - left, bottom - top
    if width < 240 or height < 240 or scale <= 0:
        return False, "grid_invalid"
    if not 0.85 <= width / height <= 1.15:
        return False, "grid_aspect_invalid"
    return True, "grid_ok"


def select_market_candidate_cells(probabilities):
    candidates = []
    skipped_empty = 0
    for index, values in enumerate(probabilities):
        scores = [float(value) for value in values]
        column, row = index % GRID_COLUMNS, index // GRID_COLUMNS
        if scores[OCCUPANCY_LABELS.index("empty")] >= EMPTY_SLOT_CONFIDENCE:
            skipped_empty += 1
            continue
        nonempty_score = max(scores[0], scores[1])
        candidates.append((nonempty_score, column, row))
    candidates.sort(key=lambda value: (-value[0], value[2], value[1]))
    return [(column, row) for _score, column, row in candidates], skipped_empty


def load_occupancy_model(config):
    from slot_highlight_classifier import default_weights_path, load_classifier
    weights_path = str(config.get("weights_path") or config.get("model_path") or default_weights_path())
    if not weights_path or not os.path.isfile(weights_path):
        return None
    return load_classifier(weights_path)


def parse_positive_price(value):
    text = str(value or "").strip()
    if not re.fullmatch(r"[0-9]+", text):
        raise ItemSkip("price_clipboard_invalid")
    number = int(text, 10)
    if number <= 0:
        raise ItemSkip("price_clipboard_invalid")
    return number


def read_full_price(adapter):
    adapter.double_click_price()
    adapter.hotkey("ctrl", "a")
    adapter.hotkey("ctrl", "c")
    return parse_positive_price(adapter.read_clipboard())


def best_effort_item_name(copied_text):
    lines = [line.strip() for line in str(copied_text or "").splitlines() if line.strip()]
    separator_index = next((index for index, line in enumerate(lines) if line == "--------"), -1)
    header_lines = lines[:separator_index] if separator_index > 0 else lines
    names = [line for line in header_lines if ":" not in line]
    return (names[0] if names else "市集物品")[:60]


def identify_copied_item(copied_text):
    normalized = unicodedata.normalize("NFKC", str(copied_text or "")).strip()
    if not normalized:
        raise ItemSkip("item_clipboard_invalid")
    return {"itemName": best_effort_item_name(normalized)}


VISCERA_SLOT_LINES = frozenset({"Head", "Torso", "Upper Limb", "Lower Limb", "头部", "頭", "躯干", "軀幹", "上肢", "下肢"})


def parse_item_header(copied_text, aliases=None, decoration_rules=None):
    lines = [line.strip() for line in str(copied_text or "").splitlines() if line.strip()]
    lines = [unicodedata.normalize("NFKC", line) for line in lines]
    category_index = next((index for index, line in enumerate(lines)
                           if re.match(r"^(?:物品类别|物品種類|物品种类|物品類別|Item Class)\s*:", line)), -1)
    rarity_index = next((index for index, line in enumerate(lines)
                         if re.match(r"^(?:稀\s*有\s*度|Rarity)\s*:", line)), -1)
    if category_index < 0:
        return None
    category = lines[category_index].split(":", 1)[1].strip()
    is_viscera_item = rarity_index < 0 and normalize_footprint_text(category) in VISCERA_CATEGORY_KEYS
    if rarity_index < 0 and not is_viscera_item:
        return None
    rarity_value = ""
    if is_viscera_item:
        separator_index = next(
            (index for index in range(category_index + 1, len(lines)) if re.fullmatch(r"-{3,}", lines[index])),
            -1,
        )
        if (
            separator_index < category_index + 2
            or separator_index + 2 >= len(lines)
            or lines[separator_index + 1] not in VISCERA_SLOT_LINES
            or not re.fullmatch(r"-{3,}", lines[separator_index + 2])
        ):
            return None
        header_start = category_index + 1
        is_currency_item = False
    else:
        rarity_value = lines[rarity_index].split(":", 1)[1].strip()
        is_currency_item = (
            rarity_value.casefold() in ("通货", "通貨", "currency")
            or category.casefold() in ("可堆叠通货", "可堆疊通貨", "stackable currency")
        )
        header_start = rarity_index + 1
    header = []
    for line in lines[header_start:]:
        if re.fullmatch(r"-{3,}", line):
            break
        if ":" not in line:
            cleaned = normalized_copied_item_name(
                line,
                strip_fullwidth_brackets=is_currency_item,
                decoration_rules=decoration_rules,
            )
            header.append(cleaned or line)
    if not category or not header:
        return None
    base_name = header[1] if len(header) > 1 else header[0]
    if is_viscera_item:
        base_name = strip_viscera_grade_prefix(base_name) or base_name
    ambiguous_base = False
    magic_alias_match = False
    if aliases:
        normalize_base = lambda value: " ".join(unicodedata.normalize("NFKC", str(value or "")).casefold().split())
        normalized_aliases = {}
        for alias, english in aliases.items():
            key = normalize_base(alias)
            normalized_aliases.setdefault(key, set()).add(english)
        key = normalize_base(base_name)
        is_map_item = is_map_footprint_category(normalize_footprint_text(category))
        stripped_keys = strip_footprint_name_prefixes(base_name, is_map=is_map_item)
        alias_matched = False
        for candidate_key in [key, *stripped_keys]:
            if candidate_key in normalized_aliases:
                values = normalized_aliases[candidate_key]
                if len(values) == 1 and None not in values:
                    base_name = next(iter(values))
                else:
                    base_name = ""
                    ambiguous_base = True
                alias_matched = True
                break
        if not alias_matched and len(header) == 1:
            rarity_folded = "".join(rarity_value.split()).casefold()
            if rarity_folded in ("magic", "魔法"):
                search_key = stripped_keys[-1] if stripped_keys else key
                if any("\u3400" <= ch <= "\u9fff" for ch in search_key):
                    matched_aliases = [
                        (len(alias), values)
                        for alias, values in normalized_aliases.items()
                        if len(alias) >= 2 and any("\u3400" <= ch <= "\u9fff" for ch in alias)
                        and search_key.endswith(alias) and len(search_key) > len(alias)
                        and search_key[len(search_key) - len(alias) - 1] in (" ", "的", "之")
                    ]
                    if matched_aliases:
                        longest = max(length for length, _ in matched_aliases)
                        candidates = {en for length, values in matched_aliases if length == longest for en in values}
                        if len(candidates) == 1 and None not in candidates:
                            base_name = next(iter(candidates))
                            magic_alias_match = True
                        else:
                            base_name = ""
                            ambiguous_base = True
                    else:
                        base_name = ""
                else:
                    resolved = False
                    for head in magic_english_head_candidates(search_key):
                        matched_aliases = [
                            (len(alias), values)
                            for alias, values in normalized_aliases.items()
                            if alias and not any("\u3400" <= ch <= "\u9fff" for ch in alias)
                            and (head == alias or (head.endswith(alias) and len(head) > len(alias) and head[len(head) - len(alias) - 1] == " "))
                        ]
                        if not matched_aliases:
                            continue
                        longest = max(length for length, _ in matched_aliases)
                        candidates = {en for length, values in matched_aliases if length == longest for en in values}
                        if len(candidates) == 1 and None not in candidates:
                            base_name = next(iter(candidates))
                            magic_alias_match = True
                        else:
                            base_name = ""
                            ambiguous_base = True
                        resolved = True
                        break
                    if not resolved:
                        base_name = ""
            else:
                base_name = ""
    parsed = {
        "category": category,
        "name": header[0],
        "baseName": base_name,
    }
    if rarity_value:
        parsed["rarity"] = rarity_value
    if ambiguous_base:
        parsed["ambiguousBase"] = True
    if magic_alias_match:
        parsed["magicAliasMatch"] = True
    return parsed


def normalize_item_identity(value):
    normalized = unicodedata.normalize("NFKC", str(value or "")).replace("\r\n", "\n").replace("\r", "\n")
    return "\n".join(" ".join(line.split()) for line in normalized.splitlines()).strip()


def valid_footprint(value):
    return _valid_footprint_common(value, max_width=GRID_COLUMNS, max_height=GRID_ROWS)


MAP_CATEGORY_NAMES = frozenset({
    "map",
    "maps",
    "地图",
    "异界地图",
    "地圖",
    "異界地圖",
})

WITHDRAW_ITEM_TYPE_ALIASES = {
    "weapon": (
        "武器", "单手剑", "细剑", "单手斧", "单手锤", "权杖", "短杖", "爪", "匕首", "符文匕首", "符纹匕首",
        "法杖", "弓", "长杖", "战杖", "征战长杖", "双手剑", "双手斧", "双手锤", "钓竿", "鱼竿",
        "單手劍", "細劍", "單手斧", "單手錘", "單手鎚", "權杖", "符紋匕首", "長杖", "戰杖", "征戰長杖",
        "雙手劍", "雙手斧", "雙手錘", "雙手鎚", "釣竿", "魚竿",
        "weapon", "weapons", "claw", "claws", "dagger", "daggers", "rune dagger", "rune daggers",
        "wand", "wands", "one hand sword", "one hand swords", "thrusting one hand sword", "thrusting one hand swords",
        "one hand axe", "one hand axes", "one hand mace", "one hand maces", "sceptre", "sceptres",
        "bow", "bows", "staff", "staves", "warstaff", "warstaves",
        "two hand sword", "two hand swords", "two hand axe", "two hand axes", "two hand mace", "two hand maces",
        "fishing rod", "fishing rods", "fishingrod",
    ),
    "armour": (
        "护甲", "胸甲", "身体护甲", "头部", "头盔", "手套", "鞋子", "靴子", "长靴", "鞋", "盾", "盾牌", "箭袋",
        "護甲", "身體護甲", "頭部", "頭盔", "長靴",
        "armour", "armours", "body armour", "body armours", "helmet", "helmets",
        "gloves", "boots", "shield", "shields", "quiver", "quivers",
    ),
    "accessory": (
        "戒指", "项链", "护身符", "腰带",
        "項鍊", "項鏈", "護身符", "腰帶",
        "ring", "rings", "amulet", "amulets", "belt", "belts",
    ),
    "jewel": (
        "珠宝", "深渊珠宝", "星团珠宝",
        "珠寶", "深淵珠寶", "星團珠寶",
        "jewel", "jewels", "abyss jewel", "abyss jewels", "abyssjewel", "cluster jewel", "cluster jewels",
    ),
    "flask": (
        "药剂", "生命药剂", "魔力药剂", "复合药剂", "混合药剂", "功能药剂", "暴击药剂", "酊剂", "萃取物",
        "藥劑", "生命藥劑", "魔力藥劑", "複合藥劑", "混合藥劑", "功能藥劑", "暴擊藥劑", "酊劑",
        "flask", "flasks", "life flask", "life flasks", "lifeflask",
        "mana flask", "mana flasks", "manaflask", "hybrid flask", "hybrid flasks", "hybridflask",
        "utility flask", "utility flasks", "utilityflask",
        "critical utility flask", "critical utility flasks", "tincture", "tinctures",
    ),
    "gem": (
        "技能宝石", "辅助宝石", "主动技能宝石",
        "技能寶石", "輔助寶石", "主動技能寶石",
        "skill gem", "skill gems", "active skill gem", "active skill gems",
        "support gem", "support gems", "support skill gem", "support skill gems",
    ),
    "map": (
        "地图", "异界地图", "地圖", "異界地圖", "map", "maps", "map key", "mapkey",
    ),
    "map_fragment": (
        "地图碎片", "裂隙石", "裂隙之石", "裂痕石", "迷宫地图", "异界迷宫物品", "一般地图物品", "宝库钥匙", "遗钥", "海图",
        "地圖碎片", "迷宮地圖", "異界迷宮物品", "一般地圖物品", "寶庫鑰匙", "遺鑰", "海圖",
        "map fragment", "map fragments", "breachstone", "breachstones",
        "misc map item", "misc map items", "miscmapitem",
        "labyrinth map item", "labyrinth map items", "labyrinthmapitem",
        "vault key", "vault keys", "vaultkey", "chart", "charts", "deepwater chart", "deepwaterchart",
    ),
    "divination_card": (
        "命运卡", "命運卡", "divination card", "divination cards", "divinationcard",
    ),
    "currency": (
        "通货", "可堆叠通货", "地心探索可堆叠可插入通货", "孕育石", "培育器",
        "通貨", "可堆疊通貨", "地心探索可堆疊可插入通貨",
        "currency", "stackable currency", "delve stackable socketable currency",
        "incubator", "incubators", "incubator stackable", "incubatorstackable",
    ),
    "heist": (
        "契约", "契约书", "蓝图", "宏图", "饰品", "赏金猎人装备", "赏金猎人工具", "赏金猎人披风", "赏金猎人胸针",
        "劫盗装备", "劫盗工具", "劫盗披风", "劫盗胸针",
        "契約", "契約書", "藍圖", "飾品", "賞金獵人裝備", "賞金獵人工具", "賞金獵人披風", "賞金獵人胸針",
        "劫盜裝備", "劫盜工具", "劫盜披風", "劫盜胸針",
        "contract", "contracts", "heist contract", "heistcontract",
        "blueprint", "blueprints", "heist blueprint", "heistblueprint",
        "trinket", "trinkets", "heist gear", "heist tools", "heist cloaks", "heist brooches",
        "heist equipment weapon", "heist equipment tool", "heist equipment utility", "heist equipment reward",
        "heistequipmentweapon", "heistequipmenttool", "heistequipmentutility", "heistequipmentreward",
    ),
    "other": (),
}

WITHDRAW_ITEM_TYPE_IDS = frozenset(WITHDRAW_ITEM_TYPE_ALIASES.keys())
WITHDRAW_CATEGORY_ALIAS_MAP = {
    normalize_footprint_text(alias): type_id
    for type_id, aliases in WITHDRAW_ITEM_TYPE_ALIASES.items()
    for alias in aliases
}
ATLAS_MAP_CATEGORY_PATTERN = re.compile(
    r"^(?:maps?|地图|异界地图|地圖|異界地圖)(?:\s*[（(][^）)]+[）)]|\s+(?:low|mid|top|uber))?$",
    re.IGNORECASE,
)


def classify_item_category(raw_category):
    key = normalize_footprint_text(raw_category)
    if not key:
        return ""
    matched = WITHDRAW_CATEGORY_ALIAS_MAP.get(key)
    if matched:
        return matched
    if ATLAS_MAP_CATEGORY_PATTERN.fullmatch(key):
        return "map"
    return "other"


def matches_withdraw_item_types(item_category, allowed_item_types):
    if not allowed_item_types:
        return True
    classified = classify_item_category(item_category)
    return bool(classified and classified in allowed_item_types)


def resolve_item_footprint(item, catalog):
    return resolve_item_footprint_common(
        item,
        catalog,
        allow_map_item_fallback=True,
        max_width=GRID_COLUMNS,
        max_height=GRID_ROWS,
    )


def candidate_footprint_rectangles(target, footprint, resolved_slots, excluded_slots=None):
    if not footprint:
        return []
    column, row = target
    width, height = footprint["width"], footprint["height"]
    blocked = set(resolved_slots or ())
    if excluded_slots:
        blocked.update(excluded_slots)
    rectangles = []
    for left in range(column - width + 1, column + 1):
        for top in range(row - height + 1, row + 1):
            rectangle = {
                (left + column_offset, top + row_offset)
                for column_offset in range(width)
                for row_offset in range(height)
            }
            if any(x < 0 or x >= GRID_COLUMNS or y < 0 or y >= GRID_ROWS for x, y in rectangle):
                continue
            if rectangle.intersection(blocked):
                continue
            rectangles.append(rectangle)
    return rectangles


def probe_item_identity(adapter, cell, probe_cache, text_cache=None):
    if cell in probe_cache:
        return probe_cache[cell]
    copied = adapter.copy_item_at(*cell)
    identity = normalize_item_identity(copied)
    if not identity:
        copied = adapter.copy_item_at(*cell)
        identity = normalize_item_identity(copied)
    probe_cache[cell] = identity
    if text_cache is not None and identity:
        text_cache[cell] = copied
    return identity


def _probe_rectangles_full(adapter, target, rectangles, identity, probe_cache, text_cache):
    # 按行主序扫描时 target 通常为左上角，优先检验已缓存格以快速剪枝不匹配矩形。
    rectangles.sort(key=lambda rect: (
        min(cell[1] for cell in rect) != target[1] or min(cell[0] for cell in rect) != target[0],
        min(cell[1] for cell in rect),
        min(cell[0] for cell in rect),
    ))
    matches = []
    for rectangle in rectangles:
        ordered_cells = sorted(
            rectangle,
            key=lambda cell: (
                0 if (cell in probe_cache and probe_cache[cell] != identity) else 1,
                0 if cell in probe_cache else 1,
                cell[1],
                cell[0],
            ),
        )
        if all(probe_item_identity(adapter, cell, probe_cache, text_cache) == identity for cell in ordered_cells):
            matches.append(rectangle)
    return matches[0] if len(matches) == 1 else set()


def _has_unresolved_left_or_top_neighbor(target, blocked_slots):
    column, row = target
    for neighbor in ((column - 1, row), (column, row - 1)):
        nx, ny = neighbor
        if 0 <= nx < GRID_COLUMNS and 0 <= ny < GRID_ROWS and neighbor not in blocked_slots:
            return True
    return False


def resolve_probed_footprint_slots(
    adapter, target, footprint, resolved_slots, probe_cache, copied_text,
    text_cache=None, excluded_slots=None, visual_empty_slots=None
):
    identity = normalize_item_identity(copied_text)
    if not identity:
        return set()
    probe_cache[target] = identity
    base_excluded = set(excluded_slots or ())
    visual_empty = set(visual_empty_slots or ()) - set(resolved_slots or ())
    visual_empty.discard(target)
    pruned_excluded = base_excluded | visual_empty
    pruned_rectangles = candidate_footprint_rectangles(target, footprint, resolved_slots, pruned_excluded)

    # 快路径：视觉高置信空格剪枝后仅剩以当前格为左上角的唯一矩形，且左/上邻格无未处理非空格时，
    # 多格物品仅额外核验右下角 1 格即可唯一锁定实心矩形；异常时回退完整消歧。
    if len(pruned_rectangles) == 1:
        candidate = pruned_rectangles[0]
        if len(candidate) == 1:
            return candidate
        min_x = min(cell[0] for cell in candidate)
        min_y = min(cell[1] for cell in candidate)
        max_x = max(cell[0] for cell in candidate)
        max_y = max(cell[1] for cell in candidate)
        blocked = set(resolved_slots or ()) | pruned_excluded
        has_cached_conflict = any(cell in probe_cache and probe_cache[cell] != identity for cell in candidate)
        if ((min_x, min_y) == target
                and not has_cached_conflict
                and not _has_unresolved_left_or_top_neighbor(target, blocked)):
            diagonal = (max_x, max_y)
            if probe_item_identity(adapter, diagonal, probe_cache, text_cache) == identity:
                return candidate

    if pruned_rectangles:
        resolved = _probe_rectangles_full(adapter, target, pruned_rectangles, identity, probe_cache, text_cache)
        if resolved:
            return resolved

    if visual_empty:
        fallback_rectangles = candidate_footprint_rectangles(target, footprint, resolved_slots, base_excluded)
        if len(fallback_rectangles) != len(pruned_rectangles):
            return _probe_rectangles_full(adapter, target, fallback_rectangles, identity, probe_cache, text_cache)
    return set()


def _decimal(value, reason_code):
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ItemSkip(reason_code)
    if not result.is_finite():
        raise ItemSkip(reason_code)
    return result


def _parse_withdraw_rule(raw_rule, ratio):
    if not isinstance(raw_rule, dict):
        raise ItemSkip("invalid_withdraw")
    withdraw_currency = raw_rule.get("currency") or "chaos"
    if withdraw_currency not in CURRENCY_NAME:
        raise ItemSkip("invalid_currency")
    threshold = _decimal(raw_rule.get("threshold"), "invalid_withdraw")
    if threshold <= 0:
        raise ItemSkip("invalid_withdraw")
    raw_item_types = raw_rule.get("itemTypes")
    withdraw_item_types = ()
    if raw_item_types is not None:
        if not isinstance(raw_item_types, list):
            raise ItemSkip("invalid_withdraw_item_types")
        deduped = []
        seen = set()
        for entry in raw_item_types:
            type_id = str(entry or "").strip()
            if not type_id:
                continue
            if type_id not in WITHDRAW_ITEM_TYPE_IDS:
                raise ItemSkip("invalid_withdraw_item_types")
            if type_id not in seen:
                seen.add(type_id)
                deduped.append(type_id)
        withdraw_item_types = tuple(deduped)
    return {
        "id": str(raw_rule.get("id") or ""),
        "thresholdChaos": threshold * (ratio if withdraw_currency == "divine" else Decimal(1)),
        "itemTypes": withdraw_item_types,
    }


def matches_any_withdraw_rule_type(item_category, withdraw_rules):
    if not withdraw_rules:
        return False
    return any(matches_withdraw_item_types(item_category, rule.get("itemTypes")) for rule in withdraw_rules)


def validate_pricing_config(config):
    ratio = _decimal(config.get("chaosPerDivine"), "invalid_ratio")
    if ratio <= 0:
        raise ItemSkip("invalid_ratio")

    raw_withdraw = config.get("autoWithdraw")
    withdraw_enabled = False
    withdraw_rules = []
    if isinstance(raw_withdraw, dict) and bool(raw_withdraw.get("enabled")):
        withdraw_enabled = True
        if "rules" in raw_withdraw:
            raw_rules = raw_withdraw.get("rules")
            if not isinstance(raw_rules, list) or not raw_rules:
                raise ItemSkip("invalid_withdraw")
            withdraw_rules = [_parse_withdraw_rule(rule, ratio) for rule in raw_rules]
        else:
            withdraw_rules = [_parse_withdraw_rule(raw_withdraw, ratio)]

    bands = config.get("bands")
    if bands is None:
        bands = []
    if not isinstance(bands, list):
        raise ItemSkip("invalid_bands")
    if not bands and not withdraw_enabled:
        raise ItemSkip("invalid_bands")

    version = config.get("version")
    is_v2 = (
        (isinstance(version, int) and version >= 2)
        or "maxPrice" in config
        or any(isinstance(band, dict) and "retainPercent" in band for band in bands)
    )

    normalized = []
    for index, band in enumerate(bands):
        if not isinstance(band, dict):
            raise ItemSkip("invalid_band")
        range_currency = band.get("rangeCurrency")
        output_currency = band.get("outputCurrency")
        if range_currency not in CURRENCY_NAME or output_currency not in CURRENCY_NAME:
            raise ItemSkip("invalid_currency")
        start = _decimal(band.get("start"), "invalid_band")
        if start <= 0:
            raise ItemSkip("invalid_band")

        if "retainPercent" in band and band.get("retainPercent") is not None:
            retain = _decimal(band.get("retainPercent"), "invalid_retain_percent")
            if retain <= 0 or retain >= 100:
                raise ItemSkip("invalid_retain_percent")
        else:
            discount = _decimal(band.get("discountPercent"), "invalid_discount")
            if discount <= 0 or discount >= 100:
                raise ItemSkip("invalid_discount")
            retain = Decimal(100) - discount

        factor = ratio if range_currency == "divine" else Decimal(1)
        entry = {
            "startChaos": start * factor,
            "endChaos": None,
            "retainPercent": retain,
            "outputCurrency": output_currency,
        }
        if not is_v2:
            end_value = band.get("end")
            end = None if end_value in (None, "") else _decimal(end_value, "invalid_band")
            if end is not None and end <= start:
                raise ItemSkip("invalid_band")
            if end is None and index != len(bands) - 1:
                raise ItemSkip("invalid_band")
            entry["endChaos"] = None if end is None else end * factor
        normalized.append(entry)

    ordered = sorted(normalized, key=lambda band: band["startChaos"])
    if is_v2:
        for previous, current in zip(ordered, ordered[1:]):
            if previous["startChaos"] == current["startChaos"]:
                raise ItemSkip("duplicate_band_start")
        max_price_chaos = None
        raw_max = config.get("maxPrice")
        if ordered and isinstance(raw_max, dict):
            max_value_raw = raw_max.get("value")
            if max_value_raw not in (None, ""):
                max_currency = raw_max.get("currency") or "divine"
                if max_currency not in CURRENCY_NAME:
                    raise ItemSkip("invalid_currency")
                max_value = _decimal(max_value_raw, "invalid_max_price")
                if max_value <= 0:
                    raise ItemSkip("invalid_max_price")
                max_price_chaos = max_value * (ratio if max_currency == "divine" else Decimal(1))
                if max_price_chaos <= ordered[-1]["startChaos"]:
                    raise ItemSkip("invalid_max_price")
        for index, current in enumerate(ordered):
            if index < len(ordered) - 1:
                current["endChaos"] = ordered[index + 1]["startChaos"]
            else:
                current["endChaos"] = max_price_chaos
    else:
        for previous, current in zip(ordered, ordered[1:]):
            if previous["endChaos"] is None or previous["endChaos"] > current["startChaos"]:
                raise ItemSkip("overlapping_bands")

    return {
        "ratio": ratio,
        "bands": ordered,
        "withdrawEnabled": withdraw_enabled,
        "withdrawRules": tuple(withdraw_rules),
    }


def build_price_plan(config, old_price, old_currency, parsed_config=None, item_category=""):
    if old_currency not in CURRENCY_NAME:
        raise ItemSkip("currency_unsupported")
    parsed = parsed_config if parsed_config is not None else validate_pricing_config(config)
    ratio = parsed["ratio"]
    bands = parsed["bands"]
    old_price = parse_positive_price(str(old_price))
    old_chaos = Decimal(old_price) * (ratio if old_currency == "divine" else Decimal(1))
    withdraw_rules = parsed.get("withdrawRules", ()) if parsed.get("withdrawEnabled") else ()
    if withdraw_rules:
        for rule in withdraw_rules:
            if (old_chaos <= rule["thresholdChaos"]
                    and matches_withdraw_item_types(item_category, rule.get("itemTypes"))):
                return {
                    "action": "withdraw",
                    "oldPrice": old_price,
                    "oldCurrency": old_currency,
                    "newPrice": None,
                    "newCurrency": "",
                }
        if not bands and not matches_any_withdraw_rule_type(item_category, withdraw_rules):
            raise ItemSkip("withdraw_type_unmatched")
    band = next((entry for entry in bands
                 if old_chaos >= entry["startChaos"]
                 and (entry["endChaos"] is None or old_chaos < entry["endChaos"])), None)
    if band is None:
        raise ItemSkip("no_matching_band")
    retained_chaos = old_chaos * band["retainPercent"] / Decimal(100)
    divisor = ratio if band["outputCurrency"] == "divine" else Decimal(1)
    new_price = int((retained_chaos / divisor).to_integral_value(rounding=ROUND_FLOOR))
    if new_price < 1:
        raise ItemSkip("result_below_one")
    new_chaos = Decimal(new_price) * divisor
    if new_chaos >= old_chaos:
        raise ItemSkip("not_lower")
    return {
        "action": "reprice",
        "oldPrice": old_price,
        "oldCurrency": old_currency,
        "newPrice": new_price,
        "newCurrency": band["outputCurrency"],
    }


def execute_price_transaction(adapter, plan):
    # read_full_price 已聚焦并全选；读取通货和计算计划不改变焦点。
    adapter.write_clipboard(str(plan["newPrice"]))
    adapter.hotkey("ctrl", "v")
    if plan["newCurrency"] != plan["oldCurrency"]:
        adapter.choose_currency(plan["newCurrency"])
    adapter.click_submit_once()
    return "repriced"


def safe_close_price_window(adapter):
    if not adapter.price_window_open():
        raise PageAbort("price_window_unknown")
    # 若单位下拉框仍展开，第一次 Escape 只会收起列表；在每次按键前后都重新
    # 确认价格窗口锚点，最多再执行一次确定性的取消，不点击推测坐标。
    for _attempt in range(2):
        adapter.press_escape()
        if not adapter.price_window_open():
            return True
    raise PageAbort("price_window_close_failed")


def game_window_titles():
    global _game_window_titles_cache, _game_window_titles_mtime_ns
    config_path = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")
    if not config_path:
        return GAME_WINDOW_TITLES
    try:
        mtime_ns = os.stat(config_path).st_mtime_ns
        if mtime_ns != _game_window_titles_mtime_ns:
            payload = json.loads(Path(config_path).read_text(encoding="utf-8"))
            values = payload.get("titles") if isinstance(payload, dict) else payload
            titles = tuple(str(value).strip() for value in values) if isinstance(values, list) else ()
            if not titles or any(not title for title in titles) or len({title.casefold() for title in titles}) != len(titles):
                raise ValueError("invalid game window titles")
            _game_window_titles_cache = titles
            _game_window_titles_mtime_ns = mtime_ns
        return _game_window_titles_cache
    except Exception:
        _game_window_titles_cache = GAME_WINDOW_TITLES
        _game_window_titles_mtime_ns = None
        return GAME_WINDOW_TITLES


def game_window_title_priority(title):
    raw = str(title or "").strip()
    if not raw or is_excluded_poe2_window_title(raw):
        return -1
    folded = raw.casefold()
    return next((priority for priority, expected in enumerate(game_window_titles())
                 if expected.casefold() in folded), -1)


def game_window_process_names():
    global _game_window_process_names_cache, _game_window_process_names_mtime_ns
    config_path = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")
    if not config_path:
        return GAME_WINDOW_PROCESS_NAMES
    try:
        mtime_ns = os.stat(config_path).st_mtime_ns
        if mtime_ns != _game_window_process_names_mtime_ns:
            payload = json.loads(Path(config_path).read_text(encoding="utf-8"))
            values = payload.get("processNames") if isinstance(payload, dict) else None
            process_names = tuple(str(value).strip().rsplit("\\", 1)[-1].rsplit("/", 1)[-1]
                                  for value in values) if isinstance(values, list) else ()
            if (not process_names or any(not name for name in process_names)
                    or len({name.casefold() for name in process_names}) != len(process_names)):
                raise ValueError("invalid game window process names")
            _game_window_process_names_cache = process_names
            _game_window_process_names_mtime_ns = mtime_ns
        return _game_window_process_names_cache
    except Exception:
        _game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
        _game_window_process_names_mtime_ns = None
        return GAME_WINDOW_PROCESS_NAMES


def window_process_name(hwnd):
    if sys.platform != "win32" or not hwnd:
        return ""
    try:
        user32 = ctypes.windll.user32
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.restype = wintypes.HANDLE
        handle = kernel32.OpenProcess(0x1000, False, pid.value)
        if not handle:
            return ""
        try:
            size = wintypes.DWORD(32768)
            buffer = ctypes.create_unicode_buffer(size.value)
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
            if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return buffer.value.rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold()
        finally:
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle(handle)
    except Exception:
        return ""
    return ""


def window_matches_game(hwnd):
    if game_window_title_priority(_window_title(hwnd)) < 0:
        return False
    allowed_processes = {name.casefold() for name in game_window_process_names()}
    proc = window_process_name(hwnd)
    return not is_excluded_poe2_process_name(proc) and proc in allowed_processes


def _window_title(hwnd):
    if sys.platform != "win32" or not hwnd:
        return ""
    try:
        user32 = ctypes.windll.user32
        length = user32.GetWindowTextLengthW(ctypes.c_void_p(hwnd))
        buffer = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(ctypes.c_void_p(hwnd), buffer, length + 1)
        return buffer.value
    except Exception:
        return ""


def is_game_foreground():
    if sys.platform != "win32":
        return False
    try:
        ctypes.windll.user32.GetForegroundWindow.restype = ctypes.c_void_p
        hwnd = ctypes.windll.user32.GetForegroundWindow()
        return window_matches_game(hwnd)
    except Exception:
        return False


VK_CONTROL = 0x11
VK_LCONTROL = 0xA2


def is_ctrl_pressed():
    if sys.platform != "win32":
        return True
    try:
        user32 = ctypes.windll.user32
        return bool((user32.GetAsyncKeyState(VK_CONTROL) & 0x8000)
                    or (user32.GetAsyncKeyState(VK_LCONTROL) & 0x8000))
    except Exception:
        return False


def require_game_foreground():
    if STOP_REQUESTED:
        raise PageAbort("stopped")
    if not is_game_foreground():
        raise PageAbort("game_not_foreground")


def _grid_region(grid):
    return {
        "left": int(round(float(grid["left"]))),
        "top": int(round(float(grid["top"]))),
        "width": int(round(float(grid["right"]) - float(grid["left"]))),
        "height": int(round(float(grid["bottom"]) - float(grid["top"]))),
    }


class GameAdapter:
    def __init__(self, config=None, shared_screen=None):
        import cv2
        import mss
        import numpy as np
        import pyperclip
        from pynput import keyboard, mouse
        from pynput.keyboard import Key
        from pynput.mouse import Button
        self.cv2 = cv2
        self.mss = mss
        self.np = np
        self.pyperclip = pyperclip
        self.Key = Key
        self.Button = Button
        self.keyboard = keyboard.Controller()
        self.mouse = mouse.Controller()
        self._screen = shared_screen
        self._owns_screen = shared_screen is None
        self._monitor_cache = None
        self._monitor_grid_key = None
        self.config = {}
        self.grid = None
        self._price_context = None
        self._price_window_open_observation = None
        self._price_layout = None
        self._price_open_started = None
        self._last_submit_title_region = None
        self._last_submit_title_frame = None
        self._expect_clipboard_copy = False
        self._high_confidence_empty_slots = set()
        self._force_native_ocr = False
        self._last_ocr_was_downscaled = False
        if config is not None:
            self.reset_run(config)

    def reset_run(self, config):
        """重置单轮运行状态；不跨轮保留价格、通货或窗口布局缓存。"""
        self.config = config
        self.grid = _grid_region(config["gridCalibration"])
        self._monitor_cache = None
        self._monitor_grid_key = None
        self._price_context = None
        self._price_window_open_observation = None
        self._price_layout = None
        self._price_open_started = None
        self._last_submit_title_region = None
        self._last_submit_title_frame = None
        self._expect_clipboard_copy = False
        self._high_confidence_empty_slots = set()
        self._force_native_ocr = False
        self._last_ocr_was_downscaled = False

    def close(self):
        screen = getattr(self, "_screen", None)
        if screen is not None and getattr(self, "_owns_screen", True):
            try:
                screen.close()
            except Exception:
                pass
            self._screen = None

    def _mss_screen(self):
        screen = getattr(self, "_screen", None)
        if screen is None:
            screen = self.mss.mss()
            self._screen = screen
            self._owns_screen = True
        return screen

    def language(self):
        return getattr(self, "config", {}).get("runtime_language") or DEFAULT_LANGUAGE

    def anchor(self, key):
        return self.language()["anchors"][key]

    def currency_aliases(self, code):
        return self.language()["currencies"][code]

    def trace_timing(self, stage, started, **metrics):
        if os.environ.get("FAUSTUS_TIMING") == "1" and started is not None:
            print("FAUSTUS_TIMING " + json.dumps({
                "stage": stage, "ms": round((time.perf_counter() - started) * 1000, 2),
                **metrics,
            }), file=sys.stderr, flush=True)

    def sleep(self, seconds=0.05):
        time.sleep(seconds)

    def _monitor(self):
        grid_key = (self.grid["left"], self.grid["top"], self.grid["width"], self.grid["height"])
        if getattr(self, "_monitor_cache", None) is not None and getattr(self, "_monitor_grid_key", None) == grid_key:
            return dict(self._monitor_cache)
        center_x = self.grid["left"] + self.grid["width"] / 2
        center_y = self.grid["top"] + self.grid["height"] / 2
        screen = self._mss_screen()
        selected = None
        for monitor in screen.monitors[1:]:
            if (monitor["left"] <= center_x < monitor["left"] + monitor["width"]
                    and monitor["top"] <= center_y < monitor["top"] + monitor["height"]):
                selected = dict(monitor)
                break
        if selected is None:
            selected = dict(screen.monitors[1])
        self._monitor_cache = dict(selected)
        self._monitor_grid_key = grid_key
        return selected

    def capture(self, region):
        pixels = self.np.asarray(self._mss_screen().grab(region))
        return self.cv2.cvtColor(pixels, self.cv2.COLOR_BGRA2BGR)

    def _frame_diff(self, before, after):
        if before is None or after is None or getattr(before, "shape", None) != getattr(after, "shape", None):
            return float("inf")
        return float(self.np.mean(self.np.abs(after.astype(self.np.int16) - before.astype(self.np.int16))))

    def _frame_changed(self, before, after, mean_threshold=4.5, high_diff_threshold=24, high_ratio_threshold=0.015):
        if before is None or after is None or getattr(before, "shape", None) != getattr(after, "shape", None):
            return True
        diff = self.np.abs(after.astype(self.np.int16) - before.astype(self.np.int16))
        if float(self.np.mean(diff)) >= mean_threshold:
            return True
        pixel_diff = self.np.max(diff, axis=2) if getattr(diff, "ndim", 0) == 3 else diff
        return float(self.np.mean(pixel_diff >= high_diff_threshold)) >= high_ratio_threshold

    def _ocr_downscale_factor(self, image):
        if getattr(self, "_force_native_ocr", False):
            return 1.0
        if not hasattr(image, "shape") or len(image.shape) < 2:
            return 1.0
        height, width = int(image.shape[0]), int(image.shape[1])
        max_dim = max(height, width)
        # 仅对大区域（如整弹窗/顶栏）按长边上限 960 下采样；局部小图保持原分辨率，避免通货图标与文字粘连。
        if max_dim > 960:
            scale = 960.0 / max_dim
            return scale if scale < 0.95 else 1.0
        return 1.0

    def _capture_ocr_native(self, region):
        previous = getattr(self, "_force_native_ocr", False)
        self._force_native_ocr = True
        try:
            return self.capture_ocr(region)
        finally:
            self._force_native_ocr = previous

    def capture_ocr(self, region):
        started = time.perf_counter()
        scale = 1.0
        self._last_ocr_was_downscaled = False
        try:
            image = self.capture(region)
            scale = self._ocr_downscale_factor(image)
            self._last_ocr_was_downscaled = scale < 0.999
            return ocr_image(image, (region["left"], region["top"]), scale=scale)
        finally:
            self.trace_timing("ocr", started, pixels=region["width"] * region["height"], scale=round(scale, 3))

    def page_candidates(self):
        height = self.grid["height"]
        top_extension = max(int(height * 0.30), int(220 * float(self.config["gridCalibration"]["scaleFactor"])))
        left = self.grid["left"]
        top = self.grid["top"] - top_extension
        right = left + self.grid["width"]
        bottom = self.grid["top"]
        try:
            monitor = self._monitor()
            monitor_left = int(monitor["left"])
            monitor_top = int(monitor["top"])
            monitor_right = monitor_left + int(monitor["width"])
            monitor_bottom = monitor_top + int(monitor["height"])
            left = max(monitor_left, left)
            top = max(monitor_top, top)
            right = min(monitor_right, right)
            bottom = min(monitor_bottom, bottom)
        except Exception:
            pass
        if right <= left or bottom <= top:
            raise PageAbort("grid_invalid")
        region = {
            "left": left,
            "top": top,
            "width": right - left,
            "height": bottom - top,
        }
        return self.capture_ocr(region)

    def validate_page(self):
        ok, reason = validate_page_anchors(self.page_candidates(), self.language())
        if not ok and getattr(self, "_last_ocr_was_downscaled", False):
            previous = getattr(self, "_force_native_ocr", False)
            self._force_native_ocr = True
            try:
                ok, reason = validate_page_anchors(self.page_candidates(), self.language())
            finally:
                self._force_native_ocr = previous
        if not ok:
            raise PageAbort(reason)

    def validate_grid_structure(self):
        image = self.capture(self.grid)
        gray = self.cv2.cvtColor(image, self.cv2.COLOR_BGR2GRAY)
        grad_x = self.np.mean(self.np.abs(self.np.diff(gray.astype(float), axis=1)), axis=0)
        grad_y = self.np.mean(self.np.abs(self.np.diff(gray.astype(float), axis=0)), axis=1)

        def matched(projection, length, count):
            cell = length / count
            baseline = float(self.np.median(projection))
            spread = float(self.np.std(projection))
            threshold = baseline + max(0.5, spread * 0.20)
            hits = 0
            for index in range(1, count):
                center = int(round(index * cell))
                radius = max(2, int(cell * 0.10))
                if float(self.np.max(projection[max(0, center - radius):min(len(projection), center + radius + 1)])) >= threshold:
                    hits += 1
            return hits >= count - 4

        if not matched(grad_x, self.grid["width"], GRID_COLUMNS) or not matched(grad_y, self.grid["height"], GRID_ROWS):
            raise PageAbort("grid_structure_invalid")

    def candidate_cells(self):
        """使用纯 NumPy 格子分类器过滤空格，返回非空格子坐标。"""
        try:
            classifier = load_occupancy_model(self.config)
        except Exception as exc:
            raise PageAbort("occupancy_model_validation_failed") from exc
        if classifier is None:
            raise PageAbort("occupancy_model_validation_failed")
        # 若开局时鼠标落在市集网格内，可能弹出物品提示层遮挡下方空格，先移出网格再拍整页分类图。
        try:
            mouse = getattr(self, "mouse", None)
            pos = getattr(mouse, "position", None)
            if (pos is not None and self.grid is not None
                    and self.grid["left"] - 8 <= pos[0] <= self.grid["left"] + self.grid["width"] + 8
                    and self.grid["top"] - 8 <= pos[1] <= self.grid["top"] + self.grid["height"] + 8):
                self.clear_grid_hover()
                self.sleep(0.05)
        except Exception:
            pass
        try:
            image = self.capture(self.grid)
        except Exception as exc:
            raise PageAbort("occupancy_grid_capture_failed") from exc
        try:
            from slot_highlight_classifier import classify_empty_slots
            probabilities, _empty_slots = classify_empty_slots(
                image,
                GRID_COLUMNS,
                GRID_ROWS,
                classifier,
                empty_threshold=EMPTY_SLOT_CONFIDENCE,
                order="row-major",
            )
        except Exception as exc:
            raise PageAbort("occupancy_model_inference_failed") from exc
        cells, skipped_empty = select_market_candidate_cells(probabilities)
        empty_index = OCCUPANCY_LABELS.index("empty")
        self._high_confidence_empty_slots = {
            (index % GRID_COLUMNS, index // GRID_COLUMNS)
            for index, values in enumerate(probabilities)
            if float(values[empty_index]) >= EMPTY_SLOT_CONFIDENCE
        }
        emit("scan-plan", total=len(cells), skippedEmpty=skipped_empty, modelReady=True)
        return cells

    def _popup_region(self):
        monitor = self._monitor()
        return {
            "left": monitor["left"] + int(monitor["width"] * 0.18),
            "top": monitor["top"] + int(monitor["height"] * 0.18),
            "width": int(monitor["width"] * 0.64),
            "height": int(monitor["height"] * 0.66),
        }

    def _price_context_from_candidates(self, candidates):
        title = _unique_exact(candidates, self.anchor("priceTitle"), "price_window_anchor_missing", 0.75)
        submit = _unique_exact(candidates, self.anchor("submit"), "submit_anchor_missing", 0.75)
        lang = self.language()
        decoration_rules = _language_decoration_rules(lang)
        currency_normalizer = lambda value: normalize_currency_text(value, decoration_rules=decoration_rules)
        all_currency_candidates = [candidate for candidate in candidates
                                   if currency_normalizer(candidate.get("text")) in currency_text_map(lang)]
        title_rect = _box_rect(title["box"])
        submit_rect = _box_rect(submit["box"])
        submit_h = max(1.0, submit_rect["bottom"] - submit_rect["top"])
        submit_cy = (submit_rect["top"] + submit_rect["bottom"]) / 2.0
        title_cx = (title_rect["left"] + title_rect["right"]) / 2.0
        submit_cx = (submit_rect["left"] + submit_rect["right"]) / 2.0
        dialog_left = title_cx - max(submit_cx - title_cx, submit_h * 4.0) * 1.55
        row_currency_candidates = []
        for candidate in all_currency_candidates:
            rect = _box_rect(candidate["box"])
            cy = (rect["top"] + rect["bottom"]) / 2.0
            cx = (rect["left"] + rect["right"]) / 2.0
            if (rect["top"] >= title_rect["bottom"]
                    and abs(cy - submit_cy) <= max(submit_h * 1.5, 24.0)
                    and dialog_left <= cx < submit_rect["left"]):
                row_currency_candidates.append(candidate)
        currency_candidates = row_currency_candidates or all_currency_candidates
        currency = select_unique_currency(currency_candidates, language=lang)
        currency_text = self.currency_aliases(currency)
        currency_candidate = _unique_exact(
            currency_candidates,
            currency_text,
            "currency_ocr_uncertain",
            normalizer=currency_normalizer,
        )
        context = {
            "candidates": candidates,
            "title": title,
            "currency": currency_candidate,
            "currencyCode": currency,
            "submit": submit,
        }
        return context

    def _bounded_region(self, rect, horizontal_padding, vertical_padding, bottom=None):
        popup = self._popup_region()
        popup_right = popup["left"] + popup["width"]
        popup_bottom = popup["top"] + popup["height"]
        left = max(popup["left"], int(rect["left"] - horizontal_padding))
        top = max(popup["top"], int(rect["top"] - vertical_padding))
        right = min(popup_right, int(rect["right"] + horizontal_padding))
        region_bottom = popup_bottom if bottom is None else min(popup_bottom, int(bottom))
        if right <= left or region_bottom <= top:
            raise ItemSkip("currency_ocr_uncertain")
        return {"left": left, "top": top, "width": right - left, "height": region_bottom - top}

    def _title_region(self, context):
        rect = _box_rect(context["title"]["box"])
        height = max(1, rect["bottom"] - rect["top"])
        return self._bounded_region(rect, height * 1.75, height * 0.80, rect["bottom"] + height * 0.80)

    def _currency_region(self, context):
        rect = _box_rect(context["currency"]["box"])
        height = max(1, rect["bottom"] - rect["top"])
        return self._bounded_region(rect, height * 1.75, height * 0.80, rect["bottom"] + height * 0.80)

    def _local_context_region(self, layout):
        title_rect = _box_rect(layout["title"]["box"])
        currency_rect = _box_rect(layout["currency"]["box"])
        pad_h = max(1, title_rect["bottom"] - title_rect["top"], currency_rect["bottom"] - currency_rect["top"])
        union_rect = {
            "left": min(title_rect["left"], currency_rect["left"]),
            "top": min(title_rect["top"], currency_rect["top"]),
            "right": max(title_rect["right"], currency_rect["right"]),
            "bottom": max(title_rect["bottom"], currency_rect["bottom"]),
        }
        return self._bounded_region(union_rect, pad_h * 1.50, pad_h * 0.80, union_rect["bottom"] + pad_h * 0.80)

    def _currency_dropdown_region(self, context):
        rect = _box_rect(context["currency"]["box"])
        width = max(1, rect["right"] - rect["left"])
        popup = self._popup_region()
        # 物品较高时下拉列表会向上展开，垂直方向覆盖整段弹窗高度，水平仍紧贴选择器列。
        return self._bounded_region(
            rect,
            width * 0.75,
            max(0, rect["top"] - popup["top"]),
            popup["top"] + popup["height"],
        )

    def _layout_anchor_matches(self, current, previous, currency=False):
        rect, old = _box_rect(current["box"]), _box_rect(previous["box"])
        height = max(1, old["bottom"] - old["top"])
        tolerance = max(2, height * 0.20)
        if currency:
            cy = (rect["top"] + rect["bottom"]) / 2.0
            old_cy = (old["top"] + old["bottom"]) / 2.0
            cur_height = max(1, rect["bottom"] - rect["top"])
            if abs(cy - old_cy) > max(3.0, height * 0.35):
                return False
            if abs(cur_height - height) > max(4.0, height * 0.55):
                return False
            # 左侧通货图标偶尔会与文字粘连导致 left 左偏，允许同宽水平误差或右缘稳定。
            return (abs(rect["left"] - old["left"]) <= max(tolerance, height * 1.6)
                    or abs(rect["right"] - old["right"]) <= max(tolerance, 4.0))
        return all(abs(rect[edge] - old[edge]) <= tolerance for edge in ("left", "top", "right", "bottom"))

    def _local_price_context(self, layout):
        region = self._local_context_region(layout)
        popup = self._popup_region()
        if region["width"] * region["height"] >= popup["width"] * popup["height"] * 0.35:
            raise ItemSkip("price_window_layout_changed")
        candidates = self.capture_ocr(region)
        title = _unique_exact(candidates, self.anchor("priceTitle"), "price_window_anchor_missing", 0.75)
        if not self._layout_anchor_matches(title, layout["title"]):
            raise ItemSkip("price_window_layout_changed")
        lang = self.language()
        decoration_rules = _language_decoration_rules(lang)
        currency_normalizer = lambda value: normalize_currency_text(value, decoration_rules=decoration_rules)
        currency_candidates = [candidate for candidate in candidates
                               if currency_normalizer(candidate.get("text")) in currency_text_map(lang)]
        currency = select_unique_currency(currency_candidates, language=lang)
        candidate = _unique_exact(
            currency_candidates,
            self.currency_aliases(currency),
            "currency_ocr_uncertain",
            normalizer=currency_normalizer,
        )
        if not self._layout_anchor_matches(candidate, layout["currency"], currency=True):
            raise ItemSkip("price_window_layout_changed")
        return {"title": title, "currency": candidate, "currencyCode": currency,
                "submit": layout["submit"], "candidates": [title, candidate, layout["submit"]]}

    def price_context(self):
        if self._price_context is not None:
            return self._price_context
        started = time.perf_counter()
        popup = self._popup_region()
        context = None
        recognition_path = "local"
        layout = self._price_layout
        if layout is not None and layout["popup"] == popup:
            try:
                context = self._local_price_context(layout)
            except ItemSkip:
                self._price_layout = None
        if context is None:
            recognition_path = "full"
            self._price_layout = None
            candidates = self.capture_ocr(popup)
            try:
                context = self._price_context_from_candidates(candidates)
            except ItemSkip:
                if not getattr(self, "_last_ocr_was_downscaled", False):
                    raise
                candidates = self._capture_ocr_native(popup)
                context = self._price_context_from_candidates(candidates)
            # 独立拷贝几何，不把当前通货代码或物品状态带到下一件。
            self._price_layout = {key: {"box": [list(point) for point in context[key]["box"]]}
                                  for key in ("title", "currency", "submit")}
            self._price_layout["submit"].update(text=context["submit"]["text"], score=context["submit"]["score"])
            self._price_layout["popup"] = dict(popup)
        self._price_context = context
        self._price_window_open_observation = True
        self.trace_timing("price_context", started, recognition=recognition_path)
        return context

    def price_window_open(self):
        if self._price_window_open_observation is not None:
            return self._price_window_open_observation
        popup = self._popup_region()
        candidates = self.capture_ocr(popup)
        try:
            _unique_exact(candidates, self.anchor("priceTitle"), "price_window_anchor_missing", 0.75)
            is_open = True
        except ItemSkip:
            if getattr(self, "_last_ocr_was_downscaled", False):
                candidates = self._capture_ocr_native(popup)
                try:
                    _unique_exact(candidates, self.anchor("priceTitle"), "price_window_anchor_missing", 0.75)
                    is_open = True
                except ItemSkip:
                    is_open = False
            else:
                is_open = False
        self._price_window_open_observation = is_open
        if not is_open:
            self._price_context = None
        else:
            try:
                self._price_context = self._price_context_from_candidates(candidates)
            except ItemSkip:
                self._price_context = None
        return is_open

    def _input_point(self, context):
        currency_rect = _box_rect(context["currency"]["box"])
        submit_rect = _box_rect(context["submit"]["box"]) if context.get("submit") else None
        title_rect = _box_rect(context["title"]["box"]) if context.get("title") else None
        ref_height = max(
            1.0,
            (submit_rect["bottom"] - submit_rect["top"]) if submit_rect else (currency_rect["bottom"] - currency_rect["top"]),
        )
        center_y = (
            (submit_rect["top"] + submit_rect["bottom"]) / 2.0
            if submit_rect
            else (currency_rect["top"] + currency_rect["bottom"]) / 2.0
        )
        # 优先使用“设置物品价格”居中标题与“上架物品”右侧按钮的刚性对称几何，彻底免疫通货图标粘连导致的框体偏移。
        if title_rect and submit_rect:
            title_cx = (title_rect["left"] + title_rect["right"]) / 2.0
            submit_cx = (submit_rect["left"] + submit_rect["right"]) / 2.0
            currency_cx = (currency_rect["left"] + currency_rect["right"]) / 2.0
            if title_cx < submit_cx and currency_cx < submit_cx:
                sym_x = title_cx - (submit_cx - title_cx) * 1.25
                gap_to_currency = currency_rect["left"] - sym_x
                if ref_height * 0.45 <= gap_to_currency <= ref_height * 4.5:
                    return (int(round(sym_x)), int(round(center_y)))
        return (int(round(currency_rect["left"] - ref_height * 2.15)), int(round(center_y)))

    def move(self, point):
        require_game_foreground()
        target = (int(round(point[0])), int(round(point[1])))
        try:
            current = self.mouse.position
            if abs(int(current[0]) - target[0]) <= 2 and abs(int(current[1]) - target[1]) <= 2:
                return
        except Exception:
            pass
        if sys.platform == "win32":
            if not ctypes.windll.user32.SetCursorPos(target[0], target[1]):
                raise PageAbort("input_privilege_mismatch")
            try:
                # 补发零位移 MOUSEEVENTF_MOVE，促使 PoE DirectX UI 立即刷新按钮悬停命中。
                ctypes.windll.user32.mouse_event(0x0001, 0, 0, 0, 0)
            except Exception:
                pass
        else:
            self.mouse.position = target
        self.sleep(0.03)
        actual = self.mouse.position
        if abs(int(actual[0]) - target[0]) > 3 or abs(int(actual[1]) - target[1]) > 3:
            self.sleep(0.03)
            actual = self.mouse.position
            if abs(int(actual[0]) - target[0]) > 3 or abs(int(actual[1]) - target[1]) > 3:
                raise PageAbort("input_privilege_mismatch")

    def click(self, point, button=None, count=1):
        require_game_foreground()
        self.move(point)
        resolved_button = button or self.Button.left
        if resolved_button == self.Button.right:
            self._price_open_started = time.perf_counter()
        if hasattr(self.mouse, "press") and hasattr(self.mouse, "release"):
            for index in range(max(1, int(count))):
                if index > 0:
                    self.sleep(INPUT_DOUBLE_CLICK_GAP_SECONDS)
                self.mouse.press(resolved_button)
                try:
                    self.sleep(INPUT_CLICK_HOLD_SECONDS)
                finally:
                    self.mouse.release(resolved_button)
        else:
            self.mouse.click(resolved_button, count)
        self.sleep(0.04)

    def double_click_price(self):
        if hasattr(self, "pyperclip"):
            try:
                self.pyperclip.copy("")
            except Exception:
                pass
        self.click(self._input_point(self.price_context()), self.Button.left, 2)

    def hotkey(self, *keys):
        require_game_foreground()
        mapping = {"ctrl": self.Key.ctrl, "shift": self.Key.shift, "alt": self.Key.alt}
        resolved = [mapping.get(key, key) for key in keys]
        pressed = []
        try:
            for key in resolved:
                self.keyboard.press(key)
                pressed.append(key)
            self.sleep(INPUT_KEY_HOLD_SECONDS)
        finally:
            for key in reversed(pressed):
                try:
                    self.keyboard.release(key)
                except Exception:
                    pass
        if keys == ("ctrl", "c"):
            self._expect_clipboard_copy = True
            self.sleep(INPUT_CLIPBOARD_SETTLE_SECONDS)
        else:
            self.sleep(0.03)
        if keys == ("ctrl", "v"):
            self.trace_timing("right_click_to_price_written", self._price_open_started)

    def _wait_clipboard(self, timeout=0.14, interval=0.025):
        deadline = time.perf_counter() + timeout
        max_polls = max(1, int(timeout / interval) + 1)
        for _ in range(max_polls):
            require_game_foreground()
            value = str(self.pyperclip.paste() or "").strip()
            if value:
                return value
            if time.perf_counter() >= deadline:
                break
            self.sleep(interval)
        return str(self.pyperclip.paste() or "").strip()

    def read_clipboard(self):
        if getattr(self, "_expect_clipboard_copy", False):
            self._expect_clipboard_copy = False
            return self._wait_clipboard(timeout=0.14, interval=0.025)
        return str(self.pyperclip.paste() or "").strip()

    def clear_clipboard(self):
        self.pyperclip.copy("")
        self.sleep(INPUT_CLIPBOARD_SETTLE_SECONDS)

    def write_clipboard(self, value):
        self.pyperclip.copy(str(value))
        self.sleep(INPUT_CLIPBOARD_SETTLE_SECONDS)

    def recognize_current_currency(self, force_refresh=False):
        context = self.price_context()
        if force_refresh or not context.get("currencyCode"):
            lang = self.language()
            decoration_rules = _language_decoration_rules(lang)
            currency_normalizer = lambda value: normalize_currency_text(value, decoration_rules=decoration_rules)
            candidates = self.capture_ocr(self._currency_region(context))
            currency = select_unique_currency(candidates, language=lang)
            currency_text = self.currency_aliases(currency)
            currency_candidate = _unique_exact(
                candidates,
                currency_text,
                "currency_ocr_uncertain",
                normalizer=currency_normalizer,
            )
            context = {**context, "currency": currency_candidate, "currencyCode": currency}
            self._price_context = context
            self._price_window_open_observation = True
        return context["currencyCode"]

    def _match_dropdown_options(self, candidates, selector_rect, expected, decoration_rules=None):
        selector_width = max(1.0, selector_rect["right"] - selector_rect["left"])
        selector_height = max(1.0, selector_rect["bottom"] - selector_rect["top"])
        selector_cy = (selector_rect["top"] + selector_rect["bottom"]) / 2.0
        dropdown = []
        for candidate in candidates:
            if (normalize_currency_text(candidate.get("text"), decoration_rules=decoration_rules) not in expected
                    or float(candidate.get("score", 0)) < MIN_OCR_SCORE):
                continue
            rect = _box_rect(candidate["box"])
            cy = (rect["top"] + rect["bottom"]) / 2.0
            # 排除选择器本体，同时支持向下展开与（高物品时）向上展开的下拉列表。
            outside_selector = (rect["top"] >= selector_rect["bottom"] - 2.0
                                or rect["bottom"] <= selector_rect["top"] + 2.0)
            if not outside_selector or abs(cy - selector_cy) < selector_height * 0.75:
                continue
            if (rect["left"] >= selector_rect["left"] - selector_width * 0.85
                    and rect["left"] < selector_rect["right"] + selector_width):
                dropdown.append(candidate)
        return dropdown

    def choose_currency(self, currency):
        if currency not in CURRENCY_NAME:
            raise ItemSkip("currency_unsupported")
        context = self.price_context()
        selector_rect = _box_rect(context["currency"]["box"])
        self.click(_box_center(context["currency"]["box"]))
        dropdown_region = self._currency_dropdown_region(context)
        candidates = self.capture_ocr(dropdown_region)
        decoration_rules = _language_decoration_rules(self.language())
        expected = {normalize_currency_text(value, decoration_rules=decoration_rules) for value in self.currency_aliases(currency)}
        dropdown = self._match_dropdown_options(candidates, selector_rect, expected, decoration_rules=decoration_rules)
        if len(dropdown) != 1 and getattr(self, "_last_ocr_was_downscaled", False):
            candidates = self._capture_ocr_native(dropdown_region)
            dropdown = self._match_dropdown_options(candidates, selector_rect, expected, decoration_rules=decoration_rules)
        if len(dropdown) != 1:
            raise ItemSkip("currency_option_uncertain")
        self.click(_box_center(dropdown[0]["box"]))
        context["currencyCode"] = None
        self._price_window_open_observation = True

    def click_submit_once(self):
        context = self.price_context()
        title_region = None
        title_frame = None
        try:
            title_region = self._title_region(context)
            if hasattr(self, "capture") and hasattr(self, "np") and hasattr(self, "cv2") and hasattr(self, "mss"):
                title_frame = self.capture(title_region)
        except Exception:
            title_frame = None
        self._last_submit_title_region = title_region
        self._last_submit_title_frame = title_frame
        self.click(_box_center(context["submit"]["box"]))
        self.sleep(0.03)
        self._price_context = None
        self._price_window_open_observation = None

    def press_escape(self):
        require_game_foreground()
        self.keyboard.press(self.Key.esc)
        try:
            self.sleep(INPUT_KEY_HOLD_SECONDS)
        finally:
            self.keyboard.release(self.Key.esc)
        self.sleep(0.12)
        self._price_context = None
        self._price_window_open_observation = None
        self._last_submit_title_region = None
        self._last_submit_title_frame = None

    def grid_center(self, column, row):
        return (
            self.grid["left"] + (column + 0.5) * self.grid["width"] / GRID_COLUMNS,
            self.grid["top"] + (row + 0.5) * self.grid["height"] / GRID_ROWS,
        )

    def clear_grid_hover(self):
        """将鼠标移出市集网格，避免物品提示层干扰后续页面与网格复检。"""
        monitor = self._monitor()
        margin = max(8, int(round(min(
            self.grid["width"] / GRID_COLUMNS,
            self.grid["height"] / GRID_ROWS,
        ) * 0.35)))
        center_x = self.grid["left"] + self.grid["width"] / 2
        center_y = self.grid["top"] + self.grid["height"] / 2
        candidates = (
            (self.grid["left"] - margin, center_y),
            (self.grid["left"] + self.grid["width"] + margin, center_y),
            (center_x, self.grid["top"] - margin),
            (center_x, self.grid["top"] + self.grid["height"] + margin),
            (self.grid["left"] - margin, self.grid["top"] - margin),
            (self.grid["left"] + self.grid["width"] + margin, self.grid["top"] - margin),
            (self.grid["left"] - margin, self.grid["top"] + self.grid["height"] + margin),
            (self.grid["left"] + self.grid["width"] + margin,
             self.grid["top"] + self.grid["height"] + margin),
        )
        monitor_right = monitor["left"] + monitor["width"]
        monitor_bottom = monitor["top"] + monitor["height"]
        point = next((candidate for candidate in candidates
                      if monitor["left"] <= candidate[0] < monitor_right
                      and monitor["top"] <= candidate[1] < monitor_bottom), None)
        if point is None:
            raise PageAbort("grid_invalid")
        self.move(point)

    def ctrl_left_click(self, point):
        require_game_foreground()
        self.move(point)
        # 重试时 move 可能因光标已在原地直接返回，留足单帧缓冲让前序按键释放落稳。
        self.sleep(0.030)
        require_game_foreground()
        ctrl_key = getattr(self.Key, "ctrl_l", self.Key.ctrl)
        ctrl_pressed = False
        button_pressed = False
        try:
            self.keyboard.press(ctrl_key)
            ctrl_pressed = True
            self.sleep(0.045)
            if not is_ctrl_pressed():
                raise PageAbort("input_privilege_mismatch")
            require_game_foreground()
            if not is_ctrl_pressed():
                raise PageAbort("input_privilege_mismatch")
            if hasattr(self.mouse, "press") and hasattr(self.mouse, "release"):
                self.mouse.press(self.Button.left)
                button_pressed = True
                self.sleep(INPUT_CLICK_HOLD_SECONDS)
                self.mouse.release(self.Button.left)
                button_pressed = False
            else:
                self.mouse.click(self.Button.left, 1)
            self.sleep(0.04)
        finally:
            if button_pressed:
                try:
                    self.mouse.release(self.Button.left)
                except Exception:
                    pass
            if ctrl_pressed:
                try:
                    self.keyboard.release(ctrl_key)
                except Exception:
                    pass
        self.sleep(0.04)

    def withdraw_item_at(self, column, row, original_identity="", max_attempts=3):
        point = self.grid_center(column, row)
        expected_identity = normalize_item_identity(original_identity)
        for _attempt in range(max(1, int(max_attempts))):
            self.ctrl_left_click(point)
            self.sleep(0.14)
            current_identity = normalize_item_identity(self.copy_item_at(column, row))
            if not current_identity:
                return True
            if expected_identity and current_identity != expected_identity:
                return True
        return False

    def copy_item_at_point(self, point):
        self.move(point)
        self.sleep(BATCH_LIST_HOVER_SETTLE_SECONDS)
        try:
            self.pyperclip.copy("")
        except Exception as exc:
            raise PageAbort("item_clipboard_invalid") from exc
        require_game_foreground()
        ctrl_key = getattr(self.Key, "ctrl_l", self.Key.ctrl)
        ctrl_pressed = False
        c_pressed = False
        try:
            self.keyboard.press(ctrl_key)
            ctrl_pressed = True
            self.sleep(INPUT_KEY_HOLD_SECONDS)
            self.keyboard.press("c")
            c_pressed = True
            self.sleep(INPUT_KEY_HOLD_SECONDS)
            self.keyboard.release("c")
            c_pressed = False
            self.sleep(INPUT_KEY_HOLD_SECONDS)
            self.keyboard.release(ctrl_key)
            ctrl_pressed = False
            self.sleep(INPUT_CLIPBOARD_SETTLE_SECONDS)
        finally:
            if c_pressed:
                try:
                    self.keyboard.release("c")
                except Exception:
                    pass
            if ctrl_pressed:
                try:
                    self.keyboard.release(ctrl_key)
                except Exception:
                    pass
        return self._wait_clipboard(timeout=0.14, interval=0.025)

    def copy_item_at(self, column, row):
        return self.copy_item_at_point(self.grid_center(column, row))

    def inventory_slot_center(self, column, row):
        inventory = (self.config or {}).get("inventory") or {}
        region = inventory.get("region")
        if isinstance(region, dict):
            try:
                left = float(region["left"])
                top = float(region["top"])
                right = float(region["right"])
                bottom = float(region["bottom"])
                if right > left and bottom > top:
                    return (
                        left + (int(column) + 0.5) * (right - left) / 12.0,
                        top + (int(row) + 0.5) * (bottom - top) / 5.0,
                    )
            except (KeyError, TypeError, ValueError):
                pass
        start_pos = inventory.get("startPos") or {}
        slot_size = inventory.get("slotSize") or {}
        try:
            start_x = float(start_pos["x"])
            start_y = float(start_pos["y"])
            slot_w = float(slot_size["w"])
            slot_h = float(slot_size["h"])
            if slot_w > 0 and slot_h > 0:
                return (
                    start_x + int(column) * slot_w,
                    start_y + int(row) * slot_h,
                )
        except (KeyError, TypeError, ValueError):
            pass
        return None

    def resolve_listing_point(self, entry):
        slot = entry.get("slot") if isinstance(entry, dict) else None
        if not isinstance(slot, dict):
            raise ItemSkip("slot_empty")
        col = slot.get("column", slot.get("x"))
        row = slot.get("row", slot.get("y"))
        if col is not None and row is not None:
            computed = self.inventory_slot_center(int(col), int(row))
            if computed is not None:
                return computed
        screen_x = slot.get("x")
        screen_y = slot.get("y")
        if screen_x is not None and screen_y is not None:
            return (float(screen_x), float(screen_y))
        raise ItemSkip("slot_empty")

    def ctrl_left_click_for_listing(self, point):
        require_game_foreground()
        self.move(point)
        # 严格留足单帧渲染余量（>= 30ms），避免游戏未刷新悬停格而误点人物走位。
        self.sleep(BATCH_LIST_HOVER_SETTLE_SECONDS)
        require_game_foreground()
        ctrl_key = getattr(self.Key, "ctrl_l", self.Key.ctrl)
        ctrl_pressed = False
        button_pressed = False
        try:
            self.keyboard.press(ctrl_key)
            ctrl_pressed = True
            self.sleep(BATCH_LIST_CTRL_HOLD_SECONDS)
            if not is_ctrl_pressed():
                raise PageAbort("input_privilege_mismatch")
            require_game_foreground()
            if hasattr(self.mouse, "press") and hasattr(self.mouse, "release"):
                self.mouse.press(self.Button.left)
                button_pressed = True
                self.sleep(BATCH_LIST_CLICK_HOLD_SECONDS)
                self.mouse.release(self.Button.left)
                button_pressed = False
            else:
                self.mouse.click(self.Button.left, 1)
            self.sleep(BATCH_LIST_POST_CLICK_SETTLE_SECONDS)
        finally:
            if button_pressed:
                try:
                    self.mouse.release(self.Button.left)
                except Exception:
                    pass
            if ctrl_pressed:
                try:
                    self.keyboard.release(ctrl_key)
                except Exception:
                    pass
        self.sleep(BATCH_LIST_POST_CLICK_SETTLE_SECONDS)

    def _detect_listing_warning_kind(self, candidates):
        for candidate in candidates or ():
            if float(candidate.get("score", 0)) < 0.70:
                continue
            text = normalize_text(candidate.get("text"))
            if any(word in text for word in SHOP_FULL_WARNING_WORDS):
                return "shop_full"
            if any(word in text for word in UNTRADEABLE_WARNING_WORDS):
                return "item_untradeable"
        return ""

    def wait_for_listing_price_window(self, timeout=BATCH_LIST_POPUP_TIMEOUT_SECONDS):
        """等待 Ctrl+左键送入商人商店后弹出「设置物品价格 / Set Item Price」窗口。

        一旦通过 priceTitle 确认价格弹窗已经弹出，但后续币种或上架按钮识别抛出 ItemSkip
        （例如弹窗默认记住的是崇高石/点金石等非 C/D 币种），绝不吞掉异常当超时返回，
        而是标记弹窗已打开并立即上抛 ItemSkip，由外层安全 Esc 关窗后再跳过当前物品。
        """
        self._price_context = None
        self._price_window_open_observation = None
        deadline = time.perf_counter() + max(0.2, float(timeout))
        last_warning = ""
        open_skip_exc = None
        open_skip_attempts = 0
        popup = self._popup_region()
        while True:
            require_game_foreground()
            try:
                self.price_context()
                return True, "opened"
            except ItemSkip as exc:
                self._price_context = None
                if exc.reason_code != "price_window_anchor_missing":
                    self._price_window_open_observation = True
                    open_skip_exc = exc
                    open_skip_attempts += 1
                    if open_skip_attempts >= 2 or time.perf_counter() >= deadline:
                        raise
                else:
                    self._price_window_open_observation = None
            if time.perf_counter() >= deadline:
                break
            self.sleep(BATCH_LIST_POPUP_POLL_INTERVAL_SECONDS)
        if open_skip_exc is not None:
            self._price_window_open_observation = True
            raise open_skip_exc
        # 超时后做一次整区 OCR 探测是否出现满页/不可交易游戏提示，或弹窗已打开但识别失败
        try:
            candidates = self.capture_ocr(popup)
            if self._title_present(candidates):
                self._price_window_open_observation = True
                raise ItemSkip("currency_ocr_uncertain")
            last_warning = self._detect_listing_warning_kind(candidates)
        except ItemSkip:
            raise
        except Exception:
            last_warning = ""
        return False, (last_warning or "timeout")

    def apply_listing_price_and_submit(self, target_price, target_currency):
        price_int = parse_positive_price(str(target_price))
        if target_currency not in CURRENCY_NAME:
            raise ItemSkip("currency_unsupported")
        self.double_click_price()
        self.hotkey("ctrl", "a")
        self.write_clipboard(str(price_int))
        self.hotkey("ctrl", "v")
        # 严格执行剪贴板清空 + 全选复制回读校验，确认输入框中的数字精确等于目标整数价才允许提交。
        if hasattr(self, "clear_clipboard"):
            self.clear_clipboard()
        elif hasattr(self, "pyperclip"):
            try:
                self.pyperclip.copy("")
            except Exception:
                pass
            self.sleep(INPUT_CLIPBOARD_SETTLE_SECONDS)
        self.hotkey("ctrl", "a")
        self.hotkey("ctrl", "c")
        verified_price = parse_positive_price(self.read_clipboard())
        if verified_price != price_int:
            raise ItemSkip("price_verify_mismatch")
        current_currency = self.recognize_current_currency()
        if current_currency != target_currency:
            self.choose_currency(target_currency)
        self.click_submit_once()
        result = self.submission_result()
        if result != "repriced":
            if self.price_window_open():
                safe_close_price_window(self)
            return result
        return "item_listed"

    def _popup_probe_region(self):
        popup = self._popup_region()
        return {
            "left": popup["left"] + int(popup["width"] * 0.25),
            "top": popup["top"] + int(popup["height"] * 0.25),
            "width": max(1, int(popup["width"] * 0.50)),
            "height": max(1, int(popup["height"] * 0.45)),
        }

    def open_price_at(self, column, row):
        self._price_context = None
        self._price_window_open_observation = None
        before_frame = None
        probe_region = None
        layout = getattr(self, "_price_layout", None)
        can_capture = hasattr(self, "capture") and hasattr(self, "np") and hasattr(self, "cv2") and hasattr(self, "mss")
        if can_capture:
            try:
                probe_region = self._title_region(layout) if layout is not None else self._popup_probe_region()
                before_frame = self.capture(probe_region)
            except Exception:
                before_frame = None
        self.click(self.grid_center(column, row), self.Button.right)
        if before_frame is not None and probe_region is not None:
            wait_limit = 0.18 if layout is not None else 0.12
            deadline = time.perf_counter() + wait_limit
            for _ in range(13):
                try:
                    if self._frame_changed(before_frame, self.capture(probe_region)):
                        self.sleep(0.01)
                        break
                except Exception:
                    break
                if time.perf_counter() >= deadline:
                    break
                self.sleep(0.015)
        else:
            self.sleep(0.08)
        self.price_context()

    def _title_present(self, candidates):
        try:
            _unique_exact(candidates, self.anchor("priceTitle"), "price_window_anchor_missing", 0.75)
            return True
        except ItemSkip:
            return False

    def submission_result(self):
        started = time.perf_counter()
        title_region = getattr(self, "_last_submit_title_region", None)
        before_frame = getattr(self, "_last_submit_title_frame", None)
        self._last_submit_title_region = None
        self._last_submit_title_frame = None
        can_capture = hasattr(self, "capture") and hasattr(self, "np") and hasattr(self, "cv2") and hasattr(self, "mss")

        if title_region is not None:
            if before_frame is not None and can_capture:
                deadline = started + 0.45
                last_ocr_at = -1.0
                for step in range(18):
                    elapsed = time.perf_counter() - started
                    changed = True
                    try:
                        changed = self._frame_changed(before_frame, self.capture(title_region))
                    except Exception:
                        pass
                    should_ocr = changed or (elapsed >= 0.10 and (last_ocr_at < 0 or elapsed - last_ocr_at >= 0.08)) or step == 17
                    if should_ocr:
                        last_ocr_at = elapsed
                        if not self._title_present(self.capture_ocr(title_region)):
                            self._price_window_open_observation = False
                            self._price_context = None
                            self.trace_timing("submission_ocr", started, path="fast_close")
                            self.trace_timing("open_to_submission_result", self._price_open_started, path="fast_close")
                            return "repriced"
                    if time.perf_counter() >= deadline:
                        break
                    self.sleep(0.025)
            else:
                if not self._title_present(self.capture_ocr(title_region)):
                    self._price_window_open_observation = False
                    self._price_context = None
                    self.trace_timing("submission_ocr", started, path="fast_close")
                    self.trace_timing("open_to_submission_result", self._price_open_started, path="fast_close")
                    return "repriced"

        popup_region = self._popup_region()
        candidates = self.capture_ocr(popup_region)
        warning_words = ("冷却", "频繁", "警告", "错误", "无法", "冷卻", "頻繁", "錯誤", "無法",
                         "cooldown", "toooften", "warning", "error", "cannot", "unable", "ratelimit")
        has_warning = any(any(word in normalize_text(candidate.get("text")) for word in warning_words)
                          and float(candidate.get("score", 0)) >= 0.70 for candidate in candidates)
        window_open = self._title_present(candidates)
        if not has_warning and not window_open and getattr(self, "_last_ocr_was_downscaled", False):
            candidates = self._capture_ocr_native(popup_region)
            has_warning = any(any(word in normalize_text(candidate.get("text")) for word in warning_words)
                              and float(candidate.get("score", 0)) >= 0.70 for candidate in candidates)
            window_open = self._title_present(candidates)
        self.trace_timing("submission_ocr", started, path="full_fallback")
        self.trace_timing("open_to_submission_result", self._price_open_started, path="full_fallback")
        self._price_window_open_observation = window_open
        self._price_context = None
        if window_open:
            try:
                self._price_context = self._price_context_from_candidates(candidates)
            except ItemSkip:
                pass
        if has_warning:
            return "submit_warning"
        if window_open:
            return "submit_abnormal"
        return "repriced"

    def release_inputs(self):
        for key in (self.Key.ctrl, self.Key.ctrl_l, self.Key.ctrl_r,
                    self.Key.shift, self.Key.shift_l, self.Key.shift_r,
                    self.Key.alt, self.Key.alt_l, self.Key.alt_r):
            try:
                self.keyboard.release(key)
            except Exception:
                pass
        for button in (self.Button.left, self.Button.right, self.Button.middle):
            try:
                self.mouse.release(button)
            except Exception:
                pass


def perform_readonly_preflight(config, adapter):
    ok, reason = validate_grid_calibration(config.get("gridCalibration"))
    if not ok:
        raise PageAbort(reason)
    require_game_foreground()
    adapter.validate_page()
    adapter.validate_grid_structure()


def _item_event(item_name, grid, reason_code, plan=None, old_price=None, old_currency=""):
    plan = plan or {}
    emit(
        "item",
        itemName=item_name[:60],
        grid=grid,
        oldPrice=old_price,
        oldCurrency=old_currency if old_currency in CURRENCY_NAME else "",
        newPrice=plan.get("newPrice"),
        newCurrency=plan.get("newCurrency", "") if plan.get("newCurrency") in CURRENCY_NAME else "",
        reasonCode=reason_code,
    )


def trace_run_timing(stage, started, **metrics):
    if os.environ.get("FAUSTUS_TIMING") == "1" and started is not None:
        print("FAUSTUS_TIMING " + json.dumps({
            "stage": stage, "ms": round((time.perf_counter() - started) * 1000, 2),
            **metrics,
        }), file=sys.stderr, flush=True)


def run_repricing(config, adapter, preflight_done=False):
    parsed_config = validate_pricing_config(config)
    emit("stage", stage="scanning")
    scan_started = time.perf_counter()
    cells = (adapter.candidate_cells() if hasattr(adapter, "candidate_cells")
             else [(column, row) for row in range(GRID_ROWS) for column in range(GRID_COLUMNS)])
    cells = sorted(cells, key=lambda cell: (cell[1], cell[0]))
    trace_run_timing("occupancy_scan", scan_started)
    resolved_slots = set()
    attempted_slots = set()
    empty_slots = set()
    visual_empty_slots = set(getattr(adapter, "_high_confidence_empty_slots", ()) or ())
    probe_cache = {}
    text_cache = {}
    failed_withdraw_footprints = set()
    previous_submit_started = None
    item_footprints = config.get("item_footprints", {})
    total = len(cells)
    processed = 0
    checked_items = 0
    initial_recheck_needed = not preflight_done
    for column, row in cells:
        candidate_key = (column, row)
        already_handled = candidate_key in resolved_slots or candidate_key in attempted_slots
        if not already_handled and (initial_recheck_needed or (checked_items > 0 and checked_items % GRID_COLUMNS == 0)):
            initial_recheck_needed = False
            emit("stage", stage="preflight")
            started = time.perf_counter()
            require_game_foreground()
            adapter.clear_grid_hover()
            adapter.validate_page()
            adapter.validate_grid_structure()
            trace_run_timing("page_recheck", started)
        require_game_foreground()
        processed += 1
        grid_label = f"{column + 1},{row + 1}"
        if already_handled:
            emit("progress", processed=processed, total=total)
            continue
        checked_items += 1
        emit("stage", stage="probing")
        probe_started = time.perf_counter()
        cached = candidate_key in text_cache
        copied = text_cache.get(candidate_key) or adapter.copy_item_at(column, row)
        if not copied:
            attempted_slots.add(candidate_key)
            empty_slots.add(candidate_key)
            probe_cache[candidate_key] = ""
            emit("progress", processed=processed, total=total)
            continue
        runtime_lang = config.get("runtime_language") or {}
        parsed_item = parse_item_header(
            copied,
            runtime_lang.get("itemBaseAliases"),
            decoration_rules=_language_decoration_rules(runtime_lang),
        )
        item_name = best_effort_item_name(copied)
        original_identity = normalize_item_identity(copied)
        footprint = resolve_item_footprint(parsed_item, item_footprints)
        if not footprint:
            attempted_slots.add(candidate_key)
            _item_event(item_name, grid_label, "item_footprint_unknown")
            emit("progress", processed=processed, total=total)
            continue
        footprint_slots = resolve_probed_footprint_slots(
            adapter, candidate_key, footprint, resolved_slots, probe_cache, copied,
            text_cache, excluded_slots=empty_slots, visual_empty_slots=visual_empty_slots)
        trace_run_timing("footprint_probe", probe_started, cached=cached)
        if not footprint_slots:
            attempted_slots.add(candidate_key)
            _item_event(item_name, grid_label, "item_footprint_ambiguous")
            emit("progress", processed=processed, total=total)
            continue
        resolved_slots.update(footprint_slots)
        item_category = parsed_item.get("category", "") if isinstance(parsed_item, dict) else ""
        if (parsed_config.get("withdrawEnabled")
                and not parsed_config["bands"]
                and not matches_any_withdraw_rule_type(item_category, parsed_config.get("withdrawRules"))):
            _item_event(item_name, grid_label, "withdraw_type_unmatched")
            emit("progress", processed=processed, total=total)
            continue
        old_price = None
        old_currency = ""
        plan = None
        window_opened = False
        stop_withdraw_only_full = False
        try:
            emit("stage", stage="opening")
            open_started = time.perf_counter()
            adapter.open_price_at(column, row)
            trace_run_timing("open_price_window", open_started)
            trace_run_timing("submit_to_next_window", previous_submit_started)
            previous_submit_started = None
            window_opened = True
            emit("stage", stage="pricing")
            old_price = read_full_price(adapter)
            old_currency = adapter.recognize_current_currency()
            plan = build_price_plan(
                config,
                old_price,
                old_currency,
                parsed_config=parsed_config,
                item_category=item_category,
            )
            if plan.get("action") == "withdraw":
                emit("stage", stage="withdrawing")
                safe_close_price_window(adapter)
                window_opened = False
                fp_size = (int(footprint["width"]), int(footprint["height"]))
                pruned_full = any(fw <= fp_size[0] and fh <= fp_size[1] for fw, fh in failed_withdraw_footprints)
                if pruned_full:
                    _item_event(item_name, grid_label, "withdraw_inventory_full", None, old_price, old_currency)
                elif adapter.withdraw_item_at(column, row, original_identity):
                    _item_event(item_name, grid_label, "withdrawn", None, old_price, old_currency)
                else:
                    failed_withdraw_footprints.add(fp_size)
                    _item_event(item_name, grid_label, "withdraw_inventory_full", None, old_price, old_currency)
                    if fp_size == (1, 1) and not parsed_config["bands"]:
                        stop_withdraw_only_full = True
            else:
                execute_price_transaction(adapter, plan)
                emit("stage", stage="submitting")
                previous_submit_started = time.perf_counter()
                result = adapter.submission_result()
                trace_run_timing("submission_check", previous_submit_started)
                if result != "repriced":
                    if adapter.price_window_open():
                        safe_close_price_window(adapter)
                    _item_event(item_name, grid_label, result, plan, old_price, old_currency)
                else:
                    _item_event(item_name, grid_label, "repriced", plan, old_price, old_currency)
        except ItemSkip as exc:
            if not window_opened:
                window_opened = adapter.price_window_open()
            if window_opened:
                safe_close_price_window(adapter)
            _item_event(item_name, grid_label, exc.reason_code, plan, old_price, old_currency)
        emit("progress", processed=processed, total=total)
        if stop_withdraw_only_full:
            break
    emit("completed", processed=processed, total=total)


def _signal_stop(_signum, _frame):
    global STOP_REQUESTED
    STOP_REQUESTED = True


def load_config(path):
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("invalid config")
    return payload


def _batch_list_item_event(entry, status, reason_code):
    slot = entry.get("slot") or {}
    emit(
        "batch-list-item",
        id=str(entry.get("id") or ""),
        itemName=str(entry.get("itemName") or "背包物品")[:60],
        slot={"column": int(slot.get("column", 0)), "row": int(slot.get("row", 0))},
        price=int(entry.get("price") or 0),
        currency=str(entry.get("currency") or "") if entry.get("currency") in CURRENCY_NAME else "",
        status=str(status),
        reasonCode=str(reason_code),
    )


def _validate_batch_listing_items(config):
    raw_items = config.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise ItemSkip("invalid_batch_items")
    validated = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            raise ItemSkip("invalid_batch_items")
        slot = entry.get("slot")
        if not isinstance(slot, dict):
            raise ItemSkip("invalid_batch_items")
        try:
            col = int(slot.get("column", slot.get("x")))
            row = int(slot.get("row", slot.get("y")))
        except (TypeError, ValueError):
            raise ItemSkip("invalid_batch_items")
        if not (0 <= col < 12 and 0 <= row < 5):
            raise ItemSkip("invalid_batch_items")
        price = parse_positive_price(str(entry.get("price")))
        currency = str(entry.get("currency") or "")
        if currency not in CURRENCY_NAME:
            raise ItemSkip("currency_unsupported")
        slot_norm = {"column": col, "row": row}
        if slot.get("x") is not None and slot.get("y") is not None:
            try:
                slot_norm["x"] = float(slot["x"])
                slot_norm["y"] = float(slot["y"])
            except (TypeError, ValueError):
                pass
        validated.append({
            "id": str(entry.get("id") or f"slot-{col}-{row}"),
            "itemName": str(entry.get("itemName") or "背包物品")[:60],
            "slot": slot_norm,
            "price": price,
            "currency": currency,
        })
    return validated


def run_batch_listing(config, adapter, preflight_done=False):
    items = _validate_batch_listing_items(config)
    if not preflight_done:
        emit("stage", stage="preflight")
        perform_readonly_preflight(config, adapter)

    emit("stage", stage="listing")
    total = len(items)
    processed = 0
    listed_count = 0
    skipped_count = 0
    failed_count = 0
    pending_full_candidates = []
    popup_timeout = float(config.get("popupTimeoutSeconds") or BATCH_LIST_POPUP_TIMEOUT_SECONDS)

    def flush_pending_as_skipped():
        nonlocal skipped_count
        while pending_full_candidates:
            candidate = pending_full_candidates.pop(0)
            skipped_count += 1
            _batch_list_item_event(candidate, "skipped", "no_space_for_item")

    def trigger_shop_full(remaining_slice):
        all_remaining = list(pending_full_candidates) + list(remaining_slice)
        pending_full_candidates.clear()
        remaining_ids = []
        for rem in all_remaining:
            remaining_ids.append(rem["id"])
            _batch_list_item_event(rem, "remaining", "shop_full")
        emit(
            "batch-list-shop-full",
            reasonCode="shop_full",
            remainingIds=remaining_ids,
            processed=processed,
            total=total,
            listedCount=listed_count,
            skippedCount=skipped_count,
            failedCount=failed_count,
        )

    for index, entry in enumerate(items):
        require_game_foreground()
        point = adapter.resolve_listing_point(entry)
        try:
            adapter.ctrl_left_click_for_listing(point)
            opened, status_detail = adapter.wait_for_listing_price_window(timeout=popup_timeout)
            if opened:
                flush_pending_as_skipped()
                result = adapter.apply_listing_price_and_submit(entry["price"], entry["currency"])
                processed += 1
                if result == "item_listed":
                    listed_count += 1
                    _batch_list_item_event(entry, "listed", "item_listed")
                else:
                    failed_count += 1
                    _batch_list_item_event(entry, "failed", result)
                emit("batch-list-progress", processed=processed, total=total, listedCount=listed_count, skippedCount=skipped_count, failedCount=failed_count)
                continue

            if status_detail == "shop_full":
                trigger_shop_full(items[index:])
                return

            if status_detail == "item_untradeable":
                processed += 1
                skipped_count += 1
                _batch_list_item_event(entry, "skipped", "item_untradeable")
                emit("batch-list-progress", processed=processed, total=total, listedCount=listed_count, skippedCount=skipped_count, failedCount=failed_count)
                continue

            still_copied = ""
            try:
                still_copied = str(adapter.copy_item_at_point(point) or "").strip()
            except PageAbort:
                raise
            except Exception:
                still_copied = "occupied"

            if not still_copied:
                flush_pending_as_skipped()
                processed += 1
                skipped_count += 1
                _batch_list_item_event(entry, "skipped", "slot_empty")
                emit("batch-list-progress", processed=processed, total=total, listedCount=listed_count, skippedCount=skipped_count, failedCount=failed_count)
                continue

            pending_full_candidates.append(entry)
            if len(pending_full_candidates) >= BATCH_LIST_CONSECUTIVE_FULL_FAILURES:
                trigger_shop_full(items[index + 1:])
                return
            emit("batch-list-progress", processed=processed, total=total, listedCount=listed_count, skippedCount=skipped_count, failedCount=failed_count)
        except ItemSkip as exc:
            if adapter.price_window_open():
                safe_close_price_window(adapter)
            processed += 1
            skipped_count += 1
            _batch_list_item_event(entry, "skipped", exc.reason_code)
            emit("batch-list-progress", processed=processed, total=total, listedCount=listed_count, skippedCount=skipped_count, failedCount=failed_count)

    if pending_full_candidates:
        trigger_shop_full([])
        return

    emit(
        "batch-list-completed",
        processed=processed,
        total=total,
        listedCount=listed_count,
        skippedCount=skipped_count,
        failedCount=failed_count,
    )


def _execute_single_run(mode, config_path, adapter=None):
    global STOP_REQUESTED
    STOP_REQUESTED = False
    created_adapter = adapter is None
    previous_clipboard = None
    try:
        config = load_config(config_path)
        emit("stage", stage="loading")
        started = time.perf_counter()
        if adapter is None:
            adapter = GameAdapter(config)
        else:
            adapter.reset_run(config)
        trace_run_timing("adapter_load", started)
        try:
            previous_clipboard = adapter.read_clipboard()
        except Exception:
            previous_clipboard = None
        emit("stage", stage="preflight")
        started = time.perf_counter()
        perform_readonly_preflight(config, adapter)
        trace_run_timing("initial_preflight", started)
        if mode == "preflight":
            emit("preflight-ok")
        elif mode == "batch-list":
            run_batch_listing(config, adapter, preflight_done=True)
        else:
            run_repricing(config, adapter, preflight_done=True)
        return 0
    except PageAbort as exc:
        emit("aborted", reasonCode=exc.reason_code)
        return 2
    except ItemSkip as exc:
        emit("error", reasonCode=exc.reason_code)
        return 3
    except Exception:
        # 未分类异常可能携带本地路径或第三方库上下文；只输出稳定原因码。
        emit("error", reasonCode="script_error")
        return 1
    finally:
        if adapter is not None:
            adapter.release_inputs()
            if previous_clipboard is not None:
                try:
                    adapter.write_clipboard(previous_clipboard)
                except Exception:
                    pass
            if created_adapter:
                adapter.close()


def run_worker_loop(stdin_stream=None, adapter_factory=None):
    """常驻工作模式：预热识别组件并逐轮接受 stdin 指令，每轮清空单轮缓存。"""
    global STOP_REQUESTED
    stream = sys.stdin if stdin_stream is None else stdin_stream
    adapter = None
    try:
        started = time.perf_counter()
        adapter = adapter_factory() if adapter_factory is not None else GameAdapter(None)
        if adapter_factory is None:
            _ocr_engine()
        trace_run_timing("worker_warmup", started)
        emit("worker-ready")
        for raw_line in stream:
            if STOP_REQUESTED:
                break
            line = str(raw_line or "").strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except Exception:
                emit("error", reasonCode="script_error")
                break
            cmd = message.get("cmd") if isinstance(message, dict) else None
            if cmd == "shutdown":
                break
            if cmd not in ("run", "batch_list"):
                emit("error", reasonCode="script_error")
                break
            config_path = str(message.get("configPath") or "")
            if not config_path:
                emit("error", reasonCode="script_error")
                break
            run_mode = "batch-list" if cmd == "batch_list" else "run"
            exit_code = _execute_single_run(run_mode, config_path, adapter=adapter)
            if exit_code != 0:
                return exit_code
        return 0
    except Exception:
        emit("error", reasonCode="script_error")
        return 1
    finally:
        if adapter is not None:
            adapter.release_inputs()
            adapter.close()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("preflight", "run", "batch-list", "worker"), required=True)
    parser.add_argument("--config", required=False)
    args = parser.parse_args(argv)
    signal.signal(signal.SIGTERM, _signal_stop)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, _signal_stop)
    if args.mode == "worker":
        return run_worker_loop()
    if not args.config:
        emit("error", reasonCode="script_error")
        return 1
    return _execute_single_run(args.mode, args.config)


if __name__ == "__main__":
    raise SystemExit(main())
