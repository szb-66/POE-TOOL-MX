import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import {
  ENGINE_API_VERSION,
  MAX_BUNDLE_BYTES,
  MAX_BUNDLE_UNCOMPRESSED_BYTES,
  PROTOCOL_VERSION,
  buildSignedRulesRelease,
  canonicalJson,
  createEmptyServerCatalogPatch,
  decodeRulesBundle,
  publicKeyId,
  sha256,
  verifyRulesEnvelope
} from '../shared/analysisRulesProtocol.js'

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

function samplePatches() {
  return {
    cn: createEmptyServerCatalogPatch(),
    international: createEmptyServerCatalogPatch()
  }
}

test('analysisRulesProtocol: 规范签名、验签与解包完整闭环', () => {
  assert.equal(PROTOCOL_VERSION, 1)
  assert.equal(ENGINE_API_VERSION, 1)
  assert.equal(MAX_BUNDLE_BYTES, 4 * 1024 * 1024)
  assert.equal(MAX_BUNDLE_UNCOMPRESSED_BYTES, 8 * 1024 * 1024)

  const { privateKey, publicKey } = createKeyPair()
  const code = 'globalThis.__ANALYSIS_ENGINE__ = { ENGINE_API_VERSION: 1 };'
  const patches = samplePatches()
  patches.cn.addItems.push({ type: '新赛季戒指', name: '', category: 'accessory', unique: false })

  const release = buildSignedRulesRelease(
    {
      code,
      catalogPatches: patches,
      releaseId: '20261202-01',
      ruleSeq: 2026120201,
      minAppVersion: '2.2.0',
      gameVersion: '3.30.0',
      notes: '测试发布说明',
      createdAt: '2026-12-02T09:00:00.000Z'
    },
    privateKey
  )

  assert.equal(release.envelope.keyId, publicKeyId(publicKey))
  assert.equal(release.manifestHash, sha256(canonicalJson(release.envelope.manifest)))
  assert.equal(release.uploadPackage.formatVersion, 1)
  assert.equal(
    Buffer.from(release.uploadPackage.bundleBase64, 'base64').equals(release.gzipBytes),
    true
  )

  const manifest = verifyRulesEnvelope(release.envelope, publicKey)
  assert.equal(manifest.releaseId, '20261202-01')
  assert.equal(manifest.ruleSeq, 2026120201)

  const decoded = decodeRulesBundle(release.gzipBytes, manifest.bundle)
  assert.equal(decoded.code, code)
  assert.deepEqual(decoded.catalogPatches.cn.addItems, patches.cn.addItems)
})

test('analysisRulesProtocol: canonicalJson 对嵌套对象键稳定排序', () => {
  const a = canonicalJson({ b: 1, a: { d: 2, c: [3, { y: 1, x: 2 }] } })
  const b = canonicalJson({ a: { c: [3, { x: 2, y: 1 }], d: 2 }, b: 1 })
  assert.equal(a, b)
})

test('analysisRulesProtocol: 篡改 manifest、签名、公钥、协议版本与未知字段均被拒绝', () => {
  const pairA = createKeyPair()
  const pairB = createKeyPair()
  const release = buildSignedRulesRelease(
    {
      code: 'globalThis.__ANALYSIS_ENGINE__ = { ENGINE_API_VERSION: 1 };',
      catalogPatches: samplePatches(),
      releaseId: '20261202-02',
      ruleSeq: 2026120202
    },
    pairA.privateKey
  )

  // 错误公钥（keyId 不匹配）
  assert.throws(() => verifyRulesEnvelope(release.envelope, pairB.publicKey), /keyId/)

  // 篡改 manifest 字段
  const tamperedManifest = structuredClone(release.envelope)
  tamperedManifest.manifest.notes = 'tampered'
  assert.throws(() => verifyRulesEnvelope(tamperedManifest, pairA.publicKey), /签名校验失败/)

  // 篡改签名
  const tamperedSig = structuredClone(release.envelope)
  tamperedSig.signature = `${tamperedSig.signature[0] === 'A' ? 'B' : 'A'}${tamperedSig.signature.slice(1)}`
  assert.throws(() => verifyRulesEnvelope(tamperedSig, pairA.publicKey), /签名校验失败/)

  // 引擎契约版本不匹配
  assert.throws(() => verifyRulesEnvelope(release.envelope, pairA.publicKey, { engineApiVersion: 2 }), /引擎契约版本/)

  // envelope 含未知字段
  const extraFieldEnv = { ...release.envelope, extra: 1 }
  assert.throws(() => verifyRulesEnvelope(extraFieldEnv, pairA.publicKey), /未知字段/)
})

test('analysisRulesProtocol: 篡改 gzip 对象、代码哈希或解压大小上限被拒绝', () => {
  const { privateKey, publicKey } = createKeyPair()
  const release = buildSignedRulesRelease(
    {
      code: 'globalThis.__ANALYSIS_ENGINE__ = { ENGINE_API_VERSION: 1 };',
      catalogPatches: samplePatches(),
      releaseId: '20261202-03',
      ruleSeq: 2026120203
    },
    privateKey
  )
  const manifest = verifyRulesEnvelope(release.envelope, publicKey)

  // 篡改 gzip 字节
  const corrupted = Buffer.from(release.gzipBytes)
  corrupted[corrupted.length - 1] ^= 0xff
  assert.throws(() => decodeRulesBundle(corrupted, manifest.bundle), /SHA-256/)

  // 篡改 codeSha256 导致与内容不一致
  const badCodeDesc = { ...manifest.bundle, codeSha256: '0'.repeat(64) }
  assert.throws(() => decodeRulesBundle(release.gzipBytes, badCodeDesc), /代码 SHA-256/)

  // 篡改 patchesSha256
  const badPatchDesc = { ...manifest.bundle, patchesSha256: 'f'.repeat(64) }
  assert.throws(() => decodeRulesBundle(release.gzipBytes, badPatchDesc), /目录补丁 SHA-256/)

  // 超大解压内容被 gunzip maxOutputLength 拦截
  const hugeRaw = Buffer.alloc(MAX_BUNDLE_UNCOMPRESSED_BYTES + 1024, 'a')
  const hugeGzip = gzipSync(hugeRaw)
  assert.throws(
    () => decodeRulesBundle(hugeGzip, {
      sha256: sha256(hugeGzip),
      bytes: hugeGzip.length,
      uncompressedBytes: hugeRaw.length,
      codeSha256: '0'.repeat(64),
      patchesSha256: '0'.repeat(64)
    }),
    /解压失败|超出/
  )
})
