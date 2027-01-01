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
      "changelog.desc": "整理自仓库真实发布日志，仅展示最近 10 个版本，点击展开详情。",
      "changelog.moreNote": "此处仅保留最近 10 个版本记录",
      "changelog.moreLink": "查看更多历史版本记录 → GitHub Releases",
      "changelog.kind.added": "新增",
      "changelog.kind.improved": "优化",
      "changelog.kind.upgraded": "升级",
      "changelog.kind.fixed": "修复",
      "changelog.kind.hardened": "加固",

      "changelog.v2136.summary": "3.30 挑战攻略共享套盘与锁定规划、Boss 利润 3.30 掉落与核价升级、多场景防卡顿及洗图/查价加固",
      "changelog.v2136.i1": "3.30 挑战攻略升级为共享异界天赋盘分组与极简悬停波次卡片，直观展示「盘内 0 洗点」与切盘洗点数；整套波次与天赋盘完整锁定防跳变（仅点击「重排顺序」二次确认后重算），悬停可查看每项行动对应挑战详情与进度。",
      "changelog.v2136.i2": "Boss 利润计算器同步 3.30 专属卓越辅助掉落目录与图标（终极贤主「月蚀（辅）」、希鲁斯「抹灭（辅）」、终极阿兹里「高阶施法回响（辅）」，移除旧版非三赋能强辅），升级市集直购低位核价口径，避免暂时无挂单覆盖原价，并修正「无所遁形」「禁断之火/肉」「临峰」「君主之肤」等天生已腐化未鉴定盲盒核价条件。",
      "changelog.v2136.i3": "合并一键存包期间的刷图统计落盘与看板刷新，将高价底材数据加载、国际服官网版汉化校验与系统缩放探测改为后台异步执行，大幅缓解冷启动与高频操作时的界面卡顿。",
      "changelog.v2136.i4": "悬停查价浮窗首屏直接呈现完整查价布局，减少加载跳动与过早重试提示。",
      "changelog.v2136.i5": "全面加固自动洗图、装备制作（含精华与花园工艺）与玩法洗词稳定性：防止洗图误拾地图并支持自动放回恢复，拒绝非地图传奇误入洗图流程，修复启动期手动停止误报脚本失败，增强崇高石重读与手动移鼠识别，修复国服/国际服保险箱及庄园偶发「卡片丢失」误停。",
      "changelog.v2136.i6": "悬停查价支持识别国服靴子类别按防具区域词缀查价，支持 Ctrl+Alt+C 带缩放基准括号词缀解析与歧义候选匹配，避免剪贴板乱码触发补丁误报，并修复查价页刷新赛季列表报错。",
      "changelog.v2136.i7": "战斗辅助补齐方向键、编辑键（Home/End/Insert/Delete/PageUp/PageDown/Backspace 等）、锁定键与小键盘支持；修复挑战攻略主目标归属与 #29/#32 残余追踪、PoB 市集 5xx 误报本地引擎不可用、提前关闭网页登录窗偶发误报错及设置页子面板加载兜底。",
      "changelog.v2135.summary": "防卡顿、更新备用镜像切换、洗图/做装加固与国际服查价及 PoE2 兼容提示修复",
      "changelog.v2135.i1": "消除国际服汉化读取游戏资源、战斗辅助与窗口状态检测以及地图/装备搜索词压缩导致的界面卡顿，日常操作响应更流畅。",
      "changelog.v2135.i2": "应用检查更新在主线路网络异常或服务端繁忙时自动切换备用镜像重试，提升版本更新成功率。",
      "changelog.v2135.i3": "改善仓库估价与异常场景提示：市集暂无挂单时改为温和提示而非报错，本地 PoB 版本过旧不支持当前构筑天赋树时明确引导升级，并细化游戏文件校验与市集波动提示。",
      "changelog.v2135.i4": "加固自动洗图与装备制作执行稳定性：增加防遮挡移开重悬停、按键/点击保底重试、崇高石词缀重读恢复与通货状态异常保护，减少漏读、卡住或误停。",
      "changelog.v2135.i5": "国际服悬停查价与词缀解析：过滤 3.30 丝线与全部 10 种终极首领碎片说明行，修复双行工艺触发、正负号、中英混排、格式标签、武器范围词缀及繁体地图「更多綢帶」识别，补齐「黑暗君主」召唤物翻倍模板，并补齐国际服英文装备底材与精确子类校验及英文异常上报。",
      "changelog.v2135.i6": "跨服/繁体中文做装与《流放之路 2》兼容提示：修复国际服及繁体中文魔法装备底材识别问题，并在检测到《流放之路 2》游戏窗口或装备文本时于各自动化入口统一提示暂不支持。",
      "changelog.v2134.summary": "刷图与汉化防卡顿、编年史/瓦尔宝石查价、古灵分裂装做装与洗词洗图稳定性修复",
      "changelog.v2134.i1": "消除刷图统计高负载估值、国际服汉化词典构建及词缀检测导致的界面卡顿，连续刷图与悬停查价响应更流畅。",
      "changelog.v2134.i2": "悬停查价与国际服汉化支持「阿佐亚特编年史」全部 87 种神庙房间、双技能瓦尔宝石及国服主动技能别名，并过滤 3.30 地图碎片说明行避免误报。",
      "changelog.v2134.i3": "悬停查价本地参考价与仓库估价不再将技能宝石向上误套高档价格，严格区分已腐化与未腐化宝石估价。",
      "changelog.v2134.i4": "装备制作支持对带分裂词缀的古灵影响防具使用古灵通货；修复国际服带正负号地图词缀在洗图黑白名单中的匹配漏判。",
      "changelog.v2134.i5": "加固自动洗图与玩法洗词稳定性，改善窄型保险箱在 1080p/1440p/21:9 画面下的外侧通货复验与特效遮挡恢复，减少误停。",
      "changelog.v2134.i6": "修复首领收益页面物品图标偶发丢失与表格多余纵向滚动条问题，并优化物品已下架直传、未设默认浏览器打开外链及 PoB AI 异常时的提示文案。",
      "changelog.v2133.summary": "刷图统计卡顿修复、自动诊断、更新下载设置与国服查价优化",
      "changelog.v2133.i1": "修复刷图统计重复计算价格导致的界面卡顿，改善连续入库和查看历史记录时的响应速度。",
      "changelog.v2133.i2": "新增卡顿自动诊断与上报。",
      "changelog.v2133.i3": "新增「有新版本时自动下载」选项，默认关闭，可在系统设置中开启。",
      "changelog.v2133.i4": "国服高价底材榜优先显示国服实价，支持「仅看国服实价」筛选，并修正神圣石与混沌石的汇率换算。",
      "changelog.v2133.i5": "价格库、首领收益和野兽市场区分「无挂单」和「待核价」。",
      "changelog.v2132.summary": "国际服汉化报错轻量引导、玩法洗词亮透底与宽屏适配、软件内更新日志改版、自动洗图/PoB 稳定性增强及多处国际服词缀解析修复",
      "changelog.v2132.i1": "国际服自带汉化轻量提示：国际服使用第三方汉化遇到词缀解析报错时，在报错下方提供轻量提示与一键跳转「游戏汉化」入口。",
      "changelog.v2132.i2": "玩法洗词识别与防过洗：优化亮透底庄园卡片自适应识别，精准过滤召唤物绿血条并保留绿色词缀文字，按屏幕高度适配 21:9 带鱼屏与 16:10 窗口画面，加固高延迟防过洗与首击超时容错，并在提示中补充画面修改对识别准确率的影响说明。",
      "changelog.v2132.i3": "软件内更新内容展示：更新弹窗与设置页发布说明改为简洁明了的标签列表形式，与官网版本历程保持一致（官网同步精简为仅保留最近 10 条，更多记录可前往 GitHub 查看）。",
      "changelog.v2132.i4": "自动洗图与 PoB 启动器稳定性：洗图通货点击增加瞬态短重试并修复手动停止收尾误报；PoB 运行状态检测升级为多级回退方案，减少系统进程查询受限时的误报错并细化网络异常提示。",
      "changelog.v2132.i5": "国际服词缀与地图解析：修复繁体五军徽印、地图碎片舆图定位说明句、永恒珠宝种子/征服者词缀、3.30 魔法分级地图底材消歧，以及繁体地图耐力球词缀冲突。",
      "changelog.v2132.i6": "其他细节问题：修复做装数据在线更新遇复合药剂空词缀页报错、账号网页登录跳转中止偶发误报错，以及独狼/无本区汇率隔离赛季参与后台查价领单的问题。",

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
      "changelog.desc": "Curated from repository release notes — showing the latest 10 versions. Click any version to expand.",
      "changelog.moreNote": "Showing the latest 10 releases here",
      "changelog.moreLink": "View full release history → GitHub Releases",
      "changelog.kind.added": "Added",
      "changelog.kind.improved": "Improved",
      "changelog.kind.upgraded": "Upgraded",
      "changelog.kind.fixed": "Fixed",
      "changelog.kind.hardened": "Hardened",

      "changelog.v2136.summary": "3.30 Challenge Guide shared boards & locked plan, Boss Profit 3.30 drops & pricing, stall fixes, and rolling/Price Check hardening",
      "changelog.v2136.i1": "Upgraded the 3.30 Challenge Guide with shared Atlas board groups and minimal hover wave cards showing zero-respec groups and respec costs; locked the full wave and board plan against sync jumps (replan only after confirming Reorder) with hover challenge details and progress.",
      "changelog.v2136.i2": "Updated Boss Profit Calculator with 3.30 Uber exceptional support drops and icons (Eclipse Support, Annihilation Support, Greater Spell Echo Support; removed retired non-Empower/Enlighten/Enhance awakened supports), upgraded instant-buyout low-band pricing, prevented zero-listing fetches from overwriting reference prices, and fixed corrupted/unidentified blind-box filters for Impossible Escape, Forbidden Flame/Flesh, The Utmost, and Skin of the Lords.",
      "changelog.v2136.i3": "Coalesced Map Tracker stash persistence and dashboard refreshes during auto-stash, and offloaded valuable-bases asset loading, Global standalone localization checks, and system DPI probes asynchronously to eliminate cold-start and high-frequency UI stalls.",
      "changelog.v2136.i4": "Rendered the full Price Check overlay layout immediately on first paint to reduce loading flicker and premature retry prompts.",
      "changelog.v2136.i5": "Hardened Map Rolling, Item Crafting (including Essence and Harvest), and Mechanic Rolling stability: prevented accidental map pickup onto the cursor with differential put-back recovery, rejected non-map uniques from entering map rolling, fixed false script-failure alerts on startup manual stop, improved Exalted Orb reread and user mouse-movement detection, and fixed CN/Global Strongbox and Harvest card-lost false stops.",
      "changelog.v2136.i6": "Fixed CN Boots item-class detection for local armour mod Price Check, added full support for Ctrl+Alt+C scaled fixed-value base annotations and ambiguous-candidate cleanup, blocked non-PoE clipboard mojibake from triggering false affix-patch alerts, and fixed Price Check league refresh errors.",
      "changelog.v2136.i7": "Expanded Combat Assist key support to navigation, editing (Home/End/Insert/Delete/PageUp/PageDown/Backspace), lock, and numpad keys; fixed Challenge Guide primary targets and #29/#32 residual tracking, PoB HTTP 5xx misreporting as local engine unavailable, early-closed web login false errors, and resilient async Settings panel fallback.",
      "changelog.v2135.summary": "Stall fixes, update mirror fallback, Map Rolling/Crafting hardening, Global Price Check fixes, and PoE 2 notices",
      "changelog.v2135.i1": "Eliminated UI stalls from Global localization asset reads, Combat Assist window checks, and map/gear search regex compression for smoother everyday responsiveness.",
      "changelog.v2135.i2": "Added automatic fallback mirror retries when the primary app update route encounters network errors or server busy responses, improving update reliability.",
      "changelog.v2135.i3": "Improved Stash Valuation and error hints: show gentle notices instead of errors when trade has no listings, guide PoB upgrades when local PoB does not support a build's passive tree, and clarify game file verification and trade volatility hints.",
      "changelog.v2135.i4": "Hardened Map Rolling and Item Crafting stability with anti-occlusion hover-reset retries, fallback key/click retries, Exalted Orb mod reread recovery, and currency-state guards to reduce missed reads, hangs, and false stops.",
      "changelog.v2135.i5": "Fixed Global hover Price Check and affix parsing: filtered 3.30 Thread and all 10 Uber Boss fragment usage lines, fixed two-line crafted triggers, signed/bilingual/formatted mods, weapon range affixes, Traditional Chinese More Threads map mods, added The Dark Monarch minion-doubling templates, and completed English base/subcategory validation and telemetry.",
      "changelog.v2135.i6": "Fixed Global and Traditional Chinese magic item base recognition in cross-realm Crafting, and unified unsupported notices across automation entry points when a Path of Exile 2 client window or item text is detected.",
      "changelog.v2134.summary": "Stall fixes for Map Tracker & localization, Chronicle/Vaal gem Price Check, fractured Eldritch crafting, and rolling stability",
      "changelog.v2134.i1": "Eliminated UI stalls caused by high-load Map Tracker valuation, Global localization dictionary builds, and affix-patch checks for smoother mapping and hover Price Check.",
      "changelog.v2134.i2": "Added full 87-room Chronicle of Atzoatl support, dual-skill Vaal gem and CN active skill alias Price Check, and 3.30 map fragment usage-line filtering.",
      "changelog.v2134.i3": "Stopped local Price Check quotes and Stash Valuation from falling back to higher skill gem tiers and enforced strict corrupted vs. uncorrupted gem price isolation.",
      "changelog.v2134.i4": "Allowed Eldritch currency on fractured Eldritch-influenced armour in Crafting, and fixed signed Global map modifier matching in Map Rolling whitelists and blacklists.",
      "changelog.v2134.i5": "Hardened Map Rolling and Mechanic Rolling stability with tighter narrow strongbox outer-slot checks across 1080p/1440p/21:9 and better VFX occlusion recovery.",
      "changelog.v2134.i6": "Fixed intermittent missing Boss Profit item icons and phantom vertical table scrollbars, and clarified error hints for sold-out hideout travels, missing default browsers, and PoB AI failures.",
      "changelog.v2133.summary": "Map Tracker performance, automatic diagnostics, update downloads and CN pricing",
      "changelog.v2133.i1": "Fixed interface stalls caused by repeated price calculations in Map Tracker. Consecutive stash deposits and history browsing are now more responsive.",
      "changelog.v2133.i2": "Added automatic stall diagnostics and reporting.",
      "changelog.v2133.i3": "Automatic downloads for new versions are off by default. Enable them in System Settings.",
      "changelog.v2133.i4": "The CN valuable bases list now prioritizes local prices and can show only bases with CN prices. Fixed Divine Orb to Chaos Orb conversions.",
      "changelog.v2133.i5": "The price database, boss profits and beast market now distinguish items with no listings from items awaiting valuation.",
      "changelog.v2132.summary": "Global built-in localization hint, bright Harvest & ultrawide Mechanic Rolling upgrades, streamlined in-app release notes, Map Rolling/PoB launcher stability, and Global affix/map parsing fixes",
      "changelog.v2132.i1": "Global built-in localization hint: displays a lightweight notice with a one-click jump to the Game Localization page when third-party Global patches hit modifier parse errors.",
      "changelog.v2132.i2": "Mechanic Rolling vision & anti-overroll: improved adaptive detection for bright transparent Harvest cards, filtered minion green health bars while preserving green modifier text, adapted card widths by screen height for 21:9 ultrawide and 16:10 windows, hardened high-latency anti-overroll and first-click timeout tolerance, and documented graphics-mod impact on accuracy.",
      "changelog.v2132.i3": "In-app release notes display: redesigned the update dialog and Settings release notes into clean tagged lists aligned with the website changelog (website now keeps the latest 10 releases with older history on GitHub).",
      "changelog.v2132.i4": "Map Rolling & PoB launcher stability: added transient short retries for currency clicks and fixed false errors on manual stop teardown; upgraded PoB running-state detection to a multi-tier fallback to reduce restricted process-query errors and clarify network failure hints.",
      "changelog.v2132.i5": "Global affix & map parsing: fixed Traditional Chinese Legion Timeless Emblems, Atlas pinpoint usage lines on map fragments, Timeless Jewel seed/conqueror mods, 3.30 magic tiered map base disambiguation, and Traditional Chinese Endurance Charge map-mod collisions.",
      "changelog.v2132.i6": "Other fixes: resolved online crafting data update failures on empty Hybrid Flask modifier pages, intermittent false errors when aborting web login redirects, and SSF or rate-isolated leagues joining background crowd-pricing tasks.",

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
