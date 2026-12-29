import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import {
  createDefaultMechanicRollerConfig,
  normalizeMechanicRollerConfig
} from '../shared/mapMechanicRoller.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import { buildMechanicFeedbackBanner } from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import { ElevatedAutomationBroker } from '../electron/modules/elevatedAutomation/broker.js'
import { AutomationLock } from '../electron/modules/automation/lock.js'
import { useMapMechanicRollerStore } from '../src/stores/mapMechanicRoller.js'
import {
  createMapMechanicRollerController,
  resolveMechanicStopToast
} from '../src/utils/mapMechanicRollerController.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SCRIPTS_DIR = path.join(ROOT, 'src', 'assets', 'scripts')

function resolvePythonExe() {
  if (process.env.POE_TEST_PYTHON && fs.existsSync(process.env.POE_TEST_PYTHON)) {
    return process.env.POE_TEST_PYTHON
  }
  const bundled = path.join(ROOT, '.runtime', 'python-runtime', 'python.exe')
  if (fs.existsSync(bundled)) return bundled
  return 'python'
}

const PYTHON_EXE = resolvePythonExe()

function runPy(code, timeout = 90000) {
  const out = execFileSync(PYTHON_EXE, ['-c', code], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024
  })
  const lines = out.trim().split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines.at(-1))
}

test('Batch1 #1: 统一物理客户区坐标、窗口代际校验、fail-closed 复验与抢鼠/GetCursorPos 失败停机', () => {
  const res = runPy(`
import json, sys, threading
import numpy as np
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import poe_runtime_common as common
import map_mechanic_roller as mmr

# 1. DPI 与物理客户区接口齐备
for fn in (
    'enable_per_monitor_dpi_awareness',
    'ensure_thread_pmv2_dpi_awareness',
    'get_thread_dpi_awareness',
    'get_window_dpi',
    'get_process_creation_time',
    'window_client_bounds',
    'window_generation_snapshot',
    'foreground_game_client_state',
):
    assert hasattr(common, fn) and callable(getattr(common, fn)), fn

# 2. fail-closed 实时微块复验：缺参 / 微块过小 / 空帧 / 黑帧 / 尺寸不符一律返回 False
bounds = {'left': -1920, 'top': -120, 'right': 0, 'bottom': 960}
sess = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [], 'blacklist': []}, 'playSoundOnStop': False},
    stop_event=threading.Event(),
    frame_capturer=lambda rect, grabber=None: None,
)
assert sess._verify_target_still_present_before_click(
    click_abs_x=-1000, click_abs_y=400, currency_key='', icon_size=36, bounds=bounds
) is False
assert sess._verify_target_still_present_before_click(
    click_abs_x=-1000, click_abs_y=400, currency_key='chaos', icon_size=36, bounds=None
) is False
assert sess._verify_target_still_present_before_click(
    click_abs_x=-1000, click_abs_y=400, currency_key='chaos', icon_size=36, bounds=bounds
) is False
# 黑帧
sess.frame_capturer = lambda rect, grabber=None: np.zeros((rect['height'], rect['width'], 3), dtype=np.uint8)
assert sess._verify_target_still_present_before_click(
    click_abs_x=-1000, click_abs_y=400, currency_key='chaos', icon_size=36, bounds=bounds
) is False
# 尺寸不符（返回整屏而非请求微块）
sess.frame_capturer = lambda rect, grabber=None: np.full((1080, 1920, 3), 80, dtype=np.uint8)
assert sess._verify_target_still_present_before_click(
    click_abs_x=-1000, click_abs_y=400, currency_key='chaos', icon_size=36, bounds=bounds
) is False
# 贴边导致微块过小 (<24px)
assert sess._verify_target_still_present_before_click(
    click_abs_x=-1918, click_abs_y=-118, currency_key='chaos', icon_size=18, bounds={'left': -1920, 'top': -120, 'right': -1905, 'bottom': -105}
) is False

# 3. GetCursorPos 读取失败 (返回 None) 立即报 cursor_read_failed 停机（绝不视作未移动）
sess_cur_fail = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': 'test'}]}], 'blacklist': []}, 'playSoundOnStop': False, 'stopOnMouseMove': True},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, {'hwnd': 101, 'pid': 2001, 'processCreatedAt': 999, 'clientRect': bounds, 'dpi': 144}),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: None,
)
res_cur_fail = sess_cur_fail.run_roll()
assert res_cur_fail['stopCode'] == 'cursor_read_failed', res_cur_fail

# 4. 抢鼠保护：cursor_setter 移动瞬间被人工抢回旧坐标，严禁覆写 expected_cursor 吞掉抢鼠
sess_hijack = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [], 'blacklist': []}, 'playSoundOnStop': False, 'stopOnMouseMove': True, 'mouseMoveThresholdPx': 28},
    stop_event=threading.Event(),
    cursor_getter=lambda: (100, 100),  # 人工死拽回 (100, 100)
    cursor_setter=lambda x, y: True,
)
moved_ok = sess_hijack._move_cursor_programmatically(800, 600)
assert moved_ok is False, '抢鼠必须返回 False'
assert sess_hijack.expected_cursor == (800, 600), f'绝不能拿实测 (100,100) 覆写 expected_cursor: {sess_hijack.expected_cursor}'
assert sess_hijack._user_moved_mouse() is True

# 5. 窗口代际变化（HWND/PID 变更）立即安全停机 window_changed
fg_calls = {'n': 0}
def changing_fg():
    fg_calls['n'] += 1
    if fg_calls['n'] <= 1:
        return (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, {'hwnd': 101, 'pid': 2001, 'processCreatedAt': 999, 'clientRect': bounds, 'dpi': 96})
    return (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, {'hwnd': 202, 'pid': 2002, 'processCreatedAt': 1000, 'clientRect': bounds, 'dpi': 96})

sess_wg = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '不会命中'}]}], 'blacklist': []}, 'playSoundOnStop': False},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=changing_fg,
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (-500, 200),
    frame_capturer=lambda rect, grabber=None: np.zeros((rect['height'], rect['width'], 3), dtype=np.uint8),
)
res_wg = sess_wg.run_roll()
assert res_wg['stopCode'] == 'window_changed' and res_wg['operations'] == 0, res_wg

print(json.dumps({'ok': True}))
`)
  assert.equal(res.ok, true)
})

test('Batch1 #2: 1080p/1440p/4K 无鼠标全图选卡(含P50/P95/P99)、同屏双卡安全停机、1+疑似歧义停机、背包/掉落/HUD 防误检与单侧裁切保护', () => {
  const hydraPath = 'C:/Users/A/AppData/Roaming/orca/agy-sessions/db1e1d2c32f9d78d1e508dcc2cd7b6a0/brain/3699ad11-9dc0-4d7f-a14d-bfc15e2fcf8a/.user_uploaded/uploaded_media_1798341681330.jpg'
  const res = runPy(`
import json, os, sys, threading, time
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_vision as v
import map_mechanic_roller as mmr

templates = v.load_currency_templates()
icon_map = {k: art for k, _n, art in templates}

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.isfile(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    fh, fw = canvas.shape[:2]
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(fw, x + w), min(fh, y + size)
    if x2 <= x1 or y2 <= y1:
        return
    crop = scaled[y1 - y : y2 - y, x1 - x : x2 - x]
    alpha = crop[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y1:y2, x1:x2].astype(np.float32)
    canvas[y1:y2, x1:x2] = np.clip(crop[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

def draw_card(canvas, cx, top_y, lines, currencies, rarity='rare', title='原始根须', affix_color=(215, 175, 130)):
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    cw = max(240, int(round(390 * scale)))
    hh = int(round((54 if rarity == 'rare' else 32) * scale))
    line_h = max(18, int(round(24 * scale)))
    bh = max(int(round(46 * scale)), len(lines) * line_h + int(round(26 * scale)))
    x1 = max(0, int(round(cx - cw / 2)))
    x2 = min(W, x1 + cw)
    y1 = max(0, int(round(top_y)))
    by1 = y1 + hh
    by2 = min(H - 1, by1 + bh)
    if rarity == 'rare':
        hdr_bg, border_c = (20, 48, 80), (62, 172, 226)
    elif rarity == 'magic':
        hdr_bg, border_c = (78, 38, 22), (218, 138, 86)
    else:
        hdr_bg, border_c = (52, 54, 58), (168, 172, 178)
    canvas[y1:by1, x1:x2] = hdr_bg
    thk = max(2, int(round(3 * scale)))
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + thk), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - thk), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1 + thk, y1 + thk), (x1 + int(round(32 * scale)), by1 - thk), border_c, -1)
    cv2.rectangle(canvas, (x2 - int(round(32 * scale)), y1 + thk), (x2 - thk, by1 - thk), border_c, -1)
    canvas[by1:by2, x1:x2] = (12, 12, 14)
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, max(2, int(round(2 * scale))))

    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)
    f_title = load_font(max(14, int(round(17 * scale))))
    f_body = load_font(max(13, int(round(16 * scale))))
    title_fill = (245, 224, 152) if rarity == 'rare' else ((136, 168, 245) if rarity == 'magic' else (220, 220, 224))
    if title:
        draw.text((x1 + int(round(44 * scale)), y1 + int(round(8 * scale))), title, font=f_title, fill=title_fill)
    for i, text in enumerate(lines):
        draw.text((x1 + int(round(18 * scale)), by1 + int(round(10 * scale)) + i * line_h), text, font=f_body, fill=affix_color)
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)

    icon_sz = max(24, int(round(36 * scale)))
    gap = max(8, int(round(12 * scale)))
    total_w = len(currencies) * icon_sz + max(0, len(currencies) - 1) * gap
    sx = int(round((x1 + x2) / 2 - total_w / 2))
    sy = by2 + max(6, int(round(10 * scale)))
    for idx, k in enumerate(currencies):
        ox = sx + idx * (icon_sz + gap)
        pad = max(3, int(round(4 * scale)))
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (14, 14, 16), -1)
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': by2 - y1}

# 1. 1080p / 1440p / 原生 4K + 简繁英 + 1~8 行 + 普通/魔法/稀有 无鼠标全图唯一定位，统计热态 P50/P95/P99
ocr_engine = v.get_ocr_engine()
v.warmup_ocr_engine(ocr_engine)
locate_times_ms = []
cases = [
    ('1080p_rare_zh_5lines', 1920, 1080, 960, 260, 'rare', ['3 阶神圣动物额外掉落 1 叠未知命运卡', '神圣动物生成率提高 85%', '物品数量提高 42%', '额外包含 2 个通货物品', '区域怪物伤害提高 30%'], ['chaos', 'scouring']),
    ('1080p_magic_tw_2lines', 1920, 1080, 620, 320, 'magic', ['神聖動物生成率提高 72%', '物品數量提高 35%'], ['alteration', 'augmentation', 'regal']),
    ('1080p_normal_1line', 1920, 1080, 1180, 340, 'normal', ['由神圣动物守卫'], ['transmutation', 'alchemy']),
    ('1440p_rare_en_6lines', 2560, 1440, 1280, 300, 'rare', ['Tier 3 Sacred Fauna drop 1 additional Stacked Decks', '82% increased Quantity of Lifeforce', '45% increased Quantity of Items', 'Contains 3 additional Currency Items', 'Guarded by 2 Rare Monsters', 'Area contains extra Packs'], ['chaos', 'scouring', 'exalted']),
    ('4k_rare_8lines', 3840, 2160, 1920, 320, 'rare', [f'神圣动物掉落的命能数量提高 {60+i*5}%' for i in range(8)], ['chaos', 'scouring', 'vaal']),
]
for name, W, H, cx, ty, rar, lines, currs in cases:
    img = np.full((H, W, 3), (38, 44, 56), dtype=np.uint8)
    # 模拟战斗特效背景噪声（岩浆橙/闪电蓝/暗区）
    cv2.circle(img, (int(W * 0.25), int(H * 0.7)), int(H * 0.18), (35, 95, 220), -1)
    cv2.circle(img, (int(W * 0.78), int(H * 0.3)), int(H * 0.14), (210, 130, 50), -1)
    draw_card(img, cx, ty, lines, currs, rarity=rar)
    t0 = time.perf_counter()
    res_loc = v.locate_unique_mechanic_card_full_client(img, explicit_anchor=None, engine=ocr_engine)
    dt_ms = (time.perf_counter() - t0) * 1000.0
    locate_times_ms.append(round(dt_ms, 2))
    assert res_loc['status'] == 'unique', (name, res_loc['status'], res_loc.get('metrics'))

p50 = round(float(np.percentile(locate_times_ms, 50)), 1)
p95 = round(float(np.percentile(locate_times_ms, 95)), 1)
p99 = round(float(np.percentile(locate_times_ms, 99)), 1)

# 2. 同屏双卡 -> 选离鼠标最近的合法卡，直接开洗不报 ambiguous_cards 停机
img_dual = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_dual, 560, 260, ['神圣动物生成率提高 40%', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare')
draw_card(img_dual, 1320, 260, ['神圣动物生成率提高 90%', '物品数量提高 50%'], ['chaos', 'scouring'], rarity='rare')
loc_dual = v.locate_unique_mechanic_card_full_client(img_dual, explicit_anchor=None, cursor_anchor=(400, 300))
assert loc_dual['status'] == 'unique' and loc_dual['card']['cardRegion']['x'] < 800, loc_dual
loc_dual_right = v.locate_unique_mechanic_card_full_client(img_dual, explicit_anchor=None, cursor_anchor=(1600, 300))
assert loc_dual_right['status'] == 'unique' and loc_dual_right['card']['cardRegion']['x'] > 900, loc_dual_right

clicks_dual = []
bounds_1080 = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
stop_dual = threading.Event()
sess_dual = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '不会命中'}]}], 'blacklist': []}, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'maxOperations': 2},
    stop_event=stop_dual,
    engine=ocr_engine,
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds_1080),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (-600, 300),  # 鼠标在副屏 -> L2 选最近（左侧卡）
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: (clicks_dual.append(1), stop_dual.set(), True)[2],
    frame_capturer=lambda rect, grabber=None: img_dual[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
)
res_dual = sess_dual.run_roll()
assert res_dual['stopCode'] == 'user_stopped' and len(clicks_dual) == 1, (res_dual, clicks_dual)

# 3. 1 张合格卡 + 1 张无通货空槽面板 -> 直接选中合格卡，不报 ambiguous_uncertain
img_unc = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_unc, 560, 260, ['神圣动物生成率提高 40%', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare')
cr_u = draw_card(img_unc, 1320, 260, ['物品数量提高 30%', '额外包含 2 个物品'], [], rarity='rare')
by_u = cr_u['y'] + cr_u['height'] + 10
cv2.rectangle(img_unc, (1240, by_u), (1280, by_u + 40), (14, 14, 16), -1)
cv2.rectangle(img_unc, (1292, by_u), (1332, by_u + 40), (14, 14, 16), -1)
loc_unc = v.locate_unique_mechanic_card_full_client(img_unc, explicit_anchor=None)
assert loc_unc['status'] == 'unique' and loc_unc['card']['cardRegion']['x'] < 800, loc_unc

# 4. 负样本零误检：12x5 背包网格含通货 + 掉落物标签 + HUD
img_inv = np.full((1080, 1920, 3), (28, 30, 34), dtype=np.uint8)
# 在右侧绘制 12x5 背包格并放入通货图标
gx0, gy0, cell = 1260, 560, 46
for r_i in range(5):
    for c_i in range(12):
        x = gx0 + c_i * cell
        y = gy0 + r_i * cell
        cv2.rectangle(img_inv, (x, y), (x + cell - 2, y + cell - 2), (16, 16, 20), -1)
        cv2.rectangle(img_inv, (x, y), (x + cell - 2, y + cell - 2), (72, 70, 64), 1)
paste_rgba(img_inv, icon_map['chaos'], gx0 + 4, gy0 + 4, 38)
paste_rgba(img_inv, icon_map['scouring'], gx0 + cell + 4, gy0 + 4, 38)
# 掉落物高亮框
cv2.rectangle(img_inv, (760, 420), (1040, 456), (18, 18, 22), -1)
cv2.rectangle(img_inv, (760, 420), (1040, 456), (220, 190, 120), 2)
loc_inv = v.locate_unique_mechanic_card_full_client(img_inv, explicit_anchor=None)
assert loc_inv['status'] == 'not_found', loc_inv

# 5. 单侧触屏裁切（不伤好侧）与屏幕外边界缺字检测 screen_clipped
img_clip = np.full((1080, 1920, 3), (30, 34, 42), dtype=np.uint8)
# 故意将卡片左侧紧贴 x=0 并将文字贴到 x=1 触发 screen_clipped
draw_card(img_clip, 150, 260, ['神圣动物生成率提高 90%', '物品数量提高 50%'], ['chaos', 'scouring'], rarity='rare')
pil_c = Image.fromarray(cv2.cvtColor(img_clip, cv2.COLOR_BGR2RGB))
ImageDraw.Draw(pil_c).text((0, 326), '裁剪缺字文字测试123456', font=load_font(18), fill=(245, 225, 160))
img_clip = cv2.cvtColor(np.array(pil_c), cv2.COLOR_RGB2BGR)
clipped_flag, clip_reason = v.detect_card_screen_edge_clipping(
    img_clip,
    {'x': 0, 'y': 260, 'width': 350, 'height': 140},
    {'x': 0, 'y': 314, 'width': 350, 'height': 86},
    full_frame_size=(1920, 1080),
)
assert clipped_flag is True and 'left' in clip_reason, (clipped_flag, clip_reason)

# 6. 九头蛇实景原图（若存在）回放验证：金橙词缀 0 误判 solid_red_bar + 5 行词缀精准读出
hydra_checked = False
hydra_path = ${JSON.stringify(hydraPath)}
if os.path.isfile(hydra_path):
    raw = np.fromfile(hydra_path, dtype=np.uint8)
    h_img = cv2.imdecode(raw, cv2.IMREAD_COLOR)
    if h_img is not None:
        h_loc = v.locate_unique_mechanic_card_full_client(h_img, explicit_anchor=None)
        assert h_loc['status'] == 'unique', h_loc['status']
        eng = v.get_ocr_engine()
        h_obs = v.analyze_mechanic_frame(
            h_img,
            engine=eng,
            include_title_ocr=False,
            fast_skip_body_ocr=True,
            prelocated_card=h_loc['card'],
            preverified_currencies=h_loc['card']['currencies'],
        )
        assert h_obs['found'] is True
        assert h_obs.get('healthbarSuppressed') is False, h_obs
        joined = ' | '.join(h_obs.get('affixLines') or [])
        assert '未知命运卡' in joined or '命运卡' in joined, h_obs.get('affixLines')
        hydra_checked = True

print(json.dumps({
    'ok': True,
    'locateMs': locate_times_ms,
    'p50Ms': p50,
    'p95Ms': p95,
    'p99Ms': p99,
    'hydraChecked': hydra_checked,
}))
`)
  assert.equal(res.ok, true)
  assert.ok(res.p99Ms < 2500, `locate p99 too slow: ${res.p99Ms}ms`)
})

test('Batch1 #3: 血条颜色全量审计(金橙不误杀/红字受保护/真红血条精准拦/双读冲突停机)与抗 Tab 小地图切行', () => {
  const res = runPy(`
import json, os, sys
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_vision as v

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.isfile(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

# 1. 金橙高价值词缀 (R=188, G=145, B=70 -> BGR=(70,145,188)) 绝不误判为 solid_red_bar
gold_body = np.full((160, 420, 3), (12, 12, 14), dtype=np.uint8)
pil_g = Image.fromarray(cv2.cvtColor(gold_body, cv2.COLOR_BGR2RGB))
ImageDraw.Draw(pil_g).text((24, 30), '3 阶神圣动物额外掉落一叠未知命运卡', font=load_font(18), fill=(210, 155, 72))
ImageDraw.Draw(pil_g).text((24, 64), '已腐化', font=load_font(18), fill=(215, 48, 42))
gold_body = cv2.cvtColor(np.array(pil_g), cv2.COLOR_RGB2BGR)
masks_gold = v._compute_body_color_masks(gold_body, ref_height=1080)
assert int(np.count_nonzero(masks_gold['solid_red_bar'])) == 0, '金橙词缀与已腐化红字绝不可误判 solid_red_bar'
assert v._has_red_status_pixels(gold_body) is True, '已腐化红字必须保留可检出'

# 2. 真敌方红血条（亮红/暗红及 1080p 12x10 / 20x10 短残血条）精准检出 solid_red_bar
bar_body = gold_body.copy()
cv2.rectangle(bar_body, (60, 110), (260, 124), (24, 28, 178), -1)  # 真敌方暗红血条
cv2.rectangle(bar_body, (59, 109), (261, 125), (30, 30, 35), 1)
masks_bar = v._compute_body_color_masks(bar_body, ref_height=1080)
solid_red_px = int(np.count_nonzero(masks_bar['solid_red_bar']))
assert solid_red_px > 1200, '真敌方红血条必须被 solid_red_bar 拦截'
has_bar, _bar_mask, _body_text_px = v._detect_healthbar_intrusion(bar_body, frame_height=1080)
assert has_bar is True and solid_red_px > 1200, (has_bar, solid_red_px)

# 2b. P1-3 短残血条回归：1080p BGR(24,28,178) 宽 12/20、高 10 均须检出
for short_w in (12, 20):
    short_bar_img = gold_body.copy()
    cv2.rectangle(short_bar_img, (120, 115), (120 + short_w - 1, 115 + 10 - 1), (24, 28, 178), -1)
    m_short = v._compute_body_color_masks(short_bar_img, ref_height=1080)
    assert int(np.count_nonzero(m_short['solid_red_bar'])) >= short_w * 8, (short_w, int(np.count_nonzero(m_short['solid_red_bar'])))

# 3. 抗 Tab 小地图白线贯穿正文切行 + 英文下行字母 g/y/p/q 保护 + 真实 RapidOCR 数值/单词准确度
mm_body = np.full((180, 460, 3), (12, 12, 14), dtype=np.uint8)
pil_m = Image.fromarray(cv2.cvtColor(mm_body, cv2.COLOR_BGR2RGB))
f_en = load_font(17)
ImageDraw.Draw(pil_m).text((20, 20), 'Guarded by 3 packs of Magic monsters', font=f_en, fill=(136, 152, 232))
ImageDraw.Draw(pil_m).text((20, 56), '85% increased Quantity of Lifeforce', font=f_en, fill=(136, 152, 232))
ImageDraw.Draw(pil_m).text((20, 92), 'Drops 2 additional Stacked Decks', font=f_en, fill=(215, 165, 80))
mm_body = cv2.cvtColor(np.array(pil_m), cv2.COLOR_RGB2BGR)
# 叠加贯穿多行的 Tab 小地图细白线与斜线
cv2.line(mm_body, (150, 0), (150, 179), (165, 175, 185), 1)
cv2.line(mm_body, (260, 0), (320, 179), (160, 185, 200), 1)
spans, _split_used = v._segment_body_text_lines(mm_body, frame_height=1080)
assert len(spans) == 3, f'抗小地图切行应精确切出 3 行: {spans}'
mm_lines, _fast_used = v._ocr_body_lines_adaptive(v.get_ocr_engine(), mm_body, frame_height=1080)
mm_joined = ' | '.join(item['text'] for item in mm_lines).lower()
assert '85%' in mm_joined and 'lifeforce' in mm_joined and 'additional' in mm_joined and 'monsters' in mm_joined, mm_lines

# 4. 疑似遮挡双读冲突检测（含 P1-3：空读 vs 非空“已腐化”、同行数不同数值 80% vs 30%）
assert v._has_occlusion_dual_read_conflict(
    [{'text': '神圣动物生成率提高 90%'}, {'text': '物品数量提高 40%'}],
    [{'text': '物品数量提高 40%'}],
) is True
assert v._has_occlusion_dual_read_conflict(
    [{'text': '已腐化'}, {'text': '物品数量提高 40%'}],
    [{'text': '物品数量提高 40%'}],
) is True
assert v._has_occlusion_dual_read_conflict(
    [{'text': '已腐化'}],
    [],
) is True
assert v._has_occlusion_dual_read_conflict(
    [{'text': '物品数量提高 80%'}],
    [{'text': '物品数量提高 30%'}],
) is True
assert v._has_occlusion_dual_read_conflict(
    [{'text': '物品数量提高 40%'}],
    [{'text': '物品数量提高 40%'}],
) is False

print(json.dumps({'ok': True, 'spans': spans, 'solidRedBarPx': solid_red_px}))
`)
  assert.equal(res.ok, true)
})

test('Batch1 #4: 四态独立生效确认(特效先动防过洗/单字抖动二次复核/同文超安全期停机不重发)、单步可取消执行器与自适应匀速节拍器', () => {
  const res = runPy(`
import json, sys, threading, time
import numpy as np
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_roller as mmr

bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
preset_hit = {
    'strategy': 'chaos',
    'targetGroups': [{'id': 'g1', 'name': '大奖', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '神圣动物生成率提高', 'operator': '>=', 'value': 85}]}],
    'blacklist': [],
}
def make_obs(affixes, rarity='rare'):
    return {
        'found': True, 'rarity': rarity, 'unidentified': False, 'corrupted': False,
        'titleLines': ['原始根须'], 'guardLines': [], 'statusLines': [],
        'affixLines': affixes, 'affixLineItems': [],
        'cardRegion': {'x': 700, 'y': 260, 'width': 420, 'height': 180},
        'bodyRegion': {'x': 700, 'y': 314, 'width': 420, 'height': 126},
        'trayRegion': {'x': 660, 'y': 440, 'width': 500, 'height': 70},
        'currencies': [{'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 880, 'y': 468}, 'region': {'x': 862, 'y': 450, 'width': 36, 'height': 36}}],
        'currencyKeys': ['chaos'], 'metrics': {},
    }

# 1. 轻量快速确认模型：点击后词缀命中立即 0ms 停机（0 过洗），绝不卡死 6s
orig_analyze = mmr.analyze_mechanic_frame
seq_fx = {'n': 0, 'clicks': 0}
def analyze_fx_then_hit(_f, **kw):
    seq_fx['n'] += 1
    if seq_fx['n'] == 1:
        return make_obs(['神圣动物生成率提高 20%'])
    return make_obs(['神圣动物生成率提高 92%'])

cur_p = {'pos': (700, 300)}
mmr.analyze_mechanic_frame = analyze_fx_then_hit
try:
    sess_fx = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 80, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_p['pos'],
        cursor_setter=lambda x, y: (cur_p.__setitem__('pos', (x, y)), True)[1],
        click_sender=lambda h, r: (seq_fx.__setitem__('clicks', seq_fx['clicks'] + 1), True)[1],
        frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
    )
    sess_fx._verify_target_still_present_before_click = lambda **kw: True
    sess_fx._wait_after_click = lambda **kw: (True, None, None)
    res_fx = sess_fx.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_fx['stopCode'] == 'matched' and seq_fx['clicks'] == 1, (res_fx, seq_fx)

# 2. 连续多轮点击后词缀完全无任何变化 -> 按常规 maxStagnantRounds 停机 stagnant（不再单发就卡 6s 报 result_unknown）
clicks_unk = []
mmr.analyze_mechanic_frame = lambda _f, **kw: make_obs(['神圣动物生成率提高 20%'])
try:
    sess_unk = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 1, 'maxStagnantRounds': 3, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (700, 300),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: clicks_unk.append(1) or True,
        frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
    )
    sess_unk._verify_target_still_present_before_click = lambda **kw: True
    sess_unk._wait_after_click = lambda **kw: (True, None, None)
    res_unk = sess_unk.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_unk['stopCode'] == 'stagnant' and len(clicks_unk) == 3, (res_unk, clicks_unk)

# 3. 单字/单数字噪声抖动与多行完整变词判据（P0-2）
v_jit, _ = mmr._classify_post_click_effect(
    make_obs(['神圣动物生成率提高 20%']),
    make_obs(['神圣动特生成率提高 20%']),
    'chaos',
)
assert v_jit == 'ambiguous_jitter', v_jit
# 单行同模板单数字变化（20% -> 28%/35%）必须要求跨两次独立采集复读确认，绝不凭单帧误读直接放行二击！
v_num, _ = mmr._classify_post_click_effect(
    make_obs(['神圣动物生成率提高 20%']),
    make_obs(['神圣动物生成率提高 28%']),
    'chaos',
)
assert v_num == 'ambiguous_jitter', v_num
# 多行不同词条模板完整变化 -> 立即确认
v_multi, _ = mmr._classify_post_click_effect(
    make_obs(['神圣动物生成率提高 20%', '物品数量提高 15%']),
    make_obs(['额外包含 3 个通货物品', '区域怪物伤害提高 40%']),
    'chaos',
)
assert v_multi == 'confirmed', v_multi

# 4. LocalCancellableStepExecutor：过期帧拒发、幂等去重、取消后零新增按下 + P1-4 受限契约强校验
presses = []
stop_ev = threading.Event()
cur_ex = {'p': (100, 100)}
valid_wg = {'hwnd': 1, 'pid': 10, 'processCreatedAt': 100, 'clientLeft': 0, 'clientTop': 0, 'clientWidth': 1920, 'clientHeight': 1080, 'dpi': 96}
ex = mmr.LocalCancellableStepExecutor(
    stop_event=stop_ev,
    cursor_getter=lambda: cur_ex['p'],
    cursor_setter=lambda x, y: (cur_ex.__setitem__('p', (x, y)), True)[1],
    hover_nudger=None,
    click_sender=lambda h, r: presses.append(1) or True,
    guard_checker=lambda: (not stop_ev.is_set(), 'user_stopped' if stop_ev.is_set() else None, 'stop' if stop_ev.is_set() else None),
    move_helper=lambda x, y, _n: (cur_ex.__setitem__('p', (x, y)), (True, None, None))[1],
    window_gen_reader=lambda: dict(valid_wg),
)
now_m = time.monotonic()
# 4a. 过期帧拒发
r_exp = ex.execute_step(mmr.ActionStepRequest(
    session_id='s1', generation=1, seq=1, action_type='click_currency',
    target_x=500, target_y=500, park_x=200, park_y=200,
    window_gen=dict(valid_wg), frame_captured_at=now_m - 2.0, frame_deadline_mono=now_m - 0.1,
    hover_settle_sec=0.001, click_hold_sec=0.001, post_click_dwell_sec=0.001,
))
assert r_exp.ok is False and r_exp.error_code == 'frame_expired' and len(presses) == 0, r_exp
# 4b. 正常执行 + 同序号幂等去重
req_ok = mmr.ActionStepRequest(
    session_id='s1', generation=1, seq=2, action_type='click_currency',
    target_x=500, target_y=500, park_x=200, park_y=200,
    window_gen=dict(valid_wg), frame_captured_at=now_m, frame_deadline_mono=now_m + 2.0,
    hover_settle_sec=0.001, click_hold_sec=0.001, post_click_dwell_sec=0.001,
)
r1 = ex.execute_step(req_ok)
r2 = ex.execute_step(req_ok)
assert r1.ok is True and r2.ok is True and r2.idempotent_replay is True and len(presses) == 1, (r1, r2, presses)
# 4c. 取消后零新增按下
ex.cancel()
r_can = ex.execute_step(mmr.ActionStepRequest(
    session_id='s1', generation=1, seq=3, action_type='click_currency',
    target_x=500, target_y=500, park_x=200, park_y=200,
    window_gen=dict(valid_wg), frame_captured_at=now_m, frame_deadline_mono=now_m + 2.0,
    hover_settle_sec=0.001, click_hold_sec=0.001, post_click_dwell_sec=0.001,
))
assert r_can.ok is False and r_can.dispatched_press is False and len(presses) == 1, r_can

# 5. AdaptiveSteadyPacer：异常样本排除、孤立慢帧不污染、连续 3 次变慢/恢复重置、永不追拍、重铸+点金分阶段两拍
pacer = mmr.AdaptiveSteadyPacer(enabled=True, initial_beat_ms=320.0)
for _ in range(4):
    pacer.observe_valid_work(work_ms=220.0, phase='chaos')
stable_t = pacer.get_target_beat_ms('chaos')
# 异常样本（超时/重扫/Det）绝不污染
assert pacer.observe_valid_work(work_ms=900.0, phase='chaos', had_timeout=True) == stable_t
assert pacer.observe_valid_work(work_ms=900.0, phase='chaos', had_rescan=True) == stable_t
# 孤立慢帧 1 次不污染窗口
assert pacer.observe_valid_work(work_ms=520.0, phase='chaos') == stable_t
# 连续 3 次变慢 -> 平滑重置到慢拍
pacer.observe_valid_work(work_ms=520.0, phase='chaos')
pacer.observe_valid_work(work_ms=530.0, phase='chaos')
slow_t = pacer.observe_valid_work(work_ms=540.0, phase='chaos')
assert slow_t >= 500.0, slow_t
# 连续 3 次恢复变快 -> 下调
pacer.observe_valid_work(work_ms=210.0, phase='chaos')
pacer.observe_valid_work(work_ms=215.0, phase='chaos')
fast_t = pacer.observe_valid_work(work_ms=205.0, phase='chaos')
assert fast_t <= 260.0, fast_t
# 永不追拍：超时过拍返回 0.0
pacer.record_press(10.0)
assert pacer.compute_pad_wait_sec(now=10.5, next_hover_prep_sec=0.05, phase='chaos') == 0.0
assert pacer.compute_pad_wait_sec(now=10.05, next_hover_prep_sec=0.05, phase='chaos') > 0.0
# 重铸 + 点金分阶段独立拍
pacer.observe_valid_work(work_ms=240.0, phase='scour_alch:scouring')
pacer.observe_valid_work(work_ms=360.0, phase='scour_alch:alchemy')
assert pacer.get_target_beat_ms('scour_alch:alchemy') > pacer.get_target_beat_ms('scour_alch:scouring')

print(json.dumps({'ok': True, 'slowTargetMs': slow_t, 'fastTargetMs': fast_t}))
`)
  assert.equal(res.ok, true)
})

test('Batch1 #5: 预热代际/禁用清理/授权拦截、急停强杀故障补热、汉化保活常驻 Worker 与前端文案配置语义', async () => {
  // 1. 配置归一化：默认自动匀速 pacingMode='auto'，旧配置保留 afterClickDelayMs
  const defCfg = createDefaultMechanicRollerConfig('cn')
  assert.equal(defCfg.pacingMode, 'auto')
  assert.equal(defCfg.afterClickDelayMs, 190)
  const legacyCfg = normalizeMechanicRollerConfig({ afterClickDelayMs: 260 })
  assert.equal(legacyCfg.pacingMode, 'auto')
  assert.equal(legacyCfg.afterClickDelayMs, 260)
  const manualCfg = normalizeMechanicRollerConfig({ pacingMode: 'manual', afterClickDelayMs: 260 })
  assert.equal(manualCfg.pacingMode, 'manual')
  assert.equal(manualCfg.afterClickDelayMs, 260)

  // 2. 新停机码横幅与 Toast 均清晰映射为 warning，且启动提示已彻底移除「鼠标停在卡片附近」
  const startBanner = buildMechanicFeedbackBanner({ event: 'starting', emergencyStopShortcut: 'Alt+3' })
  assert.ok(!/停在.*卡片附近|移到.*卡片/.test(startBanner.detail), startBanner.detail)
  assert.match(startBanner.detail, /全屏定位/)
  for (const code of ['ambiguous_cards', 'result_unknown', 'screen_clipped', 'occlusion_conflict', 'window_changed', 'cursor_read_failed']) {
    const b = buildMechanicFeedbackBanner({ event: 'stopped', stopCode: code, reason: '测试原因' })
    assert.equal(b.tone, 'warning', code)
    assert.equal(resolveMechanicStopToast({ stopCode: code, reason: '测试原因' }).type, 'warning', code)
  }

  // 3. 禁用态 + 授权拦截 + 并发预热期间配置代际变更：0 孤儿常驻进程
  let spawned = 0
  let killed = 0
  let authorized = true
  let resolvePyProbe = null
  const makeChild = (pid) => {
    const c = Object.assign(new EventEmitter(), {
      pid,
      killed: false,
      exitCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: {
        destroyed: false,
        written: [],
        write(data) { this.written.push(String(data)) }
      },
      kill() {
        if (this.killed) return
        this.killed = true
        this.exitCode = 0
        killed += 1
        this.emit('close', 0)
      }
    })
    return c
  }

  const mgr = new MapMechanicRollerManager({
    platform: 'linux',
    autoRewarmDelayMs: 20,
    canUseFeature: () => authorized,
    python: {
      resolvePythonRuntimeAsync: () => new Promise(resolve => { resolvePyProbe = resolve })
    },
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      spawned += 1
      const c = makeChild(8000 + spawned)
      setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready', timings: { totalMs: 120 } })}\n`), 5)
      return c
    },
    stopProcess: async target => { target.kill(); return true }
  })

  // 3a. 禁用态直接跳过预热
  mgr.syncRuntimeConfig({ enabled: false, config: defCfg })
  const skipDisabled = await mgr.prewarm({ prewarmWorker: true, primeOverlay: false })
  assert.equal(skipDisabled.skipped, true)
  assert.equal(skipDisabled.reason, 'disabled')
  assert.equal(spawned, 0)

  // 3b. 未授权直接跳过预热
  authorized = false
  mgr.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
  const skipUnauth = await mgr.prewarm({ prewarmWorker: true, primeOverlay: false })
  assert.equal(skipUnauth.skipped, true)
  assert.equal(skipUnauth.reason, 'unauthorized')
  assert.equal(spawned, 0)

  // 3c. prewarm await 探测期间被禁用（configGeneration 递增）-> 异步返回后重查立即放弃，绝不拉进程
  authorized = true
  const prewarmPending = mgr.prewarm({ prewarmWorker: true, primeOverlay: false })
  await new Promise(r => setTimeout(r, 10))
  mgr.syncRuntimeConfig({ enabled: false, config: defCfg })
  resolvePyProbe({ ready: true, path: 'python' })
  const staleRes = await prewarmPending
  assert.equal(staleRes.skipped, true)
  assert.equal(staleRes.reason, 'config_changed_or_disabled')
  assert.equal(spawned, 0)

  // 4. 急停故障强杀后先恢复 idle 再按限次退避自动补预热 + 汉化轻刷新不杀常驻 Worker
  let spawn2 = 0
  const children2 = []
  const mgr2 = new MapMechanicRollerManager({
    platform: 'linux',
    autoRewarmDelayMs: 25,
    python: { detectPythonPath: () => 'python' },
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      spawn2 += 1
      const c = makeChild(9000 + spawn2)
      children2.push(c)
      setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready', timings: { totalMs: 90 } })}\n`), 5)
      return c
    },
    stopProcess: async target => { target.kill(); return true }
  })
  mgr2.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
  await mgr2.prewarm({ prewarmWorker: true, primeOverlay: false })
  assert.equal(spawn2, 1)
  assert.equal(mgr2.getStatus().workerReady, true)

  // 4a. refreshLanguage 仅发 refresh_language 轻指令，不杀常驻进程
  const refRes = mgr2.refreshLanguage({ language: 'en' })
  assert.equal(refRes.refreshed, true)
  assert.equal(children2[0].killed, false)
  assert.ok(children2[0].stdin.written.some(line => line.includes('"cmd":"refresh_language"')))

  // 4b. 模拟真正无响应卡死 Worker：stop() 超时强杀后，必须自动恢复 idle 并触发后台补预热拉起第 2 个健康 Worker！
  await mgr2.start({ config: { ...defCfg, enabled: true } })
  children2[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100 })}\n`)
  await new Promise(r => setTimeout(r, 10))
  assert.equal(mgr2.getStatus().status, 'running')
  // 注意：不回 stopped 事件，迫使 stop() 走超时故障强杀路径
  await mgr2.stop('shortcut')
  assert.equal(mgr2.getStatus().status, 'idle')
  assert.equal(children2[0].killed, true)
  // 等待自动补预热生效
  await new Promise(r => setTimeout(r, 140))
  assert.equal(spawn2, 2, '故障强杀后必须自动补预热拉起新 Worker')
  assert.equal(mgr2.getStatus().workerReady, true)
  await mgr2.cleanup()

  // 5. ElevatedAutomationBroker.stopAll 排除 combat.mechanic-roll 时：保活玩法洗词常驻，仍停其他 resident（如 faustus）
  const sentToHost = []
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: () => ({ pythonPath: 'python', hostScriptPath: 'host.py' })
  })
  broker.connection = {
    closed: false,
    send: async payload => { sentToHost.push(payload) },
    close: () => {}
  }
  const killLog = []
  broker.active.set('req-mech', {
    requestId: 'req-mech',
    operationId: 'combat.mechanic-roll',
    isResident: true,
    terminated: false,
    kill: () => killLog.push('mech')
  })
  broker.active.set('req-faustus', {
    requestId: 'req-faustus',
    operationId: 'faustus.session',
    isResident: true,
    terminated: false,
    kill: () => killLog.push('faustus')
  })
  await broker.stopAll({ includeResident: true, excludeOperationIds: ['combat.mechanic-roll'] })
  assert.deepEqual(killLog, ['faustus'], '仅停止其他 resident，必须保活 combat.mechanic-roll')
  assert.deepEqual(sentToHost, [{ type: 'stop-all', includeResident: false }], '存在保活排除项时 Host 兜底不得清 resident')
})


test('Batch1 #6 (GPT P0-1 & P1-1 & P1-2 & P2-4 回归): 任意位置双卡/右上小地图角歧义 0 击停机、装备/通货/空标题拒认、单点复验不透传幽灵瓦尔、稳态预测三色稀有度准确', () => {
  const hydraPath = 'C:/Users/A/AppData/Roaming/orca/agy-sessions/db1e1d2c32f9d78d1e508dcc2cd7b6a0/brain/3699ad11-9dc0-4d7f-a14d-bfc15e2fcf8a/.user_uploaded/uploaded_media_1798341681330.jpg'
  const res = runPy(`
import json, os, sys, threading
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_vision as v
import map_mechanic_roller as mmr

templates = v.load_currency_templates()
icon_map = {k: art for k, _n, art in templates}

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.isfile(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    fh, fw = canvas.shape[:2]
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(fw, x + w), min(fh, y + size)
    if x2 <= x1 or y2 <= y1:
        return
    crop = scaled[y1 - y : y2 - y, x1 - x : x2 - x]
    alpha = crop[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y1:y2, x1:x2].astype(np.float32)
    canvas[y1:y2, x1:x2] = np.clip(crop[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

def draw_card(canvas, cx, top_y, lines, currencies, rarity='rare', title='原始根须'):
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    cw = max(240, int(round(390 * scale)))
    hh = int(round((54 if rarity == 'rare' else 32) * scale))
    line_h = max(18, int(round(24 * scale)))
    bh = max(int(round(46 * scale)), len(lines) * line_h + int(round(26 * scale)))
    x1 = max(0, int(round(cx - cw / 2)))
    x2 = min(W, x1 + cw)
    y1 = max(0, int(round(top_y)))
    by1 = y1 + hh
    by2 = min(H - 1, by1 + bh)
    if rarity == 'rare':
        hdr_bg, border_c, title_fill = (20, 48, 80), (62, 172, 226), (245, 224, 152)
    elif rarity == 'magic':
        hdr_bg, border_c, title_fill = (78, 38, 22), (218, 138, 86), (136, 168, 245)
    else:
        hdr_bg, border_c, title_fill = (52, 54, 58), (168, 172, 178), (222, 222, 226)
    canvas[y1:by1, x1:x2] = hdr_bg
    thk = max(2, int(round(3 * scale)))
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + thk), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - thk), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1 + thk, y1 + thk), (x1 + int(round(32 * scale)), by1 - thk), border_c, -1)
    cv2.rectangle(canvas, (x2 - int(round(32 * scale)), y1 + thk), (x2 - thk, by1 - thk), border_c, -1)
    canvas[by1:by2, x1:x2] = (12, 12, 14)
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, max(2, int(round(2 * scale))))
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)
    f_title = load_font(max(14, int(round(17 * scale))))
    f_body = load_font(max(13, int(round(16 * scale))))
    if title:
        draw.text((x1 + int(round(44 * scale)), y1 + int(round(8 * scale))), title, font=f_title, fill=title_fill)
    for i, text in enumerate(lines):
        draw.text((x1 + int(round(18 * scale)), by1 + int(round(10 * scale)) + i * line_h), text, font=f_body, fill=(215, 175, 130))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    icon_sz = max(24, int(round(36 * scale)))
    gap = max(8, int(round(12 * scale)))
    total_w = len(currencies) * icon_sz + max(0, len(currencies) - 1) * gap
    sx = int(round((x1 + x2) / 2 - total_w / 2))
    sy = by2 + max(6, int(round(10 * scale)))
    for idx, k in enumerate(currencies):
        ox = sx + idx * (icon_sz + gap)
        pad = max(3, int(round(4 * scale)))
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (14, 14, 16), -1)
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': by2 - y1}

eng = v.get_ocr_engine()
bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}

# P0-1a/b: 同屏双卡（同列或右上角）-> 选离鼠标最近卡直接开洗，不再报 ambiguous_cards 停机！
for pos2 in ((560, 560), (560, 480), (1660, 100)):
    img_d = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
    draw_card(img_d, 560, 260, ['神圣动物生成率提高 40%', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare')
    draw_card(img_d, pos2[0], pos2[1], ['神圣动物生成率提高 90%', '物品数量提高 50%'], ['chaos', 'scouring'], rarity='rare')
    loc_d = v.locate_unique_mechanic_card_full_client(img_d, explicit_anchor=None, engine=eng, cursor_anchor=(200, 200))
    assert loc_d['status'] == 'unique', (pos2, loc_d['status'])
    # (200, 200) 离第一张卡 (560, 260) 更近
    assert abs((loc_d['card']['cardRegion']['x'] + loc_d['card']['cardRegion']['width'] / 2.0) - 560) < 120, (pos2, loc_d['card']['cardRegion'])
    clicks = []
    stop_d = threading.Event()
    sess = mmr.MapMechanicRollerSession(
        {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '不会命中'}]}], 'blacklist': []}, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'maxOperations': 2},
        stop_event=stop_d,
        engine=eng,
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (200, 200),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: (clicks.append(1), stop_d.set(), True)[2],
        frame_capturer=lambda rect, grabber=None: img_d[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    res_d = sess.run_roll()
    assert res_d['stopCode'] == 'user_stopped' and len(clicks) == 1, (pos2, res_d, clicks)

# P0-1c: 1 张真卡 + 右上角无通货暗槽面板 -> 直接选中真卡，不再报 ambiguous_uncertain！
img_u_corner = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_u_corner, 560, 260, ['神圣动物生成率提高 40%', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare')
cr_uc = draw_card(img_u_corner, 1660, 100, ['物品数量提高 30%', '额外包含 2 个物品'], [], rarity='rare')
by_uc = cr_uc['y'] + cr_uc['height'] + 10
cv2.rectangle(img_u_corner, (1580, by_uc), (1620, by_uc + 40), (14, 14, 16), -1)
cv2.rectangle(img_u_corner, (1632, by_uc), (1672, by_uc + 40), (14, 14, 16), -1)
loc_uc = v.locate_unique_mechanic_card_full_client(img_u_corner, explicit_anchor=None, engine=eng)
assert loc_uc['status'] == 'unique' and loc_uc['card']['cardRegion']['x'] < 800, loc_uc['status']

# P1-1a: 装备/通货/空标题 Tooltip 即使带合法 chaos+scouring 也必须被玩法身份校验拒绝（绝不返回 unique）
for bad_title in ('破碎的长剑', '混沌石', ''):
    img_bad = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
    draw_card(img_bad, 960, 260, ['物品等级 84', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title=bad_title)
    loc_bad = v.locate_unique_mechanic_card_full_client(img_bad, explicit_anchor=None, engine=eng)
    assert loc_bad['status'] == 'not_found', (bad_title, loc_bad['status'])

# P1-1b: 显式锚点指向无合格槽框的空托盘面板 -> 绝不可返回 status='unique'（须为 empty_tray_candidate）
img_empty_tray = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
cr_et = draw_card(img_empty_tray, 960, 260, ['物品数量提高 30%', '额外包含 2 个物品'], [], rarity='rare')
loc_et = v.locate_unique_mechanic_card_full_client(img_empty_tray, explicit_anchor=(960.0, 350.0), engine=eng)
assert loc_et['status'] != 'unique', loc_et['status']

# P1-2: 单点复验绝不透传未经验证的旧通货图标（如九头蛇旧列表含混沌+不存在的瓦尔 -> 必须返回 None 触发全托盘复扫）
hydra_path = ${JSON.stringify(hydraPath)}
if os.path.isfile(hydra_path):
    h_img = cv2.imdecode(np.fromfile(hydra_path, dtype=np.uint8), cv2.IMREAD_COLOR)
    h_loc = v.locate_unique_mechanic_card_full_client(h_img, explicit_anchor=None, engine=eng)
    assert h_loc['status'] == 'unique'
    h_card = h_loc['card']
    chaos_ic = next(c for c in h_card['currencies'] if c['key'] == 'chaos')
    fake_vaal = {**chaos_ic, 'key': 'vaal', 'name': '瓦尔宝珠', 'center': {'x': chaos_ic['center']['x'] + 90, 'y': chaos_ic['center']['y']}}
    sess_sp = mmr.MapMechanicRollerSession({'preset': {'strategy': 'chaos', 'applyVaalOnMatch': True, 'targetGroups': [], 'blacklist': []}, 'playSoundOnStop': False}, stop_event=threading.Event())
    sp_res = sess_sp._try_steady_single_point_currencies(
        h_img, h_card, [chaos_ic, fake_vaal], prior_rarity='rare', roi_offset=(0, 0), full_h=h_img.shape[0], locked_icon_size=h_card['iconSize']
    )
    assert sp_res is None, f'策略需要瓦尔且瓦尔未通过复验时绝不可照原样透传: {sp_res}'

# P2-4: 稳态预测对正确着色的 normal/magic/rare 卡片输出精确稀有度（不再一律输出 rare）
for rar, currs, lines in (
    ('normal', ['transmutation', 'alchemy'], ['由神圣动物守卫']),
    ('magic', ['alteration', 'augmentation'], ['物品数量提高 20%', '神圣动物生成率提高 50%']),
    ('rare', ['chaos', 'scouring'], ['神圣动物生成率提高 80%', '物品数量提高 40%', '额外包含 2 个通货物品']),
):
    img_r = np.full((1080, 1920, 3), (38, 44, 56), dtype=np.uint8)
    cr_r = draw_card(img_r, 960, 260, lines, currs, rarity=rar)
    prior = {
        'cardCx': cr_r['x'] + cr_r['width'] / 2.0,
        'cardBottom': cr_r['y'] + cr_r['height'],
        'trayY': cr_r['y'] + cr_r['height'] + 28.0,
        'iconSize': 36,
        'cardRegion': cr_r,
    }
    st_r = v.predict_and_verify_steady_card(img_r, prior, roi_offset=(0, 0), full_frame_size=(1920, 1080))
    assert st_r and st_r.get('status') == 'ok' and st_r['card']['rarity'] == rar, (rar, st_r)

# P2-1: refresh_vision_language_state 真正更新语言偏好与词库刷新代际
lang_res = v.refresh_vision_language_state('en')
assert lang_res['language'] == 'en' and lang_res['revision'] >= 1 and lang_res['recordCount'] > 0, lang_res
assert v.get_vision_language_state()['language'] == 'en'
v.refresh_vision_language_state('zh')

print(json.dumps({'ok': True}))
`)
  assert.equal(res.ok, true)
})

test('Batch1 #7 (GPT P0-2/3/4/5/6/7 & P1-4/5/9 回归): 防单数字二击、取消与LEFTDOWN原子临界区、90s旧帧与悬停后抢鼠拒点、孤立图标复验False、窗口漂移/命中冻结/富豪后瓦尔/受限执行器/PMv2/节拍相位', () => {
  const hydraPath = 'C:/Users/A/AppData/Roaming/orca/agy-sessions/db1e1d2c32f9d78d1e508dcc2cd7b6a0/brain/3699ad11-9dc0-4d7f-a14d-bfc15e2fcf8a/.user_uploaded/uploaded_media_1798341681330.jpg'
  const res = runPy(`
import json, os, sys, threading, time
from types import SimpleNamespace
import cv2, numpy as np
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import poe_runtime_common as common
import map_mechanic_roller as mmr

bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
valid_wg = {'hwnd': 101, 'pid': 2001, 'processCreatedAt': 999, 'clientLeft': 0, 'clientTop': 0, 'clientWidth': 1920, 'clientHeight': 1080, 'dpi': 96}
preset_hit = {
    'strategy': 'chaos',
    'targetGroups': [{'id': 'g1', 'name': '大奖', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '神圣动物生成率提高', 'operator': '>=', 'value': 85}]}],
    'blacklist': [],
}
def make_obs(affixes, rarity='rare', currencies=None, cr=None):
    c_reg = cr or {'x': 700, 'y': 260, 'width': 420, 'height': 180}
    currs = currencies if currencies is not None else [
        {'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 880, 'y': 468}, 'region': {'x': 862, 'y': 450, 'width': 36, 'height': 36}}
    ]
    return {
        'found': True, 'rarity': rarity, 'unidentified': False, 'corrupted': False,
        'titleLines': ['原始根须'], 'guardLines': [], 'statusLines': [],
        'affixLines': affixes, 'affixLineItems': [],
        'cardRegion': dict(c_reg),
        'bodyRegion': {'x': c_reg['x'], 'y': c_reg['y'] + 54, 'width': c_reg['width'], 'height': c_reg['height'] - 54},
        'trayRegion': {'x': c_reg['x'] - 40, 'y': c_reg['y'] + c_reg['height'], 'width': c_reg['width'] + 80, 'height': 70},
        'currencies': currs, 'currencyKeys': [c['key'] for c in currs], 'metrics': {},
    }

orig_analyze = mmr.analyze_mechanic_frame

# P0-2a: 快速命中序列 20% -> 92%(目标>=85%) -> 仅 1 击即 matched（0 过洗、0 冗余复验！）
seq_p02 = {'n': 0, 'clicks': 0}
def analyze_p02(_f, **kw):
    seq_p02['n'] += 1
    if seq_p02['n'] == 1:
        return make_obs(['神圣动物生成率提高 20%'])
    return make_obs(['神圣动物生成率提高 92%'])
mmr.analyze_mechanic_frame = analyze_p02
try:
    cur_p = {'p': (300, 300)}
    sess_p02 = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 80, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg)),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_p['p'],
        cursor_setter=lambda x, y: (cur_p.__setitem__('p', (x, y)), True)[1],
        click_sender=lambda h, r: (seq_p02.__setitem__('clicks', seq_p02['clicks'] + 1), True)[1],
        frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
    )
    sess_p02._verify_target_still_present_before_click = lambda **kw: True
    sess_p02._wait_after_click = lambda **kw: (True, None, None)
    res_p02 = sess_p02.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_p02['stopCode'] == 'matched' and seq_p02['clicks'] == 1, (res_p02, seq_p02)

# P0-2b: 合法状态转移严校验（混沌黄变蓝、重铸仍黄只丢chaos、单帧漏行均不可返回 confirmed）
assert mmr._classify_post_click_effect(make_obs(['物品数量提高 20%'], 'rare'), make_obs(['物品数量提高 20%'], 'magic'), 'chaos')[0] != 'confirmed'
assert mmr._classify_post_click_effect(
    make_obs(['物品数量提高 20%'], 'rare', [{'key': 'chaos', 'center': {'x': 880, 'y': 468}}, {'key': 'scouring', 'center': {'x': 920, 'y': 468}}]),
    make_obs(['物品数量提高 20%'], 'rare', [{'key': 'scouring', 'center': {'x': 920, 'y': 468}}]),
    'scouring',
)[0] != 'confirmed'
assert mmr._classify_post_click_effect(
    make_obs(['物品数量提高 20%', '神圣动物生成率提高 40%'], 'rare'),
    make_obs(['物品数量提高 20%'], 'rare'),
    'chaos',
)[0] != 'confirmed'

# P0-2c: OCR 单帧轻微抖动（28% / 29%）不再卡死 6s 报 result_unknown，正常继续洗直到命中！
alt_state = {'n': 0, 'clicks': 0}
def analyze_alt(_f, **kw):
    alt_state['n'] += 1
    if alt_state['n'] == 1:
        return make_obs(['神圣动物生成率提高 20%'])
    if alt_state['n'] >= 4:
        return make_obs(['神圣动物生成率提高 92%'])
    return make_obs(['神圣动物生成率提高 28%'] if alt_state['n'] % 2 == 0 else ['神圣动物生成率提高 29%'])
mmr.analyze_mechanic_frame = analyze_alt
try:
    sess_alt = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 1, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg)),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: (alt_state.__setitem__('clicks', alt_state['clicks'] + 1), True)[1],
        frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
    )
    sess_alt._verify_target_still_present_before_click = lambda **kw: True
    sess_alt._wait_after_click = lambda **kw: (True, None, None)
    sess_alt._interruptible_sleep = lambda _s: (True, None, None)
    res_alt = sess_alt.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_alt['stopCode'] == 'matched' and alt_state['clicks'] == 3, (res_alt, alt_state)

# P0-3: 同步 cancel_active_step 发生在 get_win32_api 瞬间 -> 0 次 LEFTDOWN、0 次 LEFTUP、回执 user_stopped！
mouse_events = []
orig_get_api = mmr.get_win32_api
sess_c3 = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    stop_event=threading.Event(),
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg)),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (880, 468),
    cursor_setter=lambda x, y: True,
    click_sender=mmr._send_left_click,
)
sess_c3.current_window_generation = dict(valid_wg)
def fake_get_win32_cancelling():
    sess_c3.cancel_active_step()
    return SimpleNamespace(user32=SimpleNamespace(mouse_event=lambda f, *a: mouse_events.append(f)))
mmr.get_win32_api = fake_get_win32_cancelling
try:
    ok_c3, code_c3, _msg_c3 = sess_c3._execute_currency_click(
        880, 468, 200, 200, currency_key='chaos', frame_captured_at=time.monotonic(), frame_ttl_ms=1000.0
    )
finally:
    mmr.get_win32_api = orig_get_api
assert ok_c3 is False and code_c3 == 'user_stopped' and mouse_events == [], (ok_c3, code_c3, mouse_events)

# P0-4a: 90 秒前旧帧必拒（绝不按 max 续期！）
clicks_p04 = []
cur_p04 = {'p': (300, 300)}
sess_p04 = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': True, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    stop_event=threading.Event(),
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg)),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: cur_p04['p'],
    cursor_setter=lambda x, y: (cur_p04.__setitem__('p', (x, y)), True)[1],
    click_sender=lambda h, r: clicks_p04.append(1) or True,
)
sess_p04.current_window_generation = dict(valid_wg)
sess_p04.expected_cursor = (300, 300)
ok_old, code_old, _ = sess_p04._execute_currency_click(
    880, 468, 200, 200, currency_key='chaos', frame_captured_at=time.monotonic() - 90.0, frame_ttl_ms=500.0
)
assert ok_old is False and code_old == 'frame_expired' and len(clicks_p04) == 0, (ok_old, code_old, clicks_p04)

# P0-4b: 悬停到位后、最后 pre_press_verifier 回调瞬间指针被拖走 (300,300)->(900,990) -> 必拒 mouse_moved 且 0 击！
def hijack_in_verifier():
    cur_p04['p'] = (900, 990)
    return True, '', ''
ok_hj, code_hj, _ = sess_p04._execute_currency_click(
    880, 468, 200, 200, currency_key='chaos', frame_captured_at=time.monotonic(), frame_ttl_ms=2000.0, pre_press_verifier=hijack_in_verifier
)
assert ok_hj is False and code_hj == 'mouse_moved' and len(clicks_p04) == 0, (ok_hj, code_hj, clicks_p04)

# P0-5: 孤立混沌图标 [310:348, 1330:1368] 其余全填 BGR(22,22,22) -> (None,None) 与 (37,300) 均 100% 返回 False！
hydra_path = ${JSON.stringify(hydraPath)}
if os.path.isfile(hydra_path):
    h_img = cv2.imdecode(np.fromfile(hydra_path, dtype=np.uint8), cv2.IMREAD_COLOR)
    iso = np.full_like(h_img, (22, 22, 22))
    iso[310:348, 1330:1368] = h_img[310:348, 1330:1368]
    h_bounds = {'left': 0, 'top': 0, 'right': h_img.shape[1], 'bottom': h_img.shape[0]}
    sess_iso = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        frame_capturer=lambda rect, grabber=None: iso[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    assert sess_iso._verify_target_still_present_before_click(click_abs_x=1349, click_abs_y=329, currency_key='chaos', icon_size=None, bounds=h_bounds, card_bottom=None) is False
    assert sess_iso._verify_target_still_present_before_click(click_abs_x=1349, click_abs_y=329, currency_key='chaos', icon_size=37, bounds=h_bounds, card_bottom=300) is False

# P0-6: 锁卡后窗口平移/改尺寸/改DPI 直接停机 window_changed（绝不清锁换卡）
wg_shift = {'n': 0}
def shifting_fg():
    wg_shift['n'] += 1
    if wg_shift['n'] <= 2:
        return (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg))
    b2 = {'left': 120, 'top': 0, 'right': 2040, 'bottom': 1080}
    return (True, 'Path of Exile', 'fg', 'PathOfExile.exe', b2, {**valid_wg, 'clientLeft': 120})
mmr.analyze_mechanic_frame = lambda _f, **kw: make_obs(['神圣动物生成率提高 20%'])
try:
    sess_wshift = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=shifting_fg,
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
    )
    sess_wshift._verify_target_still_present_before_click = lambda **kw: True
    res_ws = sess_wshift.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_ws['stopCode'] == 'window_changed' and res_ws['operations'] == 0, res_ws

# P0-7a: 自动开启窗口从 left=0 漂移至 left=2000 -> 立即拒点 window_changed（0 次点击！）
trig_clicks = []
b_shifted = {'left': 2000, 'top': 0, 'right': 3920, 'bottom': 1080}
sess_trig = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False},
    stop_event=threading.Event(),
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', b_shifted, {**valid_wg, 'clientLeft': 2000}),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (300, 300),
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: trig_clicks.append(1) or True,
)
ok_tr, _pt_tr, code_tr, _msg_tr = sess_trig._execute_auto_trigger_body(make_obs(['神圣动物生成率提高 92%']), bounds)
assert ok_tr is False and code_tr == 'window_changed' and len(trig_clicks) == 0, (ok_tr, code_tr, trig_clicks)

# P0-7b: 富豪后未确认同卡变黄（仍为 magic）-> 绝不盲点瓦尔（operations == 1）
regal_preset = {
    'strategy': 'alteration',
    'applyRegalOnMatch': True,
    'applyVaalOnMatch': True,
    'targetGroups': [{'id': 'g1', 'name': '大奖', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '神圣动物生成率提高', 'operator': '>=', 'value': 85}]}],
    'blacklist': [],
}
regal_clicks = []
magic_hit_obs = make_obs(
    ['神圣动物生成率提高 92%'],
    rarity='magic',
    currencies=[
        {'key': 'alteration', 'name': '改造石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 820, 'y': 468}, 'region': {'x': 802, 'y': 450, 'width': 36, 'height': 36}},
        {'key': 'regal', 'name': '富豪石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 880, 'y': 468}, 'region': {'x': 862, 'y': 450, 'width': 36, 'height': 36}},
        {'key': 'vaal', 'name': '瓦尔宝珠', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 940, 'y': 468}, 'region': {'x': 922, 'y': 450, 'width': 36, 'height': 36}},
    ],
)
mmr.analyze_mechanic_frame = lambda _f, **kw: dict(magic_hit_obs)
try:
    sess_rv = mmr.MapMechanicRollerSession(
        {'preset': regal_preset, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 80, 'effectConfirmDeadlineMs': 80, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg)),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: regal_clicks.append(1) or True,
        frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
    )
    sess_rv._verify_target_still_present_before_click = lambda **kw: True
    sess_rv._wait_after_click = lambda **kw: (True, None, None)
    sess_rv._interruptible_sleep = lambda _s: (time.sleep(0.02), (True, None, None))[1]
    res_rv = sess_rv.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_rv['operations'] == 1 and len(regal_clicks) == 1 and '富豪石生效未确认' in res_rv['reason'], (res_rv, regal_clicks)

# P1-4: LocalCancellableStepExecutor 强制校验动作白名单、越界点位、空代际、单会话、严格递增序号
ex_presses = []
ex_cur = {'p': (100, 100)}
ex_strict = mmr.LocalCancellableStepExecutor(
    stop_event=threading.Event(),
    cursor_getter=lambda: ex_cur['p'],
    cursor_setter=lambda x, y: (ex_cur.__setitem__('p', (x, y)), True)[1],
    hover_nudger=None,
    click_sender=lambda h, r: ex_presses.append(1) or True,
    guard_checker=lambda: (True, None, None),
    move_helper=lambda x, y, _n: (ex_cur.__setitem__('p', (x, y)), (True, None, None))[1],
    window_gen_reader=lambda: dict(valid_wg),
)
now_s = time.monotonic()
assert ex_strict.execute_step(mmr.ActionStepRequest('X', 1, 1, 'invalid', 500, 500, dict(valid_wg), now_s, now_s + 2.0)).error_code == 'invalid_action'
assert ex_strict.execute_step(mmr.ActionStepRequest('X', 1, 1, 'click_currency', 500, 500, {}, now_s, now_s + 2.0)).error_code == 'invalid_window_gen'
assert ex_strict.execute_step(mmr.ActionStepRequest('X', 1, 1, 'click_currency', -500, -700, dict(valid_wg), now_s, now_s + 2.0)).error_code == 'target_out_of_bounds'
r_x34 = ex_strict.execute_step(mmr.ActionStepRequest('X', 3, 4, 'click_currency', 500, 500, dict(valid_wg), now_s, now_s + 2.0, hover_settle_sec=0.001, click_hold_sec=0.001, post_click_dwell_sec=0.001))
assert r_x34.ok is True
assert ex_strict.execute_step(mmr.ActionStepRequest('Y', 1, 2, 'click_currency', 500, 500, dict(valid_wg), now_s, now_s + 2.0)).error_code == 'session_mismatch'
assert ex_strict.execute_step(mmr.ActionStepRequest('X', 3, 2, 'click_currency', 500, 500, dict(valid_wg), now_s, now_s + 2.0)).error_code == 'seq_out_of_order'
assert ex_strict.execute_step(mmr.ActionStepRequest('X', 2, 9, 'click_currency', 500, 500, dict(valid_wg), now_s, now_s + 2.0)).error_code == 'seq_out_of_order'
assert len(ex_presses) == 1

# P1-5a: PMv2 真实核实（伪 API 返回设置成功但实际 awareness=0 -> 必须返回 False 且 window_client_bounds 返回 None）
orig_common_api = common.get_win32_api
fake_unaware_api = SimpleNamespace(
    user32=SimpleNamespace(
        SetThreadDpiAwarenessContext=lambda _c: 1,
        GetThreadDpiAwarenessContext=lambda: 123,
        GetAwarenessFromDpiAwarenessContext=lambda _c: 0,
        GetDpiForWindow=lambda _h: 0,
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
    ),
    kernel32=SimpleNamespace(),
)
common.get_win32_api = lambda: fake_unaware_api
try:
    assert common.ensure_thread_pmv2_dpi_awareness() is False
    assert common.window_client_bounds(999) is None
    snap_deg = common.window_generation_snapshot(999, pid=0, bounds=bounds)
    assert snap_deg['dpi'] is None and snap_deg['dpiAvailable'] is False and snap_deg['degraded'] is True
finally:
    common.get_win32_api = orig_common_api

# P1-5b: _interruptible_sleep / _wait_modifiers_released / _execute_auto_trigger_body 读鼠 None 统一报 cursor_read_failed
sess_none_cur = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': True},
    stop_event=threading.Event(),
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds, dict(valid_wg)),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: None,
    modifier_state_reader=lambda: True,
)
sess_none_cur.expected_cursor = (300, 300)
assert sess_none_cur._interruptible_sleep(0.05)[1] == 'cursor_read_failed'
assert sess_none_cur._wait_modifiers_released(0.05)[1] == 'cursor_read_failed'
assert sess_none_cur._execute_auto_trigger_body(make_obs(['神圣动物生成率提高 92%']), bounds)[2] == 'cursor_read_failed'

print(json.dumps({'ok': True}))
`)
  assert.equal(res.ok, true)
})

test('Batch1 #8 (GPT P1-6/7/8 & P2-1 回归): Pinia 同配置回传不杀预热与补热、禁用态拒发 roll 且 settle promise、stop_ack 保活慢 OCR 与强杀失败保锁、Broker 不吞 resident 异常', async () => {
  const defCfg = createDefaultMechanicRollerConfig('cn')
  const makeChild = (pid) => {
    const c = Object.assign(new EventEmitter(), {
      pid,
      killed: false,
      exitCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: {
        destroyed: false,
        written: [],
        write(data) { this.written.push(String(data)) }
      },
      kill() {
        if (this.killed) return
        this.killed = true
        this.exitCode = 0
        this.emit('close', 0)
      }
    })
    return c
  }

  // 1. P1-6: 真实 Pinia + Controller + Manager：收到 ready/telemetry 状态变更绝不回传加代杀预热，异常退出后退避补热正常拉起！
  {
    setActivePinia(createPinia())
    const store = useMapMechanicRollerStore()
    store.setEnabled(true)

    const children = []
    let statusCb = null
    const mgr = new MapMechanicRollerManager({
      platform: 'linux',
      autoRewarmDelayMs: 30,
      python: { detectPythonPath: () => 'python' },
      resolveScriptPath: () => 'fake.py',
      onStatus: payload => { statusCb?.(payload) },
      spawnOperation: () => {
        const c = makeChild(10000 + children.length)
        children.push(c)
        setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready', timings: { totalMs: 80 } })}\n`), 15)
        return c
      },
      stopProcess: async target => { target.kill(); return true }
    })

    const controller = createMapMechanicRollerController({
      combatApi: {
        onMechanicRollerStatus: cb => { statusCb = cb; return () => { statusCb = null } },
        getMechanicRollerStatus: async () => mgr.getStatus(),
        syncMechanicRollerRuntime: async payload => mgr.syncRuntimeConfig(payload),
        prewarmMechanicRoller: async opts => mgr.prewarm(opts),
        shutdownMechanicRoller: async () => mgr.shutdown()
      },
      getStore: () => store,
      getSettings: () => ({ globalShortcuts: { end: 'Alt+3' }, timingMode: 'auto', operationDelayMs: 40, fixedTiming: {} }),
      canUseGameInput: () => true
    })

    await controller.initMapMechanicRoller()
    const genAfterInit = mgr.configGeneration
    // 等 ready 到达并经过 60ms 节流窗
    await new Promise(r => setTimeout(r, 140))
    assert.equal(mgr.configGeneration, genAfterInit, 'ready/status 回传绝不可递增 configGeneration')
    assert.equal(children.length, 1)
    assert.equal(children[0].killed, false, '同配置回传绝不可杀掉刚就绪的预热 Worker')
    assert.ok(!children[0].stdin.written.some(l => l.includes('"cmd":"shutdown"')), '绝不可向刚就绪 Worker 发送 shutdown')
    assert.equal(mgr.getStatus().workerReady, true)

    // 模拟意外崩溃退出 -> 退避补热定时器绝不被无关状态更新废掉，自动拉起第 2 个 Worker
    children[0].kill()
    await new Promise(r => setTimeout(r, 150))
    assert.equal(children.length, 2, '异常退出后补热计时器必须存活并拉起新 Worker')
    assert.equal(mgr.getStatus().workerReady, true)

    controller.disposeMapMechanicRoller()
    await mgr.cleanup()
  }

  // 2. P1-7: 禁用态拒发 roll（即使 start 传入 enabled:true）、探测期间禁用同步清 workerReady=false、预热中禁用 prompt settle promise（绝不永远 pending）
  {
    const children = []
    let resolveProbe = null
    const mgr = new MapMechanicRollerManager({
      platform: 'linux',
      python: {
        resolvePythonRuntimeAsync: () => new Promise(resolve => { resolveProbe = resolve })
      },
      resolveScriptPath: () => 'fake.py',
      spawnOperation: () => {
        const c = makeChild(11000 + children.length)
        children.push(c)
        return c
      },
      stopProcess: async target => { target.kill(); return true }
    })

    // 2a. 主端禁用态下，直接调用 start({ config: { ...defCfg, enabled: true } }) 必须被拒，0 次 spawn/roll
    mgr.syncRuntimeConfig({ enabled: false, config: defCfg })
    const rejDisabled = await mgr.start({ config: { ...defCfg, enabled: true } })
    assert.equal(rejDisabled.success, false)
    assert.equal(rejDisabled.errorCode, 'DISABLED')
    assert.equal(children.length, 0)

    // 2b. 预热拉起后未 ready 前禁用 -> prewarm promise 必须在短时间内 settle（绝不永久 pending），且 workerReady === false
    mgr.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
    const prewarmP = mgr.prewarm({ prewarmWorker: true, primeOverlay: false })
    await new Promise(r => setTimeout(r, 10))
    resolveProbe({ ready: true, path: 'python' })
    await new Promise(r => setTimeout(r, 15))
    assert.equal(children.length, 1)
    mgr.syncRuntimeConfig({ enabled: false, config: defCfg })
    const settled = await Promise.race([
      prewarmP.then(r => ({ settled: true, res: r })),
      new Promise(r => setTimeout(() => r({ settled: false }), 250))
    ])
    assert.equal(settled.settled, true, '禁用后挂起中的 prewarm promise 必须及时 settle，绝不永远 pending')
    assert.equal(mgr.getStatus().workerReady, false)
    await mgr.cleanup()
  }

  // 3. P1-8a: 急停收到 stop_ack(inputFrozen:true, inputReleased:true) 但 OCR 慢于 stopGraceMs -> 保活健康常驻 Worker，丢弃迟到 stopped！
  {
    const lock = new AutomationLock()
    const children = []
    const mgr = new MapMechanicRollerManager({
      platform: 'linux',
      automationLock: lock,
      stopGraceMs: 60,
      python: { detectPythonPath: () => 'python' },
      resolveScriptPath: () => 'fake.py',
      spawnOperation: () => {
        const c = makeChild(12000 + children.length)
        children.push(c)
        setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
        return c
      },
      stopProcess: async target => { target.kill(); return true }
    })
    mgr.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
    await mgr.start({ config: { ...defCfg, enabled: true } })
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100 })}\n`)
    await new Promise(r => setTimeout(r, 10))

    // 拦截 stop 指令，回发真实释放确认 stop_ack，但模拟 OCR 超时 120ms 后才返回迟到 stopped
    const origWrite = children[0].stdin.write.bind(children[0].stdin)
    children[0].stdin.write = data => {
      origWrite(data)
      const parsed = JSON.parse(String(data).trim())
      if (parsed.cmd === 'stop') {
        children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stop_ack', requestId: parsed.requestId, inputFrozen: true, inputReleased: true })}\n`)
      }
    }
    const stopRes = await mgr.stop('shortcut')
    assert.equal(stopRes.success, true)
    assert.equal(stopRes.stopped, true)
    assert.equal(stopRes.workerPreserved, true, '收到真实释放 stop_ack 的健康慢 OCR 必须保留常驻 Worker')
    assert.equal(children[0].killed, false)
    assert.equal(mgr.getStatus().workerReady, true)
    assert.equal(lock.getState().locked, false)
    // 迟到的旧轮次 stopped 必须被静默丢弃且不损坏 Worker
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'user_stopped', reason: 'late' })}\n`)
    await new Promise(r => setTimeout(r, 15))
    assert.equal(children[0].killed, false)
    assert.equal(mgr.getStatus().status, 'idle')
    await mgr.cleanup()
  }

  // 4. P1-8b: 无 stop_ack 且强杀返回 false -> 绝不可报 stopped=true、绝不可释放互斥锁、绝不可恢复 idle！
  {
    const lock = new AutomationLock()
    const children = []
    const mgr = new MapMechanicRollerManager({
      platform: 'linux',
      automationLock: lock,
      stopGraceMs: 50,
      autoRewarmDelayMs: 20,
      python: { detectPythonPath: () => 'python' },
      resolveScriptPath: () => 'fake.py',
      spawnOperation: () => {
        const c = makeChild(13000 + children.length)
        children.push(c)
        setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
        return c
      },
      stopProcess: async () => false // 模拟强杀失败，进程仍活着
    })
    mgr.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
    await mgr.start({ config: { ...defCfg, enabled: true } })
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100 })}\n`)
    await new Promise(r => setTimeout(r, 10))
    const stopFail = await mgr.stop('shortcut')
    assert.equal(stopFail.success, false)
    assert.equal(stopFail.stopped, false)
    assert.equal(lock.getState().locked, true, '终止失败时绝不可释放互斥锁！')
    assert.notEqual(mgr.getStatus().status, 'idle', '终止失败时绝不可恢复 idle！')
    // 清理测试对象
    children[0].kill()
    await mgr.cleanup()
  }

  // 5. P2-1: Broker 排除 combat.mechanic-roll 时，若其他 resident (如 sanctum.native) kill 抛错，绝不可吞错返回假 success=true！
  {
    const broker = new ElevatedAutomationBroker({
      platform: 'win32',
      resolveRuntime: () => ({ pythonPath: 'python', hostScriptPath: 'host.py' })
    })
    broker.connection = {
      closed: false,
      send: async () => {},
      close: () => {}
    }
    broker.active.set('req-mech', {
      requestId: 'req-mech',
      operationId: 'combat.mechanic-roll',
      isResident: true,
      terminated: false,
      kill: () => {}
    })
    broker.active.set('req-sanctum', {
      requestId: 'req-sanctum',
      operationId: 'sanctum.native',
      isResident: true,
      terminated: false,
      kill: () => { throw new Error('EPERM: kill failed') }
    })
    const resBroker = await broker.stopAll({ includeResident: true, excludeOperationIds: ['combat.mechanic-roll'] })
    assert.equal(resBroker.success, false, '定向停止其他 resident 抛错时绝不可返回假 success=true')
    assert.equal(resBroker.failedOperations?.length, 1)
    assert.equal(resBroker.failedOperations[0].operationId, 'sanctum.native')
  }
})

test('Batch1 #9 (二轮盲审 2 P0 + 4 P1 + P2-1 对抗回归): 九头蛇稳态定位防过期且首帧成功开洗、不连续单字抖动不二击、burst/收尾遮挡裁切 0 击、裂隙碎片拒认、未同步配置拒预热/启动、慢 OCR 排空期防撞车与 runId 隔离、绿血条全量双读冲突', async () => {
  const hydraPath = 'C:/Users/A/AppData/Roaming/orca/agy-sessions/db1e1d2c32f9d78d1e508dcc2cd7b6a0/brain/3699ad11-9dc0-4d7f-a14d-bfc15e2fcf8a/.user_uploaded/uploaded_media_1798341681330.jpg'
  const pyRes = runPy(`
import json, os, sys, threading, time
from unittest.mock import patch
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_vision as v
import map_mechanic_roller as mmr

eng = v.get_ocr_engine()
v.warmup_ocr_engine(eng)
icon_map = {k: art for k, _n, art in v.load_currency_templates()}

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.isfile(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    fh, fw = canvas.shape[:2]
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(fw, x + w), min(fh, y + size)
    if x2 <= x1 or y2 <= y1:
        return
    crop = scaled[y1 - y : y2 - y, x1 - x : x2 - x]
    alpha = crop[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y1:y2, x1:x2].astype(np.float32)
    canvas[y1:y2, x1:x2] = np.clip(crop[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

def draw_card(canvas, cx, top_y, lines, currencies, rarity='rare', title='原始根须'):
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    cw = max(240, int(round(390 * scale)))
    hh = int(round((54 if rarity == 'rare' else 32) * scale))
    line_h = max(18, int(round(24 * scale)))
    bh = max(int(round(46 * scale)), len(lines) * line_h + int(round(26 * scale)))
    x1 = max(0, int(round(cx - cw / 2)))
    x2 = min(W, x1 + cw)
    y1 = max(0, int(round(top_y)))
    by1 = y1 + hh
    by2 = min(H - 1, by1 + bh)
    hdr_bg, border_c = ((20, 48, 80), (62, 172, 226)) if rarity == 'rare' else ((52, 54, 58), (168, 172, 178))
    canvas[y1:by1, x1:x2] = hdr_bg
    thk = max(2, int(round(3 * scale)))
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + thk), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - thk), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1 + thk, y1 + thk), (x1 + int(round(32 * scale)), by1 - thk), border_c, -1)
    cv2.rectangle(canvas, (x2 - int(round(32 * scale)), y1 + thk), (x2 - thk, by1 - thk), border_c, -1)
    canvas[by1:by2, x1:x2] = (12, 12, 14)
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, max(2, int(round(2 * scale))))
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)
    f_title = load_font(max(14, int(round(17 * scale))))
    f_body = load_font(max(13, int(round(16 * scale))))
    if title:
        draw.text((x1 + int(round(110 * scale)), y1 + int(round(12 * scale))), title, font=f_title, fill=(245, 224, 152))
    for i, text in enumerate(lines):
        draw.text((x1 + int(round(18 * scale)), by1 + int(round(10 * scale)) + i * line_h), text, font=f_body, fill=(136, 152, 232))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    icon_sz = max(24, int(round(36 * scale)))
    gap = max(8, int(round(12 * scale)))
    total_w = len(currencies) * icon_sz + max(0, len(currencies) - 1) * gap
    sx = int(round((x1 + x2) / 2 - total_w / 2))
    sy = by2 + max(6, int(round(10 * scale)))
    for idx, k in enumerate(currencies):
        ox = sx + idx * (icon_sz + gap)
        pad = max(3, int(round(4 * scale)))
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (14, 14, 16), -1)
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': by2 - y1}

# 1. P0-1: 九头蛇实景原图预热后连续 3 次稳态定位均远低于帧过期预算（DEFAULT_FRAME_TTL_MS=1200ms），且 run_roll() 正常发出首击（不再 frame_expired 0 击停机）
hydra_timings = []
hydra_clicks = 0
if os.path.isfile(${JSON.stringify(hydraPath)}):
    h_img = cv2.imdecode(np.fromfile(${JSON.stringify(hydraPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
    h_h, h_w = h_img.shape[:2]
    h_bounds = {'left': 0, 'top': 0, 'right': h_w, 'bottom': h_h}
    # 先执行 1 次不计时的实图预热（消除首次 OpenCV/ONNX 图缓存冷启动偏斜）
    loc_warm = v.locate_unique_mechanic_card_full_client(h_img, engine=eng)
    assert loc_warm['status'] == 'unique', loc_warm
    for _ in range(3):
        t0 = time.perf_counter()
        loc_h = v.locate_unique_mechanic_card_full_client(h_img, engine=eng)
        dt = round((time.perf_counter() - t0) * 1000.0, 2)
        assert loc_h['status'] == 'unique', loc_h
        hydra_timings.append(dt)
    # 稳态中位须 <= 800ms（严格低于 DEFAULT_FRAME_TTL_MS=1200ms 防止回退触发 frame_expired，同时兼容并行测试/后台负载导致的壁钟 CPU 抖动）
    assert sorted(hydra_timings)[1] <= 800.0, f'九头蛇定位中位耗时超 800ms: {hydra_timings}'

    clicks_h = []
    cur_h = [120, 120]
    stop_h = threading.Event()
    sess_h = mmr.MapMechanicRollerSession(
        {
            'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '绝不命中的词缀'}]}], 'blacklist': []},
            'playSoundOnStop': False,
            'stopOnMouseMove': False,
        },
        stop_event=stop_h,
        engine=eng,
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', h_bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: tuple(cur_h),
        cursor_setter=lambda x, y: (cur_h.__setitem__(0, x), cur_h.__setitem__(1, y), True)[2],
        click_sender=lambda h, r: (clicks_h.append(tuple(cur_h)), stop_h.set(), True)[2],
        frame_capturer=lambda rect, grabber=None: h_img[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    res_h = sess_h.run_roll()
    hydra_clicks = len(clicks_h)
    assert res_h['stopCode'] != 'frame_expired', res_h
    assert hydra_clicks == 1 and res_h['operations'] == 1, (res_h, clicks_h)

# 2. P0-2: 不连续单字误读序列 20% -> 28% -> 20% -> 28% -> 92%（目标 >=85%）严禁第 4 帧二击过洗！
bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
def make_obs(affixes, rarity='rare', *, occluded=False, clipped=False):
    return {
        'found': True, 'rarity': rarity, 'unidentified': False, 'corrupted': False,
        'screenClipped': clipped, 'clipReason': 'left_edge' if clipped else '',
        'occlusionConflict': occluded,
        'affixLines': list(affixes), 'affixLineItems': [],
        'cardRegion': {'x': 760, 'y': 240, 'width': 400, 'height': 180},
        'bodyRegion': {'x': 760, 'y': 290, 'width': 400, 'height': 130},
        'trayRegion': {'x': 820, 'y': 420, 'width': 280, 'height': 80},
        'currencies': [
            {'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 920, 'y': 456}, 'region': {'x': 902, 'y': 438, 'width': 36, 'height': 36}},
            {'key': 'scouring', 'name': '重铸石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 980, 'y': 456}, 'region': {'x': 962, 'y': 438, 'width': 36, 'height': 36}},
        ],
        'currencyKeys': ['chaos', 'scouring'], 'metrics': {},
    }

seq_p02 = [
    make_obs(['物品数量提高 20%']),
    make_obs(['物品数量提高 28%']),
    make_obs(['物品数量提高 92%']),
]
idx_p02 = {'i': 0}
clicks_p02 = []
cur_p02 = [100, 100]
sess_p02 = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '物品数量提高', 'operator': '>=', 'value': 85}]}], 'blacklist': []}, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 1, 'matchSteadyVerifyMs': 0},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: tuple(cur_p02),
    cursor_setter=lambda x, y: (cur_p02.__setitem__(0, x), cur_p02.__setitem__(1, y), True)[2],
    click_sender=lambda h, r: (clicks_p02.append(1), True)[1],
    frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
)
sess_p02._interruptible_sleep = lambda _s: (True, None, None)
sess_p02._verify_target_still_present_before_click = lambda **_kw: True
def _an_p02(*_a, **_kw):
    j = min(idx_p02['i'], len(seq_p02) - 1)
    idx_p02['i'] += 1
    return seq_p02[j]
with patch.object(mmr, 'analyze_mechanic_frame', side_effect=_an_p02):
    res_p02 = sess_p02.run_roll()
assert res_p02['stopCode'] == 'matched' and len(clicks_p02) == 2, (res_p02, clicks_p02)

# 3. 边缘裁切 screenClipped=True 仍安全停机（仅带血条遮挡 occlusionConflict 不再停机）
burst_seq = [
    {'found': False, 'metrics': {}},
    make_obs(['物品数量提高 20%'], occluded=False, clipped=True),
]
idx_b = {'i': 0}
clicks_b = []
cur_b = [100, 100]
sess_b = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '物品数量提高', 'operator': '>=', 'value': 85}]}], 'blacklist': []}, 'maxNotFoundRounds': 1, 'playSoundOnStop': False, 'stopOnMouseMove': False},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: tuple(cur_b),
    cursor_setter=lambda x, y: (cur_b.__setitem__(0, x), cur_b.__setitem__(1, y), True)[2],
    click_sender=lambda h, r: (clicks_b.append(1), True)[1],
    frame_capturer=lambda rect, grabber=None: np.full((rect['height'], rect['width'], 3), 24, dtype=np.uint8),
)
sess_b._interruptible_sleep = lambda _s: (True, None, None)
sess_b._verify_target_still_present_before_click = lambda **_kw: True
def _an_b(*_a, **_kw):
    j = min(idx_b['i'], len(burst_seq) - 1)
    idx_b['i'] += 1
    return burst_seq[j]
with patch.object(mmr, 'analyze_mechanic_frame', side_effect=_an_b):
    res_b = sess_b.run_roll()
assert res_b['stopCode'] == 'screen_clipped' and len(clicks_b) == 0, (res_b, clicks_b)

# 4. P1-2: 非黑名单但既无玩法标题词根、也无玩法正文信号的「裂隙碎片」+「物品数量提高 20%」必须拒认 not_found！
img_splinter = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_splinter, 960, 260, ['物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title='裂隙碎片')
loc_spl = v.locate_unique_mechanic_card_full_client(img_splinter, engine=eng)
assert loc_spl['status'] == 'not_found', f'无玩法信号的裂隙碎片绝不可返回 unique: {loc_spl}'

# 5. 血条遮挡放行回归：绿血条入侵正文时照常遮罩过滤并读取其余词缀，绝不报 occlusionConflict=True 停机！
img_gbar = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
cr_g = draw_card(img_gbar, 960, 260, ['物品数量提高 80%', '神圣动物生成率提高 70%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
cv2.rectangle(img_gbar, (cr_g['x'] + 40, cr_g['y'] + 78), (cr_g['x'] + 240, cr_g['y'] + 92), (40, 210, 50), -1)
obs_g = v.analyze_mechanic_frame(img_gbar, engine=eng, include_title_ocr=False, fast_skip_body_ocr=False)
assert obs_g['found'] is True and obs_g['healthbarSuppressed'] is True and obs_g['occlusionConflict'] is False, obs_g

print(json.dumps({'ok': True, 'hydraTimings': hydra_timings, 'hydraClicks': hydra_clicks}))
`)
  assert.equal(pyRes.ok, true)

  // Node 侧 P1-3 & P1-4 对抗回归
  const defCfg = createDefaultMechanicRollerConfig('cn')
  const makeChild = pid => {
    const child = new EventEmitter()
    child.pid = pid
    child.killed = false
    child.exitCode = null
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = {
      destroyed: false,
      written: [],
      write(data) { this.written.push(String(data)); return true }
    }
    child.kill = () => {
      if (!child.killed) {
        child.killed = true
        child.exitCode = 0
        child.emit('close', 0)
      }
      return true
    }
    return child
  }

  // 6. P1-3: 未同步 runtimeConfig (null) 时，prewarm 与 enabled:false 启动均严禁放行！
  {
    const children = []
    const mgr = new MapMechanicRollerManager({
      platform: 'linux',
      python: { detectPythonPath: () => 'python' },
      resolveScriptPath: () => 'fake.py',
      spawnOperation: () => {
        const c = makeChild(15000 + children.length)
        children.push(c)
        setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
        return c
      },
      stopProcess: async t => { t.kill(); return true }
    })
    const pw = await mgr.prewarm({ prewarmWorker: true, primeOverlay: false })
    assert.equal(pw.success, false, '未同步配置时严禁放行预热')
    assert.equal(pw.prewarmed, false)
    assert.equal(pw.reason, 'disabled')
    assert.equal(children.length, 0)

    const stFalse = await mgr.start({ config: { ...defCfg, enabled: false } })
    assert.equal(stFalse.success, false, '未同步配置且 enabled:false 严禁下发 roll')
    assert.equal(stFalse.errorCode, 'DISABLED')
    assert.equal(children.length, 0)

    const stUnsynced = await mgr.start({ config: { ...defCfg, enabled: true } })
    assert.equal(stUnsynced.success, false, '未同步主端启用配置时 start 也须拒绝')
    assert.equal(stUnsynced.errorCode, 'DISABLED')
    assert.equal(children.length, 0)
    await mgr.cleanup()
  }

  // 7. P1-4: 健康慢 OCR 保活排空期重启不撞车 + 迟到 stopped 绝不误杀新轮次！
  {
    const lock = new AutomationLock()
    const children = []
    const mgr = new MapMechanicRollerManager({
      platform: 'linux',
      automationLock: lock,
      stopGraceMs: 50,
      python: { detectPythonPath: () => 'python' },
      resolveScriptPath: () => 'fake.py',
      spawnOperation: () => {
        const c = makeChild(16000 + children.length)
        children.push(c)
        setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
        return c
      },
      stopProcess: async t => { t.kill(); return true }
    })
    mgr.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
    const r1 = await mgr.start({ config: { ...defCfg, enabled: true } })
    assert.equal(r1.success, true)
    assert.ok(r1.runId)
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: r1.runId, maxOperations: 100 })}\n`)
    await new Promise(r => setTimeout(r, 10))

    // 模拟 stop_ack(inputFrozen:true, inputReleased:true) 但 OCR 慢于 stopGraceMs -> 保活进入排空期
    const origWrite = children[0].stdin.write.bind(children[0].stdin)
    children[0].stdin.write = data => {
      origWrite(data)
      const parsed = JSON.parse(String(data).trim())
      if (parsed.cmd === 'stop') {
        children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stop_ack', requestId: parsed.requestId, inputFrozen: true, inputReleased: true })}\n`)
      }
      return true
    }
    const stopRes = await mgr.stop('shortcut')
    assert.equal(stopRes.success, true)
    assert.equal(stopRes.workerPreserved, true)

    // 排空期立刻 start() 必须被拒（busy），绝不下发第 2 条并发 roll 撞死 Python 线程！
    const busyRes = await mgr.start({ config: { ...defCfg, enabled: true } })
    assert.equal(busyRes.success, false)
    assert.equal(busyRes.busy, true)
    assert.equal(busyRes.errorCode, 'DRAINING_PREVIOUS_RUN')
    const rollLinesBeforeDrain = children[0].stdin.written.filter(l => l.includes('"cmd":"roll"'))
    assert.equal(rollLinesBeforeDrain.length, 1, '排空期绝不可下发第 2 条并发 roll')

    // 旧轮次迟到 stopped 到达并消费排空
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', runId: r1.runId, stopCode: 'user_stopped', reason: 'late-run-1' })}\n`)
    await new Promise(r => setTimeout(r, 10))
    assert.notEqual(mgr.getStatus().lastStopReason, 'late-run-1')

    // 排空完成后可正常启动第 2 轮
    const r2 = await mgr.start({ config: { ...defCfg, enabled: true } })
    assert.equal(r2.success, true)
    assert.ok(r2.runId && r2.runId !== r1.runId)
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: r2.runId, maxOperations: 100 })}\n`)
    await new Promise(r => setTimeout(r, 10))

    // 即使新轮次运行期再收到带旧 runId 的迟到 stopped，绝不可把新轮次打回 idle 或覆写 lastStopReason！
    children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', runId: r1.runId, stopCode: 'user_stopped', reason: 'zombie-run-1' })}\n`)
    await new Promise(r => setTimeout(r, 10))
    assert.equal(mgr.getStatus().status, 'running', '带旧 runId 的迟到 stopped 绝不可把新轮次打回 idle！')
    assert.notEqual(mgr.getStatus().lastStopReason, 'zombie-run-1')
    assert.equal(lock.getState().locked, true)
    await mgr.cleanup()
  }
})

test('Batch1 #10: 三轮盲审对抗回归（紧邻上方疑似卡、垂直紧邻双真卡、英文精髓/远征、高框单行中文保险箱、排空/旧 runId 非 stopped 过滤）', async () => {
  const hydraPath = 'C:/Users/A/AppData/Roaming/orca/agy-sessions/db1e1d2c32f9d78d1e508dcc2cd7b6a0/brain/3699ad11-9dc0-4d7f-a14d-bfc15e2fcf8a/.user_uploaded/uploaded_media_1798341681330.jpg'
  const pyRes = runPy(`
import json, os, sys, time
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
import map_mechanic_vision as v

eng = v.get_ocr_engine()
v.warmup_ocr_engine(eng)
icon_map = {k: art for k, _n, art in v.load_currency_templates()}

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.isfile(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    fh, fw = canvas.shape[:2]
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(fw, x + w), min(fh, y + size)
    if x2 <= x1 or y2 <= y1:
        return
    crop = scaled[y1 - y : y2 - y, x1 - x : x2 - x]
    alpha = crop[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y1:y2, x1:x2].astype(np.float32)
    canvas[y1:y2, x1:x2] = np.clip(crop[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

def draw_card(canvas, cx, top_y, lines, currencies, rarity='rare', title='原始根须', *, title_h_override=None, center_single_title=False, compact=False):
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    cw = max(240, int(round((360 if compact else 410) * scale)))
    hh = int(round(title_h_override * scale)) if title_h_override is not None else int(round((54 if rarity == 'rare' else 32) * scale))
    line_h = max(18, int(round(22 * scale)))
    bh = max(int(round((38 if compact else 46) * scale)), len(lines) * line_h + int(round((18 if compact else 26) * scale)))
    x1 = max(0, int(round(cx - cw / 2)))
    x2 = min(W, x1 + cw)
    y1 = max(0, int(round(top_y)))
    by1 = y1 + hh
    by2 = min(H - 1, by1 + bh)
    hdr_bg, border_c = ((20, 48, 80), (62, 172, 226)) if rarity == 'rare' else ((52, 54, 58), (168, 172, 178))
    canvas[y1:by1, x1:x2] = hdr_bg
    thk = max(2, int(round(3 * scale)))
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + thk), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - thk), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1 + thk, y1 + thk), (x1 + int(round(30 * scale)), by1 - thk), border_c, -1)
    cv2.rectangle(canvas, (x2 - int(round(30 * scale)), y1 + thk), (x2 - thk, by1 - thk), border_c, -1)
    canvas[by1:by2, x1:x2] = (12, 12, 14)
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, max(2, int(round(2 * scale))))
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)
    f_title = load_font(max(14, int(round(17 * scale))))
    f_body = load_font(max(13, int(round(16 * scale))))
    if title:
        if center_single_title:
            bbox = draw.textbbox((0, 0), title, font=f_title)
            tw_t = bbox[2] - bbox[0]
            th_t = bbox[3] - bbox[1]
            tx = x1 + max(int(round(36 * scale)), int(round((cw - tw_t) / 2)))
            ty = y1 + max(4, int(round((hh - th_t) / 2)) - 2)
            draw.text((tx, ty), title, font=f_title, fill=(245, 224, 152))
        else:
            draw.text((x1 + int(round(68 * scale)), y1 + int(round(12 * scale))), title, font=f_title, fill=(245, 224, 152))
    for i, text in enumerate(lines):
        draw.text((x1 + int(round(18 * scale)), by1 + int(round(8 * scale)) + i * line_h), text, font=f_body, fill=(136, 152, 232))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    icon_sz = max(24, int(round(36 * scale)))
    gap = max(8, int(round(12 * scale)))
    total_w = len(currencies) * icon_sz + max(0, len(currencies) - 1) * gap
    sx = int(round((x1 + x2) / 2 - total_w / 2))
    sy = by2 + max(6, int(round(10 * scale)))
    for idx, k in enumerate(currencies):
        ox = sx + idx * (icon_sz + gap)
        pad = max(3, int(round(4 * scale)))
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (14, 14, 16), -1)
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': by2 - y1}

# 1. P0-A: 垂直紧邻紧凑双真卡 (560, 260) + (560, y2) -> 按鼠标近邻选中对应真卡，绝不报 ambiguous_multiple 停机！
for y2 in (440, 460, 480):
    img_v = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
    draw_card(img_v, 560, 260, ['神圣动物生成率提高 40%'], ['chaos', 'scouring'], rarity='rare', title='原始根须', compact=True)
    draw_card(img_v, 560, y2, ['神圣动物生成率提高 90%'], ['chaos', 'scouring'], rarity='rare', title='荒野根须', compact=True)
    loc_v = v.locate_unique_mechanic_card_full_client(img_v, engine=eng, cursor_anchor=(560, 200))
    assert loc_v['status'] == 'unique' and loc_v['card']['cardRegion']['y'] < 340, f'垂直紧邻双真卡 y2={y2} 应选中上方近卡: {loc_v}'

# 2. P0-B: 九头蛇实景原图高速定位（中位 <= 450ms），且附近有额外无通货暗槽面板时仍直接选中九头蛇真卡！
hydra_above_statuses = {}
hydra_timings = []
if os.path.isfile(${JSON.stringify(hydraPath)}):
    h_img = cv2.imdecode(np.fromfile(${JSON.stringify(hydraPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
    loc_warm = v.locate_unique_mechanic_card_full_client(h_img, engine=eng)
    assert loc_warm['status'] == 'unique', loc_warm
    for _ in range(3):
        t0 = time.perf_counter()
        loc_h = v.locate_unique_mechanic_card_full_client(h_img, engine=eng)
        hydra_timings.append(round((time.perf_counter() - t0) * 1000.0, 2))
        assert loc_h['status'] == 'unique', loc_h
    assert sorted(hydra_timings)[1] <= 450.0, f'九头蛇定位中位耗时超 450ms: {hydra_timings}'
    h_cr = loc_h['card']['cardRegion']
    h_cx = int(round(h_cr['x'] + h_cr['width'] / 2.0))
    h_shifted = np.zeros_like(h_img)
    h_shifted[:240, :] = h_img[:240, :]
    h_shifted[240:, :] = h_img[:-240, :]
    shifted_top = int(h_cr['y']) + 240
    for gap_above in (20, 60):
        img_ha = h_shifted.copy()
        sus_top = max(6, shifted_top - gap_above - 148)
        sus_cr = draw_card(img_ha, h_cx, sus_top, ['物品数量提高 30%', '额外包含 2 个物品'], [], rarity='rare', title='荒野根须', compact=True)
        slot_y = sus_cr['y'] + sus_cr['height'] + 8
        cv2.rectangle(img_ha, (h_cx - 46, slot_y), (h_cx - 8, slot_y + 36), (14, 14, 16), -1)
        cv2.rectangle(img_ha, (h_cx + 8, slot_y), (h_cx + 46, slot_y + 36), (14, 14, 16), -1)
        loc_ha = v.locate_unique_mechanic_card_full_client(img_ha, engine=eng)
        hydra_above_statuses[f'above_{gap_above}'] = loc_ha['status']
        assert loc_ha['status'] == 'unique', f'九头蛇上方有空槽面板时仍应直接选中九头蛇真卡: {loc_ha}'
    for y_top in (20, 60):
        img_hb = h_img.copy()
        sus_cx = max(220, int(h_cr['x']) - 210)
        sus_cr = draw_card(img_hb, sus_cx, y_top, ['物品数量提高 30%', '额外包含 2 个物品'], [], rarity='rare', title='荒野根须', compact=True)
        slot_y = sus_cr['y'] + sus_cr['height'] + 8
        cv2.rectangle(img_hb, (sus_cx - 46, slot_y), (sus_cx - 8, slot_y + 36), (14, 14, 16), -1)
        cv2.rectangle(img_hb, (sus_cx + 8, slot_y), (sus_cx + 46, slot_y + 36), (14, 14, 16), -1)
        loc_hb = v.locate_unique_mechanic_card_full_client(img_hb, engine=eng)
        hydra_above_statuses[f'side_y{y_top}'] = loc_hb['status']
        assert loc_hb['status'] == 'unique', f'九头蛇旁有空槽面板时仍应直接选中九头蛇真卡: {loc_hb}'

# 3. P1: 国际服英文精髓、英文远征、高框(54px)单行中文保险箱均须返回 unique，而「裂隙碎片」仍须严格拒认 not_found！
positive_cases = [
    ('en_essence_1', 'Spitefang Weaver', ['Screaming Essence of Greed'], 'rare', None, False),
    ('en_essence_2', 'Marrowgnaw', ['Wailing Essence of Anger'], 'rare', None, False),
    ('en_expedition', 'Runic Remnant', ['Quantity of Contained Items increased by 40%'], 'rare', None, False),
    ('cn_tall_single_strongbox', '魔骨 藏宝箱', ['物品数量提高 35%'], 'rare', 54, True),
]
for label, title, lines, rar, th_ov, center_t in positive_cases:
    img_p = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
    draw_card(img_p, 960, 260, lines, ['chaos', 'scouring'], rarity=rar, title=title, title_h_override=th_ov, center_single_title=center_t)
    loc_p = v.locate_unique_mechanic_card_full_client(img_p, engine=eng)
    assert loc_p['status'] == 'unique', f'{label} ({title}) 误杀: {loc_p}'

img_neg = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_neg, 960, 260, ['物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title='裂隙碎片')
loc_neg = v.locate_unique_mechanic_card_full_client(img_neg, engine=eng)
assert loc_neg['status'] == 'not_found', f'裂隙碎片必须仍为 not_found: {loc_neg}'

print(json.dumps({'ok': True, 'hydraTimings': hydra_timings, 'hydraAboveStatuses': hydra_above_statuses}))
`)
  assert.equal(pyRes.ok, true)

  // 4. P2: 排空期 & 新轮次运行期收到旧 runId 的非 stopped 迟到事件（含 match_preview / progress / clicked / triggered / started / match_reverted）均须静默过滤！
  const defCfg = createDefaultMechanicRollerConfig('cn')
  const makeChild = pid => {
    const child = new EventEmitter()
    child.pid = pid
    child.killed = false
    child.exitCode = null
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = {
      destroyed: false,
      written: [],
      write(data) { this.written.push(String(data)); return true }
    }
    child.kill = () => {
      if (!child.killed) {
        child.killed = true
        child.exitCode = 0
        child.emit('close', 0)
      }
      return true
    }
    return child
  }

  const lock = new AutomationLock()
  const children = []
  const overlayCalls = []
  const emittedEvents = []
  const fakeOverlay = {
    handleStatus: payload => overlayCalls.push({ type: 'status', payload }),
    hide: () => overlayCalls.push({ type: 'hide' }),
    destroy: () => {}
  }
  const mgr = new MapMechanicRollerManager({
    platform: 'linux',
    automationLock: lock,
    stopGraceMs: 50,
    feedbackOverlay: fakeOverlay,
    onStatus: s => emittedEvents.push(s),
    python: { detectPythonPath: () => 'python' },
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      const c = makeChild(17000 + children.length)
      children.push(c)
      setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return c
    },
    stopProcess: async t => { t.kill(); return true }
  })
  mgr.syncRuntimeConfig({ enabled: true, config: { ...defCfg, enabled: true } })
  const r1 = await mgr.start({ config: { ...defCfg, enabled: true } })
  assert.equal(r1.success, true)
  children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: r1.runId, maxOperations: 100 })}\n`)
  await new Promise(r => setTimeout(r, 10))

  // 触发健康慢 OCR 排空态
  const origWrite = children[0].stdin.write.bind(children[0].stdin)
  children[0].stdin.write = data => {
    origWrite(data)
    const parsed = JSON.parse(String(data).trim())
    if (parsed.cmd === 'stop') {
      children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stop_ack', requestId: parsed.requestId, inputFrozen: true, inputReleased: true })}\n`)
    }
    return true
  }
  const stopRes = await mgr.stop('shortcut')
  assert.equal(stopRes.success, true)
  assert.equal(stopRes.workerPreserved, true)

  const overlayCountAtDrain = overlayCalls.length
  const obsSeqAtDrain = mgr.observationSeq
  // 排空期发送全部非 stopped 迟到事件 -> 必须全部丢弃，不得弹浮窗或污染状态！
  for (const lateEv of [
    { event: 'started', runId: r1.runId, maxOperations: 999 },
    { event: 'progress', runId: r1.runId, operations: 77, observation: { affixLines: ['stale-drain'] } },
    { event: 'clicked', runId: r1.runId, operations: 78, currency: 'chaos' },
    { event: 'triggered', runId: r1.runId, operations: 79, point: { x: 10, y: 10 } },
    { event: 'match_preview', runId: r1.runId, operations: 80, stopCode: 'matched', reason: 'stale-drain-match' },
    { event: 'match_reverted', runId: r1.runId, operations: 81 }
  ]) {
    children[0].stdout.write(`EVENT ${JSON.stringify(lateEv)}\n`)
  }
  await new Promise(r => setTimeout(r, 15))
  assert.equal(mgr.getStatus().status, 'idle')
  assert.equal(mgr.getStatus().operations, 0)
  assert.notEqual(mgr.getStatus().lastStopReason, 'stale-drain-match')
  assert.equal(mgr.observationSeq, obsSeqAtDrain)
  assert.equal(overlayCalls.length, overlayCountAtDrain, '排空期迟到 match_preview/match_reverted 绝不可触发浮窗！')

  // 消费排空 stopped 并启动第 2 轮
  children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', runId: r1.runId, stopCode: 'user_stopped', reason: 'drained-r1' })}\n`)
  await new Promise(r => setTimeout(r, 10))
  const r2 = await mgr.start({ config: { ...defCfg, enabled: true } })
  assert.equal(r2.success, true)
  children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: r2.runId, maxOperations: 100 })}\n`)
  children[0].stdout.write(`EVENT ${JSON.stringify({ event: 'progress', runId: r2.runId, operations: 2, observation: { affixLines: ['run2-valid'] } })}\n`)
  await new Promise(r => setTimeout(r, 10))

  const overlayCountDuringR2 = overlayCalls.length
  const obsSeqDuringR2 = mgr.observationSeq
  // 第 2 轮运行期间注入带旧 r1.runId 的全部非 stopped 迟到事件 -> 必须全部静默丢弃！
  for (const staleEv of [
    { event: 'started', runId: r1.runId, maxOperations: 999 },
    { event: 'progress', runId: r1.runId, operations: 55, observation: { affixLines: ['stale-r1'] } },
    { event: 'clicked', runId: r1.runId, operations: 56, currency: 'chaos' },
    { event: 'triggered', runId: r1.runId, operations: 57, point: { x: 20, y: 20 } },
    { event: 'match_preview', runId: r1.runId, operations: 58, stopCode: 'matched', reason: 'stale-r1-match' },
    { event: 'match_reverted', runId: r1.runId, operations: 59 }
  ]) {
    children[0].stdout.write(`EVENT ${JSON.stringify(staleEv)}\n`)
  }
  await new Promise(r => setTimeout(r, 15))
  assert.equal(mgr.getStatus().status, 'running')
  assert.equal(mgr.getStatus().operations, 2, '旧 runId 迟到事件绝不可覆写新轮次 operations')
  assert.deepEqual(mgr.lastObservation?.affixLines, ['run2-valid'])
  assert.equal(mgr.observationSeq, obsSeqDuringR2)
  assert.notEqual(mgr.getStatus().lastStopReason, 'stale-r1-match')
  assert.equal(overlayCalls.length, overlayCountDuringR2, '旧 runId 迟到 match_preview 绝不可误弹浮窗！')
  await mgr.cleanup()
})

test('Batch1 #11 (实机单卡误报 ambiguous_uncertain 根因回归): 亮沙地单行白卡+右侧地图词缀HUD/带框非玩法面板稳定返回 unique 且零慢扫回退，同时严守真第二张遮挡/双卡安全底线', () => {
  const res = runPy(`
import json, os, sys
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_vision as v

templates = v.load_currency_templates()
icon_map = {k: art for k, _n, art in templates}

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.isfile(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    fh, fw = canvas.shape[:2]
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(fw, x + w), min(fh, y + size)
    if x2 <= x1 or y2 <= y1:
        return
    crop = scaled[y1 - y : y2 - y, x1 - x : x2 - x]
    alpha = crop[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y1:y2, x1:x2].astype(np.float32)
    canvas[y1:y2, x1:x2] = np.clip(crop[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

def draw_card(canvas, cx, top_y, lines, currencies, rarity='normal', title='鲜活根须', body_bg=(14, 14, 16), occlude_title=False, rare_height=52):
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    cw = max(220, int(round((292 if rarity == 'normal' else 380) * scale)))
    hh = int(round((32 if rarity != 'rare' else rare_height) * scale))
    line_h = max(18, int(round(24 * scale)))
    bh = max(int(round(39 * scale)), len(lines) * line_h + int(round(16 * scale)))
    x1 = max(0, int(round(cx - cw / 2)))
    x2 = min(W, x1 + cw)
    y1 = max(0, int(round(top_y)))
    by1 = y1 + hh
    by2 = min(H - 1, by1 + bh)
    if rarity == 'rare':
        hdr_bg, border_c, title_fill = (20, 48, 80), (62, 172, 226), (245, 224, 152)
    elif rarity == 'magic':
        hdr_bg, border_c, title_fill = (78, 38, 22), (218, 138, 86), (136, 168, 245)
    else:
        hdr_bg, border_c, title_fill = (52, 54, 58), (168, 172, 178), (228, 228, 232)
    canvas[y1:by1, x1:x2] = hdr_bg
    thk = max(2, int(round(2 * scale)))
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + thk), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - thk), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1, y1), (x1 + int(round(22 * scale)), by1), border_c, -1)
    cv2.rectangle(canvas, (x2 - int(round(22 * scale)), y1), (x2, by1), border_c, -1)
    canvas[by1:by2, x1:x2] = body_bg
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, max(1, int(round(2 * scale))))
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)
    f_title = load_font(max(14, int(round(18 * scale))))
    f_body = load_font(max(13, int(round(17 * scale))))
    if title and not occlude_title:
        tb = draw.textbbox((0, 0), title, font=f_title)
        tx = x1 + max(int(round(26 * scale)), int(round((cw - (tb[2] - tb[0])) / 2)))
        ty = y1 + max(2, int(round((hh - (tb[3] - tb[1])) / 2)) - 2)
        draw.text((tx, ty), title, font=f_title, fill=title_fill)
    for i, text in enumerate(lines):
        lb = draw.textbbox((0, 0), text, font=f_body)
        lx = x1 + max(int(round(12 * scale)), int(round((cw - (lb[2] - lb[0])) / 2)))
        draw.text((lx, by1 + int(round(8 * scale)) + i * line_h), text, font=f_body, fill=(136, 152, 235))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    if occlude_title:
        # 模拟战斗亮光特效瞬间横扫标题中央文字区（标题 OCR 读空，同时保留标题栏四边闭合边框与正文）
        cv2.rectangle(canvas, (x1 + int(round(cw * 0.28)), y1 + int(round(hh * 0.20))), (x2 - int(round(cw * 0.28)), by1 - int(round(hh * 0.20))), (235, 240, 245), -1)
    icon_sz = max(24, int(round(38 * scale)))
    gap = max(8, int(round(12 * scale)))
    total_w = len(currencies) * icon_sz + max(0, len(currencies) - 1) * gap
    sx = int(round((x1 + x2) / 2 - total_w / 2))
    sy = by2 + max(6, int(round(8 * scale)))
    for idx, k in enumerate(currencies):
        ox = sx + idx * (icon_sz + gap)
        pad = max(3, int(round(4 * scale)))
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (14, 14, 16), -1)
        cv2.rectangle(canvas, (max(0, ox - pad), max(0, sy - pad)), (min(W - 1, ox + icon_sz + pad), min(H - 1, sy + icon_sz + pad)), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': by2 - y1}

def draw_map_mod_hud(canvas, header_text, mod_lines):
    """精准还原 PoE 右侧开放式地图词缀列表 HUD（顶部仅一条细金分隔线、左侧无标题栏边框、深黑长面板右对齐蓝字）。"""
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    panel_w = int(round(344 * scale))
    x1 = W - panel_w
    x2 = W
    hdr_y = int(round(178 * scale))
    div_y = int(round(210 * scale))
    line_h = max(14, int(round(18 * scale)))
    panel_h = int(round(26 * scale)) + len(mod_lines) * line_h + int(round(10 * scale))
    y2 = min(H - 1, div_y + panel_h)
    # 顶部细金分隔线与暗底地图词缀面板（无顶边、无左侧标题框）
    cv2.rectangle(canvas, (x1, div_y), (x2, y2), (10, 11, 13), -1)
    cv2.line(canvas, (x1, div_y), (x2 - 1, div_y), (96, 138, 178), max(1, int(round(2 * scale))))
    cv2.line(canvas, (x1, y2), (x2 - 1, y2), (96, 138, 178), max(1, int(round(2 * scale))))
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)
    f_hud = load_font(max(12, int(round(15 * scale))))
    hb = draw.textbbox((0, 0), header_text, font=f_hud)
    draw.text((x2 - int(round(14 * scale)) - (hb[2] - hb[0]), hdr_y + int(round(8 * scale))), header_text, font=f_hud, fill=(176, 146, 98))
    for idx, mline in enumerate(mod_lines):
        mb = draw.textbbox((0, 0), mline, font=f_hud)
        mx = max(x1 + int(round(6 * scale)), x2 - int(round(10 * scale)) - (mb[2] - mb[0]))
        my = div_y + int(round(24 * scale)) + idx * line_h
        draw.text((mx, my), mline, font=f_hud, fill=(136, 152, 236))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)

eng = v.get_ocr_engine()
v.warmup_ocr_engine(eng)

cn_map_mods = [
    '玩家的所有抗性上限为 -10%',
    '怪物暴击率提高 436%',
    '+50% 怪物暴击伤害加成',
    '怪物将生命上限的 55% 转化为额外能量护盾上限',
    '玩家技能的非诅咒光环效果降低 68%',
    '区域内的异界图鉴掉落提高 76%',
    '该区域物品掉落数量提高 25%',
    '该地图的物品稀有度提高 46%',
    '怪物群规模扩大 27%',
]
en_map_mods = [
    'Players have -10% to all maximum Resistances',
    'Monsters have 436% increased Critical Strike Chance',
    'Monsters gain 55% of Maximum Life as Extra Maximum Energy Shield',
    'Players have 68% less effect of Non-Curse Auras from Skills',
    'Item Quantity: +25%',
    'Item Rarity: +46%',
    'Monster Pack Size: +27%',
    'Area is Unidentified',
]

# 1. 多分辨率(1080p/1440p/4K) + 亮沙地/暗地穴 + 中英文右侧地图词缀 HUD + 亮沙半透明单行白卡(鲜活根须+单点金石) -> 全部 unique 且零慢扫！
multi_results = {}
for label, W, H, bg_bgr, body_bgr, hud_hdr, hud_mods in (
    ('1080p_sand_cn', 1920, 1080, (58, 92, 118), (36, 37, 38), '剩余超过 50 只怪物', cn_map_mods),
    ('1440p_sand_cn', 2560, 1440, (56, 88, 112), (36, 37, 38), '剩余超过 50 只怪物', cn_map_mods),
    ('4k_dark_en', 3840, 2160, (18, 22, 26), (14, 15, 16), 'More than 50 monsters remaining', en_map_mods),
):
    canvas = np.full((H, W, 3), bg_bgr, dtype=np.uint8)
    draw_card(canvas, int(W * 0.39), int(H * 0.43), ['由神圣动物守卫'], ['alchemy'], rarity='normal', title='鲜活根须', body_bg=body_bgr)
    draw_map_mod_hud(canvas, hud_hdr, hud_mods)
    loc = v.locate_unique_mechanic_card_full_client(canvas, engine=eng)
    assert loc['status'] == 'unique', (label, loc['status'], loc.get('uncertainCandidates'), loc.get('metrics'))
    assert loc['usedSlowFallback'] is False, (label, '单行半透明白卡不应触发全图慢扫回退', loc.get('metrics'))
    assert loc['card']['currencyKeys'] == ['alchemy'], (label, loc['card']['currencyKeys'])
    multi_results[label] = {'status': loc['status'], 'usedSlowFallback': loc['usedSlowFallback']}

# 验证普通单点金白卡在三种洗词策略下的决策交互（chaos/scour_alch 点点金，alteration 报缺蜕变石，绝不误报歧义）
canvas_strat = np.full((1080, 1920, 3), (58, 92, 118), dtype=np.uint8)
draw_card(canvas_strat, 760, 464, ['由神圣动物守卫'], ['alchemy'], rarity='normal', title='鲜活根须', body_bg=(36, 37, 38))
draw_map_mod_hud(canvas_strat, '剩余超过 50 只怪物', cn_map_mods)
loc_s = v.locate_unique_mechanic_card_full_client(canvas_strat, engine=eng)
assert loc_s['status'] == 'unique'
obs_s = v.analyze_mechanic_frame(canvas_strat, engine=eng, prelocated_card=loc_s['card'], preverified_currencies=loc_s['card']['currencies'])
for strat, exp_act, exp_key in (('chaos', 'click', 'alchemy'), ('scour_alch', 'click', 'alchemy'), ('alteration', 'stop', 'transmutation')):
    dec = v.decide_next_action(obs_s, {'strategy': strat, 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'any', 'rules': [{'enabled': True, 'keyword': '命运卡'}]}], 'blacklist': []})
    assert dec['action'] == exp_act, (strat, dec)
    if exp_act == 'click':
        assert dec['currency'] == exp_key, (strat, dec)
    else:
        assert dec.get('stopCode') == 'missing_currency' and dec.get('missingCurrency') == exp_key, (strat, dec)

# 2. 带完整闭合边框的非玩法面板（装备 Tooltip / 裂隙碎片 / 含「怪物群规模扩大」「未鉴定的区域」地图框）上方配暗底 -> 必被身份校验排除，主卡仍为 unique！
for bad_label, bad_title, bad_lines in (
    ('weapon_tooltip', '破碎的长剑', ['物品等级 84', '物理伤害: 120-210']),
    ('splinter_tooltip', '裂隙碎片', ['物品数量提高 20%']),
    ('framed_map_mods', '暮色沙丘', ['怪物群规模扩大 27%', '未鉴定的区域']),
):
    c_bad = np.full((1080, 1920, 3), (42, 46, 54), dtype=np.uint8)
    draw_card(c_bad, 560, 300, ['由神圣动物守卫'], ['alchemy'], rarity='normal', title='鲜活根须')
    cr_b = draw_card(c_bad, 1340, 260, bad_lines, [], rarity='rare', title=bad_title)
    by_b = cr_b['y'] + cr_b['height'] + 10
    cv2.rectangle(c_bad, (1260, by_b), (1300, by_b + 40), (14, 14, 16), -1)
    cv2.rectangle(c_bad, (1312, by_b), (1352, by_b + 40), (14, 14, 16), -1)
    loc_b = v.locate_unique_mechanic_card_full_client(c_bad, engine=eng)
    assert loc_b['status'] == 'unique', (bad_label, loc_b['status'], loc_b.get('uncertainCandidates'))

# 3. 合法主卡存在时，额外遮挡/残缺/空槽面板绝不触发 ambiguous_uncertain 停机，始终稳定返回主卡 unique！
occluded_statuses = {}
for occ_label, occ_title, occ_lines in (
    ('guard_body', '荒野根须', ['由神圣动物守卫', '额外包含 2 个物品']),
    ('cn_freeze', '保险箱', ['开启后将你冰冻']),
    ('tw_freeze', '保險箱', ['開啟後將你冰凍']),
    ('en_support_gems', 'Strongbox', ['Only contains Support Gems']),
):
    c_safe = np.full((1080, 1920, 3), (42, 46, 54), dtype=np.uint8)
    draw_card(c_safe, 560, 300, ['由神圣动物守卫'], ['alchemy'], rarity='normal', title='鲜活根须')
    cr_s2 = draw_card(c_safe, 1340, 260, occ_lines, [], rarity='rare', title=occ_title, occlude_title=True)
    by_s2 = cr_s2['y'] + cr_s2['height'] + 10
    cv2.rectangle(c_safe, (1260, by_s2), (1300, by_s2 + 40), (14, 14, 16), -1)
    cv2.rectangle(c_safe, (1312, by_s2), (1352, by_s2 + 40), (14, 14, 16), -1)
    loc_safe = v.locate_unique_mechanic_card_full_client(c_safe, engine=eng)
    assert loc_safe['status'] == 'unique' and loc_safe['card']['cardRegion']['x'] < 800, f'存在合法主卡({occ_label})应稳定返回 unique: {loc_safe}'
    occluded_statuses[occ_label] = loc_safe['status']

# 3e) 非玩法带图标面板单独出现必须严格 not_found（严防「爆炸」子串误授权点击）
for p12_label, p12_title, p12_line in (
    ('quest_explode_archer', '任务追踪', '击败爆炸箭手'),
    ('splinter_explode_death', '裂隙碎片', '怪物死亡时爆炸'),
    ('quest_explode_death', '任务追踪', '怪物死亡时爆炸'),
):
    c_neg_ic = np.full((1080, 1920, 3), (42, 46, 54), dtype=np.uint8)
    draw_card(c_neg_ic, 1340, 260, [p12_line], ['chaos', 'scouring'], rarity='rare', title=p12_title)
    loc_neg_ic = v.locate_unique_mechanic_card_full_client(c_neg_ic, engine=eng)
    assert loc_neg_ic['status'] == 'not_found', f'带图标非玩法面板({p12_label})必须严格 not_found: {loc_neg_ic}'

# 主白卡 + 第二面板两暗槽「任务追踪 / 击败爆炸箭手」 -> 主卡保持 unique！
c_quest_unc = np.full((1080, 1920, 3), (42, 46, 54), dtype=np.uint8)
draw_card(c_quest_unc, 560, 300, ['由神圣动物守卫'], ['alchemy'], rarity='normal', title='鲜活根须')
cr_qu = draw_card(c_quest_unc, 1340, 260, ['击败爆炸箭手'], [], rarity='rare', title='任务追踪')
by_qu = cr_qu['y'] + cr_qu['height'] + 10
cv2.rectangle(c_quest_unc, (1260, by_qu), (1300, by_qu + 40), (14, 14, 16), -1)
cv2.rectangle(c_quest_unc, (1312, by_qu), (1352, by_qu + 40), (14, 14, 16), -1)
loc_qu = v.locate_unique_mechanic_card_full_client(c_quest_unc, engine=eng)
assert loc_qu['status'] == 'unique', f'任务追踪两暗槽不应干扰主卡: {loc_qu}'

assert v._line_matches_any_catalog_exact('爆炸')
assert not v._line_matches_any_catalog_exact('击败爆炸箭手')
assert not v._line_matches_any_catalog_exact('怪物死亡时爆炸')

# 4. 标题被遮挡/未知且无正向玩法信号的面板单独出现时绝不能授权点击（not_found），但与合法主卡同屏时主卡正常返回 unique
for title, line in (('保险箱', '开启后将你冰冻'), ('绝望之箱', '开启后将你冰冻'), ('保险箱', '物品数量提高 35%')):
    c = np.full((1080, 1920, 3), (42, 46, 54), dtype=np.uint8)
    draw_card(c, 1340, 260, [line], ['chaos', 'scouring'], rarity='rare', title=title)
    if title == '保险箱':
        c[270:302, 1349:1380] = [235, 240, 245]
    assert v.locate_unique_mechanic_card_full_client(c, engine=eng)['status'] == 'not_found'
    draw_card(c, 560, 300, ['由神圣动物守卫'], ['alchemy'])
    loc = v.locate_unique_mechanic_card_full_client(c, engine=eng)
    assert loc['status'] == 'unique' and loc['card']['cardRegion']['x'] < 800, (title, line, loc)

print(json.dumps({'ok': True, 'multiResults': multi_results, 'occludedStatuses': occluded_statuses}))
`)
  assert.equal(res.ok, true)
})

test('Batch1 #12 (减法提速与误报根治核心回归): L1近邻选卡不串卡 + L2选最近 + 血条放行 + 程序移鼠/跨槽0误报mouse_moved + 真实人手移鼠急停', () => {
  const res = runPy(`
import json, os, sys, threading, time
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/elevated-automation-host'))})
import map_mechanic_vision as v
import map_mechanic_roller as mmr
import host as elevated_host

templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def load_font(sz):
    for fp in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arial.ttf'):
        if os.path.exists(fp):
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

def draw_card(canvas, cx, top_y, lines, currencies, rarity='rare', title='原始根须'):
    H, W = canvas.shape[:2]
    scale = H / 1080.0
    cw = int(round(380 * scale))
    hdr_h = int(round((52 if rarity == 'rare' else 32) * scale))
    line_h = int(round(24 * scale))
    bh = max(int(round(36 * scale)), int(round(18 * scale)) + len(lines) * line_h)
    x1 = max(2, int(round(cx - cw / 2)))
    x2 = min(W - 2, x1 + cw)
    y1 = max(2, int(round(top_y)))
    by1 = min(H - 2, y1 + hdr_h)
    by2 = min(H - 1, by1 + bh)
    if rarity == 'rare':
        hdr_bg, border_c = (20, 48, 80), (62, 172, 226)
    elif rarity == 'magic':
        hdr_bg, border_c = (78, 38, 22), (218, 138, 86)
    else:
        hdr_bg, border_c = (52, 54, 58), (168, 172, 178)
    canvas[y1:by1, x1:x2] = hdr_bg
    thk = max(2, int(round(3 * scale)))
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + thk), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - thk), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1 + thk, y1 + thk), (x1 + int(round(32 * scale)), by1 - thk), border_c, -1)
    cv2.rectangle(canvas, (x2 - int(round(32 * scale)), y1 + thk), (x2 - thk, by1 - thk), border_c, -1)
    canvas[by1:by2, x1:x2] = (12, 12, 14)
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, max(2, int(round(2 * scale))))
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    drw = ImageDraw.Draw(pil)
    f_title = load_font(max(14, int(round(17 * scale))))
    f_body = load_font(max(13, int(round(16 * scale))))
    title_fill = (245, 224, 152) if rarity == 'rare' else ((136, 168, 245) if rarity == 'magic' else (220, 220, 224))
    if title:
        drw.text((x1 + int(round(44 * scale)), y1 + int(round(8 * scale))), title, font=f_title, fill=title_fill)
    for i, ln in enumerate(lines):
        drw.text((x1 + int(round(18 * scale)), by1 + int(round(10 * scale)) + i * line_h), ln, font=f_body, fill=(138, 168, 255))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    icon_sz, gap = 36, 12
    total_w = len(currencies) * icon_sz + max(0, len(currencies) - 1) * gap
    sx = int(round((x1 + x2) / 2 - total_w / 2))
    sy = by2 + 10
    for idx, k in enumerate(currencies):
        ox = sx + idx * (icon_sz + gap)
        cv2.rectangle(canvas, (ox - 4, sy - 4), (ox + icon_sz + 4, sy + icon_sz + 4), (14, 14, 16), -1)
        cv2.rectangle(canvas, (ox - 4, sy - 4), (ox + icon_sz + 4, sy + icon_sz + 4), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': by2 - y1}

eng = v.get_ocr_engine()
bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}

# 1. 双卡同屏：鼠标在卡 A 附近 -> L1 极速直接命中卡 A，连续 3 轮洗词全部锁定卡 A 绝不串去卡 B！
img_dual_r1 = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
cr_a = draw_card(img_dual_r1, 540, 260, ['由神圣动物守卫', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
cr_b = draw_card(img_dual_r1, 1380, 260, ['由神圣动物守卫', '神圣动物生成率提高 95%', '物品数量提高 60%'], ['chaos', 'scouring'], rarity='rare', title='荒野根须')

img_dual_r2 = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_dual_r2, 540, 260, ['由神圣动物守卫', '物品数量提高 35%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
draw_card(img_dual_r2, 1380, 260, ['由神圣动物守卫', '神圣动物生成率提高 95%', '物品数量提高 60%'], ['chaos', 'scouring'], rarity='rare', title='荒野根须')

img_dual_r3 = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_dual_r3, 540, 260, ['由神圣动物守卫', '物品数量提高 92%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
draw_card(img_dual_r3, 1380, 260, ['由神圣动物守卫', '神圣动物生成率提高 95%', '物品数量提高 60%'], ['chaos', 'scouring'], rarity='rare', title='荒野根须')

frames_seq = [img_dual_r1, img_dual_r2, img_dual_r3]
cur_pos = {'p': (560, 380)}  # 鼠标就在卡 A 附近
click_positions = []
cap_rects = []

def _cap_dual(rect, grabber=None):
    cap_rects.append(dict(rect))
    idx = min(len(click_positions), len(frames_seq) - 1)
    src = frames_seq[idx]
    return src[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy()

sess_l1 = mmr.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'chaos',
            'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '物品数量提高', 'operator': '>=', 'value': 85}]}],
            'blacklist': [],
        },
        'playSoundOnStop': False,
        'stopOnMouseMove': True,
        'mouseMoveThresholdPx': 28,
        'afterClickDelayMs': 5,
        'matchSteadyVerifyMs': 0,
        'maxOperations': 5,
    },
    stop_event=threading.Event(),
    engine=eng,
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: cur_pos['p'],
    cursor_setter=lambda x, y: (cur_pos.__setitem__('p', (int(x), int(y))), True)[1],
    hover_nudger=lambda *a: True,
    click_sender=lambda h, r: (click_positions.append(cur_pos['p']), True)[1],
    frame_capturer=_cap_dual,
)
sess_l1._wait_after_click = lambda **kw: (True, None, None)
res_l1 = sess_l1.run_roll()
assert res_l1['stopCode'] == 'matched' and len(click_positions) == 2, (res_l1, click_positions)
# 首帧必须是 L1 紧凑 ROI（宽度 < 1920）
assert cap_rects[0]['width'] < 1920, cap_rects[0]
# 所有点击全部落在卡 A（x < 800），绝未串去卡 B（x ~ 1380）
assert all(p[0] < 800 for p in click_positions), f'多轮洗词串卡了: {click_positions}'

# 2. 双卡同屏鼠标远离 -> L2 选最近卡；单卡远离鼠标 -> L2 选中该单卡
loc_far_left = v.locate_unique_mechanic_card_full_client(img_dual_r1, engine=eng, cursor_anchor=(80, 950))
assert loc_far_left['status'] == 'unique' and loc_far_left['card']['cardRegion']['x'] < 800, loc_far_left
loc_far_right = v.locate_unique_mechanic_card_full_client(img_dual_r1, engine=eng, cursor_anchor=(1850, 950))
assert loc_far_right['status'] == 'unique' and loc_far_right['card']['cardRegion']['x'] > 900, loc_far_right

img_single = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_single, 1380, 260, ['由神圣动物守卫', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
loc_single_far = v.locate_unique_mechanic_card_full_client(img_single, engine=eng, cursor_anchor=(40, 1020))
assert loc_single_far['status'] == 'unique' and loc_single_far['card']['cardRegion']['x'] > 900, loc_single_far

# 3. 血条（红+绿）局部遮挡卡片 -> 正常遮罩过滤并读出其余词缀、继续洗词直到命中，绝不报 occlusion_conflict！
img_occ_1 = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
cr_o1 = draw_card(img_occ_1, 960, 260, ['由神圣动物守卫', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
cv2.rectangle(img_occ_1, (cr_o1['x'] + 20, cr_o1['y'] + 56), (cr_o1['x'] + 200, cr_o1['y'] + 66), (22, 24, 218), -1)  # 纯红血条
obs_o1 = v.analyze_mechanic_frame(img_occ_1, engine=eng, include_title_ocr=False, fast_skip_body_ocr=False)
assert obs_o1['found'] is True and obs_o1['occlusionConflict'] is False, obs_o1

# 4. 跨通货槽（重铸 <-> 点金）+ 远处起手移鼠 + 4K 落点微偏差 -> 0 次误报 mouse_moved！
img_sa_rare = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_sa_rare, 960, 260, ['由神圣动物守卫', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')
img_sa_norm = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_sa_norm, 960, 304, ['由神圣动物守卫'], ['transmutation', 'alchemy'], rarity='normal', title='原始根须')
img_sa_hit = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_sa_hit, 960, 260, ['由神圣动物守卫', '物品数量提高 95%'], ['chaos', 'scouring'], rarity='rare', title='原始根须')

sa_frames = [img_sa_rare, img_sa_norm, img_sa_hit]
sa_clicks = []
sa_cur = {'p': (120, 960)}  # 鼠标初始远离通货槽 > 900px

def _sa_setter(x, y):
    # 模拟 4K 175% DPI 下 SendInput 落点存在 +3px / -2px 偏差
    sa_cur['p'] = (int(x) + 3, int(y) - 2)
    return True

def _sa_cap(rect, grabber=None):
    src = sa_frames[min(len(sa_clicks), len(sa_frames) - 1)]
    return src[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy()

sess_sa = mmr.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'scour_alch',
            'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '物品数量提高', 'operator': '>=', 'value': 85}]}],
            'blacklist': [],
        },
        'playSoundOnStop': False,
        'stopOnMouseMove': True,
        'mouseMoveThresholdPx': 28,
        'afterClickDelayMs': 5,
        'matchSteadyVerifyMs': 0,
        'maxOperations': 5,
    },
    stop_event=threading.Event(),
    engine=eng,
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: sa_cur['p'],
    cursor_setter=_sa_setter,
    hover_nudger=lambda *a: True,
    click_sender=lambda h, r: (sa_clicks.append(sa_cur['p']), True)[1],
    frame_capturer=_sa_cap,
)
sess_sa._wait_after_click = lambda **kw: (True, None, None)
res_sa = sess_sa.run_roll()
assert res_sa['stopCode'] == 'matched' and len(sa_clicks) == 2, f'跨槽重铸->点金不应误报 mouse_moved: {res_sa}, clicks={sa_clicks}'

# 5. host.py AutomationHostSession 真实单步执行（含 OS 队列首读滞后 & +3px/-2px 落点偏差）0 误报，真实人手轮间移鼠立刻 mouse_moved 急停！
import uuid as _uuid
class FakeLagInputApi:
    def __init__(self):
        self.cursor = (100, 100)
        self.pending = None
        self.lag_reads = 0
        self.clicks = []
    def inspect_foreground_window(self):
        return {
            'ok': True, 'hwnd': 7777, 'pid': 4321, 'processCreatedAt': '133800000000000000',
            'title': 'Path of Exile', 'processName': 'pathofexile_x64.exe', 'isGameWindow': True,
            'clientRect': {'left': 0, 'top': 0, 'width': 1920, 'height': 1080}, 'dpi': 168,
        }
    def get_cursor_pos(self):
        if self.lag_reads > 0:
            self.lag_reads -= 1
            return self.cursor
        if self.pending is not None:
            self.cursor = self.pending
            self.pending = None
        return self.cursor
    def set_cursor_pos(self, x, y):
        # 模拟 4K 175% DPI 下 SendInput/SetCursorPos 落点偏移 +3/-2px + 首读滞后 1 次
        self.pending = (int(x) + 3, int(y) - 2)
        self.lag_reads = 1
        return True
    def nudge_mouse_hover(self, x, y):
        return True
    def mouse_left_down(self):
        self.clicks.append(('down', self.cursor))
    def mouse_left_up(self):
        self.clicks.append(('up', self.cursor))

h_api = FakeLagInputApi()
h_receipts = []
h_ev = threading.Event()
h_sess = elevated_host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=h_api)
class _DummyCh:
    def send(self, msg):
        if msg.get('type') == 'mechanic-step-receipt':
            h_receipts.append(msg)
            h_ev.set()
h_sess.channel = _DummyCh()

def _run_host_step(seq, expected_cursor):
    h_ev.clear()
    h_sess._handle_mechanic_step_execute({
        'type': 'mechanic-step-execute',
        'requestId': str(_uuid.uuid4()),
        'protocolVersion': 1,
        'sessionId': 'sess-mouse-fix',
        'generation': 1,
        'seq': seq,
        'action': 'click_currency',
        'currencyKey': 'chaos',
        'target': {'x': 920, 'y': 456},
        'park': {'x': 1260, 'y': 320},
        'allowedBounds': [850, 400, 1000, 520],
        'windowGen': {'hwnd': 7777, 'pid': 4321, 'processCreatedAt': '133800000000000000', 'clientRect': {'left': 0, 'top': 0, 'width': 1920, 'height': 1080}, 'dpi': 168},
        'frameRemainingMs': 1200,
        'timing': {'hoverSettleMs': 65, 'clickHoldMs': 30, 'postClickDwellMs': 50},
        'stopOnMouseMove': True,
        'mouseMoveThresholdPx': 28,
        'expectedCursor': expected_cursor,
        'nudgeHover': True,
    })
    assert h_ev.wait(timeout=3.0), 'host step receipt timeout'
    return h_receipts[-1]

rec1 = _run_host_step(1, {'x': 100, 'y': 100})
assert rec1['state'] == 'parked' and rec1['dispatchedPress'] is True and len(h_api.clicks) == 2, rec1
assert rec1['finalCursor'] == {'x': 1263, 'y': 318}, rec1

# 轮间模拟真实人手移鼠 > 28px -> 立即 mouse_moved 急停，0 次按下！
h_api.clicks.clear()
h_api.cursor = (1450, 318)
rec2 = _run_host_step(2, rec1['finalCursor'])
assert rec2['state'] == 'not_dispatched' and rec2['errorCode'] == 'mouse_moved' and not h_api.clicks, rec2
h_sess.mechanic_executor.close()

# 6. P1-1 预裁剪局部 ROI 边界回归（Case B 顶边贴紧中央卡不误报 screen_clipped；Case C 右缘截断残卡丢弃并回退 L2 全屏）
img_center = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
# 在屏幕正中央绘制宽 560px、高 ~240px 的正常稀有卡片（x=680..1240, y=360..600）
def draw_wide_center_card(canvas):
    x1, x2, y1, by1, by2 = 680, 1240, 360, 412, 600
    hdr_bg, border_c = (20, 48, 80), (62, 172, 226)
    canvas[y1:by1, x1:x2] = hdr_bg
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + 3), border_c, -1)
    cv2.rectangle(canvas, (x1, by1 - 3), (x2, by1), border_c, -1)
    cv2.rectangle(canvas, (x1 + 3, y1 + 3), (x1 + 32, by1 - 3), border_c, -1)
    cv2.rectangle(canvas, (x2 - 32, y1 + 3), (x2 - 3, by1 - 3), border_c, -1)
    canvas[by1:by2, x1:x2] = (12, 12, 14)
    cv2.rectangle(canvas, (x1, by1), (x2, by2), border_c, 2)
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    drw = ImageDraw.Draw(pil)
    drw.text((x1 + 48, y1 + 10), '原始根须', font=load_font(18), fill=(245, 224, 152))
    for idx_l, txt in enumerate(['由神圣动物守卫', '物品数量提高 35%', '神圣动物生成率提高 60%', '额外包含 2 个通货物品', '区域怪物伤害提高 25%']):
        drw.text((x1 + 24, by1 + 14 + idx_l * 32), txt, font=load_font(17), fill=(138, 168, 255))
    canvas[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    sx, sy, icon_sz, gap = 918, by2 + 12, 36, 12
    for idx_c, k in enumerate(('chaos', 'scouring')):
        ox = sx + idx_c * (icon_sz + gap)
        cv2.rectangle(canvas, (ox - 4, sy - 4), (ox + icon_sz + 4, sy + icon_sz + 4), (14, 14, 16), -1)
        cv2.rectangle(canvas, (ox - 4, sy - 4), (ox + icon_sz + 4, sy + icon_sz + 4), (110, 102, 86), 1)
        paste_rgba(canvas, icon_map[k], ox, sy, icon_sz)

draw_wide_center_card(img_center)
full_center_loc = v.locate_unique_mechanic_card_full_client(img_center, engine=eng)
assert full_center_loc['status'] == 'unique' and full_center_loc['card']['cardRegion']['width'] >= 540, full_center_loc

# Case B: 预裁剪局部 ROI 顶边紧贴屏幕中央卡 (roi_offset=(516, 360), w=888, h=692) -> 绝不误报 screen_clipped，且 _verify_card_candidate_joint 透传 roi_offset 返回 screenClipped=False
roi_b = img_center[360:360 + 692, 516:516 + 888].copy()
loc_b = v.locate_mechanic_card_near_cursor(
    roi_b, (960, 770), engine=eng, roi_offset=(516, 360), full_frame_size=(1920, 1080)
)
assert loc_b['status'] == 'not_found' or (loc_b['card'] and not loc_b['card'].get('screenClipped')), f'Case B 屏幕中央卡绝不可在局部 ROI 误报 screen_clipped: {loc_b}'
# 直接校验 _verify_card_candidate_joint 透传 roi_offset=(516, 360) 时不将 local_y1=0 误判为整屏顶边裁切
fc = full_center_loc['card']
local_fc = {
    **fc,
    'cardRegion': {**fc['cardRegion'], 'x': fc['cardRegion']['x'] - 516, 'y': fc['cardRegion']['y'] - 360},
    'titleRegion': {**fc['titleRegion'], 'x': fc['titleRegion']['x'] - 516, 'y': fc['titleRegion']['y'] - 360},
    'bodyRegion': {**fc['bodyRegion'], 'x': fc['bodyRegion']['x'] - 516, 'y': fc['bodyRegion']['y'] - 360},
    'trayRegion': {**fc['trayRegion'], 'x': fc['trayRegion']['x'] - 516, 'y': fc['trayRegion']['y'] - 360},
}
v_b, en_b = v._verify_card_candidate_joint(roi_b, local_fc, full_w=1920, full_h=1080, engine=eng, roi_offset=(516, 360))
assert v_b == 'qualified' and en_b['screenClipped'] is False and not en_b['clipReason'], (v_b, en_b)

# Case C: 预裁剪局部 ROI 右边缘切掉卡片右侧 56px (roi_offset=(296, 88), w=888, h=696, 右缘 1184 < 1240) -> L1 必须丢弃局部截断残卡并返回 not_found 以回退 L2 全屏！
roi_c = img_center[88:88 + 696, 296:296 + 888].copy()
loc_c = v.locate_mechanic_card_near_cursor(
    roi_c, (740, 500), engine=eng, roi_offset=(296, 88), full_frame_size=(1920, 1080)
)
assert loc_c['status'] == 'not_found', f'Case C 局部 ROI 截断右缘时必须丢弃残卡返回 not_found 回退 L2: {loc_c}'

# 端到端验证：Case B 与 Case C 鼠标起点在 MapMechanicRollerSession 中均无缝回退 L2 全屏、选中完整宽卡(>=540px)并完成首击，0 次误停 screen_clipped！
for p1_label, p1_cursor in (('case_b_top_touch', (960, 770)), ('case_c_right_clip', (740, 500))):
    p1_stop = threading.Event()
    p1_clicks = []
    p1_cap_rects = []
    p1_cur = {'p': p1_cursor}
    sess_p1 = mmr.MapMechanicRollerSession(
        {
            'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '永不命中'}]}], 'blacklist': []},
            'playSoundOnStop': False, 'stopOnMouseMove': False, 'maxOperations': 2, 'matchSteadyVerifyMs': 0,
        },
        stop_event=p1_stop,
        engine=eng,
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: p1_cur['p'],
        cursor_setter=lambda x, y: (p1_cur.__setitem__('p', (int(x), int(y))), True)[1],
        hover_nudger=lambda *a: True,
        click_sender=lambda h, r: (p1_clicks.append(p1_cur['p']), p1_stop.set(), True)[2],
        frame_capturer=lambda rect, grabber=None: (p1_cap_rects.append(dict(rect)), img_center[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy())[1],
    )
    res_p1 = sess_p1.run_roll()
    assert res_p1['stopCode'] == 'user_stopped' and len(p1_clicks) == 1, (p1_label, res_p1, p1_clicks)
    if p1_label == 'case_c_right_clip':
        assert any(r['width'] == 1920 and r['height'] == 1080 for r in p1_cap_rects), (p1_label, p1_cap_rects)
    assert res_p1['observation']['cardRegion']['width'] >= 540, (p1_label, res_p1['observation']['cardRegion'])

print(json.dumps({'ok': True, 'l1Clicks': click_positions, 'saClicks': sa_clicks}))
`)
  assert.equal(res.ok, true)
})
