import fs from 'node:fs/promises'
import path from 'node:path'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { relativePath } from './files.js'
import { parseCodeloadArchiveUrl, createZipStreamMeter, resolveGithubArchiveUncompressedTotal } from './archiveProgress.js'

let cachedCheerioLoad = null
async function loadHtmlParser() {
  if (!cachedCheerioLoad) {
    const { load } = await import('cheerio')
    cachedCheerioLoad = load
  }
  return cachedCheerioLoad
}

let cachedArchiveModules = null
async function loadArchiveModules() {
  if (!cachedArchiveModules) {
    const { default: yauzl } = await import('yauzl')
    // fd-slicer 1.x marks streams destroyed before push(null). Newer Electron/Node
    // discards that EOF, leaving yauzl's inflater waiting forever. Keep yauzl's ZIP
    // parser but use native file streams with a normal EOF/destroy lifecycle.
    class NativeArchiveReader extends yauzl.RandomAccessReader {
      constructor(handle) { super(); this.handle = handle }
      createReadStream({ start, end }) {
        this.ref()
        const handle = this.handle
        let position = start
        const stream = new Readable({ read(size) {
          if (position === end) { this.push(null); return }
          const buffer = Buffer.alloc(Math.min(size, end - position))
          handle.read(buffer, 0, buffer.length, position).then(({ bytesRead }) => {
            if (this.destroyed) return
            if (!bytesRead) { this.destroy(new Error('安装包提前结束')); return }
            position += bytesRead
            this.push(buffer.subarray(0, bytesRead))
          }, error => this.destroy(error))
        } })
        let released = false
        const release = () => { if (!released) { released = true; this.unref() } }
        stream.once('end', release); stream.once('close', release); stream.once('error', release)
        return stream
      }
      read(buffer, offset, length, position, callback) {
        this.handle.read(buffer, offset, length, position).then(({ bytesRead }) => callback(null, bytesRead), callback)
      }
      close(callback) { this.handle.close().then(() => callback(), callback) }
    }
    cachedArchiveModules = { yauzl, NativeArchiveReader }
  }
  return cachedArchiveModules
}

const GITHUB = 'https://github.com'
const POB_REPO = '/PathOfBuildingCommunity/PathOfBuilding'
const CHARM_FEED = `${GITHUB}/Chuanhsing/PoeCharm/commits/main.atom`
const headers = { 'User-Agent': 'PoE-CN-Helper-PobLauncher', Accept: 'text/html,application/atom+xml' }
const MAX_METADATA_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 10
const DEFAULT_DOWNLOAD_RESPONSE_TIMEOUT_MS = 60 * 1000
const DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS = 90 * 1000
const DEFAULT_DOWNLOAD_TOTAL_TIMEOUT_MS = 60 * 60 * 1000
const isNetworkHttpStatus = status => status === 403 || status === 407 || status === 408 || status === 429 || (status >= 500 && status <= 526)

function requestTextWithFinalUrl(net, url, { headers: reqHeaders, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('用户已停止操作', 'AbortError'))
      return
    }
    const req = net.request({ method: 'GET', url, redirect: 'manual' })
    for (const [key, value] of Object.entries(reqHeaders || {})) {
      if (value != null) req.setHeader(key, String(value))
    }
    let settled = false
    let finalUrl = url
    let redirectCount = 0
    const cleanup = () => { signal?.removeEventListener('abort', onAbort) }
    const fail = error => {
      if (settled) return
      settled = true
      cleanup()
      reject(signal?.aborted ? (signal.reason || new DOMException('用户已停止操作', 'AbortError')) : error)
    }
    const succeed = value => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const onAbort = () => {
      try { req.abort() } catch {}
      fail(signal?.reason || new DOMException('用户已停止操作', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    req.on('redirect', (_statusCode, _method, redirectUrl) => {
      if (settled) return
      redirectCount += 1
      if (redirectCount > MAX_REDIRECTS) {
        try { req.abort() } catch {}
        fail(new Error('官方版本页面跳转次数过多'))
        return
      }
      try {
        finalUrl = new URL(redirectUrl, finalUrl).href
      } catch {
        try { req.abort() } catch {}
        fail(new Error('官方版本页面跳转地址无效'))
        return
      }
      req.followRedirect()
    })
    req.on('response', res => {
      const status = Number(res.statusCode) || 0
      const ok = status >= 200 && status < 300
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        if (settled) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buf.length
        if (size > MAX_METADATA_BYTES) {
          try { req.abort() } catch {}
          fail(new Error('官方版本页面响应过大'))
          return
        }
        chunks.push(buf)
      })
      res.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8')
        succeed({ ok, status, url: finalUrl, text: async () => bodyText })
      })
      res.on('aborted', () => fail(new Error('net::ERR_CONNECTION_CLOSED')))
      res.on('error', fail)
    })
    req.on('error', fail)
    req.end()
  })
}

// 优先使用 Electron Chromium 网络栈（自动继承 Windows 系统代理/PAC）；
// Electron net.fetch 返回的 Response.url 为空串，元数据重定向校验需通过 net.request 追踪真实 finalUrl。
export function createElectronNetFetch(net, fallbackFetch = globalThis.fetch) {
  if (!net || typeof net.fetch !== 'function') return fallbackFetch
  return (url, options = {}) => {
    const method = String(options?.method || 'GET').toUpperCase()
    if (options?.pobTrackFinalUrl && method === 'GET' && typeof net.request === 'function') {
      return requestTextWithFinalUrl(net, url, options)
    }
    const { pobTrackFinalUrl: _ignored, ...fetchOptions } = options || {}
    return net.fetch(url, fetchOptions)
  }
}

export function toNodeReadable(body) {
  if (body instanceof Readable || typeof body?.pipe === 'function') return body
  if (typeof body?.getReader === 'function') {
    try {
      return Readable.fromWeb(body)
    } catch {
      const reader = body.getReader()
      return Readable.from((async function * () {
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value?.length) yield value
          }
        } finally {
          reader.cancel().catch(() => {})
          reader.releaseLock?.()
        }
      })())
    }
  }
  if (typeof body?.[Symbol.asyncIterator] === 'function') return Readable.from(body)
  throw new Error('安装包响应流不可读')
}

async function metadata(url, signal, fetchImpl) {
  const activeFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
  const response = await activeFetch(url, {
    headers,
    redirect: 'follow',
    signal: combinedSignal(signal, 30000),
    pobTrackFinalUrl: true
  })
  if (!response.ok) {
    const status = Number(response.status) || 0
    const message = status === 403 || status === 429
      ? 'GitHub 官方页面暂时限制访问，请稍后重试' : `官方版本查询失败（HTTP ${status}）`
    throw Object.assign(new Error(message), { httpStatus: status, networkError: isNetworkHttpStatus(status) })
  }
  if (!response.url) throw new Error('官方版本页面缺少最终地址，无法校验来源')
  const finalUrl = new URL(response.url)
  if (finalUrl.origin !== GITHUB || finalUrl.search || finalUrl.hash) throw new Error('官方版本页面跳转地址无效')
  return { url: finalUrl.href, text: await response.text() }
}
const combinedSignal = (signal, timeout) => signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
export async function resolveRelease(component, { signal, fetchImpl } = {}) {
  if (component === 'charm') {
    const [data, load] = await Promise.all([metadata(CHARM_FEED, signal, fetchImpl), loadHtmlParser()])
    const $ = load(data.text, { xmlMode: true })
    const sha = $('feed > entry').first().children('id').text().match(/^tag:github\.com,2008:Grit::Commit\/([a-f0-9]{40})$/)?.[1]
    if (data.url !== CHARM_FEED || $('feed > id').text() !== 'tag:github.com,2008:/Chuanhsing/PoeCharm/commits/main' || !sha) {
      throw new Error('PoeCharm 官方提交订阅无效，无法确认最新版本')
    }
    return { version: sha, url: `https://codeload.github.com/Chuanhsing/PoeCharm/zip/${sha}` }
  }
  if (component !== 'pob') throw new Error('不支持的 PoB 组件')
  const latest = await metadata(`${GITHUB}${POB_REPO}/releases/latest`, signal, fetchImpl)
  const version = new URL(latest.url).pathname.match(/^\/PathOfBuildingCommunity\/PathOfBuilding\/releases\/tag\/(v?\d+(?:\.\d+){1,3})$/)?.[1]
  if (!version) throw new Error('无法确认官方 PoB 最新稳定版本')
  const assetsUrl = `${GITHUB}${POB_REPO}/releases/expanded_assets/${version}`
  const [assets, load] = await Promise.all([metadata(assetsUrl, signal, fetchImpl), loadHtmlParser()])
  if (assets.url !== assetsUrl) throw new Error('PoB 官方安装包列表跳转地址无效')
  const $ = load(assets.text)
  const prefix = `${POB_REPO}/releases/download/${version}/`
  const matches = $('a[href]').toArray().filter(link => {
    const href = $(link).attr('href')
    return href.startsWith(prefix) && /^PathOfBuildingCommunity-Portable(?:[-.][\d.]+)?\.zip$/i.test(href.slice(prefix.length))
  })
  if (matches.length !== 1) {
    throw new Error('未找到官方 PoB 稳定版 Portable 安装包')
  }
  const asset = $(matches[0])
  const digest = asset.closest('li').find('clipboard-copy[value^="sha256:"]').attr('value') || ''
  if (digest && !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('PoB 官方安装包校验信息无效')
  return { version, url: `${GITHUB}${asset.attr('href')}`, digest }
}

export async function download(release, destination, onProgress = () => {}, {
  signal: parentSignal,
  fetchImpl,
  resolveArchiveTotal = resolveGithubArchiveUncompressedTotal,
  responseTimeoutMs = DEFAULT_DOWNLOAD_RESPONSE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS,
  totalTimeoutMs = DEFAULT_DOWNLOAD_TOTAL_TIMEOUT_MS
} = {}) {
  const activeFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
  const downloadController = new AbortController()
  const signal = downloadController.signal
  const archiveRef = parseCodeloadArchiveUrl(release.url)
  const sizeController = archiveRef ? new AbortController() : null
  const onParentAbort = () => {
    const reason = parentSignal?.reason || new DOMException('用户已停止操作', 'AbortError')
    if (!downloadController.signal.aborted) downloadController.abort(reason)
    sizeController?.abort(reason)
  }
  let resolvedUncompressedTotal = 0
  let completed = false
  let received = 0
  let total = 0
  let maxPercent = -1
  let zipMeter = null
  let emitProgress = () => {}
  let responseTimer = null
  let idleTimer = null
  let totalTimer = null
  let lastActivityAt = Date.now()

  const clearResponseTimer = () => {
    if (responseTimer) {
      clearTimeout(responseTimer)
      responseTimer = null
    }
  }
  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }
  const clearTotalTimer = () => {
    if (totalTimer) {
      clearTimeout(totalTimer)
      totalTimer = null
    }
  }
  const abortWithTimeout = message => {
    if (!downloadController.signal.aborted) {
      downloadController.abort(new DOMException(message, 'TimeoutError'))
    }
  }
  // 单定时器自校准无数据停滞超时，避免高频 chunk 重建定时器，同时支持 600MB+ 大包慢速稳定下载。
  const armIdleTimer = () => {
    clearIdleTimer()
    if (completed || signal.aborted || !(idleTimeoutMs > 0)) return
    const remaining = idleTimeoutMs - (Date.now() - lastActivityAt)
    if (remaining <= 0) {
      abortWithTimeout('下载长时间无数据响应')
      return
    }
    idleTimer = setTimeout(armIdleTimer, remaining)
  }

  if (parentSignal?.aborted) {
    onParentAbort()
  } else if (parentSignal) {
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }

  if (!signal.aborted && totalTimeoutMs > 0) {
    totalTimer = setTimeout(() => abortWithTimeout('下载总时长超时'), totalTimeoutMs)
  }

  if (sizeController) {
    if (signal.aborted) sizeController.abort(signal.reason)
    resolveArchiveTotal(archiveRef, { signal: sizeController.signal, fetchImpl: activeFetch }).then(uncompressedTotal => {
      if (completed || signal.aborted || total > 0 || !(uncompressedTotal > 0)) return
      resolvedUncompressedTotal = uncompressedTotal
      if (received > 0) emitProgress()
    }).catch(() => {})
  }

  try {
    if (!signal.aborted && responseTimeoutMs > 0) {
      responseTimer = setTimeout(() => abortWithTimeout('下载连接超时'), responseTimeoutMs)
    }
    const response = await activeFetch(release.url, {
      signal,
      redirect: 'follow',
      headers: { 'User-Agent': headers['User-Agent'] }
    })
    clearResponseTimer()
    if (!response.ok || !response.body) {
      const status = Number(response.status) || 0
      throw Object.assign(new Error(`安装包下载失败（HTTP ${status}）`), {
        httpStatus: status,
        networkError: !response.body || isNetworkHttpStatus(status)
      })
    }
    total = Number(response.headers.get('content-length')) || 0
    if (total > 0) sizeController?.abort()
    else if (archiveRef) zipMeter = createZipStreamMeter()

    const hash = createHash('sha256')
    const samples = [{ time: Date.now(), bytes: 0 }]
    const currentSpeed = now => {
      while (samples.length > 2 && now - samples[1].time > 1500) samples.shift()
      const elapsedMs = now - samples[0].time
      if (elapsedMs < 200) return 0
      return Math.round(((received - samples[0].bytes) * 1000) / elapsedMs)
    }
    const computePercent = () => {
      let raw = null
      if (total > 0) raw = Math.min(99, Math.floor((received / total) * 100))
      else if (resolvedUncompressedTotal > 0 && zipMeter?.isUsable()) {
        const done = zipMeter.uncompressedDone()
        if (done != null) raw = Math.min(99, Math.floor((done / resolvedUncompressedTotal) * 100))
      }
      if (raw == null) return null
      maxPercent = Math.max(maxPercent, raw)
      return maxPercent
    }
    emitProgress = () => {
      if (completed || signal.aborted) return
      const now = Date.now()
      onProgress({ received, total, unit: 'bytes', percent: computePercent(), speed: currentSpeed(now) })
    }

    lastActivityAt = Date.now()
    armIdleTimer()

    const meter = new Transform({ transform(chunk, _encoding, callback) {
      if (chunk.length > 0) lastActivityAt = Date.now()
      received += chunk.length
      if (received > 2 * 1024 ** 3) return callback(new Error('安装包超过大小限制'))
      hash.update(chunk)
      zipMeter?.feed(chunk)
      const now = Date.now()
      if (now - samples.at(-1).time >= 100) samples.push({ time: now, bytes: received })
      emitProgress()
      callback(null, chunk)
    } })
    await pipeline(toNodeReadable(response.body), meter, createWriteStream(destination, { flags: 'wx' }), { signal })
    clearIdleTimer()
    if (release.digest && release.digest !== `sha256:${hash.digest('hex')}`) throw new Error('安装包校验失败')
    completed = true
    onProgress({ received, total: total || received, unit: 'bytes', percent: 100, speed: 0 })
  } catch (error) {
    if (!parentSignal?.aborted && signal.aborted && signal.reason?.name === 'TimeoutError') {
      throw signal.reason
    }
    throw error
  } finally {
    completed = true
    clearResponseTimer()
    clearIdleTimer()
    clearTotalTimer()
    parentSignal?.removeEventListener('abort', onParentAbort)
    sizeController?.abort()
  }
}

// Keep one archive handle: validate every path before creating output, then CRC-check
// all contents before extraction. Streaming writes report only completed disk writes.
export async function extractArchive(file, destination, { signal, onProgress = () => {} } = {}) {
  signal?.throwIfAborted()
  const { yauzl, NativeArchiveReader } = await loadArchiveModules()
  const handle = await fs.open(file, 'r')
  let zip
  try {
    const reader = new NativeArchiveReader(handle)
    const { size } = await handle.stat()
    zip = await new Promise((resolve, reject) => yauzl.fromRandomAccessReader(reader, size,
      { lazyEntries: true, strictFileNames: true, autoClose: false }, (error, value) => error ? reject(error) : resolve(value)))
  } catch (error) { await handle.close(); throw error }
  let archiveError
  const rememberError = error => { archiveError = error }
  zip.on('error', rememberError)
  const check = () => { signal?.throwIfAborted(); if (archiveError) throw archiveError }
  try {
    onProgress({ phase: 'verifying', received: 0, total: 0, unit: 'bytes', percent: null })
    const entries = [], seen = new Set()
    let total = 0
    await new Promise((resolve, reject) => {
      const cleanup = () => { zip.off('entry', entry); zip.off('end', end); zip.off('error', fail); signal?.removeEventListener('abort', abort) }
      const fail = error => { cleanup(); reject(error) }
      const abort = () => fail(signal.reason)
      const end = () => { cleanup(); resolve() }
      const entry = value => {
        try {
          check()
          const name = relativePath(value.fileName.replace(/\/$/, ''))
          const mode = (value.externalFileAttributes >>> 16) & 0xf000
          if (mode && mode !== 0x8000 && mode !== 0x4000) throw new Error('安装包包含链接或特殊文件')
          if (seen.has(name.toLowerCase())) throw new Error('安装包包含重复路径')
          seen.add(name.toLowerCase())
          total += value.uncompressedSize
          if (entries.length >= 100000 || total > 4 * 1024 ** 3) throw new Error('安装包解压大小超过限制')
          entries.push(value)
          zip.readEntry()
        } catch (error) { fail(error) }
      }
      zip.on('entry', entry); zip.once('end', end); zip.once('error', fail)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort(); else zip.readEntry()
    })
    for (const phase of ['verifying', 'extracting']) {
      let received = 0
      const report = (complete = false) => onProgress({ phase, received, total, unit: 'bytes',
        percent: complete ? 100 : total ? Math.min(99, Math.floor(received / total * 100)) : 0 })
      check(); report()
      if (phase === 'extracting') await fs.mkdir(destination, { recursive: true })
      for (const entry of entries) {
        check()
        const target = path.join(destination, entry.fileName)
        if (entry.fileName.endsWith('/')) {
          if (phase === 'extracting') await fs.mkdir(target, { recursive: true })
          continue
        }
        let output
        try {
          if (phase === 'extracting') {
            await fs.mkdir(path.dirname(target), { recursive: true })
            output = await fs.open(target, 'wx')
          }
          const input = await new Promise((resolve, reject) => zip.openReadStream(entry,
            (error, stream) => error ? reject(error) : resolve(stream)))
          let checksum = 0
          await consumeEntry(input, async chunk => {
            check()
            checksum = crc32(chunk, checksum)
            if (output) {
              let offset = 0
              while (offset < chunk.length) {
                check()
                const { bytesWritten } = await output.write(chunk, offset, chunk.length - offset)
                if (!bytesWritten) throw new Error('解压写入未完成')
                offset += bytesWritten; received += bytesWritten; report()
              }
            } else { received += chunk.length; report() }
          }, signal)
          if (checksum !== entry.crc32) throw new Error('安装包文件校验失败，请重新下载')
        } finally { await output?.close() }
      }
      check(); report(true)
    }
  } finally {
    try {
      await new Promise((resolve, reject) => {
        if (!zip.isOpen) return resolve()
        const cleanup = () => { zip.off('close', closed); zip.off('error', failed) }
        const closed = () => { cleanup(); resolve() }
        const failed = error => { cleanup(); reject(error) }
        zip.once('close', closed); zip.once('error', failed); zip.close()
      })
    } finally { zip.off('error', rememberError) }
  }
}

// yauzl 2's inflater wrapper overrides destroy() without emitting close. Await
// end + completed writes explicitly, with backpressure and cancellation.
function consumeEntry(input, consume, signal) {
  return new Promise((resolve, reject) => {
    let pending = Promise.resolve(), settled = false
    const cleanup = () => {
      input.off('data', data); input.off('end', end); input.off('error', fail)
      signal?.removeEventListener('abort', abort)
    }
    const fail = error => {
      if (settled) return
      settled = true
      input.destroy()
      pending.catch(() => {}).then(() => { cleanup(); reject(error) })
    }
    const abort = () => fail(signal.reason)
    const end = () => {
      if (settled) return
      pending.then(() => { if (!settled) { settled = true; cleanup(); resolve() } }, fail)
    }
    const data = chunk => {
      input.pause()
      pending = consume(chunk)
      pending.then(() => { if (!settled) input.resume() }, fail)
    }
    input.on('error', fail); input.once('end', end)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort(); else input.on('data', data)
  })
}
