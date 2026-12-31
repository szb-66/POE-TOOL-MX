(function () {
  "use strict";

  const SUPPORTED_LANGS = Object.freeze(["zh-CN", "en"]);
  const DEFAULT_LANG = "zh-CN";
  const URL_PARAM_MAP = Object.freeze({
    "zh-CN": "zh",
    en: "en"
  });

  function normalizeLang(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!cleaned) return null;
    if (cleaned === "en" || cleaned.startsWith("en-")) return "en";
    if (cleaned === "zh" || cleaned.startsWith("zh-")) return "zh-CN";
    return null;
  }

  function readLangFromSearch(search) {
    if (typeof search !== "string" || !search) return null;
    try {
      const query = search.startsWith("?") ? search.slice(1) : search;
      const params = new URLSearchParams(query);
      return normalizeLang(params.get("lang"));
    } catch (_e) {
      return null;
    }
  }

  function detectNavigatorLang(nav) {
    if (!nav || typeof nav !== "object") return DEFAULT_LANG;
    const candidates = [];
    if (typeof nav.language === "string" && nav.language.trim()) {
      candidates.push(nav.language.trim());
    } else if (Array.isArray(nav.languages)) {
      for (let i = 0; i < nav.languages.length; i++) {
        if (typeof nav.languages[i] === "string" && nav.languages[i].trim()) {
          candidates.push(nav.languages[i].trim());
          break;
        }
      }
    }
    if (!candidates.length) return DEFAULT_LANG;
    const primary = candidates[0].toLowerCase().replace(/_/g, "-");
    if (primary === "zh" || primary.startsWith("zh-")) return "zh-CN";
    return "en";
  }

  function resolveInitialLang(options) {
    const opts = options || {};
    const fromUrl = readLangFromSearch(opts.search || "");
    if (fromUrl) return fromUrl;
    return detectNavigatorLang(opts.navigator);
  }

  function buildUrlWithLang(lang, loc) {
    const normalized = normalizeLang(lang) || DEFAULT_LANG;
    if (!loc || typeof loc.pathname !== "string") return null;
    try {
      const query = typeof loc.search === "string" && loc.search.startsWith("?")
        ? loc.search.slice(1)
        : String(loc.search || "");
      const params = new URLSearchParams(query);
      params.set("lang", URL_PARAM_MAP[normalized] || "zh");
      const nextSearch = params.toString();
      const hash = typeof loc.hash === "string" ? loc.hash : "";
      return `${loc.pathname}${nextSearch ? `?${nextSearch}` : ""}${hash}`;
    } catch (_e) {
      return null;
    }
  }

  function syncLangToUrl(lang, options) {
    const opts = options || {};
    const loc = opts.location;
    const hist = opts.history;
    if (!loc || !hist || typeof hist.replaceState !== "function") return false;
    const nextUrl = buildUrlWithLang(lang, loc);
    if (!nextUrl) return false;
    try {
      hist.replaceState(null, "", nextUrl);
      return true;
    } catch (_e) {
      return false;
    }
  }

  const TEXTS = Object.freeze({
    "zh-CN": Object.freeze({
      "meta.title": "流放助手 · 自用工具站（poetool.cn）— 《流放之路》暗黑效率工具箱",
      "meta.description":
        "流放助手（自用工具站，poetool.cn）是面向《流放之路》国服与国际服的源码可用桌面效率工具（PolyForm-NC-1.0，个人免费、禁止商用），支持悬停查价、PoB 构筑诊断、自动洗图与玩法洗词、装备打造模拟、剧情浮窗与 Steam 国际服汉化。",

      "brand.aria": "流放助手 poetool.cn",
      "brand.logoAlt": "流放助手 Logo",
      "brand.title": "流放助手",
      "nav.aria": "主导航",
      "nav.features": "核心功能",
      "nav.showcase": "视觉演示",
      "nav.changelog": "更新历程",
      "nav.faq": "常见问题",
      "nav.download": "下载上手",
      "nav.bilibili": "B站主页",
      "nav.downloadNow": "立即下载",
      "nav.toggleAria": "展开导航菜单",
      "lang.switchAria": "切换语言",

      "hero.emblemTitle": "流放助手",
      "hero.emblemAlt": "流放助手纹章",
      "hero.titleLine1": "繁琐交给助手",
      "hero.titleLine2": "乐趣留给自己",
      "hero.subtitle": "为《流放之路》玩家打造的桌面效率工具箱，源码可用、个人免费、禁止商用，支持国服与国际服。",
      "hero.ctaDownload": "立即下载",
      "hero.ctaGithub": "GitHub 源码",
      "hero.scrollCueAria": "向下探索核心功能",

      "stats.aria": "核心特性概览",
      "stats.modulesNum": "8 类",
      "stats.modulesLabel": "核心功能",
      "stats.realmsNum": "双服",
      "stats.realmsLabel": "国服与国际服",
      "stats.licenseNum": "PolyForm-NC-1.0",
      "stats.licenseLabel": "源码可用 · 个人免费 · 禁止商用",

      "features.kicker": "CORE MODULES",
      "features.title": "一站式瓦尔克拉斯效率工具箱",
      "features.desc": "切换分类，选择带边框的功能查看界面。",
      "features.tablistAria": "核心功能切换",
      "features.viewFull": "查看大图 ↗",

      "features.tab.trade": "市集与查价",
      "features.tab.build": "PoB 构筑",
      "features.tab.rolling": "自动洗词",
      "features.tab.craft": "装备打造",
      "features.tab.runs": "刷图与收益",
      "features.tab.combat": "存取与战斗",
      "features.tab.story": "剧情与玩法",
      "features.tab.tools": "汉化与工具",

      "features.trade.p1Title": "悬停查价",
      "features.trade.p1Desc": "指向物品按快捷键，查询本服官方挂单。可固定词缀，也能自动学习选词习惯。",
      "features.trade.p1Caption": "查价设置与选词习惯",
      "features.trade.p2Title": "资产与底材",
      "features.trade.p2Desc": "国际服仓库估价支持历史对比。双服均可查高价底材、估算改造成本并在本服核价。",
      "features.trade.p3Title": "浮士德市集",
      "features.trade.p3Desc": "按价格区间分段改价，低于设定阈值时自动取出。",
      "features.trade.p3Caption": "浮士德分段改价",

      "features.build.p1Title": "安装与导入",
      "features.build.p1Desc": "安装、更新并启动 PoeCharm 与 PoB，读取官网角色，导出 PoB 代码。",
      "features.build.p1Caption": "PoB 安装与角色导出",
      "features.build.p2Title": "构筑对比",
      "features.build.p2Desc": "导入参考构筑，对比输出与防御，检查抗性、光环和战斗配置。",
      "features.build.p3Title": "换装试算",
      "features.build.p3Desc": "从市集挑选候选装备，试算换装后的提升，再决定是否入手。",

      "features.rolling.p1Title": "异界地图",
      "features.rolling.p1Desc": "设置地图基底、掉落和怪物群大小等条件，用黑白名单筛选词缀。",
      "features.rolling.p1Caption": "地图洗词条件",
      "features.rolling.p2Title": "契约与蓝图",
      "features.rolling.p2Desc": "保存独立预设，按目标条件批量洗词，快捷键启动或全局停止。",
      "features.rolling.p2Caption": "契约蓝图预设",
      "features.rolling.p3Title": "玩法洗词",
      "features.rolling.p3Desc": "悬停保险箱或花园根须启动洗词，命中后原位高亮，缺通货或已腐化时停止。",
      "features.rolling.p3Caption": "玩法洗词设置",

      "features.craft.p1Title": "词缀与插槽",
      "features.craft.p1Desc": "单件或背包批量制作，设置焚界者、灭界者词缀，以及孔数、连孔与孔色。",
      "features.craft.p1Caption": "物品制作条件",
      "features.craft.p2Title": "精华与花园",
      "features.craft.p2Desc": "按目标词缀配置精华和花园工艺，保存预设以便重复使用。",
      "features.craft.p2Caption": "花园工艺预设",
      "features.craft.p3Title": "双服离线模拟",
      "features.craft.p3Desc": "从游戏复制装备导入，模拟工艺并查看属性与 DPS，导出 PoB 或游戏格式文本。",
      "features.craft.p3Caption": "离线模拟器起手底材",

      "features.runs.p1Title": "一键开刷",
      "features.runs.p1Desc": "把入库、喝药、查价与计时组合起来，从主页一起启动。",
      "features.runs.p1Caption": "流放主页与一键开刷",
      "features.runs.p2Title": "地图追踪",
      "features.runs.p2Desc": "按图计时，记录死亡和传送门使用次数。设置单图成本，入库时归集掉落。",
      "features.runs.p2Caption": "刷图追踪与成本设置",
      "features.runs.p3Title": "收益复盘",
      "features.runs.p3Desc": "比较毛收益、净收益与时薪，按地图和日期筛选历史战绩，导出 CSV。",
      "features.runs.p3Caption": "历史战绩筛选与导出",

      "features.combat.p1Title": "背包入库",
      "features.combat.p1Desc": "划定保留格，设置物品黑名单，按背包布局一键入库。",
      "features.combat.p1Caption": "入库格子与黑名单",
      "features.combat.p2Title": "仓库与君锋镇",
      "features.combat.p2Desc": "按搜索结果取出仓库高亮物品，也能从君锋镇奖励格取件。",
      "features.combat.p2Caption": "仓库与君锋镇取件",
      "features.combat.p3Title": "战斗辅助",
      "features.combat.p3Desc": "配置喝药、自动按键与一键回城，进入安全区自动暂停喝药。",
      "features.combat.p3Caption": "喝药与安全区保护",

      "features.story.p1Title": "十章开荒",
      "features.story.p1Desc": "剧情浮窗随进图自动跳步，分段计时，独立切换路线与技能预设。",
      "features.story.p1Caption": "剧情路线与技能预设",
      "features.story.p2Title": "圣所路线",
      "features.story.p2Desc": "识别房间与楼层地图，根据当前策略规划路线。",
      "features.story.p3Title": "仓库配方",
      "features.story.p3Desc": "从仓库取出混沌配方所需物品。",
      "features.story.p3Caption": "商店配方设置",
      "features.story.p4Title": "搜索正则",
      "features.story.p4Desc": "生成商店、地图和野兽搜索正则。",
      "features.story.p4Caption": "商店搜索正则",

      "features.tools.p1Title": "Steam 国际服汉化",
      "features.tools.p1Desc": "切换简繁中文，备份或还原游戏文件，开启游戏内市集翻译。",
      "features.tools.p1Caption": "Steam 国际服游戏汉化",
      "features.tools.p2Title": "双服与工具站",
      "features.tools.p2Desc": "按服管理账号与赛季，收藏、排序常用攻略和交易站点。",
      "features.tools.p2Caption": "工具站目录",
      "features.tools.p3Title": "速搜与配置",
      "features.tools.p3Desc": "按 Ctrl+K 跳转功能、查找设置或重开向导，配置快捷键与侧栏模块。",
      "features.tools.p3Caption": "速搜与快捷动作",

      "showcase.kicker": "IN-GAME OVERLAY SHOWCASE",
      "showcase.title": "悬停即显，毫秒洞悉市集行情",
      "showcase.desc": "鼠标划过下方经典装备，预览游戏内浮窗联动效果。",
      "showcase.tablistAria": "切换展示物品",
      "showcase.card.magebloodName": "魔血",
      "showcase.card.magebloodSub": "重革腰带 · 传奇",
      "showcase.card.spinebowName": "灾厄断弦",
      "showcase.card.spinebowSub": "脊弓 · 破裂三 T1",
      "showcase.card.awakenedName": "觉醒：多重打击",
      "showcase.card.awakenedSub": "5 级 / 20% 品质",
      "showcase.overlayTitle": "流放助手 · 悬停查价浮窗",

      "changelog.kicker": "RELEASE CHRONICLES",
      "changelog.title": "版本更新历程",
      "changelog.desc": "整理自仓库真实发布日志，点击版本展开详情。",
      "changelog.kind.added": "新增",
      "changelog.kind.improved": "优化",
      "changelog.kind.upgraded": "升级",
      "changelog.kind.fixed": "修复",
      "changelog.kind.hardened": "加固",

      "changelog.v2131.summary": "国际服 /atlaspassives 同步与腐化命运卡优选、PoB 链接兼容、洗图/洗词稳健性增强与多处国际服查价修复",
      "changelog.v2131.i1": "3.30 挑战攻略「刷新异界天赋明细」支持国际服繁体与英文客户端日志解析；腐化命运卡比价优先推荐高供给常见卡并自动跳过无货冷门卡，同步修复中途取消误报无货与旧参考价覆盖无货状态的问题。",
      "changelog.v2131.i2": "PoB 构筑顾问补齐 poe.ninja 角色页与短链兼容，自动识别《流放之路 2》链接与构筑码并给出明确提示，改善分享页失效或受限时的错误说明。",
      "changelog.v2131.i3": "加固自动洗图与物品制作预检重试与剪贴板占锁区分，减少误报通货耗尽，补齐游戏内浮窗「通货页定位」一键纠偏引导；放宽玩法洗词识别引擎预热超时，提升中低配设备首次启动成功率。",
      "changelog.v2131.i4": "修复国际服汉化辅助宝石标点变体、手套怒火基底、古灵「面前」前缀及繁体客户端已捕获野兽查价识别问题；修复战斗辅助与 Boss 利润偶发异常、Steam 目录探测报错，并优化未选区服/仓库缺失/直传被拒提示。",

      "changelog.v2130.summary": "3.30 异界 150 点一键刷新与波次联动、高价底材接入仓库估价、国际服限流切节点提示与做装/洗图稳健性升级",
      "changelog.v2130.i1": "3.30 挑战攻略新增一键刷新 /atlaspassives 异界天赋明细、常驻点数监听与按服持久化，并将 #33 异界点数与 6 组贤主之邀自动叠加进对应刷图波次，大幅减少重复刷图与洗盘。",
      "changelog.v2130.i2": "仓库资产正式接入高价底材估值与国服待核价底材高亮筛选，并支持表格内点击物品名一键复制；双服众包行情同步打通 PoB 宝石/暗金 0ms 估价、做装底材成本及 5 类标准品核价覆盖。",
      "changelog.v2130.i3": "全模块补强国际服市集限流防护与长滑窗拦截，自动区分出口 IP 限流（提示切换加速器/代理节点）与账号限流并转为易读分钟倒计时。",
      "changelog.v2130.i4": "物品制作升级共享自适应时序与 4 阶段读取恢复，纯关键词做装温和放行第三方未收录词缀；混沌石洗图改为按需预检重铸/点金石，耗尽不阻断稀有图洗练；国际服第三方汉化支持非中英槽位探测并严密排除 PoE2 目录。",
      "changelog.v2130.i5": "修复查价浮窗状态同步竞态与自愈回包覆写、首页一键收工误报失败、洗图粘光标及顶栏动画重绘与热重载单例清理问题；新增未匹配词缀与运行期报错自动脱敏上报。",

      "changelog.v2120.summary": "浮士德背包批量上架、野兽行情与正则联动、应用更新双通道与 Boss 利润/挑战攻略优化",
      "changelog.v2120.i1": "浮士德商人商店新增「批量上架」标签页与游戏内悬浮快捷按钮，一键扫描背包待售物品并秒出本地参考价；支持自动估价（可配倍率、起勾与切 D 阈值）与固定价模式，高价值暗金/重宝默认警示不勾，上架逐件回读校验并在满页时安全停机保留余项。",
      "changelog.v2120.i2": "「行情」页新增「野兽行情」板块，支持双服野兽参考价浏览、热门野兽一键补齐、勾选批量核价（含限流倒计时与随时取消）及直达官方市集；内置最低价筛选与猎魔笔记包含/排除双模式正则生成，支持一键复制或同步至「正则 → 野兽」页。",
      "changelog.v2120.i3": "系统设置「应用更新」新增「稳定版 / 测试版」双通道切换，开启测试版可在顶栏与更新页显示克制的 Beta 标识，切回稳定版后保留当前版本并在下一个更高正式版发布时平滑合流。",
      "changelog.v2120.i4": "接入双服共享众包价格库并扩充标准品物价覆盖；Boss 利润实价核查新增进度条、限流倒计时与取消按钮并跳过浮士德已定价通货/碎片；3.30 挑战攻略区分刷图波次与特定图/首领并按异界盘相似度排序减少洗点；打磨侧边栏滚动提示与顶栏图钉置顶图标。",
      "changelog.v2120.i5": "修复 Boss 利润连续核查遇限流静默卡死及冷启动缺 D:C 汇率污染神圣石估价的问题；修复浮士德批量上架管理员提权漏注册、浮窗异常不显示及国际服未预热估价偏差；加固野兽行情外链校验与国服标准品上报过滤。",

      "changelog.v2110.summary": "3.30 40 挑战攻略与一键核价、查价物品来源伴随侧翼窗、国际服第三方汉化兼容与魔物园一键全丢",
      "changelog.v2110.i1": "全新上线 3.30 40 挑战攻略页，支持双服官网进度与 /atlaspassives 异界天赋日志同步、分波次路线与天赋盘联动，并内置本服按需核价、6 组贤主缺图查价与一键直传藏身处。",
      "changelog.v2110.i2": "悬停查价接入全量离线物品来源索引（对齐国服官译并含命运卡中文兑换），采用独立零焦点伴随侧翼窗彻底消除展开闪动，支持一键联动 Boss 利润计算器。",
      "changelog.v2110.i3": "国际服全面兼容第三方汉化（双层只读词库识别与简繁双语适配，纯英文零影响）；魔物园自动取件新增「一键全丢」模式并加固 60fps 封印时序与空白页检测。",
      "changelog.v2110.i4": "行情页 Boss 利润计算器与高价改造词缀组合全量接入真实物品图标并升级宽屏双栏独立滚动；国际服剧情技能优先中文展示与双语检索；自动喝药升级末端触发、弹窗内 5 槽画布手动对齐与按服持久化。",
      "changelog.v2110.i5": "根治查价浮窗黑屏空白与连查通货串台并支持 3.30 雾隐物品双服查价；建立 PoB 构筑顾问三层权威机制判定修复 CI 与隐性基石误判；优化云端规则热更代理重试与玩法洗词异常提示。",

      "changelog.v2101.summary": "取消做装与玩法洗词次数上限、自动喝药视觉自动对齐、查价解析超时与洗图读取稳定性修复",
      "changelog.v2101.i1": "取消制作物品、自动洗图与玩法洗词的硬性操作次数上限，并补齐制作物品连续操作后文本无变化的安全停机兜底，长循环洗词不再中途被次数上限打断。",
      "changelog.v2101.i2": "5 槽自动喝药正式接入进度条视觉自动对齐，修复校准预览底边越界与手动框选外框拉伸问题，手动框选后同步刷新窗口坐标并自动微贴合。",
      "changelog.v2101.i3": "优化国际服汉化查价词缀近似索引预构建并跳过非词缀行无效扫描，修复部分低主频设备首次悬停查价解析超时的问题。",
      "changelog.v2101.i4": "修复自动洗图复制当前目标失败重试短路与剪贴板瞬态竞争问题，增加剪贴板存活探针防止误报通货耗尽，并细化相关诊断错误码归因。",

      "changelog.v2100.summary": "3.30 异界天赋盘与实时丝线配套、Boss 利润计算器、5 槽视觉自动喝药与全量 PoE 原生浮窗升级",
      "changelog.v2100.i1": "新增 3.30 异界天赋规划向导与高清画布，覆盖全部 38 项机制与 23 套主流及终局策略，支持自动求最短路径、联动本服实时行情择优变体掉落、生成刷图配套卡片（实时丝线推荐与单图成本）及游戏内只读原生浮窗对照点盘。",
      "changelog.v2100.i2": "「高价底材」升级为「行情」页并新增 Boss 利润计算器（覆盖 24 组 / 36 个终局与 T17 变体实时测算、D/h 对比与盲盒一键核价）；新增 5 槽药剂进度条视觉自动喝药（支持一键自动对齐）与安全区静默跳过回城。",
      "changelog.v2100.i3": "完成刷图计时、剧情攻略、制作状态及 8 组信息反馈与悬浮按钮在内的全量游戏内浮窗 PoE 原生风格改造；悬停查价新增 0ms 本地参考价、负值词缀筛选与繁体中文全链路支持。",
      "changelog.v2100.i4": "窗口相对坐标自适应推广至做装、洗图、浮士德与背包全链路并校准 12×12 仓库网格；做装词缀 T 级与物等对齐编年史；玩法洗词大幅提速并增强多卡同屏选卡；PoB 支持双模式单目录兼容、大包停滞超时修复与多图腾/分阶段诊断。",
      "changelog.v2100.i5": "国际服市集翻译彻底消除周期性 PowerShell 轮询降耗；修复一键入库自适应速度棘轮漂移与多项查价/PoB 边界问题；精简首页与今日刷图顶栏，平滑下线过期 S30 海图模块，主应用协议切换为 PolyForm-NC-1.0。",

      "changelog.v291.summary": "玩法洗词高分屏防误触与多地形识别提速修复、地图追踪计时统一收口及国服 3.30 地图双文案兼容",
      "changelog.v291.i1": "玩法洗词加固高分屏与自动延迟下的通货点击及悬停唤起时序，修复点击过快误触角色移动，并强化急停与失焦防卡键保护。",
      "changelog.v291.i2": "修复玩法洗词在暗色调地图下的粘连丢卡、反复全图回退与识别超时问题，显著提升启动及连续洗词速度；同步修复亮白雪地与暗树根背景下的魔法/未鉴定/稀有卡片截断、粘连误判与假字符干扰。",
      "changelog.v291.i3": "取消单独的刷图计时暂停开关，统一由「地图追踪」控制计时与掉落记录；全局急停不再误暂停计时，隐藏浮窗不影响后台统计，老配置升级后自动平滑恢复。",
      "changelog.v291.i4": "补齐国服 3.30 官方地图词缀 4 组双文案兼容（含「怪物生命总增 / 怪物的生命总增」等）并优化对应仓库过滤正则，杜绝洗图黑白名单漏判。",

      "changelog.v290.summary": "查价浮窗原生风格重塑、魔物园自动取件、浮士德改价浮窗、做装性价比模式与全自动自适应时序",
      "changelog.v290.i1": "市集查价浮窗全面重塑为游戏原生风格，价格与奇术之尘改用图标展示、挂单详情分组并还原原生 Alt 样式；支持全局及四大核心浮窗自定义字号倍率，独立操作悬浮按钮同步换装原生风格。",
      "changelog.v290.i2": "新增魔物园猎魔笔记自动封印取件、浮士德商人面板识别与游戏内改价浮窗、改造/点金智能崇高石选项、国际服一键重置英文原版与第三方补丁残留精准诊断。",
      "changelog.v290.i3": "做装规划器新增性价比模式、低物等底材断点比价与预设持久化，并补齐重铸台独占垫词、花园同类倾向、抗性互换与野兽真实价源；PoB 构筑诊断新增召唤物生存体检；全自动操作全面接入自适应时序。",
      "changelog.v290.i4": "商店配方合入存取取件、侧边栏取消分区并支持拖拽排序、界面模板入口全局统一、国服资产出售建议与剧情浮窗聚焦优化；修复守望之眼寻优偏差、3.30 灌注负面辅助导出、未鉴定带前缀装备占位、仓库多格取件跳过与玩法洗词误中止等问题。",

      "changelog.v280.summary": "3.30 做装最优路径与君锋镇重铸台、视觉判空一键入库、Win32 常驻探针去卡顿与多模块体验修复",
      "changelog.v280.i1": "做装规划器全面升级 3.30 精确最优路径试算，新增君锋镇重铸台双模式、目标词缀匹配池与官方市集联动估价（AND + COUNT）及耗材覆盖价偏离提醒。",
      "changelog.v280.i2": "一键入库新增视觉判空模式并支持 3.30「内脏」2×2 占位；首页新增词缀与画面修改兼容性只读检测；支持国际服新版本兼容探测、首次启动区服确认与热键一键切换安全键。",
      "changelog.v280.i3": "游戏进程与 Client.txt 探测迁入轻量常驻 Win32 探针并移除浮窗全局鼠标钩子，彻底消除长时间运行卡顿；细分 14 类查价异常引导、地图 18 条跨阶词缀双档展示、仓库 OCR 提速与 PoB 永恒珠宝预解压 LUT 加速。",
      "changelog.v280.i4": "修复 PoB 永恒珠宝抄作业重算偏差与 27 个转化基石黑名单、国际服同名底材多维消歧、价格补丁比较符尾缀（如 =<1C）、玩法洗词透底漏检、刷图记录原子落盘及做装规划器多项边界问题。",

      "changelog.v270.summary": "PoB 在线云端计算与 3.30 佣兵 BD、国际服官网版内置汉化、极速查价浮窗与高权限热键加固",
      "changelog.v270.i1": "PoB 构筑顾问新增在线云端计算模式（无需安装本机 PoB），全链路适配 3.30 佣兵主力输出 BD，并接入构筑健康评分、换装风险提示与市集排序免重扫。",
      "changelog.v270.i2": "正式支持国际服官网独立版内置汉化与一键还原，目录支持官网版 / Steam 版切换与独立记忆（市集翻译暂仅支持 Steam 版）。",
      "changelog.v270.i3": "悬停查价重构为按键即刻弹窗并支持随时切查，新增挂单词缀悬停预览、传奇奇术之尘估算与一键进藏身处，接入国服价格库快照并优化高价改造词缀三列排序。",
      "changelog.v270.i4": "接入高权限原生热键桥接、急停直连与一键入库后台预热；补齐 3.30 地图「仅限稀有」等详细词缀头解析并修复做装续做通货回滚；优化玩法洗词 4K 悬浮体验与实用工具站 QQ 群入口。",

      "changelog.v264.summary": "国服自动价格库与全自动 D:C 汇率、免重登内置市集窗口与全站交互精简",
      "changelog.v264.i1": "接入统一国服价格库与全自动 D:C 汇率获取，打通查价、刷图收益、仓库资产、做装模拟、浮士德、高价底材与 PoB 成本估算，并为国服开放仓库资产统计与一键查实价。",
      "changelog.v264.i2": "修复高价底材国服核价无挂单问题并新增共享登录态内置官方市集窗口（点击直达不再跳登录页）；修复国服地图与蓝图词缀英文残留并支持存量自动自愈；修复主窗口圆角裁剪、深浅色底色与最大化/全屏态同步。",
      "changelog.v264.i3": "玩法洗词升级保留最近 10 次识别回显；制作页重构必选/挑选词缀双栏面板；存取页新增快捷重校准背包网格入口；全站接入 14 处高清中文实机校准示例与灯箱大图并精简多处冗余按钮与弹窗。",

      "changelog.v263.summary": "修复正式安装包开启国际服市集翻译误报错与发版冒烟校验加固",
      "changelog.v263.i1": "修正正式安装包下内置市集词库完整性校验逻辑，彻底解决 Steam 国际服开启「市集翻译」必报「校验期间市集组件或词库发生变化，请重新启用」且开关回退的问题。",
      "changelog.v263.i2": "实机确认 Steam 国际服 3.30.0f 兼容匹配，并将安装版市集翻译启用校验纳入发版冒烟门禁。",

      "changelog.v262.summary": "PoB 构筑诊断与抄作业路线升级、13 页界面焕新与运行期静默版本检测",
      "changelog.v262.i1": "全面重构 PoB 构筑诊断与换装优化：支持 poe.ninja / pobb.in 等链接直导与 3.30 适配、多技能联合输出与高阶体检、每 D 性价比排序与低成本自改、守望之眼三相与珠宝市集试算，以及参考 PoB 三步走抄作业路线。",
      "changelog.v262.i2": "统一全站骨架并打磨 13 个核心页面布局与操作动线，补齐 175 个做装材料真实图标；首次启动精简为单步区服确认，支持游戏窗口比例自动定位与可视化框选示意。",
      "changelog.v262.i3": "运行期静默版本检测：定时及切回窗口时后台检测更新，仅在顶栏轻量提示，绝不偷跑下载或抢占游戏焦点。",
      "changelog.v262.i4": "修复传奇已捕获野兽查价、价格补丁尾缀导致洗图通货预检误拦、查价悬浮窗焦点恢复与刷图战绩分页越界，加固玩法洗词校验并细化云电脑/虚拟盘汉化诊断。",

      "changelog.v261.summary": "窗口检测加固、全局热键自愈与冲突管理、词缀联想与一键入库修复",
      "changelog.v261.i1": "等待游戏连接时每 8 秒自动检测。快捷键设置会高亮冲突，支持一键清空。",
      "changelog.v261.i2": "切屏或休眠唤醒后自动重试注册热键。改进窗口检测、区服错配提示与一键入库的网格对齐和光标停靠。",
      "changelog.v261.i3": "解决先开助手再开游戏时的窗口缓存问题，以及国际服汉化环境下做装模拟词缀联想卡死或崩溃的问题。",

      "changelog.v260.summary": "十章开荒攻略与自动跳步、玩法洗词提速与 PoB 光环配置",
      "changelog.v260.i1": "全面升级开荒剧情助手：内置默认十章攻略与三套开荒技能预设，支持 Client.txt 进图自动跳步、十章分段计时与浮窗语义高亮。",
      "changelog.v260.i2": "玩法洗词精简交互并大幅提速：取消常驻悬浮按钮与后台全屏监控、消除光标闪动，增强战斗光影抗干扰、多帧缺通货复核与失败留证。",
      "changelog.v260.i3": "PoB 构筑诊断加入独立光环与战斗配置面板。",
      "changelog.v260.i4": "移除强辅技能石推荐，完善自动洗图网格防错预览、国服永久区 D:C 比与双服市集词缀匹配。",

      "changelog.v250.summary": "地图玩法自动洗词、高价底材榜与 PoB 诊断改版",
      "changelog.v250.i1": "保险箱与花园根须全屏识别卡片、悬浮一键洗词及命中词缀原位高亮。",
      "changelog.v250.i2": "双服高价装备底材与改造词缀速查，方便刷图拾取与做装选材。",
      "changelog.v250.i3": "改版 PoB 构筑诊断并联动市集寻装，优化一键入库启动速度与查价稳定性。",

      "changelog.v240.summary": "手动作装模拟器全面重塑与云端规则热更升级",
      "changelog.v240.i1": "手动作装模拟器支持游戏内 Ctrl+C 双向导入、实时属性与 DPS 计算及完整工艺还原。",
      "changelog.v240.i2": "兼容词缀补丁装饰符清洗，常用识别规则接入云端零重启热更新。",
      "changelog.v240.i3": "增强国际服汉化查价的忆境底材与重名传奇识别准确度。",

      "changelog.v230.summary": "本地 PoB 构筑提升顾问、规则热更新与一键开刷",
      "changelog.v230.i1": "本地 PoB 构筑提升顾问，支持宝石、涂油、天赋与市集换装性价比推荐。",
      "changelog.v230.i2": "推出云端分析规则热更新与查价选词习惯自动学习。",
      "changelog.v230.i3": "首页一键开刷启动台、全局快捷命令面板与 3 步新手向导。",

      "changelog.v220.summary": "国际服仓库资产统计与浮士德低价自动取出",
      "changelog.v220.i1": "国际服接入 poe.ninja 行情一键盘点仓库资产，支持 D/C 切换与历史对比。",
      "changelog.v220.i2": "浮士德改价新增低价阈值自动取出与连续无缝分段降价。",
      "changelog.v220.i3": "大幅精简安装包体积并升级本地配置容错保护。",

      "changelog.v200.summary": "双服切换、Steam 国际服汉化与安全区暂停",
      "changelog.v200.i1": "正式引入国服 / 国际服双服切换，账号与赛季按服保存。",
      "changelog.v200.i2": "支持 Steam 国际服一键简繁汉化、自动备份还原与游戏内市集翻译。",
      "changelog.v200.i3": "默认普通权限运行，战斗辅助新增城镇与藏身处安全区自动暂停。",

      "faq.kicker": "FAQ",
      "faq.title": "常见问题",
      "faq.desc": "关于安装放行、双服边界与隐私安全的解答。",
      "faq.q1": "为什么首次安装会弹出 Windows SmartScreen 蓝色提示？",
      "faq.q2": "国际服支持哪些功能？游戏汉化支持非 Steam 客户端吗？",
      "faq.q3": "切换国服和国际服后，哪些配置会保留？",
      "faq.q4": "换屏、改分辨率或调缩放后点歪了怎么办？",
      "faq.q5": "账号凭证会上传吗？查价会代发私聊或代买吗？",
      "faq.q6": "游戏小更新后需要重装软件吗？",

      "download.kicker": "DOWNLOAD & QUICK START",
      "download.title": "繁琐交给助手，乐趣留给自己",
      "download.desc": "Windows 10/11 64 位单包内置运行环境，支持窗口化与无边框窗口。",
      "download.step1Title": "下载安装",
      "download.step1Desc": "内置全部依赖，无需额外装环境",
      "download.step2Title": "窗口化游戏",
      "download.step2Desc": "支持 1080p–4K、多屏与系统缩放",
      "download.step3Title": "选择区服",
      "download.step3Desc": "账号与赛季按服保存，急停 Alt+3",
      "download.step4Title": "按需校准",
      "download.step4Desc": "用到哪个模块再引导框选对应区域",
      "download.vaultAppName": "流放助手",
      "download.vaultNote": "首次运行若遇 Windows SmartScreen 蓝色提示，请核对校验值后点击「更多信息 → 仍要运行」。",
      "download.vaultGuide": "查看说明 →",
      "download.cnbBtn": "国内直连下载（CNB）",
      "download.githubBtn": "GitHub Releases",
      "download.copyBtn": "复制 SHA-256 校验命令",
      "download.copiedBtn": "已复制",
      "download.copiedToast": "SHA-256 校验命令已复制",
      "download.copyFallbackToast": "请手动选中命令行复制",

      "footer.github": "GitHub 源码",
      "footer.cnb": "CNB 镜像发布页",
      "footer.bilibili": "B站主页 · 视频教程",
      "footer.license": "PolyForm-NC-1.0 协议",
      "footer.disclaimer":
        "© 2026 流放助手 · 自用工具站（poetool.cn）· 源码可用 · 个人免费 · 禁止商用（PolyForm-NC-1.0，商业用途须另获授权）。本网站为纯静态个人非交互式工具介绍页，与 Grinding Gear Games、腾讯及《流放之路》官方运营方无隶属关系。部分效率功能涉及键鼠交互，请自行遵守对应游戏服务条款。",
      "footer.filingAria": "网站备案信息",

      "lightbox.aria": "界面大图预览",
      "lightbox.closeAria": "关闭大图预览",
      "lightbox.scaleAria": "原始尺寸",
      "backToTop.aria": "返回顶部"
    }),

    en: Object.freeze({
      "meta.title": "Exile Helper (poetool.cn) — Path of Exile Companion Toolkit",
      "meta.description":
        "Exile Helper (poetool.cn) is a source-available Path of Exile desktop companion toolkit (PolyForm-NC-1.0, free for non-commercial use) for Global & CN servers, featuring hover price check, Path of Building diagnostics, map & mechanic rolling, crafting simulator, campaign overlay, and Steam Global Chinese localization.",

      "brand.aria": "Exile Helper poetool.cn",
      "brand.logoAlt": "Exile Helper Logo",
      "brand.title": "Exile Helper",
      "nav.aria": "Main navigation",
      "nav.features": "Features",
      "nav.showcase": "Showcase",
      "nav.changelog": "Changelog",
      "nav.faq": "FAQ",
      "nav.download": "Download",
      "nav.bilibili": "Bilibili",
      "nav.downloadNow": "Download",
      "nav.toggleAria": "Toggle navigation menu",
      "lang.switchAria": "Switch language",

      "hero.emblemTitle": "Exile Helper",
      "hero.emblemAlt": "Exile Helper Emblem",
      "hero.titleLine1": "Leave the Grind Behind,",
      "hero.titleLine2": "Keep the Fun for Yourself",
      "hero.subtitle":
        "A desktop companion toolkit built for Path of Exile players across Global and CN servers — source-available and free for non-commercial use.",
      "hero.ctaDownload": "Download Now",
      "hero.ctaGithub": "GitHub Source",
      "hero.scrollCueAria": "Scroll down to explore core features",

      "stats.aria": "Core highlights",
      "stats.modulesNum": "8 Suites",
      "stats.modulesLabel": "Core Modules",
      "stats.realmsNum": "Dual-Realm",
      "stats.realmsLabel": "Global & CN Servers",
      "stats.licenseNum": "PolyForm-NC-1.0",
      "stats.licenseLabel": "Source-Available · Free for Non-Commercial Use",

      "features.kicker": "CORE MODULES",
      "features.title": "All-in-One Wraeclast Companion Toolkit",
      "features.desc": "Switch categories and pick any bordered feature to preview its interface.",
      "features.tablistAria": "Core module categories",
      "features.viewFull": "View full ↗",

      "features.tab.trade": "Trade & Pricing",
      "features.tab.build": "PoB Builds",
      "features.tab.rolling": "Auto Rolling",
      "features.tab.craft": "Crafting",
      "features.tab.runs": "Maps & Profit",
      "features.tab.combat": "Stash & Combat",
      "features.tab.story": "Acts & Mechanics",
      "features.tab.tools": "Patch & Tools",

      "features.trade.p1Title": "Hover Price Check",
      "features.trade.p1Desc":
        "Hover an item and press your hotkey to query live official trade listings. Pin key modifiers or let it learn your filter habits automatically.",
      "features.trade.p1Caption": "Price Check Settings & Mod Habits",
      "features.trade.p2Title": "Stash & High-Value Bases",
      "features.trade.p2Desc":
        "Track Global stash valuation with historical snapshots. Browse lucrative bases, estimate Orb of Alteration costs, and price-check on either realm.",
      "features.trade.p3Title": "Faustus Market",
      "features.trade.p3Desc":
        "Reprice Faustus listings across custom price tiers and automatically pull items below your threshold.",
      "features.trade.p3Caption": "Faustus Tiered Repricing",

      "features.build.p1Title": "Setup & Character Import",
      "features.build.p1Desc":
        "Install, update, and launch PoeCharm or Path of Building, fetch official character profiles, and export PoB codes.",
      "features.build.p1Caption": "PoB Setup & Character Export",
      "features.build.p2Title": "Build Comparison",
      "features.build.p2Desc":
        "Import a reference build to compare DPS and defenses, and audit resistances, auras, and combat configuration.",
      "features.build.p3Title": "Upgrade Simulator",
      "features.build.p3Desc":
        "Pick candidate gear straight from trade and simulate exact DPS or EHP gains before spending currency.",

      "features.rolling.p1Title": "Atlas Maps",
      "features.rolling.p1Desc":
        "Configure map base, quantity, and pack size thresholds, and filter map mods with whitelist and blacklist rules.",
      "features.rolling.p1Caption": "Map Rolling Filters",
      "features.rolling.p2Title": "Contracts & Blueprints",
      "features.rolling.p2Desc":
        "Save dedicated presets for Heist rolling, batch-roll to target conditions, and trigger or emergency-stop via hotkeys.",
      "features.rolling.p2Caption": "Contract & Blueprint Presets",
      "features.rolling.p3Title": "In-Map Mechanic Rolling",
      "features.rolling.p3Desc":
        "Hover Strongboxes or Harvest crops to roll automatically, highlighting hits in place and stopping when out of currency or corrupted.",
      "features.rolling.p3Caption": "Mechanic Rolling Setup",

      "features.craft.p1Title": "Affixes & Sockets",
      "features.craft.p1Desc":
        "Craft single items or inventory batches, targeting Searing Exarch and Eater of Worlds implicits, sockets, links, and socket colors.",
      "features.craft.p1Caption": "Item Crafting Conditions",
      "features.craft.p2Title": "Essences & Harvest",
      "features.craft.p2Desc":
        "Configure Essence and Harvest craft targets by affix and save reusable presets for repeat sessions.",
      "features.craft.p2Caption": "Harvest Crafting Presets",
      "features.craft.p3Title": "Offline Crafting Simulator",
      "features.craft.p3Desc":
        "Copy items straight from the game, simulate crafting steps with live stats and DPS, and export to PoB or in-game item text.",
      "features.craft.p3Caption": "Offline Simulator Starting Base",

      "features.runs.p1Title": "One-Click Mapping",
      "features.runs.p1Desc":
        "Combine stash dumping, flasks, price checking, and map timing into a single launch from the home dashboard.",
      "features.runs.p1Caption": "Home Dashboard & One-Click Start",
      "features.runs.p2Title": "Map Tracker",
      "features.runs.p2Desc":
        "Time every map, log deaths and portals used, configure per-map investment cost, and aggregate loot on stash dump.",
      "features.runs.p2Caption": "Map Tracker & Cost Setup",
      "features.runs.p3Title": "Profit Analytics",
      "features.runs.p3Desc":
        "Compare gross loot, net profit, and Divine/hour across maps and dates, with one-click CSV export.",
      "features.runs.p3Caption": "Run History Filters & CSV Export",

      "features.combat.p1Title": "Inventory Dumping",
      "features.combat.p1Desc":
        "Mark protected slots and item blacklists, then dump loot into your Stash following your exact inventory layout.",
      "features.combat.p1Caption": "Protected Slots & Dump Blacklist",
      "features.combat.p2Title": "Stash & Kingsmarch",
      "features.combat.p2Desc":
        "Withdraw highlighted items from Stash search results or collect rewards from Kingsmarch slots.",
      "features.combat.p2Caption": "Stash & Kingsmarch Pickup",
      "features.combat.p3Title": "Combat Assist",
      "features.combat.p3Desc":
        "Configure flasks, automated skills, and quick portal hotkeys with automatic safe-zone pause in towns and hideouts.",
      "features.combat.p3Caption": "Flasks & Safe-Zone Protection",

      "features.story.p1Title": "10-Act Campaign",
      "features.story.p1Desc":
        "Leveling overlay auto-advances on zone entry, tracks split timers, and switches route or gem presets independently.",
      "features.story.p1Caption": "Campaign Route & Gem Presets",
      "features.story.p2Title": "Sanctum Planner",
      "features.story.p2Desc":
        "Recognizes Sanctum rooms and floor layouts to chart the optimal path for your current strategy.",
      "features.story.p3Title": "Chaos Recipe",
      "features.story.p3Desc":
        "Pull full Chaos Orb vendor recipe sets directly from your Stash tabs.",
      "features.story.p3Caption": "Vendor Recipe Setup",
      "features.story.p4Title": "Regex Generator",
      "features.story.p4Desc":
        "Generate search regex strings for vendors, Atlas maps, and Bestiary.",
      "features.story.p4Caption": "Vendor Search Regex",

      "features.tools.p1Title": "Steam Global Chinese Patch",
      "features.tools.p1Desc":
        "Switch between Simplified and Traditional Chinese, back up or restore game files, and enable in-game trade translation.",
      "features.tools.p1Caption": "Steam Global Chinese Localization",
      "features.tools.p2Title": "Dual-Realm & Web Directory",
      "features.tools.p2Desc":
        "Manage separate accounts and leagues per realm, and bookmark or sort your favorite guides and trade sites.",
      "features.tools.p2Caption": "Community Tool Directory",
      "features.tools.p3Title": "Quick Search & Settings",
      "features.tools.p3Desc":
        "Press Ctrl+K to jump to any module, find settings, reopen onboarding, or customize hotkeys and sidebar layout.",
      "features.tools.p3Caption": "Quick Search & Actions",

      "showcase.kicker": "IN-GAME OVERLAY SHOWCASE",
      "showcase.title": "Hover to Reveal Live Market Value in Milliseconds",
      "showcase.desc": "Hover over the iconic items below to preview the in-game Price Check overlay.",
      "showcase.tablistAria": "Select showcase item",
      "showcase.card.magebloodName": "Mageblood",
      "showcase.card.magebloodSub": "Heavy Belt · Unique",
      "showcase.card.spinebowName": "Bane String",
      "showcase.card.spinebowSub": "Spine Bow · Fractured Triple T1",
      "showcase.card.awakenedName": "Awakened Multistrike",
      "showcase.card.awakenedSub": "Level 5 / 20% Quality",
      "showcase.overlayTitle": "Exile Helper · Price Check Overlay",

      "changelog.kicker": "RELEASE CHRONICLES",
      "changelog.title": "Release Changelog",
      "changelog.desc": "Curated directly from repository release notes. Click any version to expand.",
      "changelog.kind.added": "Added",
      "changelog.kind.improved": "Improved",
      "changelog.kind.upgraded": "Upgraded",
      "changelog.kind.fixed": "Fixed",
      "changelog.kind.hardened": "Hardened",

      "changelog.v2131.summary": "Global /atlaspassives sync & corrupted div-card ranking, PoB link compatibility, map/mechanic rolling stability, and Global Price Check fixes",
      "changelog.v2131.i1": "Added Traditional Chinese and English client log parsing for /atlaspassives in the 3.30 Challenge Guide; prioritized high-supply common corrupted divination cards while skipping zero-listing cards, and fixed false all-empty banners on cancel or stale reference prices overriding out-of-stock results.",
      "changelog.v2131.i2": "Expanded poe.ninja character page and short-link support in PoB Advisor, added clear detection for Path of Exile 2 links and build codes, and improved messages when external share links fail or are blocked.",
      "changelog.v2131.i3": "Hardened preflight retries and distinguished empty currency slots from transient clipboard locks during crafting and map rolling, completed the in-game overlay currency stash-tab correction flow, and relaxed OCR prewarm timeouts for mechanic rolling on slower machines.",
      "changelog.v2131.i4": "Fixed Global localized Price Check matching for CJK punctuation variants on support gems, glove Rage implicits, eldritch Presence prefixes, and Traditional Chinese captured beasts; fixed early-exit errors in Combat Assist and Boss Profit, Steam folder probing, and clearer league/stash/whisper rejection messages.",

      "changelog.v2130.summary": "One-click /atlaspassives refresh & wave overlap for 150 Atlas pts, valuable bases in Stash Valuation, Global rate-limit node-switch hints, and crafting/map-rolling stability upgrades",
      "changelog.v2130.i1": "Added one-click /atlaspassives refresh, persistent per-server progress tracking, and background Atlas point listeners to the 3.30 Challenge Guide, automatically overlapping #33 Atlas objectives and 6 Maven invitations onto mapping waves.",
      "changelog.v2130.i2": "Integrated high-value bases into Stash Valuation with CN pending-verification highlighting and click-to-copy item names; expanded dual-server crowdsourced pricing across PoB gem/unique 0ms quotes, crafting base costs, and 5 new standard-item strategies.",
      "changelog.v2130.i3": "Hardened Global trade rate-limit guards with long-window pacing across Price Check, PoB Trade Advisor, Stash Valuation, and market pricing, distinguishing shared IP/proxy limits (with node-switch guidance) from account limits with readable minute countdowns.",
      "changelog.v2130.i4": "Upgraded Item Crafting with hardened shared adaptive timing, 4-stage read recovery, and graceful handling of unresolved third-party lines in keyword-only crafting; switched Chaos map rolling to on-demand Scouring/Alchemy preflight; expanded Global third-party localization slot detection while strictly excluding PoE 2 directories.",
      "changelog.v2130.i5": "Fixed Price Check overlay sync races and stale self-heal overwrites, Dashboard one-click stop false failure alerts, map-rolling stuck-cursor recovery, title-bar pulse compositing, and HMR runtime cleanup; added redacted diagnostics telemetry for unmatched modifiers and runtime errors.",

      "changelog.v2120.summary": "Faustus batch inventory listing, Bestiary Market & regex sync, dual update channels, and Boss Profit & Challenge route upgrades",
      "changelog.v2120.i1": "Added a Faustus Batch Listing tab and in-game floating trigger that scans inventory items against the local price database with instant reference quotes; supports Auto Pricing (custom multiplier, min-check, and Divine thresholds) and Fixed Pricing, warns on high-value/high-variance uniques, verifies every listed price, and safely pauses with remaining items queued when a merchant page fills up.",
      "changelog.v2120.i2": "Added the Bestiary Market tab to the Market Hub with CN/Global reference prices, popular beast quick-fill, batch live price verification (with rate-limit countdown and cancel), and direct official trade links; includes minimum-value filtering and dual-mode (include / ! exclude) Menagerie regex generation that syncs directly to Regex -> Bestiary.",
      "changelog.v2120.i3": "Added Stable and Beta update channels under System Settings; opting into Beta displays a subtle Beta badge in the title bar and update panel, while switching back to Stable keeps your current build and seamlessly merges on the next higher stable release.",
      "changelog.v2120.i4": "Connected the shared CN/Global crowdsourced price database with broader standard-item coverage; upgraded Boss Profit live verification with progress bar, rate-limit countdown, cancel button, and Faustus currency/fragment de-duplication; refined 3.30 Challenge waves to separate boss/specific maps and minimize Atlas respecs; polished sidebar scroll cues and the title-bar pin icon.",
      "changelog.v2120.i5": "Fixed Boss Profit silent stalls under trade rate limits and cold-start Divine valuation pollution before the D:C rate loads; resolved Faustus elevated-mode action registration, missing overlay error alerts, and Global cold-cache pricing drift; hardened Bestiary Market trade URL validation and CN standard-item reporting filters.",

      "changelog.v2110.summary": "3.30 40-Challenge Guide with live market lookup, Price Check item-source companion wing, Global third-party localization compatibility, and Bestiary one-click drop-all",
      "changelog.v2110.i1": "Launched the standalone 3.30 40-Challenge Guide with dual-server web progress sync, /atlaspassives log parsing, wave-by-wave Atlas Tree linkage, on-demand market pricing, 6-group Maven missing-map checks, and one-click hideout teleport.",
      "changelog.v2110.i2": "Integrated an offline full item-source index into Price Check (with official CN names and Divination Card rewards) displayed in a zero-focus companion side wing that eliminates window flicker and links directly to the Boss Profit Calculator.",
      "changelog.v2110.i3": "Added two-layer read-only compatibility for third-party localization patches on Global realms (Simplified/Traditional bilingual support with zero regression on pure English); added a one-click drop-all mode to Bestiary auto-withdraw with hardened 60fps timing and blank-page detection.",
      "changelog.v2110.i4": "Equipped the Boss Profit Calculator and High-Value Alteration Combos with real item icons and dual-pane independent scrolling; unified Global Campaign skill gems to Chinese-first display with bilingual search; upgraded auto-flask to end-of-bar triggering, in-dialog 5-slot canvas alignment, and per-server persistence.",
      "changelog.v2110.i5": "Eliminated Price Check overlay blank frames and currency cross-talk while adding 3.30 Enshrouded item support; established 3-layer authoritative build mechanics in PoB Advisor for CI and hidden keystones; improved analysis-rule update retries and Mechanic Roller error diagnostics.",

      "changelog.v2101.summary": "Removed crafting & mechanic-rolling iteration caps, visual auto-flask alignment, Price Check timeout fix, and Map Rolling read stability",
      "changelog.v2101.i1": "Removed hard iteration limits across Item Crafting, Map Rolling, and Mechanic Rolling while adding a consecutive-unchanged safety stop for Item Crafting so long crafting runs finish without artificial interruption.",
      "changelog.v2101.i2": "Connected visual auto-alignment for the 5-slot auto-flask bar, fixed calibration preview bottom clipping and manual selection box stretching, and added post-selection window refresh with fine visual snapping.",
      "changelog.v2101.i3": "Prebuilt lightweight approximate stat indexes during dictionary warm-up and skipped non-modifier lines, resolving Price Check parse timeouts on slower CPUs in localized Global mode.",
      "changelog.v2101.i4": "Fixed Map Rolling target-copy retry short-circuiting and transient clipboard races, added a clipboard liveness probe to prevent false currency-depleted stops, and refined diagnostic reason codes.",

      "changelog.v2100.summary": "3.30 Atlas Tree planner with live Thread setups, Boss Profit Calculator, 5-slot visual auto-flask, and full native PoE overlays",
      "changelog.v2100.i1": "Added the 3.30 Atlas Passive Tree wizard and interactive canvas covering all 38 mechanics and 23 endgame strategies, with shortest-path solving, live-market variant drop selection, compact mapping setup cards (live Thread recommendations and per-map cost), and a read-only in-game overlay.",
      "changelog.v2100.i2": "Upgraded High-Value Bases into the Market Hub with a Boss Profit Calculator covering 24 boss groups (36 variants including T17 Nightmare) with D/h comparison and one-click live trade verification; added 5-slot visual flask-bar auto-flask with one-click alignment and safe-zone portal skip.",
      "changelog.v2100.i3": "Completed the native Path of Exile visual redesign and adaptive sizing across all remaining overlays (Map Tracker, Campaign, Crafting status, and 8 feedback/action button overlays); added 0ms local price quotes, negative stat filters, and full Traditional Chinese Price Check parity.",
      "changelog.v2100.i4": "Rolled out window-relative coordinate scaling across Crafting, Map Rolling, Faustus, and Inventory workflows with recalibrated 12x12 stash grids; aligned crafting tiers/iLvls with PoEDB; accelerated multi-card Mechanic Rolling; added dual-mode PoB compatibility, stall-aware downloads, and multi-totem/Skill Part diagnostics.",
      "changelog.v2100.i5": "Eliminated periodic PowerShell polling in Global Trade Translation, fixed Inventory Dumping adaptive speed ratchet drift and Price Check/PoB edge cases, streamlined the Home and Map Tracker headers, cleanly retired the expired S30 puzzle module, and switched the main app license to PolyForm-NC-1.0.",

      "changelog.v291.summary": "HiDPI mechanic-rolling safeguards, multi-terrain OCR speedup, unified Map Tracker timing, and CN 3.30 map mod parity",
      "changelog.v291.i1": "Hardened currency click and hover trigger timing under HiDPI scaling and auto-delay in Mechanic Rolling, preventing accidental character movement from rapid clicks and strengthening emergency-stop and focus-loss key-release guards.",
      "changelog.v291.i2": "Fixed card merging, dropped detections, repeated full-screen fallbacks, and OCR timeouts on dark maps for dramatically faster startup and rolling; also resolved Magic, Unidentified, and Rare card clipping and false characters over bright snow or dark root terrain.",
      "changelog.v291.i3": "Removed the standalone map timer pause toggle so Map Tracker serves as the single control for timing and loot tracking; global emergency stop no longer pauses map timers, hiding the overlay keeps background tracking running, and legacy configs migrate cleanly.",
      "changelog.v291.i4": "Added dual-wording compatibility for 4 CN 3.30 official map modifier pairs and tuned stash filter regexes so whitelist and blacklist rolling rules never miss.",

      "changelog.v290.summary": "Native PoE-style Price Check overlay, Bestiary auto-sealing, Faustus repricing overlay, value-mode crafting, and adaptive automation timing",
      "changelog.v290.i1": "Redesigned the Price Check overlay in authentic in-game styling with currency and Thaumaturgic Dust icons, grouped listing details, native Alt-inspect layout, per-overlay font scaling, and matching floating action buttons.",
      "changelog.v290.i2": "Added Menagerie Bestiary auto-sealing pickup, Faustus merchant detection with in-game repricing overlay, smart Exalted Orb option for Alteration/Alchemy rolling, one-click Global English reset, and third-party patch residue diagnostics.",
      "changelog.v290.i3": "Added Value Mode, low-iLvl base breakpoint comparison, and persistent presets to the Crafting Planner alongside Recombinator exclusive blockers, Harvest tag weighting, resistance swaps, and live Bestiary pricing; added minion survivability checks to PoB diagnostics and adaptive timing across automation modules.",
      "changelog.v290.i4": "Merged Chaos Recipe into Stash Pickup, unified drag-and-drop sidebar ordering and template entry points, and refined CN liquidation tips and campaign overlay focus; fixed Watcher's Eye optimization drift, 3.30 infused negative support exports, unidentified prefixed item spacing, multi-cell pickup skips, and mechanic-rolling false aborts.",

      "changelog.v280.summary": "3.30 optimal crafting paths & Kingsmarch Recombinator, visual empty-slot dumping, resident Win32 probe, and stability fixes",
      "changelog.v280.i1": "Upgraded the Crafting Planner for 3.30 exact optimal path calculation with dual-mode Kingsmarch Recombinator support, target affix matching pools, official trade valuation (AND + COUNT), and material price override alerts.",
      "changelog.v280.i2": "Added visual empty-slot detection to Inventory Dumping with 3.30 2×2 organ item footprint support; added read-only mod/visual patch compatibility checks on the home page, Global patch probing, first-run realm confirmation, and one-click safe hotkey switching.",
      "changelog.v280.i3": "Migrated game process and Client.txt monitoring to a lightweight resident Win32 probe and removed the global overlay mouse hook to eliminate long-session stutter; split 14 price-check error guides, added dual-tier display for 18 cross-tier map mods, accelerated Stash OCR, and pre-decompressed PoB Timeless Jewel LUTs.",
      "changelog.v280.i4": "Fixed PoB Timeless Jewel recalculation drift and 27 keystone conversion blacklist entries, Global same-name base disambiguation, price-patch comparator suffixes (e.g. =<1C), transparent mechanic-rolling misses, atomic map-log writes, and Crafting Planner edge cases.",

      "changelog.v270.summary": "Cloud PoB calculation & 3.30 Mercenary builds, standalone Global client localization, instant Price Check popup, and elevated hotkey bridge",
      "changelog.v270.i1": "Added online cloud calculation mode to the PoB Build Advisor (no local PoB required) with full 3.30 Mercenary DPS build support, build health scores, swap risk alerts, and trade re-sorting without re-scanning.",
      "changelog.v270.i2": "Added built-in Chinese localization and one-click restore for the standalone Global client with separate Steam and standalone directory memory (in-game trade translation remains Steam-only).",
      "changelog.v270.i3": "Rebuilt Hover Price Check for instant hotkey popups and rapid item switching, adding hover affix previews on listings, Unique Thaumaturgic Dust estimates, one-click hideout teleport, CN price snapshots, and 3-column Alteration mod sorting.",
      "changelog.v270.i4": "Added an elevated native hotkey bridge, direct emergency-stop wiring, and background warm-up for Inventory Dumping; added 3.30 Rare-only map mod header parsing, crafting resume currency rollback fixes, 4K mechanic-rolling overlay polish, and community links.",

      "changelog.v264.summary": "Automated CN price catalog & live Divine:Chaos ratio, built-in shared-session trade browser, and streamlined UI",
      "changelog.v264.i1": "Integrated a unified CN price catalog with automatic Divine-to-Chaos exchange rates across Price Check, Map Profit, Stash Valuation, Crafting Simulator, Faustus, High-Value Bases, and PoB cost estimation, unlocking CN stash valuation and live checks.",
      "changelog.v264.i2": "Fixed missing CN trade listings for high-value bases and added a built-in official trade window sharing your login session; cleaned lingering English mods in CN map/blueprint lists with auto-healing; fixed window rounded clipping, theme backgrounds, and maximized/fullscreen state sync.",
      "changelog.v264.i3": "Mechanic Rolling now retains the last 10 OCR reads; Crafting split required vs. optional affixes into dual columns; Stash Pickup added quick grid recalibration; added 14 high-resolution calibration examples with lightbox previews and trimmed redundant dialogs.",

      "changelog.v263.summary": "Fixed false integrity error on Steam Global Trade Translation in release installers and strengthened release smoke tests",
      "changelog.v263.i1": "Corrected built-in trade dictionary integrity verification for packaged installers, resolving the false mismatch error that forced Steam Global Trade Translation to toggle back off.",
      "changelog.v263.i2": "Verified compatibility against Steam Global 3.30.0f on live hardware and added packaged Trade Translation verification to the release smoke gate.",

      "changelog.v262.summary": "PoB Build Diagnostics & upgrade roadmap overhaul, 13-page UI refresh, and silent runtime update checks",
      "changelog.v262.i1": "Overhauled PoB diagnostics and gear optimization with direct poe.ninja and pobb.in imports, 3.30 compatibility, multi-skill combined DPS, per-Divine efficiency ranking, low-cost self-crafting suggestions, Watcher's Eye & Jewel trade simulation, and a 3-step reference build roadmap.",
      "changelog.v262.i2": "Unified layout architecture across 13 core pages and added 175 authentic crafting material icons; simplified first launch to a single realm confirmation step with proportional window auto-positioning and visual box calibration guides.",
      "changelog.v262.i3": "Added silent background version checks on schedule and window focus, showing only a subtle header badge without auto-downloading or stealing game focus.",
      "changelog.v262.i4": "Fixed Unique itemized Beast pricing, map currency pre-check false blocks from price-patch suffixes, overlay focus restoration, and run-history pagination bounds; hardened mechanic rolling and cloud-PC/virtual-drive patch diagnostics.",

      "changelog.v261.summary": "Hardened window detection, self-healing global hotkeys & conflict detection, affix autocomplete, and stash dump fixes",
      "changelog.v261.i1": "Polls every 8 seconds while waiting for the game window; hotkey settings now highlight conflicts and support one-click clearing.",
      "changelog.v261.i2": "Automatically re-registers global hotkeys after Alt-Tab or sleep wake; improved window detection, realm mismatch warnings, inventory grid alignment, and cursor parking.",
      "changelog.v261.i3": "Fixed stale window caching when launching Exile Helper before the game, and resolved crafting simulator affix autocomplete freezes under patched Global clients.",

      "changelog.v260.summary": "10-Act campaign guide with auto-advance, faster Mechanic Rolling, and PoB Aura configuration",
      "changelog.v260.i1": "Upgraded the campaign leveling overlay with a built-in 10-Act route, three starter gem presets, Client.txt auto-advance on zone change, per-act split timers, and semantic highlighting.",
      "changelog.v260.i2": "Streamlined and accelerated Mechanic Rolling by removing the persistent floating trigger and full-screen polling, eliminating cursor flicker, improving combat lighting resilience, multi-frame currency verification, and failure snapshots.",
      "changelog.v260.i3": "Added dedicated Aura and Combat Configuration panels to PoB Build Diagnostics.",
      "changelog.v260.i4": "Removed outdated Awakened gem recommendations and refined map-rolling grid previews, CN Standard Divine:Chaos ratios, and cross-realm trade mod matching.",

      "changelog.v250.summary": "Automated in-map mechanic rolling, high-value base rankings, and redesigned PoB Diagnostics",
      "changelog.v250.i1": "Added full-screen Strongbox and Harvest crop card detection, hover one-click rolling, and in-place mod hit highlighting.",
      "changelog.v250.i2": "Added dual-realm high-value base item and Orb of Alteration affix tables for faster looting and crafting base selection.",
      "changelog.v250.i3": "Redesigned PoB Build Diagnostics with direct trade item search and improved Inventory Dumping startup speed and Price Check stability.",

      "changelog.v240.summary": "Rebuilt Manual Crafting Simulator and zero-restart cloud analysis rule hot-updates",
      "changelog.v240.i1": "Rebuilt the Manual Crafting Simulator with two-way in-game Ctrl+C import/export, live item stats & DPS previews, and faithful crafting mechanics.",
      "changelog.v240.i2": "Added mod-patch decorator cleanup and zero-restart cloud hot-updates for item analysis rules.",
      "changelog.v240.i3": "Improved Synthesised base and duplicate-name Unique recognition when price-checking patched Global clients.",

      "changelog.v230.summary": "Local PoB Upgrade Advisor, cloud rule hot-updates, and One-Click Mapping launchpad",
      "changelog.v230.i1": "Introduced the local PoB Build Upgrade Advisor recommending cost-effective gems, anoints, passives, and trade upgrades.",
      "changelog.v230.i2": "Launched signed cloud analysis rule hot-updates and automatic price-check affix selection learning.",
      "changelog.v230.i3": "Added the Home One-Click Mapping launchpad, Ctrl+K command palette, and 3-step onboarding wizard.",

      "changelog.v220.summary": "Global Stash valuation via poe.ninja and Faustus low-price auto-withdrawal",
      "changelog.v220.i1": "Integrated poe.ninja market data for one-click Global Stash valuation with Divine/Chaos toggle and history diffs.",
      "changelog.v220.i2": "Added low-price threshold auto-withdrawal and seamless tiered markdowns for Faustus repricing.",
      "changelog.v220.i3": "Significantly reduced installer size and strengthened local config recovery safeguards.",

      "changelog.v200.summary": "Dual-realm switching, Steam Global Chinese localization, and safe-zone combat pause",
      "changelog.v200.i1": "Introduced Global / CN dual-realm switching with isolated per-realm accounts and leagues.",
      "changelog.v200.i2": "Added one-click Simplified/Traditional Chinese patching, automatic backup/restore, and in-game trade translation for Steam Global.",
      "changelog.v200.i3": "Switched to standard user privileges by default and added automatic flask pause in towns and hideouts.",

      "faq.kicker": "FAQ",
      "faq.title": "Frequently Asked Questions",
      "faq.desc": "Answers on Windows SmartScreen, realm feature boundaries, and privacy.",
      "faq.q1": "Why does Windows SmartScreen show a blue warning on first install?",
      "faq.q2": "Which features work on the Global server? Does localization support non-Steam clients?",
      "faq.q3": "What settings are preserved when switching between Global and CN servers?",
      "faq.q4": "Clicks are misaligned after changing monitors, resolution, or Windows scaling — how do I fix it?",
      "faq.q5": "Are account credentials ever uploaded? Does Price Check auto-whisper or auto-buy?",
      "faq.q6": "Do I need to reinstall after minor Path of Exile patches?",

      "download.kicker": "DOWNLOAD & QUICK START",
      "download.title": "Leave the Grind Behind, Keep the Fun for Yourself",
      "download.desc": "Single 64-bit Windows 10/11 installer with bundled runtime. Supports Windowed and Windowed Fullscreen modes.",
      "download.step1Title": "Download & Install",
      "download.step1Desc": "All dependencies bundled — no extra runtime required",
      "download.step2Title": "Windowed Mode",
      "download.step2Desc": "Supports 1080p–4K, multi-monitor, and DPI scaling",
      "download.step3Title": "Pick Your Realm",
      "download.step3Desc": "Per-realm accounts & leagues, Alt+3 emergency stop",
      "download.step4Title": "Calibrate on Demand",
      "download.step4Desc": "Guided box selection only when you first use a module",
      "download.vaultAppName": "Exile Helper",
      "download.vaultNote": "If Windows SmartScreen appears on first run, verify the SHA-256 hash and click \"More info → Run anyway\".",
      "download.vaultGuide": "Read guide →",
      "download.cnbBtn": "Direct Download (CNB Mirror)",
      "download.githubBtn": "GitHub Releases",
      "download.copyBtn": "Copy SHA-256 Verify Command",
      "download.copiedBtn": "Copied",
      "download.copiedToast": "SHA-256 verification command copied",
      "download.copyFallbackToast": "Please select and copy the command manually",

      "footer.github": "GitHub Source",
      "footer.cnb": "CNB Mirror Releases",
      "footer.bilibili": "Bilibili · Video Guides",
      "footer.license": "PolyForm-NC-1.0 License",
      "footer.disclaimer":
        "© 2026 Exile Helper (poetool.cn) · Source-Available · Free for Non-Commercial Use (PolyForm-NC-1.0; commercial use requires a separate license). This static informational page is not affiliated with Grinding Gear Games, Tencent, or Path of Exile. Some efficiency modules involve keyboard/mouse automation — please follow your server's Terms of Service.",
      "footer.filingAria": "Website filing information",

      "lightbox.aria": "Full-size screenshot preview",
      "lightbox.closeAria": "Close screenshot preview",
      "lightbox.scaleAria": "Toggle original size",
      "backToTop.aria": "Back to top"
    })
  });

  // 含语义标签（code / strong）的 FAQ 回答片段，采用纯 DOM 构建（零 innerHTML）
  const RICH_TEXTS = Object.freeze({
    "zh-CN": Object.freeze({
      "faq.a1": Object.freeze([
        { text: "本软件为源码可用、个人免费的非商用项目（PolyForm-NC-1.0，商业用途须另获授权），尚未购买商业签名证书。请仅从 CNB 官方镜像或 GitHub Releases 下载，并配合同目录 " },
        { tag: "code", text: "SHA256SUMS.txt" },
        { text: " 校验哈希后，点击「更多信息 → 仍要运行」继续安装。" }
      ]),
      "faq.a2": Object.freeze([
        { text: "双服均支持查价、装备打造与离线做装模拟。国际服模拟可导入英文原版和助手汉化后的装备文本。仓库资产估价仅支持国际服，过期赛季功能仅支持国服。" },
        { tag: "strong", text: "游戏汉化与游戏内市集翻译仅支持 Steam 国际服。" }
      ]),
      "faq.a3": Object.freeze([
        { text: "账号、赛季、剧情进度与当前选中的预设按服保存。全局快捷键、战斗配置（含坐标）以及制作、地图、剧情和正则的预设库跨服共享。" }
      ]),
      "faq.a4": Object.freeze([
        { text: "请先确认游戏处于" },
        { tag: "strong", text: "窗口化" },
        { text: "或" },
        { tag: "strong", text: "无边框窗口" },
        { text: "（暂不支持独占全屏），再到「设置 → 自动操作 / 界面识别」重新框选校准对应区域即可。" }
      ]),
      "faq.a5": Object.freeze([
        { text: "不会。登录态与配置仅保存在本机 " },
        { tag: "code", text: "%APPDATA%\\流放助手" },
        { text: "，导出诊断包也会自动脱敏敏感字段；悬停查价仅展示官方挂单与复制私聊文本，绝不代发私聊或代买，且随时可按 " },
        { tag: "code", text: "Alt+3" },
        { text: " 全局急停。" }
      ]),
      "faq.a6": Object.freeze([
        { text: "多数词缀与底材变动无需重装。流放助手支持分析规则云端热更新（经 Ed25519 离线验签并在隔离沙箱运行，异常自动回退内置规则），在软件内点击「检查规则更新」即可零重启生效。" }
      ])
    }),

    en: Object.freeze({
      "faq.a1": Object.freeze([
        { text: "Exile Helper is a source-available, free non-commercial project (PolyForm-NC-1.0; commercial use requires a separate license) and does not purchase a commercial code-signing certificate. Download only from the official CNB mirror or GitHub Releases, verify the hash against " },
        { tag: "code", text: "SHA256SUMS.txt" },
        { text: ", and click \"More info → Run anyway\" to proceed." }
      ]),
      "faq.a2": Object.freeze([
        { text: "Both Global and CN servers support Price Check, Crafting, and the Offline Crafting Simulator — Global simulation accepts both native English and patched Chinese item text. Stash valuation is Global-only, while expired-league utilities are CN-only. " },
        { tag: "strong", text: "In-game Chinese localization and trade translation are supported for Steam Global clients." }
      ]),
      "faq.a3": Object.freeze([
        { text: "Accounts, leagues, campaign progress, and currently selected presets are stored separately per realm. Global hotkeys, combat profiles (including screen coordinates), and preset libraries for Crafting, Maps, Campaign, and Regex are shared across realms." }
      ]),
      "faq.a4": Object.freeze([
        { text: "Make sure Path of Exile is running in " },
        { tag: "strong", text: "Windowed" },
        { text: " or " },
        { tag: "strong", text: "Windowed Fullscreen" },
        { text: " mode (exclusive fullscreen is not supported), then open Settings → Automation / Screen Recognition to re-calibrate the target regions." }
      ]),
      "faq.a5": Object.freeze([
        { text: "Never. Session tokens and settings stay strictly local in " },
        { tag: "code", text: "%APPDATA%\\流放助手" },
        { text: ", and exported diagnostic bundles automatically redact sensitive fields. Hover Price Check only displays official trade listings and copies whisper messages — it never sends whispers or buys items on your behalf, and " },
        { tag: "code", text: "Alt+3" },
        { text: " triggers an instant global emergency stop." }
      ]),
      "faq.a6": Object.freeze([
        { text: "Most affix and base-type updates require no reinstall. Exile Helper supports signed cloud analysis rule hot-updates (Ed25519 offline signature verification inside an isolated sandbox with automatic fallback to bundled rules). Click \"Check Rule Updates\" inside the app to apply instantly without restarting." }
      ])
    })
  });

  const SHOWCASE_DATA = Object.freeze({
    "zh-CN": Object.freeze({
      mageblood: Object.freeze({
        rarity: "unique",
        name: "魔血",
        base: "重革腰带",
        meta: "需求 等级 44 · 物品等级 85",
        implicit: "+35 力量",
        mods: Object.freeze([
          "+48 敏捷",
          "+24% 火焰抗性 · +25% 冰霜抗性",
          "最左侧 4 个魔法功能药剂持续生效"
        ]),
        flavour: "“在鲜血沸腾的瞬息间，凡人亦能俯瞰神明。”",
        price: "138 D – 152 D",
        match: "在线挂单 43 条",
        rows: Object.freeze([
          { price: "138 D", seller: "Exile_Kalandra", age: "2 分钟前" },
          { price: "142 D", seller: "WraeclastForge", age: "6 分钟前" },
          { price: "146 D", seller: "OriathTrader", age: "11 分钟前" },
          { price: "150 D", seller: "SirusSlayer99", age: "18 分钟前" }
        ])
      }),
      spinebow: Object.freeze({
        rarity: "rare",
        name: "灾厄断弦",
        base: "脊弓",
        meta: "品质 +20% · 6 连 · 总 DPS 1,286 · 物等 86",
        implicit: "弓类攻击发射 1 支额外箭矢（附魔）",
        mods: Object.freeze([
          { text: "附加 148 - 279 基础火焰伤害（破裂 T1）", fractured: true },
          "附加 136 - 262 基础冰霜伤害（T1）",
          "附加 28 - 498 基础闪电伤害（T1）",
          "攻击速度提高 16% · 暴击率提高 32%"
        ]),
        flavour: "自动预选高权重词缀，实时换算 D/C 汇率",
        price: "51 D – 59 D",
        match: "在线挂单 11 条",
        rows: Object.freeze([
          { price: "52 D", seller: "Deadeye_Tornado", age: "1 分钟前" },
          { price: "55 D", seller: "BowCraft_CN", age: "5 分钟前" },
          { price: "57 D", seller: "AtlasRunner", age: "9 分钟前" },
          { price: "61 D", seller: "EleHitMaster", age: "14 分钟前" }
        ])
      }),
      awakened: Object.freeze({
        rarity: "gem",
        name: "觉醒：多重打击（辅助）",
        base: "技能辅助宝石",
        meta: "等级 5（满级）· 品质 +20% · 未腐化",
        implicit: "被辅助的技能额外重复 3 次",
        mods: Object.freeze([
          "近战攻击速度总降 10%",
          "首次重复造成 22% 更多伤害",
          "二次重复造成 44% 更多伤害"
        ]),
        flavour: "精准区分觉醒宝石等级、品质与腐化状态",
        price: "58 D – 65 D",
        match: "在线挂单 19 条",
        rows: Object.freeze([
          { price: "58 D", seller: "GemLeveler", age: "3 分钟前" },
          { price: "60 D", seller: "MavenFarmer", age: "8 分钟前" },
          { price: "62 D", seller: "StrikeBuild", age: "15 分钟前" },
          { price: "64 D", seller: "CrimsonTemple", age: "22 分钟前" }
        ])
      })
    }),

    en: Object.freeze({
      mageblood: Object.freeze({
        rarity: "unique",
        name: "Mageblood",
        base: "Heavy Belt",
        meta: "Requires Level 44 · Item Level 85",
        implicit: "+35 to Strength",
        mods: Object.freeze([
          "+48 to Dexterity",
          "+24% to Fire Resistance · +25% to Cold Resistance",
          "Leftmost 4 Magic Utility Flasks constantly apply their Effects"
        ]),
        flavour: "\"In the instant blood boils, even mortals look down upon gods.\"",
        price: "138 D – 152 D",
        match: "43 online listings",
        rows: Object.freeze([
          { price: "138 D", seller: "Exile_Kalandra", age: "2m ago" },
          { price: "142 D", seller: "WraeclastForge", age: "6m ago" },
          { price: "146 D", seller: "OriathTrader", age: "11m ago" },
          { price: "150 D", seller: "SirusSlayer99", age: "18m ago" }
        ])
      }),
      spinebow: Object.freeze({
        rarity: "rare",
        name: "Bane String",
        base: "Spine Bow",
        meta: "Quality +20% · 6-Link · Total DPS 1,286 · iLvl 86",
        implicit: "Bow Attacks fire an additional Arrow (Enchant)",
        mods: Object.freeze([
          { text: "Adds 148 to 279 Fire Damage (Fractured T1)", fractured: true },
          "Adds 136 to 262 Cold Damage (T1)",
          "Adds 28 to 498 Lightning Damage (T1)",
          "16% increased Attack Speed · 32% increased Critical Strike Chance"
        ]),
        flavour: "Auto-selects high-weight affixes with live Divine/Chaos conversion",
        price: "51 D – 59 D",
        match: "11 online listings",
        rows: Object.freeze([
          { price: "52 D", seller: "Deadeye_Tornado", age: "1m ago" },
          { price: "55 D", seller: "BowCraft_CN", age: "5m ago" },
          { price: "57 D", seller: "AtlasRunner", age: "9m ago" },
          { price: "61 D", seller: "EleHitMaster", age: "14m ago" }
        ])
      }),
      awakened: Object.freeze({
        rarity: "gem",
        name: "Awakened Multistrike Support",
        base: "Support Gem",
        meta: "Level 5 (Max) · Quality +20% · Uncorrupted",
        implicit: "Supported Skills Repeat 3 additional times",
        mods: Object.freeze([
          "10% less Melee Attack Speed",
          "First Repeat deals 22% more Damage",
          "Second Repeat deals 44% more Damage"
        ]),
        flavour: "Accurately distinguishes gem level, quality, and corruption state",
        price: "58 D – 65 D",
        match: "19 online listings",
        rows: Object.freeze([
          { price: "58 D", seller: "GemLeveler", age: "3m ago" },
          { price: "60 D", seller: "MavenFarmer", age: "8m ago" },
          { price: "62 D", seller: "StrikeBuild", age: "15m ago" },
          { price: "64 D", seller: "CrimsonTemple", age: "22m ago" }
        ])
      })
    })
  });

  function getText(lang, key) {
    const normalized = normalizeLang(lang) || DEFAULT_LANG;
    const dict = TEXTS[normalized] || TEXTS[DEFAULT_LANG];
    if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    const fallback = TEXTS[DEFAULT_LANG];
    return Object.prototype.hasOwnProperty.call(fallback, key) ? fallback[key] : "";
  }

  function getRichText(lang, key) {
    const normalized = normalizeLang(lang) || DEFAULT_LANG;
    const dict = RICH_TEXTS[normalized] || RICH_TEXTS[DEFAULT_LANG];
    if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    const fallback = RICH_TEXTS[DEFAULT_LANG];
    return Object.prototype.hasOwnProperty.call(fallback, key) ? fallback[key] : null;
  }

  function getShowcaseData(lang) {
    const normalized = normalizeLang(lang) || DEFAULT_LANG;
    return SHOWCASE_DATA[normalized] || SHOWCASE_DATA[DEFAULT_LANG];
  }

  function renderRichSegments(el, segments, doc) {
    if (!el || !Array.isArray(segments) || !doc) return;
    if (typeof el.replaceChildren === "function") {
      const nodes = [];
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (!seg || typeof seg.text !== "string") continue;
        if (seg.tag === "code" || seg.tag === "strong") {
          const node = doc.createElement(seg.tag);
          node.textContent = seg.text;
          nodes.push(node);
        } else {
          nodes.push(doc.createTextNode(seg.text));
        }
      }
      el.replaceChildren(...nodes);
      return;
    }
    el.textContent = segments.map((seg) => (seg && typeof seg.text === "string" ? seg.text : "")).join("");
  }

  function applyTranslationsToDocument(lang, doc) {
    const normalized = normalizeLang(lang) || DEFAULT_LANG;
    if (!doc) return normalized;

    if (doc.documentElement && typeof doc.documentElement.setAttribute === "function") {
      doc.documentElement.setAttribute("lang", normalized);
    }

    const pageTitle = getText(normalized, "meta.title");
    if (pageTitle && typeof doc.title === "string") {
      doc.title = pageTitle;
    }

    if (typeof doc.querySelector === "function") {
      const descMeta = doc.querySelector('meta[name="description"]');
      const descText = getText(normalized, "meta.description");
      if (descMeta && descText && typeof descMeta.setAttribute === "function") {
        descMeta.setAttribute("content", descText);
      }
    }

    if (typeof doc.querySelectorAll !== "function") return normalized;

    doc.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      const val = getText(normalized, key);
      if (val) el.textContent = val;
    });

    doc.querySelectorAll("[data-i18n-rich]").forEach((el) => {
      const key = el.getAttribute("data-i18n-rich");
      const segments = getRichText(normalized, key);
      if (segments) renderRichSegments(el, segments, doc);
    });

    doc.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
      const key = el.getAttribute("data-i18n-aria-label");
      const val = getText(normalized, key);
      if (val) el.setAttribute("aria-label", val);
    });

    doc.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.getAttribute("data-i18n-title");
      const val = getText(normalized, key);
      if (val) el.setAttribute("title", val);
    });

    doc.querySelectorAll("[data-i18n-alt]").forEach((el) => {
      const key = el.getAttribute("data-i18n-alt");
      const val = getText(normalized, key);
      if (val) el.setAttribute("alt", val);
    });

    doc.querySelectorAll("[data-i18n-caption]").forEach((el) => {
      const key = el.getAttribute("data-i18n-caption");
      const val = getText(normalized, key);
      if (val) el.setAttribute("data-caption", val);
    });

    // 同步每个功能面板当前选中的截图标题与 alt
    doc.querySelectorAll(".feature-panel").forEach((panel) => {
      if (typeof panel.querySelector !== "function") return;
      const activePoint =
        panel.querySelector('.feature-point[data-shot][aria-pressed="true"]') ||
        panel.querySelector(".feature-point[data-shot]");
      if (!activePoint) return;
      const captionText = activePoint.getAttribute("data-caption");
      if (!captionText) return;
      const captionEl = panel.querySelector(".preview-label [data-preview-caption]") || panel.querySelector(".preview-label span");
      const imgEl = panel.querySelector(".preview img");
      if (captionEl) captionEl.textContent = captionText;
      if (imgEl && typeof imgEl.setAttribute === "function") imgEl.setAttribute("alt", captionText);
    });

    // 同步顶栏语言切换按钮激活态
    doc.querySelectorAll("[data-lang-option]").forEach((btn) => {
      const optLang = normalizeLang(btn.getAttribute("data-lang-option"));
      const active = optLang === normalized;
      if (btn.classList && typeof btn.classList.toggle === "function") {
        btn.classList.toggle("is-active", active);
      }
      if (typeof btn.setAttribute === "function") {
        btn.setAttribute("aria-pressed", String(active));
      }
    });

    return normalized;
  }

  const i18nApi = Object.freeze({
    SUPPORTED_LANGS,
    DEFAULT_LANG,
    TEXTS,
    RICH_TEXTS,
    SHOWCASE_DATA,
    normalizeLang,
    readLangFromSearch,
    detectNavigatorLang,
    resolveInitialLang,
    buildUrlWithLang,
    syncLangToUrl,
    getText,
    getRichText,
    getShowcaseData,
    renderRichSegments,
    applyTranslationsToDocument
  });

  if (typeof globalThis !== "undefined") {
    globalThis.__POE_WEBSITE_I18N = i18nApi;
  }
  if (typeof window !== "undefined") {
    window.POETOOL_I18N = i18nApi;
  }
})();
