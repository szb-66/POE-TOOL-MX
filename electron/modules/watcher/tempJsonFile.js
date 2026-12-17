/**
 * Purpose: 为主进程与 Python 子进程通信提供统一的同步安全 JSON 写入工具。
 * Inputs: 目标文件路径（或 fileWatcher + 文件名）、可序列化数据对象及可选写入选项。
 * Outputs: 成功写入后的目标文件绝对路径。
 * Preconditions: 目标路径所在卷可写；传入 data 可被 JSON.stringify 序列化。
 * Edge cases:
 *   1) 全新冷启动临时目录尚不存在时自动递归建目录；
 *   2) 运行中途临时目录被清理工具删除后再次写入时自动重建目录；
 *   3) 同目录随机后缀临时文件 + 原子 renameSync，避免并发写入撞名或读到半截 JSON；
 *   4) Windows 瞬时文件锁（EPERM/EBUSY/EACCES）触发短退避重试，仍被占用时降级直接覆写，并始终清理残留 .tmp 文件。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const WINDOWS_LOCK_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const DEFAULT_RENAME_RETRY_DELAYS_MS = Object.freeze([15, 30, 50])

let sleepBuffer = null
function sleepSync(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return
  try {
    if (!sleepBuffer && typeof SharedArrayBuffer === 'function' && typeof Atomics?.wait === 'function') {
      sleepBuffer = new Int32Array(new SharedArrayBuffer(4))
    }
    if (sleepBuffer) {
      Atomics.wait(sleepBuffer, 0, 0, ms)
    }
  } catch {
    // 某些受限运行时不支持 SharedArrayBuffer / Atomics.wait，跳过等待直接重试
  }
}

function cleanupTempFile(fileSystem, tempPath) {
  if (!tempPath) return
  try {
    if (typeof fileSystem.unlinkSync === 'function') {
      fileSystem.unlinkSync(tempPath)
      return
    }
  } catch {
    // 忽略文件已不存在或已被替换
  }
  try {
    if (typeof fileSystem.rmSync === 'function') {
      fileSystem.rmSync(tempPath, { force: true })
    }
  } catch {
    // 忽略兜底清理失败
  }
}

function createTempPath(filePath) {
  const suffix = crypto.randomBytes(4).toString('hex')
  return `${filePath}.${process.pid}.${Date.now()}.${suffix}.tmp`
}

export function writeJsonFileSyncSafe(filePath, data, options = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('JSON 写入目标路径无效')
  }
  const {
    spaces = 2,
    fileSystem = fs,
    retryDelaysMs = DEFAULT_RENAME_RETRY_DELAYS_MS
  } = options

  const serialized = JSON.stringify(data, null, spaces)
  if (typeof serialized !== 'string') {
    throw new Error('JSON 写入内容无法序列化')
  }

  const dir = path.dirname(filePath)
  fileSystem.mkdirSync?.(dir, { recursive: true })

  // 兼容仅提供 mkdirSync/writeFileSync 的轻量测试 mock
  if (typeof fileSystem.renameSync !== 'function') {
    fileSystem.writeFileSync(filePath, serialized, 'utf8')
    return filePath
  }

  const tempPath = createTempPath(filePath)
  let renamed = false
  try {
    fileSystem.writeFileSync(tempPath, serialized, 'utf8')
    const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : DEFAULT_RENAME_RETRY_DELAYS_MS
    let lastError = null
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        fileSystem.renameSync(tempPath, filePath)
        renamed = true
        return filePath
      } catch (error) {
        lastError = error
        const code = String(error?.code || '')
        if (!WINDOWS_LOCK_ERROR_CODES.has(code)) {
          throw error
        }
        if (attempt < delays.length) {
          sleepSync(delays[attempt])
        }
      }
    }

    // Windows 下目标文件被只读句柄瞬时占用导致 rename 持续返回 EPERM/EBUSY/EACCES 时，
    // 确保目录存在并降级为原地覆写，避免配置更新失败。
    if (lastError && WINDOWS_LOCK_ERROR_CODES.has(String(lastError.code || ''))) {
      fileSystem.mkdirSync?.(dir, { recursive: true })
      fileSystem.writeFileSync(filePath, serialized, 'utf8')
      return filePath
    }
    throw lastError
  } finally {
    if (!renamed) {
      cleanupTempFile(fileSystem, tempPath)
    }
  }
}

export function writeTempJsonSync(fileWatcher, filename, data, options = {}) {
  const tempDir = fileWatcher?.getFilePaths?.()?.tempDir
  if (typeof tempDir !== 'string' || !tempDir.trim()) {
    throw new Error(options.missingDirMessage || '临时目录不可用')
  }
  if (typeof filename !== 'string' || !filename.trim()) {
    throw new Error('临时配置文件名无效')
  }
  const targetPath = path.join(tempDir, filename)
  return writeJsonFileSyncSafe(targetPath, data, options)
}
