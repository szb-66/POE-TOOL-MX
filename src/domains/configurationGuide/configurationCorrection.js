import { runWithConfigurationGuide } from './configurationGuideStore.js'
import { configurationIssuesFromFailure } from './configurationFailures.js'

export function openConfigurationCorrectionGuide({
  moduleId,
  actionId,
  title = '重新配置自动化',
  actionLabel = '完成配置',
  continueLabel,
  completeSubtitle,
  collect,
  execute,
  onComplete,
  failure
} = {}) {
  const issues = configurationIssuesFromFailure({ moduleId, actionId, ...failure })
  if (!issues.length) return { success: false, configurationRequired: false, ignored: true }
  const hasExecute = typeof execute === 'function'
  return runWithConfigurationGuide({
    moduleId,
    actionId,
    title,
    actionLabel,
    continueLabel: continueLabel || (hasExecute ? '' : '完成'),
    completeSubtitle: completeSubtitle || (hasExecute ? '' : '配置已更新，点击下方“完成”关闭弹窗，回到游戏后重试操作。'),
    closeOnly: !hasExecute,
    focusIssueId: issues[0].id,
    forcedIssues: issues,
    collect,
    onComplete,
    execute: hasExecute ? execute : undefined
  })
}
