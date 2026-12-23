import fsp from 'node:fs/promises'
import path from 'node:path'

const CN_CONFIG_FILES = Object.freeze([
  'poe1_production2_tc_Config.ini',
  'tencent_Config.ini'
])

const INTERNATIONAL_CONFIG_FILES = Object.freeze([
  'production_Config.ini'
])

const OFFICIAL_TEXTURE_QUALITY_ENUM_RE = /^(?:high|medium|low|texturequality[a-z0-9_]*)$/i
const PURE_INTEGER_RE = /^[+-]?\d+$/

function decodeIniBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return ''
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    return buffer.slice(2).toString('utf16le')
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
    return buffer.slice(3).toString('utf8')
  }
  return buffer.toString('utf8')
}

/**
 * 从 PoE Config.ini 文本中解析 [DISPLAY] 节的 texture_quality 值。
 */
export function parseDisplayTextureQuality(iniText) {
  const lines = String(iniText || '').split(/\r?\n/)
  let inDisplay = false
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const section = trimmed.slice(1, -1).trim().toLowerCase()
      inDisplay = section === 'display'
      continue
    }
    if (!inDisplay) continue
    const eqIndex = trimmed.indexOf('=')
    if (eqIndex <= 0) continue
    const key = trimmed.slice(0, eqIndex).trim().toLowerCase()
    if (key !== 'texture_quality') continue
    return trimmed.slice(eqIndex + 1).replace(/\s*[#;].*$/, '').trim()
  }
  return ''
}

/**
 * 判定 texture_quality 是否命中泥人纹理模式：
 * 官方枚举 High/Medium/Low/TextureQuality* 及整数 0/1/2 放行；
 * 纯整数 >= 3 或 < 0 时命中 clay_texture_mode。
 */
export function evaluateTextureQualityValue(rawValue, fileName) {
  const val = String(rawValue || '').trim()
  if (!val) return null
  if (OFFICIAL_TEXTURE_QUALITY_ENUM_RE.test(val)) return null
  if (!PURE_INTEGER_RE.test(val)) return null
  const num = Number.parseInt(val, 10)
  if (!Number.isSafeInteger(num)) return null
  if (num >= 0 && num <= 2) return null
  const safeFile = String(fileName || 'Config.ini').replace(/^.*[\\/]/, '').slice(0, 60)
  return {
    kind: 'clay_ini',
    target: `${safeFile} [DISPLAY]`,
    detail: `texture_quality=${val}`
  }
}

/**
 * 纯只读检查 Documents\My Games\Path of Exile 下当前区服对应的 PoE Config.ini。
 * 绝不返回或透出本地绝对路径，仅返回相对文件名、文件指纹及规范化 graphicsMod。
 */
export async function readIniGraphicsConfig({
  serverId = 'cn',
  documentsPath = ''
} = {}) {
  const emptyResult = {
    fileName: '',
    fingerprint: { fileName: '', size: 0, mtimeMs: 0 },
    textureQualityRaw: '',
    clayModeMod: null
  }
  const docs = String(documentsPath || '').trim()
  if (!docs) return emptyResult

  const configDir = path.join(docs, 'My Games', 'Path of Exile')
  const candidates = serverId === 'international' ? INTERNATIONAL_CONFIG_FILES : CN_CONFIG_FILES

  for (const fileName of candidates) {
    const fullPath = path.join(configDir, fileName)
    let stat
    try {
      stat = await fsp.stat(fullPath)
      if (!stat.isFile()) continue
    } catch {
      continue
    }

    const fingerprint = {
      fileName,
      size: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs)
    }

    try {
      // PoE 配置文件通常仅数 KB，限制只读上限 256 KB 防止异常超大文件
      if (stat.size > 256 * 1024) {
        return {
          fileName,
          fingerprint,
          textureQualityRaw: '',
          clayModeMod: null
        }
      }
      const buffer = await fsp.readFile(fullPath)
      const text = decodeIniBuffer(buffer)
      const textureQualityRaw = parseDisplayTextureQuality(text)
      const clayModeMod = evaluateTextureQualityValue(textureQualityRaw, fileName)
      return {
        fileName,
        fingerprint,
        textureQualityRaw,
        clayModeMod
      }
    } catch {
      return {
        fileName,
        fingerprint,
        textureQualityRaw: '',
        clayModeMod: null
      }
    }
  }

  return emptyResult
}
