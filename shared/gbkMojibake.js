import { GBK_TWO_BYTE_TABLE } from './gbkDecodeTable.js'

const CJK_UNIFIED_CHAR_RE = /[\u4E00-\u9FFF]/
const CJK_AT_LEAST_TWO_RE = /[\u4E00-\u9FFF]{2,}/
const POE_CN_MOJIBAKE_STRUCTURE_RE = /(?:(?:物品类别|稀\s*有\s*度|物品等级|堆叠数量|地图阶级|需求|出售获得通货)\s*[:：]|\{\s*(?:[▲▽★☆✿◆●■※]\s*)?(?:基底属性|基底词缀|前缀属性|前缀词缀|后缀属性|后缀词缀|传奇属性|传奇词缀|怪物属性|怪物词缀|大师级|分裂|隐匿|附魔|腐化|工艺))/
const MIN_GBK_SIGNED_CHAR_MOJIBAKE_COUNT = 6
const POE_SEPARATOR_LINE_RE = /^-{6,}$/m
const POE_AFFIX_HEADER_LINE_RE = /^\{\s*([^{}\r\n]{4,})\s*\}$/gm
const NORMAL_POE_HEADER_LINE_RE = /^(?:物品类别|物品種類|物品种类|物品類別|Item\s+Class|稀\s*有\s*度|Rarity|アイテムクラス|レアリティ|아이템\s*종류|희귀도)\s*[:：]/im

/**
 * 纯 ES GBK 解码器：与 WHATWG TextDecoder('gbk') 全量 23,940 个双字节码位及 0x80('€') 完全一致，
 * 且不依赖 Node/Web 全局对象，可在分析规则 VM 沙箱（含 2.9.1 旧客户端云端热更）直接运行。
 * 遇到任何非法或截断字节序列直接返回 null（fail-closed）。
 */
export function decodeGbkBytesStrict(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b1 = bytes[i]
    if (b1 <= 0x7F) {
      out += String.fromCharCode(b1)
      continue
    }
    if (b1 === 0x80) {
      out += '\u20AC'
      continue
    }
    if (b1 < 0x81 || b1 > 0xFE || i + 1 >= bytes.length) {
      return null
    }
    const b2 = bytes[++i]
    if (b2 < 0x40 || b2 === 0x7F || b2 > 0xFE) {
      return null
    }
    const idx = (b1 - 0x81) * 190 + (b2 < 0x7F ? b2 - 0x40 : b2 - 0x41)
    const ch = GBK_TWO_BYTE_TABLE[idx]
    if (!ch || ch === '\uFFFD') return null
    out += ch
  }
  return out
}

/**
 * 确定性恢复国服剪贴板偶发 GBK signed-char -> UTF-16 (0xFF80..0xFFFF) 符号扩展乱码。
 * 仅在同时满足纯 ASCII + 0xFF80..0xFFFF 码位边界、高位扩展字节数 >= 6、无常规汉字、
 * GBK 解码无非法/替换符且命中中文 PoE 物品结构特征时替换，确保对正常中英日韩文零误伤。
 */
export function recoverGbkSignedCharMojibake(text) {
  if (typeof text !== 'string' || text.length < MIN_GBK_SIGNED_CHAR_MOJIBAKE_COUNT) return text
  if (CJK_UNIFIED_CHAR_RE.test(text)) return text
  const bytes = new Uint8Array(text.length)
  let highCount = 0
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.charCodeAt(i)
    if (cp <= 0x7F) {
      bytes[i] = cp
    } else if (cp >= 0xFF80 && cp <= 0xFFFF) {
      bytes[i] = cp & 0xFF
      highCount += 1
    } else {
      return text
    }
  }
  if (highCount < MIN_GBK_SIGNED_CHAR_MOJIBAKE_COUNT) return text
  const decoded = decodeGbkBytesStrict(bytes)
  if (!decoded || decoded.includes('\uFFFD')) return text
  if (!CJK_AT_LEAST_TWO_RE.test(decoded)) return text
  if (!POE_CN_MOJIBAKE_STRUCTURE_RE.test(decoded)) return text
  return decoded
}

function analyzeMojibakeSegment(segment) {
  let qMarkCount = 0
  let currentQRun = 0
  let maxConsecutiveQ = 0
  let qRunCount = 0
  let highMojibakeCount = 0
  let replacementCount = 0
  let validScriptCount = 0

  for (let i = 0; i < segment.length; i += 1) {
    const cp = segment.charCodeAt(i)
    if (cp === 0x003F) {
      qMarkCount += 1
      currentQRun += 1
      if (currentQRun > maxConsecutiveQ) maxConsecutiveQ = currentQRun
      if (currentQRun === 2) qRunCount += 1
      continue
    }
    currentQRun = 0
    if (cp === 0xFFFD) {
      replacementCount += 1
      highMojibakeCount += 1
    } else if (cp >= 0xFF61 && cp <= 0xFFFF) {
      highMojibakeCount += 1
    } else if (
      (cp >= 0x4E00 && cp <= 0x9FFF)
      || (cp >= 0x3400 && cp <= 0x4DBF)
      || (cp >= 0x41 && cp <= 0x5A)
      || (cp >= 0x61 && cp <= 0x7A)
      || (cp >= 0x3040 && cp <= 0x30FF)
      || (cp >= 0xAC00 && cp <= 0xD7AF)
    ) {
      validScriptCount += 1
    }
  }

  return {
    qMarkCount,
    maxConsecutiveQ,
    qRunCount,
    highMojibakeCount,
    replacementCount,
    validScriptCount
  }
}

/**
 * 纯 ES 高置信检测不可逆有损剪贴板编码损毁（例如游戏/系统复制将汉字有损替换为连续 '?' 且夹杂 0xFF61..0xFFFF 或 U+FFFD）。
 * 仅在无法通过 recoverGbkSignedCharMojibake 无损还原、且具备 PoE 分隔线或 `{ ... }` 词缀头结构时触发，
 * 确保对正常简/繁/英/日/韩物品文本以及可无损还原的 0xFF80..0xFFFF 乱码零误伤。
 */
export function isIrreversibleClipboardMojibake(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (trimmed.length < 6) return false
  if (recoverGbkSignedCharMojibake(text) !== text) return false

  const hasSeparator = POE_SEPARATOR_LINE_RE.test(trimmed)
  let hasAffixHeader = false
  POE_AFFIX_HEADER_LINE_RE.lastIndex = 0
  let headerMatch
  while ((headerMatch = POE_AFFIX_HEADER_LINE_RE.exec(trimmed)) !== null) {
    hasAffixHeader = true
    const hdr = analyzeMojibakeSegment(headerMatch[1])
    if (
      (hdr.qMarkCount >= 4 && hdr.maxConsecutiveQ >= 2 && hdr.highMojibakeCount >= 1 && hdr.validScriptCount <= 2)
      || (hdr.qMarkCount >= 6 && hdr.maxConsecutiveQ >= 3 && hdr.validScriptCount === 0)
      || (hdr.replacementCount >= 3 && hdr.validScriptCount === 0)
    ) {
      return true
    }
  }

  if (!hasSeparator && !hasAffixHeader) return false
  if (NORMAL_POE_HEADER_LINE_RE.test(trimmed)) return false

  const body = analyzeMojibakeSegment(trimmed)
  if (
    body.qMarkCount >= 6
    && body.maxConsecutiveQ >= 2
    && body.highMojibakeCount >= 1
    && body.qMarkCount > body.validScriptCount * 2
  ) {
    return true
  }
  if (
    hasSeparator
    && body.qMarkCount >= 8
    && body.qRunCount >= 2
    && body.maxConsecutiveQ >= 2
    && (body.validScriptCount === 0 || body.qMarkCount >= body.validScriptCount * 2)
  ) {
    return true
  }
  if (hasSeparator && body.replacementCount >= 4 && body.validScriptCount === 0) {
    return true
  }
  return false
}
