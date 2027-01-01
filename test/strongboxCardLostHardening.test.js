import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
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

test('Strongbox card_lost #1: 窄保险箱外侧通货槽位（1080p/1440p）微块复验按卡内对齐不误拒，且孤立图标/伪造 card_region 仍 100% 拒认', () => {
  const out = runPy(`
import json, threading, time, cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as mmr

templates = {k: art for k, _n, art in v.load_currency_templates()}

def paste_icon(img, key, cx, cy, icon_h, with_slot_box=True):
    art = templates[key]
    iw = int(round(icon_h * art.shape[1] / art.shape[0]))
    scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
    x1 = cx - iw // 2
    y1 = cy - icon_h // 2
    if with_slot_box:
        cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (16, 16, 18), -1)
        cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (70, 70, 76), 1)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = img[y1:y1 + icon_h, x1:x1 + iw].astype(np.float32)
    img[y1:y1 + icon_h, x1:x1 + iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))

def build_narrow_strongbox(W, H, cw_1080, currs, rarity='magic'):
    scale = H / 1080.0
    cw = int(round(cw_1080 * scale))
    bh = int(round(56 * scale))
    hdr_h = int(round(H * (0.0505 if rarity == 'rare' else 0.0295)))
    cx, bot = W // 2, H // 2
    x1 = cx - cw // 2
    x2 = x1 + cw
    by1 = bot - bh
    ty1 = by1 - hdr_h
    img = np.full((H, W, 3), (112, 120, 114), dtype=np.uint8)
    cv2.rectangle(img, (x1, ty1), (x2, by1), (70, 42, 32), -1)
    cv2.rectangle(img, (x1, ty1), (x2, by1), (190, 140, 100), 2)
    cv2.rectangle(img, (x1, by1), (x2, bot), (14, 14, 16), -1)
    cv2.rectangle(img, (x1, by1), (x2, bot), (92, 96, 102), 1)
    icon_h = int(round(H * 0.0355))
    step = int(round(icon_h * 1.28))
    tray_y = bot + int(round(icon_h * 0.72))
    start_x = cx - int(round((len(currs) - 1) * step / 2.0))
    pts = {}
    for i, k in enumerate(currs):
        px = start_x + i * step
        paste_icon(img, k, px, tray_y, icon_h)
        pts[k] = (px, tray_y)
    cr = {'x': x1, 'y': ty1, 'width': cw, 'height': bot - ty1}
    return img, cr, bot, icon_h, pts

elapsed_list = []
warmed_up = False
for W, H in ((1920, 1080), (2560, 1440)):
    currs = ['alteration', 'augmentation', 'regal', 'scouring', 'vaal']
    img, cr, bot, icon_h, pts = build_narrow_strongbox(W, H, 185, currs, rarity='magic')
    bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
    sess = mmr.MapMechanicRollerSession(
        {'preset': {'strategy': 'alteration', 'targetGroups': []}, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        frame_capturer=lambda rect, grabber=None, im=img: im[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    if not warmed_up:
        wx, wy = pts[currs[0]]
        sess._verify_target_still_present_before_click(
            click_abs_x=wx,
            click_abs_y=wy,
            currency_key=currs[0],
            icon_size=icon_h,
            bounds=bounds,
            card_bottom=bot,
            card_region=cr,
        )
        warmed_up = True
    for k in currs:
        px, py = pts[k]
        t0 = time.perf_counter()
        ok = sess._verify_target_still_present_before_click(
            click_abs_x=px,
            click_abs_y=py,
            currency_key=k,
            icon_size=icon_h,
            bounds=bounds,
            card_bottom=bot,
            card_region=cr,
        )
        elapsed_list.append((time.perf_counter() - t0) * 1000.0)
        assert ok is True, f'{W}x{H} narrow strongbox outer slot {k} must pass with card_region'

# 对抗安全回归：孤立单图标（带或不带单槽框）即使伪造传入 card_region，也必须 100% 返回 False！
for with_box in (False, True):
    iso = np.full((1080, 1920, 3), (22, 22, 22), dtype=np.uint8)
    paste_icon(iso, 'chaos', 960, 560, 38, with_slot_box=with_box)
    bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
    sess_iso = mmr.MapMechanicRollerSession(
        {'preset': {'strategy': 'chaos', 'targetGroups': []}, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        frame_capturer=lambda rect, grabber=None, im=iso: im[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    spoof_cr = {'x': 860, 'y': 380, 'width': 200, 'height': 153}
    assert sess_iso._verify_target_still_present_before_click(
        click_abs_x=960,
        click_abs_y=560,
        currency_key='chaos',
        icon_size=38,
        bounds=bounds,
        card_bottom=533,
        card_region=spoof_cr,
    ) is False, f'isolated icon (with_box={with_box}) must be rejected even with spoofed card_region'

sorted_elapsed = sorted(elapsed_list)
mid = len(sorted_elapsed) // 2
median_ms = sorted_elapsed[mid] if len(sorted_elapsed) % 2 == 1 else (sorted_elapsed[mid - 1] + sorted_elapsed[mid]) / 2.0
print(json.dumps({'ok': True, 'medianVerifyMs': round(median_ms, 2), 'maxVerifyMs': round(max(elapsed_list), 2)}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.ok(parsed.medianVerifyMs < 100, `微块复验中位耗时过慢: ${parsed.medianVerifyMs}ms`)
  assert.ok(parsed.maxVerifyMs < 1000, `微块复验单次峰值过慢: ${parsed.maxVerifyMs}ms`)
})

test('Strongbox card_lost #2: 双保险箱同屏时锁定卡单帧被遮挡不零重试误停，且永久消失/贴边他卡严禁静默换卡或误报 screen_clipped', () => {
  const out = runPy(`
import json, threading, cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 1920, 1080
bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
templates = {k: art for k, _n, art in v.load_currency_templates()}

def paste_icon(img, key, cx, cy, icon_h):
    art = templates[key]
    iw = int(round(icon_h * art.shape[1] / art.shape[0]))
    scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
    x1 = cx - iw // 2
    y1 = cy - icon_h // 2
    cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (16, 16, 18), -1)
    cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (70, 70, 76), 1)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = img[y1:y1 + icon_h, x1:x1 + iw].astype(np.float32)
    img[y1:y1 + icon_h, x1:x1 + iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))

def draw_rare_box(img, card_cx, card_bot, cw=320, bh=100):
    hdr_h = int(round(H * 0.0505))
    x1, x2 = int(card_cx - cw // 2), int(card_cx + cw // 2)
    by1, ty1 = card_bot - bh, card_bot - bh - hdr_h
    cv2.rectangle(img, (x1, ty1), (x2, by1), (36, 62, 74), -1)
    cv2.rectangle(img, (x1, ty1), (x2, by1), (95, 200, 235), 2)
    cv2.rectangle(img, (x1, by1), (x2, card_bot), (14, 14, 16), -1)
    cv2.rectangle(img, (x1, by1), (x2, card_bot), (90, 95, 100), 1)
    icon_h = int(round(H * 0.0355))
    step = int(round(icon_h * 1.28))
    tray_y = card_bot + int(round(icon_h * 0.72))
    currs = ['scouring', 'chaos', 'exalted', 'vaal']
    start_x = card_cx - int(round((len(currs) - 1) * step / 2.0))
    pts = {}
    for i, k in enumerate(currs):
        px = start_x + i * step
        paste_icon(img, k, px, tray_y, icon_h)
        pts[k] = (px, tray_y)
    return {'x': x1, 'y': ty1, 'width': cw, 'height': card_bot - ty1}, icon_h, pts

frame_clear = np.full((H, W, 3), (42, 46, 44), dtype=np.uint8)
cr_a, icon_h, pts_a = draw_rare_box(frame_clear, 620, 520)
cr_b, _, pts_b = draw_rare_box(frame_clear, 1340, 520)
frame_occluded = frame_clear.copy()
cv2.rectangle(frame_occluded, (420, 320), (820, 620), (215, 235, 245), -1)

preset = {
    'strategy': 'chaos',
    'targetGroups': [{
        'id': 'g1', 'name': '保险箱数量', 'enabled': True, 'matchMode': 'all',
        'rules': [{'enabled': True, 'keyword': '物品数量提高', 'operator': '>=', 'value': 40}],
    }],
    'blacklist': [],
}

card_a_payload = {
    'cardRegion': dict(cr_a),
    'bodyRegion': {'x': cr_a['x'], 'y': cr_a['y'] + 55, 'width': cr_a['width'], 'height': 100},
    'trayRegion': {'x': cr_a['x'] - 24, 'y': 516, 'width': cr_a['width'] + 48, 'height': 76},
    'rarity': 'rare',
    'currencies': [
        {'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': icon_h, 'center': {'x': pts_a['chaos'][0], 'y': pts_a['chaos'][1]}, 'region': {'x': pts_a['chaos'][0] - icon_h // 2, 'y': pts_a['chaos'][1] - icon_h // 2, 'width': icon_h, 'height': icon_h}},
    ],
}
card_b_payload = {
    'cardRegion': dict(cr_b),
    'bodyRegion': {'x': cr_b['x'], 'y': cr_b['y'] + 55, 'width': cr_b['width'], 'height': 100},
    'trayRegion': {'x': cr_b['x'] - 24, 'y': 516, 'width': cr_b['width'] + 48, 'height': 76},
    'rarity': 'rare',
    'screenClipped': True,
    'clipReason': 'right_edge',
    'currencies': [
        {'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': icon_h, 'center': {'x': pts_b['chaos'][0], 'y': pts_b['chaos'][1]}, 'region': {'x': pts_b['chaos'][0] - icon_h // 2, 'y': pts_b['chaos'][1] - icon_h // 2, 'width': icon_h, 'height': icon_h}},
    ],
}

orig_full_loc = mmr.locate_unique_mechanic_card_full_client
orig_near_loc = mmr.locate_mechanic_card_near_cursor
orig_steady = mmr.predict_and_verify_steady_card
orig_call_analyze = mmr._call_analyze_frame

# 场景 A：第 1 轮锁定 A 并点击混沌石 -> 第 2 轮 A 被遮挡 1 帧（全屏仅检出贴边他卡 B）-> 第 3 轮 A 恢复且达标 -> 应平滑恢复 matched！
state_a = {'round': 0, 'clicks': []}
def fake_near_a(frame, pt, **kw):
    if state_a['round'] == 0:
        return {'status': 'unique', 'card': dict(card_a_payload)}
    if state_a['round'] == 1:
        return {'status': 'not_found', 'card': None}
    return {'status': 'unique', 'card': dict(card_a_payload)}

def fake_steady_a(frame, prior, **kw):
    if state_a['round'] == 1:
        return None
    return {'status': 'ok', 'card': dict(card_a_payload)}

def fake_full_a(frame, **kw):
    if state_a['round'] == 1:
        state_a['round'] = 2
        return {'status': 'unique', 'card': dict(card_b_payload)}
    return {'status': 'unique', 'card': dict(card_a_payload)}

def fake_call_analyze_a(frame, **kw):
    card = kw.get('prelocated_card') or dict(card_a_payload)
    lines = ['物品数量提高 15%'] if len(state_a['clicks']) == 0 else ['物品数量提高 52%']
    return {
        'found': True,
        'rarity': 'rare',
        'cardRegion': dict(card['cardRegion']),
        'bodyRegion': dict(card['bodyRegion']),
        'trayRegion': dict(card['trayRegion']),
        'titleLines': ['奥术师的保险箱'],
        'guardLines': ['被怪物守护着'],
        'affixLines': lines,
        'currencies': list(card['currencies']),
        'currencyKeys': [c['key'] for c in card['currencies']],
        'metrics': {'locateMs': 5.0, 'ocrMs': 10.0},
    }

mmr.locate_mechanic_card_near_cursor = fake_near_a
mmr.predict_and_verify_steady_card = fake_steady_a
mmr.locate_unique_mechanic_card_full_client = fake_full_a
mmr._call_analyze_frame = fake_call_analyze_a
try:
    cur_a = {'p': (620, 480)}
    def click_a(_h, _r):
        state_a['clicks'].append(cur_a['p'])
        state_a['round'] = 1
        return True
    sess_a = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 0, 'inFlightRttGuardMs': 0, 'matchSteadyVerifyMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, '流放之路', 'fg', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_a['p'],
        cursor_setter=lambda x, y: (cur_a.__setitem__('p', (x, y)), True)[1],
        click_sender=click_a,
        frame_capturer=lambda rect, grabber=None: (frame_occluded if state_a['round'] == 1 else frame_clear)[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    sess_a._interruptible_sleep = lambda _s: (True, None, None)
    sess_a._verify_target_still_present_before_click = lambda **kw: True
    res_a = sess_a.run_roll()
finally:
    mmr.locate_unique_mechanic_card_full_client = orig_full_loc
    mmr.locate_mechanic_card_near_cursor = orig_near_loc
    mmr.predict_and_verify_steady_card = orig_steady
    mmr._call_analyze_frame = orig_call_analyze

assert res_a['stopCode'] == 'matched' and res_a['operations'] == 1, (res_a, state_a)
assert len(state_a['clicks']) == 1 and abs(state_a['clicks'][0][0] - pts_a['chaos'][0]) <= 2, state_a

# 场景 B：锁定 A 永久消失，全屏持续只检出贴边他卡 B -> 严禁误报 screen_clipped，严禁点击 B，最终安全停机 card_lost！
state_b = {'clicked': False, 'clicks': []}
mmr.locate_mechanic_card_near_cursor = lambda frame, pt, **kw: ({'status': 'unique', 'card': dict(card_a_payload)} if not state_b['clicked'] else {'status': 'not_found', 'card': None})
mmr.predict_and_verify_steady_card = lambda frame, prior, **kw: None
mmr.locate_unique_mechanic_card_full_client = lambda frame, **kw: ({'status': 'unique', 'card': dict(card_a_payload)} if not state_b['clicked'] else {'status': 'unique', 'card': dict(card_b_payload)})
mmr._call_analyze_frame = fake_call_analyze_a
state_a['clicks'] = []
try:
    cur_b = {'p': (620, 480)}
    def click_b(_h, _r):
        state_b['clicked'] = True
        state_b['clicks'].append(cur_b['p'])
        return True
    sess_b = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False, 'stopOnMouseMove': False, 'afterClickDelayMs': 0, 'inFlightRttGuardMs': 0, 'matchSteadyVerifyMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, '流放之路', 'fg', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_b['p'],
        cursor_setter=lambda x, y: (cur_b.__setitem__('p', (x, y)), True)[1],
        click_sender=click_b,
        frame_capturer=lambda rect, grabber=None: frame_clear[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    sess_b._interruptible_sleep = lambda _s: (True, None, None)
    sess_b._verify_target_still_present_before_click = lambda **kw: True
    res_b = sess_b.run_roll()
finally:
    mmr.locate_unique_mechanic_card_full_client = orig_full_loc
    mmr.locate_mechanic_card_near_cursor = orig_near_loc
    mmr.predict_and_verify_steady_card = orig_steady
    mmr._call_analyze_frame = orig_call_analyze

assert res_b['stopCode'] == 'card_lost' and res_b['operations'] == 1, (res_b, state_b)
assert len(state_b['clicks']) == 1 and abs(state_b['clicks'][0][0] - pts_a['chaos'][0]) <= 2, state_b

# 场景 C：21:9 带鱼屏 (3440x1440) 窄白保险箱（cw=276px）稳态预测 predict_and_verify_steady_card 正常命中
W_uw, H_uw = 3440, 1440
img_uw = np.full((H_uw, W_uw, 3), (95, 102, 98), dtype=np.uint8)
cw_uw, bh_uw = 276, 68
hdr_uw = int(round(H_uw * 0.0295))
cx_uw, bot_uw = W_uw // 2, H_uw // 2
x1_uw, x2_uw = cx_uw - cw_uw // 2, cx_uw + cw_uw // 2
by1_uw, ty1_uw = bot_uw - bh_uw, bot_uw - bh_uw - hdr_uw
cv2.rectangle(img_uw, (x1_uw, ty1_uw), (x2_uw, by1_uw), (58, 58, 62), -1)
cv2.rectangle(img_uw, (x1_uw, ty1_uw), (x2_uw, by1_uw), (160, 160, 168), 2)
cv2.putText(img_uw, 'Strongbox', (x1_uw + 36, by1_uw - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (230, 230, 230), 2, cv2.LINE_AA)
cv2.rectangle(img_uw, (x1_uw, by1_uw), (x2_uw, bot_uw), (14, 14, 16), -1)
cv2.rectangle(img_uw, (x1_uw, by1_uw), (x2_uw, bot_uw), (96, 100, 104), 1)
ic_uw = int(round(H_uw * 0.0355))
st_uw = v.predict_and_verify_steady_card(
    img_uw,
    {'cardCx': float(cx_uw), 'cardBottom': float(bot_uw), 'trayY': float(bot_uw + int(round(ic_uw * 0.72))), 'iconSize': ic_uw},
    roi_offset=(0, 0),
    full_frame_size=(W_uw, H_uw),
)
assert isinstance(st_uw, dict) and st_uw.get('status') == 'ok', st_uw

print(json.dumps({'ok': True, 'recoveryStopCode': res_a['stopCode'], 'permanentShiftStopCode': res_b['stopCode']}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.recoveryStopCode, 'matched')
  assert.equal(parsed.permanentShiftStopCode, 'card_lost')
})

test('Strongbox card_lost #3: 无亮底边+密集中文末行词缀+暗地面单槽微块复验与稳态底边不被末行文字劫持，且孤立图标仍 100% 拒认', () => {
  const out = runPy(`
import json, threading, cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 1920, 1080
bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
templates = {k: art for k, _n, art in v.load_currency_templates()}

def paste_icon(img, key, cx, cy, icon_h, with_slot_box=True):
    art = templates[key]
    iw = int(round(icon_h * art.shape[1] / art.shape[0]))
    scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
    x1 = cx - iw // 2
    y1 = cy - icon_h // 2
    if with_slot_box:
        cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (14, 14, 16), -1)
        cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (66, 72, 74), 1)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = img[y1:y1 + icon_h, x1:x1 + iw].astype(np.float32)
    img[y1:y1 + icon_h, x1:x1 + iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))

# 构造逼近真实 PoE1 国服保险箱的卡片：无正文底边框线（纯黑半透明底直接贴暗石板背景），
# 倒数 2 行高密度亮蓝词缀紧邻卡底上方 8px（其行梯度 ~260 远高于卡底或单槽顶边 16~25），仅 1 枚单槽通货（如未鉴定知识卷轴/混沌石）
for bg_bgr in ((20, 22, 18), (12, 13, 12), (6, 6, 6)):
    img = np.full((H, W, 3), bg_bgr, dtype=np.uint8)
    cx, bot = 960, 520
    cw, bh = 340, 120
    hdr_h = int(round(H * 0.0505))
    x1, x2 = cx - cw // 2, cx + cw // 2
    by1, ty1 = bot - bh, bot - bh - hdr_h
    # 标题栏（稀有金色双行）
    cv2.rectangle(img, (x1, ty1), (x2, by1), (32, 54, 68), -1)
    cv2.rectangle(img, (x1, ty1), (x2, by1), (110, 200, 235), 2)
    cv2.putText(img, 'Strongbox', (x1 + 88, by1 - 14), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (120, 220, 250), 2, cv2.LINE_AA)
    # 正文盒：纯黑底，无任何亮色底边框线！
    cv2.rectangle(img, (x1, by1), (x2, bot), (3, 3, 3), -1)
    # 模拟国服高密度蓝色词缀行，末行落在 bot - 9 处（水平密集亮笔画覆盖正文宽度，产生极高垂直梯度）
    for row_y in (bot - 42, bot - 26, bot - 11):
        for gx in range(x1 + 20, x2 - 20, 10):
            cv2.rectangle(img, (gx, row_y - 6), (gx + 7, row_y + 2), (245, 165, 125), -1)
    icon_h = int(round(H * 0.0355))
    tray_y = bot + int(round(icon_h * 0.74))
    paste_icon(img, 'chaos', cx, tray_y, icon_h, with_slot_box=True)
    cr = {'x': x1, 'y': ty1, 'width': cw, 'height': bot - ty1}

    sess = mmr.MapMechanicRollerSession(
        {'preset': {'strategy': 'chaos', 'targetGroups': []}, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        frame_capturer=lambda rect, grabber=None, im=img: im[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
    )
    ok_pre = sess._verify_target_still_present_before_click(
        click_abs_x=cx,
        click_abs_y=tray_y,
        currency_key='chaos',
        icon_size=icon_h,
        bounds=bounds,
        card_bottom=bot,
        card_region=cr,
    )
    assert ok_pre is True, f'dark floor {bg_bgr} single-slot dense-text strongbox must pass pre-click check'

    # 非极黑地面下稳态预测也必须锁定在真实底边附近（不跳进 bot-11 截断末行词缀）
    if bg_bgr[0] >= 12:
        st = v.predict_and_verify_steady_card(
            img,
            {'cardCx': float(cx), 'cardBottom': float(bot), 'trayY': float(tray_y), 'iconSize': icon_h},
            roi_offset=(0, 0),
            full_frame_size=(W, H),
        )
        assert isinstance(st, dict) and st.get('status') == 'ok', (bg_bgr, st)
        got_bot = st['card']['cardRegion']['y'] + st['card']['cardRegion']['height']
        assert abs(got_bot - bot) <= 4, f'steady cardBottom drifted into affix text: got={got_bot}, true={bot}'

# 对抗安全复验：纯黑背景 (6,6,6) / (22,22,22) 孤立图标（带/不带单槽框 + 伪造 card_region）仍必须 100% 返回 False！
for bg_bgr in ((6, 6, 6), (22, 22, 22)):
    for with_box in (False, True):
        iso = np.full((H, W, 3), bg_bgr, dtype=np.uint8)
        paste_icon(iso, 'chaos', 960, 548, 38, with_slot_box=with_box)
        sess_iso = mmr.MapMechanicRollerSession(
            {'preset': {'strategy': 'chaos', 'targetGroups': []}, 'playSoundOnStop': False},
            stop_event=threading.Event(),
            frame_capturer=lambda rect, grabber=None, im=iso: im[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']].copy(),
        )
        assert sess_iso._verify_target_still_present_before_click(
            click_abs_x=960,
            click_abs_y=548,
            currency_key='chaos',
            icon_size=38,
            bounds=bounds,
            card_bottom=520,
            card_region={'x': 790, 'y': 360, 'width': 340, 'height': 160},
        ) is False, f'isolated icon on {bg_bgr} with_box={with_box} must be rejected'

print(json.dumps({'ok': True}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Strongbox card_lost #4: 药剂师的保险箱与稀有随机装备词保险箱不被装备标题黑名单误杀，普通装备/通货/HUD 与无标题普通词缀仍严格拦截', () => {
  const out = runPy(`
import json, cv2, numpy as np
import map_mechanic_vision as v

H, W = 1080, 1920
img = np.full((H, W, 3), (30, 32, 34), dtype=np.uint8)
cv2.rectangle(img, (760, 360), (1160, 415), (42, 60, 74), -1)
cv2.rectangle(img, (760, 360), (1160, 415), (120, 200, 235), 2)
cv2.putText(img, 'TITLE TEXT', (840, 396), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (235, 235, 235), 2, cv2.LINE_AA)
cv2.rectangle(img, (760, 415), (1160, 520), (12, 12, 14), -1)
cv2.putText(img, 'BODY TEXT', (850, 470), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (220, 175, 130), 2, cv2.LINE_AA)
card = {
    'cardRegion': {'x': 760, 'y': 360, 'width': 400, 'height': 160},
    'titleRegion': {'x': 760, 'y': 360, 'width': 400, 'height': 55},
    'bodyRegion': {'x': 760, 'y': 415, 'width': 400, 'height': 105},
    'rarity': 'rare',
}

orig_fast_t = v._fast_ocr_title_texts
orig_fast_b = v._fast_ocr_body_lines
orig_ocr_lines = v._ocr_region_lines

try:
    v._ocr_region_lines = lambda *a, **kw: []
    # 1. 含装备词根的真实保险箱标题必须 100% 放行
    for title in (
        '药剂师的保险箱',
        '藥劑師的保險箱',
        '暗影魔杖 制图师的保险箱',
        '血腥利爪 奥术师的保险箱',
        '远古戒指 命运卡保险箱',
        '重锤 保险箱',
    ):
        v._fast_ocr_title_texts = lambda _e, _im, frame_height=1080, t=title: [t]
        v._fast_ocr_body_lines = lambda *a, **kw: []
        ok, reason, _ = v._verify_mechanic_card_identity(img, card, full_h=H, engine=lambda _x: None)
        assert ok is True, f'strongbox title {title!r} wrongly rejected: {reason}'

    # 2. 不含玩法核心名词的普通装备、通货与 HUD 仍必须 100% 拦截
    for non_mech in ('奥术魔杖', '命运戒指', '帝国长弓', '混沌石', '剩余超过 50 只怪物'):
        v._fast_ocr_title_texts = lambda _e, _im, frame_height=1080, t=non_mech: [t]
        v._fast_ocr_body_lines = lambda *a, **kw: []
        ok, reason, _ = v._verify_mechanic_card_identity(img, card, full_h=H, engine=lambda _x: None)
        assert ok is False, f'non-mechanic title {non_mech!r} wrongly accepted: {reason}'

    # 3. 未知标题仅靠普通词缀（如「开启后将你冰冻」「物品数量提高 35%」）仍严守 fail-closed 拒认点击授权
    v._fast_ocr_title_texts = lambda _e, _im, frame_height=1080: ['绝望之箱']
    for affix in ('开启后将你冰冻', '物品数量提高 35%'):
        v._fast_ocr_body_lines = lambda *a, line=affix, **kw: [{'text': line, 'confidence': 0.95}]
        ok, reason, _ = v._verify_mechanic_card_identity(img, card, full_h=H, engine=lambda _x: None)
        assert ok is False, (affix, ok, reason)
finally:
    v._fast_ocr_title_texts = orig_fast_t
    v._fast_ocr_body_lines = orig_fast_b
    v._ocr_region_lines = orig_ocr_lines

print(json.dumps({'ok': True}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Strongbox card_lost #5: 重铸黄->白后的极窄白/蓝保险箱（155~185px）在稳态预测、重定位与 5 槽外侧通货几何校验全链路稳定通过', () => {
  const out = runPy(`
import json, cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 1920, 1080
templates = {k: art for k, _n, art in v.load_currency_templates()}

def paste_icon(img, key, cx, cy, icon_h):
    art = templates[key]
    iw = int(round(icon_h * art.shape[1] / art.shape[0]))
    scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
    x1 = cx - iw // 2
    y1 = cy - icon_h // 2
    cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (16, 16, 18), -1)
    cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (72, 74, 78), 1)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = img[y1:y1 + icon_h, x1:x1 + iw].astype(np.float32)
    img[y1:y1 + icon_h, x1:x1 + iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))

for cw in (156, 172, 185):
    img = np.full((H, W, 3), (85, 92, 88), dtype=np.uint8)
    cx, bot = 960, 540
    bh = 38
    hdr_h = int(round(H * 0.0295))
    x1, x2 = cx - cw // 2, cx + cw // 2
    by1, ty1 = bot - bh, bot - bh - hdr_h
    cv2.rectangle(img, (x1, ty1), (x2, by1), (60, 62, 66), -1)
    cv2.rectangle(img, (x1, ty1), (x2, by1), (175, 178, 182), 2)
    cv2.putText(img, 'Strongbox', (x1 + 12, by1 - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (235, 235, 235), 2, cv2.LINE_AA)
    cv2.rectangle(img, (x1, by1), (x2, bot), (12, 12, 14), -1)
    cv2.putText(img, 'Guarded', (x1 + 18, bot - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.50, (215, 215, 215), 1, cv2.LINE_AA)
    icon_h = int(round(H * 0.0355))
    step = int(round(icon_h * 1.26))
    tray_y = bot + int(round(icon_h * 0.72))
    currs = ['alteration', 'augmentation', 'regal', 'scouring', 'vaal']
    start_x = cx - int(round((len(currs) - 1) * step / 2.0))
    for i, k in enumerate(currs):
        paste_icon(img, k, start_x + i * step, tray_y, icon_h)

    st = v.predict_and_verify_steady_card(
        img,
        {'cardCx': float(cx), 'cardBottom': float(bot), 'trayY': float(tray_y), 'iconSize': icon_h},
        roi_offset=(0, 0),
        full_frame_size=(W, H),
    )
    assert isinstance(st, dict) and st.get('status') == 'ok', (cw, st)

    cards = v.locate_mechanic_cards(img, anchor=(float(cx), float(bot - 20)), max_cards=2, exclude_hud=False)
    assert len(cards) >= 1, f'cw={cw} locate_mechanic_cards missed narrow strongbox'

    # 5 槽最左 alteration / 最右 vaal 在窄卡下均须通过几何合法性校验，且 trayRegion 必须完整包含全部 5 槽！
    cr = cards[0]['cardRegion']
    tr = cards[0]['trayRegion']
    assert abs((cr['y'] + cr['height']) - bot) <= 6, (cw, cr, bot)
    assert tr['x'] <= start_x - icon_h // 2 and (tr['x'] + tr['width']) >= (start_x + 4 * step + icon_h // 2), (cw, tr, start_x)
    for k, px in (('alteration', start_x), ('vaal', start_x + 4 * step)):
        valid, reason = mmr._validate_currency_click_target(
            {'center': {'x': px, 'y': tray_y}, 'iconSize': icon_h, 'region': {'x': px - icon_h // 2, 'y': tray_y - icon_h // 2, 'width': icon_h, 'height': icon_h}},
            cr,
            win_w=W,
            win_h=H,
            currency_key=k,
            tray_count=5,
        )
        assert valid is True, (cw, k, reason, cr, px)

    # 进一步验证最窄 156px 卡经全屏联合精验能完整检出最左 alteration 与最右 vaal（不被 trayRegion 裁切）
    if cw == 156:
        loc_near = v.locate_mechanic_card_near_cursor(img, (float(cx), float(bot - 20)))
        assert loc_near['status'] == 'unique', loc_near
        near_keys = set(loc_near['card'].get('currencyKeys') or [])
        assert {'alteration', 'augmentation', 'regal', 'scouring', 'vaal'}.issubset(near_keys), near_keys

print(json.dumps({'ok': True}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Strongbox card_lost #6 (P1-1 盲审回归): 双卡并排紧邻（gap=40~60px，宽卡+窄5槽卡）不误吸邻卡通货槽、不静默换卡、不产生重复通货键', () => {
  const out = runPy(`
import json, cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 1920, 1080
templates = {k: art for k, _n, art in v.load_currency_templates()}
icon_h = int(round(H * 0.0355))
step = int(round(icon_h * 1.26))

def paste_icon(img, key, cx, cy):
    art = templates[key]
    iw = int(round(icon_h * art.shape[1] / art.shape[0]))
    scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
    x1, y1 = cx - iw // 2, cy - icon_h // 2
    cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (16, 16, 18), -1)
    cv2.rectangle(img, (x1 - 4, y1 - 4), (x1 + iw + 4, y1 + icon_h + 4), (72, 74, 78), 1)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = img[y1:y1 + icon_h, x1:x1 + iw].astype(np.float32)
    img[y1:y1 + icon_h, x1:x1 + iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))

def draw_card(img, cx, bot, cw, bh, rarity, currs, title='Strongbox'):
    hdr_h = int(round(H * (0.0505 if rarity == 'rare' else 0.0295)))
    x1, x2 = cx - cw // 2, cx + cw // 2
    by1, ty1 = bot - bh, bot - bh - hdr_h
    if rarity == 'rare':
        hdr_fill, hdr_bdr = (36, 62, 74), (105, 200, 235)
    else:
        hdr_fill, hdr_bdr = (76, 48, 34), (195, 145, 105)
    cv2.rectangle(img, (x1, ty1), (x2, by1), hdr_fill, -1)
    cv2.rectangle(img, (x1, ty1), (x2, by1), hdr_bdr, 2)
    cv2.putText(img, title, (x1 + 16, by1 - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (235, 235, 235), 2, cv2.LINE_AA)
    cv2.rectangle(img, (x1, by1), (x2, bot), (12, 12, 14), -1)
    for row_y in range(by1 + 22, bot - 8, 22):
        cv2.putText(img, 'Contains extra items', (x1 + 14, row_y), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (230, 165, 130), 1, cv2.LINE_AA)
    tray_y = bot + int(round(icon_h * 0.72))
    start_x = cx - int(round((len(currs) - 1) * step / 2.0))
    pts = {}
    for i, k in enumerate(currs):
        px = start_x + i * step
        paste_icon(img, k, px, tray_y)
        pts[k] = (px, tray_y)
    return {'x': x1, 'y': ty1, 'width': cw, 'height': bot - ty1}, pts

eng = v.get_ocr_engine()

# 场景 A：左卡 rare(440px, cx=520) + 右卡 magic(170px, 5槽, cx=885)，边缘间距 gap=60px，光标指左卡 (520, 500)
# 绝不可因误吸右卡最左 alteration 触发 conflicting_rarity_currencies 而拒认左卡静默跳去选右卡！
img_a = np.full((H, W, 3), (48, 52, 50), dtype=np.uint8)
cr_a_left, pts_a_left = draw_card(img_a, 520, 560, 440, 110, 'rare', ['chaos', 'scouring', 'vaal'])
cr_a_right, pts_a_right = draw_card(img_a, 885, 560, 170, 56, 'magic', ['alteration', 'augmentation', 'regal', 'scouring', 'vaal'])
loc_a = v.locate_mechanic_card_near_cursor(img_a, (520.0, 500.0), engine=eng)
assert loc_a['status'] == 'unique', loc_a
picked_a = loc_a['card']
picked_a_cx = picked_a['cardRegion']['x'] + picked_a['cardRegion']['width'] / 2.0
assert abs(picked_a_cx - 520.0) <= 30.0, f'Scene A switched to neighbor card! picked_cx={picked_a_cx}, keys={picked_a.get("currencyKeys")}'
assert set(picked_a.get('currencyKeys') or []) == {'chaos', 'scouring', 'vaal'}, picked_a.get('currencyKeys')

# 校验宽卡几何校验拒绝隔壁右卡的最左 alteration（距左卡右边 49px > 宽卡紧凑容差 24px）
alt_ax, alt_ay = pts_a_right['alteration']
ok_cross_a, reason_a = mmr._validate_currency_click_target(
    {'center': {'x': alt_ax, 'y': alt_ay}, 'iconSize': icon_h, 'region': {'x': alt_ax - icon_h // 2, 'y': alt_ay - icon_h // 2, 'width': icon_h, 'height': icon_h}},
    cr_a_left,
    win_w=W,
    win_h=H,
    currency_key='alteration',
    tray_count=3,
)
assert ok_cross_a is False and reason_a == 'click_outside_card_x', (ok_cross_a, reason_a)

# 场景 B：左卡 magic(170px, 5槽, cx=600) + 右卡 rare(260px, 3槽, cx=855)，边缘间距 gap=40px，光标指右卡 (855, 500)
# 绝不可误吸左卡最右 vaal 导致右卡出现重复 vaal 或错点邻卡坐标！
img_b = np.full((H, W, 3), (48, 52, 50), dtype=np.uint8)
cr_b_left, pts_b_left = draw_card(img_b, 600, 560, 170, 56, 'magic', ['alteration', 'augmentation', 'regal', 'scouring', 'vaal'])
cr_b_right, pts_b_right = draw_card(img_b, 855, 560, 260, 110, 'rare', ['chaos', 'scouring', 'vaal'])
loc_b = v.locate_mechanic_card_near_cursor(img_b, (855.0, 500.0), engine=eng)
assert loc_b['status'] == 'unique', loc_b
picked_b = loc_b['card']
picked_b_cx = picked_b['cardRegion']['x'] + picked_b['cardRegion']['width'] / 2.0
assert abs(picked_b_cx - 855.0) <= 30.0, f'Scene B switched to neighbor card! picked_cx={picked_b_cx}'
b_keys = list(picked_b.get('currencyKeys') or [])
assert len(b_keys) == 3 and set(b_keys) == {'chaos', 'scouring', 'vaal'}, [(c['key'], c['center']['x']) for c in picked_b.get('currencies') or []]
vaal_b = next(c for c in picked_b['currencies'] if c['key'] == 'vaal')
assert abs(vaal_b['center']['x'] - pts_b_right['vaal'][0]) <= 6, (vaal_b, pts_b_right['vaal'])

print(json.dumps({'ok': True}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Strongbox card_lost #7 (P1-2 盲审回归): 2~4 行保险箱/亮透底庄园卡正文中央叠加局部地面/技能光斑不被腰斩或整卡丢失', () => {
  const out = runPy(`
import json, cv2, numpy as np
import map_mechanic_vision as v

W, H = 1920, 1080

def build_card_with_glow(cw, n_lines, body_fill, glow_w, glow_h, glow_val):
    img = np.full((H, W, 3), (78, 86, 82), dtype=np.uint8)
    cx, bot = 960, 580
    hdr_h = int(round(H * 0.0505))
    bh = n_lines * 24 + 18
    x1, x2 = cx - cw // 2, cx + cw // 2
    by1, ty1 = bot - bh, bot - bh - hdr_h
    cv2.rectangle(img, (x1, ty1), (x2, by1), (36, 62, 74), -1)
    cv2.rectangle(img, (x1, ty1), (x2, by1), (110, 200, 235), 2)
    cv2.putText(img, 'Arcanist Strongbox', (x1 + 36, by1 - 14), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (140, 225, 250), 2, cv2.LINE_AA)
    cv2.rectangle(img, (x1, by1), (x2, bot), body_fill, -1)
    # 局部透底光斑置于正文中央（先画光斑再叠词缀，模拟 PoE1 半透明正文框下地面光效/神殿光柱透底）
    g_cx, g_cy = cx, by1 + bh // 2
    cv2.rectangle(img, (g_cx - glow_w // 2, g_cy - glow_h // 2), (g_cx + glow_w // 2, g_cy + glow_h // 2), (glow_val, glow_val, glow_val), -1)
    for i in range(n_lines):
        ry = by1 + 22 + i * 24
        cv2.putText(img, f'Contains {i + 2} additional Items', (x1 + 28, ry), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (235, 165, 130), 2, cv2.LINE_AA)
    return img, cx, bot, bh, hdr_h

# 1. 4 行纯黑底保险箱（360px 宽）正文中央叠加 32x24 亮度 65 局部光斑 -> 必须完整保留全部 4 行（不腰斩！）
img4, cx4, bot4, bh4, hdr4 = build_card_with_glow(360, 4, (12, 12, 14), 32, 24, 65)
cards4 = v.locate_mechanic_cards(img4, anchor=(float(cx4), float(bot4 - 40)), max_cards=2, exclude_hud=False)
assert len(cards4) >= 1, '4-line strongbox with central glow missed'
cr4 = cards4[0]['cardRegion']
assert cr4['height'] >= (bh4 + hdr4 - 20) and abs((cr4['y'] + cr4['height']) - bot4) <= 12, f'4-line card chopped by glow: {cr4}, expected_h={bh4+hdr4}, bot={bot4}'

# 2. 2 行纯黑底保险箱（360px 宽）正文中央叠加 32x24 亮度 65 局部光斑 -> 不得丢卡！
img2, cx2, bot2, bh2, hdr2 = build_card_with_glow(360, 2, (12, 12, 14), 32, 24, 65)
cards2 = v.locate_mechanic_cards(img2, anchor=(float(cx2), float(bot2 - 20)), max_cards=2, exclude_hud=False)
assert len(cards2) >= 1, '2-line strongbox with central glow lost!'
cr2 = cards2[0]['cardRegion']
assert cr2['height'] >= (bh2 + hdr2 - 18) and abs((cr2['y'] + cr2['height']) - bot2) <= 12, f'2-line card chopped by glow: {cr2}, expected_h={bh2+hdr2}, bot={bot2}'

# 3. 4 行亮透底庄园卡（380px 宽）正文中央叠加 40x30 亮度 90 局部光斑 -> 必须完整保留全部 4 行！
img_h4, cxh, both, bhh, hdrh = build_card_with_glow(380, 4, (36, 40, 38), 40, 30, 90)
cards_h4 = v.locate_mechanic_cards(img_h4, anchor=(float(cxh), float(both - 40)), max_cards=2, exclude_hud=False)
assert len(cards_h4) >= 1, '4-line bright harvest card with central glow missed'
cr_h4 = cards_h4[0]['cardRegion']
assert cr_h4['height'] >= (bhh + hdrh - 20) and abs((cr_h4['y'] + cr_h4['height']) - both) <= 12, f'4-line harvest card chopped by glow: {cr_h4}, expected_h={bhh+hdrh}, bot={both}'

print(json.dumps({'ok': True}))
`)
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})
