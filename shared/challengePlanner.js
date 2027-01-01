/**
 * PoE 3.30 赛季成就「最少图数、最快完成」动态跟跑规划引擎（纯函数）。
 *
 * 严格遵循单向依赖边界（仅引用 shared/ 下模块，绝不反向导入 src/）：
 * 1. 合并官网自动同步进度与本地手动勾选覆盖（手动优先、重置恢复），并自动从 #33 提取默认异界点数；
 * 2. 对全部未完成挑战不分 24/36/40 档位，先为 N 选 K 多选挑战贪心锁定跨挑战重叠最高、已有进度收尾优先、
 *    丝线成本最低的子项组合（严格尊重 preferredMechanics / excludedMechanics）；
 * 3. 按「从易到难 + 刷最少图」拆分为随手速通清单 + 刷图合并波次（红/蓝王/贤主零冲突、单波次至多 3 种丝线、
 *    预算内连通联合天赋求解 + 实时丝线配套 + 官方 v6 链接编码）。
 */

import { STRATEGY_BY_ID, SECONDARY_BY_ID } from './atlasTree/semantics.js'
import { solveWeightedAtlasPlan } from './atlasTree/solver.js'
import { encodeAtlasTreeUrl } from './atlasTree/urlCodec.js'
import { resolveAtlasMapSetup } from './atlasTreeMapSetup.js'
import { ATLAS_THREAD_BY_ID } from './atlasTreeVariantPricing.js'
import { ATLAS_CATEGORY_MAX, MAVEN_SPECIAL_GROUP_IDS } from './atlasPassivesParser.js'
import { MAVEN_INVITATION_GROUP_BY_ID } from './challengeMarketSpecs.js'

const FEARED_SUB_INDEX_TO_TARGET_ID = Object.freeze({
  1: 'feared:sirus',
  2: 'feared:elder',
  6: 'feared:cortex',
  7: 'feared:shaper',
  8: 'feared:dread'
})

const GUARDIAN_SUB_ID_TO_MAVEN_TARGET = Object.freeze({
  '30.1': Object.freeze({ groupId: 'formed', targetId: 'formed:minotaur' }),
  '30.2': Object.freeze({ groupId: 'formed', targetId: 'formed:hydra' }),
  '30.3': Object.freeze({ groupId: 'formed', targetId: 'formed:chimera' }),
  '30.4': Object.freeze({ groupId: 'formed', targetId: 'formed:phoenix' }),
  '30.5': Object.freeze({ groupId: 'twisted', targetId: 'twisted:constrictor' }),
  '30.6': Object.freeze({ groupId: 'twisted', targetId: 'twisted:purifier' }),
  '30.7': Object.freeze({ groupId: 'twisted', targetId: 'twisted:enslaver' }),
  '30.8': Object.freeze({ groupId: 'twisted', targetId: 'twisted:eradicator' }),
  '30.9': Object.freeze({ groupId: 'elderslayers', targetId: 'elderslayers:baran' }),
  '30.10': Object.freeze({ groupId: 'elderslayers', targetId: 'elderslayers:veritania' }),
  '30.11': Object.freeze({ groupId: 'elderslayers', targetId: 'elderslayers:drox' }),
  '30.12': Object.freeze({ groupId: 'elderslayers', targetId: 'elderslayers:al_hezmin' })
})

const ATLAS_33_GUARDIAN_GROUP_IDS = Object.freeze(['formed', 'twisted', 'elderslayers', 'forgotten'])
const ELDRITCH_PINNACLE_QUEST_IDS = Object.freeze(['eater', 'exarch', 'elder', 'mavenGame'])

const THREAD_MECHANICS = [
  'ritual',
  'ultimatum',
  'incursion',
  'expedition',
  'breach',
  'legion',
  'betrayal',
  'blight',
  'bestiary',
  'abyss'
]

/**
 * 静态异界树方位亲和顺序：用于丝线/无丝线分桶切块，彻底消除因刷图进度微调导致的拆桶重组与换名。
 */
const STATIC_THREAD_AFFINITY_ORDER = Object.freeze([
  'bestiary',
  'betrayal',
  'ritual',
  'incursion',
  'ultimatum',
  'expedition',
  'breach',
  'abyss',
  'blight',
  'legion'
])

const STATIC_NON_THREAD_AFFINITY_ORDER = Object.freeze([
  'strongboxes',
  'essence',
  'shrines',
  'torment',
  'rogue_exiles',
  'settlers',
  'mercenaries',
  'sacred_flora'
])

const STAGE_BONE_ORDER = Object.freeze({
  atlas_progression: 10,
  non_thread_combo: 20,
  thread_combo: 30,
  endgame_grind: 40,
  eldritch_cleanup: 50,
  mapping_cleanup: 60,
  originator_mirage: 70,
  nightmare_t17: 80,
  challenge_cleanup: 85,
  guardian_maven: 90
})

function staticIndex(orderList, id) {
  const idx = orderList.indexOf(id)
  return idx >= 0 ? idx : 999
}

const NON_THREAD_MECHANICS = [
  'settlers',
  'strongboxes',
  'mercenaries',
  'rogue_exiles',
  'shrines',
  'essence',
  'torment',
  'sacred_flora'
]

const MECHANIC_LABELS = Object.freeze({
  ritual: { zh: '驱灵仪式', en: 'Ritual' },
  ultimatum: { zh: '致命贪婪', en: 'Ultimatum' },
  incursion: { zh: '穿越', en: 'Incursion' },
  expedition: { zh: '先祖秘藏', en: 'Expedition' },
  breach: { zh: '裂隙', en: 'Breach' },
  legion: { zh: '军团', en: 'Legion' },
  betrayal: { zh: '背叛者', en: 'Betrayal' },
  blight: { zh: '菌潮', en: 'Blight' },
  bestiary: { zh: '猎魔', en: 'Bestiary' },
  abyss: { zh: '深渊', en: 'Abyss' },
  settlers: { zh: '君锋矿脉', en: 'Settlers' },
  strongboxes: { zh: '保险箱', en: 'Strongboxes' },
  mercenaries: { zh: '佣兵', en: 'Mercenaries' },
  rogue_exiles: { zh: '盗贼流放者', en: 'Rogue Exiles' },
  shrines: { zh: '神龛', en: 'Shrines' },
  essence: { zh: '精华', en: 'Essence' },
  torment: { zh: '罪魂', en: 'Torment' },
  sacred_flora: { zh: '神圣植物', en: 'Sacred Flora' },
  eater_of_worlds: { zh: '灭界者（蓝王）', en: 'Eater of Worlds' },
  searing_exarch: { zh: '焚界者（红王）', en: 'Searing Exarch' },
  maven_witness: { zh: '贤主见证', en: 'Maven Witness' },
  destructive_boss: { zh: '毁灭游戏', en: 'Destructive Play' },
  mirage: { zh: '沙海幻境', en: 'Mirage' },
  delirium: { zh: '惊悸迷雾', en: 'Delirium' },
  sentinels: { zh: '近卫', en: 'Sentinels' },
  atlas_anomalies: { zh: '异界异象', en: 'Atlas Anomalies' },
  atlas_memories: { zh: '异界回忆', en: 'Atlas Memories' },
  map_progression: { zh: '开荒保图', en: 'Map Progression' },
  explicit_mod_effect: { zh: '外延词缀效果', en: 'Explicit Mod Effect' },
  rare_stacking: { zh: '稀有怪堆叠', en: 'Rare Stacking' },
  nightmare_boss_rush: { zh: '梦魇 T17 速刷', en: 'Nightmare Boss Rush' }
})

const MAP_POOL_LABELS = Object.freeze({
  any: { zh: '任意地图', en: 'Any Maps' },
  non_unique: { zh: '未完成非传奇图鉴地图', en: 'Uncompleted Non-Unique Maps' },
  red: { zh: 'T11+ 红色稀有地图', en: 'T11+ Rare Red Maps' },
  t16: { zh: 'T16 稀有地图（≥100% 异界掉落）', en: 'Rare T16 Maps (>=100% Atlas Drops)' },
  guardian_conqueror: { zh: 'T16 塑界/裂界/征服者/回忆守卫图', en: 'T16 Shaper/Elder/Conqueror/Memory Guardians' },
  nightmare: { zh: 'T17 梦魇地图', en: 'T17 Nightmare Maps' },
  originator: { zh: 'T16.5 起源者影响 8 词地图', en: '8-mod Originator Influenced Maps' },
  unique_map: { zh: '传奇地图', en: 'Unique Maps' },
  side_area: { zh: '机制专属区域 / 门票首领', en: 'Side Areas / Mechanic Bosses' },
  pinnacle: { zh: '巅峰首领（激活凶险命运）', en: 'Pinnacle Bosses (Grim Fates)' },
  uber_pinnacle: { zh: '85 级终极巅峰首领（激活凶险命运）', en: 'Level 85 Uber Pinnacles (Grim Fates)' },
  labyrinth: { zh: '帝王迷宫', en: 'Labyrinth' },
  maven_invitations: { zh: '特殊贤主之邀', en: 'Special Maven Invitations' },
  atlas_mixed: { zh: '异界图鉴缺口', en: 'Missing Atlas Objectives' }
})

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function readThreadPrice(itemPrices, threadId) {
  if (!itemPrices || typeof itemPrices !== 'object') return null
  const entry = itemPrices[threadId]
  if (entry && typeof entry === 'object') {
    return positiveFinite(entry.chaosValue ?? entry.chaos)
  }
  return positiveFinite(entry)
}

function readSubItemPrice(subItemPrices, itemPrices, subId) {
  const id = String(subId || '').trim()
  if (!id) return null
  const raw = (subItemPrices && typeof subItemPrices === 'object' ? subItemPrices[id] : null)
    ?? (itemPrices?.subItems && typeof itemPrices.subItems === 'object' ? itemPrices.subItems[id] : null)
  if (raw && typeof raw === 'object') {
    return positiveFinite(raw.chaosValue ?? raw.chaos ?? raw.totalChaos ?? raw.l1TotalChaos)
  }
  return positiveFinite(raw)
}

function computeDirectPricePenalty(chaos, weight = 36) {
  const c = positiveFinite(chaos)
  if (c === null) return 0
  return Math.log1p(c) * weight
}

/**
 * 为同类可买门票/物品 N 选 M 挑战构建相对基准价的连续对数价格调权函数：
 * - 相对基准取候选已定价下四分位~中位数（40% 分位）并与默认参考价夹逼，避免极端天价单品（如 4945 C 漆黑巴雅、50000 C 魔镜）拉高基准；
 * - 低于基准的便宜选项得正分、高于基准的高价选项得强负分；无 L1 价的条目得 0 分并优雅回退静态难度兜底。
 */
function buildChallengePriceAdjuster(ch, { subItemPrices, itemPrices, defaultRefChaos = 30, weight = 55 } = {}) {
  const prices = []
  for (const sub of ch?.subItems || []) {
    if (sub.completed) continue
    const p = readSubItemPrice(subItemPrices, itemPrices, sub.id)
    if (p !== null) prices.push(p)
  }
  if (prices.length === 0) {
    return { hasAnyPrice: false, refChaos: defaultRefChaos, scoreFor: () => 0 }
  }
  prices.sort((a, b) => a - b)
  let refChaos = defaultRefChaos
  if (prices.length >= 3) {
    const p40Idx = Math.min(prices.length - 1, Math.floor((prices.length - 1) * 0.4))
    const rawRef = prices[p40Idx]
    refChaos = Math.max(defaultRefChaos * 0.2, Math.min(defaultRefChaos * 4, rawRef))
  }
  const refLog = Math.log1p(refChaos)
  return {
    hasAnyPrice: true,
    refChaos,
    scoreFor: (subId) => {
      const p = readSubItemPrice(subItemPrices, itemPrices, subId)
      if (p === null) return 0
      return -weight * (Math.log1p(p) - refLog)
    }
  }
}

export const EXPANDABLE_OPTIONAL_CHALLENGE_INDICES = Object.freeze(new Set([
  15, // 玩转通货（17 选 12）
  21, // 神秘幻境（6 选 3）
  22, // 狼心狗肺（17 选 8）
  23, // 无双传奇（18 选 15）
  28, // 血脉传承（12 选 7）
  34, // 卜可思议（10 选 5）
  39  // 终极使命（10 选 3）
]))

const NON_TRADEABLE_OPTIONAL_SUB_IDS = Object.freeze(new Set(['28.1', '28.5']))
const FREE_IN_MAP_OPTIONAL_SUB_IDS = Object.freeze(new Set(['21.1', '21.2', '21.3', '21.4', '21.5']))

/**
 * 解析卡片内 N 选 M 可买门票/物品挑战的「其余未完成可选子项」（纯函数）：
 * - 严格排除当前卡片已展示的推荐子项，以及已分配到其他未完成波次的子项（如贪婪丝线波次的 28.1），避免重复冲突；
 * - 支持按本地 L1 价格从低到高排序（免费图内项置前，无门票自刷项置后）；
 * - 允许通过 keepSubIds 在当前展开会话内保留刚刚勾选的条目方便误点撤销。
 */
export function resolveExpandableOptionalSubItems({
  challenge,
  target,
  currentWave = null,
  allWaves = [],
  subItemPrices = null,
  rules = null,
  keepSubIds = null,
  lang = 'zh'
} = {}) {
  if (!challenge || challenge.completed || target?.completed) return []
  const chIdx = Number(challenge.index)
  if (!EXPANDABLE_OPTIONAL_CHALLENGE_INDICES.has(chIdx)) return []

  const wavesList = Array.isArray(allWaves) ? allWaves : []
  if (currentWave) {
    if (target?.role === 'synergy') {
      const hasPrimaryWave = wavesList.some((w) =>
        w &&
        w.id !== currentWave.id &&
        !w.completed &&
        (w.targets || []).some((t) => Number(t.challengeIndex) === chIdx && t.role !== 'synergy')
      )
      if (hasPrimaryWave) return []
    }
    if (chIdx === 28 && currentWave.waveKind === 'mapping') {
      const hasTargeted28 = wavesList.some((w) =>
        w &&
        w.id !== currentWave.id &&
        !w.completed &&
        w.waveKind === 'targeted' &&
        (w.targets || []).some((t) => Number(t.challengeIndex) === 28)
      )
      if (hasTargeted28) return []
    }
  }

  const shownIds = new Set((target?.subItems || []).map((s) => String(s.id)))
  const assignedElsewhereIds = new Set()
  for (const w of wavesList) {
    if (!w || (currentWave && w.id === currentWave.id) || w.completed) continue
    for (const t of w.targets || []) {
      if (Number(t.challengeIndex) !== chIdx) continue
      for (const s of t.subItems || []) {
        assignedElsewhereIds.add(String(s.id))
      }
    }
  }

  const keepSet = keepSubIds instanceof Set
    ? keepSubIds
    : new Set(Array.isArray(keepSubIds) ? keepSubIds.map(String) : [])

  const subRuleById = new Map()
  if (rules?.rules) {
    const r = rules.rules.find((entry) => Number(entry.index) === chIdx)
    for (const sr of r?.subRules || []) {
      subRuleById.set(sr.subId, sr)
    }
  }

  const isEn = lang === 'en'
  const items = []
  for (const sub of challenge.subItems || []) {
    const sid = String(sub.id)
    if (shownIds.has(sid) || assignedElsewhereIds.has(sid)) continue
    if (sub.completed && !keepSet.has(sid)) continue
    const l1Chaos = readSubItemPrice(subItemPrices, null, sid)
    const sr = subRuleById.get(sid) || null
    items.push({
      id: sid,
      index: sub.index,
      textCn: sub.textCn,
      textEn: sub.textEn,
      text: isEn ? sub.textEn : sub.textCn,
      current: sub.current,
      target: sub.target,
      remaining: sub.remaining,
      completed: Boolean(sub.completed),
      l1Chaos,
      tipCn: sr?.tipCn || '',
      tipEn: sr?.tipEn || '',
      tip: isEn ? (sr?.tipEn || sr?.tipCn || '') : (sr?.tipCn || '')
    })
  }

  const sortBucketAndCost = (item) => {
    if (FREE_IN_MAP_OPTIONAL_SUB_IDS.has(item.id)) return { bucket: 0, cost: 0 }
    if (item.l1Chaos !== null) return { bucket: 1, cost: item.l1Chaos }
    if (NON_TRADEABLE_OPTIONAL_SUB_IDS.has(item.id)) return { bucket: 3, cost: Infinity }
    return { bucket: 2, cost: Infinity }
  }

  items.sort((a, b) => {
    const ka = sortBucketAndCost(a)
    const kb = sortBucketAndCost(b)
    if (ka.bucket !== kb.bucket) return ka.bucket - kb.bucket
    if (ka.cost !== kb.cost) return ka.cost - kb.cost
    return a.index - b.index
  })

  return items
}

function mechanicLabel(id, lang = 'zh') {
  const entry = MECHANIC_LABELS[id]
  if (!entry) return String(id || '')
  return lang === 'en' ? entry.en : entry.zh
}

function mapPoolLabel(pool, lang = 'zh') {
  const entry = MAP_POOL_LABELS[pool] || MAP_POOL_LABELS.any
  return lang === 'en' ? entry.en : entry.zh
}

function normalizeManualEntry(raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'boolean') return { completed: raw }
  if (typeof raw === 'object') {
    if (typeof raw.completed === 'boolean') {
      return {
        completed: raw.completed,
        current: Number.isFinite(Number(raw.current)) ? Number(raw.current) : undefined
      }
    }
  }
  return null
}

/**
 * 合并官网同步进度与本地手动覆盖（手动勾选严格优先于同步进度，删除覆盖即恢复同步态）。
 */
export function mergeChallengeProgress(catalog, progressState = {}) {
  const challenges = Array.isArray(catalog?.challenges) ? catalog.challenges : []
  const syncedChallenges = progressState?.synced?.challenges || {}
  const syncedSubItems = progressState?.synced?.subItems || {}
  const manualChallenges = progressState?.manualOverrides?.challenges || {}
  const manualSubItems = progressState?.manualOverrides?.subItems || {}

  const merged = []
  let completedChallenges = 0
  let syncedAtlasPoints = positiveFinite(progressState?.synced?.atlasPoints)

  for (const ch of challenges) {
    const idxKey = String(ch.index)
    const syncedCh = syncedChallenges[idxKey] ?? syncedChallenges[ch.index] ?? syncedChallenges[ch.slug] ?? null
    const manualCh = normalizeManualEntry(
      manualChallenges[idxKey] ?? manualChallenges[ch.index] ?? manualChallenges[ch.slug]
    )

    const rawSubItems = ch.subItems || []
    const isSingleSub = rawSubItems.length === 1
    const isAllRequired = rawSubItems.length > 0 && rawSubItems.length === Number(ch.requiredCount || 0)
    const isSingleCounterChallenge =
      isSingleSub &&
      Number(ch.requiredCount || 1) === 1 &&
      Math.max(1, Number(rawSubItems[0]?.targetCount || 1)) > 1

    let anySubManual = false
    const mergedSubs = rawSubItems.map((sub) => {
      const sSync = syncedSubItems[sub.id] ?? null
      const sManual = normalizeManualEntry(manualSubItems[sub.id])
      if (sManual) anySubManual = true

      let target = Math.max(1, Number(sSync?.target || sub.targetCount || 1))
      if (isSingleSub && !sSync && Number(syncedCh?.target || 0) > 1 && target <= 1) {
        target = Number(syncedCh.target)
      }

      let hasSyncSignal = Boolean(sSync)
      let rawSyncCurrent = sSync
        ? Math.max(0, Math.min(target, Number(sSync.current || 0)))
        : 0
      let syncCompleted = Boolean(sSync?.completed) || (Boolean(sSync) && rawSyncCurrent >= target)

      // 官网无子项明细或大项已完成时，按大项进度统一回填单子项（如 #33 136/150）与全选已完成项
      if (syncedCh) {
        if (syncedCh.completed && (isSingleSub || (isAllRequired && !sSync))) {
          hasSyncSignal = true
          syncCompleted = true
          rawSyncCurrent = target
        } else if (isSingleSub && !sSync) {
          hasSyncSignal = true
          const parentSyncCurr = Math.max(0, Number(syncedCh.current || 0))
          const parentSyncTarget = Math.max(1, Number(syncedCh.target || 1))
          if (target > 1) {
            if (parentSyncTarget >= target || parentSyncCurr > 1) {
              rawSyncCurrent = Math.min(target, parentSyncCurr)
            } else if (ch.index === 33 && syncedAtlasPoints !== null) {
              rawSyncCurrent = Math.min(target, Math.floor(syncedAtlasPoints))
            }
          } else {
            rawSyncCurrent = Math.min(target, parentSyncCurr)
          }
          syncCompleted = Boolean(syncedCh.completed) || rawSyncCurrent >= target
        }
      } else if (isSingleSub && !sSync && ch.index === 33 && syncedAtlasPoints !== null) {
        hasSyncSignal = true
        rawSyncCurrent = Math.min(target, Math.floor(syncedAtlasPoints))
        syncCompleted = rawSyncCurrent >= target
      }

      let completed = syncCompleted
      let current = syncCompleted ? target : rawSyncCurrent
      let source = hasSyncSignal ? 'synced' : 'default'

      if (manualCh && isSingleSub) {
        source = 'manual'
        completed = manualCh.completed
        if (completed) {
          current = target
        } else {
          current = manualCh.current !== undefined
            ? Math.max(0, Math.min(target - 1, Math.floor(manualCh.current)))
            : (rawSyncCurrent >= target ? 0 : rawSyncCurrent)
        }
      } else if (sManual) {
        source = 'manual'
        completed = sManual.completed
        if (completed) {
          current = target
        } else {
          current = sManual.current !== undefined
            ? Math.max(0, Math.min(target - 1, Math.floor(sManual.current)))
            : (rawSyncCurrent >= target ? 0 : rawSyncCurrent)
        }
      }

      if (ch.index === 33 && sub.id === '33.1' && syncedAtlasPoints === null) {
        if (syncCompleted) syncedAtlasPoints = target
        else if (rawSyncCurrent > 0) syncedAtlasPoints = rawSyncCurrent
        else if (completed) syncedAtlasPoints = target
      }

      return {
        id: sub.id,
        index: sub.index,
        textCn: sub.textCn,
        textEn: sub.textEn,
        target,
        current,
        remaining: completed ? 0 : Math.max(1, target - current),
        completed,
        source,
        hasManualOverride: Boolean(sManual)
      }
    })

    const target = isSingleCounterChallenge
      ? mergedSubs[0].target
      : Math.max(1, Number(ch.requiredCount || mergedSubs.length || 1))
    let completed = false
    let current = 0
    let source = (syncedCh || mergedSubs.some((s) => s.source === 'synced')) ? 'synced' : 'default'

    if (isSingleCounterChallenge) {
      const onlySub = mergedSubs[0]
      completed = onlySub.completed
      current = onlySub.current
      source = onlySub.source
    } else if (manualCh) {
      source = 'manual'
      completed = manualCh.completed
      if (completed) {
        current = target
      } else if (mergedSubs.length > 0) {
        const doneSubs = mergedSubs.filter((s) => s.completed).length
        current = Math.min(Math.max(0, target - 1), doneSubs)
      } else {
        const rawSyncCurrent = Math.max(0, Number(syncedCh?.current || 0))
        current = manualCh.current !== undefined
          ? Math.max(0, Math.min(target - 1, Math.floor(manualCh.current)))
          : (rawSyncCurrent >= target ? 0 : rawSyncCurrent)
      }
    } else if (mergedSubs.length > 0) {
      const doneSubs = mergedSubs.filter((s) => s.completed).length
      if (anySubManual) {
        completed = doneSubs >= target
        current = Math.min(target, doneSubs)
        source = 'manual'
      } else {
        const syncCurr = Math.max(0, Number(syncedCh?.current || 0))
        completed = Boolean(syncedCh?.completed) || doneSubs >= target
        current = completed ? target : Math.min(target, Math.max(doneSubs, syncCurr))
      }
    } else {
      const syncCurr = Math.max(0, Number(syncedCh?.current || 0))
      completed = Boolean(syncedCh?.completed) || (syncCurr >= target && Boolean(syncedCh))
      current = completed ? target : Math.min(target, syncCurr)
    }

    if (ch.index === 33 && syncedAtlasPoints === null) {
      if (completed) syncedAtlasPoints = target
      else if (current > 0) syncedAtlasPoints = current
    }

    if (completed) completedChallenges += 1

    merged.push({
      index: ch.index,
      slug: ch.slug,
      titleCn: ch.titleCn,
      titleEn: ch.titleEn,
      descCn: ch.descCn,
      descEn: ch.descEn,
      target,
      current,
      remaining: completed ? 0 : Math.max(1, target - current),
      completed,
      source,
      hasManualOverride: Boolean(manualCh || (isSingleSub && anySubManual)),
      subItems: mergedSubs
    })
  }

  return {
    challenges: merged,
    completedChallenges,
    totalChallenges: merged.length,
    syncedAtlasPoints
  }
}

function estimateSubMaps(sub, subRule, parentRule = null) {
  if (!sub || sub.completed) return 0
  const rate = positiveFinite(subRule?.ratePerMap) || positiveFinite(parentRule?.ratePerMap) || 1
  return Math.max(1, Math.ceil(sub.remaining / rate))
}

function estimateChallengeMaps(ch, rule) {
  if (!ch || ch.completed) return 0
  const rate = positiveFinite(rule?.ratePerMap) || 1
  return Math.max(1, Math.ceil(ch.remaining / rate))
}

function buildRulesIndex(rulesDoc) {
  const byIndex = new Map()
  const subById = new Map()
  for (const r of rulesDoc?.rules || []) {
    byIndex.set(Number(r.index), r)
    for (const sr of r.subRules || []) {
      subById.set(sr.subId, sr)
    }
  }
  return { byIndex, subById }
}

function estimateMavenGroupRuns(groupId, witnessedMap = {}) {
  const group = MAVEN_INVITATION_GROUP_BY_ID[groupId]
  if (!group) return 4
  const missing = group.targets.filter((t) => !witnessedMap[t.id]).map((t) => t.id)
  if (missing.length === 0) return 1
  if (groupId === 'feared' && missing.includes('feared:shaper') && missing.includes('feared:elder')) {
    return Math.max(1, missing.length - 1)
  }
  return missing.length
}

function analyzeAtlas33State({ ch33, mergedByIndex, atlasProgress = null }) {
  if (!ch33 || ch33.completed) {
    return {
      active: false,
      hasData: false,
      hasManualMavenInput: false,
      completedMavenGroups: {},
      witnessedMavenTargets: {},
      pendingMavenGroupIds: [],
      gapObj: 0,
      gapUnique: 0,
      gapNightmare: 0,
      gapMaven: 0,
      gapAtlasMaven: 0,
      gapEldritch: 0,
      gapOriginator: 0,
      gapEldritchPinnacle: 0,
      needAtlasObjectives: false,
      needUniqueMaps: false,
      needNightmareMaps: false,
      needAtlasMaven: false,
      needOriginator: false,
      needEldritchPinnacle: false
    }
  }

  const hasData = Boolean(atlasProgress?.hasData)
  const completedMavenGroups =
    atlasProgress?.completedMavenGroups && typeof atlasProgress.completedMavenGroups === 'object'
      ? atlasProgress.completedMavenGroups
      : {}
  const witnessedMavenTargets =
    atlasProgress?.witnessedMavenTargets && typeof atlasProgress.witnessedMavenTargets === 'object'
      ? atlasProgress.witnessedMavenTargets
      : {}
  const hasManualMavenInput =
    Object.keys(completedMavenGroups).length > 0 || Object.keys(witnessedMavenTargets).length > 0

  const cats = hasData && atlasProgress?.categories ? atlasProgress.categories : null
  const gapObj = cats
    ? Math.max(0, (Number(cats.atlasObjectives?.max) || ATLAS_CATEGORY_MAX.atlasObjectives) - (Number(cats.atlasObjectives?.current) || 0))
    : null
  const gapUnique = cats
    ? Math.max(0, (Number(cats.uniqueMaps?.max) || ATLAS_CATEGORY_MAX.uniqueMaps) - (Number(cats.uniqueMaps?.current) || 0))
    : null
  const gapNightmare = cats
    ? Math.max(0, (Number(cats.nightmareMaps?.max) || ATLAS_CATEGORY_MAX.nightmareMaps) - (Number(cats.nightmareMaps?.current) || 0))
    : null
  const gapMaven = cats
    ? Math.max(0, (Number(cats.mavenInvitations?.max) || ATLAS_CATEGORY_MAX.mavenInvitations) - (Number(cats.mavenInvitations?.current) || 0))
    : null
  const gapEldritch = cats
    ? Math.max(0, (Number(cats.eldritchBosses?.max) || ATLAS_CATEGORY_MAX.eldritchBosses) - (Number(cats.eldritchBosses?.current) || 0))
    : null

  const pendingMavenGroupIds = hasData && gapMaven === 0
    ? []
    : MAVEN_SPECIAL_GROUP_IDS.filter((gid) => completedMavenGroups[gid] !== true)

  let gapAtlasMaven = null
  if (hasData) {
    if (gapMaven === 0) {
      gapAtlasMaven = 0
    } else if (atlasProgress?.atlasMavenPoints && Number(atlasProgress.atlasMavenPoints.max) > 0) {
      const rawAtlasMavenGap = Math.max(
        0,
        (Number(atlasProgress.atlasMavenPoints.max) || 5) - (Number(atlasProgress.atlasMavenPoints.current) || 0)
      )
      gapAtlasMaven = Math.min(gapMaven, rawAtlasMavenGap)
    } else {
      gapAtlasMaven = Math.max(0, gapMaven - pendingMavenGroupIds.length * 2)
    }
    if (gapMaven > 0 && pendingMavenGroupIds.length === 0 && gapAtlasMaven === 0) {
      gapAtlasMaven = gapMaven
    }
  }

  let gapOriginator = null
  let gapEldritchPinnacle = null
  if (hasData) {
    if (gapEldritch === 0) {
      gapOriginator = 0
      gapEldritchPinnacle = 0
    } else {
      const eq = atlasProgress?.eldritchQuests && typeof atlasProgress.eldritchQuests === 'object'
        ? atlasProgress.eldritchQuests
        : {}
      const hasQuestDetails = Object.keys(eq).length > 0
      if (hasQuestDetails) {
        const orig = eq.originator
        gapOriginator = orig
          ? Math.max(0, (Number(orig.max) || 6) - (Number(orig.current) || 0))
          : 0
        let pinGap = 0
        for (const qid of ELDRITCH_PINNACLE_QUEST_IDS) {
          const entry = eq[qid]
          if (entry) {
            pinGap += Math.max(0, (Number(entry.max) || 0) - (Number(entry.current) || 0))
          }
        }
        gapEldritchPinnacle = pinGap
        if (gapOriginator === 0 && gapEldritchPinnacle === 0 && gapEldritch > 0) {
          gapEldritchPinnacle = gapEldritch
        }
      } else {
        gapOriginator = Math.min(6, gapEldritch)
        gapEldritchPinnacle = gapEldritch
      }
    }
  }

  const needAtlasObjectives = hasData
    ? gapObj > 0
    : !mergedByIndex.get(11)?.completed
  const needUniqueMaps = hasData
    ? gapUnique > 0
    : !mergedByIndex.get(23)?.completed
  const needNightmareMaps = hasData
    ? gapNightmare > 0
    : !mergedByIndex.get(37)?.completed
  const needAtlasMaven = hasData
    ? gapAtlasMaven > 0
    : (!mergedByIndex.get(11)?.completed || pendingMavenGroupIds.length > 0)
  const needOriginator = hasData
    ? gapOriginator > 0
    : !mergedByIndex.get(35)?.completed
  const needEldritchPinnacle = hasData
    ? gapEldritchPinnacle > 0
    : !mergedByIndex.get(16)?.completed

  return {
    active: true,
    hasData,
    hasManualMavenInput,
    completedMavenGroups,
    witnessedMavenTargets,
    pendingMavenGroupIds,
    gapObj,
    gapUnique,
    gapNightmare,
    gapMaven,
    gapAtlasMaven,
    gapEldritch,
    gapOriginator,
    gapEldritchPinnacle,
    needAtlasObjectives,
    needUniqueMaps,
    needNightmareMaps,
    needAtlasMaven,
    needOriginator,
    needEldritchPinnacle
  }
}

function buildAtlasOverlap({
  mavenGroupIds = [],
  categories = [],
  summaryTextCn = '',
  summaryTextEn = '',
  kiracReminder = false,
  hasData = false,
  lang = 'zh'
} = {}) {
  const uniqueGroups = [...new Set(mavenGroupIds.filter(Boolean))]
  const uniqueCats = [...new Set(categories.filter(Boolean))]
  if (uniqueGroups.length === 0 && uniqueCats.length === 0) return null
  const isEn = lang === 'en'
  return {
    mavenGroupIds: uniqueGroups,
    categories: uniqueCats,
    summaryTextCn,
    summaryTextEn,
    summaryText: isEn ? (summaryTextEn || summaryTextCn) : (summaryTextCn || summaryTextEn),
    kiracReminder: Boolean(kiracReminder && uniqueGroups.length > 0),
    hasData: Boolean(hasData)
  }
}

/**
 * 为全部未完成 N 选 K 多选挑战贪心锁定跨挑战重叠最高、已有进度优先、丝线更便宜的子项组合。
 */
function selectMultiChoiceTargets({
  mergedByIndex,
  rulesIndex,
  itemPrices,
  subItemPrices = null,
  preferredSet,
  excludedSet,
  atlasProgress = null
}) {
  const selectedByChallenge = new Map()

  const getCh = (idx) => mergedByIndex.get(idx)
  const getRule = (idx) => rulesIndex.byIndex.get(idx)
  const getSubRule = (subId) => rulesIndex.subById.get(subId)

  const atlas33State = analyzeAtlas33State({
    ch33: getCh(33),
    mergedByIndex,
    atlasProgress
  })
  const pendingMavenSet = new Set(atlas33State.pendingMavenGroupIds)
  const witnessedTargets = atlas33State.witnessedMavenTargets

  // 连续平滑的进度收尾加分（消除 0.5 / 0.8 处阶跃跳变导致的刷新换选）
  const progressBonus = (sub) => {
    if (!sub || sub.completed || sub.current <= 0 || sub.target <= 0) return 0
    const ratio = Math.max(0, Math.min(1, sub.current / sub.target))
    return Math.round(60 + Math.pow(ratio, 1.35) * 320)
  }

  const pickTopK = (ch, scoredItems) => {
    if (!ch || ch.completed) return []
    const alreadyDone = ch.subItems.filter((s) => s.completed)
    const need = Math.max(0, ch.target - alreadyDone.length)
    if (need === 0) return []
    const candidates = scoredItems.filter((item) => !item.sub.completed)
    candidates.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score
      return a.sub.index - b.sub.index
    })
    return candidates.slice(0, need).map((c) => c.sub.id)
  }

  // 1. 丝线 10 机制联选（#9 / #36 / #13 / #27 协同打分）
  const ch9 = getCh(9)
  const ch36 = getCh(36)
  const ch13 = getCh(13)
  const ch27 = getCh(27)

  const threadMechScore = new Map()
  for (const mech of THREAD_MECHANICS) {
    let score = 0
    if (preferredSet.has(mech)) score += 1000
    if (excludedSet.has(mech)) score -= 1200

    const sub9 = ch9?.subItems.find((s) => getSubRule(s.id)?.mechanicId === mech)
    const sub36 = ch36?.subItems.find((s) => getSubRule(s.id)?.mechanicId === mech)
    const sub13 = ch13?.subItems.find((s) => getSubRule(s.id)?.mechanicId === mech)
    const sub27 = ch27?.subItems.find((s) => getSubRule(s.id)?.mechanicId === mech)

    const needs9 = Boolean(ch9 && !ch9.completed && sub9 && !sub9.completed)
    const needs36 = Boolean(ch36 && !ch36.completed && sub36 && !sub36.completed)
    const needs13 = Boolean(ch13 && !ch13.completed && sub13 && !sub13.completed)
    const needs27 = Boolean(ch27 && !ch27.completed && sub27 && !sub27.completed)

    const coverageCount = [needs9, needs36, needs13, needs27].filter(Boolean).length
    score += coverageCount * 95
    if (needs9 && needs36) score += 70
    // #13 在图内直接顺带完成的机制（仪式法器/裂隙堡垒/辛迪加安全屋/绝望深渊/贪婪）比需要另跑边区更省事
    if (needs13 && ['ritual', 'breach', 'betrayal', 'abyss', 'ultimatum'].includes(mech)) {
      score += 30
    }

    score += progressBonus(sub9) * 1.15
    score += progressBonus(sub36) * 1.25
    score += progressBonus(sub13) * 0.85
    score += progressBonus(sub27) * 0.5

    // 实时丝线成本惩罚（适度平滑，避免市价小幅波动引起整套机制翻选）
    const threadPrice = readThreadPrice(itemPrices, mech)
    if (threadPrice !== null) {
      score -= Math.min(45, threadPrice * 1.5)
    }

    // 难度与静态单刷基准图数惩罚（避免因推进少量进度而引发换机制）
    const rule9 = sub9 ? getSubRule(sub9.id) : null
    const diff = Number(rule9?.difficulty || 2)
    const baseRate9 = positiveFinite(rule9?.ratePerMap) || 1
    const baseMaps9 = sub9 ? Math.max(1, Math.ceil((sub9.target || 30) / baseRate9)) : 10
    score -= diff * 14 + baseMaps9 * 1.1

    threadMechScore.set(mech, score)
  }

  const scoreByThreadMap = (ch, extraFn = null) => {
    if (!ch || ch.completed) return []
    const scored = ch.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      const mech = sr?.mechanicId || null
      let score = mech ? (threadMechScore.get(mech) || 0) : 0
      score += progressBonus(sub) * 0.6
      if (sr?.difficulty) score -= sr.difficulty * 8
      if (extraFn) score += extraFn(sub, sr, mech)
      return { sub, score }
    })
    return pickTopK(ch, scored)
  }

  const sel36 = scoreByThreadMap(ch36)
  selectedByChallenge.set(36, sel36)
  const chosen36Mechs = new Set(sel36.map((id) => getSubRule(id)?.mechanicId).filter(Boolean))

  const sel9 = scoreByThreadMap(ch9, (_sub, _sr, mech) => (chosen36Mechs.has(mech) ? 140 : 0))
  selectedByChallenge.set(9, sel9)
  const chosenThreadMechs = new Set([
    ...chosen36Mechs,
    ...sel9.map((id) => getSubRule(id)?.mechanicId).filter(Boolean)
  ])

  const sel13 = scoreByThreadMap(ch13, (_sub, sr, mech) => {
    let bonus = chosenThreadMechs.has(mech) ? 130 : 0
    if (sr?.threadReq) bonus += 25 // 在常规刷图波次即可顺带推进
    return bonus
  })
  selectedByChallenge.set(13, sel13)

  const sel27 = scoreByThreadMap(ch27, (_sub, sr, mech) => {
    let bonus = chosenThreadMechs.has(mech) ? 150 : 0
    // 魂井之仆/猎魔精华/背叛神龛/菌潮箱子/裂隙迷雾/军团近卫等触发成本低
    if (sr?.difficulty === 1) bonus += 55
    else if (sr?.difficulty === 2) bonus += 25
    else if (sr?.difficulty >= 3) bonus -= 35
    return bonus
  })
  selectedByChallenge.set(27, sel27)

  // 2. 无丝线 8 机制联选（#8 / #12 协同打分）
  const ch8 = getCh(8)
  const ch12 = getCh(12)
  const nonThreadPartnerBonus = new Set()
  for (const subId of sel27) {
    const sr = getSubRule(subId)
    for (const modId of sr?.atlasBinding?.secondaryModuleIds || []) {
      const baseMech = modId.replace(/_utility$/, '')
      nonThreadPartnerBonus.add(baseMech)
    }
  }

  const nonThreadScore = new Map()
  for (const mech of NON_THREAD_MECHANICS) {
    let score = 0
    if (preferredSet.has(mech)) score += 1000
    if (excludedSet.has(mech)) score -= 1200

    const sub8 = ch8?.subItems.find((s) => getSubRule(s.id)?.mechanicId === mech)
    const sub12 = ch12?.subItems.find((s) => getSubRule(s.id)?.mechanicId === mech)
    const needs8 = Boolean(ch8 && !ch8.completed && sub8 && !sub8.completed)
    const needs12 = Boolean(ch12 && !ch12.completed && sub12 && !sub12.completed)

    score += ([needs8, needs12].filter(Boolean).length) * 100
    if (needs8 && needs12) score += 75
    if (nonThreadPartnerBonus.has(mech)) score += 45

    score += progressBonus(sub8) * 1.15
    score += progressBonus(sub12) * 1.15

    const sr8 = sub8 ? getSubRule(sub8.id) : null
    const sr12 = sub12 ? getSubRule(sub12.id) : null
    const diff = ((sr8?.difficulty || 2) + (sr12?.difficulty || 2)) / 2
    const baseMaps = Math.max(
      sub8 ? Math.ceil((sub8.target || 30) / (positiveFinite(sr8?.ratePerMap) || 1)) : 0,
      sub12 ? Math.ceil((sub12.target || 10) / (positiveFinite(sr12?.ratePerMap) || 1)) : 0
    )
    score -= diff * 18 + baseMaps * 1.8
    nonThreadScore.set(mech, score)
  }

  const pickNonThread = (ch, boostMechs = null) => {
    if (!ch || ch.completed) return []
    const scored = ch.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      const mech = sr?.mechanicId || null
      let score = mech ? (nonThreadScore.get(mech) || 0) : 0
      score += progressBonus(sub) * 0.5
      if (boostMechs && mech && boostMechs.has(mech)) score += 120
      if (sr?.difficulty) score -= sr.difficulty * 10
      return { sub, score }
    })
    return pickTopK(ch, scored)
  }

  const sel8 = pickNonThread(ch8)
  selectedByChallenge.set(8, sel8)
  const chosen8Mechs = new Set(sel8.map((id) => getSubRule(id)?.mechanicId).filter(Boolean))
  const sel12 = pickNonThread(ch12, chosen8Mechs)
  selectedByChallenge.set(12, sel12)

  // 3. #32 古灵遭遇战（3 选 2：蓝王/红王/贤主）
  const ch32 = getCh(32)
  const ch30 = getCh(30)
  const ch40 = getCh(40)
  if (ch32 && !ch32.completed) {
    const scored32 = ch32.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      const inf = sr?.influenceReq
      const mech = sr?.mechanicId
      let score = 0
      if (preferredSet.has(mech) || preferredSet.has(inf)) score += 1000
      if (excludedSet.has(mech) || excludedSet.has(inf)) score -= 1200
      score += progressBonus(sub) * 1.4
      if (inf === 'maven') {
        // 守卫/征服者波次开贤主毁灭游戏天然 2~4 首领/图，与 #30/#40.3 深度协同
        if ((ch30 && !ch30.completed) || (ch40 && !ch40.completed)) score += 110
        // #33 未完成且有守卫/忆境/图鉴贤主缺口时适度向贤主见证倾斜（不压垮偏好/排除或已有高进度）
        if (
          atlas33State.active &&
          (pendingMavenSet.has('formed') ||
            pendingMavenSet.has('twisted') ||
            pendingMavenSet.has('elderslayers') ||
            pendingMavenSet.has('forgotten') ||
            atlas33State.needAtlasMaven)
        ) {
          score += 45
        }
        score += 20
      } else if (inf === 'eater') {
        // 丝线波次与梦魇波次默认偏蓝王
        score += 35
      } else if (inf === 'exarch') {
        score += 25
      }
      score -= (sr?.difficulty || 2) * 10
      return { sub, score }
    })
    selectedByChallenge.set(32, pickTopK(ch32, scored32))
  }

  // 4. #40 宏大目标（6 选 4）
  if (ch40 && !ch40.completed) {
    const hasThreadWaves = Boolean((ch36 && !ch36.completed) || (ch9 && !ch9.completed) || !getCh(24)?.completed)
    const hasGuardianWaves = Boolean((ch30 && !ch30.completed) || (selectedByChallenge.get(32) || []).includes('32.3'))
    const scored40 = ch40.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      let score = 0
      if (sr?.mechanicId && preferredSet.has(sr.mechanicId)) score += 1000
      if (sr?.mechanicId && excludedSet.has(sr.mechanicId)) score -= 1200
      score += progressBonus(sub) * 1.5
      if (sub.id === '40.4') score += hasThreadWaves ? 180 : 120
      if (sub.id === '40.3') score += hasGuardianWaves ? 170 : 100
      if (sub.id === '40.5') score += 150
      if (sub.id === '40.6') score += 165
      if (sub.id === '40.2') score -= 120 // 50 次终极迷宫无法与刷图叠加
      if (sub.id === '40.1') score -= 220 // 100 级耗时最长
      score -= (sr?.difficulty || 3) * 15
      return { sub, score }
    })
    selectedByChallenge.set(40, pickTopK(ch40, scored40))
  }

  // 5. #39（85 级巅峰 10 选 3）先选，再反馈覆盖 #34（普通巅峰 10 选 5），均接入本地 L1 门票价格感知打分
  // 当 #33 未完成且「恐惧 (feared)」未完成时，为尚未见证的恐惧 5 位首领施加适度正向加权（不硬锁，兼顾已有进度、门票价与难度平衡）
  const ch39 = getCh(39)
  const ch34 = getCh(34)
  const fearedPending = atlas33State.active && pendingMavenSet.has('feared')
  if (ch39 && !ch39.completed) {
    const price39 = buildChallengePriceAdjuster(ch39, {
      subItemPrices,
      itemPrices,
      defaultRefChaos: 120,
      weight: 55
    })
    const scored39 = ch39.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      const sub34 = ch34?.subItems[sub.index - 1]
      let score = progressBonus(sub) * 1.2 - (sr?.difficulty || 4) * 30 + price39.scoreFor(sub.id)
      if (ch34 && !ch34.completed && sub34 && !sub34.completed) score += 40
      const fearedTargetId = FEARED_SUB_INDEX_TO_TARGET_ID[sub.index]
      if (fearedPending && fearedTargetId && !witnessedTargets[fearedTargetId]) {
        score += 22
      }
      return { sub, score }
    })
    selectedByChallenge.set(39, pickTopK(ch39, scored39))
  }
  const chosen39Indexes = new Set(
    (selectedByChallenge.get(39) || []).map((id) => Number(id.split('.')[1]))
  )
  if (ch34 && !ch34.completed) {
    const price34 = buildChallengePriceAdjuster(ch34, {
      subItemPrices,
      itemPrices,
      defaultRefChaos: 80,
      weight: 55
    })
    const scored34 = ch34.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      let score = progressBonus(sub) * 1.2 - (sr?.difficulty || 3) * 25 + price34.scoreFor(sub.id)
      if (chosen39Indexes.has(sub.index)) score += 240 // 被 #39 免费覆盖
      const fearedTargetId = FEARED_SUB_INDEX_TO_TARGET_ID[sub.index]
      if (fearedPending && fearedTargetId && !witnessedTargets[fearedTargetId]) {
        score += 32
      }
      return { sub, score }
    })
    selectedByChallenge.set(34, pickTopK(ch34, scored34))
  }

  // 6. #37 梦魇巢穴（5 选 3）与 #30 凶兆压顶（17 选 12）
  const ch37 = getCh(37)
  if (ch37 && !ch37.completed) {
    const scored37 = ch37.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      return { sub, score: progressBonus(sub) * 1.3 - (sr?.difficulty || 3) * 25 }
    })
    selectedByChallenge.set(37, pickTopK(ch37, scored37))
  }
  const chosen37SubIdx = new Set(
    (selectedByChallenge.get(37) || []).map((id) => Number(id.split('.')[1]))
  )
  if (ch30 && !ch30.completed) {
    const scored30 = ch30.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      let score = progressBonus(sub) * 1.2 - (sr?.difficulty || 2) * 30
      if (sr?.mapFilter?.mapPool === 'guardian_conqueror') score += 80
      // #30.13..17 对应 #37.1..5
      if (sub.index >= 13 && chosen37SubIdx.has(sub.index - 12)) score += 50
      const guardianRef = GUARDIAN_SUB_ID_TO_MAVEN_TARGET[sub.id]
      if (
        atlas33State.active &&
        guardianRef &&
        pendingMavenSet.has(guardianRef.groupId) &&
        !witnessedTargets[guardianRef.targetId]
      ) {
        score += 35
      }
      return { sub, score }
    })
    selectedByChallenge.set(30, pickTopK(ch30, scored30))
  }

  // 7. 其余通用 pick_k 挑战（#15 / #18 / #21 / #22 / #23 / #25 / #26 / #28 / #38）
  // 对可买门票/物品类挑战（#15 / #22 / #23 / #28 与 #21.6）接入本地 L1 连续价格惩罚，彻底取消 #21.6 <-> #28.11 不合理双向硬绑与 #23 盲跳 23.16
  const ch19 = getCh(19)
  const PRICE_AWARE_REF_BY_CHALLENGE = Object.freeze({
    15: 5,
    22: 10,
    23: 15,
    28: 45
  })
  for (const idx of [15, 18, 21, 22, 23, 25, 26, 28, 38]) {
    const ch = getCh(idx)
    if (!ch || ch.completed) continue
    const priceAdjuster = PRICE_AWARE_REF_BY_CHALLENGE[idx]
      ? buildChallengePriceAdjuster(ch, {
          subItemPrices,
          itemPrices,
          defaultRefChaos: PRICE_AWARE_REF_BY_CHALLENGE[idx],
          weight: 55
        })
      : null
    const scored = ch.subItems.map((sub) => {
      const sr = getSubRule(sub.id)
      let score = progressBonus(sub) * 1.2 - (sr?.difficulty || 2) * 20
      if (sr?.mechanicId && preferredSet.has(sr.mechanicId)) score += 1000
      if (sr?.mechanicId && excludedSet.has(sr.mechanicId)) score -= 1200
      if (priceAdjuster) {
        score += priceAdjuster.scoreFor(sub.id)
      }
      if (idx === 25 && sub.id === '25.5' && ch19 && !ch19.completed) score += 80
      // #21.6 萨瑞斯需门票「漆黑巴雅」：相对 21.1~21.5 零门票免费沙海项施加直接连续价格惩罚，取消无条件联动硬加分
      if (idx === 21 && sub.id === '21.6') {
        const p216 = readSubItemPrice(subItemPrices, itemPrices, '21.6')
          ?? readSubItemPrice(subItemPrices, itemPrices, '28.11')
        if (p216 !== null) {
          score -= computeDirectPricePenalty(p216, 36)
        }
      }
      if (idx === 28 && sub.id === '28.8' && sel13.includes('13.9')) score += 45
      if (idx === 28 && sub.id === '28.1' && chosenThreadMechs.has('ultimatum')) score += 90
      // #23 无 L1 价格兜底时按经典高价传奇图（多里亚尼迷城 23.17 / 宗师大厅 23.18 / 暮光古庙 23.15 / 维克塔广场 23.11）降权，
      // 彻底取消 sub.index >= 16 盲目跳过便宜的阿尔伦神柱(23.16)
      if (idx === 23 && readSubItemPrice(subItemPrices, itemPrices, sub.id) === null) {
        if (sub.id === '23.17' || sub.id === '23.18') score -= 60
        else if (sub.id === '23.15') score -= 25
        else if (sub.id === '23.11') score -= 20
      }
      return { sub, score }
    })
    selectedByChallenge.set(idx, pickTopK(ch, scored))
  }

  return selectedByChallenge
}

function buildTargetEntry(ch, rule, { subIds = null, role = 'primary', rulesIndex, lang = 'zh' } = {}) {
  const isEn = lang === 'en'
  let subItems = []
  if (Array.isArray(subIds) && subIds.length > 0) {
    const idSet = new Set(subIds)
    subItems = ch.subItems
      .filter((s) => idSet.has(s.id))
      .map((s) => {
        const sr = rulesIndex.subById.get(s.id)
        return {
          id: s.id,
          index: s.index,
          textCn: s.textCn,
          textEn: s.textEn,
          text: isEn ? s.textEn : s.textCn,
          current: s.current,
          target: s.target,
          remaining: s.remaining,
          completed: s.completed,
          ratePerMap: positiveFinite(sr?.ratePerMap) || 1,
          estimatedMaps: estimateSubMaps(s, sr),
          mechanicId: sr?.mechanicId || rule?.mechanicId || null,
          tipCn: sr?.tipCn || '',
          tipEn: sr?.tipEn || '',
          tip: isEn ? (sr?.tipEn || sr?.tipCn || '') : (sr?.tipCn || '')
        }
      })
  }
  const targetCompleted = subItems.length > 0
    ? (Boolean(ch.completed) || subItems.every((s) => s.completed))
    : Boolean(ch.completed)
  return {
    challengeIndex: ch.index,
    slug: ch.slug,
    titleCn: ch.titleCn,
    titleEn: ch.titleEn,
    title: isEn ? ch.titleEn : ch.titleCn,
    descCn: ch.descCn || '',
    descEn: ch.descEn || '',
    description: isEn ? (ch.descEn || ch.descCn || '') : (ch.descCn || ch.descEn || ''),
    role,
    current: ch.current,
    target: ch.target,
    remaining: ch.remaining,
    completed: targetCompleted,
    subItems,
    tipCn: rule?.tipCn || '',
    tipEn: rule?.tipEn || '',
    tip: isEn ? (rule?.tipEn || rule?.tipCn || '') : (rule?.tipCn || '')
  }
}

function buildAtlasObjectiveFromId(id, weight, extraVariants = null, extraNodeIds = []) {
  const strategy = STRATEGY_BY_ID.get(id)
  const secondary = SECONDARY_BY_ID.get(id)
  const base = strategy || secondary
  if (!base) {
    if (!extraNodeIds.length) return null
    return {
      id,
      name: mechanicLabel(id, 'zh'),
      categoryId: null,
      weight,
      coreNodeIds: [...extraNodeIds],
      recommendedNodeIds: [],
      optionalNodeIds: [],
      defaultVariants: { ...(extraVariants || {}) }
    }
  }
  return {
    id: base.id,
    name: base.name,
    categoryId: base.categoryId || base.categoryIds?.[0] || null,
    categoryIds: base.categoryIds || (base.categoryId ? [base.categoryId] : []),
    smallPoolMode: base.smallPoolMode || null,
    weight,
    coreNodeIds: [...new Set([...(base.coreNodeIds || []), ...extraNodeIds])],
    recommendedNodeIds: [...(base.recommendedNodeIds || [])],
    optionalNodeIds: [...(base.optionalNodeIds || [])],
    defaultVariants: {
      ...(base.defaultVariants || {}),
      ...(extraVariants || {})
    }
  }
}

function solveWaveAtlasAndSetup({
  atlasGraph,
  objectives,
  budget,
  threadSpecs,
  extras = [],
  influence = 'any',
  mapFilter,
  mapHintCn,
  mapHintEn,
  itemPrices,
  serverId = 'cn',
  lang = 'zh',
  excludedNodeIds = [],
  preferKeepNodeIds = [],
  lookaheadNodeIds = [],
  respecMode = 'none'
}) {
  const fixedThreadIds = (threadSpecs || [])
    .filter((t) => t?.kind === 'fixed' && t.id)
    .map((t) => t.id)
  const multiThread = fixedThreadIds.length >= 2

  let atlasPlan = null
  let allocatedNodeIds = []

  if (atlasGraph && objectives.length > 0) {
    const solved = solveWeightedAtlasPlan(atlasGraph, {
      budget,
      objectives,
      multiThread,
      threadIds: fixedThreadIds,
      excludedNodeIds,
      preferKeepNodeIds,
      lookaheadNodeIds,
      respecMode,
      lang
    })
    const encoded = encodeAtlasTreeUrl({
      allocatedNodeIds: solved.allocatedNodeIds,
      variants: solved.variants,
      serverId
    })
    allocatedNodeIds = solved.allocatedNodeIds
    atlasPlan = {
      allocatedNodeIds: solved.allocatedNodeIds,
      variants: solved.variants,
      usedPoints: solved.usedPoints,
      budget: solved.budget,
      remainingPoints: solved.remainingPoints,
      officialUrl: encoded.url,
      cnUrl: encoded.cnUrl,
      intlUrl: encoded.intlUrl,
      hash: encoded.hash,
      activeMechanics: solved.activeObjectives,
      activeModules: solved.activeModules,
      conflictNotes: solved.conflictNotes,
      riskWarnings: solved.riskWarnings,
      statsSummary: solved.statsSummary,
      solveMs: solved.solveMs
    }
  }

  const resolvedSetup = resolveAtlasMapSetup({
    customMapSetup: {
      threads: threadSpecs || [],
      extras: extras || [],
      influence: influence || 'any',
      mapHint: mapHintCn || '',
      mapHintEn: mapHintEn || mapHintCn || ''
    },
    allocatedNodeIds,
    itemPrices,
    lang
  })

  const mapSetup = {
    ...resolvedSetup,
    minTier: mapFilter?.minTier ?? 1,
    minAtlasDrops: mapFilter?.minAtlasDrops ?? 0,
    mapPool: mapFilter?.mapPool || 'any',
    mapPoolLabel:
      (lang === 'en' ? mapFilter?.customPoolLabelEn : mapFilter?.customPoolLabelCn) ||
      mapPoolLabel(mapFilter?.mapPool || 'any', lang)
  }

  return { atlasPlan, mapSetup }
}

const TARGETED_ONLY_MAP_POOLS = new Set([
  'unique_map',
  'side_area',
  'pinnacle',
  'uber_pinnacle',
  'labyrinth',
  'maven_invitations',
  'atlas_mixed'
])

/**
 * 兜底安全网显式判定某挑战是否真正需要推荐异界天赋盘。
 * 特定地图 / 门票 / 首领 / #33 异界圆满收尾 / #16 虚空石 / #37 单刷梦魇 / #40.1/.2 均无需改盘。
 */
function needsAtlasPlanForCleanup(ch, rule, subIds, rulesIndex) {
  if (!ch || !rule) return false
  if (rule.phaseGroup === 'quick_misc' || rule.phaseGroup === 'boss_unique') return false
  if (rule.phaseGroup === 'atlas_progression') {
    return ch.index === 10 || ch.index === 11
  }
  if (rule.phaseGroup === 'endgame_grind') {
    if (ch.index === 40 && Array.isArray(subIds) && subIds.length > 0) {
      return subIds.some((id) => !['40.1', '40.2'].includes(id))
    }
    return false
  }
  if (ch.index === 13 && Array.isArray(subIds) && subIds.length > 0) {
    return subIds.some((id) => Boolean(rulesIndex.subById.get(id)?.threadReq))
  }
  if (ch.index === 21 && Array.isArray(subIds) && subIds.length > 0) {
    return subIds.some((id) => id !== '21.6')
  }
  if (rule.mapFilter?.mapPool && TARGETED_ONLY_MAP_POOLS.has(rule.mapFilter.mapPool)) {
    return false
  }
  return rule.phaseGroup === 'mapping_mechanic'
}

/**
 * 确定性阶段骨序 + 势力连续性 + 可选黏性保序（`preferredWaveOrder`）。
 * - 未传入 `preferredWaveOrder` 时：严格按阶段骨序（开荒/无丝线 → 主势力终局 → 贤主守卫）排布，
 *   消除无锚点非对称 TSP 导致的「波次 1 ↔ 波次 5」剧烈跳变与 DFS/贪心分支突变；
 * - 传入 `preferredWaveOrder` 时：存量刷图波次严格保留相对顺序，已完成波次自然移出，
 *   新冒出的波次温和追加到对应同势力段末尾（绝不插到当前排第 1 的进行中波次之前）。
 */
function orderMappingDraftsMinimizingRespec(mappingDrafts, atlasGraph, budget, preferredWaveOrder = []) {
  const skeletonById = new Map()
  if (atlasGraph) {
    for (const draft of mappingDrafts) {
      const fixedThreadIds = (draft.threadSpecs || [])
        .filter((t) => t?.kind === 'fixed' && t.id)
        .map((t) => t.id)
      const sol = solveWeightedAtlasPlan(atlasGraph, {
        budget,
        objectives: draft.objectives || [],
        multiThread: fixedThreadIds.length >= 2,
        threadIds: fixedThreadIds,
        respecMode: 'none'
      })
      skeletonById.set(draft.id, sol.allocatedNodeIds)
    }
  }

  if (mappingDrafts.length <= 1) {
    return { orderedMapping: [...mappingDrafts], skeletonById }
  }

  const stageRank = (draft) => STAGE_BONE_ORDER[draft.stageType] ?? 75
  const isFrontStage = (draft) => (
    draft.stageType === 'atlas_progression' || draft.stageType === 'non_thread_combo'
  )
  const isMavenWave = (draft) => (
    draft.stageType === 'guardian_maven' || draft.influence === 'maven'
  )

  // 同步让 2-机制的 thread_combo 排在 3-机制之后，以便后续零散蓝王收尾波次（沙海/终局/梦魇/祭坛）直接无缝并入较宽松的那套蓝王盘，进一步压低总套盘数
  const deterministicCompare = (a, b) => {
    const ra = stageRank(a)
    const rb = stageRank(b)
    if (ra !== rb) return ra - rb
    if (a.stageType === 'thread_combo' && b.stageType === 'thread_combo') {
      const aPrimaryCount = (a.threadSpecs || []).length
      const bPrimaryCount = (b.threadSpecs || []).length
      const aCoreCount = collectRequiredCoreNodes([a]).size
      const bCoreCount = collectRequiredCoreNodes([b]).size
      if (bCoreCount !== aCoreCount) return bCoreCount - aCoreCount
      if (bPrimaryCount !== aPrimaryCount) return bPrimaryCount - aPrimaryCount
    }
    return String(a.id).localeCompare(String(b.id))
  }

  const sortDeterministic = (drafts) => {
    const front = drafts.filter(isFrontStage).sort(deterministicCompare)
    const maven = drafts.filter((w) => !isFrontStage(w) && isMavenWave(w)).sort(deterministicCompare)
    const main = drafts.filter((w) => !isFrontStage(w) && !isMavenWave(w))

    // 主势力段按显式势力（eater / exarch）连续聚合，保证势力切换次数最少
    const hasEater = main.some((w) => w.influence === 'eater')
    const hasExarch = main.some((w) => w.influence === 'exarch')
    let orderedMain = []
    if (hasEater && hasExarch) {
      const eaterGroup = main.filter((w) => w.influence === 'eater').sort(deterministicCompare)
      const exarchGroup = main.filter((w) => w.influence === 'exarch').sort(deterministicCompare)
      const anyGroup = main.filter((w) => w.influence !== 'eater' && w.influence !== 'exarch').sort(deterministicCompare)
      orderedMain = [...eaterGroup, ...exarchGroup, ...anyGroup]
    } else {
      orderedMain = [...main].sort(deterministicCompare)
    }

    return [...front, ...orderedMain, ...maven]
  }

  const cleanPinned = Array.isArray(preferredWaveOrder)
    ? preferredWaveOrder.map((id) => String(id || '').trim()).filter(Boolean)
    : []

  if (cleanPinned.length === 0) {
    return {
      orderedMapping: sortDeterministic(mappingDrafts),
      skeletonById
    }
  }

  const pinnedRank = new Map(cleanPinned.map((id, idx) => [id, idx]))
  const existing = mappingDrafts
    .filter((w) => pinnedRank.has(w.id))
    .sort((a, b) => pinnedRank.get(a.id) - pinnedRank.get(b.id))
  const newlyAdded = sortDeterministic(mappingDrafts.filter((w) => !pinnedRank.has(w.id)))

  if (existing.length === 0) {
    return {
      orderedMapping: newlyAdded,
      skeletonById
    }
  }

  const result = [...existing]
  for (const w of newlyAdded) {
    // 绝不把新冒出的波次插到排第 1 的进行中波次之前（除非当前排第 1 已经是更后期的贤主波次且新波次是前期开图）
    if (isMavenWave(w)) {
      let insertAt = result.length
      for (let i = result.length - 1; i >= 0; i -= 1) {
        if (isMavenWave(result[i])) {
          insertAt = i + 1
          break
        }
      }
      result.splice(insertAt, 0, w)
      continue
    }

    if (isFrontStage(w)) {
      let lastFrontIdx = -1
      for (let i = 0; i < result.length; i += 1) {
        if (isFrontStage(result[i])) lastFrontIdx = i
      }
      if (lastFrontIdx >= 0) {
        result.splice(lastFrontIdx + 1, 0, w)
      } else {
        // 已有进行中的非前期波次时，追到首个贤主波次前，不抢占波次 1
        const firstMavenIdx = result.findIndex(isMavenWave)
        const insertAt = firstMavenIdx >= 0 ? Math.max(1, firstMavenIdx) : result.length
        result.splice(insertAt, 0, w)
      }
      continue
    }

    // 主势力段新波次（如残余估算冒出的 cleanup/endgame）：追加到同势力最后一个存量波次之后
    const targetInf = w.influence && w.influence !== 'any' ? w.influence : null
    let insertAt = -1
    if (targetInf) {
      for (let i = result.length - 1; i >= 0; i -= 1) {
        if (result[i].influence === targetInf) {
          insertAt = i + 1
          break
        }
      }
    }
    if (insertAt < 0) {
      const firstMavenIdx = result.findIndex(isMavenWave)
      insertAt = firstMavenIdx >= 0 ? firstMavenIdx : result.length
    }
    // 严格保护排第 1 的进行中波次不被挤走
    insertAt = Math.max(1, insertAt)
    result.splice(insertAt, 0, w)
  }

  return {
    orderedMapping: result,
    skeletonById
  }
}

function mergeObjectivesForBoardGroup(waveDrafts, { compact = false } = {}) {
  const byId = new Map()
  for (const draft of waveDrafts) {
    for (const obj of draft.objectives || []) {
      if (!obj || !obj.id) continue
      const existing = byId.get(obj.id)
      if (!existing) {
        byId.set(obj.id, {
          id: obj.id,
          name: obj.name,
          categoryId: obj.categoryId || null,
          categoryIds: [...(obj.categoryIds || [])],
          smallPoolMode: obj.smallPoolMode || null,
          weight: Number(obj.weight || 50),
          coreNodeIds: [...new Set(obj.coreNodeIds || [])],
          recommendedNodeIds: [...new Set(obj.recommendedNodeIds || [])],
          optionalNodeIds: [...new Set(obj.optionalNodeIds || [])],
          defaultVariants: { ...(obj.defaultVariants || {}) }
        })
      } else {
        existing.coreNodeIds = [...new Set([...existing.coreNodeIds, ...(obj.coreNodeIds || [])])]
        existing.recommendedNodeIds = [...new Set([...existing.recommendedNodeIds, ...(obj.recommendedNodeIds || [])])]
        existing.optionalNodeIds = [...new Set([...existing.optionalNodeIds, ...(obj.optionalNodeIds || [])])]
        if (Number(obj.weight || 50) > existing.weight) {
          existing.weight = Number(obj.weight || 50)
          existing.defaultVariants = { ...existing.defaultVariants, ...(obj.defaultVariants || {}) }
        } else {
          existing.defaultVariants = { ...(obj.defaultVariants || {}), ...existing.defaultVariants }
        }
      }
    }
  }

  const merged = [...byId.values()].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
  if (!compact) return merged
  // 精简合盘模式：保证全部核心节点（core + extraNodeIds）100% 保留，适当压缩次要 recommended/optional 以便装下同势力多波次
  return merged.map((obj) => ({
    ...obj,
    smallPoolMode: 'none',
    recommendedNodeIds: [],
    optionalNodeIds: []
  }))
}

function collectRequiredCoreNodes(waveDrafts, { essentialOnly = false } = {}) {
  const required = new Set()
  const SOFT_SECONDARY_IDS = new Set([
    'map_sustain',
    'shrines_utility',
    'strongboxes_utility',
    'essence_utility',
    'torment_utility'
  ])
  for (const draft of waveDrafts) {
    for (const obj of draft.objectives || []) {
      if (!obj) continue
      if (essentialOnly && SOFT_SECONDARY_IDS.has(obj.id) && Number(obj.weight || 0) < 70) {
        continue
      }
      for (const nid of obj.coreNodeIds || []) {
        if (nid) required.add(String(nid))
      }
    }
  }
  return required
}

function collectGroupThreadMeta(waveDrafts) {
  const threadIds = new Set()
  let multiThread = false
  for (const draft of waveDrafts) {
    const fixed = (draft.threadSpecs || [])
      .filter((t) => t?.kind === 'fixed' && t.id)
      .map((t) => t.id)
    if (fixed.length >= 2) multiThread = true
    for (const id of fixed) threadIds.add(id)
  }
  if (threadIds.size >= 2) multiThread = true
  return { multiThread, threadIds: [...threadIds] }
}

function resolveGroupInfluence(waveDrafts) {
  const explicit = new Set()
  for (const draft of waveDrafts) {
    if (draft.influence && draft.influence !== 'any') explicit.add(draft.influence)
  }
  if (explicit.size === 0) return 'any'
  if (explicit.size === 1) return [...explicit][0]
  return 'conflict'
}

function hasAllRequiredNodes(allocatedNodeIds, requiredCoreNodes) {
  const allocSet = new Set((allocatedNodeIds || []).map(String))
  for (const nid of requiredCoreNodes) {
    if (!allocSet.has(nid)) return false
  }
  return true
}

function buildBoardGroupTitle(groupWaves, groupInfluence, sameInfIndex, sameInfTotal, lang = 'zh') {
  const isEn = lang === 'en'
  const isEarly = groupWaves.every(
    (w) => w.stageType === 'atlas_progression' || w.stageType === 'non_thread_combo'
  )
  const suffix = sameInfTotal > 1 ? ` ${String.fromCharCode(65 + sameInfIndex)}` : ''
  if (isEarly) {
    return isEn ? `Early Atlas & Zero-Thread Board${suffix}` : `前期开图与无丝线盘${suffix}`
  }
  if (groupInfluence === 'maven') {
    return isEn ? `Maven Destructive Play Board${suffix}` : `贤主守卫盘${suffix}`
  }
  if (groupInfluence === 'eater') {
    return isEn ? `Eater of Worlds Core Board${suffix}` : `蓝王主力盘${suffix}`
  }
  if (groupInfluence === 'exarch') {
    return isEn ? `Searing Exarch Core Board${suffix}` : `红王主力盘${suffix}`
  }
  return isEn ? `General Mapping Board${suffix}` : `综合刷图盘${suffix}`
}

/**
 * 甜点合盘：沿已稳定排序的刷图波次做连续贪心装箱（同势力隔离 + 核心节点 100% 不裁），
 * 组内所有波次共用同一套异界天赋盘（盘内 0 洗点），组间执行序列感知求解最小化换盘洗点。
 */
function packAndSolveAtlasBoardGroups({
  orderedMapping,
  atlasGraph,
  budget,
  serverId = 'cn',
  lang = 'zh'
}) {
  if (!orderedMapping || orderedMapping.length === 0) {
    return { boardGroups: [], atlasPlanByWaveId: new Map(), groupMetaByWaveId: new Map() }
  }

  const isFrontStage = (w) => (
    w.stageType === 'atlas_progression' || w.stageType === 'non_thread_combo'
  )

  const canMergeIntoGroup = (groupWaves, candidate) => {
    if (!atlasGraph) return false
    // 前期无丝线盘与终局丝线/守卫盘分盘，避免前期 5 无丝线机制与终局丝线互相挤占点数
    if (isFrontStage(groupWaves[0]) !== isFrontStage(candidate)) return false

    const combined = [...groupWaves, candidate]
    if (resolveGroupInfluence(combined) === 'conflict') return false

    const requiredCoreNodes = collectRequiredCoreNodes(combined, { essentialOnly: false })
    const essentialCoreNodes = collectRequiredCoreNodes(combined, { essentialOnly: true })
    const { multiThread, threadIds } = collectGroupThreadMeta(combined)

    // 先尝试完整模式（保留 recommended/optional）
    const fullObjectives = mergeObjectivesForBoardGroup(combined, { compact: false })
    const fullSol = solveWeightedAtlasPlan(atlasGraph, {
      budget,
      objectives: fullObjectives,
      multiThread,
      threadIds,
      respecMode: 'none'
    })
    if (fullSol.usedPoints <= budget && hasAllRequiredNodes(fullSol.allocatedNodeIds, requiredCoreNodes)) {
      return { ok: true, compact: false, skeleton: fullSol.allocatedNodeIds }
    }

    // 再尝试精简核心模式（压缩次要 optional/recommended，严守全部主攻与关键核心节点 100% 命中）
    const compactObjectives = mergeObjectivesForBoardGroup(combined, { compact: true })
    const compactSol = solveWeightedAtlasPlan(atlasGraph, {
      budget,
      objectives: compactObjectives,
      multiThread,
      threadIds,
      respecMode: 'none'
    })
    if (compactSol.usedPoints <= budget && hasAllRequiredNodes(compactSol.allocatedNodeIds, essentialCoreNodes)) {
      return { ok: true, compact: true, skeleton: compactSol.allocatedNodeIds }
    }

    return { ok: false }
  }

  // Step A: 连续区间贪心装箱
  const rawGroups = []
  for (const draft of orderedMapping) {
    if (rawGroups.length === 0) {
      rawGroups.push({ waves: [draft], compact: false, skeleton: null })
      continue
    }
    const current = rawGroups[rawGroups.length - 1]
    const mergedCheck = canMergeIntoGroup(current.waves, draft)
    if (mergedCheck.ok) {
      current.waves.push(draft)
      current.compact = mergedCheck.compact
      current.skeleton = mergedCheck.skeleton
    } else {
      rawGroups.push({ waves: [draft], compact: false, skeleton: null })
    }
  }

  // Step B: 预计算每组无约束骨架（供相邻组 lookahead 前瞻复用）
  for (const g of rawGroups) {
    g.influence = resolveGroupInfluence(g.waves)
    g.requiredCoreNodes = collectRequiredCoreNodes(g.waves, { essentialOnly: g.compact })
    g.objectives = mergeObjectivesForBoardGroup(g.waves, { compact: g.compact })
    const meta = collectGroupThreadMeta(g.waves)
    g.multiThread = meta.multiThread
    g.threadIds = meta.threadIds
    if (atlasGraph && !g.skeleton && g.objectives.length > 0) {
      const sk = solveWeightedAtlasPlan(atlasGraph, {
        budget,
        objectives: g.objectives,
        multiThread: g.multiThread,
        threadIds: g.threadIds,
        respecMode: 'none'
      })
      g.skeleton = sk.allocatedNodeIds
    }
  }

  // 统计同类方案组数量以便按需标注 A / B
  const bucketTotals = new Map()
  const bucketKeyOf = (g) => {
    const isEarly = g.waves.every(isFrontStage)
    return isEarly ? 'early' : (g.influence || 'any')
  }
  for (const g of rawGroups) {
    const key = bucketKeyOf(g)
    bucketTotals.set(key, (bucketTotals.get(key) || 0) + 1)
  }
  const bucketCursors = new Map()

  // Step C: 方案组之间执行序列感知求解，透出方案组级洗点并校验核心节点 100% 命中
  const boardGroups = []
  const atlasPlanByWaveId = new Map()
  const groupMetaByWaveId = new Map()
  let prevAllocated = null
  let prevGroupId = null

  for (let i = 0; i < rawGroups.length; i += 1) {
    const g = rawGroups[i]
    const nextSkeleton = i < rawGroups.length - 1 ? (rawGroups[i + 1].skeleton || []) : []
    const preferKeepNodeIds = prevAllocated || []
    const hasSeqContext = preferKeepNodeIds.length > 0 || nextSkeleton.length > 0

    let atlasPlan = null
    if (atlasGraph && g.objectives.length > 0) {
      let solved = solveWeightedAtlasPlan(atlasGraph, {
        budget,
        objectives: g.objectives,
        multiThread: g.multiThread,
        threadIds: g.threadIds,
        preferKeepNodeIds,
        lookaheadNodeIds: nextSkeleton,
        respecMode: hasSeqContext ? 'conserve' : 'none'
      })
      // 安全兜底：若序列保守权重挤掉了任意必需核心节点，自动回退为标准求解保证 100% 核心不丢
      if (hasSeqContext && !hasAllRequiredNodes(solved.allocatedNodeIds, g.requiredCoreNodes)) {
        solved = solveWeightedAtlasPlan(atlasGraph, {
          budget,
          objectives: g.objectives,
          multiThread: g.multiThread,
          threadIds: g.threadIds,
          respecMode: 'none'
        })
      }
      const encoded = encodeAtlasTreeUrl({
        allocatedNodeIds: solved.allocatedNodeIds,
        variants: solved.variants,
        serverId
      })
      atlasPlan = {
        allocatedNodeIds: solved.allocatedNodeIds,
        variants: solved.variants,
        usedPoints: solved.usedPoints,
        budget: solved.budget,
        remainingPoints: solved.remainingPoints,
        officialUrl: encoded.url,
        cnUrl: encoded.cnUrl,
        intlUrl: encoded.intlUrl,
        hash: encoded.hash,
        activeMechanics: solved.activeObjectives,
        activeModules: solved.activeModules,
        conflictNotes: solved.conflictNotes,
        riskWarnings: solved.riskWarnings,
        statsSummary: solved.statsSummary,
        solveMs: solved.solveMs
      }
    }

    let respecFromPrev = 0
    let reusedFromPrev = 0
    let fromBoardGroupId = null
    if (atlasPlan) {
      if (prevAllocated) {
        const currSet = new Set(atlasPlan.allocatedNodeIds)
        let reused = 0
        for (const nid of prevAllocated) {
          if (currSet.has(nid)) reused += 1
        }
        reusedFromPrev = reused
        respecFromPrev = prevAllocated.length - reused
        fromBoardGroupId = prevGroupId
      }
      prevAllocated = atlasPlan.allocatedNodeIds
    }

    const bKey = bucketKeyOf(g)
    const sameIdx = bucketCursors.get(bKey) || 0
    bucketCursors.set(bKey, sameIdx + 1)
    const sameTotal = bucketTotals.get(bKey) || 1
    const titleCn = buildBoardGroupTitle(g.waves, g.influence, sameIdx, sameTotal, 'zh')
    const titleEn = buildBoardGroupTitle(g.waves, g.influence, sameIdx, sameTotal, 'en')
    const groupId = `board_${g.waves.map((w) => w.id).join('__')}`
    prevGroupId = groupId

    const groupObj = {
      id: groupId,
      order: i + 1,
      titleCn,
      titleEn,
      title: lang === 'en' ? titleEn : titleCn,
      influence: g.influence,
      compactMode: g.compact,
      respecFromPrev,
      reusedFromPrev,
      fromBoardGroupId,
      atlasTree: atlasPlan,
      atlasPlan,
      waveIds: g.waves.map((w) => w.id),
      waves: []
    }
    boardGroups.push(groupObj)

    for (let wi = 0; wi < g.waves.length; wi += 1) {
      const w = g.waves[wi]
      atlasPlanByWaveId.set(w.id, atlasPlan)
      groupMetaByWaveId.set(w.id, {
        groupObj,
        boardGroupId: groupId,
        boardOrder: i + 1,
        indexInBoard: wi,
        sharedAtlasBoard: g.waves.length > 1,
        sameBoardAsPrev: wi > 0
      })
    }
  }

  return { boardGroups, atlasPlanByWaveId, groupMetaByWaveId }
}

const TIERED_MAP_POOLS = new Set([
  't16',
  'guardian_conqueror',
  'originator',
  'nightmare',
  'red'
])

/**
 * 判断波次地图配置是否已携带显式地图等阶（如 T16+/T14+/T17）。
 * 只要已显示地图等阶，就不再重复输出冗余的 [区域等级 ≥81/83] 胶囊；
 * 仅在无地图等阶概念的条目（如 85 级终极巅峰首领、81+ 门票边区）才保留等级胶囊。
 */
export function hasExplicitMapTier(mapSetup) {
  if (!mapSetup) return false
  const pool = mapSetup.mapPool || 'any'
  const minTier = Number(mapSetup.minTier || 0)
  if (TIERED_MAP_POOLS.has(pool)) return true
  if (pool === 'side_area' && minTier >= 14) return true
  if (pool === 'any' && minTier > 1) return true
  return false
}

/**
 * 从波次实际挂载的全部未完成目标（含主攻与所有顺带目标）自动编译极简悬停执行指引：
 * - 顶部准备横排仅放真正必放的丝线与必备耗材（过滤可选逃课道具），且每项自带结构化悬停详情 details；
 * - 地图硬门槛在已有显式等阶时关闭冗余区域等级胶囊（showAreaLevelChip）；
 * - 动作短语彻底过滤自然发生的纯废话动作，将同主题动作合并为 1~2 行精炼短语，并为每条短语提供完整悬停 details。
 */
function compileWaveExecutionGuide({
  draft,
  mapSetup,
  rulesIndex,
  mergedByIndex = null,
  lang = 'zh',
  preserveLockedWave = false
}) {
  const isEn = lang === 'en'
  const targets = Array.isArray(draft?.targets) ? draft.targets : []

  // 1. 收集波次内目标对应的规则项：
  //    - activeRuleEntries 仅包含未完成项（用于当前仍需执行的局内动作与必带耗材）；
  //    - allRuleEntries 在锁定波次模式下包含本波全部锁定目标（用于保持丝线溯源详情与地图硬门槛稳定，绝不因某子项完成而变孤儿丝线）。
  const collectRuleEntries = ({ includeCompleted = false } = {}) => {
    const entries = []
    for (const target of targets) {
      const parentRule = rulesIndex.byIndex.get(target.challengeIndex)
      const allSubs = Array.isArray(target.subItems) ? target.subItems : []
      if (allSubs.length > 0) {
        const pickedSubs = includeCompleted
          ? allSubs
          : (target.completed ? [] : allSubs.filter((s) => !s.completed))
        for (const sub of pickedSubs) {
          const sr = rulesIndex.subById.get(sub.id)
          const ref = `#${sub.id}`
          if (sr) {
            entries.push({
              ref,
              challengeIndex: target.challengeIndex,
              subId: sub.id,
              role: target.role,
              rule: sr,
              parentRule,
              targetObj: target,
              subObj: sub
            })
          } else if (parentRule) {
            entries.push({
              ref,
              challengeIndex: target.challengeIndex,
              subId: sub.id,
              role: target.role,
              rule: parentRule,
              parentRule: null,
              targetObj: target,
              subObj: sub
            })
          }
        }
      } else if (parentRule && (includeCompleted || !target.completed)) {
        entries.push({
          ref: `#${target.challengeIndex}`,
          challengeIndex: target.challengeIndex,
          subId: null,
          role: target.role,
          rule: parentRule,
          parentRule: null,
          targetObj: target,
          subObj: null
        })
      }
    }
    return entries
  }

  const ruleEntries = collectRuleEntries({ includeCompleted: false })
  const structuralRuleEntries = preserveLockedWave
    ? collectRuleEntries({ includeCompleted: true })
    : ruleEntries

  const pushUniqueRef = (arr, ref) => {
    if (ref && !arr.includes(ref)) arr.push(ref)
  }

  const formatProgressText = (current, target, remaining, completed = false) => {
    const t = Number(target || 0)
    const c = Number(current || 0)
    const r = Number(remaining ?? Math.max(0, t - c))
    if (completed || (t > 0 && r <= 0)) {
      return t > 1
        ? (isEn ? `${c}/${t} (Done)` : `${c}/${t}（已完成）`)
        : (isEn ? 'Done' : '已完成')
    }
    if (t > 1) {
      return isEn ? `${c}/${t} (${r} left)` : `${c}/${t}，差 ${r}`
    }
    return isEn ? 'Incomplete' : '未完成'
  }

  const makeDetailFromEntry = (entry, note = '') => {
    if (!entry) return null
    const tObj = entry.targetObj
    const sObj = entry.subObj
    const current = sObj ? sObj.current : (tObj ? tObj.current : null)
    const target = sObj ? sObj.target : (tObj ? tObj.target : null)
    const remaining = sObj ? sObj.remaining : (tObj ? tObj.remaining : null)
    const completed = Boolean(sObj ? (sObj.completed || tObj?.completed) : tObj?.completed)
    return {
      ref: entry.ref,
      challengeIndex: entry.challengeIndex,
      challengeTitle: tObj?.title || `#${entry.challengeIndex}`,
      subId: entry.subId || null,
      subText: sObj ? (sObj.text || '') : (tObj?.description || ''),
      current,
      target,
      remaining,
      completed,
      progressText: target ? formatProgressText(current, target, remaining, completed) : '',
      note: String(note || '').trim()
    }
  }

  const mergeDetailIntoList = (list, detail) => {
    if (!detail) return
    const key = detail.ref || `${detail.challengeIndex ?? 'x'}:${detail.subId ?? ''}`
    const existing = list.find(
      (d) => (d.ref || `${d.challengeIndex ?? 'x'}:${d.subId ?? ''}`) === key
    )
    if (!existing) {
      list.push({ ...detail })
      return
    }
    if (detail.note) {
      if (!existing.note) {
        existing.note = detail.note
      } else if (!existing.note.includes(detail.note)) {
        existing.note = `${existing.note}${isEn ? '; ' : '；'}${detail.note}`
      }
    }
  }

  const targetByIndex = new Map(targets.map((t) => [t.challengeIndex, t]))

  const sortAndCompactDetails = (list) => {
    const byChallenge = new Map()
    for (const d of list) {
      if (d.challengeIndex !== null && d.challengeIndex !== undefined && d.subId) {
        if (!byChallenge.has(d.challengeIndex)) byChallenge.set(d.challengeIndex, [])
        byChallenge.get(d.challengeIndex).push(d)
      }
    }

    const collapsedIndices = new Set()
    for (const [chIdx, items] of byChallenge.entries()) {
      if (items.length >= 3) collapsedIndices.add(chIdx)
    }

    const compacted = []
    const emittedCollapsed = new Set()
    for (const d of list) {
      if (d.challengeIndex !== null && collapsedIndices.has(d.challengeIndex)) {
        if (emittedCollapsed.has(d.challengeIndex)) continue
        emittedCollapsed.add(d.challengeIndex)
        const groupItems = byChallenge.get(d.challengeIndex) || [d]
        const tObj = targetByIndex.get(d.challengeIndex) || null
        const chMerged = mergedByIndex?.get(d.challengeIndex) || null
        const current = tObj?.current ?? chMerged?.current ?? null
        const target = tObj?.target ?? chMerged?.target ?? groupItems.length
        const remaining = tObj?.remaining ?? chMerged?.remaining ?? (current !== null ? Math.max(0, target - current) : null)
        const uniqueNotes = []
        for (const gi of groupItems) {
          if (gi.note && !uniqueNotes.includes(gi.note)) uniqueNotes.push(gi.note)
        }
        compacted.push({
          ref: `#${d.challengeIndex}`,
          challengeIndex: d.challengeIndex,
          challengeTitle: d.challengeTitle || tObj?.title || `#${d.challengeIndex}`,
          subId: null,
          subText: tObj?.description || (chMerged ? (isEn ? chMerged.descEn : chMerged.descCn) : ''),
          current,
          target,
          remaining,
          progressText: target ? formatProgressText(current, target, remaining) : '',
          note: uniqueNotes.join(isEn ? '; ' : '；')
        })
      } else {
        compacted.push(d)
      }
    }

    const parseSubOrder = (subId) => {
      if (!subId) return 0
      const parts = String(subId).split('.')
      return Number(parts[1] || 0)
    }
    return compacted.sort((a, b) => {
      const ca = a.challengeIndex ?? 999
      const cb = b.challengeIndex ?? 999
      if (ca !== cb) return ca - cb
      return parseSubOrder(a.subId) - parseSubOrder(b.subId)
    })
  }

  // 2. 合并地图硬约束（取所有挂载目标的最严交集）
  let minTier = Number(mapSetup?.minTier || draft?.mapFilter?.minTier || 1)
  let minAreaLevel = Number(mapSetup?.minAreaLevel || 0)
  let rarity = mapSetup?.rarity || 'any'
  let minAtlasDrops = Number(mapSetup?.minAtlasDrops || draft?.mapFilter?.minAtlasDrops || 0)
  let minExplicitMods = Number(mapSetup?.minExplicitMods || 0)
  const mapPool = mapSetup?.mapPool || draft?.mapFilter?.mapPool || 'any'
  const constraintSources = {
    tier: [],
    rarity: [],
    atlasDrops: [],
    areaLevel: [],
    explicitMods: [],
    influence: []
  }

  const applyConstraint = (mc, ref) => {
    if (!mc || typeof mc !== 'object') return
    if (Number(mc.minTier) > 0) {
      if (Number(mc.minTier) > minTier) minTier = Number(mc.minTier)
      if (Number(mc.minTier) >= minTier) pushUniqueRef(constraintSources.tier, ref)
    }
    if (Number(mc.minAreaLevel) > 0) {
      if (Number(mc.minAreaLevel) > minAreaLevel) minAreaLevel = Number(mc.minAreaLevel)
      pushUniqueRef(constraintSources.areaLevel, ref)
    }
    if (mc.rarity === 'rare') {
      rarity = 'rare'
      pushUniqueRef(constraintSources.rarity, ref)
    }
    if (Number(mc.minAtlasDrops) > 0) {
      if (Number(mc.minAtlasDrops) > minAtlasDrops) minAtlasDrops = Number(mc.minAtlasDrops)
      pushUniqueRef(constraintSources.atlasDrops, ref)
    }
    if (Number(mc.minExplicitMods) > 0) {
      if (Number(mc.minExplicitMods) > minExplicitMods) minExplicitMods = Number(mc.minExplicitMods)
      pushUniqueRef(constraintSources.explicitMods, ref)
    }
  }

  for (const entry of structuralRuleEntries) {
    // 子规则优先，同时继承父规则的通用地图约束（例如 #36、#30、#37）
    if (entry.parentRule?.mapConstraints) {
      applyConstraint(entry.parentRule.mapConstraints, entry.ref)
    }
    if (entry.rule?.mapConstraints) {
      applyConstraint(entry.rule.mapConstraints, entry.ref)
    }
    const infReq = entry.rule?.influenceReq || entry.parentRule?.influenceReq
    if (infReq && infReq === mapSetup?.influenceId) {
      pushUniqueRef(constraintSources.influence, entry.ref)
    }
  }

  const showAreaLevelChip = Boolean(
    minAreaLevel > 0 && !hasExplicitMapTier({ ...mapSetup, minTier, mapPool })
  )

  // 同步回写最严地图硬门槛到 mapSetup（保证卡片胶囊与单测一致）
  const nextMapSetup = {
    ...mapSetup,
    minTier,
    minAreaLevel,
    showAreaLevelChip,
    rarity,
    minAtlasDrops,
    minExplicitMods
  }

  // 3. 合并顶部准备横排：丝线（附溯源 + 结构化悬停详情）+ 真正必带耗材/门票（彻底排除可选逃课道具）
  const threadSourcesById = new Map()
  const threadEntriesById = new Map()
  const anyThreadSources = []
  const anyThreadEntries = []
  for (const entry of structuralRuleEntries) {
    const req = entry.rule?.threadReq || entry.parentRule?.threadReq
    if (!req) continue
    if (req.id === 'any') {
      pushUniqueRef(anyThreadSources, entry.ref)
      anyThreadEntries.push(entry)
    } else if (req.id) {
      if (!threadSourcesById.has(req.id)) threadSourcesById.set(req.id, [])
      if (!threadEntriesById.has(req.id)) threadEntriesById.set(req.id, [])
      pushUniqueRef(threadSourcesById.get(req.id), entry.ref)
      threadEntriesById.get(req.id).push(entry)
    }
  }

  const hasMultiplying = Boolean(nextMapSetup.hasMultiplying)
  const prepThreads = (nextMapSetup.threads || []).map((t) => {
    const refs = [...(threadSourcesById.get(t.id) || [])]
    const details = []
    for (const entry of threadEntriesById.get(t.id) || []) {
      mergeDetailIntoList(details, makeDetailFromEntry(entry))
    }
    if ((t.count || 0) >= 8 || refs.length === 0) {
      for (const r of anyThreadSources) pushUniqueRef(refs, r)
      for (const entry of anyThreadEntries) {
        mergeDetailIntoList(details, makeDetailFromEntry(entry))
      }
    }
    if (refs.length === 0 && hasMultiplying) {
      const refLabel = isEn ? '30266 Multiplying' : '30266 倍增词缀'
      pushUniqueRef(refs, refLabel)
      mergeDetailIntoList(details, {
        ref: refLabel,
        challengeIndex: null,
        challengeTitle: isEn ? 'Atlas Passive: Multiplying (30266)' : '异界天赋：倍增词缀（30266）',
        subId: null,
        subText: isEn
          ? 'Cheap Threads slotted to trigger explicit modifier scaling'
          : '用于触发倍增词缀节点增幅的廉价凑数丝线',
        current: null,
        target: null,
        remaining: null,
        progressText: '',
        note: ''
      })
    }
    return {
      ...t,
      sourceRefs: refs,
      details: sortAndCompactDetails(details)
    }
  })

  const consumableMap = new Map()
  const optionalPrepNotesByRef = new Map()
  const registerConsumable = (item, entry = null) => {
    if (!item || !item.id) return
    const ref = entry?.ref || null
    // 非必需的可选逃课道具（如雾魇宝珠、佣兵凭证）不放入顶部必带耗材横排，转而收进对应动作的悬停详情中
    if (item.optional) {
      if (ref) {
        const label = isEn ? (item.labelEn || item.labelCn || item.id) : (item.labelCn || item.labelEn || item.id)
        const noteText = isEn ? `Optional cheese/guarantee: ${label}` : `可选道具：${label}`
        if (!optionalPrepNotesByRef.has(ref)) optionalPrepNotesByRef.set(ref, [])
        if (!optionalPrepNotesByRef.get(ref).includes(noteText)) {
          optionalPrepNotesByRef.get(ref).push(noteText)
        }
      }
      return
    }
    const existing = consumableMap.get(item.id)
    if (!existing) {
      const details = []
      if (entry) mergeDetailIntoList(details, makeDetailFromEntry(entry))
      consumableMap.set(item.id, {
        id: item.id,
        labelCn: item.labelCn || item.shortLabel || item.name || item.id,
        labelEn: item.labelEn || item.shortLabel || item.name || item.id,
        label: isEn
          ? (item.labelEn || item.shortLabel || item.name || item.id)
          : (item.labelCn || item.shortLabel || item.name || item.id),
        countPerMap: item.countPerMap ?? item.count ?? null,
        mode: item.mode || 'carry',
        optional: false,
        marketSpecId: item.marketSpecId || null,
        priceText: item.priceText || '',
        sourceRefs: ref ? [ref] : [],
        details
      })
    } else {
      if (item.countPerMap && (!existing.countPerMap || item.countPerMap > existing.countPerMap)) {
        existing.countPerMap = item.countPerMap
      }
      if (!existing.marketSpecId && item.marketSpecId) existing.marketSpecId = item.marketSpecId
      if (ref) pushUniqueRef(existing.sourceRefs, ref)
      if (entry) mergeDetailIntoList(existing.details, makeDetailFromEntry(entry))
    }
  }

  for (const extra of nextMapSetup.extras || []) {
    registerConsumable(extra, null)
  }
  for (const entry of ruleEntries) {
    for (const p of entry.parentRule?.prepItems || []) {
      registerConsumable(p, entry)
    }
    for (const p of entry.rule?.prepItems || []) {
      registerConsumable(p, entry)
    }
  }

  const prepConsumables = [...consumableMap.values()]
    .map((c) => ({ ...c, details: sortAndCompactDetails(c.details) }))
    .sort((a, b) => a.id.localeCompare(b.id))

  // 4. 合并极简动作短语：过滤自然发生的纯废话动作，保留不做就会漏的主动动作并附完整悬停 details
  const actionMap = new Map()
  const registerAction = (act, entry = null, customDetail = null) => {
    if (!act || !act.key || act.passive) return
    const textCn = act.textCn || ''
    const textEn = act.textEn || textCn
    const noteCn = act.noteCn || ''
    const noteEn = act.noteEn || noteCn
    const ref = customDetail?.ref || entry?.ref || null

    let detailItem = customDetail
    if (!detailItem && entry) {
      const optNotes = optionalPrepNotesByRef.get(entry.ref) || []
      const baseNote = isEn ? noteEn : noteCn
      // 仅当 note 与短语本身不同时才作为额外补充说明，避免悬停里无意义复读短语
      const mergedNotes = []
      if (baseNote && baseNote !== (isEn ? textEn : textCn)) mergedNotes.push(baseNote)
      for (const on of optNotes) {
        const keyword = on.replace(/^可选道具：|^Optional cheese\/guarantee:\s*/, '').split(/[（(]/)[0].trim()
        if (!baseNote || !keyword || !baseNote.includes(keyword)) {
          mergedNotes.push(on)
        }
      }
      detailItem = makeDetailFromEntry(entry, mergedNotes.join(isEn ? '; ' : '；'))
    }

    const existing = actionMap.get(act.key)
    if (!existing) {
      const details = []
      if (detailItem) mergeDetailIntoList(details, detailItem)
      actionMap.set(act.key, {
        key: act.key,
        textCn,
        textEn,
        text: isEn ? textEn : textCn,
        noteCn,
        noteEn,
        note: isEn ? noteEn : noteCn,
        priority: Number(act.priority || 50),
        sourceRefs: ref ? [ref] : [],
        mergedKeys: [act.key],
        details
      })
    } else {
      if (Number(act.priority || 50) > existing.priority) {
        existing.priority = Number(act.priority || 50)
        existing.textCn = textCn
        existing.textEn = textEn
        existing.text = isEn ? textEn : textCn
        if (noteCn) existing.noteCn = noteCn
        if (noteEn) existing.noteEn = noteEn
        existing.note = isEn ? existing.noteEn : existing.noteCn
      }
      if (ref) pushUniqueRef(existing.sourceRefs, ref)
      if (!existing.mergedKeys.includes(act.key)) existing.mergedKeys.push(act.key)
      if (detailItem) mergeDetailIntoList(existing.details, detailItem)
    }
  }

  for (const entry of ruleEntries) {
    for (const act of entry.parentRule?.inMapActions || []) {
      registerAction(act, entry)
    }
    for (const act of entry.rule?.inMapActions || []) {
      registerAction(act, entry)
    }
  }

  // 补充 #33 异界点数 / 贤主之邀重叠顺带动作，按实际邀约组精准区分守卫(4次)/回忆(3次)/恐惧(5位)，绝不张冠李戴
  const overlap = draft?.atlasOverlap
  if (overlap && typeof overlap === 'object') {
    const ch33Target = targets.find((t) => t.challengeIndex === 33) || null
    const ch33Merged = mergedByIndex?.get(33) || null
    const ch33Title = ch33Target?.title
      || (ch33Merged ? (isEn ? ch33Merged.titleEn : ch33Merged.titleCn) : (isEn ? 'Amazingly Accomplished Atlas' : '异界圆满'))
    const ch33Current = ch33Target?.current ?? ch33Merged?.current ?? null
    const ch33TargetNum = ch33Target?.target ?? ch33Merged?.target ?? 150
    const ch33Remaining = ch33Target?.remaining ?? ch33Merged?.remaining ?? (ch33Current !== null ? Math.max(0, ch33TargetNum - ch33Current) : null)
    const makeDetail33 = (subTextCn, subTextEn, noteCn, noteEn) => ({
      ref: '#33',
      challengeIndex: 33,
      challengeTitle: ch33Title,
      subId: '33.1',
      subText: isEn ? subTextEn : subTextCn,
      current: ch33Current,
      target: ch33TargetNum,
      remaining: ch33Remaining,
      progressText: ch33Current !== null ? formatProgressText(ch33Current, ch33TargetNum, ch33Remaining) : '',
      note: isEn ? noteEn : noteCn
    })

    const mavenGroups = Array.isArray(overlap.mavenGroupIds) ? overlap.mavenGroupIds : []
    const guardianMavenGroups = mavenGroups.filter((g) =>
      g === 'formed' || g === 'twisted' || g === 'elderslayers' || g === 'forgotten'
    )
    if (mavenGroups.includes('remembered')) {
      registerAction({
        key: 'atlas_overlap_remembered_maven',
        textCn: '3 张回忆终点图开贤主见证',
        textEn: 'Maven Witness 3 Memory finales',
        noteCn: '3 张回忆链终点图切换贤主见证（买「回忆」通货开链勿错买成「回响」门票），凑齐找奇拉克领「回忆」邀约',
        noteEn: 'Switch to Maven Witness on all 3 final Memory maps (buy Memory currency, NOT Echo tickets), then claim The Remembered from Kirac',
        priority: 82
      }, null, makeDetail33(
        '「回忆」贤主之邀（+2 异界天赋点）',
        'The Remembered Maven Invitation (+2 Atlas pts)',
        '3 张回忆链终点图切换贤主见证（买「回忆」通货开链勿错买成「回响」门票），凑齐找奇拉克领「回忆」邀约',
        'Switch to Maven Witness on all 3 final Memory maps (buy Memory currency, NOT Echo tickets), then claim The Remembered from Kirac'
      ))
    }
    if (mavenGroups.includes('feared')) {
      registerAction({
        key: 'atlas_overlap_feared_maven',
        textCn: '恐惧同开贤主见证（终极裂界双吃）',
        textEn: 'Maven Witness Feared (Uber Elder x2)',
        noteCn: '恐惧相关首领同开贤主见证 + 凶险命运；终极裂界者可一趟双吃塑界+裂界，凑齐 5 位找奇拉克领恐惧邀约',
        noteEn: 'Enable Maven Witness + Grim Fate on Feared bosses (Uber Elder witnesses both Shaper & Elder at once; claim The Feared from Kirac at 5/5)',
        priority: 86
      }, null, makeDetail33(
        '「恐惧」贤主之邀（+2 异界天赋点）',
        'The Feared Maven Invitation (+2 Atlas pts)',
        '恐惧相关首领同开贤主见证 + 凶险命运；终极裂界者可一趟双吃塑界+裂界，凑齐 5 位找奇拉克领恐惧邀约',
        'Enable Maven Witness + Grim Fate on Feared bosses (Uber Elder witnesses both Shaper & Elder at once; claim The Feared from Kirac at 5/5)'
      ))
    }
    if (guardianMavenGroups.length > 0) {
      registerAction({
        key: 'atlas_overlap_kirac_witness',
        textCn: '满 4 次见证找奇拉克领邀约',
        textEn: 'Claim 4-witness invites from Kirac',
        noteCn: '每组守卫/虚空忆境凑齐 4 次贤主见证后找奇拉克领邀约拿 #33 天赋点',
        noteEn: 'Claim each 4-boss Guardian/Synthesis Maven Invitation from Kirac after 4 witnesses for #33 points',
        priority: 78
      }, null, makeDetail33(
        '特殊贤主之邀（每组 4 次见证领邀约）',
        'Special Maven Invitations (4 witnesses per group)',
        '每组守卫/虚空忆境凑齐 4 次贤主见证后找奇拉克领邀约拿 #33 天赋点',
        'Claim each 4-boss Guardian/Synthesis Maven Invitation from Kirac after 4 witnesses for #33 points'
      ))
    }
    if (Array.isArray(overlap.categories) && overlap.categories.includes('nightmareMaps') && /另\s*\d+\s*种/.test(overlap.summaryTextCn || '')) {
      registerAction({
        key: 'atlas_overlap_nightmare_extra',
        textCn: '补通另 2 种梦魇图拿满 5 点',
        textEn: 'Clear other 2 T17s for 5/5 pts',
        noteCn: '另 2 种 T17 梦魇图各补通 1 次拿满梦魇 5 点',
        noteEn: 'Clear the other 2 T17 Nightmare maps once each for 5/5 Nightmare pts',
        priority: 76
      }, null, makeDetail33(
        '梦魇地图异界天赋点（5/5）',
        'Nightmare Map Atlas Points (5/5)',
        '另 2 种 T17 梦魇图各补通 1 次拿满梦魇 5 点',
        'Clear the other 2 T17 Nightmare maps once each for 5/5 Nightmare pts'
      ))
    }
  }

  // 4b. 智能合并同主题动作（压缩成 1~2 行极简短语，全部细节与补充说明完整收进悬停 details）
  const absorbAction = (targetKey, sourceKey) => {
    const targetAct = actionMap.get(targetKey)
    const sourceAct = actionMap.get(sourceKey)
    if (!targetAct || !sourceAct || targetKey === sourceKey) return
    for (const r of sourceAct.sourceRefs) pushUniqueRef(targetAct.sourceRefs, r)
    for (const mk of sourceAct.mergedKeys) {
      if (!targetAct.mergedKeys.includes(mk)) targetAct.mergedKeys.push(mk)
    }
    for (const d of sourceAct.details) mergeDetailIntoList(targetAct.details, d)
    if (sourceAct.priority > targetAct.priority) targetAct.priority = sourceAct.priority
    actionMap.delete(sourceKey)
  }

  // (1) 命运类合并：同种命运升 3 阶吸收 #26 挑未点亮种类、#18 挑未满 30 次奖励、#10 开命运
  if (actionMap.has('invoke_fate_tier3')) {
    absorbAction('invoke_fate_tier3', 'pick_new_tier3_fate')
    absorbAction('invoke_fate_tier3', 'pick_needed_fate_reward')
    absorbAction('invoke_fate_tier3', 'invoke_fate_any')
  } else if (actionMap.has('invoke_fate_any')) {
    absorbAction('invoke_fate_any', 'pick_needed_fate_reward')
  }

  // (2) 沙海幻境类合并：按实际未满印记动态带出印记名，如「进沙海选愿景（优先纳薇拉印记）」
  const MIRAGE_SIGIL_KEYS = [
    { key: 'mirage_sigil_navira', cn: '纳薇拉', en: 'Navira' },
    { key: 'mirage_sigil_ruzhan', cn: '鲁詹', en: 'Ruzhan' },
    { key: 'mirage_sigil_kelari', cn: '凯拉里', en: 'Kelari' }
  ]
  const allMirageKeys = [
    'mirage_choose_wish',
    'mirage_sigil_navira',
    'mirage_sigil_ruzhan',
    'mirage_sigil_kelari',
    'mirage_kill_boss'
  ].filter((k) => actionMap.has(k))
  if (allMirageKeys.length >= 2) {
    const activeSigils = MIRAGE_SIGIL_KEYS.filter((s) => actionMap.has(s.key))
    const hasBoss = actionMap.has('mirage_kill_boss')
    const primaryKey = activeSigils.length === 1
      ? activeSigils[0].key
      : (actionMap.has('mirage_choose_wish') ? 'mirage_choose_wish' : allMirageKeys[0])
    for (const k of allMirageKeys) {
      if (k !== primaryKey) absorbAction(primaryKey, k)
    }
    const mergedMirage = actionMap.get(primaryKey)
    if (mergedMirage) {
      if (activeSigils.length > 0) {
        const cnNames = activeSigils.map((s) => s.cn).join('/')
        const enNames = activeSigils.map((s) => s.en).join('/')
        mergedMirage.textCn = `进沙海选愿景（优先${cnNames}印记）`
        mergedMirage.textEn = `Enter Mirage (${enNames} Sigils)`
      } else if (hasBoss) {
        mergedMirage.textCn = '进沙海选愿景并杀首领'
        mergedMirage.textEn = 'Enter Mirage: Wish & Boss'
      } else {
        mergedMirage.textCn = '进沙海选愿景'
        mergedMirage.textEn = 'Enter Mirage & pick Wish'
      }
      mergedMirage.text = isEn ? mergedMirage.textEn : mergedMirage.textCn
    }
  }

  // (3) 保险箱、精华、致命贪婪与试炼使者同主题合并
  if (actionMap.has('open_unique_strongboxes') && actionMap.has('open_strongboxes')) {
    absorbAction('open_unique_strongboxes', 'open_strongboxes')
  }
  if (actionMap.has('corrupt_meds_essence') && actionMap.has('kill_essences')) {
    absorbAction('corrupt_meds_essence', 'kill_essences')
  }
  if (actionMap.has('kill_trialmaster_map') && actionMap.has('finish_ultimatum_10')) {
    absorbAction('kill_trialmaster_map', 'finish_ultimatum_10')
    const tm = actionMap.get('kill_trialmaster_map')
    if (tm) {
      tm.textCn = '打满 10 轮贪婪刷试炼使者'
      tm.textEn = '10-wave Ultimatum Trialmaster'
      tm.text = isEn ? tm.textEn : tm.textCn
    }
  }

  const compactSourceRefs = (refs) => {
    const byParent = new Map()
    const ordered = []
    for (const r of refs) {
      const m = String(r).match(/^#(\d+)\.\d+$/)
      if (m) {
        const parent = `#${m[1]}`
        if (!byParent.has(parent)) byParent.set(parent, [])
        byParent.get(parent).push(r)
      }
      ordered.push(r)
    }
    const collapsedParents = new Set()
    for (const [parent, children] of byParent.entries()) {
      if (children.length >= 3) collapsedParents.add(parent)
    }
    const out = []
    for (const r of ordered) {
      const m = String(r).match(/^#(\d+)\.\d+$/)
      const normalized = m && collapsedParents.has(`#${m[1]}`) ? `#${m[1]}` : r
      if (!out.includes(normalized)) out.push(normalized)
    }
    return out
  }

  const actions = [...actionMap.values()]
    .map((act) => ({
      ...act,
      sourceRefs: compactSourceRefs(act.sourceRefs),
      details: sortAndCompactDetails(act.details)
    }))
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      return a.key.localeCompare(b.key)
    })

  // 5. 生成兼容的 mapSetup.mapHint（无硬门槛重复前缀，直接派生自编译后的精炼动作并保留关键 #33 重叠提醒；
  //    若刷图波次过滤自然发生动作后 actions 为空，必须显式置空 mapHint，避免界面回退展示过时硬编码文案）
  if (draft?.waveKind === 'mapping') {
    if (actions.length > 0) {
      const hintActions = actions.slice(0, 3)
      for (const act of actions) {
        if (act.key.startsWith('atlas_overlap_') && !hintActions.includes(act)) {
          hintActions.push(act)
        }
      }
      nextMapSetup.mapHint = hintActions.map((a) => a.text).join(' · ')
    } else {
      nextMapSetup.mapHint = ''
    }
  }

  const executionGuide = {
    prep: {
      threads: prepThreads,
      consumables: prepConsumables
    },
    map: {
      influenceId: nextMapSetup.influenceId || 'any',
      influenceLabel: nextMapSetup.influenceLabel || '',
      minTier,
      minAreaLevel,
      showAreaLevelChip,
      rarity,
      minAtlasDrops,
      minExplicitMods,
      mapPool,
      mapPoolLabel: nextMapSetup.mapPoolLabel || mapPoolLabel(mapPool, lang),
      sources: constraintSources
    },
    actions
  }

  return { executionGuide, mapSetup: nextMapSetup }
}

export const LOCKED_PLAN_SCHEMA_VERSION = 1

function deepCloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function serializeLockedAtlasPlan(ap) {
  if (!ap || !Array.isArray(ap.allocatedNodeIds) || ap.allocatedNodeIds.length === 0) return null
  const allocatedNodeIds = ap.allocatedNodeIds.map(String)
  const usedPoints = Number.isFinite(Number(ap.usedPoints)) ? Number(ap.usedPoints) : allocatedNodeIds.length
  const budget = Number.isFinite(Number(ap.budget)) ? Number(ap.budget) : Math.max(usedPoints, 150)
  return {
    allocatedNodeIds,
    variants: ap.variants && typeof ap.variants === 'object' ? { ...ap.variants } : {},
    usedPoints,
    budget,
    remainingPoints: Number.isFinite(Number(ap.remainingPoints))
      ? Number(ap.remainingPoints)
      : Math.max(0, budget - usedPoints),
    officialUrl: String(ap.officialUrl || ''),
    cnUrl: String(ap.cnUrl || ''),
    intlUrl: String(ap.intlUrl || ''),
    hash: String(ap.hash || ''),
    activeMechanics: Array.isArray(ap.activeMechanics) ? deepCloneJson(ap.activeMechanics) : [],
    activeModules: Array.isArray(ap.activeModules) ? deepCloneJson(ap.activeModules) : [],
    conflictNotes: Array.isArray(ap.conflictNotes) ? ap.conflictNotes.map(String) : [],
    riskWarnings: Array.isArray(ap.riskWarnings) ? ap.riskWarnings.map(String) : [],
    statsSummary: ap.statsSummary ? deepCloneJson(ap.statsSummary) : null
  }
}

function hydrateLockedAtlasPlan(rawAp, serverId = 'cn') {
  if (!rawAp || !Array.isArray(rawAp.allocatedNodeIds) || rawAp.allocatedNodeIds.length === 0) return null
  const cloned = deepCloneJson(rawAp)
  const url = serverId === 'intl'
    ? (cloned.intlUrl || cloned.officialUrl || cloned.cnUrl || '')
    : (cloned.cnUrl || cloned.officialUrl || cloned.intlUrl || '')
  return {
    ...cloned,
    allocatedNodeIds: cloned.allocatedNodeIds.map(String),
    officialUrl: url,
    solveMs: 0
  }
}

/**
 * 校验持久化锁定规划快照是否结构合法且与当前赛季目录一致。
 */
export function isValidLockedPlanSnapshot(snapshot, catalog = null) {
  if (!snapshot || typeof snapshot !== 'object') return false
  if (Number(snapshot.version) !== LOCKED_PLAN_SCHEMA_VERSION) return false
  if (!Array.isArray(snapshot.boardGroups) || !Array.isArray(snapshot.waves)) return false
  if (catalog && typeof catalog === 'object') {
    const catPatch = String(catalog.patch || '3.30')
    const catLeague = String(catalog.leagueId || 'Covens')
    if (String(snapshot.patch || '') !== catPatch || String(snapshot.leagueId || '') !== catLeague) {
      return false
    }
  }
  for (const g of snapshot.boardGroups) {
    if (!g || typeof g !== 'object' || !g.id || !Array.isArray(g.waveIds)) return false
    if (g.atlasPlan && !Array.isArray(g.atlasPlan.allocatedNodeIds)) return false
  }
  for (const w of snapshot.waves) {
    if (!w || typeof w !== 'object' || !w.id || !Array.isArray(w.targets)) return false
  }
  return true
}

/**
 * 从一次完整规划结果中提取不可变、可 JSON 序列化的锁定快照（固定波次序列、波次编号、
 * 每波挑战归属与全部异界天赋盘完整节点求解结果）。
 */
export function createLockedPlanSnapshot(
  plan,
  {
    createdAt = new Date().toISOString(),
    preferredMechanics = [],
    excludedMechanics = []
  } = {}
) {
  if (!plan || typeof plan !== 'object') return null

  const boardGroups = (plan.boardGroups || []).map((g, idx) => ({
    id: String(g.id),
    sourceGroupId: String(g.sourceGroupId || g.id),
    order: Number(g.order || idx + 1),
    titleCn: String(g.titleCn || g.title || ''),
    titleEn: String(g.titleEn || g.title || ''),
    influence: String(g.influence || 'any'),
    compactMode: Boolean(g.compactMode),
    respecFromPrev: Number(g.respecFromPrev || 0),
    reusedFromPrev: Number(g.reusedFromPrev || 0),
    fromBoardGroupId: g.fromBoardGroupId ? String(g.fromBoardGroupId) : null,
    waveIds: Array.isArray(g.waveIds)
      ? g.waveIds.map(String)
      : (g.waves || []).map((w) => String(w.id)),
    atlasPlan: serializeLockedAtlasPlan(g.atlasPlan || g.atlasTree)
  }))

  const boardGroupIdSet = new Set(boardGroups.map((g) => g.id))

  const waves = (plan.waves || []).map((w, idx) => {
    const frozenThreads = (w.mapSetup?.threads || [])
      .filter((t) => t && t.id)
      .map((t) => ({
        kind: 'fixed',
        id: String(t.id),
        count: Math.max(1, Number(t.count || 1))
      }))
    const frozenExtras = (w.mapSetup?.extras || [])
      .filter((e) => e && e.id)
      .map((e) => ({
        id: String(e.id),
        count: Math.max(1, Number(e.count || 1)),
        optional: Boolean(e.optional)
      }))
    const hasGroupBoard = Boolean(w.boardGroupId && boardGroupIdSet.has(String(w.boardGroupId)))
    const mf = w.mapFilter || {}
    return {
      id: String(w.id),
      order: Number(w.order || idx + 1),
      stageType: String(w.stageType || ''),
      waveKind: String(w.waveKind || 'targeted'),
      mappingOrder: w.mappingOrder ?? null,
      targetedOrder: w.targetedOrder ?? null,
      boardGroupId: w.boardGroupId ? String(w.boardGroupId) : null,
      boardOrder: w.boardOrder ?? null,
      indexInBoard: w.indexInBoard ?? null,
      sharedAtlasBoard: Boolean(w.sharedAtlasBoard),
      sameBoardAsPrev: Boolean(w.sameBoardAsPrev),
      difficulty: Number(w.difficulty || 3),
      titleCn: String(w.titleCn || w.title || ''),
      titleEn: String(w.titleEn || w.title || ''),
      subtitleCn: String(w.subtitleCn || w.subtitle || ''),
      subtitleEn: String(w.subtitleEn || w.subtitle || ''),
      initialEstimatedMaps: Math.max(0, Math.round(Number(w.estimatedMaps || 0))),
      respecFromPrev: w.respecFromPrev ?? null,
      reusedFromPrev: w.reusedFromPrev ?? null,
      prevMappingWaveId: w.prevMappingWaveId ? String(w.prevMappingWaveId) : null,
      targets: (w.targets || []).map((t) => {
        const hasSubs = Array.isArray(t.subItems) && t.subItems.length > 0
        const subInitialRemaining = hasSubs
          ? Object.fromEntries(t.subItems.map((s) => [String(s.id), Math.max(0, Number(s.remaining || 0))]))
          : null
        return {
          challengeIndex: Number(t.challengeIndex),
          role: String(t.role || 'primary'),
          subIds: hasSubs ? t.subItems.map((s) => String(s.id)) : null,
          initialRemaining: Math.max(0, Number(t.remaining || 0)),
          subInitialRemaining
        }
      }),
      threadSpecs: frozenThreads,
      extras: frozenExtras,
      influence: String(w.mapSetup?.influenceId || 'any'),
      mapFilter: {
        minTier: Number(w.mapSetup?.minTier ?? mf.minTier ?? 1),
        minAreaLevel: Number(w.mapSetup?.minAreaLevel ?? mf.minAreaLevel ?? 0),
        rarity: String(w.mapSetup?.rarity || mf.rarity || 'any'),
        minAtlasDrops: Number(w.mapSetup?.minAtlasDrops ?? mf.minAtlasDrops ?? 0),
        minExplicitMods: Number(w.mapSetup?.minExplicitMods ?? mf.minExplicitMods ?? 0),
        mapPool: String(w.mapSetup?.mapPool || mf.mapPool || 'any'),
        customPoolLabelCn: String(mf.customPoolLabelCn || ''),
        customPoolLabelEn: String(mf.customPoolLabelEn || '')
      },
      mapHintCn: String(w.mapHintCn ?? w.mapSetup?.mapHint ?? ''),
      mapHintEn: String(w.mapHintEn ?? w.mapSetup?.mapHint ?? ''),
      atlasOverlap: w.atlasOverlap ? deepCloneJson(w.atlasOverlap) : null,
      atlasPlan: hasGroupBoard ? null : serializeLockedAtlasPlan(w.atlasPlan)
    }
  })

  return {
    version: LOCKED_PLAN_SCHEMA_VERSION,
    patch: String(plan.patch || '3.30'),
    leagueId: String(plan.leagueId || 'Covens'),
    seasonCn: String(plan.seasonCn || '巫会'),
    seasonEn: String(plan.seasonEn || 'Covens'),
    createdAt: String(createdAt || new Date().toISOString()),
    resolvedAtlasBudget: Number(plan.summary?.resolvedAtlasBudget || 150),
    budgetSource: String(plan.summary?.budgetSource || 'default'),
    appliedPreferences: {
      preferred: [...new Set((preferredMechanics || []).map(String).filter(Boolean))].sort(),
      excluded: [...new Set((excludedMechanics || []).map(String).filter(Boolean))].sort()
    },
    selectedChoices: plan.selectedChoices ? deepCloneJson(plan.selectedChoices) : {},
    boardGroups,
    waves
  }
}

/**
 * 仅调整已锁定快照中的刷图波次顺序：
 * - 绝不改动任何波次的挑战内容、丝线配套或已锁定的异界天赋盘节点集合；
 * - 仅更新波次顺序编号、方案组顺次，保留原组 sourceGroupId 以支持拆分后再相邻重并，并按纯集合交集更新相邻洗点数。
 */
export function reorderLockedPlanWaves(lockedPlan, nextMappingWaveIds = []) {
  if (!isValidLockedPlanSnapshot(lockedPlan)) return lockedPlan
  const cloned = deepCloneJson(lockedPlan)
  const mappingWaves = cloned.waves.filter((w) => w.waveKind === 'mapping')
  const targetedWaves = cloned.waves.filter((w) => w.waveKind !== 'mapping')
  if (mappingWaves.length <= 1) return cloned

  const cleanIds = Array.isArray(nextMappingWaveIds)
    ? [...new Set(nextMappingWaveIds.map((id) => String(id || '').trim()).filter(Boolean))]
    : []
  if (cleanIds.length === 0) return cloned

  const rank = new Map(cleanIds.map((id, idx) => [id, idx]))
  const origIdx = new Map(mappingWaves.map((w, idx) => [w.id, idx]))
  const reorderedMapping = [...mappingWaves].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER
    const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER
    if (ra !== rb) return ra - rb
    return (origIdx.get(a.id) ?? 0) - (origIdx.get(b.id) ?? 0)
  })

  const origGroupById = new Map(cloned.boardGroups.map((g) => [g.id, g]))
  const origGroupBySourceId = new Map()
  for (const g of cloned.boardGroups) {
    const srcId = String(g.sourceGroupId || g.id)
    if (!origGroupBySourceId.has(srcId)) origGroupBySourceId.set(srcId, g)
  }

  const segments = []
  for (const w of reorderedMapping) {
    const directGroup = w.boardGroupId ? origGroupById.get(w.boardGroupId) : null
    const sourceGroupId = String(directGroup?.sourceGroupId || directGroup?.id || w.boardGroupId || `standalone_${w.id}`)
    const prevSeg = segments[segments.length - 1]
    if (prevSeg && prevSeg.sourceGroupId === sourceGroupId) {
      prevSeg.waves.push(w)
    } else {
      segments.push({ sourceGroupId, origGroup: directGroup || origGroupBySourceId.get(sourceGroupId) || null, waves: [w] })
    }
  }

  const seenGroupIds = new Map()
  const nextBoardGroups = []
  let prevGroupAllocated = null
  let prevGroupId = null
  let prevWaveAllocated = null
  let prevWaveId = null
  let mappingCounter = 0

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    const origGroup = seg.origGroup
    const baseId = seg.sourceGroupId
    const occ = (seenGroupIds.get(baseId) || 0) + 1
    seenGroupIds.set(baseId, occ)
    const groupId = occ === 1 ? baseId : `${baseId}__part${occ}`
    const groupAtlasPlan = origGroup?.atlasPlan
      ? deepCloneJson(origGroup.atlasPlan)
      : (seg.waves[0]?.atlasPlan ? deepCloneJson(seg.waves[0].atlasPlan) : null)

    let groupRespecFromPrev = 0
    let groupReusedFromPrev = 0
    let fromBoardGroupId = null
    if (groupAtlasPlan?.allocatedNodeIds?.length) {
      if (prevGroupAllocated) {
        const currSet = new Set(groupAtlasPlan.allocatedNodeIds)
        const reused = prevGroupAllocated.filter((nid) => currSet.has(nid)).length
        groupReusedFromPrev = reused
        groupRespecFromPrev = prevGroupAllocated.length - reused
        fromBoardGroupId = prevGroupId
      }
      prevGroupAllocated = groupAtlasPlan.allocatedNodeIds
    }
    prevGroupId = groupId

    nextBoardGroups.push({
      id: groupId,
      sourceGroupId: baseId,
      order: i + 1,
      titleCn: origGroup?.titleCn || seg.waves[0]?.titleCn || '',
      titleEn: origGroup?.titleEn || seg.waves[0]?.titleEn || '',
      influence: origGroup?.influence || seg.waves[0]?.influence || 'any',
      compactMode: Boolean(origGroup?.compactMode),
      respecFromPrev: groupRespecFromPrev,
      reusedFromPrev: groupReusedFromPrev,
      fromBoardGroupId,
      waveIds: seg.waves.map((w) => w.id),
      atlasPlan: groupAtlasPlan
    })

    for (let wi = 0; wi < seg.waves.length; wi += 1) {
      const w = seg.waves[wi]
      mappingCounter += 1
      w.mappingOrder = mappingCounter
      w.boardGroupId = groupId
      w.boardOrder = i + 1
      w.indexInBoard = wi
      w.sharedAtlasBoard = seg.waves.length > 1
      w.sameBoardAsPrev = wi > 0
      w.atlasPlan = null

      if (groupAtlasPlan?.allocatedNodeIds?.length) {
        if (prevWaveAllocated) {
          const currSet = new Set(groupAtlasPlan.allocatedNodeIds)
          const reused = prevWaveAllocated.filter((nid) => currSet.has(nid)).length
          w.reusedFromPrev = reused
          w.respecFromPrev = prevWaveAllocated.length - reused
          w.prevMappingWaveId = prevWaveId
        } else {
          w.reusedFromPrev = null
          w.respecFromPrev = null
          w.prevMappingWaveId = null
        }
        prevWaveAllocated = groupAtlasPlan.allocatedNodeIds
        prevWaveId = w.id
      }
    }
  }

  let leadingEarlyMappingCount = 0
  while (
    leadingEarlyMappingCount < reorderedMapping.length &&
    (reorderedMapping[leadingEarlyMappingCount].difficulty || 3) <= 2
  ) {
    leadingEarlyMappingCount += 1
  }
  const earlyTargeted = targetedWaves.filter((w) => (w.difficulty || 3) <= 2)
  const endgameTargeted = targetedWaves.filter((w) => (w.difficulty || 3) >= 3)
  const combinedWaves = [
    ...reorderedMapping.slice(0, leadingEarlyMappingCount),
    ...earlyTargeted,
    ...reorderedMapping.slice(leadingEarlyMappingCount),
    ...endgameTargeted
  ]
  combinedWaves.forEach((w, idx) => {
    w.order = idx + 1
  })

  cloned.boardGroups = nextBoardGroups
  cloned.waves = combinedWaves
  return cloned
}

function estimateLockedWaveRemainingMaps(lw, targets, mergedByIndex, rulesIndex, waveCompleted) {
  if (waveCompleted) return 0
  const primary = targets.filter((t) => t.role !== 'synergy')
  const checkTargets = primary.length > 0 ? primary : targets
  const activeTargets = checkTargets.filter((t) => !t.completed)
  if (activeTargets.length === 0) return 0

  const isSumStage =
    lw.stageType === 'boss_unique' ||
    lw.stageType === 'nightmare_t17' ||
    lw.stageType === 'endgame_pinnacle'

  const lockedTargetByIdx = new Map((lw.targets || []).map((lt) => [Number(lt.challengeIndex), lt]))

  const computeRawMaps = ({ useInitial = false } = {}) => {
    let est = 0
    const list = useInitial ? checkTargets : activeTargets
    for (const t of list) {
      const ch = mergedByIndex.get(t.challengeIndex)
      const rule = rulesIndex.byIndex.get(t.challengeIndex)
      const lt = lockedTargetByIdx.get(t.challengeIndex)
      if (!ch || (!useInitial && ch.completed)) continue
      if (t.subItems.length > 0) {
        const subs = useInitial ? t.subItems : t.subItems.filter((s) => !s.completed)
        for (const s of subs) {
          const sr = rulesIndex.subById.get(s.id)
          const rate = positiveFinite(sr?.ratePerMap) || positiveFinite(rule?.ratePerMap) || 1
          const rem = useInitial
            ? Number(lt?.subInitialRemaining?.[s.id] ?? s.remaining ?? 0)
            : Number(s.remaining || 0)
          if (rem <= 0) continue
          const maps = Math.max(1, Math.ceil(rem / rate))
          est = isSumStage ? est + maps : Math.max(est, maps)
        }
      } else {
        const rem = useInitial
          ? Number(lt?.initialRemaining ?? ch.remaining ?? 0)
          : Number(ch.remaining || 0)
        if (rem <= 0) continue
        const maps = t.challengeIndex === 33
          ? Math.max(1, Math.ceil(rem / 2))
          : Math.max(1, Math.ceil(rem / (positiveFinite(rule?.ratePerMap) || 1)))
        est = isSumStage ? est + maps : Math.max(est, maps)
      }
    }
    return est
  }

  const rawCurrent = computeRawMaps({ useInitial: false })
  const baseEst = Number(lw.initialEstimatedMaps || 0)
  if (baseEst > 0) {
    const rawInitial = computeRawMaps({ useInitial: true })
    if (rawInitial > 0) {
      if (rawCurrent === rawInitial) return baseEst
      return Math.max(1, Math.round(baseEst * (rawCurrent / rawInitial)))
    }
    return baseEst
  }
  return Math.max(1, Math.round(rawCurrent))
}

/**
 * 锁定规划的纯投影函数：
 * 严格保持锁定快照中的波次顺序、波次编号、各波次挑战归属及全部异界天赋盘节点 100% 纹丝不动，
 * 仅原地刷新实时完成态、进度数字、已完成折叠状态与丝线实时市价展示，零重排、零重新求解；
 * 同时动态核对全部未完成挑战的右栏可见覆盖，将未出现在任何活跃波次/速通清单中的剩余项去重汇总到 uncoveredTargets。
 */
export function applyLockedPlanProgress({
  lockedPlan,
  catalog,
  rules,
  progressState = {},
  atlasBudget = null,
  atlasProgress = null,
  itemPrices = {},
  lang = 'zh',
  serverId = 'cn'
} = {}) {
  const isEn = lang === 'en'
  const rulesIndex = buildRulesIndex(rules)
  const mergedResult = mergeChallengeProgress(catalog, progressState)
  const mergedByIndex = new Map(mergedResult.challenges.map((c) => [c.index, c]))

  const lockedChoices = lockedPlan.selectedChoices && typeof lockedPlan.selectedChoices === 'object'
    ? deepCloneJson(lockedPlan.selectedChoices)
    : {}

  const maxTotalPoints = 150
  const lockedAtlasBudget = Number(lockedPlan.resolvedAtlasBudget || maxTotalPoints)
  const lockedBudgetSource = String(lockedPlan.budgetSource || 'default')
  const atlasProgressTotal = atlasProgress?.hasData ? positiveFinite(atlasProgress?.totalPoints) : null
  let resolvedAtlasBudget = maxTotalPoints
  let budgetSource = 'default'
  if (positiveFinite(atlasBudget) !== null) {
    resolvedAtlasBudget = Math.max(10, Math.min(maxTotalPoints, Math.floor(Number(atlasBudget))))
    budgetSource = 'user'
  } else if (mergedResult.syncedAtlasPoints !== null || atlasProgressTotal !== null) {
    const bestPts = Math.max(Number(mergedResult.syncedAtlasPoints || 0), Number(atlasProgressTotal || 0))
    resolvedAtlasBudget = Math.max(10, Math.min(maxTotalPoints, Math.floor(bestPts)))
    budgetSource = atlasProgressTotal !== null && (mergedResult.syncedAtlasPoints === null || atlasProgressTotal >= mergedResult.syncedAtlasPoints)
      ? 'atlas_passives_log'
      : 'synced_challenge_33'
  }

  // 1. 随手速通清单（quick_misc，无异界天赋盘）：优先沿用锁定多选子项并按实时进度过滤已完成项
  const quickSteps = []
  for (const ch of mergedResult.challenges) {
    if (ch.completed) continue
    const rule = rulesIndex.byIndex.get(ch.index)
    if (!rule || rule.phaseGroup !== 'quick_misc') continue
    let selIds = null
    if (rule.selectableMode === 'pick_k' && ch.subItems.length > 0) {
      const lockedSubIds = Array.isArray(lockedChoices[ch.index] ?? lockedChoices[String(ch.index)])
        ? (lockedChoices[ch.index] ?? lockedChoices[String(ch.index)])
        : []
      const remainingLocked = lockedSubIds.filter((sid) => {
        const sub = ch.subItems.find((s) => s.id === sid)
        return sub && !sub.completed
      })
      const needCount = Math.max(0, ch.target - ch.subItems.filter((s) => s.completed).length)
      if (remainingLocked.length >= needCount && remainingLocked.length > 0) {
        selIds = remainingLocked.slice(0, needCount)
      } else {
        const undoneAll = ch.subItems.filter((s) => !s.completed).map((s) => s.id)
        selIds = [...new Set([...remainingLocked, ...undoneAll])].slice(0, Math.max(1, needCount))
      }
    } else {
      selIds = ch.subItems.filter((s) => !s.completed).map((s) => s.id)
    }
    quickSteps.push({
      ...buildTargetEntry(ch, rule, { subIds: selIds, role: 'primary', rulesIndex, lang }),
      difficulty: rule.difficulty,
      phaseGroup: rule.phaseGroup,
      synergyLinks: rule.synergyLinks || []
    })
  }
  quickSteps.sort((a, b) => a.difficulty - b.difficulty || a.challengeIndex - b.challengeIndex)

  // 2. 按锁定顺序还原全部天赋方案组与已写死的异界天赋盘节点（零求解）
  const boardGroups = []
  const boardGroupById = new Map()
  for (let i = 0; i < lockedPlan.boardGroups.length; i += 1) {
    const lg = lockedPlan.boardGroups[i]
    const atlasPlan = hydrateLockedAtlasPlan(lg.atlasPlan, serverId)
    const groupObj = {
      id: lg.id,
      sourceGroupId: String(lg.sourceGroupId || lg.id),
      order: Number(lg.order || i + 1),
      titleCn: lg.titleCn,
      titleEn: lg.titleEn,
      title: isEn ? (lg.titleEn || lg.titleCn) : (lg.titleCn || lg.titleEn),
      influence: lg.influence || 'any',
      compactMode: Boolean(lg.compactMode),
      respecFromPrev: Number(lg.respecFromPrev || 0),
      reusedFromPrev: Number(lg.reusedFromPrev || 0),
      fromBoardGroupId: lg.fromBoardGroupId || null,
      atlasTree: atlasPlan,
      atlasPlan,
      waveIds: Array.isArray(lg.waveIds) ? [...lg.waveIds] : [],
      waves: [],
      completed: false,
      completedWaveCount: 0,
      totalWaveCount: 0,
      isCurrentActive: false
    }
    boardGroups.push(groupObj)
    boardGroupById.set(groupObj.id, groupObj)
  }

  // 3. 按锁定顺序还原每个波次，原地更新挑战/子项进度与完成标记
  const ch33 = mergedByIndex.get(33)
  const completedMavenGroups =
    atlasProgress?.completedMavenGroups && typeof atlasProgress.completedMavenGroups === 'object'
      ? atlasProgress.completedMavenGroups
      : {}

  const waves = []
  let mappingCounter = 0
  let targetedCounter = 0
  let completedMappingWaveCount = 0
  let completedTargetedWaveCount = 0

  for (let idx = 0; idx < lockedPlan.waves.length; idx += 1) {
    const lw = lockedPlan.waves[idx]
    const isMapping = lw.waveKind === 'mapping'
    if (isMapping) mappingCounter += 1
    else targetedCounter += 1

    const groupObj = lw.boardGroupId ? (boardGroupById.get(lw.boardGroupId) || null) : null
    const atlasPlan = groupObj?.atlasPlan || hydrateLockedAtlasPlan(lw.atlasPlan, serverId)

    const targets = []
    for (const lt of lw.targets || []) {
      const ch = mergedByIndex.get(Number(lt.challengeIndex))
      if (!ch) continue
      const rule = rulesIndex.byIndex.get(ch.index)
      targets.push(buildTargetEntry(ch, rule, {
        subIds: Array.isArray(lt.subIds) && lt.subIds.length > 0 ? lt.subIds : null,
        role: lt.role || 'primary',
        rulesIndex,
        lang
      }))
    }

    const primaryTargets = targets.filter((t) => t.role !== 'synergy')
    const completionTargets = primaryTargets.length > 0 ? primaryTargets : targets
    const waveCompleted = completionTargets.length > 0 && completionTargets.every((t) => t.completed)
    if (waveCompleted) {
      if (isMapping) completedMappingWaveCount += 1
      else completedTargetedWaveCount += 1
    }

    const estimatedMaps = estimateLockedWaveRemainingMaps(
      lw,
      targets,
      mergedByIndex,
      rulesIndex,
      waveCompleted
    )

    // #33 重叠提醒随 #33 完成态与贤主完成勾选项原地刷新，不改变波次结构与天赋盘
    let atlasOverlap = null
    if (lw.atlasOverlap && ch33 && !ch33.completed) {
      const origOverlap = lw.atlasOverlap
      const activeMavenGroupIds = Array.isArray(origOverlap.mavenGroupIds)
        ? origOverlap.mavenGroupIds.filter((gid) => completedMavenGroups[gid] !== true)
        : []
      const categories = Array.isArray(origOverlap.categories) ? [...origOverlap.categories] : []
      if (activeMavenGroupIds.length > 0 || categories.length > 0) {
        atlasOverlap = {
          ...deepCloneJson(origOverlap),
          mavenGroupIds: activeMavenGroupIds,
          summaryText: isEn
            ? (origOverlap.summaryTextEn || origOverlap.summaryTextCn || '')
            : (origOverlap.summaryTextCn || origOverlap.summaryTextEn || ''),
          kiracReminder: Boolean(origOverlap.kiracReminder && activeMavenGroupIds.length > 0)
        }
      }
    }

    const resolvedSetup = resolveAtlasMapSetup({
      customMapSetup: {
        threads: Array.isArray(lw.threadSpecs) ? lw.threadSpecs : [],
        extras: Array.isArray(lw.extras) ? lw.extras : [],
        influence: lw.influence || 'any',
        mapHint: lw.mapHintCn || '',
        mapHintEn: lw.mapHintEn || lw.mapHintCn || ''
      },
      allocatedNodeIds: atlasPlan?.allocatedNodeIds || [],
      itemPrices,
      lang
    })

    const mf = lw.mapFilter || {}
    const suppressEldritchOnLowTier =
      Number(mf.minTier ?? 1) < 14 &&
      (lw.influence || 'any') === 'any' &&
      (resolvedSetup.influenceId === 'eater' || resolvedSetup.influenceId === 'exarch')

    const baseMapSetup = {
      ...resolvedSetup,
      ...(suppressEldritchOnLowTier
        ? {
            influenceId: 'any',
            influenceLabel: isEn ? 'Any Influence' : '任意势力'
          }
        : {}),
      minTier: Number(mf.minTier ?? 1),
      minAreaLevel: Number(mf.minAreaLevel ?? 0),
      rarity: mf.rarity || 'any',
      minAtlasDrops: Number(mf.minAtlasDrops ?? 0),
      minExplicitMods: Number(mf.minExplicitMods ?? 0),
      mapPool: mf.mapPool || 'any',
      mapPoolLabel:
        (isEn ? mf.customPoolLabelEn : mf.customPoolLabelCn) ||
        mapPoolLabel(mf.mapPool || 'any', lang)
    }

    const { executionGuide, mapSetup } = compileWaveExecutionGuide({
      draft: {
        id: lw.id,
        waveKind: isMapping ? 'mapping' : 'targeted',
        targets,
        mapFilter: mf,
        atlasOverlap
      },
      mapSetup: baseMapSetup,
      rulesIndex,
      mergedByIndex,
      lang,
      preserveLockedWave: true
    })

    const perMapChaos = positiveFinite(mapSetup.totalChaos)
    const waveEstimatedChaos = perMapChaos !== null && estimatedMaps > 0
      ? Number((perMapChaos * estimatedMaps).toFixed(2))
      : null

    const waveObj = {
      id: lw.id,
      order: Number(lw.order || idx + 1),
      stageType: lw.stageType,
      waveKind: isMapping ? 'mapping' : 'targeted',
      mappingOrder: isMapping ? Number(lw.mappingOrder || mappingCounter) : null,
      targetedOrder: !isMapping ? Number(lw.targetedOrder || targetedCounter) : null,
      boardGroupId: groupObj ? groupObj.id : null,
      boardOrder: groupObj ? groupObj.order : null,
      indexInBoard: lw.indexInBoard ?? null,
      sharedAtlasBoard: Boolean(lw.sharedAtlasBoard),
      sameBoardAsPrev: Boolean(lw.sameBoardAsPrev),
      difficulty: Number(lw.difficulty || 3),
      titleCn: lw.titleCn,
      titleEn: lw.titleEn,
      title: isEn ? (lw.titleEn || lw.titleCn) : (lw.titleCn || lw.titleEn),
      subtitleCn: lw.subtitleCn,
      subtitleEn: lw.subtitleEn,
      subtitle: isEn ? (lw.subtitleEn || lw.subtitleCn) : (lw.subtitleCn || lw.subtitleEn),
      estimatedMaps,
      perMapChaos,
      waveEstimatedChaos,
      respecFromPrev: lw.respecFromPrev ?? null,
      reusedFromPrev: lw.reusedFromPrev ?? null,
      prevMappingWaveId: lw.prevMappingWaveId || null,
      completed: waveCompleted,
      isCurrentActive: false,
      pendingSynergyCount: 0,
      targets,
      atlasOverlap,
      atlasPlan,
      mapFilter: deepCloneJson(mf),
      mapHintCn: lw.mapHintCn || '',
      mapHintEn: lw.mapHintEn || '',
      mapSetup,
      executionGuide
    }

    waves.push(waveObj)
    if (groupObj) {
      groupObj.waves.push(waveObj)
    }
  }

  let firstActiveMappingWave = null
  for (const w of waves) {
    if (w.waveKind === 'mapping' && !w.completed) {
      firstActiveMappingWave = w
      break
    }
  }
  const activeWave = firstActiveMappingWave || waves.find((w) => !w.completed) || null
  if (activeWave) activeWave.isCurrentActive = true

  // 4. 核对右栏活跃可见覆盖（速通清单 + 未完成波次）：
  //    将所有仍未完成且未在任何活跃波次/速通清单中覆盖的挑战/必要子项去重汇入 uncoveredTargets，
  //    严禁改动已锁定波次顺序、内容与异界天赋盘，确保右栏 100% 零漏项。
  const coveredWholeChallenges = new Set()
  const coveredUndoneSubsByChallenge = new Map()
  const registerCoveredTarget = (entry) => {
    if (!entry) return
    const chIdx = Number(entry.challengeIndex)
    const subs = Array.isArray(entry.subItems) ? entry.subItems : []
    if (subs.length === 0) {
      coveredWholeChallenges.add(chIdx)
      return
    }
    if (!coveredUndoneSubsByChallenge.has(chIdx)) {
      coveredUndoneSubsByChallenge.set(chIdx, new Set())
    }
    const set = coveredUndoneSubsByChallenge.get(chIdx)
    for (const s of subs) {
      if (!s.completed) set.add(String(s.id))
    }
  }

  for (const qs of quickSteps) {
    coveredWholeChallenges.add(Number(qs.challengeIndex))
    registerCoveredTarget(qs)
  }
  for (const w of waves) {
    if (w.completed) continue
    for (const t of w.targets || []) {
      registerCoveredTarget(t)
    }
  }

  // 为已完成的折叠波次标注「仅落在该波且未被后续活跃波次承接」的未完成顺带项数，方便折叠头轻量提示
  for (const w of waves) {
    if (!w.completed) {
      w.pendingSynergyCount = 0
      continue
    }
    const seenPending = new Set()
    for (const t of w.targets || []) {
      if (t.role !== 'synergy' || t.completed) continue
      const ch = mergedByIndex.get(t.challengeIndex)
      if (!ch || ch.completed) continue
      const chIdx = Number(t.challengeIndex)
      const coveredElsewhere = coveredWholeChallenges.has(chIdx)
        || (coveredUndoneSubsByChallenge.get(chIdx)?.size || 0) > 0
      if (!coveredElsewhere) seenPending.add(chIdx)
    }
    w.pendingSynergyCount = seenPending.size
  }

  const uncoveredTargets = []
  for (const ch of mergedResult.challenges) {
    if (ch.completed) continue
    const rule = rulesIndex.byIndex.get(ch.index)
    if (rule?.phaseGroup === 'quick_misc') continue
    if (coveredWholeChallenges.has(ch.index)) continue

    const coveredSubs = coveredUndoneSubsByChallenge.get(ch.index) || new Set()
    const totalSubs = ch.subItems || []
    let neededSubIds = null
    let parentOnlyResidual = false

    if (totalSubs.length === 0) {
      neededSubIds = null
    } else if (totalSubs.length === 1) {
      if (coveredSubs.has(totalSubs[0].id)) continue
      neededSubIds = [totalSubs[0].id]
    } else if (rule?.selectableMode === 'pick_k') {
      const doneCount = totalSubs.filter((s) => s.completed).length
      const needCount = Math.max(0, ch.target - doneCount)
      const deficit = needCount - coveredSubs.size
      if (needCount === 0) {
        if (coveredSubs.size > 0) continue
        // 父项被显式覆写为未完成但已完成子项已达标，且右栏无活跃入口：
        // 保留不带待做子项的大项收尾入口，绝不替用户反勾子项，也不改动锁定波次与天赋盘
        neededSubIds = null
        parentOnlyResidual = true
      } else if (deficit <= 0) {
        continue
      } else {
        const lockedList = Array.isArray(lockedChoices[ch.index] ?? lockedChoices[String(ch.index)])
          ? (lockedChoices[ch.index] ?? lockedChoices[String(ch.index)])
          : []
        const preferredLocked = lockedList.filter((sid) => {
          if (coveredSubs.has(sid)) return false
          const sub = totalSubs.find((s) => s.id === sid)
          return Boolean(sub && !sub.completed)
        })
        const preferredSet = new Set(preferredLocked)
        const remainingCandidates = totalSubs
          .filter((s) => !s.completed && !coveredSubs.has(s.id) && !preferredSet.has(s.id))
          .sort((a, b) => {
            const progA = a.current > 0 ? 0 : 1
            const progB = b.current > 0 ? 0 : 1
            if (progA !== progB) return progA - progB
            const diffA = Number(rulesIndex.subById.get(a.id)?.difficulty || 2)
            const diffB = Number(rulesIndex.subById.get(b.id)?.difficulty || 2)
            if (diffA !== diffB) return diffA - diffB
            return a.index - b.index
          })
          .map((s) => s.id)
        neededSubIds = [...preferredLocked, ...remainingCandidates].slice(0, deficit)
        if (neededSubIds.length === 0) {
          if (coveredSubs.size > 0) continue
          neededSubIds = null
          parentOnlyResidual = true
        }
      }
    } else {
      const missingSubs = totalSubs
        .filter((s) => !s.completed && !coveredSubs.has(s.id))
        .map((s) => s.id)
      if (missingSubs.length === 0) {
        if (coveredSubs.size > 0) continue
        neededSubIds = null
        parentOnlyResidual = true
      } else {
        neededSubIds = missingSubs
      }
    }

    const residualEntry = buildTargetEntry(ch, rule, { subIds: neededSubIds, role: 'primary', rulesIndex, lang })
    if (parentOnlyResidual) {
      residualEntry.tipCn = '子项已达标，可直接勾选恢复完成或修正对应子项'
      residualEntry.tipEn = 'Sub-items already meet requirement; check to restore completion or adjust sub-items'
      residualEntry.tip = isEn ? residualEntry.tipEn : residualEntry.tipCn
    }
    uncoveredTargets.push({
      ...residualEntry,
      difficulty: rule?.difficulty || 3,
      phaseGroup: rule?.phaseGroup || 'mapping_mechanic',
      synergyLinks: rule?.synergyLinks || []
    })
  }
  uncoveredTargets.sort((a, b) => (a.difficulty || 3) - (b.difficulty || 3) || a.challengeIndex - b.challengeIndex)

  let completedBoardGroupCount = 0
  let totalRespecPoints = 0
  for (const g of boardGroups) {
    g.totalWaveCount = g.waves.length
    g.completedWaveCount = g.waves.filter((w) => w.completed).length
    g.completed = g.waves.length > 0 && g.completedWaveCount === g.waves.length
    if (g.completed) completedBoardGroupCount += 1
    if (activeWave && g.id === activeWave.boardGroupId) {
      g.isCurrentActive = true
    }
    totalRespecPoints += Number(g.respecFromPrev || 0)
  }

  let estimatedSoloMaps = 0
  for (const ch of mergedResult.challenges) {
    if (ch.completed) continue
    const rule = rulesIndex.byIndex.get(ch.index)
    if (!rule || rule.phaseGroup === 'quick_misc') continue
    if (rule.selectableMode === 'pick_k' && ch.subItems.length > 0) {
      const selIds = lockedChoices[ch.index] ?? lockedChoices[String(ch.index)] ?? []
      for (const sid of selIds) {
        const sub = ch.subItems.find((s) => s.id === sid)
        const sr = rulesIndex.subById.get(sid)
        estimatedSoloMaps += estimateSubMaps(sub, sr, rule)
      }
    } else if (ch.index !== 33 && ch.index !== 16) {
      estimatedSoloMaps += estimateChallengeMaps(ch, rule)
    }
  }

  const estimatedTotalMaps = waves.reduce((sum, w) => sum + (w.estimatedMaps || 0), 0)
  const pricedWaves = waves.filter((w) => positiveFinite(w.waveEstimatedChaos) !== null)
  const totalEstimatedThreadChaos = pricedWaves.length > 0
    ? Number(pricedWaves.reduce((sum, w) => sum + w.waveEstimatedChaos, 0).toFixed(2))
    : null

  return {
    patch: catalog?.patch || lockedPlan.patch || '3.30',
    leagueId: catalog?.leagueId || lockedPlan.leagueId || 'Covens',
    seasonCn: catalog?.seasonCn || lockedPlan.seasonCn || '巫会',
    seasonEn: catalog?.seasonEn || lockedPlan.seasonEn || 'Covens',
    isLockedSnapshot: true,
    summary: {
      totalChallenges: mergedResult.totalChallenges,
      completedChallenges: mergedResult.completedChallenges,
      remainingChallenges: Math.max(0, mergedResult.totalChallenges - mergedResult.completedChallenges),
      resolvedAtlasBudget,
      budgetSource,
      lockedAtlasBudget,
      lockedBudgetSource,
      quickStepCount: quickSteps.length,
      uncoveredCount: uncoveredTargets.length,
      waveCount: waves.length,
      boardGroupCount: boardGroups.length,
      completedBoardGroupCount,
      mappingWaveCount: mappingCounter,
      completedMappingWaveCount,
      targetedWaveCount: targetedCounter,
      completedTargetedWaveCount,
      totalRespecPoints,
      estimatedTotalMaps,
      estimatedSoloMaps,
      savedMaps: Math.max(0, estimatedSoloMaps - estimatedTotalMaps),
      totalEstimatedThreadChaos
    },
    challenges: mergedResult.challenges,
    selectedChoices: lockedChoices,
    quickSteps,
    uncoveredTargets,
    boardGroups,
    waves
  }
}

/**
 * 构建 3.30 赛季成就动态跟跑规划（纯函数，无副作用）。
 * 若传入有效且同赛季的 `lockedPlan` 快照，则直接原地投影实时进度，严格零重排、零改内容、零重新求解天赋盘。
 */
export function buildChallengeGuidePlan({
  catalog,
  rules,
  progressState = {},
  atlasGraph = null,
  itemPrices = {},
  subItemPrices = null,
  atlasBudget = null,
  atlasProgress = null,
  preferredMechanics = [],
  excludedMechanics = [],
  preferredWaveOrder = [],
  lockedPlan = null,
  lang = 'zh',
  serverId = 'cn'
} = {}) {
  if (isValidLockedPlanSnapshot(lockedPlan, catalog)) {
    return applyLockedPlanProgress({
      lockedPlan,
      catalog,
      rules,
      progressState,
      atlasBudget,
      atlasProgress,
      itemPrices,
      lang,
      serverId
    })
  }
  const isEn = lang === 'en'
  const rulesIndex = buildRulesIndex(rules)
  const mergedResult = mergeChallengeProgress(catalog, progressState)
  const mergedByIndex = new Map(mergedResult.challenges.map((c) => [c.index, c]))

  const maxTotalPoints = atlasGraph?.totalPoints || 150
  const atlasProgressTotal = atlasProgress?.hasData ? positiveFinite(atlasProgress?.totalPoints) : null
  let resolvedAtlasBudget = maxTotalPoints
  let budgetSource = 'default'
  if (positiveFinite(atlasBudget) !== null) {
    resolvedAtlasBudget = Math.max(10, Math.min(maxTotalPoints, Math.floor(Number(atlasBudget))))
    budgetSource = 'user'
  } else if (mergedResult.syncedAtlasPoints !== null || atlasProgressTotal !== null) {
    const bestPts = Math.max(Number(mergedResult.syncedAtlasPoints || 0), Number(atlasProgressTotal || 0))
    resolvedAtlasBudget = Math.max(10, Math.min(maxTotalPoints, Math.floor(bestPts)))
    budgetSource = atlasProgressTotal !== null && (mergedResult.syncedAtlasPoints === null || atlasProgressTotal >= mergedResult.syncedAtlasPoints)
      ? 'atlas_passives_log'
      : 'synced_challenge_33'
  }

  const preferredSet = new Set((preferredMechanics || []).filter(Boolean).map(String))
  const excludedSet = new Set((excludedMechanics || []).filter(Boolean).map(String))

  // Step 1: 锁定所有未完成 N 选 K 挑战的最优子项（感知 #33 异界与贤主进度及本地 L1 门票/物品价格）
  const selectedByChallenge = selectMultiChoiceTargets({
    mergedByIndex,
    rulesIndex,
    itemPrices,
    subItemPrices,
    preferredSet,
    excludedSet,
    atlasProgress
  })

  const ch33 = mergedByIndex.get(33)
  const atlas33State = analyzeAtlas33State({ ch33, mergedByIndex, atlasProgress })
  const pendingMavenSet = new Set(atlas33State.pendingMavenGroupIds)

  // 计算逐项单刷基准图数（用于量化展示合刷省图效果）
  let estimatedSoloMaps = 0
  for (const ch of mergedResult.challenges) {
    if (ch.completed) continue
    const rule = rulesIndex.byIndex.get(ch.index)
    if (!rule || rule.phaseGroup === 'quick_misc') continue
    if (rule.selectableMode === 'pick_k' && ch.subItems.length > 0) {
      const selIds = selectedByChallenge.get(ch.index) || []
      for (const sid of selIds) {
        const sub = ch.subItems.find((s) => s.id === sid)
        const sr = rulesIndex.subById.get(sid)
        estimatedSoloMaps += estimateSubMaps(sub, sr, rule)
      }
    } else if (ch.index !== 33 && ch.index !== 16) {
      estimatedSoloMaps += estimateChallengeMaps(ch, rule)
    }
  }

  // Step 2: 阶段 0/1 随手速通清单（quick_misc，无需改异界盘）
  const quickSteps = []
  for (const ch of mergedResult.challenges) {
    if (ch.completed) continue
    const rule = rulesIndex.byIndex.get(ch.index)
    if (!rule || rule.phaseGroup !== 'quick_misc') continue
    const selIds = rule.selectableMode === 'pick_k'
      ? (selectedByChallenge.get(ch.index) || [])
      : ch.subItems.filter((s) => !s.completed).map((s) => s.id)
    quickSteps.push({
      ...buildTargetEntry(ch, rule, { subIds: selIds, role: 'primary', rulesIndex, lang }),
      difficulty: rule.difficulty,
      phaseGroup: rule.phaseGroup,
      synergyLinks: rule.synergyLinks || []
    })
  }
  quickSteps.sort((a, b) => a.difficulty - b.difficulty || a.challengeIndex - b.challengeIndex)

  // Step 3: 收集波次规格（先区分刷图 waveKind='mapping' 与特定地图/首领 waveKind='targeted'，再统一排序与序列感知求解）
  const draftWaves = []
  const sel32 = selectedByChallenge.get(32) || []
  const sel40 = selectedByChallenge.get(40) || []
  const needEater = !mergedByIndex.get(32)?.completed && sel32.includes('32.1')
  const needExarch = !mergedByIndex.get(32)?.completed && sel32.includes('32.2')
  const needMaven = !mergedByIndex.get(32)?.completed && sel32.includes('32.3')
  const primaryEldritch = needEater ? 'eater' : (needExarch ? 'exarch' : 'eater')
  const rate32_1 = positiveFinite(rulesIndex.subById.get('32.1')?.ratePerMap) || 4
  const rate32_2 = positiveFinite(rulesIndex.subById.get('32.2')?.ratePerMap) || 4
  const rate29 = positiveFinite(rulesIndex.byIndex.get(29)?.ratePerMap) || 0.5
  const sub32_1 = mergedByIndex.get(32)?.subItems.find((s) => s.id === '32.1')
  const sub32_2 = mergedByIndex.get(32)?.subItems.find((s) => s.id === '32.2')

  // 跟踪跨波次共享计数型挑战的预计残余进度（#24 缠结丝线、#40.4/.5/.6、#29 异界异象、#32.1/.2 古灵祭坛）
  const remainingShared = {
    ch24: mergedByIndex.get(24)?.completed ? 0 : (mergedByIndex.get(24)?.remaining || 0),
    ch40_4: (!mergedByIndex.get(40)?.completed && sel40.includes('40.4'))
      ? (mergedByIndex.get(40)?.subItems.find((s) => s.id === '40.4')?.remaining || 0)
      : 0,
    ch40_5: (!mergedByIndex.get(40)?.completed && sel40.includes('40.5'))
      ? (mergedByIndex.get(40)?.subItems.find((s) => s.id === '40.5')?.remaining || 0)
      : 0,
    ch40_6: (!mergedByIndex.get(40)?.completed && sel40.includes('40.6'))
      ? (mergedByIndex.get(40)?.subItems.find((s) => s.id === '40.6')?.remaining || 0)
      : 0,
    ch29: mergedByIndex.get(29)?.completed ? 0 : (mergedByIndex.get(29)?.remaining || 0),
    ch32_1: (needEater && sub32_1 && !sub32_1.completed) ? sub32_1.remaining : 0,
    ch32_2: (needExarch && sub32_2 && !sub32_2.completed) ? sub32_2.remaining : 0
  }

  const resolveActiveEldritch = () => {
    if (needEater && remainingShared.ch32_1 > 0) return 'eater'
    if (needExarch && remainingShared.ch32_2 > 0) return 'exarch'
    return null
  }

  const applyEldritchSynergy = (waveInf, estMaps, targets) => {
    if (mergedByIndex.get(32)?.completed || estMaps <= 0) return
    if (waveInf === 'eater' && remainingShared.ch32_1 > 0) {
      targets.push(buildTargetEntry(mergedByIndex.get(32), rulesIndex.byIndex.get(32), {
        subIds: ['32.1'],
        role: 'synergy',
        rulesIndex,
        lang
      }))
      remainingShared.ch32_1 = Math.max(0, remainingShared.ch32_1 - Math.round(estMaps * rate32_1))
    } else if (waveInf === 'exarch' && remainingShared.ch32_2 > 0) {
      targets.push(buildTargetEntry(mergedByIndex.get(32), rulesIndex.byIndex.get(32), {
        subIds: ['32.2'],
        role: 'synergy',
        rulesIndex,
        lang
      }))
      remainingShared.ch32_2 = Math.max(0, remainingShared.ch32_2 - Math.round(estMaps * rate32_2))
    }
  }

  const pushWave = ({
    id,
    stageType,
    waveKind = null,
    difficulty,
    titleCn,
    titleEn,
    subtitleCn,
    subtitleEn,
    estimatedMaps,
    targets,
    objectives = [],
    threadSpecs = [],
    extras = [],
    influence = 'any',
    mapFilter,
    mapHintCn,
    mapHintEn,
    atlasOverlap = null
  }) => {
    const safeObjectives = Array.isArray(objectives) ? objectives.filter(Boolean) : []
    const resolvedKind = waveKind || (safeObjectives.length > 0 ? 'mapping' : 'targeted')
    draftWaves.push({
      id,
      stageType,
      waveKind: resolvedKind,
      difficulty,
      titleCn,
      titleEn,
      subtitleCn,
      subtitleEn,
      estimatedMaps: Math.max(0, Math.round(estimatedMaps)),
      targets,
      objectives: resolvedKind === 'targeted' ? [] : safeObjectives,
      threadSpecs,
      extras,
      influence,
      mapFilter,
      mapHintCn,
      mapHintEn,
      atlasOverlap
    })
  }

  // --- Wave 1: 开图自然推进（#11 非传奇图 / #10 命运首领 / #33 异界点数） ---
  const ch11 = mergedByIndex.get(11)
  const ch10 = mergedByIndex.get(10)
  if ((ch11 && !ch11.completed) || (ch10 && !ch10.completed)) {
    const targets = []
    let estMaps = 0
    if (ch11 && !ch11.completed) {
      targets.push(buildTargetEntry(ch11, rulesIndex.byIndex.get(11), { role: 'primary', rulesIndex, lang }))
      estMaps = Math.max(estMaps, ch11.remaining)
    }
    if (ch10 && !ch10.completed) {
      targets.push(buildTargetEntry(ch10, rulesIndex.byIndex.get(10), { role: ch11 && !ch11.completed ? 'synergy' : 'primary', rulesIndex, lang }))
      estMaps = Math.max(estMaps, ch10.remaining)
    }
    const wave1Cats = []
    if (atlas33State.active && atlas33State.needAtlasObjectives && ch11 && !ch11.completed) {
      wave1Cats.push('atlasObjectives')
    }
    if (ch33 && !ch33.completed) {
      targets.push(buildTargetEntry(ch33, rulesIndex.byIndex.get(33), { subIds: ['33.1'], role: 'synergy', rulesIndex, lang }))
    }
    const wave1Overlap = buildAtlasOverlap({
      categories: wave1Cats,
      summaryTextCn: wave1Cats.includes('atlasObjectives')
        ? (atlas33State.hasData
            ? `非传奇图鉴差 ${atlas33State.gapObj} 点（随 #11 同步补齐）`
            : '非传奇图鉴 100 点（随 #11 同步拿满）')
        : '',
      summaryTextEn: wave1Cats.includes('atlasObjectives')
        ? (atlas33State.hasData
            ? `${atlas33State.gapObj} non-unique Atlas pts left (covered by #11)`
            : '100 non-unique Atlas pts (covered by #11)')
        : '',
      hasData: atlas33State.hasData,
      lang
    })
    const objectives = [
      buildAtlasObjectiveFromId('map_progression', 100),
      buildAtlasObjectiveFromId('map_sustain', 80),
      buildAtlasObjectiveFromId('shrines_utility', 40)
    ].filter(Boolean)
    pushWave({
      id: 'wave_atlas_progression',
      stageType: 'atlas_progression',
      difficulty: 1,
      titleCn: '开图保图与命运自然推进',
      titleEn: 'Atlas Progression & Early Fates',
      subtitleCn: '补齐非传奇图鉴与异界点数，顺手点命运击杀首领',
      subtitleEn: 'Complete non-unique maps & Atlas points while invoking Fates on bosses',
      estimatedMaps: estMaps,
      targets,
      objectives,
      threadSpecs: [],
      influence: 'any',
      mapFilter: { minTier: 1, minAtlasDrops: 0, mapPool: 'non_unique' },
      mapHintCn: '每张图点 1~3 阶命运再击杀首领',
      mapHintEn: 'Invoke Tier 1-3 Fates before each map boss',
      atlasOverlap: wave1Overlap
    })
  }

  // --- Wave 2: 无丝线多机制合刷（#8 + #12 + 顺带 #29/#14/#18/#31/#32） ---
  const ch8 = mergedByIndex.get(8)
  const ch12 = mergedByIndex.get(12)
  const sel8 = selectedByChallenge.get(8) || []
  const sel12 = selectedByChallenge.get(12) || []
  const nonThreadMechsNeeded = new Map() // mech -> { sub8Ids, sub12Ids, maps, weight, extraNodeIds, variants, minTier }
  const ensureNonThreadRow = (mech) => {
    if (!nonThreadMechsNeeded.has(mech)) {
      nonThreadMechsNeeded.set(mech, {
        mech,
        sub8Ids: [],
        sub12Ids: [],
        maps: 0,
        weight: 0,
        extraNodeIds: new Set(),
        variants: {},
        minTier: 14
      })
    }
    return nonThreadMechsNeeded.get(mech)
  }

  for (const sid of sel8) {
    const sub = ch8?.subItems.find((s) => s.id === sid)
    const sr = rulesIndex.subById.get(sid)
    const mech = sr?.mechanicId
    if (!sub || sub.completed || !mech) continue
    const row = ensureNonThreadRow(mech)
    row.sub8Ids.push(sid)
    row.maps = Math.max(row.maps, estimateSubMaps(sub, sr))
    row.weight += 60 + (sub.current / sub.target) * 40
    for (const nid of sr.atlasBinding?.extraNodeIds || []) row.extraNodeIds.add(nid)
    Object.assign(row.variants, sr.atlasBinding?.variants || {})
    if (Number(sr.mapFilter?.minTier) > row.minTier) row.minTier = Number(sr.mapFilter.minTier)
  }
  for (const sid of sel12) {
    const sub = ch12?.subItems.find((s) => s.id === sid)
    const sr = rulesIndex.subById.get(sid)
    const mech = sr?.mechanicId
    if (!sub || sub.completed || !mech) continue
    const row = ensureNonThreadRow(mech)
    row.sub12Ids.push(sid)
    row.maps = Math.max(row.maps, estimateSubMaps(sub, sr))
    row.weight += 60 + (sub.current / sub.target) * 40
    for (const nid of sr.atlasBinding?.extraNodeIds || []) row.extraNodeIds.add(nid)
    Object.assign(row.variants, sr.atlasBinding?.variants || {})
    if (Number(sr.mapFilter?.minTier) > row.minTier) row.minTier = Number(sr.mapFilter.minTier)
  }

  if (nonThreadMechsNeeded.size > 0) {
    // 静态异界树亲和排序切桶 + 内容语义 ID，防止刷新进度时拆组重排
    const mechRows = [...nonThreadMechsNeeded.values()].sort(
      (a, b) => staticIndex(STATIC_NON_THREAD_AFFINITY_ORDER, a.mech) - staticIndex(STATIC_NON_THREAD_AFFINITY_ORDER, b.mech)
    )
    // 低预算（< 110 点）每波最多打包 3 个无丝线机制，高预算打包最多 5 个，确保核心点能装下
    const maxPerWave = resolvedAtlasBudget < 110 ? 3 : 5
    for (let i = 0; i < mechRows.length; i += maxPerWave) {
      const batch = mechRows.slice(i, i + maxPerWave)
      const namesCn = batch.map((b) => mechanicLabel(b.mech, 'zh')).join(' + ')
      const namesEn = batch.map((b) => mechanicLabel(b.mech, 'en')).join(' + ')
      const semanticId = `wave_non_thread:${batch.map((b) => b.mech).sort().join('+')}`

      const estMaps = Math.max(1, ...batch.map((b) => b.maps))
      const waveMinTier = Math.max(14, ...batch.map((b) => b.minTier || 14))
      const waveInf = resolveActiveEldritch() || 'any'
      const waveInfMod = waveInf === 'exarch'
        ? 'searing_exarch'
        : (waveInf === 'eater' ? 'eater_of_worlds' : null)

      const targets = []
      const batch8Ids = batch.flatMap((b) => b.sub8Ids)
      const batch12Ids = batch.flatMap((b) => b.sub12Ids)
      if (batch8Ids.length > 0 && ch8) {
        targets.push(buildTargetEntry(ch8, rulesIndex.byIndex.get(8), { subIds: batch8Ids, role: 'primary', rulesIndex, lang }))
      }
      if (batch12Ids.length > 0 && ch12) {
        targets.push(buildTargetEntry(ch12, rulesIndex.byIndex.get(12), { subIds: batch12Ids, role: 'primary', rulesIndex, lang }))
      }
      const had29InNonThread = remainingShared.ch29 > 0
      if (had29InNonThread) {
        targets.push(buildTargetEntry(mergedByIndex.get(29), rulesIndex.byIndex.get(29), { role: 'synergy', rulesIndex, lang }))
        remainingShared.ch29 = Math.max(0, remainingShared.ch29 - Math.floor(estMaps * rate29))
      }
      if (!mergedByIndex.get(14)?.completed) {
        targets.push(buildTargetEntry(mergedByIndex.get(14), rulesIndex.byIndex.get(14), { role: 'synergy', rulesIndex, lang }))
      }
      const ch18NonThread = mergedByIndex.get(18)
      const sel18NonThread = selectedByChallenge.get(18) || []
      if (ch18NonThread && !ch18NonThread.completed && sel18NonThread.length > 0) {
        targets.push(buildTargetEntry(ch18NonThread, rulesIndex.byIndex.get(18), { subIds: sel18NonThread, role: 'synergy', rulesIndex, lang }))
      }
      applyEldritchSynergy(waveInf, estMaps, targets)

      const objectives = batch
        .map((b, idx) => buildAtlasObjectiveFromId(b.mech, 100 - idx * 8, b.variants, [...b.extraNodeIds]))
        .filter(Boolean)
      if (had29InNonThread) {
        const anomObj = buildAtlasObjectiveFromId('atlas_anomalies', 45)
        if (anomObj) objectives.push(anomObj)
      }
      if (waveInfMod) {
        const infObj = buildAtlasObjectiveFromId(waveInfMod, 55)
        if (infObj) objectives.push(infObj)
      }
      // 盗贼流放者 #12.4 需要罪魂附身
      if (batch12Ids.includes('12.4') && !batch.some((b) => b.mech === 'torment')) {
        const tObj = buildAtlasObjectiveFromId('torment_utility', 70)
        if (tObj) objectives.push(tObj)
      }

      pushWave({
        id: semanticId,
        stageType: 'non_thread_combo',
        difficulty: 2,
        titleCn: `无丝线多机制合刷：${namesCn}`,
        titleEn: `Zero-Thread Combo: ${namesEn}`,
        subtitleCn: '零丝线门槛，一盘同步收割 #8 异界挑战与 #12 难缠冤家',
        subtitleEn: 'Zero thread cost; clear #8 Atlas Additions & #12 Agonising Adversaries together',
        estimatedMaps: estMaps,
        targets,
        objectives,
        threadSpecs: [],
        influence: waveInf,
        mapFilter: { minTier: waveMinTier, minAtlasDrops: 0, mapPool: 'red' },
        mapHintCn: waveInf !== 'any'
          ? '点金速刷 · 顺手开 3 阶命运与对应古灵祭坛'
          : '点金速刷 · 顺手开 3 阶命运',
        mapHintEn: waveInf !== 'any'
          ? 'Alch & go · Invoke Tier 3 Fates and Eldritch altars'
          : 'Alch & go · Invoke Tier 3 Fates'
      })
    }
  }

  // --- Wave 3: 8 丝线三连 / 双连合刷波次（#36 + #9 + #13图内 + #27交叉污染 + #24 + #40.4/#40.5/#40.6 + #32红/蓝王） ---
  const ch9 = mergedByIndex.get(9)
  const ch36 = mergedByIndex.get(36)
  const ch13 = mergedByIndex.get(13)
  const ch27 = mergedByIndex.get(27)
  const sel9 = selectedByChallenge.get(9) || []
  const sel36 = selectedByChallenge.get(36) || []
  const sel13 = selectedByChallenge.get(13) || []
  const sel27 = selectedByChallenge.get(27) || []

  const threadMechBuckets = new Map()
  const ensureThreadBucket = (mech) => {
    if (!threadMechBuckets.has(mech)) {
      threadMechBuckets.set(mech, {
        mech,
        sub9Ids: [],
        sub36Ids: [],
        sub13Ids: [],
        sub27Ids: [],
        sub28Ids: [],
        minThreadCount: 1,
        maps: 0,
        weight: 0,
        extraNodeIds: new Set(),
        partnerSecondaryIds: new Set(),
        partnerVariants: {}
      })
    }
    return threadMechBuckets.get(mech)
  }

  for (const sid of sel36) {
    const sub = ch36?.subItems.find((s) => s.id === sid)
    const sr = rulesIndex.subById.get(sid)
    if (!sub || sub.completed || !sr?.mechanicId) continue
    const b = ensureThreadBucket(sr.mechanicId)
    b.sub36Ids.push(sid)
    b.minThreadCount = Math.max(b.minThreadCount, sr.threadReq?.minCount || 8)
    b.maps = Math.max(b.maps, estimateSubMaps(sub, sr))
    b.weight += 90 + (sub.current / sub.target) * 50
    for (const nid of sr.atlasBinding?.extraNodeIds || []) b.extraNodeIds.add(nid)
  }
  for (const sid of sel9) {
    const sub = ch9?.subItems.find((s) => s.id === sid)
    const sr = rulesIndex.subById.get(sid)
    if (!sub || sub.completed || !sr?.mechanicId) continue
    const b = ensureThreadBucket(sr.mechanicId)
    b.sub9Ids.push(sid)
    b.minThreadCount = Math.max(b.minThreadCount, sr.threadReq?.minCount || 8)
    b.maps = Math.max(b.maps, estimateSubMaps(sub, sr))
    b.weight += 80 + (sub.current / sub.target) * 50
    for (const nid of sr.atlasBinding?.extraNodeIds || []) b.extraNodeIds.add(nid)
  }
  // #13 仅将图内同步推进项（有 threadReq 的）合入丝线刷图波次，边区项归入 boss_unique 波次
  const sideArea13Ids = []
  for (const sid of sel13) {
    const sub = ch13?.subItems.find((s) => s.id === sid)
    const sr = rulesIndex.subById.get(sid)
    if (!sub || sub.completed) continue
    if (sr?.threadReq && sr?.mechanicId) {
      const b = ensureThreadBucket(sr.mechanicId)
      b.sub13Ids.push(sid)
      b.minThreadCount = Math.max(b.minThreadCount, sr.threadReq.minCount || 8)
      b.maps = Math.max(b.maps, estimateSubMaps(sub, sr))
      b.weight += 70 + (sub.current / sub.target) * 40
      for (const nid of sr.atlasBinding?.extraNodeIds || []) b.extraNodeIds.add(nid)
    } else {
      sideArea13Ids.push(sid)
    }
  }
  for (const sid of sel27) {
    const sub = ch27?.subItems.find((s) => s.id === sid)
    const sr = rulesIndex.subById.get(sid)
    if (!sub || sub.completed || !sr?.mechanicId) continue
    const b = ensureThreadBucket(sr.mechanicId)
    b.sub27Ids.push(sid)
    b.minThreadCount = Math.max(b.minThreadCount, sr.threadReq?.minCount || 1)
    b.maps = Math.max(b.maps, estimateSubMaps(sub, sr))
    b.weight += 55
    for (const nid of sr.atlasBinding?.extraNodeIds || []) b.extraNodeIds.add(nid)
    for (const modId of sr.atlasBinding?.secondaryModuleIds || []) b.partnerSecondaryIds.add(modId)
    Object.assign(b.partnerVariants, sr.atlasBinding?.variants || {})
  }
  // #28.1 试炼使者须在地图 10 轮致命贪婪触发（贪婪战书不出首领），若入选则并入致命贪婪丝线刷图桶而非「无需改盘」波次
  const ch28Early = mergedByIndex.get(28)
  const sel28Early = selectedByChallenge.get(28) || []
  if (ch28Early && !ch28Early.completed && sel28Early.includes('28.1')) {
    const sub28_1 = ch28Early.subItems.find((s) => s.id === '28.1')
    const sr28_1 = rulesIndex.subById.get('28.1')
    if (sub28_1 && !sub28_1.completed) {
      const b = ensureThreadBucket('ultimatum')
      b.sub28Ids.push('28.1')
      b.minThreadCount = Math.max(b.minThreadCount, sr28_1?.threadReq?.minCount || 8)
      b.maps = Math.max(b.maps, estimateSubMaps(sub28_1, sr28_1))
      b.weight += 65
      for (const nid of sr28_1?.atlasBinding?.extraNodeIds || []) b.extraNodeIds.add(nid)
    }
  }

  if (threadMechBuckets.size > 0) {
    // 按静态异界树方位亲和顺序切桶（每波至多 3 种丝线），彻底消除刷新进度时的拆组重组与改名
    const allBuckets = [...threadMechBuckets.values()].sort(
      (a, b) => staticIndex(STATIC_THREAD_AFFINITY_ORDER, a.mech) - staticIndex(STATIC_THREAD_AFFINITY_ORDER, b.mech)
    )
    const threadBatches = []
    for (let i = 0; i < allBuckets.length; i += 3) {
      threadBatches.push(allBuckets.slice(i, i + 3))
    }

    // 决定每波次施加的势力（若红蓝王都需要，则奇偶交替分配蓝王/红王，0 互斥同时推进）
    for (let batchIdx = 0; batchIdx < threadBatches.length; batchIdx += 1) {
      const batch = threadBatches[batchIdx]
      const namesCn = batch.map((b) => mechanicLabel(b.mech, 'zh')).join(' + ')
      const namesEn = batch.map((b) => mechanicLabel(b.mech, 'en')).join(' + ')
      const semanticId = `wave_thread_combo:${batch.map((b) => b.mech).sort().join('+')}`

      let waveInfluence = 'any'
      let waveInfluenceMod = null
      const activeEater = needEater && remainingShared.ch32_1 > 0
      const activeExarch = needExarch && remainingShared.ch32_2 > 0
      if (activeEater && activeExarch) {
        waveInfluence = batchIdx % 2 === 0 ? 'eater' : 'exarch'
      } else if (activeEater) {
        waveInfluence = 'eater'
      } else if (activeExarch) {
        waveInfluence = 'exarch'
      }
      if (waveInfluence === 'eater') waveInfluenceMod = 'eater_of_worlds'
      else if (waveInfluence === 'exarch') waveInfluenceMod = 'searing_exarch'

      const targets = []
      const b36 = batch.flatMap((b) => b.sub36Ids)
      const b9 = batch.flatMap((b) => b.sub9Ids)
      const b13 = batch.flatMap((b) => b.sub13Ids)
      const b27 = batch.flatMap((b) => b.sub27Ids)
      const b28 = batch.flatMap((b) => b.sub28Ids)
      const hasCoreThreadPrimary = b36.length > 0 || b9.length > 0 || b13.length > 0 || b28.length > 0

      if (b36.length > 0 && ch36) {
        targets.push(buildTargetEntry(ch36, rulesIndex.byIndex.get(36), { subIds: b36, role: 'primary', rulesIndex, lang }))
      }
      if (b9.length > 0 && ch9) {
        targets.push(buildTargetEntry(ch9, rulesIndex.byIndex.get(9), { subIds: b9, role: 'primary', rulesIndex, lang }))
      }
      if (b13.length > 0 && ch13) {
        targets.push(buildTargetEntry(ch13, rulesIndex.byIndex.get(13), { subIds: b13, role: 'primary', rulesIndex, lang }))
      }
      if (b28.length > 0 && ch28Early) {
        targets.push(buildTargetEntry(ch28Early, rulesIndex.byIndex.get(28), { subIds: b28, role: 'primary', rulesIndex, lang }))
      }
      if (b27.length > 0 && ch27) {
        targets.push(buildTargetEntry(ch27, rulesIndex.byIndex.get(27), {
          subIds: b27,
          role: hasCoreThreadPrimary ? 'synergy' : 'primary',
          rulesIndex,
          lang
        }))
      }

      const threadSpecs = batch.map((b) => {
        let count = b.minThreadCount
        if (count < 8 && (remainingShared.ch24 > 0 || remainingShared.ch40_4 > 0)) {
          const price = readThreadPrice(itemPrices, b.mech)
          if (price === null || price <= 4) count = 8
        }
        return {
          kind: 'fixed',
          id: b.mech,
          count
        }
      })
      // 若本波不足 3 种丝线且 #24 或 #40.4 仍缺丝线组，自动补 1 种最便宜的 8 丝线凑满 3×8 加速收尾
      if (threadSpecs.length < 3 && (remainingShared.ch24 > 0 || remainingShared.ch40_4 > 0)) {
        const usedMechs = new Set(threadSpecs.map((t) => t.id))
        const cheapestFiller = THREAD_MECHANICS
          .filter((m) => !usedMechs.has(m) && !excludedSet.has(m))
          .sort((a, b) => {
            const pa = readThreadPrice(itemPrices, a) ?? 9999
            const pb = readThreadPrice(itemPrices, b) ?? 9999
            return pa - pb
          })[0]
        if (cheapestFiller && ATLAS_THREAD_BY_ID[cheapestFiller]) {
          threadSpecs.push({ kind: 'fixed', id: cheapestFiller, count: 8 })
        }
      }

      const threadsPerMap = threadSpecs.reduce((sum, t) => sum + (t.count || 0), 0)
      const eightSetsPerMap = threadSpecs.filter((t) => (t.count || 0) >= 8).length
      const estMaps = Math.max(1, ...batch.map((b) => b.maps))

      if (remainingShared.ch24 > 0 && threadsPerMap > 0) {
        targets.push(buildTargetEntry(mergedByIndex.get(24), rulesIndex.byIndex.get(24), { role: 'synergy', rulesIndex, lang }))
        remainingShared.ch24 = Math.max(0, remainingShared.ch24 - estMaps * threadsPerMap)
      }
      const had40_5 = remainingShared.ch40_5 > 0 && remainingShared.ch40_4 > 0 && eightSetsPerMap > 0
      if (remainingShared.ch40_4 > 0 && eightSetsPerMap > 0) {
        targets.push(buildTargetEntry(mergedByIndex.get(40), rulesIndex.byIndex.get(40), {
          subIds: ['40.4', ...(remainingShared.ch40_5 > 0 ? ['40.5'] : []), ...(remainingShared.ch40_6 > 0 ? ['40.6'] : [])],
          role: 'synergy',
          rulesIndex,
          lang
        }))
        remainingShared.ch40_4 = Math.max(0, remainingShared.ch40_4 - estMaps * eightSetsPerMap)
        if (remainingShared.ch40_5 > 0) remainingShared.ch40_5 = Math.max(0, remainingShared.ch40_5 - estMaps * 4)
        if (remainingShared.ch40_6 > 0) remainingShared.ch40_6 = Math.max(0, remainingShared.ch40_6 - estMaps)
      }
      if (!mergedByIndex.get(26)?.completed) {
        targets.push(buildTargetEntry(mergedByIndex.get(26), rulesIndex.byIndex.get(26), { role: 'synergy', rulesIndex, lang }))
      }
      const ch18Thread = mergedByIndex.get(18)
      const sel18Thread = selectedByChallenge.get(18) || []
      if (ch18Thread && !ch18Thread.completed && sel18Thread.length > 0) {
        targets.push(buildTargetEntry(ch18Thread, rulesIndex.byIndex.get(18), { subIds: sel18Thread, role: 'synergy', rulesIndex, lang }))
      }
      const had29InThread = remainingShared.ch29 > 0
      if (had29InThread) {
        targets.push(buildTargetEntry(mergedByIndex.get(29), rulesIndex.byIndex.get(29), { role: 'synergy', rulesIndex, lang }))
        remainingShared.ch29 = Math.max(0, remainingShared.ch29 - Math.floor(estMaps * rate29))
      }
      if (!mergedByIndex.get(31)?.completed) {
        targets.push(buildTargetEntry(mergedByIndex.get(31), rulesIndex.byIndex.get(31), { role: 'synergy', rulesIndex, lang }))
      }
      applyEldritchSynergy(waveInfluence, estMaps, targets)

      const objectives = []
      batch.forEach((b, idx) => {
        const isPrimaryMech = b.sub36Ids.length > 0 || b.sub9Ids.length > 0 || b.sub13Ids.length > 0 || b.sub28Ids.length > 0
        const baseObj = buildAtlasObjectiveFromId(b.mech, (isPrimaryMech ? 100 : 72) - idx * 6, b.partnerVariants, [...b.extraNodeIds])
        if (baseObj) {
          // 若某丝线机制在本波仅用于 #27 交叉污染（无需刷 30~100 次遭遇），仅保留首个核心节点与额外指定节点，避免白占 45 点挤压合盘空间
          if (!isPrimaryMech) {
            baseObj.coreNodeIds = [...new Set([...(baseObj.coreNodeIds || []).slice(0, 1), ...b.extraNodeIds])]
            baseObj.recommendedNodeIds = []
            baseObj.optionalNodeIds = []
          }
          objectives.push(baseObj)
        }
      })
      if (waveInfluenceMod) {
        const infObj = buildAtlasObjectiveFromId(waveInfluenceMod, 68)
        if (infObj) objectives.push(infObj)
      }
      const explicitObj = buildAtlasObjectiveFromId('explicit_mod_effect', 58)
      if (explicitObj) objectives.push(explicitObj)
      if (had40_5 || remainingShared.ch40_5 > 0) {
        const extra40_5Nodes = rulesIndex.subById.get('40.5')?.atlasBinding?.extraNodeIds || []
        const packObj = buildAtlasObjectiveFromId('monster_pack_boost', 64, null, extra40_5Nodes)
        if (packObj) objectives.push(packObj)
      }
      if (had29InThread) {
        const anomObj = buildAtlasObjectiveFromId('atlas_anomalies', 42)
        if (anomObj) objectives.push(anomObj)
      }
      const seenPartners = new Set(objectives.map((o) => o.id))
      for (const b of batch) {
        for (const pMod of b.partnerSecondaryIds) {
          if (seenPartners.has(pMod)) continue
          seenPartners.add(pMod)
          const pObj = buildAtlasObjectiveFromId(pMod, 52, b.partnerVariants)
          if (pObj) objectives.push(pObj)
        }
      }

      pushWave({
        id: semanticId,
        stageType: 'thread_combo',
        difficulty: 3,
        titleCn: `8 丝线合刷：${namesCn}`,
        titleEn: `8-Thread Combo: ${namesEn}`,
        subtitleCn: hasCoreThreadPrimary
          ? `单图 ${threadsPerMap} 根丝线，同步推进 #36/#9/#24/#40.4${b27.length ? '/#27' : ''}`
          : `单图 ${threadsPerMap} 根丝线，主攻 #27 交叉污染并顺带推进共享计数项`,
        subtitleEn: hasCoreThreadPrimary
          ? `${threadsPerMap} Threads/map advancing #36/#9/#24/#40.4${b27.length ? '/#27' : ''} together`
          : `${threadsPerMap} Threads/map focusing on #27 Cross Contamination while progressing shared counters`,
        estimatedMaps: estMaps,
        targets,
        objectives,
        threadSpecs,
        influence: waveInfluence,
        mapFilter: { minTier: 16, minAtlasDrops: 100, mapPool: 't16' },
        mapHintCn: waveInfluence !== 'any'
          ? '开 3 阶命运与对应古灵祭坛'
          : '开 3 阶命运',
        mapHintEn: waveInfluence !== 'any'
          ? 'Invoke Tier 3 Fate & matching Eldritch altars'
          : 'Invoke Tier 3 Fate'
      })
    }
  }

  // --- Wave 4: 守卫/征服者 + 贤主毁灭游戏 + 3 阶命运合刷（#30 + #32.3 + #40.3 + #40.6 + #26 + #14 + #22） ---
  const ch30 = mergedByIndex.get(30)
  const sel30 = selectedByChallenge.get(30) || []
  const guardian30Ids = sel30.filter((id) => rulesIndex.subById.get(id)?.mapFilter?.mapPool === 'guardian_conqueror')
  const need40_3 = !mergedByIndex.get(40)?.completed && sel40.includes('40.3')
  const sub40_3 = mergedByIndex.get(40)?.subItems.find((s) => s.id === '40.3')
  const sub32_3 = mergedByIndex.get(32)?.subItems.find((s) => s.id === '32.3')

  const hasGuardianWave = Boolean(
    guardian30Ids.length > 0 || needMaven || (need40_3 && sub40_3 && !sub40_3.completed)
  )

  if (hasGuardianWave) {
    const targets = []
    let estMaps = 0

    if (guardian30Ids.length > 0 && ch30) {
      targets.push(buildTargetEntry(ch30, rulesIndex.byIndex.get(30), { subIds: guardian30Ids, role: 'primary', rulesIndex, lang }))
      estMaps = Math.max(estMaps, guardian30Ids.length)
    }
    if (needMaven && sub32_3 && !sub32_3.completed) {
      targets.push(buildTargetEntry(mergedByIndex.get(32), rulesIndex.byIndex.get(32), { subIds: ['32.3'], role: 'primary', rulesIndex, lang }))
      estMaps = Math.max(estMaps, estimateSubMaps(sub32_3, rulesIndex.subById.get('32.3')))
    }
    if (need40_3 && sub40_3 && !sub40_3.completed) {
      const subIds40 = ['40.3']
      if (remainingShared.ch40_6 > 0) subIds40.push('40.6')
      targets.push(buildTargetEntry(mergedByIndex.get(40), rulesIndex.byIndex.get(40), { subIds: subIds40, role: 'primary', rulesIndex, lang }))
      estMaps = Math.max(estMaps, sub40_3.remaining)
      remainingShared.ch40_6 = Math.max(0, remainingShared.ch40_6 - estMaps)
    }
    if (!mergedByIndex.get(26)?.completed) {
      targets.push(buildTargetEntry(mergedByIndex.get(26), rulesIndex.byIndex.get(26), { role: 'synergy', rulesIndex, lang }))
    }
    if (!mergedByIndex.get(14)?.completed) {
      targets.push(buildTargetEntry(mergedByIndex.get(14), rulesIndex.byIndex.get(14), { role: 'synergy', rulesIndex, lang }))
    }
    const ch18Guardian = mergedByIndex.get(18)
    const sel18Guardian = selectedByChallenge.get(18) || []
    if (ch18Guardian && !ch18Guardian.completed && sel18Guardian.length > 0) {
      targets.push(buildTargetEntry(ch18Guardian, rulesIndex.byIndex.get(18), { subIds: sel18Guardian, role: 'synergy', rulesIndex, lang }))
    }
    if (!mergedByIndex.get(22)?.completed) {
      targets.push(buildTargetEntry(mergedByIndex.get(22), rulesIndex.byIndex.get(22), { role: 'synergy', rulesIndex, lang }))
    }

    // #33 重叠绑定：塑界守卫 + 裂界守卫 + 裂界屠杀者 + 虚空忆境 + 异界图鉴贤主 5 点
    const guardianMavenGroups = atlas33State.active
      ? ATLAS_33_GUARDIAN_GROUP_IDS.filter((gid) => pendingMavenSet.has(gid))
      : []
    const guardianCats = []
    if (atlas33State.active && atlas33State.needAtlasMaven) {
      guardianCats.push('atlasMavenPoints')
    }
    const guardianOverlap = buildAtlasOverlap({
      mavenGroupIds: guardianMavenGroups,
      categories: guardianCats,
      summaryTextCn: guardianCats.includes('atlasMavenPoints')
        ? (atlas33State.hasData
            ? `异界图鉴贤主多轮差 ${atlas33State.gapAtlasMaven} 点（开贤主见证同步推进）`
            : '异界图鉴贤主多轮 5 点（开贤主见证同步推进）')
        : '',
      summaryTextEn: guardianCats.includes('atlasMavenPoints')
        ? (atlas33State.hasData
            ? `${atlas33State.gapAtlasMaven} Atlas Maven pts left (advance with Maven Witness)`
            : '5 Atlas Maven pts (advance with Maven Witness)')
        : '',
      kiracReminder: guardianMavenGroups.length > 0,
      hasData: atlas33State.hasData,
      lang
    })
    if (guardianOverlap && ch33 && !ch33.completed) {
      targets.push(buildTargetEntry(ch33, rulesIndex.byIndex.get(33), { subIds: ['33.1'], role: 'synergy', rulesIndex, lang }))
    }

    const guardianHintPartsCn = ['进图前开 3 阶命运', '触发毁灭游戏增援首领']
    const guardianHintPartsEn = ['Invoke Tier 3 Fate', 'Clear mobs to trigger Destructive Play extra bosses']
    if (guardianMavenGroups.includes('twisted') || guardianMavenGroups.includes('elderslayers')) {
      guardianHintPartsCn.push('裂界/征服者优先选 T16 兼顾 #26/#30/#40.6')
      guardianHintPartsEn.push('Pick T16 Elder/Conqueror maps for #26/#30/#40.6')
    }
    if (guardianMavenGroups.includes('forgotten')) {
      guardianHintPartsCn.push('虚空忆境 4 张遥远回忆同开贤主见证（传奇图不可插丝线）')
      guardianHintPartsEn.push('Witness all 4 Forgotten Distant Memories with Maven (Unique maps cannot use Threads)')
    }

    const objectives = [
      buildAtlasObjectiveFromId('destructive_boss', 100),
      buildAtlasObjectiveFromId('guardian_boss_maps', 85),
      buildAtlasObjectiveFromId('explicit_mod_effect', 70),
      buildAtlasObjectiveFromId('map_sustain', 45)
    ].filter(Boolean)

    pushWave({
      id: 'wave_guardian_maven',
      stageType: 'guardian_maven',
      difficulty: 3,
      titleCn: '守卫图 + 贤主毁灭游戏 + 3 阶命运合刷',
      titleEn: 'Guardians + Maven Destructive Play + Tier 3 Fates',
      subtitleCn: '开启贤主见证一图同步推进 #30/#32.3/#40.3/#40.6/#26/#14/#22',
      subtitleEn: 'Run Maven Witness on Guardians to advance #30/#32.3/#40.3/#40.6/#26/#14/#22 together',
      estimatedMaps: Math.max(1, estMaps),
      targets,
      objectives,
      threadSpecs: [{ kind: 'cheapest', slots: 3, count: 1, whenMultiplying: true }],
      influence: 'maven',
      mapFilter: { minTier: 16, minAtlasDrops: 100, mapPool: 'guardian_conqueror' },
      mapHintCn: guardianHintPartsCn.join(' · '),
      mapHintEn: guardianHintPartsEn.join(' · '),
      atlasOverlap: guardianOverlap
    })
  } else if (atlas33State.active && atlas33State.needAtlasMaven) {
    // 若守卫波次已完成但开图波次仍在途，由开图波次顺带承接异界图鉴贤主 5 点
    const atlasWaveDraft = draftWaves.find((w) => w.id === 'wave_atlas_progression')
    if (atlasWaveDraft) {
      const prevCats = atlasWaveDraft.atlasOverlap?.categories || []
      const nextCats = [...new Set([...prevCats, 'atlasMavenPoints'])]
      const partsCn = []
      const partsEn = []
      if (nextCats.includes('atlasObjectives')) {
        partsCn.push(atlas33State.hasData ? `非传奇图鉴差 ${atlas33State.gapObj} 点` : '非传奇图鉴 100 点')
        partsEn.push(atlas33State.hasData ? `${atlas33State.gapObj} Atlas pts` : '100 Atlas pts')
      }
      partsCn.push(atlas33State.hasData ? `异界图鉴贤主差 ${atlas33State.gapAtlasMaven} 点` : '异界图鉴贤主 5 点')
      partsEn.push(atlas33State.hasData ? `${atlas33State.gapAtlasMaven} Atlas Maven pts` : '5 Atlas Maven pts')
      atlasWaveDraft.atlasOverlap = buildAtlasOverlap({
        categories: nextCats,
        summaryTextCn: `${partsCn.join(' · ')}（推图阶段顺手补齐）`,
        summaryTextEn: `${partsEn.join(' · ')} (advance during Atlas progression)`,
        hasData: atlas33State.hasData,
        lang
      })
    }
  }

  // --- Wave 5: 起源者影响图 & 沙海幻境专项波次（#35 / #21，按需生成） ---
  const ch35 = mergedByIndex.get(35)
  const ch21 = mergedByIndex.get(21)
  const sel21 = (selectedByChallenge.get(21) || []).filter((id) => id !== '21.6')
  if ((ch35 && !ch35.completed) || (ch21 && !ch21.completed && sel21.length > 0)) {
    const targets = []
    let estMaps = 0
    const objectives = []
    if (ch35 && !ch35.completed) {
      targets.push(buildTargetEntry(ch35, rulesIndex.byIndex.get(35), { role: 'primary', rulesIndex, lang }))
      estMaps = Math.max(estMaps, estimateChallengeMaps(ch35, rulesIndex.byIndex.get(35)))
      const memObj = buildAtlasObjectiveFromId('atlas_memories', 95)
      if (memObj) objectives.push(memObj)
    }
    if (ch21 && !ch21.completed && sel21.length > 0) {
      targets.push(buildTargetEntry(ch21, rulesIndex.byIndex.get(21), { subIds: sel21, role: 'primary', rulesIndex, lang }))
      for (const sid of sel21) {
        estMaps = Math.max(estMaps, estimateSubMaps(ch21.subItems.find((s) => s.id === sid), rulesIndex.subById.get(sid)))
      }
      const mirObj = buildAtlasObjectiveFromId('mirage', 90, { '712': 8618 })
      if (mirObj) objectives.push(mirObj)
    }
    const wave5Maps = Math.max(1, estMaps)
    const wave5Inf = resolveActiveEldritch() || 'any'
    const wave5InfMod = wave5Inf === 'exarch'
      ? 'searing_exarch'
      : (wave5Inf === 'eater' ? 'eater_of_worlds' : null)
    const expObj = buildAtlasObjectiveFromId('explicit_mod_effect', 70)
    if (expObj) objectives.push(expObj)
    if (wave5InfMod) {
      const infObj = buildAtlasObjectiveFromId(wave5InfMod, 60)
      if (infObj) objectives.push(infObj)
    }
    applyEldritchSynergy(wave5Inf, wave5Maps, targets)
    if (remainingShared.ch29 > 0) {
      targets.push(buildTargetEntry(mergedByIndex.get(29), rulesIndex.byIndex.get(29), { role: 'synergy', rulesIndex, lang }))
      remainingShared.ch29 = Math.max(0, remainingShared.ch29 - Math.floor(wave5Maps * rate29))
    }
    // 顺手补完剩余 #24 / #40.4
    const threadSpecs = []
    if (remainingShared.ch24 > 0 || remainingShared.ch40_4 > 0) {
      const cheapest3 = THREAD_MECHANICS
        .filter((m) => !excludedSet.has(m))
        .sort((a, b) => (readThreadPrice(itemPrices, a) ?? 9999) - (readThreadPrice(itemPrices, b) ?? 9999))
        .slice(0, 3)
      for (const m of cheapest3) threadSpecs.push({ kind: 'fixed', id: m, count: 8 })
      if (remainingShared.ch24 > 0) {
        targets.push(buildTargetEntry(mergedByIndex.get(24), rulesIndex.byIndex.get(24), { role: 'synergy', rulesIndex, lang }))
        remainingShared.ch24 = Math.max(0, remainingShared.ch24 - wave5Maps * 24)
      }
      if (remainingShared.ch40_4 > 0) {
        targets.push(buildTargetEntry(mergedByIndex.get(40), rulesIndex.byIndex.get(40), { subIds: ['40.4'], role: 'synergy', rulesIndex, lang }))
        remainingShared.ch40_4 = Math.max(0, remainingShared.ch40_4 - wave5Maps * 3)
      }
    }

    const hasCh35InWave = Boolean(ch35 && !ch35.completed)
    const origMavenGroups = (hasCh35InWave && atlas33State.active && pendingMavenSet.has('remembered'))
      ? ['remembered']
      : []
    const origCats = (hasCh35InWave && atlas33State.active && atlas33State.needOriginator)
      ? ['eldritchOriginator']
      : []
    const origOverlap = buildAtlasOverlap({
      mavenGroupIds: origMavenGroups,
      categories: origCats,
      summaryTextCn: origCats.includes('eldritchOriginator')
        ? (atlas33State.hasData
            ? `起源者之丝缕任务差 ${atlas33State.gapOriginator} 点（推进起源者回忆链同步拿满）`
            : '起源者之丝缕 6 点（推进起源者回忆链同步拿满）')
        : '',
      summaryTextEn: origCats.includes('eldritchOriginator')
        ? (atlas33State.hasData
            ? `${atlas33State.gapOriginator} Threads of the Originator pts left`
            : '6 Threads of the Originator pts (advance via Memory chains)')
        : '',
      kiracReminder: origMavenGroups.length > 0,
      hasData: atlas33State.hasData,
      lang
    })
    if (origOverlap && ch33 && !ch33.completed) {
      targets.push(buildTargetEntry(ch33, rulesIndex.byIndex.get(33), { subIds: ['33.1'], role: 'synergy', rulesIndex, lang }))
    }

    const origHintPartsCn = hasCh35InWave
      ? ['优先瓦 8 词图（单图计 8 词）', '点满沙海幻境与外延词缀']
      : ['速刷沙海幻境愿景', '遇到萨瑞斯顺手完成 #21.6 与 #28.11']
    const origHintPartsEn = hasCh35InWave
      ? ['Prioritize Vaal 8-mod maps (+8 mods/map)', 'Allocate Mirage & Explicit Mod Effect']
      : ['Fast-farm Mirage Wishes', 'Kill Saresh for #21.6 & #28.11']
    if (origMavenGroups.includes('remembered')) {
      origHintPartsCn.push('回忆链终点图切换贤主见证（与红/蓝王互斥）；买「回忆」通货开链勿错买成「回响」门票')
      origHintPartsEn.push('Switch to Maven Witness on final Memory map (mutually exclusive with Eater/Exarch); buy Memory currency, NOT Echo tickets')
    }

    pushWave({
      id: 'wave_originator_mirage',
      stageType: 'originator_mirage',
      difficulty: 3,
      titleCn: hasCh35InWave && ch21 && !ch21.completed
        ? '起源者 8 词图 + 沙海幻境合刷'
        : (hasCh35InWave ? '起源者影响 8 词地图波次' : '沙海幻境专项波次'),
      titleEn: hasCh35InWave && ch21 && !ch21.completed
        ? 'Originator 8-Mod Maps + Mirage Combo'
        : (hasCh35InWave ? 'Originator Influenced 8-Mod Maps' : 'Mirage Encounters Wave'),
      subtitleCn: '瓦 8 词起源者图单图计 8 条外延词缀，同步收割沙海愿景',
      subtitleEn: '8-mod Originator maps grant +8 mods/map while clearing Mirage wishes',
      estimatedMaps: wave5Maps,
      targets,
      objectives,
      threadSpecs,
      influence: wave5Inf,
      mapFilter: hasCh35InWave
        ? { minTier: 16, minAtlasDrops: 100, mapPool: 'originator' }
        : { minTier: 14, minAtlasDrops: 0, mapPool: 'red' },
      mapHintCn: origHintPartsCn.join(' · '),
      mapHintEn: origHintPartsEn.join(' · '),
      atlasOverlap: origOverlap
    })
  }

  // --- Wave 6: 传奇图与机制首领 / 边区收尾（#23 / #13 边区 / #28 门票首领 / #21.6） ---
  const ch23 = mergedByIndex.get(23)
  const ch28 = mergedByIndex.get(28)
  const sel23 = selectedByChallenge.get(23) || []
  // #28.1 试炼使者已归入地图 10 轮致命贪婪刷图桶，不误塞进「无需改盘」的门票首领卡
  const sel28 = (selectedByChallenge.get(28) || []).filter((id) => id !== '28.1')
  const has21_6 = !ch21?.completed && (selectedByChallenge.get(21) || []).includes('21.6')

  if ((ch23 && !ch23.completed && sel23.length > 0) || sideArea13Ids.length > 0 || (ch28 && !ch28.completed && sel28.length > 0) || has21_6) {
    const targets = []
    let estRuns = 0
    if (ch23 && !ch23.completed && sel23.length > 0) {
      targets.push(buildTargetEntry(ch23, rulesIndex.byIndex.get(23), { subIds: sel23, role: 'primary', rulesIndex, lang }))
      estRuns += sel23.length
    }
    if (sideArea13Ids.length > 0 && ch13) {
      targets.push(buildTargetEntry(ch13, rulesIndex.byIndex.get(13), { subIds: sideArea13Ids, role: 'primary', rulesIndex, lang }))
      for (const sid of sideArea13Ids) {
        estRuns += estimateSubMaps(ch13.subItems.find((s) => s.id === sid), rulesIndex.subById.get(sid))
      }
    }
    if (ch28 && !ch28.completed && sel28.length > 0) {
      targets.push(buildTargetEntry(ch28, rulesIndex.byIndex.get(28), { subIds: sel28, role: 'primary', rulesIndex, lang }))
      estRuns += sel28.length
    }
    const hasPrimaryBossTarget = Boolean(
      (ch23 && !ch23.completed && sel23.length > 0) ||
      sideArea13Ids.length > 0 ||
      (ch28 && !ch28.completed && sel28.length > 0)
    )
    if (has21_6 && ch21) {
      targets.push(buildTargetEntry(ch21, rulesIndex.byIndex.get(21), {
        subIds: ['21.6'],
        role: hasPrimaryBossTarget ? 'synergy' : 'primary',
        rulesIndex,
        lang
      }))
    }

    const hasUnique23InWave = Boolean(ch23 && !ch23.completed && sel23.length > 0)
    const uniqueOverlap = (hasUnique23InWave && atlas33State.active && atlas33State.needUniqueMaps)
      ? buildAtlasOverlap({
          categories: ['uniqueMaps'],
          summaryTextCn: atlas33State.hasData
            ? `传奇地图差 ${atlas33State.gapUnique} 点（随 #23 同步拿满）`
            : '传奇地图 10 点（随 #23 同步拿满）',
          summaryTextEn: atlas33State.hasData
            ? `${atlas33State.gapUnique} Unique Map pts left (covered by #23)`
            : '10 Unique Map pts (covered by #23)',
          hasData: atlas33State.hasData,
          lang
        })
      : null
    if (uniqueOverlap && ch33 && !ch33.completed) {
      targets.push(buildTargetEntry(ch33, rulesIndex.byIndex.get(33), { subIds: ['33.1'], role: 'synergy', rulesIndex, lang }))
    }

    pushWave({
      id: 'wave_unique_and_league_bosses',
      stageType: 'boss_unique',
      waveKind: 'targeted',
      difficulty: 3,
      titleCn: '传奇地图与赛季机制首领清扫',
      titleEn: 'Unique Maps & League Boss Cleanup',
      subtitleCn: '无需改异界盘，集中清完最便宜的传奇图、日志/菌潮图与赛季门票首领',
      subtitleEn: 'No Atlas respec required; clear cheapest Unique Maps, side areas, and league bosses',
      estimatedMaps: Math.max(1, estRuns),
      targets,
      objectives: [],
      threadSpecs: [],
      influence: 'any',
      mapFilter: { minTier: 14, minAtlasDrops: 0, mapPool: 'side_area' },
      mapHintCn: has21_6
        ? '无需改盘 · 优先挑便宜传奇图与门票首领（法瑞尔可同步 #13.9，萨瑞斯可同步 #21.6）'
        : '无需改盘 · 优先按市集价挑最便宜的传奇图与赛季首领门票（法瑞尔可同步 #13.9）',
      mapHintEn: has21_6
        ? 'No Atlas changes · Pick cheapest Unique Maps & boss tickets (Farrul feeds #13.9; Saresh feeds #21.6)'
        : 'No Atlas changes · Pick cheapest Unique Maps & boss tickets by market price (Farrul feeds #13.9)',
      atlasOverlap: uniqueOverlap
    })
  }

  // --- Wave 7: T17 梦魇地图（#37 + 可选 #30 梦魇项 + #40.5） ---
  // 仅当同时绑定残余 #40.5（需点 13833 无序加速 6 词稀有怪）时作为刷图波次配盘；
  // 单独清 #37 梦魇巢穴（及 #30.13-17）归入特定地图阶段，不推荐异界天赋盘，避免无谓洗点与放大 T17 致命词缀。
  const ch37 = mergedByIndex.get(37)
  const sel37 = selectedByChallenge.get(37) || []
  if (ch37 && !ch37.completed && sel37.length > 0) {
    const targets = [
      buildTargetEntry(ch37, rulesIndex.byIndex.get(37), { subIds: sel37, role: 'primary', rulesIndex, lang })
    ]
    const estMaps = sel37.reduce((sum, sid) => {
      const sub = ch37.subItems.find((s) => s.id === sid)
      return sum + (sub && !sub.completed ? sub.remaining : 0)
    }, 0)
    const nightmare30Ids = sel30.filter((id) => rulesIndex.subById.get(id)?.mapFilter?.mapPool === 'nightmare')
    if (nightmare30Ids.length > 0 && ch30 && !ch30.completed) {
      targets.push(buildTargetEntry(ch30, rulesIndex.byIndex.get(30), { subIds: nightmare30Ids, role: 'synergy', rulesIndex, lang }))
    }
    const wave7Maps = Math.max(1, estMaps)
    const has40_5InNightmare = remainingShared.ch40_5 > 0
    if (has40_5InNightmare) {
      targets.push(buildTargetEntry(mergedByIndex.get(40), rulesIndex.byIndex.get(40), { subIds: ['40.5'], role: 'synergy', rulesIndex, lang }))
      remainingShared.ch40_5 = Math.max(0, remainingShared.ch40_5 - wave7Maps * 5)
    }

    const wave7Inf = has40_5InNightmare ? (resolveActiveEldritch() || primaryEldritch) : 'any'
    const wave7InfMod = wave7Inf === 'exarch' ? 'searing_exarch' : 'eater_of_worlds'
    if (has40_5InNightmare) {
      applyEldritchSynergy(wave7Inf, wave7Maps, targets)
    }

    // 顺手把未覆盖或仍有残余的常规命运/异象/图词缀收尾项（#14/#18/#26/#29/#31）并入同一波次减少总图数
    const extra40_5Nodes = has40_5InNightmare
      ? (rulesIndex.subById.get('40.5')?.atlasBinding?.extraNodeIds || [])
      : []
    const nightmareObjectives = has40_5InNightmare
      ? [
        buildAtlasObjectiveFromId('monster_pack_boost', 95, null, extra40_5Nodes),
        buildAtlasObjectiveFromId('explicit_mod_effect', 80),
        buildAtlasObjectiveFromId(wave7InfMod, 75)
      ].filter(Boolean)
      : []

    const needExtra2NightmareHint = Boolean(
      atlas33State.active &&
      atlas33State.needNightmareMaps &&
      sel37.length < 5
    )
    const nightmareOverlap = (atlas33State.active && atlas33State.needNightmareMaps)
      ? buildAtlasOverlap({
          categories: ['nightmareMaps'],
          summaryTextCn: needExtra2NightmareHint
            ? (atlas33State.hasData
                ? `T17 梦魇图差 ${atlas33State.gapNightmare} 点（#37 仅选 ${sel37.length} 种，另 ${5 - sel37.length} 种各补通 1 次拿满 5 点）`
                : `T17 梦魇图 5 点（#37 仅选 ${sel37.length} 种，另 ${5 - sel37.length} 种各补通 1 次拿满）`)
            : (atlas33State.hasData
                ? `T17 梦魇图差 ${atlas33State.gapNightmare} 点（随 #37 同步补齐）`
                : 'T17 梦魇图 5 点（随 #37 同步补齐）'),
          summaryTextEn: needExtra2NightmareHint
            ? (atlas33State.hasData
                ? `${atlas33State.gapNightmare} Nightmare pts left (#37 picks ${sel37.length}; clear the other ${5 - sel37.length} once each for 5/5)`
                : `5 Nightmare pts (#37 picks ${sel37.length}; clear the other ${5 - sel37.length} once each for 5/5)`)
            : (atlas33State.hasData
                ? `${atlas33State.gapNightmare} Nightmare pts left (covered by #37)`
                : '5 Nightmare pts (covered by #37)'),
          hasData: atlas33State.hasData,
          lang
        })
      : null
    if (nightmareOverlap && ch33 && !ch33.completed) {
      targets.push(buildTargetEntry(ch33, rulesIndex.byIndex.get(33), { subIds: ['33.1'], role: 'synergy', rulesIndex, lang }))
    }

    const nmBaseHintCn = has40_5InNightmare
      ? '洗掉致命词缀 · 顺手刷终极巅峰碎片供 #39 终极使命使用'
      : '无需改异界盘 · 洗掉致命词缀稳过首领，顺手攒终极巅峰碎片供 #39 使用'
    const nmBaseHintEn = has40_5InNightmare
      ? 'Roll safe mods · Farm Uber fragments for #39 Ultimate Undertaking'
      : 'No Atlas changes · Roll safe mods for boss kills and collect Uber fragments for #39'

    pushWave({
      id: 'wave_nightmare_t17',
      stageType: 'nightmare_t17',
      waveKind: has40_5InNightmare ? 'mapping' : 'targeted',
      difficulty: 4,
      titleCn: has40_5InNightmare ? 'T17 梦魇巢穴 + 6 词稀有怪合刷' : 'T17 梦魇巢穴指定地图通关',
      titleEn: has40_5InNightmare ? 'T17 Nightmare Nests + 6-Mod Rares Wave' : 'T17 Nightmare Nests Targeted Clears',
      subtitleCn: has40_5InNightmare
        ? '优先上古堡垒/幽闭城塞/没落圣所，顺带点亮无序(13833)推进 #40.5'
        : '无需改异界盘，直接通关上古堡垒/幽闭城塞/没落圣所即可，顺带掉落终极碎片',
      subtitleEn: has40_5InNightmare
        ? 'Favor Fortress/Citadel/Sanctuary with Unruly (13833) for #40.5'
        : 'No Atlas respec required; clear Fortress/Citadel/Sanctuary directly and collect Uber fragments',
      estimatedMaps: wave7Maps,
      targets,
      objectives: nightmareObjectives,
      threadSpecs: has40_5InNightmare ? [{ kind: 'cheapest', slots: 3, count: 1, whenMultiplying: true }] : [],
      influence: wave7Inf,
      mapFilter: { minTier: 17, minAtlasDrops: has40_5InNightmare ? 100 : 0, mapPool: 'nightmare' },
      mapHintCn: needExtra2NightmareHint
        ? `${nmBaseHintCn} · 另 2 种梦魇图各补通 1 次拿满 #33 梦魇 5 点`
        : nmBaseHintCn,
      mapHintEn: needExtra2NightmareHint
        ? `${nmBaseHintEn} · Clear the other 2 Nightmare maps once each for 5/5 #33 Nightmare pts`
        : nmBaseHintEn,
      atlasOverlap: nightmareOverlap
    })
  }

  // --- Wave 8: 终局冲刺补差波次（仅当 #24 / #40.4 / #40.5 / #40.6 仍有残余需要刷图时生成） ---
  const leftoverGrindMaps = Math.max(
    Math.ceil(remainingShared.ch24 / 24),
    Math.ceil(remainingShared.ch40_4 / 3),
    Math.ceil(remainingShared.ch40_5 / 4),
    remainingShared.ch40_6
  )
  if (leftoverGrindMaps > 0) {
    const targets = []
    if (remainingShared.ch24 > 0 && !mergedByIndex.get(24)?.completed) {
      targets.push(buildTargetEntry(mergedByIndex.get(24), rulesIndex.byIndex.get(24), { role: 'primary', rulesIndex, lang }))
    }
    const leftover40Ids = []
    if (remainingShared.ch40_4 > 0) leftover40Ids.push('40.4')
    if (remainingShared.ch40_5 > 0) leftover40Ids.push('40.5')
    if (remainingShared.ch40_6 > 0) leftover40Ids.push('40.6')
    if (leftover40Ids.length > 0 && !mergedByIndex.get(40)?.completed) {
      targets.push(buildTargetEntry(mergedByIndex.get(40), rulesIndex.byIndex.get(40), { subIds: leftover40Ids, role: 'primary', rulesIndex, lang }))
    }

    const wave8Inf = resolveActiveEldritch() || primaryEldritch
    const wave8InfMod = wave8Inf === 'exarch' ? 'searing_exarch' : 'eater_of_worlds'
    applyEldritchSynergy(wave8Inf, leftoverGrindMaps, targets)
    if (remainingShared.ch29 > 0) {
      targets.push(buildTargetEntry(mergedByIndex.get(29), rulesIndex.byIndex.get(29), { role: 'synergy', rulesIndex, lang }))
      remainingShared.ch29 = Math.max(0, remainingShared.ch29 - Math.floor(leftoverGrindMaps * rate29))
    }

    const needsEndgameThreads = remainingShared.ch24 > 0 || remainingShared.ch40_4 > 0
    const cheapest3 = needsEndgameThreads
      ? THREAD_MECHANICS
          .filter((m) => !excludedSet.has(m))
          .sort((a, b) => (readThreadPrice(itemPrices, a) ?? 9999) - (readThreadPrice(itemPrices, b) ?? 9999))
          .slice(0, 3)
      : []

    const extra40_5Nodes = leftover40Ids.includes('40.5')
      ? (rulesIndex.subById.get('40.5')?.atlasBinding?.extraNodeIds || [])
      : []
    const has40_5Leftover = leftover40Ids.includes('40.5')
    const objectives = [
      ...(has40_5Leftover ? [buildAtlasObjectiveFromId('monster_pack_boost', 95, null, extra40_5Nodes)] : []),
      buildAtlasObjectiveFromId('explicit_mod_effect', 85),
      buildAtlasObjectiveFromId(wave8InfMod, 80)
    ].filter(Boolean)

    pushWave({
      id: 'wave_endgame_thread_finish',
      stageType: 'endgame_grind',
      difficulty: 4,
      titleCn: needsEndgameThreads ? '3×8 便宜丝线 + 稀有怪堆叠冲刺收尾' : 'T16 3 阶命运与高词缀稀有怪冲刺收尾',
      titleEn: needsEndgameThreads ? '3x8 Budget Threads + Rare Stacking Finale' : 'T16 Tier 3 Fates & 6-Mod Rares Finale',
      subtitleCn: needsEndgameThreads
        ? '用当前市价最便宜的 3 种×8 丝线（24 根/图）极速清零 #24/#40 剩余计数'
        : '无需额外丝线，高词缀 T16 速刷清零剩余 3 阶命运与 6 词稀有怪计数',
      subtitleEn: needsEndgameThreads
        ? 'Run the 3 cheapest 8-Thread sets (24/map) to finish remaining #24/#40 counters fast'
        : 'No extra threads needed; clear remaining Tier 3 Fates & 6-mod rares in T16 maps',
      estimatedMaps: leftoverGrindMaps,
      targets,
      objectives,
      threadSpecs: cheapest3.map((m) => ({ kind: 'fixed', id: m, count: 8 })),
      influence: wave8Inf,
      mapFilter: { minTier: 16, minAtlasDrops: 100, mapPool: 't16' },
      mapHintCn: needsEndgameThreads
        ? '插满 3 种最便宜 ×8 丝线 + 3 阶命运，单图同步清零剩余 #24/#40 计数'
        : '无需丝线，开 3 阶命运速刷清零剩余 #40 计数',
      mapHintEn: needsEndgameThreads
        ? 'Socket 3 cheapest x8 Threads + Tier 3 Fate to clear remaining #24/#40 counters'
        : 'No threads needed; run Tier 3 Fates to finish remaining #40 counters'
    })
  }

  // --- Wave 9: 巅峰首领与 85 级终极使命收官（#16 / #38 / #39 → #34 / #40.1 / #40.2） ---
  const ch16 = mergedByIndex.get(16)
  const ch38 = mergedByIndex.get(38)
  const ch39 = mergedByIndex.get(39)
  const ch34 = mergedByIndex.get(34)
  const sel38 = selectedByChallenge.get(38) || []
  const sel39 = selectedByChallenge.get(39) || []
  const sel34 = selectedByChallenge.get(34) || []
  const special40Ids = sel40.filter((id) => id === '40.1' || id === '40.2')

  const hasPinnacleWave = Boolean(
    (ch16 && !ch16.completed) ||
    (ch38 && !ch38.completed && sel38.length > 0) ||
    (ch39 && !ch39.completed && sel39.length > 0) ||
    (ch34 && !ch34.completed && sel34.length > 0) ||
    (!mergedByIndex.get(40)?.completed && special40Ids.length > 0)
  )

  if (hasPinnacleWave) {
    const targets = []
    let estFights = 0
    if (ch16 && !ch16.completed) {
      targets.push(buildTargetEntry(ch16, rulesIndex.byIndex.get(16), { role: 'primary', rulesIndex, lang }))
    }
    if (ch38 && !ch38.completed && sel38.length > 0) {
      targets.push(buildTargetEntry(ch38, rulesIndex.byIndex.get(38), { subIds: sel38, role: 'primary', rulesIndex, lang }))
      estFights += Math.min(3, sel38.length)
    }
    const uberBossIndexes = new Set()
    if (ch39 && !ch39.completed && sel39.length > 0) {
      targets.push(buildTargetEntry(ch39, rulesIndex.byIndex.get(39), { subIds: sel39, role: 'primary', rulesIndex, lang }))
      estFights += sel39.length
      for (const sid of sel39) uberBossIndexes.add(Number(sid.split('.')[1]))
    }
    if (ch34 && !ch34.completed && sel34.length > 0) {
      targets.push(buildTargetEntry(ch34, rulesIndex.byIndex.get(34), { subIds: sel34, role: 'primary', rulesIndex, lang }))
      // 扣除被 #39 免费覆盖的同首领场次
      const extraNormalFights = sel34.filter((sid) => !uberBossIndexes.has(Number(sid.split('.')[1]))).length
      estFights += extraNormalFights
    }
    if (!mergedByIndex.get(40)?.completed && special40Ids.length > 0) {
      targets.push(buildTargetEntry(mergedByIndex.get(40), rulesIndex.byIndex.get(40), { subIds: special40Ids, role: 'primary', rulesIndex, lang }))
      for (const sid of special40Ids) {
        const sub = mergedByIndex.get(40)?.subItems.find((s) => s.id === sid)
        if (sid === '40.2' && sub && !sub.completed) estFights += sub.remaining
      }
    }

    const pinnacleMavenGroups = (atlas33State.active && pendingMavenSet.has('feared'))
      ? ['feared']
      : []
    const pinnacleCats = (atlas33State.active && atlas33State.needEldritchPinnacle)
      ? ['eldritchPinnacle']
      : []
    const pinnacleOverlap = buildAtlasOverlap({
      mavenGroupIds: pinnacleMavenGroups,
      categories: pinnacleCats,
      summaryTextCn: pinnacleCats.includes('eldritchPinnacle')
        ? (atlas33State.hasData
            ? `古神首领任务差 ${atlas33State.gapEldritchPinnacle} 点（随巅峰/虚空石首领同步补齐）`
            : '古神首领任务点数（随巅峰/虚空石首领同步拿满）')
        : '',
      summaryTextEn: pinnacleCats.includes('eldritchPinnacle')
        ? (atlas33State.hasData
            ? `${atlas33State.gapEldritchPinnacle} Eldritch Pinnacle quest pts left`
            : 'Eldritch Pinnacle quest pts (covered by Voidstones/Pinnacles)')
        : '',
      kiracReminder: pinnacleMavenGroups.length > 0,
      hasData: atlas33State.hasData,
      lang
    })
    if (pinnacleOverlap && ch33 && !ch33.completed) {
      targets.push(buildTargetEntry(ch33, rulesIndex.byIndex.get(33), { subIds: ['33.1'], role: 'synergy', rulesIndex, lang }))
    }

    const pinnacleHintPartsCn = ['务必激活对应凶险命运再开战', '#39 击杀的 3 位 85 级首领直接计入 #34']
    const pinnacleHintPartsEn = ['Always invoke Grim Fates before fighting', 'Your 3 #39 Uber kills count directly towards #34']
    if (pinnacleMavenGroups.includes('feared')) {
      pinnacleHintPartsCn.push('进恐惧相关首领前同时开启贤主见证 + 对应凶险命运；终极裂界者开贤主见证可一次双吃塑界者+裂界者')
      pinnacleHintPartsEn.push('Enable Maven Witness + Grim Fates before Feared bosses; Uber Elder with Maven witnesses both Shaper & Elder at once')
    }

    pushWave({
      id: 'wave_pinnacle_finale',
      stageType: 'endgame_pinnacle',
      waveKind: 'targeted',
      difficulty: 5,
      titleCn: '终局巅峰首领与 40/40 收官',
      titleEn: 'Pinnacle & Uber Bosses Finale',
      subtitleCn: '先打 3 位 85 级带凶险命运终极巅峰直接覆盖 #34 中 3 项，再补 2 位普通巅峰与巫会女王',
      subtitleEn: 'Kill 3 lvl-85 Grim Fate Ubers first to auto-credit 3 of #34, then finish 2 normal Pinnacles & Coven Queen',
      estimatedMaps: Math.max(1, estFights),
      targets,
      objectives: [],
      threadSpecs: [],
      influence: 'any',
      mapFilter: { minTier: 17, minAtlasDrops: 0, mapPool: 'uber_pinnacle' },
      mapHintCn: pinnacleHintPartsCn.join(' · '),
      mapHintEn: pinnacleHintPartsEn.join(' · '),
      atlasOverlap: pinnacleOverlap
    })
  }

  // --- Step 4: 未覆盖挑战兜底扫描（Coverage Sweep）---
  // 确保从 0/40 到 39/40 任意单个或组合剩余挑战（含 #14/#18/#26/#29/#31/#32.1/.2/#33）100% 落位，绝不出现右侧空白。
  const coveredIndices = new Set()
  const coveredSubIds = new Set()
  for (const qs of quickSteps) {
    coveredIndices.add(qs.challengeIndex)
    for (const s of qs.subItems || []) coveredSubIds.add(s.id)
  }
  for (const w of draftWaves) {
    for (const t of w.targets || []) {
      coveredIndices.add(t.challengeIndex)
      for (const s of t.subItems || []) coveredSubIds.add(s.id)
    }
  }

  const getSelectedSubIdsForCleanup = (ch, rule) => {
    if (!ch || !ch.subItems?.length) return null
    if (rule?.selectableMode === 'pick_k') {
      const picked = (selectedByChallenge.get(ch.index) || []).filter((id) => {
        const sub = ch.subItems.find((s) => s.id === id)
        return sub && !sub.completed
      })
      if (picked.length > 0) return picked
    }
    const undone = ch.subItems.filter((s) => !s.completed).map((s) => s.id)
    return undone.length > 0 ? undone : null
  }

  const markCovered = (targetEntry) => {
    if (!targetEntry) return
    coveredIndices.add(targetEntry.challengeIndex)
    for (const s of targetEntry.subItems || []) coveredSubIds.add(s.id)
  }

  // 4.1 #33 异界圆满净残余审计：统计所有已被在途重叠波次吸收的类别与贤主之邀组；
  // 无净残余时完全移除独立 wave_cleanup_atlas_33（消除重复算图与波次插队）；
  // 仅有净残余时生成瘦身版 wave_cleanup_atlas_33（仅列净残余、按未见证目标估图、按阶段合理排序）。
  if (atlas33State.active) {
    const absorbedMavenGroups = new Set()
    const absorbedCategories = new Set()
    for (const w of draftWaves) {
      if (!w.atlasOverlap) continue
      for (const gid of w.atlasOverlap.mavenGroupIds || []) absorbedMavenGroups.add(gid)
      for (const cid of w.atlasOverlap.categories || []) absorbedCategories.add(cid)
    }

    const residualMavenGroups = atlas33State.pendingMavenGroupIds.filter(
      (gid) => !absorbedMavenGroups.has(gid)
    )
    const anyAbsorbed = absorbedMavenGroups.size > 0 || absorbedCategories.size > 0

    let resGapObj = 0
    let resGapUnique = 0
    let resGapNightmare = 0
    let resGapAtlasMaven = 0
    let resGapOriginator = 0
    let resGapPinnacleQuest = 0
    const residualCategories = []

    if (atlas33State.hasData) {
      if (atlas33State.gapObj > 0 && !absorbedCategories.has('atlasObjectives')) {
        resGapObj = atlas33State.gapObj
        residualCategories.push('atlasObjectives')
      }
      if (atlas33State.gapUnique > 0 && !absorbedCategories.has('uniqueMaps')) {
        resGapUnique = atlas33State.gapUnique
        residualCategories.push('uniqueMaps')
      }
      if (atlas33State.gapNightmare > 0 && !absorbedCategories.has('nightmareMaps')) {
        resGapNightmare = atlas33State.gapNightmare
        residualCategories.push('nightmareMaps')
      }
      if (atlas33State.gapAtlasMaven > 0 && !absorbedCategories.has('atlasMavenPoints')) {
        resGapAtlasMaven = atlas33State.gapAtlasMaven
        residualCategories.push('atlasMavenPoints')
      }
      if (atlas33State.gapOriginator > 0 && !absorbedCategories.has('eldritchOriginator')) {
        resGapOriginator = atlas33State.gapOriginator
        residualCategories.push('eldritchOriginator')
      }
      if (atlas33State.gapEldritchPinnacle > 0 && !absorbedCategories.has('eldritchPinnacle')) {
        resGapPinnacleQuest = atlas33State.gapEldritchPinnacle
        residualCategories.push('eldritchPinnacle')
      }
    } else {
      if (atlas33State.needAtlasObjectives && !absorbedCategories.has('atlasObjectives')) {
        residualCategories.push('atlasObjectives')
      }
      if (atlas33State.needUniqueMaps && !absorbedCategories.has('uniqueMaps')) {
        residualCategories.push('uniqueMaps')
      }
      if (atlas33State.needNightmareMaps && !absorbedCategories.has('nightmareMaps')) {
        residualCategories.push('nightmareMaps')
      }
      if (atlas33State.needOriginator && !absorbedCategories.has('eldritchOriginator')) {
        residualCategories.push('eldritchOriginator')
      }
      if (atlas33State.needEldritchPinnacle && !absorbedCategories.has('eldritchPinnacle')) {
        residualCategories.push('eldritchPinnacle')
      }
      if (atlas33State.needAtlasMaven && !absorbedCategories.has('atlasMavenPoints') && !anyAbsorbed) {
        residualCategories.push('atlasMavenPoints')
      }
    }

    const residualMavenPoints = residualMavenGroups.length * 2 + resGapAtlasMaven
    const residualEldritchPoints = resGapOriginator + resGapPinnacleQuest

    const hasResidual33 =
      residualMavenGroups.length > 0 ||
      residualCategories.length > 0 ||
      !anyAbsorbed

    // 无论是否生成独立收尾卡，都已由在途波次或本兜底卡覆盖，防止 Step 4.4 误生成 wave_cleanup_ch_33
    coveredIndices.add(33)
    if (ch33.subItems?.[0]?.id) coveredSubIds.add(ch33.subItems[0].id)

    if (hasResidual33) {
      const sub33 = ch33.subItems?.[0]
      const missingPts = Math.max(1, sub33 ? sub33.remaining : ch33.remaining)
      const target33 = buildTargetEntry(ch33, rulesIndex.byIndex.get(33), {
        subIds: sub33 ? [sub33.id] : null,
        role: 'primary',
        rulesIndex,
        lang
      })

      const residualMavenEstMaps = residualMavenGroups.reduce(
        (sum, gid) => sum + estimateMavenGroupRuns(gid, atlas33State.witnessedMavenTargets),
        0
      )

      const onlyMavenResidual = Boolean(
        (residualMavenGroups.length > 0 || resGapAtlasMaven > 0) &&
        resGapObj === 0 &&
        resGapUnique === 0 &&
        resGapNightmare === 0 &&
        residualEldritchPoints === 0 &&
        !residualCategories.some((c) => c !== 'atlasMavenPoints')
      )

      const hasMidOrLateResidual = Boolean(
        residualMavenGroups.length > 0 ||
        residualCategories.some((c) => c !== 'atlasObjectives') ||
        (!atlas33State.hasData && mergedByIndex.get(11)?.completed)
      )
      const hasHighEndResidual = Boolean(
        residualCategories.includes('nightmareMaps') ||
        residualCategories.includes('eldritchPinnacle') ||
        (residualMavenGroups.length === 1 && residualMavenGroups[0] === 'feared')
      )
      const cleanupDifficulty = hasMidOrLateResidual ? (hasHighEndResidual ? 4 : 3) : 2

      let cleanupTitleCn = '异界点数收尾：补齐净余缺口'
      let cleanupTitleEn = 'Atlas Points Cleanup: Remaining Gaps'
      let cleanupSubtitleCn = '无需改异界盘，仅补齐当前无在途波次承接的剩余异界点数'
      let cleanupSubtitleEn = 'No Atlas respec required; finish remaining Atlas points not covered by active waves'
      let cleanupInfluence = 'any'
      let cleanupMapFilter = { minTier: 1, minAtlasDrops: 0, mapPool: 'non_unique' }
      let cleanupHintCn = '无需改异界盘 · 按剩余缺口逐一补齐至 150 点'
      let cleanupHintEn = 'No Atlas respec needed · Clear remaining Atlas gaps to reach 150 pts'
      let cleanupEstMaps = Math.max(1, Math.ceil(missingPts / 2))
      let summaryTextCn = ''
      let summaryTextEn = ''

      if (onlyMavenResidual) {
        const displayMavenPts = atlas33State.hasData && residualMavenPoints > 0
          ? residualMavenPoints
          : residualMavenGroups.length * 2
        const groupNamesCn = residualMavenGroups.map((gid) => MAVEN_INVITATION_GROUP_BY_ID[gid]?.shortNameCn || gid)
        const groupNamesEn = residualMavenGroups.map((gid) => MAVEN_INVITATION_GROUP_BY_ID[gid]?.shortNameEn || gid)

        cleanupTitleCn = '异界点数收尾：补齐贤主之邀'
        cleanupTitleEn = 'Atlas Points Cleanup: Maven Invitations'
        cleanupSubtitleCn = `当前净剩 ${displayMavenPts} 点贤主之邀，无需改异界盘，补齐未见证首领后找藏身处奇拉克免费领邀约`
        cleanupSubtitleEn = `${displayMavenPts} Maven invitation pts left; no Atlas respec needed—witness missing bosses then claim from Kirac`
        cleanupInfluence = 'maven'
        cleanupMapFilter = {
          minTier: 14,
          minAtlasDrops: 0,
          mapPool: 'maven_invitations',
          customPoolLabelCn: `还差 ${displayMavenPts} 点贤主之邀`,
          customPoolLabelEn: `${displayMavenPts} Maven pts left`
        }
        cleanupHintCn = groupNamesCn.length > 0 && groupNamesCn.length < 6
          ? `无需改异界盘 · 仅补刷未承接的贤主之邀：${groupNamesCn.join(' / ')}（开启贤主见证，集齐后找藏身处奇拉克免费领邀约，每组 +2 点）`
          : '无需改异界盘 · 补刷未完成特殊贤主之邀对应地图（开启贤主见证，集齐后找藏身处奇拉克免费领邀约，每组 +2 点）'
        cleanupHintEn = groupNamesEn.length > 0 && groupNamesEn.length < 6
          ? `No Atlas respec needed · Finish uncovered Maven groups: ${groupNamesEn.join(' / ')} (toggle Maven Witness, then claim free invitation from Kirac)`
          : 'No Atlas respec needed · Witness bosses for incomplete special Maven invitations (toggle Maven on Map Device, then claim free invitation from Kirac for +2 pts each)'
        const useDirectMavenCount = atlas33State.hasData || anyAbsorbed || atlas33State.hasManualMavenInput
        cleanupEstMaps = useDirectMavenCount
          ? Math.max(1, residualMavenEstMaps + (resGapAtlasMaven > 0 ? Math.ceil(resGapAtlasMaven * 2) : 0))
          : Math.max(1, Math.ceil(missingPts / 2))
        if (resGapAtlasMaven > 0) {
          summaryTextCn = `异界图鉴贤主多轮差 ${resGapAtlasMaven} 点`
          summaryTextEn = `${resGapAtlasMaven} Atlas Maven pts left`
        }
      } else if (atlas33State.hasData) {
        const missingPartsCn = []
        const missingPartsEn = []
        if (resGapObj > 0) {
          missingPartsCn.push(`图鉴目标差 ${resGapObj}`)
          missingPartsEn.push(`${resGapObj} Atlas`)
        }
        if (resGapUnique > 0) {
          missingPartsCn.push(`传奇图差 ${resGapUnique}`)
          missingPartsEn.push(`${resGapUnique} Unique`)
        }
        if (resGapNightmare > 0) {
          missingPartsCn.push(`梦魇图差 ${resGapNightmare}`)
          missingPartsEn.push(`${resGapNightmare} Nightmare`)
        }
        if (residualMavenPoints > 0) {
          missingPartsCn.push(`贤主之邀差 ${residualMavenPoints}`)
          missingPartsEn.push(`${residualMavenPoints} Maven`)
        }
        if (residualEldritchPoints > 0) {
          missingPartsCn.push(`古神首领差 ${residualEldritchPoints}`)
          missingPartsEn.push(`${residualEldritchPoints} Pinnacle`)
        }

        if (missingPartsCn.length > 0) {
          const soloObj = resGapObj > 0 && resGapUnique === 0 && resGapNightmare === 0 && residualMavenPoints === 0 && residualEldritchPoints === 0
          const soloUnique = resGapUnique > 0 && resGapObj === 0 && resGapNightmare === 0 && residualMavenPoints === 0 && residualEldritchPoints === 0
          const soloNightmare = resGapNightmare > 0 && resGapObj === 0 && resGapUnique === 0 && residualMavenPoints === 0 && residualEldritchPoints === 0
          const soloEldritch = residualEldritchPoints > 0 && resGapObj === 0 && resGapUnique === 0 && resGapNightmare === 0 && residualMavenPoints === 0

          if (soloObj) {
            cleanupMapFilter = { minTier: 1, minAtlasDrops: 0, mapPool: 'non_unique' }
          } else if (soloUnique) {
            cleanupMapFilter = { minTier: 1, minAtlasDrops: 0, mapPool: 'unique_map' }
          } else if (soloNightmare) {
            cleanupMapFilter = { minTier: 17, minAtlasDrops: 0, mapPool: 'nightmare' }
          } else if (soloEldritch) {
            cleanupMapFilter = { minTier: 16, minAtlasDrops: 0, mapPool: 'pinnacle' }
          } else {
            cleanupMapFilter = {
              minTier: residualMavenPoints > 0 || resGapNightmare > 0 ? 14 : 1,
              minAtlasDrops: 0,
              mapPool: 'atlas_mixed',
              customPoolLabelCn: missingPartsCn.join(' · '),
              customPoolLabelEn: missingPartsEn.join(' · ')
            }
          }
          if (residualMavenPoints > 0 && resGapObj === 0) {
            cleanupInfluence = 'maven'
          }
          summaryTextCn = missingPartsCn.join(' · ')
          summaryTextEn = missingPartsEn.join(' · ')
          cleanupHintCn = `无需改异界盘 · 仅补齐净余缺口：${missingPartsCn.join('、')}（达成 150 满点）`
          cleanupHintEn = `No Atlas respec needed · Complete uncovered gaps: ${missingPartsEn.join(', ')} to reach 150 pts`
          cleanupEstMaps = Math.max(
            1,
            resGapObj +
              resGapUnique +
              resGapNightmare +
              residualMavenEstMaps +
              (resGapAtlasMaven > 0 ? Math.ceil(resGapAtlasMaven * 2) : 0) +
              resGapOriginator +
              Math.ceil(resGapPinnacleQuest / 2)
          )
        }
      } else {
        const useDirectMavenCount = anyAbsorbed || atlas33State.hasManualMavenInput
        if (residualMavenGroups.length > 0 && useDirectMavenCount) {
          cleanupInfluence = 'maven'
          cleanupMapFilter = {
            minTier: 14,
            minAtlasDrops: 0,
            mapPool: 'maven_invitations',
            customPoolLabelCn: `剩余 ${residualMavenGroups.length} 组贤主之邀`,
            customPoolLabelEn: `${residualMavenGroups.length} Maven groups left`
          }
          cleanupEstMaps = Math.max(1, residualMavenEstMaps)
        } else {
          cleanupEstMaps = Math.max(1, Math.ceil(missingPts / 2))
          if (mergedByIndex.get(11)?.completed) {
            cleanupMapFilter = { minTier: 14, minAtlasDrops: 0, mapPool: 'atlas_mixed' }
          }
        }
        cleanupHintCn = '无需改异界盘 · 检查剩余图鉴、传奇图、梦魇图或贤主之邀逐一补齐至 150 点'
        cleanupHintEn = 'No Atlas respec needed · Clear remaining Atlas objectives, Unique/Nightmare maps, or Maven invitations to reach 150 pts'
      }

      const cleanupOverlap = buildAtlasOverlap({
        mavenGroupIds: residualMavenGroups,
        categories: residualCategories,
        summaryTextCn,
        summaryTextEn,
        kiracReminder: residualMavenGroups.length > 0,
        hasData: atlas33State.hasData,
        lang
      })

      pushWave({
        id: 'wave_cleanup_atlas_33',
        stageType: 'atlas_progression',
        waveKind: 'targeted',
        difficulty: cleanupDifficulty,
        titleCn: cleanupTitleCn,
        titleEn: cleanupTitleEn,
        subtitleCn: cleanupSubtitleCn,
        subtitleEn: cleanupSubtitleEn,
        estimatedMaps: cleanupEstMaps,
        targets: [target33],
        objectives: [],
        threadSpecs: [],
        influence: cleanupInfluence,
        mapFilter: cleanupMapFilter,
        mapHintCn: cleanupHintCn,
        mapHintEn: cleanupHintEn,
        atlasOverlap: cleanupOverlap
      })
    }
  }

  // 辅助函数：收集当前仍未覆盖的通用刷图收尾项（#14/#18/#26/#29/#31），并对 #29 额外检查跨波次残余
  const collectUncoveredGeneralMapping = () => {
    const list = []
    for (const idx of [14, 18, 26, 29, 31]) {
      const ch = mergedByIndex.get(idx)
      if (!ch || ch.completed) continue
      const isResidual29 = idx === 29 && remainingShared.ch29 > 0
      if (coveredIndices.has(idx) && !isResidual29) continue
      const rule = rulesIndex.byIndex.get(idx)
      const subIds = getSelectedSubIdsForCleanup(ch, rule)
      list.push({ ch, rule, subIds, isResidual29 })
    }
    return list
  }

  // 4.2 #32.1（蓝王祭坛）或 #32.2（红王祭坛）在前置刷图波次扣减后仍有残余时，生成独立零丝线古灵祭坛收尾波次（0 势力互斥）
  const ch32 = mergedByIndex.get(32)
  if (ch32 && !ch32.completed) {
    const eldritchCleanupPlans = [
      {
        needed: needEater && remainingShared.ch32_1 > 0,
        remainingCount: remainingShared.ch32_1,
        ratePerMap: rate32_1,
        sharedKey: 'ch32_1',
        subId: '32.1',
        influence: 'eater',
        modId: 'eater_of_worlds',
        id: 'wave_cleanup_eater_32',
        titleCn: '蓝王祭坛收尾波次（灭界者）',
        titleEn: 'Eater of Worlds Altar Cleanup Wave',
        subtitleCn: '点满蓝王祭坛与高怪群速刷 T16，高效收尾 #32.1',
        subtitleEn: 'Run high pack-size T16 maps with Eater of Worlds altars to finish #32.1',
        hintCn: '优先触发首群古灵祭坛 · 堆高怪群速刷收尾',
        hintEn: 'Trigger Eldritch altars on first packs · Stack pack size for fast clear'
      },
      {
        needed: needExarch && remainingShared.ch32_2 > 0,
        remainingCount: remainingShared.ch32_2,
        ratePerMap: rate32_2,
        sharedKey: 'ch32_2',
        subId: '32.2',
        influence: 'exarch',
        modId: 'searing_exarch',
        id: 'wave_cleanup_exarch_32',
        titleCn: '红王祭坛收尾波次（焚界者）',
        titleEn: 'Searing Exarch Altar Cleanup Wave',
        subtitleCn: '点满红王黎明之光与高怪群速刷 T16，高效收尾 #32.2',
        subtitleEn: 'Run high pack-size T16 maps with Searing Exarch altars to finish #32.2',
        hintCn: '优先触发首群古灵祭坛 · 堆高怪群速刷收尾',
        hintEn: 'Trigger Eldritch altars on first packs · Stack pack size for fast clear'
      }
    ]

    for (const cfg of eldritchCleanupPlans) {
      if (!cfg.needed) continue
      const sub = ch32.subItems.find((s) => s.id === cfg.subId)
      if (!sub || sub.completed) continue
      const targets = [
        buildTargetEntry(ch32, rulesIndex.byIndex.get(32), { subIds: [cfg.subId], role: 'primary', rulesIndex, lang })
      ]
      let estMaps = Math.max(1, Math.ceil(cfg.remainingCount / cfg.ratePerMap))
      remainingShared[cfg.sharedKey] = 0
      const objectives = [
        buildAtlasObjectiveFromId(cfg.modId, 100),
        buildAtlasObjectiveFromId('monster_pack_boost', 80),
        buildAtlasObjectiveFromId('explicit_mod_effect', 70),
        buildAtlasObjectiveFromId('map_sustain', 50)
      ].filter(Boolean)

      // 顺手把未覆盖或仍有残余的常规命运/异象/图词缀收尾项（#14/#18/#26/#29/#31）并入同一波次减少总图数
      for (const extra of collectUncoveredGeneralMapping()) {
        const entry = buildTargetEntry(extra.ch, extra.rule, { subIds: extra.subIds, role: 'synergy', rulesIndex, lang })
        targets.push(entry)
        markCovered(entry)
        if (extra.ch.index === 29) {
          const maps29 = Math.max(1, Math.ceil(remainingShared.ch29 / rate29))
          estMaps = Math.max(estMaps, maps29)
          remainingShared.ch29 = Math.max(0, remainingShared.ch29 - Math.floor(estMaps * rate29))
          const anomObj = buildAtlasObjectiveFromId('atlas_anomalies', 65, null, ['64222'])
          if (anomObj) objectives.push(anomObj)
        } else {
          estMaps = Math.max(estMaps, estimateChallengeMaps(extra.ch, extra.rule))
        }
      }

      markCovered(targets[0])
      pushWave({
        id: cfg.id,
        stageType: 'eldritch_cleanup',
        difficulty: 3,
        titleCn: cfg.titleCn,
        titleEn: cfg.titleEn,
        subtitleCn: cfg.subtitleCn,
        subtitleEn: cfg.subtitleEn,
        estimatedMaps: Math.max(1, estMaps),
        targets,
        objectives,
        threadSpecs: [],
        influence: cfg.influence,
        mapFilter: { minTier: 16, minAtlasDrops: 100, mapPool: 't16' },
        mapHintCn: cfg.hintCn,
        mapHintEn: cfg.hintEn
      })
    }
  }

  // 4.3 仍未覆盖的常规刷图收尾项（#14 见印封喉 / #18 种瓜得瓜 / #26 烙印生辉 / #29 毗邻异常 / #31 异界冒险）合并为单一收尾波次
  const remainingGeneral = collectUncoveredGeneralMapping()
  if (remainingGeneral.length > 0) {
    const targets = []
    let estMaps = 1
    const has29 = remainingGeneral.some((g) => g.ch.index === 29)
    const hasResidual29 = remainingGeneral.some((g) => g.isResidual29 && coveredIndices.has(29))
    const has26 = remainingGeneral.some((g) => g.ch.index === 26)
    const has31 = remainingGeneral.some((g) => g.ch.index === 31)
    const hasFate = remainingGeneral.some((g) => [14, 18, 26].includes(g.ch.index))

    for (const item of remainingGeneral) {
      const entry = buildTargetEntry(item.ch, item.rule, { subIds: item.subIds, role: 'primary', rulesIndex, lang })
      targets.push(entry)
      markCovered(entry)
      if (item.ch.index === 29) {
        estMaps = Math.max(estMaps, Math.max(1, Math.ceil(remainingShared.ch29 / rate29)))
        remainingShared.ch29 = 0
      } else if (item.subIds && item.subIds.length > 0 && item.rule?.selectableMode === 'pick_k') {
        estMaps = Math.max(estMaps, Math.ceil(item.subIds.length / (positiveFinite(item.rule?.ratePerMap) || 1)))
      } else {
        estMaps = Math.max(estMaps, estimateChallengeMaps(item.ch, item.rule))
      }
    }

    const objectives = []
    if (has29) {
      const anomObj = buildAtlasObjectiveFromId('atlas_anomalies', 100, null, ['64222'])
      if (anomObj) objectives.push(anomObj)
    }
    const expObj = buildAtlasObjectiveFromId('explicit_mod_effect', has31 || has26 ? 95 : 80)
    if (expObj) objectives.push(expObj)
    const packObj = buildAtlasObjectiveFromId('monster_pack_boost', 70)
    if (packObj) objectives.push(packObj)
    const sustainObj = buildAtlasObjectiveFromId('map_sustain', 60)
    if (sustainObj) objectives.push(sustainObj)
    const shrineObj = buildAtlasObjectiveFromId('shrines_utility', 45)
    if (shrineObj) objectives.push(shrineObj)

    const minTier = (has26 || has31) ? 16 : 14
    const minAtlasDrops = (has26 || has31) ? 100 : 0
    const titlePartsCn = []
    const titlePartsEn = []
    if (hasFate) { titlePartsCn.push('命运首领'); titlePartsEn.push('Fate Bosses') }
    if (has29) { titlePartsCn.push('异界异象'); titlePartsEn.push('Atlas Anomalies') }
    if (has31) { titlePartsCn.push('高词缀速刷'); titlePartsEn.push('High-Mod Mapping') }

    pushWave({
      id: 'wave_cleanup_general_mapping',
      stageType: 'mapping_cleanup',
      difficulty: 3,
      titleCn: `刷图收尾波次：${titlePartsCn.join(' + ') || '常规异界刷图'}`,
      titleEn: `Mapping Cleanup Wave: ${titlePartsEn.join(' + ') || 'General Atlas Mapping'}`,
      subtitleCn: '零丝线速刷收尾剩余命运、异象或高词缀刷图进度',
      subtitleEn: 'Zero-thread fast mapping to finish remaining Fate, Anomaly, or high-mod Atlas counters',
      estimatedMaps: Math.max(1, estMaps),
      targets,
      objectives,
      threadSpecs: [],
      influence: 'any',
      mapFilter: { minTier, minAtlasDrops, mapPool: minTier >= 16 ? 't16' : 'red' },
      mapHintCn: minTier >= 16
        ? '每图优先点未完成的 3 阶命运与异界异象'
        : '点金速刷 · 优先挑选未完成的命运奖励并顺路清异象',
      mapHintEn: minTier >= 16
        ? 'Invoke uncompleted Tier 3 Fates & clear Atlas Anomalies each map'
        : 'Alch & go · Pick uncompleted Fate rewards and clear Atlas Anomalies'
    })
  }

  // 4.4 终极兜底安全网：扫描所有剩余未完成且仍未落位的挑战，按规则配置补齐落位，确保 40 项永无孤儿
  for (const ch of mergedResult.challenges) {
    if (ch.completed || coveredIndices.has(ch.index)) continue
    const rule = rulesIndex.byIndex.get(ch.index)
    const subIds = getSelectedSubIdsForCleanup(ch, rule)
    if (rule?.phaseGroup === 'quick_misc') {
      const step = {
        ...buildTargetEntry(ch, rule, { subIds, role: 'primary', rulesIndex, lang }),
        difficulty: rule.difficulty || 1,
        phaseGroup: rule.phaseGroup,
        synergyLinks: rule.synergyLinks || []
      }
      quickSteps.push(step)
      markCovered(step)
      continue
    }

    const target = buildTargetEntry(ch, rule, { subIds, role: 'primary', rulesIndex, lang })
    markCovered(target)
    const shouldBuildAtlas = needsAtlasPlanForCleanup(ch, rule, subIds, rulesIndex)
    const objectives = []
    if (shouldBuildAtlas) {
      if (rule?.atlasBinding?.strategyId) {
        const obj = buildAtlasObjectiveFromId(
          rule.atlasBinding.strategyId,
          100,
          rule.atlasBinding.variants,
          rule.atlasBinding.extraNodeIds || []
        )
        if (obj) objectives.push(obj)
      }
      for (const modId of rule?.atlasBinding?.secondaryModuleIds || []) {
        const obj = buildAtlasObjectiveFromId(modId, 80, rule.atlasBinding.variants, rule.atlasBinding.extraNodeIds || [])
        if (obj) objectives.push(obj)
      }
      if (objectives.length === 0) {
        const expObj = buildAtlasObjectiveFromId('explicit_mod_effect', 80)
        const susObj = buildAtlasObjectiveFromId('map_sustain', 60)
        if (expObj) objectives.push(expObj)
        if (susObj) objectives.push(susObj)
      }
    }

    const reqThread = shouldBuildAtlas && rule?.threadReq?.id
      ? [{ kind: 'fixed', id: rule.threadReq.id, count: rule.threadReq.minCount || 1 }]
      : []

    pushWave({
      id: `wave_cleanup_ch_${ch.index}`,
      stageType: 'challenge_cleanup',
      waveKind: shouldBuildAtlas ? 'mapping' : 'targeted',
      difficulty: rule?.difficulty || 3,
      titleCn: `专项收尾：#${ch.index} ${ch.titleCn}`,
      titleEn: `Dedicated Cleanup: #${ch.index} ${ch.titleEn}`,
      subtitleCn: rule?.tipCn || '集中收尾该项剩余进度',
      subtitleEn: rule?.tipEn || 'Focus on completing the remaining progress for this challenge',
      estimatedMaps: Math.max(1, estimateChallengeMaps(ch, rule)),
      targets: [target],
      objectives,
      threadSpecs: reqThread,
      influence: shouldBuildAtlas ? (rule?.influenceReq || 'any') : 'any',
      mapFilter: rule?.mapFilter || { minTier: 14, minAtlasDrops: 0, mapPool: 'red' },
      mapHintCn: rule?.tipCn || '按该挑战条件针对性清完剩余次数',
      mapHintEn: rule?.tipEn || 'Clear remaining progress for this challenge directly'
    })
  }

  // Step 5: 确定性阶段骨序 + 可选黏性保序 + 甜点合盘（同势力 + 核心 100% 不裁，组内 0 洗点，组间序列感知省洗点）
  const mappingDrafts = draftWaves.filter((w) => w.waveKind === 'mapping')
  const targetedDrafts = draftWaves
    .filter((w) => w.waveKind === 'targeted')
    .sort((a, b) => (a.difficulty || 3) - (b.difficulty || 3))

  const { orderedMapping } = orderMappingDraftsMinimizingRespec(
    mappingDrafts,
    atlasGraph,
    resolvedAtlasBudget,
    preferredWaveOrder
  )

  const { boardGroups, atlasPlanByWaveId, groupMetaByWaveId } = packAndSolveAtlasBoardGroups({
    orderedMapping,
    atlasGraph,
    budget: resolvedAtlasBudget,
    serverId,
    lang
  })

  // 以 orderedMapping / boardGroups 顺序为唯一真相（绝不在合盘后再按 difficulty 倒置方案组）；
  // earlyTargeted 仅插入在头部连续前期刷图波次之后，确保方案组序号 1,2,3... 单调递增且总洗点恒等。
  let leadingEarlyMappingCount = 0
  while (
    leadingEarlyMappingCount < orderedMapping.length &&
    (orderedMapping[leadingEarlyMappingCount].difficulty || 3) <= 2
  ) {
    leadingEarlyMappingCount += 1
  }
  const earlyTargeted = targetedDrafts.filter((w) => (w.difficulty || 3) <= 2)
  const endgameTargeted = targetedDrafts.filter((w) => (w.difficulty || 3) >= 3)

  const orderedDrafts = [
    ...orderedMapping.slice(0, leadingEarlyMappingCount),
    ...earlyTargeted,
    ...orderedMapping.slice(leadingEarlyMappingCount),
    ...endgameTargeted
  ]

  // Step 6: 为每个波次挂载所属方案组共享天赋盘、解析丝线/耗材并自动编译三段式执行指引（100% 覆盖主攻 + 全部顺带目标）
  const waves = []
  let prevMappingAllocated = null
  let prevMappingWaveId = null
  let mappingCounter = 0
  let targetedCounter = 0
  let totalRespecPoints = 0

  for (let idx = 0; idx < orderedDrafts.length; idx += 1) {
    const draft = orderedDrafts[idx]
    const isMapping = draft.waveKind === 'mapping' && draft.objectives.length > 0
    const atlasPlan = isMapping ? (atlasPlanByWaveId.get(draft.id) || null) : null
    const groupMeta = isMapping ? (groupMetaByWaveId.get(draft.id) || null) : null

    const resolvedSetup = resolveAtlasMapSetup({
      customMapSetup: {
        threads: draft.threadSpecs || [],
        extras: draft.extras || [],
        influence: draft.influence || 'any',
        mapHint: draft.mapHintCn || '',
        mapHintEn: draft.mapHintEn || draft.mapHintCn || ''
      },
      allocatedNodeIds: atlasPlan?.allocatedNodeIds || [],
      itemPrices,
      lang
    })

    // 白/黄图（minTier < 14）且本波次本身不要求势力时，并入共享盘不强行展示红/蓝王古灵势力（T1-T13 无法开古灵）
    const suppressEldritchOnLowTier =
      Number(draft.mapFilter?.minTier ?? 1) < 14 &&
      (draft.influence || 'any') === 'any' &&
      (resolvedSetup.influenceId === 'eater' || resolvedSetup.influenceId === 'exarch')

    const baseMapSetup = {
      ...resolvedSetup,
      ...(suppressEldritchOnLowTier
        ? {
            influenceId: 'any',
            influenceLabel: isEn ? 'Any Influence' : '任意势力'
          }
        : {}),
      minTier: draft.mapFilter?.minTier ?? 1,
      minAtlasDrops: draft.mapFilter?.minAtlasDrops ?? 0,
      mapPool: draft.mapFilter?.mapPool || 'any',
      mapPoolLabel:
        (lang === 'en' ? draft.mapFilter?.customPoolLabelEn : draft.mapFilter?.customPoolLabelCn) ||
        mapPoolLabel(draft.mapFilter?.mapPool || 'any', lang)
    }

    const { executionGuide, mapSetup } = compileWaveExecutionGuide({
      draft,
      mapSetup: baseMapSetup,
      rulesIndex,
      mergedByIndex,
      lang
    })

    let respecFromPrev = null
    let reusedFromPrev = null
    let fromWaveId = null
    let mappingOrder = null
    let targetedOrder = null

    if (isMapping) {
      mappingCounter += 1
      mappingOrder = mappingCounter
      if (atlasPlan) {
        if (prevMappingAllocated) {
          const currSet = new Set(atlasPlan.allocatedNodeIds)
          let reused = 0
          for (const nid of prevMappingAllocated) {
            if (currSet.has(nid)) reused += 1
          }
          reusedFromPrev = reused
          respecFromPrev = prevMappingAllocated.length - reused
          fromWaveId = prevMappingWaveId
          totalRespecPoints += respecFromPrev
        }
        prevMappingAllocated = atlasPlan.allocatedNodeIds
        prevMappingWaveId = draft.id
      }
    } else if (draft.waveKind === 'targeted') {
      targetedCounter += 1
      targetedOrder = targetedCounter
    }

    const perMapChaos = positiveFinite(mapSetup.totalChaos)
    const waveEstimatedChaos = perMapChaos !== null && draft.estimatedMaps > 0
      ? Number((perMapChaos * draft.estimatedMaps).toFixed(2))
      : null

    const waveObj = {
      id: draft.id,
      order: idx + 1,
      stageType: draft.stageType,
      waveKind: isMapping ? 'mapping' : 'targeted',
      mappingOrder,
      targetedOrder,
      boardGroupId: groupMeta?.boardGroupId || null,
      boardOrder: groupMeta?.boardOrder || null,
      indexInBoard: groupMeta ? groupMeta.indexInBoard : null,
      sharedAtlasBoard: Boolean(groupMeta?.sharedAtlasBoard),
      sameBoardAsPrev: Boolean(groupMeta?.sameBoardAsPrev),
      difficulty: draft.difficulty,
      titleCn: draft.titleCn,
      titleEn: draft.titleEn,
      title: isEn ? draft.titleEn : draft.titleCn,
      subtitleCn: draft.subtitleCn,
      subtitleEn: draft.subtitleEn,
      subtitle: isEn ? draft.subtitleEn : draft.subtitleCn,
      estimatedMaps: draft.estimatedMaps,
      perMapChaos,
      waveEstimatedChaos,
      respecFromPrev,
      reusedFromPrev,
      prevMappingWaveId: fromWaveId,
      completed: false,
      isCurrentActive: false,
      pendingSynergyCount: 0,
      targets: draft.targets,
      atlasOverlap: draft.atlasOverlap || null,
      atlasPlan,
      mapFilter: draft.mapFilter ? deepCloneJson(draft.mapFilter) : null,
      mapHintCn: draft.mapHintCn || '',
      mapHintEn: draft.mapHintEn || '',
      mapSetup,
      executionGuide
    }

    waves.push(waveObj)
    if (groupMeta?.groupObj) {
      groupMeta.groupObj.waves.push(waveObj)
    }
  }

  const firstActiveFreshWave = waves.find((w) => w.waveKind === 'mapping') || waves[0] || null
  if (firstActiveFreshWave) firstActiveFreshWave.isCurrentActive = true
  for (const g of boardGroups) {
    g.completed = false
    g.completedWaveCount = 0
    g.totalWaveCount = g.waves.length
    g.isCurrentActive = Boolean(firstActiveFreshWave && g.id === firstActiveFreshWave.boardGroupId)
  }

  const estimatedTotalMaps = waves.reduce((sum, w) => sum + (w.estimatedMaps || 0), 0)
  const pricedWaves = waves.filter((w) => positiveFinite(w.waveEstimatedChaos) !== null)
  const totalEstimatedThreadChaos = pricedWaves.length > 0
    ? Number(pricedWaves.reduce((sum, w) => sum + w.waveEstimatedChaos, 0).toFixed(2))
    : null

  const selectedChoices = Object.fromEntries(selectedByChallenge.entries())

  return {
    patch: catalog?.patch || rules?.patch || '3.30',
    leagueId: catalog?.leagueId || rules?.leagueId || 'Covens',
    seasonCn: catalog?.seasonCn || '巫会',
    seasonEn: catalog?.seasonEn || 'Covens',
    isLockedSnapshot: false,
    summary: {
      totalChallenges: mergedResult.totalChallenges,
      completedChallenges: mergedResult.completedChallenges,
      remainingChallenges: Math.max(0, mergedResult.totalChallenges - mergedResult.completedChallenges),
      resolvedAtlasBudget,
      budgetSource,
      lockedAtlasBudget: resolvedAtlasBudget,
      lockedBudgetSource: budgetSource,
      quickStepCount: quickSteps.length,
      uncoveredCount: 0,
      waveCount: waves.length,
      boardGroupCount: boardGroups.length,
      completedBoardGroupCount: 0,
      mappingWaveCount: mappingCounter,
      completedMappingWaveCount: 0,
      targetedWaveCount: targetedCounter,
      completedTargetedWaveCount: 0,
      totalRespecPoints,
      estimatedTotalMaps,
      estimatedSoloMaps,
      savedMaps: Math.max(0, estimatedSoloMaps - estimatedTotalMaps),
      totalEstimatedThreadChaos
    },
    challenges: mergedResult.challenges,
    selectedChoices,
    quickSteps,
    uncoveredTargets: [],
    boardGroups,
    waves
  }
}
