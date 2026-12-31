import { classifyArea } from '../../../shared/mapTrackerAreaCatalog.js'
import { parseAtlasPassivesLine } from '../../../shared/atlasPassivesParser.js'

function logTime(line) {
  const match = String(line).match(/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})/)
  return match ? match[1] : null
}

export function mapTierFromAreaLevel(level) {
  const value = Number(level) - 67
  return Number.isInteger(value) && value >= 1 && value <= 17 ? value : null
}

export function parseClientLogLine(line) {
  const text = String(line || '')
  const timestamp = logTime(text)
  // 严格锚定引擎系统冒号行识别 /atlaspassives（置于冒号聊天过滤前，严防玩家聊天伪造）
  const atlasLine = parseAtlasPassivesLine(text)
  if (atlasLine) {
    return {
      type: 'atlas-passives-line',
      logTime: atlasLine.logTime || timestamp,
      atlasLine
    }
  }
  // Anchor to the system message body: player chat may quote these exact words.
  const system = text.match(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2} .*?\[(?:INFO|DEBUG) Client(?: \d+)?\]\s+(.*)$/)?.[1]
  if (system?.startsWith('Abnormal disconnect:') || /^Disconnected from server\b/.test(system || '')) {
    return { type: 'game-state', logTime: timestamp, state: 'disconnected', reason: 'disconnect' }
  }
  // 主动退回登录或选角界面（严格锚定引擎系统行首，严禁匹配正常切图的 Got Instance Details from login server 等行）
  if (
    /^(?:Connecting to login server|Async connecting to)\b/.test(system || '') ||
    /^\[SCENE\] Set Source \[(?:Login|SelectCharacter|CharacterSelect)\]$/.test(system || '') ||
    /^(?:PreGameState|LoginState|SelectCharacterState)(?:\b|:)/.test(system || '')
  ) {
    return { type: 'game-state', logTime: timestamp, state: 'disconnected', reason: 'logout' }
  }
  if (system?.startsWith('Connecting to instance server at ')) return { type: 'game-state', logTime: timestamp, state: 'loading', reason: 'area-loading' }
  if (/^\[LOADING SCREEN\] \([^\r\n]+\) Duration = \d+(?:\.\d+)? seconds$/.test(system || '')) return { type: 'game-state', logTime: timestamp, state: 'in-game', reason: 'area-ready' }
  if (/^:\s*(?:你已进入[：:]|你已進入[：:]|You have entered\b)/.test(system || '')) return { type: 'game-state', logTime: timestamp, state: 'in-game', reason: 'area-ready' }
  if (!system) return null
  const area = system.match(/^Generating level\s+(\d+)\s+area\s+"([^"]+)"(?:\s+with seed\s+(\d+))?/i)
  if (area) {
    const areaLevel = Number(area[1])
    return {
      type: 'area-entered', logTime: timestamp, areaId: area[2], loading: true,
      seed: area[3] || null, areaLevel, mapTier: classifyArea(area[2]).type === 'map' ? mapTierFromAreaLevel(areaLevel) : null
    }
  }
  const hasSystemColon = /^:\s*/.test(system)
  const message = system.replace(/^:\s*/, '')
  // Chat uses a channel prefix or speaker delimiter; never search inside it.
  if (/^[#%@&$]|[:：]/.test(message)) return null
  if (hasSystemColon) {
    const awardMatch =
      message.match(/^你(?:收到|已?[获獲]得了?)\s*(\d+)\s*[点點](?:[异異]界|[舆輿][图圖])天[赋賦][点點][.!。]?$/) ||
      message.match(/^You have (?:been awarded|received)\s+(an?|\d+)\s+Atlas(?:\s+Passive)?\s+Skill\s+points?[.!]?$/i)
    if (awardMatch) {
      const rawPoints = String(awardMatch[1] || '').trim().toLowerCase()
      const points = rawPoints === 'a' || rawPoints === 'an' ? 1 : Number(rawPoints)
      if (Number.isInteger(points) && points > 0) {
        return { type: 'atlas-passives-awarded', logTime: timestamp, points }
      }
    }
  }
  const level = message.match(/^(?:\S+ has leveled up to level|\S+\s*(?:升至|升到了?等级|角色等级(?:提升)?至))\s*(\d+)[.!。]?$/i)
  if (level) return { type: 'character-level', logTime: timestamp, level: Number(level[1]) }
  if (/^(?:\S+ has been slain|You have died|你已死亡|\S+被击败了)[.!。]?$/i.test(message)) return { type: 'player-death', logTime: timestamp }
  return null
}
