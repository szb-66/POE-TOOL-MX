#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""浮窗外部左键点击监听脚本：检测鼠标左键按下并输出事件，随父进程退出自动终止。"""

import json
import sys
import time
from pathlib import Path

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from poe_runtime_common import (  # noqa: E402
    ParentWatchdog,
    ensure_utf8_stdio,
    get_win32_api,
)

VK_LBUTTON = 0x01


def main():
    ensure_utf8_stdio()
    if sys.platform != "win32":
        return 0
    api = get_win32_api()
    running = True

    def _stop(_reason=None):
        nonlocal running
        running = False

    watchdog = ParentWatchdog(on_exit=_stop, watch_parent_pid=True, watch_stdin=True).start()
    try:
        previous = False
        while running:
            pressed = bool(api.user32.GetAsyncKeyState(VK_LBUTTON) & 0x8000)
            if pressed and not previous:
                print(json.dumps({"event": "click"}), flush=True)
            previous = pressed
            time.sleep(0.015)
    finally:
        watchdog.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
