/**
 * PoE 3.30 异界天赋树策略语义、阶段预算预设、副玩法模块、互斥规则、
 * 33 变体大点默认推荐、核心属性汇总器与 BD 避坑风险扫描器。
 *
 * 所有节点 ID 与变体 effect ID 均对照 3.30 官方双语快照 100% 实测核验。
 */

export const BUDGET_PRESETS = [
  {
    id: "league_start",
    points: 65,
    label: "开荒凑图 (65点)",
    labelEn: "League Start (65 pts)",
    description: "白黄图过渡，优先保图升阶与单主玩法成型。",
  },
  {
    id: "early_red",
    points: 95,
    label: "初入红图 (95点)",
    labelEn: "Early Red Maps (95 pts)",
    description: "红图开荒完成大部分图鉴，主玩法拉满并补强掉图与词缀。",
  },
  {
    id: "endgame_core",
    points: 125,
    label: "成型策略 (125点)",
    labelEn: "Core Strategy (125 pts)",
    description: "常规终局刷图点位，主玩法 + 1~2 套副玩法与势力祭坛协同。",
  },
  {
    id: "full_endgame",
    points: 150,
    label: "满点终局 (150点)",
    labelEn: "Full Endgame (150 pts)",
    description: "3.30 满 150 异界点终极配盘，最大化收益与词缀增幅。",
  },
];

/**
 * 3.30 主玩法策略目录（均以真实 3.30 节点 ID 构造三层梯度：core / recommended / optional）。
 */
export const MAIN_STRATEGIES = [
  {
    id: "map_progression",
    name: "开荒保图升阶",
    nameEn: "Map Progression & Sustain",
    categoryId: "maps",
    summary: "最大化 1-15 阶地图升阶、首领额外掉图与地图数量，最快点满异界图鉴。",
    tags: ["开荒", "掉图", "稳健"],
    coreNodeIds: ["24609", "35608", "61358", "43903"], // 塑造山脉(207)、塑造天空、塑造世界、塑造山脉(239)
    recommendedNodeIds: ["64222", "34393", "25273"], // 现实浮现、众词归一、侵略之敌
    optionalNodeIds: ["6530", "30266", "28477", "12651", "18476"], // 塑造深谷、倍增词缀、恶性词缀、往日遗骸、征服征服者
    defaultSecondaryIds: ["shrines_utility", "essence_utility"],
    defaultVariants: {
      "28477": 49076, // 恶性词缀 -> 前缀效果+25%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "any",
      mapHint: "未完成图鉴优先 · 钉子点金即可",
      mapHintEn: "Uncompleted maps first · Alch & go",
    },
  },
  {
    id: "essence",
    name: "精华工厂",
    nameEn: "Essence Farming",
    categoryId: "essence",
    summary: "拉满被囚禁怪物出现率、额外精华、最高阶保底与二次腐化，白黄红图通吃稳定印钞。",
    tags: ["稳定收益", "开荒友好", "单体"],
    coreNodeIds: ["9419", "26310", "55696"], // 高产精华、水晶格、增幅活力
    recommendedNodeIds: ["11021", "17158", "12887"], // 再度结晶、等量腐化、融合现实(精华+50%)
    optionalNodeIds: ["58439", "57336", "41332", "50917", "42092", "56429"], // 超自然起源、水晶共振、压抑情感、埋藏情感、恶劣情绪、失格情感
    defaultSecondaryIds: ["map_sustain", "shrines_utility"],
    defaultVariants: {
      "12887": 33096, // 融合现实 -> 精华溢出几率 +50%
      "41332": 45357, // 压抑情感 -> 厌恶
      "50917": 22534, // 埋藏情感 -> 轻视
      "42092": 2272,  // 恶劣情绪 -> 忌妒
      "56429": 52262, // 失格情感 -> 贪婪
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "any",
      mapHint: "T6-T16 白/蓝图即可 · 精华不吃数量",
      mapHintEn: "White/Magic T6-T16 · Essences ignore IIQ",
    },
  },
  {
    id: "strongboxes",
    name: "保险箱暴富",
    nameEn: "Strongboxes",
    categoryId: "strongboxes",
    summary: "双重诱惑叠加秘密暗格再开、全稀有/已腐化与占卜宝库，高爆发且操作轻松。",
    tags: ["爆发", "轻松刷图", "通货/命运卡"],
    coreNodeIds: ["60117", "22597", "63738"], // 双重诱惑、保险措施、秘密暗格
    recommendedNodeIds: ["20321", "16180", "44063", "61698"], // 财富猎手、安全措施、占卜宝库、融合世界(保险箱)
    optionalNodeIds: ["22247", "52315", "40754", "4908"], // 隐匿恐怖、瓦尔绝密、探索者圣物匣、异域宝库
    defaultSecondaryIds: ["explicit_mod_effect", "eater_of_worlds"],
    defaultVariants: {
      "44063": 20208, // 占卜宝库 -> 奥术师/工匠保险箱 +100%
      "61698": 60065, // 融合世界 -> 保险箱溢出几率 +50%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1 }],
      extras: [],
      influence: "eater",
      mapHint: "T16 / T16.5 8词 · 堆数量与词缀效果",
      mapHintEn: "8-mod T16 / T16.5 · Scale IIQ & mod effect",
    },
  },
  {
    id: "sacred_flora",
    name: "神圣植物（庄园）",
    nameEn: "Sacred Flora (Harvest)",
    categoryId: "sacred_flora",
    summary: "拉满神圣植物出现率、命能复制、外延词缀加成与作物定向，命能刚需永不贬值。",
    tags: ["稳定收益", "命能", "词缀吃满"],
    coreNodeIds: ["54874", "45664", "39276"], // 庄园的呼唤、双倍季节、沃土
    recommendedNodeIds: ["57163", "12826", "12887"], // 古灵庄园之心、树木栽培、融合现实(神圣植物)
    optionalNodeIds: ["21235", "53175", "59781"], // 翠绿之地、硕果累累、自然恩典
    defaultSecondaryIds: ["explicit_mod_effect", "eater_of_worlds"],
    defaultVariants: {
      "12826": 10181, // 树木栽培 -> 活性根须(黄命能)
      "12887": 51599, // 融合现实 -> 神圣植物溢出几率 +30%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1 }],
      extras: [],
      influence: "eater",
      mapHint: "T16 8词 / T16.5 · 30%+ 群规模",
      mapHintEn: "8-mod T16 / T16.5 · 30%+ pack size",
    },
  },
  {
    id: "destructive_boss",
    name: "毁灭游戏（刷Boss/守卫）",
    nameEn: "Destructive Play Boss Rush",
    categoryId: "maps",
    summary: "贤主见证额外召唤 1~3 名地图首领，联动塑界/裂界/征服者/虚空忆境守卫图与大玩具。",
    tags: ["单体爆发", "守卫图", "贤主邀约"],
    coreNodeIds: ["34384", "18900", "12651", "18476"], // 毁灭游戏、大玩具、往日遗骸、征服征服者
    recommendedNodeIds: ["121", "61358", "53876"], // 生动回忆、塑造世界、啾鸣勇士
    optionalNodeIds: ["24609", "35608", "28505", "64222"], // 塑造山脉、塑造天空、脑满肠肥、现实浮现
    defaultSecondaryIds: ["map_sustain", "essence_utility"],
    defaultVariants: {},
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "maven",
      mapHint: "T14+ 守卫/征服者/忆境图 · 清至低残怪进Boss",
      mapHintEn: "T14+ Guardian/Conqueror/Synth · Clear before boss",
    },
  },
  {
    id: "expedition",
    name: "先祖秘藏（炸坟）",
    nameEn: "Expedition",
    categoryId: "expedition",
    summary: "定向图金/丹宁、拉满日志掉率、残骸词缀与符纹怪物数量，可选极限考古一炸爽刷。",
    tags: ["通货", "日志", "中高配"],
    coreNodeIds: ["5384", "21055", "60101"], // 埋藏之下、死亡与埋葬、无尽财富
    recommendedNodeIds: ["7788", "60730", "128"], // 卡古兰情谊、不入虎穴焉得虎子、远古抄本
    optionalNodeIds: ["41832", "53484", "36870", "13802"], // 爆破专家、符文扭曲、受控引爆、极限考古
    defaultSecondaryIds: ["map_sustain", "eater_of_worlds"],
    defaultVariants: {
      "7788": 131,    // 卡古兰情谊 -> 图金 +150%
      "53484": 33191, // 符文扭曲 -> 残骸不带怪物后缀（更安全）
      "36870": 8905,  // 受控引爆 -> 爆破链加速 50%
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "expedition", count: 8 }],
      extras: [],
      influence: "eater",
      mapHint: "T16 8词高群规模 · 避开免疫残骸词缀",
      mapHintEn: "8-mod T16 high pack size · Check immunities",
    },
  },
  {
    id: "ritual",
    name: "驱灵仪式",
    nameEn: "Ritual",
    categoryId: "ritual",
    summary: "必出 4 座祭坛、额外 2 次重置含免费重置、提升特殊奖励与浸血法器掉率。",
    tags: ["彩票大奖", "怪物密度", "站桩"],
    coreNodeIds: ["58081", "13540", "17785"], // 神秘奉献、灵活信条、丧葬仪式
    recommendedNodeIds: ["12483", "36701", "11313"], // 血之契约、严苛贡品、应献之祭
    optionalNodeIds: ["53261", "52197", "62167"], // 教条狂热、黑暗中的光、盲目效忠
    defaultSecondaryIds: ["shrines_utility", "eater_of_worlds"],
    defaultVariants: {},
    mapSetup: {
      threads: [{ kind: "fixed", id: "ritual", count: 8 }],
      extras: [],
      influence: "eater",
      mapHint: "T16 高群规模 · 紧凑高密度布局优先",
      mapHintEn: "T16 high pack size · Dense layouts preferred",
    },
  },
  {
    id: "blight",
    name: "菌潮塔防",
    nameEn: "Blight",
    categoryId: "blight",
    summary: "提升菌潮地图与多涂膏掉率、5 宝箱幸运属性与双首领，装备差也能靠卡西娅之傲通关。",
    tags: ["低造价", "涂油/菌潮图", "塔防"],
    coreNodeIds: ["35017", "59522", "4936"], // 生物媒介、流行病学、菌丝集群
    recommendedNodeIds: ["4003", "27085", "29810"], // 肆虐感染、蔓延脉络、剧毒瘟疫
    optionalNodeIds: ["64318", "35330", "21453"], // 圣堂奇才、免疫抑制、卡西娅之傲
    defaultSecondaryIds: ["map_sustain", "shrines_utility"],
    defaultVariants: {},
    mapSetup: {
      threads: [
        { kind: "fixed", id: "blight", count: 6 },
        { kind: "cheapest", slots: 2, count: 1, whenMultiplying: true },
      ],
      extras: [],
      influence: "any",
      mapHint: "T16 狭道图（剧毒林谷）· 塔防控场",
      mapHintEn: "T16 narrow lanes (Toxic Sewer) · Tower control",
    },
  },
  {
    id: "breach",
    name: "裂隙与虫巢",
    nameEn: "Breach & Hives",
    categoryId: "breach",
    summary: "拉满裂隙密度、额外裂隙/虫巢波次、孕育之礼掉落与首领复制，清图爽快。",
    tags: ["清图速刷", "怪物密度", "经验"],
    coreNodeIds: ["14287", "21096", "54214"], // 集结兵力、利爪撕开、丰饶聚落
    recommendedNodeIds: ["3204", "40832", "48364"], // 多线战争、强固统治、肥沃土地
    optionalNodeIds: ["26924", "27459", "38684", "14402", "19729"], // 激烈冲突、持久围城、引燃之焰、艾利丝的挑衅、分而治之
    defaultSecondaryIds: ["shrines_utility", "eater_of_worlds"],
    defaultVariants: {
      "48364": 56958, // 肥沃土地 -> 丰裕孕育赠礼
      "19729": 5397,  // 分而治之 -> 不稳定裂隙
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "breach", count: 8 }],
      extras: [],
      influence: "eater",
      mapHint: "T16 开阔图（沙丘/海滩）· 高移速清图",
      mapHintEn: "Open T16 (Dunes/Strand) · Fast clear",
    },
  },
  {
    id: "legion",
    name: "军团（战乱之殇）",
    nameEn: "Legion",
    categoryId: "legion",
    summary: "双将军、额外中士、战争秘术箱与奖励传播，配合马拉克斯/圣堂定向爆刷裂片与通货。",
    tags: ["清图速刷", "高范围", "弓手最爱"],
    coreNodeIds: ["10029", "50511", "51572"], // 领袖之才、指挥链、额外补给
    recommendedNodeIds: ["60491", "39977", "777"], // 持久斗争、血仇、久经战阵
    optionalNodeIds: ["50991", "48004"], // 战利品、永战无休
    defaultSecondaryIds: ["shrines_utility", "searing_exarch"],
    defaultVariants: {
      "39977": 64739, // 血仇 -> 马拉克斯军队 +60%
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "legion", count: 8 }],
      extras: [],
      influence: "exarch",
      mapHint: "T16 开阔图（沙丘）· 全屏范围破冰",
      mapHintEn: "Open T16 (Dunes) · Wide AoE clear",
    },
  },
  {
    id: "abyss",
    name: "深渊巨坑",
    nameEn: "Abyss",
    categoryId: "abyss",
    summary: "巨坑怪物爆量增幅、额外巨坑、绝望深渊与 5-6 词腐化/隐匿深渊珠宝，兼顾经验与产出。",
    tags: ["练级经验", "深渊珠宝", "高密度"],
    coreNodeIds: ["29909", "57566", "19675"], // 深渊大军、无尽兽群、黑暗崛起
    recommendedNodeIds: ["36900", "9856", "3926"], // 地下宝藏、觉醒黑渊、黑暗充盈
    optionalNodeIds: ["40846", "21596", "19806"], // 魂井之仆、反应性虫群、暗光裂谷
    defaultSecondaryIds: ["map_sustain", "eater_of_worlds"],
    defaultVariants: {
      "3926": 2215, // 黑暗充盈 -> 25% 腐化 5-6 词深渊珠宝
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "abyss", count: 8 }],
      extras: [],
      influence: "eater",
      mapHint: "T16 宽阔无卡地形 · 兼顾练级与珠宝",
      mapHintEn: "Open T16 layout · Great for XP & jewels",
    },
  },
  {
    id: "bestiary",
    name: "猎魔抓红兽",
    nameEn: "Bestiary",
    categoryId: "bestiary",
    summary: "红野兽复制、黄转红、定向荒野/水渊高价值红兽与献祭不消耗，白图也能稳定打金。",
    tags: ["低门槛", "白图印钞", "稳定"],
    coreNodeIds: ["10574", "49338", "7018"], // 生死与共、从众心理、狩猎场
    recommendedNodeIds: ["11040", "48405", "30680"], // 濒危物种、物尽其用、顶级掠食者
    optionalNodeIds: ["22270", "58964"], // 掠食野兽、猎人同伴
    defaultSecondaryIds: ["essence_utility", "shrines_utility"],
    defaultVariants: {
      "7018": 16876, // 狩猎场 -> 水渊（高价红兽）
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "bestiary", count: 8 }],
      extras: [],
      influence: "any",
      mapHint: "T1-T16 白图速冲 · 专抓水渊/荒野红兽",
      mapHintEn: "White T1-T16 rush · Target Deep/Wilds beasts",
    },
  },
  {
    id: "betrayal",
    name: "背叛者（辛迪加）",
    nameEn: "Betrayal (Syndicate)",
    categoryId: "betrayal",
    summary: "处决额外升阶、审问不掉级、安全屋异象显现与双重隐匿/不灭之火掉落。",
    tags: ["安全屋", "隐匿词缀", "经验"],
    coreNodeIds: ["27778", "25767", "10163"], // 不朽传承、无条件释放、强制审讯
    recommendedNodeIds: ["6220", "56172", "45404"], // 隐藏侧翼、毒蛇之首、秘密揭晓
    optionalNodeIds: ["55011"], // 苛刻交易
    defaultSecondaryIds: ["map_sustain", "atlas_anomalies"],
    defaultVariants: {
      "45404": 5301, // 秘密揭晓 -> 隐匿物品 4% 转为不灭之火
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "betrayal", count: 6 }],
      extras: [],
      influence: "any",
      mapHint: "T14-T16 速刷安全屋 · 无需高词缀门槛",
      mapHintEn: "T14-T16 safehouse rush · Low mod requirement",
    },
  },
  {
    id: "rogue_exiles",
    name: "盗贼流放者打宝",
    nameEn: "Rogue Exiles",
    categoryId: "rogue_exiles",
    summary: "20 额外流放者卢库斯、成双成对、卓越流放者与附身强化，搭配打宝稀有度极限出货。",
    tags: ["高危高回报", "打宝", "暗金/通货"],
    coreNodeIds: ["43976", "29452", "33902"], // 流放者通货物品几率、成双成对、卢库斯
    recommendedNodeIds: ["43261", "23267", "61698"], // 流浪商人、死敌、融合世界(盗贼流放者)
    optionalNodeIds: ["26414", "38826", "22804"], // 流放之志、非常联盟、御林军
    defaultSecondaryIds: ["explicit_mod_effect", "gold_unwavering"],
    defaultVariants: {
      "61698": 11679, // 融合世界 -> 盗贼流放者溢出几率 +50%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1 }],
      extras: [],
      influence: "any",
      mapHint: "T16 8词高稀有度 · 需高生存防流放者秒杀",
      mapHintEn: "8-mod T16 high IIR · High defence needed",
    },
  },
  {
    id: "settlers",
    name: "君锋城下（矿脉）",
    nameEn: "Settlers of Kalguur",
    categoryId: "settlers",
    summary: "拉满矿脉出现率、多矿脉、双倍矿石与金属锭直出，并可触发失落的货物惊喜。",
    tags: ["君锋镇资源", "轻松", "附带金币"],
    coreNodeIds: ["65008", "2378", "16008"], // 探勘者的好运、节节高产、形变精炼
    recommendedNodeIds: ["1670", "17982", "61698"], // 幸运眷顾、运输短失、融合世界(矿脉)
    optionalNodeIds: ["61947", "21154", "65239"], // 矿物影响、维金灌注、铋矿灌注
    defaultSecondaryIds: ["map_sustain", "shrines_utility"],
    defaultVariants: {
      "61698": 9590, // 融合世界 -> 矿脉几率 +20%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "any",
      mapHint: "T16 常规点金速刷 · 顺路采矿与失落货物",
      mapHintEn: "T16 alch & go · Fast ore & lost shipments",
    },
  },
  {
    id: "incursion",
    name: "穿越（阿瓦神庙）",
    nameEn: "Incursion (Alva Temple)",
    categoryId: "incursion",
    summary: "固定 4 次穿越、权力斗争极速升 3 级双瓦/双腐房，外加穿越门入侵怪群提升掉宝。",
    tags: ["双瓦房", "稳定出货", "速刷"],
    coreNodeIds: ["50907", "37454", "23538"], // 瓦尔神器、权力斗争、时间膨胀
    recommendedNodeIds: ["44869", "10753"], // 军事储备、昔日士兵
    optionalNodeIds: ["29191", "6573"], // 时光流逝、毁灭建筑师
    defaultSecondaryIds: ["map_sustain", "shrines_utility"],
    defaultVariants: {
      "37454": 32542, // 权力斗争 -> 击败非驻留建筑师额外升一阶（极速 3 级房）
      "23538": 49708, // 时间膨胀 -> 击败时间翻倍（容错更高）
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "incursion", count: 8 }],
      extras: [],
      influence: "any",
      mapHint: "T16 常规图速通 · 优先保 3 级双瓦/双腐房",
      mapHintEn: "T16 fast clear · Target T3 Locus / Doryani",
    },
  },
  {
    id: "ultimatum",
    name: "致命贪婪",
    nameEn: "Ultimatum",
    categoryId: "ultimatum",
    summary: "高阶起步 + 25% 奖励复制 + 额外视作多完成一轮 + 贪婪战书与试炼使者首领，肉盾 BD 专享。",
    tags: ["高坦度BD", "催化剂/战书", "站桩"],
    coreNodeIds: ["37131", "11343", "38764"], // 彰示神威、不动如山、勇闯高塔
    recommendedNodeIds: ["5138", "42725", "9473"], // 试炼使者的恩惠、受控混沌、前往乌扎尔
    optionalNodeIds: ["26437", "23416"], // 远古阴谋、烈火试炼
    defaultSecondaryIds: ["map_sustain", "searing_exarch"],
    defaultVariants: {
      "5138": 27227,  // 试炼使者的恩惠 -> 通货奖励 +80%
      "42725": 14502, // 受控混沌 -> 生存挑战 +100% 且时间缩短 30%
    },
    mapSetup: {
      threads: [{ kind: "fixed", id: "ultimatum", count: 8 }],
      extras: [],
      influence: "exarch",
      mapHint: "T16 高坦度站桩 · 过滤致命试炼词缀",
      mapHintEn: "T16 tanky build · Filter lethal trial mods",
    },
  },
  {
    id: "shrines",
    name: "神龛速刷",
    nameEn: "Shrine Speed-Farm",
    categoryId: "shrines",
    summary: "满图神龛叠加双效果与 30% 增益增强，含进化/幽灵/苦痛神龛与魔法守卫群，爽感拉满。",
    tags: ["速刷爽感", "移速/生存", "百搭"],
    coreNodeIds: ["20503", "24679", "1928"], // 祈求、汇聚、力量沉溺
    recommendedNodeIds: ["28029", "58232", "12887"], // 敬拜之路、虚假先知、融合现实(神龛)
    optionalNodeIds: ["9780", "39694"], // 诱人恐惧、鬼火宗派
    defaultSecondaryIds: ["strongboxes_utility", "searing_exarch"],
    defaultVariants: {
      "28029": 40883, // 敬拜之路 -> 贪婪神龛
      "12887": 20818, // 融合现实 -> 神龛溢出几率 +50%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "exarch",
      mapHint: "T16 线性图速刷 · 吃满神龛 Buff 清图",
      mapHintEn: "Linear T16 · Chain shrine buffs for speed",
    },
  },
  {
    id: "mercenaries",
    name: "3.30 佣兵狩猎",
    nameEn: "Mercenaries",
    categoryId: "mercenaries",
    summary: "聚焦 3.30 新佣兵机制：满载背包、10% 掉落全装、恶名佣兵保底 3 件暗金与双荒野随行。",
    tags: ["3.30新机制", "传奇装备", "高回报"],
    coreNodeIds: ["50374", "60556", "40595"], // 小巧封地、烧杀掳掠、驰名战士
    recommendedNodeIds: ["15007", "61698", "33916"], // 胜算叠加、融合世界(佣兵)、家族霸权
    optionalNodeIds: ["46212", "57913", "32750", "16487"], // 高额赌注、信仰武备、特拉特斯水汽、特拉特斯政策
    defaultSecondaryIds: ["map_sustain", "shrines_utility"],
    defaultVariants: {
      "61698": 50909, // 融合世界 -> 驻有佣兵几率 +20%
      "33916": 43936, // 家族霸权 -> 女巫（默认可随时画布切换）
      "16487": 64303, // 特拉特斯政策 -> 降低力量倾向
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "any",
      mapHint: "T16 稀有图 · 堆高恶名度冲 3 暗金掉落",
      mapHintEn: "Rare T16 · Stack infamy for 3-unique drops",
    },
  },
  {
    id: "torment",
    name: "苦痛罪魂附身",
    nameEn: "Torment Spirits",
    categoryId: "torment",
    summary: "拉满罪魂出现率、稀有怪与首领附身、击杀释放掘出额外稀有怪及特定高价值罪魂定向。",
    tags: ["稀有度增幅", "打宝", "高回报"],
    coreNodeIds: ["9345", "5239", "30484"], // 神秘集会、降灵、无情折磨
    recommendedNodeIds: ["39402", "55213", "12887"], // 惊扰亡者、宿命相遇、融合现实(罪魂)
    optionalNodeIds: ["875", "63533"], // 灵魂迁徙、现实束缚
    defaultSecondaryIds: ["map_sustain", "shrines_utility"],
    defaultVariants: {
      "55213": 59843, // 宿命相遇 -> 罪魂：盗用者
      "63533": 42022, // 现实束缚 -> 罪魂伤害免疫
      "12887": 57448, // 融合现实 -> 罪魂溢出几率 +50%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1, whenMultiplying: true }],
      extras: [],
      influence: "any",
      mapHint: "T16 高稀有度 · 注意罪魂附身 Boss 爆发",
      mapHintEn: "T16 high IIR · Watch ghosted boss burst",
    },
  },
  {
    id: "rare_stacking",
    name: "稀有怪堆叠",
    nameEn: "Rare Monster Stacking",
    categoryId: "rare_monsters",
    smallPoolMode: "selected_clusters",
    summary: "军团 + 深渊 + 怪群增益 + 倍增词缀三线满堆叠，配合蓝王最大化终局稀有怪密度与爆率（可选叠加沙海幻境）。",
    tags: ["3.30终局", "三线堆叠", "高密度"],
    coreNodeIds: ["10029", "50511", "29909", "57566", "30266"], // 领袖之才、指挥链、深渊大军、无尽兽群、倍增词缀
    recommendedNodeIds: ["51572", "19675", "39380", "16298"], // 额外补给、黑暗崛起、成双成对、残缺倒影
    optionalNodeIds: ["60491", "777", "39977", "36900", "9856", "13833"], // 持久斗争、久经战阵、血仇(变体)、地下宝藏、觉醒黑渊、无序
    defaultSecondaryIds: ["monster_pack_boost", "explicit_mod_effect", "eater_of_worlds"],
    defaultVariants: {
      "39977": 64739, // 血仇 -> 马拉克斯军队 +60%
    },
    mapSetup: {
      threads: [
        { kind: "fixed", id: "legion", count: 8 },
        { kind: "fixed", id: "abyss", count: 8 },
        { kind: "fixed", id: "bestiary", count: 8, altIds: ["breach"] },
      ],
      extras: [],
      influence: "eater",
      mapHint: "T16.5 / T17 8词开阔图 · 30%+ 群规模",
      mapHintEn: "8-mod open T16.5 / T17 · 30%+ pack size",
    },
  },
  {
    id: "nightmare_boss_rush",
    name: "噩梦 / T17 速刷 Boss",
    nameEn: "Nightmare / T17 Boss Rush",
    categoryId: "maps",
    summary: "现实浮现 + 倍增词缀 + 地图外延词缀 + 蓝王（不走贤主见证），3 条最便宜丝线直冲噩梦 / T17 首领与异象。",
    tags: ["3.30终局", "T17速刷", "蓝王"],
    coreNodeIds: ["64222", "30266", "34393", "25273"], // 现实浮现、倍增词缀、众词归一、侵略之敌
    recommendedNodeIds: ["28477", "27792", "53876", "61358"], // 恶性词缀(变体)、微操、啾鸣勇士、塑造世界
    optionalNodeIds: ["12651", "18476", "121", "43903", "24609", "35608", "6530"], // 往日遗骸、征服征服者、生动回忆、塑造山脉、塑造天空、塑造深谷
    defaultSecondaryIds: ["explicit_mod_effect", "eater_of_worlds"],
    defaultVariants: {
      "28477": 49076, // 恶性词缀 -> 前缀效果 +25%
    },
    mapSetup: {
      threads: [{ kind: "cheapest", slots: 3, count: 1 }],
      extras: [],
      influence: "eater",
      mapHint: "T17 堡垒 / T16.5 速通首领 · 洗更多地图/通货",
      mapHintEn: "T17 Fortress / T16.5 boss rush · Roll more maps/currency",
    },
  },
  {
    id: "stacked_deck",
    name: "命运牌组（回廊余烬）",
    nameEn: "Stacked Deck (Cloister)",
    categoryId: "divination",
    smallPoolMode: "selected_clusters",
    summary: "命运卡 + 驱灵祭坛 + 怪群增益 + 倍增词缀 + 红王，搭配回廊之不灭余烬稳定量产命运牌组。",
    tags: ["命运牌组", "稳定打金", "红王"],
    coreNodeIds: ["7791", "58081", "12483", "30266"], // 内脏占卜、神秘奉献、血之契约、倍增词缀
    recommendedNodeIds: ["13390", "13540", "17785", "39380"], // 逆转预言、灵活信条、丧葬仪式、成双成对
    optionalNodeIds: ["36701", "11313", "59989", "16298", "8247"], // 严苛贡品、应献之祭、深厚血脉、残缺倒影、团结一心
    defaultSecondaryIds: ["monster_pack_boost", "explicit_mod_effect", "searing_exarch"],
    defaultVariants: {},
    mapSetup: {
      threads: [
        { kind: "fixed", id: "ritual", count: 1 },
        { kind: "cheapest", slots: 2, count: 1 },
      ],
      extras: [{ id: "allflame_cloister", count: 1 }],
      influence: "exarch",
      mapHint: "T16 8词高群规模 · 狭小高密度图（剧毒林谷）",
      mapHintEn: "8-mod T16 high pack size · Dense map (Toxic Sewer)",
    },
  },
];

/**
 * 3.30 副玩法与通用增益模块（覆盖全量 38 个官方机制，可与任意主玩法自由组合）。
 */
export const SECONDARY_MODULES = [
  {
    id: "map_sustain",
    name: "掉图与地图升阶",
    nameEn: "Map Sustain & Tier Upgrade",
    group: "utility",
    categoryIds: ["maps"],
    summary: "补足 1-15 阶地图升阶与地图掉落数量，保证刷图永不断图。",
    coreNodeIds: ["24609", "35608", "61358"], // 塑造山脉(207)、塑造天空、塑造世界
    optionalNodeIds: ["43903"], // 塑造山脉(239)
    defaultVariants: {},
  },
  {
    id: "explicit_mod_effect",
    name: "地图外延词缀效果",
    nameEn: "Map Explicit Modifier Effect",
    group: "utility",
    categoryIds: ["maps"],
    summary: "堆叠地图词缀效果放大数量、稀有度与怪物群规模（注意反伤/减抗等高危词缀也会放大）。",
    coreNodeIds: ["34393", "25273", "28477"], // 众词归一、侵略之敌、恶性词缀
    recommendedNodeIds: ["30266"], // 倍增词缀（成型预算自然点出，不挤占 65/95 核心大点）
    optionalNodeIds: ["6530"], // 塑造深谷
    defaultVariants: {
      "28477": 49076, // 恶性词缀 -> 前缀效果 +25%
    },
  },
  {
    id: "threads_drop",
    name: "丝线掉落与复用",
    nameEn: "Threads Drop & Sustain",
    group: "utility",
    categoryIds: ["threads"],
    summary: "提升 3.30 丝线掉落几率、首领额外丝线与地图装置 20% 不消耗丝线。",
    coreNodeIds: ["64462", "53876", "27792"], // 增幅神器、啾鸣勇士、微操
    optionalNodeIds: ["34352", "54685", "61484"], // 宏伟珍宝库、右旋丝线、左旋丝线
    defaultVariants: {
      "54685": 52289, // 右旋丝线 -> 裂隙
      "61484": 44328, // 左旋丝线 -> 军团
    },
  },
  {
    id: "atlas_anomalies",
    name: "异界异象与塑造",
    nameEn: "Atlas Anomalies",
    group: "utility",
    categoryIds: ["atlas_anomalies"],
    summary: "提高异界图鉴异象显现几率，可选虚幻异常切换为完成塑造之域目标触发。",
    coreNodeIds: ["64222"], // 现实浮现
    optionalNodeIds: ["30545"], // 虚幻异常
    defaultVariants: {},
  },
  {
    id: "divination_cards",
    name: "命运卡与窥视宝珠",
    nameEn: "Divination Cards",
    group: "utility",
    categoryIds: ["divination"],
    summary: "额外 4 组命运眷顾魔法怪群与 T14+ 窥视宝珠掉落。",
    coreNodeIds: ["7791", "13390"], // 内脏占卜、逆转预言
    optionalNodeIds: ["33837"], // 预定命运
    defaultVariants: {},
  },
  {
    id: "gold_unwavering",
    name: "金币与坚决凝望",
    nameEn: "Gold & Unwavering Vision",
    group: "utility",
    categoryIds: ["gold"],
    summary: "传奇怪物双倍金币 + 坚决凝望（75% 丝线转金币且单一丝线额外 +2），适合君锋镇缺金币玩家。",
    coreNodeIds: ["64052", "28505"], // 鎏金护甲、脑满肠肥
    optionalNodeIds: ["65225"], // 坚决凝望
    defaultVariants: {},
  },
  {
    id: "monster_pack_boost",
    name: "怪群增益（稀/魔/传）",
    nameEn: "Rare/Magic/Unique Packs",
    group: "utility",
    categoryIds: ["rare_monsters", "magic_monsters", "unique_monsters"],
    summary: "复制地图稀有怪、追加镜像稀有群、提升魔法怪群规模并强化传奇怪词缀与经验。",
    coreNodeIds: ["39380", "16298", "59989"], // 成双成对、残缺倒影、深厚血脉
    optionalNodeIds: ["8247", "13833", "44946", "17584"], // 团结一心、无序、恐惧之巅、真实恐惧
    defaultVariants: {},
  },
  {
    id: "guardian_boss_maps",
    name: "守卫与虚空忆境图",
    nameEn: "Guardians & Synthesis Maps",
    group: "utility",
    categoryIds: ["shaper_elder", "conquerors", "synthesis"],
    summary: "让地图最终首领额外掉落塑界/裂界守卫图、征服者地图与虚空忆境地图，适配任意策略顺路摸图。",
    coreNodeIds: ["12651", "18476", "121"], // 往日遗骸、征服征服者、生动回忆
    optionalNodeIds: [],
    defaultVariants: {},
  },
  {
    id: "searing_exarch",
    name: "红王祭坛（焚界者）",
    nameEn: "The Searing Exarch Altars",
    group: "influence",
    categoryIds: ["searing_exarch"],
    summary: "焚界者初次出现 50% 立即刷祭坛、余烬复制与双倍进度（适合稳健收混沌石/六分仪类通货）。",
    coreNodeIds: ["55003", "37197"], // 黎明之光、总督御令
    optionalNodeIds: ["54499", "27261", "48336"], // 火焰洗礼、星界降临、宇宙之怒
    defaultVariants: {
      "27261": 24486, // 星界降临 -> 受影响的怪物
    },
  },
  {
    id: "eater_of_worlds",
    name: "蓝王祭坛（灭界者）",
    nameEn: "The Eater of Worlds Altars",
    group: "influence",
    categoryIds: ["eater_of_worlds"],
    summary: "提高灭界者祭坛几率、溶液复制与古神凝视 50% 正面增幅（冲神圣石祭坛与数量加成）。",
    coreNodeIds: ["41053", "28157"], // 猎人之影、野蛮生长
    optionalNodeIds: ["8182", "27261", "33008"], // 酸蚀、星界降临、古神凝视
    defaultVariants: {
      "27261": 24486, // 星界降临 -> 受影响的怪物
    },
  },
  {
    id: "maven_witness",
    name: "贤主见证（多Boss）",
    nameEn: "Maven Witness & Destructive Play",
    group: "influence",
    categoryIds: ["maps", "shaper_elder", "conquerors", "synthesis"],
    summary: "贤主见证额外召唤 1~3 首领 + 10% 额外见证进度 + 守卫图掉落（需关闭红/蓝王影响）。",
    coreNodeIds: ["34384", "18900"], // 毁灭游戏、大玩具
    optionalNodeIds: ["12651", "18476", "121"], // 往日遗骸、征服征服者、生动回忆
    defaultVariants: {},
  },
  {
    id: "mirage",
    name: "沙海幻境",
    nameEn: "Mirage",
    group: "special",
    categoryIds: ["mirage"],
    summary: "拉满地图出现沙海幻境的几率（海市蜃楼 + 时光之沙，并自动将外来实体偏向沙海幻境）。",
    coreNodeIds: ["20929", "14203"], // 海市蜃楼、时光之沙
    optionalNodeIds: ["712"], // 外来实体 -> 沙海幻境 +40%
    defaultVariants: {
      "712": 8618, // 外来实体 -> 沙海幻境 +40%
    },
  },
  {
    id: "delirium",
    name: "惊悸迷雾",
    nameEn: "Delirium",
    group: "special",
    categoryIds: ["delirium"],
    summary: "大幅提高地图出现惊悸迷雾之镜的几率（毕生所求 + 坠入疯狂 + 外来实体迷雾偏向）。",
    coreNodeIds: ["42605", "15324"], // 毕生所求、坠入疯狂
    optionalNodeIds: ["712"], // 外来实体 -> 惊悸迷雾之镜 +40%
    defaultVariants: {
      "712": 17864, // 外来实体 -> 惊悸迷雾之镜 +40%
    },
  },
  {
    id: "viridian_wildwood",
    name: "翠绿荒林",
    nameEn: "Viridian Wildwood",
    group: "special",
    categoryIds: ["viridian_wildwood"],
    summary: "拉满维里迪安荒林出现率（神秘森林 + 暮光幽谷 + 外来实体荒林偏向），高收益鬼灵增幅。",
    coreNodeIds: ["3814", "15434"], // 神秘森林、暮光幽谷
    optionalNodeIds: ["712"], // 外来实体 -> 维里迪安荒林 +40%
    defaultVariants: {
      "712": 61631, // 外来实体 -> 维里迪安荒林 +40%
    },
  },
  {
    id: "beyond",
    name: "超越恶魔",
    nameEn: "Beyond",
    group: "special",
    categoryIds: ["beyond"],
    summary: "拉满恶魔唤魂者出现率（血之香 + 帷幕破碎 + 外来实体超越偏向），叠满怪物密度与污秽通货。",
    coreNodeIds: ["43055", "11966"], // 血之香、帷幕破碎
    optionalNodeIds: ["712"], // 外来实体 -> 恶魔唤魂者 +40%
    defaultVariants: {
      "712": 40579, // 外来实体 -> 恶魔唤魂者 +40%
    },
  },
  {
    id: "sentinels",
    name: "近卫护卫",
    nameEn: "Sentinels",
    group: "special",
    categoryIds: ["sentinels"],
    summary: "拉满埋藏护卫出现率（远古科技 + 出土构造体 + 外来实体埋藏护卫偏向）。",
    coreNodeIds: ["40045", "40046"], // 远古科技、出土构造体
    optionalNodeIds: ["712"], // 外来实体 -> 埋藏护卫 +40%
    defaultVariants: {
      "712": 50999, // 外来实体 -> 埋藏护卫 +40%
    },
  },
  {
    id: "atlas_memories",
    name: "异界回忆",
    nameEn: "Atlas Memories",
    group: "special",
    categoryIds: ["atlas_memories"],
    summary: "装备回忆束丝数量 50% 特别幸运，并可搭配化形定向压低不需要的回忆轨迹。",
    coreNodeIds: ["42908"], // 往昔之握
    optionalNodeIds: ["5723", "40503", "58502"], // 文明出身、创伤经历、不忘的和蔼
    defaultVariants: {},
  },
  {
    id: "labyrinth",
    name: "试炼迷宫",
    nameEn: "Labyrinth Trials",
    group: "special",
    categoryIds: ["labyrinth"],
    summary: "提升升华试炼出现几率并有 25% 产出改良的女神祭品（适合开荒摸升华/刷高级女神祭品）。",
    coreNodeIds: ["39180"], // 荣耀试炼
    optionalNodeIds: [],
    defaultVariants: {},
  },
  {
    id: "shrines_utility",
    name: "神龛增怪补强",
    nameEn: "Shrines Utility",
    group: "mechanic",
    categoryIds: ["shrines"],
    summary: "少量点数换取神龛出现率、双神龛 Buff 与守卫怪物群，显著提升移速与生存。",
    coreNodeIds: ["20503", "24679"], // 祈求、汇聚
    optionalNodeIds: ["1928"], // 力量沉溺
    defaultVariants: {},
  },
  {
    id: "strongboxes_utility",
    name: "保险箱顺手摸",
    nameEn: "Strongboxes Utility",
    group: "mechanic",
    categoryIds: ["strongboxes"],
    summary: "低成本补齐保险箱出现率与稀有/再开，顺路摸箱子提升惊喜掉落。",
    coreNodeIds: ["60117", "22597"], // 双重诱惑、保险措施
    optionalNodeIds: ["63738"], // 秘密暗格
    defaultVariants: {},
  },
  {
    id: "essence_utility",
    name: "精华顺手摸",
    nameEn: "Essence Utility",
    group: "mechanic",
    categoryIds: ["essence"],
    summary: "顺路点出高产精华与最高阶保底，刷其他策略时顺手收高阶精华。",
    coreNodeIds: ["9419", "55696"], // 高产精华、增幅活力
    optionalNodeIds: ["26310"], // 水晶格
    defaultVariants: {},
  },
  {
    id: "torment_utility",
    name: "罪魂顺手摸",
    nameEn: "Torment Utility",
    group: "mechanic",
    categoryIds: ["torment"],
    summary: "低成本补充罪魂出现率与 5 只稀有怪附身，顺路拉高稀有怪掉落品质。",
    coreNodeIds: ["9345", "5239"], // 神秘集会、降灵
    optionalNodeIds: ["30484", "12887"], // 无情折磨、融合现实(罪魂+50%)
    defaultVariants: {
      "12887": 57448, // 融合现实 -> 罪魂溢出几率 +50%
    },
  },
];

/**
 * 策略与模块互斥关系定义。
 */
export const MUTUAL_EXCLUSION_RULES = [
  {
    id: "exarch_vs_eater",
    left: ["searing_exarch"],
    right: ["eater_of_worlds"],
    reason: "焚界者（红王）与灭界者（蓝王）地图影响无法在同一张地图同时生效，已保留先选势力并移除冲突项。",
  },
  {
    id: "maven_vs_eldritch",
    left: ["maven_witness", "destructive_boss"],
    right: ["searing_exarch", "eater_of_worlds"],
    reason: "贤主见证（毁灭游戏）与红王/蓝王古灵影响在地图装置上三选一互斥，已保留主策略优先势力。",
  },
  {
    id: "unwavering_vs_threads",
    left: ["gold_unwavering"],
    right: ["threads_drop"],
    reason: "坚决凝望会将 75% 找到的丝线转化为金币，与专刷丝线掉落策略目标冲突，已保留优先模块。",
  },
];

export const STRATEGY_BY_ID = new Map(MAIN_STRATEGIES.map((s) => [s.id, s]));
export const SECONDARY_BY_ID = new Map(SECONDARY_MODULES.map((m) => [m.id, m]));

/**
 * 获取全部 33 个变体大点及其所有可选子项（用于画布交互切换）。
 */
export function getAllVariantNodes(graph, lang = "zh") {
  const isEn = lang === "en";
  return graph.variantIds.map((id) => {
    const node = graph.getNode(id);
    return {
      nodeId: id,
      name: isEn ? node.nameEn || node.name : node.name,
      nameEn: node.nameEn,
      categoryId: node.categoryId,
      categoryName: isEn ? node.categoryNameEn : node.categoryName,
      baseStats: isEn ? node.cleanStatsEn : node.cleanStats,
      options: node.variantEffects.map((ef) => ({
        effect: ef.effect,
        stats: isEn ? ef.cleanStatsEn : ef.cleanStats,
      })),
    };
  });
}

/**
 * 为已点亮的变体大点解析默认子项映射（优先级：用户显式指定 > 当前服实时行情最优 > 主策略推荐 > 副模块推荐 > 首个可用子项）。
 */
export function resolveVariantSelections(
  graph,
  allocatedNodeIds,
  {
    mainStrategyId = null,
    secondaryModuleIds = [],
    preferredVariants = {},
    marketRecommendedVariants = {}
  } = {}
) {
  const strategy = mainStrategyId ? STRATEGY_BY_ID.get(mainStrategyId) : null;
  const mergedDefaults = {};

  const secondaryList = Array.isArray(secondaryModuleIds) ? secondaryModuleIds : [];
  for (let i = secondaryList.length - 1; i >= 0; i -= 1) {
    const mod = SECONDARY_BY_ID.get(secondaryList[i]);
    if (mod?.defaultVariants) {
      Object.assign(mergedDefaults, mod.defaultVariants);
    }
  }
  if (strategy?.defaultVariants) {
    Object.assign(mergedDefaults, strategy.defaultVariants);
  }

  const result = {};
  for (const rawId of allocatedNodeIds || []) {
    const id = String(rawId);
    const node = graph.getNode(id);
    if (!node || !node.isVariant || !node.variantEffects?.length) continue;

    const validEffectIds = new Set(node.variantEffects.map((ef) => ef.effect));
    const userPref = preferredVariants?.[id] != null ? Number(preferredVariants[id]) : null;
    const marketPref =
      marketRecommendedVariants?.[id] != null ? Number(marketRecommendedVariants[id]) : null;
    const defaultPref = mergedDefaults[id] != null ? Number(mergedDefaults[id]) : null;

    if (userPref && validEffectIds.has(userPref)) {
      result[id] = userPref;
    } else if (marketPref && validEffectIds.has(marketPref)) {
      result[id] = marketPref;
    } else if (defaultPref && validEffectIds.has(defaultPref)) {
      result[id] = defaultPref;
    } else {
      result[id] = node.variantEffects[0].effect;
    }
  }

  return result;
}

/**
 * 核心属性正则汇总规则（基于 3.30 真实简体中文词缀文本验证）。
 */
const STAT_AGGREGATION_RULES = [
  {
    key: "explicit_mod_effect",
    label: "地图外延词缀效果",
    labelEn: "Map Explicit Modifier Effect",
    unit: "%",
    category: "maps",
    priority: 100,
    re: /你地图上外延词缀的效果提高\s*(\d+)%/,
  },
  {
    key: "explicit_mod_effect_per_mod",
    label: "每条词缀额外词缀效果",
    labelEn: "Mod Effect per Explicit Mod",
    unit: "%/词缀",
    category: "maps",
    priority: 98,
    re: /每有一个地图外延词缀，你地图的词缀效果提高\s*(\d+)%/,
  },
  {
    key: "explicit_mod_effect_per_thread",
    label: "每种丝线额外词缀效果",
    labelEn: "Mod Effect per Thread Type",
    unit: "%/丝线",
    category: "maps",
    priority: 96,
    re: /与地图一同使用的每种不同丝线，使你地图的外延词缀效果提高\s*(\d+)%/,
  },
  {
    key: "map_prefix_or_suffix_effect",
    label: "地图前/后缀效果提升",
    labelEn: "Map Prefix/Suffix Effect",
    unit: "%",
    category: "maps",
    priority: 95,
    re: /地图上的[前后]缀效果提高\s*(\d+)%/,
  },
  {
    key: "map_tier_upgrade",
    label: "1-15 阶地图掉落升阶几率",
    labelEn: "Map Drop Tier Upgrade Chance",
    unit: "%",
    category: "maps",
    priority: 94,
    re: /发现的\s*1-15\s*阶地图有\s*(\d+)%\s*的几率提高\s*1\s*阶/,
  },
  {
    key: "map_drop_quantity",
    label: "地图掉落数量提高",
    labelEn: "Maps Found Quantity",
    unit: "%",
    category: "maps",
    priority: 92,
    re: /你地图中找到的地图数量提高\s*(\d+)%/,
  },
  {
    key: "pack_size",
    label: "地图怪物群规模提高",
    labelEn: "Monster Pack Size",
    unit: "%",
    category: "maps",
    priority: 90,
    re: /你地图内的怪物群规模提高\s*(\d+)%/,
  },
  {
    key: "item_rarity",
    label: "地图物品稀有度提高",
    labelEn: "Item Rarity in Maps",
    unit: "%",
    category: "maps",
    priority: 88,
    re: /地图内的物品稀有度提高\s*(\d+)%/,
  },
  {
    key: "threads_quantity",
    label: "丝线掉落数量提高",
    labelEn: "Threads Found Quantity",
    unit: "%",
    category: "threads",
    priority: 86,
    re: /地图中找到的丝线数量提高\s*(\d+)%/,
  },
  {
    key: "rare_monsters",
    label: "地图稀有怪物数量提高",
    labelEn: "Rare Monsters in Maps",
    unit: "%",
    category: "monsters",
    priority: 84,
    re: /你地图内的稀有怪物数量提高\s*(\d+)%/,
  },
  {
    key: "magic_monsters",
    label: "地图魔法怪物数量提高",
    labelEn: "Magic Monsters in Maps",
    unit: "%",
    category: "monsters",
    priority: 82,
    re: /你地图内的魔法怪物数量提高\s*(\d+)%/,
  },
  {
    key: "strongbox_chance",
    label: "保险箱溢出出现几率",
    labelEn: "Strongbox Surpassing Chance",
    unit: "%",
    category: "strongboxes",
    priority: 80,
    re: /地图中有\s*\+(\d+)%\s*溢出几率包含一个保险箱/,
  },
  {
    key: "strongbox_reopen",
    label: "保险箱再次开启几率",
    labelEn: "Strongbox Reopen Chance",
    unit: "%",
    category: "strongboxes",
    priority: 79,
    re: /在地图内打开的保险箱有\s*(\d+)%\s*的几率再打开一次/,
  },
  {
    key: "essence_chance",
    label: "精华（被囚禁怪物）溢出几率",
    labelEn: "Essence Surpassing Chance",
    unit: "%",
    category: "essence",
    priority: 78,
    re: /地图中有\s*\+(\d+)%\s*溢出几率包含一个被囚禁的怪物/,
  },
  {
    key: "shrine_chance",
    label: "神龛溢出出现几率",
    labelEn: "Shrine Surpassing Chance",
    unit: "%",
    category: "shrines",
    priority: 76,
    re: /地图中有\s*\+(\d+)%\s*溢出几率包含一个神龛/,
  },
  {
    key: "sacred_flora_chance",
    label: "神圣植物溢出出现几率",
    labelEn: "Sacred Flora Surpassing Chance",
    unit: "%",
    category: "sacred_flora",
    priority: 75,
    re: /地图中有\s*\+(\d+)%\s*溢出几率包含神圣植物/,
  },
  {
    key: "rogue_exile_chance",
    label: "盗贼流放者溢出几率",
    labelEn: "Rogue Exile Surpassing Chance",
    unit: "%",
    category: "rogue_exiles",
    priority: 74,
    re: /地图中有\s*\+(\d+)%\s*溢出几率包含一个盗贼流放者/,
  },
  {
    key: "torment_chance",
    label: "罪魂溢出出现几率",
    labelEn: "Tormented Spirit Surpassing Chance",
    unit: "%",
    category: "torment",
    priority: 72,
    re: /地图中有\s*\+(\d+)%\s*溢出几率被一个罪魂纠缠/,
  },
  {
    key: "ore_chance",
    label: "君锋矿脉出现几率",
    labelEn: "Ore Deposit Chance",
    unit: "%",
    category: "settlers",
    priority: 70,
    re: /地图内有矿脉的几率\s*\+(\d+)%/,
  },
  {
    key: "mercenary_chance",
    label: "地图驻有佣兵几率",
    labelEn: "Mercenary Chance",
    unit: "%",
    category: "mercenaries",
    priority: 69,
    re: /你的地图有\s*\+(\d+)%\s*的几率驻有佣兵/,
  },
  {
    key: "anomaly_chance",
    label: "异界异象显现几率",
    labelEn: "Atlas Anomaly Chance",
    unit: "%",
    category: "atlas_anomalies",
    priority: 68,
    re: /你地图中显现异界图鉴异象的几率提高\s*(\d+)%/,
  },
  {
    key: "divination_quantity",
    label: "命运卡掉落数量提高",
    labelEn: "Divination Cards Found",
    unit: "%",
    category: "divination",
    priority: 66,
    re: /你的地图中找到的命运卡数量提高\s*(\d+)%/,
  },
  {
    key: "ritual_tribute",
    label: "驱灵祭坛贡品获取增加",
    labelEn: "Ritual Tribute Gained",
    unit: "%",
    category: "ritual",
    priority: 65,
    re: /在地图内驱灵祭坛上献祭怪物提供的贡品增加\s*(\d+)%/,
  },
  {
    key: "ultimatum_duplicate",
    label: "致命贪婪奖励复制几率",
    labelEn: "Ultimatum Reward Duplicate Chance",
    unit: "%",
    category: "ultimatum",
    priority: 64,
    re: /地图内的致命贪婪奖励有\s*(\d+)%\s*的几率被复制/,
  },
  {
    key: "exarch_pack_size",
    label: "焚界者影响怪群规模",
    labelEn: "Searing Exarch Pack Size",
    unit: "%",
    category: "searing_exarch",
    priority: 62,
    re: /受焚界者影响的怪物群的规模提高\s*(\d+)%/,
  },
  {
    key: "eater_pack_size",
    label: "灭界者影响怪群规模",
    labelEn: "Eater of Worlds Pack Size",
    unit: "%",
    category: "eater_of_worlds",
    priority: 62,
    re: /受到灭界者影响的怪物群的规模扩大\s*(\d+)%/,
  },
  {
    key: "expedition_logbook",
    label: "先祖秘藏日志掉落数量",
    labelEn: "Expedition Logbook Quantity",
    unit: "%",
    category: "expedition",
    priority: 60,
    re: /先祖秘藏日志数量提高\s*(\d+)%/,
  },
  {
    key: "delirium_chance",
    label: "惊悸迷雾之镜出现几率",
    labelEn: "Mirror of Delirium Chance",
    unit: "%",
    category: "delirium",
    priority: 58,
    re: /地图内有惊悸迷雾之镜的几率提高\s*(\d+)%/,
  },
  {
    key: "mirage_chance",
    label: "沙海幻境出现几率",
    labelEn: "Mirage Chance",
    unit: "%",
    category: "mirage",
    priority: 56,
    re: /地图中包含沙海幻境的几率提高\s*(\d+)%/,
  },
  {
    key: "wildwood_chance",
    label: "维里迪安荒林出现几率",
    labelEn: "Viridian Wildwood Chance",
    unit: "%",
    category: "viridian_wildwood",
    priority: 55,
    re: /地图中包含维里迪安荒林的几率提高\s*(\d+)%/,
  },
  {
    key: "beyond_chance",
    label: "超越（恶魔唤魂者）几率",
    labelEn: "Beyond (Demonic Evocator) Chance",
    unit: "%",
    category: "beyond",
    priority: 54,
    re: /地图中包含恶魔唤魂者的几率提高\s*(\d+)%/,
  },
  {
    key: "sentinels_chance",
    label: "近卫（埋藏护卫）几率",
    labelEn: "Buried Sentinel Chance",
    unit: "%",
    category: "sentinels",
    priority: 53,
    re: /地图中包含埋藏护卫的几率提高\s*(\d+)%/,
  },
];

/**
 * 收集已点节点（含所选变体子项）的全部清洗后中文词缀行。
 */
function collectAllocatedCleanStats(allocatedNodeIds, variants, graph) {
  const lines = [];
  const nodeSet = new Set([...(allocatedNodeIds || [])].map(String));

  for (const id of nodeSet) {
    const node = graph.getNode(id);
    if (!node || !node.isAllocatable || node.isStart) continue;
    for (const s of node.cleanStats || []) {
      lines.push(s.replace(/\n/g, " "));
    }
    if (node.isVariant && variants?.[id] != null) {
      const effId = Number(variants[id]);
      const found = node.variantEffects.find((ef) => ef.effect === effId);
      if (found) {
        for (const s of found.cleanStats || []) {
          lines.push(s.replace(/\n/g, " "));
        }
      }
    }
  }
  return lines;
}

/**
 * 核心属性汇总器：从已点节点的真实词缀与已选变体词缀中聚合高频核心指标。
 */
export function summarizeAtlasStats(allocatedNodeIds, variants, graph, lang = "zh") {
  const isEn = lang === "en";
  const lines = collectAllocatedCleanStats(allocatedNodeIds, variants, graph);
  const totals = new Map();

  for (const line of lines) {
    for (const rule of STAT_AGGREGATION_RULES) {
      const m = line.match(rule.re);
      if (m) {
        const val = Number(m[1]);
        if (Number.isFinite(val)) {
          totals.set(rule.key, (totals.get(rule.key) || 0) + val);
        }
      }
    }
  }

  const summary = [];
  for (const rule of STAT_AGGREGATION_RULES) {
    const value = totals.get(rule.key);
    if (!value) continue;
    summary.push({
      key: rule.key,
      label: isEn ? rule.labelEn : rule.label,
      value,
      unit: rule.unit,
      formatted: `+${value}${rule.unit}`,
      category: rule.category,
      priority: rule.priority,
    });
  }

  summary.sort((a, b) => b.priority - a.priority || b.value - a.value);
  return summary;
}

/**
 * BD 避坑 / 刷图风险扫描器：
 * 严格基于已点真实基石、高危大点与累计外延词缀数值生成客观风险提示；无风险时返回空数组。
 */
export function analyzeAtlasRisks(allocatedNodeIds, variants, graph, lang = "zh") {
  const isEn = lang === "en";
  const nodeSet = new Set([...(allocatedNodeIds || [])].map(String));
  const warnings = [];

  const stats = summarizeAtlasStats(allocatedNodeIds, variants, graph, "zh");
  const statMap = new Map(stats.map((s) => [s.key, s.value]));

  // 1. 地图外延词缀效果堆高风险（估算按常见 6 词缀红图折算）
  const flatModEffect = statMap.get("explicit_mod_effect") || 0;
  const perModEffect = statMap.get("explicit_mod_effect_per_mod") || 0;
  const perThreadEffect = statMap.get("explicit_mod_effect_per_thread") || 0;
  const prefixSuffixEffect = statMap.get("map_prefix_or_suffix_effect") || 0;
  const estimatedModEffect =
    flatModEffect + perModEffect * 6 + perThreadEffect * 2 + Math.round(prefixSuffixEffect * 0.5);

  if (estimatedModEffect >= 20 || prefixSuffixEffect >= 25) {
    const triggers = ["34393", "25273", "28477", "30266", "2929", "3939", "29605", "31171", "50686", "50896", "57123", "58023"]
      .filter((id) => nodeSet.has(id));
    warnings.push({
      id: "high_explicit_mod_effect",
      severity: estimatedModEffect >= 35 ? "high" : "medium",
      title: isEn ? "Amplified Map Explicit Modifiers" : "地图外延词缀效果堆高",
      detail: isEn
        ? `Estimated +${estimatedModEffect}% map modifier effect amplifies dangerous mods (reflect, -max res, no regen, reduced recovery).`
        : `当前外延词缀增幅折算约 +${estimatedModEffect}%（含每词缀/前后缀加成），会同步放大反射、减最大抗性、无法回复与怪物暴击等词缀，洗图务必过滤致命词缀。`,
      triggerNodeIds: triggers,
    });
  }

  // 2. 逐基石/高危大点精准扫描
  const NODE_RISK_RULES = [
    {
      nodeId: "13802",
      id: "extreme_archaeology",
      severity: "high",
      title: "极限考古一炸易出免疫",
      titleEn: "Extreme Archaeology Immunity Risk",
      detail: "单发大范围炸药会同时引爆全部残骸，一旦炸中「怪物免疫你的主要伤害类型」残骸将直接无法击杀，下炸弹前必须看清黄色免疫词缀。",
      detailEn: "Single huge explosive can easily hit damage immunity remnants; inspect yellow mods carefully before detonating.",
    },
    {
      nodeId: "34384",
      id: "destructive_play",
      severity: "medium",
      title: "毁灭游戏多 Boss 单体压力",
      titleEn: "Destructive Play Multi-Boss Pressure",
      detail: "贤主见证会额外召唤 1~3 个继承地图词缀的异界首领，需确保 BD 具备足够单体爆发与防猝死能力，且记得开启贤主见证。",
      detailEn: "Maven summons 1-3 extra map bosses inheriting map modifiers; requires solid single-target DPS and defences.",
    },
    {
      nodeId: "34389",
      id: "twist_of_fate",
      severity: "high",
      title: "扭转命运随机重洗地图词缀",
      titleEn: "Twist of Fate Randomizes Corrupted Maps",
      detail: "开启腐化稀有地图时会随机重洗并额外附带 1~3 条不可预知词缀，仅建议无视反射/无法偷取/无法回复的全能 BD 使用。",
      detailEn: "Randomizes corrupted rare maps with 1-3 extra mods; only safe for builds immune to most map mods.",
    },
    {
      nodeId: "65225",
      id: "unwavering_vision",
      severity: "info",
      title: "坚决凝望会将 75% 丝线转为金币",
      titleEn: "Unwavering Vision Converts 75% Threads to Gold",
      detail: "地图中只能施加 1 种丝线且 75% 掉落丝线转化为金币，会显著减少可交易丝线产出（适合缺金币/单丝线轻操作流派）。",
      detailEn: "Limits maps to one Thread type and converts 75% of found Threads into Gold.",
    },
    {
      nodeId: "33008",
      id: "eldritch_gaze",
      severity: "medium",
      title: "古神凝视叠加额外祭坛负面词缀",
      titleEn: "Eldritch Gaze Extra Altar Downsides",
      detail: "灭界者祭坛将附带额外负面词缀（如降冰/电抗、减防御等），点祭坛前务必看清副作用防止暴毙。",
      detailEn: "Eater altars gain additional downsides; read altar negatives carefully.",
    },
    {
      nodeId: "48336",
      id: "wrath_of_cosmos",
      severity: "medium",
      title: "宇宙之怒使祭坛负面效果翻倍",
      titleEn: "Wrath of the Cosmos Doubles Altar Downsides",
      detail: "焚界者祭坛触发双正面时负面效果提高 100%（减火抗/混沌抗、陨石等伤害剧增），注意抗性溢出与走位。",
      detailEn: "Searing Exarch altar downsides are 100% increased when an extra upside appears.",
    },
    {
      nodeId: "36386",
      id: "dance_of_destruction",
      severity: "medium",
      title: "毁灭之舞使怪物伤害总增 25%",
      titleEn: "Dance of Destruction +25% More Monster Damage",
      detail: "怪物血量降低 25% 但伤害总增 25%，脆皮流派在高压词缀下猝死率明显上升。",
      detailEn: "Monsters deal 25% more damage; risky for low-EHP builds.",
    },
    {
      nodeId: "9882",
      id: "gruelling_gauntlet",
      severity: "high",
      title: "煎熬试炼无法自选词缀且最高 13 轮",
      titleEn: "Gruelling Gauntlet Random 13 Rounds",
      detail: "致命贪婪每轮词缀随机生效且最多持续 13 轮（无首领），要求 BD 对各类试炼词缀与毁灭层数具备极高抗性。",
      detailEn: "Ultimatum modifiers are chosen randomly up to 13 rounds with no boss.",
    },
    {
      nodeId: "63781",
      id: "ruinous_wager",
      severity: "medium",
      title: "摧灭豪赌 7 层摧灭即失败",
      titleEn: "Ruinous Wager Ruin Failure Risk",
      detail: "致命贪婪怪物伤害减半但会施加摧灭，叠满 7 层直接判负，低闪避/站桩挨打 BD 需谨慎。",
      detailEn: "7 stacks of Ruin immediately fail the Ultimatum encounter.",
    },
    {
      nodeId: "57336",
      id: "crystal_resonance",
      severity: "medium",
      title: "水晶共振使地图 Boss 继承精华词缀",
      titleEn: "Crystal Resonance Empowered Map Boss",
      detail: "地图首领会获得你在图中击败的精华怪的随机精华词缀，若清完多只精华再进 Boss 房，首领爆发与硬度会暴涨。",
      detailEn: "Map Boss gains random Essence modifiers from defeated imprisoned monsters.",
    },
    {
      nodeId: "33837",
      id: "fate_bespoken",
      severity: "medium",
      title: "预定命运使 Boss 窃取命运卡并叠加坦度",
      titleEn: "Fate Bespoken Empowered Boss",
      detail: "地图掉落的命运卡全部被最终首领窃取并提高其韧性与伤害，若打不过 Boss 将损失整张图的命运卡。",
      detailEn: "Final Map Boss steals all divination cards and scales toughness/damage per card.",
    },
    {
      nodeId: "63753",
      id: "thorough_exploration",
      severity: "medium",
      title: "全面探险会以荒林鬼灵强化 Boss",
      titleEn: "Thorough Exploration Wisp-Empowered Boss",
      detail: "剩余怪物少于 50 只时地图最终首领会被荒林鬼灵强化，伤害与减伤大幅提高。",
      detailEn: "Final Map Boss becomes heavily empowered by Wildwood Wisps when <50 monsters remain.",
    },
    {
      nodeId: "1733",
      id: "arbitrary_tenets",
      severity: "info",
      title: "专断信条导致驱灵恩典价格剧烈波动",
      titleEn: "Arbitrary Tenets Volatile Ritual Costs",
      detail: "恩典成本在总降 90% 到总增 80% 间随机波动，高价大奖可能因加价买不起而错失（可延后留存）。",
      detailEn: "Ritual favour costs fluctuate between 90% less and 80% more.",
    },
  ];

  for (const rule of NODE_RISK_RULES) {
    if (nodeSet.has(rule.nodeId)) {
      warnings.push({
        id: rule.id,
        severity: rule.severity,
        title: isEn ? rule.titleEn : rule.title,
        detail: isEn ? rule.detailEn : rule.detail,
        triggerNodeIds: [rule.nodeId],
      });
    }
  }

  // 3. 互斥势力同时点出检测
  const hasExarch = ["48336", "37197", "54499", "55003"].some((id) => nodeSet.has(id));
  const hasEater = ["33008", "8182", "28157", "41053"].some((id) => nodeSet.has(id));
  if (hasExarch && hasEater) {
    warnings.push({
      id: "dual_eldritch_conflict",
      severity: "medium",
      title: isEn ? "Both Exarch & Eater Allocated" : "同时点出了焚界者与灭界者天赋",
      detail: isEn
        ? "Only one Eldritch influence can be active per map; points spent on the inactive influence provide no value."
        : "单张地图只能激活红王或蓝王其中一种势力，同时点出两系天赋会造成点数浪费。",
      triggerNodeIds: ["48336", "37197", "54499", "55003", "33008", "8182", "28157", "41053"].filter((id) =>
        nodeSet.has(id)
      ),
    });
  }

  return warnings;
}
