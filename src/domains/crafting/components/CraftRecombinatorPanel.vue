<template>
  <div class="recombinator-panel">
    <!-- Top Mode Bar -->
    <div class="recomb-topbar">
      <div class="recomb-mode-row">
        <el-radio-group v-model="mode" size="small">
          <el-radio-button value="unpredictable">随机合成（不可预测）</el-radio-button>
          <el-radio-button value="predictable">指定词缀（可预测）</el-radio-button>
        </el-radio-group>
        <el-tag size="small" type="info">{{ recState.modelLabel || '3.30 社区实测模型' }}</el-tag>
      </div>
      <div class="recomb-quick-actions">
        <el-button
          size="small"
          plain
          :disabled="store.applying || recState.destroyed"
          @click="stashCurrentToPartner(true)"
        >
          存入胚子 B 并新开胚子 A
        </el-button>
        <el-button
          size="small"
          plain
          :disabled="store.applying || recState.destroyed"
          @click="copyMainToPartner"
        >
          复制 A → B
        </el-button>
        <el-button
          size="small"
          plain
          :disabled="!itemB || store.applying || recState.destroyed"
          @click="swapItems"
        >
          互换 A ↔ B
        </el-button>
      </div>
    </div>

    <!-- Destroyed State Recovery Banner -->
    <div v-if="recState.destroyed" class="recomb-destroyed-box">
      <div class="destroyed-text">
        <b>可预测合成失败：胚子 A 与胚子 B 已同时损毁</b>
        <small>可点击「撤销」100% 恢复合成前的双胚子状态，或点击「重新开胚」生成新底材。</small>
      </div>
      <div class="destroyed-actions">
        <el-button size="small" type="primary" :disabled="!store.canUndo || store.applying" @click="doUndo">
          撤销恢复双胚子
        </el-button>
        <el-button size="small" plain :disabled="store.applying" @click="recoverDestroyed">
          重新开胚
        </el-button>
      </div>
    </div>

    <!-- Dual Item Columns -->
    <div class="recomb-dual-grid">
      <!-- Slot A: Current Workbench -->
      <section class="recomb-slot-card">
        <header class="slot-head">
          <div class="slot-title-group">
            <span class="slot-badge is-a">胚子 A</span>
            <strong class="slot-base-name">{{ itemA ? (itemA.base?.displayName || itemA.base?.name) : '已损毁' }}</strong>
          </div>
          <div v-if="itemA" class="slot-meta">
            <span>iLvl {{ itemA.itemLevel }}</span>
            <span>{{ rarityLabel(itemA.rarity) }}</span>
            <span>{{ itemA.prefixCount }}前/{{ itemA.suffixCount }}后</span>
          </div>
        </header>

        <div v-if="itemA" class="slot-flags">
          <em v-for="inf in itemA.influences" :key="inf" class="flag-pill is-inf">{{ influenceLabel(inf) }}</em>
          <em v-if="itemA.split" class="flag-pill">已分裂</em>
          <em v-if="itemA.corrupted" class="flag-pill is-danger">已腐化（禁止）</em>
          <em v-if="itemA.mirrored" class="flag-pill is-danger">已镜像（禁止）</em>
          <em v-if="itemA.rarity === 'normal'" class="flag-pill is-danger">白装（禁止）</em>
        </div>

        <div v-if="itemA && itemA.affixes.length" class="affix-pick-list">
          <div
            v-for="af in itemA.affixes"
            :key="af.key"
            class="recomb-affix-row"
            :class="{
              'is-selected': mode === 'predictable' && selectedKeySet.has(af.key),
              'is-exclusive': af.isExclusive,
              'is-fractured': af.fractured,
              'is-clickable': mode === 'predictable' && !recState.destroyed
            }"
            @click="mode === 'predictable' && !recState.destroyed ? toggleSelectAffix(af.key) : null"
          >
            <el-checkbox
              v-if="mode === 'predictable'"
              :model-value="selectedKeySet.has(af.key)"
              size="small"
              @click.stop
              @change="toggleSelectAffix(af.key)"
            />
            <span class="side-chip" :class="af.affixType">{{ af.affixType === 'prefix' ? '前' : '后' }}</span>
            <div class="affix-text-col">
              <div class="affix-main-line">{{ af.displayText || af.rolledText || af.text }}</div>
              <div class="affix-sub-tags">
                <span v-if="af.displayTierName || af.tierName" class="sub-tag">{{ cleanTier(af.displayTierName || af.tierName) }}</span>
                <span v-if="af.fractured" class="sub-tag is-fractured">破裂·绑定底材</span>
                <span v-if="af.isExclusive" class="sub-tag is-exclusive">{{ af.exclusiveReason || '独占词缀' }}</span>
              </div>
            </div>
            <span v-if="mode === 'unpredictable' && keepProbOf(af.key) !== null" class="keep-prob-pill">
              留 {{ formatProb(keepProbOf(af.key)) }}
            </span>
          </div>
        </div>
        <div v-else class="slot-empty">
          {{ recState.destroyed ? '主装备已损毁，请撤销或重新开胚' : '主工作台暂无显式词缀（请先使用通货/精华/自由编辑制备词缀）' }}
        </div>
      </section>

      <!-- Slot B: Recombinator Partner -->
      <section class="recomb-slot-card">
        <header class="slot-head">
          <div class="slot-title-group">
            <span class="slot-badge is-b">胚子 B</span>
            <strong class="slot-base-name">{{ itemB ? (itemB.base?.displayName || itemB.base?.name) : '未配置重铸供体' }}</strong>
          </div>
          <div class="slot-head-ops">
            <div v-if="itemB" class="slot-meta">
              <span>iLvl {{ itemB.itemLevel }}</span>
              <span>{{ rarityLabel(itemB.rarity) }}</span>
              <span>{{ itemB.prefixCount }}前/{{ itemB.suffixCount }}后</span>
            </div>
            <el-button size="small" text type="primary" @click="openPartnerPaste">粘贴导入</el-button>
            <el-button size="small" text type="primary" @click="toggleBuilder">{{ showPartnerBuilder ? '收起构造' : '快速构造' }}</el-button>
            <el-button v-if="itemB" size="small" text type="danger" :disabled="store.applying" @click="clearPartner">清空</el-button>
          </div>
        </header>

        <div v-if="itemB" class="slot-flags">
          <em v-for="inf in itemB.influences" :key="inf" class="flag-pill is-inf">{{ influenceLabel(inf) }}</em>
          <em v-if="itemB.split" class="flag-pill">已分裂</em>
          <em v-if="itemB.corrupted" class="flag-pill is-danger">已腐化（禁止）</em>
          <em v-if="itemB.mirrored" class="flag-pill is-danger">已镜像（禁止）</em>
          <em v-if="itemB.rarity === 'normal'" class="flag-pill is-danger">白装（禁止）</em>
        </div>

        <!-- Inline Quick Partner Builder -->
        <div v-if="showPartnerBuilder" class="partner-builder-box">
          <div class="builder-row">
            <el-select v-model="partnerForm.baseId" size="small" filterable placeholder="同类型底材" class="builder-base-sel">
              <el-option
                v-for="b in recState.sameClassBases || []"
                :key="b.id"
                :label="b.displayName || b.name"
                :value="b.id"
              />
            </el-select>
            <el-input-number v-model="partnerForm.itemLevel" size="small" :min="1" :max="100" controls-position="right" class="builder-ilvl" />
            <el-select v-model="partnerForm.rarity" size="small" class="builder-rarity">
              <el-option label="稀有" value="rare" />
              <el-option label="魔法" value="magic" />
            </el-select>
            <el-button size="small" type="primary" plain :disabled="store.applying" @click="createPartnerBase">
              应用底材
            </el-button>
          </div>

          <div class="builder-row">
            <el-select
              v-model="partnerModKey"
              size="small"
              filterable
              clearable
              placeholder="搜索并向胚子 B 添加词缀（可多次添加）"
              class="builder-mod-sel"
            >
              <el-option
                v-for="opt in partnerModifierOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>
            <el-button
              size="small"
              type="primary"
              :disabled="!partnerModKey || store.applying"
              @click="addAffixToPartner"
            >
              + 添加词缀
            </el-button>
          </div>
        </div>

        <div v-if="itemB && itemB.affixes.length" class="affix-pick-list">
          <div
            v-for="af in itemB.affixes"
            :key="af.key"
            class="recomb-affix-row"
            :class="{
              'is-selected': mode === 'predictable' && selectedKeySet.has(af.key),
              'is-exclusive': af.isExclusive,
              'is-fractured': af.fractured,
              'is-clickable': mode === 'predictable' && !recState.destroyed
            }"
            @click="mode === 'predictable' && !recState.destroyed ? toggleSelectAffix(af.key) : null"
          >
            <el-checkbox
              v-if="mode === 'predictable'"
              :model-value="selectedKeySet.has(af.key)"
              size="small"
              @click.stop
              @change="toggleSelectAffix(af.key)"
            />
            <span class="side-chip" :class="af.affixType">{{ af.affixType === 'prefix' ? '前' : '后' }}</span>
            <div class="affix-text-col">
              <div class="affix-main-line">{{ af.displayText || af.rolledText || af.text }}</div>
              <div class="affix-sub-tags">
                <span v-if="af.displayTierName || af.tierName" class="sub-tag">{{ cleanTier(af.displayTierName || af.tierName) }}</span>
                <span v-if="af.fractured" class="sub-tag is-fractured">破裂·绑定底材</span>
                <span v-if="af.isExclusive" class="sub-tag is-exclusive">{{ af.exclusiveReason || '独占词缀' }}</span>
              </div>
            </div>
            <span v-if="mode === 'unpredictable' && keepProbOf(af.key) !== null" class="keep-prob-pill">
              留 {{ formatProb(keepProbOf(af.key)) }}
            </span>
            <div class="partner-affix-ops" @click.stop>
              <button
                type="button"
                class="mini-icon-btn"
                :title="af.fractured ? '取消破裂' : '设为破裂'"
                @click="togglePartnerFractured(af)"
              >
                裂
              </button>
              <button
                type="button"
                class="mini-icon-btn is-del"
                title="移除词缀"
                @click="removePartnerAffix(af)"
              >
                ×
              </button>
            </div>
          </div>
        </div>
        <div v-else class="slot-empty">
          <p v-if="!itemB">尚未放入胚子 B。可将当前装备「存入胚子 B」、粘贴剪贴板装备，或点击「快速构造」选择同类型底材并添加词缀。</p>
          <p v-else>胚子 B 当前无显式词缀，点击「快速构造」可添加词缀。</p>
        </div>
      </section>
    </div>

    <!-- Validation Errors & Warnings -->
    <div v-if="activeErrors.length" class="recomb-notice-box is-error">
      <div v-for="(err, idx) in activeErrors" :key="idx">• {{ err }}</div>
    </div>
    <div v-if="activeWarnings.length" class="recomb-notice-box is-warn">
      <div v-for="(warn, idx) in activeWarnings" :key="idx">• {{ warn }}</div>
    </div>

    <!-- Unpredictable Mode Preview & Action -->
    <section v-if="mode === 'unpredictable'" class="recomb-preview-card">
      <div class="preview-metrics-grid">
        <div class="metric-cell">
          <small>50/50 选底与物等（3.30 无平摊）</small>
          <b v-if="unpred.valid && unpred.baseChoiceProbabilities">
            A {{ unpred.baseChoiceProbabilities.baseAName }} (iLvl {{ unpred.baseChoiceProbabilities.itemLevelA }}) 50%
            /
            B {{ unpred.baseChoiceProbabilities.baseBName }} (iLvl {{ unpred.baseChoiceProbabilities.itemLevelB }}) 50%
          </b>
          <b v-else>—</b>
        </div>
        <div class="metric-cell">
          <small>前缀槽位产出分布</small>
          <b v-if="unpred.valid">{{ formatSlotDist(unpred.sideCountDistributions?.prefix) }}</b>
          <b v-else>—</b>
        </div>
        <div class="metric-cell">
          <small>后缀槽位产出分布</small>
          <b v-if="unpred.valid">{{ formatSlotDist(unpred.sideCountDistributions?.suffix) }}</b>
          <b v-else>—</b>
        </div>
        <div class="metric-cell">
          <small>单次预计消耗（默认不折入 C）</small>
          <b v-if="unpred.fee">
            {{ unpred.fee.gold.toLocaleString('zh-CN') }} 金币 + {{ unpred.fee.dust.toLocaleString('zh-CN') }} 奇术之尘
          </b>
          <b v-else>—</b>
        </div>
      </div>

      <div v-if="unpred.exclusiveConflict" class="conflict-line is-exclusive">
        <b>独占词缀冲突（整装最多保留 1 条）：</b>
        检测到 {{ unpred.exclusiveAffixes.length }} 条独占词缀（{{ unpred.exclusiveAffixes.map((e) => e.text).slice(0, 3).join('；') }}），任意一侧先抽中独占词后，其余独占词将全部移出候选池。
      </div>
      <div v-if="unpred.nnnConflicts?.onBaseA?.length || unpred.nnnConflicts?.onBaseB?.length" class="conflict-line is-nnn">
        <b>跨底材 NNN / 破裂约束提示：</b>
        <span v-if="unpred.nnnConflicts.onBaseA.length">
          选 A 底时将剔除 {{ unpred.nnnConflicts.onBaseA.length }} 条不兼容词缀；
        </span>
        <span v-if="unpred.nnnConflicts.onBaseB.length">
          选 B 底时将剔除 {{ unpred.nnnConflicts.onBaseB.length }} 条不兼容词缀。
        </span>
      </div>

      <div class="recomb-exec-bar">
        <small class="exec-hint">不可预测模式必定产出一件成品（销毁胚子 B），完整支持顶部「撤销」回滚。</small>
        <el-button
          type="primary"
          size="default"
          :disabled="!unpred.valid || store.applying"
          @click="runUnpredictable"
        >
          执行随机重铸合成
        </el-button>
      </div>
    </section>

    <!-- Predictable Mode Preview & Action -->
    <section v-else class="recomb-preview-card">
      <div class="preview-metrics-grid">
        <div class="metric-cell">
          <small>定向合成成功率（{{ pred.modelLabel || '3.30 社区实测模型' }}）</small>
          <b class="prob-big" :class="predictableToneClass">
            {{ pred.valid ? formatProb(pred.successProbability) : '请勾选合法词缀' }}
          </b>
        </div>
        <div class="metric-cell">
          <small>失败双毁风险</small>
          <b class="prob-danger">
            {{ pred.valid ? `${formatProb(pred.destroyProbability)}（两件同时销毁）` : '—' }}
          </b>
        </div>
        <div class="metric-cell">
          <small>成功时选底概率</small>
          <b v-if="pred.valid && pred.baseChoiceProbabilities">
            A {{ formatProb(pred.baseChoiceProbabilities.A) }} (iLvl {{ pred.baseChoiceProbabilities.itemLevelA }})
            /
            B {{ formatProb(pred.baseChoiceProbabilities.B) }} (iLvl {{ pred.baseChoiceProbabilities.itemLevelB }})
          </b>
          <b v-else>—</b>
        </div>
        <div class="metric-cell">
          <small>单次预计消耗（默认不折入 C）</small>
          <b v-if="pred.fee">
            {{ pred.fee.gold.toLocaleString('zh-CN') }} 金币 + {{ pred.fee.dust.toLocaleString('zh-CN') }} 奇术之尘
          </b>
          <b v-else>—</b>
        </div>
      </div>

      <div class="recomb-exec-bar">
        <small class="exec-hint">
          已勾选 <b>{{ selectedKeys.length }}</b> 条保留词缀。失败时两件胚子同时损毁，可点击「撤销」完整恢复双胚子。
        </small>
        <div class="exec-btns">
          <el-button size="small" plain :disabled="!selectedKeys.length" @click="clearSelection">清空勾选</el-button>
          <el-button
            type="warning"
            size="default"
            :disabled="!pred.valid || store.applying"
            @click="runPredictable"
          >
            执行可预测合成（{{ pred.valid ? formatProb(pred.successProbability) : '不可用' }}）
          </el-button>
        </div>
      </div>
    </section>

    <!-- Partner Clipboard Import Dialog -->
    <el-dialog v-model="pasteDialogVisible" title="粘贴导入重铸供体（胚子 B）" width="520px" append-to-body>
      <div class="paste-dialog-body">
        <p class="paste-hint">在游戏中将指针悬停在同类型装备上按 Ctrl+C 复制，粘贴到下方即可设为胚子 B（不影响当前工作台胚子 A）：</p>
        <el-input
          v-model="pasteRawText"
          type="textarea"
          :rows="8"
          placeholder="在此粘贴 PoE 1 装备文本（支持国服简体与国际服英文/汉化）..."
        />
      </div>
      <template #footer>
        <el-button size="small" @click="pasteDialogVisible = false">取消</el-button>
        <el-button size="small" type="primary" :disabled="!pasteRawText.trim() || store.applying" @click="confirmImportPartner">
          导入为胚子 B
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { electronApi } from '../../../api/electron.js'
import { useCraftingStore } from '../craftingStore.js'
import { INFLUENCE_LABELS, rarityLabel } from './craftLabels.js'

const emit = defineEmits(['error'])
const store = useCraftingStore()

const mode = ref('unpredictable')
const selectedKeys = ref([])
const showPartnerBuilder = ref(false)
const pasteDialogVisible = ref(false)
const pasteRawText = ref('')
const partnerModKey = ref('')

const partnerForm = reactive({
  baseId: '',
  itemLevel: 86,
  rarity: 'rare'
})

const recState = computed(() => store.recombinator || {})
const itemA = computed(() => recState.value.itemA || null)
const itemB = computed(() => recState.value.itemB || null)
const unpred = computed(() => recState.value.unpredictable || {})
const pred = computed(() => recState.value.predictable || {})
const selectedKeySet = computed(() => new Set(selectedKeys.value))

const activeErrors = computed(() => (
  mode.value === 'predictable'
    ? (pred.value.errors || recState.value.inputValidation?.errors || [])
    : (unpred.value.errors || recState.value.inputValidation?.errors || [])
))

const activeWarnings = computed(() => (
  mode.value === 'predictable'
    ? (pred.value.warnings || [])
    : (unpred.value.warnings || [])
))

const predictableToneClass = computed(() => {
  if (!pred.value.valid) return ''
  const p = Number(pred.value.successProbability || 0)
  if (p >= 0.45) return 'is-good'
  if (p >= 0.15) return 'is-mid'
  return 'is-low'
})

const partnerBaseCatalog = ref(null)
let partnerCatalogReqId = 0

watch(
  () => [partnerForm.baseId, partnerForm.itemLevel, store.session?.baseId],
  async ([targetBaseId, targetIlvl, mainBaseId]) => {
    const reqId = ++partnerCatalogReqId
    if (!targetBaseId || targetBaseId === mainBaseId) {
      partnerBaseCatalog.value = null
      return
    }
    try {
      const res = await electronApi.crafting.searchModifierCatalog?.({
        baseId: targetBaseId,
        itemLevel: Number(targetIlvl) || 86
      })
      if (reqId === partnerCatalogReqId) {
        partnerBaseCatalog.value = res || null
      }
    } catch {
      if (reqId === partnerCatalogReqId) {
        partnerBaseCatalog.value = null
      }
    }
  },
  { immediate: true }
)

const partnerModifierOptions = computed(() => {
  const out = []
  const isDifferentBase = Boolean(partnerForm.baseId && store.session?.baseId && partnerForm.baseId !== store.session.baseId)
  const sourceCatalog = isDifferentBase ? partnerBaseCatalog.value : store.catalog
  const groups = sourceCatalog?.groups || []
  for (const grp of groups) {
    for (const entry of (grp.entries || grp.modifiers || [])) {
      const sideLabel = entry.affixType === 'suffix' ? '后缀' : '前缀'
      for (const tier of (entry.tiers || []).slice(0, 3)) {
        const tierLabel = cleanTier(tier.displayName || tier.name || `T${tier.tier}`)
        const text = String(tier.displayText || tier.text || entry.displayName || entry.name || '').replace(/\r?\n/g, ' / ')
        out.push({
          value: `${entry.id}|${tier.id}`,
          label: `[${sideLabel}·${tierLabel}] ${text}`
        })
      }
    }
  }
  return out.slice(0, 400)
})

watch(
  () => [store.session?.baseId, store.session?.itemLevel, itemB.value?.baseId, itemB.value?.itemLevel],
  () => {
    if (!partnerForm.baseId || !(recState.value.sameClassBases || []).some((b) => b.id === partnerForm.baseId)) {
      partnerForm.baseId = itemB.value?.baseId || store.session?.baseId || ''
    }
    partnerForm.itemLevel = itemB.value?.itemLevel || store.session?.itemLevel || 86
  },
  { immediate: true }
)

// Prune invalid selectedKeys whenever items change
watch(
  () => [itemA.value?.affixes, itemB.value?.affixes],
  () => {
    const validSet = new Set([
      ...(itemA.value?.affixes || []).map((a) => a.key),
      ...(itemB.value?.affixes || []).map((a) => a.key)
    ])
    const filtered = selectedKeys.value.filter((k) => validSet.has(k))
    if (filtered.length !== selectedKeys.value.length) {
      selectedKeys.value = filtered
    }
  }
)

watch(
  [selectedKeys, mode],
  async ([keys, curMode]) => {
    if (curMode === 'predictable' && store.sessionId && store.activeTab === 'recombinator') {
      try {
        await store.refreshRecombinatorPreview(keys)
      } catch {
        // Ignore transient preview refresh errors
      }
    }
  },
  { deep: true }
)

function influenceLabel(inf) {
  return INFLUENCE_LABELS[inf] || inf
}

function cleanTier(raw) {
  const s = String(raw || '').trim()
  const m = s.match(/\b(T\d+)\b/i)
  if (m) return m[1].toUpperCase()
  if (/尊崇/.test(s)) return 'T0 尊崇'
  return s || 'T1'
}

function formatProb(p) {
  const num = Number(p)
  if (!Number.isFinite(num)) return '—'
  const pct = num * 100
  if (pct >= 10) return `${pct.toFixed(1).replace(/\.0$/, '')}%`
  return `${pct.toFixed(2).replace(/\.?0+$/, '')}%`
}

function keepProbOf(key) {
  const map = unpred.value?.affixKeepProbabilities
  if (!map || !(key in map)) return null
  return Number(map[key])
}

function formatSlotDist(dist) {
  if (!dist || typeof dist !== 'object') return '—'
  const parts = Object.entries(dist)
    .filter(([, p]) => Number(p) > 0.0005)
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .map(([cnt, p]) => `${cnt}词 ${formatProb(p)}`)
  return parts.length ? parts.join(' · ') : '0词 100%'
}

function toggleSelectAffix(key) {
  const next = new Set(selectedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  selectedKeys.value = [...next]
}

function clearSelection() {
  selectedKeys.value = []
}

function toggleBuilder() {
  showPartnerBuilder.value = !showPartnerBuilder.value
}

function openPartnerPaste() {
  pasteRawText.value = ''
  pasteDialogVisible.value = true
}

async function runGuarded(fn) {
  try {
    emit('error', '')
    await fn()
  } catch (error) {
    emit('error', error?.message || '重铸台操作失败')
  }
}

function stashCurrentToPartner(resetMain = true) {
  return runGuarded(() => store.stashToRecombinatorPartner(resetMain))
}

function copyMainToPartner() {
  return runGuarded(() => store.copyToRecombinatorPartner())
}

function swapItems() {
  return runGuarded(() => store.swapRecombinatorItems())
}

function clearPartner() {
  return runGuarded(() => store.clearRecombinatorPartner())
}

function confirmImportPartner() {
  return runGuarded(async () => {
    await store.importRecombinatorPartnerClipboard(pasteRawText.value)
    pasteDialogVisible.value = false
    pasteRawText.value = ''
  })
}

function createPartnerBase() {
  return runGuarded(() => store.createRecombinatorPartner({
    baseId: partnerForm.baseId,
    itemLevel: partnerForm.itemLevel,
    rarity: partnerForm.rarity
  }))
}

function addAffixToPartner() {
  if (!partnerModKey.value) return
  const [modifierId, tierId] = partnerModKey.value.split('|')
  return runGuarded(async () => {
    await store.partnerAddAffix({ modifierId, tierId })
    partnerModKey.value = ''
  })
}

function removePartnerAffix(af) {
  return runGuarded(() => store.partnerRemoveAffix(af.affixType, af.index))
}

function togglePartnerFractured(af) {
  return runGuarded(() => store.partnerToggleFractured(af.affixType, af.index))
}

function runUnpredictable() {
  return runGuarded(async () => {
    await store.executeUnpredictableRecombine()
    selectedKeys.value = []
  })
}

function runPredictable() {
  return runGuarded(async () => {
    await store.executePredictableRecombine(selectedKeys.value)
    selectedKeys.value = []
  })
}

function doUndo() {
  return runGuarded(() => store.undo())
}

function recoverDestroyed() {
  return runGuarded(() => store.recoverDestroyedRecombinator())
}
</script>

<style scoped lang="less">
.recombinator-panel {
  display: grid;
  gap: 10px;
}

.recomb-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.recomb-mode-row,
.recomb-quick-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  :deep(.el-button + .el-button) { margin-left: 0; }
}

.recomb-destroyed-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--el-color-danger-light-5);
  background: var(--el-color-danger-light-9);
}

.destroyed-text {
  display: grid;
  gap: 2px;
  b { font-size: 13px; color: var(--el-color-danger); }
  small { font-size: 11.5px; color: var(--text-regular); }
}

.destroyed-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.recomb-dual-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.recomb-slot-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
  min-width: 0;
}

.slot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-lighter);
}

.slot-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.slot-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
  &.is-a {
    background: var(--el-color-primary-light-9);
    color: var(--brand-color);
    border: 1px solid var(--el-color-primary-light-5);
  }
  &.is-b {
    background: var(--el-fill-color-dark);
    color: var(--text-primary);
    border: 1px solid var(--border-base);
  }
}

.slot-base-name {
  font-size: 13px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.slot-head-ops {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  :deep(.el-button + .el-button) { margin-left: 0; }
}

.slot-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
  font-family: var(--font-numeric);
}

.slot-flags {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.flag-pill {
  font-style: normal;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-1);
  border: 1px solid var(--border-lighter);
  color: var(--text-regular);
  &.is-inf {
    color: var(--brand-color);
    border-color: var(--el-color-primary-light-5);
  }
  &.is-danger {
    color: var(--el-color-danger);
    border-color: var(--el-color-danger-light-5);
    background: var(--el-color-danger-light-9);
  }
}

.partner-builder-box {
  display: grid;
  gap: 6px;
  padding: 8px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
}

.builder-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.builder-base-sel { flex: 1; min-width: 120px; }
.builder-ilvl { width: 82px; }
.builder-rarity { width: 76px; }
.builder-mod-sel { flex: 1; min-width: 160px; }

.affix-pick-list {
  display: grid;
  gap: 5px;
}

.recomb-affix-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &.is-clickable {
    cursor: pointer;
    &:hover { border-color: var(--control-hover-border); }
  }
  &.is-selected {
    border-color: var(--brand-color);
    background: var(--el-color-primary-light-9);
  }
  &.is-exclusive {
    border-left: 3px solid var(--el-color-warning);
  }
  &.is-fractured {
    border-left: 3px solid var(--brand-color);
  }
}

.side-chip {
  flex-shrink: 0;
  margin-top: 1px;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10.5px;
  font-weight: 600;
  &.prefix {
    background: rgba(84, 138, 214, 0.16);
    color: var(--el-color-primary);
  }
  &.suffix {
    background: rgba(198, 140, 74, 0.16);
    color: var(--el-color-warning);
  }
}

.affix-text-col {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}

.affix-main-line {
  font-size: 12px;
  line-height: 1.35;
  color: var(--text-primary);
  word-break: break-word;
}

.affix-sub-tags {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.sub-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  color: var(--text-secondary);
  &.is-exclusive {
    background: var(--el-color-warning-light-9);
    color: var(--el-color-warning);
    border: 1px solid var(--el-color-warning-light-7);
  }
  &.is-fractured {
    background: var(--el-color-primary-light-9);
    color: var(--brand-color);
  }
}

.keep-prob-pill {
  flex-shrink: 0;
  font-size: 11px;
  font-family: var(--font-numeric);
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  color: var(--text-regular);
}

.partner-affix-ops {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.mini-icon-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--border-base);
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  &:hover { color: var(--brand-color); border-color: var(--brand-color); }
  &.is-del:hover { color: var(--el-color-danger); border-color: var(--el-color-danger); }
}

.slot-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
  p { margin: 0; line-height: 1.5; }
}

.recomb-notice-box {
  display: grid;
  gap: 3px;
  padding: 8px 10px;
  border-radius: 5px;
  font-size: 12px;
  line-height: 1.45;
  &.is-error {
    border: 1px solid var(--el-color-danger-light-5);
    background: var(--el-color-danger-light-9);
    color: var(--el-color-danger);
  }
  &.is-warn {
    border: 1px solid var(--el-color-warning-light-5);
    background: var(--el-color-warning-light-9);
    color: var(--text-regular);
  }
}

.recomb-preview-card {
  display: grid;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
}

.preview-metrics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
}

.metric-cell {
  display: grid;
  gap: 2px;
  small { font-size: 11px; color: var(--text-secondary); }
  b { font-size: 12.5px; color: var(--text-primary); font-family: var(--font-numeric); }
}

.prob-big {
  font-size: 15px !important;
  &.is-good { color: var(--el-color-success) !important; }
  &.is-mid { color: var(--brand-color) !important; }
  &.is-low { color: var(--el-color-danger) !important; }
}

.prob-danger {
  color: var(--el-color-danger) !important;
}

.conflict-line {
  padding: 6px 9px;
  border-radius: 5px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-regular);
  background: var(--surface-1);
  border: 1px solid var(--border-lighter);
  &.is-exclusive { border-left: 3px solid var(--el-color-warning); }
  &.is-nnn { border-left: 3px solid var(--el-color-danger); }
}

.recomb-exec-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 1px solid var(--border-lighter);
}

.exec-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.exec-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}

.paste-dialog-body {
  display: grid;
  gap: 8px;
}

.paste-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

@media (max-width: 820px) {
  .recomb-dual-grid,
  .preview-metrics-grid {
    grid-template-columns: 1fr;
  }
}
</style>
