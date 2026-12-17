export const STORY_STEP_TOKEN_TYPES = Object.freeze({
  text: 'text',
  passive: 'passive',
  trial: 'trial',
  waypoint: 'waypoint',
  action: 'action',
  warning: 'warning',
  hint: 'hint'
})

const TOKEN_PATTERN = /(\[[^\r\n[\]]+\]|（(?:地形|方向|认路|口诀)[：:][^\r\n（）]*）|\((?:地形|方向|认路|口诀|layout|direction|hint)[：:][^\r\n()]*\)|[｜|]\s*(?:地形|方向|认路|口诀|layout|direction|hint)[：:][^\r\n]*)/gi

function classifyBracketInner(inner) {
  const value = inner.trim()
  if (!value) return STORY_STEP_TOKEN_TYPES.text
  if (/^\+\d+\s*(?:天赋|passives?\b)/i.test(value)) return STORY_STEP_TOKEN_TYPES.passive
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

function pushToken(tokens, type, text, label = text) {
  if (!text) return
  const prev = tokens[tokens.length - 1]
  if (type === STORY_STEP_TOKEN_TYPES.text && prev?.type === STORY_STEP_TOKEN_TYPES.text) {
    prev.text += text
    prev.label += label
    return
  }
  tokens.push({ type, text, label })
}

/**
 * 将剧情步骤纯文本无损切片为语义 token 数组：
 * - 不修改底层纯文本，所有 token.text 拼接后严格等于原文本；
 * - 兼容中文与英文标签及地形提示；
 * - 供 Vue 模板 v-for 文本插值渲染，绝不使用 v-html，杜绝 XSS 风险。
 */
export function tokenizeStoryStep(rawText) {
  const source = typeof rawText === 'string' ? rawText : String(rawText ?? '')
  if (!source) return []

  const tokens = []
  let lastIndex = 0
  TOKEN_PATTERN.lastIndex = 0

  let match
  while ((match = TOKEN_PATTERN.exec(source)) !== null) {
    const start = match.index
    const matchedText = match[0]
    if (start > lastIndex) {
      pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, source.slice(lastIndex, start))
    }

    if (matchedText.startsWith('[') && matchedText.endsWith(']')) {
      const inner = matchedText.slice(1, -1)
      const type = classifyBracketInner(inner)
      if (type === STORY_STEP_TOKEN_TYPES.text) {
        pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, matchedText)
      } else {
        pushToken(tokens, type, matchedText, inner.trim())
      }
    } else {
      pushToken(tokens, STORY_STEP_TOKEN_TYPES.hint, matchedText)
    }

    lastIndex = start + matchedText.length
  }

  if (lastIndex < source.length) {
    pushToken(tokens, STORY_STEP_TOKEN_TYPES.text, source.slice(lastIndex))
  }

  return tokens
}
