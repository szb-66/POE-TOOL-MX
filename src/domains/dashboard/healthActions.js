const ACTIONABLE_STATUSES = new Set(['attention', 'error'])

const GAME_NOT_RUNNING_TEXT_PATTERN = /未检测到运行中的《流放之路\s*1》客户端|未检测到游戏窗口|未找到匹配的游戏窗口/

export const GAME_NOT_RUNNING_HEALTH_ITEM = Object.freeze({
  id: 'gameNotRunning',
  label: '未开启游戏',
  status: 'attention',
  text: '未检测到运行中的《流放之路 1》客户端',
  action: null
})

const HEALTH_ACTIONS = Object.freeze({
  shortcuts: Object.freeze({ type: 'settings', label: '配置快捷键', target: 'general' }),
  dpi: Object.freeze({ type: 'settings', label: '调整 DPI', target: 'system' }),
  python: Object.freeze({ type: 'help', label: '查看排障', target: 'faq-runtime' }),
  displays: Object.freeze({ type: 'help', label: '查看排障', target: 'faq-dpi' }),
  userData: Object.freeze({ type: 'help', label: '查看排障', target: 'faq-config-location' }),
  platform: Object.freeze({ type: 'help', label: '查看排障', target: 'faq-system-environment' }),
  administrator: Object.freeze({ type: 'help', label: '查看排障', target: 'faq-system-environment' }),
  network: Object.freeze({ type: 'help', label: '查看排障', target: 'faq-system-environment' })
})

export function healthActionForItem(item) {
  if (!ACTIONABLE_STATUSES.has(item?.status)) return null
  return HEALTH_ACTIONS[item?.id] || null
}

export function collapseAttentionHealthItems(healthItems = [], {
  gameDiagnosticReason = '',
  hasSpecificDiagnostic = false,
  serverMismatch = false,
  gameDisplayMode = null
} = {}) {
  const attentionItems = (Array.isArray(healthItems) ? healthItems : [])
    .filter(item => ACTIONABLE_STATUSES.has(item?.status))
  if (!attentionItems.length) return []

  const canCollapseGameNotRunning = !serverMismatch && !hasSpecificDiagnostic && !gameDisplayMode
  if (!canCollapseGameNotRunning) return attentionItems

  const explicitNotRunning = gameDiagnosticReason === 'not-running'
  const dpiAttention = attentionItems.find(item => item?.id === 'dpi')
  const dpiIsNotRunning = Boolean(
    dpiAttention
    && (explicitNotRunning || GAME_NOT_RUNNING_TEXT_PATTERN.test(String(dpiAttention.text || '')))
  )
  const hasOtherDpiFailure = Boolean(dpiAttention && !dpiIsNotRunning)

  const isNotRunningItem = (item) => {
    if (item?.id === 'dpi') return dpiIsNotRunning
    if (item?.id === 'gameDisplayMode') {
      if (hasOtherDpiFailure) return false
      return explicitNotRunning || GAME_NOT_RUNNING_TEXT_PATTERN.test(String(item.text || ''))
    }
    return false
  }

  const collapsed = []
  let insertedGameNotRunning = false
  for (const item of attentionItems) {
    if (isNotRunningItem(item)) {
      if (!insertedGameNotRunning) {
        collapsed.push({ ...GAME_NOT_RUNNING_HEALTH_ITEM })
        insertedGameNotRunning = true
      }
      continue
    }
    collapsed.push(item)
  }
  return collapsed
}
