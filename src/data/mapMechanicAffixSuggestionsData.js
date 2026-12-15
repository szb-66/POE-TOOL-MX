/**
 * POE1 3.30.0 地图内可洗交互玩法（保险箱 Strongbox & 花园根须 Sacred Flora）
 * 离线词库视图：直接复用单一真源 shared/mapMechanicAffixCatalog.json（供前端、主进程与 Python 共享）。
 */

import catalog from '../../shared/mapMechanicAffixCatalog.json' with { type: 'json' }

export const MAP_MECHANIC_AFFIX_CATALOG_META = Object.freeze({
  ...catalog.meta,
  sourceUrls: Object.freeze([...(catalog.meta?.sourceUrls || [])])
})

export const MAP_MECHANIC_AFFIX_CATEGORIES = Object.freeze(
  Object.fromEntries(
    Object.entries(catalog.categories || {}).map(([key, value]) => [key, Object.freeze({ ...value })])
  )
)

export const MAP_MECHANIC_TRADITIONAL_TO_SIMPLIFIED = Object.freeze({
  trad: String(catalog.traditionalToSimplified?.trad || ''),
  simp: String(catalog.traditionalToSimplified?.simp || '')
})

export const MAP_MECHANIC_AFFIX_SUGGESTIONS = Object.freeze(
  (catalog.entries || []).map(item => Object.freeze({
    ...item,
    aliases: Object.freeze([...(item.aliases || [])]),
    matchKeywordsCn: Object.freeze([...(item.matchKeywordsCn || [])]),
    matchKeywordsEn: Object.freeze([...(item.matchKeywordsEn || [])]),
    distinctiveTokensCn: Object.freeze([...(item.distinctiveTokensCn || [])]),
    distinctiveTokensEn: Object.freeze([...(item.distinctiveTokensEn || [])])
  }))
)
