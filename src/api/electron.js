/**
 * Electron API 封装层
 * 统一管理 IPC 调用，提供语义化接口
 */

import { writeTextToClipboard } from '../utils/clipboardWriter.js'
import { BEAST_MARKET_CATALOG, HOT_BEAST_IDS } from '../../shared/beastMarketCatalog.js'

const isElectron = typeof window !== 'undefined' && !!window.electronAPI

// Vue/Pinia expose nested state as Proxy objects. Electron's context bridge
// cannot clone those values, so every crafting payload must cross the bridge
// as plain data instead of leaking renderer reactivity into IPC.
const craftingIpcPayload = (value) => {
  if (value === null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

const mockApi = {
  marketLocalization: {
    status: () => Promise.resolve({ success: true, data: { supported: false, enabled: false, state: 'disabled', helperAvailable: false } }),
    enable: () => Promise.reject(new Error('请在桌面版中启用市集翻译')),
    disable: () => Promise.resolve({ success: true, data: { supported: false, enabled: false, state: 'disabled' } }),
    onState: () => () => {}
  },
  stashValuation: {
    getState: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    listTabs: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    refreshPrices: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    scan: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    cancelScan: () => Promise.resolve({ success: true, data: { cancelled: false } }),
    savePreferences: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    setOverride: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    removeOverride: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    setExcluded: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    listSnapshots: () => Promise.resolve({ success: true, data: [] }),
    getSnapshot: () => Promise.resolve({ success: true, data: null }),
    deleteSnapshot: () => Promise.resolve({ success: true, data: { deleted: false, snapshots: [] } }),
    renameSnapshot: () => Promise.resolve({ success: true, data: { snapshot: null, snapshots: [] } }),
    fetchSellComparison: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持仓库资产统计' } }),
    cancelSellComparison: () => Promise.resolve({ success: true, data: { cancelled: false } }),
    queryItemMarketPrice: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持按需查实价' } }),
    onProgress: () => () => {}
  },
  bossProfit: {
    getSnapshot: () => Promise.resolve({
      success: true,
      data: {
        serverId: 'cn',
        serverLabel: '国服',
        league: 'S31赛季',
        chaosPerDivine: 210,
        dcRateSource: 'cn-price-db',
        updatedAt: new Date().toISOString(),
        catalogUpdatedAt: new Date().toISOString(),
        fromCache: true,
        warnings: ['当前为浏览器预览模式，展示示例行情；桌面版自动对接本服共享价格库与官方市集核价'],
        tradeCacheTtlMs: 30 * 60 * 1000,
        auth: { authenticated: false, league: 'S31赛季', accountName: '' },
        priceMap: {
          'exact:fragment-of-the-phoenix': { chaosValue: 18, source: 'catalog' },
          'exact:fragment-of-the-hydra': { chaosValue: 17, source: 'catalog' },
          'exact:fragment-of-the-minotaur': { chaosValue: 18, source: 'catalog' },
          'exact:fragment-of-the-chimera': { chaosValue: 17, source: 'catalog' },
          'exact:fragment-of-knowledge': { chaosValue: 92, source: 'catalog' },
          'exact:fragment-of-shape': { chaosValue: 96, source: 'catalog' },
          'exact:fragment-of-terror': { chaosValue: 84, source: 'catalog' },
          'exact:fragment-of-emptiness': { chaosValue: 88, source: 'catalog' },
          'exact:fragment-of-constriction': { chaosValue: 16, source: 'catalog' },
          'exact:fragment-of-enslavement': { chaosValue: 15, source: 'catalog' },
          'exact:fragment-of-eradication': { chaosValue: 16, source: 'catalog' },
          'exact:fragment-of-purification': { chaosValue: 15, source: 'catalog' },
          'exact:cosmic-fragment': { chaosValue: 120, source: 'catalog' },
          'exact:reality-fragment': { chaosValue: 148, source: 'catalog' },
          'exact:awakening-fragment': { chaosValue: 85, source: 'catalog' },
          'exact:devouring-fragment': { chaosValue: 155, source: 'catalog' },
          'exact:blazing-fragment': { chaosValue: 112, source: 'catalog' },
          'exact:synthesising-fragment': { chaosValue: 95, source: 'catalog' },
          'exact:decaying-fragment': { chaosValue: 110, source: 'catalog' },
          'exact:reverent-fragment': { chaosValue: 90, source: 'catalog' },
          'exact:lonely-fragment': { chaosValue: 78, source: 'catalog' },
          'exact:traumatic-fragment': { chaosValue: 82, source: 'catalog' },
          'exact:the-mavens-writ': { chaosValue: 115, source: 'catalog' },
          'exact:screaming-invitation': { chaosValue: 135, source: 'catalog' },
          'exact:incandescent-invitation': { chaosValue: 125, source: 'catalog' },
          'exact:orb-of-dominance': { chaosValue: 320, source: 'catalog' },
          'exact:orb-of-conflict': { chaosValue: 95, source: 'catalog' },
          'exact:awakeners-orb': { chaosValue: 410, source: 'catalog' },
          'exact:eldritch-chaos-orb': { chaosValue: 38, source: 'catalog' },
          'exact:eldritch-orb-of-annulment': { chaosValue: 42, source: 'catalog' },
          'exact:eldritch-exalted-orb': { chaosValue: 24, source: 'catalog' },
          'exact:exceptional-eldritch-ichor': { chaosValue: 64, source: 'catalog' },
          'exact:exceptional-eldritch-ember': { chaosValue: 58, source: 'catalog' },
          'exact:sacred-blossom': { chaosValue: 185, source: 'catalog' },
          'exact:sacred-crystallised-lifeforce': { chaosValue: 235, source: 'catalog' },
          'exact:an-audience-with-the-king': { chaosValue: 260, source: 'catalog' },
          'exact:al-hezmins-crest': { chaosValue: 24, source: 'catalog' },
          'exact:barans-crest': { chaosValue: 25, source: 'catalog' },
          'exact:droxs-crest': { chaosValue: 24, source: 'catalog' },
          'exact:veritanias-crest': { chaosValue: 24, source: 'catalog' },
          'exact:echo-of-reverence': { chaosValue: 145, source: 'catalog' },
          'exact:echo-of-loneliness': { chaosValue: 130, source: 'catalog' },
          'exact:echo-of-trauma': { chaosValue: 138, source: 'catalog' },
          'map:ziggurat': { chaosValue: 135, source: 'catalog' },
          'map:abomination': { chaosValue: 118, source: 'catalog' },
          'map:citadel': { chaosValue: 105, source: 'catalog' },
          'map:sanctuary': { chaosValue: 98, source: 'catalog' },
          'map:fortress': { chaosValue: 128, source: 'catalog' },
          'unique_map:cortex': { chaosValue: 190, source: 'catalog' },
          'unique:nimis': { chaosValue: 28500, source: 'catalog' },
          'unique:progenesis': { chaosValue: 24800, source: 'catalog' },
          'unique:ashes-of-the-stars': { chaosValue: 3800, source: 'catalog' },
          'unique:crystallised-omniscience': { chaosValue: 4100, source: 'catalog' },
          'unique:bottled-faith': { chaosValue: 1650, source: 'catalog' },
          'unique:rational-doctrine': { chaosValue: 1850, source: 'catalog' },
          'unique:dying-sun': { chaosValue: 165, source: 'catalog' },
          'unique:starforge': { chaosValue: 1250, source: 'catalog' },
          'unique:voidforge': { chaosValue: 4600, source: 'catalog' },
          'unique:oriaths-end': { chaosValue: 2900, source: 'catalog' },
          'unique:melding-of-the-flesh': { chaosValue: 420, source: 'catalog' },
          'unique:legacy-of-fury': { chaosValue: 14, source: 'catalog' },
          'unique:shapers-touch': { chaosValue: 3, source: 'catalog' },
          'unique:voidwalker': { chaosValue: 2, source: 'catalog' },
          'unique:yoke-of-suffering': { chaosValue: 680, source: 'catalog' },
          'unique:wine-of-the-prophet': { chaosValue: 9800, source: 'catalog' },
          'unique:whispers-of-infinity': { chaosValue: 1450, source: 'catalog' },
          'unique:coiling-whisper': { chaosValue: 1180, source: 'catalog' },
          'unique:enmitys-embrace': { chaosValue: 1320, source: 'catalog' },
          'gem1:awakened-empower-support': { chaosValue: 32500, source: 'catalog' },
          'gem1:awakened-enlighten-support': { chaosValue: 29400, source: 'catalog' },
          'gem1:awakened-enhance-support': { chaosValue: 6400, source: 'catalog' },
          'gem1:awakened-multistrike-support': { chaosValue: 11200, source: 'catalog' },
          'gem1:awakened-spell-echo-support': { chaosValue: 4200, source: 'catalog' },
          'gem1:awakened-gmp-support': { chaosValue: 3600, source: 'catalog' },
          'unid:forbidden-flesh': { chaosValue: 4200, source: 'trade', listingCount: 8, totalListings: 34, updatedAt: new Date().toISOString() },
          'unid:forbidden-flame': { chaosValue: 3980, source: 'trade', listingCount: 7, totalListings: 29, updatedAt: new Date().toISOString() }
        }
      }
    }),
    checkMarketPrices: () => Promise.resolve({
      success: false,
      error: { code: 'ELECTRON_REQUIRED', message: '请在桌面端中登录账号后核查本服市集实价' }
    }),
    cancelMarketCheck: () => Promise.resolve({ success: true, data: { cancelled: false } }),
    onPricesUpdated: () => () => {},
    onCheckProgress: () => () => {}
  },
  beastMarket: {
    getSnapshot: () => {
      const samplePrices = {
        Wild_Bristle_Matron: { chaosValue: 180, listingCount: 24, sellerCount: 16, reporterCount: 5, change7d: 8.4 },
        Craicic_Croaker: { chaosValue: 145, listingCount: 19, sellerCount: 14, reporterCount: 4, change7d: 5.2 },
        Fenumal_Plagued_Arachnid: { chaosValue: 95, listingCount: 31, sellerCount: 22, reporterCount: 6, change7d: -2.1 },
        Vivid_Vulture: { chaosValue: 82, listingCount: 12, sellerCount: 9, reporterCount: 3, change7d: 3.6 },
        Wild_Hellion_Alpha: { chaosValue: 56, listingCount: 28, sellerCount: 19, reporterCount: 4, change7d: 1.5 },
        Wild_Brambleback: { chaosValue: 44, listingCount: 21, sellerCount: 15, reporterCount: 3, change7d: -4.0 },
        Primal_Cystcaller: { chaosValue: 28, listingCount: 17, sellerCount: 11, reporterCount: 3, change7d: 0.8 },
        Farric_Wolf_Alpha: { chaosValue: 14, listingCount: 35, sellerCount: 25, reporterCount: 4, change7d: -1.2 },
        Farric_Tiger_Alpha: { chaosValue: 12, listingCount: 14, sellerCount: 10, reporterCount: 2, change7d: 0 }
      }
      const nowIso = new Date().toISOString()
      const items = BEAST_MARKET_CATALOG.map((beast) => {
        const hit = samplePrices[beast.id]
        if (hit) {
          return {
            ...beast,
            isPriced: true,
            chaosValue: hit.chaosValue,
            divineValue: Number((hit.chaosValue / 210).toFixed(2)),
            change7d: hit.change7d,
            listingCount: hit.listingCount,
            totalListings: null,
            sellerCount: hit.sellerCount,
            reporterCount: hit.reporterCount,
            confidence: 'crowdsourced',
            lowConfidence: false,
            icon: '',
            baseType: '',
            tradeUrl: '',
            priceSource: 'crowdsourced',
            provider: 'cn-price-db',
            updatedAt: nowIso
          }
        }
        return {
          ...beast,
          isPriced: false,
          chaosValue: null,
          divineValue: null,
          change7d: null,
          listingCount: null,
          totalListings: null,
          sellerCount: null,
          reporterCount: null,
          confidence: 'unpriced',
          lowConfidence: false,
          icon: '',
          baseType: '',
          tradeUrl: '',
          priceSource: 'unpriced',
          provider: '',
          updatedAt: ''
        }
      })
      const pricedCount = items.filter((item) => item.isPriced).length
      const hotMissingIds = HOT_BEAST_IDS.filter((id) => !samplePrices[id])
      return Promise.resolve({
        success: true,
        data: {
          serverId: 'cn',
          serverLabel: '国服',
          league: 'S31赛季',
          provider: 'cn-price-db',
          chaosPerDivine: 210,
          dcRateSource: 'cn-price-db',
          updatedAt: nowIso,
          catalogUpdatedAt: nowIso,
          fromCache: true,
          snapshotAvailable: true,
          warnings: ['当前为浏览器预览模式，展示示例国服行情；桌面版自动对接本服价格库与市集核价'],
          totalCount: items.length,
          pricedCount,
          unpricedCount: items.length - pricedCount,
          hotMissingIds,
          hotMissingCount: hotMissingIds.length,
          items
        }
      })
    },
    checkPrice: () => Promise.resolve({
      success: false,
      error: { code: 'ELECTRON_REQUIRED', message: '请在桌面端中登录账号后核查本服野兽实价' }
    }),
    batchCheck: () => Promise.resolve({
      success: false,
      error: { code: 'ELECTRON_REQUIRED', message: '请在桌面端中登录账号后批量核查本服野兽实价' }
    }),
    cancelBatchCheck: () => Promise.resolve({ success: true, data: false }),
    openTrade: () => Promise.resolve({
      success: false,
      error: { code: 'ELECTRON_REQUIRED', message: '仅桌面端支持打开官方市集页面' }
    }),
    onBatchProgress: () => () => {}
  },
  valuableBases: {
    getState: () => Promise.resolve({
      success: true,
      data: {
        serverId: 'cn',
        serverLabel: '国服',
        serverOrigin: 'https://poe.game.qq.com',
        auth: { authenticated: false, league: '', accountName: '' },
        ninjaLeagues: [{ id: 'Covens', name: 'Covens' }, { id: 'Standard', name: 'Standard' }],
        categories: { armour: '护甲', weapon: '武器', accessory: '首饰', cluster: '星团珠宝', other: '其他特殊底材' },
        influences: {
          shaper: { en: 'Shaper', cn: '塑界者' },
          elder: { en: 'Elder', cn: '裂界者' },
          crusader: { en: 'Crusader', cn: '圣战者' },
          redeemer: { en: 'Redeemer', cn: '救赎者' },
          hunter: { en: 'Hunter', cn: '狩猎者' },
          warlord: { en: 'Warlord', cn: '督军' }
        },
        altComboCategories: [
          { id: 'caster_weapon', label: '法杖 / 短杖 / 匕首' },
          { id: 'amulet', label: '项链' },
          { id: 'armour_shield', label: '防御护甲 / 盾牌' },
          { id: 'bow_quiver', label: '弓 / 箭袋' },
          { id: 'ring_belt', label: '戒指 / 腰带' },
          { id: 'flask', label: '功能药剂' },
          { id: 'cluster', label: '星团珠宝' },
          { id: 'custom', label: '自定义关注' }
        ]
      }
    }),
    fetchMarket: () => Promise.resolve({
      success: true,
      data: {
        league: 'Covens',
        leagues: [{ id: 'Covens', name: 'Covens' }, { id: 'Standard', name: 'Standard' }],
        updatedAt: new Date().toISOString(),
        fetchedAt: Date.now(),
        fromCache: true,
        stale: false,
        cooldownRemainingSec: 0,
        chaosPerDivine: 180,
        currencyRates: { chaosPerDivine: 180, alterationChaos: 0.12, augmentationChaos: 0.02 },
        stats: { baseTypeCount: 4, clusterJewelCount: 2, totalCount: 6 },
        warnings: ['当前为浏览器预览模式，展示本地示例行情；桌面版将自动拉取 poe.ninja 实时行情'],
        items: [
          {
            id: 'base:helical-ring-85',
            kind: 'baseType',
            baseId: 'base:27e2c00ece1676f3',
            nameEn: 'Helical Ring',
            baseTypeEn: 'Helical Ring',
            baseTypeCn: '螺纹戒指',
            displayNameCn: '螺纹戒指',
            displayNameEn: 'Helical Ring',
            itemClass: 'Ring',
            category: 'accessory',
            categoryLabel: '首饰',
            itemLevel: 85,
            variant: '',
            influences: [],
            influenceBadges: [],
            chaosValue: 6440,
            divineValue: 35.8,
            change7d: 8.4,
            listingCount: 749,
            lowConfidence: false,
            icon: '',
            searchText: '螺纹戒指 helical ring'
          },
          {
            id: 'base:simplex-amulet-85',
            kind: 'baseType',
            baseId: 'base:049e074cb365ae49',
            nameEn: 'Simplex Amulet',
            baseTypeEn: 'Simplex Amulet',
            baseTypeCn: '朴实项链',
            displayNameCn: '朴实项链',
            displayNameEn: 'Simplex Amulet',
            itemClass: 'Amulet',
            category: 'accessory',
            categoryLabel: '首饰',
            itemLevel: 85,
            variant: '',
            influences: [],
            influenceBadges: [],
            chaosValue: 4894,
            divineValue: 27.2,
            change7d: -3.1,
            listingCount: 902,
            lowConfidence: false,
            icon: '',
            searchText: '朴实项链 simplex amulet'
          },
          {
            id: 'cluster:minion-12-84',
            kind: 'clusterJewel',
            baseId: 'base:23923e2b56bfc2e1',
            nameEn: 'Minions deal 10% increased Damage',
            baseTypeEn: 'Large Cluster Jewel',
            baseTypeCn: '大型星团珠宝',
            displayNameCn: '大型星团珠宝 (12天赋) · 召唤生物的伤害提高 10%',
            displayNameEn: 'Large Cluster Jewel (12 passives) · Minions deal 10% increased Damage',
            enchantTextCn: '召唤生物的伤害提高 10%',
            enchantTextEn: 'Minions deal 10% increased Damage',
            passiveCount: 12,
            enchantOptionId: '17',
            itemClass: 'Jewel',
            category: 'cluster',
            categoryLabel: '星团珠宝',
            itemLevel: 84,
            variant: '12 passives',
            influences: [],
            influenceBadges: [],
            chaosValue: 2880,
            divineValue: 16,
            change7d: 15.38,
            listingCount: 673,
            lowConfidence: false,
            icon: '',
            searchText: '大型星团珠宝 召唤生物的伤害提高 10% large cluster jewel minions'
          },
          {
            id: 'cluster:mana-res-3-84',
            kind: 'clusterJewel',
            baseId: 'base:75e2973b1459dd93',
            nameEn: '6% increased Mana Reservation Efficiency of Skills',
            baseTypeEn: 'Small Cluster Jewel',
            baseTypeCn: '小型星团珠宝',
            displayNameCn: '小型星团珠宝 (3天赋) · 技能的魔力保留效能提高 6%',
            displayNameEn: 'Small Cluster Jewel (3 passives) · 6% increased Mana Reservation Efficiency of Skills',
            enchantTextCn: '技能的魔力保留效能提高 6%',
            enchantTextEn: '6% increased Mana Reservation Efficiency of Skills',
            passiveCount: 3,
            enchantOptionId: '54',
            itemClass: 'Jewel',
            category: 'cluster',
            categoryLabel: '星团珠宝',
            itemLevel: 84,
            variant: '3 passives',
            influences: [],
            influenceBadges: [],
            chaosValue: 2340,
            divineValue: 13,
            change7d: 2.71,
            listingCount: 935,
            lowConfidence: false,
            icon: '',
            searchText: '小型星团珠宝 魔力保留效能 small cluster jewel mana reservation'
          },
          {
            id: 'base:twilight-regalia-86',
            kind: 'baseType',
            baseId: 'base:628f5c4217a8591d',
            nameEn: 'Twilight Regalia',
            baseTypeEn: 'Twilight Regalia',
            baseTypeCn: '暮光法衣',
            displayNameCn: '暮光法衣',
            displayNameEn: 'Twilight Regalia',
            itemClass: 'BodyArmour',
            category: 'armour',
            categoryLabel: '护甲',
            itemLevel: 86,
            variant: 'Shaper',
            influences: ['shaper'],
            influenceBadges: [{ id: 'shaper', cn: '塑界者', en: 'Shaper' }],
            chaosValue: 185,
            divineValue: 1.03,
            change7d: 4.2,
            listingCount: 120,
            lowConfidence: false,
            icon: '',
            searchText: '暮光法衣 twilight regalia 塑界者 shaper'
          },
          {
            id: 'base:spine-bow-86',
            kind: 'baseType',
            baseId: 'base:9f48f46cdd9a55ba',
            nameEn: 'Spine Bow',
            baseTypeEn: 'Spine Bow',
            baseTypeCn: '脊弓',
            displayNameCn: '脊弓',
            displayNameEn: 'Spine Bow',
            itemClass: 'Bow',
            category: 'weapon',
            categoryLabel: '武器',
            itemLevel: 86,
            variant: '',
            influences: [],
            influenceBadges: [],
            chaosValue: 45,
            divineValue: 0.25,
            change7d: -1.5,
            listingCount: 210,
            lowConfidence: false,
            icon: '',
            searchText: '脊弓 spine bow'
          }
        ]
      }
    }),
    listAltCombos: () => Promise.resolve({
      success: true,
      data: {
        serverId: 'cn',
        currencyPrices: { chaosPerDivine: 180, alterationChaos: 0.12, augmentationChaos: 0.02, source: 'fallback' },
        categories: [
          { id: 'caster_weapon', label: '法杖 / 短杖 / 匕首' },
          { id: 'amulet', label: '项链' },
          { id: 'armour_shield', label: '防御护甲 / 盾牌' },
          { id: 'bow_quiver', label: '弓 / 箭袋' },
          { id: 'ring_belt', label: '戒指 / 腰带' },
          { id: 'flask', label: '功能药剂' },
          { id: 'cluster', label: '星团珠宝' },
          { id: 'custom', label: '自定义关注' }
        ],
        items: [
          {
            id: 'builtin:profane-wand-all-spell',
            builtin: true,
            valid: true,
            category: 'caster_weapon',
            title: '亵渎法杖 · +1 全法术技能石',
            note: '法系毕业法杖核心合成器胚子，单条 +1 全法术即可直接出货或合 +2 法杖',
            baseId: 'base:07aecf09a1b95401',
            baseNameCn: '亵渎法杖',
            baseNameEn: 'Profane Wand',
            minItemLevel: 84,
            itemClass: 'Wand',
            resolvedTargets: [{
              groupId: 'IncreaseSocketedGemLevel',
              affixType: 'prefix',
              effectKey: '所有法术主动技能石等级 #',
              cnEffectKey: '所有法术主动技能石等级 #',
              enEffectKey: '# to Level of all Spell Skill Gems',
              labelCn: '+1 所有法术技能石',
              labelEn: '+1 All Spell Skill Gems',
              minTier: 1,
              bestTierText: '所有法术主动技能石等级 +1',
              requiredLevel: 55,
              targetWeight: 50,
              sideTotalWeight: 79150,
              sideProbability: 0.000632,
              craftItemCondition: {
                kind: 'catalog',
                keyword: '所有法术主动技能石等级 #',
                displayName: '所有法术主动技能石等级 #',
                effectPattern: '所有法术主动技能石等级 #',
                canonicalPattern: '# to Level of all Spell Skill Gems',
                affixType: 'prefix',
                source: 'natural',
                sourceLabel: '基础',
                minTier: 1,
                tiers: [{ tier: 1, name: 'T1', requiredLevel: 55, text: '所有法术主动技能石等级 +1' }]
              }
            }],
            estimate: {
              recommendedStrategy: 'altAug',
              altOnly: { hitProbability: 0.000474, expectedAlts: 2111, exactExpectedAlts: 2110.7, totalChaos: 253.3 },
              altAug: { hitProbability: 0.000632, expectedAlts: 1584, exactExpectedAlts: 1583.0, expectedAugs: 396, exactExpectedAugs: 395.8, totalChaos: 197.9 },
              estimatedChaos: 197.9,
              estimatedDivine: 1.1
            }
          },
          {
            id: 'builtin:quicksilver-flask-effect-ms',
            builtin: true,
            valid: true,
            category: 'flask',
            title: '85 水银药剂 · 25% 效果 + T1 移速',
            note: '魔血（法师之血）毕业水银药标配双词缀，改造+增幅热门搬砖项',
            baseId: 'base:36d8f3fb40da074f',
            baseNameCn: '水银药剂',
            baseNameEn: 'Quicksilver Flask',
            minItemLevel: 85,
            itemClass: 'UtilityFlask',
            resolvedTargets: [
              {
                groupId: 'FlaskRecoverySpeed',
                affixType: 'prefix',
                effectKey: '生效时间缩短 #\n效果提高 #%',
                labelCn: '25% 药剂效果提高',
                labelEn: '25% Increased Effect',
                minTier: 1,
                bestTierText: '生效时间缩短 (23—27)%\n效果提高 25%',
                requiredLevel: 80,
                targetWeight: 1000,
                sideTotalWeight: 26800,
                sideProbability: 0.037313,
                craftItemCondition: {
                  kind: 'catalog',
                  keyword: '生效时间缩短 #%\n效果提高 #%',
                  displayName: '生效时间缩短 #%\n效果提高 #%',
                  effectPattern: '生效时间缩短 #%\n效果提高 #%',
                  canonicalPattern: '#% reduced Duration\n#% increased effect',
                  affixType: 'prefix',
                  source: 'natural',
                  sourceLabel: '基础',
                  minTier: 1,
                  tiers: [{ tier: 1, name: 'T1', requiredLevel: 80, text: '生效时间缩短 (23—27)%\n效果提高 25%' }]
                }
              },
              {
                groupId: 'FlaskBuffWhileHealing',
                affixType: 'suffix',
                effectKey: '生效期间，移动速度加快 #%',
                labelCn: 'T1 移动速度 (12-14%)',
                labelEn: 'T1 Movement Speed (12-14%)',
                minTier: 1,
                bestTierText: '生效期间，移动速度加快 (12—14)%',
                requiredLevel: 85,
                targetWeight: 1000,
                sideTotalWeight: 53000,
                sideProbability: 0.018868,
                craftItemCondition: {
                  kind: 'catalog',
                  keyword: '生效期间，移动速度加快 #%',
                  displayName: '生效期间，移动速度加快 #%',
                  effectPattern: '生效期间，移动速度加快 #%',
                  canonicalPattern: '#% increased Movement Speed during Effect',
                  affixType: 'suffix',
                  source: 'natural',
                  sourceLabel: '基础',
                  minTier: 1,
                  tiers: [{ tier: 1, name: 'T1', requiredLevel: 85, text: '生效期间，移动速度加快 (12—14)%' }]
                }
              }
            ],
            estimate: {
              recommendedStrategy: 'altAug',
              altOnly: { hitProbability: 0.000352, expectedAlts: 2840, exactExpectedAlts: 2840.0, totalChaos: 340.8 },
              altAug: { hitProbability: 0.000704, expectedAlts: 1420, exactExpectedAlts: 1420.0, expectedAugs: 22, exactExpectedAugs: 21.6, totalChaos: 170.8 },
              estimatedChaos: 170.8,
              estimatedDivine: 0.95
            }
          },
          {
            id: 'builtin:large-cluster-35-effect',
            builtin: true,
            valid: true,
            category: 'cluster',
            title: '84+ 大型星团 · 35% 小天赋效果提高',
            note: '12 天赋大型星团（召唤/弓/属性）洗 35% 效果核心前缀',
            baseId: 'base:23923e2b56bfc2e1',
            baseNameCn: '大型星团珠宝',
            baseNameEn: 'Large Cluster Jewel',
            minItemLevel: 84,
            itemClass: 'Jewel',
            resolvedTargets: [{
              groupId: 'AfflictionJewelSmallPassivesHaveIncreasedEffect',
              affixType: 'prefix',
              effectKey: '增加的小天赋效果提高 #%',
              labelCn: 'T1 小天赋效果提高 35%',
              labelEn: 'T1 35% Increased Effect',
              minTier: 1,
              bestTierText: '增加的小天赋效果提高 35%',
              requiredLevel: 84,
              targetWeight: 300,
              sideTotalWeight: 8100,
              sideProbability: 0.037037,
              craftItemCondition: {
                kind: 'catalog',
                keyword: '增加的小天赋效果提高 #%',
                displayName: '增加的小天赋效果提高 #%',
                effectPattern: '增加的小天赋效果提高 #%',
                canonicalPattern: 'Added Small Passive Skills have #% increased Effect',
                affixType: 'prefix',
                source: 'natural',
                sourceLabel: '基础',
                minTier: 1,
                tiers: [{ tier: 1, name: 'T1', requiredLevel: 84, text: '增加的小天赋效果提高 35%' }]
              }
            }],
            estimate: {
              recommendedStrategy: 'altAug',
              altOnly: { hitProbability: 0.027778, expectedAlts: 36, exactExpectedAlts: 36.0, totalChaos: 4.3 },
              altAug: { hitProbability: 0.037037, expectedAlts: 27, exactExpectedAlts: 27.0, expectedAugs: 7, exactExpectedAugs: 6.8, totalChaos: 3.4 },
              estimatedChaos: 3.4,
              estimatedDivine: 0.02
            }
          }
        ]
      }
    }),
    saveCustomAltCombo: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持保存自定义改造组合' } }),
    deleteCustomAltCombo: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持删除自定义改造组合' } }),
    searchCraftableBases: ({ query = '' } = {}) => Promise.resolve({
      success: true,
      data: {
        items: [
          { baseId: 'base:07aecf09a1b95401', baseNameCn: '亵渎法杖', baseNameEn: 'Profane Wand', itemClass: 'Wand', category: '单手武器', requiredLevel: 65 },
          { baseId: 'base:628f5c4217a8591d', baseNameCn: '暮光法衣', baseNameEn: 'Twilight Regalia', itemClass: 'BodyArmour', category: '护甲', requiredLevel: 84 },
          { baseId: 'base:9f48f46cdd9a55ba', baseNameCn: '脊弓', baseNameEn: 'Spine Bow', itemClass: 'Bow', category: '双手武器', requiredLevel: 64 },
          { baseId: 'base:36d8f3fb40da074f', baseNameCn: '水银药剂', baseNameEn: 'Quicksilver Flask', itemClass: 'UtilityFlask', category: '药剂', requiredLevel: 4 }
        ].filter((b) => !query || b.baseNameCn.includes(query) || b.baseNameEn.toLowerCase().includes(query.toLowerCase()))
      }
    }),
    listBaseAltModifiers: () => Promise.resolve({
      success: true,
      data: {
        base: { baseId: 'base:07aecf09a1b95401', name: '亵渎法杖', itemClass: 'Wand' },
        poolStats: { prefixTotalWeight: 79150, suffixTotalWeight: 61200 },
        prefixes: [
          {
            modifierId: 'm1',
            groupId: 'IncreaseSocketedGemLevel',
            affixType: 'prefix',
            effectKey: '所有法术主动技能石等级 #',
            bestTier: 1,
            bestTierText: '所有法术主动技能石等级 +1',
            bestTierProbability: 0.000632,
            tiers: [{ tier: 1, name: 'T1', requiredLevel: 55, text: '所有法术主动技能石等级 +1', weight: 50 }]
          }
        ],
        suffixes: [
          {
            modifierId: 'm2',
            groupId: 'IncreasedCastSpeed',
            affixType: 'suffix',
            effectKey: '施法速度加快 #%',
            bestTier: 1,
            bestTierText: '施法速度加快 (23—25)%',
            bestTierProbability: 0.00817,
            tiers: [{ tier: 1, name: 'T1', requiredLevel: 83, text: '施法速度加快 (23—25)%', weight: 500 }]
          }
        ]
      }
    }),
    previewAltEstimate: () => Promise.resolve({
      success: true,
      data: {
        valid: true,
        estimate: {
          recommendedStrategy: 'altAug',
          altAug: { expectedAlts: 1584, expectedAugs: 396, totalChaos: 197.9, hitProbability: 0.000632 },
          altOnly: { expectedAlts: 2111, totalChaos: 253.3, hitProbability: 0.000474 },
          estimatedChaos: 197.9,
          estimatedDivine: 1.1
        }
      }
    }),
    checkBasePrice: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持官方市集实时核价' } }),
    checkAltComboPrice: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持官方市集实时核价' } }),
    batchCheckAltCombos: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持官方市集批量核价' } }),
    cancelBatchCheck: () => Promise.resolve({ success: true, data: { cancelled: false } }),
    openTradeUrl: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持在默认浏览器打开官方市集' } }),
    openBaseTrade: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持在默认浏览器打开官方市集' } }),
    openAltComboTrade: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 桌面版支持在默认浏览器打开官方市集' } }),
    onBatchProgress: () => () => {}
  },
  localization: {
    catalog: () => Promise.resolve({ success: true, data: { revision: '', aliases: [] } }),
    status: () => Promise.resolve({ success: true, data: { supported: false, busy: false, helperAvailable: false } }),
    selectClient: () => Promise.reject(new Error('请在桌面版中切换国际服客户端版本')),
    scan: () => Promise.reject(new Error('请在桌面版中扫描游戏资源')),
    check: () => Promise.reject(new Error('请在桌面版中检查翻译资源')),
    download: () => Promise.reject(new Error('请在桌面版中下载翻译资源')),
    apply: () => Promise.reject(new Error('请在桌面版中应用游戏汉化')),
    restore: () => Promise.reject(new Error('请在桌面版中恢复游戏原版')),
    resetToEnglish: () => Promise.reject(new Error('请在桌面版中重置游戏汉化为英文原版')),
    openGameDirectory: () => Promise.reject(new Error('请在桌面版中打开游戏目录')),
    openSteamValidate: () => Promise.reject(new Error('请在桌面版中唤起 Steam 验证')),
    pickDirectory: () => Promise.reject(new Error('请在桌面版中选择游戏目录')),
    onState: () => () => {}
  },
  pobLauncher: {
    getState: () => Promise.resolve({ success: true, state: { directory: '', detectedOfficialDirectory: '', layoutKind: 'empty', charm: { installed: false, version: '' }, pob: { installed: false, version: '', headlessReady: false, installKind: 'none', updatable: false, relativePrefix: null }, supported: false, busy: false } }),
    setDirectory: () => Promise.resolve({ success: false, error: '请在桌面开发版中使用 PoB 启动助手' }),
    pickDirectory: () => Promise.resolve({ success: false, error: '请在桌面开发版中使用 PoB 启动助手' }),
    install: () => Promise.resolve({ success: false, error: '请在桌面开发版中使用 PoB 启动助手' }),
    update: () => Promise.resolve({ success: false, error: '请在桌面开发版中使用 PoB 启动助手' }),
    start: () => Promise.resolve({ success: false, error: '请在桌面开发版中使用 PoB 启动助手' }),
    stop: () => Promise.resolve({ success: false, error: '请在桌面开发版中使用 PoB 启动助手' }),
    onState: () => () => {}
  },
  loadingFeedback: {
    begin: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持加载反馈' }),
    finish: () => Promise.resolve({ success: false }),
    getState: () => Promise.resolve({ visible: false, target: 'app', label: '', current: 0, total: 0, activeCount: 0 }),
    onState: () => () => {}
  },
  emergencyStopAll: () => Promise.resolve({ success: true, stopped: [], failed: [] }),
  onEmergencyStopResult: () => () => {},
  batchCrafting: {
    scanInventory: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持背包扫描' }),
    stopScan: () => Promise.resolve({ success: true, stopped: false }),
    returnToScan: () => Promise.resolve({ success: false }),
    getRecovery: () => Promise.resolve({ success: true, checkpoint: null }),
    clearRecovery: () => Promise.resolve({ success: true }),
    onScanProgress: () => () => {},
    onScanRequested: () => () => {}
  },
  configTransfer: {
    open: () => Promise.resolve({ success: false, canceled: false, fileName: '', content: '', errorCode: 'CONFIG_TRANSFER_UNAVAILABLE', error: '仅 Electron 客户端支持配置导入' }),
    save: () => Promise.resolve({ success: false, canceled: false, fileName: '', errorCode: 'CONFIG_TRANSFER_UNAVAILABLE', error: '仅 Electron 客户端支持配置导出' })
  },
  configurationGuide: {
    openFromOverlay: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持浮窗重新定位' } }),
    returnToOverlay: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持返回制作浮窗' } }),
    onRequested: () => () => {}
  },
  system: {
    detectGameDpi: () => Promise.resolve({ found: false, primaryScaleFactor: 1, error: '非 Electron 环境' }),
    onGameServerMismatchChanged: () => () => {},
    onElevationBlocked: () => () => {},
    updateGameWindowTitles: (titles) => Promise.resolve({ success: true, titles }),
    updateGameWindowProcessNames: (processNames) => Promise.resolve({ success: true, processNames }),
    getStartupHealth: () => Promise.resolve({ checkedAt: new Date().toISOString(), items: [] }),
    getAffixPatchStatus: () => Promise.resolve(null),
    recheckAffixPatch: () => Promise.resolve(null),
    dismissAffixPatch: () => Promise.resolve({ dismissed: false, item: null }),
    onAffixPatchChanged: () => () => {},
    getDiagnostics: () => Promise.resolve(null),
    previewDiagnostics: () => Promise.resolve({ success: false, snapshot: null, summary: null, byteLength: 0, error: '仅 Electron 客户端支持诊断预览' }),
    exportDiagnostics: () => Promise.resolve({ success: false, canceled: true }),
    recordDiagnosticEvent: () => Promise.resolve({ recorded: false }),
    recordFeatureUsage: () => Promise.resolve({ recorded: false }),
    recordOnboardingMilestone: () => Promise.resolve({ recorded: false }),
    reportRuntimeError: () => Promise.resolve({ success: true, queued: false }),
    startDiagnosticCapture: () => Promise.resolve({ success: false }),
    getDiagnosticCaptureStatus: () => Promise.resolve({ success: true, activeCapture: null, lastCapture: null }),
    finishDiagnosticCapture: () => Promise.resolve({ success: false }),
    cancelDiagnosticCapture: () => Promise.resolve({ success: true }),
  },
  feedback: {
    pickAttachments: () => Promise.resolve({ success: false, canceled: false, attachments: [], error: '仅 Electron 客户端支持问题反馈', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    addClipboardImage: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持粘贴图片附件', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    registerDroppedFiles: () => Promise.resolve({ success: false, attachments: [], error: '仅 Electron 客户端支持拖拽文件附件', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    addTextAttachment: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持文本附件', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    previewAttachment: () => Promise.resolve({ success: false, dataUrl: '', error: '仅 Electron 客户端支持附件预览', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    submit: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持问题反馈', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    list: () => Promise.resolve({ success: false, items: [], error: '仅 Electron 客户端支持问题反馈', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    conversation: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持问题反馈', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    pickReplyAttachments: () => Promise.resolve({ success: false, canceled: false, attachments: [], error: '仅 Electron 客户端支持问题反馈', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    reply: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持问题反馈', errorCode: 'FEEDBACK_SERVICE_UNAVAILABLE' }),
    onProgress: () => () => {},
    onReplyProgress: () => () => {},
    onRealtimeEvent: () => () => {}
  },
  analysisRules: {
    getStatus: () => Promise.resolve({
      source: 'builtin',
      releaseId: '',
      ruleSeq: 0,
      gameVersion: '',
      minAppVersion: '',
      notes: '',
      publishedAt: null,
      builtinReleaseId: '',
      builtinRuleSeq: 0,
      status: 'idle',
      lastCheckedAt: null,
      lastError: '',
      fallbackReason: ''
    }),
    checkUpdate: () => Promise.resolve({
      source: 'builtin',
      releaseId: '',
      ruleSeq: 0,
      gameVersion: '',
      minAppVersion: '',
      notes: '',
      publishedAt: null,
      builtinReleaseId: '',
      builtinRuleSeq: 0,
      status: 'idle',
      lastCheckedAt: null,
      lastError: '仅 Electron 桌面版支持分析规则热更新',
      fallbackReason: ''
    }),
    resetBuiltin: () => Promise.resolve({
      source: 'builtin',
      releaseId: '',
      ruleSeq: 0,
      gameVersion: '',
      minAppVersion: '',
      notes: '',
      publishedAt: null,
      builtinReleaseId: '',
      builtinRuleSeq: 0,
      status: 'idle',
      lastCheckedAt: null,
      lastError: '',
      fallbackReason: ''
    }),
    onStatusChanged: () => () => {}
  },
  update: {
    getState: () => Promise.resolve({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: false, currentVersion: '', currentIsPrerelease: false, status: 'idle', supported: false, availableVersion: '', availableChannel: '', availableIsPrerelease: false, progress: null, error: '' }),
    configure: (input) => Promise.resolve({ mode: input?.mode === 'automatic' ? 'automatic' : 'manual', source: input?.source === 'github' ? 'github' : 'cnb', channel: input?.channel === 'beta' ? 'beta' : 'stable', autoDownload: input?.autoDownload === true, currentVersion: '', currentIsPrerelease: false, status: 'idle', supported: false, availableVersion: '', availableChannel: '', availableIsPrerelease: false, progress: null, error: '' }),
    check: () => Promise.resolve({ success: false }),
    download: () => Promise.resolve({ success: false }),
    restartAndInstall: () => Promise.resolve({ success: false }),
    acknowledgeInstalled: () => Promise.resolve({ success: true, acknowledged: false }),
    onStateChanged: () => () => {}
  },
  script: {
    generateAndExecute: () => Promise.reject(new Error('非 Electron 环境')),
    stop: () => Promise.resolve({ success: true }),
    getStatus: () => Promise.resolve({ isRunning: false }),
    onStatusChanged: () => () => {},
    detectPythonPath: () => Promise.resolve(null),
  },
  file: {
    getPaths: () => Promise.resolve({}),
    watcher: {
      start: () => Promise.resolve(true),
      stop: () => Promise.resolve(true),
    }
  },
  clipboard: {
    writeText: (text) => writeTextToClipboard(text),
  },
  shortcut: {
    initFromSettings: () => Promise.resolve({ success: true, failed: [], registered: [], intended: [] }),
    register: () => Promise.resolve({ success: true }),
    unregister: () => Promise.resolve({ success: true }),
    beginCapture: () => Promise.resolve({ success: true }),
    endCapture: () => Promise.resolve({ success: true, failed: [] }),
    setScopeEnabled: (enabled) => Promise.resolve({ success: true, enabled: Boolean(enabled), available: true, gameForeground: false }),
    getScopeState: () => Promise.resolve({
      enabled: true,
      available: true,
      gameForeground: false,
      registered: [],
      intended: [],
      failed: [],
      partialFailure: false
    }),
    probeAvailability: (accelerator) => Promise.resolve({ available: true, reason: '', accelerator: String(accelerator || '') }),
    onTriggered: () => () => { },
    onInit: () => () => { },
    onScopeChanged: () => () => { },
    showGameFeedback: () => Promise.resolve({ shown: false }),
  },
  window: {
    minimize: () => { },
    maximize: () => { },
    close: () => { },
    setCloseBehavior: (input) => Promise.resolve({ success: true, behavior: input?.behavior, promptSuppressed: input?.promptSuppressed === true }),
    resolveCloseChoice: (input) => Promise.resolve({ success: true, ...input }),
    cancelCloseChoice: () => Promise.resolve({ success: true }),
    onCloseChoiceRequested: () => () => {},
    openOverlayMainRoute: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持切换主窗口' } }),
    onNavigateMain: () => () => {},
    toggleAlwaysOnTop: () => Promise.resolve(false),
    isAlwaysOnTop: () => Promise.resolve(false),
    getState: () => Promise.resolve({ isMaximized: false, isFullScreen: false }),
    syncTheme: () => Promise.resolve({ success: true }),
    onMaximized: () => () => { },
    onStateChanged: () => () => { },
    openDebugOverlay: () => Promise.resolve({ success: true }),
    closeDebugOverlay: () => Promise.resolve({ success: true }),
    updateDebugOverlay: () => Promise.resolve({ success: true }),
    setDevToolsVisible: (visible) => Promise.resolve({ visible: Boolean(visible) }),
    getDevToolsVisible: () => Promise.resolve({ visible: false }),
    onDevToolsVisibilityChanged: () => () => { },
    pickScreenCoordinate: () => Promise.resolve({ canceled: true }),
    pickScreenRegion: () => Promise.resolve({ canceled: true }),
    previewCalibration: () => Promise.resolve({ success: false, error: '当前环境不支持校准预览' }),
    closeCalibrationPreview: () => Promise.resolve({ success: true }),
    captureRegionPreview: () => Promise.resolve({ success: false, error: '当前环境不支持画面网格预览' }),
    getGameClientBounds: () => Promise.resolve({ success: false, code: 'ELECTRON_REQUIRED', error: '请先启动《流放之路 1》并置于桌面可见状态' }),
    moveOverlay: () => { },
  },
  events: {
    onPythonOutput: () => () => { },
    onUpdateOverlay: () => () => { },
    onUpdateOverlaySettings: () => () => { },
    onScriptStopped: () => () => { },
    onBagDetectionMatch: () => () => { },
    onBagStashProgress: () => () => { },
    onBagStashCompleted: () => () => { },
    onBagStashStopped: () => () => { },
    onBagDetectionStopped: () => () => { },
    onUpdateDebugOverlay: () => () => { },
  },
  overlay: {
    onRecognitionFeedbackUpdated: () => () => {},
    updateSettings: () => Promise.resolve({ success: true }),
    selectBackground: () => Promise.resolve({ success: false, canceled: true }),
    importBackground: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '背景导入仅支持 Electron 客户端' } }),
    getPathForFile: () => '',
  },
  overlayFontScale: {
    get: () => Promise.resolve(null),
    update: (payload) => Promise.resolve({ success: true, config: payload }),
    onChanged: () => () => {}
  },
  bag: {
    startDetection: () => Promise.reject(new Error('非 Electron 环境')),
    stopDetection: () => Promise.resolve({ success: true }),
    startStash: () => Promise.reject(new Error('非 Electron 环境')),
    stopStash: () => Promise.resolve({ success: true }),
    updateOperationDelay: () => Promise.resolve({ success: true }),
    updateEmptySlotThreshold: (emptySlotThreshold) => Promise.resolve({ success: true, emptySlotThreshold }),
    updateRuntimeConfig: (config) => Promise.resolve({ success: true, config, revision: 1 }),
    getSpeedProfile: () => Promise.resolve({ success: true, environmentKey: 'default', profile: null }),
    resetSpeedProfile: () => Promise.resolve({ success: true, environmentKey: 'default', profile: null }),
    captureTemplate: () => Promise.reject(new Error('非 Electron 环境')),
    titleCapture: () => Promise.resolve({ success: false, error: '仅桌面客户端支持一键截取标题模板' }),
    getOverlayState: () => Promise.resolve(null),
    onOverlayState: () => () => {},
    onOverlayHover: () => () => {},
    moveOverlay: () => {},
    updateInterfaceConfig: () => Promise.resolve({ success: true }),
  },
  automationTiming: {
    update: () => Promise.resolve({ success: false, error: '非 Electron 环境' }),
    getSpeedProfile: () => Promise.resolve({ success: true, environmentKey: 'default', profile: null }),
    resetSpeedProfile: () => Promise.resolve({ success: true, environmentKey: 'default', profile: null }),
    onSpeedProfileUpdated: () => () => {}
  },
  pobExport: {
    listCharacters: () => Promise.resolve({ success: false, error: { message: '请在桌面开发版中加载国服角色' } }),
    exportBuild: () => Promise.resolve({ success: false, error: { message: '请在桌面开发版中导出 PoB' } })
  },
  pobAdvisor: {
    getStatus: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持 PoB 构筑提升推荐' } }),
    analyze: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持 PoB 构筑提升推荐' } }),
    recalculate: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持 PoB 构筑提升推荐' } }),
    parseMercenary: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持佣兵数据解析' } }),
    cancelAnalyze: () => Promise.resolve({ success: true, data: { cancelled: true } }),
    scanTradeSlot: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持市集试算' } }),
    scanTradeTop: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持市集试算' } }),
    scanWatchersEye: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持三相在售试算' } }),
    openWatchersEyeTrade: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持打开官方市集' } }),
    openReferenceTrade: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持打开官方市集' } }),
    cancelTradeScan: () => Promise.resolve({ success: true, data: { cancelled: true } }),
    simulateBundle: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持组合试算' } }),
    getAiConfig: () => Promise.resolve({ success: true, data: { enabled: false, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hasApiKey: false } }),
    saveAiConfig: () => Promise.resolve({ success: false, error: { message: '仅桌面版支持保存 AI 配置' } }),
    askAi: () => Promise.resolve({ success: false, error: { message: '仅桌面版支持 AI 解读' } }),
    openTradeUrl: () => Promise.resolve({ success: false }),
    travelToHideout: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅桌面版支持前往卖家藏身处' } }),
    onProgress: () => () => {}
  },
  poeCnAccount: {
    getStatus: () => Promise.resolve({ success: true, data: { authenticated: false, mode: null, accountName: '' } }),
    restore: () => Promise.resolve({ success: true, data: { authenticated: false, mode: null, accountName: '' } }),
    openWebLogin: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持网页登录' } }),
    completeWebLogin: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持网页登录' } }),
    setSessionToken: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持会话认证' } }),
    logout: () => Promise.resolve({ success: true, data: { authenticated: false, mode: null, accountName: '' } }),
    listLeagues: () => Promise.resolve({ success: true, data: [] }),
    setLeague: (league) => Promise.resolve({ success: true, data: { league: String(league || '') } }),
    onStatusChanged: () => () => {}
  },
  chaosRecipe: {
    listTabs: () => Promise.resolve({ success: true, data: [] }),
    refresh: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持仓库读取' } }),
    getSnapshot: () => Promise.resolve({ success: false, error: { message: '暂无仓库快照' } }),
    pickGridRegion: () => Promise.resolve({ success: true, data: { canceled: true } }),
    openOverlay: () => Promise.resolve({ success: true, data: null }),
    closeOverlay: () => Promise.resolve({ success: true }),
    getOverlayState: () => Promise.resolve({ success: true, data: null }),
    startAutomation: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持自动取件' } }),
    pauseAutomation: () => Promise.resolve({ success: false }),
    resumeAutomation: () => Promise.resolve({ success: false }),
    stopAutomation: () => Promise.resolve({ success: true }),
    getAutomationStatus: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    updateRuntime: () => Promise.resolve({ success: true, data: { enabled: false } }),
    getControlState: () => Promise.resolve({ success: true, data: { visible: false } }),
    controlRefresh: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持仓库读取' } }),
    selectControlRecipe: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持配方切换' } }),
    controlPreview: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持高亮' } }),
    controlAction: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持自动取件' } }),
    moveControl: () => {},
    resizeControl: () => {},
    getDetectionState: () => Promise.resolve({ success: true, data: {} }),
    updateDetectionConfig: () => Promise.resolve({ success: true, data: {} }),
    onAutomationEvent: () => () => {},
    onOverlayState: () => () => {},
    onControlState: () => () => {},
    onControlHover: () => () => {},
    onControlOffset: () => () => {},
    onSnapshotUpdated: () => () => {},
    onControlRecipeSelected: () => () => {}
  },
  stashPickup: {
    updateRuntime: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    preview: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持检测预览' } }),
    start: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持自动取件' } }),
    stop: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    getStatus: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    pickGridRegion: () => Promise.resolve({ success: true, data: { canceled: true } }),
    onEvent: () => () => {}
  },
  faustus: {
    getStatus: () => Promise.resolve({ success: true, data: { status: 'idle', reasonCode: '', processed: 0, total: 0 } }),
    pickGridRegion: () => Promise.resolve({ success: true, data: { canceled: true } }),
    start: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持浮士德改价' } }),
    stop: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    fetchDcRate: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持自动获取国际服比例' } }),
    updateRuntime: () => Promise.resolve({ success: true, data: { status: 'idle', reasonCode: '', processed: 0, total: 0 } }),
    resetOverlayPosition: () => Promise.resolve({ success: true, data: { success: true } }),
    startFromOverlay: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持浮士德改价' } }),
    stopFromOverlay: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    startBatchListScanFromOverlay: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持背包批量上架扫描' } }),
    getBatchListingStatus: () => Promise.resolve({ success: true, data: { status: 'idle', phase: '', reasonCode: '', processed: 0, total: 0, listedCount: 0, skippedCount: 0, failedCount: 0, remainingIds: [] } }),
    scanBatchListing: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持扫描背包物品' } }),
    stopBatchListingScan: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    priceCheckBatchItem: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持单件查价' } }),
    startBatchListing: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持浮士德批量上架' } }),
    stopBatchListing: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    getOverlayState: () => Promise.resolve(null),
    onOverlayState: () => () => {},
    onOverlayHover: () => () => {},
    moveOverlay: () => {},
    resizeOverlay: () => {},
    syncOverlayInteractiveRects: () => {},
    onEvent: () => () => {}
  },
  junfeng: {
    updateRuntime: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    preview: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持君锋镇预览' } }),
    start: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持君锋镇取件' } }),
    stop: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    getStatus: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    pickGridRegion: () => Promise.resolve({ success: true, data: { canceled: true } }),
    onEvent: () => () => {}
  },
  bestiary: {
    updateRuntime: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    start: () => Promise.resolve({ success: false, error: { message: '仅 Electron 客户端支持魔物园操作' } }),
    stop: () => Promise.resolve({ success: true, data: { status: 'stopped' } }),
    getStatus: () => Promise.resolve({ success: true, data: { status: 'idle' } }),
    resetOverlayPosition: () => Promise.resolve({ success: true, data: { success: true } }),
    getOverlayState: () => Promise.resolve(null),
    onEvent: () => () => {},
    onOverlayState: () => () => {},
    onOverlayHover: () => () => {},
    moveOverlay: () => {},
    resizeOverlay: () => {},
    syncOverlayInteractiveRects: () => {}
  },
  stashTabs: {
    pickRootRegion: () => Promise.resolve({ success: true, canceled: true }),
    preview: () => Promise.resolve({ success: false, error: '仅 Electron 客户端支持仓库页识别' })
  },
  priceCheck: {
    getStatus: () => Promise.resolve({ success: true, data: { auth: { authenticated: false }, catalog: null } }),
    updateRuntime: (runtime) => Promise.resolve({ success: true, data: { enabled: Boolean(runtime?.enabled) } }),
    updateSettings: (patch) => Promise.resolve({ success: true, data: { options: patch || {}, settingsRevision: 1, dcRate: null } }),
    sampleDcRate: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持采样本服 D:C 比' } }),
    capture: () => Promise.reject(new Error('仅 Electron 客户端支持国服查价')),
    rerun: () => Promise.reject(new Error('仅 Electron 客户端支持国服查价')),
    retryCatalog: () => Promise.reject(new Error('仅 Electron 客户端支持刷新国服交易目录')),
    loadMore: () => Promise.reject(new Error('仅 Electron 客户端支持国服查价')),
    resolveStatCandidate: () => Promise.reject(new Error('仅 Electron 客户端支持国服查价')),
    getOverlayState: () => Promise.resolve({ success: true, data: null }),
    getErrorLog: () => Promise.resolve({ success: true, data: { startedAt: new Date().toISOString(), appVersion: '', server: '', count: 0, entries: [] } }),
    deleteErrorLogEntry: () => Promise.resolve({ success: true, data: { startedAt: new Date().toISOString(), appVersion: '', server: '', count: 0, entries: [] } }),
    reportError: () => Promise.resolve({ success: false, error: { code: 'PREVIEW_UNSUPPORTED', message: '仅 Electron 客户端支持一键上报错误' } }),
    getHabits: () => Promise.resolve({ success: true, data: { version: 1, learningEnabled: true, updatedAt: 0, totalPins: 0, totalActiveLearned: 0, scopes: [] } }),
    setHabitLearningEnabled: (enabled) => Promise.resolve({ success: true, data: { version: 1, learningEnabled: Boolean(enabled), updatedAt: Date.now(), totalPins: 0, totalActiveLearned: 0, scopes: [] } }),
    setHabitPin: () => Promise.resolve({ success: true, data: { version: 1, learningEnabled: true, updatedAt: Date.now(), totalPins: 0, totalActiveLearned: 0, scopes: [] } }),
    removeHabit: () => Promise.resolve({ success: true, data: { version: 1, learningEnabled: true, updatedAt: Date.now(), totalPins: 0, totalActiveLearned: 0, scopes: [] } }),
    resetHabits: () => Promise.resolve({ success: true, data: { version: 1, learningEnabled: true, updatedAt: Date.now(), totalPins: 0, totalActiveLearned: 0, scopes: [] } }),
    closeOverlay: () => Promise.resolve({ success: true }),
    openOfficial: () => Promise.reject(new Error('仅 Electron 客户端支持国服查价')),
    travelToHideout: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持前往卖家藏身处' } }),
    retryCapture: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持查价重试' } }),
    openMainRoute: () => Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持切换主窗口' } }),
    onNavigateMain: () => () => {},
    rendered: (_generation) => {},
    onHotkeyResult: () => () => {},
    onOverlayState: () => () => {},
    onSettingsChanged: () => () => {},
    onCatalogUpdated: () => () => {},
    onHabitsChanged: () => () => {}
  },
  clientEvents: {
    getStatus: () => Promise.resolve({ success: true, data: { enabled: false, logPath: '', state: 'stopped', error: '', events: [] } }),
    updateSettings: () => Promise.reject(new Error('仅 Electron 客户端支持事件中心')),
    selectLogFile: () => Promise.reject(new Error('仅 Electron 客户端支持选择日志')),
    detectLogPath: () => Promise.reject(new Error('仅 Electron 客户端支持自动检测日志')),
    onSnapshot: () => () => {}
  },
  mapTracker: {
    getStatus: () => Promise.resolve({ success: true, data: { settings: { enabled: false, paused: false, enhancements: {} }, activeRun: null, foreground: false, errors: [] } }),
    updateSettings: () => Promise.reject(new Error('仅 Electron 客户端支持地图跟踪')),
    query: () => Promise.resolve({ success: true, data: { items: [], total: 0, page: 1, pageSize: 25, errors: [] } }),
    edit: () => Promise.reject(new Error('仅 Electron 客户端支持地图跟踪')),
    remove: () => Promise.reject(new Error('仅 Electron 客户端支持地图跟踪')),
    exportCsv: () => Promise.reject(new Error('仅 Electron 客户端支持地图跟踪')),
    controlOverlay: () => Promise.resolve({ success: true, data: { available: false } }),
    setSummaryVisible: () => {},
    onSnapshot: () => () => {}
  },
  combat: {
    startPotion: () => Promise.reject(new Error('非 Electron 环境')),
    stopPotion: () => Promise.resolve({ success: true }),
    getPotionStatus: () => Promise.resolve({ running: false, processId: null }),
    updatePotionConfig: (config) => Promise.resolve({ success: true, config, revision: 1, running: false }),
    startLoop: () => Promise.reject(new Error('非 Electron 环境')),
    stopLoop: () => Promise.resolve({ success: true }),
    stopPortal: () => Promise.resolve({ success: true }),
    getLoopStatus: () => Promise.resolve({ running: false, processId: null }),
    updateLoopConfig: (config) => Promise.resolve({ success: true, config, revision: 1, running: false }),
    samplePixel: () => Promise.reject(new Error('非 Electron 环境')),
    executePortal: () => Promise.reject(new Error('非 Electron 环境')),
    startMechanicRoller: () => Promise.resolve({ success: false, error: '玩法洗词仅支持 Electron 桌面客户端' }),
    stopMechanicRoller: () => Promise.resolve({ success: true, stopped: false }),
    getMechanicRollerStatus: () => Promise.resolve({ status: 'idle', running: false, workerReady: false, workerWarming: false, operations: 0 }),
    prewarmMechanicRoller: (_options) => Promise.resolve({ success: false, prewarmed: false, skipped: true }),
    shutdownMechanicRoller: () => Promise.resolve({ success: true, status: { status: 'idle', running: false, workerReady: false, workerWarming: false, processId: null } }),
    onMechanicRollerStatus: () => () => {},
    onMechanicRollerFeedbackUpdated: () => () => {},
    notifyMechanicRollerFeedbackReady: () => Promise.resolve(null),
    notifyMechanicRollerFeedbackFrame: () => Promise.resolve(false),
    syncMechanicRollerRuntime: () => Promise.resolve({ success: false }),
    onStatus: () => () => {}
  },
  storyOverlay: {
    open: () => Promise.resolve({ success: true }),
    close: () => Promise.resolve({ success: true }),
    update: () => Promise.resolve({ success: true }),
    getState: () => Promise.resolve(null),
    getDividerRatio: () => Promise.resolve(0.64),
    resize: () => Promise.resolve({ success: true }),
    setOpacity: () => Promise.resolve({ success: true }),
    updateLayout: () => Promise.resolve({ success: true }),
    syncInteractiveRects: () => {},
    toggleSkillPurchased: () => {},
    toggleCurrentStepOnly: () => {},
    move: () => {},
    moveDivider: () => {},
    onState: () => () => {},
    onDividerRatio: () => () => {},
    onSkillPurchasedToggled: () => () => {},
    onCurrentStepOnlyToggled: () => () => {}
  },
  atlasTree: {
    getVariantMarketPrices: () => {
      try {
        const raw = typeof localStorage !== 'undefined'
          ? localStorage.getItem('poe_atlas_variant_market_preview_v1')
          : null
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object' && parsed.nodes && typeof parsed.nodes === 'object') {
            return Promise.resolve(parsed)
          }
        }
      } catch {
        // ignore preview parse errors
      }
      return Promise.resolve({
        ready: false,
        serverId: 'cn',
        league: '',
        provider: '',
        updatedAt: '',
        fetchedAt: 0,
        fromCache: false,
        refreshing: false,
        pricedNodeCount: 0,
        nodes: {}
      })
    },
    onVariantMarketUpdated: () => () => {}
  },
  challenges: {
    sync: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      message: '仅 Electron 桌面版支持自动同步官网挑战进度，当前可手动勾选跟跑'
    }),
    getMarketL1: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      message: '仅 Electron 桌面版支持读取本地市集行情'
    }),
    queryMarket: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      message: '仅 Electron 桌面版支持挑战实时市集查价'
    }),
    cancelMarketQuery: () => Promise.resolve({ ok: true, cancelledCount: 0 }),
    openTradeUrl: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      message: '仅 Electron 桌面版支持打开外部市集链接'
    }),
    teleportToHideout: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      message: '仅 Electron 桌面版支持直接前往卖家藏身处'
    }),
    scanAtlasPassives: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      message: '仅 Electron 桌面版支持读取本地 Client.txt 中的 /atlaspassives 记录'
    }),
    refreshAtlasPassives: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      fallbackCopy: true,
      message: '仅 Electron 桌面版支持自动向游戏发送 /atlaspassives'
    }),
    getAtlasPassivesCache: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      data: null
    }),
    loadState: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED',
      exists: false,
      state: null
    }),
    saveState: () => Promise.resolve({
      ok: false,
      code: 'ELECTRON_REQUIRED'
    }),
    onMarketProgress: () => () => {},
    onAtlasPassivesUpdated: () => () => {},
    onAtlasPassivesAwarded: () => () => {}
  },
  atlasTreeOverlay: {
    open: () => Promise.resolve({ success: true, open: true, opacity: 92, clickThrough: false }),
    close: () => Promise.resolve({ success: true, open: false, opacity: 92, clickThrough: false }),
    update: () => Promise.resolve({ success: true }),
    getState: () => Promise.resolve({ open: false, opacity: 92, clickThrough: false, snapshot: null }),
    setOpacity: (opacity) => Promise.resolve({ success: true, opacity: Number(opacity) || 92 }),
    setClickThrough: (enabled) => Promise.resolve({ success: true, clickThrough: Boolean(enabled) }),
    move: () => {},
    onState: () => () => {},
    onStatus: () => () => {}
  },
  crafting: {
    getStatus: () => Promise.resolve({ source: 'builtin', manifest: null }),
    listCategories: () => Promise.resolve([]),
    searchBases: () => Promise.resolve({ items: [], total: 0 }),
    searchModifiers: () => Promise.resolve({ items: [], total: 0 }),
    searchModifierCatalog: () => Promise.resolve({ groups: [], sourceCoverage: {}, totalFamilies: 0 }),
    searchAffixSuggestions: () => Promise.resolve({ items: [], total: 0 }),
    searchAffixAliases: () => Promise.resolve({ items: [] }),
    searchEldritchImplicitSuggestions: () => Promise.resolve({ items: [], total: 0 }),
    resolveCrossServerConditions: (input = {}) => Promise.resolve({ affixConditions: input.affixConditions || [], eldritchTargets: input.eldritchTargets || [] }),
    createManualSession: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    applyManualCurrency: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualEssences: () => Promise.resolve({ items: [], unresolvedCount: 0 }),
    applyManualEssence: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualBenchCrafts: () => Promise.resolve({ items: [], unresolvedCount: 0 }),
    applyManualBenchCraft: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualFossils: () => Promise.resolve({ items: [], resonators: [], supportedCount: 0 }),
    applyManualFossils: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualHarvestCrafts: () => Promise.resolve({ items: [], categories: [], total: 0, executableCount: 0 }),
    applyManualHarvestCraft: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualEldritchCrafts: () => Promise.resolve({ items: [], total: 0, executableCount: 0, dominance: { source: null, affixType: null, label: '无支配' } }),
    applyManualEldritchCraft: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualInfluenceCrafts: () => Promise.resolve({ items: [], total: 0, executableCount: 0, donor: null, influenceLabels: {} }),
    listAwakenerDonorCandidates: () => Promise.resolve({ bases: [], influences: [], candidates: [] }),
    configureAwakenerDonor: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    clearAwakenerDonor: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    applyManualInfluenceCraft: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualVeiledCrafts: () => Promise.resolve({ items: [], total: 0, executableCount: 0, pending: null, options: [], canUnveil: false, unveilUnavailableReason: '' }),
    applyManualVeiledCraft: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    selectManualVeiledOption: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listManualBeastcrafts: () => Promise.resolve({ items: [], total: 0, executableCount: 0, beastLevel: 83, pendingSplitResults: [], imprint: null, foreseeing: false }),
    applyManualBeastcraft: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    selectManualSplitResult: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    previewManualCurrency: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    undoManualAction: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    redoManualAction: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    resetManualSession: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    createManualSessionV2: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    importClipboardSession: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    exportManualSessionText: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    disposeManualSession: () => Promise.resolve({ disposed: false, sessionId: '' }),
    getManualTabCatalog: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    applyManualAction: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    previewManualAction: () => Promise.resolve({ ok: false, preview: null, reason: '仅 Electron 客户端支持模拟功能' }),
    applyManualEdit: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    undoManualActionV2: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    redoManualActionV2: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    resetManualSessionV2: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    saveManualSnapshot: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    restoreManualSnapshot: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    deleteManualSnapshot: () => Promise.reject(new Error('仅 Electron 客户端支持模拟功能')),
    listAwakenerDonorCandidatesV2: () => Promise.resolve({ bases: [], influences: [], candidates: [] }),
    updateData: () => Promise.reject(new Error('仅 Electron 客户端支持数据更新')),
    cancelUpdate: () => Promise.resolve({ success: true }),
    getPrices: () => Promise.resolve({ records: [], overrides: {}, health: 'unavailable' }),
    refreshPrices: () => Promise.reject(new Error('仅 Electron 客户端支持价格更新')),
    setPriceOverride: () => Promise.resolve({ success: true }),
    removePriceOverride: () => Promise.resolve({ success: true }),
    parseOptimizerTarget: () => Promise.reject(new Error('仅 Electron 客户端支持装备目标解析')),
    quoteOptimizerMarket: () => Promise.resolve({
      ok: false,
      quoteStatus: 'error',
      statusMode: 'instant',
      exactBase: true,
      league: '',
      matchedTotal: 0,
      referenceChaos: null,
      referenceDivine: null,
      dcRate: null,
      sampleCount: 0,
      listings: [],
      tradeUrl: '',
      message: '仅 Electron 客户端支持官方市集一口价查询'
    }),
    startPlan: () => Promise.reject(new Error('仅 Electron 客户端支持做装计算')),
    cancelPlan: () => Promise.resolve({ success: true }),
    onUpdateProgress: () => () => {},
    onPlanEvent: () => () => {}
  }
}

export const electronApi = isElectron ? {
  marketLocalization: {
    status: () => window.electronAPI.marketLocalization.status(),
    enable: () => window.electronAPI.marketLocalization.enable(),
    disable: () => window.electronAPI.marketLocalization.disable(),
    onState: callback => window.electronAPI.marketLocalization.onState(callback)
  },
  localization: {
    status: () => window.electronAPI.localization.status(),
    selectClient: input => window.electronAPI.localization.selectClient(craftingIpcPayload(input)),
    catalog: input => window.electronAPI.localization.catalog(craftingIpcPayload(input)),
    scan: input => window.electronAPI.localization.scan(craftingIpcPayload(input)),
    check: () => window.electronAPI.localization.check(),
    download: () => window.electronAPI.localization.download(),
    apply: input => window.electronAPI.localization.apply(craftingIpcPayload(input)),
    restore: input => window.electronAPI.localization.restore(craftingIpcPayload(input)),
    resetToEnglish: input => window.electronAPI.localization.resetToEnglish(craftingIpcPayload(input)),
    openGameDirectory: input => window.electronAPI.localization.openGameDirectory(craftingIpcPayload(input)),
    openSteamValidate: () => window.electronAPI.localization.openSteamValidate(),
    pickDirectory: input => window.electronAPI.localization.pickDirectory(input ? craftingIpcPayload(input) : undefined),
    onState: callback => window.electronAPI.localization.onState(callback)
  },
  pobLauncher: {
    getState: () => window.electronAPI.getPobLauncherState(),
    setDirectory: directory => window.electronAPI.setPobLauncherDirectory(directory),
    pickDirectory: () => window.electronAPI.pickPobLauncherDirectory(),
    install: options => window.electronAPI.installPobLauncher(options === undefined ? undefined : craftingIpcPayload(options)),
    update: () => window.electronAPI.updatePobLauncher(),
    start: target => window.electronAPI.startPobLauncher(target === undefined ? undefined : craftingIpcPayload(target)),
    stop: operationId => window.electronAPI.stopPobLauncher(operationId),
    onState: callback => window.electronAPI.onPobLauncherState(callback)
  },
  loadingFeedback: {
    begin: (operationId) => window.electronAPI.beginLoadingFeedback?.(String(operationId || '')),
    finish: (token) => window.electronAPI.finishLoadingFeedback?.(String(token || '')),
    getState: () => window.electronAPI.getLoadingFeedbackState?.(),
    onState: (callback) => window.electronAPI.onLoadingFeedbackState?.(callback) || (() => {})
  },
  emergencyStopAll: () => window.electronAPI.emergencyStopAll?.(),
  onEmergencyStopResult: (callback) => window.electronAPI.onEmergencyStopResult?.(callback) || (() => {}),
  batchCrafting: {
    scanInventory: (config) => window.electronAPI.scanBatchCraftingInventory?.(craftingIpcPayload(config)),
    stopScan: () => window.electronAPI.stopBatchCraftingInventoryScan?.(),
    returnToScan: () => window.electronAPI.returnToBatchCraftingScan?.(),
    getRecovery: () => window.electronAPI.getBatchCraftingRecovery?.(),
    clearRecovery: () => window.electronAPI.clearBatchCraftingRecovery?.(),
    onScanProgress: (callback) => window.electronAPI.onBatchCraftingScanProgress?.(callback) || (() => {}),
    onScanRequested: (callback) => window.electronAPI.onBatchCraftingScanRequested?.(callback) || (() => {})
  },
  configTransfer: {
    open: () => window.electronAPI.openConfigTransfer?.(),
    save: (payload) => window.electronAPI.saveConfigTransfer?.(craftingIpcPayload(payload))
  },
  configurationGuide: {
    openFromOverlay: (request) => window.electronAPI.openConfigurationGuideFromOverlay?.(craftingIpcPayload(request)),
    returnToOverlay: () => window.electronAPI.returnToConfigurationGuideOverlay?.(),
    onRequested: (callback) => window.electronAPI.onConfigurationGuideRequested?.(callback) || (() => {})
  },
  system: {
    detectGameDpi: (options) => window.electronAPI.detectGameDpi?.(options ? craftingIpcPayload(options) : undefined),
    onGameServerMismatchChanged: (callback) => window.electronAPI.onGameServerMismatchChanged?.(callback) || (() => {}),
    onElevationBlocked: (callback) => window.electronAPI.onElevationBlocked?.(callback) || (() => {}),
    updateGameWindowTitles: (titles) => window.electronAPI.updateGameWindowTitles?.(craftingIpcPayload(titles)),
    updateGameWindowProcessNames: (processNames) => window.electronAPI.updateGameWindowProcessNames?.(craftingIpcPayload(processNames)),
    getStartupHealth: () => window.electronAPI.getStartupHealth?.(),
    getAffixPatchStatus: () => window.electronAPI.getAffixPatchStatus?.(),
    recheckAffixPatch: () => window.electronAPI.recheckAffixPatch?.(),
    dismissAffixPatch: () => window.electronAPI.dismissAffixPatch?.(),
    onAffixPatchChanged: (callback) => window.electronAPI.onAffixPatchChanged?.(callback) || (() => {}),
    getDiagnostics: (payload) => window.electronAPI.getDiagnostics?.(craftingIpcPayload(payload)),
    previewDiagnostics: (payload) => window.electronAPI.previewDiagnostics?.(craftingIpcPayload(payload)),
    exportDiagnostics: (payload) => window.electronAPI.exportDiagnostics?.(craftingIpcPayload(payload)),
    recordDiagnosticEvent: (event) => window.electronAPI.recordDiagnosticEvent?.(craftingIpcPayload(event)),
    recordFeatureUsage: (payload) => window.electronAPI.recordFeatureUsage?.(craftingIpcPayload(payload)),
    recordOnboardingMilestone: (payload) => window.electronAPI.recordOnboardingMilestone?.(craftingIpcPayload(payload)),
    reportRuntimeError: (payload) => window.electronAPI.reportRuntimeError?.(craftingIpcPayload(payload)),
    startDiagnosticCapture: (input) => window.electronAPI.startDiagnosticCapture?.(craftingIpcPayload(input)),
    getDiagnosticCaptureStatus: () => window.electronAPI.getDiagnosticCaptureStatus?.(),
    finishDiagnosticCapture: (input) => window.electronAPI.finishDiagnosticCapture?.(craftingIpcPayload(input)),
    cancelDiagnosticCapture: (input) => window.electronAPI.cancelDiagnosticCapture?.(craftingIpcPayload(input)),
  },
  feedback: {
    pickAttachments: () => window.electronAPI.pickFeedbackAttachments?.(),
    addClipboardImage: (input) => window.electronAPI.addFeedbackClipboardImage?.(craftingIpcPayload(input)),
    registerDroppedFiles: (filePaths) => window.electronAPI.registerFeedbackDroppedFiles?.(craftingIpcPayload(filePaths)),
    addTextAttachment: (input) => window.electronAPI.addFeedbackTextAttachment?.(craftingIpcPayload(input)),
    previewAttachment: (input) => window.electronAPI.previewFeedbackAttachment?.(craftingIpcPayload(input)),
    submit: (input) => window.electronAPI.submitFeedback?.(craftingIpcPayload(input)),
    list: () => window.electronAPI.listFeedbackConversations?.(),
    conversation: (feedbackId) => window.electronAPI.getFeedbackConversation?.(String(feedbackId || '')),
    pickReplyAttachments: () => window.electronAPI.pickFeedbackReplyAttachments?.(),
    reply: (input) => window.electronAPI.replyFeedback?.(craftingIpcPayload(input)),
    onProgress: (callback) => window.electronAPI.onFeedbackProgress?.(callback) || (() => {}),
    onReplyProgress: (callback) => window.electronAPI.onFeedbackReplyProgress?.(callback) || (() => {}),
    onRealtimeEvent: (callback) => window.electronAPI.onFeedbackRealtimeEvent?.(callback) || (() => {})
  },
  analysisRules: {
    getStatus: () => window.electronAPI.analysisRules?.getStatus?.(),
    checkUpdate: () => window.electronAPI.analysisRules?.checkUpdate?.(),
    resetBuiltin: (options) => window.electronAPI.analysisRules?.resetBuiltin?.(options),
    onStatusChanged: (callback) => window.electronAPI.analysisRules?.onStatusChanged?.(callback) || (() => {})
  },
  update: {
    getState: () => window.electronAPI.getApplicationUpdateState?.(),
    configure: (input) => window.electronAPI.configureApplicationUpdate?.(craftingIpcPayload(input)),
    check: (options) => window.electronAPI.checkApplicationUpdate?.(options ? craftingIpcPayload(options) : undefined),
    download: () => window.electronAPI.downloadApplicationUpdate?.(),
    restartAndInstall: () => window.electronAPI.restartAndInstallApplicationUpdate?.(),
    acknowledgeInstalled: () => window.electronAPI.acknowledgeInstalledApplicationUpdate?.(),
    onStateChanged: (callback) => window.electronAPI.onApplicationUpdateStateChanged?.(callback) || (() => {})
  },
  script: {
    generateAndExecute: (config) => window.electronAPI.generateAndExecuteScript(config),
    stop: () => window.electronAPI.stopScript(),
    getStatus: () => window.electronAPI.getScriptStatus(),
    onStatusChanged: (callback) => window.electronAPI.onScriptStatusChanged?.(callback) || (() => {}),
    detectPythonPath: () => window.electronAPI.detectPythonPath(),
  },

  file: {
    getPaths: () => window.electronAPI.getFilePaths(),
    watcher: {
      start: (config) => window.electronAPI.startFileWatcher(config),
      stop: () => window.electronAPI.stopFileWatcher(),
    }
  },

  clipboard: {
    writeText: (text) => writeTextToClipboard(text, {
      electronWrite: window.electronAPI.writeClipboardText
    }),
  },

  shortcut: {
    initFromSettings: (shortcuts, options) => window.electronAPI.initShortcutsFromSettings(shortcuts, options),
    register: (accelerator, callback) => window.electronAPI.registerGlobalShortcut(accelerator, callback),
    unregister: (accelerator) => window.electronAPI.unregisterGlobalShortcut(accelerator),
    beginCapture: () => window.electronAPI.beginShortcutCapture?.(),
    endCapture: () => window.electronAPI.endShortcutCapture?.(),
    setScopeEnabled: (enabled) => window.electronAPI.setShortcutScopeEnabled?.(Boolean(enabled)),
    getScopeState: () => window.electronAPI.getShortcutScopeState?.(),
    probeAvailability: (accelerator) => window.electronAPI.probeShortcutAvailability?.(accelerator) ?? Promise.resolve({ available: true, reason: '', accelerator: String(accelerator || '') }),
    onTriggered: (callback) => window.electronAPI.onShortcutTriggered?.(callback) || (() => {}),
    onInit: (callback) => window.electronAPI.onInitShortcuts?.(callback) || (() => {}),
    onScopeChanged: (callback) => window.electronAPI.onShortcutScopeChanged?.(callback) || (() => {}),
    showGameFeedback: (payload) => window.electronAPI.showShortcutGameFeedback?.(craftingIpcPayload(payload)) ?? Promise.resolve({ shown: false }),
  },

  window: {
    minimize: () => window.electronAPI.minimizeWindow(),
    maximize: () => window.electronAPI.maximizeWindow(),
    close: () => window.electronAPI.closeWindow(),
    setCloseBehavior: (input) => window.electronAPI.updateWindowCloseBehavior?.(craftingIpcPayload(input)),
    resolveCloseChoice: (input) => window.electronAPI.resolveWindowCloseChoice?.(craftingIpcPayload(input)),
    cancelCloseChoice: () => window.electronAPI.cancelWindowCloseChoice?.(),
    onCloseChoiceRequested: (callback) => window.electronAPI.onWindowCloseChoiceRequested?.(callback) || (() => {}),
    closeOverlay: () => window.electronAPI.closeOverlayWindow(),
    armOverlayOutsideClickClose: () => window.electronAPI.armOverlayOutsideClickClose?.(),
    disarmOverlayOutsideClickClose: () => window.electronAPI.disarmOverlayOutsideClickClose?.(),
    openOverlayMainRoute: (target) => window.electronAPI.openOverlayMainRoute?.(
      typeof target === 'string' ? target : craftingIpcPayload(target)
    ) || Promise.resolve({ success: false, error: { code: 'ELECTRON_REQUIRED', message: '仅 Electron 客户端支持切换主窗口' } }),
    onNavigateMain: (callback) => window.electronAPI.onWindowNavigateMain?.(callback) || (() => {}),
    toggleAlwaysOnTop: () => window.electronAPI.toggleAlwaysOnTop(),
    isAlwaysOnTop: () => window.electronAPI.isAlwaysOnTop(),
    getState: () => window.electronAPI.getWindowState?.() || Promise.resolve({ isMaximized: false, isFullScreen: false }),
    syncTheme: (payload) => window.electronAPI.syncWindowTheme?.(craftingIpcPayload(payload)) || Promise.resolve({ success: false }),
    onMaximized: (callback) => window.electronAPI.onWindowMaximized?.(callback) || (() => {}),
    onStateChanged: (callback) => window.electronAPI.onWindowStateChanged?.(callback) || (() => {}),
    move: (x, y) => window.electronAPI.moveWindow(x, y),
    openDebugOverlay: () => window.electronAPI.openDebugOverlay?.(),
    closeDebugOverlay: () => window.electronAPI.closeDebugOverlay?.(),
    updateDebugOverlay: (data) => window.electronAPI.updateDebugOverlay?.(data),
    setDevToolsVisible: (visible) => window.electronAPI.setDevToolsVisible?.(visible),
    getDevToolsVisible: () => window.electronAPI.getDevToolsVisible?.(),
    onDevToolsVisibilityChanged: (callback) => window.electronAPI.onDevToolsVisibilityChanged?.(callback) || (() => {}),
    pickScreenCoordinate: (options) => window.electronAPI.pickScreenCoordinate?.(
      options ? craftingIpcPayload(options) : undefined
    ),
    pickScreenRegion: (options) => window.electronAPI.pickScreenRegion?.(craftingIpcPayload(options)),
    previewCalibration: (options) => window.electronAPI.previewCalibration?.(craftingIpcPayload(options)),
    closeCalibrationPreview: () => window.electronAPI.closeCalibrationPreview?.(),
    captureRegionPreview: (options) => typeof window.electronAPI.captureRegionPreview === 'function'
      ? window.electronAPI.captureRegionPreview(craftingIpcPayload(options))
      : Promise.resolve({ success: false, error: '当前预览窗口运行旧版主进程，请重启助手后使用画面网格预览' }),
    getGameClientBounds: (options) => window.electronAPI.getGameClientBounds?.(
      options ? craftingIpcPayload(options) : undefined
    ),
    moveOverlay: (drag) => window.electronAPI.moveCraftingOverlay?.(craftingIpcPayload(drag)),
    syncOverlayInteractiveState: (state) => window.electronAPI.syncCraftingOverlayInteractiveState?.(state)
  },
  setIgnoreMouseEvents: (ignore, options) => window.electronAPI.setIgnoreMouseEvents(ignore, options),

  events: {
    onPythonOutput: (callback) => window.electronAPI.onPythonScriptOutput?.(callback) || (() => {}),
    onUpdateOverlay: (callback) => window.electronAPI.onUpdateOverlay?.(callback) || (() => {}),
    onUpdateOverlaySettings: (callback) => window.electronAPI.onUpdateOverlaySettings?.(callback) || (() => {}),
    onScriptStopped: (callback) => window.electronAPI.onScriptStopped?.(callback) || (() => {}),
    onBagDetectionMatch: (callback) => window.electronAPI.onBagDetectionMatch?.(callback) || (() => {}),
    onBagStashProgress: (callback) => window.electronAPI.onBagStashProgress?.(callback) || (() => {}),
    onBagStashCompleted: (callback) => window.electronAPI.onBagStashCompleted?.(callback) || (() => {}),
    onBagStashStopped: (callback) => window.electronAPI.onBagStashStopped?.(callback) || (() => {}),
    onBagDetectionStopped: (callback) => window.electronAPI.onBagDetectionStopped?.(callback) || (() => {}),
    onUpdateDebugOverlay: (callback) => window.electronAPI.onUpdateDebugOverlay?.(callback) || (() => {}),
  },

  overlay: {
    onRecognitionFeedbackUpdated: (callback) => window.electronAPI.onRecognitionFeedbackUpdated?.(callback) || (() => {}),
    updateSettings: (settings) => window.electronAPI.updateOverlaySettings(settings),
    selectBackground: () => window.electronAPI.selectOverlayBackground(),
    importBackground: (sourcePath) => window.electronAPI.importOverlayBackground(sourcePath),
    getPathForFile: (file) => window.electronAPI.getPathForFile(file),
  },

  overlayFontScale: {
    get: () => window.electronAPI?.getOverlayFontScale?.(),
    update: (payload) => window.electronAPI?.updateOverlayFontScale?.(craftingIpcPayload(payload)),
    onChanged: (callback) => window.electronAPI?.onOverlayFontScaleChanged?.(callback) || (() => {})
  },

  bag: {
    startDetection: (config) => window.electronAPI.startBagDetection?.(craftingIpcPayload(config)),
    stopDetection: () => window.electronAPI.stopBagDetection?.(),
    startStash: input => window.electronAPI.startBagStash?.(input),
    stopStash: () => window.electronAPI.stopBagStash?.(),
    updateOperationDelay: (operationDelayMs) => window.electronAPI.updateBagOperationDelay?.(operationDelayMs),
    updateEmptySlotThreshold: (emptySlotThreshold) => window.electronAPI.updateBagEmptySlotThreshold?.(emptySlotThreshold),
    updateRuntimeConfig: (config) => window.electronAPI.updateBagRuntimeConfig?.(craftingIpcPayload(config)),
    getSpeedProfile: () => window.electronAPI.getBagSpeedProfile?.(),
    resetSpeedProfile: () => window.electronAPI.resetBagSpeedProfile?.(),
    captureTemplate: (type) => window.electronAPI.captureBagTemplate?.(type),
    titleCapture: request => typeof window.electronAPI.titleCapture === 'function'
      ? window.electronAPI.titleCapture(craftingIpcPayload(request))
      : Promise.resolve({ success: false, error: '当前预览窗口运行旧版主进程，请重启助手后使用标题预览，或改用“手动框选”' }),
    getOverlayState: () => window.electronAPI.getBagStashOverlayState?.(),
    onOverlayState: (callback) => window.electronAPI.onBagStashOverlayState?.(callback) || (() => {}),
    onOverlayHover: (callback) => window.electronAPI.onBagStashOverlayHover?.(callback) || (() => {}),
    moveOverlay: (drag) => window.electronAPI.moveBagStashOverlay?.(craftingIpcPayload(drag)),
    resizeOverlay: (size) => window.electronAPI.resizeBagStashOverlay?.(craftingIpcPayload(size)),
    syncOverlayInteractiveRects: (rects) => window.electronAPI.syncBagStashOverlayInteractiveRects?.(craftingIpcPayload(rects)),
    updateInterfaceConfig: (config) => window.electronAPI.updateBagInterfaceConfig?.(craftingIpcPayload(config)),
  },
  automationTiming: {
    update: (timing) => window.electronAPI.updateAutomationTiming?.(craftingIpcPayload(timing)),
    getSpeedProfile: () => window.electronAPI.getAutomationSpeedProfile?.(),
    resetSpeedProfile: () => window.electronAPI.resetAutomationSpeedProfile?.(),
    onSpeedProfileUpdated: (callback) => window.electronAPI.onAutomationSpeedProfileUpdated?.(callback) || (() => {})
  },
  pobExport: {
    listCharacters: (input) => window.electronAPI.listPobExportCharacters(craftingIpcPayload(input)),
    exportBuild: (input) => window.electronAPI.exportPobBuild(craftingIpcPayload(input))
  },
  pobAdvisor: {
    getStatus: (input) => window.electronAPI.getPobAdvisorStatus?.(craftingIpcPayload(input || {})),
    refreshOnlineStatus: () => window.electronAPI.refreshPobAdvisorOnlineStatus?.(),
    setComputeMode: (input) => window.electronAPI.setPobAdvisorComputeMode?.(craftingIpcPayload(input || {})),
    clearSession: () => window.electronAPI.clearPobAdvisorSession?.(),
    getActiveTask: () => window.electronAPI.getPobAdvisorActiveTask?.(),
    cancelTask: () => window.electronAPI.cancelPobAdvisorTask?.(),
    analyze: (input) => window.electronAPI.analyzePobAdvisor?.(craftingIpcPayload(input)),
    recalculate: (input) => window.electronAPI.recalculatePobAdvisor?.(craftingIpcPayload(input)),
    parseMercenary: (input) => window.electronAPI.parsePobAdvisorMercenary?.(craftingIpcPayload(input)),
    cancelAnalyze: () => window.electronAPI.cancelPobAdvisorAnalysis?.(),
    scanTradeSlot: (input) => window.electronAPI.scanPobAdvisorTradeSlot?.(craftingIpcPayload(input)),
    scanTradeTop: (input) => window.electronAPI.scanPobAdvisorTradeTop?.(craftingIpcPayload(input)),
    scanWatchersEye: (input) => window.electronAPI.scanPobAdvisorWatchersEye?.(craftingIpcPayload(input)),
    openWatchersEyeTrade: (input) => window.electronAPI.openPobAdvisorWatchersEyeTrade?.(craftingIpcPayload(input)),
    openReferenceTrade: (input) => window.electronAPI.openPobAdvisorReferenceTrade?.(craftingIpcPayload(input)),
    cancelTradeScan: () => window.electronAPI.cancelPobAdvisorTradeScan?.(),
    simulateBundle: (input) => window.electronAPI.simulatePobAdvisorBundle?.(craftingIpcPayload(input)),
    getAiConfig: () => window.electronAPI.getPobAdvisorAiConfig?.(),
    saveAiConfig: (input) => window.electronAPI.savePobAdvisorAiConfig?.(craftingIpcPayload(input)),
    askAi: (input) => window.electronAPI.askPobAdvisorAi?.(craftingIpcPayload(input)),
    openTradeUrl: (url) => window.electronAPI.openPobAdvisorTradeUrl?.(String(url || '')),
    travelToHideout: (input) => window.electronAPI.travelPobAdvisorToHideout?.(craftingIpcPayload(input)),
    onProgress: (callback) => window.electronAPI.onPobAdvisorProgress?.(callback) || (() => {}),
    onStageResult: (callback) => window.electronAPI.onPobAdvisorStageResult?.(callback) || (() => {}),
    onTaskFinished: (callback) => window.electronAPI.onPobAdvisorTaskFinished?.(callback) || (() => {})
  },
  poeCnAccount: {
    getStatus: () => window.electronAPI.getPoeCnAccountStatus?.(),
    restore: () => window.electronAPI.restorePoeCnAccount?.(),
    openWebLogin: () => window.electronAPI.openPoeCnAccountWebLogin?.(),
    completeWebLogin: () => window.electronAPI.completePoeCnAccountWebLogin?.(),
    setSessionToken: (token) => window.electronAPI.setPoeCnAccountSessionToken?.(String(token || '')),
    logout: () => window.electronAPI.logoutPoeCnAccount?.(),
    listLeagues: () => window.electronAPI.listPoeCnAccountLeagues?.(),
    setLeague: (league) => window.electronAPI.setPoeCnAccountLeague?.(String(league || '')),
    onStatusChanged: (callback) => window.electronAPI.onPoeCnAccountStatusChanged?.(callback) || (() => {})
  },
  chaosRecipe: {
    listTabs: (league) => window.electronAPI.listChaosRecipeTabs?.(String(league || '')),
    refresh: (request) => window.electronAPI.refreshChaosRecipe?.(craftingIpcPayload(request)),
    getSnapshot: () => window.electronAPI.getChaosRecipeSnapshot?.(),
    pickGridRegion: () => window.electronAPI.pickChaosRecipeGridRegion?.(),
    openOverlay: (request, calibration) => window.electronAPI.openChaosRecipeOverlay?.(
      craftingIpcPayload(request),
      craftingIpcPayload(calibration)
    ),
    closeOverlay: () => window.electronAPI.closeChaosRecipeOverlay?.(),
    getOverlayState: () => window.electronAPI.getChaosRecipeOverlayState?.(),
    startAutomation: (request) => window.electronAPI.startChaosRecipeAutomation?.(craftingIpcPayload(request)),
    pauseAutomation: () => window.electronAPI.pauseChaosRecipeAutomation?.(),
    resumeAutomation: () => window.electronAPI.resumeChaosRecipeAutomation?.(),
    stopAutomation: () => window.electronAPI.stopChaosRecipeAutomation?.(),
    getAutomationStatus: () => window.electronAPI.getChaosRecipeAutomationStatus?.(),
    updateRuntime: (runtime) => window.electronAPI.updateChaosRecipeRuntime?.(craftingIpcPayload(runtime)),
    getControlState: () => window.electronAPI.getChaosRecipeControlState?.(),
    controlRefresh: () => window.electronAPI.refreshChaosRecipeFromControl?.(),
    selectControlRecipe: (recipeId) => window.electronAPI.selectChaosRecipeFromControl?.(String(recipeId || '')),
    controlPreview: () => window.electronAPI.previewChaosRecipeFromControl?.(),
    controlAction: () => window.electronAPI.runChaosRecipeControlAction?.(),
    moveControl: (drag) => window.electronAPI.moveChaosRecipeControl?.(craftingIpcPayload(drag)),
    resizeControl: (size) => window.electronAPI.resizeChaosRecipeControl?.(craftingIpcPayload(size)),
    syncControlInteractiveRects: (rects) => window.electronAPI.syncChaosRecipeControlInteractiveRects?.(craftingIpcPayload(rects)),
    getDetectionState: () => window.electronAPI.getInterfaceDetectionState?.(),
    updateDetectionConfig: (runtime) => window.electronAPI.updateInterfaceDetectionConfig?.(craftingIpcPayload(runtime)),
    onAutomationEvent: (callback) => window.electronAPI.onChaosRecipeAutomationEvent?.(callback) || (() => {}),
    onOverlayState: (callback) => window.electronAPI.onChaosRecipeOverlayState?.(callback) || (() => {}),
    onControlState: (callback) => window.electronAPI.onChaosRecipeControlState?.(callback) || (() => {}),
    onControlHover: (callback) => window.electronAPI.onChaosRecipeControlHover?.(callback) || (() => {}),
    onControlOffset: (callback) => window.electronAPI.onChaosRecipeControlOffset?.(callback) || (() => {}),
    onSnapshotUpdated: (callback) => window.electronAPI.onChaosRecipeSnapshotUpdated?.(callback) || (() => {}),
    onControlRecipeSelected: (callback) => window.electronAPI.onChaosRecipeControlRecipeSelected?.(callback) || (() => {})
  },
  stashPickup: {
    updateRuntime: (runtime) => window.electronAPI.updateStashPickupRuntime?.(craftingIpcPayload(runtime)),
    preview: () => window.electronAPI.previewStashPickup?.(),
    start: () => window.electronAPI.startStashPickup?.(),
    stop: () => window.electronAPI.stopStashPickup?.(),
    getStatus: () => window.electronAPI.getStashPickupStatus?.(),
    pickGridRegion: () => window.electronAPI.pickStashPickupGridRegion?.(),
    onEvent: (callback) => window.electronAPI.onStashPickupEvent?.(callback) || (() => {})
  },
  faustus: {
    getStatus: () => window.electronAPI.getFaustusStatus?.(),
    pickGridRegion: () => window.electronAPI.pickFaustusGridRegion?.(),
    start: (request) => window.electronAPI.startFaustusRepricing?.(craftingIpcPayload(request)),
    stop: (reason) => window.electronAPI.stopFaustusRepricing?.(String(reason || 'user')),
    fetchDcRate: (request) => window.electronAPI.fetchFaustusDcRate?.(craftingIpcPayload(request || {})),
    updateRuntime: (runtime) => window.electronAPI.updateFaustusRuntime?.(craftingIpcPayload(runtime)),
    resetOverlayPosition: () => window.electronAPI.resetFaustusOverlayPosition?.(),
    startFromOverlay: () => window.electronAPI.startFaustusOverlay?.(),
    stopFromOverlay: () => window.electronAPI.stopFaustusOverlay?.(),
    startBatchListScanFromOverlay: () => window.electronAPI.startFaustusBatchListScanOverlay?.(),
    getBatchListingStatus: () => window.electronAPI.getFaustusBatchListingStatus?.(),
    scanBatchListing: (request) => window.electronAPI.scanFaustusBatchListing?.(craftingIpcPayload(request || {})),
    stopBatchListingScan: (reason) => window.electronAPI.stopFaustusBatchListingScan?.(String(reason || 'user')),
    priceCheckBatchItem: (request) => window.electronAPI.priceCheckFaustusBatchItem?.(craftingIpcPayload(request || {})),
    startBatchListing: (request) => window.electronAPI.startFaustusBatchListing?.(craftingIpcPayload(request || {})),
    stopBatchListing: (reason) => window.electronAPI.stopFaustusBatchListing?.(String(reason || 'user')),
    getOverlayState: () => window.electronAPI.getFaustusOverlayState?.(),
    onOverlayState: (callback) => window.electronAPI.onFaustusOverlayState?.(callback) || (() => {}),
    onOverlayHover: (callback) => window.electronAPI.onFaustusOverlayHover?.(callback) || (() => {}),
    moveOverlay: (drag) => window.electronAPI.moveFaustusOverlay?.(drag),
    resizeOverlay: (size) => window.electronAPI.resizeFaustusOverlay?.(size),
    syncOverlayInteractiveRects: (rects) => window.electronAPI.syncFaustusOverlayInteractiveRects?.(rects),
    onEvent: (callback) => window.electronAPI.onFaustusEvent?.(callback) || (() => {})
  },
  junfeng: {
    updateRuntime: (runtime) => window.electronAPI.updateJunfengRuntime?.(craftingIpcPayload(runtime)),
    preview: () => window.electronAPI.previewJunfeng?.(),
    start: () => window.electronAPI.startJunfeng?.(),
    stop: () => window.electronAPI.stopJunfeng?.(),
    getStatus: () => window.electronAPI.getJunfengStatus?.(),
    pickGridRegion: () => window.electronAPI.pickJunfengGridRegion?.(),
    onEvent: (callback) => window.electronAPI.onJunfengEvent?.(callback) || (() => {})
  },
  bestiary: {
    updateRuntime: (runtime) => window.electronAPI.updateBestiaryRuntime?.(craftingIpcPayload(runtime)),
    start: (options) => window.electronAPI.startBestiary?.(options ? craftingIpcPayload(options) : undefined),
    stop: () => window.electronAPI.stopBestiary?.(),
    getStatus: () => window.electronAPI.getBestiaryStatus?.(),
    resetOverlayPosition: () => window.electronAPI.resetBestiaryOverlayPosition?.(),
    getOverlayState: () => window.electronAPI.getBestiaryOverlayState?.(),
    onEvent: (callback) => window.electronAPI.onBestiaryEvent?.(callback) || (() => {}),
    onOverlayState: (callback) => window.electronAPI.onBestiaryOverlayState?.(callback) || (() => {}),
    onOverlayHover: (callback) => window.electronAPI.onBestiaryOverlayHover?.(callback) || (() => {}),
    moveOverlay: (drag) => window.electronAPI.moveBestiaryOverlay?.(drag),
    resizeOverlay: (size) => window.electronAPI.resizeBestiaryOverlay?.(size),
    syncOverlayInteractiveRects: (rects) => window.electronAPI.syncBestiaryOverlayInteractiveRects?.(rects)
  },
  stashTabs: {
    pickRootRegion: () => window.electronAPI.pickStashTabRootRegion?.(),
    preview: (config) => window.electronAPI.previewStashTabs?.(craftingIpcPayload(config))
  },
  priceCheck: {
    getStatus: () => window.electronAPI.getPriceCheckStatus?.(),
    updateRuntime: (runtime) => window.electronAPI.updatePriceCheckRuntime?.(craftingIpcPayload(runtime)),
    updateSettings: (patch) => window.electronAPI.updatePriceCheckSettings?.(craftingIpcPayload(patch)),
    sampleDcRate: (request) => window.electronAPI.samplePriceCheckDcRate?.(craftingIpcPayload(request || {})),
    capture: (request) => window.electronAPI.capturePriceCheckItem?.(craftingIpcPayload(request)),
    rerun: (request) => window.electronAPI.rerunPriceCheck?.(craftingIpcPayload(request)),
    retryCatalog: () => window.electronAPI.retryPriceCheckCatalog?.(),
    loadMore: () => window.electronAPI.loadMorePriceCheck?.(),
    loadDistribution: () => window.electronAPI.loadPriceCheckDistribution?.(),
    resolveIdentity: (candidateKey) => window.electronAPI.resolvePriceCheckIdentity?.(String(candidateKey || '')),
    resolveStatCandidate: (unknownKey, candidateId) => window.electronAPI.resolvePriceCheckStatCandidate?.(String(unknownKey || ''), String(candidateId || '')),
    getOverlayState: () => window.electronAPI.getPriceCheckOverlayState?.(),
    getErrorLog: () => window.electronAPI.getPriceCheckErrorLog?.(),
    deleteErrorLogEntry: (id) => window.electronAPI.deletePriceCheckErrorLogEntry?.(String(id || '')),
    reportError: (entryId) => window.electronAPI.reportPriceCheckError?.(String(entryId || '')),
    getHabits: () => window.electronAPI.getPriceCheckSelectionHabits?.(),
    setHabitLearningEnabled: (enabled) => window.electronAPI.setPriceCheckHabitLearningEnabled?.(Boolean(enabled)),
    setHabitPin: (payload) => window.electronAPI.setPriceCheckHabitPin?.(craftingIpcPayload(payload)),
    removeHabit: (payload) => window.electronAPI.removePriceCheckHabit?.(craftingIpcPayload(payload)),
    resetHabits: (payload) => window.electronAPI.resetPriceCheckHabits?.(craftingIpcPayload(payload)),
    closeOverlay: () => window.electronAPI.closePriceCheckOverlay?.(),
    setOverlaySideWing: (payload) => window.electronAPI.setPriceCheckOverlaySideWing?.(craftingIpcPayload(payload || {})),
    getSideWingState: () => window.electronAPI.getPriceCheckSideWingState?.(),
    setSideWingAutoExpand: (enabled) => window.electronAPI.setPriceCheckSideWingAutoExpand?.(Boolean(enabled)),
    reportSideWingMetrics: (payload) => window.electronAPI.reportPriceCheckSideWingMetrics?.(craftingIpcPayload(payload || {})),
    onSideWingUpdate: (callback) => window.electronAPI.onPriceCheckSideWingUpdate?.(callback) || (() => {}),
    onOverlaySideWingState: (callback) => window.electronAPI.onPriceCheckOverlaySideWingState?.(callback) || (() => {}),
    openOfficial: () => window.electronAPI.openPriceCheckOfficial?.(),
    travelToHideout: (payload) => window.electronAPI.travelPriceCheckToHideout?.(craftingIpcPayload(payload)),
    retryCapture: () => window.electronAPI.retryPriceCheckCapture?.(),
    openMainRoute: (target) => window.electronAPI.openPriceCheckMainRoute?.(
      target && typeof target === 'object' ? craftingIpcPayload(target) : String(target || '')
    ),
    onNavigateMain: (callback) => window.electronAPI.onPriceCheckNavigateMain?.(callback) || (() => {}),
    rendered: (generation) => window.electronAPI.notifyPriceCheckOverlayRendered?.(generation),
    onOverlayState: (callback) => window.electronAPI.onPriceCheckOverlayState?.(callback) || (() => {}),
    onSettingsChanged: (callback) => window.electronAPI.onPriceCheckSettingsChanged?.(callback) || (() => {}),
    onCatalogUpdated: (callback) => window.electronAPI.onPriceCheckCatalogUpdated?.(callback) || (() => {}),
    onHabitsChanged: (callback) => window.electronAPI.onPriceCheckHabitsChanged?.(callback) || (() => {}),
    onHotkeyResult: (callback) => window.electronAPI.onPriceCheckHotkeyResult?.(callback) || (() => {})
  },
  clientEvents: {
    getStatus: () => window.electronAPI.getClientEventsStatus?.(),
    updateSettings: (input) => window.electronAPI.updateClientEventsSettings?.(craftingIpcPayload(input)),
    selectLogFile: () => window.electronAPI.selectClientEventsLogFile?.(),
    detectLogPath: (options) => window.electronAPI.detectClientEventsLogPath?.(craftingIpcPayload(options || {})),
    onSnapshot: (callback) => window.electronAPI.onClientEventsSnapshot?.(callback) || (() => {})
  },
  mapTracker: {
    getStatus: (options) => window.electronAPI.getMapTrackerStatus?.(craftingIpcPayload(options)),
    updateSettings: (input) => window.electronAPI.updateMapTrackerSettings?.(craftingIpcPayload(input)),
    query: (input) => window.electronAPI.queryMapTrackerRuns?.(craftingIpcPayload(input)),
    edit: (id, input) => window.electronAPI.editMapTrackerRun?.(String(id || ''), craftingIpcPayload(input)),
    remove: (id, confirmed = false) => window.electronAPI.deleteMapTrackerRun?.(String(id || ''), confirmed === true),
    exportCsv: (input) => window.electronAPI.exportMapTrackerRuns?.(craftingIpcPayload(input)),
    startSession: () => window.electronAPI.startMapTrackerSession?.(),
    refreshPrices: (payload) => window.electronAPI.refreshMapTrackerPrices?.(craftingIpcPayload(payload)),
    listLeagues: () => window.electronAPI.listMapTrackerLeagues?.(),
    setOverride: (payload) => window.electronAPI.setMapTrackerOverride?.(craftingIpcPayload(payload)),
    setExcluded: (payload) => window.electronAPI.setMapTrackerExcluded?.(craftingIpcPayload(payload)),
    addManualLoot: (runId, entry) => window.electronAPI.addMapTrackerManualLoot?.(String(runId || ''), craftingIpcPayload(entry)),
    removeManualLoot: (runId, entryId) => window.electronAPI.removeMapTrackerManualLoot?.(String(runId || ''), String(entryId || '')),
    controlOverlay: (action) => window.electronAPI.controlMapTrackerOverlay?.(String(action || '')),
    moveOverlay: (drag) => window.electronAPI.moveMapTrackerOverlay?.(craftingIpcPayload(drag)),
    setSummaryVisible: (visible) => window.electronAPI.setMapTrackerSummaryVisible?.(Boolean(visible)),
    onSnapshot: (callback) => window.electronAPI.onMapTrackerSnapshot?.(callback) || (() => {})
  },

  combat: {
    startPotion: (payload) => window.electronAPI.startPotionAssist?.(craftingIpcPayload(payload)),
    stopPotion: () => window.electronAPI.stopPotionAssist?.(),
    getPotionStatus: () => window.electronAPI.getPotionAssistStatus?.(),
    updatePotionConfig: (config) => window.electronAPI.updatePotionAssistConfig?.(craftingIpcPayload(config)),
    startLoop: (payload) => window.electronAPI.startLoopAssist?.(craftingIpcPayload(payload)),
    stopLoop: () => window.electronAPI.stopLoopAssist?.(),
    getLoopStatus: () => window.electronAPI.getLoopAssistStatus?.(),
    updateLoopConfig: (config) => window.electronAPI.updateLoopAssistConfig?.(craftingIpcPayload(config)),
    samplePixel: (payload) => window.electronAPI.sampleCombatPixel?.(payload),
    executePortal: (payload) => window.electronAPI.executePortalAssist?.(craftingIpcPayload(payload)),
    stopPortal: () => window.electronAPI.stopPortalAssist?.(),
    startMechanicRoller: (payload) => window.electronAPI.startMechanicRoller?.(craftingIpcPayload(payload)),
    stopMechanicRoller: () => window.electronAPI.stopMechanicRoller?.(),
    getMechanicRollerStatus: () => window.electronAPI.getMechanicRollerStatus?.(),
    prewarmMechanicRoller: (options) => window.electronAPI.prewarmMechanicRoller?.(options) ?? Promise.resolve({ success: false, prewarmed: false, skipped: true }),
    shutdownMechanicRoller: () => window.electronAPI.shutdownMechanicRoller?.() ?? Promise.resolve({ success: true, status: { status: 'idle', running: false, workerReady: false, workerWarming: false, processId: null } }),
    onMechanicRollerStatus: (callback) => window.electronAPI.onMechanicRollerStatus?.(callback) || (() => {}),
    onMechanicRollerFeedbackUpdated: (callback) => window.electronAPI.onMechanicRollerFeedbackUpdated?.(callback) || (() => {}),
    notifyMechanicRollerFeedbackReady: () => window.electronAPI.notifyMechanicRollerFeedbackReady?.() ?? Promise.resolve(null),
    notifyMechanicRollerFeedbackFrame: (...args) => window.electronAPI.notifyMechanicRollerFeedbackFrame?.(...args) ?? Promise.resolve(false),
    syncMechanicRollerRuntime: (payload) => window.electronAPI.syncMechanicRollerRuntime?.(craftingIpcPayload(payload)) ?? Promise.resolve({ success: false }),
    onStatus: (callback) => window.electronAPI.onCombatStatus?.(callback) || (() => {})
  },

  storyOverlay: {
    open: (snapshot, options) => window.electronAPI.openStoryOverlay?.(snapshot, options),
    close: () => window.electronAPI.closeStoryOverlay?.(),
    update: (snapshot) => window.electronAPI.updateStoryOverlay?.(snapshot),
    getState: () => window.electronAPI.getStoryOverlayState?.(),
    getDividerRatio: () => window.electronAPI.getStoryOverlayDividerRatio?.(),
    resize: (size) => window.electronAPI.resizeStoryOverlay?.(size),
    setOpacity: (opacity) => window.electronAPI.setStoryOverlayOpacity?.(opacity),
    updateLayout: (layout) => window.electronAPI.updateStoryOverlayLayout?.(layout),
    syncInteractiveRects: (rects) => window.electronAPI.syncStoryOverlayInteractiveRects?.(craftingIpcPayload(rects)),
    toggleSkillPurchased: (payload) => window.electronAPI.toggleStoryOverlaySkillPurchased?.(craftingIpcPayload(payload)),
    toggleCurrentStepOnly: (enabled) => window.electronAPI.toggleStoryOverlayCurrentStepOnly?.(Boolean(enabled)),
    move: (drag) => window.electronAPI.moveStoryOverlay?.(craftingIpcPayload(drag)),
    moveDivider: (drag) => window.electronAPI.moveStoryOverlayDivider?.(craftingIpcPayload(drag)),
    onState: (callback) => window.electronAPI.onStoryOverlayState?.(callback) || (() => {}),
    onDividerRatio: (callback) => window.electronAPI.onStoryOverlayDividerRatio?.(callback) || (() => {}),
    onSkillPurchasedToggled: (callback) => window.electronAPI.onStoryOverlaySkillPurchasedToggled?.(callback) || (() => {}),
    onCurrentStepOnlyToggled: (callback) => window.electronAPI.onStoryOverlayCurrentStepOnlyToggled?.(callback) || (() => {})
  },

  atlasTree: {
    getVariantMarketPrices: (options = {}) => window.electronAPI.atlasTree?.getVariantMarketPrices?.(craftingIpcPayload(options)) ?? Promise.resolve({
      ready: false,
      serverId: 'cn',
      league: '',
      provider: '',
      updatedAt: '',
      fetchedAt: 0,
      fromCache: false,
      refreshing: false,
      pricedNodeCount: 0,
      nodes: {}
    }),
    onVariantMarketUpdated: (callback) => window.electronAPI.atlasTree?.onVariantMarketUpdated?.(callback) || (() => {})
  },
  challenges: {
    sync: (options = {}) => window.electronAPI.challenges?.sync?.(craftingIpcPayload(options)) ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      message: '当前版本未启用挑战自动同步通道'
    }),
    getMarketL1: (options = {}) => window.electronAPI.challenges?.getMarketL1?.(craftingIpcPayload(options)) ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      message: '当前版本未启用本地市集行情通道'
    }),
    queryMarket: (options = {}) => window.electronAPI.challenges?.queryMarket?.(craftingIpcPayload(options)) ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      message: '当前版本未启用挑战实时市集查价通道'
    }),
    cancelMarketQuery: (queryKey = '') => window.electronAPI.challenges?.cancelMarketQuery?.(String(queryKey || '')) ?? Promise.resolve({
      ok: true,
      cancelledCount: 0
    }),
    openTradeUrl: (url = '') => window.electronAPI.challenges?.openTradeUrl?.(String(url || '')) ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      message: '当前版本未启用外部市集链接通道'
    }),
    teleportToHideout: (payload = {}) => window.electronAPI.challenges?.teleportToHideout?.(craftingIpcPayload(payload)) ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      message: '当前版本未启用前往卖家藏身处通道'
    }),
    scanAtlasPassives: () => window.electronAPI.challenges?.scanAtlasPassives?.() ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      message: '当前版本未启用 /atlaspassives 日志扫描通道'
    }),
    refreshAtlasPassives: () => window.electronAPI.challenges?.refreshAtlasPassives?.() ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      fallbackCopy: true,
      message: '当前版本未启用一键刷新 /atlaspassives 通道'
    }),
    getAtlasPassivesCache: () => window.electronAPI.challenges?.getAtlasPassivesCache?.() ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      data: null
    }),
    loadState: () => window.electronAPI.challenges?.loadState?.() ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE',
      exists: false,
      state: null
    }),
    saveState: (state) => window.electronAPI.challenges?.saveState?.(craftingIpcPayload(state)) ?? Promise.resolve({
      ok: false,
      code: 'UNAVAILABLE'
    }),
    onMarketProgress: (callback) => window.electronAPI.challenges?.onMarketProgress?.(callback) || (() => {}),
    onAtlasPassivesUpdated: (callback) => window.electronAPI.challenges?.onAtlasPassivesUpdated?.(callback) || (() => {}),
    onAtlasPassivesAwarded: (callback) => window.electronAPI.challenges?.onAtlasPassivesAwarded?.(callback) || (() => {})
  },

  atlasTreeOverlay: {
    open: (snapshot, options) => window.electronAPI.atlasTreeOverlay?.open?.(craftingIpcPayload(snapshot), craftingIpcPayload(options)) ?? Promise.resolve({ success: false }),
    close: () => window.electronAPI.atlasTreeOverlay?.close?.() ?? Promise.resolve({ success: false }),
    update: (snapshot) => window.electronAPI.atlasTreeOverlay?.update?.(craftingIpcPayload(snapshot)) ?? Promise.resolve({ success: false }),
    getState: () => window.electronAPI.atlasTreeOverlay?.getState?.() ?? Promise.resolve({ open: false, opacity: 92, clickThrough: false, snapshot: null }),
    setOpacity: (opacity) => window.electronAPI.atlasTreeOverlay?.setOpacity?.(opacity) ?? Promise.resolve({ success: false }),
    setClickThrough: (enabled) => window.electronAPI.atlasTreeOverlay?.setClickThrough?.(Boolean(enabled)) ?? Promise.resolve({ success: false }),
    move: (drag) => window.electronAPI.atlasTreeOverlay?.move?.(craftingIpcPayload(drag)),
    onState: (callback) => window.electronAPI.atlasTreeOverlay?.onState?.(callback) || (() => {}),
    onStatus: (callback) => window.electronAPI.atlasTreeOverlay?.onStatus?.(callback) || (() => {})
  },

  crafting: {
    getStatus: () => window.electronAPI.getCraftingStatus?.(),
    listCategories: () => window.electronAPI.listCraftingCategories?.(),
    searchBases: (input) => window.electronAPI.searchCraftingBases?.(craftingIpcPayload(input)),
    searchModifiers: (input) => window.electronAPI.searchCraftingModifiers?.(craftingIpcPayload(input)),
    searchModifierCatalog: (input) => window.electronAPI.searchCraftingModifierCatalog?.(craftingIpcPayload(input)),
    searchAffixSuggestions: (input) => window.electronAPI.searchCraftingAffixSuggestions?.(craftingIpcPayload(input)),
    searchAffixAliases: (input) => window.electronAPI.searchCraftingAffixAliases?.(craftingIpcPayload(input)),
    searchEldritchImplicitSuggestions: (input) => window.electronAPI.searchCraftingEldritchImplicitSuggestions?.(craftingIpcPayload(input)),
    resolveCrossServerConditions: (input) => window.electronAPI.resolveCraftingCrossServerConditions?.(craftingIpcPayload(input)),
    createManualSession: (input) => window.electronAPI.createManualCraftingSession?.(craftingIpcPayload(input)),
    applyManualCurrency: (session, actionId) => window.electronAPI.applyManualCraftingCurrency?.(craftingIpcPayload(session), actionId),
    listManualEssences: (session) => window.electronAPI.listManualCraftingEssences?.(craftingIpcPayload(session)),
    applyManualEssence: (session, essenceId) => window.electronAPI.applyManualCraftingEssence?.(craftingIpcPayload(session), essenceId),
    listManualBenchCrafts: (session) => window.electronAPI.listManualCraftingBenchCrafts?.(craftingIpcPayload(session)),
    applyManualBenchCraft: (session, benchCraftId) => window.electronAPI.applyManualCraftingBenchCraft?.(craftingIpcPayload(session), benchCraftId),
    listManualFossils: (session) => window.electronAPI.listManualCraftingFossils?.(craftingIpcPayload(session)),
    applyManualFossils: (session, input) => window.electronAPI.applyManualCraftingFossils?.(craftingIpcPayload(session), craftingIpcPayload(input)),
    listManualHarvestCrafts: (session) => window.electronAPI.listManualCraftingHarvestCrafts?.(craftingIpcPayload(session)),
    applyManualHarvestCraft: (session, craftId) => window.electronAPI.applyManualCraftingHarvestCraft?.(craftingIpcPayload(session), craftId),
    listManualEldritchCrafts: (session) => window.electronAPI.listManualCraftingEldritchCrafts?.(craftingIpcPayload(session)),
    applyManualEldritchCraft: (session, actionId) => window.electronAPI.applyManualCraftingEldritchCraft?.(craftingIpcPayload(session), actionId),
    listManualInfluenceCrafts: (session) => window.electronAPI.listManualCraftingInfluenceCrafts?.(craftingIpcPayload(session)),
    listAwakenerDonorCandidates: (session, input) => window.electronAPI.listAwakenerDonorCandidates?.(craftingIpcPayload(session), craftingIpcPayload(input)),
    configureAwakenerDonor: (session, input) => window.electronAPI.configureAwakenerDonor?.(craftingIpcPayload(session), craftingIpcPayload(input)),
    clearAwakenerDonor: (session) => window.electronAPI.clearAwakenerDonor?.(craftingIpcPayload(session)),
    applyManualInfluenceCraft: (session, actionId) => window.electronAPI.applyManualCraftingInfluenceCraft?.(craftingIpcPayload(session), actionId),
    listManualVeiledCrafts: (session) => window.electronAPI.listManualCraftingVeiledCrafts?.(craftingIpcPayload(session)),
    applyManualVeiledCraft: (session, actionId) => window.electronAPI.applyManualCraftingVeiledCraft?.(craftingIpcPayload(session), actionId),
    selectManualVeiledOption: (session, modifierId, tierId) => window.electronAPI.selectManualCraftingVeiledOption?.(craftingIpcPayload(session), modifierId, tierId),
    listManualBeastcrafts: (session, input) => window.electronAPI.listManualCraftingBeastcrafts?.(craftingIpcPayload(session), craftingIpcPayload(input)),
    applyManualBeastcraft: (session, recipeId, input) => window.electronAPI.applyManualCraftingBeastcraft?.(craftingIpcPayload(session), recipeId, craftingIpcPayload(input)),
    selectManualSplitResult: (session, itemId) => window.electronAPI.selectManualCraftingSplitResult?.(craftingIpcPayload(session), itemId),
    previewManualCurrency: (session, actionId) => window.electronAPI.previewManualCraftingCurrency?.(craftingIpcPayload(session), actionId),
    undoManualAction: (session) => window.electronAPI.undoManualCraftingAction?.(craftingIpcPayload(session)),
    redoManualAction: (session) => window.electronAPI.redoManualCraftingAction?.(craftingIpcPayload(session)),
    resetManualSession: (session) => window.electronAPI.resetManualCraftingSession?.(craftingIpcPayload(session)),
    createManualSessionV2: (input) => window.electronAPI.createManualCraftingSessionV2?.(craftingIpcPayload(input)),
    importClipboardSession: (rawText, options) => window.electronAPI.importCraftingClipboardSession?.(String(rawText ?? ''), craftingIpcPayload(options)),
    exportManualSessionText: (sessionId, options) => window.electronAPI.exportManualCraftingSessionText?.(sessionId, craftingIpcPayload(options)),
    disposeManualSession: (sessionId) => window.electronAPI.disposeManualCraftingSession?.(sessionId),
    getManualTabCatalog: (sessionId, tab, params) => window.electronAPI.getManualCraftingTabCatalog?.(sessionId, tab, craftingIpcPayload(params)),
    applyManualAction: (sessionId, input) => window.electronAPI.applyManualCraftingAction?.(sessionId, craftingIpcPayload(input)),
    previewManualAction: (sessionId, input) => window.electronAPI.previewManualCraftingAction?.(sessionId, craftingIpcPayload(input)),
    applyManualEdit: (sessionId, editOp, options) => window.electronAPI.applyManualCraftingEdit?.(sessionId, craftingIpcPayload(editOp), craftingIpcPayload(options)),
    undoManualActionV2: (sessionId, options) => window.electronAPI.undoManualCraftingActionV2?.(sessionId, craftingIpcPayload(options)),
    redoManualActionV2: (sessionId, options) => window.electronAPI.redoManualCraftingActionV2?.(sessionId, craftingIpcPayload(options)),
    resetManualSessionV2: (sessionId, options) => window.electronAPI.resetManualCraftingSessionV2?.(sessionId, craftingIpcPayload(options)),
    saveManualSnapshot: (sessionId, name, options) => window.electronAPI.saveManualCraftingSnapshot?.(sessionId, name, craftingIpcPayload(options)),
    restoreManualSnapshot: (sessionId, snapshotId, options) => window.electronAPI.restoreManualCraftingSnapshot?.(sessionId, snapshotId, craftingIpcPayload(options)),
    deleteManualSnapshot: (sessionId, snapshotId, options) => window.electronAPI.deleteManualCraftingSnapshot?.(sessionId, snapshotId, craftingIpcPayload(options)),
    listAwakenerDonorCandidatesV2: (sessionId, input) => window.electronAPI.listAwakenerDonorCandidatesV2?.(sessionId, craftingIpcPayload(input)),
    updateData: () => window.electronAPI.updateCraftingData?.(),
    cancelUpdate: () => window.electronAPI.cancelCraftingUpdate?.(),
    getPrices: () => window.electronAPI.getCraftingPrices?.(),
    refreshPrices: (force = false) => window.electronAPI.refreshCraftingPrices?.(force),
    setPriceOverride: (resourceId, value) => window.electronAPI.setCraftingPriceOverride?.(resourceId, value),
    removePriceOverride: (resourceId) => window.electronAPI.removeCraftingPriceOverride?.(resourceId),
    parseOptimizerTarget: (rawText) => window.electronAPI.parseCraftingOptimizerTarget?.(String(rawText ?? '')),
    quoteOptimizerMarket: (request) => window.electronAPI.quoteCraftingOptimizerMarket?.(craftingIpcPayload(request)),
    startPlan: (request, options) => window.electronAPI.startCraftingPlan?.(craftingIpcPayload(request), craftingIpcPayload(options)),
    cancelPlan: (taskId) => window.electronAPI.cancelCraftingPlan?.(taskId),
    onUpdateProgress: (callback) => window.electronAPI.onCraftingUpdateProgress?.(callback) || (() => {}),
    onPlanEvent: (callback) => window.electronAPI.onCraftingPlanEvent?.(callback) || (() => {})
  },

  stashValuation: {
    getState: (payload) => window.electronAPI.stashValuation?.getState?.(craftingIpcPayload(payload)),
    listTabs: (payload) => window.electronAPI.stashValuation?.listTabs?.(craftingIpcPayload(payload)),
    refreshPrices: (payload) => window.electronAPI.stashValuation?.refreshPrices?.(craftingIpcPayload(payload)),
    scan: (payload) => window.electronAPI.stashValuation?.scan?.(craftingIpcPayload(payload)),
    cancelScan: () => window.electronAPI.stashValuation?.cancelScan?.(),
    savePreferences: (payload) => window.electronAPI.stashValuation?.savePreferences?.(craftingIpcPayload(payload)),
    setOverride: (payload) => window.electronAPI.stashValuation?.setOverride?.(craftingIpcPayload(payload)),
    removeOverride: (payload) => window.electronAPI.stashValuation?.removeOverride?.(craftingIpcPayload(payload)),
    setExcluded: (payload) => window.electronAPI.stashValuation?.setExcluded?.(craftingIpcPayload(payload)),
    listSnapshots: (payload) => window.electronAPI.stashValuation?.listSnapshots?.(craftingIpcPayload(payload)),
    getSnapshot: (payload) => window.electronAPI.stashValuation?.getSnapshot?.(craftingIpcPayload(payload)),
    deleteSnapshot: (payload) => window.electronAPI.stashValuation?.deleteSnapshot?.(craftingIpcPayload(payload)),
    renameSnapshot: (payload) => window.electronAPI.stashValuation?.renameSnapshot?.(craftingIpcPayload(payload)),
    fetchSellComparison: (payload) => window.electronAPI.stashValuation?.fetchSellComparison?.(craftingIpcPayload(payload)),
    cancelSellComparison: () => window.electronAPI.stashValuation?.cancelSellComparison?.(),
    queryItemMarketPrice: (payload) => window.electronAPI.stashValuation?.queryItemMarketPrice?.(craftingIpcPayload(payload)),
    onProgress: (callback) => window.electronAPI.onStashValuationProgress?.(callback) || (() => {})
  },

  valuableBases: (() => {
    const unavailable = () => Promise.resolve({
      success: false,
      error: {
        code: 'IPC_UNAVAILABLE',
        message: '桌面端主进程尚未加载「高价底材」服务，请完全重启客户端后重试'
      }
    })
    const invoke = (method, ...args) => {
      const fn = window.electronAPI.valuableBases?.[method]
      return typeof fn === 'function' ? fn(...args) : unavailable()
    }
    return {
      getState: () => invoke('getState'),
      fetchMarket: (payload) => invoke('fetchMarket', craftingIpcPayload(payload)),
      listAltCombos: (payload) => invoke('listAltCombos', payload ? craftingIpcPayload(payload) : undefined),
      saveCustomAltCombo: (payload) => invoke('saveCustomAltCombo', craftingIpcPayload(payload)),
      deleteCustomAltCombo: (id) => invoke('deleteCustomAltCombo', String(id || '')),
      searchCraftableBases: (payload) => invoke('searchCraftableBases', craftingIpcPayload(payload)),
      listBaseAltModifiers: (payload) => invoke('listBaseAltModifiers', craftingIpcPayload(payload)),
      previewAltEstimate: (payload) => invoke('previewAltEstimate', craftingIpcPayload(payload)),
      checkBasePrice: (payload) => invoke('checkBasePrice', craftingIpcPayload(payload)),
      checkAltComboPrice: (payload) => invoke('checkAltComboPrice', craftingIpcPayload(payload)),
      batchCheckAltCombos: (payload) => invoke('batchCheckAltCombos', craftingIpcPayload(payload)),
      cancelBatchCheck: () => invoke('cancelBatchCheck'),
      openTradeUrl: (url) => invoke('openTradeUrl', String(url || '')),
      openBaseTrade: (payload) => invoke('openBaseTrade', craftingIpcPayload(payload)),
      openAltComboTrade: (payload) => invoke('openAltComboTrade', craftingIpcPayload(payload)),
      onBatchProgress: (callback) => window.electronAPI.onValuableBasesBatchProgress?.(callback) || (() => {})
    }
  })(),

  bossProfit: (() => {
    const unavailable = () => Promise.resolve({
      success: false,
      error: {
        code: 'IPC_UNAVAILABLE',
        message: '桌面端主进程尚未加载「Boss 利润」服务，请完全重启客户端后重试'
      }
    })
    const invoke = (method, ...args) => {
      const fn = window.electronAPI.bossProfit?.[method]
      return typeof fn === 'function' ? fn(...args) : unavailable()
    }
    return {
      getSnapshot: (payload) => invoke('getSnapshot', craftingIpcPayload(payload)),
      checkMarketPrices: (payload) => invoke('checkMarketPrices', craftingIpcPayload(payload)),
      cancelMarketCheck: () => invoke('cancelMarketCheck'),
      onPricesUpdated: (callback) => {
        const fn = window.electronAPI.bossProfit?.onPricesUpdated
        return typeof fn === 'function' ? fn(callback) : () => {}
      },
      onCheckProgress: (callback) => {
        const fn = window.electronAPI.bossProfit?.onCheckProgress
        return typeof fn === 'function' ? fn(callback) : () => {}
      }
    }
  })(),

  beastMarket: (() => {
    const unavailable = () => Promise.resolve({
      success: false,
      error: {
        code: 'IPC_UNAVAILABLE',
        message: '桌面端主进程尚未加载「野兽行情」服务，请完全重启客户端后重试'
      }
    })
    const invoke = (method, ...args) => {
      const fn = window.electronAPI.beastMarket?.[method]
      return typeof fn === 'function' ? fn(...args) : unavailable()
    }
    return {
      getSnapshot: (payload) => invoke('getSnapshot', craftingIpcPayload(payload)),
      checkPrice: (payload) => invoke('checkPrice', craftingIpcPayload(payload)),
      batchCheck: (payload) => invoke('batchCheck', craftingIpcPayload(payload)),
      cancelBatchCheck: () => invoke('cancelBatchCheck'),
      openTrade: (payload) => invoke('openTrade', craftingIpcPayload(payload)),
      onBatchProgress: (callback) => window.electronAPI.onBeastMarketBatchProgress?.(callback) || (() => {})
    }
  })(),

  openExternal: (url) => {
    if (typeof window.electronAPI.openExternal !== 'function') {
      return Promise.resolve({
        opened: false,
        success: false,
        error: {
          code: 'IPC_UNAVAILABLE',
          message: '当前版本缺少系统默认浏览器外链接口，请重启客户端后重试'
        }
      })
    }
    return window.electronAPI.openExternal(String(url || ''))
  }
} : mockApi

// 通用账号入口；旧属性保留供当前版本内部兼容。
electronApi.poeAccount = electronApi.poeCnAccount
// 诊断预览与反馈新能力顶层便捷入口（同时保留在 system / feedback 命名空间下）
electronApi.previewDiagnostics = (payload) => electronApi.system.previewDiagnostics(payload)
electronApi.addFeedbackClipboardImage = (input) => electronApi.feedback.addClipboardImage(input)
electronApi.registerFeedbackDroppedFiles = (filePaths) => electronApi.feedback.registerDroppedFiles(filePaths)
electronApi.addFeedbackTextAttachment = (input) => electronApi.feedback.addTextAttachment(input)
electronApi.previewFeedbackAttachment = (input) => electronApi.feedback.previewAttachment(input)
electronApi.onFeedbackRealtimeEvent = (callback) => electronApi.feedback.onRealtimeEvent(callback)
