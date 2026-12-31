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
  /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})\s+\d+\s+[0-9a-fA-F]+\s+\[INFO Client(?:\s+(\d+))?\]\s+:\s*(.+)$/

// 拒绝任何聊天频道符号或带玩家名冒号前缀（玩家私聊/公会/队伍/世界频道）
const CHAT_PREFIX_RE = /^[#%@&$]/

// 1. 头部总计行
// CN 实机：总共 138 个异界天赋点（已配置 138 个）
const HEADER_CN_RE = /^(?:[总總]共|[总總][计計])\s*(\d+)\s*[个個点點]?(?:[异異]界|[舆輿][图圖])天[赋賦][点點][数數]?\s*[（(]\s*(?:已(?:配置|分配)\s*(\d+)\s*[个個点點]?|(\d+)\s*[个個点點]?\s*已(?:配置|分配))\s*[)）]\s*$/
// TW 国际服官方繁中 & 第三方简转：138 總輿圖天賦點（138 點已分配） / 138 总舆图天赋点（138 点已分配）
const HEADER_TW_RE = /^(\d+)\s*[总總](?:[异異]界|[舆輿][图圖])天[赋賦][点點][数數]?\s*[（(]\s*(?:(\d+)\s*[个個点點]?\s*已(?:分配|配置)|已(?:分配|配置)\s*(\d+)\s*[个個点點]?)\s*[)）]\s*$/
// EN 国际服官方英文：138 total Atlas Passive Skill points (138 allocated)
const HEADER_EN_RE = /^(\d+)\s+total\s+Atlas\s+Passive\s+Skill\s+points?\s*\(\s*(\d+)\s+allocated\s*\)\s*$/i

// 2. 四项汇总行
// CN 实机：从异界奖励目标获得的点数：100/100
const OBJECTIVES_CN_RE = /^[从從](?:[异異]界|[舆輿][图圖])(?:[奖獎][励勵]|[图圖][鉴鑑]|特殊)目[标標][获獲]得的[点點][数數]\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
// TW 国际服官方繁中 & 简转：100/100 點來自輿圖特殊目標 / 100/100 点来自舆图特殊目标
const OBJECTIVES_TW_RE = /^(\d+)(?:\s*\/\s*(\d+))?\s*[点點]?[来來]自(?:[异異]界|[舆輿][图圖])(?:特殊|[奖獎][励勵]|[图圖][鉴鑑])目[标標](?:的[点點][数數])?\s*$/
const OBJECTIVES_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+Atlas\s+Bonus\s+Objectives|Points?\s+from\s+Atlas\s+Bonus\s+Objectives\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// CN 实机：从完成的传奇地图中获得的点数：10/10
const UNIQUE_MAPS_CN_RE = /^[从從]完成的[传傳]奇地[图圖]中?[获獲]得的[点點][数數]\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
// TW 国际服官方繁中 & 简转：10/10 來自完成傳奇地圖的點數 / 10/10 来自完成传奇地图的点数
const UNIQUE_MAPS_TW_RE = /^(\d+)(?:\s*\/\s*(\d+))?\s*[点點]?[来來]自(?:完成)?[传傳]奇地[图圖](?:的[点點][数數])?\s*$/
// EN 国际服官方英文：10/10 points from Unique Map Completion（兼容旧版 completed Unique Maps）
const UNIQUE_MAPS_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+(?:completed\s+)?Unique\s+Maps?(?:\s+Completion)?|Points?\s+from\s+(?:completed\s+)?Unique\s+Maps?(?:\s+Completion)?\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// CN 实机：从完成的梦魇地图中获得的点数：5/5
const NIGHTMARE_MAPS_CN_RE = /^[从從]完成的(?:[梦夢][魇魘]|[恶惡][梦夢])地[图圖]中?[获獲]得的[点點][数數]\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
// TW 国际服官方繁中 & 简转：5/5 來自完成夢魘地圖的點數 / 5/5 来自完成梦魇地图的点数
const NIGHTMARE_MAPS_TW_RE = /^(\d+)(?:\s*\/\s*(\d+))?\s*[点點]?[来來]自(?:完成)?(?:[梦夢][魇魘]|[恶惡][梦夢])地[图圖](?:的[点點][数數])?\s*$/
// EN 国际服官方英文：5/5 points from Nightmare Map Completion（兼容旧版 completed Nightmare Maps）
const NIGHTMARE_MAPS_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+(?:completed\s+)?Nightmare\s+Maps?(?:\s+Completion)?|Points?\s+from\s+(?:completed\s+)?Nightmare\s+Maps?(?:\s+Completion)?\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// CN 实机：从任务获得的点数：23/35
const QUESTS_CN_RE = /^[从從]任[务務][获獲]得的[点點][数數]\s*[：:]\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/
// TW 国际服官方繁中 & 简转：23/35 點來自任務： / 23/35 点来自任务：
const QUESTS_TW_RE = /^(\d+)(?:\s*\/\s*(\d+))?\s*[点點]?[来來]自任[务務](?:的[点點][数數])?\s*[：:]?\s*$/
const QUESTS_EN_RE = /^(?:(\d+)(?:\s*\/\s*(\d+))?\s+points?\s+from\s+quests?\s*:?|Points?\s+from\s+quests?\s*:\s*(\d+)(?:\s*\/\s*(\d+))?)\s*$/i

// 3. 任务明细括号行
// CN 实机：(0/2来自贤主之邀：塑界守卫) / TW 实机：(0/2 來自 釋界之邀：塑型)
const QUEST_ITEM_CN_RE = /^[（(]\s*(\d+)(?:\s*\/\s*(\d+))?\s*[来來]自\s*(.+?)\s*[)）]\s*$/
// EN 兼容：(0/2 from Maven's Invitation: The Formed) / (5 from Maven's Invitation: The Atlas)
const QUEST_ITEM_EN_RE = /^\(\s*(\d+)(?:\s*\/\s*(\d+))?\s+from\s+(.+?)\s*\)\s*$/i

const MAVEN_QUEST_RULES = Object.freeze([
  { id: 'atlas', kind: 'maven_atlas', defaultMax: 5, re: /^(?:[贤賢]主之邀\s*[：:]\s*[异異]界[图圖][鉴鑑]|[释釋]界之邀\s*[：:]\s*[舆輿][图圖]|Maven'?s\s+Invitation\s*:\s*The\s+Atlas)$/i },
  { id: 'formed', kind: 'maven_special', defaultMax: 2, re: /^(?:[贤賢]主之邀\s*[：:]\s*塑界守[卫衛]|[释釋]界之邀\s*[：:]\s*塑型|Maven'?s\s+Invitation\s*:\s*The\s+Formed)$/i },
  { id: 'twisted', kind: 'maven_special', defaultMax: 2, re: /^(?:[贤賢]主之邀\s*[：:]\s*裂界守[卫衛]|[释釋]界之邀\s*[：:]\s*扭曲|Maven'?s\s+Invitation\s*:\s*The\s+Twisted)$/i },
  { id: 'forgotten', kind: 'maven_special', defaultMax: 2, re: /^(?:[贤賢]主之邀\s*[：:]\s*[虚虛]空[忆憶]境|[释釋]界之邀\s*[：:]\s*[遗遺]忘|Maven'?s\s+Invitation\s*:\s*The\s+Forgotten)$/i },
  { id: 'remembered', kind: 'maven_special', defaultMax: 2, re: /^(?:[贤賢]主之邀\s*[：:]\s*回[忆憶]|[释釋]界之邀\s*[：:]\s*返[忆憶]|Maven'?s\s+Invitation\s*:\s*The\s+Remembered)$/i },
  { id: 'feared', kind: 'maven_special', defaultMax: 2, re: /^(?:(?:[贤賢]主|[释釋]界)之邀\s*[：:]\s*恐[惧懼]|Maven'?s\s+Invitation\s*:\s*The\s+Feared)$/i },
  { id: 'elderslayers', kind: 'maven_special', defaultMax: 2, re: /^(?:[贤賢]主之邀\s*[：:]\s*裂界屠[杀殺]者|[释釋]界之邀\s*[：:]\s*尊[师師][杀殺]手|Maven'?s\s+Invitation\s*:\s*The\s+Elderslayers)$/i }
])

const ELDRITCH_QUEST_RULES = Object.freeze([
  { id: 'eater', defaultMax: 3, re: /^(?:[灭滅]界者|吞噬天地|(?:The\s+)?Eater\s+of\s+Worlds)$/i },
  { id: 'exarch', defaultMax: 3, re: /^(?:焚界者|[灼卓]烙[总總]督|(?:The\s+)?Searing\s+Exarch)$/i },
  { id: 'elder', defaultMax: 4, re: /^(?:裂界者|(?:[异異]界)?尊[师師]|(?:The\s+)?Elder)$/i },
  { id: 'mavenGame', defaultMax: 2, re: /^(?:[贤賢]主的[游遊][戏戲]|[释釋]界(?:的[游遊][戏戲])?|(?:The\s+)?Maven'?s\s+Game|The\s+Maven)$/i },
  { id: 'originator', defaultMax: 6, re: /^(?:起源者之[丝絲][缕縷]|[开開][创創]者[绸綢][带帶]|Threads?\s+of\s+the\s+Originator)$/i }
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

  let m = body.match(HEADER_CN_RE) || body.match(HEADER_TW_RE) || body.match(HEADER_EN_RE)
  if (m) {
    const allocated = m[2] !== undefined ? m[2] : m[3]
    return {
      logTime,
      pid,
      kind: 'header',
      totalPoints: toNonNegInt(m[1], 0),
      allocatedPoints: toNonNegInt(allocated, 0)
    }
  }

  m = body.match(OBJECTIVES_CN_RE) || body.match(OBJECTIVES_TW_RE)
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

  m = body.match(UNIQUE_MAPS_CN_RE) || body.match(UNIQUE_MAPS_TW_RE)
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

  m = body.match(NIGHTMARE_MAPS_CN_RE) || body.match(NIGHTMARE_MAPS_TW_RE)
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

  m = body.match(QUESTS_CN_RE) || body.match(QUESTS_TW_RE)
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
