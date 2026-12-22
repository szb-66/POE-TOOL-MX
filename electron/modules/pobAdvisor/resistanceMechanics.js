const ELEMENT_META = Object.freeze({
  fire: { key: 'fire', nameZh: '火焰抗性', shortZh: '火抗', targetShort: '火', resField: 'fireRes', maxField: 'fireResMax', overField: 'fireResOverCap' },
  cold: { key: 'cold', nameZh: '冰霜抗性', shortZh: '冰抗', targetShort: '冰', resField: 'coldRes', maxField: 'coldResMax', overField: 'coldResOverCap' },
  lightning: { key: 'lightning', nameZh: '闪电抗性', shortZh: '闪抗', targetShort: '闪', resField: 'lightningRes', maxField: 'lightningResMax', overField: 'lightningResOverCap' },
  chaos: { key: 'chaos', nameZh: '混沌抗性', shortZh: '混抗', targetShort: '混', resField: 'chaosRes', maxField: 'chaosResMax', overField: 'chaosResOverCap' }
})

const DAMAGE_KEYS = ['physical', 'fire', 'cold', 'lightning', 'chaos']
const ELEMENTAL_KEYS = ['fire', 'cold', 'lightning']

function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function createIdentityShiftMatrix() {
  const matrix = {}
  for (const src of DAMAGE_KEYS) {
    matrix[src] = {}
    for (const dst of DAMAGE_KEYS) {
      matrix[src][dst] = src === dst ? 100 : 0
    }
  }
  return matrix
}

function normalizeLuaShiftMatrix(raw) {
  if (!raw || typeof raw !== 'object') return null
  const matrix = createIdentityShiftMatrix()
  let hasAny = false
  for (const src of DAMAGE_KEYS) {
    const row = raw[src] || raw[src[0].toUpperCase() + src.slice(1)]
    if (!row || typeof row !== 'object') continue
    hasAny = true
    let outSum = 0
    for (const dst of DAMAGE_KEYS) {
      if (dst === src) continue
      const v = Math.max(0, num(row[dst] ?? row[dst[0].toUpperCase() + dst.slice(1)], 0))
      matrix[src][dst] = v
      outSum += v
    }
    const explicitSelf = row[src] ?? row[src[0].toUpperCase() + src.slice(1)]
    matrix[src][src] = explicitSelf != null
      ? Math.max(0, Math.min(100, num(explicitSelf, 100 - outSum)))
      : Math.max(0, 100 - outSum)
  }
  return hasAny ? matrix : null
}

function stripPobModTags(line) {
  return String(line || '').replace(/^(?:\{[^}]+\}\s*)+/g, '').trim()
}

function collectEquipmentCorpus(snapshot) {
  const itemNames = []
  const modLines = []
  const keystones = new Set()
  const activeSkills = new Set()

  for (const ks of snapshot?.metrics?.allocatedKeystones || []) {
    const s = String(ks || '').trim().toLowerCase()
    if (s) keystones.add(s)
  }
  for (const p of snapshot?.allocatedPassives || []) {
    const name = String(p?.name || '').trim().toLowerCase()
    if (name && (p.type === 'Keystone' || p.type === 'Notable' || p.type === 'Ascendancy')) {
      keystones.add(name)
    }
    for (const stat of p?.stats || []) {
      const line = stripPobModTags(stat)
      if (line) modLines.push(line)
    }
  }
  for (const slot of snapshot?.slots || []) {
    if (slot?.equipped === false) continue
    if (slot?.name) itemNames.push(String(slot.name))
    if (slot?.nameZh) itemNames.push(String(slot.nameZh))
    for (const mod of slot?.mods || []) {
      const line = stripPobModTags(mod)
      if (line) modLines.push(line)
    }
  }
  for (const jewel of snapshot?.jewels || []) {
    if (jewel?.name) itemNames.push(String(jewel.name))
    if (jewel?.nameZh) itemNames.push(String(jewel.nameZh))
    for (const mod of jewel?.mods || []) {
      const line = stripPobModTags(mod)
      if (line) modLines.push(line)
    }
  }
  for (const flask of snapshot?.flasks || []) {
    if (flask?.active === false) continue
    if (flask?.name) itemNames.push(String(flask.name))
    if (flask?.baseName) itemNames.push(String(flask.baseName))
    for (const mod of flask?.mods || []) {
      const line = stripPobModTags(mod)
      if (line) modLines.push(line)
    }
  }
  for (const group of snapshot?.skills || []) {
    if (group?.enabled === false) continue
    for (const gem of group?.gems || []) {
      if (gem?.enabled === false) continue
      const name = String(gem?.name || '').trim().toLowerCase()
      if (name) activeSkills.add(name)
    }
  }

  return {
    itemNames,
    itemNamesLower: itemNames.map(s => s.toLowerCase()),
    modLines,
    keystones,
    activeSkills,
    hasSkillsList: Array.isArray(snapshot?.skills) && snapshot.skills.length > 0
  }
}

function addShift(matrix, srcTypes, dstType, pct) {
  if (!(pct > 0)) return
  for (const src of srcTypes) {
    if (src === dstType || !matrix[src]) continue
    matrix[src][dstType] = (matrix[src][dstType] || 0) + pct
  }
}

function finalizeShiftMatrix(matrix) {
  for (const src of DAMAGE_KEYS) {
    let outSum = 0
    for (const dst of DAMAGE_KEYS) {
      if (dst !== src) outSum += matrix[src][dst] || 0
    }
    matrix[src][src] = Math.max(0, 100 - outSum)
  }
  return matrix
}

function resolveSourceTypes(rawSrc) {
  const s = String(rawSrc || '').trim().toLowerCase()
  if (s === 'elemental') return ['fire', 'cold', 'lightning']
  if (s === 'cold and lightning' || s === 'lightning and cold') return ['cold', 'lightning']
  if (s === 'fire and lightning' || s === 'lightning and fire') return ['fire', 'lightning']
  if (s === 'fire and cold' || s === 'cold and fire') return ['fire', 'cold']
  if (DAMAGE_KEYS.includes(s)) return [s]
  return []
}

function checkAuraConditionMet(lineLower, corpus) {
  const auraMatch = lineLower.match(/while affected by (purity of fire|purity of ice|purity of lightning|purity of elements|zealotry|determination|grace|discipline|hatred|wrath|anger)/i)
  if (!auraMatch) return true
  if (!corpus.hasSkillsList) return true
  const auraName = auraMatch[1].toLowerCase()
  for (const sk of corpus.activeSkills) {
    if (sk === auraName || sk === `vaal ${auraName}`) return true
  }
  return false
}

function hasUnverifiedShiftCondition(lineLower) {
  if (/\bif\s+\d+\s+.*\bequipped\b/i.test(lineLower)) return true
  if (/\bwhile\s+(?:on\s+)?(?:low\s+life|full\s+life|low\s+energy\s+shield|full\s+energy\s+shield|channelling|moving|stationary|standing|leeching|fortified|phasing|elusive|dual\s+wielding|holding\s+a\s+shield)\b/i.test(lineLower)) return true
  if (/\b(?:recently|when\s+hit|if\s+you(?:'ve|\s+have)\s+)/i.test(lineLower)) return true
  return false
}

function inferShiftMatricesFromCorpus(corpus) {
  const hit = createIdentityShiftMatrix()
  const dot = createIdentityShiftMatrix()

  const hasDivineFlesh =
    corpus.keystones.has('divine flesh') ||
    corpus.keystones.has('神圣血肉') ||
    corpus.itemNamesLower.some(n => n.includes("mahuxotl's machination") || n.includes('玛哈佐特尔')) ||
    corpus.modLines.some(l => /^divine flesh$/i.test(l.trim()))

  const hasTemperedByWar =
    corpus.keystones.has('tempered by war') ||
    corpus.keystones.has('百战炼躯') ||
    corpus.modLines.some(l => /^tempered by war$/i.test(l.trim()))

  let explicitDivineFleshLine = false
  let explicitTemperedByWarLine = false

  for (const rawLine of corpus.modLines) {
    const clean = stripPobModTags(rawLine)
    const lower = clean.toLowerCase()
    if (!checkAuraConditionMet(lower, corpus)) continue
    if (hasUnverifiedShiftCondition(lower)) continue

    // e.g. "30% of Cold and Lightning Damage taken as Fire Damage while affected by Purity of Fire"
    // e.g. "50% of Elemental Damage taken as Chaos Damage"
    // e.g. "100% of Cold and Lightning Damage from Hits taken as Fire Damage"
    const m = lower.match(
      /^(\d+)%\s+of\s+(physical|fire|cold|lightning|chaos|elemental|cold and lightning|lightning and cold|fire and lightning|lightning and fire|fire and cold|cold and fire)\s+damage\s+(from hits\s+|over time\s+)?taken as\s+(physical|fire|cold|lightning|chaos)(?:\s+damage)?/i
    )
    if (!m) continue
    const pct = Number(m[1]) || 0
    const srcTypes = resolveSourceTypes(m[2])
    const qualifier = (m[3] || '').trim()
    const dstType = m[4].toLowerCase()
    if (!srcTypes.length || !DAMAGE_KEYS.includes(dstType) || pct <= 0) continue

    if (m[2] === 'elemental' && dstType === 'chaos' && !qualifier && pct === 50) {
      explicitDivineFleshLine = true
    }
    if ((m[2] === 'cold and lightning' || m[2] === 'lightning and cold') && dstType === 'fire' && !qualifier && pct === 50) {
      explicitTemperedByWarLine = true
    }

    if (qualifier === 'from hits') {
      addShift(hit, srcTypes, dstType, pct)
    } else if (qualifier === 'over time') {
      addShift(dot, srcTypes, dstType, pct)
    } else {
      addShift(hit, srcTypes, dstType, pct)
      addShift(dot, srcTypes, dstType, pct)
    }
  }

  if (hasDivineFlesh && !explicitDivineFleshLine) {
    addShift(hit, ['fire', 'cold', 'lightning'], 'chaos', 50)
    addShift(dot, ['fire', 'cold', 'lightning'], 'chaos', 50)
  }
  if (hasTemperedByWar && !explicitTemperedByWarLine) {
    addShift(hit, ['cold', 'lightning'], 'fire', 50)
    addShift(dot, ['cold', 'lightning'], 'fire', 50)
  }

  return {
    hit: finalizeShiftMatrix(hit),
    dot: finalizeShiftMatrix(dot)
  }
}

function summarizeShiftDestinations(row, srcKey) {
  const parts = []
  let totalOut = 0
  let dominantDst = ''
  let dominantPct = 0
  for (const dst of DAMAGE_KEYS) {
    if (dst === srcKey) continue
    const pct = Math.round(num(row?.[dst], 0))
    if (pct > 0) {
      totalOut += pct
      if (pct > dominantPct) {
        dominantPct = pct
        dominantDst = dst
      }
      const dstLabel = dst === 'physical' ? '物理' : (ELEMENT_META[dst]?.targetShort || dst)
      parts.push(`${pct}%转${dstLabel}`)
    }
  }
  return {
    totalOut: Math.min(100, totalOut),
    dominantDst,
    dominantPct,
    text: parts.join(' + ')
  }
}

function collectConversionSourceNames(corpus) {
  const names = []
  const patterns = [
    [/sublime vision|崇高愿景/i, '崇高愿景'],
    [/tempered by war|百战炼躯/i, '百战炼躯'],
    [/divine flesh|神圣血肉/i, '神圣血肉'],
    [/mahuxotl's machination|玛哈佐特尔/i, '玛哈佐特尔的诡计'],
    [/dawnbreaker|破晓者/i, '破晓者'],
    [/font of thunder|雷霆之源/i, '雷霆之源'],
    [/watcher's eye|守望之眼/i, '守望之眼'],
    [/eyes of the greatwolf|大狼之眼/i, '大狼之眼'],
    [/avian twins|双鸟魔符/i, '双鸟魔符'],
    [/incandescent heart|燃尽之心/i, '燃尽之心'],
    [/taste of hate|恨意/i, '恨意'],
    [/bound by destiny|命运羁绊/i, '命运羁绊'],
    [/cloak of flame|烈焰之袍/i, '烈焰之袍'],
    [/lightning coil|雷语/i, '雷语'],
    [/crystal vault|冰晶之库/i, '冰晶之库'],
    [/rat cage|鼠笼/i, '鼠笼']
  ]
  const haystack = [
    ...corpus.itemNames,
    ...corpus.keystones,
    ...corpus.modLines
  ].join('\n')
  for (const [re, label] of patterns) {
    if (re.test(haystack) && !names.includes(label)) {
      names.push(label)
    }
  }
  return names
}

/**
 * Analyze all resistance-related special defense mechanics for a PoB snapshot.
 * Prefers native PoB Lua calculation data (metrics.defenseMechanics) when present,
 * and falls back to equipment/jewel/flask/passive inspection for cached snapshots or unit tests.
 */
export function analyzeResistanceProfile(snapshot = {}, options = {}) {
  const m = snapshot?.metrics || {}
  const luaMech = m.defenseMechanics && typeof m.defenseMechanics === 'object' ? m.defenseMechanics : {}
  const corpus = collectEquipmentCorpus(snapshot)
  const modCorpusLower = corpus.modLines.join('\n').toLowerCase()
  const itemCorpusLower = corpus.itemNamesLower.join('\n')

  const luaHitShift = normalizeLuaShiftMatrix(luaMech.damageShift?.hit)
  const luaDotShift = normalizeLuaShiftMatrix(luaMech.damageShift?.dot)
  const fallbackShifts = (!luaHitShift || !luaDotShift) ? inferShiftMatricesFromCorpus(corpus) : null
  const hitShift = luaHitShift || fallbackShifts.hit
  const dotShift = luaDotShift || fallbackShifts.dot

  // Override resistance / max resistance detection
  const overrideRes = {
    fire: luaMech.overrideRes?.fire ?? null,
    cold: luaMech.overrideRes?.cold ?? null,
    lightning: luaMech.overrideRes?.lightning ?? null,
    chaos: luaMech.overrideRes?.chaos ?? null
  }
  const overrideResMax = {
    fire: luaMech.overrideResMax?.fire ?? null,
    cold: luaMech.overrideResMax?.cold ?? null,
    lightning: luaMech.overrideResMax?.lightning ?? null,
    chaos: luaMech.overrideResMax?.chaos ?? null
  }

  if (/elemental resistances are zero/i.test(modCorpusLower)) {
    overrideRes.fire = overrideRes.fire ?? 0
    overrideRes.cold = overrideRes.cold ?? 0
    overrideRes.lightning = overrideRes.lightning ?? 0
  }
  if (/chaos resistance is zero/i.test(modCorpusLower)) {
    overrideRes.chaos = overrideRes.chaos ?? 0
  }
  for (const el of ELEMENTAL_KEYS) {
    if (overrideRes[el] == null) {
      const fixMatch = modCorpusLower.match(new RegExp(`^${el} resistance is (\\d+)%$`, 'm'))
      if (fixMatch) overrideRes[el] = Number(fixMatch[1])
    }
  }
  const loreweaveMaxMatch = modCorpusLower.match(/your maximum resistances are (\d+)%/i)
  if (loreweaveMaxMatch) {
    const v = Number(loreweaveMaxMatch[1])
    for (const k of ['fire', 'cold', 'lightning', 'chaos']) {
      if (overrideResMax[k] == null) overrideResMax[k] = v
    }
  }

  // Detect special mechanics flags.
  // Default behavior preserves legacy b1f3ea21 contract so constraintGuard / tradeAdvisor
  // candidate filtering & ranking stay 100% invariant (including old online payloads lacking
  // after.defenseMechanics). Diagnostic/display callers opt in via { respectExplicitNonCi: true }.
  const hasCiKeystone = corpus.keystones.has('chaos inoculation') || corpus.keystones.has('混沌免疫')
  const respectExplicitNonCi = Boolean(options?.respectExplicitNonCi)
  const explicitNonCi = respectExplicitNonCi && m.chaosInoculation === false && !hasCiKeystone
  const chaosInoculation = explicitNonCi
    ? false
    : Boolean(
        respectExplicitNonCi
          ? (
              m.chaosInoculation === true ||
              hasCiKeystone ||
              (m.chaosInoculation === undefined && m.life != null && Number(m.life) === 1 && num(m.energyShield, 0) > 0)
            )
          : (
              m.chaosInoculation ||
              hasCiKeystone ||
              (m.life != null && Number(m.life) === 1 && num(m.energyShield, 0) > 0)
            )
      )

  const doryaniPrototype = Boolean(
    luaMech.ignoreLightningRes ||
    /lightning resistance does not affect lightning damage taken/i.test(modCorpusLower) ||
    /doryani's prototype|多里亚尼的原型/i.test(itemCorpusLower)
  )

  const meldingOfTheFlesh = Boolean(
    luaMech.meldingOfTheFlesh ||
    /elemental resistances are capped by your highest maximum elemental resistance instead/i.test(modCorpusLower) ||
    /melding of the flesh|梅尔丁之肉/i.test(itemCorpusLower)
  )

  const divineFlesh = Boolean(
    luaMech.divineFlesh ||
    corpus.keystones.has('divine flesh') ||
    corpus.keystones.has('神圣血肉') ||
    /mahuxotl's machination|玛哈佐特尔/i.test(itemCorpusLower) ||
    /50% of elemental damage taken as chaos/i.test(modCorpusLower) ||
    (num(hitShift.fire?.chaos, 0) >= 49 && num(hitShift.cold?.chaos, 0) >= 49 && num(hitShift.lightning?.chaos, 0) >= 49)
  )

  const temperedByWar = Boolean(
    luaMech.temperedByWar ||
    corpus.keystones.has('tempered by war') ||
    corpus.keystones.has('百战炼躯') ||
    /50% of cold and lightning damage taken as fire/i.test(modCorpusLower)
  )

  const transcendence = Boolean(
    luaMech.transcendence ||
    (num(luaMech.armourAppliesToFire, 0) > 0 && luaMech.armourDoesNotApplyToPhys) ||
    corpus.keystones.has('transcendence') ||
    corpus.keystones.has('超然') ||
    /armour applies to fire, cold and lightning damage taken from hits instead of physical/i.test(modCorpusLower)
  )

  const fourthVow = Boolean(
    num(luaMech.armourAppliesToChaos, 0) > 0 ||
    /armour also applies to chaos damage taken from hits/i.test(modCorpusLower) ||
    /the fourth vow|第四誓言/i.test(itemCorpusLower)
  )

  const taintedPact = Boolean(
    luaMech.taintedPact ||
    /taking chaos damage over time heals you instead while leeching life/i.test(modCorpusLower) ||
    /tainted pact|污秽契约/i.test(itemCorpusLower)
  )

  const eternalDamnation = Boolean(
    luaMech.eternalDamnation ||
    /gain additional elemental damage reduction equal to half your chaos resistance/i.test(modCorpusLower) ||
    /eternal damnation|永恒诅咒/i.test(itemCorpusLower)
  )

  const chaosDoesNotBypassES = Boolean(
    luaMech.chaosDoesNotBypassES ||
    /chaos damage does not bypass energy shield/i.test(modCorpusLower) ||
    /shavronne's wrappings|coruscating elixir|the ivory tower|薛朗的护身长袍|闪耀精华|象牙塔/i.test(itemCorpusLower)
  )

  const hasUniformAllMaxOverride =
    overrideResMax.fire != null &&
    overrideResMax.fire === overrideResMax.cold &&
    overrideResMax.fire === overrideResMax.lightning &&
    overrideResMax.chaos != null &&
    overrideResMax.chaos === overrideResMax.fire

  const replicaLoreweave = Boolean(
    /replica loreweave|仿品传道袍/i.test(itemCorpusLower) ||
    (!meldingOfTheFlesh && hasUniformAllMaxOverride && overrideResMax.fire < 75)
  )
  const loreweave = Boolean(
    !replicaLoreweave && (
      /loreweave|传道袍/i.test(itemCorpusLower) ||
      (!meldingOfTheFlesh && hasUniformAllMaxOverride && overrideResMax.fire >= 75)
    )
  )

  const replicaVeilOfTheNightItem = /replica veil of the night|仿品夜幕面纱/i.test(itemCorpusLower)
  const veilOfTheNightItem = /veil of the night|夜幕面纱/i.test(itemCorpusLower) && !replicaVeilOfTheNightItem
  const elementalLockedZero = overrideRes.fire === 0 && overrideRes.cold === 0 && overrideRes.lightning === 0
  const chaosLockedZero = overrideRes.chaos === 0

  const veilOfTheNight = Boolean(veilOfTheNightItem || elementalLockedZero)
  const replicaVeilOfTheNight = Boolean(replicaVeilOfTheNightItem || chaosLockedZero)

  const valako = Boolean(
    luaMech.fireMaxResToColdLight ||
    corpus.keystones.has("valako, storm's embrace") ||
    /modifiers to maximum fire resistance also apply to maximum cold and lightning resistances/i.test(modCorpusLower)
  )
  const tasalio = Boolean(
    luaMech.fireResToColdLight ||
    corpus.keystones.has('tasalio, cleansing water') ||
    /modifiers to fire resistance also apply to cold and lightning resistances/i.test(modCorpusLower)
  )

  const wiseOak = Boolean(
    /the wise oak|智者橡木/i.test(itemCorpusLower) ||
    /reduced damage taken of each element for which your uncapped elemental resistance is lowest/i.test(modCorpusLower)
  )

  const incandescentHeart = Boolean(
    /incandescent heart|燃尽之心/i.test(itemCorpusLower) ||
    /25% of elemental damage from hits taken as chaos/i.test(modCorpusLower)
  )

  const curseImmune = Boolean(
    luaMech.curseImmune ||
    /unaffected by curses|immune to curses/i.test(modCorpusLower) ||
    /atziri's reflection|阿兹里的反击/i.test(itemCorpusLower) ||
    /(?:100|1\d\d)% reduced effect of curses on you/i.test(modCorpusLower)
  )

  const conversionSources = collectConversionSourceNames(corpus)

  // Evaluate each resistance (Fire / Cold / Lightning / Chaos)
  const elements = {}
  const exemptElementalKeys = []

  for (const key of ELEMENTAL_KEYS) {
    const meta = ELEMENT_META[key]
    const val = num(m[meta.resField], 0)
    const max = num(m[meta.maxField], 75) || 75
    const hasOverCap = m[meta.overField] != null && Number.isFinite(Number(m[meta.overField]))
    const overCap = hasOverCap ? num(m[meta.overField], 0) : 0
    const hitRemainPct = Math.max(0, Math.min(100, Math.round(num(hitShift[key]?.[key], 100))))
    const dotRemainPct = Math.max(0, Math.min(100, Math.round(num(dotShift[key]?.[key], 100))))
    const hitOut = summarizeShiftDestinations(hitShift[key], key)
    const dotOut = summarizeShiftDestinations(dotShift[key], key)

    let exempt = false
    let exemptionMode = 'none'
    let exemptionReason = ''
    let badgeText = ''
    let noteText = ''
    let status = 'ok'
    let dotRiskWarn = false

    if (key === 'lightning' && doryaniPrototype) {
      exempt = true
      exemptionMode = 'ignore_self'
      exemptionReason = '多里亚尼的原型使自身闪电抗性不影响闪电承伤，护甲承接闪电击中伤害'
      badgeText = '多里亚尼'
      noteText = '自身电抗不影响电伤承伤；护甲承接闪电击中'
      status = 'exempt'
    } else if (overrideRes[key] === 0) {
      exempt = true
      exemptionMode = 'locked_zero'
      exemptionReason = '装备机制将元素抗性强制锁定为 0%，无法通过堆抗提高'
      badgeText = '锁零机制'
      noteText = '机制强制锁定为 0%，豁免未满红线'
      status = 'exempt'
    } else if (hitRemainPct <= 0 && dotRemainPct <= 0) {
      exempt = true
      exemptionMode = 'full_conversion'
      const dstLabel = hitOut.dominantPct >= 99 && hitOut.dominantDst
        ? (hitOut.dominantDst === 'physical' ? '物理' : (ELEMENT_META[hitOut.dominantDst]?.targetShort || hitOut.dominantDst))
        : ''
      badgeText = dstLabel ? `100%转${dstLabel}` : '100%转伤'
      exemptionReason = `承受的${meta.nameZh.replace('抗性', '')}击中与持续伤害已 100% 转换（${hitOut.text || '全额转出'}）`
      noteText = `击中转出 100% · 持续转出 100%${conversionSources.length ? `（${conversionSources.join(' + ')}）` : ''}`
      status = 'exempt'
    } else if (hitRemainPct <= 0 && dotRemainPct <= 25) {
      exempt = true
      exemptionMode = 'hit_full_dot_high'
      const dstLabel = hitOut.dominantPct >= 75 && hitOut.dominantDst
        ? (hitOut.dominantDst === 'physical' ? '物理' : (ELEMENT_META[hitOut.dominantDst]?.targetShort || hitOut.dominantDst))
        : ''
      badgeText = dstLabel ? `转${dstLabel}为主` : '高转豁免'
      exemptionReason = `${meta.nameZh.replace('抗性', '')}击中伤害已 100% 转出，持续伤害转出 ${100 - dotRemainPct}%（仅余 ${dotRemainPct}% 持续伤）`
      noteText = `击中转出 100% · 持续转出 ${100 - dotRemainPct}%（残留 ${dotRemainPct}% 持续伤）`
      status = 'exempt'
    } else if (hitRemainPct <= 0 && dotRemainPct > 25) {
      exempt = true
      exemptionMode = 'hit_only_conversion'
      badgeText = '击中转伤'
      exemptionReason = `${meta.nameZh.replace('抗性', '')}击中伤害已 100% 转出，但持续伤害仍有 ${dotRemainPct}% 未转换`
      dotRiskWarn = val < 0 || (dotRemainPct >= 50 && val < Math.min(max, 50))
      noteText = dotRiskWarn && val >= 0
        ? `击中转出 100% · 持续未转 ${dotRemainPct}%（当前 ${Math.round(val)}% 偏低，留意持续地面）`
        : `击中转出 100% · 持续未转 ${dotRemainPct}%（留意元素持续地面）`
      status = dotRiskWarn ? 'warn' : 'exempt'
    } else {
      // Standard checked elemental resistance
      if (val < max) {
        status = 'danger'
        badgeText = `缺 ${Math.ceil(max - val)}%`
        noteText = `未达上限 ${Math.round(max)}%`
      } else if (hasOverCap && overCap < 15 && overrideRes[key] == null && !curseImmune) {
        status = 'warn'
        badgeText = `溢出 +${Math.round(overCap)}`
        noteText = `已满 ${Math.round(max)}%，但溢出偏低（+${Math.round(overCap)}%）`
      } else {
        status = 'ok'
        badgeText = overrideRes[key] != null
          ? `锁定 ${Math.round(val)}%`
          : (overCap > 0 ? `溢出 +${Math.round(overCap)}` : '已满抗')
        noteText = overrideRes[key] != null
          ? `固定锁定 ${Math.round(val)}%`
          : `已达上限 ${Math.round(max)}%（溢出 +${Math.round(overCap)}%）`
      }
      if (hitOut.totalOut > 0) {
        noteText += ` · 击中已转出 ${hitOut.totalOut}%（${hitOut.text}）`
      }
    }

    if (exempt) exemptElementalKeys.push(key)

    elements[key] = {
      key,
      nameZh: meta.nameZh,
      shortZh: meta.shortZh,
      value: Math.round(val),
      max: Math.round(max),
      overCap: Math.round(overCap),
      hasOverCap,
      hitRemainPct,
      dotRemainPct,
      hitShiftOutPct: 100 - hitRemainPct,
      dotShiftOutPct: 100 - dotRemainPct,
      hitShiftText: hitOut.text,
      dotShiftText: dotOut.text,
      overrideFixed: overrideRes[key] != null,
      overrideMaxFixed: overrideResMax[key] != null,
      exempt,
      exemptionMode,
      exemptionReason,
      dotRiskWarn,
      status,
      badgeText,
      noteText
    }
  }

  // Evaluate Chaos Resistance
  const chaosVal = num(m.chaosRes, 0)
  const chaosMax = num(m.chaosResMax, 75) || 75
  const chaosOver = num(m.chaosResOverCap, 0)
  const chaosHitRemain = Math.max(0, Math.min(100, Math.round(num(hitShift.chaos?.chaos, 100))))
  const chaosDotRemain = Math.max(0, Math.min(100, Math.round(num(dotShift.chaos?.chaos, 100))))
  let chaosExempt = false
  let chaosExemptionMode = 'none'
  let chaosExemptionReason = ''
  let chaosStatus = 'ok'
  let chaosBadge = ''
  let chaosNote = ''

  if (chaosInoculation) {
    chaosExempt = true
    chaosExemptionMode = 'immune'
    chaosExemptionReason = '混沌免疫（CI）已生效，完全免疫混沌伤害'
    chaosStatus = 'exempt'
    chaosBadge = 'CI 生效'
    chaosNote = incandescentHeart
      ? `CI 完全免疫混沌伤害，并与燃尽之心联动减免 25% 元素击中`
      : `混沌免疫（CI）已生效 · 当前能量护盾 ${Math.round(num(m.energyShield, 0)).toLocaleString()}`
  } else if (overrideRes.chaos === 0) {
    chaosExempt = true
    chaosExemptionMode = 'locked_zero'
    chaosExemptionReason = replicaVeilOfTheNightItem
      ? '仿品夜幕面纱将混沌抗性强制锁定为 0%'
      : '抗性锁零机制将混沌抗性强制锁定为 0%'
    chaosStatus = 'exempt'
    chaosBadge = '锁零机制'
    chaosNote = '机制强制锁定混沌抗性为 0%，豁免未满红线'
  } else if (chaosHitRemain <= 0 && chaosDotRemain <= 0) {
    chaosExempt = true
    chaosExemptionMode = 'full_conversion'
    chaosExemptionReason = '混沌承伤已 100% 转换，豁免混沌抗性检查'
    chaosStatus = 'exempt'
    chaosBadge = '100%转伤'
    chaosNote = '混沌击中与持续伤害已全部转出'
  } else if (taintedPact) {
    chaosExempt = true
    chaosExemptionMode = 'tainted_pact'
    chaosExemptionReason = '污秽契约在偷取生命时可将混沌持续伤害转为回复'
    chaosStatus = 'exempt'
    chaosBadge = '污秽契约'
    chaosNote = `当前 ${Math.round(chaosVal)}% · 偷取期间混沌持续伤转为回血（仍需留意混沌击中）`
  } else if (divineFlesh) {
    if (chaosVal < chaosMax) {
      chaosStatus = 'danger'
      chaosBadge = `缺 ${Math.ceil(chaosMax - chaosVal)}%`
      chaosNote = `神圣血肉承担 50% 元素伤，需补满至 ${Math.round(chaosMax)}%`
    } else {
      chaosStatus = 'ok'
      chaosBadge = '已满抗'
      chaosNote = `神圣血肉生效中，混沌抗性已达 ${Math.round(chaosVal)}% / ${Math.round(chaosMax)}%`
    }
  } else if (chaosVal < 0) {
    chaosStatus = 'danger'
    chaosBadge = '负混抗'
    chaosNote = chaosDoesNotBypassES
      ? '虽有防穿盾保护，但负混抗仍会导致混沌伤害高额破盾'
      : '高阶异界图与 T17 中负混抗极易被混沌伤害瞬秒'
  } else if (eternalDamnation && chaosVal < chaosMax) {
    chaosStatus = 'warn'
    chaosBadge = `缺 ${Math.ceil(chaosMax - chaosVal)}%`
    chaosNote = `永恒诅咒将混抗一半转为额外元素减伤，建议拉满至 ${Math.round(chaosMax)}%`
  } else if (chaosVal < 40) {
    chaosStatus = 'warn'
    chaosBadge = '偏低'
    chaosNote = fourthVow && num(m.armour, 0) >= 25000
      ? '第四誓言下护甲可减免混沌击中，但混沌持续伤害仍建议补高混抗'
      : '尚未达到舒适区间，面对混沌怪群存在猝死风险'
  } else {
    chaosStatus = 'ok'
    chaosBadge = chaosVal >= chaosMax ? '已满抗' : '达标'
    chaosNote = `混沌承压达标（${Math.round(chaosVal)}% / ${Math.round(chaosMax)}%）`
  }

  elements.chaos = {
    key: 'chaos',
    nameZh: '混沌抗性',
    shortZh: '混抗',
    value: chaosInoculation ? 100 : Math.round(chaosVal),
    max: Math.round(chaosMax),
    overCap: Math.round(chaosOver),
    hitRemainPct: chaosHitRemain,
    dotRemainPct: chaosDotRemain,
    hitShiftOutPct: 100 - chaosHitRemain,
    dotShiftOutPct: 100 - chaosDotRemain,
    hitShiftText: summarizeShiftDestinations(hitShift.chaos, 'chaos').text,
    dotShiftText: summarizeShiftDestinations(dotShift.chaos, 'chaos').text,
    overrideFixed: overrideRes.chaos != null,
    overrideMaxFixed: overrideResMax.chaos != null,
    exempt: chaosExempt,
    exemptionMode: chaosExemptionMode,
    exemptionReason: chaosExemptionReason,
    status: chaosStatus,
    badgeText: chaosBadge,
    noteText: chaosNote
  }

  // Build concise, human-readable active mechanics summary list
  const mechanics = []

  // Group converted elemental resistances into a crisp single mechanic badge when present
  const convertedEleKeys = ELEMENTAL_KEYS.filter(k =>
    elements[k].exemptionMode === 'full_conversion' ||
    elements[k].exemptionMode === 'hit_full_dot_high' ||
    elements[k].exemptionMode === 'hit_only_conversion'
  )
  if (convertedEleKeys.length > 0) {
    const srcShort = convertedEleKeys.map(k => ELEMENT_META[k].targetShort).join('/')
    const allFull = convertedEleKeys.every(k => elements[k].exemptionMode === 'full_conversion')
    const allHitFull = convertedEleKeys.every(k => elements[k].hitRemainPct <= 0)
    const dstSet = new Set(
      convertedEleKeys.map(k => summarizeShiftDestinations(hitShift[k], k).dominantDst).filter(Boolean)
    )
    const singleDst = dstSet.size === 1 ? [...dstSet][0] : ''
    const singleDstLabel = singleDst ? (singleDst === 'physical' ? '物理' : ELEMENT_META[singleDst]?.targetShort) : ''
    const title = allFull
      ? `${srcShort} 100% ${singleDstLabel ? `转${singleDstLabel}` : '承伤转换'}`
      : `${srcShort} 击中 100% ${singleDstLabel ? `转${singleDstLabel}` : '转换'}`
    const sourceDesc = conversionSources.length ? `${conversionSources.join(' + ')} · ` : ''
    const exemptDesc = allFull || convertedEleKeys.every(k => elements[k].dotRemainPct <= 25)
      ? `${srcShort}负抗已豁免`
      : `${srcShort}击中豁免（留意持续伤）`
    mechanics.push({
      id: 'damage_shift',
      tag: '承伤转换',
      name: title,
      detail: `${sourceDesc}${exemptDesc}`,
      affected: convertedEleKeys,
      allHitFull
    })
  }

  if (doryaniPrototype) {
    mechanics.push({
      id: 'doryani',
      tag: '忽略自身抗性',
      name: '多里亚尼的原型',
      detail: `闪电抗性(${Math.round(num(m.lightningRes, 0))}%)不影响自身承伤 · 护甲 ${Math.round(num(m.armour, 0)).toLocaleString()} 承接闪电击中`,
      affected: ['lightning']
    })
  }
  if (chaosInoculation) {
    mechanics.push({
      id: 'ci',
      tag: '伤害免疫',
      name: '混沌免疫（CI）',
      detail: incandescentHeart ? '完全免疫混沌伤害 · 与燃尽之心联动减免 25% 元素击中' : '完全免疫混沌伤害 · 混沌抗性豁免',
      affected: ['chaos']
    })
  }
  if (meldingOfTheFlesh) {
    const sharedCap = Math.max(elements.fire.max, elements.cold.max, elements.lightning.max)
    mechanics.push({
      id: 'melding',
      tag: '上限共享',
      name: '梅尔丁之肉',
      detail: `三元素最大抗性统一看齐最高项（${sharedCap}%）`,
      affected: ELEMENTAL_KEYS
    })
  }
  if (valako || tasalio) {
    const parts = []
    if (valako) parts.push(`最大火抗同步至冰/闪（${elements.fire.max}%）`)
    if (tasalio) parts.push('50% 火抗同步至冰/闪')
    mechanics.push({
      id: 'chieftain_res',
      tag: '抗性联动',
      name: valako && tasalio ? '瓦拉科 + 塔萨里奥' : (valako ? '瓦拉科·风暴之拥' : '塔萨里奥·净水'),
      detail: parts.join('；'),
      affected: ELEMENTAL_KEYS
    })
  }
  if (divineFlesh) {
    mechanics.push({
      id: 'divine_flesh',
      tag: '承伤分摊',
      name: '神圣血肉',
      detail: `50% 元素伤害转为混沌伤害 · 混沌抗性需堆满（${elements.chaos.max}%）`,
      affected: ['chaos', ...ELEMENTAL_KEYS]
    })
  }
  if (transcendence) {
    mechanics.push({
      id: 'transcendence',
      tag: '护甲转元素',
      name: '超然（Transcendence）',
      detail: '护甲改为减免元素击中伤害（不再减免物理），按实际降低后的最大抗性校验',
      affected: ELEMENTAL_KEYS
    })
  }
  if (loreweave || replicaLoreweave) {
    mechanics.push({
      id: 'loreweave',
      tag: '锁定上限',
      name: replicaLoreweave ? '仿品传道袍' : '传道袍',
      detail: `最大抗性锁定为 ${elements.fire.max}%（免疫地图降最大抗）`,
      affected: ELEMENTAL_KEYS
    })
  }
  if (veilOfTheNight) {
    mechanics.push({
      id: 'veil_of_the_night',
      tag: '锁零机制',
      name: veilOfTheNightItem ? '夜幕面纱' : '抗性锁零机制',
      detail: '三元素抗性强制固定为 0%',
      affected: ELEMENTAL_KEYS
    })
  }
  if (replicaVeilOfTheNight) {
    mechanics.push({
      id: 'replica_veil_of_the_night',
      tag: '锁零机制',
      name: replicaVeilOfTheNightItem ? '仿品夜幕面纱' : '抗性锁零机制',
      detail: '混沌抗性强制固定为 0%',
      affected: ['chaos']
    })
  }
  if (fourthVow) {
    mechanics.push({
      id: 'fourth_vow',
      tag: '护甲减混',
      name: '第四誓言',
      detail: '护甲同时减免混沌击中伤害（不减免混沌持续伤）',
      affected: ['chaos']
    })
  }
  if (taintedPact) {
    mechanics.push({
      id: 'tainted_pact',
      tag: '混伤回血',
      name: '污秽契约',
      detail: '偷取生命期间混沌持续伤害转为回复',
      affected: ['chaos']
    })
  }
  if (eternalDamnation) {
    mechanics.push({
      id: 'eternal_damnation',
      tag: '混抗转减伤',
      name: '永恒诅咒',
      detail: '混沌抗性的一半转化为额外元素减伤',
      affected: ['chaos', ...ELEMENTAL_KEYS]
    })
  }
  if (chaosDoesNotBypassES && !chaosInoculation) {
    mechanics.push({
      id: 'es_chaos_shield',
      tag: '防穿盾',
      name: '混沌不穿透护盾',
      detail: '混沌伤害先由能量护盾承接，不再直接穿透打击生命',
      affected: ['chaos']
    })
  }
  if (curseImmune) {
    mechanics.push({
      id: 'curse_immune',
      tag: '免疫诅咒',
      name: '诅咒免疫',
      detail: '不受元素要害等诅咒降抗影响，跳过低溢出误报',
      affected: ELEMENTAL_KEYS
    })
  }
  if (wiseOak) {
    mechanics.push({
      id: 'wise_oak',
      tag: '平衡调抗',
      name: '智者橡木',
      detail: '调整装备抗性时注意三抗未封顶数值平衡',
      affected: ELEMENTAL_KEYS
    })
  }

  return {
    elements,
    mechanics,
    flags: {
      chaosInoculation,
      doryaniPrototype,
      meldingOfTheFlesh,
      divineFlesh,
      temperedByWar,
      transcendence,
      fourthVow,
      taintedPact,
      eternalDamnation,
      chaosDoesNotBypassES,
      loreweave,
      replicaLoreweave,
      veilOfTheNight,
      replicaVeilOfTheNight,
      veilOfTheNightItem,
      replicaVeilOfTheNightItem,
      valako,
      tasalio,
      wiseOak,
      incandescentHeart,
      curseImmune,
      overrideRes,
      overrideResMax
    },
    exemptElementalKeys,
    exemptChaos: chaosExempt,
    hasActiveDefenseMechanics: mechanics.length > 0
  }
}

function extractExemptFromProfile(profile) {
  if (!profile?.elements) return null
  const exempt = new Set(profile.exemptElementalKeys || [])
  return {
    exemptFire: exempt.has('fire'),
    exemptCold: exempt.has('cold'),
    exemptLightning: exempt.has('lightning'),
    exemptChaos: Boolean(profile.exemptChaos),
    doryaniPrototype: Boolean(profile.flags?.doryaniPrototype),
    divineFlesh: Boolean(profile.flags?.divineFlesh)
  }
}

function extractExemptFromDefenseMechanics(metrics) {
  const mech = metrics?.defenseMechanics
  if (!mech || typeof mech !== 'object') return null
  const explicitExempt = new Set(
    Array.isArray(mech.exemptResists) ? mech.exemptResists.map(k => String(k).toLowerCase()) : []
  )
  const hitShift = normalizeLuaShiftMatrix(mech.damageShift?.hit)
  const dotShift = normalizeLuaShiftMatrix(mech.damageShift?.dot)
  const isEleExempt = key => {
    if (explicitExempt.has(key)) return true
    if (mech.overrideRes?.[key] === 0) return true
    if (hitShift && num(hitShift[key]?.[key], 100) <= 0.5) return true
    return false
  }
  const doryaniPrototype = Boolean(mech.ignoreLightningRes)
  const chaosFullShift = Boolean(
    hitShift && dotShift &&
    num(hitShift.chaos?.chaos, 100) <= 0.5 &&
    num(dotShift.chaos?.chaos, 100) <= 0.5
  )
  return {
    exemptFire: isEleExempt('fire'),
    exemptCold: isEleExempt('cold'),
    exemptLightning: doryaniPrototype || isEleExempt('lightning'),
    exemptChaos: Boolean(
      metrics?.chaosInoculation ||
      explicitExempt.has('chaos') ||
      mech.overrideRes?.chaos === 0 ||
      mech.taintedPact ||
      chaosFullShift
    ),
    doryaniPrototype,
    divineFlesh: Boolean(mech.divineFlesh)
  }
}

function emptyGuardState(metrics) {
  return {
    exemptFire: false,
    exemptCold: false,
    exemptLightning: false,
    exemptChaos: Boolean(metrics?.chaosInoculation),
    doryaniPrototype: false,
    divineFlesh: false
  }
}

/**
 * Resolve both pre-change (`before`) and post-change (`after`) resistance exemption contexts
 * for constraintGuard.js. Post-change (`after`) takes authority when present so removing a
 * mechanic item/keystone (Doryani, Veil, Tainted Pact, Tempered by War, etc.) is never bypassed.
 */
export function resolveResistanceGuardContext(before = {}, after = {}, options = {}) {
  const beforeFromProfile = extractExemptFromProfile(options?.resistanceProfile || before?.resistanceProfile || null)
  const beforeFromMech = extractExemptFromDefenseMechanics(before)
  const beforeState = beforeFromProfile || beforeFromMech || emptyGuardState(before)

  const afterFromProfile = extractExemptFromProfile(options?.afterResistanceProfile || after?.resistanceProfile || null)
  const afterFromMech = extractExemptFromDefenseMechanics(after)

  let afterState
  if (afterFromProfile) {
    afterState = afterFromProfile
  } else if (afterFromMech) {
    afterState = afterFromMech
  } else {
    // Fallback when caller only passed before-side resistanceProfile/defenseMechanics without after.defenseMechanics
    afterState = {
      ...beforeState,
      exemptChaos: before?.chaosInoculation && !after?.chaosInoculation
        ? false
        : (beforeState.exemptChaos || Boolean(after?.chaosInoculation))
    }
  }

  return {
    exemptFire: afterState.exemptFire,
    exemptCold: afterState.exemptCold,
    exemptLightning: afterState.exemptLightning,
    exemptChaos: afterState.exemptChaos,
    beforeExemptFire: beforeState.exemptFire,
    beforeExemptCold: beforeState.exemptCold,
    beforeExemptLightning: beforeState.exemptLightning,
    beforeExemptChaos: beforeState.exemptChaos,
    doryaniPrototype: afterState.doryaniPrototype,
    beforeDoryaniPrototype: beforeState.doryaniPrototype,
    afterDivineFlesh: afterState.divineFlesh
  }
}
