const NON_BLOCKING_PATTERN = /^(?:未识别数据[:：]|未识别词缀|该角色使用特殊天赋树|星团珠宝节点由官网|国际服导出使用独立 PoB)/u
const UNRECOGNIZED_EQUIPMENT_PATTERN = /(?:未识别传奇身份|未识别底材|未识别的装备|传奇身份存在歧义|底材存在歧义)/u

export const NEW_UNIQUE_WORKAROUND_HINT =
  '已从官网拉取到角色数据，但存在阻断导出的未识别装备。如遇新赛季尚未收录的传奇装备，可先在游戏内将其暂时放入背包、切换地图等待官网同步后重新导出其余构筑，导入 PoB 后再手动补上该装备。'

export function groupPobExportErrors({ warnings = [], blockingIssues = [], nonBlockingWarnings = [] } = {}) {
  const safeWarnings = Array.isArray(warnings) ? warnings.filter(Boolean) : []
  const explicitBlocking = Array.isArray(blockingIssues) ? blockingIssues.filter(Boolean) : []
  const explicitNonBlocking = Array.isArray(nonBlockingWarnings) ? nonBlockingWarnings.filter(Boolean) : []

  let blocking = explicitBlocking
  let nonBlocking = explicitNonBlocking

  if (!blocking.length && !nonBlocking.length && safeWarnings.length) {
    blocking = safeWarnings.filter(item => !NON_BLOCKING_PATTERN.test(String(item)))
    nonBlocking = safeWarnings.filter(item => NON_BLOCKING_PATTERN.test(String(item)))
  }

  const hasUnrecognizedEquipment = blocking.some(item => UNRECOGNIZED_EQUIPMENT_PATTERN.test(String(item)))

  return {
    blockingIssues: blocking,
    nonBlockingWarnings: nonBlocking,
    hasUnrecognizedEquipment,
    workaroundHint: hasUnrecognizedEquipment ? NEW_UNIQUE_WORKAROUND_HINT : ''
  }
}
