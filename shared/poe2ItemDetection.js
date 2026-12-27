export const UNSUPPORTED_POE2_ITEM_CODE = 'UNSUPPORTED_POE2_ITEM'
export const UNSUPPORTED_POE2_ITEM_MESSAGE = '当前流放助手仅支持《流放之路 1》，暂不支持《流放之路 2》物品分析与查价。'

const ITEM_HEADER_LINE_RE = /^(?:Item Class|Rarity|物品类别|物品种类|物品類別|物品種類|稀有度)\s*[:：]/i
const ITEM_CLASS_LINE_RE = /^(?:Item Class|物品类别|物品种类|物品類別|物品種類)\s*[:：]\s*(.+)$/i
const SEPARATOR_LINE_RE = /^-{3,}$/
const NOTE_LINE_RE = /^(?:Note|备注|備註)\s*[:：]/i

const POE2_EXCLUSIVE_ITEM_CLASSES = new Set([
  'crossbows',
  'quarterstaves',
  'focuses',
  'waystones',
  'soul cores',
  'uncut skill gems',
  'uncut spirit gems',
  'uncut support gems',
  '战弩',
  '戰弩',
  '细杖',
  '細杖',
  '换界石',
  '換界石',
  '灵魂核心',
  '靈魂核心',
  '未切割技能宝石',
  '未切割的技能宝石',
  '未切割技能寶石',
  '未切割的技能寶石',
  '未切割精魂宝石',
  '未切割的精魂宝石',
  '未切割精魂寶石',
  '未切割的精魂寶石',
  '未切割辅助宝石',
  '未切割的辅助宝石',
  '未切割輔助寶石',
  '未切割的輔助寶石'
])

const POE2_SPIRIT_PROPERTY_RE = /^(?:Spirit|精魂)\s*[:：]\s*\d+(?:\s*[（(](?:augmented|增幅|已增幅|unmet|未满足|未滿足)[）)])?$/i
const POE2_GRANTS_SKILL_RE = /^(?:Grants Skill|賦予技能|赋予技能)\s*[:：]\s*(?:Level\s+\d+|等级\s*\d+|等級\s*\d+)\b/i
const POE2_WAYSTONE_TIER_RE = /^(?:Waystone Tier|換界石階級|换界石阶级)\s*[:：]\s*\d+(?:\s*[（(][^）)]+[）)])?$/i
const POE2_WAYSTONE_DROP_RE = /^(?:Waystone Drop Chance|換界石掉落機率|换界石掉落几率)\s*[:：]\s*[+-]?\d+%(?:\s*[（(][^）)]+[）)])?$/i
const POE2_RELOAD_TIME_RE = /^(?:Reload Time|裝填時間|装填时间)\s*[:：]\s*\d+(?:\.\d+)?\s*(?:seconds?|s|秒)(?:\s*[（(][^）)]+[）)])?$/i
const POE2_CHARM_SLOTS_RE = /^(?:Charm Slots|護符欄位|护符栏位)\s*[:：]\s*\d+(?:\s*[（(][^）)]+[）)])?$/i

/**
 * 基于高置信度《流放之路 2》专属结构行识别 PoE 2 剪贴板物品文本。
 * 仅检查标准物品文本结构（跳过备注行），确保对 PoE 1 物品零误伤。
 */
export function detectPoe2ItemText(rawText) {
  const text = String(rawText || '')
  if (!text.trim()) return null

  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(line => line.trim())
  const hasSeparator = lines.some(line => SEPARATOR_LINE_RE.test(line))
  const hasHeader = lines.some(line => ITEM_HEADER_LINE_RE.test(line))
  if (!hasSeparator && !hasHeader) return null

  const firstSeparator = lines.findIndex(line => SEPARATOR_LINE_RE.test(line))
  const headerEnd = firstSeparator >= 0 ? firstSeparator : lines.length

  for (let index = 0; index < headerEnd; index += 1) {
    const line = lines[index]
    if (!line || NOTE_LINE_RE.test(line)) continue
    const classMatch = line.match(ITEM_CLASS_LINE_RE)
    if (classMatch) {
      const normalizedClass = classMatch[1].trim().toLocaleLowerCase('en-US')
      if (POE2_EXCLUSIVE_ITEM_CLASSES.has(normalizedClass)) {
        return { matched: true, reason: 'poe2-item-class', line }
      }
    }
  }

  for (const line of lines) {
    if (!line || SEPARATOR_LINE_RE.test(line) || NOTE_LINE_RE.test(line)) continue
    if (POE2_SPIRIT_PROPERTY_RE.test(line)) {
      return { matched: true, reason: 'poe2-spirit-property', line }
    }
    if (POE2_GRANTS_SKILL_RE.test(line)) {
      return { matched: true, reason: 'poe2-grants-skill', line }
    }
    if (POE2_WAYSTONE_TIER_RE.test(line) || POE2_WAYSTONE_DROP_RE.test(line)) {
      return { matched: true, reason: 'poe2-waystone-property', line }
    }
    if (POE2_RELOAD_TIME_RE.test(line)) {
      return { matched: true, reason: 'poe2-reload-time', line }
    }
    if (POE2_CHARM_SLOTS_RE.test(line)) {
      return { matched: true, reason: 'poe2-charm-slots', line }
    }
  }

  return null
}

export function createUnsupportedPoe2ItemError(match = null) {
  const details = match ? { reason: match.reason, line: match.line } : {}
  return Object.assign(new Error(UNSUPPORTED_POE2_ITEM_MESSAGE), {
    code: UNSUPPORTED_POE2_ITEM_CODE,
    details
  })
}

export function assertSupportedPoe1ItemText(rawText) {
  const match = detectPoe2ItemText(rawText)
  if (match) throw createUnsupportedPoe2ItemError(match)
  return null
}
