import {
  isChronicleOfAtzoatlName,
  isIncursionTempleUsageDescription,
  parseIncursionRoomLine,
  parseIncursionRoomSectionHeader
} from '../../../shared/incursionTempleRooms.js'
import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { toSimplifiedChinese } from '../localization/opencc.js'

const HEADER_FIELD_RE = /^(?:物品类别|物品种类|物品種類|物品類別|Item Class|稀\s*有\s*度|Rarity)\s*[:：]/iu

export function parseChronicleMetadata(lines) {
  const headerEnd = lines.indexOf('--------')
  if (headerEnd < 0) return null
  const header = lines.slice(0, headerEnd)
  const isChronicle = header.some((line) => (
    line && !HEADER_FIELD_RE.test(line) && isChronicleOfAtzoatlName(stripItemNameDecorations(line))
  ))
  if (!isChronicle) return null

  const openRooms = []
  const obstructedRooms = []
  const consumedIndexes = new Set()
  let sectionMode = ''
  const simplify = (value) => toSimplifiedChinese(value, { from: 'tw', to: 'cn' })

  for (let index = headerEnd + 1; index < lines.length; index += 1) {
    const text = lines[index]
    if (text === '--------') {
      sectionMode = ''
      continue
    }
    const headerMode = parseIncursionRoomSectionHeader(text)
    if (headerMode) {
      sectionMode = headerMode
      consumedIndexes.add(index)
      continue
    }
    if (isIncursionTempleUsageDescription(text)) {
      consumedIndexes.add(index)
      continue
    }
    if (sectionMode === 'open' || sectionMode === 'obstructed') {
      consumedIndexes.add(index)
      const parsed = parseIncursionRoomLine(text, { simplify })
      const room = parsed?.room || null
      const entry = {
        text,
        rawName: parsed?.rawName || text,
        tier: room ? room.tier : (parsed?.tier ?? 0),
        id: room ? room.id : null,
        en: room ? room.en : '',
        cn: room ? room.cn : '',
        tw: room ? room.tw : '',
        status: sectionMode,
        resolved: Boolean(room)
      }
      if (sectionMode === 'open') openRooms.push(entry)
      else obstructedRooms.push(entry)
    }
  }

  return {
    openRooms,
    obstructedRooms,
    consumedIndexes
  }
}
