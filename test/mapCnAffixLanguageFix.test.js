import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createPinia, setActivePinia } from 'pinia'
import { serverContext } from '../shared/serverMode.js'
import { resolveEffectiveGameLanguage } from '../shared/gameLanguage.js'
import {
  applyLocalizationStatusSnapshot,
  effectiveGameLanguage,
  getCurrentLocalizationStatus,
  setGameLanguageContext
} from '../src/utils/gameLanguageState.js'
import { searchMapAffixSuggestions } from '../src/utils/mapAffixSuggestions.js'
import { resolveMechanicSuggestionLanguage } from '../src/utils/mapMechanicAffixSuggestions.js'
import {
  createDefaultHeistConfig,
  createDefaultMapConfig,
  getActiveMapRollingConfig,
  restoreMapProfileAffixesForServer
} from '../src/utils/mapPresetMigration.js'
import { usePresetStore } from '../src/stores/preset.js'
import { planPresetImport } from '../src/domains/settings/configTransfer/presets.js'
import { matchMapRequirements } from '../electron/modules/item/matcher.js'

const SCREENSHOT_EN_BLACKLIST = Object.freeze([
  'Monsters have +#% chance to Suppress Spell Damage',
  'Players cannot Regenerate Life, Mana or Energy Shield',
  'Players have #% less Area of Effect',
  'Rare monsters in area Temporarily Revive on death'
])

const EXPECTED_CN_BLACKLIST = Object.freeze([
  '压制法术伤害',
  '玩家无法再生生命、魔力和能量护盾',
  '玩家技能的范围总降',
  '区域内的稀有怪物死亡时暂时复活'
])

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  const writes = []
  return {
    map,
    writes,
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { writes.push([key, String(value)]); map.set(key, String(value)) },
    removeItem(key) { map.delete(key) }
  }
}

function withCnEnv(t, initialStorage = {}) {
  const prevStorage = globalThis.localStorage
  const prevWindow = globalThis.window
  const storage = createMemoryStorage(initialStorage)
  globalThis.localStorage = storage
  globalThis.window = {
    ...(prevWindow && typeof prevWindow === 'object' ? prevWindow : {}),
    electronAPI: {
      ...(prevWindow?.electronAPI || {}),
      serverContext: serverContext('cn')
    }
  }
  setGameLanguageContext({ serverId: 'cn', localizationStatus: null })
  t.after(() => {
    setGameLanguageContext({ serverId: 'cn', localizationStatus: null })
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })
  return storage
}

test('国服模式下即使探测到英文语言或后台运行国际服（区服不匹配），语言判定、联想与内置预设仍严格锁定简体中文', t => {
  withCnEnv(t)

  // 1. 公共语言判定真源：显式国服必须优先锁定 zh-CN，即使误传 explicitLanguage: 'en' 或国际服无汉化状态
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'cn',
    explicitLanguage: 'en',
    localizationStatus: { supported: true, mode: null, mappingState: 'none', scan: { applied: false } }
  }), 'zh-CN')

  // 2. 模拟先处于国际服英文态，再切回国服或国服收到国际服汉化状态推送，均不得污染为 en
  setGameLanguageContext({ serverId: 'international', localizationStatus: { mode: null, mappingState: 'none' } })
  assert.equal(effectiveGameLanguage.value, 'en')
  setGameLanguageContext({ serverId: 'cn' })
  assert.equal(effectiveGameLanguage.value, 'zh-CN')
  assert.equal(getCurrentLocalizationStatus(), null)
  assert.equal(applyLocalizationStatusSnapshot({ mode: null, mappingState: 'none', scan: { applied: false } }), 'zh-CN')
  assert.equal(effectiveGameLanguage.value, 'zh-CN')
  assert.equal(getCurrentLocalizationStatus(), null)

  // 3. 玩法洗词联想在显式国服下同样锁定简体中文
  assert.equal(resolveMechanicSuggestionLanguage({ serverId: 'cn', language: 'en' }), 'zh-CN')

  // 4. 地图词缀联想在国服下忽略任何外部传入的国际服回退词库，严格返回标准简体中文词条
  const pollutedCatalog = new Map([
    ['压制法术伤害', { displayText: 'Monsters have +#% chance to Suppress Spell Damage', aliases: ['Suppress'] }]
  ])
  const cnSuggestions = searchMapAffixSuggestions('atlas', '压制法术伤害', 50, undefined, pollutedCatalog)
  assert.ok(cnSuggestions.length > 0)
  assert.equal(cnSuggestions[0].value, '压制法术伤害')
  assert.equal(cnSuggestions[0].displayText, '压制法术伤害')
  assert.equal(searchMapAffixSuggestions('atlas', 'Suppress Spell Damage', 50, undefined, pollutedCatalog).length, 0)

  // 5. 国服新建/初始化/导入内置地图预设严格产出简体中文词条
  setActivePinia(createPinia())
  const store = usePresetStore()
  const comfortPreset = store.mapPresets.find(p => p.id === 'builtin_map_t16_comfort')
  assert.ok(comfortPreset, '国服首次加载应包含内置地图推荐预设')
  assert.ok(comfortPreset.map.match.blacklist.length > 0)
  for (const term of comfortPreset.map.match.blacklist) {
    assert.match(term, /[\u4e00-\u9fff]/, `国服内置预设词缀应为中文，实际为: ${term}`)
  }

  // 删除后重新导入内置预设，依然严格为简体中文
  store.deleteMapPreset('builtin_map_t16_comfort')
  const reimported = store.importBuiltinPresets('map')
  assert.equal(reimported.addedCount, 1)
  const restoredBuiltin = store.mapPresets.find(p => p.id === 'builtin_map_t16_comfort')
  for (const term of restoredBuiltin.map.match.blacklist) {
    assert.match(term, /[\u4e00-\u9fff]/, `国服重新导入内置预设词缀应为中文，实际为: ${term}`)
  }
})

test('国服存量污染数据自愈：加载截图中 4 条英文黑名单词缀及必出/白名单自动还原为标准简体中文且洗图匹配正常', t => {
  const pollutedMap = createDefaultMapConfig()
  pollutedMap.match.blacklist = [...SCREENSHOT_EN_BLACKLIST, '自定义手写中文词条']
  pollutedMap.match.requiredMods = ['Rare Monsters have Volatile Cores']
  pollutedMap.match.whitelist = ['Monsters Poison on Hit']

  const pollutedHeist = createDefaultHeistConfig()
  pollutedHeist.match.blacklist = [
    'Monsters have +#% chance to Suppress Spell Damage',
    'Players cannot Regenerate Life, Mana or Energy Shield',
    'Players have #% less Area of Effect'
  ]
  pollutedHeist.match.requiredMods = ['Monsters Poison on Hit']
  pollutedHeist.match.whitelist = ['Patrol Packs have #% increased chance to be replaced by an Elite Patrol Pack']

  const storage = withCnEnv(t, {
    mapPresets: JSON.stringify([
      { id: 'default', name: '默认预设', map: pollutedMap }
    ]),
    currentMapPresetId: 'default',
    heistPresets: JSON.stringify([
      { id: 'default', name: '默认预设', heist: pollutedHeist }
    ]),
    currentHeistPresetId: 'default'
  })

  setActivePinia(createPinia())
  const store = usePresetStore()

  // 1. 异界地图：截图中的 4 条英文黑名单 + 必出 + 白名单全部自动还原为标准简体中文，自由词缀原样保留
  assert.deepEqual(store.currentMapPreset.map.match.blacklist, [...EXPECTED_CN_BLACKLIST, '自定义手写中文词条'])
  assert.deepEqual(store.currentMapPreset.map.match.requiredMods, ['稀有怪物有无常之核'])
  assert.deepEqual(store.currentMapPreset.map.match.whitelist, ['被怪物击中时中毒'])

  // 2. 契约蓝图：英文黑名单/必出/白名单同样自动还原为标准简体中文
  assert.deepEqual(store.currentHeistPreset.heist.match.blacklist, [
    '的几率压制法术伤害',
    '玩家无法再生生命、魔力和能量护盾',
    '玩家技能的范围总降'
  ])
  assert.deepEqual(store.currentHeistPreset.heist.match.requiredMods, ['被怪物击中时中毒'])
  assert.deepEqual(store.currentHeistPreset.heist.match.whitelist, ['巡逻队被精英巡逻队取代的几率提高'])

  // 3. 已自动回写持久化到 localStorage，二次加载幂等且不再触发多余写盘
  const persistedMaps = JSON.parse(storage.getItem('mapPresets'))
  assert.deepEqual(persistedMaps[0].map.match.blacklist, [...EXPECTED_CN_BLACKLIST, '自定义手写中文词条'])
  const persistedHeists = JSON.parse(storage.getItem('heistPresets'))
  assert.deepEqual(persistedHeists[0].heist.match.blacklist, [
    '的几率压制法术伤害',
    '玩家无法再生生命、魔力和能量护盾',
    '玩家技能的范围总降'
  ])

  const writeCountAfterFirstLoad = storage.writes.length
  setActivePinia(createPinia())
  const secondStore = usePresetStore()
  assert.deepEqual(secondStore.currentMapPreset.map.match.blacklist, [...EXPECTED_CN_BLACKLIST, '自定义手写中文词条'])
  assert.equal(storage.writes.length, writeCountAfterFirstLoad, '存量数据已自愈后再次加载不应重复写盘')

  // 4. 还原后的国服配置能准确拦截国服异界地图上的对应 4 条中文词缀，并放行安全图
  const cnMapSamples = [
    '怪物有 +60% 的几率压制法术伤害',
    '玩家无法再生生命、魔力和能量护盾',
    '玩家技能的范围总降 25%',
    '区域内的稀有怪物死亡时暂时复活'
  ]
  const matchCheckConfig = {
    ...store.currentMapPreset.map,
    match: {
      ...store.currentMapPreset.map.match,
      listPriority: 'blacklist',
      requiredMods: [],
      whitelist: []
    }
  }
  for (const modLine of cnMapSamples) {
    const res = matchMapRequirements(
      { category: '异界地图', explicitMods: [modLine] },
      matchCheckConfig
    )
    assert.equal(res.isMatch, false, `还原后的黑名单应拦截国服词缀: ${modLine}`)
    assert.equal(res.reason, 'blacklist')
  }
  const safeRes = matchMapRequirements(
    { category: '异界地图', explicitMods: ['怪物攻击速度加快 25%'] },
    matchCheckConfig
  )
  assert.equal(safeRes.isMatch, true)

  // 5. 运行时配置入口与配置导入入口在国服下同样自愈英文词缀
  const activeRuntimeMap = getActiveMapRollingConfig(pollutedMap, null, 'atlas', 'cn')
  assert.deepEqual(activeRuntimeMap.match.blacklist, [...EXPECTED_CN_BLACKLIST, '自定义手写中文词条'])
  const imported = planPresetImport('preset.map', {
    items: [{ recordKey: 'rec-1', name: '跨服导入地图预设', data: pollutedMap }]
  }, [])
  assert.deepEqual(imported.imported[0].map.match.blacklist, [...EXPECTED_CN_BLACKLIST, '自定义手写中文词条'])

  // 6. 国际服调用 restoreMapProfileAffixesForServer 绝不强改原文
  const intlKeep = restoreMapProfileAffixesForServer(pollutedMap, 'atlas', 'international')
  assert.equal(intlKeep.changed, false)
  assert.deepEqual(intlKeep.profile.match.blacklist, pollutedMap.match.blacklist)
})

test('国际服模式下中英文多语言跟随不受破坏（原版保留英文、汉化保留中文且内置预设跟随汉化状态）', () => {
  const probe = `
    import assert from 'node:assert/strict'
    import { createPinia, setActivePinia } from 'pinia'
    import { serverContext } from './shared/serverMode.js'

    const storageMap = new Map()
    globalThis.localStorage = {
      getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
      setItem: (key, value) => { storageMap.set(key, String(value)) },
      removeItem: key => { storageMap.delete(key) }
    }
    globalThis.window = { electronAPI: { serverContext: serverContext('international') } }

    const { createDefaultMapConfig } = await import('./src/utils/mapPresetMigration.js')
    const { usePresetStore } = await import('./src/stores/preset.js')
    const { applyLocalizationStatusSnapshot, setGameLanguageContext } = await import('./src/utils/gameLanguageState.js')
    const { searchMapAffixSuggestions } = await import('./src/utils/mapAffixSuggestions.js')

    const enBlacklist = [
      'Monsters have +#% chance to Suppress Spell Damage',
      'Players cannot Regenerate Life, Mana or Energy Shield',
      'Players have #% less Area of Effect',
      'Rare monsters in area Temporarily Revive on death'
    ]
    const mixedMap = createDefaultMapConfig()
    mixedMap.match.blacklist = [...enBlacklist]
    mixedMap.match.whitelist = ['稀有怪物有无常之核']

    localStorage.setItem('mapPresets', JSON.stringify([
      { id: 'default', name: '默认预设', map: mixedMap }
    ]))
    localStorage.setItem('currentMapPresetId', 'default')

    setActivePinia(createPinia())
    const store = usePresetStore()
    // 国际服既不把英文转成中文，也不把汉化中文转成英文
    assert.deepEqual(store.currentMapPreset.map.match.blacklist, enBlacklist)
    assert.deepEqual(store.currentMapPreset.map.match.whitelist, ['稀有怪物有无常之核'])

    // 国际服英文原版态导入推荐预设 -> 英文词缀
    setGameLanguageContext({ serverId: 'international', localizationStatus: { mode: null, mappingState: 'none', scan: { applied: false } } })
    const enBuiltin = store.importBuiltinPresets('map')
    assert.equal(enBuiltin.addedCount, 2)
    const enComfort = store.mapPresets.find(p => p.id === 'builtin_map_t16_comfort')
    assert.ok(enComfort.map.match.blacklist.every(term => /[a-zA-Z]/.test(term)))

    // 国际服开启简体汉化态后重新导入推荐预设 -> 跟随游戏实际语言产出简体中文词缀
    store.deleteMapPreset('builtin_map_t16_comfort')
    applyLocalizationStatusSnapshot({ supported: true, mode: 'simplified', mappingState: 'active', resourceVersion: '2026.12' })
    const zhBuiltin = store.importBuiltinPresets('map')
    assert.equal(zhBuiltin.addedCount, 1)
    const zhComfort = store.mapPresets.find(p => p.id === 'builtin_map_t16_comfort')
    assert.ok(zhComfort.map.match.blacklist.every(term => /[\\u4e00-\\u9fff]/.test(term)))

    // 国际服联想：英文原版可搜英文，叠加受管汉化词库时可搜中文并返回汉化中文
    const enSuggestions = searchMapAffixSuggestions('atlas', 'Suppress Spell Damage', 10)
    assert.ok(enSuggestions.some(item => item.value === 'Monsters have +#% chance to Suppress Spell Damage'))
    const localizedCatalog = new Map([
      ['Monsters have +#% chance to Suppress Spell Damage', { displayText: '怪物有 +#% 几率压制法术伤害', aliases: ['法术压制'] }]
    ])
    const intlLocalizedSuggestions = searchMapAffixSuggestions('atlas', '法术压制', 10, undefined, localizedCatalog)
    assert.ok(intlLocalizedSuggestions.some(item => item.value === '怪物有 +#% 几率压制法术伤害'))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
