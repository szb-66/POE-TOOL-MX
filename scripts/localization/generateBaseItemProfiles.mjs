#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')
const DATASET_PATH = path.join(repoRoot, 'electron', 'assets', 'crafting-data-international', 'dataset.json')
const OUTPUT_PATH = path.join(repoRoot, 'electron', 'modules', 'localization', 'baseItemProfiles.json')

const ITEM_CLASS_MAP = {
  AbyssJewel: 'Abyss Jewels',
  Amulet: 'Amulets',
  Belt: 'Belts',
  BodyArmour: 'Body Armours',
  Boots: 'Boots',
  Bow: 'Bows',
  Claw: 'Claws',
  Dagger: 'Daggers',
  Gloves: 'Gloves',
  Helmet: 'Helmets',
  HybridFlask: 'Hybrid Flasks',
  Jewel: 'Jewels',
  LifeFlask: 'Life Flasks',
  ManaFlask: 'Mana Flasks',
  OneHandAxe: 'One Hand Axes',
  OneHandMace: 'One Hand Maces',
  OneHandSword: 'One Hand Swords',
  Quiver: 'Quivers',
  Ring: 'Rings',
  RuneDagger: 'Rune Daggers',
  Sceptre: 'Sceptres',
  Shield: 'Shields',
  Staff: 'Staves',
  ThrustingOneHandSword: 'Thrusting One Hand Swords',
  TwoHandAxe: 'Two Hand Axes',
  TwoHandMace: 'Two Hand Maces',
  TwoHandSword: 'Two Hand Swords',
  UtilityFlask: 'Utility Flasks',
  Wand: 'Wands',
  Warstaff: 'Warstaves'
}

// 仍在国际服交易目录与 baseitemtypes 中存在、但因版本移出常规掉落池而不在 dataset.json 中的历史底材。
const LEGACY_BASE_PROFILES = {
  'Heavy Quiver': {
    c: 'Quivers',
    r: [5, 0, 0, 0],
    imp: [
      {
        t: 'Adds # to # Physical Damage to Attacks',
        v: [[1, 1], [4, 4]]
      }
    ]
  }
}

export function normalizeImplicitTemplate(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[（(][+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?[）)]/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]#/g, '#')
}

function buildProfiles() {
  const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8'))
  const profiles = {}
  const sortedBases = [...(dataset.bases || [])].sort((a, b) => String(a.name).localeCompare(String(b.name), 'en'))

  for (const base of sortedBases) {
    const name = String(base?.name || '').trim()
    if (!name) continue
    const rec = {}
    const mappedClass = ITEM_CLASS_MAP[base.itemClass]
    if (mappedClass) rec.c = mappedClass

    const req = base.requirements || {}
    const level = Number(req.level) || 0
    const str = Number(req.strength) || 0
    const dex = Number(req.dexterity) || 0
    const int = Number(req.intelligence) || 0
    if (level || str || dex || int) {
      rec.r = [level, str, dex, int]
    }

    for (const stat of base.baseStats || []) {
      const vals = Array.isArray(stat.values) ? stat.values : []
      if (stat.label === 'Physical Damage' && vals.length >= 2) {
        const min = Number(vals[0]?.min)
        const max = Number(vals[1]?.min)
        if (Number.isFinite(min) && Number.isFinite(max) && max > 0) rec.pd = [min, max]
      } else if (stat.label === 'Critical Strike Chance' && vals.length >= 1) {
        const cc = Number(vals[0]?.min)
        if (Number.isFinite(cc) && cc > 0) rec.cc = cc
      } else if (stat.label === 'Attacks per Second' && vals.length >= 1) {
        const as = Number(vals[0]?.min)
        if (Number.isFinite(as) && as > 0) rec.as = as
      }
    }

    const implicits = []
    for (const mod of base.implicitModifiers || []) {
      const text = String(mod?.text || '').trim()
      if (!text) continue
      const t = normalizeImplicitTemplate(text)
      const v = (mod.values || [])
        .map(item => [Number(item?.min), Number(item?.max)])
        .filter(([min, max]) => Number.isFinite(min) && Number.isFinite(max))
      implicits.push(v.length ? { t, v } : { t })
    }
    if (implicits.length) rec.imp = implicits

    if (Object.keys(rec).length) profiles[name] = rec
  }

  for (const [name, profile] of Object.entries(LEGACY_BASE_PROFILES)) {
    if (!profiles[name]) profiles[name] = profile
  }

  return profiles
}

const profiles = buildProfiles()
const sortedOutput = Object.fromEntries(
  Object.entries(profiles).sort(([a], [b]) => a.localeCompare(b, 'en'))
)
fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(sortedOutput)}\n`, 'utf8')
console.log(`Generated ${Object.keys(sortedOutput).length} base item profiles -> ${OUTPUT_PATH} (${fs.statSync(OUTPUT_PATH).size} bytes)`)
