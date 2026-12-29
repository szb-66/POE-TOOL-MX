/**
 * PoE 国服 / 国际服官网挑战页 HTML 纯函数解析器（主进程与单测通用，零反向依赖）。
 *
 * 支持解析：
 * - `.achievement-list .achievement`（含 `.finished`、标题、`.completion-detail`）
 * - `.items ul li`（含 `class="finished"` 与精确 `(current/target)` 计数）
 * - `select[name="season"] option`（用于识别并锁定当前 3.30 常规赛季，避开无情模式或旧赛季）
 * - `#33 异界圆满` 异界天赋已解锁点数提取
 * - Cloudflare 验证页与未登录拦截页识别
 */

import { load as loadHtml } from 'cheerio'

const CLOUDFLARE_HTML_PATTERN =
  /<title>\s*Just a moment\.\.\.\s*<\/title>|window\._cf_chl_opt|\/cdn-cgi\/challenge-platform\/|cf-browser-verification|Attention Required!\s*\|\s*Cloudflare/i

const LOGIN_HTML_PATTERN =
  /<title>流放之路<\/title>|需要登录|\/login\?redir=|<title>[^<]*(?:log in|sign in)[^<]*<\/title>|action=["'][^"']*\/login/i

function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function normalizeMatchKey(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[：:·•\-—–.,。，!！?？'"“”‘’()（）[\]【】\s]/g, '')
}

function stripTrailingMultiplier(value) {
  return normalizeWhitespace(value).replace(/\s*[x×]\s*\d+$/i, '').trim()
}

function parseIntSafe(raw) {
  const num = Number.parseInt(String(raw || '').replace(/,/g, ''), 10)
  return Number.isFinite(num) ? num : null
}

function parseFraction(text) {
  const match = String(text || '').match(/([\d,]+)\s*\/\s*([\d,]+)/)
  if (!match) return null
  const current = parseIntSafe(match[1])
  const target = parseIntSafe(match[2])
  if (current === null || target === null || target <= 0) return null
  return { current, target }
}

function parseSubItemLine(rawText, completed) {
  const text = normalizeWhitespace(rawText)
  // 匹配末尾 (current/target) 或 （current/target）
  const trailingFrac = text.match(/^(.*?)\s*[（(]\s*([\d,]+)\s*\/\s*([\d,]+)\s*[)）]\s*$/)
  if (trailingFrac) {
    const label = normalizeWhitespace(trailingFrac[1])
    const current = parseIntSafe(trailingFrac[2])
    const target = parseIntSafe(trailingFrac[3])
    if (current !== null && target !== null && target > 0) {
      return {
        label,
        current: completed ? Math.max(current, target) : current,
        target,
        hasExactCount: true
      }
    }
  }
  return {
    label: text,
    current: completed ? 1 : 0,
    target: 1,
    hasExactCount: false
  }
}

function readHeaderValue(headers, name) {
  if (!headers) return ''
  if (typeof headers.get === 'function') {
    return String(headers.get(name) || '')
  }
  if (typeof headers === 'object') {
    const lower = name.toLowerCase()
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return String(v || '')
    }
  }
  return ''
}

/**
 * 识别 Cloudflare 验证拦截响应（HTTP 头或 HTML 特征）。
 */
export function isCloudflareChallengeResponse({ status = 200, headers = null, html = '' } = {}) {
  const cfMitigated = readHeaderValue(headers, 'cf-mitigated').toLowerCase()
  if (cfMitigated === 'challenge') return true
  const rawHtml = String(html || '')
  if (CLOUDFLARE_HTML_PATTERN.test(rawHtml)) return true
  if ((status === 403 || status === 503) && /cloudflare|cf-ray|challenge/i.test(rawHtml)) {
    return true
  }
  return false
}

/**
 * 识别未登录 / 会话失效重定向页。
 */
export function isLoginRequiredHtml(html) {
  const raw = String(html || '')
  if (!raw.trim()) return false
  if (/achievement-list/i.test(raw) && /class=["'][^"']*achievement\b/i.test(raw)) {
    return false
  }
  return LOGIN_HTML_PATTERN.test(raw)
}

/**
 * 从 `/my-account` HTML 中提取规范的 `/account/view-profile/<slug>/challenges` 链接。
 */
export function extractProfileChallengesUrl(html, origin) {
  const $ = loadHtml(String(html || ''))
  let bestHref = ''

  $('a[href]').each((_i, el) => {
    const href = String($(el).attr('href') || '').trim()
    if (!href) return
    if (/\/account\/view-profile\/[^/?#\s]+\/challenges/i.test(href)) {
      bestHref = href
      return false
    }
    if (!bestHref && /\/account\/view-profile\/[^/?#\s]+/i.test(href)) {
      bestHref = href
    }
    return undefined
  })

  if (!bestHref) return ''

  try {
    const resolved = new URL(bestHref, origin)
    const cleanPath = resolved.pathname.replace(/\/+$/, '')
    const finalPath = cleanPath.endsWith('/challenges') ? cleanPath : `${cleanPath}/challenges`
    return `${resolved.origin}${finalPath}`
  } catch {
    return ''
  }
}

/**
 * 从页面 `select[name="season"]` 选项中挑选目标 3.30 常规赛季（严格避开无情模式与旧赛季）。
 */
export function selectTargetSeasonOption(seasons = [], {
  serverId = 'cn',
  seasonCn = '巫会',
  seasonEn = 'Covens'
} = {}) {
  const list = Array.isArray(seasons) ? seasons : []
  if (list.length === 0) {
    return { matched: null, needsSwitch: false }
  }

  const nonRuthless = list.filter(
    (opt) => !/无情|ruthless|标准|standard|永久|hardcore|专家/i.test(`${opt.label} ${opt.value}`)
  )
  const pool = nonRuthless.length > 0 ? nonRuthless : list

  const targets = serverId === 'international'
    ? [seasonEn, 'Covens', 'Covens of Umbra', seasonCn]
    : [seasonCn, '黑影巫会', '暗影女巫会', seasonEn, 'Covens']

  const normalizedTargets = targets.filter(Boolean).map((t) => normalizeMatchKey(t))

  let matched = null
  // 1. 精确匹配
  for (const tk of normalizedTargets) {
    matched = pool.find(
      (opt) => normalizeMatchKey(opt.label) === tk || normalizeMatchKey(opt.value) === tk
    )
    if (matched) break
  }
  // 2. 包含匹配
  if (!matched) {
    for (const tk of normalizedTargets) {
      matched = pool.find(
        (opt) => normalizeMatchKey(opt.label).includes(tk) || normalizeMatchKey(opt.value).includes(tk)
      )
      if (matched) break
    }
  }

  if (!matched) {
    return { matched: null, needsSwitch: false }
  }
  return {
    matched,
    needsSwitch: !matched.selected
  }
}

/**
 * 解析官网个人挑战页面 HTML 并对齐 3.30 双语挑战目录。
 */
export function parseChallengeProfileHtml(html, catalog = null) {
  const raw = String(html || '')
  if (isCloudflareChallengeResponse({ html: raw })) {
    return {
      ok: false,
      code: 'CLOUDFLARE_CHALLENGE',
      message: '页面被 Cloudflare 安全验证拦截',
      seasons: [],
      season: null,
      completedCount: 0,
      totalCount: catalog?.challenges?.length || 40,
      matchedCount: 0,
      atlasPoints: null,
      synced: { challenges: {}, subItems: {}, atlasPoints: null }
    }
  }
  if (isLoginRequiredHtml(raw)) {
    return {
      ok: false,
      code: 'NOT_LOGGED_IN',
      message: '官网登录会话已失效，请重新登录',
      seasons: [],
      season: null,
      completedCount: 0,
      totalCount: catalog?.challenges?.length || 40,
      matchedCount: 0,
      atlasPoints: null,
      synced: { challenges: {}, subItems: {}, atlasPoints: null }
    }
  }

  const $ = loadHtml(raw)
  const seasons = []
  $('select[name="season"] option').each((_i, opt) => {
    const value = normalizeWhitespace($(opt).attr('value') ?? $(opt).text())
    const label = normalizeWhitespace($(opt).text() || value)
    const selected = Boolean($(opt).attr('selected') !== undefined || $(opt).is(':selected'))
    if (value || label) {
      seasons.push({ value, label, selected })
    }
  })
  const selectedSeason = seasons.find((s) => s.selected) || seasons[0] || null

  const achievementEls = $('.achievement-list .achievement')
  if (achievementEls.length === 0) {
    return {
      ok: false,
      code: 'PARSE_EMPTY',
      message: '未在页面中识别到挑战列表（.achievement-list .achievement）',
      seasons,
      season: selectedSeason,
      completedCount: 0,
      totalCount: catalog?.challenges?.length || 40,
      matchedCount: 0,
      atlasPoints: null,
      synced: { challenges: {}, subItems: {}, atlasPoints: null }
    }
  }

  const rawNodes = []
  achievementEls.each((idx, el) => {
    const $el = $(el)
    const $h2 = $el.find('h2').first().clone()
    $h2.find('.completion-detail, .completion-incomplete, .detail').remove()
    const title = normalizeWhitespace($h2.text())

    const detailText = normalizeWhitespace($el.find('.completion-detail').first().text())
    const detailFrac = parseFraction(detailText)

    const hasCompleteMarker =
      $el.hasClass('finished') ||
      $el.hasClass('completed') ||
      $el.hasClass('complete') ||
      $el.find('.completion-status.finished, .completion-complete, img[alt="Completed"], img[alt="Complete"]').length > 0

    const hasIncompleteMarker =
      $el.hasClass('incomplete') ||
      $el.hasClass('unfinished') ||
      $el.find('.completion-status.incomplete, .completion-incomplete, img[alt="Incomplete"]').length > 0

    const liList = []
    const $lis = $el.find('.items ul li').length > 0 ? $el.find('.items ul li') : $el.find('ul li')
    $lis.each((subIdx, li) => {
      const $li = $(li)
      const liCompleted = $li.hasClass('finished') || $li.hasClass('completed')
      const parsedLine = parseSubItemLine($li.text(), liCompleted)
      liList.push({
        order: subIdx + 1,
        completed: liCompleted || (parsedLine.hasExactCount && parsedLine.current >= parsedLine.target),
        label: parsedLine.label,
        current: parsedLine.current,
        target: parsedLine.target,
        hasExactCount: parsedLine.hasExactCount
      })
    })

    rawNodes.push({
      domIndex: idx + 1,
      title,
      titleKey: normalizeMatchKey(title),
      detailFrac,
      hasCompleteMarker,
      hasIncompleteMarker,
      subItems: liList
    })
  })

  // PoE 官网（国服 / 国际服）以「未完成带 .incomplete，已完成去掉 .incomplete」标识大项状态，
  // 对 #6/#16 这类无 .completion-detail 且无 .items 的单项挑战，不能只看 .finished class。
  const usesIncompleteClassConvention = rawNodes.some((n) => n.hasIncompleteMarker)
  const usesFinishedClassConvention = rawNodes.some((n) => n.hasCompleteMarker)
  const hasAnyIncompleteFraction = rawNodes.some(
    (n) => n.detailFrac && n.detailFrac.current < n.detailFrac.target
  )
  const hasAnyCompleteFraction = rawNodes.some(
    (n) => n.detailFrac && n.detailFrac.current >= n.detailFrac.target
  )

  const parsedNodes = rawNodes.map((node) => {
    const fractionComplete = Boolean(node.detailFrac && node.detailFrac.current >= node.detailFrac.target)
    const fractionIncomplete = Boolean(node.detailFrac && node.detailFrac.current < node.detailFrac.target)
    const allSubItemsIncomplete =
      node.subItems.length > 0 && node.subItems.every((li) => !li.completed)

    let completed = false
    if (node.hasIncompleteMarker || fractionIncomplete) {
      completed = false
    } else if (node.hasCompleteMarker || fractionComplete) {
      completed = true
    } else if (
      !allSubItemsIncomplete &&
      (
        usesIncompleteClassConvention ||
        (!usesFinishedClassConvention && !hasAnyIncompleteFraction && hasAnyCompleteFraction)
      )
    ) {
      completed = true
    }

    return {
      domIndex: node.domIndex,
      title: node.title,
      titleKey: node.titleKey,
      completed,
      current: node.detailFrac ? node.detailFrac.current : (completed ? 1 : 0),
      target: node.detailFrac ? node.detailFrac.target : (node.subItems.length || 1),
      hasDetailFraction: Boolean(node.detailFrac),
      subItems: node.subItems
    }
  })

  const catalogChallenges = Array.isArray(catalog?.challenges) ? catalog.challenges : []
  const syncedChallenges = {}
  const syncedSubItems = {}
  const usedCatalogIndices = new Set()
  let matchedCount = 0
  let completedCount = 0
  let atlasPoints = null

  const catalogByTitleKey = new Map()
  for (const ch of catalogChallenges) {
    const kCn = normalizeMatchKey(ch.titleCn)
    const kEn = normalizeMatchKey(ch.titleEn)
    if (kCn) catalogByTitleKey.set(kCn, ch)
    if (kEn) catalogByTitleKey.set(kEn, ch)
  }

  for (let i = 0; i < parsedNodes.length; i += 1) {
    const item = parsedNodes[i]
    let matchedCatalog = catalogByTitleKey.get(item.titleKey) || null
    if (matchedCatalog && usedCatalogIndices.has(matchedCatalog.index)) {
      matchedCatalog = null
    }
    if (!matchedCatalog && catalogChallenges.length === parsedNodes.length) {
      const positional = catalogChallenges[i]
      if (positional && !usedCatalogIndices.has(positional.index)) {
        matchedCatalog = positional
      }
    }

    const chIndex = matchedCatalog ? matchedCatalog.index : item.domIndex
    if (matchedCatalog) {
      usedCatalogIndices.add(matchedCatalog.index)
      matchedCount += 1
    }

    const catSubs = matchedCatalog?.subItems || []
    const isSingleSubCatalog = catSubs.length === 1
    const singleSub = isSingleSubCatalog ? catSubs[0] : null
    const singleSubTarget = singleSub ? Math.max(1, Number(singleSub.targetCount || 1)) : 1

    let target = item.hasDetailFraction
      ? item.target
      : (matchedCatalog?.requiredCount || item.target || 1)
    if (isSingleSubCatalog && singleSubTarget > 1) {
      target = (item.hasDetailFraction && item.target > 1) ? item.target : singleSubTarget
    }

    const completed = item.completed || (item.hasDetailFraction && item.current >= item.target)
    let current = 0
    if (completed) {
      current = target
    } else if (item.hasDetailFraction) {
      if (isSingleSubCatalog && singleSubTarget > 1 && item.target === 1) {
        current = 0
      } else {
        current = Math.min(target, Math.max(0, item.current))
      }
    }
    if (completed) completedCount += 1

    syncedChallenges[String(chIndex)] = {
      completed,
      current,
      target
    }

    // 对齐子项
    const usedSubIds = new Set()

    for (let j = 0; j < item.subItems.length; j += 1) {
      const li = item.subItems[j]
      const liKey = normalizeMatchKey(stripTrailingMultiplier(li.label))
      let matchedSub = null

      // 1. 精确文本匹配
      if (liKey) {
        matchedSub = catSubs.find(
          (s) =>
            !usedSubIds.has(s.id) &&
            (normalizeMatchKey(s.textCn) === liKey || normalizeMatchKey(s.textEn) === liKey)
        )
      }
      // 2. 包含匹配
      if (!matchedSub && liKey) {
        matchedSub = catSubs.find((s) => {
          if (usedSubIds.has(s.id)) return false
          const cnKey = normalizeMatchKey(s.textCn)
          const enKey = normalizeMatchKey(s.textEn)
          return (
            (cnKey && (cnKey.includes(liKey) || liKey.includes(cnKey))) ||
            (enKey && (enKey.includes(liKey) || liKey.includes(enKey)))
          )
        })
      }
      // 3. 位置兜底（子项总数一致时）
      if (!matchedSub && catSubs.length === item.subItems.length) {
        const positionalSub = catSubs[j]
        if (positionalSub && !usedSubIds.has(positionalSub.id)) {
          matchedSub = positionalSub
        }
      }

      const subId = matchedSub ? matchedSub.id : `${chIndex}.${j + 1}`
      if (matchedSub) usedSubIds.add(matchedSub.id)

      const subTarget = li.hasExactCount
        ? li.target
        : (matchedSub?.targetCount || li.target || 1)
      const subCompleted = li.completed || (completed && (isSingleSubCatalog || catSubs.length === target))
      const subCurrent = subCompleted
        ? subTarget
        : Math.min(subTarget, li.hasExactCount ? li.current : (li.completed ? subTarget : 0))

      syncedSubItems[subId] = {
        completed: subCompleted,
        current: subCurrent,
        target: subTarget
      }

      if (isSingleSubCatalog && singleSub && subId === singleSub.id && singleSubTarget > 1) {
        syncedChallenges[String(chIndex)] = {
          completed: completed || subCompleted,
          current: (completed || subCompleted) ? subTarget : subCurrent,
          target: subTarget
        }
      }

      // 提取 #33 异界圆满已分配异界天赋点数
      if (chIndex === 33 && subId === '33.1') {
        atlasPoints = subCompleted ? subTarget : (subCurrent > 0 ? subCurrent : atlasPoints)
      }
    }

    // 官网不输出 .items ul li 子项列表时，按大项进度回填单子项（如 #33 136/150）或已完成全选挑战的子项
    if (item.subItems.length === 0 && catSubs.length > 0) {
      if (isSingleSubCatalog && singleSub) {
        const subCompleted = completed || current >= target
        const subCurrent = subCompleted ? target : Math.min(target, Math.max(0, current))
        syncedSubItems[singleSub.id] = {
          completed: subCompleted,
          current: subCurrent,
          target
        }
        if (chIndex === 33 && singleSub.id === '33.1') {
          atlasPoints = subCompleted ? target : (subCurrent > 0 ? subCurrent : atlasPoints)
        }
      } else if (completed && catSubs.length === Number(matchedCatalog?.requiredCount || 0)) {
        for (const sub of catSubs) {
          const subTarget = Math.max(1, Number(sub.targetCount || 1))
          syncedSubItems[sub.id] = {
            completed: true,
            current: subTarget,
            target: subTarget
          }
        }
      }
    }

    if (chIndex === 33 && atlasPoints === null) {
      if (completed) {
        atlasPoints = target >= 100 ? target : 150
      } else if (item.hasDetailFraction && item.target >= 100 && item.current > 0) {
        atlasPoints = item.current
      }
    }
  }

  return {
    ok: true,
    code: 'OK',
    season: selectedSeason,
    seasons,
    completedCount,
    totalCount: catalogChallenges.length || parsedNodes.length,
    matchedCount,
    atlasPoints,
    synced: {
      challenges: syncedChallenges,
      subItems: syncedSubItems,
      atlasPoints
    }
  }
}
