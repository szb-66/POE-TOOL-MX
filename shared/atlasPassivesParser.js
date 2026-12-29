/**
 * PoE 3.30 `/atlaspassives` 客户端日志（Client.txt）纯函数解析器（主进程与单测通用）。
 *
 * 严格安全边界：
 * - 强制锚定引擎系统消息行首 `[INFO Client <pid>] : `，彻底防止玩家世界/私聊/公会聊天伪造注入；
 * - 基于 3.30 国服实机抓取的 17 行完整格式与国际服英文格式双语解析；
 * - 尾行扫描仅提取最近一次完整 `/atlaspassives` 输出块，绝不混入历史旧块。
 */

export const ATLAS_CATEGORY_MAX = Object.freeze({
  atlasObjectives: 100,
  uniqueMaps: 10,
  nightmareMaps: 5,
  mavenInvitations: 17,
  eldritchBosses: 18
})

export const MAVEN_SPECIAL_GROUP_IDS = Object.freeze([
  'formed',
  'twisted',
  'forgotten',
  'remembered',
  'feared',
  'elderslayers'
])

// 严格匹配系统冒号行：YYYY/MM/DD HH:MM:SS <ms> <hex> [INFO Client <pid>] : <body>
const SYSTEM_COLON_LINE_RE =
  /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})\s+\d+\s+[0-9a-fA-F]+\s+\[INFO Client(?:\s+(\d+))?\]\s+:\s+(.+)$/

// 拒绝任何聊天频道符号或带玩家名冒号前缀（玩家私聊/公会/队伍/世界频道）
const CHAT_PREFIX_RE = /^[#%@&$]/

// 1. 头部总计行
// CN 实机：总共 138 个异界天赋点（已配置 138 个）
const HEADER_CN_RE = /^总共\s*(\d+)\s*个异界天赋点\s*[（(]\s*已(?:配置|分配)\s*(\d+)\s*个\s*[)）]\s*$/
// EN 兼容：138 total Atlas Passive Skill points (138 allocated)
const HEADER_EN_RE = /^(\d+)\s+total\s+Atlas\s+Passive\s+Skill\s+points?\s*\(\s*(\d+)\s+allocated\s*\)\s*$/i

// 2. 四项汇总行
// CN 实机：从异界奖励目标获得的点数：100/100
const OBJECTIVES_CN_RE = /^从异界(?:奖励|图鉴)目标获得的点数\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
const OBJECTIVES_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+Atlas\s+Bonus\s+Objectives|Points?\s+from\s+Atlas\s+Bonus\s+Objectives\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// CN 实机：从完成的传奇地图中获得的点数：10/10
const UNIQUE_MAPS_CN_RE = /^从完成的传奇地图中?获得的点数\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
const UNIQUE_MAPS_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+(?:completed\s+)?Unique\s+Maps?|Points?\s+from\s+(?:completed\s+)?Unique\s+Maps?\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// CN 实机：从完成的梦魇地图中获得的点数：5/5
const NIGHTMARE_MAPS_CN_RE = /^从完成的梦魇地图中?获得的点数\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
const NIGHTMARE_MAPS_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+(?:completed\s+)?Nightmare\s+Maps?|Points?\s+from\s+(?:completed\s+)?Nightmare\s+Maps?\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// CN 实机：从任务获得的点数：23/35
const QUESTS_CN_RE = /^从任务获得的点数\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
const QUESTS_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+quests?\s*:?|Points?\s+from\s+quests?\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// 3. 任务明细括号行
// CN 实机：(0/2来自贤主之邀：塑界守卫) / (3/3来自灭界者)
const QUEST_ITEM_CN_RE = /^[（(]\s*(\d+)(?:\s*\/\s*(\d+))?\s*来自\s*(.+?)\s*[)）]\s*$/
// EN 兼容：(0/2 from Maven's Invitation: The Formed) / (5 from Maven's Invitation: The Atlas)
const QUEST_ITEM_EN_RE = /^\(\s*(\d+)(?:\s*\/\s*(\d+))?\s+from\s+(.+?)\s*\)\s*$/i

const MAVEN_QUEST_RULES = Object.freeze([
  { id: 'atlas', kind: 'maven_atlas', defaultMax: 5, re: /^(?:贤主之邀\s*[：:]\s*异界图鉴|Maven'?s\s+Invitation\s*:\s*The\s+Atlas)$/i },
  { id: 'formed', kind: 'maven_special', defaultMax: 2, re: /^(?:贤主之邀\s*[：:]\s*塑界守卫|Maven'?s\s+Invitation\s*:\s*The\s+Formed)$/i },
  { id: 'twisted', kind: 'maven_special', defaultMax: 2, re: /^(?:贤主之邀\s*[：:]\s*裂界守卫|Maven'?s\s+Invitation\s*:\s*The\s+Twisted)$/i },
  { id: 'forgotten', kind: 'maven_special', defaultMax: 2, re: /^(?:贤主之邀\s*[：:]\s*虚空忆境|Maven'?s\s+Invitation\s*:\s*The\s+Forgotten)$/i },
  { id: 'remembered', kind: 'maven_special', defaultMax: 2, re: /^(?:贤主之邀\s*[：:]\s*回忆|Maven'?s\s+Invitation\s*:\s*The\s+Remembered)$/i },
  { id: 'feared', kind: 'maven_special', defaultMax: 2, re: /^(?:贤主之邀\s*[：:]\s*恐惧|Maven'?s\s+Invitation\s*:\s*The\s+Feared)$/i },
  { id: 'elderslayers', kind: 'maven_special', defaultMax: 2, re: /^(?:贤主之邀\s*[：:]\s*裂界屠杀者|Maven'?s\s+Invitation\s*:\s*The\s+Elderslayers)$/i }
])

const ELDRITCH_QUEST_RULES = Object.freeze([
  { id: 'eater', defaultMax: 3, re: /^(?:灭界者|(?:The\s+)?Eater\s+of\s+Worlds)$/i },
  { id: 'exarch', defaultMax: 3, re: /^(?:焚界者|(?:The\s+)?Searing\s+Exarch)$/i },
  { id: 'elder', defaultMax: 4, re: /^(?:裂界者|(?:The\s+)?Elder)$/i },
  { id: 'mavenGame', defaultMax: 2, re: /^(?:贤主的游戏|(?:The\s+)?Maven'?s\s+Game|The\s+Maven)$/i },
  { id: 'originator', defaultMax: 6, re: /^(?:起源者之丝缕|Threads?\s+of\s+the\s+Originator)$/i }
])

function toNonNegInt(raw, fallback = 0) {
  const num = Number.parseInt(String(raw ?? ''), 10)
  return Number.isFinite(num) && num >= 0 ? num : fallback
}

function parseLogTimestampMs(logTime) {
  if (!logTime) return null
  const ms = Date.parse(String(logTime).replaceAll('/', '-').replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : null
}

function classifyQuestSource(rawLabel) {
  const label = String(rawLabel || '').trim()
  for (const rule of MAVEN_QUEST_RULES) {
    if (rule.re.test(label)) {
      return { kind: rule.kind, id: rule.id, defaultMax: rule.defaultMax, label }
    }
  }
  for (const rule of ELDRITCH_QUEST_RULES) {
    if (rule.re.test(label)) {
      return { kind: 'eldritch', id: rule.id, defaultMax: rule.defaultMax, label }
    }
  }
  return { kind: 'other', id: label, defaultMax: null, label }
}

/**
 * 解析单行 Client.txt 日志是否为 `/atlaspassives` 输出行。
 * 严格锚定系统行前缀 `[INFO Client <pid>] : `，拒绝任何玩家聊天伪造。
 */
export function parseAtlasPassivesLine(rawLine) {
  const text = String(rawLine || '').trimEnd()
  const sysMatch = text.match(SYSTEM_COLON_LINE_RE)
  if (!sysMatch) return null

  const logTime = sysMatch[1]
  const pid = sysMatch[2] ? Number(sysMatch[2]) : null
  const body = sysMatch[3].trim()
  if (!body || CHAT_PREFIX_RE.test(body)) return null

  let m = body.match(HEADER_CN_RE) || body.match(HEADER_EN_RE)
  if (m) {
    return {
      logTime,
      pid,
      kind: 'header',
      totalPoints: toNonNegInt(m[1], 0),
      allocatedPoints: toNonNegInt(m[2], 0)
    }
  }

  m = body.match(OBJECTIVES_CN_RE)
  if (m) {
    return {
      logTime,
      pid,
      kind: 'atlasObjectives',
      current: toNonNegInt(m[1], 0),
      max: m[2] !== undefined ? toNonNegInt(m[2], ATLAS_CATEGORY_MAX.atlasObjectives) : ATLAS_CATEGORY_MAX.atlasObjectives
    }
  }
  m = body.match(OBJECTIVES_EN_RE)
  if (m) {
    const cur = m[1] !== undefined ? m[1] : m[3]
    const mx = m[2] !== undefined ? m[2] : m[4]
    return {
      logTime,
      pid,
      kind: 'atlasObjectives',
      current: toNonNegInt(cur, 0),
      max: mx !== undefined ? toNonNegInt(mx, ATLAS_CATEGORY_MAX.atlasObjectives) : ATLAS_CATEGORY_MAX.atlasObjectives
    }
  }

  m = body.match(UNIQUE_MAPS_CN_RE)
  if (m) {
    return {
      logTime,
      pid,
      kind: 'uniqueMaps',
      current: toNonNegInt(m[1], 0),
      max: m[2] !== undefined ? toNonNegInt(m[2], ATLAS_CATEGORY_MAX.uniqueMaps) : ATLAS_CATEGORY_MAX.uniqueMaps
    }
  }
  m = body.match(UNIQUE_MAPS_EN_RE)
  if (m) {
    const cur = m[1] !== undefined ? m[1] : m[3]
    const mx = m[2] !== undefined ? m[2] : m[4]
    return {
      logTime,
      pid,
      kind: 'uniqueMaps',
      current: toNonNegInt(cur, 0),
      max: mx !== undefined ? toNonNegInt(mx, ATLAS_CATEGORY_MAX.uniqueMaps) : ATLAS_CATEGORY_MAX.uniqueMaps
    }
  }

  m = body.match(NIGHTMARE_MAPS_CN_RE)
  if (m) {
    return {
      logTime,
      pid,
      kind: 'nightmareMaps',
      current: toNonNegInt(m[1], 0),
      max: m[2] !== undefined ? toNonNegInt(m[2], ATLAS_CATEGORY_MAX.nightmareMaps) : ATLAS_CATEGORY_MAX.nightmareMaps
    }
  }
  m = body.match(NIGHTMARE_MAPS_EN_RE)
  if (m) {
    const cur = m[1] !== undefined ? m[1] : m[3]
    const mx = m[2] !== undefined ? m[2] : m[4]
    return {
      logTime,
      pid,
      kind: 'nightmareMaps',
      current: toNonNegInt(cur, 0),
      max: mx !== undefined ? toNonNegInt(mx, ATLAS_CATEGORY_MAX.nightmareMaps) : ATLAS_CATEGORY_MAX.nightmareMaps
    }
  }

  m = body.match(QUESTS_CN_RE)
  if (m) {
    return {
      logTime,
      pid,
      kind: 'questsSummary',
      current: toNonNegInt(m[1], 0),
      max: m[2] !== undefined ? toNonNegInt(m[2], 35) : 35
    }
  }
  m = body.match(QUESTS_EN_RE)
  if (m) {
    const cur = m[1] !== undefined ? m[1] : m[3]
    const mx = m[2] !== undefined ? m[2] : m[4]
    return {
      logTime,
      pid,
      kind: 'questsSummary',
      current: toNonNegInt(cur, 0),
      max: mx !== undefined ? toNonNegInt(mx, 35) : 35
    }
  }

  m = body.match(QUEST_ITEM_CN_RE) || body.match(QUEST_ITEM_EN_RE)
  if (m) {
    const classified = classifyQuestSource(m[3])
    const current = toNonNegInt(m[1], 0)
    const max = m[2] !== undefined
      ? toNonNegInt(m[2], classified.defaultMax ?? current)
      : (classified.defaultMax ?? Math.max(1, current))
    return {
      logTime,
      pid,
      kind: 'questItem',
      questKind: classified.kind,
      questId: classified.id,
      label: classified.label,
      current,
      max
    }
  }

  return null
}

/**
 * 将已解析的单个 `/atlaspassives` 块行列表汇总为结构化 3.30 异界进度对象。
 */
export function buildAtlasPassivesSnapshot(parsedLines = []) {
  if (!Array.isArray(parsedLines) || parsedLines.length === 0) return null
  const header = parsedLines.find((entry) => entry?.kind === 'header')
  if (!header) return null

  let atlasObjectives = null
  let uniqueMaps = null
  let nightmareMaps = null
  let questsSummary = null
  let atlasMavenPoints = null
  const mavenGroupPoints = {}
  const eldritchQuests = {}
  const extraQuests = []

  for (const item of parsedLines) {
    if (!item) continue
    if (item.kind === 'atlasObjectives') {
      atlasObjectives = { current: item.current, max: item.max }
    } else if (item.kind === 'uniqueMaps') {
      uniqueMaps = { current: item.current, max: item.max }
    } else if (item.kind === 'nightmareMaps') {
      nightmareMaps = { current: item.current, max: item.max }
    } else if (item.kind === 'questsSummary') {
      questsSummary = { current: item.current, max: item.max }
    } else if (item.kind === 'questItem') {
      if (item.questKind === 'maven_atlas') {
        atlasMavenPoints = { current: item.current, max: item.max }
      } else if (item.questKind === 'maven_special') {
        mavenGroupPoints[item.questId] = { current: item.current, max: item.max }
      } else if (item.questKind === 'eldritch') {
        eldritchQuests[item.questId] = { current: item.current, max: item.max }
      } else {
        extraQuests.push({ label: item.label, current: item.current, max: item.max })
      }
    }
  }

  // 至少需要命中头部 + 1 条有效汇总/明细行，防止截断孤行误触发
  const hasDetail = Boolean(
    atlasObjectives ||
    uniqueMaps ||
    nightmareMaps ||
    questsSummary ||
    atlasMavenPoints ||
    Object.keys(mavenGroupPoints).length > 0 ||
    Object.keys(eldritchQuests).length > 0
  )
  if (!hasDetail) return null

  // 汇总贤主之邀（异界图鉴 /5 + 6 特殊邀约 × /2 = /17）
  let mavenCurrent = atlasMavenPoints ? atlasMavenPoints.current : 0
  let mavenMax = atlasMavenPoints ? atlasMavenPoints.max : 5
  const hasAnySpecialMaven = Object.keys(mavenGroupPoints).length > 0
  for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
    const entry = mavenGroupPoints[gid]
    if (entry) {
      mavenCurrent += entry.current
      mavenMax += entry.max
    } else if (hasAnySpecialMaven) {
      mavenMax += 2
    }
  }
  if (!hasAnySpecialMaven && !atlasMavenPoints) {
    mavenMax = ATLAS_CATEGORY_MAX.mavenInvitations
  }

  // 汇总古神最终首领（灭界者3 + 焚界者3 + 裂界者4 + 贤主的游戏2 + 起源者之丝缕6 = /18）
  const eldritchKeys = Object.keys(eldritchQuests)
  let eldritchCurrent = 0
  let eldritchMax = ATLAS_CATEGORY_MAX.eldritchBosses
  if (eldritchKeys.length > 0) {
    eldritchCurrent = eldritchKeys.reduce((sum, k) => sum + eldritchQuests[k].current, 0)
    const sumMax = eldritchKeys.reduce((sum, k) => sum + eldritchQuests[k].max, 0)
    eldritchMax = Math.max(sumMax, ATLAS_CATEGORY_MAX.eldritchBosses)
  } else if (questsSummary) {
    eldritchCurrent = Math.max(0, questsSummary.current - mavenCurrent)
    eldritchMax = Math.max(0, questsSummary.max - mavenMax) || ATLAS_CATEGORY_MAX.eldritchBosses
  }

  const completedMavenGroups = []
  const incompleteMavenGroups = []
  for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
    const entry = mavenGroupPoints[gid]
    if (!entry) continue
    if (entry.max > 0 && entry.current >= entry.max) {
      completedMavenGroups.push(gid)
    } else {
      incompleteMavenGroups.push(gid)
    }
  }

  const categories = {
    atlasObjectives: atlasObjectives || { current: 0, max: ATLAS_CATEGORY_MAX.atlasObjectives },
    uniqueMaps: uniqueMaps || { current: 0, max: ATLAS_CATEGORY_MAX.uniqueMaps },
    nightmareMaps: nightmareMaps || { current: 0, max: ATLAS_CATEGORY_MAX.nightmareMaps },
    mavenInvitations: { current: mavenCurrent, max: mavenMax || ATLAS_CATEGORY_MAX.mavenInvitations },
    eldritchBosses: { current: eldritchCurrent, max: eldritchMax || ATLAS_CATEGORY_MAX.eldritchBosses }
  }

  const maxTotalPoints =
    categories.atlasObjectives.max +
    categories.uniqueMaps.max +
    categories.nightmareMaps.max +
    categories.mavenInvitations.max +
    categories.eldritchBosses.max

  return {
    logTime: header.logTime,
    pid: header.pid,
    totalPoints: header.totalPoints,
    allocatedPoints: header.allocatedPoints,
    maxTotalPoints,
    categories,
    questsSummary: questsSummary || {
      current: categories.mavenInvitations.current + categories.eldritchBosses.current,
      max: categories.mavenInvitations.max + categories.eldritchBosses.max
    },
    atlasMavenPoints: atlasMavenPoints || { current: 0, max: 5 },
    mavenGroupPoints,
    completedMavenGroups,
    incompleteMavenGroups,
    eldritchQuests,
    extraQuests
  }
}

/**
 * 从 Client.txt 末尾文本中提取「最近一次完整」`/atlaspassives` 输出块。
 * 严格隔离新旧两次指令，绝不混拼不同批次的明细行。
 */
export function parseLatestAtlasPassivesFromLogText(rawText) {
  const lines = String(rawText || '').split(/\r?\n/)
  let activeBlock = null
  let latestSnapshot = null

  const flushActive = () => {
    if (!activeBlock) return
    const snap = buildAtlasPassivesSnapshot(activeBlock.items)
    if (snap) latestSnapshot = snap
    activeBlock = null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]
    if (!rawLine) continue

    const parsed = parseAtlasPassivesLine(rawLine)
    if (parsed) {
      if (parsed.kind === 'header') {
        flushActive()
        activeBlock = {
          pid: parsed.pid,
          startedMs: parseLogTimestampMs(parsed.logTime),
          items: [parsed]
        }
        continue
      }
      if (activeBlock) {
        const lineMs = parseLogTimestampMs(parsed.logTime)
        const samePid = activeBlock.pid === null || parsed.pid === null || activeBlock.pid === parsed.pid
        const withinWindow =
          activeBlock.startedMs === null ||
          lineMs === null ||
          Math.abs(lineMs - activeBlock.startedMs) <= 3000
        if (samePid && withinWindow) {
          activeBlock.items.push(parsed)
          continue
        }
        flushActive()
      }
      continue
    }

    // 若当前正在收集块且遇到非 /atlaspassives 的系统冒号行或超过时间窗口，则立即收尾
    if (activeBlock) {
      if (SYSTEM_COLON_LINE_RE.test(rawLine)) {
        flushActive()
      } else {
        const tsMatch = rawLine.match(/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})/)
        const lineMs = tsMatch ? parseLogTimestampMs(tsMatch[1]) : null
        if (activeBlock.startedMs !== null && lineMs !== null && Math.abs(lineMs - activeBlock.startedMs) > 3000) {
          flushActive()
        }
      }
    }
  }

  flushActive()
  return latestSnapshot
}
