<template>
  <article
    v-if="preview"
    class="listing-preview-card"
    :class="[`rarity-${preview.rarity || 'normal'}`, { 'is-inline': inline, 'is-popover': !inline }]"
  >
    <header class="lpc-header">
      <div class="lpc-title-block">
        <strong v-if="preview.name" class="lpc-name">{{ preview.name }}</strong>
        <span class="lpc-base" :class="{ 'as-primary': !preview.name }">{{ preview.typeLine || preview.baseType }}</span>
      </div>
      <div class="lpc-meta-chips">
        <span v-if="preview.itemLevel" class="lpc-chip">物等 {{ preview.itemLevel }}</span>
        <span v-if="preview.quality > 0" class="lpc-chip quality">品质 +{{ preview.quality }}%</span>
        <span v-if="preview.sockets" class="lpc-chip sockets" :title="preview.sockets.text">
          {{ preview.sockets.count }}孔<template v-if="preview.sockets.maxLinks >= 4"> {{ preview.sockets.maxLinks }}连</template>
        </span>
        <span v-if="inline && pinned" class="lpc-chip pinned-chip">已展开</span>
      </div>
    </header>

    <div v-if="preview.flags?.length || preview.statsSummary?.length" class="lpc-subbar">
      <div v-if="preview.statsSummary?.length" class="lpc-stats">
        <span v-for="stat in preview.statsSummary" :key="stat.key" class="lpc-stat-item">
          <small>{{ stat.label }}</small>
          <b>{{ stat.value }}</b>
        </span>
      </div>
      <div v-if="preview.flags?.length" class="lpc-flags">
        <span
          v-for="flag in preview.flags"
          :key="flag.key"
          class="lpc-flag"
          :class="`tone-${flag.tone || 'neutral'}`"
        >{{ flag.label }}</span>
      </div>
    </div>

    <div v-if="preview.modGroups?.length" class="lpc-mods">
      <section
        v-for="(group, gIdx) in preview.modGroups"
        :key="`${group.type}-${gIdx}`"
        class="lpc-mod-group"
        :class="`mod-type-${group.type}`"
      >
        <div
          v-for="(mod, mIdx) in group.mods"
          :key="`${group.type}-${mIdx}`"
          class="lpc-mod-row"
          :class="{ 'is-matched': isMatchedMod(mod) }"
        >
          <span v-if="showGroupBadge(group.type)" class="lpc-mod-badge" :class="`badge-${group.type}`">
            {{ groupBadgeLabel(group.type) }}
          </span>
          <span v-if="mod.tier" class="lpc-mod-tier">{{ mod.tier }}</span>
          <span class="lpc-mod-text">{{ mod.text }}</span>
          <span
            v-if="mod.ranges?.length"
            class="lpc-mod-range"
            :class="rollToneClass(mod.rollPercent)"
            :title="mod.rollPercent != null ? `词条数值强度约 ${mod.rollPercent}%` : '词条浮动区间'"
          >
            [{{ mod.ranges.join(' / ') }}]
          </span>
        </div>
      </section>
    </div>
    <div v-else class="lpc-empty-mods">暂无可展示词条</div>

    <footer v-if="preview.dust?.currentDust > 0" class="lpc-dust-footer">
      <div class="lpc-dust-main">
        <span class="lpc-dust-label">{{ dustTitle }}</span>
        <strong class="lpc-dust-value">{{ formatNumber(preview.dust.currentDust) }}</strong>
        <span v-if="preview.dust.dustPerChaos > 0" class="lpc-dust-ratio">
          {{ formatNumber(preview.dust.dustPerChaos) }} {{ dustPerChaosSuffix }}
        </span>
      </div>
      <div v-if="preview.dust.q20Dust > preview.dust.currentDust" class="lpc-dust-q20">
        20%品质 {{ formatNumber(preview.dust.q20Dust) }}
      </div>
    </footer>
  </article>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  preview: { type: Object, default: null },
  language: { type: String, default: 'cn' },
  matchedStatIds: { type: Object, default: null },
  matchedModTexts: { type: Object, default: null },
  inline: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false }
})

const GROUP_BADGES = {
  enchant: { cn: '附魔', tw: '附魔', en: 'Ench' },
  implicit: { cn: '基底', tw: '固定', en: 'Imp' },
  fractured: { cn: '破裂', tw: '破裂', en: 'Frac' },
  crafted: { cn: '工艺', tw: '工藝', en: 'Craft' },
  mutated: { cn: '变异', tw: '變異', en: 'Mut' },
  scourge: { cn: '天灾', tw: '災魘', en: 'Scrg' },
  crucible: { cn: '熔炉', tw: '熔爐', en: 'Cruc' }
}

const lang = computed(() => (props.language === 'en' || props.language === 'tw' ? props.language : 'cn'))
const dustTitle = computed(() => (lang.value === 'en' ? 'Thaumaturgic Dust' : (lang.value === 'tw' ? '奇術魔塵' : '奇术之尘')))
const dustPerChaosSuffix = computed(() => (lang.value === 'en' ? '/ C' : '尘/C'))

function showGroupBadge(type) {
  return type !== 'explicit' && Boolean(GROUP_BADGES[type])
}

function groupBadgeLabel(type) {
  return GROUP_BADGES[type]?.[lang.value] || GROUP_BADGES[type]?.cn || type
}

function normalizeForMatch(text) {
  return String(text || '')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, '')
    .toLowerCase()
}

function isMatchedMod(mod) {
  if (!mod) return false
  if (mod.statId && props.matchedStatIds?.size && props.matchedStatIds.has(mod.statId)) {
    return true
  }
  if (props.matchedModTexts?.size) {
    const norm = normalizeForMatch(mod.text)
    if (norm && props.matchedModTexts.has(norm)) return true
    if (mod.rawText) {
      const rawNorm = normalizeForMatch(mod.rawText)
      if (rawNorm && props.matchedModTexts.has(rawNorm)) return true
    }
  }
  return false
}

function rollToneClass(rollPercent) {
  if (rollPercent == null) return ''
  if (rollPercent >= 80) return 'roll-high'
  if (rollPercent <= 25) return 'roll-low'
  return 'roll-mid'
}

function formatNumber(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '0'
  return Math.round(num).toLocaleString('en-US')
}
</script>

<style scoped>
.listing-preview-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  color: var(--text-primary);
  background: color-mix(in srgb, var(--surface-1) 97%, #070a0f);
  border: 1px solid var(--border-base);
  border-top-width: 2px;
  border-radius: var(--overlay-radius-md);
  font-size: 11px;
  line-height: 1.38;
}

.listing-preview-card.is-popover {
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.62);
}

.listing-preview-card.is-inline {
  border-radius: 0 0 var(--overlay-radius-sm) var(--overlay-radius-sm);
  border-top-width: 2px;
  background: color-mix(in srgb, var(--surface-2) 86%, var(--app-bg));
}

.rarity-unique { border-top-color: #d98234; }
.rarity-rare { border-top-color: #d8c06e; }
.rarity-magic { border-top-color: #7ca4ff; }
.rarity-normal { border-top-color: #9ba5b5; }

.lpc-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 5px;
  border-bottom: 1px solid color-mix(in srgb, var(--border-base) 78%, transparent);
}

.lpc-title-block {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.lpc-name {
  font-size: 12px;
  font-weight: 700;
  line-height: 1.25;
}

.rarity-unique .lpc-name { color: #f2a65a; }
.rarity-rare .lpc-name { color: #f2dc84; }
.rarity-magic .lpc-name { color: #8cb4ff; }
.rarity-normal .lpc-name { color: var(--text-primary); }

.lpc-base {
  color: var(--text-secondary);
  font-size: 10px;
}

.lpc-base.as-primary {
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 700;
}

.lpc-meta-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  flex: 0 0 auto;
}

.lpc-chip {
  padding: 1px 5px;
  border: 1px solid var(--border-base);
  border-radius: 3px;
  background: var(--surface-2);
  color: var(--text-regular);
  font-family: var(--font-numeric);
  font-size: 10px;
  white-space: nowrap;
}

.lpc-chip.quality {
  color: #8cc8ff;
  border-color: color-mix(in srgb, #62a8eb 52%, var(--border-base));
}

.lpc-chip.sockets {
  color: #e6c677;
  border-color: color-mix(in srgb, #c29b41 55%, var(--border-base));
}

.lpc-chip.pinned-chip {
  color: var(--brand-color);
  border-color: color-mix(in srgb, var(--brand-color) 55%, var(--border-base));
  background: color-mix(in srgb, var(--brand-color) 14%, var(--surface-1));
}

.lpc-subbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 5px 8px;
  padding-bottom: 5px;
  border-bottom: 1px solid color-mix(in srgb, var(--border-base) 65%, transparent);
}

.lpc-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.lpc-stat-item {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-family: var(--font-numeric);
}

.lpc-stat-item small {
  color: var(--text-secondary);
  font-size: 10px;
}

.lpc-stat-item b {
  color: var(--text-primary);
  font-size: 11px;
}

.lpc-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.lpc-flag {
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 600;
  border: 1px solid var(--border-base);
}

.lpc-flag.tone-danger {
  color: #ff8c8c;
  background: rgba(168, 42, 42, 0.22);
  border-color: rgba(214, 78, 78, 0.55);
}

.lpc-flag.tone-warn {
  color: #f4c675;
  background: rgba(164, 114, 34, 0.2);
  border-color: rgba(210, 154, 62, 0.5);
}

.lpc-flag.tone-info {
  color: #8fd4ff;
  background: rgba(45, 115, 168, 0.22);
  border-color: rgba(94, 174, 232, 0.45);
}

.lpc-mods {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lpc-mod-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lpc-mod-group + .lpc-mod-group {
  padding-top: 5px;
  border-top: 1px dashed color-mix(in srgb, var(--border-base) 75%, transparent);
}

.lpc-mod-row {
  display: flex;
  align-items: baseline;
  gap: 5px;
  padding: 2px 5px;
  border-left: 2px solid transparent;
  border-radius: 3px;
  color: #9dc6f7;
}

.mod-type-implicit .lpc-mod-row { color: #e8cf86; }
.mod-type-enchant .lpc-mod-row { color: #7be0d9; }
.mod-type-fractured .lpc-mod-row { color: #f5b96b; }
.mod-type-crafted .lpc-mod-row { color: #a7d982; }
.mod-type-mutated .lpc-mod-row { color: #d5a6ff; }
.mod-type-scourge .lpc-mod-row { color: #e891ad; }

.lpc-mod-row.is-matched {
  background: color-mix(in srgb, var(--brand-color) 16%, transparent);
  border-left-color: var(--brand-color);
  color: #eef5ff;
  font-weight: 600;
}

.lpc-mod-badge {
  flex: 0 0 auto;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: 700;
  border: 1px solid currentColor;
  line-height: 15px;
}

.lpc-mod-tier {
  flex: 0 0 auto;
  padding: 0 4px;
  border: 1px solid color-mix(in srgb, var(--success-color) 55%, var(--border-base));
  border-radius: 3px;
  background: color-mix(in srgb, var(--success-color) 14%, var(--surface-1));
  color: var(--success-color);
  font-family: var(--font-numeric);
  font-size: 9px;
  font-weight: 700;
  line-height: 15px;
}

.lpc-mod-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre-line;
  word-break: break-word;
}

.lpc-mod-range {
  flex: 0 0 auto;
  margin-left: auto;
  padding: 0 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--surface-2) 85%, transparent);
  border: 1px solid color-mix(in srgb, var(--border-base) 80%, transparent);
  color: var(--text-secondary);
  font-family: var(--font-numeric);
  font-size: 10px;
  white-space: nowrap;
}

.lpc-mod-range.roll-high {
  color: #7ee3a8;
  border-color: rgba(88, 198, 134, 0.5);
  background: rgba(45, 132, 82, 0.2);
}

.lpc-mod-range.roll-low {
  color: #e6a37a;
  border-color: rgba(212, 128, 76, 0.42);
}

.lpc-empty-mods {
  color: var(--text-secondary);
  font-size: 11px;
  text-align: center;
  padding: 4px 0;
}

.lpc-dust-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 10px;
  padding-top: 6px;
  border-top: 1px solid color-mix(in srgb, var(--border-base) 82%, transparent);
}

.lpc-dust-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lpc-dust-label {
  color: #c8b2ff;
  font-size: 10px;
  font-weight: 700;
}

.lpc-dust-value {
  color: #e6d6ff;
  font-family: var(--font-numeric);
  font-size: 12px;
}

.lpc-dust-ratio {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--success-color) 16%, var(--surface-1));
  border: 1px solid color-mix(in srgb, var(--success-color) 52%, var(--border-base));
  color: #8be8b3;
  font-family: var(--font-numeric);
  font-size: 10px;
  font-weight: 700;
}

.lpc-dust-q20 {
  color: var(--text-secondary);
  font-family: var(--font-numeric);
  font-size: 10px;
}
</style>
