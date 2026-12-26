/**
 * Purpose: 复用仓库现有通货与做装材料 PNG 图标资产，为查价浮窗提供「数量 × 通货图标」解析与优雅降级模型。
 * Inputs: 挂单/价格分布中的金额、官方市集 currency ID、本地化通货名称、gameText 翻译器及加载失败 URL 集合。
 * Outputs: 图标 URL 映射、覆盖计数与可直接用于模板渲染的价格展示对象。
 * Edge cases: 仅做精确规范化匹配（避免 mirror-shard/chaos-shard 误命中 mirror/chaos）；未标价、无图标或图片 error 时回退纯文本。
 */

import { CURRENCY_ICON_MAP } from '../crafting/currencyIcons.js'
import { MATERIAL_ICONS } from '../crafting/materialIcons.js'

// 复用仓库现有 PNG 资产（零重复复制）：
// 1. crafting-currency (29 个来自 CURRENCY_ICON_MAP + 同目录 wisdom.png = 30)
// 2. crafting-materials (175 个来自 MATERIAL_ICONS)
// 3. electron/assets/sanctum/currency 中额外 12 个独有通货 PNG
// 全部采用静态 new URL(..., import.meta.url).href，兼顾 Vite file:// 打包与 Node ESM 单测直接导入。
const EXTRA_LOCAL_PNG_URLS = Object.freeze({
  wisdom: new URL('../../assets/images/crafting-currency/wisdom.png', import.meta.url).href,
  'ancient-orb': new URL('../../../electron/assets/sanctum/currency/ancient-orb.png', import.meta.url).href,
  'orb-of-binding': new URL('../../../electron/assets/sanctum/currency/binding.png', import.meta.url).href,
  chisel: new URL('../../../electron/assets/sanctum/currency/cartographers-chisel.png', import.meta.url).href,
  'enkindling-orb': new URL('../../../electron/assets/sanctum/currency/enkindling-orb.png', import.meta.url).href,
  'instilling-orb': new URL('../../../electron/assets/sanctum/currency/instilling-orb.png', import.meta.url).href,
  chance: new URL('../../../electron/assets/sanctum/currency/orb-of-chance.png', import.meta.url).href,
  'orb-of-horizons': new URL('../../../electron/assets/sanctum/currency/orb-of-horizons.png', import.meta.url).href,
  regret: new URL('../../../electron/assets/sanctum/currency/orb-of-regret.png', import.meta.url).href,
  'orb-of-unmaking': new URL('../../../electron/assets/sanctum/currency/orb-of-unmaking.png', import.meta.url).href,
  'stacked-deck': new URL('../../../electron/assets/sanctum/currency/stacked-deck.png', import.meta.url).href,
  'veiled-scarab': new URL('../../../electron/assets/sanctum/currency/veiled-scarab.png', import.meta.url).href,
  'volatile-vaal-orb': new URL('../../../electron/assets/sanctum/currency/volatile-vaal-orb.png', import.meta.url).href
})

function normalizeCurrencyKey(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw) return ''
  return raw
    .replace(/['’`]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
}

function getRealCraftingIconSrc(id) {
  return CURRENCY_ICON_MAP[id]?.src || MATERIAL_ICONS[id] || ''
}

const CORE_CURRENCY_ENTRIES = [
  // 基础与核心交易通货
  {
    src: getRealCraftingIconSrc('currency:chaos'),
    defaultLabel: '混沌石',
    aliases: ['chaos', 'c', 'chaos-orb', 'Chaos Orb', '混沌石']
  },
  {
    src: getRealCraftingIconSrc('currency:divine'),
    defaultLabel: '神圣石',
    aliases: ['divine', 'div', 'divine-orb', 'Divine Orb', '神圣石', '神聖石']
  },
  {
    src: getRealCraftingIconSrc('currency:exalted'),
    defaultLabel: '崇高石',
    aliases: ['exalted', 'exalt', 'ex', 'exalted-orb', 'Exalted Orb', '崇高石']
  },
  {
    src: getRealCraftingIconSrc('currency:alchemy'),
    defaultLabel: '点金石',
    aliases: ['alch', 'alchemy', 'orb-of-alchemy', 'Orb of Alchemy', '点金石', '點金石']
  },
  {
    src: getRealCraftingIconSrc('currency:chromatic'),
    defaultLabel: '幻色石',
    aliases: ['chrome', 'chrom', 'chromic', 'chromatic', 'chromatic-orb', 'Chromatic Orb', '幻色石']
  },
  {
    src: getRealCraftingIconSrc('currency:fusing'),
    defaultLabel: '链结石',
    aliases: ['fusing', 'fuse', 'orb-of-fusing', 'Orb of Fusing', '链结石', '链接石', '鏈結石']
  },
  {
    src: getRealCraftingIconSrc('currency:alteration'),
    defaultLabel: '改造石',
    aliases: ['alt', 'alteration', 'orb-of-alteration', 'Orb of Alteration', '改造石']
  },
  {
    src: getRealCraftingIconSrc('currency:jewellers'),
    defaultLabel: '工匠石',
    aliases: ['jewellers', 'jew', 'jewel', 'jewellers-orb', "Jeweller's Orb", '工匠石']
  },
  {
    src: getRealCraftingIconSrc('currency:scouring'),
    defaultLabel: '重铸石',
    aliases: ['scour', 'scouring', 'orb-of-scouring', 'Orb of Scouring', '重铸石', '重鑄石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS.regret,
    defaultLabel: '后悔石',
    aliases: ['regret', 'orb-of-regret', 'Orb of Regret', '后悔石', '後悔石']
  },
  {
    src: getRealCraftingIconSrc('currency:vaal'),
    defaultLabel: '瓦尔宝珠',
    aliases: ['vaal', 'vaal-orb', 'Vaal Orb', '瓦尔宝珠', '瓦爾寶珠']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS.chisel,
    defaultLabel: '制图钉',
    aliases: ['chisel', 'cartographers-chisel', "Cartographer's Chisel", '制图钉', '製圖釘']
  },
  {
    src: getRealCraftingIconSrc('currency:annulment'),
    defaultLabel: '剥离石',
    aliases: ['annul', 'annulment', 'orb-of-annulment', 'Orb of Annulment', '剥离石', '剝離石', '无效石', '無效石']
  },
  {
    src: getRealCraftingIconSrc('currency:mirror-of-kalandra'),
    defaultLabel: '卡兰德的魔镜',
    aliases: ['mirror', 'mirror-of-kalandra', 'Mirror of Kalandra', '卡兰德的魔镜', '卡蘭德的魔鏡', '卡兰德魔镜']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS.chance,
    defaultLabel: '机会石',
    aliases: ['chance', 'orb-of-chance', 'Orb of Chance', '机会石', '機會石']
  },
  {
    src: getRealCraftingIconSrc('currency:blessed'),
    defaultLabel: '祝福石',
    aliases: ['blessed', 'blessed-orb', 'Blessed Orb', '祝福石']
  },
  {
    src: getRealCraftingIconSrc('currency:gemcutters-prism'),
    defaultLabel: '宝石匠的棱镜',
    aliases: ['gcp', 'gemcutters-prism', "Gemcutter's Prism", '宝石匠的棱镜', '寶石匠的稜鏡']
  },
  {
    src: getRealCraftingIconSrc('currency:regal'),
    defaultLabel: '富豪石',
    aliases: ['regal', 'regal-orb', 'Regal Orb', '富豪石']
  },
  {
    src: getRealCraftingIconSrc('currency:transmutation'),
    defaultLabel: '蜕变石',
    aliases: ['transmute', 'transmutation', 'orb-of-transmutation', 'Orb of Transmutation', '蜕变石', '蛻變石']
  },
  {
    src: getRealCraftingIconSrc('currency:augmentation'),
    defaultLabel: '增幅石',
    aliases: ['aug', 'augmentation', 'orb-of-augmentation', 'Orb of Augmentation', '增幅石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['ancient-orb'],
    defaultLabel: '远古石',
    aliases: ['ancient-orb', 'ancient', 'Ancient Orb', '远古石', '遠古石']
  },
  {
    src: getRealCraftingIconSrc('currency:fracturing'),
    defaultLabel: '破溃宝珠',
    aliases: ['fracturing-orb', 'fracturing', 'Fracturing Orb', '破溃宝珠', '破裂石', '破裂宝珠', '破裂寶珠']
  },
  {
    src: getRealCraftingIconSrc('currency:hinekora-lock'),
    defaultLabel: '辛格拉的发辫',
    aliases: ['hinekoras-lock', 'hinekora', 'hinekora-lock', "Hinekora's Lock", '辛格拉的发辫', '辛格拉的髮辮', '辛格拉之发', '希涅科拉的发辫', '希涅科拉的髮辮']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS.wisdom,
    defaultLabel: '知识卷轴',
    aliases: ['wisdom', 'scroll-of-wisdom', 'Scroll of Wisdom', '知识卷轴', '知識卷軸']
  },
  {
    src: getRealCraftingIconSrc('currency:armourers-scrap'),
    defaultLabel: '护甲片',
    aliases: ['scrap', 'armourers-scrap', "Armourer's Scrap", '护甲片', '護甲片']
  },
  {
    src: getRealCraftingIconSrc('currency:blacksmith-whetstone'),
    defaultLabel: '磨刀石',
    aliases: ['whetstone', 'blacksmiths-whetstone', 'blacksmith-whetstone', "Blacksmith's Whetstone", '磨刀石']
  },
  {
    src: getRealCraftingIconSrc('currency:glassblowers-bauble'),
    defaultLabel: '玻璃弹珠',
    aliases: ['bauble', 'glassblowers-bauble', "Glassblower's Bauble", '玻璃弹珠', '玻璃彈珠']
  },
  {
    src: getRealCraftingIconSrc('currency:sacred'),
    defaultLabel: '崇神石',
    aliases: ['sacred-orb', 'sacred', 'Sacred Orb', '崇神石', '崇神寶珠']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['orb-of-binding'],
    defaultLabel: '高阶点金石',
    aliases: ['orb-of-binding', 'binding', 'Orb of Binding', '高阶点金石', '高階點金石', '束缚石', '束縛石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['orb-of-horizons'],
    defaultLabel: '平行石',
    aliases: ['orb-of-horizons', 'horizon', 'Orb of Horizons', '平行石', '地平石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['orb-of-unmaking'],
    defaultLabel: '粉碎石',
    aliases: ['orb-of-unmaking', 'unmaking', 'Orb of Unmaking', '粉碎石', '撤销石', '撤銷石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['instilling-orb'],
    defaultLabel: '灌顶石',
    aliases: ['instilling-orb', 'Instilling Orb', '灌顶石', '灌頂石', '灌注石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['enkindling-orb'],
    defaultLabel: '启明石',
    aliases: ['enkindling-orb', 'Enkindling Orb', '启明石', '啟明石']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['stacked-deck'],
    defaultLabel: '未知命运卡',
    aliases: ['stacked-deck', 'Stacked Deck', '未知命运卡', '未知的命运卡', '未知命運卡', '堆疊的牌組']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['veiled-scarab'],
    defaultLabel: '加密圣甲虫',
    aliases: ['veiled-scarab', 'Veiled Scarab', '加密圣甲虫', '加密聖甲蟲']
  },
  {
    src: EXTRA_LOCAL_PNG_URLS['volatile-vaal-orb'],
    defaultLabel: '无常瓦尔宝珠',
    aliases: ['volatile-vaal-orb', 'tainted-divine-orb', 'Volatile Vaal Orb', '无常瓦尔宝珠', '無常瓦爾寶珠']
  },

  // 古灵通货与余烬/溶液
  {
    src: getRealCraftingIconSrc('eldritch:lesser-eldritch-ember'),
    defaultLabel: '次级古灵余烬',
    aliases: ['lesser-eldritch-ember', 'Lesser Eldritch Ember', '次级古灵余烬', '次級古靈餘燼']
  },
  {
    src: getRealCraftingIconSrc('eldritch:greater-eldritch-ember'),
    defaultLabel: '高级古灵余烬',
    aliases: ['greater-eldritch-ember', 'Greater Eldritch Ember', '高级古灵余烬', '高級古靈餘燼']
  },
  {
    src: getRealCraftingIconSrc('eldritch:grand-eldritch-ember'),
    defaultLabel: '上级古灵余烬',
    aliases: ['grand-eldritch-ember', 'Grand Eldritch Ember', '上级古灵余烬', '上級古靈餘燼']
  },
  {
    src: getRealCraftingIconSrc('eldritch:exceptional-eldritch-ember'),
    defaultLabel: '卓越古灵余烬',
    aliases: ['exceptional-eldritch-ember', 'Exceptional Eldritch Ember', '卓越古灵余烬', '卓越古靈餘燼']
  },
  {
    src: getRealCraftingIconSrc('eldritch:lesser-eldritch-ichor'),
    defaultLabel: '次级古灵溶液',
    aliases: ['lesser-eldritch-ichor', 'Lesser Eldritch Ichor', '次级古灵溶液', '次級古靈溶液']
  },
  {
    src: getRealCraftingIconSrc('eldritch:greater-eldritch-ichor'),
    defaultLabel: '高级古灵溶液',
    aliases: ['greater-eldritch-ichor', 'Greater Eldritch Ichor', '高级古灵溶液', '高級古靈溶液']
  },
  {
    src: getRealCraftingIconSrc('eldritch:grand-eldritch-ichor'),
    defaultLabel: '上级古灵溶液',
    aliases: ['grand-eldritch-ichor', 'Grand Eldritch Ichor', '上级古灵溶液', '上級古靈溶液']
  },
  {
    src: getRealCraftingIconSrc('eldritch:exceptional-eldritch-ichor'),
    defaultLabel: '卓越古灵溶液',
    aliases: ['exceptional-eldritch-ichor', 'Exceptional Eldritch Ichor', '卓越古灵溶液', '卓越古靈溶液']
  },
  {
    src: getRealCraftingIconSrc('eldritch:chaos'),
    defaultLabel: '古灵混沌石',
    aliases: ['eldritch-chaos-orb', 'eldritch-chaos', 'Eldritch Chaos Orb', '古灵混沌石', '古靈混沌石']
  },
  {
    src: getRealCraftingIconSrc('eldritch:exalted'),
    defaultLabel: '古灵崇高石',
    aliases: ['eldritch-exalted-orb', 'eldritch-exalted', 'Eldritch Exalted Orb', '古灵崇高石', '古靈崇高石']
  },
  {
    src: getRealCraftingIconSrc('eldritch:annulment'),
    defaultLabel: '古灵剥离石',
    aliases: ['eldritch-orb-of-annulment', 'eldritch-annulment', 'Eldritch Orb of Annulment', '古灵剥离石', '古靈剝離石', '古灵无效石', '古靈無效石']
  },
  {
    src: getRealCraftingIconSrc('eldritch:conflict'),
    defaultLabel: '冲突石',
    aliases: ['orb-of-conflict', 'Orb of Conflict', '冲突石', '衝突石']
  },

  // 势力与加密通货
  {
    src: getRealCraftingIconSrc('influence:crusader-exalted'),
    defaultLabel: '圣战者的崇高石',
    aliases: ['crusaders-exalted-orb', 'crusader-exalted', "Crusader's Exalted Orb", '圣战者的崇高石', '聖戰者的崇高石']
  },
  {
    src: getRealCraftingIconSrc('influence:redeemer-exalted'),
    defaultLabel: '救赎者的崇高石',
    aliases: ['redeemers-exalted-orb', 'redeemer-exalted', "Redeemer's Exalted Orb", '救赎者的崇高石', '救贖者的崇高石']
  },
  {
    src: getRealCraftingIconSrc('influence:hunter-exalted'),
    defaultLabel: '猎人的崇高石',
    aliases: ['hunters-exalted-orb', 'hunter-exalted', "Hunter's Exalted Orb", '猎人的崇高石', '狩獵者的崇高石']
  },
  {
    src: getRealCraftingIconSrc('influence:warlord-exalted'),
    defaultLabel: '督军的崇高石',
    aliases: ['warlords-exalted-orb', 'warlord-exalted', "Warlord's Exalted Orb", '督军的崇高石', '總督軍的崇高石']
  },
  {
    src: getRealCraftingIconSrc('influence:orb-of-dominance'),
    defaultLabel: '统御宝珠',
    aliases: ['mavens-orb', 'orb-of-dominance', 'Orb of Dominance', '统御宝珠', '統御寶珠']
  },
  {
    src: getRealCraftingIconSrc('influence:awakeners-orb'),
    defaultLabel: '觉醒者之石',
    aliases: ['awakeners-orb', "Awakener's Orb", '觉醒者之石', '覺醒者之石', '觉醒之石']
  },
  {
    src: getRealCraftingIconSrc('veiled:exalted'),
    defaultLabel: '加密崇高石',
    aliases: ['veiled-exalted-orb', 'veiled-exalted', 'Veiled Exalted Orb', '加密崇高石', '隱匿崇高石']
  },
  {
    src: getRealCraftingIconSrc('veiled:chaos'),
    defaultLabel: '加密混沌石',
    aliases: ['veiled-chaos-orb', 'veiled-chaos', 'Veiled Chaos Orb', '加密混沌石', '隱匿混沌石']
  },

  // 污秽通货
  {
    src: getRealCraftingIconSrc('currency:tainted-chromatic'),
    defaultLabel: '污秽幻色石',
    aliases: ['tainted-chromatic-orb', 'tainted-chromatic', 'Tainted Chromatic Orb', '污秽幻色石', '汙穢幻色石']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-jewellers'),
    defaultLabel: '污秽工匠石',
    aliases: ['tainted-jewellers-orb', 'tainted-jewellers', "Tainted Jeweller's Orb", '污秽工匠石', '汙穢工匠石']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-fusing'),
    defaultLabel: '污秽链结石',
    aliases: ['tainted-orb-of-fusing', 'tainted-fusing', 'Tainted Orb of Fusing', '污秽链结石', '污秽链接石', '汙穢鏈結石']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-armourers-scrap'),
    defaultLabel: '污秽护甲片',
    aliases: ['tainted-armourers-scrap', "Tainted Armourer's Scrap", '污秽护甲片', '汙穢護甲片']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-blacksmith-whetstone'),
    defaultLabel: '污秽磨刀石',
    aliases: ['tainted-blacksmiths-whetstone', 'tainted-blacksmith-whetstone', "Tainted Blacksmith's Whetstone", '污秽磨刀石', '汙穢磨刀石']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-exalted'),
    defaultLabel: '污秽崇高石',
    aliases: ['tainted-exalted-orb', 'tainted-exalted', 'Tainted Exalted Orb', '污秽崇高石', '汙穢崇高石']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-chaos'),
    defaultLabel: '污秽混沌石',
    aliases: ['tainted-chaos-orb', 'tainted-chaos', 'Tainted Chaos Orb', '污秽混沌石', '汙穢混沌石']
  },
  {
    src: getRealCraftingIconSrc('currency:tainted-divine-teardrop'),
    defaultLabel: '污染神泪',
    aliases: ['tainted-divine-teardrop', 'Tainted Divine Teardrop', '污染神泪', '污秽神圣泪滴', '汙穢神聖淚滴']
  },

  // 催化剂
  {
    src: getRealCraftingIconSrc('currency:catalyst-abrasive'),
    defaultLabel: '研磨催化剂',
    aliases: ['abrasive-catalyst', 'Abrasive Catalyst', '研磨催化剂', '研磨催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-accelerating'),
    defaultLabel: '加速催化剂',
    aliases: ['accelerating-catalyst', 'Accelerating Catalyst', '加速催化剂', '加速催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-dextral'),
    defaultLabel: '右旋催化剂',
    aliases: ['dextral-catalyst', 'Dextral Catalyst', '右旋催化剂', '右旋催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-fertile'),
    defaultLabel: '丰沃催化剂',
    aliases: ['fertile-catalyst', 'Fertile Catalyst', '丰沃催化剂', '豐沃催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-imbued'),
    defaultLabel: '灌注催化剂',
    aliases: ['imbued-catalyst', 'Imbued Catalyst', '灌注催化剂', '灌注催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-intrinsic'),
    defaultLabel: '内在催化剂',
    aliases: ['intrinsic-catalyst', 'Intrinsic Catalyst', '内在催化剂', '內在催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-noxious'),
    defaultLabel: '有害催化剂',
    aliases: ['noxious-catalyst', 'Noxious Catalyst', '有害催化剂', '有害催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-prismatic'),
    defaultLabel: '棱光催化剂',
    aliases: ['prismatic-catalyst', 'Prismatic Catalyst', '棱光催化剂', '稜光催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-sinistral'),
    defaultLabel: '左旋催化剂',
    aliases: ['sinistral-catalyst', 'Sinistral Catalyst', '左旋催化剂', '左旋催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-tainted'),
    defaultLabel: '污秽催化剂',
    aliases: ['tainted-catalyst', 'Tainted Catalyst', '污秽催化剂', '汙穢催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-tempering'),
    defaultLabel: '回火催化剂',
    aliases: ['tempering-catalyst', 'Tempering Catalyst', '回火催化剂', '回火催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-turbulent'),
    defaultLabel: '猛烈催化剂',
    aliases: ['turbulent-catalyst', 'Turbulent Catalyst', '猛烈催化剂', '猛烈催化劑']
  },
  {
    src: getRealCraftingIconSrc('currency:catalyst-unstable'),
    defaultLabel: '不稳定的催化剂',
    aliases: ['unstable-catalyst', 'Unstable Catalyst', '不稳定的催化剂', '不穩定催化劑']
  },

  // 庄园命能与共振器
  {
    src: getRealCraftingIconSrc('resource:harvest:wild-crystallised-lifeforce'),
    defaultLabel: '狂野紫晶命能',
    aliases: ['wild-lifeforce', 'wild-crystallised-lifeforce', 'Wild Crystallised Lifeforce', '狂野紫晶命能', '狂野結晶命能']
  },
  {
    src: getRealCraftingIconSrc('resource:harvest:vivid-crystallised-lifeforce'),
    defaultLabel: '活性黄晶命能',
    aliases: ['vivid-lifeforce', 'vivid-crystallised-lifeforce', 'Vivid Crystallised Lifeforce', '活性黄晶命能', '生機結晶命能']
  },
  {
    src: getRealCraftingIconSrc('resource:harvest:primal-crystallised-lifeforce'),
    defaultLabel: '原始蓝晶命能',
    aliases: ['primal-lifeforce', 'primal-crystallised-lifeforce', 'Primal Crystallised Lifeforce', '原始蓝晶命能', '原始結晶命能']
  },
  {
    src: getRealCraftingIconSrc('resource:harvest:sacred-crystallised-lifeforce'),
    defaultLabel: '神圣白晶命能',
    aliases: ['sacred-lifeforce', 'sacred-crystallised-lifeforce', 'Sacred Crystallised Lifeforce', '神圣白晶命能', '神聖結晶命能']
  },
  {
    src: MATERIAL_ICONS['resource:harvest:crystallised-rancour'] || '',
    defaultLabel: '结晶怨恨',
    aliases: ['sandswept-lifeforce', 'crystallised-rancour', 'Crystallised Rancour', '结晶怨恨', '憎恨结晶']
  },
  {
    src: MATERIAL_ICONS['resonator:primitive'] || '',
    defaultLabel: '原始混乱共振器',
    aliases: ['primitive-chaotic-resonator', 'Primitive Chaotic Resonator', '原始混乱共振器', '原始混沌共振器']
  },
  {
    src: MATERIAL_ICONS['resonator:potent'] || '',
    defaultLabel: '强能混乱共振器',
    aliases: ['potent-chaotic-resonator', 'Potent Chaotic Resonator', '强能混乱共振器', '強效混沌共振器']
  },
  {
    src: MATERIAL_ICONS['resonator:powerful'] || '',
    defaultLabel: '巨能混乱共振器',
    aliases: ['powerful-chaotic-resonator', 'Powerful Chaotic Resonator', '巨能混乱共振器', '強力混沌共振器']
  },
  {
    src: MATERIAL_ICONS['resonator:prime'] || '',
    defaultLabel: '威能混乱共振器',
    aliases: ['prime-chaotic-resonator', 'Prime Chaotic Resonator', '威能混乱共振器', '終極混沌共振器']
  }
]

const ICON_LOOKUP = new Map()
const DEFAULT_LABEL_LOOKUP = new Map()
const UNIQUE_ASSET_URLS = new Set()

function registerCurrencyEntry(src, aliases, defaultLabel = '') {
  if (!src) return
  UNIQUE_ASSET_URLS.add(src)
  for (const alias of aliases) {
    const key = normalizeCurrencyKey(alias)
    if (!key) continue
    if (!ICON_LOOKUP.has(key)) ICON_LOOKUP.set(key, src)
    if (defaultLabel && !DEFAULT_LABEL_LOOKUP.has(key)) {
      DEFAULT_LABEL_LOOKUP.set(key, defaultLabel)
    }
  }
}

for (const entry of CORE_CURRENCY_ENTRIES) {
  registerCurrencyEntry(entry.src, entry.aliases, entry.defaultLabel)
}

// 自动注册 MATERIAL_ICONS 中的全部化石 (25) 与精华 (105)，使本地全部 217 个官方通货/材料图标均可命中
for (const [resourceId, src] of Object.entries(MATERIAL_ICONS)) {
  if (!src) continue
  if (resourceId.startsWith('fossil:')) {
    const slug = resourceId.slice('fossil:'.length)
    registerCurrencyEntry(src, [`${slug}-fossil`, `${slug} fossil`])
  } else if (resourceId.startsWith('essence:')) {
    const rawName = resourceId.slice('essence:'.length)
    const tradeId = rawName.toLowerCase().replace(/_/g, '-')
    const englishName = rawName.replace(/_/g, ' ')
    registerCurrencyEntry(src, [tradeId, englishName])
  }
}

export const PRICE_CURRENCY_ICON_ASSET_COUNT = UNIQUE_ASSET_URLS.size
export const PRICE_CURRENCY_ICON_URLS = Object.freeze([...UNIQUE_ASSET_URLS])

export function resolvePriceCurrencyDefaultLabel(currency) {
  const key = normalizeCurrencyKey(currency)
  if (!key) return ''
  return DEFAULT_LABEL_LOOKUP.get(key) || ''
}

export function resolvePriceCurrencyIcon(currency, currencyLabel = '') {
  const currencyKey = normalizeCurrencyKey(currency)
  if (currencyKey && ICON_LOOKUP.has(currencyKey)) {
    return ICON_LOOKUP.get(currencyKey)
  }
  const labelKey = normalizeCurrencyKey(currencyLabel)
  if (labelKey && ICON_LOOKUP.has(labelKey)) {
    return ICON_LOOKUP.get(labelKey)
  }
  return ''
}

export function formatPriceAmount(amount) {
  if (amount == null || amount === '') return ''
  const num = Number(amount)
  if (!Number.isFinite(num) || num <= 0) return ''
  if (Number.isInteger(num)) return String(num)
  return String(Number(num.toFixed(4)))
}

export function resolvePriceDisplay({
  amount,
  currency = '',
  currencyLabel = '',
  resolvedLabel = '',
  failedIconSrcs = null
} = {}) {
  const amountText = formatPriceAmount(amount)
  const currencyName = String(
    resolvedLabel
    || currencyLabel
    || resolvePriceCurrencyDefaultLabel(currency)
    || currency
    || ''
  ).trim()

  if (!amountText) {
    const fallbackText = currencyName ? `— ${currencyName}` : '—'
    return {
      hasIcon: false,
      amountText: '—',
      currencyName,
      iconSrc: '',
      title: currencyName ? `未标价（${currencyName}）` : '未标价',
      fallbackText
    }
  }

  const fullText = currencyName ? `${amountText} ${currencyName}` : amountText
  const iconSrc = resolvePriceCurrencyIcon(currency, currencyLabel || currencyName)
  const isFailed = Boolean(iconSrc && failedIconSrcs && failedIconSrcs.has(iconSrc))
  const hasIcon = Boolean(iconSrc && !isFailed)

  return {
    hasIcon,
    amountText,
    currencyName: currencyName || String(currency || '').trim(),
    iconSrc: hasIcon ? iconSrc : '',
    title: fullText,
    fallbackText: fullText
  }
}
