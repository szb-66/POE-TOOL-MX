import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireServerId } from '../../shared/serverMode.js'

const root = fileURLToPath(new URL('../season/', import.meta.url))

// A server switch restarts Electron. Resolve only capabilities in this release.
export function activeSeason(server, directory = root) {
  const folder = path.join(directory, requireServerId(server))
  const file = path.join(folder, 'active.json')
  if (!fs.existsSync(file)) return null
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (state.server !== server || state.schemaVersion !== 1 || !state.patch || !state.leagueId) throw new Error('赛季索引与服务器不匹配')
  return state
}

export function seasonAsset(server, name, fallback, directory = root) {
  if (!Object.hasOwn(activeSeason(server, directory)?.modules || {}, name)) return fallback
  const target = path.join(directory, server, name)
  if (!fs.existsSync(target)) throw new Error(`赛季数据缺失 ${server}/${name}`)
  return target
}
