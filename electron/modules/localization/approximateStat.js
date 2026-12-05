// 近似词缀匹配：仅在精确/繁简转换均未命中时兜底。
// 典型场景是游戏客户端文本与签名汉化资源存在细微漂移（如繁体残留“暴怒狀態”对应资源中的“暴走状态”），
// 逐条补词典无法穷尽，因此按“去数字骨架 + 编辑距离”在同参数个数的词缀模板中寻找唯一高相似候选。
// 安全约束：要求高相似度、足够长度，且次优候选若属于不同词缀组则视为歧义并放弃匹配。

const PLACEHOLDERS = /\{(\d*)(?::([^}]+))?\}|#/g
const NUMBER = /[+-]?\d+(?:\.\d+)?(?:[（(][+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?[）)])?/g
const NOISE = /[\s，。,.、:：;；!！?？"“”'‘’（）()[\]【】「」『』…—–-]/g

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

export function extractStatNumbers(value) {
  return [...String(value || '').matchAll(NUMBER)].map(match => match[0].replaceAll('（', '(').replaceAll('）', ')').replace(/\s+/g, ''))
}

export function editDistance(left, right, limit = Infinity) {
  if (left === right) return 0
  const a = [...left]
  const b = [...right]
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
      if (current[j] < rowMin) rowMin = current[j]
    }
    if (rowMin > limit) return limit + 1
    previous = current
  }
  return previous[b.length]
}

/**
 * @param {object} options
 * @param {Array} options.entries 已校验的展示词条（kind === 'stat'）
 * @param {(value: string) => string} options.simplify 繁转简
 * @param {(value: string) => object|null} options.template 模板解析（返回 tokens）
 * @param {(entry: object) => boolean} options.isItemStat 只允许物品词缀表参与近似匹配
 */
export function createApproximateStatIndex({ entries, simplify, template, isItemStat = () => true }) {
  const byCount = new Map()
  const seen = new Set()
  for (const entry of entries) {
    if (entry?.kind !== 'stat' || !entry.en || !isItemStat(entry)) continue
    const target = template(entry.en)
    const targetKeys = target ? [...new Set(target.tokens.map(token => token.key))].sort().join(',') : ''
    const aliases = new Set([entry.cn, entry.tw, entry.tw ? simplify(entry.tw) : '', entry.cn ? simplify(entry.cn) : ''].filter(Boolean))
    for (const alias of aliases) {
      if (alias.includes('\n')) continue
      const localized = template(alias)
      if (Boolean(localized) !== Boolean(target)) continue
      if (localized && [...new Set(localized.tokens.map(token => token.key))].sort().join(',') !== targetKeys) continue
      const skeleton = statSkeleton(simplify(alias))
      const identity = `${skeleton}\0${entry.en}`
      if (seen.has(identity)) continue
      seen.add(identity)
      const tokens = localized ? localized.tokens : []
      if (skeleton.replaceAll('#', '').length < MIN_SKELETON_LENGTH) continue
      const count = tokens.length
      if (!byCount.has(count)) byCount.set(count, [])
      byCount.get(count).push({ skeleton, tokens, en: entry.en, entry, group: `${entry.table}\0${entry.id}` })
    }
  }

  return {
    size: [...byCount.values()].reduce((sum, rows) => sum + rows.length, 0),
    /**
     * 返回 { candidates: [{ en, values, entry, score }] }；无唯一可信候选时返回空数组。
     */
    match(text) {
      const simplified = simplify(String(text || ''))
      const skeleton = statSkeleton(simplified)
      const bare = skeleton.replaceAll('#', '')
      if (bare.length < MIN_SKELETON_LENGTH) return { candidates: [] }
      const numbers = extractStatNumbers(simplified)
      const rows = byCount.get(numbers.length) || []
      const length = [...skeleton].length
      const limit = Math.floor(length * (1 - APPROXIMATE_STAT_MIN_SCORE + APPROXIMATE_STAT_MARGIN)) + 1
      const scored = []
      for (const row of rows) {
        const rowLength = [...row.skeleton].length
        if (Math.abs(rowLength - length) > limit) continue
        const distance = editDistance(skeleton, row.skeleton, limit)
        if (distance > limit) continue
        scored.push({ row, score: 1 - distance / Math.max(length, rowLength) })
      }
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
}
