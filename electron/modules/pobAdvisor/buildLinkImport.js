import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { convertInWorker } from '../pobExport/workerClient.js'
import { PobAdvisorError } from './runtime.js'
import { decodePobCode } from './xmlCodec.js'

const REQUEST_TIMEOUT_MS = 20_000
const MAX_RAW_BODY_BYTES = 2 * 1024 * 1024 // 2 MB cap for raw PoB codes / XML

const SAFE_ID_RE = /^[A-Za-z0-9_-]{3,64}$/
const SAFE_USER_RE = /^[A-Za-z0-9_.-]{1,64}$/
const BARE_WHITELIST_DOMAIN_RE = /^(?:www\.)?(?:pobb\.in|poe\.ninja|poedb\.tw|maxroll\.gg|pob\.codes|pastebin\.com|rentry\.co)\//i
const URL_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'pobb.in',
  'poe.ninja',
  'poedb.tw',
  'maxroll.gg',
  'api.pob.codes',
  'pastebin.com',
  'rentry.co',
  'www.pathofexile.com'
])

const UNSUPPORTED_URL_MESSAGE =
  '暂不支持该链接格式。支持粘贴 PoB 构筑码、XML，或 pobb.in 链接、poe.ninja 角色页 / 短链、poedb.tw / maxroll.gg / pob.codes / pastebin.com 构筑分享链接。'
const POE2_LINK_UNSUPPORTED_MESSAGE =
  '检测到《流放之路 2》链接（poe.ninja/poe2），当前构筑分析仅支持《流放之路 1》'

const CLOUDFLARE_HTML_RE = /just a moment|cf-browser-verification|challenge-platform|cloudflare|attention required/i
const HTML_DOC_RE = /^\s*(?:<!doctype\s+html|<html\b)/i

let cachedElectronNetFetch = undefined

async function resolveDefaultFetch() {
  if (cachedElectronNetFetch !== undefined) {
    return cachedElectronNetFetch || globalThis.fetch
  }
  try {
    const electron = await import('electron')
    const net = electron?.net || electron?.default?.net
    if (net && typeof net.fetch === 'function') {
      cachedElectronNetFetch = net.fetch.bind(net)
      return cachedElectronNetFetch
    }
  } catch {
    // Pure Node / unit-test runtime without Electron
  }
  cachedElectronNetFetch = null
  return globalThis.fetch
}

function combineSignals(signal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return { signal: timeoutSignal, timeoutSignal }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([signal, timeoutSignal]), timeoutSignal }
  }
  return { signal, timeoutSignal }
}

function safeDecodeSegment(segment) {
  const raw = String(segment || '').trim()
  if (!raw) return ''
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    return raw
  }
}

function hasUnsafePathChars(value) {
  const str = String(value || '')
  return /[\x00-\x1f\x7f\\]/.test(str) || /(?:^|\/)\.\.?(?:\/|$)/.test(str) || /%2e%2e/i.test(str)
}

export function isBuildUrlInput(input) {
  const trimmed = String(input || '').trim()
  if (!trimmed || trimmed.startsWith('<')) return false
  if (/\s/.test(trimmed)) return false
  return URL_SCHEME_RE.test(trimmed) || BARE_WHITELIST_DOMAIN_RE.test(trimmed)
}

function normalizeUrlInput(raw) {
  const trimmed = String(raw || '').trim()
  if (/^pob:\/\//i.test(trimmed)) return trimmed
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (BARE_WHITELIST_DOMAIN_RE.test(trimmed)) return `https://${trimmed}`
  if (/^www\./i.test(trimmed)) return `https://${trimmed}`
  return trimmed
}

function parsePobProtocolUri(raw) {
  const match = raw.match(/^pob:\/\/([a-z0-9._-]+)\/(.+)$/i)
  if (!match) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }
  const siteId = match[1].toLowerCase()
  const rest = match[2].replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '')
  if (!rest || hasUnsafePathChars(rest)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  if (siteId === 'poeninja2' || siteId === 'poe2ninja') {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.POE2_UNSUPPORTED, POE2_LINK_UNSUPPORTED_MESSAGE)
  }

  if (siteId === 'pobbin') {
    const userMatch = rest.match(/^u\/([^/]+)\/([^/]+)$/)
    if (userMatch && SAFE_USER_RE.test(userMatch[1]) && SAFE_USER_RE.test(userMatch[2]) && userMatch[1] !== '.' && userMatch[1] !== '..' && userMatch[2] !== '.' && userMatch[2] !== '..') {
      return {
        kind: 'rawCode',
        site: 'pobb.in',
        id: `${userMatch[1]}/${userMatch[2]}`,
        downloadUrl: `https://pobb.in/pob/u/${userMatch[1]}/${userMatch[2]}`,
        label: `pobb.in (${userMatch[1]}/${userMatch[2]})`
      }
    }
    if (SAFE_ID_RE.test(rest)) {
      return {
        kind: 'rawCode',
        site: 'pobb.in',
        id: rest,
        downloadUrl: `https://pobb.in/pob/${rest}`,
        label: `pobb.in (${rest})`
      }
    }
  } else if (siteId === 'poeninja' && SAFE_ID_RE.test(rest)) {
    return {
      kind: 'rawCode',
      site: 'poe.ninja',
      id: rest,
      downloadUrl: `https://poe.ninja/poe1/pob/raw/${rest}`,
      label: `poe.ninja (${rest})`
    }
  } else if (siteId === 'poedb' && SAFE_ID_RE.test(rest)) {
    return {
      kind: 'rawCode',
      site: 'poedb.tw',
      id: rest,
      downloadUrl: `https://poedb.tw/pob/${rest}/raw`,
      label: `poedb.tw (${rest})`
    }
  } else if (siteId === 'maxroll' && SAFE_ID_RE.test(rest)) {
    return {
      kind: 'rawCode',
      site: 'maxroll.gg',
      id: rest,
      downloadUrl: `https://maxroll.gg/poe/api/pob/${rest}`,
      label: `maxroll.gg (${rest})`
    }
  } else if (siteId === 'pobcodes' && SAFE_ID_RE.test(rest)) {
    return {
      kind: 'rawCode',
      site: 'pob.codes',
      id: rest,
      downloadUrl: `https://api.pob.codes/${rest}/raw`,
      label: `pob.codes (${rest})`
    }
  } else if (siteId === 'pastebin' && SAFE_ID_RE.test(rest)) {
    return {
      kind: 'rawCode',
      site: 'pastebin.com',
      id: rest,
      downloadUrl: `https://pastebin.com/raw/${rest}`,
      label: `pastebin.com (${rest})`
    }
  } else if (siteId === 'rentry' && SAFE_ID_RE.test(rest)) {
    return {
      kind: 'rawCode',
      site: 'rentry.co',
      id: rest,
      downloadUrl: `https://rentry.co/paste/${rest}/raw`,
      label: `rentry.co (${rest})`
    }
  }

  throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
}

/**
 * Reconstruct GGG account name candidates from a poe.ninja URL account segment.
 * poe.ninja encodes GGG discriminator `#0416` as `-0416` in URLs.
 */
export function buildNinjaAccountCandidates(accountSegment) {
  const decoded = safeDecodeSegment(accountSegment)
  if (!decoded || decoded.length > 200 || /[\x00-\x1f\x7f]/.test(decoded)) {
    return []
  }
  if (decoded.includes('#')) {
    return [decoded]
  }
  const discMatch = decoded.match(/^(.+)-(\d{4})$/)
  if (discMatch && discMatch[1]) {
    return [`${discMatch[1]}#${discMatch[2]}`, decoded]
  }
  return [decoded]
}

/**
 * Parse and strictly validate a PoB build link against the allowed whitelist.
 * Returns null if the input does not look like a URL at all (so caller can treat it as raw PoB code/XML).
 * Throws PobAdvisorError for any unrecognized, malformed, or non-whitelisted URL (SSRF protection).
 */
export function parseBuildLink(input) {
  const raw = String(input || '').trim()
  if (!isBuildUrlInput(raw)) return null

  const normalized = normalizeUrlInput(raw)
  if (/^pob:\/\//i.test(normalized)) {
    return parsePobProtocolUri(normalized)
  }

  let parsed
  try {
    parsed = new URL(normalized)
  } catch {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }
  if (parsed.username || parsed.password || parsed.port) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }
  if (hasUnsafePathChars(parsed.pathname)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  const pathname = parsed.pathname.replace(/\/+$/, '')

  // 1. pobb.in
  if (host === 'pobb.in') {
    const userRawMatch = pathname.match(/^\/(?:pob\/)?u\/([^/]+)\/([^/]+)(?:\/raw)?$/)
    if (
      userRawMatch &&
      SAFE_USER_RE.test(userRawMatch[1]) &&
      SAFE_USER_RE.test(userRawMatch[2]) &&
      userRawMatch[1] !== '.' && userRawMatch[1] !== '..' &&
      userRawMatch[2] !== '.' && userRawMatch[2] !== '..'
    ) {
      return {
        kind: 'rawCode',
        site: 'pobb.in',
        id: `${userRawMatch[1]}/${userRawMatch[2]}`,
        downloadUrl: `https://pobb.in/pob/u/${userRawMatch[1]}/${userRawMatch[2]}`,
        label: `pobb.in (${userRawMatch[1]}/${userRawMatch[2]})`
      }
    }
    const idMatch = pathname.match(/^\/(?:pob\/)?([^/]+)(?:\/raw)?$/)
    if (idMatch && SAFE_ID_RE.test(idMatch[1]) && !['u', 'pob', 'about', 'login', 'privacy', 'terms'].includes(idMatch[1].toLowerCase())) {
      return {
        kind: 'rawCode',
        site: 'pobb.in',
        id: idMatch[1],
        downloadUrl: `https://pobb.in/pob/${idMatch[1]}`,
        label: `pobb.in (${idMatch[1]})`
      }
    }
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, 'pobb.in 链接格式无效，示例：https://pobb.in/<构筑ID> 或 https://pobb.in/u/<作者>/<构筑ID>')
  }

  // 2. poe.ninja (PoB short link OR character page)
  if (host === 'poe.ninja') {
    if (/^\/poe2(?:\/|$)/i.test(pathname)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.POE2_UNSUPPORTED, POE2_LINK_UNSUPPORTED_MESSAGE)
    }

    const pobShortMatch = pathname.match(/^\/(?:poe1\/)?pob\/(?:raw\/([^/]+)|([^/]+)(?:\/raw)?)$/i)
    const pobShortId = pobShortMatch ? (pobShortMatch[1] || pobShortMatch[2] || '') : ''
    if (pobShortId && pobShortId.toLowerCase() !== 'raw' && SAFE_ID_RE.test(pobShortId)) {
      return {
        kind: 'rawCode',
        site: 'poe.ninja',
        id: pobShortId,
        downloadUrl: `https://poe.ninja/poe1/pob/raw/${pobShortId}`,
        label: `poe.ninja (${pobShortId})`
      }
    }

    const buildsCharMatch = pathname.match(/^\/(?:poe1\/)?builds\/([^/]+)\/character\/([^/]+)\/([^/]+)$/i)
    const profileCharMatch = !buildsCharMatch
      ? pathname.match(/^\/(?:poe1\/)?profile\/([^/]+)\/character\/([^/]+)$/i)
      : null
    const legacyCharMatch = !buildsCharMatch && !profileCharMatch
      ? pathname.match(/^\/([^/]+)\/builds\/char\/([^/]+)\/([^/]+)$/i)
      : null

    let leagueSlug = ''
    let accountSegment = ''
    let characterSegment = ''
    if (buildsCharMatch) {
      leagueSlug = safeDecodeSegment(buildsCharMatch[1])
      accountSegment = buildsCharMatch[2]
      characterSegment = buildsCharMatch[3]
    } else if (profileCharMatch) {
      leagueSlug = ''
      accountSegment = profileCharMatch[1]
      characterSegment = profileCharMatch[2]
    } else if (legacyCharMatch && !/^poe[12]$/i.test(legacyCharMatch[1])) {
      leagueSlug = safeDecodeSegment(legacyCharMatch[1])
      accountSegment = legacyCharMatch[2]
      characterSegment = legacyCharMatch[3]
    }

    if (accountSegment && characterSegment) {
      const accountCandidates = buildNinjaAccountCandidates(accountSegment)
      const characterName = safeDecodeSegment(characterSegment)
      if (
        accountCandidates.length > 0 &&
        characterName &&
        characterName.length <= 200 &&
        !/[\x00-\x1f\x7f]/.test(characterName)
      ) {
        return {
          kind: 'poeNinjaCharacter',
          site: 'poe.ninja',
          leagueSlug,
          accountName: accountCandidates[0],
          accountCandidates,
          characterName,
          label: `${characterName} (poe.ninja)`
        }
      }
    }
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      'poe.ninja 链接格式无法识别，支持角色详情页（poe.ninja/poe1/builds/.../character/<账号>/<角色名> 或 poe.ninja/poe1/profile/<账号>/character/<角色名>）或 PoB 短链（poe.ninja/poe1/pob/<ID>）'
    )
  }

  // 3. poedb.tw
  if (host === 'poedb.tw') {
    const m = pathname.match(/^\/pob\/([^/]+)(?:\/raw)?$/)
    if (m && SAFE_ID_RE.test(m[1])) {
      return {
        kind: 'rawCode',
        site: 'poedb.tw',
        id: m[1],
        downloadUrl: `https://poedb.tw/pob/${m[1]}/raw`,
        label: `poedb.tw (${m[1]})`
      }
    }
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  // 4. maxroll.gg
  if (host === 'maxroll.gg') {
    const m = pathname.match(/^\/poe\/(?:api\/)?pob\/([^/]+)$/)
    if (m && SAFE_ID_RE.test(m[1])) {
      return {
        kind: 'rawCode',
        site: 'maxroll.gg',
        id: m[1],
        downloadUrl: `https://maxroll.gg/poe/api/pob/${m[1]}`,
        label: `maxroll.gg (${m[1]})`
      }
    }
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  // 5. pob.codes
  if (host === 'pob.codes') {
    const m = pathname.match(/^\/b\/([^/]+)$/)
    if (m && SAFE_ID_RE.test(m[1])) {
      return {
        kind: 'rawCode',
        site: 'pob.codes',
        id: m[1],
        downloadUrl: `https://api.pob.codes/${m[1]}/raw`,
        label: `pob.codes (${m[1]})`
      }
    }
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  // 6. pastebin.com
  if (host === 'pastebin.com') {
    const m = pathname.match(/^\/(?:raw\/)?([^/]+)$/)
    if (m && SAFE_ID_RE.test(m[1]) && !['raw', 'api', 'login', 'signup', 'pro'].includes(m[1].toLowerCase())) {
      return {
        kind: 'rawCode',
        site: 'pastebin.com',
        id: m[1],
        downloadUrl: `https://pastebin.com/raw/${m[1]}`,
        label: `pastebin.com (${m[1]})`
      }
    }
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  // 7. rentry.co
  if (host === 'rentry.co') {
    const m = pathname.match(/^\/(?:paste\/)?([^/]+)(?:\/raw)?$/)
    if (m && SAFE_ID_RE.test(m[1])) {
      return {
        kind: 'rawCode',
        site: 'rentry.co',
        id: m[1],
        downloadUrl: `https://rentry.co/paste/${m[1]}/raw`,
        label: `rentry.co (${m[1]})`
      }
    }
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
  }

  throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, UNSUPPORTED_URL_MESSAGE)
}

function assertAllowedUrl(urlString) {
  const parsed = new URL(urlString)
  if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, UNSUPPORTED_URL_MESSAGE)
  }
}

async function fetchRawBuildCode(descriptor, { fetchImpl, signal } = {}) {
  assertAllowedUrl(descriptor.downloadUrl)
  const doFetch = fetchImpl || await resolveDefaultFetch()
  const { signal: reqSignal, timeoutSignal } = combineSignals(signal)
  let response
  let text
  try {
    response = await doFetch(descriptor.downloadUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: reqSignal,
      headers: {
        Accept: 'text/plain, application/xml, text/xml, */*;q=0.8',
        'User-Agent': 'PathOfBuilding/2.68.1'
      }
    })
    if (response.url) {
      try {
        assertAllowedUrl(response.url)
      } catch {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '构筑链接重定向至不受支持的地址，已拦截该请求')
      }
    }
    text = await response.text()
  } catch (error) {
    if (error instanceof PobAdvisorError) throw error
    if (error?.name === 'AbortError' && signal?.aborted) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '导入已取消')
    }
    if (error?.name === 'TimeoutError' || (timeoutSignal.aborted && !signal?.aborted)) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.XML_INVALID,
        `连接 ${descriptor.site} 超时，请检查网络代理 / 加速器设置后重试，或手动复制 PoB 构筑码粘贴导入`
      )
    }
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `无法连接 ${descriptor.site} 获取构筑，请检查网络代理 / 加速器设置后重试`
    )
  }

  if (response.status === 403 || (CLOUDFLARE_HTML_RE.test(text) && !response.ok)) {
    if (descriptor.site === 'poe.ninja') {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.XML_INVALID,
        '忍者网短链受站点防护限制，请在忍者网页面点击「Copy PoB code」复制构筑码，或使用角色页链接 / pobb.in 链接导入'
      )
    }
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `${descriptor.site} 开启了访问防护（HTTP 403），请在原网页复制 PoB 构筑码后粘贴导入`
    )
  }
  if (response.status === 404) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      `未找到该 ${descriptor.site} 构筑链接（HTTP 404），请确认链接未过期且复制完整`
    )
  }
  if (response.status === 429) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.RATE_LIMITED,
      `${descriptor.site} 请求过于频繁，请稍后重试`
    )
  }
  if (!response.ok) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `从 ${descriptor.site} 获取构筑失败（HTTP ${response.status}），请检查链接或手动复制构筑码导入`
    )
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_RAW_BODY_BYTES) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '构筑内容超出大小限制，请检查链接是否正确')
  }

  const trimmed = String(text || '').trim()
  if (!trimmed || (HTML_DOC_RE.test(trimmed) && !/<PathOfBuilding[\s>]/i.test(trimmed))) {
    if (descriptor.site === 'poe.ninja' && CLOUDFLARE_HTML_RE.test(trimmed)) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.XML_INVALID,
        '忍者网短链受站点防护限制，请在忍者网页面点击「Copy PoB code」复制构筑码，或使用角色页链接 / pobb.in 链接导入'
      )
    }
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `${descriptor.site} 未返回有效的 PoB 构筑码，请确认该链接为有效构筑分享页`
    )
  }

  const xml = decodePobCode(trimmed)
  return {
    xml,
    label: descriptor.label,
    profileKey: descriptor.label,
    warnings: [],
    league: ''
  }
}

async function fetchInternationalCharacterWindowJson(endpoint, accountName, characterName, { fetchImpl, signal } = {}) {
  const url = `https://www.pathofexile.com/character-window/${endpoint}`
  assertAllowedUrl(url)
  const doFetch = fetchImpl || await resolveDefaultFetch()
  const { signal: reqSignal, timeoutSignal } = combineSignals(signal, 25_000)
  const body = new URLSearchParams({ accountName, character: characterName, realm: 'pc' }).toString()

  let response
  let text
  try {
    response = await doFetch(url, {
      method: 'POST',
      signal: reqSignal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'exile-helper/1.0.0 (contact: local-desktop-app)'
      },
      body
    })
    text = await response.text()
  } catch (error) {
    if (error?.name === 'AbortError' && signal?.aborted) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '导入已取消')
    }
    if (error?.name === 'TimeoutError' || (timeoutSignal.aborted && !signal?.aborted)) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.XML_INVALID,
        '连接国际服官网超时，请检查网络代理 / 加速器设置后重试，或在忍者网页面点击「Copy PoB code」复制构筑码导入'
      )
    }
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      '无法连接国际服官网获取角色数据，请检查网络代理 / 加速器设置后重试'
    )
  }

  const trimmedText = String(text || '').trim()
  let data = null
  try {
    data = JSON.parse(trimmedText)
  } catch {
    data = null
  }

  const isJsonObject = Boolean(data && typeof data === 'object' && !Array.isArray(data))
  const isHtmlOrCloudflare = !isJsonObject && (
    HTML_DOC_RE.test(trimmedText) || CLOUDFLARE_HTML_RE.test(trimmedText)
  )

  if (isHtmlOrCloudflare) {
    if (response.status === 403 || CLOUDFLARE_HTML_RE.test(trimmedText)) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.XML_INVALID,
        `国际服官网触发访问防护（HTTP ${response.status}），请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入`
      )
    }
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `国际服官网返回异常（HTTP ${response.status}），请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入`
    )
  }

  const errObj = isJsonObject && data.error && typeof data.error === 'object' ? data.error : null
  const errCode = errObj?.code
  const errMsg = String(errObj?.message || (isJsonObject && typeof data.error === 'string' ? data.error : ''))
  const hasJsonErrorBody = Boolean(errObj || (isJsonObject && typeof data.error === 'string' && data.error.trim()))

  if (hasJsonErrorBody) {
    if (errCode === 6 || /private|hidden|forbidden/i.test(errMsg) || (response.status === 403 && (errCode != null || Boolean(errMsg)))) {
      return { status: 'private' }
    }
    if (errCode === 1 || /not found|does not exist/i.test(errMsg) || (response.status === 404 && (errCode != null || Boolean(errMsg)))) {
      return { status: 'not_found' }
    }
  }

  if (response.status === 429) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.RATE_LIMITED, '国际服官网接口请求过于频繁，请稍后重试')
  }
  if (!response.ok || !isJsonObject || data.error) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `国际服官网返回异常（HTTP ${response.status}），请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入`
    )
  }
  return { status: 'ok', data }
}

async function fetchPoeNinjaCharacterBuild(descriptor, { fetchImpl, convertBuild = convertInWorker, pobExportPatch = null, signal } = {}) {
  let matchedAccount = ''
  let items = null
  let sawPrivate = false

  for (const candidateAccount of descriptor.accountCandidates) {
    const res = await fetchInternationalCharacterWindowJson('get-items', candidateAccount, descriptor.characterName, { fetchImpl, signal })
    if (res.status === 'ok') {
      matchedAccount = candidateAccount
      items = res.data
      break
    }
    if (res.status === 'private') {
      sawPrivate = true
      break
    }
  }

  if (sawPrivate) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      '该玩家的官网角色资料未公开，请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入'
    )
  }
  if (!items) {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      `未在国际服官网找到角色「${descriptor.characterName}」（可能已改名或未公开），请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入`
    )
  }

  const passiveRes = await fetchInternationalCharacterWindowJson('get-passive-skills', matchedAccount, descriptor.characterName, { fetchImpl, signal })
  if (passiveRes.status === 'private') {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      '该玩家的官网角色资料未公开，请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入'
    )
  }
  if (passiveRes.status !== 'ok') {
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.XML_INVALID,
      `获取角色「${descriptor.characterName}」天赋数据失败，请在忍者网页面点击「Copy PoB code」复制构筑码粘贴导入`
    )
  }

  const converted = await convertBuild({
    items,
    passiveSkills: passiveRes.data,
    language: 'en',
    ...(pobExportPatch ? { pobExportPatch } : {})
  })

  const xml = decodePobCode(converted.code)
  const charName = String(items?.character?.name || descriptor.characterName).trim()
  const league = String(items?.character?.league || descriptor.leagueSlug || '').trim()
  const label = league ? `${charName} (${league})` : charName

  return {
    xml,
    label,
    profileKey: label,
    warnings: Array.isArray(converted.warnings) ? converted.warnings : [],
    league,
    character: {
      name: charName,
      league,
      level: items?.character?.level,
      class: items?.character?.class || ''
    }
  }
}

/**
 * Resolve raw PoB code, XML, or a whitelisted build link (pobb.in / poe.ninja / poedb / maxroll / pastebin / rentry)
 * into a validated PoB XML + metadata object.
 */
export async function resolveBuildCodeOrLink(input, options = {}) {
  const raw = String(input || '').trim()
  if (!raw) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, '请提供有效的 PoB 构筑码、XML 或构筑分享链接')
  }

  const descriptor = parseBuildLink(raw)
  if (!descriptor) {
    const xml = decodePobCode(raw, { invalidCode: ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT })
    return {
      xml,
      label: '',
      profileKey: '',
      warnings: [],
      league: ''
    }
  }

  if (descriptor.kind === 'poeNinjaCharacter') {
    return await fetchPoeNinjaCharacterBuild(descriptor, options)
  }
  return await fetchRawBuildCode(descriptor, options)
}
