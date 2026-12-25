import { STORY_AREA_CATALOG } from '../../shared/storyAreaCatalog.js'

export const STORY_STEP_TOKEN_TYPES = Object.freeze({
  text: 'text',
  emphasis: 'emphasis',
  location: 'location',
  boss: 'boss',
  passive: 'passive',
  trial: 'trial',
  waypoint: 'waypoint',
  action: 'action',
  warning: 'warning',
  hint: 'hint'
})

const BOLD_PATTERN = /\*\*([^\r\n*]+(?:\*(?!\*)[^\r\n*]*)*)\*\*/g

const STRUCTURAL_PATTERN = /(\[[^\r\n[\]]+\]|[（(]\s*(?:天赋点(?:任务)?|被动点(?:任务)?|技能点(?:任务)?|\+\d+\s*(?:天赋|被动)(?:点)?|passive(?:\s+skill)?\s+points?(?:\s+quest)?|skill\s+points?(?:\s+quest)?)\s*[）)]|（(?:地形|方向|认路|口诀)[：:][^\r\n（）]*）|\((?:地形|方向|认路|口诀|layout|direction|hint)[：:][^\r\n()]*\)|[｜|]\s*(?:地形|方向|认路|口诀|layout|direction|hint)[：:][^\r\n]*|《[^\r\n《》]+》)/gi

const PASSIVE_PAREN_PATTERN = /^[（(]\s*(天赋点(?:任务)?|被动点(?:任务)?|技能点(?:任务)?|\+\d+\s*(?:天赋|被动)(?:点)?|passive(?:\s+skill)?\s+points?(?:\s+quest)?|skill\s+points?(?:\s+quest)?)\s*[）)]$/i

const INLINE_PASSIVE_PATTERN = /^(?:天赋点任务|被动点任务|技能点任务|\+\d+\s*(?:天赋|被动)(?:点)?)$/i

const AMBIGUOUS_SHORT_LOCATION_ALIASES = new Set([
  '海岸', '泥滩', '盐沼', '峭壁', '绝壁', '巢穴', '集市', '市集', '码头',
  '兵营', '水渠', '高门', '山脊', '灯塔', '墓穴', '长堤', '城墙', '浴场',
  '暗腹', '血渠', '山麓', '运河', '食槽'
])

const CAMPAIGN_BOSS_NAMES = [
  // 中文 Boss 与常见简称
  '傀儡女王瑞斯拉萨', '蜘蛛女神阿拉卡力', '海妖莫薇儿', '古灵使徒军团', '格拉维奇将军',
  '阿杜斯将军', '盗贼克雷顿', '阿特力队长', '深渊巨蟹', '严寒之使', '布鲁特斯',
  '费尔船长', '瓦尔超灵', '巨蛛之母', '监工克洛', '卡斯提克斯', '阿瓦留斯',
  '纯净之神', '耻辱女王', '图克哈玛', '艾贝拉斯', '瑞斯拉萨', '惊海之王',
  '格鲁斯特', '格鲁丝克', '阿拉卡力', '格拉维奇', '沸血蜥蜴', '马雷格罗',
  '堕落圣徒', '三头恶兽', '西拉克', '莫薇儿', '克雷顿', '阿莉亚', '德瑞索',
  '马拉凯', '奇塔弗', '托尔曼', '尤格尔', '沙卡丽', '格鲁坎', '薇伦塔',
  '菲恩', '欧克', '派蒂', '神主', '福尔', '冈姆', '薛朗', '德瑞',
  '阿杜斯', '黎明', '黄昏', '双神',
  // 英文 Boss 名
  'Overseer Krow', 'Depraved Trinity', 'Deep Dweller', 'Vaal Oversoul', 'Brine King',
  'Hillock', 'Hailrake', 'Brutus', 'Fairgraves', 'Merveil', 'Fidelitas',
  'Kraityn', 'Alira', 'Weaver', 'Piety', 'Gravicius', 'Dominus', 'Voll',
  'Daresso', 'Kaom', 'Malachai', 'Kasticus', 'Avarius', 'Innocence',
  'Kitava', 'Tukohama', 'Shavronne', 'Abberath', 'Ryslatha', 'Gruest',
  'Gruthkul', 'Arakaali', 'Doedre', 'Tolman', 'Solaris', 'Lunaris',
  'Yugul', 'Shakari', 'Garukhan', 'Adus', 'Maligaro', 'Vilenta'
]

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isAsciiTerm(term) {
  return /^[\x20-\x7e]+$/.test(term)
}

function buildLocationTerms() {
  const terms = new Set()
  for (const entry of STORY_AREA_CATALOG) {
    if (entry.name && entry.name.length >= 2) terms.add(entry.name)
    if (entry.enName && entry.enName.length >= 4) terms.add(entry.enName)
    for (const alias of entry.aliases || []) {
      if (!alias) continue
      if (isAsciiTerm(alias)) {
        if (alias.includes(' ') || alias.length >= 8) terms.add(alias)
      } else if (alias.length >= 3 || (alias.length === 2 && !AMBIGUOUS_SHORT_LOCATION_ALIASES.has(alias))) {
        terms.add(alias)
      }
    }
  }
  return [...terms].sort((a, b) => b.length - a.length)
}

const LOCATION_TERMS = buildLocationTerms()
const BOSS_TERMS = [...new Set(CAMPAIGN_BOSS_NAMES)].sort((a, b) => b.length - a.length)

const LOCATION_TERM_SET = new Set(LOCATION_TERMS.map(term => term.toLowerCase()))
const BOSS_TERM_SET = new Set(BOSS_TERMS.map(term => term.toLowerCase()))

function formatTermRegex(term) {
  const escaped = escapeRegex(term)
  return isAsciiTerm(term) ? `\\b${escaped}\\b` : escaped
}

const GENERIC_BOSS_SOURCE = '(?:[^杀打击败去找到看等进回开拿交和与给先再后向沿由传穿从入到至的，,。：:；;（()）【】\\[\\]*\\s]{0,3})boss\\b'

const ENTITY_PATTERN = new RegExp(
  [
    '天赋点任务',
    '被动点任务',
    '技能点任务',
    '\\+\\d+\\s*(?:天赋|被动)(?:点)?',
    ...LOCATION_TERMS.filter(term => term.length >= 4).map(formatTermRegex),
    ...BOSS_TERMS.map(formatTermRegex),
    GENERIC_BOSS_SOURCE,
    ...LOCATION_TERMS.filter(term => term.length < 4).map(formatTermRegex)
  ].join('|'),
  'gi'
)

function classifyBracketInner(inner) {
  const value = inner.trim()
  if (!value) return STORY_STEP_TOKEN_TYPES.text
  if (/^\+\d+\s*(?:天赋|passives?\b)/i.test(value)) return STORY_STEP_TOKEN_TYPES.passive
  if (/^(?:天赋点(?:任务)?|被动点(?:任务)?|技能点(?:任务)?)$/i.test(value)) return STORY_STEP_TOKEN_TYPES.passive
  if (/^(?:(?:普通|残酷|无情)?试炼(?:\s*\d+\/\d+)?|迷宫试炼|升华试炼|(?:normal|cruel|merciless|lab|labyrinth)?\s*trials?(?:\s*\d+\/\d+)?)$/i.test(value)) {
    return STORY_STEP_TOKEN_TYPES.trial
  }
  if (/^(?:开?传送点|waypoint|wp)$/i.test(value)) return STORY_STEP_TOKEN_TYPES.waypoint
  if (/^(?:回城|重登|回城\/重登|重登\/回城|切回第[^\]]+?章?|town|logout|relog|town\/logout|logout\/town|back\s+to\s+act\s*\d+)$/i.test(value)) {
    return STORY_STEP_TOKEN_TYPES.action
  }
  if (/^(?:全抗\s*-\s*\d+%|-\s*\d+%\s*(?:全抗|res(?:ist(?:ance)?s?)?)|res(?:ist(?:ance)?s?)?\s*-\s*\d+%|重要|警告|注意|important|warning|caution)$/i.test(value)) {
    return STORY_STEP_TOKEN_TYPES.warning
  }
  return STORY_STEP_TOKEN_TYPES.text
}

function classifyEntityMatch(matchedText) {
  if (INLINE_PASSIVE_PATTERN.test(matchedText)) return STORY_STEP_TOKEN_TYPES.passive
  const lower = matchedText.toLowerCase()
  if (BOSS_TERM_SET.has(lower)) return STORY_STEP_TOKEN_TYPES.boss
  if (/boss$/i.test(matchedText)) return STORY_STEP_TOKEN_TYPES.boss
  if (LOCATION_TERM_SET.has(lower)) return STORY_STEP_TOKEN_TYPES.location
  return STORY_STEP_TOKEN_TYPES.text
}

function pushToken(tokens, type, text, label = text, emphasis = false) {
  if (!text) return
  const effectiveType = emphasis && type === STORY_STEP_TOKEN_TYPES.text
    ? STORY_STEP_TOKEN_TYPES.emphasis
    : type
  const prev = tokens[tokens.length - 1]
  if (
    (effectiveType === STORY_STEP_TOKEN_TYPES.text || effectiveType === STORY_STEP_TOKEN_TYPES.emphasis)
    && prev?.type === effectiveType
    && Boolean(prev.emphasis) === Boolean(emphasis)
  ) {
    prev.text += text
    prev.label += label
    return
  }
  const token = { type: effectiveType, text, label }
  if (emphasis) token.emphasis = true
  tokens.push(token)
}

function tokenizePlainEntities(segment, tokens, emphasis) {
  if (!segment) return
  let lastIndex = 0
  ENTITY_PATTERN.lastIndex = 0
  let match
  while ((match = ENTITY_PATTERN.exec(segment)) !== null) {
    const start = match.index
    const matchedText = match[0]
    if (start > lastIndex) {
      pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, segment.slice(lastIndex, start), undefined, emphasis)
    }
    const entityType = classifyEntityMatch(matchedText)
    pushToken(tokens, entityType, matchedText, matchedText, emphasis)
    lastIndex = start + matchedText.length
  }
  if (lastIndex < segment.length) {
    pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, segment.slice(lastIndex), undefined, emphasis)
  }
}

function tokenizeStructuralSegment(segment, emphasis = false) {
  const tokens = []
  if (!segment) return tokens

  let lastIndex = 0
  STRUCTURAL_PATTERN.lastIndex = 0
  let match
  while ((match = STRUCTURAL_PATTERN.exec(segment)) !== null) {
    const start = match.index
    const matchedText = match[0]
    if (start > lastIndex) {
      tokenizePlainEntities(segment.slice(lastIndex, start), tokens, emphasis)
    }

    if (matchedText.startsWith('[') && matchedText.endsWith(']')) {
      const inner = matchedText.slice(1, -1)
      const type = classifyBracketInner(inner)
      if (type === STORY_STEP_TOKEN_TYPES.text) {
        pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, matchedText, matchedText, emphasis)
      } else {
        pushToken(tokens, type, matchedText, inner.trim(), emphasis)
      }
    } else if (matchedText.startsWith('《') && matchedText.endsWith('》')) {
      pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, matchedText, matchedText, emphasis)
    } else {
      const passiveMatch = PASSIVE_PAREN_PATTERN.exec(matchedText)
      if (passiveMatch) {
        pushToken(tokens, STORY_STEP_TOKEN_TYPES.passive, matchedText, passiveMatch[1].trim(), emphasis)
      } else {
        pushToken(tokens, STORY_STEP_TOKEN_TYPES.hint, matchedText, matchedText, emphasis)
      }
    }

    lastIndex = start + matchedText.length
  }

  if (lastIndex < segment.length) {
    tokenizePlainEntities(segment.slice(lastIndex), tokens, emphasis)
  }

  return tokens
}

/**
 * 将剧情步骤纯文本无损切片为语义 token 数组：
 * - 不修改底层纯文本，所有 token.text 拼接后严格等于原文本；
 * - 支持 Markdown `**...**` 强调（渲染时去除星号，支持内部语义高亮嵌套）；
 * - 识别地点名、Boss、天赋点任务、升华试炼、传送点、回城操作、警告与地形提示；
 * - 供 Vue 模板 v-for 文本插值渲染，绝不使用 v-html，杜绝 XSS 风险。
 */
export function tokenizeStoryStep(rawText) {
  const source = typeof rawText === 'string' ? rawText : String(rawText ?? '')
  if (!source) return []

  const tokens = []
  let lastIndex = 0
  BOLD_PATTERN.lastIndex = 0

  let match
  while ((match = BOLD_PATTERN.exec(source)) !== null) {
    const start = match.index
    const matchedText = match[0]
    const inner = match[1]
    if (!inner || !inner.trim()) continue

    if (start > lastIndex) {
      for (const token of tokenizeStructuralSegment(source.slice(lastIndex, start), false)) {
        pushToken(tokens, token.type, token.text, token.label, Boolean(token.emphasis))
      }
    }

    const innerTokens = tokenizeStructuralSegment(inner, true)
    if (innerTokens.length) {
      innerTokens[0] = { ...innerTokens[0], text: `**${innerTokens[0].text}` }
      const tailIndex = innerTokens.length - 1
      innerTokens[tailIndex] = { ...innerTokens[tailIndex], text: `${innerTokens[tailIndex].text}**` }
      for (const token of innerTokens) {
        pushToken(tokens, token.type, token.text, token.label, Boolean(token.emphasis))
      }
    } else {
      pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, matchedText, matchedText, false)
    }

    lastIndex = start + matchedText.length
  }

  if (lastIndex < source.length) {
    for (const token of tokenizeStructuralSegment(source.slice(lastIndex), false)) {
      pushToken(tokens, token.type, token.text, token.label, Boolean(token.emphasis))
    }
  }

  return tokens
}
