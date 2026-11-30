import { serverStorage as localStorage } from './serverStorage.js'
import { createDefaultFaustusConfig, normalizeFaustusConfig, validateFaustusConfig } from './faustusPricing.js'

export const FAUSTUS_CONFIG_STORAGE_KEY = 'faustusMarketRepricingConfig'

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
  return value
}

export function createFaustusConfigRepository(storage = localStorage) {
  return {
    load() {
      try {
        const raw = storage?.getItem?.(FAUSTUS_CONFIG_STORAGE_KEY)
        return raw ? normalizeFaustusConfig(JSON.parse(raw), { sortBands: true }) : createDefaultFaustusConfig()
      } catch {
        return createDefaultFaustusConfig()
      }
    },
    save(value, options = {}) {
      const normalized = normalizeFaustusConfig(value, options)
      storage?.setItem?.(FAUSTUS_CONFIG_STORAGE_KEY, JSON.stringify(normalized))
      return normalized
    }
  }
}

export function createFaustusRunSnapshot(value) {
  const validation = validateFaustusConfig(value)
  if (!validation.valid) {
    throw Object.assign(new Error('浮士德改价配置无效'), { code: 'INVALID_FAUSTUS_CONFIG', errors: validation.errors })
  }
  const { version, chaosPerDivine, autoWithdraw, maxPrice, bands, gridCalibration } = validation.config
  return deepFreeze(JSON.parse(JSON.stringify({
    version,
    chaosPerDivine,
    autoWithdraw,
    maxPrice,
    bands,
    gridCalibration
  })))
}
