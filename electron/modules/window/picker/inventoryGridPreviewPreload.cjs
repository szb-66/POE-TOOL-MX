/**
 * 文件职责：背包网格预览悬浮窗的最小只读隔离 preload，仅解析启动参数中的静态绘制配置。
 * 主要入口：window.inventoryGridPreviewContext（只读对象）
 * 关键依赖：Electron contextBridge 及主进程注入的 --inventory-grid-preview-context 参数。
 * 兼容说明：使用原生 atob + TextDecoder 解码 base64url，兼容 Electron sandbox: true（不依赖 Node Buffer）。
 */
const { contextBridge } = require('electron')

const CONTEXT_ARG_PREFIX = '--inventory-grid-preview-context='

function decodeBase64UrlUtf8(encoded) {
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(padded, 'base64').toString('utf8')
  }
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

function readPreviewContext() {
  const arg = process.argv.find((value) => typeof value === 'string' && value.startsWith(CONTEXT_ARG_PREFIX))
  if (!arg) return null
  try {
    const raw = decodeBase64UrlUtf8(arg.slice(CONTEXT_ARG_PREFIX.length))
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

contextBridge.exposeInMainWorld('inventoryGridPreviewContext', readPreviewContext())
