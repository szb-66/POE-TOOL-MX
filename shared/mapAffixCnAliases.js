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

const LEADING_NUMBER_PREFIX_RE = /^([+-]?\(?[+-]?\d+(?:\.\d+)?(?:\s*[—–-]\s*[+-]?\d+(?:\.\d+)?)?\)?%?\s*)/
const SAFE_FOLLOWING_START_RE = /^(?:$|[\s+\-(（#\d])/

/**
 * 每组严格限定在已核实的国服 3.30.0 官方双译 / 实时 API 差异 / 同构“怪物↔怪物的”地图词缀集合。
 * - anchor:
 *   - 'exact': 整行精确相等才生成别名
 *   - 'start': 必须位于词缀行首且其后紧跟空白/数值/符号/行尾，杜绝匹配“巡逻怪物的伤害提高”等长前缀词缀
 *   - 'leadingNumber': 必须位于行首或紧跟前导数值（如 "+42% 怪物的暴击伤害加成"）
 * - template:
 *   - 带 '#' 的整句模板，供 expandCnMapAffixAliasesForTerm 在子串匹配器中走精确形状匹配（shape(mod) === shape(term)），
 *     杜绝无 '#' 子串误杀其他词缀；null 表示短语本身全库无碰撞可直接展开。
 * - regexFallback:
 *   - 当最短纯汉字片段无法同时覆盖组内双文案时，提供供游戏内仓库正则使用的最短安全回退正则。
 */
export const CN_MAP_AFFIX_EQUIVALENT_GROUPS = Object.freeze([
  // 一、官方双译与实时 API / 历史同义词 / 错译实锤等价组
  Object.freeze({
    id: 'monster_more_life',
    terms: Object.freeze(['怪物生命总增', '怪物的生命总增']),
    anchor: 'start',
    template: '{term} #%'
  }),
  Object.freeze({
    id: 'monster_poison_on_hit',
    terms: Object.freeze(['被怪物击中时中毒', '怪物击中时造成中毒']),
    anchor: 'exact',
    template: '{term}'
  }),
  Object.freeze({
    id: 'player_spell_suppression_prevented',
    terms: Object.freeze(['玩家阻挡被压制的法术伤害量', '玩家阻挡被压制的法术伤害']),
    anchor: 'start',
    template: null
  }),
  Object.freeze({
    id: 'monster_all_damage_ailments',
    terms: Object.freeze([
      '所有怪物的伤害都可以点燃、冻结和感电',
      '所有怪物的伤害都可以点燃、冰冻和感电'
    ]),
    anchor: 'exact',
    template: '{term}'
  }),
  Object.freeze({
    id: 'monster_penetrate_elemental_resistances',
    terms: Object.freeze(['召唤生物的伤害穿透', '怪物伤害穿透', '怪物的伤害穿透']),
    anchor: 'start',
    template: '{term} #% 元素抗性'
  }),

  // 二、同构“怪物 / 怪物的”受控等价组
  Object.freeze({
    id: 'monster_increased_damage',
    terms: Object.freeze(['怪物伤害提高', '怪物的伤害提高']),
    anchor: 'start',
    template: '{term} #%',
    regexFallback: '怪物的?伤害提高'
  }),
  Object.freeze({
    id: 'monster_attack_speed',
    terms: Object.freeze(['怪物攻击速度加快', '怪物的攻击速度加快']),
    anchor: 'start',
    template: '{term} #%'
  }),
  Object.freeze({
    id: 'monster_cast_speed',
    terms: Object.freeze(['怪物施法速度加快', '怪物的施法速度加快']),
    anchor: 'start',
    template: '{term} #%'
  }),
  Object.freeze({
    id: 'monster_movement_speed',
    terms: Object.freeze(['怪物移动速度加快', '怪物的移动速度加快']),
    anchor: 'start',
    template: '{term} #%'
  }),
  Object.freeze({
    id: 'monster_crit_chance',
    terms: Object.freeze(['怪物暴击率提高', '怪物的暴击率提高']),
    anchor: 'start',
    template: '{term} #%'
  }),
  Object.freeze({
    id: 'monster_crit_multiplier',
    terms: Object.freeze(['怪物暴击伤害加成', '怪物的暴击伤害加成']),
    anchor: 'leadingNumber',
    template: '+#% {term}'
  }),
  Object.freeze({
    id: 'monster_area_of_effect',
    terms: Object.freeze(['怪物效果区域的扩大', '怪物的效果区域扩大']),
    anchor: 'start',
    template: '{term} #%'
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
      continue
    }

    if (group.anchor === 'leadingNumber') {
      const prefixMatch = LEADING_NUMBER_PREFIX_RE.exec(trimmed)
      const prefix = prefixMatch ? prefixMatch[1] : ''
      const rest = trimmed.slice(prefix.length)
      const hit = group.sortedTerms.find((term) => rest === term)
      if (!hit) continue
      for (const alt of group.terms) {
        if (alt !== hit) pushAlias(`${prefix}${alt}`)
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

/**
 * 为无法由单个纯汉字子串同时覆盖双文案的词缀返回受控兼容回退正则。
 */
export function resolveCnMapRegexFallback(value, defaultFallback) {
  const cleaned = normalizeSpaces(value)
  for (const group of NORMALIZED_GROUPS) {
    if (group.regexFallback && group.terms.includes(cleaned)) {
      return group.regexFallback
    }
  }
  return defaultFallback
}
