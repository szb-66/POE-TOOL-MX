<template>
  <el-card class="item-preview-card">
    <template #header>
      <div class="card-heading">
        <div class="heading-left">
          <b>当前装备</b>
          <span v-if="store.foreseeing" class="foresee-pill">希内科拉预见中 · 悬停通货可预览</span>
        </div>
        <div class="heading-actions">
          <el-button size="small" :disabled="!store.canUndo || store.applying" @click="doUndo">撤销</el-button>
          <el-button size="small" :disabled="!store.canRedo || store.applying" @click="doRedo">重做</el-button>
          <el-button size="small" :disabled="store.applying" @click="saveQuickSnapshot">存快照</el-button>
          <el-button size="small" @click="exportItemText">导出文本</el-button>
          <el-button
            size="small"
            :type="store.editMode ? 'primary' : 'default'"
            :disabled="store.recombinatorDestroyed || store.applying"
            @click="store.editMode = !store.editMode"
          >
            {{ store.editMode ? '完成编辑' : '自由编辑' }}
          </el-button>
          <el-button size="small" type="danger" plain :disabled="store.applying" @click="doReset">重置</el-button>
        </div>
      </div>
    </template>

    <!-- Recombinator Destroyed Recovery Banner -->
    <div v-if="store.recombinatorDestroyed" class="recomb-destroyed-banner">
      <div class="recomb-destroyed-text">
        <b>可预测重铸合成失败：双胚子已损毁</b>
        <small>点击「撤销」可完整还原合成前的胚子 A 与胚子 B，或点击「重新开胚」。</small>
      </div>
      <div class="recomb-destroyed-btns">
        <el-button type="primary" size="small" :disabled="!store.canUndo || store.applying" @click="doUndo">
          撤销恢复
        </el-button>
        <el-button size="small" plain :disabled="store.applying" @click="recoverDestroyedItem">
          重新开胚
        </el-button>
      </div>
    </div>

    <!-- Mirror Return Banner -->
    <div v-if="store.hasMirrorSource" class="mirror-banner">
      <div class="mirror-banner-text">
        <b>当前正在查看卡兰德之镜生成的镜像副本</b>
        <small>镜像副本不可修改，你可以随时切回未改变的原件继续制作。</small>
      </div>
      <el-button type="primary" size="small" :disabled="store.applying" @click="returnToMirrorSource">
        切回原件继续制作
      </el-button>
    </div>

    <!-- Split Fossil 2-Choice Comparison -->
    <section v-if="store.pendingSplitResults.length" class="split-picker">
      <div class="split-picker-head">
        <b>分裂化石产物二选一</b>
        <small>请选择一件带 Split 标记的装备继续制作（选择前其余制作操作暂停）</small>
      </div>
      <div class="split-compare-grid">
        <button
          v-for="(result, index) in store.pendingSplitResults"
          :key="result.itemId"
          type="button"
          class="split-option-card"
          :disabled="store.applying"
          @click="chooseSplitResult(result)"
        >
          <header class="split-option-title" :class="`rarity-${result.state.rarity}`">
            <strong>产物 {{ index + 1 }} · {{ rarityLabel(result.state.rarity) }}</strong>
            <span>{{ result.state.prefixes.length }}前 / {{ result.state.suffixes.length }}后</span>
          </header>
          <ul class="split-affix-list">
            <li
              v-for="(affix, aIdx) in [...result.state.prefixes, ...result.state.suffixes]"
              :key="`${result.itemId}-${aIdx}`"
            >
              <i class="split-side" :class="affix.affixType">{{ affix.affixType === 'prefix' ? '前' : '后' }}</i>
              <span>{{ affixText(affix) }}</span>
            </li>
            <li v-if="!result.state.prefixes.length && !result.state.suffixes.length" class="split-empty">无显式词缀</li>
          </ul>
          <footer class="split-option-cta">选择此装备继续制作 →</footer>
        </button>
      </div>
    </section>

    <!-- Authentic POE Game-Style Tooltip Card -->
    <article class="poe-item" :class="[`rarity-${store.currentState.rarity}`, { 'is-corrupted': store.currentState.corrupted, 'is-mirrored': store.currentState.mirrored }]">
      <!-- Header bar with influence crests -->
      <header class="poe-header">
        <span class="influence-crest left" :class="leftInfluence ? `inf-${leftInfluence}` : 'empty'" :title="leftInfluence ? influenceLabel(leftInfluence) : ''">
          {{ leftInfluence ? influenceGlyph(leftInfluence) : '' }}
        </span>
        <div class="poe-title-center">
          <div class="poe-title-badges">
            <span class="rarity-text">{{ rarityLabel(store.currentState.rarity) }}</span>
            <em v-for="inf in store.currentState.influences" :key="inf" class="state-badge influence">
              {{ influenceLabel(inf) }}
            </em>
            <em v-if="store.session.variant?.kind === 'synthesized'" class="state-badge synth">追忆</em>
            <em v-if="store.currentState.enchanted" class="state-badge enchanted">已附魔</em>
            <em v-if="store.session.foreseeing" class="state-badge foreseeing">预见中</em>
            <em v-if="store.session.imprint" class="state-badge imprint">有拓印</em>
          </div>
          <strong class="item-base-name">{{ store.session.base.displayName || store.session.base.name }}</strong>
        </div>
        <span class="influence-crest right" :class="rightInfluence ? `inf-${rightInfluence}` : 'empty'" :title="rightInfluence ? influenceLabel(rightInfluence) : ''">
          {{ rightInfluence ? influenceGlyph(rightInfluence) : '' }}
        </span>
      </header>

      <!-- Meta strip -->
      <div class="item-meta">
        <span>物品等级：<b>{{ store.session.itemLevel }}</b></span>
        <span>
          前缀 <b>{{ store.currentState.prefixes.length }}/{{ currentAffixLimit('prefix') }}</b>
          · 后缀 <b>{{ store.currentState.suffixes.length }}/{{ currentAffixLimit('suffix') }}</b>
        </span>
      </div>

      <!-- Properties & Local Computed Stats -->
      <section class="poe-section props-section">
        <div v-if="showQualityLine" class="item-property" :class="{ 'quality-overridden': stats?.qualityOverridden }">
          <b>品质：</b>
          <span :class="{ augmented: qualityValue > 0 && !stats?.qualityOverridden }">
            +{{ qualityValue }}%
            <small v-if="stats?.qualityOverridden">（已被品质附魔覆写）</small>
          </span>
        </div>

        <div v-if="catalystInfo?.type && catalystInfo?.amount > 0" class="item-property">
          <b>{{ catalystInfo.label || catalystLabel(catalystInfo.type) }}品质：</b>
          <span class="augmented">+{{ catalystInfo.amount }}%</span>
        </div>

        <div v-if="baseDefencePercentile != null" class="item-property">
          <b>基础防御百分比：</b>
          <span class="prop-muted">{{ baseDefencePercentile }}%</span>
        </div>

        <div v-for="stat in computedStatRows" :key="stat.id" class="item-property">
          <b>{{ stat.label }}：</b>
          <span v-if="stat.segments?.length" class="elemental-segments">
            <template v-for="(seg, sIdx) in stat.segments" :key="seg.element">
              <i :class="`elem-${seg.color}`">{{ seg.text }}</i>
              <b v-if="sIdx < stat.segments.length - 1" class="seg-sep">, </b>
            </template>
          </span>
          <span v-else :class="statValueClass(stat)">{{ stat.displayText }}</span>
        </div>

        <!-- Weapon Calculated DPS Bar -->
        <div v-if="weaponDps && weaponDps.total > 0" class="dps-bar" title="基于当前局部伤害词缀、品质与攻速实时计算">
          <span class="dps-tag">估算面板</span>
          <span v-if="weaponDps.physical > 0" class="dps-chip phys">物理 <b>{{ formatDps(weaponDps.physical) }}</b></span>
          <span v-if="weaponDps.elemental > 0" class="dps-chip elem">元素 <b>{{ formatDps(weaponDps.elemental) }}</b></span>
          <span v-if="weaponDps.chaos > 0" class="dps-chip chaos">混沌 <b>{{ formatDps(weaponDps.chaos) }}</b></span>
          <span class="dps-chip total">总 DPS <b>{{ formatDps(weaponDps.total) }}</b></span>
        </div>
      </section>

      <!-- Requirements -->
      <section v-if="reqInfo" class="poe-section item-requirements">
        <b>需求</b>
        <span>
          等级 <em :class="{ augmented: reqInfo.levelAugmented }">{{ reqInfo.level }}</em>
          <template v-if="reqInfo.strength">，力量 <em>{{ reqInfo.strength }}</em></template>
          <template v-if="reqInfo.dexterity">，敏捷 <em>{{ reqInfo.dexterity }}</em></template>
          <template v-if="reqInfo.intelligence">，智慧 <em>{{ reqInfo.intelligence }}</em></template>
        </span>
      </section>

      <!-- 2x3 Authentic POE Metallic Sockets & Links -->
      <section
        v-if="socketLayout.count > 0"
        class="poe-section socket-section"
        :aria-label="`插槽 ${socketLayout.colorSummary}，连接 ${socketLayout.linkSummary}`"
      >
        <div class="socket-grid" :class="{ 'single-col': socketLayout.count === 1 }">
          <template v-for="slot in socketLayout.slots" :key="slot.id">
            <div
              class="socket-cell"
              :style="{ gridRow: slot.row, gridColumn: slot.col }"
            >
              <span class="poe-socket" :class="`socket-${slot.color.toLowerCase()}`">
                <i>{{ slot.color }}</i>
              </span>
              <span v-if="slot.linkRight" class="socket-bar bar-h-right" />
              <span v-if="slot.linkLeft" class="socket-bar bar-h-left" />
              <span v-if="slot.linkDown" class="socket-bar bar-v-down" />
            </div>
          </template>
        </div>
        <small class="socket-caption">{{ socketLayout.count }}孔 · {{ socketLayout.linkSummary || '无连' }}</small>
      </section>

      <!-- Quality Effect / Enchantment -->
      <section v-if="store.currentState.qualityEffect" class="poe-section enchant-section">
        <span class="enchant-label">附魔</span>
        <p>{{ store.currentState.displayQualityEffect || store.currentState.qualityEffect }}</p>
      </section>

      <!-- Implicits Section (Base / Synthesized / Vaal / Eldritch) -->
      <section v-if="hasAnyImplicits" class="poe-section implicits-section">
        <div
          v-for="implicit in displayedBaseImplicits"
          :key="implicit.id || implicit.rolledText || implicit.text"
          class="implicit-row"
          :class="{ catalysed: implicit.catalystMatched }"
        >
          {{ rolledTextWithRanges(implicit) }}
        </div>

        <div
          v-for="(implicit, idx) in store.currentState.implicits"
          :key="`synth-${idx}`"
          class="implicit-row synth-implicit"
        >
          {{ implicit }}
        </div>

        <div v-if="displayedVaalImplicit" class="implicit-row vaal-implicit">
          <b>瓦尔腐化隐式 · T{{ displayedVaalImplicit.tier }}</b>
          <span>{{ displayedVaalImplicit.displayText || displayedVaalImplicit.rolledText || displayedVaalImplicit.text }}</span>
          <small>{{ formatTags(displayedVaalImplicit.displayTags) }}</small>
        </div>

        <div
          v-for="implicit in displayedEldritchImplicits"
          :key="implicit.source"
          class="implicit-row eldritch-implicit"
          :class="[implicit.source, { catalysed: implicit.catalystMatched }]"
        >
          <b>{{ eldritchSourceLabel(implicit.source) }}隐式 · T{{ implicit.tier }}</b>
          <span>{{ implicit.displayText || implicit.rolledText || implicit.text }}</span>
          <small>{{ formatTags(implicit.displayTags) }}</small>
        </div>

        <div v-if="displayedEldritchImplicits.length" class="dominance-row">
          <b>{{ eldritchDominance.label }}</b>
          <span>{{ eldritchDominance.hint }}</span>
        </div>
      </section>

      <!-- Explicit Affixes (Always Expanded Details!) -->
      <section class="poe-section affixes-section">
        <div v-if="!displayedPrefixes.length && !displayedSuffixes.length" class="empty-affixes">
          无显式词缀
        </div>

        <!-- Prefixes -->
        <div
          v-for="(affix, index) in displayedPrefixes"
          :key="affixKey(affix, `p-${index}`)"
          class="affix-row prefix"
          :class="affixRowClasses(affix)"
        >
          <div class="affix-main">
            <div class="affix-lines">
              <p v-for="(line, lIdx) in effectLines(affix)" :key="lIdx">{{ line }}</p>
            </div>
            <div class="affix-meta-line">
              <span class="side-pill prefix">前缀</span>
              <span class="tier-text">{{ affixCompactMeta(affix) }}</span>
              <span class="meta-dot">·</span>
              <span class="source-text">{{ sourceLabel(affix) }}</span>
              <template v-if="affix.displayTags?.length">
                <span class="meta-dot">·</span>
                <span class="tag-list">{{ formatTags(affix.displayTags) }}</span>
              </template>
            </div>
          </div>
          <div class="affix-badges">
            <em v-if="affix.fractured" class="mod-badge fractured">破裂</em>
            <em v-if="affix.veiled" class="mod-badge veiled">未揭露</em>
            <em v-if="affix.unmapped || affix.source === 'unmapped'" class="mod-badge unmapped">未映射·只读</em>
            <em v-if="affix.source === 'essence' && affix.sourceItemId" class="mod-badge essence">精华</em>
            <em v-if="affix.source === 'crafted'" class="mod-badge crafted">{{ affix.metaCraft ? '元工艺' : '工艺' }}</em>
            <em v-if="affix.catalystMatched" class="mod-badge catalysed">催化</em>
          </div>

          <!-- Inline Edit Controls when editMode is ON -->
          <div v-if="store.editMode" class="affix-inline-editor">
            <template v-if="!affix.veiled && !affix.unmapped && affix.valueRanges?.length">
              <label
                v-for="(range, rIdx) in affix.valueRanges"
                :key="rIdx"
                class="val-input-wrap"
              >
                <span>[{{ range.min }}-{{ range.max }}]</span>
                <el-input-number
                  size="small"
                  class="val-input"
                  :controls="false"
                  :min="Math.min(range.min, range.max)"
                  :max="Math.max(range.min, range.max)"
                  :step="rangeStep(range)"
                  :model-value="affix.rolledValues?.[rIdx] ?? range.min"
                  :disabled="store.applying"
                  @change="val => updateAffixSingleValue('prefix', index, affix, rIdx, val)"
                />
              </label>
            </template>
            <el-button
              v-if="!affix.veiled"
              size="small"
              link
              class="inline-btn"
              :disabled="store.applying"
              @click="toggleAffixFractured('prefix', index)"
            >
              {{ affix.fractured ? '取消破裂' : '设为破裂' }}
            </el-button>
            <el-button
              size="small"
              link
              type="danger"
              class="inline-btn danger"
              :disabled="store.applying"
              @click="removeAffix('prefix', index)"
            >
              删除
            </el-button>
          </div>
        </div>

        <!-- Suffixes -->
        <div
          v-for="(affix, index) in displayedSuffixes"
          :key="affixKey(affix, `s-${index}`)"
          class="affix-row suffix"
          :class="affixRowClasses(affix)"
        >
          <div class="affix-main">
            <div class="affix-lines">
              <p v-for="(line, lIdx) in effectLines(affix)" :key="lIdx">{{ line }}</p>
            </div>
            <div class="affix-meta-line">
              <span class="side-pill suffix">后缀</span>
              <span class="tier-text">{{ affixCompactMeta(affix) }}</span>
              <span class="meta-dot">·</span>
              <span class="source-text">{{ sourceLabel(affix) }}</span>
              <template v-if="affix.displayTags?.length">
                <span class="meta-dot">·</span>
                <span class="tag-list">{{ formatTags(affix.displayTags) }}</span>
              </template>
            </div>
          </div>
          <div class="affix-badges">
            <em v-if="affix.fractured" class="mod-badge fractured">破裂</em>
            <em v-if="affix.veiled" class="mod-badge veiled">未揭露</em>
            <em v-if="affix.unmapped || affix.source === 'unmapped'" class="mod-badge unmapped">未映射·只读</em>
            <em v-if="affix.source === 'essence' && affix.sourceItemId" class="mod-badge essence">精华</em>
            <em v-if="affix.source === 'crafted'" class="mod-badge crafted">{{ affix.metaCraft ? '元工艺' : '工艺' }}</em>
            <em v-if="affix.catalystMatched" class="mod-badge catalysed">催化</em>
          </div>

          <div v-if="store.editMode" class="affix-inline-editor">
            <template v-if="!affix.veiled && !affix.unmapped && affix.valueRanges?.length">
              <label
                v-for="(range, rIdx) in affix.valueRanges"
                :key="rIdx"
                class="val-input-wrap"
              >
                <span>[{{ range.min }}-{{ range.max }}]</span>
                <el-input-number
                  size="small"
                  class="val-input"
                  :controls="false"
                  :min="Math.min(range.min, range.max)"
                  :max="Math.max(range.min, range.max)"
                  :step="rangeStep(range)"
                  :model-value="affix.rolledValues?.[rIdx] ?? range.min"
                  :disabled="store.applying"
                  @change="val => updateAffixSingleValue('suffix', index, affix, rIdx, val)"
                />
              </label>
            </template>
            <el-button
              v-if="!affix.veiled"
              size="small"
              link
              class="inline-btn"
              :disabled="store.applying"
              @click="toggleAffixFractured('suffix', index)"
            >
              {{ affix.fractured ? '取消破裂' : '设为破裂' }}
            </el-button>
            <el-button
              size="small"
              link
              type="danger"
              class="inline-btn danger"
              :disabled="store.applying"
              @click="removeAffix('suffix', index)"
            >
              删除
            </el-button>
          </div>
        </div>
      </section>

      <!-- Bottom POE Status Flags -->
      <footer
        v-if="store.currentState.corrupted || store.currentState.split || store.currentState.mirrored"
        class="poe-footer-flags"
      >
        <span v-if="store.currentState.split" class="flag-split">已分裂</span>
        <span v-if="store.currentState.mirrored" class="flag-mirrored">已镜像</span>
        <span v-if="store.currentState.corrupted" class="flag-corrupted">已腐化</span>
      </footer>
    </article>

    <!-- Non-intrusive Last Event Ticker (replaces ElMessage.success spam) -->
    <div v-if="store.lastEvent?.summary" class="event-ticker" :class="{ 'is-edit': store.lastEvent.operation === 'manual-edit' }">
      <span class="ticker-dot" />
      <span class="ticker-text">{{ store.lastEvent.summary }}</span>
    </div>
  </el-card>
</template>

<script setup>
import { computed } from 'vue'
import { electronApi } from '@/api/electron.js'
import { useCraftingStore } from '../craftingStore.js'
import {
  affixCompactMeta,
  affixDiffSignature,
  effectLines,
  formatDps,
  rolledTextWithRanges
} from '../displayFormat.js'
import {
  INFLUENCE_LABELS,
  affixKey,
  affixText,
  catalystLabel,
  eldritchSourceLabel,
  rarityLabel,
  sourceLabel
} from './craftLabels.js'

const store = useCraftingStore()

const stats = computed(() => store.computedStats)
const catalystInfo = computed(() => stats.value?.catalyst ?? store.currentState?.catalystQuality ?? null)
const qualityValue = computed(() => Number(stats.value?.quality ?? store.currentState?.quality ?? 0))
const showQualityLine = computed(() => {
  const qt = stats.value?.qualityType ?? store.session?.base?.qualityType
  return qt && qt !== 'none'
})
const baseDefencePercentile = computed(() => stats.value?.baseDefencePercentile ?? store.currentState?.baseDefencePercentile ?? null)
const computedStatRows = computed(() => stats.value?.stats ?? [])
const weaponDps = computed(() => stats.value?.weapon?.dps ?? null)
const reqInfo = computed(() => stats.value?.requirements ?? store.session?.base?.requirements ?? null)

const displayedBaseImplicits = computed(() => stats.value?.catalyst?.baseImplicits ?? store.currentState?.baseImplicits ?? [])
const displayedPrefixes = computed(() => stats.value?.catalyst?.prefixes ?? store.currentState?.prefixes ?? [])
const displayedSuffixes = computed(() => stats.value?.catalyst?.suffixes ?? store.currentState?.suffixes ?? [])
const displayedVaalImplicit = computed(() => stats.value?.catalyst?.vaalImplicit ?? store.currentState?.vaalImplicit ?? null)
const displayedEldritchImplicits = computed(() => {
  const src = stats.value?.catalyst?.eldritchImplicits ?? store.currentState?.eldritchImplicits
  return [src?.exarch, src?.eater].filter(Boolean)
})
const hasAnyImplicits = computed(() => Boolean(
  displayedBaseImplicits.value.length
  || store.currentState?.implicits?.length
  || displayedVaalImplicit.value
  || displayedEldritchImplicits.value.length
))

const eldritchDominance = computed(() => {
  const ex = store.currentState?.eldritchImplicits?.exarch
  const ea = store.currentState?.eldritchImplicits?.eater
  const exTier = Number(ex?.tier || 0)
  const eaTier = Number(ea?.tier || 0)
  if (exTier > eaTier) return { label: '焚界者支配', hint: '古灵通货将作用于前缀' }
  if (eaTier > exTier) return { label: '灭界者支配', hint: '古灵通货将作用于后缀' }
  return { label: '无支配', hint: '两侧同阶，古灵支配通货暂不生效' }
})

const leftInfluence = computed(() => store.currentState?.influences?.[0] || '')
const rightInfluence = computed(() => store.currentState?.influences?.[1] || store.currentState?.influences?.[0] || '')

const INFLUENCE_GLYPHS = Object.freeze({
  shaper: '✦',
  elder: '❂',
  crusader: '✚',
  redeemer: '❄',
  hunter: '❖',
  warlord: '⚔'
})

function influenceGlyph(inf) {
  return INFLUENCE_GLYPHS[inf] || '◈'
}

function influenceLabel(inf) {
  return store.influence?.influenceLabels?.[inf] || INFLUENCE_LABELS[inf] || inf
}

function currentAffixLimit(type) {
  return store.currentState?.rarity === 'rare' ? (store.session?.base?.maxAffixes?.[type] ?? 3) : 1
}

function formatTags(tags = []) {
  return tags?.length ? tags.map((t) => t.label || t).join(' / ') : '无标签'
}

function statValueClass(stat) {
  if (stat.color === 'chaos') return 'elem-chaos'
  if (stat.color === 'fire') return 'elem-fire'
  if (stat.color === 'cold') return 'elem-cold'
  if (stat.color === 'lightning') return 'elem-lightning'
  if (stat.augmented) return 'augmented'
  return ''
}

function affixRowClasses(affix) {
  const sig = affixDiffSignature(affix)
  return {
    'veiled-pending': Boolean(affix.veiled),
    fractured: Boolean(affix.fractured),
    crafted: affix.source === 'crafted',
    unmapped: Boolean(affix.unmapped || affix.source === 'unmapped'),
    catalysed: Boolean(affix.catalystMatched),
    'just-changed': store.recentAffixSignatures.has(sig)
  }
}

// 2x3 authentic POE zigzag socket layout:
// index 0: (row 1, col 1), link to 1 -> right
// index 1: (row 1, col 2), link to 2 -> down
// index 2: (row 2, col 2), link to 3 -> left
// index 3: (row 2, col 1), link to 4 -> down
// index 4: (row 3, col 1), link to 5 -> right
// index 5: (row 3, col 2)
const SOCKET_COORDS = [
  { row: 1, col: 1, nextDir: 'right' },
  { row: 1, col: 2, nextDir: 'down' },
  { row: 2, col: 2, nextDir: 'left' },
  { row: 2, col: 1, nextDir: 'down' },
  { row: 3, col: 1, nextDir: 'right' },
  { row: 3, col: 2, nextDir: null }
]

const socketLayout = computed(() => {
  const state = store.currentState
  const rawSockets = state?.sockets ?? []
  const links = state?.links ?? []
  const groupBySocket = new Map(links.flatMap((group, gIdx) => group.map((id) => [id, gIdx])))

  const slots = rawSockets.slice(0, 6).map((socket, idx) => {
    const coord = SOCKET_COORDS[idx]
    const linkedToNext = idx < rawSockets.length - 1
      && groupBySocket.get(socket.id) !== undefined
      && groupBySocket.get(socket.id) === groupBySocket.get(rawSockets[idx + 1].id)
    return {
      id: socket.id || `s-${idx}`,
      color: socket.color || 'R',
      row: coord.row,
      col: coord.col,
      linkRight: linkedToNext && coord.nextDir === 'right',
      linkLeft: linkedToNext && coord.nextDir === 'left',
      linkDown: linkedToNext && coord.nextDir === 'down'
    }
  })

  const linkSizes = links.filter((g) => g.length > 1).map((g) => `${g.length}连`)
  return {
    count: rawSockets.length,
    slots,
    colorSummary: rawSockets.map((s) => s.color).join('-'),
    linkSummary: linkSizes.join(' + ')
  }
})

function rangeStep(range) {
  const hasDecimal = String(range.min).includes('.') || String(range.max).includes('.')
  return hasDecimal ? '0.01' : '1'
}

async function updateAffixSingleValue(affixType, index, affix, rIdx, rawVal) {
  const num = Number(rawVal)
  if (!Number.isFinite(num)) return
  const nextValues = [...(affix.rolledValues ?? [])]
  const range = affix.valueRanges[rIdx]
  const low = Math.min(Number(range.min), Number(range.max))
  const high = Math.max(Number(range.min), Number(range.max))
  nextValues[rIdx] = Math.max(low, Math.min(high, num))
  try {
    await store.applyEdit({ type: 'updateAffixValues', affixType, index, rolledValues: nextValues })
  } catch (error) {
    ElMessage.error(error?.message || '修改词缀数值失败')
  }
}

async function toggleAffixFractured(affixType, index) {
  try {
    await store.applyEdit({ type: 'toggleAffixFractured', affixType, index })
  } catch (error) {
    ElMessage.error(error?.message || '切换破裂状态失败')
  }
}

async function removeAffix(affixType, index) {
  try {
    await store.applyEdit({ type: 'removeAffix', affixType, index })
  } catch (error) {
    ElMessage.error(error?.message || '删除词缀失败')
  }
}

async function doUndo() {
  try { await store.undo() } catch (error) { ElMessage.error(error?.message || '无法撤销') }
}

async function doRedo() {
  try { await store.redo() } catch (error) { ElMessage.error(error?.message || '无法重做') }
}

async function doReset() {
  try { await store.reset() } catch (error) { ElMessage.error(error?.message || '无法重置') }
}

async function saveQuickSnapshot() {
  try {
    const label = `快照 #${store.snapshots.length + 1}`
    await store.saveSnapshot(label)
    ElMessage.success(`已保存「${label}」`)
  } catch (error) {
    ElMessage.error(error?.message || '保存快照失败')
  }
}

async function exportItemText() {
  try {
    const text = await store.exportSessionText()
    await electronApi.clipboard.writeText(text)
    ElMessage.success('已复制 PoB / 游戏格式装备文本到剪贴板')
  } catch (error) {
    ElMessage.error(error?.message || '导出文本失败')
  }
}

async function returnToMirrorSource() {
  try {
    await store.switchMirrorSource()
  } catch (error) {
    ElMessage.error(error?.message || '无法切回原件')
  }
}

async function chooseSplitResult(result) {
  try {
    await store.selectSplitResult(result.itemId)
  } catch (error) {
    ElMessage.error(error?.message || '无法选择分裂产物')
  }
}

async function recoverDestroyedItem() {
  try {
    await store.recoverDestroyedRecombinator()
  } catch (error) {
    ElMessage.error(error?.message || '重新开胚失败')
  }
}
</script>

<style scoped lang="less">
.item-preview-card {
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 12px 14px; }
}
.card-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.heading-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.foresee-pill {
  padding: 2px 8px;
  border: 1px solid rgba(199, 146, 234, 0.55);
  border-radius: 99px;
  background: rgba(157, 112, 208, 0.16);
  color: #cf9cff;
  font-size: 11px;
  font-weight: 600;
}
.heading-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  :deep(.el-button + .el-button) { margin-left: 0; }
}

/* Recombinator destroyed banner */
.recomb-destroyed-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 9px 12px;
  border: 1px solid var(--el-color-danger-light-5);
  border-radius: 6px;
  background: var(--el-color-danger-light-9);
}
.recomb-destroyed-text {
  display: grid;
  gap: 2px;
  b { font-size: 13px; color: var(--el-color-danger); }
  small { font-size: 11px; color: var(--text-regular); }
}
.recomb-destroyed-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Mirror return banner */
.mirror-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  padding: 9px 12px;
  border: 1px solid #65a2c7;
  border-radius: 6px;
  background: rgba(101, 162, 199, 0.12);
}
.mirror-banner-text {
  display: grid;
  gap: 2px;
  b { font-size: 13px; color: #8ad0f5; }
  small { font-size: 11px; color: var(--text-secondary); }
}

/* Split fossil picker */
.split-picker {
  display: grid;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid #8876bc;
  border-radius: 7px;
  background: rgba(136, 118, 188, 0.08);
}
.split-picker-head {
  display: grid;
  gap: 2px;
  b { color: #cbb5f7; }
  small { color: var(--text-secondary); font-size: 11px; }
}
.split-compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.split-option-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  border: 1px solid #685993;
  border-radius: 6px;
  background: #14131a;
  color: #e6e2d8;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
  &:hover:not(:disabled) { border-color: #c2a9f7; transform: translateY(-1px); }
  &:disabled { opacity: 0.55; cursor: not-allowed; }
}
.split-option-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 6px;
  border-bottom: 1px solid #353046;
  font-size: 12px;
  &.rarity-rare strong { color: #f6e07c; }
  &.rarity-magic strong { color: #88a4ff; }
  span { color: #9a96ab; font-size: 11px; }
}
.split-affix-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: #a6b4ff;
  li { display: flex; align-items: flex-start; gap: 5px; }
}
.split-side {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  font-style: normal;
  &.prefix { background: rgba(98, 148, 224, 0.24); color: #8ec0ff; }
  &.suffix { background: rgba(214, 152, 92, 0.24); color: #e8b576; }
}
.split-empty { color: #7e7b8e; }
.split-option-cta {
  text-align: right;
  font-size: 11px;
  color: #cbb5f7;
}

/* Authentic POE Tooltip Container (always authentic dark gothic frame) */
.poe-item {
  overflow: hidden;
  border: 1.5px solid #6e6c5c;
  border-radius: 5px;
  background: radial-gradient(circle at 50% 0%, #1c1a17 0%, #0d0d10 65%, #09090b 100%);
  color: #dcd7cc;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42), inset 0 0 0 1px rgba(255, 255, 255, 0.04);
  font-family: Georgia, 'Microsoft YaHei UI', serif;

  &.rarity-normal {
    border-color: #7c7c76;
    .poe-header {
      background: linear-gradient(180deg, rgba(160, 160, 152, 0.22), rgba(40, 40, 40, 0.85));
      border-bottom-color: rgba(180, 180, 172, 0.45);
      .item-base-name { color: #e0dfd9; }
    }
  }
  &.rarity-magic {
    border-color: #5a74c4;
    .poe-header {
      background: linear-gradient(180deg, rgba(78, 108, 206, 0.34), rgba(20, 26, 52, 0.9));
      border-bottom-color: rgba(120, 150, 245, 0.55);
      .item-base-name { color: #9ab2ff; }
    }
  }
  &.rarity-rare {
    border-color: #a88f4c;
    .poe-header {
      background: linear-gradient(180deg, rgba(182, 146, 62, 0.34), rgba(46, 36, 16, 0.92));
      border-bottom-color: rgba(218, 186, 98, 0.55);
      .item-base-name { color: #fce988; }
    }
  }
}

.poe-header {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 32px;
  align-items: center;
  padding: 9px 10px;
  border-bottom: 1px solid rgba(200, 180, 120, 0.35);
}
.influence-crest {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  font-size: 15px;
  user-select: none;
  &.empty { opacity: 0; }
  &.inf-shaper { color: #9db8ff; text-shadow: 0 0 8px #5d7ee8; }
  &.inf-elder { color: #b5a3c8; text-shadow: 0 0 8px #766494; }
  &.inf-crusader { color: #679eff; text-shadow: 0 0 8px #3264c9; }
  &.inf-redeemer { color: #6ee2f5; text-shadow: 0 0 8px #3aa3ba; }
  &.inf-hunter { color: #5ad886; text-shadow: 0 0 8px #2b8f50; }
  &.inf-warlord { color: #f06d58; text-shadow: 0 0 8px #b53a28; }
}
.poe-title-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  text-align: center;
}
.poe-title-badges {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-wrap: wrap;
  font-size: 11px;
  color: #b5b0a2;
}
.item-base-name {
  font-size: 17px;
  letter-spacing: 0.4px;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
}
.state-badge {
  padding: 0 5px;
  border: 1px solid #7d739c;
  border-radius: 3px;
  font-size: 10px;
  font-style: normal;
  &.influence { border-color: #c69b53; color: #ebd08c; background: rgba(198, 155, 83, 0.14); }
  &.synth { border-color: #67a7d6; color: #9fd5ff; background: rgba(103, 167, 214, 0.14); }
  &.enchanted { border-color: #9b82bd; color: #d1baef; background: rgba(155, 130, 189, 0.14); }
  &.foreseeing { border-color: #b47fe8; color: #dfb6ff; background: rgba(180, 127, 232, 0.18); }
  &.imprint { border-color: #5c9db2; color: #90d8ee; background: rgba(92, 157, 178, 0.15); }
}

.item-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border-bottom: 1px solid #2b2a28;
  background: rgba(255, 255, 255, 0.02);
  color: #9e9a8e;
  font-size: 12px;
  b { color: #e2dfd5; font-weight: 600; font-family: var(--font-numeric); }
}

.poe-section {
  padding: 7px 12px;
  border-bottom: 1px solid #2d2b29;
  &:last-child { border-bottom: 0; }
}

.props-section {
  display: grid;
  gap: 2px;
  text-align: center;
}
.item-property {
  display: flex;
  justify-content: center;
  align-items: baseline;
  gap: 4px;
  font-size: 13px;
  color: #dedad0;
  b { color: #8c887d; font-weight: normal; }
  .augmented { color: #8cb8ff; font-weight: 600; }
  .prop-muted { color: #b6b1a5; font-family: var(--font-numeric); }
  &.quality-overridden span { color: #8b867d; text-decoration: line-through; small { text-decoration: none; color: #a792cf; margin-left: 4px; } }
}
.elemental-segments {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
  i { font-style: normal; font-weight: 600; }
  .seg-sep { color: #7f7b72; }
}
.elem-fire { color: #e87252; }
.elem-cold { color: #67b0f0; }
.elem-lightning { color: #f0d75e; }
.elem-chaos { color: #cc6cc4; }

.dps-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed #2e2c2a;
  font-family: var(--font-numeric);
  font-size: 11px;
}
.dps-tag {
  color: #7c786e;
  font-family: var(--font-ui);
}
.dps-chip {
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.05);
  color: #bbb5a8;
  b { font-weight: 700; }
  &.phys b { color: #e5dfd2; }
  &.elem b { color: #7bc2ff; }
  &.chaos b { color: #d685cf; }
  &.total { background: rgba(197, 164, 109, 0.16); color: #e6cb90; b { color: #ffe39e; } }
}

.item-requirements {
  display: flex;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  color: #a6a196;
  b { color: #7d796f; font-weight: normal; }
  em { color: #e3dfd4; font-style: normal; &.augmented { color: #8cb8ff; font-weight: 600; } }
}

/* 2x3 Metallic Sockets */
.socket-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 10px 12px;
}
.socket-grid {
  display: grid;
  grid-template-columns: repeat(2, 30px);
  column-gap: 14px;
  row-gap: 12px;
  justify-content: center;
  &.single-col { grid-template-columns: 30px; }
}
.socket-cell {
  position: relative;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
}
.poe-socket {
  position: relative;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2.5px solid #777;
  background: radial-gradient(circle at 35% 30%, #2a2c32 0%, #101114 75%);
  box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.9), 0 0 6px rgba(0, 0, 0, 0.65);
  i { font-style: normal; font-family: var(--font-numeric); font-size: 10px; font-weight: 700; }
  &.socket-r { border-color: #d95248; box-shadow: inset 0 0 8px rgba(217, 82, 72, 0.45), 0 0 5px rgba(217, 82, 72, 0.4); i { color: #ff9c94; } }
  &.socket-g { border-color: #42b368; box-shadow: inset 0 0 8px rgba(66, 179, 104, 0.45), 0 0 5px rgba(66, 179, 104, 0.4); i { color: #8af0ab; } }
  &.socket-b { border-color: #4d80db; box-shadow: inset 0 0 8px rgba(77, 128, 219, 0.45), 0 0 5px rgba(77, 128, 219, 0.4); i { color: #9bc2ff; } }
  &.socket-w { border-color: #e4e4e8; box-shadow: inset 0 0 8px rgba(255, 255, 255, 0.45), 0 0 6px rgba(255, 255, 255, 0.4); i { color: #ffffff; } }
}
.socket-bar {
  position: absolute;
  z-index: 1;
  background: linear-gradient(90deg, #7d6741, #d6bc87, #7d6741);
  border-radius: 2px;
  box-shadow: 0 0 4px rgba(0, 0, 0, 0.85);
}
.bar-h-right {
  width: 22px;
  height: 5px;
  left: 24px;
  top: 50%;
  transform: translateY(-50%);
}
.bar-h-left {
  width: 22px;
  height: 5px;
  right: 24px;
  top: 50%;
  transform: translateY(-50%);
}
.bar-v-down {
  width: 5px;
  height: 20px;
  left: 50%;
  top: 24px;
  transform: translateX(-50%);
  background: linear-gradient(180deg, #7d6741, #d6bc87, #7d6741);
}
.socket-caption {
  color: #848076;
  font-size: 11px;
  font-family: var(--font-ui);
}

/* Enchant & Implicits */
.enchant-section {
  text-align: center;
  background: rgba(155, 130, 189, 0.08);
  .enchant-label { display: block; font-size: 10px; color: #b89ce0; margin-bottom: 2px; }
  p { margin: 0; font-size: 13px; color: #c7b8f5; }
}
.implicits-section {
  display: grid;
  gap: 5px;
  text-align: center;
}
.implicit-row {
  font-size: 13px;
  color: #8fb4eb;
  &.catalysed { color: #e2be6d; }
  &.synth-implicit { color: #96cbf7; }
}
.vaal-implicit {
  display: grid;
  gap: 2px;
  color: #e66e6e;
  b, small { font-size: 11px; color: #c95f5f; }
}
.eldritch-implicit {
  display: grid;
  gap: 1px;
  b, small { font-size: 11px; font-family: var(--font-ui); }
  &.exarch { color: #f09559; b { color: #e37936; } }
  &.eater { color: #74b4f5; b { color: #4f98e6; } }
}
.dominance-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 3px;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgba(210, 192, 135, 0.08);
  color: #d6c387;
  font-size: 11px;
  font-family: var(--font-ui);
}

/* Explicit Affixes (Always Expanded) */
.affixes-section {
  padding: 4px 0;
}
.empty-affixes {
  padding: 24px 12px;
  color: #6e6a62;
  text-align: center;
  font-size: 13px;
}

@keyframes affixFlash {
  0% { background-color: rgba(214, 178, 92, 0.32); }
  100% { background-color: transparent; }
}

.affix-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 10px;
  padding: 7px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  transition: background-color 0.2s ease;

  &:last-child { border-bottom: 0; }
  &.just-changed { animation: affixFlash 1.4s ease-out; }

  .affix-lines p {
    margin: 0 0 2px;
    font-size: 13px;
    line-height: 1.4;
    color: #99a9ff;
  }

  &.crafted {
    .affix-lines p { color: #b5deff; }
  }
  &.fractured {
    background: linear-gradient(90deg, rgba(176, 136, 56, 0.16), transparent 85%);
    .affix-lines p { color: #deb868; }
  }
  &.veiled-pending {
    background: linear-gradient(90deg, rgba(138, 86, 194, 0.2), transparent 85%);
    .affix-lines p { color: #caa0f5; font-style: italic; }
  }
  &.unmapped {
    background: linear-gradient(90deg, rgba(214, 168, 60, 0.16), transparent 85%);
    .affix-lines p { color: #f0cc6c; }
  }
  &.catalysed .affix-lines p { color: #e5c475; }
}

.affix-main {
  min-width: 0;
}
.affix-meta-line {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 2px;
  font-family: var(--font-ui);
  font-size: 11px;
  color: #8d8980;
}
.side-pill {
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 600;
  &.prefix { background: rgba(98, 148, 224, 0.2); color: #84b8ff; }
  &.suffix { background: rgba(214, 146, 86, 0.2); color: #e6ae73; }
}
.tier-text { color: #c7ab70; font-family: var(--font-numeric); }
.meta-dot { color: #5b5852; }
.source-text { color: #9c988e; }
.tag-list { color: #7e97b0; }

.affix-badges {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: flex-start;
  gap: 3px;
}
.mod-badge {
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 10px;
  font-style: normal;
  font-family: var(--font-ui);
  white-space: nowrap;
  &.fractured { border: 1px solid #b8944a; color: #e8c776; background: rgba(184, 148, 74, 0.15); }
  &.veiled { border: 1px solid #a27ed1; color: #d3b4f7; background: rgba(162, 126, 209, 0.15); }
  &.unmapped { border: 1px solid #d4a644; color: #f5d276; background: rgba(212, 166, 68, 0.18); }
  &.essence { border: 1px solid #c79a43; color: #ecc676; background: rgba(199, 154, 67, 0.14); }
  &.crafted { border: 1px solid #5e97bd; color: #a7dbff; background: rgba(94, 151, 189, 0.16); }
  &.catalysed { border: 1px solid #bfa054; color: #edd182; background: rgba(191, 160, 84, 0.14); }
}

/* Inline Editor inside affix row */
.affix-inline-editor {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
  padding-top: 5px;
  border-top: 1px dashed rgba(255, 255, 255, 0.08);
  font-family: var(--font-ui);
}
.val-input-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #9e9a8f;
}
.val-input {
  width: 72px;

  :deep(.el-input__inner) {
    font-family: var(--font-numeric);
    font-size: 11px;
    text-align: left;
  }
}
.inline-btn {
  padding: 0 4px;
  font-size: 11px;
}

.poe-footer-flags {
  display: flex;
  justify-content: center;
  gap: 14px;
  padding: 7px 12px;
  border-top: 1px solid #2d2b29;
  font-size: 13px;
  font-weight: 700;
  .flag-corrupted { color: #e84545; }
  .flag-split { color: #b69ae8; }
  .flag-mirrored { color: #8fd2f5; }
}

/* Compact event ticker */
.event-ticker {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 7px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
  font-size: 12px;
  color: var(--text-regular);
  &.is-edit { border-color: var(--el-color-primary-light-7); }
}
.ticker-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-color-success);
}
.event-ticker.is-edit .ticker-dot { background: var(--el-color-primary); }
.ticker-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 650px) {
  .split-compare-grid { grid-template-columns: 1fr; }
}
</style>
