import { stripItemNameDecorations } from './itemNameDecoration.js'

// 国服部分主动技能在客户端 ActiveSkills.DisplayedName 与官方交易接口 BaseItemTypes.Name 译名不一致。
// 仅在 gems 品类精确匹配失败且目标官方底材存在于当前交易目录时作为受控别名兜底。
export const CN_GEM_ACTIVE_SKILL_TO_BASE_TYPE = Object.freeze({
  '赤炼收割': '绝命之镰',
  '瓦尔:赤炼收割': '瓦尔：绝命之镰',
  '开掘': '亵渎之矛',
  '电殛长枪': '霹雳长枪',
  '缚魔电殛': '缚魔电场',
  '炽焰战吼': '炼狱战吼',
  '洞穿': '放血',
  '遥控地雷': '引爆地雷'
})

const SEPARATOR_RE = /^-{3,}$/
const VAAL_PREFIX_RE = /^(?:(?:瓦尔|瓦爾)(?:\s*[:：．・·]\s*|\s*)|Vaal\s+)\S/iu
const TRARTHUS_GEM_RE = /^(?:特拉特斯之\S|.+[（(]\s*特拉特斯之\S)|\bof\s+Trarthus(?:\s*[）)]|$)|[．·]特拉特斯(?:\s*[）)]|$)/iu
const VAAL_TAG_TOKEN_RE = /(?:^|[,，、]\s*)(?:瓦尔|瓦爾|Vaal)(?:\s*[,，、]|$)/iu
const VAAL_SOUL_LINE_RE = /^(?:##\s*)?(?:每次施放所需灵魂\s*[:：]|每次施放靈魂消耗\s*[:：]|每[次個]?施放[需消]耗?靈魂\s*[:：]|可储存\s*\d+\s*次|可儲存\s*\d+\s*次|阻灵术\s*[:：]|停止獲得靈魂\s*[:：]|靈魂獲取阻止\s*[:：]|Souls Per Use\s*:|Can Store\s+\d+\s+Uses?|Soul Gain Prevention\s*:)/iu
const GEM_NON_NAME_LINE_RE = /^(?:##\s*)?(?:物品类别|物品种类|物品種類|物品類別|Item Class|稀\s*有\s*度|Rarity|等级|等級|Level|品质|品質|Quality|需求|Requirements|经验值|經驗值|Experience|消耗|Cost|施放时间|施放時間|Cast Time|冷却时间|冷卻時間|Cooldown Time|暴击几率|暴擊率|Critical Strike Chance|伤害效用|傷害效用|Effectiveness of Added Damage|每次施放|Souls Per Use|可储存|可儲存|Can Store|阻灵术|停止獲得靈魂|Soul Gain Prevention|出售获得通货|Note|备注|備註|说明|說明)(?:\s*[:：]|$)/iu
const GEM_STATE_LINE_RE = /^(?:##\s*)?(?:已腐化|已汙染|已污染|二次腐化|二次汙染|二次污染|Corrupted|Twice Corrupted|改造|變異|Transfigured|未鉴定|未鑑定|Unidentified|已复制|已複製|Mirrored|账号绑定|帳號綁定|Account-bound)$/iu
const SENTENCE_PUNCTUATION_RE = /[。！？?!]|\.\s*$/

export function hasVaalSkillPrefix(value) {
  return VAAL_PREFIX_RE.test(String(value || '').trim())
}

export function isTrarthusGemName(value) {
  return TRARTHUS_GEM_RE.test(String(value || '').trim())
}

export function isVaalTagLine(line) {
  const text = String(line || '').trim().replace(/^##\s+/, '')
  if (!text || /[:：]/.test(text)) return false
  return VAAL_TAG_TOKEN_RE.test(text)
}

export function isVaalSoulLine(line) {
  return VAAL_SOUL_LINE_RE.test(String(line || '').trim())
}

export function normalizeGemIdentityKey(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  return text
    .replaceAll('（', '(')
    .replaceAll('）', ')')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)/g, ')')
    .replace(/^(?:瓦尔|瓦爾)\s*[:：．・·]?\s*/u, '瓦尔:')
    .replace(/\s*[：:]\s*/g, ':')
    .replace(/\s*[．・·]\s*/g, '·')
    .replace(/\s+/g, ' ')
    .trim()
}

export function resolveCnGemActiveSkillAlias(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  const direct = CN_GEM_ACTIVE_SKILL_TO_BASE_TYPE[normalizeGemIdentityKey(text)]
  if (direct) return direct
  const combo = text.match(/^(.+?)\s*[（(](.+)[）)]$/u)
  if (!combo) return ''
  const mappedPrefix = CN_GEM_ACTIVE_SKILL_TO_BASE_TYPE[normalizeGemIdentityKey(combo[1])]
  if (!mappedPrefix) return ''
  return `${mappedPrefix} (${combo[2].trim()})`
}

function cleanVaalSkillCandidate(rawLine) {
  const cleaned = stripItemNameDecorations(String(rawLine || '').trim())
  if (!cleaned || cleaned.length > 64) return ''
  if (GEM_NON_NAME_LINE_RE.test(cleaned) || GEM_STATE_LINE_RE.test(cleaned)) return ''
  if (SENTENCE_PUNCTUATION_RE.test(cleaned)) return ''
  return cleaned
}

/**
 * 识别双技能瓦尔宝石正文中的瓦尔技能名独立分段（例如顶部为“赤炼收割”，中段为独立单行“瓦尔：绝命之镰”
 * 且紧随“每次施放所需灵魂 / 可储存 / 阻灵术”或英文/繁中灵魂消耗段）。
 * 对纯单技能瓦尔宝石（如瓦尔：裂隙）、辅助宝石与普通技能宝石均返回 null。
 */
export function findVaalGemBodySection(lines, headerEnd) {
  if (!Array.isArray(lines) || !Number.isInteger(headerEnd) || headerEnd < 0) return null
  const sections = []
  let current = []
  for (let index = headerEnd + 1; index < lines.length; index += 1) {
    const text = String(lines[index] || '').trim()
    if (!text) continue
    if (SEPARATOR_RE.test(text)) {
      if (current.length) sections.push(current)
      current = []
      continue
    }
    current.push({ index, text })
  }
  if (current.length) sections.push(current)
  if (sections.length < 2) return null

  const firstLine = sections[0]?.[0]
  const hasVaalTag = Boolean(firstLine && isVaalTagLine(firstLine.text))
  const tagLineIndex = hasVaalTag ? firstLine.index : -1

  // 通道 1（最高置信度）：独立单行分段 + 紧邻下一分段为瓦尔灵魂属性段
  for (let k = 1; k < sections.length - 1; k += 1) {
    if (sections[k].length !== 1) continue
    const soulLine = sections[k + 1].find(({ text }) => isVaalSoulLine(text))
    if (!soulLine) continue
    const name = cleanVaalSkillCandidate(sections[k][0].text)
    if (!name) continue
    return {
      nameIndex: sections[k][0].index,
      name,
      soulLineIndex: soulLine.index,
      tagLineIndex
    }
  }

  // 通道 2（精简剪贴板兜底）：首段含瓦尔标签且正文含带瓦尔前缀的独立单行分段
  if (hasVaalTag) {
    for (let k = 1; k < sections.length; k += 1) {
      if (sections[k].length !== 1) continue
      const name = cleanVaalSkillCandidate(sections[k][0].text)
      if (!name || name.length > 40 || /[,，;；]/.test(name)) continue
      if (!hasVaalSkillPrefix(name)) continue
      return {
        nameIndex: sections[k][0].index,
        name,
        soulLineIndex: -1,
        tagLineIndex
      }
    }
  }

  return null
}
