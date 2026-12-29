/**
 * Purpose: 为正式包和开发环境解析、探测并描述可用的 Python 运行时。
 * Production: 只允许 process.resourcesPath/python-runtime/python.exe。
 * Development: 显式覆盖 -> 已准备的仓库运行时 -> 满足依赖的系统 Python。
 */

import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(moduleDir, '../../..')
const preparedRuntimePath = path.join(projectRoot, '.runtime', 'python-runtime', 'python.exe')

export function resolveWorktreePreparedRuntimePath(root = projectRoot) {
  try {
    const dotGitPath = path.join(root, '.git')
    if (!fs.statSync(dotGitPath).isFile()) return null
    const raw = fs.readFileSync(dotGitPath, 'utf8')
    const match = raw.match(/^\s*gitdir:\s*(.+?)\s*$/mi)
    if (!match) return null
    const gitDir = path.resolve(root, match[1].trim())
    const commondirPath = path.join(gitDir, 'commondir')
    let commonGitDir = null
    if (fs.existsSync(commondirPath)) {
      const commonRel = fs.readFileSync(commondirPath, 'utf8').trim()
      if (commonRel) commonGitDir = path.resolve(gitDir, commonRel)
    } else if (path.basename(path.dirname(gitDir)).toLowerCase() === 'worktrees') {
      commonGitDir = path.resolve(gitDir, '../..')
    }
    if (!commonGitDir || path.basename(commonGitDir).toLowerCase() !== '.git') return null
    const mainRepoRoot = path.dirname(commonGitDir)
    if (path.resolve(mainRepoRoot).toLowerCase() === path.resolve(root).toLowerCase()) return null
    return path.join(mainRepoRoot, '.runtime', 'python-runtime', 'python.exe')
  } catch {
    return null
  }
}

const worktreePreparedRuntimePath = resolveWorktreePreparedRuntimePath(projectRoot)
const runtimeCache = new Map()
const runtimePending = new Map()
const verifiedRuntimeByMode = new Map()
const manifestModulesCache = new Map()
const execFileAsync = promisify(execFile)

let runtimeContext = {
  isPackaged: false,
  resourcesPath: process.resourcesPath || '',
  env: process.env
}

export function configurePythonRuntime(context = {}) {
  runtimeContext = {
    ...runtimeContext,
    ...context,
    env: context.env || runtimeContext.env || process.env
  }
  runtimeCache.clear()
  runtimePending.clear()
  verifiedRuntimeByMode.clear()
  manifestModulesCache.clear()
}

export function resetPythonRuntimeCache() {
  runtimeCache.clear()
  runtimePending.clear()
  verifiedRuntimeByMode.clear()
  manifestModulesCache.clear()
}

function commonPythonPaths() {
  const paths = [
    'C:\\Python3\\python.exe',
    'C:\\Python39\\python.exe',
    'C:\\Python310\\python.exe',
    'C:\\Python311\\python.exe',
    'C:\\Python312\\python.exe',
    'C:\\Python313\\python.exe',
    'C:\\Python314\\python.exe',
    'C:\\Program Files\\Python3\\python.exe',
    'C:\\Program Files (x86)\\Python3\\python.exe'
  ]
  const userRoot = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python')
  try {
    paths.push(...fs.readdirSync(userRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^Python\d+$/i.test(entry.name))
      .sort((left, right) => right.name.localeCompare(left.name, undefined, { numeric: true }))
      .map((entry) => path.join(userRoot, entry.name, 'python.exe')))
  } catch { /* 用户目录中没有独立 Python */ }
  return [...new Set(paths)]
}

function normalizeOverride(value) {
  const input = String(value || '').trim()
  if (!input) return null
  try {
    if (fs.statSync(input).isDirectory()) return path.join(input, 'python.exe')
  } catch { /* 允许命令名或尚不可访问的显式路径进入统一探测 */ }
  return input
}

function buildProbeScript(modules) {
  return [
    'import json, platform, struct, sys',
    ...modules.map((name) => `import ${name}`),
    'print(json.dumps({"version": platform.python_version(), "bits": struct.calcsize("P") * 8, "executable": sys.executable}))'
  ].join('; ')
}

function resolveExecutablePath(candidatePath, probedExecutable) {
  if (typeof candidatePath === 'string' && path.isAbsolute(candidatePath)) {
    return candidatePath
  }
  const executable = typeof probedExecutable === 'string' ? probedExecutable.trim() : ''
  if (executable && path.isAbsolute(executable)) {
    return path.normalize(executable)
  }
  return candidatePath
}

function probeRuntime(candidate, modules) {
  const probe = buildProbeScript(modules)
  const output = execFileSync(candidate, ['-I', '-c', probe], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const info = JSON.parse(output.trim().split(/\r?\n/).at(-1))
  if (Number(info.bits) !== 64 && runtimeContext.isPackaged) {
    throw new Error(`正式版只支持 x64 Python，当前为 ${info.bits} bit`)
  }
  return info
}

async function probeRuntimeAsync(candidate, modules) {
  const probe = buildProbeScript(modules)
  const { stdout } = await execFileAsync(candidate, ['-I', '-c', probe], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 1024 * 1024
  })
  const info = JSON.parse(String(stdout).trim().split(/\r?\n/).at(-1))
  if (Number(info.bits) !== 64 && runtimeContext.isPackaged) {
    throw new Error(`正式版只支持 x64 Python，当前为 ${info.bits} bit`)
  }
  return info
}

async function commonPythonPathsAsync() {
  const paths = [
    'C:\\Python3\\python.exe',
    'C:\\Python39\\python.exe',
    'C:\\Python310\\python.exe',
    'C:\\Python311\\python.exe',
    'C:\\Python312\\python.exe',
    'C:\\Python313\\python.exe',
    'C:\\Python314\\python.exe',
    'C:\\Program Files\\Python3\\python.exe',
    'C:\\Program Files (x86)\\Python3\\python.exe'
  ]
  const userRoot = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python')
  try {
    const entries = await fs.promises.readdir(userRoot, { withFileTypes: true })
    paths.push(...entries
      .filter((entry) => entry.isDirectory() && /^Python\d+$/i.test(entry.name))
      .sort((left, right) => right.name.localeCompare(left.name, undefined, { numeric: true }))
      .map((entry) => path.join(userRoot, entry.name, 'python.exe')))
  } catch { /* 用户目录中没有独立 Python */ }
  return [...new Set(paths)]
}

async function normalizeOverrideAsync(value) {
  const input = String(value || '').trim()
  if (!input) return null
  try {
    if ((await fs.promises.stat(input)).isDirectory()) return path.join(input, 'python.exe')
  } catch { /* 允许命令名或尚不可访问的显式路径进入统一探测 */ }
  return input
}

function dedupeCandidates(candidates) {
  return candidates.filter((entry, index, all) => (
    all.findIndex((candidate) => candidate.path.toLowerCase() === entry.path.toLowerCase()) === index
  ))
}

function candidateList() {
  const bundled = path.join(runtimeContext.resourcesPath || '', 'python-runtime', 'python.exe')
  if (runtimeContext.isPackaged) return [{ path: bundled, source: 'bundled' }]

  const override = normalizeOverride(runtimeContext.env?.POE_PYTHON_RUNTIME)
  const candidates = [
    override && { path: override, source: 'override' },
    { path: preparedRuntimePath, source: 'prepared' },
    worktreePreparedRuntimePath && { path: worktreePreparedRuntimePath, source: 'prepared' },
    { path: 'python3', source: 'system' },
    { path: 'python', source: 'system' },
    ...commonPythonPaths().map((pythonPath) => ({ path: pythonPath, source: 'system' }))
  ].filter(Boolean)
  return dedupeCandidates(candidates)
}

async function candidateListAsync() {
  const bundled = path.join(runtimeContext.resourcesPath || '', 'python-runtime', 'python.exe')
  if (runtimeContext.isPackaged) return [{ path: bundled, source: 'bundled' }]

  const [override, commonPaths] = await Promise.all([
    normalizeOverrideAsync(runtimeContext.env?.POE_PYTHON_RUNTIME),
    commonPythonPathsAsync()
  ])
  const candidates = [
    override && { path: override, source: 'override' },
    { path: preparedRuntimePath, source: 'prepared' },
    worktreePreparedRuntimePath && { path: worktreePreparedRuntimePath, source: 'prepared' },
    { path: 'python3', source: 'system' },
    { path: 'python', source: 'system' },
    ...commonPaths.map((pythonPath) => ({ path: pythonPath, source: 'system' }))
  ].filter(Boolean)
  return dedupeCandidates(candidates)
}

const CRITICAL_NATIVE_PACKAGE_FILES = Object.freeze({
  cv2: [['cv2.pyd'], ['config.py']],
  onnxruntime: [['capi', 'onnxruntime_pybind11_state.pyd']]
})

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function sitePackageModuleExists(sitePackagesDir, importName) {
  const parts = String(importName || '').trim().split('.').filter(Boolean)
  if (!parts.length) return false
  const targetPath = path.join(sitePackagesDir, ...parts)
  try {
    const stat = fs.statSync(targetPath)
    if (stat.isDirectory()) {
      const requiredFiles = CRITICAL_NATIVE_PACKAGE_FILES[parts.join('.').toLowerCase()]
      if (requiredFiles) {
        return requiredFiles.every((relParts) => isRegularFile(path.join(targetPath, ...relParts)))
      }
      return true
    }
    if (stat.isFile()) return true
  } catch {
    // 目录或同名文件不存在时，继续检查单文件 .py / .pyd 形态
  }
  if (isRegularFile(`${targetPath}.py`)) return true
  const parentDir = parts.length > 1 ? path.join(sitePackagesDir, ...parts.slice(0, -1)) : sitePackagesDir
  const leaf = parts.at(-1).toLowerCase()
  try {
    return fs.readdirSync(parentDir).some((entry) => {
      const lower = entry.toLowerCase()
      return lower === `${leaf}.pyd` || (lower.startsWith(`${leaf}.`) && lower.endsWith('.pyd'))
    })
  } catch {
    return false
  }
}

function readManifestVerifiedModules(pythonExePath) {
  if (!pythonExePath || !path.isAbsolute(pythonExePath)) return null
  const key = pythonExePath.toLowerCase()
  if (manifestModulesCache.has(key)) return manifestModulesCache.get(key)
  let info = null
  try {
    if (!fs.existsSync(pythonExePath)) {
      manifestModulesCache.set(key, null)
      return null
    }
    const runtimeDir = path.dirname(pythonExePath)
    const manifestPath = path.join(runtimeDir, 'runtime-manifest.json')
    const sitePackagesDir = path.join(runtimeDir, 'Lib', 'site-packages')
    if (fs.existsSync(manifestPath) && fs.existsSync(sitePackagesDir)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      if (Array.isArray(manifest?.packages)) {
        const verified = new Set()
        for (const pkg of manifest.packages) {
          const importName = String(pkg?.importName || '').trim()
          if (importName && sitePackageModuleExists(sitePackagesDir, importName)) {
            verified.add(importName)
          }
        }
        info = {
          modules: verified,
          version: String(manifest?.python?.version || ''),
          arch: String(manifest?.arch || '')
        }
      }
    }
  } catch {
    info = null
  }
  manifestModulesCache.set(key, info)
  return info
}

function resolveModulesToProbe(candidate, modules) {
  if (!['bundled', 'prepared'].includes(candidate.source)) {
    return { probeModules: modules, manifestModules: null }
  }
  const manifest = readManifestVerifiedModules(candidate.path)
  if (!manifest) return { probeModules: modules, manifestModules: null }
  const probeModules = modules.filter((name) => !manifest.modules.has(name))
  return { probeModules, manifestModules: manifest.modules }
}

function tryReuseVerifiedRuntime(mode, modules, cacheKey) {
  const verified = verifiedRuntimeByMode.get(mode)
  if (!verified) return null
  if (!modules.every((name) => verified.verifiedModules.has(name))) return null
  const result = {
    ready: true,
    found: true,
    source: verified.source,
    path: verified.path,
    version: verified.version,
    modules,
    error: null
  }
  runtimeCache.set(cacheKey, result)
  return result
}

function recordVerifiedRuntime(mode, candidate, resolvedPath, info, modules, manifestModules) {
  const existing = verifiedRuntimeByMode.get(mode)
  const samePath = existing && existing.path.toLowerCase() === resolvedPath.toLowerCase() && existing.source === candidate.source
  const verifiedModules = samePath ? existing.verifiedModules : new Set()
  for (const name of modules) verifiedModules.add(name)
  if (manifestModules) {
    for (const name of manifestModules) verifiedModules.add(name)
  }
  // 优先保留当前模式首次解析出的最高优先级候选，或为同一路径增量合并已验证模块。
  if (!existing || samePath) {
    verifiedRuntimeByMode.set(mode, {
      source: candidate.source,
      path: resolvedPath,
      version: info.version,
      verifiedModules
    })
  }
}

export function resolvePythonRuntime(requiredModules = []) {
  const modules = [...new Set(requiredModules.map((name) => String(name).trim()).filter(Boolean))].sort()
  const mode = runtimeContext.isPackaged ? 'packaged' : 'development'
  const cacheKey = `${mode}:${modules.join(',')}`
  if (runtimeCache.has(cacheKey)) return runtimeCache.get(cacheKey)
  const reused = tryReuseVerifiedRuntime(mode, modules, cacheKey)
  if (reused) return reused

  const failures = []
  for (const candidate of candidateList()) {
    try {
      const { probeModules, manifestModules } = resolveModulesToProbe(candidate, modules)
      const info = probeRuntime(candidate.path, probeModules)
      const resolvedPath = resolveExecutablePath(candidate.path, info.executable)
      recordVerifiedRuntime(mode, candidate, resolvedPath, info, modules, manifestModules)
      const result = {
        ready: true,
        found: true,
        source: candidate.source,
        path: resolvedPath,
        version: info.version,
        modules,
        error: null
      }
      runtimeCache.set(cacheKey, result)
      return result
    } catch (error) {
      failures.push(`${candidate.source}: ${error?.message || '不可用'}`)
    }
  }

  const source = runtimeContext.isPackaged ? 'bundled' : 'unavailable'
  const result = {
    ready: false,
    found: false,
    source,
    path: null,
    version: null,
    modules,
    error: runtimeContext.isPackaged
      ? '内置 Python 运行时缺失或损坏，请重新安装应用'
      : `未找到满足依赖的 Python 3${failures.length ? `（已检查 ${failures.length} 个候选）` : ''}`
  }
  runtimeCache.set(cacheKey, result)
  return result
}

export function resolvePythonRuntimeAsync(requiredModules = []) {
  const modules = [...new Set(requiredModules.map((name) => String(name).trim()).filter(Boolean))].sort()
  const mode = runtimeContext.isPackaged ? 'packaged' : 'development'
  const cacheKey = `${mode}:${modules.join(',')}`
  if (runtimeCache.has(cacheKey)) return Promise.resolve(runtimeCache.get(cacheKey))
  const reused = tryReuseVerifiedRuntime(mode, modules, cacheKey)
  if (reused) return Promise.resolve(reused)
  if (runtimePending.has(cacheKey)) return runtimePending.get(cacheKey)

  const pending = (async () => {
    const failures = []
    for (const candidate of await candidateListAsync()) {
      try {
        const { probeModules, manifestModules } = resolveModulesToProbe(candidate, modules)
        const info = await probeRuntimeAsync(candidate.path, probeModules)
        const resolvedPath = resolveExecutablePath(candidate.path, info.executable)
        recordVerifiedRuntime(mode, candidate, resolvedPath, info, modules, manifestModules)
        const result = {
          ready: true,
          found: true,
          source: candidate.source,
          path: resolvedPath,
          version: info.version,
          modules,
          error: null
        }
        runtimeCache.set(cacheKey, result)
        return result
      } catch (error) {
        failures.push(`${candidate.source}: ${error?.message || '不可用'}`)
      }
    }

    const source = runtimeContext.isPackaged ? 'bundled' : 'unavailable'
    const result = {
      ready: false,
      found: false,
      source,
      path: null,
      version: null,
      modules,
      error: runtimeContext.isPackaged
        ? '内置 Python 运行时缺失或损坏，请重新安装应用'
        : `未找到满足依赖的 Python 3${failures.length ? `（已检查 ${failures.length} 个候选）` : ''}`
    }
    runtimeCache.set(cacheKey, result)
    return result
  })().finally(() => runtimePending.delete(cacheKey))
  runtimePending.set(cacheKey, pending)
  return pending
}

export const detectPythonPathWithModules = (requiredModules = []) => (
  resolvePythonRuntime(requiredModules).path
)

export const detectPythonPath = () => resolvePythonRuntime().path
