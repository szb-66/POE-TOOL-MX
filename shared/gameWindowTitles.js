export const DEFAULT_GAME_WINDOW_TITLES = Object.freeze(['流放之路', 'Path of Exile', '流亡黯道'])

export const DEFAULT_GAME_WINDOW_PROCESS_NAMES = Object.freeze([
  'PathOfExile.exe',
  'PathOfExile_x64.exe',
  'PathOfExileSteam.exe',
  'PathOfExile_x64Steam.exe',
  'PathOfExileEGS.exe',
  'PathOfExile_x64EGS.exe',
  'PathOfExile_x64Tencent.exe',
  'PathOfExileTencent.exe',
  'PathOfExile_KG.exe',
  'PathOfExile_x64_KG.exe',
  'PathOfExile_x64KG.exe',
  'PathOfExile_x64Garena.exe',
  'PathOfExileGarena.exe',
  'PathOfExileTW.exe',
  'PathOfExile_x64TW.exe'
])

export const GAME_WINDOW_DEFAULTS_SCHEMA_VERSION = 3

const EXCLUDED_POE2_WINDOW_TITLE_PATTERNS = Object.freeze([
  /(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])/i,
  /流放之路\s*[:：\-\s]*降[临臨]/,
  /流放之路\s*2(?=$|[^\d])/,
  /流亡黯道\s*2(?=$|[^\d])/
])

const EXCLUDED_POE2_PROCESS_NAME_PATTERN = /^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$/i

export function isExcludedPoe2WindowTitle(title) {
  const normalizedTitle = String(title || '').trim()
  if (!normalizedTitle) return false
  return EXCLUDED_POE2_WINDOW_TITLE_PATTERNS.some(pattern => pattern.test(normalizedTitle))
}

export function isExcludedPoe2ProcessName(processName) {
  const normalized = String(processName || '').trim().split(/[\\/]/).pop() || ''
  if (!normalized) return false
  return EXCLUDED_POE2_PROCESS_NAME_PATTERN.test(normalized)
}

export function isExcludedPoe2Window(title, processName = '') {
  return isExcludedPoe2WindowTitle(title) || isExcludedPoe2ProcessName(processName)
}

export function validateGameWindowTitles(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return { valid: false, titles: [], error: '至少需要保留一个游戏窗口名称' }
  }

  const titles = []
  const seen = new Set()
  for (const entry of value) {
    const title = String(entry ?? '').trim()
    if (!title) return { valid: false, titles: [], error: '游戏窗口名称不能为空' }
    const key = title.toLocaleLowerCase()
    if (seen.has(key)) return { valid: false, titles: [], error: `游戏窗口名称“${title}”重复` }
    seen.add(key)
    titles.push(title)
  }
  return { valid: true, titles, error: '' }
}

export function validateGameWindowProcessNames(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return { valid: false, processNames: [], error: '至少需要保留一个游戏客户端进程名' }
  }

  const processNames = []
  const seen = new Set()
  for (const entry of value) {
    const processName = String(entry ?? '').trim().split(/[\\/]/).pop() || ''
    if (!processName) return { valid: false, processNames: [], error: '游戏客户端进程名不能为空' }
    const key = processName.toLocaleLowerCase()
    if (seen.has(key)) return { valid: false, processNames: [], error: `游戏客户端进程名“${processName}”重复` }
    seen.add(key)
    processNames.push(processName)
  }
  return { valid: true, processNames, error: '' }
}

export function normalizeGameWindowTitles(value) {
  const result = validateGameWindowTitles(value)
  return result.valid ? result.titles : [...DEFAULT_GAME_WINDOW_TITLES]
}

export function normalizeGameWindowProcessNames(value) {
  const result = validateGameWindowProcessNames(value)
  return result.valid ? result.processNames : [...DEFAULT_GAME_WINDOW_PROCESS_NAMES]
}

export function mergeBuiltinGameWindowTitles(
  existingTitles,
  {
    defaults = DEFAULT_GAME_WINDOW_TITLES,
    schemaVersion = 0
  } = {}
) {
  const fallbackDefaults = normalizeGameWindowTitles(defaults)
  const validation = validateGameWindowTitles(existingTitles)
  if (!validation.valid) {
    return { titles: [...fallbackDefaults], migrated: true }
  }
  const current = validation.titles
  if (Number(schemaVersion) >= GAME_WINDOW_DEFAULTS_SCHEMA_VERSION) {
    return { titles: current, migrated: false }
  }
  const seen = new Set(current.map(item => item.toLocaleLowerCase()))
  const merged = [...current]
  for (const item of fallbackDefaults) {
    const key = item.toLocaleLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(item)
    }
  }
  return { titles: merged, migrated: true }
}

export function mergeBuiltinGameWindowProcessNames(
  existingProcessNames,
  {
    defaults = DEFAULT_GAME_WINDOW_PROCESS_NAMES,
    schemaVersion = 0
  } = {}
) {
  const fallbackDefaults = normalizeGameWindowProcessNames(defaults)
  const validation = validateGameWindowProcessNames(existingProcessNames)
  if (!validation.valid) {
    return { processNames: [...fallbackDefaults], migrated: true }
  }
  const current = validation.processNames
  if (Number(schemaVersion) >= GAME_WINDOW_DEFAULTS_SCHEMA_VERSION) {
    return { processNames: current, migrated: false }
  }
  const seen = new Set(current.map(item => item.toLocaleLowerCase()))
  const merged = [...current]
  for (const item of fallbackDefaults) {
    const key = item.toLocaleLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(item)
    }
  }
  return { processNames: merged, migrated: true }
}

export function gameWindowTitlePriority(title, configuredTitles = DEFAULT_GAME_WINDOW_TITLES) {
  const normalizedTitle = String(title || '').trim().toLocaleLowerCase()
  if (!normalizedTitle || isExcludedPoe2WindowTitle(normalizedTitle)) return -1
  const titles = normalizeGameWindowTitles(configuredTitles)
  return titles.findIndex(expected => normalizedTitle.includes(expected.toLocaleLowerCase()))
}

export function isGameWindowTitle(title, configuredTitles = DEFAULT_GAME_WINDOW_TITLES) {
  return gameWindowTitlePriority(title, configuredTitles) >= 0
}

export function isGameWindowProcessName(processName, configuredProcessNames = DEFAULT_GAME_WINDOW_PROCESS_NAMES) {
  const normalized = String(processName || '').trim().toLocaleLowerCase().split(/[\\/]/).pop() || ''
  if (!normalized || isExcludedPoe2ProcessName(normalized)) return false
  return normalizeGameWindowProcessNames(configuredProcessNames)
    .some(expected => normalized === String(expected).trim().toLocaleLowerCase())
}

export function isGameWindowCandidate(
  title,
  processName,
  configuredTitles = DEFAULT_GAME_WINDOW_TITLES,
  configuredProcessNames = DEFAULT_GAME_WINDOW_PROCESS_NAMES
) {
  return isGameWindowTitle(title, configuredTitles) && isGameWindowProcessName(processName, configuredProcessNames)
}
