import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOCK_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'item759-electron-'))

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: 'mock:electron-item759' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:electron-item759') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export const app = {
            isPackaged: false,
            getPath: () => ${JSON.stringify(MOCK_USER_DATA_DIR)},
            getAppPath: () => ${JSON.stringify(ROOT)}
          }
          export const ipcMain = {
            handle: () => {},
            removeHandler: () => {},
            on: () => {}
          }
          export const screen = {
            getAllDisplays: () => [],
            dipToScreenPoint: (p) => p,
            getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
          }
          export default { app, ipcMain, screen }
        `
      }
    }
    return nextLoad(url, context)
  }
})

const {
  buildMechanicStopTelemetryPayload,
  inferMechanicKindFromStatus
} = await import('../electron/modules/ipc/combat.js')
const { ErrorDiagnosticsReporter } = await import('../electron/modules/telemetry/errorDiagnosticsReporter.js')

const SCRIPTS_DIR = path.join(ROOT, 'src', 'assets', 'scripts')

function resolveTestPython() {
  if (process.env.POE_TEST_PYTHON && fs.existsSync(process.env.POE_TEST_PYTHON)) {
    return process.env.POE_TEST_PYTHON
  }
  const candidates = [
    path.join(ROOT, '.runtime/python-runtime/python.exe'),
    path.resolve(ROOT, '../.runtime/python-runtime/python.exe')
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  try {
    const gitCommonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: ROOT,
      encoding: 'utf8'
    }).trim()
    const mainRoot = path.resolve(ROOT, gitCommonDir, '..')
    const mainPy = path.join(mainRoot, '.runtime/python-runtime/python.exe')
    if (fs.existsSync(mainPy)) return mainPy
  } catch {
    // ignore
  }
  return 'python'
}

const PYTHON_EXE = resolveTestPython()

test.after(() => {
  fs.rmSync(MOCK_USER_DATA_DIR, { recursive: true, force: true })
})

function runPy(code) {
  const preamble = `import sys\nsys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})\n`
  return execFileSync(PYTHON_EXE, ['-c', preamble + code], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    },
    maxBuffer: 10 * 1024 * 1024
  })
}

test('Item 759 #1 & #5: 亮透底庄园卡 <=64 兜底、body_dark>=0.22 对齐、稳态自适应上限 <=62、标题白名单与蜕变石种子', () => {
  const out = runPy(`
import json
import cv2
import numpy as np
import map_mechanic_vision as v

# 1. 标题白名单扩展与蜕变石种子
assert "transmutation" in v._PROPOSAL_TEMPLATE_KEYS, v._PROPOSAL_TEMPLATE_KEYS
for sample in ("活性根须", "野性灌木", "神圣植物", "神聖植物", "命能", "花苞", "花蕾", "藤蔓", "Sacred Flora"):
    assert v._MECHANIC_TITLE_POSITIVE_RE.search(sample), f"title regex missed: {sample}"

# 2. 构造 1920x1080 亮透底庄园卡（正文底色 BGR=(52, 56, 54)，max_ch=56 > 44 且 <= 64）
W, H = 1920, 1080
img = np.full((H, W, 3), (98, 128, 102), dtype=np.uint8)
cx, cy, cw, hdr_h, body_h = 720, 320, 440, 36, 150
by1, by2 = cy + hdr_h, cy + hdr_h + body_h
# 金色稀有标题栏 + 亮边框
cv2.rectangle(img, (cx, cy), (cx + cw, by1), (36, 62, 74), -1)
cv2.rectangle(img, (cx, cy), (cx + cw, by1), (95, 200, 235), 3)
# 亮透底正文盒 (max_ch=56) + 蓝色词缀行条 + 正文底边细框
cv2.rectangle(img, (cx, by1), (cx + cw, by2), (52, 56, 54), -1)
cv2.rectangle(img, (cx, by1), (cx + cw, by2), (110, 118, 114), 1)
for r_idx in range(3):
    ty = by1 + 24 + r_idx * 36
    cv2.rectangle(img, (cx + 46, ty), (cx + cw - 46, ty + 14), (250, 140, 140), -1)
# 贴上混沌石图标在托盘区
templates = {k: art for k, _n, art in v.load_currency_templates()}
art = templates["chaos"]
icon_h = 38
icon_w = int(round(icon_h * art.shape[1] / art.shape[0]))
scaled = cv2.resize(art, (icon_w, icon_h), interpolation=cv2.INTER_AREA)
ix = cx + (cw - icon_w) // 2
iy = by2 + 12
cv2.rectangle(img, (ix - 5, iy - 5), (ix + icon_w + 5, iy + icon_h + 5), (14, 14, 16), -1)
alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
roi = img[iy:iy + icon_h, ix:ix + icon_w].astype(np.float32)
img[iy:iy + icon_h, ix:ix + icon_w] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))

seed_pt = (ix + icon_w // 2, iy + icon_h // 2)
# 2a. allow_bright_fallback=False 时 44 档拦截；True 时 64 档放行并命中卡片
denied = v._refine_card_above_tray_seed(img, seed_pt, roi_offset=(0, 0), full_frame_size=(W, H), allow_bright_fallback=False)
allowed = v._refine_card_above_tray_seed(img, seed_pt, roi_offset=(0, 0), full_frame_size=(W, H), allow_bright_fallback=True)
assert len(denied) == 0, f"expected 0 without bright fallback, got {len(denied)}"
assert len(allowed) >= 1, "expected bright-translucent harvest card to pass 64-tier refinement"

# 2b. _verify_card_candidate_joint 对齐 body_dark >= 0.22（0.24 不因 body_dark 被拒；0.18 仍被拒）
card = allowed[0]
card_low = {**card, "headerQuality": {**card["headerQuality"], "bodyDarkRatio": 0.18}}
verdict_low, _ = v._verify_card_candidate_joint(img, card_low, full_w=W, full_h=H, verify_identity=False)
assert verdict_low == "rejected", verdict_low
card_fx = {**card, "headerQuality": {**card["headerQuality"], "bodyDarkRatio": 0.24}}
verdict_fx, _ = v._verify_card_candidate_joint(img, card_fx, full_w=W, full_h=H, verify_identity=False)
assert verdict_fx == "qualified", f"expected fx bodyDarkRatio=0.24 to qualify, got {verdict_fx}"

# 2c. predict_and_verify_steady_card 亮透底正文 (max_ch=56) 正常稳态预测通过
steady_state = {
    "cardCx": cx + cw / 2.0,
    "cardBottom": float(by2),
    "trayY": float(iy + icon_h / 2.0),
    "iconSize": icon_h,
}
steady_res = v.predict_and_verify_steady_card(img, steady_state, roi_offset=(0, 0), full_frame_size=(W, H))
assert isinstance(steady_res, dict) and steady_res.get("status") == "ok" and steady_res.get("card", {}).get("cardRegion"), steady_res

# 2d. L2 无种子 ROI 路径：移除混沌石模板命中（传空 asset_dir 强制走无种子几何路径）验证亮透底庄园卡可通过 <=64 早筛并定位
img_noseed = img.copy()
img_noseed[iy - 6 : iy + icon_h + 6, ix - 6 : ix + icon_w + 6] = (98, 128, 102)
# 补一条暗槽供 geom_header_slot 提名，无真实通货图标
cv2.rectangle(img_noseed, (ix - 6, iy - 4), (ix + icon_w + 6, iy + icon_h + 4), (20, 20, 22), -1)
prop_res = v.propose_card_rois_540p(img_noseed, full_frame_size=(W, H))
noseed_props = [p for p in (prop_res.get("proposals") or []) if p.get("seedPoint") is None]
assert len(noseed_props) >= 1, f"expected unseeded proposal on bright card: {prop_res.get('proposals')}"

print(json.dumps({"ok": True, "refinedCount": len(allowed), "steadyCard": steady_res["card"]["cardRegion"], "noseedCount": len(noseed_props)}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.ok(parsed.refinedCount >= 1)
})

test('Item 759 #2: 正文 green_bar 形态学过滤仅屏蔽细长绿血条，保护染色补丁绿字与庄园绿地透底', () => {
  const out = runPy(`
import json
import cv2
import numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as r

# 1. 真召唤物细长绿血条（200x8 实心绿带）-> 判为 green_bar 并屏蔽
body_bar = np.full((140, 380, 3), (12, 12, 12), dtype=np.uint8)
cv2.rectangle(body_bar, (60, 44), (260, 51), (42, 200, 54), -1)
masks_bar = v._compute_body_color_masks(body_bar, ref_height=1080)
assert int(np.count_nonzero(masks_bar["green_bar"])) >= 1200, "real green health bar must be masked"
assert int(np.count_nonzero(masks_bar["green_text"])) == 0

# 2. 染色补丁绿字（镂空细笔画文字，无 14x2 实心长横条）-> 不判 green_bar，纳入 special_color_text / body_text_union
body_gtext = np.full((140, 380, 3), (12, 12, 12), dtype=np.uint8)
cv2.putText(body_gtext, "EXTRA 85% LIFEFORCE", (24, 72), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (45, 210, 55), 1, cv2.LINE_AA)
masks_gtext = v._compute_body_color_masks(body_gtext, ref_height=1080)
assert int(np.count_nonzero(masks_gtext["green_bar"])) == 0, "colored-patch green text must NOT be masked as green_bar"
assert int(np.count_nonzero(masks_gtext["green_text"])) >= 120
assert int(np.count_nonzero(masks_gtext["special_color_text"])) >= 120
assert int(np.count_nonzero(masks_gtext["body_text_union"])) >= 120

# 3. 庄园绿地透底大片非细长绿块（高 44px、宽 56px，超过 max_bar_h 且不满足细长比）-> 不判 green_bar
body_grass = np.full((140, 380, 3), (12, 12, 12), dtype=np.uint8)
cv2.rectangle(body_grass, (100, 40), (156, 84), (48, 130, 54), -1)
masks_grass = v._compute_body_color_masks(body_grass, ref_height=1080)
assert int(np.count_nonzero(masks_grass["green_bar"])) == 0, "large square-ish grass patch must NOT be masked as green_bar"

# 4. 重绘探针 _compute_body_repaint_thumb：绿血条横穿不引起假重绘，绿字变化能准确检出重绘
base_patch = np.full((120, 340, 3), (12, 12, 12), dtype=np.uint8)
cv2.putText(base_patch, "MOD A 42%", (24, 56), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (45, 210, 55), 1, cv2.LINE_AA)
patch_with_bar = base_patch.copy()
cv2.rectangle(patch_with_bar, (50, 88), (270, 95), (42, 200, 54), -1)
patch_new_gtext = np.full((120, 340, 3), (12, 12, 12), dtype=np.uint8)
cv2.putText(patch_new_gtext, "RARITY 168% EXTRA", (18, 86), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (45, 210, 55), 1, cv2.LINE_AA)

t_base = r._compute_body_repaint_thumb(base_patch)
t_bar = r._compute_body_repaint_thumb(patch_with_bar)
t_new = r._compute_body_repaint_thumb(patch_new_gtext)
diff_bar = float(np.mean(np.abs(t_bar - t_base)))
diff_new = float(np.mean(np.abs(t_new - t_base)))
assert diff_bar < 0.5, f"green health bar should not trigger repaint diff: {diff_bar}"
assert diff_new > 3.0, f"green text change must trigger repaint diff: {diff_new}"

print(json.dumps({"ok": True, "diffBar": round(diff_bar, 3), "diffNew": round(diff_new, 3)}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Item 759 #3 & #5: 重绘假唤醒不短路 RTT 保护与 stagnant_streak，且首击 frame_ttl_ms=2200ms', () => {
  const out = runPy(`
import json
import threading
import time
import numpy as np
import map_mechanic_roller as mmr

assert mmr.DEFAULT_FRAME_TTL_MS == 1200.0
assert mmr.FIRST_CLICK_FRAME_TTL_MS == 2200.0

bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
preset = {
    "strategy": "chaos",
    "targetGroups": [
        {"name": "目标", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 90}]}
    ],
    "blacklist": [],
}

def make_obs(affixes):
    return {
        "found": True,
        "rarity": "rare",
        "unidentified": False,
        "corrupted": False,
        "detectedLanguage": "zh-CN",
        "titleLines": ["鲜活根须"],
        "guardLines": ["由神圣动物守卫"],
        "statusLines": [],
        "affixLines": list(affixes),
        "affixLineItems": [{"text": t, "region": {"x": 760, "y": 420 + i * 28, "width": 260, "height": 22}} for i, t in enumerate(affixes)],
        "cardRegion": {"x": 720, "y": 320, "width": 420, "height": 200},
        "titleRegion": {"x": 720, "y": 320, "width": 420, "height": 42},
        "bodyRegion": {"x": 720, "y": 362, "width": 420, "height": 158},
        "trayRegion": {"x": 700, "y": 518, "width": 460, "height": 80},
        "currencies": [
            {"key": "chaos", "name": "混沌石", "confidence": 0.96, "iconSize": 38, "center": {"x": 880, "y": 546}, "region": {"x": 861, "y": 527, "width": 38, "height": 38}},
            {"key": "scouring", "name": "重铸石", "confidence": 0.95, "iconSize": 38, "center": {"x": 930, "y": 546}, "region": {"x": 911, "y": 527, "width": 38, "height": 38}},
        ],
        "currencyKeys": ["chaos", "scouring"],
    }

# A. 首击 TTL=2200ms vs 非首击 TTL=1200ms
class CaptureReqExecutor:
    def __init__(self):
        self.reqs = []
    def execute_step(self, req):
        self.reqs.append(req)
        now = time.monotonic()
        if now > req.frame_deadline_mono:
            return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_NOT_DISPATCHED, error_code="frame_expired", error_message="帧超时", cancelled=True)
        return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_PARKED, pressed_at=now, released_at=now, parked_at=now)

exec_stub = CaptureReqExecutor()
s_ttl = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
    poe2_checker=lambda: (False, ""),
    cursor_getter=lambda: (400, 400),
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: True,
    step_executor=exec_stub,
)
s_ttl.current_window_generation = mmr._synthesize_window_generation(bounds)
old_1500ms = time.monotonic() - 1.5
s_ttl.operations = 0
ok0, code0, _ = s_ttl._execute_currency_click(880, 546, 500, 420, frame_captured_at=old_1500ms)
assert ok0 is True and code0 is None, f"first click 1500ms old frame should pass 2200ms TTL: {(ok0, code0)}"
s_ttl.operations = 1
ok1, code1, _ = s_ttl._execute_currency_click(880, 546, 500, 420, frame_captured_at=old_1500ms)
assert ok1 is False and code1 == "frame_expired", f"steady click 1500ms old frame must expire 1200ms TTL: {(ok1, code1)}"

# B. 重绘假唤醒（_last_wait_detected_repaint=True）不得短路 RTT 保护导致过洗
frame_a = np.full((1080, 1920, 3), 20, dtype=np.uint8)
frame_b = np.full((1080, 1920, 3), 25, dtype=np.uint8)
click_times = []
orig_analyze = mmr.analyze_mechanic_frame
try:
    def fake_analyze(frame, **kwargs):
        if not click_times:
            return make_obs(["物品稀有度提高 40%"])
        elapsed_ms = (time.monotonic() - click_times[0]) * 1000.0
        # 模拟回包在 160ms 后到达，前 150ms 仍读到旧词缀
        if elapsed_ms < 160.0:
            return make_obs(["物品稀有度提高 40%"])
        return make_obs(["神圣动物生成率提高 96%"])

    mmr.analyze_mechanic_frame = fake_analyze
    class TrackClickExecutor:
        def execute_step(self, req):
            now = time.monotonic()
            click_times.append(now)
            return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_PARKED, pressed_at=now, released_at=now, parked_at=now)

    s_rtt = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 80, "inFlightRttGuardMs": 260, "matchSteadyVerifyMs": 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: frame_a[:rect["height"], :rect["width"]].copy(),
        step_executor=TrackClickExecutor(),
    )
    # 强行模拟光效导致重绘假唤醒在 40ms 就返回 _last_wait_detected_repaint=True
    def fake_wait_false_repaint(**kwargs):
        time.sleep(0.04)
        s_rtt._last_wait_detected_repaint = True
        return True, None, None
    s_rtt._wait_after_click = fake_wait_false_repaint
    s_rtt._verify_target_still_present_before_click = lambda **kw: True

    res_rtt = s_rtt.run_roll()
    assert res_rtt["stopCode"] == "matched", res_rtt
    assert len(click_times) == 1, f"false repaint must NOT cause over-roll! clicks={len(click_times)}"

    # C. 持续同文 + 假重绘 + 背景微闪（sig 不同）时 stagnant_streak 不得清零，最终停机 stagnant，且 RTT 保护从 260ms 温和退避至 420ms
    stagnant_clicks = []
    frame_toggle = {"n": 0}
    def fake_analyze_stuck(frame, **kwargs):
        return make_obs(["物品稀有度提高 40%"])
    mmr.analyze_mechanic_frame = fake_analyze_stuck

    class StuckExecutor:
        def execute_step(self, req):
            now = time.monotonic()
            stagnant_clicks.append(now)
            return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_PARKED, pressed_at=now, released_at=now, parked_at=now)

    def toggling_capturer(rect, grabber=None):
        frame_toggle["n"] += 1
        src = frame_a if (frame_toggle["n"] % 2 == 0) else frame_b
        return src[:rect["height"], :rect["width"]].copy()

    s_stag = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 80, "inFlightRttGuardMs": 260, "maxStagnantRounds": 3, "matchSteadyVerifyMs": 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=toggling_capturer,
        step_executor=StuckExecutor(),
    )
    def fake_wait_stuck(**kwargs):
        s_stag._last_wait_detected_repaint = True
        return True, None, None
    s_stag._wait_after_click = fake_wait_stuck
    s_stag._verify_target_still_present_before_click = lambda **kw: True

    res_stag = s_stag.run_roll()
    assert res_stag["stopCode"] == "stagnant", res_stag
    assert len(stagnant_clicks) == 3, f"expected stagnant stop after 3 identical rounds, got {len(stagnant_clicks)}"
    gap1_ms = (stagnant_clicks[1] - stagnant_clicks[0]) * 1000.0
    gap2_ms = (stagnant_clicks[2] - stagnant_clicks[1]) * 1000.0
    assert gap1_ms >= 245.0, f"1st stagnant round should wait >=260ms RTT guard, got {gap1_ms:.1f}ms"
    assert gap2_ms >= 320.0, f"2nd stagnant round should back off to >=340ms RTT guard, got {gap2_ms:.1f}ms"
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print(json.dumps({"ok": True, "rttClicks": len(click_times), "stagnantClicks": len(stagnant_clicks)}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.rttClicks, 1)
  assert.equal(parsed.stagnantClicks, 3)
})

test('Item 759 #4: 卡片宽度上下限统一按高度 H 等效 16:9 宽度约束，兼容 21:9 窄白卡与 16:10/窗口化宽庄园卡', () => {
  const out = runPy(`
import json
import cv2
import numpy as np
import map_mechanic_vision as v

assert v._ui_ref_width(1920, 1080) == 1920
assert v._ui_ref_width(3440, 1440) == 2560
assert v._ui_ref_width(1920, 1200) == 1920
assert v._ui_equiv_16_9_width(1200) == 2133
assert v._ui_equiv_16_9_width(1080) == 1920

def make_card_scene(W, H, cw, body_h=120, hdr_h=38, rarity="normal"):
    img = np.full((H, W, 3), (34, 38, 42), dtype=np.uint8)
    cx = (W - cw) // 2
    cy = int(H * 0.28)
    by1, by2 = cy + hdr_h, cy + hdr_h + body_h
    if rarity == "rare":
        cv2.rectangle(img, (cx, cy), (cx + cw, by1), (28, 44, 58), -1)
        cv2.rectangle(img, (cx, cy), (cx + cw, by1), (80, 195, 235), 3)
    else:
        cv2.rectangle(img, (cx, cy), (cx + cw, by1), (52, 52, 52), -1)
        cv2.rectangle(img, (cx, cy), (cx + cw, by1), (195, 195, 195), 3)
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (10, 10, 10), -1)
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (110, 110, 110), 1)
    cv2.rectangle(img, (cx + 28, by1 + 26), (cx + cw - 28, by1 + 42), (245, 140, 140), -1)
    cv2.rectangle(img, (cx + 28, by1 + 66), (cx + cw - 28, by1 + 82), (245, 140, 140), -1)
    return img, (cx, cy, cx + cw, by2), (cx, by1, cx + cw, by2)

# 1. 21:9 带鱼屏 (3440x1440) 窄白卡（宽 276px < 3440*0.10=344，但 >= 2560*0.10=256）
img_21_9, card_21_9, body_21_9 = make_card_scene(3440, 1440, cw=276, body_h=110, hdr_h=44, rarity="normal")
box_21_9 = v._extract_body_box(img_21_9, (card_21_9[0] - 20, card_21_9[1] - 20, card_21_9[2] + 20, card_21_9[3] + 20), ref_size=(3440, 1440))
assert box_21_9 is not None and abs((box_21_9[2] - box_21_9[0]) - 276) <= 12, f"21:9 narrow white card failed: {box_21_9}"
cards_21_9 = v.locate_mechanic_cards(img_21_9, max_cards=2)
assert len(cards_21_9) >= 1, "21:9 narrow white card must be located by locate_mechanic_cards"

# 2. 16:10 (1920x1200) 超宽庄园卡（宽 830px > 1920*0.40=768，但 <= 2133*0.42=896）
img_16_10, card_16_10, _ = make_card_scene(1920, 1200, cw=830, body_h=160, hdr_h=42, rarity="rare")
box_16_10 = v._extract_body_box(img_16_10, (card_16_10[0] - 20, card_16_10[1] - 20, card_16_10[2] + 20, card_16_10[3] + 20), ref_size=(1920, 1200))
assert box_16_10 is not None and abs((box_16_10[2] - box_16_10[0]) - 830) <= 14, f"16:10 wide harvest card failed: {box_16_10}"
cards_16_10 = v.locate_mechanic_cards(img_16_10, max_cards=2)
assert len(cards_16_10) >= 1, "16:10 wide harvest card must be located by locate_mechanic_cards"

# 3. 窗口化窄屏 (1440x1080) 宽庄园卡（宽 740px > 1440*0.40=576，但 <= 1920*0.42=806）
img_win, card_win, _ = make_card_scene(1440, 1080, cw=740, body_h=150, hdr_h=38, rarity="rare")
box_win = v._extract_body_box(img_win, (card_win[0] - 20, card_win[1] - 20, card_win[2] + 20, card_win[3] + 20), ref_size=(1440, 1080))
assert box_win is not None and abs((box_win[2] - box_win[0]) - 740) <= 14, f"windowed wide harvest card failed: {box_win}"
cards_win = v.locate_mechanic_cards(img_win, max_cards=2)
assert len(cards_win) >= 1, "windowed wide harvest card must be located by locate_mechanic_cards"

# 4. _compute_card_body_wide_dark_mask 在 21:9 (3440x1440) 下按 ui_ref_w=2560 计算宽暗带
sub_21_9 = img_21_9[body_21_9[1] - 10 : body_21_9[3] + 10, body_21_9[0] - 20 : body_21_9[2] + 20]
wd_21_9 = v._compute_card_body_wide_dark_mask(sub_21_9, 3440, full_h=1440, dark_threshold=44)
assert int(np.count_nonzero(wd_21_9)) >= 15000

print(json.dumps({"ok": True, "w21_9": box_21_9[2] - box_21_9[0], "w16_10": box_16_10[2] - box_16_10[0], "wWin": box_win[2] - box_win[0]}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Item 759 #6: 玩法洗词异常停机码复用现有低基数遥测通道，严格排除正常停机码且零隐私泄漏', async () => {
  // 1. 推断玩法类型准确（庄园 / 保险箱 / 精华 / 未知），包含滚动期间 titleLines 为空时依靠正文/守卫行归因保险箱
  assert.equal(inferMechanicKindFromStatus({ observation: { titleLines: ['活性根须'], guardLines: ['由神圣动物守卫'] } }), 'harvest')
  assert.equal(inferMechanicKindFromStatus({ lastObservation: { titleLines: ['Sacred Flora'] } }), 'harvest')
  assert.equal(inferMechanicKindFromStatus({ observation: { titleLines: ['奥术师的保险箱'] } }), 'strongbox')
  assert.equal(inferMechanicKindFromStatus({ observation: { titleLines: [], guardLines: ['由 3 群魔法怪物守卫'], affixLines: ['内含物品的数量提高 45%'] } }), 'strongbox')
  assert.equal(inferMechanicKindFromStatus({ observation: { titleLines: [], guardLines: ['Guarded by a Rogue Exile'], affixLines: ['Contains 2 additional Items'] } }), 'strongbox')
  assert.equal(inferMechanicKindFromStatus({ observation: { titleLines: ['尖啸的贪婪精髓'] } }), 'essence')
  assert.equal(inferMechanicKindFromStatus({ observation: { titleLines: ['随机未知标题 C:\\Users\\secret'] } }), 'unknown')

  // 2. 正常停机码严格排除，绝不上报
  for (const excluded of ['matched', 'manual', 'user_stopped', 'mouse_moved', 'focus_lost', 'corrupted', 'completed', 'poe2_blocked', '']) {
    assert.equal(
      buildMechanicStopTelemetryPayload({ event: 'stopped', lastStopCode: excluded, lastObservation: { titleLines: ['鲜活根须'] } }),
      null,
      `stopCode=${excluded} 不应触发异常停机遥测`
    )
  }
  assert.equal(buildMechanicStopTelemetryPayload({ event: 'progress', lastStopCode: 'card_lost' }), null)

  // 3. 异常停机码生成低基数、零隐私载荷，并能顺利通过 ErrorDiagnosticsReporter.recordRuntimeError 入队
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'item759-diag-'))
  try {
    const reporter = new ErrorDiagnosticsReporter({
      storageDir: tmpDir,
      runtimeMode: 'packaged',
      clientVersion: '2.13.1',
      getServerMode: () => 'cn'
    })
    for (const code of ['card_lost', 'stagnant', 'screen_clipped', 'frame_expired', 'result_unknown', 'missing_currency']) {
      const payload = buildMechanicStopTelemetryPayload({
        event: 'stopped',
        lastStopCode: code,
        lastStopReason: '敏感路径 C:\\Users\\Alice\\Desktop 与 POESESSID=abc123456789',
        lastObservation: { titleLines: ['活性根须 C:\\Users\\Alice'], affixLines: ['~price 10 divine'] }
      })
      assert.deepEqual(payload, {
        moduleKey: 'mechanics_roll',
        errorCode: `MECHANIC_STOP_${code.toUpperCase()}`,
        message: `玩法洗词异常停机 [stopCode=${code}, mechanic=harvest]`,
        stage: 'mechanic_roller_stop'
      })
      assert.doesNotMatch(payload.message, /Alice|POESESSID|~price|Users/i)
      const res = await reporter.recordRuntimeError(payload)
      assert.equal(res.queued, true, `stopCode=${code} 应被 ErrorDiagnosticsReporter 正常入队: ${JSON.stringify(res)}`)
    }
    reporter.stop()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('frame_expired 第 1 次重试保留紧凑 tracking ROI 抓取新鲜帧，仅第 2 次仍超期才退回全屏并保持连续 3 次超期安全停机', () => {
  const out = runPy(`
import json
import threading
import time
import numpy as np
import map_mechanic_roller as mmr

bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
preset = {
    "strategy": "chaos",
    "targetGroups": [
        {"name": "目标", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 90}]}
    ],
    "blacklist": [],
}

def make_obs(affixes):
    return {
        "found": True,
        "rarity": "rare",
        "unidentified": False,
        "corrupted": False,
        "detectedLanguage": "zh-CN",
        "titleLines": ["鲜活根须"],
        "guardLines": ["由神圣动物守卫"],
        "statusLines": [],
        "affixLines": list(affixes),
        "affixLineItems": [{"text": t, "region": {"x": 760, "y": 420 + i * 28, "width": 260, "height": 22}} for i, t in enumerate(affixes)],
        "cardRegion": {"x": 720, "y": 320, "width": 420, "height": 200},
        "titleRegion": {"x": 720, "y": 320, "width": 420, "height": 42},
        "bodyRegion": {"x": 720, "y": 362, "width": 420, "height": 158},
        "trayRegion": {"x": 700, "y": 518, "width": 460, "height": 80},
        "currencies": [
            {"key": "chaos", "name": "混沌石", "confidence": 0.96, "iconSize": 38, "center": {"x": 880, "y": 546}, "region": {"x": 861, "y": 527, "width": 38, "height": 38}},
            {"key": "scouring", "name": "重铸石", "confidence": 0.95, "iconSize": 38, "center": {"x": 930, "y": 546}, "region": {"x": 911, "y": 527, "width": 38, "height": 38}},
        ],
        "currencyKeys": ["chaos", "scouring"],
    }

frame_full = np.full((1080, 1920, 3), 24, dtype=np.uint8)
orig_analyze = mmr.analyze_mechanic_frame
try:
    # 场景 1：第 1 次点击触发 frame_expired 后，第 1 次重试必须保留紧凑 ROI（而非误清 tracked_card_region 退回全屏）并成功点击命中
    capture_sizes_1 = []
    exec_attempts_1 = {"n": 0}
    clicked_ok_1 = {"done": False}

    def fake_analyze_1(frame, **kwargs):
        if clicked_ok_1["done"]:
            return make_obs(["神圣动物生成率提高 96%"])
        return make_obs(["物品稀有度提高 40%"])

    class ExpireOnceExecutor:
        def execute_step(self, req):
            exec_attempts_1["n"] += 1
            now = time.monotonic()
            if exec_attempts_1["n"] == 1:
                return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_NOT_DISPATCHED, error_code="frame_expired", error_message="首帧超时")
            clicked_ok_1["done"] = True
            return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_PARKED, pressed_at=now, released_at=now, parked_at=now)

    def capturer_1(rect, grabber=None):
        capture_sizes_1.append((int(rect["width"]), int(rect["height"])))
        return frame_full[:rect["height"], :rect["width"]].copy()

    mmr.analyze_mechanic_frame = fake_analyze_1
    s1 = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 20, "inFlightRttGuardMs": 0, "matchSteadyVerifyMs": 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=capturer_1,
        step_executor=ExpireOnceExecutor(),
    )
    s1._wait_after_click = lambda **kw: (True, None, None)
    s1._verify_target_still_present_before_click = lambda **kw: True
    res1 = s1.run_roll()
    assert res1["stopCode"] == "matched", res1
    assert exec_attempts_1["n"] == 2, exec_attempts_1
    # 第 1 帧全屏定位 (1920x1080)，第 2 帧（第 1 次 frame_expired 重试）必须保留紧凑 ROI（宽 < 1920 或高 < 1080）
    assert len(capture_sizes_1) >= 2 and capture_sizes_1[0] == (1920, 1080), capture_sizes_1
    assert capture_sizes_1[1][0] < 1920 and capture_sizes_1[1][1] < 1080, f"1st frame_expired retry should keep compact tracking ROI, got {capture_sizes_1}"

    # 场景 2：连续 3 帧都触发 frame_expired 时，第 1 次重试保留紧凑 ROI、第 2 次重试清空 ROI 退回全屏兜底、第 3 次仍超期安全停机
    capture_sizes_2 = []
    exec_attempts_2 = {"n": 0}

    class AlwaysExpireExecutor:
        def execute_step(self, req):
            exec_attempts_2["n"] += 1
            return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_NOT_DISPATCHED, error_code="frame_expired", error_message="帧超时")

    def capturer_2(rect, grabber=None):
        capture_sizes_2.append((int(rect["width"]), int(rect["height"])))
        return frame_full[:rect["height"], :rect["width"]].copy()

    mmr.analyze_mechanic_frame = lambda frame, **kw: make_obs(["物品稀有度提高 40%"])
    s2 = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 20, "inFlightRttGuardMs": 0, "matchSteadyVerifyMs": 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=capturer_2,
        step_executor=AlwaysExpireExecutor(),
    )
    s2._verify_target_still_present_before_click = lambda **kw: True
    res2 = s2.run_roll()
    assert res2["stopCode"] == "frame_expired", res2
    assert exec_attempts_2["n"] == 3, exec_attempts_2
    assert capture_sizes_2[0] == (1920, 1080), capture_sizes_2
    assert capture_sizes_2[1][0] < 1920 and capture_sizes_2[1][1] < 1080, f"1st retry must use compact ROI: {capture_sizes_2}"
    assert capture_sizes_2[2] == (1920, 1080), f"2nd retry must fallback to full window: {capture_sizes_2}"
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print(json.dumps({"ok": True, "cap1": capture_sizes_1, "cap2": capture_sizes_2}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('玩法洗词 titleLinesVerified 零开销透传、跨轮锁卡标题保留与国际服英/繁保险箱归因（消除 card_lost mechanic=unknown 盲区）', async () => {
  const { MapMechanicRollerManager } = await import('../electron/modules/combat/mechanicRollerManager.js')

  // 1. 国际服英文/繁体保险箱词缀（含数字量词与「被...守護」等）在无标题行时也能准确归因 strongbox
  const strongboxCases = [
    { observation: { titleLines: [], guardLines: [], affixLines: ['Contains 5 additional Items'] } },
    { observation: { titleLines: [], guardLines: [], affixLines: ['Contains 2 extra Vaal Gems'] } },
    { observation: { titleLines: [], guardLines: ['Guarded by 3 Rare Monsters'], affixLines: ['Freezes you when activated'] } },
    { observation: { titleLines: [], guardLines: ['Guarded by 1 Rogue Exiles'], affixLines: ['Explodes'] } },
    { observation: { titleLines: [], guardLines: [], affixLines: ['Casts Firestorm', 'Summons Skeletons'] } },
    { observation: { titleLines: [], guardLines: [], affixLines: ['Spreads Caustic Ground', 'Ignites you when activated'] } },
    { observation: { titleLines: [], guardLines: [], affixLines: ['Revives nearby dead Monsters with Onslaught'] } },
    { observation: { titleLines: [], guardLines: ['被 3 個稀有怪物守護'], affixLines: ['開啟後將你冰凍'] } },
    { observation: { titleLines: [], guardLines: [], affixLines: ['施放冰霜新星', '引爆附近的靈柩'] } },
    { observation: { titleLines: [], guardLines: [], affixLines: ['召喚魔侍', '啟動時施放一種隨機魔蠱'] } },
    { observation: { titleLines: ["Chemist's Strongbox"], guardLines: [], affixLines: [] } },
    { observation: { titleLines: ["Operative's Strongbox"], guardLines: [], affixLines: [] } }
  ]
  for (const sample of strongboxCases) {
    assert.equal(
      inferMechanicKindFromStatus(sample),
      'strongbox',
      `应归因 strongbox: ${JSON.stringify(sample)}`
    )
  }

  // 2. MapMechanicRollerManager 在 progress 收到 { found: false } 时不得抹除已锁卡 observation
  const fakeWorker = { pid: 99999, killed: false, exitCode: null }
  const mgr = new MapMechanicRollerManager({ python: {} })
  mgr.worker = fakeWorker
  mgr.status = 'running'
  mgr.rollCommandSent = true
  mgr._handleWorkerEvent(fakeWorker, {
    event: 'progress',
    observation: { found: true, titleLines: ["Arcanist's Strongbox"], affixLines: ['Explodes'] }
  })
  assert.deepEqual(mgr.lastObservation?.titleLines, ["Arcanist's Strongbox"])
  mgr._handleWorkerEvent(fakeWorker, {
    event: 'progress',
    observation: { found: false, metrics: {} }
  })
  assert.equal(mgr.lastObservation?.found, true)
  assert.deepEqual(mgr.lastObservation?.titleLines, ["Arcanist's Strongbox"])

  // 3. Python 视觉分析与主循环：include_title_ocr=False + fast_skip_body_ocr=True（白卡/未鉴定卡）零额外 OCR 透传 titleLinesVerified，
  //    并在后续稳态轮次及中途 card_lost 停机时持续保留锁定标题
  const out = runPy(`
import json
import threading
import numpy as np
import map_mechanic_vision as mmv
import map_mechanic_roller as mmr

# 3a. analyze_mechanic_frame 在 include_title_ocr=False + fast_skip_body_ocr=True（普通白卡零正文 OCR）时透传 prelocated_card.titleLinesVerified
img = np.full((1080, 1920, 3), 18, dtype=np.uint8)
pre_card = {
    "cardRegion": {"x": 720, "y": 320, "width": 380, "height": 140},
    "titleRegion": {"x": 720, "y": 320, "width": 380, "height": 42},
    "bodyRegion": {"x": 720, "y": 362, "width": 380, "height": 98},
    "trayRegion": {"x": 700, "y": 462, "width": 420, "height": 76},
    "rarity": "normal",
    "rarityScores": {"normal": 0.9},
    "score": 12.5,
    "titleLinesVerified": ["Arcanist's Strongbox"],
}
pre_currs = [
    {"key": "alchemy", "name": "点金石", "confidence": 0.96, "iconSize": 38, "center": {"x": 880, "y": 495}, "region": {"x": 861, "y": 476, "width": 38, "height": 38}},
]
ocr_called = {"n": 0}
def fail_if_ocr_called(*_a, **_kw):
    ocr_called["n"] += 1
    raise AssertionError("fast_skip_body_ocr white card must not run OCR")

obs_white = mmv.analyze_mechanic_frame(
    img,
    engine=fail_if_ocr_called,
    include_title_ocr=False,
    fast_skip_body_ocr=True,
    prelocated_card=pre_card,
    preverified_currencies=pre_currs,
)
assert obs_white["found"] is True
assert obs_white["skippedBodyOcr"] is True
assert ocr_called["n"] == 0, f"expected 0 OCR calls, got {ocr_called['n']}"
assert obs_white["titleLines"] == ["Arcanist's Strongbox"], obs_white

# 3b. MapMechanicRollerSession 首轮拿到 titleLines 后，次轮白卡（titleLines/affixLines 为空）随后 card_lost，停机 observation 仍保留锁定标题
bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
preset = {
    "strategy": "chaos",
    "targetGroups": [
        {"name": "目标", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "Contained Items", "operator": ">=", "value": 999}]}
    ],
    "blacklist": [],
}
orig_analyze = mmr.analyze_mechanic_frame
calls = {"n": 0}
emitted = []
try:
    def fake_analyze(frame, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return {
                "found": True,
                "rarity": "rare",
                "unidentified": False,
                "corrupted": False,
                "detectedLanguage": "en",
                "titleLines": ["Arcanist's Strongbox"],
                "guardLines": [],
                "statusLines": [],
                "affixLines": ["Explodes"],
                "affixLineItems": [],
                "cardRegion": {"x": 720, "y": 320, "width": 420, "height": 200},
                "titleRegion": {"x": 720, "y": 320, "width": 420, "height": 42},
                "bodyRegion": {"x": 720, "y": 362, "width": 420, "height": 158},
                "trayRegion": {"x": 700, "y": 518, "width": 460, "height": 80},
                "currencies": [
                    {"key": "chaos", "name": "混沌石", "confidence": 0.96, "iconSize": 38, "center": {"x": 880, "y": 546}, "region": {"x": 861, "y": 527, "width": 38, "height": 38}},
                ],
                "currencyKeys": ["chaos"],
            }
        if calls["n"] == 2:
            return {
                "found": True,
                "rarity": "normal",
                "unidentified": False,
                "corrupted": False,
                "detectedLanguage": "unknown",
                "titleLines": [],
                "guardLines": [],
                "statusLines": [],
                "affixLines": [],
                "affixLineItems": [],
                "cardRegion": {"x": 720, "y": 320, "width": 420, "height": 200},
                "titleRegion": {"x": 720, "y": 320, "width": 420, "height": 42},
                "bodyRegion": {"x": 720, "y": 362, "width": 420, "height": 158},
                "trayRegion": {"x": 700, "y": 518, "width": 460, "height": 80},
                "currencies": [
                    {"key": "alchemy", "name": "点金石", "confidence": 0.96, "iconSize": 38, "center": {"x": 880, "y": 546}, "region": {"x": 861, "y": 527, "width": 38, "height": 38}},
                ],
                "currencyKeys": ["alchemy"],
            }
        return {"found": False, "metrics": {}}

    class OkExecutor:
        def execute_step(self, req):
            import time as _t
            now = _t.monotonic()
            return mmr.ActionStepReceipt(seq=req.seq, state=mmr.STEP_STATE_PARKED, pressed_at=now, released_at=now, parked_at=now)

    mmr.analyze_mechanic_frame = fake_analyze
    sess = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 10, "inFlightRttGuardMs": 0, "matchSteadyVerifyMs": 0, "maxNotFoundRounds": 2},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: emitted.append((ev, kw)),
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: np.full((rect["height"], rect["width"], 3), 24, dtype=np.uint8),
        step_executor=OkExecutor(),
    )
    sess._wait_after_click = lambda **kw: (True, None, None)
    sess._verify_target_still_present_before_click = lambda **kw: True
    sess._interruptible_sleep = lambda _s: (True, None, None)
    res = sess.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res["stopCode"] == "card_lost", res
assert res["observation"]["titleLines"] == ["Arcanist's Strongbox"], res["observation"]
print(json.dumps({"ok": True, "stopObs": res["observation"]}, ensure_ascii=False))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.equal(
    buildMechanicStopTelemetryPayload({ event: 'stopped', stopCode: 'card_lost', observation: parsed.stopObs }).message,
    '玩法洗词异常停机 [stopCode=card_lost, mechanic=strongbox]'
  )
})

test('玩法洗词无标题 OCR 国服/繁中归因补齐：荒林鬼灵、盗贼流放者与繁中冰冻/点燃全量覆盖零盲区', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'mapMechanicAffixCatalog.json'), 'utf8'))
  const cnTwSamples = [
    ['harvest', { observation: { titleLines: [], guardLines: [], affixLines: ['遭遇战完成时释放的荒林鬼灵提高 (25—50)%'] } }],
    ['harvest', { observation: { titleLines: [], guardLines: [], affixLines: ['遭遇戰完成時釋放的荒林鬼靈提高 (25—50)%'] } }],
    ['strongbox', { observation: { titleLines: [], guardLines: [], affixLines: ['被 1 个盗贼流放者守护'] } }],
    ['strongbox', { observation: { titleLines: [], guardLines: [], affixLines: ['被 1 個盜賊流放者守護'] } }],
    ['strongbox', { observation: { titleLines: [], guardLines: [], affixLines: ['開啟後將你冰凍'] } }],
    ['strongbox', { observation: { titleLines: [], guardLines: [], affixLines: ['開啟後將你點燃'] } }]
  ]
  for (const [expected, sample] of cnTwSamples) {
    assert.equal(inferMechanicKindFromStatus(sample), expected)
  }

  // 全量校验 shared/mapMechanicAffixCatalog.json 全部 63 条词缀的国服/繁中示例行无任何 unknown 盲区
  const misses = []
  for (const entry of catalog.entries || []) {
    const expected = entry.category === 'harvest_roots' ? 'harvest' : entry.category
    for (const field of ['exampleCn', 'exampleTw']) {
      const text = entry[field]
      if (!text) continue
      const actual = inferMechanicKindFromStatus({ observation: { titleLines: [], guardLines: [], affixLines: [text] } })
      if (actual !== expected) misses.push({ id: entry.id, field, expected, actual, text })
    }
  }
  assert.deepEqual(misses, [], `国服/繁中玩法词缀无标题归因存在盲区: ${JSON.stringify(misses)}`)
})
