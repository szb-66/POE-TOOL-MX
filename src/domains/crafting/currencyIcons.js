import { MATERIAL_ICONS } from './materialIcons.js'

// Currency icons, fallback SVG badges, and fixed game-style stash layout groups.
// All PNG assets use static `new URL(..., import.meta.url).href` so Vite bundles them cleanly
// and Node ESM tests can import this module without a custom asset loader.

const PNG_URLS = Object.freeze({
  transmutation: new URL('../../assets/images/crafting-currency/transmutation.png', import.meta.url).href,
  alteration: new URL('../../assets/images/crafting-currency/alteration.png', import.meta.url).href,
  augmentation: new URL('../../assets/images/crafting-currency/augmentation.png', import.meta.url).href,
  regal: new URL('../../assets/images/crafting-currency/regal.png', import.meta.url).href,
  alchemy: new URL('../../assets/images/crafting-currency/alchemy.png', import.meta.url).href,
  chaos: new URL('../../assets/images/crafting-currency/chaos.png', import.meta.url).href,
  scouring: new URL('../../assets/images/crafting-currency/scouring.png', import.meta.url).href,
  exalted: new URL('../../assets/images/crafting-currency/exalted.png', import.meta.url).href,
  annulment: new URL('../../assets/images/crafting-currency/orb-of-annulment.png', import.meta.url).href,
  divine: new URL('../../assets/images/crafting-currency/divine-orb.png', import.meta.url).href,
  fracturing: new URL('../../assets/images/crafting-currency/fracturing-orb.png', import.meta.url).href,
  whetstone: new URL('../../assets/images/crafting-currency/blacksmiths-whetstone.png', import.meta.url).href,
  scrap: new URL('../../assets/images/crafting-currency/armourers-scrap.png', import.meta.url).href,
  blessed: new URL('../../assets/images/crafting-currency/blessed-orb.png', import.meta.url).href,
  sacred: new URL('../../assets/images/crafting-currency/sacred-orb.png', import.meta.url).href,
  jewellers: new URL('../../assets/images/crafting-currency/jewellers.png', import.meta.url).href,
  chromatic: new URL('../../assets/images/crafting-currency/chromic.png', import.meta.url).href,
  fusing: new URL('../../assets/images/crafting-currency/fusing.png', import.meta.url).href,
  vaal: new URL('../../assets/images/crafting-currency/vaal.png', import.meta.url).href,
  mirror: new URL('../../assets/images/crafting-currency/mirror-of-kalandra.png', import.meta.url).href,
  lesserEmber: new URL('../../assets/images/crafting-currency/lesser-eldritch-ember.png', import.meta.url).href,
  greaterEmber: new URL('../../assets/images/crafting-currency/greater-eldritch-ember.png', import.meta.url).href,
  grandEmber: new URL('../../assets/images/crafting-currency/grand-eldritch-ember.png', import.meta.url).href,
  exceptionalEmber: new URL('../../assets/images/crafting-currency/exceptional-eldritch-ember.png', import.meta.url).href,
  lesserIchor: new URL('../../assets/images/crafting-currency/lesser-eldritch-ichor.png', import.meta.url).href,
  greaterIchor: new URL('../../assets/images/crafting-currency/greater-eldritch-ichor.png', import.meta.url).href,
  grandIchor: new URL('../../assets/images/crafting-currency/grand-eldritch-ichor.png', import.meta.url).href,
  exceptionalIchor: new URL('../../assets/images/crafting-currency/exceptional-eldritch-ichor.png', import.meta.url).href,
  veiledExalted: new URL('../../assets/images/crafting-currency/veiled-exalted-orb.png', import.meta.url).href
})

function buildOrbSvg({ accent, secondary, glyph, shape = 'orb' }) {
  const sec = secondary || accent
  const inner = shape === 'diamond'
    ? `<polygon points="24,4 44,24 24,44 4,24" fill="url(#g)" stroke="${accent}" stroke-width="2.2"/>`
    : shape === 'hex'
      ? `<polygon points="24,4 41,14 41,34 24,44 7,34 7,14" fill="url(#g)" stroke="${accent}" stroke-width="2.2"/>`
      : shape === 'split'
        ? `<circle cx="24" cy="24" r="19" fill="#17171c" stroke="${accent}" stroke-width="2.2"/>`
          + `<path d="M24,5 A19,19 0 0,0 24,43 Z" fill="${accent}" fill-opacity="0.32"/>`
          + `<path d="M24,5 A19,19 0 0,1 24,43 Z" fill="${sec}" fill-opacity="0.32"/>`
        : `<circle cx="24" cy="24" r="19" fill="url(#g)" stroke="${accent}" stroke-width="2.2"/>`
          + `<circle cx="24" cy="24" r="14.5" fill="none" stroke="${sec}" stroke-opacity="0.45" stroke-width="1.2"/>`

  const fontSize = glyph.length > 1 ? 13 : 17
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">`
    + `<defs><radialGradient id="g" cx="35%" cy="30%" r="70%"><stop offset="0%" stop-color="${sec}" stop-opacity="0.45"/><stop offset="70%" stop-color="#18181f" stop-opacity="0.95"/><stop offset="100%" stop-color="#0d0d12"/></radialGradient></defs>`
    + inner
    + `<text x="24" y="25" text-anchor="middle" dominant-baseline="central" fill="#f4efe6" font-family="'Microsoft YaHei', sans-serif" font-weight="700" font-size="${fontSize}">${glyph}</text>`
    + `</svg>`
}

function toDataUri(svg) {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

function defineIcon(id, { src = null, shortLabel, badgeText, accent, secondary = null, bg, border, tier, shape = 'orb' }) {
  src ??= MATERIAL_ICONS[id]
  const svg = src ? null : buildOrbSvg({ accent, secondary, glyph: badgeText, shape })
  const fallbackSrc = svg ? toDataUri(svg) : src
  return Object.freeze({
    id,
    src,
    svg,
    fallbackSrc,
    shortLabel,
    badgeText,
    accent,
    bg: bg || `${accent}1f`,
    border: border || `${accent}66`,
    tier
  })
}

const RAW_ICONS = [
  // Core affix currencies
  defineIcon('currency:transmutation', { src: PNG_URLS.transmutation, shortLabel: '蜕变', badgeText: '蜕', accent: '#6fa4e8', tier: 'core' }),
  defineIcon('currency:alteration', { src: PNG_URLS.alteration, shortLabel: '改造', badgeText: '改', accent: '#79b2f5', tier: 'core' }),
  defineIcon('currency:augmentation', { src: PNG_URLS.augmentation, shortLabel: '增幅', badgeText: '增', accent: '#62a0e0', tier: 'core' }),
  defineIcon('currency:regal', { src: PNG_URLS.regal, shortLabel: '富豪', badgeText: '富', accent: '#d9b563', tier: 'core' }),
  defineIcon('currency:alchemy', { src: PNG_URLS.alchemy, shortLabel: '点金', badgeText: '金', accent: '#e0b85a', tier: 'core' }),
  defineIcon('currency:chaos', { src: PNG_URLS.chaos, shortLabel: '混沌', badgeText: '混', accent: '#cfa65c', tier: 'core' }),
  defineIcon('currency:scouring', { src: PNG_URLS.scouring, shortLabel: '重铸', badgeText: '重', accent: '#9ba6b5', tier: 'core' }),
  defineIcon('currency:exalted', { src: PNG_URLS.exalted, shortLabel: '崇高', badgeText: '崇', accent: '#e5c16c', tier: 'core' }),
  defineIcon('currency:annulment', { src: PNG_URLS.annulment, shortLabel: '剥离', badgeText: '剥', accent: '#c9a67d', tier: 'core' }),
  defineIcon('currency:divine', { src: PNG_URLS.divine, shortLabel: '神圣', badgeText: '神', accent: '#f0cf7b', tier: 'core' }),
  defineIcon('currency:fracturing', { src: PNG_URLS.fracturing, shortLabel: '破溃', badgeText: '破', accent: '#d6a554', tier: 'core' }),

  // Quality, base & sockets
  defineIcon('currency:blacksmith-whetstone', { src: PNG_URLS.whetstone, shortLabel: '磨刀石', badgeText: '磨', accent: '#a8b0ba', tier: 'quality' }),
  defineIcon('currency:armourers-scrap', { src: PNG_URLS.scrap, shortLabel: '护甲片', badgeText: '甲', accent: '#a4aeb8', tier: 'quality' }),
  defineIcon('currency:blessed', { src: PNG_URLS.blessed, shortLabel: '祝福', badgeText: '祝', accent: '#c7b88b', tier: 'quality' }),
  defineIcon('currency:sacred', { src: PNG_URLS.sacred, shortLabel: '圣玉', badgeText: '圣', accent: '#d8c593', tier: 'quality' }),
  defineIcon('currency:jewellers', { src: PNG_URLS.jewellers, shortLabel: '工匠', badgeText: '匠', accent: '#b8aa91', tier: 'quality' }),
  defineIcon('currency:chromatic', { src: PNG_URLS.chromatic, shortLabel: '幻色', badgeText: '幻', accent: '#8db7d8', tier: 'quality' }),
  defineIcon('currency:fusing', { src: PNG_URLS.fusing, shortLabel: '链接', badgeText: '链', accent: '#bda77e', tier: 'quality' }),

  // Special & corruption
  defineIcon('currency:vaal', { src: PNG_URLS.vaal, shortLabel: '瓦尔', badgeText: '瓦', accent: '#d9534f', tier: 'special' }),
  defineIcon('currency:hinekora-lock', { shortLabel: '希锁', badgeText: '锁', accent: '#c792ea', secondary: '#e8c26b', tier: 'special', shape: 'diamond' }),
  defineIcon('currency:mirror-of-kalandra', { src: PNG_URLS.mirror, shortLabel: '镜子', badgeText: '镜', accent: '#9fd8f5', tier: 'special' }),

  // Catalysts (12 regular + 1 tainted)
  defineIcon('currency:catalyst-abrasive', { shortLabel: '研磨', badgeText: '攻', accent: '#e07a5f', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-accelerating', { shortLabel: '加速', badgeText: '速', accent: '#4ecdc4', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-fertile', { shortLabel: '丰沃', badgeText: '生', accent: '#e05a6d', secondary: '#5588e0', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-imbued', { shortLabel: '灌注', badgeText: '法', accent: '#9d7ce6', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-intrinsic', { shortLabel: '内在', badgeText: '属', accent: '#e2b25c', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-noxious', { shortLabel: '有害', badgeText: '混', accent: '#a86bd4', secondary: '#8b9964', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-prismatic', { shortLabel: '棱光', badgeText: '抗', accent: '#56c2d6', secondary: '#e5c16c', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-tempering', { shortLabel: '回火', badgeText: '防', accent: '#78a2cc', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-turbulent', { shortLabel: '猛烈', badgeText: '元', accent: '#f08c4b', secondary: '#57b5e6', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-unstable', { shortLabel: '不稳定', badgeText: '暴', accent: '#f2cc59', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-sinistral', { shortLabel: '左旋', badgeText: '前', accent: '#738be6', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-dextral', { shortLabel: '右旋', badgeText: '后', accent: '#d97598', tier: 'catalyst', shape: 'hex' }),
  defineIcon('currency:catalyst-tainted', { shortLabel: '污催化', badgeText: '污', accent: '#c94141', secondary: '#7a2222', tier: 'tainted', shape: 'hex' }),

  // Tainted currencies (8 supported)
  defineIcon('currency:tainted-chromatic', { shortLabel: '污幻色', badgeText: '污幻', accent: '#cc4b4b', secondary: '#6895c7', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-jewellers', { shortLabel: '污工匠', badgeText: '污匠', accent: '#c74a4a', secondary: '#b38b5c', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-fusing', { shortLabel: '污链结', badgeText: '污链', accent: '#cf4848', secondary: '#c7a46b', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-armourers-scrap', { shortLabel: '污护甲', badgeText: '污甲', accent: '#bd4646', secondary: '#96a0ab', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-blacksmith-whetstone', { shortLabel: '污磨刀', badgeText: '污磨', accent: '#bd4646', secondary: '#a4adb8', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-exalted', { shortLabel: '污崇高', badgeText: '污崇', accent: '#d64545', secondary: '#e3bd68', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-chaos', { shortLabel: '污混沌', badgeText: '污混', accent: '#c94040', secondary: '#cc9c54', tier: 'tainted', shape: 'orb' }),
  defineIcon('currency:tainted-divine-teardrop', { shortLabel: '污神泪', badgeText: '神泪', accent: '#db5252', secondary: '#f0cf7b', tier: 'tainted', shape: 'diamond' }),

  // Eldritch currencies
  defineIcon('eldritch:lesser-eldritch-ember', { src: PNG_URLS.lesserEmber, shortLabel: '次级余烬', badgeText: '焚1', accent: '#e2844c', tier: 'eldritch' }),
  defineIcon('eldritch:greater-eldritch-ember', { src: PNG_URLS.greaterEmber, shortLabel: '高级余烬', badgeText: '焚2', accent: '#e87638', tier: 'eldritch' }),
  defineIcon('eldritch:grand-eldritch-ember', { src: PNG_URLS.grandEmber, shortLabel: '上级余烬', badgeText: '焚3', accent: '#f06724', tier: 'eldritch' }),
  defineIcon('eldritch:exceptional-eldritch-ember', { src: PNG_URLS.exceptionalEmber, shortLabel: '卓越余烬', badgeText: '焚4', accent: '#ff5c1a', tier: 'eldritch' }),
  defineIcon('eldritch:lesser-eldritch-ichor', { src: PNG_URLS.lesserIchor, shortLabel: '次级溶液', badgeText: '灭1', accent: '#629ce0', tier: 'eldritch' }),
  defineIcon('eldritch:greater-eldritch-ichor', { src: PNG_URLS.greaterIchor, shortLabel: '高级溶液', badgeText: '灭2', accent: '#4d8fe0', tier: 'eldritch' }),
  defineIcon('eldritch:grand-eldritch-ichor', { src: PNG_URLS.grandIchor, shortLabel: '上级溶液', badgeText: '灭3', accent: '#3680e0', tier: 'eldritch' }),
  defineIcon('eldritch:exceptional-eldritch-ichor', { src: PNG_URLS.exceptionalIchor, shortLabel: '卓越溶液', badgeText: '灭4', accent: '#2473eb', tier: 'eldritch' }),
  defineIcon('eldritch:chaos', { shortLabel: '古灵混沌', badgeText: '古混', accent: '#e08346', secondary: '#4d8fe0', tier: 'eldritch', shape: 'split' }),
  defineIcon('eldritch:exalted', { shortLabel: '古灵崇高', badgeText: '古崇', accent: '#e59a4e', secondary: '#5596e6', tier: 'eldritch', shape: 'split' }),
  defineIcon('eldritch:annulment', { shortLabel: '古灵无效', badgeText: '古剥', accent: '#d97a4a', secondary: '#6098db', tier: 'eldritch', shape: 'split' }),
  defineIcon('eldritch:conflict', { shortLabel: '冲突石', badgeText: '冲突', accent: '#eb6c34', secondary: '#3e8ae6', tier: 'eldritch', shape: 'split' }),

  // Influence currencies (4 conquerors + dominance + awakener)
  defineIcon('influence:crusader-exalted', { shortLabel: '圣战崇高', badgeText: '圣战', accent: '#5a8ef0', secondary: '#99bfff', tier: 'influence', shape: 'diamond' }),
  defineIcon('influence:redeemer-exalted', { shortLabel: '救赎崇高', badgeText: '救赎', accent: '#5cc7de', secondary: '#a8ebfa', tier: 'influence', shape: 'diamond' }),
  defineIcon('influence:hunter-exalted', { shortLabel: '狩猎崇高', badgeText: '狩猎', accent: '#4dbf7a', secondary: '#8ce6ae', tier: 'influence', shape: 'diamond' }),
  defineIcon('influence:warlord-exalted', { shortLabel: '督军崇高', badgeText: '督军', accent: '#e05848', secondary: '#f59c8c', tier: 'influence', shape: 'diamond' }),
  defineIcon('influence:orb-of-dominance', { shortLabel: '统御宝珠', badgeText: '统御', accent: '#b37cf0', secondary: '#e8c468', tier: 'influence', shape: 'diamond' }),
  defineIcon('influence:awakeners-orb', { shortLabel: '觉醒之石', badgeText: '觉醒', accent: '#e0b058', secondary: '#7e63c4', tier: 'influence', shape: 'diamond' }),

  // Veiled currencies
  defineIcon('veiled:exalted', { src: PNG_URLS.veiledExalted, shortLabel: '加密崇高', badgeText: '密崇', accent: '#6bc49c', tier: 'veiled' }),
  defineIcon('veiled:chaos', { shortLabel: '加密混沌', badgeText: '密混', accent: '#5cb892', secondary: '#9d7ce6', tier: 'veiled', shape: 'orb' }),

  // 3.30.0 Core Foulborn currencies
  defineIcon('currency:foulborn-augmentation', { shortLabel: '秽生增幅', badgeText: '秽增', accent: '#b07cf0', secondary: '#62a0e0', tier: 'foulborn', shape: 'orb' }),
  defineIcon('currency:foulborn-regal', { shortLabel: '秽生富豪', badgeText: '秽富', accent: '#c58af5', secondary: '#d9b563', tier: 'foulborn', shape: 'orb' }),
  defineIcon('currency:foulborn-exalted', { shortLabel: '秽生崇高', badgeText: '秽崇', accent: '#d896ff', secondary: '#f0cf7b', tier: 'foulborn', shape: 'orb' }),

  // Harvest Lifeforce & Key Beasts
  defineIcon('resource:harvest:wild-crystallised-lifeforce', { shortLabel: '紫晶命能', badgeText: '紫命', accent: '#b967e8', tier: 'harvest', shape: 'diamond' }),
  defineIcon('resource:harvest:vivid-crystallised-lifeforce', { shortLabel: '黄晶命能', badgeText: '黄命', accent: '#e5c158', tier: 'harvest', shape: 'diamond' }),
  defineIcon('resource:harvest:primal-crystallised-lifeforce', { shortLabel: '蓝晶命能', badgeText: '蓝命', accent: '#5ba8f0', tier: 'harvest', shape: 'diamond' }),
  defineIcon('resource:harvest:sacred-crystallised-lifeforce', { shortLabel: '白晶命能', badgeText: '白命', accent: '#e8e6df', secondary: '#d8c593', tier: 'harvest', shape: 'diamond' }),
  defineIcon('beast:wild-bristle-matron', { shortLabel: '鬃毛母兽', badgeText: '母兽', accent: '#d97a54', secondary: '#8c4b32', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:craicic-chimeral', { shortLabel: '奇美拉', badgeText: '拓印', accent: '#58b2dc', secondary: '#2f6d94', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:farric-wolf-alpha', { shortLabel: '大地狼王', badgeText: '加前', accent: '#c98a4b', secondary: '#6e4720', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:farric-lynx-alpha', { shortLabel: '山猫首领', badgeText: '加后', accent: '#b8944f', secondary: '#665024', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:farrul-first-of-the-plains', { shortLabel: '法瑞尔', badgeText: '猫势', accent: '#e0a24a', secondary: '#7a4b16', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:fenumus-first-of-the-night', { shortLabel: '费努姆斯', badgeText: '蛛势', accent: '#8e6bd6', secondary: '#3e276b', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:saqawal-first-of-the-sky', { shortLabel: '萨卡瓦尔', badgeText: '鸟势', accent: '#56b8d8', secondary: '#1f5a75', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:craiceann-first-of-the-deep', { shortLabel: '克莱森', badgeText: '蟹势', accent: '#d86654', secondary: '#6e281d', tier: 'beast', shape: 'hex' }),
  defineIcon('beast:the-black-morrigan', { shortLabel: '黑羽莫尔根', badgeText: '黑羽', accent: '#a855c7', secondary: '#2f1a42', tier: 'beast', shape: 'hex' }),
  defineIcon('resource:recombinator:gold', { shortLabel: '君锋镇金币', badgeText: '金币', accent: '#d9a441', secondary: '#7a5618', tier: 'core', shape: 'orb' }),
  defineIcon('resource:recombinator:dust', { shortLabel: '奇术之尘', badgeText: '粉尘', accent: '#9d7ce6', secondary: '#45327a', tier: 'core', shape: 'diamond' }),
  defineIcon('base:equipment', { shortLabel: '装备底材', badgeText: '底材', accent: '#d4a64a', secondary: '#5e4a22', tier: 'core', shape: 'diamond' })
]

export const CURRENCY_ICON_MAP = Object.freeze(
  Object.fromEntries(RAW_ICONS.map((icon) => [icon.id, icon]))
)

const RESOURCE_ID_ALIASES = Object.freeze({
  // The two bench datasets hash localized currency names independently.
  'resource:5ddaf6a3dcaa559d': 'currency:chaos',
  'resource:d92e84565dae3e23': 'currency:alteration',
  'resource:76129213dcb5ccbc': 'currency:transmutation',
  'resource:e5b656bc1015b2f7': 'currency:augmentation',
  'resource:8e9f01e437cb1ad7': 'currency:alchemy',
  'resource:d41b52e35d9b3752': 'currency:regal',
  'resource:e6c9c6554fee1b28': 'currency:exalted',
  'resource:64eef14ef84f46a4': 'currency:glassblowers-bauble',
  'resource:0a9fc58dcda6292e': 'currency:vaal',
  'resource:5c1a80e2324d9a4b': 'currency:gemcutters-prism',
  'resource:039757cacbea4579': 'currency:armourers-scrap',
  'resource:3cef4ef9b3fc6870': 'currency:divine',
  'resource:5f64e2da7c137b56': 'currency:sacred',
  'resource:d16dc1077018bedd': 'currency:blessed',
  'resource:4fed9a606e2b5eb2': 'currency:chaos',
  'resource:55bb851e4f2a9839': 'currency:alteration',
  'resource:50edd63028eaeb89': 'currency:transmutation',
  'resource:7e383e30f0b1a188': 'currency:augmentation',
  'resource:32dfa4dc848b5811': 'currency:alchemy',
  'resource:fe4e8d462b8e9e42': 'currency:regal',
  'resource:f6b2ca8e7617d5f0': 'currency:exalted',
  'resource:2f89ba771b694528': 'currency:glassblowers-bauble',
  'resource:0bf6348df4546eeb': 'currency:vaal',
  'resource:e3c9373238d17c9a': 'currency:gemcutters-prism',
  'resource:dda53a2d7088d0cd': 'currency:armourers-scrap',
  'resource:78bddec5f6bdd0d2': 'currency:divine',
  'resource:6af068d84b523902': 'currency:sacred',
  'resource:213329d03864c53b': 'currency:blessed',

  'currency:veiled-exalted-orb': 'veiled:exalted',
  'currency:veiled-chaos-orb': 'veiled:chaos',
  'currency:orb-of-conflict': 'eldritch:conflict',
  'currency:eldritch-chaos': 'eldritch:chaos',
  'currency:eldritch-exalted': 'eldritch:exalted',
  'currency:eldritch-annulment': 'eldritch:annulment',
  'currency:lesser-eldritch-ember': 'eldritch:lesser-eldritch-ember',
  'currency:greater-eldritch-ember': 'eldritch:greater-eldritch-ember',
  'currency:grand-eldritch-ember': 'eldritch:grand-eldritch-ember',
  'currency:exceptional-eldritch-ember': 'eldritch:exceptional-eldritch-ember',
  'currency:lesser-eldritch-ichor': 'eldritch:lesser-eldritch-ichor',
  'currency:greater-eldritch-ichor': 'eldritch:greater-eldritch-ichor',
  'currency:grand-eldritch-ichor': 'eldritch:grand-eldritch-ichor',
  'currency:exceptional-eldritch-ichor': 'eldritch:exceptional-eldritch-ichor',
  'currency:crusader-exalted': 'influence:crusader-exalted',
  'currency:redeemer-exalted': 'influence:redeemer-exalted',
  'currency:hunter-exalted': 'influence:hunter-exalted',
  'currency:warlord-exalted': 'influence:warlord-exalted',
  'currency:orb-of-dominance': 'influence:orb-of-dominance',
  'currency:awakeners-orb': 'influence:awakeners-orb',
  'currency:blacksmiths-whetstone': 'currency:blacksmith-whetstone',
  'currency:orb-of-annulment': 'currency:annulment',
  'currency:divine-orb': 'currency:divine',
  'currency:blessed-orb': 'currency:blessed',
  'currency:sacred-orb': 'currency:sacred',
  'currency:fracturing-orb': 'currency:fracturing',
  'currency:foulborn-orb-of-augmentation': 'currency:foulborn-augmentation',
  'currency:foulborn-regal-orb': 'currency:foulborn-regal',
  'currency:foulborn-exalted-orb': 'currency:foulborn-exalted',
  'lifeforce:wild': 'resource:harvest:wild-crystallised-lifeforce',
  'lifeforce:vivid': 'resource:harvest:vivid-crystallised-lifeforce',
  'lifeforce:primal': 'resource:harvest:primal-crystallised-lifeforce',
  'lifeforce:sacred': 'resource:harvest:sacred-crystallised-lifeforce',
  'harvest:wild-lifeforce': 'resource:harvest:wild-crystallised-lifeforce',
  'harvest:vivid-lifeforce': 'resource:harvest:vivid-crystallised-lifeforce',
  'harvest:primal-lifeforce': 'resource:harvest:primal-crystallised-lifeforce',
  'beast:black-morrigan': 'beast:the-black-morrigan',
  'harvest:sacred-lifeforce': 'resource:harvest:sacred-crystallised-lifeforce'
})

export const CURRENCY_SHORT_LABELS = Object.freeze(
  Object.fromEntries(RAW_ICONS.map((icon) => [icon.id, icon.shortLabel]))
)

export const CURRENCY_LAYOUT_GROUPS = Object.freeze([
  Object.freeze({
    id: 'core-affix',
    label: '核心词缀通货',
    slots: Object.freeze([
      'currency:transmutation',
      'currency:alteration',
      'currency:augmentation',
      'currency:regal',
      'currency:alchemy',
      'currency:chaos',
      'currency:scouring',
      'currency:exalted',
      'currency:annulment',
      'currency:divine',
      'currency:fracturing'
    ])
  }),
  Object.freeze({
    id: 'quality-sockets',
    label: '品质与孔位',
    slots: Object.freeze([
      'currency:blacksmith-whetstone',
      'currency:armourers-scrap',
      'currency:blessed',
      'currency:sacred',
      'currency:jewellers',
      'currency:chromatic',
      'currency:fusing'
    ])
  }),
  Object.freeze({
    id: 'special-corrupt',
    label: '高级与腐化',
    slots: Object.freeze([
      'currency:vaal',
      'currency:hinekora-lock',
      'currency:mirror-of-kalandra'
    ])
  }),
  Object.freeze({
    id: 'catalysts',
    label: '催化剂（首饰）',
    jewelleryOnly: true,
    slots: Object.freeze([
      'currency:catalyst-abrasive',
      'currency:catalyst-accelerating',
      'currency:catalyst-fertile',
      'currency:catalyst-imbued',
      'currency:catalyst-intrinsic',
      'currency:catalyst-noxious',
      'currency:catalyst-prismatic',
      'currency:catalyst-tempering',
      'currency:catalyst-turbulent',
      'currency:catalyst-unstable',
      'currency:catalyst-sinistral',
      'currency:catalyst-dextral',
      'currency:catalyst-tainted'
    ])
  }),
  Object.freeze({
    id: 'tainted',
    label: '污秽通货（腐化 · 社区估算）',
    corruptedSection: true,
    slots: Object.freeze([
      'currency:tainted-chromatic',
      'currency:tainted-jewellers',
      'currency:tainted-fusing',
      'currency:tainted-armourers-scrap',
      'currency:tainted-blacksmith-whetstone',
      'currency:tainted-exalted',
      'currency:tainted-chaos',
      'currency:tainted-divine-teardrop'
    ])
  })
])

const UNKNOWN_ICON_CACHE = new Map()

export function getCurrencyIcon(actionId) {
  const key = String(actionId || '').trim()
  const resolved = RESOURCE_ID_ALIASES[key] || key
  if (CURRENCY_ICON_MAP[resolved]) return CURRENCY_ICON_MAP[resolved]
  if (resolved.startsWith('base:')) return CURRENCY_ICON_MAP['base:equipment']

  if (!UNKNOWN_ICON_CACHE.has(key)) {
    const label = key.split(':').pop()?.slice(0, 4) || '通货'
    UNKNOWN_ICON_CACHE.set(key, defineIcon(key || 'currency:unknown', {
      shortLabel: label,
      badgeText: label.slice(0, 2).toUpperCase(),
      accent: '#9aa4b2',
      tier: 'core',
      shape: 'orb'
    }))
  }
  return UNKNOWN_ICON_CACHE.get(key)
}

// Unknown costs (e.g. individual beasts) have no verified material image.
export function materialIconSrc(resourceId) {
  const id = RESOURCE_ID_ALIASES[resourceId] || resourceId
  if (id.startsWith('base:')) return CURRENCY_ICON_MAP['base:equipment']?.src || ''
  return CURRENCY_ICON_MAP[id]?.src || MATERIAL_ICONS[id] || ''
}
