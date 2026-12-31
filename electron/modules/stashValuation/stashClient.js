import { getServer } from '../../../shared/serverMode.js'
import {
  describeStashTabType,
  isRemoveOnlyTabName,
  normalizeClassicInfluences
} from '../../../shared/stashValuation.js'
import {
  CHAOS_ERROR_CODES,
  ChaosRecipeError,
  assertNoStashPayloadError,
  createStashNotFoundError,
  isStashNotFoundHttpError,
  parsePoeApiErrorPayload,
  resolveOfficialHttpErrorCode
} from '../chaosRecipe/errors.js'

const LOGIN_HTML_PATTERN = /<title>流放之路<\/title>|需要登录|\/login\?redir=|<title>[^<]*(?:log in|sign in)[^<]*<\/title>/i
const USER_AGENT = 'OAuth exile-helper/2.1.0 (contact: local-desktop-app)'
const REQUEST_TIMEOUT_MS = 15000

function finiteInt(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? Math.trunc(num) : fallback
}

function retryAfterSeconds(headers) {
  const raw = headers?.get?.('retry-after')
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds)
  const date = Date.parse(raw)
  return Number.isFinite(date) ? Math.max(1, Math.ceil((date - Date.now()) / 1000)) : 30
}

/**
 * 解析 GGG 官方接口 X-Rate-Limit-Account / X-Rate-Limit-Account-State 响应头，
 * 返回下次请求前建议等待的毫秒数。
 */
export function computeRateLimitDelayMs(headers) {
  const rulesRaw = headers?.get?.('x-rate-limit-account') || headers?.get?.('x-rate-limit-ip') || ''
  const stateRaw = headers?.get?.('x-rate-limit-account-state') || headers?.get?.('x-rate-limit-ip-state') || ''
  if (!rulesRaw || !stateRaw) return 350

  const rules = String(rulesRaw).split(',').map((segment) => segment.split(':').map(Number))
  const states = String(stateRaw).split(',').map((segment) => segment.split(':').map(Number))

  let waitSeconds = 0
  const len = Math.min(rules.length, states.length)
  for (let i = 0; i < len; i += 1) {
    const [maxHits, periodSec] = rules[i]
    const [currentHits, , activePenalty] = states[i]
    if (Number.isFinite(activePenalty) && activePenalty > 0) {
      waitSeconds = Math.max(waitSeconds, activePenalty + 1)
      continue
    }
    if (!Number.isFinite(maxHits) || !Number.isFinite(periodSec) || !Number.isFinite(currentHits) || maxHits <= 0) {
      continue
    }
    if (currentHits >= maxHits) {
      waitSeconds = Math.max(waitSeconds, Math.max(2, Math.ceil(periodSec / 2) + 1))
    } else if (currentHits >= maxHits - 1) {
      // 接近限流窗口上限时平滑等待，避免撞 429 惩罚桶
      waitSeconds = Math.max(waitSeconds, Math.min(periodSec, Math.max(2, Math.ceil(periodSec / maxHits) + 1)))
    }
  }

  return waitSeconds > 0 ? waitSeconds * 1000 : 350
}

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('已取消扫描', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException('已取消扫描', 'AbortError'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function formatTabColour(raw) {
  if (!raw || typeof raw !== 'object') return ''
  const r = finiteInt(raw.r, -1)
  const g = finiteInt(raw.g, -1)
  const b = finiteInt(raw.b, -1)
  if (r < 0 || g < 0 || b < 0) return ''
  return `rgb(${r}, ${g}, ${b})`
}

export function normalizeValuationStashTabs(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.tabs)
      ? payload.tabs
      : Array.isArray(payload?.stashes)
        ? payload.stashes
        : []

  const flattened = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    flattened.push(raw)
    if (Array.isArray(raw.children)) {
      for (const child of raw.children) {
        if (!child || typeof child !== 'object') continue
        flattened.push({
          ...child,
          parent: child.parent || raw.id || raw.stashId || ''
        })
      }
    }
  }

  const seen = new Set()
  const tabs = []
  flattened.forEach((raw, idx) => {
    const id = String(raw.id ?? raw.stashId ?? raw.i ?? raw.index ?? idx)
    if (seen.has(id)) return
    seen.add(id)
    const name = String(raw.n || raw.name || `仓库页 ${idx + 1}`)
    const rawType = String(raw.type || raw.stashType || '').trim()
    const meta = describeStashTabType(rawType)
    const removeOnly = isRemoveOnlyTabName(name)
    tabs.push({
      id,
      index: finiteInt(raw.i ?? raw.index, idx),
      name,
      rawType: rawType || 'NormalStash',
      typeKey: meta.key,
      typeLabel: meta.label,
      colour: formatTabColour(raw.colour || raw.color),
      supported: Boolean(meta.supported),
      unsupportedReason: meta.unsupportedReason || '',
      recommended: Boolean(meta.recommended && !removeOnly),
      removeOnly,
      parent: String(raw.parent || ''),
      folder: String(raw.folder || '')
    })
  })
  return tabs
}

export function computeMaxLinks(sockets) {
  if (!Array.isArray(sockets) || !sockets.length) return 0
  const counts = new Map()
  let max = 0
  for (const socket of sockets) {
    if (!socket || typeof socket !== 'object') continue
    const group = Number(socket.group)
    if (!Number.isFinite(group)) continue
    const next = (counts.get(group) || 0) + 1
    counts.set(group, next)
    if (next > max) max = next
  }
  return max
}

function extractStashItemInfluences(raw) {
  const candidates = []
  let hasSynthesisedInfluence = false

  if (Array.isArray(raw?.influences)) {
    for (const entry of raw.influences) {
      const key = String(entry || '').trim().toLowerCase()
      if (key === 'synthesised' || key === 'synthesized') {
        hasSynthesisedInfluence = true
      } else if (key) {
        candidates.push(key)
      }
    }
  } else if (raw?.influences && typeof raw.influences === 'object') {
    for (const [k, v] of Object.entries(raw.influences)) {
      if (!v) continue
      const key = String(k || '').trim().toLowerCase()
      if (key === 'synthesised' || key === 'synthesized') {
        hasSynthesisedInfluence = true
      } else if (key) {
        candidates.push(key)
      }
    }
  }

  if (raw?.shaper) candidates.push('shaper')
  if (raw?.elder) candidates.push('elder')

  return {
    influences: normalizeClassicInfluences(candidates),
    hasSynthesisedInfluence
  }
}

export function normalizeValuationStashItem(raw, tab) {
  if (!raw || typeof raw !== 'object') return null
  const name = String(raw.name || '').replace(/^<<[^>]+>>/, '').trim()
  const typeLine = String(raw.typeLine || '').replace(/^<<[^>]+>>/, '').trim()
  const baseType = String(raw.baseType || typeLine || '').replace(/^<<[^>]+>>/, '').trim()
  if (!name && !typeLine && !baseType) return null

  const stackSize = Math.max(1, finiteInt(raw.stackSize, 1))
  const properties = Array.isArray(raw.properties)
    ? raw.properties
        .filter((prop) => prop && typeof prop === 'object')
        .map((prop) => ({
          name: String(prop.name || ''),
          values: Array.isArray(prop.values) ? prop.values.map((v) => (Array.isArray(v) ? String(v[0] ?? '') : String(v ?? ''))) : []
        }))
    : []
  const { influences, hasSynthesisedInfluence } = extractStashItemInfluences(raw)
  const hasFracturedMods = Array.isArray(raw.fracturedMods) && raw.fracturedMods.length > 0
  const logbookMods = Array.isArray(raw.logbookMods)
    ? raw.logbookMods
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({
          name: String(entry.name || '').trim(),
          faction: entry.faction && typeof entry.faction === 'object'
            ? {
                id: String(entry.faction.id || '').trim(),
                name: String(entry.faction.name || '').trim()
              }
            : null,
          mods: Array.isArray(entry.mods) ? entry.mods.map(String) : []
        }))
    : []
  const areaLevel = finiteInt(raw.areaLevel, 0)
  const descrText = typeof raw.descrText === 'string' ? raw.descrText.trim() : ''

  return {
    id: String(raw.id || `${tab.id}:${raw.x ?? 0}:${raw.y ?? 0}:${baseType}`),
    tabId: String(tab.id),
    tabIndex: tab.index,
    tabName: String(tab.name || ''),
    name,
    typeLine,
    baseType,
    stackSize,
    frameType: finiteInt(raw.frameType, -1),
    identified: raw.identified !== false,
    corrupted: Boolean(raw.corrupted),
    mirrored: Boolean(raw.mirrored || raw.duplicated),
    fractured: Boolean(raw.fractured || hasFracturedMods),
    synthesised: Boolean(raw.synthesised || raw.synthesized || hasSynthesisedInfluence),
    split: Boolean(raw.split),
    searing: Boolean(raw.searing),
    tangled: Boolean(raw.tangled),
    influences,
    replica: Boolean(raw.replica),
    isRelic: Boolean(raw.isRelic || raw.foilVariation != null),
    ilvl: finiteInt(raw.ilvl ?? raw.itemLevel, 0),
    ...(areaLevel > 0 ? { areaLevel } : {}),
    ...(descrText ? { descrText } : {}),
    ...(logbookMods.length > 0 ? { logbookMods } : {}),
    maxLinks: computeMaxLinks(raw.sockets),
    icon: String(raw.icon || ''),
    properties,
    enchantMods: Array.isArray(raw.enchantMods) ? raw.enchantMods.map(String) : [],
    implicitMods: Array.isArray(raw.implicitMods) ? raw.implicitMods.map(String) : [],
    explicitMods: Array.isArray(raw.explicitMods) ? raw.explicitMods.map(String) : []
  }
}

export class StashValuationClient {
  constructor({
    session,
    getAuthStatus,
    server = getServer('international'),
    sleepImpl = sleepAbortable,
    now = () => Date.now()
  } = {}) {
    this.session = session
    this.getAuthStatus = getAuthStatus
    this.server = getServer(server.id)
    this.sleepImpl = sleepImpl
    this.now = now
    this.tabsByLeague = new Map()
    this.cacheAccountName = ''
  }

  clearCache() {
    this.tabsByLeague.clear()
    this.cacheAccountName = ''
  }

  assertReady() {
    const auth = this.getAuthStatus?.()
    if (!auth?.authenticated || !auth?.accountName) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先在设置中登录${this.server.label}账号`)
    }
    if (this.cacheAccountName && this.cacheAccountName !== auth.accountName) {
      this.clearCache()
    }
    this.cacheAccountName = auth.accountName
    return auth
  }

  async requestJsonWithHeaders(url, { signal } = {}) {
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(new Error('请求超时')), REQUEST_TIMEOUT_MS)
    timer.unref?.()

    let response
    try {
      response = await this.session.fetch(url, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
          // 国际服不覆写 Chromium User-Agent，与登录态 cf_clearance 绑定保持一致
          ...(this.server.id === 'international' ? {} : { 'User-Agent': USER_AGENT })
        }
      })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        throw signal?.reason || new DOMException('已取消扫描', 'AbortError')
      }
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, `无法连接${this.server.label}官网：${error.message}`)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }

    const text = await response.text()
    if (response.status === 401 || LOGIN_HTML_PATTERN.test(text)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, `${this.server.label}登录会话已失效，请重新登录`)
    }
    if (response.status === 429) {
      const retryAfter = retryAfterSeconds(response.headers)
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}仓库接口触发限流，请在 ${retryAfter} 秒后重试`,
        { retryAfter }
      )
    }
    if (response.status === 403) {
      throw new ChaosRecipeError('ACCESS_DENIED', `${this.server.label}官网拒绝访问仓库接口，请重新登录或检查会话状态`, { status: 403 })
    }
    if (!response.ok) {
      const apiError = parsePoeApiErrorPayload(text)
      throw new ChaosRecipeError(
        resolveOfficialHttpErrorCode(response.status),
        `${this.server.label}仓库接口返回 HTTP ${response.status}`,
        {
          status: response.status,
          ...(apiError?.code !== undefined ? { apiErrorCode: apiError.code } : {}),
          ...(apiError?.message ? { apiErrorMessage: apiError.message } : {})
        }
      )
    }
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}仓库接口未返回合法 JSON`)
    }
    return { json, headers: response.headers }
  }

  async listTabs(leagueInput, { signal } = {}) {
    const auth = this.assertReady()
    const league = String(leagueInput || '').trim()
    if (!league) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请先选择${this.server.label}赛季`)
    }
    const query = new URLSearchParams({
      accountName: auth.accountName,
      realm: 'pc',
      league,
      tabs: '1',
      tabIndex: '0'
    })
    let json
    try {
      const res = await this.requestJsonWithHeaders(
        `${this.server.origin}/character-window/get-stash-items?${query}`,
        { signal }
      )
      json = res.json
    } catch (error) {
      if (isStashNotFoundHttpError(error)) {
        throw createStashNotFoundError({
          serverLabel: this.server.label,
          league,
          apiErrorCode: error.details?.apiErrorCode,
          apiErrorMessage: error.details?.apiErrorMessage
        })
      }
      throw error
    }
    assertNoStashPayloadError(json, { serverLabel: this.server.label, league })
    const tabs = normalizeValuationStashTabs(json)
    if (!tabs.length) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, '仓库接口未返回任何仓库页')
    }
    this.tabsByLeague.set(league, tabs)
    return tabs
  }

  getCachedTabs(league) {
    return [...(this.tabsByLeague.get(String(league || '').trim()) || [])]
  }

  async fetchTabWithRetry(league, tab, accountName, { signal, onProgress, index, total } = {}) {
    const query = new URLSearchParams({
      accountName,
      realm: 'pc',
      league,
      tabs: '0',
      tabIndex: String(tab.index)
    })
    const url = `${this.server.origin}/character-window/get-stash-items?${query}`

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await this.requestJsonWithHeaders(url, { signal })
        assertNoStashPayloadError(res.json, { serverLabel: this.server.label, league, tab })
        return res
      } catch (error) {
        if (isStashNotFoundHttpError(error)) {
          throw createStashNotFoundError({
            serverLabel: this.server.label,
            league,
            tab,
            apiErrorCode: error.details?.apiErrorCode,
            apiErrorMessage: error.details?.apiErrorMessage
          })
        }
        if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED && attempt === 0) {
          const waitSec = Math.max(1, Math.min(90, Number(error.details?.retryAfter) || 30))
          onProgress?.({
            phase: 'rate-limit-wait',
            current: index,
            total,
            tabId: tab.id,
            tabName: tab.name,
            waitSeconds: waitSec
          })
          await this.sleepImpl(waitSec * 1000, signal)
          continue
        }
        throw error
      }
    }
    return { json: { items: [] }, headers: null }
  }

  async fetchTabs(leagueInput, selectedTabIds, { signal, onProgress } = {}) {
    const auth = this.assertReady()
    const league = String(leagueInput || '').trim()
    if (!league) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请先选择${this.server.label}赛季`)
    }
    const tabs = await this.listTabs(league, { signal })
    const idSet = new Set((Array.isArray(selectedTabIds) ? selectedTabIds : []).map(String))
    const selected = tabs.filter((tab) => idSet.has(tab.id) && tab.supported)
    if (!selected.length) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '请至少选择一个受支持的仓库页')
    }

    const tabResults = []
    for (let i = 0; i < selected.length; i += 1) {
      if (signal?.aborted) throw signal.reason || new DOMException('已取消扫描', 'AbortError')
      const tab = selected[i]
      onProgress?.({
        phase: 'fetching-tab',
        current: i + 1,
        total: selected.length,
        tabId: tab.id,
        tabName: tab.name,
        waitSeconds: 0
      })
      const { json, headers } = await this.fetchTabWithRetry(league, tab, auth.accountName, {
        signal,
        onProgress,
        index: i + 1,
        total: selected.length
      })
      const rawItems = Array.isArray(json?.items) ? json.items : []
      const items = rawItems
        .map((raw) => normalizeValuationStashItem(raw, tab))
        .filter(Boolean)
      tabResults.push({ tab, items })

      if (i < selected.length - 1) {
        const delayMs = computeRateLimitDelayMs(headers)
        if (delayMs >= 1500) {
          onProgress?.({
            phase: 'rate-limit-wait',
            current: i + 1,
            total: selected.length,
            tabId: tab.id,
            tabName: tab.name,
            waitSeconds: Math.ceil(delayMs / 1000)
          })
        }
        await this.sleepImpl(delayMs, signal)
      }
    }

    return { tabs, selectedTabs: selected, tabResults }
  }
}
