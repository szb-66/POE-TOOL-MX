import { toSimplifiedChinese } from '../localization/opencc.js'
import { statNumber, statVariantApplies } from '../localization/statVariants.js'

const CJK_RE = /[\u3400-\u9fff]/u
const UNUSED_ENTRY_RE = /^\[(?:DNT|DO NOT USE|UNUSED)\]|(?:\(NOT CURRENTLY USED\)|\[DNT\]|\[UNUSED\])$/i
const PLACEHOLDER_RE = /\{(\d*)(?::([^}]+))?\}|#/g
const NUMBER_CAPTURE_RE = '([+-]?\\d+(?:\\.\\d+)?)'
const NUMBER_IN_TEXT_RE = /[+-]?\d+(?:\.\d+)?/g

const NON_ITEM_STAT_TABLES = new Set([
  'monster_stat_descriptions',
  'skill_stat_descriptions',
  'active_skill_gem_stat_descriptions',
  'gem_stat_descriptions',
  'minion_skill_stat_descriptions',
  'advanced_mod_stat_descriptions'
])

const ITEM_PREFIX_TRANSLATIONS = Object.freeze([
  { en: 'Blight-ravaged ', cn: '菌潮灭绝', tw: '凋落蔓延的' },
  { en: 'Blighted ', cn: '菌潮', tw: '凋落的' },
  { en: 'Synthesised ', cn: '忆境', tw: '追憶' },
  { en: 'Superior ', cn: '精良的', tw: '精良的' },
  { en: 'Foulborn ', cn: '秽生', tw: '穢生' },
  { en: 'Vestigial ', cn: '退化', tw: '殘存' },
  { en: 'Anomalous ', cn: '异常', tw: '異常' },
  { en: 'Divergent ', cn: '分歧', tw: '分歧' },
  { en: 'Phantasmal ', cn: '魅影', tw: '幻影' },
  { en: 'Replica ', cn: '仿品', tw: '贗品' }
])

function normalizeTableName(table) {
  return String(table || '')
    .replace(/^.*[/\\]/, '')
    .replace(/\.(?:datc?64|csd)$/i, '')
    .toLowerCase()
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function displayText(value) {
  const str = String(value || '')
  if (!str) return ''
  if (!str.includes('\\') && !str.includes('[') && !str.includes('<')) return str
  return str
    .replace(/<<[^>]+>>/g, '')
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/<[^<>]+>\{\{([^{}]*)\}\}/g, '$1')
    .replace(/<[^<>]+>\{([^{}]*)\}/g, '$1')
    .replace(/\[([^\]|]+)\|([^\]]*)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
}

function compact(value) {
  const str = String(value || '')
  if (!str) return ''
  const cleaned = /[\u200b-\u200d\ufeff]/.test(str) ? str.replace(/[\u200b-\u200d\ufeff]/gu, '') : str
  const trimmed = cleaned.trim()
  if (!trimmed) return ''
  return /[\r\n\t\v\f\u00a0\u3000]| {2,}/.test(trimmed) ? trimmed.replace(/\s+/g, ' ').trim() : trimmed
}

function visibleText(value) {
  const rendered = displayText(value)
  if (!rendered) return ''
  if (!rendered.includes('\n') && !rendered.includes('\r')) return compact(rendered)
  return rendered.split(/\r?\n/).map(compact).join('\n').trim()
}

function numericPatternKey(value) {
  return compact(value)
    .replace(PLACEHOLDER_RE, '#')
    .replace(NUMBER_IN_TEXT_RE, '#')
    .replace(/[+-]#/g, '#')
    .toLowerCase()
}

function placeholderSignature(value) {
  return [...String(value || '').matchAll(PLACEHOLDER_RE)]
    .map((m) => (m[1] === '' || m[1] == null ? '#' : m[1]))
    .sort()
    .join(',')
}

function tablePriority(entry) {
  const table = normalizeTableName(entry?.table)
  if (entry?.kind === 'stat') {
    if (table === 'stat_descriptions') return 100
    if (NON_ITEM_STAT_TABLES.has(table)) return 20
    return 90
  }
  if (table === 'clientstrings') return 80
  if (table === 'baseitemtypes' || table === 'words' || table === 'passiveskills' || table === 'activeskills' || table === 'grantedeffects') return 75
  if (table === 'characterpanelstats' || table === 'mercenarysupports') return 65
  return 50
}

const RELEVANT_DAT_TABLES = new Set([
  'baseitemtypes',
  'words',
  'passiveskills',
  'activeskills',
  'grantedeffects',
  'mercenarysupports',
  'clientstrings',
  'characterpanelstats',
  'atlasexiles',
  'elderguardians',
  'miniondoublingstattypes',
  'itemclasses',
  'alternatequalitytypes',
  'expeditionfactions',
  'worldareas',
  'monstervarieties',
  'achievementitems',
  'heistjobs',
  'characters',
  'npcs'
])

const SCOPED_DAT_TABLES = new Set([
  'flavourtext',
  'remindertext',
  'mods'
])

function normalizeQuoteAndSpace(value) {
  return visibleText(value)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim()
}

function stripOuterParens(value) {
  const trimmed = String(value || '').trim()
  const match = trimmed.match(/^[（(]([\s\S]+)[）)]$/u)
  return match ? match[1].trim() : trimmed
}

function resolveRawLocaleText(entry, locale) {
  if (!entry) return ''
  const raw = locale === 'tw' ? entry.tw : entry.cn
  if (!raw) return ''
  const text = visibleText(raw)
  return text && CJK_RE.test(text) ? text : ''
}

function finalizeLocaleText(cn, tw, locale) {
  if (locale === 'cn') {
    if (cn) return cn
    if (tw) return toSimplifiedChinese(tw, { from: 'tw', to: 'cn' })
    return ''
  }
  if (locale === 'tw') {
    return tw || cn || ''
  }
  return ''
}

function compileNumericTemplate(enText) {
  const text = compact(enText)
  if (!text || (!text.includes('#') && !text.includes('{'))) return null
  const parts = []
  const tokens = []
  let cursor = 0
  let sequential = 0
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    parts.push(escapeRegExp(text.slice(cursor, match.index)))
    const prevChar = match.index > 0 ? text[match.index - 1] : ''
    if (prevChar === '+' || prevChar === '-') {
      // 允许模板写成 +{0} / -{0} 时同样匹配不带符号或相反符号的挂单文本，且不吞掉前导非符号字符
      const escapedSignLen = prevChar === '+' ? 2 : 1
      parts[parts.length - 1] = parts[parts.length - 1].slice(0, -escapedSignLen)
      parts.push('[+-]?(\\d+(?:\\.\\d+)?)')
    } else {
      parts.push(NUMBER_CAPTURE_RE)
    }
    const indexed = match[0] !== '#' && match[1] !== ''
    tokens.push({ key: indexed ? Number(match[1]) : sequential++, format: match[2] || '' })
    cursor = match.index + match[0].length
  }
  parts.push(escapeRegExp(text.slice(cursor)))
  if (!tokens.length || /[{}]/.test(text.replace(PLACEHOLDER_RE, ''))) return null
  return {
    expression: new RegExp(`^${parts.join('')}$`, 'iu'),
    tokens
  }
}

function renderTemplate(templateText, values) {
  let sequential = 0
  let failed = false
  const out = templateText.replace(PLACEHOLDER_RE, (token, key, format) => {
    const indexed = token !== '#' && key !== '' && key !== undefined
    const value = values.get(indexed ? Number(key) : sequential++)
    if (value == null) {
      failed = true
      return token
    }
    const strVal = String(value)
    return format?.includes('+') && !/^[+-]/.test(strVal) ? `+${strVal}` : strVal
  })
  return failed ? '' : out
}

function shortenSupportName(raw, locale) {
  const text = compact(raw)
  if (!text) return ''
  if (locale === 'cn') {
    return text.replace(/(?:[（(]辅[）)]|辅助)$/u, '').trim() || text
  }
  if (locale === 'tw') {
    return text.replace(/(?:[（(]輔[）)]|輔助)$/u, '').trim() || text
  }
  return text.replace(/\s+Support$/i, '').trim() || text
}

/**
 * 宿主侧高性能国际服挂单汉化器：
 * - 直接基于 LocalizationService 已验签的词库条目构建，不受已激活旧云端分析规则包覆盖；
 * - 解决主词库与 monster/skill 词库冲突导致的英文回退（如 Cannot be Frozen）；
 * - 完整支持数值模板、枚举/选项模板（禁断之火/禁断之肉/涂油/星团珠宝/辅助与技能赋予等）与多行回退。
 */
export function createListingLocalizer(entries = []) {
  const exactByEn = new Map() // exactEn -> Array<{ cn, tw, priority, table, id }>
  const exactByEnLower = new Map() // lowerEn -> Array<{ cn, tw, priority, table, id }>
  const numericBuckets = new Map() // patternKey -> Array<{ en, cn, tw, priority, entry, compiled }>
  const baseTypesByEn = new Map() // lowerEn -> Array<{ id, cn, tw, table }>
  const wordsByEn = new Map() // lowerEn -> { cn, tw, priority }
  const flavourByEn = new Map() // normalizedLowerEn -> { cn, tw, priority }
  const reminderByEn = new Map() // normalizedLowerEn -> { cn, tw, priority }
  const modNamesByEn = new Map() // lowerEn -> { cn, tw, priority }
  const requirementTemplatesByEn = new Map() // lowerEn -> { cn, tw, priority }
  const requirementTermsByEn = new Map() // lowerEn -> { cn, tw, priority }

  const nameTables = {
    passive: new Map(),
    support: new Map(),
    supportShort: new Map(),
    skill: new Map(),
    citadel: new Map(),
    elderGuardian: new Map(),
    ringRadius: new Map(),
    minionDoubling: new Map()
  }

  const templateOverrides = new Map() // canonical template id -> { cn, tw }

  const putBestName = (map, enKey, cn, tw, priority = 0) => {
    const key = compact(enKey).toLowerCase()
    if (!key) return
    const existing = map.get(key)
    if (!existing || priority > existing.priority) {
      map.set(key, {
        cn: cn || existing?.cn || '',
        tw: tw || existing?.tw || '',
        priority
      })
    } else if ((!existing.cn && cn) || (!existing.tw && tw)) {
      map.set(key, {
        cn: existing.cn || cn || '',
        tw: existing.tw || tw || '',
        priority: existing.priority
      })
    }
  }

  const pushExact = (enKey, record) => {
    let list = exactByEn.get(enKey)
    if (!list) {
      list = []
      exactByEn.set(enKey, list)
    }
    list.push(record)

    const lower = enKey.toLowerCase()
    let lowerList = exactByEnLower.get(lower)
    if (!lowerList) {
      lowerList = []
      exactByEnLower.set(lower, lowerList)
    }
    lowerList.push(record)
  }

  const indexSingleItem = (en, cn, tw, entry, priority, table) => {
    if (!en || en.length > 4096) return
    if (!cn && !tw) return

    const hasPlaceholder = en.includes('{') || en.includes('#')
    if (hasPlaceholder) {
      const key = numericPatternKey(en)
      if (!key) return
      let bucket = numericBuckets.get(key)
      if (!bucket) {
        bucket = []
        numericBuckets.set(key, bucket)
      }
      bucket.push({ en, cn, tw, priority, table, entry, compiled: undefined })
      return
    }

    pushExact(en, { cn, tw, priority, table, id: entry.id })
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!entry || !entry.en || !entry.table || !entry.id) continue
    if (entry.kind !== 'dat' && entry.kind !== 'stat') continue
    if (UNUSED_ENTRY_RE.test(String(entry.en))) continue

    const table = normalizeTableName(entry.table)
    const isScopedTable = entry.kind === 'dat' && SCOPED_DAT_TABLES.has(table)
    if (entry.kind === 'dat' && !RELEVANT_DAT_TABLES.has(table) && !isScopedTable) continue
    const en = visibleText(entry.en)
    if (!en) continue
    const cn = resolveRawLocaleText(entry, 'cn')
    const tw = resolveRawLocaleText(entry, 'tw')
    if (!cn && !tw) continue
    const priority = tablePriority(entry)

    // 独立专表索引（风味文本、词缀说明、前后缀名），不混入通用词缀精确匹配表，避免污染主词缀翻译
    if (isScopedTable) {
      if (table === 'flavourtext' && entry.field === 'Text') {
        putBestName(flavourByEn, normalizeQuoteAndSpace(en), cn, tw, 100)
        if (en.includes('\n')) {
          const enLines = en.split('\n')
          const cnLines = cn ? cn.split('\n') : []
          const twLines = tw ? tw.split('\n') : []
          if (cnLines.length === enLines.length || twLines.length === enLines.length) {
            for (let lineIdx = 0; lineIdx < enLines.length; lineIdx += 1) {
              const lineEn = normalizeQuoteAndSpace(enLines[lineIdx])
              const lineCn = cnLines.length === enLines.length ? cnLines[lineIdx] : ''
              const lineTw = twLines.length === enLines.length ? twLines[lineIdx] : ''
              if (lineEn && (lineCn || lineTw)) {
                putBestName(flavourByEn, lineEn, lineCn, lineTw, 80)
              }
            }
          }
        }
      } else if (table === 'remindertext' && entry.field === 'Text') {
        putBestName(reminderByEn, normalizeQuoteAndSpace(en), cn, tw, 100)
        const innerEn = stripOuterParens(normalizeQuoteAndSpace(en))
        if (innerEn && innerEn !== normalizeQuoteAndSpace(en)) {
          putBestName(reminderByEn, innerEn, cn ? stripOuterParens(cn) : '', tw ? stripOuterParens(tw) : '', 90)
        }
      } else if (table === 'mods' && entry.field === 'Name') {
        putBestName(modNamesByEn, en, cn, tw, 100)
      }
      continue
    }

    // 1. 专项名称表索引（用于枚举/选项占位符回填）
    if (entry.kind === 'dat') {
      if (table === 'heistjobs' && entry.field === 'Name') {
        putBestName(requirementTermsByEn, en, cn, tw, 100)
      } else if (table === 'characters' && entry.field === 'Name') {
        putBestName(requirementTermsByEn, en, cn, tw, 95)
      } else if (table === 'npcs' && (entry.field === 'Name' || entry.field === 'ShortName')) {
        putBestName(requirementTermsByEn, en, cn, tw, entry.field === 'Name' ? 90 : 85)
      }
      if (table === 'passiveskills' && entry.field === 'Name') {
        putBestName(nameTables.passive, en, cn, tw, 100)
      } else if (table === 'activeskills' && entry.field === 'DisplayedName') {
        putBestName(nameTables.skill, en, cn, tw, 100)
      } else if (
        (table === 'grantedeffects' && entry.field === 'SupportName')
        || (table === 'baseitemtypes' && entry.field === 'Name' && /^Metadata\/Items\/Gems\/SupportGem/.test(entry.id))
      ) {
        const prio = table === 'grantedeffects' ? 100 : 90
        putBestName(nameTables.support, en, cn, tw, prio)
        const shortEn = shortenSupportName(en, 'en')
        if (shortEn) {
          putBestName(nameTables.supportShort, shortEn, shortenSupportName(cn, 'cn'), shortenSupportName(tw, 'tw'), prio)
        }
      } else if (table === 'mercenarysupports' && entry.field === 'Name') {
        putBestName(nameTables.supportShort, en, shortenSupportName(cn, 'cn'), shortenSupportName(tw, 'tw'), 80)
      } else if (table === 'atlasexiles' && entry.field === 'CitadelName') {
        putBestName(nameTables.citadel, en, cn, tw, 100)
      } else if (table === 'elderguardians' && entry.field === 'Name') {
        putBestName(nameTables.elderGuardian, en, cn, tw, 100)
      } else if (table === 'miniondoublingstattypes' && entry.field === 'Name') {
        putBestName(nameTables.minionDoubling, en, cn, tw, 100)
      } else if (table === 'clientstrings' && entry.field === 'Text') {
        if (/^JewelRadius(?:Small|Medium|Large|VeryLarge|Massive)$/.test(entry.id)) {
          putBestName(nameTables.ringRadius, en, cn, tw, 100)
        } else if (entry.id === 'StatDescripotionTreeExpansionJewelGrantedSmallStat') {
          templateOverrides.set('clusterSmallGrant', { cn, tw })
        } else if (entry.id === 'ModGrantsSupportEffectWithLevel') {
          templateOverrides.set('socketedSupport', { cn, tw })
        } else if (entry.id === 'ItemDisplayBuiltInSupport') {
          templateOverrides.set('builtInSupport', { cn, tw })
        } else if (entry.id === 'ModGrantsEffectWithLevel') {
          templateOverrides.set('grantsEffectLevel', { cn, tw })
        } else if (entry.id === 'ModGrantsEffect') {
          templateOverrides.set('grantsEffect', { cn, tw })
        } else if (entry.id === 'BrequelGraftSkillString') {
          templateOverrides.set('usesLevel', { cn, tw })
        }
        if (en.includes('{0}') && /(?:Level|Requires|in\s+\{)/i.test(en)) {
          putBestName(requirementTemplatesByEn, en, cn, tw, 100)
        }
      } else if (table === 'baseitemtypes' && entry.field === 'Name') {
        const lower = en.toLowerCase()
        let list = baseTypesByEn.get(lower)
        if (!list) {
          list = []
          baseTypesByEn.set(lower, list)
        }
        list.push({ id: entry.id, cn, tw, table })
      } else if (table === 'words' && (entry.field === 'Text2' || entry.field === 'Text')) {
        const prio = entry.field === 'Text2' ? 100 : 80
        putBestName(wordsByEn, en, cn, tw, prio)
      }
    } else if (entry.kind === 'stat' && table === 'stat_descriptions') {
      if (en === 'Allocates {0} if you have the matching modifier on Forbidden Flame') {
        templateOverrides.set('forbiddenFlame', { cn, tw })
      } else if (en === 'Allocates {0} if you have the matching modifier on Forbidden Flesh') {
        templateOverrides.set('forbiddenFlesh', { cn, tw })
      } else if (en === 'Allocates {0}') {
        templateOverrides.set('allocates', { cn, tw })
      } else if (en.toLowerCase() === '1 added passive skill is {0}') {
        templateOverrides.set('addedPassiveIs', { cn, tw })
      } else if (entry.id === 'local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash') {
        templateOverrides.set('impossibleEscape', { cn, tw })
      } else if (entry.id === 'map_contains_citadel' && en === 'Map contains {0}') {
        templateOverrides.set('mapContainsCitadel', { cn, tw })
      } else if (entry.id === 'map_elder_boss_variation' && en === 'Map is occupied by {0}') {
        templateOverrides.set('mapOccupiedBy', { cn, tw })
      } else if (entry.id === 'local_jewel_variable_ring_radius_value' && en === 'Only affects Passives in {0} Ring') {
        templateOverrides.set('threadOfHope', { cn, tw })
      } else if (entry.id === 'maximum_number_of_X_minion_type_doubled') {
        templateOverrides.set('minionDoubling', { cn, tw })
      }
    }

    // 2. 精确与数值模板索引（含多行拆分）
    indexSingleItem(en, cn, tw, entry, priority, table)
    if (en.includes('\n')) {
      const enLines = en.split('\n')
      const cnLines = cn ? cn.split('\n') : []
      const twLines = tw ? tw.split('\n') : []
      for (let lineIdx = 0; lineIdx < enLines.length; lineIdx += 1) {
        const lineEn = enLines[lineIdx]
        if (!lineEn) continue
        const sig = placeholderSignature(lineEn)
        const lineCn = cnLines.length === enLines.length && placeholderSignature(cnLines[lineIdx]) === sig ? cnLines[lineIdx] : ''
        const lineTw = twLines.length === enLines.length && placeholderSignature(twLines[lineIdx]) === sig ? twLines[lineIdx] : ''
        if (lineCn || lineTw) {
          indexSingleItem(lineEn, lineCn, lineTw, entry, priority - 2, table)
        }
      }
    }
  }

  const lookupName = (tableKey, rawName, locale) => {
    const key = compact(rawName).toLowerCase()
    if (!key) return ''
    const resolveHit = (hit) => (hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : '')
    if (tableKey === 'support') {
      const shortHit = resolveHit(nameTables.supportShort.get(key))
      if (shortHit) return shortHit
      const fullHit = resolveHit(nameTables.support.get(key) || nameTables.support.get(`${key} support`))
      if (fullHit) return shortenSupportName(fullHit, locale)
      return ''
    }
    const hit = resolveHit(nameTables[tableKey]?.get(key))
    if (hit) return hit
    if (tableKey === 'skill') {
      // 技能名偶尔带 " Skill" 后缀
      const stripped = key.replace(/\s+skill$/i, '').trim()
      if (stripped !== key) {
        const strippedHit = resolveHit(nameTables.skill.get(stripped))
        if (strippedHit) return strippedHit
      }
    }
    return ''
  }

  const pickTemplate = (key, fallbackCn, fallbackTw, locale) => {
    const override = templateOverrides.get(key)
    const resolved = override ? finalizeLocaleText(override.cn, override.tw, locale) : ''
    if (resolved) return resolved
    return locale === 'tw' ? fallbackTw : fallbackCn
  }

  const pickBestFromList = (list, locale, { tables = null, ids = null } = {}) => {
    if (!Array.isArray(list) || !list.length) return ''
    const tableSet = tables?.length ? new Set(tables.map(normalizeTableName)) : null
    const idSet = ids?.length ? new Set(ids) : null
    let best = null
    for (let i = 0; i < list.length; i += 1) {
      const rec = list[i]
      if (tableSet && !tableSet.has(rec.table)) continue
      if (idSet && !idSet.has(rec.id)) continue
      const hasDirect = locale === 'tw' ? Boolean(rec.tw) : Boolean(rec.cn)
      if (!rec.cn && !rec.tw) continue
      const score = rec.priority + (hasDirect ? 2 : 0)
      if (!best || score > best.score) {
        best = { rec, score }
      }
    }
    return best ? finalizeLocaleText(best.rec.cn, best.rec.tw, locale) : ''
  }

  const tryNumericTemplate = (text, locale, { tables = null, ids = null } = {}) => {
    const key = numericPatternKey(text)
    const bucket = numericBuckets.get(key)
    if (!bucket?.length) return ''
    const tableSet = tables?.length ? new Set(tables.map(normalizeTableName)) : null
    const idSet = ids?.length ? new Set(ids) : null
    let best = null

    for (let i = 0; i < bucket.length; i += 1) {
      const item = bucket[i]
      if (tableSet && !tableSet.has(item.table)) continue
      if (idSet && !idSet.has(item.entry?.id ?? item.id)) continue
      if (!item.cn && !item.tw) continue
      if (item.compiled === undefined) {
        item.compiled = compileNumericTemplate(item.en)
      }
      if (!item.compiled) continue
      const match = text.match(item.compiled.expression)
      if (!match) continue

      const values = new Map()
      let valid = true
      for (let t = 0; t < item.compiled.tokens.length; t += 1) {
        const rawVal = match[t + 1]
        if (statNumber(rawVal) === null) {
          valid = false
          break
        }
        const tokenKey = item.compiled.tokens[t].key
        const prev = values.get(tokenKey)
        if (prev != null && prev !== rawVal) {
          valid = false
          break
        }
        values.set(tokenKey, rawVal)
      }
      if (!valid) continue

      const variantScore = statVariantApplies(item.entry, values)
      if (variantScore === false) continue

      const targetTemplate = finalizeLocaleText(item.cn, item.tw, locale)
      if (!targetTemplate) continue
      const rendered = renderTemplate(targetTemplate, values)
      if (!rendered || rendered === text) continue
      const hasDirect = locale === 'tw' ? Boolean(item.tw) : Boolean(item.cn)
      const score = item.priority + (variantScore === true ? 5 : 0) + (hasDirect ? 2 : 0)
      if (!best || score > best.score) {
        best = { val: rendered, score }
      }
    }
    return best ? best.val : ''
  }

  const tryTextPlaceholderTemplates = (text, locale, translateInner) => {
    // 1. 禁断之肉 / 禁断之火（Forbidden Flame / Forbidden Flesh）
    let match = text.match(/^Allocates\s+(.+?)\s+if you have the matching modifier on Forbidden Flame$/i)
    if (match) {
      const passive = lookupName('passive', match[1], locale)
      if (passive) {
        const tpl = pickTemplate('forbiddenFlame', '禁断之火上有匹配的词缀则配置 {0}', '若禁忌烈焰上有符合的詞綴，配置 {0}', locale)
        return tpl.replace(/\{0?\}|#/g, passive)
      }
    }
    match = text.match(/^Allocates\s+(.+?)\s+if you have the matching modifier on Forbidden Flesh$/i)
    if (match) {
      const passive = lookupName('passive', match[1], locale)
      if (passive) {
        const tpl = pickTemplate('forbiddenFlesh', '禁断之肉上有匹配的词缀则配置 {0}', '若禁忌血肉上有符合的詞綴，配置 {0}', locale)
        return tpl.replace(/\{0?\}|#/g, passive)
      }
    }

    // 2. 项链涂油 / 枯疫传奇 / 妄想症 / 熔炉天赋配置：Allocates <Notable>
    match = text.match(/^Allocates\s+(.+)$/i)
    if (match) {
      const passive = lookupName('passive', match[1], locale)
      if (passive) {
        const tpl = pickTemplate('allocates', '配置 {0}', '配置 {0}', locale)
        return tpl.replace(/\{0?\}|#/g, passive)
      }
    }

    // 3. 星团珠宝大点：1 Added Passive Skill is <Notable>
    match = text.match(/^1\s+Added\s+Passive\s+Skill\s+is\s+(.+)$/i)
    if (match) {
      const passive = lookupName('passive', match[1], locale)
      if (passive) {
        const tpl = pickTemplate('addedPassiveIs', '其中 1 个增加的天赋为{0}', '1 個附加天賦為{0}', locale)
        return tpl.replace(/\{0?\}|#/g, passive)
      }
    }

    // 4. 星团珠宝小天赋递归翻译：Added Small Passive Skills (also )?grant: <Mod>
    match = text.match(/^Added Small Passive Skills\s+(also\s+)?grant:\s*([\s\S]+)$/i)
    if (match) {
      const isAlso = Boolean(match[1])
      const innerRaw = match[2].trim()
      const innerTranslated = translateInner(innerRaw)
      if (innerTranslated && innerTranslated !== innerRaw) {
        const tpl = isAlso
          ? (locale === 'tw' ? '附加的小型天賦也給予：{0}' : '增加的小天赋还获得：{0}')
          : pickTemplate('clusterSmallGrant', '增加的小天赋获得：{0}', '附加的小型天賦給予：{0}', locale)
        return tpl.replace(/\{0?\}|#/g, innerTranslated)
      }
    }

    // 5. 插槽宝石辅助：Socketed Gems are Supported by Level <N> <Support>
    match = text.match(/^Socketed Gems are Supported by Level\s+(\d+)\s+(.+)$/i)
    if (match) {
      const support = lookupName('support', match[2], locale)
      if (support) {
        const tpl = pickTemplate('socketedSupport', '镶嵌的宝石被 {1} 级 {0} 辅助', '插槽中的寶石被等級 {1} 的 {0} 輔助', locale)
        return tpl.replace(/\{1\}/g, match[1]).replace(/\{0\}/g, support)
      }
    }

    // 6. 内置辅助：Supported by Level <N> <Support>
    match = text.match(/^Supported by Level\s+(\d+)\s+(.+)$/i)
    if (match) {
      const support = lookupName('support', match[2], locale)
      if (support) {
        if (match[1] === '1') {
          const tpl = pickTemplate('builtInSupport', '被等级 1 的{0}辅助', '被等級 1 的{0}輔助', locale)
          return tpl.replace(/\{0\}/g, support)
        }
        return locale === 'tw' ? `被等級 ${match[1]} 的 ${support} 輔助` : `被等级 ${match[1]} 的 ${support} 辅助`
      }
    }

    // 7. 赋予主动技能：Grants Level <N> <Skill>( Skill)?
    match = text.match(/^Grants Level\s+(\d+)\s+(.+?)(?:\s+Skill)?$/i)
    if (match) {
      const skill = lookupName('skill', match[2], locale)
      if (skill) {
        const tpl = pickTemplate('grantsEffectLevel', '赋予 {1} 级 {0}', '賦予等級 {1} 的 {0}', locale)
        const base = tpl.replace(/\{1\}/g, match[1]).replace(/\{0\}/g, skill)
        return /\s+Skill$/i.test(text) && !/技能$/.test(base) ? `${base}技能` : base
      }
    }

    // 8. 赋予技能：Grants <Skill>( Skill)?
    match = text.match(/^Grants\s+(.+?)(?:\s+Skill)?$/i)
    if (match) {
      const skill = lookupName('skill', match[1], locale)
      if (skill) {
        const tpl = pickTemplate('grantsEffect', '赋予 {0}', '賦予 {0}', locale)
        return tpl.replace(/\{0\}/g, skill)
      }
    }

    // 9. 使用等级技能：Uses level <N> <Skill>
    match = text.match(/^Uses level\s+(\d+)\s+(.+)$/i)
    if (match) {
      const skill = lookupName('skill', match[2], locale)
      if (skill) {
        const tpl = pickTemplate('usesLevel', '使用等级 {1} 的 {0}', '使用等級 {1} 的 {0}', locale)
        return tpl.replace(/\{1\}/g, match[1]).replace(/\{0\}/g, skill)
      }
    }

    // 10. 装备时触发技能：Triggers? Level <N> <Skill> when Equipped
    match = text.match(/^Triggers?\s+Level\s+(\d+)\s+(.+?)\s+when Equipped$/i)
    if (match) {
      const skill = lookupName('skill', match[2], locale)
      if (skill) {
        return locale === 'tw'
          ? `裝備時觸發等級 ${match[1]} 的 ${skill}`
          : `装备时触发 ${match[1]} 级${skill}`
      }
    }

    // 11. 所有指定技能宝石等级：+N to Level of all <Skill> Gems
    match = text.match(/^([+-]?\d+)\s+to Level of all\s+(.+?)\s+Gems$/i)
    if (match) {
      const skill = lookupName('skill', match[2], locale)
      if (skill) {
        return locale === 'tw'
          ? `所有 ${skill} 寶石等級 ${match[1]}`
          : `所有 ${skill} 技能石等级 ${match[1]}`
      }
    }

    // 12. 不可能之逃脱：Passive Skills in Radius of <Keystone> can be Allocated...
    match = text.match(/^Passive Skills in Radius of\s+(.+?)\s+can be Allocated(?:\nwithout being connected to your tree(?:\nPassage)?)?$/i)
    if (match) {
      const passive = lookupName('passive', match[1], locale)
      if (passive) {
        const tpl = pickTemplate(
          'impossibleEscape',
          '{0}范围内的天赋无需连接天赋树即可配置',
          '範圍內 {0} 的天賦無需連接天賦樹即可配置',
          locale
        )
        return tpl.replace(/\{0?\}|#/g, passive)
      }
    }

    // 13. 希望之线：Only affects Passives in <Radius> Ring
    match = text.match(/^Only affects Passives in\s+(.+?)\s+Ring$/i)
    if (match) {
      const radius = lookupName('ringRadius', match[1], locale)
      if (radius) {
        const tpl = pickTemplate('threadOfHope', '仅影响{0}环内的天赋', '僅影響{0}環內的天賦', locale)
        return tpl.replace(/\{0?\}|#/g, radius)
      }
    }

    // 14. 势力地图 / 裂界守卫地图
    match = text.match(/^Map contains\s+(.+)$/i)
    if (match) {
      const citadel = lookupName('citadel', match[1], locale)
      if (citadel) {
        const tpl = pickTemplate('mapContainsCitadel', '地图包含 {0}', '地圖包含 {0}', locale)
        return tpl.replace(/\{0?\}|#/g, citadel)
      }
    }
    match = text.match(/^Map is occupied by\s+(.+)$/i)
    if (match) {
      const guardian = lookupName('elderGuardian', match[1], locale)
      if (guardian) {
        const tpl = pickTemplate('mapOccupiedBy', '地图被{0}占据', '地圖被{0}佔據', locale)
        return tpl.replace(/\{0?\}|#/g, guardian)
      }
    }

    // 15. 召唤物上限翻倍
    match = text.match(/^Maximum number of\s+(.+?)\s+is Doubled\nCannot have Minions other than\s+(.+)$/i)
    if (match && match[1].toLowerCase() === match[2].toLowerCase()) {
      const minion = lookupName('minionDoubling', match[1], locale)
      if (minion) {
        const tpl = pickTemplate('minionDoubling', '{0}的数量上限翻倍\n无法拥有除{0}以外的召唤生物', '{0}的數量上限加倍\n無法擁有除{0}以外的召喚物', locale)
        return tpl.replace(/\{0?\}|#/g, minion)
      }
    }

    return ''
  }

  const cache = new Map()
  const CACHE_LIMIT = 4000

  function localizeSingleBlock(rawText, locale, { tables = null, ids = null, depth = 0 } = {}) {
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return rawText

    if (tables?.length === 1) {
      const onlyTable = normalizeTableName(tables[0])
      if (onlyTable === 'flavourtext') {
        const hit = flavourByEn.get(normalizeQuoteAndSpace(text).toLowerCase())
        return hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : ''
      }
      if (onlyTable === 'remindertext') {
        return localizeReminderText(text, { locale })
      }
      if (onlyTable === 'mods') {
        const hit = modNamesByEn.get(compact(text).toLowerCase())
        return hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : ''
      }
    }

    // 1. 精确匹配（区分大小写优先，再大小写不敏感）
    const exactHit = pickBestFromList(exactByEn.get(text), locale, { tables, ids })
      || pickBestFromList(exactByEnLower.get(text.toLowerCase()), locale, { tables, ids })
    if (exactHit) return exactHit

    // 2. 数值占位符模板匹配
    const numericHit = tryNumericTemplate(text, locale, { tables, ids })
    if (numericHit) return numericHit

    // 3. 枚举/名称/递归占位符模板匹配（不限定 tables 时生效）
    if (!tables?.length && !ids?.length && depth < 2) {
      const textHit = tryTextPlaceholderTemplates(text, locale, (inner) => (
        localizeMod(inner, { locale, depth: depth + 1 })
      ))
      if (textHit) return textHit
    }

    return ''
  }

  function localizeMod(rawText, { locale = 'cn', tables = null, ids = null, depth = 0 } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text

    const useCache = !tables?.length && !ids?.length && depth === 0
    const cacheKey = useCache ? `${locale}\0${text}` : ''
    if (useCache && cache.has(cacheKey)) return cache.get(cacheKey)

    let translated = localizeSingleBlock(text, locale, { tables, ids, depth })
    if (!translated && text.includes('\n')) {
      const lines = text.split('\n')
      let changed = false
      const mapped = lines.map((line) => {
        const hit = localizeSingleBlock(line, locale, { tables, ids, depth: depth + 1 })
        if (hit && hit !== line) {
          changed = true
          return hit
        }
        return line
      })
      if (changed) translated = mapped.join('\n')
    }

    const finalText = translated || text
    if (useCache) {
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value)
      cache.set(cacheKey, finalText)
    }
    return finalText
  }

  function localizeBaseType(rawText, { locale = 'cn', ids = null } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text

    const lookupDirect = (candidate) => {
      const list = baseTypesByEn.get(candidate.toLowerCase())
      if (!list?.length) return ''
      if (ids?.length) {
        const idSet = new Set(ids)
        const exact = list.find((item) => idSet.has(item.id) && (item.cn || item.tw))
        if (exact) return finalizeLocaleText(exact.cn, exact.tw, locale)
      }
      const unique = [...new Set(list.map((item) => finalizeLocaleText(item.cn, item.tw, locale)).filter(Boolean))]
      if (unique.length === 1) return unique[0]
      if (unique.length > 1) {
        const stripped = [...new Set(unique.map((v) => v.replace(/\s*[（(][^()（）]+[）)]$/u, '').trim()).filter(Boolean))]
        if (stripped.length === 1) return stripped[0]
        const exactBase = stripped.find((s) => unique.includes(s))
        if (exactBase) return exactBase
        return unique[0]
      }
      return ''
    }

    const direct = lookupDirect(text)
    if (direct) return direct

    // 处理带显示前缀或地图阶级后缀的底材名（例如 Superior / Synthesised / Blighted / (Tier 16)）
    let remaining = text
    let tierSuffix = ''
    const tierMatch = remaining.match(/\s*\(Tier\s+(\d+)\)$/i)
    if (tierMatch) {
      remaining = remaining.slice(0, tierMatch.index).trim()
      tierSuffix = locale === 'tw' ? `（${tierMatch[1]}階）` : `（${tierMatch[1]}阶）`
    }

    const prefixParts = []
    let matchedPrefix = true
    while (matchedPrefix) {
      matchedPrefix = false
      for (const spec of ITEM_PREFIX_TRANSLATIONS) {
        if (remaining.toLowerCase().startsWith(spec.en.toLowerCase())) {
          prefixParts.push(locale === 'tw' ? spec.tw : spec.cn)
          remaining = remaining.slice(spec.en.length).trim()
          matchedPrefix = true
          break
        }
      }
    }

    if (prefixParts.length || tierSuffix) {
      const baseTranslated = lookupDirect(remaining)
        || (remaining.toLowerCase() === 'map' ? (locale === 'tw' ? '地圖' : '地图') : '')
      if (baseTranslated) {
        return `${prefixParts.join('')}${baseTranslated}${tierSuffix}`
      }
    }

    return text
  }

  function localizeName(rawText, { locale = 'cn' } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text
    const hit = wordsByEn.get(text.toLowerCase())
    const hitText = hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : ''
    if (hitText) return hitText
    // 尝试剥离 Foulborn / Replica 前缀
    for (const spec of ITEM_PREFIX_TRANSLATIONS) {
      if (text.toLowerCase().startsWith(spec.en.toLowerCase())) {
        const rest = text.slice(spec.en.length).trim()
        const restHit = wordsByEn.get(rest.toLowerCase())
        const restText = restHit ? finalizeLocaleText(restHit.cn, restHit.tw, locale) : ''
        if (restText) {
          const prefix = locale === 'tw' ? spec.tw : spec.cn
          return `${prefix}${restText}`
        }
      }
    }
    return text
  }

  function localizeFlavourText(lines, { locale = 'cn' } = {}) {
    const list = Array.isArray(lines) ? lines : [lines]
    if (!list.length || locale === 'en' || !['cn', 'tw'].includes(locale)) return list
    const joined = list.map((line) => visibleText(line)).filter(Boolean).join('\n')
    if (!joined || CJK_RE.test(joined)) return list

    const wholeHit = flavourByEn.get(normalizeQuoteAndSpace(joined).toLowerCase())
    const wholeText = wholeHit ? finalizeLocaleText(wholeHit.cn, wholeHit.tw, locale) : ''
    if (wholeText) {
      return wholeText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    }

    let changed = false
    const mapped = list.map((line) => {
      const normalized = normalizeQuoteAndSpace(line).toLowerCase()
      const hit = normalized ? flavourByEn.get(normalized) : null
      const translated = hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : ''
      if (translated && translated !== line) {
        changed = true
        return translated
      }
      return line
    })
    return changed ? mapped : list
  }

  function localizeReminderText(rawText, { locale = 'cn' } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text

    const normalized = normalizeQuoteAndSpace(text)
    const directHit = reminderByEn.get(normalized.toLowerCase())
    if (directHit) {
      const translated = finalizeLocaleText(directHit.cn, directHit.tw, locale)
      if (translated) return translated
    }
    const hadParens = /^[（(][\s\S]+[）)]$/u.test(normalized)
    const inner = stripOuterParens(normalized)
    const innerHit = reminderByEn.get(inner.toLowerCase()) || reminderByEn.get(`(${inner})`.toLowerCase())
    if (innerHit) {
      const translated = finalizeLocaleText(innerHit.cn, innerHit.tw, locale)
      if (translated) {
        if (hadParens && !/^[（(][\s\S]+[）)]$/u.test(translated)) {
          return `（${translated}）`
        }
        if (!hadParens && /^[（(][\s\S]+[）)]$/u.test(translated)) {
          return stripOuterParens(translated)
        }
        return translated
      }
    }
    return text
  }

  function localizeModName(rawText, { locale = 'cn' } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text
    const hit = modNamesByEn.get(compact(text).toLowerCase())
    const translated = hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : ''
    return translated || text
  }

  function localizeRequirementTemplate(rawText, { locale = 'cn' } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text
    const hit = requirementTemplatesByEn.get(compact(text).toLowerCase())
    const translated = hit ? finalizeLocaleText(hit.cn, hit.tw, locale) : ''
    return translated || text
  }

  function localizeRequirementTerm(rawText, { locale = 'cn' } = {}) {
    if (!rawText || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawText || '')
    const text = visibleText(rawText)
    if (!text || CJK_RE.test(text)) return text
    const direct = requirementTermsByEn.get(compact(text).toLowerCase())
    const directText = direct ? finalizeLocaleText(direct.cn, direct.tw, locale) : ''
    if (directText) return directText
    const fallback = pickBestFromList(exactByEn.get(text), locale, { tables: ['heistjobs', 'characters', 'npcs', 'clientstrings'] })
      || pickBestFromList(exactByEnLower.get(text.toLowerCase()), locale, { tables: ['heistjobs', 'characters', 'npcs', 'clientstrings'] })
    return fallback || text
  }

  function localizeModTag(rawTag, { locale = 'cn' } = {}) {
    if (!rawTag || locale === 'en' || !['cn', 'tw'].includes(locale)) return String(rawTag || '')
    const text = visibleText(rawTag)
    if (!text || CJK_RE.test(text)) return text
    const spaced = text.replace(/_/g, ' ').trim()
    const hit = pickBestFromList(exactByEn.get(spaced), locale, { tables: ['clientstrings', 'words'] })
      || pickBestFromList(exactByEnLower.get(spaced.toLowerCase()), locale, { tables: ['clientstrings', 'words'] })
    return hit || text
  }

  return {
    entryCount: entries.length,
    localizeMod,
    localizeBaseType,
    localizeName,
    localizeFlavourText,
    localizeReminderText,
    localizeModName,
    localizeRequirementTemplate,
    localizeRequirementTerm,
    localizeModTag
  }
}
