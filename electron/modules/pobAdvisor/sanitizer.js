import { gzipSync } from 'node:zlib'
import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { PobAdvisorError } from './runtime.js'

export const MAX_ONLINE_XML_BYTES = 512 * 1024
export const MAX_ONLINE_COMBINED_XML_BYTES = 1024 * 1024
export const MAX_ONLINE_RAW_ITEM_BYTES = 8 * 1024
export const DEFAULT_XML_GZIP_THRESHOLD_BYTES = 32 * 1024

const IDENTIFYING_XML_ATTRIBUTES = [
  'accountName',
  'characterName',
  'character',
  'forumId',
  'accountHash',
  'characterHash',
  'lastAccountHash',
  'lastCharacterHash',
  'lastRealm',
  'exportParty',
  'filePath',
  'localBuildPath',
  'pobDir',
  'path',
  'source',
  'sourceLabel',
  'profileKey',
  'importLink',
  'exportLink',
  'url',
  'cookie',
  'cookies',
  'poesessid',
  'token',
  'accessToken',
  'sessionId',
  'apiKey'
]

const IDENTIFYING_ATTR_RE = new RegExp(
  `\\s+(?:${IDENTIFYING_XML_ATTRIBUTES.join('|')})=(?:"[^"]*"|'[^']*')`,
  'gi'
)

const FORBIDDEN_PAYLOAD_KEYS = new Set([
  'poesessid',
  'cookie',
  'cookies',
  'accesstoken',
  'apikey',
  'authorization',
  'forumid',
  'accountname',
  'charactername',
  'pobdir',
  'localbuildpath',
  'userdata',
  'userdatapath',
  'sourcelabel',
  'profilekey',
  'whisper',
  'hideouttoken',
  'hideout_token',
  'seller',
  'selleraccount',
  'aiconfig'
])

function stripDisallowedControlChars(text) {
  return String(text || '').replace(/\0/g, '').replace(/\uFFFD/g, '')
}

function stripAttributesOnTag(xml, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>`, 'gi')
  return xml.replace(re, tag => tag.replace(IDENTIFYING_ATTR_RE, ''))
}

/**
 * Remove identifying information, local paths, notes, import metadata, XML comments,
 * DTD/entities, and GGG Unique IDs from a PoB XML before transmitting to online PoB service.
 */
export function deidentifyBuildXml(xml, { maxBytes = MAX_ONLINE_XML_BYTES } = {}) {
  let clean = stripDisallowedControlChars(xml).trim()
  if (!clean || !/<PathOfBuilding[\s>]/i.test(clean)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '构筑 XML 格式无效，无法提交在线计算')
  }
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(clean)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '构筑 XML 包含不受支持的 DTD/实体声明，已拦截')
  }

  // Strip XML comments (may include local paths or user notes)
  clean = clean.replace(/<!--[\s\S]*?-->/g, '')
  // Strip <Notes>...</Notes> and <Import ...>...</Import> sections completely
  clean = clean.replace(/<Notes\b[^>]*>[\s\S]*?<\/Notes>|<Notes\b[^>]*\/>/gi, '')
  clean = clean.replace(/<Import\b[^>]*>[\s\S]*?<\/Import>|<Import\b[^>]*\/>/gi, '')
  // Strip identifying attributes on root & Build/Config/Tree/Party/ItemSet tags
  clean = stripAttributesOnTag(clean, 'PathOfBuilding')
  clean = stripAttributesOnTag(clean, 'Build')
  clean = stripAttributesOnTag(clean, 'Config')
  clean = stripAttributesOnTag(clean, 'Tree')
  clean = stripAttributesOnTag(clean, 'Spec')
  clean = stripAttributesOnTag(clean, 'Party')
  clean = stripAttributesOnTag(clean, 'ItemSet')
  // Strip Unique ID lines inside Item text
  clean = clean.replace(/^[ \t]*Unique ID:[^\r\n]*\r?\n?/gim, '')

  const byteLen = Buffer.byteLength(clean, 'utf8')
  if (byteLen > maxBytes) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.ONLINE_PAYLOAD_TOO_LARGE,
      `去标识后的构筑 XML 体积超过上限（${Math.round(byteLen / 1024)} KiB > ${Math.round(maxBytes / 1024)} KiB），请精简多余备选装备或技能组`
    )
  }
  return clean
}

export function sanitizeRawItemText(rawText, { maxBytes = MAX_ONLINE_RAW_ITEM_BYTES } = {}) {
  const clean = stripDisallowedControlChars(rawText)
    .replace(/^[ \t]*Unique ID:[^\r\n]*\r?\n?/gim, '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (!clean) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '候选装备文本为空，无法试算')
  }
  const byteLen = Buffer.byteLength(clean, 'utf8')
  if (byteLen > maxBytes) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.ONLINE_PAYLOAD_TOO_LARGE,
      `单件候选装备文本超过上限（${byteLen} B > ${maxBytes} B）`
    )
  }
  return clean
}

export function sanitizeConfigOverrides(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const out = {}
  let count = 0
  for (const [k, v] of Object.entries(input)) {
    const key = String(k || '').trim()
    if (!key || FORBIDDEN_PAYLOAD_KEYS.has(key.toLowerCase())) continue
    if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') {
      out[key] = typeof v === 'string' ? stripDisallowedControlChars(v).slice(0, 200) : v
      count++
      if (count >= 120) break
    }
  }
  return out
}

function sanitizeSkillOverrides(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const groupIndex = Math.floor(Number(item.groupIndex))
    const gemIndex = Math.floor(Number(item.gemIndex))
    if (!Number.isFinite(groupIndex) || groupIndex < 1 || !Number.isFinite(gemIndex) || gemIndex < 1) continue
    out.push({
      groupIndex,
      gemIndex,
      ...(item.gemName ? { gemName: stripDisallowedControlChars(item.gemName).slice(0, 120) } : {}),
      ...(item.slot ? { slot: stripDisallowedControlChars(item.slot).slice(0, 64) } : {}),
      enabled: Boolean(item.enabled),
      enableGlobal1: Boolean(item.enableGlobal1),
      enableGlobal2: Boolean(item.enableGlobal2)
    })
    if (out.length >= 100) break
  }
  return out
}

function sanitizeFullDpsIndices(list) {
  if (!Array.isArray(list)) return null
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const n = Math.floor(Number(raw))
    if (Number.isFinite(n) && n >= 1 && !seen.has(n)) {
      seen.add(n)
      out.push(n)
    }
  }
  out.sort((a, b) => a - b)
  return out
}

function sanitizeMinionConfig(minionConfig) {
  if (!minionConfig || typeof minionConfig !== 'object') return null
  const spectres = Array.isArray(minionConfig.spectres)
    ? [...new Set(minionConfig.spectres.map(s => stripDisallowedControlChars(s).trim()).filter(Boolean))].slice(0, 8)
    : []
  const ag = minionConfig.animateGuardian && typeof minionConfig.animateGuardian === 'object'
    ? minionConfig.animateGuardian
    : null
  const rawItems = {}
  if (ag?.rawItems && typeof ag.rawItems === 'object') {
    for (const [slotName, raw] of Object.entries(ag.rawItems)) {
      const slot = String(slotName || '').trim()
      if (!slot || typeof raw !== 'string' || !raw.trim()) continue
      rawItems[slot] = sanitizeRawItemText(raw)
    }
  }
  const allyModLines = Array.isArray(ag?.allyModLines)
    ? ag.allyModLines.map(l => stripDisallowedControlChars(l).trim()).filter(Boolean).slice(0, 40)
    : []
  const curseSkills = Array.isArray(ag?.curseSkills)
    ? ag.curseSkills.map(l => stripDisallowedControlChars(l).trim()).filter(Boolean).slice(0, 10)
    : []
  const configInputs = sanitizeConfigOverrides(ag?.configInputs)
  const agEnabled = Boolean(ag?.enabled) && Object.keys(rawItems).length > 0
  if (!spectres.length && !agEnabled) return null
  return {
    spectres,
    animateGuardian: {
      enabled: agEnabled,
      rawItems,
      allyModLines,
      curseSkills,
      configInputs
    }
  }
}

function sanitizeShortSafeString(value, { maxBytes = 64 } = {}) {
  const clean = stripDisallowedControlChars(value).trim()
  if (!clean) return ''
  if (Buffer.byteLength(clean, 'utf8') <= maxBytes) return clean
  let out = clean
  while (out.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    out = out.slice(0, -1)
  }
  return out.trim()
}

function sanitizeCleanStringArray(raw, { maxItems = 32, maxItemBytes = 128 } = {}) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = sanitizeShortSafeString(item, { maxBytes: maxItemBytes })
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

export function sanitizeMercenaryConfigForOnline(
  mercenaryConfig,
  {
    maxXmlBytes = MAX_ONLINE_XML_BYTES,
    maxCombinedXmlBytes = MAX_ONLINE_COMBINED_XML_BYTES,
    mainXmlBytes = 0,
    compressThresholdBytes = DEFAULT_XML_GZIP_THRESHOLD_BYTES
  } = {}
) {
  if (!mercenaryConfig || typeof mercenaryConfig !== 'object' || Array.isArray(mercenaryConfig)) return null
  if (mercenaryConfig.enabled !== true) return null

  const role = String(mercenaryConfig.role || '').trim()
  if (role !== 'support' && role !== 'carry') {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '在线佣兵配置 role 无效（仅支持 support 或 carry）')
  }

  const archetypeId = sanitizeShortSafeString(mercenaryConfig.archetypeId, { maxBytes: 64 })
  const rawLevel = Math.floor(Number(mercenaryConfig.level))
  const level = Number.isFinite(rawLevel) ? Math.min(100, Math.max(1, rawLevel)) : 83

  if (role === 'support') {
    const rawSup = mercenaryConfig.support && typeof mercenaryConfig.support === 'object' && !Array.isArray(mercenaryConfig.support)
      ? mercenaryConfig.support
      : null
    if (!rawSup || rawSup.enabled === false) return null

    const rawSupLevel = Math.floor(Number(rawSup.level))
    const supLevel = Number.isFinite(rawSupLevel) ? Math.min(100, Math.max(1, rawSupLevel)) : level
    const auraSkills = sanitizeCleanStringArray(rawSup.auraSkills, { maxItems: 16, maxItemBytes: 128 })
    const curseSkills = sanitizeCleanStringArray(rawSup.curseSkills, { maxItems: 16, maxItemBytes: 128 })
    const allyModLines = sanitizeCleanStringArray(rawSup.allyModLines, { maxItems: 64, maxItemBytes: 512 })
    const configInputs = sanitizeConfigOverrides(rawSup.configInputs)

    const hasAnySupport =
      auraSkills.length > 0 ||
      curseSkills.length > 0 ||
      allyModLines.length > 0 ||
      Object.keys(configInputs).length > 0
    if (!hasAnySupport) return null

    // Intentionally omit free-text `name` to uphold strict PII minimization
    return {
      enabled: true,
      role: 'support',
      ...(archetypeId ? { archetypeId } : {}),
      level,
      support: {
        enabled: true,
        level: supLevel,
        auraSkills,
        curseSkills,
        allyModLines,
        configInputs
      }
    }
  }

  // role === 'carry': companionXml MUST undergo the exact same de-identification & byte-limit check as main XML (NEVER truncated)
  const rawCompanionXml = typeof mercenaryConfig.companionXml === 'string' ? mercenaryConfig.companionXml : ''
  if (!rawCompanionXml.trim()) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '主力佣兵缺少有效的伴随构筑 XML，无法提交在线计算')
  }
  const cleanCompanionXml = deidentifyBuildXml(rawCompanionXml, { maxBytes: maxXmlBytes })
  const companionXmlBytes = Buffer.byteLength(cleanCompanionXml, 'utf8')
  const combinedLimit = Math.min(maxCombinedXmlBytes, maxXmlBytes * 2)
  if (mainXmlBytes + companionXmlBytes > combinedLimit) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.ONLINE_PAYLOAD_TOO_LARGE,
      `主构筑与主力佣兵 XML 合并体积超过上限（${Math.round((mainXmlBytes + companionXmlBytes) / 1024)} KiB > ${Math.round(combinedLimit / 1024)} KiB），请精简多余备选装备或技能组`
    )
  }

  const useCompanionGzip = Number.isFinite(compressThresholdBytes) &&
    compressThresholdBytes > 0 &&
    companionXmlBytes > compressThresholdBytes

  const rawOverlap = Number(mercenaryConfig.overlapMultiplier)
  const overlapMultiplier = Number.isFinite(rawOverlap) && rawOverlap > 0
    ? Math.min(10, rawOverlap)
    : 1
  const rawUniqueCount = Math.floor(Number(mercenaryConfig.uniqueItemCount))
  const uniqueItemCount = Number.isFinite(rawUniqueCount)
    ? Math.min(20, Math.max(0, rawUniqueCount))
    : 0

  const damageStyle = sanitizeShortSafeString(mercenaryConfig.damageStyle, { maxBytes: 32 })
  const primarySkill = sanitizeShortSafeString(mercenaryConfig.primarySkill, { maxBytes: 128 })
  const gearIds = sanitizeCleanStringArray(mercenaryConfig.gearIds, { maxItems: 24, maxItemBytes: 64 })
  const auras = sanitizeCleanStringArray(mercenaryConfig.auras, { maxItems: 16, maxItemBytes: 64 })
  const curses = sanitizeCleanStringArray(mercenaryConfig.curses, { maxItems: 16, maxItemBytes: 64 })

  // Intentionally omit free-text `name` & non-standard XML aliases (`customXml`/`xml`)
  return {
    enabled: true,
    role: 'carry',
    ...(archetypeId ? { archetypeId } : {}),
    ...(damageStyle ? { damageStyle } : {}),
    level,
    ...(primarySkill ? { primarySkill } : {}),
    overlapMultiplier,
    uniqueItemCount,
    gearIds,
    auras,
    curses,
    ...(useCompanionGzip
      ? { companionXmlGzipBase64: gzipSync(Buffer.from(cleanCompanionXml, 'utf8')).toString('base64') }
      : { companionXml: cleanCompanionXml })
  }
}

export function buildSanitizedOnlineBuildContext({
  xml,
  configOverrides = {},
  activateUtilityFlasks = null,
  autoSelectMainSkill = false,
  mainSocketGroup = null,
  mainActiveSkill = null,
  mainSkillPart = null,
  skillOverrides = [],
  fullDpsGroupIndices = null,
  minionConfig = null,
  mercenaryConfig = null,
  compressThresholdBytes = DEFAULT_XML_GZIP_THRESHOLD_BYTES,
  maxXmlBytes = MAX_ONLINE_XML_BYTES,
  maxCombinedXmlBytes = MAX_ONLINE_COMBINED_XML_BYTES
} = {}) {
  const cleanXml = deidentifyBuildXml(xml, { maxBytes: maxXmlBytes })
  const xmlBytes = Buffer.byteLength(cleanXml, 'utf8')
  const useGzip = Number.isFinite(compressThresholdBytes) && compressThresholdBytes > 0 && xmlBytes > compressThresholdBytes

  // Lift minionConfig.mercenary when top-level mercenaryConfig is absent so follow-up calls never lose mercenary context
  const rawMercenary = mercenaryConfig || (minionConfig && typeof minionConfig === 'object' ? minionConfig.mercenary : null) || null
  const cleanMercenary = sanitizeMercenaryConfigForOnline(rawMercenary, {
    maxXmlBytes,
    maxCombinedXmlBytes,
    mainXmlBytes: xmlBytes,
    compressThresholdBytes
  })

  const context = {
    ...(useGzip
      ? { xmlGzipBase64: gzipSync(Buffer.from(cleanXml, 'utf8')).toString('base64'), xmlEncoding: 'gzip+base64' }
      : { xml: cleanXml, xmlEncoding: 'plain' }),
    configOverrides: sanitizeConfigOverrides(configOverrides),
    activateUtilityFlasks: typeof activateUtilityFlasks === 'boolean' ? activateUtilityFlasks : null,
    autoSelectMainSkill: Boolean(autoSelectMainSkill),
    mainSocketGroup: Number.isFinite(Number(mainSocketGroup)) && Number(mainSocketGroup) >= 1
      ? Math.floor(Number(mainSocketGroup))
      : null,
    mainActiveSkill: Number.isFinite(Number(mainActiveSkill)) && Number(mainActiveSkill) >= 1
      ? Math.floor(Number(mainActiveSkill))
      : null,
    ...(Number.isFinite(Number(mainSkillPart)) && Number(mainSkillPart) >= 1
      ? { mainSkillPart: Math.floor(Number(mainSkillPart)) }
      : {}),
    skillOverrides: sanitizeSkillOverrides(skillOverrides),
    fullDpsGroupIndices: sanitizeFullDpsIndices(fullDpsGroupIndices),
    minionConfig: sanitizeMinionConfig(minionConfig),
    mercenaryConfig: cleanMercenary
  }

  return context
}

export function sanitizePatchForOnline(patch) {
  if (!patch || typeof patch !== 'object') return null
  const type = String(patch.type || '').trim()
  if (!type) return null
  const out = { type }
  const scalarKeys = [
    'slotName', 'nodeId', 'socketNodeId', 'flaskIndex',
    'groupIndex', 'gemIndex', 'gemName', 'level', 'quality',
    'nodeName', 'effectId', 'oldEffectId', 'targetNodeId',
    'label', 'utilityOnly', 'active', 'activate', 'enabled'
  ]
  for (const k of scalarKeys) {
    if (patch[k] !== undefined && patch[k] !== null) {
      out[k] = typeof patch[k] === 'string' ? stripDisallowedControlChars(patch[k]) : patch[k]
    }
  }
  if (typeof patch.rawText === 'string' && patch.rawText.trim()) {
    out.rawText = sanitizeRawItemText(patch.rawText)
  }
  if (Array.isArray(patch.addNodeIds)) {
    out.addNodeIds = patch.addNodeIds.map(Number).filter(Number.isFinite)
  }
  if (Array.isArray(patch.removeNodeIds)) {
    out.removeNodeIds = patch.removeNodeIds.map(Number).filter(Number.isFinite)
  }
  if (Array.isArray(patch.supports)) {
    out.supports = patch.supports.map(s => ({
      name: stripDisallowedControlChars(s?.name || s?.gemName || '').trim(),
      level: Number.isFinite(Number(s?.level)) ? Number(s.level) : 20,
      quality: Number.isFinite(Number(s?.quality)) ? Number(s.quality) : 20
    })).filter(s => s.name)
  }
  if (Array.isArray(patch.gems)) {
    out.gems = patch.gems.map(g => ({
      name: stripDisallowedControlChars(g?.name || '').trim(),
      level: Number.isFinite(Number(g?.level)) ? Number(g.level) : 20,
      quality: Number.isFinite(Number(g?.quality)) ? Number(g.quality) : 0,
      enabled: g?.enabled !== false,
      enableGlobal1: Boolean(g?.enableGlobal1),
      enableGlobal2: Boolean(g?.enableGlobal2)
    })).filter(g => g.name)
  }
  return out
}

export function sanitizePatchesForOnline(patches = [], { maxCount = 32 } = {}) {
  if (!Array.isArray(patches)) return []
  return patches
    .map(sanitizePatchForOnline)
    .filter(Boolean)
    .slice(0, maxCount)
}

/**
 * Recursively verify that an outgoing online request payload contains NO forbidden
 * credential, identity, or local path keys.
 */
export function findSensitiveKeysInPayload(value, pathPrefix = '', findings = []) {
  if (!value || typeof value !== 'object') return findings
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      findSensitiveKeysInPayload(value[i], `${pathPrefix}[${i}]`, findings)
    }
    return findings
  }
  for (const [key, child] of Object.entries(value)) {
    const lower = String(key || '').toLowerCase()
    const nextPath = pathPrefix ? `${pathPrefix}.${key}` : key
    if (FORBIDDEN_PAYLOAD_KEYS.has(lower)) {
      findings.push(nextPath)
    } else if (child && typeof child === 'object') {
      findSensitiveKeysInPayload(child, nextPath, findings)
    }
  }
  return findings
}

export function assertPayloadCleanForOnline(payload) {
  const leaks = findSensitiveKeysInPayload(payload)
  if (leaks.length > 0) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `安全校验拦截：检测到禁止上传的敏感字段（${leaks.slice(0, 3).join(', ')}）`
    )
  }
}
