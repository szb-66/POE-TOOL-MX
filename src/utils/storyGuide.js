import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { isKnownStoryAreaId, normalizeStoryAreaId } from '../../shared/storyAreaCatalog.js'
import { resolveSkillForServer, resolveSkillSlug } from '../domains/story/skillCatalog.js'
import {
  BUILTIN_STORY_STANDARD_ID,
  createBuiltinSkillPresets,
  createBuiltinStoryPreset,
  isUnmodifiedV1BuiltinStoryPreset,
  STORY_BUILTIN_SEED_VERSION
} from '../domains/story/storyDefaultPresets.js'
export const STORY_STORAGE_KEY = 'storyGuide:v1'
export const STORY_CONTEXT_STORAGE_KEY = 'storyGuide:context:v1'
export const STORY_VERSION = 2
export { STORY_BUILTIN_SEED_VERSION }
export const DEFAULT_STORY_PRESET_ID = 'default'
export const DEFAULT_SKILL_PRESET_ID = 'default'
export const SKILL_COLORS = ['red', 'green', 'blue', 'white']

export function reorderItemsById(items, movedId, destinationIndex) {
  const sourceIndex = items.findIndex(item => item.id === movedId)
  if (sourceIndex < 0 || !Number.isInteger(destinationIndex) || !items.length) return false
  const finalIndex = Math.min(Math.max(destinationIndex, 0), items.length - 1)
  if (sourceIndex === finalIndex) return false
  const [moved] = items.splice(sourceIndex, 1)
  items.splice(finalIndex, 0, moved)
  return true
}

let fallbackId = 0

export function createStoryId(prefix = 'story') {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return `${prefix}-${uuid}`
  fallbackId += 1
  return `${prefix}-${Date.now().toString(36)}-${fallbackId.toString(36)}`
}

function normalizeName(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function normalizeStep(raw) {
  if (typeof raw === 'string') return { id: createStoryId('step'), text: raw }
  const step = {
    id: typeof raw?.id === 'string' && raw.id ? raw.id : createStoryId('step'),
    text: typeof raw?.text === 'string' ? raw.text : ''
  }
  const areaId = normalizeStoryAreaId(raw?.areaId)
  if (areaId && isKnownStoryAreaId(areaId)) step.areaId = areaId
  return step
}

export function normalizeSkill(raw) {
  const skill = {
    id: typeof raw?.id === 'string' && raw.id ? raw.id : createStoryId('skill'),
    name: typeof raw?.name === 'string' ? raw.name : '',
    color: SKILL_COLORS.includes(raw?.color) ? raw.color : 'red'
  }
  const requiredLevel = Number(raw?.requiredLevel)
  if (
    typeof raw?.gemId === 'string' && raw.gemId
    && Number.isInteger(requiredLevel) && requiredLevel >= 1 && requiredLevel <= 100
    && ['active', 'support'].includes(raw?.kind)
  ) {
    skill.gemId = raw.gemId
    const slug = resolveSkillSlug(raw)
    if (slug) skill.gemSlug = slug
    skill.requiredLevel = requiredLevel
    skill.kind = raw.kind
  }
  return skill
}

function normalizeSkillGroup(raw) {
  return {
    id: typeof raw?.id === 'string' && raw.id ? raw.id : createStoryId('group'),
    name: typeof raw?.name === 'string' ? raw.name : '',
    skills: Array.isArray(raw?.skills) ? raw.skills.map(normalizeSkill) : []
  }
}

function normalizeChapter(raw, index) {
  return {
    id: typeof raw?.id === 'string' && raw.id ? raw.id : createStoryId('chapter'),
    name: typeof raw?.name === 'string' ? raw.name : `章节 ${index + 1}`,
    steps: Array.isArray(raw?.steps) ? raw.steps.map(normalizeStep) : []
  }
}

function normalizeStoryProgress(preset) {
  const flow = buildStoryFlow(preset.chapters)
  const current = flow.find(item => item.step.id === preset.currentStepId)
  if (current) {
    preset.currentChapterId = current.chapter.id
  } else {
    const selectedChapter = preset.chapters.find(chapter => chapter.id === preset.currentChapterId)
    const fallback = selectedChapter?.steps.length
      ? flow.find(item => item.chapter.id === selectedChapter.id)
      : flow[0]
    preset.currentChapterId = fallback?.chapter.id || selectedChapter?.id || preset.chapters[0]?.id || null
    preset.currentStepId = fallback?.step.id || null
  }

  const viewedChapter = preset.chapters.find(chapter => chapter.id === preset.viewedChapterId)
  preset.viewedChapterId = viewedChapter?.id || preset.currentChapterId || preset.chapters[0]?.id || null
  return preset
}

function normalizeStoryPreset(raw, index = 0) {
  return normalizeStoryProgress({
    id: typeof raw?.id === 'string' && raw.id ? raw.id : (index === 0 ? DEFAULT_STORY_PRESET_ID : createStoryId('story-preset')),
    name: normalizeName(raw?.name, index === 0 ? '默认剧情' : `剧情预设 ${index + 1}`),
    chapters: Array.isArray(raw?.chapters) ? raw.chapters.map(normalizeChapter) : [],
    currentChapterId: typeof raw?.currentChapterId === 'string' ? raw.currentChapterId : null,
    currentStepId: typeof raw?.currentStepId === 'string' ? raw.currentStepId : null,
    viewedChapterId: typeof raw?.viewedChapterId === 'string' ? raw.viewedChapterId : null
  })
}

function normalizeSkillPreset(raw, index = 0) {
  return {
    id: typeof raw?.id === 'string' && raw.id ? raw.id : (index === 0 ? DEFAULT_SKILL_PRESET_ID : createStoryId('skill-preset')),
    name: normalizeName(raw?.name, index === 0 ? '默认技能' : `技能预设 ${index + 1}`),
    chapterSkills: Array.isArray(raw?.chapterSkills)
      ? raw.chapterSkills.map(slot => ({
          skillGroups: Array.isArray(slot?.skillGroups) ? slot.skillGroups.map(normalizeSkillGroup) : []
        }))
      : []
  }
}

export function normalizePurchasedSkillKey(input) {
  const raw = typeof input === 'string'
    ? input
    : (typeof input?.name === 'string' ? input.name : (typeof input?.displayName === 'string' ? input.displayName : ''))
  let text = String(raw || '')
    .replace(/\u3000/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''

  // 循环剥离尾部纯粹的等级/章节后缀，保留主动/辅助/强辅区分
  const trailingMetaPatterns = [
    /\s*\(\s*\d{1,3}\s*\)$/,
    /\s*\(\s*(?:lv\.?|level|等级)\s*\d{1,3}\s*\)$/i,
    /\s*\(\s*(?:act\s*\d+|a\d+|第?\s*[一二三四五六七八九十\d]+\s*章)\s*\)$/i,
    /\s+(?:lv\.?|level)\s*\d{1,3}$/i
  ]
  let stripped = true
  while (stripped) {
    stripped = false
    for (const pattern of trailingMetaPatterns) {
      const next = text.replace(pattern, '').trim()
      if (next && next !== text) {
        text = next
        stripped = true
      }
    }
  }

  // 统一中文辅助/强辅标记空白与写法，同时保持主动 vs 辅助 vs 强辅互不碰撞
  text = text
    .replace(/\s*\(\s*强辅(?:助)?\s*\)$/, '(强辅)')
    .replace(/\s*\(\s*辅助?\s*\)$/, '(辅)')
    .trim()

  return text.toLowerCase()
}

function collectSkillMatchKeys(skill, { serverId = null, aliases = null } = {}) {
  const keys = new Set()
  if (!skill || typeof skill !== 'object') return keys
  const addKey = (value) => {
    const key = normalizePurchasedSkillKey(value)
    if (key) keys.add(key)
  }
  const addSlug = (value) => {
    if (typeof value === 'string' && value.trim()) {
      keys.add(value.trim().toLowerCase())
    }
  }
  addKey(skill)
  addSlug(skill.gemSlug)
  if (skill.gemId || skill.gemSlug) {
    const resolved = serverId
      ? resolveSkillForServer(skill, serverId, aliases)
      : resolveSkillForServer(skill, 'cn')
    addSlug(resolved?.gemSlug)
    addKey(resolved?.displayName)
    addKey(resolved?.name)
    addKey(resolved?.cnName)
    addKey(resolved?.enName)
    if (!serverId) {
      const resolvedIntl = resolveSkillForServer(skill, 'international', aliases)
      addSlug(resolvedIntl?.gemSlug)
      addKey(resolvedIntl?.displayName)
      addKey(resolvedIntl?.cnName)
      addKey(resolvedIntl?.enName)
    }
  }
  return keys
}

function collectPresetSkillIndex(preset) {
  const validKeys = new Set()
  const skillById = new Map()
  const skillsByChapter = new Map()
  const chapterSkills = Array.isArray(preset?.chapterSkills) ? preset.chapterSkills : []
  for (let chapterIndex = 0; chapterIndex < chapterSkills.length; chapterIndex += 1) {
    const slot = chapterSkills[chapterIndex]
    if (!slot || !Array.isArray(slot.skillGroups)) continue
    const chapterSkillById = new Map()
    for (const group of slot.skillGroups) {
      for (const skill of Array.isArray(group?.skills) ? group.skills : []) {
        if (!skill || typeof skill !== 'object') continue
        for (const key of collectSkillMatchKeys(skill)) {
          validKeys.add(key)
        }
        if (typeof skill.id === 'string' && skill.id) {
          skillById.set(skill.id, skill)
          chapterSkillById.set(skill.id, skill)
        }
      }
    }
    skillsByChapter.set(chapterIndex, chapterSkillById)
  }
  return { validKeys, skillById, skillsByChapter }
}

export function normalizePurchasedSkillsByPresetId(raw, skillPresets = []) {
  if (!raw || typeof raw !== 'object') return {}
  const presetById = new Map((Array.isArray(skillPresets) ? skillPresets : []).map(preset => [preset?.id, preset]))
  const result = {}
  for (const [presetId, entry] of Object.entries(raw)) {
    const preset = presetById.get(presetId)
    if (!preset || !entry || typeof entry !== 'object') continue
    const { validKeys, skillById, skillsByChapter } = collectPresetSkillIndex(preset)
    if (!validKeys.size) continue
    const deduped = []
    const seen = new Set()
    const pushKey = (key) => {
      if (!key || !validKeys.has(key) || seen.has(key)) return
      seen.add(key)
      deduped.push(key)
    }

    if (Array.isArray(entry)) {
      // 新格式：按技能预设存储归一化同名技能 key 数组（同时兼容数组中混入旧 skillId）
      for (const item of entry) {
        if (typeof item !== 'string' || !item.trim()) continue
        const matchedSkill = skillById.get(item)
        pushKey(matchedSkill ? normalizePurchasedSkillKey(matchedSkill) : normalizePurchasedSkillKey(item))
      }
    } else {
      // 兼容历史旧格式：{ [chapterIndex]: [skillId, ...] }，平滑迁移为同名技能 key
      for (const [chapterKey, skillIds] of Object.entries(entry)) {
        const chapterIndex = Number(chapterKey)
        if (!Number.isInteger(chapterIndex) || chapterIndex < 0 || !Array.isArray(skillIds)) continue
        const chapterSkillById = skillsByChapter.get(chapterIndex)
        if (!chapterSkillById) continue
        for (const item of skillIds) {
          if (typeof item !== 'string' || !item.trim()) continue
          const matchedSkill = chapterSkillById.get(item)
          if (matchedSkill) {
            pushKey(normalizePurchasedSkillKey(matchedSkill))
          } else {
            pushKey(normalizePurchasedSkillKey(item))
          }
        }
      }
    }

    if (deduped.length) result[presetId] = deduped
  }
  return result
}

export function createEmptyStoryData() {
  return {
    version: STORY_VERSION,
    storyPresets: [normalizeStoryPreset({ id: DEFAULT_STORY_PRESET_ID, name: '默认剧情' })],
    skillPresets: [normalizeSkillPreset({ id: DEFAULT_SKILL_PRESET_ID, name: '默认技能' })],
    currentStoryPresetId: DEFAULT_STORY_PRESET_ID,
    currentSkillPresetId: DEFAULT_SKILL_PRESET_ID,
    purchasedSkillsByPresetId: {}
  }
}

export function createDefaultStoryData() {
  return normalizeStoryData({
    version: STORY_VERSION,
    storyPresets: [createBuiltinStoryPreset(DEFAULT_STORY_PRESET_ID)],
    skillPresets: createBuiltinSkillPresets({ useDefaultForFirst: true }),
    currentStoryPresetId: DEFAULT_STORY_PRESET_ID,
    currentSkillPresetId: DEFAULT_SKILL_PRESET_ID
  })
}

function isStoryPresetBlank(preset) {
  return !Array.isArray(preset?.chapters) || preset.chapters.length === 0
}

function isSkillPresetBlank(preset) {
  return !Array.isArray(preset?.chapterSkills) || preset.chapterSkills.every(slot => !slot?.skillGroups?.length)
}

function applyBuiltinPresetSeed(base) {
  const storyPresets = base.storyPresets.slice()
  const defaultStoryIndex = storyPresets.findIndex(item => item.id === DEFAULT_STORY_PRESET_ID)
  if (defaultStoryIndex >= 0 && isStoryPresetBlank(storyPresets[defaultStoryIndex])) {
    const existingName = storyPresets[defaultStoryIndex].name
    const builtinStory = createBuiltinStoryPreset(
      DEFAULT_STORY_PRESET_ID,
      existingName && existingName !== '默认剧情' ? existingName : '默认剧情（十章开荒）'
    )
    storyPresets[defaultStoryIndex] = normalizeStoryPreset(builtinStory, defaultStoryIndex)
  } else if (!storyPresets.some(item => item.id === BUILTIN_STORY_STANDARD_ID)) {
    storyPresets.push(normalizeStoryPreset(createBuiltinStoryPreset(BUILTIN_STORY_STANDARD_ID, '默认剧情（十章开荒）'), storyPresets.length))
  }

  const skillPresets = base.skillPresets.slice()
  const defaultSkillIndex = skillPresets.findIndex(item => item.id === DEFAULT_SKILL_PRESET_ID)
  if (defaultSkillIndex >= 0 && isSkillPresetBlank(skillPresets[defaultSkillIndex])) {
    const [firstBuiltin, ...restBuiltins] = createBuiltinSkillPresets({ useDefaultForFirst: true })
    skillPresets[defaultSkillIndex] = normalizeSkillPreset(firstBuiltin, defaultSkillIndex)
    for (const preset of restBuiltins) {
      if (!skillPresets.some(item => item.id === preset.id)) {
        skillPresets.push(normalizeSkillPreset(preset, skillPresets.length))
      }
    }
  } else {
    for (const preset of createBuiltinSkillPresets({ useDefaultForFirst: false })) {
      if (!skillPresets.some(item => item.id === preset.id)) {
        skillPresets.push(normalizeSkillPreset(preset, skillPresets.length))
      }
    }
  }

  return {
    ...base,
    storyPresets,
    skillPresets
  }
}

function migrateLegacyStoryData(raw) {
  const chapters = Array.isArray(raw?.chapters) ? raw.chapters : []
  return {
    version: STORY_VERSION,
    storyPresets: [normalizeStoryPreset({
      id: DEFAULT_STORY_PRESET_ID,
      name: '默认剧情',
      chapters,
      currentChapterId: raw?.currentChapterId,
      currentStepId: raw?.currentStepId,
      viewedChapterId: raw?.viewedChapterId
    })],
    skillPresets: [normalizeSkillPreset({
      id: DEFAULT_SKILL_PRESET_ID,
      name: '默认技能',
      chapterSkills: chapters.map(chapter => ({ skillGroups: chapter?.skillGroups }))
    })],
    currentStoryPresetId: DEFAULT_STORY_PRESET_ID,
    currentSkillPresetId: DEFAULT_SKILL_PRESET_ID
  }
}

export function normalizeStoryData(raw) {
  if (Number(raw?.version) !== STORY_VERSION || !Array.isArray(raw?.storyPresets) || !Array.isArray(raw?.skillPresets)) {
    return migrateLegacyStoryData(raw)
  }
  const storyPresets = raw.storyPresets.length
    ? raw.storyPresets.map(normalizeStoryPreset)
    : createEmptyStoryData().storyPresets
  const skillPresets = raw.skillPresets.length
    ? raw.skillPresets.map(normalizeSkillPreset)
    : createEmptyStoryData().skillPresets
  return {
    version: STORY_VERSION,
    storyPresets,
    skillPresets,
    currentStoryPresetId: storyPresets.some(item => item.id === raw.currentStoryPresetId)
      ? raw.currentStoryPresetId
      : storyPresets[0].id,
    currentSkillPresetId: skillPresets.some(item => item.id === raw.currentSkillPresetId)
      ? raw.currentSkillPresetId
      : skillPresets[0].id,
    purchasedSkillsByPresetId: normalizePurchasedSkillsByPresetId(raw.purchasedSkillsByPresetId, skillPresets)
  }
}

function upgradeUntouchedV1StoryPresets(base) {
  let changed = false
  const storyPresets = base.storyPresets.map((preset, index) => {
    if (![DEFAULT_STORY_PRESET_ID, BUILTIN_STORY_STANDARD_ID].includes(preset?.id)) return preset
    if (!isUnmodifiedV1BuiltinStoryPreset(preset)) return preset
    changed = true
    const upgraded = createBuiltinStoryPreset(preset.id, preset.name)
    return normalizeStoryPreset({
      ...upgraded,
      currentChapterId: preset.currentChapterId,
      currentStepId: preset.currentStepId,
      viewedChapterId: preset.viewedChapterId
    }, index)
  })
  return changed ? { ...base, storyPresets } : base
}

export function readStoryData(storage = localStorage) {
  if (!storage?.getItem) return createEmptyStoryData()
  try {
    const saved = storage.getItem(STORY_STORAGE_KEY)
    let base
    if (!saved) {
      base = createDefaultStoryData()
    } else {
      const parsed = JSON.parse(saved)
      base = normalizeStoryData(parsed)
      const seedVersion = Number(parsed?.builtinSeedVersion) || 0
      if (seedVersion < 1) {
        base = applyBuiltinPresetSeed(base)
      } else if (seedVersion < STORY_BUILTIN_SEED_VERSION) {
        base = upgradeUntouchedV1StoryPresets(base)
      }
    }
    const rawContext = storage.getItem(STORY_CONTEXT_STORAGE_KEY)
    if (!rawContext) return base
    const context = JSON.parse(rawContext)
    if (!context || typeof context !== 'object') return base
    const progressByPresetId = context.progressByPresetId && typeof context.progressByPresetId === 'object'
      ? context.progressByPresetId
      : {}
    const storyPresets = base.storyPresets.map(preset => {
      const progress = progressByPresetId[preset.id]
      return progress ? normalizeStoryProgress({
        ...preset,
        currentChapterId: typeof progress.currentChapterId === 'string' ? progress.currentChapterId : null,
        currentStepId: typeof progress.currentStepId === 'string' ? progress.currentStepId : null,
        viewedChapterId: typeof progress.viewedChapterId === 'string' ? progress.viewedChapterId : null
      }) : preset
    })
    return {
      ...base,
      storyPresets,
      currentStoryPresetId: storyPresets.some(item => item.id === context.currentStoryPresetId)
        ? context.currentStoryPresetId
        : base.currentStoryPresetId,
      currentSkillPresetId: base.skillPresets.some(item => item.id === context.currentSkillPresetId)
        ? context.currentSkillPresetId
        : base.currentSkillPresetId,
      purchasedSkillsByPresetId: normalizePurchasedSkillsByPresetId(context.purchasedSkillsByPresetId, base.skillPresets)
    }
  } catch {
    return createEmptyStoryData()
  }
}

export function writeStoryData(data, storage = localStorage) {
  if (!storage?.setItem) return false
  try {
    const normalized = normalizeStoryData(data)
    const sharedStoryPresets = normalized.storyPresets.map(({ currentChapterId: _c, currentStepId: _s, viewedChapterId: _v, ...preset }) => preset)
    storage.setItem(STORY_STORAGE_KEY, JSON.stringify({
      version: STORY_VERSION,
      builtinSeedVersion: STORY_BUILTIN_SEED_VERSION,
      storyPresets: sharedStoryPresets,
      skillPresets: normalized.skillPresets
    }))
    const progressByPresetId = Object.fromEntries(normalized.storyPresets.map(preset => [
      preset.id,
      {
        currentChapterId: preset.currentChapterId || null,
        currentStepId: preset.currentStepId || null,
        viewedChapterId: preset.viewedChapterId || null
      }
    ]))
    const purchasedSkillsByPresetId = normalizePurchasedSkillsByPresetId(
      data?.purchasedSkillsByPresetId ?? normalized.purchasedSkillsByPresetId,
      normalized.skillPresets
    )
    storage.setItem(STORY_CONTEXT_STORAGE_KEY, JSON.stringify({
      currentStoryPresetId: normalized.currentStoryPresetId,
      currentSkillPresetId: normalized.currentSkillPresetId,
      progressByPresetId,
      purchasedSkillsByPresetId
    }))
    return true
  } catch {
    return false
  }
}

function cloneStep(step) {
  const cloned = { id: createStoryId('step'), text: step.text }
  const areaId = normalizeStoryAreaId(step?.areaId)
  if (areaId && isKnownStoryAreaId(areaId)) cloned.areaId = areaId
  return cloned
}

export function cloneSkillGroups(groups = []) {
  return groups.map(group => ({
    id: createStoryId('group'),
    name: group.name,
    skills: group.skills.map(skill => ({ ...skill, id: createStoryId('skill') }))
  }))
}

export function replaceChapterSkillGroups(chapterSkills, sourceIndex, targetIndex) {
  if (!Array.isArray(chapterSkills) || sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return false
  const source = chapterSkills[sourceIndex]?.skillGroups || []
  while (chapterSkills.length <= targetIndex) chapterSkills.push({ skillGroups: [] })
  chapterSkills[targetIndex] = { skillGroups: cloneSkillGroups(source) }
  return true
}

export function createStoryPreset(name, source = null) {
  const chapters = source?.chapters?.map(chapter => ({
    id: createStoryId('chapter'),
    name: chapter.name,
    steps: chapter.steps.map(cloneStep)
  })) || []
  const preset = {
    id: createStoryId('story-preset'),
    name: normalizeName(name, '新剧情预设'),
    chapters,
    currentChapterId: null,
    currentStepId: null,
    viewedChapterId: null
  }
  if (source?.currentStepId) {
    const sourceFlow = buildStoryFlow(source.chapters)
    const targetFlow = buildStoryFlow(chapters)
    const sourceIndex = sourceFlow.findIndex(item => item.step.id === source.currentStepId)
    const target = targetFlow[sourceIndex]
    preset.currentChapterId = target?.chapter.id || chapters[0]?.id || null
    preset.currentStepId = target?.step.id || null
  }
  if (source?.viewedChapterId) {
    const viewedIndex = source.chapters.findIndex(chapter => chapter.id === source.viewedChapterId)
    preset.viewedChapterId = chapters[viewedIndex]?.id || preset.currentChapterId
  }
  return normalizeStoryProgress(preset)
}

export function createSkillPreset(name, source = null) {
  return {
    id: createStoryId('skill-preset'),
    name: normalizeName(name, '新技能预设'),
    chapterSkills: source?.chapterSkills?.map(slot => ({ skillGroups: cloneSkillGroups(slot.skillGroups) })) || []
  }
}

export function buildStoryFlow(chapters = []) {
  return chapters.flatMap((chapter, chapterIndex) =>
    chapter.steps.map((step, stepIndex) => ({ chapter, step, chapterIndex, stepIndex }))
  )
}

export function getStoryContext(chapters, currentStepId) {
  const flow = buildStoryFlow(chapters)
  const index = flow.findIndex(item => item.step.id === currentStepId)
  if (index < 0) return { previous: null, current: null, next: null, index: -1, flow }
  return {
    previous: flow[index - 1] || null,
    current: flow[index],
    next: flow[index + 1] || null,
    index,
    flow
  }
}

export function moveStoryStep(chapters, currentStepId, direction) {
  const context = getStoryContext(chapters, currentStepId)
  if (!context.flow.length) return null
  if (context.index < 0) return context.flow[0]
  const targetIndex = Math.max(0, Math.min(context.flow.length - 1, context.index + direction))
  return context.flow[targetIndex]
}

export function selectStoryEntryAfterRemoval(chapters, removedFlowIndex) {
  const flow = buildStoryFlow(chapters)
  if (!flow.length) return null
  return flow[Math.min(Math.max(removedFlowIndex, 0), flow.length - 1)]
}

export function buildStorySnapshot(
  chapters,
  currentStepId,
  currentSkillGroups = null,
  {
    currentChapterId = null,
    showRequiredLevel = false,
    serverId = null,
    aliases = null,
    purchasedSkillIds = null,
    purchasedSkillKeys = null,
    chapterIndex = null,
    skillPresetId = null
  } = {}
) {
  const selectedContext = getStoryContext(chapters, currentStepId)
  const currentChapter = selectedContext.current?.chapter
    || chapters.find(chapter => chapter.id === currentChapterId)
    || null
  const resolvedChapterIndex = Number.isInteger(chapterIndex) && chapterIndex >= 0
    ? chapterIndex
    : (currentChapter ? chapters.findIndex(chapter => chapter.id === currentChapter.id) : -1)
  const legacyGroups = currentChapter?.skillGroups
  const skillGroups = Array.isArray(currentSkillGroups) ? currentSkillGroups : (legacyGroups || [])
  const rawPurchasedEntries = [
    ...(purchasedSkillIds instanceof Set ? purchasedSkillIds : (Array.isArray(purchasedSkillIds) ? purchasedSkillIds : [])),
    ...(purchasedSkillKeys instanceof Set ? purchasedSkillKeys : (Array.isArray(purchasedSkillKeys) ? purchasedSkillKeys : []))
  ]
  const purchasedRawSet = rawPurchasedEntries.length ? new Set(rawPurchasedEntries) : null
  const purchasedKeySet = rawPurchasedEntries.length
    ? new Set(rawPurchasedEntries.map(normalizePurchasedSkillKey).filter(Boolean))
    : null
  const serializeEntry = entry => entry ? {
    chapterId: entry.chapter.id,
    chapterName: entry.chapter.name,
    stepId: entry.step.id,
    text: entry.step.text
  } : null
  return {
    previous: serializeEntry(selectedContext.previous),
    current: serializeEntry(selectedContext.current),
    next: serializeEntry(selectedContext.next),
    chapter: currentChapter ? {
      id: currentChapter.id,
      name: currentChapter.name,
      ...(resolvedChapterIndex >= 0 ? { chapterIndex: resolvedChapterIndex } : {}),
      ...(skillPresetId ? { skillPresetId } : {}),
      skillGroups: skillGroups.map(group => ({
        id: group.id,
        name: group.name,
        skills: group.skills
          .filter(skill => skill.name.trim())
          .map(skill => {
            const resolved = serverId ? resolveSkillForServer(skill, serverId, aliases) : skill
            const displayName = resolved.displayName || resolved.name || skill.name
            const gemSlug = resolved.gemSlug || skill.gemSlug || ''
            const enName = resolved.enName || ''
            const cnName = resolved.cnName || ''
            const rawKey = normalizePurchasedSkillKey(skill)
            const resolvedKey = normalizePurchasedSkillKey(resolved)
            const displayKey = normalizePurchasedSkillKey(displayName)
            const cnKey = normalizePurchasedSkillKey(cnName)
            const enKey = normalizePurchasedSkillKey(enName)
            const slugKey = gemSlug ? gemSlug.toLowerCase() : ''
            const isPurchased = Boolean(
              purchasedRawSet?.has(skill.id)
              || (gemSlug && purchasedRawSet?.has(gemSlug))
              || (slugKey && purchasedKeySet?.has(slugKey))
              || (rawKey && purchasedKeySet?.has(rawKey))
              || (resolvedKey && purchasedKeySet?.has(resolvedKey))
              || (displayKey && purchasedKeySet?.has(displayKey))
              || (cnKey && purchasedKeySet?.has(cnKey))
              || (enKey && purchasedKeySet?.has(enKey))
            )
            return {
              id: skill.id,
              name: displayName,
              color: resolved.color || skill.color,
              ...(gemSlug ? { gemSlug } : {}),
              ...(enName ? { enName } : {}),
              ...(showRequiredLevel && (resolved.gemId || skill.gemId) && Number.isInteger(resolved.requiredLevel ?? skill.requiredLevel)
                ? { requiredLevel: resolved.requiredLevel ?? skill.requiredLevel }
                : {}),
              ...(isPurchased ? { purchased: true } : {})
            }
          })
      })).filter(group => group.skills.length)
    } : null
  }
}
