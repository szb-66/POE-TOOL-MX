/**
 * Purpose: 受控国服地图/契约蓝图/海图词缀中文等价别名单一真相源（纯数据/纯函数，无宿主依赖，可随云端分析规则包热更）。
 * Inputs: 地图显式词缀原文、筛选词条或正则语料变体。
 * Outputs: 受边界约束的等价中文别名列表，避免宽泛模糊匹配造成误杀（如“巡逻怪物的伤害提高”/“符纹怪物的生命总增”）。
 */

export const MAP_ROLLING_ITEM_CATEGORIES = Object.freeze([
  '异界地图',
  '地图',
  '海图',
  '契约',
  '蓝图',
  '裂隙之石'
])

const MAP_ROLLING_CATEGORY_SET = new Set(MAP_ROLLING_ITEM_CATEGORIES)

const SAFE_FOLLOWING_START_RE = /^(?:$|[\s+\-(（#\d])/

/**
 * 每组严格限定在已核实的国服官方 3.30.0f GGPK / 腾讯国服实时 API / 3.30.0b→3.30.0f 官方译名实证双文案，
 * 不为第三方汉化补丁改字做额外适配。
 * - anchor:
 *   - 'exact': 整行精确相等才生成别名
 *   - 'start': 必须位于词缀行首且其后紧跟空白/数值/符号/行尾，杜绝匹配“符纹怪物的生命总增”等长前缀词缀
 * - template:
 *   - 带 '#' 的整句模板，供 expandCnMapAffixAliasesForTerm 在子串匹配器中走精确形状匹配（shape(mod) === shape(term)），
 *     杜绝无 '#' 子串误杀其他词缀；null 表示短语本身全库无碰撞可直接展开。
 */
export const CN_MAP_AFFIX_EQUIVALENT_GROUPS = Object.freeze([
  // 1) 官方 3.30.0f GGPK & 实时国服 API 中 map_monsters_life_+% 与 map_watchstone_monsters_life_+%_final 双 stat 并存
  Object.freeze({
    id: 'monster_more_life',
    terms: Object.freeze(['怪物生命总增', '怪物的生命总增']),
    anchor: 'start',
    template: '{term} #%'
  }),
  // 2) 官方 3.30.0f GGPK & 实时国服 API 中 map_monsters_poison_on_hit 与 map_monsters_global_poison_on_hit 双 stat 并存
  Object.freeze({
    id: 'monster_poison_on_hit',
    terms: Object.freeze(['被怪物击中时中毒', '怪物击中时造成中毒']),
    anchor: 'exact',
    template: '{term}'
  }),
  // 3) 官方 GGPK 与实时国服 API explicit.stat_286947568 文案差异
  Object.freeze({
    id: 'player_spell_suppression_prevented',
    terms: Object.freeze(['玩家阻挡被压制的法术伤害量', '玩家阻挡被压制的法术伤害']),
    anchor: 'start',
    template: null
  }),
  // 4) 官方 3.30.0b → 3.30.0f 译名演进
  Object.freeze({
    id: 'monster_all_damage_ailments',
    terms: Object.freeze([
      '所有怪物的伤害都可以点燃、冻结和感电',
      '所有怪物的伤害都可以点燃、冰冻和感电'
    ]),
    anchor: 'exact',
    template: '{term}'
  })
])

const NORMALIZED_GROUPS = CN_MAP_AFFIX_EQUIVALENT_GROUPS.map((group) => {
  const sortedTerms = [...group.terms].sort((left, right) => right.length - left.length)
  const templateShapes = group.template
    ? new Map(group.terms.map((term) => [term, group.template.replace('{term}', term)]))
    : null
  return Object.freeze({
    ...group,
    sortedTerms: Object.freeze(sortedTerms),
    templateShapes
  })
})

function normalizeSpaces(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function shapeNumeric(value) {
  return normalizeSpaces(value)
    .replace(/(\d+(?:\.\d+)?)\(\d+(?:\.\d+)?\s*[—–-]\s*\d+(?:\.\d+)?\)/g, '$1')
    .replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
}

export function isMapRollingItemCategory(category) {
  return MAP_ROLLING_CATEGORY_SET.has(String(category || '').trim())
}

/**
 * 查询筛选词条（如黑/白名单/必出词缀）所属的受控等价组，返回同组全部原始短语（含自身）。
 */
export function getCnMapAffixEquivalentTerms(term) {
  const cleaned = normalizeSpaces(term)
  if (!cleaned) return []
  const shaped = shapeNumeric(cleaned)
  for (const group of NORMALIZED_GROUPS) {
    if (group.terms.includes(cleaned)) {
      return [...group.terms]
    }
    if (group.templateShapes) {
      for (const templateText of group.templateShapes.values()) {
        if (shapeNumeric(templateText) === shaped) {
          return [...group.terms]
        }
      }
    }
  }
  return []
}

/**
 * 展开筛选词条的受控等价中文匹配项。
 * 带碰撞风险的词组返回带 '#' 的整句模板，确保 JS/Python 走精确形状匹配（shape === shape）而零误杀。
 */
export function expandCnMapAffixAliasesForTerm(term) {
  const cleaned = normalizeSpaces(term)
  if (!cleaned) return []
  const shaped = shapeNumeric(cleaned)
  const out = []
  const seen = new Set([cleaned])

  const pushUnique = (value) => {
    if (!value || seen.has(value)) return
    seen.add(value)
    out.push(value)
  }

  for (const group of NORMALIZED_GROUPS) {
    let matchedTerm = ''
    if (group.terms.includes(cleaned)) {
      matchedTerm = cleaned
    } else if (group.templateShapes) {
      for (const [candidate, templateText] of group.templateShapes.entries()) {
        if (shapeNumeric(templateText) === shaped) {
          matchedTerm = candidate
          break
        }
      }
    }
    if (!matchedTerm) continue

    for (const alt of group.terms) {
      if (alt === matchedTerm) continue
      if (group.template) {
        pushUnique(group.template.replace('{term}', alt))
      } else {
        pushUnique(alt)
      }
    }
  }

  return out
}

/**
 * 为单条实际地图显式词缀原文生成受严格边界约束的等价别名（保留原句数值与空格）。
 */
export function generateCnMapModTextAliases(modText) {
  const raw = String(modText ?? '')
  const trimmed = raw.trim()
  if (!trimmed) return []

  const aliases = []
  const seen = new Set([raw, trimmed])
  const pushAlias = (candidate) => {
    if (!candidate || seen.has(candidate)) return
    seen.add(candidate)
    aliases.push(candidate)
  }

  for (const group of NORMALIZED_GROUPS) {
    if (group.anchor === 'exact') {
      const hit = group.sortedTerms.find((term) => trimmed === term)
      if (!hit) continue
      for (const alt of group.terms) {
        if (alt !== hit) pushAlias(alt)
      }
      continue
    }

    if (group.anchor === 'start') {
      const hit = group.sortedTerms.find((term) => (
        trimmed.startsWith(term) && SAFE_FOLLOWING_START_RE.test(trimmed.slice(term.length))
      ))
      if (!hit) continue
      const suffix = trimmed.slice(hit.length)
      for (const alt of group.terms) {
        if (alt !== hit) pushAlias(`${alt}${suffix}`)
      }
    }
  }

  return aliases
}

/**
 * 幂等为地图/契约蓝图/海图类物品的显式词缀补齐 itemInfo.modTextAliases（保留已有别名，不改动 explicitMods）。
 * 严禁对非地图类物品生效。
 */
export function enrichMapItemModTextAliases(itemInfo) {
  if (!itemInfo || typeof itemInfo !== 'object') return itemInfo
  if (!isMapRollingItemCategory(itemInfo.category)) return itemInfo
  const explicitMods = Array.isArray(itemInfo.explicitMods) ? itemInfo.explicitMods : []
  if (!explicitMods.length) return itemInfo

  const targetMap = itemInfo.modTextAliases && typeof itemInfo.modTextAliases === 'object'
    ? itemInfo.modTextAliases
    : {}
  let mutated = false

  for (const mod of explicitMods) {
    if (typeof mod !== 'string' || !mod) continue
    const extra = generateCnMapModTextAliases(mod)
    if (!extra.length) continue
    const existing = Array.isArray(targetMap[mod]) ? targetMap[mod] : []
    const merged = [...existing]
    let changed = false
    for (const alias of extra) {
      if (!merged.includes(alias)) {
        merged.push(alias)
        changed = true
      }
    }
    if (changed) {
      targetMap[mod] = merged
      mutated = true
    }
  }

  if (mutated && itemInfo.modTextAliases !== targetMap) {
    itemInfo.modTextAliases = targetMap
  }
  return itemInfo
}

/**
 * 为国服仓库正则语料展开受控等价变体（复用同一边界锚定规则）。
 */
export function expandCnMapRegexVariants(variants) {
  const list = Array.isArray(variants) ? variants : []
  const out = []
  const seen = new Set()
  const push = (value) => {
    if (typeof value !== 'string' || !value || seen.has(value)) return
    seen.add(value)
    out.push(value)
  }

  for (const variant of list) {
    push(variant)
    for (const alias of generateCnMapModTextAliases(variant)) {
      push(alias)
    }
  }
  return out
}
