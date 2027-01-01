import { ref } from 'vue'

export const SKILL_KIND_LABELS = Object.freeze({
  active: '主动',
  support: '辅助'
})

export const SKILL_COLOR_LABELS = Object.freeze({
  red: '红色',
  green: '绿色',
  blue: '蓝色',
  white: '白色'
})

const CJK_RE = /[\u3400-\u9fff]/u

// 覆盖 3.30 全量 838 条技能名称及常见台服异体字的轻量繁转简映射，确保离线/纯英文客户端输入繁体亦可搜索。
const TRADITIONAL_TO_SIMPLIFIED_PAIRS =
  '蹤踪奧奥術术鬥斗鏈链氣气擊击輔辅發发飽饱風风獲获時时強强靈灵藥药騰腾貝贝達达約约備备彈弹鋼钢鐵铁論论蠱蛊閃闪現现襲袭電电湧涌凍冻軍军團团連连牆墙護护淨净脈脉衝冲錘锤錐锥壞坏傷伤潔洁體体殘残蒼苍懺忏載载徹彻懲惩衛卫續续間间總总煉炼囂嚣結结動动雙双虛虚雲云龍龙捲卷傳传導导輸输縛缚紋纹釣钓鉤钩純纯記记戰战錯错師师躍跃亂乱盜盗獵猎網网階阶點点擴扩場场釋释觸触鑿凿釘钉喚唤聖圣蕩荡瀆渎斷断對对壓压範范圍围圖图額额節节鑄铸禦御羈羁絆绊飛飞臺台靂雳長长槍枪滅灭熱热線线奮奋銳锐環环憤愤渦涡獻献輻辐蝕蚀負负復复賦赋剛刚膚肤鎖锁穩稳齊齐迴回響响爾尔褻亵貫贯輝辉譜谱歸归詭诡詐诈陰阴謀谋過过轉转寶宝號号義义轟轰劍剑複复制製燼烬毀毁會会淵渊縫缝暈晕覆复勵励極极裝装應应幾几紀纪儀仪堅坚決决減减擋挡將将掃扫緊紧敗败華华準准熾炽靜静滯滞鐮镰擲掷劇剧絕绝爭争難难匱匮稜棱卻却離离婭娅綿绵斂敛鍊炼獄狱蟲虫凜凛斬斩換换厲厉橫横滿满燒烧燬毁甦苏視视綻绽內内規规則则壘垒脹胀貧贫啟启韌韧傾倾瀉泻巖岩報报驅驱滲渗門门隕陨癱瘫瘓痪頂顶災灾統统優优誘诱頑顽嚇吓脅胁縮缩無无犧牺鮮鲜惡恶穢秽洩泄兇凶縱纵幟帜與与煙烟霧雾異异恆恒餌饵變变遠远殞殒柵栅籬篱覺觉狀状態态劑剂誠诚夥伙終终創创鋒锋週周專专詛诅罰罚嚴严衞卫鈎钩鋭锐羣群啓启沖冲燄焰檯台髮发裡里裏里衆众爲为於于'

const TRADITIONAL_TO_SIMPLIFIED = new Map()
for (let index = 0; index + 1 < TRADITIONAL_TO_SIMPLIFIED_PAIRS.length; index += 2) {
  const trad = TRADITIONAL_TO_SIMPLIFIED_PAIRS[index]
  const simp = TRADITIONAL_TO_SIMPLIFIED_PAIRS[index + 1]
  if (!TRADITIONAL_TO_SIMPLIFIED.has(trad)) {
    TRADITIONAL_TO_SIMPLIFIED.set(trad, simp)
  }
}

export function normalizeSkillSearchText(value) {
  const raw = String(value || '')
    .trim()
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .toLocaleLowerCase('zh-CN')
  if (!raw || !CJK_RE.test(raw)) return raw
  let out = ''
  for (const ch of raw) {
    out += TRADITIONAL_TO_SIMPLIFIED.get(ch) || ch
  }
  return out
}

export function gemSlugFromSourcePath(sourcePath) {
  return String(sourcePath || '').trim().replace(/^\/(?:cn|us)\//, '')
}

const cnGemBySlug = new Map()
const enGemBySlug = new Map()
const slugByGemId = new Map()
const slugByGemName = new Map()
const loadedCatalogs = new Map()
const catalogPromises = new Map()

// 响应式版本号：异步按需加载词库完成后递增，驱动依赖 resolveSkillForServer 的 computed 自动刷新
export const skillCatalogVersion = ref(0)

function indexCatalog(serverId, data) {
  const targetMap = serverId === 'international' ? enGemBySlug : cnGemBySlug
  for (const skill of data?.skills || []) {
    const slug = gemSlugFromSourcePath(skill.sourcePath)
    if (!slug) continue
    targetMap.set(slug, skill)
    if (skill.id) slugByGemId.set(skill.id, slug)
    if (skill.name) slugByGemName.set(skill.name, slug)
  }
}

function importSkillCatalogModule(serverId) {
  // Vite 开发态将 JSON 转为 ESM JS（text/javascript），带 { with: { type: 'json' } } 会触发浏览器严格 MIME 报错；
  // 纯 Node 环境（单测等）则仍需 JSON import attribute。
  if (typeof import.meta.env !== 'undefined') {
    return serverId === 'international'
      ? import('./skillCatalog.international.json')
      : import('./skillCatalog.json')
  }
  return serverId === 'international'
    ? import('./skillCatalog.international.json', { with: { type: 'json' } })
    : import('./skillCatalog.json', { with: { type: 'json' } })
}

function loadRawSkillCatalog(serverId = 'cn') {
  const normalized = serverId === 'international' ? 'international' : 'cn'
  if (loadedCatalogs.has(normalized)) return Promise.resolve(loadedCatalogs.get(normalized))
  if (!catalogPromises.has(normalized)) {
    const task = importSkillCatalogModule(normalized).then(module => {
      const data = module?.default || module || { skills: [] }
      indexCatalog(normalized, data)
      loadedCatalogs.set(normalized, data)
      skillCatalogVersion.value += 1
      return data
    }).catch(error => {
      catalogPromises.delete(normalized)
      throw error
    })
    catalogPromises.set(normalized, task)
  }
  return catalogPromises.get(normalized)
}

export async function loadSkillCatalog(serverId = 'cn') {
  const normalized = serverId === 'international' ? 'international' : 'cn'
  if (normalized === 'international') {
    const [, intlData] = await Promise.all([
      loadRawSkillCatalog('cn'),
      loadRawSkillCatalog('international')
    ])
    return intlData
  }
  return loadRawSkillCatalog('cn')
}

export async function ensureSkillCatalogsLoaded(serverId = null) {
  if (serverId === 'cn') {
    return loadRawSkillCatalog('cn')
  }
  await Promise.all([loadRawSkillCatalog('cn'), loadRawSkillCatalog('international')])
  if (serverId === 'international') {
    return loadedCatalogs.get('international') || null
  }
}

export function getLoadedSkillCatalog(serverId = 'cn') {
  const normalized = serverId === 'international' ? 'international' : 'cn'
  return loadedCatalogs.get(normalized) || null
}

function extractLocalizedClientName(aliases, ...keys) {
  if (!aliases || typeof aliases.get !== 'function') return ''
  for (const key of keys) {
    if (!key) continue
    const displayText = typeof aliases.get(key)?.displayText === 'string'
      ? aliases.get(key).displayText.trim()
      : ''
    // 仅当客户端词典返回含中文（CJK）的有效译名时采用，避免纯英文短路或未命中英文回退覆盖内置中文
    if (displayText && CJK_RE.test(displayText)) {
      return displayText
    }
  }
  return ''
}

export function resolveSkillSlug(skill) {
  void skillCatalogVersion.value
  if (!skill || typeof skill !== 'object') return ''
  if (typeof skill.gemSlug === 'string' && skill.gemSlug) {
    if (cnGemBySlug.size === 0 && enGemBySlug.size === 0) return skill.gemSlug
    if (cnGemBySlug.has(skill.gemSlug) || enGemBySlug.has(skill.gemSlug)) return skill.gemSlug
  }
  if (skill.gemId && slugByGemId.has(skill.gemId)) {
    return slugByGemId.get(skill.gemId)
  }
  if (skill.gemId && skill.name && slugByGemName.has(skill.name)) {
    return slugByGemName.get(skill.name)
  }
  return ''
}

export function resolveSkillForServer(skill, serverId = 'cn', aliases = null) {
  void skillCatalogVersion.value
  if (!skill || typeof skill !== 'object') return skill
  const normalized = serverId === 'international' ? 'international' : 'cn'
  if (skill.gemId || skill.gemSlug) {
    if (normalized === 'international') {
      if (!loadedCatalogs.has('cn') || !loadedCatalogs.has('international')) {
        void ensureSkillCatalogsLoaded().catch(() => {})
      }
    } else if (!loadedCatalogs.has('cn')) {
      void loadRawSkillCatalog('cn').catch(() => {})
    }
  }
  const slug = resolveSkillSlug(skill)
  if (!slug) {
    if (skill.gemId && (!loadedCatalogs.has('cn') || !loadedCatalogs.has('international'))) {
      void ensureSkillCatalogsLoaded().catch(() => {})
    }
    return { ...skill, displayName: skill.name || '' }
  }
  const cnGem = cnGemBySlug.get(slug) || null
  const enGem = enGemBySlug.get(slug) || null
  const targetGem = normalized === 'international' ? (enGem || cnGem) : (cnGem || enGem)
  if (!targetGem) {
    if (normalized === 'international') {
      void ensureSkillCatalogsLoaded().catch(() => {})
    } else if (!loadedCatalogs.has('cn')) {
      void loadRawSkillCatalog('cn').catch(() => {})
    }
    return { ...skill, gemSlug: slug, displayName: skill.name || '' }
  }
  const cnName = cnGem?.name || ''
  const enName = enGem?.name || ''
  const localizedClientName = normalized === 'international'
    ? extractLocalizedClientName(aliases, enName, targetGem.name, skill.name)
    : ''
  const displayName = normalized === 'international'
    ? (localizedClientName || cnName || enName || skill.name || '')
    : (cnName || targetGem.name || skill.name || '')
  return {
    ...skill,
    gemSlug: slug,
    gemId: targetGem.id,
    name: displayName,
    displayName,
    ...(cnName ? { cnName } : {}),
    ...(enName ? { enName } : {}),
    color: targetGem.color || skill.color,
    requiredLevel: targetGem.requiredLevel ?? skill.requiredLevel,
    kind: targetGem.kind || skill.kind
  }
}

export function skillSuggestionLabel(skill) {
  return `${skill.displayName || skill.name}(${skill.requiredLevel})`
}

export function searchSkillCatalog(skills, query, limit = 30, aliases = new Map()) {
  void skillCatalogVersion.value
  const rawQuery = String(query || '').trim()
  if (!rawQuery) return []
  const needle = rawQuery.toLocaleLowerCase('zh-CN')
  const normalizedNeedle = normalizeSkillSearchText(rawQuery)
  const candidates = []

  for (const skill of Array.isArray(skills) ? skills : []) {
    if (!skill || typeof skill !== 'object') continue
    const slug = gemSlugFromSourcePath(skill.sourcePath) || resolveSkillSlug(skill)
    const cnGem = slug ? cnGemBySlug.get(slug) : null
    const enGem = slug ? enGemBySlug.get(slug) : null
    const cnName = skill.cnName || cnGem?.name || ''
    const enName = skill.enName || enGem?.name || ''
    const aliasEntry = aliases?.get?.(enName) || aliases?.get?.(skill.name)
    const localizedClientName = extractLocalizedClientName(aliases, enName, skill.name)
    const displayName = localizedClientName || cnName || skill.name || ''
    const searchTerms = [...new Set([
      displayName,
      cnName,
      enName,
      skill.name,
      ...(aliasEntry?.aliases || [])
    ].filter(Boolean))]

    let matched = false
    let startsWith = false
    for (const term of searchTerms) {
      const lower = String(term).toLocaleLowerCase('zh-CN')
      const normalized = normalizeSkillSearchText(term)
      if (lower.includes(needle) || normalized.includes(normalizedNeedle)) {
        matched = true
        if (lower.startsWith(needle) || normalized.startsWith(normalizedNeedle)) {
          startsWith = true
        }
      }
    }
    if (!matched) continue

    const secondaryEn = enName || (skill.name && skill.name !== displayName ? skill.name : '')
    const suggestionTitle = secondaryEn && secondaryEn !== displayName
      ? `${displayName} / ${secondaryEn}`
      : displayName

    candidates.push({
      startsWith,
      item: {
        ...skill,
        displayName,
        ...(cnName ? { cnName } : {}),
        ...(enName ? { enName } : {}),
        value: skillSuggestionLabel({ ...skill, displayName: suggestionTitle })
      }
    })
  }

  return candidates
    .sort((left, right) => {
      return Number(!left.startsWith) - Number(!right.startsWith)
        || left.item.requiredLevel - right.item.requiredLevel
        || left.item.displayName.localeCompare(right.item.displayName, 'zh-CN')
    })
    .slice(0, Math.max(1, Number(limit) || 30))
    .map(entry => entry.item)
}

export function applySkillCatalogSelection(skill, selected) {
  if (!skill || !selected) return skill
  const gemSlug = gemSlugFromSourcePath(selected.sourcePath) || (typeof selected.gemSlug === 'string' ? selected.gemSlug : '')
  Object.assign(skill, {
    name: selected.name,
    color: selected.color,
    gemId: selected.id,
    ...(gemSlug ? { gemSlug } : {}),
    requiredLevel: selected.requiredLevel,
    kind: selected.kind
  })
  return skill
}

export function updateSkillFreeText(skill, value) {
  if (!skill) return skill
  skill.name = String(value ?? '')
  if (skill.gemId || skill.gemSlug) {
    delete skill.gemId
    delete skill.gemSlug
    delete skill.requiredLevel
    delete skill.kind
  }
  return skill
}
