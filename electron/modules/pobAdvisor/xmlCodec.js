import fs from 'node:fs/promises'
import path from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { resolvePobLayout } from '../pobLauncher/layout.js'
import { PobAdvisorError } from './runtime.js'

const POE2_BUILD_UNSUPPORTED_MESSAGE = '检测到《流放之路 2》构筑（Path of Building 2），当前构筑分析仅支持《流放之路 1》'

/**
 * Extract the document's true root element tag name after skipping optional BOM,
 * whitespace, XML declarations / processing instructions, leading comments, and DOCTYPE.
 */
export function extractXmlRootTagName(xml) {
  const str = String(xml || '')
  let pos = 0
  if (str.charCodeAt(0) === 0xfeff) pos = 1

  const len = str.length
  while (pos < len) {
    while (pos < len && /\s/.test(str[pos])) pos += 1
    if (pos >= len) return ''

    if (str.startsWith('<?', pos)) {
      const end = str.indexOf('?>', pos + 2)
      if (end === -1) return ''
      pos = end + 2
      continue
    }

    if (str.startsWith('<!--', pos)) {
      const end = str.indexOf('-->', pos + 4)
      if (end === -1) return ''
      pos = end + 3
      continue
    }

    if (/^<!DOCTYPE(?:[\s\[>]|$)/i.test(str.slice(pos, pos + 12))) {
      pos += 9
      let bracketDepth = 0
      let quote = ''
      let closed = false
      while (pos < len) {
        if (!quote && str.startsWith('<!--', pos)) {
          const endComment = str.indexOf('-->', pos + 4)
          if (endComment === -1) return ''
          pos = endComment + 3
          continue
        }
        const ch = str[pos]
        if (quote) {
          if (ch === quote) quote = ''
        } else if (ch === '"' || ch === "'") {
          quote = ch
        } else if (ch === '[') {
          bracketDepth += 1
        } else if (ch === ']' && bracketDepth > 0) {
          bracketDepth -= 1
        } else if (ch === '>' && bracketDepth === 0) {
          pos += 1
          closed = true
          break
        }
        pos += 1
      }
      if (!closed) return ''
      continue
    }

    break
  }

  const rootMatch = str.slice(pos).match(/^<([A-Za-z_][A-Za-z0-9_.:-]*)(?=[\s/>])/)
  return rootMatch ? rootMatch[1] : ''
}

function inspectPobXmlRoot(xml) {
  const rootTag = extractXmlRootTagName(xml).toLowerCase()
  if (rootTag === 'pathofbuilding') return 'poe1'
  if (rootTag === 'pathofbuilding2') return 'poe2'
  return 'invalid'
}

export function decodePobCode(input, { invalidCode = ADVISOR_ERROR_CODES.XML_INVALID } = {}) {
  const raw = String(input || '').replace(/^\uFEFF/, '').trim()
  if (!raw) {
    throw new PobAdvisorError(invalidCode, '请提供有效的 PoB 构筑码、XML 或构筑分享链接')
  }
  if (raw.startsWith('<')) {
    const rootKind = inspectPobXmlRoot(raw)
    if (rootKind === 'poe2') {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.POE2_UNSUPPORTED, POE2_BUILD_UNSUPPORTED_MESSAGE)
    }
    if (rootKind !== 'poe1') {
      throw new PobAdvisorError(invalidCode, 'XML 内容不是有效的 Path of Building 构筑文件')
    }
    return raw
  }
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:pobb\.in|poe\.ninja|poedb\.tw|maxroll\.gg|pob\.codes|pastebin\.com|rentry\.co)\/)/i.test(raw)) {
    throw new PobAdvisorError(
      invalidCode,
      '检测到构筑链接输入，请使用支持链接导入的入口（支持 pobb.in、poe.ninja 角色页/短链等白名单链接）或直接粘贴 PoB 构筑码'
    )
  }
  const normalized = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  try {
    const buffer = Buffer.from(normalized, 'base64')
    const xml = inflateSync(buffer).toString('utf8')
    const rootKind = inspectPobXmlRoot(xml)
    if (rootKind === 'poe2') {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.POE2_UNSUPPORTED, POE2_BUILD_UNSUPPORTED_MESSAGE)
    }
    if (rootKind !== 'poe1') {
      throw new Error('缺少 PathOfBuilding 根节点')
    }
    return xml
  } catch (error) {
    if (error instanceof PobAdvisorError) throw error
    throw new PobAdvisorError(invalidCode, `无法解析 PoB 构筑码：请确认内容为完整的 PoB 导入码或支持的构筑链接（${error.message}）`)
  }
}

export function encodePobCode(xml) {
  const raw = String(xml || '').trim()
  if (!/<PathOfBuilding[\s>]/i.test(raw)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '无法编码无效的 PoB XML')
  }
  return deflateSync(Buffer.from(raw, 'utf8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function extractXmlSection(xml, tagName) {
  const pattern = new RegExp(`<${tagName}\\b[^>]*>[\\s\\S]*?<\\/${tagName}>|<${tagName}\\b[^>]*\\/>`, 'i')
  const match = String(xml || '').match(pattern)
  return match ? match[0] : ''
}

function replaceOrInsertSection(xml, tagName, sectionXml) {
  if (!sectionXml) return xml
  const pattern = new RegExp(`<${tagName}\\b[^>]*>[\\s\\S]*?<\\/${tagName}>|<${tagName}\\b[^>]*\\/>`, 'i')
  if (pattern.test(xml)) {
    return xml.replace(pattern, () => sectionXml)
  }
  return xml.replace(/<\/PathOfBuilding>/i, () => `\t${sectionXml}\n</PathOfBuilding>`)
}

function readTagAttribute(tagText, attrName) {
  const pattern = new RegExp(`\\b${attrName}="([^"]*)"`, 'i')
  const match = String(tagText || '').match(pattern)
  return match ? match[1] : null
}

function setTagAttribute(tagText, attrName, value) {
  const escaped = String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const pattern = new RegExp(`(\\b${attrName}=")([^"]*)(")`, 'i')
  if (pattern.test(tagText)) {
    return tagText.replace(pattern, `$1${escaped}$3`)
  }
  return tagText.replace(/\/?>$/, match => ` ${attrName}="${escaped}"${match}`)
}

export function hasNonEmptyConfig(xml) {
  const configSection = extractXmlSection(xml, 'Config')
  if (!configSection) return false
  return /<Input\b/i.test(configSection) || /<Placeholder\b/i.test(configSection)
}

/**
 * Keep fresh character Items, Skills, Tree, and character level/class from freshXml,
 * while preserving the user's carefully configured <Config>, <Calcs>, and pantheon/mainSocketGroup
 * settings from savedXml.
 */
export function mergeBuildWithSavedConfig(freshXml, savedXml) {
  if (!/<PathOfBuilding[\s>]/i.test(String(freshXml || ''))) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '最新角色构筑 XML 无效')
  }
  if (!/<PathOfBuilding[\s>]/i.test(String(savedXml || ''))) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '参考配置 PoB XML 无效')
  }
  let merged = String(freshXml)
  const savedConfig = extractXmlSection(savedXml, 'Config')
  const savedCalcs = extractXmlSection(savedXml, 'Calcs')
  if (savedConfig) merged = replaceOrInsertSection(merged, 'Config', savedConfig)
  if (savedCalcs) merged = replaceOrInsertSection(merged, 'Calcs', savedCalcs)

  const savedBuildTag = String(savedXml).match(/<Build\b[^>]*>/i)?.[0]
  const freshBuildTag = merged.match(/<Build\b[^>]*>/i)?.[0]
  if (savedBuildTag && freshBuildTag) {
    let updatedBuildTag = freshBuildTag
    for (const attr of ['pantheonMajorGod', 'pantheonMinorGod', 'bandit']) {
      const val = readTagAttribute(savedBuildTag, attr)
      if (val) updatedBuildTag = setTagAttribute(updatedBuildTag, attr, val)
    }
    merged = merged.replace(freshBuildTag, () => updatedBuildTag)
  }
  return merged
}

function resolveBuildsRoots(pobDirOrLayout, options = {}) {
  const candidates = []
  if (Array.isArray(options?.buildsDirs) && options.buildsDirs.length > 0) {
    candidates.push(...options.buildsDirs)
  } else if (pobDirOrLayout && typeof pobDirOrLayout === 'object') {
    if (Array.isArray(pobDirOrLayout.pobBuildsDirs) && pobDirOrLayout.pobBuildsDirs.length > 0) {
      candidates.push(...pobDirOrLayout.pobBuildsDirs)
    } else if (Array.isArray(pobDirOrLayout.buildsDirs) && pobDirOrLayout.buildsDirs.length > 0) {
      candidates.push(...pobDirOrLayout.buildsDirs)
    } else if (typeof pobDirOrLayout.pobDir === 'string' && pobDirOrLayout.pobDir.trim()) {
      const layout = resolvePobLayout(pobDirOrLayout.directory || pobDirOrLayout.pobDir, options)
      if (layout.pob.buildsDirs.length > 0) candidates.push(...layout.pob.buildsDirs)
      else candidates.push(path.join(pobDirOrLayout.pobDir, 'Builds'))
    }
  } else if (typeof pobDirOrLayout === 'string' && pobDirOrLayout.trim()) {
    const layout = resolvePobLayout(pobDirOrLayout, options)
    if (layout.pob.buildsDirs.length > 0) {
      candidates.push(...layout.pob.buildsDirs)
    } else {
      candidates.push(path.join(pobDirOrLayout, 'Builds'))
    }
  }

  const seen = new Set()
  const unique = []
  for (const dir of candidates) {
    const trimmed = String(dir || '').trim()
    if (!trimmed) continue
    const resolved = path.resolve(trimmed)
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(resolved)
  }
  return unique
}

export async function listLocalBuilds(pobDirOrLayout, options = {}) {
  const buildsRoots = resolveBuildsRoots(pobDirOrLayout, options)
  if (!buildsRoots.length) return []
  const entries = []
  const seenRelPaths = new Set()
  async function walk(currentDir, prefix = '') {
    let dirEntries
    try {
      dirEntries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of dirEntries) {
      if (entry.isSymbolicLink()) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        if (prefix.split('/').length < 4) await walk(abs, rel)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.xml')) {
        const dedupeKey = process.platform === 'win32' ? rel.toLowerCase() : rel
        if (seenRelPaths.has(dedupeKey)) continue
        try {
          const info = await fs.stat(abs)
          seenRelPaths.add(dedupeKey)
          entries.push({
            id: rel,
            name: rel.replace(/\.xml$/i, ''),
            relativePath: rel,
            size: info.size,
            modifiedAt: info.mtime.toISOString()
          })
        } catch {
          /* skip unreadable file */
        }
      }
    }
  }
  for (const buildsRoot of buildsRoots) {
    await walk(buildsRoot)
  }
  entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
  return entries
}

export async function readLocalBuild(pobDirOrLayout, relativePath, options = {}) {
  const safeRel = String(relativePath || '').replace(/\\/g, '/').trim()
  const buildsRoots = resolveBuildsRoots(pobDirOrLayout, options)
  if (!buildsRoots.length || !safeRel || safeRel.startsWith('/') || safeRel.includes('..') || !safeRel.toLowerCase().endsWith('.xml')) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '本地 PoB 存档路径无效')
  }

  for (const buildsRoot of buildsRoots) {
    const resolvedRoot = path.resolve(buildsRoot)
    const target = path.resolve(resolvedRoot, safeRel)
    const relCheck = path.relative(resolvedRoot, target)
    if (!relCheck || relCheck === '..' || relCheck.startsWith(`..${path.sep}`) || path.isAbsolute(relCheck)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '禁止读取 Builds 目录之外的文件')
    }
    let current = resolvedRoot
    let blockedBySymlink = false
    for (const seg of relCheck.split(path.sep).filter(Boolean)) {
      current = path.join(current, seg)
      const segStat = await fs.lstat(current).catch(() => null)
      if (!segStat) {
        current = ''
        break
      }
      if (segStat.isSymbolicLink()) {
        blockedBySymlink = true
        break
      }
    }
    if (blockedBySymlink) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '禁止读取符号链接指向的存档文件')
    }
    if (!current) continue
    const stat = await fs.lstat(target).catch(() => null)
    if (!stat) continue
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '本地 PoB 存档不存在')
    }
    const xml = await fs.readFile(target, 'utf8')
    const rootKind = inspectPobXmlRoot(xml)
    if (rootKind === 'poe2') {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.POE2_UNSUPPORTED, POE2_BUILD_UNSUPPORTED_MESSAGE)
    }
    if (rootKind !== 'poe1') {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '该文件不是有效的 PoB 构筑 XML')
    }
    return xml
  }

  throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '本地 PoB 存档不存在')
}
