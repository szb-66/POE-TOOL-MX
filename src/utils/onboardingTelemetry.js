/**
 * Purpose: 渲染层新手里程碑匿名上报封装（静默吞错，不影响主流程）。
 */
import { electronApi } from '../api/electron.js'

export function recordOnboardingCompleted({ api = electronApi } = {}) {
  try {
    const recorder = api?.system?.recordOnboardingMilestone
    if (typeof recorder !== 'function') return false
    if (api === electronApi && typeof globalThis.window?.electronAPI?.recordOnboardingMilestone !== 'function') {
      return false
    }
    void Promise.resolve(recorder({ event: 'onboarding_completed' })).catch(() => {})
    return true
  } catch {
    return false
  }
}
