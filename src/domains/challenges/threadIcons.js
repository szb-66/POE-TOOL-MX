/**
 * 3.30 丝线与常用刷图耗材真实游戏离线图标映射（零外链 CDN，兼容 Vite 与 Node ESM 单测）。
 */

export const CHALLENGE_THREAD_ICONS = Object.freeze({
  expedition: new URL('../../assets/images/threads/expedition.webp', import.meta.url).href,
  abyss: new URL('../../assets/images/threads/abyss.webp', import.meta.url).href,
  breach: new URL('../../assets/images/threads/breach.webp', import.meta.url).href,
  ritual: new URL('../../assets/images/threads/ritual.webp', import.meta.url).href,
  ultimatum: new URL('../../assets/images/threads/ultimatum.webp', import.meta.url).href,
  legion: new URL('../../assets/images/threads/legion.webp', import.meta.url).href,
  blight: new URL('../../assets/images/threads/blight.webp', import.meta.url).href,
  bestiary: new URL('../../assets/images/threads/bestiary.webp', import.meta.url).href,
  betrayal: new URL('../../assets/images/threads/betrayal.webp', import.meta.url).href,
  incursion: new URL('../../assets/images/threads/incursion.webp', import.meta.url).href
})

export const CHALLENGE_CONSUMABLE_ICONS = Object.freeze({
  allflame_cloister: new URL('../../assets/images/threads/allflame_cloister.webp', import.meta.url).href,
  chisel_avarice: new URL('../../assets/images/threads/chisel_threads.webp', import.meta.url).href,
  chisel_threads: new URL('../../assets/images/threads/chisel_threads.webp', import.meta.url).href,
  chisel_divination: new URL('../../assets/images/threads/chisel_threads.webp', import.meta.url).href,
  chisel_proliferation: new URL('../../assets/images/threads/chisel_threads.webp', import.meta.url).href,
  chisel_procurement: new URL('../../assets/images/threads/chisel_threads.webp', import.meta.url).href,
  threaded_delirium_orb: new URL('../../assets/images/threads/threaded_delirium_orb.webp', import.meta.url).href
})

export function resolveThreadIcon(id) {
  return CHALLENGE_THREAD_ICONS[String(id || '')] || ''
}

export function resolveConsumableIcon(id) {
  return CHALLENGE_CONSUMABLE_ICONS[String(id || '')] || ''
}
