/**
 * Purpose: 按需校准弹窗与校准控件的正确框选示意图元数据与「为什么框选这里」一句话说明。
 * 所有条目均覆盖绿框正确选区（doLabel）与红框常见误框禁区（dontLabel），帮助用户看图即懂、不误操作。
 */

export const CALIBRATION_GUIDE_ITEMS = Object.freeze({
  'inventory.grid': Object.freeze({
    id: 'inventory.grid',
    diagram: 'inventory-grid',
    title: '原生 12×5 背包外框示意图',
    why: '请先在游戏中打开背包界面（默认按 I），只框右侧原生 12×5（60 格）外框，助手靠总宽除 12、总高除 5 推算每格中心；框入国服左侧小背包或上方装备栏会把格子间距算歪。',
    doLabel: '正确：仅框右侧原生 12×5 格子外框',
    dontLabel: '勿框：国服左侧扩展包与上方装备栏',
    supportsAutoLocate: true
  }),
  'template.stash-title': Object.freeze({
    id: 'template.stash-title',
    diagram: 'stash-title',
    title: '仓库顶部静态标题参考',
    why: '请先在游戏中打开仓库界面，只框左侧顶部固定不变的“仓库 / STASH”标题文字来判断面板是否打开；若框入下方物品格，东西一变就会识别失败。',
    doLabel: '正确：仅框顶部“仓库”固定标题牌',
    dontLabel: '勿框：下方页签栏与动态物品格子',
    supportsAutoLocate: true
  }),
  'template.inventory-title': Object.freeze({
    id: 'template.inventory-title',
    diagram: 'inventory-title',
    title: '背包顶部「道具」标题参考',
    why: '请先在游戏中打开背包界面（默认按 I），只框右侧顶部固定不变的“道具”标题牌（国际服英文为 INVENTORY）来判断面板是否打开；若框入下方装备栏或物品格，换装后就会识别失败。',
    doLabel: '正确：仅框顶部“道具”（INVENTORY）固定标题牌',
    dontLabel: '勿框：下方装备栏与背包物品格',
    supportsAutoLocate: true
  }),
  'template.junfeng-reward-title': Object.freeze({
    id: 'template.junfeng-reward-title',
    diagram: 'junfeng-reward-title',
    title: '君锋镇异界冒险地图物品收获面板「奖励」标题参考',
    why: '请先在游戏内打开“君锋镇异界冒险的地图物品收获面板”（勿停留在普通仓库、异界冒险排图圆盘或镇子界面），再框选顶部“奖励”标题区域，用于确认收获面板已打开。',
    doLabel: '正确：收获面板顶部“奖励”标题牌',
    dontLabel: '勿框：下方 -1- 页签、12×11 物品格或排图圆盘',
    supportsAutoLocate: false
  }),
  'template.allflame-receiver-title': Object.freeze({
    id: 'template.allflame-receiver-title',
    diagram: 'allflame-receiver-title',
    title: '永火接收舱顶部标题示意',
    why: '请先在游戏内打开“永火接收舱”界面，再仅框选接收舱顶部的固定标题文字，不要框入下方可变化格子或背景。',
    doLabel: '正确：永火接收舱顶部固定标题文字',
    dontLabel: '勿框：下方物品格或普通仓库面板',
    supportsAutoLocate: false
  }),
  'template.faustus-merchant-title': Object.freeze({
    id: 'template.faustus-merchant-title',
    diagram: 'faustus-merchant-title',
    title: '浮士德「商人」面板识别模板参考',
    why: '请先在游戏内打开浮士德“商人”面板，推荐仅框选顶部固定不变的“商人”标题牌（国际服英文为 MERCHANT，也可框选下方“商店 / 收益”固定栏）；勿框下方会变化的数字页签或物品格，避免与普通仓库雷同或变动后失效。',
    doLabel: '正确：顶部“商人 / MERCHANT”固定标题牌',
    dontLabel: '勿框：下方动态市集页签栏与物品格',
    supportsAutoLocate: false
  }),
  'template.bestiary-bookmark': Object.freeze({
    id: 'template.bestiary-bookmark',
    diagram: 'bestiary-bookmark-title',
    title: '猎魔笔记「橙色兽骨书签」识别模板参考',
    why: '请先在游戏内打开猎魔笔记“已捕获的魔物”页签，手动框选右侧底部亮起的橙色兽骨书签图标区域；勿框上方其他未选中书签或左侧会变化的魔物卡片。',
    doLabel: '正确：右侧底部亮起的橙色兽骨书签',
    dontLabel: '勿框：上方其他书签页签与左侧魔物列表',
    supportsAutoLocate: false
  }),
  'bestiary.click-point': Object.freeze({
    id: 'bestiary.click-point',
    diagram: 'bestiary-click-point',
    title: '猎魔笔记首张魔物卡片执行坐标参考',
    why: '请先在游戏内打开猎魔笔记“已捕获的魔物”页签，点击拾取左上角第一张魔物卡片正中心；执行时助手会连续点击该位置取出魔物，后续卡片会自动补位。',
    doLabel: '正确：左上角第一张魔物卡片正中心',
    dontLabel: '勿点：顶部分类标题、卡片外空白或右侧书签栏',
    supportsAutoLocate: true
  }),
  'stash-grid.root': Object.freeze({
    id: 'stash-grid.root',
    diagram: 'stash-grid-root',
    title: '普通仓库页（文件夹外）网格示意图',
    why: '请先在游戏中打开普通仓库页（文件夹外），紧贴 12×12（或 24×24）内部格子总外框框选，确保每格点击坐标居中不偏。',
    doLabel: '正确：紧贴普通仓库格子总外框',
    dontLabel: '勿框：上方标签栏与底部搜索框',
    supportsAutoLocate: true
  }),
  'stash-grid.folder': Object.freeze({
    id: 'stash-grid.folder',
    diagram: 'stash-grid-folder',
    title: '文件夹内仓库页网格示意图',
    why: '请先在游戏中打开文件夹内的仓库页；文件夹内多了一排子页签导致网格整体下移，请紧贴子页签下方的格子总外框框选。',
    doLabel: '正确：子页签下方的格子总外框',
    dontLabel: '勿框：顶部文件夹主/子两排页签',
    supportsAutoLocate: true
  }),
  'junfeng.grid': Object.freeze({
    id: 'junfeng.grid',
    diagram: 'junfeng-grid',
    title: '君锋镇异界冒险地图物品收获面板 12×11 网格参考',
    why: '请先在游戏内打开“君锋镇异界冒险的地图物品收获面板”，紧贴下方 12×11（132 格）物品收获格子总外框从左上角拖到右下角。',
    doLabel: '正确：紧贴收获面板 12×11 物品格总外框',
    dontLabel: '勿框：顶部“奖励”标题、-1- 页签或底部按钮区',
    supportsAutoLocate: false
  }),
  'stash-tab.currency': Object.freeze({
    id: 'stash-tab.currency',
    diagram: 'stash-tab-list',
    title: '仓库根目录页签列表区域示意',
    why: '请先在游戏内打开仓库并展开左侧仓库页签列表，仅框选根目录页签的“图标 + 名称”文字内容区，用于做装与洗图前自动切到通货页。',
    doLabel: '正确：左侧列表内“图标 + 页签名称”内容区',
    dontLabel: '勿框：右侧滚动条、外围装饰框与仓库物品格',
    supportsAutoLocate: false
  }),
  'faustus.grid': Object.freeze({
    id: 'faustus.grid',
    diagram: 'faustus-grid',
    title: '浮士德市集 12×12 网格参考',
    why: '请先在游戏内打开浮士德市集界面（异步交易/商人页），紧贴左侧 12×12 完整市集格子总外框框选；该区域独立保存，不复用普通仓库坐标。',
    doLabel: '正确：紧贴浮士德市集 12×12 格子总外框',
    dontLabel: '勿框：上方页签栏与下方搜索/按钮区',
    supportsAutoLocate: false
  }),
  'sanctum.map-group': Object.freeze({
    id: 'sanctum.map-group',
    diagram: 'sanctum-map-group',
    title: '圣所地图识别校准区域示意',
    why: '请先在圣所内打开禁域地图，分别框选顶部稳定标题、覆盖全部房间与连线的地图范围、单个房间内框以及连线路径颜色样本。',
    doLabel: '正确：打开禁域地图后按项紧贴目标框选',
    dontLabel: '勿框：地图外场景或悬浮提示遮挡区',
    supportsAutoLocate: false
  }),
  'sanctum.embedded-hud': Object.freeze({
    id: 'sanctum.embedded-hud',
    diagram: 'sanctum-embedded-hud',
    title: '圣所地图内状态栏校准示意',
    why: '请保持圣所禁域地图与内嵌状态栏同时显示，分别框选右上角金币面板、坚毅/启迪完整模块、稳定装饰锚点以及状态/奖励图标范围。',
    doLabel: '正确：地图开启状态下的内嵌状态栏对应模块',
    dontLabel: '勿框：悬停展开后的浮层或会跳动的纯数字',
    supportsAutoLocate: false
  }),
  'sanctum.standalone-hud': Object.freeze({
    id: 'sanctum.standalone-hud',
    diagram: 'sanctum-standalone-hud',
    title: '圣所独立状态栏校准示意',
    why: '请在圣所场景内关闭禁域地图，露出独立状态栏与“禁域地图”入口文字后再逐项框选。',
    doLabel: '正确：关闭地图后的完整独立状态栏与入口文字',
    dontLabel: '勿框：开启地图时的内嵌状态栏位置',
    supportsAutoLocate: false
  }),
  'puzzle.inventory': Object.freeze({
    id: 'puzzle.inventory',
    diagram: 'puzzle-inventory',
    title: '6×10 碎片仓库网格示意',
    why: '请先打开对应的 6×10 碎片仓库界面，紧贴全部 60 格的外边框从左上角拖到右下角，再按需标定第 1/2 页页签点。',
    doLabel: '正确：紧贴 6×10 碎片格子总外框',
    dontLabel: '勿框：上方页签标题与外围装饰边框',
    supportsAutoLocate: false
  }),
  'puzzle.atlas': Object.freeze({
    id: 'puzzle.atlas',
    diagram: 'puzzle-atlas',
    title: '3×3 海图区网格示意',
    why: '请先打开海图拼图界面，紧贴中央完整 3×3 九格的外边框从左上角拖到右下角。',
    doLabel: '正确：紧贴完整 3×3 九格总外框',
    dontLabel: '勿框：外围按钮区或相邻碎片格',
    supportsAutoLocate: false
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
  'combat.auto-flask.bar': Object.freeze({
    id: 'combat.auto-flask.bar',
    diagram: 'flask-bar',
    title: '5 槽药剂栏校准示意图',
    why: '默认已按当前区服与游戏窗口分辨率自动定位；若实机预览中 5 个进度条检测框有偏差，只需框选 1~5 号药剂栏外框（或底部 5 槽黄色进度条带），助手会自动按窗口高度归一化保存。',
    doLabel: '正确：框选 1~5 号药剂栏外框或底部进度条带',
    dontLabel: '勿框：左侧生命球/功能菜单按钮列与右侧经验条',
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
    why: '请先在游戏中打开通货仓库页（或放有待制作装备的界面），点在中央制作槽（或装备图标）正中心，窗口移动后需重取。',
    doLabel: '正确：待制作装备图标正中心',
    dontLabel: '勿点：装备格边缘或空白通货槽',
    supportsAutoLocate: false
  }),
  'currency.point': Object.freeze({
    id: 'currency.point',
    diagram: 'currency-point',
    title: '通货图标正中心取点示意图',
    why: '请先在游戏中打开通货仓库页，点在目标通货图标正中心（窗口移动或切换非通货页后需核对）。',
    doLabel: '正确：目标通货图标正中心',
    dontLabel: '勿点：堆叠数字边角或相邻通货格',
    supportsAutoLocate: false
  }),
  'essence.item-position': Object.freeze({
    id: 'essence.item-position',
    diagram: 'essence-item-position',
    title: '精华仓库待制作装备正中心取点示意图',
    why: '请先在游戏中打开精华仓库页，点在底部中央装备槽内待制作装备正中心，窗口移动后需重取。',
    doLabel: '正确：底部中央装备槽内待制作物品正中心',
    dontLabel: '勿点：装备槽边框、空白区或周围精华格',
    supportsAutoLocate: false
  }),
  'essence.position': Object.freeze({
    id: 'essence.position',
    diagram: 'essence-position',
    title: '目标精华图标正中心取点示意图',
    why: '请先在游戏中打开精华仓库页（或放有目标精华的仓库页），点在目标精华图标正中心（避开堆叠数字边角与相邻格子），窗口移动后需重取。',
    doLabel: '正确：目标精华图标正中心',
    dontLabel: '勿点：堆叠数字边角或相邻精华格',
    supportsAutoLocate: false
  }),
  'harvest.item-position': Object.freeze({
    id: 'harvest.item-position',
    diagram: 'harvest-item-position',
    title: '花园工艺被制作物品位置取点示意图',
    why: '请先在游戏中打开花园工艺台并将待制作装备放入中间装备槽，点在装备正中心；助手会在每次点击工艺按钮后移到此处读取装备词缀。',
    doLabel: '正确：花园工艺台中间装备槽内装备正中心',
    dontLabel: '勿点：左侧工艺条目列表、右侧命能栏或下方工艺按钮',
    supportsAutoLocate: false
  }),
  'harvest.craft-button': Object.freeze({
    id: 'harvest.craft-button',
    diagram: 'harvest-craft-button',
    title: '花园工艺「工艺」按钮取点示意图',
    why: '请先在游戏中打开花园工艺台并选中目标工艺条目，点在中间装备槽下方「工艺(非绑定)」按钮正中心；启动后助手会反复点击该按钮并读取装备词缀。',
    doLabel: '正确：中间装备槽下方「工艺(非绑定)」按钮正中心',
    dontLabel: '勿点：上方装备槽、左侧工艺条目列表或右侧命能栏',
    supportsAutoLocate: false
  })
})

export function resolveCalibrationGuideMeta(key = '') {
  const normalized = String(key || '').trim()
  if (!normalized) return null
  if (CALIBRATION_GUIDE_ITEMS[normalized]) return CALIBRATION_GUIDE_ITEMS[normalized]
  if (normalized === 'template.bestiary-bookmark-title') return CALIBRATION_GUIDE_ITEMS['template.bestiary-bookmark']
  if (normalized === 'stash-grid.any') return CALIBRATION_GUIDE_ITEMS['stash-grid.root']
  if (normalized === 'combat.potion.health.position') return CALIBRATION_GUIDE_ITEMS['combat.potion.health']
  if (normalized === 'combat.potion.mana.position') return CALIBRATION_GUIDE_ITEMS['combat.potion.mana']
  if (normalized === 'essence.action-position') return CALIBRATION_GUIDE_ITEMS['essence.position']
  if (normalized === 'harvest.action-position') return CALIBRATION_GUIDE_ITEMS['harvest.craft-button']
  if (normalized.startsWith('currency.')) return CALIBRATION_GUIDE_ITEMS['currency.point']
  if (normalized.endsWith('.item-position') || normalized === 'item.position') {
    return CALIBRATION_GUIDE_ITEMS['item.position']
  }
  return null
}
