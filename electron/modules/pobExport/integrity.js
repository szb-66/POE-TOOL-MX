import { DATA } from 'cn-poe-utils/data/poe'
import { pobIdentities } from './compatibility.js'
import { stripClientReferences } from './clientText.js'

const categories = ['amulets', 'belts', 'bodyArmours', 'boots', 'flasks', 'gloves', 'helmets', 'jewels', 'quivers', 'rings', 'shields', 'tinctures', 'weapons']
const slotCategories = { Amulet: ['amulets'], Belt: ['belts'], BodyArmour: ['bodyArmours'], Boots: ['boots'], Gloves: ['gloves'], Helm: ['helmets'], Ring: ['rings'], Ring2: ['rings'], Flask: ['flasks', 'tinctures'], Weapon: ['weapons'], Weapon2: ['weapons'], Offhand: ['weapons', 'shields', 'quivers'], Offhand2: ['weapons', 'shields', 'quivers'] }
Object.assign(slotCategories, {
  Ring3: ['rings'], BrequelGrafts: ['grafts'], BrequelGrafts2: ['grafts'],
  VisceraHead: ['viscera'], VisceraBody: ['viscera'], VisceraArm: ['viscera'], VisceraLeg: ['viscera']
})
const canonicalBase = name => name.replace('Maelström Staff', 'Maelstrom Staff')
export function buildBaseIndex(data = DATA) {
  const index = new Map()
  for (const category of categories) {
    for (const base of data[category] || []) {
      for (const name of new Set([base.zh, base.en])) {
        if (!index.has(name)) index.set(name, [])
        index.get(name).push({ ...base, en: canonicalBase(base.en), category: base.itemType === 'Graft' ? 'grafts' : base.itemType === 'Viscera' ? 'viscera' : category })
      }
    }
  }
  return index
}
const byBase = buildBaseIndex(DATA)
const gemNames = new Set(pobIdentities.gemNames)
export const hasChinese = value => /\p{Script=Han}/u.test(value || '')
export const modFields = ['enchantMods', 'implicitMods', 'explicitMods', 'craftedMods', 'fracturedMods', 'crucibleMods', 'mutatedMods', 'utilityMods', 'scourgeMods']
export const itemLabel = item => [item.name, item.baseType].filter(Boolean).join(' ') || '无名称物品'
export const isEquipment = item => !['MainInventory', 'ExpandedMainInventory', 'Trinket'].includes(item.inventoryId) && !['赏金猎人饰品', 'THIEFS_TRINKET', "Thief's Trinket"].includes(item.baseType)

function extractIconPath(item) {
  const icon = String(item?.icon || '')
  if (!icon) return ''
  const direct = icon.match(/2DItems\/[^?#"'\\}\]]+/i)
  if (direct) return direct[0].replace(/\.[a-z0-9]+$/i, '').toLowerCase()
  for (const part of icon.split('/').filter(Boolean)) {
    if (part.length < 12) continue
    try {
      const normalized = part.replace(/-/g, '+').replace(/_/g, '/')
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
      const decoded = Buffer.from(padded, 'base64').toString('utf8')
      const match = decoded.match(/2DItems\/[^"\\}\]]+/i)
      if (match) return match[0].replace(/\.[a-z0-9]+$/i, '').toLowerCase()
    } catch {
      // Non-base64 URL segments are expected.
    }
  }
  return ''
}

function findEntry(list, names) {
  if (!Array.isArray(list)) return null
  const targets = new Set(names.map(name => name.toLowerCase()))
  for (const entry of list) {
    const key = String(entry?.name || '').trim().replace(/[:：]\s*$/u, '').toLowerCase()
    if (!targets.has(key)) continue
    const pair = entry?.values?.[0]
    if (!Array.isArray(pair) || pair[0] === undefined) return null
    return { raw: String(pair[0]), valueType: Number(pair[1] ?? 0) }
  }
  return null
}

function parseNumber(raw) {
  const match = String(raw || '').match(/[+-]?\d+(?:\.\d+)?/)
  return match ? Number(match[0]) : null
}

function parseRange(raw) {
  const match = String(raw || '').match(/(\d+)\s*[-–—]\s*(\d+)/u)
  return match ? [Number(match[1]), Number(match[2])] : null
}

function extractModLines(list) {
  if (!Array.isArray(list)) return []
  const lines = []
  for (const entry of list) {
    const raw = typeof entry === 'string' ? entry : typeof entry?.description === 'string' ? entry.description : ''
    if (!raw) continue
    for (const line of stripClientReferences(raw).split('\n')) {
      const trimmed = line.trim()
      if (trimmed) lines.push(trimmed)
    }
  }
  return lines
}

function collectItemMods(item) {
  return modFields.flatMap(field => extractModLines(item?.[field]))
}

function collectSocketedMaxRequirements(item) {
  const max = { level: 0, str: 0, dex: 0, int: 0 }
  for (const child of item?.socketedItems || []) {
    const level = parseNumber(findEntry(child?.requirements, ['等级', 'Level'])?.raw)
    const str = parseNumber(findEntry(child?.requirements, ['力量', 'Str', 'Strength'])?.raw)
    const dex = parseNumber(findEntry(child?.requirements, ['敏捷', 'Dex', 'Dexterity'])?.raw)
    const int = parseNumber(findEntry(child?.requirements, ['智慧', 'Int', 'Intelligence'])?.raw)
    if (level && level > max.level) max.level = level
    if (str && str > max.str) max.str = str
    if (dex && dex > max.dex) max.dex = dex
    if (int && int > max.int) max.int = int
  }
  return max
}

function parseAttributeRequirementModifiers(mods) {
  let delta = 0
  let unknown = false
  for (const line of mods) {
    if (/(?:无属性需求|没有属性需求|Has no Attribute Requirements|Requirements are|属性需求变为)/iu.test(line)) {
      unknown = true
      continue
    }
    const reduced = line.match(/^(?:该装备的)?属性需求降低\s*(\d+)%$/u) || line.match(/^(\d+)%\s*reduced Attribute Requirements$/i)
    if (reduced) { delta -= Number(reduced[1]); continue }
    const increased = line.match(/^(?:该装备的)?属性需求提高\s*(\d+)%$/u) || line.match(/^(\d+)%\s*increased Attribute Requirements$/i)
    if (increased) { delta += Number(increased[1]); continue }
  }
  return { factor: Math.max(0, 1 + delta / 100), unknown }
}

function matchAttributeRequirement(reqValue, maxSocketValue, highReq, lowReq, attrMod) {
  if (!Number.isFinite(reqValue) || reqValue <= 0 || attrMod.unknown || attrMod.factor <= 0) return null
  const expectedHigh = Math.floor(highReq * attrMod.factor)
  const expectedLow = Math.floor(lowReq * attrMod.factor)
  const tol = attrMod.factor === 1 ? 0 : 2
  if (expectedHigh - expectedLow <= tol * 2 + 1) return null
  if (reqValue < expectedHigh - tol) return 'low'
  if (reqValue > expectedLow + tol && reqValue > maxSocketValue && Math.abs(reqValue - expectedHigh) <= tol) return 'high'
  return null
}

function getItemQuality(item) {
  const entry = findEntry(item?.properties, ['品质', 'Quality'])
  const value = parseNumber(entry?.raw)
  return Number.isFinite(value) ? value : 0
}

function parseLocalPhysicalMods(mods) {
  let flatMin = 0
  let flatMax = 0
  let incPct = 0
  for (const line of mods) {
    if (/(?:物理词缀效果|Physical Modifiers have|品质不提高物理伤害|Quality does not increase Physical Damage)/iu.test(line)) {
      return null
    }
    const flat = line.match(/^该装备附加\s*(\d+)\s*[-–—到至]\s*(\d+)\s*(?:点)?(?:基础)?物理伤害$/u) ||
      line.match(/^Adds\s+(\d+)\s+to\s+(\d+)\s+Physical Damage$/i)
    if (flat) {
      flatMin += Number(flat[1])
      flatMax += Number(flat[2])
      continue
    }
    const inc = line.match(/^该装备的物理伤害提高\s*(\d+)%$/u) || line.match(/^(\d+)%\s*increased Physical Damage$/i)
    if (inc) { incPct += Number(inc[1]); continue }
    const dec = line.match(/^该装备的物理伤害降低\s*(\d+)%$/u) || line.match(/^(\d+)%\s*reduced Physical Damage$/i)
    if (dec) { incPct -= Number(dec[1]); continue }
  }
  return { flatMin, flatMax, incPct }
}

function matchWeaponBasePhysical(item, mods, highBase, lowBase) {
  const prop = findEntry(item?.properties, ['物理伤害', 'Physical Damage'])
  if (!prop) return null
  const range = parseRange(prop.raw)
  if (!range) return null
  const [actualMin, actualMax] = range
  if (prop.valueType === 0) {
    if (actualMin === highBase.min && actualMax === highBase.max) return 'high'
    if (actualMin === lowBase.min && actualMax === lowBase.max) return 'low'
    return null
  }
  const local = parseLocalPhysicalMods(mods)
  if (!local) return null
  const quality = getItemQuality(item)
  const matches = base => {
    const multMin = Math.round((base.min + local.flatMin) * (1 + local.incPct / 100) * (1 + quality / 100))
    const multMax = Math.round((base.max + local.flatMax) * (1 + local.incPct / 100) * (1 + quality / 100))
    const addMin = Math.round((base.min + local.flatMin) * (1 + (local.incPct + quality) / 100))
    const addMax = Math.round((base.max + local.flatMax) * (1 + (local.incPct + quality) / 100))
    return (Math.abs(actualMin - multMin) <= 1 && Math.abs(actualMax - multMax) <= 1) ||
      (Math.abs(actualMin - addMin) <= 1 && Math.abs(actualMax - addMax) <= 1)
  }
  const isHigh = matches(highBase)
  const isLow = matches(lowBase)
  if (isHigh && !isLow) return 'high'
  if (isLow && !isHigh) return 'low'
  return null
}

function parseLocalAttackSpeedPct(mods) {
  let incPct = 0
  for (const line of mods) {
    if (/(?:速度词缀效果|Speed Modifiers have)/iu.test(line)) return null
    const inc = line.match(/^该装备的攻击速度提高\s*(\d+)%$/u) || line.match(/^(\d+)%\s*increased Attack Speed$/i)
    if (inc) { incPct += Number(inc[1]); continue }
    const dec = line.match(/^该装备的攻击速度降低\s*(\d+)%$/u) || line.match(/^(\d+)%\s*reduced Attack Speed$/i)
    if (dec) { incPct -= Number(dec[1]); continue }
  }
  return incPct
}

function matchArmourBaseEnergyShield(item, mods, highRange, lowRange) {
  const prop = findEntry(item?.properties, ['能量护盾', 'Energy Shield'])
  if (!prop) return null
  const actual = parseNumber(prop.raw)
  if (!Number.isFinite(actual) || actual <= 0) return null
  if (prop.valueType === 0) {
    const isHigh = actual >= highRange.min && actual <= highRange.max
    const isLow = actual >= lowRange.min && actual <= lowRange.max
    if (isHigh && !isLow) return 'high'
    if (isLow && !isHigh) return 'low'
    return null
  }
  let flatEs = 0
  let incPct = 0
  for (const line of mods) {
    if (/(?:防御词缀效果|Defence Modifiers have|品质不提高防御|Quality does not increase Defences)/iu.test(line)) return null
    const flat = line.match(/^\+(\d+)\s*(?:点)?最大能量护盾$/u) || line.match(/^\+(\d+)\s*to maximum Energy Shield$/i)
    if (flat) { flatEs += Number(flat[1]); continue }
    const inc = line.match(/^该装备的(?:(?:护甲|闪避)(?:[、和](?:护甲|闪避))?和)?能量护盾提高\s*(\d+)%$/u) ||
      line.match(/^(\d+)%\s*increased\s+(?:(?:Armour|Evasion)(?:,\s*(?:Armour|Evasion))?\s+and\s+)?Energy Shield$/i)
    if (inc) { incPct += Number(inc[1]); continue }
    const dec = line.match(/^该装备的(?:(?:护甲|闪避)(?:[、和](?:护甲|闪避))?和)?能量护盾降低\s*(\d+)%$/u) ||
      line.match(/^(\d+)%\s*reduced\s+(?:(?:Armour|Evasion)(?:,\s*(?:Armour|Evasion))?\s+and\s+)?Energy Shield$/i)
    if (dec) { incPct -= Number(dec[1]); continue }
  }
  const quality = getItemQuality(item)
  const matches = range => {
    const vals = [
      Math.round((range.min + flatEs) * (1 + incPct / 100) * (1 + quality / 100)),
      Math.round((range.max + flatEs) * (1 + incPct / 100) * (1 + quality / 100)),
      Math.round((range.min + flatEs) * (1 + (incPct + quality) / 100)),
      Math.round((range.max + flatEs) * (1 + (incPct + quality) / 100))
    ]
    return actual >= Math.min(...vals) - 1 && actual <= Math.max(...vals) + 1
  }
  const isHigh = matches(highRange)
  const isLow = matches(lowRange)
  if (isHigh && !isLow) return 'high'
  if (isLow && !isHigh) return 'low'
  return null
}

function disambiguateBase(item, names) {
  const hasPair = (a, b) => names.size === 2 && names.has(a) && names.has(b)
  const iconPath = extractIconPath(item)
  const mods = collectItemMods(item)
  const implicits = extractModLines(item?.implicitMods)
  const maxSocket = collectSocketedMaxRequirements(item)
  const attrMod = parseAttributeRequirementModifiers(mods)
  const reqLevel = parseNumber(findEntry(item?.requirements, ['等级', 'Level'])?.raw)
  const reqDex = parseNumber(findEntry(item?.requirements, ['敏捷', 'Dex', 'Dexterity'])?.raw)
  const reqInt = parseNumber(findEntry(item?.requirements, ['智慧', 'Int', 'Intelligence'])?.raw)
  const ilvl = Number.isInteger(item?.ilvl) && item.ilvl > 0 ? item.ilvl : null

  if (hasPair('Convoking Wand', 'Convening Wand')) {
    if (iconPath.includes('wandatlas1')) return 'Convoking Wand'
    if (iconPath.includes('wandminion2')) return 'Convening Wand'
    if (!item?.synthesised) {
      for (const line of implicits) {
        const match = line.match(/^召唤生物的伤害提高\s*(\d+)%$/u) || line.match(/^Minions deal\s*(\d+)%\s*increased Damage$/i)
        if (!match) continue
        const value = Number(match[1])
        if (value >= 26 && value <= 30) return 'Convoking Wand'
        if (value >= 20 && value <= 24) return 'Convening Wand'
      }
    }
    const phys = matchWeaponBasePhysical(item, mods, { min: 28, max: 52 }, { min: 25, max: 47 })
    if (phys === 'high') return 'Convoking Wand'
    if (phys === 'low') return 'Convening Wand'
    const apsProp = findEntry(item?.properties, ['每秒攻击次数', 'Attacks per Second'])
    const aps = parseNumber(apsProp?.raw)
    if (Number.isFinite(aps) && aps > 0) {
      if (apsProp.valueType === 0) {
        if (aps >= 1.36 && aps <= 1.44) return 'Convoking Wand'
      } else {
        const aspdPct = parseLocalAttackSpeedPct(mods)
        if (aspdPct !== null && 1 + aspdPct / 100 > 0) {
          const baseAps = aps / (1 + aspdPct / 100)
          if (baseAps >= 1.36 && baseAps <= 1.44) return 'Convoking Wand'
        }
      }
    }
    const intMatch = matchAttributeRequirement(reqInt, maxSocket.int, 242, 183, attrMod)
    if (intMatch === 'high') return 'Convoking Wand'
    if (intMatch === 'low') return 'Convening Wand'
    if (Number.isFinite(reqLevel) && reqLevel > 0) {
      if (reqLevel < 72) return 'Convening Wand'
      if (item?.frameType === 0 && maxSocket.level < 72 && reqLevel >= 72) return 'Convoking Wand'
    }
    if (ilvl !== null && ilvl < 72) return 'Convening Wand'
    return null
  }

  if (hasPair('Velour Gloves', 'Velvet Gloves')) {
    const hasEv = Boolean(findEntry(item?.properties, ['闪避值', 'Evasion Rating']))
    const hasEs = Boolean(findEntry(item?.properties, ['能量护盾', 'Energy Shield']))
    if (hasEv && !hasEs) return 'Velour Gloves'
    if (hasEs && !hasEv) return 'Velvet Gloves'
    if (iconPath.includes('glovesdex')) return 'Velour Gloves'
    if (iconPath.includes('glovesint')) return 'Velvet Gloves'
    if (!attrMod.unknown) {
      const hasOwnDex = Number.isFinite(reqDex) && reqDex > 0 && reqDex > maxSocket.dex
      const hasOwnInt = Number.isFinite(reqInt) && reqInt > 0 && reqInt > maxSocket.int
      if (hasOwnDex && !hasOwnInt) return 'Velour Gloves'
      if (hasOwnInt && !hasOwnDex) return 'Velvet Gloves'
    }
    if (Number.isFinite(reqLevel) && reqLevel > 0) {
      if (reqLevel < 84) return 'Velvet Gloves'
      if (item?.frameType === 0 && maxSocket.level < 84 && reqLevel >= 84) return 'Velour Gloves'
    }
    if (ilvl !== null && ilvl < 84) return 'Velvet Gloves'
    return null
  }

  if (hasPair('Fingerless Silk Gloves', 'Silk Gloves')) {
    if (iconPath.includes('fingerlesssilkgloves') || iconPath.includes('glovesatlasint')) return 'Fingerless Silk Gloves'
    if (iconPath.includes('glovesint3')) return 'Silk Gloves'
    if (!item?.corrupted && !item?.synthesised && !item?.searing && !item?.tangled) {
      if (implicits.some(line => /^法术伤害提高\s*\d+%$/u.test(line) || /^\d+%\s*increased Spell Damage$/i.test(line))) {
        return 'Fingerless Silk Gloves'
      }
    }
    const es = matchArmourBaseEnergyShield(item, mods, { min: 45, max: 52 }, { min: 18, max: 23 })
    if (es === 'high') return 'Fingerless Silk Gloves'
    if (es === 'low') return 'Silk Gloves'
    const intMatch = matchAttributeRequirement(reqInt, maxSocket.int, 95, 39, attrMod)
    if (intMatch === 'high') return 'Fingerless Silk Gloves'
    if (intMatch === 'low') return 'Silk Gloves'
    if (Number.isFinite(reqLevel) && reqLevel > 0) {
      if (reqLevel < 70) return 'Silk Gloves'
      if (item?.frameType === 0 && maxSocket.level < 70 && reqLevel >= 70) return 'Fingerless Silk Gloves'
    }
    if (ilvl !== null && ilvl < 70) return 'Silk Gloves'
    return null
  }

  if (hasPair('Dragonbone Rapier', 'Wyrmbone Rapier')) {
    if (iconPath.includes('rapier16')) return 'Dragonbone Rapier'
    if (iconPath.includes('rapier9')) return 'Wyrmbone Rapier'
    const phys = matchWeaponBasePhysical(item, mods, { min: 19, max: 75 }, { min: 13, max: 51 })
    if (phys === 'high') return 'Dragonbone Rapier'
    if (phys === 'low') return 'Wyrmbone Rapier'
    const dexMatch = matchAttributeRequirement(reqDex, maxSocket.dex, 185, 122, attrMod)
    if (dexMatch === 'high') return 'Dragonbone Rapier'
    if (dexMatch === 'low') return 'Wyrmbone Rapier'
    if (Number.isFinite(reqLevel) && reqLevel > 0) {
      if (reqLevel < 58) return 'Wyrmbone Rapier'
      if (item?.frameType === 0 && maxSocket.level < 58 && reqLevel >= 58) return 'Dragonbone Rapier'
    }
    if (ilvl !== null && ilvl < 58) return 'Wyrmbone Rapier'
    return null
  }

  if (hasPair('Heavy Arrow Quiver', 'Heavy Quiver')) {
    if (iconPath.includes('quivernew12')) return 'Heavy Arrow Quiver'
    if (iconPath.includes('quiver4')) return 'Heavy Quiver'
    if (!item?.synthesised) {
      for (const line of implicits) {
        const match = line.match(/^攻击附加\s*(\d+)\s*[-–—到至]\s*(\d+)\s*(?:点)?(?:基础)?物理伤害$/u) ||
          line.match(/^Adds\s+(\d+)\s+to\s+(\d+)\s+Physical Damage to Attacks$/i)
        if (!match) continue
        const min = Number(match[1])
        const max = Number(match[2])
        if (min >= 12 && min <= 15 && max >= 24 && max <= 27) return 'Heavy Arrow Quiver'
        if (min === 1 && max === 4) return 'Heavy Quiver'
      }
    }
    if (Number.isFinite(reqLevel) && reqLevel > 0) {
      if (reqLevel < 61) return 'Heavy Quiver'
      if (item?.frameType === 0 && reqLevel >= 61) return 'Heavy Arrow Quiver'
    }
    if (ilvl !== null && ilvl < 61) return 'Heavy Quiver'
    return null
  }

  return null
}

export function resolveItemIdentity(item, basic, baseIndex = byBase) {
  const allowed = item.abyssJewel || !item.inventoryId ? ['jewels'] : slotCategories[item.inventoryId]
  const bases = (baseIndex.get(item.baseType) || []).filter(b => !allowed || allowed.includes(b.category))
  if (!bases.length) return { error: `未识别底材：${itemLabel(item)}` }
  if ([3, 9, 10].includes(item.frameType)) {
    const mutated = basic.mutatedUniqueNameTranslator.parseZh(item.name || '')
    const name = mutated?.get(0) ?? item.name
    const candidates = new Map()
    for (const b of bases) {
      for (const u of b.uniques || []) {
        if (u.zh !== name && u.en !== name) continue
        if (u.matchMods) {
          const mods = modFields.flatMap(field => item[field] || []).map(mod => basic.transMod(mod) || mod)
          if (!u.matchMods.every(pattern => mods.some(mod => new RegExp(pattern).test(mod)))) continue
        }
        candidates.set(`${b.en}\0${u.en}`, { name: mutated ? basic.mutatedUniqueNameTranslator.renderEn([u.en]) : u.en, baseType: b.en })
      }
    }
    if (candidates.size !== 1) return { error: `${candidates.size ? '传奇身份存在歧义' : '未识别传奇身份'}：${itemLabel(item)}` }
    return [...candidates.values()][0]
  }
  const names = new Set(bases.map(b => b.en))
  if (names.size !== 1) {
    const resolved = disambiguateBase(item, names)
    if (!resolved) return { error: `底材存在歧义：${itemLabel(item)}` }
    return { name: item.frameType === 2 || item.name ? 'Item' : '', baseType: resolved }
  }
  return { name: item.frameType === 2 || item.name ? 'Item' : '', baseType: [...names][0] }
}

export function normalizeAndInspect(items, passive, issues) {
  const validObject = item => {
    if (item && typeof item === 'object' && !Array.isArray(item)) return true
    issues.push('装备、技能或珠宝数据格式无效')
    return false
  }
  items.items = items.items.filter(validObject)
  passive.items = passive.items.filter(validObject)
  function inspect(item, parent) {
    const label = itemLabel(item)
    for (const field of ['properties', 'requirements']) {
      if (item[field] && (!Array.isArray(item[field]) || item[field].some(prop => !prop || typeof prop.name !== 'string' || !Array.isArray(prop.values)))) {
        issues.push(`属性或需求数据格式无效：${label} / ${field}`)
        item[field] = []
      }
    }
    const mutatedExplicitMods = []
    for (const [field, values] of Object.entries(item)) {
      if (!field.endsWith('Mods')) continue
      if (!Array.isArray(values)) { issues.push(`词缀数据格式无效：${label} / ${field}`); item[field] = []; continue }
      item[field] = values.flatMap(mod => {
        if (typeof mod === 'string') return [mod]
        if (typeof mod?.description === 'string') {
          if (field === 'explicitMods' && (mod.flags ?? mod).mutated === true) {
            mutatedExplicitMods.push(mod.description)
            return []
          }
          return [mod.description]
        }
        issues.push(`词缀数据格式无法识别：${label} / ${field}`)
        return ['']
      })
    }
    // The PoB serializer adds {mutated} markers from the legacy field.
    if (mutatedExplicitMods.length) item.mutatedMods = [...(item.mutatedMods || []), ...mutatedExplicitMods]
    if (parent) {
      if (!Number.isInteger(item.socket) || !parent.sockets?.[item.socket]) issues.push(`技能或珠宝插槽数据不完整：${label}`)
      if (item.abyssJewel && parent.sockets?.[item.socket]?.sColour !== 'A') issues.push(`深渊珠宝与插槽类型不一致：${label}`)
    }
    if (parent && !item.abyssJewel) {
      const level = item.properties?.find(prop => ['等级', 'Level'].includes(prop.name))?.values?.[0]?.[0]
      // The realm returns values such as "21(最高等级)". Parse the numeric
      // field independently of its localized parenthetical display annotation.
      if (!/^\d+(?:\s*[（(][^\d()（）]+[）)])?\s*$/u.test(String(level)) || parseInt(level) < 1) issues.push(`技能等级数据不完整：${label}`)
      const qualityProperty = item.properties?.find(prop => ['品质', 'Quality'].includes(prop.name))
      const quality = qualityProperty?.values?.[0]?.[0]
      if (qualityProperty && !/^\+?\d+%(?:\s.*)?$/.test(String(quality))) issues.push(`技能品质数据无效：${label}`)
    } else {
      if (![0, 1, 2, 3, 9, 10, 15].includes(item.frameType)) issues.push(`装备稀有度数据无效：${label}`)
      if (!item.id || !Number.isInteger(item.ilvl)) issues.push(`装备标识或物品等级缺失：${label}`)
    }
    if (item.sockets && (!Array.isArray(item.sockets) || item.sockets.some(s => !Number.isInteger(s?.group) || !['R', 'G', 'B', 'W', 'A', 'DV'].includes(s?.sColour)))) issues.push(`插槽连接数据无效：${label}`)
    if (item.socketedItems && !Array.isArray(item.socketedItems)) { issues.push(`镶嵌数据格式无效：${label}`); item.socketedItems = []; return }
    if (item.socketedItems) item.socketedItems = item.socketedItems.filter(validObject)
    const occupied = new Set()
    for (const child of item.socketedItems || []) {
      if (occupied.has(child.socket)) issues.push(`多个技能或珠宝占用同一插槽：${label}`)
      occupied.add(child.socket)
      inspect(child, item)
    }
  }
  for (const item of [...items.items.filter(isEquipment), ...passive.items]) inspect(item)
}

export function checkTranslatedGem(gem, issues, identities = pobIdentities) {
  const name = identities.gemNameMap[gem.baseType] ?? gem.baseType
  const names = identities === pobIdentities ? gemNames : new Set(identities.gemNames)
  if (!name || hasChinese(name) || !names.has(name)) issues.push(`未识别的技能：${itemLabel(gem)}`)
  if (gem.hybrid && (!gem.hybrid.baseTypeName || hasChinese(gem.hybrid.baseTypeName))) issues.push(`未识别的混合技能：${gem.hybrid.baseTypeName || itemLabel(gem)}`)
  if (gem.builtInSupport && !/^Supported by Level \d+ .+/.test(gem.builtInSupport)) issues.push(`未识别的内置辅助技能：${gem.builtInSupport}`)
}

export function preserveExtraMods(item, warnings) {
  for (const [field, mods] of Object.entries(item)) {
    // Cosmetic descriptions do not affect the build and are not PoB modifiers.
    if (field === 'cosmeticMods' || !field.endsWith('Mods') || !Array.isArray(mods) || !mods.length) continue
    if (!modFields.includes(field)) warnings.push(`未识别词缀类别 ${field}，已保留原文，可能影响 PoB 计算。`)
    if (['utilityMods', 'scourgeMods'].includes(field) || !modFields.includes(field)) item.explicitMods = [...(item.explicitMods || []), ...mods]
  }
  const abyssSockets = (item.sockets || []).filter(socket => socket.sColour === 'A').length
  const serializedMods = modFields.filter(field => !['utilityMods', 'scourgeMods'].includes(field)).flatMap(field => item[field] || [])
  if (abyssSockets && !serializedMods.some(mod => /^Has \d+ Abyssal Sockets?$/m.test(mod))) {
    // PoB rebuilds abyss slots from modifiers when loading XML, not from the
    // Sockets line alone. The API socket array is authoritative even if its
    // corresponding modifier is absent or untranslated.
    item.explicitMods = [...(item.explicitMods || []), `Has ${abyssSockets} Abyssal Sockets`]
  }
  for (const child of item.socketedItems || []) if (child.abyssJewel) preserveExtraMods(child, warnings)
}

export function inspectBuilding(building, items, passive, expectedNodes, issues, identities = pobIdentities) {
  const equipment = items.items.filter(isEquipment)
  const expectedItems = [...equipment, ...passive.items, ...equipment.flatMap(item => (item.socketedItems || []).filter(x => x.abyssJewel))]
  if (building.items.itemList.length !== expectedItems.length) issues.push('转换后装备或珠宝数量不一致')
  const expectedGems = equipment.flatMap(item => (item.socketedItems || []).filter(x => !x.abyssJewel))
  const actualGems = building.skills.skillSet.skills.flatMap(group => group.gems)
  if (actualGems.length !== expectedGems.length) issues.push('转换后技能数量不一致')
  for (let i = 0; i < expectedGems.length; i++) {
    const expected = expectedGems[i]
    const actual = actualGems[i]
    if (!actual) continue
    // PoB deliberately calls Barrage's support "Barrage Support" to distinguish
    // the active gem. Upstream removes every Support suffix indiscriminately.
    if (!expected.hybrid?.isVaalGem) actual.nameSpec = identities.gemNameMap[expected.baseType] ?? actual.nameSpec
    const level = expected.properties?.find(x => x.name === 'Level')?.values?.[0]?.[0]
    const quality = expected.properties?.find(x => x.name === 'Quality')?.values?.[0]?.[0] ?? '0'
    if (actual.level !== parseInt(level) || actual.quality !== parseInt(quality)) issues.push(`转换后技能等级或品质不一致：${expected.baseType}`)
  }
  const actualNodes = new Set(building.tree.spec.nodes)
  if (expectedNodes.some(id => !actualNodes.has(id)) || actualNodes.size < new Set(expectedNodes).size + new Set(passive.hashes_ex).size) issues.push('转换后天赋节点缺失，无法完整导出')
  if (building.tree.spec.sockets.sockets.length !== passive.items.length || building.tree.spec.sockets.sockets.some(s => !Number.isInteger(s.nodeId))) issues.push('当前转换数据无法识别部分珠宝插槽，无法完整导出')
  if (building.tree.spec.overrides.members.length !== Object.keys(passive.skill_overrides).length) issues.push('转换后天赋覆盖数据缺失')
  const actualMasteries = new Map(building.tree.spec.masteryEffects.map(x => [String(x.nodeId), x.effectId]))
  if (Object.entries(passive.mastery_effects).some(([id, effect]) => actualMasteries.get(id) !== effect)) issues.push('转换后专精数据缺失')
  for (const item of building.items.itemList) {
    const model = item.viewModel()
    for (const field of modFields.filter(x => !['utilityMods', 'scourgeMods'].includes(x))) {
      if ((model[field]?.length || 0) !== (item.json[field] || []).flatMap(x => x.split('\n')).length) issues.push(`转换后词缀缺失：${itemLabel(item.json)} / ${field}`)
    }
  }
}
