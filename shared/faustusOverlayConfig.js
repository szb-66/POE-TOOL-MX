/**
 * Purpose: 浮士德批量改价游戏内悬浮按钮配置归一化、自定义模板检查与前置就绪校验纯函数。
 */
import { serverStorage as localStorage } from './serverStorage.js'
import { formatFaustusValidationError, validateFaustusConfig } from './faustusPricing.js'

export const FAUSTUS_OVERLAY_STORAGE_KEY = 'faustusOverlaySettings'
export const FAUSTUS_OVERLAY_DETECTION_MODES = Object.freeze(['default', 'custom'])

function finiteNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

export function createDefaultFaustusOverlaySettings() {
  return {
    enabled: false,
    detectionMode: 'default'
  }
}

export function normalizeFaustusOverlaySettings(raw = {}) {
  const detectionMode = raw?.detectionMode === 'custom' ? 'custom' : 'default'
  return {
    enabled: Boolean(raw?.enabled),
    detectionMode
  }
}

export function createFaustusOverlaySettingsRepository(storage = localStorage) {
  return {
    load() {
      try {
        const raw = storage?.getItem?.(FAUSTUS_OVERLAY_STORAGE_KEY)
        return raw ? normalizeFaustusOverlaySettings(JSON.parse(raw)) : createDefaultFaustusOverlaySettings()
      } catch {
        return createDefaultFaustusOverlaySettings()
      }
    },
    save(value) {
      const normalized = normalizeFaustusOverlaySettings(value)
      storage?.setItem?.(FAUSTUS_OVERLAY_STORAGE_KEY, JSON.stringify(normalized))
      return normalized
    }
  }
}

export function hasCustomFaustusMerchantTemplate(templates = {}) {
  const title = String(templates?.faustusMerchantTitle || '').trim()
  const region = templates?.faustusMerchantRegion || {}
  const left = finiteNumber(region.left)
  const top = finiteNumber(region.top)
  const right = finiteNumber(region.right)
  const bottom = finiteNumber(region.bottom)
  return Boolean(title) && Number.isFinite(left) && Number.isFinite(top) &&
    Number.isFinite(right) && Number.isFinite(bottom) && right > left && bottom > top
}

/**
 * 校验浮士德悬浮按钮的界面检测前置配置：
 * - 默认模式使用内置跨语言商人面板顶栏双图标，零额外校准即就绪；
 * - 自定义模式要求已框选商人面板识别模板。
 */
export function validateFaustusOverlayDetection({ overlaySettings = {}, templates = {} } = {}) {
  const normalized = normalizeFaustusOverlaySettings(overlaySettings)
  if (normalized.detectionMode === 'custom' && !hasCustomFaustusMerchantTemplate(templates)) {
    return {
      ready: false,
      reason: '自定义识别模式尚未框选商人面板识别区域，请先框选或切回默认推荐识别区域',
      failureCode: 'CONFIGURATION_MISSING',
      configurationIssueId: 'template.faustus-merchant-title'
    }
  }
  return { ready: true, reason: '', failureCode: '', configurationIssueId: '' }
}

/**
 * 校验点击游戏内浮窗按钮启动改价的前置配置（价格策略 + 12×12 市集网格校准）。
 */
export function validateFaustusOverlayRunReadiness(config = null) {
  if (!config || typeof config !== 'object') {
    return {
      ready: false,
      reason: '请先在浮士德改价页完成价格规则与市集网格校准',
      failureCode: 'CONFIGURATION_MISSING',
      configurationIssueId: 'faustus.grid'
    }
  }
  const validation = validateFaustusConfig(config)
  if (!validation.valid) {
    const first = validation.errors[0]
    return {
      ready: false,
      reason: first ? formatFaustusValidationError(first, config) : '请先在浮士德改价页修正价格配置',
      failureCode: 'INVALID_FAUSTUS_CONFIG',
      configurationIssueId: 'faustus.pricing'
    }
  }
  const grid = validation.config.gridCalibration
  if (!grid || !String(grid.displayId || '') || !Number.isFinite(Number(grid.scaleFactor)) || Number(grid.scaleFactor) <= 0) {
    return {
      ready: false,
      reason: '请先在浮士德改价页框选 12×12 市集网格区域',
      failureCode: 'CONFIGURATION_MISSING',
      configurationIssueId: 'faustus.grid'
    }
  }
  return { ready: true, reason: '', failureCode: '', configurationIssueId: '' }
}
