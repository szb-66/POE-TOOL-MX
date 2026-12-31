import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { CraftingDataRepository, DEFAULT_BUILTIN_ROOT } from '../electron/modules/crafting/dataRepository.js'
import { CraftingDataUpdater } from '../electron/modules/crafting/updater.js'

const gunzipAsync = promisify(gunzip)
const fixtureRoot = path.resolve('test/fixtures/crafting')
const raw330Root = path.resolve('electron/assets/crafting-raw/3.30.0')

async function fixtureFetch(url) {
  if (url.includes('Crafting_Bench')) return new Response(await readFile(path.join(fixtureRoot, 'bench.html'), 'utf8'))
  if (url.includes('Horticrafting')) return new Response(await readFile(path.join(fixtureRoot, 'harvest.html'), 'utf8'))
  if (url.includes('Eldritch_implicit')) return new Response(await readFile(path.join(fixtureRoot, 'eldritch.html'), 'utf8'))
  if (url.includes('cdn.poedb.tw')) throw new Error('纯文字更新不应请求图片 CDN')
  const items = await readFile(path.join(fixtureRoot, 'items.html'), 'utf8')
  const modifiers = await readFile(path.join(fixtureRoot, 'modifiers.html'), 'utf8')
  return new Response(`${items}${modifiers}`)
}

async function readRealHybridFlaskHtml() {
  const manifest = JSON.parse(await readFile(path.join(raw330Root, 'manifest.json'), 'utf8'))
  const entry = manifest.sources.find((source) => source.id === 'modifier:Hybrid_Flasks')
  assert.ok(entry, '3.30.0 原始快照应包含 modifier:Hybrid_Flasks')
  return (await gunzipAsync(await readFile(path.join(raw330Root, entry.file)))).toString('utf8')
}

test('CraftingDataUpdater 在真实 Hybrid_Flasks 无独立词缀页下凭底材哨兵通过更新', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'crafting-update-hybrid-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repository = new CraftingDataRepository({ builtinRoot: DEFAULT_BUILTIN_ROOT, userDataRoot: root })
  await repository.initialize()
  const hybridHtml = await readRealHybridFlaskHtml()

  const updater = new CraftingDataUpdater({
    repository,
    storageRoot: root,
    fetchImpl: async (url, options) => url.endsWith('/Hybrid_Flasks')
      ? new Response(hybridHtml)
      : fixtureFetch(url, options)
  })
  const activated = await updater.update()
  assert.equal(activated.source, 'updated')
  assert.ok(repository.getDataset().manifest.sources.some((source) => source.url === 'https://poedb.tw/cn/Hybrid_Flasks'))
})

test('CraftingDataUpdater 对缺少底材哨兵的 Hybrid_Flasks 异常页与其他空词缀页仍阻断并保留活动快照', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'crafting-update-hybrid-fail-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repository = new CraftingDataRepository({ builtinRoot: DEFAULT_BUILTIN_ROOT, userDataRoot: root })
  await repository.initialize()

  const okUpdater = new CraftingDataUpdater({
    repository,
    storageRoot: root,
    fetchImpl: async (url, options) => url.endsWith('/Hybrid_Flasks')
      ? new Response('<html><body><h5 class="card-header">复合药剂 物品 /6 </h5></body></html>')
      : fixtureFetch(url, options)
  })
  await okUpdater.update()
  const activeBefore = JSON.parse(await readFile(path.join(root, 'active.json'), 'utf8'))

  const hybridBrokenUpdater = new CraftingDataUpdater({
    repository,
    storageRoot: root,
    fetchImpl: async (url, options) => url.endsWith('/Hybrid_Flasks')
      ? new Response('<html><body>challenge</body></html>')
      : fixtureFetch(url, options)
  })
  await assert.rejects(hybridBrokenUpdater.update(), /Hybrid_Flasks 页面缺少复合药剂底材哨兵/)
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'active.json'), 'utf8')), activeBefore)
  assert.equal((await readdir(root)).some((name) => name.startsWith('.staging-')), false)

  const lifeEmptyUpdater = new CraftingDataUpdater({
    repository,
    storageRoot: root,
    fetchImpl: async (url, options) => url.endsWith('/Life_Flasks')
      ? new Response('<html><body><h5 class="card-header">生命药剂 物品 /12 </h5></body></html>')
      : fixtureFetch(url, options)
  })
  await assert.rejects(lifeEmptyUpdater.update(), /Life_Flasks 词缀解析结果为空/)
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'active.json'), 'utf8')), activeBefore)
  assert.equal((await readdir(root)).some((name) => name.startsWith('.staging-')), false)
})
