import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { OVERLAY_BACKGROUND_EXTENSIONS } from '../../../shared/overlayBackground.js'

export const LOCAL_MEDIA_SCHEME = 'exile-media'
export const LOCAL_MEDIA_SCHEME_PRIVILEGE = Object.freeze({
  scheme: LOCAL_MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true
  }
})

const BACKGROUND_EXTENSIONS = new Set(OVERLAY_BACKGROUND_EXTENSIONS)
const TEMPLATE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp'])
const SAFE_SERVER_ID = /^[a-z0-9-]+$/i

function safeDecodeSegment(segment) {
  try {
    const decoded = decodeURIComponent(segment)
    if (!decoded || decoded === '.' || decoded === '..' || /[/\\\0]/.test(decoded)) {
      return null
    }
    return decoded
  } catch {
    return null
  }
}

function isPathInsideRoot(candidatePath, rootPath) {
  const normalizedRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath
  const normalizedCandidate = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
  const rootWithSep = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`
  return normalizedCandidate.startsWith(rootWithSep)
}

export function buildLocalMediaUrl(namespace, relativePath = '') {
  const segments = String(relativePath || '')
    .split(/[\\/]+/)
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
  if (!segments.length) return ''
  return `${LOCAL_MEDIA_SCHEME}://${namespace}/${segments.join('/')}`
}

export function resolveLocalMediaFile(requestUrl, {
  userDataPath,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync
} = {}) {
  const storageRoot = typeof userDataPath === 'string' ? userDataPath.trim() : ''
  if (!storageRoot || !path.isAbsolute(storageRoot)) {
    return { ok: false, status: 403 }
  }

  let parsed
  try {
    parsed = new URL(requestUrl)
  } catch {
    return { ok: false, status: 400 }
  }
  if (parsed.protocol !== `${LOCAL_MEDIA_SCHEME}:`) {
    return { ok: false, status: 403 }
  }

  const namespace = parsed.hostname.toLowerCase()
  const rawSegments = parsed.pathname.split('/').filter(Boolean)
  if (!rawSegments.length) return { ok: false, status: 404 }

  const segments = []
  for (const raw of rawSegments) {
    const decoded = safeDecodeSegment(raw)
    if (!decoded) return { ok: false, status: 403 }
    segments.push(decoded)
  }

  let allowedRoot = ''
  let candidateFile = ''
  let allowedExtensions = null

  if (namespace === 'backgrounds') {
    if (segments.length !== 1) return { ok: false, status: 403 }
    allowedRoot = path.join(storageRoot, 'backgrounds')
    candidateFile = path.join(allowedRoot, segments[0])
    allowedExtensions = BACKGROUND_EXTENSIONS
  } else if (namespace === 'templates') {
    allowedExtensions = TEMPLATE_EXTENSIONS
    if (segments.length === 1) {
      allowedRoot = path.join(storageRoot, 'templates')
      candidateFile = path.join(allowedRoot, segments[0])
    } else if (segments.length === 2 && SAFE_SERVER_ID.test(segments[0])) {
      allowedRoot = path.join(storageRoot, 'servers', segments[0], 'templates')
      candidateFile = path.join(allowedRoot, segments[1])
    } else {
      return { ok: false, status: 403 }
    }
  } else {
    return { ok: false, status: 403 }
  }

  const extension = path.extname(candidateFile).slice(1).toLowerCase()
  if (!extension || !allowedExtensions.has(extension)) {
    return { ok: false, status: 403 }
  }

  let rootReal
  let targetReal
  try {
    rootReal = realpathSync(allowedRoot)
    targetReal = realpathSync(candidateFile)
  } catch {
    return { ok: false, status: 404 }
  }

  if (!isPathInsideRoot(targetReal, rootReal)) {
    return { ok: false, status: 403 }
  }

  try {
    const stat = statSync(targetReal)
    if (!stat.isFile()) return { ok: false, status: 403 }
  } catch {
    return { ok: false, status: 404 }
  }

  return { ok: true, status: 200, filePath: targetReal }
}

export function registerLocalMediaProtocol({ protocol, net, userDataPath }) {
  protocol.handle(LOCAL_MEDIA_SCHEME, async (request) => {
    const method = String(request?.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 })
    }
    const resolved = resolveLocalMediaFile(request.url, { userDataPath })
    if (!resolved.ok) {
      return new Response(resolved.status === 404 ? 'Not Found' : 'Forbidden', { status: resolved.status })
    }
    const headers = {}
    for (const name of ['range', 'if-none-match', 'if-modified-since']) {
      const value = request.headers?.get?.(name)
      if (value) headers[name] = value
    }
    return net.fetch(pathToFileURL(resolved.filePath).toString(), {
      method,
      headers
    })
  })
}
