import { PRICE_CHECK_STATE_FILTERS } from '../../../shared/priceCheckMetadata.js'

const PREVIEW_OPTIONS = {
  status: 'available',
  listed: 'any',
  currency: 'chaos_divine',
  collapseListings: false,
  autoLoadDistribution: true,
  initialSelection: 'auto'
}

const PREVIEW_NOW = Date.now()
const PREVIEW_INDEXED = (minutesAgo) => new Date(PREVIEW_NOW - minutesAgo * 60_000).toISOString()

const PREVIEW_STATE = {
  status: 'ready',
  league: '当前赛季（预览）',
  dcRate: { value: 168, source: 'cn-price-db' },
  itemDust: {
    currentDust: 6825,
    q20Dust: 9555,
    itemLevel: 86,
    quality: 0,
    influencesCount: 0,
    corruptedImplicitsCount: 0,
    baseVal: 2.73
  },
  model: {
    item: {
      name: '意志交锋',
      baseType: '黄金之面',
      category: '头盔',
      rarity: '传奇',
      itemLevel: 86
    },
    identity: {
      name: '意志交锋',
      type: '黄金之面',
      category: 'armour.helmet',
      categoryLabel: '头盔',
      nameEnabled: true
    },
    facts: {
      identified: true,
      corrupted: false,
      mirrored: false,
      fractured: true,
      split: false,
      mutated: false,
      vestigial: false,
      synthesised: false,
      searing: false,
      tangled: false,
      crafted: true,
      veiled: false
    },
    rarityFilter: 'any',
    stateFilters: Object.fromEntries(PRICE_CHECK_STATE_FILTERS.map(({ key }) => [key, 'any'])),
    properties: [
      { id: 'armour', label: '护甲', enabled: true, min: 320, autoSelection: { enabled: true, reason: '高护甲防具核心属性' } },
      { id: 'energyShield', label: '能量护盾', enabled: false, min: 65, autoSelection: { enabled: false, reason: '未达到自动预选阈值' } }
    ],
    stats: [
      {
        key: 'explicit:preview-life',
        id: 'explicit.stat_preview_life',
        type: 'explicit',
        text: '+# 最大生命',
        tags: ['生命'],
        tier: 1,
        enabled: true,
        autoSelection: { enabled: true, reason: '高数值总最大生命' },
        min: 82
      },
      {
        key: 'explicit:preview-resistance',
        id: 'explicit.stat_preview_resistance',
        type: 'explicit',
        text: '+#% 火焰抗性',
        tags: ['火焰', '抗性'],
        tier: 2,
        enabled: false,
        autoSelection: { enabled: false, reason: '未达到该部位综合阈值（需 ≥ 75）' },
        min: 38
      }
    ],
    unknownStats: [],
    information: [
      { id: 'preview-item-level', label: '物品等级', value: 86, suffix: '' }
    ]
  },
  result: {
    queryId: 'preview-query',
    total: 18,
    listings: [
      {
        id: 'preview-listing-1',
        indexed: PREVIEW_INDEXED(3),
        accountName: 'ExileMerchant01',
        characterName: 'ExileMerchant01',
        online: true,
        afk: false,
        amount: 15,
        currency: 'chaos',
        currencyLabel: '混沌石',
        priceType: '~b/o',
        itemLevel: 86,
        seller: 'ExileMerchant01',
        instantBuyout: true,
        hasHideoutToken: true,
        itemPreview: {
          frameType: 3,
          rarity: 'unique',
          name: '意志交锋',
          typeLine: '黄金之面',
          itemLevel: 86,
          quality: 20,
          sockets: { count: 4, maxLinks: 4, text: 'B-B-G-R' },
          statsSummary: [
            { key: 'ev', label: '闪避', value: '482' },
            { key: 'es', label: '护盾', value: '126' }
          ],
          modGroups: [
            {
              type: 'explicit',
              mods: [
                {
                  text: '+89 最大生命',
                  inlineText: '+89(70-90) 最大生命',
                  segments: [{ text: '+89' }, { text: '(70-90)', isRange: true, rollPercent: 95 }, { text: ' 最大生命' }],
                  statId: 'explicit.stat_preview_life',
                  ranges: ['70-90'],
                  rollPercent: 95
                },
                {
                  text: '该装备的闪避和能量护盾提高 388%',
                  inlineText: '该装备的闪避和能量护盾提高 388(350-400)%',
                  segments: [{ text: '该装备的闪避和能量护盾提高 388' }, { text: '(350-400)', isRange: true, rollPercent: 76 }, { text: '%' }],
                  ranges: ['350-400'],
                  rollPercent: 76
                },
                {
                  text: '+42% 火焰抗性',
                  inlineText: '+42(30-45)% 火焰抗性',
                  segments: [{ text: '+42' }, { text: '(30-45)', isRange: true, rollPercent: 80 }, { text: '% 火焰抗性' }],
                  statId: 'explicit.stat_preview_resistance',
                  ranges: ['30-45'],
                  rollPercent: 80
                }
              ]
            }
          ],
          dust: {
            currentDust: 9555,
            chaosEquivalent: 15,
            dustPerChaos: 637,
            itemLevel: 86,
            quality: 20,
            influencesCount: 0,
            corruptedImplicitsCount: 0,
            baseVal: 2.73
          }
        }
      },
      {
        id: 'preview-listing-2',
        indexed: PREVIEW_INDEXED(18),
        accountName: 'KalguurTraderLongName99',
        characterName: 'KalguurTraderLongName99',
        online: true,
        afk: false,
        amount: 20,
        currency: 'chaos',
        currencyLabel: '混沌石',
        priceType: '~b/o',
        itemLevel: 84,
        seller: 'KalguurTraderLongName99',
        instantBuyout: false,
        hasHideoutToken: false,
        itemPreview: {
          frameType: 3,
          rarity: 'unique',
          name: '意志交锋',
          typeLine: '黄金之面',
          itemLevel: 84,
          flags: [{ key: 'corrupted', label: '已腐化', tone: 'danger' }],
          statsSummary: [
            { key: 'ev', label: '闪避', value: '412' },
            { key: 'es', label: '护盾', value: '108' }
          ],
          modGroups: [
            {
              type: 'explicit',
              mods: [
                {
                  text: '+84 最大生命',
                  inlineText: '+84(70-90) 最大生命',
                  segments: [{ text: '+84' }, { text: '(70-90)', isRange: true, rollPercent: 70 }, { text: ' 最大生命' }],
                  statId: 'explicit.stat_preview_life',
                  ranges: ['70-90'],
                  rollPercent: 70
                },
                {
                  text: '该装备的闪避和能量护盾提高 361%',
                  inlineText: '该装备的闪避和能量护盾提高 361(350-400)%',
                  segments: [{ text: '该装备的闪避和能量护盾提高 361' }, { text: '(350-400)', isRange: true, rollPercent: 22 }, { text: '%' }],
                  ranges: ['350-400'],
                  rollPercent: 22
                }
              ]
            }
          ],
          dust: {
            currentDust: 6825,
            chaosEquivalent: 20,
            dustPerChaos: 341,
            itemLevel: 84,
            quality: 0,
            influencesCount: 0,
            corruptedImplicitsCount: 0,
            baseVal: 2.73
          }
        }
      }
    ],
    samples: [{ currency: 'chaos', count: 2, median: null }],
    disclaimer: '挂单参考，不代表成交价',
    distribution: {
      target: 100,
      fetched: 2,
      usable: 2,
      complete: true,
      converted: true,
      groups: [
        { key: 'chaos:15', amount: 15, currency: 'chaos', currencyLabel: '混沌石', chaosEquivalent: 15, count: 1, chaosCount: 1, divineCount: 0, percent: 50, highest: true },
        { key: 'chaos:20', amount: 20, currency: 'chaos', currencyLabel: '混沌石', chaosEquivalent: 20, count: 1, chaosCount: 1, divineCount: 0, percent: 50, highest: true }
      ],
      disclaimer: '已抓取挂单样本分布，不代表全部挂单或实际成交价'
    }
  },
  catalog: {
    provider: 'official',
    gameVersion: '预览样例',
    counts: { stats: 2 },
    degraded: false,
    loading: false
  }
}

export function createPriceCheckPreview() {
  return {
    state: structuredClone(PREVIEW_STATE),
    options: structuredClone(PREVIEW_OPTIONS)
  }
}
