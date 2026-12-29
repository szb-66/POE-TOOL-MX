/**
 * 3.30 异界天赋盘离线数据与 9 张离线雪碧图的按需懒加载器。
 * 仅在用户首次打开「异界天赋」Tab 或迷你悬浮窗时触发异步分块加载，不拖慢应用首屏启动。
 */

import { currentServer } from '../serverContext.js'
import { buildAtlasGraph } from './graph.js'

let cachedGraphPromise = null
let cachedSpritesPromise = null

/**
 * 懒加载 3.30 异界天赋 JSON 快照并构建内存图单例。
 */
export function loadAtlasGraphAsync() {
  if (!cachedGraphPromise) {
    cachedGraphPromise = (currentServer.id === 'international'
      ? import('../../assets/data/atlas-tree-3.30.json?international')
      : import('../../assets/data/atlas-tree-3.30.json'))
      .then((mod) => {
        const snapshot = mod?.default || mod
        return buildAtlasGraph(snapshot)
      })
      .catch((error) => {
        cachedGraphPromise = null
        throw error
      })
  }
  return cachedGraphPromise
}

function loadSingleImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`加载异界天赋雪碧图失败: ${url}`))
    img.src = url
  })
}

/**
 * 懒加载全部 9 张离线雪碧图并解码为 HTMLImageElement 字典（key 为文件名，如 `atlas-skills-4.webp`）。
 */
export function loadAtlasSpritesAsync() {
  if (!cachedSpritesPromise) {
    cachedSpritesPromise = import('./sprites.js')
      .then(async ({ ATLAS_SPRITE_URLS }) => {
        const entries = Object.entries(ATLAS_SPRITE_URLS)
        const loaded = await Promise.all(
          entries.map(async ([filename, url]) => [filename, await loadSingleImage(url)])
        )
        return Object.fromEntries(loaded)
      })
      .catch((error) => {
        cachedSpritesPromise = null
        throw error
      })
  }
  return cachedSpritesPromise
}

export function resetAtlasLoaderCacheForTest() {
  cachedGraphPromise = null
  cachedSpritesPromise = null
}
