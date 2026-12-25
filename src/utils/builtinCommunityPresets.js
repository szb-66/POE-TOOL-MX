/**
 * Purpose: 3.30（S31）社区主流通用内置预设库（洗图、做装、商城/地图/野兽正则），
 * 全部词条 ID 与模板均严格对齐仓库 3.30 真实离线词库并兼容国服/国际服双语（不含高阶点金石或强辅技能石）。
 */

import { ATLAS_MAP_AFFIX_SUGGESTIONS } from '../data/mapAffixSuggestionsData.js'
import internationalMapData from '../data/internationalMapData.js'
import { createDefaultMapConfig } from './mapPresetMigration.js'
import { createDefaultItemPreset, normalizeItemPreset } from './itemPreset.js'
import { cleanVendorConfig } from '../domains/regex/vendorConfig.js'
import { cleanMapRegexConfig } from '../domains/regex/mapRegexConfig.js'
import { cleanBeastRegexConfig } from '../domains/regex/beastRegexConfig.js'
import { getActiveServerContext } from './serverContext.js'

const CN_MAP_AFFIX_BY_ID = new Map(
  ATLAS_MAP_AFFIX_SUGGESTIONS.map(item => [item.canonicalId || item.value, item.value])
)
const EN_MAP_AFFIX_BY_ID = new Map(
  (internationalMapData.atlas || []).map(item => [item.id, item.value])
)

export const BUILTIN_MAP_BLACKLIST_COMFORT_IDS = Object.freeze([
  'atlas:c738ce571ef54f5c', // 物理荆棘反射
  'atlas:567e3e684558b0d1', // 元素荆棘反射
  'atlas:486a68dd1caed796', // 无法再生生命、魔力和能量护盾
  'atlas:a921917cb4ef5f56'  // 怪物无法被偷取
])

export const BUILTIN_MAP_BLACKLIST_JUICE_IDS = Object.freeze([
  ...BUILTIN_MAP_BLACKLIST_COMFORT_IDS,
  'atlas:63e2abf18a0ad3ae', // 所有抗性上限
  'atlas:e24490dd63228e6d', // 冷却回复率总降
  'atlas:19566ac943b23cb8'  // 非诅咒光环效果降低
])

export const BUILTIN_VENDOR_IDS = Object.freeze({
  movement: Object.freeze(['movement_10', 'movement_15']),
  common: Object.freeze(['plus_any'])
})

export const BUILTIN_BEAST_HIGH_VALUE_IDS = Object.freeze([
  'Black_Mórrigan',
  'Wild_Bristle_Matron',
  'Fenumal_Plagued_Arachnid',
  'Vivid_Vulture',
  'Vivid_Watcher',
  'Farrul,_First_of_the_Plains',
  'Saqawal,_First_of_the_Sky',
  'Fenumus,_First_of_the_Night',
  'Craiceann,_First_of_the_Deep'
])

function defaultBuiltinLanguage() {
  const activeServer = getActiveServerContext()
  return activeServer?.id === 'international' ? (activeServer.language || 'en') : 'zh-CN'
}

function isEnglishLanguage(language = defaultBuiltinLanguage()) {
  return String(language || '').toLowerCase().startsWith('en')
}

export function resolveMapAffixTextByCanonicalId(canonicalId, language = defaultBuiltinLanguage()) {
  const useEn = isEnglishLanguage(language)
  if (useEn) {
    return EN_MAP_AFFIX_BY_ID.get(canonicalId) || CN_MAP_AFFIX_BY_ID.get(canonicalId) || ''
  }
  return CN_MAP_AFFIX_BY_ID.get(canonicalId) || EN_MAP_AFFIX_BY_ID.get(canonicalId) || ''
}

function makeCatalogCondition({ id, cn, en, affixType, language }) {
  const useEn = isEnglishLanguage(language)
  const effectPattern = useEn ? en : cn
  return {
    id,
    enabled: true,
    kind: 'catalog',
    keyword: effectPattern,
    displayName: effectPattern,
    effectPattern,
    canonicalPattern: en,
    affixType,
    source: 'natural',
    sourceLabel: '基础',
    minTier: null,
    tiers: []
  }
}

/**
 * 地图洗词 3.30 社区通用预设（兼容国服/国际服双语）
 */
export function createBuiltinMapPresets(language = defaultBuiltinLanguage()) {
  const comfortMap = createDefaultMapConfig()
  comfortMap.method = 'alchemy'
  comfortMap.match.listPriority = 'blacklist'
  comfortMap.match.blacklist = BUILTIN_MAP_BLACKLIST_COMFORT_IDS
    .map(id => resolveMapAffixTextByCanonicalId(id, language))
    .filter(Boolean)
  comfortMap.match.mandatoryStats.packSize = { enabled: true, value: 20 }

  const juiceMap = createDefaultMapConfig()
  juiceMap.method = 'chaos'
  juiceMap.match.listPriority = 'blacklist'
  juiceMap.match.blacklist = BUILTIN_MAP_BLACKLIST_JUICE_IDS
    .map(id => resolveMapAffixTextByCanonicalId(id, language))
    .filter(Boolean)
  juiceMap.match.mandatoryStats.packSize = { enabled: true, value: 25 }
  juiceMap.match.optionalStats.atlasDrops = { enabled: true, value: 45 }
  juiceMap.match.optionalStats.rarity = { enabled: true, value: 50 }
  juiceMap.match.selectedCount = 1

  return [
    {
      id: 'builtin_map_t16_comfort',
      name: 'T16 常规安逸速刷',
      map: comfortMap
    },
    {
      id: 'builtin_map_t16_juice',
      name: 'T16 高收益群大小/掉落',
      map: juiceMap
    }
  ]
}

/**
 * 物品制作 3.30 社区通用预设（改造+增幅，兼容国服/国际服双语）
 */
export function createBuiltinItemPresets(language = defaultBuiltinLanguage()) {
  const flaskPreset = normalizeItemPreset({
    ...createDefaultItemPreset('builtin_item_utility_flask', '功能药剂：受击充能 + 实用后缀'),
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      enableAugmentation: true,
      enableRegal: false,
      enableExalted: false,
      enableAlterationExalted: false,
      enableAlchemyExalted: false,
      affixGroups: [
        {
          id: 'builtin_group_flask_charge',
          name: '受击充能 + 移速/护甲/闪避',
          enabled: true,
          requiredAffixes: [
            makeCatalogCondition({
              id: 'builtin_cond_flask_hit_charge',
              cn: '你被敌人击中时获得 # 次充能',
              en: 'Gain # Charges when you are Hit by an Enemy',
              affixType: 'prefix',
              language
            })
          ],
          selectedAffixes: [
            makeCatalogCondition({
              id: 'builtin_cond_flask_ms',
              cn: '生效期间，移动速度加快 #%',
              en: '#% increased Movement Speed during Effect',
              affixType: 'suffix',
              language
            }),
            makeCatalogCondition({
              id: 'builtin_cond_flask_armour',
              cn: '生效期间，护甲提高 #%',
              en: '#% increased Armour during Effect',
              affixType: 'suffix',
              language
            }),
            makeCatalogCondition({
              id: 'builtin_cond_flask_evasion',
              cn: '生效期间，闪避值提高 #%',
              en: '#% increased Evasion Rating during Effect',
              affixType: 'suffix',
              language
            })
          ],
          selectedCount: 1
        }
      ]
    }
  })

  const armourPreset = normalizeItemPreset({
    ...createDefaultItemPreset('builtin_item_armour_life_res', '防具开荒：生命 + 元素抗性'),
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      enableAugmentation: true,
      enableRegal: false,
      enableExalted: false,
      enableAlterationExalted: false,
      enableAlchemyExalted: false,
      affixGroups: [
        {
          id: 'builtin_group_armour_life_res',
          name: '生命 + 任一元素抗性',
          enabled: true,
          requiredAffixes: [
            makeCatalogCondition({
              id: 'builtin_cond_armour_life',
              cn: '+# 最大生命',
              en: '+# to maximum Life',
              affixType: 'prefix',
              language
            })
          ],
          selectedAffixes: [
            makeCatalogCondition({
              id: 'builtin_cond_armour_fire_res',
              cn: '+#% 火焰抗性',
              en: '+#% to Fire Resistance',
              affixType: 'suffix',
              language
            }),
            makeCatalogCondition({
              id: 'builtin_cond_armour_cold_res',
              cn: '+#% 冰霜抗性',
              en: '+#% to Cold Resistance',
              affixType: 'suffix',
              language
            }),
            makeCatalogCondition({
              id: 'builtin_cond_armour_light_res',
              cn: '+#% 闪电抗性',
              en: '+#% to Lightning Resistance',
              affixType: 'suffix',
              language
            })
          ],
          selectedCount: 1
        }
      ]
    }
  })

  return [flaskPreset, armourPreset]
}

/**
 * 商城正则 3.30 社区通用预设
 */
export function createBuiltinVendorRegexPresets() {
  return [
    {
      id: 'builtin_vendor_starter_boots_spell',
      name: '开荒跑鞋与法术 +1',
      vendor: cleanVendorConfig({
        movement: { mode: 'include', selectedIds: [...BUILTIN_VENDOR_IDS.movement] },
        common: { mode: 'include', selectedIds: [...BUILTIN_VENDOR_IDS.common] }
      })
    }
  ]
}

/**
 * 地图正则 3.30 社区通用预设
 */
export function createBuiltinMapRegexPresets(language = defaultBuiltinLanguage()) {
  return [
    {
      id: 'builtin_map_regex_safe_filter',
      name: '常规排雷（避荆棘反射/禁回/禁偷取）',
      mapRegex: cleanMapRegexConfig({
        excludeAffixIds: [...BUILTIN_MAP_BLACKLIST_COMFORT_IDS]
      }, language)
    }
  ]
}

/**
 * 野兽正则 3.30 社区通用预设
 */
export function createBuiltinBeastRegexPresets(language = defaultBuiltinLanguage()) {
  return [
    {
      id: 'builtin_beast_high_value_red',
      name: '高价值红兽速筛（莫丽根/母兽/异蛛/四初子）',
      beastRegex: cleanBeastRegexConfig({
        includeIds: [...BUILTIN_BEAST_HIGH_VALUE_IDS]
      }, language)
    }
  ]
}

/**
 * 按 ID 与名称去重，将缺失的内置推荐预设合并进现有列表，绝不覆盖用户已存在或修改过的预设。
 */
export function mergeMissingBuiltinPresets(existing = [], builtins = []) {
  const current = Array.isArray(existing) ? [...existing] : []
  const existingIds = new Set(current.map(item => String(item?.id || '').trim()).filter(Boolean))
  const existingNames = new Set(current.map(item => String(item?.name || '').trim()).filter(Boolean))
  const added = []

  for (const candidate of Array.isArray(builtins) ? builtins : []) {
    if (!candidate || typeof candidate !== 'object') continue
    const id = String(candidate.id || '').trim()
    const name = String(candidate.name || '').trim()
    if ((id && existingIds.has(id)) || (name && existingNames.has(name))) continue
    const copy = JSON.parse(JSON.stringify(candidate))
    current.push(copy)
    added.push(copy)
    if (id) existingIds.add(id)
    if (name) existingNames.add(name)
  }

  return {
    presets: current,
    added,
    addedCount: added.length
  }
}
