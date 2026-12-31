import { ipcMain, shell } from 'electron'
import { serializeAdvisorError } from '../pobAdvisor/runtime.js'
import { openExternalUrl } from '../window/externalLinks.js'

export function registerPobAdvisorHandlers(service, getMainWindow, { featureUsage = null, onboardingTelemetry = null, openTradeWindow = null } = {}) {
  const openOfficialTrade = async (text) => {
    if (typeof openTradeWindow === 'function') {
      return await openTradeWindow(text)
    }
    await openExternalUrl((target) => shell.openExternal(target), text)
    return { opened: true, url: text, mode: 'external' }
  }
  const operations = {
    status: input => service.getStatus(input || {}),
    'refresh-online-status': () => service.refreshOnlineStatus(),
    'set-compute-mode': input => service.setComputeMode(input || {}),
    'clear-session': () => service.clearCurrentSession(),
    'active-task': () => service.probeBackgroundRecovery(),
    'cancel-task': () => service.cancelActiveTask(),
    analyze: input => service.analyze(input),
    recalculate: input => service.recalculate(input),
    'parse-mercenary': input => service.parseMercenaryInput(input),
    'cancel-analyze': () => service.cancelAnalysis(),
    'scan-trade-slot': input => service.scanTradeSlot(input),
    'scan-trade-top': input => service.scanTradeTopSlots(input),
    'scan-watchers-eye': input => service.scanWatchersEyeCombo(input),
    'open-watchers-eye-trade': async input => {
      const resolved = await service.resolveWatchersEyeTradeUrl(input || {})
      const text = String(resolved?.url || '').trim()
      if (!/^https:\/\/(?:poe\.game\.qq\.com|www\.pathofexile\.com)\/trade\//i.test(text)) {
        throw new Error('仅允许打开官方市集链接')
      }
      await openOfficialTrade(text)
      return { opened: true, url: text, isShortLink: Boolean(resolved?.isShortLink) }
    },
    'open-reference-trade': async input => {
      const resolved = await service.resolveReferenceTradeUrl(input || {})
      const text = String(resolved?.url || '').trim()
      if (!/^https:\/\/(?:poe\.game\.qq\.com|www\.pathofexile\.com)\/trade\//i.test(text)) {
        throw new Error('仅允许打开官方市集链接')
      }
      await openOfficialTrade(text)
      return { opened: true, url: text, isShortLink: Boolean(resolved?.isShortLink) }
    },
    'cancel-trade': () => service.cancelTradeScan(),
    'travel-to-hideout': input => service.travelToHideout(input),
    'simulate-bundle': input => service.simulateBundle(input),
    'ai-config-get': () => service.getAiConfig(),
    'ai-config-save': input => service.saveAiConfig(input),
    'ai-ask': input => service.askAi(input),
    'open-trade-url': async url => {
      const text = String(url || '').trim()
      if (!/^https:\/\/(?:poe\.game\.qq\.com|www\.pathofexile\.com)\/trade\//i.test(text)) {
        throw new Error('仅允许打开官方市集链接')
      }
      await openOfficialTrade(text)
      return { opened: true }
    }
  }

  for (const [name, operation] of Object.entries(operations)) {
    ipcMain.handle(`pob-advisor:${name}`, async (event, input) => {
      const owner = getMainWindow()
      if (!owner || owner.isDestroyed() || event.sender !== owner.webContents ||
        event.senderFrame !== owner.webContents.mainFrame) {
        return { success: false, error: { code: 'ACCESS_DENIED', message: '只允许主窗口调用构筑提升推荐' } }
      }
      try {
        const data = await operation(input)
        if (name === 'analyze') {
          try { featureUsage?.record?.({ featureId: 'pob_advisor' }) } catch { /* ignore telemetry failure */ }
        }
        return { success: true, data }
      } catch (error) {
        if (error?.code === 'RATE_LIMITED' || error?.code === 'TRADE_RATE_LIMITED') {
          try { onboardingTelemetry?.recordError?.('RATE_LIMITED') } catch { /* ignore telemetry failure */ }
        }
        return { success: false, error: serializeAdvisorError(error) }
      }
    })
  }

  const forwardToMain = (channel, payload) => {
    const owner = getMainWindow()
    try {
      if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed?.()) {
        owner.webContents.send(channel, payload)
      }
    } catch { /* ignore closed window */ }
  }

  service.on('progress', progress => forwardToMain('pob-advisor:progress', progress))
  service.on('stage-result', stageResult => forwardToMain('pob-advisor:stage-result', stageResult))
  service.on('task-finished', finished => forwardToMain('pob-advisor:task-finished', finished))
}
