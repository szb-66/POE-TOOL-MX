<template>
  <article
    v-if="preview"
    class="listing-preview-card"
    :class="[`rarity-${preview.rarity || 'normal'}`, { 'is-inline': inline, 'is-popover': !inline }]"
  >
    <header class="lpc-header">
      <div class="lpc-title-block" :class="{ double: titleLines.length === 2 }">
        <span
          v-for="(line, index) in titleLines"
          :key="index"
          :class="index === 0 && titleLines.length === 2 ? 'lpc-name' : 'lpc-base'"
          :style="{ '--units': titleUnits(line) }"
        >{{ line }}</span>
      </div>
    </header>
    <section v-if="preview.statsSummary?.length || preview.quality > 0 || preview.sockets" class="lpc-section">
      <div v-if="preview.quality > 0" class="lpc-chip quality">{{ uiText.quality }} +{{ preview.quality }}%</div>
      <div v-for="stat in preview.statsSummary" :key="stat.key" class="lpc-stat-item">
        <small>{{ stat.label }}: </small><b>{{ stat.value }}</b>
      </div>
      <div v-if="preview.sockets" class="lpc-chip sockets" :title="preview.sockets.text">
        {{ socketsSummaryText(preview.sockets) }}
        {{ preview.sockets.text }}
      </div>
    </section>
    <section v-if="preview.itemLevel || preview.bindingText || preview.requirements?.length" class="lpc-section">
      <div v-if="preview.itemLevel">{{ uiText.itemLevel }}: <b>{{ preview.itemLevel }}</b></div>
      <div v-if="preview.bindingText">{{ preview.bindingText }}</div>
      <div v-if="preview.requirements?.length">{{ uiText.requires }}
        <span v-for="(req, i) in preview.requirements" :key="i">{{ i ? uiText.reqSep : '' }}{{ req.name }}<template v-if="req.value">{{ ' ' }}<b>{{ req.value }}</b></template></span>
      </div>
    </section>

    <section v-for="block in modifierBlocks" :key="block.key" class="lpc-section">
      <div v-for="group in block.groups" :key="group.type" class="lpc-mod-group" :class="`mod-type-${group.type}`">
        <div
          v-for="(mod, mIdx) in group.mods"
          :key="`${group.type}-${mIdx}`"
          class="lpc-mod-row"
          :class="{ 'is-matched': isMatchedMod(mod) }"
        >
          <span
            v-if="modCaption(group.type, mod)"
            class="lpc-mod-badge"
            :class="`badge-${group.type}`"
          >
            {{ modCaption(group.type, mod) }}
          </span>
          <span
            v-if="resolveTierText(mod)"
            class="lpc-mod-tier"
            :class="[tierToneClass(mod), mod.affixType ? `affix-${mod.affixType}` : '']"
          >
            {{ resolveTierText(mod) }}
          </span>
          <span v-if="mod.affixNames?.length" class="lpc-mod-badge">{{ mod.affixNames.join(' / ') }}</span>
          <span class="lpc-mod-text">
            <template v-for="(seg, sIdx) in modSegments(mod)" :key="sIdx">
              <span
                v-if="seg.isRange"
                class="lpc-inline-range"
                :class="rollToneClass(seg.rollPercent ?? mod.rollPercent)"
                :title="rangeTitle(seg.rollPercent)"
              >{{ seg.text }}</span>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
          <div v-for="(note, idx) in mod.reminders" :key="idx" class="lpc-reminder">{{ note }}</div>
        </div>
      </div>
    </section>
    <section v-if="preview.flags?.length" class="lpc-section lpc-flags">
      <span v-for="flag in preview.flags" :key="flag.key" class="lpc-flag" :class="`tone-${flag.tone || 'neutral'}`">{{ flag.label }}</span>
    </section>
    <section v-if="preview.flavourText?.length" class="lpc-section lpc-flavour">{{ preview.flavourText.join('\n') }}</section>
    <footer v-if="preview.dust?.currentDust > 0" class="lpc-section lpc-dust-footer">
      <div class="lpc-dust-main">
        <span class="lpc-dust-label">{{ dustTitle }}</span>
        <strong class="lpc-dust-value">{{ formatNumber(preview.dust.currentDust) }}</strong>
        <span v-if="preview.dust.dustPerChaos > 0" class="lpc-dust-ratio">
          {{ formatNumber(preview.dust.dustPerChaos) }} {{ dustPerChaosSuffix }}
        </span>
      </div>
      <div v-if="preview.dust.q20Dust > preview.dust.currentDust" class="lpc-dust-q20">
        {{ uiText.q20Quality }} {{ formatNumber(preview.dust.q20Dust) }}
      </div>
    </footer>
    <div v-if="inline && pinned" class="lpc-chip pinned-chip">{{ uiText.pinned }}</div>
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

const UI_TEXTS = {
  cn: {
    quality: '品质',
    itemLevel: '物品等级',
    requires: '需求',
    reqSep: '、',
    q20Quality: '20%品质',
    pinned: '已展开',
    rangeFallback: '词条浮动区间'
  },
  tw: {
    quality: '品質',
    itemLevel: '物品等級',
    requires: '需求',
    reqSep: '、',
    q20Quality: '20%品質',
    pinned: '已展開',
    rangeFallback: '詞綴浮動區間'
  },
  en: {
    quality: 'Quality',
    itemLevel: 'Item Level',
    requires: 'Requires',
    reqSep: ', ',
    q20Quality: '20% Quality',
    pinned: 'Pinned',
    rangeFallback: 'Modifier roll range'
  }
}

const uiText = computed(() => UI_TEXTS[lang.value] || UI_TEXTS.cn)

function socketsSummaryText(sockets) {
  if (!sockets) return ''
  const count = Number(sockets.count) || 0
  const maxLinks = Number(sockets.maxLinks) || 0
  if (lang.value === 'en') {
    const socketPart = `${count} ${count === 1 ? 'Socket' : 'Sockets'}`
    return maxLinks >= 4 ? `${socketPart} ${maxLinks}L` : socketPart
  }
  const linkUnit = lang.value === 'tw' ? '連' : '连'
  return maxLinks >= 4 ? `${count}孔 ${maxLinks}${linkUnit}` : `${count}孔`
}

function rangeTitle(rollPercent) {
  if (rollPercent == null) return uiText.value.rangeFallback
  if (lang.value === 'en') return `Roll is ~${rollPercent}% within this tier`
  if (lang.value === 'tw') return `該數值在目前階位區間約 ${rollPercent}%`
  return `该数值在当前阶位区间约 ${rollPercent}%`
}
// 挂单的 typeLine 可能已经包含魔法词缀。未鉴定时优先使用裸底材。
const titleLines = computed(() => {
  const item = props.preview
  if (!item) return []
  const name = item.name?.trim() || ''
  const base = item.baseType?.trim() || ''
  const type = item.typeLine?.trim() || ''
  const hidden = item.identified === false || item.flags?.some(flag => flag.key === 'unidentified')
  if (hidden) {
    const visible = base || (name ? type.replace(name, '').trim() : type)
    return [visible || ({ cn: '未鉴定', tw: '未鑑定', en: 'Unidentified' })[lang.value]]
  }
  const same = (a, b) => a.replace(/\s/g, '').toLowerCase() === b.replace(/\s/g, '').toLowerCase()
  const detail = same(type, name) && base ? base : type || base
  if (!name || !detail || same(name, detail)) return [detail || name || '—']
  if (['rare', 'unique', 'uniquefoil'].includes(item.rarity)) return [name, detail]
  if (name.includes(detail)) return [name]
  if (detail.includes(name)) return [detail]
  return [name + ' ' + detail]
})

// 根据可用宽度缩小长标题，达到可读字号下限后允许换行。
function titleUnits(line) {
  return Array.from(line).reduce((width, char) => width + (/[a-zA-Z0-9 .,\-]/.test(char) ? .62 : 1), 0)
}

const dustTitle = computed(() => (lang.value === 'en' ? 'Thaumaturgic Dust' : (lang.value === 'tw' ? '奇術魔塵' : '奇术之尘')))
const dustPerChaosSuffix = computed(() => (lang.value === 'en' ? '/ C' : '尘/C'))

// 数据源按来源拆分词缀。相邻的外延、工艺、破裂等同属一块，沿用原顺序。
const modifierBlocks = computed(() => {
  const groups = (props.preview?.modGroups || []).filter(group => group.mods?.length)
  const baseTypes = new Set(['implicit', 'enchant'])
  return [
    { key: 'base', groups: groups.filter(group => baseTypes.has(group.type)) },
    { key: 'mods', groups: groups.filter(group => !baseTypes.has(group.type)) }
  ].filter(block => block.groups.length)
})

function modCaption(type, mod) {
  if (mod.corruptedImplicit) return { cn: '腐化基底属性', tw: '汙染固定屬性', en: 'Corrupted implicit' }[lang.value]
  if (showGroupBadge(type)) return groupBadgeLabel(type, mod)
  if (type === 'explicit' && props.preview.rarity === 'unique') {
    return { cn: '传奇属性', tw: '傳奇屬性', en: 'Unique modifier' }[lang.value]
  }
  return ''
}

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
  --edge: #928a80;
  --ink: #c8c8c8;
  --banner: url('./art/normal.png');
  --slice: 57;
  --height: 69;
  background: rgba(0, 0, 0, .83);
  border: 1px solid var(--edge);
  color: #c1b9ad;
  font-size: var(--overlay-font-size-md);
  text-align: center;
  text-shadow: 1px 1px 2px #000;
  overflow-wrap: anywhere;
  padding-bottom: 7px;
}
.is-inline { width: min(100%, 480px); margin-inline: auto; }
.rarity-unique, .rarity-uniquefoil {
  --edge: #b45c28;
  --ink: #df7c2e;
  --banner: url('./art/unique.png');
  --slice: 58;
  --height: 67;
}
.rarity-rare {
  --edge: #ac7b24;
  --ink: #ffff77;
  --banner: url('./art/rare.png');
  --slice: 58;
}
.rarity-magic {
  --edge: #5c5cbb;
  --ink: #8888ff;
  --banner: url('./art/magic.png');
  --slice: 33;
}
.rarity-rare .double {
  --banner: url('./art/rare-double.png');
  --slice: 60;
}
:is(.rarity-unique, .rarity-uniquefoil) .double {
  --banner: url('./art/unique-double.png');
  --slice: 69;
}
.lpc-title-block.double { --height: 111; }

/* 原图以两倍分辨率切片，左右端饰等比缩放，中间纹理横向铺满。 */
.lpc-title-block {
  --scale: calc(.5px * var(--overlay-font-scale));
  --cap: calc(var(--slice) * var(--scale));
  box-sizing: border-box;
  container-type: inline-size;
  min-height: calc(var(--height) * var(--scale));
  padding: calc(4 * var(--scale)) calc(var(--cap) + 3px);
  border-image: var(--banner) 0 var(--slice) fill / 0 var(--cap) stretch;
  display: flex;
  flex-direction: column;
  justify-content: center;
  color: var(--ink);
}
.lpc-name, .lpc-base {
  font-size: clamp(calc(26 * var(--scale)), calc(98cqi / var(--units)), calc(42 * var(--scale)));
  font-weight: 400;
  line-height: 1.12;
  white-space: normal;
  overflow-wrap: anywhere;
}
.lpc-section { margin: 4px 6px; line-height: 1.35; }
.lpc-section b { color: #fff; font-weight: normal; }
.lpc-stat-item small { font-size: inherit; }
.lpc-flag { margin-inline: 4px; }
.lpc-flavour { color: var(--ink); font-style: italic; white-space: pre-line; }
.lpc-reminder { color: #aaa; font-style: italic; white-space: pre-line; }
.lpc-chip.quality, .lpc-flag.tone-info { color: #8fd4ff; }
.lpc-flag.tone-warn { color: #f4c675; }
.lpc-chip.pinned-chip {
  margin: 8px 6px 0;
  padding-top: 6px;
  border-top: 1px solid color-mix(in srgb, var(--edge) 48%, transparent);
  color: #f4c675;
  font-size: var(--overlay-font-size-xs);
}
.lpc-flag.tone-danger { color: #ff3838; }
.lpc-section + .lpc-section::before {
  content: '';
  display: block;
  height: 2px;
  margin: 5px auto;
  width: 65%;
  background: linear-gradient(90deg, transparent, var(--edge), transparent);
}
.lpc-mod-row { margin: 3px 6px; }
.lpc-mod-badge, .lpc-mod-tier {
  font-size: var(--overlay-font-size);
  font-style: italic;
  color: #aaa;
  padding-inline: 2px;
}
.lpc-mod-tier.tier-t1 { color: #f7cf72; }
.lpc-mod-tier.tier-t23 { color: #92cbb1; }
.lpc-mod-text {
  display: block;
  white-space: pre-line;
  color: #8c90ff;
  font-size: calc(17px * var(--overlay-font-scale));
  line-height: 1.25;
}
.mod-type-fractured .lpc-mod-text { color: #c8b47e; }
.mod-type-crafted .lpc-mod-text { color: #b4c8ff; }
.mod-type-enchant .lpc-mod-text { color: #8fd8e8; }
.mod-type-utility .lpc-mod-text { color: #9ad9d4; }
.mod-type-veiled .lpc-mod-text { color: #cba6f7; }
.mod-type-mutated .lpc-mod-text { color: #d5a6ff; }
.mod-type-scourge .lpc-mod-text { color: #e891ad; }
.mod-type-crucible .lpc-mod-text { color: #f0a36f; }
.lpc-mod-badge.badge-fractured { color: #c8b47e; }
.lpc-mod-badge.badge-crafted { color: #b4c8ff; }
.lpc-mod-badge.badge-enchant { color: #8fd8e8; }
.lpc-mod-badge.badge-veiled { color: #cba6f7; }
.lpc-mod-badge.badge-scourge { color: #e891ad; }
.lpc-mod-badge.badge-crucible { color: #f0a36f; }
.is-matched .lpc-mod-text::before {
  content: '◆ ';
  color: #e2bb6a;
  font-size: .6em;
  vertical-align: middle;
}
.lpc-inline-range { font-size: .94em; }
.lpc-inline-range.roll-high { color: #86e0ae; }
.lpc-inline-range.roll-low { color: #bca698; }

.lpc-dust-footer {
  text-align: center;
}

.lpc-dust-main {
  display: inline-flex;
  flex-wrap: wrap;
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
