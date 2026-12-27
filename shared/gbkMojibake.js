import { GBK_TWO_BYTE_TABLE } from './gbkDecodeTable.js'

const CJK_UNIFIED_CHAR_RE = /[\u4E00-\u9FFF]/
const CJK_AT_LEAST_TWO_RE = /[\u4E00-\u9FFF]{2,}/
const POE_CN_MOJIBAKE_STRUCTURE_RE = /(?:(?:物品类别|稀\s*有\s*度|物品等级|堆叠数量|地图阶级|需求|出售获得通货)\s*[:：]|\{\s*(?:[▲▽★☆✿◆●■※]\s*)?(?:基底属性|基底词缀|前缀属性|前缀词缀|后缀属性|后缀词缀|传奇属性|传奇词缀|怪物属性|怪物词缀|大师级|分裂|隐匿|附魔|腐化|工艺))/
const MIN_GBK_SIGNED_CHAR_MOJIBAKE_COUNT = 6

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
