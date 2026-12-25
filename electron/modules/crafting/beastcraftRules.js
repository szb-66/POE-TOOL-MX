import { CRAFTING_SEASON_BASELINE } from '../../../shared/seasonBaseline.js'

export const BEASTCRAFT_RULESET = Object.freeze({ game: CRAFTING_SEASON_BASELINE.game, patch: CRAFTING_SEASON_BASELINE.patch, locale: CRAFTING_SEASON_BASELINE.locale })

export const BEAST_DISPLAY_NAMES = Object.freeze({
  'Farric Wolf Alpha': '大地狼首领',
  'Farric Lynx Alpha': '大地山猫首领',
  'Fenumal Devourer': '暗夜吞噬者',
  'Saqawine Blood Viper': '天空血毒蛇',
  'Farric Goliath': '大地巨兽',
  'Fenumal Queen': '暗夜女皇',
  'Craicic Watcher': '深海守望者',
  'Fenumal Scrabbler': '暗夜掘地虫',
  'Craicic Maw': '深海巨口',
  'Wild Bristle Matron': '荒野鬃毛母兽',
  'Farrul, First of the Plains': '大地之初·法瑞尔',
  'Saqawal, First of the Sky': '天空之初·萨奇沃',
  'Craiceann, First of the Deep': '深海之初·克莱森',
  'Fenumus, First of the Night': '暗夜之初·菲努姆斯',
  'The Black Mórrígan': '黑羽莫尔根',
  'Craicic Chimeral': '深海奇美拉',
  Imprint: '魔法物品拓印',
  'Craicic Shield Crab': '深海盾蟹',
  'Craicic Sand Spitter': '深海吐沙蟹'
})

function beastResourceSlug(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function beastRecipeCosts(recipe) {
  if (!recipe?.supported) return []
  const entries = []
  if (recipe.beast) {
    entries.push({
      resourceId: `beast:${beastResourceSlug(recipe.beast)}`,
      resourceName: BEAST_DISPLAY_NAMES[recipe.beast] || recipe.beast,
      amount: 1
    })
  }
  if (recipe.secondaryBeast) {
    entries.push({
      resourceId: `beast:${beastResourceSlug(recipe.secondaryBeast)}`,
      resourceName: BEAST_DISPLAY_NAMES[recipe.secondaryBeast] || recipe.secondaryBeast,
      amount: 1
    })
  }
  return entries
}

export const BEAST_INFLUENCE_RECIPES = Object.freeze([
  ['shaper', '塑界者', 'Fenumal Devourer'],
  ['elder', '裂界者', 'Saqawine Blood Viper'],
  ['crusader', '圣战', 'Farric Goliath'],
  ['redeemer', '救赎者', 'Fenumal Queen'],
  ['hunter', '狩猎者', 'Craicic Watcher'],
  ['warlord', '督军', 'Fenumal Scrabbler']
].map(([influence, label, beast]) => ({
  id: `add-${influence}-mod`, influence, label, beast, secondaryBeast: 'Craicic Maw',
  name: `向${label}物品添加一条随机词缀`, category: 'influence', supported: true,
  effect: `向${label}稀有物品随机添加一条合法词缀（等同普通崇高石，从常规与势力词池抽取，不保证必出势力词缀）`
})))

const ASPECTS = [
  ['cat', '猫之势', 'Farrul, First of the Plains'],
  ['avian', '鸟之势', 'Saqawal, First of the Sky'],
  ['crab', '蟹之势', 'Craiceann, First of the Deep'],
  ['spider', '蛛之势', 'Fenumus, First of the Night']
]

export const BEAST_ASPECT_RECIPES = Object.freeze(ASPECTS.flatMap(([aspect, label, beast]) => [20, 30].map((level) => ({
  id: `aspect-${aspect}-${level}`, aspect, label, level, beast,
  secondaryBeast: level === 30 ? 'The Black Mórrígan' : '',
  name: `添加 ${level} 级${label}`, category: 'aspect', supported: true,
  effect: `获得 ${level} 级的主动技能${label}`
}))))

const EXECUTABLE_RECIPES = [
  { id: 'add-prefix-remove-suffix', name: '添加前缀，移除随机后缀', category: 'affix', beast: 'Farric Wolf Alpha', supported: true },
  { id: 'add-suffix-remove-prefix', name: '添加后缀，移除随机前缀', category: 'affix', beast: 'Farric Lynx Alpha', supported: true },
  ...BEAST_INFLUENCE_RECIPES,
  { id: 'add-random-meta', name: '添加随机工艺元词缀', category: 'meta', beast: 'Wild Bristle Matron', supported: true },
  ...BEAST_ASPECT_RECIPES,
  { id: 'create-imprint', name: '创建魔法物品拓印', category: 'state', beast: 'Craicic Chimeral', supported: true },
  { id: 'restore-imprint', name: '使用拓印恢复原物品', category: 'state', beast: 'Imprint', supported: true },
  { id: 'apply-hinekora-lock', name: '对魔法物品应用希内科拉之锁', category: 'state', beast: 'Craicic Chimeral', secondaryBeast: 'The Black Mórrígan', supported: true },
  { id: 'maximum-sockets', name: '改为最大插槽数', category: 'socket', beast: 'Craicic Shield Crab', secondaryBeast: 'The Black Mórrígan', supported: true, effect: '把物品改为当前底材和物品等级允许的最大插槽数' },
  { id: 'maximum-links', name: '改为最大连接数', category: 'socket', beast: 'Craicic Sand Spitter', secondaryBeast: 'The Black Mórrígan', supported: true, effect: '把物品现有的全部插槽连接起来' }
].map((entry) => ({ ...entry, cost: beastRecipeCosts(entry) }))

const UNSUPPORTED_RECIPES = [
  { id: 'fracture-talisman-one', name: '破裂稀有魔符的一条随机词缀', category: 'unsupported', beast: 'Fenumal Plagued Arachnid', unsupportedReason: '3.29 已移除二分物品配方；替代配方只作用于至少 4 条词缀的稀有魔符，而当前模拟器不支持魔符底材' },
  { id: 'fracture-talisman-two', name: '破裂稀有魔符的两条随机词缀', category: 'unsupported', beast: 'Fenumal Plagued Arachnid', secondaryBeast: 'The Black Mórrígan', unsupportedReason: '3.29 已移除三分物品配方；替代配方只作用于至少 6 条词缀的稀有魔符，而当前模拟器不支持魔符底材' },
  { id: 'reroll-synthesis-implicit', name: '重骰一条综合隐式', category: 'unsupported', beast: 'Vivid Vulture', unsupportedReason: '当前数据快照没有综合隐式结果池，无法准确重骰' },
  { id: 'transform-talisman', name: '将项链转化为护符', category: 'unsupported', beast: 'Farric Frost Hellion Alpha', unsupportedReason: '当前状态模型没有护符底材与护符隐式结果池' },
  { id: 'reroll-watchers-eye', name: '重骰守望之眼词缀', category: 'unsupported', beast: 'Wild Hellion Alpha', unsupportedReason: '当前模拟器不支持传奇珠宝及守望之眼专用词缀池' }
].map((entry) => ({ ...entry, supported: false, cost: [] }))

export const BEASTCRAFT_RECIPES = Object.freeze([...EXECUTABLE_RECIPES, ...UNSUPPORTED_RECIPES])

export function createAspectAffix(recipe) {
  if (!recipe || recipe.category !== 'aspect') throw new TypeError('需要有效的势技能配方')
  const id = `beast-aspect:${recipe.aspect}:${recipe.level}`
  return {
    goalId: id, modifierId: id, optionId: null, tierId: id,
    groupId: 'beast-aspect', source: 'beast', sourceItemId: recipe.id,
    sourceItemName: recipe.name, fractured: false, veiled: false,
    affixType: 'suffix', name: recipe.label, tierName: `等级 ${recipe.level}`,
    text: recipe.effect, rolledText: recipe.effect, valueRanges: [], rolledValues: [],
    displayTags: [{ id: 'aspect', label: '势技能' }], weight: 0, metaCraft: false
  }
}

export function beastRecipeView(recipe, unavailableReason = '') {
  return {
    ...recipe,
    cost: structuredClone(recipe.cost ?? beastRecipeCosts(recipe)),
    ruleset: BEASTCRAFT_RULESET,
    requirements: recipe.supported ? '按当前装备状态与配方规则判定' : '当前版本仅提供规则说明',
    description: recipe.effect || recipe.name,
    consequences: recipe.unsupportedReason || recipe.effect || recipe.name,
    canApply: recipe.supported && !unavailableReason,
    unavailableReason: unavailableReason || recipe.unsupportedReason || ''
  }
}
