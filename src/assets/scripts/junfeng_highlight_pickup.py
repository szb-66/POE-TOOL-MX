import argparse
import json
import os
import re
import sys
import time

import mss

SCRIPT_DIRECTORY = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIRECTORY not in sys.path:
    sys.path.insert(0, SCRIPT_DIRECTORY)

import bag_auto_stash_template as _bag_template  # noqa: E402
from poe_runtime_common import (  # noqa: E402
    AdaptiveHoverController,
    ensure_utf8_stdio,
    get_clipboard_sequence_number,
    resolve_adaptive_profile,
    resolve_automation_timing_mode,
)

ensure_utf8_stdio()

from stash_pickup_template import (
    capture,
    choose_layout,
    is_game_foreground,
    region_rect,
    require_game_foreground,
)
from bag_auto_stash_template import (
    InputController,
    TransferRateLimiter,
    apply_fixed_timing as apply_transfer_timing,
    apply_runtime_localization_snapshot,
    ensure_input_dependencies,
    normalize_operation_delay,
    parse_item_header,
    resolve_item_footprint,
    resolved_footprint_slots,
    transfer_pickup_item,
)
from slot_highlight_classifier import (
    DEFAULT_THRESHOLD,
    LABELS,
    classify_grid,
    default_weights_path,
    encode_png_data_url,
    extract_grid_tiles,
    load_classifier,
)


def emit(event, **payload):
    print("EVENT " + json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


def failure_details(reason, config=None):
    reason = str(reason or "")
    if reason == "game-not-foreground":
        return {"failureCode": "GAME_NOT_FOREGROUND"}
    if reason in ("calibration-missing", "layout-unrecognized"):
        return {
            "failureCode": "REGION_GEOMETRY_CHANGED",
            "configurationIssueId": "stash-grid.any",
        }
    if reason == "grid-invalid":
        return {
            "failureCode": "REGION_INVALID",
            "configurationIssueId": (
                "junfeng.grid" if isinstance(config, dict) and config.get("grid_region")
                else "stash-grid.any"
            ),
        }
    return {}


def load_json(path, fallback=None):
    try:
        with open(path, "r", encoding="utf-8") as stream:
            return json.load(stream)
    except Exception:
        return fallback


def validate_classifier(config):
    weights_path = str(config.get("weights_path") or default_weights_path())
    try:
        return load_classifier(weights_path), ""
    except Exception as exc:
        return None, str(exc) or "weights-load-failed"


def grid_tiles(image, columns, rows):
    return extract_grid_tiles(image, columns, rows, margin_ratio=0.08, order="row-major")


def group_candidates(cells):
    by_key = {(cell["column"], cell["row"]): cell for cell in cells}
    groups = []
    visited = set()
    for key in by_key:
        if key in visited:
            continue
        pending, group = [key], []
        while pending:
            current = pending.pop()
            if current in visited or current not in by_key:
                continue
            visited.add(current)
            group.append(by_key[current])
            column, row = current
            pending.extend(((column - 1, row), (column + 1, row), (column, row - 1), (column, row + 1)))
        groups.append(sorted(group, key=lambda item: item["probability"], reverse=True))
    return groups


def ordered_candidates(groups):
    return sorted(
        (candidate for group in groups for candidate in group),
        key=lambda candidate: (candidate["row"], candidate["column"]),
    )


def classify(image, config, classifier):
    grid = config.get("grid", {})
    columns, rows = int(grid.get("columns", 12)), int(grid.get("rows", 11))
    if columns <= 0 or rows <= 0:
        raise RuntimeError("grid-invalid")
    threshold = float(config.get("highlight_threshold", DEFAULT_THRESHOLD))
    enable_border_boost = bool(config.get("enable_border_boost", True))
    cells, candidates, uncertain = classify_grid(
        image,
        columns,
        rows,
        classifier,
        highlight_threshold=threshold,
        enable_border_boost=enable_border_boost,
    )
    return cells, group_candidates(candidates), uncertain


def candidate_center(rect, columns, rows, candidate):
    return (
        rect["left"] + int(round((candidate["column"] + 0.5) * rect["width"] / columns)),
        rect["top"] + int(round((candidate["row"] + 0.5) * rect["height"] / rows)),
    )


def park_cursor_position(region, rect):
    bounds = region.get("displayPhysicalBounds") if isinstance(region, dict) else None
    if isinstance(bounds, dict):
        left = int(round(float(bounds.get("left", 0))))
        top = int(round(float(bounds.get("top", 0))))
        width = int(round(float(bounds.get("width", 0))))
        height = int(round(float(bounds.get("height", 0))))
        if width > 0 and height > 0:
            margin = 12
            candidates = (
                (left + margin, top + margin),
                (left + width - margin - 1, top + margin),
                (left + margin, top + height - margin - 1),
                (left + width - margin - 1, top + height - margin - 1),
            )
            right, bottom = rect["left"] + rect["width"], rect["top"] + rect["height"]
            for position in candidates:
                if not (rect["left"] <= position[0] < right and rect["top"] <= position[1] < bottom):
                    return position
    return rect["left"] - 24, rect["top"] - 24


def _calibration_union_rect(calibration):
    if not isinstance(calibration, dict):
        return None, None
    rects = []
    sample_region = None
    for key in ("root", "folder"):
        region = calibration.get(key)
        rect = region_rect(region)
        if rect:
            rects.append(rect)
            if sample_region is None:
                sample_region = region
    if not rects:
        return None, None
    left = min(item["left"] for item in rects)
    top = min(item["top"] for item in rects)
    right = max(item["left"] + item["width"] for item in rects)
    bottom = max(item["top"] + item["height"] for item in rects)
    return sample_region, {"left": left, "top": top, "width": right - left, "height": bottom - top}


def _tooltip_settle_seconds(config):
    return max(0.08, normalize_operation_delay(config.get("operation_delay_ms")) / 1000.0)


PICKUP_TRUSTED_EMPTY_THRESHOLD = 0.98
PICKUP_TRUSTED_DIMMED_THRESHOLD = 0.65
_STACK_SIZE_RE = re.compile(r"(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]")


def _is_pickup_running():
    return bool(getattr(_bag_template, "is_running", True))


def _clear_clipboard_if_real(controller):
    if not getattr(controller, "_initialized", False):
        return
    try:
        pyperclip_mod = getattr(_bag_template, "pyperclip", None)
        if pyperclip_mod is not None:
            pyperclip_mod.copy("")
    except Exception:
        pass


def _copy_candidate_item(clipboard_controller, *, adaptive=None, clear_first=False, had_retry=False):
    if adaptive is not None:
        return clipboard_controller.copy_item_text(
            clear_first=clear_first,
            slot_expected_non_empty=True,
            had_retry=had_retry,
        )
    if clear_first:
        try:
            return clipboard_controller.copy_item_text(clear_first=True)
        except TypeError:
            pass
    return clipboard_controller.copy_item_text()


def _rehover_for_verify(clipboard_controller, target_position, config, adaptive=None):
    require_game_foreground()
    if adaptive is not None:
        return bool(clipboard_controller.move_with_delay(*target_position, adaptive.move_delay_seconds()))
    settle = max(0.04, normalize_operation_delay(config.get("operation_delay_ms")) / 1000.0)
    if hasattr(clipboard_controller, "move_with_delay"):
        return bool(clipboard_controller.move_with_delay(*target_position, settle))
    time.sleep(settle)
    require_game_foreground()
    return True


def _is_pickup_stale_duplicate(previous_text, current_text, item, footprint=None):
    if not previous_text or previous_text != current_text or not isinstance(item, dict):
        return False
    if _STACK_SIZE_RE.search(current_text):
        return False
    rarity = str(item.get("rarity") or "").casefold()
    if rarity in ("rare", "稀有", "unique", "传奇", "傳奇"):
        return True
    if isinstance(footprint, dict) and (int(footprint.get("width", 1)) > 1 or int(footprint.get("height", 1)) > 1):
        return True
    return False


def _parse_gold_frame(value, columns=None, rows=None):
    if not isinstance(value, dict):
        return None
    try:
        fc = int(value["column"])
        fr = int(value["row"])
        fw = int(value["width"])
        fh = int(value["height"])
    except (TypeError, ValueError, KeyError):
        return None
    if fw < 1 or fh < 1 or fc < 0 or fr < 0:
        return None
    if columns is not None and fc + fw > int(columns):
        return None
    if rows is not None and fr + fh > int(rows):
        return None
    return (fc, fr, fw, fh)


def _has_matching_gold_frame(candidate, footprint, columns, rows):
    if not isinstance(candidate, dict) or not isinstance(footprint, dict):
        return False
    parsed = _parse_gold_frame(candidate.get("goldFrame"), columns, rows)
    if parsed is None:
        return False
    try:
        col = int(candidate["column"])
        row = int(candidate["row"])
        width = int(footprint.get("width", 0))
        height = int(footprint.get("height", 0))
    except (TypeError, ValueError, KeyError):
        return False
    fc, fr, fw, fh = parsed
    return fw == width and fh == height and fc <= col < fc + fw and fr <= row < fr + fh


def _build_initial_ambiguous_slots(cells, candidate_keys, uncertain):
    ambiguous_slots = set()
    for cell in cells:
        key = (cell["column"], cell["row"])
        if key in candidate_keys:
            continue
        decision = cell.get("decision")
        if decision == "uncertain":
            ambiguous_slots.add(key)
            continue
        label = cell.get("label")
        if label == "empty":
            # 低置信空格（例如多格物品偏暗左上角被误判为空）纳入阻断集，高置信空格 (>=0.98) 放行。
            if "probability" in cell and float(cell.get("probability", 1.0)) < PICKUP_TRUSTED_EMPTY_THRESHOLD:
                ambiguous_slots.add(key)
            continue
        if (
            label == "dimmed"
            and bool(cell.get("searchMode"))
            and not bool(cell.get("borderSuppressed"))
            and float(cell.get("probability", 0.0)) >= PICKUP_TRUSTED_DIMMED_THRESHOLD
        ):
            # 搜索过滤模式下仅非抑制且高置信真灰暗格 (>=0.65) 豁免阻断；
            # 被抑制格 (borderSuppressed=True) 或低置信 dimmed 必须留在 ambiguous_slots 中。
            continue
        ambiguous_slots.add(key)
    ambiguous_slots.update((cell["column"], cell["row"]) for cell in uncertain)
    return ambiguous_slots


def _collect_search_dimmed_slots(cells, candidate_keys):
    return {
        (cell["column"], cell["row"])
        for cell in cells
        if (cell["column"], cell["row"]) not in candidate_keys and cell.get("label") == "dimmed"
    }


def _covered_by_prior_unresolved(candidate, unresolved_transferred_frames, columns, rows):
    """仅当候选格与先前未解析大件属于同一个闭合金框 goldFrame 时，才确认为同一物品残余格并豁免阻断。"""
    if not unresolved_transferred_frames or not isinstance(candidate, dict):
        return False
    frame = _parse_gold_frame(candidate.get("goldFrame"), columns, rows)
    if frame is None:
        return False
    try:
        col = int(candidate["column"])
        row = int(candidate["row"])
    except (TypeError, ValueError, KeyError):
        return False
    fc, fr, fw, fh = frame
    if not (fc <= col < fc + fw and fr <= row < fr + fh):
        return False
    return frame in unresolved_transferred_frames


def resolve_pickup_footprint_slots(
    candidate, footprint, candidates, ambiguous_slots, columns, rows, *, search_dimmed_slots=None
):
    """解析取件物品可安全跳过的占位格；无法可靠确定左上角、金框冲突或尺寸越界时保守返回空集（回退 1×1）。"""
    if not footprint or not isinstance(candidate, dict):
        return set()
    try:
        width = int(footprint.get("width", 0))
        height = int(footprint.get("height", 0))
        col = int(candidate["column"])
        row = int(candidate["row"])
        max_cols = int(columns)
        max_rows = int(rows)
    except (TypeError, ValueError, KeyError):
        return set()
    if width < 1 or height < 1 or max_cols <= 0 or max_rows <= 0:
        return set()
    if not (0 <= col < max_cols and 0 <= row < max_rows):
        return set()

    raw_gold_frame = candidate.get("goldFrame")
    own_frame = _parse_gold_frame(raw_gold_frame, max_cols, max_rows)

    # 1. 双证据快路径与金框冲突阻断：
    #    搜索模式闭合金框与双服物品目录占位宽高完全一致时直接锁定；
    #    若存在闭合金框但与多格底材尺寸矛盾（如内部反光错切），立即保守回退 1×1，严禁穿透到步骤 2。
    if isinstance(raw_gold_frame, dict):
        if own_frame is not None:
            fc, fr, fw, fh = own_frame
            if fw == width and fh == height and fc <= col < fc + fw and fr <= row < fr + fh:
                return {
                    (fc + dx, fr + dy)
                    for dx in range(fw)
                    for dy in range(fh)
                }
        if width > 1 or height > 1:
            return set()

    # 2. 边界夹紧保护：锚点矩形超出网格右/下边界时，说明当前格并非左上角，保守回退 1×1。
    if col + width > max_cols or row + height > max_rows:
        return set()

    effective_ambiguous = set(ambiguous_slots or ())
    if (width > 1 or height > 1) and bool(candidate.get("searchMode")) and search_dimmed_slots:
        # 搜索模式下缺少匹配闭合金框的多格物品不豁免 dimmed 前驱，防止破边暗左上角误侵占右侧邻格。
        effective_ambiguous.update(search_dimmed_slots)

    slots = resolved_footprint_slots(
        candidate, {"width": width, "height": height}, candidates, effective_ambiguous
    )
    if not slots:
        return set()

    candidate_by_key = {(entry["column"], entry["row"]): entry for entry in candidates}
    clamped = set()
    for (x, y) in slots:
        if not (0 <= x < max_cols and 0 <= y < max_rows):
            return set()
        if (x, y) != (col, row):
            other = candidate_by_key.get((x, y))
            other_frame = _parse_gold_frame(other.get("goldFrame"), max_cols, max_rows) if isinstance(other, dict) else None
            if other_frame is not None:
                oc, or_, ow, oh = other_frame
                if not (oc <= col < oc + ow and or_ <= row < or_ + oh):
                    return set()
                if own_frame is not None and other_frame != own_frame:
                    return set()
        clamped.add((x, y))
    return clamped


def run(config, preview=False):
    apply_runtime_localization_snapshot(config)
    if not is_game_foreground():
        raise RuntimeError("game-not-foreground")
    ensure_input_dependencies()
    classifier, model_error = validate_classifier(config)
    from pynput.mouse import Controller as MouseController
    mouse = MouseController()
    with mss.MSS() as grabber:
        grid_region = config.get("grid_region")
        rect = region_rect(grid_region)
        layout_metadata = {}
        already_parked = False
        if rect:
            grid = config.get("grid", {})
            columns, rows = int(grid.get("columns", 12)), int(grid.get("rows", 11))
        else:
            cal_region, union_rect = _calibration_union_rect(config.get("calibration", {}))
            if union_rect:
                mouse.position = park_cursor_position(cal_region, union_rect)
                time.sleep(_tooltip_settle_seconds(config))
                require_game_foreground()
                already_parked = True
            layout = choose_layout(
                config.get("calibration", {}),
                grabber,
                float(config.get("layout_confidence", 1.15)),
            )
            rect = layout["rect"]
            columns = rows = int(layout["columns"])
            selected_region = config.get("calibration", {}).get(layout["calibration"], {})
            grid_region = selected_region.copy() if isinstance(selected_region, dict) else {}
            grid_region.update({
                "left": rect["left"],
                "top": rect["top"],
                "right": rect["left"] + rect["width"],
                "bottom": rect["top"] + rect["height"],
            })
            layout_metadata = {
                "layout": columns,
                "calibration": layout["calibration"],
                "confidence": round(float(layout["confidence"]), 3),
            }
        if columns <= 0 or rows <= 0:
            raise RuntimeError("grid-invalid")
        config = {**config, "grid_region": grid_region, "grid": {"columns": columns, "rows": rows}}
        if not already_parked:
            park_position = park_cursor_position(config.get("grid_region", {}), rect)
            mouse.position = park_position
            time.sleep(normalize_operation_delay(config.get("operation_delay_ms")) / 1000.0)
            require_game_foreground()
        image = capture(rect, grabber)
        if classifier is None:
            cells = [
                {
                    "column": tile["column"],
                    "row": tile["row"],
                    "label": "unknown",
                    "probability": 0.0,
                    "highlightProbability": 0.0,
                    "calibrated": False,
                    "borderBoosted": False,
                    "modelVersion": "",
                }
                for tile in grid_tiles(image, columns, rows)
            ]
            if preview:
                raw_url = encode_png_data_url(image)
                emit(
                    "preview",
                    modelReady=False,
                    modelError=model_error,
                    modelVersion="",
                    cells=cells,
                    candidateItems=0,
                    uncertainCells=columns * rows,
                    imageDataUrl=raw_url,
                    rawImageDataUrl=raw_url,
                    **layout_metadata,
                )
                return 0
            emit(
                "aborted",
                reason=model_error,
                modelVersion="",
                candidateItems=0,
                remainingItems=0,
                pickedItems=0,
                uncertainCells=columns * rows,
                **layout_metadata,
            )
            return 2

        cells, groups, uncertain = classify(image, config, classifier)
        common = {
            "modelVersion": classifier.version,
            "candidateItems": len(groups),
            "uncertainCells": len(uncertain),
            **layout_metadata,
        }
        if preview:
            raw_url = encode_png_data_url(image)
            emit(
                "preview",
                modelReady=True,
                cells=cells,
                candidates=[group[0] for group in groups],
                imageDataUrl=raw_url,
                rawImageDataUrl=raw_url,
                **common,
            )
            return 0
        if uncertain and bool(config.get("abort_on_uncertain", True)):
            emit("aborted", reason="uncertain-cells", remainingItems=len(groups), pickedItems=0, **common)
            return 2
        if not groups:
            emit("completed", reason="no-candidates", remainingItems=0, pickedItems=0, **common)
            return 0

        apply_transfer_timing(config)
        clipboard_controller = InputController(config)
        automation_timing_mode = resolve_automation_timing_mode(config, default="manual")
        env_key, adaptive_profile = resolve_adaptive_profile(config)
        op_type = str(config.get("operation_type") or "pickup")
        adaptive = None
        if automation_timing_mode == "auto" and getattr(clipboard_controller, "_initialized", False):
            fixed_cfg = config.get("fixed_timing") if isinstance(config.get("fixed_timing"), dict) else {}
            adaptive = AdaptiveHoverController(
                operation_delay_ms=normalize_operation_delay(config.get("operation_delay_ms")),
                clipboard_confirm_ms=float(fixed_cfg.get("clipboard_confirm_ms", 10)),
                adaptive_profile=adaptive_profile,
                min_move_delay_ms=8.0,
                conservative_physical=True,
            )
            clipboard_controller.adaptive_controller = adaptive
            clipboard_controller.rate_limiter = TransferRateLimiter()
        candidates = ordered_candidates(groups)
        candidate_keys = {(candidate["column"], candidate["row"]) for candidate in candidates}
        resolved_slots = set()
        unresolved_transferred_frames = set()
        ambiguous_slots = _build_initial_ambiguous_slots(cells, candidate_keys, uncertain)
        search_dimmed_slots = _collect_search_dimmed_slots(cells, candidate_keys)
        item_footprints = config.get("item_footprints", {})
        common["candidateItems"] = len(candidates)
        picked = 0
        last_copied_text = ""
        clipboard_needs_clear = True
        previous_slot_empty_timeout = False
        try:
            _clear_clipboard_if_real(clipboard_controller)
            emit("started", remainingItems=len(candidates), pickedItems=0, **common)
            for index, candidate in enumerate(candidates):
                if not _is_pickup_running():
                    emit(
                        "aborted",
                        reason="user-stopped",
                        remainingItems=len(candidates) - index,
                        pickedItems=picked,
                        **common,
                    )
                    return 2
                candidate_key = (candidate["column"], candidate["row"])
                if candidate_key in resolved_slots:
                    emit(
                        "progress",
                        currentIndex=index + 1,
                        remainingItems=len(candidates) - index - 1,
                        pickedItems=picked,
                        skipped=True,
                        **common,
                    )
                    continue
                require_game_foreground()
                target_position = candidate_center(rect, columns, rows, candidate)
                if not clipboard_controller.move(*target_position):
                    emit(
                        "aborted",
                        reason="game-not-foreground",
                        remainingItems=len(candidates) - index,
                        pickedItems=picked,
                        **common,
                    )
                    return 2
                use_clear_first = (
                    (clipboard_needs_clear or get_clipboard_sequence_number() is None)
                    if adaptive is not None
                    else True
                )
                before_status, item_text = _copy_candidate_item(
                    clipboard_controller,
                    adaptive=adaptive,
                    clear_first=use_clear_first,
                )
                if adaptive is not None and before_status == "empty":
                    adaptive.record_anomaly("pickup-copy-miss")
                    require_game_foreground()
                    if not clipboard_controller.move_with_delay(*target_position, adaptive.move_delay_seconds()):
                        emit(
                            "aborted",
                            reason="game-not-foreground",
                            remainingItems=len(candidates) - index,
                            pickedItems=picked,
                            **common,
                        )
                        return 2
                    before_status, item_text = _copy_candidate_item(
                        clipboard_controller,
                        adaptive=adaptive,
                        clear_first=True,
                        had_retry=True,
                    )
                item = parse_item_header(item_text) if before_status == "copied" else None
                footprint = resolve_item_footprint(item, item_footprints) if item is not None else None
                if (
                    before_status == "copied"
                    and item is not None
                    and _is_pickup_stale_duplicate(last_copied_text, item_text, item, footprint)
                ):
                    if adaptive is not None:
                        adaptive.record_anomaly("stale-hover-duplicate")
                    if not _rehover_for_verify(clipboard_controller, target_position, config, adaptive=adaptive):
                        emit(
                            "aborted",
                            reason="game-not-foreground",
                            remainingItems=len(candidates) - index,
                            pickedItems=picked,
                            **common,
                        )
                        return 2
                    before_status, item_text = _copy_candidate_item(
                        clipboard_controller,
                        adaptive=adaptive,
                        clear_first=True,
                        had_retry=True,
                    )
                    item = parse_item_header(item_text) if before_status == "copied" else None
                    footprint = resolve_item_footprint(item, item_footprints) if item is not None else None
                elif (
                    previous_slot_empty_timeout
                    and before_status == "copied"
                    and isinstance(footprint, dict)
                    and (int(footprint.get("width", 1)) > 1 or int(footprint.get("height", 1)) > 1)
                    and not _has_matching_gold_frame(candidate, footprint, columns, rows)
                ):
                    # 上一格 Ctrl+C 超时判空后，若当前格读到无匹配金框的多格装备，做一次 clear_first 复核以排除前格迟到写回串读。
                    first_text = item_text
                    if not _rehover_for_verify(clipboard_controller, target_position, config, adaptive=adaptive):
                        emit(
                            "aborted",
                            reason="game-not-foreground",
                            remainingItems=len(candidates) - index,
                            pickedItems=picked,
                            **common,
                        )
                        return 2
                    verify_status, verify_text = _copy_candidate_item(
                        clipboard_controller,
                        adaptive=adaptive,
                        clear_first=True,
                        had_retry=True,
                    )
                    if verify_status != "copied" or verify_text != first_text:
                        if adaptive is not None:
                            adaptive.record_anomaly("stale-hover-duplicate")
                        before_status, item_text = verify_status, verify_text
                        item = parse_item_header(item_text) if before_status == "copied" else None
                        footprint = resolve_item_footprint(item, item_footprints) if item is not None else None
                if before_status == "empty":
                    clipboard_needs_clear = True
                    previous_slot_empty_timeout = True
                    if not _covered_by_prior_unresolved(candidate, unresolved_transferred_frames, columns, rows):
                        ambiguous_slots.add(candidate_key)
                    emit(
                        "progress",
                        currentIndex=index + 1,
                        remainingItems=len(candidates) - index - 1,
                        pickedItems=picked,
                        skipped=True,
                        **common,
                    )
                    continue
                if before_status != "copied":
                    emit(
                        "aborted",
                        reason="transfer-unconfirmed",
                        remainingItems=len(candidates) - index,
                        pickedItems=picked,
                        **common,
                    )
                    return 2
                footprint_slots = resolve_pickup_footprint_slots(
                    candidate,
                    footprint,
                    candidates,
                    ambiguous_slots,
                    columns,
                    rows,
                    search_dimmed_slots=search_dimmed_slots,
                )
                transferred, reason = transfer_pickup_item(clipboard_controller)
                if not transferred:
                    emit(
                        "aborted",
                        reason=reason,
                        remainingItems=len(candidates) - index,
                        pickedItems=picked,
                        **common,
                    )
                    return 2
                last_copied_text = item_text
                clipboard_needs_clear = False
                previous_slot_empty_timeout = False
                if footprint_slots:
                    resolved_slots.update(footprint_slots)
                else:
                    resolved_slots.add(candidate_key)
                    unresolved_frame = _parse_gold_frame(candidate.get("goldFrame"), columns, rows)
                    if unresolved_frame is not None:
                        unresolved_transferred_frames.add(unresolved_frame)
                picked += 1
                emit(
                    "progress",
                    currentIndex=index + 1,
                    remainingItems=len(candidates) - index - 1,
                    pickedItems=picked,
                    **common,
                )
            speed_summary = adaptive.summary(env_key, slot_count=picked, operationType=op_type) if adaptive is not None else None
            extra_done = {"speedProfileSummary": speed_summary} if speed_summary else {}
            emit("completed", reason="completed", remainingItems=0, pickedItems=picked, **common, **extra_done)
            return 0
        finally:
            clipboard_controller.release_all()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    config = None
    try:
        config = load_json(args.config)
        if not isinstance(config, dict):
            raise RuntimeError("config-invalid")
        return run(config, args.preview)
    except Exception as exc:
        reason = str(exc)
        emit("error", reason=reason, **failure_details(reason, config))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
