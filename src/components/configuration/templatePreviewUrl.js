const TEMPLATE_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp'])
const SAFE_SERVER_ID = /^[a-z0-9-]+$/i
const SERVER_TEMPLATE_PATTERN = /(?:^|\/)servers\/([a-z0-9-]+)\/templates\/([^/]+)$/i
const SHARED_TEMPLATE_PATTERN = /(?:^|\/)templates\/([^/]+)$/i

function safeDecodeSegment(segment) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function normalizeTemplateFileName(rawName) {
  const decoded = safeDecodeSegment(String(rawName || ''))
  if (!decoded || decoded === '.' || decoded === '..' || /[/\\\0]/.test(decoded)) {
    return ''
  }
  const dotIndex = decoded.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === decoded.length - 1) {
    return ''
  }
  const extension = decoded.slice(dotIndex + 1).toLowerCase()
  if (!TEMPLATE_IMAGE_EXTENSIONS.has(extension)) {
    return ''
  }
  return decoded
}

function appendCacheVersion(url, version) {
  if (!url) return ''
  const token = version === null || version === undefined ? '' : String(version).trim()
  if (!token || /^(?:data|blob):/i.test(url)) return url
  const hashIndex = url.indexOf('#')
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : ''
  const separator = base.includes('?') ? '&' : '?'
  return `${base}${separator}v=${encodeURIComponent(token)}${hash}`
}

function encodeLocalFilePath(normalizedPath) {
  if (/^[A-Za-z]:\//.test(normalizedPath)) {
    const drive = normalizedPath.slice(0, 2)
    const rest = normalizedPath
      .slice(2)
      .split('/')
      .map(segment => encodeURIComponent(segment))
      .join('/')
    return `file:///${drive}${rest}`
  }
  if (normalizedPath.startsWith('/') && !normalizedPath.startsWith('//')) {
    const encoded = normalizedPath
      .split('/')
      .map(segment => encodeURIComponent(segment))
      .join('/')
    return `file://${encoded}`
  }
  return normalizedPath
}

/**
 * 将界面识别模板路径转换为受 Electron 安全策略与 CSP 允许的预览地址。
 * - userData 下的国际服/多服模板 (`.../servers/<serverId>/templates/<file>`) -> `exile-media://templates/<serverId>/<file>`
 * - userData 下的国服/旧版共享模板 (`.../templates/<file>`) -> `exile-media://templates/<file>`
 * - 其他本地路径回退为按段 percent-encode 的 `file:///` 地址
 */
export function resolveTemplatePreviewUrl(templatePath, { version = '' } = {}) {
  const raw = typeof templatePath === 'string' ? templatePath.trim() : ''
  if (!raw) return ''

  const normalized = raw.replace(/\\/g, '/')
  if (/^(?:https?|exile-media):\/\//i.test(normalized) || /^(?:data|blob):/i.test(normalized)) {
    return appendCacheVersion(normalized, version)
  }

  const isFileUrl = /^file:\/\//i.test(normalized)
  const pathForMatch = isFileUrl
    ? normalized.replace(/^file:\/\//i, '').split(/[?#]/)[0]
    : normalized

  // 必须先匹配 servers/<serverId>/templates/<file>，避免国际服路径被尾部的 /templates/<file> 误判为国服目录。
  const serverMatch = pathForMatch.match(SERVER_TEMPLATE_PATTERN)
  if (serverMatch) {
    const serverId = serverMatch[1]
    const fileName = normalizeTemplateFileName(serverMatch[2])
    if (SAFE_SERVER_ID.test(serverId) && fileName) {
      return appendCacheVersion(
        `exile-media://templates/${encodeURIComponent(serverId)}/${encodeURIComponent(fileName)}`,
        version
      )
    }
  }

  const sharedMatch = pathForMatch.match(SHARED_TEMPLATE_PATTERN)
  if (sharedMatch) {
    const fileName = normalizeTemplateFileName(sharedMatch[1])
    if (fileName) {
      return appendCacheVersion(`exile-media://templates/${encodeURIComponent(fileName)}`, version)
    }
  }

  if (isFileUrl) {
    return appendCacheVersion(normalized, version)
  }

  return appendCacheVersion(encodeLocalFilePath(normalized), version)
}
