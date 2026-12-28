import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  STEAM_POE_APP_ID,
  assertSteamWritable,
  discoverSteamGames,
  inspectSteamGame,
  probeGameProcesses
} from './steam.js'
import {
  discoverEpicGames,
  inspectEpicGame,
  isEpicDirectoryLayout,
  isPoe2EpicDirectory
} from './epic.js'

const runFile = promisify(execFile)

const STANDALONE_REGISTRY_KEYS = [
  'HKCU\\Software\\GrindingGearGames\\Path of Exile',
  'HKLM\\SOFTWARE\\GrindingGearGames\\Path of Exile',
  'HKLM\\SOFTWARE\\WOW6432Node\\GrindingGearGames\\Path of Exile'
]

const CN_WEGAME_REGISTRY_KEYS = [
  'HKCU\\Software\\Tencent\\流放之路'
]

function buildCnRegistryQueryCommand(key) {
  const registryPath = `Registry::${key.replace(/^HKCU\\/i, 'HKEY_CURRENT_USER\\').replace(/^HKLM\\/i, 'HKEY_LOCAL_MACHINE\\')}`
  const escaped = registryPath.replace(/'/g, "''")
  return `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $p=Get-ItemProperty -LiteralPath '${escaped}' -ErrorAction SilentlyContinue; if($p){ [PSCustomObject]@{ InstallPath=[string]$p.InstallPath; setup_x64=[string]$p.setup_x64 } | ConvertTo-Json -Compress }`
}

function parseCnRegistryStdout(stdout) {
  const candidates = []
  const text = String(stdout || '').trim()
  if (!text) return candidates
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      const rawDir = String(parsed?.InstallPath || '').trim().replace(/^"(.*)"$/, '$1')
      if (rawDir && path.isAbsolute(rawDir)) candidates.push(path.resolve(rawDir))
      const rawExe = String(parsed?.setup_x64 || '').trim().replace(/^"(.*)"$/, '$1')
      if (rawExe && path.isAbsolute(rawExe)) candidates.push(path.resolve(path.dirname(rawExe)))
      return candidates
    } catch { /* 回退到 reg.exe 文本格式解析 */ }
  }
  for (const line of text.split(/\r?\n/)) {
    const installMatch = line.match(/^\s*InstallPath\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i)
    if (installMatch) {
      const rawDir = installMatch[1].trim().replace(/^"(.*)"$/, '$1')
      if (path.isAbsolute(rawDir)) candidates.push(path.resolve(rawDir))
    }
    const setupMatch = line.match(/^\s*setup_x64\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i)
    if (setupMatch) {
      const rawExe = setupMatch[1].trim().replace(/^"(.*)"$/, '$1')
      if (path.isAbsolute(rawExe)) candidates.push(path.resolve(path.dirname(rawExe)))
    }
  }
  return candidates
}

const CN_TENCENT_EXECUTABLES = [
  'PathOfExileTencent.exe',
  'PathOfExile_x64Tencent.exe'
]

const CN_WEGAME_MARKERS = [
  'wegame.ini',
  'TCLS',
  'rail_files',
  'WeGameLauncher',
  'AntiCheatExpert',
  'PathOfExile_x64Base.dll'
]

function isSteamDirectoryLayout(gameRoot, exists) {
  const steamapps = path.resolve(gameRoot, '..', '..')
  if (path.basename(path.dirname(gameRoot)).toLowerCase() === 'common'
    && path.basename(steamapps).toLowerCase() === 'steamapps'
    && exists(path.join(steamapps, `appmanifest_${STEAM_POE_APP_ID}.acf`))) {
    return true
  }
  return exists(path.join(gameRoot, 'PathOfExileSteam.exe')) || exists(path.join(gameRoot, 'PathOfExile_x64Steam.exe'))
}

export function isTencentCnDirectory(gameDirectory, { exists = fs.existsSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) return false
  const gameRoot = path.resolve(gameDirectory)
  if (CN_TENCENT_EXECUTABLES.some(file => exists(path.join(gameRoot, file)))) {
    return true
  }
  const hasWeGameMarker = CN_WEGAME_MARKERS.some(entry => exists(path.join(gameRoot, entry)))
  if (!hasWeGameMarker) return false
  return (
    exists(path.join(gameRoot, 'Bundles2', '_.index.bin'))
    || exists(path.join(gameRoot, 'Content.ggpk'))
    || exists(path.join(gameRoot, 'PathOfExile_x64.exe'))
    || exists(path.join(gameRoot, 'PathOfExile.exe'))
  )
}

/**
 * 识别当前运行或已定位的游戏客户端形态：
 * 同时兼容目录路径字符串 (gameDirectory, opts) 与结构化上下文对象
 * ({ serverId, executablePath, processName, gameDirectory, clientKind }, opts)，
 * 返回严格枚举 'wegame_cn' | 'steam' | 'standalone' | 'epic' | 'unknown'。
 */
export function detectGameClientKind(input = {}, { exists = fs.existsSync } = {}) {
  if (typeof input === 'string') {
    if (!path.isAbsolute(input)) return 'unknown'
    const gameRoot = path.resolve(input)
    if (isTencentCnDirectory(gameRoot, { exists })) return 'wegame_cn'
    if (isPoe2EpicDirectory(gameRoot, { exists })) return 'unknown'
    if (isEpicDirectoryLayout(gameRoot, { exists })) return 'epic'
    if (isSteamDirectoryLayout(gameRoot, exists)) return 'steam'
    if (exists(path.join(gameRoot, 'Content.ggpk'))) return 'standalone'
    if (exists(path.join(gameRoot, 'Bundles2', '_.index.bin'))) return 'steam'
    return 'unknown'
  }
  if (!input || typeof input !== 'object') return 'unknown'

  const {
    serverId = '',
    executablePath = '',
    processName = '',
    gameDirectory = '',
    clientKind = ''
  } = input

  const explicit = String(clientKind || '').trim().toLowerCase()
  if (explicit === 'wegame_cn' || explicit === 'steam' || explicit === 'standalone' || explicit === 'epic') {
    return explicit
  }

  const normalizedServer = String(serverId || '').trim().toLowerCase()
  const rawExe = String(executablePath || '').trim()
  const rawProc = String(processName || '').trim()
  const rawDir = String(gameDirectory || '').trim()
  const exeLower = rawExe.toLowerCase().replace(/\//g, '\\')
  const procLower = (rawProc || (rawExe ? path.win32.basename(rawExe) : '')).toLowerCase()
  const dirLower = rawDir.toLowerCase().replace(/\//g, '\\')

  if (
    procLower.includes('tencent')
    || exeLower.includes('pathofexiletencent')
    || exeLower.includes('\\wegame')
    || exeLower.includes('\\rail_apps\\')
    || exeLower.includes('\\tgp\\')
    || dirLower.includes('\\wegame')
    || dirLower.includes('\\rail_apps\\')
  ) {
    return 'wegame_cn'
  }

  if (
    procLower.includes('pathofexile2')
    || exeLower.includes('pathofexile2')
    || procLower.includes('poe2')
  ) {
    return 'unknown'
  }

  if (
    procLower.includes('pathofexileegs')
    || procLower.includes('pathofexile_x64egs')
    || exeLower.includes('pathofexileegs')
    || exeLower.includes('pathofexile_x64egs')
    || exeLower.includes('\\epic games\\')
    || dirLower.includes('\\epic games\\')
  ) {
    return 'epic'
  }

  if (
    procLower.includes('steam')
    || exeLower.includes('pathofexilesteam')
    || exeLower.includes('pathofexile_x64steam')
    || exeLower.includes('\\steamapps\\common\\')
    || dirLower.includes('\\steamapps\\common\\')
  ) {
    return 'steam'
  }

  const candidateDir = rawDir || (rawExe ? path.dirname(rawExe) : '')
  if (candidateDir && path.isAbsolute(candidateDir)) {
    try {
      if (isTencentCnDirectory(candidateDir, { exists })) {
        return 'wegame_cn'
      }
      if (isPoe2EpicDirectory(candidateDir, { exists })) {
        return 'unknown'
      }
      if (isEpicDirectoryLayout(candidateDir, { exists })) {
        return 'epic'
      }
      if (isSteamDirectoryLayout(candidateDir, exists)) {
        return 'steam'
      }
      if (exists(path.join(candidateDir, 'Content.ggpk'))) {
        return 'standalone'
      }
      if (exists(path.join(candidateDir, 'Bundles2', '_.index.bin'))) {
        return 'steam'
      }
    } catch {
      /* 忽略目录探测异常，回退进程/区服推断 */
    }
  }

  if (/^pathofexile(?:_x64)?\.exe$/i.test(procLower)) {
    if (normalizedServer === 'international') return 'standalone'
    if (normalizedServer === 'cn') return 'wegame_cn'
  }

  if (normalizedServer === 'cn' && (procLower.includes('pathofexile') || exeLower.includes('pathofexile'))) {
    return 'wegame_cn'
  }

  return 'unknown'
}

export function inspectCnGame(gameDirectory, { exists = fs.existsSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) {
    throw new Error('请选择有效的国服客户端安装目录')
  }
  const gameRoot = path.resolve(gameDirectory)
  if (!isTencentCnDirectory(gameRoot, { exists })) {
    throw new Error('所选目录不是有效的国服流放之路客户端目录')
  }
  const indexPath = path.join(gameRoot, 'Bundles2', '_.index.bin')
  const ggpkPath = path.join(gameRoot, 'Content.ggpk')
  const hasIndex = exists(indexPath)
  const hasGgpk = exists(ggpkPath)
  if (!hasIndex && !hasGgpk) {
    throw new Error('国服客户端目录缺少 Bundles2/_.index.bin 或 Content.ggpk')
  }
  const exeCandidates = [
    path.join(gameRoot, 'PathOfExile_x64.exe'),
    path.join(gameRoot, 'PathOfExile_x64Tencent.exe'),
    path.join(gameRoot, 'PathOfExileTencent.exe'),
    path.join(gameRoot, 'PathOfExile.exe')
  ]
  const executablePath = exeCandidates.find(candidate => exists(candidate)) || ''
  return {
    clientKind: 'wegame_cn',
    gameDirectory: gameRoot,
    indexPath: hasIndex ? indexPath : '',
    ggpkPath: hasGgpk ? ggpkPath : '',
    executablePath
  }
}

export async function discoverCnGames({
  platform = process.platform,
  execFileImpl = runFile,
  exists = fs.existsSync
} = {}) {
  if (platform !== 'win32') return []
  const candidates = new Set()
  for (const key of CN_WEGAME_REGISTRY_KEYS) {
    try {
      // 使用 PowerShell 强制 UTF-8 输出，避免中文注册表路径在 GBK 控制台下经 reg.exe 乱码
      const command = buildCnRegistryQueryCommand(key)
      const { stdout } = await execFileImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        { windowsHide: true, timeout: 5000, encoding: 'utf8' }
      )
      for (const dir of parseCnRegistryStdout(stdout)) {
        candidates.add(dir)
      }
    } catch { /* 注册表键不存在或无权限时静默跳过 */ }
  }
  const games = []
  for (const directory of candidates) {
    try {
      games.push(inspectCnGame(directory, { exists }))
    } catch { /* 目录已卸载或结构不匹配时忽略 */ }
  }
  return [...new Map(games.map(game => [game.gameDirectory.toLowerCase(), game])).values()]
}

export function inspectStandaloneGame(gameDirectory, { exists = fs.existsSync, stat = fs.statSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) {
    throw new Error('请选择有效的国际服官网独立客户端安装目录')
  }
  const gameRoot = path.resolve(gameDirectory)
  if (isTencentCnDirectory(gameRoot, { exists })) {
    throw new Error('所选目录为国服客户端，游戏汉化仅支持国际服客户端')
  }
  if (isPoe2EpicDirectory(gameRoot, { exists })) {
    throw new Error('所选目录为流放之路 2 客户端，游戏汉化仅支持流放之路 1 国际服客户端')
  }
  if (isSteamDirectoryLayout(gameRoot, exists)) {
    throw new Error('所选目录为 Steam 国际服客户端，请按 Steam 模式检测')
  }
  if (isEpicDirectoryLayout(gameRoot, { exists })) {
    throw new Error('所选目录为 Epic 国际服客户端，请按 Epic 版模式检测')
  }
  const ggpkPath = path.join(gameRoot, 'Content.ggpk')
  if (!exists(ggpkPath)) throw new Error('官网独立客户端目录缺少 Content.ggpk')
  let ggpkStat
  try {
    ggpkStat = stat(ggpkPath)
  } catch {
    throw new Error('无法读取官网独立客户端 Content.ggpk 状态')
  }
  if (!ggpkStat.isFile()) throw new Error('官网独立客户端 Content.ggpk 不是有效文件')
  const primaryExe = path.join(gameRoot, 'PathOfExile.exe')
  const fallbackExe = path.join(gameRoot, 'PathOfExile_x64.exe')
  const executablePath = exists(primaryExe) ? primaryExe : exists(fallbackExe) ? fallbackExe : ''
  if (!executablePath) throw new Error('官网独立客户端缺少 PathOfExile.exe')
  return {
    clientKind: 'standalone',
    gameDirectory: gameRoot,
    ggpkPath,
    executablePath,
    buildId: null
  }
}

export function inspectGameClient(gameDirectory, { readFile = fs.readFileSync, exists = fs.existsSync, stat = fs.statSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) {
    throw new Error('请选择有效的国际服游戏安装目录（Steam、Epic 或官网独立客户端）')
  }
  const gameRoot = path.resolve(gameDirectory)
  if (isTencentCnDirectory(gameRoot, { exists })) {
    throw new Error('所选目录为国服客户端，游戏汉化仅支持国际服客户端')
  }
  if (isPoe2EpicDirectory(gameRoot, { exists })) {
    throw new Error('所选目录为流放之路 2 客户端，游戏汉化仅支持流放之路 1 国际服客户端')
  }
  if (isEpicDirectoryLayout(gameRoot, { exists })) {
    return inspectEpicGame(gameRoot, { exists })
  }
  if (isSteamDirectoryLayout(gameRoot, exists)) {
    return { clientKind: 'steam', ...inspectSteamGame(gameRoot, { readFile, exists }) }
  }
  if (exists(path.join(gameRoot, 'Content.ggpk'))) {
    return inspectStandaloneGame(gameRoot, { exists, stat })
  }
  if (exists(path.join(gameRoot, 'Bundles2', '_.index.bin'))) {
    return { clientKind: 'steam', ...inspectSteamGame(gameRoot, { readFile, exists }) }
  }
  throw new Error('未在所选目录找到有效的 Steam/Epic 国际服（Bundles2/_.index.bin）或官网独立客户端（Content.ggpk）')
}

export async function discoverStandaloneGames({
  platform = process.platform,
  execFileImpl = runFile,
  exists = fs.existsSync,
  stat = fs.statSync
} = {}) {
  if (platform !== 'win32') return []
  const candidates = new Set()
  for (const key of STANDALONE_REGISTRY_KEYS) {
    try {
      const { stdout } = await execFileImpl('reg.exe', ['query', key], { windowsHide: true, timeout: 5000 })
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const match = line.match(/^\s*InstallLocation\s+REG_SZ\s+(.+?)\s*$/i)
        if (match) candidates.add(path.resolve(match[1]))
      }
    } catch { /* 另一注册表路径可能存在 */ }
  }
  const games = []
  for (const directory of candidates) {
    try {
      games.push(inspectStandaloneGame(directory, { exists, stat }))
    } catch { /* 目录已卸载或损坏时忽略，页面仍允许手选 */ }
  }
  return [...new Map(games.map(game => [game.gameDirectory.toLowerCase(), game])).values()]
}

export async function discoverGameClients(options = {}) {
  const [steamGames, standaloneGames, epicGames] = await Promise.all([
    discoverSteamGames(options),
    discoverStandaloneGames(options),
    discoverEpicGames(options)
  ])
  const merged = [
    ...steamGames.map(game => ({ clientKind: 'steam', ...game })),
    ...standaloneGames,
    ...epicGames
  ]
  return [...new Map(merged.map(game => [game.gameDirectory.toLowerCase(), game])).values()]
}

export async function probeStandaloneBlockingProcesses({ execFileImpl = runFile } = {}) {
  try {
    const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $items=@(Get-Process -Name 'PathOfExile*','PackCheck' -ErrorAction SilentlyContinue | Select-Object @{Name='Name';Expression={$_.ProcessName+'.exe'}},@{Name='ProcessId';Expression={$_.Id}}); ConvertTo-Json -InputObject $items -Compress"
    const { stdout } = await execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 10000 })
    const items = JSON.parse(stdout)
    if (!Array.isArray(items) || items.some(item => !Number.isInteger(item?.ProcessId) || !/^(?:PathOfExile.*|PackCheck)\.exe$/i.test(item?.Name || ''))) return null
    return items.map(item => item.ProcessId)
  } catch { return null }
}

export async function assertGameClientWritable(gameDirectory, {
  platform = process.platform,
  processProbe = probeGameProcesses,
  standaloneProcessProbe = null,
  inspect = inspectGameClient,
  exists = fs.existsSync
} = {}) {
  if (platform !== 'win32') throw new Error('游戏汉化仅支持 Windows x64 国际服客户端')
  const game = inspect(gameDirectory)
  if (game.clientKind === 'epic') {
    const processes = await processProbe()
    if (!Array.isArray(processes)) throw new Error('无法确认游戏进程状态，请重试；未修改游戏文件')
    if (processes.length) throw new Error('请先完全退出流放之路再应用或还原汉化')
    return game
  }
  if (game.clientKind !== 'standalone') {
    const verified = await assertSteamWritable(game.gameDirectory, {
      platform,
      processProbe,
      inspect: () => game,
      exists
    })
    return { clientKind: 'steam', ...verified }
  }
  const probe = standaloneProcessProbe || (processProbe !== probeGameProcesses ? processProbe : probeStandaloneBlockingProcesses)
  const processes = await probe()
  if (!Array.isArray(processes)) throw new Error('无法确认游戏或修复工具进程状态，请重试；未修改游戏文件')
  if (processes.length) throw new Error('请先完全退出流放之路（及 PackCheck）再应用或还原汉化')
  return game
}
