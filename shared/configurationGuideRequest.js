import { CRAFTING_CURRENCY_CATALOG } from './craftingCurrencyCatalog.js'

const MODULES = new Set(['items', 'map'])
const ACTIONS = new Set(['start'])
const ISSUE_IDS = new Set([
  'inventory.grid',
  'stash-tab.currency',
  ...CRAFTING_CURRENCY_CATALOG.map(entry => `currency.${entry.key}`)
])
const FAILURE_CODES = new Set([
  'CURRENCY_TYPE_MISMATCH',
  'CURRENCY_NOT_FOUND',
  'CONFIGURATION_MISSING',
  'MAP_PARSE_FAILED',
  'MAP_NOT_FOUND_IN_INVENTORY',
  'TARGET_NOT_FOUND',
  'TARGET_NAME_EMPTY',
  'TARGET_NOT_UNIQUE',
  'DISPLAY_ENVIRONMENT_CHANGED',
  'DPI_ENVIRONMENT_CHANGED'
])

function sanitizeShortText(value, maxLength) {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return cleaned ? cleaned.slice(0, maxLength) : ''
}

export function sanitizeOverlayGuideRequest(request = {}) {
  const moduleId = String(request?.moduleId || '')
  const actionId = String(request?.actionId || '')
  const focusIssueId = String(request?.focusIssueId || '')
  if (!MODULES.has(moduleId) || !ACTIONS.has(actionId) || !ISSUE_IDS.has(focusIssueId)) return null
  const rawFailureCode = String(request?.failureCode || '').trim().toUpperCase().replace(/-/g, '_')
  const failureCode = FAILURE_CODES.has(rawFailureCode) ? rawFailureCode : ''
  const expected = sanitizeShortText(request?.expected, 60)
  const actual = sanitizeShortText(request?.actual, 60)
  const reason = sanitizeShortText(request?.reason, 160)
  return Object.freeze({
    moduleId,
    actionId,
    focusIssueId,
    ...(failureCode ? { failureCode } : {}),
    ...(expected ? { expected } : {}),
    ...(actual ? { actual } : {}),
    ...(reason ? { reason } : {})
  })
}
