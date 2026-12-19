/**
 * Purpose: 按需校准弹窗与校准控件的正确框选示意图元数据与「为什么框选这里」一句话说明。
 * 所有条目均覆盖绿框正确选区（doLabel）与红框常见误框禁区（dontLabel），帮助用户看图即懂、不误操作。
 */

export const CALIBRATION_GUIDE_ITEMS = Object.freeze({
  'inventory.grid': Object.freeze({
    id: 'inventory.grid',
    diagram: 'inventory-grid',
    title: '原生 12×5 背包外框示意图',
    why: '只框右侧原生 12×5（60 格）外框，助手靠总宽除 12、总高除 5 推算每格中心；框入国服左侧小背包或上方装备栏会把格子间距算歪。',
    doLabel: '正确：仅框右侧原生 12×5 格子外框',
    dontLabel: '勿框：国服左侧扩展包与上方装备栏',
    supportsAutoLocate: true
  }),
  'template.stash-title': Object.freeze({
    id: 'template.stash-title',
    diagram: 'stash-title',
    title: '仓库顶部静态标题示意图',
    why: '只框顶部固定不变的“仓库 / STASH”标题文字来判断面板是否打开；若框入下方物品格，东西一变就会识别失败。',
    doLabel: '正确：仅框顶部“仓库”固定标题字',
    dontLabel: '勿框：下方页签栏与动态物品格子',
    supportsAutoLocate: true
  }),
  'template.inventory-title': Object.freeze({
    id: 'template.inventory-title',
    diagram: 'inventory-title',
    title: '背包顶部静态标题示意图',
    why: '只框顶部固定不变的“背包 / INVENTORY”标题文字来判断面板是否打开；若框入下方装备栏或物品格，换装后就会识别失败。',
    doLabel: '正确：仅框顶部“背包”固定标题字',
    dontLabel: '勿框：下方装备栏与背包物品格',
    supportsAutoLocate: true
  }),
  'stash-grid.root': Object.freeze({
    id: 'stash-grid.root',
    diagram: 'stash-grid-root',
    title: '普通仓库页（文件夹外）网格示意图',
    why: '文件夹外普通仓库页顶缘较高，请紧贴 12×12（或 24×24）内部格子总外框框选，确保每格点击坐标居中不偏。',
    doLabel: '正确：紧贴普通仓库格子总外框',
    dontLabel: '勿框：上方标签栏与底部搜索框',
    supportsAutoLocate: true
  }),
  'stash-grid.folder': Object.freeze({
    id: 'stash-grid.folder',
    diagram: 'stash-grid-folder',
    title: '文件夹内仓库页网格示意图',
    why: '文件夹内仓库多了一排子页签导致网格整体下移，请按实际存放页签紧贴内部格子总外框框选。',
    doLabel: '正确：子页签下方的格子总外框',
    dontLabel: '勿框：顶部文件夹主/子两排页签',
    supportsAutoLocate: true
  }),
  'combat.potion.health': Object.freeze({
    id: 'combat.potion.health',
    diagram: 'orb-health',
    title: '左下生命球液面采样点示意图',
    why: '点在球内希望触发喝药的液面高度（约 55%~60% 偏内侧）：血量掉到该点以下颜色变暗时自动按药，避开边缘玻璃框与顶部白光。',
    doLabel: '正确：球内 55%~60% 纯红液面偏内侧',
    dontLabel: '勿点：外圈装饰框与顶部高光反光区',
    supportsAutoLocate: true
  }),
  'combat.potion.mana': Object.freeze({
    id: 'combat.potion.mana',
    diagram: 'orb-mana',
    title: '右下魔力球液面采样点示意图',
    why: '点在魔力球内希望触发喝药的液面高度（约 55%~60% 偏内侧）：魔力掉到该点以下颜色变暗时自动按药，避开边缘玻璃框与高光。',
    doLabel: '正确：球内 55%~60% 纯蓝液面偏内侧',
    dontLabel: '勿点：外圈装饰框与顶部高光反光区',
    supportsAutoLocate: true
  }),
  'combat.portal.position': Object.freeze({
    id: 'combat.portal.position',
    diagram: 'portal-center',
    title: '角色中心传送门点击点示意图',
    why: '开启回城卷轴后传送门会出现在角色头顶附近（屏幕水平居中、垂直约 45% 处），点在此处即可稳定进门且不误触底部技能栏。',
    doLabel: '正确：屏幕居中略偏上（传送门门洞）',
    dontLabel: '勿点：底部技能栏或过远空地',
    supportsAutoLocate: true
  }),
  'item.position': Object.freeze({
    id: 'item.position',
    diagram: 'item-position',
    title: '待制作装备正中心取点示意图',
    why: '自动洗练时鼠标会右键点通货、再左键点此处的目标装备，请点在通货页中央制作槽（或装备图标）正中心，窗口移动后需重取。',
    doLabel: '正确：待制作装备图标正中心',
    dontLabel: '勿点：装备格边缘或空白通货槽',
    supportsAutoLocate: false
  }),
  'currency.point': Object.freeze({
    id: 'currency.point',
    diagram: 'currency-point',
    title: '通货图标正中心取点示意图',
    why: '自动洗练时鼠标会右键点该通货、再左键点目标装备，请点在通货图标正中心（窗口移动或切换非通货页后需核对）。',
    doLabel: '正确：目标通货图标正中心',
    dontLabel: '勿点：堆叠数字边角或相邻通货格',
    supportsAutoLocate: false
  })
})

export function resolveCalibrationGuideMeta(key = '') {
  const normalized = String(key || '').trim()
  if (!normalized) return null
  if (CALIBRATION_GUIDE_ITEMS[normalized]) return CALIBRATION_GUIDE_ITEMS[normalized]
  if (normalized === 'stash-grid.any') return CALIBRATION_GUIDE_ITEMS['stash-grid.root']
  if (normalized === 'combat.potion.health.position') return CALIBRATION_GUIDE_ITEMS['combat.potion.health']
  if (normalized === 'combat.potion.mana.position') return CALIBRATION_GUIDE_ITEMS['combat.potion.mana']
  if (normalized.startsWith('currency.')) return CALIBRATION_GUIDE_ITEMS['currency.point']
  if (normalized.endsWith('.item-position') || normalized === 'item.position') {
    return CALIBRATION_GUIDE_ITEMS['item.position']
  }
  return null
}
