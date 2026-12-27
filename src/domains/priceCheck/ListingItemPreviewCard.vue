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
    <section v-if="preview.statsSummary?.length || preview.quality > 0 || preview.sockets" class="lpc-section lpc-props-section">
      <div v-if="preview.quality > 0" class="lpc-prop-row lpc-chip quality">
        <small>{{ uiText.quality }}: </small><b :class="{ 'is-augmented': preview.qualityAugmented !== false }">+{{ preview.quality }}%</b>
      </div>
      <div v-for="stat in preview.statsSummary" :key="stat.key" class="lpc-prop-row lpc-stat-item">
        <small>{{ stat.label }}: </small><b :class="{ 'is-augmented': stat.augmented }">{{ stat.value }}</b>
      </div>
      <div v-if="preview.sockets" class="lpc-prop-row lpc-chip sockets" :title="preview.sockets.text">
        <span class="lpc-prop-label">{{ socketsSummaryText(preview.sockets) }}</span>
        {{ ' ' }}<b class="lpc-prop-value">{{ preview.sockets.text }}</b>
      </div>
    </section>
    <section v-if="preview.itemLevel || preview.bindingText || preview.requirements?.length" class="lpc-section lpc-meta-section">
      <div v-if="preview.itemLevel" class="lpc-prop-row">
        <span class="lpc-prop-label">{{ uiText.itemLevel }}: </span><b class="lpc-prop-value">{{ preview.itemLevel }}</b>
      </div>
      <div v-if="preview.bindingText" class="lpc-prop-row lpc-binding-row">
        <template v-if="bindingParts">
          <span class="lpc-prop-label">{{ bindingParts.label }}: </span><b class="lpc-prop-value">{{ bindingParts.value }}</b>
        </template>
        <span v-else class="lpc-prop-label">{{ preview.bindingText }}</span>
      </div>
      <div v-if="preview.requirements?.length" class="lpc-prop-row lpc-req-row">
        <span class="lpc-prop-label">{{ uiText.requires }}</span>
        <span v-for="(req, i) in preview.requirements" :key="i" class="lpc-req-item">
          <span v-if="i" class="lpc-prop-label">{{ uiText.reqSep }}</span>
          <template v-else>{{ ' ' }}</template>
          <template v-if="isValueFirstRequirement(req)">
            <b class="lpc-prop-value">{{ req.value }}</b>{{ ' ' }}<span class="lpc-prop-label">{{ req.name }}</span>
          </template>
          <template v-else>
            <span class="lpc-prop-label">{{ req.name }}</span><template v-if="req.value">{{ ' ' }}<b class="lpc-prop-value">{{ req.value }}</b></template>
          </template>
        </span>
      </div>
    </section>

    <section v-for="block in modifierBlocks" :key="block.key" class="lpc-section lpc-mods-section">
      <div
        v-for="(group, gIdx) in block.groups"
        :key="`${group.type}-${gIdx}`"
        class="lpc-mod-group"
        :class="`mod-type-${group.type}`"
      >
        <div
          v-for="(entry, eIdx) in group.entries"
          :key="`${group.type}-${gIdx}-${eIdx}`"
          class="lpc-mod-row"
          :class="[entry.modType ? `mod-type-${entry.modType}` : '', { 'is-matched': entry.mods.some(isMatchedMod) }]"
        >
          <div
            v-if="entry.metaHeader"
            class="lpc-mod-meta"
            :class="[tierToneClass(entry.head), entry.head.affixType ? `affix-${entry.head.affixType}` : '']"
          >
            {{ entry.metaHeader }}
          </div>
          <div
            v-for="(mod, mIdx) in entry.mods"
            :key="`${group.type}-${gIdx}-${eIdx}-${mIdx}`"
            class="lpc-mod-line"
            :class="{ 'is-matched': isMatchedMod(mod) }"
          >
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
      </div>
    </section>
    <section v-if="preview.flags?.length" class="lpc-section lpc-flags">
      <span v-for="flag in preview.flags" :key="flag.key" class="lpc-flag" :class="`tone-${flag.tone || 'neutral'}`">{{ flag.label }}</span>
    </section>
    <section v-if="preview.flavourText?.length" class="lpc-section lpc-flavour">{{ preview.flavourText.join('\n') }}</section>
    <footer
      v-if="preview.dust?.currentDust > 0"
      class="lpc-section lpc-dust-footer"
      :title="dustTooltip"
      :aria-label="dustTooltip"
    >
      <div class="lpc-dust-main">
        <img
          class="lpc-dust-icon"
          :src="thaumaturgicDustIcon"
          :alt="dustTitle"
          :title="dustTooltip"
          decoding="async"
        >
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
import thaumaturgicDustIcon from './art/thaumaturgic-dust.png'

const props = defineProps({
  preview: { type: Object, default: null },
  language: { type: String, default: 'cn' },
  matchedStatIds: { type: Object, default: null },
  matchedModTexts: { type: Object, default: null },
  inline: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false }
})

const GROUP_FALLBACK_HEADERS = {
  enchant: { cn: '附魔基底属性', tw: '附魔固定屬性', en: 'Enchantment Modifier' },
  implicit: { cn: '基底属性', tw: '固定屬性', en: 'Implicit Modifier' },
  utility: { cn: '功能', tw: '功能', en: 'Utility' },
  fractured: { cn: '破碎的属性', tw: '已破裂屬性', en: 'Fractured Modifier' },
  veiled: { cn: '隐匿', tw: '隱匿', en: 'Veiled' },
  crafted: { cn: '大师级 工艺属性', tw: '已大師工藝屬性', en: 'Master Crafted Modifier' },
  mutated: { cn: '变异', tw: '變異', en: 'Mutated' },
  scourge: { cn: '天灾词缀', tw: '災魘詞綴', en: 'Scourge Modifier' },
  crucible: { cn: '熔炉天赋', tw: '熔火天賦', en: 'Crucible Modifier' }
}

const VALUE_FIRST_ATTR_NAMES = new Set(['力量', '敏捷', '智慧'])

const lang = computed(() => (props.language === 'en' || props.language === 'tw' ? props.language : 'cn'))

const UI_TEXTS = {
  cn: {
    quality: '品质',
    itemLevel: '物品等级',
    requires: '需求',
    reqSep: ', ',
    q20Quality: '20%品质',
    pinned: '已展开',
    rangeFallback: '词条浮动区间'
  },
  tw: {
    quality: '品質',
    itemLevel: '物品等級',
    requires: '需求',
    reqSep: ', ',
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

const bindingParts = computed(() => {
  const raw = String(props.preview?.bindingText || '').trim()
  if (!raw) return null
  const match = raw.match(/^([^:：]+)\s*[:：]\s*(.+)$/)
  if (!match) return null
  return { label: match[1].trim(), value: match[2].trim() }
})

function isValueFirstRequirement(req) {
  if (!req || lang.value === 'en') return false
  return VALUE_FIRST_ATTR_NAMES.has(String(req.name || '').trim())
    && /^\d+$/.test(String(req.value || '').trim())
}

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
const dustPerChaosSuffix = computed(() => (lang.value === 'en' ? '/ C' : (lang.value === 'tw' ? '塵/C' : '尘/C')))
const dustTooltip = computed(() => {
  const dust = props.preview?.dust
  if (!dust || !(dust.currentDust > 0)) return dustTitle.value
  const currentVal = formatNumber(dust.currentDust)
  const q20Val = dust.q20Dust > dust.currentDust ? formatNumber(dust.q20Dust) : ''
  const ratioVal = dust.dustPerChaos > 0 ? `${formatNumber(dust.dustPerChaos)} ${dustPerChaosSuffix.value}` : ''
  if (lang.value === 'en') {
    const q20Part = q20Val ? ` (${uiText.value.q20Quality} ${q20Val})` : ''
    const ratioPart = ratioVal ? ` · ${ratioVal}` : ''
    return `${dustTitle.value}: ${currentVal}${q20Part}${ratioPart}`
  }
  const q20Part = q20Val ? `（${uiText.value.q20Quality} ${q20Val}）` : ''
  const ratioPart = ratioVal ? ` · ${ratioVal}` : ''
  return `${dustTitle.value}：${currentVal}${q20Part}${ratioPart}`
})

function isSameCompoundAffix(groupType, prevMod, mod) {
  if (!prevMod || !mod) return false
  if (prevMod.compoundKey && mod.compoundKey) {
    return prevMod.compoundKey === mod.compoundKey
  }
  if (mod.compoundContinuation === true) return true
  const prevType = prevMod.modType || groupType
  const curType = mod.modType || groupType
  if (prevType !== curType) return false
  const prevNames = Array.isArray(prevMod.affixNames) ? prevMod.affixNames.filter(Boolean) : []
  const curNames = Array.isArray(mod.affixNames) ? mod.affixNames.filter(Boolean) : []
  const prevTier = String(prevMod.tier || '').trim().toUpperCase()
  const curTier = String(mod.tier || '').trim().toUpperCase()
  if (!prevNames.length || !curNames.length || !prevTier || !curTier) return false
  const prevSide = inferFallbackAffixSide(prevMod) || ''
  const curSide = inferFallbackAffixSide(mod) || ''
  return prevSide === curSide
    && prevTier === curTier
    && prevNames.join('\u0000') === curNames.join('\u0000')
}

function buildVisualModEntries(group) {
  const mods = Array.isArray(group?.mods) ? group.mods : []
  const entries = []
  for (const mod of mods) {
    const last = entries[entries.length - 1]
    if (last && isSameCompoundAffix(group.type, last.mods[last.mods.length - 1], mod)) {
      last.mods.push(mod)
      continue
    }
    entries.push({
      modType: mod.modType || group.type,
      head: mod,
      metaHeader: resolveModMetaHeader(group.type, mod),
      mods: [mod]
    })
  }
  return entries
}

// 数据源按来源拆分词缀。相邻的外延、工艺、破裂等同属一块，沿用已排好序的顺序。
const modifierBlocks = computed(() => {
  const groups = (props.preview?.modGroups || [])
    .filter(group => group.mods?.length)
    .map(group => ({
      ...group,
      entries: buildVisualModEntries(group)
    }))
  const baseTypes = new Set(['implicit', 'enchant'])
  return [
    { key: 'base', groups: groups.filter(group => baseTypes.has(group.type)) },
    { key: 'mods', groups: groups.filter(group => !baseTypes.has(group.type)) }
  ].filter(block => block.groups.length)
})

function extractFallbackTierNumbers(mod) {
  if (!mod) return ''
  if (mod.affixType === 'mixed' && mod.tier) return String(mod.tier)
  if (Array.isArray(mod.tierRanks) && mod.tierRanks.length) return mod.tierRanks.join('+')
  if (Number.isInteger(mod.tierRank) && mod.tierRank >= 0) return String(mod.tierRank)
  const raw = String(mod.tier || '').trim().toUpperCase()
  if (!raw) return ''
  const nums = [...raw.matchAll(/[PS](\d+)/g)].map((m) => Number(m[1]))
  if (nums.length) return nums.join('+')
  return ''
}

function inferFallbackAffixSide(mod) {
  if (!mod) return null
  if (mod.affixType) return mod.affixType
  if (mod.craftedAffix) return mod.craftedAffix
  const raw = String(mod.tier || '').trim().toUpperCase()
  if (/^P\d+/.test(raw)) return 'prefix'
  if (/^S\d+/.test(raw)) return 'suffix'
  return null
}

function resolveModMetaHeader(groupType, mod) {
  if (!mod) return ''
  const targetLang = lang.value
  if (mod.metaHeader && (!mod.metaHeaderLang || mod.metaHeaderLang === targetLang)) {
    return mod.metaHeader
  }

  const effectiveType = mod.modType || groupType
  const tags = Array.isArray(mod.tags) && mod.tags.length ? mod.tags : []
  const tagSuffix = tags.length ? ` — ${tags.join(', ')}` : ''
  const names = Array.isArray(mod.affixNames) && mod.affixNames.length ? mod.affixNames : []
  const quoteNames = names.length ? ` "${names.join(' / ')}"` : ''

  const tierWord = targetLang === 'en' ? 'Tier' : (targetLang === 'tw' ? '階級' : '等阶')
  const prefixTitle = targetLang === 'en' ? 'Prefix Modifier' : (targetLang === 'tw' ? '前綴屬性' : '前缀属性')
  const suffixTitle = targetLang === 'en' ? 'Suffix Modifier' : (targetLang === 'tw' ? '後綴屬性' : '后缀属性')
  const mixedTitle = targetLang === 'en' ? 'Prefix / Suffix Modifier' : (targetLang === 'tw' ? '前綴屬性 / 後綴屬性' : '前缀属性 / 后缀属性')

  if (mod.corruptedImplicit) {
    const base = targetLang === 'en' ? 'Corrupted implicit' : (targetLang === 'tw' ? '汙染固定屬性' : '腐化基底属性')
    return `${base}${tagSuffix}`
  }

  const side = inferFallbackAffixSide(mod)
  const tierNums = extractFallbackTierNumbers(mod)
  const tierPart = tierNums ? ` (${tierWord}: ${tierNums})` : ''

  if (effectiveType === 'crafted') {
    const craftedPrefix = targetLang === 'en' ? 'Master Crafted' : (targetLang === 'tw' ? '已大師工藝' : '大师级')
    const sideTitle = side === 'prefix'
      ? prefixTitle
      : (side === 'suffix' ? suffixTitle : (targetLang === 'en' ? 'Modifier' : (targetLang === 'tw' ? '工藝屬性' : '工艺属性')))
    return `${craftedPrefix} ${sideTitle}${quoteNames}${tierPart}${tagSuffix}`
  }

  if (effectiveType === 'fractured') {
    const fracPrefix = targetLang === 'en' ? 'Fractured' : (targetLang === 'tw' ? '已破裂' : '破碎的')
    const sideTitle = side === 'prefix'
      ? prefixTitle
      : (side === 'suffix'
        ? suffixTitle
        : (side === 'mixed' ? mixedTitle : (targetLang === 'en' ? 'Modifier' : (targetLang === 'tw' ? '屬性' : '属性'))))
    return `${fracPrefix} ${sideTitle}${quoteNames}${tierPart}${tagSuffix}`
  }

  if (effectiveType === 'explicit') {
    if (side === 'prefix' || side === 'suffix' || side === 'mixed') {
      const sideTitle = side === 'prefix' ? prefixTitle : (side === 'suffix' ? suffixTitle : mixedTitle)
      return `${sideTitle}${quoteNames}${tierPart}${tagSuffix}`
    }
    if (props.preview?.rarity === 'unique') {
      const base = targetLang === 'en' ? 'Unique Modifier' : (targetLang === 'tw' ? '傳奇屬性' : '传奇属性')
      return `${base}${tagSuffix}`
    }
    if (names.length) return `"${names.join(' / ')}"${tagSuffix}`
    if (tags.length) return tags.join(', ')
    return ''
  }

  const fallback = GROUP_FALLBACK_HEADERS[effectiveType]?.[targetLang] || GROUP_FALLBACK_HEADERS[effectiveType]?.cn || ''
  if (!fallback) return ''
  return `${fallback}${quoteNames}${tierPart}${tagSuffix}`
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
  background: rgba(0, 0, 0, .86);
  border: 1px solid var(--edge);
  color: #828282;
  font-size: var(--overlay-font-size-md);
  text-align: center;
  text-shadow: 1px 1px 2px #000;
  overflow-wrap: anywhere;
  padding-bottom: 8px;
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
.lpc-section { margin: 4px 8px; line-height: 1.35; }
.lpc-prop-row { line-height: 1.38; color: #828282; }
.lpc-prop-label { color: #828282; }
.lpc-section b,
.lpc-prop-value { color: #ffffff; font-weight: normal; }
.lpc-section b.is-augmented,
.lpc-prop-value.is-augmented { color: #8888ff; }
.lpc-stat-item small { font-size: inherit; color: #828282; }
.lpc-chip.quality small { font-size: inherit; color: #828282; }
.lpc-flag { margin-inline: 4px; }
.lpc-flavour { color: var(--ink); font-style: italic; white-space: pre-line; }
.lpc-reminder {
  color: #828282;
  font-style: italic;
  font-size: calc(13px * var(--overlay-font-scale));
  line-height: 1.25;
  margin-top: 2px;
  white-space: pre-line;
}
.lpc-flag.tone-info { color: #8fd4ff; }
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
  margin: 6px auto;
  width: 68%;
  background: linear-gradient(90deg, transparent, var(--edge), transparent);
}
.lpc-mod-row {
  margin: 6px 4px;
}
.lpc-mod-line + .lpc-mod-line {
  margin-top: 1px;
}
.lpc-mods-section > .lpc-mod-group:first-child > .lpc-mod-row:first-child {
  margin-top: 2px;
}
.lpc-mods-section > .lpc-mod-group:last-child > .lpc-mod-row:last-child {
  margin-bottom: 2px;
}
.lpc-mod-meta {
  display: block;
  font-size: calc(13px * var(--overlay-font-scale));
  font-style: italic;
  color: #828282;
  line-height: 1.2;
  margin-bottom: 1px;
}
.lpc-mod-meta.tier-t1,
.lpc-mod-meta.tier-t23,
.lpc-mod-meta.tier-low {
  color: #828282;
}
.lpc-mod-text {
  display: block;
  white-space: pre-line;
  color: #8888ff;
  font-size: calc(16px * var(--overlay-font-scale));
  line-height: 1.24;
}
.mod-type-fractured .lpc-mod-text { color: #c8b47e; }
.mod-type-crafted .lpc-mod-text { color: #b4c8ff; }
.mod-type-enchant .lpc-mod-text { color: #8fd8e8; }
.mod-type-utility .lpc-mod-text { color: #9ad9d4; }
.mod-type-veiled .lpc-mod-text { color: #cba6f7; }
.mod-type-mutated .lpc-mod-text { color: #d5a6ff; }
.mod-type-scourge .lpc-mod-text { color: #e891ad; }
.mod-type-crucible .lpc-mod-text { color: #f0a36f; }
.lpc-inline-range {
  font-size: .92em;
  opacity: .84;
}
.lpc-inline-range.roll-high { opacity: .94; }
.lpc-inline-range.roll-low { opacity: .74; }

.lpc-dust-footer {
  text-align: center;
}

.lpc-dust-main {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.lpc-dust-icon {
  flex: 0 0 auto;
  width: calc(17px * var(--overlay-font-scale, 1));
  height: calc(17px * var(--overlay-font-scale, 1));
  object-fit: contain;
  display: block;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.72));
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
