#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""地图内特殊玩法卡片（保险箱、花园根须等）视觉定位、通货检测、OCR 与洗词决策核心。

本模块不包含任何窗口控制或鼠标键盘输入，可直接用于离线图片测试与自动化主循环复用。
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import re
import threading
import time
from typing import Any
import unicodedata

import cv2
import numpy as np

try:
    cv2.setNumThreads(1)
except Exception:
    pass

os.environ.setdefault("OC_DISABLE_DOT_ACCESS_WARNING", "1")

_SCRIPT_DIR = Path(__file__).resolve().parent

CURRENCY_DISPLAY_NAMES = {
    "wisdom": "知识卷轴",
    "transmutation": "蜕变石",
    "augmentation": "增幅石",
    "alteration": "改造石",
    "alchemy": "点金石",
    "scouring": "重铸石",
    "chaos": "混沌石",
    "regal": "富豪石",
    "exalted": "崇高石",
    "vaal": "瓦尔宝珠",
    "orb-of-chance": "机会石",
}

_UNIDENTIFIED_PATTERNS = (
    "未鉴定",
    "未鑑定",
    "unidentified",
)

_CORRUPTED_PATTERNS = (
    "已腐化",
    "已汙染",
    "已污染",
    "corrupted",
)

# 明确属于保险箱可洗蓝字词缀的守卫类文案（绝不能被固有守卫提示规则误过滤掉！）
_ROLLABLE_GUARD_AFFIX_RES = (
    re.compile(r"盗[贼賊]流[放亡]者|稀有怪物|魔法怪物|一大群怪物"),
    re.compile(r"\brogue\s+exiles?\b", re.IGNORECASE),
    re.compile(r"\brare\s+monsters?\b", re.IGNORECASE),
    re.compile(r"\bmagic\s+monsters?\b", re.IGNORECASE),
    re.compile(r"\bstream\s+of\s+monsters?\b", re.IGNORECASE),
)

# 位于正文顶部的固有守卫提示行（白/灰字，不计入词缀数）
_GUARD_LINE_RES = (
    re.compile(r"^由.{1,24}守[卫衛护護]$"),
    re.compile(r"^被\s*\d*\s*群怪物守[护護卫衛]$"),
    re.compile(r"^guarded\s+by\s+(?:sacred\s+fauna|(?:\d+|a)\s+packs?\s+of\s+monsters?|packs?\s+of\s+monsters?|monsters?)\b", re.IGNORECASE),
    re.compile(r"^protected\s+by\b", re.IGNORECASE),
    re.compile(r"^contains\s+\d+\s+packs?\s+of\s+monsters?\b", re.IGNORECASE),
)

_GENERIC_GUARD_PREFIX_RES = (
    re.compile(r"^被.{1,24}守[护護卫衛]$"),
    re.compile(r"^guarded\s+by\b", re.IGNORECASE),
)

_NUMBER_RE = re.compile(r"[+-]?\d+(?:\.\d+)?")
_UNSIGNED_NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")
_TIER_NUMBER_RE = re.compile(r"(?:\b\d+\s*[阶階]|(?<![a-z0-9])\d+\s*[阶階]|\btier\s*\d+\b)", re.IGNORECASE)
_PARENTHESIZED_RANGE_RE = re.compile(r"\(\s*[+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\s*\)")
_VARIABLE_NUMBER_RANGE_RE = re.compile(r"[+-]?\(?[+-]?\d+(?:\.\d+)?(?:\s*[—–-]\s*[+-]?\d+(?:\.\d+)?)?\)?[%％]?")
_NORMALIZE_STRIP_RE = re.compile(r"[\s·•・,，。.:：;；!！?？'\"`~～()（）\[\]【】%％+\-—–_/\\]+")
_TEMPLATE_NOISE_RE = re.compile(r"[\s·•・,，。:：;；!！?？'\"`~～()（）\[\]【】%％+\-—–_/\\]+")
_NON_DECIMAL_DOT_RE = re.compile(r"(?<!\d)\.(?!\d)|\.(?!\d)|(?<!\d)\.")
_CJK_CHAR_RE = re.compile(r"[\u3400-\u9fff]")
_CJK_ONLY_RE = re.compile(r"[\u3400-\u9fff]+")
_EN_WORD_RE = re.compile(r"[a-z]+")
_ASCII_LETTER_RE = re.compile(r"[A-Za-z]")
_EN_PLURAL_NOUN_RE = re.compile(r"(item|exile|gem|monster|deck|thread|socket|wisp|flask|corpse|skeleton|card)s$", re.IGNORECASE)
_EN_SINGULAR_VERB_RE = re.compile(r"(drop|spawn|contain|grant)$", re.IGNORECASE)
_EN_SINGULAR_ARTICLE_RE = re.compile(
    r"\b(?:an?)\s+(?:additional|extra|rogue|rare|magic|unique|currency|stacked|breach|legion|blight|ritual|betrayal|ultimatum|bestiary|abyss|expedition|incursion|wildwood|vaal|item|thread|deck|exile|socket|monster)\b",
    re.IGNORECASE,
)
_CN_QUANTIFIER_NUMBER_RE = re.compile(
    r"(?<![第统統唯同万萬百千亿億兆0-9])([一二两兩三四五六七八九]?十[一二三四五六七八九]?|[一二两兩三四五六七八九])(?=\s*(?:个|個|叠|疊|只|隻|名|位|条|條|次|件|把|组|組|群|张|張|颗|顆|枚|座|波|层|層|额外|額外))"
)
_CN_DIGIT_MAP = {
    "一": 1,
    "二": 2,
    "两": 2,
    "兩": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}

_OCR_ENGINE = None
_TEXT_REC_INPUT_CLS = None
_TEXT_REC_INPUT_LOADED = False
_ICON_SCAN_EXECUTOR: ThreadPoolExecutor | None = None
_ICON_SCAN_EXECUTOR_LOCK = threading.Lock()
_PREFERRED_GAME_LANGUAGE = "zh"
_LANGUAGE_REFRESH_REVISION = 0


def refresh_vision_language_state(language: str = "zh") -> dict[str, Any]:
    """汉化切换后真正刷新 Python 侧语言偏好并重载双语词库缓存（不重启常驻 OCR 进程）。"""
    global _PREFERRED_GAME_LANGUAGE, _LANGUAGE_REFRESH_REVISION
    norm_lang = str(language or "zh").strip().lower()
    if norm_lang in ("en", "english", "en-us", "en_us"):
        _PREFERRED_GAME_LANGUAGE = "en"
    elif norm_lang in ("zh-tw", "zh_tw", "tw", "hant"):
        _PREFERRED_GAME_LANGUAGE = "zh-TW"
    else:
        _PREFERRED_GAME_LANGUAGE = "zh"
    _load_catalog_runtime.cache_clear()
    runtime = _load_catalog_runtime()
    _LANGUAGE_REFRESH_REVISION += 1
    return {
        "language": _PREFERRED_GAME_LANGUAGE,
        "revision": _LANGUAGE_REFRESH_REVISION,
        "recordCount": len(runtime.get("records") or ()),
    }


def get_vision_language_state() -> dict[str, Any]:
    """查询当前 Python 视觉模块生效的游戏语言偏好与词库刷新代际。"""
    return {
        "language": _PREFERRED_GAME_LANGUAGE,
        "revision": _LANGUAGE_REFRESH_REVISION,
    }


def _get_icon_scan_executor(workers: int) -> ThreadPoolExecutor:
    global _ICON_SCAN_EXECUTOR
    with _ICON_SCAN_EXECUTOR_LOCK:
        if _ICON_SCAN_EXECUTOR is None:
            pool_size = max(4, min(8, int(workers)))
            _ICON_SCAN_EXECUTOR = ThreadPoolExecutor(
                max_workers=pool_size,
                thread_name_prefix="poe-currency-scan",
            )
        return _ICON_SCAN_EXECUTOR


def resolve_affix_catalog_path() -> Path | None:
    """解析玩法双语词库 JSON 路径，兼容开发态、extraResources 与 asarUnpack 打包态。"""
    parents = _SCRIPT_DIR.parents
    candidates: list[Path] = [
        _SCRIPT_DIR / "map_mechanic_affix_catalog.json",
        _SCRIPT_DIR / "shared" / "mapMechanicAffixCatalog.json",
    ]
    if len(parents) > 0:
        candidates.append(parents[0] / "map_mechanic_affix_catalog.json")
        candidates.append(parents[0] / "app.asar.unpacked" / "shared" / "mapMechanicAffixCatalog.json")
    if len(parents) > 2:
        candidates.append(parents[2] / "shared" / "mapMechanicAffixCatalog.json")
        candidates.append(parents[2] / "map_mechanic_affix_catalog.json")
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _parse_chinese_small_number(token: str) -> int | None:
    s = str(token or "")
    if not s:
        return None
    if "十" not in s:
        return _CN_DIGIT_MAP.get(s)
    tens_part, ones_part = s.split("十", 1)
    tens = _CN_DIGIT_MAP.get(tens_part) if tens_part else 1
    ones = _CN_DIGIT_MAP.get(ones_part) if ones_part else 0
    if tens is None or ones is None:
        return None
    return tens * 10 + ones


def normalize_chinese_quantifier_numbers(text: str) -> str:
    """仅在紧跟 PoE 数量量词或「额外」之前时，将中文数量词（一个/一叠/两只等）等价转为阿拉伯数字。"""
    raw = str(text or "")
    if not raw or not _CJK_CHAR_RE.search(raw):
        return raw

    def _repl(match: re.Match[str]) -> str:
        val = _parse_chinese_small_number(match.group(1))
        return match.group(0) if val is None else str(val)

    return _CN_QUANTIFIER_NUMBER_RE.sub(_repl, raw)


def _parse_captured_hash_value(token: str | None) -> float | None:
    if token is None:
        return None
    s = str(token).strip().casefold()
    if not s:
        return None
    if s in ("a", "an"):
        return 1.0
    try:
        return float(s)
    except ValueError:
        return None


def _segment_to_regex_source(seg: str) -> str:
    escaped = re.escape(seg)
    if _EN_PLURAL_NOUN_RE.search(seg):
        return escaped[:-1] + "s?"
    if _EN_SINGULAR_VERB_RE.search(seg):
        return escaped + "s?"
    return escaped


def _compile_hash_template_regex(raw_template: str, trad_table: dict[int, str]) -> dict[str, Any] | None:
    raw = unicodedata.normalize("NFKC", str(raw_template or ""))
    collapsed = _PARENTHESIZED_RANGE_RE.sub("#", raw)
    simp = (collapsed.translate(trad_table) if trad_table else collapsed).casefold()
    norm = _TEMPLATE_NOISE_RE.sub("", _NON_DECIMAL_DOT_RE.sub("", simp))
    if not norm or "#" not in norm:
        return None
    segments = norm.split("#")
    if not "".join(segments):
        return None
    is_en_count_template = (
        bool(_ASCII_LETTER_RE.search(norm))
        and not bool(re.search(r"#\s*[%％]", collapsed))
        and not bool(re.search(r"\+\s*#", collapsed))
    )
    placeholder = (
        r"(?<!\d)(\d+(?:\.\d+)?|an?)(?!\d)"
        if is_en_count_template
        else r"(?<!\d)(\d+(?:\.\d+)?)(?!\d)"
    )
    source = placeholder.join(_segment_to_regex_source(seg) for seg in segments)
    return {"norm_template": norm, "regex": re.compile(source)}


def _compile_exact_pattern_regex(raw_pattern: str, trad_table: dict[int, str]) -> dict[str, Any] | None:
    raw = unicodedata.normalize("NFKC", str(raw_pattern or ""))
    simp = (raw.translate(trad_table) if trad_table else raw).casefold()
    norm = _TEMPLATE_NOISE_RE.sub("", _NON_DECIMAL_DOT_RE.sub("", simp))
    if not norm:
        return None
    return {"norm_pattern": norm, "regex": re.compile(_segment_to_regex_source(norm))}


def _extract_hash_anchor_context(raw_template: str, trad_table: dict[int, str]) -> dict[str, str]:
    raw = unicodedata.normalize("NFKC", str(raw_template or ""))
    collapsed = _PARENTHESIZED_RANGE_RE.sub("#", raw)
    simp = (collapsed.translate(trad_table) if trad_table else collapsed).casefold()
    norm = _TEMPLATE_NOISE_RE.sub("", _NON_DECIMAL_DOT_RE.sub("", simp))
    idx = norm.find("#")
    if idx < 0:
        return {"before": "", "after": ""}
    return {"before": norm[max(0, idx - 4) : idx], "after": norm[idx + 1 : idx + 5]}


@lru_cache(maxsize=2)
def _load_catalog_runtime(catalog_path_str: str | None = None) -> dict[str, Any]:
    path = Path(catalog_path_str) if catalog_path_str else resolve_affix_catalog_path()
    if path is None or not path.is_file():
        return {"trad_table": {}, "trad_chars": frozenset(), "exact_map": {}, "hash_exact_map": {}, "records": ()}
    raw = json.loads(path.read_text(encoding="utf-8"))
    t2s = raw.get("traditionalToSimplified") or {}
    trad_str = str(t2s.get("trad") or "")
    simp_str = str(t2s.get("simp") or "")
    pair_len = min(len(trad_str), len(simp_str))
    trad_dict = {
        trad_str[i]: simp_str[i]
        for i in range(pair_len)
        if trad_str[i] and simp_str[i] and trad_str[i] != simp_str[i]
    }
    trad_table = str.maketrans(trad_dict)
    trad_chars = frozenset(trad_dict.keys())

    def _norm(value: str) -> str:
        nfkc = unicodedata.normalize("NFKC", str(value or ""))
        simp = nfkc.translate(trad_table) if trad_table else nfkc
        return _NORMALIZE_STRIP_RE.sub("", simp).casefold()

    def _norm_hash(value: str) -> str:
        nfkc = unicodedata.normalize("NFKC", str(value or ""))
        collapsed = _PARENTHESIZED_RANGE_RE.sub("#", nfkc)
        simp = (collapsed.translate(trad_table) if trad_table else collapsed).casefold()
        return _TEMPLATE_NOISE_RE.sub("", _NON_DECIMAL_DOT_RE.sub("", simp))

    def _cjk_only(value: str) -> str:
        nfkc = unicodedata.normalize("NFKC", str(value or ""))
        simp = nfkc.translate(trad_table) if trad_table else nfkc
        return "".join(_CJK_ONLY_RE.findall(simp))

    def _en_words(value: str) -> tuple[str, ...]:
        return tuple(_EN_WORD_RE.findall(unicodedata.normalize("NFKC", str(value or "")).casefold()))

    def _strip_example_nums(value: str) -> str:
        return _VARIABLE_NUMBER_RANGE_RE.sub(" ", str(value or "")).strip()

    def _ok_exact(norm_text: str) -> bool:
        if not norm_text:
            return False
        if _CJK_CHAR_RE.search(norm_text):
            return len(norm_text) >= 2
        return len(norm_text) >= 4

    exact_map: dict[str, list[dict[str, Any]]] = {}
    hash_exact_map: dict[str, list[dict[str, Any]]] = {}
    records: list[dict[str, Any]] = []

    def _add_bucket(target_map: dict[str, list[dict[str, Any]]], key: str, rec: dict[str, Any]) -> None:
        if not key:
            return
        bucket = target_map.setdefault(key, [])
        if rec not in bucket:
            bucket.append(rec)

    def _add_exact(key: str, rec: dict[str, Any]) -> None:
        if not _ok_exact(key):
            return
        _add_bucket(exact_map, key, rec)

    for entry in raw.get("entries") or []:
        if not isinstance(entry, dict):
            continue
        has_value = bool(entry.get("hasValue"))
        pattern_cn = str(entry.get("patternCn") or entry.get("keywordCn") or "").strip()
        pattern_tw = str(entry.get("patternTw") or pattern_cn).strip()
        pattern_en = str(entry.get("patternEn") or entry.get("keywordEn") or "").strip()

        match_targets: list[str] = []
        seen_targets: set[str] = set()

        def _push_target(raw_text: str, min_cjk_len: int = 2) -> None:
            norm = _norm(raw_text)
            if not _ok_exact(norm):
                return
            if _CJK_CHAR_RE.search(norm) and len(norm) < min_cjk_len:
                return
            if norm not in seen_targets:
                seen_targets.add(norm)
                match_targets.append(norm)

        _push_target(entry.get("keywordCn") or "", 2)
        _push_target(entry.get("keywordEn") or "", 2)
        if not has_value:
            _push_target(pattern_cn, 2)
            _push_target(pattern_en, 2)
        for variant in entry.get("matchKeywordsCn") or []:
            _push_target(variant, 3)
        for variant in entry.get("matchKeywordsEn") or []:
            _push_target(variant, 2)

        search_surfaces: list[str] = []
        seen_surfaces: set[str] = set()
        for raw_text in [
            pattern_cn.replace("#", ""),
            pattern_tw.replace("#", ""),
            pattern_en.replace("#", ""),
            entry.get("keywordCn") or "",
            entry.get("keywordTw") or "",
            entry.get("keywordEn") or "",
            entry.get("titleCn") or "",
            entry.get("titleTw") or "",
            entry.get("titleEn") or "",
            *(entry.get("matchKeywordsCn") or []),
            *(entry.get("matchKeywordsEn") or []),
        ]:
            norm = _norm(raw_text)
            if _ok_exact(norm) and norm not in seen_surfaces:
                seen_surfaces.add(norm)
                search_surfaces.append(norm)

        compiled_regexes: list[dict[str, Any]] = []
        exact_pattern_regexes: list[dict[str, Any]] = []
        if has_value:
            for pat_raw in (pattern_cn, pattern_en):
                compiled = _compile_hash_template_regex(pat_raw, trad_table)
                if compiled is not None:
                    compiled_regexes.append(compiled)
        else:
            for pat_raw in (pattern_cn, pattern_en):
                compiled = _compile_exact_pattern_regex(pat_raw, trad_table)
                if compiled is not None:
                    exact_pattern_regexes.append(compiled)

        distinctive_cn = tuple(
            tok for tok in (_cjk_only(t) for t in (entry.get("distinctiveTokensCn") or [])) if tok
        )
        distinctive_en = tuple(
            words for words in (_en_words(t) for t in (entry.get("distinctiveTokensEn") or [])) if words
        )

        rec = {
            "id": str(entry.get("id") or ""),
            "category": str(entry.get("category") or ""),
            "has_value": has_value,
            "priority": int(entry.get("priority") or 0),
            "pattern_cn": pattern_cn,
            "pattern_tw": pattern_tw,
            "pattern_en": pattern_en,
            "compiled_regexes": tuple(compiled_regexes),
            "exact_pattern_regexes": tuple(exact_pattern_regexes),
            "cjk_skeleton": _cjk_only(pattern_cn),
            "en_words": _en_words(pattern_en),
            "distinctive_cn": distinctive_cn,
            "distinctive_en": distinctive_en,
            "hash_anchor_cn": _extract_hash_anchor_context(pattern_cn, trad_table),
            "hash_anchor_en": _extract_hash_anchor_context(pattern_en, trad_table),
            "search_surfaces": tuple(search_surfaces),
            "match_targets": tuple(match_targets),
        }
        records.append(rec)

        for pat_raw in (pattern_cn, pattern_tw, pattern_en):
            h_key = _norm_hash(pat_raw)
            if h_key and "#" in h_key:
                _add_bucket(hash_exact_map, h_key, rec)
        for key in search_surfaces:
            _add_exact(key, rec)
        ex_cn = _norm(_strip_example_nums(entry.get("exampleCn") or ""))
        ex_en = _norm(_strip_example_nums(entry.get("exampleEn") or ""))
        if ex_cn:
            _add_exact(ex_cn, rec)
        if ex_en:
            _add_exact(ex_en, rec)

    return {
        "trad_table": trad_table,
        "trad_chars": trad_chars,
        "exact_map": exact_map,
        "hash_exact_map": hash_exact_map,
        "records": tuple(records),
    }


def to_simplified_chinese(text: str) -> str:
    raw = str(text or "")
    if not raw or not _CJK_CHAR_RE.search(raw):
        return raw
    table = _load_catalog_runtime()["trad_table"]
    return raw.translate(table) if table else raw


def detect_text_language(text: str) -> str:
    """检测单段文本语言特征：zh-CN | zh-TW | en | mixed | unknown。"""
    raw = unicodedata.normalize("NFKC", str(text or "")).strip()
    if not raw:
        return "unknown"
    trad_chars = _load_catalog_runtime()["trad_chars"]
    cjk_count = 0
    trad_count = 0
    latin_count = 0
    for ch in raw:
        if "\u3400" <= ch <= "\u9fff":
            cjk_count += 1
            if ch in trad_chars:
                trad_count += 1
        elif ("a" <= ch <= "z") or ("A" <= ch <= "Z"):
            latin_count += 1
    if cjk_count >= 1 and latin_count >= 2:
        return "mixed"
    if cjk_count >= 1:
        return "zh-TW" if trad_count > 0 else "zh-CN"
    if latin_count >= 1:
        return "en"
    return "unknown"


def detect_card_language(lines: list[str] | str) -> str:
    """检测卡片正文整体语言（与 JS 侧严格一致）：zh | en | mixed | unknown。"""
    combined = " ".join(str(item or "") for item in lines) if isinstance(lines, (list, tuple)) else str(lines or "")
    raw = unicodedata.normalize("NFKC", combined).strip()
    if not raw:
        return "unknown"
    cjk_count = 0
    latin_count = 0
    for ch in raw:
        if "\u3400" <= ch <= "\u9fff":
            cjk_count += 1
        elif ("a" <= ch <= "z") or ("A" <= ch <= "Z"):
            latin_count += 1
    if cjk_count >= 1 and latin_count == 0:
        return "zh"
    if latin_count >= 2 and cjk_count == 0:
        return "en"
    if cjk_count >= 2 and latin_count >= 3:
        return "mixed"
    if cjk_count >= 1 and latin_count >= 1:
        if cjk_count == latin_count and _PREFERRED_GAME_LANGUAGE == "en":
            return "en"
        return "zh" if cjk_count >= latin_count else "en"
    return "unknown"


def resolve_currency_asset_dir() -> Path:
    """解析地图玩法通货图标目录，兼容开发态、asarUnpack 与 extraResources 打包态。"""
    parents = _SCRIPT_DIR.parents
    candidates: list[Path] = [
        _SCRIPT_DIR / "map-mechanic-currency",
    ]
    if len(parents) > 0:
        candidates.append(parents[0] / "map-mechanic-currency")
        candidates.append(parents[0] / "app.asar.unpacked" / "electron" / "assets" / "map-mechanic-currency")
    if len(parents) > 2:
        candidates.append(parents[2] / "electron" / "assets" / "map-mechanic-currency")
        candidates.append(parents[2] / "electron" / "assets" / "sanctum" / "currency")
    for candidate in candidates:
        if candidate.is_dir() and (candidate / "manifest.json").is_file():
            return candidate
    raise FileNotFoundError("未找到地图玩法通货图标资源目录 (map-mechanic-currency)")


@lru_cache(maxsize=2)
def load_currency_templates(asset_dir_str: str | None = None) -> tuple[tuple[str, str, np.ndarray], ...]:
    """加载带 Alpha 通道的官方通货图标并裁剪透明外边距。"""
    root = Path(asset_dir_str) if asset_dir_str else resolve_currency_asset_dir()
    catalog = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    loaded: list[tuple[str, str, np.ndarray]] = []
    for entry in catalog.get("entries", []):
        icon_path = root / entry["iconFile"]
        if not icon_path.is_file():
            continue
        art = cv2.imdecode(np.frombuffer(icon_path.read_bytes(), np.uint8), cv2.IMREAD_UNCHANGED)
        if art is None or art.ndim != 3 or art.shape[2] != 4:
            continue
        points = cv2.findNonZero(np.uint8(art[:, :, 3] > 128))
        if points is None:
            continue
        x, y, w, h = cv2.boundingRect(points)
        cropped = np.ascontiguousarray(art[y : y + h, x : x + w])
        key = str(entry["key"])
        name = str(entry.get("name") or CURRENCY_DISPLAY_NAMES.get(key, key))
        loaded.append((key, name, cropped))
    return tuple(loaded)


def _template_channel_stats(channel: np.ndarray, mask: np.ndarray) -> tuple[float, np.ndarray, float]:
    count = float(np.sum(mask))
    centered = (channel - float(np.sum(channel * mask)) / max(1.0, count)) * mask
    energy = float(np.sum(centered * centered))
    return count, centered, energy


def _masked_ncc_single(
    plane: np.ndarray,
    plane_sq: np.ndarray,
    mask: np.ndarray,
    stats: tuple[float, np.ndarray, float],
) -> np.ndarray:
    count, centered, energy = stats
    if energy <= 1e-6:
        out_h = plane.shape[0] - mask.shape[0] + 1
        out_w = plane.shape[1] - mask.shape[1] + 1
        return np.zeros((max(0, out_h), max(0, out_w)), dtype=np.float32)
    sums = cv2.matchTemplate(plane, mask, cv2.TM_CCORR)
    squares = cv2.matchTemplate(plane_sq, mask, cv2.TM_CCORR)
    numerator = cv2.matchTemplate(plane, centered, cv2.TM_CCORR)
    variance = np.maximum(squares - sums * sums / count, 0.0)
    denominator = np.sqrt(variance * energy)
    valid = (variance > np.maximum(1.0, squares * 1e-6)) & (denominator > 1.0)
    return np.clip(
        np.divide(numerator, denominator, out=np.zeros_like(numerator), where=valid),
        -1.0,
        1.0,
    )


@lru_cache(maxsize=4096)
def _scaled_currency_template(key: str, size: int, asset_dir_str: str | None = None):
    art = next(item[2] for item in load_currency_templates(asset_dir_str) if item[0] == key)
    width = max(8, int(round(size * art.shape[1] / art.shape[0])))
    scaled = cv2.resize(art, (width, size), interpolation=cv2.INTER_AREA)
    mask = np.float32(scaled[:, :, 3] > 175)
    bgr = scaled[:, :, :3].astype(np.float32)
    gray = cv2.cvtColor(scaled[:, :, :3], cv2.COLOR_BGR2GRAY).astype(np.float32)
    gray_stats = _template_channel_stats(gray, mask)
    bgr_stats = tuple(_template_channel_stats(bgr[:, :, c], mask) for c in range(3))
    return width, mask, gray_stats, bgr_stats


def _compute_sobel_mag(gray: np.ndarray) -> np.ndarray:
    """计算浮点灰度图的 Sobel 梯度幅值（对加法高亮光效与色偏高度不变）。"""
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    return cv2.magnitude(gx, gy)


@lru_cache(maxsize=4096)
def _scaled_currency_template_edge(key: str, size: int, asset_dir_str: str | None = None):
    """缓存通货图标内部区域的 Sobel 梯度幅值掩膜模板（腐蚀 1px 排除外框背景亮度干扰）。"""
    art = next(item[2] for item in load_currency_templates(asset_dir_str) if item[0] == key)
    width = max(8, int(round(size * art.shape[1] / art.shape[0])))
    scaled = cv2.resize(art, (width, size), interpolation=cv2.INTER_AREA)
    raw_mask_u8 = np.uint8(scaled[:, :, 3] > 175) * 255
    inner_u8 = cv2.erode(raw_mask_u8, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)))
    inner_mask = np.float32(inner_u8 > 0)
    if float(np.sum(inner_mask)) < 24.0:
        inner_mask = np.float32(raw_mask_u8 > 0)
    gray = cv2.cvtColor(scaled[:, :, :3], cv2.COLOR_BGR2GRAY).astype(np.float32)
    edge = _compute_sobel_mag(gray)
    edge_stats = _template_channel_stats(edge, inner_mask)
    return width, inner_mask, edge_stats


@lru_cache(maxsize=4096)
def _scaled_currency_template_planes(key: str, size: int, asset_dir_str: str | None = None):
    art = next(item[2] for item in load_currency_templates(asset_dir_str) if item[0] == key)
    width = max(8, int(round(size * art.shape[1] / art.shape[0])))
    scaled = cv2.resize(art, (width, size), interpolation=cv2.INTER_AREA)
    mask = np.float32(scaled[:, :, 3] > 175)
    bgr = scaled[:, :, :3].astype(np.float32)
    gray = cv2.cvtColor(scaled[:, :, :3], cv2.COLOR_BGR2GRAY).astype(np.float32)
    return width, mask, gray, bgr


def _masked_ncc_with_image_valid(
    plane: np.ndarray,
    valid_img: np.ndarray,
    tmpl_plane: np.ndarray,
    mask: np.ndarray,
    *,
    min_valid_ratio: float = 0.55,
) -> np.ndarray:
    """在存在局部动态遮挡（如召唤物绿色血条横穿通货图标）时，计算交集掩膜 M∩V 上的精确零均值 NCC。"""
    base_count = float(np.sum(mask))
    out_h = plane.shape[0] - mask.shape[0] + 1
    out_w = plane.shape[1] - mask.shape[1] + 1
    if base_count < 24.0 or out_h <= 0 or out_w <= 0:
        return np.zeros((max(0, out_h), max(0, out_w)), dtype=np.float32)

    img_valid = plane * valid_img
    img_valid_sq = img_valid * img_valid
    tmpl_m = tmpl_plane * mask
    tmpl_m_sq = tmpl_m * tmpl_m

    counts = cv2.matchTemplate(valid_img, mask, cv2.TM_CCORR)
    safe_counts = np.maximum(counts, 1.0)
    sum_i = cv2.matchTemplate(img_valid, mask, cv2.TM_CCORR)
    sum_i2 = cv2.matchTemplate(img_valid_sq, mask, cv2.TM_CCORR)
    sum_t = cv2.matchTemplate(valid_img, tmpl_m, cv2.TM_CCORR)
    sum_t2 = cv2.matchTemplate(valid_img, tmpl_m_sq, cv2.TM_CCORR)
    sum_it = cv2.matchTemplate(img_valid, tmpl_m, cv2.TM_CCORR)

    var_i = np.maximum(sum_i2 - (sum_i * sum_i) / safe_counts, 0.0)
    var_t = np.maximum(sum_t2 - (sum_t * sum_t) / safe_counts, 0.0)
    numerator = sum_it - (sum_i * sum_t) / safe_counts
    denominator = np.sqrt(var_i * var_t)
    min_count = max(24.0, base_count * float(min_valid_ratio))
    valid = (
        (counts >= min_count)
        & (var_i > np.maximum(1.0, sum_i2 * 1e-6))
        & (var_t > 1.0)
        & (denominator > 1.0)
    )
    return np.clip(
        np.divide(numerator, denominator, out=np.zeros_like(numerator), where=valid),
        -1.0,
        1.0,
    )


def _color_ncc_at(
    patch_bgr: np.ndarray,
    mask: np.ndarray,
    bgr_stats: tuple[tuple[float, np.ndarray, float], ...],
) -> float:
    """在精匹配局部窗口上计算 BGR 三通道掩膜 NCC 均值，强区分同形状不同色调的通货。"""
    scores = []
    for c in range(3):
        plane = patch_bgr[:, :, c]
        plane_sq = plane * plane
        res = _masked_ncc_single(plane, plane_sq, mask, bgr_stats[c])
        if res.size:
            scores.append(float(res[0, 0]))
    return sum(scores) / len(scores) if scores else 0.0


def _color_ncc_dynamic(
    patch_bgr: np.ndarray,
    valid_patch: np.ndarray,
    tmpl_bgr: np.ndarray,
    mask: np.ndarray,
    *,
    min_valid_ratio: float = 0.55,
) -> float:
    """在剔除动态遮挡（绿血条）后的有效交集掩膜上计算 BGR 三通道零均值 NCC 均值。"""
    base_count = float(np.sum(mask))
    eff_mask = mask * valid_patch
    eff_count = float(np.sum(eff_mask))
    if eff_count < max(24.0, base_count * float(min_valid_ratio)):
        return 0.0
    scores: list[float] = []
    for c in range(3):
        p = patch_bgr[:, :, c]
        t = tmpl_bgr[:, :, c]
        p_mean = float(np.sum(p * eff_mask)) / eff_count
        t_mean = float(np.sum(t * eff_mask)) / eff_count
        p_c = (p - p_mean) * eff_mask
        t_c = (t - t_mean) * eff_mask
        p_e = float(np.sum(p_c * p_c))
        t_e = float(np.sum(t_c * t_c))
        denom = math.sqrt(max(0.0, p_e * t_e))
        if p_e <= 1.0 or t_e <= 1.0 or denom <= 1.0:
            scores.append(0.0)
        else:
            scores.append(max(-1.0, min(1.0, float(np.sum(p_c * t_c)) / denom)))
    return sum(scores) / len(scores) if scores else 0.0


def _detect_tray_green_bar_occlusion(
    tray_bgr: np.ndarray,
    frame_height: int,
) -> tuple[bool, np.ndarray]:
    """检测通货托盘 ROI 内是否存在召唤物绿色血条（及紧贴黑边/护盾条）入侵并返回遮挡掩膜。"""
    h, w = tray_bgr.shape[:2]
    empty = np.zeros((h, w), dtype=bool)
    if h < 12 or w < 20:
        return False, empty

    b = tray_bgr[:, :, 0].astype(np.int16)
    g = tray_bgr[:, :, 1].astype(np.int16)
    r = tray_bgr[:, :, 2].astype(np.int16)
    # 召唤物绿色血条为水平连续且细长的高纯度绿带；仅保留细条连通域，绝不把大面积绿色技能光效/地面特效误当血条遮挡掩膜
    green_raw = (g >= 85) & ((g - r) >= 22) & ((g - b) >= 12)
    min_bar_w = max(12, int(round(frame_height * 0.013)))
    max_bar_h = max(14, int(round(frame_height * 0.018)))
    k_open = cv2.getStructuringElement(cv2.MORPH_RECT, (min_bar_w, 2))
    solid_green_raw = cv2.morphologyEx(np.uint8(green_raw) * 255, cv2.MORPH_OPEN, k_open)
    if int(np.count_nonzero(solid_green_raw)) < max(24, min_bar_w * 2):
        return False, empty

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(solid_green_raw, connectivity=8)
    solid_green = np.zeros((h, w), dtype=bool)
    kept_px = 0
    for idx in range(1, num_labels):
        bw = int(stats[idx, cv2.CC_STAT_WIDTH])
        bh = int(stats[idx, cv2.CC_STAT_HEIGHT])
        area = int(stats[idx, cv2.CC_STAT_AREA])
        if bw >= min_bar_w and bh <= max_bar_h and bw >= max(min_bar_w, int(round(bh * 1.8))) and area >= min_bar_w * 2:
            solid_green |= labels == idx
            kept_px += area
    if kept_px < max(24, min_bar_w * 2):
        return False, empty

    # 仅保留紧贴绿血条上沿的浅青护盾条，并向四周扩展覆盖 1~2px 黑色血条描边与抗锯齿过渡像素
    pad_y = max(2, int(round(frame_height * 0.0022)))
    pad_x = max(2, int(round(frame_height * 0.0020)))
    k_es = cv2.getStructuringElement(cv2.MORPH_RECT, (5, max(7, pad_y * 4 + 1)))
    near_green = cv2.dilate(np.uint8(solid_green) * 255, k_es) > 0
    cyan_es = near_green & (b >= 95) & (g >= 95) & ((g - r) >= 14) & (r <= 155)
    core = solid_green | cyan_es
    k_dil = cv2.getStructuringElement(cv2.MORPH_RECT, (pad_x * 2 + 1, pad_y * 2 + 1))
    occlusion = cv2.dilate(np.uint8(core) * 255, k_dil) > 0
    return True, occlusion


def _has_dark_currency_slot(
    tray_gray: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    *,
    combined: float = 0.0,
    color_conf: float = 0.0,
    edge_conf: float = 0.0,
    fx_mode: bool = False,
    occlusion_mask: np.ndarray | None = None,
) -> bool:
    """校验通货图标是否位于 PoE 通货快捷按钮槽内，兼顾防地面误检与悬停高亮框/光效容忍。"""
    th, tw = tray_gray.shape[:2]
    pad = max(3, int(round(min(w, h) * 0.16)))
    ox1 = max(0, x - pad)
    oy1 = max(0, y - pad)
    ox2 = min(tw, x + w + pad)
    oy2 = min(th, y + h + pad)
    ring_mask = np.zeros((oy2 - oy1, ox2 - ox1), dtype=bool)
    ring_mask[:, :] = True
    ix1, iy1 = x - ox1, y - oy1
    ring_mask[iy1 : iy1 + h, ix1 : ix1 + w] = False
    if occlusion_mask is not None:
        ring_mask &= ~occlusion_mask[oy1:oy2, ox1:ox2]
    ring_pixels = tray_gray[oy1:oy2, ox1:ox2][ring_mask]
    if ring_pixels.size < 12:
        return False
    # 图标匹配置信度越高（如悬停金/白亮框、技能光效擦边导致外圈变亮但图标 NCC/边缘极高），自适应放宽外圈亮度上限
    if fx_mode and edge_conf >= 0.72 and combined >= 0.79:
        max_ring_luma = 185.0
    elif combined >= 0.92 and color_conf >= 0.86:
        max_ring_luma = 148.0
    elif combined >= 0.88 and color_conf >= 0.80:
        max_ring_luma = 120.0
    else:
        max_ring_luma = 82.0
    return float(np.percentile(ring_pixels, 50)) <= max_ring_luma


def detect_currency_icons_in_tray(
    tray_bgr: np.ndarray,
    *,
    frame_height: int,
    asset_dir_str: str | None = None,
    workers: int | None = None,
    hint_icon_size: int | None = None,
    priority_keys: set[str] | list[str] | tuple[str, ...] | None = None,
    stop_after_first: bool = False,
    fx_fallback: bool = False,
) -> list[dict[str, Any]]:
    """在卡片下方通货托盘区域内检测全部可见通货图标及其精确坐标。"""
    if tray_bgr is None or tray_bgr.size == 0:
        return []
    orig_height, orig_width = tray_bgr.shape[:2]
    if orig_height < 20 or orig_width < 20:
        return []

    # 4K / 高分屏下将通货托盘等比缩放到 1080p 等效尺度匹配模板，首帧与稳态大幅提速并复用模板缓存
    tray_scale = 1.0
    work_tray_bgr = tray_bgr
    work_frame_h = int(frame_height)
    work_hint_icon_size = hint_icon_size
    if frame_height > 1440:
        tray_scale = 1080.0 / float(frame_height)
        scaled_w = max(20, int(round(orig_width * tray_scale)))
        scaled_h = max(20, int(round(orig_height * tray_scale)))
        if scaled_w < orig_width and scaled_h < orig_height:
            work_tray_bgr = cv2.resize(tray_bgr, (scaled_w, scaled_h), interpolation=cv2.INTER_AREA)
            work_frame_h = max(1, int(round(frame_height * tray_scale)))
            if hint_icon_size is not None:
                work_hint_icon_size = max(16, int(round(float(hint_icon_size) * tray_scale)))
        else:
            tray_scale = 1.0

    height, width = work_tray_bgr.shape[:2]
    if height < 20 or width < 20:
        return []

    gray = cv2.cvtColor(work_tray_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    if float(gray.max() - gray.min()) < 10.0:
        return []
    gray_sq = gray * gray
    bgr_f = work_tray_bgr.astype(np.float32)
    has_occlusion, occlusion_mask = _detect_tray_green_bar_occlusion(work_tray_bgr, work_frame_h)
    valid_img = np.float32(~occlusion_mask) if has_occlusion else None

    # PoE 地图交互卡片下方快捷通货图标高度约占画面高度的 0.032 ~ 0.039（1080p: ~34-40px, 4K: ~68-78px）
    expected = max(20, int(round(work_frame_h * 0.0355)))
    min_size = max(18, int(round(expected * 0.76)))
    max_size = min(height - 1, max(min_size + 4, int(round(expected * 1.26))))
    if max_size < min_size:
        return []

    use_narrow_scale = (
        work_hint_icon_size is not None
        and min_size <= int(round(work_hint_icon_size)) <= max_size
    )
    if use_narrow_scale:
        hint_sz = int(round(work_hint_icon_size))
        # 优先扫上轮锁定的 hint_sz（命中 >=0.90 即刻短路返回），未命中再扩到 hint_sz±3 配合 fine±2
        # 覆盖 hint_sz±5（4K 等效 ±10px），兼顾极速单尺与跨通货尺寸差兼容。
        coarse_step = 2
        coarse_sizes = [hint_sz]
        for cand_sz in (max(min_size, hint_sz - 3), min(max_size, hint_sz + 3)):
            if cand_sz not in coarse_sizes:
                coarse_sizes.append(cand_sz)
    else:
        coarse_step = max(2, int(round((max_size - min_size) / 6.0)))
        coarse_sizes = list(range(min_size, max_size + 1, coarse_step))
        if coarse_sizes[-1] != max_size:
            coarse_sizes.append(max_size)

    templates = load_currency_templates(asset_dir_str)
    if priority_keys:
        prio = {str(k).strip().lower() for k in priority_keys if str(k or "").strip()}
        if prio:
            templates = tuple(sorted(templates, key=lambda item: (0 if item[0] in prio else 1)))
    workers = min(4, max(1, (os.cpu_count() or 1) // 2)) if workers is None else workers

    edge_plane = _compute_sobel_mag(gray) if fx_fallback else None
    edge_sq = (edge_plane * edge_plane) if edge_plane is not None else None

    def scan_template(item: tuple[str, str, np.ndarray], *, use_fx: bool = False) -> list[dict[str, Any]]:
        key, name, art = item
        found_local: list[dict[str, Any]] = []
        coarse_peak_thr = 0.66 if use_fx else 0.70
        fine_gray_thr = 0.78 if use_fx else 0.84
        fx_min_sz = max(min_size, int(round(expected * 0.82)))
        fx_max_sz = min(max_size, int(round(expected * 1.18)))
        for size in coarse_sizes:
            if use_fx and not (fx_min_sz - coarse_step <= size <= fx_max_sz + coarse_step):
                continue
            tw = max(8, int(round(size * art.shape[1] / art.shape[0])))
            if tw >= width or size >= height:
                continue
            if has_occlusion and valid_img is not None and not use_fx:
                tw, mask, tmpl_gray, _ = _scaled_currency_template_planes(key, size, asset_dir_str)
                if int(np.count_nonzero(mask)) < 40:
                    continue
                score_map = _masked_ncc_with_image_valid(gray, valid_img, tmpl_gray, mask, min_valid_ratio=0.55)
            else:
                tw, mask, gray_stats, _ = _scaled_currency_template(key, size, asset_dir_str)
                if int(np.count_nonzero(mask)) < 40:
                    continue
                score_map = _masked_ncc_single(gray, gray_sq, mask, gray_stats)
            for _ in range(8):
                _, peak, _, (px, py) = cv2.minMaxLoc(score_map)
                if peak < coarse_peak_thr:
                    break
                left = max(0, px - 6)
                top = max(0, py - 6)
                right = min(width, px + tw + 7)
                bottom = min(height, py + size + 7)
                local_gray = gray[top:bottom, left:right]
                local_sq = gray_sq[top:bottom, left:right]
                local_valid = valid_img[top:bottom, left:right] if (has_occlusion and valid_img is not None) else None
                best_fine = None
                fine_lo = max(min_size, size - coarse_step)
                fine_hi = min(max_size, size + coarse_step)
                for fine_size in range(fine_lo, fine_hi + 1):
                    if use_fx and not (fx_min_sz <= fine_size <= fx_max_sz):
                        continue
                    if has_occlusion and local_valid is not None and not use_fx:
                        fw, fmask, ft_gray, ft_bgr = _scaled_currency_template_planes(key, fine_size, asset_dir_str)
                        if fw > local_gray.shape[1] or fine_size > local_gray.shape[0]:
                            continue
                        fine_map = _masked_ncc_with_image_valid(
                            local_gray, local_valid, ft_gray, fmask, min_valid_ratio=0.55
                        )
                        _, gray_conf, _, (fx, fy) = cv2.minMaxLoc(fine_map)
                        if gray_conf < fine_gray_thr:
                            continue
                        rx = left + fx
                        ry = top + fy
                        patch_bgr = bgr_f[ry : ry + fine_size, rx : rx + fw]
                        patch_valid = valid_img[ry : ry + fine_size, rx : rx + fw]
                        color_conf = _color_ncc_dynamic(
                            patch_bgr, patch_valid, ft_bgr, fmask, min_valid_ratio=0.55
                        )
                    else:
                        fw, fmask, fg_stats, fbgr_stats = _scaled_currency_template(key, fine_size, asset_dir_str)
                        if fw > local_gray.shape[1] or fine_size > local_gray.shape[0]:
                            continue
                        fine_map = _masked_ncc_single(local_gray, local_sq, fmask, fg_stats)
                        _, gray_conf, _, (fx, fy) = cv2.minMaxLoc(fine_map)
                        if gray_conf < fine_gray_thr:
                            continue
                        rx = left + fx
                        ry = top + fy
                        patch_bgr = bgr_f[ry : ry + fine_size, rx : rx + fw]
                        color_conf = _color_ncc_at(patch_bgr, fmask, fbgr_stats)

                    edge_conf = 0.0
                    if use_fx and edge_plane is not None and edge_sq is not None:
                        _ew, inner_mask, edge_stats = _scaled_currency_template_edge(key, fine_size, asset_dir_str)
                        patch_edge = edge_plane[ry : ry + fine_size, rx : rx + fw]
                        patch_edge_sq = edge_sq[ry : ry + fine_size, rx : rx + fw]
                        edge_res = _masked_ncc_single(patch_edge, patch_edge_sq, inner_mask, edge_stats)
                        edge_conf = float(edge_res[0, 0]) if edge_res.size else 0.0
                        combined = 0.45 * float(gray_conf) + 0.40 * edge_conf + 0.15 * max(0.0, float(color_conf))
                        if combined < 0.80 or edge_conf < 0.72 or color_conf < 0.56:
                            continue
                    else:
                        combined = 0.55 * float(gray_conf) + 0.45 * float(color_conf)
                        if combined < 0.85 or color_conf < 0.78:
                            continue
                    if not _has_dark_currency_slot(
                        gray,
                        rx,
                        ry,
                        fw,
                        fine_size,
                        combined=combined,
                        color_conf=color_conf,
                        edge_conf=edge_conf,
                        fx_mode=use_fx,
                        occlusion_mask=occlusion_mask if (has_occlusion and not use_fx) else None,
                    ):
                        continue
                    if best_fine is None or combined > best_fine["confidence"]:
                        best_fine = {
                            "key": key,
                            "name": name,
                            "confidence": round(combined, 4),
                            "grayConfidence": round(float(gray_conf), 4),
                            "colorConfidence": round(float(color_conf), 4),
                            **({"edgeConfidence": round(edge_conf, 4), "fxMatched": True} if use_fx else {}),
                            "iconSize": int(fine_size),
                            "region": {
                                "x": int(rx),
                                "y": int(ry),
                                "width": int(fw),
                                "height": int(fine_size),
                            },
                        }
                if best_fine is not None:
                    found_local.append(best_fine)
                score_map[
                    max(0, py - size // 2) : py + size // 2 + 1,
                    max(0, px - tw // 2) : px + tw // 2 + 1,
                ] = 0.0
            if use_narrow_scale and any(float(c.get("confidence") or 0.0) >= (0.86 if use_fx else 0.90) for c in found_local):
                break
        return found_local

    def _run_pass(*, use_fx: bool) -> list[dict[str, Any]]:
        if stop_after_first and not use_fx:
            out: list[dict[str, Any]] = []
            for item in templates:
                found_group = scan_template(item, use_fx=False)
                if found_group:
                    out.extend(found_group)
                    if any(
                        float(c.get("confidence") or 0.0) >= 0.88 and float(c.get("colorConfidence") or 0.0) >= 0.80
                        for c in found_group
                    ):
                        break
            return out
        if workers > 1:
            executor = _get_icon_scan_executor(workers)
            return [cand for group in executor.map(lambda it: scan_template(it, use_fx=use_fx), templates) for cand in group]
        return [cand for item in templates for cand in scan_template(item, use_fx=use_fx)]

    candidates = _run_pass(use_fx=False)
    used_fx_pass = False
    if fx_fallback:
        found_keys_primary = {str(c.get("key") or "") for c in candidates}
        need_fx_merge = not candidates
        if not need_fx_merge and priority_keys:
            want_keys = {str(k).strip().lower() for k in priority_keys if str(k or "").strip()}
            if want_keys and not (want_keys & found_keys_primary):
                need_fx_merge = True
        if need_fx_merge:
            fx_candidates = _run_pass(use_fx=True)
            if not candidates:
                candidates = fx_candidates
                used_fx_pass = True
            elif fx_candidates:
                # 仅合并未被常规 pass 命中的额外槽位（避免覆盖高置信常规匹配，专治重铸石露出但混沌石被光效遮挡）
                for fc in fx_candidates:
                    if str(fc.get("key") or "") not in found_keys_primary:
                        candidates.append(fc)
                used_fx_pass = True

    candidates.sort(key=lambda item: item["confidence"], reverse=True)
    accepted: list[dict[str, Any]] = []
    min_rival_gap = 0.035 if used_fx_pass else 0.03
    high_conf_bypass = 0.86 if used_fx_pass else 0.92
    while candidates:
        best = candidates.pop(0)
        br = best["region"]
        bcx = br["x"] + br["width"] / 2.0
        bcy = br["y"] + br["height"] / 2.0

        def overlaps(other: dict[str, Any]) -> bool:
            orr = other["region"]
            ocx = orr["x"] + orr["width"] / 2.0
            ocy = orr["y"] + orr["height"] / 2.0
            return (
                abs(bcx - ocx) < max(br["width"], orr["width"]) * 0.55
                and abs(bcy - ocy) < max(br["height"], orr["height"]) * 0.55
            )

        group = [item for item in candidates if overlaps(item)]
        candidates = [item for item in candidates if not overlaps(item)]
        rival = max((item["confidence"] for item in group if item["key"] != best["key"]), default=0.0)
        if best["confidence"] - rival >= min_rival_gap or best["confidence"] >= high_conf_bypass:
            accepted.append(best)

    # 只保留水平排成一行的主通货栏（排除偶发上下噪点）
    if len(accepted) > 1:
        median_y = float(np.median([item["region"]["y"] + item["region"]["height"] / 2.0 for item in accepted]))
        accepted = [
            item
            for item in accepted
            if abs((item["region"]["y"] + item["region"]["height"] / 2.0) - median_y) <= max(14.0, expected * 0.65)
        ]

    accepted.sort(key=lambda item: item["region"]["x"])
    accepted = accepted[:10]
    if tray_scale < 0.999 and accepted:
        inv_sx = orig_width / float(width)
        inv_sy = orig_height / float(height)
        for item in accepted:
            ir = item["region"]
            rx = max(0, min(orig_width - 1, int(round(ir["x"] * inv_sx))))
            ry = max(0, min(orig_height - 1, int(round(ir["y"] * inv_sy))))
            rw = max(1, min(orig_width - rx, int(round(ir["width"] * inv_sx))))
            rh = max(1, min(orig_height - ry, int(round(ir["height"] * inv_sy))))
            item["region"] = {"x": rx, "y": ry, "width": rw, "height": rh}
            item["iconSize"] = max(1, int(round(item["iconSize"] * inv_sy)))
    return accepted


def verify_currency_icon_at(
    patch_bgr: np.ndarray,
    currency_key: str,
    *,
    frame_height: int,
    expected_icon_size: int | None = None,
    asset_dir_str: str | None = None,
) -> tuple[bool, float, tuple[int, int] | None]:
    """极速复验极小局部截图中心附近是否仍稳稳存在目标通货图标（耗时 ~1-2ms），杜绝 OCR 期间卡片伸缩导致点歪误开玩法。"""
    if patch_bgr is None or patch_bgr.size == 0 or not currency_key:
        return False, 0.0, None
    orig_h, orig_w = patch_bgr.shape[:2]
    if orig_h < 20 or orig_w < 20:
        return False, 0.0, None
    key = str(currency_key).strip().lower()
    templates = load_currency_templates(asset_dir_str)
    if not any(item[0] == key for item in templates):
        return False, 0.0, None

    scale = 1.0
    work_bgr = patch_bgr
    work_h_ref = int(frame_height)
    work_hint = expected_icon_size
    if frame_height > 1440:
        scale = 1080.0 / float(frame_height)
        sw = max(20, int(round(orig_w * scale)))
        sh = max(20, int(round(orig_h * scale)))
        if sw < orig_w and sh < orig_h:
            work_bgr = cv2.resize(patch_bgr, (sw, sh), interpolation=cv2.INTER_AREA)
            work_h_ref = max(1, int(round(frame_height * scale)))
            if expected_icon_size is not None:
                work_hint = max(16, int(round(float(expected_icon_size) * scale)))
        else:
            scale = 1.0

    ph, pw = work_bgr.shape[:2]
    expected = (
        int(round(work_hint))
        if work_hint is not None
        else max(20, int(round(work_h_ref * 0.0355)))
    )
    min_sz = max(16, expected - 3)
    max_sz = min(ph - 1, expected + 3)
    if max_sz < min_sz:
        return False, 0.0, None

    gray = cv2.cvtColor(work_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    if float(gray.max() - gray.min()) < 10.0:
        return False, 0.0, None
    gray_sq = gray * gray
    bgr_f = work_bgr.astype(np.float32)

    best_score = 0.0
    best_center: tuple[int, int] | None = None
    best_size = expected
    center_x = pw / 2.0
    center_y = ph / 2.0
    max_drift = max(10.0, expected * 0.42)

    sizes = [expected] + [s for s in range(min_sz, max_sz + 1) if s != expected]
    for sz in sizes:
        tw, mask, g_stats, bgr_stats = _scaled_currency_template(key, sz, asset_dir_str)
        if tw >= pw or sz >= ph or int(np.count_nonzero(mask)) < 40:
            continue
        score_map = _masked_ncc_single(gray, gray_sq, mask, g_stats)
        if score_map.size == 0:
            continue
        _, gray_conf, _, (px, py) = cv2.minMaxLoc(score_map)
        if gray_conf < 0.72:
            continue
        cx = px + tw / 2.0
        cy = py + sz / 2.0
        if abs(cx - center_x) > max_drift or abs(cy - center_y) > max_drift:
            continue
        patch_icon = bgr_f[py : py + sz, px : px + tw]
        color_conf = _color_ncc_at(patch_icon, mask, bgr_stats)
        combined = 0.55 * float(gray_conf) + 0.45 * float(color_conf)
        if combined > best_score and color_conf >= 0.65:
            best_score = combined
            best_center = (int(round(cx / scale)), int(round(cy / scale)))
            best_size = sz
            if best_score >= 0.86:
                return True, round(best_score, 4), best_center

    if best_score >= 0.78:
        return True, round(best_score, 4), best_center

    # 兼容轻度战斗光效/悬停亮框：补充内部 Sobel 边缘复验（严格限制在中心漂移容差内）
    edge_plane = _compute_sobel_mag(gray)
    edge_sq = edge_plane * edge_plane
    for sz in (best_size, expected):
        tw, mask, g_stats, bgr_stats = _scaled_currency_template(key, sz, asset_dir_str)
        if tw >= pw or sz >= ph or int(np.count_nonzero(mask)) < 40:
            continue
        score_map = _masked_ncc_single(gray, gray_sq, mask, g_stats)
        if score_map.size == 0:
            continue
        _, gray_conf, _, (px, py) = cv2.minMaxLoc(score_map)
        if gray_conf < 0.66:
            continue
        cx = px + tw / 2.0
        cy = py + sz / 2.0
        if abs(cx - center_x) > max_drift or abs(cy - center_y) > max_drift:
            continue
        _ew, inner_mask, edge_stats = _scaled_currency_template_edge(key, sz, asset_dir_str)
        edge_res = _masked_ncc_single(
            edge_plane[py : py + sz, px : px + tw],
            edge_sq[py : py + sz, px : px + tw],
            inner_mask,
            edge_stats,
        )
        edge_conf = float(edge_res[0, 0]) if edge_res.size else 0.0
        color_conf = _color_ncc_at(bgr_f[py : py + sz, px : px + tw], mask, bgr_stats)
        fx_score = 0.45 * float(gray_conf) + 0.40 * edge_conf + 0.15 * max(0.0, float(color_conf))
        if fx_score >= 0.79 and edge_conf >= 0.70 and color_conf >= 0.54:
            return True, round(fx_score, 4), (int(round(cx / scale)), int(round(cy / scale)))

    return False, round(best_score, 4), best_center


def _is_in_hud_exclusion(cx: float, cy: float, x2: float, width: int, height: int) -> bool:
    """排除屏幕顶部 BUFF、右上地图词缀面板、左下血球药水栏、右下蓝球技能与计数 HUD。"""
    nx = cx / max(1, width)
    ny = cy / max(1, height)
    nx2 = x2 / max(1, width)
    if ny < 0.115 or ny > 0.79:
        return True
    if nx > 0.835 and ny < 0.56:
        return True
    if nx2 > 0.982:
        return True
    if nx < 0.28 and ny > 0.74:
        return True
    if nx > 0.73 and ny > 0.72:
        return True
    return False


def _ui_ref_width(full_w: int, full_h: int) -> int:
    """按 PoE 1 高度等比缩放规律计算 16:9 等效参考宽度（21:9 带鱼屏回落至 H*16/9，防窄白卡被宽屏 min_valid_w 误拒）。"""
    return max(1, min(int(full_w), int(round(float(full_h) * 16.0 / 9.0))))


def _ui_equiv_16_9_width(full_h: int) -> int:
    """按高度 H 计算等效 16:9 UI 参考宽度（16:10 / 窗口化窄屏允许宽庄园卡突破 full_w * 0.40 上限）。"""
    return max(1, int(round(float(full_h) * 16.0 / 9.0)))


def _compute_solid_green_bar_mask(
    green_raw: np.ndarray,
    *,
    ref_height: int | None = None,
) -> np.ndarray:
    """结合细长实心水平条形态学开运算与连通域长宽比/高度约束识别真召唤物绿血条，
    严格保护染色补丁绿字（镂空细笔画）与庄园绿地透底（大面积/非细长条色块）不被误涂黑。"""
    if green_raw is None or green_raw.size == 0 or not np.any(green_raw):
        return np.zeros_like(green_raw, dtype=bool)
    bh = green_raw.shape[0]
    scale_h = float(ref_height) if (ref_height and ref_height > 0) else float(max(bh * 4, 480))
    min_bar_w = max(12, int(round(scale_h * 0.013)))
    max_bar_h = max(14, int(round(scale_h * 0.018)))
    k_open = cv2.getStructuringElement(cv2.MORPH_RECT, (min_bar_w, 2))
    raw_u8 = green_raw.view(np.uint8) * 255
    # 偶数核高 (2) 必须显式对称 anchor=(0,0) 腐蚀 + anchor=(min_bar_w-1,1) 膨胀，避免 OpenCV MORPH_OPEN 默认锚点引发 1px 下移啃噬邻接词缀
    eroded = cv2.erode(raw_u8, k_open, anchor=(0, 0))
    opened = cv2.dilate(eroded, k_open, anchor=(min_bar_w - 1, 1))
    if int(np.count_nonzero(opened)) < max(24, min_bar_w * 2):
        return np.zeros_like(green_raw, dtype=bool)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(opened, connectivity=8)
    out = np.zeros_like(green_raw, dtype=bool)
    for idx in range(1, num_labels):
        x = int(stats[idx, cv2.CC_STAT_LEFT])
        y = int(stats[idx, cv2.CC_STAT_TOP])
        cw = int(stats[idx, cv2.CC_STAT_WIDTH])
        ch = int(stats[idx, cv2.CC_STAT_HEIGHT])
        area = int(stats[idx, cv2.CC_STAT_AREA])
        if (
            cw >= min_bar_w
            and ch <= max_bar_h
            and cw >= max(min_bar_w, int(round(ch * 1.8)))
            and area >= min_bar_w * 2
        ):
            out[y : y + ch, x : x + cw] |= (labels[y : y + ch, x : x + cw] == idx) & green_raw[y : y + ch, x : x + cw]
    return out


def _compute_solid_red_bar_mask(
    red_seed: np.ndarray,
    max_ch: np.ndarray,
    *,
    ref_height: int | None = None,
) -> np.ndarray:
    """结合低绿红种子、归一化形态学尺寸与连通域长宽比/矩形填充/邻接边框识别真敌方红血条，严格保护离散红字与金橙词缀。"""
    if red_seed is None or red_seed.size == 0 or not np.any(red_seed):
        return np.zeros_like(red_seed, dtype=bool)
    bh, bw = red_seed.shape[:2]
    scale_h = float(ref_height) if (ref_height and ref_height > 0) else float(max(bh * 4, 480))
    # 核与几何阈值按工作图高度自适应（兼容 1080p / 1150p 归一化工作图 / 4K 原图）
    # 常规/半遮血条放宽至长宽比 >= 2.2；同时支持 1080p 下的短残血条（如 12x10 / 20x10 高实心矩形块），
    # 离散红字（「未鉴定」「已腐化」）笔画镂空填充率低且无连续多行实心满宽，严格受保护。
    min_bar_w = max(14, int(round(scale_h * 0.0135)))
    min_short_bar_w = max(10, int(round(scale_h * 0.0092)))
    max_bar_h = max(14, int(round(scale_h * 0.018)))
    min_bar_h = 3

    seed_u8 = red_seed.view(np.uint8) * 255
    # 轻微水平闭运算连接抗锯齿或残血细微断裂，但不粘连上下相邻文字行
    closed_u8 = cv2.morphologyEx(
        seed_u8,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_RECT, (3, 1)),
    )
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(closed_u8, connectivity=8)
    out = np.zeros_like(red_seed, dtype=bool)
    if num_labels <= 1:
        return out

    for lbl in range(1, num_labels):
        x = int(stats[lbl, cv2.CC_STAT_LEFT])
        y = int(stats[lbl, cv2.CC_STAT_TOP])
        w = int(stats[lbl, cv2.CC_STAT_WIDTH])
        h = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        if w < min_short_bar_w or h < min_bar_h or h > max_bar_h:
            continue
        aspect = w / float(max(1, h))
        fill_ratio = area / float(max(1, w * h))
        comp_seed = red_seed[y : y + h, x : x + w]
        row_runs = [_row_max_true_run(comp_seed[r_idx]) for r_idx in range(h)]
        max_h_run = max(row_runs) if row_runs else 0

        # 检查紧邻血条上下 2px 是否存在暗/灰血条边框（提升暗红/半透明/残血条召回率）
        has_bar_frame = False
        if y >= 1 and y + h < bh:
            top_strip = max_ch[max(0, y - 2) : y, x : x + w]
            bot_strip = max_ch[y + h : min(bh, y + h + 2), x : x + w]
            if top_strip.size > 0 and bot_strip.size > 0:
                has_bar_frame = bool(
                    float(np.mean(top_strip <= 95)) >= 0.55 and float(np.mean(bot_strip <= 95)) >= 0.55
                )

        is_regular_bar = False
        if w >= min_bar_w and aspect >= 2.2:
            solid_rows = sum(1 for run in row_runs if run >= max(min_bar_w, int(round(w * 0.65))))
            min_fill = 0.54 if has_bar_frame else 0.64
            if max_h_run >= min_bar_w and solid_rows >= 2 and fill_ratio >= min_fill:
                is_regular_bar = True

        # 短残血条判定（如 12x10 / 20x10 敌方残血条）：必须是高度实心的紧凑红矩形（绝不误伤镂空红字笔画）
        is_short_residual_bar = False
        if not is_regular_bar and w >= min_short_bar_w and h >= 5 and aspect >= 1.0:
            short_run_thr = max(min_short_bar_w, int(round(w * 0.78)))
            short_solid_rows = sum(1 for run in row_runs if run >= short_run_thr)
            min_short_rows = max(4, int(round(h * 0.65)))
            if fill_ratio >= 0.78 and max_h_run >= short_run_thr and short_solid_rows >= min_short_rows:
                is_short_residual_bar = True

        if not is_regular_bar and not is_short_residual_bar:
            continue
        out[y : y + h, x : x + w] |= (labels[y : y + h, x : x + w] == lbl) & red_seed[y : y + h, x : x + w]
    return out


def _compute_body_color_masks(image_bgr: np.ndarray, *, ref_height: int | None = None) -> dict[str, np.ndarray]:
    """统一计算 PoE 卡片正文内的多色词缀文字掩膜与外部血条/护盾条掩膜（全 uint8 OpenCV 向量化，精准区分红血条与金橙高价值词缀）。"""
    b, g, r = cv2.split(image_bgr)
    max_ch = cv2.max(cv2.max(b, g), r)
    min_ch = cv2.min(cv2.min(b, g), r)

    b_sub_r = cv2.subtract(b, r)
    b_sub_g = cv2.subtract(b, g)
    g_sub_r = cv2.subtract(g, r)
    g_sub_b = cv2.subtract(g, b)
    r_sub_g = cv2.subtract(r, g)
    r_sub_b = cv2.subtract(r, b)

    # 1. 标准蓝紫 / 浅蓝工艺色词缀
    blue_text = (b >= 100) & (b_sub_r >= 12) & (b_sub_g >= 12)

    # 2. 外部干扰血条：召唤物细长实心绿血条、紧邻护盾条/实心青条、敌方实心水平红血条
    green_raw = (g >= 85) & (g_sub_r >= 18) & (g_sub_b >= 6)
    green_bar = _compute_solid_green_bar_mask(green_raw, ref_height=ref_height)
    # 红色低绿种子：真敌方红血条（含暗红/半透明红）与「未鉴定/已腐化」鲜红字均满足低绿分量（G/R <= 0.58 且 G-B <= 30），
    # 彻底排除九头蛇等金/橙高价值词缀（如 R=188, G=145, B=70 -> G/R=0.77, G-B=75）！
    r_i16 = r.astype(np.int16)
    g_i16 = g.astype(np.int16)
    low_green_red = (g_sub_b <= 30) & (g_i16 * 100 <= r_i16 * 58)
    red_raw = (r >= 105) & (r_sub_g >= 42) & (r_sub_b >= 42) & low_green_red
    solid_red_bar = _compute_solid_red_bar_mask(red_raw, max_ch, ref_height=ref_height)

    cyan_es_raw = (b >= 95) & (g >= 95) & (g_sub_r >= 14) & (r <= 155) & (~blue_text)
    if np.any(cyan_es_raw):
        solid_cyan_bar = (
            cv2.morphologyEx(
                cyan_es_raw.view(np.uint8) * 255,
                cv2.MORPH_OPEN,
                cv2.getStructuringElement(cv2.MORPH_RECT, (14, 3)),
            )
            > 0
        )
    else:
        solid_cyan_bar = np.zeros_like(cyan_es_raw)

    if np.any(green_bar) and np.any(cyan_es_raw):
        near_green = (
            cv2.dilate(
                green_bar.view(np.uint8) * 255,
                cv2.getStructuringElement(cv2.MORPH_RECT, (5, 11)),
            )
            > 0
        )
        cyan_es = (near_green & cyan_es_raw) | solid_cyan_bar
    else:
        cyan_es = solid_cyan_bar

    health_bar_pix = green_bar | cyan_es | solid_red_bar
    not_bar = ~health_bar_pix
    not_blue_or_bar = (~blue_text) & not_bar

    # 3. 鲜红字与各类特殊颜色词缀字体（严格排除血条/护盾条）
    red_text = red_raw & (~solid_red_bar)
    gold_text = (r >= 115) & (g >= 68) & (r_sub_b >= 22) & (g_sub_r <= 15) & not_bar
    orange_text = (r >= 115) & (g >= 50) & (r_sub_g >= 25) & (r_sub_b >= 40) & not_bar
    purple_text = (
        (r >= 95)
        & (b >= 105)
        & (cv2.subtract(cv2.max(r, b), g) >= 20)
        & not_blue_or_bar
    )
    cyan_text = (
        (b >= 105)
        & (g >= 105)
        & (cv2.subtract(cv2.min(b, g), r) >= 20)
        & not_blue_or_bar
    )
    white_text = (
        (r >= 105)
        & (g >= 105)
        & (b >= 105)
        & (cv2.subtract(max_ch, min_ch) <= 32)
        & not_bar
    )
    # 非细长血条的绿色像素（如染色补丁绿字、庄园绿地透底）不涂黑，纳入 special_color_text 正常参与切行与 OCR
    green_text = green_raw & not_bar
    special_color_text = (gold_text | orange_text | purple_text | cyan_text | white_text | green_text) & not_bar
    body_text_union = (blue_text | red_text | special_color_text) & not_bar

    return {
        "b": b,
        "g": g,
        "r": r,
        "max_ch": max_ch,
        "min_ch": min_ch,
        "blue_text": blue_text,
        "red_text": red_text,
        "gold_text": gold_text,
        "orange_text": orange_text,
        "purple_text": purple_text,
        "cyan_text": cyan_text,
        "white_text": white_text,
        "green_text": green_text,
        "special_color_text": special_color_text,
        "body_text_union": body_text_union,
        "green_bar": green_bar,
        "cyan_es": cyan_es,
        "solid_red_bar": solid_red_bar,
        "health_bar_pix": health_bar_pix,
    }


def _row_max_true_run(row_bool: np.ndarray) -> int:
    if row_bool.size == 0 or not bool(np.any(row_bool)):
        return 0
    padded = np.concatenate(([False], row_bool, [False]))
    diffs = np.diff(padded.astype(np.int8))
    starts = np.flatnonzero(diffs == 1)
    ends = np.flatnonzero(diffs == -1)
    return int((ends - starts).max()) if starts.size else 0


def _card_foreground_mask(
    image_bgr: np.ndarray,
    *,
    masks: dict[str, np.ndarray] | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """构建卡片纯黑正文底掩膜、词缀多色文字掩膜和标题边框亮色掩膜。"""
    if masks is None:
        masks = _compute_body_color_masks(image_bgr)
    r = masks["r"]
    g = masks["g"]
    b = masks["b"]
    max_ch = masks["max_ch"]

    # PoE 地图交互卡片正文盒为极深半透明暗黑背景（在亮沙地/技能特效叠加下亮度约 15~44）
    dark_bg = max_ch <= 44
    blue_text = masks["blue_text"]
    # 全屏范围仅对严格鲜红字放行（含低绿分量门限，排除橙红特效/金橙词缀）；暗金/橙/紫粉/青等彩色特殊词缀限定在极纯黑正文底（max_ch <= 24）邻域内纳入，
    # 且剥离长水平标题栏边框线，避免把金色/银色标题栏框或暗色地面场景误吸进 text_mask
    red_text_strict = (
        (r >= 135)
        & (cv2.subtract(r, g) >= 80)
        & (cv2.subtract(r, b) >= 80)
        & (cv2.subtract(g, b) <= 30)
        & (~masks["solid_red_bar"])
    )
    pure_dark = max_ch <= 24
    near_pure_dark = (
        cv2.dilate(
            np.uint8(pure_dark) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (7, 5)),
        )
        > 0
    )
    chromatic_special = (
        masks["gold_text"]
        | masks["orange_text"]
        | masks["purple_text"]
        | masks["cyan_text"]
    )
    special_cand = near_pure_dark & chromatic_special
    if np.any(special_cand):
        long_h_line = (
            cv2.morphologyEx(
                np.uint8(special_cand) * 255,
                cv2.MORPH_OPEN,
                cv2.getStructuringElement(cv2.MORPH_RECT, (32, 1)),
            )
            > 0
        )
        special_in_dark = special_cand & (~long_h_line)
    else:
        special_in_dark = special_cand

    hsv = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2HSV)
    gold_border = (hsv[:, :, 0] >= 12) & (hsv[:, :, 0] <= 36) & (hsv[:, :, 1] >= 55) & (hsv[:, :, 2] >= 55)
    silver_border = (hsv[:, :, 1] <= 42) & (hsv[:, :, 2] >= 65) & (hsv[:, :, 2] <= 245)
    magic_border = (hsv[:, :, 0] >= 95) & (hsv[:, :, 0] <= 130) & (hsv[:, :, 1] >= 65) & (hsv[:, :, 2] >= 65)
    unique_border = (hsv[:, :, 0] >= 4) & (hsv[:, :, 0] <= 15) & (hsv[:, :, 1] >= 100) & (hsv[:, :, 2] >= 60)

    text_mask = np.uint8(blue_text | red_text_strict | special_in_dark) * 255
    border_mask = np.uint8(gold_border | silver_border | magic_border | unique_border) * 255
    dark_mask = np.uint8(dark_bg) * 255
    return dark_mask, text_mask, border_mask


def _classify_header_band_rarity(band_bgr: np.ndarray) -> tuple[str, dict[str, float]]:
    """在确认纯属标题栏内部的条带中，用高亮文字前景优先 + RGB G/R 比值与 HSV 双维度判定稀有度。

    PoE1 标题文字存在极其稳定的物理色域鸿沟：
    - 稀有 (rare)   亮黄文字 #FFFF77: H≈24~34, V高, G/R≈0.82~1.05（G≈R）
    - 传奇 (unique) 深橙文字 #AF6025: H≈6~16,  S高, G/R≈0.38~0.72, R-G>=28（R 显著高于 G）
    - 魔法 (magic)  蓝紫文字 #8888FF: H≈92~138, B>R+15
    - 普通 (normal) 灰白文字 #C8C8C8: S低
    左右暗金雕花边框天然偏棕橙（H≈12~19, G/R≈0.68~0.78），因此优先采信中央标题文字前景，
    且禁止仅凭偏棕橙的边框反杀存在亮黄文字前景的稀有卡片。
    """
    bh, bw = band_bgr.shape[:2]
    if bh < 6 or bw < 20:
        return "normal", {"rare": 0.0, "unique": 0.0, "magic": 0.0, "normal": 1.0}
    hsv = cv2.cvtColor(band_bgr, cv2.COLOR_BGR2HSV)

    # 中央标题文字区裁掉顶/底约 14% 水平边框线，避免棕金/暗金边框污染文字采样
    text_pad_y = min(max(1, bh // 4), max(2, int(round(bh * 0.14))))
    text_y2 = max(text_pad_y + 3, bh - text_pad_y)
    mid_l = int(bw * 0.14)
    mid_r = max(mid_l + 4, int(bw * 0.86))
    mid_bgr = band_bgr[text_pad_y:text_y2, mid_l:mid_r]
    mid_hsv = hsv[text_pad_y:text_y2, mid_l:mid_r]

    tb = mid_bgr[:, :, 0].astype(np.float32)
    tg = mid_bgr[:, :, 1].astype(np.float32)
    tr = mid_bgr[:, :, 2].astype(np.float32)
    tgr = tg / np.maximum(1.0, tr)
    th, ts, tv = mid_hsv[:, :, 0], mid_hsv[:, :, 1], mid_hsv[:, :, 2]

    # 1. 中央标题文字高亮前景采样：优先高明度核心像素（V>=155）剥离暗金底纹/分隔线；
    #    若高亮像素偏少（如较暗深橙传奇文字 #AF6025 笔画在 V=115~175），自动回退到 V>=115。
    text_hi_mask = tv >= 155
    text_cand_mask = tv >= 115
    min_hi_pixels = max(12, int(round(mid_bgr.shape[0] * mid_bgr.shape[1] * 0.008)))
    use_hi = int(np.count_nonzero(text_hi_mask)) >= min_hi_pixels
    text_fg = text_hi_mask if use_hi else text_cand_mask
    text_total = max(1, int(np.count_nonzero(text_fg)))

    rare_text_pix = (
        (th >= 17)
        & (th <= 37)
        & (ts >= 45)
        & (tgr >= 0.78)
        & (tgr <= 1.18)
        & (tr >= 115.0)
        & (tg >= 105.0)
    )
    rare_text_pure = (
        text_hi_mask
        & (th >= 19)
        & (th <= 37)
        & (ts >= 45)
        & (tgr >= 0.82)
        & (tgr <= 1.16)
        & (tr >= 145.0)
        & (tg >= 135.0)
    )
    unique_text_pix = (
        (th >= 4)
        & (th <= 16)
        & (ts >= 105)
        & (tr >= 105.0)
        & (tgr <= 0.73)
        & ((tr - tg) >= 28.0)
        & ((tr - tb) >= 45.0)
    )
    magic_text_pix = (th >= 92) & (th <= 138) & (ts >= 55) & ((tb - tr) >= 15.0)
    normal_text_pix = ts <= 42

    text_rare = int(np.count_nonzero(text_fg & rare_text_pix)) / text_total
    text_unique = int(np.count_nonzero(text_fg & unique_text_pix)) / text_total
    text_magic = int(np.count_nonzero(text_fg & magic_text_pix)) / text_total
    text_normal = int(np.count_nonzero(text_fg & normal_text_pix)) / text_total

    rare_pure_cnt = int(np.count_nonzero(rare_text_pure))
    hi_total = max(1, int(np.count_nonzero(text_hi_mask)))
    rare_pure_ratio = rare_pure_cnt / hi_total
    has_strong_rare_text = rare_pure_cnt >= max(10, min_hi_pixels // 2) and rare_pure_ratio >= 0.22 and text_rare >= text_unique

    # 2. 左右稀有度装饰花纹区（最左/最右 14%，仅作辅助权重）
    side_pad_y = min(3, max(1, bh // 8))
    side_y2 = max(side_pad_y + 3, bh - side_pad_y)
    side_w = max(8, int(round(bw * 0.14)))
    side_bgr = np.concatenate([band_bgr[side_pad_y:side_y2, :side_w], band_bgr[side_pad_y:side_y2, bw - side_w :]], axis=1)
    side_hsv = np.concatenate([hsv[side_pad_y:side_y2, :side_w], hsv[side_pad_y:side_y2, bw - side_w :]], axis=1)
    sb = side_bgr[:, :, 0].astype(np.float32)
    sg = side_bgr[:, :, 1].astype(np.float32)
    sr = side_bgr[:, :, 2].astype(np.float32)
    sgr = sg / np.maximum(1.0, sr)
    sh, ss, sv = side_hsv[:, :, 0], side_hsv[:, :, 1], side_hsv[:, :, 2]
    side_bright = sv >= 55
    side_total = max(1, int(np.count_nonzero(side_bright)))

    side_rare = int(np.count_nonzero(side_bright & (sh >= 13) & (sh <= 37) & (ss >= 60) & (sgr >= 0.62) & (sgr <= 1.15))) / side_total
    side_unique = int(
        np.count_nonzero(
            side_bright
            & (sh >= 4)
            & (sh <= 13)
            & (ss >= 115)
            & (sgr <= 0.64)
            & ((sr - sg) >= 32.0)
            & ((sr - sb) >= 45.0)
        )
    ) / side_total
    side_magic = int(np.count_nonzero(side_bright & (sh >= 92) & (sh <= 138) & (ss >= 65))) / side_total
    side_normal = int(np.count_nonzero(side_bright & (ss <= 45))) / side_total

    # 标题文字占主导权重（0.80），左右花纹边占辅助权重（0.20）
    text_weight = 0.80 if int(np.count_nonzero(text_fg)) >= 12 else 0.50
    side_weight = 1.0 - text_weight
    if has_strong_rare_text:
        # 已在中央文字区检出清晰纯亮黄文字时，禁止棕金雕花边框拉高 unique 分数
        eff_side_unique = 0.0
    else:
        eff_side_unique = side_unique

    ratios = {
        "rare": text_weight * text_rare + side_weight * side_rare,
        "unique": text_weight * text_unique + side_weight * eff_side_unique,
        "magic": text_weight * text_magic + side_weight * side_magic,
        "normal": text_weight * text_normal + side_weight * side_normal,
    }

    if (
        not has_strong_rare_text
        and ratios["unique"] >= 0.30
        and ratios["unique"] > ratios["rare"]
        and text_unique >= 0.32
        and text_unique > text_rare * 1.25
    ):
        rarity = "unique"
    elif (has_strong_rare_text and ratios["rare"] >= 0.25) or (
        ratios["rare"] >= 0.32 and ratios["rare"] > ratios["normal"] * 1.25
    ):
        rarity = "rare"
    elif ratios["magic"] >= 0.30 and ratios["magic"] > ratios["normal"] * 1.25:
        rarity = "magic"
    else:
        rarity = "normal"
    return rarity, {k: round(float(v), 4) for k, v in ratios.items()}


def _is_double_line_header(
    image_bgr: np.ndarray,
    x1: int,
    x2: int,
    body_y1: int,
    single_h: int,
    double_h: int,
    rarity: str,
) -> bool:
    """判定稀有/传奇标题栏是否为双行标题（如 '歪曲 灌木丛 / 原始根须' vs 单行 '鲜活根须'）。"""
    if rarity not in ("rare", "unique"):
        return False
    upper_y1 = max(0, body_y1 - double_h)
    upper_y2 = max(0, body_y1 - single_h)
    if upper_y2 - upper_y1 < max(8, single_h // 3):
        return False
    upper = image_bgr[upper_y1:upper_y2, x1:x2]
    if upper.size == 0:
        return False
    uh, uw = upper.shape[:2]
    hsv = cv2.cvtColor(upper, cv2.COLOR_BGR2HSV)
    # 1. 双行标题上半部内部是暗底（中段 45 分位亮度 <= 82），但不是全亮天空/沙漠
    mid_v = hsv[:, int(uw * 0.14) : max(int(uw * 0.14) + 4, int(uw * 0.86)), 2]
    if float(np.percentile(mid_v, 45)) > 82.0:
        return False
    # 2. 双行标题上半部左右两侧花纹区也具有对称的金黄/橙色边框特征
    side_w = max(8, int(round(uw * 0.14)))
    left_hsv = hsv[:, :side_w]
    right_hsv = hsv[:, uw - side_w :]
    if rarity == "rare":
        l_match = np.mean((left_hsv[:, :, 0] >= 14) & (left_hsv[:, :, 0] <= 36) & (left_hsv[:, :, 1] >= 55) & (left_hsv[:, :, 2] >= 48))
        r_match = np.mean((right_hsv[:, :, 0] >= 14) & (right_hsv[:, :, 0] <= 36) & (right_hsv[:, :, 1] >= 55) & (right_hsv[:, :, 2] >= 48))
        mid_hsv = hsv[:, int(uw * 0.16) : max(int(uw * 0.16) + 4, int(uw * 0.84))]
        mid_text = np.mean((mid_hsv[:, :, 0] >= 14) & (mid_hsv[:, :, 0] <= 36) & (mid_hsv[:, :, 1] >= 55) & (mid_hsv[:, :, 2] >= 135))
        return float(min(l_match, r_match)) >= 0.08 and (float(max(l_match, r_match)) >= 0.14 or float(mid_text) >= 0.03)
    l_match = np.mean((left_hsv[:, :, 0] >= 4) & (left_hsv[:, :, 0] <= 15) & (left_hsv[:, :, 1] >= 100) & (left_hsv[:, :, 2] >= 50))
    r_match = np.mean((right_hsv[:, :, 0] >= 4) & (right_hsv[:, :, 0] <= 15) & (right_hsv[:, :, 1] >= 100) & (right_hsv[:, :, 2] >= 50))
    return float(min(l_match, r_match)) >= 0.08


def _find_magic_horizontal_border_bands(
    blue_halo_slice: np.ndarray,
    *,
    img_h: int,
) -> list[tuple[int, int]]:
    """检测魔法蓝卡标题栏贯穿全宽的细水平蓝边框行段 [(row_start, row_end), ...]（含端）。"""
    h, w = blue_halo_slice.shape[:2]
    if h < 1 or w < 30:
        return []
    side_w = max(8, int(round(w * 0.14)))
    mid_r = max(side_w + 4, w - side_w)
    full_cov = np.mean(blue_halo_slice, axis=1)
    left_cov = np.mean(blue_halo_slice[:, :side_w], axis=1)
    right_cov = np.mean(blue_halo_slice[:, w - side_w :], axis=1)
    mid_cov = np.mean(blue_halo_slice[:, side_w:mid_r], axis=1)

    is_border = (
        (full_cov >= 0.72)
        & (mid_cov >= 0.70)
        & (np.maximum(left_cov, right_cov) >= 0.65)
        & (np.minimum(left_cov, right_cov) >= 0.35)
    )
    indices = np.flatnonzero(is_border)
    if indices.size == 0:
        return []

    max_band_thick = max(6, int(round(img_h * 0.008)))
    bands: list[tuple[int, int]] = []
    run_start = int(indices[0])
    run_prev = run_start
    for idx in indices[1:]:
        cur = int(idx)
        if cur == run_prev + 1:
            run_prev = cur
        else:
            if (run_prev - run_start + 1) <= max_band_thick:
                bands.append((run_start, run_prev))
            run_start = cur
            run_prev = cur
    if (run_prev - run_start + 1) <= max_band_thick:
        bands.append((run_start, run_prev))
    return bands


def _detect_swallowed_magic_header(
    blue_text: np.ndarray,
    blue_halo: np.ndarray,
    text_union: np.ndarray,
    sl: int,
    sr: int,
    st: int,
    sb: int,
    img_h: int,
) -> int | None:
    """检测并剥离被吞入正文盒顶部的 PoE1 魔法（蓝色）单行标题栏，返回剥离后的真实正文顶边 st。

    魔法蓝卡的上下两条水平蓝框线（贯穿全宽，blue_halo 覆盖率 ~90%~99%）以及居中蓝色标题文字与
    正文蓝紫词缀同色，容易在 _extract_body_box 中被整条吞入正文盒顶部。此处仅依据贯穿全宽的
    蓝框线几何间距 + 内部居中蓝字/左右蓝雕花特征精准分离，绝不误伤白/黄/橙卡片与普通蓝字词缀行。
    """
    bw = sr - sl
    bh = sb - st
    min_hdr_h = max(18, int(round(img_h * 0.022)))
    max_hdr_h = max(44, int(round(img_h * 0.045)))
    min_body_h = max(20, int(round(img_h * 0.022)))
    if bw < 60 or bh < min_hdr_h + min_body_h:
        return None

    top_slack = max(6, int(round(img_h * 0.008)))
    scan_top = max(0, st - top_slack)
    scan_bot = min(sb - min_body_h + 1, st + max_hdr_h + top_slack)
    if scan_bot - scan_top < min_hdr_h:
        return None

    raw_bands = _find_magic_horizontal_border_bands(blue_halo[scan_top:scan_bot, sl:sr], img_h=img_h)
    if not raw_bands:
        return None
    bands = [(r0 + scan_top, r1 + scan_top) for r0, r1 in raw_bands]

    side_w = max(8, int(round(bw * 0.14)))
    inner_l = sl + side_w
    inner_r = max(inner_l + 4, sr - side_w)

    # 1. 优先匹配：顶蓝框线 + 底蓝框线成对出现（间距符合单行标题栏高度）
    for b_idx in range(len(bands) - 1, -1, -1):
        b0, b1 = bands[b_idx]
        new_st = b1 + 1
        if new_st <= st + min_hdr_h - top_slack or new_st > st + max_hdr_h + 4:
            continue
        if sb - new_st < min_body_h:
            continue
        if int(np.count_nonzero(text_union[new_st:sb, sl:sr])) < 16:
            continue
        below_end = min(sb, new_st + 4)
        if below_end > new_st and float(np.mean(blue_halo[new_st:below_end, sl:sr])) > 0.25:
            continue

        for t0, t1 in bands[:b_idx]:
            if t0 > st + top_slack:
                continue
            hdr_h = new_st - t0
            if not (min_hdr_h <= hdr_h <= max_hdr_h):
                continue
            if b0 - (t1 + 1) < 8:
                continue
            interior_halo = blue_halo[t1 + 1 : b0, sl:sr]
            if float(np.percentile(np.mean(interior_halo, axis=1), 25)) >= 0.68:
                continue
            mid_blue = int(np.count_nonzero(blue_text[t1 + 1 : b0, inner_l:inner_r]))
            left_orn = float(np.mean(blue_halo[t1 + 1 : b0, sl : sl + side_w]))
            right_orn = float(np.mean(blue_halo[t1 + 1 : b0, sr - side_w : sr]))
            if mid_blue >= 12 or min(left_orn, right_orn) >= 0.10:
                return int(new_st)

    # 2. 兜底匹配：若顶蓝框线恰好落在粗框之外，仅靠底蓝框线 + 上方对称蓝雕花与居中蓝字剥离
    for b0, b1 in reversed(bands):
        new_st = b1 + 1
        if new_st < st + min_hdr_h - top_slack or new_st > st + max_hdr_h:
            continue
        if sb - new_st < min_body_h or b0 - st < 12:
            continue
        if int(np.count_nonzero(text_union[new_st:sb, sl:sr])) < 16:
            continue
        below_end = min(sb, new_st + 4)
        if below_end > new_st and float(np.mean(blue_halo[new_st:below_end, sl:sr])) > 0.20:
            continue
        interior_halo = blue_halo[st:b0, sl:sr]
        if float(np.percentile(np.mean(interior_halo, axis=1), 25)) >= 0.68:
            continue
        mid_blue = int(np.count_nonzero(blue_text[st:b0, inner_l:inner_r]))
        left_orn = float(np.mean(blue_halo[st:b0, sl : sl + side_w]))
        right_orn = float(np.mean(blue_halo[st:b0, sr - side_w : sr]))
        if mid_blue >= 12 and min(left_orn, right_orn) >= 0.14:
            return int(new_st)

    return None


def _refine_magic_header_top(
    image_bgr: np.ndarray,
    fx1: int,
    fx2: int,
    f_body_y1: int,
    single_h: int,
    full_h: int,
) -> int:
    """若紧贴正文盒上方为魔法蓝卡底蓝框线，向上锁定真实顶蓝框线以精确框定单行蓝卡标题栏。"""
    default_y1 = max(0, f_body_y1 - single_h)
    min_hdr_h = max(18, int(round(full_h * 0.022)))
    max_hdr_h = max(44, int(round(full_h * 0.045)))
    scan_y1 = max(0, f_body_y1 - max_hdr_h - 4)
    if f_body_y1 - scan_y1 < min_hdr_h or fx2 - fx1 < 60:
        return default_y1

    band = image_bgr[scan_y1:f_body_y1, fx1:fx2]
    b = band[:, :, 0].astype(np.int16)
    g = band[:, :, 1].astype(np.int16)
    r = band[:, :, 2].astype(np.int16)
    blue_halo = (b >= 52) & ((b - r) >= 8) & ((b - g) >= 8)
    bands = _find_magic_horizontal_border_bands(blue_halo, img_h=full_h)
    if len(bands) < 2:
        return default_y1

    bh = band.shape[0]
    bot_tol = max(4, int(round(full_h * 0.005)))
    b0, b1 = bands[-1]
    if (bh - 1) - b1 > bot_tol:
        return default_y1

    for t0, _t1 in bands[:-1]:
        hdr_h = bh - t0
        if min_hdr_h <= hdr_h <= max_hdr_h:
            return scan_y1 + t0
    return default_y1


def _find_longest_true_runs_per_row(
    mask_2d: np.ndarray,
    min_len: int,
    max_len: int,
    *,
    max_rows: int | None = None,
) -> list[tuple[int, int, int, int]]:
    """一次性 2D 向量化提取每行最长的 True 连续游程 (row_idx, start_col, end_col, length)。

    等价于逐行 np.concatenate + np.diff + np.flatnonzero + np.argmax，但将 4K 画面下数万次
    Python/NumPy 逐行调用降为单次全局向量扫描，提速 10~20 倍且输出完全一致。
    """
    if mask_2d is None or mask_2d.size == 0 or mask_2d.ndim != 2:
        return []
    sub = mask_2d[:max_rows] if (max_rows is not None and max_rows < mask_2d.shape[0]) else mask_2d
    h, w = sub.shape
    if h <= 0 or w <= 0 or min_len > w:
        return []

    # 预筛总像素不足 min_len 的行，避免在全零/稀疏噪声行上浪费计算
    row_sums = np.count_nonzero(sub, axis=1)
    active_rows = np.flatnonzero(row_sums >= min_len)
    if active_rows.size == 0:
        return []

    active = np.ascontiguousarray(sub[active_rows], dtype=np.bool_)
    ah = active.shape[0]
    stride = w + 2
    padded = np.zeros((ah, stride), dtype=np.bool_)
    padded[:, 1 : w + 1] = active
    flat = padded.ravel()
    changes = np.flatnonzero(flat[1:] != flat[:-1]) + 1
    if changes.size < 2:
        return []

    starts = changes[0::2]
    ends = changes[1::2]
    lengths = ends - starts
    # 每行取最长游程（即使最长游程 > max_len，也必须保持与原逻辑「先取最长游程再判断 min<=len<=max」100% 等价！）
    row_local = starts // stride
    col_starts = (starts % stride) - 1
    col_ends = (ends % stride) - 1

    best_by_row: dict[int, tuple[int, int, int]] = {}
    for rl, cs, ce, ln in zip(row_local.tolist(), col_starts.tolist(), col_ends.tolist(), lengths.tolist()):
        prev = best_by_row.get(rl)
        if prev is None or ln > prev[2]:
            best_by_row[rl] = (cs, ce, ln)

    results: list[tuple[int, int, int, int]] = []
    active_row_list = active_rows.tolist()
    for rl in range(ah):
        best = best_by_row.get(rl)
        if best is not None and min_len <= best[2] <= max_len:
            results.append((active_row_list[rl], best[0], best[1], best[2]))
    return results


def _extract_body_box(
    image_bgr: np.ndarray,
    coarse_box: tuple[int, int, int, int],
    *,
    ref_size: tuple[int, int] | None = None,
    _allow_expand: bool = True,
    dark_threshold: int = 44,
    full_masks: dict[str, np.ndarray] | None = None,
    anchor_y: float | None = None,
) -> tuple[int, int, int, int] | None:
    """从粗轮廓中精确提取纯黑正文盒矩形 (x1, body_y1, x2, body_y2)。

    核心抗干扰设计：
    1. 用中位数/众数水平跨度锁定主正文盒左右边 [sl, sr]，不被侧边粘连的怪物血条黑框拉偏；
    2. 只要行在 [sl, sr] 内覆盖率 >= 85% 即判为有效正文行；
    3. 允许跨过 <= 1.6% H 的正文内部细分隔线，将守卫行与词缀/未鉴定行合并为完整正文盒。
    """
    roi_h, roi_w = image_bgr.shape[:2]
    img_w, img_h = ref_size if ref_size is not None else (roi_w, roi_h)
    x1, y1, x2, y2 = coarse_box
    pad_x = max(6, int(round(img_w * 0.008)))
    pad_y = max(6, int(round(img_h * 0.01)))
    rx1 = max(0, x1 - pad_x)
    ry1 = max(0, y1 - pad_y)
    rx2 = min(roi_w, x2 + pad_x)
    ry2 = min(roi_h, y2 + pad_y)

    roi = image_bgr[ry1:ry2, rx1:rx2]
    if roi.shape[0] < 20 or roi.shape[1] < 80:
        return None

    if full_masks is not None:
        masks = {k: v[ry1:ry2, rx1:rx2] for k, v in full_masks.items()}
    else:
        masks = _compute_body_color_masks(roi)
    b = masks["b"]
    g = masks["g"]
    r = masks["r"]
    max_ch = masks["max_ch"]
    blue_text = masks["blue_text"]
    red_text = masks["red_text"]
    body_text_union = masks["body_text_union"]
    health_bar_pix = masks["health_bar_pix"]
    bar_dil = cv2.dilate(health_bar_pix.view(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))) > 0
    blue_halo = (b >= 52) & (cv2.subtract(b, r) >= 8) & (cv2.subtract(b, g) >= 8)

    # 纯黑/半透明暗底正文盒像素（兼容亮沙地/技能特效透底至 <= 44）+ 局部暗底内的多色词缀文字与 1px 抗锯齿边缘 + 正文内血条补洞
    # 关键防泄漏约束：正文内任意文字（蓝/红/金/橙/紫/青/白）与横穿血条均只允许在暗底邻域内参与构造正文盒，
    # 彻底杜绝卡片外侧红褐色沙地（误命中 red_text / solid_red_bar）或小地图蓝线粘连拉宽卡片并截断下半词缀行！
    dark_thr = max(44, min(78, int(dark_threshold)))
    dark_strict = max_ch <= dark_thr
    near_dark_local = (
        cv2.dilate(
            np.uint8(dark_strict) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (9, 7)),
        )
        > 0
    )
    near_dark_text = (
        cv2.dilate(
            np.uint8(dark_strict) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (11, 9)),
        )
        > 0
    )
    vertical_dark_bridge = (
        cv2.dilate(
            np.uint8(dark_strict) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (3, 19)),
        )
        > 0
    )
    red_strict_text = (
        (r >= 135)
        & (cv2.subtract(r, g) >= 80)
        & (cv2.subtract(r, b) >= 80)
        & (~masks["solid_red_bar"])
    )
    # 剥离亮沙地/雪地/冰岩/紫球地形上的 2D 实心色块，保留 1080p 缩放下细笔画的词缀文字，
    # 防止沙漠碎石暗裂隙与雪地冰岩通过 white_text/gold_text/orange_text/blue_text 与卡片正文左右粘连或拉偏宽度簇。
    k_blob = max(5, int(round(img_h * 0.005)))
    blob_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (k_blob, k_blob))
    dark_dens_k = max(11, int(round(img_h * 0.014))) | 1
    dark_local_dens = cv2.blur(dark_strict.astype(np.float32), (dark_dens_k, dark_dens_k))
    # 卡片正文内部的真实文字（含单测合成实心矩形条）邻域均被暗底包围；卡外雪地/蓝灰冰岩仅借单像素暗裂隙触发 near_dark_local，局部暗底密度极低
    min_text_dark_dens = 0.22 if dark_thr > 44 else 0.28
    in_dark_context = dark_local_dens >= min_text_dark_dens

    terrain_special_text = (
        masks["gold_text"]
        | masks["orange_text"]
        | masks["red_text"]
        | masks["white_text"]
        | masks["cyan_text"]
        | masks["purple_text"]
        | masks["green_text"]
    )
    if np.any(terrain_special_text):
        terrain_blob = cv2.morphologyEx(np.uint8(terrain_special_text) * 255, cv2.MORPH_OPEN, blob_kernel) > 0
        if np.any(terrain_blob):
            terrain_blob_dil = cv2.dilate(np.uint8(terrain_blob) * 255, blob_kernel) > 0
            # 仅剥离处于低暗底密度地形或实心大色块的非文字区域（保护暗底内的合成矩形白/金词缀条）
            strip_terrain = terrain_blob_dil & (~in_dark_context | (~masks["white_text"] & ~masks["cyan_text"] & ~masks["purple_text"]))
            clean_body_text = body_text_union & (~strip_terrain)
        else:
            clean_body_text = body_text_union
    else:
        clean_body_text = body_text_union
    # 卡外亮白雪地/浅灰石板即便边缘紧贴卡片暗边也不得通过 white_text 渗入正文盒
    clean_body_text = clean_body_text & (~(masks["white_text"] & (~in_dark_context)))

    # 剥离卡外蓝灰冰岩/水体（在低暗底密度地形上命中 blue_text），绝不误伤卡片暗底内的真实蓝字（含 5 行密集词缀）或合成蓝条
    blue_dark_ok = dark_local_dens >= (0.16 if dark_thr > 44 else 0.20)
    if np.any(blue_text):
        blue_blob = cv2.morphologyEx(np.uint8(blue_text) * 255, cv2.MORPH_OPEN, blob_kernel) > 0
        clean_blue_text = blue_text & blue_dark_ok & (~(blue_blob & (~in_dark_context)))
    else:
        clean_blue_text = blue_text

    strict_chroma_text = (clean_blue_text | red_strict_text) & near_dark_text & (~health_bar_pix)
    text_in_dark = (
        strict_chroma_text
        | (clean_body_text & near_dark_local & in_dark_context)
    ) & (~health_bar_pix)
    text_dil1 = (
        cv2.dilate(
            np.uint8(text_in_dark) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)),
        )
        > 0
    )
    text_halo = (blue_halo & near_dark_text & in_dark_context) | (text_dil1 & (max_ch >= 39) & (max_ch <= 165) & (~health_bar_pix))
    bar_in_body = bar_dil & vertical_dark_bridge

    body_pix = dark_strict | text_in_dark | text_halo | bar_in_body
    h_kernel_w = min(max(24, int(round(img_w * 0.018))), max(19, roi.shape[1] // 9))
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (h_kernel_w, 1))
    filled = cv2.morphologyEx(np.uint8(body_pix) * 255, cv2.MORPH_CLOSE, h_kernel) > 0

    ui_ref_w = _ui_ref_width(img_w, img_h)
    equiv_16_9_w = _ui_equiv_16_9_width(img_h)
    min_valid_w = max(72, int(round(ui_ref_w * 0.075)))
    max_valid_w = max(min_valid_w + 16, min(int(round(img_w * 0.82)), int(round(equiv_16_9_w * 0.42))))

    def _anchor_body_via_header_band() -> tuple[int, int, int, int] | None:
        """全暗黑地图兜底：当卡片纯黑正文盒与暗黑地面无缝粘连时，通过高对比度标题栏水平带定位真实左右与顶边界。"""
        # 标题栏左右雕花可能含橙金色，此处仅排除纯绿血条而不误删标题栏两端雕花
        green_bar = (g >= 110) & (cv2.subtract(g, r) >= 35) & (cv2.subtract(g, b) >= 25)
        hdr_bright = (max_ch >= 48) & (~green_bar)
        hk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(5, int(round(img_w * 0.004))), 1))
        hdr_closed = cv2.morphologyEx(np.uint8(hdr_bright) * 255, cv2.MORPH_CLOSE, hk) > 0
        min_hdr_h = max(12, int(round(img_h * 0.015)))
        max_hdr_h = max(64, int(round(img_h * 0.068)))
        min_body_h = max(22, int(round(img_h * 0.024)))
        cand_rows = _find_longest_true_runs_per_row(
            hdr_closed,
            min_valid_w,
            max_valid_w,
            max_rows=max(0, roi.shape[0] - min_body_h),
        )
        if len(cand_rows) < min_hdr_h:
            return None

        bands: list[list[tuple[int, int, int, int]]] = []
        for item in cand_rows:
            if (
                bands
                and item[0] - bands[-1][-1][0] <= 3
                and abs(item[3] - bands[-1][-1][3]) <= max(10, int(round(bands[-1][-1][3] * 0.08)))
            ):
                bands[-1].append(item)
            else:
                bands.append([item])

        best_anchor: tuple[float, int, int, int, int] | None = None
        for band in bands:
            bh = band[-1][0] - band[0][0] + 1
            if bh < min_hdr_h or bh > max_hdr_h:
                continue
            h_sl = int(round(float(np.median([row[1] for row in band]))))
            h_sr = int(round(float(np.median([row[2] for row in band]))))
            if h_sr - h_sl < min_valid_w or h_sr - h_sl > max_valid_w:
                continue
            # 确认标题栏左右两端完整落在 ROI 内，避免被局部粗框截断产生半张卡片
            if h_sl < 2 or h_sr > roi.shape[1] - 2:
                continue
            h_st = band[-1][0] + 1
            if h_st + min_body_h >= roi.shape[0]:
                continue
            h_sb = min(roi.shape[0], h_st + max(min_body_h * 2, int(round(img_h * 0.48))))
            probe_end = min(h_sb, h_st + max(min_body_h, int(round(img_h * 0.14))))
            dark_cov = float(np.mean(dark_strict[h_st:probe_end, h_sl:h_sr]))
            if dark_cov < 0.45:
                continue
            inner_l = h_sl + max(4, int(round((h_sr - h_sl) * 0.08)))
            inner_r = max(inner_l + 4, h_sr - max(4, int(round((h_sr - h_sl) * 0.08))))
            txt_px = int(np.count_nonzero(body_text_union[h_st:h_sb, inner_l:inner_r]))
            if txt_px < 12:
                continue
            score = dark_cov * 3.0 + min(txt_px / 600.0, 2.0) + min(bh / float(max_hdr_h), 1.0)
            if best_anchor is None or score > best_anchor[0]:
                best_anchor = (score, h_sl, h_sr, h_st, h_sb)

        if best_anchor is None:
            return None
        return best_anchor[1], best_anchor[2], best_anchor[3], best_anchor[4]

    valid_rows = _find_longest_true_runs_per_row(filled, min_valid_w, max_valid_w)

    def _find_best_width_cluster(pool: list[tuple[int, int, int, int]]) -> list[tuple[int, int, int, int]]:
        if not pool:
            return []
        width_counts: dict[int, int] = {}
        for item in pool:
            w = item[3]
            width_counts[w] = width_counts.get(w, 0) + 1
        unique_widths = sorted(width_counts.keys())
        best_w = unique_widths[0]
        best_total = -1
        for cand_w in unique_widths:
            tol = max(6, int(round(cand_w * 0.035)))
            total = 0
            for uw, cnt in width_counts.items():
                if abs(uw - cand_w) <= tol:
                    total += cnt
            if total > best_total:
                best_total = total
                best_w = cand_w
        best_tol = max(6, int(round(best_w * 0.035)))
        return [row for row in pool if abs(row[3] - best_w) <= best_tol]

    # 2D 高大实心亮块掩膜（提前计算并在后文底边精修中直接复用，0ms 额外开销）：
    # 1080p 真实文字行高仅 10~18px，在 (k_icon_w, k_icon_h) 开运算下严格为 0；
    # 30~44px 通货图标保留实心核心，既防止 5 槽宽通货栏在 1 行极窄保险箱下方抢占宽度簇，又在底边精修中隔离通货图标。
    k_icon_w = max(8, int(round(img_h * 0.008)))
    k_icon_h = max(20, int(round(img_h * 0.019)))
    nt_bright_thr = max(55, dark_thr + 14)
    bright_solid_u8 = cv2.morphologyEx(
        np.uint8((max_ch >= nt_bright_thr) & (~bar_dil)) * 255,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)),
    )
    icon_block_mask = (
        cv2.morphologyEx(
            bright_solid_u8,
            cv2.MORPH_OPEN,
            cv2.getStructuringElement(cv2.MORPH_RECT, (k_icon_w, k_icon_h)),
        )
        > 0
    )
    icon_block_dil = (
        cv2.dilate(
            np.uint8(icon_block_mask) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9)),
        )
        > 0
    )
    icon_slot_dil = (
        cv2.dilate(
            np.uint8(icon_block_mask) * 255,
            cv2.getStructuringElement(cv2.MORPH_RECT, (15, 15)),
        )
        > 0
    )
    icon_in_filled = icon_block_mask & filled
    icon_row_counts = np.count_nonzero(icon_in_filled, axis=1)
    filled_row_counts = np.count_nonzero(filled, axis=1)
    # 5 槽居中通货栏各图标经 (k_icon_w, k_icon_h) 开运算后核心占托盘宽约 20%~28%（1080p 243px 托盘约 49~69px），
    # 而 320~450px 正常卡片正文内的 32~48px 局部透底光斑仅占 ~8%~13%，按 20% 比例门槛即可精准分离两者；
    # 同时若某行在图标外存在大量高纯度词缀文字（占比显著高于单图标边缘残渣），绝不判为通货图标行。
    row_icon_min_px = np.maximum(max(24, k_icon_w * 3), np.rint(filled_row_counts * 0.20).astype(np.int32))
    row_non_icon_chroma = np.count_nonzero(strict_chroma_text & (~icon_slot_dil), axis=1)
    icon_row_raw = (icon_row_counts >= row_icon_min_px) & (
        (row_non_icon_chroma < 4) | (row_non_icon_chroma < np.maximum(8, icon_row_counts // 2))
    )
    if np.any(icon_row_raw):
        pad_icon_r = max(6, k_icon_h // 3)
        icon_row_flag = (
            cv2.dilate(
                np.uint8(icon_row_raw).reshape(-1, 1) * 255,
                cv2.getStructuringElement(cv2.MORPH_RECT, (1, pad_icon_r * 2 + 1)),
            ).ravel()
            > 0
        )
    else:
        icon_row_flag = icon_row_raw

    used_header_anchor = False
    sl = sr = st = sb = 0
    if len(valid_rows) >= 14:
        # 正文盒宽度在绝大多数行里高度一致：优先排除下方高大通货图标槽行，并锁定包含暗底内纯净蓝/红词缀文字的主垂直带与水平重叠行，
        # 彻底隔绝极窄 1 行保险箱下方的宽通货栏、暗色树根/掉落物标签或上方地形建筑抢占宽度簇导致卡片被吞并或左右削边！
        non_icon_valid_rows = [row for row in valid_rows if not bool(icon_row_flag[row[0]])]
        base_valid_rows = non_icon_valid_rows if len(non_icon_valid_rows) >= 14 else valid_rows
        cluster_pool = base_valid_rows
        band_pad = max(20, int(round(img_h * 0.024)))
        chroma_no_icon = strict_chroma_text & (~icon_block_dil) & (~icon_row_flag[:, None])
        chroma_rows = np.flatnonzero(np.count_nonzero(chroma_no_icon, axis=1) >= 3)
        selected_chroma_band = False
        if chroma_rows.size > 0:
            chroma_gap = max(24, int(round(img_h * 0.032)))
            c_segs: list[list[int]] = []
            for r_idx in chroma_rows.tolist():
                if c_segs and r_idx - c_segs[-1][-1] <= chroma_gap:
                    c_segs[-1].append(r_idx)
                else:
                    c_segs.append([r_idx])

            def _chroma_seg_score(seg: list[int]) -> tuple[int, int, int]:
                s0, s1 = seg[0], seg[-1] + 1
                px_cnt = int(np.count_nonzero(chroma_no_icon[s0:s1, :]))
                if anchor_y is not None and len(c_segs) > 1:
                    ay_local = anchor_y - float(ry1)
                    est_top = float(s0) - max(36.0, img_h * 0.052)
                    est_bot = float(s1) + max(48.0, img_h * 0.090)
                    dist = max(0.0, est_top - ay_local, ay_local - est_bot)
                    direct = 1 if dist <= 0.0 else 0
                    bucket = -int(dist // max(8.0, img_h * 0.012))
                    return (direct, bucket, px_cnt)
                return (0, 0, px_cnt)

            best_c_seg = max(c_segs, key=_chroma_seg_score)
            c_s0, c_s1 = best_c_seg[0], best_c_seg[-1] + 1
            c_cols = np.flatnonzero(np.count_nonzero(chroma_no_icon[c_s0:c_s1, :], axis=0) >= 1)
            c_lo = max(0, c_s0 - band_pad)
            c_hi = min(filled.shape[0] - 1, (c_s1 - 1) + band_pad)
            if c_cols.size > 0:
                cx_lo, cx_hi = int(c_cols[0]), int(c_cols[-1])
                chroma_band_rows = [
                    row for row in base_valid_rows
                    if c_lo <= row[0] <= c_hi and row[2] >= cx_lo and row[1] <= cx_hi
                ]
            else:
                chroma_band_rows = [row for row in base_valid_rows if c_lo <= row[0] <= c_hi]
            if len(chroma_band_rows) >= 14:
                cluster_pool = chroma_band_rows
                selected_chroma_band = True

        if not selected_chroma_band:
            roi_text_rows = np.flatnonzero(np.count_nonzero(text_in_dark & (~icon_block_dil), axis=1) >= 3)
            if roi_text_rows.size > 0:
                t_lo = max(0, int(roi_text_rows[0]) - band_pad)
                t_hi = min(filled.shape[0] - 1, int(roi_text_rows[-1]) + band_pad)
                text_band_rows = [row for row in base_valid_rows if t_lo <= row[0] <= t_hi]
                if len(text_band_rows) >= 14:
                    cluster_pool = text_band_rows

        best_cluster = _find_best_width_cluster(cluster_pool)
        if len(best_cluster) < 14 and cluster_pool is not base_valid_rows:
            best_cluster = _find_best_width_cluster(base_valid_rows)
        if len(best_cluster) < 14 and base_valid_rows is not valid_rows:
            best_cluster = _find_best_width_cluster(valid_rows)

        if len(best_cluster) >= 14:
            sl = int(round(float(np.median([row[1] for row in best_cluster]))))
            sr = int(round(float(np.median([row[2] for row in best_cluster]))))

    def _find_sl_sr_via_2d_density() -> tuple[int, int] | None:
        """抗碎石暗裂隙/亮沙粘连兜底：用 2D 局部块密度过滤离散岩石阴影，提取实心矩形正文盒的 [sl, sr]。"""
        kd_w = max(13, int(round(img_w * 0.010))) | 1
        kd_h = max(11, int(round(img_h * 0.014))) | 1
        dens = cv2.blur(body_pix.astype(np.float32), (kd_w, kd_h))
        dens_thr = 0.72 if dark_thr > 44 else 0.76
        solid_2d = dens >= dens_thr
        solid_rows = _find_longest_true_runs_per_row(solid_2d, min_valid_w, max_valid_w)
        if len(solid_rows) < 12:
            return None
        cand_pool = solid_rows
        chroma_rows_d = np.flatnonzero(np.count_nonzero(strict_chroma_text, axis=1) >= 3)
        if chroma_rows_d.size > 0:
            b_pad = max(16, int(round(img_h * 0.020)))
            c_lo = max(0, int(chroma_rows_d[0]) - b_pad)
            c_hi = min(solid_2d.shape[0] - 1, int(chroma_rows_d[-1]) + b_pad)
            chroma_solid = [row for row in solid_rows if c_lo <= row[0] <= c_hi]
            if len(chroma_solid) >= 12:
                cand_pool = chroma_solid
        cl = _find_best_width_cluster(cand_pool)
        if len(cl) < 12 and cand_pool is not solid_rows:
            cl = _find_best_width_cluster(solid_rows)
        if len(cl) < 12:
            return None
        c_sl = int(round(float(np.median([row[1] for row in cl]))))
        c_sr = int(round(float(np.median([row[2] for row in cl]))))
        if c_sr - c_sl < min_valid_w or c_sr - c_sl > max_valid_w:
            return None
        return c_sl, c_sr

    # 全暗背景或碎石暗影粘连兜底：
    # - 暗色调地图（如暮色沙丘 max_ch≈22~42 暗绿地面）下，default dark_thr=44 易把正文纯黑盒（max_ch<=16）
    #   与单侧/双侧暗地粘成一片；优先用纯黑收紧阈值（18/24/30）精准切出卡片正文 [sl, sr]，零开销影响亮背景；
    #   同时强制校验正文文字覆盖率与边界外侧防截断守卫，绝不把半透明卡片叠加亮地/光晕的一侧裁窄截丢数值；
    # - 非全暗背景(roi_dark_ratio<0.55)下常规宽度簇失效或左右边触及内部边界时，尝试 2D 实心密度分离；
    # - 连纯黑收紧都无法分离的全黑地图，放宽至单侧撞边也允许进入标题栏高对比度水平带锚定兜底。
    def _find_sl_sr_via_tight_dark() -> tuple[int, int, int, np.ndarray, np.ndarray] | None:
        if int(np.count_nonzero(text_in_dark)) < 16:
            return None
        # 复用 Item 529 已过滤卡外雪地冰岩的 strict_chroma_text；
        # 若原 [sl, sr] 已因 side_edge_leak 被卡外暗影污染，则放开参考跨度至全 ROI 防截断守卫被误盲。
        strict_chroma_guard = strict_chroma_text
        has_clean_orig_span = (sr - sl) >= min_valid_w and not side_edge_leak
        ref_x1 = sl if has_clean_orig_span else 0
        ref_x2 = sr if has_clean_orig_span else roi.shape[1]
        k_tnear = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 5))
        # 紧致水平闭运算核（<=9px）：卡片正文内部字符已由 t_text/t_halo 覆盖，无需 36px 宽核；
        # 窄核可防止跨过卡片外侧 10~15px 的微亮边缝把远处暗黑地面重新桥接进正文盒！
        t_hk = cv2.getStructuringElement(cv2.MORPH_RECT, (min(9, max(5, int(round(img_w * 0.004)))), 1))
        edge_probe_w = max(8, int(round(img_w * 0.008)))
        for tight_thr in (18, 24, 30):
            t_dark = max_ch <= tight_thr
            t_dark_ratio = float(np.mean(t_dark))
            if t_dark_ratio < 0.04 or t_dark_ratio >= 0.62:
                continue
            t_near = cv2.dilate(np.uint8(t_dark) * 255, k_tnear) > 0
            t_text = text_in_dark & t_near
            t_body = t_dark | t_text | (text_halo & t_near) | (bar_in_body & t_near)
            t_filled = cv2.morphologyEx(np.uint8(t_body) * 255, cv2.MORPH_CLOSE, t_hk) > 0
            t_rows = _find_longest_true_runs_per_row(t_filled, min_valid_w, max_valid_w)
            if len(t_rows) < 14:
                continue
            t_pool = t_rows
            t_text_rows = np.flatnonzero(np.count_nonzero(t_text, axis=1) >= 3)
            if t_text_rows.size > 0:
                t_pad = max(20, int(round(img_h * 0.024)))
                t_lo = max(0, int(t_text_rows[0]) - t_pad)
                t_hi = min(t_filled.shape[0] - 1, int(t_text_rows[-1]) + t_pad)
                tb_rows = [row for row in t_rows if t_lo <= row[0] <= t_hi]
                if len(tb_rows) >= 14:
                    t_pool = tb_rows
            t_cl = _find_best_width_cluster(t_pool)
            if len(t_cl) < 14 and t_pool is not t_rows:
                t_cl = _find_best_width_cluster(t_rows)
            if len(t_cl) < 14:
                continue
            t_sl = int(round(float(np.median([row[1] for row in t_cl]))))
            t_sr = int(round(float(np.median([row[2] for row in t_cl]))))
            if t_sr - t_sl < min_valid_w or t_sr - t_sl > max_valid_w:
                continue
            t_leaks = (rx1 > 0 and t_sl <= 2) or (rx2 < roi_w and t_sr >= roi.shape[1] - 2)
            if t_leaks:
                continue

            # 正文文字覆盖率与新边界外侧连续词缀守卫（P1-F1）：
            # 防止半透明卡片跨明暗背景时亮侧暗底 > tight_thr 导致正文被拦腰裁窄并丢失首尾字符/数值。
            y_pad_g = max(16, int(round(img_h * 0.020)))
            ref_y1 = max(0, min(row[0] for row in t_cl) - y_pad_g)
            ref_y2 = min(roi.shape[0], max(row[0] for row in t_cl) + 1 + y_pad_g)
            # 1) 检查新左右边界外侧紧邻 2~8px 是否存在连续词缀文字被直接切断
            if t_sl > ref_x1 + 2:
                l_out = strict_chroma_guard[ref_y1:ref_y2, max(ref_x1, t_sl - edge_probe_w) : t_sl]
                l_cols = np.count_nonzero(l_out, axis=0)
                if l_cols.size >= 2 and int(np.count_nonzero(l_cols[-2:])) >= 1 and int(np.count_nonzero(l_cols > 0)) >= 3:
                    continue
            if t_sr < ref_x2 - 2:
                r_out = strict_chroma_guard[ref_y1:ref_y2, t_sr : min(ref_x2, t_sr + edge_probe_w)]
                r_cols = np.count_nonzero(r_out, axis=0)
                if r_cols.size >= 2 and int(np.count_nonzero(r_cols[:2])) >= 1 and int(np.count_nonzero(r_cols > 0)) >= 3:
                    continue
            # 2) 检查原参考带内强蓝/红词缀像素保留率 >= 92%（无蓝红词缀时校验 text_in_dark >= 90%）
            ref_chroma_band = strict_chroma_guard[ref_y1:ref_y2, ref_x1:ref_x2]
            ref_chroma_px = int(np.count_nonzero(ref_chroma_band))
            if ref_chroma_px >= 24:
                kept_chroma_px = int(np.count_nonzero(strict_chroma_guard[ref_y1:ref_y2, t_sl:t_sr]))
                if kept_chroma_px < ref_chroma_px * 0.92:
                    continue
            else:
                ref_txt_px = int(np.count_nonzero(text_in_dark[ref_y1:ref_y2, ref_x1:ref_x2]))
                if ref_txt_px >= 16:
                    kept_txt_px = int(np.count_nonzero(text_in_dark[ref_y1:ref_y2, t_sl:t_sr]))
                    if kept_txt_px < ref_txt_px * 0.90:
                        continue
            return t_sl, t_sr, tight_thr, t_filled, t_dark
        return None

    def _has_real_outer_edge_adhesion(t_sl: int, t_sr: int, t_filled: np.ndarray) -> bool:
        """仅当纯 outer_edge_touch 确实发生外侧暗地粘连（脱离贴边侧 + 原宽超限或显著宽于标题栏）时才放行缩窄。"""
        left_touched = sl <= 2
        right_touched = sr >= roi.shape[1] - 2
        detached = (left_touched and t_sl > 2) or (right_touched and t_sr < roi.shape[1] - 2)
        if not detached:
            return False
        orig_w = sr - sl
        if orig_w > max_valid_w:
            return True
        # 比较正文盒上方紧邻标题栏亮框跨度，确认原宽确实被暗地拉宽而非卡片本身紧贴 ROI 边缘
        t_active = np.flatnonzero(np.mean(t_filled[:, t_sl:t_sr], axis=1) >= 0.70)
        if t_active.size == 0:
            return False
        est_body_top = int(t_active[0])
        hdr_h_scan = max(24, int(round(img_h * 0.060)))
        hy1 = max(0, est_body_top - hdr_h_scan)
        hy2 = est_body_top
        if hy2 - hy1 < 8:
            return False
        hdr_bright_band = (max_ch[hy1:hy2, sl:sr] >= 48) & (~bar_dil[hy1:hy2, sl:sr])
        hdr_runs = _find_longest_true_runs_per_row(hdr_bright_band, min_valid_w, max_valid_w)
        if len(hdr_runs) < 4:
            return False
        hdr_span = float(np.median([row[3] for row in hdr_runs]))
        return float(orig_w) > hdr_span + max(24.0, img_w * 0.015)

    used_2d_density_lr = False
    used_tight_dark = False
    eff_dark_thr = dark_thr
    roi_dark_ratio = float(np.mean(dark_strict))
    spans_full_roi = roi_dark_ratio >= 0.60 and sr - sl >= roi.shape[1] - 4 and roi.shape[1] > min_valid_w + 16
    side_edge_leak = (rx1 > 0 and sl <= 2) or (rx2 < roi_w and sr >= roi.shape[1] - 2)
    outer_edge_touch = sl <= 2 or sr >= roi.shape[1] - 2
    if dark_thr == 44 and roi_dark_ratio >= 0.35 and (
        sr - sl < min_valid_w or spans_full_roi or side_edge_leak or outer_edge_touch
    ):
        tight_res = _find_sl_sr_via_tight_dark()
        if tight_res is not None:
            t_sl, t_sr, t_thr, t_filled, t_dark = tight_res
            if sr - sl < min_valid_w or spans_full_roi or side_edge_leak:
                accept_tight = True
            else:
                accept_tight = (t_sr - t_sl) <= (sr - sl) - 12 and _has_real_outer_edge_adhesion(t_sl, t_sr, t_filled)
            if accept_tight:
                sl, sr = t_sl, t_sr
                eff_dark_thr = t_thr
                filled = t_filled
                dark_strict = t_dark
                spans_full_roi = False
                side_edge_leak = False
                used_tight_dark = True
    if not used_tight_dark and roi_dark_ratio < 0.55 and (sr - sl < min_valid_w or side_edge_leak):
        dens_lr = _find_sl_sr_via_2d_density()
        if dens_lr is not None:
            d_sl, d_sr = dens_lr
            d_leaks = (rx1 > 0 and d_sl <= 2) or (rx2 < roi_w and d_sr >= roi.shape[1] - 2)
            # 若原 [sl, sr] 有效宽度内包含大量蓝/红词缀文字，而 2D 密度收缩把右侧/左侧词缀文字切掉 >=15%，
            # 说明原粗框偏窄而非碎石粘连，拒绝截断并留给后续 _allow_expand 外扩粗框完整提取卡片！
            drops_card_text = False
            if sr - sl >= min_valid_w and not d_leaks:
                orig_chroma = int(np.count_nonzero(strict_chroma_text[:, sl:sr]))
                if orig_chroma >= 40:
                    kept_chroma = int(np.count_nonzero(strict_chroma_text[:, d_sl:d_sr]))
                    if kept_chroma < orig_chroma * 0.85:
                        drops_card_text = True
            if not d_leaks and not drops_card_text:
                sl, sr = d_sl, d_sr
                spans_full_roi = False
                side_edge_leak = False
                used_2d_density_lr = True
    if sr - sl < min_valid_w or spans_full_roi or (side_edge_leak and roi_dark_ratio >= 0.48):
        anchored = _anchor_body_via_header_band() if roi_dark_ratio >= 0.48 else None
        if anchored is not None:
            sl, sr, st, sb = anchored
            used_header_anchor = True
        elif sr - sl < min_valid_w or spans_full_roi:
            return None

    real_body = (max_ch <= eff_dark_thr) | text_in_dark | text_halo
    used_strict_rocky_trim = used_2d_density_lr
    if not used_header_anchor:
        # 按 [sl, sr] 区间覆盖率筛选所有正文行（向量化一次计算全部行，兼容个别行左侧/右侧粘连血条）
        filled_cov = np.mean(filled[:, sl:sr], axis=1)
        real_cov = np.mean(real_body[:, sl:sr], axis=1)
        filled_thr = 0.74 if dark_thr > 44 else 0.84
        max_gap = max(16, int(round(img_h * 0.022)))
        min_seg_h = max(22, int(round(img_h * 0.024)))

        # 仅在 [sl:sr] 宽度内检查高占比通货图标行（按卡宽 20% 比例门槛且排除含大量非图标正文词缀文字的行），
        # 既避免紧邻 1 行极窄卡下方 4px 的 5 槽通货栏被 max_gap 合并进正文，又防止 2~4 行卡片正文遇局部光斑透底被腰斩！
        seg_body_w = max(1, sr - sl)
        seg_icon_min_px = max(24, k_icon_w * 3, int(round(seg_body_w * 0.20)))
        seg_icon_counts = np.count_nonzero(icon_block_mask[:, sl:sr], axis=1)
        seg_non_icon_text = np.count_nonzero((body_text_union & (~icon_slot_dil))[:, sl:sr], axis=1)
        seg_icon_raw = (seg_icon_counts >= seg_icon_min_px) & (
            (seg_non_icon_text < 4) | (seg_non_icon_text < np.maximum(8, seg_icon_counts // 2))
        )
        if np.any(seg_icon_raw):
            seg_icon_pad = max(4, k_icon_h // 4)
            seg_icon_rows = (
                cv2.dilate(
                    np.uint8(seg_icon_raw).reshape(-1, 1) * 255,
                    cv2.getStructuringElement(cv2.MORPH_RECT, (1, seg_icon_pad * 2 + 1)),
                ).ravel()
                > 0
            )
        else:
            seg_icon_rows = seg_icon_raw

        def _extract_best_segment(r_thr: float) -> tuple[int, int] | None:
            row_ok = (filled_cov >= filled_thr) & (real_cov >= r_thr)
            c_rows = np.flatnonzero(row_ok & (~seg_icon_rows)).tolist()
            if len(c_rows) < 14:
                c_rows = np.flatnonzero(row_ok).tolist()
            if len(c_rows) < 14:
                return None
            segs: list[list[int]] = []
            for r_idx in c_rows:
                if segs and r_idx - segs[-1][-1] <= max_gap:
                    segs[-1].append(r_idx)
                else:
                    segs.append([r_idx])

            def _seg_score(seg: list[int]) -> tuple[int, int, int, int]:
                seg_st, seg_sb = seg[0], seg[-1] + 1
                t_cnt = int(np.count_nonzero(text_in_dark[seg_st:seg_sb, sl:sr]))
                has_text = 1 if t_cnt >= 24 else 0
                if anchor_y is not None and len(segs) > 1:
                    ay_local = anchor_y - float(ry1)
                    est_top = float(seg_st) - max(36.0, img_h * 0.052)
                    est_bot = float(seg_sb) + max(48.0, img_h * 0.090)
                    seg_dist = max(0.0, est_top - ay_local, ay_local - est_bot)
                    direct_hit = 1 if seg_dist <= 0.0 else 0
                    dist_bucket = -int(seg_dist // max(8.0, img_h * 0.012))
                    return (has_text, direct_hit, dist_bucket, t_cnt * 2 + (seg_sb - seg_st))
                return (has_text, 0, 0, t_cnt * 2 + (seg_sb - seg_st))

            b_seg = max(segs, key=_seg_score)
            s_top, s_bot = b_seg[0], b_seg[-1] + 1
            if s_bot - s_top < min_seg_h:
                return None
            return s_top, s_bot

        # 常规高亮透底(dark_thr>44)保持 0.28 容错以兼容条状战斗光效；
        # 仅在已触发 2D 密度分离，或常规阈值导致正文段向上桥接顶部 Buff 栏/触顶异常时，才升至 0.66 剥离碎石桥接。
        base_real_thr = 0.66 if used_2d_density_lr else (0.28 if dark_thr > 44 else 0.35)
        seg_res = _extract_best_segment(base_real_thr)
        if seg_res is not None and dark_thr > 44 and not used_2d_density_lr:
            st0, sb0 = seg_res
            top_hud_band = max(20, int(round(img_h * 0.035)))
            bridged_top = (ry1 + st0) <= top_hud_band or (ry1 > 0 and st0 <= 2)
            tall_with_bridge = (
                (sb0 - st0) > max(180, int(round(img_h * 0.36)))
                and float(np.min(real_cov[st0:sb0])) < 0.52
            )
            if bridged_top or tall_with_bridge:
                strict_res = _extract_best_segment(0.66)
                if strict_res is not None and ((ry1 + strict_res[0]) > top_hud_band or strict_res[0] > st0):
                    seg_res = strict_res
                    used_strict_rocky_trim = True

        if seg_res is None:
            anchored = _anchor_body_via_header_band() if roi_dark_ratio >= 0.55 else None
            if anchored is None:
                return None
            sl, sr, st, sb = anchored
            used_header_anchor = True
        else:
            st, sb = seg_res
            # 1) 切断因水平闭运算跨越亮雪地/地面缝隙误焊进来的卡外暗图腾/暗岩石（存在 >=5px 连续低暗底无词缀竖沟时按主词缀段切割）
            col_dark_or_bar = np.mean((dark_strict | bar_in_body)[st:sb, sl:sr], axis=0)
            col_body_ratio = np.mean(real_body[st:sb, sl:sr], axis=0)
            col_chroma_text = np.count_nonzero(strict_chroma_text[st:sb, sl:sr], axis=0)
            col_any_text = np.count_nonzero(text_in_dark[st:sb, sl:sr], axis=0)
            valley_mask = (col_dark_or_bar < 0.22) & (col_body_ratio < 0.45) & ((col_chroma_text == 0) | ((col_dark_or_bar < 0.16) & (col_chroma_text <= 4)))
            min_valley_w = max(5, int(round(img_w * 0.003)))
            if np.any(valley_mask):
                valleys: list[tuple[int, int]] = []
                v_i = 0
                v_len = len(valley_mask)
                while v_i < v_len:
                    if valley_mask[v_i]:
                        v_j = v_i + 1
                        while v_j < v_len and valley_mask[v_j]:
                            v_j += 1
                        if v_j - v_i >= min_valley_w:
                            valleys.append((v_i, v_j))
                        v_i = v_j
                    else:
                        v_i += 1
                if valleys:
                    h_segs: list[tuple[int, int]] = []
                    cur_s = 0
                    for v_s, v_e in valleys:
                        if v_s > cur_s:
                            h_segs.append((cur_s, v_s))
                        cur_s = v_e
                    if cur_s < v_len:
                        h_segs.append((cur_s, v_len))
                    valid_h_segs = [seg for seg in h_segs if (seg[1] - seg[0]) >= min_valid_w]
                    if valid_h_segs:
                        best_h_seg = max(
                            valid_h_segs,
                            key=lambda seg: (
                                int(np.sum(col_chroma_text[seg[0] : seg[1]])),
                                int(np.sum(col_any_text[seg[0] : seg[1]])),
                                seg[1] - seg[0],
                            ),
                        )
                        sl, sr = sl + best_h_seg[0], sl + best_h_seg[1]
                        col_dark_or_bar = np.mean((dark_strict | bar_in_body)[st:sb, sl:sr], axis=0)
                        col_body_ratio = np.mean(real_body[st:sb, sl:sr], axis=0)
                        col_chroma_text = np.count_nonzero(strict_chroma_text[st:sb, sl:sr], axis=0)

            # 2) 裁剪左右外沿可能因侧边血条/雪地冰岩闭运算粘连进来的非正文列（绝不裁切暗底内蓝/鲜红词缀文字！）
            trim_l = 0
            trim_r = len(col_body_ratio)
            if used_strict_rocky_trim:
                col_trim_thr = 0.62
            elif dark_thr > 44 and col_body_ratio.size > 0:
                # 自适应列裁剪：正文内部实心(中位>=0.87)时按 0.62 剥离侧边碎石粘连；内部含条状战斗光效(中位偏低)时自动回落至 0.35 防过裁
                col_trim_thr = min(0.62, max(0.35, float(np.median(col_body_ratio)) - 0.25))
            else:
                col_trim_thr = 0.35
            while (
                trim_r - trim_l > min_valid_w
                and (
                    (int(col_chroma_text[trim_l]) == 0 and (float(col_body_ratio[trim_l]) < col_trim_thr or float(col_dark_or_bar[trim_l]) < 0.22))
                    or (float(col_dark_or_bar[trim_l]) < 0.16 and int(col_chroma_text[trim_l]) <= 4)
                )
            ):
                trim_l += 1
            while (
                trim_r - trim_l > min_valid_w
                and (
                    (int(col_chroma_text[trim_r - 1]) == 0 and (float(col_body_ratio[trim_r - 1]) < col_trim_thr or float(col_dark_or_bar[trim_r - 1]) < 0.22))
                    or (float(col_dark_or_bar[trim_r - 1]) < 0.16 and int(col_chroma_text[trim_r - 1]) <= 4)
                )
            ):
                trim_r -= 1
            sl += trim_l
            sr = sl + (trim_r - trim_l)

            # 首尾字符防削边保护：若半透明背景光晕令最宽词缀行的首字或末尾 % 略超出宽度簇 [sl, sr]，
            # 仅当 [sl - max_edge_ext, sl) 或 [sr, sr + max_edge_ext) 外侧确实存在连续蓝/鲜红词缀文字像素时才外扩包全，绝不误吸卡外背景！
            max_edge_ext = min(14, max(6, int(round(img_w * 0.008))))
            pad_safe_x = max(3, int(round(img_w * 0.0020)))
            chroma_body_band = strict_chroma_text[st:sb, :]
            if sl > 0 and int(np.count_nonzero(chroma_body_band[:, max(0, sl - 2) : sl])) >= 1:
                probe_l = sl
                last_hit_l = sl
                gap_l = 0
                while probe_l > max(0, sl - max_edge_ext):
                    probe_l -= 1
                    if int(np.count_nonzero(chroma_body_band[:, probe_l])) > 0:
                        last_hit_l = probe_l
                        gap_l = 0
                    else:
                        gap_l += 1
                        if gap_l >= 2:
                            break
                if last_hit_l < sl:
                    sl = max(0, last_hit_l - pad_safe_x)
            if sr < roi.shape[1] and int(np.count_nonzero(chroma_body_band[:, sr : min(roi.shape[1], sr + 2)])) >= 1:
                probe_r = sr
                last_hit_r = sr
                gap_r = 0
                while probe_r < min(roi.shape[1], sr + max_edge_ext):
                    if int(np.count_nonzero(chroma_body_band[:, probe_r])) > 0:
                        last_hit_r = probe_r + 1
                        gap_r = 0
                    else:
                        gap_r += 1
                        if gap_r >= 2:
                            break
                    probe_r += 1
                if last_hit_r > sr:
                    sr = min(roi.shape[1], last_hit_r + pad_safe_x)

    # 防止窄/矮粗框（如侧边蓝色小地图/技能特效生成的 text_contour）横切或腰斩卡片产出半截残卡并反向淘汰完整卡；
    # 全暗背景兜底分支（used_header_anchor=True）的 sb 此时仅为向下搜索上限，留待后文按末行词缀收敛，不判为底边截断。
    hit_internal_left = rx1 > 0 and sl <= 2
    hit_internal_right = rx2 < roi_w and sr >= roi.shape[1] - 2
    hit_internal_top = (not used_header_anchor) and ry1 > 0 and st <= 2
    hit_internal_bottom = (not used_header_anchor) and ry2 < roi_h and sb >= roi.shape[0] - 2
    if hit_internal_left or hit_internal_right or hit_internal_top or hit_internal_bottom:
        if _allow_expand:
            expand_x = max(48, int(round(img_w * 0.14)))
            expand_y = max(64, int(round(img_h * 0.22)))
            new_x1 = max(0, x1 - expand_x) if hit_internal_left else x1
            new_x2 = min(roi_w, x2 + expand_x) if hit_internal_right else x2
            new_y1 = max(0, y1 - expand_y) if hit_internal_top else y1
            new_y2 = min(roi_h, y2 + expand_y) if hit_internal_bottom else y2
            if new_x1 < x1 or new_x2 > x2 or new_y1 < y1 or new_y2 > y2:
                return _extract_body_box(
                    image_bgr,
                    (new_x1, new_y1, new_x2, new_y2),
                    ref_size=ref_size,
                    _allow_expand=False,
                    dark_threshold=dark_thr,
                    full_masks=full_masks,
                    anchor_y=anchor_y,
                )
        return None

    hdr_bright_thr = max(48, dark_thr + 6)
    side_w = max(8, int(round((sr - sl) * 0.12)))
    left_v = max_ch[:, sl : sl + side_w].mean(axis=1)
    right_v = max_ch[:, sr - side_w : sr].mean(axis=1)
    side_v = (left_v + right_v) * 0.5
    min_side_v = np.minimum(left_v, right_v)
    bright_no_bar = (max_ch >= hdr_bright_thr) & (~bar_dil)
    row_bright_cov = np.mean(bright_no_bar[:, sl:sr], axis=1)
    l_bright_nb = np.mean(bright_no_bar[:, sl : sl + side_w], axis=1)
    r_bright_nb = np.mean(bright_no_bar[:, sr - side_w : sr], axis=1)
    side_bright_min = np.minimum(l_bright_nb, r_bright_nb)

    # 先检测并剥离被吞入正文盒顶部的魔法（蓝色）单行标题栏，避免标题行混入词缀正文且导致上切背景
    magic_body_st = _detect_swallowed_magic_header(
        blue_text, blue_halo, body_text_union, sl, sr, st, sb, img_h
    )
    if magic_body_st is not None:
        st = magic_body_st
    else:
        # 精修正文盒顶边 st：稀有/传奇/普通标题栏可能与正文盒连为一体。
        # 特征区分：标题栏左右外侧 12% 存在对称雕花边框，且底边有贯穿全宽的水平边框线；
        # 正文盒内部（哪怕第 1 行是暗金/紫色/白色特殊色词条）左右外沿为纯黑底，无对称花纹。
        inner_l = sl + int(round((sr - sl) * 0.14))
        inner_r = max(inner_l + 4, sr - int(round((sr - sl) * 0.14)))
        min_body_after_hdr = max(20, int(round(img_h * 0.022)))
        min_hdr_h = max(10, int(round(img_h * 0.010)))
        max_hdr_scan = max(64, int(round(img_h * 0.072)))
        swallowed_hdr_st: int | None = None
        scan_hdr_hi = min(sb - min_body_after_hdr, st + max_hdr_scan)
        for cand_y in range(scan_hdr_hi, st + min_hdr_h - 1, -1):
            if cand_y >= roi.shape[0] - 2:
                continue
            is_full_border = (
                float(row_bright_cov[cand_y]) >= 0.70
                and float(l_bright_nb[cand_y]) >= 0.45
                and float(r_bright_nb[cand_y]) >= 0.45
            )
            if not is_full_border:
                continue
            # 先跨过当前底边框线自身厚度，再对比紧贴边框线上方的局部雕花区与下方正文暗底亮度：
            # 使用紧贴 cand_y 上方的局部窗口（而非整段 st..cand_y），杜绝把守卫行下方的内部分隔线误判为标题底边框！
            border_end = cand_y
            while border_end + 1 < sb - min_body_after_hdr and float(row_bright_cov[border_end + 1]) >= 0.55:
                border_end += 1
            border_start = cand_y
            while border_start > st and float(row_bright_cov[border_start - 1]) >= 0.55:
                border_start -= 1
            above_win = max(10, int(round(img_h * 0.015)))
            above_s = max(st, border_start - above_win)
            above_sym = float(min_side_v[above_s:border_start].mean()) if border_start > above_s else 0.0
            below_s = min(roi.shape[0] - 1, border_end + 2)
            below_e = min(sb, below_s + 8)
            if below_e <= below_s:
                continue
            below_sym = float(min_side_v[below_s:below_e].mean())
            has_body_below = int(np.count_nonzero(body_text_union[below_s:sb, inner_l:inner_r])) >= 16
            if not has_body_below:
                continue
            classic_drop = (
                above_sym >= max(24.0, float(dark_thr - 14), below_sym + 12.0)
                and below_sym <= max(28.0, float(dark_thr - 8))
            )
            # 抗半透明闪电/绿球透底：全宽水平边框线上方左右雕花显著亮于下方正文暗底即可确认剥离
            glow_tolerant_drop = (
                above_sym >= max(32.0, below_sym + 16.0)
                and below_sym <= max(62.0, float(dark_thr + 22))
            )
            if classic_drop or glow_tolerant_drop:
                swallowed_hdr_st = border_end + 1
                break

        if swallowed_hdr_st is not None:
            st = swallowed_hdr_st
        else:
            # 兜底：在非标题雕花区（左右外沿至少一侧纯黑）寻找首次出现正文文字的行；
            # 若存在蓝/红词缀文字，优先避开顶部亮黄色/金色双行标题第 2 行残留（如野性根须）
            primary_body_mask = (
                (blue_text | red_text)
                if int(np.count_nonzero((blue_text | red_text)[st:sb, inner_l:inner_r])) >= 16
                else body_text_union
            )
            text_row_counts = np.count_nonzero(primary_body_mask[st:sb, inner_l:inner_r], axis=1)
            not_hdr_orn = (min_side_v[st:sb] < max(36.0, float(dark_thr))) & (row_bright_cov[st:sb] < 0.70)
            first_text_indices = np.flatnonzero((text_row_counts >= 4) & not_hdr_orn)
            if first_text_indices.size > 0:
                first_text_off = int(first_text_indices[0])
                max_body_top_pad = max(10, int(round(img_h * 0.018)))
                if first_text_off > max_body_top_pad:
                    above_orn = float(min_side_v[st : st + first_text_off].mean())
                    below_orn = float(min_side_v[st + first_text_off : min(sb, st + first_text_off + 10)].mean())
                    if above_orn >= 22.0 or above_orn > below_orn + 10.0:
                        win_lo = max(st, st + first_text_off - max(12, int(round(img_h * 0.022))))
                        win_hi = max(win_lo + 1, st + first_text_off - max(3, int(round(img_h * 0.004))))
                        best_split = st + first_text_off - max(6, int(round(img_h * 0.011)))
                        best_drop = -1e9
                        for cand_y in range(win_lo, win_hi + 1):
                            above_v = float(side_v[max(0, cand_y - 10) : cand_y].mean()) if cand_y > 0 else 0.0
                            below_v = float(side_v[cand_y : min(roi.shape[0], cand_y + 8)].mean())
                            drop = (above_v - below_v) + max(0.0, 34.0 - below_v) * 0.8
                            if drop > best_drop:
                                best_drop = drop
                                best_split = cand_y
                        st = best_split

    # 精修正文盒底边 sb：兼容暗金/橙/紫粉/青/白等特殊色末行词缀，同时严格隔离卡片底框与下方通货托盘！
    bot_pad_x = max(3, int(round((sr - sl) * 0.03)))
    bot_inner_l = sl + bot_pad_x
    bot_inner_r = max(bot_inner_l + 4, sr - bot_pad_x)

    # 复用于前文已计算的 2D 高大实心亮块掩膜（icon_block_mask / icon_block_dil），零重复计算开销
    all_dark_thr = max(18, eff_dark_thr + 2) if used_tight_dark else max(42, dark_thr - 2)

    # 检测正文下方的卡片底水平边框线 / 托盘顶边作为底界硬上限（严禁把宽词缀行或内部分隔线误判为底边框）
    text_no_icon = body_text_union & (~icon_block_dil)
    non_text_bright = ((max_ch >= nt_bright_thr) & (~body_text_union) & (~text_halo) & (~bar_dil)) | icon_block_dil
    l_nt_bright = np.mean(non_text_bright[:, sl : sl + side_w], axis=1)
    r_nt_bright = np.mean(non_text_bright[:, sr - side_w : sr], axis=1)
    side_nt_bright_min = np.minimum(l_nt_bright, r_nt_bright)

    tray_gap_min = max(12, int(round(img_h * 0.013)))
    lookahead_h = tray_gap_min + max(18, int(round(img_h * 0.020)))
    all_text_counts = np.count_nonzero(text_no_icon[st:sb, bot_inner_l:bot_inner_r], axis=1)
    all_nt_bright = np.mean(non_text_bright[st:sb, bot_inner_l:bot_inner_r], axis=1)
    all_dark_cov = np.mean(max_ch[st:sb, sl:sr] <= all_dark_thr, axis=1)
    all_side_nt_min = side_nt_bright_min[st:sb]
    # 兼容轻度亮地形/技能光效透底：词缀文字像素充足时允许局部非文本亮区占比至 0.28，避免把分隔线下方词缀误判为空白并腰斩稀有卡
    body_text_row_flag = (
        (all_text_counts >= 3)
        & ((all_nt_bright < 0.10) | ((all_text_counts >= 8) & (all_nt_bright < 0.28)))
        & (all_side_nt_min < 0.55)
    )

    def _has_body_text_below(cand_y: int) -> bool:
        """若 cand_y 下方紧接着仍存在属于同一纯黑正文盒（非图标块）的有效词缀文字行，绝不可在此截断。"""
        rel_start = (cand_y + 1) - st
        rel_end = min(sb - st, rel_start + lookahead_h)
        if rel_end <= rel_start:
            return False
        below_rel = np.flatnonzero(body_text_row_flag[rel_start:rel_end])
        if below_rel.size < 3:
            return False
        first_below_rel = rel_start + int(below_rel[0])
        last_below_rel = rel_start + int(below_rel[-1])
        below_text_px = int(np.sum(all_text_counts[rel_start:rel_end][below_rel]))
        # 检查该下方文本区邻域是否被 2D 实心图标块/密集非文本亮区主导（排除正文内偶发微小亮斑）
        win_s = max(rel_start, first_below_rel - 4)
        win_e = min(sb - st, last_below_rel + 12)
        icon_core_px = int(np.count_nonzero(icon_block_mask[st + win_s : st + win_e, bot_inner_l:bot_inner_r]))
        win_bar_ratio = float(np.mean(bar_dil[st + win_s : st + win_e, bot_inner_l:bot_inner_r]))
        if icon_core_px >= max(60, int(round(below_text_px * 0.45))) and win_bar_ratio < 0.08:
            return False
        # 确认下方文本行位于同一暗底正文盒内（兼容轻度亮背景/光晕透底）
        dark_support_rows = int(
            np.count_nonzero((all_dark_cov[rel_start:win_e] >= 0.35) & (all_side_nt_min[rel_start:win_e] < 0.45))
        )
        return dark_support_rows >= 2 and below_text_px >= 24

    min_border_run = max(30, int(round((sr - sl) * 0.55)))
    hard_sb_cap = sb
    seen_body_text_rows = 0
    for cand_y in range(st, sb):
        if (
            int(np.count_nonzero(text_no_icon[cand_y, bot_inner_l:bot_inner_r])) >= 4
            and float(side_nt_bright_min[cand_y]) < 0.45
        ):
            seen_body_text_rows += 1
        if seen_body_text_rows < 6:
            continue
        dark_cov_y = float(all_dark_cov[cand_y - st])
        is_non_text_border = float(side_nt_bright_min[cand_y]) >= 0.55 and dark_cov_y < 0.55
        is_continuous_h_border = (
            float(row_bright_cov[cand_y]) >= 0.72
            and float(side_bright_min[cand_y]) >= 0.45
            and _row_max_true_run(bright_no_bar[cand_y, sl:sr]) >= min_border_run
        )
        if not (is_non_text_border or is_continuous_h_border):
            continue
        if _has_body_text_below(cand_y):
            continue
        hard_sb_cap = min(hard_sb_cap, cand_y + 1)
        break

    bot_text_counts = all_text_counts[: hard_sb_cap - st]
    bot_nt_bright = all_nt_bright[: hard_sb_cap - st]
    bot_side_nt_min = all_side_nt_min[: hard_sb_cap - st]
    bot_row_bright = row_bright_cov[st:hard_sb_cap]
    bot_side_bright_min = side_bright_min[st:hard_sb_cap]
    bot_is_h_border = (bot_row_bright >= 0.72) & (bot_side_bright_min >= 0.45)
    bot_text_rows = np.flatnonzero(
        (bot_text_counts >= 3)
        & ((bot_nt_bright < 0.10) | ((bot_text_counts >= 8) & (bot_nt_bright < 0.30)))
        & (bot_side_nt_min < 0.55)
        & (~bot_is_h_border)
    )
    if bot_text_rows.size > 0:
        # 先按行内小间隙（<=2px）聚成单行文本簇，丢弃首部顶边框残线与尾部孤立 <=2px 杂线
        row_clusters: list[list[int]] = []
        for off in bot_text_rows:
            off_i = int(off)
            if row_clusters and off_i - row_clusters[-1][-1] <= 2:
                row_clusters[-1].append(off_i)
            else:
                row_clusters.append([off_i])
        substantial_clusters = [c for c in row_clusters if (c[-1] - c[0] + 1) >= 4]
        if substantial_clusters:
            while len(row_clusters) > 1 and (row_clusters[0][-1] - row_clusters[0][0] + 1) <= 2 and row_clusters[0][0] <= 5:
                row_clusters.pop(0)
            while len(row_clusters) > 1 and (row_clusters[-1][-1] - row_clusters[-1][0] + 1) <= 2:
                row_clusters.pop()
        filtered_bot_rows = [r_off for c in row_clusters for r_off in c]

        # 将正文文本行按较大空白间隙分组；若尾段与正文隔开且具 2D 通货图标块/密集非文本亮块特征，判为托盘剔除
        text_groups: list[list[int]] = []
        for off_i in filtered_bot_rows:
            if text_groups and off_i - text_groups[-1][-1] <= tray_gap_min:
                text_groups[-1].append(off_i)
            else:
                text_groups.append([off_i])
        while len(text_groups) > 1:
            if (text_groups[-2][-1] - text_groups[-2][0] + 1) < 4:
                break
            tail = text_groups[-1]
            # 对称检查尾段上下各 ~22px 窗口（覆盖通货图标顶沿或底沿残边紧邻的实心图标主体）
            # 若尾段下方出现贯穿全宽的卡片底边框线（含左右外沿），则截断向下窗口，防止卡外亮沙地/特效被误判为通货图标块
            pad_win = max(20, int(round(img_h * 0.021)))
            prev_end = text_groups[-2][-1] + 2
            win_s = max(prev_end, tail[0] - pad_win)
            win_e = min(len(bot_nt_bright), tail[-1] + pad_win)
            for check_off in range(tail[-1] + 2, win_e):
                if bool(bot_is_h_border[check_off]):
                    win_e = check_off
                    break
            tail_text_px = int(np.sum(bot_text_counts[tail[0] : tail[-1] + 1]))
            tail_nt_px = int(np.count_nonzero(non_text_bright[st + win_s : st + win_e, bot_inner_l:bot_inner_r]))
            icon_bright_rows = int(np.count_nonzero(bot_nt_bright[win_s:win_e] >= 0.10))
            icon_slice = icon_block_mask[st + win_s : st + win_e, bot_inner_l:bot_inner_r]
            icon_core_px = int(np.count_nonzero(icon_slice))
            win_bar_ratio = float(np.mean(bar_dil[st + win_s : st + win_e, bot_inner_l:bot_inner_r]))
            gap_from_prev = tail[0] - text_groups[-2][-1]
            tail_h = tail[-1] - tail[0] + 1
            is_single_orb_tail = False
            if (
                gap_from_prev >= max(20, int(round(img_h * 0.020)))
                and tail_h >= max(22, int(round(img_h * 0.021)))
                and win_bar_ratio < 0.08
            ):
                tail_bright = (max_ch[st + tail[0] : st + tail[-1] + 1, bot_inner_l:bot_inner_r] >= nt_bright_thr) & (
                    ~bar_dil[st + tail[0] : st + tail[-1] + 1, bot_inner_l:bot_inner_r]
                )
                cols_with_px = np.flatnonzero(np.any(tail_bright, axis=0))
                if cols_with_px.size > 0:
                    tail_w = int(cols_with_px[-1] - cols_with_px[0] + 1)
                    if tail_w <= max(48, int(round(tail_h * 2.0))):
                        fill_ratio = float(np.mean(tail_bright[:, int(cols_with_px[0]) : int(cols_with_px[-1]) + 1]))
                        if fill_ratio >= 0.28:
                            is_single_orb_tail = True
            is_tray_tail = (
                (icon_bright_rows >= 8 and tail_nt_px >= max(120, tail_text_px * 2) and win_bar_ratio < 0.08)
                or (
                    icon_core_px >= max(80, int(round(tail_text_px * 0.10)))
                    and win_bar_ratio < 0.08
                )
                or is_single_orb_tail
            )
            if is_tray_tail:
                text_groups.pop()
            else:
                break
        last_text_y = st + int(text_groups[-1][-1])
        # 若最后一行词缀底部紧贴绿/青/红血条，将有效正文末行顺延覆盖该连续血条，防止裁切残字
        last_content_y = last_text_y
        max_bar_ext = max(8, int(round(img_h * 0.008)))
        bar_gap = 0
        for check_y in range(last_text_y + 1, min(hard_sb_cap, last_text_y + 1 + max_bar_ext)):
            if float(np.mean(health_bar_pix[check_y, bot_inner_l:bot_inner_r])) >= 0.06:
                last_content_y = check_y
                bar_gap = 0
            else:
                bar_gap += 1
                if bar_gap >= 2:
                    break

        min_bot_pad = max(6, int(round(img_h * 0.006)))
        ideal_bot_pad = max(11, int(round(img_h * 0.011)))
        max_bot_pad = max(17, int(round(img_h * 0.018)))
        sb = min(sb, hard_sb_cap)
        if sb > last_content_y + max_bot_pad:
            scan_start = min(sb, last_content_y + min_bot_pad)
            scan_end = min(sb, last_content_y + max_bot_pad)
            found_border_y: int | None = None
            for cand_y in range(scan_start, scan_end + 1):
                if cand_y >= roi.shape[0]:
                    break
                row_vals = max_ch[cand_y, sl:sr]
                dark_cov = float(np.mean(row_vals <= all_dark_thr))
                p90 = float(np.percentile(row_vals, 90))
                if dark_cov < 0.80 or p90 >= float(hdr_bright_thr):
                    found_border_y = min(sb, cand_y + 1)
                    break
            if found_border_y is not None:
                sb = found_border_y
            else:
                sb = min(sb, last_content_y + ideal_bot_pad)
        elif sb > last_content_y + min_bot_pad:
            # 即使 hard_sb_cap 略高于 last_content_y + max_bot_pad 以内，若提前遇到卡片底框线也精准收敛
            scan_start = min(sb, last_content_y + min_bot_pad)
            for cand_y in range(scan_start, sb):
                if float(side_bright_min[cand_y]) >= 0.55:
                    sb = min(sb, cand_y + 1)
                    break

    # 裁剪底部可能粘连的纯绿掉落物标签或非暗底行
    while sb - st > 20 and float(np.mean(real_body[sb - 1, sl:sr])) < 0.45:
        sb -= 1

    max_body_h = max(120, int(round(img_h * 0.55)))
    if sb - st < max(20, int(round(img_h * 0.022))) or sb - st > max_body_h:
        return None

    t_cnt = int(np.count_nonzero(body_text_union[st:sb, sl:sr]))
    icon_slice_body = icon_block_mask[st:sb, sl:sr]
    body_icon_min_px = max(24, k_icon_w * 3, int(round((sr - sl) * 0.20)))
    icon_core_rows = int(np.count_nonzero(np.count_nonzero(icon_slice_body, axis=1) >= body_icon_min_px))
    icon_core_px_body = int(np.count_nonzero(icon_slice_body))
    if icon_core_rows >= max(16, int(round((sb - st) * 0.50))) and (
        int(np.count_nonzero(text_no_icon[st:sb, sl:sr])) < 24
        or icon_core_px_body >= max(300, int(round(t_cnt * 0.45)))
    ):
        return None
    dark_slice = max_ch[st:sb, sl:sr] <= max(48, dark_thr + 4)
    bar_slice = health_bar_pix[st:sb, sl:sr]
    dark_ratio = float(np.mean(dark_slice))
    non_bar_cnt = int(np.count_nonzero(~bar_slice))
    non_bar_dark_ratio = float(np.count_nonzero(dark_slice & (~bar_slice))) / max(1, non_bar_cnt)
    min_dr = 0.30 if dark_thr > 44 else 0.40
    min_nb_dr = 0.38 if dark_thr > 44 else 0.52
    if t_cnt < 24 or dark_ratio < min_dr or non_bar_dark_ratio < min_nb_dr:
        return None

    return rx1 + sl, ry1 + st, rx1 + sr, ry1 + sb


def _card_boxes_overlap(
    box_a: tuple[int, int, int, int],
    box_b: tuple[int, int, int, int],
) -> bool:
    """判定两个卡片外框是否属于同一张卡片（IoU、中心邻近或大比例包含）。"""
    ax1, ay1, ax2, ay2 = box_a
    bx1, by1, bx2, by2 = box_b
    aw = max(1, ax2 - ax1)
    ah = max(1, ay2 - ay1)
    bw = max(1, bx2 - bx1)
    bh = max(1, by2 - by1)
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    if ix2 > ix1 and iy2 > iy1:
        inter = float((ix2 - ix1) * (iy2 - iy1))
        area_a = float(aw * ah)
        area_b = float(bw * bh)
        iou = inter / max(1.0, area_a + area_b - inter)
        contain = inter / max(1.0, min(area_a, area_b))
        if iou >= 0.20 or contain >= 0.55:
            return True
    acx = (ax1 + ax2) / 2.0
    acy = (ay1 + ay2) / 2.0
    bcx = (bx1 + bx2) / 2.0
    bcy = (by1 + by2) / 2.0
    return abs(acx - bcx) < max(aw, bw) * 0.52 and abs(acy - bcy) < max(ah, bh) * 0.52


def _build_located_card_dict(
    item: dict[str, Any],
    *,
    ox: int,
    oy: int,
    roi_w: int,
    roi_h: int,
    full_h: int,
) -> dict[str, Any]:
    x1, y1, x2, y2 = item["cardBox"]
    body_top = item["bodyTop"]
    header_h = max(1, body_top - y1)

    card_region = {"x": ox + x1, "y": oy + y1, "width": x2 - x1, "height": y2 - y1}
    title_region = {"x": ox + x1, "y": oy + y1, "width": x2 - x1, "height": header_h}
    body_region = {"x": ox + x1, "y": oy + body_top, "width": x2 - x1, "height": max(1, y2 - body_top)}

    min_tray_half = int(round(full_h * 0.132))
    tray_pad_x = max(18, int(round(full_h * 0.022)), min_tray_half - (x2 - x1) // 2)
    tray_x1 = max(0, x1 - tray_pad_x)
    tray_x2 = min(roi_w, x2 + tray_pad_x)
    tray_y1 = max(0, y2 - max(6, int(round(full_h * 0.006))))
    tray_y2 = min(roi_h, y2 + int(round(full_h * 0.092)))
    tray_region = {
        "x": ox + tray_x1,
        "y": oy + tray_y1,
        "width": max(1, tray_x2 - tray_x1),
        "height": max(1, tray_y2 - tray_y1),
    }

    return {
        "cardRegion": card_region,
        "titleRegion": title_region,
        "bodyRegion": body_region,
        "trayRegion": tray_region,
        "rarity": item["rarity"],
        "rarityScores": item["rarityScores"],
        "headerQuality": item.get("headerQuality") or {},
        "score": round(item["score"], 4),
    }


def locate_mechanic_cards(
    image_bgr: np.ndarray,
    *,
    anchor: tuple[float, float] | None = None,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
    max_cards: int = 2,
    exclude_hud: bool = True,
) -> list[dict[str, Any]]:
    """定位画面中的 1~N 张地图内特殊玩法卡片（支持同屏双卡片去重与局部追踪 ROI）。"""
    if image_bgr is None or image_bgr.size == 0:
        return []
    limit = max(1, int(max_cards))
    roi_h, roi_w = image_bgr.shape[:2]
    ox = int(roi_offset[0]) if roi_offset else 0
    oy = int(roi_offset[1]) if roi_offset else 0
    if full_frame_size is not None:
        full_w = max(roi_w + ox, int(full_frame_size[0]))
        full_h = max(roi_h + oy, int(full_frame_size[1]))
    else:
        full_w, full_h = roi_w, roi_h

    scale = min(1.0, 1080.0 / max(1, full_h))
    if scale < 0.999:
        work = cv2.resize(
            image_bgr,
            (max(1, int(round(roi_w * scale))), max(1, int(round(roi_h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        work = image_bgr
    wh, ww = work.shape[:2]
    full_ww = max(1, int(round(full_w * scale)))
    full_wh = max(1, int(round(full_h * scale)))
    ui_ref_full_w = _ui_ref_width(full_w, full_h)
    ui_ref_ww = _ui_ref_width(full_ww, full_wh)
    equiv_ww = _ui_equiv_16_9_width(full_wh)
    ox_s = ox * scale
    oy_s = oy * scale
    is_full_window_scan = ox == 0 and oy == 0 and full_frame_size is None
    anchor_scaled = ((anchor[0] - ox) * scale, (anchor[1] - oy) * scale) if anchor is not None else None

    def _hud_excluded(cx_v: float, cy_v: float, x2_v: float) -> bool:
        return bool(exclude_hud) and _is_in_hud_exclusion(cx_v, cy_v, x2_v, full_ww, full_wh)

    def _compute_anchor_box() -> tuple[int, int, int, int] | None:
        if anchor_scaled is None:
            return None
        ax_s, ay_s = anchor_scaled
        if not (-full_ww * 0.05 <= ax_s <= ww + full_ww * 0.05 and -full_wh * 0.05 <= ay_s <= wh + full_wh * 0.05):
            return None
        half_w = max(140, int(round(full_ww * 0.19)))
        # 卡片底边固定、词条增多时顶部向上长高：锚点搜索窗向上预留 0.28H 充足空间防截顶
        up_h = max(220, int(round(full_wh * 0.28)))
        dn_h = max(150, int(round(full_wh * 0.20)))
        ax1 = max(0, int(round(ax_s - half_w)))
        ay1 = max(0, int(round(ay_s - up_h)))
        ax2 = min(ww, int(round(ax_s + half_w)))
        ay2 = min(wh, int(round(ay_s + dn_h)))
        if is_full_window_scan:
            edge_x_a = max(8, int(round(full_ww * 0.010)))
            ax1 = max(edge_x_a, ax1)
            ax2 = min(ww - edge_x_a, ax2)
            if ax_s < full_ww * 0.82 and ay_s < full_wh * 0.56:
                ax2 = min(ax2, max(ax1 + 40, int(round(full_ww * 0.855))))
        if ax2 - ax1 < 40 or ay2 - ay1 < 30:
            return None
        return (ax1, ay1, ax2, ay2)

    def _evaluate_body_candidate(
        bx1: int,
        by1: int,
        bx2: int,
        by2: int,
        dm: np.ndarray,
        tm: np.ndarray,
        bm: np.ndarray,
        *,
        m_ox: int = 0,
        m_oy: int = 0,
        fx_mode: bool = False,
        strict_header_dark: bool = False,
    ) -> dict[str, Any] | None:
        fx1 = max(0, int(round(bx1 / scale)))
        f_body_y1 = max(0, int(round(by1 / scale)))
        fx2 = min(roi_w, int(round(bx2 / scale)))
        fy2 = min(roi_h, int(round(by2 / scale)))
        fw = fx2 - fx1
        if fw < max(72, int(round(ui_ref_full_w * 0.075))):
            return None

        single_h = max(20, int(round(full_h * 0.0295)))
        double_h = max(36, int(round(full_h * 0.0505)))
        s_y1 = _refine_magic_header_top(image_bgr, fx1, fx2, f_body_y1, single_h, full_h)
        if f_body_y1 - s_y1 < 14:
            return None

        s_band_scaled_y1 = max(0, int(round(s_y1 * scale)))
        ml_x1 = max(0, bx1 - m_ox)
        ml_x2 = min(bm.shape[1], bx2 - m_ox)
        ml_by1 = max(0, by1 - m_oy)
        ml_by2 = min(bm.shape[0], by2 - m_oy)
        ml_sy1 = max(0, s_band_scaled_y1 - m_oy)
        if ml_x2 <= ml_x1 or ml_by1 <= ml_sy1 or ml_by2 <= ml_by1:
            return None

        hdr_border_ratio = float(np.mean(bm[ml_sy1:ml_by1, ml_x1:ml_x2] > 0))
        if hdr_border_ratio < 0.08:
            return None

        single_band_bgr = image_bgr[s_y1:f_body_y1, fx1:fx2]
        rarity, rarity_scores = _classify_header_band_rarity(single_band_bgr)
        if _is_double_line_header(image_bgr, fx1, fx2, f_body_y1, single_h, double_h, rarity):
            fy1 = max(0, f_body_y1 - double_h)
            rarity, rarity_scores = _classify_header_band_rarity(image_bgr[fy1:f_body_y1, fx1:fx2])
        else:
            fy1 = s_y1

        fy1_scaled = max(0, int(round(fy1 * scale)))
        ml_fy1 = max(0, fy1_scaled - m_oy)
        hdr_slice = bm[ml_fy1:ml_by1, ml_x1:ml_x2] > 0
        if hdr_slice.size == 0:
            return None
        hdr_row_cov = np.mean(hdr_slice, axis=1)
        edge_span = max(1, hdr_slice.shape[0] // 4)
        hdr_top_edge = float(np.max(hdr_row_cov[:edge_span]))
        hdr_bot_edge = float(np.max(hdr_row_cov[-edge_span:]))
        s_slice = bm[ml_sy1:ml_by1, ml_x1:ml_x2] > 0
        if s_slice.size > 0:
            s_row_cov = np.mean(s_slice, axis=1)
            s_span = max(1, s_slice.shape[0] // 4)
            s_top_edge = float(np.max(s_row_cov[:s_span]))
            s_bot_edge = float(np.max(s_row_cov[-s_span:]))
        else:
            s_top_edge = hdr_top_edge
            s_bot_edge = hdr_bot_edge
        hdr_max_ch = np.max(work[fy1_scaled:by1, bx1:bx2], axis=2)
        hdr_bright_cov = np.mean(hdr_max_ch >= 48, axis=1)
        hdr_bright_top = float(np.max(hdr_bright_cov[:edge_span]))
        hdr_bright_bot = float(np.max(hdr_bright_cov[-edge_span:]))
        hdr_side_w = max(8, int(round((bx2 - bx1) * 0.14)))
        hdr_side_min = min(
            float(np.mean(hdr_slice[:, :hdr_side_w])),
            float(np.mean(hdr_slice[:, max(0, hdr_slice.shape[1] - hdr_side_w) :])),
        )
        mid_py = max(1, hdr_max_ch.shape[0] // 5)
        mid_px = max(4, hdr_max_ch.shape[1] // 6)
        hdr_mid_max = hdr_max_ch[
            mid_py : max(mid_py + 1, hdr_max_ch.shape[0] - mid_py),
            mid_px : max(mid_px + 1, hdr_max_ch.shape[1] - mid_px),
        ]
        hdr_dark_lim = 155 if (fx_mode and not strict_header_dark) else 105
        hdr_mid_dark = float(np.mean(hdr_mid_max <= hdr_dark_lim)) if hdr_mid_max.size > 0 else 0.0
        rarity_conf = max(rarity_scores.values()) if rarity_scores else 0.0
        has_header_h_border = max(hdr_top_edge, hdr_bot_edge) >= 0.55 and (
            min(hdr_top_edge, hdr_bot_edge) >= 0.30
            or min(s_top_edge, s_bot_edge) >= 0.45
            or (hdr_bright_top >= 0.55 and hdr_bright_bot >= 0.55 and hdr_side_min >= 0.08)
        )
        if not has_header_h_border or hdr_mid_dark < 0.25:
            return None

        body_dark_ratio = float(np.mean(dm[ml_by1:ml_by2, ml_x1:ml_x2] > 0))
        min_body_dark = 0.24 if fx_mode else 0.35
        if body_dark_ratio < min_body_dark:
            return None
        body_text_ratio = float(np.mean(tm[ml_by1:ml_by2, ml_x1:ml_x2] > 0))
        body_text_count = int(np.count_nonzero(tm[ml_by1:ml_by2, ml_x1:ml_x2]))
        # 防止半透明卡片在常规阈值下把双行金色标题第 2 行误当矮正文盒（正文内零词缀像素而紧邻下方即是大片蓝/红词缀）
        if (by2 - by1) <= max(28, int(round(full_wh * 0.036))) and body_text_count < 16:
            below_probe_y1 = min(tm.shape[0], ml_by2 + 2)
            below_probe_y2 = min(tm.shape[0], ml_by2 + max(48, int(round(full_wh * 0.14))))
            if below_probe_y2 > below_probe_y1:
                if int(np.count_nonzero(tm[below_probe_y1:below_probe_y2, ml_x1:ml_x2])) >= 120:
                    return None
        score = (
            body_dark_ratio * 3.5
            + min(body_text_ratio * 24.0, 2.5)
            + min(body_text_count / 3500.0, 1.8)
            + min(hdr_border_ratio * 3.5, 2.0)
            + rarity_conf * 2.5
            + max(hdr_top_edge, hdr_bot_edge) * 2.0
            + min(hdr_side_min * 3.0, 1.0)
        )

        distance_norm = 0.0
        if anchor_scaled is not None:
            ax, ay = anchor_scaled
            fy1_s = fy1 * scale
            dx = max(0.0, bx1 - ax, ax - bx2)
            dy = max(0.0, fy1_s - ay, ay - (by2 + full_wh * 0.09))
            dist = math.hypot(dx, dy)
            distance_norm = dist / max(1.0, math.hypot(full_ww, full_wh))
            if dist <= full_wh * 0.25:
                score += 4.0 - distance_norm * 10.0
                # 光标直接落在卡片（含标题栏）或下方通货栏范围内（dx==0 且 dy==0）给予直击加分：
                # 悬停通货栏时上方真卡稳定压过下方通货 Tooltip，同时绝不误罚光标停在双行标题栏或略高于下卡顶边的双卡目标！
                if dx == 0.0 and dy == 0.0:
                    score += 2.0
                elif fy1_s > ay + max(10.0, full_wh * 0.010) and rarity_conf < 0.55:
                    score -= 1.5
            else:
                score -= distance_norm * 12.0

        return {
            "cardBox": (fx1, fy1, fx2, fy2),
            "bodyTop": f_body_y1,
            "rarity": rarity,
            "rarityScores": rarity_scores,
            "headerQuality": {
                "topEdge": round(hdr_top_edge, 4),
                "botEdge": round(hdr_bot_edge, 4),
                "brightTop": round(hdr_bright_top, 4),
                "brightBot": round(hdr_bright_bot, 4),
                "sideMin": round(hdr_side_min, 4),
                "borderRatio": round(hdr_border_ratio, 4),
                "bodyDarkRatio": round(body_dark_ratio, 4),
            },
            "score": float(score),
            "distanceNorm": round(distance_norm, 4),
        }

    anchor_box = _compute_anchor_box()
    # 光标悬停在通货图标（如混沌石）上时，PoE 会在光标正下方弹出深黑通货说明 Tooltip，
    # 额外构造仅覆盖光标及上方区域的 upper_anchor_box，防止下方通货说明框吞并或抢占上方玩法卡片。
    upper_anchor_box: tuple[int, int, int, int] | None = None
    if anchor_box is not None and anchor_scaled is not None:
        u_y2 = min(anchor_box[3], int(round(anchor_scaled[1] + full_wh * 0.025)))
        if (
            u_y2 - anchor_box[1] >= max(80, int(round(full_wh * 0.10)))
            and anchor_box[3] - u_y2 >= max(40, int(round(full_wh * 0.05)))
        ):
            upper_anchor_box = (anchor_box[0], anchor_box[1], anchor_box[2], u_y2)
    anchor_search_boxes = [box for box in (anchor_box, upper_anchor_box) if box is not None]

    def _is_suspect_below_tooltip(cand: dict[str, Any]) -> bool:
        """基于整卡含标题栏顶边 fy1 判断候选是否可能是光标下方弹出的通货悬停 Tooltip（绝不误伤双行标题栏上半部）。"""
        if anchor_scaled is None:
            return False
        ay_s = anchor_scaled[1]
        fy1_s = float(cand["cardBox"][1]) * scale
        by1_s = float(cand["bodyTop"]) * scale
        if fy1_s > ay_s + max(10.0, full_wh * 0.010):
            return True
        r_scores = cand.get("rarityScores") or {}
        r_conf = max(r_scores.values()) if r_scores else 0.0
        return by1_s > ay_s + max(44.0, full_wh * 0.046) and r_conf < 0.55

    # 单卡追踪/锚点极速直达路径：仅对锚点紧致子窗口做 1 次局部正文盒提取 + 卡片自身区域前景掩膜校验，
    # 命中近锚点有效卡片即刻返回，跳过全图/全 ROI 前景掩膜、4 套形态学聚类与多次冗余提取（实测提速 6~20 倍）。
    if limit == 1 and anchor_search_boxes:
        micro_body_h_lim = max(28, int(round(full_wh * 0.036)))
        below_probe_pad = max(48, int(round(full_wh * 0.14)))

        def _eval_fast_box(abox: tuple[int, int, int, int], dark_thr: int | None = None) -> dict[str, Any] | None:
            ay_hint = anchor_scaled[1] if anchor_scaled is not None else None
            if dark_thr is None:
                f_body = _extract_body_box(work, abox, ref_size=(full_ww, full_wh), anchor_y=ay_hint)
            else:
                f_body = _extract_body_box(
                    work, abox, ref_size=(full_ww, full_wh), dark_threshold=dark_thr, anchor_y=ay_hint
                )
            if f_body is None:
                return None
            fbx1, fby1, fbx2, fby2 = f_body
            fbcx, fbcy = (fbx1 + fbx2) / 2.0 + ox_s, (fby1 + fby2) / 2.0 + oy_s
            if _hud_excluded(fbcx, fbcy, fbx2 + ox_s):
                if dark_thr is not None:
                    return None
                hud_cut = min(ww, int(round(full_ww * 0.842 - ox_s)))
                if (abox[0] + ox_s) < full_ww * 0.78 and hud_cut > abox[0] + 40:
                    clipped_ab = (abox[0], abox[1], min(abox[2], hud_cut), abox[3])
                    f_body = _extract_body_box(
                        work[:, :hud_cut], clipped_ab, ref_size=(full_ww, full_wh), anchor_y=ay_hint
                    )
                    if f_body is None:
                        return None
                    fbx1, fby1, fbx2, fby2 = f_body
                    fbcx, fbcy = (fbx1 + fbx2) / 2.0 + ox_s, (fby1 + fby2) / 2.0 + oy_s
                    if _hud_excluded(fbcx, fbcy, fbx2 + ox_s):
                        return None
                else:
                    return None
            max_hdr_s = max(32, int(round(full_wh * 0.070)))
            sub_y1 = max(0, fby1 - max_hdr_s)
            sub_x1 = max(0, fbx1 - 4)
            sub_x2 = min(ww, fbx2 + 4)
            extra_below = below_probe_pad if (fby2 - fby1) <= micro_body_h_lim else 4
            sub_y2 = min(wh, fby2 + extra_below)
            if sub_x2 <= sub_x1 or sub_y2 <= sub_y1:
                return None
            sub_patch = work[sub_y1:sub_y2, sub_x1:sub_x2]
            loc_dm, loc_tm, loc_bm = _card_foreground_mask(sub_patch)
            if dark_thr is None:
                cand = _evaluate_body_candidate(
                    fbx1, fby1, fbx2, fby2, loc_dm, loc_tm, loc_bm, m_ox=sub_x1, m_oy=sub_y1
                )
            else:
                fx_dm = np.uint8(np.max(sub_patch, axis=2) <= dark_thr) * 255
                cand = _evaluate_body_candidate(
                    fbx1, fby1, fbx2, fby2, fx_dm, loc_tm, loc_bm, m_ox=sub_x1, m_oy=sub_y1, fx_mode=True
                )
            if cand is not None and cand["distanceNorm"] <= 0.16:
                return cand
            return None

        best_fast_cand: dict[str, Any] | None = None
        if anchor_box is not None:
            cand_main = _eval_fast_box(anchor_box)
            if cand_main is not None:
                best_fast_cand = cand_main
                if not _is_suspect_below_tooltip(cand_main):
                    return [
                        _build_located_card_dict(
                            cand_main, ox=ox, oy=oy, roi_w=roi_w, roi_h=roi_h, full_h=full_h
                        )
                    ]
        # 若主锚点未命中，或仅命中整卡位于光标下方的疑似通货 Tooltip，则在快路径内直接复核 upper_anchor_box（不回退全图慢扫描！）
        if upper_anchor_box is not None:
            cand_up = _eval_fast_box(upper_anchor_box)
            if cand_up is not None and (best_fast_cand is None or cand_up["score"] > best_fast_cand["score"]):
                best_fast_cand = cand_up
            if best_fast_cand is None or _is_suspect_below_tooltip(best_fast_cand):
                for fx_dark_thr in (58, 66):
                    cand_up_fx = _eval_fast_box(upper_anchor_box, dark_thr=fx_dark_thr)
                    if cand_up_fx is not None and (
                        best_fast_cand is None or cand_up_fx["score"] > best_fast_cand["score"]
                    ):
                        best_fast_cand = cand_up_fx
            # 若 upper_anchor_box 仅因为人为底切线 u_y2 将卡片腰斩成半截残卡，顺手在完整 anchor_box 上用 fx 阈值补救完整卡片
            if (
                best_fast_cand is not None
                and anchor_box is not None
                and float(best_fast_cand["cardBox"][3]) * scale >= float(upper_anchor_box[3]) - 6.0
                and (best_fast_cand["cardBox"][3] - best_fast_cand["bodyTop"]) < full_h * 0.11
            ):
                for fx_dark_thr in (58, 66):
                    cand_full_fx = _eval_fast_box(anchor_box, dark_thr=fx_dark_thr)
                    if (
                        cand_full_fx is not None
                        and not _is_suspect_below_tooltip(cand_full_fx)
                        and (cand_full_fx["cardBox"][3] - cand_full_fx["bodyTop"])
                        > (best_fast_cand["cardBox"][3] - best_fast_cand["bodyTop"]) + max(16, int(round(full_h * 0.02)))
                    ):
                        best_fast_cand = cand_full_fx
                        break
        if best_fast_cand is not None:
            return [
                _build_located_card_dict(
                    best_fast_cand, ox=ox, oy=oy, roi_w=roi_w, roi_h=roi_h, full_h=full_h
                )
            ]
        # 追踪 ROI 内偶发战斗光影/亮沙透底导致常规阈值(44)未命中时，直接在锚点紧致子窗口试探 fx 阈值(58/66)，
        # 比较 58 与 66 择优取最高分完整卡片，避免局部亮沙(59~64)在 58 阈值下把卡片竖向切半后提前返回。
        if not is_full_window_scan:
            best_fast_fx: dict[str, Any] | None = None
            for abox in anchor_search_boxes:
                for fx_dark_thr in (58, 66):
                    fx_cand = _eval_fast_box(abox, dark_thr=fx_dark_thr)
                    if fx_cand is not None and (best_fast_fx is None or fx_cand["score"] > best_fast_fx["score"]):
                        best_fast_fx = fx_cand
                if best_fast_fx is not None and not _is_suspect_below_tooltip(best_fast_fx):
                    return [
                        _build_located_card_dict(
                            best_fast_fx, ox=ox, oy=oy, roi_w=roi_w, roi_h=roi_h, full_h=full_h
                        )
                    ]
            if best_fast_fx is not None:
                return [
                    _build_located_card_dict(
                        best_fast_fx, ox=ox, oy=oy, roi_w=roi_w, roi_h=roi_h, full_h=full_h
                    )
                ]

    work_masks = _compute_body_color_masks(work)
    dark_mask, text_mask, border_mask = _card_foreground_mask(work, masks=work_masks)
    dark_conn = dark_mask
    text_conn = text_mask
    border_conn = border_mask
    local_hud_rx = max(0, min(ww, int(round(full_ww * 0.855 - ox_s))))
    local_hud_ry = max(0, min(wh, int(round(full_wh * 0.56 - oy_s))))
    has_hud_overlap = bool(exclude_hud) and local_hud_rx < ww and local_hud_ry > 0
    if (bool(exclude_hud) and is_full_window_scan and ww >= 160 and wh >= 120) or has_hud_overlap:
        # 仅在用于连通聚类的副本上剥离最大化窗口外扩黑边（如 GetWindowRect left/top=-12）
        # 与右上角已知固定地图词缀列表内侧（含局部 ROI 与其重叠的部分），彻底避免粘连塌缩或拉宽卡片。
        dark_conn = dark_mask.copy()
        text_conn = text_mask.copy()
        border_conn = border_mask.copy()
        if bool(exclude_hud) and is_full_window_scan and ww >= 160 and wh >= 120:
            edge_x = max(8, int(round(full_ww * 0.012)))
            edge_top = max(12, int(round(full_wh * 0.035)))
            edge_bot = max(16, int(round(full_wh * 0.14)))
            for m in (dark_conn, text_conn, border_conn):
                m[:, :edge_x] = 0
                m[:, max(0, ww - edge_x) :] = 0
                m[:edge_top, :] = 0
                m[max(0, wh - edge_bot) :, :] = 0
        if has_hud_overlap:
            for m in (dark_conn, text_conn, border_conn):
                m[:local_hud_ry, local_hud_rx:] = 0

    combined = cv2.bitwise_or(dark_conn, text_conn)
    k_h = cv2.getStructuringElement(cv2.MORPH_RECT, (max(17, full_ww // 85), 3))
    k_v = cv2.getStructuringElement(cv2.MORPH_RECT, (5, max(5, full_wh // 180)))
    closed = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, k_h)
    closed = cv2.morphologyEx(closed, cv2.MORPH_CLOSE, k_v)

    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    # 构建粗候选框（按来源分桶，防止满屏蓝/红掉落物标签挤出无蓝红字的纯白卡/未鉴定卡）：
    # 0) 显式锚点局部紧致窗口（热键锁卡时天然隔离窗口黑框、小地图与右侧 HUD）；
    # 1) 常规暗底+文本轮廓（放宽合并阴影高度上限至 0.85H；超大暗区改用紧邻暗底的标题亮框子聚类）；
    # 2) 暗底内紧致蓝/红/特殊字簇（彻底剥离亮地面小地图蓝线与技能特效污染）+ 全图文本簇兜底。
    dark_coarse_boxes: list[tuple[int, int, int, int]] = []
    text_coarse_boxes: list[tuple[int, int, int, int]] = []

    for cnt in contours:
        x, y, w, h = cv2.boundingRect(cnt)
        if w < ui_ref_ww * 0.072 or h < full_wh * 0.024:
            continue
        if w > full_ww * 0.72 or h > full_wh * 0.85:
            # 暗黑地图导致整片地面连成超大暗轮廓：仅保留紧邻暗底的亮标题框/边框做局部聚类提取卡片候选子框
            sub_border = border_conn[y : y + h, x : x + w]
            sub_dark = dark_conn[y : y + h, x : x + w]
            sub_dark_dil = cv2.dilate(sub_dark, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
            sub_border_near = cv2.bitwise_and(sub_border, sub_dark_dil)
            if cv2.countNonZero(sub_border_near) >= 40:
                bk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(23, full_ww // 55), max(11, full_wh // 65)))
                b_closed = cv2.morphologyEx(sub_border_near, cv2.MORPH_CLOSE, bk)
                b_contours, _ = cv2.findContours(b_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for bcnt in b_contours:
                    bx, by, bw_s, bh_s = cv2.boundingRect(bcnt)
                    if bw_s < ui_ref_ww * 0.08 or bw_s > min(full_ww * 0.82, equiv_ww * 0.45):
                        continue
                    if bh_s < max(10, int(full_wh * 0.012)) or bh_s > full_wh * 0.55:
                        continue
                    gx, gy = x + bx, y + by
                    if _hud_excluded(gx + bw_s / 2.0 + ox_s, gy + bh_s / 2.0 + oy_s, gx + bw_s + ox_s):
                        continue
                    pad_x = max(32, int(round(bw_s * 0.16)))
                    pad_top = max(24, int(round(full_wh * 0.03)))
                    pad_bot = max(140, int(round(full_wh * 0.32)))
                    dark_coarse_boxes.append((
                        max(0, gx - pad_x),
                        max(0, gy - pad_top),
                        min(ww, gx + bw_s + pad_x),
                        min(wh, gy + bh_s + pad_bot),
                    ))
            continue
        cx = x + w / 2.0 + ox_s
        cy = y + h / 2.0 + oy_s
        # 若粗轮廓因地面阴影拉大，先不过早按粗中心排除，交给 _extract_body_box 精确提取正文盒后再做 HUD 排除
        if w <= min(full_ww * 0.82, equiv_ww * 0.44) and h <= full_wh * 0.55 and _hud_excluded(cx, cy, x + w + ox_s):
            continue
        dark_coarse_boxes.append((x, y, x + w, y + h))

    min_text_w = max(20, int(full_ww * 0.013))
    min_text_h = max(8, int(full_wh * 0.008))

    # 2a) 暗底内紧致文字簇：将亮沙地上的小地图蓝线与地面技能光效彻底过滤，防止与卡片粘连
    dark_text_dil = cv2.dilate(dark_conn, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 7)))
    text_on_dark = cv2.bitwise_and(text_conn, dark_text_dil)
    if cv2.countNonZero(text_on_dark) >= 12:
        tk_tight = cv2.getStructuringElement(cv2.MORPH_RECT, (max(29, full_ww // 45), max(16, full_wh // 48)))
        td_closed = cv2.morphologyEx(text_on_dark, cv2.MORPH_CLOSE, tk_tight)
        td_contours, _ = cv2.findContours(td_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for cnt in td_contours:
            x, y, w, h = cv2.boundingRect(cnt)
            if w < min_text_w or h < min_text_h:
                continue
            if _hud_excluded(x + w / 2.0 + ox_s, y + h / 2.0 + oy_s, x + w + ox_s):
                continue
            pad_x = max(54, int(round(w * 0.28)), int(round(full_ww * 0.13)) if w < max(48, int(full_ww * 0.035)) else 0)
            pad_y = max(30, int(round(h * 0.35)), int(round(full_wh * 0.08)) if w < max(48, int(full_ww * 0.035)) else 0)
            text_coarse_boxes.append((max(0, x - pad_x), max(0, y - pad_y), min(ww, x + w + pad_x), min(wh, y + h + pad_y)))

    # 2b) 全图文本簇兜底（覆盖强光渗透导致正文底偏亮的极端帧）
    tk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(45, full_ww // 28), max(22, full_wh // 36)))
    t_closed = cv2.morphologyEx(text_conn, cv2.MORPH_CLOSE, tk)
    t_contours, _ = cv2.findContours(t_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for cnt in t_contours:
        x, y, w, h = cv2.boundingRect(cnt)
        if w < min_text_w or h < min_text_h:
            continue
        eff_w = w
        if _hud_excluded(x + w / 2.0 + ox_s, y + h / 2.0 + oy_s, x + w + ox_s):
            # 若宽文本簇仅因右端串到右侧 HUD 被拒，而左半部分仍在有效视野内，截断右端再尝试提取卡片
            if (x + ox_s) < full_ww * 0.78 and (x + w + ox_s) > full_ww * 0.96:
                clipped_x2 = min(ww, max(x + min_text_w, int(round(full_ww * 0.855 - ox_s))))
                eff_w = clipped_x2 - x
                if eff_w < min_text_w or _hud_excluded(x + eff_w / 2.0 + ox_s, y + h / 2.0 + oy_s, x + eff_w + ox_s):
                    continue
            else:
                continue
        pad_x = max(54, int(round(eff_w * 0.28)), int(round(full_ww * 0.13)) if eff_w < max(48, int(full_ww * 0.035)) else 0)
        pad_y = max(30, int(round(h * 0.35)), int(round(full_wh * 0.08)) if eff_w < max(48, int(full_ww * 0.035)) else 0)
        text_coarse_boxes.append((max(0, x - pad_x), max(0, y - pad_y), min(ww, x + eff_w + pad_x), min(wh, y + h + pad_y)))

    # 分桶配额保留 + 去重（P1-F2）：
    # 1) 桶 A（暗底轮廓保底桶）：单卡保底前 10 / 双卡保底前 14，按暗底与边框结构分排序（不让 br_px==0 吃亏），
    #    确保满屏蓝/红掉落物标签时纯中性普通白卡/单行未鉴定卡稳定入围；
    # 2) 桶 B（蓝/红词缀优先桶）：单卡前 12 / 双卡前 16，保证暗图/特效密集下的稀有/魔法卡排最前即刻命中 break；
    # 3) 两桶按 ckey 去重合并，既控住暗图空屏耗时上限，又杜绝掉落物标签挤出纯白卡。
    red_strict_rank = (
        (work_masks["r"] >= 135)
        & (cv2.subtract(work_masks["r"], work_masks["g"]) >= 80)
        & (cv2.subtract(work_masks["r"], work_masks["b"]) >= 80)
        & (~work_masks["solid_red_bar"])
    )
    chroma_rank_u8 = np.uint8(work_masks["blue_text"] | red_strict_rank) * 255
    full_area_s = max(1.0, float(full_ww * full_wh))
    diag_s = max(1.0, math.hypot(full_ww, full_wh))

    def _anchor_penalty(cb_x1: int, cb_y1: int, cb_x2: int, cb_y2: int) -> float:
        if anchor_scaled is None:
            return 0.0
        ax_ord, ay_ord = anchor_scaled
        dx_o = max(0.0, cb_x1 - ax_ord, ax_ord - cb_x2)
        dy_o = max(0.0, cb_y1 - ay_ord, ay_ord - cb_y2)
        return (math.hypot(dx_o, dy_o) / diag_s) * 12000.0

    ordered_anchor_boxes: list[tuple[int, int, int, int]] = []
    seen_anchor_keys: set[tuple[int, int, int, int]] = set()
    for abox in anchor_search_boxes:
        akey = (abox[0] // 8, abox[1] // 8, abox[2] // 8, abox[3] // 8)
        if akey not in seen_anchor_keys:
            seen_anchor_keys.add(akey)
            ordered_anchor_boxes.append(abox)

    scored_dark_boxes: list[tuple[float, tuple[int, int, int, int], tuple[int, int, int, int]]] = []
    seen_dark_keys: set[tuple[int, int, int, int]] = set(seen_anchor_keys)
    for coarse_box in dark_coarse_boxes:
        ckey = (coarse_box[0] // 8, coarse_box[1] // 8, coarse_box[2] // 8, coarse_box[3] // 8)
        if ckey in seen_dark_keys:
            continue
        seen_dark_keys.add(ckey)
        cb_x1, cb_y1, cb_x2, cb_y2 = coarse_box
        t_px = int(cv2.countNonZero(text_mask[cb_y1:cb_y2, cb_x1:cb_x2]))
        b_px = int(cv2.countNonZero(border_mask[cb_y1:cb_y2, cb_x1:cb_x2]))
        if t_px < 8 and b_px < 40:
            continue
        d_px = int(cv2.countNonZero(dark_mask[cb_y1:cb_y2, cb_x1:cb_x2]))
        area_c = max(1, (cb_x2 - cb_x1) * (cb_y2 - cb_y1))
        dark_ratio_c = d_px / float(area_c)
        cb_w, cb_h = cb_x2 - cb_x1, cb_y2 - cb_y1
        card_shape_bonus = (
            1200.0
            if (ui_ref_ww * 0.075 <= cb_w <= min(full_ww * 0.82, equiv_ww * 0.44) and full_wh * 0.025 <= cb_h <= full_wh * 0.45)
            else 0.0
        )
        # 桶 A 纯结构分：按暗底紧实度 + 亮边框 + 卡片几何比例排序，纯白卡(br_px==0)与蓝/黄卡完全平等竞争
        dark_score = (
            dark_ratio_c * 2400.0
            + min(b_px, 6000) * 0.45
            + min(t_px, 3000) * 0.20
            + card_shape_bonus
            - (area_c / full_area_s) * 1400.0
            - _anchor_penalty(cb_x1, cb_y1, cb_x2, cb_y2)
        )
        scored_dark_boxes.append((dark_score, coarse_box, ckey))
    scored_dark_boxes.sort(key=lambda item: item[0], reverse=True)
    dark_quota = 10 if limit == 1 else 14
    selected_dark = scored_dark_boxes[:dark_quota]

    scored_text_boxes: list[tuple[float, tuple[int, int, int, int], tuple[int, int, int, int]]] = []
    seen_text_keys: set[tuple[int, int, int, int]] = set(seen_anchor_keys)
    for coarse_box in text_coarse_boxes:
        ckey = (coarse_box[0] // 8, coarse_box[1] // 8, coarse_box[2] // 8, coarse_box[3] // 8)
        if ckey in seen_text_keys:
            continue
        seen_text_keys.add(ckey)
        cb_x1, cb_y1, cb_x2, cb_y2 = coarse_box
        t_px = int(cv2.countNonZero(text_mask[cb_y1:cb_y2, cb_x1:cb_x2]))
        b_px = int(cv2.countNonZero(border_mask[cb_y1:cb_y2, cb_x1:cb_x2]))
        if t_px < 8 and b_px < 40:
            continue
        br_px = int(cv2.countNonZero(chroma_rank_u8[cb_y1:cb_y2, cb_x1:cb_x2]))
        area_c = max(1, (cb_x2 - cb_x1) * (cb_y2 - cb_y1))
        text_score = (
            min(br_px, 4000) * 2.0
            + min(t_px, 3000) * 0.4
            + min(b_px, 6000) * 0.25
            - (area_c / full_area_s) * 1200.0
            - _anchor_penalty(cb_x1, cb_y1, cb_x2, cb_y2)
        )
        scored_text_boxes.append((text_score, coarse_box, ckey))
    scored_text_boxes.sort(key=lambda item: item[0], reverse=True)
    text_quota = 12 if limit == 1 else 16

    # 按 ckey 去重合并：锚点框 -> 暗底结构保底桶(与基线顺序一致，纯白卡零漏检且不被掉落物标签抢先 break) -> 蓝/红词缀优先桶
    merged_keys: set[tuple[int, int, int, int]] = set(seen_anchor_keys)
    pruned_coarse_boxes: list[tuple[int, int, int, int]] = list(ordered_anchor_boxes)
    for _sc, box, ckey in selected_dark:
        if ckey in merged_keys:
            continue
        merged_keys.add(ckey)
        pruned_coarse_boxes.append(box)
    selected_text_cnt = 0
    for _sc, box, ckey in scored_text_boxes:
        if ckey in merged_keys:
            continue
        merged_keys.add(ckey)
        pruned_coarse_boxes.append(box)
        selected_text_cnt += 1
        if selected_text_cnt >= text_quota:
            break

    candidates: list[dict[str, Any]] = []
    seen_body_boxes: set[tuple[int, int, int, int]] = set()

    for coarse_box in pruned_coarse_boxes:
        body_scaled = _extract_body_box(work, coarse_box, ref_size=(full_ww, full_wh), full_masks=work_masks)
        if body_scaled is None:
            continue
        bx1, by1, bx2, by2 = body_scaled
        bcx, bcy = (bx1 + bx2) / 2.0 + ox_s, (by1 + by2) / 2.0 + oy_s
        if _hud_excluded(bcx, bcy, bx2 + ox_s):
            # 若正文盒仅因右扩并入右上地图词缀 HUD 被拒，而粗候选左侧仍在有效视野内，裁掉右侧 HUD 带重抽一次
            hud_cut = min(ww, int(round(full_ww * 0.842 - ox_s)))
            if (coarse_box[0] + ox_s) < full_ww * 0.78 and hud_cut > coarse_box[0] + 40:
                clipped_cbox = (coarse_box[0], coarse_box[1], min(coarse_box[2], hud_cut), coarse_box[3])
                clipped_masks = {k: v[:, :hud_cut] for k, v in work_masks.items()}
                retry_body = _extract_body_box(
                    work[:, :hud_cut],
                    clipped_cbox,
                    ref_size=(full_ww, full_wh),
                    full_masks=clipped_masks,
                )
                if retry_body is None:
                    continue
                bx1, by1, bx2, by2 = retry_body
                bcx, bcy = (bx1 + bx2) / 2.0 + ox_s, (by1 + by2) / 2.0 + oy_s
                if _hud_excluded(bcx, bcy, bx2 + ox_s):
                    continue
            else:
                continue
        box_key = (bx1 // 4, by1 // 4, bx2 // 4, by2 // 4)
        if box_key in seen_body_boxes:
            continue
        seen_body_boxes.add(box_key)

        cand = _evaluate_body_candidate(bx1, by1, bx2, by2, dark_mask, text_mask, border_mask)
        if cand is not None:
            candidates.append(cand)
            if limit == 1 and cand["score"] >= 10.0 and (anchor is None or cand["distanceNorm"] <= 0.16):
                break

    # 若常规阈值(44)仅检出整卡位于光标下方的疑似通货悬停 Tooltip（而上方可能存在亮沙透底的真实玩法卡片），
    # 同样放行 upper_anchor_box 的 fx 阈值(58/66) 探测，由评分择优裁决！
    only_below_anchor_cands = (
        bool(candidates)
        and upper_anchor_box is not None
        and anchor_scaled is not None
        and all(_is_suspect_below_tooltip(item) for item in candidates)
    )
    if not candidates or only_below_anchor_cands:
        # 战斗技能特效/亮沙地+小地图叠层透底兜底（常规阈值 44 完全漏检或仅命中光标下方 Tooltip 时触发；上限 <=66 绝不吞并稀有标题栏暗金底）
        fx_boxes: list[tuple[int, int, int, int]] = (
            [upper_anchor_box] if only_below_anchor_cands and upper_anchor_box is not None else list(anchor_search_boxes)
        )
        micro_body_h_lim = max(28, int(round(full_wh * 0.036)))
        below_probe_pad = max(48, int(round(full_wh * 0.14)))
        found_fx_anchor = False
        for fx_box in fx_boxes:
            for fx_dark_thr in (58, 66):
                fx_body = _extract_body_box(
                    work, fx_box, ref_size=(full_ww, full_wh), dark_threshold=fx_dark_thr, full_masks=work_masks
                )
                if fx_body is None:
                    continue
                fbx1, fby1, fbx2, fby2 = fx_body
                fbcx, fbcy = (fbx1 + fbx2) / 2.0 + ox_s, (fby1 + fby2) / 2.0 + oy_s
                if _hud_excluded(fbcx, fbcy, fbx2 + ox_s):
                    continue
                max_hdr_s = max(32, int(round(full_wh * 0.070)))
                sub_y1 = max(0, fby1 - max_hdr_s)
                sub_x1 = max(0, fbx1 - 4)
                sub_x2 = min(ww, fbx2 + 4)
                extra_below = below_probe_pad if (fby2 - fby1) <= micro_body_h_lim else 4
                sub_y2 = min(wh, fby2 + extra_below)
                if sub_x2 <= sub_x1 or sub_y2 <= sub_y1:
                    continue
                sub_patch = work[sub_y1:sub_y2, sub_x1:sub_x2]
                loc_dm, loc_tm, loc_bm = _card_foreground_mask(sub_patch)
                fx_dm = np.uint8(np.max(sub_patch, axis=2) <= fx_dark_thr) * 255
                cand = _evaluate_body_candidate(
                    fbx1,
                    fby1,
                    fbx2,
                    fby2,
                    fx_dm,
                    loc_tm,
                    loc_bm,
                    m_ox=sub_x1,
                    m_oy=sub_y1,
                    fx_mode=True,
                )
                if cand is not None and (anchor_scaled is None or cand["distanceNorm"] <= 0.25):
                    candidates.append(cand)
                    found_fx_anchor = True
            if found_fx_anchor:
                break

    if not candidates:
        # 无锚点或锚点偏离场景的亮背景半透明卡片兜底：仅在 max_ch<=66 暗底邻域内聚类纯净蓝/严红词缀文字簇（彻底隔绝沙漠黄/橙岩石）
        fx_dark_66 = np.uint8(work_masks["max_ch"] <= 66) * 255
        fx_red_strict = (
            (work_masks["r"] >= 135)
            & (cv2.subtract(work_masks["r"], work_masks["g"]) >= 80)
            & (cv2.subtract(work_masks["r"], work_masks["b"]) >= 80)
            & (~work_masks["solid_red_bar"])
        )
        fx_br_text = np.uint8(work_masks["blue_text"] | fx_red_strict) * 255
        if bool(exclude_hud) and is_full_window_scan and ww >= 160 and wh >= 120:
            edge_x = max(8, int(round(full_ww * 0.012)))
            edge_top = max(12, int(round(full_wh * 0.035)))
            edge_bot = max(16, int(round(full_wh * 0.14)))
            for arr in (fx_dark_66, fx_br_text):
                arr[:, :edge_x] = 0
                arr[:, max(0, ww - edge_x) :] = 0
                arr[:edge_top, :] = 0
                arr[max(0, wh - edge_bot) :, :] = 0
        if has_hud_overlap:
            fx_dark_66[:local_hud_ry, local_hud_rx:] = 0
            fx_br_text[:local_hud_ry, local_hud_rx:] = 0
        fx_text_on_dark = cv2.bitwise_and(
            fx_br_text,
            cv2.dilate(fx_dark_66, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 7))),
        )
        if cv2.countNonZero(fx_text_on_dark) >= 40:
            tk_fx = cv2.getStructuringElement(cv2.MORPH_RECT, (max(29, full_ww // 45), max(16, full_wh // 48)))
            fx_closed = cv2.morphologyEx(fx_text_on_dark, cv2.MORPH_CLOSE, tk_fx)
            fx_contours, _ = cv2.findContours(fx_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            fx_ranked: list[tuple[int, tuple[int, int, int, int]]] = []
            for cnt in fx_contours:
                x, y, w_c, h_c = cv2.boundingRect(cnt)
                if w_c < min_text_w or h_c < min_text_h:
                    continue
                if _hud_excluded(x + w_c / 2.0 + ox_s, y + h_c / 2.0 + oy_s, x + w_c + ox_s):
                    continue
                px_cnt = int(cv2.countNonZero(fx_text_on_dark[y : y + h_c, x : x + w_c]))
                if px_cnt < 40:
                    continue
                pad_x = max(54, int(round(w_c * 0.28)), int(round(full_ww * 0.13)) if w_c < max(48, int(full_ww * 0.035)) else 0)
                pad_y = max(30, int(round(h_c * 0.35)), int(round(full_wh * 0.08)) if w_c < max(48, int(full_ww * 0.035)) else 0)
                fx_cbox = (max(0, x - pad_x), max(0, y - pad_y), min(ww, x + w_c + pad_x), min(wh, y + h_c + pad_y))
                fx_ranked.append((px_cnt, fx_cbox))
            fx_ranked.sort(key=lambda item: item[0], reverse=True)
            micro_body_h_lim = max(28, int(round(full_wh * 0.036)))
            below_probe_pad = max(48, int(round(full_wh * 0.14)))
            seen_fx_boxes: set[tuple[int, int, int, int]] = set()
            for _px_cnt, fx_cbox in fx_ranked[:6]:
                fx_body = _extract_body_box(
                    work, fx_cbox, ref_size=(full_ww, full_wh), dark_threshold=66, full_masks=work_masks
                )
                if fx_body is None:
                    continue
                fbx1, fby1, fbx2, fby2 = fx_body
                fbcx, fbcy = (fbx1 + fbx2) / 2.0 + ox_s, (fby1 + fby2) / 2.0 + oy_s
                if _hud_excluded(fbcx, fbcy, fbx2 + ox_s):
                    continue
                bkey = (fbx1 // 4, fby1 // 4, fbx2 // 4, fby2 // 4)
                if bkey in seen_fx_boxes:
                    continue
                seen_fx_boxes.add(bkey)
                max_hdr_s = max(32, int(round(full_wh * 0.070)))
                sub_y1 = max(0, fby1 - max_hdr_s)
                sub_x1 = max(0, fbx1 - 4)
                sub_x2 = min(ww, fbx2 + 4)
                extra_below = below_probe_pad if (fby2 - fby1) <= micro_body_h_lim else 4
                sub_y2 = min(wh, fby2 + extra_below)
                if sub_x2 <= sub_x1 or sub_y2 <= sub_y1:
                    continue
                sub_patch = work[sub_y1:sub_y2, sub_x1:sub_x2]
                loc_dm, loc_tm, loc_bm = _card_foreground_mask(sub_patch)
                fx_dm = np.uint8(np.max(sub_patch, axis=2) <= 66) * 255
                cand = _evaluate_body_candidate(
                    fbx1,
                    fby1,
                    fbx2,
                    fby2,
                    fx_dm,
                    loc_tm,
                    loc_bm,
                    m_ox=sub_x1,
                    m_oy=sub_y1,
                    fx_mode=True,
                    strict_header_dark=True,
                )
                if cand is not None:
                    candidates.append(cand)
                    if limit == 1 and cand["score"] >= 10.0 and (anchor is None or cand["distanceNorm"] <= 0.16):
                        break

    if not candidates:
        return []

    candidates.sort(key=lambda item: item["score"], reverse=True)
    selected: list[dict[str, Any]] = []
    for item in candidates:
        if anchor is not None and item["distanceNorm"] > 0.45:
            continue
        if any(_card_boxes_overlap(item["cardBox"], kept["cardBox"]) for kept in selected):
            continue
        selected.append(item)
        if len(selected) >= limit:
            break

    return [
        _build_located_card_dict(item, ox=ox, oy=oy, roi_w=roi_w, roi_h=roi_h, full_h=full_h)
        for item in selected
    ]


def locate_mechanic_card(
    image_bgr: np.ndarray,
    *,
    anchor: tuple[float, float] | None = None,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
) -> dict[str, Any] | None:
    """定位地图内特殊玩法卡片（保险箱/花园根须等），支持局部追踪 ROI 并严格按全屏坐标排除 HUD。"""
    cards = locate_mechanic_cards(
        image_bgr,
        anchor=anchor,
        roi_offset=roi_offset,
        full_frame_size=full_frame_size,
        max_cards=1,
    )
    return cards[0] if cards else None


def _merge_rois(
    rois: list[tuple[int, int, int, int]],
    *,
    gap_px: int = 24,
) -> list[tuple[int, int, int, int]]:
    """合并相互重叠或紧邻的候选局部 ROI，减少重复计算。"""
    if not rois:
        return []
    merged: list[list[int]] = []
    for x1, y1, x2, y2 in sorted(rois, key=lambda r: (r[0], r[1])):
        did_merge = False
        for cur in merged:
            if (
                x1 <= cur[2] + gap_px
                and x2 >= cur[0] - gap_px
                and y1 <= cur[3] + gap_px
                and y2 >= cur[1] - gap_px
            ):
                cur[0] = min(cur[0], x1)
                cur[1] = min(cur[1], y1)
                cur[2] = max(cur[2], x2)
                cur[3] = max(cur[3], y2)
                did_merge = True
                break
        if not did_merge:
            merged.append([x1, y1, x2, y2])
    return [(r[0], r[1], r[2], r[3]) for r in merged]


def fast_screen_has_card_candidate(
    image_bgr: np.ndarray,
    *,
    full_frame_size: tuple[int, int] | None = None,
) -> tuple[bool, list[tuple[int, int, int, int]]]:
    """540p 步进零拷贝极速粗筛（4K 下 [::4, ::4] 仅 960×540，无卡画面 < 8ms 短路返回）。

    返回 (has_candidate, merged_full_rois)，每个 ROI 为原图坐标系 (x1, y1, x2, y2)。
    """
    if image_bgr is None or image_bgr.size == 0:
        return False, []
    h, w = image_bgr.shape[:2]
    full_w, full_h = full_frame_size if full_frame_size is not None else (w, h)
    if h < 120 or w < 160:
        return False, []

    step = max(1, h // 540)
    small = image_bgr[::step, ::step]
    sh, sw = small.shape[:2]

    # 仅保留非顶/底 HUD 排除区的有效视野带（大幅削减像素量）
    y_lo = max(0, int(sh * 0.10))
    y_hi = min(sh, int(sh * 0.82))
    x_hi = min(sw, int(sw * 0.985))
    if y_hi - y_lo < 40 or x_hi < 80:
        return False, []

    crop = np.ascontiguousarray(small[y_lo:y_hi, :x_hi])
    ch, cw = crop.shape[:2]
    b, g, r = cv2.split(crop)
    max_ch = cv2.max(cv2.max(b, g), r)
    _, dark_u8 = cv2.threshold(max_ch, 44, 255, cv2.THRESH_BINARY_INV)

    # 极速文字前景掩膜：纯 uint8 SIMD 差值，无 int16 分配
    br_diff = cv2.subtract(b, r)
    bg_diff = cv2.subtract(b, g)
    blue_u8 = cv2.bitwise_and(
        cv2.threshold(b, 99, 255, cv2.THRESH_BINARY)[1],
        cv2.bitwise_and(
            cv2.threshold(br_diff, 11, 255, cv2.THRESH_BINARY)[1],
            cv2.threshold(bg_diff, 11, 255, cv2.THRESH_BINARY)[1],
        ),
    )
    rg_diff = cv2.subtract(r, g)
    rb_diff = cv2.subtract(r, b)
    red_u8 = cv2.bitwise_and(
        cv2.threshold(r, 134, 255, cv2.THRESH_BINARY)[1],
        cv2.bitwise_and(
            cv2.threshold(rg_diff, 69, 255, cv2.THRESH_BINARY)[1],
            cv2.threshold(rb_diff, 69, 255, cv2.THRESH_BINARY)[1],
        ),
    )
    chroma_text = cv2.bitwise_or(blue_u8, red_u8)

    # 剥离最大化窗口左右外扩纯黑边（如 GetWindowRect left=-12）与右上角固定地图词缀列表内侧，
    # 防止窗口黑边或右侧 HUD 将卡片拖入 _is_in_hud_exclusion(nx2 > 0.982) 误杀。
    if full_frame_size is None or (w == full_w and h == full_h):
        edge_x = max(4, int(round(sw * 0.012)))
        hud_rx = min(cw, int(round(sw * 0.855)))
        hud_ry = max(0, min(ch, int(round(sh * 0.56)) - y_lo))
        dark_u8[:, :edge_x] = 0
        if edge_x < cw:
            dark_u8[:, max(0, cw - edge_x) :] = 0
        chroma_text[:, :edge_x] = 0
        if edge_x < cw:
            chroma_text[:, max(0, cw - edge_x) :] = 0
        if hud_ry > 0 and hud_rx < cw:
            dark_u8[:hud_ry, hud_rx:] = 0
            chroma_text[:hud_ry, hud_rx:] = 0

    raw_rois: list[tuple[int, int, int, int]] = []
    pad_x_min = max(72, int(round(full_w * 0.055)))
    pad_top_min = max(84, int(round(full_h * 0.095)))
    pad_bot_min = max(120, int(round(full_h * 0.145)))

    def _push_full_roi(
        sx: int,
        sy: int,
        s_w: int,
        s_h: int,
        *,
        min_pad_x: int = 0,
        min_pad_top: int = 0,
        min_pad_bot: int = 0,
    ) -> None:
        fx1 = sx * step
        fy1 = (sy + y_lo) * step
        fx2 = min(w, (sx + s_w) * step)
        fy2 = min(h, (sy + y_lo + s_h) * step)
        fw = fx2 - fx1
        fh = fy2 - fy1
        px = max(pad_x_min, min_pad_x, int(round(fw * 0.32)))
        pt = max(pad_top_min, min_pad_top, int(round(fh * 0.35)))
        pb = max(pad_bot_min, min_pad_bot, int(round(fh * 0.40)))
        raw_rois.append((max(0, fx1 - px), max(0, fy1 - pt), min(w, fx2 + px), min(h, fy2 + pb)))

    # 路径 1a：蓝/红词缀文字簇 + 局部暗底校验（先做暗底内紧致聚类剥离亮地面小地图蓝线，再保留常规文本簇兜底）
    if cv2.countNonZero(chroma_text) >= 10:
        min_tw = max(18, int(sw * 0.032))
        min_th = max(5, int(sh * 0.010))
        dark_dil = cv2.dilate(dark_u8, cv2.getStructuringElement(cv2.MORPH_RECT, (7, 5)))
        chroma_on_dark = cv2.bitwise_and(chroma_text, dark_dil)
        if cv2.countNonZero(chroma_on_dark) >= 8:
            tk_tight = cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, sw // 45), max(9, sh // 48)))
            td_closed = cv2.morphologyEx(chroma_on_dark, cv2.MORPH_CLOSE, tk_tight)
            td_contours, _ = cv2.findContours(td_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for cnt in td_contours:
                x, y, bw, bh = cv2.boundingRect(cnt)
                if bw < min_tw or bh < min_th:
                    continue
                if _is_in_hud_exclusion(x + bw / 2.0, y + y_lo + bh / 2.0, x + bw, sw, sh):
                    continue
                dx1 = max(0, x - 6)
                dy1 = max(0, y - 4)
                dx2 = min(cw, x + bw + 6)
                dy2 = min(ch, y + bh + 4)
                area = max(1, (dx2 - dx1) * (dy2 - dy1))
                if cv2.countNonZero(dark_u8[dy1:dy2, dx1:dx2]) / float(area) >= 0.16:
                    _push_full_roi(x, y, bw, bh)

        tk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(21, sw // 28), max(11, sh // 36)))
        t_closed = cv2.morphologyEx(chroma_text, cv2.MORPH_CLOSE, tk)
        t_contours, _ = cv2.findContours(t_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for cnt in t_contours:
            x, y, bw, bh = cv2.boundingRect(cnt)
            if bw < min_tw or bh < min_th:
                continue
            if _is_in_hud_exclusion(x + bw / 2.0, y + y_lo + bh / 2.0, x + bw, sw, sh):
                continue
            dx1 = max(0, x - 6)
            dy1 = max(0, y - 4)
            dx2 = min(cw, x + bw + 6)
            dy2 = min(ch, y + bh + 4)
            area = max(1, (dx2 - dx1) * (dy2 - dy1))
            if cv2.countNonZero(dark_u8[dy1:dy2, dx1:dx2]) / float(area) >= 0.16:
                _push_full_roi(x, y, bw, bh)

    # 路径 1b：窄幅红字未鉴定/腐化独立低门槛（覆盖 1080p/2K/4K 中文 3 字「未鉴定」卡）
    if cv2.countNonZero(red_u8) >= 6:
        rk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(11, sw // 64), max(9, sh // 48)))
        r_closed = cv2.morphologyEx(red_u8, cv2.MORPH_CLOSE, rk)
        r_contours, _ = cv2.findContours(r_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        min_rw = max(9, int(sw * 0.013))
        min_rh = max(4, int(sh * 0.008))
        narrow_red_pad_x = max(pad_x_min, int(round(full_w * 0.12)))
        narrow_red_pad_bot = max(pad_bot_min, int(round(full_h * 0.20)))
        for cnt in r_contours:
            x, y, bw, bh = cv2.boundingRect(cnt)
            if bw < min_rw or bh < min_rh or bw > sw * 0.45 or bh > sh * 0.35:
                continue
            if _is_in_hud_exclusion(x + bw / 2.0, y + y_lo + bh / 2.0, x + bw, sw, sh):
                continue
            dx1 = max(0, x - 8)
            dy1 = max(0, y - 6)
            dx2 = min(cw, x + bw + 8)
            dy2 = min(ch, y + bh + 6)
            area = max(1, (dx2 - dx1) * (dy2 - dy1))
            if cv2.countNonZero(dark_u8[dy1:dy2, dx1:dx2]) / float(area) >= 0.16:
                _push_full_roi(x, y, bw, bh, min_pad_x=narrow_red_pad_x, min_pad_bot=narrow_red_pad_bot)

    # 路径 2：紧凑暗黑正文盒 + 暗底内亮字校验；当暗黑地面导致暗区超限或右端跨界并入暗岩石时，
    # 在暗区内对亮边框/白字做局部聚类提取候选子框
    if cv2.countNonZero(dark_u8) >= int(sw * sh * 0.002):
        kh = cv2.getStructuringElement(cv2.MORPH_RECT, (max(9, sw // 85), 3))
        kv = cv2.getStructuringElement(cv2.MORPH_RECT, (3, max(3, sh // 180)))
        d_closed = cv2.morphologyEx(dark_u8, cv2.MORPH_CLOSE, kh)
        d_closed = cv2.morphologyEx(d_closed, cv2.MORPH_CLOSE, kv)
        d_contours, _ = cv2.findContours(d_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        bright_u8 = None
        k_near3 = None
        k_sub_h = None
        min_dw = sw * 0.09
        max_dw = sw * 0.45
        min_dh = sh * 0.022
        max_dh = sh * 0.62
        sub_min_w = max(24, int(sw * 0.045))
        sub_min_h = max(5, int(sh * 0.010))
        sub_pad_bot = max(pad_bot_min, int(round(full_h * 0.24)))
        for cnt in d_contours:
            x, y, bw, bh = cv2.boundingRect(cnt)
            if bw < min_dw or bh < min_dh:
                continue
            spans_right_edge_from_playfield = (x < sw * 0.78) and ((x + bw) > sw * 0.94)
            if bw <= max_dw and bh <= max_dh and not spans_right_edge_from_playfield:
                if _is_in_hud_exclusion(x + bw / 2.0, y + y_lo + bh / 2.0, x + bw, sw, sh):
                    continue
                if bright_u8 is None:
                    _, bright_u8 = cv2.threshold(max_ch, 100, 255, cv2.THRESH_BINARY)
                sub_bright = cv2.countNonZero(bright_u8[y : y + bh, x : x + bw])
                if sub_bright >= 10:
                    _push_full_roi(x, y, bw, bh)
                continue

            # 超尺寸暗区（暗黑地图/花园密林）：在暗区内部提取与暗底交界的亮边框/白字候选子框，兼容普通白卡
            if bright_u8 is None:
                _, bright_u8 = cv2.threshold(max_ch, 100, 255, cv2.THRESH_BINARY)
            sub_bright_img = bright_u8[y : y + bh, x : x + bw]
            if cv2.countNonZero(sub_bright_img) < 16:
                continue
            if k_near3 is None:
                k_near3 = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
                k_sub_h = cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, sw // 42), max(9, sh // 48)))
            sub_dark_dil = cv2.dilate(dark_u8[y : y + bh, x : x + bw], k_near3)
            edge_bright = cv2.bitwise_and(sub_bright_img, sub_dark_dil)
            if cv2.countNonZero(edge_bright) < 12:
                continue
            b_closed = cv2.morphologyEx(edge_bright, cv2.MORPH_CLOSE, k_sub_h)
            b_contours, _ = cv2.findContours(b_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for bcnt in b_contours:
                bx, by, bbw, bbh = cv2.boundingRect(bcnt)
                if bbw < sub_min_w or bbw > max_dw or bbh < sub_min_h or bbh > max_dh:
                    continue
                gx = x + bx
                gy = y + by
                if _is_in_hud_exclusion(gx + bbw / 2.0, gy + y_lo + bbh / 2.0, gx + bbw, sw, sh):
                    continue
                probe_y2 = min(ch, gy + bbh + max(12, int(sh * 0.08)))
                probe_area = max(1, bbw * max(1, probe_y2 - gy))
                if cv2.countNonZero(dark_u8[gy:probe_y2, gx : gx + bbw]) / float(probe_area) >= 0.20:
                    _push_full_roi(gx, gy, bbw, bbh, min_pad_bot=sub_pad_bot)

    if not raw_rois:
        return False, []
    merged = _merge_rois(raw_rois, gap_px=max(24, int(round(full_w * 0.015))))
    return True, merged


def detect_watchable_mechanic_cards(
    image_bgr: np.ndarray,
    *,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
    max_cards: int = 2,
    hint_icon_size: int | None = None,
    hint_currency_keys: list[str] | tuple[str, ...] | None = None,
    use_fast_prefilter: bool = True,
    asset_dir_str: str | None = None,
) -> list[dict[str, Any]]:
    """后台轻感知：全程零 OCR 检出 0~max_cards 张带有效通货托盘的常驻玩法卡片。

    防误报硬门槛：卡片下方 trayRegion 必须检出至少 1 个有效通货图标，
    彻底排除装备悬停 Tooltip、怪物词缀框、右侧地图词缀列表等非玩法面板。
    """
    if image_bgr is None or image_bgr.size == 0:
        return []
    limit = max(1, int(max_cards))
    roi_h, roi_w = image_bgr.shape[:2]
    ox = int(roi_offset[0]) if roi_offset else 0
    oy = int(roi_offset[1]) if roi_offset else 0
    if full_frame_size is not None:
        full_w = max(roi_w + ox, int(full_frame_size[0]))
        full_h = max(roi_h + oy, int(full_frame_size[1]))
    else:
        full_w, full_h = roi_w, roi_h

    located: list[dict[str, Any]] = []
    locate_quota = max(limit + 2, 4)
    if use_fast_prefilter and ox == 0 and oy == 0 and full_frame_size is None:
        has_cand, cand_rois = fast_screen_has_card_candidate(image_bgr, full_frame_size=(full_w, full_h))
        if not has_cand:
            return []
        for rx1, ry1, rx2, ry2 in cand_rois:
            sub = image_bgr[ry1:ry2, rx1:rx2]
            if sub.size == 0:
                continue
            sub_cards = locate_mechanic_cards(
                sub,
                roi_offset=(rx1, ry1),
                full_frame_size=(full_w, full_h),
                max_cards=locate_quota,
            )
            located.extend(sub_cards)
    else:
        located = locate_mechanic_cards(
            image_bgr,
            roi_offset=(ox, oy),
            full_frame_size=(full_w, full_h),
            max_cards=locate_quota,
        )

    if not located:
        return []

    # 跨 ROI 去重并按分数降序排序，保留多出候选以防第一张无通货槽被剔除后漏掉有效卡片
    located.sort(key=lambda item: float(item.get("score") or 0.0), reverse=True)
    deduped: list[dict[str, Any]] = []
    for card in located:
        cr = card["cardRegion"]
        box = (cr["x"], cr["y"], cr["x"] + cr["width"], cr["y"] + cr["height"])
        if any(
            _card_boxes_overlap(
                box,
                (
                    k["cardRegion"]["x"],
                    k["cardRegion"]["y"],
                    k["cardRegion"]["x"] + k["cardRegion"]["width"],
                    k["cardRegion"]["y"] + k["cardRegion"]["height"],
                ),
            )
            for k in deduped
        ):
            continue
        deduped.append(card)

    watchable: list[dict[str, Any]] = []
    default_prio = ("chaos", "alchemy", "scouring", "alteration", "wisdom", "transmutation", "vaal")
    prio_keys = tuple(hint_currency_keys) if hint_currency_keys else default_prio
    for card in deduped:
        tray = card["trayRegion"]
        lx1 = max(0, int(tray["x"]) - ox)
        ly1 = max(0, int(tray["y"]) - oy)
        lx2 = min(roi_w, lx1 + int(tray["width"]))
        ly2 = min(roi_h, ly1 + int(tray["height"]))
        if lx2 - lx1 < 20 or ly2 - ly1 < 20:
            continue
        tray_bgr = image_bgr[ly1:ly2, lx1:lx2]
        raw_icons = detect_currency_icons_in_tray(
            tray_bgr,
            frame_height=full_h,
            asset_dir_str=asset_dir_str,
            hint_icon_size=hint_icon_size,
            priority_keys=prio_keys,
            stop_after_first=False,
        )
        if not raw_icons and hint_icon_size is not None:
            raw_icons = detect_currency_icons_in_tray(
                tray_bgr,
                frame_height=full_h,
                asset_dir_str=asset_dir_str,
                hint_icon_size=None,
                priority_keys=prio_keys,
                stop_after_first=False,
            )
        # 硬门槛 1：至少检出 1 个高置信度有效通货图标（且不超过合理玩法快捷栏上限 7 个）
        if not raw_icons or len(raw_icons) > 7:
            continue
        cr = card["cardRegion"]
        body_bottom_y = int(cr["y"]) + int(cr["height"])
        card_cx = int(cr["x"]) + int(cr["width"]) / 2.0
        min_gap_y = -max(10, int(round(full_h * 0.009)))
        max_gap_y = max(48, int(round(full_h * 0.058)))
        valid_icons: list[dict[str, Any]] = []
        for item in raw_icons:
            reg = item.get("region")
            if not isinstance(reg, dict):
                continue
            conf = float(item.get("confidence") or 0.0)
            col_conf = float(item.get("colorConfidence") or 0.0)
            if conf < 0.87 or col_conf < 0.80:
                continue
            abs_x = int(tray["x"]) + int(reg["x"])
            abs_y = int(tray["y"]) + int(reg["y"])
            iw = int(reg["width"])
            ih = int(reg["height"])
            gap_y = abs_y - body_bottom_y
            if gap_y < min_gap_y or gap_y > max_gap_y:
                continue
            ic_cx = abs_x + iw / 2.0
            # 通货图标必须落在卡片水平投影范围内（允许微小外探）
            if ic_cx < int(cr["x"]) - iw * 0.35 or ic_cx > int(cr["x"]) + int(cr["width"]) + iw * 0.35:
                continue
            valid_icons.append({**item, "_absX": abs_x, "_absY": abs_y, "_iw": iw, "_ih": ih})
        if not valid_icons:
            continue
        # 硬门槛 2：通货组整体必须水平居中于卡片正下方（彻底过滤装备 Tooltip 下方偏置的背包/仓库通货格）
        group_left = min(item["_absX"] for item in valid_icons)
        group_right = max(item["_absX"] + item["_iw"] for item in valid_icons)
        group_cx = (group_left + group_right) / 2.0
        max_center_dx = max(28.0, float(cr["width"]) * 0.28)
        if abs(group_cx - card_cx) > max_center_dx:
            continue
        # 硬门槛 3：标题栏左右边框与正文暗底结构同时达标
        hq = card.get("headerQuality") or {}
        if float(hq.get("bodyDarkRatio") or 0.0) < 0.38:
            continue
        if float(hq.get("borderRatio") or 0.0) < 0.12:
            continue
        if float(hq.get("sideMin") or 0.0) < 0.06 and min(float(hq.get("topEdge") or 0.0), float(hq.get("botEdge") or 0.0)) < 0.55:
            continue

        icon_bottoms = [
            int(item["_absY"]) + int(item["_ih"])
            for item in valid_icons
        ]
        icon_sizes = [
            int(item.get("iconSize") or item["_ih"] or 0)
            for item in valid_icons
            if int(item.get("iconSize") or item["_ih"] or 0) >= 16
        ]
        currency_bottom_y = max(icon_bottoms) if icon_bottoms else (int(tray["y"]) + int(tray["height"]))
        watchable.append(
            {
                "cardRegion": cr,
                "bodyRegion": card["bodyRegion"],
                "trayRegion": tray,
                "currencyBottomY": int(currency_bottom_y),
                "center": {
                    "x": int(round(cr["x"] + cr["width"] / 2.0)),
                    "y": int(round(cr["y"] + cr["height"] / 2.0)),
                },
                "rarity": card["rarity"],
                "currencyCount": len(valid_icons),
                "currencyKeys": [str(item["key"]) for item in valid_icons],
                "iconSize": int(round(float(np.median(icon_sizes)))) if icon_sizes else None,
                "score": card["score"],
            }
        )
        if len(watchable) >= limit:
            break

    # 按横向位置从左到右稳定排序
    watchable.sort(key=lambda item: (item["center"]["x"], item["center"]["y"]))
    return watchable


# ---------- 全客户区 540p 双路径提名、原图联合精验唯一选卡与稳态几何预测 ----------

_LEGAL_CURRENCY_GROUPS = (
    # 未鉴定（含可选瓦尔）
    frozenset({"wisdom", "vaal"}),
    # 普通白卡
    frozenset({"transmutation", "alchemy", "orb-of-chance", "vaal"}),
    # 魔法蓝卡
    frozenset({"alteration", "augmentation", "regal", "scouring", "vaal"}),
    # 稀有黄卡
    frozenset({"chaos", "scouring", "exalted", "vaal"}),
)

_PROPOSAL_TEMPLATE_KEYS = ("chaos", "scouring", "alchemy", "alteration", "transmutation", "wisdom")


def validate_currency_combination(
    rarity: str,
    currency_keys: list[str] | set[str] | tuple[str, ...],
) -> tuple[bool, str]:
    """校验卡片下方通货组合是否符合 PoE1 地图玩法快捷栏的合法通货约束，防背包/掉落堆叠误检。"""
    keys = {str(k or "").strip().lower() for k in (currency_keys or ()) if str(k or "").strip()}
    if not keys:
        return False, "empty_currencies"
    if len(keys) > 7:
        return False, "too_many_currencies"

    # 互斥通货硬约束：白卡专属 / 蓝卡专属 / 黄卡专属通货绝不会在同一张玩法卡托盘同时出现
    has_rare_only = bool(keys & _RARE_STRONG_CURRENCIES)
    has_magic_only = bool(keys & _MAGIC_STRONG_CURRENCIES)
    has_normal_only = bool(keys & _NORMAL_STRONG_CURRENCIES)
    if sum(1 for flag in (has_rare_only, has_magic_only, has_normal_only) if flag) > 1:
        return False, "conflicting_rarity_currencies"
    if "wisdom" in keys and (has_rare_only or has_magic_only or has_normal_only or "scouring" in keys):
        return False, "wisdom_mixed_with_roll_currency"

    if not any(keys.issubset(group) for group in _LEGAL_CURRENCY_GROUPS):
        return False, "illegal_currency_subset"

    r = str(rarity or "").strip().lower()
    if r == "unique" and (has_rare_only or has_magic_only or has_normal_only or "scouring" in keys):
        # 传奇卡无法使用常规洗词通货（但若标题色域误判，允许由强通货证据修正稀有度）
        pass
    return True, "ok"


def detect_inventory_grid_pattern(
    image_bgr: np.ndarray,
    tray_region: dict[str, int],
    *,
    icon_size: int,
    roi_offset: tuple[int, int] = (0, 0),
) -> bool:
    """检测候选托盘区域是否实际位于背包/仓库的多行等距方格矩阵内（12×5 背包防误检）。"""
    if image_bgr is None or image_bgr.size == 0 or not tray_region or icon_size < 16:
        return False
    ih, iw = image_bgr.shape[:2]
    ox, oy = int(roi_offset[0]), int(roi_offset[1])
    tx = int(tray_region["x"]) - ox
    ty = int(tray_region["y"]) - oy
    tw = int(tray_region["width"])
    th = int(tray_region["height"])
    if tw < icon_size * 2 or th < icon_size:
        return False
    # 背包/仓库网格在当前行正下方紧邻同样节距的多行方格边框（周期 ≈ icon_size * 1.15~1.45）
    cell_step = int(round(icon_size * 1.25))
    check_y1 = max(0, ty)
    check_y2 = min(ih, ty + cell_step * 4)
    check_x1 = max(0, tx)
    check_x2 = min(iw, tx + max(tw, cell_step * 4))
    if check_y2 - check_y1 < cell_step * 3 or check_x2 - check_x1 < cell_step * 3:
        return False
    patch = image_bgr[check_y1:check_y2, check_x1:check_x2]
    gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
    # 背包网格具有极其规则的周期性暗灰水平+竖直细格线
    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    col_energy = np.mean(gx, axis=0)
    row_energy = np.mean(gy, axis=1)
    if float(col_energy.max()) < 18.0 or float(row_energy.max()) < 18.0:
        return False
    col_peaks = np.flatnonzero(col_energy >= max(16.0, float(np.percentile(col_energy, 88))))
    row_peaks = np.flatnonzero(row_energy >= max(16.0, float(np.percentile(row_energy, 88))))

    def _count_periodic_lines(indices: np.ndarray, step_est: float) -> int:
        if indices.size < 3:
            return 0
        groups: list[float] = []
        start = int(indices[0])
        prev = start
        for idx in indices[1:]:
            cur = int(idx)
            if cur - prev <= 3:
                prev = cur
            else:
                groups.append((start + prev) / 2.0)
                start = cur
                prev = cur
        groups.append((start + prev) / 2.0)
        if len(groups) < 3:
            return 0
        periodic = 0
        for i in range(len(groups) - 1):
            d = groups[i + 1] - groups[i]
            if step_est * 0.72 <= d <= step_est * 1.45:
                periodic += 1
        return periodic

    v_periodic = _count_periodic_lines(col_peaks, float(cell_step))
    h_periodic = _count_periodic_lines(row_peaks, float(cell_step))
    # 同时存在 >=3 组周期竖线与 >=3 组周期横线，说明处于多行背包/仓库方格矩阵内
    return v_periodic >= 3 and h_periodic >= 3


def detect_card_screen_edge_clipping(
    image_bgr: np.ndarray,
    card_region: dict[str, int] | None,
    body_region: dict[str, int] | None,
    *,
    full_frame_size: tuple[int, int] | None = None,
    roi_offset: tuple[int, int] = (0, 0),
) -> tuple[bool, str]:
    """检测卡片正文是否被物理客户区外边界裁切导致缺字风险（绝不把截断卡片当作完整词缀放行）。"""
    if image_bgr is None or image_bgr.size == 0 or not card_region or not body_region:
        return False, ""
    ih, iw = image_bgr.shape[:2]
    ox, oy = int(roi_offset[0]), int(roi_offset[1])
    full_w = int(full_frame_size[0]) if full_frame_size is not None else (ox + iw)
    full_h = int(full_frame_size[1]) if full_frame_size is not None else (oy + ih)

    bx = int(body_region["x"])
    by = int(body_region["y"])
    bw = int(body_region["width"])
    bh = int(body_region["height"])
    cx = int(card_region["x"])
    cy = int(card_region["y"])
    cw = int(card_region["width"])
    ch = int(card_region["height"])
    if bw <= 0 or bh <= 0:
        return False, ""

    edge_tol = 4
    near_left = bx <= edge_tol or cx <= edge_tol
    near_right = (bx + bw) >= (full_w - edge_tol) or (cx + cw) >= (full_w - edge_tol)
    near_top = cy <= edge_tol
    near_bottom = (by + bh) >= (full_h - edge_tol)
    if not (near_left or near_right or near_top or near_bottom):
        return False, ""

    lx1 = max(0, bx - ox)
    ly1 = max(0, by - oy)
    lx2 = min(iw, lx1 + bw)
    ly2 = min(ih, ly1 + bh)
    if lx2 <= lx1 + 8 or ly2 <= ly1 + 8:
        return True, "body_out_of_screen"

    body_bgr = image_bgr[ly1:ly2, lx1:lx2]
    masks = _compute_body_color_masks(body_bgr, ref_height=full_h)
    text_union = masks["body_text_union"]
    strip_px = min(6, max(3, int(round(full_h * 0.004))))
    if near_left and int(np.count_nonzero(text_union[:, :strip_px])) >= 10:
        return True, "clipped_left_screen_edge"
    if near_right and int(np.count_nonzero(text_union[:, max(0, text_union.shape[1] - strip_px) :])) >= 10:
        return True, "clipped_right_screen_edge"
    if near_top and cy <= 2:
        return True, "clipped_top_screen_edge"
    if near_bottom and int(np.count_nonzero(text_union[max(0, text_union.shape[0] - strip_px) :, :])) >= 10:
        return True, "clipped_bottom_screen_edge"
    return False, ""


def _verify_540p_template_hit_color_and_slot(
    small_bgr: np.ndarray,
    small_gray: np.ndarray,
    key: str,
    px: int,
    py: int,
    tw_s: int,
    th_s: int,
    asset_dir_str: str | None = None,
) -> bool:
    """在 540p 模板峰值处做亚毫秒级彩色相关性与局部暗槽校验，过滤地面/血球/技能光效误命中。"""
    sh, sw = small_gray.shape[:2]
    if px < 0 or py < 0 or px + tw_s > sw or py + th_s > sh:
        return False
    patch_g = small_gray[py : py + th_s, px : px + tw_s]
    if patch_g.size == 0 or int(patch_g.max()) - int(patch_g.min()) < 36:
        return False
    try:
        _tw, mask, _g_stats, bgr_stats = _scaled_currency_template(key, th_s, asset_dir_str)
        if _tw != tw_s or int(np.count_nonzero(mask)) < 20:
            return False
        patch_bgr = small_bgr[py : py + th_s, px : px + tw_s].astype(np.float32)
        color_conf = _color_ncc_at(patch_bgr, mask, bgr_stats)
        if color_conf < 0.62:
            return False
    except Exception:
        return False
    # 局部暗槽外圈校验（允许悬停亮框，过滤大面积亮色技能球/UI）
    pad = max(2, int(round(min(tw_s, th_s) * 0.18)))
    ox1, oy1 = max(0, px - pad), max(0, py - pad)
    ox2, oy2 = min(sw, px + tw_s + pad), min(sh, py + th_s + pad)
    ring = np.ones((oy2 - oy1, ox2 - ox1), dtype=bool)
    ring[py - oy1 : py - oy1 + th_s, px - ox1 : px - ox1 + tw_s] = False
    ring_px = small_gray[oy1:oy2, ox1:ox2][ring]
    if ring_px.size >= 8 and float(np.percentile(ring_px, 50)) > 145.0:
        return False
    return True


def propose_card_rois_540p(
    image_bgr: np.ndarray,
    *,
    full_frame_size: tuple[int, int] | None = None,
    asset_dir_str: str | None = None,
    max_proposals: int = 16,
) -> dict[str, Any]:
    """540p 全客户区双路径候选提名（路径 A：短水平标题线+近方槽框/等距排列+文本暗底；路径 B：轻模板反推）。

    复用同一份 540p 缩图，不再串行叠加旧粗筛；HUD 区域仅降权不挖死盲区；溢出时设 overflow=True 禁止截断宣称唯一。
    """
    if image_bgr is None or image_bgr.size == 0:
        return {"rois": [], "proposals": [], "overflow": False, "templateSeeds": [], "metrics": {"proposeMs": 0.0}}
    t0 = time.perf_counter()
    h, w = image_bgr.shape[:2]
    full_w, full_h = full_frame_size if full_frame_size is not None else (w, h)
    if h < 120 or w < 160:
        return {"rois": [], "proposals": [], "overflow": False, "templateSeeds": [], "metrics": {"proposeMs": 0.0}}

    scale = min(1.0, 540.0 / float(max(1, h)))
    if scale < 0.999:
        small = cv2.resize(
            image_bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        small = image_bgr
    sh, sw = small.shape[:2]
    ui_ref_sw = _ui_ref_width(sw, sh)
    equiv_sw = _ui_equiv_16_9_width(sh)
    inv_sx = w / float(max(1, sw))
    inv_sy = h / float(max(1, sh))
    small_gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    small_gray_f = small_gray.astype(np.float32)

    raw_items: list[dict[str, Any]] = []
    template_seeds: list[dict[str, Any]] = []

    def _add_proposal(
        x1: int,
        y1: int,
        x2: int,
        y2: int,
        *,
        source: str,
        priority: float,
        seed_point: tuple[int, int] | None = None,
        seed_keys: list[str] | None = None,
        seed_box: tuple[int, int, int, int] | None = None,
    ) -> None:
        rx1 = max(0, min(w - 1, int(x1)))
        ry1 = max(0, min(h - 1, int(y1)))
        rx2 = max(rx1 + 1, min(w, int(x2)))
        ry2 = max(ry1 + 1, min(h, int(y2)))
        rw, rh = rx2 - rx1, ry2 - ry1
        if rw < 64 or rh < 48:
            return
        if (rw * rh) / float(max(1, w * h)) >= 0.65:
            return
        cx_full = (rx1 + rx2) / 2.0
        cy_full = (ry1 + ry2) / 2.0
        hud_demoted = _is_in_hud_exclusion(cx_full, cy_full, float(rx2), full_w, full_h)
        raw_items.append(
            {
                "roi": (rx1, ry1, rx2, ry2),
                "source": source,
                "priority": float(priority) - (3.0 if hud_demoted else 0.0),
                "hudDemoted": hud_demoted,
                "seedPoint": seed_point,
                "seedKeys": list(seed_keys) if seed_keys else None,
                "seedBox": seed_box,
            }
        )

    # ---------- 路径 B：540p 单次 TM_CCOEFF_NORMED 轻量通货模板提名 + 亚毫秒彩图/暗槽校验 ----------
    icon_sz_540 = max(14, int(round(sh * 0.0355)))
    if icon_sz_540 < sh - 4 and icon_sz_540 < sw - 4:
        raw_hits: list[tuple[float, int, int, int, int, str]] = []
        avail_templates = {item[0]: item for item in load_currency_templates(asset_dir_str)}
        for key in _PROPOSAL_TEMPLATE_KEYS:
            if key not in avail_templates:
                continue
            try:
                tw_s, _mask_s, tmpl_gray_s, _ = _scaled_currency_template_planes(key, icon_sz_540, asset_dir_str)
            except Exception:
                continue
            if tw_s >= sw or icon_sz_540 >= sh:
                continue
            score_map = cv2.matchTemplate(small_gray_f, tmpl_gray_s, cv2.TM_CCOEFF_NORMED)
            if score_map.size == 0:
                continue
            for _ in range(6):
                _, peak, _, (px, py) = cv2.minMaxLoc(score_map)
                if peak < 0.72:
                    break
                if _verify_540p_template_hit_color_and_slot(
                    small, small_gray, key, px, py, tw_s, icon_sz_540, asset_dir_str
                ):
                    raw_hits.append((float(peak), px, py, tw_s, icon_sz_540, key))
                score_map[
                    max(0, py - icon_sz_540) : py + icon_sz_540 + 1,
                    max(0, px - tw_s) : px + tw_s + 1,
                ] = 0.0

        raw_hits.sort(key=lambda it: it[0], reverse=True)
        clusters: list[dict[str, Any]] = []
        for peak, px, py, tw_s, th_s, key in raw_hits:
            cx_s = px + tw_s / 2.0
            cy_s = py + th_s / 2.0
            merged_cluster = None
            for cl in clusters:
                if (
                    abs(cy_s - cl["cy"]) <= max(8.0, icon_sz_540 * 0.75)
                    and cl["x1"] - icon_sz_540 * 3.5 <= cx_s <= cl["x2"] + icon_sz_540 * 3.5
                ):
                    merged_cluster = cl
                    break
            if merged_cluster is None:
                clusters.append(
                    {
                        "x1": float(px),
                        "x2": float(px + tw_s),
                        "y1": float(py),
                        "y2": float(py + th_s),
                        "cy": cy_s,
                        "maxPeak": peak,
                        "keys": {key},
                        "count": 1,
                    }
                )
            else:
                merged_cluster["x1"] = min(merged_cluster["x1"], float(px))
                merged_cluster["x2"] = max(merged_cluster["x2"], float(px + tw_s))
                merged_cluster["y1"] = min(merged_cluster["y1"], float(py))
                merged_cluster["y2"] = max(merged_cluster["y2"], float(py + th_s))
                merged_cluster["cy"] = (merged_cluster["y1"] + merged_cluster["y2"]) / 2.0
                merged_cluster["maxPeak"] = max(merged_cluster["maxPeak"], peak)
                merged_cluster["keys"].add(key)
                merged_cluster["count"] += 1

        for cl in clusters:
            gx1 = int(round(cl["x1"] * inv_sx))
            gx2 = int(round(cl["x2"] * inv_sx))
            gy1 = int(round(cl["y1"] * inv_sy))
            gy2 = int(round(cl["y2"] * inv_sy))
            gcx = (gx1 + gx2) // 2
            gcy = (gy1 + gy2) // 2
            half_w = max(int(round(full_w * 0.21)), (gx2 - gx1) // 2 + int(round(full_w * 0.14)))
            up_h = max(240, int(round(full_h * 0.40)))
            dn_h = max(56, int(round(full_h * 0.075)))
            template_seeds.append(
                {
                    "center": (gcx, gcy),
                    "trayTopY": gy1,
                    "trayBottomY": gy2,
                    "keys": sorted(cl["keys"]),
                    "peak": round(cl["maxPeak"], 4),
                    "count": cl["count"],
                }
            )
            _add_proposal(
                gcx - half_w,
                gy1 - up_h,
                gcx + half_w,
                gy2 + dn_h,
                source="template_540p",
                priority=10.0 + cl["maxPeak"] * 4.0 + min(cl["count"], 3) * 0.8,
                seed_point=(gcx, gcy),
                seed_keys=sorted(cl["keys"]),
                seed_box=(gx1, gy1, gx2, gy2),
            )

    # ---------- 路径 A：同一份 540p 图上的几何双特征（短水平标题线 + 近方槽框/等距排列 + 词缀文本暗底） ----------
    b_s, g_s, r_s = cv2.split(small)
    max_ch_s = cv2.max(cv2.max(b_s, g_s), r_s)
    _, dark_u8_s = cv2.threshold(max_ch_s, 44, 255, cv2.THRESH_BINARY_INV)

    gy_abs = np.abs(cv2.Sobel(small_gray, cv2.CV_32F, 0, 1, ksize=3))
    h_edge_u8 = np.uint8(gy_abs >= 38.0) * 255
    h_lines_u8 = cv2.morphologyEx(
        h_edge_u8,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (max(24, int(round(ui_ref_sw * 0.055))), 1)),
    )
    h_contours, _ = cv2.findContours(h_lines_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    slot_dark_u8 = np.uint8(max_ch_s <= 68) * 255
    slot_contours, _ = cv2.findContours(slot_dark_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    slot_boxes: list[tuple[float, float, int, int]] = []
    min_slot_s = max(10, int(round(sh * 0.024)))
    max_slot_s = max(24, int(round(sh * 0.062)))
    for scnt in slot_contours:
        sx, sy, s_w, s_h = cv2.boundingRect(scnt)
        if min_slot_s <= s_h <= max_slot_s and min_slot_s <= s_w <= max_slot_s * 7:
            aspect = s_w / float(max(1, s_h))
            if 0.65 <= aspect <= 7.5:
                slot_boxes.append((sx + s_w / 2.0, sy + s_h / 2.0, s_w, s_h))

    header_lines: list[tuple[int, int, int, int, float]] = []
    for hcnt in h_contours:
        hx, hy, hw_s, hh_s = cv2.boundingRect(hcnt)
        if hw_s < ui_ref_sw * 0.075 or hw_s > min(sw * 0.82, equiv_sw * 0.46) or hh_s > max(12, int(sh * 0.035)):
            continue
        h_cx = hx + hw_s / 2.0
        header_lines.append((hx, hy, hw_s, hh_s, h_cx))
        matched_slot = None
        for scx, scy, s_w, s_h in slot_boxes:
            dy = scy - hy
            if sh * 0.035 <= dy <= sh * 0.38 and abs(scx - h_cx) <= max(24.0, hw_s * 0.42):
                matched_slot = (scx, scy, s_w, s_h)
                break
        if matched_slot is not None:
            scx, scy, _sw_m, sh_m = matched_slot
            rx1 = int(round((hx - max(28, hw_s * 0.32)) * inv_sx))
            rx2 = int(round((hx + hw_s + max(28, hw_s * 0.32)) * inv_sx))
            ry1 = int(round((hy - max(28, sh * 0.10)) * inv_sy))
            ry2 = int(round((scy + sh_m * 2.0) * inv_sy))
            _add_proposal(rx1, ry1, rx2, ry2, source="geom_header_slot", priority=8.0)

    # A1b. 暗图兜底几何提名：上下平行卡片横线（标题底线 + 正文底线）且中间为高纯度暗底正文，
    # 防止暗背景下托盘暗槽与地面融合导致同屏第 2 张疑似卡片在 540p 漏提名
    header_lines.sort(key=lambda item: item[1])
    for idx_i, (hx1, hy1, hw1, _hh1, cx1) in enumerate(header_lines):
        for hx2, hy2, hw2, _hh2, cx2 in header_lines[idx_i + 1 :]:
            dy = hy2 - hy1
            if dy < max(16, int(round(sh * 0.035))):
                continue
            if dy > int(round(sh * 0.38)):
                break
            if abs(cx1 - cx2) > max(18.0, min(hw1, hw2) * 0.25):
                continue
            if min(hw1, hw2) / float(max(1, max(hw1, hw2))) < 0.72:
                continue
            bx1 = max(0, min(hx1, hx2) + 4)
            bx2 = min(sw, max(hx1 + hw1, hx2 + hw2) - 4)
            by1 = min(sh - 1, hy1 + 3)
            by2 = max(by1 + 1, hy2 - 3)
            if bx2 - bx1 < 24 or by2 - by1 < 10:
                continue
            # 要求正文内部纯黑占比高（暗底卡片特征）
            inner_dark = float(np.mean(max_ch_s[by1:by2, bx1:bx2] <= 32))
            if inner_dark < 0.58:
                continue
            pad_x_b = max(28, int(round(max(hw1, hw2) * 0.32)))
            rx1 = int(round((min(hx1, hx2) - pad_x_b) * inv_sx))
            rx2 = int(round((max(hx1 + hw1, hx2 + hw2) + pad_x_b) * inv_sx))
            ry1 = int(round((hy1 - max(36, int(round(sh * 0.11)))) * inv_sy))
            ry2 = int(round((hy2 + max(56, int(round(sh * 0.14)))) * inv_sy))
            box_seed = (
                int(round(((cx1 + cx2) * 0.5) * inv_sx)),
                min(h - 1, int(round((hy2 + max(14, int(round(sh * 0.036)))) * inv_sy))),
            )
            _add_proposal(rx1, ry1, rx2, ry2, source="geom_header_box", priority=7.2, seed_point=box_seed)
            break

    # A2. 轻量 540p 蓝/红文字暗底簇（直接在当前 540p 复用，不重复缩放；门槛对齐 PoE 明亮词缀蓝/红字并要求真黑底，过滤暗蓝冰柱/墙影噪声）
    blue_u8_s = cv2.bitwise_and(
        cv2.threshold(b_s, 134, 255, cv2.THRESH_BINARY)[1],
        cv2.bitwise_and(
            cv2.threshold(cv2.subtract(b_s, r_s), 21, 255, cv2.THRESH_BINARY)[1],
            cv2.threshold(cv2.subtract(b_s, g_s), 13, 255, cv2.THRESH_BINARY)[1],
        ),
    )
    red_u8_s = cv2.bitwise_and(
        cv2.threshold(r_s, 134, 255, cv2.THRESH_BINARY)[1],
        cv2.bitwise_and(
            cv2.threshold(cv2.subtract(r_s, g_s), 69, 255, cv2.THRESH_BINARY)[1],
            cv2.threshold(cv2.subtract(r_s, b_s), 69, 255, cv2.THRESH_BINARY)[1],
        ),
    )
    chroma_s = cv2.bitwise_or(blue_u8_s, red_u8_s)
    if cv2.countNonZero(chroma_s) >= 10:
        dark_dil_s = cv2.dilate(dark_u8_s, cv2.getStructuringElement(cv2.MORPH_RECT, (7, 5)))
        chroma_on_dark_s = cv2.bitwise_and(chroma_s, dark_dil_s)
        if cv2.countNonZero(chroma_on_dark_s) >= 8:
            tk_s = cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, sw // 42), max(9, sh // 45)))
            td_s = cv2.morphologyEx(chroma_on_dark_s, cv2.MORPH_CLOSE, tk_s)
            td_cnts, _ = cv2.findContours(td_s, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            min_tw_s = max(14, int(ui_ref_sw * 0.025))
            min_th_s = max(4, int(sh * 0.009))
            for cnt in td_cnts:
                cx_t, cy_t, bw_t, bh_t = cv2.boundingRect(cnt)
                if bw_t < min_tw_s or bh_t < min_th_s or bw_t > min(sw * 0.82, equiv_sw * 0.45) or bh_t > sh * 0.45:
                    continue
                # 要求文字簇本身坐落在高纯度纯黑正文底框内（排除蓝紫墙面光效邻接灰暗阴影）
                if float(np.mean(max_ch_s[cy_t : cy_t + bh_t, cx_t : cx_t + bw_t] <= 26)) < 0.35:
                    continue
                # 要求文字暗底簇上方合理范围内存在水平标题横线能量，过滤地面光效与左上人物头像噪声
                hdr_probe_y1 = max(0, cy_t - max(24, int(round(sh * 0.11))))
                hdr_probe_y2 = min(sh, cy_t + max(8, int(round(sh * 0.02))))
                hdr_probe_x1 = max(0, cx_t - max(12, bw_t // 4))
                hdr_probe_x2 = min(sw, cx_t + bw_t + max(12, bw_t // 4))
                if int(cv2.countNonZero(h_lines_u8[hdr_probe_y1:hdr_probe_y2, hdr_probe_x1:hdr_probe_x2])) < max(16, int(ui_ref_sw * 0.025)):
                    continue
                pad_x_s = max(48, int(round(bw_t * 0.38)), int(round(sw * 0.08)))
                pad_top_s = max(44, int(round(sh * 0.10)))
                pad_bot_s = max(64, int(round(sh * 0.16)))
                _add_proposal(
                    int(round((cx_t - pad_x_s) * inv_sx)),
                    int(round((cy_t - pad_top_s) * inv_sy)),
                    int(round((cx_t + bw_t + pad_x_s) * inv_sx)),
                    int(round((cy_t + bh_t + pad_bot_s) * inv_sy)),
                    source="text_dark_540p",
                    priority=6.5,
                )

    raw_items.sort(key=lambda it: it["priority"], reverse=True)
    merged_proposals: list[dict[str, Any]] = []
    min_seed_sep_x = max(96.0, float(full_w) * 0.065)
    min_seed_sep_y = max(48.0, float(full_h) * 0.045)
    for item in raw_items:
        x1, y1, x2, y2 = item["roi"]
        cx = (x1 + x2) / 2.0
        cy = (y1 + y2) / 2.0
        item_seed = item.get("seedPoint")
        duplicate = False
        for kept in merged_proposals:
            kept_seed = kept.get("seedPoint")
            # 严禁合并两个来自不同独立槽组/种子的提名（避免同屏上下/左右双卡因搜索区重叠被吞掉第二张！）
            if item_seed is not None and kept_seed is not None:
                sdx = abs(float(item_seed[0]) - float(kept_seed[0]))
                sdy = abs(float(item_seed[1]) - float(kept_seed[1]))
                if sdx > min_seed_sep_x or sdy > min_seed_sep_y:
                    continue
                if sdx <= max(44.0, float(full_h) * 0.040) and sdy <= max(28.0, float(full_h) * 0.028):
                    duplicate = True
                    break
                continue
            kx1, ky1, kx2, ky2 = kept["roi"]
            kcx = (kx1 + kx2) / 2.0
            kcy = (ky1 + ky2) / 2.0
            ix1 = max(x1, kx1)
            iy1 = max(y1, ky1)
            ix2 = min(x2, kx2)
            iy2 = min(y2, ky2)
            inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
            area_cur = max(1, (x2 - x1) * (y2 - y1))
            area_kept = max(1, (kx2 - kx1) * (ky2 - ky1))
            union = max(1, area_cur + area_kept - inter)
            iou = inter / float(union)
            cur_cover = inter / float(area_cur)
            # 无种子碎片提名（text_dark_540p 等）仅允许：
            # 1) 与另一无种子提名（kept_seed is None）按 IoU >= 0.30 互并；
            # 2) 若 kept 带独立种子（kept_seed is not None），仅当无种子中心紧贴 kept_seed 对应同一张卡时才归并，
            #    严禁向上/向下 432px 的大 ROI 吞并位于上方 20px/60px 的独立疑似卡！
            is_unseeded_overlap = (
                item_seed is None
                and (
                    (iou >= 0.30 and kept_seed is None)
                    or (
                        kept_seed is not None
                        and cur_cover >= 0.52
                        and abs(cx - float(kept_seed[0])) <= float(full_w) * 0.08
                        and 0.0 <= (float(kept_seed[1]) - cy) <= float(full_h) * 0.16
                    )
                )
            )
            if (
                is_unseeded_overlap
                or (
                    iou >= 0.62
                    and abs(cx - kcx) <= max(100.0, float(full_w) * 0.065)
                    and abs(cy - kcy) <= max(72.0, float(full_h) * 0.075)
                )
            ):
                if kept.get("seedPoint") is None and item_seed is not None:
                    kept["seedPoint"] = item_seed
                if kept_seed is None:
                    ux1, uy1, ux2, uy2 = min(kx1, x1), min(ky1, y1), max(kx2, x2), max(ky2, y2)
                    if ((ux2 - ux1) * (uy2 - uy1)) / float(max(1, w * h)) < 0.45:
                        kept["roi"] = (ux1, uy1, ux2, uy2)
                duplicate = True
                break
        if not duplicate:
            merged_proposals.append(dict(item))

    overflow = len(merged_proposals) > max(1, int(max_proposals))
    return {
        "rois": [it["roi"] for it in merged_proposals[: max(1, int(max_proposals))]],
        "proposals": merged_proposals[: max(1, int(max_proposals))],
        "totalProposals": len(merged_proposals),
        "overflow": overflow,
        "templateSeeds": template_seeds,
        "metrics": {"proposeMs": round((time.perf_counter() - t0) * 1000.0, 2)},
    }


def _compute_card_body_wide_dark_mask(
    sub_bgr: np.ndarray,
    full_w: int,
    *,
    full_h: int | None = None,
    dark_threshold: int = 44,
) -> np.ndarray:
    """提取卡片正文连续宽暗底掩膜：兼容亮地面半透明白卡(<=44)与亮透底庄园卡(<=64)并水平桥接单行细字笔画，不误连离散地面碎石。"""
    max_ch = np.max(sub_bgr, axis=2)
    dark_u8 = np.uint8(max_ch <= int(dark_threshold)) * 255
    ui_ref_w = _ui_ref_width(full_w, full_h) if (full_h is not None and int(full_h) > 0) else int(full_w)
    # 小宽度水平闭运算桥接正文内部单行文字笔画断裂（如单行白卡「由神圣动物守卫」横穿 39px 矮正文盒），
    # 随后再做宽水平开运算，确保零碎暗岩/草丛不会连成假宽带。
    bridge_w = max(15, int(round(ui_ref_w * 0.010)))
    bridged = cv2.morphologyEx(
        dark_u8,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_RECT, (bridge_w, 1)),
    )
    open_k = cv2.getStructuringElement(cv2.MORPH_RECT, (max(72, int(round(ui_ref_w * 0.055))), 1))
    return cv2.morphologyEx(bridged, cv2.MORPH_OPEN, open_k)


def _assess_card_header_frame(
    image_bgr: np.ndarray,
    card: dict[str, Any],
    *,
    full_h: int,
) -> dict[str, Any]:
    """结构评估候选卡片标题栏四边梯度完整度（区分完整闭框、单边局部缺损/遮挡真卡与多边开放式无框 HUD）。"""
    empty = {"closed": False, "botOk": False, "missingSides": 4}
    ih, iw = image_bgr.shape[:2]
    tr = card.get("titleRegion") or {}
    br = card.get("bodyRegion") or {}
    tx1 = max(0, int(tr.get("x", 0)))
    ty1 = max(0, int(tr.get("y", 0)))
    tw = int(tr.get("width", 0))
    th = int(tr.get("height", 0))
    tx2 = min(iw, tx1 + tw)
    ty2 = min(ih, ty1 + th)
    if tx2 - tx1 < 40 or ty2 - ty1 < 12:
        return empty

    band = max(3, int(round(full_h * 0.004)))
    pad = band + 2
    body_top_y = int(br.get("y", ty2)) if isinstance(br, dict) and br.get("y") is not None else ty2
    # 若定位阶段仅取了单行标题高度（例如双行稀有卡标题受特效冲白降级为 normal），额外探查标准双行标题顶边，
    # 避免误杀真实双行卡；开放式 HUD（如地图词缀栏）在单/双行高度均缺失顶边与左侧竖边。
    cand_tops: list[int] = [ty1]
    if (ty2 - ty1) < max(42, int(round(full_h * 0.046))):
        dbl_h = max(44, int(round(full_h * 0.050)))
        dbl_top = max(0, body_top_y - dbl_h)
        if dbl_top + 4 < ty1:
            cand_tops.append(dbl_top)

    min_top = min(cand_tops)
    px1 = max(0, tx1 - pad)
    py1 = max(0, min_top - pad)
    px2 = min(iw, tx2 + pad)
    py2 = min(ih, ty2 + pad)
    patch = image_bgr[py1:py2, px1:px2]
    if patch.size == 0 or patch.shape[0] < 8 or patch.shape[1] < 20:
        return empty

    gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
    gy = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))

    rel_bot = ty2 - py1
    rel_lx = tx1 - px1
    rel_rx = tx2 - px1
    bot_band = gy[max(0, rel_bot - band - 2) : min(gy.shape[0], rel_bot + band + 1), rel_lx:rel_rx]
    if bot_band.size == 0:
        return empty
    bot_cov = float(np.mean(np.max(bot_band, axis=0) >= 26.0))
    bot_ok = bot_cov >= 0.68

    best_missing = 4
    for c_top in cand_tops:
        rel_top = c_top - py1
        top_span = band + (4 if c_top != ty1 else 1)
        top_band = gy[max(0, rel_top - top_span) : min(gy.shape[0], rel_top + top_span + 1), rel_lx:rel_rx]
        top_ok = bool(top_band.size > 0 and float(np.mean(np.max(top_band, axis=0) >= 26.0)) >= 0.68)
        left_band = gx[rel_top:rel_bot, max(0, rel_lx - band) : min(gx.shape[1], rel_lx + band + 2)]
        right_band = gx[rel_top:rel_bot, max(0, rel_rx - band - 2) : min(gx.shape[1], rel_rx + band + 1)]
        left_ok = True if tx1 <= 3 else bool(left_band.size > 0 and float(np.mean(np.max(left_band, axis=1) >= 26.0)) >= 0.55)
        right_ok = True if tx2 >= iw - 3 else bool(right_band.size > 0 and float(np.mean(np.max(right_band, axis=1) >= 26.0)) >= 0.55)
        missing = (0 if bot_ok else 1) + (0 if top_ok else 1) + (0 if left_ok else 1) + (0 if right_ok else 1)
        if missing < best_missing:
            best_missing = missing
    return {
        "closed": best_missing == 0,
        "botOk": bot_ok,
        "missingSides": best_missing,
    }


def _has_closed_card_header_frame(
    image_bgr: np.ndarray,
    card: dict[str, Any],
    *,
    full_h: int,
) -> bool:
    """兼容封装：判断候选卡片标题栏是否四边完整闭合。"""
    return bool(_assess_card_header_frame(image_bgr, card, full_h=full_h)["closed"])


def _refine_card_above_tray_seed(
    image_bgr: np.ndarray,
    seed_point: tuple[int, int],
    *,
    roi_offset: tuple[int, int],
    full_frame_size: tuple[int, int],
    allow_bright_fallback: bool = True,
) -> list[dict[str, Any]]:
    """以 540p 独立托盘/卡片种子向上反推精确卡片框（返回全部紧邻候选，严禁因位置落入 HUD 角丢弃候选）。"""
    if image_bgr is None or image_bgr.size == 0:
        return []
    ih, iw = image_bgr.shape[:2]
    ox, oy = int(roi_offset[0]), int(roi_offset[1])
    full_w, full_h = int(full_frame_size[0]), int(full_frame_size[1])
    ui_ref_w = _ui_ref_width(full_w, full_h)
    equiv_w = _ui_equiv_16_9_width(full_h)
    sx = int(seed_point[0]) - ox
    sy = int(seed_point[1]) - oy
    if not (0 <= sx < iw and 0 <= sy < ih):
        return []

    half_w = max(220, int(round(equiv_w * 0.17)))
    up_h = max(180, int(round(full_h * 0.34)))
    icon_est = max(20, int(round(full_h * 0.0355)))
    sub_x1 = max(0, sx - half_w)
    sub_x2 = min(iw, sx + half_w)
    sub_y1 = max(0, sy - up_h)
    sub_y2 = min(ih, max(sub_y1 + 60, sy - int(round(icon_est * 0.45))))
    if sub_x2 - sub_x1 < 80 or sub_y2 - sub_y1 < 60:
        return []
    sub = image_bgr[sub_y1:sub_y2, sub_x1:sub_x2]
    # 亚毫秒连续宽黑带早筛：第一档 <=44 常规暗底 0ms 零额外开销直接放行；
    # 若第一档未过且为高置信通货种子，补一次 dark_threshold=64 宽暗带复检，放行亮透底庄园卡进入 locate_mechanic_cards。
    min_seed_dark_px = max(320, int(round(ui_ref_w * 0.055 * full_h * 0.014)))
    min_seed_dark_rows = max(10, int(round(full_h * 0.011)))
    sub_max_ch = np.max(sub, axis=2)
    passed_seed_dark = False
    if int(np.count_nonzero(sub_max_ch <= 44)) >= min_seed_dark_px:
        wide_dark = _compute_card_body_wide_dark_mask(sub, full_w, full_h=full_h, dark_threshold=44)
        if (
            int(np.count_nonzero(np.any(wide_dark > 0, axis=1))) >= min_seed_dark_rows
            and int(cv2.countNonZero(wide_dark)) >= min_seed_dark_px
        ):
            passed_seed_dark = True
    if not passed_seed_dark and allow_bright_fallback:
        if int(np.count_nonzero(sub_max_ch <= 64)) >= min_seed_dark_px:
            wide_dark_64 = _compute_card_body_wide_dark_mask(sub, full_w, full_h=full_h, dark_threshold=64)
            if (
                int(np.count_nonzero(np.any(wide_dark_64 > 0, axis=1))) >= min_seed_dark_rows
                and int(cv2.countNonZero(wide_dark_64)) >= min_seed_dark_px
            ):
                passed_seed_dark = True
    if not passed_seed_dark:
        return []
    def _filter_cards_for_seed(raw_cards: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for card in raw_cards:
            cr = card["cardRegion"]
            c_bot = int(cr["y"]) + int(cr["height"])
            c_cx = int(cr["x"]) + int(cr["width"]) / 2.0
            gap_y = int(seed_point[1]) - c_bot
            if -int(icon_est * 0.4) <= gap_y <= max(80, int(round(full_h * 0.09))) and abs(c_cx - seed_point[0]) <= max(
                135.0, float(cr["width"]) * 0.52
            ):
                min_tray_half = int(round(full_h * 0.132))
                tray_pad_x = max(18, int(round(full_h * 0.022)), min_tray_half - int(cr["width"]) // 2)
                tx1 = max(0, int(cr["x"]) - tray_pad_x)
                tx2 = min(full_w, int(cr["x"]) + int(cr["width"]) + tray_pad_x)
                ty1 = max(0, c_bot - max(4, int(round(full_h * 0.005))))
                ty2 = min(full_h, c_bot + max(56, int(round(full_h * 0.092))))
                out.append(
                    {
                        **card,
                        "trayRegion": {
                            "x": tx1,
                            "y": ty1,
                            "width": max(1, tx2 - tx1),
                            "height": max(1, ty2 - ty1),
                        },
                    }
                )
        return out

    # 优先用种子正上方锚点走极速直达路径（~8ms，跳过重型全 ROI 4 套形态学聚类；每个独立托盘种子均有独立 seed_point，
    # 同屏多卡各自命中互不干扰）；先按 gap_y 与水平对齐过滤出 matched，若 matched 为空（例如垂直紧邻双卡中
    # fast_anchor 命中了上方卡片被 gap_y 过滤），无缝回退 max_cards=4 完整局部定位再过滤！
    fast_anchor = (
        float(seed_point[0]),
        float(max(oy + sub_y1 + 12, int(seed_point[1]) - max(42, int(round(full_h * 0.085))))),
    )
    cards = locate_mechanic_cards(
        sub,
        anchor=fast_anchor,
        roi_offset=(ox + sub_x1, oy + sub_y1),
        full_frame_size=(full_w, full_h),
        max_cards=1,
        exclude_hud=False,
    )
    matched = _filter_cards_for_seed(cards)
    if not matched:
        cards = locate_mechanic_cards(
            sub,
            anchor=None,
            roi_offset=(ox + sub_x1, oy + sub_y1),
            full_frame_size=(full_w, full_h),
            max_cards=4,
            exclude_hud=False,
        )
        matched = _filter_cards_for_seed(cards)
    return matched


_NON_MECHANIC_ITEM_TOOLTIP_BODY_RE = re.compile(
    r"(?:物品等[级級]|item\s*level|需求等[级級]|requires\s*level|堆[叠疊][数數]量|stack\s*size|"
    r"右[键鍵]点[击擊]|right\s*click\s*this\s*item|物理[伤傷]害|攻[击擊]速度|暴[击擊]率|"
    r"护甲\s*[:：]|閃避值\s*[:：]|闪避值\s*[:：]|能量护盾\s*[:：]|品质\s*[:：]|品質\s*[:：]|"
    r"physical\s*damage|attacks\s*per\s*second|critical\s*strike\s*chance|armour\s*:|evasion\s*rating\s*:|energy\s*shield\s*:)",
    re.IGNORECASE,
)

# 地图信息/词缀列表 HUD、任务追踪、宝石提示等非玩法卡片面板特征（简繁英通用，绝不命中真玩法卡片）
_NON_MECHANIC_HUD_TITLE_RE = re.compile(
    r"(?:剩[余餘](?:超[过過])?\s*\d+\s*[只隻]怪物|(?:剩[余餘示]?|超[过過])\s*\d+\s*[只隻]|monsters?\s+remaining|"
    r"怪物等[级級]|monster\s+level|赛[季季]\s*[区區]|賽季\s*[区區]|"
    r"[随隨]意拾取|分流|支[线線]任[务務]|主[线線]任[务務]|任[务務]追[踪蹤]|quest\s*tracker|"
    r"裂[隙痕]碎片|裂痕裂片|breach\s+splinter|"
    r"[宝寶]石[无無]法升[级級]|藏身[处處]\s*[:：]|^\d+\s*/\s*\d+$|^\d+\s*金[币幣]$|^\d+\s*gold$)",
    re.IGNORECASE,
)

# 仅用于 uncertain_mode=True 多边缺损候选的快速正文形态复核（在排除全部非玩法黑名单之后），绝不用于 qualified 点击授权
_UNCERTAIN_ROLLABLE_AFFIX_LIKE_RE = re.compile(
    r"(?:[%％]|"
    r"(?:物品[数數]量|物品稀有度|[额額]外包含|[额額]外掉落|[额額]外生成|[内內]含|守[卫衛护護]|"
    r"冰[冻凍]|[冻凍][结結]|点[燃燃]|引爆|施放|[释釋]放|召[唤喚]|[宝寶]箱等[级級]|神[圣聖][动動]物|命能|命[运運]卡)|"
    r"\b(?:increased|more|additional|extra|contains?|contained|guarded|freezes?|ignites?|casts?|detonates?|summons?|quantity|rarity|lifeforce|sacred\s+fauna|support\s+gems?)\b)",
    re.IGNORECASE,
)

_NON_MECHANIC_HUD_BODY_RE = re.compile(
    r"(?:玩家的所有抗性上限|玩家技能的非[诅詛]咒光[环環]|"
    r"[区區]域[内內]的[异異]界[图圖][鉴鑑]掉落|[该該][区區]域物品掉落[数數]量|"
    r"[该該]地[图圖]的物品稀有度|怪物群[规規]模[扩擴]大|怪物[将將]生命上限的|"
    r"怪物暴[击擊][伤傷]害加成|未[鉴鑑]定的[区區]域|"
    r"剩[余餘](?:超[过過])?\s*\d+\s*[只隻]怪物|支[线線]任[务務]|主[线線]任[务務]|[宝寶]石[无無]法升[级級]|"
    r"players?\s+have\s+.*maximum\s+resistances|"
    r"non-curse\s+auras\s+from\s+skills|area\s+is\s+unidentified|"
    r"monsters?\s+remaining|monster\s+level\s*:|"
    r"monsters?\s+gain\s+\d+%.*maximum\s+life|monsters?\s+have\s+\d+%.*critical\s+strike|"
    r"item\s+quantity\s*:|item\s+rarity\s*:|monster\s+pack\s+size\s*:)",
    re.IGNORECASE,
)

_NON_MECHANIC_TITLE_BLACKLIST_RE = re.compile(
    r"(?:^(?:混沌石|重[铸鑄]石|点金石|點金石|改造石|增幅石|富豪石|瓦[尔爾][宝寶]珠|崇高石|神[圣聖]石|知[识識]卷[轴軸]|"
    r"[蜕蛻][变變]石|机会石|機會石|chaos\s*orb|orb\s*of\s*\w+|vaal\s*orb|regal\s*orb|exalted\s*orb|divine\s*orb|"
    r"scroll\s*of\s*wisdom)$|"
    r"(?:[长長短宽寬巨重双雙单單][剑劍刀斧锤錘弓杖枪槍矛戟]|[权權法魔短长長]杖|匕首|利爪|胸甲|[头頭]盔|手套|鞋子|靴子|盾牌|戒指|[项項][链鏈]|腰[带帶]|[药藥][剂劑]|护身符|箭袋)|"
    r"\b(?:sword|axe|mace|bow|wand|staff|dagger|claw|sceptre|helmet|gloves|boots|shield|ring|amulet|belt|flask|quiver|body\s*armour)\b)",
    re.IGNORECASE,
)

# 严格无歧义玩法核心名词（用于豁免装备词黑名单：例如「药剂师的保险箱」「暗影魔杖 保险箱」包含「药剂/魔杖」但明确是保险箱，
# 而「奥术魔杖」「命运戒指」不含核心玩法名词仍被装备黑名单 100% 拦截）
_STRONG_MECHANIC_TITLE_NOUN_RE = re.compile(
    r"(?:保[险險]箱|[宝寶]箱|锁箱|鎖箱|藏[宝寶]|箱子|根[须鬚]|神[圣聖]植物|庄园|莊園|花园|花園|精髓|神[龛龕]|"
    r"祭[坛壇]|圣[坛壇]|聖[壇坛]|遗物|遺物|strongbox|lockbox|harvest|sacred\s+flora|essence|shrine|altar)",
    re.IGNORECASE,
)

_MECHANIC_TITLE_POSITIVE_RE = re.compile(
    r"(?:保[险險]箱|[宝寶]箱|根[须鬚]|原始|[鲜鮮]活|活性|野性|荒野|灌木|[丛叢]|[种種]子|花园|花園|精髓|神[龛龕]|"
    r"神[圣聖]植物|命能|花[苞蕾]|藤蔓|"
    r"强盗|强[盜盗]|藏[宝寶]|箱子|锁箱|鎖箱|祭[坛壇]|异界|異界|[战戰]利品|遗物|遺物|圣[坛壇]|聖[壇坛]|"
    r"扭曲|植株|枯萎|凋零|[远遠]征|庄园|莊園|奥术|奧術|制图|製圖|珠宝|珠寶|命运|命運|"
    r"药剂师|藥劑師|特工|研究者|铁匠|鐵匠|护甲匠|護甲匠|宝石匠|寶石匠|工匠|占卜师|占卜師|"
    r"strongbox|chest|cache|coffer|vault|roots?|primal|vivid|wild|brambles?|harvest|plot|seed|pod|bulb|"
    r"grain|maw|vine|crop|grove|flora|essence|shrine|altar|relic|lockbox|arcanist|artisan|cartographer|diviner|"
    r"gemcutter|jeweller|ornate|armourer|blacksmith|chemist|operative|researcher|remnant|runic|monolith)",
    re.IGNORECASE,
)

_MECHANIC_BODY_POSITIVE_KEYWORDS = (
    "神圣动物",
    "神聖動物",
    "命能",
    "命运卡",
    "命運卡",
    "荒林鬼灵",
    "荒林鬼靈",
    "保险箱",
    "保險箱",
    "守卫",
    "守衛",
    "守护",
    "守護",
    "额外包含",
    "額外包含",
    "额外掉落",
    "額外掉落",
    "额外生成",
    "額外生成",
    "通货物品",
    "通貨物品",
    "区域怪物",
    "區域怪物",
    "怪物群",
    "神圣",
    "冻结",
    "凍結",
    "引爆",
    "复生",
    "復生",
    "毒云",
    "冰霜新星",
    "烈焰风暴",
    "闪电风暴",
    "遭遇战",
    "遭遇戰",
    "精髓",
    "sacredfauna",
    "lifeforce",
    "stackeddeck",
    "strongbox",
    "guardedby",
    "additionalcurrency",
    "additionaldivination",
    "additionalstacked",
    "containsadditional",
    "extrapacks",
    "raremonsters",
    "magicmonsters",
    "detonates",
    "freezes",
    "wildwoodwisp",
    "essence",
    "imprisoned",
    "remnant",
    "expedition",
    "containeditems",
    "quantityofcontained",
    "rarityofcontained",
    "additionalitems",
)


def _fast_ocr_title_texts(ocr_engine: Any, title_bgr: np.ndarray, *, frame_height: int) -> list[str] | None:
    """标题栏极速切行 text_rec 直认（高标题框按水平亮度投影谷底切双行，无明确双行谷底时保持单行整块直认不腰斩）。"""
    text_rec = getattr(ocr_engine, "text_rec", None)
    if not callable(text_rec) or title_bgr is None or title_bgr.size == 0:
        return None
    rec_input_cls = _get_text_rec_input_cls()
    if rec_input_cls is None:
        return None
    th, tw = title_bgr.shape[:2]
    if th < 10 or tw < 40:
        return None
    # 裁去左右两侧饰角花纹与上下极细外边框
    mx = max(8, int(round(tw * 0.10)))
    my = max(2, min(6, int(round(th * 0.08))))
    inner = title_bgr[my : max(my + 6, th - my), mx : max(mx + 20, tw - mx)]
    ih_in, iw_in = inner.shape[:2]
    if ih_in < 8 or iw_in < 20:
        return None

    raw_strips: list[np.ndarray] = []
    split_y: int | None = None
    if ih_in >= max(34, int(round(frame_height * 0.036))):
        # 使用通道最大值亮度投影（兼容金/黄/蓝/白各稀有度标题字色），过滤中亮度饰条横线并抗单行尖峰：
        # 仅在中部存在明确双行暗谷时沿谷底切 2 行，避免盲目 mid = ih_in // 2 腰斩高框单行标题（如 54px 高框内的单行中文保险箱名）
        lum = np.max(inner, axis=2).astype(np.float32)
        bg_base = float(np.percentile(lum, 30))
        hi_ref = float(np.percentile(lum, 94))
        stroke_thr = max(118.0, bg_base + 42.0, min(176.0, hi_ref * 0.74))
        row_proj = np.count_nonzero(lum >= stroke_thr, axis=1).astype(np.float32)
        y_lo = max(4, int(round(ih_in * 0.28)))
        y_hi = min(ih_in - 4, int(round(ih_in * 0.72)))
        if y_hi > y_lo:
            mid_slice = row_proj[y_lo:y_hi]
            min_val = float(np.min(mid_slice))
            valley_idxs = np.where(mid_slice <= min_val + 1.0)[0]
            cand_y = int(y_lo + int(valley_idxs[len(valley_idxs) // 2])) if valley_idxs.size > 0 else (y_lo + int(np.argmin(mid_slice)))
            top_slice = row_proj[:cand_y]
            bot_slice = row_proj[cand_y + 1 :]
            # 用 85 分位代表文字行峰高（避免单像素水平装饰线抬高峰值导致真文字行被低估）
            top_peak = float(np.percentile(top_slice, 85)) if top_slice.size > 0 else 0.0
            bot_peak = float(np.percentile(bot_slice, 85)) if bot_slice.size > 0 else 0.0
            min_peak = min(top_peak, bot_peak)
            top_active = int(np.count_nonzero(top_slice >= max(4.0, top_peak * 0.35))) if top_peak > 0 else 0
            bot_active = int(np.count_nonzero(bot_slice >= max(4.0, bot_peak * 0.35))) if bot_peak > 0 else 0
            if (
                min_peak >= 8.0
                and top_active >= 4
                and bot_active >= 4
                and (min_val <= 3.0 or min_val <= min_peak * 0.22)
            ):
                split_y = cand_y

    if split_y is not None:
        ov = max(1, min(3, int(round(ih_in * 0.04))))
        raw_strips.append(inner[: min(ih_in, split_y + ov), :])
        raw_strips.append(inner[max(0, split_y - ov) :, :])
    else:
        raw_strips.append(inner)

    crops: list[np.ndarray] = []
    for strip in raw_strips:
        if strip.size == 0 or strip.shape[0] < 6 or strip.shape[1] < 16:
            continue
        sh_c, sw_c = strip.shape[:2]
        work = strip
        if sh_c < 26:
            sc_u = 30.0 / float(max(1, sh_c))
            work = cv2.resize(
                strip,
                (max(16, int(round(sw_c * sc_u))), max(24, int(round(sh_c * sc_u)))),
                interpolation=cv2.INTER_CUBIC,
            )
        padded = cv2.copyMakeBorder(work, 4, 4, 8, 8, cv2.BORDER_CONSTANT, value=(12, 12, 14))
        crops.append(cv2.cvtColor(padded, cv2.COLOR_BGR2RGB))
    if not crops:
        return None
    try:
        rec_out = text_rec(rec_input_cls(crops))
        txts = getattr(rec_out, "txts", None)
        scores = getattr(rec_out, "scores", None)
        if txts is None:
            return None
        score_list = list(scores) if scores is not None and len(scores) == len(txts) else [1.0] * len(txts)
        result: list[str] = []
        for t, s in zip(txts, score_list):
            cleaned = str(t or "").strip()
            if cleaned and float(s if s is not None else 0.0) >= 0.45:
                result.append(cleaned)
        return result if result else None
    except Exception:
        return None


def _has_central_text_strokes(region_bgr: np.ndarray) -> bool:
    """亚毫秒检查区域中央是否存在真实文字笔画（拒绝无标题空框）。"""
    if region_bgr is None or region_bgr.size == 0:
        return False
    th, tw = region_bgr.shape[:2]
    if th < 10 or tw < 40:
        return False
    y1 = min(th - 1, max(3, int(round(th * 0.14))))
    y2 = max(y1 + 1, min(th, th - max(3, int(round(th * 0.14)))))
    x1 = min(tw - 1, max(8, int(round(tw * 0.10))))
    x2 = max(x1 + 1, min(tw, tw - max(8, int(round(tw * 0.10)))))
    inner = region_bgr[y1:y2, x1:x2]
    if inner.size == 0:
        return False
    gray = cv2.cvtColor(inner, cv2.COLOR_BGR2GRAY)
    med = float(np.median(gray))
    bright_px = int(np.count_nonzero(gray >= max(118.0, med + 42.0)))
    # 至少具备数个字符的亮笔画像素（空白面板为 0）
    return bright_px >= max(14, int(round((y2 - y1) * 0.75)))


def _has_meaningful_ocr_text(
    texts: list[str],
    *,
    min_cjk: int = 2,
    min_latin: int = 4,
) -> bool:
    """判断 OCR 文本中是否包含有效中/英文可读文字（排除空白、纯数字计数如 1/4 及单字反光噪点）。"""
    combined = "".join(str(t or "") for t in texts)
    if not combined:
        return False
    cjk_n = sum(1 for ch in combined if "\u3400" <= ch <= "\u9fff")
    latin_n = sum(1 for ch in combined if ("a" <= ch <= "z") or ("A" <= ch <= "Z"))
    return cjk_n >= min_cjk or latin_n >= min_latin


def _verify_mechanic_card_identity(
    image_bgr: np.ndarray,
    card: dict[str, Any],
    *,
    full_h: int,
    engine: Any = None,
    uncertain_mode: bool = False,
    frame_missing_sides: int = 0,
) -> tuple[bool, str, list[str]]:
    """核验候选面板确为玩法卡片而非普通装备/通货 Tooltip 或空标题面板。

    严格正交分层：
    - 可点击授权模式（uncertain_mode=False，用于 qualified）：严要求标题或正文命中严格玩法正向白名单，
      绝不使用词缀目录匹配或宽泛词缀形态作为点击授权凭据；
    - 疑似安全停机模式（uncertain_mode=True，用于 ambiguous_uncertain，永不授权点击，fail-closed）：
      1) 标题或正文命中明确非玩法黑名单（地图词缀 HUD、装备/通货 Tooltip、任务追踪、裂隙碎片、宝石/金币/计数）一律拒绝；
      2) 完整闭框或单边局部缺损（frame_missing_sides <= 1）且未命中黑名单：只要标题正向命中或正文存在有效可读文字，
         一律 fail-closed 保留为 uncertain（仅空白无字噪声框拒绝）；
      3) 多边开放/双边缺损（frame_missing_sides >= 2）且未命中黑名单：标题正向命中，或快速正文 text_rec 命中正向玩法信号/
         完整目录模板/可洗词缀形态时保留为 uncertain。双边缺损且标题冲白时，正文笔画也可作为停机证据。
    """
    ih, iw = image_bgr.shape[:2]
    tr = card.get("titleRegion") or {}
    br = card.get("bodyRegion") or {}
    tx1 = max(0, int(tr.get("x", 0)))
    ty1 = max(0, int(tr.get("y", 0)))
    tx2 = min(iw, tx1 + int(tr.get("width", 0)))
    ty2 = min(ih, ty1 + int(tr.get("height", 0)))
    # 稀有/传奇双行标题栏若定位阶段仅取了下半段单行高，向上扩至标准双行标题高以免漏读上半段标题文字
    rarity_hint = str(card.get("rarity") or "").strip().lower()
    double_hdr_h = max(44, int(round(full_h * 0.056)))
    body_top_y = int(br.get("y", ty2)) if isinstance(br, dict) and br.get("y") is not None else ty2
    if rarity_hint in ("rare", "unique", "") and (ty2 - ty1) < double_hdr_h:
        ty1 = max(0, min(ty1, body_top_y - double_hdr_h))
        ty2 = max(ty2, min(ih, body_top_y))
    title_bgr = image_bgr[ty1:ty2, tx1:tx2]
    has_title_strokes = _has_central_text_strokes(title_bgr)
    if not has_title_strokes and not uncertain_mode:
        return False, "empty_title_strokes", []

    ocr_engine = engine
    if ocr_engine is None or (
        not callable(ocr_engine) and not callable(getattr(ocr_engine, "text_rec", None))
    ):
        try:
            ocr_engine = get_ocr_engine()
        except Exception:
            ocr_engine = None
    if ocr_engine is None:
        if uncertain_mode:
            return (True, "ocr_unavailable_uncertain", []) if frame_missing_sides <= 1 else (False, "open_header_frame_hud", [])
        return False, "ocr_unavailable", []

    # 1. 轻量标题行 OCR（优先 text_rec 单/双行快路径 ~15ms，失败回退 _ocr_region_lines）
    title_texts: list[str] = []
    try:
        work_title = title_bgr
        t_frame_h = full_h
        if full_h > 1260 and title_bgr.shape[0] >= 12 and title_bgr.shape[1] >= 24:
            sc = 1150.0 / float(full_h)
            work_title = cv2.resize(
                title_bgr,
                (max(16, int(round(title_bgr.shape[1] * sc))), max(8, int(round(title_bgr.shape[0] * sc)))),
                interpolation=cv2.INTER_AREA,
            )
            t_frame_h = max(1, int(round(full_h * sc)))
        fast_t = _fast_ocr_title_texts(ocr_engine, work_title, frame_height=t_frame_h)
        allow_det_title_fallback = not (uncertain_mode and frame_missing_sides >= 2)
        if fast_t:
            title_texts = list(fast_t)
            fast_joined = " ".join(title_texts).strip()
            # 若快路径标题既未命中黑名单也未命中正向玩法词根，回退一次 _ocr_region_lines 复核标题
            # （对九头蛇等已命中正向标题的热路径与多边开放式 HUD 0ms 额外开销）
            if (
                allow_det_title_fallback
                and fast_joined
                and not _NON_MECHANIC_TITLE_BLACKLIST_RE.search(fast_joined)
                and not _NON_MECHANIC_HUD_TITLE_RE.search(fast_joined)
                and not _MECHANIC_TITLE_POSITIVE_RE.search(fast_joined)
            ):
                t_lines = _ocr_region_lines(ocr_engine, work_title, frame_height=t_frame_h, min_confidence=0.35)
                fallback_texts = [
                    str(item.get("text") or "").strip() for item in t_lines if str(item.get("text") or "").strip()
                ]
                if fallback_texts:
                    fb_joined = " ".join(fallback_texts).strip()
                    if (
                        _NON_MECHANIC_TITLE_BLACKLIST_RE.search(fb_joined)
                        or _NON_MECHANIC_HUD_TITLE_RE.search(fb_joined)
                        or _MECHANIC_TITLE_POSITIVE_RE.search(fb_joined)
                        or len(fb_joined) > len(fast_joined)
                    ):
                        title_texts = fallback_texts
        elif allow_det_title_fallback:
            t_lines = _ocr_region_lines(ocr_engine, work_title, frame_height=t_frame_h, min_confidence=0.35)
            title_texts = [str(item.get("text") or "").strip() for item in t_lines if str(item.get("text") or "").strip()]
    except Exception:
        title_texts = []

    joined_title = " ".join(title_texts).strip()
    if not joined_title and not uncertain_mode:
        return False, "empty_title_ocr", []
    has_strong_mechanic_noun = bool(joined_title and _STRONG_MECHANIC_TITLE_NOUN_RE.search(joined_title))
    if joined_title and (
        _NON_MECHANIC_HUD_TITLE_RE.search(joined_title)
        or (not has_strong_mechanic_noun and _NON_MECHANIC_TITLE_BLACKLIST_RE.search(joined_title))
    ):
        return False, f"non_mechanic_title:{joined_title}", title_texts

    title_positive = bool(joined_title and _MECHANIC_TITLE_POSITIVE_RE.search(joined_title))
    # 严格正向玩法标题已命中（如保险箱/根须/Strongbox/Harvest），且上层已完成居中通货槽与非背包网格校验：
    # 直接放行，跳过冗余的二次正文 OCR（避免与紧随其后的 analyze_mechanic_frame 正文 OCR 重复耗时 ~50~70ms）。
    if title_positive and not uncertain_mode:
        return True, "mechanic_title_matched", title_texts
    # 多边开放式候选（frame_missing_sides >= 2 且未命中正向标题、也未命中非玩法标题黑名单）：
    # 允许正文做一次快速 text_rec 复核（不触发慢速 Det 回退），防止双边缺损+标题冲白的真实第二张卡被误放行，
    # 同时开放式地图词缀 HUD 已在上一步标题黑名单快拒或在正文黑名单/无正向词缀处零慢扫拦截。
    is_open_frame_uncertain = bool(uncertain_mode and frame_missing_sides >= 2 and not title_positive)

    # 2. 轻量正文检查：拦截装备/通货说明与地图 HUD 专属字段，并提取正文文本与玩法正向信号。
    bx1 = max(0, int(br.get("x", 0)))
    by1 = max(0, int(br.get("y", 0)))
    bx2 = min(iw, bx1 + int(br.get("width", 0)))
    by2 = min(ih, by1 + int(br.get("height", 0)))
    body_bgr = image_bgr[by1:by2, bx1:bx2]
    body_texts: list[str] = []
    if body_bgr.size > 0 and body_bgr.shape[0] >= 12 and body_bgr.shape[1] >= 24:
        try:
            work_body = body_bgr
            b_frame_h = full_h
            if full_h > 1260:
                sc = 1150.0 / float(full_h)
                work_body = cv2.resize(
                    body_bgr,
                    (max(24, int(round(body_bgr.shape[1] * sc))), max(12, int(round(body_bgr.shape[0] * sc)))),
                    interpolation=cv2.INTER_AREA,
                )
                b_frame_h = max(1, int(round(full_h * sc)))
            fast_b = _fast_ocr_body_lines(
                ocr_engine,
                work_body,
                frame_height=b_frame_h,
                min_confidence=0.35,
                max_lines=2 if title_positive else (3 if is_open_frame_uncertain else None),
            )
            if fast_b is None and not title_positive and not is_open_frame_uncertain:
                fast_b = _ocr_region_lines(ocr_engine, work_body, frame_height=b_frame_h, min_confidence=0.35)
            body_texts = [str(item.get("text") or "").strip() for item in (fast_b or []) if str(item.get("text") or "").strip()]
        except Exception:
            body_texts = []

    for b_line in body_texts:
        if _NON_MECHANIC_ITEM_TOOLTIP_BODY_RE.search(b_line) or _NON_MECHANIC_HUD_BODY_RE.search(b_line):
            return False, f"item_tooltip_body:{b_line}", title_texts

    # 3. 玩法身份正向证据（strict positive：qualified 点击授权绝不依赖词缀目录子串/形态匹配！）
    if title_positive:
        return True, "mechanic_title_matched", title_texts
    for b_line in body_texts:
        folded = normalize_match_text(b_line)
        if (
            _is_guard_line(b_line)
            or any(p in folded for p in _UNIDENTIFIED_PATTERNS)
            or any(p in folded for p in _CORRUPTED_PATTERNS)
            or any(kw in folded for kw in _MECHANIC_BODY_POSITIVE_KEYWORDS)
        ):
            return True, "mechanic_body_matched", title_texts

    # 4. 疑似安全停机模式（uncertain_mode=True，永不授权点击）：Fail-Closed + 明确非玩法黑名单已于步骤 1/2 过滤
    if uncertain_mode:
        if frame_missing_sides <= 1:
            if _has_meaningful_ocr_text(body_texts, min_cjk=2, min_latin=4):
                return True, "uncertain_unblacklisted_card_with_body", title_texts
            return False, "empty_title_and_body_ocr", []
        # 双边及以上缺损（frame_missing_sides >= 2）：在非玩法黑名单已排除前提下，
        # 先检查可读词缀，再检查双边缺损且标题冲白的候选。
        for b_line in body_texts:
            if _line_matches_any_catalog_exact(b_line) or _UNCERTAIN_ROLLABLE_AFFIX_LIKE_RE.search(b_line):
                return True, "uncertain_open_frame_affix_body", title_texts
        # 长词缀可能在卡片内折行。只拼接连续行，并且仍要求整个模板匹配。
        for start in range(len(body_texts)):
            for end in range(start + 2, len(body_texts) + 1):
                if _line_matches_any_catalog_exact(" ".join(body_texts[start:end])):
                    return True, "uncertain_wrapped_affix", title_texts
        # 底框和另一条边尚在，标题大面积冲白且正文仍有笔画时，识别失败不能排除第二卡。
        if frame_missing_sides == 2 and not _has_meaningful_ocr_text(title_texts) and has_title_strokes:
            white = np.all(title_bgr >= 220, axis=2)
            if np.mean(white) >= 0.08 and _has_central_text_strokes(body_bgr):
                return True, "uncertain_obscured_header", title_texts
        return False, "open_header_frame_hud", title_texts

    if not joined_title:
        return False, "empty_title_ocr", []
    return False, "no_mechanic_identity_signal", title_texts


def _verify_card_candidate_joint(
    image_bgr: np.ndarray,
    card: dict[str, Any],
    *,
    full_w: int,
    full_h: int,
    asset_dir_str: str | None = None,
    engine: Any = None,
    verify_identity: bool = True,
    hint_icon_size: int | None = None,
    check_uncertain: bool = False,
    roi_offset: tuple[int, int] = (0, 0),
) -> tuple[str, dict[str, Any]]:
    """对单张原图候选卡片执行联合精验（标题身份与边框、正文暗底、紧贴底边居中独立槽框、合法通货组合、非背包网格、裁切检查）。

    返回 (verdict, enriched_card)：verdict ∈ {'qualified', 'uncertain', 'rejected'}。
    默认 check_uncertain=False（跳过空托盘/非玩法面板的冗余二次 OCR 提速）。
    """
    ih, iw = image_bgr.shape[:2]
    cr = card["cardRegion"]
    br = card["bodyRegion"]
    tray = card["trayRegion"]
    hq = card.get("headerQuality") or {}

    body_dark = float(hq.get("bodyDarkRatio") or 0.0)
    border_ratio = float(hq.get("borderRatio") or 0.0)
    side_min = float(hq.get("sideMin") or 0.0)
    top_edge = float(hq.get("topEdge") or 0.0)
    bot_edge = float(hq.get("botEdge") or 0.0)
    if body_dark < 0.22 or border_ratio < 0.09:
        return "rejected", card
    if side_min < 0.04 and min(top_edge, bot_edge) < 0.45:
        return "rejected", card

    lx1 = max(0, int(tray["x"]))
    ly1 = max(0, int(tray["y"]))
    lx2 = min(iw, lx1 + int(tray["width"]))
    ly2 = min(ih, ly1 + int(tray["height"]))
    if lx2 - lx1 < 20 or ly2 - ly1 < 20:
        return "rejected", card

    tray_bgr = image_bgr[ly1:ly2, lx1:lx2]
    prio_keys = ("chaos", "alchemy", "scouring", "alteration", "wisdom", "transmutation", "augmentation", "regal", "vaal")
    # 优先以标准分辨率预期尺度（或外部提示尺度）做极速窄尺度匹配（~25ms），未命中合法组合时再无缝回退全尺度扫描
    fast_hint_sz = int(hint_icon_size) if (hint_icon_size and int(hint_icon_size) >= 16) else max(20, int(round(full_h * 0.0355)))
    raw_icons = detect_currency_icons_in_tray(
        tray_bgr,
        frame_height=full_h,
        asset_dir_str=asset_dir_str,
        priority_keys=prio_keys,
        hint_icon_size=fast_hint_sz,
        fx_fallback=True,
    )
    frame_info: dict[str, Any] | None = None
    if not raw_icons:
        frame_info = _assess_card_header_frame(image_bgr, card, full_h=full_h)
        # 完整闭框或仅单边局部缺损/遮挡的卡片均允许回退全尺度通货扫描；仅多边缺失的开放式 HUD 跳过多余慢扫
        if frame_info["botOk"] and frame_info["missingSides"] <= 1:
            raw_icons = detect_currency_icons_in_tray(
                tray_bgr,
                frame_height=full_h,
                asset_dir_str=asset_dir_str,
                priority_keys=prio_keys,
                hint_icon_size=None,
                fx_fallback=True,
            )

    body_bottom_y = int(cr["y"]) + int(cr["height"])
    card_cx = int(cr["x"]) + int(cr["width"]) / 2.0
    min_gap_y = -max(10, int(round(full_h * 0.009)))
    max_gap_y = max(52, int(round(full_h * 0.062)))

    valid_icons: list[dict[str, Any]] = []
    for item in raw_icons:
        reg = item.get("region")
        if not isinstance(reg, dict):
            continue
        conf = float(item.get("confidence") or 0.0)
        col_conf = float(item.get("colorConfidence") or 0.0)
        fx_matched = bool(item.get("fxMatched"))
        if fx_matched:
            if conf < 0.80 or col_conf < 0.56:
                continue
        else:
            if conf < 0.85 or col_conf < 0.76:
                continue
        abs_x = int(tray["x"]) + int(reg["x"])
        abs_y = int(tray["y"]) + int(reg["y"])
        iw_i = int(reg["width"])
        ih_i = int(reg["height"])
        gap_y = abs_y - body_bottom_y
        if gap_y < min_gap_y or gap_y > max_gap_y:
            continue
        ic_cx = abs_x + iw_i / 2.0
        slot_pad_x = max(iw_i * 0.45, min(iw_i * 0.95, max(0.0, iw_i * 2.95 - float(cr["width"]) / 2.0)))
        if ic_cx < int(cr["x"]) - slot_pad_x or ic_cx > int(cr["x"]) + int(cr["width"]) + slot_pad_x:
            continue
        valid_icons.append(
            {
                **item,
                "region": {"x": abs_x, "y": abs_y, "width": iw_i, "height": ih_i},
                "center": {"x": int(round(abs_x + iw_i / 2.0)), "y": int(round(abs_y + ih_i / 2.0))},
            }
        )

    if not valid_icons:
        if not check_uncertain:
            return "rejected", card
        if (
            float(card.get("score") or 0.0) >= 7.5
            and body_dark >= 0.42
            and border_ratio >= 0.16
            and min(top_edge, bot_edge) >= 0.52
        ):
            tray_gray = cv2.cvtColor(tray_bgr, cv2.COLOR_BGR2GRAY)
            deep_slot_ratio = float(np.mean(tray_gray <= 26))
            med_gray = float(np.median(tray_gray))
            rel_slot_ratio = float(np.mean(tray_gray <= max(24.0, med_gray - 12.0)))
            if 0.04 <= deep_slot_ratio <= 0.65 or 0.04 <= rel_slot_ratio <= 0.65:
                if frame_info is None:
                    frame_info = _assess_card_header_frame(image_bgr, card, full_h=full_h)
                if not frame_info["botOk"] and frame_info["missingSides"] >= 2:
                    return "rejected", {**card, "rejectedReason": "open_header_frame_hud"}
                if verify_identity:
                    u_id_ok, u_id_reason, _ = _verify_mechanic_card_identity(
                        image_bgr,
                        card,
                        full_h=full_h,
                        engine=engine,
                        uncertain_mode=True,
                        frame_missing_sides=int(frame_info["missingSides"]),
                    )
                    if not u_id_ok:
                        return "rejected", {**card, "rejectedReason": f"uncertain_{u_id_reason}"}
                elif frame_info["missingSides"] >= 2:
                    return "rejected", {**card, "rejectedReason": "open_header_frame_hud"}
                return "uncertain", {**card, "uncertainReason": "card_like_without_confirmed_currency"}
        return "rejected", card

    if len(valid_icons) > 7:
        return "rejected", card

    # 通货组水平居中校验（防装备 Tooltip 恰好悬停在背包/仓库一侧）
    group_left = min(int(it["region"]["x"]) for it in valid_icons)
    group_right = max(int(it["region"]["x"]) + int(it["region"]["width"]) for it in valid_icons)
    group_cx = (group_left + group_right) / 2.0
    max_center_dx = max(32.0, float(cr["width"]) * 0.30)
    if abs(group_cx - card_cx) > max_center_dx:
        return "rejected", card

    # 合法通货组合校验
    keys = [str(it["key"]) for it in valid_icons]
    combo_ok, combo_reason = validate_currency_combination(str(card.get("rarity") or ""), keys)
    if not combo_ok:
        return "rejected", {**card, "rejectedReason": combo_reason}

    # 背包/仓库多行等距方格矩阵反误检
    icon_sizes = [int(it.get("iconSize") or it["region"]["height"]) for it in valid_icons if int(it["region"]["height"]) >= 16]
    med_icon_sz = int(round(float(np.median(icon_sizes)))) if icon_sizes else max(20, int(round(full_h * 0.0355)))
    if detect_inventory_grid_pattern(image_bgr, tray, icon_size=med_icon_sz):
        return "rejected", {**card, "rejectedReason": "inventory_grid_pattern"}

    resolved_rarity = resolve_rarity_with_currency_evidence(
        str(card.get("rarity") or "normal"),
        card.get("rarityScores"),
        set(keys),
        unidentified=False,
        corrupted=False,
    )

    # 玩法卡片身份校验（严防空标题/普通装备/通货说明被误认成玩法卡；传入通货校正后的 resolved_rarity 确保稀有双行标题完整覆盖）
    title_lines_verified: list[str] = []
    if verify_identity:
        id_ok, id_reason, title_lines_verified = _verify_mechanic_card_identity(
            image_bgr, {**card, "rarity": resolved_rarity}, full_h=full_h, engine=engine
        )
        if not id_ok:
            if check_uncertain and id_reason in ("no_mechanic_identity_signal", "empty_title_strokes", "empty_title_ocr", "ocr_unavailable"):
                frame = _assess_card_header_frame(image_bgr, card, full_h=full_h)
                suspect, reason, _ = _verify_mechanic_card_identity(
                    image_bgr, {**card, "rarity": resolved_rarity}, full_h=full_h, engine=engine,
                    uncertain_mode=True, frame_missing_sides=int(frame["missingSides"]),
                )
                if suspect:
                    return "uncertain", {**card, "uncertainReason": reason}
            return "rejected", {**card, "rejectedReason": id_reason}

    ox, oy = int(roi_offset[0]), int(roi_offset[1])
    clip_cr = {**cr, "x": int(cr["x"]) + ox, "y": int(cr["y"]) + oy} if (ox or oy) else cr
    clip_br = {**br, "x": int(br["x"]) + ox, "y": int(br["y"]) + oy} if (ox or oy) else br
    screen_clipped, clip_reason = detect_card_screen_edge_clipping(
        image_bgr, clip_cr, clip_br, full_frame_size=(full_w, full_h), roi_offset=(ox, oy)
    )
    enriched = {
        **card,
        "rarity": resolved_rarity,
        "currencies": valid_icons,
        "currencyKeys": keys,
        "iconSize": med_icon_sz,
        "screenClipped": screen_clipped,
        "clipReason": clip_reason,
        "titleLinesVerified": title_lines_verified,
    }
    return "qualified", enriched


def _point_to_card_union_distance(
    point: tuple[float, float],
    card: dict[str, Any],
) -> float:
    """计算物理坐标点到卡片+通货槽联合矩形的最短欧氏距离（点落入矩形内返回 0.0）。"""
    px, py = float(point[0]), float(point[1])
    cr = card.get("cardRegion") or {}
    tr = card.get("trayRegion") or cr
    x1 = min(float(cr.get("x", 0)), float(tr.get("x", cr.get("x", 0))))
    y1 = min(float(cr.get("y", 0)), float(tr.get("y", cr.get("y", 0))))
    x2 = max(
        float(cr.get("x", 0)) + float(cr.get("width", 0)),
        float(tr.get("x", 0)) + float(tr.get("width", 0)),
    )
    y2 = max(
        float(cr.get("y", 0)) + float(cr.get("height", 0)),
        float(tr.get("y", 0)) + float(tr.get("height", 0)),
    )
    dx = 0.0 if x1 <= px <= x2 else (x1 - px if px < x1 else px - x2)
    dy = 0.0 if y1 <= py <= y2 else (y1 - py if py < y1 else py - y2)
    return float(math.hypot(dx, dy))


def _pick_nearest_qualified_card(
    qualified: list[dict[str, Any]],
    ref_point: tuple[float, float] | None,
) -> dict[str, Any]:
    """在 >=1 张合法玩法卡中按距 ref_point 的卡片+通货槽联合矩形欧氏距离最小选卡（同距离按分数降序）。"""
    if len(qualified) == 1 or ref_point is None:
        return max(qualified, key=lambda item: float(item.get("score") or 0.0))
    return min(
        qualified,
        key=lambda item: (
            round(_point_to_card_union_distance(ref_point, item), 2),
            -float(item.get("score") or 0.0),
        ),
    )


def locate_mechanic_card_near_cursor(
    image_bgr: np.ndarray,
    cursor_point: tuple[float, float] | None,
    *,
    asset_dir_str: str | None = None,
    hint_icon_size: int | None = None,
    engine: Any = None,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
) -> dict[str, Any]:
    """L1 鼠标近邻极速定位：仅在鼠标当前物理坐标邻域 ROI 内定位并精验合法玩法卡，命中即返回（零全图扫描）。"""
    t0 = time.perf_counter()
    if image_bgr is None or image_bgr.size == 0 or cursor_point is None:
        return {
            "status": "not_found",
            "card": None,
            "candidates": [],
            "metrics": {"totalMs": 0.0, "stage": "l1_cursor_roi"},
        }
    ih, iw = image_bgr.shape[:2]
    ox, oy = int(roi_offset[0]), int(roi_offset[1])
    full_w = int(full_frame_size[0]) if full_frame_size is not None else (ox + iw)
    full_h = int(full_frame_size[1]) if full_frame_size is not None else (oy + ih)
    cx, cy = float(cursor_point[0]), float(cursor_point[1])
    if not (math.isfinite(cx) and math.isfinite(cy)) or cx < 0.0 or cx > float(full_w) or cy < 0.0 or cy > float(full_h):
        return {
            "status": "not_found",
            "card": None,
            "candidates": [],
            "metrics": {"totalMs": 0.0, "stage": "l1_cursor_roi"},
        }

    # 若传入的是整窗画面，先裁出紧凑鼠标邻域 ROI（与首帧 BitBlt 邻域一致，兼顾鼠标在通货栏/卡底/卡中）
    if full_frame_size is None and ox == 0 and oy == 0 and iw >= 960 and ih >= 600:
        half_w = max(280, int(round(full_w * 0.24)))
        up_h = max(320, int(round(full_h * 0.38)))
        dn_h = max(260, int(round(full_h * 0.25)))
        rx1 = max(0, int(round(cx - half_w)))
        ry1 = max(0, int(round(cy - up_h)))
        rx2 = min(iw, int(round(cx + half_w)))
        ry2 = min(ih, int(round(cy + dn_h)))
        sub = image_bgr[ry1:ry2, rx1:rx2]
        sub_ox, sub_oy = rx1, ry1
        can_expand_in_frame = True
    else:
        sub = image_bgr
        sub_ox, sub_oy = ox, oy
        can_expand_in_frame = False

    if sub.size == 0 or sub.shape[0] < 64 or sub.shape[1] < 96:
        return {
            "status": "not_found",
            "card": None,
            "candidates": [],
            "metrics": {"totalMs": round((time.perf_counter() - t0) * 1000.0, 2), "stage": "l1_cursor_roi"},
        }

    # 优先按整窗等比缩放到 540p 基准尺度在紧凑鼠标 ROI 内直接搜通货种子（暗地九头蛇与亮沙白卡均仅需 ~12~25ms！）
    sub_h, sub_w = sub.shape[:2]
    raw_cards: list[dict[str, Any]] = []
    icon_est_full = int(hint_icon_size) if (hint_icon_size and int(hint_icon_size) >= 16) else max(20, int(round(full_h * 0.0355)))
    l1_scale = min(1.0, 540.0 / float(max(1, full_h)))
    if l1_scale < 0.999:
        sub_small = cv2.resize(
            sub,
            (max(1, int(round(sub_w * l1_scale))), max(1, int(round(sub_h * l1_scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        sub_small = sub
    s_h, s_w = sub_small.shape[:2]
    inv_sx = sub_w / float(max(1, s_w))
    inv_sy = sub_h / float(max(1, s_h))
    icon_sz_s = max(14, int(round(float(icon_est_full) * l1_scale)))
    if icon_sz_s < s_h - 4 and icon_sz_s < s_w - 4:
        sub_small_gray = cv2.cvtColor(sub_small, cv2.COLOR_BGR2GRAY)
        sub_small_gray_f = sub_small_gray.astype(np.float32)
        avail_templates = {item[0]: item for item in load_currency_templates(asset_dir_str)}
        seed_hits: list[tuple[float, int, int, str]] = []
        for key in _PROPOSAL_TEMPLATE_KEYS:
            if key not in avail_templates:
                continue
            try:
                tw_s, _mask_s, tmpl_gray_s, _ = _scaled_currency_template_planes(key, icon_sz_s, asset_dir_str)
            except Exception:
                continue
            if tw_s >= s_w or icon_sz_s >= s_h:
                continue
            res_map = cv2.matchTemplate(sub_small_gray_f, tmpl_gray_s, cv2.TM_CCOEFF_NORMED)
            if res_map.size == 0:
                continue
            for _ in range(4):
                _, peak, _, (px, py) = cv2.minMaxLoc(res_map)
                if peak < 0.72:
                    break
                if _verify_540p_template_hit_color_and_slot(
                    sub_small, sub_small_gray, key, px, py, tw_s, icon_sz_s, asset_dir_str
                ):
                    seed_cx = int(round((px + tw_s * 0.5) * inv_sx))
                    seed_cy = int(round((py + icon_sz_s * 0.5) * inv_sy))
                    seed_hits.append((float(peak), seed_cx, seed_cy, key))
                res_map[
                    max(0, py - icon_sz_s) : py + icon_sz_s + 1,
                    max(0, px - tw_s) : px + tw_s + 1,
                ] = 0.0
        # 按距鼠标距离升序 + 分数降序聚类通货种子，直接沿种子上方精准提卡（~3ms/个）
        seed_hits.sort(
            key=lambda it: (
                round(math.hypot((sub_ox + it[1]) - cx, (sub_oy + it[2]) - cy), 1),
                -it[0],
            )
        )
        visited_seeds: list[tuple[int, int]] = []
        for _sc, sx_loc, sy_loc, _skey in seed_hits:
            if any(abs(sx_loc - vx) <= icon_est_full * 2.2 and abs(sy_loc - vy) <= icon_est_full * 1.4 for vx, vy in visited_seeds):
                continue
            visited_seeds.append((sx_loc, sy_loc))
            refined = _refine_card_above_tray_seed(
                sub,
                (sx_loc, sy_loc),
                roi_offset=(0, 0),
                full_frame_size=(full_w, full_h),
            )
            for rc in refined:
                raw_cards.append(
                    {
                        **rc,
                        "cardRegion": {**rc["cardRegion"], "x": int(rc["cardRegion"]["x"]) + sub_ox, "y": int(rc["cardRegion"]["y"]) + sub_oy},
                        "titleRegion": {**rc["titleRegion"], "x": int(rc["titleRegion"]["x"]) + sub_ox, "y": int(rc["titleRegion"]["y"]) + sub_oy},
                        "bodyRegion": {**rc["bodyRegion"], "x": int(rc["bodyRegion"]["x"]) + sub_ox, "y": int(rc["bodyRegion"]["y"]) + sub_oy},
                        "trayRegion": {**rc["trayRegion"], "x": int(rc["trayRegion"]["x"]) + sub_ox, "y": int(rc["trayRegion"]["y"]) + sub_oy},
                    }
                )
            if len(visited_seeds) >= 3:
                break
    if not raw_cards:
        raw_cards = locate_mechanic_cards(
            sub,
            anchor=(cx, cy),
            roi_offset=(sub_ox, sub_oy),
            full_frame_size=(full_w, full_h),
            max_cards=4,
            exclude_hud=False,
        )

    # 若卡片贴近局部 ROI 边且当前持有整图，自动向该方向扩展一次避免残卡漏检
    expanded_cards: list[dict[str, Any]] = []
    for sc in raw_cards:
        scr = sc["cardRegion"]
        c_x1, c_y1 = int(scr["x"]), int(scr["y"])
        c_x2, c_y2 = c_x1 + int(scr["width"]), c_y1 + int(scr["height"])
        clipped_local = (
            (sub_ox > 0 and c_x1 <= sub_ox + 12)
            or (sub_ox + sub_w < full_w and c_x2 >= sub_ox + sub_w - 12)
            or (sub_oy > 0 and c_y1 <= sub_oy + 12)
            or (sub_oy + sub_h < full_h and c_y2 >= sub_oy + sub_h - 12)
        )
        if clipped_local:
            if can_expand_in_frame:
                ex1 = max(0, min(sub_ox, c_x1 - max(180, int(round(full_w * 0.14)))))
                ex2 = min(full_w, max(sub_ox + sub_w, c_x2 + max(180, int(round(full_w * 0.14)))))
                ey1 = max(0, min(sub_oy, c_y1 - max(120, int(round(full_h * 0.14)))))
                ey2 = min(full_h, max(sub_oy + sub_h, c_y2 + max(120, int(round(full_h * 0.14)))))
                if (ex1, ey1, ex2, ey2) != (sub_ox, sub_oy, sub_ox + sub_w, sub_oy + sub_h):
                    exp_sub = image_bgr[ey1:ey2, ex1:ex2]
                    expanded_cards.extend(
                        locate_mechanic_cards(
                            exp_sub,
                            anchor=(cx, cy),
                            roi_offset=(ex1, ey1),
                            full_frame_size=(full_w, full_h),
                            max_cards=4,
                            exclude_hud=False,
                        )
                    )
                    continue
            else:
                # 预裁剪局部 ROI 无法在当前帧内扩图：丢弃贴边或被局部截断的残卡候选，由上层无缝回退 L2 全屏定位
                continue
        expanded_cards.append(sc)

    # 去重后按距鼠标距离升序精验：首个命中且在合理近邻内的合法玩法卡立即返回！
    expanded_cards.sort(
        key=lambda item: (
            round(_point_to_card_union_distance((cx, cy), item), 2),
            -float(item.get("score") or 0.0),
        )
    )
    deduped: list[dict[str, Any]] = []
    for card in expanded_cards:
        cr = card["cardRegion"]
        box = (cr["x"], cr["y"], cr["x"] + cr["width"], cr["y"] + cr["height"])
        if any(
            _card_boxes_overlap(
                box,
                (
                    kept["cardRegion"]["x"],
                    kept["cardRegion"]["y"],
                    kept["cardRegion"]["x"] + kept["cardRegion"]["width"],
                    kept["cardRegion"]["y"] + kept["cardRegion"]["height"],
                ),
            )
            for kept in deduped
        ):
            continue
        deduped.append(card)

    # 若传入的是已裁剪的局部 ROI，将坐标临时映射回局部图做联合精验后再还原为整窗坐标
    verify_img = image_bgr if can_expand_in_frame else sub
    v_ox, v_oy = (0, 0) if can_expand_in_frame else (sub_ox, sub_oy)
    qualified: list[dict[str, Any]] = []
    for card in deduped:
        if v_ox != 0 or v_oy != 0:
            local_card = {
                **card,
                "cardRegion": {**card["cardRegion"], "x": int(card["cardRegion"]["x"]) - v_ox, "y": int(card["cardRegion"]["y"]) - v_oy},
                "titleRegion": {**card["titleRegion"], "x": int(card["titleRegion"]["x"]) - v_ox, "y": int(card["titleRegion"]["y"]) - v_oy},
                "bodyRegion": {**card["bodyRegion"], "x": int(card["bodyRegion"]["x"]) - v_ox, "y": int(card["bodyRegion"]["y"]) - v_oy},
                "trayRegion": {**card["trayRegion"], "x": int(card["trayRegion"]["x"]) - v_ox, "y": int(card["trayRegion"]["y"]) - v_oy},
            }
        else:
            local_card = card
        verdict, enriched = _verify_card_candidate_joint(
            verify_img,
            local_card,
            full_w=full_w,
            full_h=full_h,
            asset_dir_str=asset_dir_str,
            engine=engine,
            hint_icon_size=hint_icon_size,
            check_uncertain=False,
            roi_offset=(v_ox, v_oy),
        )
        if verdict != "qualified":
            continue
        if v_ox != 0 or v_oy != 0:
            shifted_currs = []
            for cur_it in enriched.get("currencies") or []:
                ir = cur_it.get("region") or {}
                ic = cur_it.get("center") or {}
                shifted_currs.append(
                    {
                        **cur_it,
                        "region": {**ir, "x": int(ir.get("x", 0)) + v_ox, "y": int(ir.get("y", 0)) + v_oy},
                        "center": {"x": int(ic.get("x", 0)) + v_ox, "y": int(ic.get("y", 0)) + v_oy},
                    }
                )
            enriched = {
                **enriched,
                "cardRegion": dict(card["cardRegion"]),
                "titleRegion": dict(card["titleRegion"]),
                "bodyRegion": dict(card["bodyRegion"]),
                "trayRegion": dict(card["trayRegion"]),
                "currencies": shifted_currs,
            }
        qualified.append(enriched)
        # 鼠标已直接落在卡片/托盘附近（距离 <= 120px）时首个合格卡即最优，立刻短路返回
        if _point_to_card_union_distance((cx, cy), enriched) <= 120.0:
            break

    total_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    if not qualified:
        return {
            "status": "not_found",
            "card": None,
            "candidates": [],
            "metrics": {"totalMs": total_ms, "stage": "l1_cursor_roi"},
        }
    chosen = _pick_nearest_qualified_card(qualified, (cx, cy))
    return {
        "status": "unique",
        "card": chosen,
        "candidates": qualified,
        "uncertainCandidates": [],
        "selectedNearest": len(qualified) >= 2,
        "candidateCount": len(qualified),
        "usedSlowFallback": False,
        "metrics": {"totalMs": total_ms, "stage": "l1_cursor_roi"},
    }


def locate_unique_mechanic_card_full_client(
    image_bgr: np.ndarray,
    *,
    asset_dir_str: str | None = None,
    explicit_anchor: tuple[float, float] | None = None,
    cursor_anchor: tuple[float, float] | None = None,
    hint_icon_size: int | None = None,
    max_verify_rois: int = 20,
    engine: Any = None,
) -> dict[str, Any]:
    """L2 全屏兜底定位（540p 双路径提名 → 原图局部联合精验；支持多卡同屏自动选离鼠标/锚点最近合法卡，0 张合法卡返回 not_found）。"""
    t0 = time.perf_counter()
    if image_bgr is None or image_bgr.size == 0:
        return {
            "status": "not_found",
            "card": None,
            "candidates": [],
            "uncertainCandidates": [],
            "usedSlowFallback": False,
            "metrics": {"totalMs": 0.0, "proposeMs": 0.0, "verifyMs": 0.0},
        }
    full_h, full_w = image_bgr.shape[:2]

    proposal_res = propose_card_rois_540p(
        image_bgr,
        full_frame_size=(full_w, full_h),
        asset_dir_str=asset_dir_str,
        max_proposals=max_verify_rois,
    )
    propose_ms = float((proposal_res.get("metrics") or {}).get("proposeMs") or 0.0)
    t_ver = time.perf_counter()

    ui_ref_full_w = _ui_ref_width(full_w, full_h)
    min_card_dark_px = max(360, int(round(ui_ref_full_w * 0.075 * full_h * 0.016)))
    dark_open_k = cv2.getStructuringElement(cv2.MORPH_RECT, (max(72, int(round(ui_ref_full_w * 0.055))), 1))
    icon_est_full = int(hint_icon_size) if (hint_icon_size and int(hint_icon_size) >= 16) else max(20, int(round(full_h * 0.0355)))
    raw_located: list[dict[str, Any]] = []
    for prop in proposal_res.get("proposals") or []:
        rx1, ry1, rx2, ry2 = prop["roi"]
        sub = image_bgr[ry1:ry2, rx1:rx2]
        if sub.size == 0:
            continue
        seed_pt = prop.get("seedPoint")
        sub_cards: list[dict[str, Any]] = []
        # 1. 若携带独立通货/框种子：
        #    - 对 template_540p 先在原图局部 seedBox 跑 ~3ms detect_currency_icons_in_tray（仅查 seedKeys，不要求单图标居正中），
        #      快速淘汰 540p 降采样误触发的技能栏/血球假种子；
        #    - 通过后沿种子正上方完整搜索区提取全部关联卡片（不限 1 张、不排除 HUD 角、不重复扫描整块 sub）。
        if seed_pt is not None:
            seed_valid = True
            if prop.get("source") == "template_540p" and prop.get("seedKeys"):
                sbox = prop.get("seedBox")
                pad_s = max(18, int(round(icon_est_full * 0.65)))
                if isinstance(sbox, tuple) and len(sbox) == 4:
                    sx1 = max(0, int(sbox[0]) - pad_s)
                    sy1 = max(0, int(sbox[1]) - pad_s)
                    sx2 = min(full_w, int(sbox[2]) + pad_s)
                    sy2 = min(full_h, int(sbox[3]) + pad_s)
                else:
                    sx1 = max(0, int(seed_pt[0]) - pad_s * 2)
                    sy1 = max(0, int(seed_pt[1]) - pad_s)
                    sx2 = min(full_w, int(seed_pt[0]) + pad_s * 2)
                    sy2 = min(full_h, int(seed_pt[1]) + pad_s)
                seed_patch = image_bgr[sy1:sy2, sx1:sx2]
                if seed_patch.size > 0 and seed_patch.shape[0] >= 16 and seed_patch.shape[1] >= 16:
                    seed_hits = detect_currency_icons_in_tray(
                        seed_patch,
                        frame_height=full_h,
                        asset_dir_str=asset_dir_str,
                        priority_keys=tuple(prop["seedKeys"]),
                        hint_icon_size=icon_est_full,
                        fx_fallback=False,
                    )
                    seed_valid = any(
                        float(it.get("confidence") or 0.0) >= 0.82
                        and float(it.get("colorConfidence") or 0.0) >= 0.72
                        for it in seed_hits
                    )
            if seed_valid:
                sub_cards.extend(
                    _refine_card_above_tray_seed(
                        sub,
                        seed_pt,
                        roi_offset=(rx1, ry1),
                        full_frame_size=(full_w, full_h),
                        allow_bright_fallback=(prop.get("source") == "template_540p"),
                    )
                )
            should_scan_roi = False
        else:
            # 2. 对无种子 ROI 做亚毫秒连续宽黑带 + 长水平边框线早筛（常规 <=44 零额外开销放行；未过时补一次 <=64 亮透底兜底）
            sub_max_ch = np.max(sub, axis=2)
            excl_mask = np.ones(sub_max_ch.shape, dtype=bool)
            if raw_located:
                for existing in raw_located:
                    ecr = existing["cardRegion"]
                    ex1, ey1 = int(ecr["x"]) - 12, int(ecr["y"]) - 12
                    ex2, ey2 = int(ecr["x"]) + int(ecr["width"]) + 12, int(ecr["y"]) + int(ecr["height"]) + 12
                    ix1, iy1 = max(rx1, ex1), max(ry1, ey1)
                    ix2, iy2 = min(rx2, ex2), min(ry2, ey2)
                    if ix2 > ix1 and iy2 > iy1:
                        excl_mask[max(0, iy1 - ry1) : min(sub.shape[0], iy2 - ry1), max(0, ix1 - rx1) : min(sub.shape[1], ix2 - rx1)] = False
            bridge_w = max(15, int(round(ui_ref_full_w * 0.010)))
            bridge_k = cv2.getStructuringElement(cv2.MORPH_RECT, (bridge_w, 1))
            min_wide_rows = max(10, int(round(full_h * 0.011)))
            min_hl_px = max(72, int(round(ui_ref_full_w * 0.055)))
            hl_below_cache: np.ndarray | None = None
            hl_checked = False
            hl_ok = False
            should_scan_roi = False
            for roi_dark_thr in (44, 64):
                sub_dark = (sub_max_ch <= roi_dark_thr) & excl_mask
                if int(np.count_nonzero(sub_dark)) < min_card_dark_px:
                    continue
                bridged_dark = cv2.morphologyEx(sub_dark.view(np.uint8) * 255, cv2.MORPH_CLOSE, bridge_k)
                wide_dark = cv2.morphologyEx(bridged_dark, cv2.MORPH_OPEN, dark_open_k)
                wide_rows = int(np.count_nonzero(np.any(wide_dark > 0, axis=1)))
                if wide_rows < min_wide_rows or int(np.count_nonzero(wide_dark)) < min_card_dark_px:
                    continue
                # 要求该无种子 ROI 内同时具备卡片水平的顶/底边框梯度，且该水平边框紧贴在连续宽黑带正上方（排除纯黑岩石/冰柱与亮地面噪声）
                if not hl_checked:
                    hl_checked = True
                    sub_gray = cv2.cvtColor(sub, cv2.COLOR_BGR2GRAY)
                    sub_gy = np.abs(cv2.Sobel(sub_gray, cv2.CV_16S, 0, 1, ksize=3))
                    hline_u8 = np.uint8(sub_gy >= 36) * 255
                    wide_hl = cv2.morphologyEx(hline_u8, cv2.MORPH_OPEN, dark_open_k)
                    if int(cv2.countNonZero(wide_hl)) >= min_hl_px:
                        hl_below = np.zeros_like(wide_hl)
                        if wide_hl.shape[0] > 4:
                            hl_below[3:, :] = cv2.dilate(
                                wide_hl[:-3, :],
                                cv2.getStructuringElement(cv2.MORPH_RECT, (1, 12)),
                            )
                        hl_below_cache = hl_below
                        hl_ok = True
                if not hl_ok or hl_below_cache is None:
                    break
                if int(cv2.countNonZero(cv2.bitwise_and(hl_below_cache, wide_dark))) >= min_hl_px:
                    should_scan_roi = True
                    break
        if should_scan_roi:
            sub_cards = locate_mechanic_cards(
                sub,
                anchor=None,
                roi_offset=(rx1, ry1),
                full_frame_size=(full_w, full_h),
                max_cards=4,
                exclude_hud=False,
            )
        # 严禁局部 ROI 裁切出来的半截残卡参与竞选并挤掉完整真卡：
        # 若卡片紧贴非屏幕边界的局部 ROI 边，且尚未被已有完整卡片覆盖，则向原图方向自动扩展该 ROI 后重定位一次。
        filtered_sub: list[dict[str, Any]] = []
        for sc in sub_cards:
            scr = sc["cardRegion"]
            c_x1, c_y1 = int(scr["x"]), int(scr["y"])
            c_x2, c_y2 = c_x1 + int(scr["width"]), c_y1 + int(scr["height"])
            clipped_by_local_roi = (
                (rx1 > 0 and c_x1 <= rx1 + 12)
                or (rx2 < full_w and c_x2 >= rx2 - 12)
                or (ry1 > 0 and c_y1 <= ry1 + 12)
                or (ry2 < full_h and c_y2 >= ry2 - 12)
            )
            if clipped_by_local_roi:
                already_covered = any(
                    _card_boxes_overlap(
                        (c_x1, c_y1, c_x2, c_y2),
                        (
                            int(ex["cardRegion"]["x"]),
                            int(ex["cardRegion"]["y"]),
                            int(ex["cardRegion"]["x"]) + int(ex["cardRegion"]["width"]),
                            int(ex["cardRegion"]["y"]) + int(ex["cardRegion"]["height"]),
                        ),
                    )
                    for ex in raw_located
                )
                if already_covered:
                    continue
                ex1 = max(0, min(rx1, c_x1 - max(180, int(round(full_w * 0.14)))))
                ex2 = min(full_w, max(rx2, c_x2 + max(180, int(round(full_w * 0.14)))))
                ey1 = max(0, min(ry1, c_y1 - max(120, int(round(full_h * 0.14)))))
                ey2 = min(full_h, max(ry2, c_y2 + max(120, int(round(full_h * 0.14)))))
                if (ex1, ey1, ex2, ey2) != (rx1, ry1, rx2, ry2):
                    exp_sub = image_bgr[ey1:ey2, ex1:ex2]
                    exp_cards = locate_mechanic_cards(
                        exp_sub,
                        anchor=None,
                        roi_offset=(ex1, ey1),
                        full_frame_size=(full_w, full_h),
                        max_cards=4,
                        exclude_hud=False,
                    )
                    filtered_sub.extend(exp_cards)
                continue
            filtered_sub.append(sc)
        raw_located.extend(filtered_sub)

    # 候选溢出或 540p 双路径未找到候选 -> 强制回退无鼠标完整慢扫（禁止截断候选后宣称唯一！）
    used_slow_fallback = False
    if proposal_res.get("overflow") or not raw_located:
        used_slow_fallback = True
        slow_cards = locate_mechanic_cards(
            image_bgr,
            anchor=None,
            roi_offset=(0, 0),
            full_frame_size=(full_w, full_h),
            max_cards=12,
            exclude_hud=False,
        )
        raw_located.extend(slow_cards)

    # 跨 ROI 空间去重（按卡片分数降序）
    raw_located.sort(key=lambda item: float(item.get("score") or 0.0), reverse=True)
    deduped: list[dict[str, Any]] = []
    for card in raw_located:
        cr = card["cardRegion"]
        box = (cr["x"], cr["y"], cr["x"] + cr["width"], cr["y"] + cr["height"])
        if any(
            _card_boxes_overlap(
                box,
                (
                    kept["cardRegion"]["x"],
                    kept["cardRegion"]["y"],
                    kept["cardRegion"]["x"] + kept["cardRegion"]["width"],
                    kept["cardRegion"]["y"] + kept["cardRegion"]["height"],
                ),
            )
            for kept in deduped
        ):
            continue
        deduped.append(card)

    ref_point = explicit_anchor if explicit_anchor is not None else cursor_anchor
    if ref_point is not None and len(deduped) > 1:
        deduped.sort(
            key=lambda item: (
                round(_point_to_card_union_distance(ref_point, item), 2),
                -float(item.get("score") or 0.0),
            )
        )

    qualified: list[dict[str, Any]] = []
    uncertain: list[dict[str, Any]] = []
    for card in deduped:
        verdict, enriched = _verify_card_candidate_joint(
            image_bgr,
            card,
            full_w=full_w,
            full_h=full_h,
            asset_dir_str=asset_dir_str,
            engine=engine,
            hint_icon_size=hint_icon_size,
            check_uncertain=False,
        )
        if verdict == "qualified":
            qualified.append(enriched)
        elif verdict == "uncertain":
            uncertain.append(enriched)

    # 若快速路径只找到 0 张合格卡且尚未走完整慢扫，补走一次完整慢扫确保不漏卡
    if not qualified and not used_slow_fallback:
        used_slow_fallback = True
        slow_cards = locate_mechanic_cards(
            image_bgr,
            anchor=ref_point,
            roi_offset=(0, 0),
            full_frame_size=(full_w, full_h),
            max_cards=12,
            exclude_hud=False,
        )
        for card in slow_cards:
            cr = card["cardRegion"]
            box = (cr["x"], cr["y"], cr["x"] + cr["width"], cr["y"] + cr["height"])
            if any(
                _card_boxes_overlap(
                    box,
                    (
                        kept["cardRegion"]["x"],
                        kept["cardRegion"]["y"],
                        kept["cardRegion"]["x"] + kept["cardRegion"]["width"],
                        kept["cardRegion"]["y"] + kept["cardRegion"]["height"],
                    ),
                )
                for kept in deduped
            ):
                continue
            deduped.append(card)
            verdict, enriched = _verify_card_candidate_joint(
                image_bgr,
                card,
                full_w=full_w,
                full_h=full_h,
                asset_dir_str=asset_dir_str,
                engine=engine,
                check_uncertain=False,
            )
            if verdict == "qualified":
                qualified.append(enriched)
            elif verdict == "uncertain":
                uncertain.append(enriched)

    # 剔除与已确认合格卡重叠的 uncertain 项
    filtered_uncertain: list[dict[str, Any]] = []
    for uc in uncertain:
        ucr = uc["cardRegion"]
        ubox = (ucr["x"], ucr["y"], ucr["x"] + ucr["width"], ucr["y"] + ucr["height"])
        if any(
            _card_boxes_overlap(
                ubox,
                (
                    qc["cardRegion"]["x"],
                    qc["cardRegion"]["y"],
                    qc["cardRegion"]["x"] + qc["cardRegion"]["width"],
                    qc["cardRegion"]["y"] + qc["cardRegion"]["height"],
                ),
            )
            for qc in qualified
        ):
            continue
        filtered_uncertain.append(uc)

    verify_ms = (time.perf_counter() - t_ver) * 1000.0
    total_ms = (time.perf_counter() - t0) * 1000.0
    metrics = {
        "proposeMs": round(propose_ms, 2),
        "verifyMs": round(verify_ms, 2),
        "totalMs": round(total_ms, 2),
        "proposalCount": len(proposal_res.get("proposals") or []),
        "usedSlowFallback": used_slow_fallback,
    }

    # 显式浮钮触发：优先选择包络包含或距显式锚点最近的合法玩法卡（支持多卡同屏，不因额外卡硬停机）
    if explicit_anchor is not None:
        ex, ey = float(explicit_anchor[0]), float(explicit_anchor[1])
        matching: list[dict[str, Any]] = []
        for qc in qualified:
            qcr = qc["cardRegion"]
            qtr = qc["trayRegion"]
            x1 = min(int(qcr["x"]), int(qtr["x"])) - 24
            y1 = int(qcr["y"]) - 24
            x2 = max(int(qcr["x"]) + int(qcr["width"]), int(qtr["x"]) + int(qtr["width"])) + 24
            y2 = int(qtr["y"]) + int(qtr["height"]) + 36
            if x1 <= ex <= x2 and y1 <= ey <= y2:
                matching.append(qc)
        if matching:
            chosen = _pick_nearest_qualified_card(matching, (ex, ey))
            return {
                "status": "unique",
                "card": chosen,
                "candidates": qualified,
                "uncertainCandidates": [],
                "selectedNearest": len(matching) >= 2 or len(qualified) >= 2,
                "candidateCount": len(qualified),
                "usedSlowFallback": used_slow_fallback,
                "metrics": metrics,
            }
        if qualified:
            chosen = _pick_nearest_qualified_card(qualified, (ex, ey))
            return {
                "status": "unique",
                "card": chosen,
                "candidates": qualified,
                "uncertainCandidates": [],
                "selectedNearest": True,
                "candidateCount": len(qualified),
                "usedSlowFallback": used_slow_fallback,
                "metrics": metrics,
            }
        # 仅在 0 张合格卡时检查空托盘候选用于缺通货提示
        empty_tray_hits: list[dict[str, Any]] = []
        for card in deduped:
            cr_e = card.get("cardRegion") or {}
            br_e = card.get("bodyRegion") or cr_e
            tr_e = card.get("trayRegion") or cr_e
            x1e = min(int(cr_e.get("x", 0)), int(tr_e.get("x", 0))) - 36
            y1e = int(cr_e.get("y", 0)) - 36
            x2e = max(int(cr_e.get("x", 0)) + int(cr_e.get("width", 0)), int(tr_e.get("x", 0)) + int(tr_e.get("width", 0))) + 36
            y2e = int(tr_e.get("y", 0)) + int(tr_e.get("height", 0)) + 48
            if not (x1e <= ex <= x2e and y1e <= ey <= y2e):
                continue
            hq_e = card.get("headerQuality") or {}
            if float(card.get("score") or 0.0) >= 8.5 and float(hq_e.get("bodyDarkRatio") or 0.0) >= 0.40:
                sc_flag, sc_reason = detect_card_screen_edge_clipping(
                    image_bgr, cr_e, br_e, full_frame_size=(full_w, full_h)
                )
                empty_tray_hits.append(
                    {
                        **card,
                        "currencies": [],
                        "currencyKeys": [],
                        "screenClipped": sc_flag,
                        "clipReason": sc_reason,
                    }
                )
        if len(empty_tray_hits) == 1:
            return {
                "status": "empty_tray_candidate",
                "card": empty_tray_hits[0],
                "candidates": [],
                "uncertainCandidates": empty_tray_hits,
                "usedSlowFallback": used_slow_fallback,
                "metrics": metrics,
            }
        return {
            "status": "not_found",
            "card": None,
            "candidates": [],
            "uncertainCandidates": filtered_uncertain,
            "usedSlowFallback": used_slow_fallback,
            "metrics": metrics,
        }

    # 常规全屏兜底：1 张合法卡直接选中；>=2 张合法卡选距鼠标最近（无鼠标坐标时按分数最高），绝不报多卡/疑似停机！
    if qualified:
        chosen = _pick_nearest_qualified_card(qualified, cursor_anchor)
        return {
            "status": "unique",
            "card": chosen,
            "candidates": qualified,
            "uncertainCandidates": [],
            "selectedNearest": len(qualified) >= 2,
            "candidateCount": len(qualified),
            "usedSlowFallback": used_slow_fallback,
            "metrics": metrics,
        }
    return {
        "status": "not_found",
        "card": None,
        "candidates": [],
        "uncertainCandidates": [],
        "usedSlowFallback": used_slow_fallback,
        "metrics": metrics,
    }


def predict_and_verify_steady_card(
    image_bgr: np.ndarray,
    steady_state: dict[str, Any],
    *,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
    asset_dir_str: str | None = None,
) -> dict[str, Any] | None:
    """稳态第 2+ 轮局部几何预测与多证据核验（顶底线/单双行标题/左右饰边/托盘残差）。

    规则：
    - 严禁单侧裁切时用 min(left_hw, right_hw) 伤好侧；
    - 宽卡遇局部 ROI 边缘文字返回 {'status': 'need_expand_roi'}；
    - 触屏幕外边界且缺字返回 {'status': 'screen_clipped', ...}；
    - 任一关键证据失败返回 None，由上层立即回退完整重定位。
    """
    if image_bgr is None or image_bgr.size == 0 or not isinstance(steady_state, dict):
        return None
    ih, iw = image_bgr.shape[:2]
    ox, oy = int(roi_offset[0]), int(roi_offset[1])
    full_w = int(full_frame_size[0]) if full_frame_size is not None else (ox + iw)
    full_h = int(full_frame_size[1]) if full_frame_size is not None else (oy + ih)

    try:
        pred_cx = float(steady_state["cardCx"])
        pred_bottom = float(steady_state["cardBottom"])
        pred_tray_y = float(steady_state["trayY"])
        icon_size = int(steady_state.get("iconSize") or max(20, int(round(full_h * 0.0355))))
    except (KeyError, TypeError, ValueError):
        return None

    loc_cx_orig = int(round(pred_cx - ox))
    loc_bot_orig = int(round(pred_bottom - oy))
    if not (24 <= loc_cx_orig < iw - 24 and 40 <= loc_bot_orig < ih - 12):
        return None

    # 仅在预测局部带内切片计算 Sobel 梯度（即便传入整张 4K/1080p 大图也只需 ~4ms）
    max_half_crop = max(260, int(round(full_w * 0.30)))
    max_up_crop = max(240, int(round(full_h * 0.42)))
    max_dn_crop = max(84, int(round(full_h * 0.12)))
    cx_lo = max(0, loc_cx_orig - max_half_crop)
    cx_hi = min(iw, loc_cx_orig + max_half_crop)
    cy_lo = max(0, loc_bot_orig - max_up_crop)
    cy_hi = min(ih, loc_bot_orig + max_dn_crop)
    sub_img = image_bgr[cy_lo:cy_hi, cx_lo:cx_hi]
    if sub_img.size == 0:
        return None
    sub_ox = ox + cx_lo
    sub_oy = oy + cy_lo
    sh_c, sw_c = sub_img.shape[:2]
    loc_cx = loc_cx_orig - cx_lo
    loc_bot = loc_bot_orig - cy_lo

    gray = cv2.cvtColor(sub_img, cv2.COLOR_BGR2GRAY)
    max_ch = np.max(sub_img, axis=2)
    gy_abs = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    gx_abs = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))

    # 1. 多列核对卡片正文底边 card_bottom（避免被单条竖线或末行密集中文文字劫持；按 16:9 等效宽度缩放兼容极窄白卡与 21:9 带鱼屏）
    ui_ref_steady_w = _ui_ref_width(full_w, full_h)
    equiv_steady_w = _ui_equiv_16_9_width(full_h)
    core_hw = max(24, int(round(ui_ref_steady_w * 0.036)))
    c_x1 = max(0, loc_cx - core_hw)
    c_x2 = min(sw_c, loc_cx + core_hw)
    if c_x2 - c_x1 < 24:
        return None

    bot_search_lo = max(20, loc_bot - max(14, int(round(icon_size * 0.50))))
    bot_search_hi = min(sh_c - 2, loc_bot + max(14, int(round(icon_size * 0.50))))
    if bot_search_hi <= bot_search_lo:
        return None
    bot_strip_gy = np.median(gy_abs[bot_search_lo : bot_search_hi + 1, c_x1:c_x2], axis=1)
    # 严禁盲取单一 argmax(bot_strip_gy) 跳入末行密集中文词缀：先筛出梯度达标且上方为暗底正文的合法底边行，
    # 优先选最靠近 loc_bot 且在 loc_bot - 3 以下的真实底边行，防止切掉最后一行词缀或因上方文字过密误退 None。
    bot_cands = [
        idx for idx in range(len(bot_strip_gy)) if float(bot_strip_gy[idx]) >= 14.0
    ]
    bot_cands.sort(
        key=lambda idx: (
            0 if (bot_search_lo + idx) >= (loc_bot - 3) else 1,
            abs((bot_search_lo + idx) - loc_bot),
            -float(bot_strip_gy[idx]),
        )
    )
    refined_bot: int | None = None
    for cand_off in bot_cands:
        cand_bot = bot_search_lo + cand_off
        above_bot_patch = max_ch[max(0, cand_bot - 16) : cand_bot, c_x1:c_x2]
        if above_bot_patch.size > 0 and float(np.mean(above_bot_patch <= 64)) >= 0.45:
            refined_bot = cand_bot
            break
    if refined_bot is None:
        # 暗地图无亮底边补充：若 loc_bot 附近存在弱底边过渡 (>=8.0) 且紧上方纯黑正文占比极高，
        # 允许沿该底边继续接受后续标题顶/底双边与左右边框 5 重联合核验。
        weak_lo = max(bot_search_lo, loc_bot - 4)
        weak_hi = min(bot_search_hi, loc_bot + 6)
        if weak_hi >= weak_lo:
            w_slice = bot_strip_gy[weak_lo - bot_search_lo : weak_hi - bot_search_lo + 1]
            w_off = int(np.argmax(w_slice))
            if float(w_slice[w_off]) >= 8.0:
                w_bot = weak_lo + w_off
                above_dark_patch = max_ch[max(0, w_bot - 12) : w_bot, c_x1:c_x2]
                if above_dark_patch.size > 0 and float(np.mean(above_dark_patch <= 36)) >= 0.65:
                    refined_bot = w_bot
    if refined_bot is None:
        return None

    # 2. 向上多列核对标题底线 body_y1（跳过短卡内部分隔线：上方须符合单/双行标题边框，下方须暗底）
    single_h = max(20, int(round(full_h * 0.0295)))
    double_h = max(36, int(round(full_h * 0.0505)))
    min_body_h = max(18, int(round(full_h * 0.020)))
    max_body_h = min(refined_bot - single_h - 4, int(round(full_h * 0.32)))
    if max_body_h <= min_body_h:
        return None

    y_scan_top = max(single_h + 2, refined_bot - max_body_h)
    y_scan_bot = max(y_scan_top + 1, refined_bot - min_body_h)
    row_gy_med = np.median(gy_abs[y_scan_top:y_scan_bot, c_x1:c_x2], axis=1)
    cand_rows = np.flatnonzero(row_gy_med >= max(24.0, float(np.percentile(row_gy_med, 85))))
    if cand_rows.size == 0:
        return None

    best_body_y1: int | None = None
    best_hdr_y1: int | None = None
    best_hdr_score = -1.0
    # 候选按从上到下排序，确保外部真实标题底线优先于正文内部分隔线（如守卫行下方细横线）
    for off in cand_rows:
        cand_y = y_scan_top + int(off)
        below_dark = float(np.mean(max_ch[cand_y + 2 : min(refined_bot, cand_y + 20), c_x1:c_x2] <= 64))
        if below_dark < 0.48:
            continue
        # 若上方 2..20px 也是高占比纯黑正文底（说明是正文内部分隔线而非标题底边），严格跳过
        above_body_dark = float(np.mean(max_ch[max(0, cand_y - 20) : max(1, cand_y - 4), c_x1:c_x2] <= 32))
        if above_body_dark >= 0.72:
            continue
        for hdr_h, is_double in ((double_h, True), (single_h, False)):
            top_y = cand_y - hdr_h
            if top_y < 1:
                continue
            top_gy = float(np.max(np.median(gy_abs[max(0, top_y - 3) : min(sh_c, top_y + 4), c_x1:c_x2], axis=1)))
            if top_gy < 22.0:
                continue
            hdr_band = sub_img[top_y:cand_y, c_x1:c_x2]
            if hdr_band.size == 0:
                continue
            hdr_bright = float(np.mean(max_ch[top_y:cand_y, c_x1:c_x2] >= 65))
            if hdr_bright < 0.12:
                continue
            # 核对真实标题栏在横向更宽处仍具顶/底边框线（守卫行内部分隔线通常仅居中短线且上方两翼全黑无饰边；
            # 宽窗按 0.048 16:9 等效半宽对齐窄白保险箱，避免 155~190px 窄白卡因宽窗越出卡外导致中位数塌缩）
            wide_hw = max(core_hw + 12, int(round(ui_ref_steady_w * 0.048)))
            wx1 = max(0, loc_cx - wide_hw)
            wx2 = min(sw_c, loc_cx + wide_hw)
            top_wide_band = gy_abs[max(0, top_y - 3) : min(sh_c, top_y + 4), wx1:wx2]
            bot_wide_band = gy_abs[max(0, cand_y - 3) : min(sh_c, cand_y + 4), wx1:wx2]
            top_wide_gy = float(np.max(np.median(top_wide_band, axis=1)))
            bot_wide_gy = float(np.max(np.median(bot_wide_band, axis=1)))
            top_wide_ok = top_wide_gy >= 14.0 or float(np.max(np.mean(top_wide_band >= 14.0, axis=1))) >= 0.42
            bot_wide_ok = bot_wide_gy >= 14.0 or float(np.max(np.mean(bot_wide_band >= 14.0, axis=1))) >= 0.42
            if not (top_wide_ok and bot_wide_ok):
                continue
            above_top_y1 = max(0, top_y - 16)
            above_top_y2 = max(above_top_y1 + 1, top_y - 2)
            above_top_bgr = sub_img[above_top_y1:above_top_y2, c_x1:c_x2]
            if above_top_bgr.size > 0:
                am = _compute_body_color_masks(above_top_bgr, ref_height=full_h)
                if float(np.mean(am["blue_text"])) >= 0.06:
                    continue
            # 越靠上且顶/底宽边框越强的合法标题优先，避免落入守卫行内部分隔线
            top_prefer = max(0.0, float(refined_bot - cand_y)) * 0.25
            sc = float(row_gy_med[off]) + top_gy * 1.2 + top_wide_gy + bot_wide_gy + below_dark * 40.0 + top_prefer + (12.0 if is_double else 0.0)
            if sc > best_hdr_score:
                best_hdr_score = sc
                best_body_y1 = cand_y
                best_hdr_y1 = top_y

    if best_body_y1 is None or best_hdr_y1 is None:
        return None

    # 3. 从 card_cx 向左右独立核对正文暗底边界与竖直梯度峰（紧贴首个清晰外边框收敛，绝不跨过暗地漂移到远处）
    body_h_cur = refined_bot - best_body_y1
    if body_h_cur < min_body_h:
        return None
    col_gx_med = np.median(gx_abs[best_body_y1:refined_bot, :], axis=0)
    # 统计正文内部自适应暗底分位（兼容暗青地图、普通亮地与亮透底庄园卡）
    core_body_luma = max_ch[best_body_y1:refined_bot, c_x1:c_x2]
    core_p25 = float(np.percentile(core_body_luma, 25)) if core_body_luma.size else 18.0
    adaptive_dark_thr = max(26, min(62, int(round(core_p25 + 14))))
    col_dark_cov = np.mean(max_ch[best_body_y1:refined_bot, :] <= adaptive_dark_thr, axis=0)
    min_hw = max(48, int(round(ui_ref_steady_w * 0.036)))
    max_hw = min(sw_c // 2 - 2, max(220, int(round(equiv_steady_w * 0.28))))

    def _find_side_edge(direction: int) -> tuple[int | None, float]:
        best_x = None
        best_g = 0.0
        step = 1 if direction > 0 else -1
        start_x = loc_cx + direction * min_hw
        end_x = max(1, min(sw_c - 2, loc_cx + direction * max_hw))
        if (direction > 0 and start_x >= end_x) or (direction < 0 and start_x <= end_x):
            return None, 0.0
        for x in range(start_x, end_x + step, step):
            g_val = float(col_gx_med[x])
            in_x1 = min(x, x - direction * 8)
            in_x2 = max(x, x - direction * 8)
            inner_dark = float(np.mean(col_dark_cov[max(0, in_x1) : min(sw_c, in_x2 + 1)]))
            out_a = max(0, min(sw_c - 1, x + direction * 3))
            out_b = max(0, min(sw_c, x + direction * 14))
            out_lo, out_hi = min(out_a, out_b), max(out_a, out_b)
            out_dark = float(np.mean(col_dark_cov[out_lo : max(out_lo + 1, out_hi)]))
            if g_val >= 28.0 and inner_dark >= 0.42:
                # 若外侧脱离正文纯黑底且梯度峰显著，说明命中真实卡片竖直外边框，立即停止向外搜
                if out_dark < 0.35 or (g_val >= 55.0 and out_dark < inner_dark - 0.18):
                    # 局部 4px 精调至梯度最尖峰
                    p_lo = max(1, x - 3)
                    p_hi = min(sw_c - 1, x + 4)
                    peak_x = p_lo + int(np.argmax(col_gx_med[p_lo:p_hi]))
                    return peak_x, float(col_gx_med[peak_x])
                if g_val > best_g:
                    best_g = g_val
                    best_x = x
            # 若已明显离开正文纯黑底且之前已记录到边框峰，直接收敛返回
            if inner_dark < 0.25 and best_x is not None:
                return best_x, best_g
        return best_x, best_g

    left_x, left_g = _find_side_edge(-1)
    right_x, right_g = _find_side_edge(1)
    if left_x is None or right_x is None or right_x - left_x < min_hw * 2:
        return None

    # 宽卡防截断：若左/右边缘贴近局部 ROI 边界且边缘 6px 内仍有文字笔画，通知上层先扩 ROI 再定位！
    body_slice = sub_img[best_body_y1:refined_bot, left_x:right_x]
    body_masks = _compute_body_color_masks(body_slice, ref_height=full_h)
    text_u = body_masks["body_text_union"]
    hit_local_left = sub_ox > 0 and left_x <= 10 and int(np.count_nonzero(text_u[:, : min(8, text_u.shape[1])])) >= 8
    hit_local_right = (
        (sub_ox + sw_c) < full_w
        and right_x >= sw_c - 10
        and int(np.count_nonzero(text_u[:, max(0, text_u.shape[1] - 8) :])) >= 8
    )
    if hit_local_left or hit_local_right:
        return {"status": "need_expand_roi"}

    # 单侧外溢纠偏（严禁在单侧触屏裁切时用 min(left_hw, right_hw) 伤好侧！）
    left_hw = loc_cx - left_x
    right_hw = right_x - loc_cx
    left_near_screen = (sub_ox + left_x) <= 6
    right_near_screen = (sub_ox + right_x) >= (full_w - 6)
    if not left_near_screen and not right_near_screen:
        if right_hw > left_hw + max(42, int(round(left_hw * 0.25))):
            sym_x = loc_cx + left_hw
            if sym_x < sw_c - 4:
                sym_peak = float(np.max(col_gx_med[max(0, sym_x - 6) : min(sw_c, sym_x + 7)]))
                out_text = int(
                    np.count_nonzero(
                        _compute_body_color_masks(
                            sub_img[best_body_y1:refined_bot, sym_x + 3 : min(sw_c, sym_x + 28)],
                            ref_height=full_h,
                        )["body_text_union"]
                    )
                )
                if sym_peak >= 28.0 and out_text < 12:
                    right_x = sym_x
        elif left_hw > right_hw + max(42, int(round(right_hw * 0.25))):
            sym_x = loc_cx - right_hw
            if sym_x > 4:
                sym_peak = float(np.max(col_gx_med[max(0, sym_x - 6) : min(sw_c, sym_x + 7)]))
                out_text = int(
                    np.count_nonzero(
                        _compute_body_color_masks(
                            sub_img[best_body_y1:refined_bot, max(0, sym_x - 28) : max(1, sym_x - 3)],
                            ref_height=full_h,
                        )["body_text_union"]
                    )
                )
                if sym_peak >= 28.0 and out_text < 12:
                    left_x = sym_x

    # 4. 精确复核单/双行标题高度与稀有度
    single_band = sub_img[max(0, best_body_y1 - single_h) : best_body_y1, left_x:right_x]
    rarity, rarity_scores = _classify_header_band_rarity(single_band)
    if _is_double_line_header(sub_img, left_x, right_x, best_body_y1, single_h, double_h, rarity):
        final_hdr_y1 = max(0, best_body_y1 - double_h)
        rarity, rarity_scores = _classify_header_band_rarity(sub_img[final_hdr_y1:best_body_y1, left_x:right_x])
    else:
        final_hdr_y1 = _refine_magic_header_top(sub_img, left_x, right_x, best_body_y1, single_h, full_h)

    card_x = sub_ox + left_x
    card_y = sub_oy + final_hdr_y1
    card_w = right_x - left_x
    card_h = refined_bot - final_hdr_y1
    card_region = {"x": card_x, "y": card_y, "width": card_w, "height": card_h}
    title_region = {"x": card_x, "y": card_y, "width": card_w, "height": max(1, best_body_y1 - final_hdr_y1)}
    body_region = {"x": card_x, "y": sub_oy + best_body_y1, "width": card_w, "height": max(1, refined_bot - best_body_y1)}

    # 5. 检查屏幕外边界缺字（直接报告 screen_clipped 停机）
    screen_clipped, clip_reason = detect_card_screen_edge_clipping(
        sub_img, card_region, body_region, full_frame_size=(full_w, full_h), roi_offset=(sub_ox, sub_oy)
    )
    if screen_clipped:
        return {
            "status": "screen_clipped",
            "clipReason": clip_reason,
            "cardRegion": card_region,
            "bodyRegion": body_region,
        }

    # 6. 托盘残差核对
    min_tray_half = int(round(full_h * 0.132))
    tray_pad_x = max(18, int(round(full_h * 0.022)), min_tray_half - card_w // 2)
    tray_x = max(sub_ox, card_x - tray_pad_x)
    tray_r = min(sub_ox + sw_c, card_x + card_w + tray_pad_x)
    tray_y = max(sub_oy, sub_oy + refined_bot - max(4, int(round(full_h * 0.005))))
    tray_bot = min(sub_oy + sh_c, sub_oy + refined_bot + max(56, int(round(full_h * 0.092))))
    tray_region = {
        "x": tray_x,
        "y": tray_y,
        "width": max(1, tray_r - tray_x),
        "height": max(1, tray_bot - tray_y),
    }
    if abs((sub_oy + refined_bot) - pred_bottom) > max(18.0, icon_size * 0.55):
        return None
    if not (tray_y <= pred_tray_y <= tray_bot):
        return None

    return {
        "status": "ok",
        "card": {
            "cardRegion": card_region,
            "titleRegion": title_region,
            "bodyRegion": body_region,
            "trayRegion": tray_region,
            "rarity": rarity,
            "rarityScores": rarity_scores,
            "score": 12.0,
            "steadyPredicted": True,
        },
    }


def get_ocr_engine(threads: int | None = None):
    """获取或初始化常驻 RapidOCR 引擎单例。"""
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        import rapidocr
        from rapidocr import RapidOCR

        resolved_threads = (
            min(6, max(2, (os.cpu_count() or 4) // 3))
            if threads is None
            else max(1, int(threads))
        )
        model_root = str(Path(rapidocr.__file__).resolve().parent / "models")
        _OCR_ENGINE = RapidOCR(
            params={
                "Global.model_root_dir": model_root,
                "Global.use_cls": False,
                "Det.limit_type": "max",
                "EngineConfig.onnxruntime.intra_op_num_threads": resolved_threads,
                "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            }
        )
    return _OCR_ENGINE


def _get_text_rec_input_cls():
    global _TEXT_REC_INPUT_CLS, _TEXT_REC_INPUT_LOADED
    if not _TEXT_REC_INPUT_LOADED:
        _TEXT_REC_INPUT_LOADED = True
        try:
            from rapidocr.ch_ppocr_rec.typings import TextRecInput

            _TEXT_REC_INPUT_CLS = TextRecInput
        except Exception:
            _TEXT_REC_INPUT_CLS = None
    return _TEXT_REC_INPUT_CLS


def _invoke_ocr_engine(engine: Any, prepared_rgb: np.ndarray) -> Any:
    try:
        return engine(prepared_rgb, use_cls=False)
    except TypeError:
        return engine(prepared_rgb)


def warmup_ocr_engine(engine: Any) -> dict[str, Any]:
    """在常驻 worker 启动阶段串行预热 RapidOCR 的 Rec 与 Det ONNX Runtime 执行图并执行非空样本自检（不吞异常）。"""
    if engine is None:
        raise RuntimeError("OCR 引擎实例为空，无法预热")
    dummy_bgr = np.full((64, 320, 3), 8, dtype=np.uint8)
    cv2.putText(
        dummy_bgr,
        "Contains 6 Items 80%",
        (16, 42),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.72,
        (255, 170, 150),
        2,
        cv2.LINE_AA,
    )
    dummy_rgb = cv2.cvtColor(dummy_bgr, cv2.COLOR_BGR2RGB)
    rec_ms = 0.0
    det_ms = 0.0
    rec_sample_text = ""
    rec_self_check_ok = False
    det_sample_count = 0
    det_self_check_ok = False

    text_rec = getattr(engine, "text_rec", None)
    rec_input_cls = _get_text_rec_input_cls()
    if callable(text_rec) and rec_input_cls is not None:
        t_rec = time.perf_counter()
        rec_out = text_rec(rec_input_cls([dummy_rgb]))
        rec_ms = (time.perf_counter() - t_rec) * 1000.0
        txts = getattr(rec_out, "txts", None) or ()
        rec_sample_text = " ".join(str(t or "").strip() for t in txts if str(t or "").strip()).strip()
        rec_self_check_ok = bool(rec_sample_text)
        if not rec_self_check_ok:
            raise RuntimeError("RapidOCR text_rec 预热自检返回空文本")

    t_det = time.perf_counter()
    det_out = _invoke_ocr_engine(engine, dummy_rgb)
    det_ms = (time.perf_counter() - t_det) * 1000.0
    _boxes, det_texts, _scores = _unpack_ocr_output(det_out)
    non_empty_det = [str(t or "").strip() for t in det_texts if str(t or "").strip()]
    det_sample_count = len(non_empty_det)
    det_self_check_ok = det_sample_count > 0
    if not det_self_check_ok:
        raise RuntimeError("RapidOCR Det+Rec 预热自检返回空结果")
    if not rec_self_check_ok:
        rec_sample_text = non_empty_det[0]
        rec_self_check_ok = True
    # 同步预热通货图标模板缓存，消除首帧 540p 模板加载冷启动抖动（仅在已启用预热路径调用）
    try:
        load_currency_templates()
    except Exception:
        pass

    return {
        "recWarmupMs": round(rec_ms, 2),
        "detWarmupMs": round(det_ms, 2),
        "recSelfCheckOk": rec_self_check_ok,
        "detSelfCheckOk": det_self_check_ok,
        "recSampleText": rec_sample_text,
        "detSampleCount": det_sample_count,
    }


def _unpack_ocr_output(output: Any) -> tuple[list[Any], list[str], list[float]]:
    if output is None:
        return [], [], []
    boxes = getattr(output, "boxes", None)
    texts = getattr(output, "txts", None)
    if texts is None:
        texts = getattr(output, "texts", None)
    scores = getattr(output, "scores", None)
    if boxes is not None and texts is not None:
        score_values = [1.0] * len(texts) if scores is None else scores
        return list(boxes), [str(x) for x in texts], [float(x) for x in score_values]
    if isinstance(output, (list, tuple)) and len(output) >= 1:
        rows = output[0] if len(output) == 2 and isinstance(output[0], list) else output
        parsed = [row for row in rows if isinstance(row, (list, tuple)) and len(row) >= 3]
        return [row[0] for row in parsed], [str(row[1]) for row in parsed], [float(row[2]) for row in parsed]
    return [], [], []


def _classify_line_color(roi_bgr: np.ndarray) -> str:
    if roi_bgr is None or roi_bgr.size == 0:
        return "unknown"
    b = roi_bgr[:, :, 0].astype(np.int16)
    g = roi_bgr[:, :, 1].astype(np.int16)
    r = roi_bgr[:, :, 2].astype(np.int16)
    max_ch = np.maximum(np.maximum(b, g), r)
    min_ch = np.minimum(np.minimum(b, g), r)
    blue_mask = (b >= 100) & ((b - r) >= 12) & ((b - g) >= 12)
    # 鲜红状态字必须满足低绿分量（G/R <= 0.58 且 G-B <= 30），防止金橙色大奖词缀（如 R=188, G=145, B=70）被误判为 red
    red_mask = (r >= 115) & ((r - g) >= 42) & ((r - b) >= 42) & ((g - b) <= 30) & ((g * 100) <= (r * 58))
    gold_mask = (
        (
            ((r >= 115) & (g >= 68) & ((r - b) >= 22) & (r >= g - 15))
            | ((r >= 115) & (g >= 50) & ((r - g) >= 25) & ((r - b) >= 40))
        )
        & (~red_mask)
    )
    purple_mask = (r >= 95) & (b >= 105) & ((np.maximum(r, b) - g) >= 20) & (~blue_mask)
    cyan_mask = (b >= 105) & (g >= 105) & ((np.minimum(b, g) - r) >= 20) & (~blue_mask)
    white_mask = (r >= 115) & (g >= 115) & (b >= 115) & ((max_ch - min_ch) <= 30)
    counts = {
        "blue": int(np.count_nonzero(blue_mask)),
        "gold": int(np.count_nonzero(gold_mask)),
        "purple": int(np.count_nonzero(purple_mask)),
        "cyan": int(np.count_nonzero(cyan_mask)),
        "white": int(np.count_nonzero(white_mask)),
        "red": int(np.count_nonzero(red_mask)),
    }
    best_color, best_val = max(counts.items(), key=lambda kv: kv[1])
    return best_color if best_val >= 8 else "unknown"


def _enhance_for_ocr(region_bgr: np.ndarray, target_scale: float) -> tuple[np.ndarray, float]:
    """对 PoE 深底亮字卡片进行轻量上采样与黑边填充，提升小字号 1080p OCR 准确率。"""
    if target_scale > 1.05:
        enlarged = cv2.resize(
            region_bgr,
            (int(round(region_bgr.shape[1] * target_scale)), int(round(region_bgr.shape[0] * target_scale))),
            interpolation=cv2.INTER_CUBIC,
        )
    else:
        enlarged = region_bgr
        target_scale = 1.0
    pad_y = max(8, int(round(10 * target_scale)))
    pad_x = max(14, int(round(14 * target_scale)))
    padded = cv2.copyMakeBorder(enlarged, pad_y, pad_y, pad_x, pad_x, cv2.BORDER_CONSTANT, value=(8, 8, 8))
    rgb = cv2.cvtColor(padded, cv2.COLOR_BGR2RGB)
    return rgb, (pad_x, pad_y)


def _ocr_region_lines(
    engine: Any,
    region_bgr: np.ndarray,
    *,
    frame_height: int,
    min_confidence: float = 0.45,
) -> list[dict[str, Any]]:
    if region_bgr is None or region_bgr.size == 0:
        return []
    scale = min(2.0, max(1.0, 1950.0 / max(1, frame_height)))
    prepared_rgb, (pad_x, pad_y) = _enhance_for_ocr(region_bgr, scale)
    boxes, texts, scores = _unpack_ocr_output(_invoke_ocr_engine(engine, prepared_rgb))
    h, w = region_bgr.shape[:2]

    blocks: list[dict[str, Any]] = []
    for box, text, conf in zip(boxes, texts, scores):
        cleaned = str(text).strip()
        if not cleaned or not math.isfinite(conf) or conf < min_confidence:
            continue
        pts = np.asarray(box, dtype=float)
        if pts.shape != (4, 2) or not np.isfinite(pts).all():
            continue
        x1 = max(0, int(math.floor((pts[:, 0].min() - pad_x) / scale)))
        y1 = max(0, int(math.floor((pts[:, 1].min() - pad_y) / scale)))
        x2 = min(w, int(math.ceil((pts[:, 0].max() - pad_x) / scale)))
        y2 = min(h, int(math.ceil((pts[:, 1].max() - pad_y) / scale)))
        if x2 <= x1 or y2 <= y1:
            continue
        blocks.append(
            {
                "text": cleaned,
                "confidence": round(max(0.0, min(1.0, float(conf))), 4),
                "region": {"x": x1, "y": y1, "width": x2 - x1, "height": y2 - y1},
            }
        )

    groups: list[list[dict[str, Any]]] = []
    for blk in sorted(blocks, key=lambda b: b["region"]["y"] + b["region"]["height"] / 2.0):
        r = blk["region"]
        cy = r["y"] + r["height"] / 2.0
        if groups:
            prev = groups[-1][0]["region"]
            prev_cy = prev["y"] + prev["height"] / 2.0
            if abs(cy - prev_cy) <= min(r["height"], prev["height"]) * 0.55:
                groups[-1].append(blk)
                continue
        groups.append([blk])

    lines: list[dict[str, Any]] = []
    for grp in groups:
        grp.sort(key=lambda b: b["region"]["x"])
        lx1 = min(b["region"]["x"] for b in grp)
        ly1 = min(b["region"]["y"] for b in grp)
        lx2 = max(b["region"]["x"] + b["region"]["width"] for b in grp)
        ly2 = max(b["region"]["y"] + b["region"]["height"] for b in grp)
        has_latin = any(b["text"].isascii() or _ASCII_LETTER_RE.search(b["text"]) for b in grp)
        text = " ".join(b["text"] for b in grp) if has_latin else "".join(b["text"] for b in grp)
        text = re.sub(r"\s+", " ", text).strip()
        color = _classify_line_color(region_bgr[ly1:ly2, lx1:lx2])
        lines.append(
            {
                "text": text.strip(),
                "confidence": round(min(b["confidence"] for b in grp), 4),
                "color": color,
                "region": {"x": lx1, "y": ly1, "width": lx2 - lx1, "height": ly2 - ly1},
            }
        )
    return lines


def _detect_thin_minimap_line_mask(
    fg_mask: np.ndarray,
    chroma_text: np.ndarray,
    *,
    frame_height: int,
) -> np.ndarray:
    """检测贯穿多行/超长细窄的 Tab 小地图白线掩膜（严格区分于词缀笔画）。"""
    line_mask = np.zeros_like(fg_mask, dtype=bool)
    if fg_mask is None or fg_mask.size == 0 or not np.any(fg_mask):
        return line_mask
    neutral_only = fg_mask & (~chroma_text)
    max_single_char_h = max(24, int(round(frame_height * 0.028)))
    if np.any(neutral_only):
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(neutral_only.view(np.uint8) * 255, connectivity=8)
        for lbl in range(1, num_labels):
            w = int(stats[lbl, cv2.CC_STAT_WIDTH])
            h = int(stats[lbl, cv2.CC_STAT_HEIGHT])
            area = int(stats[lbl, cv2.CC_STAT_AREA])
            if h > max_single_char_h:
                fill = area / float(max(1, w * h))
                avg_stroke = area / float(max(1, max(w, h)))
                if w <= 3 or (fill <= 0.22 and avg_stroke <= 3.5):
                    x = int(stats[lbl, cv2.CC_STAT_LEFT])
                    y = int(stats[lbl, cv2.CC_STAT_TOP])
                    comp = labels[y : y + h, x : x + w] == lbl
                    line_mask[y : y + h, x : x + w] |= comp & (~chroma_text[y : y + h, x : x + w])
    # 额外检查整张投影掩膜中贯穿超过 2.2 倍字高的超细斜/竖连通线（兼容略带灰蓝/灰暖色偏的小地图边界线）
    tall_line_h = max(44, int(round(frame_height * 0.048)))
    cleaned = fg_mask & (~line_mask)
    n_all, l_all, s_all, _ = cv2.connectedComponentsWithStats(cleaned.view(np.uint8) * 255, connectivity=8)
    for lbl in range(1, n_all):
        w = int(s_all[lbl, cv2.CC_STAT_WIDTH])
        h = int(s_all[lbl, cv2.CC_STAT_HEIGHT])
        area = int(s_all[lbl, cv2.CC_STAT_AREA])
        if h >= tall_line_h:
            fill = area / float(max(1, w * h))
            avg_stroke = area / float(max(1, max(w, h)))
            if w <= 3 or (fill <= 0.14 and avg_stroke <= 2.4):
                x = int(s_all[lbl, cv2.CC_STAT_LEFT])
                y = int(s_all[lbl, cv2.CC_STAT_TOP])
                comp = l_all[y : y + h, x : x + w] == lbl
                line_mask[y : y + h, x : x + w] |= comp
    return line_mask


def _suppress_thin_minimap_lines_for_projection(
    fg_mask: np.ndarray,
    chroma_text: np.ndarray,
    *,
    frame_height: int,
) -> np.ndarray:
    """在投影掩膜上抑制贯穿多行/超长细窄的无色度 Tab 小地图白线，同时 100% 保护彩色词缀像素。"""
    if fg_mask is None or fg_mask.size == 0 or not np.any(fg_mask):
        return fg_mask
    line_mask = _detect_thin_minimap_line_mask(fg_mask, chroma_text, frame_height=frame_height)
    if not np.any(line_mask):
        return fg_mask
    cleaned = fg_mask.copy()
    cleaned[line_mask] = False
    return cleaned


def _heal_thin_minimap_lines_for_ocr(
    body_bgr: np.ndarray,
    *,
    frame_height: int,
) -> tuple[np.ndarray, bool]:
    """检测贯穿多行的极细 Tab 小地图白/灰斜竖线并仅在 1~2px 线像素处局部修复，背景段抹暗底、穿字交点用邻域字色回填，防止切断英文字母与数字。"""
    if body_bgr is None or body_bgr.size == 0:
        return body_bgr, False
    bh, bw = body_bgr.shape[:2]
    if bh < 24 or bw < 32:
        return body_bgr, False
    masks = _compute_body_color_masks(body_bgr, ref_height=frame_height)
    chroma_text = masks["body_text_union"] & (~masks["white_text"])
    gray = cv2.cvtColor(body_bgr, cv2.COLOR_BGR2GRAY)
    th_k = max(7, min(15, int(round(frame_height * 0.010)) | 1))
    tophat = cv2.subtract(
        gray,
        cv2.morphologyEx(gray, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (th_k, th_k))),
    )
    fg = chroma_text | (
        (((tophat >= 24) & (masks["max_ch"] >= 68)) | (masks["white_text"] & (masks["max_ch"] >= 105)))
        & (~masks["health_bar_pix"])
    )
    # 在孤立 1~2px 细像素（5x1 水平窗口内亮像素 <= 2，天然避开密集字符笔画）上运行 HoughLinesP，
    # 精准捕捉穿过多行文字的 1px 斜/竖 Tab 小地图细线（绝不叠加宽连通域毛刺把线扩宽到 2px 伤及字干交点）。
    fg_luma = (gray >= 68) & (~masks["health_bar_pix"])
    row_sum5 = cv2.boxFilter(fg_luma.astype(np.float32), -1, (5, 1), normalize=False)
    thin_fg = fg_luma & (row_sum5 <= 2.1)
    min_line_len = max(44, int(round(frame_height * 0.041)))
    min_line_dy = max(44, int(round(frame_height * 0.041)))
    max_gap = max(20, int(round(frame_height * 0.024)))
    lines_p = cv2.HoughLinesP(
        thin_fg.view(np.uint8) * 255,
        1,
        np.pi / 180.0,
        threshold=max(28, int(round(frame_height * 0.026))),
        minLineLength=min_line_len,
        maxLineGap=max_gap,
    )
    if lines_p is None:
        return body_bgr, False
    h_mask = np.zeros_like(fg_luma, dtype=np.uint8)
    edge_margin = max(6, int(round(bw * 0.02)))
    row_fg_ratio = np.mean(fg_luma, axis=1)
    for x1, y1, x2, y2 in lines_p.reshape(-1, 4):
        ix1, iy1, ix2, iy2 = int(x1), int(y1), int(x2), int(y2)
        ang = abs(math.degrees(math.atan2(iy2 - iy1, ix2 - ix1)))
        if not (22.0 <= ang <= 158.0 and abs(iy2 - iy1) >= min_line_dy):
            continue
        if max(ix1, ix2) <= edge_margin or min(ix1, ix2) >= bw - edge_margin:
            continue
        y_lo, y_hi = min(iy1, iy2), max(iy1, iy2)
        span_ratios = row_fg_ratio[max(0, y_lo) : min(bh, y_hi + 1)]
        if span_ratios.size > 0 and float(np.mean(span_ratios <= 0.06)) < 0.25:
            continue
        cv2.line(h_mask, (ix1, iy1), (ix2, iy2), 255, 1)
    line_mask = h_mask > 0
    if not np.any(line_mask) or int(np.count_nonzero(line_mask)) < 20:
        return body_bgr, False

    healed = body_bgr.copy()
    dark_bg_pix = body_bgr[masks["max_ch"] <= 36]
    bg_fill = (
        np.median(dark_bg_pix, axis=0).astype(np.uint8)
        if dark_bg_pix.size >= 15
        else np.array([12, 12, 14], dtype=np.uint8)
    )
    bright_non_line = fg_luma & (~line_mask)
    w_sum = cv2.boxFilter(bright_non_line.astype(np.float32), -1, (3, 3), normalize=False)
    # 行间/背景细线直接置为暗底，穿字交点用 3x3 邻域字符均值回填，保护字母 m/o/数字不出现黑断口
    healed[line_mask & (w_sum <= 1.0)] = bg_fill
    fill_m = line_mask & (w_sum >= 2.0)
    if np.any(fill_m):
        c_float = np.where(bright_non_line[:, :, None], body_bgr.astype(np.float32), 0.0)
        c_sum = cv2.boxFilter(c_float, -1, (3, 3), normalize=False)
        healed[fill_m] = np.clip(c_sum[fill_m] / w_sum[fill_m, None], 0, 255).astype(np.uint8)
    return healed, True


def _valley_passes_through_thick_stroke(
    fg_slice: np.ndarray,
    rel_y: int,
) -> bool:
    """过谷检验连通域：若拟切分谷行穿过多个宽笔画字干（而非极少数 1~2px 细搭桥线），拒绝误切。"""
    sh, sw = fg_slice.shape[:2]
    if rel_y <= 0 or rel_y >= sh - 1:
        return True
    row = fg_slice[rel_y]
    if not np.any(row):
        return False
    padded = np.concatenate(([False], row, [False]))
    diffs = np.diff(padded.astype(np.int8))
    starts = np.flatnonzero(diffs == 1)
    ends = np.flatnonzero(diffs == -1)
    run_widths = ends - starts
    if run_widths.size == 0:
        return False
    thick_runs = int(np.count_nonzero(run_widths >= 4))
    if thick_runs >= 2:
        return True
    vert_bridge = row & fg_slice[rel_y - 1] & fg_slice[rel_y + 1]
    bridge_cols = int(np.count_nonzero(vert_bridge))
    if bridge_cols > max(6, int(round(sw * 0.04))):
        return True
    return False


def _segment_body_text_lines(
    body_bgr: np.ndarray,
    *,
    frame_height: int,
    divider_y: int | None = None,
) -> tuple[list[dict[str, int]], bool]:
    """在 PoE 深底卡片正文上用 Top-Hat 投影 + 分段行距先验 + 过谷连通域检验快速切分文本行（原彩裁字），返回 (行框列表, 是否需回退 Det)。"""
    if body_bgr is None or body_bgr.size == 0:
        return [], False
    bh, bw = body_bgr.shape[:2]
    if bh < 10 or bw < 24:
        return [], False

    masks = _compute_body_color_masks(body_bgr, ref_height=frame_height)
    max_ch = masks["max_ch"]
    health_bar_pix = masks["health_bar_pix"]
    chroma_text = masks["body_text_union"] & (~masks["white_text"])

    # 无色度亮字仅用局部形态学 Top-Hat 生成行投影掩膜（核尺寸按工作图字高自适应），剥离透底低频光晕，原彩裁字保留完整笔画
    gray = cv2.cvtColor(body_bgr, cv2.COLOR_BGR2GRAY)
    th_k = max(7, min(15, int(round(frame_height * 0.010)) | 1))
    tophat = cv2.subtract(
        gray,
        cv2.morphologyEx(gray, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (th_k, th_k))),
    )
    white_gray_text = (
        ((tophat >= 24) & (max_ch >= 68)) | (masks["white_text"] & (max_ch >= 105))
    ) & (~health_bar_pix)
    fg_raw = chroma_text | white_gray_text
    minimap_line_mask = _detect_thin_minimap_line_mask(fg_raw, chroma_text, frame_height=frame_height)
    fg = fg_raw & (~minimap_line_mask)
    # 将有效白字词缀/守卫行纳入关键覆盖统计（剔除贯穿细小地图线与水平分隔线），防止纯白词缀漏切不触发 Det 回退
    key_text = (masks["body_text_union"] & (~health_bar_pix) & (~minimap_line_mask))

    # 剥离左右 2~3px 卡片外边框，同时严格保护紧贴边缘的全部词缀颜色笔画（含蓝/红/金/橙/紫/青/白，防漏切贴边金白首尾字符）
    edge_x = min(3, max(1, bw // 80))
    edge_protected_text = masks["body_text_union"] & (~masks["health_bar_pix"])
    fg[:, :edge_x] &= edge_protected_text[:, :edge_x]
    fg[:, bw - edge_x :] &= edge_protected_text[:, bw - edge_x :]
    if divider_y is not None and 0 <= divider_y < bh:
        fg[max(0, divider_y - 2) : min(bh, divider_y + 3), :] = False

    # 剥离贯穿全宽或居中连续的极细水平分隔线（如金色/银色横线）
    row_cov = np.mean(fg, axis=1)
    blue_red_cov = np.mean(masks["blue_text"] | masks["red_text"], axis=1)
    hr_list: list[int] = []
    min_hr_run = max(30, int(round(bw * 0.42)))
    min_centered_hr_run = max(44, int(round(bw * 0.30)))
    min_edge_border_run = max(40, int(round(bw * 0.70)))
    for row_idx in range(bh):
        rc = float(row_cov[row_idx])
        if (row_idx <= 2 or row_idx >= bh - 3) and rc >= 0.70 and _row_max_true_run(fg[row_idx]) >= min_edge_border_run:
            hr_list.append(row_idx)
            continue
        if float(blue_red_cov[row_idx]) >= 0.05:
            continue
        if rc >= 0.62:
            hr_list.append(row_idx)
        elif rc >= 0.45 and _row_max_true_run(fg[row_idx]) >= min_hr_run:
            hr_list.append(row_idx)
        elif rc >= 0.28:
            row_px = int(np.count_nonzero(fg[row_idx]))
            max_run = _row_max_true_run(fg[row_idx])
            if max_run >= min_centered_hr_run and row_px > 0 and (max_run / float(row_px)) >= 0.85:
                hr_list.append(row_idx)
    if hr_list:
        fg[hr_list, :] = False
        key_text = key_text.copy()
        key_text[hr_list, :] = False

    row_counts = np.count_nonzero(fg, axis=1)
    min_row_px = max(2, int(round(frame_height * 0.0018)))
    total_key_px = int(np.count_nonzero(key_text))
    min_line_h = max(6, int(round(frame_height * 0.006)))
    max_line_h = max(26, int(round(frame_height * 0.030)))
    max_merge_gap = max(1, int(round(frame_height * 0.0016)))
    default_pitch = max(14.0, frame_height * 0.0195)

    # 按分隔线重置段界：分隔线上下各自独立估计行距与切行，杜绝守卫行与词缀行间距不同造成误切
    seg_ranges: list[tuple[int, int]] = []
    if divider_y is not None and 2 < divider_y < bh - 2:
        seg_ranges.append((0, max(0, divider_y - 2)))
        seg_ranges.append((min(bh, divider_y + 3), bh))
    else:
        seg_ranges.append((0, bh))

    split_spans: list[tuple[int, int]] = []
    for seg_y1, seg_y2 in seg_ranges:
        if seg_y2 <= seg_y1:
            continue
        seg_active = np.flatnonzero(row_counts[seg_y1:seg_y2] >= min_row_px) + seg_y1
        if seg_active.size == 0:
            continue
        raw_spans: list[tuple[int, int]] = []
        start_y = int(seg_active[0])
        prev_y = start_y
        for row_idx in seg_active[1:]:
            cur_y = int(row_idx)
            if cur_y - prev_y <= max_merge_gap + 1:
                prev_y = cur_y
            else:
                raw_spans.append((start_y, prev_y + 1))
                start_y = cur_y
                prev_y = cur_y
        raw_spans.append((start_y, prev_y + 1))

        normal_spans = [(a, b) for a, b in raw_spans if min_line_h <= (b - a) <= max_line_h]
        pitches: list[float] = []
        for idx in range(1, len(normal_spans)):
            c_prev = (normal_spans[idx - 1][0] + normal_spans[idx - 1][1]) / 2.0
            c_cur = (normal_spans[idx][0] + normal_spans[idx][1]) / 2.0
            dp = c_cur - c_prev
            if min_line_h * 1.1 <= dp <= max_line_h * 1.45:
                pitches.append(dp)
        expected_pitch = float(np.median(pitches)) if pitches else default_pitch

        split_min_sub_h = max(min_line_h, int(round(expected_pitch * 0.65)))
        for y1, y2 in raw_spans:
            h = y2 - y1
            if h <= max_line_h:
                split_spans.append((y1, y2))
                continue
            sub = row_counts[y1:y2]
            fg_sub = fg[y1:y2, :]
            peak = int(sub.max()) if sub.size else 0
            valley_thr = max(min_row_px, int(round(peak * 0.14)))
            valleys = np.flatnonzero(sub <= valley_thr)
            cut_points: list[int] = []
            if valleys.size > 0:
                cur_start = y1
                for v_off in valleys:
                    vy = y1 + int(v_off)
                    if vy - cur_start >= split_min_sub_h and y2 - (vy + 1) >= split_min_sub_h:
                        if not _valley_passes_through_thick_stroke(fg_sub, int(v_off)):
                            cut_points.append(vy)
                            cur_start = vy + 1
            if not cut_points:
                est_lines = int(round(h / max(10.0, expected_pitch)))
                if 2 <= est_lines <= 8:
                    step_h = h / float(est_lines)
                    search_rad = max(3, int(round(step_h * 0.24)))
                    cand_cuts: list[int] = []
                    valid_pitch_split = True
                    for k_cut in range(1, est_lines):
                        ideal_off = int(round(k_cut * step_h))
                        lo = max(split_min_sub_h, ideal_off - search_rad)
                        hi = min(h - split_min_sub_h, ideal_off + search_rad + 1)
                        if hi <= lo:
                            valid_pitch_split = False
                            break
                        best_rel = lo + int(np.argmin(sub[lo:hi]))
                        if float(sub[best_rel]) > max(float(min_row_px) * 1.8, float(peak) * 0.32):
                            valid_pitch_split = False
                            break
                        if _valley_passes_through_thick_stroke(fg_sub, best_rel):
                            valid_pitch_split = False
                            break
                        cand_cuts.append(y1 + best_rel)
                    if valid_pitch_split and cand_cuts:
                        cut_points = cand_cuts

            if not cut_points:
                return [], True
            cur_s = y1
            for vy in cut_points:
                split_spans.append((cur_s, vy))
                cur_s = vy + 1
            split_spans.append((cur_s, y2))

    if not split_spans:
        return [], total_key_px >= 40

    bands: list[dict[str, int]] = []
    covered_key_px = 0
    min_line_w = max(6, int(round(frame_height * 0.005)))
    for y1, y2 in split_spans:
        h = y2 - y1
        if h > max_line_h:
            return [], True
        if h < min_line_h:
            if int(np.count_nonzero(key_text[y1:y2, :])) >= 20:
                return [], True
            continue
        col_counts = np.count_nonzero(fg[y1:y2, :], axis=0)
        cols = np.flatnonzero(col_counts >= 1)
        if cols.size < min_line_w:
            continue
        x1 = int(cols[0])
        x2 = int(cols[-1]) + 1
        if x2 - x1 < min_line_w:
            continue
        bands.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2})
        covered_key_px += int(np.count_nonzero(key_text[y1:y2, x1:x2]))

    if not bands:
        return [], total_key_px >= 40
    if total_key_px >= 60 and covered_key_px < total_key_px * 0.72:
        return [], True
    return bands, False


def _prepare_line_crop_for_rec(
    body_bgr: np.ndarray,
    band: dict[str, int],
    *,
    frame_height: int,
    contrast_boost: bool = False,
) -> np.ndarray:
    bh, bw = body_bgr.shape[:2]
    band_h = max(1, int(band["y2"]) - int(band["y1"]))
    pad_x = max(8, int(round(frame_height * 0.0075)))
    pad_y = max(4, int(round(frame_height * 0.0036)), int(round(band_h * 0.20)))
    cx1 = max(0, band["x1"] - pad_x)
    cy1 = max(0, band["y1"] - pad_y)
    cx2 = min(bw, band["x2"] + pad_x)
    cy2 = min(bh, band["y2"] + pad_y)
    crop = body_bgr[cy1:cy2, cx1:cx2]
    if contrast_boost and crop.size > 0:
        crop = cv2.convertScaleAbs(crop, alpha=1.22, beta=6)
    ch, cw = crop.shape[:2]
    if ch > 0 and ch < 36:
        scale = min(2.0, 40.0 / float(ch))
        if scale > 1.08:
            crop = cv2.resize(
                crop,
                (max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))),
                interpolation=cv2.INTER_CUBIC,
            )
    b_pad_y = max(4, int(round(crop.shape[0] * 0.12)))
    b_pad_x = max(10, int(round(crop.shape[0] * 0.24)))
    padded = cv2.copyMakeBorder(crop, b_pad_y, b_pad_y, b_pad_x, b_pad_x, cv2.BORDER_CONSTANT, value=(8, 8, 8))
    return cv2.cvtColor(padded, cv2.COLOR_BGR2RGB)


def _fast_ocr_body_lines(
    engine: Any,
    body_bgr: np.ndarray,
    *,
    frame_height: int,
    divider_y: int | None = None,
    color_source_bgr: np.ndarray | None = None,
    min_confidence: float = 0.45,
    max_lines: int | None = None,
) -> list[dict[str, Any]] | None:
    """利用黑底水平切行 + RapidOCR text_rec 批量直认跳过 Det CNN，遇到粘连/异常自动返回 None 回退 Det。"""
    text_rec = getattr(engine, "text_rec", None)
    if not callable(text_rec):
        return None
    rec_input_cls = _get_text_rec_input_cls()
    if rec_input_cls is None:
        return None

    bands, fallback_needed = _segment_body_text_lines(
        body_bgr,
        frame_height=frame_height,
        divider_y=divider_y,
    )
    if fallback_needed:
        return None
    if not bands:
        return []
    if max_lines is not None and int(max_lines) > 0:
        bands = bands[: int(max_lines)]

    healed_body, has_minimap_lines = _heal_thin_minimap_lines_for_ocr(body_bgr, frame_height=frame_height)
    rec_source_bgr = healed_body if has_minimap_lines else body_bgr
    crops = [_prepare_line_crop_for_rec(rec_source_bgr, band, frame_height=frame_height) for band in bands]
    try:
        rec_out = text_rec(rec_input_cls(crops))
    except Exception:
        return None

    txts = getattr(rec_out, "txts", None)
    scores = getattr(rec_out, "scores", None)
    if txts is None or len(txts) != len(bands):
        return None
    score_list = list(scores) if scores is not None and len(scores) == len(bands) else [1.0] * len(bands)

    src_bgr = color_source_bgr if color_source_bgr is not None else body_bgr
    body_masks = _compute_body_color_masks(body_bgr, ref_height=frame_height)
    key_text = body_masks["body_text_union"].copy()
    if divider_y is not None and 0 <= divider_y < body_bgr.shape[0]:
        key_text[max(0, divider_y - 2) : min(body_bgr.shape[0], divider_y + 3), :] = False

    lines: list[dict[str, Any]] = []
    local_retry_count = 0
    for band, raw_txt, raw_score in zip(bands, txts, score_list):
        x1, y1, x2, y2 = band["x1"], band["y1"], band["x2"], band["y2"]
        cleaned = re.sub(r"\s+", " ", str(raw_txt or "")).strip()
        try:
            conf = float(raw_score)
        except Exception:
            conf = 0.0
        if not cleaned or not math.isfinite(conf) or conf < min_confidence:
            bh_cur, bw_cur = body_bgr.shape[:2]
            is_tiny_corner_noise = (
                (y2 - y1) <= max(12, int(round(frame_height * 0.011)))
                and y2 >= bh_cur - max(5, int(round(frame_height * 0.005)))
                and (x1 > bw_cur * 0.60 or x2 < bw_cur * 0.40)
            )
            if is_tiny_corner_noise:
                continue
            is_thin_non_chroma_rule = False
            if (
                (y2 - y1) <= max(8, int(round(frame_height * 0.008)))
                and int(np.count_nonzero((body_masks["blue_text"] | body_masks["red_text"])[y1:y2, x1:x2])) < 8
            ):
                min_rule_run = max(40, int(round(bw_cur * 0.25)))
                rule_fg_band = (
                    (body_masks["body_text_union"][y1:y2, :] & (~body_masks["white_text"][y1:y2, :]))
                    | ((body_masks["max_ch"][y1:y2, :] >= 88) & (~body_masks["health_bar_pix"][y1:y2, :]))
                )
                for r_off in range(rule_fg_band.shape[0]):
                    r_px = int(np.count_nonzero(rule_fg_band[r_off]))
                    if r_px < min_rule_run:
                        continue
                    max_r = _row_max_true_run(rule_fg_band[r_off])
                    if max_r >= min_rule_run and (max_r / float(r_px)) >= 0.80:
                        is_thin_non_chroma_rule = True
                        break
            if is_thin_non_chroma_rule:
                continue
            band_key_px = int(np.count_nonzero(key_text[y1:y2, x1:x2]))
            band_h = y2 - y1
            if (
                band_key_px >= 14
                and local_retry_count < 2
                and band_h >= max(8, int(round(frame_height * 0.008)))
            ):
                local_retry_count += 1
                try:
                    retry_crop = _prepare_line_crop_for_rec(
                        rec_source_bgr, band, frame_height=frame_height, contrast_boost=True
                    )
                    retry_out = text_rec(rec_input_cls([retry_crop]))
                    r_txts = getattr(retry_out, "txts", None) or ()
                    r_scores = getattr(retry_out, "scores", None) or ()
                    if r_txts:
                        r_clean = re.sub(r"\s+", " ", str(r_txts[0] or "")).strip()
                        r_conf = float(r_scores[0]) if r_scores else 0.0
                        if r_clean and math.isfinite(r_conf) and r_conf >= max(min_confidence, 0.58):
                            cleaned = r_clean
                            conf = r_conf
                except Exception:
                    pass
            if not cleaned or not math.isfinite(conf) or conf < min_confidence:
                # 严禁跳过含真实文字像素（>=14px，含白字短行如“已腐化”/“+1”）的低置信行：一律回退完整 Det！
                if band_key_px >= 14:
                    return None
                continue
        color = _classify_line_color(src_bgr[y1:y2, x1:x2])
        lines.append(
            {
                "text": cleaned,
                "confidence": round(max(0.0, min(1.0, conf)), 4),
                "color": color,
                "region": {"x": x1, "y": y1, "width": x2 - x1, "height": y2 - y1},
            }
        )

    if not lines and int(np.count_nonzero(key_text)) >= 45:
        return None
    return lines


def _ocr_body_lines_adaptive(
    engine: Any,
    body_bgr: np.ndarray,
    *,
    frame_height: int,
    divider_y: int | None = None,
    color_source_bgr: np.ndarray | None = None,
    min_confidence: float = 0.45,
) -> tuple[list[dict[str, Any]], bool]:
    """优先使用水平切行批量 text_rec，失败或自定义 mock 引擎时无缝回退完整 Det+Rec。"""
    fast_lines = _fast_ocr_body_lines(
        engine,
        body_bgr,
        frame_height=frame_height,
        divider_y=divider_y,
        color_source_bgr=color_source_bgr,
        min_confidence=min_confidence,
    )
    if fast_lines is not None:
        return fast_lines, True
    return (
        _ocr_region_lines(
            engine,
            body_bgr,
            frame_height=frame_height,
            min_confidence=min_confidence,
        ),
        False,
    )


def _count_red_status_line_bands(body_bgr: np.ndarray, frame_height: int) -> int:
    """轻量统计正文区内鲜红状态文字行数（未鉴定=1行，未鉴定+已腐化=2行）。"""
    if body_bgr is None or body_bgr.size == 0:
        return 0
    b = body_bgr[:, :, 0].astype(np.int16)
    g = body_bgr[:, :, 1].astype(np.int16)
    r = body_bgr[:, :, 2].astype(np.int16)
    red_mask = (r >= 120) & ((r - g) >= 45) & ((r - b) >= 45)
    row_counts = np.count_nonzero(red_mask, axis=1)
    active = np.flatnonzero(row_counts >= max(2, int(round(frame_height * 0.0018))))
    if active.size == 0:
        return 0
    gap_tol = max(2, int(round(frame_height * 0.003)))
    bands = 1
    prev = int(active[0])
    for idx in active[1:]:
        cur = int(idx)
        if cur - prev > gap_tol + 1:
            bands += 1
        prev = cur
    return bands


def _find_body_divider_y(body_bgr: np.ndarray) -> int | None:
    """检测正文盒内部守卫提示与正式词缀之间的金色/银色细横分隔线（兼容 1080p/2K/4K 分隔线厚度）。"""
    bh, bw = body_bgr.shape[:2]
    if bh < 24 or bw < 80:
        return None
    hsv = cv2.cvtColor(body_bgr, cv2.COLOR_BGR2HSV)
    bright_line = (hsv[:, :, 2] >= 48) & (hsv[:, :, 2] <= 210)
    b = body_bgr[:, :, 0].astype(np.int16)
    r = body_bgr[:, :, 2].astype(np.int16)
    not_blue = (b - r) < 25
    mask = np.uint8(bright_line & not_blue)
    row_cov = mask.mean(axis=1)
    min_solid_run = max(44, int(round(bw * 0.28)))

    def _is_divider_row(row_idx: int) -> bool:
        cov = float(row_cov[row_idx])
        if cov >= 0.45:
            return True
        if cov < 0.28:
            return False
        row_bool = mask[row_idx] > 0
        row_px = int(np.count_nonzero(row_bool))
        if row_px < min_solid_run:
            return False
        padded = np.concatenate(([False], row_bool, [False]))
        diffs = np.diff(padded.astype(np.int8))
        starts = np.flatnonzero(diffs == 1)
        ends = np.flatnonzero(diffs == -1)
        if starts.size == 0:
            return False
        lens = ends - starts
        best_i = int(np.argmax(lens))
        best_len = int(lens[best_i])
        if best_len < min_solid_run or (best_len / float(row_px)) < 0.85:
            return False
        run_cx = (float(starts[best_i]) + float(ends[best_i])) * 0.5
        return bw * 0.25 <= run_cx <= bw * 0.75

    y = max(10, int(bh * 0.10))
    y_end = min(bh - 10, int(bh * 0.72))
    max_thick = max(6, int(round(bh * 0.03)))
    while y < y_end:
        if _is_divider_row(y):
            band_end = y
            while band_end + 1 < y_end and (row_cov[band_end + 1] >= 0.38 or _is_divider_row(band_end + 1)):
                band_end += 1
            band_thick = band_end - y + 1
            if band_thick <= max_thick:
                gap = max(1, band_thick // 2)
                win = max(3, band_thick + 2)
                above_s = max(0, y - gap - win)
                above_e = max(above_s + 1, y - gap)
                below_s = min(bh - 1, band_end + 1 + gap)
                below_e = min(bh, below_s + win)
                above = float(row_cov[above_s:above_e].mean())
                below = float(row_cov[below_s:below_e].mean())
                if above < 0.25 and below < 0.25:
                    return int((y + band_end) // 2)
            y = band_end + 1
        else:
            y += 1
    return None


def _is_rollable_guard_affix(text: str) -> bool:
    compact = re.sub(r"\s+", " ", str(text or "")).strip()
    if not compact:
        return False
    simplified = to_simplified_chinese(compact)
    for pat in _ROLLABLE_GUARD_AFFIX_RES:
        if pat.search(simplified):
            return True
    return False


def _is_guard_line(text: str, *, color: str = "unknown") -> bool:
    compact = re.sub(r"\s+", " ", str(text or "")).strip()
    if not compact:
        return False
    if _is_rollable_guard_affix(compact):
        return False
    no_space = compact.replace(" ", "")
    for pat in _GUARD_LINE_RES:
        if pat.search(compact) or pat.search(no_space):
            return True
    # 通用 "Guarded by ..." / "被...守护" 仅在非蓝字（固有白/灰提示）时判为守卫行
    if color != "blue":
        for pat in _GENERIC_GUARD_PREFIX_RES:
            if pat.search(compact) or pat.search(no_space):
                return True
    return False


def classify_body_lines(
    body_ocr: list[dict[str, Any]],
    *,
    divider_y: int | None = None,
    icon_keys: set[str] | None = None,
) -> dict[str, Any]:
    """对正文 OCR 行进行多语言（简/繁/英）分类：状态行、固有守卫行与正式词缀行（同步保留词缀行坐标）。"""
    guard_lines: list[str] = []
    status_lines: list[str] = []
    affix_lines: list[str] = []
    affix_line_items: list[dict[str, Any]] = []
    unidentified = "wisdom" in (icon_keys or set())
    corrupted = False

    def _copy_region(raw_region: Any) -> dict[str, int] | None:
        if not isinstance(raw_region, dict):
            return None
        try:
            rx = int(raw_region["x"])
            ry = int(raw_region["y"])
            rw = int(raw_region["width"])
            rh = int(raw_region["height"])
        except (KeyError, TypeError, ValueError):
            return None
        if rw <= 0 or rh <= 0:
            return None
        return {"x": rx, "y": ry, "width": rw, "height": rh}

    # 预扫描固有守卫行最上沿：PoE1 中「由神圣动物守卫 / 被 X 群怪物守护」永远位于所有词缀正文的最上方；
    # 若因双行标题栏贴边/强光透底导致第 2 行标题（如「野性根须」）误落入正文顶边，它必然位于守卫行上方，严禁混入 affixLines！
    guard_top_y: float | None = None
    has_blue_affix_below = False
    for line in body_ocr or []:
        t_pre = str(line.get("text") or "").strip()
        if not t_pre:
            continue
        c_pre = str(line.get("color") or "unknown")
        reg_pre = line.get("region") or {}
        if _is_guard_line(t_pre, color=c_pre):
            gy = float(reg_pre.get("y", 0))
            if guard_top_y is None or gy < guard_top_y:
                guard_top_y = gy
        elif c_pre == "blue":
            has_blue_affix_below = True

    for idx_line, line in enumerate(body_ocr or []):
        text = str(line.get("text") or "").strip()
        if not text:
            continue
        color = str(line.get("color") or "unknown")
        folded = re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).casefold()
        folded_simp = to_simplified_chinese(folded)

        if any(pat in folded or pat in folded_simp for pat in _UNIDENTIFIED_PATTERNS):
            unidentified = True
            status_lines.append(text)
            continue
        if any(pat in folded or pat in folded_simp for pat in _CORRUPTED_PATTERNS):
            corrupted = True
            status_lines.append(text)
            continue

        region = line.get("region") or {}
        line_y = float(region.get("y", 0))
        line_cy = line_y + float(region.get("height", 0)) / 2.0
        above_divider = divider_y is not None and line_cy < divider_y
        above_guard = guard_top_y is not None and line_cy < guard_top_y

        # 保险箱可洗的蓝字守卫词缀（如 Guarded by 1 Rogue Exiles / 被 3 个稀有怪物守护）保留进 affix_lines
        if _is_rollable_guard_affix(text) and not (above_divider and color != "blue"):
            affix_lines.append(text)
            affix_line_items.append({"text": text, "region": _copy_region(region)})
            continue
        if above_guard:
            # 位于固有守卫行上方的双行标题第 2 行残留（如「野性根须」）绝不计入词缀正文
            continue
        if above_divider or _is_guard_line(text, color=color):
            guard_lines.append(text)
            continue
        # 无守卫行时的双行稀有标题第 2 行残留兜底：紧贴正文最顶部、亮黄金色、短文本且无任何数字/词缀特征
        if (
            idx_line == 0
            and color == "gold"
            and line_y <= 8.0
            and len(folded) <= 10
            and has_blue_affix_below
            and not re.search(r"[\d%％+]", text)
            and not _line_contains_catalog_pattern(text)
            and not _line_matches_any_catalog_fuzzy(text)
        ):
            continue
        if color == "red" and len(folded) <= 16:
            has_affix_signal = (
                bool(re.search(r"[\d%％+]", text))
                or bool(extract_numbers(text))
                or _line_contains_catalog_pattern(text)
                or _line_matches_any_catalog_fuzzy(text)
            )
            if not has_affix_signal:
                status_lines.append(text)
                continue
        # 过滤水平分隔线/底边框被 PP-OCRv6 误识为纯日文假名或纯符号横杠的伪行（如「ニーース」「こーッッススーーーーニーア」）
        if not _CJK_CHAR_RE.search(text) and not _ASCII_LETTER_RE.search(text) and not re.search(r"\d", text):
            continue
        affix_lines.append(text)
        affix_line_items.append({"text": text, "region": _copy_region(region)})

    return {
        "guardLines": guard_lines,
        "statusLines": status_lines,
        "affixLines": affix_lines,
        "affixLineItems": affix_line_items,
        "unidentified": unidentified,
        "corrupted": corrupted,
    }


def _has_red_status_pixels(body_bgr: np.ndarray) -> bool:
    if body_bgr is None or body_bgr.size == 0:
        return False
    b = body_bgr[:, :, 0].astype(np.int16)
    g = body_bgr[:, :, 1].astype(np.int16)
    r = body_bgr[:, :, 2].astype(np.int16)
    red_pixels = np.count_nonzero(
        (r >= 115) & ((r - g) >= 45) & ((r - b) >= 45) & ((g - b) <= 30) & ((g * 100) <= (r * 58))
    )
    return int(red_pixels) >= max(16, int(body_bgr.shape[0] * body_bgr.shape[1] * 0.0012))


def _detect_healthbar_intrusion(
    body_bgr: np.ndarray,
    *,
    frame_height: int | None = None,
) -> tuple[bool, np.ndarray, int]:
    """检测正文区域是否存在召唤物绿色血条（及紧邻护盾条）或敌方实心红血条入侵。"""
    if body_bgr is None or body_bgr.size == 0:
        return False, np.zeros((0, 0), dtype=bool), 0
    masks = _compute_body_color_masks(body_bgr, ref_height=frame_height)
    green_bar = masks["green_bar"]
    red_bar = masks["solid_red_bar"]
    bar_mask = masks["health_bar_pix"]
    # 剥离正文盒最底边 4px 卡片下框外沿偶发漏入的绿色地面/光环像素，避免误触发整卡去血条与 Det 回退
    bh = body_bgr.shape[0]
    if bh >= 36:
        edge_bot = 4
        inner_green_px = int(np.count_nonzero(green_bar[:-edge_bot, :]))
        inner_red_px = int(np.count_nonzero(red_bar[:-edge_bot, :]))
    else:
        inner_green_px = int(np.count_nonzero(green_bar))
        inner_red_px = int(np.count_nonzero(red_bar))
    has_intrusion = inner_green_px >= 18 or inner_red_px >= 40
    return has_intrusion, bar_mask, int(np.count_nonzero(masks["body_text_union"]))


def _has_occlusion_dual_read_conflict(
    raw_lines: list[dict[str, Any]],
    clean_lines: list[dict[str, Any]],
) -> bool:
    """检测疑似血条遮挡下原图与去血条图双读是否存在关键状态、完整词缀或数值冲突（空读 vs 非空与同数量不同数值均须拦）。"""
    raw_list = list(raw_lines or [])
    clean_list = list(clean_lines or [])
    if not raw_list and not clean_list:
        return False
    raw_cls = classify_body_lines(raw_list)
    clean_cls = classify_body_lines(clean_list)
    # 1. 关键状态（已腐化 / 未鉴定）双读不一致（含一方为空读）直接判定冲突
    if bool(raw_cls.get("corrupted")) != bool(clean_cls.get("corrupted")):
        return True
    if bool(raw_cls.get("unidentified")) != bool(clean_cls.get("unidentified")):
        return True

    raw_affixes = [str(s).strip() for s in (raw_cls.get("affixLines") or []) if len(str(s).strip()) >= 2]
    clean_affixes = [str(s).strip() for s in (clean_cls.get("affixLines") or []) if len(str(s).strip()) >= 2]
    # 2. 原图读出词缀而去血条图为空，或去血条后丢失原图完整词缀行 -> 冲突
    if raw_affixes and not clean_affixes:
        return True
    if len(raw_affixes) > len(clean_affixes):
        return True

    # 3. 逐行比对数值与词缀内容（同行数不同数值如 80% vs 30%，或语义显著冲突 -> 冲突停机）
    def _norm_stem(txt: str) -> str:
        return _VARIABLE_NUMBER_RANGE_RE.sub("#", normalize_match_text(txt))

    if raw_affixes and clean_affixes:
        if len(raw_affixes) == len(clean_affixes):
            for rl, cl in zip(raw_affixes, clean_affixes):
                rn = extract_numbers(rl)
                cn = extract_numbers(cl)
                if rn and cn and rn != cn:
                    return True
                rs = _norm_stem(rl)
                cs = _norm_stem(cl)
                if rs and cs and rs != cs and rs not in cs and cs not in rs:
                    # 仅当两行非互相子串且编辑差异明显时判冲突（允许去血条补全被遮断的字符）
                    common_chars = sum(1 for ch in set(rs) if ch in cs)
                    if common_chars / float(max(1, min(len(set(rs)), len(set(cs))))) < 0.72:
                        return True
        else:
            # clean 恢复出更多行时，检查原图每行对应数值是否与 clean 匹配行冲突
            for rl in raw_affixes:
                rn = extract_numbers(rl)
                rs = _norm_stem(rl)
                if not rn or not rs:
                    continue
                same_stem_matches = [cl for cl in clean_affixes if _norm_stem(cl) == rs]
                if same_stem_matches and not any(extract_numbers(cl) == rn for cl in same_stem_matches):
                    return True
    return False


def _build_healthbar_suppressed_body(body_bgr: np.ndarray, bar_mask: np.ndarray) -> np.ndarray:
    """将正文区内的血条像素及紧邻偏绿/红杂边压暗为 PoE 深黑底色，完整保护蓝紫与各类特殊颜色词缀笔画。"""
    masks = _compute_body_color_masks(body_bgr)
    b = masks["b"]
    g = masks["g"]
    r = masks["r"]
    blue_text = masks["blue_text"]
    protected_special = (
        (~bar_mask)
        & masks["body_text_union"]
        & (
            blue_text
            | (cv2.subtract(g, r) <= 8)
            | masks["purple_text"]
            | masks["cyan_text"]
            | masks["white_text"]
        )
    )
    k3 = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    near_bar = cv2.dilate(np.uint8(bar_mask) * 255, k3) > 0
    # 仅扩展到紧邻血条的偏绿/红杂边，绝不吞噬紧挨血条的蓝紫或暗金/橙/紫/青/白词缀笔画
    fringe = (
        near_bar
        & (~protected_special)
        & ((cv2.subtract(g, b) >= 4) | ((cv2.subtract(r, g) >= 35) & (cv2.subtract(r, b) >= 35)))
    )
    suppress = (bar_mask & (~blue_text)) | (fringe & (~protected_special))
    cleaned = body_bgr.copy()
    cleaned[suppress] = (8, 8, 8)
    return cleaned


def _score_ocr_line_quality(line: dict[str, Any]) -> float:
    text = str(line.get("text") or "").strip()
    if not text:
        return -1.0
    conf = float(line.get("confidence") or 0.0)
    cjk_cnt = len(_CJK_CHAR_RE.findall(text))
    digit_cnt = sum(1 for ch in text if ch.isdigit())
    latin_cnt = len(_ASCII_LETTER_RE.findall(text))
    base = cjk_cnt * 1.6 + digit_cnt * 1.4 + latin_cnt * 0.8 + conf * 6.0

    # 精确命中词库完整模板或守卫/状态行给予高权重，优先选出补全了缺字的版本
    if _is_guard_line(text, color=str(line.get("color") or "unknown")):
        return base + 25.0
    folded = re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).casefold()
    folded_simp = to_simplified_chinese(folded)
    if any(pat in folded or pat in folded_simp for pat in _UNIDENTIFIED_PATTERNS) or any(
        pat in folded or pat in folded_simp for pat in _CORRUPTED_PATTERNS
    ):
        return base + 25.0

    runtime = _load_catalog_runtime()
    norm_line = _normalize_line_for_template(text)
    for rec in runtime["records"]:
        if rec["has_value"]:
            if any(item["regex"].search(norm_line) for item in rec["compiled_regexes"]):
                return base + 55.0
        else:
            if any(item["regex"].search(norm_line) for item in rec["exact_pattern_regexes"]):
                return base + 55.0

    line_cjk = _extract_cjk_only(text)
    line_words = _extract_en_words(text)
    best_fuzzy = 0.0
    for rec in runtime["records"]:
        if line_cjk:
            sc = _score_chinese_catalog_record(rec, line_cjk, allow_wrapped_half=True)
            if sc is not None and sc["score"] > best_fuzzy:
                best_fuzzy = sc["score"]
        if line_words:
            se = _score_english_catalog_record(rec, line_words)
            if se is not None and se["score"] > best_fuzzy:
                best_fuzzy = se["score"]
    if best_fuzzy > 0.0:
        return base + 18.0 + best_fuzzy * 12.0
    return base


def _merge_ocr_lines(
    raw_lines: list[dict[str, Any]],
    clean_lines: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """按纵向位置对齐原图 OCR 行与去血条掩膜 OCR 行，逐行择优合并并补回漏检行。"""
    if not clean_lines:
        return raw_lines
    if not raw_lines:
        return clean_lines

    used_clean: set[int] = set()
    merged: list[dict[str, Any]] = []

    for r_line in raw_lines:
        rr = r_line.get("region") or {}
        r_cy = float(rr.get("y", 0)) + float(rr.get("height", 0)) / 2.0
        r_h = max(8.0, float(rr.get("height", 16)))

        best_idx = -1
        best_dist = 1e9
        for idx, c_line in enumerate(clean_lines):
            if idx in used_clean:
                continue
            cr = c_line.get("region") or {}
            c_cy = float(cr.get("y", 0)) + float(cr.get("height", 0)) / 2.0
            c_h = max(8.0, float(cr.get("height", 16)))
            dist = abs(r_cy - c_cy)
            if dist <= max(r_h, c_h) * 0.55 and dist < best_dist:
                best_dist = dist
                best_idx = idx

        if best_idx >= 0:
            used_clean.add(best_idx)
            c_line = clean_lines[best_idx]
            if _score_ocr_line_quality(c_line) > _score_ocr_line_quality(r_line) + 0.5:
                merged.append(c_line)
            else:
                merged.append(r_line)
        else:
            merged.append(r_line)

    for idx, c_line in enumerate(clean_lines):
        if idx not in used_clean:
            merged.append(c_line)

    merged.sort(key=lambda item: float((item.get("region") or {}).get("y", 0)))
    return merged


_RARE_STRONG_CURRENCIES = frozenset({"chaos", "exalted"})
_MAGIC_STRONG_CURRENCIES = frozenset({"alteration", "augmentation", "regal"})
_NORMAL_STRONG_CURRENCIES = frozenset({"alchemy", "transmutation", "chance", "orb-of-chance"})


def resolve_rarity_with_currency_evidence(
    visual_rarity: str,
    rarity_scores: dict[str, float] | None,
    icon_keys: set[str] | list[str] | tuple[str, ...],
    *,
    unidentified: bool = False,
    corrupted: bool = False,
) -> str:
    """用 PoE1 游戏规则级通货栏强证据裁决最终稀有度（零误判兜底）。

    PoE1 地图交互卡片下方的快捷通货栏由游戏引擎严格按真实稀有度生成：
    - 检出 chaos / exalted -> 强制 rare（绝不可能为 unique / magic / normal）
    - 检出 alteration / augmentation / regal -> 强制 magic
    - 检出 alchemy / transmutation / chance(orb-of-chance) -> 强制 normal
    - 仅检出 scouring -> 传奇与白色不可重铸，仅可能为 rare 或 magic（绝不判 unique）
    - 未检出任何上述洗词通货（空栏或仅有 wisdom / vaal）-> 完全按校准后的标题颜色决定
    """
    rarity = str(visual_rarity or "normal").strip().lower() or "normal"
    if unidentified or corrupted:
        return rarity

    keys = {str(key or "").strip().lower() for key in (icon_keys or ())}
    keys.discard("")

    if keys & _RARE_STRONG_CURRENCIES:
        return "rare"
    if keys & _MAGIC_STRONG_CURRENCIES:
        return "magic"
    if keys & _NORMAL_STRONG_CURRENCIES:
        return "normal"
    if "scouring" in keys:
        if rarity == "magic":
            return "magic"
        if rarity in ("rare", "unique"):
            return "rare"
        scores = rarity_scores or {}
        magic_score = float(scores.get("magic") or 0.0)
        warm_score = float(scores.get("rare") or 0.0) + float(scores.get("unique") or 0.0)
        return "magic" if magic_score > warm_score and magic_score > 0.0 else "rare"
    return rarity


def _recheck_bar_damaged_lines(
    engine: Any,
    raw_body_bgr: np.ndarray,
    bar_mask: np.ndarray,
    clean_lines: list[dict[str, Any]],
    *,
    frame_height: int,
) -> list[dict[str, Any]]:
    """复核去血条后受损单行，并补认被血条整行吞没导致 clean_lines 纵向空白的条带。"""
    if raw_body_bgr is None or raw_body_bgr.size == 0 or bar_mask.size == 0:
        return clean_lines
    bh, bw = raw_body_bgr.shape[:2]
    text_rec = getattr(engine, "text_rec", None)
    rec_input_cls = _get_text_rec_input_cls() if callable(text_rec) else None

    updated = list(clean_lines)

    # 1. 复核已有 clean_lines 中与血条重叠且识别质量偏低的单行
    damaged: list[tuple[int, dict[str, Any], int, int, int, int]] = []
    for idx, line in enumerate(clean_lines):
        reg = line.get("region") or {}
        x1 = max(0, int(reg.get("x", 0)))
        y1 = max(0, int(reg.get("y", 0)))
        x2 = min(bw, x1 + max(1, int(reg.get("width", 1))))
        y2 = min(bh, y1 + max(1, int(reg.get("height", 1))))
        if y2 <= y1 or x2 <= x1:
            continue
        if not bool(np.any(bar_mask[y1:y2, x1:x2])):
            continue
        conf = float(line.get("confidence") or 0.0)
        quality = _score_ocr_line_quality(line)
        if conf >= 0.80 or (conf >= 0.68 and quality >= 45.0):
            continue
        damaged.append((idx, line, x1, y1, x2, y2))

    if damaged:
        if callable(text_rec) and rec_input_cls is not None:
            crops = [
                _prepare_line_crop_for_rec(
                    raw_body_bgr,
                    {"x1": x1, "y1": y1, "x2": x2, "y2": y2},
                    frame_height=frame_height,
                )
                for _idx, _line, x1, y1, x2, y2 in damaged
            ]
            try:
                rec_out = text_rec(rec_input_cls(crops))
                txts = getattr(rec_out, "txts", None) or ()
                scores = getattr(rec_out, "scores", None) or ()
                if len(txts) == len(damaged):
                    score_list = list(scores) if len(scores) == len(damaged) else [0.0] * len(damaged)
                    for (idx, line, x1, y1, x2, y2), raw_txt, raw_sc in zip(damaged, txts, score_list):
                        cleaned_txt = re.sub(r"\s+", " ", str(raw_txt or "")).strip()
                        sc = float(raw_sc) if raw_sc is not None else 0.0
                        if cleaned_txt and math.isfinite(sc) and sc >= 0.45:
                            candidate_line = {
                                "text": cleaned_txt,
                                "confidence": round(max(0.0, min(1.0, sc)), 4),
                                "color": line.get("color") or _classify_line_color(raw_body_bgr[y1:y2, x1:x2]),
                                "region": dict(line.get("region") or {}),
                            }
                            if _score_ocr_line_quality(candidate_line) > _score_ocr_line_quality(line) + 0.5:
                                updated[idx] = candidate_line
            except Exception:
                pass
        else:
            for idx, line, x1, y1, x2, y2 in damaged:
                pad_y = max(4, int(round(frame_height * 0.004)))
                sy1 = max(0, y1 - pad_y)
                sy2 = min(bh, y2 + pad_y)
                strip_lines = _ocr_region_lines(engine, raw_body_bgr[sy1:sy2, :], frame_height=frame_height)
                if not strip_lines:
                    continue
                best_strip = max(strip_lines, key=_score_ocr_line_quality)
                best_strip_reg = best_strip.get("region") or {}
                candidate_line = {
                    **best_strip,
                    "region": {
                        "x": int(best_strip_reg.get("x", x1)),
                        "y": sy1 + int(best_strip_reg.get("y", 0)),
                        "width": int(best_strip_reg.get("width", x2 - x1)),
                        "height": int(best_strip_reg.get("height", y2 - y1)),
                    },
                }
                if _score_ocr_line_quality(candidate_line) > _score_ocr_line_quality(line) + 0.5:
                    updated[idx] = candidate_line

    # 2. 检测 bar_mask 中有明显血条覆盖（行内像素 >= 14 的连续行带）但 clean_lines 纵向完全空白的条带并补认
    bar_row_counts = np.count_nonzero(bar_mask, axis=1)
    bar_rows = np.flatnonzero(bar_row_counts >= 14)
    if bar_rows.size > 0:
        band_gap = max(3, int(round(frame_height * 0.004)))
        bar_bands: list[tuple[int, int]] = []
        b_start = int(bar_rows[0])
        b_prev = b_start
        for row_idx in bar_rows[1:]:
            cur = int(row_idx)
            if cur - b_prev <= band_gap + 1:
                b_prev = cur
            else:
                bar_bands.append((b_start, b_prev + 1))
                b_start = cur
                b_prev = cur
        bar_bands.append((b_start, b_prev + 1))

        overlap_tol = max(4, int(round(frame_height * 0.005)))
        strip_pad_y = max(8, int(round(frame_height * 0.010)))
        recovered_lines: list[dict[str, Any]] = []

        def _overlaps_existing(y_lo: int, y_hi: int, existing_list: list[dict[str, Any]]) -> bool:
            for item in existing_list:
                reg = item.get("region") or {}
                ly1 = int(reg.get("y", 0))
                ly2 = ly1 + max(1, int(reg.get("height", 1)))
                if not (ly2 + overlap_tol < y_lo or ly1 - overlap_tol > y_hi):
                    return True
            return False

        for by1, by2 in bar_bands:
            if _overlaps_existing(by1, by2, updated):
                continue
            sy1 = max(0, by1 - strip_pad_y)
            sy2 = min(bh, by2 + strip_pad_y)
            if sy2 - sy1 < 8:
                continue
            strip_bgr = raw_body_bgr[sy1:sy2, :]
            strip_lines = _ocr_region_lines(engine, strip_bgr, frame_height=frame_height)
            if not strip_lines and callable(text_rec) and rec_input_cls is not None:
                try:
                    crop = _prepare_line_crop_for_rec(
                        raw_body_bgr,
                        {"x1": 0, "y1": sy1, "x2": bw, "y2": sy2},
                        frame_height=frame_height,
                    )
                    rec_out = text_rec(rec_input_cls([crop]))
                    txts = getattr(rec_out, "txts", None) or ()
                    scores = getattr(rec_out, "scores", None) or ()
                    if txts:
                        cleaned_txt = re.sub(r"\s+", " ", str(txts[0] or "")).strip()
                        sc = float(scores[0]) if scores else 0.0
                        if cleaned_txt and math.isfinite(sc) and sc >= 0.45:
                            strip_lines = [
                                {
                                    "text": cleaned_txt,
                                    "confidence": round(max(0.0, min(1.0, sc)), 4),
                                    "color": _classify_line_color(strip_bgr),
                                    "region": {"x": 0, "y": 0, "width": bw, "height": sy2 - sy1},
                                }
                            ]
                except Exception:
                    pass
            for s_line in strip_lines:
                s_reg = s_line.get("region") or {}
                abs_y = sy1 + int(s_reg.get("y", 0))
                abs_h = max(1, int(s_reg.get("height", by2 - by1)))
                if _overlaps_existing(abs_y, abs_y + abs_h, updated) or _overlaps_existing(abs_y, abs_y + abs_h, recovered_lines):
                    continue
                recovered_lines.append(
                    {
                        **s_line,
                        "region": {
                            "x": int(s_reg.get("x", 0)),
                            "y": abs_y,
                            "width": max(1, int(s_reg.get("width", bw))),
                            "height": abs_h,
                        },
                    }
                )

        if recovered_lines:
            updated.extend(recovered_lines)
            updated.sort(key=lambda item: float((item.get("region") or {}).get("y", 0)))

    return updated


def quick_ocr_known_body(
    body_bgr: np.ndarray,
    *,
    frame_height: int,
    engine: Any = None,
) -> list[str] | None:
    """对已知卡片正文 ROI 执行极速水平切行 text_rec 探针（不跑 Det 与通货扫描），用于重绘探针兜底防超时空等。"""
    if body_bgr is None or body_bgr.size == 0:
        return None
    orig_bh, orig_bw = body_bgr.shape[:2]
    if orig_bh < 16 or orig_bw < 32:
        return None
    work_body = body_bgr
    work_frame_h = int(frame_height)
    if frame_height > 1260 and orig_bh >= 24 and orig_bw >= 48:
        cand_scale = 1150.0 / float(frame_height)
        sw = max(24, int(round(orig_bw * cand_scale)))
        sh = max(12, int(round(orig_bh * cand_scale)))
        if sw < orig_bw and sh < orig_bh:
            work_body = cv2.resize(body_bgr, (sw, sh), interpolation=cv2.INTER_AREA)
            work_frame_h = max(1, int(round(frame_height * cand_scale)))
    ocr_engine = engine if engine is not None else get_ocr_engine()
    divider_y = _find_body_divider_y(work_body)
    fast_lines = _fast_ocr_body_lines(
        ocr_engine,
        work_body,
        frame_height=work_frame_h,
        divider_y=divider_y,
        color_source_bgr=work_body,
    )
    if fast_lines is None:
        return None
    classified = classify_body_lines(fast_lines, divider_y=divider_y)
    return list(classified.get("affixLines") or [])


def analyze_mechanic_frame(
    image_bgr: np.ndarray,
    *,
    anchor: tuple[float, float] | None = None,
    engine: Any = None,
    asset_dir_str: str | None = None,
    include_title_ocr: bool = True,
    fast_skip_body_ocr: bool = False,
    skip_currency_scan: bool = False,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
    hint_icon_size: int | None = None,
    prelocated_card: dict[str, Any] | None = None,
    preverified_currencies: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """端到端分析单帧画面：卡片定位 + 稀有度 + 未鉴定/已腐化 + 通货图标 + 正文 OCR 分类（含前置单次去血条与快路径）。"""
    t0 = time.perf_counter()
    ox = int(roi_offset[0]) if roi_offset else 0
    oy = int(roi_offset[1]) if roi_offset else 0
    full_h = int(full_frame_size[1]) if full_frame_size is not None else image_bgr.shape[0]
    full_w = int(full_frame_size[0]) if full_frame_size is not None else image_bgr.shape[1]

    if isinstance(prelocated_card, dict) and prelocated_card.get("cardRegion") and prelocated_card.get("bodyRegion"):
        loc = {
            "cardRegion": dict(prelocated_card["cardRegion"]),
            "titleRegion": dict(prelocated_card["titleRegion"]),
            "bodyRegion": dict(prelocated_card["bodyRegion"]),
            "trayRegion": dict(prelocated_card["trayRegion"]),
            "rarity": prelocated_card.get("rarity", "normal"),
            "rarityScores": dict(prelocated_card.get("rarityScores") or {}),
            "score": float(prelocated_card.get("score") or 12.0),
        }
    else:
        loc = locate_mechanic_card(
            image_bgr,
            anchor=anchor,
            roi_offset=(ox, oy),
            full_frame_size=full_frame_size,
        )
    locate_ms = (time.perf_counter() - t0) * 1000.0
    if loc is None:
        return {
            "found": False,
            "metrics": {"locateMs": round(locate_ms, 2), "ocrMs": 0.0, "iconsMs": 0.0, "totalMs": round(locate_ms, 2)},
        }

    tr = loc["titleRegion"]
    br = loc["bodyRegion"]
    tray = loc["trayRegion"]

    # 局部 ROI 模式下将窗口坐标系还原为 image_bgr 内局部切片坐标
    tr_lx, tr_ly = max(0, tr["x"] - ox), max(0, tr["y"] - oy)
    br_lx, br_ly = max(0, br["x"] - ox), max(0, br["y"] - oy)
    tray_lx, tray_ly = max(0, tray["x"] - ox), max(0, tray["y"] - oy)

    title_bgr = image_bgr[tr_ly : tr_ly + tr["height"], tr_lx : tr_lx + tr["width"]]
    body_bgr = image_bgr[br_ly : br_ly + br["height"], br_lx : br_lx + br["width"]]
    tray_bgr = image_bgr[tray_ly : tray_ly + tray["height"], tray_lx : tray_lx + tray["width"]]

    t_icons = time.perf_counter()
    rarity_hint = str(loc.get("rarity") or "").lower()
    fx_prio_keys = (
        ("chaos",)
        if rarity_hint == "rare"
        else (("alchemy",) if rarity_hint == "normal" else ("wisdom", "alteration", "augmentation"))
    )
    use_preverified_icons = preverified_currencies is not None
    if skip_currency_scan or use_preverified_icons:
        raw_icons = []
    else:
        raw_icons = detect_currency_icons_in_tray(
            tray_bgr,
            frame_height=full_h,
            asset_dir_str=asset_dir_str,
            hint_icon_size=hint_icon_size,
            priority_keys=fx_prio_keys,
            fx_fallback=True,
        )
    tray_anchored_recovery = False
    # 结构化通货格向下纠偏：若常规 trayRegion 检出 0 枚通货（常见于战斗光效/亮背景把稀有卡正文在分隔线处腰斩，
    # 导致 trayRegion 落在词缀正文中间而非下方真实通货栏），按卡片左右边界对齐向下扫描真实通货格，
    # 找到真实通货格后自动把卡片底边顺延回真实通货格正上方，同时恢复完整正文供后续 OCR！
    if not skip_currency_scan and not use_preverified_icons and not raw_icons:
        cr_now = loc["cardRegion"]
        img_h_loc, img_w_loc = image_bgr.shape[:2]
        band_lx1 = max(0, tray_lx)
        band_lx2 = min(img_w_loc, tray_lx + tray["width"])
        band_ly1 = max(0, tray_ly)
        max_ext_bottom = min(img_h_loc, (cr_now["y"] - oy) + int(round(full_h * 0.34)))
        if band_lx2 - band_lx1 >= 40 and max_ext_bottom - band_ly1 > tray["height"] + 16:
            ext_tray_bgr = image_bgr[band_ly1:max_ext_bottom, band_lx1:band_lx2]
            ext_raw_icons = detect_currency_icons_in_tray(
                ext_tray_bgr,
                frame_height=full_h,
                asset_dir_str=asset_dir_str,
                hint_icon_size=hint_icon_size,
                fx_fallback=True,
            )
            if not ext_raw_icons and hint_icon_size is not None:
                ext_raw_icons = detect_currency_icons_in_tray(
                    ext_tray_bgr,
                    frame_height=full_h,
                    asset_dir_str=asset_dir_str,
                    hint_icon_size=None,
                    fx_fallback=True,
                )
            # 扩展下扫跨度可达 0.34H，严防 3D 玩法实体/地面暗影低置信伪匹配把点击拖偏误开玩法
            ext_raw_icons = [
                item
                for item in ext_raw_icons
                if float(item.get("confidence") or 0.0) >= 0.84
                and float(item.get("colorConfidence") or 0.0) >= 0.70
            ]
            if ext_raw_icons:
                min_icon_rel_y = min(int(item["region"]["y"]) for item in ext_raw_icons)
                max_icon_rel_bot = max(
                    int(item["region"]["y"]) + int(item["region"]["height"]) for item in ext_raw_icons
                )
                abs_min_icon_y = oy + band_ly1 + min_icon_rel_y
                abs_max_icon_bot = oy + band_ly1 + max_icon_rel_bot
                old_card_bot = cr_now["y"] + cr_now["height"]
                if abs_min_icon_y > old_card_bot + max(10, int(round(full_h * 0.014))):
                    tray_gap_est = max(6, int(round(full_h * 0.008)))
                    new_body_bot = min(oy + img_h_loc, max(old_card_bot, abs_min_icon_y - tray_gap_est))
                    br = {
                        "x": br["x"],
                        "y": br["y"],
                        "width": br["width"],
                        "height": max(br["height"], new_body_bot - br["y"]),
                    }
                    loc["bodyRegion"] = br
                    loc["cardRegion"] = {
                        "x": cr_now["x"],
                        "y": cr_now["y"],
                        "width": cr_now["width"],
                        "height": max(cr_now["height"], new_body_bot - cr_now["y"]),
                    }
                    new_tray_top = max(oy, abs_min_icon_y - max(10, int(round(full_h * 0.012))))
                    new_tray_bot = min(oy + img_h_loc, abs_max_icon_bot + max(16, int(round(full_h * 0.018))))
                    tray = {
                        "x": ox + band_lx1,
                        "y": new_tray_top,
                        "width": band_lx2 - band_lx1,
                        "height": max(20, new_tray_bot - new_tray_top),
                    }
                    loc["trayRegion"] = tray
                    tray_lx, tray_ly = max(0, tray["x"] - ox), max(0, tray["y"] - oy)
                    body_bgr = image_bgr[br_ly : br_ly + br["height"], br_lx : br_lx + br["width"]]
                    # 将扩展带内相对坐标换算回新 tray 相对坐标
                    dy_shift = (oy + band_ly1) - tray["y"]
                    raw_icons = [
                        {
                            **item,
                            "region": {
                                **item["region"],
                                "y": int(item["region"]["y"]) + dy_shift,
                            },
                        }
                        for item in ext_raw_icons
                    ]
                    tray_anchored_recovery = True

    icons: list[dict[str, Any]] = []
    if use_preverified_icons and preverified_currencies is not None:
        icons = [dict(item) for item in preverified_currencies]
    else:
        for item in raw_icons:
            ir = item["region"]
            abs_x = tray["x"] + ir["x"]
            abs_y = tray["y"] + ir["y"]
            icons.append(
                {
                    **item,
                    "region": {"x": abs_x, "y": abs_y, "width": ir["width"], "height": ir["height"]},
                    "center": {"x": int(round(abs_x + ir["width"] / 2.0)), "y": int(round(abs_y + ir["height"] / 2.0))},
                }
            )
    icons_ms = (time.perf_counter() - t_icons) * 1000.0
    screen_clipped, clip_reason = detect_card_screen_edge_clipping(
        image_bgr,
        loc["cardRegion"],
        br,
        full_frame_size=(full_w, full_h),
        roi_offset=(ox, oy),
    )

    icon_keys = {item["key"] for item in icons}

    # 高分屏（2K/4K 等 full_h > 1260）正文与标题统一等比归一化到 ~1150p 黄金尺度做分隔线检测、切行与批量 text_rec，
    # 识别后再将行框坐标精确映射回原始物理像素坐标系，消除 4K 大图 Det+Rec 退化并保证绿框高亮严丝合缝。
    orig_bh, orig_bw = body_bgr.shape[:2]
    ocr_scale = 1.0
    work_body_bgr = body_bgr
    work_frame_h = full_h
    if full_h > 1260 and orig_bh >= 24 and orig_bw >= 48:
        cand_scale = 1150.0 / float(full_h)
        scaled_bw = max(24, int(round(orig_bw * cand_scale)))
        scaled_bh = max(12, int(round(orig_bh * cand_scale)))
        if scaled_bw < orig_bw and scaled_bh < orig_bh:
            ocr_scale = cand_scale
            work_body_bgr = cv2.resize(body_bgr, (scaled_bw, scaled_bh), interpolation=cv2.INTER_AREA)
            work_frame_h = max(1, int(round(full_h * ocr_scale)))
    work_bh, work_bw = work_body_bgr.shape[:2]

    divider_y = _find_body_divider_y(work_body_bgr)

    # 确定态零 OCR 快路径（仅在主洗词循环开启）：纯未鉴定卡与未腐化白卡无需正文 OCR
    skipped_body_ocr = False
    fast_unidentified = False
    fast_normal = False
    if fast_skip_body_ocr:
        has_red_pixels = _has_red_status_pixels(work_body_bgr)
        has_roll_currency = bool(
            icon_keys & (_RARE_STRONG_CURRENCIES | _MAGIC_STRONG_CURRENCIES | _NORMAL_STRONG_CURRENCIES | {"scouring"})
        )
        if "wisdom" in icon_keys and not has_roll_currency and has_red_pixels:
            # 仅在确认为单红行（纯未鉴定、无第二行“已腐化”）时走零 OCR 快路径
            if _count_red_status_line_bands(work_body_bgr, work_frame_h) == 1:
                fast_unidentified = True
                skipped_body_ocr = True
        elif bool(icon_keys & _NORMAL_STRONG_CURRENCIES) and "wisdom" not in icon_keys and not has_red_pixels:
            fast_normal = True
            skipped_body_ocr = True

    t_ocr = time.perf_counter()
    title_ocr: list[dict[str, Any]] = []
    body_ocr: list[dict[str, Any]] = []
    used_healthbar_suppression = False
    used_fast_rec = False
    green_bar_pixels = 0
    occlusion_conflict = False

    if not skipped_body_ocr or include_title_ocr:
        ocr_engine = engine if engine is not None else get_ocr_engine()
        if include_title_ocr:
            work_title_bgr = title_bgr
            title_frame_h = full_h
            if ocr_scale < 0.999 and title_bgr.shape[0] >= 12 and title_bgr.shape[1] >= 24:
                tw_s = max(16, int(round(title_bgr.shape[1] * ocr_scale)))
                th_s = max(8, int(round(title_bgr.shape[0] * ocr_scale)))
                if tw_s < title_bgr.shape[1] and th_s < title_bgr.shape[0]:
                    work_title_bgr = cv2.resize(title_bgr, (tw_s, th_s), interpolation=cv2.INTER_AREA)
                    title_frame_h = work_frame_h
            title_ocr = _ocr_region_lines(ocr_engine, work_title_bgr, frame_height=title_frame_h)
        if not skipped_body_ocr:
            has_bar_intrusion, bar_mask, blue_px = _detect_healthbar_intrusion(work_body_bgr, frame_height=work_frame_h)
            if has_bar_intrusion:
                inner_red_px = 0
                try:
                    gb_masks = _compute_body_color_masks(work_body_bgr, ref_height=work_frame_h)
                    gb_inner = gb_masks["green_bar"][:-4, :] if work_body_bgr.shape[0] >= 36 else gb_masks["green_bar"]
                    rb_inner = gb_masks["solid_red_bar"][:-4, :] if work_body_bgr.shape[0] >= 36 else gb_masks["solid_red_bar"]
                    green_bar_pixels = int(np.count_nonzero(gb_inner))
                    inner_red_px = int(np.count_nonzero(rb_inner))
                except Exception:
                    green_bar_pixels = 0
                    inner_red_px = 0
                clean_body = _build_healthbar_suppressed_body(work_body_bgr, bar_mask)
                clean_divider_y = _find_body_divider_y(clean_body)
                if clean_divider_y is not None:
                    divider_y = clean_divider_y
                body_ocr, used_fast_rec = _ocr_body_lines_adaptive(
                    ocr_engine,
                    clean_body,
                    frame_height=work_frame_h,
                    divider_y=divider_y,
                    color_source_bgr=clean_body,
                )
                used_healthbar_suppression = True
                total_chars = sum(len(str(line.get("text") or "").strip()) for line in body_ocr)
                abnormally_low_ocr = blue_px >= 400 and (len(body_ocr) == 0 or total_chars < max(6, blue_px // 260))
                if abnormally_low_ocr:
                    raw_ocr = _ocr_region_lines(ocr_engine, work_body_bgr, frame_height=work_frame_h)
                    body_ocr = _merge_ocr_lines(raw_ocr, body_ocr)
                else:
                    body_ocr = _recheck_bar_damaged_lines(
                        ocr_engine,
                        work_body_bgr,
                        bar_mask,
                        body_ocr,
                        frame_height=work_frame_h,
                    )
            else:
                body_ocr, used_fast_rec = _ocr_body_lines_adaptive(
                    ocr_engine,
                    work_body_bgr,
                    frame_height=work_frame_h,
                    divider_y=divider_y,
                    color_source_bgr=work_body_bgr,
                )
                total_chars = sum(len(str(line.get("text") or "").strip()) for line in body_ocr)
                abnormally_low_ocr = blue_px >= 400 and (len(body_ocr) == 0 or total_chars < max(6, blue_px // 260))
                if abnormally_low_ocr and bool(np.any(bar_mask)):
                    clean_body = _build_healthbar_suppressed_body(work_body_bgr, bar_mask)
                    clean_ocr = _ocr_region_lines(ocr_engine, clean_body, frame_height=work_frame_h)
                    body_ocr = _merge_ocr_lines(body_ocr, clean_ocr)
                    used_healthbar_suppression = True
    ocr_ms = (time.perf_counter() - t_ocr) * 1000.0

    title_lines = [line["text"] for line in title_ocr]
    if not title_lines and isinstance(prelocated_card, dict):
        verified_titles = prelocated_card.get("titleLinesVerified")
        if isinstance(verified_titles, (list, tuple)):
            title_lines = [str(t).strip() for t in verified_titles if str(t or "").strip()]
    if skipped_body_ocr:
        guard_lines: list[str] = []
        status_lines: list[str] = ["未鉴定"] if fast_unidentified else []
        affix_lines: list[str] = []
        affix_line_items: list[dict[str, Any]] = []
        unidentified = fast_unidentified
        corrupted = False
    else:
        classified = classify_body_lines(body_ocr, divider_y=divider_y, icon_keys=icon_keys)
        guard_lines = classified["guardLines"]
        status_lines = classified["statusLines"]
        affix_lines = classified["affixLines"]
        inv_bx = (orig_bw / float(work_bw)) if (ocr_scale < 0.999 and work_bw > 0) else 1.0
        inv_by = (orig_bh / float(work_bh)) if (ocr_scale < 0.999 and work_bh > 0) else 1.0
        affix_line_items = []
        for item in classified.get("affixLineItems") or []:
            reg = item.get("region")
            if isinstance(reg, dict):
                if ocr_scale < 0.999:
                    mx1 = max(0, min(orig_bw - 1, int(round(int(reg["x"]) * inv_bx))))
                    my1 = max(0, min(orig_bh - 1, int(round(int(reg["y"]) * inv_by))))
                    mx2 = max(mx1 + 1, min(orig_bw, int(round((int(reg["x"]) + int(reg["width"])) * inv_bx))))
                    my2 = max(my1 + 1, min(orig_bh, int(round((int(reg["y"]) + int(reg["height"])) * inv_by))))
                    abs_reg = {
                        "x": int(br["x"]) + mx1,
                        "y": int(br["y"]) + my1,
                        "width": mx2 - mx1,
                        "height": my2 - my1,
                    }
                else:
                    abs_reg = {
                        "x": int(br["x"]) + int(reg["x"]),
                        "y": int(br["y"]) + int(reg["y"]),
                        "width": int(reg["width"]),
                        "height": int(reg["height"]),
                    }
            else:
                abs_reg = None
            affix_line_items.append({"text": item["text"], "region": abs_reg})
        unidentified = classified["unidentified"]
        corrupted = classified["corrupted"]

    if not unidentified and "wisdom" in icon_keys and _has_red_status_pixels(work_body_bgr):
        unidentified = True

    detected_language = detect_card_language(affix_lines)
    if detected_language == "unknown":
        detected_language = detect_card_language([*guard_lines, *status_lines, *title_lines])

    rarity = (
        "normal"
        if fast_normal
        else resolve_rarity_with_currency_evidence(
            loc["rarity"],
            loc.get("rarityScores"),
            icon_keys,
            unidentified=unidentified,
            corrupted=corrupted,
        )
    )

    total_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "found": True,
        "cardRegion": loc["cardRegion"],
        "titleRegion": tr,
        "bodyRegion": br,
        "trayRegion": tray,
        "rarity": rarity,
        "rarityScores": loc["rarityScores"],
        "unidentified": unidentified,
        "corrupted": corrupted,
        "detectedLanguage": detected_language,
        "healthbarSuppressed": used_healthbar_suppression,
        "occlusionConflict": occlusion_conflict,
        "screenClipped": screen_clipped,
        "clipReason": clip_reason,
        "greenBarPixels": int(green_bar_pixels),
        "trayAnchoredRecovery": tray_anchored_recovery,
        "fastBodyOcr": used_fast_rec,
        "skippedBodyOcr": skipped_body_ocr,
        "titleLines": title_lines,
        "guardLines": guard_lines,
        "statusLines": status_lines,
        "affixLines": affix_lines,
        "affixLineItems": affix_line_items,
        "bodyLines": [line["text"] for line in body_ocr],
        "currencies": icons,
        "currencyKeys": [item["key"] for item in icons],
        "metrics": {
            "locateMs": round(locate_ms, 2),
            "iconsMs": round(icons_ms, 2),
            "ocrMs": round(ocr_ms, 2),
            "totalMs": round(total_ms, 2),
        },
    }


# ---------- 词条多语言规则匹配（完整 # 模板 + 血条遮挡容错 + 折行拼接）与策略决策状态机 ----------


def normalize_match_text(text: str) -> str:
    """NFKC + 繁转简 + 清洗空格/标点与大小写，用于多语言容错关键词匹配。"""
    nfkc = unicodedata.normalize("NFKC", str(text or ""))
    simplified = to_simplified_chinese(nfkc)
    return _NORMALIZE_STRIP_RE.sub("", simplified).casefold()


def _normalize_line_for_template(text: str) -> str:
    nfkc = unicodedata.normalize("NFKC", str(text or ""))
    simplified = normalize_chinese_quantifier_numbers(to_simplified_chinese(nfkc)).casefold()
    return _TEMPLATE_NOISE_RE.sub("", _NON_DECIMAL_DOT_RE.sub("", simplified))


def _normalize_template_preserving_hash(text: str) -> str:
    nfkc = unicodedata.normalize("NFKC", str(text or ""))
    collapsed = _PARENTHESIZED_RANGE_RE.sub("#", nfkc)
    simplified = to_simplified_chinese(collapsed).casefold()
    return _TEMPLATE_NOISE_RE.sub("", _NON_DECIMAL_DOT_RE.sub("", simplified))


def _extract_cjk_only(text: str) -> str:
    simplified = normalize_chinese_quantifier_numbers(
        to_simplified_chinese(unicodedata.normalize("NFKC", str(text or "")))
    )
    return "".join(_CJK_ONLY_RE.findall(simplified))


def _extract_en_words(text: str) -> tuple[str, ...]:
    return tuple(_EN_WORD_RE.findall(unicodedata.normalize("NFKC", str(text or "")).casefold()))


def _is_sufficient_for_exact_cross_lang(norm_text: str) -> bool:
    if not norm_text:
        return False
    if _CJK_CHAR_RE.search(norm_text):
        return len(norm_text) >= 2
    return len(norm_text) >= 4


def _is_sufficient_for_substring_cross_lang(norm_text: str) -> bool:
    if not norm_text:
        return False
    if _CJK_CHAR_RE.search(norm_text):
        return len(norm_text) >= 3
    return len(norm_text) >= 6


def _lcs_length(a: str, b: str) -> int:
    m, n = len(a), len(b)
    if not m or not n:
        return 0
    prev = [0] * (n + 1)
    for ch_a in a:
        curr = [0] * (n + 1)
        for j, ch_b in enumerate(b, 1):
            if ch_a == ch_b:
                curr[j] = prev[j - 1] + 1
            else:
                curr[j] = prev[j] if prev[j] >= curr[j - 1] else curr[j - 1]
        prev = curr
    return prev[n]


def _longest_common_substring_length(a: str, b: str) -> int:
    m, n = len(a), len(b)
    if not m or not n:
        return 0
    prev = [0] * (n + 1)
    best = 0
    for ch_a in a:
        curr = [0] * (n + 1)
        for j, ch_b in enumerate(b, 1):
            if ch_a == ch_b:
                val = prev[j - 1] + 1
                curr[j] = val
                if val > best:
                    best = val
        prev = curr
    return best


def _levenshtein_distance(a: str, b: str) -> int:
    m, n = len(a), len(b)
    if abs(m - n) > 2:
        return 3
    prev = list(range(n + 1))
    for i, ch_a in enumerate(a, 1):
        curr = [i] + [0] * n
        for j, ch_b in enumerate(b, 1):
            cost = 0 if ch_a == ch_b else 1
            curr[j] = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
        prev = curr
    return prev[n]


def _is_ordered_subsequence(short_s: str, long_s: str) -> bool:
    it = iter(long_s)
    return all(ch in it for ch in short_s)


def _en_word_match_weight(template_word: str, line_word: str) -> float:
    if template_word == line_word:
        return 1.0
    if len(template_word) >= 4 and len(line_word) >= 4:
        t_stem = template_word[:-1] if template_word.endswith("s") else template_word
        l_stem = line_word[:-1] if line_word.endswith("s") else line_word
        if t_stem == l_stem:
            return 1.0
    if len(template_word) >= 5 and len(line_word) >= 4 and _levenshtein_distance(template_word, line_word) <= 1:
        return 0.85
    if len(template_word) == 4 and len(line_word) == 3 and _is_ordered_subsequence(line_word, template_word):
        return 0.85
    return 0.0


def _en_word_lcs_metrics(t_words: tuple[str, ...], l_words: tuple[str, ...]) -> tuple[float, int]:
    m, n = len(t_words), len(l_words)
    if not m or not n:
        return 0.0, 0
    dp_w = [[0.0] * (n + 1) for _ in range(m + 1)]
    dp_c = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(1, m + 1):
        tw = t_words[i - 1]
        for j in range(1, n + 1):
            w = _en_word_match_weight(tw, l_words[j - 1])
            best_w = dp_w[i - 1][j]
            best_c = dp_c[i - 1][j]
            if dp_w[i][j - 1] > best_w or (dp_w[i][j - 1] == best_w and dp_c[i][j - 1] > best_c):
                best_w = dp_w[i][j - 1]
                best_c = dp_c[i][j - 1]
            if w > 0.0:
                cand_w = dp_w[i - 1][j - 1] + w
                cand_c = dp_c[i - 1][j - 1] + 1
                if cand_w > best_w or (cand_w == best_w and cand_c > best_c):
                    best_w = cand_w
                    best_c = cand_c
            dp_w[i][j] = best_w
            dp_c[i][j] = best_c
    return dp_w[m][n], dp_c[m][n]


def resolve_catalog_records_for_keyword(keyword: str) -> list[dict[str, Any]]:
    raw = str(keyword or "").strip()
    if not raw:
        return []
    hash_key = _normalize_template_preserving_hash(raw)
    plain_key = normalize_match_text(_PARENTHESIZED_RANGE_RE.sub("", raw).replace("#", ""))
    if not _is_sufficient_for_exact_cross_lang(plain_key):
        return []

    runtime = _load_catalog_runtime()
    if "#" in hash_key:
        hash_hits = runtime["hash_exact_map"].get(hash_key)
        if hash_hits and 1 <= len(hash_hits) <= 2:
            return list(hash_hits)

    exact_hits = runtime["exact_map"].get(plain_key)
    if exact_hits and 1 <= len(exact_hits) <= 2:
        return list(exact_hits)

    if _is_sufficient_for_substring_cross_lang(plain_key):
        matched_records: list[dict[str, Any]] = []
        for rec in runtime["records"]:
            hit = any(
                (plain_key in surface)
                or (_is_sufficient_for_substring_cross_lang(surface) and surface in plain_key)
                for surface in rec["search_surfaces"]
            )
            if hit:
                matched_records.append(rec)
                if len(matched_records) > 1:
                    break
        if len(matched_records) == 1:
            return matched_records

    # 兜底：若输入为带实际数值/中文量词/英文单数冠词的完整词条句，反查唯一命中的词库 # 模板
    norm_line = _normalize_line_for_template(raw)
    if norm_line:
        regex_hits: list[dict[str, Any]] = []
        for rec in runtime["records"]:
            if rec["has_value"] and any(item["regex"].search(norm_line) for item in rec["compiled_regexes"]):
                regex_hits.append(rec)
                if len(regex_hits) > 1:
                    break
        if len(regex_hits) == 1:
            return regex_hits

    return []


def resolve_equivalent_keywords(keyword: str) -> list[str]:
    """将单条规则关键词扩展为跨语言等效归一化关键词集合（与 JS 侧严格等价）。"""
    raw = str(keyword or "").strip()
    norm_kw = normalize_match_text(_PARENTHESIZED_RANGE_RE.sub("", raw).replace("#", ""))
    if not norm_kw:
        return []
    if not _is_sufficient_for_exact_cross_lang(norm_kw):
        return [norm_kw]

    records = resolve_catalog_records_for_keyword(raw)
    if records:
        out: list[str] = [norm_kw]
        seen = {norm_kw}
        for rec in records:
            for target in rec["match_targets"]:
                if target not in seen:
                    seen.add(target)
                    out.append(target)
        return out
    return [norm_kw]


def extract_numbers(text: str) -> list[float]:
    raw = normalize_chinese_quantifier_numbers(
        to_simplified_chinese(unicodedata.normalize("NFKC", str(text or "")))
    )
    if not raw:
        return []
    has_tier = bool(_TIER_NUMBER_RE.search(raw))
    without_tier = _TIER_NUMBER_RE.sub(" ", raw)
    masked_vals: list[float] = []
    for token in _NUMBER_RE.findall(without_tier):
        try:
            masked_vals.append(float(token))
        except ValueError:
            continue
    if masked_vals:
        return masked_vals
    if _EN_SINGULAR_ARTICLE_RE.search(without_tier):
        return [1.0]
    # 当行内仅剩固定阶数数字（如 "3 阶" / "Tier 3"）而真实数值被遮挡缺失时，严禁把阶数当成词缀数值！
    if has_tier:
        return []
    values: list[float] = []
    for token in _NUMBER_RE.findall(raw):
        try:
            values.append(float(token))
        except ValueError:
            continue
    return values


def _extract_anchored_numbers(line: str, anchor: dict[str, str] | None = None) -> list[float]:
    raw = normalize_chinese_quantifier_numbers(
        to_simplified_chinese(unicodedata.normalize("NFKC", str(line or "")))
    )
    if not raw:
        return []
    has_tier = bool(_TIER_NUMBER_RE.search(raw))
    without_tier = _TIER_NUMBER_RE.sub(" ", raw)
    norm_line = _normalize_line_for_template(without_tier)
    found: list[tuple[float, int, int]] = []
    for m in _UNSIGNED_NUMBER_RE.finditer(norm_line):
        try:
            found.append((float(m.group(0)), m.start(), m.end()))
        except ValueError:
            continue
    if not found:
        if _EN_SINGULAR_ARTICLE_RE.search(without_tier):
            return [1.0]
        return [] if has_tier else extract_numbers(raw)
    if len(found) == 1 or not anchor or (not anchor.get("before") and not anchor.get("after")):
        return [item[0] for item in found]

    before = anchor.get("before") or ""
    after = anchor.get("after") or ""
    best_val = found[0][0]
    best_score = -1
    for val, start, end in found:
        left_ctx = norm_line[max(0, start - 6) : start]
        right_ctx = norm_line[end : min(len(norm_line), end + 6)]
        score = 0
        if before:
            score += _lcs_length(before, left_ctx) * 2 + (3 if left_ctx.endswith(before[-2:]) else 0)
        if after:
            score += _lcs_length(after, right_ctx) * 2 + (3 if right_ctx.startswith(after[:2]) else 0)
        if score > best_score:
            best_score = score
            best_val = val
    return [best_val] if best_score > 0 else [item[0] for item in found]


def compare_numeric(values: list[float], operator: str, threshold: float) -> bool:
    if not values:
        return False
    op = str(operator or "none").strip()
    if op == "none" or not op:
        return True
    eps = 1e-6
    for val in values:
        if op == ">=" and val >= threshold - eps:
            return True
        if op == ">" and val > threshold + eps:
            return True
        if op == "<=" and val <= threshold + eps:
            return True
        if op == "<" and val < threshold - eps:
            return True
        if op == "=" and abs(val - threshold) <= eps:
            return True
    return False


def _raw_chinese_similarity(template_cjk: str, line_cjk: str) -> dict[str, Any]:
    if not template_cjk or not line_cjk:
        return {"score": 0.0, "lcs": 0, "covT": 0.0, "precL": 0.0, "maxRun": 0}
    lcs = _lcs_length(template_cjk, line_cjk)
    max_run = _longest_common_substring_length(template_cjk, line_cjk)
    cov_t = lcs / len(template_cjk)
    prec_l = lcs / len(line_cjk)
    score = 0.50 * cov_t + 0.35 * prec_l + 0.15 * (max_run / len(template_cjk))
    return {"score": score, "lcs": lcs, "covT": cov_t, "precL": prec_l, "maxRun": max_run}


def _score_chinese_catalog_record(
    rec: dict[str, Any],
    line_cjk: str,
    *,
    allow_wrapped_half: bool = True,
) -> dict[str, Any] | None:
    t = rec["cjk_skeleton"]
    if not t or not line_cjk or len(t) <= 3:
        return None
    if len(line_cjk) > len(t) + 4:
        return None

    sim = _raw_chinese_similarity(t, line_cjk)
    lcs, cov_t, prec_l, max_run = sim["lcs"], sim["covT"], sim["precL"], sim["maxRun"]

    used_wrapped_half = False
    if len(t) <= 5:
        passed = (
            lcs >= len(t) - 1
            and max_run >= 2
            and prec_l >= 0.70
            and abs(len(line_cjk) - len(t)) <= 2
        )
    else:
        standard_pass = lcs >= 4 and cov_t >= 0.55 and max_run >= 3 and prec_l >= 0.65
        wrapped_half_pass = allow_wrapped_half and (not standard_pass) and len(t) >= 18 and max_run >= 7 and prec_l >= 0.85
        passed = standard_pass or wrapped_half_pass
        used_wrapped_half = wrapped_half_pass
    if not passed:
        return None

    exact_distinctive = False
    fuzzy_distinctive = False
    for tok in rec["distinctive_cn"]:
        if tok in line_cjk:
            exact_distinctive = True
            break
        if len(tok) >= 3 and cov_t >= 0.75:
            tok_lcs = _lcs_length(tok, line_cjk)
            if tok_lcs >= len(tok) - 1 and tok_lcs >= 2:
                fuzzy_distinctive = True
    if not exact_distinctive and not fuzzy_distinctive:
        return None
    if used_wrapped_half and not exact_distinctive:
        return None

    effective_score = (
        max(sim["score"], 0.55 * prec_l + 0.30 * (max_run / len(line_cjk)) + 0.15 * cov_t)
        if used_wrapped_half
        else sim["score"]
    )
    return {**sim, "score": effective_score, "exact_distinctive": exact_distinctive, "used_wrapped_half": used_wrapped_half}


def _raw_english_similarity(t_words: tuple[str, ...], l_words: tuple[str, ...]) -> dict[str, Any]:
    if not t_words or not l_words:
        return {"score": 0.0, "matchedWeight": 0.0, "matchedCount": 0, "covT": 0.0, "precL": 0.0}
    matched_weight, matched_count = _en_word_lcs_metrics(t_words, l_words)
    cov_t = matched_weight / len(t_words)
    prec_l = matched_weight / len(l_words)
    score = 0.55 * cov_t + 0.45 * prec_l
    return {
        "score": score,
        "matchedWeight": matched_weight,
        "matchedCount": matched_count,
        "covT": cov_t,
        "precL": prec_l,
    }


def _score_english_catalog_record(rec: dict[str, Any], line_words: tuple[str, ...]) -> dict[str, Any] | None:
    t = rec["en_words"]
    if not t or not line_words or len(t) <= 1:
        return None
    if len(line_words) > len(t) + 3:
        return None

    sim = _raw_english_similarity(t, line_words)
    matched_count, cov_t, prec_l = sim["matchedCount"], sim["covT"], sim["precL"]

    distinctive_matched = False
    for dt_words in rec["distinctive_en"]:
        ok = True
        for dw in dt_words:
            min_w = 1.0 if (len(dt_words) == 1 and len(dw) <= 4) else 0.85
            if not any(_en_word_match_weight(dw, lw) >= min_w for lw in line_words):
                ok = False
                break
        if ok:
            distinctive_matched = True
            break
    if not distinctive_matched:
        return None

    if len(t) == 2:
        both_hit = matched_count == 2 and cov_t >= 0.85
        single_long = matched_count == 1 and len(line_words) == 1 and len(line_words[0]) >= 6 and prec_l >= 0.85
        if not both_hit and not single_long:
            return None
    else:
        if matched_count < 2 or cov_t < 0.50 or prec_l < 0.60:
            return None
    return sim


def _passes_global_disambiguation(
    candidate_score: float,
    allowed_ids: set[str],
    line_cjk: str,
    line_words: tuple[str, ...],
    is_chinese: bool,
) -> bool:
    runtime = _load_catalog_runtime()
    for other in runtime["records"]:
        if other["id"] in allowed_ids:
            continue
        other_sim = (
            _raw_chinese_similarity(other["cjk_skeleton"], line_cjk)
            if is_chinese
            else _raw_english_similarity(other["en_words"], line_words)
        )
        if other_sim["score"] >= candidate_score - 0.08:
            return False
    return True


def _match_custom_rule_fuzzy(raw_keyword: str, line: str) -> tuple[bool, int]:
    has_hash = ("#" in raw_keyword) or bool(_PARENTHESIZED_RANGE_RE.search(raw_keyword))
    skeleton_raw = _PARENTHESIZED_RANGE_RE.sub("", raw_keyword).replace("#", "")
    cjk_t = _extract_cjk_only(skeleton_raw)
    line_cjk = _extract_cjk_only(line)

    if len(cjk_t) >= 5 and len(line_cjk) >= 4:
        max_missing = 2 if len(cjk_t) >= 8 else 1
        if has_hash:
            if len(line_cjk) <= len(cjk_t) + 4:
                lcs = _lcs_length(cjk_t, line_cjk)
                max_run = _longest_common_substring_length(cjk_t, line_cjk)
                min_lcs = max(4, math.ceil(len(cjk_t) * 0.65))
                if lcs >= min_lcs and max_run >= 3 and (lcs / len(line_cjk)) >= 0.65:
                    return True, lcs
        else:
            win_len = min(len(line_cjk), len(cjk_t) + 2)
            best_lcs = 0
            best_run = 0
            for start in range(0, len(line_cjk) - win_len + 1):
                sl = line_cjk[start : start + win_len]
                lcs = _lcs_length(cjk_t, sl)
                if lcs > best_lcs:
                    best_lcs = lcs
                    best_run = _longest_common_substring_length(cjk_t, sl)
            if best_lcs >= len(cjk_t) - max_missing and best_lcs >= 4 and best_run >= 3:
                return True, best_lcs

    en_t = _extract_en_words(skeleton_raw)
    en_letters = sum(len(w) for w in en_t)
    line_words = _extract_en_words(line)
    if en_letters >= 8 and len(en_t) >= 2 and len(line_words) >= 2:
        sim = _raw_english_similarity(en_t, line_words)
        if sim["matchedCount"] >= 2 and sim["covT"] >= 0.65 and ((not has_hash) or sim["precL"] >= 0.65):
            return True, sim["matchedCount"]

    return False, 0


def _line_matches_any_catalog_exact(line: str) -> bool:
    """严格整行全匹配玩法三语词缀目录（anchored fullmatch，严禁子串误命中如「击败爆炸箭手」）。"""
    norm_line = _normalize_line_for_template(line)
    if not norm_line:
        return False
    runtime = _load_catalog_runtime()
    for rec in runtime["records"]:
        if rec["has_value"]:
            if any(item["regex"].fullmatch(norm_line) for item in rec["compiled_regexes"]):
                return True
        else:
            if any(item["regex"].fullmatch(norm_line) for item in rec["exact_pattern_regexes"]):
                return True
    return False


def _line_contains_catalog_pattern(line: str) -> bool:
    norm_line = _normalize_line_for_template(line)
    if not norm_line:
        return False
    runtime = _load_catalog_runtime()
    for rec in runtime["records"]:
        if rec["has_value"]:
            if any(item["regex"].search(norm_line) for item in rec["compiled_regexes"]):
                return True
        else:
            if any(item["regex"].search(norm_line) for item in rec["exact_pattern_regexes"]):
                return True
    return False


def _line_matches_any_catalog_fuzzy(line: str) -> bool:
    line_cjk = _extract_cjk_only(line)
    line_words = _extract_en_words(line)
    if not line_cjk and not line_words:
        return False
    runtime = _load_catalog_runtime()
    for rec in runtime["records"]:
        if line_cjk and _score_chinese_catalog_record(rec, line_cjk, allow_wrapped_half=False) is not None:
            return True
        if line_words and _score_english_catalog_record(rec, line_words) is not None:
            return True
    return False


def _join_adjacent_lines(line_a: str, line_b: str) -> str:
    a = str(line_a or "").strip()
    b = str(line_b or "").strip()
    if not a or not b:
        return ""
    need_space = bool(re.search(r"[A-Za-z0-9]$", a)) or bool(re.search(r"^[A-Za-z0-9]", b))
    return f"{a} {b}" if need_space else f"{a}{b}"


def _build_adjacent_joined_candidates(affix_lines: list[str]) -> list[tuple[str, str, str]]:
    if len(affix_lines) < 2:
        return []
    exact_flags = [_line_contains_catalog_pattern(line) for line in affix_lines]
    num_flags = [len(extract_numbers(line)) > 0 for line in affix_lines]
    pairs: list[tuple[str, str, str]] = []
    for i in range(len(affix_lines) - 1):
        if exact_flags[i] or exact_flags[i + 1]:
            continue
        if num_flags[i] and num_flags[i + 1]:
            continue
        joined = _join_adjacent_lines(affix_lines[i], affix_lines[i + 1])
        if joined:
            pairs.append((joined, affix_lines[i], affix_lines[i + 1]))
    return pairs


def _build_adjacent_joined_candidates_indexed(
    indexed_lines: list[tuple[int, str]],
) -> list[tuple[str, str, str, int, int]]:
    if len(indexed_lines) < 2:
        return []
    texts = [text for _idx, text in indexed_lines]
    exact_flags = [_line_contains_catalog_pattern(text) for text in texts]
    num_flags = [len(extract_numbers(text)) > 0 for text in texts]
    pairs: list[tuple[str, str, str, int, int]] = []
    for i in range(len(indexed_lines) - 1):
        if exact_flags[i] or exact_flags[i + 1]:
            continue
        if num_flags[i] and num_flags[i + 1]:
            continue
        idx_a, line_a = indexed_lines[i]
        idx_b, line_b = indexed_lines[i + 1]
        joined = _join_adjacent_lines(line_a, line_b)
        if joined:
            pairs.append((joined, line_a, line_b, idx_a, idx_b))
    return pairs


def _try_layer1_on_line(
    line: str,
    *,
    catalog_records: list[dict[str, Any]],
    raw_has_hash: bool,
    custom_hash_regex: dict[str, Any] | None,
    plain_norm_kw: str,
    check_num: bool,
    operator: str,
    threshold_f: float,
) -> dict[str, Any] | None:
    norm_line = _normalize_line_for_template(line)
    if not norm_line:
        return None

    for rec in catalog_records:
        if rec["has_value"]:
            for item in rec["compiled_regexes"]:
                m = item["regex"].search(norm_line)
                if m:
                    captured = [
                        val
                        for val in (_parse_captured_hash_value(g) for g in m.groups())
                        if val is not None
                    ]
                    if not check_num or compare_numeric(captured, operator, threshold_f):
                        return {
                            "matched": True,
                            "line": line,
                            "values": captured,
                            "matchLayer": "exact_template",
                            "matchedEntryId": rec["id"],
                        }
        else:
            for item in rec["exact_pattern_regexes"]:
                if item["regex"].search(norm_line):
                    vals = extract_numbers(line)
                    if not check_num or compare_numeric(vals, operator, threshold_f):
                        return {
                            "matched": True,
                            "line": line,
                            "values": vals,
                            "matchLayer": "exact_template",
                            "matchedEntryId": rec["id"],
                        }

    if not catalog_records and custom_hash_regex is not None:
        m = custom_hash_regex["regex"].search(norm_line)
        if m:
            captured = [
                val
                for val in (_parse_captured_hash_value(g) for g in m.groups())
                if val is not None
            ]
            if not check_num or compare_numeric(captured, operator, threshold_f):
                return {
                    "matched": True,
                    "line": line,
                    "values": captured,
                    "matchLayer": "exact_template",
                    "matchedEntryId": "",
                }

    if not raw_has_hash:
        legacy_norm = normalize_match_text(line)
        if catalog_records:
            targets = [plain_norm_kw]
            seen = {plain_norm_kw}
            for rec in catalog_records:
                for tgt in rec["match_targets"]:
                    if tgt not in seen:
                        seen.add(tgt)
                        targets.append(tgt)
        else:
            targets = [plain_norm_kw]
        if legacy_norm and any(kw and kw in legacy_norm for kw in targets):
            vals = extract_numbers(line)
            if not check_num or compare_numeric(vals, operator, threshold_f):
                return {
                    "matched": True,
                    "line": line,
                    "values": vals,
                    "matchLayer": "exact_substring",
                    "matchedEntryId": catalog_records[0]["id"] if catalog_records else "",
                }

    return None


def _try_layer2_on_line(
    line: str,
    *,
    catalog_records: list[dict[str, Any]],
    raw_keyword: str,
    custom_anchor: dict[str, str] | None,
    check_num: bool,
    operator: str,
    threshold_f: float,
    require_improvement_over: tuple[str, str] | None = None,
    allow_wrapped_half: bool = True,
) -> dict[str, Any] | None:
    line_cjk = _extract_cjk_only(line)
    line_words = _extract_en_words(line)
    allowed_ids = {rec["id"] for rec in catalog_records}

    if catalog_records:
        best_hit: dict[str, Any] | None = None
        for rec in catalog_records:
            if line_cjk:
                scored = _score_chinese_catalog_record(rec, line_cjk, allow_wrapped_half=allow_wrapped_half)
                if scored is not None and _passes_global_disambiguation(scored["score"], allowed_ids, line_cjk, line_words, True):
                    if require_improvement_over is not None:
                        lcs_a = _lcs_length(rec["cjk_skeleton"], _extract_cjk_only(require_improvement_over[0]))
                        lcs_b = _lcs_length(rec["cjk_skeleton"], _extract_cjk_only(require_improvement_over[1]))
                        if scored["lcs"] <= max(lcs_a, lcs_b):
                            continue
                    vals = _extract_anchored_numbers(line, rec["hash_anchor_cn"] if rec["has_value"] else None)
                    if not check_num or compare_numeric(vals, operator, threshold_f):
                        if best_hit is None or scored["score"] > best_hit["_score"]:
                            best_hit = {
                                "matched": True,
                                "line": line,
                                "values": vals,
                                "matchLayer": "fuzzy_occlusion",
                                "matchedEntryId": rec["id"],
                                "_score": scored["score"],
                            }
            if line_words:
                scored_en = _score_english_catalog_record(rec, line_words)
                if scored_en is not None and _passes_global_disambiguation(scored_en["score"], allowed_ids, line_cjk, line_words, False):
                    if require_improvement_over is not None:
                        _, m_a = _en_word_lcs_metrics(rec["en_words"], _extract_en_words(require_improvement_over[0]))
                        _, m_b = _en_word_lcs_metrics(rec["en_words"], _extract_en_words(require_improvement_over[1]))
                        if scored_en["matchedCount"] <= max(m_a, m_b):
                            continue
                    vals = _extract_anchored_numbers(line, rec["hash_anchor_en"] if rec["has_value"] else None)
                    if not check_num or compare_numeric(vals, operator, threshold_f):
                        if best_hit is None or scored_en["score"] > best_hit["_score"]:
                            best_hit = {
                                "matched": True,
                                "line": line,
                                "values": vals,
                                "matchLayer": "fuzzy_occlusion",
                                "matchedEntryId": rec["id"],
                                "_score": scored_en["score"],
                            }
        if best_hit is not None:
            best_hit.pop("_score", None)
            return best_hit
        return None

    matched_custom, custom_lcs = _match_custom_rule_fuzzy(raw_keyword, line)
    if matched_custom:
        if require_improvement_over is not None:
            _, lcs_a = _match_custom_rule_fuzzy(raw_keyword, require_improvement_over[0])
            _, lcs_b = _match_custom_rule_fuzzy(raw_keyword, require_improvement_over[1])
            if custom_lcs <= max(lcs_a, lcs_b):
                return None
        vals = _extract_anchored_numbers(line, custom_anchor)
        if not check_num or compare_numeric(vals, operator, threshold_f):
            return {"matched": True, "line": line, "values": vals, "matchLayer": "fuzzy_custom", "matchedEntryId": ""}
    return None


def match_rule_against_lines(rule: dict[str, Any], affix_lines: list[str]) -> dict[str, Any]:
    raw_keyword = str(rule.get("keyword") or "").strip()
    if not raw_keyword:
        return {"matched": False, "line": "", "values": [], "lineIndices": []}
    plain_norm_kw = normalize_match_text(_PARENTHESIZED_RANGE_RE.sub("", raw_keyword).replace("#", ""))
    if not plain_norm_kw:
        return {"matched": False, "line": "", "values": [], "lineIndices": []}

    operator = str(rule.get("operator") or "none").strip()
    threshold = rule.get("value")
    check_num = operator in (">=", ">", "<=", "<", "=") and threshold is not None
    threshold_f = float(threshold) if check_num else 0.0
    raw_has_hash = ("#" in raw_keyword) or bool(_PARENTHESIZED_RANGE_RE.search(raw_keyword))

    runtime = _load_catalog_runtime()
    catalog_records = resolve_catalog_records_for_keyword(raw_keyword)
    custom_hash_regex = (
        _compile_hash_template_regex(raw_keyword, runtime["trad_table"])
        if (not catalog_records and raw_has_hash)
        else None
    )
    custom_anchor = (
        _extract_hash_anchor_context(raw_keyword, runtime["trad_table"])
        if (not catalog_records and raw_has_hash)
        else None
    )

    indexed_lines = [
        (idx, str(line).strip())
        for idx, line in enumerate(affix_lines or [])
        if str(line or "").strip()
    ]
    if not indexed_lines:
        return {"matched": False, "line": "", "values": [], "lineIndices": []}

    # Pass 1: 单行第 1 层精确匹配
    for orig_idx, line in indexed_lines:
        hit = _try_layer1_on_line(
            line,
            catalog_records=catalog_records,
            raw_has_hash=raw_has_hash,
            custom_hash_regex=custom_hash_regex,
            plain_norm_kw=plain_norm_kw,
            check_num=check_num,
            operator=operator,
            threshold_f=threshold_f,
        )
        if hit is not None:
            return {**hit, "lineIndices": [orig_idx]}

    joined_pairs = _build_adjacent_joined_candidates_indexed(indexed_lines)

    # Pass 2: 相邻 2 行折行拼接第 1 层精确匹配
    for joined, _la, _lb, idx_a, idx_b in joined_pairs:
        hit = _try_layer1_on_line(
            joined,
            catalog_records=catalog_records,
            raw_has_hash=True,
            custom_hash_regex=custom_hash_regex,
            plain_norm_kw=plain_norm_kw,
            check_num=check_num,
            operator=operator,
            threshold_f=threshold_f,
        )
        if hit is not None:
            return {**hit, "lineIndices": [idx_a, idx_b]}

    # Pass 3: 单行第 2 层血条遮挡容错匹配（优先完整覆盖）
    for orig_idx, line in indexed_lines:
        hit = _try_layer2_on_line(
            line,
            catalog_records=catalog_records,
            raw_keyword=raw_keyword,
            custom_anchor=custom_anchor,
            check_num=check_num,
            operator=operator,
            threshold_f=threshold_f,
            allow_wrapped_half=False,
        )
        if hit is not None:
            return {**hit, "lineIndices": [orig_idx]}

    # Pass 4: 相邻 2 行折行拼接第 2 层血条遮挡容错匹配
    for joined, line_a, line_b, idx_a, idx_b in joined_pairs:
        hit = _try_layer2_on_line(
            joined,
            catalog_records=catalog_records,
            raw_keyword=raw_keyword,
            custom_anchor=custom_anchor,
            check_num=check_num,
            operator=operator,
            threshold_f=threshold_f,
            require_improvement_over=(line_a, line_b),
            allow_wrapped_half=False,
        )
        if hit is not None:
            return {**hit, "lineIndices": [idx_a, idx_b]}

    # Pass 5: 超长折行词缀（>=18 字）仅剩半行存活时的单行残段兜底
    for orig_idx, line in indexed_lines:
        hit = _try_layer2_on_line(
            line,
            catalog_records=catalog_records,
            raw_keyword=raw_keyword,
            custom_anchor=custom_anchor,
            check_num=check_num,
            operator=operator,
            threshold_f=threshold_f,
            allow_wrapped_half=True,
        )
        if hit is not None:
            return {**hit, "lineIndices": [orig_idx]}

    return {"matched": False, "line": "", "values": [], "lineIndices": []}


def _extract_target_groups(preset: dict[str, Any]) -> list[dict[str, Any]]:
    """提取目标词条组合列表，向后兼容旧版单组 targets / targetRules 结构。"""
    raw_groups = preset.get("targetGroups")
    if isinstance(raw_groups, list):
        groups = []
        for idx, grp in enumerate(raw_groups):
            if not isinstance(grp, dict):
                continue
            rules_raw = grp.get("rules")
            if not isinstance(rules_raw, list):
                rules_raw = grp.get("targets") if isinstance(grp.get("targets"), list) else grp.get("targetRules")
            rules = [
                item for item in (rules_raw or [])
                if isinstance(item, dict) and item.get("enabled", True) and str(item.get("keyword") or "").strip()
            ]
            groups.append(
                {
                    "id": str(grp.get("id") or f"group-{idx + 1}"),
                    "name": str(grp.get("name") or "").strip() or f"组合 {idx + 1}",
                    "enabled": bool(grp.get("enabled", True)),
                    "matchMode": str(grp.get("matchMode") or "all").strip().lower(),
                    "minMatches": int(grp.get("minMatches", 1) or 1),
                    "rules": rules,
                }
            )
        return groups

    # 向后兼容旧单组 targets / targetRules
    legacy_raw = preset.get("targets")
    if not isinstance(legacy_raw, list):
        legacy_raw = preset.get("targetRules")
    if isinstance(legacy_raw, list):
        rules = [
            item for item in legacy_raw
            if isinstance(item, dict) and item.get("enabled", True) and str(item.get("keyword") or "").strip()
        ]
        return [
            {
                "id": "group-migrated-1",
                "name": "组合 1",
                "enabled": True,
                "matchMode": str(preset.get("matchMode") or "any").strip().lower(),
                "minMatches": int(preset.get("minMatches", 1) or 1),
                "rules": rules,
            }
        ]
    return []


def _merge_affix_line_regions(
    line_indices: list[int],
    affix_line_items: list[dict[str, Any]] | None,
) -> dict[str, int] | None:
    if not line_indices or not affix_line_items:
        return None
    rects: list[dict[str, int]] = []
    for idx in line_indices:
        if 0 <= idx < len(affix_line_items):
            reg = affix_line_items[idx].get("region")
            if isinstance(reg, dict) and int(reg.get("width", 0)) > 0 and int(reg.get("height", 0)) > 0:
                rects.append(reg)
    if not rects:
        return None
    min_x = min(int(r["x"]) for r in rects)
    min_y = min(int(r["y"]) for r in rects)
    max_x = max(int(r["x"]) + int(r["width"]) for r in rects)
    max_y = max(int(r["y"]) + int(r["height"]) for r in rects)
    return {
        "x": min_x,
        "y": min_y,
        "width": max(1, max_x - min_x),
        "height": max(1, max_y - min_y),
    }


def _collect_deduped_matched_regions(matched_targets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen_keys: set[tuple[Any, ...]] = set()
    regions: list[dict[str, Any]] = []
    for target in matched_targets:
        reg = target.get("region")
        if not isinstance(reg, dict):
            continue
        indices_key = tuple(sorted(int(i) for i in (target.get("lineIndices") or [])))
        dedup_key = (
            indices_key
            if indices_key
            else (int(reg["x"]), int(reg["y"]), int(reg["width"]), int(reg["height"]))
        )
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        regions.append(
            {
                "x": int(reg["x"]),
                "y": int(reg["y"]),
                "width": int(reg["width"]),
                "height": int(reg["height"]),
                "text": str(target.get("line") or ""),
                "keyword": str(target.get("keyword") or ""),
                "lineIndices": list(indices_key),
            }
        )
    regions.sort(key=lambda item: (item["y"], item["x"]))
    return regions


def evaluate_affix_rules(
    affix_lines: list[str],
    preset: dict[str, Any],
    *,
    rarity: str = "rare",
    unidentified: bool = False,
    affix_line_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """评估当前词缀是否达标（全局黑名单一票否决；多组合之间 OR，组合内支持 AND/OR/至少N条）。"""
    empty = {
        "satisfied": False,
        "reason": "not_matched",
        "matchedGroupId": "",
        "matchedGroupName": "",
        "matchedTargets": [],
        "matchedGroups": [],
        "matchedRegions": [],
        "matchedBlacklist": [],
    }
    if unidentified:
        return {**empty, "reason": "unidentified"}
    if rarity == "normal" or not affix_lines:
        return {**empty, "reason": "no_affixes"}

    # 全局黑名单一票否决
    blacklist = [
        item for item in (preset.get("blacklist") or [])
        if isinstance(item, dict) and item.get("enabled", True) and str(item.get("keyword") or "").strip()
    ]
    matched_blacklist: list[dict[str, Any]] = []
    for item in blacklist:
        res = match_rule_against_lines({"keyword": item.get("keyword"), "operator": "none"}, affix_lines)
        if res["matched"]:
            matched_blacklist.append({"keyword": item.get("keyword"), "line": res["line"]})
    if matched_blacklist:
        return {**empty, "reason": "blacklist_hit", "matchedBlacklist": matched_blacklist}

    active_groups = [
        grp for grp in _extract_target_groups(preset)
        if grp["enabled"] and grp["rules"]
    ]
    if not active_groups:
        return {**empty, "reason": "no_target_rules"}

    matched_groups: list[dict[str, Any]] = []
    for grp in active_groups:
        matched_targets: list[dict[str, Any]] = []
        for rule in grp["rules"]:
            res = match_rule_against_lines(rule, affix_lines)
            if res["matched"]:
                line_indices = list(res.get("lineIndices") or [])
                merged_region = _merge_affix_line_regions(line_indices, affix_line_items)
                target_entry: dict[str, Any] = {
                    "keyword": rule.get("keyword"),
                    "operator": rule.get("operator", "none"),
                    "value": rule.get("value"),
                    "line": res["line"],
                    "values": res["values"],
                    "lineIndices": line_indices,
                }
                if merged_region is not None:
                    target_entry["region"] = merged_region
                matched_targets.append(target_entry)
        mode = grp["matchMode"]
        if mode == "all":
            required = len(grp["rules"])
        elif mode == "at_least":
            required = max(1, min(len(grp["rules"]), grp["minMatches"]))
        else:
            required = 1
        if len(matched_targets) >= required:
            matched_groups.append(
                {
                    "groupId": grp["id"],
                    "groupName": grp["name"],
                    "matchMode": mode,
                    "matchedCount": len(matched_targets),
                    "requiredCount": required,
                    "matchedTargets": matched_targets,
                    "matchedRegions": _collect_deduped_matched_regions(matched_targets),
                }
            )

    if matched_groups:
        first = matched_groups[0]
        return {
            "satisfied": True,
            "reason": "matched",
            "matchedGroupId": first["groupId"],
            "matchedGroupName": first["groupName"],
            "matchedCount": first["matchedCount"],
            "requiredCount": first["requiredCount"],
            "matchedTargets": first["matchedTargets"],
            "matchedGroups": matched_groups,
            "matchedRegions": first["matchedRegions"],
            "matchedBlacklist": [],
        }

    return empty


def _format_matched_reason(evaluation: dict[str, Any]) -> str:
    group_name = str(evaluation.get("matchedGroupName") or "").strip()
    lines = [str(item.get("line") or "").strip() for item in (evaluation.get("matchedTargets") or []) if item.get("line")]
    if group_name and lines:
        return f"已洗出目标词条（命中组合「{group_name}」：{'、'.join(lines)}）"
    if group_name:
        return f"已洗出目标词条（命中组合「{group_name}」）"
    return "已洗出目标词条"


def decide_next_action(observation: dict[str, Any], preset: dict[str, Any]) -> dict[str, Any]:
    """根据当前帧识别结果与策略（chaos / scour_alch / alteration）决定下一步动作。"""
    if not observation.get("found"):
        return {"action": "not_found", "stop": False, "reason": "未检测到地图玩法卡片"}

    rarity = str(observation.get("rarity") or "normal")
    unidentified = bool(observation.get("unidentified"))
    corrupted = bool(observation.get("corrupted"))
    affix_lines = list(observation.get("affixLines") or [])
    currencies = {item["key"]: item for item in (observation.get("currencies") or [])}

    if corrupted:
        return {
            "action": "stop",
            "stop": True,
            "stopCode": "corrupted",
            "reason": "目标卡片已腐化，无法继续洗词条",
        }

    # 1. 未鉴定优先点击知识卷轴
    if unidentified:
        if "wisdom" in currencies:
            return {
                "action": "click",
                "stop": False,
                "currency": "wisdom",
                "currencyName": CURRENCY_DISPLAY_NAMES["wisdom"],
                "target": currencies["wisdom"],
                "reason": "卡片未鉴定，使用知识卷轴鉴定",
            }
        return {
            "action": "stop",
            "stop": True,
            "stopCode": "missing_currency",
            "missingCurrency": "wisdom",
            "reason": "缺少对应通货（知识卷轴）",
        }

    if rarity == "unique":
        return {
            "action": "stop",
            "stop": True,
            "stopCode": "unique_card",
            "reason": "目标卡片为传奇品质，不支持自动洗词条",
        }

    strategy = str(preset.get("strategy") or "chaos").strip().lower()
    if strategy not in ("chaos", "scour_alch", "alteration"):
        return {
            "action": "stop",
            "stop": True,
            "stopCode": "invalid_strategy",
            "reason": f"未知洗词策略：{strategy}",
        }

    smart_aug = bool(preset.get("smartAugment", True))
    apply_regal_on_match = bool(preset.get("applyRegalOnMatch", False))
    apply_vaal_on_match = bool(preset.get("applyVaalOnMatch", False))
    auto_trigger_on_match = bool(preset.get("autoTriggerOnMatch", False))
    evaluation = evaluate_affix_rules(
        affix_lines,
        preset,
        rarity=rarity,
        unidentified=False,
        affix_line_items=observation.get("affixLineItems"),
    )

    def matched_fields() -> dict[str, Any]:
        return {
            "matchedGroupId": evaluation.get("matchedGroupId") or "",
            "matchedGroupName": evaluation.get("matchedGroupName") or "",
            "matchedTargets": evaluation.get("matchedTargets") or [],
            "matchedGroups": evaluation.get("matchedGroups") or [],
            "matchedRegions": evaluation.get("matchedRegions") or [],
            "autoTriggerOnMatch": auto_trigger_on_match,
            "evaluation": evaluation,
        }

    def matched_stop(missing_notes: list[str] | None = None) -> dict[str, Any]:
        base_reason = _format_matched_reason(evaluation)
        notes = [note for note in (missing_notes or []) if note]
        note_suffix = (
            f"（已按达标停止：{'、'.join(notes)}{'，未自动开启' if auto_trigger_on_match else ''}）"
            if notes
            else ""
        )
        return {
            "action": "stop",
            "stop": True,
            "stopCode": "matched",
            "autoTriggerBody": auto_trigger_on_match and not notes,
            "missingPostMatchNotes": notes,
            "reason": f"{base_reason}{note_suffix}",
            **matched_fields(),
        }

    # 1. 已达标保护优先：已鉴定且非白卡（magic/rare）满足目标且未命中黑名单时，先判达标（绝不重铸洗毁）
    if rarity in ("magic", "rare") and evaluation["satisfied"]:
        missing_notes: list[str] = []
        if strategy == "alteration" and rarity == "magic" and apply_regal_on_match:
            if "regal" in currencies:
                base_reason = _format_matched_reason(evaluation)
                return {
                    "action": "click",
                    "stop": False,
                    "postMatchAction": True,
                    "stopAfterClick": not apply_vaal_on_match,
                    "nextPostMatchCurrency": "vaal" if apply_vaal_on_match else "",
                    "autoTriggerBody": auto_trigger_on_match,
                    "missingPostMatchNotes": [],
                    "currency": "regal",
                    "currencyName": CURRENCY_DISPLAY_NAMES["regal"],
                    "target": currencies["regal"],
                    "reason": (
                        f"{base_reason}，使用富豪石升级为稀有后继续瓦尔腐化"
                        if apply_vaal_on_match
                        else f"{base_reason}，使用富豪石升级为稀有后停止"
                    ),
                    "postMatchDoneReason": f"{base_reason}，已使用富豪石升级为稀有并停止",
                    **matched_fields(),
                }
            missing_notes.append("未找到富豪石")
        if apply_vaal_on_match:
            if "vaal" in currencies:
                base_reason = _format_matched_reason(evaluation)
                note_suffix = f"（{'、'.join(missing_notes)}）" if missing_notes else ""
                return {
                    "action": "click",
                    "stop": False,
                    "postMatchAction": True,
                    "stopAfterClick": True,
                    "nextPostMatchCurrency": "",
                    "autoTriggerBody": auto_trigger_on_match and not missing_notes,
                    "missingPostMatchNotes": list(missing_notes),
                    "currency": "vaal",
                    "currencyName": CURRENCY_DISPLAY_NAMES["vaal"],
                    "target": currencies["vaal"],
                    "reason": f"{base_reason}{note_suffix}，使用瓦尔宝珠腐化后停止",
                    "postMatchDoneReason": f"{base_reason}{note_suffix}，已使用瓦尔宝珠腐化并停止",
                    **matched_fields(),
                }
            missing_notes.append("未找到瓦尔宝珠")
        return matched_stop(missing_notes)

    def require_currency(key: str, why: str) -> dict[str, Any]:
        cname = CURRENCY_DISPLAY_NAMES.get(key, key)
        ban_list = evaluation.get("matchedBlacklist") or []
        ban_note = (
            f"（命中禁止词：{'、'.join(str(b.get('keyword') or '') for b in ban_list)}）"
            if evaluation.get("reason") == "blacklist_hit" and ban_list
            else ""
        )
        if key in currencies:
            return {
                "action": "click",
                "stop": False,
                "currency": key,
                "currencyName": cname,
                "target": currencies[key],
                "reason": f"{why}{ban_note}",
                "matchedBlacklist": ban_list,
                "evaluation": evaluation,
            }
        return {
            "action": "stop",
            "stop": True,
            "stopCode": "missing_currency",
            "missingCurrency": key,
            "reason": f"缺少对应通货（{cname}）",
            "matchedBlacklist": ban_list,
            "evaluation": evaluation,
        }

    def require_currency_with_fallback(
        primary_key: str,
        primary_why: str,
        fallback_key: str,
        fallback_why: str,
    ) -> dict[str, Any]:
        if primary_key in currencies:
            return require_currency(primary_key, primary_why)
        if fallback_key and fallback_key in currencies:
            return require_currency(fallback_key, fallback_why)
        return require_currency(primary_key, primary_why)

    if strategy in ("chaos", "scour_alch"):
        if rarity == "normal":
            return require_currency("alchemy", "普通白色卡片，使用点金石升级为稀有")
        if rarity == "magic":
            if strategy == "chaos":
                return require_currency_with_fallback(
                    "scouring",
                    "魔法蓝色卡片未达标，先使用重铸石还原为普通再点金",
                    "regal",
                    "魔法蓝色卡片未达标，缺少重铸石，自动使用富豪石升级为稀有继续混沌洗",
                )
            return require_currency("scouring", "魔法蓝色卡片未达标，先使用重铸石还原为普通再点金")
        if strategy == "chaos":
            return require_currency("chaos", "稀有词条未达标，使用混沌石重铸")
        return require_currency("scouring", "稀有词条未达标，使用重铸石（重铸+点金循环）")

    if strategy == "alteration":
        if rarity == "normal":
            return require_currency("transmutation", "普通白色卡片，使用蜕变石升级为魔法")
        if rarity == "rare":
            return require_currency("scouring", "稀有黄色卡片未达标，先使用重铸石还原为普通再蜕变")
        if smart_aug and len(affix_lines) == 1 and evaluation.get("reason") != "blacklist_hit" and "augmentation" in currencies:
            return require_currency("augmentation", "当前仅 1 条词缀，使用增幅石补词")
        return require_currency("alteration", "魔法词条未达标，使用改造石重洗")

    return {
        "action": "stop",
        "stop": True,
        "stopCode": "invalid_strategy",
        "reason": f"未知洗词策略：{strategy}",
        "evaluation": evaluation,
    }
