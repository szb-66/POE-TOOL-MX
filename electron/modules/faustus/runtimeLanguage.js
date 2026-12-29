import { createHash } from 'node:crypto'
import { getServer } from '../../../shared/serverMode.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import {
  DEFAULT_FAUSTUS_CURRENCY_ALIASES,
  sanitizePythonRulesSnapshot
} from '../../../shared/currencyIdentityRules.js'

const ANCHORS = Object.freeze({
  merchant: ['AsyncTradeStashPanelTitle', 'Merchant'],
  shop: ['AsyncTradeStashTabName', 'Shop'],
  priceTitle: ['AsyncTradeStashPanelPriceItemConfirmationTitle', 'Set Item Price'],
  submit: ['AsyncTradeStashPanelPriceItemConfirmationActionButton', 'List Item']
})
const CN_ANCHORS = Object.freeze({ merchant: ['商人'], shop: ['商店'], priceTitle: ['设置物品价格'], submit: ['上架物品'] })
const CURRENCIES = Object.freeze({ chaos: ['Metadata/Items/Currency/CurrencyRerollRare', 'Chaos Orb'], divine: ['Metadata/Items/Currency/CurrencyModValues', 'Divine Orb'] })
const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase()

function verified(entry) {
  return entry?.kind === 'dat' && typeof entry.en === 'string' && (!entry.sourceHash || entry.sourceHash === createHash('sha256').update(entry.en).digest('hex'))
}

function mergeHotUpdatedFaustusAliases(baseCurrencies, serverId, faustusCurrencyAliases = {}) {
  const result = {}
  for (const [code, names] of Object.entries(baseCurrencies)) {
    const incoming = Array.isArray(faustusCurrencyAliases?.[code]) ? faustusCurrencyAliases[code] : []
    const extras = serverId === 'cn'
      ? incoming
      : incoming.filter((alias) => !(DEFAULT_FAUSTUS_CURRENCY_ALIASES[code] || []).includes(alias))
    result[code] = [...new Set([...names, ...extras].filter(Boolean))]
  }
  return result
}

// The caller supplies only the currently installed, verified resource revision.
export function createFaustusRuntimeLanguage({ server = getServer(), entries = [], revision = '', footprints, pythonRules = null } = {}) {
  const selected = getServer(server.id)
  const safePythonRules = sanitizePythonRulesSnapshot(pythonRules)
  if (selected.id === 'cn') {
    const currencies = mergeHotUpdatedFaustusAliases(
      { chaos: ['混沌石'], divine: ['神圣石'] },
      'cn',
      safePythonRules.faustusCurrencyAliases
    )
    return {
      serverId: 'cn',
      localizationRevision: '',
      anchors: CN_ANCHORS,
      currencies,
      itemBaseAliases: {},
      decorationRules: safePythonRules.decoration
    }
  }
  const active = revision ? entries.filter(verified) : []
  const simplifyCache = new Map()
  const fastSimplify = (value) => {
    if (!value || !/[\u3400-\u9fff]/u.test(value)) return ''
    let cached = simplifyCache.get(value)
    if (cached === undefined) {
      cached = toSimplifiedChinese(value, { from: 'tw', to: 'cn' })
      simplifyCache.set(value, cached)
    }
    return cached
  }
  const aliases = (table, id, field, english) => {
    const records = active.filter(entry => entry.table.toLowerCase() === table && entry.id === id && entry.field === field && entry.en === english)
    return [...new Set([english, ...records.flatMap(entry => {
      const simplifiedClient = entry.client && entry.client !== entry.cn ? fastSimplify(entry.client) : ''
      const simplifiedTw = entry.tw && entry.tw !== entry.cn ? fastSimplify(entry.tw) : ''
      return [entry.client, simplifiedClient, entry.cn, entry.tw, simplifiedTw]
    }).filter(Boolean)])]
  }
  const anchors = Object.fromEntries(Object.entries(ANCHORS).map(([key, [id, en]]) => [key, aliases('clientstrings2', id, 'Text', en)]))
  const rawCurrencies = Object.fromEntries(Object.entries(CURRENCIES).map(([key, [id, en]]) => [key, aliases('baseitemtypes', id, 'Name', en)]))
  const currencies = mergeHotUpdatedFaustusAliases(rawCurrencies, selected.id, safePythonRules.faustusCurrencyAliases)
  const currencyOwners = new Map()
  for (const [code, names] of Object.entries(currencies)) for (const name of names) {
    const key = normalize(name)
    if (currencyOwners.has(key) && currencyOwners.get(key) !== code) throw new Error('当前汉化通货名称存在歧义，无法开始浮士德改价')
    currencyOwners.set(key, code)
  }
  const candidates = new Map()
  const register = (alias, english) => {
    if (!alias) return
    const key = normalize(alias)
    if (!candidates.has(key)) candidates.set(key, { alias, values: new Set() })
    candidates.get(key).values.add(String(english).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase())
  }
  // Include known English bases for single-line magic names without inferring dimensions.
  for (const key of Object.keys(footprints?.items || {})) {
    const name = key.split('\u001f')[1]
    if (name) register(name, name)
  }
  for (const entry of active) if (entry.table.toLowerCase() === 'baseitemtypes' && entry.field === 'Name') {
    const simplifiedClient = entry.client && entry.client !== entry.cn ? fastSimplify(entry.client) : ''
    const simplifiedTw = entry.tw && entry.tw !== entry.cn ? fastSimplify(entry.tw) : ''
    for (const alias of new Set([entry.en, entry.client, simplifiedClient, entry.cn, entry.tw, simplifiedTw].filter(Boolean))) register(alias, entry.en)
  }
  const itemBaseAliases = Object.fromEntries([...candidates.values()].map(({ alias, values }) => [alias, values.size === 1 ? [...values][0] : null]))
  return {
    serverId: selected.id,
    localizationRevision: revision,
    anchors,
    currencies,
    itemBaseAliases,
    decorationRules: safePythonRules.decoration
  }
}
