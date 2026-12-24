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
          <span
            v-if="showGroupBadge(group.type)"
            class="lpc-mod-badge"
            :class="`badge-${group.type}`"
          >
            {{ groupBadgeLabel(group.type, mod) }}
          </span>
          <span
            v-if="resolveTierText(mod)"
            class="lpc-mod-tier"
            :class="[tierToneClass(mod), mod.affixType ? `affix-${mod.affixType}` : '']"
          >
            {{ resolveTierText(mod) }}
          </span>
          <span class="lpc-mod-text">
            <template v-for="(seg, sIdx) in modSegments(mod)" :key="sIdx">
              <span
                v-if="seg.isRange"
                class="lpc-inline-range"
                :class="rollToneClass(seg.rollPercent ?? mod.rollPercent)"
                :title="seg.rollPercent != null ? `该数值在当前阶位区间约 ${seg.rollPercent}%` : '词条浮动区间'"
              >{{ seg.text }}</span>
              <template v-else>{{ seg.text }}</template>
            </template>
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
  utility: { cn: '功能', tw: '功能', en: 'Util' },
  fractured: { cn: '破裂', tw: '破裂', en: 'Frac' },
  veiled: { cn: '隐匿', tw: '隱匿', en: 'Veil' },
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

function groupBadgeLabel(type, mod) {
  if (type === 'crafted' && mod?.craftedBadgeLabel) {
    return mod.craftedBadgeLabel
  }
  return GROUP_BADGES[type]?.[lang.value] || GROUP_BADGES[type]?.cn || type
}

function resolveTierText(mod) {
  if (!mod) return ''
  if (mod.tierLabel) return mod.tierLabel
  const raw = String(mod.tier || '').trim().toUpperCase()
  if (!raw) return ''
  const match = raw.match(/^([PS])(\d+)$/)
  if (!match) return raw
  if (lang.value === 'en') return raw
  const affixWord = match[1] === 'P'
    ? (lang.value === 'tw' ? '前綴' : '前缀')
    : (lang.value === 'tw' ? '後綴' : '后缀')
  return `${affixWord} T${Number(match[2])}`
}

function resolveTierRank(mod) {
  if (Number.isInteger(mod?.tierRank) && mod.tierRank >= 0) return mod.tierRank
  const raw = String(mod?.tier || '').trim().toUpperCase()
  const matches = [...raw.matchAll(/[PS](\d+)/g)].map((m) => Number(m[1]))
  if (matches.length) return Math.min(...matches)
  return null
}

function tierToneClass(mod) {
  const rank = resolveTierRank(mod)
  if (rank == null) return 'tier-low'
  if (rank <= 1) return 'tier-t1'
  if (rank <= 3) return 'tier-t23'
  return 'tier-low'
}

function modSegments(mod) {
  if (Array.isArray(mod?.segments) && mod.segments.length) {
    return mod.segments
  }
  const fallback = String(mod?.inlineText || mod?.text || '')
  return fallback ? [{ text: fallback }] : []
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
  if (rollPercent >= 85) return 'roll-high'
  if (rollPercent <= 20) return 'roll-low'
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
  font-size: var(--overlay-font-size-xs);
  line-height: 1.42;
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
  font-size: var(--overlay-font-size);
  font-weight: 700;
  line-height: 1.25;
}

.rarity-unique .lpc-name { color: #f2a65a; }
.rarity-rare .lpc-name { color: #f2dc84; }
.rarity-magic .lpc-name { color: #8cb4ff; }
.rarity-normal .lpc-name { color: var(--text-primary); }

.lpc-base {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
}

.lpc-base.as-primary {
  color: var(--text-primary);
  font-size: var(--overlay-font-size);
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
  font-size: var(--overlay-font-size-2xs);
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
  font-size: var(--overlay-font-size-2xs);
}

.lpc-stat-item b {
  color: var(--text-primary);
  font-size: var(--overlay-font-size-xs);
}

.lpc-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.lpc-flag {
  padding: 1px 5px;
  border-radius: 3px;
  font-size: var(--overlay-font-size-2xs);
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
.mod-type-utility .lpc-mod-row { color: #9ad9d4; }
.mod-type-enchant .lpc-mod-row { color: #7be0d9; }
.mod-type-fractured .lpc-mod-row { color: #f5b96b; }
.mod-type-veiled .lpc-mod-row { color: #cba6f7; }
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
  font-size: calc(9.5px * var(--overlay-font-scale));
  font-weight: 700;
  border: 1px solid currentColor;
  line-height: 1.45;
  white-space: nowrap;
}

.lpc-mod-tier {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: 3px;
  border: 1px solid var(--border-base);
  font-family: var(--font-numeric);
  font-size: calc(9.5px * var(--overlay-font-scale));
  font-weight: 700;
  line-height: 1.45;
  white-space: nowrap;
  letter-spacing: 0.01em;
}

/* T1 / T0：暖金琥珀高辨识度微标 */
.lpc-mod-tier.tier-t1 {
  color: #f7cf72;
  background: rgba(214, 148, 36, 0.2);
  border-color: rgba(235, 178, 66, 0.62);
}

/* T2 ~ T3：次级高亮翡翠绿，与查价顶部词缀列表 T 级徽标统一 */
.lpc-mod-tier.tier-t23 {
  color: var(--success-color);
  background: color-mix(in srgb, var(--success-color) 14%, var(--surface-1));
  border-color: color-mix(in srgb, var(--success-color) 58%, var(--border-base));
}

/* T4+：克制中性次级色 */
.lpc-mod-tier.tier-low {
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--surface-2) 76%, transparent);
  border-color: color-mix(in srgb, var(--border-base) 92%, transparent);
}

.lpc-mod-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre-line;
  word-break: break-word;
}

.lpc-inline-range {
  display: inline;
  margin: 0 0.5px;
  font-family: var(--font-numeric);
  font-size: 0.91em;
  font-weight: 400;
  color: rgba(168, 186, 210, 0.72);
  letter-spacing: -0.01em;
}

.lpc-mod-row.is-matched .lpc-inline-range {
  color: rgba(196, 214, 238, 0.74);
  font-weight: 400;
}

.lpc-inline-range.roll-high {
  color: rgba(134, 224, 174, 0.84);
}

.lpc-inline-range.roll-low {
  color: rgba(188, 166, 152, 0.72);
}

.lpc-empty-mods {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-xs);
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
  font-size: var(--overlay-font-size-2xs);
  font-weight: 700;
}

.lpc-dust-value {
  color: #e6d6ff;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size);
}

.lpc-dust-ratio {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--success-color) 16%, var(--surface-1));
  border: 1px solid color-mix(in srgb, var(--success-color) 52%, var(--border-base));
  color: #8be8b3;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-2xs);
  font-weight: 700;
}

.lpc-dust-q20 {
  color: var(--text-secondary);
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-2xs);
}
</style>
