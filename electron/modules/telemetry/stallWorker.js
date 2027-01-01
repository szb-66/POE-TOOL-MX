import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import { cleanEvidence, sourceId } from './stallEvidence.js'

const file = workerData.file
const clientVersion = typeof workerData.clientVersion === 'string' ? workerData.clientVersion.trim() : ''
const pending = new Map()
const last = new Map()
const now = Date.now
const cooldown = 10 * 60_000

function save() {
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify([...pending.values()]), { mode: 0o600 })
    fs.renameSync(file + '.tmp', file)
  } catch { /* read-only profile: still deliver from memory */ }
}

function deliver(data, replay = false) {
  parentPort.postMessage({ data, replay })
}

try {
  if (fs.statSync(file).size <= 32768) {
    const rawEntries = JSON.parse(fs.readFileSync(file, 'utf8')).slice(-12)
    let pruned = false
    for (const raw of rawEntries) {
      const data = cleanEvidence(raw)
      const versionMatches = !clientVersion || data?.clientVersion === clientVersion
      if (data && versionMatches && data.at <= now() && now() - data.at < 86400000) {
        pending.set(data.at, data)
        last.set(data.kind, data.at)
        deliver(data, true)
      } else {
        pruned = true
      }
    }
    if (pruned) save()
  }
} catch { /* missing or corrupt journal */ }

// A burst ends after a 10s gap. Count elapsed work, excluding gaps between calls.
let burst
function summary(at) {
  if (!burst || (!burst.start && at - burst.end > 10000)) return
  const { stage, rows, count, total, start } = burst
  return { stage, rows, count, total: total + (start ? Math.max(0, at - start) : 0), running: !!start }
}

function record(raw, defer = false) {
  const data = cleanEvidence({
    ...raw,
    ...(clientVersion ? { clientVersion } : {}),
    map: summary(now())
  })
  if (!data || now() - (last.get(data.kind) || 0) < cooldown) return
  last.set(data.kind, now())
  while (pending.has(data.at)) data.at++
  if (pending.size >= 12) pending.delete(pending.keys().next().value)
  pending.set(data.at, data)
  save()
  if (!defer) deliver(data)
  return data
}

// No debugger pause and no listening port. Sample only while main is already late.
async function sampleMain() {
  let session
  try {
    const { Session } = await import('node:inspector/promises')
    session = new Session()
    session.connectToMainThread()
    await session.post('Profiler.enable')
    await session.post('Profiler.start')
    await new Promise(resolve => setTimeout(resolve, 200))
    const { profile } = await session.post('Profiler.stop')
    const nodes = new Map(profile.nodes.map(n => [n.id, n]))
    const parents = new Map()
    for (const node of nodes.values()) for (const id of node.children || []) parents.set(id, node)
    const frames = []
    let node = profile.nodes.reduce((a, b) => b.hitCount > a.hitCount ? b : a)
    while (node && frames.length < 4) {
      const { url, lineNumber, columnNumber } = node.callFrame
      if (/^file:.*\.m?[cj]?js$/i.test(url)) frames.push(sourceId(url) + ':' + (lineNumber + 1) + ':' + (columnNumber + 1))
      node = parents.get(node.id)
    }
    return frames
  } catch { return [] } finally { session?.disconnect() }
}

let beat = 0
let context = {}
let incident
let tick = now()
parentPort.on('message', msg => {
  if (msg.type === 'context') {
    context = msg.context
  } else if (msg.type === 'mapStart') {
    if (!burst || msg.at - burst.end > 10000 || msg.at - burst.first > 30000) {
      burst = { first: msg.at, count: 0, total: 0 }
    }
    burst.count++
    burst.rows = msg.rows
    burst.stage = msg.stage
    burst.start = msg.at
  } else if (msg.type === 'mapEnd' && burst?.start) {
    burst.total += Math.max(0, msg.at - burst.start)
    burst.end = msg.at
    burst.start = 0
  } else if (msg.type === 'ack') {
    if (pending.delete(msg.at)) save()
  } else if (msg.type === 'event') {
    record(msg.data)
  } else if (msg.type === 'heartbeat') {
    if (incident) {
      if (beat) incident.ms = Math.max(incident.ms, msg.at - beat)
      incident.map = summary(msg.at) || incident.map
      if (Object.keys(msg.context.times).length) incident.times = msg.context.times
      save()
      deliver(incident)
      incident = null
    }
    beat = msg.at
    context = msg.context
  } else if (msg.type === 'reset') {
    beat = 0
    burst = null
    if (incident) {
      pending.delete(incident.at)
      save()
      incident = null
    }
  } else if (msg.type === 'shutdown') {
    if (msg.discardIncident && incident) {
      pending.delete(incident.at)
      save()
      incident = null
    }
    clearInterval(watchdogTimer)
    parentPort.close()
    process.exit(0)
  }
})

const watchdogTimer = setInterval(() => {
  const at = now()
  // Both threads late indicates sleep/system suspension, not evidence of a blocked main.
  if (at - tick > 1500 || at < tick) {
    beat = 0
    burst = null
    if (incident) {
      pending.delete(incident.at)
      save()
      incident = null
    }
  }
  tick = at
  if (!beat || incident || at - beat < 3500) return
  incident = record({ ...context, kind: 'MAIN_LOOP_STALL', at, ms: at - beat }, true)
  if (!incident) return
  const current = incident
  void sampleMain().then(frames => {
    if (incident === current && frames.length) {
      current.frames = frames
      save()
    }
  }).catch(() => {})
}, 500)
