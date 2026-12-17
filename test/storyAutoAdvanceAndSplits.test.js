import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { createServer as createViteServer } from 'vite'
import {
  STORY_AREA_CATALOG,
  STORY_AREA_BY_ID,
  formatStoryAreaLabel,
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
  BUILTIN_STORY_STANDARD_ID,
  STORY_BUILTIN_SEED_VERSION
} from '../src/domains/story/storyDefaultPresets.js'
import {
  STORY_STORAGE_KEY,
  buildStoryFlow,
  createDefaultStoryData,
  createStoryPreset,
  normalizeStoryData,
  readStoryData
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
  STORY_TIMER_STORAGE_KEY,
  applyStoryTimerAreaEvent,
  createEmptyStoryTimerState,
  formatCompactSplitDuration,
  getCurrentActElapsedMs,
  normalizeStoryTimerHistory,
  normalizeStoryTimerState,
  restoreStoryTimerState,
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

test('storyAreaCatalog 完整收录十章及卡鲁海滩区域，按章节消歧并支持中英文别名与国际服标签', () => {
  assert.equal(STORY_AREA_CATALOG.length, 155)
  assert.equal(isKnownStoryAreaId('1_1_1'), true)
  assert.equal(isKnownStoryAreaId('2_8_7_1_'), true)
  assert.equal(isKnownStoryAreaId('2_10_5'), true)
  assert.equal(isKnownStoryAreaId('2_10_6'), true)
  assert.equal(isKnownStoryAreaId('2_11_endgame_town'), true)
  assert.equal(isKnownStoryAreaId('MapWorldsBeach'), false)
  assert.equal(normalizeStoryAreaId('1 1 1'), '1_1_1')

  // 官方简中译名纠偏核实
  assert.equal(getStoryAreaById('1_1_1').name, '绝望岩滩')
  assert.equal(getStoryAreaById('1_1_2').name, '暮光海滩')
  assert.equal(getStoryAreaById('2_6_1').name, '绝望岩滩')
  assert.equal(getStoryAreaById('2_6_2').name, '暮光海滩')
  assert.equal(getStoryAreaById('1_1_4_1').name, '海潮地穴')
  assert.equal(getStoryAreaById('1_1_4_0').name, '水声之渊')
  assert.equal(formatStoryAreaLabel('1_1_1'), '第一章 · 绝望岩滩')
  assert.equal(formatStoryAreaLabel('1_1_1', { serverId: 'international' }), 'Act 1 · 绝望岩滩 / The Twilight Strand')
  assert.equal(formatStoryAreaLabel('2_11_endgame_town'), '终章 · 卡鲁海滩')
  assert.equal(formatStoryAreaLabel('2_11_endgame_town', { serverId: 'international' }), 'Epilogue · 卡鲁海滩 / Karui Shores')
  assert.equal(isStoryTownArea('1_1_town'), true)
  assert.equal(isStoryTownArea('2_10_town'), true)
  assert.equal(isStoryTownArea('1_1_1'), false)

  // 同名主城/地图按所属章节消歧
  assert.equal(inferStoryStepAreaId('绝望岩滩：清光怪物', { act: 1 }), '1_1_1')
  assert.equal(inferStoryStepAreaId('绝望岩滩：清光怪物', { act: 6 }), '2_6_1')
  assert.equal(inferStoryStepAreaId('暮光海滩：直跑 [开传送点]', { act: 1 }), '1_1_2')
  assert.equal(inferStoryStepAreaId('暮光海滩：直跑 [开传送点]', { act: 6 }), '2_6_2')
  assert.equal(inferStoryStepAreaId('狮眼守望：交任务买宝石', { act: 1 }), '1_1_town')
  assert.equal(inferStoryStepAreaId('狮眼守望：交任务买宝石', { act: 6 }), '2_6_town')
  assert.equal(inferStoryStepAreaId('罪孽之殿 1 层：[开传送点]', { act: 2 }), '1_2_6_1')
  assert.equal(inferStoryStepAreaId('罪孽之殿 1 层：[开传送点]', { act: 7 }), '2_7_5_1')
  assert.equal(inferStoryStepAreaId('寂静陵墓：做试炼', { act: 2 }), '1_2_5_1')
  assert.equal(inferStoryStepAreaId('寂静陵墓：做试炼', { act: 7 }), '2_7_4')
  assert.equal(inferStoryStepAreaId('控制区：拿米亚斯表', { act: 5 }), '1_5_2')
  assert.equal(inferStoryStepAreaId('控制区：击杀薇伦塔', { act: 10 }), '2_10_7')
  assert.equal(inferStoryStepAreaId('广场遗迹：[开传送点]', { act: 5 }), '1_5_3b')
  assert.equal(inferStoryStepAreaId('广场遗迹：[开传送点]', { act: 10 }), '2_10_2')

  // 国服 / 编年史 / Steam 汉化 / 英文原名、回城词与介词箭头目的地优先
  assert.equal(inferStoryStepAreaId('The Twilight Strand: kill Hillock', { act: 1 }), '1_1_1')
  assert.equal(inferStoryStepAreaId('The Coast -> The Tidal Island: kill Hailrake', { act: 1 }), '1_1_2a')
  assert.equal(inferStoryStepAreaId('Run from The Coast into The Mud Flats', { act: 1 }), '1_1_3')
  assert.equal(inferStoryStepAreaId('Enter The Control Blocks and kill Vilenta', { act: 10 }), '2_10_7')
  assert.equal(inferStoryStepAreaId('Return to town and talk to Tarkleigh', { act: 1 }), '1_1_town')
  assert.equal(inferStoryStepAreaId('[Logout] turn in quest to Lilly', { act: 6 }), '2_6_town')
  assert.equal(inferStoryStepAreaId('[Town/Logout] back to Act 1 for passive', { act: 2 }), '1_1_town')
  assert.equal(inferStoryStepAreaId('监守高塔：与拉妮对话', { act: 5 }), '1_5_town')
  assert.equal(inferStoryStepAreaId('狱卒之塔：与拉妮对话', { act: 5 }), '1_5_town')
  assert.equal(inferStoryStepAreaId("Overseer's Tower: talk to Lani", { act: 5 }), '1_5_town')
  assert.equal(inferStoryStepAreaId('镇压地带：找米亚斯表', { act: 5 }), '1_5_2')
  assert.equal(inferStoryStepAreaId('谷物之门：看尸体指路', { act: 8 }), '2_8_9')
  assert.equal(inferStoryStepAreaId('稻穗之门：看尸体指路', { act: 8 }), '2_8_9')
  assert.equal(inferStoryStepAreaId('大浴场：做无情试炼', { act: 8 }), '2_8_5')
  assert.equal(inferStoryStepAreaId('血色水渠：刷到 60 级', { act: 9 }), '2_9_1')

  // 显式 areaId 优先于文案推断，非法 areaId 回退到文案推断
  assert.equal(resolveStepAreaId({ text: '绝望岩滩', areaId: '1_1_3' }, { act: 1 }), '1_1_3')
  assert.equal(resolveStepAreaId({ text: '绝望岩滩', areaId: 'invalid_zone' }, { act: 1 }), '1_1_1')

  // 下拉分组（国服与国际服）均不暴露底层 areaId 字符串在 label 中
  for (const serverId of ['cn', 'international']) {
    const groups = getStoryAreaSelectGroups({ serverId })
    assert.equal(groups.length, 11)
    for (const group of groups) {
      for (const option of group.options) {
        assert.equal(isKnownStoryAreaId(option.value), true)
        assert.doesNotMatch(option.label, /^[12]_\d+_/)
      }
    }
  }
  assert.equal(inferActNumberFromChapter('第五章 · 狱卒之塔', 0), 5)
  assert.equal(inferActNumberFromChapter('Act 8 Custom', 0), 8)
  assert.equal(inferActNumberFromChapter('自定义章节', 3), 4)
})

test('内置十章预设消除“开 [开传送点]”重复、修正游戏事实与 areaId，并保留导入导出字段', () => {
  const data = createDefaultStoryData()
  const preset = data.storyPresets[0]
  assert.equal(STORY_BUILTIN_SEED_VERSION, 2)

  // 验证第一章/第三章/第四章/第五章/第六章/第七章/第九章/第十章关键纠偏
  assert.equal(preset.chapters[0].steps[0].areaId, '1_1_1')
  assert.match(preset.chapters[0].steps[0].text, /^绝望岩滩：/)
  assert.equal(preset.chapters[0].steps[1].areaId, '1_1_2')
  assert.match(preset.chapters[0].steps[1].text, /^暮光海滩：/)

  // 第三章月影神殿传送点在 1 层
  const act3Lunaris = preset.chapters[2].steps.find(s => s.areaId === '1_3_14_1')
  assert.ok(act3Lunaris && act3Lunaris.text.includes('1 层 [开传送点]'))
  assert.doesNotMatch(act3Lunaris.text, /2\s*层\s*(?:先\s*)?(?:开|\[开?传送点\])/)

  // 第四章 38 级核心辅助石在击败马拉凯后回城领取
  const act4HarvestIdx = preset.chapters[3].steps.findIndex(s => s.areaId === '1_4_6_3')
  const act4TownIdx = preset.chapters[3].steps.findIndex(s => s.areaId === '1_4_town')
  assert.ok(act4HarvestIdx >= 0 && act4TownIdx === act4HarvestIdx + 1)
  assert.match(preset.chapters[3].steps[act4HarvestIdx].text, /杀马拉凯/)
  assert.match(preset.chapters[3].steps[act4TownIdx].text, /38 级核心辅助/)

  // 第五章广场遗迹 (1_5_3b) -> 遗物圣所 (1_5_7) -> 教堂顶楼 (1_5_8)
  const act5Steps = preset.chapters[4].steps
  assert.equal(act5Steps[7].areaId, '1_5_3b')
  assert.equal(act5Steps[8].areaId, '1_5_7')
  assert.equal(act5Steps[9].areaId, '1_5_8')

  // 第七章绝望之巢同属 2_7_9，不绑 2_7_town
  const act7Thicket = preset.chapters[6].steps.find(s => s.text.includes('绝望之巢'))
  assert.equal(act7Thicket.areaId, '2_7_9')

  // 第九章末步显式绑定 2_9_10_2
  assert.equal(preset.chapters[8].steps.at(-1).areaId, '2_9_10_2')

  // 第十章首步绑 2_10_1，末步绑 2_11_endgame_town（卡鲁海滩）
  assert.equal(preset.chapters[9].steps[0].areaId, '2_10_1')
  assert.equal(preset.chapters[9].steps.at(-1).areaId, '2_11_endgame_town')
  assert.match(preset.chapters[9].steps.at(-1).text, /卡鲁海滩/)

  let boundCount = 0
  for (const chapter of preset.chapters) {
    for (const step of chapter.steps) {
      // 全量断言零 “开 [开传送点]” / “跑开 [开传送点]” 动词重复
      assert.doesNotMatch(step.text, /开\s*\[开传送点\]/, `步骤存在动词重复: ${step.text}`)
      // 底层 areaId 不得泄露到步骤文案
      assert.doesNotMatch(step.text, /\b[12]_(?:[1-9]|10)_[a-z0-9_]+\b/i)
      if (step.areaId) {
        boundCount += 1
        assert.ok(STORY_AREA_BY_ID[step.areaId], `内置步骤引用了不存在的 areaId: ${step.areaId}`)
      }
    }
  }
  assert.ok(boundCount >= 110)

  // 复制预设、规范化与配置导入导出完整保留 areaId
  const copied = createStoryPreset('十章副本', preset)
  assert.equal(copied.chapters[0].steps[0].areaId, '1_1_1')
  assert.equal(copied.chapters[9].steps.at(-1).areaId, '2_11_endgame_town')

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

  const exported = createPresetSectionData('preset.story', [preset])
  const plan = planPresetImport('preset.story', exported, [])
  assert.equal(plan.imported[0].chapters[0].steps[0].areaId, '1_1_1')
  assert.equal(plan.imported[0].chapters[9].steps.at(-1).areaId, '2_11_endgame_town')
})

test('内置种子版本 v1 -> v2 平滑升级未修改的默认预设，绝不覆盖用户自定义修改且不复活已删预设', async () => {
  // 从 git 历史提取真实 v1 (cdbc1331) 内置预设用于迁移回归测试
  const v1Source = execFileSync('git', ['show', 'cdbc1331:src/domains/story/storyDefaultPresets.js'], { encoding: 'utf8' })
  const tmpFile = path.join(tmpdir(), `poe_v1_story_preset_${process.pid}_${Date.now()}.mjs`)
  writeFileSync(tmpFile, v1Source, 'utf8')
  let v1Preset
  try {
    const mod = await import(`file:///${tmpFile.replace(/\\/g, '/')}`)
    v1Preset = mod.createBuiltinStoryPreset('default', '默认剧情（十章开荒）')
  } finally {
    try { unlinkSync(tmpFile) } catch {}
  }

  // 1. 未修改的 v1 默认预设 -> 平滑升级到 v2（含 areaId 与地名修正）
  const untouchedStorage = createMemoryStorage({
    [STORY_STORAGE_KEY]: JSON.stringify({
      version: 2,
      builtinSeedVersion: 1,
      storyPresets: [v1Preset],
      skillPresets: [{ id: 'default', name: '默认技能', chapterSkills: [] }]
    })
  })
  const upgraded = readStoryData(untouchedStorage)
  assert.equal(upgraded.storyPresets.length, 1)
  assert.equal(upgraded.storyPresets[0].chapters[0].steps[0].areaId, '1_1_1')
  assert.match(upgraded.storyPresets[0].chapters[0].steps[0].text, /^绝望岩滩：/)
  assert.equal(upgraded.storyPresets[0].chapters[9].steps.at(-1).areaId, '2_11_endgame_town')

  // 2. 用户改过任意 1 步的 v1 预设 -> 绝不覆盖，且不复活被删除的 builtin-story-standard
  const editedV1 = structuredClone(v1Preset)
  editedV1.chapters[0].steps[0].text = '我的定制第一章开局步骤'
  const editedStorage = createMemoryStorage({
    [STORY_STORAGE_KEY]: JSON.stringify({
      version: 2,
      builtinSeedVersion: 1,
      storyPresets: [editedV1],
      skillPresets: [{ id: 'default', name: '默认技能', chapterSkills: [] }]
    })
  })
  const keptCustom = readStoryData(editedStorage)
  assert.equal(keptCustom.storyPresets.length, 1)
  assert.equal(keptCustom.storyPresets[0].id, 'default')
  assert.equal(keptCustom.storyPresets[0].chapters[0].steps[0].text, '我的定制第一章开局步骤')
  assert.equal(keptCustom.storyPresets.some(p => p.id === BUILTIN_STORY_STANDARD_ID), false)
})

test('自动跳步严格规则：主城仅 offset=1、野外不跨分支跳步、防倒退，并模拟十章全流程零漏步跑完', () => {
  const preset = createDefaultStoryData().storyPresets[0]
  const chapters = preset.chapters
  const flow = buildStoryFlow(chapters)

  // 专项回归 1：第二章第 9 步 (1_1_town) 回 1_2_town 找丝克，绝不可跳过第 10 步湿地欧克 (1_2_12) 跳到第 11 步 (1_2_town)
  const act2Step9 = chapters[1].steps[8]
  assert.equal(act2Step9.areaId, '1_1_town')
  assert.equal(findNextStoryStepForArea({ chapters, currentStepId: act2Step9.id, areaId: '1_2_town' }), null)

  // 专项回归 2：第五章广场遗迹 (1_5_3b) 绝不可跳过遗物圣所 (1_5_7)
  const act5Step8 = chapters[4].steps[7]
  assert.equal(act5Step8.areaId, '1_5_3b')
  assert.equal(findNextStoryStepForArea({ chapters, currentStepId: act5Step8.id, areaId: '1_5_3b' }), null)
  assert.equal(findNextStoryStepForArea({ chapters, currentStepId: act5Step8.id, areaId: '1_5_8' }), null)

  // 专项回归 3：第八章日耀广场 (2_8_11) 穿过港湾大桥 (2_8_13) 去月影广场，绝不可跳过月影翼 4 步直跳天空神殿
  const act8Step7 = chapters[7].steps[6]
  assert.equal(act8Step7.areaId, '2_8_11')
  assert.equal(findNextStoryStepForArea({ chapters, currentStepId: act8Step7.id, areaId: '2_8_13' }), null)

  // 专项回归 4：严禁倒退，严禁跨未完成天赋/试炼步骤跳到 offset=2
  assert.equal(findNextStoryStepForArea({ chapters, currentStepId: chapters[0].steps[3].id, areaId: '1_1_2' }), null)
  assert.equal(findNextStoryStepForArea({ chapters, currentStepId: chapters[0].steps[1].id, areaId: '1_1_3' }), null)

  // 十章真实跑图端到端全流程模拟（含中途回城卖装、Boss 阵亡重进、枢纽图往返）
  const realisticPlaythrough = [
    // Act 1
    '1_1_town', // 杀西拉克进城领宝石
    '1_1_2', '1_1_2a', '1_1_town', // 海潮孤岛拿医药箱回城
    '1_1_2', '1_1_3', '1_1_4_1',
    '1_1_town', // 中途回城卖装（不可跳到交《黑渊危机》）
    '1_1_4_1', '1_1_4_0', '1_1_town', // 杀深渊巨蟹回城交任务
    '1_1_4_1', '1_1_5', '1_1_6', '1_1_7_1', '1_1_7_2',
    '1_1_town', '1_1_7_2', // 打布鲁特斯阵亡回城再进
    '1_1_8', '1_1_town', '1_1_8', '1_1_9', '1_1_9a', '1_1_9', '1_1_11_1', '1_1_town', '1_1_11_1', '1_1_11_2',
    // Act 2
    '1_2_1', '1_2_town', '1_2_2', '1_2_3', '1_2_6_1', '1_2_6_2', '1_2_town',
    '1_2_3', '1_2_4', '1_2_town',
    '1_2_3', '1_2_15', '1_2_5_1', '1_2_5_2', '1_2_town',
    '1_2_7', '1_2_9', '1_2_10', '1_2_9',
    '1_1_town', '1_2_town', // 切第一章交任务再回二章找丝克（不可跳过欧克）
    '1_2_7', '1_2_12', '1_2_town', // 杀欧克回城交全杀盗贼
    '1_2_12', '1_2_11', '1_2_8', '1_2_14_2', '1_2_14_3',
    // Act 3
    '1_3_1', '1_3_town', '1_3_2', '1_3_3_1', '1_3_town',
    '1_3_2', '1_3_10_1', '1_3_5', '1_3_6', '1_3_5', '1_3_7', '1_3_9', '1_3_town',
    '1_3_7', '1_3_8_1', '1_3_8_2', '1_3_town',
    '1_3_10_1', '1_3_13', '1_3_14_1', '1_3_14_2', '1_3_town',
    '1_3_13', '1_3_15', '1_3_18_1', '1_3_18_2',
    // Act 4
    '1_4_1', '1_4_town', '1_4_2', '1_4_town',
    '1_4_3_1', '1_4_3_2', '1_4_3_3', '1_4_town',
    '1_4_3_3', '1_4_5_1', '1_4_5_2', '1_4_town',
    '1_4_3_3', '1_4_4_1', '1_4_4_3', '1_4_town',
    '1_4_3_3', '1_4_6_1', '1_4_6_2', '1_4_6_3', '1_4_town', '1_4_7',
    // Act 5
    '1_5_1', '1_5_town', '1_5_2', '1_5_3', '1_5_town', '1_5_3', '1_5_4', '1_5_5',
    '1_5_4b', '1_5_3b', '1_5_7', '1_5_town', '1_5_3b', '1_5_8',
    // Act 6
    '2_6_town', '2_6_1', '2_6_town', '2_6_2', '2_6_4', '2_6_5', '2_6_6', '2_6_town',
    '2_6_6', '2_6_7_1', '2_6_7_2', '2_6_8', '2_6_town',
    '2_6_8', '2_6_9', '2_6_10', '2_6_11', '2_6_town',
    '2_6_10', '2_6_12', '2_6_13', '2_6_14', '2_6_15',
    // Act 7
    '2_7_town', '2_7_1', '2_7_2', '2_7_3', '2_7_4', '2_7_town',
    '2_7_2', '2_7_5_1', '2_7_5_map', '2_7_5_1', '2_7_5_2', '2_7_6', '2_7_7', '2_7_8', '2_7_town',
    '2_7_8', '2_7_9', '2_7_town', // 惊魂树洞中途/交任务回城
    '2_7_8', '2_7_10', '2_7_11', '2_7_town', '2_7_11', '2_7_12_1', '2_7_12_2',
    // Act 8
    '2_8_1', '2_8_town', '2_8_2_1', '2_8_2_2', '2_8_8', '2_8_9', '2_8_10', '2_8_12_1', '2_8_12_2', '2_8_town',
    '2_8_12_1', '2_8_11',
    '2_8_13', // 穿过港湾大桥去月影广场（绝不可跳步到天空神殿！）
    '2_8_6', '2_8_7_1_', '2_8_7_2', '2_8_town',
    '2_8_6', '2_8_5', '2_8_4', '2_8_town',
    '2_8_6', '2_8_13',
    // Act 9
    '2_9_1', '2_9_town', '2_9_2', '2_9_3', '2_9_town', '2_9_3', '2_9_4', '2_9_town',
    '2_9_3', '2_9_5', '2_9_6', '2_9_town',
    '2_9_5', '2_9_7', '2_9_8', '2_9_town',
    '2_9_8', '2_9_9', '2_9_town',
    '2_9_8', '2_9_10_1', '2_9_10_2',
    // Act 10
    '2_10_town', '2_10_1', '2_10_2', '2_10_9', '2_10_town',
    '2_10_2', '2_10_3', '2_10_4', '2_10_town',
    '2_10_2', '2_10_7', '2_10_town',
    '1_3_town', // 回萨恩做第三次无情升华
    '2_10_2', '2_10_5', '2_10_6',
    '2_10_town', '2_10_6', // 打奇塔弗前回城洗药水 / 阵亡重进
    '2_11_endgame_town' // 击败奇塔弗进卡鲁海滩
  ]

  let currentStepId = flow[0].step.id
  const visitedStepIds = new Set([currentStepId])
  for (const areaId of realisticPlaythrough) {
    const match = findNextStoryStepForArea({ chapters, currentStepId, areaId })
    if (match) {
      currentStepId = match.entry.step.id
      visitedStepIds.add(currentStepId)
    }
  }

  // 断言最终精准抵达第十章最后一步（卡鲁海滩交《饥饿的终点》）
  assert.equal(currentStepId, flow.at(-1).step.id)

  // 断言全流程所有含天赋奖励或迷宫试炼的步骤 100% 全部经过，零遗漏
  for (const entry of flow) {
    if (/\[\+\d+天赋|\[(?:普通|残酷|无情)试炼/.test(entry.step.text)) {
      assert.ok(visitedStepIds.has(entry.step.id), `十章全流程模拟漏掉了关键步骤: ${entry.chapter.name} - ${entry.step.text}`)
    }
  }
})

test('事件游标修复：清空队列时水位线归零不吞 sequence=1，重置新流不回放缓冲，prime 不覆盖实时快照', () => {
  const cursor = createClientAreaEventCursor()

  // 首次快照含历史事件 -> 仅记录水位线，不触发
  assert.deepEqual(cursor.consume({
    state: 'started',
    events: [
      { sequence: 10, type: 'area-entered', areaId: '1_1_2' },
      { sequence: 11, type: 'area-entered', areaId: '1_1_3' }
    ]
  }), [])
  assert.equal(cursor.lastSequence, 11)

  // ClientEventsService.initialize() 在 state === 'started' 时清空队列 -> 必须把 lastSequence 归零！
  assert.deepEqual(cursor.consume({ state: 'started', events: [] }), [])
  assert.equal(cursor.lastSequence, 0)

  // 随后首图 sequence=1 (1_1_1) 必须被准确消费，绝不被残留水位线吞掉
  assert.deepEqual(cursor.consume({
    state: 'started',
    events: [{ sequence: 1, type: 'area-entered', areaId: '1_1_1', areaLevel: 1 }]
  }).map(e => [e.sequence, e.areaId]), [[1, '1_1_1']])
  assert.equal(cursor.lastSequence, 1)

  // 若遇到更高水位线后日志服务重置产生更小 sequence 缓冲，对齐水位线且不批量回放缓冲
  cursor.consume({ state: 'started', events: [{ sequence: 8, type: 'area-entered', areaId: '1_1_2' }] })
  assert.equal(cursor.lastSequence, 8)
  assert.deepEqual(cursor.consume({
    state: 'started',
    events: [
      { sequence: 1, type: 'area-entered', areaId: '1_1_3' },
      { sequence: 2, type: 'area-entered', areaId: '1_1_4_1' }
    ]
  }), [])
  assert.equal(cursor.lastSequence, 2)
  assert.deepEqual(cursor.consume({
    state: 'started',
    events: [{ sequence: 3, type: 'area-entered', areaId: '1_1_5' }]
  }).map(e => e.areaId), ['1_1_5'])

  // prime() 在已初始化后不覆盖实时水位线
  cursor.prime({ state: 'started', events: [{ sequence: 1, type: 'area-entered', areaId: '1_1_1' }] })
  assert.equal(cursor.lastSequence, 3)
})

test('剧情计时修复：食槽回奥瑞亚港不误完赛、卡鲁海滩完赛、中途章节手动开表与新号续开', () => {
  const idle = createEmptyStoryTimerState()

  // 防大号误触
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '1_1_1', areaLevel: 1
  }), true)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '2_6_town', areaLevel: 50
  }), false)
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true, autoStartEnabled: true, state: idle, areaId: '1_1_1', areaLevel: 68
  }), false)

  // 已完赛归档态时，新小号进 1_1_1 (Lv1) 允许直接开新一轮
  assert.equal(shouldAutoStartStoryTimer({
    timerEnabled: true,
    autoStartEnabled: true,
    state: {
      ...idle,
      status: STORY_TIMER_STATUS.paused,
      pauseReason: STORY_TIMER_PAUSE_REASON.completed,
      elapsedMs: 7_200_000,
      completedArchived: true
    },
    areaId: '1_1_1',
    areaLevel: 1
  }), true)

  // 食槽回奥瑞亚港 (2_10_town) 绝不误完赛，仅进入卡鲁海滩 (2_11_endgame_town) 完赛
  let state = {
    ...idle,
    status: STORY_TIMER_STATUS.running,
    runningSince: 1000,
    currentAct: 10,
    maxActReached: 10,
    splits: [{ act: 9, cumulativeMs: 5_000_000, splitMs: 500_000 }]
  }
  let res = applyStoryTimerAreaEvent(state, { areaId: '2_10_6', now: 1000 + 5_500_000 })
  assert.equal(res.completedRun, false)
  res = applyStoryTimerAreaEvent(res.state, { areaId: '2_10_town', now: 1000 + 5_600_000 })
  assert.equal(res.completedRun, false, '打奇塔弗前/阵亡回奥瑞亚港绝不得误停表完赛')

  // 关闭 canAutoComplete 时进卡鲁海滩也不自动完赛
  res = applyStoryTimerAreaEvent(state, { areaId: '2_11_endgame_town', now: 1000 + 5_900_000, canAutoComplete: false })
  assert.equal(res.completedRun, false)

  // 开启 canAutoComplete 时进入卡鲁海滩准确完赛并记录第 10 章分段
  res = applyStoryTimerAreaEvent(state, { areaId: '2_11_endgame_town', now: 1000 + 5_900_000, canAutoComplete: true })
  assert.equal(res.completedRun, true)
  assert.deepEqual(res.splitRecorded, { act: 10, cumulativeMs: 5_900_000, splitMs: 900_000 })

  // 中途章节（如第 3 章）手动开表：不虚构第 1~2 章分段，进第 4 章仅记录第 3 章分段
  let midRun = {
    ...idle,
    status: STORY_TIMER_STATUS.running,
    runningSince: 1000,
    currentAct: 0,
    maxActReached: 0,
    splits: []
  }
  res = applyStoryTimerAreaEvent(midRun, { areaId: '1_3_7', now: 1000 + 60_000 })
  assert.equal(res.state.currentAct, 3)
  assert.equal(res.splitRecorded, null)
  res = applyStoryTimerAreaEvent(res.state, { areaId: '1_4_1', now: 1000 + 400_000 })
  assert.deepEqual(res.splitRecorded, { act: 3, cumulativeMs: 400_000, splitMs: 400_000 })
  assert.equal(res.state.splits.length, 1)

  // 历史按 id (runId) 幂等去重 + 兼容无 splits 旧记录
  const deduped = normalizeStoryTimerHistory([
    { id: 'run-same', presetId: 'default', presetName: '更新后', completedAt: 2000, durationMs: 90000, splits: [{ act: 10, cumulativeMs: 90000, splitMs: 10000 }] },
    { id: 'run-same', presetId: 'default', presetName: '旧版', completedAt: 1000, durationMs: 80000, splits: [] },
    { id: 'run-legacy', presetId: 'default', presetName: '无分段', completedAt: 500, durationMs: 60000 }
  ])
  assert.equal(deduped.length, 2)
  assert.equal(deduped[0].durationMs, 90000)
  assert.deepEqual(deduped[1].splits, [])
  assert.equal(getCurrentActElapsedMs(midRun, 1000 + 60_000), 0)
  assert.equal(formatCompactSplitDuration(150_000), '02:30')
})

test('storyStepTokens 兼容中英文全部语义标签类别且无损、零 XSS', () => {
  const cnSample = '[重要] 沉寂海崖：激活 [传送点] 或 [开传送点]，做 [普通试炼 1/6]，交任务 [+1天赋 +2后悔]，[回城/重登] 后注意 [全抗-30%]（地形：看石堆旁小石块指路）｜方向：沿主路走'
  const cnTokens = tokenizeStoryStep(cnSample)
  assert.equal(cnTokens.map(t => t.text).join(''), cnSample)
  assert.deepEqual(cnTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.waypoint).map(t => t.label), ['传送点', '开传送点'])

  const enSample = '[Important] Enter The Lower Prison [Waypoint], complete [Normal Trial 1/6], [Town/Logout] for [+1 Passive], watch [-30% Res] (Layout: follow wall)'
  const enTokens = tokenizeStoryStep(enSample)
  assert.equal(enTokens.map(t => t.text).join(''), enSample)
  assert.deepEqual(enTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.warning).map(t => t.label), ['Important', '-30% Res'])
  assert.deepEqual(enTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.waypoint).map(t => t.label), ['Waypoint'])
  assert.deepEqual(enTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.trial).map(t => t.label), ['Normal Trial 1/6'])
  assert.deepEqual(enTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.action).map(t => t.label), ['Town/Logout'])
  assert.deepEqual(enTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.passive).map(t => t.label), ['+1 Passive'])
  assert.equal(enTokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.hint).length, 1)

  const xss = '<img src=x onerror=alert(1)> [+1天赋] <script>alert(2)</script>'
  const xssTokens = tokenizeStoryStep(xss)
  assert.equal(xssTokens.map(t => t.text).join(''), xss)
  assert.equal(xssTokens[0].type, 'text')
  assert.equal(xssTokens[1].type, 'passive')

  const preset = createDefaultStoryData().storyPresets[0]
  for (const chapter of preset.chapters) {
    for (const step of chapter.steps) {
      const stepTokens = tokenizeStoryStep(step.text)
      assert.equal(stepTokens.map(t => t.text).join(''), step.text)
    }
  }
})

test('Pinia 集成：共享日志不中断、getStatus 竞态保护、分段先 checkpoint、runId 防重归档与新号续开', async (t) => {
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
  let resolveSlowGetStatus = null
  let updateSettingsCalls = 0
  const origClientApi = { ...electronApi.clientEvents }
  electronApi.clientEvents.getStatus = () => new Promise(resolve => {
    resolveSlowGetStatus = resolve
  })
  electronApi.clientEvents.updateSettings = async (patch) => {
    updateSettingsCalls += 1
    return {
      success: true,
      data: { enabled: patch.enabled === true, logPath: 'C:/PoE/logs/Client.txt', state: 'started', error: '', events: [] }
    }
  }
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
  settings.storyTimerAutoCompleteEnabled = true

  const timer = useStoryTimerStore()
  const story = useStoryStore()
  t.after(() => timer.dispose())

  // 1. 竞态测试：listenClientEvents 后，实时 onSnapshot 先于慢 getStatus 到达
  const disposeListen = story.listenClientEvents()
  snapshotListener({
    enabled: true,
    logPath: 'C:/PoE/logs/Client.txt',
    state: 'started',
    events: []
  })
  // 慢 getStatus 返回旧状态，绝不得覆盖已收到的 started 状态与已归零水位线
  resolveSlowGetStatus({
    success: true,
    data: {
      enabled: false,
      logPath: '',
      state: 'stopped',
      events: [{ sequence: 99, type: 'area-entered', areaId: '1_1_2' }]
    }
  })
  await Promise.resolve()
  assert.equal(story.clientEventsReady, true)

  // 2. 共享日志服务安全：状态已是 enabled + waiting/started 时，ensureClientEventsListening 不调用 updateSettings
  electronApi.clientEvents.getStatus = async () => ({
    success: true,
    data: { enabled: true, logPath: '', state: 'waiting', error: '', events: [] }
  })
  await story.ensureClientEventsListening()
  assert.equal(updateSettingsCalls, 0, '共享 ClientEventsService 已 enabled(waiting) 时不得调用 updateSettings 打断其他消费者')

  // 3. 首图 sequence=1 (1_1_1, Lv1) 自动开表，且分段打点前先 checkpoint 保障重启不出现 elapsedMs < split.cumulativeMs
  const t0 = Date.now()
  snapshotListener({
    enabled: true,
    logPath: 'C:/PoE/logs/Client.txt',
    state: 'started',
    events: [{ sequence: 1, type: 'area-entered', areaId: '1_1_1', areaLevel: 1, now: t0 }]
  })
  assert.equal(timer.status, STORY_TIMER_STATUS.running)
  const firstRunId = timer.runId
  assert.ok(firstRunId)

  story.applyAreaEnteredEvent({ areaId: '1_2_1', areaLevel: 13, now: t0 + 300_000 })
  const savedAfterSplit = JSON.parse(storage.getItem(STORY_TIMER_STORAGE_KEY))
  const restoredAfterCrash = restoreStoryTimerState(savedAfterSplit)
  assert.equal(restoredAfterCrash.splits.length, 1)
  assert.ok(restoredAfterCrash.elapsedMs >= restoredAfterCrash.splits[0].cumulativeMs, '分段前必须先 checkpoint 累计时间')

  // 4. 第十章饲槽回奥瑞亚港不误完赛，进入卡鲁海滩完赛归档
  story.applyAreaEnteredEvent({ areaId: '2_10_6', areaLevel: 67, now: t0 + 900_000 })
  story.applyAreaEnteredEvent({ areaId: '2_10_town', areaLevel: 69, now: t0 + 950_000 })
  assert.equal(timer.status, STORY_TIMER_STATUS.running)
  assert.equal(timer.history.length, 0)

  story.applyAreaEnteredEvent({ areaId: '2_11_endgame_town', areaLevel: 69, now: t0 + 1_000_000 })
  assert.equal(timer.status, STORY_TIMER_STATUS.paused)
  assert.equal(timer.pauseReason, STORY_TIMER_PAUSE_REASON.completed)
  assert.equal(timer.history.length, 1)
  assert.equal(timer.history[0].id, firstRunId)

  // 5. 完赛后手动点继续再重置：按 runId 原地更新同一条历史记录，不产生第 2 条重复历史
  timer.start(story.currentStoryPreset, { now: t0 + 1_010_000 })
  timer.reset()
  assert.equal(timer.history.length, 1)
  assert.equal(timer.history[0].id, firstRunId)

  // 6. 再次完赛进入已归档暂停态后，新小号直接进 1_1_1 (Lv1) 自动清零并开启新 runId，不阻塞下轮开荒
  timer.handleAreaEntered({ areaId: '1_1_1', areaLevel: 1, preset: story.currentStoryPreset, now: t0 + 2_000_000 })
  const secondRunId = timer.runId
  assert.notEqual(secondRunId, firstRunId)
  story.applyAreaEnteredEvent({ areaId: '2_10_6', areaLevel: 67, now: t0 + 2_500_000 })
  story.applyAreaEnteredEvent({ areaId: '2_11_endgame_town', areaLevel: 69, now: t0 + 2_600_000 })
  assert.equal(timer.status, STORY_TIMER_STATUS.paused)
  assert.equal(timer.completedArchived, true)
  assert.equal(timer.history.length, 2)

  timer.handleAreaEntered({ areaId: '1_1_1', areaLevel: 1, preset: story.currentStoryPreset, now: t0 + 3_000_000 })
  assert.equal(timer.status, STORY_TIMER_STATUS.running)
  assert.equal(timer.currentAct, 1)
  assert.equal(timer.splits.length, 0)
  assert.notEqual(timer.runId, secondRunId)

  disposeListen()
  assert.equal(snapshotListener, null)
})

test('界面、性能与运行时源码约束：按展开态惰性挂载区域选项、浮窗缓存分词与独立完赛开关', () => {
  const overlaySrc = readFileSync(new URL('../src/domains/story/StoryOverlayView.vue', import.meta.url), 'utf8')
  const viewSrc = readFileSync(new URL('../src/domains/story/StoryView.vue', import.meta.url), 'utf8')
  const storyStoreSrc = readFileSync(new URL('../src/stores/story.js', import.meta.url), 'utf8')
  const runtimeSrc = readFileSync(new URL('../src/features/installFeatureRuntime.js', import.meta.url), 'utf8')
  const settingsSrc = readFileSync(new URL('../src/domains/settings/settingsStore.js', import.meta.url), 'utf8')

  assert.doesNotMatch(overlaySrc, /v-html/)
  assert.doesNotMatch(overlaySrc, /setIgnoreMouseEvents/)
  assert.match(overlaySrc, /const previousText = computed/)
  assert.match(overlaySrc, /tokenizeStoryStep\(currentText\.value\)/)
  assert.match(overlaySrc, /class="timer-act"/)

  assert.match(storyStoreSrc, /const contentSnapshot = computed\(\(\) => buildStorySnapshot/)
  assert.match(viewSrc, /openAreaSelectStepId/)
  assert.match(viewSrc, /selectedAreaOption\(step\)/)
  assert.match(viewSrc, /settings\.storyAutoAdvanceEnabled/)
  assert.match(viewSrc, /settings\.storyTimerAutoStartEnabled/)
  assert.match(viewSrc, /settings\.storyTimerAutoCompleteEnabled/)
  assert.match(viewSrc, /type="expand"/)
  assert.match(viewSrc, /history-splits-grid/)
  assert.match(viewSrc, /无分段记录/)

  assert.match(runtimeSrc, /storyStore\.listenClientEvents\(\)/)
  assert.match(runtimeSrc, /storyStore\.ensureClientEventsListening\(\)/)
  assert.match(settingsSrc, /storyTimerAutoCompleteEnabled/)
})
