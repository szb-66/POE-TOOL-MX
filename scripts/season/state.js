import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { getServer } from '../../shared/serverMode.js'
import { parseRepoeVersion } from '../generateItemFootprints.js'

export const hash = input => createHash('sha256').update(input).digest('hex')
export const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
export function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID()
  fs.writeFileSync(temp, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n')
  fs.renameSync(temp, file)
}

export function digest(file) {
  if (!fs.existsSync(file)) return null
  const stat = fs.lstatSync(file)
  if (stat.isFile()) return hash(fs.readFileSync(file))
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('不接受链接或特殊文件 ' + file)
  return hash(JSON.stringify(fs.readdirSync(file).sort().map(name => [name, digest(path.join(file, name))])))
}

export function pinned(source, dir) {
  const file = path.resolve(dir, source.path)
  if (!/^[a-f0-9]{64}$/.test(source.sha256) || digest(file) !== source.sha256) throw new Error('来源缺失或 SHA-256 不匹配 ' + file)
  return file
}

export async function detect(m, dir) {
  const url = getServer(m.server).origin + '/api/leagues?type=main&realm=pc'
  const index = 'https://repoe-fork.github.io/Traditional%20Chinese/'
  const download = async url => {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error(url + ' HTTP ' + response.status)
    return response.text()
  }
  let leagues, version, observedAt, fingerprint
  if (m.discovery) {
    const capture = read(pinned(m.discovery, dir))
    if (capture.url !== url || capture.server !== m.server) throw new Error('官方赛季来源串服')
    ;({ leagues, version, observedAt, fingerprint } = capture)
  } else {
    if (m.offline) throw new Error('离线模式需要 discovery')
    const [raw, html] = await Promise.all([download(url), download(index)])
    const payload = JSON.parse(raw)
    leagues = payload.leagues || payload
    version = parseRepoeVersion(html)
    observedAt = new Date().toISOString()
    fingerprint = hash(html)
  }
  const now = Date.now()
  const age = now - Date.parse(observedAt)
  if (!(age >= 0 && age < 86400000) || !/^[a-f0-9]{64}$/.test(fingerprint || '')) throw new Error('缺少有效版本指纹或采样超过 24 小时')
  if (typeof version !== 'string' || !(version === m.patch || version.startsWith(m.patch + '.'))) throw new Error('版本不匹配 ' + version)
  const target = leagues.find(l => l.id === m.leagueId && (!l.realm || l.realm === 'pc'))
  if (!target || !target.startAt || !(Date.parse(target.startAt) <= now) ||
      (target.endAt && !(Date.parse(target.endAt) > now)) || /^((Hardcore|SSF )?Standard|Hardcore)$/i.test(target.id)) {
    throw new Error('官方赛季未开放、已结束或缺少开服时间 ' + leagues.map(l => l.id).join(', '))
  }
  if (m.opensAt && !(Date.parse(m.opensAt) <= now && Date.parse(m.opensAt) >= Date.parse(target.startAt))) throw new Error('实际开服时间未到或早于官方时间')
  return { url, version, fingerprint, observedAt, league: target }
}

export function locations(root, server) {
  return {
    active: path.join(root, 'electron/season', server),
    site: path.join(root, 'website', 'season-' + server + '.js')
  }
}
export const snapshot = paths => Object.fromEntries(Object.entries(paths).map(([k, file]) => [k, digest(file)]))
export function assertSnapshot(paths, expected) {
  if (JSON.stringify(snapshot(paths)) !== JSON.stringify(expected)) throw new Error('快照已变更，拒绝覆盖或回退')
}

// Copy candidates first, keep both originals until both renames and backend have succeeded.
export function switchFiles(paths, target, after) {
  const changes = []
  try {
    for (const [key, file] of Object.entries(paths)) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = file + '.new-' + randomUUID()
      const backup = file + '.old-' + randomUUID()
      const change = { file, temp, backup }
      changes.push(change)
      if (fs.existsSync(target[key])) fs.cpSync(target[key], temp, { recursive: true })
      if (fs.existsSync(file)) fs.renameSync(file, backup)
      if (fs.existsSync(temp)) fs.renameSync(temp, file)
      change.installed = true
    }
    assertSnapshot(paths, snapshot(target))
    after()
  } catch (error) {
    for (const { file, backup, installed } of changes.reverse()) {
      if (installed) fs.rmSync(file, { recursive: true, force: true })
      if (fs.existsSync(backup)) fs.renameSync(backup, file)
    }
    throw error
  } finally {
    for (const { temp } of changes) fs.rmSync(temp, { recursive: true, force: true })
  }
  for (const { backup } of changes) fs.rmSync(backup, { recursive: true, force: true })
}
