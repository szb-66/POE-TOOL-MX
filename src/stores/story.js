import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext'
import { recordFeatureUsage } from '@/utils/featureUsage'
import { getLoadedSkillCatalog, loadSkillCatalog, resolveSkillForServer } from '@/domains/story/skillCatalog'
import { loadLocalizedCatalog } from '@/utils/localizedCatalog'
import { effectiveGameLanguage, ensureGameLanguageSubscription } from '@/utils/gameLanguageState'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useStoryTimerStore } from '@/stores/storyTimer'
import { isKnownStoryAreaId, normalizeStoryAreaId } from '../../shared/storyAreaCatalog.js'
import { createClientAreaEventCursor, findNextStoryStepForArea } from '@/utils/storyAutoAdvance'
import {
  buildStoryFlow,
  buildStorySnapshot,
  createSkillPreset,
  createStoryId,
  createStoryPreset,
  DEFAULT_SKILL_PRESET_ID,
  DEFAULT_STORY_PRESET_ID,
  moveStoryStep,
  normalizePurchasedSkillKey,
  normalizePurchasedSkillsByPresetId,
  readStoryData,
  replaceChapterSkillGroups,
  reorderItemsById,
  selectStoryEntryAfterRemoval,
  STORY_VERSION,
  writeStoryData
} from '@/utils/storyGuide'

export const useStoryStore = defineStore('story', () => {
  const initial = readStoryData()
  const settings = useSettingsStore()
  const timer = useStoryTimerStore()
  const storyPresets = ref(initial.storyPresets)
  const skillPresets = ref(initial.skillPresets)
  const currentStoryPresetId = ref(initial.currentStoryPresetId)
  const currentSkillPresetId = ref(initial.currentSkillPresetId)
  const purchasedSkillsByPresetId = ref(initial.purchasedSkillsByPresetId || {})
  const overlayVisible = ref(false)
  const clientEventsStatus = ref({ enabled: false, state: 'stopped', logPath: '', error: '' })
  const skillCatalogSkills = shallowRef([])
  const skillLocalizationAliases = shallowRef(new Map())
  const skillLocalizationError = ref('')
  const areaEventCursor = createClientAreaEventCursor()
  let unsubscribeClientEvents = null
  let clientEventsDisposer = null
  let unsubscribeOverlaySkillToggle = null
  let unsubscribeOverlayCurrentStepOnly = null
  let overlayEventsDisposer = null
  let unsubscribeSkillLocalization = null
  let skillCatalogLoadPromise = null
  let skillLocalizationSequence = 0
  let skillLocalizationResourceKey = ''
  let lastLoadedLocalizationSignature = ''
  let clientSnapshotEpoch = 0

  function collectPurchasedCandidateKeys(skill) {
    const keys = new Set()
    if (!skill || typeof skill !== 'object') return keys
    const addKey = (value) => {
      const key = normalizePurchasedSkillKey(value)
      if (key) keys.add(key)
    }
    addKey(skill)
    if (typeof skill.gemSlug === 'string' && skill.gemSlug.trim()) {
      keys.add(skill.gemSlug.trim().toLowerCase())
    }
    const aliases = currentServer.id === 'international' ? skillLocalizationAliases.value : null
    const resolved = resolveSkillForServer(skill, currentServer.id, aliases)
    if (resolved) {
      if (typeof resolved.gemSlug === 'string' && resolved.gemSlug.trim()) {
        keys.add(resolved.gemSlug.trim().toLowerCase())
      }
      addKey(resolved.displayName)
      addKey(resolved.name)
      addKey(resolved.cnName)
      addKey(resolved.enName)
    }
    return keys
  }

  async function refreshSkillLocalizationAliases({ force = false } = {}) {
    if (currentServer.id !== 'international') {
      skillLocalizationAliases.value = new Map()
      skillLocalizationError.value = ''
      lastLoadedLocalizationSignature = ''
      return skillLocalizationAliases.value
    }
    const lang = effectiveGameLanguage.value
    // 纯英文客户端或未检测到汉化时不发 IPC，直接使用内置 3.30 简体中文兜底
    if (lang === 'en') {
      skillLocalizationSequence += 1
      skillLocalizationAliases.value = new Map()
      skillLocalizationError.value = ''
      lastLoadedLocalizationSignature = 'en'
      return skillLocalizationAliases.value
    }
    const sourceSkills = skillCatalogSkills.value.length
      ? skillCatalogSkills.value
      : (getLoadedSkillCatalog('international')?.skills || [])
    const texts = sourceSkills.map(skill => skill?.name).filter(Boolean)
    if (!texts.length || !electronApi.localization?.catalog) {
      return skillLocalizationAliases.value
    }
    const signature = `${lang}:${skillLocalizationResourceKey}:${texts.length}`
    if (!force && signature === lastLoadedLocalizationSignature && skillLocalizationAliases.value.size > 0) {
      return skillLocalizationAliases.value
    }
    const request = ++skillLocalizationSequence
    skillLocalizationError.value = ''
    try {
      const result = await loadLocalizedCatalog(texts, { api: electronApi.localization })
      if (request !== skillLocalizationSequence) return skillLocalizationAliases.value
      skillLocalizationAliases.value = result.aliases
      lastLoadedLocalizationSignature = signature
    } catch {
      if (request !== skillLocalizationSequence) return skillLocalizationAliases.value
      // 拉取客户端词库失败时平滑回退到内置 3.30 简体中文，不阻断编辑与浮窗展示
      skillLocalizationAliases.value = new Map()
      lastLoadedLocalizationSignature = ''
    }
    return skillLocalizationAliases.value
  }

  async function ensureSkillDirectoryReady({ forceLocalization = false } = {}) {
    if (!skillCatalogSkills.value.length) {
      if (!skillCatalogLoadPromise) {
        skillCatalogLoadPromise = loadSkillCatalog(currentServer.id)
          .then(loaded => {
            skillCatalogSkills.value = Array.isArray(loaded?.skills) ? loaded.skills : []
            return skillCatalogSkills.value
          })
          .catch(error => {
            skillCatalogLoadPromise = null
            throw error
          })
      }
      await skillCatalogLoadPromise
    }
    if (currentServer.id === 'international') {
      ensureGameLanguageSubscription()
      if (!unsubscribeSkillLocalization && typeof electronApi.localization?.onState === 'function') {
        unsubscribeSkillLocalization = electronApi.localization.onState(state => {
          const nextKey = `${state?.mode || ''}:${state?.readOnlyRevision || state?.resourceVersion || ''}:${state?.mappingState || ''}`
          if (skillLocalizationResourceKey === nextKey) return
          skillLocalizationResourceKey = nextKey
          void refreshSkillLocalizationAliases({ force: true })
        }) || null
      }
      await refreshSkillLocalizationAliases({ force: forceLocalization })
    }
    return skillCatalogSkills.value
  }

  const clientEventsReady = computed(() => Boolean(
    clientEventsStatus.value.enabled
    && clientEventsStatus.value.logPath
    && ['started', 'resyncing'].includes(clientEventsStatus.value.state)
  ))
  const shouldAutoConnectClientEvents = computed(() => Boolean(
    settings.storyAutoAdvanceEnabled
    || (settings.storyTimerOverlayEnabled && (settings.storyTimerAutoStartEnabled || settings.storyTimerAutoCompleteEnabled))
  ))

  const currentStoryPreset = computed(() =>
    storyPresets.value.find(item => item.id === currentStoryPresetId.value) || storyPresets.value[0]
  )
  const currentSkillPreset = computed(() =>
    skillPresets.value.find(item => item.id === currentSkillPresetId.value) || skillPresets.value[0]
  )
  const chapters = computed(() => currentStoryPreset.value?.chapters || [])
  const currentChapterId = computed({
    get: () => currentStoryPreset.value?.currentChapterId || null,
    set: value => { if (currentStoryPreset.value) currentStoryPreset.value.currentChapterId = value }
  })
  const currentStepId = computed({
    get: () => currentStoryPreset.value?.currentStepId || null,
    set: value => { if (currentStoryPreset.value) currentStoryPreset.value.currentStepId = value }
  })
  const viewedChapterId = computed({
    get: () => currentStoryPreset.value?.viewedChapterId || null,
    set: value => { if (currentStoryPreset.value) currentStoryPreset.value.viewedChapterId = value }
  })
  const currentChapter = computed(() => chapters.value.find(item => item.id === currentChapterId.value) || null)
  const currentChapterIndex = computed(() => chapters.value.findIndex(item => item.id === currentChapterId.value))
  const currentStep = computed(() => currentChapter.value?.steps.find(item => item.id === currentStepId.value) || null)
  const currentSkillGroups = computed(() =>
    currentSkillPreset.value?.chapterSkills?.[currentChapterIndex.value]?.skillGroups || []
  )
  const viewedChapter = computed(() => chapters.value.find(item => item.id === viewedChapterId.value) || null)
  const viewedChapterIndex = computed(() => chapters.value.findIndex(item => item.id === viewedChapterId.value))
  const viewedSkillGroups = computed(() =>
    currentSkillPreset.value?.chapterSkills?.[viewedChapterIndex.value]?.skillGroups || []
  )
  const currentPresetPurchasedSkillKeys = computed(() => {
    const presetId = currentSkillPreset.value?.id
    if (!presetId) return []
    const list = purchasedSkillsByPresetId.value?.[presetId]
    return Array.isArray(list) ? list : []
  })
  const currentChapterPurchasedSkillIds = computed(() => {
    const keySet = new Set(currentPresetPurchasedSkillKeys.value)
    if (!keySet.size) return []
    const ids = []
    for (const group of currentSkillGroups.value) {
      for (const skill of group?.skills || []) {
        const candidates = collectPurchasedCandidateKeys(skill)
        for (const candidate of candidates) {
          if (keySet.has(candidate)) {
            ids.push(skill.id)
            break
          }
        }
      }
    }
    return ids
  })
  const currentSkillPresetPurchasedCount = computed(() => currentPresetPurchasedSkillKeys.value.length)
  const contentSnapshot = computed(() => buildStorySnapshot(
    chapters.value,
    currentStepId.value,
    currentSkillGroups.value,
    {
      currentChapterId: currentChapterId.value,
      showRequiredLevel: settings.storyShowSkillRequiredLevel,
      serverId: currentServer.id,
      aliases: currentServer.id === 'international' ? skillLocalizationAliases.value : null,
      purchasedSkillKeys: currentPresetPurchasedSkillKeys.value,
      chapterIndex: currentChapterIndex.value,
      skillPresetId: currentSkillPreset.value?.id || null
    }
  ))
  const snapshot = computed(() => ({
    ...contentSnapshot.value,
    modules: {
      story: settings.storyOverlayStoryEnabled,
      skills: settings.storyOverlaySkillsEnabled,
      currentStepOnly: settings.storyOverlayCurrentStepOnly
    },
    timer: {
      enabled: settings.storyTimerOverlayEnabled,
      status: timer.status,
      pauseReason: timer.pauseReason,
      elapsedMs: timer.currentElapsedMs,
      currentAct: timer.currentAct,
      currentActElapsedMs: timer.currentActElapsedMs,
      splitsCount: timer.splits.length
    }
  }))
  const hasOverlayModule = computed(() => (
    settings.storyOverlayStoryEnabled || settings.storyOverlaySkillsEnabled || settings.storyTimerOverlayEnabled
  ))
  const canCopySkillsToNextChapter = computed(() =>
    viewedChapterIndex.value >= 0 && viewedChapterIndex.value < chapters.value.length - 1
  )

  function stateData() {
    return {
      version: STORY_VERSION,
      storyPresets: storyPresets.value,
      skillPresets: skillPresets.value,
      currentStoryPresetId: currentStoryPresetId.value,
      currentSkillPresetId: currentSkillPresetId.value,
      purchasedSkillsByPresetId: purchasedSkillsByPresetId.value
    }
  }

  function syncOverlay() {
    if (overlayVisible.value) electronApi.storyOverlay.update(JSON.parse(JSON.stringify(snapshot.value)))
  }

  function save({ sync = true } = {}) {
    writeStoryData(stateData())
    if (sync) syncOverlay()
  }

  function selectEntry(entry) {
    currentChapterId.value = entry?.chapter.id || null
    currentStepId.value = entry?.step.id || null
    viewedChapterId.value = entry?.chapter.id || viewedChapterId.value
    save()
  }

  function selectChapter(chapterId) {
    const chapter = chapters.value.find(item => item.id === chapterId)
    if (!chapter) return false
    viewedChapterId.value = chapter.id
    save({ sync: false })
    recordFeatureUsage('story_guide', { throttleMs: 30_000 })
    return true
  }

  function selectStep(chapterId, stepId) {
    const chapter = chapters.value.find(item => item.id === chapterId)
    const step = chapter?.steps.find(item => item.id === stepId)
    if (!chapter || !step) return
    currentChapterId.value = chapter.id
    currentStepId.value = step.id
    save()
    recordFeatureUsage('story_guide', { throttleMs: 30_000 })
  }

  function addStoryPreset(name, copyCurrent = false) {
    const preset = createStoryPreset(name, copyCurrent ? currentStoryPreset.value : null)
    storyPresets.value.push(preset)
    currentStoryPresetId.value = preset.id
    save()
    return preset
  }

  function addSkillPreset(name, copyCurrent = false) {
    const preset = createSkillPreset(name, copyCurrent ? currentSkillPreset.value : null)
    skillPresets.value.push(preset)
    currentSkillPresetId.value = preset.id
    save()
    return preset
  }

  function renameStoryPreset(id, name) {
    const preset = storyPresets.value.find(item => item.id === id)
    if (!preset || !String(name || '').trim()) return false
    preset.name = String(name).trim()
    save()
    return true
  }

  function renameSkillPreset(id, name) {
    const preset = skillPresets.value.find(item => item.id === id)
    if (!preset || !String(name || '').trim()) return false
    preset.name = String(name).trim()
    save()
    return true
  }

  function switchStoryPreset(id) {
    if (!storyPresets.value.some(item => item.id === id)) return false
    currentStoryPresetId.value = id
    save()
    return true
  }

  function switchSkillPreset(id) {
    if (!skillPresets.value.some(item => item.id === id)) return false
    currentSkillPresetId.value = id
    save()
    return true
  }

  function deleteStoryPreset(id) {
    if (id === DEFAULT_STORY_PRESET_ID) return false
    const index = storyPresets.value.findIndex(item => item.id === id)
    if (index < 0) return false
    storyPresets.value.splice(index, 1)
    if (currentStoryPresetId.value === id) currentStoryPresetId.value = storyPresets.value[0]?.id || DEFAULT_STORY_PRESET_ID
    save()
    return true
  }

  function deleteSkillPreset(id) {
    if (id === DEFAULT_SKILL_PRESET_ID) return false
    const index = skillPresets.value.findIndex(item => item.id === id)
    if (index < 0) return false
    skillPresets.value.splice(index, 1)
    if (purchasedSkillsByPresetId.value[id]) {
      const nextMap = { ...purchasedSkillsByPresetId.value }
      delete nextMap[id]
      purchasedSkillsByPresetId.value = nextMap
    }
    if (currentSkillPresetId.value === id) currentSkillPresetId.value = skillPresets.value[0]?.id || DEFAULT_SKILL_PRESET_ID
    save()
    return true
  }

  function addChapter() {
    const chapter = {
      id: createStoryId('chapter'),
      name: `章节 ${chapters.value.length + 1}`,
      steps: []
    }
    chapters.value.push(chapter)
    viewedChapterId.value = chapter.id
    save({ sync: false })
    return chapter
  }

  function deleteChapter(chapterId) {
    const oldFlow = buildStoryFlow(chapters.value)
    const activeIndex = oldFlow.findIndex(item => item.step.id === currentStepId.value)
    const removedIndex = chapters.value.findIndex(item => item.id === chapterId)
    if (removedIndex < 0) return
    const removingCurrent = currentChapterId.value === chapterId
    const removingViewed = viewedChapterId.value === chapterId
    chapters.value.splice(removedIndex, 1)
    if (removingCurrent) {
      const entry = selectStoryEntryAfterRemoval(chapters.value, activeIndex)
      currentChapterId.value = entry?.chapter.id || null
      currentStepId.value = entry?.step.id || null
    }
    if (removingViewed) {
      viewedChapterId.value = chapters.value[Math.min(removedIndex, chapters.value.length - 1)]?.id
        || currentChapterId.value
        || null
    }
    save()
  }

  function addStep(chapterId) {
    const chapter = chapters.value.find(item => item.id === chapterId)
    if (!chapter) return null
    const step = { id: createStoryId('step'), text: '' }
    chapter.steps.push(step)
    viewedChapterId.value = chapter.id
    save({ sync: false })
    return step
  }

  function setStepAreaId(chapterId, stepId, areaId) {
    const chapter = chapters.value.find(item => item.id === chapterId)
    const step = chapter?.steps.find(item => item.id === stepId)
    if (!chapter || !step) return false
    const normalized = normalizeStoryAreaId(areaId)
    if (normalized && isKnownStoryAreaId(normalized)) {
      step.areaId = normalized
    } else {
      delete step.areaId
    }
    save({ sync: false })
    return true
  }

  function deleteStep(chapterId, stepId) {
    const oldFlow = buildStoryFlow(chapters.value)
    const removedFlowIndex = oldFlow.findIndex(item => item.step.id === stepId)
    const chapter = chapters.value.find(item => item.id === chapterId)
    const index = chapter?.steps.findIndex(item => item.id === stepId) ?? -1
    if (!chapter || index < 0) return
    const removingCurrent = currentStepId.value === stepId
    chapter.steps.splice(index, 1)
    if (removingCurrent) {
      const entry = selectStoryEntryAfterRemoval(chapters.value, removedFlowIndex)
      currentChapterId.value = entry?.chapter.id || null
      currentStepId.value = entry?.step.id || null
    }
    save()
  }

  function reorderChapter(chapterId, destinationIndex) {
    if (!reorderItemsById(chapters.value, chapterId, destinationIndex)) return false
    save()
    return true
  }

  function reorderStep(chapterId, stepId, destinationIndex) {
    const chapter = chapters.value.find(item => item.id === chapterId)
    if (!chapter || !reorderItemsById(chapter.steps, stepId, destinationIndex)) return false
    save()
    return true
  }

  function ensureSkillSlot(chapterIndex = viewedChapterIndex.value) {
    if (!currentSkillPreset.value || chapterIndex < 0) return null
    while (currentSkillPreset.value.chapterSkills.length <= chapterIndex) {
      currentSkillPreset.value.chapterSkills.push({ skillGroups: [] })
    }
    return currentSkillPreset.value.chapterSkills[chapterIndex]
  }

  function addSkillGroup(chapterId) {
    const chapterIndex = chapters.value.findIndex(item => item.id === chapterId)
    const slot = ensureSkillSlot(chapterIndex)
    if (!slot) return null
    const group = { id: createStoryId('group'), name: `技能组 ${slot.skillGroups.length + 1}`, skills: [] }
    slot.skillGroups.push(group)
    save()
    return group
  }

  function deleteSkillGroup(chapterId, groupId) {
    const chapterIndex = chapters.value.findIndex(item => item.id === chapterId)
    const slot = currentSkillPreset.value?.chapterSkills?.[chapterIndex]
    const index = slot?.skillGroups.findIndex(item => item.id === groupId) ?? -1
    if (!slot || index < 0) return false
    slot.skillGroups.splice(index, 1)
    pruneUnusedPurchasedSkillKeys(currentSkillPreset.value?.id)
    save()
    return true
  }

  function reorderSkillGroup(chapterId, groupId, destinationIndex) {
    const chapterIndex = chapters.value.findIndex(item => item.id === chapterId)
    const groups = currentSkillPreset.value?.chapterSkills?.[chapterIndex]?.skillGroups
    if (!groups || !reorderItemsById(groups, groupId, destinationIndex)) return false
    save()
    return true
  }

  function addSkill(chapterId, groupId) {
    const chapterIndex = chapters.value.findIndex(item => item.id === chapterId)
    const group = currentSkillPreset.value?.chapterSkills?.[chapterIndex]?.skillGroups.find(item => item.id === groupId)
    if (!group) return null
    const skill = { id: createStoryId('skill'), name: '', color: 'red' }
    group.skills.push(skill)
    save()
    return skill
  }

  function deleteSkill(chapterId, groupId, skillId) {
    const chapterIndex = chapters.value.findIndex(item => item.id === chapterId)
    const group = currentSkillPreset.value?.chapterSkills?.[chapterIndex]?.skillGroups.find(item => item.id === groupId)
    const index = group?.skills.findIndex(item => item.id === skillId) ?? -1
    if (!group || index < 0) return false
    group.skills.splice(index, 1)
    pruneUnusedPurchasedSkillKeys(currentSkillPreset.value?.id)
    save()
    return true
  }

  function copyCurrentChapterSkillsToNext() {
    if (!canCopySkillsToNextChapter.value) return false
    const targetIndex = viewedChapterIndex.value + 1
    replaceChapterSkillGroups(
      currentSkillPreset.value.chapterSkills,
      viewedChapterIndex.value,
      targetIndex
    )
    pruneUnusedPurchasedSkillKeys(currentSkillPreset.value?.id)
    save()
    return true
  }

  function pruneUnusedPurchasedSkillKeys(presetId) {
    if (!presetId || !purchasedSkillsByPresetId.value[presetId]) return
    const normalized = normalizePurchasedSkillsByPresetId(
      { [presetId]: purchasedSkillsByPresetId.value[presetId] },
      skillPresets.value
    )
    const nextRoot = { ...purchasedSkillsByPresetId.value }
    if (normalized[presetId]?.length) nextRoot[presetId] = normalized[presetId]
    else delete nextRoot[presetId]
    purchasedSkillsByPresetId.value = nextRoot
  }

  function findSkillInPreset(preset, { skillId = '', skillName = '', gemSlug = '', chapterIndex = -1 } = {}) {
    if (!preset || !Array.isArray(preset.chapterSkills)) return null
    if (skillId && Number.isInteger(chapterIndex) && chapterIndex >= 0) {
      const slot = preset.chapterSkills[chapterIndex]
      for (const group of slot?.skillGroups || []) {
        const found = group?.skills?.find(skill => skill.id === skillId)
        if (found) return found
      }
    }
    if (skillId) {
      for (const slot of preset.chapterSkills) {
        for (const group of slot?.skillGroups || []) {
          const found = group?.skills?.find(skill => skill.id === skillId)
          if (found) return found
        }
      }
    }
    const targetSlug = typeof gemSlug === 'string' ? gemSlug.trim().toLowerCase() : ''
    if (targetSlug) {
      for (const slot of preset.chapterSkills) {
        for (const group of slot?.skillGroups || []) {
          const found = group?.skills?.find(skill => collectPurchasedCandidateKeys(skill).has(targetSlug))
          if (found) return found
        }
      }
    }
    const targetNameKey = normalizePurchasedSkillKey(skillName)
    if (targetNameKey) {
      for (const slot of preset.chapterSkills) {
        for (const group of slot?.skillGroups || []) {
          const found = group?.skills?.find(skill => collectPurchasedCandidateKeys(skill).has(targetNameKey))
          if (found) return found
        }
      }
    }
    return null
  }

  function toggleSkillPurchased({
    skillId,
    skillName = '',
    gemSlug = '',
    chapterIndex = currentChapterIndex.value,
    skillPresetId = currentSkillPreset.value?.id
  } = {}) {
    if ((typeof skillId !== 'string' || !skillId) && (typeof skillName !== 'string' || !skillName.trim()) && (typeof gemSlug !== 'string' || !gemSlug.trim())) {
      return false
    }
    const preset = skillPresets.value.find(item => item.id === skillPresetId) || currentSkillPreset.value
    const resolvedIndex = Number.isInteger(Number(chapterIndex)) && Number(chapterIndex) >= 0
      ? Number(chapterIndex)
      : currentChapterIndex.value
    if (!preset) return false

    const targetSkill = findSkillInPreset(preset, { skillId, skillName, gemSlug, chapterIndex: resolvedIndex })
    if (!targetSkill) return false

    const primaryKey = normalizePurchasedSkillKey(targetSkill)
    const candidateKeys = collectPurchasedCandidateKeys(targetSkill)
    const fallbackKey = [...candidateKeys][0] || ''
    if (!primaryKey && !fallbackKey) return false

    const presetId = preset.id
    const currentList = Array.isArray(purchasedSkillsByPresetId.value[presetId])
      ? purchasedSkillsByPresetId.value[presetId]
      : []
    const isPurchased = currentList.some(key => candidateKeys.has(key))
    const nextList = isPurchased
      ? currentList.filter(key => !candidateKeys.has(key))
      : [...currentList, primaryKey || fallbackKey]

    const nextRoot = { ...purchasedSkillsByPresetId.value }
    if (nextList.length) nextRoot[presetId] = nextList
    else delete nextRoot[presetId]
    purchasedSkillsByPresetId.value = nextRoot
    save()
    return !isPurchased
  }

  function clearCurrentSkillPresetPurchased() {
    const presetId = currentSkillPreset.value?.id
    if (!presetId || !purchasedSkillsByPresetId.value[presetId]) return false
    const nextRoot = { ...purchasedSkillsByPresetId.value }
    delete nextRoot[presetId]
    purchasedSkillsByPresetId.value = nextRoot
    save()
    return true
  }

  function listenOverlayEvents() {
    if (overlayEventsDisposer) return overlayEventsDisposer
    unsubscribeOverlaySkillToggle = electronApi.storyOverlay.onSkillPurchasedToggled?.(payload => {
      toggleSkillPurchased(payload)
    }) || null
    unsubscribeOverlayCurrentStepOnly = electronApi.storyOverlay.onCurrentStepOnlyToggled?.(enabled => {
      settings.updateStoryOverlayCurrentStepOnly(Boolean(enabled))
    }) || null
    const dispose = () => {
      if (overlayEventsDisposer !== dispose) return
      unsubscribeOverlaySkillToggle?.()
      unsubscribeOverlaySkillToggle = null
      unsubscribeOverlayCurrentStepOnly?.()
      unsubscribeOverlayCurrentStepOnly = null
      overlayEventsDisposer = null
    }
    overlayEventsDisposer = dispose
    return dispose
  }

  function move(direction) {
    selectEntry(moveStoryStep(chapters.value, currentStepId.value, direction))
    recordFeatureUsage('story_guide', { throttleMs: 30_000 })
  }

  const previous = () => move(-1)
  const next = () => move(1)

  function applyClientStatus(snapshotData) {
    if (!snapshotData || typeof snapshotData !== 'object') return
    clientEventsStatus.value = {
      enabled: snapshotData.enabled === true,
      state: String(snapshotData.state || 'stopped'),
      logPath: String(snapshotData.logPath || ''),
      error: String(snapshotData.error || '')
    }
  }

  function applyAreaEnteredEvent(event) {
    if (!event || !event.areaId) return { advanced: false, timerResult: null }
    let advanced = false
    if (settings.storyAutoAdvanceEnabled) {
      const match = findNextStoryStepForArea({
        chapters: chapters.value,
        currentStepId: currentStepId.value,
        areaId: event.areaId
      })
      if (match?.entry) {
        selectEntry(match.entry)
        recordFeatureUsage('story_guide', { throttleMs: 30_000 })
        advanced = true
      }
    }
    const timerResult = timer.handleAreaEntered({
      areaId: event.areaId,
      areaLevel: event.areaLevel,
      preset: currentStoryPreset.value,
      now: event.now ?? Date.now()
    })
    return { advanced, timerResult }
  }

  function handleClientEventsSnapshot(snapshotData) {
    clientSnapshotEpoch += 1
    applyClientStatus(snapshotData)
    const freshEvents = areaEventCursor.consume(snapshotData)
    for (const event of freshEvents) {
      applyAreaEnteredEvent(event)
    }
  }

  async function refreshClientEventsStatus() {
    const requestEpoch = clientSnapshotEpoch
    try {
      const result = await electronApi.clientEvents.getStatus()
      const data = result?.success === false ? null : (result?.data ?? result)
      // 若等待 getStatus() 期间已收到实时 onSnapshot 推送，绝不用较旧的拉取结果覆盖状态或水位线
      if (data && requestEpoch === clientSnapshotEpoch) {
        applyClientStatus(data)
        areaEventCursor.prime(data)
      }
      return clientEventsStatus.value
    } catch {
      return clientEventsStatus.value
    }
  }

  function isClientEventsActiveOrStarting(status = clientEventsStatus.value) {
    return status?.enabled === true
      && ['started', 'resyncing', 'waiting', 'initializing'].includes(status?.state)
  }

  async function ensureClientEventsListening() {
    await refreshClientEventsStatus()
    if (isClientEventsActiveOrStarting(clientEventsStatus.value)) {
      return {
        success: clientEventsReady.value,
        status: clientEventsStatus.value,
        error: clientEventsReady.value ? '' : (clientEventsStatus.value.error || '正在等待定位 Client.txt')
      }
    }
    const requestEpoch = clientSnapshotEpoch
    try {
      const result = await electronApi.clientEvents.updateSettings({ enabled: true })
      const data = result?.success === false ? null : (result?.data ?? result)
      if (data && requestEpoch === clientSnapshotEpoch) {
        applyClientStatus(data)
        areaEventCursor.prime(data)
      }
      return {
        success: clientEventsReady.value,
        status: clientEventsStatus.value,
        error: result?.success === false ? (result?.error?.message || '无法启用日志监听') : clientEventsStatus.value.error
      }
    } catch (error) {
      return {
        success: false,
        status: clientEventsStatus.value,
        error: error?.message || '无法启用日志监听'
      }
    }
  }

  async function selectClientLogFile() {
    const result = await electronApi.clientEvents.selectLogFile()
    if (result?.success === false) {
      throw new Error(result.error?.message || '选择 Client.txt 失败')
    }
    const data = result?.data ?? result
    if (data) {
      applyClientStatus(data)
      if (!data.enabled && data.logPath) {
        await ensureClientEventsListening()
      }
    }
    return clientEventsStatus.value
  }

  function listenClientEvents() {
    if (clientEventsDisposer) return clientEventsDisposer
    areaEventCursor.reset()
    unsubscribeClientEvents = electronApi.clientEvents.onSnapshot(handleClientEventsSnapshot)
    void refreshClientEventsStatus()
    const dispose = () => {
      if (clientEventsDisposer !== dispose) return
      unsubscribeClientEvents?.()
      unsubscribeClientEvents = null
      clientEventsDisposer = null
      areaEventCursor.reset()
    }
    clientEventsDisposer = dispose
    return dispose
  }

  async function showOverlay(width = settings.storyOverlayWidth, opacity = settings.storyOverlayOpacity) {
    if (!hasOverlayModule.value) return { success: false, error: '请至少开启一个浮窗模块' }
    listenOverlayEvents()
    if (settings.storyOverlaySkillsEnabled) {
      await ensureSkillDirectoryReady().catch(() => {})
    }
    if (shouldAutoConnectClientEvents.value) {
      void ensureClientEventsListening()
    }
    const result = await electronApi.storyOverlay.open(
      JSON.parse(JSON.stringify(snapshot.value)),
      { width, opacity, fontScale: settings.getOverlayFontScaleFactor('story') }
    )
    overlayVisible.value = result?.success !== false
    if (overlayVisible.value) recordFeatureUsage('story_guide', { throttleMs: 30_000 })
    return result
  }

  async function hideOverlay() {
    await electronApi.storyOverlay.close()
    overlayVisible.value = false
  }

  watch(snapshot, syncOverlay, { deep: true })
  watch(hasOverlayModule, enabled => {
    if (!enabled && overlayVisible.value) void hideOverlay()
  })
  watch(effectiveGameLanguage, () => {
    if (currentServer.id === 'international') {
      void refreshSkillLocalizationAliases({ force: true })
    }
  })

  return {
    storyPresets,
    skillPresets,
    currentStoryPresetId,
    currentSkillPresetId,
    purchasedSkillsByPresetId,
    skillCatalogSkills,
    skillLocalizationAliases,
    skillLocalizationError,
    currentPresetPurchasedSkillKeys,
    currentChapterPurchasedSkillIds,
    currentSkillPresetPurchasedCount,
    currentStoryPreset,
    currentSkillPreset,
    chapters,
    currentChapterId,
    currentStepId,
    viewedChapterId,
    currentChapter,
    currentChapterIndex,
    currentStep,
    currentSkillGroups,
    viewedChapter,
    viewedChapterIndex,
    viewedSkillGroups,
    overlayVisible,
    clientEventsStatus,
    clientEventsReady,
    shouldAutoConnectClientEvents,
    snapshot,
    hasOverlayModule,
    canCopySkillsToNextChapter,
    save,
    syncOverlay,
    selectChapter,
    selectStep,
    addStoryPreset,
    addSkillPreset,
    renameStoryPreset,
    renameSkillPreset,
    switchStoryPreset,
    switchSkillPreset,
    deleteStoryPreset,
    deleteSkillPreset,
    addChapter,
    deleteChapter,
    addStep,
    setStepAreaId,
    deleteStep,
    reorderChapter,
    reorderStep,
    addSkillGroup,
    deleteSkillGroup,
    reorderSkillGroup,
    addSkill,
    deleteSkill,
    copyCurrentChapterSkillsToNext,
    toggleSkillPurchased,
    clearCurrentSkillPresetPurchased,
    previous,
    next,
    applyAreaEnteredEvent,
    handleClientEventsSnapshot,
    refreshClientEventsStatus,
    ensureClientEventsListening,
    selectClientLogFile,
    listenClientEvents,
    listenOverlayEvents,
    ensureSkillDirectoryReady,
    refreshSkillLocalizationAliases,
    showOverlay,
    hideOverlay
  }
})
