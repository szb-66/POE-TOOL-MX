import { ipcMain } from 'electron'
import { serializePobError } from '../pobExport/errors.js'

export function registerPobExportHandlers(service, { featureUsage = null } = {}) {
  for (const [channel, method] of [['pob-export-list-characters', 'listCharacters'], ['pob-export-build', 'exportBuild']]) {
    ipcMain.handle(channel, async (_event, input) => {
      try {
        const data = await service[method](input)
        if (method === 'exportBuild') {
          try { featureUsage?.record?.({ featureId: 'pob_export' }) } catch { /* ignore telemetry failure */ }
        }
        return { success: true, data }
      }
      catch (error) { return { success: false, error: serializePobError(error) } }
    })
  }
}
