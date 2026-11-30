import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getServer } from '../../../shared/serverMode.js'
import { createInternationalTradeCatalog, validateTradeCatalog } from './catalog.js'

const INTERNATIONAL_TRADE_ENDPOINTS = ['stats', 'items', 'static']
const REQUEST_TIMEOUT_MS = 20_000

export async function generateServerTradeCatalog({
  server: id,
  gameVersion,
  baseCatalog,
  uniqueItemCatalog = null,
  fetchImpl = fetch,
  now = Date.now(),
  refreshCnCatalog = null
}) {
  const server = getServer(id)
  // 实时交易目录没有官方补丁号字段；live 明确表示在线快照，不能用于离线规则或 PoB 版本推断。
  if (!(id === 'international' && gameVersion === 'live') && !/^\d+\.\d+(?:\.\d+)?$/.test(gameVersion || '')) {
    throw new Error('必须指定有效的游戏补丁版本')
  }
  if (id === 'cn') {
    if (typeof refreshCnCatalog !== 'function') {
      throw new Error('国服离线交易目录生成需要提供 refreshCnCatalog 实现')
    }
    const sources = []
    const fetchWithManifest = async (url, options) => {
      const response = await fetchImpl(url, options)
      const body = await response.text()
      sources.push({ url, sha256: createHash('sha256').update(body).digest('hex') })
      return new Response(body, { status: response.status, headers: response.headers })
    }
    const result = await refreshCnCatalog({ baseCatalog, gameVersion, fetchImpl: fetchWithManifest, now })
    result.catalog.manifest = { server: id, language: server.language, gameVersion, sources }
    return result
  }
  const sources = []
  const payloads = []
  for (const endpoint of INTERNATIONAL_TRADE_ENDPOINTS) {
    const url = `${server.origin}/api/trade/data/${endpoint}`
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`国际服 ${endpoint} 目录不可用：HTTP ${response.status}`)
    const body = await response.text()
    const payload = JSON.parse(body)
    if (!Array.isArray(payload?.result) || !payload.result.length) {
      throw new Error(`国际服 ${endpoint} 目录为空或结构无效`)
    }
    sources.push({ url, sha256: createHash('sha256').update(body).digest('hex') })
    payloads.push(payload)
  }
  const result = createInternationalTradeCatalog(baseCatalog, ...payloads, gameVersion, now, uniqueItemCatalog)
  if (result.catalog.items.length < 100 || !Object.keys(result.catalog.currencyLabels).length) {
    throw new Error('国际服物品或通货目录覆盖不足')
  }
  result.catalog.manifest = {
    server: id,
    language: server.language,
    gameVersion,
    generatedAt: new Date(now).toISOString(),
    sources
  }
  return result
}

export async function writeServerTradeCatalog(output, catalog) {
  validateTradeCatalog(catalog)
  if (!catalog.manifest?.server) throw new Error('数据缺少服务器清单')
  if (catalog.manifest.server === 'international' && !path.basename(output).includes('international')) {
    throw new Error('国际服输出文件名必须包含 international，避免覆盖国服目录')
  }
  if (catalog.manifest.server === 'cn' && path.basename(output).includes('international')) {
    throw new Error('国服目录不能覆盖国际服输出文件')
  }
  await mkdir(path.dirname(output), { recursive: true })
  const temporary = `${output}.${randomUUID()}.next`
  try {
    await writeFile(temporary, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
    await rename(temporary, output)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => { /* 清理临时目录文件失败不影响主错误传播 */ })
    throw error
  }
}
