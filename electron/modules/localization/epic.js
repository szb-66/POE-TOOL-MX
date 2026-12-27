import fs from 'node:fs'
import path from 'node:path'

export const EPIC_POE1_EXE_NAMES = ['PathOfExile_x64EGS.exe', 'PathOfExileEGS.exe']
const EPIC_POE2_EXE_NAMES = [
  'PathOfExile2.exe',
  'PathOfExile2_x64.exe',
  'PathOfExile2EGS.exe',
  'PathOfExile2_x64EGS.exe'
]
const TENCENT_EXE_NAMES = ['PathOfExileTencent.exe', 'PathOfExile_x64Tencent.exe']
const POE2_NAME_RE = /path\s*of\s*exile\s*2|poe\s*2|流放之路\s*2|流放之路\s*[:：]?\s*降临/i
const CN_NAME_RE = /tencent|wegame|腾讯/i
const POE1_NAME_RE = /path\s*of\s*exile|流放之路/i

function uniqueGames(games) {
  return [...new Map(games.map(game => [game.gameDirectory.toLowerCase(), game])).values()]
}

export function isPoe2EpicManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return false
  const text = [
    manifest.DisplayName,
    manifest.AppName,
    manifest.MandatoryAppFolderName,
    manifest.InstallLocation
  ].filter(value => typeof value === 'string').join(' ')
  return POE2_NAME_RE.test(text)
}

export function isEpicPoe1Manifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return false
  const displayName = typeof manifest.DisplayName === 'string' ? manifest.DisplayName.trim() : ''
  const appName = typeof manifest.AppName === 'string' ? manifest.AppName.trim() : ''
  const installLocation = typeof manifest.InstallLocation === 'string' ? manifest.InstallLocation.trim() : ''
  if (!displayName || !appName || !installLocation || !path.isAbsolute(installLocation)) return false
  const nameText = `${displayName} ${appName}`
  if (POE2_NAME_RE.test(nameText) || CN_NAME_RE.test(nameText)) return false
  return POE1_NAME_RE.test(displayName)
}

export function isPoe2EpicDirectory(gameDirectory, { exists = fs.existsSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) return false
  const gameRoot = path.resolve(gameDirectory)
  return EPIC_POE2_EXE_NAMES.some(name => exists(path.join(gameRoot, name)))
}

export function isEpicDirectoryLayout(gameDirectory, { exists = fs.existsSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) return false
  const gameRoot = path.resolve(gameDirectory)
  if (isPoe2EpicDirectory(gameRoot, { exists })) return false
  if (TENCENT_EXE_NAMES.some(name => exists(path.join(gameRoot, name)))) return false
  const hasExe = EPIC_POE1_EXE_NAMES.some(name => exists(path.join(gameRoot, name)))
  if (!hasExe) return false
  return exists(path.join(gameRoot, 'Bundles2', '_.index.bin'))
    || exists(path.join(gameRoot, 'Content.ggpk'))
}

export function inspectEpicGame(gameDirectory, { exists = fs.existsSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) {
    throw new Error('请选择有效的国际服 Epic 客户端安装目录')
  }
  const gameRoot = path.resolve(gameDirectory)
  if (TENCENT_EXE_NAMES.some(name => exists(path.join(gameRoot, name)))) {
    throw new Error('所选目录为国服客户端，游戏汉化仅支持国际服客户端')
  }
  if (EPIC_POE2_EXE_NAMES.some(name => exists(path.join(gameRoot, name)))) {
    throw new Error('所选目录为流放之路 2 客户端，游戏汉化仅支持流放之路 1 国际服客户端')
  }
  const executablePath = EPIC_POE1_EXE_NAMES
    .map(name => path.join(gameRoot, name))
    .find(candidate => exists(candidate)) || ''
  if (!executablePath) {
    throw new Error('Epic 国际服客户端目录缺少 PathOfExileEGS.exe 或 PathOfExile_x64EGS.exe')
  }
  const indexPath = path.join(gameRoot, 'Bundles2', '_.index.bin')
  const ggpkPath = path.join(gameRoot, 'Content.ggpk')
  const hasIndex = exists(indexPath)
  const hasGgpk = exists(ggpkPath)
  if (!hasIndex && !hasGgpk) {
    throw new Error('Epic 国际服客户端目录缺少 Bundles2/_.index.bin 或 Content.ggpk')
  }
  return {
    clientKind: 'epic',
    gameDirectory: gameRoot,
    indexPath: hasIndex ? indexPath : '',
    ggpkPath: hasGgpk ? ggpkPath : '',
    executablePath,
    buildId: null
  }
}

export function getEpicManifestDirs({
  platform = process.platform,
  manifestsDir = '',
  programData = process.env.ProgramData || process.env.PROGRAMDATA || ''
} = {}) {
  if (manifestsDir) return [path.resolve(manifestsDir)]
  if (platform !== 'win32') return []
  const base = programData || 'C:\\ProgramData'
  return [path.join(base, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')]
}

export async function discoverEpicGames({
  platform = process.platform,
  manifestsDir = '',
  manifestDirs = null,
  programData = process.env.ProgramData || process.env.PROGRAMDATA || '',
  readDir = fs.readdirSync,
  readFile = fs.readFileSync,
  exists = fs.existsSync
} = {}) {
  if (platform !== 'win32' && !manifestsDir && !Array.isArray(manifestDirs)) return []
  const dirs = Array.isArray(manifestDirs)
    ? manifestDirs
    : getEpicManifestDirs({ platform, manifestsDir, programData })
  const candidates = new Set()
  for (const dir of dirs) {
    if (!dir) continue
    let entries
    try {
      entries = await readDir(dir)
    } catch {
      continue
    }
    for (const entry of entries || []) {
      const name = typeof entry === 'string' ? entry : entry?.name
      if (!name || !/\.item$/i.test(name)) continue
      let manifest
      try {
        manifest = JSON.parse(String(await readFile(path.join(dir, name), 'utf8')))
      } catch {
        continue
      }
      if (!isEpicPoe1Manifest(manifest)) continue
      const installLocation = path.resolve(String(manifest.InstallLocation).trim())
      candidates.add(installLocation)
    }
  }
  const games = []
  for (const directory of candidates) {
    try {
      games.push(inspectEpicGame(directory, { exists }))
    } catch {
      /* 目录已卸载、损坏或不是 PoE1 Epic 客户端时忽略，页面仍允许手选 */
    }
  }
  return uniqueGames(games)
}
