/**
 * 3.30 异界天赋盘 9 张离线雪碧图静态资源映射。
 * 仅在进入「异界天赋」Tab 或打开迷你参考窗时通过动态 import() 按需加载，
 * 严禁任何外部 CDN URL，所有贴图均由 Vite 打包进本地产物。
 */

import backgroundUrl from '../../assets/images/atlas-tree/background-4.png'
import atlasBackgroundUrl from '../../assets/images/atlas-tree/atlas-background-4.webp'
import groupBackgroundUrl from '../../assets/images/atlas-tree/atlas-group-background-4.webp'
import frameUrl from '../../assets/images/atlas-tree/atlas-frame-4.webp'
import lineUrl from '../../assets/images/atlas-tree/atlas-line-4.webp'
import masteryUrl from '../../assets/images/atlas-tree/atlas-mastery-4.webp'
import masteryOverlayUrl from '../../assets/images/atlas-tree/atlas-mastery-overlay.webp'
import skillsActiveUrl from '../../assets/images/atlas-tree/atlas-skills-4.webp'
import skillsDisabledUrl from '../../assets/images/atlas-tree/atlas-skills-disabled-4.webp'

export const ATLAS_SPRITE_URLS = Object.freeze({
  'background-4.png': backgroundUrl,
  'atlas-background-4.webp': atlasBackgroundUrl,
  'atlas-group-background-4.webp': groupBackgroundUrl,
  'atlas-frame-4.webp': frameUrl,
  'atlas-line-4.webp': lineUrl,
  'atlas-mastery-4.webp': masteryUrl,
  'atlas-mastery-overlay.webp': masteryOverlayUrl,
  'atlas-skills-4.webp': skillsActiveUrl,
  'atlas-skills-disabled-4.webp': skillsDisabledUrl
})
