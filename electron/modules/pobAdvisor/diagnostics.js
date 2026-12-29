import { pobLocalizer } from './localizer.js'
import { analyzeResistanceProfile } from './resistanceMechanics.js'
import { resolveBuildMechanics } from './buildMechanics.js'
import { detectHitApplicable, evaluateBuildHealth } from './healthModel.js'
import { detectMercenaryBuildProfile, getMercenaryArchetype } from '../../../shared/pobAdvisor.js'
import { resolveDiagnosticThresholds } from '../../../shared/pobAdvisorPatchRules.js'

let activeDiagnosticThresholdsFingerprint = ''
let activeDiagnosticThresholds = resolveDiagnosticThresholds()

export function applyAdvisorDiagnosticPatches(thresholdsPatch = null, fingerprint = '') {
  if (fingerprint && fingerprint === activeDiagnosticThresholdsFingerprint) return false
  activeDiagnosticThresholdsFingerprint = String(fingerprint || '')
  activeDiagnosticThresholds = resolveDiagnosticThresholds(thresholdsPatch)
  return true
}

export function resetAdvisorDiagnosticPatches() {
  activeDiagnosticThresholdsFingerprint = ''
  activeDiagnosticThresholds = resolveDiagnosticThresholds()
}

export function getActiveDiagnosticThresholds() {
  return { ...activeDiagnosticThresholds }
}

function formatCompactDpsZh(value) {
  const n = Number(value) || 0
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)} 万`
  return Math.round(n).toLocaleString()
}

const CATEGORY_TO_GROUP = Object.freeze({
  defense: 'defense',
  resource: 'defense',
  offense: 'offense',
  gems: 'offense',
  attributes: 'equipment',
  gear: 'equipment',
  flask: 'equipment'
})

const KNOWN_LOW_MAX_LEVEL_GEMS = Object.freeze({
  portal: 1,
  'vaal breach': 1,
  'detonate mines': 1,
  convocation: 1,
  quickstep: 1,
  empower: 3,
  enhance: 3,
  enlighten: 3,
  'brand recall': 6,
  'blood and sand': 6,
  'greater chain': 3,
  'greater fork': 3,
  'greater multistrike': 3,
  'greater spell echo': 3,
  'greater spell cascade': 3,
  'greater unleash': 3,
  'greater ancestral call': 3,
  'greater devour': 3,
  'unholy trinity': 3,
  'invert the rules': 3,
  'overloaded intensity': 3,
  'vaal sacrifice': 3,
  'cast on ward break': 3,
  eclipse: 3,
  pyre: 3,
  bonespire: 3,
  foulgrasp: 3,
  hiveborn: 3,
  'scornful herald': 3,
  'cull the weak': 3,
  fissure: 3,
  hextoad: 3,
  hexpass: 3,
  'lethal dose': 3,
  companionship: 3,
  'divine sentinel': 3,
  annihilation: 3,
  invention: 3,
  'cooldown recovery': 3,
  voidstorm: 3,
  'void shockwave': 3,
  'eldritch blasphemy': 3,
  gluttony: 3,
  overheat: 3,
  congregation: 3,
  frostmage: 3,
  pacifism: 3,
  'bloodsoaked banner': 3,
  communion: 3,
  transfusion: 3,
  'coursing current': 3,
  crystalfall: 3
})

function isTinctureFlask(f) {
  if (!f) return false
  if (f.isTincture === true || String(f.itemType || '').toLowerCase() === 'tincture') return true
  return /\btincture\b|酊剂/i.test(`${f.baseName || ''} ${f.name || ''} ${f.raw || ''}`)
}

function isUtilityFlask(f) {
  if (!f || isTinctureFlask(f)) return false
  const text = `${f.baseName || ''} ${f.name || ''}`
  return !/\b(?:life|mana|hybrid)\s+flask\b|生命药剂|魔力药剂|复合药剂/i.test(text)
}

function isMagicUtilityFlask(f) {
  if (!isUtilityFlask(f)) return false
  if (f.isUnique) return false
  const rarity = String(f.rarity || '').toUpperCase()
  if (rarity === 'UNIQUE' || rarity === 'RELIC' || rarity === 'NORMAL') return false
  return rarity === 'MAGIC' || rarity === ''
}

function getMagebloodPermanentFlaskCount(slots = []) {
  const belt = slots.find(s => s?.slotName === 'Belt' && s?.equipped !== false)
  if (!belt) return 0
  const modText = [...(belt.mods || []), belt.raw || ''].join('\n')
  const match = modText.match(/leftmost\s+(\d+)\s+magic\s+utility\s+flasks?\s+constantly\s+apply/i)
  if (match) {
    return Math.max(0, Math.min(4, Number(match[1]) || 0))
  }
  const titleText = `${belt.name || ''} ${belt.nameZh || ''} ${belt.raw || ''}`
  if (/mageblood|法师之血/i.test(titleText)) {
    return 4
  }
  return 0
}

function parseFlaskSlotOrder(slotName, fallbackIdx) {
  const m = String(slotName || '').match(/(\d+)/)
  return m ? Number(m[1]) : fallbackIdx + 1
}

function resolveGemMaxLevel(g) {
  const explicit = Number(g?.maxLevel)
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit)
  const norm = String(g?.name || '').trim().toLowerCase().replace(/\s+support$/, '')
  if (KNOWN_LOW_MAX_LEVEL_GEMS[norm]) return KNOWN_LOW_MAX_LEVEL_GEMS[norm]
  if (g?.isExceptional) return 3
  return 20
}

function isQualityExpOnlyGem(g) {
  const name = `${g?.name || ''} ${g?.nameZh || ''}`
  return /\b(?:awakened\s+)?(?:empower|enlighten|enhance)(?:\s+support)?\b|赋予|启蒙|增幅/i.test(name)
}

function isCwdtGroup(group) {
  if (!group) return false
  if (group.hasCwdt === true) return true
  return (group.gems || []).some(g => g?.enabled !== false && /cast when damage taken|受伤时施放/i.test(`${g.name || ''} ${g.nameZh || ''}`))
}

const KNOWN_HEX_NAMES = new Set([
  'assassin\'s mark', // kept in MARK set below
  'conductivity', 'despair', 'elemental weakness', 'enfeeble',
  'flammability', 'frostbite', 'punishment', 'temporal chains', 'vulnerability'
])

const KNOWN_MARK_NAMES = new Set([
  'alchemist\'s mark', 'assassin\'s mark', 'poacher\'s mark', 'sniper\'s mark', 'warlord\'s mark'
])

function canonicalizeCurseName(rawName) {
  const cleaned = String(rawName || '').trim().replace(/^Vaal\s+/i, '')
  if (!cleaned) return ''
  return cleaned
}

function buildFallbackCurseProfile(snapshot) {
  const m = snapshot?.metrics || {}
  const slots = snapshot?.slots || []
  const skills = snapshot?.skills || []

  let hasAnathema = false
  for (const s of slots) {
    if (!s || s.equipped === false) continue
    const text = `${s.name || ''} ${s.nameZh || ''} ${(s.mods || []).join(' ')} ${s.raw || ''}`
    if (/\banathema\b|curse limit is equal to your maximum power charges/i.test(text)) {
      hasAnathema = true
      break
    }
  }

  let limit = Number(m.curseLimit || 0)
  if (!Number.isFinite(limit) || limit <= 0) limit = 1
  if (hasAnathema && limit <= 1) {
    limit = Math.max(3, Number(m.powerChargesMax || 3))
  }

  const seen = new Map()
  const addCurse = (name, isMark, source) => {
    const canon = canonicalizeCurseName(name)
    if (!canon) return
    const key = canon.toLowerCase()
    if (!seen.has(key)) {
      seen.set(key, { name: canon, isMark: Boolean(isMark), source })
    }
  }

  for (const grp of skills) {
    if (!grp || grp.enabled === false || grp.slotEnabled === false) continue
    if (/^Advisor\s/i.test(String(grp.label || ''))) continue
    for (const gem of grp.gems || []) {
      if (!gem || gem.enabled === false || gem.isSupport) continue
      const lower = canonicalizeCurseName(gem.name).toLowerCase()
      if (KNOWN_MARK_NAMES.has(lower)) {
        addCurse(gem.name, true, 'skill')
      } else if (KNOWN_HEX_NAMES.has(lower) && lower !== 'assassin\'s mark') {
        addCurse(gem.name, false, 'skill')
      }
    }
  }

  for (const slot of slots) {
    if (!slot || slot.equipped === false) continue
    const lines = [...(slot.mods || []), ...String(slot.raw || '').split(/\r?\n/)]
    for (const line of lines) {
      const mHit = String(line || '').match(/Curse Enemies with (?:Level \d+ )?([A-Za-z' ]+?)\s+on\s+(?:Hit|Block|Kill)/i)
      if (mHit && mHit[1]) {
        const cName = mHit[1].trim()
        const lower = cName.toLowerCase()
        addCurse(cName, KNOWN_MARK_NAMES.has(lower), 'item')
      }
    }
  }

  return {
    limit: Math.floor(limit),
    curseLimitIsPowerCharges: hasAnathema,
    noCurseLimit: false,
    activeCurses: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
}

function parseFlaskSections(flask) {
  const enchantOrImplicit = [
    ...(Array.isArray(flask?.enchantMods) ? flask.enchantMods : []),
    ...(Array.isArray(flask?.implicitMods) ? flask.implicitMods : [])
  ]
  const explicit = Array.isArray(flask?.mods) ? [...flask.mods] : []

  if (enchantOrImplicit.length === 0 && typeof flask?.raw === 'string' && flask.raw.trim()) {
    const lines = flask.raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    const impIdx = lines.findIndex(l => /^Implicits:\s*\d+/i.test(l))
    if (impIdx >= 0) {
      const impCount = Number(lines[impIdx].match(/^Implicits:\s*(\d+)/i)?.[1] || 0)
      const body = lines.slice(impIdx + 1)
      let seenImp = 0
      const parsedExplicit = []
      for (const rawLine of body) {
        if (/^(?:Corrupted|Mirrored|Split|Note:|-+)$/i.test(rawLine)) continue
        const isEnchantTag = /^\{enchant\}/i.test(rawLine)
        const clean = rawLine.replace(/^(?:\{[^}]+\})+/g, '').trim()
        if (!clean) continue
        if (seenImp < impCount) {
          seenImp += 1
          enchantOrImplicit.push(clean)
        } else if (isEnchantTag) {
          enchantOrImplicit.push(clean)
        } else {
          parsedExplicit.push(clean)
        }
      }
      if (explicit.length === 0 && parsedExplicit.length > 0) {
        explicit.push(...parsedExplicit)
      }
    }
  }
  return { enchantOrImplicit, explicit }
}

function hasFlaskModData(flask) {
  if (!flask) return false
  if (Array.isArray(flask.mods) && flask.mods.length > 0) return true
  if (Array.isArray(flask.enchantMods) && flask.enchantMods.length > 0) return true
  if (Array.isArray(flask.implicitMods) && flask.implicitMods.length > 0) return true
  return typeof flask.raw === 'string' && flask.raw.trim().length > 0
}

function inspectMagebloodFlaskMods(flask) {
  if (!hasFlaskModData(flask)) {
    return { hasEnkindlingEffect: true, has25EffectPrefix: true, skippedEmptyStub: true }
  }
  const { enchantOrImplicit, explicit } = parseFlaskSections(flask)
  let maxEnchantEffect = 0
  for (const line of enchantOrImplicit) {
    const m = String(line || '').match(/(\d+)%\s+increased\s+effect/i)
    if (m) maxEnchantEffect = Math.max(maxEnchantEffect, Number(m[1]) || 0)
  }
  let maxExplicitEffect = 0
  for (const line of explicit) {
    const m = String(line || '').match(/(\d+)%\s+increased\s+effect/i)
    if (m) {
      const val = Number(m[1]) || 0
      // Fallback for synthetic JS fixtures that put Enkindling Orb enchant in flask.mods without raw/enchantMods
      if (val >= 60 && enchantOrImplicit.length === 0) {
        maxEnchantEffect = Math.max(maxEnchantEffect, val)
      } else {
        maxExplicitEffect = Math.max(maxExplicitEffect, val)
      }
    }
  }
  return {
    hasEnkindlingEffect: maxEnchantEffect >= 60,
    has25EffectPrefix: maxExplicitEffect >= 25
  }
}

function detectFreezeImmunity(snapshot, mech = null) {
  const m = snapshot?.metrics || {}
  if (mech?.ailmentImmunities?.freeze === true) return true
  if (m.freezeImmune === true || Number(m.freezeAvoidChance || 0) >= 100) return true
  if (m.actionSpeedCannotBeSlowed === true || Number(m.minimumActionSpeed || 0) >= 100) return true

  for (const grp of snapshot?.skills || []) {
    if (!grp || grp.enabled === false || grp.slotEnabled === false) continue
    for (const gem of grp.gems || []) {
      if (!gem || gem.enabled === false) continue
      if (/^(?:Vaal\s+)?(?:Purity of Elements|Arctic Armour)$/i.test(String(gem.name || '').trim())) {
        return true
      }
    }
  }

  for (const p of snapshot?.allocatedPassives || []) {
    const text = `${p?.name || ''} ${(p?.stats || []).join(' ')}`
    if (/\bUnstoppable\b|\bOne Step Ahead\b|cannot be frozen|immune to freeze|unaffected by freeze|action speed cannot be modified to below/i.test(text)) {
      return true
    }
  }

  const freezeTextRe = /(?:^|\n)\s*(?:cannot be frozen|immune to freeze|unaffected by freeze|action speed cannot be modified to below base value)\s*(?:$|\n)|kaom's roots|garb of the ephemeral|dream fragments|wanderlust|alpha's howl|the stampede/i
  for (const s of [...(snapshot?.slots || []), ...(snapshot?.jewels || [])]) {
    if (!s || s.equipped === false) continue
    const text = [s.name || '', ...(s.mods || []), s.raw || ''].join('\n')
    if (freezeTextRe.test(text)) return true
  }

  const flaskFreezeRe = /grants immunity to freeze|immunity to freeze|removes freeze|cannot be frozen|of thawing|of the penguin|of melting|of heat\b/i
  for (const f of snapshot?.flasks || []) {
    if (!f) continue
    const text = `${f.name || ''} ${(f.mods || []).join(' ')} ${f.raw || ''}`
    if (flaskFreezeRe.test(text)) return true
  }

  return false
}

function detectCorruptedBloodImmunity(snapshot, mech = null) {
  const m = snapshot?.metrics || {}
  if (mech?.ailmentImmunities?.corruptedBlood === true) return true
  if (m.corruptedBloodImmune === true) return true

  const cbRe = /corrupted blood cannot be inflicted|immune to corrupted blood|unaffected by corrupted blood/i
  for (const p of snapshot?.allocatedPassives || []) {
    const text = `${p?.name || ''} ${(p?.stats || []).join(' ')}`
    if (cbRe.test(text)) return true
  }
  for (const s of [...(snapshot?.slots || []), ...(snapshot?.jewels || [])]) {
    if (!s || s.equipped === false) continue
    const text = `${s.name || ''} ${(s.mods || []).join(' ')} ${s.raw || ''}`
    if (cbRe.test(text)) return true
  }

  const flaskCbRe = /corrupted blood|immunity to bleeding|removes bleeding|of staunching|of sealing|of alleviation|of assuaging|of allaying|of quelling/i
  for (const f of snapshot?.flasks || []) {
    if (!f) continue
    const text = `${f.name || ''} ${(f.mods || []).join(' ')} ${f.raw || ''}`
    if (flaskCbRe.test(text)) return true
  }

  return false
}

function hasConstantSelfBurnSkill(snapshot) {
  for (const grp of snapshot?.skills || []) {
    if (!grp || grp.enabled === false || grp.slotEnabled === false) continue
    for (const gem of grp.gems || []) {
      if (!gem || gem.enabled === false) continue
      if (/^(?:Vaal\s+)?Righteous Fire$/i.test(String(gem.name || '').trim())) {
        return true
      }
    }
  }
  for (const s of snapshot?.slots || []) {
    if (!s || s.equipped === false) continue
    if (/\bDeath's Oath\b/i.test(`${s.name || ''} ${s.raw || ''}`)) {
      return true
    }
  }
  return false
}

function hasSpecialSustainExemption(snapshot, mech = null) {
  if (mech && (mech.theAgnostic || mech.eternalYouth || mech.dissolutionOfTheFlesh)) return true
  const ks = (snapshot?.metrics?.allocatedKeystones || []).map(k => String(k || '').toLowerCase())
  if (ks.includes('the agnostic') || ks.includes('eternal youth') || ks.includes('dissolution of the flesh')) return true
  const specialRe = /tainted pact|dissolution of the flesh/i
  for (const s of [...(snapshot?.slots || []), ...(snapshot?.jewels || [])]) {
    if (!s || s.equipped === false) continue
    if (specialRe.test(`${s.name || ''} ${s.raw || ''}`)) return true
  }
  return false
}

function hasRecoveryOnBlock(snapshot) {
  const re = /aegis aurora|the surrender|svalinn|recover\s+\d+%?\s+of\s+(?:your\s+)?(?:life|energy shield)\s+when you block|gain\s+\d+\s+(?:life|energy shield)\s+when you block|replenishes energy shield by \d+% of armour when you block|格挡时回复/i
  for (const s of [...(snapshot?.slots || []), ...(snapshot?.jewels || []), ...(snapshot?.allocatedPassives || []), ...(snapshot?.allocatedAscendancyPassives || [])]) {
    if (!s || s.equipped === false) continue
    const text = [s.name || '', s.nameZh || '', ...(s.mods || []), ...(s.stats || []), s.raw || ''].join('\n')
    if (re.test(text)) return true
  }
  return false
}

function hasStunMitigationSource(snapshot, mech) {
  if (mech?.ailmentImmunities?.stun) return true
  if (Number(mech?.stunAvoidChance || 0) >= 80) return true
  const re = /immutable force|valyrium|skyforth|presence of chayula|eye of chayula|cannot be stunned|stun threshold is based on .*energy shield|stun and block recovery|unwavering stance|brine king|immune to stun|无法被晕眩/i
  for (const s of [...(snapshot?.slots || []), ...(snapshot?.jewels || []), ...(snapshot?.flasks || []), ...(snapshot?.allocatedPassives || []), ...(snapshot?.allocatedAscendancyPassives || [])]) {
    if (!s || s.equipped === false) continue
    const text = [s.name || '', s.nameZh || '', ...(s.mods || []), ...(s.stats || []), s.raw || ''].join('\n')
    if (re.test(text)) return true
  }
  return false
}

export function runDiagnostics(snapshot, options = {}) {
  const m = snapshot?.metrics || {}
  const slots = snapshot?.slots || []
  const flasks = snapshot?.flasks || []
  const skills = snapshot?.skills || []
  const thresholds = options?.thresholds
    ? resolveDiagnosticThresholds({ ...activeDiagnosticThresholds, ...options.thresholds })
    : activeDiagnosticThresholds
  const findings = []

  const add = (severity, category, title, detail, suggestion = '', extra = {}) => {
    findings.push({
      severity,
      category,
      group: extra.group || CATEGORY_TO_GROUP[category] || 'defense',
      title,
      detail,
      suggestion,
      ...(extra.actionType ? { actionType: extra.actionType } : {})
    })
  }

  const mech = resolveBuildMechanics(snapshot)
  const resistanceProfile = analyzeResistanceProfile(snapshot)
  const { elements, flags } = resistanceProfile
  const mechanics = [...(resistanceProfile.mechanics || [])]
  const existingMechIds = new Set(mechanics.map(x => x.id))
  const addCoreMechanic = (id, tag, name, detail) => {
    if (existingMechIds.has(id)) return
    existingMechIds.add(id)
    mechanics.push({ id, tag, name, detail })
  }
  if (mech.acrobatics) addCoreMechanic('acrobatics', '法术躲避', '移形换影', '法术压制转化为法术躲避（上限 75%）')
  if (mech.eldritchBattery) addCoreMechanic('eldritch_battery', '护盾施法', '异能魔力（EB）', '能量护盾转为保护魔力，不再保护生命')
  if (mech.theAgnostic) addCoreMechanic('the_agnostic', '魔力回血', '不可知论', '最大能量护盾归零，以魔力持续回复生命')
  if (mech.bloodMagic) addCoreMechanic('blood_magic', '生命施法', '祭血术', '移除魔力并以生命支付技能消耗与保留')
  if (mech.eternalYouth) addCoreMechanic('eternal_youth', '护盾充能转血', '青春永驻', '能量护盾充能改为作用于生命')
  if (mech.zealotsOath) addCoreMechanic('zealots_oath', '秒回转盾', '狂热誓言', '生命每秒回复转为作用于能量护盾')
  if (mech.vaalPact) addCoreMechanic('vaal_pact', '纯偷取续航', '瓦尔冥约', '禁用常规生命秒回，改为依赖生命偷取回复')
  if (mech.dissolutionOfTheFlesh) addCoreMechanic('dissolution_of_the_flesh', '受击保留', '血肉消融', '受到伤害转为生命保留，需重点免疫持续伤害')
  if (mech.petrifiedBlood) addCoreMechanic('petrified_blood', '低血减伤', '石化之血', '低血时分摊击中伤害为缓扣，抬高一击线')
  if (mech.glancingBlows) addCoreMechanic('glancing_blows', '双倍格挡', '扫视一击', '格挡几率翻倍，格挡时仍承受 65% 伤害')
  if (mech.unwaveringStance) addCoreMechanic('unwavering_stance', '免疫晕眩', '烈士意志', '免疫晕眩但无法闪避敌人攻击')
  if (mech.necromanticAegis) addCoreMechanic('necromantic_aegis', '盾赋召唤', '灵能神盾', '盾牌全部属性转移至召唤物，自身不享盾牌防御')
  if (mech.resoluteTechnique) addCoreMechanic('resolute_technique', '攻击必中', '必中', '攻击无法被闪避，永不造成暴击')
  if (mech.preciseTechnique) addCoreMechanic('precise_technique', '高命增伤', '精确技艺', '命中值高于最大生命时 +40% 更多攻击伤害，永不暴击')
  if (mech.elementalOverload) addCoreMechanic('elemental_overload', '暴击触发', '元素超载', '暴击触发 40% 更多元素伤害，不享受暴击伤害加成')
  if (mech.perfectAgony) addCoreMechanic('perfect_agony', '暴伤转异常', '完美苦痛', '暴击伤害加成转为异常状态持续伤害加成')
  if (mech.avatarOfFire) addCoreMechanic('avatar_of_fire', '纯火转伤', '火之化身', '仅能造成火焰伤害，其余伤害类型归零')

  const mercenaryConfig = options?.mercenaryConfig || null
  const mercProfile = detectMercenaryBuildProfile(snapshot, mercenaryConfig)

  if (mercProfile.isMercenaryCarryArchetype) {
    const linkLabels = mercProfile.activeLinks.map(l => pobLocalizer.skill(l) || l)
    const arch = mercProfile.isCarryConfigured ? getMercenaryArchetype(mercenaryConfig?.archetypeId) : null
    const mercSkillZh = m.mercenarySkillNameZh || (mercProfile.mercenarySkill ? pobLocalizer.skill(mercProfile.mercenarySkill) : '')
    const detailParts = []
    if (mercProfile.isCarryConfigured) {
      detailParts.push(`${arch?.nameZh || mercenaryConfig?.name || '佣兵'}${mercSkillZh ? ` · ${mercSkillZh}` : ''}`)
    } else {
      detailParts.push('待配置佣兵以实算输出')
    }
    if (linkLabels.length) detailParts.push(linkLabels.join('/'))
    if (mercProfile.luminaryNodes.goldenGlory) detailParts.push('照亮转连接')
    if (mercProfile.luminaryNodes.bestowedKnighthood) detailParts.push('佣兵光环+50%')
    mechanics.push({
      id: 'mercenary_carry',
      tag: '佣兵主 C',
      name: mercProfile.isLuminary ? '光明使者 · 佣兵主力输出' : '佣兵主力输出体系',
      detail: detailParts.join(' · ')
    })
  } else if (mercProfile.isSupportConfigured) {
    const auraCount = (mercenaryConfig?.auras || []).length
    const gearCount = (mercenaryConfig?.gearIds || []).length
    mechanics.push({
      id: 'mercenary_support',
      tag: '辅助佣兵',
      name: mercenaryConfig?.name || '辅助增益佣兵',
      detail: [auraCount ? `${auraCount} 个光环` : '', gearCount ? `${gearCount} 件增益装` : ''].filter(Boolean).join(' · ') || '已计入 PoB'
    })
  }

  // 1. Elemental Resistances (special-mechanic aware)
  const eleList = [elements.fire, elements.cold, elements.lightning]
  const checkedEle = eleList.filter(r => !r.exempt)
  const exemptEle = eleList.filter(r => r.exempt)

  const uncappedEle = checkedEle.filter(r => r.value < r.max)
  if (uncappedEle.length) {
    const eleSuggestion = (flags.valako || flags.tasalio) && uncappedEle.some(r => r.key !== 'fire')
      ? '酋长抗性联动已生效，优先堆叠火焰抗性 / 最大火焰抗性即可同步补足冰/闪抗。'
      : (flags.doryaniPrototype
          ? '优先通过戒指/手套/工艺台补满缺口元素抗性（注意避开增加闪电抗性的词缀）。'
          : (flags.meldingOfTheFlesh
              ? '梅尔丁之肉带来高额全抗惩罚，优先通过戒指/药剂/星团补满所有非豁免元素抗性。'
              : '优先通过戒指/腰带/工艺台或药剂补满元素抗性，这是防止暴毙的第一优先级。'))
    add(
      'critical',
      'defense',
      '元素抗性未达上限',
      uncappedEle.map(r => `${r.nameZh} ${r.value}% / ${r.max}%（差 ${Math.ceil(r.max - r.value)}%）`).join('；'),
      eleSuggestion
    )
  } else if (checkedEle.length > 0) {
    const lowOvercap = flags.curseImmune
      ? []
      : checkedEle.filter(r => !r.overrideFixed && r.hasOverCap && r.overCap < 15)
    if (lowOvercap.length) {
      add(
        'warning',
        'defense',
        '元素抗性溢出偏低',
        lowOvercap.map(r => `${r.nameZh} 仅溢出 ${r.overCap}%`).join('；'),
        '遇到元素要害诅咒或曝晒图词缀时可能掉抗，建议留出 15%~30% 溢出。'
      )
    } else {
      const checkedSummary = checkedEle.map(r => `${r.shortZh.replace('抗', '')} ${r.value}%`).join(' / ')
      const exemptNote = exemptEle.length
        ? `（${exemptEle.map(r => `${r.shortZh}已豁免`).join('、')}）`
        : ''
      add(
        'ok',
        'defense',
        '元素抗性已满且留有余量',
        `${checkedSummary}${exemptNote}`
      )
    }
  } else if (exemptEle.length > 0) {
    add(
      'info',
      'defense',
      '三元素抗性均受特殊机制豁免',
      exemptEle.map(r => `${r.nameZh}：${r.exemptionReason}`).join('；')
    )
  }

  // 1b. Special-mechanic advisories for exempted / transformed elemental resistances
  const hitOnlyRiskEle = exemptEle.filter(r => r.exemptionMode === 'hit_only_conversion' && (r.value < 0 || r.dotRiskWarn || r.status === 'warn'))
  if (hitOnlyRiskEle.length) {
    add(
      'warning',
      'defense',
      '击中已转伤但对应元素持续伤害仍有风险',
      hitOnlyRiskEle.map(r => `${r.nameZh} ${r.value}%（击中 100% 转换，但持续伤害仍有 ${r.dotRemainPct}% 未转）`).join('；'),
      '击中不会因该低抗暴毙，但面对对应元素持续伤害地面/点燃/冰霜地面时需及时走位或通过万神殿/药剂减缓。'
    )
  }

  const highConvNegEle = exemptEle.filter(r => r.exemptionMode === 'hit_full_dot_high' && r.value < 0)
  if (highConvNegEle.length) {
    add(
      'info',
      'defense',
      '高比例承伤转换已生效（豁免负抗红线）',
      highConvNegEle.map(r => `${r.nameZh} ${r.value}%（击中 100% 转出，持续伤害已转出 ${r.dotShiftOutPct}%，残留 ${r.dotRemainPct}%）`).join('；'),
      '核心抗性只需堆高承接转换的目标抗性，战斗中轻微留意残留的持续地面即可。'
    )
  }

  const fullConvEle = exemptEle.filter(r => r.exemptionMode === 'full_conversion')
  if (fullConvEle.length) {
    add(
      'info',
      'defense',
      `已识别全额承伤转换（${fullConvEle.map(r => r.shortZh).join('/')}自动豁免）`,
      fullConvEle.map(r => `${r.nameZh} ${r.value}%：${r.exemptionReason}`).join('；'),
      '换装与市集寻装已自动忽略已豁免抗性缺口，请将词缀预算集中到承接伤害的目标抗性上。'
    )
  }

  if (flags.doryaniPrototype) {
    if (Number(m.armour || 0) > 0 && Number(m.armour) < 20000) {
      add(
        'warning',
        'defense',
        `多里亚尼原型护甲偏低（${Math.round(m.armour).toLocaleString()}）`,
        '多里亚尼的原型依靠护甲替代闪电抗性减免闪电击中伤害，护甲偏低时承受高额电击风险较大。',
        '建议通过坚定光环、花岗岩药剂或高护甲防具将护甲拉升至 30,000 以上。'
      )
    }
    add(
      'info',
      'defense',
      '多里亚尼的原型已生效（负电抗豁免）',
      `当前闪电抗性 ${elements.lightning.value}%，护甲 ${Math.round(m.armour || 0).toLocaleString()} 承接闪电击中伤害。`,
      '注意护甲不减免闪电持续伤害（如法力虹吸怪），遭遇时请优先规避。'
    )
  }

  if (flags.veilOfTheNight) {
    add(
      'info',
      'defense',
      `${flags.veilOfTheNightItem ? '夜幕面纱' : '抗性锁零机制'}已生效`,
      '元素抗性被机制强制固定为 0%，已豁免未满红线。'
    )
  }
  if (flags.replicaVeilOfTheNight) {
    add(
      'info',
      'defense',
      `${flags.replicaVeilOfTheNightItem ? '仿品夜幕面纱' : '抗性锁零机制'}已生效`,
      '混沌抗性被机制强制固定为 0%，已豁免未满红线。'
    )
  }

  if (flags.meldingOfTheFlesh) {
    const sharedCap = Math.max(elements.fire.max, elements.cold.max, elements.lightning.max)
    if (sharedCap <= 78) {
      add(
        'warning',
        'defense',
        `梅尔丁之肉共享最大抗性偏低（${sharedCap}%）`,
        '梅尔丁之肉带来 -70%~-80% 全抗惩罚，若最高最大元素抗性未明显拉高则性价比不足。',
        '建议通过单系纯洁光环（如冰/火/雷纯洁）+ 盾牌/天赋/珠宝将单一元素最大抗性堆至 85%~90%。'
      )
    }
  }

  if (flags.wiseOak) {
    add(
      'info',
      'defense',
      '已装备智者橡木（The Wise Oak）',
      '未封顶元素抗性最高/最低项会直接影响穿透与减伤效果，调抗换装时留意三抗未封顶数值平衡。'
    )
  }

  // 2. Chaos Resistance (CI / Divine Flesh / Fourth Vow / Tainted Pact / Eternal Damnation / Shavronne aware)
  const chaos = elements.chaos
  if (flags.chaosInoculation) {
    add(
      'ok',
      'defense',
      '异灵之体（CI）已生效',
      chaos.noteText
    )
  } else if (chaos.exemptionMode === 'tainted_pact') {
    add(
      'info',
      'defense',
      `污秽契约已生效（混沌抗性 ${chaos.value}% 豁免红线）`,
      '生命偷取期间混沌持续伤害会转为回复生命，但混沌击中伤害仍正常生效。',
      '请确保实战偷取覆盖率不断档，并留意高额混沌击中承伤。'
    )
  } else if (chaos.exempt) {
    add('info', 'defense', `混沌抗性已按特殊机制豁免（${chaos.badgeText}）`, chaos.noteText)
  } else if (flags.divineFlesh) {
    if (chaos.value < chaos.max) {
      add(
        'critical',
        'defense',
        `神圣血肉下混沌抗性未达上限（${chaos.value}% / ${chaos.max}%）`,
        `神圣血肉将 50% 元素伤害转为混沌伤害，混沌抗性尚差 ${Math.ceil(chaos.max - chaos.value)}% 会直接放大所有元素承伤。`,
        '第一优先级通过戒指/鞋/头盔/星团补满混沌抗性至最大上限。'
      )
    } else {
      add('ok', 'defense', `神圣血肉混沌抗性已满（${chaos.value}% / ${chaos.max}%）`, '承接 50% 元素转混伤害的防线已达标。')
    }
  } else if (chaos.value < 0) {
    const detail = flags.chaosDoesNotBypassES
      ? '虽有防穿盾机制保护生命，但负混沌抗性在高阶异界图与 T17 中仍会导致能量护盾被混沌伤害瞬间击穿。'
      : '高阶异界图与 T17 中混沌伤害极易瞬秒负混抗角色。'
    const tip = flags.eternalDamnation
      ? '永恒诅咒生效中，补高混沌抗性还可同步获得高额额外元素减伤，建议优先补至满抗。'
      : '建议在戒指、鞋、头盔或紫晶药剂上至少补至 20%~75%。'
    add('critical', 'defense', `混沌抗性为负（${chaos.value}%）`, detail, tip)
  } else if (flags.eternalDamnation && chaos.value < chaos.max) {
    add(
      'warning',
      'defense',
      `永恒诅咒下混沌抗性未满（${chaos.value}% / ${chaos.max}%）`,
      '永恒诅咒会将混沌抗性的一半转化为额外元素减伤，未满混抗会同时损失大量全元素坦度。',
      '换装与药剂优先把混沌抗性补满至上限。'
    )
  } else if (chaos.value < 40) {
    if (flags.fourthVow && Number(m.armour || 0) >= 25000) {
      add(
        'info',
        'defense',
        `第四誓言护甲承接混沌击中（混抗 ${chaos.value}%）`,
        `当前护甲 ${Math.round(m.armour).toLocaleString()} 可有效减免混沌击中，但混沌持续伤害（中毒/腐蚀地面）不受护甲减免。`,
        '若常刷高阶毒伤/腐蚀图，仍建议顺带补高混沌抗性。'
      )
    } else {
      add(
        'warning',
        'defense',
        `混沌抗性偏低（${chaos.value}%）`,
        '当前混沌抗性尚未达到舒适区间，面对混沌怪群存在猝死风险。',
        '换装时优先选择带混沌抗性的后缀。'
      )
    }
  } else {
    add('ok', 'defense', `混沌抗性良好（${chaos.value}%）`, '混沌伤害承压能力达标。')
  }

  // 3. Attribute Requirements (only flag genuine deficits where current < requirement; tight margin >= 0 is not a defect)
  const attrDeficits = []
  for (const [label, cur, req] of [['力量', m.str, m.reqStr], ['敏捷', m.dex, m.reqDex], ['智慧', m.int, m.reqInt]]) {
    if (cur != null && req != null && Number.isFinite(Number(cur)) && Number.isFinite(Number(req)) && Number(req) > 0 && Number(cur) < Number(req)) {
      attrDeficits.push(`${label} ${Math.round(Number(cur))} / 需求 ${Math.round(Number(req))}`)
    }
  }
  if (attrDeficits.length) {
    add('critical', 'attributes', '角色属性不满足装备或宝石需求', attrDeficits.join('；'), '需先通过项链/戒指/天赋大点补足属性，否则部分装备或宝石会失效。')
  }

  // 4. Hit Chance (unified with healthModel.detectHitApplicable: spells/minions/RT are N/A, hitChanceKnown=false is Unknown, known 0% is real defect!)
  if (mercProfile.isMercenaryCarryArchetype) {
    const mercHit = Number(m.mercenaryHitChance)
    if (mercProfile.isCarryConfigured && m.mercenaryIsAttackSkill !== false && m.mercenaryHitChance != null && Number.isFinite(mercHit) && mercHit >= 0 && mercHit < 98.5) {
      add(
        mercHit < 93 ? 'critical' : 'warning',
        'offense',
        `佣兵攻击命中率偏低（${mercHit.toFixed(1)}%）`,
        '佣兵为主力输出源，命中率未满将直接按比例损失佣兵输出并二次惩罚暴击判定。',
        '建议开启/升级「精准（Precision）」光环、提升光环效果，或在佣兵装备中补充命中值。',
        { actionType: 'mercenaryConfig' }
      )
    }
  } else {
    const hitCheck = detectHitApplicable(snapshot, null, mercProfile)
    const hitVal = Number(m.hitChance)
    const hitKnown = m.hitChanceKnown !== false && m.hitChance != null && m.hitChance !== '' && Number.isFinite(hitVal)
    const isApplicableAttack = hitCheck.status === 'applicable'
    if (isApplicableAttack && hitKnown && (hitVal > 0 || m.hitChanceKnown === true) && hitVal < 99.5) {
      add(
        hitVal < 95 ? 'critical' : 'warning',
        'offense',
        `攻击命中率未满（${hitVal.toFixed(1)}%）`,
        '未满命中率不仅直接按比例损失输出，还会二次惩罚暴击判定。',
        '可通过精准光环、手套/头盔/戒指命中词缀或天赋命中专精补至 100%。'
      )
    }
  }

  // 4b. Mercenary Carry build diagnostics (setup prompt, Link skill check, Golden Glory light radius, aura synergy)
  if (mercProfile.isMercenaryCarryArchetype) {
    if (mercProfile.needsMercenaryConfig) {
      add(
        'warning',
        'offense',
        '检测到佣兵主力输出流派，尚未添加佣兵配置',
        '当前角色以光环/连接辅助佣兵输出为主，未配置佣兵时本地 PoB 无法计算佣兵真实 DPS 与换装增益。',
        '请展开上方「光环与战斗配置 → 佣兵配置」，选择预设模板、粘贴游戏内佣兵凭证或导入佣兵 PoB 链接后重算。',
        { actionType: 'mercenaryConfig' }
      )
    } else if (mercProfile.isCarryConfigured) {
      if ((mercProfile.luminaryNodes.oathOfFealty || mercProfile.luminaryNodes.goldenGlory) && !mercProfile.hasOffensiveLink) {
        add(
          'warning',
          'offense',
          '已点亮连接相关升华，但未启用进攻连接技能',
          '检测到已点亮「誓约效忠 / 金色荣光」等连接升华，但当前技能栏未启用烈焰连接（Flame Link）或破坏连接（Destructive Link）。',
          '请检查技能插槽并启用对应连接技能，以最大化对佣兵的输出传导倍率。',
          { actionType: 'auraConfig' }
        )
      }
      if (mercProfile.luminaryNodes.goldenGlory && mercProfile.hasOffensiveLink) {
        const lrInc = Number(m.lightRadiusInc || 0)
        if (lrInc < 15) {
          add(
            'info',
            'offense',
            `已点亮照亮转连接升华，当前照亮范围加成偏低（+${Math.round(lrInc)}%）`,
            '光明使者「金色荣光（Golden Glory）」会将照亮范围增减的 50% 转化为对佣兵的连接技能效果，当前照亮范围加成仍有较高提升空间。',
            '可在头盔/胸甲/戒指/珠宝或天赋中顺带补充「照亮范围提高」词缀以显著放大烈焰/破坏连接收益。'
          )
        }
      }
      if (mercProfile.luminaryNodes.bestowedKnighthood && mercProfile.activeOffensiveAuras.length === 0) {
        add(
          'info',
          'offense',
          '已点亮「佣兵非诅咒光环效果 +50%」，可进一步补充进攻光环',
          '当前技能栏未检出愤怒/雷霆/憎恨/迅捷/精准等进攻向光环，尚未充分利用光明使者的佣兵光环放大乘区。',
          '建议在保留余量允许下补入适配佣兵伤害类型的进攻光环，或确认上方光环开关已开启。',
          { actionType: 'auraConfig' }
        )
      }
      if (mercProfile.luminaryNodes.legendaryArms && Number(mercenaryConfig?.uniqueItemCount || 0) <= 1) {
        add(
          'info',
          'offense',
          `已点亮「传奇武装」，当前记录佣兵传奇装仅 ${Number(mercenaryConfig?.uniqueItemCount || 0)} 件`,
          '光明使者「传奇武装（Legendary Arms）」使佣兵每穿戴 1 件传奇装备获得 8% 更多伤害。',
          '可在上方佣兵配置中如实填写佣兵当前穿戴的传奇装备件数，以更准确计算该独立增伤乘区。',
          { actionType: 'mercenaryConfig' }
        )
      }
    }
  }

  // 5. Spell Suppression / Acrobatics Spell Dodge
  if (mech.acrobatics) {
    const dodge = Number(mech.spellDodgeChance || m.spellDodgeChance || 0)
    if (dodge >= 75) {
      add('ok', 'defense', `移形换影法术躲避已满（${Math.round(dodge)}%）`, '法术压制已转为满额 75% 法术躲避，豁免法压未满提示。')
    } else {
      add(
        'warning',
        'defense',
        `移形换影下法术躲避未满（${Math.round(dodge)}% / 75%）`,
        `当前已点亮「移形换影（Acrobatics）」，法术压制以 50% 比例转化为法术躲避，距 75% 上限还差 ${Math.ceil(75 - dodge)}%。`,
        '请通过堆叠更多法术压制几率（需 150% 总法压）或直接法术躲避词缀补满至 75% 上限。'
      )
    }
  } else if (m.spellSuppressionChance >= 25 && m.spellSuppressionChance < 100) {
    add(
      'warning',
      'defense',
      `法术压制未满（${Math.round(m.spellSuppressionChance)}%）`,
      `距离 100% 稳定减半法伤还差 ${Math.ceil(100 - m.spellSuppressionChance)}%。`,
      '未满 100% 时仍存在吃满法术暴毙风险，优先在闪避基底防具或天赋补满。'
    )
  } else if (m.spellSuppressionChance >= 100) {
    add('ok', 'defense', '法术压制已满（100%）', '法术伤害稳定减半。')
  }

  // 6. Mana Reservation & Cost (respect manaUnreservedKnown=false so unknown placeholder 0 is never flagged as shortage!)
  const manaUnreservedKnown = m.manaUnreservedKnown !== false && m.manaUnreserved != null && m.manaUnreserved !== '' && Number.isFinite(Number(m.manaUnreserved))
  if (manaUnreservedKnown && !mech.bloodMagic && Number(m.manaUnreserved) < 0) {
    const activeVaalAuras = []
    for (const g of skills) {
      for (const gem of g.gems || []) {
        if (gem.enabled && gem.isVaal && gem.isReservation && gem.enableGlobal2) {
          activeVaalAuras.push(gem.nameZh || pobLocalizer.skill(gem.name))
        }
      }
    }
    const effNote = `PoB 当前识别到的魔力保留效能：+${Math.round(m.manaEfficiency || 0)}%（总魔力 ${Math.round(m.mana || 0)}，已保留 ${Math.round(m.manaReservedPct || 0)}%）。`
    const hint = activeVaalAuras.length
      ? `检测到瓦尔光环「${activeVaalAuras.join('、')}」开启了常驻保留；若仅白嫖瓦尔技能，请在上方切换为“仅用瓦尔”。也可展开魔力保留明细核对启蒙/古灵/星团保留是否生效。`
      : '可在上方「光环与战斗配置」中关闭不常驻的光环，并对照「魔力保留明细」核对启蒙、头盔古灵、星团珠宝或专精保留词缀。'
    add('critical', 'resource', `魔力保留溢出（剩余 ${Math.round(m.manaUnreserved)}）`, `当前勾选开启的光环超过了 100% 魔力上限。${effNote}`, hint, { actionType: 'auraConfig' })
  } else if (manaUnreservedKnown && !mech.bloodMagic && !mech.eldritchBattery && Number(m.manaCost) > 0 && Number(m.manaUnreserved) < Number(m.manaCost)) {
    add('warning', 'resource', `未保留魔力低于主技能蓝耗（${Math.round(m.manaUnreserved)} < ${Math.round(m.manaCost)}）`, '实战可能出现卡蓝无法施放主技能的情况。', '通过戒指 -魔力消耗工艺台词缀、补保留或调整光环开关解决。', { actionType: 'auraConfig' })
  }

  // 7. Physical Max Hit
  const physMaxHitThreshold = thresholds.physMaxHitLow
  if (m.physMaxHit > 0 && m.physMaxHit < physMaxHitThreshold) {
    const physTip = flags.transcendence
      ? '超然（Transcendence）使护甲不再减免物理伤害，请通过物理转元素承伤、耐力球与防御光环补足物理承伤。'
      : '可考虑补充物理转元素承伤、护甲/耐力球或防御光环。'
    add(
      'warning',
      'defense',
      `物理单次最大承伤偏低（${Math.round(m.physMaxHit).toLocaleString()}）`,
      `面对高额物理猛击（如塑界者猛击/T17 物理怪）抗风险能力较弱（建议 ≥ ${Math.round(physMaxHitThreshold).toLocaleString()}）。`,
      physTip
    )
  }

  // 8. Amulet Anoint check (distinguish Corrupted Amulets / Talismans requiring Tainted Oil & strip placeholder 'Item')
  const amulet = slots.find(s => s.slotName === 'Amulet')
  if (amulet?.equipped && (!amulet.anoints || amulet.anoints.length === 0)) {
    const cleanedName = pobLocalizer.cleanDisplayItemName(amulet.nameZh || amulet.name, amulet.baseName, amulet.baseNameZh)
    const amuletTitle = cleanedName || amulet.baseNameZh || pobLocalizer.itemName(amulet.baseName) || '当前项链'
    const isTalisman = Boolean(amulet.isTalisman) || /\btalisman\b|魔符/i.test(`${amulet.baseName || ''} ${amulet.baseNameZh || ''} ${amulet.name || ''} ${amulet.raw || ''}`)
    const isCorrupted = Boolean(amulet.corrupted) || /^\s*corrupted\s*$/im.test(amulet.raw || '')
    if (isTalisman || isCorrupted) {
      const kindLabel = isTalisman ? '腐化魔符' : '已腐化项链'
      add(
        'warning',
        'gear',
        `${kindLabel}尚未涂油（需污秽圣油）`,
        `当前${kindLabel}「${amuletTitle}」未检测到涂油天赋。`,
        '已腐化项链 / 魔符无法直接使用常规圣油涂油，需额外消耗 1 瓶「污秽圣油（Tainted Oil）」方可涂油；可在「输出」分组中查看 PoB 全量试算的最优涂油方案。'
      )
    } else {
      add(
        'warning',
        'gear',
        '项链尚未涂油（Anoint）',
        `当前项链「${amuletTitle}」未检测到涂油天赋。`,
        '可在「输出」分组中查看 PoB 全量试算的最优涂油方案。'
      )
    }
  }

  // 9. Flask quality, Mageblood optimization & duplicate mods (exempt Tinctures & Mageblood permanent Magic Utility Flasks)
  const magebloodCount = getMagebloodPermanentFlaskCount(slots)
  const orderedFlasks = flasks
    .map((f, idx) => ({ flask: f, order: parseFlaskSlotOrder(f?.slotName, idx) }))
    .sort((a, b) => a.order - b.order)
  let magebloodApplied = 0
  const lowQualityFlasks = []
  const magebloodSuboptimal = []
  for (const { flask: f, order } of orderedFlasks) {
    if (!f) continue
    if (isTinctureFlask(f)) continue
    let magebloodExempt = false
    if (magebloodCount > 0 && isMagicUtilityFlask(f)) {
      magebloodApplied += 1
      if (magebloodApplied <= magebloodCount) {
        magebloodExempt = true
        const mbCheck = inspectMagebloodFlaskMods(f)
        const missing = []
        if (!mbCheck.hasEnkindlingEffect) missing.push('缺 60%~70% 点燃附魔')
        if (!mbCheck.has25EffectPrefix) missing.push('缺 25% 效果前缀')
        if (missing.length) {
          const flaskLabel = f.baseNameZh || pobLocalizer.itemName(f.baseName) || f.baseName || `药水 ${order}`
          magebloodSuboptimal.push(`${flaskLabel}（槽位 ${order}：${missing.join('、')}）`)
        }
      }
    }
    if (!magebloodExempt && Number(f.quality ?? 0) < 20) {
      lowQualityFlasks.push(f)
    }
  }
  if (lowQualityFlasks.length) {
    add(
      'warning',
      'flask',
      `${lowQualityFlasks.length} 瓶药剂未打满 20% 品质`,
      lowQualityFlasks.map(f => `${f.baseNameZh || pobLocalizer.itemName(f.baseName)} (${f.quality}%)`).join('、'),
      '使用玻璃弹珠打满品质可免费延长药剂持续时间。'
    )
  }
  if (magebloodSuboptimal.length) {
    add(
      'warning',
      'flask',
      `法血常驻药水未洗满效果（${magebloodSuboptimal.length} / ${Math.min(magebloodApplied, magebloodCount)} 瓶）`,
      magebloodSuboptimal.join('；'),
      '法师之血常驻魔法功能药剂无视「不充能」与「持续时间缩短」负面词缀，建议用点燃宝珠附魔 60%~70% 效果提高，并用改造石洗出 25% 效果提高前缀，单瓶最高可额外白嫖 +95% 药水效果。'
    )
  }
  const modCounts = new Map()
  for (const flask of flasks) {
    if (isTinctureFlask(flask)) continue
    for (const mod of flask.mods || []) {
      const normalized = mod.replace(/\d+/g, '#').toLowerCase()
      if (/increased armour during effect|increased evasion rating during effect|increased movement speed during effect|increased critical strike chance during effect|additional elemental resistances during effect/.test(normalized)) {
        modCounts.set(normalized, (modCounts.get(normalized) || 0) + 1)
      }
    }
  }
  const dupFlaskMods = [...modCounts.entries()].filter(([, count]) => count > 1)
  if (dupFlaskMods.length) {
    add('warning', 'flask', `检测到 ${dupFlaskMods.length} 组药剂后缀效果重复`, '同类药剂百分比后缀（如移速/护甲/闪避/暴击/抗性）生效期间无法叠加，仅取最高值。', '建议洗掉重复后缀替换为免流血、减诅咒效果或其他有效词缀。')
  }

  // 10. Main skill gem completeness (respect real naturalMaxLevel, exempt Empower/Enlighten/Enhance 0% quality at max level, CWDT groups, item-granted skills, and utility/AG main groups on Mercenary Carry builds)
  const mainGroup = skills.find(g => g.isMain)
  const mainGroupIsMercSupportUtility = mercProfile.isMercenaryCarryArchetype && mainGroup && (
    !(mainGroup.gems || []).some(g => g?.enabled && /^(?:Flame|Destructive|Intuitive)\s+Link$/i.test(String(g.name || '')))
  )
  if (mainGroup && !mainGroupIsMercSupportUtility) {
    const groupHasCwdt = isCwdtGroup(mainGroup)
    const lowGems = []
    for (const g of mainGroup.gems || []) {
      if (!g || !g.enabled || g.isAwakened || g.isReservation || g.isItemGranted || (g.isVaal && !g.enableGlobal2)) {
        continue
      }
      const maxLevel = resolveGemMaxLevel(g)
      const levelLow = !groupHasCwdt && Number(g.level ?? 0) < maxLevel
      const qualityExempt = isQualityExpOnlyGem(g) && Number(g.level ?? 0) >= maxLevel
      const qualityLow = !qualityExempt && Number(g.quality ?? 0) < 20
      if (levelLow || qualityLow) {
        lowGems.push({ ...g, maxLevel })
      }
    }
    if (lowGems.length) {
      const allStandard20 = lowGems.every(g => g.maxLevel === 20)
      add(
        'warning',
        'gems',
        allStandard20
          ? `主技能组有 ${lowGems.length} 颗宝石未达 20/20`
          : `主技能组有 ${lowGems.length} 颗宝石未达满级/20品质`,
        lowGems.map(g => {
          const label = g.nameZh || pobLocalizer.skill(g.name)
          return g.maxLevel === 20
            ? `${label} (${g.level}/${g.quality})`
            : `${label} (${g.level}/${g.maxLevel}级, ${g.quality}%)`
        }).join('、'),
        '优先补齐品质或等级，通常是成本最低的确定性提升。'
      )
    }
  }

  // 11. Curse Limit Overflow (Hex + Mark conflict audit; Anathema & NoCurseLimit aware)
  const curseProfile = snapshot?.curseProfile || buildFallbackCurseProfile(snapshot)
  if (curseProfile && !curseProfile.noCurseLimit) {
    const activeCurses = Array.isArray(curseProfile.activeCurses) ? curseProfile.activeCurses : []
    const activeMarks = activeCurses.filter(c => c.isMark)
    const curseLimit = Math.max(1, Math.floor(Number(curseProfile.limit || m.curseLimit || 1)))
    if (activeMarks.length >= 2 && activeMarks.length === activeCurses.length) {
      const markLabels = activeMarks.map(c => pobLocalizer.skill(c.name) || c.name)
      add(
        'warning',
        'offense',
        `同时启用了 ${activeMarks.length} 个印记技能（互斥顶掉）`,
        `当前已启用多个印记：${markLabels.join('、')}，单个敌人同时最多只能承受 1 个印记（提高诅咒上限也无法令多个印记共存）。`,
        '请只保留 1 个主力印记（若其中某个印记仅用于特定 Boss 机制切换，可在 PoB 技能栏临时取消勾选避免混淆）。'
      )
    } else if (activeCurses.length > curseLimit) {
      const curseLabels = activeCurses.map(c => pobLocalizer.skill(c.name) || c.name)
      const limitNote = curseProfile.curseLimitIsPowerCharges ? '（由咒逐之环最大暴击球数决定）' : ''
      add(
        'warning',
        'offense',
        `敌方诅咒数量超出上限（${activeCurses.length} / ${curseLimit}）`,
        `当前已启用 ${activeCurses.length} 个作用于敌人的诅咒/印记：${curseLabels.join('、')}，超过当前诅咒上限 ${curseLimit}${limitNote}，实战中多余诅咒会互相顶掉。`,
        '建议通过「天语（Whispers of Doom）」涂油/天赋、古灵/势力胸甲「可额外施加 1 个诅咒」词缀或「咒逐之环（Anathema）」补足诅咒上限，或精简多余诅咒插槽。'
      )
    } else if (activeMarks.length >= 2) {
      const markLabels = activeMarks.map(c => pobLocalizer.skill(c.name) || c.name)
      add(
        'warning',
        'offense',
        `同时启用了 ${activeMarks.length} 个印记技能（互斥顶掉）`,
        `当前已启用印记：${markLabels.join('、')}，单个敌人同时最多只能承受 1 个印记。`,
        '请只保留 1 个主力印记，其余插槽可更换为诅咒（Hex）或其他功能技能。'
      )
    }
  }

  // 12. Constant Net Degeneration Warning (primary health pool net regen < -20; leech-covered Blood Rage exempt)
  const isCiBuild = mech.chaosInoculation
  const lifeVal = Number(m.life || 0)
  const lifeUnresVal = Number(m.lifeUnreserved ?? lifeVal)
  const esVal = Number(m.energyShield || 0)
  const esProtectsLife = !mech.eldritchBattery && !mech.theAgnostic && !mech.allDamageBypassesEs
  const isEsPrimaryBuild = isCiBuild || (
    esProtectsLife && (
      (esVal >= 2500 && esVal >= lifeVal * 2) ||
      (lifeVal > 0 && lifeUnresVal <= lifeVal * 0.55 && esVal >= 2000)
    )
  )
  const hasSelfBurn = hasConstantSelfBurnSkill(snapshot)
  const specialSustainExempt = hasSpecialSustainExemption(snapshot, mech)

  const netEsKnown = m.netEsRegenKnown !== false && m.netEsRegen != null && m.netEsRegen !== '' && Number.isFinite(Number(m.netEsRegen))
  const netLifeKnown = m.netLifeRegenKnown !== false && m.netLifeRegen != null && m.netLifeRegen !== '' && Number.isFinite(Number(m.netLifeRegen))
  if (isEsPrimaryBuild) {
    if (netEsKnown && Number(m.netEsRegen) < -20) {
      const netEs = Number(m.netEsRegen)
      const esLeech = Number(m.esLeechRate || 0)
      const coveredByLeech = !hasSelfBurn && (esLeech >= Math.abs(netEs) || specialSustainExempt)
      if (!coveredByLeech) {
        const sev = (hasSelfBurn && netEs < -100 && esLeech < Math.abs(netEs)) ? 'critical' : 'warning'
        const esRegenTip = mech.zealotsOath
          ? '已点亮狂热誓言（Zealot\'s Oath），建议提高最大对应抗性、补充基础生命秒回词缀（自动转为护盾回复）或调整自伤技能开关。'
          : '建议提高最大对应抗性、补充能量护盾每秒回复 / 狂热誓言（Zealot\'s Oath）或调整自伤技能开关。'
        add(
          sev,
          'defense',
          `护盾常驻净秒回为负（${Math.round(netEs)} / 秒）`,
          `当前护盾承伤池处于持续净掉盾状态${hasSelfBurn ? '（检测到正火/自伤光环常驻燃烧）' : ''}，实战脱战或走位期间护盾将持续流失。`,
          esRegenTip
        )
      }
    }
  } else if (netLifeKnown && Number(m.netLifeRegen) < -20) {
    const netLife = Number(m.netLifeRegen)
    const lifeLeech = Number(m.lifeLeechRate || 0)
    const coveredByLeech = !hasSelfBurn && (lifeLeech >= Math.abs(netLife) || specialSustainExempt)
    if (!coveredByLeech) {
      const sev = (hasSelfBurn && netLife < -100 && lifeLeech < Math.abs(netLife)) ? 'critical' : 'warning'
      const lifeRegenTip = (mech.vaalPact || mech.noLifeRegen || mech.zealotsOath)
        ? '当前机制已禁用常规生命秒回（如瓦尔冥约/狂热誓言），请通过拉高对应最大抗性、保障生命偷取覆盖或关闭常驻自伤技能来避免掉血。'
        : '建议拉高最大火焰/对应抗性、补充生命每秒回复（装备/天赋/活力光环/专精）或检查自伤技能配置。'
      add(
        sev,
        'defense',
        `生命常驻净秒回为负（${Math.round(netLife)} / 秒）`,
        `当前生命池处于持续净掉血状态${hasSelfBurn ? '（检测到正火/自伤光环常驻燃烧）' : ''}，无偷取覆盖时生命将持续流失。`,
        lifeRegenTip
      )
    }
  }

  // 12b. Core Keystone Mechanic Integrity & Risk Audits
  if (mech.preciseTechnique && mech.accuracy > 0 && lifeVal > 0 && mech.accuracy <= lifeVal) {
    add(
      'critical',
      'offense',
      `精确技艺（Precise Technique）未生效（命中 ${Math.round(mech.accuracy)} ≤ 生命 ${Math.round(lifeVal)}）`,
      `当前已点亮精确技艺但命中值未超过最大生命值（差 ${Math.ceil(lifeVal - mech.accuracy + 1)} 点命中），40% 更多攻击伤害乘区已失效，同时仍承受永不暴击惩罚。`,
      '优先在手套/头盔/戒指补充命中值、提升精准光环等级或点出命中天赋节点，使命中值稳定高于最大生命。'
    )
  }

  if (mech.elementalOverload) {
    const critVal = Number(m.critChance)
    if (mech.neverCrit) {
      add(
        'warning',
        'offense',
        '元素超载与「永不暴击」机制冲突',
        '当前构筑已点亮元素超载（Elemental Overload），但同时存在必中/精确技艺等永不暴击限制，导致元素超载 40% 更多元素伤害永远无法触发。',
        '请检查天赋树或武器词缀，取消互斥的必中/精确技艺，或改走其他增伤路线。'
      )
    } else if (m.critChance != null && Number.isFinite(critVal) && critVal >= 0 && critVal < 4) {
      add(
        'warning',
        'offense',
        `元素超载暴击率偏低（${critVal.toFixed(1)}%），触发覆盖不稳定`,
        '元素超载需要近期造成暴击方可维持 40% 更多元素伤害，暴击率低于 4% 时在单体 Boss 战中容易断档。',
        '建议通过装备/天赋/药剂略微提高基础或全局暴击率（至少 6%~10%），或搭配高频率击中技能保持覆盖。'
      )
    }
  }

  if (mech.glancingBlows && !hasRecoveryOnBlock(snapshot)) {
    add(
      'warning',
      'defense',
      '扫视一击（Glancing Blows）缺少格挡回复手段',
      '扫视一击虽使格挡率翻倍，但格挡时仍会承受 65% 伤害，若未搭配格挡回血/回盾（如曙光盾 Aegis Aurora、格挡回复%生命/护盾盾牌）则高频承伤压力反而增大。',
      '建议在盾牌上制作「格挡时回复 5% 生命/能量护盾」势力词缀或配备曙光盾，否则可评估是否退掉扫视一击。'
    )
  }

  if (mech.dissolutionOfTheFlesh) {
    const missingDots = []
    if (!mech.ailmentImmunities.bleed && !detectCorruptedBloodImmunity(snapshot, mech)) missingDots.push('流血/腐化之血')
    if (!mech.ailmentImmunities.ignite) missingDots.push('点燃')
    if (!mech.ailmentImmunities.poison) missingDots.push('中毒')
    if (missingDots.length > 0) {
      add(
        'info',
        'defense',
        '血肉消融构筑需重点防范持续伤害',
        `血肉消融（Dissolution of the Flesh）下任何持续伤害都会反复刷新 2 秒生命保留解除计时；当前未检测到明确免疫：${missingDots.join('、')}。`,
        '强烈建议补齐免疫流血、腐化之血、点燃与中毒（或通过万神殿/装备/药剂彻底规避持续伤）。'
      )
    }
  }

  if (
    mech.requestedNodeCount != null &&
    mech.allocatedNodeCount != null &&
    mech.requestedNodeCount > 0 &&
    (mech.requestedNodeCount - mech.allocatedNodeCount) >= 5
  ) {
    const dropped = mech.requestedNodeCount - mech.allocatedNodeCount
    add(
      'warning',
      'gear',
      `天赋树存在 ${dropped} 个节点未能成功载入（实载 ${mech.allocatedNodeCount} / 请求 ${mech.requestedNodeCount}）`,
      'PoB 解析天赋树时发现部分请求节点与出生点断连或版本不匹配，已被引擎自动裁剪，可能导致关键天赋/基石（如异灵之体等）未生效。',
      '请检查导出的 PoB 链接天赋树版本是否与当前赛季一致，或在 PoB 客户端中核对断连的天赋路径后重新导入。'
    )
  }

  // 13. Elemental / Chaos Max Hit Check (Lv >= 80, aggregated into at most 1 finding)
  const charLevel = Number(snapshot?.summary?.level || 0)
  if (charLevel >= 80) {
    const lowMaxHitParts = []
    let lowestMaxHit = Infinity
    let hasLowEle = false
    let hasLowChaos = false

    const eleMaxHitSpecs = [
      { key: 'fire', label: '火焰', val: Number(m.fireMaxHit || 0), inf: Boolean(m.fireMaxHitInfinite) },
      { key: 'cold', label: '冰霜', val: Number(m.coldMaxHit || 0), inf: Boolean(m.coldMaxHitInfinite) },
      { key: 'lightning', label: '闪电', val: Number(m.lightningMaxHit || 0), inf: Boolean(m.lightningMaxHitInfinite) }
    ]
    const eleMaxHitThreshold = thresholds.eleMaxHitLow
    const chaosMaxHitThreshold = thresholds.chaosMaxHitLow
    const lowEleParts = []
    for (const spec of eleMaxHitSpecs) {
      if (elements[spec.key]?.exempt || spec.inf) continue
      if (spec.val > 0 && spec.val < eleMaxHitThreshold) {
        hasLowEle = true
        if (spec.val < lowestMaxHit) lowestMaxHit = spec.val
        lowEleParts.push(`${spec.label} ${Math.round(spec.val).toLocaleString()}`)
      }
    }
    if (lowEleParts.length) {
      lowMaxHitParts.push(`元素承伤偏低：${lowEleParts.join(' / ')}（建议 ≥ ${Math.round(eleMaxHitThreshold).toLocaleString()}）`)
    }

    const chaosMaxVal = Number(m.chaosMaxHit || 0)
    if (!flags.chaosInoculation && !elements.chaos?.exempt && !m.chaosMaxHitInfinite && chaosMaxVal > 0 && chaosMaxVal < chaosMaxHitThreshold) {
      hasLowChaos = true
      if (chaosMaxVal < lowestMaxHit) lowestMaxHit = chaosMaxVal
      lowMaxHitParts.push(`混沌承伤偏低：${Math.round(chaosMaxVal).toLocaleString()}（建议 ≥ ${Math.round(chaosMaxHitThreshold).toLocaleString()}）`)
    }

    if (lowMaxHitParts.length) {
      const titleScope = hasLowEle && hasLowChaos
        ? '元素与混沌单次最大承伤偏低'
        : (hasLowEle ? '元素单次最大承伤偏低' : '混沌单次最大承伤偏低')
      add(
        'warning',
        'defense',
        `${titleScope}（最低 ${Math.round(lowestMaxHit).toLocaleString()}）`,
        lowMaxHitParts.join('；'),
        '高阶异界图与终局首领技能容易直接突破过低的一击线，建议优先提升生命/护盾总量、最大抗性、满额法术压制或混沌抗性。'
      )
    }

    // 14. Gentle Ailment & Corrupted Blood Immunity Advisories (Lv >= 80, info-only, 0 score penalty)
    if (!detectFreezeImmunity(snapshot, mech)) {
      add(
        'info',
        'defense',
        '未检测到常驻冰冻免疫来源',
        'PoB 当前未检出 100% 避免元素异常/冰冻、免疫冰冻、行动速度保底或解冻药剂（若已在游戏内启用「惊海之王」万神殿免冻可忽略）。',
        '可启用升级后的「惊海之王」万神殿、鞋子工艺「无法被冰冻」、开启「极地装甲 / 元素净化」，或配置风暴笼罩 + 100% 避免感电。'
      )
    }
    if (!detectCorruptedBloodImmunity(snapshot, mech)) {
      add(
        'info',
        'defense',
        '未检测到腐化之血（CB）免疫或解除手段',
        '当前珠宝、专精与药水栏均未检出「无法被施加腐化之血」或解流血/腐化之血药水。',
        '建议低成本挑选 1 颗带「无法被施加腐化之血」腐化基底的珠宝、点出防护专精，或在药剂后缀洗出解流血/腐化之血。'
      )
    }
    if (mech.chaosInoculation && !hasStunMitigationSource(snapshot, mech)) {
      add(
        'info',
        'defense',
        '异灵之体（CI）未检测到明确免晕手段',
        '异灵之体虽按转 CI 前基础生命计算晕眩阈值，但低血基数在高阶刷图仍较易被连续硬直（若已启用「惊海之王」万神殿可忽略）。',
        '建议通过升级版「惊海之王」万神殿、护盾晕眩阈值专精、免晕珠宝/药剂或相关升华保障输出与走位流畅度。'
      )
    }
  }

  // 15. Empty Jewel Sockets & Cluster Jewel Redundant Small Passives Audit
  const jewelAudit = snapshot?.jewelAudit || null
  const emptySockets = Array.isArray(jewelAudit?.emptySockets) ? jewelAudit.emptySockets : []
  if (emptySockets.length) {
    const emptyDesc = emptySockets.map(s => {
      if (s.kind === 'abyssal') {
        const parentZh = pobLocalizer.slotName(s.parentSlot || '') || s.parentSlot || '装备'
        const itemLabel = pobLocalizer.cleanDisplayItemName(s.itemName, s.baseName) || s.itemName || ''
        return `${parentZh}${itemLabel ? `「${itemLabel}」` : ''}空深渊孔`
      }
      return s.kind === 'cluster' ? `星团子珠宝孔 (#${s.nodeId})` : `天赋珠宝孔 (#${s.nodeId})`
    })
    add(
      'warning',
      'gear',
      `检测到 ${emptySockets.length} 个空置珠宝孔`,
      emptyDesc.join('、'),
      '已点亮的天赋/星团珠宝孔或装备深渊孔未镶嵌珠宝会白白浪费词缀与天赋点，请及时补插合适珠宝或退回多余点数。'
    )
  }

  const redundantClusters = Array.isArray(jewelAudit?.redundantClusters) ? jewelAudit.redundantClusters : []
  if (redundantClusters.length) {
    const totalSaved = redundantClusters.reduce((acc, c) => acc + Math.max(0, Number(c.savedPoints || 0)), 0)
    if (totalSaved > 0) {
      const clusterDesc = redundantClusters.map(c => {
        const sizeZh = c.clusterSize === 'Large' ? '大型星团' : (c.clusterSize === 'Medium' ? '中型星团' : '星团')
        const notablesZh = (c.notableNames || []).slice(0, 3).map(n => pobLocalizer.passive(n) || n)
        const notablePart = notablesZh.length ? `（${notablesZh.join('/')}）` : ''
        return `${sizeZh}${notablePart}可省 ${c.savedPoints} 点`
      })
      add(
        'warning',
        'gear',
        `星团珠宝存在 ${totalSaved} 个冗余过路小点可无损省下`,
        clusterDesc.join('；'),
        '经天赋图连通性校验，退回上述星团背面闭合或悬空的冗余过路小点后，所有已点亮星团大点与子珠宝插槽仍完全连通，可直接省出天赋点投入更高收益节点。'
      )
    }
  }

  // 16. DoT Hard Cap (35,791,394.1 DPS engine limit) stop-loss advisory
  const dotDpsCap = Number(m.dotDpsCap) > 0 ? Number(m.dotDpsCap) : 35791394.1
  const effectiveDotDps = Number(m.effectiveDotDps ?? m.totalDotDps ?? 0)
  const primaryDps = Number(m.primaryDps || 0)
  const dotShare = primaryDps > 0 ? effectiveDotDps / primaryDps : 0
  const dotCapRatio = Number.isFinite(Number(m.dotCapRatio)) && Number(m.dotCapRatio) > 0
    ? Number(m.dotCapRatio)
    : (dotDpsCap > 0 ? effectiveDotDps / dotDpsCap : 0)
  const isDotPrimary = effectiveDotDps > 0 && (primaryDps <= 0 || dotShare >= thresholds.dotPrimaryShareMin)

  if (isDotPrimary) {
    if (m.isDotCapped === true || dotCapRatio >= thresholds.dotCapRatioWarn) {
      const shareText = primaryDps > 0 ? `，占总输出 ${Math.min(100, Math.round(dotShare * 100))}%` : ''
      const uncapped = Number(m.uncappedDotDps || 0)
      const overflowNote = uncapped > dotDpsCap * 1.02
        ? `（未截断理论持续伤约 ${formatCompactDpsZh(uncapped)}/秒，溢出部分已被引擎截断）`
        : ''
      add(
        'info',
        'offense',
        '持续伤害已触及引擎上限（3,579 万/秒）',
        `单目标持续伤害已触及游戏引擎上限（3,579 万/秒，当前 ${formatCompactDpsZh(effectiveDotDps)}/秒${shareText}）${overflowNote}，继续堆叠纯伤害词缀实战无额外单体收益。`,
        '建议优先提升生存一击线、移速、清图范围或伤害叠层速度，避免把预算浪费在溢出持续伤害上。'
      )
    } else if (dotCapRatio >= thresholds.dotCapRatioNear) {
      const remainDps = Math.max(0, dotDpsCap - effectiveDotDps)
      const pctText = Math.round(dotCapRatio * 100)
      const remainPct = Math.max(1, Math.round((1 - dotCapRatio) * 100))
      add(
        'info',
        'offense',
        `持续伤害逼近引擎上限（${pctText}%）`,
        `当前单目标持续伤害约 ${formatCompactDpsZh(effectiveDotDps)}/秒，距离游戏引擎硬上限（3,579 万/秒）仅剩约 ${formatCompactDpsZh(remainDps)}/秒（约 ${remainPct}% 提升空间）。`,
        '后续换装与加点可提前留意封顶空间，适度向生存一击线、移速或清图范围倾斜预算。'
      )
    }
  }

  // 17. Trigger Build (CoC / CwC / Spellslinger / Cospri / Mjolner / Wardloop) Cooldown & Attack Speed Breakpoint Audit
  // Zero-false-positive gate: ONLY run when triggerProfile.isApplicable === true (main/FullDPS damage skill itself is cooldown-triggered).
  const tp = m.triggerProfile && typeof m.triggerProfile === 'object' ? m.triggerProfile : null
  if (tp && tp.isApplicable === true) {
    const triggerRateCap = Number(tp.triggerRateCap || 0)
    const skillTriggerRate = Number(tp.skillTriggerRate || 0)
    const effectiveSourceRate = Number(tp.effectiveSourceRate || 0)
    const cdrPct = Number.isFinite(Number(tp.cdrPct)) ? Math.round(Number(tp.cdrPct)) : 0
    const skillLabel = tp.skillNameZh || pobLocalizer.skill(tp.skillName || '') || tp.skillName || '主力触发技能'
    const cooldownMs = Number(tp.actionCooldownTickRounded || tp.skillCooldown || 0) * 1000
    const extraCdrNeeded = Number.isFinite(Number(tp.extraCdrNeeded)) && Number(tp.extraCdrNeeded) > 0
      ? Math.ceil(Number(tp.extraCdrNeeded))
      : 0
    const nextTriggerRateCap = Number(tp.nextTriggerRateCap || 0)
    const isOverspeed = tp.isOverspeed === true || (
      triggerRateCap > 0 &&
      effectiveSourceRate > triggerRateCap * 1.015 &&
      skillTriggerRate > 0 &&
      skillTriggerRate < triggerRateCap * thresholds.triggerOverspeedToleranceRatio
    )

    if (isOverspeed && triggerRateCap > 0) {
      const safeMaxRate = Number(tp.targetMaxSourceRate) > 0
        ? Number(tp.targetMaxSourceRate)
        : Math.max(0.01, Math.floor((triggerRateCap - 0.01) * 100) / 100)
      const lossPct = Math.max(1, Math.round((1 - Math.min(1, skillTriggerRate / triggerRateCap)) * 100))
      const overspeedCdrNeed = Number(tp.overspeedExtraCdrNeeded || extraCdrNeeded || 0)
      const targetCdrPct = cdrPct + overspeedCdrNeed
      const cdrHint = overspeedCdrNeed > 0
        ? `；或补充 +${overspeedCdrNeed}% 冷却恢复速率（总计达到 ${targetCdrPct}% 档位）以承接当前攻速`
        : ''
      add(
        'warning',
        'offense',
        `触发源攻速超档错帧（${effectiveSourceRate.toFixed(2)} > 上限 ${triggerRateCap.toFixed(2)} 次/秒）`,
        `主力触发技能「${skillLabel}」当前冷却恢复速率 ${cdrPct}%（冷却档位 ${cooldownMs > 0 ? `${Math.round(cooldownMs)}ms · ` : ''}上限 ${triggerRateCap.toFixed(2)} 次/秒），但触发源有效攻速/施法频率达 ${effectiveSourceRate.toFixed(2)} 次/秒，触发源攻速已超出当前冷却档位上限，导致实战丢帧掉触发（实算触发率跌至 ${skillTriggerRate.toFixed(2)} 次/秒，损失约 ${lossPct}%）。`,
        `建议将触发源攻速/施法频率压低至 ${safeMaxRate.toFixed(2)} 次/秒以内${cdrHint}。`
      )
    } else if (
      extraCdrNeeded > 0 &&
      extraCdrNeeded <= thresholds.triggerNextBreakpointMaxExtraCdr &&
      triggerRateCap > 0
    ) {
      const targetCdrPct = cdrPct + extraCdrNeeded
      const nextCapText = nextTriggerRateCap > triggerRateCap
        ? `（触发上限 ${triggerRateCap.toFixed(2)} → ${nextTriggerRateCap.toFixed(2)} 次/秒）`
        : ''
      add(
        'info',
        'offense',
        `临近下一触发冷却档位（仅差 +${extraCdrNeeded}% 冷却恢复）`,
        `主力触发技能「${skillLabel}」当前冷却恢复速率 ${cdrPct}%（档位上限 ${triggerRateCap.toFixed(2)} 次/秒），距离下一服务器帧冷却档位（${targetCdrPct}%）仅差 +${extraCdrNeeded}% 冷却恢复速率${nextCapText}。`,
        `建议在腰带/鞋子词缀、深渊珠宝或提高冷却辅助宝石等级补足 +${extraCdrNeeded}% 冷却恢复速率即可解锁下一档触发频率上限，并同步匹配触发源攻速。`
      )
    }
  }

  // 18. Permanent / Critical Minion Survivability Audit (auto-exempt temporary, undamagable, Minion Instability)
  const rawMinionList = Array.isArray(snapshot?.minionSurvivalList) ? snapshot.minionSurvivalList : []
  let auditedMinions = rawMinionList.filter(item =>
    item &&
    item.known === true &&
    item.hasMinionInstability !== true &&
    item.tier !== 'exempt' &&
    item.tier !== 'temporary' &&
    item.tier !== 'utility_golem'
  )
  // Legacy fallback: snapshot lacks minionSurvivalList but carries main minion metrics
  if (
    auditedMinions.length === 0 &&
    m.minionSurvivalKnown === true &&
    m.minionSurvivalProtected === true &&
    m.hasMinionInstability !== true
  ) {
    auditedMinions = [{
      key: 'main',
      skillName: snapshot?.summary?.mainSkillName || '',
      skillNameZh: snapshot?.summary?.mainSkillNameZh || pobLocalizer.skill(snapshot?.summary?.mainSkillName || '') || '主力召唤物',
      isMain: true,
      tier: m.minionSurvivalTier || 'permanent',
      protected: true,
      known: true,
      life: Number(m.minionLife) || 0,
      energyShield: Number(m.minionEnergyShield) || 0,
      ehp: Number(m.minionEhp) || 0,
      physMaxHit: Number(m.minionPhysMaxHit) || 0,
      eleMaxHit: Number(m.minionEleMaxHit) || 0,
      fireRes: Number(m.minionFireRes) || 0,
      fireResMax: Number(m.minionFireResMax) || 75,
      coldRes: Number(m.minionColdRes) || 0,
      coldResMax: Number(m.minionColdResMax) || 75,
      lightningRes: Number(m.minionLightningRes) || 0,
      lightningResMax: Number(m.minionLightningResMax) || 75,
      chaosRes: Number(m.minionChaosRes) || 0,
      chaosResMax: Number(m.minionChaosResMax) || 75,
      lifeRegen: Number(m.minionLifeRegen) || 0,
      esRegen: Number(m.minionEsRegen) || 0,
      lifeLeechRate: Number(m.minionLifeLeechRate) || 0
    }]
  }

  if (auditedMinions.length > 0) {
    const protectedMinions = auditedMinions.filter(x => x.protected === true)
    const autoResummonMinions = auditedMinions.filter(x => x.tier === 'auto_resummon')
    const minionLifeFloor = charLevel >= 83 ? 12000 : (charLevel >= 68 ? 7000 : 0)
    const minionPhysFloor = charLevel >= 83 ? 15000 : (charLevel >= 68 ? 9000 : 0)

    const resolveMinionName = (item) => {
      const base = item.skillNameZh || pobLocalizer.skill(item.skillName || '') || item.skillName || '召唤物'
      return item.isMain ? `${base}（主力）` : `${base}（副召唤）`
    }

    const eleUncappedParts = []
    let hasCriticalEleUncap = false
    const lowChaosParts = []
    let hasCriticalNegChaos = false
    const fragileParts = []
    const weakSustainParts = []

    for (const item of protectedMinions) {
      const mName = resolveMinionName(item)
      const fRes = Number(item.fireRes) || 0
      const fMax = Number(item.fireResMax) || 75
      const cRes = Number(item.coldRes) || 0
      const cMax = Number(item.coldResMax) || 75
      const lRes = Number(item.lightningRes) || 0
      const lMax = Number(item.lightningResMax) || 75
      const chRes = Number(item.chaosRes) || 0
      const missingEle = []
      if (fRes < fMax - 0.5) missingEle.push(`火 ${Math.round(fRes)}/${Math.round(fMax)}%`)
      if (cRes < cMax - 0.5) missingEle.push(`冰 ${Math.round(cRes)}/${Math.round(cMax)}%`)
      if (lRes < lMax - 0.5) missingEle.push(`闪 ${Math.round(lRes)}/${Math.round(lMax)}%`)
      if (missingEle.length > 0) {
        eleUncappedParts.push(`${mName}：${missingEle.join(' / ')}`)
        const maxGap = Math.max(fMax - fRes, cMax - cRes, lMax - lRes)
        if (item.tier === 'critical' || item.isMain || maxGap >= 15) {
          hasCriticalEleUncap = true
        }
      }

      if (chRes < 0) {
        lowChaosParts.push(`${mName} 混抗 ${Math.round(chRes)}%`)
        if (item.tier === 'critical' || item.isMain) hasCriticalNegChaos = true
      } else if (item.tier === 'critical' && chRes < 20 && charLevel >= 75) {
        lowChaosParts.push(`${mName} 混抗 ${Math.round(chRes)}%（建议 ≥ 20%）`)
      }

      const pool = (Number(item.life) || 0) + (Number(item.energyShield) || 0)
      const pHit = Number(item.physMaxHit) || 0
      if (minionLifeFloor > 0 && (pool < minionLifeFloor || (pHit > 0 && pHit < minionPhysFloor))) {
        fragileParts.push(`${mName}（血+盾 ${Math.round(pool).toLocaleString()}，物理一击线 ${Math.round(pHit).toLocaleString()}）`)
      }

      const regenSum = (Number(item.lifeRegen) || 0) + (Number(item.esRegen) || 0) + (Number(item.lifeLeechRate) || 0)
      if (charLevel >= 75 && Number(item.life) > 0 && regenSum < Number(item.life) * 0.015) {
        weakSustainParts.push(`${mName}（回复约 ${Math.round(regenSum)}/秒）`)
      }
    }

    if (eleUncappedParts.length > 0) {
      add(
        hasCriticalEleUncap ? 'critical' : 'warning',
        'defense',
        '常驻召唤物元素抗性未达上限',
        eleUncappedParts.join('；'),
        '未满抗的常驻召唤物与幻化守卫/辅助灵体在元素爆发下极易暴毙，优先通过天赋「不屈大军 / 坟墓意图」、骨环戒指、元素大军辅助或元素净化补满 75% 全抗。'
      )
    }

    if (lowChaosParts.length > 0) {
      add(
        hasCriticalNegChaos ? 'critical' : 'warning',
        'defense',
        hasCriticalNegChaos ? '常驻召唤物混沌抗性为负' : '关键召唤物混沌抗性偏低',
        lowChaosParts.join('；'),
        '高阶毒伤、腐蚀地面与混沌怪群容易直接击穿低混抗召唤物，建议通过天赋「坟墓意图」、骨环戒指混沌抗或星团大点「恐惧行军 / 腐朽结界」补正混沌抗性。'
      )
    }

    if (fragileParts.length > 0) {
      add(
        'warning',
        'defense',
        '常驻召唤物血量或物理一击线偏低',
        fragileParts.join('；'),
        '建议提升召唤宝石等级（头盔/武器 +2 召唤宝石等级）、补充召唤物最大生命天赋/星团（如「生于死 / 焕新」），或为幻化守卫/辅助灵体连接「肉盾辅助 / 召唤物生命辅助」。'
      )
    }

    if (weakSustainParts.length > 0) {
      add(
        'warning',
        'defense',
        '常驻召唤物缺少持续回复手段',
        weakSustainParts.join('；'),
        '长战与持续地面伤害会逐步耗死缺少回复的召唤物，建议点出「召唤物每秒回复生命 / 死亡回血」专精、使用「活力」光环或携带「焕新 / 盛宴魔鬼」星团。'
      )
    }

    if (
      protectedMinions.length > 0 &&
      eleUncappedParts.length === 0 &&
      lowChaosParts.length === 0 &&
      fragileParts.length === 0 &&
      weakSustainParts.length === 0
    ) {
      const okSummary = protectedMinions.slice(0, 3).map(item => {
        const nm = item.skillNameZh || pobLocalizer.skill(item.skillName || '') || item.skillName
        return `${nm} 血量 ${Math.round(Number(item.life) || 0).toLocaleString()} / 抗性 ${Math.round(Number(item.fireRes) || 0)}%`
      }).join('；')
      add(
        'ok',
        'defense',
        '常驻召唤物生存防线稳健',
        okSummary
      )
    }

    if (autoResummonMinions.length > 0) {
      add(
        'info',
        'defense',
        '已识别「原始霸主」：魔像免疫元素伤害并自动重召',
        `${autoResummonMinions.map(g => g.skillNameZh || pobLocalizer.skill(g.skillName || '') || g.skillName).join('、')}已受元素使「原始霸主（Liege of the Primordial）」保护：免疫全部元素伤害且死亡 4 秒后自动重召，已自动免除元素抗性与红线拦截。`,
        '无需额外为魔像堆叠元素抗性。'
      )
    }
  }

  const order = { critical: 0, warning: 1, info: 2, ok: 3 }
  findings.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9))
  const criticalCount = findings.filter(f => f.severity === 'critical').length
  const warningCount = findings.filter(f => f.severity === 'warning').length
  const healthModel = evaluateBuildHealth(snapshot, {
    scenario: options?.scenario || 'pinnacle',
    stageMode: options?.stageMode || 'smooth',
    stage: options?.stage || null,
    mercenaryConfig,
    resistanceProfile
  })

  return {
    healthScore: healthModel.healthScore,
    healthScoreInt: healthModel.healthScoreInt,
    healthScoreExact: healthModel.healthScoreExact,
    criticalCount,
    warningCount,
    resistanceProfile,
    mechanics,
    findings,
    healthModel
  }
}
