/**
 * Purpose: 快捷键验证工具，检查快捷键格式、保留键与重复冲突
 * Inputs: shortcuts (object) - 快捷键对象
 * Outputs: { isValid: boolean, error: string } - 验证结果
 * Preconditions: shortcuts 为功能名到 Electron accelerator 的映射
 * Edge cases: 空快捷键视为有效；支持检测修饰键别名/顺序等价重复、纯修饰键、重复修饰键与鼠标键
 * Errors: 验证失败返回错误信息，不抛出异常
 */

import {
  canonicalAcceleratorSignature,
  toElectronAccelerator,
  validateElectronAccelerator
} from '../../shared/electronAccelerator.js'

const ITEM_COPY_ACCELERATORS = new Set(['ctrl+c', 'control+c', 'commandorcontrol+c', 'cmdorctrl+c'])

export function isReservedItemCopyAccelerator(value) {
  if (typeof value !== 'string' || !value.trim()) return false
  return ITEM_COPY_ACCELERATORS.has(canonicalAcceleratorSignature(value))
}

function describeInvalidAccelerator(value, reason) {
  if (reason === 'mouse_key') return `快捷键格式无效（不支持鼠标按键）：${value}`
  if (reason === 'modifier_only') return `快捷键格式无效（不能仅包含修饰键）：${value}`
  if (reason === 'duplicate_modifier') return `快捷键格式无效（包含重复修饰键）：${value}`
  return `快捷键格式无效：${value}`
}

/**
 * Purpose: 验证快捷键格式、保留键及是否重复
 * Inputs: shortcuts (object) - 快捷键对象
 * Outputs: { isValid: boolean, error: string } - 验证结果
 */
export function validateShortcuts(shortcuts, { requiredKeys = [] } = {}) {
  const missingRequired = requiredKeys.find(key => (
    typeof shortcuts?.[key] !== 'string' || !shortcuts[key].trim()
  ))
  if (missingRequired) {
    return {
      isValid: false,
      error: missingRequired === 'end' ? '全局紧急停止快捷键不能为空' : `快捷键 ${missingRequired} 不能为空`
    }
  }

  const shortcutValues = Object.values(shortcuts || {}).filter(value => typeof value === 'string' && value.trim())
  for (const value of shortcutValues) {
    const checked = validateElectronAccelerator(value)
    if (!checked.valid) {
      return {
        isValid: false,
        error: describeInvalidAccelerator(value, checked.reason)
      }
    }
  }

  const signatures = shortcutValues.map(value => canonicalAcceleratorSignature(value))

  const reservedIndex = signatures.findIndex(sig => sig === 'f12' || sig === 'ctrl+shift+i')
  if (reservedIndex !== -1) {
    return {
      isValid: false,
      error: `快捷键 ${shortcutValues[reservedIndex]} 为应用保留快捷键`
    }
  }

  const itemCopyConflict = ['priceCheck'].find(key => isReservedItemCopyAccelerator(shortcuts?.[key]))
  if (itemCopyConflict) {
    return {
      isValid: false,
      error: `快捷键 ${shortcuts[itemCopyConflict]} 与读取物品使用的 Ctrl+C 冲突，请更换组合键`
    }
  }

  const uniqueShortcuts = new Set(signatures)
  if (signatures.length !== uniqueShortcuts.size) {
    return {
      isValid: false,
      error: '不同功能的快捷键不能重复，请修改'
    }
  }

  return { isValid: true }
}

/**
 * 检查快捷键是否与其他快捷键冲突
 * @param {string} shortcut - 要检查的快捷键
 * @param {Object} allShortcuts - 所有快捷键对象
 * @param {string} excludeKey - 排除的键（当前正在编辑的键）
 * @returns {boolean} - 是否冲突
 */
export function isShortcutConflict(shortcut, allShortcuts, excludeKey) {
  if (!shortcut || !shortcut.trim()) {
    return false
  }

  const targetSig = canonicalAcceleratorSignature(shortcut)
  for (const [key, value] of Object.entries(allShortcuts || {})) {
    if (key === excludeKey || typeof value !== 'string' || !value.trim()) continue
    if (
      canonicalAcceleratorSignature(value) === targetSig ||
      toElectronAccelerator(value).toLowerCase() === toElectronAccelerator(shortcut).toLowerCase()
    ) {
      return true
    }
  }

  return false
}
