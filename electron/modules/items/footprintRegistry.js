import { seasonAsset, activeSeason } from '../season.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CRAFTING_SEASON_BASELINE } from '../../../shared/seasonBaseline.js'
import { DEFAULT_VISCERA_NAME_TEMPLATES, splitVisceraName } from '../localization/viscera.js'

export const ITEM_FOOTPRINT_SCHEMA_VERSION = 1
const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const bundledCatalogPath = path.resolve(moduleDir, '../../assets/item-footprints.json')
const VISCERA_CATEGORY_KEYS = new Set(['viscera', '内脏', '脏器', '臟器'])
const FOOTPRINT_VISCERA_TEMPLATES = Object.freeze(DEFAULT_VISCERA_NAME_TEMPLATES.map((template) => ({
  ...template,
  tw: template.grade === 'greater' ? '高階 {0}' : '低階 {0}'
})))
const ATLAS_MAP_CATEGORY_PATTERN = /^(?:maps?|地图|异界地图|地圖|異界地圖)(?:\s*[（(][^）)]+[）)]|\s+(?:low|mid|top|uber))?$/i
const MAP_CATEGORY_KEYS = new Set(['map', 'maps', '地图', '异界地图', '地圖', '異界地圖'])

const FOOTPRINT_PREFIX_GROUPS = Object.freeze([
  Object.freeze({ id: 'quality', prefixes: Object.freeze(['superior ', '精良的 ', '精良的']) }),
  Object.freeze({ id: 'fated', prefixes: Object.freeze(['fated ', '命定的 ', '命定的', '命運的 ', '命運的', '命運 ', '命运 ']) }),
  Object.freeze({ id: 'synthesised', skipIfMap: true, prefixes: Object.freeze(['synthesised ', '忆境 ', '忆境', '憶境 ', '憶境', '追憶之 ', '追憶之', '追忆之 ', '追忆之']) }),
  Object.freeze({ id: 'vestigial', prefixes: Object.freeze(['vestigial ', '退化的 ', '退化的', '退化 ', '退化', '殘存的 ', '殘存的', '殘存 ', '残存的 ', '残存的', '残存 ']) }),
  Object.freeze({ id: 'foulborn', prefixes: Object.freeze(['foulborn ', '秽生的 ', '秽生 ', '秽生', '穢生的 ', '穢生 ', '穢生']) }),
  Object.freeze({ id: 'fractured', prefixes: Object.freeze(['fractured ', '分裂的 ', '分裂的', '破裂的 ', '破裂的', '破碎的 ', '破碎的']) }),
  Object.freeze({ id: 'blighted', prefixes: Object.freeze(['blight-ravaged ', 'blighted ', '菌潮灭绝 ', '菌潮灭绝', '菌潮 ', '菌潮', '枯疫灭绝 ', '枯疫灭绝', '枯疫 ', '枯疫', '凋落蔓延的 ', '凋落蔓延的', '凋落的 ', '凋落的']) })
])

const FOOTPRINT_CATEGORY_ALIAS_GROUPS = Object.freeze([
  ['靴子', '鞋子', 'boots'],
  ['头部', '頭盔', '头盔', '頭部', 'helmet', 'helmets'],
  ['手套', 'gloves'],
  ['胸甲', '身体护甲', '身體護甲', 'body armour', 'body armours', 'bodyarmour'],
  ['戒指', 'ring', 'rings'],
  ['项链', '護身符', '护身符', '項鍊', 'amulet', 'amulets'],
  ['腰带', '腰帶', 'belt', 'belts'],
  ['珠宝', '珠寶', '星团珠宝', '星團珠寶', 'jewel', 'jewels', 'cluster jewel', 'cluster jewels'],
  ['深渊珠宝', '深淵珠寶', 'abyss jewel', 'abyss jewels', 'abyssjewel'],
  ['药剂', '藥劑', '生命药剂', '生命藥劑', '魔力药剂', '魔力藥劑', '复合药剂', '複合藥劑', '混合药剂', '混合藥劑', '功能药剂', '功能藥劑', '暴击药剂', '暴擊藥劑', 'flask', 'flasks', 'life flask', 'life flasks', 'lifeflask', 'mana flask', 'mana flasks', 'manaflask', 'hybrid flask', 'hybrid flasks', 'hybridflask', 'utility flask', 'utility flasks', 'utilityflask', 'critical utility flask', 'critical utility flasks', 'utilityflaskcritical'],
  ['酊剂', '酊劑', '萃取物', 'tincture', 'tinctures'],
  ['技能宝石', '技能寶石', '主动技能宝石', '主動技能寶石', 'active skill gem', 'active skill gems', 'skill gem', 'skill gems'],
  ['辅助宝石', '輔助寶石', 'support skill gem', 'support skill gems', 'support gem', 'support gems'],
  ['命运卡', '命運卡', 'divination card', 'divination cards', 'divinationcard'],
  ['地图', '异界地图', '地圖', '異界地圖', 'map', 'maps', 'map key', 'mapkey'],
  ['海图', '海圖', 'chart', 'charts', 'deepwater chart', 'deepwater charts', 'deepwaterchart'],
  ['裂痕石', '裂隙石', '裂隙之石', 'breachstone', 'breachstones'],
  ['探险日志', '先祖秘藏日志', '探險日誌', '远征日志', 'expedition logbook', 'expedition logbooks', 'expeditionlogbook'],
  ['契约书', '契约', '契約', '契約書', 'contract', 'contracts', 'heist contract', 'heist contracts', 'heistcontract'],
  ['蓝图', '宏图', '藍圖', 'blueprint', 'blueprints', 'heist blueprint', 'heist blueprints', 'heistblueprint'],
  ['饰品', '飾品', 'trinket', 'trinkets'],
  ['劫盗胸针', '赏金猎人胸针', '賞金獵人胸針', '劫盜胸針', 'heist brooch', 'heist brooches', 'heist equipment reward', 'heistequipmentreward'],
  ['劫盗工具', '赏金猎人工具', '賞金獵人工具', '劫盜工具', 'heist tool', 'heist tools', 'heist equipment tool', 'heistequipmenttool'],
  ['劫盗披风', '赏金猎人披风', '賞金獵人披風', '劫盜披風', 'heist cloak', 'heist cloaks', 'heist equipment utility', 'heistequipmentutility'],
  ['劫盗装备', '赏金猎人装备', '賞金獵人裝備', '劫盜裝備', 'heist gear', 'heist equipment weapon', 'heistequipmentweapon'],
  ['培育器', '孕育石', 'incubator', 'incubators', 'incubator stackable', 'incubatorstackable'],
  ['遗钥', '宝库钥匙', '寶庫鑰匙', '遺鑰', 'vault key', 'vault keys', 'vaultkey'],
  ['异界迷宫物品', '迷宫地图', '迷宮地圖', '異界迷宮物品', 'labyrinth map item', 'labyrinth map items', 'labyrinthmapitem'],
  ['联盟石', '赛季石', '賽季石', '聯盟石', 'leaguestone', 'leaguestones'],
  ['不灭之火余烬', '不灭余烬', '不滅之火餘燼', 'ember of the allflame', 'embers of the allflame', 'necropolis pack', 'necropolispack'],
  ['胎赠', '孕育赠礼', '胎贈', 'wombgift', 'wombgifts', 'brequel fruit', 'brequelfruit'],
  ['圣域研究', '禁域研究', '聖域研究', 'sanctum research', 'itemised sanctum', 'itemisedsanctum'],
  ['记忆', '回忆', '回憶', '記憶', 'memory line', 'memory lines', 'memoryline'],
  ['匕首', 'dagger', 'daggers'],
  ['符纹匕首', '符文匕首', '符紋匕首', 'rune dagger', 'rune daggers', 'runedagger'],
  ['法杖', 'wand', 'wands'],
  ['细剑', '細劍', 'thrusting one hand sword', 'thrusting one hand swords', 'thrustingonehandsword'],
  ['钓竿', '鱼竿', '钓鱼竿', '釣魚竿', '釣竿', '魚竿', 'fishing rod', 'fishing rods', 'fishingrod'],
  ['爪', 'claw', 'claws'],
  ['箭袋', 'quiver', 'quivers'],
  ['双手锤', '雙手錘', '雙手鎚', 'two hand mace', 'two hand maces', 'twohandmace'],
  ['双手斧', '雙手斧', 'two hand axe', 'two hand axes', 'twohandaxe'],
  ['征战长杖', '战杖', '戰杖', '征戰長杖', 'warstaff', 'warstaves'],
  ['尸体', '灵柩', '靈柩', '屍體', 'corpse', 'corpses', 'itemised corpse', 'itemised corpses', 'itemisedcorpse'],
  ['内脏', '脏器', '臟器', 'viscera'],
  // 可变占位类别：仅用于同类底材隔离匹配，不会向 categories 注入任何固定尺寸兜底。
  ['盾', '盾牌', 'shield', 'shields'],
  ['单手剑', '單手劍', 'one hand sword', 'one hand swords', 'onehandsword'],
  ['双手剑', '雙手劍', 'two hand sword', 'two hand swords', 'twohandsword'],
  ['单手斧', '單手斧', 'one hand axe', 'one hand axes', 'onehandaxe'],
  ['单手锤', '單手錘', '單手鎚', 'one hand mace', 'one hand maces', 'onehandmace'],
  ['权杖', '權杖', '短杖', 'sceptre', 'sceptres'],
  ['弓', 'bow', 'bows'],
  ['长杖', '長杖', 'staff', 'staves'],
  ['地图碎片', '地圖碎片', 'map fragment', 'map fragments', 'mapfragment'],
  ['通货', '通貨', '可堆叠通货', '可堆疊通貨', 'currency', 'stackable currency', 'stackablecurrency'],
  ['地心探索可堆叠可插入通货', '掘獄可堆疊有插槽通貨', 'delve stackable socketable currency', 'delvestackablesocketablecurrency', 'delvesocketablecurrency'],
  ['遗物', '遺物', '圣物', '聖物', 'relic', 'relics'],
  ['雕像', '魔偶', 'idol', 'idols', 'atlas relic', 'atlas relics', 'atlasrelic', 'atlasrelics'],
  ['移植物', '接肢', 'graft', 'grafts'],
  ['雾隐物品', '壟罩物品', 'enshrouded item', 'enshrouded items', 'cocooned item', 'cocooneditem']
])

const FOOTPRINT_CATEGORY_EQUIVALENTS = new Map()
for (const group of FOOTPRINT_CATEGORY_ALIAS_GROUPS) {
  const normalizedGroup = [...new Set(group.map((alias) => String(alias || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('zh-CN')).filter(Boolean))]
  for (const key of normalizedGroup) {
    FOOTPRINT_CATEGORY_EQUIVALENTS.set(key, normalizedGroup)
  }
}

function allowedFootprintCategories(normalizedCategory) {
  if (!normalizedCategory) return []
  const equivalents = FOOTPRINT_CATEGORY_EQUIVALENTS.get(normalizedCategory)
  if (equivalents) return equivalents
  if (ATLAS_MAP_CATEGORY_PATTERN.test(normalizedCategory)) {
    return FOOTPRINT_CATEGORY_EQUIVALENTS.get('地图') || ['map', 'maps', '地图', '异界地图']
  }
  return [normalizedCategory]
}

function magicEnglishHeadCandidates(searchName) {
  const idx = searchName.indexOf(' of ')
  if (idx > 0) {
    const head = searchName.slice(0, idx).trim()
    return head ? [head] : []
  }
  return searchName ? [searchName] : []
}

const CJK_CHAR_RE = /[\u3400-\u9fff]/

export function stripFootprintNamePrefixes(value, { isMap = false } = {}) {
  const original = normalizeFootprintText(value)
  if (!original) return []
  const candidates = []
  const seen = new Set([original])
  let current = original
  const usedGroups = new Set()
  for (let round = 0; round < 4; round += 1) {
    let matched = false
    for (const group of FOOTPRINT_PREFIX_GROUPS) {
      if (usedGroups.has(group.id)) continue
      for (const prefix of group.prefixes) {
        if (!current.startsWith(prefix)) continue
        const inner = current.slice(prefix.length).trim()
        if (!inner) continue
        if (group.skipIfMap && (isMap || inner === 'map' || inner === '地图' || inner === '地圖')) continue
        usedGroups.add(group.id)
        current = inner
        if (!seen.has(current)) {
          seen.add(current)
          candidates.push(current)
        }
        matched = true
        break
      }
      if (matched) break
    }
    if (!matched) break
  }
  return candidates
}

export function normalizeFootprintText(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('zh-CN')
}

export function createFootprintKey(category, name) {
  const normalizedName = normalizeFootprintText(name)
  if (!normalizedName) return ''
  return `${normalizeFootprintText(category) || '*'}\u001f${normalizedName}`
}

function validFootprint(width, height) {
  const w = Number(width)
  const h = Number(height)
  return Number.isInteger(w) && Number.isInteger(h) && w >= 1 && w <= 12 && h >= 1 && h <= 12
    ? { width: w, height: h }
    : null
}

export function loadBundledFootprintCatalog(catalogPath = bundledCatalogPath, gameVersion = CRAFTING_SEASON_BASELINE.patch) {
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'))
    if (parsed?.schemaVersion !== ITEM_FOOTPRINT_SCHEMA_VERSION ||
        parsed?.gameVersion !== gameVersion ||
        !Array.isArray(parsed.categories) || !Array.isArray(parsed.items)) {
      throw new Error('invalid item footprint catalog')
    }
    return {
      schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION,
      gameVersion: String(parsed.gameVersion || ''),
      generatedAt: String(parsed.generatedAt || ''),
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      ...(parsed.compatibilityMode ? { compatibilityMode: parsed.compatibilityMode, dimensionSourceVersion: parsed.dimensionSourceVersion } : {}),
      audit: parsed.audit && typeof parsed.audit === 'object' ? parsed.audit : {},
      categories: parsed.categories.filter((entry) =>
        Array.isArray(entry?.aliases) && entry.aliases.some(normalizeFootprintText) &&
        validFootprint(entry.width, entry.height)
      ),
      items: parsed.items.filter((entry) =>
        (entry?.name || entry?.baseName) && validFootprint(entry.width, entry.height)
      )
    }
  } catch {
    return { schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION, categories: [], items: [] }
  }
}

export class ItemFootprintRegistry {
  constructor(catalog = loadBundledFootprintCatalog()) {
    this.preferApiDimensions = catalog.compatibilityMode === 'known-items-only'
    this.items = new Map()
    this.categories = new Map()
    this.categoryGroups = new Map()
    this.keysByName = new Map()
    this.conflicts = new Set()
    this.loadCatalog(catalog)
  }

  loadCatalog(catalog) {
    if (catalog?.schemaVersion !== ITEM_FOOTPRINT_SCHEMA_VERSION) return
    for (const entry of catalog.categories || []) {
      const footprint = validFootprint(entry.width, entry.height)
      if (!footprint) continue
      const group = new Set((entry.aliases || []).map(normalizeFootprintText).filter(Boolean))
      for (const key of group) {
        this.categories.set(key, { key, ...footprint, source: 'bundled' })
        this.categoryGroups.set(key, group)
      }
    }
    for (const entry of catalog.items || []) {
      this.register({
        categories: Array.isArray(entry.categories) ? entry.categories : [entry.category],
        names: [entry.baseName || entry.name],
        width: entry.width,
        height: entry.height,
        source: 'bundled'
      })
    }
  }

  register({ categories = [], names = [], width, height, source = 'stash-api' } = {}) {
    const footprint = validFootprint(width, height)
    if (!footprint) return false
    const categoryList = [...new Set((Array.isArray(categories) ? categories : [categories])
      .map(normalizeFootprintText).filter(Boolean))]
    const nameList = [...new Set((Array.isArray(names) ? names : [names])
      .map(normalizeFootprintText).filter(Boolean))]
    if (!nameList.length) return false
    const keysForName = new Map(nameList.map((name) => [name, new Set([
      ...(this.keysByName.get(name) || []),
      createFootprintKey('', name),
      ...categoryList.map((category) => createFootprintKey(category, name))
    ].filter(Boolean))]))
    const keys = [...new Set([...keysForName.values()].flatMap((values) => [...values]))]
    const hasConflict = keys.some((key) => {
      const existing = this.items.get(key)
      const apiOverridesLegacy = this.preferApiDimensions && source === 'stash-api' && existing?.source === 'bundled'
      return this.conflicts.has(key) || (existing && !apiOverridesLegacy && (existing.width !== footprint.width || existing.height !== footprint.height))
    })
    if (hasConflict) {
      for (const key of keys) {
        this.items.delete(key)
        this.conflicts.add(key)
      }
      for (const [name, values] of keysForName) this.keysByName.set(name, values)
      const groups = categoryList.map((category) => this.categoryGroups.get(category)).filter(Boolean)
      for (const group of groups) for (const alias of group) this.categories.delete(alias)
      return true
    }
    for (const key of keys) this.items.set(key, { key, ...footprint, source })
    for (const [name, values] of keysForName) this.keysByName.set(name, values)
    return true
  }

  registerStashItem(raw = {}) {
    return this.register({
      categories: [
        raw.itemClass,
        raw.category,
        raw.extended?.category,
        ...(Array.isArray(raw.extended?.subcategories) ? raw.extended.subcategories : [])
      ],
      names: [raw.baseType, raw.typeLine],
      width: raw.w ?? raw.width,
      height: raw.h ?? raw.height,
      source: 'stash-api'
    })
  }

  resolve(category, name, { rarity = '', hasExplicitBase = false, ambiguousBase = false } = {}) {
    if (ambiguousBase) return null
    const normalizedName = normalizeFootprintText(name)
    if (!normalizedName) return null
    const normalizedCategory = normalizeFootprintText(category)
    const categoryAliases = allowedFootprintCategories(normalizedCategory)
    const allowedSet = new Set(categoryAliases)
    let hasCategorizedItems = false
    for (const key of this.items.keys()) {
      if (key.includes('\u001f') && !key.startsWith('*\u001f')) {
        hasCategorizedItems = true
        break
      }
    }
    const lookupItem = (candidateName) => {
      if (!candidateName) return null
      for (const alias of categoryAliases) {
        const key = createFootprintKey(alias, candidateName)
        if (!key) continue
        if (this.conflicts.has(key)) return { conflict: true }
        const item = this.items.get(key)
        if (item) return { footprint: { width: item.width, height: item.height, source: item.source } }
      }
      const wildcardKey = createFootprintKey('', candidateName)
      if (wildcardKey) {
        if (this.conflicts.has(wildcardKey)) return { conflict: true }
        const item = this.items.get(wildcardKey)
        if (item) return { footprint: { width: item.width, height: item.height, source: item.source } }
      }
      return null
    }
    const direct = lookupItem(normalizedName)
    if (direct?.conflict) return null
    if (direct?.footprint) return direct.footprint
    if (!normalizedCategory || VISCERA_CATEGORY_KEYS.has(normalizedCategory)) {
      const graded = splitVisceraName(name, FOOTPRINT_VISCERA_TEMPLATES, ['en', 'cn', 'tw'])
      const gradedBase = normalizeFootprintText(graded?.baseName)
      if (gradedBase && gradedBase !== normalizedName) {
        const gradedMatch = lookupItem(gradedBase)
        if (gradedMatch?.conflict) return null
        if (gradedMatch?.footprint) return gradedMatch.footprint
      }
    }
    const isMap = MAP_CATEGORY_KEYS.has(normalizedCategory) || ATLAS_MAP_CATEGORY_PATTERN.test(normalizedCategory)
    const strippedCandidates = stripFootprintNamePrefixes(name, { isMap })
    for (const stripped of strippedCandidates) {
      const strippedMatch = lookupItem(stripped)
      if (strippedMatch?.conflict) return null
      if (strippedMatch?.footprint) return strippedMatch.footprint
    }
    const categoryEntry = this.categories.get(normalizedCategory)
    if (categoryEntry) {
      return { width: categoryEntry.width, height: categoryEntry.height, source: categoryEntry.source }
    }
    for (const alias of categoryAliases) {
      const entry = this.categories.get(alias)
      if (entry) return { width: entry.width, height: entry.height, source: entry.source }
    }
    // 5. 同类别单行魔法物品词尾对齐无歧义底材匹配（与 Python 侧 poe_runtime_common 保持 100% 同口径）
    const normalizedRarity = String(rarity || '').replace(/\s+/g, '').toLowerCase()
    if (!hasExplicitBase && normalizedCategory && (normalizedRarity === '' || normalizedRarity === 'magic' || normalizedRarity === '魔法')) {
      const searchName = strippedCandidates.length ? strippedCandidates[strippedCandidates.length - 1] : normalizedName
      const scopedEntries = []
      for (const [key, item] of this.items.entries()) {
        if (this.conflicts.has(key)) continue
        const sep = key.indexOf('\u001f')
        if (sep < 0) continue
        const keyCategory = key.slice(0, sep)
        const keyName = key.slice(sep + 1)
        if (!keyName) continue
        if (hasCategorizedItems) {
          if (!allowedSet.has(keyCategory)) continue
        } else if (keyCategory !== '*' && !allowedSet.has(keyCategory)) {
          continue
        }
        scopedEntries.push([keyName, item])
      }
      if (scopedEntries.length > 0) {
        if (CJK_CHAR_RE.test(searchName)) {
          if (!this.preferApiDimensions) {
            const matches = []
            for (const [keyName, item] of scopedEntries) {
              if (keyName.length < 2 || !CJK_CHAR_RE.test(keyName)) continue
              if (searchName === keyName) {
                matches.push([keyName.length, item])
              } else if (searchName.endsWith(keyName) && searchName.length > keyName.length) {
                const preceding = searchName[searchName.length - keyName.length - 1]
                if (preceding === ' ' || preceding === '的' || preceding === '之') {
                  matches.push([keyName.length, item])
                }
              }
            }
            if (matches.length === 0 && hasCategorizedItems) {
              for (const [keyName, item] of scopedEntries) {
                if (keyName.length < 2 || !CJK_CHAR_RE.test(keyName)) continue
                if (
                  searchName.startsWith(keyName) &&
                  searchName.length > keyName.length &&
                  /\s/u.test(searchName[keyName.length]) &&
                  searchName.slice(keyName.length).trim().length > 0
                ) {
                  matches.push([keyName.length, item])
                }
              }
            }
            if (matches.length > 0) {
              const longest = Math.max(...matches.map(([length]) => length))
              const longestItems = matches.filter(([length]) => length === longest).map(([, item]) => item)
              const dims = new Set(longestItems.map((item) => `${item.width}x${item.height}`))
              if (dims.size === 1) {
                const chosen = longestItems[0]
                return { width: chosen.width, height: chosen.height, source: chosen.source }
              }
            }
          }
        } else {
          for (const head of magicEnglishHeadCandidates(searchName)) {
            const matches = []
            for (const [keyName, item] of scopedEntries) {
              if (CJK_CHAR_RE.test(keyName)) continue
              if (isMap && this.preferApiDimensions && keyName === 'map' && head !== 'map') continue
              if (head === keyName || (head.endsWith(keyName) && head.length > keyName.length && head[head.length - keyName.length - 1] === ' ')) {
                matches.push([keyName.length, item])
              }
            }
            if (matches.length > 0) {
              const longest = Math.max(...matches.map(([length]) => length))
              const longestItems = matches.filter(([length]) => length === longest).map(([, item]) => item)
              const dims = new Set(longestItems.map((item) => `${item.width}x${item.height}`))
              if (dims.size === 1) {
                const chosen = longestItems[0]
                return { width: chosen.width, height: chosen.height, source: chosen.source }
              }
              return null
            }
          }
        }
      }
    }
    return null
  }

  snapshot() {
    return {
      schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION,
      ...(this.preferApiDimensions ? { strictKnownItems: true } : {}),
      items: Object.fromEntries([...this.items].map(([key, value]) => [key, { ...value }])),
      categories: Object.fromEntries([...this.categories].map(([key, value]) => [key, { ...value }]))
    }
  }
}

export function loadServerFootprintCatalog({ serverId = 'cn', gameVersion = activeSeason(serverId)?.patch || CRAFTING_SEASON_BASELINE.patch } = {}) {
  if (!['cn', 'international'].includes(serverId)) throw new Error('无效的占位目录服务器')
  if (serverId === 'cn') return loadBundledFootprintCatalog(seasonAsset(serverId, 'footprints', bundledCatalogPath), gameVersion)
  const file = seasonAsset(serverId, 'footprints', path.resolve(moduleDir, '../../assets/item-footprints.international.json'))
  const empty = { schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION, categories: [], items: [] }
  try {
    const metadata = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (metadata.server !== serverId || metadata.locale !== 'en' || metadata.compatibilityMode !== 'known-items-only') return empty
    return loadBundledFootprintCatalog(file, gameVersion)
  } catch { return empty }
}

export let itemFootprintRegistry = new ItemFootprintRegistry()

// 模式切换会重启进程；初始化时替换整个目录，所有 ESM 消费者共享本服实时尺寸。
export function configureItemFootprintRegistry(options) {
  itemFootprintRegistry = new ItemFootprintRegistry(loadServerFootprintCatalog(options))
  return itemFootprintRegistry
}
