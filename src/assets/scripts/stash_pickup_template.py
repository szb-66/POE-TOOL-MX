#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""仓库页自动拾取网格布局检测与截图工具。"""

import sys
from pathlib import Path

import mss
import numpy as np

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from poe_runtime_common import (  # noqa: E402
    GAME_WINDOW_PROCESS_NAMES,
    GAME_WINDOW_TITLES,
    capture_region_bgr,
    ensure_utf8_stdio,
    game_window_process_names,
    game_window_title_priority,
    game_window_titles,
    is_game_foreground,
    require_game_foreground,
    window_matches_game,
    window_process_name,
)

ensure_utf8_stdio()

MODIFIER_SETTLE_SECONDS = 0.02
KEY_HOLD_SECONDS = 0.015
BUTTON_HOLD_SECONDS = 0.015
RELEASE_SETTLE_SECONDS = 0.01
PATCH_VERIFY_SECONDS = 0.01
FOCUS_ACTIVATION_MIN_SECONDS = 0.2
FOREGROUND_POLL_INTERVAL_SECONDS = 0.05


def apply_fixed_timing(config):
    global MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS
    global RELEASE_SETTLE_SECONDS, PATCH_VERIFY_SECONDS
    timing = config.get("fixed_timing", {}) if isinstance(config, dict) else {}
    MODIFIER_SETTLE_SECONDS = float(timing.get("modifier_settle_ms", 20)) / 1000.0
    KEY_HOLD_SECONDS = float(timing.get("key_hold_ms", 15)) / 1000.0
    BUTTON_HOLD_SECONDS = float(timing.get("button_hold_ms", 15)) / 1000.0
    RELEASE_SETTLE_SECONDS = float(timing.get("release_settle_ms", 10)) / 1000.0
    PATCH_VERIFY_SECONDS = float(timing.get("patch_verify_ms", 10)) / 1000.0


def region_rect(value):
    if not value:
        return None
    left, top, right, bottom = (int(round(float(value.get(k, 0)))) for k in ("left", "top", "right", "bottom"))
    if right <= left or bottom <= top:
        return None
    return {"left": left, "top": top, "width": right - left, "height": bottom - top}


def capture(rect, grabber=None):
    if grabber is not None:
        return capture_region_bgr(rect, grabber=grabber)
    with mss.mss() as source:
        return capture_region_bgr(rect, grabber=source)


def _to_gray_f32(image):
    bgr = image[:, :, :3].astype(np.float32)
    return 0.114 * bgr[:, :, 0] + 0.587 * bgr[:, :, 1] + 0.299 * bgr[:, :, 2]


def grid_edge_projections(image, gray=None):
    gray_f32 = _to_gray_f32(image) if gray is None else gray
    gx = np.mean(np.abs(np.diff(gray_f32, axis=1)), axis=0)
    gy = np.mean(np.abs(np.diff(gray_f32, axis=0)), axis=1)
    return gx, gy


def grid_structure_projections(image, gray=None):
    gray_f32 = _to_gray_f32(image) if gray is None else gray
    dx = np.abs(np.diff(gray_f32, axis=1))
    dy = np.abs(np.diff(gray_f32, axis=0))
    kx = min(dx.shape[0] - 1, max(0, int(round(0.40 * (dx.shape[0] - 1)))))
    ky = min(dy.shape[1] - 1, max(0, int(round(0.40 * (dy.shape[1] - 1)))))
    gx = np.partition(dx, kx, axis=0)[kx, :]
    gy = np.partition(dy, ky, axis=1)[:, ky]
    return gx, gy


def axis_lag_correlation(projection, target_period, tolerance=0.1):
    centered = projection.astype(np.float64) - float(np.mean(projection))
    start = max(1, int(round(target_period * (1.0 - tolerance))))
    end = min(len(centered) - 1, int(round(target_period * (1.0 + tolerance))))
    best = -1.0
    for lag in range(start, end + 1):
        before, after = centered[:-lag], centered[lag:]
        denominator = float(np.linalg.norm(before) * np.linalg.norm(after))
        if denominator > 1e-6:
            best = max(best, float(np.dot(before, after) / denominator))
    return max(0.0, best)


def fine_grid_correlation(image, structure_projections=None):
    gx, gy = grid_structure_projections(image) if structure_projections is None else structure_projections
    horizontal = axis_lag_correlation(gx, image.shape[1] / 24.0)
    vertical = axis_lag_correlation(gy, image.shape[0] / 24.0)
    return min(horizontal, vertical)


def structure_alignment_confidence(image, columns, structure_projections=None):
    gx, gy = grid_structure_projections(image) if structure_projections is None else structure_projections
    axis_scores = []
    for projection, length in ((gx, image.shape[1]), (gy, image.shape[0])):
        radius = max(2, int(round((length / columns) * 0.06)))
        strengths = []
        for index in range(1, columns):
            position = int(round(index * length / columns))
            window = projection[max(0, position - radius):min(len(projection), position + radius + 1)]
            strengths.append(float(np.max(window)) if len(window) else 0.0)
        keep = max(1, int(len(strengths) * 0.8))
        baseline = max(1.0, float(np.median(projection)))
        axis_scores.append(float(np.mean(np.sort(strengths)[:keep])) / baseline)
    return float(np.sqrt(axis_scores[0] * axis_scores[1])) if len(axis_scores) == 2 else 0.0


def axis_periodicity_confidence(projection, length, columns):
    if len(projection) < columns * 2:
        return 0.0
    target_period = float(length) / columns
    positions = np.arange(len(projection), dtype=np.float32)
    best = 0.0
    for period in np.linspace(target_period * 0.94, target_period * 1.06, 25):
        bins = max(6, int(round(period)))
        phases = np.rint((np.mod(positions, period) / period) * (bins - 1)).astype(np.int32)
        totals = np.bincount(phases, weights=projection, minlength=bins)
        counts = np.bincount(phases, minlength=bins)
        folded = totals / np.maximum(counts, 1)
        radius = max(1, int(round(bins * 0.06)))
        wrapped = np.concatenate((folded[-radius:], folded, folded[:radius]))
        kernel = np.full(radius * 2 + 1, 1.0 / (radius * 2 + 1))
        smoothed = np.convolve(wrapped, kernel, mode="same")[radius:-radius]
        confidence = float(np.max(smoothed) / (np.median(smoothed) + 1e-6))
        best = max(best, confidence)
    return best


def grid_confidence(image, columns, edge_projections=None):
    gx, gy = grid_edge_projections(image) if edge_projections is None else edge_projections
    horizontal = axis_periodicity_confidence(gx, image.shape[1], columns)
    vertical = axis_periodicity_confidence(gy, image.shape[0], columns)
    return min(horizontal, vertical)


def detect_grid_layout(image, edge_projections=None, structure_projections=None):
    edge_proj = grid_edge_projections(image) if edge_projections is None else edge_projections
    struct_proj = grid_structure_projections(image) if structure_projections is None else structure_projections
    periodic = {columns: grid_confidence(image, columns, edge_proj) for columns in (12, 24)}
    columns = 24 if fine_grid_correlation(image, struct_proj) >= 0.2 else 12
    return columns, periodic[columns]


def choose_layout(calibration, grabber=None, minimum_confidence=1.15):
    choices = []
    for key in ("root", "folder"):
        rect = region_rect((calibration or {}).get(key))
        if not rect:
            continue
        image = capture(rect, grabber)
        gray = _to_gray_f32(image)
        edge_proj = grid_edge_projections(image, gray)
        struct_proj = grid_structure_projections(image, gray)
        columns, confidence = detect_grid_layout(image, edge_proj, struct_proj)
        alignment = structure_alignment_confidence(image, columns, struct_proj)
        selection_score = confidence * max(alignment, 0.25)
        choices.append((selection_score, confidence, key, columns, rect, image))
    if not choices:
        raise RuntimeError("calibration-missing")
    best = max(choices, key=lambda item: item[0])
    if best[1] < minimum_confidence:
        raise RuntimeError("layout-unrecognized")
    return {"confidence": best[1], "calibration": best[2], "columns": best[3], "rect": best[4], "image": best[5]}
