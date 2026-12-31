import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import {
  MAX_OBJECT_BYTES,
  canonicalJson,
  decodeObject,
  entryBucket,
  entryKey,
  sha256,
  validateEntry,
  verifyEnvelope
} from '../../../shared/localizationProtocol.js'

const gunzipAsync = promisify(gunzip)
const connectionErrors = new Set(['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'])
const RETRYABLE_OBJECT_ERROR_CODES = new Set(['LOCALIZATION_RESOURCE_UNAVAILABLE', 'TRANSLATION_INVALID'])
const DEFAULT_OBJECT_RETRIES = 2
const DEFAULT_RETRY_DELAY_MS = 200
const VERIFY_CONCURRENCY = 4
export const DEFAULT_LOCALIZATION_RESOURCE_BASE_URL = 'https://api.poetool.cn'

const wait = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve())
const invalidObject = (message) => Object.assign(new Error(message), { code: 'TRANSLATION_INVALID', status: 400 })
const plainObject = (value) => value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

export function localizationBaseUrl(value = DEFAULT_LOCALIZATION_RESOURCE_BASE_URL, allowLoopbackHttp = false) {
  const url = new URL(value)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || (url.protocol !== 'https:' && !(allowLoopbackHttp && loopback && url.protocol === 'http:'))) throw new Error('翻译资源地址必须为 HTTPS；内部测试仅允许本机 HTTP 入口')
  return url.origin
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const next = `${file}.${randomUUID()}.next`
  try { fs.writeFileSync(next, JSON.stringify(value)); fs.renameSync(next, file) }
  finally { if (fs.existsSync(next)) fs.unlinkSync(next) }
}

export async function writeJsonAtomicAsync(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const next = `${file}.${randomUUID()}.next`
  try {
    await fsp.writeFile(next, JSON.stringify(value), 'utf8')
    await fsp.rename(next, file)
  } finally {
    await fsp.rm(next, { force: true }).catch(() => { /* 清理写入失败的临时文件可忽略 */ })
  }
}

async function writeBytesAtomicAsync(file, bytes) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const next = `${file}.${randomUUID()}.next`
  try {
    await fsp.writeFile(next, bytes)
    await fsp.rename(next, file)
  } finally {
    await fsp.rm(next, { force: true }).catch(() => { /* 清理写入失败的临时文件可忽略 */ })
  }
}

export async function decodeObjectAsync(bytes, descriptor) {
  if (bytes.length !== descriptor.bytes || sha256(bytes) !== descriptor.sha256) {
    throw invalidObject('资源对象哈希或大小不一致')
  }
  const raw = await gunzipAsync(bytes, { maxOutputLength: MAX_OBJECT_BYTES })
  if (raw.length !== descriptor.uncompressedBytes) {
    throw invalidObject('资源对象解压大小不一致')
  }
  const value = JSON.parse(raw.toString('utf8'))
  if (!plainObject(value) || value.protocolVersion !== 1 || !Array.isArray(value.entries) || value.entries.length !== descriptor.entries) {
    throw invalidObject('资源对象内容无效')
  }
  const seen = new Set()
  const entries = new Array(value.entries.length)
  const yieldBudgetMs = 12
  let sliceStart = Date.now()
  for (let i = 0; i < value.entries.length; i += 1) {
    const entry = validateEntry(value.entries[i])
    const key = entryKey(entry)
    const bucket = descriptor.bucket.length === 2 ? sha256(key).slice(0, 2) : entryBucket(entry)
    if (seen.has(key) || bucket !== descriptor.bucket) throw invalidObject('资源分桶或重复条目无效')
    seen.add(key)
    entries[i] = entry
    if (i > 0 && i % 500 === 0 && i + 1 < value.entries.length && Date.now() - sliceStart >= yieldBudgetMs) {
      await new Promise(resolve => setImmediate(resolve))
      sliceStart = Date.now()
    }
  }
  return entries
}

async function readBounded(response, limit) {
  const length = response.headers.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) throw new Error('翻译资源响应大小超出限制')
  const parts = []
  let size = 0
  if (!response.body) return Buffer.alloc(0)
  for await (const part of response.body) {
    size += part.byteLength
    if (size > limit) throw new Error('翻译资源响应大小超出限制')
    parts.push(Buffer.from(part))
  }
  return Buffer.concat(parts)
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await worker(items[current], current)
    }
  })
  await Promise.all(workers)
  return results
}

export class LocalizationDownloader {
  constructor({
    storageRoot,
    baseUrl = DEFAULT_LOCALIZATION_RESOURCE_BASE_URL,
    publicKey,
    publicKeyFile,
    allowLoopbackHttp = false,
    fetchImpl = fetch,
    objectRetries = DEFAULT_OBJECT_RETRIES,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS
  } = {}) {
    this.storageRoot = storageRoot
    this.baseUrl = localizationBaseUrl(baseUrl, allowLoopbackHttp)
    this.publicKey = publicKey
    this.publicKeyFile = publicKeyFile
    this.fetchImpl = fetchImpl
    this.objectRetries = Math.max(0, Math.trunc(Number(objectRetries) || 0))
    this.retryDelayMs = Math.max(0, Number(retryDelayMs) || 0)
    this.pending = null
    this.lastCheckedEnvelope = null
    // Tracks canonicalJson(descriptor) keys whose exact SHA-256 compressed bytes have already passed full gunzip+validation.
    // Re-reads still verify compressed byte length and SHA-256 on disk without repeating 3 rounds of full gunzip.
    this.validatedObjectKeys = new Set()
  }
  key() {
    if (this.publicKey) return this.publicKey
    try { return fs.readFileSync(this.publicKeyFile, 'utf8') }
    catch { throw new Error('未配置翻译资源发布公钥，无法验证更新') }
  }
  async keyAsync() {
    if (this.publicKey) return this.publicKey
    try { return await fsp.readFile(this.publicKeyFile, 'utf8') }
    catch { throw new Error('未配置翻译资源发布公钥，无法验证更新') }
  }
  async request(relative, headers = {}, limit = 2 * 1024 * 1024) {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${relative}`, { headers, redirect: 'error', signal: AbortSignal.timeout(45000) })
      if (response.status === 304) return { response, bytes: null }
      if (!response.ok) throw Object.assign(new Error(`翻译资源请求失败（HTTP ${response.status}）`), { code: response.status >= 500 && response.status < 600 ? 'LOCALIZATION_RESOURCE_UNAVAILABLE' : 'LOCALIZATION_RESOURCE_HTTP_ERROR' })
      return { response, bytes: await readBounded(response, limit) }
    } catch (error) {
      if (['TimeoutError', 'AbortError'].includes(error.name) || connectionErrors.has(error.code) || connectionErrors.has(error.cause?.code)) {
        throw Object.assign(new Error('无法连接翻译资源服务，请检查网络连接后重试', { cause: error }), { code: 'LOCALIZATION_RESOURCE_UNAVAILABLE' })
      }
      throw error
    }
  }
  objectPath(hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('翻译资源对象标识无效')
    return path.join(this.storageRoot, 'objects', hash)
  }
  cachedObject(descriptor, decodedObjects) {
    try {
      const bytes = fs.readFileSync(this.objectPath(descriptor.sha256))
      const cacheKey = canonicalJson(descriptor)
      // Reuse only decoding work; every read still verifies the signed object's bytes.
      if (decodedObjects?.has(cacheKey) && bytes.length === descriptor.bytes && sha256(bytes) === descriptor.sha256) {
        return decodedObjects.get(cacheKey)
      }
      const entries = decodeObject(bytes, descriptor)
      this.validatedObjectKeys.add(cacheKey)
      decodedObjects?.set(cacheKey, entries)
      return entries
    } catch { return null }
  }
  async verifyCachedObjectAsync(descriptor, decodedObjects = null) {
    const cacheKey = canonicalJson(descriptor)
    try {
      const bytes = await fsp.readFile(this.objectPath(descriptor.sha256))
      if (bytes.length !== descriptor.bytes || sha256(bytes) !== descriptor.sha256) {
        this.validatedObjectKeys.delete(cacheKey)
        return null
      }
      if (decodedObjects?.has(cacheKey)) {
        return decodedObjects.get(cacheKey)
      }
      if (!decodedObjects && this.validatedObjectKeys.has(cacheKey)) {
        return true
      }
      const entries = await decodeObjectAsync(bytes, descriptor)
      this.validatedObjectKeys.add(cacheKey)
      decodedObjects?.set(cacheKey, entries)
      return entries
    } catch {
      return null
    }
  }
  missing(manifest) { return manifest.objects.filter(object => !this.cachedObject(object)) }
  async missingAsync(manifest) {
    const flags = await mapWithConcurrency(manifest.objects, VERIFY_CONCURRENCY, async (descriptor) => (
      Boolean(await this.verifyCachedObjectAsync(descriptor))
    ))
    return manifest.objects.filter((_object, index) => !flags[index])
  }
  readEnvelope(file) {
    const value = JSON.parse(fs.readFileSync(path.join(this.storageRoot, file), 'utf8'))
    const envelope = value.envelope || value
    const manifest = verifyEnvelope(envelope, this.key())
    return { envelope, manifest }
  }
  async readEnvelopeAsync(file) {
    const value = JSON.parse(await fsp.readFile(path.join(this.storageRoot, file), 'utf8'))
    const envelope = value.envelope || value
    const manifest = verifyEnvelope(envelope, await this.keyAsync())
    return { envelope, manifest }
  }
  loadBundle({ envelope, manifest }, decodedObjects) {
    const entries = manifest.objects.flatMap(object => {
      const part = this.cachedObject(object, decodedObjects)
      if (!part) throw new Error('翻译缓存缺失或校验失败')
      return part
    })
    if (entries.length !== manifest.entryCount) throw new Error('翻译条目数量不一致')
    return { envelope, manifest, entries }
  }
  async loadBundleAsync({ envelope, manifest }, decodedObjects = new Map()) {
    const parts = await mapWithConcurrency(manifest.objects, VERIFY_CONCURRENCY, async (descriptor) => {
      const part = await this.verifyCachedObjectAsync(descriptor, decodedObjects)
      if (!part || !Array.isArray(part)) throw new Error('翻译缓存缺失或校验失败')
      return part
    })
    const entries = parts.flat()
    if (entries.length !== manifest.entryCount) throw new Error('翻译条目数量不一致')
    return { envelope, manifest, entries }
  }
  load(file = 'active.json', decodedObjects) {
    try { return this.loadBundle(this.readEnvelope(file), decodedObjects) }
    catch { return null }
  }
  async loadAsync(file = 'active.json', decodedObjects = new Map()) {
    try { return await this.loadBundleAsync(await this.readEnvelopeAsync(file), decodedObjects) }
    catch { return null }
  }
  loadRevision(releaseId) {
    if (typeof releaseId !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(releaseId)) return null
    const bundle = this.load(`releases/${releaseId}.json`)
    return bundle?.manifest.releaseId === releaseId ? bundle : null
  }
  async loadRevisionAsync(releaseId) {
    if (typeof releaseId !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(releaseId)) return null
    const bundle = await this.loadAsync(`releases/${releaseId}.json`)
    return bundle?.manifest.releaseId === releaseId ? bundle : null
  }
  loadCachedHistory() {
    let files
    try { files = fs.readdirSync(path.join(this.storageRoot, 'releases'), { withFileTypes: true }) }
    catch { return null }
    const candidates = []
    for (const file of files) {
      if (!file.isFile() || !/^[a-zA-Z0-9._-]{1,80}\.json$/.test(file.name)) continue
      try {
        const candidate = this.readEnvelope(path.join('releases', file.name))
        if (file.name === `${candidate.manifest.releaseId}.json`) candidates.push(candidate)
      } catch { /* 跳过不可信的历史清单 */ }
    }
    const createdAt = candidate => Date.parse(candidate.manifest.createdAt) || 0
    candidates.sort((a, b) => createdAt(b) - createdAt(a) || a.manifest.releaseId.localeCompare(b.manifest.releaseId))
    for (const candidate of candidates) {
      try { return this.loadBundle(candidate) }
      catch { /* 缓存对象不完整，检查下一个历史版本 */ }
    }
    return null
  }
  async loadCachedHistoryAsync() {
    let files
    try { files = await fsp.readdir(path.join(this.storageRoot, 'releases'), { withFileTypes: true }) }
    catch { return null }
    const candidates = []
    for (const file of files) {
      if (!file.isFile() || !/^[a-zA-Z0-9._-]{1,80}\.json$/.test(file.name)) continue
      try {
        const candidate = await this.readEnvelopeAsync(path.join('releases', file.name))
        if (file.name === `${candidate.manifest.releaseId}.json`) candidates.push(candidate)
      } catch { /* 跳过不可信的历史清单 */ }
    }
    const createdAt = candidate => Date.parse(candidate.manifest.createdAt) || 0
    candidates.sort((a, b) => createdAt(b) - createdAt(a) || a.manifest.releaseId.localeCompare(b.manifest.releaseId))
    for (const candidate of candidates) {
      try { return await this.loadBundleAsync(candidate) }
      catch { /* 缓存对象不完整，检查下一个历史版本 */ }
    }
    return null
  }
  async downloadObjectWithRetry(descriptor) {
    let lastError = null
    for (let attempt = 0; attempt <= this.objectRetries; attempt += 1) {
      try {
        const { bytes } = await this.request(`/resources/objects/${descriptor.sha256}`, {}, descriptor.bytes)
        await decodeObjectAsync(bytes, descriptor)
        return bytes
      } catch (error) {
        lastError = error
        const retryable = RETRYABLE_OBJECT_ERROR_CODES.has(error?.code)
        if (!retryable || attempt >= this.objectRetries) throw error
        await wait(this.retryDelayMs * (attempt + 1))
      }
    }
    throw lastError
  }
  async check({ preservePending = false } = {}) {
    const key = await this.keyAsync()
    const channelFile = path.join(this.storageRoot, 'channel.json')
    let cached
    try { cached = JSON.parse(await fsp.readFile(channelFile, 'utf8')) } catch { /* 首次检查 */ }
    const headers = cached?.etag ? { 'if-none-match': cached.etag } : {}
    const { response, bytes } = await this.request('/resources/poe1/steam/stable.json', headers)
    const envelope = response.status === 304 ? cached?.envelope : JSON.parse(bytes.toString('utf8'))
    const manifest = verifyEnvelope(envelope, key)
    if (!preservePending) {
      this.pending = envelope
    }
    this.lastCheckedEnvelope = envelope
    await writeJsonAtomicAsync(channelFile, { envelope, etag: response.headers.get('etag') || cached?.etag || '' })
    const missing = await this.missingAsync(manifest)
    return { releaseId: manifest.releaseId, gameVersion: manifest.gameVersion, entryCount: manifest.entryCount, missingObjects: missing.length, totalObjects: manifest.objects.length, downloadBytes: missing.reduce((total, object) => total + object.bytes, 0) }
  }
  async download(onProgress = () => {}, { envelope: explicitEnvelope = null } = {}) {
    const envelope = explicitEnvelope || this.pending
    if (!envelope) throw new Error('请先手动检查翻译资源更新')
    const manifest = verifyEnvelope(envelope, await this.keyAsync())
    const missing = await this.missingAsync(manifest)
    let downloadedBytes = 0
    for (let index = 0; index < missing.length; index++) {
      const descriptor = missing[index]
      const bytes = await this.downloadObjectWithRetry(descriptor)
      const destination = this.objectPath(descriptor.sha256)
      await writeBytesAtomicAsync(destination, bytes)
      this.validatedObjectKeys.add(canonicalJson(descriptor))
      downloadedBytes += bytes.length
      onProgress({ phase: 'download', completed: index + 1, total: missing.length, downloadedBytes })
    }
    // Commit only after every object is confirmed intact on disk (reuses prior decode proofs; verifies SHA-256 asynchronously).
    const verified = await mapWithConcurrency(manifest.objects, VERIFY_CONCURRENCY, (descriptor) => (
      this.verifyCachedObjectAsync(descriptor)
    ))
    if (verified.some((item) => !item)) throw new Error('翻译资源未下载完整，已保留旧版本')
    await writeJsonAtomicAsync(path.join(this.storageRoot, 'releases', `${manifest.releaseId}.json`), envelope)
    await writeJsonAtomicAsync(path.join(this.storageRoot, 'ready.json'), envelope)
    return { releaseId: manifest.releaseId, downloadedBytes, downloadedObjects: missing.length, totalObjects: manifest.objects.length }
  }
  activate(envelope) {
    const manifest = verifyEnvelope(envelope, this.key())
    writeJsonAtomic(path.join(this.storageRoot, 'releases', `${manifest.releaseId}.json`), envelope)
    writeJsonAtomic(path.join(this.storageRoot, 'active.json'), envelope)
    return sha256(canonicalJson(envelope.manifest))
  }
  async activateAsync(envelope) {
    const manifest = verifyEnvelope(envelope, await this.keyAsync())
    await writeJsonAtomicAsync(path.join(this.storageRoot, 'releases', `${manifest.releaseId}.json`), envelope)
    await writeJsonAtomicAsync(path.join(this.storageRoot, 'active.json'), envelope)
    return sha256(canonicalJson(envelope.manifest))
  }
}
