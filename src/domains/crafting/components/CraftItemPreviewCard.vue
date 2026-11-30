<template>
  <el-card>
    <template #header>
      <div class="card-heading">
        <b>2. 当前装备</b>
        <div>
          <el-button size="small" :disabled="!store.canUndo" @click="store.undo">撤销</el-button>
          <el-button size="small" :disabled="!store.canRedo" @click="store.redo">重做</el-button>
          <el-button size="small" type="danger" plain @click="store.reset">重置</el-button>
        </div>
      </div>
    </template>

    <article class="poe-item" :class="`rarity-${store.currentState.rarity}`">
      <div class="item-title">
        <span>
          {{ rarityLabel }}
          <em v-for="influence in store.currentState.influences" :key="influence" class="state-badge influence">
            {{ influenceLabel(influence) }}
          </em>
          <em v-if="store.currentState.split" class="state-badge">Split</em>
          <em v-if="store.currentState.corrupted" class="state-badge corrupted">已腐化</em>
          <em v-if="store.currentState.mirrored" class="state-badge mirrored">镜像</em>
          <em v-if="store.currentState.enchanted" class="state-badge enchanted">已附魔</em>
          <em v-if="store.session.foreseeing" class="state-badge foreseeing">预见中</em>
          <em v-if="store.session.imprint" class="state-badge imprint">有拓印</em>
        </span>
        <strong>{{ store.session.base.displayName || store.session.base.name }}</strong>
      </div>

      <div class="item-meta">
        <span>物品等级：{{ store.session.itemLevel }}</span>
        <span>
          前缀 {{ store.currentState.prefixes.length }}/{{ currentAffixLimit('prefix') }}
          · 后缀 {{ store.currentState.suffixes.length }}/{{ currentAffixLimit('suffix') }}
        </span>
      </div>

      <div v-if="store.session.base.qualityType !== 'none'" class="item-property quality-property">
        <b>品质：</b>
        <span>+{{ store.currentState.quality }}%</span>
      </div>
      <div v-if="store.currentState.catalystQuality?.type" class="item-property quality-property">
        <b>{{ catalystQualityLabel }}品质：</b>
        <span>+{{ store.currentState.catalystQuality.amount }}%</span>
      </div>
      <div v-if="store.currentState.baseDefencePercentile != null" class="item-property base-defence-property">
        <b>基础防御百分比：</b>
        <span>{{ store.currentState.baseDefencePercentile }}%</span>
      </div>
      <div v-for="stat in displayedBaseStats" :key="stat.id" class="item-property">
        <b>{{ stat.label }}：</b>
        <span>{{ stat.displayValues.join('—') }}</span>
      </div>
      <div v-if="requirementText" class="item-requirements">
        <b>需求</b>
        <span>{{ requirementText }}</span>
      </div>

      <div
        v-if="socketRows.length"
        class="socket-row"
        :aria-label="`插槽 ${socketRows.map((socket) => socket.color).join('-')}，连接 ${store.currentState.links.map((group) => group.length).join('+')}`"
      >
        <template v-for="socket in socketRows" :key="socket.id">
          <i class="socket" :class="`socket-${socket.color.toLowerCase()}`">{{ socket.color }}</i>
          <i v-if="socket.linkedToNext" class="socket-link" />
        </template>
      </div>

      <div
        v-for="implicit in displayedBaseImplicits"
        :key="implicit.id"
        class="implicit-row"
        :class="{ catalysed: implicit.catalystMatched }"
      >
        {{ rolledTextWithRanges(implicit) }}
      </div>
      <div v-if="displayedVaalImplicit" class="implicit-row vaal-implicit">
        <b>瓦尔隐式 · T{{ displayedVaalImplicit.tier }}</b>
        <span>{{ displayedVaalImplicit.displayText || displayedVaalImplicit.rolledText || displayedVaalImplicit.text }}</span>
        <small>{{ displayedVaalImplicit.displayTags.map((tag) => tag.label).join(' / ') || '无标签' }}</small>
      </div>
      <div v-for="implicit in store.currentState.implicits" :key="implicit" class="implicit-row">
        {{ implicit }}
      </div>
      <div
        v-for="implicit in displayedEldritchImplicits"
        :key="implicit.source"
        class="implicit-row eldritch-implicit"
        :class="[implicit.source, { catalysed: implicit.catalystMatched }]"
      >
        <b>{{ implicit.source === 'exarch' ? '焊界者' : '灭界者' }} · T{{ implicit.tier }}</b>
        <span>{{ implicit.displayText || implicit.rolledText || implicit.text }}</span>
        <small>{{ implicit.displayTags.map((tag) => tag.label).join(' / ') || '无标签' }}</small>
      </div>
      <div v-if="eldritchImplicits.length" class="dominance-row">
        <b>{{ store.eldritch.dominance.label }}</b>
        <span>
          {{
            store.eldritch.dominance.affixType === 'prefix'
              ? '支配通货将目标前缀'
              : store.eldritch.dominance.affixType === 'suffix'
                ? '支配通货将目标后缀'
                : '两侧同阶，支配通货不生效'
          }}
        </span>
      </div>
      <div v-if="store.currentState.qualityEffect" class="quality-effect-row">
        <b>品质效果</b>
        <span>{{ store.currentState.qualityEffect }}</span>
      </div>

      <div v-if="!allAffixes.length" class="empty-affixes">无显式词缀</div>

      <div
        v-for="affix in displayedPrefixes"
        :key="affixKey(affix)"
        class="affix-row prefix"
        :class="{ 'veiled-pending': affix.veiled, fractured: affix.fractured, catalysed: affix.catalystMatched }"
      >
        <span class="affix-kind">前缀</span>
        <div class="affix-effects">
          <p v-for="(line, index) in effectLines(affix)" :key="index">{{ line }}</p>
          <small>{{ sourceLabel(affix) }} · {{ affix.displayTags.map((tag) => tag.label).join(' / ') || '无标签' }}</small>
        </div>
        <div class="affix-tier">
          <b>{{ affixTierSummary(affix) }}</b>
          <span>
            <em v-if="affix.fractured" class="fractured-badge">破裂</em>
            <em v-if="affix.veiled" class="veiled-badge">未揭露</em>
            <em v-if="affix.source === 'essence' && affix.sourceItemId" class="essence-guaranteed">精华保证</em>
            <em v-if="affix.source === 'crafted'" class="crafted-mod">{{ affix.metaCraft ? '元工艺' : '工艺台' }}</em>
          </span>
        </div>
      </div>

      <div
        v-for="affix in displayedSuffixes"
        :key="affixKey(affix)"
        class="affix-row suffix"
        :class="{ 'veiled-pending': affix.veiled, fractured: affix.fractured, catalysed: affix.catalystMatched }"
      >
        <span class="affix-kind">后缀</span>
        <div class="affix-effects">
          <p v-for="(line, index) in effectLines(affix)" :key="index">{{ line }}</p>
          <small>{{ sourceLabel(affix) }} · {{ affix.displayTags.map((tag) => tag.label).join(' / ') || '无标签' }}</small>
        </div>
        <div class="affix-tier">
          <b>{{ affixTierSummary(affix) }}</b>
          <span>
            <em v-if="affix.fractured" class="fractured-badge">破裂</em>
            <em v-if="affix.veiled" class="veiled-badge">未揭露</em>
            <em v-if="affix.source === 'essence' && affix.sourceItemId" class="essence-guaranteed">精华保证</em>
            <em v-if="affix.source === 'crafted'" class="crafted-mod">{{ affix.metaCraft ? '元工艺' : '工艺台' }}</em>
          </span>
        </div>
      </div>
    </article>

    <el-alert v-if="store.lastEvent" :title="store.lastEvent.summary" type="success" :closable="false" />

    <div v-if="store.lastEvent?.removedEnchantment" class="enchantment-result">
      <b>已移除附魔</b>
      <span>{{ store.lastEvent.removedEnchantment }}</span>
      <small>品质数值和装备其他属性保持不变</small>
    </div>

    <div v-if="store.lastEvent?.createdItem" class="split-result">
      <b>分裂化石生成副本</b>
      <span>
        Split · {{ store.lastEvent.createdItem.prefixes.length }} 前缀 / {{ store.lastEvent.createdItem.suffixes.length }} 后缀
      </span>
      <small>
        {{ [...store.lastEvent.createdItem.prefixes, ...store.lastEvent.createdItem.suffixes].map((entry) => entry.rolledText || entry.text).join('；') }}
      </small>
    </div>

    <div v-if="store.lastEvent?.createdMirrorItem" class="split-result mirror-result">
      <b>原件未改变 · 生成镜像副本</b>
      <span>
        镜像 · {{ store.lastEvent.createdMirrorItem.state.prefixes.length }} 前缀 / {{ store.lastEvent.createdMirrorItem.state.suffixes.length }} 后缀
      </span>
      <small>
        {{ [...store.lastEvent.createdMirrorItem.state.prefixes, ...store.lastEvent.createdMirrorItem.state.suffixes].map(affixText).join('；') || '无显式词缀' }}
      </small>
    </div>

    <section v-if="store.session.pendingSplitResults?.length" class="split-picker">
      <b>选择一件分裂产物继续制作</b>
      <small>选择前全部制作动作暂停；未选中的产物只保留在本次历史记录中。</small>
      <button
        v-for="(result, index) in store.session.pendingSplitResults"
        :key="result.itemId"
        :disabled="store.applying"
        @click="chooseSplitResult(result)"
      >
        <strong>产物 {{ index + 1 }} · {{ result.state.rarity === 'magic' ? '魔法' : '稀有' }}</strong>
        <span>{{ result.state.prefixes.length }} 前缀 / {{ result.state.suffixes.length }} 后缀</span>
        <small>{{ [...result.state.prefixes, ...result.state.suffixes].map(affixText).join('；') || '无显式词缀' }}</small>
      </button>
    </section>
  </el-card>
</template>

<script setup>
import { computed } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import { displayedCatalystEntry } from '../../../../electron/modules/crafting/catalystRules.js'
import { affixTierSummary, effectLines, rolledTextWithRanges } from '../displayFormat.js'
import { affixKey, affixText, catalystLabel, sourceLabel } from './craftLabels.js'

const store = useCraftingStore()

const rarityLabel = computed(() => ({ normal: '普通', magic: '魔法', rare: '稀有' })[store.currentState?.rarity] || '普通')
const allAffixes = computed(() => store.currentState ? [...store.currentState.prefixes, ...store.currentState.suffixes] : [])
const catalystQualityLabel = computed(() => catalystLabel(store.currentState?.catalystQuality?.type))
const catalystDisplay = (entry) => displayedCatalystEntry(entry, store.currentState?.catalystQuality)
const displayedBaseImplicits = computed(() => (store.currentState?.baseImplicits ?? []).map(catalystDisplay))
const displayedPrefixes = computed(() => (store.currentState?.prefixes ?? []).map(catalystDisplay))
const displayedSuffixes = computed(() => (store.currentState?.suffixes ?? []).map(catalystDisplay))
const eldritchImplicits = computed(() => (
  store.currentState ? [store.currentState.eldritchImplicits?.exarch, store.currentState.eldritchImplicits?.eater].filter(Boolean) : []
))
const displayedEldritchImplicits = computed(() => eldritchImplicits.value.map(catalystDisplay))
const displayedVaalImplicit = computed(() => (
  store.currentState?.vaalImplicit ? catalystDisplay(store.currentState.vaalImplicit) : null
))

const displayedBaseStats = computed(() => {
  if (!store.currentState || !store.session) return []
  const quality = Number(store.currentState.quality || 0)
  const qualityType = store.session.base.qualityType
  const defaultQualityActive = !store.currentState.qualityEffect
  return store.currentState.baseStats.map((entry) => {
    const affected = defaultQualityActive && (
      qualityType === 'weapon'
        ? /物理伤害/.test(entry.label)
        : qualityType === 'armour' && /护甲|闪避|能量护盾|结界/.test(entry.label)
    )
    return {
      ...entry,
      displayValues: entry.rolledValues.map((value) => affected ? Math.floor(value * (1 + quality / 100)) : value)
    }
  })
})

const requirementText = computed(() => {
  const requirements = store.session?.base.requirements
  if (!requirements) return ''
  return [
    `等级 ${requirements.level}`,
    requirements.strength ? `${requirements.strength} 力量` : '',
    requirements.dexterity ? `${requirements.dexterity} 敏捷` : '',
    requirements.intelligence ? `${requirements.intelligence} 智慧` : ''
  ].filter(Boolean).join('，')
})

const socketRows = computed(() => {
  const state = store.currentState
  if (!state) return []
  const groupBySocket = new Map(state.links.flatMap((group, groupIndex) => group.map((id) => [id, groupIndex])))
  return state.sockets.map((socket, index) => ({
    ...socket,
    linkedToNext: index < state.sockets.length - 1 && groupBySocket.get(socket.id) === groupBySocket.get(state.sockets[index + 1].id)
  }))
})

function influenceLabel(influence) {
  return store.influence.influenceLabels?.[influence] || sourceLabel({ source: influence })
}

function currentAffixLimit(type) {
  return store.currentState?.rarity === 'rare' ? store.session.base.maxAffixes[type] : 1
}

async function chooseSplitResult(result) {
  try {
    await store.selectSplitResult(result.itemId)
    ElMessage.success(store.lastEvent?.summary || '已选择分裂产物')
  } catch (error) {
    ElMessage.error(error?.message || '无法选择分裂产物')
  }
}
</script>

<style scoped lang="less">
.card-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.poe-item { overflow: hidden; margin-bottom: 12px; border: 2px solid #8b8b78; background: #111; color: #ddd; font-family: Georgia, 'Microsoft YaHei', serif; &.rarity-magic { border-color: #8888ff; .item-title { color: #8888ff; } } &.rarity-rare { border-color: #ffff77; .item-title { color: #ffff77; } } }
.item-title { display: flex; flex-direction: column; align-items: center; padding: 10px; border-bottom: 1px solid currentColor; color: #c8c8c8; strong { font-size: 18px; } }
.state-badge { margin-left: 5px; padding: 1px 5px; border: 1px solid #9a8cc9; border-radius: 3px; color: #b7a9e6; font-size: 10px; font-style: normal; &.influence { border-color: #c69b53; color: #e3bd78; } &.corrupted { border-color: #b65b5b; color: #df7777; } &.mirrored { border-color: #74a7c8; color: #9ed5f5; } &.enchanted { border-color: #9b7a43; color: #d5b16f; } }
.state-badge.foreseeing { border-color: #9d70d0; color: #cf9cff; }
.state-badge.imprint { border-color: #5c9db2; color: #8dd4e8; }
.item-meta { display: flex; justify-content: space-between; gap: 10px; padding: 9px 12px; color: #aaa; font-size: 12px; border-bottom: 1px solid #444; }
.item-property { display: flex; justify-content: center; gap: 4px; padding: 3px 12px; color: #bbb; b { color: #888; font-weight: normal; } &.quality-property span { color: #9ec5ff; } }
.item-requirements { display: flex; justify-content: center; gap: 8px; margin-top: 5px; padding: 7px 12px; border-top: 1px solid #444; border-bottom: 1px solid #444; color: #aaa; b { color: #777; } }
.socket-row { display: flex; align-items: center; justify-content: center; padding: 9px 12px; border-bottom: 1px solid #444; .socket { display: grid; width: 22px; height: 22px; place-items: center; border: 2px solid; border-radius: 50%; background: #181818; font: bold 10px sans-serif; font-style: normal; z-index: 1; } .socket-r { border-color: #d65c51; color: #ff8e83; } .socket-g { border-color: #4aa66c; color: #79d69a; } .socket-b { border-color: #537dc8; color: #87aff4; } .socket-w { border-color: #ddd; color: #fff; } .socket-link { width: 13px; height: 4px; margin: 0 -1px; background: #a68b61; } }
.implicit-row { padding: 8px 12px; border-bottom: 1px solid #444; color: #8ea8d8; text-align: center; }
.implicit-row.catalysed, .affix-row.catalysed p { color: #d6b56d; }
.eldritch-implicit { display: grid; gap: 2px; &.exarch { color: #e29a62; } &.eater { color: #76a7df; } b, small { font-size: 11px; } }
.vaal-implicit { display: grid; gap: 2px; color: #d86868; b, small { font-size: 11px; } }
.dominance-row { display: flex; justify-content: space-between; gap: 8px; padding: 7px 12px; border-bottom: 1px solid #444; color: #d2c087; font-size: 11px; }
.quality-effect-row { display: grid; gap: 3px; padding: 8px 12px; border-bottom: 1px solid #444; color: #b6a3df; text-align: center; b { color: #8e78bd; font-size: 11px; } }
.empty-affixes { padding: 28px; color: #777; text-align: center; }
.affix-row { display: grid; grid-template-columns: 45px minmax(0, 1fr) minmax(150px, auto); gap: 10px; padding: 9px 12px; border-bottom: 1px solid #292929; .affix-kind { color: #8aa; } p { margin: 3px 0; color: #b9b9ff; } small { color: #888; } &.suffix .affix-kind { color: #c99; } }
.affix-effects { min-width: 0; }
.affix-tier { display: flex; flex-direction: column; align-items: flex-end; justify-content: center; gap: 5px; color: #c69b53; text-align: right; }
.essence-guaranteed { padding: 1px 4px; border: 1px solid #c79a43; border-radius: 3px; color: #e2bd72; font-size: 10px; font-style: normal; }
.crafted-mod { margin-left: 4px; padding: 1px 4px; border: 1px solid #6aa17a; border-radius: 3px; color: #8fd0a0; font-size: 10px; font-style: normal; }
.veiled-badge { margin-left: 4px; padding: 1px 4px; border: 1px solid #a283cf; border-radius: 3px; color: #cbb1f0; font-size: 10px; font-style: normal; }
.fractured-badge { margin-left: 4px; padding: 1px 4px; border: 1px solid #b89a58; border-radius: 3px; color: #e0c070; font-size: 10px; font-style: normal; }
.affix-row.fractured { background: linear-gradient(90deg, rgba(151, 116, 45, .18), transparent); }
.affix-row.veiled-pending { background: linear-gradient(90deg, rgba(114, 74, 153, .2), transparent); p { color: #bda6d8; font-style: italic; } }
.split-result { display: grid; gap: 3px; margin-top: 8px; padding: 9px 11px; border: 1px solid #8876bc; border-radius: 6px; span, small { color: var(--text-secondary); } }
.mirror-result { border-color: #659bbd; background: rgba(76, 137, 174, 0.08); }
.enchantment-result { display: grid; gap: 3px; margin-top: 8px; padding: 9px 11px; border: 1px solid #9b7a43; border-radius: 6px; background: rgba(155, 122, 67, 0.08); span, small { color: var(--text-secondary); } }
.split-picker { display: grid; gap: 8px; margin-top: 10px; padding: 11px; border: 1px solid #8876bc; border-radius: 7px; > small { color: var(--text-secondary); } button { display: grid; gap: 3px; padding: 9px; border: 1px solid #685993; border-radius: 6px; background: var(--surface-2); color: var(--text-primary); text-align: left; cursor: pointer; span, small { color: var(--text-secondary); } &:hover { border-color: #b49be6; } } }
</style>
