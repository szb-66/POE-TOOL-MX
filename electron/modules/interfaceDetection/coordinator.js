import { app } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createEventLineParser,
  describeDetectionExit,
  waitForDetectionStartup
} from '../bag/orchestrator.js'

import { InterfaceTitleRegistry } from './titleRegistry.js'
import { createDetectionProcessDiagnostics } from './processDiagnostics.js'
import { getSharedPythonLogBuffer } from '../system/diagnosticCollectors.js'
import { writeTempJsonSync } from '../watcher/tempJsonFile.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const KNOWN_TARGETS = Object.freeze(['inventory', 'stash', 'reward', 'allflame_receiver', 'bestiary', 'faustus'])
const TARGET_TEMPLATE_KEYS = Object.freeze({
  inventory: ['inventory_title', 'inventory_region', 'inventory_capture_game_bounds'],
  stash: ['stash_title', 'stash_region', 'stash_capture_game_bounds'],
  reward: ['junfeng_reward_title', 'junfeng_reward_region', 'junfeng_reward_capture_game_bounds'],
  allflame_receiver: ['allflame_receiver_title', 'allflame_receiver_region', 'allflame_receiver_capture_game_bounds'],
  bestiary: [
    'bestiary_bookmark_title',
    'bestiary_bookmark_region',
    'bestiary_bookmark_capture_game_bounds',
    'bestiary_use_builtin',
    'bestiary_builtin_template',
    'bestiary_inventory_builtin_template'
  ],
  faustus: [
    'faustus_merchant_title',
    'faustus_merchant_region',
    'faustus_merchant_capture_game_bounds',
    'faustus_use_builtin',
    'faustus_info_builtin_template',
    'faustus_log_builtin_template'
  ]
})

function normalizeOptionalGameBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null
  const left = Number(bounds.left ?? bounds.x)
  const top = Number(bounds.top ?? bounds.y)
  const right = bounds.right !== undefined ? Number(bounds.right) : left + Number(bounds.width)
  const bottom = bounds.bottom !== undefined ? Number(bounds.bottom) : top + Number(bounds.height)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  const width = Math.round(right - left)
  const height = Math.round(bottom - top)
  if (width <= 0 || height <= 0) return null
  const normLeft = Math.round(left)
  const normTop = Math.round(top)
  return { left: normLeft, top: normTop, right: normLeft + width, bottom: normTop + height, width, height }
}

function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
    timer.unref?.()
    child.once('close', () => { clearTimeout(timer); resolve() })
    if (!child.killed) child.kill('SIGTERM')
  })
}

function normalizeTemplates(templates = {}) {
  const stashCaptureBounds = normalizeOptionalGameBounds(templates.stash_capture_game_bounds)
  const inventoryCaptureBounds = normalizeOptionalGameBounds(templates.inventory_capture_game_bounds)
  const junfengCaptureBounds = normalizeOptionalGameBounds(templates.junfeng_reward_capture_game_bounds)
  const allflameCaptureBounds = normalizeOptionalGameBounds(templates.allflame_receiver_capture_game_bounds)
  const bestiaryCaptureBounds = normalizeOptionalGameBounds(templates.bestiary_bookmark_capture_game_bounds)
  const faustusCaptureBounds = normalizeOptionalGameBounds(templates.faustus_merchant_capture_game_bounds)
  return {
    stash_title: String(templates.stash_title || ''),
    inventory_title: String(templates.inventory_title || ''),
    junfeng_reward_title: String(templates.junfeng_reward_title || ''),
    allflame_receiver_title: String(templates.allflame_receiver_title || ''),
    bestiary_bookmark_title: String(templates.bestiary_bookmark_title || ''),
    bestiary_use_builtin: Boolean(templates.bestiary_use_builtin),
    bestiary_builtin_template: String(templates.bestiary_builtin_template || ''),
    bestiary_inventory_builtin_template: String(templates.bestiary_inventory_builtin_template || ''),
    faustus_merchant_title: String(templates.faustus_merchant_title || ''),
    faustus_use_builtin: Boolean(templates.faustus_use_builtin),
    faustus_info_builtin_template: String(templates.faustus_info_builtin_template || ''),
    faustus_log_builtin_template: String(templates.faustus_log_builtin_template || ''),
    stash_region: templates.stash_region || {},
    inventory_region: templates.inventory_region || {},
    junfeng_reward_region: templates.junfeng_reward_region || {},
    allflame_receiver_region: templates.allflame_receiver_region || {},
    bestiary_bookmark_region: templates.bestiary_bookmark_region || {},
    faustus_merchant_region: templates.faustus_merchant_region || {},
    ...(stashCaptureBounds ? { stash_capture_game_bounds: stashCaptureBounds } : {}),
    ...(inventoryCaptureBounds ? { inventory_capture_game_bounds: inventoryCaptureBounds } : {}),
    ...(junfengCaptureBounds ? { junfeng_reward_capture_game_bounds: junfengCaptureBounds } : {}),
    ...(allflameCaptureBounds ? { allflame_receiver_capture_game_bounds: allflameCaptureBounds } : {}),
    ...(bestiaryCaptureBounds ? { bestiary_bookmark_capture_game_bounds: bestiaryCaptureBounds } : {}),
    ...(faustusCaptureBounds ? { faustus_merchant_capture_game_bounds: faustusCaptureBounds } : {})
  }
}

function inferConsumerTargets(consumerId, config = {}) {
  if (Array.isArray(config.active_targets)) {
    return config.active_targets.filter(target => KNOWN_TARGETS.includes(target))
  }
  if (config.inventory_only === true) return ['inventory']
  if (consumerId === 'stash-pickup' || consumerId === 'chaos-recipe') return ['inventory', 'stash']
  if (consumerId === 'junfeng-highlight') return ['inventory', 'reward']
  if (consumerId === 'bestiary-withdraw') return ['bestiary']
  if (consumerId === 'faustus-overlay') return ['faustus']
  if (consumerId === 'sanctum-control') return []
  if (consumerId === 'bag') {
    const hasExplicitFlags = Object.hasOwn(config, 'module_enabled') || Object.hasOwn(config, 'allflame_receiver_enabled')
    if (hasExplicitFlags) {
      const targets = ['inventory']
      if (config.module_enabled) targets.push('stash')
      if (config.allflame_receiver_enabled) targets.push('allflame_receiver')
      return targets
    }
  }
  const templates = config.templates || {}
  const inferred = []
  if (templates.inventory_title) inferred.push('inventory')
  if (templates.stash_title) inferred.push('stash')
  if (templates.junfeng_reward_title) inferred.push('reward')
  if (templates.allflame_receiver_title) inferred.push('allflame_receiver')
  return inferred
}

function stableConfig(config = {}) {
  const templates = normalizeTemplates(config.templates || {})
  const activeTargets = Array.isArray(config.active_targets) ? [...new Set(config.active_targets)].sort() : []
  const effectiveTemplates = {}
  for (const target of activeTargets) {
    const keys = TARGET_TEMPLATE_KEYS[target]
    if (!keys) continue
    for (const key of keys) {
      if (Object.hasOwn(templates, key)) effectiveTemplates[key] = templates[key]
    }
  }
  return JSON.stringify({
    templates: effectiveTemplates,
    match_threshold: Number(config.match_threshold ?? config.matchThreshold ?? 0.8),
    inventory_only: config.inventory_only === true,
    active_targets: activeTargets,
    interface_titles: config.interface_titles || {}
  })
}

export class InterfaceDetectionCoordinator {
  constructor({ python, fileWatcher, logger = console, titleRegistryPath = '', pythonLogBuffer = null, initialReconcileDelayMs = 0, onOcrFailed = null } = {}) {
    this.python = python
    this.fileWatcher = fileWatcher
    this.logger = logger
    this.pythonLogBuffer = pythonLogBuffer
    this.initialReconcileDelayMs = Math.max(0, Number(initialReconcileDelayMs) || 0)
    this.onOcrFailed = typeof onOcrFailed === 'function' ? onOcrFailed : null
    this.consecutiveDetectionFailures = 0
    this.stopping = false
    this.childDiagnostics = new WeakMap()
    this.child = null
    this.startingChild = null
    this.consumers = new Set()
    this.consumerConfigs = new Map()
    this.consumerRevisions = new Map()
    this.rollbackRecoveryScheduled = false
    this.listeners = new Set()
    this.titleRegistry = new InterfaceTitleRegistry(titleRegistryPath || path.join(app.getPath('userData'), 'interface-titles.json'))
    this.config = null
    this.configFingerprint = ''
    this.lifecycle = Promise.resolve()
    this.draining = Promise.resolve()
    this.pendingReconcile = null
    this.pendingReconcileTimer = null
    this.pendingReconcileResolve = null
    this.state = {
      running: false,
      reloading: false,
      ready: false,
      inventoryReady: false,
      stashReady: false,
      allflameReceiverReady: false,
      rewardDetected: false,
      junfengReady: false,
      bestiaryDetected: false,
      bestiaryInventoryReady: false,
      faustusDetected: false,
      foreground: null,
      gameBounds: null,
      reason: '',
      exitCode: null,
      failureCode: '',
      configurationIssueId: ''
    }
  }

  scriptPath() {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'bag_auto_stash_template.py')]
      : [
          path.resolve(moduleDir, '../../../src/assets/scripts/bag_auto_stash_template.py'),
          path.join(app.getAppPath(), 'src/assets/scripts/bag_auto_stash_template.py')
        ]
    const found = candidates.find((candidate) => fs.existsSync(candidate))
    if (!found) throw new Error('界面检测脚本不存在')
    return found
  }

  pythonPath() {
    const required = ['cv2', 'mss', 'numpy']
    const found = this.python.detectPythonPathWithModules?.(required) || this.python.detectPythonPath?.()
    if (!found) throw new Error('未找到具备界面检测依赖的 Python 3')
    return found
  }

  async resolvePythonPath() {
    const required = ['cv2', 'mss', 'numpy']
    if (typeof this.python.resolvePythonRuntimeAsync === 'function') {
      const resolved = await this.python.resolvePythonRuntimeAsync(required)
      if (resolved?.path) return resolved.path
    }
    return this.pythonPath()
  }

  publish(patch = {}) {
    this.state = {
      ...this.state,
      ...patch,
      consumers: [...this.consumers]
    }
    if (!this.state.running || !this.state.foreground || this.state.reloading || this.state.reason) { this.state.interfaces = {}; this.state.receivedAt = 0 }
    if (!this.consumers.has('sanctum-control')) { this.state.interfaces = {}; this.state.titleIssues = {} }
    const snapshot = this.getState()
    for (const listener of this.listeners) listener(snapshot)
  }

  subscribe(listener) {
    this.listeners.add(listener)
    listener(this.getState())
    return () => this.listeners.delete(listener)
  }

  getState() {
    return structuredClone({ ...this.state, consumers: [...this.consumers] })
  }

  isStarting() {
    return Boolean(this.pendingReconcile || this.pendingReconcileTimer || this.startingChild)
  }

  getTitleConfig() {
    const issues = { ...this.state.titleIssues }
    for (const [key, entry] of Object.entries(this.titleRegistry.templates)) {
      const r = entry.region, env = entry.environment
      if (!r || !env || !['x', 'y', 'width', 'height'].every(k => Number.isInteger(r[k]))
        || r.x < 0 || r.y < 0 || r.width < 2 || r.height < 2
        || r.x + r.width > env.width || r.y + r.height > env.height) {
        issues[key] = '标题框选区域无效，请重新框选'
      }
    }
    return { templates: structuredClone(this.titleRegistry.templates), issues, threshold: Number(this.config?.match_threshold ?? this.config?.matchThreshold ?? .8) }
  }

  enqueue(operation) {
    const task = this.lifecycle.then(operation)
    this.lifecycle = task.catch(() => {})
    return task
  }

  _clearPendingReconcileTimer() {
    if (this.pendingReconcileTimer) {
      clearTimeout(this.pendingReconcileTimer)
      this.pendingReconcileTimer = null
    }
  }

  scheduleReconcile() {
    if (!this.pendingReconcile) {
      this.pendingReconcile = new Promise((resolve, reject) => {
        this.pendingReconcileResolve = resolve
        const flush = () => {
          this.pendingReconcileTimer = null
          this.pendingReconcile = null
          this.pendingReconcileResolve = null
          this.enqueue(() => this.reconcile()).then(resolve, reject)
        }
        const delayMs = !this.child ? this.initialReconcileDelayMs : 0
        if (delayMs > 0) {
          this.pendingReconcileTimer = setTimeout(flush, delayMs)
          this.pendingReconcileTimer.unref?.()
        } else {
          setImmediate(flush)
        }
      })
    }
    return this.pendingReconcile
  }

  effectiveConfig() {
    const map = this.titleRegistry.templates['sanctum-map']
    const mergedTemplates = normalizeTemplates(this.config?.templates || {})
    const activeTargets = new Set()
    let hasNonSanctumConsumer = false
    let allInventoryOnly = true

    for (const consumerId of this.consumers) {
      const consumerConfig = this.consumerConfigs.get(consumerId) || {}
      const templates = consumerConfig.templates || {}
      if (templates.stash_title && !mergedTemplates.stash_title) {
        mergedTemplates.stash_title = String(templates.stash_title)
        mergedTemplates.stash_region = templates.stash_region || {}
        const bounds = normalizeOptionalGameBounds(templates.stash_capture_game_bounds)
        if (bounds) mergedTemplates.stash_capture_game_bounds = bounds
      }
      if (templates.inventory_title && !mergedTemplates.inventory_title) {
        mergedTemplates.inventory_title = String(templates.inventory_title)
        mergedTemplates.inventory_region = templates.inventory_region || {}
        const bounds = normalizeOptionalGameBounds(templates.inventory_capture_game_bounds)
        if (bounds) mergedTemplates.inventory_capture_game_bounds = bounds
      }
      if (templates.junfeng_reward_title && !mergedTemplates.junfeng_reward_title) {
        mergedTemplates.junfeng_reward_title = String(templates.junfeng_reward_title)
        mergedTemplates.junfeng_reward_region = templates.junfeng_reward_region || {}
        const bounds = normalizeOptionalGameBounds(templates.junfeng_reward_capture_game_bounds)
        if (bounds) mergedTemplates.junfeng_reward_capture_game_bounds = bounds
      }
      if (templates.allflame_receiver_title && !mergedTemplates.allflame_receiver_title) {
        mergedTemplates.allflame_receiver_title = String(templates.allflame_receiver_title)
        mergedTemplates.allflame_receiver_region = templates.allflame_receiver_region || {}
        const bounds = normalizeOptionalGameBounds(templates.allflame_receiver_capture_game_bounds)
        if (bounds) mergedTemplates.allflame_receiver_capture_game_bounds = bounds
      }
      if (consumerId === 'bestiary-withdraw') {
        mergedTemplates.bestiary_use_builtin = Boolean(templates.bestiary_use_builtin)
        if (templates.bestiary_builtin_template) {
          mergedTemplates.bestiary_builtin_template = String(templates.bestiary_builtin_template)
        }
        if (templates.bestiary_inventory_builtin_template) {
          mergedTemplates.bestiary_inventory_builtin_template = String(templates.bestiary_inventory_builtin_template)
        }
        if (templates.bestiary_bookmark_title) {
          mergedTemplates.bestiary_bookmark_title = String(templates.bestiary_bookmark_title)
          mergedTemplates.bestiary_bookmark_region = templates.bestiary_bookmark_region || {}
          const bounds = normalizeOptionalGameBounds(templates.bestiary_bookmark_capture_game_bounds)
          if (bounds) mergedTemplates.bestiary_bookmark_capture_game_bounds = bounds
        }
      } else if (templates.bestiary_bookmark_title && !mergedTemplates.bestiary_bookmark_title) {
        mergedTemplates.bestiary_bookmark_title = String(templates.bestiary_bookmark_title)
        mergedTemplates.bestiary_bookmark_region = templates.bestiary_bookmark_region || {}
        const bounds = normalizeOptionalGameBounds(templates.bestiary_bookmark_capture_game_bounds)
        if (bounds) mergedTemplates.bestiary_bookmark_capture_game_bounds = bounds
      }
      if (consumerId === 'faustus-overlay') {
        mergedTemplates.faustus_use_builtin = Boolean(templates.faustus_use_builtin)
        if (templates.faustus_info_builtin_template) {
          mergedTemplates.faustus_info_builtin_template = String(templates.faustus_info_builtin_template)
        }
        if (templates.faustus_log_builtin_template) {
          mergedTemplates.faustus_log_builtin_template = String(templates.faustus_log_builtin_template)
        }
        if (templates.faustus_merchant_title) {
          mergedTemplates.faustus_merchant_title = String(templates.faustus_merchant_title)
          mergedTemplates.faustus_merchant_region = templates.faustus_merchant_region || {}
          const bounds = normalizeOptionalGameBounds(templates.faustus_merchant_capture_game_bounds)
          if (bounds) mergedTemplates.faustus_merchant_capture_game_bounds = bounds
        }
      } else if (templates.faustus_merchant_title && !mergedTemplates.faustus_merchant_title) {
        mergedTemplates.faustus_merchant_title = String(templates.faustus_merchant_title)
        mergedTemplates.faustus_merchant_region = templates.faustus_merchant_region || {}
        const bounds = normalizeOptionalGameBounds(templates.faustus_merchant_capture_game_bounds)
        if (bounds) mergedTemplates.faustus_merchant_capture_game_bounds = bounds
      }
      if (consumerId !== 'sanctum-control') {
        hasNonSanctumConsumer = true
        if (consumerConfig.inventory_only !== true) allInventoryOnly = false
      }
      for (const target of inferConsumerTargets(consumerId, consumerConfig)) {
        activeTargets.add(target)
      }
    }

    const inventoryOnly = hasNonSanctumConsumer
      ? allInventoryOnly
      : Boolean(this.config?.inventory_only === true)

    return {
      ...(this.config || {}),
      templates: mergedTemplates,
      match_threshold: Number(this.config?.match_threshold ?? this.config?.matchThreshold ?? 0.8),
      inventory_only: inventoryOnly,
      active_targets: [...activeTargets].sort(),
      interface_titles: this.consumers.has('sanctum-control') && map ? { 'sanctum-map': map } : {}
    }
  }

  async reconcile() {
    await this.draining
    if (this.consumers.size === 0) return this.getState()
    const fingerprint = stableConfig(this.effectiveConfig())
    if (!this.child) await this.start()
    else if (fingerprint !== this.configFingerprint) await this.restart()
    this.publish()
    return this.getState()
  }

  setTitle(key, capture) {
    return this.enqueue(async () => {
      const previous = this.titleRegistry.templates[key]
      this.titleRegistry.set(key, capture)
      const titleIssues = { ...this.state.titleIssues }
      delete titleIssues[key]
      this.publish({ titleIssues })
      try { await this.reconcile() }
      catch (error) { this.titleRegistry.set(key, previous); throw error }
      this.publish()
      return this.getTitleConfig()
    })
  }

  mergeLatestTemplates(incoming = {}) {
    const baseTemplates = normalizeTemplates(this.config?.templates || {})
    const nextTemplates = incoming.templates || {}
    for (const [titleKey, regionKey, boundsKey] of [
      ['stash_title', 'stash_region', 'stash_capture_game_bounds'],
      ['inventory_title', 'inventory_region', 'inventory_capture_game_bounds'],
      ['junfeng_reward_title', 'junfeng_reward_region', 'junfeng_reward_capture_game_bounds'],
      ['allflame_receiver_title', 'allflame_receiver_region', 'allflame_receiver_capture_game_bounds'],
      ['bestiary_bookmark_title', 'bestiary_bookmark_region', 'bestiary_bookmark_capture_game_bounds'],
      ['faustus_merchant_title', 'faustus_merchant_region', 'faustus_merchant_capture_game_bounds']
    ]) {
      if (Object.hasOwn(nextTemplates, titleKey)) {
        const value = String(nextTemplates[titleKey] || '')
        if (value || !baseTemplates[titleKey]) {
          baseTemplates[titleKey] = value
          baseTemplates[regionKey] = nextTemplates[regionKey] || {}
          const bounds = normalizeOptionalGameBounds(nextTemplates[boundsKey])
          if (bounds) baseTemplates[boundsKey] = bounds
          else if (Object.hasOwn(nextTemplates, boundsKey)) delete baseTemplates[boundsKey]
        }
      }
    }
    if (Object.hasOwn(nextTemplates, 'bestiary_use_builtin')) {
      baseTemplates.bestiary_use_builtin = Boolean(nextTemplates.bestiary_use_builtin)
    }
    if (Object.hasOwn(nextTemplates, 'bestiary_builtin_template') && nextTemplates.bestiary_builtin_template) {
      baseTemplates.bestiary_builtin_template = String(nextTemplates.bestiary_builtin_template)
    }
    if (Object.hasOwn(nextTemplates, 'bestiary_inventory_builtin_template') && nextTemplates.bestiary_inventory_builtin_template) {
      baseTemplates.bestiary_inventory_builtin_template = String(nextTemplates.bestiary_inventory_builtin_template)
    }
    if (Object.hasOwn(nextTemplates, 'faustus_use_builtin')) {
      baseTemplates.faustus_use_builtin = Boolean(nextTemplates.faustus_use_builtin)
    }
    if (Object.hasOwn(nextTemplates, 'faustus_info_builtin_template') && nextTemplates.faustus_info_builtin_template) {
      baseTemplates.faustus_info_builtin_template = String(nextTemplates.faustus_info_builtin_template)
    }
    if (Object.hasOwn(nextTemplates, 'faustus_log_builtin_template') && nextTemplates.faustus_log_builtin_template) {
      baseTemplates.faustus_log_builtin_template = String(nextTemplates.faustus_log_builtin_template)
    }
    this.config = {
      ...(this.config || {}),
      ...structuredClone(incoming),
      templates: baseTemplates,
      match_threshold: Number(incoming.match_threshold ?? incoming.matchThreshold ?? this.config?.match_threshold ?? 0.8)
    }
  }

  _scheduleRollbackRecovery() {
    if (this.rollbackRecoveryScheduled) return
    this.rollbackRecoveryScheduled = true
    setImmediate(() => {
      this.rollbackRecoveryScheduled = false
      if (this.consumers.size === 0) return
      if (!this.child && !this.pendingReconcile) {
        void this.scheduleReconcile().catch(error => {
          this.publish({ reason: error.message })
        })
      }
    })
  }

  async registerConsumer(consumer, config = this.config || {}) {
    const id = String(consumer || '')
    if (!id) throw new Error('检测消费者不能为空')
    const hadConsumer = this.consumers.has(id)
    const previousConfig = hadConsumer ? structuredClone(this.consumerConfigs.get(id) || {}) : null
    const revision = (this.consumerRevisions.get(id) || 0) + 1
    this.consumerRevisions.set(id, revision)
    this.consumers.add(id)
    const cloned = structuredClone(config || {})
    this.consumerConfigs.set(id, cloned)
    this.mergeLatestTemplates(cloned)
    try {
      return await this.scheduleReconcile()
    } catch (error) {
      if (this.consumerRevisions.get(id) === revision) {
        if (hadConsumer) {
          this.consumerConfigs.set(id, previousConfig)
        } else {
          this.consumers.delete(id)
          this.consumerConfigs.delete(id)
        }
        if (this.consumers.size === 0) {
          this.stop('startup_rollback')
        } else {
          this._scheduleRollbackRecovery()
        }
      }
      throw error
    }
  }

  unregisterConsumer(consumer) {
    const id = String(consumer || '')
    if (id) this.consumerRevisions.set(id, (this.consumerRevisions.get(id) || 0) + 1)
    this.consumers.delete(id)
    this.consumerConfigs.delete(id)
    if (this.consumers.size === 0) this.stop('no_consumers')
    else {
      this.publish()
      void this.scheduleReconcile().catch(error => {
        this.publish({ reason: error.message })
      })
    }
    return this.getState()
  }

  async updateConfig(config, consumer = '') {
    const cloned = structuredClone(config || {})
    if (consumer) {
      const id = String(consumer)
      this.consumerRevisions.set(id, (this.consumerRevisions.get(id) || 0) + 1)
      this.consumerConfigs.set(id, cloned)
      this.mergeLatestTemplates(cloned)
    } else {
      // 全局更新（如用户修改了模板或阈值）时保留各消费者自身声明的 active_targets，同时更新共享模板与阈值。
      const nextTemplates = normalizeTemplates(cloned.templates || {})
      const hasAnyExplicitTargets = Object.hasOwn(cloned, 'module_enabled') ||
        Object.hasOwn(cloned, 'allflame_receiver_enabled') ||
        Array.isArray(cloned.active_targets)
      if (hasAnyExplicitTargets && this.consumers.has('bag')) {
        this.consumerConfigs.set('bag', cloned)
      }
      this.config = {
        ...(this.config || {}),
        ...cloned,
        templates: nextTemplates,
        match_threshold: Number(cloned.match_threshold ?? cloned.matchThreshold ?? this.config?.match_threshold ?? 0.8)
      }
    }
    return this.enqueue(() => this.reconcile())
  }

  writeConfig() {
    return writeTempJsonSync(this.fileWatcher, 'interface_detection_config.json', this.effectiveConfig())
  }

  async start() {
    if (this.child || this.consumers.size === 0) return this.getState()
    this.stopping = false
    const diagnostic = createDetectionProcessDiagnostics({ logger: this.logger, getConsumers: () => [...this.consumers] })
    diagnostic.record({ phase: 'interface-detection-start', outcome: 'started', reasonCode: 'spawn_requested' })
    let child
    try {
      const pythonExe = await this.resolvePythonPath()
      if (this.child || this.consumers.size === 0) return this.getState()
      child = spawn(pythonExe, [
        this.scriptPath(), '--mode', 'detect', '--config', this.writeConfig()
      ], {
        shell: false,
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
          PYTHONFAULTHANDLER: '1',
          ...(process.env.OPENBLAS_NUM_THREADS ? {} : { OPENBLAS_NUM_THREADS: '1' }),
          ...(process.env.OMP_NUM_THREADS ? {} : { OMP_NUM_THREADS: '1' })
        }
      })
    } catch (error) {
      diagnostic.record({ phase: 'interface-detection-error', outcome: 'failed', reasonCode: 'spawn_failed', error })
      throw error
    }
    diagnostic.bind(child)
    this.childDiagnostics.set(child, diagnostic)
    child.once('spawn', () => diagnostic.record({ phase: 'interface-detection-start', outcome: 'succeeded', reasonCode: 'spawned' }))
    child.on('exit', (code, signal) => diagnostic.lifecycle('process-exit', `code=${code} signal=${signal || 'none'}`))
    this.child = child
    this.configFingerprint = stableConfig(this.effectiveConfig())
    const childFingerprint = this.configFingerprint
    let terminalReason = ''
    let stderr = ''
    let spawnError = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', createEventLineParser((event) => {
      diagnostic.event()
      if (this.child !== child) return
      if (childFingerprint !== stableConfig(this.effectiveConfig())) return
      if (event.event === 'detection-state') {
        if (event.ready || event.inventoryReady || event.stashReady || event.foreground) {
          this.consecutiveDetectionFailures = 0
        }
        this.publish({
          running: true,
          reloading: false,
          ready: Boolean(event.ready),
          inventoryReady: Boolean(event.inventoryReady),
          stashReady: Boolean(event.stashReady ?? event.ready),
          allflameReceiverReady: Boolean(event.allflameReceiverReady),
          rewardDetected: Boolean(event.rewardDetected),
          junfengReady: Boolean(event.junfengReady),
          bestiaryDetected: Boolean(event.bestiaryDetected),
          bestiaryInventoryReady: Boolean(event.bestiaryInventoryReady),
          faustusDetected: Boolean(event.faustusDetected),
          foreground: typeof event.foreground === 'boolean' ? event.foreground : null,
          gameBounds: event.gameBounds || null,
          interfaces: event.interfaces || {}, receivedAt: Date.now(),
          titleIssues: event.titleIssues || {},
          stashScore: event.stashScore,
          inventoryScore: event.inventoryScore,
          rewardScore: event.rewardScore,
          bestiaryScore: event.bestiaryScore,
          faustusScore: event.faustusScore,
          reason: '',
          exitCode: null,
          failureCode: '',
          configurationIssueId: ''
        })
      } else if (event.event === 'detection-error') {
        terminalReason = event.reason || '检测器报告错误'
        try {
          ;(this.pythonLogBuffer || getSharedPythonLogBuffer())?.push?.(
            'interface-detection',
            `detection-error: ${event.failureCode || ''} ${terminalReason}`
          )
        } catch { /* ignore */ }
        diagnostic.record({
          phase: 'interface-detection-error',
          outcome: 'warning',
          reasonCode: 'detection_error_reported',
          message: `failureCode=${event.failureCode || ''} ${terminalReason}`
        })
        const failureCode = String(event.failureCode || '')
        if (failureCode && !/ELEVATION|CANCEL|PERMISSION|PRIVILEGE|WINDOW_NOT_FOUND|GAME_NOT_FOUND|CONFIG/i.test(failureCode)) {
          this.consecutiveDetectionFailures += 1
          if (this.consecutiveDetectionFailures >= 2) {
            try { this.onOcrFailed?.(failureCode) } catch { /* ignore telemetry failure */ }
          }
        }
        this.publish({
          reason: terminalReason,
          failureCode,
          configurationIssueId: String(event.configurationIssueId || '')
        })
      }
    }, (line) => console.log('[公共界面检测]', line)))
    child.stderr.on('data', (data) => {
      stderr = `${stderr}${String(data)}`.slice(-4000)
      try {
        ;(this.pythonLogBuffer || getSharedPythonLogBuffer())?.push?.('interface-detection', data)
      } catch { /* ignore */ }
      console.error('[公共界面检测]', String(data).trim())
    })
    child.on('error', (error) => {
      spawnError = error.message
      try {
        ;(this.pythonLogBuffer || getSharedPythonLogBuffer())?.push?.(
          'interface-detection',
          `process-error: ${error?.message || error}`
        )
      } catch { /* ignore */ }
      diagnostic.record({ phase: 'interface-detection-error', outcome: 'failed', reasonCode: 'process_error', error })
      console.error('[公共界面检测] 进程错误:', error)
    })
    child.on('close', (code, signal) => {
      diagnostic.lifecycle('close', `code=${code} signal=${signal || 'none'} stderr=${stderr.slice(-3500).trim()}`)
      if (this.child !== child) return
      this.child = null
      const reason = code === 0 ? 'process-ended' : (terminalReason || describeDetectionExit({ code, stderr, spawnError }))
      if (code !== 0) {
        const isVisualExitFailure = (
          !this.stopping
          && !signal
          && !/ELEVATION|CANCEL|PERMISSION|PRIVILEGE|CONFIG|NO_PYTHON|PYTHON_NOT_FOUND|WINDOW_NOT_FOUND|GAME_NOT_FOUND/i.test(
            `${terminalReason} ${spawnError}`
          )
        )
        if (isVisualExitFailure) {
          this.consecutiveDetectionFailures += 1
          if (this.consecutiveDetectionFailures >= 2) {
            try { this.onOcrFailed?.(Number.isFinite(code) ? `exit_code_${code}` : 'detection_process_failed') } catch { /* ignore telemetry failure */ }
          }
        }
        try {
          ;(this.pythonLogBuffer || getSharedPythonLogBuffer())?.push?.(
            'interface-detection',
            `process-exit: code=${code} reason=${reason}`
          )
        } catch { /* ignore */ }
      }
      console.error(`[公共界面检测] 检测进程意外退出 code=${code} stderr=${stderr.slice(-600).trim() || '(空)'}`)
      diagnostic.record({
        phase: 'interface-detection-exit',
        outcome: 'failed',
        reasonCode: Number.isFinite(code) ? `exit_code_${code}` : 'exit_code_unknown',
        message: `code=${code} reason=${reason} stderr=${stderr.slice(-3500).trim()}`
      })
      this.publish({
        running: false,
        reloading: false,
        ready: false,
        inventoryReady: false,
        stashReady: false,
        allflameReceiverReady: false,
        rewardDetected: false,
        junfengReady: false,
        bestiaryDetected: false,
        bestiaryInventoryReady: false,
        faustusDetected: false,
        foreground: null,
        reason,
        exitCode: Number.isFinite(code) ? code : null,
        failureCode: '',
        configurationIssueId: ''
      })
    })
    this.startingChild = child
    try {
      await waitForDetectionStartup(child, {
        getFailureReason: (code) => describeDetectionExit({ code, terminalReason, stderr, spawnError })
      })
      diagnostic.record({ phase: 'interface-detection-ready', outcome: 'succeeded', reasonCode: 'startup_complete' })
      if (this.child !== child) return this.getState()
      this.publish({ running: true, reloading: false, reason: '', exitCode: null, failureCode: '', configurationIssueId: '' })
      return this.getState()
    } catch (error) {
      if (this.child !== child) return this.getState()
      this.child = null
      diagnostic.stop('startup_failed')
      this.draining = stopChild(child)
      await this.draining
      this.publish({ running: false, reloading: false, ready: false, inventoryReady: false, stashReady: false, allflameReceiverReady: false, rewardDetected: false, junfengReady: false, bestiaryDetected: false, bestiaryInventoryReady: false, faustusDetected: false, foreground: null, reason: error.message })
      throw error
    } finally {
      if (this.startingChild === child) this.startingChild = null
    }
  }

  async restart() {
    const previous = this.child
    this.child = null
    if (previous) this.childDiagnostics.get(previous)?.stop('config_restart')
    this.draining = stopChild(previous)
    this.publish({ running: false, reloading: true, ready: false, inventoryReady: false, stashReady: false, allflameReceiverReady: false, rewardDetected: false, junfengReady: false, bestiaryDetected: false, bestiaryInventoryReady: false, faustusDetected: false, foreground: null, reason: '', exitCode: null, failureCode: '', configurationIssueId: '' })
    await this.draining
    return this.start()
  }

  stop(reason = 'explicit_stop') {
    this.stopping = true
    if (this.consumers.size === 0 && this.pendingReconcileTimer) {
      this._clearPendingReconcileTimer()
      const resolvePending = this.pendingReconcileResolve
      this.pendingReconcile = null
      this.pendingReconcileResolve = null
      resolvePending?.(this.getState())
    }
    const child = this.child
    this.child = null
    if (child) this.childDiagnostics.get(child)?.stop(reason)
    if (child) this.draining = stopChild(child)
    this.publish({ running: false, reloading: false, ready: false, inventoryReady: false, stashReady: false, allflameReceiverReady: false, rewardDetected: false, junfengReady: false, bestiaryDetected: false, bestiaryInventoryReady: false, faustusDetected: false, foreground: null, gameBounds: null, reason: '', exitCode: null, failureCode: '', configurationIssueId: '' })
  }

  cleanup() {
    this.consumers.clear()
    this.consumerConfigs.clear()
    this.consumerRevisions.clear()
    this.startingChild = null
    this.stop('application_cleanup')
    this.listeners.clear()
  }
}
