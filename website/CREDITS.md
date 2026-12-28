# 素材来源与版权说明（CREDITS）

本目录 `website/` 为「流放助手（poetool.cn）」官方静态展示站。所有引用素材均已本地化至 `website/assets/`，其来源与版权归属记录如下：

## 1. AI 生成暗黑哥特风分层视觉素材

首屏多层视差场景、纹章徽标、功能区石壁纹理与漂浮氛围道具均为 AI 原创生成素材（经透明通道清理、精准裁边并压缩为 WebP，保留 Alpha 通道），总计 11 张：

| 本地文件路径 | 规格与格式 | 用途 |
| --- | --- | --- |
| `assets/layers-processed/bg-sky.webp` | 1344×756 RGB WebP | 首屏 Layer 0 远景血月天穹 |
| `assets/layers-processed/bg-mountains.webp` | 1344×756 RGBA WebP | 首屏 Layer 1 远景暗黑山脉城堡 |
| `assets/layers-processed/mid-ruins.webp` | 1344×756 RGBA WebP | 首屏 Layer 2 中景哥特石质残垣 |
| `assets/layers-processed/fx-fog.webp` | 1344×756 RGBA WebP | 首屏 Layer 3 双层横向飘动雾气 |
| `assets/layers-processed/hero-character.webp` | 731×715 RGBA WebP | 首屏 Layer 4 核心流放者角色立绘 |
| `assets/layers-processed/fg-rocks.webp` | 1344×756 RGBA WebP | 首屏 Layer 5 前景战地暗岩剪影 |
| `assets/layers-processed/emblem.webp` | 281×320 RGBA WebP | 首屏哥特红宝石纹章（悬停光环脉冲） |
| `assets/layers-processed/orb-gold.webp` | 316×320 RGBA WebP | 滚动漂浮氛围道具（鎏金雕面法球） |
| `assets/layers-processed/orb-purple.webp` | 293×320 RGBA WebP | 滚动漂浮氛围道具（紫晶秘石簇） |
| `assets/layers-processed/orb-potion.webp` | 156×320 RGBA WebP | 滚动漂浮氛围道具（绯红哥特药剂瓶） |
| `assets/layers-processed/section-bg-features.webp` | 1344×756 RGB WebP | 核心功能展厅符文石壁视差背景 |

## 2. 本仓库既有软件资源与通货图标

以下图片直接取自「流放助手」主仓库现有资源：

| 本地文件路径 | 仓库来源路径 | 说明 |
| --- | --- | --- |
| `assets/logo.png` | `website/assets/logo.png` | 流放助手应用徽标 |
| `assets/police-filing.png` | `website/assets/police-filing.png` | 公安联网备案标识图标 |
| `assets/screenshots/dashboard.png` | `website/assets/dashboard.png` | 流放助手桌面端「流放主页与一键开刷」实机截图 |
| `assets/screenshots/localization.png` | `website/assets/localization.png` | 流放助手桌面端「Steam 国际服游戏汉化」实机截图 |
| `assets/screenshots/` 其余 19 张 | v2.6.1 本地构建的前端页面 | Chrome 空白配置、未登录、无游戏连接，仅展示界面和配置入口 |
| `assets/currency/*.png` | `src/assets/images/crafting-currency/*.png` | 展示用《流放之路》通货图标（神圣石、混沌石、崇高石、瓦尔宝珠、改造石、剥离石），游戏素材版权归 Grinding Gear Games 所有 |

## 3. 《流放之路》官方物品图标（展示区本地化）

以下展示区装备与技能宝石图标取自社区维基 `poewiki.net` 收录的《流放之路》游戏内原始物品图标，版权归 Grinding Gear Games 所有，仅用于社区非商业工具（源码可用 · 个人免费 · 禁止商用）的悬停查价功能演示：

| 本地文件路径 | 原始来源 URL | 对应展示物品 |
| --- | --- | --- |
| `assets/items/mageblood.png` | `https://www.poewiki.net/images/c/c0/Mageblood_inventory_icon.png` | 魔血（重革腰带 · 传奇） |
| `assets/items/spine-bow.png` | `https://www.poewiki.net/images/5/54/Spine_Bow_inventory_icon.png` | 灾厄断弦（脊弓 · 稀有底材） |
| `assets/items/awakened-multistrike.png` | `https://www.poewiki.net/images/6/6a/Awakened_Multistrike_Support_inventory_icon.png` | 觉醒：多重打击（辅助技能宝石） |

## 4. 字体与界面图标

- **本地系统字体栈（零外部 CDN 请求，严格满足生产 Nginx `style-src 'self'; font-src 'self'` CSP 策略，国内访问秒开）**：
  - 展示标题：`Cinzel` / `Palatino Linotype` / `Songti SC` / `STSong` / `Georgia` 衬线字体栈
  - 中文主标题：`Noto Serif SC` / `Source Han Serif SC` / `Songti SC` / `STSong` / `SimSun` 衬线字体栈
  - 中文正文：`Noto Sans SC` / `Microsoft YaHei` / `PingFang SC` / `system-ui` 无衬线字体栈
  - 等宽代码：`JetBrains Mono` / `Cascadia Mono` / `Consolas` 等宽字体栈
- **SVG 界面图标、哥特边框与 Canvas 余烬粒子系统**：原创绘制，无第三方图标库依赖。

## 5. 免责声明

「流放助手」是由社区维护的个人免费工具（PolyForm-NC-1.0，源码可用 · 个人免费 · 禁止商用），与 Grinding Gear Games、腾讯及《流放之路》官方运营方无隶属关系。
