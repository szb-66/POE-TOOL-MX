/**
 * Purpose: 根据制作预设生成启动时需要一次性验证的完整通货清单。
 * Inputs: 物品制作 preset 或地图 mapConfig。
 * Outputs: 有序、去重的通货 ID 数组。
 * Edge cases: 起始稀有度预处理和未鉴定地图等条件分支也必须纳入。
 */
import { eldritchCurrencyType } from './eldritchConfig.js'
import { requireServerId } from './serverMode.js'

const INTERNATIONAL_CURRENCY_NAMES = Object.freeze({
  alteration: 'Orb of Alteration', augmentation: 'Orb of Augmentation', regal: 'Regal Orb',
  chaos: 'Chaos Orb', exalted: 'Exalted Orb', alchemy: 'Orb of Alchemy',
  scouring: 'Orb of Scouring', transmutation: 'Orb of Transmutation', jewellers: "Jeweller's Orb",
  fusing: 'Orb of Fusing', chromic: 'Chromatic Orb', vaal: 'Vaal Orb', wisdom: 'Scroll of Wisdom',
  'lesser-eldritch-ember': 'Lesser Eldritch Ember', 'greater-eldritch-ember': 'Greater Eldritch Ember',
  'grand-eldritch-ember': 'Grand Eldritch Ember', 'exceptional-eldritch-ember': 'Exceptional Eldritch Ember',
  'lesser-eldritch-ichor': 'Lesser Eldritch Ichor', 'greater-eldritch-ichor': 'Greater Eldritch Ichor',
  'grand-eldritch-ichor': 'Grand Eldritch Ichor', 'exceptional-eldritch-ichor': 'Exceptional Eldritch Ichor'
})

export function currencyExpectedNames(serverId = 'cn') {
  return requireServerId(serverId) === 'international' ? { ...INTERNATIONAL_CURRENCY_NAMES } : {}
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
}

export function buildCraftingCurrencyPreflight(preset = {}) {
  const affix = preset.moduleTwo || {}
  const eldritch = preset.moduleEldritch || {}
  const currencies = eldritch.enabled ? [] : ['wisdom']

  if (eldritch.enabled) currencies.push(eldritchCurrencyType(eldritch))

  if (affix.enabled) {
    const mode = affix.mode || 'alteration'
    if (mode === 'alteration') {
      currencies.push('transmutation', 'scouring', 'alteration')
      if (affix.enableAugmentation) currencies.push('augmentation')
      if (affix.enableRegal || affix.enableAlterationExalted) currencies.push('regal')
      if (affix.enableAlterationExalted) currencies.push('exalted')
    } else if (mode === 'chaos') {
      currencies.push('alchemy', 'scouring', 'chaos')
      if (affix.enableExalted) currencies.push('exalted')
    } else if (mode === 'alchemy') {
      currencies.push('scouring', 'alchemy')
      if (affix.enableAlchemyExalted) currencies.push('exalted')
    }
  }

  const sockets = preset.moduleThree || {}
  if (sockets.enabled) {
    if (sockets.socket?.enabled && Number(sockets.socket.count) > 0) currencies.push('jewellers')
    if (sockets.link?.enabled && Number(sockets.link.count) > 0) currencies.push('fusing')
    const color = sockets.color || {}
    if (
      color.enabled &&
      [color.red, color.green, color.blue].some(value => Number(value) > 0)
    ) {
      currencies.push('chromic')
    }
  }

  return unique(currencies)
}

export function buildMapCurrencyPreflight(mapConfig = {}) {
  const currencies = ['wisdom']
  const method = mapConfig.method || 'alchemy'

  if (method === 'alchemy') {
    currencies.push('scouring', 'alchemy')
  } else if (method === 'chaos') {
    currencies.push('scouring', 'alchemy', 'chaos')
  }

  if (mapConfig.exalted?.enabled) currencies.push('exalted')
  if (mapConfig.vaal?.enabled) currencies.push('vaal')
  return unique(currencies)
}
