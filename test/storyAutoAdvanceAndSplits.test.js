import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { createServer as createViteServer } from 'vite'
import {
  STORY_AREA_CATALOG,
  STORY_AREA_BY_ID,
  formatStoryAreaLabel,
  getStoryAreaAct,
  getStoryAreaById,
  getStoryAreaSelectGroups,
  inferActNumberFromChapter,
  inferStoryStepAreaId,
  isKnownStoryAreaId,
  isStoryTownArea,
  normalizeStoryAreaId,
  resolveStepAreaId
} from '../shared/storyAreaCatalog.js'
import {
  createDefaultStoryData,
  createStoryPreset,
  normalizeStoryData
} from '../src/utils/storyGuide.js'
import {
  createPresetSectionData,
  planPresetImport
} from '../src/domains/settings/configTransfer/presets.js'
import {
  createClientAreaEventCursor,
  findNextStoryStepForArea
} from '../src/utils/storyAutoAdvance.js'
import {
  STORY_TIMER_PAUSE_REASON,
  STORY_TIMER_STATUS,
  applyStoryTimerAreaEvent,
  createEmptyStoryTimerState,
  formatCompactSplitDuration,
  getCurrentActElapsedMs,
  normalizeStoryTimerHistory,
  normalizeStoryTimerState,
  shouldAutoStartStoryTimer
} from '../src/utils/storyTimer.js'
import {
  STORY_STEP_TOKEN_TYPES,
  tokenizeStoryStep
} from '../src/utils/storyStepTokens.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  const writes = []
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      writes.push([key, String(value)])
      map.set(key, String(value))
    },
    removeItem: key => { map.delete(key) },
    clear: () => { map.clear() },
    get length() { return map.size },
    key: index => [...map.keys()][index] ?? null,
    writes
  }
}

async function withViteServer(t) {
  const server = await createViteServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())
  return server
}

function withStorage(t, initial = {}) {
  const storage = createMemoryStorage(initial)
  const prev = globalThis.localStorage
  globalThis.localStorage = storage
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })
  return storage
}

test('storyAreaCatalog 完整收录十章及卡鲁海滩区域并按章节消歧同名地图与双译名别名', () => {
  assert.equal(STORY_AREA_CATALOG.length, 155)
  assert.equal(isKnownStoryAreaId('1_1_1'), true)
  assert.equal(isKnownStoryAreaId('2_8_7_1_'), true)
  assert.equal(isKnownStoryAreaId('2_10_5'), true)
  assert.equal(isKnownStoryAreaId('2_10_6'), true)
  assert.equal(isKnownStoryAreaId('2_11_endgame_town'), true)
  assert.equal(isKnownStoryAreaId('MapWorldsBeach'), false)
  assert.equal(normalizeStoryAreaId('1 1 1'), '1_1_1')

  // 官方简中译名纠偏核实：1_1_1/2_6_1=绝望岩滩，1_1_2/2_6_2=暮光海滩
  assert.equal(getStoryAreaById('1_1_1').name, '绝望岩滩')
  assert.equal(getStoryAreaById('1_1_2').name, '暮光海滩')
  assert.equal(getStoryAreaById('2_6_1').name, '绝望岩滩')
  assert.equal(getStoryAreaById('2_6_2').name, '暮光海滩')
  assert.equal(getStoryAreaById('1_1_4_1').name, '海潮地穴')
  assert.equal(getStoryAreaById('1_1_4_0').name, '水声之渊')
  assert.equal(formatStoryAreaLabel('1_1_1'), '第一章 · 绝望岩滩')
  assert.equal(formatStoryAreaLabel('2_11_endgame_town'), '终章 · 卡鲁海滩')
  assert.equal(isStoryTownArea('1_1_town'), true)
  assert.equal(isStoryTownArea('2_10_town'), true)
  assert.equal(isStoryTownArea('1_1_1'), false)

  // 同名主城/地图按所属章节消歧（第一部分 1_* vs 第二部分 2_*）
  assert.equal(inferStoryStepAreaId('绝望岩滩：清光怪物', { act: 1 }), '1_1_1')
  assert.equal(inferStoryStepAreaId('绝望岩滩：清光怪物', { act: 6 }), '2_6_1')
  assert.equal(inferStoryStepAreaId('暮光海滩：直跑开传送点', { act: 1 }), '1_1_2')
  assert.equal(inferStoryStepAreaId('暮光海滩：直跑开传送点', { act: 6 }), '2_6_2')
  assert.equal(inferStoryStepAreaId('狮眼守望：交任务买宝石', { act: 1 }), '1_1_town')
  assert.equal(inferStoryStepAreaId('狮眼守望：交任务买宝石', { act: 6 }), '2_6_town')
  assert.equal(inferStoryStepAreaId('罪孽之殿 1 层：开传送点', { act: 2 }), '1_2_6_1')
  assert.equal(inferStoryStepAreaId('罪孽之殿 1 层：开传送点', { act: 7 }), '2_7_5_1')
  assert.equal(inferStoryStepAreaId('寂静陵墓：做试炼', { act: 2 }), '1_2_5_1')
  assert.equal(inferStoryStepAreaId('寂静陵墓：做试炼', { act: 7 }), '2_7_4')
  assert.equal(inferStoryStepAreaId('控制区：拿米亚斯表', { act: 5 }), '1_5_2')
  assert.equal(inferStoryStepAreaId('控制区：击杀薇伦塔', { act: 10 }), '2_10_7')
  assert.equal(inferStoryStepAreaId('广场遗迹：开传送点', { act: 5 }), '1_5_3b')
  assert.equal(inferStoryStepAreaId('广场遗迹：开传送点', { act: 10 }), '2_10_2')

  // 国服 / 编年史 / Steam 汉化 / 英文别名兼容
  assert.equal(inferStoryStepAreaId('The Twilight Strand: kill Hillock', { act: 1 }), '1_1_1')
  assert.equal(inferStoryStepAreaId('The Coast: run to Mud Flats', { act: 1 }), '1_1_2')
  assert.equal(inferStoryStepAreaId('监守高塔：与拉妮对话', { act: 5 }), '1_5_town')
  assert.equal(inferStoryStepAreaId('狱卒之塔：与拉妮对话', { act: 5 }), '1_5_town')
  assert.equal(inferStoryStepAreaId("Overseer's Tower: talk to Lani", { act: 5 }), '1_5_town')
  assert.equal(inferStoryStepAreaId('镇压地带：找米亚斯表', { act: 5 }), '1_5_2')
  assert.equal(inferStoryStepAreaId('The Control Blocks: kill Vilenta', { act: 10 }), '2_10_7')
  assert.equal(inferStoryStepAreaId('谷物之门：看尸体指路', { act: 8 }), '2_8_9')
  assert.equal(inferStoryStepAreaId('稻穗之门：看尸体指路', { act: 8 }), '2_8_9')
  assert.equal(inferStoryStepAreaId('The Grain Gate: kill Gemling Legion', { act: 8 }), '2_8_9')
  assert.equal(inferStoryStepAreaId('大浴场：做无情试炼', { act: 8 }), '2_8_5')
  assert.equal(inferStoryStepAreaId('血色水渠：刷到 60 级', { act: 9 }), '2_9_1')
  assert.equal(inferStoryStepAreaId('[切回第一章] 找毕斯特交任务', { act: 2 }), '1_1_town')

  // 显式 areaId 优先于文案推断，非法 areaId 回退到文案推断
  assert.equal(resolveStepAreaId({ text: '绝望岩滩', areaId: '1_1_3' }, { act: 1 }), '1_1_3')
  assert.equal(resolveStepAreaId({ text: '绝望岩滩', areaId: 'invalid_zone' }, { act: 1 }), '1_1_1')

  // 选择器分组不暴露底层 areaId 字符串在 label 中
  const groups = getStoryAreaSelectGroups()
  assert.equal(groups.length, 11)
  for (const group of groups) {
    for (const option of group.options) {
      assert.equal(isKnownStoryAreaId(option.value), true)
      assert.doesNotMatch(option.label, /^[12]_\d+_/)
    }
  }
  assert.equal(inferActNumberFromChapter('第五章 · 狱卒之塔', 0), 5)
  assert.equal(inferActNumberFromChapter('Act 8 Custom', 0), 8)
  assert.equal(inferActNumberFromChapter('自定义章节', 3), 4)
})

test('内置十章预设全部 areaId 合法有效，且复制、规范化与导入导出完整保留 areaId', () => {
  const data = createDefaultStoryData()
  const preset = data.storyPresets[0]

  // 验证第一章与第六章绝望岩滩/暮光海滩纠偏
  assert.equal(preset.chapters[0].steps[0].areaId, '1_1_1')
  assert.match(preset.chapters[0].steps[0].text, /^绝望岩滩：/)
  assert.equal(preset.chapters[0].steps[1].areaId, '1_1_2')
  assert.match(preset.chapters[0].steps[1].text, /^暮光海滩：/)
  assert.equal(preset.chapters[5].steps[0].areaId, '2_6_town')
  assert.match(preset.chapters[5].steps[0].text, /绝望岩滩/)
  assert.equal(preset.chapters[5].steps[1].areaId, '2_6_2')
  assert.match(preset.chapters[5].steps[1].text, /^暮光海滩：/)
  assert.equal(preset.chapters[9].steps[7].areaId, '2_10_5')
  assert.equal(preset.chapters[9].steps[8].areaId, '2_10_6')

  let boundCount = 0
  for (const chapter of preset.chapters) {
    for (const step of chapter.steps) {
      if (step.areaId) {
        boundCount += 1
        assert.ok(STORY_AREA_BY_ID[step.areaId], `内置步骤引用了不存在的 areaId: ${step.areaId}`)
      }
      // 底层 areaId 不得泄露到步骤文案
      assert.doesNotMatch(step.text, /\b[12]_(?:[1-9]|10)_[a-z0-9_]+\b/i)
    }
  }
  assert.ok(boundCount >= 100, `内置步骤应大部分绑定 areaId，实际仅 ${boundCount}`)

  // 复制预设保留 areaId
  const copied = createStoryPreset('十章副本', preset)
  assert.equal(copied.chapters[0].steps[0].areaId, '1_1_1')
  assert.equal(copied.chapters[9].steps[8].areaId, '2_10_6')

  // 规范化过滤非法 areaId、保留合法 areaId
  const normalized = normalizeStoryData({
    version: 2,
    storyPresets: [{
      id: 'default',
      name: '测试',
      chapters: [{
        id: 'c1',
        name: '第一章',
        steps: [
          { id: 's1', text: '合法区域', areaId: '1_1_2' },
          { id: 's2', text: '非法区域', areaId: 'not_a_real_zone' }
        ]
      }]
    }],
    skillPresets: [{ id: 'default', name: '默认技能', chapterSkills: [] }]
  })
  assert.equal(normalized.storyPresets[0].chapters[0].steps[0].areaId, '1_1_2')
  assert.equal('areaId' in normalized.storyPresets[0].chapters[0].steps[1], false)

  // 配置导入导出 (configTransfer) 完整保留 areaId
  const exported = createPresetSectionData('preset.story', [preset])
  const plan = planPresetImport('preset.story', exported, [])
  assert.equal(plan.imported.length, 1)
  assert.equal(plan.imported[0].chapters[0].steps[0].areaId, '1_1_1')
  assert.equal(plan.imported[0].chapters[9].steps[8].areaId, '2_10_6')
})

test('自动跳步状态机支持顺向有界窗口推进、防回城卖装乱跳、防倒退与历史事件去重', () => {
  const preset = createDefaultStoryData().storyPresets[0]
  const chapters = preset.chapters

  // 1. 顺向单步推进：1_1_1 -> 1_1_2
  const m1 = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[0].steps[0].id,
    areaId: '1_1_2'
  })
  assert.equal(m1?.entry.step.id, chapters[0].steps[1].id)
  assert.equal(m1?.distance, 1)

  // 2. 跳过支线（如跳过海潮孤岛 1_1_2a 直接进炙热盐沼 1_1_3）仍在窗口内顺向推进
  const m2 = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[0].steps[1].id,
    areaId: '1_1_3'
  })
  assert.equal(m2?.entry.step.id, chapters[0].steps[3].id)
  assert.equal(m2?.distance, 2)

  // 3. 严禁倒退：已在炙热盐沼 (step 4)，重新进暮光海滩 (1_1_2) 不倒退
  const backward = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[0].steps[3].id,
    areaId: '1_1_2'
  })
  assert.equal(backward, null)

  // 4. 严禁跨大半章乱跳：在第一章第 1 步，进魅影船墓 (step 11, distance=10 > 6) 不乱跳
  const tooFar = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[0].steps[0].id,
    areaId: '1_1_9'
  })
  assert.equal(tooFar, null)

  // 5. 普通中途回城卖装不乱跳：在暮光海滩 (step 2) 回 1_1_town，而下一个 1_1_town 回城交任务在 step 6 (distance=4 > 2)
  const midTownTrip = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[0].steps[1].id,
    areaId: '1_1_town'
  })
  assert.equal(midTownTrip, null)

  // 6. 紧邻回城交任务步骤正常推进：在海潮地穴 (step 5) 打完深渊巨蟹回 1_1_town，step 6 就是 1_1_town (distance=1 <= 2)
  const turnInTown = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[0].steps[4].id,
    areaId: '1_1_town'
  })
  assert.equal(turnInTown?.entry.step.id, chapters[0].steps[5].id)

  // 7. 第十章打完奇塔弗回奥瑞亚港 (step 9 饲槽 -> step 10 奇塔弗无 areaId -> step 11 2_10_town, distance=2 <= 2)
  const act10FinishTown = findNextStoryStepForArea({
    chapters,
    currentStepId: chapters[9].steps[8].id,
    areaId: '2_10_town'
  })
  assert.equal(act10FinishTown?.entry.step.id, chapters[9].steps[10].id)

  // 8. 自定义无显式 areaId 步骤依赖文案地名自动匹配
  const customChapters = [
    {
      id: 'custom-act5',
      name: '第五章',
      steps: [
        { id: 'cs1', text: '奴隶围栏：开传送点杀克洛' },
        { id: 'cs2', text: '镇压地带：拿米亚斯表杀卡斯提克斯' },
        { id: 'cs3', text: '奥瑞亚广场：开传送点' }
      ]
    }
  ]
  const customMatch = findNextStoryStepForArea({
    chapters: customChapters,
    currentStepId: 'cs1',
    areaId: '1_5_2'
  })
  assert.equal(customMatch?.entry.step.id, 'cs2')

  // 9. 事件游标：初始化快照旧 sequence 与 recovered 事件均不误触发
  const cursor = createClientAreaEventCursor()
  assert.deepEqual(cursor.consume({
    state: 'started',
    events: [
      { sequence: 10, type: 'area-entered', areaId: '1_1_2' },
      { sequence: 11, type: 'area-entered', areaId: '1_1_3' }
    ]
  }), [])
  assert.equal(cursor.lastSequence, 11)
  assert.deepEqual(cursor.consume({
    state: 'started',
    events: [
      { sequence: 11, type: 'area-entered', areaId: '1_1_3' },
      { sequence: 12, type: 'area-entered', areaId: '1_1_4_1', recovered: true },
      { sequence: 13, type: 'game-state', state: 'in-game' },
      { sequence: 14, type: 'area-entered', areaId: '1_1_5' }
    ]
  }).map(e => [e.sequence, e.areaId]), [[14, '1_1_5']])
})

test('剧情计时自动开表严格防大号误触，十章分段幂等记录并在十章完赛自动停表', () => {
  const idle = createEmptyStoryTimerState()

  // 仅 idle + 开启浮窗 + 开启自动计时 + 进 1_1_1 (Lv<=3) 触发
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '1_1_1', areaLevel: 1
  }), true)
  // 大号进第六章狮眼守望 / 第六章绝望岩滩 / 第九章血色水渠均不误开表
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '2_6_town', areaLevel: 50
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '2_6_1', areaLevel: 45
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '2_9_1', areaLevel: 61
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '1_1_1', areaLevel: 68
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: false, autoStartEnabled: true, state: idle, areaId: '1_1_1', areaLevel: 1
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: false, state: idle, areaId: '1_1_1', areaLevel: 1
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: { ...idle, elapsedMs: 5000 }, areaId: '1_1_1', areaLevel: 1
  }), false)

  // 十章分段全流程推进
  let state = {
    ...idle,
    status: STORY_TIMER_STATUS.running,
    runningSince: 1000,
    currentAct: 1,
    maxActReached: 1
  }

  // 进入第二章南部森林（10分钟 = 600_000ms）-> 记录第一章分段
  let res = applyStoryTimerAreaEvent(state, { areaId: '1_2_1', now: 1000 + 600_000 })
  assert.equal(res.changed, true)
  assert.deepEqual(res.splitRecorded, { act: 1, cumulativeMs: 600_000, splitMs: 600_000 })
  state = res.state
  assert.equal(state.currentAct, 2)
  assert.equal(getCurrentActElapsedMs(state, 1000 + 750_000), 150_000)
  assert.equal(formatCompactSplitDuration(150_000), '02:30')
  assert.equal(formatCompactSplitDuration(3_750_000), '1:02:30')

  // 第二章期间回第一章狮眼守望买宝石：不覆盖第一章分段，不倒退章号
  res = applyStoryTimerAreaEvent(state, { areaId: '1_1_town', now: 1000 + 700_000 })
  assert.equal(res.changed, false)
  assert.equal(state.splits[0].cumulativeMs, 600_000)
  assert.equal(state.currentAct, 2)

  // 依次推进第 3~10 章
  const actEntries = [
    ['1_3_1', 1_300_000, 2, 700_000],
    ['1_4_1', 2_100_000, 3, 800_000],
    ['1_5_1', 2_800_000, 4, 700_000],
    ['2_6_town', 3_600_000, 5, 800_000],
    ['2_7_town', 4_500_000, 6, 900_000],
    ['2_8_1', 5_400_000, 7, 900_000],
    ['2_9_1', 6_300_000, 8, 900_000],
    ['2_10_town', 7_100_000, 9, 800_000]
  ]
  for (const [areaId, elapsed, expectedAct, expectedSplit] of actEntries) {
    res = applyStoryTimerAreaEvent(state, { areaId, now: 1000 + elapsed })
    assert.equal(res.changed, true)
    assert.equal(res.completedRun, false)
    assert.deepEqual(res.splitRecorded, { act: expectedAct, cumulativeMs: elapsed, splitMs: expectedSplit })
    state = res.state
  }

  // 尚未经过运河/食槽时回奥瑞亚港不触发完赛
  res = applyStoryTimerAreaEvent(state, { areaId: '2_10_town', now: 1000 + 7_300_000 })
  assert.equal(res.completedRun, false)

  // 进入饲槽 (2_10_6) 标记已进入十章终局
  res = applyStoryTimerAreaEvent(state, { areaId: '2_10_6', now: 1000 + 7_800_000 })
  assert.equal(res.changed, true)
  assert.equal(res.completedRun, false)
  state = res.state
  assert.equal(state.visitedAct10Finale, true)

  // 击败奇塔弗回奥瑞亚港 (2_10_town) -> 自动完赛并记录第十章分段
  res = applyStoryTimerAreaEvent(state, { areaId: '2_10_town', now: 1000 + 8_000_000 })
  assert.equal(res.completedRun, true)
  assert.deepEqual(res.splitRecorded, { act: 10, cumulativeMs: 8_000_000, splitMs: 900_000 })
  assert.equal(res.state.splits.length, 10)

  // 老历史记录无 splits 字段时优雅兼容为空数组
  const legacyHistory = normalizeStoryTimerHistory([
    { id: 'old-1', presetId: 'default', presetName: '旧记录', completedAt: 1000, durationMs: 60000 }
  ])
  assert.deepEqual(legacyHistory[0].splits, [])
  const restored = normalizeStoryTimerState({
    version: 1,
    status: STORY_TIMER_STATUS.paused,
    pauseReason: STORY_TIMER_PAUSE_REASON.completed,
    elapsedMs: 8_000_000,
    currentAct: 10,
    maxActReached: 10,
    visitedAct10Finale: true,
    completedArchived: true,
    splits: res.state.splits,
    history: legacyHistory
  })
  assert.equal(restored.splits.length, 10)
  assert.equal(restored.completedArchived, true)
})

test('storyStepTokens 无损分词覆盖全部语义标签类别且杜绝 XSS', () => {
  const sample = '[重要] 沉寂海崖：开 [开传送点] 并做 [普通试炼 1/6]，交任务 [+1天赋 +2后悔]，[回城/重登] 后注意 [全抗-30%]（地形：看石堆旁小石块指路）｜方向：沿主路走'
  const tokens = tokenizeStoryStep(sample)
  assert.equal(tokens.map(t => t.text).join(''), sample)

  const byType = type => tokens.filter(t => t.type === type).map(t => t.label)
  assert.deepEqual(byType(STORY_STEP_TOKEN_TYPES.warning), ['重要', '全抗-30%'])
  assert.deepEqual(byType(STORY_STEP_TOKEN_TYPES.waypoint), ['开传送点'])
  assert.deepEqual(byType(STORY_STEP_TOKEN_TYPES.trial), ['普通试炼 1/6'])
  assert.deepEqual(byType(STORY_STEP_TOKEN_TYPES.passive), ['+1天赋 +2后悔'])
  assert.deepEqual(byType(STORY_STEP_TOKEN_TYPES.action), ['回城/重登'])
  assert.equal(byType(STORY_STEP_TOKEN_TYPES.hint).length, 2)

  // 普通纯文本与未知方括号退化为纯文本
  const plain = '普通步骤 [自定义备注] 没有任何特殊标签'
  const plainTokens = tokenizeStoryStep(plain)
  assert.deepEqual(plainTokens, [{ type: 'text', text: plain, label: plain }])

  // 特殊 HTML 注入字符原样保留为纯文本 token，不生成 HTML
  const xss = '<img src=x onerror=alert(1)> [+1天赋] <script>alert(2)</script>'
  const xssTokens = tokenizeStoryStep(xss)
  assert.equal(xssTokens.map(t => t.text).join(''), xss)
  assert.equal(xssTokens[0].type, 'text')
  assert.equal(xssTokens[1].type, 'passive')
  assert.equal(xssTokens[2].type, 'text')

  // 内置十章全部步骤均可稳定无损分词
  const preset = createDefaultStoryData().storyPresets[0]
  for (const chapter of preset.chapters) {
    for (const step of chapter.steps) {
      const stepTokens = tokenizeStoryStep(step.text)
      assert.equal(stepTokens.map(t => t.text).join(''), step.text)
      assert.ok(stepTokens.length >= 1)
    }
  }
})

test('Pinia 集成：storyStore 与 storyTimerStore 联动消费 Client.txt 事件并支持手动覆盖与防重存档', async (t) => {
  const storage = withStorage(t)
  const server = await withViteServer(t)
  const [
    { electronApi },
    { useSettingsStore },
    { useStoryTimerStore },
    { useStoryStore }
  ] = await Promise.all([
    server.ssrLoadModule('/src/api/electron.js'),
    server.ssrLoadModule('/src/domains/settings/settingsStore.js'),
    server.ssrLoadModule('/src/stores/storyTimer.js'),
    server.ssrLoadModule('/src/stores/story.js')
  ])

  let snapshotListener = null
  const origClientApi = { ...electronApi.clientEvents }
  electronApi.clientEvents.getStatus = async () => ({
    success: true,
    data: {
      enabled: true,
      logPath: 'C:/PoE/logs/Client.txt',
      state: 'started',
      error: '',
      events: [
        { sequence: 5, type: 'area-entered', areaId: '1_1_2', areaLevel: 2 }
      ]
    }
  })
  electronApi.clientEvents.onSnapshot = cb => {
    snapshotListener = cb
    return () => { if (snapshotListener === cb) snapshotListener = null }
  }
  t.after(() => Object.assign(electronApi.clientEvents, origClientApi))

  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.storyTimerOverlayEnabled = true
  settings.storyTimerPauseInBackground = false
  settings.storyAutoAdvanceEnabled = true
  settings.storyTimerAutoStartEnabled = true

  const timer = useStoryTimerStore()
  const story = useStoryStore()
  t.after(() => timer.dispose())

  const disposeListen = story.listenClientEvents()
  await story.refreshClientEventsStatus()

  // 历史事件 (seq 5) 不应触发跳步
  assert.equal(story.currentStepId, story.chapters[0].steps[0].id)
  assert.equal(timer.status, STORY_TIMER_STATUS.idle)

  // 新进第一章海滩 (seq 6, 1_1_1, Lv1) -> 自动开表
  snapshotListener({
    enabled: true,
    logPath: 'C:/PoE/logs/Client.txt',
    state: 'started',
    events: [
      { sequence: 5, type: 'area-entered', areaId: '1_1_2', areaLevel: 2 },
      { sequence: 6, type: 'area-entered', areaId: '1_1_1', areaLevel: 1 }
    ]
  })
  assert.equal(timer.status, STORY_TIMER_STATUS.running)
  assert.equal(timer.currentAct, 1)

  // 进入暮光海滩 (seq 7, 1_1_2) -> 自动跳至第 2 步
  snapshotListener({
    enabled: true,
    logPath: 'C:/PoE/logs/Client.txt',
    state: 'started',
    events: [
      { sequence: 7, type: 'area-entered', areaId: '1_1_2', areaLevel: 2 }
    ]
  })
  assert.equal(story.currentStepId, story.chapters[0].steps[1].id)

  // 手动下一步覆盖后仍能继续顺向自动跳步
  story.next()
  assert.equal(story.currentStepId, story.chapters[0].steps[2].id)
  story.applyAreaEnteredEvent({ areaId: '1_1_3', areaLevel: 4, now: Date.now() + 1000 })
  assert.equal(story.currentStepId, story.chapters[0].steps[3].id)

  // 进入第二章南部森林 -> 记录第一章分段
  const baseNow = Date.now() + 120_000
  story.applyAreaEnteredEvent({ areaId: '1_2_1', areaLevel: 13, now: baseNow })
  assert.equal(timer.currentAct, 2)
  assert.equal(timer.splits.length, 1)
  assert.equal(timer.splits[0].act, 1)

  // 模拟推进至第十章并经过饲槽回奥瑞亚港完赛自动存档
  story.applyAreaEnteredEvent({ areaId: '2_10_6', areaLevel: 67, now: baseNow + 60_000 })
  story.applyAreaEnteredEvent({ areaId: '2_10_town', areaLevel: 69, now: baseNow + 120_000 })
  assert.equal(timer.status, STORY_TIMER_STATUS.paused)
  assert.equal(timer.pauseReason, STORY_TIMER_PAUSE_REASON.completed)
  assert.equal(timer.history.length, 1)
  assert.ok(timer.history[0].splits.some(s => s.act === 10))

  // 完赛后再点重置：归零但不产生重复历史条目
  timer.reset()
  assert.equal(timer.status, STORY_TIMER_STATUS.idle)
  assert.equal(timer.history.length, 1)
  assert.equal(timer.splits.length, 0)

  disposeListen()
  assert.equal(snapshotListener, null)
  assert.ok(storage.writes.length > 0)
})

test('界面与运行时源码约束：浮窗零 v-html、零穿透干扰、编辑页含触发区域选择器与历史分段展开', () => {
  const overlaySrc = readFileSync(new URL('../src/domains/story/StoryOverlayView.vue', import.meta.url), 'utf8')
  const viewSrc = readFileSync(new URL('../src/domains/story/StoryView.vue', import.meta.url), 'utf8')
  const runtimeSrc = readFileSync(new URL('../src/features/installFeatureRuntime.js', import.meta.url), 'utf8')
  const settingsSrc = readFileSync(new URL('../src/domains/settings/settingsStore.js', import.meta.url), 'utf8')

  assert.doesNotMatch(overlaySrc, /v-html/)
  assert.doesNotMatch(overlaySrc, /setIgnoreMouseEvents/)
  assert.match(overlaySrc, /tokenizeStoryStep/)
  assert.match(overlaySrc, /class="timer-act"/)
  assert.match(overlaySrc, /step-token-passive/)
  assert.match(overlaySrc, /step-token-trial/)
  assert.match(overlaySrc, /step-token-waypoint/)
  assert.match(overlaySrc, /step-token-action/)
  assert.match(overlaySrc, /step-token-warning/)
  assert.match(overlaySrc, /step-token-hint/)

  assert.match(viewSrc, /class="step-area-select"/)
  assert.match(viewSrc, /settings\.storyAutoAdvanceEnabled/)
  assert.match(viewSrc, /settings\.storyTimerAutoStartEnabled/)
  assert.match(viewSrc, /type="expand"/)
  assert.match(viewSrc, /history-splits-grid/)
  assert.match(viewSrc, /无分段记录/)

  assert.match(runtimeSrc, /storyStore\.listenClientEvents\(\)/)
  assert.match(settingsSrc, /storyAutoAdvanceEnabled/)
  assert.match(settingsSrc, /storyTimerAutoStartEnabled/)
})
