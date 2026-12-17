/**
 * Purpose: Electron 全局快捷键（Accelerator）规范化与合法性校验工具。
 * Inputs: accelerator (string) - 用户录入或配置保存的快捷键字符串
 * Outputs: 规范化后的 Electron accelerator 字符串，或包含 valid / normalized / reason 的校验结果
 * Edge cases: 规范大小写与多余空格、转换 Numpad0-9 为 num0-9；拦截纯修饰键、重复修饰键、鼠标键与非法字符
 */

const MODIFIER_CANONICAL = Object.freeze({
  ctrl: 'Ctrl',
  control: 'Control',
  alt: 'Alt',
  shift: 'Shift',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CmdOrCtrl',
  super: 'Super',
  meta: 'Meta'
})

const MODIFIER_GROUP = Object.freeze({
  ctrl: 'ctrl',
  control: 'ctrl',
  commandorcontrol: 'ctrl',
  cmdorctrl: 'ctrl',
  alt: 'alt',
  shift: 'shift',
  super: 'meta',
  meta: 'meta'
})

const SPECIAL_KEY_CANONICAL = Object.freeze({
  space: 'Space',
  spacebar: 'Space',
  enter: 'Enter',
  return: 'Return',
  esc: 'Esc',
  escape: 'Escape',
  tab: 'Tab',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
  insert: 'Insert'
})

const MOUSE_KEY_PATTERN = /^(?:mouse\d*|lbutton|rbutton|mbutton|xbutton\d*|wheel(?:up|down|left|right))$/i

function normalizeMainKey(token) {
  const lower = token.toLowerCase()
  const numpadMatch = lower.match(/^num(?:pad)?([0-9])$/)
  if (numpadMatch) return `num${numpadMatch[1]}`
  if (/^f(?:[1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase()
  if (SPECIAL_KEY_CANONICAL[lower]) return SPECIAL_KEY_CANONICAL[lower]
  if (/^[a-z0-9]$/.test(lower)) return lower.toUpperCase()
  return ''
}

function normalizeToken(token) {
  const lower = token.toLowerCase()
  if (MODIFIER_CANONICAL[lower]) return MODIFIER_CANONICAL[lower]
  return normalizeMainKey(token) || token
}

/** 将用户可读的快捷键转换为 Electron 支持的 accelerator。 */
export function toElectronAccelerator(accelerator) {
  if (typeof accelerator !== 'string') return accelerator
  const trimmed = accelerator.trim()
  if (!trimmed) return ''
  return trimmed
    .split('+')
    .map(part => normalizeToken(part.trim()))
    .join('+')
}

/**
 * 校验快捷键是否为合法的 Electron Accelerator。
 * 拒绝空段、纯修饰键、重复修饰键、修饰键顺序错乱、鼠标键与不支持的特殊符号。
 */
export function validateElectronAccelerator(accelerator) {
  if (typeof accelerator !== 'string') {
    return { valid: false, normalized: '', reason: 'invalid_type' }
  }
  const trimmed = accelerator.trim()
  if (!trimmed) {
    return { valid: false, normalized: '', reason: 'empty' }
  }
  const rawParts = trimmed.split('+')
  if (rawParts.some(part => !part.trim())) {
    return { valid: false, normalized: '', reason: 'empty_segment' }
  }

  const normalizedParts = []
  const seenModifierGroups = new Set()
  let mainKey = ''

  for (let i = 0; i < rawParts.length; i += 1) {
    const part = rawParts[i].trim()
    const lower = part.toLowerCase()
    const isLast = i === rawParts.length - 1

    if (MOUSE_KEY_PATTERN.test(part)) {
      return { valid: false, normalized: '', reason: 'mouse_key' }
    }

    if (MODIFIER_CANONICAL[lower]) {
      if (isLast) {
        return { valid: false, normalized: '', reason: 'modifier_only' }
      }
      const group = MODIFIER_GROUP[lower]
      if (seenModifierGroups.has(group)) {
        return { valid: false, normalized: '', reason: 'duplicate_modifier' }
      }
      seenModifierGroups.add(group)
      normalizedParts.push(MODIFIER_CANONICAL[lower])
      continue
    }

    if (!isLast) {
      return { valid: false, normalized: '', reason: 'invalid_modifier' }
    }

    const canonicalKey = normalizeMainKey(part)
    if (!canonicalKey) {
      return { valid: false, normalized: '', reason: 'unsupported_key' }
    }
    mainKey = canonicalKey
    normalizedParts.push(canonicalKey)
  }

  if (!mainKey) {
    return { valid: false, normalized: '', reason: 'modifier_only' }
  }

  return {
    valid: true,
    normalized: normalizedParts.join('+'),
    reason: ''
  }
}

export function isValidElectronAccelerator(accelerator) {
  return validateElectronAccelerator(accelerator).valid
}

/**
 * 生成用于去重判定的规范签名（忽略修饰键顺序与 Ctrl/Control/CommandOrControl、Numpad/num 别名差异）。
 */
export function canonicalAcceleratorSignature(accelerator) {
  const checked = validateElectronAccelerator(accelerator)
  if (!checked.valid) {
    return String(toElectronAccelerator(accelerator) || '').trim().toLowerCase()
  }
  const parts = checked.normalized.split('+')
  const key = parts.pop()
  const modifierGroups = parts
    .map(part => MODIFIER_GROUP[part.toLowerCase()] || part.toLowerCase())
    .sort()
  const keyLower = key.toLowerCase()
  const canonicalKey = keyLower === 'return'
    ? 'enter'
    : keyLower === 'escape'
      ? 'esc'
      : keyLower
  return [...modifierGroups, canonicalKey].join('+')
}
