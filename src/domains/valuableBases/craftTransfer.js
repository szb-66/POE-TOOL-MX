import {
  createAffixConfigId,
  normalizeAffixCondition,
  normalizeAffixGroup,
  normalizeModuleTwo
} from '../../../shared/affixConfig.js'

const PRESET_NAME_PREFIX = '[高价底材] '

/**
 * 将高价改造词缀组合转换为 /items 通用改造页兼容的 moduleTwo 配置结构。
 */
export function buildItemPresetPatchFromAltCombo(combo, { serverId = 'cn' } = {}) {
  if (!combo || typeof combo !== 'object') {
    throw new Error('缺少改造组合数据')
  }
  const sourceTargets = Array.isArray(combo.resolvedTargets) && combo.resolvedTargets.length
    ? combo.resolvedTargets
    : (Array.isArray(combo.targets) ? combo.targets : [])

  const requiredAffixes = sourceTargets.map((target, index) => {
    if (target?.craftItemCondition) {
      return normalizeAffixCondition({
        ...target.craftItemCondition,
        id: createAffixConfigId(`vb_cond_${index + 1}`),
        enabled: true
      })
    }
    const pattern = serverId === 'international'
      ? (target.enEffectKey || target.effectKey || target.cnEffectKey || target.labelEn || target.labelCn)
      : (target.cnEffectKey || target.effectKey || target.enEffectKey || target.labelCn || target.labelEn)
    return normalizeAffixCondition({
      id: createAffixConfigId(`vb_cond_${index + 1}`),
      enabled: true,
      kind: 'catalog',
      keyword: pattern,
      displayName: pattern,
      effectPattern: pattern,
      canonicalPattern: target.enEffectKey || pattern,
      affixType: target.affixType || '',
      source: 'natural',
      sourceLabel: '基础',
      minTier: target.minTier || 1,
      tiers: Array.isArray(target.tiers) ? target.tiers : []
    })
  }).filter(Boolean)

  if (!requiredAffixes.length) {
    throw new Error('该改造组合缺少有效的目标词缀')
  }

  const groupName = String(combo.title || `${combo.baseNameCn || combo.baseNameEn} 改造目标`).trim().slice(0, 40)
  const affixGroup = normalizeAffixGroup({
    id: createAffixConfigId('vb_group'),
    name: groupName,
    enabled: true,
    requiredAffixes,
    selectedAffixes: [],
    selectedCount: 1
  }, 0)

  const moduleTwo = normalizeModuleTwo({
    enabled: true,
    mode: 'alteration',
    enableAugmentation: true,
    enableRegal: false,
    affixGroups: [affixGroup]
  })

  return {
    presetName: `${PRESET_NAME_PREFIX}${String(combo.title || combo.baseNameCn || '改造组合').trim()}`.slice(0, 48),
    moduleTwo,
    conditionCount: requiredAffixes.length
  }
}

/**
 * 安全写入 /items 预设库：新建或复用同名专用预设，绝不覆盖用户已有的其他预设。
 */
export function applyAltComboToPresetStore(combo, presetStore, { serverId = 'cn' } = {}) {
  if (!presetStore) throw new Error('预设 Store 未就绪')
  const { presetName, moduleTwo, conditionCount } = buildItemPresetPatchFromAltCombo(combo, { serverId })

  const presets = Array.isArray(presetStore.itemPresets)
    ? presetStore.itemPresets
    : (Array.isArray(presetStore.itemPresets?.value) ? presetStore.itemPresets.value : [])

  const existing = presets.find((entry) => entry && entry.id !== 'default' && entry.name === presetName)
  let presetId = ''
  let created = false

  if (existing) {
    presetStore.switchItemPreset(existing.id)
    presetId = existing.id
  } else {
    const added = presetStore.addItemPreset(presetName)
    presetId = added.id
    created = true
  }

  presetStore.updateCurrentItemPreset({
    moduleTwo,
    moduleEldritch: { enabled: false }
  })
  presetStore.setItemCraftingKind('general')

  return {
    presetId,
    presetName,
    created,
    conditionCount
  }
}
