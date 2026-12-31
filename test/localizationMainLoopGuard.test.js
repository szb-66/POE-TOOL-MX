import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash, generateKeyPairSync } from 'node:crypto'
import {
  hashGgpkIndex,
  hashGgpkIndexAsync,
  murmurHash2Utf16Lower
} from '../electron/modules/localization/ggpkReader.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationVersionMonitor } from '../electron/modules/localization/versionMonitor.js'
import {
  ClientDictionaryOverlayController,
  readClientIndexFingerprintAsync
} from '../electron/modules/localization/clientDictionaryAligner.js'
import { buildRelease } from '../shared/localizationProtocol.js'

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest()
}

function encodeUtf16Null(text) {
  return Buffer.concat([Buffer.from(text, 'utf16le'), Buffer.from([0, 0])])
}

function makeFileRecord(name, data, overrideHash = null) {
  const nameBuf = encodeUtf16Null(name)
  const nameChars = name.length + 1
  const headerSize = 44 + nameBuf.length
  const totalLength = headerSize + data.length
  const head = Buffer.alloc(44)
  head.writeUInt32LE(totalLength, 0)
  head.write('FILE', 4, 'ascii')
  head.writeInt32LE(nameChars, 8)
  ;(overrideHash || sha256Buf(data)).copy(head, 12)
  return Buffer.concat([head, nameBuf, data])
}

function makeDirRecord(name, entries) {
  const sorted = [...entries].sort((a, b) => a.nameHash - b.nameHash)
  const nameBuf = encodeUtf16Null(name)
  const nameChars = name.length + 1
  const totalLength = 48 + nameBuf.length + sorted.length * 12
  const head = Buffer.alloc(48)
  head.writeUInt32LE(totalLength, 0)
  head.write('PDIR', 4, 'ascii')
  head.writeInt32LE(nameChars, 8)
  head.writeInt32LE(sorted.length, 12)
  const body = Buffer.alloc(sorted.length * 12)
  for (let i = 0; i < sorted.length; i += 1) {
    body.writeUInt32LE(sorted[i].nameHash >>> 0, i * 12)
    body.writeBigInt64LE(BigInt(sorted[i].offset), i * 12 + 4)
  }
  return Buffer.concat([head, nameBuf, body])
}

function createSyntheticGgpk(filePath, indexBytes, { includePoeHelperDir = false, tamperHash = false } = {}) {
  const ggpkHeaderSize = 28
  const indexRecord = makeFileRecord(
    '_.index.bin',
    indexBytes,
    tamperHash ? Buffer.alloc(32, 0xaa) : null
  )
  const indexOffset = ggpkHeaderSize
  const bundlesEntries = [{ nameHash: murmurHash2Utf16Lower('_.index.bin'), offset: indexOffset }]
  let cursor = indexOffset + indexRecord.length
  const extraBuffers = []
  if (includePoeHelperDir) {
    const poeHelperRecord = makeDirRecord('PoEHelper', [])
    bundlesEntries.push({ nameHash: murmurHash2Utf16Lower('PoEHelper'), offset: cursor })
    extraBuffers.push(poeHelperRecord)
    cursor += poeHelperRecord.length
  }
  const bundles2Record = makeDirRecord('Bundles2', bundlesEntries)
  const bundles2Offset = cursor
  cursor += bundles2Record.length
  const rootRecord = makeDirRecord('', [{ nameHash: murmurHash2Utf16Lower('Bundles2'), offset: bundles2Offset }])
  const rootOffset = cursor

  const ggpkHeader = Buffer.alloc(28)
  ggpkHeader.writeUInt32LE(28, 0)
  ggpkHeader.write('GGPK', 4, 'ascii')
  ggpkHeader.writeUInt32LE(3, 8)
  ggpkHeader.writeBigInt64LE(BigInt(rootOffset), 12)
  ggpkHeader.writeBigInt64LE(0n, 20)

  const content = Buffer.concat([ggpkHeader, indexRecord, ...extraBuffers, bundles2Record, rootRecord])
  fs.writeFileSync(filePath, content)
  return createHash('sha256').update(indexBytes).digest('hex')
}

test('hashGgpkIndexAsync 与同步 hashGgpkIndex 结果一致并正确拦截篡改哈希', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ggpk-async-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))

  const payload = Buffer.alloc(2 * 1024 * 1024 + 123, 0x5a)
  const validPath = path.join(dir, 'Content.ggpk')
  const expectedHash = createSyntheticGgpk(validPath, payload, { includePoeHelperDir: true })

  const syncResult = hashGgpkIndex(validPath)
  const asyncResult = await hashGgpkIndexAsync(validPath)
  assert.equal(asyncResult.indexHash, expectedHash)
  assert.deepEqual(asyncResult, syncResult)
  assert.equal(asyncResult.location.hasPoeHelperDir, true)

  const tamperedPath = path.join(dir, 'Tampered.ggpk')
  createSyntheticGgpk(tamperedPath, payload, { tamperHash: true })
  await assert.rejects(() => hashGgpkIndexAsync(tamperedPath), /哈希校验失败/)
})

test('LocalizationDownloader.loadAsync / loadRevisionAsync / loadCachedHistoryAsync 异步解码与校验完整词库', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'loc-dl-async-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))

  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const entries = Array.from({ length: 650 }, (_, idx) => ({
    table: 'ClientStrings',
    id: `Key_${idx}`,
    field: 'Text',
    en: `English Value ${idx}`,
    cn: `简体译文 ${idx}`,
    kind: 'dat'
  }))
  const built = buildRelease(
    { protocolVersion: 1, engineVersion: 1, gameVersion: '3.30.0', entries },
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { releaseId: 'rel-async-1', createdAt: '2027-01-01T00:00:00.000Z' }
  )

  await fsp.mkdir(path.join(dir, 'objects'), { recursive: true })
  await fsp.mkdir(path.join(dir, 'releases'), { recursive: true })
  for (const [hash, bytes] of built.blobs.entries()) {
    await fsp.writeFile(path.join(dir, 'objects', hash), bytes)
  }
  await fsp.writeFile(path.join(dir, 'ready.json'), JSON.stringify(built.envelope))
  await fsp.writeFile(path.join(dir, 'releases', 'rel-async-1.json'), JSON.stringify(built.envelope))

  const downloader = new LocalizationDownloader({
    storageRoot: dir,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' })
  })

  const ready = await downloader.loadAsync('ready.json')
  assert.equal(ready.manifest.releaseId, 'rel-async-1')
  assert.equal(ready.entries.length, 650)

  const rev = await downloader.loadRevisionAsync('rel-async-1')
  assert.equal(rev.manifest.releaseId, 'rel-async-1')
  assert.equal(rev.entries.length, 650)

  const history = await downloader.loadCachedHistoryAsync()
  assert.equal(history.manifest.releaseId, 'rel-async-1')
  assert.equal(history.entries.length, 650)
})

test('LocalizationService.download 与 apply 优先走异步 loadAsync，不阻塞调用同步 load', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'loc-svc-async-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))

  const gameDir = path.join(dir, 'poe-standalone')
  await fsp.mkdir(gameDir, { recursive: true })
  await fsp.writeFile(path.join(gameDir, 'PathOfExile_x64.exe'), 'exe')
  createSyntheticGgpk(path.join(gameDir, 'Content.ggpk'), Buffer.from('standalone-index-data'))

  const fakeBundle = {
    envelope: { manifest: { releaseId: 'rel-2027' }, signature: 'sig', keyId: 'kid' },
    manifest: { releaseId: 'rel-2027', gameVersion: '3.30.0', entryCount: 1 },
    entries: [{ table: 'ClientStrings', id: 'A', field: 'Text', en: 'A', cn: '甲', kind: 'dat' }]
  }

  let syncLoadAfterCtor = 0
  let asyncLoadCalls = 0
  let constructed = false
  const downloader = {
    load(file) {
      if (constructed) syncLoadAfterCtor += 1
      return file === 'ready.json' ? fakeBundle : null
    },
    async loadAsync(file) {
      asyncLoadCalls += 1
      return file === 'ready.json' ? fakeBundle : null
    },
    async loadRevisionAsync(id) {
      return id === 'rel-2027' ? fakeBundle : null
    },
    async loadCachedHistoryAsync() {
      return fakeBundle
    },
    async check() {
      this.lastCheckedEnvelope = fakeBundle.envelope
      return { releaseId: 'rel-2027', gameVersion: '3.30.0', entryCount: 1, missingObjects: 0, totalObjects: 1, downloadBytes: 0 }
    },
    async download() {
      return { releaseId: 'rel-2027', downloadedBytes: 0, downloadedObjects: 0, totalObjects: 1 }
    },
    activate() { return 'hash' }
  }
  const helper = {
    available: () => true,
    async run(op) {
      if (op === 'scan') return { clientKind: 'standalone', applied: false, gameVersion: '3.30.0' }
      if (op === 'apply') return { clientKind: 'standalone', applied: true, mode: 'simplified', resourceVersion: 'rel-2027', gameVersion: '3.30.0' }
      return {}
    }
  }
  const game = {
    clientKind: 'standalone',
    gameDirectory: gameDir,
    ggpkPath: path.join(gameDir, 'Content.ggpk'),
    executablePath: path.join(gameDir, 'PathOfExile_x64.exe')
  }
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot: dir,
    downloader,
    helper,
    discover: async () => [game],
    inspect: () => game,
    assertWritable: async () => game,
    verifyInstalled: () => ({ ready: true, mode: 'simplified', clientKind: 'standalone', resourceVersion: 'rel-2027' })
  })
  constructed = true

  await service.download()
  await service.apply({ clientKind: 'standalone', gameDirectory: gameDir, mode: 'simplified' })

  assert.equal(syncLoadAfterCtor, 0, 'download/apply 主路径不应再调用同步 downloader.load')
  assert.equal(asyncLoadCalls, 2, 'download 与 apply 均应调用异步 downloader.loadAsync')
})

test('LocalizationVersionMonitor 与 ClientDictionaryOverlayController 默认走异步 GGPK 指纹校验', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'loc-ggpk-monitor-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))

  const gameDir = path.join(dir, 'standalone-game')
  await fsp.mkdir(gameDir, { recursive: true })
  await fsp.writeFile(path.join(gameDir, 'PathOfExile_x64.exe'), 'exe')
  const ggpkPath = path.join(gameDir, 'Content.ggpk')
  const expectedHash = createSyntheticGgpk(ggpkPath, Buffer.from('index-payload-for-async-check'))

  const fp = await readClientIndexFingerprintAsync(gameDir)
  assert.deepEqual(fp, { clientType: 'standalone', indexHash: expectedHash })

  const controller = new ClientDictionaryOverlayController({
    storageRoot: dir,
    readConfigLang: () => 'en',
    helper: {
      available: () => true,
      async run() {
        return { isEnglishOriginal: true, detectedSlot: 'English', indexHash: expectedHash, configLanguage: 'en' }
      }
    }
  })
  const first = await controller.resolveOverlay({ gameDirectory: gameDir })
  assert.equal(first.ok, true)
  assert.equal(first.isEnglishOriginal, true)
  const second = await controller.resolveOverlay({ gameDirectory: gameDir })
  assert.equal(second.ok, true)
  assert.equal(second.fromCache, true)

  const monitor = new LocalizationVersionMonitor({
    serverId: 'international',
    storageRoot: dir,
    inspect: () => ({
      clientKind: 'standalone',
      gameDirectory: gameDir,
      ggpkPath,
      executablePath: path.join(gameDir, 'PathOfExile_x64.exe')
    }),
    readLogVersion: async () => ({ version: '3.30.0', logMtimeMs: Date.now() })
  })
  const checkRes = await monitor.checkGameDirectory({ gameDirectory: gameDir, clientKind: 'standalone' })
  assert.equal(checkRes.reported, false)
  assert.equal(checkRes.reason, 'up_to_date')
})
