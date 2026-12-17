<template>
  <el-card v-if="store.editMode && store.session" class="editor-card">
    <template #header>
      <div class="editor-header">
        <div>
          <b>自由编辑 / 捏胚子模式</b>
          <small>所有修改计入历史（不消耗通货），支持撤销/重做；也可直接在下方词缀池点击「添加到装备」</small>
        </div>
        <el-button size="small" type="primary" plain @click="store.editMode = false">退出编辑</el-button>
      </div>
    </template>

    <div class="editor-sections">
      <!-- Row 1: Core stats -->
      <div class="editor-grid-4">
        <div class="edit-field">
          <label>物品等级</label>
          <div class="inline-apply">
            <el-input-number v-model="draft.itemLevel" :min="minItemLevel" :max="100" size="small" controls-position="right" />
            <el-button size="small" :disabled="store.applying || draft.itemLevel === store.session.itemLevel" @click="applyItemLevel">应用</el-button>
          </div>
        </div>

        <div class="edit-field">
          <label>稀有度</label>
          <el-select :model-value="store.currentState.rarity" size="small" :disabled="store.applying" @change="applyRarity">
            <el-option label="普通" value="normal" />
            <el-option label="魔法" value="magic" />
            <el-option label="稀有" value="rare" />
          </el-select>
        </div>

        <div v-if="supportsQuality" class="edit-field">
          <label>品质 (0–30%)</label>
          <div class="inline-apply">
            <el-input-number v-model="draft.quality" :min="0" :max="30" size="small" controls-position="right" />
            <el-button size="small" :disabled="store.applying || draft.quality === store.currentState.quality" @click="applyQuality">应用</el-button>
          </div>
        </div>

        <div v-if="store.currentState.baseDefencePercentile != null" class="edit-field">
          <label>基础防御百分比</label>
          <div class="inline-apply">
            <el-input-number v-model="draft.baseDefencePercentile" :min="0" :max="100" size="small" controls-position="right" />
            <el-button size="small" :disabled="store.applying || draft.baseDefencePercentile === store.currentState.baseDefencePercentile" @click="applyDefencePct">应用</el-button>
          </div>
        </div>
      </div>

      <!-- Row 2: Flags & Influences -->
      <div class="editor-grid-2">
        <div class="edit-field">
          <label>状态标记</label>
          <div class="flags-row">
            <el-checkbox :model-value="store.currentState.corrupted" :disabled="store.applying" @change="toggleFlag('corrupted', $event)">已腐化</el-checkbox>
            <el-checkbox :model-value="store.currentState.split" :disabled="store.applying" @change="toggleFlag('split', $event)">已分裂</el-checkbox>
            <el-checkbox :model-value="store.currentState.mirrored" :disabled="store.applying" @change="toggleFlag('mirrored', $event)">已镜像</el-checkbox>
          </div>
        </div>

        <div class="edit-field">
          <label>势力（最多 2 种）</label>
          <div class="inline-apply">
            <el-select v-model="draft.influences" multiple :multiple-limit="2" size="small" placeholder="无势力" class="grow-control">
              <el-option v-for="opt in INFLUENCE_OPTIONS" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <el-button size="small" :disabled="store.applying" @click="applyInfluences">设置</el-button>
          </div>
        </div>
      </div>

      <!-- Row 3: Catalyst (Jewellery) & Sockets -->
      <div class="editor-grid-2">
        <div v-if="isJewellery" class="edit-field">
          <label>催化剂品质（首饰）</label>
          <div class="inline-apply">
            <el-select v-model="draft.catalystType" clearable size="small" placeholder="无催化剂" class="grow-control">
              <el-option v-for="opt in CATALYST_OPTIONS" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <el-input-number v-model="draft.catalystAmount" :min="0" :max="20" size="small" controls-position="right" style="width: 82px" />
            <el-button size="small" :disabled="store.applying" @click="applyCatalyst">设置</el-button>
          </div>
        </div>

        <div v-if="store.session.base.socketLimit > 0" class="edit-field">
          <label>插槽与连接（上限 {{ store.session.base.socketLimit }} 孔，如 R-G-B-W R-R）</label>
          <div class="inline-apply">
            <el-input v-model="draft.socketsText" size="small" placeholder="如 R-R-G-B-B-W（-相连 空格断开）" class="grow-control" />
            <el-button size="small" :disabled="store.applying" @click="applySockets">应用</el-button>
          </div>
        </div>
      </div>

      <!-- Row 4: Quick Add Affix -->
      <div class="edit-block">
        <label>快速添加显式词缀（也可从下方词缀速查表点击添加）</label>
        <div class="add-affix-row">
          <el-select
            v-model="addAffixKey"
            filterable
            remote
            clearable
            size="small"
            :loading="searchingAffix"
            :remote-method="searchAddAffixes"
            placeholder="搜索词缀名称或效果，选择具体 T 级"
            class="grow-control"
            @focus="ensureAffixSearchLoaded"
          >
            <el-option
              v-for="item in addAffixOptions"
              :key="item.key"
              :label="`[${item.sourceLabel}·${item.affixType === 'prefix' ? '前' : '后'}] T${item.tier} ${item.text}`"
              :value="item.key"
            />
          </el-select>
          <el-checkbox v-model="addAffixFractured" size="small">破裂</el-checkbox>
          <el-button size="small" type="primary" :disabled="!addAffixKey || store.applying" @click="submitAddAffix">
            添加到装备
          </el-button>
        </div>
      </div>

      <!-- Row 5: Eldritch Implicits (Armour 4 slots) -->
      <div v-if="supportsEldritch" class="edit-block">
        <label>古灵隐式编辑（焚界者 / 灭界者）</label>
        <div class="eldritch-edit-row">
          <el-radio-group v-model="eldritchForm.source" size="small" @change="loadEldritchSuggestions('')">
            <el-radio-button value="exarch">焚界者</el-radio-button>
            <el-radio-button value="eater">灭界者</el-radio-button>
          </el-radio-group>
          <el-select v-model="eldritchForm.tier" size="small" style="width: 90px" @change="loadEldritchSuggestions('')">
            <el-option v-for="t in 4" :key="t" :label="`T${t}`" :value="t" />
          </el-select>
          <el-select
            v-model="eldritchForm.familyId"
            filterable
            remote
            clearable
            size="small"
            :loading="loadingEldritch"
            :remote-method="searchEldritch"
            placeholder="搜索古灵隐式词缀"
            class="grow-control"
            @focus="ensureEldritchLoaded"
          >
            <el-option
              v-for="opt in eldritchOptions"
              :key="opt.familyId"
              :label="`${opt.exampleText} (${opt.applicableLabel})`"
              :value="opt.familyId"
            />
          </el-select>
          <el-button size="small" type="primary" :disabled="!eldritchForm.familyId || store.applying" @click="applyEldritch">设置</el-button>
          <el-button size="small" type="danger" plain :disabled="store.applying" @click="clearEldritch">清除</el-button>
        </div>
      </div>

      <!-- Row 6: Synthesized Implicits -->
      <div class="edit-block">
        <label>追忆隐式（每行一条，最多 3 条；留空点应用即清除）</label>
        <div class="inline-apply">
          <el-input v-model="draft.synthText" size="small" placeholder="多条用 | 分隔，例如：最大生命提高 6% | +1 最大狂怒球" class="grow-control" />
          <el-button size="small" :disabled="store.applying" @click="applySynthesized">应用</el-button>
        </div>
      </div>
    </div>
  </el-card>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { electronApi } from '@/api/electron.js'
import { useCraftingStore } from '../craftingStore.js'
import {
  CATALYST_OPTIONS,
  ELDRITCH_ITEM_CLASSES,
  INFLUENCE_OPTIONS,
  JEWELLERY_ITEM_CLASSES,
  catalogSourceLabel
} from './craftLabels.js'

const store = useCraftingStore()

const draft = reactive({
  itemLevel: 86,
  quality: 0,
  baseDefencePercentile: 50,
  influences: [],
  catalystType: '',
  catalystAmount: 20,
  socketsText: '',
  synthText: ''
})

const addAffixKey = ref('')
const addAffixFractured = ref(false)
const searchingAffix = ref(false)
const addAffixOptions = ref([])

const eldritchForm = reactive({ source: 'exarch', tier: 1, familyId: '' })
const loadingEldritch = ref(false)
const eldritchOptions = ref([])

let affixTimer = null
let eldritchTimer = null
let eldritchSearchSequence = 0
let isUnmounted = false

const minItemLevel = computed(() => Math.max(1, Number(store.session?.base?.requiredLevel || 1)))
const supportsQuality = computed(() => store.session?.base?.qualityType && store.session.base.qualityType !== 'none')
const isJewellery = computed(() => JEWELLERY_ITEM_CLASSES.includes(store.session?.base?.itemClass))
const supportsEldritch = computed(() => ELDRITCH_ITEM_CLASSES.includes(store.session?.base?.itemClass))

function formatCurrentSockets(state) {
  if (!state?.sockets?.length) return ''
  const colorById = new Map(state.sockets.map((s) => [s.id, s.color]))
  const groups = state.links?.length ? state.links : state.sockets.map((s) => [s.id])
  return groups
    .map((group) => group.map((id) => colorById.get(id)).filter(Boolean).join('-'))
    .filter(Boolean)
    .join(' ')
}

function syncFromSession() {
  const s = store.session
  const st = store.currentState
  if (!s || !st) return
  draft.itemLevel = s.itemLevel
  draft.quality = Number(st.quality || 0)
  draft.baseDefencePercentile = st.baseDefencePercentile ?? 50
  draft.influences = [...(st.influences ?? [])]
  draft.catalystType = st.catalystQuality?.type || ''
  draft.catalystAmount = st.catalystQuality?.amount || 20
  draft.socketsText = formatCurrentSockets(st)
  draft.synthText = (st.implicits ?? []).join(' | ')
}

watch(() => [store.session?.stateVersion, store.editMode], () => {
  if (store.editMode) syncFromSession()
}, { immediate: true })

onBeforeUnmount(() => {
  isUnmounted = true
  eldritchSearchSequence += 1
  clearTimeout(affixTimer)
  clearTimeout(eldritchTimer)
})

async function runEdit(editOp) {
  try {
    await store.applyEdit(editOp)
  } catch (error) {
    ElMessage.error(error?.message || '自由编辑失败')
  }
}

const applyItemLevel = () => runEdit({ type: 'setItemLevel', itemLevel: draft.itemLevel })
const applyRarity = (rarity) => runEdit({ type: 'setRarity', rarity })
const applyQuality = () => runEdit({ type: 'setQuality', quality: draft.quality })
const applyDefencePct = () => runEdit({ type: 'setBaseDefencePercentile', percentile: draft.baseDefencePercentile })
const toggleFlag = (key, val) => runEdit({ type: 'setFlags', [key]: Boolean(val) })
const applyInfluences = () => runEdit({ type: 'setInfluences', influences: draft.influences })
const applyCatalyst = () => runEdit({
  type: 'setCatalystQuality',
  catalystType: draft.catalystType || null,
  amount: draft.catalystType ? draft.catalystAmount : 0
})
const applySockets = () => runEdit({ type: 'setSocketsAndLinks', sockets: draft.socketsText })
const applySynthesized = () => {
  const implicits = String(draft.synthText || '')
    .split(/[|\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3)
  return runEdit({ type: 'setSynthesizedImplicits', implicits })
}

async function loadAddAffixes(query = '') {
  if (!store.session?.baseId) return
  searchingAffix.value = true
  try {
    const result = await electronApi.crafting.searchModifierCatalog({
      baseId: store.session.baseId,
      itemLevel: store.session.itemLevel,
      query
    })
    const opts = []
    for (const group of (result?.groups ?? [])) {
      for (const side of ['prefix', 'suffix']) {
        for (const family of (group[side] ?? [])) {
          for (const tier of (family.tiers ?? [])) {
            opts.push({
              key: `${tier.modifierId}|${tier.id}|${tier.optionId || ''}|${group.id}`,
              modifierId: tier.modifierId,
              tierId: tier.id,
              optionId: tier.optionId || null,
              source: group.id === 'base' ? 'natural' : group.id,
              sourceLabel: catalogSourceLabel(group.id),
              affixType: family.affixType,
              tier: tier.tier ?? '?',
              text: tier.displayText || tier.text
            })
            if (opts.length >= 120) break
          }
          if (opts.length >= 120) break
        }
        if (opts.length >= 120) break
      }
      if (opts.length >= 120) break
    }
    addAffixOptions.value = opts
  } finally {
    searchingAffix.value = false
  }
}

function ensureAffixSearchLoaded() {
  if (!addAffixOptions.value.length) void loadAddAffixes('')
}

function searchAddAffixes(query) {
  clearTimeout(affixTimer)
  affixTimer = setTimeout(() => { void loadAddAffixes(query) }, 200)
}

async function submitAddAffix() {
  const selected = addAffixOptions.value.find((o) => o.key === addAffixKey.value)
  if (!selected) return
  await runEdit({
    type: 'addAffix',
    modifierId: selected.modifierId,
    tierId: selected.tierId,
    ...(selected.optionId ? { optionId: selected.optionId } : {}),
    source: selected.source,
    fractured: addAffixFractured.value
  })
  addAffixKey.value = ''
  addAffixFractured.value = false
}

async function loadEldritchSuggestions(query = '') {
  const request = ++eldritchSearchSequence
  loadingEldritch.value = true
  try {
    const res = await electronApi.crafting.searchEldritchImplicitSuggestions({
      query,
      source: eldritchForm.source,
      tier: eldritchForm.tier,
      limit: 60
    })
    if (isUnmounted || request !== eldritchSearchSequence) return
    eldritchOptions.value = res?.items ?? []
  } finally {
    if (!isUnmounted && request === eldritchSearchSequence) loadingEldritch.value = false
  }
}

function ensureEldritchLoaded() {
  if (!eldritchOptions.value.length) void loadEldritchSuggestions('')
}

function searchEldritch(query) {
  clearTimeout(eldritchTimer)
  eldritchTimer = setTimeout(() => { void loadEldritchSuggestions(query) }, 200)
}

const applyEldritch = () => runEdit({
  type: 'setEldritchImplicit',
  source: eldritchForm.source,
  familyId: eldritchForm.familyId,
  tier: eldritchForm.tier
})

const clearEldritch = () => runEdit({
  type: 'setEldritchImplicit',
  source: eldritchForm.source,
  clear: true
})
</script>

<style scoped lang="less">
.editor-card {
  border-color: var(--el-color-primary-light-5);
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 12px 14px; }
}
.editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  > div { display: grid; gap: 2px; }
  small { color: var(--text-secondary); font-size: 11px; }
}
.editor-sections {
  display: grid;
  gap: 10px;
}
.editor-grid-4 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.editor-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.edit-field,
.edit-block {
  display: grid;
  gap: 4px;
  label { font-size: 11px; color: var(--text-secondary); }
}
.inline-apply,
.add-affix-row,
.eldritch-edit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.grow-control {
  flex: 1;
  min-width: 150px;
}
.flags-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 2px;
}
@media (max-width: 650px) {
  .editor-grid-4,
  .editor-grid-2 {
    grid-template-columns: 1fr;
  }
}
</style>
