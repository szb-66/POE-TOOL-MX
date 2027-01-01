// Journal and IPC boundaries both use this allowlist. Never serialize a raw stack or URL.
export const pages = [
  'other', 'dashboard', 'items', 'bag', 'sanctum', 'map', 'combat', 'story', 'regex',
  'craft-planner', 'price-check', 'stash-valuation', 'valuable-bases', 'faustus',
  'tools', 'pob-export', 'challenges', 'localization', 'settings', 'bag-stash-overlay'
]
export const phases = ['request', 'show', 'paint', 'input', 'click', 'ipc', 'active', 'launch', 'progress']
export const kinds = ['MAIN_LOOP_STALL', 'RENDERER_STALL', 'RENDERER_UNRESPONSIVE', 'BAG_DISPLAY_SLOW', 'BAG_START_SLOW']
const integer = n => Number.isSafeInteger(n) && n >= 0 && n <= 86400000
const versionRe = /^[0-9A-Za-z._-]{1,32}$/

// Short stable source ID plus line/column. Resolve against the same build with sourceId(basename).
export function sourceId(url) {
  let hash = 0
  for (const c of url.split(/[?#]/)[0].split(/[\\/]/).pop()) hash = (31 * hash + c.charCodeAt(0)) | 0
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function rendererFrames(stack) {
  if (typeof stack !== 'string') return []
  return Array.from(stack.slice(0, 8192).matchAll(/(file:\/\/[^\n()]+?\.m?js):(\d+):(\d+)/gi),
    ([, url, line, col]) => sourceId(url) + ':' + line + ':' + col).slice(0, 4)
}

export function cleanEvidence(raw) {
  if (!kinds.includes(raw?.kind) || !integer(raw.ms) || !Number.isSafeInteger(raw.at)) return
  const times = {}
  for (const phase of phases) {
    if (integer(raw.times?.[phase])) times[phase] = raw.times[phase]
  }
  const map = raw.map
  const validMap = ['minute', 'stash', 'initial', 'prices', 'run', 'revision'].includes(map?.stage)
    && [map.rows, map.count, map.total].every(integer)
  const clientVersion = typeof raw.clientVersion === 'string' && versionRe.test(raw.clientVersion)
    ? raw.clientVersion
    : undefined
  return {
    map: validMap ? { stage: map.stage, rows: map.rows, count: map.count, total: map.total, running: map.running === true } : undefined,
    kind: raw.kind, at: raw.at, ms: raw.ms, times,
    page: pages.includes(raw.page) ? raw.page : 'other',
    ...(clientVersion ? { clientVersion } : {}),
    frames: Array.isArray(raw.frames)
      ? raw.frames.filter(f => typeof f === 'string' && /^[a-f0-9]{8}:\d{1,8}:\d{1,8}$/.test(f)).slice(0, 4) : []
  }
}

export function stallReport(raw, replay) {
  const data = cleanEvidence(raw)
  if (!data) return
  const { kind, page, ms, frames, times, at, map } = data
  const recent = map && ('map=' + map.stage + (map.running ? '+' : '') + ' rows=' + map.rows + ' runs=' + map.count + ' sumMs=' + map.total)
  const segments = Object.entries(times).map(([key, value]) => key + '=' + value).join(' ')
  const stack = frames.length ? 'liveStack=' + frames.slice(0, recent && segments ? 1 : 3).join(',') : 'noStack'
  return {
    moduleKey: kind === 'MAIN_LOOP_STALL' ? 'ipc_main' : page === 'challenges' ? 'challenges' : 'renderer_runtime',
    errorCode: kind,
    stage: replay ? 'watchdog.replay' : kind === 'MAIN_LOOP_STALL' ? 'watchdog.recovered' : 'watchdog.live',
    message: [page, 'ms=' + ms, 'at=' + at, recent, stack, segments].filter(Boolean).join(' ')
  }
}
