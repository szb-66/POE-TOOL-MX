import {
  ADVISOR_OBJECTIVES,
  computeEffectiveMinionSurvPct,
  normalizeObjective,
  resolveMinionScoreWeights
} from '../../../shared/pobAdvisor.js'
import { buildPostSwapSnapshot, detectHitApplicable } from './healthModel.js'
import { pobLocalizer } from './localizer.js'
import { resolveResistanceGuardContext } from './resistanceMechanics.js'
import { canonicalizeKeystoneName, resolveBuildMechanics } from './buildMechanics.js'

export const SYNERGY_SCORE_THRESHOLD = 5.0
export const SYNERGY_MECHANIC_PENALTY = 3.0

export const HARD_MECHANIC_KEYSTONES = Object.freeze({
  'Chaos Inoculation': {
    nameZh: '异灵之体（混沌免疫）',
    reason: '移除后失去混沌免疫且生命防御底层模型失效'
  },
  'Blood Magic': {
    nameZh: '祭血术',
    reason: '移除后失去生命施法底层模型'
  }
})

export const SOFT_SYNERGY_KEYSTONES = Object.freeze({
  'Divine Shield': {
    nameZh: '神威之盾',
    summary: '与心灵升华/护甲联动的受击物理抵消转持续回盾'
  },
  'Mind Over Matter': {
    nameZh: '心灵升华',
    summary: '魔力/护盾分摊受击伤害并与持续回复联动'
  },
  'Ghost Dance': {
    nameZh: '鬼舞',
    summary: '受击按闪避值瞬间回复能量护盾'
  },
  'Wicked Ward': {
    nameZh: '邪恶结界',
    summary: '能量护盾充能启动后 4 秒内不被伤害打断'
  },
  'Glancing Blows': {
    nameZh: '扫视一击',
    summary: '双倍格挡率并配合格挡回血/回盾机制'
  },
  'Vaal Pact': {
    nameZh: '瓦尔冥约',
    summary: '强化生命偷取回复模型'
  },
  "Zealot's Oath": {
    nameZh: '狂热誓言',
    summary: '生命秒回转化为能量护盾回复'
  },
  'Necromantic Aegis': {
    nameZh: '灵能神盾',
    summary: '将盾牌属性全额赋予召唤生物'
  },
  'Minion Instability': {
    nameZh: '召唤物不稳定',
    summary: '召唤物低血自爆核心伤害机制'
  },
  'Unwavering Stance': {
    nameZh: '烈士意志',
    summary: '免疫晕眩以保障施法与走位连续性'
  },
  'Elemental Overload': {
    nameZh: '元素超载',
    summary: '暴击触发 40% 更多元素伤害'
  },
  'Elemental Equilibrium': {
    nameZh: '元素之相',
    summary: '异元素击中触发元素曝晒降抗'
  },
  'Pain Attunement': {
    nameZh: '苦痛灵曲',
    summary: '低血状态 30% 更多法术伤害'
  },
  'Eldritch Battery': {
    nameZh: '异能魔力',
    summary: '能量护盾覆盖魔力消耗（常与心灵升华/满保留联动）'
  }
})

export const DISRUPTIVE_ADD_KEYSTONES = Object.freeze({
  'Crimson Dance': { nameZh: '玫红之舞', reason: '改变流血叠加与单次伤害机制，大幅削弱非堆层流血构筑' },
  Acrobatics: { nameZh: '移形换影', reason: '将法术压制转为法术躲避，破坏稳定 100% 法压减伤' },
  'Unwavering Stance': { nameZh: '烈士意志', reason: '完全移除闪避能力，破坏闪避/鬼舞防线' },
  'Resolute Technique': { nameZh: '必中', reason: '完全禁止暴击，颠覆暴击与元素超载流派' },
  'Avatar of Fire': { nameZh: '火之化身', reason: '禁止造成非火焰伤害，直接废掉冰/电/混沌/物理流派' },
  'Chaos Inoculation': { nameZh: '异灵之体（混沌免疫）', reason: '强制将最大生命降为 1，非纯盾构筑点亮即暴毙' },
  'Blood Magic': { nameZh: '祭血术', reason: '移除全部魔力改为耗血施法，直接破坏魔力光环体系' },
  'Eldritch Battery': { nameZh: '异能魔力', reason: '能量护盾不再保护生命，彻底改变生存与蓝耗模型' },
  'Ancestral Bond': { nameZh: '先祖魂约', reason: '角色自身技能无法造成伤害，仅适用于纯图腾流派' },
  'Supreme Ego': { nameZh: '至高自我', reason: '限制仅能开启一个永久光环，破坏多光环体系' },
  'Point Blank': { nameZh: '零点射击', reason: '远距离投射物大幅降伤，显著改变输出距离手感' },
  'Iron Reflexes': { nameZh: '霸体', reason: '将全部闪避转为护甲，彻底改变防御模型与鬼舞联动' },
  'Ghost Reaver': { nameZh: '幽灵掠夺', reason: '将生命偷取转为护盾偷取并减半护盾充能率' },
  'Vaal Pact': { nameZh: '瓦尔冥约', reason: '禁用生命秒回与药水回复，极大增加持续伤与空档风险' },
  "Zealot's Oath": { nameZh: '狂热誓言', reason: '生命秒回改作用于护盾，导致生命失去秒回续航' },
  Solipsism: { nameZh: '唯我论', reason: '显著降低智慧提供的能量护盾加成' },
  Magebane: { nameZh: '法师克星', reason: '移除敏捷带来的闪避加成，改变属性收益模型' },
  'Necromantic Aegis': { nameZh: '灵能神盾', reason: '自身失去全部盾牌防御属性，大幅降低角色坦度' },
  'Minion Instability': { nameZh: '召唤物不稳定', reason: '召唤物低血自爆，改变常规召唤物存活机制' },
  'Elemental Equilibrium': { nameZh: '元素之相', reason: '击中元素反而提高敌人同系抗性，易造成负收益' },
  'Glancing Blows': { nameZh: '扫视一击', reason: '格挡时仍承受 65% 伤害，缺少格挡回复时极易猝死' },
  'Precise Technique': { nameZh: '精确技艺', reason: '完全禁止暴击且依赖命中高于最大生命' },
  'Arrow Dancing': { nameZh: '箭矢闪避', reason: '大幅降低近战攻击闪避率' },
  'Mind Over Matter': { nameZh: '心灵升华', reason: '受击扣魔力，易导致卡蓝无法施放技能' },
  'The Agnostic': { nameZh: '不可知论', reason: '强制将最大能量护盾归零并持续消耗魔力' },
  'Wicked Ward': { nameZh: '邪恶结界', reason: '大幅降低生命与护盾的偷取/秒回回复速率' },
  'Eternal Youth': { nameZh: '青春永驻', reason: '大幅降低生命秒回与偷取速率' },
  'Divine Shield': { nameZh: '神威之盾', reason: '护盾上限受护甲限制，易破坏纯护盾构筑' },
  'Ghost Dance': { nameZh: '鬼舞', reason: '护盾上限受闪避限制，易破坏低闪避高盾构筑' },
  'Perfect Agony': { nameZh: '完美苦痛', reason: '非异常伤害归零，彻底改变输出模型' },
  'Versatile Combatant': { nameZh: '全能斗士', reason: '降低最大攻击与法术格挡上限' },
  'Wind Dancer': { nameZh: '风舞者', reason: '受击后承受更高攻击伤害' },
  'Imbalanced Guard': { nameZh: '失衡护卫', reason: '降低物理伤害减免上限' },
  'Lethe Shade': { nameZh: '遗忘之影', reason: '自身承受异常持续时间翻倍' },
  'Hex Master': { nameZh: '魔蛊大师', reason: '显著降低诅咒效果' },
  Runebinder: { nameZh: '符文绑定者', reason: '限制烙印与图腾协同机制' },
  'Mortal Conviction': { nameZh: '必死信念', reason: '限制仅能开启一个非旗帜光环' },
  Conduit: { nameZh: '导雷', reason: '组队充能球共享基石，单人无收益' },
  // Timeless Jewel converted keystones (Glorious Vanity / Lethal Pride / Brutal Restraint / Militant Faith / Elegant Hubris / Heroic Tragedy / Abyss)
  'Divine Flesh': { nameZh: '神圣血肉', reason: '全部伤害穿透能量护盾且强制依赖高混沌抗性上限，破坏护盾体系' },
  'Immortal Ambition': { nameZh: '不朽野望', reason: '能量护盾初始归零、禁止充能回复并持续衰减，破坏护盾防御模型' },
  'Corrupted Soul': { nameZh: '腐化之魂', reason: '50% 非混沌伤害穿透能量护盾，纯盾/低血构筑点亮即暴毙' },
  'Strength of Blood': { nameZh: '血之力量', reason: '禁用非瞬回生命偷取回复，直接破坏偷取续航模型' },
  'Tempered by War': { nameZh: '百战炼躯', reason: '冰霜与闪电抗性减半，未专门围绕火转伤构筑时极易暴毙' },
  Chainbreaker: { nameZh: '破链者', reason: '禁用魔力秒回并使技能额外消耗怒气，破坏常规施法/攻击循环' },
  'The Traitor': { nameZh: '背叛者', reason: '仅对空置药剂槽生效，常规满药剂构筑无收益且易误导加点' },
  'Dance with Death': { nameZh: '与死共舞', reason: '直接禁用头盔装备槽，破坏整套装备与技能孔位' },
  'Second Sight': { nameZh: '先见之明', reason: '使角色常驻致盲，显著降低命中与闪避防御' },
  Transcendence: { nameZh: '超然', reason: '全元素抗性上限 -15% 且护甲不再减免物理伤害，颠覆防御模型' },
  'Inner Conviction': { nameZh: '内在信念', reason: '将狂怒球获取转为暴击球，破坏依赖绿球的攻速/增伤机制' },
  'Power of Purpose': { nameZh: '意志之力', reason: '将 80% 最大魔力转为护甲，直接摧毁光环保留与魔力池' },
  'Supreme Decadence': { nameZh: '至高堕落', reason: '生命药剂回复降低 30%，削弱生命急救能力' },
  'Supreme Grandstanding': { nameZh: '至高夸耀', reason: '与附近敌人共享充能球并使敌人受击获球，显著提升猝死风险' },
  'Supreme Ostentation': { nameZh: '至高炫耀', reason: '移除全部力量/敏捷/智慧的固有生命/命中/闪避/魔力/护盾加成' },
  'Black Scythe Training': { nameZh: '黑镰训练', reason: '清空全部能量护盾并改用结界替代护甲与闪避，彻底颠覆防御体系' },
  'Celestial Mathematics': { nameZh: '天体数学', reason: '主动使用非引导攻击即击碎结界，破坏结界防御循环' },
  'The Unbreaking Circle': { nameZh: '不破之环', reason: '结界总量降低 40%，仅适用于特定不破结界构筑' },
  'Overwhelming Hate': { nameZh: '压倒性仇恨', reason: '直接降低 20% 更多最大生命，极大增加暴毙风险' },
  'Weighted Exchange': { nameZh: '权衡交换', reason: '承受非暴击伤害提高 15%，常规刷图承伤显著恶化' },
  'Reconstructed Essence': { nameZh: '重构精华', reason: '回溯恢复速率减半，削弱回溯续航模型' },
  'The Loyal Few': { nameZh: '忠诚之众', reason: '将灵体/魔侍/魔卫上限强行锁为 1，直接摧毁常规召唤流派' }
})

const HARD_KEYSTONE_LOOKUP = new Map(
  Object.keys(HARD_MECHANIC_KEYSTONES).map(name => [name.toLowerCase(), name])
)

const SOFT_SYNERGY_LOOKUP = new Map(
  Object.keys(SOFT_SYNERGY_KEYSTONES).map(name => [name.toLowerCase(), name])
)

const DISRUPTIVE_ADD_LOOKUP = new Map(
  Object.keys(DISRUPTIVE_ADD_KEYSTONES).map(name => [name.toLowerCase(), name])
)

let activeDisruptiveAddPatchFingerprint = ''
let activeDisruptiveAddMap = buildDisruptiveAddMap()

function buildDisruptiveAddMap(patch = null) {
  const map = new Map()
  for (const [name, meta] of Object.entries(DISRUPTIVE_ADD_KEYSTONES)) {
    map.set(name.toLowerCase(), { canonicalName: name, nameZh: meta.nameZh, reason: meta.reason })
  }
  if (patch && typeof patch === 'object') {
    if (Array.isArray(patch.remove)) {
      for (const raw of patch.remove) {
        const key = String(raw || '').trim().toLowerCase()
        if (key) map.delete(key)
      }
    }
    if (patch.add && typeof patch.add === 'object') {
      for (const [rawKey, entry] of Object.entries(patch.add)) {
        const key = String(rawKey || '').trim().toLowerCase()
        if (!key) continue
        if (entry && typeof entry === 'object') {
          const canonicalName = String(entry.name || rawKey).trim()
          const nameZh = String(entry.nameZh || canonicalName).trim()
          const reason = String(entry.reason || '云端规则标记的颠覆性基石，禁止自动顺路新增').trim()
          map.set(key, { canonicalName, nameZh, reason })
        } else if (typeof entry === 'string' && entry.trim()) {
          const canonicalName = String(rawKey).trim()
          map.set(key, { canonicalName, nameZh: canonicalName, reason: entry.trim() })
        }
      }
    }
  }
  return map
}

export function applyAdvisorConstraintPatches(disruptiveAddPatch = null, fingerprint = '') {
  if (fingerprint && fingerprint === activeDisruptiveAddPatchFingerprint) return false
  activeDisruptiveAddPatchFingerprint = String(fingerprint || '')
  activeDisruptiveAddMap = buildDisruptiveAddMap(disruptiveAddPatch)
  return true
}

export function resetAdvisorConstraintPatches() {
  activeDisruptiveAddPatchFingerprint = ''
  activeDisruptiveAddMap = buildDisruptiveAddMap()
}

export function getActiveDisruptiveAddKeystones() {
  return new Map(activeDisruptiveAddMap)
}

function collectKeystoneSet(metrics) {
  const set = new Set()
  if (Array.isArray(metrics?.allocatedKeystones)) {
    for (const raw of metrics.allocatedKeystones) {
      const canon = canonicalizeKeystoneName(raw)
      if (canon) set.add(canon.toLowerCase())
    }
  }
  const bm = resolveBuildMechanics(metrics)
  for (const ks of bm.allocatedKeystones || []) {
    if (ks) set.add(String(ks).toLowerCase())
  }
  if (bm.chaosInoculation) set.add('chaos inoculation')
  if (bm.bloodMagic) set.add('blood magic')
  if (bm.eldritchBattery) set.add('eldritch battery')
  return set
}

function computeEffectiveCastPool(metrics, hasEB, hasBM = null) {
  if (!metrics) return 0
  const isBM = hasBM != null ? Boolean(hasBM) : Boolean(resolveBuildMechanics(metrics).bloodMagic)
  if (isBM) {
    if (metrics.lifeUnreserved != null && Number.isFinite(Number(metrics.lifeUnreserved))) {
      return Number(metrics.lifeUnreserved)
    }
    if (metrics.effectiveCastPool != null && Number.isFinite(Number(metrics.effectiveCastPool))) {
      return Number(metrics.effectiveCastPool)
    }
    return Number(metrics.life) || 0
  }
  if (hasEB) {
    const manaUnres = Number(metrics.manaUnreserved) || 0
    const es = Number(metrics.energyShield) || 0
    if (metrics.manaUnreserved != null || metrics.energyShield != null) {
      return manaUnres + es
    }
    if (metrics.effectiveCastPool != null && Number.isFinite(Number(metrics.effectiveCastPool))) {
      return Number(metrics.effectiveCastPool)
    }
    return 0
  }
  if (metrics.manaUnreserved != null && Number.isFinite(Number(metrics.manaUnreserved))) {
    return Number(metrics.manaUnreserved)
  }
  if (metrics.effectiveCastPool != null && Number.isFinite(Number(metrics.effectiveCastPool))) {
    return Number(metrics.effectiveCastPool)
  }
  return 0
}

function safeFiniteNumber(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function computeEffectiveEhpPct(delta) {
  const rawEhpPct = safeFiniteNumber(delta?.ehpPct, 0)
  const hasMaxHit = delta?.physMaxHitPct != null || delta?.eleMaxHitPct != null
  if (delta?.ehpAsymptotic === true && hasMaxHit) {
    const physPct = safeFiniteNumber(delta?.physMaxHitPct, 0)
    const elePct = safeFiniteNumber(delta?.eleMaxHitPct, 0)
    const chaosPct = delta?.chaosMaxHitPct != null ? safeFiniteNumber(delta.chaosMaxHitPct, 0) : 0
    if (rawEhpPct < 0) {
      const worstMaxHitLoss = Math.min(physPct, elePct, chaosPct, 0)
      const avoidanceLoss =
        Math.min(0, safeFiniteNumber(delta?.suppressionDiff, 0)) * 0.3 +
        Math.min(0, safeFiniteNumber(delta?.attackBlockDiff, 0)) * 0.8 +
        Math.min(0, safeFiniteNumber(delta?.spellBlockDiff, 0)) * 0.8
      const ehpResidual = rawEhpPct >= -35 ? (rawEhpPct * 0.08) : (-2.8 + (rawEhpPct + 35) * 0.25)
      const anchor = Math.max(-80, Math.min(0, worstMaxHitLoss * 1.5 + avoidanceLoss + ehpResidual))
      return Math.max(rawEhpPct, anchor)
    }
    if (rawEhpPct > 0) {
      const maxHitGain = Math.max(physPct, elePct, 0)
      const avoidanceGain =
        Math.max(0, safeFiniteNumber(delta?.suppressionDiff, 0)) * 0.3 +
        Math.max(0, safeFiniteNumber(delta?.attackBlockDiff, 0)) * 0.8 +
        Math.max(0, safeFiniteNumber(delta?.spellBlockDiff, 0)) * 0.8
      const ehpResidual = rawEhpPct <= 35 ? (rawEhpPct * 0.08) : (2.8 + (rawEhpPct - 35) * 0.05)
      const anchor = Math.min(80, Math.max(0, maxHitGain * 1.5 + avoidanceGain + ehpResidual))
      return Math.min(rawEhpPct, anchor)
    }
    return 0
  }
  if (rawEhpPct <= 0) return rawEhpPct
  if (hasMaxHit) {
    const maxHitGain = Math.max(
      safeFiniteNumber(delta?.physMaxHitPct, 0),
      safeFiniteNumber(delta?.eleMaxHitPct, 0),
      0
    )
    // Smoothly cap asymptotic EHP spikes (e.g. Aegis Aurora / recovery-on-block near block cap)
    // where TotalEHP jumps sharply while actual one-shot MaxHit barely changes.
    // Monotonic in both rawEhpPct and maxHitGain (avoids the 30%/8% cliff inversion).
    const maxHitAnchoredCap = Math.min(80, 15 + maxHitGain * 1.5)
    return Math.min(rawEhpPct, maxHitAnchoredCap)
  }
  return Math.min(rawEhpPct, 80)
}

export function annotateAsymptoticEhpDelta(delta, before = null, after = null) {
  if (!delta || typeof delta !== 'object') return delta
  const out = { ...delta }
  if (out.attackBlockDiff == null && before && after) {
    out.attackBlockDiff = safeFiniteNumber(after.attackBlockChance, 0) - safeFiniteNumber(before.attackBlockChance, 0)
  }
  if (out.spellBlockDiff == null && before && after) {
    out.spellBlockDiff = safeFiniteNumber(after.spellBlockChance, 0) - safeFiniteNumber(before.spellBlockChance, 0)
  }
  if (
    out.chaosMaxHitPct == null &&
    before &&
    after &&
    !before.chaosInoculation &&
    !after.chaosInoculation &&
    !before.chaosMaxHitInfinite &&
    !after.chaosMaxHitInfinite &&
    safeFiniteNumber(before.chaosMaxHit, 0) > 0
  ) {
    const bChaos = safeFiniteNumber(before.chaosMaxHit, 0)
    const aChaos = safeFiniteNumber(after.chaosMaxHit, 0)
    out.chaosMaxHitPct = (aChaos - bChaos) / bChaos * 100
  }
  if (before && after) {
    const bEle = (
      safeFiniteNumber(before.fireMaxHit, 0) +
      safeFiniteNumber(before.coldMaxHit, 0) +
      safeFiniteNumber(before.lightningMaxHit, 0)
    ) / 3
    const aEle = (
      safeFiniteNumber(after.fireMaxHit, 0) +
      safeFiniteNumber(after.coldMaxHit, 0) +
      safeFiniteNumber(after.lightningMaxHit, 0)
    ) / 3
    const bRef = Math.max(
      safeFiniteNumber(before.physMaxHit, 0),
      bEle,
      safeFiniteNumber(before.life, 0) + safeFiniteNumber(before.energyShield, 0)
    )
    const aRef = Math.max(
      safeFiniteNumber(after.physMaxHit, 0),
      aEle,
      safeFiniteNumber(after.life, 0) + safeFiniteNumber(after.energyShield, 0)
    )
    if (bRef > 0 || aRef > 0) {
      const bInf = bRef > 0 ? safeFiniteNumber(before.ehp, 0) / bRef : 0
      const aInf = aRef > 0 ? safeFiniteNumber(after.ehp, 0) / aRef : 0
      const rawEhpPct = safeFiniteNumber(out.ehpPct, 0)
      out.ehpInflationRatio = Number(Math.max(bInf, aInf).toFixed(2))
      if (rawEhpPct < 0) {
        out.ehpAsymptotic = bInf >= 15 && aInf >= 15
      } else if (rawEhpPct > 0) {
        out.ehpAsymptotic = aInf >= 15
      } else {
        out.ehpAsymptotic = bInf >= 15 && aInf >= 15
      }
    }
  }
  out.effectiveEhpPct = Number(computeEffectiveEhpPct(out).toFixed(2))
  return out
}

export function scoreDelta(delta, objective = 'balanced', before = null, after = null) {
  const normObj = normalizeObjective(objective)
  const dpsPct = Number(delta?.dpsPct) || 0
  const effectiveEhpPct = computeEffectiveEhpPct(delta)
  if (delta?.minionSurvivalActive === true) {
    const w = resolveMinionScoreWeights(normObj, delta?.minionFragile === true)
    const minionSurvPct = computeEffectiveMinionSurvPct(delta, before, after)
    return Number((dpsPct * w.dpsWeight + effectiveEhpPct * w.ehpWeight + minionSurvPct * w.minionWeight).toFixed(2))
  }
  const pref = ADVISOR_OBJECTIVES[normObj]
  return Number((dpsPct * pref.dpsWeight + effectiveEhpPct * pref.ehpWeight).toFixed(2))
}

export function evaluateConstraints({
  before = {},
  after = {},
  delta = {},
  slotInfo = null,
  isReferenceReplacement = false,
  isTradeUpgrade = false,
  allowUniqueReplacement = null,
  removedSynergyKeystones = null,
  options = {},
  preferences = {}
} = {}) {
  const violations = []
  const warnings = []
  const unlocked = new Set(preferences.unlockedUniqueSlots || [])

  // 1. Unique slot policy:
  //    - Trade upgrades, reference replacements, unlocked slots, or explicit allowUniqueReplacement
  //      are NOT hard-blocked by UNIQUE_LOCKED; if slotInfo.hasUniqueMechanic is true, emit a risk warning.
  //    - Otherwise keep UNIQUE_LOCKED for backwards compatibility with callers enforcing strict unique locks.
  const canReplaceUnique = allowUniqueReplacement != null
    ? Boolean(allowUniqueReplacement)
    : Boolean(
        options?.allowUniqueReplacement ||
        isReferenceReplacement ||
        isTradeUpgrade ||
        unlocked.has(slotInfo?.slotName)
      )

  if (slotInfo?.isUnique) {
    if (!canReplaceUnique) {
      violations.push({
        code: 'UNIQUE_LOCKED',
        message: `${slotInfo.slotName} 为暗金装备「${slotInfo.name || slotInfo.baseName}」，默认锁定以防破坏核心机制（可手动解锁）`
      })
    } else if (slotInfo.hasUniqueMechanic && !isReferenceReplacement) {
      const displayName = slotInfo.name || slotInfo.baseName || slotInfo.slotName
      const reasonText = slotInfo.uniqueMechanicReason ? `（${slotInfo.uniqueMechanicReason}）` : ''
      warnings.push(`替换核心机制暗金「${displayName}」${reasonText}可能改变构筑运转手感，请核对机制影响`)
    }
  }

  // 2. Attribute requirements guard
  const attrChecks = [
    ['力量', after.str, after.reqStr, before.str, before.reqStr],
    ['敏捷', after.dex, after.reqDex, before.dex, before.reqDex],
    ['智慧', after.int, after.reqInt, before.int, before.reqInt]
  ]
  for (const [label, aVal, aReq, bVal, bReq] of attrChecks) {
    if (aVal < aReq && (bVal >= bReq || (aReq - aVal) > (bReq - bVal))) {
      violations.push({
        code: 'ATTR_DEFICIT',
        message: `${label}不足：缺 ${Math.ceil(aReq - aVal)} 点（${Math.floor(aVal)}/${Math.ceil(aReq)}）`
      })
    }
  }

  // 3. Elemental resistance cap guard (re-evaluate exemption on post-change `after`; intercept lost exemptions)
  const resGuard = resolveResistanceGuardContext(before, after, options)
  const resChecks = [
    ['火抗', before.fireRes, before.fireResMax || 75, after.fireRes, after.fireResMax || 75, resGuard.beforeExemptFire, resGuard.exemptFire],
    ['冰抗', before.coldRes, before.coldResMax || 75, after.coldRes, after.coldResMax || 75, resGuard.beforeExemptCold, resGuard.exemptCold],
    ['闪抗', before.lightningRes, before.lightningResMax || 75, after.lightningRes, after.lightningResMax || 75, resGuard.beforeExemptLightning, resGuard.exemptLightning]
  ]
  for (const [label, bVal, bMax, aVal, aMax, beforeExempt, afterExempt] of resChecks) {
    if (afterExempt) continue
    if (beforeExempt) {
      if (aVal < aMax - 0.5) {
        violations.push({
          code: 'RES_UNCAP',
          message: `失去抗性豁免机制后${label}未达上限（${Math.round(aVal)}% / ${Math.round(aMax)}%，缺 ${Math.ceil(aMax - aVal)}%）`
        })
      }
      continue
    }
    if (bVal >= bMax - 0.5 && aVal < aMax - 0.5) {
      violations.push({
        code: 'RES_UNCAP',
        message: `${label}跌破上限（${Math.round(aVal)}% / ${Math.round(aMax)}%，缺 ${Math.ceil(aMax - aVal)}%）`
      })
    } else if (bVal < bMax - 0.5 && aVal < bVal - 3) {
      violations.push({
        code: 'RES_DROP',
        message: `${label}进一步下降 ${Math.round(bVal - aVal)}%`
      })
    }
  }
  if (resGuard.doryaniPrototype && Number(after.lightningRes) > Number(before.lightningRes) + 15) {
    warnings.push(`多里亚尼原型生效中：该方案使闪电抗性上升 ${Math.round(after.lightningRes - before.lightningRes)}%，可能削弱附近敌人降电抗收益`)
  }

  // 4. Chaos resistance guard (skip only when post-change `after` remains exempted; intercept lost exemption)
  if (!resGuard.exemptChaos && !after.chaosInoculation) {
    const beforeChaosMax = Number(before.chaosResMax) || 75
    const afterChaosMax = Number(after.chaosResMax) || 75
    if (resGuard.beforeExemptChaos && !before.chaosInoculation) {
      if (after.chaosRes < 0 || (resGuard.afterDivineFlesh && after.chaosRes < afterChaosMax - 0.5)) {
        violations.push({
          code: 'CHAOS_RES_UNCAP',
          message: `失去混沌抗性豁免机制后混沌抗性不足（${Math.round(after.chaosRes)}%）`
        })
      } else if (after.chaosRes < 40) {
        warnings.push(`失去混沌抗性豁免机制后混沌抗性偏低（当前 ${Math.round(after.chaosRes)}%）`)
      }
    } else if (!before.chaosInoculation) {
      if (before.chaosRes >= beforeChaosMax - 0.5 && after.chaosRes < afterChaosMax - 0.5) {
        violations.push({
          code: 'CHAOS_RES_UNCAP',
          message: `混沌抗性跌破上限（${Math.round(after.chaosRes)}% / ${Math.round(afterChaosMax)}%）`
        })
      } else if (after.chaosRes < before.chaosRes - 8) {
        warnings.push(`混沌抗性下降 ${Math.round(before.chaosRes - after.chaosRes)}%（当前 ${Math.round(after.chaosRes)}%）`)
      }
    }
  }

  // 5. Mana / Life reservation & effective cast pool guard (fixes Eldritch Battery removal loophole)
  const beforeMech = resolveBuildMechanics(before)
  const afterMech = resolveBuildMechanics(after)
  const beforeKeystones = collectKeystoneSet(before)
  const afterKeystones = collectKeystoneSet(after)
  const beforeHasEB = beforeMech.eldritchBattery || beforeKeystones.has('eldritch battery')
  const afterHasEB = afterMech.eldritchBattery || afterKeystones.has('eldritch battery')
  const removedEB = beforeHasEB && !afterHasEB
  const beforeHasBM = Boolean(beforeMech.bloodMagic)
  const afterHasBM = Boolean(afterMech.bloodMagic)

  const beforeCastPool = computeEffectiveCastPool(before, beforeHasEB, beforeHasBM)
  const afterCastPool = computeEffectiveCastPool(after, afterHasEB, afterHasBM)
  const reqBeforeCost = Math.max(Number(before.manaCost) || 0, Number(before.maxActiveSkillManaCost) || 0)
  const reqAfterCost = Math.max(Number(after.manaCost) || 0, Number(after.maxActiveSkillManaCost) || 0)

  const beforeManaKnown = before.manaUnreservedKnown !== false && before.manaUnreserved != null && Number.isFinite(Number(before.manaUnreserved))
  const afterManaKnown = after.manaUnreservedKnown !== false && after.manaUnreserved != null && Number.isFinite(Number(after.manaUnreserved))
  const beforeCastPoolVerified = beforeHasBM || beforeHasEB || beforeManaKnown
  const afterCastPoolVerified = afterHasBM || afterHasEB || afterManaKnown

  // Confirmed infeasible after-state MUST NOT be masked by unknown before-state;
  // preserve true unknown after, legal exceptions (Blood Magic / EB / 0 cost), and existing-deficit semantics
  // (including already-over-reserved builds where +max Mana scales negative unreserved mana at unchanged reserve %).
  const bManaVal = Number(before.manaUnreserved) || 0
  const aManaVal = Number(after.manaUnreserved) || 0
  const overReserved = Boolean(
    !afterHasBM &&
    afterManaKnown &&
    aManaVal < 0 &&
    (!beforeManaKnown || bManaVal >= 0)
  )
  if (overReserved) {
    violations.push({
      code: 'MANA_OVER_RESERVED',
      message: `魔力保留爆负（剩余 ${Math.round(after.manaUnreserved)}）`
    })
  }

  let manaInsufficientTriggered = false
  if (!afterHasBM && !afterCastPoolVerified && reqAfterCost > 0) {
    warnings.push('换后未保留魔力字段缺失，无法核验施法蓝量是否满足技能消耗')
  } else if (
    !afterHasBM &&
    afterCastPoolVerified &&
    reqAfterCost > 0 &&
    afterCastPool < reqAfterCost &&
    (
      !beforeCastPoolVerified ||
      beforeCastPool >= reqBeforeCost ||
      beforeHasEB ||
      (bManaVal >= 0 && aManaVal >= 0 && (reqAfterCost - afterCastPool) > (reqBeforeCost - beforeCastPool))
    ) &&
    (!overReserved || removedEB)
  ) {
    manaInsufficientTriggered = true
    violations.push({
      code: 'MANA_INSUFFICIENT',
      message: removedEB
        ? `移除异能魔力后，剩余魔力（${Math.round(after.manaUnreserved || 0)}）不足以施放技能（需 ${Math.round(reqAfterCost)}）`
        : `可用施法资源不足（${Math.round(afterCastPool)} < ${Math.round(reqAfterCost)}）`
    })
  }

  // 6. Layer 1 Hard Mechanic Integrity Guard (CI / Blood Magic removal, Precise Technique break)
  for (const [lowerName, canonicalName] of HARD_KEYSTONE_LOOKUP.entries()) {
    if (beforeKeystones.has(lowerName) && !afterKeystones.has(lowerName)) {
      const meta = HARD_MECHANIC_KEYSTONES[canonicalName]
      violations.push({
        code: 'HARD_MECHANIC_BROKEN',
        keystone: canonicalName,
        message: `禁止移除核心运转基石「${meta.nameZh}（${canonicalName}）」：${meta.reason}`
      })
    }
  }
  if (beforeMech.preciseTechnique) {
    const bAcc = safeFiniteNumber(before.accuracy, 0)
    const bLife = safeFiniteNumber(before.life, 0)
    const aAcc = safeFiniteNumber(after.accuracy, 0)
    const aLife = safeFiniteNumber(after.life, 0)
    if (bAcc > 0 && bLife > 0 && bAcc > bLife && aAcc > 0 && aLife > 0 && aAcc <= aLife) {
      violations.push({
        code: 'PRECISE_TECHNIQUE_BROKEN',
        message: `精确技艺条件被破坏：改动后命中（${Math.round(aAcc)}）不再高于最大生命（${Math.round(aLife)}），将失去 40% 更多攻击伤害`
      })
    }
  }

  // 6b. Forbid newly allocating disruptive build-altering keystones
  if (!isReferenceReplacement && !options?.allowDisruptiveKeystoneAdd) {
    const disruptiveMap = options?.disruptiveAddKeystones
      ? buildDisruptiveAddMap(options.disruptiveAddKeystones)
      : activeDisruptiveAddMap
    for (const [lowerName, meta] of disruptiveMap.entries()) {
      if (!beforeKeystones.has(lowerName) && afterKeystones.has(lowerName)) {
        violations.push({
          code: 'DISRUPTIVE_KEYSTONE_ADDED',
          keystone: meta.canonicalName,
          message: `禁止自动新增颠覆性基石「${meta.nameZh}（${meta.canonicalName}）」：${meta.reason}`
        })
      }
    }
  }

  // 6c. Sustain / Recovery Floor Guard (Net Life/ES/Mana Regen & Life/ES/Mana Leech)
  // Respect explicit *Known === false flags so unknown placeholder 0 is never treated as confirmed sustain collapse.
  // Also exempt irrelevant pool sustain regressions under The Agnostic / Divine Flesh / EB / Vaal Pact / Zealot's Oath.
  if (!isReferenceReplacement && !options?.ignoreSustain) {
    const skipLifeRegenGuard = Boolean(
      afterMech.chaosInoculation ||
      afterMech.vaalPact ||
      afterMech.zealotsOath ||
      afterMech.noLifeRegen
    )
    const skipEsSustainGuard = Boolean(
      afterMech.theAgnostic ||
      afterMech.divineFlesh ||
      afterMech.eldritchBattery ||
      afterMech.allDamageBypassesEs
    )
    const netLifeKnownBoth = before.netLifeRegenKnown !== false && after.netLifeRegenKnown !== false
    const hasNetLife = netLifeKnownBoth && before.netLifeRegen != null && after.netLifeRegen != null
    const hasLifeReg = netLifeKnownBoth && before.lifeRegen != null && after.lifeRegen != null
    if (!skipLifeRegenGuard && (hasNetLife || hasLifeReg)) {
      const bNetLife = Number(hasNetLife ? before.netLifeRegen : before.lifeRegen)
      const aNetLife = Number(hasNetLife ? after.netLifeRegen : after.lifeRegen)
      const bLifeReg = Number(hasLifeReg ? before.lifeRegen : bNetLife)
      const aLifeReg = Number(hasLifeReg ? after.lifeRegen : aNetLife)
      if (Number.isFinite(bNetLife) && Number.isFinite(aNetLife)) {
        const netDrop = bNetLife - aNetLife
        const regDrop = bLifeReg - aLifeReg
        if (bNetLife >= 5 && aNetLife < 0) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'netLifeRegen',
            message: `净生命秒回由正转负（${Math.round(bNetLife)}/s → ${Math.round(aNetLife)}/s），会破坏生命续航`
          })
        } else if (bNetLife >= 80 && aNetLife < bNetLife * 0.70 && netDrop >= 80) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'netLifeRegen',
            message: `净生命秒回断崖下跌（${Math.round(bNetLife)}/s → ${Math.round(aNetLife)}/s，损失 ${Math.round(netDrop)}/s）`
          })
        } else if (bLifeReg >= 200 && regDrop >= 300 && (regDrop >= bLifeReg * 0.07 || (bNetLife > 0 && netDrop >= bNetLife * 0.08))) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'lifeRegen',
            message: `核心生命秒回大幅下降（${Math.round(bLifeReg)}/s → ${Math.round(aLifeReg)}/s，损失 ${Math.round(regDrop)}/s）`
          })
        } else if (beforeHasBM && bLifeReg >= 100 && regDrop >= bLifeReg * 0.25 && regDrop >= 60) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'bloodMagicRegen',
            message: `血魔法构筑生命秒回大幅下降（${Math.round(bLifeReg)}/s → ${Math.round(aLifeReg)}/s）`
          })
        }
      }
    }

    if (!afterMech.chaosInoculation && before.lifeLeechRate != null && after.lifeLeechRate != null) {
      const bLL = Number(before.lifeLeechRate)
      const aLL = Number(after.lifeLeechRate)
      if (Number.isFinite(bLL) && Number.isFinite(aLL) && bLL >= 50 && (aLL <= 1 || (aLL < bLL * 0.50 && (bLL - aLL) >= 80))) {
        violations.push({
          code: 'SUSTAIN_REGRESSION',
          sustainType: 'lifeLeech',
          message: `生命偷取续航断崖下跌（${Math.round(bLL)}/s → ${Math.round(aLL)}/s）`
        })
      }
    }

    const netEsKnownBoth = before.netEsRegenKnown !== false && after.netEsRegenKnown !== false
    const hasNetEs = netEsKnownBoth && before.netEsRegen != null && after.netEsRegen != null
    const hasEsReg = netEsKnownBoth && before.esRegen != null && after.esRegen != null
    if (!skipEsSustainGuard && (hasNetEs || hasEsReg)) {
      const bNetEs = Number(hasNetEs ? before.netEsRegen : before.esRegen)
      const aNetEs = Number(hasNetEs ? after.netEsRegen : after.esRegen)
      const bEsReg = Number(hasEsReg ? before.esRegen : bNetEs)
      const aEsReg = Number(hasEsReg ? after.esRegen : aNetEs)
      if (Number.isFinite(bNetEs) && Number.isFinite(aNetEs)) {
        if (bNetEs >= 5 && aNetEs < 0) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'netEsRegen',
            message: `净护盾秒回由正转负（${Math.round(bNetEs)}/s → ${Math.round(aNetEs)}/s）`
          })
        } else if ((Number(before.energyShield) || 0) >= 1000 && bEsReg >= 100 && (bEsReg - aEsReg) >= 80 && aEsReg < bEsReg * 0.65) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'esRegen',
            message: `能量护盾秒回大幅下跌（${Math.round(bEsReg)}/s → ${Math.round(aEsReg)}/s）`
          })
        }
      }
    }

    if (!skipEsSustainGuard && before.esLeechRate != null && after.esLeechRate != null) {
      const bEsL = Number(before.esLeechRate)
      const aEsL = Number(after.esLeechRate)
      if (Number.isFinite(bEsL) && Number.isFinite(aEsL) && bEsL >= 50 && (aEsL <= 1 || (aEsL < bEsL * 0.50 && (bEsL - aEsL) >= 80))) {
        violations.push({
          code: 'SUSTAIN_REGRESSION',
          sustainType: 'esLeech',
          message: `能量护盾偷取续航断崖下跌（${Math.round(bEsL)}/s → ${Math.round(aEsL)}/s）`
        })
      }
    }

    if (!afterHasBM) {
      const hasNetMana = before.netManaRegen != null && after.netManaRegen != null
      const hasManaReg = before.manaRegen != null && after.manaRegen != null
      if (hasNetMana || hasManaReg) {
        const bNetM = Number(hasNetMana ? before.netManaRegen : before.manaRegen)
        const aNetM = Number(hasNetMana ? after.netManaRegen : after.manaRegen)
        if (Number.isFinite(bNetM) && Number.isFinite(aNetM)) {
          if (bNetM >= 10 && aNetM < 0) {
            violations.push({
              code: 'SUSTAIN_REGRESSION',
              sustainType: 'netManaRegen',
              message: `净魔力回复由正转负（${Math.round(bNetM)}/s → ${Math.round(aNetM)}/s）`
            })
          } else if ((Number(before.mana) || 0) >= 1500 && bNetM >= 100 && (bNetM - aNetM) >= 80 && aNetM < bNetM * 0.65) {
            violations.push({
              code: 'SUSTAIN_REGRESSION',
              sustainType: 'netManaRegen',
              message: `高蓝构筑魔力回复大幅下跌（${Math.round(bNetM)}/s → ${Math.round(aNetM)}/s）`
            })
          }
        }
      }
      if (before.manaLeechRate != null && after.manaLeechRate != null) {
        const bML = Number(before.manaLeechRate)
        const aML = Number(after.manaLeechRate)
        if (Number.isFinite(bML) && Number.isFinite(aML) && bML >= 20 && (aML <= 1 || (aML < bML * 0.45 && (bML - aML) >= 30))) {
          violations.push({
            code: 'SUSTAIN_REGRESSION',
            sustainType: 'manaLeech',
            message: `魔力偷取续航断崖下跌（${Math.round(bML)}/s → ${Math.round(aML)}/s）`
          })
        }
      }
    }
  }

  // 7. Accuracy / Spell Suppression cap guard (unified with healthModel.detectHitApplicable)
  const isMercCarry = before.activeDpsField === 'MercenaryDPS' || after.activeDpsField === 'MercenaryDPS'
  const hitKnownBoth = before.hitChanceKnown !== false && after.hitChanceKnown !== false
  if (isMercCarry) {
    const bMercHit = Number(before.mercenaryHitChance)
    const aMercHit = Number(after.mercenaryHitChance)
    if (before.mercenaryIsAttackSkill !== false && after.mercenaryIsAttackSkill !== false && Number.isFinite(bMercHit) && Number.isFinite(aMercHit) && bMercHit >= 99.5 && aMercHit < 99.0) {
      violations.push({
        code: 'HIT_UNCAP',
        message: `佣兵命中率跌破 100%（降至 ${aMercHit.toFixed(1)}%）`
      })
    }
  } else {
    const baseSnapshot = options?.snapshot && typeof options.snapshot === 'object' ? options.snapshot : null
    const swappedSlotName = String(options?.slotName || slotInfo?.slotName || '').trim()
    const replacementRawText = typeof options?.replacementRawText === 'string' ? options.replacementRawText : null
    const beforeHitCheck = detectHitApplicable(baseSnapshot ? { ...baseSnapshot, metrics: before } : { metrics: before })
    const afterHitSnap = options?.afterSnapshot && typeof options.afterSnapshot === 'object'
      ? { ...options.afterSnapshot, metrics: after }
      : (baseSnapshot
          ? buildPostSwapSnapshot(baseSnapshot, {
              slotName: swappedSlotName,
              rawText: replacementRawText,
              metrics: after
            })
          : { metrics: after })
    const afterHitCheck = detectHitApplicable(afterHitSnap)
    const bHit = Number(before.hitChance)
    const aHit = Number(after.hitChance)
    const hitDropped = hitKnownBoth && Number.isFinite(bHit) && Number.isFinite(aHit) && bHit >= 99.5 && aHit < 99.0

    if (
      afterHitCheck.status === 'applicable' &&
      (
        (beforeHitCheck.status === 'applicable' && hitDropped) ||
        (beforeHitCheck.status === 'exempt' && after.hitChanceKnown !== false && Number.isFinite(aHit) && aHit < 99.0)
      )
    ) {
      violations.push({
        code: 'HIT_UNCAP',
        message: `命中率跌破 100%（降至 ${aHit.toFixed(1)}%）`
      })
    } else if (
      hitDropped &&
      beforeHitCheck.status !== 'na' &&
      afterHitCheck.status !== 'na' &&
      beforeHitCheck.status !== 'exempt' &&
      afterHitCheck.status !== 'exempt'
    ) {
      // Missing Lua skill type & unlisted/absent skill: NEVER fabricate attack (HIT_UNCAP) or spell without evidence.
      warnings.push(`命中率数值下降（${bHit.toFixed(1)}% → ${aHit.toFixed(1)}%），但缺少可信技能类型信息，无法确认是否适用攻击命中，请自行核对`)
    }
  }
  if (beforeMech.acrobatics || afterMech.acrobatics) {
    const bDodge = safeFiniteNumber(before.spellDodgeChance, 0)
    const aDodge = safeFiniteNumber(after.spellDodgeChance, 0)
    if (bDodge >= 74.5 && aDodge < 74.0) {
      violations.push({
        code: 'SPELL_DODGE_UNCAP',
        message: `移形换影法术躲避跌破 75% 上限（降至 ${Math.round(aDodge)}%）`
      })
    }
  } else if (before.spellSuppressionChance >= 99.5 && after.spellSuppressionChance < 99.0) {
    violations.push({
      code: 'SUPPRESSION_UNCAP',
      message: `法术压制跌破 100%（降至 ${Math.round(after.spellSuppressionChance)}%）`
    })
  }

  // 8. Mechanic Limits Guard (Spectre / Curse / Totem)
  const configuredSpectres = Number(before?.configuredSpectreCount || 0)
  const beforeSpectreLimit = Number(before?.spectreLimit || 0)
  const afterSpectreLimit = Number(after?.spectreLimit || 0)
  if (configuredSpectres > 0 && beforeSpectreLimit > 0) {
    const requiredLimit = Math.min(beforeSpectreLimit, configuredSpectres)
    if (afterSpectreLimit < requiredLimit) {
      violations.push({
        code: 'SPECTRE_LIMIT_DROP',
        message: `灵体上限不足：当前已配置 ${configuredSpectres} 只灵体，改动后上限将降至 ${afterSpectreLimit} 只`
      })
    }
  } else if (
    before?.spectreLimit != null &&
    after?.spectreLimit != null &&
    beforeSpectreLimit > 0 &&
    afterSpectreLimit < beforeSpectreLimit
  ) {
    violations.push({
      code: 'LIMIT_REGRESSION',
      limitType: 'spectre',
      message: `灵体上限意外下降（${beforeSpectreLimit} → ${afterSpectreLimit}）`
    })
  }

  const limitChecks = [
    ['curse', '诅咒上限', before?.curseLimit, after?.curseLimit],
    ['totem', '图腾上限', before?.totemLimit, after?.totemLimit]
  ]
  for (const [limitType, label, bLim, aLim] of limitChecks) {
    if (bLim != null && aLim != null) {
      const bNum = Number(bLim)
      const aNum = Number(aLim)
      if (Number.isFinite(bNum) && Number.isFinite(aNum) && bNum > 0 && aNum < bNum) {
        violations.push({
          code: 'LIMIT_REGRESSION',
          limitType,
          message: `${label}意外下降（${bNum} → ${aNum}）`
        })
      }
    }
  }

  // 8a. Hidden Skill Effect Duration scaling guard (e.g. Storm Burst / Storm Burst of Repulsion Part 1)
  // Enforced uniformly across single-item optimizers AND bundle/combo evaluations (never bypassed by isReferenceReplacement).
  if (!options?.ignoreDuration && before?.skillDurationProtected === true) {
    const bDurMod = safeFiniteNumber(before?.skillDurationMod, 0)
    const aDurMod = safeFiniteNumber(after?.skillDurationMod, 0)
    if (bDurMod > 0 && aDurMod > 0 && aDurMod < bDurMod * 0.995) {
      violations.push({
        code: 'SKILL_DURATION_DROP',
        message: `核心技能持续时间倍率下降（×${bDurMod.toFixed(2)} → ×${aDurMod.toFixed(2)}）：当前形态下持续时间对实际总伤存在隐性倍率缩放，禁止无视持续时间退点或换装`
      })
    }
  }

  // 8b. Minion Survivability Anti-Death Guard (permanent/critical main + auxiliary minions)
  // Smoothly degrades to no-op when legacy online PoB omits minionSurvivalKnown / auxMinionSurvival,
  // or when minion is exempt (undamagable / Minion Instability / temporary / auto_resummon).
  if (!options?.ignoreMinionSurvival) {
    if (
      before?.minionSurvivalKnown === true &&
      after?.minionSurvivalKnown === true &&
      before?.minionSurvivalProtected === true &&
      after?.hasMinionInstability !== true
    ) {
      const mResChecks = [
        ['火抗', before.minionFireRes, before.minionFireResMax || 75, after.minionFireRes, after.minionFireResMax || 75],
        ['冰抗', before.minionColdRes, before.minionColdResMax || 75, after.minionColdRes, after.minionColdResMax || 75],
        ['闪抗', before.minionLightningRes, before.minionLightningResMax || 75, after.minionLightningRes, after.minionLightningResMax || 75]
      ]
      for (const [label, bValRaw, bMaxRaw, aValRaw, aMaxRaw] of mResChecks) {
        const bVal = safeFiniteNumber(bValRaw, 0)
        const bMax = safeFiniteNumber(bMaxRaw, 75)
        const aVal = safeFiniteNumber(aValRaw, 0)
        const aMax = safeFiniteNumber(aMaxRaw, 75)
        if (bVal >= bMax - 0.5 && aVal < aMax - 0.5) {
          violations.push({
            code: 'MINION_RES_UNCAP',
            message: `召唤物${label}跌破上限（${Math.round(aVal)}% / ${Math.round(aMax)}%，缺 ${Math.ceil(aMax - aVal)}%）`
          })
        } else if (bVal < bMax - 0.5 && (bVal - aVal) >= 5) {
          violations.push({
            code: 'MINION_RES_UNCAP',
            message: `召唤物${label}尚未满抗且进一步下降 ${Math.round(bVal - aVal)}%（当前 ${Math.round(aVal)}%）`
          })
        }
      }

      const bMChaos = safeFiniteNumber(before.minionChaosRes, 0)
      const aMChaos = safeFiniteNumber(after.minionChaosRes, 0)
      if (before.minionSurvivalTier === 'critical' && bMChaos >= 0 && aMChaos < 0) {
        violations.push({
          code: 'MINION_CHAOS_RES_DROP',
          message: `核心常驻召唤物混沌抗性跌为负值（${Math.round(bMChaos)}% → ${Math.round(aMChaos)}%）`
        })
      } else if (bMChaos >= 0 && (bMChaos - aMChaos) >= 12 && aMChaos < 20) {
        violations.push({
          code: 'MINION_CHAOS_RES_DROP',
          message: `召唤物混沌抗性大幅下降（${Math.round(bMChaos)}% → ${Math.round(aMChaos)}%）`
        })
      } else if (bMChaos - aMChaos >= 12) {
        warnings.push(`召唤物混沌抗性下降 ${Math.round(bMChaos - aMChaos)}%（当前 ${Math.round(aMChaos)}%）`)
      }

      const bMLife = safeFiniteNumber(before.minionLife, 0)
      const aMLife = safeFiniteNumber(after.minionLife, 0)
      const bMEhp = safeFiniteNumber(before.minionEhp, 0)
      const aMEhp = safeFiniteNumber(after.minionEhp, 0)
      const bMPhys = safeFiniteNumber(before.minionPhysMaxHit, 0)
      const aMPhys = safeFiniteNumber(after.minionPhysMaxHit, 0)
      const mLifePct = bMLife > 0 ? ((aMLife - bMLife) / bMLife) * 100 : safeFiniteNumber(delta?.minionLifePct, 0)
      const mEhpPct = bMEhp > 0 ? ((aMEhp - bMEhp) / bMEhp) * 100 : safeFiniteNumber(delta?.minionEhpPct, 0)
      const mPhysPct = bMPhys > 0 ? ((aMPhys - bMPhys) / bMPhys) * 100 : safeFiniteNumber(delta?.minionPhysMaxHitPct, 0)
      const lifeLimit = before.minionSurvivalTier === 'critical' ? -12 : -15
      const ehpLimit = before.minionSurvivalTier === 'critical' ? -18 : -22
      const physLimit = before.minionSurvivalTier === 'critical' ? -8 : -10

      if (mLifePct <= lifeLimit) {
        violations.push({
          code: 'MINION_SURVIVAL_REGRESSION',
          message: `召唤物最大生命大幅下降 ${Math.abs(mLifePct).toFixed(1)}%（${Math.round(bMLife).toLocaleString()} → ${Math.round(aMLife).toLocaleString()}）`
        })
      } else if (mEhpPct <= ehpLimit && mPhysPct <= physLimit) {
        violations.push({
          code: 'MINION_SURVIVAL_REGRESSION',
          message: `召唤物有效生存与一击线断崖下降（EHP ${mEhpPct.toFixed(1)}% / 物理一击线 ${mPhysPct.toFixed(1)}%）`
        })
      } else if (mLifePct <= -8 || mEhpPct <= -12) {
        warnings.push(`召唤物生存略有下降（生命 ${mLifePct.toFixed(1)}% / EHP ${mEhpPct.toFixed(1)}%）`)
      }

      if (!isReferenceReplacement && !options?.ignoreSustain) {
        const bMReg = safeFiniteNumber(before.minionLifeRegen, 0)
        const aMReg = safeFiniteNumber(after.minionLifeRegen, 0)
        if (bMReg >= 150 && bMLife > 0 && (bMReg / bMLife) >= 0.015 && aMReg < bMReg * 0.45 && (bMReg - aMReg) >= 120) {
          violations.push({
            code: 'MINION_SUSTAIN_DROP',
            message: `召唤物生命秒回断崖下跌（${Math.round(bMReg)}/s → ${Math.round(aMReg)}/s）`
          })
        }
      }
    }

    // Auxiliary protected minions audit (Animate Guardian / Support Spectres / Golems)
    const beforeAux = Array.isArray(before?.auxMinionSurvival) ? before.auxMinionSurvival : []
    const afterAux = Array.isArray(after?.auxMinionSurvival) ? after.auxMinionSurvival : []
    if (beforeAux.length > 0 && afterAux.length > 0) {
      const afterByKey = new Map(afterAux.map(item => [item.key || item.skillName, item]))
      for (const bItem of beforeAux) {
        if (!bItem?.known || !bItem?.protected) continue
        const aItem = afterByKey.get(bItem.key || bItem.skillName)
        if (!aItem?.known) continue
        const mLabel = bItem.skillNameZh || pobLocalizer.skill(bItem.skillName) || bItem.skillName || '副召唤物'
        const auxResChecks = [
          ['火抗', bItem.fireRes, bItem.fireResMax || 75, aItem.fireRes, aItem.fireResMax || 75],
          ['冰抗', bItem.coldRes, bItem.coldResMax || 75, aItem.coldRes, aItem.coldResMax || 75],
          ['闪抗', bItem.lightningRes, bItem.lightningResMax || 75, aItem.lightningRes, aItem.lightningResMax || 75]
        ]
        for (const [elLabel, bv, bmx, av, amx] of auxResChecks) {
          const bVal = safeFiniteNumber(bv, 0)
          const bMax = safeFiniteNumber(bmx, 75)
          const aVal = safeFiniteNumber(av, 0)
          const aMax = safeFiniteNumber(amx, 75)
          if (bVal >= bMax - 0.5 && aVal < aMax - 0.5) {
            violations.push({
              code: 'AUX_MINION_RES_UNCAP',
              message: `副召唤「${mLabel}」${elLabel}跌破上限（${Math.round(aVal)}% / ${Math.round(aMax)}%）`
            })
            break
          }
          if (bVal < bMax - 0.5 && (bVal - aVal) >= 6) {
            violations.push({
              code: 'AUX_MINION_RES_UNCAP',
              message: `副召唤「${mLabel}」${elLabel}未满且进一步下降 ${Math.round(bVal - aVal)}%`
            })
            break
          }
        }
        const bC = safeFiniteNumber(bItem.chaosRes, 0)
        const aC = safeFiniteNumber(aItem.chaosRes, 0)
        if (bItem.tier === 'critical' && bC >= 0 && aC < 0) {
          violations.push({
            code: 'AUX_MINION_CHAOS_RES_DROP',
            message: `关键副召唤「${mLabel}」混沌抗性跌为负值（${Math.round(bC)}% → ${Math.round(aC)}%）`
          })
        }
        const bL = safeFiniteNumber(bItem.life, 0)
        const aL = safeFiniteNumber(aItem.life, 0)
        const bE = safeFiniteNumber(bItem.ehp, 0)
        const aE = safeFiniteNumber(aItem.ehp, 0)
        const bP = safeFiniteNumber(bItem.physMaxHit, 0)
        const aP = safeFiniteNumber(aItem.physMaxHit, 0)
        const lPct = bL > 0 ? ((aL - bL) / bL) * 100 : 0
        const ePct = bE > 0 ? ((aE - bE) / bE) * 100 : 0
        const pPct = bP > 0 ? ((aP - bP) / bP) * 100 : 0
        if (lPct <= -18 || (ePct <= -25 && pPct <= -12)) {
          violations.push({
            code: 'AUX_MINION_SURVIVAL_REGRESSION',
            message: `副召唤「${mLabel}」生存断崖下降（生命 ${lPct.toFixed(1)}% / EHP ${ePct.toFixed(1)}%）`
          })
        }
      }
    }
  }

  const objective = normalizeObjective(preferences.objective)
  const annotatedDelta = annotateAsymptoticEhpDelta(delta, before, after)
  const dpsPct = Number(annotatedDelta?.dpsPct) || 0
  const rawEhpPct = Number(annotatedDelta?.ehpPct) || 0
  const ehpPct = annotatedDelta?.ehpAsymptotic === true
    ? computeEffectiveEhpPct(annotatedDelta)
    : rawEhpPct

  // 9. Trade upgrade anti-regression guard: prevent recommending gear that sacrifices core DPS/EHP
  if (isTradeUpgrade) {
    if (objective === 'dps') {
      if (dpsPct <= 0.2) {
        violations.push({
          code: 'DPS_REGRESSION',
          message: `极限输出模式下输出未正提升（DPS ${dpsPct >= 0 ? '+' : ''}${dpsPct.toFixed(1)}%）`
        })
      }
      if (ehpPct < -10) {
        violations.push({
          code: 'EHP_REGRESSION',
          message: `有效生命池（EHP）大幅下降 ${Math.abs(ehpPct).toFixed(1)}%`
        })
      }
    } else if (objective === 'ehp') {
      const minionSurvGain = delta?.minionSurvivalActive === true ? computeEffectiveMinionSurvPct(delta) : 0
      const isStrongMinionDefenseUpgrade = Boolean(
        delta?.minionSurvivalActive === true &&
        delta?.minionFragile === true &&
        minionSurvGain >= 8 &&
        ehpPct >= -3
      )
      if (ehpPct <= 0.2 && !isStrongMinionDefenseUpgrade) {
        violations.push({
          code: 'EHP_REGRESSION',
          message: `生存抗揍模式下生存未正提升（EHP ${ehpPct >= 0 ? '+' : ''}${ehpPct.toFixed(1)}%）`
        })
      }
      if (dpsPct < -10) {
        violations.push({
          code: 'DPS_REGRESSION',
          message: `输出（DPS）大幅下降 ${Math.abs(dpsPct).toFixed(1)}%`
        })
      }
    } else {
      // balanced mode: forbid major DPS or EHP regression when recommending a gear swap
      if (dpsPct < -3) {
        violations.push({
          code: 'DPS_REGRESSION',
          message: `输出（DPS）下降 ${Math.abs(dpsPct).toFixed(1)}%，超出均衡换装容忍范围`
        })
      }
      if (ehpPct < -5) {
        violations.push({
          code: 'EHP_REGRESSION',
          message: `有效生命池（EHP）下降 ${Math.abs(ehpPct).toFixed(1)}%，超出均衡换装容忍范围`
        })
      }
    }
  }

  const score = scoreDelta(annotatedDelta, objective, before, after)

  // 10. Layer 2 Soft Synergy Mechanic Guard (Divine Shield, MoM, Ghost Dance, etc.)
  const explicitRemoved = [
    ...(Array.isArray(removedSynergyKeystones) ? removedSynergyKeystones : []),
    ...(Array.isArray(options?.removedSynergyKeystones) ? options.removedSynergyKeystones : [])
  ]
  const removedSynergyMap = new Map()
  for (const [lowerName, canonicalName] of SOFT_SYNERGY_LOOKUP.entries()) {
    if (canonicalName === 'Eldritch Battery' && manaInsufficientTriggered) continue
    if (beforeKeystones.has(lowerName) && !afterKeystones.has(lowerName)) {
      removedSynergyMap.set(canonicalName, SOFT_SYNERGY_KEYSTONES[canonicalName])
    }
  }
  for (const rawName of explicitRemoved) {
    const trimmed = String(rawName || '').trim()
    if (!trimmed) continue
    const canonicalName = SOFT_SYNERGY_LOOKUP.get(trimmed.toLowerCase()) || trimmed
    if (canonicalName === 'Eldritch Battery' && manaInsufficientTriggered) continue
    if (!removedSynergyMap.has(canonicalName)) {
      removedSynergyMap.set(
        canonicalName,
        SOFT_SYNERGY_KEYSTONES[canonicalName] || {
          nameZh: canonicalName,
          summary: '实战协同机制难以完全量化在静态面板中'
        }
      )
    }
  }

  const removedSynergyList = [...removedSynergyMap.entries()].map(([name, meta]) => ({
    name,
    ...meta
  }))

  let mechanicPenalty = 0
  if (removedSynergyList.length > 0) {
    const descList = removedSynergyList
      .map(item => `「${item.nameZh}」（${item.summary}）`)
      .join('、')
    if (score < SYNERGY_SCORE_THRESHOLD) {
      violations.push({
        code: 'SYNERGY_MECHANIC_GUARD',
        keystones: removedSynergyList.map(i => i.name),
        message: `禁止以小幅收益拆毁协同机制${descList}：该机制无法完全反映在 PoB 静态面板中（当前综合净提升 ${score.toFixed(1)}% < ${SYNERGY_SCORE_THRESHOLD.toFixed(1)}% 门槛）`
      })
    } else {
      mechanicPenalty = Number(Math.min(6.0, SYNERGY_MECHANIC_PENALTY * removedSynergyList.length).toFixed(2))
      warnings.push(
        `注意：将移除协同机制${descList}，该机制的实战回复/联动无法完全反映在 PoB 静态面板中，请权衡是否以机制换取更高面板（排序已计入 -${mechanicPenalty.toFixed(1)} 机制折损）`
      )
    }
  }

  // Non-blocking warnings for build-feel / mechanics
  if (before.triggerRate > 0 && after.triggerRate > 0 && after.triggerRate < before.triggerRate * 0.96) {
    warnings.push(`触发频率下降（${before.triggerRate.toFixed(2)} -> ${after.triggerRate.toFixed(2)} 次/秒），请核对冷却/攻速档位`)
  }
  if (ehpPct < -5 && !violations.some(v => v.code === 'EHP_REGRESSION')) {
    warnings.push(`有效生命池（EHP）下降 ${Math.abs(ehpPct).toFixed(1)}%`)
  }
  if (dpsPct < -3 && objective !== 'ehp' && !violations.some(v => v.code === 'DPS_REGRESSION')) {
    warnings.push(`输出（DPS）下降 ${Math.abs(dpsPct).toFixed(1)}%`)
  }

  const effectiveScore = Number((score - mechanicPenalty).toFixed(2))

  return {
    passed: violations.length === 0,
    violations,
    warnings,
    score,
    mechanicPenalty,
    effectiveScore,
    removedSynergyKeystones: removedSynergyList.map(i => i.name)
  }
}

export const MIN_VALUE_PER_DIVINE_COST = 0.05
export const HIGH_ROI_LOW_COST_MAX_DIVINE = 0.15
export const HIGH_ROI_LOW_COST_MIN_SCORE = 2.0

export function attachValueMetrics(item, priceDivine, options = {}) {
  const safePrice = Number(priceDivine)
  const validPrice = Number.isFinite(safePrice) && safePrice > 0 ? safePrice : null
  const rawCraft = Number(options?.craftCostDivine)
  const craftCostDivine = Number.isFinite(rawCraft) && rawCraft > 0 ? Number(rawCraft.toFixed(4)) : 0
  const explicitTotal = options?.totalCostDivine !== undefined && options?.totalCostDivine !== null
    ? Number(options.totalCostDivine)
    : null
  let totalCostDivine = null
  if (explicitTotal !== null && Number.isFinite(explicitTotal) && explicitTotal >= 0) {
    totalCostDivine = Number(explicitTotal.toFixed(4))
  } else if (validPrice != null) {
    totalCostDivine = Number((validPrice + craftCostDivine).toFixed(4))
  } else if (craftCostDivine > 0) {
    totalCostDivine = craftCostDivine
  }

  const effScore = Number(item?.effectiveScore ?? item?.score) || 0
  const rawValuePerDivine = totalCostDivine != null && effScore > 0
    ? effScore / Math.max(totalCostDivine, MIN_VALUE_PER_DIVINE_COST)
    : null
  const valuePerDivine = rawValuePerDivine != null
    ? Number(rawValuePerDivine.toFixed(rawValuePerDivine >= 0.05 ? 2 : 4))
    : null
  const isHighRoiLowCost = Boolean(
    totalCostDivine != null &&
    totalCostDivine <= HIGH_ROI_LOW_COST_MAX_DIVINE &&
    effScore >= HIGH_ROI_LOW_COST_MIN_SCORE
  )

  return {
    ...item,
    priceDivine: validPrice,
    listingPriceDivine: validPrice,
    craftCostDivine,
    totalCostDivine,
    valuePerDivine,
    isHighRoiLowCost
  }
}
