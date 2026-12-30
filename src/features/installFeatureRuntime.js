import { electronApi } from '@/api/electron.js'
import { useBagStore } from '@/stores/bag.js'
import { useBatchCraftingStore } from '@/stores/batchCrafting.js'
import { useChaosRecipeStore } from '@/stores/chaosRecipe.js'
import { useCombatStore } from '@/stores/combat.js'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller.js'
import { useFeatureModulesStore } from '@/stores/featureModules.js'
import { useJunfengStore } from '@/stores/junfeng.js'
import { useBestiaryStore } from '@/stores/bestiary.js'
import { usePriceCheckStore } from '@/stores/priceCheck.js'
import { useScriptStore } from '@/stores/script.js'
import { useStashPickupStore } from '@/stores/stashPickup.js'
import { useStoryStore } from '@/stores/story.js'
import { useFaustusStore } from '@/domains/faustus/faustusStore.js'
import { useMapTrackerStore } from '@/stores/mapTracker.js'
import { disposeBagAutomation, initBagAutomation, suspendNormalBagRuntime } from '@/utils/bagService.js'
import { disposeCombatAssist, initCombatAssist, stopCombatAssist } from '@/utils/combatService.js'
import { disposeMapMechanicRoller, initMapMechanicRoller, shutdownMapMechanicRoller } from '@/utils/mapMechanicRollerService.js'
import { updateShortcuts } from '@/utils/scriptService.js'
import { registerFeatureRuntimeAdapter, setFeatureShortcutSynchronizer } from './featureRuntime.js'
import { reportFeatureStartupEvent } from '@/utils/startupReporter.js'
import { currentServer } from '@/utils/serverContext.js'

const successful = result => result !== false && result?.success !== false

// 按需加载圣所运行时。
let sanctumStore = null
const loadSanctumStore = async () => {
  if (!sanctumStore) sanctumStore = (await import('@/domains/sanctum/sanctumStore.js')).useSanctumStore()
  return sanctumStore
}

export function installFeatureRuntime({ router }) {
  const featureStore = useFeatureModulesStore()
  const scriptStore = useScriptStore()
  const batchStore = useBatchCraftingStore()
  const bagStore = useBagStore()
  const stashStore = useStashPickupStore()
  const junfengStore = useJunfengStore()
  const bestiaryStore = useBestiaryStore()
  const combatStore = useCombatStore()
  const mechanicRollerStore = useMapMechanicRollerStore()
  const storyStore = useStoryStore()
  const chaosStore = useChaosRecipeStore()
  const priceStore = usePriceCheckStore()
  const faustusStore = useFaustusStore()
  const mapTrackerStore = useMapTrackerStore()
  const featureDisposers = new Map()
  const adapterDisposers = []
  const junfengConsumers = new Set()
  let junfengListenerDispose = null
  const bagListenerConsumers = new Set()
  let disposed = false

  function useBagListener(id) {
    if (disposed) return
    bagListenerConsumers.add(id)
  }
  function releaseBagListener(id) {
    bagListenerConsumers.delete(id)
    if (!bagListenerConsumers.size) disposeBagAutomation()
  }

  function featureEnabled(id) { return featureStore.isEnabled(id) }
  function setFeatureDisposer(id, disposers) {
    disposeFeature(id)
    const list = (Array.isArray(disposers) ? disposers : [disposers]).filter(item => typeof item === 'function')
    if (disposed) {
      list.reverse().forEach(dispose => { try { dispose() } catch {} })
      return
    }
    featureDisposers.set(id, () => list.reverse().forEach(dispose => { try { dispose() } catch {} }))
  }
  function disposeFeature(id) {
    featureDisposers.get(id)?.()
    featureDisposers.delete(id)
  }
  function useJunfengListener(id) {
    if (disposed) return
    junfengConsumers.add(id)
    if (!junfengListenerDispose) junfengListenerDispose = junfengStore.listen()
  }
  function releaseJunfengListener(id) {
    junfengConsumers.delete(id)
    if (!junfengConsumers.size) {
      junfengListenerDispose?.()
      junfengListenerDispose = null
    }
  }
  async function stopScriptMode(mode) {
    if (!scriptStore.isRunning || scriptStore.mode !== mode) return { success: true }
    const result = await electronApi.script.stop()
    if (!successful(result)) return result
    await electronApi.file.watcher.stop()
    scriptStore.reset()
    return { success: true }
  }
  async function collectResults(actions) {
    const settled = await Promise.allSettled(actions.map(action => action()))
    const errors = settled.flatMap(result => {
      if (result.status === 'rejected') return [result.reason?.message || String(result.reason)]
      return successful(result.value) ? [] : [result.value?.error || '停止操作失败']
    })
    return errors.length ? { success: false, error: errors.join('；') } : { success: true }
  }

  async function attachItems() {
    if (disposed) return { success: true }
    if (featureDisposers.has('items')) return { success: true }
    setFeatureDisposer('items', [
      batchStore.listen(),
      electronApi.batchCrafting.onScanRequested(() => {
        if (featureEnabled('items')) void router.push('/items')
      })
    ])
    return { success: true }
  }
  async function attachBagLocal() {
    if (disposed) return { success: true }
    if (!featureDisposers.has('bag')) {
      setFeatureDisposer('bag', [stashStore.listen(), bestiaryStore.listen()])
      useJunfengListener('bag')
      useBagListener('bag')
    }
    const results = await Promise.all([
      initBagAutomation({ restoreEnabled: true }),
      stashStore.initializeRuntime({ preserveEnabledOnFailure: true, restoreEnabled: true }),
      junfengStore.initializeRuntime({ preserveEnabledOnFailure: true, restoreEnabled: true }),
      bestiaryStore.initializeRuntime({ preserveEnabledOnFailure: true, restoreEnabled: true })
    ])
    const failure = results.find(result => !successful(result))
    return failure || { success: true }
  }
  async function attachBagChaosRecipe({ waitForAccount = null } = {}) {
    if (disposed) return { success: true }
    if (typeof waitForAccount === 'function') await waitForAccount()
    if (disposed || !featureEnabled('bag')) return { success: true }
    if (!featureDisposers.has('bag-chaos-recipe')) {
      setFeatureDisposer('bag-chaos-recipe', chaosStore.listenAutomation())
    }
    return chaosStore.initializeRuntime({ preserveEnabledOnFailure: true })
  }
  async function attachBag() {
    if (disposed) return { success: true }
    const localResult = await attachBagLocal()
    if (disposed || !successful(localResult)) return localResult
    // 商店配方恢复依赖官网账号与网络接口，失败时隔离记录而不阻断本地存取模块启用
    void attachBagChaosRecipe().catch(() => {})
    return { success: true }
  }
  async function attachCombat() {
    if (disposed) return { success: true }
    await Promise.all([initCombatAssist(), initMapMechanicRoller()])
    return { success: true }
  }
  async function attachPriceCheck() {
    if (disposed) return { success: true }
    if (!featureDisposers.has('price-check')) setFeatureDisposer('price-check', priceStore.listenOverlay())
    try { await priceStore.syncRuntime({ enabled: priceStore.settings.enabled }); return { success: true } }
    catch (error) { try { await priceStore.refreshStatus() } catch {}; return { success: false, error: error.message } }
  }
  async function attachFaustus() {
    if (disposed) return { success: true }
    if (!featureDisposers.has('faustus')) {
      setFeatureDisposer('faustus', faustusStore.listen({
        onBatchPreviewReady: () => {
          if (featureEnabled('faustus')) void router.push('/faustus')
        }
      }))
    }
    return faustusStore.initializeRuntime({ preserveEnabledOnFailure: true, restoreEnabled: true })
  }
  async function attachMapTracker() {
    if (disposed) return { success: true }
    if (!featureDisposers.has('map-tracker')) setFeatureDisposer('map-tracker', mapTrackerStore.listen())
    await mapTrackerStore.refresh()
    return { success: true }
  }
  async function attachStory() {
    if (disposed) return { success: true }
    if (!featureDisposers.has('story')) {
      setFeatureDisposer('story', [storyStore.listenClientEvents(), storyStore.listenOverlayEvents()])
    }
    if (storyStore.shouldAutoConnectClientEvents) void storyStore.ensureClientEventsListening()
    return { success: true }
  }

  const adapters = {
    sanctum: { isBusy: async () => (await loadSanctumStore()).busy, suspend: async () => (await loadSanctumStore()).suspend(), resume: async () => { await (await loadSanctumStore()).initialize(); return { success: true } } },
    items: {
      isBusy: () => (scriptStore.isRunning && scriptStore.mode === 'items') || batchStore.busy,
      suspend: async () => { const result = await collectResults([() => stopScriptMode('items'), () => batchStore.stopScan(), () => electronApi.window.closeOverlay()]); if (result.success) disposeFeature('items'); return result },
      resume: attachItems
    },
    map: { isBusy: () => scriptStore.isRunning && scriptStore.mode === 'map', suspend: () => collectResults([() => stopScriptMode('map'), () => electronApi.window.closeOverlay()]), resume: async () => ({ success: true }) },
    'map-tracker': { isBusy: () => Boolean(mapTrackerStore.activeRun), suspend: async () => { const result = await collectResults([() => mapTrackerStore.setEnabled(false), () => electronApi.mapTracker.controlOverlay('hide')]); if (result.success) disposeFeature('map-tracker'); return result }, resume: attachMapTracker },
    bag: {
      isBusy: () => bagStore.isStashing || stashStore.running || junfengStore.running || bestiaryStore.running || ['running', 'paused'].includes(chaosStore.automation.status),
      suspend: async () => {
        const result = await collectResults([
          () => suspendNormalBagRuntime({ persistDisable: false }),
          () => stashStore.stop(), () => junfengStore.stop(), () => bestiaryStore.stop(),
          () => electronApi.chaosRecipe.stopAutomation(), () => electronApi.chaosRecipe.closeOverlay(),
          () => stashStore.syncRuntime({ enabled: false }), () => junfengStore.sync({ enabled: false }),
          () => bestiaryStore.sync({ enabled: false }), () => chaosStore.syncRuntime({ enabled: false })
        ])
        if (result.success) { releaseBagListener('bag'); disposeFeature('bag'); disposeFeature('bag-chaos-recipe'); releaseJunfengListener('bag') }
        return result
      },
      resume: attachBag
    },
    combat: {
      isBusy: () => combatStore.running || combatStore.loopRunning || mechanicRollerStore.running,
      suspend: async () => {
        const result = await collectResults([
          () => stopCombatAssist({ persist: false, silent: true }),
          () => electronApi.combat.stopPortal(),
          () => shutdownMapMechanicRoller()
        ])
        if (result.success) {
          disposeCombatAssist()
          disposeMapMechanicRoller()
        }
        return result
      },
      resume: attachCombat
    },
    story: {
      isBusy: () => false,
      suspend: async () => {
        await storyStore.hideOverlay()
        disposeFeature('story')
        return { success: true }
      },
      resume: attachStory
    },
    'price-check': {
      isBusy: () => false,
      suspend: async () => { const result = await collectResults([() => priceStore.syncRuntime({ enabled: false }), () => electronApi.priceCheck.closeOverlay()]); if (result.success) { priceStore.clearResults(); disposeFeature('price-check') } return result },
      resume: attachPriceCheck
    },
    faustus: {
      isBusy: () => faustusStore.anyTaskRunning,
      suspend: async () => {
        const result = await collectResults([
          () => (faustusStore.anyTaskRunning ? faustusStore.stop() : { success: true }),
          () => faustusStore.syncRuntime({ enabled: false })
        ])
        if (result.success) {
          faustusStore.disconnect()
          disposeFeature('faustus')
        }
        return result
      },
      resume: attachFaustus
    }
  }

  for (const [id, adapter] of Object.entries(adapters)) adapterDisposers.push(registerFeatureRuntimeAdapter(id, adapter))
  setFeatureShortcutSynchronizer(() => updateShortcuts(null, { rollbackOnFailure: false }))

  async function initialize({ waitForBackground = null, waitForAccount = null } = {}) {
    if (disposed) return []
    const warnings = []
    const tasks = featureStore.enabledFeatures
      .filter(feature => !(currentServer.id === 'international' && currentServer.capabilities[feature.id]?.available === false))
      .map(async feature => {
        const adapter = adapters[feature.id]
        if (!adapter?.resume || disposed) return
        if (feature.id === 'map-tracker' && typeof waitForBackground === 'function') {
          await waitForBackground()
          if (disposed) return
        }
        if (feature.id === 'price-check' && typeof waitForAccount === 'function') {
          await waitForAccount()
          if (disposed) return
        }
        if (disposed) return
        reportFeatureStartupEvent(feature.id, 'started')
        try {
          const result = feature.id === 'bag'
            ? await attachBagLocal()
            : await adapter.resume()
          if (disposed) return
          reportFeatureStartupEvent(feature.id, successful(result) ? 'ready' : 'failed')
          if (!successful(result)) warnings.push({ name: feature.id, error: result?.error || '模块恢复失败' })
        } catch (error) {
          if (disposed) return
          reportFeatureStartupEvent(feature.id, 'failed')
          warnings.push({ name: feature.id, error: error?.message || String(error) })
        }
      })
    const bagEnabled = featureStore.enabledFeatures.some(feature => feature.id === 'bag')
    const recipeAvailable = !(currentServer.id === 'international' && currentServer.capabilities.recipe?.available === false)
    if (bagEnabled && recipeAvailable) {
      tasks.push((async () => {
        if (disposed) return
        if (typeof waitForAccount === 'function') await waitForAccount()
        if (disposed || !featureEnabled('bag')) return
        reportFeatureStartupEvent('recipe', 'started')
        try {
          const result = await attachBagChaosRecipe()
          if (disposed) return
          reportFeatureStartupEvent('recipe', successful(result) ? 'ready' : 'failed')
          if (!successful(result)) warnings.push({ name: 'recipe', error: result?.error || '商店配方恢复失败' })
        } catch (error) {
          if (disposed) return
          reportFeatureStartupEvent('recipe', 'failed')
          warnings.push({ name: 'recipe', error: error?.message || String(error) })
        }
      })())
    }
    await Promise.all(tasks)
    return warnings
  }

  function dispose() {
    const alreadyDisposed = disposed
    disposed = true
    for (const id of [...featureDisposers.keys()]) disposeFeature(id)
    bagListenerConsumers.clear()
    junfengListenerDispose?.()
    junfengListenerDispose = null
    adapterDisposers.splice(0).forEach(remove => remove())
    if (alreadyDisposed) return
    sanctumStore?.disconnect()
    disposeBagAutomation()
    disposeCombatAssist()
    disposeMapMechanicRoller()
    setFeatureShortcutSynchronizer(null)
  }

  return { initialize, dispose }
}
