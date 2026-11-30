/**
 * Purpose: 文件监听模块，监听 Python 脚本写入的物品信息和结果文件
 * Inputs: config (object) - 物品匹配配置
 * Outputs: 触发 'fileChanged' 和 'resultFileChanged' 事件
 * Preconditions: 临时目录可写
 * Edge cases: 文件不存在时自动创建；瞬时 EBUSY/读取失败时优雅忽略不崩溃
 * Errors: 文件操作失败时记录或发射 fileError，不抛出未捕获异常
 */

import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'

// 文件通信路径（不在此处执行同步 mkdirSync 副作用）
const defaultTempDir = path.join(os.tmpdir(), 'exile-helper')

export function decodeItemInfoRequest(content) {
  const data = JSON.parse(content)
  return {
    clipboard: typeof data.clipboard === 'string' ? data.clipboard : '',
    requestId: Number.isSafeInteger(data.requestId) ? data.requestId : null
  }
}

export function attachParseRequestId(result, requestId) {
  return requestId === null ? result : { ...result, requestId }
}

export class FileWatcher extends EventEmitter {
  constructor(directory = defaultTempDir) {
    super()
    this.fileWatcher = null
    this.resultFileWatcher = null
    this.currentConfig = null
    this.resultDebounceTimer = null
    this.itemDebounceTimer = null
    this.watchGeneration = 0
    this.configureDirectory(directory)
  }

  configureDirectory(directory) {
    if (this.fileWatcher || this.resultFileWatcher) throw new Error('更改文件通信目录前必须停止监听')
    this.directory = path.resolve(directory)
  }

  ensureDirectory() {
    fs.mkdirSync(this.directory, { recursive: true })
  }

  startFileWatcher(config) {
    const { itemInfoFile, itemInfoResultFile } = this.getFilePaths()
    // 停止旧的监听器
    this.stopFileWatcher()

    const generation = ++this.watchGeneration
    // 在停止监听器后重新设置配置（因为 stopFileWatcher 会清空 currentConfig）
    this.currentConfig = config

    // 按需创建通信目录与初始文件
    try {
      this.ensureDirectory()
      if (!fs.existsSync(itemInfoFile)) {
        fs.writeFileSync(itemInfoFile, JSON.stringify({ clipboard: '' }), 'utf8')
      }
      if (!fs.existsSync(itemInfoResultFile)) {
        fs.writeFileSync(itemInfoResultFile, '{}', 'utf8')
      }
    } catch (error) {
      this.emit('fileError', error)
    }

    // 监听结果文件变化（用于物品解析和地图统计快照，不承担逐次通货计数）
    try {
      let lastContent = ''
      let lastModified = 0
      this.resultFileWatcher = fs.watch(itemInfoResultFile, { persistent: false }, (eventType) => {
        if (eventType !== 'change') return
        if (this.resultDebounceTimer) clearTimeout(this.resultDebounceTimer)
        this.resultDebounceTimer = setTimeout(async () => {
          this.resultDebounceTimer = null
          if (generation !== this.watchGeneration) return
          try {
            const stats = await fs.promises.stat(itemInfoResultFile)
            if (generation !== this.watchGeneration) return
            if (stats.mtimeMs <= lastModified) return
            lastModified = stats.mtimeMs

            const content = await fs.promises.readFile(itemInfoResultFile, 'utf8')
            if (generation !== this.watchGeneration) return
            if (!content || content.trim() === '') return
            if (content === lastContent) return
            lastContent = content

            let result
            try {
              result = JSON.parse(content)
            } catch {
              // 忽略写入中间态造成的 JSON 解析错误
              return
            }
            this.emit('resultFileChanged', result, this.currentConfig)
          } catch (error) {
            // 文件瞬时占用（EBUSY/EPERM）或不存在（ENOENT）时安全跳过，避免未捕获异常崩溃
            if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) {
              this.emit('fileError', error)
            }
          }
        }, 20)
        this.resultDebounceTimer.unref?.()
      })
      this.resultFileWatcher.on('error', (error) => {
        if (generation !== this.watchGeneration) return
        this.emit('fileError', error)
      })
    } catch (error) {
      this.emit('fileError', error)
    }

    // 监听剪切板文件变化
    try {
      this.fileWatcher = fs.watch(itemInfoFile, { persistent: false }, (eventType) => {
        if (eventType !== 'change') return
        if (this.itemDebounceTimer) clearTimeout(this.itemDebounceTimer)
        this.itemDebounceTimer = setTimeout(async () => {
          this.itemDebounceTimer = null
          if (generation !== this.watchGeneration) return
          try {
            const content = await fs.promises.readFile(itemInfoFile, 'utf8')
            if (generation !== this.watchGeneration) return
            const request = decodeItemInfoRequest(content)
            this.emit('fileChanged', request.clipboard, this.currentConfig, request.requestId)
          } catch (error) {
            if (generation !== this.watchGeneration) return
            this.emit('fileError', error)
          }
        }, 10)
        this.itemDebounceTimer.unref?.()
      })
      this.fileWatcher.on('error', (error) => {
        if (generation !== this.watchGeneration) return
        this.emit('fileError', error)
      })
    } catch (error) {
      this.emit('fileError', error)
    }
  }

  stopFileWatcher() {
    this.watchGeneration += 1
    if (this.resultDebounceTimer) {
      clearTimeout(this.resultDebounceTimer)
      this.resultDebounceTimer = null
    }
    if (this.itemDebounceTimer) {
      clearTimeout(this.itemDebounceTimer)
      this.itemDebounceTimer = null
    }
    if (this.fileWatcher) {
      try { this.fileWatcher.close() } catch { /* FSWatcher 可能已因目录异常提前关闭 */ }
      this.fileWatcher = null
    }
    if (this.resultFileWatcher) {
      try { this.resultFileWatcher.close() } catch { /* FSWatcher 可能已因目录异常提前关闭 */ }
      this.resultFileWatcher = null
    }
    this.currentConfig = null
  }

  getCurrentConfig() {
    return this.currentConfig
  }

  getFilePaths() {
    const tempDir = this.directory
    return {
      itemInfoFile: path.join(tempDir, 'item_info.txt'),
      itemInfoResultFile: path.join(tempDir, 'item_info_result.json'),
      tempDir
    }
  }
}

export const fileWatcher = new FileWatcher()
