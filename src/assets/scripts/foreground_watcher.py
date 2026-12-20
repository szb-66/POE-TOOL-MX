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
    foreground_game_state_with_pid,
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
_DEFAULT_FOREGROUND_GAME_STATE = foreground_game_state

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

    def _poll_once():
        global _last_foreground_state
        if foreground_game_state is _DEFAULT_FOREGROUND_GAME_STATE:
            game, title, reason, process_name, bounds, pid = foreground_game_state_with_pid()
        else:
            raw = foreground_game_state()
            if len(raw) >= 6:
                game, title, reason, process_name, bounds, pid = raw[:6]
            else:
                game, title, reason, process_name, bounds = raw
                pid = 0
        pid = int(pid or 0) if game else 0
        foreground_state = (game, reason, process_name, bounds, pid)
        if foreground_state != _last_foreground_state:
            _last_foreground_state = foreground_state
            emit("foreground", game=game, title=title, reason=reason, processName=process_name, bounds=bounds, pid=pid)

    watchdog = ParentWatchdog(on_exit=_stop, watch_parent_pid=True, watch_stdin=True).start()
    try:
        try:
            _poll_once()
        except BrokenPipeError:
            return 0
        except Exception as exc:
            print(f"foreground_watcher initial poll error: {exc}", file=sys.stderr, flush=True)
        while is_running:
            time.sleep(POLL_INTERVAL_SECONDS)
            if not is_running:
                break
            try:
                _poll_once()
            except BrokenPipeError:
                break
            except Exception as exc:
                print(f"foreground_watcher poll error: {exc}", file=sys.stderr, flush=True)
    finally:
        watchdog.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
