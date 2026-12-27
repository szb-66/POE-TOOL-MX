export const CHART_REGION_ALIASES_VERSION = 'S30-2026-12-27-multilang'

export const CHART_REGION_ALIASES = Object.freeze([
  ['AbyssalPlain', '深渊平原', ['深海平原', 'Abyssal Plain']],
  ['Anchorfield', '锚地', ['定錨點', 'Anchorfield']],
  ['BrineKingsDomain', '惊海之王的领域', ['海王领域', '海洋王的領域', "Brine King's Domain"]],
  ['ClamInfestedShelf', '巨蛤礁岸', ['蛤蜊海架', '蛤蜊之架', 'Clam-infested Shelf', 'Clam-Infested Shelf']],
  ['DivingShoals', '浅滩海域', ['深海浅滩', '潛水沙洲', 'Diving Shoals']],
  ['EldritchDepths', '古灵深渊', ['異能深溝', 'Eldritch Depths']],
  ['HazardousDepths', '危险深渊', ['险恶深渊', '危機海淵', 'Hazardous Depths']],
  ['InfestedBathyspheres', '被感染的潜航球', ['感染潜航球', '感染潛水球', 'Infested Bathyspheres']],
  ['KisharasRest', '琪莎拉之息', ['琪莎拉安息处', '奇夏拉安眠地', "Kishara's Rest"]],
  ['LostRuins', '失落遗迹', ['失落遺跡', 'Lost Ruins']],
  ['PelagicAbyss', '远洋深渊', ['遠洋深淵', 'Pelagic Abyss']],
  ['SeafloorRidges', '海床山脊', ['海底山脊', 'Seafloor Ridges']],
  ['SeaPillars', '海上石柱', ['海之柱', '海洋之柱', 'Sea Pillars']],
  ['SunkenTotems', '沉没图腾', ['沉沒圖騰', 'Sunken Totems']],
  ['UnderseaGroves', '海底庄园', ['海底林地', '海底幽林', 'Undersea Groves']],
  ['UnremarkableSeabed', '平庸海床', ['无趣海床', '平凡海床', 'Unremarkable Seabed']]
].map(([type, displayName, aliases]) => Object.freeze({
  type,
  displayName,
  englishName: aliases.find((alias) => /^[A-Za-z][A-Za-z' -]*$/.test(alias)) || displayName,
  aliases: Object.freeze([...new Set([displayName, ...aliases])])
})))

export const CHART_BASE_TYPES = Object.freeze([
  '金沙海床海图', '珊瑚密林海图', '珊瑚暗礁海图', '热泉裂口海图',
  '沙質海床海圖', '珊瑚林海圖', '珊瑚礁海圖', '海底熱泉海圖',
  'Sandy Seabed Chart', 'Coral Forest Chart', 'Coral Reef Chart', 'Thermal Vents Chart'
])

export const CHART_SHAPE_ALIASES_VERSION = 'S30-multilang-2026-12-27'

export const CHART_FRAGMENT_COPY_FIELDS = Object.freeze({
  category: '物品类别',
  categoryValue: '海图',
  shape: '海图形状'
})

// 游戏复制文本（简/繁/英）与市集过滤目录使用多套文案，显式保留以防漏判。
const shape = (id, puzzleType, gameLabel, tradeLabel, extraAliases = []) => Object.freeze({
  id,
  puzzleType,
  label: gameLabel,
  gameLabel,
  tradeLabel,
  englishLabel: extraAliases.find((alias) => /^[A-Za-z]+$/.test(alias)) || '',
  aliases: Object.freeze([...new Set([gameLabel, tradeLabel, ...extraAliases])])
})

export const CHART_SHAPES = Object.freeze([
  shape('1', 'endpoint', '端点', '结束', ['終點', 'End']),
  shape('2', 'corner', '角落', '角落', ['轉角', 'Corner']),
  shape('3', 'straight', '直线', '直线', ['直線', 'Straight']),
  shape('4', 'tee', '节点', '交汇', ['交界處', 'Junction']),
  shape('5', 'cross', '交叉', '岔路', ['十字口', 'Crossing'])
])

const normalized = (value) => String(value || '').normalize('NFKC').replace(/\s+/g, '').trim().toLowerCase()

export function resolveChartShape(value) {
  const key = normalized(value)
  return CHART_SHAPES.find((shape) => shape.aliases.some((alias) => normalized(alias) === key)) || null
}

const CHART_CATEGORY_FIELD_NAMES = new Set(['物品类别', '物品种类', '物品種類', '物品類別', 'itemclass'].map(normalized))
const CHART_CATEGORY_VALUES = new Set(['海图', '海圖', 'charts', 'chart'].map(normalized))
const CHART_SHAPE_FIELD_NAMES = new Set(['海图形状', '海圖形狀', 'chartshape'].map(normalized))

export function parseCopiedChartFragment(value) {
  const lines = String(value || '')
    .normalize('NFKC')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const field = allowedNames => {
    const line = lines.find(candidate => {
      const sep = candidate.indexOf(':')
      return sep > 0 && allowedNames.has(normalized(candidate.slice(0, sep)))
    })
    return line ? line.slice(line.indexOf(':') + 1).trim() : ''
  }
  const category = field(CHART_CATEGORY_FIELD_NAMES)
  const shapeLabel = field(CHART_SHAPE_FIELD_NAMES)
  if (!CHART_CATEGORY_VALUES.has(normalized(category))) {
    return { isChart: false, type: null, shapeLabel, shape: null }
  }
  const resolved = resolveChartShape(shapeLabel)
  return {
    isChart: true,
    type: resolved?.puzzleType || null,
    shapeLabel,
    shape: resolved
  }
}

export function chartShapeAliasesByPuzzleType() {
  return Object.fromEntries(CHART_SHAPES.map(entry => [entry.puzzleType, [...entry.aliases]]))
}

export function chartFragmentCopyProtocol() {
  return {
    fields: { ...CHART_FRAGMENT_COPY_FIELDS },
    aliasesByType: chartShapeAliasesByPuzzleType()
  }
}

export function chartRegionByType(value) {
  const key = String(value || '').trim()
  return CHART_REGION_ALIASES.find((region) => region.type === key) || null
}
