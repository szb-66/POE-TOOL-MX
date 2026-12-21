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

const runFile = promisify(execFile)

const STANDALONE_REGISTRY_KEYS = [
  'HKCU\\Software\\GrindingGearGames\\Path of Exile',
  'HKLM\\SOFTWARE\\GrindingGearGames\\Path of Exile',
  'HKLM\\SOFTWARE\\WOW6432Node\\GrindingGearGames\\Path of Exile'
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

export function inspectStandaloneGame(gameDirectory, { exists = fs.existsSync, stat = fs.statSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) {
    throw new Error('请选择有效的国际服官网独立客户端安装目录')
  }
  const gameRoot = path.resolve(gameDirectory)
  if (isSteamDirectoryLayout(gameRoot, exists)) {
    throw new Error('所选目录为 Steam 国际服客户端，请按 Steam 模式检测')
  }
  if (exists(path.join(gameRoot, 'PathOfExileTencent.exe')) || exists(path.join(gameRoot, 'PathOfExile_x64Tencent.exe'))) {
    throw new Error('所选目录为国服客户端，游戏汉化仅支持国际服客户端')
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
    throw new Error('请选择有效的国际服游戏安装目录（Steam 或官网独立客户端）')
  }
  const gameRoot = path.resolve(gameDirectory)
  if (isSteamDirectoryLayout(gameRoot, exists)) {
    return { clientKind: 'steam', ...inspectSteamGame(gameRoot, { readFile, exists }) }
  }
  if (exists(path.join(gameRoot, 'Content.ggpk'))) {
    return inspectStandaloneGame(gameRoot, { exists, stat })
  }
  if (exists(path.join(gameRoot, 'Bundles2', '_.index.bin'))) {
    return { clientKind: 'steam', ...inspectSteamGame(gameRoot, { readFile, exists }) }
  }
  throw new Error('未在所选目录找到有效的 Steam 国际服（Bundles2/_.index.bin）或官网独立客户端（Content.ggpk）')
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
  const [steamGames, standaloneGames] = await Promise.all([
    discoverSteamGames(options),
    discoverStandaloneGames(options)
  ])
  const merged = [
    ...steamGames.map(game => ({ clientKind: 'steam', ...game })),
    ...standaloneGames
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
