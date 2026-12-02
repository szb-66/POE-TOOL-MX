import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'

export const PROTOCOL_VERSION = 1
export const ENGINE_API_VERSION = 1
export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024
export const MAX_BUNDLE_UNCOMPRESSED_BYTES = 8 * 1024 * 1024

const ENVELOPE_KEYS = new Set(['manifest', 'signature', 'keyId'])
const MANIFEST_KEYS = new Set([
  'protocolVersion',
  'engineApiVersion',
  'releaseId',
  'ruleSeq',
  'minAppVersion',
  'gameVersion',
  'notes',
  'createdAt',
  'bundle'
])
const BUNDLE_KEYS = new Set(['sha256', 'bytes', 'uncompressedBytes', 'codeSha256', 'patchesSha256'])
const PATCH_SERVER_KEYS = new Set(['cn', 'international'])
const PATCH_FIELDS = new Set([
  'addItems',
  'addStats',
  'patchStats',
  'addUnqueryableStats',
  'addCurrencyLabels',
  'addChartRegions'
])

const invalid = (message) => Object.assign(new Error(message), { code: 'ANALYSIS_RULES_INVALID', status: 400 })

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw invalid(`${label} 包含未知字段：${key}`)
  }
}

export function publicKeyId(publicKeyPem) {
  const key = createPublicKey(publicKeyPem)
  if (key.asymmetricKeyType !== 'ed25519') throw invalid('验签公钥必须是 Ed25519')
  return sha256(key.export({ type: 'spki', format: 'der' })).slice(0, 16)
}

export function createEmptyServerCatalogPatch() {
  return {
    addItems: [],
    addStats: [],
    patchStats: [],
    addUnqueryableStats: [],
    addCurrencyLabels: {},
    addChartRegions: {}
  }
}

export function normalizeCatalogPatches(patches) {
  if (!isPlainObject(patches)) throw invalid('catalogPatches 必须是对象')
  assertAllowedKeys(patches, PATCH_SERVER_KEYS, 'catalogPatches')
  const normalized = {}
  for (const server of ['cn', 'international']) {
    const raw = patches[server] === undefined ? createEmptyServerCatalogPatch() : patches[server]
    if (!isPlainObject(raw)) throw invalid(`catalogPatches.${server} 必须是对象`)
    assertAllowedKeys(raw, PATCH_FIELDS, `catalogPatches.${server}`)
    const addItems = raw.addItems === undefined ? [] : raw.addItems
    const addStats = raw.addStats === undefined ? [] : raw.addStats
    const patchStats = raw.patchStats === undefined ? [] : raw.patchStats
    const addUnqueryableStats = raw.addUnqueryableStats === undefined ? [] : raw.addUnqueryableStats
    const addCurrencyLabels = raw.addCurrencyLabels === undefined ? {} : raw.addCurrencyLabels
    const addChartRegions = raw.addChartRegions === undefined ? {} : raw.addChartRegions
    if (!Array.isArray(addItems) || !Array.isArray(addStats) || !Array.isArray(patchStats) || !Array.isArray(addUnqueryableStats)) {
      throw invalid(`catalogPatches.${server} 数组字段无效`)
    }
    if (!isPlainObject(addCurrencyLabels) || !isPlainObject(addChartRegions)) {
      throw invalid(`catalogPatches.${server} 对象字段无效`)
    }
    normalized[server] = {
      addItems,
      addStats,
      patchStats,
      addUnqueryableStats,
      addCurrencyLabels,
      addChartRegions
    }
  }
  return normalized
}

function validateManifestFields(manifest, expectedEngineApiVersion) {
  if (!isPlainObject(manifest)) throw invalid('规则清单 manifest 无效')
  assertAllowedKeys(manifest, MANIFEST_KEYS, 'manifest')
  if (manifest.protocolVersion !== PROTOCOL_VERSION) {
    throw invalid(`不支持的规则协议版本：${manifest.protocolVersion}`)
  }
  if (!Number.isSafeInteger(manifest.engineApiVersion) || manifest.engineApiVersion < 1) {
    throw invalid('engineApiVersion 无效')
  }
  if (expectedEngineApiVersion != null && manifest.engineApiVersion !== expectedEngineApiVersion) {
    throw invalid(`不兼容的引擎契约版本：期望 ${expectedEngineApiVersion}，实际 ${manifest.engineApiVersion}`)
  }
  if (typeof manifest.releaseId !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(manifest.releaseId)) {
    throw invalid('releaseId 格式无效')
  }
  if (!Number.isSafeInteger(manifest.ruleSeq) || manifest.ruleSeq < 1) {
    throw invalid('ruleSeq 必须是正整数')
  }
  if (typeof manifest.minAppVersion !== 'string' || !/^[a-zA-Z0-9._-]{1,32}$/.test(manifest.minAppVersion)) {
    throw invalid('minAppVersion 格式无效')
  }
  if (typeof manifest.gameVersion !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(manifest.gameVersion)) {
    throw invalid('gameVersion 格式无效')
  }
  if (typeof manifest.notes !== 'string' || manifest.notes.length > 2000 || manifest.notes.includes('\0')) {
    throw invalid('notes 格式无效或超长')
  }
  if (typeof manifest.createdAt !== 'string' || manifest.createdAt.length > 64 || !Number.isFinite(Date.parse(manifest.createdAt))) {
    throw invalid('createdAt 格式无效')
  }
  const bundle = manifest.bundle
  if (!isPlainObject(bundle)) throw invalid('bundle 描述符无效')
  assertAllowedKeys(bundle, BUNDLE_KEYS, 'bundle')
  if (typeof bundle.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(bundle.sha256)) {
    throw invalid('bundle.sha256 无效')
  }
  if (!Number.isSafeInteger(bundle.bytes) || bundle.bytes < 1 || bundle.bytes > MAX_BUNDLE_BYTES) {
    throw invalid('bundle.bytes 超出允许范围')
  }
  if (!Number.isSafeInteger(bundle.uncompressedBytes) || bundle.uncompressedBytes < 1 || bundle.uncompressedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
    throw invalid('bundle.uncompressedBytes 超出允许范围')
  }
  if (typeof bundle.codeSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(bundle.codeSha256)) {
    throw invalid('bundle.codeSha256 无效')
  }
  if (typeof bundle.patchesSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(bundle.patchesSha256)) {
    throw invalid('bundle.patchesSha256 无效')
  }
  return manifest
}

export function verifyRulesEnvelope(envelope, publicKeyPem, { engineApiVersion = ENGINE_API_VERSION } = {}) {
  if (!isPlainObject(envelope)) throw invalid('规则签名信封无效')
  assertAllowedKeys(envelope, ENVELOPE_KEYS, 'envelope')
  if (!isPlainObject(envelope.manifest) || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) {
    throw invalid('规则签名格式无效')
  }
  if (typeof envelope.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(envelope.keyId)) {
    throw invalid('规则公钥指纹 keyId 格式无效')
  }
  const key = createPublicKey(publicKeyPem)
  if (key.asymmetricKeyType !== 'ed25519') throw invalid('验签公钥必须是 Ed25519')
  const expectedKeyId = sha256(key.export({ type: 'spki', format: 'der' })).slice(0, 16)
  if (envelope.keyId !== expectedKeyId) {
    throw invalid('规则公钥指纹 keyId 不匹配')
  }
  const payloadBytes = Buffer.from(canonicalJson(envelope.manifest))
  const verified = verify(null, payloadBytes, key, Buffer.from(envelope.signature, 'base64'))
  if (!verified) {
    throw invalid('规则 Ed25519 签名校验失败')
  }
  return validateManifestFields(envelope.manifest, engineApiVersion)
}

export function decodeRulesBundle(gzipBytes, bundleDescriptor) {
  if (!isPlainObject(bundleDescriptor)) throw invalid('bundle 描述符无效')
  const bytes = Buffer.isBuffer(gzipBytes) ? gzipBytes : Buffer.from(gzipBytes)
  if (bytes.length !== bundleDescriptor.bytes || bytes.length > MAX_BUNDLE_BYTES || sha256(bytes) !== bundleDescriptor.sha256) {
    throw invalid('规则包对象大小或 SHA-256 校验失败')
  }
  let raw
  try {
    raw = gunzipSync(bytes, { maxOutputLength: MAX_BUNDLE_UNCOMPRESSED_BYTES })
  } catch (error) {
    throw invalid(`规则包解压失败或超出大小上限：${error?.message || 'unknown'}`)
  }
  if (raw.length !== bundleDescriptor.uncompressedBytes || raw.length > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
    throw invalid('规则包解压大小不一致')
  }
  let parsed
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    throw invalid('规则包 JSON 解析失败')
  }
  if (!isPlainObject(parsed)) throw invalid('规则包载荷必须是对象')
  if (parsed.protocolVersion !== PROTOCOL_VERSION) {
    throw invalid(`规则包载荷协议版本无效：${parsed.protocolVersion}`)
  }
  if (!Number.isSafeInteger(parsed.engineApiVersion) || parsed.engineApiVersion < 1) {
    throw invalid('规则包载荷 engineApiVersion 无效')
  }
  if (typeof parsed.code !== 'string' || !parsed.code.trim()) {
    throw invalid('规则包缺少有效分析引擎代码')
  }
  const catalogPatches = normalizeCatalogPatches(parsed.catalogPatches)
  if (sha256(parsed.code) !== bundleDescriptor.codeSha256) {
    throw invalid('规则包代码 SHA-256 校验失败')
  }
  if (sha256(canonicalJson(catalogPatches)) !== bundleDescriptor.patchesSha256) {
    throw invalid('规则包目录补丁 SHA-256 校验失败')
  }
  return {
    protocolVersion: parsed.protocolVersion,
    engineApiVersion: parsed.engineApiVersion,
    code: parsed.code,
    catalogPatches
  }
}

export function buildSignedRulesRelease(
  {
    code,
    catalogPatches,
    releaseId,
    ruleSeq,
    minAppVersion = '2.2.0',
    gameVersion = '3.30.0',
    notes = '',
    createdAt = new Date().toISOString()
  },
  privateKeyPem
) {
  if (typeof code !== 'string' || !code.trim()) throw invalid('分析引擎代码不能为空')
  const normalizedPatches = normalizeCatalogPatches(catalogPatches)
  const bundlePayload = {
    protocolVersion: PROTOCOL_VERSION,
    engineApiVersion: ENGINE_API_VERSION,
    code,
    catalogPatches: normalizedPatches
  }
  const raw = Buffer.from(canonicalJson(bundlePayload), 'utf8')
  if (raw.length > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
    throw invalid(`规则包解压体积超限：${raw.length} > ${MAX_BUNDLE_UNCOMPRESSED_BYTES}`)
  }
  const gzipBytes = gzipSync(raw, { level: 9, mtime: 0 })
  if (gzipBytes.length > MAX_BUNDLE_BYTES) {
    throw invalid(`规则包压缩体积超限：${gzipBytes.length} > ${MAX_BUNDLE_BYTES}`)
  }

  const manifest = validateManifestFields({
    protocolVersion: PROTOCOL_VERSION,
    engineApiVersion: ENGINE_API_VERSION,
    releaseId,
    ruleSeq,
    minAppVersion,
    gameVersion,
    notes,
    createdAt,
    bundle: {
      sha256: sha256(gzipBytes),
      bytes: gzipBytes.length,
      uncompressedBytes: raw.length,
      codeSha256: sha256(code),
      patchesSha256: sha256(canonicalJson(normalizedPatches))
    }
  }, ENGINE_API_VERSION)

  const key = createPrivateKey(privateKeyPem)
  if (key.asymmetricKeyType !== 'ed25519') throw invalid('签名私钥必须是 Ed25519')
  const pubKey = createPublicKey(key)
  const keyId = sha256(pubKey.export({ type: 'spki', format: 'der' })).slice(0, 16)
  const canonicalManifest = canonicalJson(manifest)
  const signature = sign(null, Buffer.from(canonicalManifest), key).toString('base64')
  const envelope = { manifest, signature, keyId }
  const manifestHash = sha256(canonicalManifest)
  const uploadPackage = {
    formatVersion: 1,
    envelope,
    bundleBase64: gzipBytes.toString('base64')
  }

  return { envelope, manifestHash, gzipBytes, uploadPackage }
}
