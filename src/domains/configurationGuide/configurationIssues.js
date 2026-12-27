import { buildCraftingCurrencyPreflight, buildMapCurrencyPreflight } from '../../../shared/currencyPreflight.js'
import { CURRENCY_NAMES } from '../../utils/constants.js'
import { hasEffectiveAffixGroups } from '../../../shared/affixConfig.js'
import { hasEffectiveEldritchTargets, normalizeEldritchModule } from '../../../shared/eldritchConfig.js'
import { validateStashTabSelection } from '../../../shared/stashTabSelection.js'
import { normalizePuzzleRegionMetadata, validatePuzzleTabPoint } from '../../../shared/puzzleConfig.js'
import { currentServer } from '../../utils/serverContext.js'

export const CONFIGURATION_MODULES = Object.freeze({
  items: 'items',
  map: 'map',
  bag: 'bag',
  stashPickup: 'stash-pickup',
  junfeng: 'junfeng',
  combat: 'combat',
  mechanicRoller: 'mechanic-roller',
  shop: 'shop',
  priceCheck: 'price-check',
  puzzle: 'puzzle',
  mapTracker: 'map-tracker'
})

export const CONFIGURATION_ACTIONS = Object.freeze({
  start: 'start',
  enable: 'enable',
  potion: 'potion',
  loop: 'loop',
  portal: 'portal',
  capture: 'capture',
  analyze: 'analyze',
  border: 'border',
  autoPlace: 'auto-place',
  mapTrackerEnable: 'enable'
})

const ISSUE_STATES = new Set(['missing', 'invalid', 'suspect'])
const ISSUE_KINDS = new Set(['coordinate', 'region', 'template', 'key', 'account', 'selection', 'preset'])

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function safeId(value) {
  const normalized = text(value)
  return /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(normalized) ? normalized : ''
}

function normalizeIssueDetail(value) {
  if (!value || typeof value !== 'object') return null
  const failureCode = text(value.failureCode)
  const expected = text(value.expected)
  const actual = text(value.actual)
  if (!failureCode && !expected && !actual) return null
  return Object.freeze({
    ...(failureCode ? { failureCode } : {}),
    ...(expected ? { expected } : {}),
    ...(actual ? { actual } : {})
  })
}

export function createConfigurationIssue(value = {}) {
  const id = safeId(value.id)
  const moduleId = safeId(value.moduleId)
  const actionId = safeId(value.actionId)
  const editorId = safeId(value.editorId)
  if (!id || !moduleId || !actionId || !editorId) {
    throw new TypeError('配置问题缺少合法的 id、moduleId、actionId 或 editorId')
  }
  const detail = normalizeIssueDetail(value.detail)
  return Object.freeze({
    id,
    moduleId,
    actionId,
    kind: ISSUE_KINDS.has(value.kind) ? value.kind : 'selection',
    title: text(value.title, '需要完成配置'),
    message: text(value.message, '请完成此项配置后继续'),
    editorId,
    state: ISSUE_STATES.has(value.state) ? value.state : 'missing',
    blocking: value.blocking !== false,
    ...(detail ? { detail } : {})
  })
}

export function createConfigurationCheck(issues = [], { forcedIssues = [] } = {}) {
  const unique = new Map()
  for (const candidate of [...issues, ...forcedIssues]) {
    if (!candidate) continue
    const issue = createConfigurationIssue(candidate)
    const previous = unique.get(issue.id)
    unique.set(issue.id, previous
      ? createConfigurationIssue({ ...previous, ...issue, state: issue.state === 'suspect' ? 'suspect' : previous.state })
      : issue)
  }
  const normalized = [...unique.values()]
  const blocking = normalized.filter(issue => issue.blocking)
  return Object.freeze({
    ok: blocking.length === 0,
    isValid: blocking.length === 0,
    issues: Object.freeze(normalized),
    errors: Object.freeze(blocking.map(issue => issue.message))
  })
}

export function isConfiguredPoint(point) {
  const x = Number(point?.x)
  const y = Number(point?.y)
  return Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)
}

export function isConfiguredGrid(inventory) {
  return isConfiguredPoint(inventory?.startPos) &&
    Number.isFinite(Number(inventory?.slotSize?.w)) && Number(inventory.slotSize.w) > 0 &&
    Number.isFinite(Number(inventory?.slotSize?.h)) && Number(inventory.slotSize.h) > 0
}

function isRegion(region) {
  return Number(region?.right) > Number(region?.left) && Number(region?.bottom) > Number(region?.top)
}

function issue(moduleId, actionId, id, kind, title, message, editorId, state = 'missing') {
  return createConfigurationIssue({ id, moduleId, actionId, kind, title, message, editorId, state })
}

function formatSuspectedCurrencyMessage(label, context = null) {
  if (!context || typeof context !== 'object') return `请重新抓取${label}坐标后再重试`
  const failureCode = text(context.failureCode).toUpperCase()
  const expected = text(context.expected)
  const actual = text(context.actual)
  const reason = text(context.reason)
  if (expected || actual || failureCode === 'CURRENCY_NOT_FOUND' || failureCode === 'CURRENCY_TYPE_MISMATCH') {
    return '请先确认游戏已切到通货仓库页，再重新抓取该通货坐标'
  }
  if (reason) {
    return reason.includes('仓库页') ? reason : `${reason}；请先确认游戏已切到通货仓库页，再重新抓取该通货坐标`
  }
  return `请重新抓取${label}坐标后再重试`
}

function currencyIssue(moduleId, actionId, currency, state = 'missing', context = null) {
  const label = CURRENCY_NAMES[currency] || currency
  const detail = state === 'suspect' ? normalizeIssueDetail(context) : null
  return createConfigurationIssue({
    id: `currency.${currency}`,
    moduleId,
    actionId,
    kind: 'coordinate',
    title: `${label}坐标`,
    message: state === 'suspect'
      ? formatSuspectedCurrencyMessage(label, context)
      : `还未标记「${label}」在仓库中的位置`,
    editorId: `currency.${currency}`,
    state,
    ...(detail ? { detail } : {})
  })
}

function inventoryGridIssue(moduleId, actionId, inventory, state = 'missing') {
  if (state === 'suspect') {
    return issue(
      moduleId,
      actionId,
      'inventory.grid',
      'region',
      '背包网格',
      '疑似背包网格位置偏移或未对齐：请仅框选右侧原生 12×5（60 格）背包外框，不要包含国服左侧额外小背包或上方装备栏；窗口化移动游戏窗口后需重新框选',
      'inventory.grid',
      'suspect'
    )
  }
  const startMissing = !isConfiguredPoint(inventory?.startPos)
  const slotMissing = !Number.isFinite(Number(inventory?.slotSize?.w)) || Number(inventory.slotSize.w) <= 0 ||
    !Number.isFinite(Number(inventory?.slotSize?.h)) || Number(inventory.slotSize.h) <= 0
  const message = startMissing && slotMissing
    ? '背包首格坐标未配置，背包单格宽高未配置；请打开游戏背包后仅框选右侧原生 12×5（60 格）背包外框，勿包含国服左侧额外小背包'
    : startMissing
      ? '背包首格坐标未配置，请仅框选右侧原生 12×5（60 格）背包外框，勿包含国服左侧额外小背包'
      : '背包单格宽高未配置，请仅框选右侧原生 12×5（60 格）背包外框，勿包含国服左侧额外小背包'
  return issue(moduleId, actionId, 'inventory.grid', 'region', '背包网格', message, 'inventory.grid')
}

const TEMPLATE_OPEN_PANELS = Object.freeze({
  'stash-title': '仓库界面',
  'inventory-title': '背包界面（默认按 I）',
  'junfeng-reward-title': '君锋镇异界冒险的地图物品收获面板',
  'allflame-receiver-title': '永火接收舱界面'
})

function templateIssues(moduleId, actionId, templates = {}, definitions = []) {
  const issues = []
  for (const definition of definitions) {
    const configured = Boolean(text(templates?.[definition.template]))
    const regionValid = isRegion(templates?.[definition.region])
    if (!configured || !regionValid) {
      const panelName = TEMPLATE_OPEN_PANELS[definition.id] || '对应界面'
      issues.push(issue(
        moduleId,
        actionId,
        `template.${definition.id}`,
        'template',
        definition.label,
        !configured ? `还未配置「${definition.label}」，请先在游戏内打开${panelName}后再截取或框选` : `「${definition.label}」的识别范围无效，请打开${panelName}后重新配置`,
        `template.${definition.id}`,
        configured ? 'invalid' : 'missing'
      ))
    }
  }
  return issues
}

function stashSelectionIssues(moduleId, actionId, stashTabSelection) {
  const validation = validateStashTabSelection(stashTabSelection)
  if (validation.valid) return []
  return [issue(
    moduleId,
    actionId,
    'stash-tab.currency',
    'region',
    '通货仓库页自动选择',
    validation.error,
    'stash-tab.currency',
    validation.config.rootRegion ? 'invalid' : 'missing'
  )]
}

export function collectCraftingConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.items
  const actionId = CONFIGURATION_ACTIONS.start
  const issues = []
  const preset = context.preset

  const batchEnabled = Boolean(preset?.batchCrafting?.enabled)
  if (!batchEnabled && !isConfiguredPoint(context.itemPosition)) {
    issues.push(issue(moduleId, actionId, 'item.position', 'coordinate', '制作物品位置', '物品位置未配置，请在游戏里标记待制作装备的位置', 'item.position'))
  }
  if (!preset) {
    issues.push(issue(moduleId, actionId, 'preset.items', 'preset', '物品制作预设', '请先选择一个物品制作方案', 'preset.items'))
    return createConfigurationCheck(issues, context)
  }
  if (batchEnabled) {
    if (!isConfiguredGrid(context.inventory)) issues.push(inventoryGridIssue(moduleId, actionId, context.inventory))
    if (!preset.batchCrafting.categoryIds?.length) {
      issues.push(issue(moduleId, actionId, 'preset.items.batch-categories', 'preset', '批量物品类别', '请至少勾选一种要批量制作的背包物品类别', 'preset.items.batch-categories', 'missing'))
    } else if (context.batchSnapshot?.scanId && !context.batchSnapshotConsumed && !Number(context.batchCandidateCount || 0)) {
      issues.push(issue(moduleId, actionId, 'preset.items.batch-candidates', 'preset', '批量制作候选', '当前背包中没有符合所选类别的待制作物品，请调整类别、取消单件排除或重新扫描', 'preset.items.batch-categories', 'missing'))
    }
  }

  const affixEnabled = Boolean(preset.moduleTwo?.enabled)
  const socketEnabled = Boolean(preset.moduleThree?.enabled)
  const eldritchEnabled = Boolean(preset.moduleEldritch?.enabled)
  if (!affixEnabled && !socketEnabled && !eldritchEnabled) {
    issues.push(issue(moduleId, actionId, 'preset.items.modules', 'preset', '制作模块', '请至少开启一种制作方式（词缀、古灵隐式或插槽）', 'preset.items', 'invalid'))
  }
  if (eldritchEnabled && (affixEnabled || socketEnabled)) {
    issues.push(issue(moduleId, actionId, 'preset.items.modules', 'preset', '制作模块', '古灵隐式制作不能与显式词缀或插槽制作同时开启', 'preset.items', 'invalid'))
  }
  if (affixEnabled && !hasEffectiveAffixGroups(preset.moduleTwo)) {
    issues.push(issue(moduleId, actionId, 'preset.items.targets', 'preset', '词缀制作目标', '请至少为词缀制作设置一组有效的达标条件', 'preset.items', 'invalid'))
  }
  if (eldritchEnabled && !hasEffectiveEldritchTargets(normalizeEldritchModule(preset.moduleEldritch))) {
    issues.push(issue(moduleId, actionId, 'preset.items.targets', 'preset', '古灵隐式目标', '请至少选择一个古灵隐式目标词缀', 'preset.items', 'invalid'))
  }

  for (const currency of buildCraftingCurrencyPreflight(preset)) {
    if (!isConfiguredPoint(context.currencyPositions?.[currency])) issues.push(currencyIssue(moduleId, actionId, currency))
  }
  issues.push(...stashSelectionIssues(moduleId, actionId, context.stashTabSelection))
  return createConfigurationCheck(issues, context)
}

export function collectSpecializedCraftingConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.items
  const actionId = CONFIGURATION_ACTIONS.start
  const issues = []
  const kind = context.kind === 'harvest' ? 'harvest' : 'essence'
  const label = kind === 'essence' ? '精华制作' : '花园工艺'
  if (!isConfiguredPoint(context.itemPosition)) {
    issues.push(issue(moduleId, actionId, `${kind}.item-position`, 'coordinate', `${label}物品位置`, `还未标记${label}的待制作装备位置`, `${kind}.item-position`))
  }
  if (!isConfiguredPoint(context.actionPosition)) {
    issues.push(issue(moduleId, actionId, `${kind}.action-position`, 'coordinate', kind === 'essence' ? '目标精华位置' : '工艺按钮位置', kind === 'essence' ? '还未标记要使用的精华位置' : '还未标记花园工艺按钮的位置', `${kind}.action-position`))
  }
  if (!context.preset) {
    issues.push(issue(moduleId, actionId, `preset.${kind}`, 'preset', `${label}预设`, `请先选择一个有效的${label}方案`, `preset.${kind}`))
  } else if (!hasEffectiveAffixGroups({ enabled: true, affixGroups: context.preset.affixGroups })) {
    issues.push(issue(moduleId, actionId, `preset.${kind}.targets`, 'preset', `${label}词缀目标`, '请至少设置一组有效的达标词缀条件', `preset.${kind}`, 'invalid'))
  }
  return createConfigurationCheck(issues, context)
}

export function collectMapConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.map
  const actionId = CONFIGURATION_ACTIONS.start
  const issues = []
  const mapConfig = context.mapConfig
  if (!mapConfig || !['alchemy', 'chaos'].includes(mapConfig.method || 'alchemy')) {
    issues.push(issue(moduleId, actionId, 'preset.map', 'preset', '地图或海图预设', '请选择有效的洗图方式（点金石或混沌石）', 'preset.map', 'invalid'))
    return createConfigurationCheck(issues, context)
  }
  const targetKind = mapConfig.targetKind === 'heist' ? 'heist' : mapConfig.targetKind === 'chart' ? 'chart' : 'atlas'
  const validKeys = targetKind === 'heist'
    ? ['rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements']
    : targetKind === 'chart'
      ? ['quantity', 'rarity', 'packSize', 'deadmanSulphur']
      : ['atlasDrops', 'rarity', 'packSize', 'moreMaps', 'moreThreads', 'moreCurrency', 'quantity', 'moreScarabs']
  const match = mapConfig.match || {}
  const mandatoryStats = match.mandatoryStats || {}
  const optionalStats = match.optionalStats || {}
  const effectiveOptionalKeys = validKeys.filter(key => Boolean(optionalStats[key]?.enabled) && !mandatoryStats[key]?.enabled)
  const selectedCount = Number(match.selectedCount ?? 1)
  if (effectiveOptionalKeys.length > 0 && (!Number.isFinite(selectedCount) || selectedCount > effectiveOptionalKeys.length)) {
    issues.push(issue(
      moduleId,
      actionId,
      'preset.map.selected-count',
      'preset',
      '挑选基底包含数',
      `挑选基底包含数（${selectedCount}）大于当前可用挑选属性数（${effectiveOptionalKeys.length}），无法达标，请调低包含数或勾选更多属性`,
      'preset.map',
      'invalid'
    ))
  }
  const hasAnyActiveCondition = (
    validKeys.some(key => Boolean(mandatoryStats[key]?.enabled) || Boolean(optionalStats[key]?.enabled))
    || (Array.isArray(match.blacklist) && match.blacklist.some(t => typeof t === 'string' && t.trim()))
    || (Array.isArray(match.requiredMods) && match.requiredMods.some(t => typeof t === 'string' && t.trim()))
    || (Array.isArray(match.whitelist) && match.whitelist.some(t => typeof t === 'string' && t.trim()))
  )
  if (mapConfig.legacyQuantityCleared && !hasAnyActiveCondition) {
    issues.push(issue(
      moduleId,
      actionId,
      'preset.map.legacy-quantity',
      'preset',
      '契约蓝图筛选条件',
      '当前预设原仅配置了 3.30 已移除的「物品数量」，请先重新配置物品稀有度等筛选条件后再启动',
      'preset.map',
      'invalid'
    ))
  }
  if (!isConfiguredGrid(context.inventory)) {
    issues.push(inventoryGridIssue(moduleId, actionId, context.inventory))
  }
  for (const currency of buildMapCurrencyPreflight(mapConfig)) {
    if (!isConfiguredPoint(context.currencyPositions?.[currency])) issues.push(currencyIssue(moduleId, actionId, currency))
  }
  issues.push(...stashSelectionIssues(moduleId, actionId, context.stashTabSelection))
  return createConfigurationCheck(issues, context)
}

export function collectBagConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.bag
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = templateIssues(moduleId, actionId, context.templates, [
    { id: 'stash-title', label: '仓库标题模板', template: 'stashTitle', region: 'stashRegion' },
    { id: 'inventory-title', label: '背包标题模板', template: 'inventoryTitle', region: 'inventoryRegion' }
  ])
  if (!isConfiguredGrid(context.inventory)) {
    issues.push(inventoryGridIssue(moduleId, actionId, context.inventory))
  }
  return createConfigurationCheck(issues, context)
}

export function collectInventoryGridConfigurationIssues(context = {}) {
  const moduleId = context.moduleId || CONFIGURATION_MODULES.bag
  const actionId = context.actionId || CONFIGURATION_ACTIONS.start
  const issues = isConfiguredGrid(context.inventory)
    ? []
    : [inventoryGridIssue(moduleId, actionId, context.inventory)]
  return createConfigurationCheck(issues, context)
}

export function collectAllflameReceiverConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.puzzle
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = templateIssues(moduleId, actionId, context.templates, [
    { id: 'allflame-receiver-title', label: '永火接收舱标题模板', template: 'allflameReceiverTitle', region: 'allflameReceiverRegion' },
    { id: 'inventory-title', label: '背包标题模板', template: 'inventoryTitle', region: 'inventoryRegion' }
  ])
  if (!isConfiguredGrid(context.inventory)) {
    issues.push(inventoryGridIssue(moduleId, actionId, context.inventory))
  }
  return createConfigurationCheck(issues, context)
}

export function collectStashPickupConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.stashPickup
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = templateIssues(moduleId, actionId, context.templates, [
    { id: 'stash-title', label: '仓库标题模板', template: 'stashTitle', region: 'stashRegion' },
    { id: 'inventory-title', label: '背包标题模板', template: 'inventoryTitle', region: 'inventoryRegion' }
  ])
  if (!context.calibration?.root && !context.calibration?.folder) {
    issues.push(issue(moduleId, actionId, 'stash-grid.any', 'region', '仓库网格校准', '还未校准仓库格子范围，请先框选普通仓库页或文件夹内仓库页', 'stash-grid.any'))
  }
  return createConfigurationCheck(issues, context)
}

export function collectJunfengConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.junfeng
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = templateIssues(moduleId, actionId, context.templates, [
    { id: 'inventory-title', label: '背包标题模板', template: 'inventoryTitle', region: 'inventoryRegion' },
    { id: 'junfeng-reward-title', label: '君锋镇奖励标题模板', template: 'junfengRewardTitle', region: 'junfengRewardRegion' }
  ])
  if (!context.gridRegion) {
    issues.push(issue(moduleId, actionId, 'junfeng.grid', 'region', '君锋镇奖励网格', '请先在游戏内打开君锋镇异界冒险的地图物品收获面板，再框选下方 12×11 奖励格子区域', 'junfeng.grid'))
  }
  return createConfigurationCheck(issues, context)
}

export function collectCombatConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.combat
  const actionId = context.actionId || CONFIGURATION_ACTIONS.start
  const config = context.config || {}
  const issues = []
  const resources = [['health', '生命药剂'], ['mana', '魔力药剂']]
  const collectEnabledPotionIssues = () => {
    const enabled = resources.filter(([key]) => config.potion?.[key]?.enabled)
    for (const [key, label] of enabled) {
      if (!isConfiguredPoint(config.potion?.[key]?.point)) {
        issues.push(issue(moduleId, actionId, `combat.potion.${key}.position`, 'coordinate', `${label}检测坐标`, `还未标记「${label}」在血蓝球上的检测点`, `combat.potion.${key}.position`))
      }
      if (!Array.isArray(config.potion?.[key]?.keys) || config.potion[key].keys.length === 0) {
        issues.push(issue(moduleId, actionId, `combat.potion.${key}.keys`, 'key', `${label}按键序列`, `还未设置「${label}」要按下的药剂按键`, `combat.potion.${key}.keys`))
      }
    }
    return enabled
  }

  if (actionId === CONFIGURATION_ACTIONS.start) {
    const enabledPotions = collectEnabledPotionIssues()
    const enabledAutoFlasks = (config.autoFlask?.slots || []).filter(slot => slot?.enabled)
    const missingAutoFlaskSlot = enabledAutoFlasks.find(slot => !text(slot?.key))
    const enabledLoop = (config.loop?.items || []).filter(item => item.enabled)
    const missingLoopKey = enabledLoop.some(item => !text(item.key))
    if (!enabledPotions.length && !enabledAutoFlasks.length && !enabledLoop.length) {
      issues.push(issue(moduleId, actionId, 'combat.items', 'selection', '战斗辅助项目', '请至少开启一项被动喝药、自动喝药或主动触发', 'combat.items'))
    } else {
      if (missingAutoFlaskSlot) {
        issues.push(issue(
          moduleId,
          actionId,
          'combat.auto-flask.slots',
          'key',
          '自动喝药按键',
          `自动喝药槽位 ${Number(missingAutoFlaskSlot.index) + 1} 还未设置触发按键`,
          'combat.auto-flask'
        ))
      }
      if (missingLoopKey) {
        issues.push(issue(moduleId, actionId, 'combat.loop.items', 'key', '主动触发按键', '有已开启的主动触发项还未设置触发按键', 'combat.loop'))
      }
    }
  } else if (actionId === CONFIGURATION_ACTIONS.potion) {
    const enabled = collectEnabledPotionIssues()
    const enabledAutoFlasks = (config.autoFlask?.slots || []).filter(slot => slot?.enabled)
    const missingAutoFlaskSlot = enabledAutoFlasks.find(slot => !text(slot?.key))
    if (!enabled.length && !enabledAutoFlasks.length) {
      issues.push(issue(moduleId, actionId, 'combat.potion.resources', 'selection', '药剂检测项目', '请至少开启被动喝药或自动喝药槽位', 'combat.potion'))
    } else if (missingAutoFlaskSlot) {
      issues.push(issue(
        moduleId,
        actionId,
        'combat.auto-flask.slots',
        'key',
        '自动喝药按键',
        `自动喝药槽位 ${Number(missingAutoFlaskSlot.index) + 1} 还未设置触发按键`,
        'combat.auto-flask'
      ))
    }
  } else if (actionId === CONFIGURATION_ACTIONS.loop) {
    const enabled = (config.loop?.items || []).filter(item => item.enabled && text(item.key))
    if (!enabled.length) issues.push(issue(moduleId, actionId, 'combat.loop.items', 'key', '主动触发按键', '请至少开启一个并设置好按键的主动触发项', 'combat.loop'))
  } else if (actionId === CONFIGURATION_ACTIONS.portal) {
    if (!text(config.portal?.openKey)) issues.push(issue(moduleId, actionId, 'combat.portal.key', 'key', '回城按键', '还未设置打开回城卷轴的按键', 'combat.portal.key'))
    if (!isConfiguredPoint(config.portal?.clickPoint)) issues.push(issue(moduleId, actionId, 'combat.portal.position', 'coordinate', '回城点击位置', '还未标记点击传送门的位置', 'combat.portal.position'))
  }
  return createConfigurationCheck(issues, context)
}

function accountIssues(moduleId, actionId, context) {
  const issues = []
  const label = currentServer.label
  if (!context.authenticated) issues.push(issue(moduleId, actionId, 'account.poe-cn', 'account', `${label}账号`, `请先登录${label}官网账号`, 'account.poe-cn'))
  if (!text(context.league)) issues.push(issue(moduleId, actionId, 'account.league', 'selection', `${label}赛季`, `请先选择当前游玩的${label}赛季`, 'account.league'))
  return issues
}

export function collectShopConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.shop
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = accountIssues(moduleId, actionId, context)
  issues.push(...templateIssues(moduleId, actionId, context.templates, [
    { id: 'stash-title', label: '仓库标题模板', template: 'stashTitle', region: 'stashRegion' },
    { id: 'inventory-title', label: '背包标题模板', template: 'inventoryTitle', region: 'inventoryRegion' }
  ]))
  if (!Array.isArray(context.selectedTabs) || context.selectedTabs.length === 0) {
    issues.push(issue(moduleId, actionId, 'shop.stash-tabs', 'selection', '仓库页', '请至少勾选一个要参与配方的仓库页', 'shop.stash-tabs'))
  } else {
    for (const key of context.missingCalibrations || []) {
      if (!['root', 'folder'].includes(key)) continue
      const label = key === 'folder' ? '文件夹内仓库网格' : '文件夹外仓库网格'
      issues.push(issue(moduleId, actionId, `stash-grid.${key}`, 'region', label, `还未框选${label}的格子范围`, `stash-grid.${key}`))
    }
  }
  return createConfigurationCheck(issues, context)
}

export function collectPriceCheckConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.priceCheck
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = accountIssues(moduleId, actionId, context)
  const shouldCheckShortcut = actionId === CONFIGURATION_ACTIONS.enable || context.requireShortcut === true
  if (shouldCheckShortcut && !text(context.shortcut)) {
    issues.push(issue(
      moduleId,
      actionId,
      'shortcut.price-check',
      'key',
      '查价快捷键',
      '还未设置查价快捷键，请先录入一个游戏内顺手的快捷键（例如 Ctrl+D）',
      'shortcut.price-check'
    ))
  }
  return createConfigurationCheck(issues, context)
}

export function collectMechanicRollerConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.mechanicRoller
  const actionId = context.actionId || CONFIGURATION_ACTIONS.enable
  const issues = []
  if (!text(context.shortcut)) {
    issues.push(issue(
      moduleId,
      actionId,
      'shortcut.mechanic-roll-start',
      'key',
      '玩法洗词启停热键',
      '还未设置玩法洗词启停热键，请先录入一个游戏内顺手的快捷键（例如 Alt+R 或 F6）',
      'shortcut.mechanic-roll-start'
    ))
  }
  return createConfigurationCheck(issues, context)
}

export function collectPuzzleConfigurationIssues(context = {}) {
  const moduleId = CONFIGURATION_MODULES.puzzle
  const actionId = context.actionId || CONFIGURATION_ACTIONS.analyze
  const issues = []
  const inventory = normalizePuzzleRegionMetadata(context.inventoryRegionMetadata)
  const atlas = normalizePuzzleRegionMetadata(context.atlasRegionMetadata)
  if ([CONFIGURATION_ACTIONS.analyze, CONFIGURATION_ACTIONS.autoPlace].includes(actionId) && !inventory) {
    issues.push(issue(moduleId, actionId, 'puzzle.inventory-region', 'region', '碎片仓库区域', '还未框选 6×10 碎片仓库区域', 'puzzle.inventory-region'))
  }
  if ([CONFIGURATION_ACTIONS.border, CONFIGURATION_ACTIONS.autoPlace].includes(actionId) && !atlas) {
    issues.push(issue(moduleId, actionId, 'puzzle.atlas-region', 'region', '海图区', '还未框选 3×3 海图区域', 'puzzle.atlas-region'))
  }
  if ([CONFIGURATION_ACTIONS.analyze, CONFIGURATION_ACTIONS.autoPlace].includes(actionId) && inventory) {
    const pages = [...new Set((context.sourcePages || []).map(Number).filter(page => [1, 2].includes(page)))]
    for (const page of pages) {
      const otherPage = page === 1 ? 2 : 1
      const validation = validatePuzzleTabPoint(context.inventoryTabPoints?.[page], inventory, page, context.inventoryTabPoints?.[otherPage])
      if (!validation.valid) {
        issues.push(issue(moduleId, actionId, `puzzle.tab.${page}`, 'coordinate', `第 ${page} 页仓库页签`, validation.message, `puzzle.tab.${page}`, 'invalid'))
      }
    }
  }
  return createConfigurationCheck(issues, context)
}

export function collectConfigurationIssues(moduleId, actionId, context = {}) {
  const scoped = { ...context, actionId }
  if (moduleId === CONFIGURATION_MODULES.items) return collectCraftingConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.map) return collectMapConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.bag) return collectBagConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.stashPickup) return collectStashPickupConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.junfeng) return collectJunfengConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.combat) return collectCombatConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.mechanicRoller) return collectMechanicRollerConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.shop) return collectShopConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.priceCheck) return collectPriceCheckConfigurationIssues(scoped)
  if (moduleId === CONFIGURATION_MODULES.puzzle) return collectPuzzleConfigurationIssues(scoped)
  return createConfigurationCheck([])
}

export function suspectedCurrencyIssue(moduleId, actionId, currency, context = null) {
  return currencyIssue(moduleId, actionId, currency, 'suspect', context)
}

export function suspectedInventoryGridIssue(moduleId, actionId) {
  return inventoryGridIssue(moduleId, actionId, null, 'suspect')
}
