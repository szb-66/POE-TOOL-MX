import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA as CN_POE_DATA } from 'cn-poe-utils/data/poe'
import { slotLabel } from '../../../shared/pobAdvisor.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const compatPath = path.resolve(moduleDir, '../../assets/pob-export/compatibility.json')

const CLASS_ZH = {
  Witch: '女巫',
  Necromancer: '死灵师',
  Occultist: '秘术家',
  Elementalist: '元素使',
  Shadow: '暗影刺客',
  Trickster: '欺诈师',
  Saboteur: '破坏者',
  Assassin: '刺客',
  Ranger: '游侠',
  Deadeye: '锐眼',
  Pathfinder: '追猎者',
  Warden: '守望者',
  Raider: '侠客',
  Duelist: '决斗者',
  Slayer: '处刑者',
  Gladiator: '卫士',
  Champion: '冠军',
  Marauder: '野蛮人',
  Juggernaut: '勇士',
  Berserker: '暴徒',
  Chieftain: '酋长',
  Templar: '圣堂武僧',
  Inquisitor: '判官',
  Hierophant: '圣宗',
  Guardian: '守护者',
  Scion: '贵族',
  Ascendant: '升华使徒',
  Reliquarian: '守藏者',
  Luminary: '光明使者',
  None: '未升华'
}

const DPS_FIELD_ZH = {
  FullDPS: '综合总 DPS',
  CombinedDPS: '综合 DPS',
  MinionDPS: '召唤物总 DPS',
  TotalDPS: '击中 DPS'
}

const PLACEHOLDER_ITEM_NAME_RE = /^(?:item|new item|rare item|magic item)$/i

export function isPlaceholderItemName(name) {
  const trimmed = String(name || '').trim()
  return !trimmed || PLACEHOLDER_ITEM_NAME_RE.test(trimmed)
}

const ITEM_SECTIONS = [
  'amulets', 'belts', 'bodyArmours', 'boots', 'flasks', 'gloves', 'helmets',
  'jewels', 'quivers', 'rings', 'shields', 'tattoos', 'tinctures', 'weapons'
]

const SUPPORT_GEM_SUFFIX_RE = /[（(](?:强辅|辅)[）)]$/u

function normalizeKey(value) {
  return String(value || '').trim().toLowerCase()
}

function statSkeleton(text) {
  return String(text || '')
    .trim()
    .replace(/\{(\d+)\}/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function parseSimpleCsvMap(filePath, targetMap, { excludeValue } = {}) {
  if (!fs.existsSync(filePath)) return
  let raw
  try {
    raw = fs.readFileSync(filePath, 'utf8')
  } catch {
    return
  }
  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue
    // Match standard two-column CSV: "en","zh" or "en",zh or en,zh
    let en = ''
    let zh = ''
    if (line.startsWith('"')) {
      const m = line.match(/^"((?:[^"]|"")*)",\s*(?:"((?:[^"]|"")*)"|([^,\r\n]*))/)
      if (!m) continue
      en = m[1].replace(/""/g, '"').trim()
      zh = (m[2] ?? m[3] ?? '').replace(/""/g, '"').trim()
    } else {
      const comma = line.indexOf(',')
      if (comma <= 0) continue
      en = line.slice(0, comma).trim()
      zh = line.slice(comma + 1).trim().replace(/^"|"$/g, '')
    }
    if (en && zh && en !== zh && !excludeValue?.test(zh)) {
      const key = normalizeKey(en)
      if (!targetMap.has(key)) targetMap.set(key, zh)
    }
  }
}

let baseDictCache = null

function ingestDataset(data, { skills, passives, items, statTemplates }, { overwritePassives = true } = {}) {
  if (!data || typeof data !== 'object') return
  for (const section of ['gemSkills', 'transfiguredSkills', 'hybridSkills', 'indexableSupports']) {
    for (const entry of data[section] || []) {
      if (!entry?.en || !entry?.zh) continue
      const en = String(entry.en).trim()
      const zh = String(entry.zh).trim()
      skills.set(normalizeKey(en), zh)
      if (section === 'indexableSupports' && !/support$/i.test(en)) {
        skills.set(normalizeKey(`${en} Support`), zh)
      }
      const withoutSupport = en.replace(/\s+Support$/i, '')
      if (!skills.has(normalizeKey(withoutSupport))) {
        skills.set(normalizeKey(withoutSupport), zh)
      }
    }
  }

  for (const section of ['anointed', 'keystones', 'ascendant']) {
    for (const entry of data[section] || []) {
      if (!entry?.en || !entry?.zh) continue
      const zh = String(entry.zh).trim()
      if (SUPPORT_GEM_SUFFIX_RE.test(zh)) continue
      const key = normalizeKey(entry.en)
      if (!overwritePassives && passives.has(key)) continue
      passives.set(key, zh)
    }
  }

  for (const section of ITEM_SECTIONS) {
    for (const base of data[section] || []) {
      if (base?.en && base?.zh) {
        items.set(normalizeKey(base.en), String(base.zh).trim())
      }
      for (const u of base?.uniques || []) {
        if (u?.en && u?.zh) {
          items.set(normalizeKey(u.en), String(u.zh).trim())
        }
      }
    }
  }

  for (const entry of data.stats || []) {
    if (!entry?.en || !entry?.zh) continue
    const skel = statSkeleton(entry.en)
    if (!skel) continue
    statTemplates.set(skel, { en: entry.en, zh: entry.zh })
  }
}

function loadBaseDictionaries() {
  if (baseDictCache) return baseDictCache
  const maps = {
    skills: new Map(),
    passives: new Map(),
    items: new Map(),
    statTemplates: new Map()
  }

  ingestDataset(CN_POE_DATA, maps)
  try {
    const compat = JSON.parse(fs.readFileSync(compatPath, 'utf8'))
    ingestDataset(compat?.data, maps, { overwritePassives: false })
  } catch {
    /* keep cn-poe-utils base dataset if compatibility.json unavailable */
  }

  baseDictCache = maps
  return baseDictCache
}

export class PobChineseLocalizer {
  constructor() {
    this.base = loadBaseDictionaries()
    this.charmLoadedRoot = ''
    this.charmPassives = new Map()
    this.charmStats = new Map()
    this.charmItems = new Map()
    this.charmSkills = new Map()
    this.modLineCache = new Map()
  }

  attachPoeCharmDir(pobDir) {
    if (!pobDir) return
    const charmRoot = path.dirname(pobDir)
    if (charmRoot === this.charmLoadedRoot) return
    const zhDir = path.join(charmRoot, 'Data', 'Translate', 'zh-rCN')
    if (!fs.existsSync(zhDir)) return
    this.charmLoadedRoot = charmRoot
    this.charmPassives.clear()
    this.charmStats.clear()
    this.charmItems.clear()
    this.charmSkills.clear()
    this.modLineCache.clear()
    parseSimpleCsvMap(path.join(zhDir, 'tree_dn.csv'), this.charmPassives, { excludeValue: SUPPORT_GEM_SUFFIX_RE })
    parseSimpleCsvMap(path.join(zhDir, 'passiveTree.csv'), this.charmPassives, { excludeValue: SUPPORT_GEM_SUFFIX_RE })
    parseSimpleCsvMap(path.join(zhDir, 'tree_sd.csv'), this.charmStats)
    parseSimpleCsvMap(path.join(zhDir, 'Uniques.txt.csv'), this.charmItems)
    parseSimpleCsvMap(path.join(zhDir, 'Items_Armour.txt.csv'), this.charmItems)
    parseSimpleCsvMap(path.join(zhDir, 'Items_Weapons.txt.csv'), this.charmItems)
    parseSimpleCsvMap(path.join(zhDir, 'Items_Gems.csv'), this.charmSkills)
    parseSimpleCsvMap(path.join(zhDir, 'Gems_data.csv'), this.charmSkills)
  }

  className(en) {
    return CLASS_ZH[en] || en || ''
  }

  dpsFieldLabel(field) {
    return DPS_FIELD_ZH[field] || field || '有效输出'
  }

  slotName(slot) {
    return slotLabel(slot)
  }

  skill(en) {
    const raw = String(en || '').trim()
    if (!raw) return ''
    const key = normalizeKey(raw)
    if (this.base.skills.has(key)) return this.base.skills.get(key)
    const stripped = normalizeKey(raw.replace(/\s+Support$/i, ''))
    if (this.base.skills.has(stripped)) return this.base.skills.get(stripped)
    if (this.charmSkills.has(key)) return this.charmSkills.get(key)
    if (/^Awakened\s+/i.test(raw)) {
      const inner = raw.replace(/^Awakened\s+/i, '')
      const innerZh = this.skill(inner)
      if (innerZh && innerZh !== inner) {
        return `强辅：${innerZh.replace(/[（(]辅[）)]$/u, '')}`
      }
    }
    if (/^Vaal\s+/i.test(raw)) {
      const inner = raw.replace(/^Vaal\s+/i, '')
      const innerZh = this.skill(inner)
      if (innerZh && innerZh !== inner) return `瓦尔·${innerZh}`
    }
    return raw
  }

  passive(en) {
    const raw = String(en || '').trim()
    if (!raw) return ''
    const key = normalizeKey(raw)
    return this.charmPassives.get(key) || this.base.passives.get(key) || raw
  }

  itemName(en) {
    const raw = String(en || '').trim()
    if (!raw || PLACEHOLDER_ITEM_NAME_RE.test(raw)) return ''
    const key = normalizeKey(raw)
    if (this.base.items.has(key)) return this.base.items.get(key)
    if (this.charmItems.has(key)) return this.charmItems.get(key)
    // Often PoB title is "UniqueName, BaseType" or placeholder "Item, BaseType"
    if (raw.includes(',')) {
      const rawParts = raw.split(',').map(p => p.trim()).filter(Boolean)
      if (rawParts.length >= 2 && isPlaceholderItemName(rawParts[0])) {
        return this.itemName(rawParts.slice(1).join(', '))
      }
      const parts = rawParts.map(p => this.itemName(p)).filter(Boolean)
      return parts.join(' · ')
    }
    return raw
  }

  cleanDisplayItemName(rawName, baseName = '', baseNameZh = '') {
    const fallbackBase = baseNameZh || this.itemName(baseName) || String(baseName || '').trim()
    const raw = String(rawName || '').trim()
    if (!raw || isPlaceholderItemName(raw)) {
      return fallbackBase
    }
    if (raw.includes(',')) {
      const rawParts = raw.split(',').map(p => p.trim()).filter(Boolean)
      if (rawParts.length >= 2 && isPlaceholderItemName(rawParts[0])) {
        const rest = rawParts.slice(1).join(', ')
        return fallbackBase || this.itemName(rest) || rest
      }
    }
    return raw
  }

  modLine(en) {
    const source = en && typeof en === 'object' && typeof en.description === 'string'
      ? en.description
      : en
    const raw = String(source || '').replace(/\[[^[\]|]*\|([^[\]]*)\]/gu, '$1').trim()
    if (!raw) return ''
    if (/[\u4e00-\u9fff]/.test(raw)) return raw
    const cached = this.modLineCache.get(raw)
    if (cached !== undefined) return cached
    const exactKey = normalizeKey(raw)
    let result = raw
    if (this.charmStats.has(exactKey)) {
      result = this.charmStats.get(exactKey)
    } else {
      const alloc = raw.match(/^Allocates\s+(.+)$/i)
      if (alloc) {
        result = `配置 ${this.passive(alloc[1])}`
      } else {
        const skel = statSkeleton(raw)
        const tmpl = this.base.statTemplates.get(skel)
        if (tmpl) {
          const numbers = raw.match(/[+-]?\d+(?:\.\d+)?/g) || []
          let rendered = tmpl.zh
          let used = 0
          rendered = rendered.replace(/\{(\d+)\}/g, (_m, idx) => {
            const val = numbers[Number(idx)] ?? numbers[used] ?? ''
            used++
            return val.replace(/^\+/, '')
          })
          if (rendered.includes('#') && numbers.length) {
            let i = 0
            rendered = rendered.replace(/#/g, () => (numbers[i++] || '').replace(/^\+/, ''))
          }
          result = rendered
        }
      }
    }
    if (this.modLineCache.size >= 10000) {
      this.modLineCache.clear()
    }
    this.modLineCache.set(raw, result)
    return result
  }

  localizeSnapshot(snapshot) {
    if (!snapshot) return snapshot
    const localized = structuredClone(snapshot)
    if (localized.summary) {
      localized.summary.classNameZh = this.className(localized.summary.className)
      localized.summary.ascendClassNameZh = this.className(localized.summary.ascendClassName)
      localized.summary.mainSkillNameZh = this.skill(localized.summary.mainSkillName)
    }
    if (localized.metrics) {
      localized.metrics.activeDpsFieldZh = this.dpsFieldLabel(localized.metrics.activeDpsField)
    }
    for (const group of localized.skills || []) {
      group.labelZh = this.skill(group.label)
      group.slotZh = group.slot ? this.slotName(group.slot) : ''
      if (group.activeSkillName) {
        group.activeSkillNameZh = this.skill(group.activeSkillName)
      }
      for (const sub of group.activeSkills || []) {
        sub.nameZh = this.skill(sub.name)
      }
      for (const gem of group.gems || []) {
        gem.nameZh = this.skill(gem.name)
      }
    }
    for (const slot of localized.slots || []) {
      slot.slotLabel = this.slotName(slot.slotName)
      slot.baseNameZh = this.itemName(slot.baseName)
      slot.nameZh = slot.isUnique
        ? (this.itemName(slot.name) || slot.baseNameZh)
        : this.cleanDisplayItemName(slot.name, slot.baseName, slot.baseNameZh)
      slot.anointsZh = (slot.anoints || []).map(a => this.passive(a))
      slot.modsZh = (slot.mods || []).map(m => this.modLine(m))
    }
    for (const flask of localized.flasks || []) {
      flask.baseNameZh = this.itemName(flask.baseName)
      flask.nameZh = this.itemName(flask.name) || flask.baseNameZh
      flask.modsZh = (flask.mods || []).map(m => this.modLine(m))
    }
    for (const row of localized.manaReservations || []) {
      row.skillNameZh = this.skill(row.skillName)
    }
    return localized
  }
}

export const pobLocalizer = new PobChineseLocalizer()
