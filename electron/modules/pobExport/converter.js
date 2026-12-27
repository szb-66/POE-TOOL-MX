import { deflateSync } from 'node:zlib'
import { applyPobExportPatchToData, pobIdentities } from './compatibility.js'
import { DATA as POB_DATA } from 'cn-poe-utils/data/pob'
import { internationalPobContext, resolveInternationalItemIdentity } from './internationalCompatibility.js'
import { TranslatorFactory } from 'cn-poe-utils/translator/zh2en'
import { transform } from 'cn-poe-utils/building'
import { PobExportError } from './errors.js'
import { buildBaseIndex, resolveItemIdentity, normalizeAndInspect, checkTranslatedGem, preserveExtraMods, inspectBuilding, hasChinese, isEquipment } from './integrity.js'
import { guardStatTemplates } from './templateSafety.js'
import { cleanClientMarkup, withGemNameVariants, withPassiveNameVariants, withReferenceFallback, withSupportNameVariants, clientModFallback, stripClientReferences } from './clientText.js'
import { computePobExportPatchFingerprint } from '../../../shared/pobExportPatchRules.js'

let activeRuntime = null
let runtimeBuildCount = 0

function createConverterRuntime(rawPatch, fingerprint) {
  const patch = applyPobExportPatchToData(rawPatch)
  const factory = new TranslatorFactory()
  const basic = factory.getBasicTranslator()
  guardStatTemplates(basic)
  for (const [category, method] of [['anointed', 'transAnointed'], ['ascendant', 'transAscendant'], ['keystones', 'transKeystone']]) {
    const ambiguous = new Set(pobIdentities.passiveConflicts[category])
    basic[method] = withPassiveNameVariants(basic[method].bind(basic), ambiguous)
  }
  // The client writes support gems with full-width parentheses while the fixed
  // data mostly uses half-width ones; retry the name in both forms.
  basic.transSkill = withGemNameVariants(basic.transSkill.bind(basic))
  basic.transIndexableSupports = withSupportNameVariants(basic.transIndexableSupports.bind(basic))
  const transBuiltInSupport = basic.transBuiltInSupport.bind(basic)
  basic.transBuiltInSupport = text => {
    const direct = transBuiltInSupport(text)
    if (direct) return direct
    if (typeof text !== 'string') return undefined
    const match = text.trim().match(/^被等级\s*(\d+)\s*的\s*(.+?)\s*辅助$/u)
    if (!match) return undefined
    const enSupport = basic.transIndexableSupports(match[2])
    return enSupport ? `Supported by Level ${match[1]} ${enSupport}` : undefined
  }
  const translateMod = basic.transMod.bind(basic)
  const translateModWithReferences = withReferenceFallback(text => {
    // Some upstream allocation templates embed the passive name literally, so
    // they bypass transAnointed and require the same ambiguity check here.
    const allocation = text.match(/^(?:配置|分配)\s*(.+)$/u)
    if (allocation && pobIdentities.passiveConflicts.anointed.includes(cleanClientMarkup(allocation[1]))) return undefined
    return translateMod(text)
  })
  const textReplacements = patch.textReplacements || []
  basic.transMod = text => translateModWithReferences(text) ?? clientModFallback(text, {
    translate: translateModWithReferences,
    transSkill: basic.transSkill,
    textReplacements
  })
  const byBase = buildBaseIndex()
  runtimeBuildCount += 1
  return { fingerprint, factory, basic, byBase, textReplacements }
}

function ensureConverterRuntime(rawPatch) {
  const fingerprint = computePobExportPatchFingerprint(rawPatch)
  if (!activeRuntime || activeRuntime.fingerprint !== fingerprint) {
    activeRuntime = createConverterRuntime(rawPatch, fingerprint)
  }
  return activeRuntime
}

export function getActiveConverterRuntimeMeta() {
  return {
    fingerprint: activeRuntime?.fingerprint || null,
    buildCount: runtimeBuildCount
  }
}

const fail = (message, warnings = [], extra = {}) => {
  const details = { warnings: [...new Set(warnings)] }
  if (Array.isArray(extra.blockingIssues) && extra.blockingIssues.length) {
    details.blockingIssues = [...new Set(extra.blockingIssues)]
  }
  if (Array.isArray(extra.nonBlockingWarnings) && extra.nonBlockingWarnings.length) {
    details.nonBlockingWarnings = [...new Set(extra.nonBlockingWarnings)]
  }
  throw new PobExportError('CONVERSION_FAILED', message, details)
}
const escapeXml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

function escapeStrings(object, seen = new Set()) {
  if (!object || typeof object !== 'object' || seen.has(object)) return
  seen.add(object)
  for (const key of Object.keys(object)) {
    if (typeof object[key] === 'string') object[key] = escapeXml(object[key])
    else escapeStrings(object[key], seen)
  }
}

function validate(items, passive) {
  if (!Array.isArray(items?.items) || !Number.isInteger(items?.character?.level) || items.character.level < 1 || items.character.level > 100 ||
      !Array.isArray(passive?.items) || !Array.isArray(passive?.hashes) || !Array.isArray(passive?.hashes_ex) ||
      !Number.isInteger(passive?.character) || passive.character < 0 || passive.character > 6 ||
      !Number.isInteger(passive?.ascendancy) || !passive.mastery_effects || !passive.skill_overrides || !passive.jewel_data) {
    fail('角色装备或天赋数据不完整，无法生成可靠的导入码')
  }
  if (![...passive.hashes, ...passive.hashes_ex].every(Number.isInteger)) fail('天赋节点数据无效')
}

export function convertBuild(input) {
  const items = structuredClone(input.items)
  const passive = structuredClone(input.passiveSkills)
  validate(items, passive)
  const issues = []
  normalizeAndInspect(items, passive, issues)
  const expectedNodes = [...passive.hashes]
  const international = input.language === 'en' ? internationalPobContext(items) : null
  const identities = international || pobIdentities
  items.items = items.items.filter(isEquipment)
  const warnings = international ? ['国际服导出使用独立 PoB 2.68.1 数据，请使用 PoB 2.68.1 或更高版本导入。'] : []
  const runtime = ensureConverterRuntime(input.pobExportPatch)
  const translator = runtime.factory.getJsonTranslator()
  const basic = runtime.basic
  // 英文 API 已是 PoB 的输入语言，只让中文片段进入翻译器，保留共用的预处理和完整性检查。
  const englishMethods = {}
  if (input.language === 'en') {
    for (const name of ['transMod', 'transRequirementName', 'transRequirementSuffix', 'transPropertyName', 'transSkill', 'transSkillProp', 'transBaseType', 'transKeystone', 'transBuiltInSupport']) {
      if (typeof basic[name] !== 'function') continue
      englishMethods[name] = basic[name]
      basic[name] = function(value, ...args) {
        return typeof value === 'string' && !hasChinese(value) ? value : englishMethods[name].call(this, value, ...args)
      }
    }
  }
  const transItem = translator.transItem.bind(translator)
  translator.transItem = item => {
    const identity = international ? resolveInternationalItemIdentity(item) : resolveItemIdentity(item, basic, runtime.byBase)
    if (identity.error) issues.push(identity.error)
    // Scope identity resolution to this item; recursive abyss jewels restore the
    // parent resolver on return. The factory and template engine remain reusable.
    const original = basic.transNameAndBaseType
    basic.transNameAndBaseType = identity.error ? original : () => identity
    try { transItem(item) } finally { basic.transNameAndBaseType = original }
  }
  const originalWarn = console.warn
  const originalTree = { classes: POB_DATA.tree.classes, jewelSlots: POB_DATA.tree.jewelSlots }
  // The library is synchronous; capture warnings only during this conversion.
  console.warn = (...args) => warnings.push(`未识别数据：${args.map(String).join(' ')}`)
  try {
    if (international) {
      POB_DATA.tree.classes = international.classes
      POB_DATA.tree.jewelSlots = international.jewelSlots
      for (const id of passive.hashes) if (!international.nodeIds.has(id)) issues.push(`国际服当前天赋树不包含节点：${id}`)
    }
    translator.transItems(items)
    translator.transPassiveSkills(passive)
    for (const item of [...items.items, ...passive.items]) {
      if (!item.baseType || hasChinese(item.baseType)) issues.push(`未识别的装备或珠宝底材：${item.baseType || '缺失'}`)
      if (item.socketedItems) {
        item.socketedItems.sort((a, b) => a.socket - b.socket)
        for (const gem of item.socketedItems) {
          if (!gem.abyssJewel) {
            if (typeof gem.builtInSupport === 'string') {
              gem.builtInSupport = stripClientReferences(gem.builtInSupport)
                .replace(/<[^>]+>\{([^}]+)\}/gu, '$1')
                .replace(/\[([^[\]|]+)\]/gu, '$1')
            }
            checkTranslatedGem(gem, issues, identities)
          }
        }
      }
      preserveExtraMods(item, warnings)
    }
    for (const [id, override] of Object.entries(passive.skill_overrides)) {
      if (!override.name || hasChinese(override.name)) issues.push(`未识别的天赋覆盖：${id} / ${override.name || '缺失名称'}`)
    }
    const ascendancies = identities.classes[passive.character]?.ascendancies
    if (!ascendancies || passive.ascendancy < 0 || passive.ascendancy > ascendancies.length) issues.push('升华职业数据无效')
    if (issues.length) fail('角色存在未识别或不完整数据，无法完整导出', [...issues, ...warnings], { blockingIssues: issues, nonBlockingWarnings: warnings })
    const building = transform(items, passive)
    // Upstream creates an empty skill group when an abyss jewel precedes a gem.
    building.skills.skillSet.skills = building.skills.skillSet.skills.filter(group => group.gems.length)
    building.config.enemyIsBoss = undefined
    if (!building.build.ascendClassName) building.build.ascendClassName = 'None'
    building.tree.spec.secondaryAscendClassId = passive.alternate_ascendancy ?? 0
    // The serializer defaults to 3.28; select the independently loaded realm tree.
    if (building.tree.spec.treeVersion === '3_28') building.tree.spec.treeVersion = international?.treeVersion || '3_30'
    inspectBuilding(building, items, passive, expectedNodes, issues, identities)
    if (issues.length) fail('构筑转换后数据不完整，未生成导入码', [...issues, ...warnings], { blockingIssues: issues, nonBlockingWarnings: warnings })
    if (building.tree.spec.treeVersion !== (international?.treeVersion || '3_30')) warnings.push('该角色使用特殊天赋树，请在 PoB 中核对天赋版本。')
    if (passive.hashes_ex.length) warnings.push('星团珠宝节点由官网扩展节点换算，导入后请核对星团配置。')
    if (warnings.some(w => /untranslated|未识别词缀/.test(w))) warnings.push('未识别词缀已保留原文，可能影响 PoB 计算，请在导入后核对。')
    escapeStrings(building)
    const xml = building.toString()
    if (/\b(?:undefined|NaN)\b/.test(xml)) fail('构筑包含无法识别的数据，未生成导入码', warnings)
    return { code: deflateSync(Buffer.from(xml, 'utf8')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'), warnings: [...new Set(warnings)] }
  } catch (error) {
    if (error instanceof PobExportError) throw error
    fail('角色数据转换失败，可能包含当前版本不支持的装备、技能或天赋', [...issues, ...warnings], { blockingIssues: issues, nonBlockingWarnings: warnings })
  } finally {
    POB_DATA.tree.classes = originalTree.classes
    POB_DATA.tree.jewelSlots = originalTree.jewelSlots
    for (const [name, method] of Object.entries(englishMethods)) basic[name] = method
    console.warn = originalWarn
  }
}

const RARITY_BY_FRAME = ['Normal', 'Magic', 'Rare', 'Unique']
const POB_NAME_FIXUPS = { 'Doppelgänger Guise': 'Doppelganger Guise', Mjölner: 'Mjolner' }
const POB_BASE_FIXUPS = { 'Maelström Staff': 'Maelstrom Staff' }

function formatTranslatedItemToPobRaw(json) {
  const rarity = RARITY_BY_FRAME[Number(json?.frameType)] || 'Rare'
  const name = POB_NAME_FIXUPS[json?.name] || json?.name || ''
  const baseType = POB_BASE_FIXUPS[json?.baseType] || json?.baseType || ''
  let typeLine = json?.typeLine || baseType
  if (!name && typeLine) {
    for (const [raw, fixed] of Object.entries(POB_BASE_FIXUPS)) {
      if (typeLine.includes(raw)) typeLine = typeLine.replace(raw, fixed)
    }
  }
  const propMap = new Map()
  for (const prop of json?.properties || []) {
    if (prop?.name) propMap.set(prop.name, prop)
  }
  const lines = [`Rarity: ${rarity.toUpperCase()}`]
  if (name) {
    lines.push(name)
    lines.push(baseType || typeLine)
  } else {
    lines.push(typeLine || baseType)
  }
  const propValue = key => propMap.get(key)?.values?.[0]?.[0]
  const qualityText = propValue('Quality')
  const quality = qualityText !== undefined ? parseInt(qualityText, 10) : undefined
  if (propValue('Evasion Rating')) lines.push(`Evasion: ${propValue('Evasion Rating')}`)
  if (propValue('Energy Shield')) lines.push(`Energy Shield: ${propValue('Energy Shield')}`)
  if (propValue('Armour')) lines.push(`Armour: ${propValue('Armour')}`)
  if (propValue('Ward')) lines.push(`Ward: ${propValue('Ward')}`)
  if (json?.id) lines.push(`Unique ID: ${json.id}`)
  if (json?.influences?.shaper) lines.push('Shaper Item')
  if (json?.influences?.elder) lines.push('Elder Item')
  if (json?.influences?.warlord) lines.push('Warlord Item')
  if (json?.influences?.hunter) lines.push('Hunter Item')
  if (json?.influences?.crusader) lines.push('Crusader Item')
  if (json?.influences?.redeemer) lines.push('Redeemer Item')
  if (json?.searing) lines.push('Searing Exarch Item')
  if (json?.tangled) lines.push('Eater of Worlds Item')
  if (Number.isFinite(Number(json?.ilvl))) lines.push(`Item Level: ${json.ilvl}`)
  if (Number.isFinite(quality)) lines.push(`Quality: ${quality}`)
  if (Array.isArray(json?.sockets) && json.sockets.length) {
    const parts = []
    for (let i = 0; i < json.sockets.length; i++) {
      if (i > 0) parts.push(json.sockets[i].group === json.sockets[i - 1].group ? '-' : ' ')
      parts.push(json.sockets[i].sColour || 'W')
    }
    lines.push(`Sockets: ${parts.join('')}`)
  }
  if (propValue('Radius')) lines.push(`Radius: ${propValue('Radius')}`)
  if (propValue('Limited to')) lines.push(`Limited to: ${propValue('Limited to')}`)
  const flatten = list => (Array.isArray(list) ? list.flatMap(entry => String(entry).split('\n')).filter(Boolean) : [])
  const enchants = flatten(json?.enchantMods)
  const implicits = flatten(json?.implicitMods)
  const explicits = flatten(json?.explicitMods)
  const mutated = flatten(json?.mutatedMods)
  const fractured = flatten(json?.fracturedMods)
  const crafted = flatten(json?.craftedMods)
  const crucible = flatten(json?.crucibleMods)
  lines.push(`Implicits: ${enchants.length + implicits.length}`)
  for (const mod of enchants) lines.push(`{crafted}${mod}`)
  for (const mod of implicits) lines.push(mod)
  for (const mod of fractured) lines.push(`{fractured}${mod}`)
  for (const mod of explicits) lines.push(mod)
  for (const mod of mutated) lines.push(`{mutated}${mod}`)
  for (const mod of crafted) lines.push(`{crafted}${mod}`)
  for (const mod of crucible) lines.push(`{crucible}${mod}`)
  if (json?.corrupted) lines.push('Corrupted')
  return lines.join('\n')
}

const SLOT_TO_INVENTORY_ID = {
  'Weapon 1': 'Weapon',
  'Weapon 2': 'Offhand',
  'Helmet': 'Helm',
  'Body Armour': 'BodyArmour',
  'Gloves': 'Gloves',
  'Boots': 'Boots',
  'Amulet': 'Amulet',
  'Ring 1': 'Ring',
  'Ring 2': 'Ring2',
  'Belt': 'Belt'
}

const IGNORED_TRADE_MOD_FIELDS = new Set(['cosmeticMods', 'pseudoMods', 'veiledMods'])

function normalizeOfficialItemMods(item, issues = []) {
  if (!item || typeof item !== 'object') return
  const extraFractured = []
  const extraCrafted = []
  const extraMutated = []
  const extraCrucible = []
  for (const [field, values] of Object.entries(item)) {
    if (!field.endsWith('Mods')) continue
    if (IGNORED_TRADE_MOD_FIELDS.has(field)) {
      delete item[field]
      continue
    }
    if (!Array.isArray(values)) {
      issues.push(`词缀数据格式无效：${field}`)
      item[field] = []
      continue
    }
    item[field] = values.flatMap(mod => {
      if (typeof mod === 'string') return [mod]
      if (typeof mod?.description === 'string') {
        const text = mod.description
        const flags = mod.flags && typeof mod.flags === 'object' ? mod.flags : mod
        const domain = String(mod.domain || '').toLowerCase()
        if (field === 'explicitMods') {
          if (flags.mutated === true || domain === 'mutated') {
            extraMutated.push(text)
            return []
          }
          if (flags.fractured === true || domain === 'fractured') {
            extraFractured.push(text)
            return []
          }
          if (flags.crafted === true || domain === 'crafted') {
            extraCrafted.push(text)
            return []
          }
          if (flags.crucible === true || domain === 'crucible') {
            extraCrucible.push(text)
            return []
          }
        }
        return [text]
      }
      issues.push(`词缀数据格式无法识别：${field}`)
      return []
    })
  }
  if (extraFractured.length) item.fracturedMods = [...(item.fracturedMods || []), ...extraFractured]
  if (extraCrafted.length) item.craftedMods = [...(item.craftedMods || []), ...extraCrafted]
  if (extraMutated.length) item.mutatedMods = [...(item.mutatedMods || []), ...extraMutated]
  if (extraCrucible.length) item.crucibleMods = [...(item.crucibleMods || []), ...extraCrucible]
  for (const child of item.socketedItems || []) {
    if (child?.abyssJewel) normalizeOfficialItemMods(child, issues)
  }
}

function stripReferencesOnItemMods(item) {
  if (!item || typeof item !== 'object') return
  for (const [field, values] of Object.entries(item)) {
    if (!field.endsWith('Mods') || !Array.isArray(values)) continue
    item[field] = values.map(line => stripClientReferences(line))
  }
  for (const child of item.socketedItems || []) {
    if (child?.abyssJewel) stripReferencesOnItemMods(child)
  }
}

export function translateOfficialItemToPobText(officialItem, { language = 'zh-CN', slotName = '', pobExportPatch = null } = {}) {
  if (!officialItem || typeof officialItem !== 'object') {
    return { ok: false, text: '', complete: false, warnings: ['物品数据为空'] }
  }
  const item = structuredClone(officialItem)
  if (slotName && SLOT_TO_INVENTORY_ID[slotName]) {
    item.inventoryId = SLOT_TO_INVENTORY_ID[slotName]
  } else if (item.inventoryId && !Object.values(SLOT_TO_INVENTORY_ID).includes(item.inventoryId)) {
    delete item.inventoryId
  }
  const warnings = []
  const issues = []
  normalizeOfficialItemMods(item, issues)
  const runtime = ensureConverterRuntime(pobExportPatch)
  const translator = runtime.factory.getJsonTranslator()
  const basic = runtime.basic
  const englishMethods = {}
  const originalWarn = console.warn
  const originalTransName = basic.transNameAndBaseType
  console.warn = (...args) => warnings.push(`未识别词缀：${args.map(String).join(' ')}`)
  try {
    if (language === 'en') {
      for (const name of ['transMod', 'transRequirementName', 'transRequirementSuffix', 'transPropertyName', 'transSkill', 'transSkillProp', 'transBaseType', 'transKeystone', 'transBuiltInSupport']) {
        if (typeof basic[name] !== 'function') continue
        englishMethods[name] = basic[name]
        basic[name] = function(value, ...args) {
          return typeof value === 'string' && !hasChinese(value) ? value : englishMethods[name].call(this, value, ...args)
        }
      }
    }
    let identity
    if (language === 'en') {
      identity = item.inventoryId
        ? resolveInternationalItemIdentity(item)
        : { name: item.name || (item.frameType === 2 ? 'Item' : ''), baseType: item.baseType || '' }
    } else {
      identity = resolveItemIdentity(item, basic, runtime.byBase)
    }
    if (identity.error) issues.push(identity.error)
    basic.transNameAndBaseType = identity.error ? originalTransName : () => identity
    translator.transItem(item)
    preserveExtraMods(item, warnings)
    stripReferencesOnItemMods(item)
    if (!item.baseType || hasChinese(item.baseType)) {
      issues.push(`未识别的装备底材：${item.baseType || '缺失'}`)
    }
    const text = formatTranslatedItemToPobRaw(item)
    const untranslatedMods = text.split('\n').filter(line => hasChinese(line))
    if (untranslatedMods.length) {
      warnings.push(`包含 ${untranslatedMods.length} 条未翻译词缀`)
    }
    const flattenMods = list => (Array.isArray(list) ? list.flatMap(entry => String(entry).split('\n')).filter(Boolean) : [])
    return {
      ok: issues.length === 0,
      text,
      name: item.name || item.typeLine || item.baseType || '',
      baseType: item.baseType || '',
      rarity: RARITY_BY_FRAME[Number(item.frameType)] || 'Rare',
      mods: {
        enchant: flattenMods(item.enchantMods),
        implicit: flattenMods(item.implicitMods),
        fractured: flattenMods(item.fracturedMods),
        explicit: flattenMods(item.explicitMods),
        mutated: flattenMods(item.mutatedMods),
        crafted: flattenMods(item.craftedMods)
      },
      complete: issues.length === 0 && warnings.length === 0 && untranslatedMods.length === 0,
      warnings: [...new Set([...issues, ...warnings])]
    }
  } catch (error) {
    return {
      ok: false,
      text: '',
      complete: false,
      warnings: [`装备转换失败：${error?.message || '未知错误'}`]
    }
  } finally {
    basic.transNameAndBaseType = originalTransName
    for (const [name, method] of Object.entries(englishMethods)) basic[name] = method
    console.warn = originalWarn
  }
}
