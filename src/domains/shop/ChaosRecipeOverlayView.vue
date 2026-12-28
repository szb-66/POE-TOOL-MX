<template>
  <div class="overlay-root">
    <div class="tracker" :class="state.status">
      <img
        v-if="activeRecipeIcon"
        class="tracker-orb"
        :src="activeRecipeIcon"
        alt=""
        aria-hidden="true"
      />
      <strong>{{ state.tabName || '商店配方' }} · {{ state.recipeLabel || '混沌石' }}</strong>
      <span>{{ state.message || `${state.items?.length || 0} 件待取` }}</span>
    </div>
    <div
      v-for="item in state.items || []"
      :key="item.id"
      class="item-box"
      :class="`recipe-${item.recipeId || state.recipeId || 'chaos'}`"
      :style="boxStyle(item)"
    >
      <span>{{ slotLabel(item) }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive } from 'vue'
import { electronApi } from '../../api/electron.js'
import chaosOrbIcon from '../../assets/images/crafting-currency/chaos.png'
import regalOrbIcon from '../../assets/images/crafting-currency/regal.png'
import exaltedOrbIcon from '../../assets/images/crafting-currency/exalted.png'
import chromaticOrbIcon from '../../assets/images/crafting-currency/chromic.png'
import jewellerOrbIcon from '../../assets/images/crafting-currency/jewellers.png'
import fusingOrbIcon from '../../assets/images/crafting-currency/fusing.png'

const state = reactive({ tabName: '', columns: 12, items: [], status: 'preview', message: '' })
let removeListener = null
const labels = {
  bodyArmour: '胸',
  oneHandWeapon: '单',
  twoHandWeapon: '双',
  helmet: '头',
  gloves: '手',
  boots: '鞋',
  belt: '腰',
  amulet: '链',
  ring: '戒'
}
const recipeLabels = { chance: '机', chaos: '混', regal: '富', exalted: '崇', chromatic: '幻', jeweller: '孔', fusing: '连' }
const recipeOrbIcons = {
  chaos: chaosOrbIcon,
  regal: regalOrbIcon,
  exalted: exaltedOrbIcon,
  chromatic: chromaticOrbIcon,
  jeweller: jewellerOrbIcon,
  fusing: fusingOrbIcon
}

const activeRecipeIcon = computed(() => recipeOrbIcons[state.recipeId || 'chaos'] || '')
const slotLabel = (item) => recipeLabels[item.recipeId] || labels[item.itemClass] || ''
const boxStyle = (item) => {
  const columns = Number(state.columns || 12)
  return {
    left: `${Number(item.x) * 100 / columns}%`,
    top: `${Number(item.y) * 100 / columns}%`,
    width: `${Math.max(1, Number(item.width) || 1) * 100 / columns}%`,
    height: `${Math.max(1, Number(item.height) || 1) * 100 / columns}%`
  }
}

onMounted(async () => {
  const response = await electronApi.chaosRecipe.getOverlayState()
  if (response?.success && response.data) Object.assign(state, response.data)
  removeListener = electronApi.chaosRecipe.onOverlayState((snapshot) => Object.assign(state, snapshot || {}))
})
onUnmounted(() => removeListener?.())
</script>

<style scoped>
.overlay-root {
  position: fixed;
  inset: 0;
  overflow: hidden;
  background: transparent;
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
}
.tracker {
  position: absolute;
  z-index: 3;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 4px 14px;
  color: #fff1cc;
  background: url('../priceCheck/art/group.png') center / 100% 100% no-repeat;
  border: 1px solid #846037;
  border-radius: 0;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.82), inset 0 0 0 1px rgba(255, 220, 132, 0.1);
  font-size: 12px;
  font-weight: 700;
  text-shadow: 1px 1px 2px #000;
  white-space: nowrap;
}
.tracker strong {
  color: #fff1cc;
  font-weight: 700;
}
.tracker span {
  color: #a7dca6;
  font-weight: 600;
}
.tracker-orb {
  width: 14px;
  height: 14px;
  object-fit: contain;
  display: block;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.85));
}
.tracker.running {
  border-color: #5ea878;
}
.tracker.stopped {
  border-color: #a63d3d;
}
.tracker.stopped span {
  color: #ffb4ae;
}
.item-box {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff6de;
  font-size: 12px;
  font-weight: 800;
  text-shadow: 0 1px 3px #000;
  background: rgba(230, 162, 60, .24);
  border: 2.5px solid #ffd04b;
  box-shadow: inset 0 0 10px rgba(255, 208, 75, .35), 0 0 8px rgba(255, 208, 75, .55);
}
.recipe-chance {
  border-color: #d6c47a;
  background: rgba(214, 196, 122, .2);
  box-shadow: inset 0 0 10px rgba(214, 196, 122, .3);
}
.recipe-regal {
  border-color: #c6a6ff;
  background: rgba(154, 110, 232, .22);
  box-shadow: inset 0 0 10px rgba(198, 166, 255, .3);
}
.recipe-exalted {
  border-color: #f4d35e;
  background: rgba(244, 211, 94, .24);
  box-shadow: inset 0 0 10px rgba(244, 211, 94, .34);
}
.recipe-chromatic {
  border-color: #8be8b3;
  background: rgba(84, 186, 126, .22);
  box-shadow: inset 0 0 10px rgba(139, 232, 179, .3);
}
.recipe-jeweller {
  border-color: #8fd3ff;
  background: rgba(80, 150, 220, .24);
  box-shadow: inset 0 0 10px rgba(143, 211, 255, .3);
}
.recipe-fusing {
  border-color: #ff9f43;
  background: rgba(255, 159, 67, .24);
  box-shadow: inset 0 0 10px rgba(255, 159, 67, .3);
}
</style>
