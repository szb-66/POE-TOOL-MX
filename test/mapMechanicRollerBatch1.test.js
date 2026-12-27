import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  createDefaultMechanicRollerConfig,
  normalizeMechanicRollerConfig
} from '../shared/mapMechanicRoller.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import { buildMechanicFeedbackBanner } from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import { ElevatedAutomationBroker } from '../electron/modules/elevatedAutomation/broker.js'
import { resolveMechanicStopToast } from '../src/utils/mapMechanicRollerController.js'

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
    draw.text((x1 + int(round(44 * scale)), y1 + int(round(8 * scale))), title, font=f_title, fill=(245, 224, 152))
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

# 1. 1080p / 1440p / 原生 4K + 简繁英 + 1~8 行 + 普通/魔法/稀有 无鼠标全图唯一定位，统计 P50/P95/P99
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
    res_loc = v.locate_unique_mechanic_card_full_client(img, explicit_anchor=None)
    dt_ms = (time.perf_counter() - t0) * 1000.0
    locate_times_ms.append(round(dt_ms, 2))
    assert res_loc['status'] == 'unique', (name, res_loc['status'], res_loc.get('metrics'))

p50 = round(float(np.percentile(locate_times_ms, 50)), 1)
p95 = round(float(np.percentile(locate_times_ms, 95)), 1)
p99 = round(float(np.percentile(locate_times_ms, 99)), 1)

# 2. 同屏双卡 -> 必须报 ambiguous_multiple，Session 立即停机 ambiguous_cards 且 0 次点击（严禁按鼠标/分数/中心默选）
img_dual = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_dual, 560, 260, ['神圣动物生成率提高 40%', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare')
draw_card(img_dual, 1320, 260, ['神圣动物生成率提高 90%', '物品数量提高 50%'], ['chaos', 'scouring'], rarity='rare')
loc_dual = v.locate_unique_mechanic_card_full_client(img_dual, explicit_anchor=None)
assert loc_dual['status'] == 'ambiguous_multiple', loc_dual

clicks_dual = []
bounds_1080 = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
sess_dual = mmr.MapMechanicRollerSession(
    {'preset': {'strategy': 'chaos', 'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '不会命中'}]}], 'blacklist': []}, 'playSoundOnStop': False, 'stopOnMouseMove': False},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds_1080),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (-600, 300),  # 允许鼠标在副屏
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: clicks_dual.append(1) or True,
    frame_capturer=lambda rect, grabber=None: img_dual[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
)
res_dual = sess_dual.run_roll()
assert res_dual['stopCode'] == 'ambiguous_cards' and len(clicks_dual) == 0, (res_dual, clicks_dual)

# 3. 1 张合格卡 + 1 张无法排除的强几何疑似卡 -> ambiguous_uncertain，严禁默选
img_unc = np.full((1080, 1920, 3), (36, 40, 48), dtype=np.uint8)
draw_card(img_unc, 560, 260, ['神圣动物生成率提高 40%', '物品数量提高 20%'], ['chaos', 'scouring'], rarity='rare')
# 第二张卡有完整边框+正文+托盘暗槽但无确认通货
cr_u = draw_card(img_unc, 1320, 260, ['物品数量提高 30%', '额外包含 2 个物品'], [], rarity='rare')
by_u = cr_u['y'] + cr_u['height'] + 10
cv2.rectangle(img_unc, (1240, by_u), (1280, by_u + 40), (14, 14, 16), -1)
cv2.rectangle(img_unc, (1292, by_u), (1332, by_u + 40), (14, 14, 16), -1)
loc_unc = v.locate_unique_mechanic_card_full_client(img_unc, explicit_anchor=None)
assert loc_unc['status'] in ('ambiguous_uncertain', 'ambiguous_multiple'), loc_unc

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

# 2. 真敌方红血条（亮红与暗红残血条）精准检出 solid_red_bar 并触发 healthbar_intrusion
bar_body = gold_body.copy()
cv2.rectangle(bar_body, (60, 110), (260, 124), (24, 28, 178), -1)  # 真敌方暗红血条
cv2.rectangle(bar_body, (59, 109), (261, 125), (30, 30, 35), 1)
masks_bar = v._compute_body_color_masks(bar_body, ref_height=1080)
assert int(np.count_nonzero(masks_bar['solid_red_bar'])) > 1200, '真敌方红血条必须被 solid_red_bar 拦截'
has_bar, _gpx, rpx = v._detect_healthbar_intrusion(bar_body, frame_height=1080)
assert has_bar is True and rpx > 1200, (has_bar, _gpx, rpx)

# 3. 抗 Tab 小地图白线贯穿正文切行 + 英文下行字母 g/y/p/q 保护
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

# 4. 疑似遮挡双读冲突检测
assert v._has_occlusion_dual_read_conflict(
    [{'text': '神圣动物生成率提高 90%'}, {'text': '物品数量提高 40%'}],
    [{'text': '物品数量提高 40%'}],
) is True
assert v._has_occlusion_dual_read_conflict(
    [{'text': '已腐化'}, {'text': '物品数量提高 40%'}],
    [{'text': '物品数量提高 40%'}],
) is True
assert v._has_occlusion_dual_read_conflict(
    [{'text': '物品数量提高 40%'}],
    [{'text': '物品数量提高 40%'}],
) is False

print(json.dumps({'ok': True, 'spans': spans, 'redBarPx': int(rpx)}))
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

# 1. 战斗特效先动旧词后刷新 -> 探针设为 SUSPECTED_REPAINT 但绝不绕过同文保护！仅点击 1 次，待新词命中 0ms 停机（0 过洗）
orig_analyze = mmr.analyze_mechanic_frame
seq_fx = {'n': 0, 'clicks': 0}
def analyze_fx_then_hit(_f, **kw):
    seq_fx['n'] += 1
    if seq_fx['n'] <= 3:
        # 第 1 帧点击前；第 2、3 帧特效先动但词缀仍是旧词
        return make_obs(['神圣动物生成率提高 20%'])
    return make_obs(['神圣动物生成率提高 92%'])

cur_p = {'pos': (700, 300)}
mmr.analyze_mechanic_frame = analyze_fx_then_hit
try:
    sess_fx = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 80, 'effectConfirmDeadlineMs': 1200, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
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
    # 模拟重绘探针因特效误触发 SUSPECTED_REPAINT
    def fake_wait_fx(**kw):
        sess_fx._last_wait_detected_repaint = True
        sess_fx.confirm_state = mmr.CONFIRM_STATE_SUSPECTED_REPAINT
        return True, None, None
    sess_fx._wait_after_click = fake_wait_fx
    res_fx = sess_fx.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
assert res_fx['stopCode'] == 'matched' and seq_fx['clicks'] == 1, (res_fx, seq_fx)

# 2. 同文超过独立安全期限 -> 安全停机 result_unknown，严禁盲点发第 2 颗通货！
clicks_unk = []
mmr.analyze_mechanic_frame = lambda _f, **kw: make_obs(['神圣动物生成率提高 20%'])
try:
    sess_unk = mmr.MapMechanicRollerSession(
        {'preset': preset_hit, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 80, 'effectConfirmDeadlineMs': 120, 'matchSteadyVerifyMs': 0, 'operation_delay_ms': 1, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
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
assert res_unk['stopCode'] == 'result_unknown' and len(clicks_unk) == 1, (res_unk, clicks_unk)

# 3. 单字噪声抖动判据 -> 返回 ambiguous_jitter 要求跨两次独立采集复核
v_jit, _ = mmr._classify_post_click_effect(
    make_obs(['神圣动物生成率提高 20%']),
    make_obs(['神圣动特生成率提高 20%']),  # 单字 OCR 噪声且数字未变
    'chaos',
)
assert v_jit == 'ambiguous_jitter', v_jit
v_num, _ = mmr._classify_post_click_effect(
    make_obs(['神圣动物生成率提高 20%']),
    make_obs(['神圣动物生成率提高 35%']),
    'chaos',
)
assert v_num == 'confirmed', v_num

# 4. LocalCancellableStepExecutor：过期帧拒发、幂等去重、取消后零新增按下
presses = []
stop_ev = threading.Event()
cur_ex = {'p': (100, 100)}
ex = mmr.LocalCancellableStepExecutor(
    stop_event=stop_ev,
    cursor_getter=lambda: cur_ex['p'],
    cursor_setter=lambda x, y: (cur_ex.__setitem__('p', (x, y)), True)[1],
    hover_nudger=None,
    click_sender=lambda h, r: presses.append(1) or True,
    guard_checker=lambda: (not stop_ev.is_set(), 'user_stopped' if stop_ev.is_set() else None, 'stop' if stop_ev.is_set() else None),
    move_helper=lambda x, y, _n: (cur_ex.__setitem__('p', (x, y)), (True, None, None))[1],
    window_gen_reader=lambda: {'hwnd': 1},
)
now_m = time.monotonic()
# 4a. 过期帧拒发
r_exp = ex.execute_step(mmr.ActionStepRequest(
    session_id='s1', generation=1, seq=1, action_type='click_currency',
    target_x=500, target_y=500, park_x=200, park_y=200,
    window_gen={'hwnd': 1}, frame_captured_at=now_m - 2.0, frame_deadline_mono=now_m - 0.1,
    hover_settle_sec=0.001, click_hold_sec=0.001, post_click_dwell_sec=0.001,
))
assert r_exp.ok is False and r_exp.error_code == 'frame_expired' and len(presses) == 0, r_exp
# 4b. 正常执行 + 同序号幂等去重
req_ok = mmr.ActionStepRequest(
    session_id='s1', generation=1, seq=2, action_type='click_currency',
    target_x=500, target_y=500, park_x=200, park_y=200,
    window_gen={'hwnd': 1}, frame_captured_at=now_m, frame_deadline_mono=now_m + 2.0,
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
    window_gen={'hwnd': 1}, frame_captured_at=now_m, frame_deadline_mono=now_m + 2.0,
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
