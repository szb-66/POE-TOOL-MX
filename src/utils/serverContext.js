import { serverContext } from '../../shared/serverMode.js'
export const currentServer = globalThis.window?.electronAPI?.serverContext || serverContext()
export function getActiveServerContext() {
  return globalThis.window?.electronAPI?.serverContext || currentServer
}
export const canUseGameInput = feature => {
  const server = getActiveServerContext()
  return server.id === 'cn' || server.capabilities?.[feature]?.gameInputAvailable === true
}
