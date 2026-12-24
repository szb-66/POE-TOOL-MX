/**
 * Purpose: 全局快捷键管理模块，负责注册、注销和管理全局快捷键；
 *          支持“仅在游戏窗口前台时生效”的作用域门禁、单键异常隔离、结构化冲突状态与瞬时失败定向重试。
 * Inputs: accelerator (string) - 快捷键组合，callback (function) - 回调函数
 * Outputs: 注册/注销结果（boolean / object）、作用域状态与结构化失败明细
 * Preconditions: Electron app 已初始化
 * Edge cases: 快捷键已注册时先安全注销再注册；作用域应用时单键隔离失败组合；门禁开启且游戏未在前台时不注册
 * Errors: 注册/注销失败不抛出异常
 */

import { globalShortcut } from 'electron'
import { toElectronAccelerator } from '../../../shared/electronAccelerator.js'

let serverInputAllowed = () => true
export function setServerInputPolicy(policy) { serverInputAllowed = policy }

// 当前已实际注册的快捷键：normalized accelerator -> callback
const registeredShortcuts = new Map()
// 当前在本地 Electron globalShortcut 注册的快捷键集合（用于高权限 Host 接管前精准清理）
const localRegisteredKeys = new Set()
// 用户配置的意图快捷键：normalized accelerator -> { key, callback }
const intendedShortcuts = new Map()
// 可选高权限热键桥接器（由主进程在 ElevatedAutomationBroker 可用时注入）
let elevatedHotkeyBridge = null
let elevatedBridgeDisposers = []
let elevatedSyncSeq = 0
let elevatedRegisteredKeys = new Set()

// 门禁开关（默认开启）与游戏窗口前台状态（默认未在前台，首个报告前不注册）
let scopeEnabled = true
let scopeActive = false
let scopeAvailable = true
let scopeReason = ''
let scopeWindowTitle = ''
let scopeProcessName = ''
let scopeProcessId = 0
// 快捷键录制暂挂标记：录制期间跳过所有全局注册（包括休眠/解锁后的 reregisterActive 与作用域变更）
let captureSuspended = false
// 最近一次实际注册尝试的结果。失焦只注销活动快捷键，不清除用户尚未看到的冲突结论。
let lastScopeFailures = []
let lastScopeFailedDetails = []
let lastScopePartialFailure = false
// 单调递增状态版本号，用于异步延迟重试识别是否被后续配置或作用域变化取代
let stateRevision = 0

const MODIFIER_GROUPS = Object.freeze({
  ctrl: 'ctrl',
  control: 'ctrl',
  commandorcontrol: 'ctrl',
  cmdorctrl: 'ctrl',
  alt: 'alt',
  shift: 'shift',
  super: 'meta',
  meta: 'meta'
})

const VALID_SPECIAL_KEYS = new Set([
  'space', 'enter', 'return', 'esc', 'escape', 'tab',
  'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', 'insert'
])

function isWellFormedAccelerator(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  const parts = trimmed.split('+')
  if (parts.some(part => !part.trim())) return false
  const seenModifiers = new Set()
  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i].trim().toLowerCase()
    const isLast = i === parts.length - 1
    if (MODIFIER_GROUPS[token]) {
      if (isLast) return false
      const group = MODIFIER_GROUPS[token]
      if (seenModifiers.has(group)) return false
      seenModifiers.add(group)
      continue
    }
    if (!isLast) return false
    if (/^[a-z0-9]$/.test(token)) return true
    if (/^f(?:[1-9]|1[0-9]|2[0-4])$/.test(token)) return true
    if (/^num(?:pad)?[0-9]$/.test(token)) return true
    if (VALID_SPECIAL_KEYS.has(token)) return true
    return false
  }
  return false
}

function normalizeAccelerator(accelerator) {
  try {
    const normalized = toElectronAccelerator(accelerator)
    const text = normalized ? String(normalized).trim() : ''
    if (!text || !isWellFormedAccelerator(text)) return ''
    return text
  } catch {
    return ''
  }
}

function safeUnregister(accelerator) {
  if (!accelerator) return
  try {
    globalShortcut.unregister(accelerator)
  } catch {
    /* 忽略单个已失效或平台拒绝的注销异常，避免影响其余快捷键 */
  }
}

function shouldRegister() {
  return !captureSuspended && (!scopeEnabled || !scopeAvailable || scopeActive)
}

function isElevatedBackendActive() {
  return Boolean(elevatedHotkeyBridge && typeof elevatedHotkeyBridge.isAvailable === 'function' && elevatedHotkeyBridge.isAvailable())
}

function clearLocalElectronShortcuts() {
  for (const accelerator of [...localRegisteredKeys]) {
    safeUnregister(accelerator)
    localRegisteredKeys.delete(accelerator)
  }
}

function collectAllowedIntendedEntries() {
  const allowed = new Map()
  for (const [accelerator, entry] of intendedShortcuts) {
    if (serverInputAllowed(entry?.key) || entry?.key === 'end') {
      allowed.set(accelerator, entry)
    }
  }
  return allowed
}

function attachPendingSync(result, pendingSync) {
  if (pendingSync && typeof pendingSync.then === 'function') {
    Object.defineProperty(result, 'pendingSync', {
      value: pendingSync,
      enumerable: false,
      configurable: true
    })
  }
  return result
}

function syncElevatedBackend(
  desiredMap,
  {
    expectedRevision = stateRevision,
    preservedInvalidDetails = [],
    forceReregister = false,
    rollbackContext = null,
    isRetry = false
  } = {}
) {
  // 切入高权限托管前先同步注销本地 Medium-IL 注册，杜绝自身互斥报错 ERROR_HOTKEY_ALREADY_REGISTERED
  clearLocalElectronShortcuts()
  registeredShortcuts.clear()
  for (const [accelerator, entry] of desiredMap) {
    registeredShortcuts.set(accelerator, entry.callback)
  }
  if (desiredMap.size === 0 && preservedInvalidDetails.length === 0) {
    elevatedRegisteredKeys.clear()
  }

  const seq = ++elevatedSyncSeq
  const bridge = elevatedHotkeyBridge
  const payload = [...desiredMap.entries()].map(([accelerator, entry]) => ({
    key: String(entry?.key || ''),
    accelerator
  }))

  if (!bridge || typeof bridge.syncHotkeys !== 'function') {
    return null
  }

  const syncCall = forceReregister
    ? bridge.syncHotkeys(payload, { forceReregister: true })
    : bridge.syncHotkeys(payload)

  return Promise.resolve(syncCall)
    .then(result => {
      if (seq !== elevatedSyncSeq || expectedRevision !== stateRevision) {
        return {
          success: true,
          superseded: true,
          failed: [],
          failedDetails: [],
          rolledBack: false,
          deferred: []
        }
      }
      if (!result || result.supported === false || result.connected === false) {
        elevatedRegisteredKeys.clear()
        if (!isElevatedBackendActive()) {
          registeredShortcuts.clear()
          const fallbackResult = applyScope()
          bridge.onAsyncStateChange?.(getScopeState(), {
            ...fallbackResult,
            success: fallbackResult.failed.length === 0,
            fallback: true,
            isRetry
          })
          return {
            success: fallbackResult.failed.length === 0,
            failed: fallbackResult.failed,
            failedDetails: cloneFailedDetails(fallbackResult.failedDetails),
            rolledBack: false,
            deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
          }
        }
        if (isRetry) {
          const invalidFailed = preservedInvalidDetails.map(item => item.accelerator)
          bridge.onAsyncStateChange?.(getScopeState(), {
            success: preservedInvalidDetails.length === 0,
            failed: invalidFailed,
            failedDetails: cloneFailedDetails(preservedInvalidDetails),
            backend: 'elevated-host',
            isRetry: true
          })
        }
        return {
          success: preservedInvalidDetails.length === 0,
          failed: preservedInvalidDetails.map(item => item.accelerator),
          failedDetails: cloneFailedDetails(preservedInvalidDetails),
          rolledBack: false,
          deferred: []
        }
      }
      const confirmedSet = new Set(Array.isArray(result.registered) ? result.registered : [])
      const failedDetails = [
        ...cloneFailedDetails(preservedInvalidDetails),
        ...cloneFailedDetails(Array.isArray(result.failedDetails) ? result.failedDetails : [])
      ]
      const failed = failedDetails.map(item => item.accelerator)

      if (rollbackContext?.mode === 'batch' && rollbackContext.rollbackOnFailure) {
        const targetKey = rollbackContext.targetKey || ''
        const targetFailed = targetKey
          ? failedDetails.some(item => item.key === targetKey)
          : failed.length > 0
        if (targetFailed) {
          intendedShortcuts.clear()
          rollbackContext.previousIntended.forEach((entry, accelerator) => {
            intendedShortcuts.set(accelerator, entry)
          })
          lastScopeFailures = [...rollbackContext.previousFailures]
          lastScopeFailedDetails = cloneFailedDetails(rollbackContext.previousFailedDetails)
          lastScopePartialFailure = Boolean(rollbackContext.previousPartialFailure)
          syncElevatedBackend(shouldRegister() ? collectAllowedIntendedEntries() : new Map(), {
            expectedRevision: stateRevision
          })
          bridge.onAsyncStateChange?.(getScopeState(), {
            success: false,
            rolledBack: true,
            failed,
            failedDetails: cloneFailedDetails(failedDetails),
            backend: 'elevated-host'
          })
          return {
            success: false,
            failed,
            failedDetails: cloneFailedDetails(failedDetails),
            rolledBack: true,
            deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
          }
        }
      }

      if (rollbackContext?.mode === 'single') {
        const targetAcc = rollbackContext.targetAccelerator
        const targetFailure = failedDetails.find(item => item.accelerator === targetAcc)
        if (targetFailure) {
          intendedShortcuts.delete(targetAcc)
          for (const [prevAcc, prevEntry] of rollbackContext.replacedBindings || []) {
            intendedShortcuts.set(prevAcc, prevEntry)
          }
          syncElevatedBackend(shouldRegister() ? collectAllowedIntendedEntries() : new Map(), {
            expectedRevision: stateRevision
          })
          bridge.onAsyncStateChange?.(getScopeState(), {
            success: false,
            failed: [targetAcc],
            failedDetails: [cloneFailedDetails([targetFailure])[0]],
            backend: 'elevated-host'
          })
          return {
            success: false,
            deferred: false,
            accelerator: targetAcc,
            reason: targetFailure.reason || 'occupied',
            failed: [targetAcc],
            failedDetails: [cloneFailedDetails([targetFailure])[0]]
          }
        }
      }

      elevatedRegisteredKeys = confirmedSet
      registeredShortcuts.clear()
      for (const [accelerator, entry] of desiredMap) {
        if (confirmedSet.has(accelerator)) {
          registeredShortcuts.set(accelerator, entry.callback)
        }
      }
      if (desiredMap.size > 0 || failedDetails.length > 0) {
        updateScopeRegistrationResult(failedDetails)
      }
      bridge.onAsyncStateChange?.(getScopeState(), {
        success: failedDetails.length === 0,
        failed,
        failedDetails: cloneFailedDetails(failedDetails),
        backend: 'elevated-host',
        isRetry
      })
      if (rollbackContext?.mode === 'single') {
        return {
          success: true,
          deferred: false,
          accelerator: rollbackContext.targetAccelerator,
          failed: [],
          failedDetails: []
        }
      }
      return {
        success: failed.length === 0,
        failed,
        failedDetails: cloneFailedDetails(failedDetails),
        rolledBack: false,
        deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
      }
    })
    .catch(() => {
      if (seq !== elevatedSyncSeq || expectedRevision !== stateRevision) {
        return {
          success: true,
          superseded: true,
          failed: [],
          failedDetails: [],
          rolledBack: false,
          deferred: []
        }
      }
      elevatedRegisteredKeys.clear()
      if (!isElevatedBackendActive()) {
        registeredShortcuts.clear()
        const fallbackResult = applyScope()
        bridge.onAsyncStateChange?.(getScopeState(), {
          ...fallbackResult,
          success: fallbackResult.failed.length === 0,
          fallback: true,
          isRetry
        })
        return {
          success: fallbackResult.failed.length === 0,
          failed: fallbackResult.failed,
          failedDetails: cloneFailedDetails(fallbackResult.failedDetails),
          rolledBack: false,
          deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
        }
      }
      if (isRetry) {
        const invalidFailed = preservedInvalidDetails.map(item => item.accelerator)
        bridge.onAsyncStateChange?.(getScopeState(), {
          success: preservedInvalidDetails.length === 0,
          failed: invalidFailed,
          failedDetails: cloneFailedDetails(preservedInvalidDetails),
          backend: 'elevated-host',
          isRetry: true
        })
      }
      return {
        success: false,
        failed: preservedInvalidDetails.map(item => item.accelerator),
        failedDetails: cloneFailedDetails(preservedInvalidDetails),
        rolledBack: false,
        deferred: []
      }
    })
}

function handleElevatedTriggered(payload = {}) {
  if (captureSuspended || !shouldRegister()) return
  const rawAcc = typeof payload?.accelerator === 'string' ? payload.accelerator.trim() : ''
  const normalizedAcc = normalizeAccelerator(rawAcc) || rawAcc
  const rawKey = typeof payload?.key === 'string' ? payload.key.trim() : ''
  let current = normalizedAcc ? intendedShortcuts.get(normalizedAcc) : null
  if (!current && rawKey) {
    for (const entry of intendedShortcuts.values()) {
      if (entry?.key === rawKey) {
        current = entry
        break
      }
    }
  }
  if (!current || typeof current.callback !== 'function') return
  if (serverInputAllowed(current.key) || current.key === 'end') {
    current.callback()
  }
}

export function setElevatedHotkeyBridge(bridge = null) {
  for (const dispose of elevatedBridgeDisposers.splice(0)) {
    try { dispose() } catch { /* ignore */ }
  }
  elevatedHotkeyBridge = bridge || null
  elevatedSyncSeq += 1

  if (!elevatedHotkeyBridge) {
    if (elevatedRegisteredKeys.size > 0) {
      elevatedRegisteredKeys.clear()
      registeredShortcuts.clear()
      stateRevision += 1
      applyScope()
    }
    return
  }

  if (typeof elevatedHotkeyBridge.onTriggered === 'function') {
    const offTriggered = elevatedHotkeyBridge.onTriggered(payload => handleElevatedTriggered(payload))
    if (typeof offTriggered === 'function') elevatedBridgeDisposers.push(offTriggered)
  }

  if (typeof elevatedHotkeyBridge.onAvailabilityChange === 'function') {
    const offAvailability = elevatedHotkeyBridge.onAvailabilityChange(available => {
      stateRevision += 1
      if (available) {
        clearLocalElectronShortcuts()
        const res = applyScope()
        elevatedHotkeyBridge?.onAsyncStateChange?.(getScopeState(), {
          ...res,
          success: res.failed.length === 0,
          backend: 'elevated-host'
        })
      } else {
        elevatedRegisteredKeys.clear()
        registeredShortcuts.clear()
        const res = applyScope()
        elevatedHotkeyBridge?.onAsyncStateChange?.(getScopeState(), {
          ...res,
          success: res.failed.length === 0,
          backend: 'electron',
          fallback: true
        })
      }
    })
    if (typeof offAvailability === 'function') elevatedBridgeDisposers.push(offAvailability)
  }

  if (isElevatedBackendActive()) {
    stateRevision += 1
    clearLocalElectronShortcuts()
    applyScope()
  }
}

function tryRegister(accelerator, callback) {
  try {
    const entry = intendedShortcuts.get(accelerator)
    if (!serverInputAllowed(entry?.key) && entry?.key !== 'end') return true
    if (registeredShortcuts.has(accelerator) || localRegisteredKeys.has(accelerator)) {
      safeUnregister(accelerator)
      localRegisteredKeys.delete(accelerator)
    }
    const success = globalShortcut.register(accelerator, () => {
      const current = intendedShortcuts.get(accelerator)
      if (serverInputAllowed(current?.key) || current?.key === 'end') callback()
    })
    if (success) {
      registeredShortcuts.set(accelerator, callback)
      localRegisteredKeys.add(accelerator)
    } else {
      registeredShortcuts.delete(accelerator)
      localRegisteredKeys.delete(accelerator)
    }
    return Boolean(success)
  } catch {
    registeredShortcuts.delete(accelerator)
    localRegisteredKeys.delete(accelerator)
    return false
  }
}

function unregisterActive(accelerator) {
  safeUnregister(accelerator)
  localRegisteredKeys.delete(accelerator)
  registeredShortcuts.delete(accelerator)
}

function cloneFailedDetails(details = []) {
  return details.map(item => ({
    key: String(item?.key || ''),
    accelerator: String(item?.accelerator || ''),
    reason: String(item?.reason || 'occupied')
  }))
}

function updateScopeRegistrationResult(failedDetails = []) {
  const normalizedDetails = cloneFailedDetails(failedDetails).filter(item => item.accelerator)
  lastScopeFailedDetails = normalizedDetails
  lastScopeFailures = normalizedDetails.map(item => item.accelerator)
  lastScopePartialFailure = lastScopeFailures.length > 0 && registeredShortcuts.size > 0
}

function removeFailureForAccelerator(accelerator) {
  if (!accelerator || !lastScopeFailedDetails.length) return
  const remaining = lastScopeFailedDetails.filter(item => item.accelerator !== accelerator)
  if (remaining.length !== lastScopeFailedDetails.length) {
    updateScopeRegistrationResult(remaining)
  }
}

function applyScope({ forceReregister = false } = {}) {
  const failedDetails = []
  if (isElevatedBackendActive()) {
    if (!shouldRegister()) {
      syncElevatedBackend(new Map(), { expectedRevision: stateRevision })
      return { failed: [], failedDetails }
    }
    syncElevatedBackend(collectAllowedIntendedEntries(), {
      expectedRevision: stateRevision,
      forceReregister
    })
    return { failed: [], failedDetails }
  }

  if (!shouldRegister()) {
    registeredShortcuts.forEach((_callback, accelerator) => {
      safeUnregister(accelerator)
    })
    localRegisteredKeys.clear()
    registeredShortcuts.clear()
    return { failed: [], failedDetails }
  }

  for (const [accelerator, entry] of intendedShortcuts) {
    if (registeredShortcuts.has(accelerator)) continue
    if (!tryRegister(accelerator, entry.callback)) {
      failedDetails.push({
        key: String(entry?.key || ''),
        accelerator,
        reason: 'occupied'
      })
    }
  }
  updateScopeRegistrationResult(failedDetails)
  return {
    failed: failedDetails.map(item => item.accelerator),
    failedDetails
  }
}

/**
 * 注册单个配置快捷键（如查价快捷键开关），受作用域门禁约束。
 */
export function registerConfiguredShortcut(accelerator, key, callback) {
  const raw = typeof accelerator === 'string' ? accelerator.trim() : ''
  const normalizedKey = String(key || '')
  const normalized = normalizeAccelerator(raw)
  stateRevision += 1
  if (!normalized) {
    const detail = raw ? [{ key: normalizedKey, accelerator: raw, reason: 'invalid' }] : []
    return {
      success: false,
      deferred: false,
      accelerator: raw,
      error: '无效快捷键',
      reason: 'invalid',
      failed: raw ? [raw] : [],
      failedDetails: detail
    }
  }

  // 若同一功能 key 此前绑定了不同快捷键，先清理旧绑定避免同功能残留双键
  const replacedBindings = []
  if (normalizedKey) {
    for (const [existingAcc, existingEntry] of [...intendedShortcuts.entries()]) {
      if (existingEntry?.key === normalizedKey && existingAcc !== normalized) {
        replacedBindings.push([existingAcc, existingEntry])
        intendedShortcuts.delete(existingAcc)
        if (registeredShortcuts.has(existingAcc)) unregisterActive(existingAcc)
        removeFailureForAccelerator(existingAcc)
      }
    }
  }
  const previousSameAcc = intendedShortcuts.get(normalized)
  if (previousSameAcc) {
    replacedBindings.push([normalized, previousSameAcc])
  }

  intendedShortcuts.set(normalized, {
    key: normalizedKey,
    callback: typeof callback === 'function' ? callback : () => {}
  })
  if (!shouldRegister()) {
    removeFailureForAccelerator(normalized)
    if (isElevatedBackendActive()) {
      syncElevatedBackend(new Map(), { expectedRevision: stateRevision })
    }
    return { success: true, deferred: true, accelerator: normalized }
  }
  if (isElevatedBackendActive()) {
    removeFailureForAccelerator(normalized)
    const pendingSync = syncElevatedBackend(collectAllowedIntendedEntries(), {
      expectedRevision: stateRevision,
      rollbackContext: {
        mode: 'single',
        targetAccelerator: normalized,
        replacedBindings
      }
    })
    return attachPendingSync({ success: true, deferred: false, accelerator: normalized }, pendingSync)
  }
  const success = tryRegister(normalized, intendedShortcuts.get(normalized).callback)
  if (!success) {
    intendedShortcuts.delete(normalized)
    for (const [prevAcc, prevEntry] of replacedBindings) {
      intendedShortcuts.set(prevAcc, prevEntry)
      if (shouldRegister()) {
        tryRegister(prevAcc, prevEntry.callback)
      }
    }
    const detail = { key: normalizedKey, accelerator: normalized, reason: 'occupied' }
    return {
      success: false,
      deferred: false,
      accelerator: normalized,
      reason: 'occupied',
      failed: [normalized],
      failedDetails: [detail]
    }
  }
  removeFailureForAccelerator(normalized)
  return { success: true, deferred: false, accelerator: normalized }
}

/**
 * 注销单个配置快捷键（如关闭查价模块），同时移除意图并清理残留冲突记录。
 */
export function unregisterConfiguredShortcut(accelerator) {
  const normalized = normalizeAccelerator(accelerator)
  stateRevision += 1
  if (!normalized) return { success: true }
  intendedShortcuts.delete(normalized)
  if (isElevatedBackendActive()) {
    syncElevatedBackend(shouldRegister() ? collectAllowedIntendedEntries() : new Map(), {
      expectedRevision: stateRevision
    })
  } else if (registeredShortcuts.has(normalized)) {
    unregisterActive(normalized)
  }
  removeFailureForAccelerator(normalized)
  return { success: true }
}

/**
 * 用一组配置快捷键替换全部意图（设置页保存、应用启动初始化）。
 * 设置页保存默认保持事务回滚；应用启动可选择保留部分成功注册和全部注册意图。
 */
export function setConfiguredShortcuts(entries = [], { rollbackOnFailure = true, targetKey = '' } = {}) {
  const previousIntended = new Map(intendedShortcuts)
  const previousRegistered = new Map(registeredShortcuts)
  const previousFailures = [...lastScopeFailures]
  const previousFailedDetails = cloneFailedDetails(lastScopeFailedDetails)
  const previousPartialFailure = lastScopePartialFailure
  stateRevision += 1

  registeredShortcuts.forEach((_callback, accelerator) => {
    safeUnregister(accelerator)
  })
  localRegisteredKeys.clear()
  registeredShortcuts.clear()
  intendedShortcuts.clear()

  const candidates = []
  const invalidDetails = []
  for (const entry of entries) {
    if (!entry || !entry.accelerator) continue
    const raw = String(entry.accelerator).trim()
    if (!raw) continue
    const key = String(entry.key || '')
    const normalized = normalizeAccelerator(raw)
    if (!normalized) {
      invalidDetails.push({ key, accelerator: raw, reason: 'invalid' })
      continue
    }
    if (intendedShortcuts.has(normalized)) continue
    const callback = typeof entry.callback === 'function' ? entry.callback : () => {}
    intendedShortcuts.set(normalized, { key, callback })
    candidates.push({ key, normalized, callback })
  }

  const failedDetails = [...invalidDetails]
  const registrationAttempted = shouldRegister()
  const useElevated = isElevatedBackendActive()
  if (registrationAttempted && !useElevated) {
    for (const { key, normalized, callback } of candidates) {
      if (!tryRegister(normalized, callback)) {
        failedDetails.push({ key, accelerator: normalized, reason: 'occupied' })
      }
    }
  }

  const failed = failedDetails.map(item => item.accelerator)
  const normalizedTargetKey = String(targetKey || '').trim()
  const targetFailed = normalizedTargetKey
    ? failedDetails.some(item => item.key === normalizedTargetKey)
    : failed.length > 0
  const rolledBack = rollbackOnFailure && targetFailed
  let pendingSync = null
  if (rolledBack) {
    registeredShortcuts.forEach((_callback, accelerator) => {
      safeUnregister(accelerator)
    })
    localRegisteredKeys.clear()
    registeredShortcuts.clear()
    intendedShortcuts.clear()
    previousIntended.forEach((entry, accelerator) => {
      intendedShortcuts.set(accelerator, entry)
    })
    if (useElevated) {
      syncElevatedBackend(shouldRegister() ? collectAllowedIntendedEntries() : new Map(), {
        expectedRevision: stateRevision
      })
    } else {
      previousRegistered.forEach((callback, accelerator) => {
        tryRegister(accelerator, callback)
      })
    }
    lastScopeFailures = previousFailures
    lastScopeFailedDetails = previousFailedDetails
    lastScopePartialFailure = previousPartialFailure
  } else if (useElevated) {
    updateScopeRegistrationResult(invalidDetails)
    pendingSync = syncElevatedBackend(registrationAttempted ? collectAllowedIntendedEntries() : new Map(), {
      expectedRevision: stateRevision,
      preservedInvalidDetails: invalidDetails,
      rollbackContext: registrationAttempted
        ? {
            mode: 'batch',
            rollbackOnFailure,
            targetKey: normalizedTargetKey,
            previousIntended,
            previousFailures,
            previousFailedDetails,
            previousPartialFailure
          }
        : null
    })
  } else if (registrationAttempted || invalidDetails.length > 0) {
    updateScopeRegistrationResult(failedDetails)
  } else {
    // 配置已被替换，旧组合的冲突结论不再适用；进入游戏后会验证新组合。
    updateScopeRegistrationResult([])
  }

  return attachPendingSync({
    success: failed.length === 0,
    failed,
    failedDetails: cloneFailedDetails(failedDetails),
    rolledBack,
    deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
  }, pendingSync)
}

/**
 * 切换门禁开关；关闭时立即注册全部意图，开启时按当前前台状态应用。
 */
export function setScopeEnabled(enabled) {
  scopeEnabled = Boolean(enabled)
  stateRevision += 1
  const { failed, failedDetails } = applyScope()
  return { success: failed.length === 0, failed, failedDetails: cloneFailedDetails(failedDetails) }
}

/**
 * 更新游戏窗口前台状态；变为前台时注册全部意图，失焦时全部注销。
 */
export function setScopeActive(active, details = {}) {
  scopeActive = Boolean(active)
  stateRevision += 1
  if (!scopeActive) {
    scopeProcessId = 0
  }
  if (details && typeof details === 'object') {
    if (typeof details.reason === 'string') scopeReason = details.reason
    if (typeof details.title === 'string') scopeWindowTitle = details.title
    if (typeof details.processName === 'string') scopeProcessName = details.processName
    if (scopeActive && details.pid !== undefined) {
      const parsedPid = Number(details.pid)
      scopeProcessId = Number.isSafeInteger(parsedPid) && parsedPid > 0 ? parsedPid : 0
    }
  }
  const { failed, failedDetails } = applyScope()
  return { success: failed.length === 0, failed, failedDetails: cloneFailedDetails(failedDetails) }
}

/**
 * 更新前台监视器可用性；监视器最终失败时回退为无条件注册（保持旧行为）。
 */
export function setScopeAvailable(available) {
  scopeAvailable = Boolean(available)
  stateRevision += 1
  const { failed, failedDetails } = applyScope()
  return { success: failed.length === 0, failed, failedDetails: cloneFailedDetails(failedDetails) }
}

/**
 * 切换快捷键录制暂挂状态；开启时立即注销已注册的全局快捷键并阻止期间重注，关闭时按当前门禁恢复。
 */
export function setCaptureSuspended(suspended) {
  const next = Boolean(suspended)
  if (captureSuspended === next) {
    return {
      success: true,
      failed: [],
      failedDetails: [],
      deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
    }
  }
  captureSuspended = next
  stateRevision += 1
  const { failed, failedDetails } = applyScope()
  return {
    success: failed.length === 0,
    failed,
    failedDetails: cloneFailedDetails(failedDetails),
    deferred: shouldRegister() ? [] : [...intendedShortcuts.keys()]
  }
}

/**
 * 仅对当前处于注册作用域内且尚未注册成功的意图快捷键执行一次定向重试，不打扰已正常生效的快捷键。
 */
export function retryFailedShortcuts() {
  if (!shouldRegister()) {
    return {
      success: true,
      skipped: true,
      retried: [],
      recovered: [],
      failed: [],
      failedDetails: []
    }
  }

  const preservedInvalidDetails = lastScopeFailedDetails
    .filter(item => item.reason === 'invalid')
    .map(item => ({ ...item }))

  if (isElevatedBackendActive()) {
    const allowed = collectAllowedIntendedEntries()
    const retried = [...allowed.keys()].filter(acc => !elevatedRegisteredKeys.has(acc))
    const pendingSync = syncElevatedBackend(allowed, {
      expectedRevision: stateRevision,
      preservedInvalidDetails,
      isRetry: true
    })
    return attachPendingSync({
      success: preservedInvalidDetails.length === 0,
      pending: Boolean(pendingSync),
      isRetry: true,
      skipped: false,
      retried,
      recovered: [],
      failed: preservedInvalidDetails.map(item => item.accelerator),
      failedDetails: cloneFailedDetails(preservedInvalidDetails)
    }, pendingSync)
  }

  const retried = []
  const recovered = []
  const failedDetails = [...preservedInvalidDetails]

  for (const [accelerator, entry] of intendedShortcuts) {
    if (registeredShortcuts.has(accelerator)) continue
    retried.push(accelerator)
    if (tryRegister(accelerator, entry.callback)) {
      recovered.push(accelerator)
    } else {
      failedDetails.push({
        key: String(entry?.key || ''),
        accelerator,
        reason: 'occupied'
      })
    }
  }

  updateScopeRegistrationResult(failedDetails)
  return {
    success: failedDetails.length === 0,
    skipped: false,
    retried,
    recovered,
    failed: failedDetails.map(item => item.accelerator),
    failedDetails: cloneFailedDetails(failedDetails)
  }
}

/**
 * 强制注销并重新注册当前作用域下所有应激活的快捷键（用于系统休眠唤醒/锁屏解锁后恢复 OS 热键钩子）。
 */
export function reregisterActive() {
  stateRevision += 1
  const alreadyCleared = new Set(localRegisteredKeys)
  clearLocalElectronShortcuts()
  registeredShortcuts.forEach((_callback, accelerator) => {
    if (!alreadyCleared.has(accelerator)) safeUnregister(accelerator)
  })
  registeredShortcuts.clear()
  if (captureSuspended) {
    if (isElevatedBackendActive()) {
      syncElevatedBackend(new Map(), { expectedRevision: stateRevision })
    }
    return { success: true, failed: [], failedDetails: [], suspended: true }
  }
  const { failed, failedDetails } = applyScope({ forceReregister: true })
  return { success: failed.length === 0, failed, failedDetails: cloneFailedDetails(failedDetails) }
}

export function getScopeState() {
  const elevatedActive = isElevatedBackendActive()
  return {
    enabled: scopeEnabled,
    available: scopeAvailable,
    gameForeground: scopeActive,
    captureSuspended,
    backend: elevatedActive ? 'elevated-host' : 'electron',
    elevatedHostActive: elevatedActive,
    reason: scopeReason,
    windowTitle: scopeWindowTitle,
    processName: scopeProcessName,
    processId: scopeProcessId,
    registered: [...registeredShortcuts.keys()],
    intended: [...intendedShortcuts.keys()],
    failed: [...lastScopeFailures],
    failedDetails: cloneFailedDetails(lastScopeFailedDetails),
    partialFailure: lastScopePartialFailure,
    revision: stateRevision
  }
}

export function registerGlobalShortcut(accelerator, callback) {
  const normalized = normalizeAccelerator(accelerator)
  if (!normalized) return false
  return tryRegister(normalized, callback)
}

/**
 * 瞬时探测指定快捷键在当前操作系统中的真实可用性：
 * - 即使前台作用域门禁开启且游戏未在前台，也会执行瞬时 register -> 立即 unregister 验证 OS 占用；
 * - 绝不修改 intendedShortcuts / registeredShortcuts / lastScopeFailures / stateRevision。
 */
export function probeShortcutAvailability(accelerator) {
  const normalized = normalizeAccelerator(accelerator)
  if (!normalized) {
    return { available: false, reason: 'invalid', accelerator: String(accelerator || '').trim() }
  }
  if (
    registeredShortcuts.has(normalized)
    || localRegisteredKeys.has(normalized)
    || elevatedRegisteredKeys.has(normalized)
  ) {
    return { available: false, reason: 'occupied', accelerator: normalized }
  }
  let registered = false
  try {
    registered = Boolean(globalShortcut.register(normalized, () => {}))
    return registered
      ? { available: true, reason: '', accelerator: normalized }
      : { available: false, reason: 'occupied', accelerator: normalized }
  } catch {
    return { available: false, reason: 'occupied', accelerator: normalized }
  } finally {
    if (registered) {
      safeUnregister(normalized)
    }
  }
}

export function unregisterGlobalShortcut(accelerator) {
  const normalized = normalizeAccelerator(accelerator)
  if (!normalized) return true
  unregisterActive(normalized)
  return true
}

export function unregisterAll() {
  captureSuspended = false
  stateRevision += 1
  clearLocalElectronShortcuts()
  registeredShortcuts.forEach((_callback, accelerator) => {
    safeUnregister(accelerator)
  })
  registeredShortcuts.clear()
  intendedShortcuts.clear()
  elevatedRegisteredKeys.clear()
  if (isElevatedBackendActive()) {
    syncElevatedBackend(new Map(), { expectedRevision: stateRevision })
  }
  updateScopeRegistrationResult([])
}

export function getRegisteredShortcuts() {
  return new Map(registeredShortcuts)
}

export function getIntendedShortcuts() {
  return new Map(intendedShortcuts)
}

export function getConfiguredShortcutForKey(key) {
  const target = String(key || '').trim()
  if (!target) return ''
  for (const [accelerator, entry] of intendedShortcuts.entries()) {
    if (entry?.key === target) return accelerator
  }
  return ''
}
