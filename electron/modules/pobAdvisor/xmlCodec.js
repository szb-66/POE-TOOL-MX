import fs from 'node:fs/promises'
import path from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { PobAdvisorError } from './runtime.js'

export function decodePobCode(input) {
  const raw = String(input || '').trim()
  if (!raw) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '请提供有效的 PoB 构筑码、XML 或构筑分享链接')
  }
  if (raw.startsWith('<')) {
    if (!/<PathOfBuilding[\s>]/i.test(raw)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, 'XML 内容不是有效的 Path of Building 构筑文件')
    }
    return raw
  }
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:pobb\.in|poe\.ninja|poedb\.tw|maxroll\.gg|pob\.codes|pastebin\.com|rentry\.co)\/)/i.test(raw)) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      '检测到构筑链接输入，请使用支持链接导入的入口（支持 pobb.in、poe.ninja 角色页/短链等白名单链接）或直接粘贴 PoB 构筑码'
    )
  }
  const normalized = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  try {
    const buffer = Buffer.from(normalized, 'base64')
    const xml = inflateSync(buffer).toString('utf8')
    if (!/<PathOfBuilding[\s>]/i.test(xml)) {
      throw new Error('缺少 PathOfBuilding 根节点')
    }
    return xml
  } catch (error) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, `无法解析 PoB 构筑码：请确认内容为完整的 PoB 导入码或支持的构筑链接（${error.message}）`)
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

export async function listLocalBuilds(pobDir) {
  if (!pobDir) return []
  const buildsRoot = path.join(pobDir, 'Builds')
  const entries = []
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
        try {
          const info = await fs.stat(abs)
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
  await walk(buildsRoot)
  entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
  return entries
}

export async function readLocalBuild(pobDir, relativePath) {
  const safeRel = String(relativePath || '').replace(/\\/g, '/').trim()
  if (!pobDir || !safeRel || safeRel.startsWith('/') || safeRel.includes('..') || !safeRel.toLowerCase().endsWith('.xml')) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '本地 PoB 存档路径无效')
  }
  const buildsRoot = path.resolve(pobDir, 'Builds')
  const target = path.resolve(buildsRoot, safeRel)
  if (!target.startsWith(`${buildsRoot}${path.sep}`)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '禁止读取 Builds 目录之外的文件')
  }
  const stat = await fs.lstat(target).catch(() => null)
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '本地 PoB 存档不存在')
  }
  const xml = await fs.readFile(target, 'utf8')
  if (!/<PathOfBuilding[\s>]/i.test(xml)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '该文件不是有效的 PoB 构筑 XML')
  }
  return xml
}
