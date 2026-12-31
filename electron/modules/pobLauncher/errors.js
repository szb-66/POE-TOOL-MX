export const PHASES = { checking: '查询版本', downloading: '下载', verifying: '校验', extracting: '解压',
  installing: '备份和替换', recovering: '恢复', cleaning: '清理', idle: '操作' }

const LOCAL_FS_CODES = new Set([
  'EACCES', 'EPERM', 'ENOENT', 'ENOSPC', 'EBUSY', 'EROFS', 'EEXIST', 'EISDIR',
  'ENOTDIR', 'ENAMETOOLONG', 'EMFILE', 'ENFILE', 'EIO', 'EXDEV', 'ENOTEMPTY', 'EINVAL', 'EDQUOT'
])
const PERMISSION_OR_LOCK_CODES = new Set(['EACCES', 'EPERM', 'EBUSY', 'EROFS'])
const DNS_ERROR_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME'])
const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_SOCKET_TIMEOUT'
])
const TLS_ERROR_CODES = new Set([
  'EPROTO', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_TLS_HANDSHAKE_TIMEOUT',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID'
])
const PROXY_OR_REFUSED_CODES = new Set(['ECONNREFUSED', 'UND_ERR_PROXY_RESPONSE'])
const INTERRUPTED_CODES = new Set([
  'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ESHUTDOWN', 'ENOTCONN',
  'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'UND_ERR_DESTROYED', 'UND_ERR_ABORTED',
  'ERR_HTTP2_SESSION_ERROR', 'ERR_HTTP2_STREAM_ERROR'
])
const UNREACHABLE_CODES = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN'])
const NETWORK_PHASES = new Set(['checking', 'downloading'])
const ARCHIVE_CORRUPT_RE = /end of central directory|invalid signature|invalid relative path|invalid comment length|compressed\/uncompressed size mismatch|not enough bytes in the stream/i
const DIRECT_LAUNCHER_ERROR_CODES = new Set([
  'POB_NOT_INSTALLED',
  'POB_ALREADY_RUNNING',
  'POB_PROCESS_CHECK_FAILED',
  'POB_PROCESS_PATH_UNRESOLVED'
])

function sanitizeText(value) {
  return String(value ?? '')
    .replace(/[A-Za-z]:[\\/][^\r\n]*/g, '[本机路径]')
    .replace(/(?:Authorization|Cookie|POESESSID)\s*[:=].*/gi, '[敏感信息已隐藏]')
    .trim()
}

function collectErrorChain(error) {
  const nodes = []
  const visited = new Set()
  const walk = (item, depth) => {
    if (!item || typeof item !== 'object' || visited.has(item) || depth > 5) return
    visited.add(item)
    nodes.push(item)
    if (item.cause && typeof item.cause === 'object') walk(item.cause, depth + 1)
    if (Array.isArray(item.errors)) {
      for (const nested of item.errors.slice(0, 4)) walk(nested, depth + 1)
    }
  }
  walk(error, 0)
  return nodes
}

function isTlsCode(code) {
  return TLS_ERROR_CODES.has(code) || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_')
}

function isDnsCode(code) {
  return DNS_ERROR_CODES.has(code) || code.startsWith('ERR_DNS_')
}

function classifyNetErrToken(token) {
  if (/ERR_NAME_NOT_RESOLVED|ERR_DNS_/.test(token)) return { kind: 'dns', tag: token }
  if (/ERR_(?:CONNECTION_)?TIMED_OUT/.test(token)) return { kind: 'timeout', tag: token }
  if (/ERR_SSL_|ERR_CERT_/.test(token)) return { kind: 'tls', tag: token }
  if (/ERR_PROXY_|ERR_MANDATORY_PROXY_|ERR_TUNNEL_|ERR_SOCKS_|ERR_CONNECTION_REFUSED/.test(token)) return { kind: 'proxy', tag: token }
  if (/ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_ABORTED|ERR_EMPTY_RESPONSE|ERR_HTTP2_|ERR_INCOMPLETE_CHUNKED_ENCODING/.test(token)) {
    return { kind: 'interrupted', tag: token }
  }
  if (/ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_/.test(token)) return { kind: 'unreachable', tag: token }
  return { kind: 'generic', tag: token }
}

function classifyNetworkFailure(error, { phase = '' } = {}) {
  const nodes = collectErrorChain(error)
  const codes = nodes.map(node => (typeof node.code === 'string' ? node.code.trim() : '')).filter(Boolean)
  const names = nodes.map(node => (typeof node.name === 'string' ? node.name.trim() : '')).filter(Boolean)
  const messages = nodes.map(node => (typeof node.message === 'string' ? node.message.trim() : '')).filter(Boolean)
  if (!messages.length && typeof error === 'string' && error.trim()) messages.push(error.trim())
  const combinedMessage = messages.join(' | ')
  const allowLooseMatch = !phase || NETWORK_PHASES.has(phase) || phase === 'idle'

  // Local filesystem errors must never be misclassified as network issues.
  const localFsCode = codes.find(code => LOCAL_FS_CODES.has(code))
  if (localFsCode) return null

  // Explicit HTTP status errors tagged by download.js.
  const httpNode = nodes.find(node => typeof node.httpStatus === 'number' && node.httpStatus > 0)
  if (httpNode && httpNode.networkError) {
    const status = httpNode.httpStatus
    if (status === 403 || status === 429) return { kind: 'rate_limit', tag: `HTTP ${status}` }
    if (status === 407) return { kind: 'proxy_auth', tag: 'HTTP 407' }
    return { kind: 'gateway', tag: `HTTP ${status}` }
  }
  if (nodes.some(node => node.networkError === true)) {
    return { kind: 'generic', tag: sanitizeText(messages[0] || '网络连接异常').slice(0, 60) }
  }

  // Structured network error codes.
  for (const code of codes) {
    if (isDnsCode(code)) return { kind: 'dns', tag: code }
    if (TIMEOUT_ERROR_CODES.has(code)) return { kind: 'timeout', tag: code }
    if (isTlsCode(code)) return { kind: 'tls', tag: code }
    if (PROXY_OR_REFUSED_CODES.has(code)) return { kind: 'proxy', tag: code }
    if (INTERRUPTED_CODES.has(code)) return { kind: 'interrupted', tag: code }
    if (UNREACHABLE_CODES.has(code)) return { kind: 'unreachable', tag: code }
    if (code === 'ERR_STREAM_PREMATURE_CLOSE' && allowLooseMatch) return { kind: 'interrupted', tag: code }
  }

  // Timeout & undici error names.
  for (const name of names) {
    if (name === 'TimeoutError' || name === 'ConnectTimeoutError' || name === 'HeadersTimeoutError' || name === 'BodyTimeoutError') {
      return { kind: 'timeout', tag: name }
    }
    if (name === 'SocketError') return { kind: 'interrupted', tag: name }
  }

  // Chromium / Electron net.fetch errors.
  const netErrMatch = combinedMessage.match(/net::ERR_[A-Z0-9_]+/)
  if (netErrMatch) return classifyNetErrToken(netErrMatch[0])

  // Explicit fetch / TLS / socket message patterns.
  if (/before secure TLS connection|TLS connection|SSL routines|handshake failure/i.test(combinedMessage)) {
    return { kind: 'tls', tag: 'TLS handshake failed' }
  }
  if (/getaddrinfo|dns lookup/i.test(combinedMessage)) {
    return { kind: 'dns', tag: 'DNS lookup failed' }
  }
  if (/socket hang up|other side closed|connection reset/i.test(combinedMessage)) {
    return { kind: 'interrupted', tag: 'connection reset' }
  }
  if (/tunneling socket|proxy connection/i.test(combinedMessage)) {
    return { kind: 'proxy', tag: 'proxy error' }
  }
  if (/fetch failed|failed to fetch/i.test(combinedMessage)) {
    return { kind: 'generic', tag: 'fetch failed' }
  }

  if (allowLooseMatch) {
    if (/^terminated$/i.test(messages[0] || '') || /premature close/i.test(combinedMessage)) {
      return { kind: 'interrupted', tag: messages[0] || 'premature close' }
    }
    if (/timed?\s*out/i.test(combinedMessage)) {
      return { kind: 'timeout', tag: 'timeout' }
    }
    if (/\bnetwork\b/i.test(combinedMessage)) {
      return { kind: 'generic', tag: 'network error' }
    }
  }

  return null
}

function formatNetworkFailure({ kind, tag }) {
  const safeTag = sanitizeText(tag)
  const suffix = safeTag ? `，${safeTag}` : ''
  switch (kind) {
    case 'rate_limit':
      return `GitHub 下载源暂时限制访问，请切换网络代理 / 加速器节点或稍后重试（${safeTag || '访问受限'}）`
    case 'proxy_auth':
      return `无法连接海外下载源（GitHub），请检查网络代理 / 加速器设置后重试（代理认证失败${suffix}）`
    case 'gateway':
      return `无法连接海外下载源（GitHub），请开启或切换网络代理 / 加速器后重试（网关或服务异常${suffix}）`
    case 'dns':
      return `无法连接海外下载源（GitHub），请开启网络代理 / 加速器后重试（域名解析失败${suffix}）`
    case 'timeout':
      return `无法连接海外下载源（GitHub），请开启网络代理 / 加速器后重试（连接超时${suffix}）`
    case 'tls':
      return `无法连接海外下载源（GitHub），请开启或切换网络代理 / 加速器后重试（安全连接握手中断${suffix}）`
    case 'proxy':
      return `无法连接海外下载源（GitHub），请检查或开启网络代理 / 加速器后重试（连接被拒绝或代理异常${suffix}）`
    case 'interrupted':
      return `无法连接海外下载源（GitHub），请开启网络代理 / 加速器后重试（连接被中断${suffix}）`
    case 'unreachable':
      return `无法连接海外下载源（GitHub），请开启网络代理 / 加速器后重试（目标网络不可达${suffix}）`
    default:
      return `无法连接海外下载源（GitHub），请开启网络代理 / 加速器后重试（${safeTag || '连接失败'}）`
  }
}

export function isNetworkError(error, context = {}) {
  return Boolean(classifyNetworkFailure(error, context))
}

export function resolvePobLauncherErrorCode(error, context = {}) {
  const directCode = typeof error?.code === 'string' ? error.code.trim() : ''
  if (directCode && DIRECT_LAUNCHER_ERROR_CODES.has(directCode)) return directCode
  if (isNetworkError(error, context)) return 'NETWORK_ERROR'
  const nodes = collectErrorChain(error)
  const localFsCode = nodes
    .map(node => (typeof node.code === 'string' ? node.code.trim() : ''))
    .find(code => LOCAL_FS_CODES.has(code))
  if (localFsCode) return localFsCode
  return directCode || ''
}

export function errorMessage(error, context = {}) {
  const directCode = typeof error?.code === 'string' ? error.code.trim() : ''
  if (directCode && DIRECT_LAUNCHER_ERROR_CODES.has(directCode)) {
    return sanitizeText(error?.message || error || '未知错误')
  }
  const nodes = collectErrorChain(error)
  const localFsCode = nodes.map(node => (typeof node.code === 'string' ? node.code.trim() : '')).find(code => LOCAL_FS_CODES.has(code))
  if (localFsCode) {
    if (localFsCode === 'ENOSPC') return '磁盘空间不足（ENOSPC），请清理磁盘空间后重试'
    if (PERMISSION_OR_LOCK_CODES.has(localFsCode)) {
      return `文件操作失败（${localFsCode}），请检查目录权限、文件占用或安全软件拦截`
    }
    return `文件操作失败（${localFsCode}），请检查目录权限或文件占用`
  }

  const networkFailure = classifyNetworkFailure(error, context)
  if (networkFailure) return formatNetworkFailure(networkFailure)

  const rawMessage = typeof error?.message === 'string' ? error.message : String(error || '')
  if (ARCHIVE_CORRUPT_RE.test(rawMessage)) {
    return '安装包已损坏或不完整，请重新下载（归档格式校验失败）'
  }

  if (error?.code && /^E[A-Z]+$/.test(error.code)) {
    return `文件操作失败（${error.code}），请检查目录权限或文件占用`
  }
  return sanitizeText(error?.message || error || '未知错误')
}

export function diagnostic(error, context) {
  const nodes = collectErrorChain(error)
  const causeCode = nodes.slice(1).map(node => (typeof node.code === 'string' ? node.code : '')).find(Boolean) || ''
  const httpStatus = nodes.find(node => typeof node.httpStatus === 'number')?.httpStatus || 0
  return {
    time: new Date().toISOString(),
    ...context,
    message: errorMessage(error, context),
    code: typeof error?.code === 'string' ? error.code : '',
    ...(causeCode ? { causeCode } : {}),
    ...(httpStatus ? { httpStatus } : {}),
    // Retain call-site names without disk locations, arguments or personal paths.
    stack: String(error?.stack || '').split('\n').slice(1).map(line =>
      line.match(/^\s*at ([\w.$<>]+)(?:\s|$)/)?.[1]).filter(Boolean)
  }
}
