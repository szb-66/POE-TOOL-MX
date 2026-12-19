import http2 from 'node:http2'
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

const USER_AGENT = 'PoE-CN-Helper-PobLauncher'
const NATIVE_FETCH = globalThis.fetch
const CODELOAD_ZIP_RE = /^https:\/\/codeload\.github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/zip\/([a-f0-9]{40})$/
const MAX_TREE_PACK_BYTES = 16 * 1024 * 1024

let cachedElectronNetFetch = undefined
async function getElectronNetFetch() {
  if (cachedElectronNetFetch !== undefined) return cachedElectronNetFetch
  if (!process.versions?.electron) {
    cachedElectronNetFetch = null
    return null
  }
  try {
    const { net } = await import('electron')
    cachedElectronNetFetch = typeof net?.fetch === 'function' ? net.fetch.bind(net) : null
  } catch {
    cachedElectronNetFetch = null
  }
  return cachedElectronNetFetch
}

const hasProxyEnv = () => Boolean(
  process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.ALL_PROXY ||
  process.env.http_proxy || process.env.https_proxy || process.env.all_proxy
)

function combinedSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

export function parseCodeloadArchiveUrl(url) {
  if (typeof url !== 'string') return null
  const match = url.match(CODELOAD_ZIP_RE)
  if (!match) return null
  return { owner: match[1], repo: match[2], sha: match[3] }
}

// Track uncompressed byte progress directly from ZIP Local File Headers as the
// compressed stream arrives. Requires fixed sizes (no bit-3 data descriptor or ZIP64).
export function createZipStreamMeter() {
  let state = 'sig' // sig | header | meta | data | done | invalid
  let headerBuf = Buffer.alloc(0)
  let remaining = 0
  let currentComp = 0
  let currentUncomp = 0
  let currentCompDone = 0
  let completedUncomp = 0

  function feed(chunk) {
    if (!chunk?.length || state === 'done' || state === 'invalid') return
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    let offset = 0
    while (offset < buffer.length && state !== 'done' && state !== 'invalid') {
      if (state === 'data') {
        const take = Math.min(remaining, buffer.length - offset)
        remaining -= take
        currentCompDone += take
        offset += take
        if (remaining === 0) {
          completedUncomp += currentUncomp
          currentComp = 0
          currentUncomp = 0
          currentCompDone = 0
          state = 'sig'
        }
        continue
      }
      if (state === 'meta') {
        const take = Math.min(remaining, buffer.length - offset)
        remaining -= take
        offset += take
        if (remaining === 0) {
          if (currentComp > 0) {
            remaining = currentComp
            state = 'data'
          } else {
            completedUncomp += currentUncomp
            currentUncomp = 0
            state = 'sig'
          }
        }
        continue
      }
      const targetLen = state === 'sig' ? 4 : 30
      const take = Math.min(targetLen - headerBuf.length, buffer.length - offset)
      headerBuf = headerBuf.length ? Buffer.concat([headerBuf, buffer.subarray(offset, offset + take)]) : Buffer.from(buffer.subarray(offset, offset + take))
      offset += take
      if (state === 'sig' && headerBuf.length === 4) {
        const sig = headerBuf.readUInt32LE(0)
        if (sig === 0x04034b50) {
          state = 'header'
        } else if (sig === 0x02014b50 || sig === 0x06054b50) {
          state = 'done'
          headerBuf = Buffer.alloc(0)
        } else {
          state = 'invalid'
          headerBuf = Buffer.alloc(0)
        }
        continue
      }
      if (state === 'header' && headerBuf.length === 30) {
        const flags = headerBuf.readUInt16LE(6)
        const comp = headerBuf.readUInt32LE(18)
        const uncomp = headerBuf.readUInt32LE(22)
        const nameLen = headerBuf.readUInt16LE(26)
        const extraLen = headerBuf.readUInt16LE(28)
        headerBuf = Buffer.alloc(0)
        if ((flags & 8) !== 0 || comp === 0xffffffff || uncomp === 0xffffffff) {
          state = 'invalid'
          break
        }
        currentComp = comp
        currentUncomp = uncomp
        currentCompDone = 0
        remaining = nameLen + extraLen
        if (remaining > 0) {
          state = 'meta'
        } else if (currentComp > 0) {
          remaining = currentComp
          state = 'data'
        } else {
          completedUncomp += currentUncomp
          currentUncomp = 0
          state = 'sig'
        }
      }
    }
  }

  return {
    feed,
    isUsable: () => state !== 'invalid',
    uncompressedDone: () => {
      if (state === 'invalid') return null
      const partial = currentComp > 0 ? Math.floor((currentCompDone / currentComp) * currentUncomp) : 0
      return completedUncomp + partial
    }
  }
}

function pktLine(line) {
  return (Buffer.byteLength(line) + 4).toString(16).padStart(4, '0') + line
}

export function parseBloblessTreePack(buffer, expectedSha) {
  let offset = 0
  const packParts = []
  while (offset + 4 <= buffer.length) {
    const hex = buffer.subarray(offset, offset + 4).toString('ascii')
    if (!/^[0-9a-f]{4}$/.test(hex)) return null
    const len = parseInt(hex, 16)
    offset += 4
    if (len <= 2) continue
    if (len < 4 || offset + len - 4 > buffer.length) return null
    const payload = buffer.subarray(offset, offset + len - 4)
    offset += len - 4
    if (payload[0] === 1) packParts.push(payload.subarray(1))
  }
  const pack = Buffer.concat(packParts)
  if (pack.length < 32 || pack.subarray(0, 4).toString('ascii') !== 'PACK' || pack.readUInt32BE(4) !== 2) return null
  const numObjects = pack.readUInt32BE(8)
  if (numObjects <= 0 || numObjects > 50000) return null
  const typeNames = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' }
  const objects = new Map()
  let pos = 12
  for (let i = 0; i < numObjects; i++) {
    if (pos >= pack.length - 20) return null
    let byte = pack[pos++]
    const type = (byte >> 4) & 7
    const typeName = typeNames[type]
    if (!typeName) return null
    while (byte & 0x80) {
      if (pos >= pack.length - 20) return null
      byte = pack[pos++]
    }
    const { buffer: data, engine } = inflateSync(pack.subarray(pos), { info: true, maxOutputLength: MAX_TREE_PACK_BYTES })
    pos += engine.bytesWritten
    const oid = createHash('sha1').update(`${typeName} ${data.length}\0`).update(data).digest('hex')
    objects.set(oid, { type: typeName, data })
  }
  const commit = objects.get(expectedSha)
  if (!commit || commit.type !== 'commit') return null
  const rootTreeSha = commit.data.toString('utf8').match(/^tree ([a-f0-9]{40})$/m)?.[1]
  if (!rootTreeSha) return null

  const files = []
  const walk = (treeSha, prefix = '', depth = 0) => {
    if (depth > 64) return false
    const tree = objects.get(treeSha)
    if (!tree || tree.type !== 'tree') return false
    const data = tree.data
    let cursor = 0
    while (cursor < data.length) {
      const space = data.indexOf(0x20, cursor)
      if (space <= cursor) return false
      const mode = data.subarray(cursor, space).toString('ascii')
      const nul = data.indexOf(0x00, space + 1)
      if (nul <= space + 1 || nul + 21 > data.length) return false
      const name = data.subarray(space + 1, nul).toString('utf8')
      const oid = data.subarray(nul + 1, nul + 21).toString('hex')
      cursor = nul + 21
      const fullPath = prefix ? `${prefix}/${name}` : name
      if (mode === '40000') {
        if (!walk(oid, fullPath, depth + 1)) return false
      } else if (mode === '100644' || mode === '100755') {
        files.push(fullPath)
      }
    }
    return true
  }
  return walk(rootTreeSha) ? files : null
}

async function fetchGithubTreeApiTotal({ owner, repo, sha }, { signal, fetchImpl }) {
  const url = `https://api.github.com/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`
  const response = await fetchImpl(url, {
    signal: combinedSignal(signal, 10000),
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' }
  })
  if (!response.ok) return 0
  const data = await response.json()
  if (!data || data.truncated || !Array.isArray(data.tree)) return 0
  let total = 0
  for (const entry of data.tree) {
    if (entry?.type === 'blob') {
      if (!Number.isFinite(entry.size) || entry.size < 0) return 0
      total += entry.size
    }
  }
  return total
}

async function fetchBloblessFiles({ owner, repo, sha }, { signal, fetchImpl }) {
  const body =
    pktLine('command=fetch\n') +
    pktLine('agent=git/2.40.0\n') +
    '0001' +
    pktLine('deepen 1\n') +
    pktLine('filter blob:none\n') +
    pktLine(`want ${sha}\n`) +
    pktLine('done\n') +
    '0000'
  const response = await fetchImpl(`https://github.com/${owner}/${repo}.git/git-upload-pack`, {
    method: 'POST',
    signal: combinedSignal(signal, 15000),
    headers: {
      'User-Agent': 'git/2.40.0',
      'Git-Protocol': 'version=2',
      'Content-Type': 'application/x-git-upload-pack-request',
      Accept: 'application/x-git-upload-pack-result'
    },
    body
  })
  if (!response.ok) return null
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > MAX_TREE_PACK_BYTES) return null
  return parseBloblessTreePack(buffer, sha)
}

async function probeSizesViaHttp2({ owner, repo, sha }, files, signal) {
  const effectiveSignal = combinedSignal(signal, 25000)
  effectiveSignal.throwIfAborted()
  const client = http2.connect('https://raw.githubusercontent.com')
  const onAbort = () => client.destroy()
  effectiveSignal.addEventListener('abort', onAbort, { once: true })
  try {
    await new Promise((resolve, reject) => {
      client.once('connect', resolve)
      client.once('error', reject)
    })
    let index = 0
    let total = 0
    const workers = Math.min(16, files.length)
    await Promise.all(Array.from({ length: workers }, async () => {
      while (index < files.length) {
        effectiveSignal.throwIfAborted()
        const file = files[index++]
        const reqPath = `/${owner}/${repo}/${sha}/${file.split('/').map(encodeURIComponent).join('/')}`
        const length = await new Promise((resolve, reject) => {
          const req = client.request({
            ':method': 'HEAD',
            ':path': reqPath,
            'user-agent': USER_AGENT,
            'accept-encoding': 'identity'
          })
          req.on('response', headers => {
            const status = Number(headers[':status'])
            const cl = Number(headers['content-length'])
            if (status !== 200 || !Number.isFinite(cl) || cl < 0) reject(new Error(`HEAD ${status}`))
            else resolve(cl)
          })
          req.on('error', reject)
          req.end()
        })
        total += length
      }
    }))
    return total
  } finally {
    effectiveSignal.removeEventListener('abort', onAbort)
    if (!client.destroyed) client.close()
  }
}

async function probeSizesViaFetch({ owner, repo, sha }, files, { signal, fetchImpl, concurrency }) {
  const effectiveSignal = combinedSignal(signal, 25000)
  let index = 0
  let total = 0
  const workers = Math.min(concurrency, files.length)
  await Promise.all(Array.from({ length: workers }, async () => {
    while (index < files.length) {
      effectiveSignal.throwIfAborted()
      const file = files[index++]
      const url = `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${file.split('/').map(encodeURIComponent).join('/')}`
      const response = await fetchImpl(url, {
        method: 'HEAD',
        signal: effectiveSignal,
        headers: { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity' }
      })
      const cl = Number(response.headers.get('content-length'))
      if (!response.ok || !Number.isFinite(cl) || cl < 0) throw new Error(`HEAD ${response.status}`)
      total += cl
    }
  }))
  return total
}

export async function resolveGithubArchiveUncompressedTotal(archiveRef, { signal, fetchImpl = globalThis.fetch, probeHeadSizes } = {}) {
  try {
    if (signal?.aborted) return 0
    let activeFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
    let usingElectronNetFetch = false
    if (activeFetch === NATIVE_FETCH) {
      const electronNetFetch = await getElectronNetFetch()
      if (electronNetFetch) {
        activeFetch = electronNetFetch
        usingElectronNetFetch = true
      }
    }
    const apiTotal = await fetchGithubTreeApiTotal(archiveRef, { signal, fetchImpl: activeFetch }).catch(() => 0)
    if (apiTotal > 0) return apiTotal
    if (signal?.aborted) return 0
    const files = await fetchBloblessFiles(archiveRef, { signal, fetchImpl: activeFetch })
    if (!files?.length || signal?.aborted) return 0
    if (probeHeadSizes) {
      const customTotal = await probeHeadSizes(archiveRef, files, { signal })
      return Number.isFinite(customTotal) && customTotal > 0 ? customTotal : 0
    }
    if (usingElectronNetFetch) {
      return await probeSizesViaFetch(archiveRef, files, { signal, fetchImpl: activeFetch, concurrency: 12 })
    }
    if (activeFetch === NATIVE_FETCH && !hasProxyEnv()) {
      return await probeSizesViaHttp2(archiveRef, files, signal)
    }
    return await probeSizesViaFetch(archiveRef, files, { signal, fetchImpl: activeFetch, concurrency: 6 })
  } catch {
    return 0
  }
}
