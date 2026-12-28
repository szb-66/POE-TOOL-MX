import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MANAGEMENT } from './files.js'

export const CHARM_EXE = 'PoeCharm3.exe'
export const POB_EXE = 'Path of Building.exe'
export const POB_LAUNCH_LUA = 'Launch.lua'
export const POB_LUA51_DLL = 'lua51.dll'
export const POB_MANIFEST_XML = 'manifest.xml'
export const STANDARD_PORTABLE_DIR = 'PathOfBuildingCommunity-Portable'

const IGNORED_SCAN_DIRS = new Set([
  MANAGEMENT.toLowerCase(),
  'data',
  'builds',
  'build',
  'logs',
  'screenshots',
  'user',
  'profiles',
  'node_modules',
  '.git'
])

const MAX_MANIFEST_BYTES = 512 * 1024

function safeLstatSync(targetPath) {
  if (!targetPath) return null
  try {
    const info = fs.lstatSync(targetPath)
    if (info.isSymbolicLink()) return null
    return info
  } catch {
    return null
  }
}

function isRegularFileSync(targetPath) {
  return Boolean(safeLstatSync(targetPath)?.isFile())
}

function isRegularDirSync(targetPath) {
  return Boolean(safeLstatSync(targetPath)?.isDirectory())
}

function normalizePathKey(targetPath) {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function uniquePaths(paths) {
  const seen = new Set()
  const out = []
  for (const raw of paths) {
    const trimmed = String(raw || '').trim()
    if (!trimmed) continue
    const resolved = path.resolve(trimmed)
    const key = normalizePathKey(resolved)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(resolved)
  }
  return out
}

export function normalizePobVersion(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  if (/^\d+\.\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?$/.test(text)) {
    return `v${text}`
  }
  if (/^V\d+\.\d+/.test(text)) {
    return `v${text.slice(1)}`
  }
  return text
}

export function samePobVersion(left, right) {
  const a = String(left || '').trim()
  const b = String(right || '').trim()
  if (!a || !b) return false
  if (a === b) return true
  const stripV = value => value.replace(/^v(?=\d+\.\d+)/i, '').toLowerCase()
  return stripV(a) === stripV(b)
}

export function readManifestVersionSync(dataDir) {
  if (!dataDir) return ''
  const manifestPath = path.join(dataDir, POB_MANIFEST_XML)
  const info = safeLstatSync(manifestPath)
  if (!info?.isFile() || info.size <= 0 || info.size > MAX_MANIFEST_BYTES) return ''
  try {
    const content = fs.readFileSync(manifestPath, 'utf8')
    const match = content.match(/<Version\b[^>]*\bnumber\s*=\s*["']([^"']+)["']/i)
    return match ? normalizePobVersion(match[1]) : ''
  } catch {
    return ''
  }
}

export function getOfficialDataCandidates({ env = process.env } = {}) {
  const safeEnv = env || {}
  return uniquePaths([
    safeEnv.APPDATA && path.join(safeEnv.APPDATA, 'Path of Building Community'),
    safeEnv.APPDATA && path.join(safeEnv.APPDATA, 'Path of Building'),
    safeEnv.PROGRAMDATA && path.join(safeEnv.PROGRAMDATA, 'Path of Building Community'),
    safeEnv.PROGRAMDATA && path.join(safeEnv.PROGRAMDATA, 'Path of Building'),
    safeEnv.LOCALAPPDATA && path.join(safeEnv.LOCALAPPDATA, 'Path of Building Community'),
    safeEnv.LOCALAPPDATA && path.join(safeEnv.LOCALAPPDATA, 'Programs', 'Path of Building Community')
  ])
}

export function getOfficialInstallCandidates({ env = process.env } = {}) {
  const safeEnv = env || {}
  return uniquePaths([
    safeEnv.APPDATA && path.join(safeEnv.APPDATA, 'Path of Building Community'),
    safeEnv.LOCALAPPDATA && path.join(safeEnv.LOCALAPPDATA, 'Programs', 'Path of Building Community'),
    safeEnv.PROGRAMFILES && path.join(safeEnv.PROGRAMFILES, 'Path of Building Community'),
    safeEnv['PROGRAMFILES(X86)'] && path.join(safeEnv['PROGRAMFILES(X86)'], 'Path of Building Community'),
    safeEnv.APPDATA && path.join(safeEnv.APPDATA, 'Path of Building'),
    safeEnv.LOCALAPPDATA && path.join(safeEnv.LOCALAPPDATA, 'Programs', 'Path of Building'),
    safeEnv.PROGRAMFILES && path.join(safeEnv.PROGRAMFILES, 'Path of Building'),
    safeEnv['PROGRAMFILES(X86)'] && path.join(safeEnv['PROGRAMFILES(X86)'], 'Path of Building')
  ])
}

export function getDocumentsBuildsDir({ env = process.env, homedir = '', documentsDir = '' } = {}) {
  const explicitDocs = String(documentsDir || '').trim()
  if (explicitDocs) {
    return path.resolve(explicitDocs, 'Path of Building', 'Builds')
  }
  const safeEnv = env || {}
  const home = String(homedir || safeEnv.USERPROFILE || safeEnv.HOME || os.homedir() || '').trim()
  if (!home) return ''
  return path.resolve(home, 'Documents', 'Path of Building', 'Builds')
}

function hasUninstallerSync(dirPath) {
  if (!isRegularDirSync(dirPath)) return false
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    return entries.some(entry => entry.isFile() && /^unins\d+\.(?:exe|dat)$/i.test(entry.name))
  } catch {
    return false
  }
}

function isSameOrSubPath(parentPath, childPath) {
  const rel = path.relative(normalizePathKey(parentPath), normalizePathKey(childPath))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function isInsideOfficialInstallLocation(targetDir, options = {}) {
  if (!targetDir) return false
  const resolved = path.resolve(targetDir)
  if (/portable/i.test(path.basename(resolved))) return false

  const candidates = [
    ...getOfficialInstallCandidates(options),
    ...getOfficialDataCandidates(options)
  ]
  if (candidates.some(candidate => isSameOrSubPath(candidate, resolved))) {
    return true
  }
  const normalizedSlashes = resolved.replace(/\\/g, '/')
  return /\/(?:appdata\/(?:roaming|local\/programs)|program files(?: \(x86\))?|programdata)\/path of building(?:\s+community)?(?:\/|$)/i.test(normalizedSlashes)
}

function probeCandidateDir(dirPath, options) {
  if (!isRegularDirSync(dirPath)) return null
  const hasExe = isRegularFileSync(path.join(dirPath, POB_EXE))
  const hasLaunch = isRegularFileSync(path.join(dirPath, POB_LAUNCH_LUA))
  const hasDll = isRegularFileSync(path.join(dirPath, POB_LUA51_DLL))

  if (!hasExe && !hasLaunch) return null

  let dataDir = hasLaunch ? dirPath : ''
  let runtimeDir = hasDll ? dirPath : ''
  let isSplit = false

  // Official Setup.exe may keep Path of Building.exe (and DLLs) in Program Files / LocalAppData
  // while placing Launch.lua, Data/, and manifest.xml in AppData\Roaming or ProgramData.
  if (hasExe && !hasLaunch) {
    for (const candidate of getOfficialDataCandidates(options)) {
      if (normalizePathKey(candidate) === normalizePathKey(dirPath)) continue
      if (isRegularFileSync(path.join(candidate, POB_LAUNCH_LUA))) {
        dataDir = candidate
        if (isRegularFileSync(path.join(candidate, POB_LUA51_DLL))) {
          runtimeDir = candidate
        }
        isSplit = true
        break
      }
    }
  }

  // Conversely, if user selected an official split data directory (has Launch.lua) without Path of Building.exe,
  // try locating the matching executable directory if available.
  let exeDir = hasExe ? dirPath : ''
  if (!hasExe && hasLaunch && isInsideOfficialInstallLocation(dirPath, options)) {
    for (const candidate of getOfficialInstallCandidates(options)) {
      if (normalizePathKey(candidate) === normalizePathKey(dirPath)) continue
      if (isRegularFileSync(path.join(candidate, POB_EXE))) {
        exeDir = candidate
        if (!runtimeDir && isRegularFileSync(path.join(candidate, POB_LUA51_DLL))) {
          runtimeDir = candidate
        }
        isSplit = true
        break
      }
    }
  }

  const launchable = Boolean(exeDir && isRegularFileSync(path.join(exeDir, POB_EXE)))
  const headlessReady = Boolean(
    dataDir &&
    runtimeDir &&
    isRegularFileSync(path.join(dataDir, POB_LAUNCH_LUA)) &&
    isRegularFileSync(path.join(runtimeDir, POB_LUA51_DLL))
  )

  const score = (launchable && headlessReady) ? 3 : launchable ? 2 : headlessReady ? 1 : 0
  if (score === 0) return null

  return {
    anchorDir: dirPath,
    exeDir,
    exePath: launchable ? path.join(exeDir, POB_EXE) : '',
    dataDir: dataDir || exeDir,
    runtimeDir: runtimeDir || dataDir || exeDir,
    launchable,
    headlessReady,
    isSplit,
    score
  }
}

function listImmediateSubdirsSync(parentDir) {
  if (!isRegularDirSync(parentDir)) return []
  try {
    return fs.readdirSync(parentDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
  } catch {
    return []
  }
}

function collectCandidateDirs(root, charmInstalled) {
  const ordered = []
  const seen = new Set()
  const push = dirPath => {
    const key = normalizePathKey(dirPath)
    if (seen.has(key)) return
    seen.add(key)
    ordered.push(dirPath)
  }

  const standardDir = path.join(root, STANDARD_PORTABLE_DIR)
  const subdirs = listImmediateSubdirsSync(root)
  const pobNamedDirs = subdirs
    .filter(name => /^pathofbuilding/i.test(name) && name.toLowerCase() !== STANDARD_PORTABLE_DIR.toLowerCase())
    .map(name => path.join(root, name))
  const otherSubdirs = subdirs
    .filter(name => !/^pathofbuilding/i.test(name) && !IGNORED_SCAN_DIRS.has(name.toLowerCase()))
    .map(name => path.join(root, name))

  const pushWithSingleNested = dirPath => {
    push(dirPath)
    for (const child of listImmediateSubdirsSync(dirPath)) {
      if (IGNORED_SCAN_DIRS.has(child.toLowerCase())) continue
      push(path.join(dirPath, child))
    }
  }

  if (charmInstalled) {
    pushWithSingleNested(standardDir)
    for (const dirPath of pobNamedDirs) pushWithSingleNested(dirPath)
    push(root)
    for (const dirPath of otherSubdirs) push(dirPath)
  } else {
    push(root)
    pushWithSingleNested(standardDir)
    for (const dirPath of pobNamedDirs) pushWithSingleNested(dirPath)
    for (const dirPath of otherSubdirs) push(dirPath)
  }

  return ordered
}

function toPosixRelativePrefix(root, targetDir) {
  if (!root || !targetDir) return null
  const rel = path.relative(path.resolve(root), path.resolve(targetDir))
  if (rel === '') return ''
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  return `${rel.split(path.sep).join('/')}/`
}

function resolveTranslateDir(root, dataDir) {
  const candidates = uniquePaths([
    root && path.join(root, 'Data', 'Translate', 'zh-rCN'),
    dataDir && path.join(dataDir, 'Data', 'Translate', 'zh-rCN'),
    dataDir && path.join(path.dirname(dataDir), 'Data', 'Translate', 'zh-rCN')
  ])
  return candidates.find(dirPath => isRegularDirSync(dirPath)) || ''
}

export function createEmptyPobLayout(root = '') {
  return {
    root,
    layoutKind: 'empty',
    charm: {
      installed: false,
      exePath: '',
      dir: '',
      translateDir: ''
    },
    pob: {
      installed: false,
      launchable: false,
      headlessReady: false,
      installKind: 'none',
      exePath: '',
      exeDir: '',
      dataDir: '',
      runtimeDir: '',
      relativePrefix: null,
      manifestVersion: '',
      buildsDirs: [],
      primaryBuildsDir: '',
      updatable: false
    }
  }
}

export function resolvePobLayout(rawRoot, options = {}) {
  const trimmed = String(rawRoot || '').trim()
  if (!trimmed) return createEmptyPobLayout('')
  const root = path.resolve(trimmed)
  if (!isRegularDirSync(root)) return createEmptyPobLayout(root)

  const charmExePath = path.join(root, CHARM_EXE)
  const charmInstalled = isRegularFileSync(charmExePath)

  const candidates = collectCandidateDirs(root, charmInstalled)
  let best = null
  for (const dirPath of candidates) {
    const probed = probeCandidateDir(dirPath, options)
    if (!probed) continue
    if (!best || probed.score > best.score) {
      best = probed
      if (best.score === 3) break
    }
  }

  const translateDir = resolveTranslateDir(root, best?.dataDir || '')

  if (!best) {
    return {
      root,
      layoutKind: charmInstalled ? 'charm-only' : 'empty',
      charm: {
        installed: charmInstalled,
        exePath: charmInstalled ? charmExePath : '',
        dir: charmInstalled ? root : '',
        translateDir
      },
      pob: {
        installed: false,
        launchable: false,
        headlessReady: false,
        installKind: 'none',
        exePath: '',
        exeDir: '',
        dataDir: '',
        runtimeDir: '',
        relativePrefix: null,
        manifestVersion: '',
        buildsDirs: [],
        primaryBuildsDir: '',
        updatable: false
      }
    }
  }

  const isOfficialInstalled = !charmInstalled && (
    best.isSplit ||
    hasUninstallerSync(best.exeDir) ||
    hasUninstallerSync(root) ||
    isInsideOfficialInstallLocation(best.exeDir || best.dataDir || root, options)
  )

  const installKind = isOfficialInstalled ? 'installed' : 'portable'
  const relativePrefix = installKind === 'portable'
    ? toPosixRelativePrefix(root, best.anchorDir)
    : null

  const manifestVersion = readManifestVersionSync(best.dataDir) ||
    (best.exeDir && best.exeDir !== best.dataDir ? readManifestVersionSync(best.exeDir) : '')

  const localBuildsDir = best.dataDir ? path.join(best.dataDir, 'Builds') : ''
  const exeBuildsDir = best.exeDir && best.exeDir !== best.dataDir ? path.join(best.exeDir, 'Builds') : ''
  const docsBuildsDir = getDocumentsBuildsDir(options)

  const buildsDirs = installKind === 'installed'
    ? uniquePaths([docsBuildsDir, localBuildsDir, exeBuildsDir])
    : uniquePaths([localBuildsDir, exeBuildsDir])

  let layoutKind = 'pob-portable'
  if (charmInstalled) {
    layoutKind = relativePrefix === '' ? 'charm-flat' : 'charm-portable'
  } else if (installKind === 'installed') {
    layoutKind = 'pob-installed'
  }

  return {
    root,
    layoutKind,
    charm: {
      installed: charmInstalled,
      exePath: charmInstalled ? charmExePath : '',
      dir: charmInstalled ? root : '',
      translateDir
    },
    pob: {
      installed: best.launchable,
      launchable: best.launchable,
      headlessReady: best.headlessReady,
      installKind,
      exePath: best.exePath,
      exeDir: best.exeDir,
      dataDir: best.dataDir,
      runtimeDir: best.runtimeDir,
      relativePrefix,
      manifestVersion,
      buildsDirs,
      primaryBuildsDir: buildsDirs[0] || '',
      updatable: installKind === 'portable' && relativePrefix !== null
    }
  }
}

export function detectDefaultPobInstall(options = {}) {
  let fallback = null
  for (const candidate of getOfficialInstallCandidates(options)) {
    if (!isRegularDirSync(candidate)) continue
    const layout = resolvePobLayout(candidate, options)
    if (layout.pob.launchable && layout.pob.headlessReady) {
      return layout
    }
    if (!fallback && (layout.pob.launchable || layout.pob.headlessReady)) {
      fallback = layout
    }
  }
  return fallback
}
