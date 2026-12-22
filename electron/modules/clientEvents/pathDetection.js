import { execFile } from 'node:child_process'
import { deriveClientLogPath } from './settingsRepository.js'

const DEFAULT_PROCESS_NAMES = Object.freeze([
  'PathOfExile.exe',
  'PathOfExile_x64.exe',
  'PathOfExileSteam.exe',
  'PathOfExile_x64Steam.exe',
  'PathOfExileEGS.exe',
  'PathOfExile_x64EGS.exe',
  'PathOfExile_x64Tencent.exe',
  'PathOfExileTencent.exe',
  'PathOfExile_KG.exe',
  'PathOfExile_x64_KG.exe',
  'PathOfExile_x64KG.exe',
  'PathOfExile_x64Garena.exe',
  'PathOfExileGarena.exe',
  'PathOfExileTW.exe',
  'PathOfExile_x64TW.exe'
])

const SAFE_PROCESS_NAME = /^[A-Za-z0-9._-]{1,120}$/
const DETECT_TIMEOUT_MS = 8000

function normalizeProcessNames(processNames) {
  const source = Array.isArray(processNames) && processNames.length > 0
    ? [...DEFAULT_PROCESS_NAMES, ...processNames]
    : DEFAULT_PROCESS_NAMES
  const seen = new Set()
  const list = []
  for (const entry of source) {
    const clean = String(entry || '').trim()
    if (!SAFE_PROCESS_NAME.test(clean)) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    list.push(clean)
  }
  return list.length > 0 ? list : [...DEFAULT_PROCESS_NAMES]
}

function buildDetectCommand(processNames) {
  const literals = normalizeProcessNames(processNames).map(name => `'${name}'`).join(',')
  return String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$names = @(${literals})
$game = Get-CimInstance Win32_Process | Where-Object { $names -contains $_.Name } | Select-Object -First 1
if (-not $game) { exit 0 }
$executablePath = [string]$game.ExecutablePath
if ([string]::IsNullOrWhiteSpace($executablePath)) {
  $nativeSource = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PoeProcessPath {
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr process);
  public static string Read(int processId) {
    IntPtr process = OpenProcess(0x1000, false, processId);
    if (process == IntPtr.Zero) return "";
    try {
      StringBuilder path = new StringBuilder(32768);
      uint size = (uint)path.Capacity;
      return QueryFullProcessImageName(process, 0, path, ref size) ? path.ToString() : "";
    } finally {
      CloseHandle(process);
    }
  }
}
'@
  try {
    Add-Type -TypeDefinition $nativeSource -ErrorAction Stop
    $executablePath = [PoeProcessPath]::Read([int]$game.ProcessId)
  } catch {
    $executablePath = ''
  }
}
if (-not [string]::IsNullOrWhiteSpace($executablePath)) { [Console]::Out.Write($executablePath) }
`
}

export function detectRunningClientLogPath({
  platform = process.platform,
  execFileImpl = execFile,
  processNames = null,
  timeoutMs = DETECT_TIMEOUT_MS
} = {}) {
  if (platform !== 'win32') return Promise.resolve('')
  const command = buildDetectCommand(processNames)
  const timeout = Math.max(1000, Number(timeoutMs) || DETECT_TIMEOUT_MS)
  return new Promise((resolve) => {
    execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout }, (error, stdout) => {
      resolve(error ? '' : deriveClientLogPath(String(stdout || '').trim()))
    })
  })
}
