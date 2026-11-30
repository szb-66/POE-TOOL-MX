/**
 * Purpose: 统一 Python 子进程的 EVENT 行流解析、有界日志尾部缓存与进程树安全终止。
 */

import { stopPythonProcess } from './process.js'

export const DEFAULT_MAX_EVENT_LINE_BYTES = 1024 * 1024
export const DEFAULT_MAX_TAIL_BYTES = 64 * 1024

/**
 * 固定上限的尾部字符串环形缓存，防止长运行子进程 stdout/stderr 无限增长导致 OOM。
 */
export function createTailBuffer(maxBytes = DEFAULT_MAX_TAIL_BYTES) {
  const limit = Math.max(256, Math.floor(Number(maxBytes) || DEFAULT_MAX_TAIL_BYTES))
  let value = ''
  return {
    append(chunk) {
      if (chunk == null) return value
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      if (!text) return value
      if (Buffer.byteLength(text, 'utf8') >= limit) {
        const buf = Buffer.from(text, 'utf8')
        value = buf.subarray(buf.length - limit).toString('utf8')
        return value
      }
      const next = value + text
      if (Buffer.byteLength(next, 'utf8') <= limit) {
        value = next
        return value
      }
      const buf = Buffer.from(next, 'utf8')
      value = buf.subarray(buf.length - limit).toString('utf8')
      return value
    },
    toString() {
      return value
    },
    clear() {
      value = ''
    }
  }
}

/**
 * 统一解析以 `EVENT <json>` 开头的行流，带单行最大字节上限保护。
 */
export function createEventLineParser(
  onEvent,
  onLog = () => {},
  {
    prefix = 'EVENT ',
    maxLineBytes = DEFAULT_MAX_EVENT_LINE_BYTES,
    onLine = null,
    onInvalidEvent = null
  } = {}
) {
  const maxBytes = Math.max(1024, Math.floor(Number(maxLineBytes) || DEFAULT_MAX_EVENT_LINE_BYTES))
  let buffer = ''
  let discardingOversizedLine = false

  const handleCompleteLine = (line) => {
    if (onLine && onLine(line) === true) return
    if (!line.startsWith(prefix)) {
      if (line.trim()) onLog(line)
      return
    }
    try {
      onEvent(JSON.parse(line.slice(prefix.length)))
    } catch {
      if (onInvalidEvent) onInvalidEvent(line)
      else onLog(line)
    }
  }

  const consume = (chunk) => {
    if (chunk == null) return
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    if (!text) return

    let offset = 0
    while (offset < text.length) {
      const nlIndex = text.indexOf('\n', offset)
      if (nlIndex === -1) {
        if (!discardingOversizedLine) {
          const piece = text.slice(offset)
          if (Buffer.byteLength(buffer, 'utf8') + Buffer.byteLength(piece, 'utf8') > maxBytes) {
            buffer = ''
            discardingOversizedLine = true
            onLog(`[pythonEventProcess] 单行输出超过 ${maxBytes} 字节上限，已丢弃`)
          } else {
            buffer += piece
          }
        }
        return
      }

      const segment = text.slice(offset, nlIndex)
      offset = nlIndex + 1

      if (discardingOversizedLine) {
        discardingOversizedLine = false
        buffer = ''
        continue
      }

      if (Buffer.byteLength(buffer, 'utf8') + Buffer.byteLength(segment, 'utf8') > maxBytes) {
        buffer = ''
        onLog(`[pythonEventProcess] 单行输出超过 ${maxBytes} 字节上限，已丢弃`)
        continue
      }

      const fullLine = (buffer + segment).replace(/\r$/, '')
      buffer = ''
      handleCompleteLine(fullLine)
    }
  }

  consume.flush = () => {
    if (discardingOversizedLine) {
      discardingOversizedLine = false
      buffer = ''
      return
    }
    if (!buffer) return
    const trailing = buffer.replace(/\r$/, '')
    buffer = ''
    if (trailing) handleCompleteLine(trailing)
  }

  return consume
}

/**
 * 统一通过 stopPythonProcess 终止受管 Python 子进程（含远端提权子进程和进程树清理）。
 */
export function stopManagedChild(child, options = {}) {
  if (!child) return Promise.resolve(true)
  return stopPythonProcess(child, options).catch(() => false)
}
