import fs from 'node:fs'
import path from 'node:path'

const MAX_CONFIG_BYTES = 256 * 1024
const LANGUAGE_LINE_RE = /^[ \t]*language[ \t]*=[ \t]*([^\r\n]*)/gim

function decodeIniBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return ''
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    return buffer.subarray(2).toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
    const swapped = Buffer.allocUnsafe(buffer.length - 2)
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1]
      swapped[i - 1] = buffer[i]
    }
    return swapped.toString('utf16le')
  }
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    return buffer.subarray(3).toString('utf8')
  }
  return buffer.toString('utf8')
}

function isOrdinaryPath(targetPath) {
  try {
    for (let current = path.resolve(targetPath); ; current = path.dirname(current)) {
      if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) return false
      if (path.dirname(current) === current) break
    }
    return true
  } catch {
    return false
  }
}

export function normalizeConfigLanguageValue(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return 'missing'
  const lower = trimmed.toLowerCase()
  if (lower === 'en') return 'en'
  if (lower === 'fr') return 'fr'
  if (lower === 'zh-tw') return 'zh-TW'
  if (lower === 'zh-cn') return 'zh-CN'
  return trimmed
}

export function parseConfigLanguageText(text) {
  const content = String(text || '')
  const matches = [...content.matchAll(LANGUAGE_LINE_RE)]
  if (matches.length > 1) return 'duplicate'
  if (matches.length === 0) return 'missing'
  return normalizeConfigLanguageValue(matches[0][1])
}

/**
 * 纯只读读取 production_Config.ini 当前 language= 值。
 * 未传入 configPath 时返回 null（避免隔离测试误读本机真实文档目录）。
 */
export function readConfigLanguage(configPath) {
  const trimmed = typeof configPath === 'string' ? configPath.trim() : ''
  if (!trimmed) return null
  try {
    const full = path.resolve(trimmed)
    if (!fs.existsSync(full)) return 'missing'
    if (!isOrdinaryPath(full)) return 'missing'
    const stat = fs.statSync(full)
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return 'missing'
    const buffer = fs.readFileSync(full)
    return parseConfigLanguageText(decodeIniBuffer(buffer))
  } catch {
    return 'missing'
  }
}
