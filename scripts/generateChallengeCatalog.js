import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { load as loadHtml } from 'cheerio'

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url))
const DEFAULT_PATCH = '3.30'
const DEFAULT_LEAGUE = 'Covens'

const KNOWN_SEASON_NAMES = {
  covens: { leagueId: 'Covens', seasonCn: '巫会', seasonEn: 'Covens' }
}

function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function parseSubItemText(rawText) {
  const cleaned = normalizeWhitespace(rawText)
  const countMatch = cleaned.match(/^(.*?)\s*[x×]\s*(\d+)$/i)
  if (countMatch) {
    return {
      text: normalizeWhitespace(countMatch[1]),
      targetCount: Number(countMatch[2])
    }
  }
  return {
    text: cleaned,
    targetCount: 1
  }
}

export function resolvePoedbLeagueSlug(rawLeague) {
  const raw = normalizeWhitespace(rawLeague || DEFAULT_LEAGUE)
  if (!raw) return DEFAULT_LEAGUE
  const lower = raw.toLowerCase()
  if (lower.includes('coven') || raw.includes('巫会') || raw.includes('黑影')) {
    return 'Covens'
  }
  return raw.replace(/\s+/g, '_')
}

export function resolveSeasonMeta(rawLeague, { seasonCn = '', seasonEn = '' } = {}) {
  const slug = resolvePoedbLeagueSlug(rawLeague)
  const known = KNOWN_SEASON_NAMES[slug.toLowerCase()]
  return {
    leagueId: known?.leagueId || slug,
    seasonCn: normalizeWhitespace(seasonCn) || known?.seasonCn || slug,
    seasonEn: normalizeWhitespace(seasonEn) || known?.seasonEn || slug
  }
}

export function parsePoedbChallengesHtml(html) {
  const $ = loadHtml(String(html || ''))
  const items = []

  $('.col').each((_idx, col) => {
    const descEl = $(col).find('.achievementDescription')
    if (!descEl.length) return

    const titleAnchor = $(col).find('a[href]').first()
    const href = String(titleAnchor.attr('href') || '').trim()
    const slug = href.split('/').filter(Boolean).pop() || ''
    const title = normalizeWhitespace(titleAnchor.text())
    const reqText = normalizeWhitespace($(col).find('.property .colourDefault').first().text())
    const requiredCount = Number.parseInt(reqText.replace(/,/g, ''), 10)
    const desc = normalizeWhitespace(descEl.text())

    const subItems = []
    $(col).find('li.achievementItems').each((subIdx, li) => {
      const parsed = parseSubItemText($(li).text())
      subItems.push({
        index: subIdx + 1,
        text: parsed.text,
        targetCount: parsed.targetCount
      })
    })

    items.push({
      index: items.length + 1,
      slug,
      title,
      requiredCount: Number.isFinite(requiredCount) && requiredCount > 0 ? requiredCount : (subItems.length || 1),
      desc,
      subItems
    })
  })

  return items
}

export function mergeBilingualChallenges(cnList, enList) {
  if (!Array.isArray(cnList) || !Array.isArray(enList)) {
    throw new Error('中英文挑战列表无效')
  }
  if (cnList.length === 0 || cnList.length !== enList.length) {
    throw new Error(`中英文挑战数量不一致：cn=${cnList.length}, en=${enList.length}`)
  }

  return cnList.map((cn, idx) => {
    const en = enList[idx]
    if (!en) throw new Error(`第 ${idx + 1} 项缺少英文挑战数据`)
    if (cn.slug && en.slug && cn.slug !== en.slug) {
      throw new Error(`第 ${idx + 1} 项挑战 slug 不一致：cn=${cn.slug}, en=${en.slug}`)
    }
    if (cn.subItems.length !== en.subItems.length) {
      throw new Error(`第 ${idx + 1} 项 (${cn.slug}) 子项数量不一致：cn=${cn.subItems.length}, en=${en.subItems.length}`)
    }

    const index = idx + 1
    const subItems = cn.subItems.map((cnSub, subIdx) => {
      const enSub = en.subItems[subIdx]
      const targetCount = Math.max(1, Number(cnSub.targetCount || enSub.targetCount || 1))
      return {
        id: `${index}.${subIdx + 1}`,
        index: subIdx + 1,
        textCn: cnSub.text,
        textEn: enSub.text,
        targetCount
      }
    })

    return {
      index,
      slug: cn.slug || en.slug || `Challenge_${index}`,
      titleCn: cn.title,
      titleEn: en.title,
      requiredCount: cn.requiredCount || en.requiredCount || 1,
      descCn: cn.desc,
      descEn: en.desc,
      subItems
    }
  })
}

async function fetchHtmlWithRetry(url, attempts = 3) {
  let lastError = null
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(30000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml'
        }
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} (${url})`)
      }
      const html = await response.text()
      if (!html || html.length < 1000) {
        throw new Error(`响应内容异常过短 (${url})`)
      }
      return html
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`拉取 PoEDB 挑战页面失败：${lastError?.message || url}`)
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function parseCliArgs(argv) {
  const opts = {
    patch: DEFAULT_PATCH,
    league: DEFAULT_LEAGUE,
    out: '',
    seasonCn: '',
    seasonEn: ''
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--patch') {
      opts.patch = String(argv[++i] || '').trim()
    } else if (arg === '--league') {
      opts.league = String(argv[++i] || '').trim()
    } else if (arg === '--out') {
      opts.out = String(argv[++i] || '').trim()
    } else if (arg === '--season-cn') {
      opts.seasonCn = String(argv[++i] || '').trim()
    } else if (arg === '--season-en') {
      opts.seasonEn = String(argv[++i] || '').trim()
    } else {
      throw new Error(`未知参数: ${arg}`)
    }
  }
  if (!/^3\.\d+(?:\.\d+)?$/.test(opts.patch)) {
    throw new Error(`无效的补丁版本号: ${opts.patch}`)
  }
  const minorPatch = opts.patch.split('.').slice(0, 2).join('.')
  if (!opts.out) {
    opts.out = path.join(ROOT_DIR, 'src', 'assets', 'data', `challenges-${minorPatch}.json`)
  } else if (!path.isAbsolute(opts.out)) {
    opts.out = path.resolve(process.cwd(), opts.out)
  }
  return { ...opts, minorPatch }
}

export async function generateChallengeCatalog({
  patch = DEFAULT_PATCH,
  league = DEFAULT_LEAGUE,
  out,
  seasonCn = '',
  seasonEn = '',
  fetchHtml = fetchHtmlWithRetry
} = {}) {
  const minorPatch = String(patch).split('.').slice(0, 2).join('.')
  const leagueSlug = resolvePoedbLeagueSlug(league)
  const meta = resolveSeasonMeta(leagueSlug, { seasonCn, seasonEn })
  const cnUrl = `https://poedb.tw/cn/${leagueSlug}_challenges`
  const enUrl = `https://poedb.tw/us/${leagueSlug}_challenges`

  const [cnHtml, enHtml] = await Promise.all([
    fetchHtml(cnUrl),
    fetchHtml(enUrl)
  ])

  const cnChallenges = parsePoedbChallengesHtml(cnHtml)
  const enChallenges = parsePoedbChallengesHtml(enHtml)
  const challenges = mergeBilingualChallenges(cnChallenges, enChallenges)

  if (challenges.length < 40) {
    throw new Error(`挑战数量不足 40 项，当前仅解析到 ${challenges.length} 项`)
  }

  const generatedAt = new Date().toISOString()
  const catalog = {
    patch: minorPatch,
    leagueId: meta.leagueId,
    seasonCn: meta.seasonCn,
    seasonEn: meta.seasonEn,
    source: 'poedb',
    sources: [
      { locale: 'zh-CN', url: cnUrl, sha256: sha256(cnHtml) },
      { locale: 'en', url: enUrl, sha256: sha256(enHtml) }
    ],
    generatedAt,
    challenges
  }

  if (out) {
    await fs.mkdir(path.dirname(out), { recursive: true })
    const tmpFile = `${out}.tmp`
    try {
      await fs.writeFile(tmpFile, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
      await fs.rename(tmpFile, out)
    } finally {
      await fs.rm(tmpFile, { force: true })
    }
  }

  return catalog
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2))
  const catalog = await generateChallengeCatalog({
    patch: opts.patch,
    league: opts.league,
    out: opts.out,
    seasonCn: opts.seasonCn,
    seasonEn: opts.seasonEn
  })
  const totalSubItems = catalog.challenges.reduce((sum, ch) => sum + ch.subItems.length, 0)
  console.log(
    `赛季挑战目录已生成：${catalog.patch} ${catalog.seasonCn}/${catalog.seasonEn}，` +
    `${catalog.challenges.length} 项挑战（含 ${totalSubItems} 个子项） -> ${opts.out}`
  )
}
