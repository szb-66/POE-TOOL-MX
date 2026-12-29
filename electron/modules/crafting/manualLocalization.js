import { seasonAsset } from '../season.js'
import fs from 'node:fs'
import { findEldritchPair, translateAffixPattern } from './crossServerMap.js'

const CN_PRICE_CHECK_CATALOG_URL = seasonAsset('cn', 'trade', new URL('../priceCheck/catalog.json', import.meta.url))
const POB_COMPAT_URL = seasonAsset('cn', 'pob', new URL('../../assets/pob-export/compatibility.json', import.meta.url))
let cachedDefaultCnCatalog = null
let cachedAnointedEnToCn = null

function getDefaultCnTradeCatalog() {
  if (cachedDefaultCnCatalog !== null) return cachedDefaultCnCatalog
  try {
    cachedDefaultCnCatalog = JSON.parse(fs.readFileSync(CN_PRICE_CHECK_CATALOG_URL, 'utf8'))
  } catch {
    cachedDefaultCnCatalog = undefined
  }
  return cachedDefaultCnCatalog || null
}

function getAnointedNotableEnToCn() {
  if (cachedAnointedEnToCn !== null) return cachedAnointedEnToCn
  const map = new Map()
  try {
    const compat = JSON.parse(fs.readFileSync(POB_COMPAT_URL, 'utf8'))
    for (const list of [compat?.data?.anointed, compat?.data?.keystones]) {
      for (const entry of Array.isArray(list) ? list : []) {
        const en = String(entry?.en || '').trim()
        const zh = String(entry?.zh || '').trim()
        if (en && zh && !map.has(en.toLowerCase())) {
          map.set(en.toLowerCase(), zh)
        }
      }
    }
  } catch {
    // Fallback gracefully when compatibility dictionary is unavailable
  }
  cachedAnointedEnToCn = map
  return map
}

const CJK_RE = /[\u3400-\u9fff]/u
const RANGE_OR_VALUE_RE = /([+-]?)\((\s*[+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\s*)\)|([+-]?\d+(?:\.\d+)?)|([+-]?)#/g

export const CRAFTING_TAG_LABELS = Object.freeze({
  attribute: '属性',
  mana: '魔力',
  damage: '伤害',
  physical: '物理',
  attack: '攻击',
  elemental: '元素',
  fire: '火焰',
  cold: '冰霜',
  lightning: '闪电',
  speed: '速度',
  life: '生命',
  critical: '暴击',
  gem: '宝石',
  chaos: '混沌',
  ailment: '异常状态',
  caster: '施法',
  minion: '召唤生物',
  curse: '诅咒',
  defences: '防御',
  evasion: '闪避值',
  energy_shield: '能量护盾',
  aura: '光环',
  armour: '护甲',
  resistance: '抗性',
  drop: '掉落',
  meta: '元工艺',
  remove: '移除',
  enchantment: '附魔',
  socket: '插槽'
})

export const BASE_STAT_LABELS = Object.freeze({
  Armour: '护甲',
  'Evasion Rating': '闪避值',
  'Energy Shield': '能量护盾',
  Ward: '结界',
  'Physical Damage': '物理伤害',
  'Elemental Damage': '元素伤害',
  'Chaos Damage': '混沌伤害',
  'Critical Strike Chance': '攻击暴击率',
  'Attacks per Second': '每秒攻击次数',
  'Chance to Block': '格挡几率',
  'Weapon Range': '武器范围',
  'Movement Speed': '移动速度',
  Portal: '传送门',
  'Area Level': '区域等级'
})

export const CRAFTING_RESOURCE_LABELS = Object.freeze({
  'Chaos Orb': '混沌石',
  'Orb of Alchemy': '点金石',
  'Orb of Augmentation': '增幅石',
  'Exalted Orb': '崇高石',
  'Orb of Alteration': '改造石',
  'Orb of Transmutation': '蜕变石',
  'Regal Orb': '富豪石',
  "Gemcutter's Prism": '宝石匠的棱镜',
  'Vaal Orb': '瓦尔宝珠',
  'Divine Orb': '神圣石',
  'Sacred Orb': '崇神石',
  'Blessed Orb': '祝福石',
  "Glassblower's Bauble": '玻璃弹珠',
  "Armourer's Scrap": '护甲片',
  'Orb of Scouring': '重铸石',
  'Orb of Annulment': '无效石',
  'Orb of Chance': '机会石',
  'Orb of Fusing': '链接石',
  "Jeweller's Orb": '工匠石',
  'Chromatic Orb': '幻色石',
  'Wild Crystallised Lifeforce': '荒野结晶命能',
  'Vivid Crystallised Lifeforce': '生机结晶命能',
  'Primal Crystallised Lifeforce': '原始结晶命能',
  'Crystallised Rancour': '结晶怨恨',
  'Sacred Crystallised Lifeforce': '神圣结晶命能',
  'Foulborn Orb of Augmentation': '秽生增幅石',
  'Foulborn Regal Orb': '秽生富豪石',
  'Foulborn Exalted Orb': '秽生崇高石',
  'Fracturing Orb': '破溃宝珠',
  'Veiled Chaos Orb': '加密混沌石',
  'Veiled Exalted Orb': '加密崇高石',
  "Hinekora's Lock": '希内科拉之锁',
  'Mirror of Kalandra': '卡兰德之镜',
  "Crusader's Exalted Orb": '圣战者的崇高石',
  "Redeemer's Exalted Orb": '救赎者的崇高石',
  "Hunter's Exalted Orb": '狩猎者的崇高石',
  "Warlord's Exalted Orb": '督军的崇高石',
  'Orb of Dominance': '统御宝珠',
  "Awakener's Orb": '觉醒者之石',
  'Orb of Conflict': '冲突石',
  'Eldritch Chaos Orb': '古灵混沌石',
  'Eldritch Exalted Orb': '古灵崇高石',
  'Eldritch Orb of Annulment': '古灵无效石'
})

const ESSENCE_TIER_LABELS = Object.freeze({
  Whispering: '低语',
  Muttering: '呢喃',
  Weeping: '啼泣',
  Wailing: '哀嚎',
  Screaming: '咆哮',
  Shrieking: '尖啸',
  Deafening: '破空'
})

const ESSENCE_TYPE_LABELS = Object.freeze({
  Anger: '愤怒',
  Anguish: '煎熬',
  Contempt: '轻视',
  Delirium: '谵妄',
  Desolation: '哀恸',
  Doubt: '疑惑',
  Dread: '忌惮',
  Envy: '忌妒',
  Fear: '恐惧',
  Greed: '贪婪',
  Hatred: '憎恨',
  Horror: '极恐',
  Hysteria: '浮夸',
  Insanity: '错乱',
  Loathing: '厌恶',
  Misery: '凄惨',
  Rage: '肆虐',
  Scorn: '傲视',
  Sorrow: '哀惜',
  Spite: '刻毒',
  Suffering: '苦难',
  Torment: '折磨',
  Trickery: '诡计',
  Woe: '悲痛',
  Wrath: '雷霆',
  Zeal: '热情'
})

const HARVEST_TAG_LABELS = Object.freeze({
  fire: '火焰',
  cold: '冰霜',
  lightning: '闪电',
  physical: '物理',
  life: '生命',
  defences: '防御',
  chaos: '混沌',
  attack: '攻击',
  caster: '施法',
  speed: '速度',
  critical: '暴击',
  minion: '召唤生物',
  elemental: '元素',
  attribute: '属性',
  mana: '魔力',
  drop: '掉落'
})

const HARVEST_QUALITY_ENCHANT_LABELS = Object.freeze({
  'enchant a body armour. quality does not increase its defences, grants +1 maximum life per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，最多增加1点生命。',
  'enchant a body armour. quality does not increase its defences, grants +1 maximum mana per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，最多增加1点魔力。',
  'enchant a body armour. quality does not increase its defences, grants +1 strength per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，增加1点力量。',
  'enchant a body armour. quality does not increase its defences, grants +1 dexterity per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，增加1点敏捷。',
  'enchant a body armour. quality does not increase its defences, grants +1 intelligence per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，增加1点智慧。',
  'enchant a body armour. quality does not increase its defences, grants +1% to fire resistance per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，增加1%火焰抗性。',
  'enchant a body armour. quality does not increase its defences, grants +1% to cold resistance per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，增加1%冰霜抗性。',
  'enchant a body armour. quality does not increase its defences, grants +1% to lightning resistance per 2% quality': '附魔一件护甲。品质不会增加其防御，品质每增加2%，增加1%闪电抗性。',
  'enchant a melee weapon. quality does not increase its physical damage, has +0.1 metres to weapon range per 10% quality': '附魔一件近战武器。品质不会增加其物理伤害，品质每增加10%，武器范围增加 0.1 米',
  'enchant a weapon. quality does not increase its physical damage, grants 1% increased area of effect per 4% quality': '附魔一件武器。品质不会增加其物理伤害，品质每增加4%，效果区域增加1%',
  'enchant a weapon. quality does not increase its physical damage, grants 1% increased accuracy per 2% quality': '附魔一件武器。品质不会增加其物理伤害，品质每增加2%，精度增加1%',
  'enchant a weapon. quality does not increase its physical damage, has 1% increased attack speed per 8% quality': '附魔一件武器。品质不会增加其物理伤害，品质每增加8%，攻击速度增加1%',
  'enchant a weapon. quality does not increase its physical damage, has 1% increased critical strike chance per 4% quality': '附魔一件武器。品质不会增加其物理伤害，品质每增加4%，暴击率增加1%',
  'enchant a weapon. quality does not increase its physical damage, grants 1% increased elemental damage per 2% quality': '附魔一件武器。品质不会增加其物理伤害，品质每增加2%，元素伤害增加1%'
})

const BUILTIN_EXTRA_AFFIX_EN_TO_CN = Object.freeze({
  'trigger a socketed spell on using a skill, with a # second cooldown': '使用技能时触发一个插入的法术，冷却时间 # 秒',
  'spells triggered this way have #% more cost': '通过这种方式触发的法术消耗总增 #%',
  'minions deal #% increased damage': '召唤生物的伤害提高 #%',
  'minions deal # increased damage': '召唤生物的伤害提高 #%',
  '#% increased minion damage': '召唤生物伤害提高 #%',
  '# increased minion damage': '召唤生物伤害提高 #%',
  'minions have #% increased attack and cast speed': '召唤生物的攻击和施法速度加快 #%',
  'minions have # increased attack and cast speed': '召唤生物的攻击和施法速度加快 #%',
  'minions have #% increased attack speed': '召唤生物的攻击速度加快 #%',
  'minions have # increased attack speed': '召唤生物的攻击速度加快 #%',
  'minions have #% increased cast speed': '召唤生物的施法速度加快 #%',
  'minions have # increased cast speed': '召唤生物的施法速度加快 #%',
  '# to level of all spell skill gems': '所有法术主动技能石等级 +#',
  '# to level of all minion skill gems': '所有召唤生物主动技能石等级 +#',
  '# to level of all fire spell skill gems': '所有火焰法术技能石等级 +#',
  '# to level of all cold spell skill gems': '所有冰霜法术技能石等级 +#',
  '# to level of all lightning spell skill gems': '所有闪电法术技能石等级 +#',
  '# to level of all chaos spell skill gems': '所有混沌法术技能石等级 +#',
  '# to level of all physical spell skill gems': '所有物理法术技能石等级 +#',
  '#% to global critical strike multiplier': '+#% 全域暴击伤害加成',
  '# to global critical strike multiplier': '+#% 全域暴击伤害加成',
  // 正负共用同一 stat ID 的常见词缀明确极性兜底（杜绝加速译减速/减伤译增伤）
  '#% increased action speed': '行动速度加快 #%',
  '#% reduced action speed': '行动速度减慢 #%',
  '#% increased movement speed': '移动速度加快 #%',
  '#% reduced movement speed': '移动速度减慢 #%',
  '#% increased cooldown recovery rate': '冷却回复速度加快 #%',
  '#% reduced cooldown recovery rate': '冷却回复速度减慢 #%',
  '#% reduced mana cost of skills': '技能魔力消耗降低 #%',
  '#% increased mana cost of skills': '技能魔力消耗提高 #%',
  '#% reduced damage taken': '承受伤害降低 #%',
  '#% increased damage taken': '承受伤害提高 #%',
  '#% increased mana burn rate': '魔力燃烧速度加快 #%',
  '#% reduced mana burn rate': '魔力燃烧速度减慢 #%',
  // 3.30 哀恸精华新词缀离线简中兜底
  '#% increased attack and cast speed for each enemy within # metres, up to a maximum of #%': '{1} 米范围内每有一个敌人，攻击和施法速度提高 {0}%，最多提高上限为 {2}%',
  '#% increased movement speed for each enemy within # metres, up to a maximum of #%': '{1} 米范围内每有一个敌人，移动速度提高 {0}%，最多提高上限为 {2}%',
  '#% increased global defences if there are no defence modifiers on other equipped items': '如果装备的其他物品没有防御词缀，全局防御提高 #%',
  '# to level of socketed gems while there is a single gem socketed in this item': '当此物品只插槽中了一颗宝石时，插槽中宝石的等级 +#',
  '#% of armour applies to fire, cold and lightning damage taken from hits if you have blocked recently': '若你近期格挡过，则 #% 的护甲也作用于受到的火焰、冰霜和闪电伤害',
  '#% chance to deal double damage against enemies for each type of ailment you have inflicted on them': '你对敌人施加的每种异常状态，都使你对他们造成双倍伤害的几率增加 #%',
  'left ring slot: skills supported by unleash have # to maximum number of seals': '左戒指槽：受释出辅助的技能的封印上限 +#',
  'right ring slot: shockwave has # to cooldown uses': '右戒指槽：震地波的冷却使用次数 +#',
  // 庄园品质附魔双行词缀离线简中兜底
  'quality does not increase physical damage': '品质不提高物理伤害',
  'quality does not increase defences': '品质不提高防御属性',
  'grants #% increased elemental damage per #% quality': '每 {1}% 品质使元素伤害提高 {0}%',
  'grants # to maximum life per #% quality': '每 {1}% 品质 {+0} 最大生命',
  'grants # to maximum mana per #% quality': '每 {1}% 品质 {+0} 最大魔力',
  'grants # to strength per #% quality': '每 {1}% 品质 {+0} 力量',
  'grants # to dexterity per #% quality': '每 {1}% 品质 {+0} 敏捷',
  'grants # to intelligence per #% quality': '每 {1}% 品质 {+0} 智慧',
  'grants #% to fire resistance per #% quality': '每 {1}% 品质 {+0}% 火焰抗性',
  'grants #% to cold resistance per #% quality': '每 {1}% 品质 {+0}% 冰霜抗性',
  'grants #% to lightning resistance per #% quality': '每 {1}% 品质 {+0}% 闪电抗性',
  'grants #% increased area of effect per #% quality': '每 {1}% 品质使效果区域扩大 {0}%',
  'grants #% increased accuracy per #% quality': '每 {1}% 品质使命中值提高 {0}%',
  '#% increased attack speed per #% quality': '每 {1}% 品质使攻击速度加快 {0}%',
  'has #% increased attack speed per #% quality': '每 {1}% 品质使攻击速度加快 {0}%',
  '#% increased critical strike chance per #% quality': '每 {1}% 品质使暴击率提高 {0}%',
  'has #% increased critical strike chance per #% quality': '每 {1}% 品质使暴击率提高 {0}%',
  '# metre to weapon range per #% quality': '每 {1}% 品质使武器范围 {+0} 米',
  '# metres to weapon range per #% quality': '每 {1}% 品质使武器范围 {+0} 米'
})

const tradeCatalogIndexCache = new WeakMap()

function hasCjk(value) {
  return CJK_RE.test(String(value || ''))
}

function cleanPatternKey(text = '') {
  return String(text || '')
    .replace(/\(?[+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]#/g, '#')
    .replace(/#+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function hashCount(text = '') {
  return (String(text).match(/#/g) || []).length
}

function extractValueTokens(text) {
  const tokens = []
  const source = String(text || '')
  RANGE_OR_VALUE_RE.lastIndex = 0
  let match
  while ((match = RANGE_OR_VALUE_RE.exec(source)) !== null) {
    if (match[2] !== undefined) {
      tokens.push({ sign: match[1] || '', raw: `(${match[2].trim()})`, full: match[0] })
    } else if (match[3] !== undefined) {
      const value = match[3]
      const sign = value.startsWith('+') || value.startsWith('-') ? value[0] : ''
      tokens.push({ sign, raw: sign ? value.slice(1) : value, full: value })
    } else {
      const sign = match[4] || ''
      tokens.push({ sign, raw: '#', full: `${sign}#` })
    }
  }
  return tokens
}

export function translateTemplateWithValues(sourceText, cnTemplate) {
  if (!cnTemplate || !hasCjk(cnTemplate)) return null
  const tokens = extractValueTokens(sourceText)
  const indexedRe = /\{([+-]?)(\d+)\}/g
  if (indexedRe.test(cnTemplate)) {
    indexedRe.lastIndex = 0
    let outOfBounds = false
    const rendered = cnTemplate.replace(indexedRe, (full, templateSign, idxStr) => {
      const token = tokens[Number(idxStr)]
      if (!token) {
        outOfBounds = true
        return full
      }
      const isNegativeRange = /^\(\s*-/.test(token.raw)
      if (templateSign === '+') {
        if (isNegativeRange) return token.raw
        return token.sign === '-' ? `-${token.raw}` : `+${token.raw}`
      }
      if (templateSign === '-') {
        return `-${token.raw}`
      }
      return token.full
    })
    return outOfBounds ? null : rendered
  }
  const hashes = hashCount(cnTemplate)
  if (tokens.length !== hashes) return null
  if (hashes === 0) return cnTemplate
  let index = 0
  return cnTemplate.replace(/([+-]?)#/g, (_full, templateSign) => {
    const token = tokens[index++]
    if (!token) return '#'
    const isNegativeRange = /^\(\s*-/.test(token.raw)
    if (templateSign === '+') {
      if (isNegativeRange) return token.raw
      return token.sign === '-' ? `-${token.raw}` : `+${token.raw}`
    }
    if (templateSign === '-') {
      return `-${token.raw}`
    }
    return token.full
  })
}

function detectEnPolarity(text = '') {
  const lower = String(text || '').toLowerCase()
  const hasPos = /\b(?:increased|more|faster|additional)\b/.test(lower)
  const hasNeg = /\b(?:reduced|less|slower|decreased)\b/.test(lower)
  if (hasPos && !hasNeg) return 1
  if (hasNeg && !hasPos) return -1
  return 0
}

function detectCnPolarity(text = '') {
  const s = String(text || '')
  const hasPos = /加快|提高|增加|延长|总增|额外|更快/.test(s)
  const hasNeg = /减慢|降低|减少|缩短|总降|减缓|更慢/.test(s)
  if (hasPos && !hasNeg) return 1
  if (hasNeg && !hasPos) return -1
  return 0
}

function isOppositePolarity(enText = '', cnText = '') {
  const enPol = detectEnPolarity(enText)
  const cnPol = detectCnPolarity(cnText)
  return enPol !== 0 && cnPol !== 0 && enPol === -cnPol
}

function filterAndSortCnCandidatesForEn(candidates = [], enText = '') {
  const enPol = detectEnPolarity(enText)
  // RT-P1-1: Hard-reject opposite-polarity CN templates instead of letting them leak via soft penalty
  const compatible = enPol !== 0
    ? candidates.filter((cn) => !isOppositePolarity(enText, cn))
    : candidates
  if (compatible.length <= 1) return compatible
  return [...compatible].sort((a, b) => {
    const scoreOf = (cn) => {
      let score = 0
      const cnPol = detectCnPolarity(cn)
      if (enPol !== 0 && cnPol !== 0) {
        score += (enPol === cnPol ? 10 : -10)
      }
      if (/加快|提高|降低|减慢|延长|缩短/.test(cn)) score += 3
      if (/^(?:增加|减少)\s*#/.test(cn)) score -= 2
      if (/位移|印记|诅咒|连结|罪魂/.test(cn) && !/(?:travel|mark|curse|link|tormented)/i.test(enText)) score -= 6
      return score
    }
    return scoreOf(b) - scoreOf(a)
  })
}

function getTradeCatalogEnToCn(catalog) {
  if (!catalog || typeof catalog !== 'object') return null
  const cached = tradeCatalogIndexCache.get(catalog)
  if (cached) return cached
  const index = new Map()
  const pushMapping = (enText, zhList) => {
    const key = cleanPatternKey(enText)
    if (!key || !zhList.length) return
    const ordered = filterAndSortCnCandidatesForEn(zhList, enText)
    if (!ordered.length) return
    let bucket = index.get(key)
    if (!bucket) {
      bucket = []
      index.set(key, bucket)
    }
    for (const zh of ordered) {
      if (!bucket.includes(zh)) bucket.push(zh)
    }
  }
  for (const stat of catalog.stats || []) {
    const label = typeof stat?.label === 'string' ? stat.label.trim() : ''
    const matchers = Array.isArray(stat?.matchers) ? stat.matchers : []
    const negatedSet = new Set(Array.isArray(stat?.negatedMatchers) ? stat.negatedMatchers.map((m) => String(m || '').trim()) : [])
    const refs = Array.isArray(stat?.refs) ? stat.refs : []
    const cleanZh = (raw) => String(raw || '').trim().replace(/\s*(?:\((?:Local|区域)\)|（区域）)\s*$/i, '').trim()

    const normalZhCandidates = []
    const negatedZhCandidates = []
    const pushNormalZh = (raw) => {
      if (typeof raw !== 'string') return
      const trimmed = raw.trim()
      const cleaned = cleanZh(trimmed)
      if (!cleaned || !hasCjk(cleaned) || negatedSet.has(trimmed)) return
      if (!normalZhCandidates.includes(cleaned)) normalZhCandidates.push(cleaned)
    }
    const pushNegatedZh = (raw) => {
      if (typeof raw !== 'string') return
      const trimmed = raw.trim()
      const cleaned = cleanZh(trimmed)
      if (!cleaned || !hasCjk(cleaned) || !negatedSet.has(trimmed)) return
      if (!negatedZhCandidates.includes(cleaned)) negatedZhCandidates.push(cleaned)
    }

    // Prefer official primary CN matcher[0] over label/legacy aliases for normal polarity
    if (matchers.length) pushNormalZh(matchers[0])
    pushNormalZh(label)
    for (const value of matchers.slice(1)) pushNormalZh(value)
    // Collect negated CN matchers (same polarity as negated EN matchers!)
    for (const value of matchers) pushNegatedZh(value)
    for (const value of negatedSet) pushNegatedZh(value)

    if (normalZhCandidates.length) {
      for (const value of [label, ...matchers, ...refs]) {
        if (typeof value !== 'string') continue
        const trimmed = value.trim()
        if (!trimmed || hasCjk(trimmed) || negatedSet.has(trimmed)) continue
        pushMapping(trimmed, normalZhCandidates)
      }
    }

    if (negatedZhCandidates.length) {
      for (const value of [...negatedSet, ...matchers, ...refs]) {
        if (typeof value !== 'string') continue
        const trimmed = value.trim()
        if (!trimmed || hasCjk(trimmed) || !negatedSet.has(trimmed)) continue
        pushMapping(trimmed, negatedZhCandidates)
      }
    }
  }
  tradeCatalogIndexCache.set(catalog, index)
  return index
}

export function translateAffixFallback(text, { eldritch = null, catalog = null, allowLineSplit = true } = {}) {
  const source = String(text ?? '')
  if (!source.trim() || hasCjk(source)) return source

  const pcIndex = getTradeCatalogEnToCn(catalog)
  // RT-P1-1: Always keep default CN trade catalog as fallback when pcIndex misses or lacks same-polarity CN,
  // even when intlCatalog itself contains partial CJK entries (pcIndex.size > 0)!
  const cnCatalog = getDefaultCnTradeCatalog()
  const cnIndex = cnCatalog && cnCatalog !== catalog ? getTradeCatalogEnToCn(cnCatalog) : null

  const translateSingle = (unit) => {
    const trimmed = String(unit || '').trim()
    if (!trimmed || hasCjk(trimmed)) return unit

    const acceptCandidate = (rendered) => {
      if (!rendered || !hasCjk(rendered)) return null
      if (isOppositePolarity(trimmed, rendered)) return null
      return rendered
    }

    if (eldritch) {
      const pair = findEldritchPair({
        ...(eldritch.familyId ? { familyId: eldritch.familyId } : {}),
        ...(eldritch.source ? { source: eldritch.source } : {}),
        effectPattern: trimmed
      })
      if (pair?.cnPattern) {
        const rendered = acceptCandidate(translateTemplateWithValues(trimmed, pair.cnPattern))
        if (rendered) return rendered
      }
    }

    const extraTpl = BUILTIN_EXTRA_AFFIX_EN_TO_CN[cleanPatternKey(trimmed)]
    if (extraTpl) {
      const rendered = acceptCandidate(translateTemplateWithValues(trimmed, extraTpl))
      if (rendered) return rendered
    }

    const lookupInIndex = (idx) => {
      if (!idx) return null
      const templates = idx.get(cleanPatternKey(trimmed)) || []
      for (const template of templates) {
        const rendered = acceptCandidate(translateTemplateWithValues(trimmed, template))
        if (rendered) return rendered
      }
      return null
    }

    const hitCatalog = lookupInIndex(pcIndex)
    if (hitCatalog) return hitCatalog

    const hitCnCatalog = lookupInIndex(cnIndex)
    if (hitCnCatalog) return hitCnCatalog

    const crossMapped = translateAffixPattern(trimmed, 'zh-CN')
    if (crossMapped && hasCjk(crossMapped)) {
      const rendered = acceptCandidate(translateTemplateWithValues(trimmed, crossMapped))
      if (rendered) return rendered
      if (!/[0-9#]/.test(trimmed)) {
        const plain = acceptCandidate(crossMapped.replace(/[+-]?#%?/g, '').replace(/\s{2,}/g, ' ').trim())
        if (plain) return plain
      }
    }

    if (!eldritch) {
      const pair = findEldritchPair({ effectPattern: trimmed })
      if (pair?.cnPattern) {
        const rendered = acceptCandidate(translateTemplateWithValues(trimmed, pair.cnPattern))
        if (rendered) return rendered
      }
    }

    // RT-P2-2: Anointed notable fallback: check CN catalog -> compatibility.json anointed/keystone table -> prefix fallback
    const allocMatch = trimmed.match(/^Allocates\s+(.+)$/i)
    if (allocMatch) {
      const fallbackCnIdx = cnIndex || getTradeCatalogEnToCn(getDefaultCnTradeCatalog())
      const allocHit = lookupInIndex(fallbackCnIdx)
      if (allocHit) return allocHit
      const notableEn = allocMatch[1].trim()
      const notableCn = getAnointedNotableEnToCn().get(notableEn.toLowerCase())
      if (notableCn) return `配置 ${notableCn}`
      return `配置 ${notableEn}`
    }

    return null
  }

  const whole = translateSingle(source)
  if (whole) return whole

  if (allowLineSplit && source.includes('\n')) {
    const lines = source.split(/\r?\n/)
    let changed = false
    const translatedLines = lines.map((line) => {
      const translated = translateSingle(line)
      if (translated && translated !== line) {
        changed = true
        return translated
      }
      return line
    })
    if (changed) return translatedLines.join('\n')
  }

  return source
}

export function translateDisplayTags(tags) {
  if (!Array.isArray(tags) || !tags.length) return tags
  return tags.map((tag) => {
    if (!tag || typeof tag !== 'object') return tag
    const mapped = CRAFTING_TAG_LABELS[tag.id]
    return mapped && mapped !== tag.label ? { ...tag, label: mapped } : tag
  })
}

export function translateResourceName(name, translateWithDictionary = null) {
  const source = String(name ?? '').trim()
  if (!source || hasCjk(source)) return source
  if (translateWithDictionary) {
    const localized = translateWithDictionary(source, { allowFallback: false })
    if (localized && localized !== source && hasCjk(localized)) return localized
  }
  if (CRAFTING_RESOURCE_LABELS[source]) return CRAFTING_RESOURCE_LABELS[source]
  const essenceMatch = source.match(/^(?:(Whispering|Muttering|Weeping|Wailing|Screaming|Shrieking|Deafening)\s+)?Essence of ([A-Za-z]+)$/)
  if (essenceMatch) {
    const tierLabel = essenceMatch[1] ? ESSENCE_TIER_LABELS[essenceMatch[1]] : ''
    const typeLabel = ESSENCE_TYPE_LABELS[essenceMatch[2]]
    if (typeLabel) {
      return tierLabel ? `${typeLabel}之${tierLabel}精华` : `${typeLabel}精华`
    }
  }
  return source
}

export function translateBaseStatLabel(label, translateWithDictionary = null) {
  const source = String(label ?? '').trim()
  if (!source || hasCjk(source)) return source
  if (translateWithDictionary) {
    const localized = translateWithDictionary(source, { allowFallback: false })
    if (localized && localized !== source && hasCjk(localized)) return localized
  }
  return BASE_STAT_LABELS[source] || source
}

export function translateHarvestQualityEffect(text, translateWithDictionary = null) {
  const source = String(text ?? '').trim()
  if (!source || hasCjk(source)) return source
  if (translateWithDictionary) {
    const localized = translateWithDictionary(source, { allowFallback: false })
    if (localized && localized !== source && hasCjk(localized)) return localized
  }
  return HARVEST_QUALITY_ENCHANT_LABELS[source.toLowerCase()] || source
}

export function translateHarvestCraftName(craft, translateWithDictionary = null) {
  if (!craft || typeof craft !== 'object') return ''
  const source = String(craft.name ?? '').trim()
  if (!source || hasCjk(source)) return source
  if (translateWithDictionary) {
    const localized = translateWithDictionary(source, { allowFallback: false })
    if (localized && localized !== source && hasCjk(localized)) return localized
  }
  if (craft.effectKind === 'quality_enchant') {
    const mapped = translateHarvestQualityEffect(craft.params?.qualityEffect || source)
    if (mapped && hasCjk(mapped)) return mapped
  }
  const tagLabel = HARVEST_TAG_LABELS[craft.params?.tag] || craft.params?.tag || ''
  const fromLabel = HARVEST_TAG_LABELS[craft.params?.fromTag] || craft.params?.fromTag || ''
  const toLabel = HARVEST_TAG_LABELS[craft.params?.toTag] || craft.params?.toTag || ''
  switch (craft.effectKind) {
    case 'reforge_tag':
      if (tagLabel) return `重置一件带随机词缀的稀有物品，其中包括一个${tagLabel}词缀`
      break
    case 'reforge_more_likely':
      return '重置一件稀有物品，大概率会得到相同词缀类型'
    case 'reforge_less_likely':
      return '重置一件稀有物品，大概率不会得到相同词缀类型'
    case 'convert_resistance':
      if (fromLabel && toLabel) return `将一个提供${fromLabel}抗性的词缀变为近似位阶，但提供${toLabel}抗性的词缀`
      break
    case 'convert_damage':
      if (fromLabel && toLabel) return `将一个提供${fromLabel}伤害的词缀变为近似位阶，但提供${toLabel}伤害的词缀`
      break
    case 'remove_add_tag':
      if (tagLabel) return `添加一个新的${tagLabel}词缀，并从不受影响的物品中去掉另一个随机词缀`
      break
    case 'reforge_influence':
      return '重置一件带随机词缀的受影响的稀有物品，其中包括一个影响词缀'
    case 'randomize_influence':
      return '随机化受影响的普通物品、魔法物品或稀有物品的影响类型，并使用新的随机词缀重置物品'
    default:
      break
  }
  return source
}

function localizeCosts(costs, ctx) {
  if (!Array.isArray(costs) || !costs.length) return costs
  return costs.map((cost) => {
    if (!cost || typeof cost !== 'object' || !cost.resourceName) return cost
    const localized = ctx.translateResourceName(cost.resourceName)
    return localized && localized !== cost.resourceName
      ? { ...cost, resourceName: localized }
      : cost
  })
}

export function localizeAffixEntry(entry, ctx, { eldritch = null } = {}) {
  if (!entry || typeof entry !== 'object') return entry
  const sourceText = entry.displayText || entry.rolledText || entry.text || ''
  const localizedText = sourceText
    ? ctx.translateAffix(sourceText, { eldritch: eldritch || (entry.familyId && entry.source ? { familyId: entry.familyId, source: entry.source } : null) })
    : ''
  const localizedTierName = entry.tierName ? ctx.translateTierName(entry.tierName) : entry.tierName
  const localizedName = entry.name ? ctx.translateModName(entry.name) : entry.name
  const localizedSourceItemName = entry.sourceItemName ? ctx.translateResourceName(entry.sourceItemName) : entry.sourceItemName
  return {
    ...entry,
    ...(localizedText ? { displayText: localizedText } : {}),
    ...(localizedName && localizedName !== entry.name ? { displayName: localizedName } : {}),
    ...(localizedTierName && localizedTierName !== entry.tierName ? { displayTierName: localizedTierName } : {}),
    ...(localizedSourceItemName && localizedSourceItemName !== entry.sourceItemName ? { displaySourceItemName: localizedSourceItemName } : {}),
    ...(Array.isArray(entry.displayTags) ? { displayTags: translateDisplayTags(entry.displayTags) } : {})
  }
}

export function localizeItemState(state, ctx) {
  if (!state || typeof state !== 'object') return state
  const localizedQualityEffect = state.qualityEffect
    ? translateHarvestQualityEffect(state.qualityEffect, ctx.translateText)
    : state.qualityEffect
  return {
    ...state,
    ...(Array.isArray(state.baseImplicits)
      ? { baseImplicits: state.baseImplicits.map((entry) => localizeAffixEntry(entry, ctx)) }
      : {}),
    ...(Array.isArray(state.implicits)
      ? { implicits: state.implicits.map((line) => (typeof line === 'string' ? ctx.translateAffix(line) : line)) }
      : {}),
    ...(Array.isArray(state.prefixes)
      ? { prefixes: state.prefixes.map((entry) => localizeAffixEntry(entry, ctx)) }
      : {}),
    ...(Array.isArray(state.suffixes)
      ? { suffixes: state.suffixes.map((entry) => localizeAffixEntry(entry, ctx)) }
      : {}),
    ...(state.eldritchImplicits && typeof state.eldritchImplicits === 'object'
      ? {
          eldritchImplicits: {
            exarch: state.eldritchImplicits.exarch
              ? localizeAffixEntry(state.eldritchImplicits.exarch, ctx, {
                  eldritch: { familyId: state.eldritchImplicits.exarch.familyId, source: 'exarch' }
                })
              : null,
            eater: state.eldritchImplicits.eater
              ? localizeAffixEntry(state.eldritchImplicits.eater, ctx, {
                  eldritch: { familyId: state.eldritchImplicits.eater.familyId, source: 'eater' }
                })
              : null
          }
        }
      : {}),
    ...(state.vaalImplicit ? { vaalImplicit: localizeAffixEntry(state.vaalImplicit, ctx) } : {}),
    ...(localizedQualityEffect && localizedQualityEffect !== state.qualityEffect
      ? { displayQualityEffect: localizedQualityEffect }
      : {})
  }
}

export function localizeComputedStats(computedStats, ctx) {
  if (!computedStats || typeof computedStats !== 'object') return computedStats
  const stats = Array.isArray(computedStats.stats)
    ? computedStats.stats.map((row) => {
        if (!row || typeof row !== 'object') return row
        const label = row.label ? translateBaseStatLabel(row.label, ctx.translateText) : row.label
        const displayText = typeof row.displayText === 'string'
          ? row.displayText.replace(/\bmetres\b/gi, '米')
          : row.displayText
        return { ...row, label, displayText }
      })
    : computedStats.stats
  const catalyst = computedStats.catalyst && typeof computedStats.catalyst === 'object'
    ? {
        ...computedStats.catalyst,
        baseImplicits: (computedStats.catalyst.baseImplicits ?? []).map((entry) => localizeAffixEntry(entry, ctx)),
        prefixes: (computedStats.catalyst.prefixes ?? []).map((entry) => localizeAffixEntry(entry, ctx)),
        suffixes: (computedStats.catalyst.suffixes ?? []).map((entry) => localizeAffixEntry(entry, ctx)),
        eldritchImplicits: {
          exarch: computedStats.catalyst.eldritchImplicits?.exarch
            ? localizeAffixEntry(computedStats.catalyst.eldritchImplicits.exarch, ctx, {
                eldritch: { familyId: computedStats.catalyst.eldritchImplicits.exarch.familyId, source: 'exarch' }
              })
            : null,
          eater: computedStats.catalyst.eldritchImplicits?.eater
            ? localizeAffixEntry(computedStats.catalyst.eldritchImplicits.eater, ctx, {
                eldritch: { familyId: computedStats.catalyst.eldritchImplicits.eater.familyId, source: 'eater' }
              })
            : null
        },
        vaalImplicit: computedStats.catalyst.vaalImplicit
          ? localizeAffixEntry(computedStats.catalyst.vaalImplicit, ctx)
          : null
      }
    : computedStats.catalyst
  return {
    ...computedStats,
    stats,
    catalyst
  }
}

function localizeDonor(donor, ctx) {
  if (!donor || typeof donor !== 'object') return donor
  return {
    ...donor,
    ...(donor.base?.name
      ? { base: { ...donor.base, displayName: ctx.translateBaseName(donor.base.name) || donor.base.displayName } }
      : {}),
    ...(donor.state ? { state: localizeItemState(donor.state, ctx) } : {})
  }
}

export function localizeTabCatalog(tab, catalog, ctx) {
  if (!catalog) return catalog
  if (tab === 'currency' && Array.isArray(catalog)) {
    return catalog.map((item) => (
      item?.preview?.state
        ? { ...item, preview: { ...item.preview, state: localizeItemState(item.preview.state, ctx) } }
        : item
    ))
  }
  if (tab === 'essence' && Array.isArray(catalog.items)) {
    return {
      ...catalog,
      items: catalog.items.map((item) => {
        const displayName = ctx.translateResourceName(item.name)
        const guaranteedModifier = item.guaranteedModifier
          ? localizeAffixEntry(item.guaranteedModifier, ctx)
          : item.guaranteedModifier
        const modDisplayText = guaranteedModifier?.displayText || guaranteedModifier?.text || ''
        return {
          ...item,
          displayName,
          cost: localizeCosts(item.cost, ctx),
          ...(modDisplayText ? { description: `重铸为稀有物品，并保证获得：${modDisplayText}` } : {}),
          guaranteedModifier
        }
      })
    }
  }
  if (tab === 'bench' && Array.isArray(catalog.items)) {
    return {
      ...catalog,
      items: catalog.items.map((item) => {
        if (item.kind !== 'modifier') {
          return {
            ...item,
            cost: localizeCosts(item.cost, ctx),
            baseCost: localizeCosts(item.baseCost, ctx),
            ...(item.replacedAffix ? { replacedAffix: localizeAffixEntry(item.replacedAffix, ctx) } : {})
          }
        }
        const displayEffect = ctx.translateAffix(item.effect)
        const displayName = item.name && !hasCjk(item.name)
          ? (ctx.translateAffix(item.effect) !== item.effect ? ctx.translateAffix(item.effect).split('\n')[0] : ctx.translateModName(item.name))
          : item.name
        const affixLabel = item.affixType === 'prefix' ? '前缀' : '后缀'
        return {
          ...item,
          displayName,
          displayEffect,
          description: `添加确定性的工艺${affixLabel}：${displayEffect}`,
          displayTags: translateDisplayTags(item.displayTags),
          cost: localizeCosts(item.cost, ctx),
          baseCost: localizeCosts(item.baseCost, ctx),
          ...(item.replacedAffix ? { replacedAffix: localizeAffixEntry(item.replacedAffix, ctx) } : {})
        }
      })
    }
  }
  if (tab === 'harvest' && Array.isArray(catalog.items)) {
    return {
      ...catalog,
      items: catalog.items.map((item) => ({
        ...item,
        displayName: translateHarvestCraftName(item, ctx.translateText),
        cost: localizeCosts(item.cost, ctx)
      }))
    }
  }
  if (tab === 'veiled' && typeof catalog === 'object') {
    return {
      ...catalog,
      ...(catalog.pending?.affix
        ? { pending: { ...catalog.pending, affix: localizeAffixEntry(catalog.pending.affix, ctx) } }
        : {}),
      ...(Array.isArray(catalog.options)
        ? { options: catalog.options.map((option) => localizeAffixEntry(option, ctx)) }
        : {})
    }
  }
  if (tab === 'influence' && typeof catalog === 'object') {
    return {
      ...catalog,
      ...(catalog.donor ? { donor: localizeDonor(catalog.donor, ctx) } : {})
    }
  }
  if (tab === 'recombinator' && typeof catalog === 'object') {
    const localizeSummary = (summary) => {
      if (!summary || typeof summary !== 'object') return summary
      return {
        ...summary,
        ...(summary.base?.name
          ? { base: { ...summary.base, displayName: ctx.translateBaseName(summary.base.name) || summary.base.displayName } }
          : {}),
        ...(Array.isArray(summary.affixes)
          ? { affixes: summary.affixes.map((af) => localizeAffixEntry(af, ctx)) }
          : {})
      }
    }
    const localizeConflictList = (list) => (
      Array.isArray(list)
        ? list.map((c) => (c?.text ? { ...c, text: ctx.translateAffix(c.text) || c.text } : c))
        : list
    )
    const localizeBaseChoice = (bc) => {
      if (!bc || typeof bc !== 'object') return bc
      return {
        ...bc,
        ...(bc.baseAName ? { baseAName: ctx.translateBaseName(bc.baseAName) || bc.baseAName } : {}),
        ...(bc.baseBName ? { baseBName: ctx.translateBaseName(bc.baseBName) || bc.baseBName } : {})
      }
    }
    return {
      ...catalog,
      itemA: localizeSummary(catalog.itemA),
      itemB: localizeSummary(catalog.itemB),
      ...(Array.isArray(catalog.sameClassBases)
        ? {
            sameClassBases: catalog.sameClassBases.map((b) => ({
              ...b,
              displayName: ctx.translateBaseName(b.name) || b.displayName
            }))
          }
        : {}),
      ...(catalog.unpredictable
        ? {
            unpredictable: {
              ...catalog.unpredictable,
              baseChoiceProbabilities: localizeBaseChoice(catalog.unpredictable.baseChoiceProbabilities),
              exclusiveAffixes: localizeConflictList(catalog.unpredictable.exclusiveAffixes),
              nnnConflicts: {
                onBaseA: localizeConflictList(catalog.unpredictable.nnnConflicts?.onBaseA),
                onBaseB: localizeConflictList(catalog.unpredictable.nnnConflicts?.onBaseB)
              }
            }
          }
        : {}),
      ...(catalog.predictable
        ? {
            predictable: {
              ...catalog.predictable,
              baseChoiceProbabilities: localizeBaseChoice(catalog.predictable.baseChoiceProbabilities)
            }
          }
        : {})
    }
  }
  return catalog
}

function localizeEventOrHistory(record, ctx, baseReplacements = []) {
  if (!record || typeof record !== 'object') return record
  const next = { ...record }
  if (Array.isArray(next.costs)) next.costs = localizeCosts(next.costs, ctx)
  if (Array.isArray(next.baseCosts)) next.baseCosts = localizeCosts(next.baseCosts, ctx)

  const affixListKeys = ['added', 'removed', 'unveilOptions', 'guaranteedModifiers']
  for (const key of affixListKeys) {
    if (Array.isArray(next[key])) {
      next[key] = next[key].map((entry) => localizeAffixEntry(entry, ctx))
    }
  }

  const singleAffixKeys = [
    'removedModifier',
    'addedModifier',
    'addedInfluenceModifier',
    'upgradedFrom',
    'upgradedTo',
    'selectedModifier',
    'fracturedModifier',
    'corruptedImplicit',
    'convertedFrom',
    'convertedTo',
    'pendingVeil',
    'guaranteedModifier',
    'guaranteedInfluenceModifier',
    'replacedCraft'
  ]
  for (const key of singleAffixKeys) {
    if (next[key] && typeof next[key] === 'object') {
      next[key] = localizeAffixEntry(next[key], ctx)
    }
  }

  if (Array.isArray(next.inheritedModifiers)) {
    next.inheritedModifiers = next.inheritedModifiers.map((entry) => (
      entry?.modifier ? { ...entry, modifier: localizeAffixEntry(entry.modifier, ctx) } : entry
    ))
  }
  if (next.discardedConflict?.modifier) {
    next.discardedConflict = {
      ...next.discardedConflict,
      modifier: localizeAffixEntry(next.discardedConflict.modifier, ctx)
    }
  }

  if (next.actionName && !hasCjk(next.actionName)) {
    let translatedAction = ''
    if (String(next.actionId || '').startsWith('essence:')) {
      translatedAction = ctx.translateResourceName(next.actionName)
    } else if (String(next.actionId || '').startsWith('harvest:')) {
      translatedAction = translateHarvestCraftName(
        { name: next.actionName, effectKind: next.operation, params: { tag: next.guaranteedTag, qualityEffect: next.qualityEffect } },
        ctx.translateText
      )
    } else {
      translatedAction = ctx.translateAffix(next.actionName)
    }
    if (translatedAction && translatedAction !== next.actionName) {
      next.displayActionName = translatedAction
      if (typeof next.summary === 'string' && next.summary.includes(next.actionName)) {
        next.summary = next.summary.replace(next.actionName, translatedAction)
      }
    }
  }

  if (typeof next.summary === 'string') {
    for (const [enName, zhName] of baseReplacements) {
      if (enName && zhName && enName !== zhName && next.summary.includes(enName)) {
        next.summary = next.summary.replaceAll(enName, zhName)
      }
    }
    if (next.actionId === 'influence:configure-donor') {
      const donorMatch = next.summary.match(/^(已配置.+?供体：)(.+)$/)
      if (donorMatch) {
        const translatedTail = ctx.translateAffix(donorMatch[2])
        if (translatedTail && translatedTail !== donorMatch[2]) {
          next.summary = `${donorMatch[1]}${translatedTail}`
        }
      }
    }
  }

  return next
}

export function localizeManualView(view, ctx) {
  if (!view || typeof view !== 'object') return view
  const baseReplacements = []
  if (view.base?.name) {
    const baseDisplayName = ctx.translateBaseName(view.base.name) || view.base.displayName
    view.base = { ...view.base, displayName: baseDisplayName }
    if (baseDisplayName && baseDisplayName !== view.base.name) {
      baseReplacements.push([view.base.name, baseDisplayName])
    }
  }
  if (view.awakenerDonor) {
    view.awakenerDonor = localizeDonor(view.awakenerDonor, ctx)
    if (view.awakenerDonor.base?.name && view.awakenerDonor.base?.displayName !== view.awakenerDonor.base?.name) {
      baseReplacements.push([view.awakenerDonor.base.name, view.awakenerDonor.base.displayName])
    }
  }
  if (view.recombinatorPartner) {
    view.recombinatorPartner = localizeDonor(view.recombinatorPartner, ctx)
    if (view.recombinatorPartner.base?.name && view.recombinatorPartner.base?.displayName !== view.recombinatorPartner.base?.name) {
      baseReplacements.push([view.recombinatorPartner.base.name, view.recombinatorPartner.base.displayName])
    }
  }
  if (view.state) {
    view.state = localizeItemState(view.state, ctx)
  }
  if (view.computedStats) {
    view.computedStats = localizeComputedStats(view.computedStats, ctx)
  }
  if (Array.isArray(view.pendingSplitResults) && view.pendingSplitResults.length) {
    view.pendingSplitResults = view.pendingSplitResults.map((item) => ({
      ...item,
      state: localizeItemState(item.state, ctx),
      computedStats: localizeComputedStats(item.computedStats, ctx)
    }))
  }
  if (view.tabCatalog != null) {
    view.tabCatalog = localizeTabCatalog(view.activeTab, view.tabCatalog, ctx)
  }
  if (Array.isArray(view.costTotals) && view.costTotals.length) {
    view.costTotals = localizeCosts(view.costTotals, ctx)
  }
  if (Array.isArray(view.historySummary) && view.historySummary.length) {
    view.historySummary = view.historySummary.map((record) => localizeEventOrHistory(record, ctx, baseReplacements))
  }
  if (view.event) {
    view.event = localizeEventOrHistory(view.event, ctx, baseReplacements)
  }
  if (view.diagnostics && typeof view.diagnostics === 'object' && view.diagnostics.baseName) {
    const baseDisplayName = ctx.translateBaseName(view.diagnostics.baseName) || view.base?.displayName || view.diagnostics.baseName
    view.diagnostics = { ...view.diagnostics, baseDisplayName }
  }
  return view
}

export function localizePreviewResult(result, ctx) {
  if (!result?.ok || !result.preview) return result
  return {
    ...result,
    preview: {
      ...result.preview,
      ...(result.preview.state ? { state: localizeItemState(result.preview.state, ctx) } : {}),
      ...(result.preview.computedStats ? { computedStats: localizeComputedStats(result.preview.computedStats, ctx) } : {}),
      ...(result.preview.event ? { event: localizeEventOrHistory(result.preview.event, ctx) } : {})
    }
  }
}
