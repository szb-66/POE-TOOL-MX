import { createRequire } from 'node:module'

const requireModule = createRequire(import.meta.url)
const CJK_PATTERN = /[\u3400-\u9fff]/u
const identityConverter = (value) => String(value ?? '')

function defaultLoader() {
  return requireModule('opencc-js')
}

export function createOpenccService({ loader = defaultLoader, logger = console } = {}) {
  const converters = new Map()
  const loggedFailures = new Set()
  let openccModule = null
  let moduleLoadFailed = false

  function warnOnce(key, message, error) {
    if (loggedFailures.has(key)) return
    loggedFailures.add(key)
    logger?.warn?.(message, { reason: error?.message || String(error || 'unknown') })
  }

  function resolveModule() {
    if (openccModule) return openccModule
    if (moduleLoadFailed) return null
    try {
      const loaded = loader()
      if (typeof loaded?.Converter !== 'function') {
        throw new Error('opencc-js 缺少 Converter 接口')
      }
      openccModule = loaded
      return openccModule
    } catch (error) {
      moduleLoadFailed = true
      warnOnce('load', '[opencc] 繁转简依赖加载失败，已降级为保留原文', error)
      return null
    }
  }

  function getConverter({ from = 'tw', to = 'cn' } = {}) {
    const key = `${from}->${to}`
    if (converters.has(key)) return converters.get(key)
    const mod = resolveModule()
    if (!mod) return identityConverter
    try {
      const rawConverter = mod.Converter({ from, to })
      if (typeof rawConverter !== 'function') {
        throw new Error(`Converter(${from}->${to}) 返回值无效`)
      }
      const safeConverter = (value) => {
        const text = String(value ?? '')
        if (!text || !CJK_PATTERN.test(text)) return text
        try {
          return rawConverter(text)
        } catch (error) {
          warnOnce(`convert:${key}`, `[opencc] 繁转简转换失败(${key})，已降级为保留原文`, error)
          return text
        }
      }
      converters.set(key, safeConverter)
      return safeConverter
    } catch (error) {
      warnOnce(`init:${key}`, `[opencc] 初始化转换器失败(${key})，已降级为保留原文`, error)
      converters.set(key, identityConverter)
      return identityConverter
    }
  }

  function toSimplifiedChinese(value, { from = 'tw', to = 'cn' } = {}) {
    const text = String(value ?? '')
    if (!text || !CJK_PATTERN.test(text)) return text
    return getConverter({ from, to })(text)
  }

  return {
    getConverter,
    toSimplifiedChinese
  }
}

const defaultOpenccService = createOpenccService()

export function getSimplifiedConverter(options = {}) {
  return defaultOpenccService.getConverter(options)
}

export function toSimplifiedChinese(value, options = {}) {
  return defaultOpenccService.toSimplifiedChinese(value, options)
}
