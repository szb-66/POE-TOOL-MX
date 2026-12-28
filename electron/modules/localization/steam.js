import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { detectClientProcessSessions } from '../clientEvents/processDetection.js'

const runFile = promisify(execFile)
export const STEAM_POE_APP_ID = '238960'
const TASKLIST_NO_TASKS_RE = /^(?:INFO|INFORMATION|INFORMACIÓN|信息|資訊|情報|정보)\s*[:：]/i
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true })

export function parseValveKeyValues(text) {
  const tokens = String(text).match(/"(?:\\.|[^"\\])*"|[{}]/g) || []
  let position = 0
  const unquote = token => token.slice(1, -1).replace(/\\([\\"])/g, '$1')
  const read = nested => {
    const result = Object.create(null)
    while (position < tokens.length) {
      const key = tokens[position++]
      if (key === '}') { if (!nested) throw new Error('Steam 清单结构无效'); return result }
      if (!key.startsWith('"')) throw new Error('Steam 清单键无效')
      const value = tokens[position++]
      if (!value || value === '}') throw new Error('Steam 清单值缺失')
      result[unquote(key)] = value === '{' ? read(true) : unquote(value)
    }
    if (nested) throw new Error('Steam 清单未闭合')
    return result
  }
  return read(false)
}

export function inspectSteamGame(gameDirectory, { readFile = fs.readFileSync, exists = fs.existsSync } = {}) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) throw new Error('请选择有效的 Steam 游戏安装目录')
  const gameRoot = path.resolve(gameDirectory)
  const steamapps = path.resolve(gameRoot, '..', '..')
  if (path.basename(path.dirname(gameRoot)).toLowerCase() !== 'common' || path.basename(steamapps).toLowerCase() !== 'steamapps') throw new Error('请选择 Steam steamapps/common 下的 Path of Exile 安装目录')
  const manifestPath = path.join(steamapps, `appmanifest_${STEAM_POE_APP_ID}.acf`)
  const app = parseValveKeyValues(readFile(manifestPath, 'utf8')).AppState
  if (!app || app.appid !== STEAM_POE_APP_ID || !app.installdir || path.resolve(steamapps, 'common', app.installdir).toLowerCase() !== gameRoot.toLowerCase()) throw new Error('该目录与 Steam 的流放之路安装清单不一致')
  if (!/^\d+$/.test(app.buildid || '')) throw new Error('无法确定 Steam 游戏版本')
  const indexPath = path.join(gameRoot, 'Bundles2', '_.index.bin')
  if (!exists(indexPath) || !exists(path.join(gameRoot, 'PathOfExileSteam.exe'))) throw new Error('Steam 国际服游戏资源不完整')
  return { clientKind: 'steam', gameDirectory: gameRoot, indexPath, manifestPath, buildId: app.buildid, stateFlags: Number(app.StateFlags), appId: STEAM_POE_APP_ID }
}

export async function discoverSteamGames({ platform = process.platform, execFileImpl = runFile, exists = fs.existsSync, readFile = fs.readFileSync } = {}) {
  if (platform !== 'win32') return []
  const roots = new Set()
  for (const key of ['HKCU\\Software\\Valve\\Steam', 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam']) {
    try {
      const { stdout } = await execFileImpl('reg.exe', ['query', key], { windowsHide: true, timeout: 5000 })
      for (const line of stdout.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:SteamPath|InstallPath)\s+REG_SZ\s+(.+?)\s*$/i)
        if (match) roots.add(path.resolve(match[1]))
      }
    } catch { /* 另一注册表位置可能仍有效 */ }
  }
  const libraries = new Set(roots)
  for (const root of roots) {
    try {
      const folders = parseValveKeyValues(readFile(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8')).libraryfolders
      for (const folder of Object.values(folders || {})) if (folder?.path) libraries.add(path.resolve(folder.path))
    } catch { /* 单个库配置失败，不推断未知目录 */ }
  }
  const games = []
  for (const library of libraries) {
    try {
      const file = path.join(library, 'steamapps', `appmanifest_${STEAM_POE_APP_ID}.acf`)
      if (!exists(file)) continue
      const app = parseValveKeyValues(readFile(file, 'utf8')).AppState
      games.push(inspectSteamGame(path.join(library, 'steamapps', 'common', app.installdir), { readFile, exists }))
    } catch { /* 页面仍允许用户明确选择并显示扫描错误 */ }
  }
  return [...new Map(games.map(game => [game.gameDirectory.toLowerCase(), game])).values()]
}

function isTargetPoe1ExecutableName(name) {
  const folded = String(name || '').trim().toLowerCase()
  if (!/^pathofexile.*\.exe$/i.test(folded)) return false
  if (folded.startsWith('pathofexile2') || folded.includes('pathofexile_2')) return false
  return true
}

function extractGamePidsFromSessions(sessions) {
  if (!Array.isArray(sessions)) return null
  const pids = []
  const seen = new Set()
  for (const entry of sessions) {
    const pid = typeof entry === 'number' ? entry : entry?.id
    if (!Number.isSafeInteger(pid) || pid <= 0) return null
    if (!seen.has(pid)) {
      seen.add(pid)
      pids.push(pid)
    }
  }
  return pids
}

function decodeWithEncoding(bytes, encoding) {
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(bytes)
  } catch {
    return null
  }
}

export function decodeTasklistStdout(stdout) {
  if (typeof stdout === 'string') return stdout
  if (!stdout || !(Buffer.isBuffer(stdout) || stdout instanceof Uint8Array)) {
    return String(stdout ?? '')
  }
  const bytes = Buffer.isBuffer(stdout)
    ? stdout
    : Buffer.from(stdout.buffer, stdout.byteOffset, stdout.byteLength)
  try {
    return UTF8_STRICT_DECODER.decode(bytes)
  } catch {
    const gbText = decodeWithEncoding(bytes, 'gb18030')
    if (gbText !== null) {
      const firstLine = gbText.trim().split(/\r?\n/)[0]?.trim() || ''
      if (!firstLine || firstLine.startsWith('"') || TASKLIST_NO_TASKS_RE.test(firstLine)) {
        return gbText
      }
      const big5Text = decodeWithEncoding(bytes, 'big5')
      if (big5Text !== null) {
        const big5First = big5Text.trim().split(/\r?\n/)[0]?.trim() || ''
        if (TASKLIST_NO_TASKS_RE.test(big5First)) return big5Text
      }
      return gbText
    }
    return decodeWithEncoding(bytes, 'big5') ?? bytes.toString('utf8')
  }
}

function parseTasklistText(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return []
  const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.length) return []
  if (lines.length === 1 && !lines[0].startsWith('"')) {
    return TASKLIST_NO_TASKS_RE.test(lines[0]) ? [] : null
  }
  const pids = []
  const seen = new Set()
  for (const line of lines) {
    const match = line.match(/^"([^"]+\.exe)","(\d+)"(?:,|$)/i)
    if (!match) return null
    const exeName = match[1]
    if (!/^PathOfExile.*\.exe$/i.test(exeName)) return null
    if (!isTargetPoe1ExecutableName(exeName)) continue
    const pid = Number(match[2])
    if (!Number.isSafeInteger(pid) || pid <= 0) return null
    if (!seen.has(pid)) {
      seen.add(pid)
      pids.push(pid)
    }
  }
  return pids
}

export function parseTasklistGameProcesses(stdout) {
  const primary = parseTasklistText(decodeTasklistStdout(stdout))
  if (primary !== null) return primary
  if (Buffer.isBuffer(stdout) || stdout instanceof Uint8Array) {
    const bytes = Buffer.isBuffer(stdout)
      ? stdout
      : Buffer.from(stdout.buffer, stdout.byteOffset, stdout.byteLength)
    if (bytes.some(byte => byte >= 0x80)) {
      for (const encoding of ['gb18030', 'big5']) {
        const decoded = decodeWithEncoding(bytes, encoding)
        if (decoded !== null) {
          const parsed = parseTasklistText(decoded)
          if (parsed !== null) return parsed
        }
      }
    }
  }
  return null
}

export async function probeGameProcesses({
  platform = process.platform,
  probeClient = null,
  detectSessionsImpl = null,
  execFileImpl = null,
  pythonPath = '',
  scriptPath = ''
} = {}) {
  if (platform !== 'win32') return null
  // 1. 优先复用常驻轻量 Win32 进程探针（CreateToolhelp32Snapshot，零子进程创建、零 PowerShell）
  if (probeClient && typeof probeClient.detectSessions === 'function') {
    try {
      const pids = extractGamePidsFromSessions(await probeClient.detectSessions())
      if (pids) return pids
    } catch { /* 常驻探针暂不可用时降级至下方轻量原生 tasklist 兜底 */ }
  } else if (typeof detectSessionsImpl === 'function' || !execFileImpl) {
    // 2. 无常驻探针时优先尝试轻量单次 Python Win32 探针（零 PowerShell）
    try {
      const sessions = typeof detectSessionsImpl === 'function'
        ? await detectSessionsImpl()
        : await detectClientProcessSessions({ platform, pythonPath, scriptPath })
      const pids = extractGamePidsFromSessions(sessions)
      if (pids) return pids
    } catch { /* Python 不可用时降级至轻量原生 tasklist 兜底 */ }
  }
  // 3. 原生 tasklist.exe 轻量兜底（零 PowerShell、零 .NET CLR 启动；buffer 读取兼容 CP936/GBK 与 UTF-8）
  try {
    const run = execFileImpl || runFile
    const { stdout } = await run(
      'tasklist.exe',
      ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq PathOfExile*'],
      { windowsHide: true, timeout: 5000, encoding: 'buffer' }
    )
    return parseTasklistGameProcesses(stdout)
  } catch { return null }
}

export async function assertSteamWritable(gameDirectory, { platform = process.platform, processProbe = probeGameProcesses, inspect = inspectSteamGame, exists = fs.existsSync } = {}) {
  if (platform !== 'win32') throw new Error('游戏汉化仅支持 Windows x64 Steam 国际服')
  const game = inspect(gameDirectory)
  const processes = await processProbe()
  if (!Array.isArray(processes)) throw new Error('无法确认游戏进程状态，请重试；未修改游戏文件')
  if (processes.length) throw new Error('请先完全退出流放之路再应用或还原汉化')
  if (game.stateFlags !== 4) throw new Error('Steam 正在更新、验证或游戏安装状态不明，请等待完成')
  const steamapps = path.dirname(game.manifestPath)
  if (exists(path.join(steamapps, 'downloading', STEAM_POE_APP_ID)) || exists(path.join(steamapps, 'temp', STEAM_POE_APP_ID))) throw new Error('检测到 Steam 更新暂存目录，请等待更新完成')
  return game
}
