// 近似词缀匹配：仅在精确/繁简转换均未命中时兜底。
// 典型场景是游戏客户端文本与签名汉化资源存在细微漂移（如繁体残留“暴怒狀態”对应资源中的“暴走状态”），
// 逐条补词典无法穷尽，因此按“去数字骨架 + 编辑距离”在同参数个数的词缀模板中寻找唯一高相似候选。
// 安全约束：要求高相似度、足够长度，且次优候选若属于不同词缀组则视为歧义并放弃匹配。

const PLACEHOLDERS = /\{(\d*)(?::([^}]+))?\}|#/g
const NUMBER = /[+-]?\d+(?:\.\d+)?(?:[（(][+-]?\d+(?:\.\d+)?(?:\s*[-–—]\s*[+-]?\d+(?:\.\d+)?)?[）)])?/g
const NOISE = /[\s，。,.、:：;；!！?？"“”'‘’（）()[\]【】「」『』…—–-]/g
const CANONICAL_CLAUSE_GUARD = /[，。,.、:：;；!！?？#%\d]|如果|若|当|每|时|则|或|且|与|并/u
const CANONICAL_SUBJECT_RE = /^[\u3400-\u9fff]{2,18}$/u

export const APPROXIMATE_STAT_MIN_SCORE = 0.84
export const APPROXIMATE_STAT_MARGIN = 0.08
const MIN_SKELETON_LENGTH = 6

export function statSkeleton(value) {
  return String(value || '')
    .replace(PLACEHOLDERS, '#')
    .replace(NUMBER, '#')
    .replace(/[+-]#/g, '#')
    .replace(NOISE, '')
    .toLowerCase()
}

/**
 * 针对台服/编年史与国服之间确定性等价的「程度动词 + 数值 + 属性」双向语序与高频短词缀做受控规范化。
 * 仅处理单数值简单短句，严禁跨越从句、严禁混淆 increased/more/reduced/less/+ 语义。
 */
export function canonicalOrderSkeleton(value) {
  const normalized = String(value || '')
    .replace(/\{(\d*)(?::([^}]+))?\}/g, (_, _idx, fmt) => (fmt && fmt.includes('+') ? '+#' : '#'))
    .replace(/([+-])\d+(?:\.\d+)?(?:[（(][+-]?\d+(?:\.\d+)?(?:\s*[-–—]\s*[+-]?\d+(?:\.\d+)?)?[）)])?/g, '$1#')
    .replace(/\d+(?:\.\d+)?(?:[（(][+-]?\d+(?:\.\d+)?(?:\s*[-–—]\s*[+-]?\d+(?:\.\d+)?)?[）)])?/g, '#')
    .replace(/\s+/g, '')
    .trim()
  if (!normalized || (normalized.match(/#/g) || []).length !== 1) return ''
  const wrap = (kind, subject) => {
    const clean = String(subject || '').trim()
    if (!clean || CANONICAL_CLAUSE_GUARD.test(clean) || !CANONICAL_SUBJECT_RE.test(clean)) return ''
    return `${kind}:${clean}`
  }
  let m
  // 更多/总增（必须位于 inc% 之前，防止「额外提高」被「提高」抢先切分）
  if ((m = normalized.match(/^(?:更多|额外提高|总增)#%(.+)$/u))) return wrap('more%', m[1])
  if ((m = normalized.match(/^(.+?)(?:总增|更多|额外提高)#%$/u))) return wrap('more%', m[1])
  // 更少/总降（必须位于 dec% 之前，防止「额外降低」被「降低」抢先切分）
  if ((m = normalized.match(/^(?:更少|额外降低|总降)#%(.+)$/u))) return wrap('less%', m[1])
  if ((m = normalized.match(/^(.+?)(?:总降|更少|额外降低)#%$/u))) return wrap('less%', m[1])
  // 正向百分比提高/增加/提升/加快（动词前置或主语前置）
  if ((m = normalized.match(/^(?:增加|提高|提升|加快)#%(.+)$/u))) return wrap('inc%', m[1])
  if ((m = normalized.match(/^(.+?)(?:增加|提高|提升|加快)#%$/u))) return wrap('inc%', m[1])
  // 负向百分比减少/降低/缩短
  if ((m = normalized.match(/^(?:减少|降低|缩短)#%(.+)$/u))) return wrap('dec%', m[1])
  if ((m = normalized.match(/^(.+?)(?:减少|降低|缩短)#%$/u))) return wrap('dec%', m[1])
  // 平加百分比或平加数值（+#% X <-> X +#%，+# X <-> X +#）
  if ((m = normalized.match(/^\+#%(.+)$/u))) return wrap('add%', m[1])
  if ((m = normalized.match(/^(.+?)\+#%$/u))) return wrap('add%', m[1])
  if ((m = normalized.match(/^\+#(.+)$/u))) return wrap('add', m[1])
  if ((m = normalized.match(/^(.+?)\+#$/u))) return wrap('add', m[1])
  return ''
}

export function extractStatNumbers(value) {
  return [...String(value || '').matchAll(NUMBER)].map(match => match[0].replaceAll('（', '(').replaceAll('）', ')').replace(/\s+/g, ''))
}

const DEFAULT_APPROXIMATE_BUDGET_MS = 60

export function editDistance(left, right, limit = Infinity) {
  if (left === right) return 0
  const a = [...left]
  const b = [...right]
  return editDistanceChars(a, b, limit)
}

function editDistanceChars(a, b, limit = Infinity, rowBuffers = null) {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > limit) return limit + 1
  if (m === 0) return n <= limit ? n : limit + 1
  if (n === 0) return m <= limit ? m : limit + 1

  const maxLen = n + 1
  let previous
  let current
  if (rowBuffers) {
    if (!rowBuffers.prev || rowBuffers.prev.length < maxLen) {
      const alloc = Math.max(maxLen, 128)
      rowBuffers.prev = new Int32Array(alloc)
      rowBuffers.curr = new Int32Array(alloc)
    }
    previous = rowBuffers.prev
    current = rowBuffers.curr
  } else {
    previous = new Int32Array(maxLen)
    current = new Int32Array(maxLen)
  }

  const banded = Number.isFinite(limit) && limit < Math.max(m, n)
  const inf = limit + 1
  const initEnd = banded ? Math.min(n, limit) : n
  for (let j = 0; j <= initEnd; j += 1) previous[j] = j

  for (let i = 1; i <= m; i += 1) {
    const minJ = banded ? Math.max(1, i - limit) : 1
    const maxJ = banded ? Math.min(n, i + limit) : n
    current[0] = i
    if (banded) {
      if (minJ > 1) current[minJ - 1] = inf
      if (maxJ < n) previous[maxJ + 1] = inf
    }
    let rowMin = minJ === 1 ? i : inf
    const ai = a[i - 1]
    for (let j = minJ; j <= maxJ; j += 1) {
      const cost = ai === b[j - 1] ? 0 : 1
      const del = (banded && j > i - 1 + limit) ? inf : previous[j] + 1
      const ins = (banded && j - 1 < i - limit) ? inf : current[j - 1] + 1
      const sub = previous[j - 1] + cost
      let best = del < ins ? del : ins
      if (sub < best) best = sub
      current[j] = best
      if (best < rowMin) rowMin = best
    }
    if (rowMin > limit) return inf
    const tmp = previous
    previous = current
    current = tmp
  }
  return previous[n]
}

function buildCharFrequency(chars) {
  const freq = new Map()
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]
    freq.set(ch, (freq.get(ch) || 0) + 1)
  }
  return freq
}

function charMultisetLowerBound(queryFreq, queryLen, rowFreq, rowLen) {
  let common = 0
  if (queryFreq.size <= rowFreq.size) {
    for (const [ch, qCount] of queryFreq) {
      const rCount = rowFreq.get(ch)
      if (rCount !== undefined) common += qCount < rCount ? qCount : rCount
    }
  } else {
    for (const [ch, rCount] of rowFreq) {
      const qCount = queryFreq.get(ch)
      if (qCount !== undefined) common += qCount < rCount ? qCount : rCount
    }
  }
  const maxLen = queryLen > rowLen ? queryLen : rowLen
  return maxLen - common
}

function extractTemplateTokensFast(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  if (!text || (!text.includes('#') && !text.includes('{'))) return null
  const tokens = []
  let sequential = 0
  let lastIndex = 0
  PLACEHOLDERS.lastIndex = 0
  let match
  while ((match = PLACEHOLDERS.exec(text)) !== null) {
    const seg = text.slice(lastIndex, match.index)
    if (seg.includes('{') || seg.includes('}')) return null
    const indexed = match[0] !== '#' && match[1] !== ''
    tokens.push({ key: indexed ? Number(match[1]) : sequential++, format: match[2] || '' })
    lastIndex = match.index + match[0].length
  }
  const tail = text.slice(lastIndex)
  if (!tokens.length || tail.includes('{') || tail.includes('}')) return null
  return { tokens }
}

function tokenKeySignature(tokens) {
  if (!tokens.length) return ''
  if (tokens.length === 1) return String(tokens[0].key)
  return [...new Set(tokens.map(token => token.key))].sort().join(',')
}

/**
 * @param {object} options
 * @param {Array} options.entries 已校验的展示词条（kind === 'stat'）
 * @param {(value: string) => string} options.simplify 繁转简
 * @param {(value: string) => object|null} options.template 模板解析（返回 tokens）
 * @param {(entry: object) => boolean} options.isItemStat 只允许物品词缀表参与近似匹配
 */
export function createApproximateStatIndexBuilder({ entries = [], simplify, template, isItemStat = () => true }) {
  const byCount = new Map()
  const canonicalExactSingle = new Map()
  const seen = new Set()
  const seenCanonical = new Set()
  const simplifyCache = new Map()
  const fastSimplify = (value) => {
    let cached = simplifyCache.get(value)
    if (cached === undefined) {
      cached = simplify(value)
      simplifyCache.set(value, cached)
    }
    return cached
  }
  // 默认使用无需编译 RegExp 的轻量占位符解析；若调用方注入自定义 template（如单测），仍保持行为等价。
  const parseTokens = typeof template === 'function' && template.name !== 'template'
    ? template
    : extractTemplateTokensFast

  const list = Array.isArray(entries) ? entries : []
  let cursor = 0
  let builtIndex = null

  const processEntry = (entry) => {
    if (entry?.kind !== 'stat' || !entry.en || !isItemStat(entry)) return
    const target = parseTokens(entry.en)
    const targetKeys = target ? tokenKeySignature(target.tokens) : ''
    const rawClient = entry.client || ''
    const rawCn = entry.cn || ''
    const rawTw = entry.tw || ''
    const aliasSet = []
    const pushApproxAlias = (value) => {
      if (!value || value.includes('\n') || aliasSet.includes(value)) return
      aliasSet.push(value)
    }
    if (rawClient) {
      pushApproxAlias(rawClient)
      const simpClient = fastSimplify(rawClient)
      if (simpClient && simpClient !== rawClient) pushApproxAlias(simpClient)
    }
    if (rawCn) pushApproxAlias(rawCn)
    if (rawTw && rawTw !== rawCn) pushApproxAlias(fastSimplify(rawTw))
    const simplifiedAliases = aliasSet
    for (let aIdx = 0; aIdx < simplifiedAliases.length; aIdx += 1) {
      const alias = simplifiedAliases[aIdx]
      const localized = parseTokens(alias)
      if (Boolean(localized) !== Boolean(target)) continue
      if (localized && tokenKeySignature(localized.tokens) !== targetKeys) continue
      const tokens = localized ? localized.tokens : []
      const count = tokens.length
      const group = `${entry.table}\0${entry.id}`
      if (count === 1) {
        const canonicalKey = canonicalOrderSkeleton(alias)
        if (canonicalKey) {
          const canonicalIdentity = `${canonicalKey}\0${entry.en}`
          if (!seenCanonical.has(canonicalIdentity)) {
            seenCanonical.add(canonicalIdentity)
            let bucketList = canonicalExactSingle.get(canonicalKey)
            if (!bucketList) {
              bucketList = []
              canonicalExactSingle.set(canonicalKey, bucketList)
            }
            bucketList.push({ tokens, en: entry.en, entry, group })
          }
        }
      }
      const skeleton = statSkeleton(alias)
      const identity = `${skeleton}\0${entry.en}`
      if (seen.has(identity)) continue
      seen.add(identity)
      if (skeleton.replaceAll('#', '').length < MIN_SKELETON_LENGTH) continue
      const chars = [...skeleton]
      const length = chars.length
      let bucket = byCount.get(count)
      if (!bucket) {
        bucket = { rows: [], bigrams: new Map(), byLength: new Map(), hits: null, touched: null }
        byCount.set(count, bucket)
      }
      const rowId = bucket.rows.length
      const row = {
        skeleton,
        chars,
        length,
        charFreq: null,
        tokens,
        en: entry.en,
        entry,
        group
      }
      bucket.rows.push(row)
      let lenRows = bucket.byLength.get(length)
      if (!lenRows) {
        lenRows = []
        bucket.byLength.set(length, lenRows)
      }
      lenRows.push(row)
      // rowId 严格单调递增，检查队尾元素即可零分配去重同行的重复 2-gram。
      for (let i = 0; i < length - 1; i += 1) {
        const gram = chars[i] + chars[i + 1]
        let posting = bucket.bigrams.get(gram)
        if (!posting) {
          bucket.bigrams.set(gram, [rowId])
        } else if (posting[posting.length - 1] !== rowId) {
          posting.push(rowId)
        }
      }
    }
  }

  const finalize = () => {
    if (builtIndex) return builtIndex
    for (const bucket of byCount.values()) {
      bucket.hits = new Uint16Array(bucket.rows.length)
      bucket.touched = new Int32Array(bucket.rows.length)
    }

    const rowBuffers = { prev: null, curr: null }

    builtIndex = {
      size: [...byCount.values()].reduce((sum, bucket) => sum + bucket.rows.length, 0),
      /**
       * 返回 { candidates: [{ en, values, entry, score }], timedOut?: boolean }；无唯一可信候选时返回空数组。
       */
      match(text, { budgetMs = DEFAULT_APPROXIMATE_BUDGET_MS, deadline = null } = {}) {
        const effectiveDeadline = deadline != null
          ? deadline
          : (Number.isFinite(budgetMs) && budgetMs > 0 ? Date.now() + budgetMs : Infinity)
        if (effectiveDeadline !== Infinity && Date.now() >= effectiveDeadline) {
          return { candidates: [], timedOut: true }
        }
        const simplified = simplify(String(text || ''))
        const numbers = extractStatNumbers(simplified)
        if (numbers.length === 1) {
          const canonicalKey = canonicalOrderSkeleton(simplified)
          if (canonicalKey) {
            const exactRows = canonicalExactSingle.get(canonicalKey)
            if (exactRows?.length && new Set(exactRows.map(row => row.group)).size === 1) {
              const candidates = []
              for (const row of exactRows) {
                const values = new Map()
                let valid = true
                row.tokens.forEach((token, index) => {
                  const value = numbers[index]
                  const previous = values.get(token.key)
                  if (previous != null && previous !== value) valid = false
                  values.set(token.key, value)
                })
                if (valid) candidates.push({ en: row.en, values, entry: row.entry, score: 1 })
              }
              if (candidates.length) return { candidates }
            }
          }
        }
        const skeleton = statSkeleton(simplified)
        const bare = skeleton.replaceAll('#', '')
        if (bare.length < MIN_SKELETON_LENGTH) return { candidates: [] }
        const bucket = byCount.get(numbers.length)
        if (!bucket || !bucket.rows.length) return { candidates: [] }
        const queryChars = [...skeleton]
        const length = queryChars.length
        const limit = Math.floor(length * (1 - APPROXIMATE_STAT_MIN_SCORE + APPROXIMATE_STAT_MARGIN)) + 1
        const queryFreq = buildCharFrequency(queryChars)
        const scored = []
        let timedOut = false

        // 严格 2-gram 下界：单次编辑至多破坏 2 个相邻 2-gram，因此 editDistance <= limit
        // 必满足查询串 2-gram 在目标模板中的命中次数 >= max(L_a, L_b) - 1 - 2 * limit >= length - 1 - 2 * limit。
        const minSharedBigrams = length - 1 - 2 * limit
        if (minSharedBigrams >= 1) {
          const { rows, bigrams, hits, touched } = bucket
          let touchedCount = 0
          for (let i = 0; i < length - 1; i += 1) {
            const posting = bigrams.get(queryChars[i] + queryChars[i + 1])
            if (!posting) continue
            for (let j = 0; j < posting.length; j += 1) {
              const id = posting[j]
              const prev = hits[id]
              if (prev === 0) touched[touchedCount++] = id
              hits[id] = prev + 1
            }
          }
          try {
            for (let i = 0; i < touchedCount; i += 1) {
              if ((i & 63) === 63 && effectiveDeadline !== Infinity && Date.now() >= effectiveDeadline) {
                timedOut = true
                break
              }
              const id = touched[i]
              const hitCount = hits[id]
              if (hitCount < minSharedBigrams) continue
              const row = rows[id]
              const rowLength = row.length
              if (Math.abs(rowLength - length) > limit) continue
              const requiredHits = (rowLength > length ? rowLength : length) - 1 - 2 * limit
              if (hitCount < requiredHits) continue
              const rowFreq = row.charFreq ||= buildCharFrequency(row.chars)
              if (charMultisetLowerBound(queryFreq, length, rowFreq, rowLength) > limit) continue
              const distance = editDistanceChars(queryChars, row.chars, limit, rowBuffers)
              if (distance > limit) continue
              scored.push({ row, score: 1 - distance / Math.max(length, rowLength) })
            }
          } finally {
            for (let i = 0; i < touchedCount; i += 1) {
              hits[touched[i]] = 0
            }
          }
        } else {
          let checked = 0
          const minLen = Math.max(MIN_SKELETON_LENGTH, length - limit)
          const maxLen = length + limit
          outer: for (let candidateLen = minLen; candidateLen <= maxLen; candidateLen += 1) {
            const lenRows = bucket.byLength.get(candidateLen)
            if (!lenRows) continue
            for (let i = 0; i < lenRows.length; i += 1) {
              if ((checked++ & 63) === 63 && effectiveDeadline !== Infinity && Date.now() >= effectiveDeadline) {
                timedOut = true
                break outer
              }
              const row = lenRows[i]
              const rowFreq = row.charFreq ||= buildCharFrequency(row.chars)
              if (charMultisetLowerBound(queryFreq, length, rowFreq, row.length) > limit) continue
              const distance = editDistanceChars(queryChars, row.chars, limit, rowBuffers)
              if (distance > limit) continue
              scored.push({ row, score: 1 - distance / Math.max(length, row.length) })
            }
          }
        }

        if (timedOut) return { candidates: [], timedOut: true }
        if (!scored.length) return { candidates: [] }
        scored.sort((a, b) => b.score - a.score)
        const best = scored[0]
        if (best.score < APPROXIMATE_STAT_MIN_SCORE) return { candidates: [] }
        const contenders = scored.filter(item => item.score >= best.score - APPROXIMATE_STAT_MARGIN)
        if (new Set(contenders.map(item => item.row.group)).size !== 1) return { candidates: [] }
        const candidates = []
        for (const { row, score } of contenders) {
          const values = new Map()
          let valid = true
          row.tokens.forEach((token, index) => {
            const value = numbers[index]
            const previous = values.get(token.key)
            if (previous != null && previous !== value) valid = false
            values.set(token.key, value)
          })
          if (valid) candidates.push({ en: row.en, values, entry: row.entry, score })
        }
        return { candidates }
      }
    }
    return builtIndex
  }

  return {
    step(maxItems = 2500) {
      if (builtIndex) return { done: true, index: builtIndex }
      const limit = Number.isFinite(maxItems) && maxItems > 0 ? Math.trunc(maxItems) : 2500
      const end = Math.min(list.length, cursor + limit)
      for (; cursor < end; cursor += 1) {
        processEntry(list[cursor])
      }
      if (cursor >= list.length) {
        return { done: true, index: finalize() }
      }
      return { done: false, processed: cursor, total: list.length }
    },
    finish() {
      if (!builtIndex) {
        for (; cursor < list.length; cursor += 1) {
          processEntry(list[cursor])
        }
        finalize()
      }
      return builtIndex
    }
  }
}

export function createApproximateStatIndex(options) {
  return createApproximateStatIndexBuilder(options).finish()
}
