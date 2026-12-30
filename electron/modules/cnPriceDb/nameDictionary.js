import { seasonAsset } from '../season.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const CN_CATALOG_PATH = seasonAsset('cn', 'trade', path.resolve(dirname, '../priceCheck/catalog.json'))
const EN_CATALOG_PATH = seasonAsset('international', 'trade', path.resolve(dirname, '../priceCheck/catalog.international.json'))

export function normalizeCnPriceNameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

let cachedDictionary = null

export function buildCnPriceNameDictionary({
  cnCurrencyLabels = null,
  enCurrencyLabels = null
} = {}) {
  let cnLabels = cnCurrencyLabels
  let enLabels = enCurrencyLabels

  if (!cnLabels || !enLabels) {
    try {
      if (!cnLabels) {
        cnLabels = JSON.parse(fs.readFileSync(CN_CATALOG_PATH, 'utf8')).currencyLabels || {}
      }
    } catch {
      cnLabels = {}
    }
    try {
      if (!enLabels) {
        enLabels = JSON.parse(fs.readFileSync(EN_CATALOG_PATH, 'utf8')).currencyLabels || {}
      }
    } catch {
      enLabels = {}
    }
  }

  const slugToCn = new Map()
  const slugToEn = new Map()
  const enToSlug = new Map()
  const cnToSlug = new Map()
  const enToCn = new Map()
  const cnToEn = new Map()

  for (const [slug, rawCn] of Object.entries(cnLabels || {})) {
    const cn = String(rawCn || '').trim()
    if (!slug || !cn) continue
    slugToCn.set(slug, cn)
    const cnKey = normalizeCnPriceNameKey(cn)
    if (cnKey && !cnToSlug.has(cnKey)) cnToSlug.set(cnKey, slug)
  }

  for (const [slug, rawEn] of Object.entries(enLabels || {})) {
    const en = String(rawEn || '').trim()
    if (!slug || !en) continue
    slugToEn.set(slug, en)
    const enKey = normalizeCnPriceNameKey(en)
    if (enKey && !enToSlug.has(enKey)) enToSlug.set(enKey, slug)
    const cn = slugToCn.get(slug)
    if (cn) {
      if (enKey && !enToCn.has(enKey)) enToCn.set(enKey, cn)
      const cnKey = normalizeCnPriceNameKey(cn)
      if (cnKey && !cnToEn.has(cnKey)) cnToEn.set(cnKey, en)
    }
  }

  const resolveAliases = ({ name = '', engname = '' } = {}) => {
    const rawCn = String(name || '').trim()
    const rawEn = String(engname || '').trim()
    const rawEnKey = normalizeCnPriceNameKey(rawEn)
    const rawCnKey = normalizeCnPriceNameKey(rawCn)

    let officialSlug = ''
    let officialCn = ''
    let officialEn = ''

    if (rawEnKey && enToSlug.has(rawEnKey)) {
      officialSlug = enToSlug.get(rawEnKey)
      officialCn = slugToCn.get(officialSlug) || ''
      officialEn = slugToEn.get(officialSlug) || rawEn
    } else if (rawCnKey && cnToSlug.has(rawCnKey)) {
      officialSlug = cnToSlug.get(rawCnKey)
      officialCn = slugToCn.get(officialSlug) || rawCn
      officialEn = slugToEn.get(officialSlug) || rawEn
    } else {
      officialCn = (rawEnKey && enToCn.get(rawEnKey)) || ''
      officialEn = (rawCnKey && cnToEn.get(rawCnKey)) || ''
    }

    const displayName = officialCn || rawCn || officialEn || rawEn
    const aliasKeys = []
    const seen = new Set()
    for (const candidate of [officialCn, rawCn, officialEn, rawEn]) {
      const key = normalizeCnPriceNameKey(candidate)
      if (!key || seen.has(key)) continue
      seen.add(key)
      aliasKeys.push(key)
    }

    return {
      displayName,
      officialCn: officialCn || rawCn,
      officialEn: officialEn || rawEn,
      officialSlug,
      aliasKeys
    }
  }

  return Object.freeze({
    slugToCn,
    slugToEn,
    enToSlug,
    cnToSlug,
    enToCn,
    cnToEn,
    resolveAliases
  })
}

export function getCnPriceNameDictionary() {
  if (!cachedDictionary) {
    cachedDictionary = buildCnPriceNameDictionary()
  }
  return cachedDictionary
}

export function mapCnCurrencyCategory(rawCategory = '', name = '', engname = '') {
  const cat = normalizeCnPriceNameKey(rawCategory)
  const cn = normalizeCnPriceNameKey(name)
  const en = normalizeCnPriceNameKey(engname)

  if (cat.includes('催化') || cat.includes('catalyst') || cn.includes('催化剂') || en.endsWith('catalyst')) {
    return 'catalyst'
  }
  if (cat.includes('圣甲虫') || cat.includes('scarab') || cn.includes('圣甲虫') || en.includes('scarab')) {
    return 'scarab'
  }
  if (
    cat.includes('精华') || cat.includes('精髓') || cat.includes('essence') ||
    cn.includes('精华') || cn.includes('精髓') || en.includes('essence of')
  ) {
    return 'essence'
  }
  if (
    cat.includes('地心') || cat.includes('掘矿') || cat.includes('化石') || cat.includes('共振器') ||
    cat.includes('fossil') || cat.includes('resonator') ||
    cn.includes('化石') || cn.includes('共振器') || en.includes('fossil') || en.includes('resonator')
  ) {
    return 'fossil'
  }
  if (cat.includes('圣油') || cat.includes('枯疫') || cat.includes('菌潮') || cat.includes('oil') || cn.endsWith('圣油') || en.endsWith(' oil')) {
    return 'oil'
  }
  if (cat.includes('雾魇') || cat.includes('惊悸') || cat.includes('delirium') || cn.includes('雾魇宝珠') || en.includes('delirium orb')) {
    return 'delirium'
  }
  if (cat.includes('命运卡') || cat.includes('divination')) {
    return 'divination'
  }
  if (cat.includes('野兽') || cat.includes('beast')) {
    return 'beast'
  }
  if (cat.includes('邀请') || cat.includes('invitation') || cn.includes('邀请')) {
    return 'invitation'
  }
  if (
    cat.includes('丝线') || cat.includes('星盘') || cat.includes('纹身') || cat.includes('文身') ||
    cat.includes('符文之结') || cat.includes('预兆') || cat.includes('余烬') || cat.includes('赛季') || cat.includes('命能') ||
    cn.includes('丝线') || cn.includes('星盘') || cn.includes('纹身') || cn.includes('文身') ||
    cn.includes('符文嵌板') || cn.includes('预兆') || cn.includes('命能') ||
    en.includes('thread') || en.includes('astrolabe') || en.includes('tattoo') || en.includes('omen') ||
    en.includes('runegraft') || en.includes('allflame') || en.includes('lifeforce') || en.includes('artifact')
  ) {
    return 'seasonal'
  }
  if (
    cat.includes('碎片') || cat.includes('fragment') || cat.includes('裂隙') || cat.includes('军团') ||
    cn.includes('碎片') || cn.includes('裂隙石') || cn.includes('徽印') || cn.includes('圣物厅钥匙') ||
    en.includes('fragment') || en.includes('breachstone') || en.includes('emblem') || en.includes('splinter') || en.includes('reliquary key')
  ) {
    return 'fragment'
  }
  return 'currency'
}
