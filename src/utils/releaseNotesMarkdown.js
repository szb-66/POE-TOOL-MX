function appendText(nodes, value) {
  if (!value) return
  const previous = nodes[nodes.length - 1]
  if (previous?.type === 'text') {
    previous.value += value
    return
  }
  nodes.push({ type: 'text', value })
}

export function isSafeReleaseNotesUrl(value) {
  try {
    const url = new URL(String(value || ''))
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function matchInlineToken(source) {
  const code = source.match(/^`([^`\n]+)`/)
  if (code) return { length: code[0].length, node: { type: 'code', value: code[1] } }

  const link = source.match(/^\[([^\]\n]+)\]\(([^)\s]+)\)/)
  if (link) {
    if (!isSafeReleaseNotesUrl(link[2])) return { length: link[0].length, text: link[0] }
    return {
      length: link[0].length,
      node: { type: 'link', value: link[1], href: link[2] }
    }
  }

  const strongAsterisk = source.match(/^\*\*([^*\n]+)\*\*/)
  if (strongAsterisk) {
    return { length: strongAsterisk[0].length, node: { type: 'strong', value: strongAsterisk[1] } }
  }
  const strongUnderscore = source.match(/^__([^_\n]+)__/)
  if (strongUnderscore) {
    return { length: strongUnderscore[0].length, node: { type: 'strong', value: strongUnderscore[1] } }
  }

  const emphasisAsterisk = source.match(/^\*([^*\n]+)\*/)
  if (emphasisAsterisk) {
    return { length: emphasisAsterisk[0].length, node: { type: 'emphasis', value: emphasisAsterisk[1] } }
  }
  const emphasisUnderscore = source.match(/^_([^_\n]+)_/)
  if (emphasisUnderscore) {
    return { length: emphasisUnderscore[0].length, node: { type: 'emphasis', value: emphasisUnderscore[1] } }
  }

  return null
}

function parseInlineMarkdown(value) {
  const source = String(value || '')
  const nodes = []
  let cursor = 0
  while (cursor < source.length) {
    const token = matchInlineToken(source.slice(cursor))
    if (!token) {
      appendText(nodes, source[cursor])
      cursor += 1
      continue
    }
    if (token.node) nodes.push(token.node)
    else appendText(nodes, token.text)
    cursor += token.length
  }
  return nodes
}

function matchHeading(line) {
  const match = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/)
  if (!match) return null
  return { level: match[1].length, content: match[2] }
}

function matchListItem(line) {
  const unordered = line.match(/^ {0,3}[-*+][ \t]+(.+)$/)
  if (unordered) return { ordered: false, content: unordered[1] }
  const ordered = line.match(/^ {0,3}(\d+)\.[ \t]+(.+)$/)
  if (!ordered) return null
  return { ordered: true, number: Number(ordered[1]), content: ordered[2] }
}

function beginsRecognizedBlock(line) {
  return Boolean(matchHeading(line) || matchListItem(line))
}

export function parseReleaseNotesMarkdown(value) {
  const lines = String(value || '').replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')
  const blocks = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }

    const heading = matchHeading(line)
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        children: parseInlineMarkdown(heading.content)
      })
      index += 1
      continue
    }

    const firstListItem = matchListItem(line)
    if (firstListItem) {
      const block = {
        type: 'list',
        ordered: firstListItem.ordered,
        items: []
      }
      if (block.ordered) block.start = firstListItem.number
      while (index < lines.length) {
        const item = matchListItem(lines[index])
        if (!item || item.ordered !== block.ordered) break
        block.items.push(parseInlineMarkdown(item.content))
        index += 1
      }
      blocks.push(block)
      continue
    }

    const paragraphLines = [line]
    index += 1
    while (index < lines.length && lines[index].trim() && !beginsRecognizedBlock(lines[index])) {
      paragraphLines.push(lines[index])
      index += 1
    }
    blocks.push({
      type: 'paragraph',
      children: parseInlineMarkdown(paragraphLines.join('\n'))
    })
  }

  return blocks
}

const RELEASE_KIND_META = Object.freeze({
  added: Object.freeze({ kind: 'added', label: '新增' }),
  upgraded: Object.freeze({ kind: 'upgraded', label: '升级' }),
  improved: Object.freeze({ kind: 'improved', label: '优化' }),
  fixed: Object.freeze({ kind: 'fixed', label: '修复' }),
  hardened: Object.freeze({ kind: 'hardened', label: '加固' }),
  note: Object.freeze({ kind: 'note', label: '更新' })
})

const NAMED_HTML_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
})

function decodeHtmlEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, entity)
      ? NAMED_HTML_ENTITIES[entity]
      : full
  })
}

export function normalizeHtmlReleaseNotes(source) {
  const raw = String(source || '').replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  if (!/<(?:h[1-6]|ul|ol|li|p|div|br)\b[^>]*>/i.test(raw)) {
    return raw
  }

  const stripped = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')

  const tokens = stripped.split(/(<[^>]+>)/g)
  const out = []
  let listDepth = 0
  let activeLink = null

  const pushText = (value) => {
    if (!value) return
    if (activeLink) activeLink.label += value
    else out.push(value)
  }

  for (const token of tokens) {
    if (!token) continue
    if (!token.startsWith('<') || !token.endsWith('>')) {
      pushText(decodeHtmlEntities(token).replace(/[ \t]*\n[ \t]*/g, ' '))
      continue
    }

    const openHeading = token.match(/^<h([1-6])\b[^>]*>$/i)
    if (openHeading) {
      pushText(`\n\n${'#'.repeat(Number(openHeading[1]))} `)
      continue
    }
    if (/^<\/h[1-6]\s*>$/i.test(token)) {
      pushText('\n\n')
      continue
    }
    if (/^<(?:ul|ol)\b[^>]*>$/i.test(token)) {
      listDepth += 1
      pushText('\n')
      continue
    }
    if (/^<\/(?:ul|ol)\s*>$/i.test(token)) {
      listDepth = Math.max(0, listDepth - 1)
      pushText('\n')
      continue
    }
    if (/^<li\b[^>]*>$/i.test(token)) {
      const indent = '  '.repeat(Math.max(0, listDepth - 1))
      pushText(`\n${indent}- `)
      continue
    }
    if (/^<\/li\s*>$/i.test(token)) {
      pushText('\n')
      continue
    }
    if (/^<(?:p|div)\b[^>]*>$/i.test(token)) {
      const tail = out.slice(-3).join('')
      if (!/(?:^|\n)[ ]*- $/.test(tail)) {
        pushText(listDepth > 0 ? '\n' : '\n\n')
      }
      continue
    }
    if (/^<\/(?:p|div)\s*>$/i.test(token)) {
      pushText(listDepth > 0 ? '\n' : '\n\n')
      continue
    }
    if (/^<br\s*\/?>$/i.test(token)) {
      pushText('\n')
      continue
    }
    if (/^<hr\s*\/?>$/i.test(token)) {
      pushText('\n\n---\n\n')
      continue
    }
    if (/^<(?:strong|b)\b[^>]*>$/i.test(token) || /^<\/(?:strong|b)\s*>$/i.test(token)) {
      pushText('**')
      continue
    }
    if (/^<(?:em|i)\b[^>]*>$/i.test(token) || /^<\/(?:em|i)\s*>$/i.test(token)) {
      pushText('*')
      continue
    }
    if (/^<code\b[^>]*>$/i.test(token) || /^<\/code\s*>$/i.test(token)) {
      pushText('`')
      continue
    }
    const openAnchor = token.match(/^<a\b([^>]*)>$/i)
    if (openAnchor) {
      const hrefMatch = openAnchor[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
      const href = decodeHtmlEntities(hrefMatch?.[1] || hrefMatch?.[2] || hrefMatch?.[3] || '').trim()
      activeLink = {
        href: isSafeReleaseNotesUrl(href) ? href : '',
        label: ''
      }
      continue
    }
    if (/^<\/a\s*>$/i.test(token)) {
      if (activeLink) {
        const label = activeLink.label.trim()
        const href = activeLink.href
        activeLink = null
        if (href) {
          out.push(`[${label || href}](${href})`)
        } else if (label) {
          out.push(label)
        }
      }
      continue
    }
    if (/^<\/?(?:span|small|mark|del|s|ins|sub|sup|section|article|header|main)\b[^>]*>$/i.test(token)) {
      continue
    }
    // 其他未收录标签保留为纯文本（Vue 仅按文本节点转义渲染，不执行 HTML）
    pushText(token)
  }

  if (activeLink) {
    out.push(activeLink.label)
  }

  return out
    .join('')
    .replace(/([^\n ])[ \t]{2,}/g, '$1 ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function normalizeReleaseVersionLabel(version) {
  const cleaned = String(version || '').trim()
  if (!cleaned) return ''
  return /^v/i.test(cleaned) ? `v${cleaned.slice(1)}` : `v${cleaned}`
}

export function isPrereleaseVersionLabel(version) {
  return /^v?\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/i.test(String(version || '').trim())
}

export function formatReleaseDateShort(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (/^\d{4}-\d{2}(?:-\d{2})?$/.test(text)) return text
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function stripLeadingDecorators(value) {
  return String(value || '')
    .replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0E\uFE0F\u200D•·▪▸►▶★☆✦✧⚡✨🛠️⚙️🖥️📖💬🎨🔥🎉🚀\s]+/gu, '')
    .trim()
}

function classifyKindKeyword(text) {
  const cleaned = stripLeadingDecorators(text)
  if (!cleaned) return null

  const prefixMatch = cleaned.match(/^(新增|新功能|特性|升级|重塑|重构|改版|优化|体验|性能|改进|调整|完善|修复|问题修复|缺陷修复|加固|安全|稳定性|稳定|Added|New|Feat|Upgraded|Upgrade|Improved|Perf|Fixed|Fix|Hardened|Security)\b\s*[：:·-]?/i)
  const target = prefixMatch ? prefixMatch[1] : cleaned

  if (/^(?:新增|新功能|特性|added|new|feat)/i.test(target) || /新增功能|新特性|功能新增/i.test(cleaned)) {
    return RELEASE_KIND_META.added
  }
  if (/^(?:修复|问题修复|缺陷修复|fixed|fix)/i.test(target) || /问题修复|错误修复|缺陷修复/i.test(cleaned)) {
    return RELEASE_KIND_META.fixed
  }
  if (/^(?:升级|重塑|重构|改版|upgraded|upgrade)/i.test(target)) {
    return RELEASE_KIND_META.upgraded
  }
  if (/^(?:加固|安全|稳定性|稳定|hardened|security)/i.test(target) || /加固|稳定性/i.test(cleaned)) {
    return RELEASE_KIND_META.hardened
  }
  if (/^(?:优化|体验|性能|改进|调整|完善|improved|perf)/i.test(target) || /体验改进|体验与性能|性能优化|交互精简|调整/i.test(cleaned)) {
    return RELEASE_KIND_META.improved
  }
  return null
}

function extractExplicitItemKind(rawText) {
  const text = String(rawText || '').trim()
  const bracketed = text.match(/^(?:\[|【)\s*(新增|升级|优化|修复|加固|更新|Added|Upgraded|Improved|Fixed|Hardened)\s*(?:\]|】)\s*[：:]?\s*(.+)$/i)
  if (bracketed) {
    const meta = classifyKindKeyword(bracketed[1]) || RELEASE_KIND_META.note
    return { meta, rest: bracketed[2].trim() }
  }

  const colonPrefixed = text.match(/^(新增|升级|优化|修复|加固)\s*[：:]\s*(.+)$/)
  if (colonPrefixed) {
    const meta = classifyKindKeyword(colonPrefixed[1]) || RELEASE_KIND_META.note
    return { meta, rest: colonPrefixed[2].trim() }
  }

  return { meta: null, rest: text }
}

function inferItemKindFromBody(text) {
  const cleaned = stripLeadingDecorators(String(text || '').replace(/^\*\*|\*\*$/g, '').trim())
  if (/^(?:新增|全新上线|推出|引入|正式支持|正式接入|接入|支持识别|Added\b)/i.test(cleaned)) {
    return RELEASE_KIND_META.added
  }
  if (/^(?:修复|修正|解决|根治|Fixed\b)/i.test(cleaned)) {
    return RELEASE_KIND_META.fixed
  }
  if (/^(?:升级|重构|改版|重塑|全面升级|全面重构|Upgraded\b)/i.test(cleaned)) {
    return RELEASE_KIND_META.upgraded
  }
  if (/^(?:加固|强化|严密|Hardened\b)/i.test(cleaned)) {
    return RELEASE_KIND_META.hardened
  }
  if (/^(?:优化|改进|改善|完善|精简|调整|提速|取消|移除|放宽|补齐|统一|合并|支持|Improved\b)/i.test(cleaned)) {
    return RELEASE_KIND_META.improved
  }
  return RELEASE_KIND_META.note
}

function splitLeadTitle(rawItemText) {
  const text = String(rawItemText || '').trim()
  const boldOnly = text.match(/^\*\*([^*\n]+?)\*\*\s*[：:]?\s*$/)
  if (boldOnly) {
    return { title: boldOnly[1].replace(/[：:]\s*$/, '').trim(), body: '' }
  }
  const boldWithBody = text.match(/^\*\*([^*\n]+?)\*\*\s*[：:]\s*(.+)$/)
  if (boldWithBody) {
    return { title: boldWithBody[1].replace(/[：:]\s*$/, '').trim(), body: boldWithBody[2].trim() }
  }
  return { title: '', body: text }
}

function isRedundantVersionBannerHeading(text) {
  const cleaned = stripLeadingDecorators(text)
  if (!cleaned) return true
  if (/^(?:流放助手|Exile Helper)?\s*v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\s*(?:更新说明|发布说明|更新日志|Release Notes))?$/i.test(cleaned)) {
    return true
  }
  if (/^(?:更新说明|发布说明|更新日志|Release Notes|Changelog)$/i.test(cleaned)) {
    return true
  }
  return false
}

function measureIndent(line) {
  let count = 0
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === ' ') count += 1
    else if (line[i] === '\t') count += 2
    else break
  }
  return count
}

function matchIndentedListItem(line) {
  const indent = measureIndent(line)
  const trimmed = line.slice(line.search(/\S|$/)).trimEnd()
  const unordered = trimmed.match(/^[-*+][ \t]+(.+)$/)
  if (unordered) return { indent, ordered: false, content: unordered[1].trim() }
  const ordered = trimmed.match(/^(\d+)\.[ \t]+(.+)$/)
  if (ordered) return { indent, ordered: true, content: ordered[2].trim() }
  return null
}

function isHorizontalRule(line) {
  return /^ {0,3}(?:[-*_]\s*){3,}$/.test(line.trim())
}

function stripBlockquotePrefix(line) {
  return line.replace(/^ {0,3}>\s?/, '')
}

export function buildReleaseNotesViewModel(source, options = {}) {
  const parseMarkdown = typeof options.parseMarkdown === 'function'
    ? options.parseMarkdown
    : parseReleaseNotesMarkdown
  const normalizedVersion = normalizeReleaseVersionLabel(options.version)
  const isPrerelease = Boolean(options.isPrerelease) || isPrereleaseVersionLabel(options.version)
  const releaseDate = formatReleaseDateShort(options.releaseDate)

  const normalizedSource = normalizeHtmlReleaseNotes(source)
  const lines = normalizedSource.split('\n')

  let summary = null
  let currentSectionKind = null
  let activeTopItem = null
  let activeTopIndent = 0
  let hasSeenStructuredContent = false
  const items = []
  const paragraphs = []

  const flushParagraph = (paragraphLines) => {
    const joined = paragraphLines
      .map(line => stripBlockquotePrefix(line).trim())
      .filter(Boolean)
      .join('\n')
    if (!joined) return
    const parsedNodes = parseInlineMarkdown(joined)
    if (!hasSeenStructuredContent && !summary && items.length === 0) {
      summary = parsedNodes
      return
    }
    paragraphs.push(parsedNodes)
  }

  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()

    if (!trimmed || isHorizontalRule(line)) {
      index += 1
      continue
    }

    const heading = matchHeading(line)
    if (heading) {
      activeTopItem = null
      if (heading.level === 1 && !hasSeenStructuredContent && items.length === 0) {
        if (!isRedundantVersionBannerHeading(heading.content) && !summary) {
          summary = parseInlineMarkdown(stripLeadingDecorators(heading.content))
        }
        index += 1
        continue
      }
      hasSeenStructuredContent = true
      currentSectionKind = classifyKindKeyword(heading.content)
      index += 1
      continue
    }

    const listItem = matchIndentedListItem(line)
    if (listItem) {
      hasSeenStructuredContent = true
      if (activeTopItem && listItem.indent > activeTopIndent) {
        const cleanedSub = listItem.content.replace(/^[-*+][ \t]+/, '').trim()
        if (cleanedSub) {
          activeTopItem.details.push(parseInlineMarkdown(cleanedSub))
        }
        index += 1
        continue
      }

      const { meta: explicitMeta, rest } = extractExplicitItemKind(listItem.content)
      const { title, body } = splitLeadTitle(rest)
      const resolvedMeta = explicitMeta
        || currentSectionKind
        || inferItemKindFromBody(title || body || rest)

      const entry = {
        kind: resolvedMeta.kind,
        kindLabel: resolvedMeta.label,
        title: title ? parseInlineMarkdown(title) : [],
        body: body ? parseInlineMarkdown(body) : [],
        details: []
      }
      items.push(entry)
      activeTopItem = entry
      activeTopIndent = listItem.indent
      index += 1
      continue
    }

    activeTopItem = null
    const paragraphLines = [line]
    index += 1
    while (index < lines.length) {
      const nextLine = lines[index]
      if (!nextLine.trim() || isHorizontalRule(nextLine) || matchHeading(nextLine) || matchIndentedListItem(nextLine)) {
        break
      }
      paragraphLines.push(nextLine)
      index += 1
    }
    flushParagraph(paragraphLines)
  }

  // 如果整段文本没有任何列表项（例如纯文本提示「本版本暂无更新说明」或纯多段说明），
  // 保持纯段落模式，确保不强行加假标签也不丢失原文。
  if (items.length === 0 && (summary || paragraphs.length > 0)) {
    const fallbackBlocks = parseMarkdown(normalizedSource)
    if (fallbackBlocks.length > 0 && fallbackBlocks.every(block => block.type === 'paragraph')) {
      return {
        version: normalizedVersion,
        isPrerelease,
        releaseDate,
        summary: [],
        items: [],
        paragraphs: fallbackBlocks.map(block => block.children)
      }
    }
  }

  return {
    version: normalizedVersion,
    isPrerelease,
    releaseDate,
    summary: summary || [],
    items,
    paragraphs
  }
}
