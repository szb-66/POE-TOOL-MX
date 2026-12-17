// Snapshot fixture extracted from git commit cdbc1331:src/domains/story/storyDefaultPresets.js (v1 builtin seed)
// Used by test/storyAutoAdvanceAndSplits.test.js to test v1 -> v2 migration without requiring deep git history in CI.

export const STORY_BUILTIN_SEED_VERSION = 1

export const BUILTIN_STORY_STANDARD_ID = 'builtin-story-standard'
export const BUILTIN_SKILL_CASTER_ID = 'builtin-skill-caster'
export const BUILTIN_SKILL_BOW_ID = 'builtin-skill-bow'
export const BUILTIN_SKILL_MELEE_ID = 'builtin-skill-melee'

const DEFAULT_STORY_CHAPTERS = Object.freeze([
  Object.freeze({
    key: 'act1',
    name: '第一章 · 狮眼守望',
    steps: Object.freeze([
      '暮光海滩：一路向右跑，途中拿技能石并击杀西拉克进狮眼守望，领初始技能与宝石。',
      '绝望岩滩：贴右上边缘直跑开 [开传送点]，直接进入海潮孤岛。',
      '海潮孤岛：环岛绕圈击杀冰寒之握拿医药箱，[回城/重登] 找奈莎领水银药剂与辅助石。',
      '传绝望岩滩进炙热盐沼：沿河道找齐 3 个恐喙鸟蛋（多在鸟巢聚落），开封印进水声之渊。',
      '水声之渊：进图先开 [开传送点]，找岔路进海潮地穴（多在过桥反方向）击杀深渊巨蟹。',
      '[回城/重登] 找塔格拉交《黑渊危机》[+1天赋]，再传回水声之渊过桥向右上进海潮峭壁。',
      '海潮峭壁：沿路开 [开传送点]（看石堆旁小石块指路），穿攀爬之地进禁灵之狱下层。',
      '禁灵之狱下层：开 [开传送点]，完成图内升华试炼 [普通试炼 1/6] 后上楼进禁灵之狱上层。',
      '禁灵之狱上层：穿典狱长宿舍击杀布鲁图斯，出门进囚笼大门开 [开传送点] 再回城领位移技能。',
      '囚笼大门：沿主路贴边找下坡进魅影船墓，进图先开 [开传送点]。',
      '魅影船墓：进魅影船墓洞穴拿怨忿之眼（门口留传送门），出门就近击杀费尔船长。',
      '由船墓进怨忿之窟开 [开传送点]，[回城/重登] 找贝斯特尔交《被放逐的水手》[+1天赋] 并买 12 级核心技能。',
      '传怨忿之窟 → 怒火之窟 → 莫薇儿巢穴：击杀莫薇儿，由右上出口进第二章。'
    ])
  }),
  Object.freeze({
    key: 'act2',
    name: '第二章 · 森林营地',
    steps: Object.freeze([
      '南部森林：沿右上方道路直达森林营地，进城补药剂后向东出门进危机岔路。',
      '危机岔路 → 十字路口：沿主石路直奔十字路口开 [开传送点]，先向北进罪孽之殿 1 层。',
      '罪孽之殿 1→2 层：1 层开 [开传送点]（传送点微盘指向即 2 层口）；2 层做 [普通试炼 2/6] 再杀菲恩拿邪影宝石，[回城/重登]。',
      '传十字路口向东进破碎之桥：沿路到尽头击杀盗贼克雷顿（帮他得+8%移速，全杀才拿天赋），[回城/重登]。',
      '传十字路口向南进寂静陵墓：下墓穴 1 层做 [普通试炼 3/6]，再进 2 层拿黄金之手，[回城/重登] 找伊娜交《梦中圣地》[+1天赋 +2后悔]。',
      '西出城进河道：沿主路开 [开传送点]（记下路边两根断柱处北上入口），继续沿路进西部密林。',
      '西部密林：沿石路开 [开传送点]，找火把岔路击杀阿莉亚（缺抗可帮她拿+15%全抗，否则击杀）。',
      '西部密林：先入织网者巢穴杀织网者拿魔符，再回石路尽头击杀阿特力队长拿奇术徽章开封路。',
      '[回城/重登] 切回第一章狮眼守望找贝斯特尔交《开路先锋》[+1天赋]，回二章找丝克交魔符领 18 级辅助石。',
      '传河道沿断柱向北进湿地：中间营地击杀欧克（帮他+40生命，全杀拿天赋），左上开 [开传送点]。',
      '[回城/重登] 找艾米尔交《与盗贼们打交道》[+1天赋]（全杀 3 盗贼可得；帮任一盗贼则少此 1 点）。',
      '传湿地开树根进瓦尔废墟：按 S 形拐弯穿出至北部密林开 [开传送点]，向左上进瀑布洞穴。',
      '瀑布洞穴 → 古代金字塔：沿水路进金字塔，各层楼梯多在入口对角方向，顶层杀瓦尔超灵进第三章。'
    ])
  }),
  Object.freeze({
    key: 'act3',
    name: '第三章 · 萨恩营地',
    steps: Object.freeze([
      '萨恩城废墟：沿左上方向直跑，救下克拉里萨后继续前行进入萨恩营地。',
      '贫民窟 → 火葬场：贴右墙穿过贫民窟进火葬场，开 [开传送点] 并完成 [普通试炼 4/6]。',
      '火葬场：击败派蒂拾取托尔曼的手镯，[回城/重登] 找克拉里萨换下水道钥匙。',
      '贫民窟 → 下水道：先找 1 个半身像再开 [开传送点]，后半段找齐余下 2 个半身像出至集市。',
      '集市：开 [开传送点]，顺路进地下墓穴完成 [普通试炼 5/6]，再由集市进激战广场。',
      '激战广场：开 [开传送点]，在广场中央拾取丝带线轴，再向左上进不朽海港。',
      '不朽海港：贴海边走到尽头找奇术之粉，[回城/重登] 找赫根交《维多里奥的秘宝》[+1天赋 +2后悔]。',
      '传激战广场进日耀神殿 1→2 层：一次性交丝带线轴与奇术之粉给迪亚拉，换取炼狱之粉。',
      '传下水道烧毁暗影路障进乌旗守卫兵营：开 [开传送点]，向上击杀格拉维奇将军后进月影神殿 1 层。',
      '月影神殿 1→2 层：2 层开 [开传送点] 后沿单边手推车指路走，击败派蒂拾取神塔之钥。',
      '[回城/重登] 找格里戈交《派蒂的宠物》[+1天赋]，找马拉莫领 28 级技能宝石。',
      '传乌旗守卫兵营进皇家花园：开 [开传送点]，先走左上完成 [普通试炼 6/6]（可先做普通升华；急缺跨职业石才进图书馆）。',
      '皇家花园右上用钥匙进神权之塔 → 上层击杀神主（二阶段躲血雨进罩子），下楼经水渠进第四章。'
    ])
  }),
  Object.freeze({
    key: 'act4',
    name: '第四章 · 统治者之殿',
    steps: Object.freeze([
      '水渠：沿水道直跑到统治者之殿（普通升华未做可先回萨恩完成），左下出门进干涸湖岸。',
      '干涸湖岸：绕中上方寻找并击杀福尔拿迪虚瑞特旗帜，[回城/重登] 交旗帜开启矿坑封印。',
      '漆黑矿坑 1→2 层：进 2 层优先找到并点击释放迪虚瑞特之魂，继续前行进水晶矿脉。',
      '水晶矿脉：直跑最深处开 [开传送点]，[回城/重登] 找塔苏尼交《不屈意志》[+1天赋 +2后悔] 并补 31~34 级宝石。',
      '传水晶矿脉进德瑞索幻境：穿三连竞技场进大竞技场，击杀德瑞索拿渴望之眼，[回城/重登]。',
      '传水晶矿脉进冈姆幻境：沿岩浆桥深进冈姆堡垒，击杀冈姆拿愤怒之眼，[回城/重登]。',
      '传水晶矿脉交双眼给迪亚拉进巨兽之腹：穿 1 层进 2 层，击败派蒂进入育灵之室。',
      '育灵之室：进图先开 [开传送点]，分别进三处器官门击杀德瑞、马雷格罗、薛朗拿三件器官。',
      '回城找迪亚拉领 38 级核心辅助宝石，再传育灵之室交派蒂开启漆黑核心。',
      '漆黑核心：击杀马拉凯（二阶段先打 3 颗心脏破无敌），[回城/重登] 向右上进登云梯。',
      '登云梯：一路向上激活山巅传送装置前往奴隶围栏，进入第五章。'
    ])
  }),
  Object.freeze({
    key: 'act5',
    name: '第五章 · 监守高塔',
    steps: Object.freeze([
      '奴隶围栏：贴左侧向上开 [开传送点]，左下角击杀监工克洛后上楼梯进入监守高塔。',
      '监守高塔：与拉妮对话领戒指/药剂，出城进入控制区（镇压地带）。',
      '控制区：先在靠左实验室拿米亚斯表，再向右上击杀卡斯提克斯拿圣洁之眼，出门进奥瑞亚广场。',
      '奥瑞亚广场：贴右走开 [开传送点]，[回城/重登] 找薇伦塔交《为科学服务》[+1天赋]，再传回右上进圣堂广场。',
      '圣堂广场：绕行至广场最左侧开 [开传送点]，进入无罪之室。',
      '无罪之室：贴左墙走回字形路线直达尽头，击败阿瓦留斯与纯净之神（注意躲激光与弹幕）。',
      '出无罪之室经通道进入焦黑广场：先开 [开传送点]，随后向左下角入口进遗物圣所。',
      '遗物圣所：沿外圈四角找齐 3 件奇塔弗的受难，[回城/重登] 找拉妮交《奇塔弗的受难》[+1天赋 +2后悔]。',
      '传焦黑广场向左上直奔大教堂屋顶（跳过纯支线藏骨堂），一路冲到顶端迎战奇塔弗。',
      '大教堂屋顶：击败奇塔弗触发剧情，注意全抗性永久 -30%，及时回藏身处工艺台补抗性。',
      '落至奥瑞亚码头找莉莉·罗斯对话启航，重返第六章狮眼守望。'
    ])
  }),
  Object.freeze({
    key: 'act6',
    name: '第六章 · 狮眼守望',
    steps: Object.freeze([
      '狮眼守望：向左进暮光海滩清光全部怪物，[回城/重登] 找莉莉交《堕落之源》解锁全职业宝石购买。',
      '绝望岩滩：贴右上边缘直跑开 [开传送点]，直接进入炙热盐沼。',
      '炙热盐沼：击杀耻辱女王拾取征服之眼，向右上出口进入卡鲁要塞。',
      '卡鲁要塞：沿外圈进图克哈玛堡垒击杀图克哈玛（解锁万神殿），出门进入山脊。',
      '山脊：开 [开传送点]，[回城/重登] 找塔格拉交《战争之父》[+1天赋] 并按需购齐缺失宝石。',
      '传山脊进禁灵之狱下层：开 [开传送点]，完成 [残酷试炼 1/3] 后上楼进薛朗之塔。',
      '薛朗之塔：一路上楼至顶层击杀薛朗与布鲁图斯，出门进囚笼大门开 [开传送点]。',
      '囚笼大门：沿下坡侧路进碎岩山坡，一路追击杀艾贝拉斯（万神殿），[回城/重登] 找贝斯特尔交《撕裂之神》[+1天赋]。',
      '传囚笼大门沿主路进西部密林：顺石路穿至河道开 [开传送点]，按两根断柱标志向北进湿地。',
      '湿地：向左上角进孵化池击杀傀儡女王瑞斯拉萨（药剂充能小神），[回城/重登] 找塔格拉交《傀儡女王》[+1天赋]。',
      '传河道沿主路右下进南部森林：开 [开传送点]，经愤怒之洞进入烽火台。',
      '烽火台：开 [开传送点]，沿海岸推两个燃料柱至圆盘点燃烽火，找维兰德乘船去海洋王礁。',
      '海洋王礁：开 [开传送点] 后沿单边绕至王座击杀海洋王（免晕大神），乘船前往第七章。'
    ])
  }),
  Object.freeze({
    key: 'act7',
    name: '第七章 · 桥头营地',
    steps: Object.freeze([
      '破碎之桥 → 十字路口：沿大路向左下跑穿破碎之桥，到十字路口开 [开传送点]。',
      '十字路口向南进寂静陵墓：下墓穴 1 层开 [开传送点]，完成 [残酷试炼 2/3] 并点石棺密道进 2 层拿马雷格罗地图。',
      '[回城/重登] 传十字路口向北进罪孽之殿 1 层：开 [开传送点]，放地图进马雷格罗圣殿杀 BOSS 拿黑毒液。',
      '罪孽之殿 1→2 层：交黑毒液给丝克换黑曜石钥匙，按传送点微盘方向下 2 层，做 [残酷试炼 3/3] 后进巢穴。',
      '巢穴 → 灰原：穿过巢穴到灰原开 [开传送点]，去旧营地击杀格鲁斯特（万神殿）拿护符，向右进北部密林。',
      '北部密林：开 [开传送点]，[回城/重登] 找艾米尔交《万面之主》[+1天赋]（此时可先完成残酷升华）。',
      '传北部密林向左进惊魂树洞：全图收齐 7 只萤火虫，并找到绝望之巢入口。',
      '绝望之巢：击杀绝望女王格鲁丝克（物理减伤小神），[回城/重登] 找艾米尔交《绝望女王》[+1天赋]。',
      '传北部密林向右上进堤道：开 [开传送点]，跑至瓦尔城出口旁务必打开箱子拾取琪莎拉之星。',
      '瓦尔城：进城中心开 [开传送点]（路形呈四宫格，贴边找中心缺口），[回城/重登] 找维兰德交《琪莎拉之星》[+1天赋 +2后悔]。',
      '传瓦尔城交 7 只萤火虫给伊娜进腐朽神殿：下 1 层、2 层进入阿拉卡力神殿。',
      '阿拉卡力神殿：击杀蜘蛛女神阿拉卡力（持续伤减免大神），注意躲避激光与紫球。',
      '由神殿出口前往萨恩城墙，正式进入第八章萨恩营地。'
    ])
  }),
  Object.freeze({
    key: 'act8',
    name: '第八章 · 萨恩营地',
    steps: Object.freeze([
      '萨恩城墙：贴城墙向上开 [开传送点]，沿高台前行进入萨恩营地。',
      '毒液水道：沿水道进德瑞的污水池击杀德瑞，上楼至下水道出口开 [开传送点]。',
      '中转码头：从出口向东进入，沿河岸拾取永恒十字架，去复活点竞技场护卫克拉里萨并击杀托尔曼。',
      '谷物之门：进图开 [开传送点]，看门口阵亡守卫尸体标记方向前进，击杀古灵使徒军团后进皇家大道。',
      '皇家大道：沿主石路开 [开传送点]，向右上进入日耀神殿 1 层开 [开传送点]。',
      '日耀神殿 2 层：寻黎明神殿杀黎明拿太阳之球，[回城/重登] 找克拉里萨交《葬爱》[+1天赋 +2后悔]、玛拉莫交《古灵使徒军团》[+1天赋]。',
      '传日耀神殿 1 层出门至日耀广场：开 [开传送点]，向左下穿过海港大桥进入月影广场。',
      '月影广场：开 [开传送点]，先向右上进月影神殿 1→2 层击杀黄昏拿月亮之球，[回城/重登]。',
      '传月影广场向左下进大浴场：开 [开传送点]，完成 [无情试炼 1/3] 后向左进高地花园。',
      '高地花园 → 恐惧之池：一路向上进恐惧之池击杀尤格尔（反伤减免小神），[回城/重登] 找哈库交《恐惧映射》[+1天赋]。',
      '传月影广场或日耀广场进海港大桥：冲到桥中央激活天空神殿。',
      '天空神殿：击败日耀女神与月影女神（双神交替阶段注意躲冰球与火柱）。',
      '战后由桥头进血色水渠，前往第九章统治者之殿。'
    ])
  }),
  Object.freeze({
    key: 'act9',
    name: '第九章 · 统治者之殿',
    steps: Object.freeze([
      '血色水渠 → 统治者之殿：缺等级或抗性可在此刷到约 60 级，出城向左进瓦斯提里沙漠。',
      '瓦斯提里沙漠：开 [开传送点]，贴边找枯木触发风暴清怪拿风暴之瓶，[回城/重登] 找佩塔卢斯和芙安佳换瓶装风暴。',
      '传瓦斯提里沙漠进绿洲：沿外圈找沙坑击杀沙卡丽（毒免小神），[回城/重登] 找伊拉莎交《沙之女神》[+1天赋]。',
      '传瓦斯提里沙漠向右上进山麓：开 [开传送点]，先向右进沸腾湖击杀沸血蜥蜴拿蜥蜴酸液，[回城/重登]。',
      '传山麓向左上进隧道：沿主路开 [开传送点]，务必完成传送点旁的 [无情试炼 2/3]，继续前行进采石场。',
      '采石场：先直奔中心开 [开传送点]，再向左上角进入风神裂口。',
      '风神裂口：一路深入击杀琪拉与风暴女神格鲁坎（移速小神）拿塞赫玛之羽，[回城/重登] 交伊拉莎或塔苏尼 [+1天赋]。',
      '传采石场向右上进炼油厂：贴边绕入厂房击杀阿杜斯将军拿塔尔斯粉尘，[回城/重登]。',
      '传采石场找罪交酸液与粉尘，进入巨兽之腹一路下行至腐化核心。',
      '腐化核心：依次进三个传送门击杀德瑞、马雷格罗、薛朗，开启最终核心门。',
      '击败堕落圣徒（三头恶兽），找莉莉·罗斯乘船前往第十章奥瑞亚港。'
    ])
  }),
  Object.freeze({
    key: 'act10',
    name: '第十章 · 奥瑞亚港',
    steps: Object.freeze([
      '奥瑞亚港出城上大教堂屋顶：贴左侧清怪救下班农，出门下楼进入劫后广场。',
      '劫后广场：优先向中心上方跑开 [开传送点]，随后向左上角进入藏骨堂。',
      '藏骨堂：完成最后一座试炼 [无情试炼 3/3]（跳过灵药支线），[回城/重登]。',
      '传劫后广场向右上进折磨之庭：贴左墙穿过进入亵渎之室，进图先开 [开传送点]。',
      '亵渎之室：按回字形贴左墙绕至尽头，击杀阿瓦留斯拾取纯净之杖，[回城/重登] 交班农。',
      '传劫后广场向左下进控制区：直奔右下建筑内击杀薇伦塔，[回城/重登] 找拉妮交《薇伦塔的复仇》[+1天赋]。',
      '[重要] 打奇塔弗前务必先回萨恩营地完成第三次无情升华，避免全抗再扣 -30% 后暴毙。',
      '传劫后广场与左下角纯净之神对话开路，进入运河一路直行至食槽。',
      '食槽：沿线性路径推进至终点，进王座前检查血瓶与解流血/点燃词缀。',
      '击败十章奇塔弗（注意躲地面红圈与全屏火浪），战后全抗性再永久 -30%。',
      '回奥瑞亚码头找拉妮交《饥饿的终点》[+2天赋]，输入 /passives 确认 24 点剧情天赋全齐，进入异界。'
    ])
  })
])

// 以下所有宝石字段均与 src/domains/story/skillCatalog.json 及 skillCatalog.international.json（3.30.0）严格逐字对齐
const GEMS = Object.freeze({
  Rolling_Magma: Object.freeze({ gemId: 'gem:5838909a18b76082', gemSlug: 'Rolling_Magma', name: '熔岩奔涌', color: 'blue', requiredLevel: 1, kind: 'active' }),
  Arc: Object.freeze({ gemId: 'gem:fd0ce5f0949ae6d1', gemSlug: 'Arc', name: '电弧', color: 'blue', requiredLevel: 12, kind: 'active' }),
  Flame_Wall: Object.freeze({ gemId: 'gem:55c7e26f238c227e', gemSlug: 'Flame_Wall', name: '烈焰之墙', color: 'blue', requiredLevel: 4, kind: 'active' }),
  Holy_Flame_Totem: Object.freeze({ gemId: 'gem:9a4dd90a6dac402f', gemSlug: 'Holy_Flame_Totem', name: '圣焰图腾', color: 'red', requiredLevel: 4, kind: 'active' }),
  Orb_of_Storms: Object.freeze({ gemId: 'gem:a18927a1cfb26513', gemSlug: 'Orb_of_Storms', name: '风暴漩涡', color: 'blue', requiredLevel: 4, kind: 'active' }),
  Wave_of_Conviction: Object.freeze({ gemId: 'gem:ff74e0ddb1bc699c', gemSlug: 'Wave_of_Conviction', name: '定罪波', color: 'blue', requiredLevel: 16, kind: 'active' }),
  Arcanist_Brand: Object.freeze({ gemId: 'gem:d644350a685e383b', gemSlug: 'Arcanist_Brand', name: '奥法烙印', color: 'blue', requiredLevel: 38, kind: 'active' }),
  Frostblink: Object.freeze({ gemId: 'gem:555fd0eda030241e', gemSlug: 'Frostblink', name: '冰霜闪现', color: 'blue', requiredLevel: 4, kind: 'active' }),
  Flame_Dash: Object.freeze({ gemId: 'gem:c6abcac94f1e24e9', gemSlug: 'Flame_Dash', name: '烈焰冲刺', color: 'blue', requiredLevel: 10, kind: 'active' }),
  Shield_Charge: Object.freeze({ gemId: 'gem:8a6ccd55b95550bd', gemSlug: 'Shield_Charge', name: '重盾冲锋', color: 'red', requiredLevel: 4, kind: 'active' }),
  Arcane_Surge_Support: Object.freeze({ gemId: 'gem:be418e04b65a286b', gemSlug: 'Arcane_Surge_Support', name: '秘术增强（辅）', color: 'blue', requiredLevel: 1, kind: 'support' }),
  Elemental_Proliferation_Support: Object.freeze({ gemId: 'gem:954d2399a5c4ec77', gemSlug: 'Elemental_Proliferation_Support', name: '元素扩散（辅）', color: 'blue', requiredLevel: 1, kind: 'support' }),
  Combustion_Support: Object.freeze({ gemId: 'gem:ca8fa53df6ab6e23', gemSlug: 'Combustion_Support', name: '几率点燃（辅）', color: 'blue', requiredLevel: 8, kind: 'support' }),
  Added_Lightning_Damage_Support: Object.freeze({ gemId: 'gem:4cd05abfc9692ece', gemSlug: 'Added_Lightning_Damage_Support', name: '附加闪电伤害（辅）', color: 'blue', requiredLevel: 8, kind: 'support' }),
  Controlled_Destruction_Support: Object.freeze({ gemId: 'gem:3e192610561a9a71', gemSlug: 'Controlled_Destruction_Support', name: '精准破坏（辅）', color: 'blue', requiredLevel: 18, kind: 'support' }),
  Faster_Casting_Support: Object.freeze({ gemId: 'gem:565d00f2edb200a4', gemSlug: 'Faster_Casting_Support', name: '快速施法（辅）', color: 'blue', requiredLevel: 18, kind: 'support' }),
  Lightning_Penetration_Support: Object.freeze({ gemId: 'gem:5d35d83b392e25f7', gemSlug: 'Lightning_Penetration_Support', name: '闪电穿透（辅）', color: 'blue', requiredLevel: 31, kind: 'support' }),
  Inspiration_Support: Object.freeze({ gemId: 'gem:0696811d6a08c0f8', gemSlug: 'Inspiration_Support', name: '启迪（辅）', color: 'red', requiredLevel: 31, kind: 'support' }),
  Spell_Echo_Support: Object.freeze({ gemId: 'gem:773e85a9bfbbdb53', gemSlug: 'Spell_Echo_Support', name: '施法回响（辅）', color: 'blue', requiredLevel: 38, kind: 'support' }),
  Herald_of_Ash: Object.freeze({ gemId: 'gem:061f2f9b8a0b1f2e', gemSlug: 'Herald_of_Ash', name: '灰烬之捷', color: 'red', requiredLevel: 16, kind: 'active' }),
  Herald_of_Thunder: Object.freeze({ gemId: 'gem:60288900dc651f83', gemSlug: 'Herald_of_Thunder', name: '闪电之捷', color: 'blue', requiredLevel: 16, kind: 'active' }),
  Herald_of_Ice: Object.freeze({ gemId: 'gem:54524002b5c70c70', gemSlug: 'Herald_of_Ice', name: '寒冰之捷', color: 'green', requiredLevel: 16, kind: 'active' }),
  Clarity: Object.freeze({ gemId: 'gem:6b1c28f8d2e2a47e', gemSlug: 'Clarity', name: '清晰', color: 'blue', requiredLevel: 10, kind: 'active' }),
  Purity_of_Elements: Object.freeze({ gemId: 'gem:3214cf724b1b6c5b', gemSlug: 'Purity_of_Elements', name: '元素净化', color: 'blue', requiredLevel: 24, kind: 'active' }),
  Wrath: Object.freeze({ gemId: 'gem:c60ccc8a48286f79', gemSlug: 'Wrath', name: '雷霆', color: 'blue', requiredLevel: 24, kind: 'active' }),
  Determination: Object.freeze({ gemId: 'gem:dd8511d6cb6f9914', gemSlug: 'Determination', name: '坚定', color: 'red', requiredLevel: 24, kind: 'active' }),
  Grace: Object.freeze({ gemId: 'gem:c48f69e97f8ac08f', gemSlug: 'Grace', name: '优雅', color: 'green', requiredLevel: 24, kind: 'active' }),
  Haste: Object.freeze({ gemId: 'gem:33c5e9cd50082a90', gemSlug: 'Haste', name: '迅捷', color: 'green', requiredLevel: 24, kind: 'active' }),
  Conductivity: Object.freeze({ gemId: 'gem:bcd8901fbdcef92d', gemSlug: 'Conductivity', name: '导电', color: 'blue', requiredLevel: 24, kind: 'active' }),
  Elemental_Weakness: Object.freeze({ gemId: 'gem:734867ee2c1aaeeb', gemSlug: 'Elemental_Weakness', name: '元素要害', color: 'blue', requiredLevel: 24, kind: 'active' }),
  Molten_Shell: Object.freeze({ gemId: 'gem:6226ac529241541d', gemSlug: 'Molten_Shell', name: '熔岩护盾', color: 'red', requiredLevel: 16, kind: 'active' }),
  Steelskin: Object.freeze({ gemId: 'gem:069d1f0a2fbef5b8', gemSlug: 'Steelskin', name: '钢铁之肤', color: 'red', requiredLevel: 4, kind: 'active' }),
  Automation: Object.freeze({ gemId: 'gem:8d116b82844f50fb', gemSlug: 'Automation', name: '自动化', color: 'blue', requiredLevel: 24, kind: 'active' }),
  Faster_Attacks_Support: Object.freeze({ gemId: 'gem:a3866dbb1a5dee63', gemSlug: 'Faster_Attacks_Support', name: '快速攻击（辅）', color: 'green', requiredLevel: 8, kind: 'support' }),
  Momentum_Support: Object.freeze({ gemId: 'gem:db010e82aeaa51ce', gemSlug: 'Momentum_Support', name: '动量（辅）', color: 'green', requiredLevel: 1, kind: 'support' }),

  Galvanic_Arrow: Object.freeze({ gemId: 'gem:fb723d8e12eea753', gemSlug: 'Galvanic_Arrow', name: '电光箭', color: 'green', requiredLevel: 1, kind: 'active' }),
  Lightning_Arrow: Object.freeze({ gemId: 'gem:3af3a93137cb9ea6', gemSlug: 'Lightning_Arrow', name: '闪电箭矢', color: 'green', requiredLevel: 12, kind: 'active' }),
  Shrapnel_Ballista: Object.freeze({ gemId: 'gem:1341e08f10d2d646', gemSlug: 'Shrapnel_Ballista', name: '散射弩炮', color: 'green', requiredLevel: 4, kind: 'active' }),
  Siege_Ballista: Object.freeze({ gemId: 'gem:c7cc0da2eecedd98', gemSlug: 'Siege_Ballista', name: '攻城炮台', color: 'green', requiredLevel: 12, kind: 'active' }),
  Artillery_Ballista: Object.freeze({ gemId: 'gem:02bc4aac0c8d004c', gemSlug: 'Artillery_Ballista', name: '火力弩炮', color: 'green', requiredLevel: 28, kind: 'active' }),
  Frenzy: Object.freeze({ gemId: 'gem:4c1038fd43f39ee1', gemSlug: 'Frenzy', name: '狂怒', color: 'green', requiredLevel: 16, kind: 'active' }),
  Mirage_Archer_Support: Object.freeze({ gemId: 'gem:b87e578042a01d8f', gemSlug: 'Mirage_Archer_Support', name: '幻影射手（辅）', color: 'green', requiredLevel: 4, kind: 'support' }),
  Pierce_Support: Object.freeze({ gemId: 'gem:30dccde215a1ed65', gemSlug: 'Pierce_Support', name: '穿透（辅）', color: 'green', requiredLevel: 4, kind: 'support' }),
  Added_Cold_Damage_Support: Object.freeze({ gemId: 'gem:4e503517a2a84f8f', gemSlug: 'Added_Cold_Damage_Support', name: '附加冰霜伤害（辅）', color: 'green', requiredLevel: 8, kind: 'support' }),
  Trinity_Support: Object.freeze({ gemId: 'gem:45000fb18760bfa4', gemSlug: 'Trinity_Support', name: '三位一体（辅）', color: 'blue', requiredLevel: 18, kind: 'support' }),
  Elemental_Damage_with_Attacks_Support: Object.freeze({ gemId: 'gem:b98fa1b18917e601', gemSlug: 'Elemental_Damage_with_Attacks_Support', name: '武器元素伤害（辅）', color: 'red', requiredLevel: 18, kind: 'support' }),
  Focused_Ballista_Support: Object.freeze({ gemId: 'gem:78a50e264f3246b5', gemSlug: 'Focused_Ballista_Support', name: '弩炮集火（辅）', color: 'green', requiredLevel: 31, kind: 'support' }),
  Multiple_Totems_Support: Object.freeze({ gemId: 'gem:f435dffc46e27ce4', gemSlug: 'Multiple_Totems_Support', name: '多重图腾（辅）', color: 'red', requiredLevel: 38, kind: 'support' }),
  Returning_Projectiles_Support: Object.freeze({ gemId: 'gem:45987ac01ac9e7d2', gemSlug: 'Returning_Projectiles_Support', name: '投射物归返（辅）', color: 'green', requiredLevel: 38, kind: 'support' }),
  Manaforged_Arrows_Support: Object.freeze({ gemId: 'gem:f0f0ea37b8dfa31f', gemSlug: 'Manaforged_Arrows_Support', name: '法铸箭矢（辅）', color: 'green', requiredLevel: 8, kind: 'support' }),
  Mark_On_Hit_Support: Object.freeze({ gemId: 'gem:87daddb53e92d0bd', gemSlug: 'Mark_On_Hit_Support', name: '击中时施加印记（辅）', color: 'green', requiredLevel: 38, kind: 'support' }),
  Snipers_Mark: Object.freeze({ gemId: 'gem:fd3a3a7a7c683723', gemSlug: 'Snipers_Mark', name: '狙击印记', color: 'green', requiredLevel: 4, kind: 'active' }),
  Blink_Arrow: Object.freeze({ gemId: 'gem:98429e057c2cdb29', gemSlug: 'Blink_Arrow', name: '闪现射击', color: 'green', requiredLevel: 10, kind: 'active' }),
  Precision: Object.freeze({ gemId: 'gem:c291a69488ee9868', gemSlug: 'Precision', name: '精准', color: 'green', requiredLevel: 10, kind: 'active' }),
  Blood_Rage: Object.freeze({ gemId: 'gem:50a978265bedef22', gemSlug: 'Blood_Rage', name: '狂野怒火', color: 'green', requiredLevel: 16, kind: 'active' }),

  Ground_Slam: Object.freeze({ gemId: 'gem:ff61e6c6c1bb24c6', gemSlug: 'Ground_Slam', name: '裂地之击', color: 'red', requiredLevel: 1, kind: 'active' }),
  Sunder: Object.freeze({ gemId: 'gem:cc269cbd2cf4f5ec', gemSlug: 'Sunder', name: '大地震击', color: 'red', requiredLevel: 12, kind: 'active' }),
  Ruthless_Support: Object.freeze({ gemId: 'gem:85a6ae99699df2b9', gemSlug: 'Ruthless_Support', name: '无情（辅）', color: 'red', requiredLevel: 1, kind: 'support' }),
  Chance_to_Bleed_Support: Object.freeze({ gemId: 'gem:7a9726989f1d145e', gemSlug: 'Chance_to_Bleed_Support', name: '几率流血（辅）', color: 'red', requiredLevel: 1, kind: 'support' }),
  Maim_Support: Object.freeze({ gemId: 'gem:a0921b646678ee60', gemSlug: 'Maim_Support', name: '瘫痪（辅）', color: 'red', requiredLevel: 8, kind: 'support' }),
  Melee_Physical_Damage_Support: Object.freeze({ gemId: 'gem:29ca84597373ed11', gemSlug: 'Melee_Physical_Damage_Support', name: '近战物理伤害（辅）', color: 'red', requiredLevel: 18, kind: 'support' }),
  Close_Combat_Support: Object.freeze({ gemId: 'gem:142239bd0c09c801', gemSlug: 'Close_Combat_Support', name: '近战（辅）', color: 'green', requiredLevel: 18, kind: 'support' }),
  Pulverise_Support: Object.freeze({ gemId: 'gem:23827e0ec0d1240c', gemSlug: 'Pulverise_Support', name: '粉碎（辅）', color: 'red', requiredLevel: 31, kind: 'support' }),
  Fortify_Support: Object.freeze({ gemId: 'gem:d004cb436f4b5d0e', gemSlug: 'Fortify_Support', name: '护体（辅）', color: 'red', requiredLevel: 31, kind: 'support' }),
  Brutality_Support: Object.freeze({ gemId: 'gem:c472c3b0c7466e38', gemSlug: 'Brutality_Support', name: '残暴（辅）', color: 'red', requiredLevel: 38, kind: 'support' }),
  Fist_of_War_Support: Object.freeze({ gemId: 'gem:92910232559b98fa', gemSlug: 'Fist_of_War_Support', name: '战争铁拳（辅）', color: 'red', requiredLevel: 38, kind: 'support' }),
  Overexertion_Support: Object.freeze({ gemId: 'gem:2850caa36bd9c61e', gemSlug: 'Overexertion_Support', name: '超能增助（辅）', color: 'red', requiredLevel: 38, kind: 'support' }),
  Lifetap_Support: Object.freeze({ gemId: 'gem:fb172443a019b0bc', gemSlug: 'Lifetap_Support', name: '赤炼（辅）', color: 'red', requiredLevel: 8, kind: 'support' }),
  Urgent_Orders_Support: Object.freeze({ gemId: 'gem:e17419bc347e6a05', gemSlug: 'Urgent_Orders_Support', name: '紧急号令（辅）', color: 'red', requiredLevel: 31, kind: 'support' }),
  Leap_Slam: Object.freeze({ gemId: 'gem:0f94c4c32ce4208c', gemSlug: 'Leap_Slam', name: '跃击', color: 'red', requiredLevel: 10, kind: 'active' }),
  Intimidating_Cry: Object.freeze({ gemId: 'gem:42e74d87bebc65f0', gemSlug: 'Intimidating_Cry', name: '威吓战吼', color: 'red', requiredLevel: 10, kind: 'active' }),
  Seismic_Cry: Object.freeze({ gemId: 'gem:171ac48ccf8399e4', gemSlug: 'Seismic_Cry', name: '震地战吼', color: 'red', requiredLevel: 16, kind: 'active' }),
  Infernal_Cry: Object.freeze({ gemId: 'gem:77f4e57390342f52', gemSlug: 'Infernal_Cry', name: '炼狱战吼', color: 'red', requiredLevel: 24, kind: 'active' }),
  Enduring_Cry: Object.freeze({ gemId: 'gem:7b5cfa764841f807', gemSlug: 'Enduring_Cry', name: '坚决战吼', color: 'red', requiredLevel: 10, kind: 'active' }),
  Rallying_Cry: Object.freeze({ gemId: 'gem:1024d60bf16fddc2', gemSlug: 'Rallying_Cry', name: '激励战吼', color: 'red', requiredLevel: 24, kind: 'active' }),
  Autoexertion: Object.freeze({ gemId: 'gem:0679c2fc85d17d5b', gemSlug: 'Autoexertion', name: '自动增助', color: 'red', requiredLevel: 24, kind: 'active' }),
  War_Banner: Object.freeze({ gemId: 'gem:65cd0b1cdf540b68', gemSlug: 'War_Banner', name: '战旗', color: 'red', requiredLevel: 4, kind: 'active' }),
  Blood_and_Sand: Object.freeze({ gemId: 'gem:99bca949851f349c', gemSlug: 'Blood_and_Sand', name: '血与沙', color: 'red', requiredLevel: 4, kind: 'active' }),
  Flesh_and_Stone: Object.freeze({ gemId: 'gem:55ea8540f0718a33', gemSlug: 'Flesh_and_Stone', name: '血肉与岩石', color: 'red', requiredLevel: 16, kind: 'active' }),
  Pride: Object.freeze({ gemId: 'gem:6b1564e6c45009d3', gemSlug: 'Pride', name: '尊严', color: 'red', requiredLevel: 24, kind: 'active' }),
  Vulnerability: Object.freeze({ gemId: 'gem:884e2b2b169c38e5', gemSlug: 'Vulnerability', name: '脆弱', color: 'red', requiredLevel: 24, kind: 'active' })
})

const CASTER_CHAPTER_SPECS = Object.freeze([
  // Act 1 (<=12)
  [
    ['主技能', ['Rolling_Magma', 'Elemental_Proliferation_Support', 'Combustion_Support']],
    ['副输出', ['Flame_Wall', 'Holy_Flame_Totem', 'Arcane_Surge_Support']],
    ['位移', ['Frostblink', 'Shield_Charge', 'Momentum_Support']]
  ],
  // Act 2 (<=18)
  [
    ['主技能', ['Arc', 'Added_Lightning_Damage_Support', 'Controlled_Destruction_Support', 'Faster_Casting_Support']],
    ['副输出', ['Orb_of_Storms', 'Wave_of_Conviction', 'Arcane_Surge_Support']],
    ['光环', ['Herald_of_Thunder', 'Herald_of_Ash', 'Clarity']],
    ['位移', ['Frostblink', 'Shield_Charge', 'Faster_Attacks_Support']]
  ],
  // Act 3 (<=28)
  [
    ['主技能', ['Arc', 'Added_Lightning_Damage_Support', 'Controlled_Destruction_Support', 'Faster_Casting_Support']],
    ['光环', ['Purity_of_Elements', 'Wrath', 'Herald_of_Thunder']],
    ['诅咒防御', ['Conductivity', 'Molten_Shell', 'Automation']],
    ['位移', ['Flame_Dash', 'Shield_Charge', 'Faster_Attacks_Support']]
  ],
  // Act 4 (<=34)
  [
    ['主技能', ['Arc', 'Lightning_Penetration_Support', 'Controlled_Destruction_Support', 'Inspiration_Support']],
    ['副输出', ['Wave_of_Conviction', 'Orb_of_Storms', 'Arcane_Surge_Support']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['诅咒防御', ['Conductivity', 'Molten_Shell', 'Automation']],
    ['位移', ['Flame_Dash', 'Shield_Charge', 'Faster_Attacks_Support']]
  ],
  // Act 5 (<=38)
  [
    ['主技能', ['Arc', 'Spell_Echo_Support', 'Lightning_Penetration_Support', 'Controlled_Destruction_Support']],
    ['增伤诅咒', ['Wave_of_Conviction', 'Conductivity', 'Elemental_Weakness', 'Arcane_Surge_Support']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Flame_Dash', 'Shield_Charge']]
  ],
  // Act 6 (<=38)
  [
    ['主技能', ['Arc', 'Spell_Echo_Support', 'Lightning_Penetration_Support', 'Controlled_Destruction_Support']],
    ['增伤诅咒', ['Wave_of_Conviction', 'Conductivity', 'Elemental_Weakness', 'Arcane_Surge_Support']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Flame_Dash', 'Shield_Charge']]
  ],
  // Act 7 (<=38)
  [
    ['主技能', ['Arc', 'Spell_Echo_Support', 'Lightning_Penetration_Support', 'Inspiration_Support']],
    ['烙印增伤', ['Arcanist_Brand', 'Wave_of_Conviction', 'Conductivity']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['防御', ['Automation', 'Molten_Shell']],
    ['位移', ['Flame_Dash', 'Shield_Charge', 'Faster_Attacks_Support', 'Momentum_Support']]
  ],
  // Act 8 (<=38)
  [
    ['主技能', ['Arc', 'Spell_Echo_Support', 'Lightning_Penetration_Support', 'Inspiration_Support']],
    ['烙印增伤', ['Arcanist_Brand', 'Wave_of_Conviction', 'Conductivity']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['防御', ['Automation', 'Molten_Shell']],
    ['位移', ['Flame_Dash', 'Shield_Charge', 'Faster_Attacks_Support', 'Momentum_Support']]
  ],
  // Act 9 (<=38)
  [
    ['主技能', ['Arc', 'Spell_Echo_Support', 'Lightning_Penetration_Support', 'Inspiration_Support']],
    ['烙印增伤', ['Arcanist_Brand', 'Wave_of_Conviction', 'Conductivity']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['防御', ['Automation', 'Molten_Shell']],
    ['位移', ['Flame_Dash', 'Shield_Charge', 'Faster_Attacks_Support', 'Momentum_Support']]
  ],
  // Act 10 (<=38)
  [
    ['主技能', ['Arc', 'Spell_Echo_Support', 'Lightning_Penetration_Support', 'Inspiration_Support']],
    ['烙印增伤', ['Arcanist_Brand', 'Wave_of_Conviction', 'Conductivity']],
    ['光环', ['Purity_of_Elements', 'Determination', 'Wrath']],
    ['防御', ['Automation', 'Molten_Shell']],
    ['位移', ['Flame_Dash', 'Shield_Charge', 'Faster_Attacks_Support', 'Momentum_Support']]
  ]
])

const BOW_CHAPTER_SPECS = Object.freeze([
  // Act 1 (<=12)
  [
    ['主技能', ['Galvanic_Arrow', 'Mirage_Archer_Support', 'Pierce_Support']],
    ['过渡弩炮', ['Shrapnel_Ballista', 'Added_Lightning_Damage_Support', 'Momentum_Support']],
    ['功能位移', ['Snipers_Mark', 'Frostblink', 'Blink_Arrow']]
  ],
  // Act 2 (<=18)
  [
    ['主技能', ['Lightning_Arrow', 'Mirage_Archer_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Siege_Ballista', 'Added_Cold_Damage_Support', 'Added_Lightning_Damage_Support']],
    ['光环', ['Herald_of_Thunder', 'Herald_of_Ice', 'Precision']],
    ['功能位移', ['Snipers_Mark', 'Blink_Arrow', 'Blood_Rage']]
  ],
  // Act 3 (<=28)
  [
    ['主技能', ['Lightning_Arrow', 'Mirage_Archer_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Elemental_Damage_with_Attacks_Support', 'Added_Cold_Damage_Support']],
    ['光环', ['Grace', 'Haste', 'Precision']],
    ['功能位移', ['Snipers_Mark', 'Blood_Rage', 'Blink_Arrow', 'Frostblink']]
  ],
  // Act 4 (<=34)
  [
    ['主技能', ['Lightning_Arrow', 'Mirage_Archer_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Elemental_Damage_with_Attacks_Support', 'Inspiration_Support']],
    ['光环', ['Grace', 'Purity_of_Elements', 'Precision']],
    ['联动位移', ['Manaforged_Arrows_Support', 'Frenzy', 'Snipers_Mark', 'Blink_Arrow']]
  ],
  // Act 5 (<=38)
  [
    ['主技能', ['Lightning_Arrow', 'Returning_Projectiles_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Elemental_Damage_with_Attacks_Support', 'Inspiration_Support']],
    ['印记联动', ['Snipers_Mark', 'Mark_On_Hit_Support', 'Manaforged_Arrows_Support', 'Frenzy']],
    ['光环位移', ['Grace', 'Purity_of_Elements', 'Precision', 'Blink_Arrow']]
  ],
  // Act 6 (<=38)
  [
    ['主技能', ['Lightning_Arrow', 'Returning_Projectiles_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Elemental_Damage_with_Attacks_Support', 'Inspiration_Support']],
    ['印记联动', ['Snipers_Mark', 'Mark_On_Hit_Support', 'Manaforged_Arrows_Support', 'Frenzy']],
    ['光环位移', ['Grace', 'Purity_of_Elements', 'Precision', 'Blink_Arrow']]
  ],
  // Act 7 (<=38)
  [
    ['主技能', ['Lightning_Arrow', 'Returning_Projectiles_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Multiple_Totems_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['印记充能', ['Snipers_Mark', 'Mark_On_Hit_Support', 'Manaforged_Arrows_Support', 'Frenzy']],
    ['光环', ['Grace', 'Haste', 'Precision']],
    ['防御位移', ['Automation', 'Steelskin', 'Blood_Rage', 'Blink_Arrow']]
  ],
  // Act 8 (<=38)
  [
    ['主技能', ['Lightning_Arrow', 'Returning_Projectiles_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Multiple_Totems_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['印记充能', ['Snipers_Mark', 'Mark_On_Hit_Support', 'Manaforged_Arrows_Support', 'Frenzy']],
    ['光环', ['Grace', 'Haste', 'Precision']],
    ['防御位移', ['Automation', 'Steelskin', 'Blood_Rage', 'Blink_Arrow']]
  ],
  // Act 9 (<=38)
  [
    ['主技能', ['Lightning_Arrow', 'Returning_Projectiles_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Multiple_Totems_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['印记充能', ['Snipers_Mark', 'Mark_On_Hit_Support', 'Manaforged_Arrows_Support', 'Frenzy']],
    ['光环', ['Grace', 'Haste', 'Precision']],
    ['防御位移', ['Automation', 'Steelskin', 'Blood_Rage', 'Blink_Arrow']]
  ],
  // Act 10 (<=38)
  [
    ['主技能', ['Lightning_Arrow', 'Returning_Projectiles_Support', 'Trinity_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['单体弩炮', ['Artillery_Ballista', 'Focused_Ballista_Support', 'Multiple_Totems_Support', 'Elemental_Damage_with_Attacks_Support']],
    ['印记充能', ['Snipers_Mark', 'Mark_On_Hit_Support', 'Manaforged_Arrows_Support', 'Frenzy']],
    ['光环', ['Grace', 'Haste', 'Precision']],
    ['防御位移', ['Automation', 'Steelskin', 'Blood_Rage', 'Blink_Arrow']]
  ]
])

const MELEE_CHAPTER_SPECS = Object.freeze([
  // Act 1 (<=12)
  [
    ['主技能', ['Ground_Slam', 'Ruthless_Support', 'Chance_to_Bleed_Support']],
    ['增伤', ['Blood_and_Sand', 'War_Banner', 'Intimidating_Cry']],
    ['位移', ['Leap_Slam', 'Faster_Attacks_Support', 'Frostblink']]
  ],
  // Act 2 (<=18)
  [
    ['主技能', ['Sunder', 'Melee_Physical_Damage_Support', 'Ruthless_Support', 'Maim_Support']],
    ['战吼', ['Intimidating_Cry', 'Seismic_Cry', 'Enduring_Cry']],
    ['光环', ['Herald_of_Ash', 'Flesh_and_Stone', 'Blood_and_Sand']],
    ['位移', ['Leap_Slam', 'Faster_Attacks_Support', 'Frostblink']]
  ],
  // Act 3 (<=28)
  [
    ['主技能', ['Sunder', 'Melee_Physical_Damage_Support', 'Close_Combat_Support', 'Ruthless_Support']],
    ['战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Infernal_Cry']],
    ['光环防御', ['Pride', 'Determination', 'Molten_Shell']],
    ['诅咒位移', ['Vulnerability', 'Leap_Slam', 'Faster_Attacks_Support', 'Lifetap_Support']]
  ],
  // Act 4 (<=34)
  [
    ['主技能', ['Sunder', 'Melee_Physical_Damage_Support', 'Pulverise_Support', 'Fortify_Support']],
    ['战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Infernal_Cry']],
    ['光环', ['Pride', 'Determination', 'Flesh_and_Stone']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Leap_Slam', 'Faster_Attacks_Support']]
  ],
  // Act 5 (<=38)
  [
    ['主技能', ['Sunder', 'Fist_of_War_Support', 'Brutality_Support', 'Melee_Physical_Damage_Support']],
    ['自动战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Rallying_Cry']],
    ['光环', ['Pride', 'Purity_of_Elements', 'Flesh_and_Stone']],
    ['诅咒防御', ['Vulnerability', 'Automation', 'Molten_Shell']],
    ['位移', ['Leap_Slam', 'Faster_Attacks_Support', 'Lifetap_Support', 'Frostblink']]
  ],
  // Act 6 (<=38)
  [
    ['主技能', ['Sunder', 'Fist_of_War_Support', 'Brutality_Support', 'Melee_Physical_Damage_Support']],
    ['自动战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Rallying_Cry']],
    ['光环', ['Pride', 'Purity_of_Elements', 'Flesh_and_Stone']],
    ['诅咒防御', ['Vulnerability', 'Automation', 'Molten_Shell']],
    ['位移', ['Leap_Slam', 'Faster_Attacks_Support', 'Lifetap_Support', 'Frostblink']]
  ],
  // Act 7 (<=38)
  [
    ['主技能', ['Sunder', 'Fist_of_War_Support', 'Overexertion_Support', 'Brutality_Support']],
    ['自动战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Rallying_Cry']],
    ['手动吼咒', ['Enduring_Cry', 'Vulnerability', 'Urgent_Orders_Support']],
    ['光环', ['Pride', 'Determination', 'Flesh_and_Stone']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Leap_Slam', 'Faster_Attacks_Support']]
  ],
  // Act 8 (<=38)
  [
    ['主技能', ['Sunder', 'Fist_of_War_Support', 'Overexertion_Support', 'Brutality_Support']],
    ['自动战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Rallying_Cry']],
    ['手动吼咒', ['Enduring_Cry', 'Vulnerability', 'Urgent_Orders_Support']],
    ['光环', ['Pride', 'Determination', 'Flesh_and_Stone']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Leap_Slam', 'Faster_Attacks_Support']]
  ],
  // Act 9 (<=38)
  [
    ['主技能', ['Sunder', 'Fist_of_War_Support', 'Overexertion_Support', 'Brutality_Support']],
    ['自动战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Rallying_Cry']],
    ['手动吼咒', ['Enduring_Cry', 'Vulnerability', 'Urgent_Orders_Support']],
    ['光环', ['Pride', 'Determination', 'Flesh_and_Stone']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Leap_Slam', 'Faster_Attacks_Support']]
  ],
  // Act 10 (<=38)
  [
    ['主技能', ['Sunder', 'Fist_of_War_Support', 'Overexertion_Support', 'Brutality_Support']],
    ['自动战吼', ['Autoexertion', 'Intimidating_Cry', 'Seismic_Cry', 'Rallying_Cry']],
    ['手动吼咒', ['Enduring_Cry', 'Vulnerability', 'Urgent_Orders_Support']],
    ['光环', ['Pride', 'Determination', 'Flesh_and_Stone']],
    ['防御位移', ['Automation', 'Molten_Shell', 'Leap_Slam', 'Faster_Attacks_Support']]
  ]
])

function buildChapterSkills(presetKey, chapterSpecs) {
  return chapterSpecs.map((groups, chapterIndex) => ({
    skillGroups: groups.map(([groupName, gemKeys], groupIndex) => ({
      id: `builtin-skill-${presetKey}-c${chapterIndex + 1}-g${groupIndex + 1}`,
      name: groupName,
      skills: gemKeys.map((gemKey, skillIndex) => {
        const gem = GEMS[gemKey]
        if (!gem) throw new Error(`Unknown builtin gem key: ${gemKey}`)
        return {
          id: `builtin-skill-${presetKey}-c${chapterIndex + 1}-g${groupIndex + 1}-s${skillIndex + 1}`,
          name: gem.name,
          color: gem.color,
          gemId: gem.gemId,
          gemSlug: gem.gemSlug,
          requiredLevel: gem.requiredLevel,
          kind: gem.kind
        }
      })
    }))
  }))
}

export function createBuiltinStoryPreset(id = 'default', name = '默认剧情（十章开荒）') {
  const chapters = DEFAULT_STORY_CHAPTERS.map(chapter => ({
    id: `builtin-story-${chapter.key}`,
    name: chapter.name,
    steps: chapter.steps.map((text, index) => ({
      id: `builtin-story-${chapter.key}-step-${index + 1}`,
      text
    }))
  }))
  const firstChapter = chapters[0]
  return {
    id,
    name,
    chapters,
    currentChapterId: firstChapter?.id || null,
    currentStepId: firstChapter?.steps[0]?.id || null,
    viewedChapterId: firstChapter?.id || null
  }
}

export function createBuiltinSkillPresets({ useDefaultForFirst = true } = {}) {
  return [
    {
      id: useDefaultForFirst ? 'default' : BUILTIN_SKILL_CASTER_ID,
      name: '法系元素开荒（熔岩/电弧通用）',
      chapterSkills: buildChapterSkills('caster', CASTER_CHAPTER_SPECS)
    },
    {
      id: BUILTIN_SKILL_BOW_ID,
      name: '弓系投射物开荒（闪电箭+弩炮）',
      chapterSkills: buildChapterSkills('bow', BOW_CHAPTER_SPECS)
    },
    {
      id: BUILTIN_SKILL_MELEE_ID,
      name: '近战重击开荒（裂地/大地震击）',
      chapterSkills: buildChapterSkills('melee', MELEE_CHAPTER_SPECS)
    }
  ]
}
