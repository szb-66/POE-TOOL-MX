#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""游戏前台监视器：轮询系统前台窗口标题，状态变化时输出结构化 EVENT 行。"""

import signal
import sys
import time
from pathlib import Path

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from poe_runtime_common import (  # noqa: E402
    GAME_WINDOW_PROCESS_NAMES,
    GAME_WINDOW_TITLES,
    ParentWatchdog,
    emit,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    foreground_game_state,
    game_window_process_names,
    game_window_title_priority,
    game_window_titles,
    inspect_window_match,
    window_bounds,
    window_matches_game,
    window_process_name,
)

POLL_INTERVAL_SECONDS = 0.25

is_running = True
_last_foreground_state = None

ensure_utf8_stdio()
enable_per_monitor_dpi_awareness()


def window_match_reason(hwnd):
    _, _, reason, process_name, _ = inspect_window_match(hwnd)
    return reason, process_name


def signal_handler(_signum, _frame):
    global is_running
    is_running = False


signal.signal(signal.SIGINT, signal_handler)
signal.signal(signal.SIGTERM, signal_handler)


def main():
    global _last_foreground_state, is_running

    def _stop(_reason=None):
        global is_running
        is_running = False

    watchdog = ParentWatchdog(on_exit=_stop, watch_parent_pid=True, watch_stdin=True).start()
    try:
        game, title, reason, process_name, bounds = foreground_game_state()
        _last_foreground_state = (game, reason, process_name, bounds)
        emit("foreground", game=game, title=title, reason=reason, processName=process_name, bounds=bounds)
        while is_running:
            time.sleep(POLL_INTERVAL_SECONDS)
            if not is_running:
                break
            game, title, reason, process_name, bounds = foreground_game_state()
            foreground_state = (game, reason, process_name, bounds)
            if foreground_state != _last_foreground_state:
                _last_foreground_state = foreground_state
                emit("foreground", game=game, title=title, reason=reason, processName=process_name, bounds=bounds)
    finally:
        watchdog.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
