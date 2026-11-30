import { createAwakenedTradeRequest } from '../awakenedTrade.js'
import {
  PRICE_CHECK_STATE_FILTERS,
  resolvePriceCheckCategory,
  sanitizePriceCheckStateFilters
} from '../../../../shared/priceCheckMetadata.js'
import {
  IDENTITY_DISCRIMINATORS,
  NON_UNIQUE_RARITIES,
  PROPERTY_IDS,
  defaultDiscriminatorForIdentity,
  safeText
} from './constants.js'

export function buildOfficialTradeQuery(model, options = {}) {
  if (!model?.item || !model?.identity) throw new Error('查价模型无效')
  if (model.identityPrecision?.requiresConsent && !model.identityPrecision.allowNameOnly) throw new Error(model.identityPrecision.message)
  if (model.identityResolution?.required) throw new Error(model.identityResolution.message || '请先选择未鉴定传奇名称')
  const category = safeText(model.item.category)
  const officialCategory = resolvePriceCheckCategory(category)
  const nameEnabled = model.identity.nameEnabled !== false
  if (!nameEnabled && !officialCategory) throw new Error('物品大类无法识别，不能取消具体名称')
  const stateFilters = sanitizePriceCheckStateFilters(model.stateFilters, model.facts)
  const filters = {
    trade: {
      offline: options.status === 'any',
      merchantOnly: options.status === 'instant',
      currency: options.currency && options.currency !== 'any' ? safeText(options.currency, 24) : undefined,
      listed: options.listed && options.listed !== 'any' ? safeText(options.listed, 24) : undefined,
      collapse: options.collapseListings === true
    },
    name: (nameEnabled || model.identityPrecision?.allowNameOnly) && model.identity.name ? safeText(model.identity.name) : undefined,
    baseType: !model.identityPrecision?.allowNameOnly && nameEnabled && model.identity.type ? safeText(model.identity.type) : undefined,
    discriminator: IDENTITY_DISCRIMINATORS.has(model.identity.discriminator)
      ? model.identity.discriminator
      : defaultDiscriminatorForIdentity(officialCategory, model.identity.type),
    category: officialCategory?.category,
    rarity: model.item.rarity === '传奇' && IDENTITY_DISCRIMINATORS.has(officialCategory?.category)
      ? 'unique'
      : (NON_UNIQUE_RARITIES.has(model.item.rarity) ? 'nonunique' : undefined),
    stateFilters: Object.fromEntries(PRICE_CHECK_STATE_FILTERS.map(({ key, officialKey }) => [officialKey, stateFilters[key]]))
  }
  for (const property of model.properties || []) {
    if (!property.enabled || !PROPERTY_IDS.has(property.id)) continue
    const [group, field] = property.id.split('.')
    filters[group] ||= {}
    if (property.id === 'misc.memoryLevel') {
      const min = Number(property.min)
      const max = Number(property.max)
      const safeMin = Number.isFinite(min) && min >= 0 ? min : undefined
      const safeMax = Number.isFinite(max) && max >= 0 && (safeMin === undefined || max >= safeMin) ? max : undefined
      filters[group][field] = { min: safeMin, max: safeMax }
      continue
    }
    filters[group][field] = property.id === 'map.shape'
      ? { option: safeText(property.value, 8) }
      : {
          min: Number.isFinite(Number(property.min)) ? Number(property.min) : undefined,
          max: Number.isFinite(Number(property.max)) ? Number(property.max) : undefined
        }
  }
  return createAwakenedTradeRequest(filters, model.stats || [], model.mercenarySkillGroups || [])
}
