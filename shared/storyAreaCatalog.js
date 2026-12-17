// PoE 1 第一章至第十章及终章卡鲁海滩 WorldAreas 权威目录
// areaId、act、isTown、hasWaypoint、areaLevel 与英文名核对自 RePoE world_areas.min.json，
// 官方简体中文译名核对自 poedb.tw/cn，兼容国服、编年史/Steam 汉化与英文原名别名。

export const ACT1_START_AREA_ID = '1_1_1'
export const ACT1_START_MAX_LEVEL = 3
export const ACT10_FINALE_AREA_IDS = Object.freeze(['2_10_5', '2_10_6'])
export const ACT10_FINISH_AREA_ID = '2_11_endgame_town'
export const ACT10_FINISH_AREA_IDS = Object.freeze([ACT10_FINISH_AREA_ID])

export const STORY_ACT_NUMBERS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

const CN_ACT_LABELS = Object.freeze({
  1: '第一章',
  2: '第二章',
  3: '第三章',
  4: '第四章',
  5: '第五章',
  6: '第六章',
  7: '第七章',
  8: '第八章',
  9: '第九章',
  10: '第十章',
  11: '终章'
})

const CN_ACT_GROUP_TITLES = Object.freeze({
  1: '第一章 · 狮眼守望',
  2: '第二章 · 森林营地',
  3: '第三章 · 萨恩营地',
  4: '第四章 · 统治者之殿',
  5: '第五章 · 狱卒之塔',
  6: '第六章 · 狮眼守望',
  7: '第七章 · 断桥营地',
  8: '第八章 · 萨恩营地',
  9: '第九章 · 统治者之殿',
  10: '第十章 · 奥瑞亚港',
  11: '终章 · 异界'
})

function area(id, act, name, enName, { isTown = false, hasWaypoint = false, areaLevel = 1, aliases = [] } = {}) {
  return Object.freeze({
    id,
    act,
    name,
    enName,
    isTown,
    hasWaypoint,
    areaLevel,
    aliases: Object.freeze(aliases)
  })
}

export const STORY_AREA_CATALOG = Object.freeze([
  // === 第一章 ===
  area('1_1_1', 1, '绝望岩滩', 'The Twilight Strand', { areaLevel: 1, aliases: ['Twilight Strand', '绝望海岸'] }),
  area('1_1_town', 1, '狮眼守望', "Lioneye's Watch", { isTown: true, hasWaypoint: true, areaLevel: 13, aliases: ['狮眼瞭望', 'Lioneyes Watch'] }),
  area('1_1_2', 1, '暮光海滩', 'The Coast', { hasWaypoint: true, areaLevel: 2, aliases: ['海岸', 'Coast'] }),
  area('1_1_2a', 1, '海潮孤岛', 'The Tidal Island', { areaLevel: 3, aliases: ['潮汐孤岛', 'Tidal Island'] }),
  area('1_1_3', 1, '炙热盐沼', 'The Mud Flats', { areaLevel: 4, aliases: ['泥滩', '盐沼', 'Mud Flats'] }),
  area('1_1_3a', 1, '恶水池', 'The Fetid Pool', { areaLevel: 5, aliases: ['腐臭池', 'Fetid Pool'] }),
  area('1_1_4_1', 1, '海潮地穴', 'The Submerged Passage', { hasWaypoint: true, areaLevel: 5, aliases: ['水下通道', '沉没通道', 'Submerged Passage'] }),
  area('1_1_4_0', 1, '水声之渊', 'The Flooded Depths', { areaLevel: 6, aliases: ['淹没深渊', 'Flooded Depths'] }),
  area('1_1_5', 1, '沉寂海崖', 'The Ledge', { hasWaypoint: true, areaLevel: 6, aliases: ['海潮峭壁', '峭壁', 'Ledge'] }),
  area('1_1_6', 1, '碎岩山坡', 'The Climb', { hasWaypoint: true, areaLevel: 7, aliases: ['攀爬之地', '绝壁', 'Climb'] }),
  area('1_1_7_1', 1, '禁灵之狱下层', 'The Lower Prison', { hasWaypoint: true, areaLevel: 8, aliases: ['监狱下层', 'Lower Prison'] }),
  area('1_1_7_2', 1, '禁灵之狱上层', 'The Upper Prison', { areaLevel: 9, aliases: ['监狱上层', '典狱长宿舍', 'Upper Prison'] }),
  area('1_1_8', 1, '监狱大门', "Prisoner's Gate", { hasWaypoint: true, areaLevel: 10, aliases: ['囚笼大门', '囚犯之门', 'Prisoners Gate'] }),
  area('1_1_9', 1, '魅影船墓', 'The Ship Graveyard', { hasWaypoint: true, areaLevel: 11, aliases: ['船墓', 'Ship Graveyard'] }),
  area('1_1_9a', 1, '魅影船墓洞穴', 'The Ship Graveyard Cave', { areaLevel: 12, aliases: ['船墓洞穴', 'Ship Graveyard Cave'] }),
  area('1_1_11_1', 1, '怨忿之窟', 'The Cavern of Wrath', { hasWaypoint: true, areaLevel: 12, aliases: ['愤怒之窟', 'Cavern of Wrath'] }),
  area('1_1_11_2', 1, '怨忿之窟深处', 'The Cavern of Anger', { areaLevel: 13, aliases: ['怒火之窟', '莫薇儿巢穴', 'Cavern of Anger'] }),

  // === 第二章 ===
  area('1_2_1', 2, '南部森林', 'The Southern Forest', { hasWaypoint: true, areaLevel: 13, aliases: ['南方森林', 'Southern Forest'] }),
  area('1_2_town', 2, '森林营地', 'The Forest Encampment', { isTown: true, hasWaypoint: true, areaLevel: 23, aliases: ['Forest Encampment'] }),
  area('1_2_2', 2, '前哨原野', 'The Old Fields', { areaLevel: 14, aliases: ['旧原野', '老田野', 'Old Fields'] }),
  area('1_2_2a', 2, '兽穴', 'The Den', { areaLevel: 15, aliases: ['巢穴', 'Den'] }),
  area('1_2_3', 2, '危机叉路', 'The Crossroads', { hasWaypoint: true, areaLevel: 15, aliases: ['危机岔路', '十字路口', 'Crossroads'] }),
  area('1_2_6_1', 2, '罪孽之殿 1 层', 'The Chamber of Sins Level 1', { hasWaypoint: true, areaLevel: 15, aliases: ['罪孽之殿1层', '罪孽之殿：第 1 层', '罪孽之殿：第一层', '罪孽之殿 1→2 层', '罪孽之殿', 'Chamber of Sins Level 1'] }),
  area('1_2_6_2', 2, '罪孽之殿 2 层', 'The Chamber of Sins Level 2', { areaLevel: 16, aliases: ['罪孽之殿2层', '罪孽之殿：第 2 层', '罪孽之殿：第二层', 'Chamber of Sins Level 2'] }),
  area('1_2_4', 2, '河畔断桥', 'The Broken Bridge', { hasWaypoint: true, areaLevel: 16, aliases: ['破碎之桥', '断桥', 'Broken Bridge'] }),
  area('1_2_15', 2, '堕道遗迹', 'The Fellshrine Ruins', { areaLevel: 16, aliases: ['堕落圣地遗迹', 'Fellshrine Ruins'] }),
  area('1_2_5_1', 2, '寂静陵墓 1 楼', 'The Crypt Level 1', { hasWaypoint: true, areaLevel: 17, aliases: ['寂静陵墓1楼', '寂静陵墓 1 层', '寂静陵墓1层', '静谧陵墓 1 楼', '静谧陵墓', '寂静陵墓', '墓穴 1 层', 'Crypt Level 1'] }),
  area('1_2_5_2', 2, '寂静陵墓 2 楼', 'The Crypt Level 2', { areaLevel: 18, aliases: ['寂静陵墓2楼', '寂静陵墓 2 层', '寂静陵墓2层', '静谧陵墓 2 楼', '墓穴 2 层', 'Crypt Level 2'] }),
  area('1_2_7', 2, '河道', 'The Riverways', { hasWaypoint: true, areaLevel: 15, aliases: ['Riverways'] }),
  area('1_2_9', 2, '西部密林', 'The Western Forest', { hasWaypoint: true, areaLevel: 17, aliases: ['西方森林', 'Western Forest'] }),
  area('1_2_10', 2, '织网者巢穴', "The Weaver's Chambers", { areaLevel: 18, aliases: ['织网者的巢穴', 'Weavers Chambers'] }),
  area('1_2_12', 2, '湿地', 'The Wetlands', { hasWaypoint: true, areaLevel: 19, aliases: ['Wetlands'] }),
  area('1_2_11', 2, '瓦尔废墟', 'The Vaal Ruins', { areaLevel: 20, aliases: ['Vaal Ruins'] }),
  area('1_2_8', 2, '北部密林', 'The Northern Forest', { hasWaypoint: true, areaLevel: 21, aliases: ['北方森林', 'Northern Forest'] }),
  area('1_2_13', 2, '惊魂树洞', 'The Dread Thicket', { areaLevel: 21, aliases: ['恐惧灌木丛', 'Dread Thicket'] }),
  area('1_2_14_2', 2, '洞穴', 'The Caverns', { hasWaypoint: true, areaLevel: 22, aliases: ['瀑布洞穴', 'Caverns'] }),
  area('1_2_14_3', 2, '古金字塔', 'The Ancient Pyramid', { areaLevel: 23, aliases: ['古代金字塔', '金字塔', 'Ancient Pyramid'] }),

  // === 第三章 ===
  area('1_3_1', 3, '萨恩城废墟', 'The City of Sarn', { hasWaypoint: true, areaLevel: 23, aliases: ['萨恩之城', 'City of Sarn'] }),
  area('1_3_town', 3, '萨恩营地', 'The Sarn Encampment', { isTown: true, hasWaypoint: true, areaLevel: 33, aliases: ['Sarn Encampment'] }),
  area('1_3_2', 3, '贫民窟', 'The Slums', { areaLevel: 24, aliases: ['Slums'] }),
  area('1_3_3_1', 3, '火葬场', 'The Crematorium', { hasWaypoint: true, areaLevel: 25, aliases: ['Crematorium'] }),
  area('1_3_10_1', 3, '下水道', 'The Sewers', { hasWaypoint: true, areaLevel: 26, aliases: ['下水道迷宮', '下水道迷宫', 'Sewers'] }),
  area('1_3_5', 3, '市集地带', 'The Marketplace', { hasWaypoint: true, areaLevel: 26, aliases: ['集市', '市集', 'Marketplace'] }),
  area('1_3_6', 3, '黑石陵墓', 'The Catacombs', { areaLevel: 27, aliases: ['地下墓穴', 'Catacombs'] }),
  area('1_3_7', 3, '激战广场', 'The Battlefront', { hasWaypoint: true, areaLevel: 27, aliases: ['前线战场', 'Battlefront'] }),
  area('1_3_8_1', 3, '日耀神殿 1 层', 'The Solaris Temple Level 1', { hasWaypoint: true, areaLevel: 27, aliases: ['日耀神殿1层', '日耀神殿：第 1 层', '日耀神殿 1→2 层', '日耀神殿', 'Solaris Temple Level 1'] }),
  area('1_3_8_2', 3, '日耀神殿 2 层', 'The Solaris Temple Level 2', { hasWaypoint: true, areaLevel: 28, aliases: ['日耀神殿2层', '日耀神殿：第 2 层', 'Solaris Temple Level 2'] }),
  area('1_3_9', 3, '不朽海港', 'The Docks', { hasWaypoint: true, areaLevel: 29, aliases: ['海港', '码头', 'Docks'] }),
  area('1_3_13', 3, '乌旗守卫兵营', 'The Ebony Barracks', { hasWaypoint: true, areaLevel: 29, aliases: ['黑檀兵营', '兵营', 'Ebony Barracks'] }),
  area('1_3_14_1', 3, '月影神殿 1 层', 'The Lunaris Temple Level 1', { hasWaypoint: true, areaLevel: 29, aliases: ['月影神殿1层', '月影神殿：第 1 层', '月影神殿 1→2 层', '月影神殿', 'Lunaris Temple Level 1'] }),
  area('1_3_14_2', 3, '月影神殿 2 层', 'The Lunaris Temple Level 2', { areaLevel: 30, aliases: ['月影神殿2层', '月影神殿：第 2 层', 'Lunaris Temple Level 2'] }),
  area('1_3_15', 3, '皇家花园', 'The Imperial Gardens', { hasWaypoint: true, areaLevel: 30, aliases: ['帝国花园', 'Imperial Gardens'] }),
  area('1_3_17_1', 3, '图书馆', 'The Library', { hasWaypoint: true, areaLevel: 30, aliases: ['Library'] }),
  area('1_3_17_2', 3, '档案室', 'The Archives', { areaLevel: 31, aliases: ['档案馆', 'Archives'] }),
  area('1_3_18_1', 3, '神权之塔', 'The Sceptre of God', { hasWaypoint: true, areaLevel: 32, aliases: ['神之权杖', 'Sceptre of God'] }),
  area('1_3_18_2', 3, '上层神权之塔', 'The Upper Sceptre of God', { areaLevel: 33, aliases: ['神权之塔上层', 'Upper Sceptre of God'] }),

  // === 第四章 ===
  area('1_4_1', 4, '水道遗迹', 'The Aqueduct', { hasWaypoint: true, areaLevel: 33, aliases: ['水渠', '高架水道', 'Aqueduct'] }),
  area('1_4_town', 4, '统治者之殿', 'Highgate', { isTown: true, hasWaypoint: true, areaLevel: 40, aliases: ['高门', '海格特'] }),
  area('1_4_2', 4, '干涸湖岸', 'The Dried Lake', { areaLevel: 34, aliases: ['干涸湖泊', 'Dried Lake'] }),
  area('1_4_3_1', 4, '漆黑矿坑 1 层', 'The Mines Level 1', { areaLevel: 34, aliases: ['漆黑矿坑:第 1 层', '漆黑矿坑：第 1 层', '漆黑矿坑1层', '漆黑矿坑 1→2 层', '漆黑矿坑', 'Mines Level 1'] }),
  area('1_4_3_2', 4, '漆黑矿坑 2 层', 'The Mines Level 2', { areaLevel: 35, aliases: ['漆黑矿坑:第 2 层', '漆黑矿坑：第 2 层', '漆黑矿坑2层', 'Mines Level 2'] }),
  area('1_4_3_3', 4, '水晶矿脉', 'The Crystal Veins', { hasWaypoint: true, areaLevel: 36, aliases: ['Crystal Veins'] }),
  area('1_4_5_1', 4, '德瑞索的幻境', "Daresso's Dream", { areaLevel: 37, aliases: ['德瑞索幻境', 'Daressos Dream'] }),
  area('1_4_5_2', 4, '大竞技场', 'The Grand Arena', { hasWaypoint: true, areaLevel: 38, aliases: ['Grand Arena'] }),
  area('1_4_4_1', 4, '冈姆的幻境', "Kaom's Dream", { areaLevel: 37, aliases: ['冈姆幻境', 'Kaoms Dream'] }),
  area('1_4_4_3', 4, '冈姆的堡垒', "Kaom's Stronghold", { hasWaypoint: true, areaLevel: 38, aliases: ['冈姆堡垒', 'Kaoms Stronghold'] }),
  area('1_4_6_1', 4, '巨兽沼泽 1 层', 'The Belly of the Beast Level 1', { areaLevel: 38, aliases: ['巨兽之腹 1 层', '巨兽之腹1层', '巨兽之腹：第 1 层', '巨兽之腹', '巨兽沼泽', 'Belly of the Beast Level 1'] }),
  area('1_4_6_2', 4, '巨兽沼泽 2 层', 'The Belly of the Beast Level 2', { areaLevel: 39, aliases: ['巨兽之腹 2 层', '巨兽之腹2层', '巨兽之腹：第 2 层', 'Belly of the Beast Level 2'] }),
  area('1_4_6_3', 4, '育灵之室', 'The Harvest', { hasWaypoint: true, areaLevel: 40, aliases: ['漆黑核心', '丰收之地', 'Harvest'] }),
  area('1_4_7', 4, '奥瑞亚之道', 'The Ascent', { areaLevel: 40, aliases: ['登云梯', '岩岸陡坡', 'Ascent'] }),

  // === 第五章 ===
  area('1_5_1', 5, '奴隶深坑', 'The Slave Pens', { hasWaypoint: true, areaLevel: 41, aliases: ['奴隶围栏', '奴役监牢', 'Slave Pens'] }),
  area('1_5_town', 5, '狱卒之塔', "Overseer's Tower", { isTown: true, hasWaypoint: true, areaLevel: 45, aliases: ['监守高塔', '监工之塔', 'Overseers Tower'] }),
  area('1_5_2', 5, '控制区', 'The Control Blocks', { areaLevel: 41, aliases: ['镇压地带', '控制街区', 'Control Blocks'] }),
  area('1_5_3', 5, '奥瑞亚广场', 'Oriath Square', { hasWaypoint: true, areaLevel: 42, aliases: ['奥瑞亚大广场'] }),
  area('1_5_4', 5, '圣堂高庭', 'The Templar Courts', { hasWaypoint: true, areaLevel: 42, aliases: ['圣堂广场', '神圣大教堂', '圣堂庭院', 'Templar Courts'] }),
  area('1_5_5', 5, '纯净圣殿', 'The Chamber of Innocence', { hasWaypoint: true, areaLevel: 43, aliases: ['无罪之室', 'Chamber of Innocence'] }),
  area('1_5_4b', 5, '化作火海的高庭', 'The Torched Courts', { areaLevel: 44, aliases: ['焚烧大教堂', '焦灼庭院', '燃烧庭院', 'Torched Courts'] }),
  area('1_5_3b', 5, '广场遗迹', 'The Ruined Square', { hasWaypoint: true, areaLevel: 44, aliases: ['焦黑广场', '大广场废墟', '废墟广场', '毁灭广场', 'Ruined Square'] }),
  area('1_5_6', 5, '藏古堂', 'The Ossuary', { areaLevel: 44, aliases: ['藏骨堂', '葬骨礼堂', 'Ossuary'] }),
  area('1_5_7', 5, '遗物圣所', 'The Reliquary', { hasWaypoint: true, areaLevel: 44, aliases: ['圣物间', '圣骨箱', 'Reliquary'] }),
  area('1_5_8', 5, '教堂顶楼', 'The Cathedral Rooftop', { hasWaypoint: true, areaLevel: 45, aliases: ['大教堂屋顶', '圣堂屋顶', 'Cathedral Rooftop'] }),

  // === 第六章 ===
  area('2_6_town', 6, '狮眼守望', "Lioneye's Watch", { isTown: true, hasWaypoint: true, areaLevel: 50, aliases: ['狮眼瞭望', 'Lioneyes Watch'] }),
  area('2_6_1', 6, '绝望岩滩', 'The Twilight Strand', { areaLevel: 45, aliases: ['Twilight Strand', '绝望海岸'] }),
  area('2_6_2', 6, '暮光海滩', 'The Coast', { hasWaypoint: true, areaLevel: 45, aliases: ['海岸', 'Coast'] }),
  area('2_6_3', 6, '海潮孤岛', 'The Tidal Island', { areaLevel: 45, aliases: ['潮汐孤岛', 'Tidal Island'] }),
  area('2_6_4', 6, '炙热盐沼', 'The Mud Flats', { areaLevel: 46, aliases: ['泥滩', '盐沼', 'Mud Flats'] }),
  area('2_6_5', 6, '卡鲁要塞', 'The Karui Fortress', { areaLevel: 46, aliases: ['卡鲁堡垒', '图克哈玛堡垒', 'Karui Fortress'] }),
  area('2_6_6', 6, '寂默山岭', 'The Ridge', { hasWaypoint: true, areaLevel: 46, aliases: ['山脊', '破碎山脊', 'Ridge'] }),
  area('2_6_7_1', 6, '禁灵之狱下层', 'The Lower Prison', { hasWaypoint: true, areaLevel: 47, aliases: ['监狱下层', 'Lower Prison'] }),
  area('2_6_7_2', 6, '薛朗之塔', "Shavronne's Tower", { areaLevel: 47, aliases: ['薛朗监塔', 'Shavronnes Tower'] }),
  area('2_6_8', 6, '监狱大门', "Prisoner's Gate", { hasWaypoint: true, areaLevel: 47, aliases: ['囚笼大门', '囚犯之门', 'Prisoners Gate'] }),
  area('2_6_9', 6, '西部密林', 'The Western Forest', { hasWaypoint: true, areaLevel: 48, aliases: ['西方森林', 'Western Forest'] }),
  area('2_6_10', 6, '河道', 'The Riverways', { hasWaypoint: true, areaLevel: 48, aliases: ['Riverways'] }),
  area('2_6_11', 6, '湿地', 'The Wetlands', { areaLevel: 48, aliases: ['孵化池', 'Wetlands'] }),
  area('2_6_12', 6, '南部森林', 'The Southern Forest', { hasWaypoint: true, areaLevel: 49, aliases: ['南方森林', 'Southern Forest'] }),
  area('2_6_13', 6, '怨忿之窟深处', 'The Cavern of Anger', { areaLevel: 49, aliases: ['愤怒之洞', '忿怒山洞', '怒火之窟', 'Cavern of Anger'] }),
  area('2_6_14', 6, '孤岛灯塔', 'The Beacon', { hasWaypoint: true, areaLevel: 49, aliases: ['烽火台', '绝望烽塔', '灯塔', 'Beacon'] }),
  area('2_6_15', 6, '惊海之王的海礁', "The Brine King's Reef", { hasWaypoint: true, areaLevel: 50, aliases: ['海洋王礁', '海洋王堡礁', '惊海王礁', 'Brine Kings Reef'] }),

  // === 第七章 ===
  area('2_7_town', 7, '断桥营地', 'The Bridge Encampment', { isTown: true, hasWaypoint: true, areaLevel: 55, aliases: ['桥头营地', '桥墩营地', 'Bridge Encampment'] }),
  area('2_7_1', 7, '河畔断桥', 'The Broken Bridge', { areaLevel: 50, aliases: ['破碎之桥', '断桥', 'Broken Bridge'] }),
  area('2_7_2', 7, '危机叉路', 'The Crossroads', { hasWaypoint: true, areaLevel: 51, aliases: ['危机岔路', '十字路口', 'Crossroads'] }),
  area('2_7_3', 7, '堕道遗迹', 'The Fellshrine Ruins', { areaLevel: 51, aliases: ['堕落圣地遗迹', 'Fellshrine Ruins'] }),
  area('2_7_4', 7, '寂静陵墓', 'The Crypt', { hasWaypoint: true, areaLevel: 51, aliases: ['静谧陵墓', '墓穴', 'Crypt'] }),
  area('2_7_5_1', 7, '罪孽之殿 1 层', 'The Chamber of Sins Level 1', { hasWaypoint: true, areaLevel: 52, aliases: ['罪孽之殿1层', '罪孽之殿：第一层', '罪孽之殿 1→2 层', '罪孽之殿', 'Chamber of Sins Level 1'] }),
  area('2_7_5_map', 7, '马雷格罗的藏身处', "Maligaro's Sanctum", { areaLevel: 52, aliases: ['马雷格罗圣殿', '马雷葛萝的书房', 'Maligaros Sanctum'] }),
  area('2_7_5_2', 7, '罪孽之殿 2 层', 'The Chamber of Sins Level 2', { areaLevel: 52, aliases: ['罪孽之殿2层', '罪孽之殿：第二层', 'Chamber of Sins Level 2'] }),
  area('2_7_6', 7, '兽穴', 'The Den', { hasWaypoint: true, areaLevel: 53, aliases: ['巢穴', 'Den'] }),
  area('2_7_7', 7, '灰原', 'The Ashen Fields', { hasWaypoint: true, areaLevel: 53, aliases: ['旱木原野', '灰烬原野', 'Ashen Fields'] }),
  area('2_7_8', 7, '北部密林', 'The Northern Forest', { hasWaypoint: true, areaLevel: 53, aliases: ['北方森林', 'Northern Forest'] }),
  area('2_7_9', 7, '惊魂树洞', 'The Dread Thicket', { areaLevel: 53, aliases: ['绝望之巢', '恐惧灌木丛', 'Dread Thicket'] }),
  area('2_7_10', 7, '堤道', 'The Causeway', { hasWaypoint: true, areaLevel: 54, aliases: ['长堤', 'Causeway'] }),
  area('2_7_11', 7, '瓦尔古城', 'The Vaal City', { hasWaypoint: true, areaLevel: 54, aliases: ['瓦尔城', '瓦尔城市', 'Vaal City'] }),
  area('2_7_12_1', 7, '坠欲之殿 1 层', 'The Temple of Decay Level 1', { areaLevel: 54, aliases: ['坠欲之殿1层', '坠欲之殿', '腐朽神殿 1 层', '腐朽神殿', '腐朽寺庙：第一层', '腐朽寺庙', 'Temple of Decay Level 1'] }),
  area('2_7_12_2', 7, '坠欲之殿 2 层', 'The Temple of Decay Level 2', { areaLevel: 55, aliases: ['坠欲之殿2层', '腐朽神殿 2 层', '腐朽寺庙：第二层', '阿拉卡力神殿', 'Temple of Decay Level 2'] }),

  // === 第八章 ===
  area('2_8_1', 8, '奇迹之墙', 'The Sarn Ramparts', { hasWaypoint: true, areaLevel: 55, aliases: ['萨恩城墙', '城墙', 'Sarn Ramparts'] }),
  area('2_8_town', 8, '萨恩营地', 'The Sarn Encampment', { isTown: true, hasWaypoint: true, areaLevel: 60, aliases: ['Sarn Encampment'] }),
  area('2_8_2_1', 8, '剧毒管道', 'The Toxic Conduits', { areaLevel: 56, aliases: ['毒液水道', '腐化渠道', 'Toxic Conduits'] }),
  area('2_8_2_2', 8, '德瑞的污水坑', "Doedre's Cesspool", { hasWaypoint: true, areaLevel: 56, aliases: ['德瑞的污水池', '德瑞的腐化池', '污水池', 'Doedres Cesspool'] }),
  area('2_8_8', 8, '中转码头', 'The Quay', { areaLevel: 57, aliases: ['启程码头', 'Quay'] }),
  area('2_8_9', 8, '稻穗之门', 'The Grain Gate', { hasWaypoint: true, areaLevel: 57, aliases: ['谷物之门', '粮储关口', 'Grain Gate'] }),
  area('2_8_10', 8, '帝国平原', 'The Imperial Fields', { hasWaypoint: true, areaLevel: 58, aliases: ['皇家大道', '皇家疆界', 'Imperial Fields'] }),
  area('2_8_12_1', 8, '日耀神殿 1 层', 'The Solaris Temple Level 1', { hasWaypoint: true, areaLevel: 59, aliases: ['日耀神殿1层', '日耀神殿：第一层', '日耀神殿', 'Solaris Temple Level 1'] }),
  area('2_8_12_2', 8, '日耀神殿 2 层', 'The Solaris Temple Level 2', { areaLevel: 59, aliases: ['日耀神殿2层', '日耀神殿：第二层', 'Solaris Temple Level 2'] }),
  area('2_8_11', 8, '日耀广场', 'The Solaris Concourse', { hasWaypoint: true, areaLevel: 58, aliases: ['日耀神广场', 'Solaris Concourse'] }),
  area('2_8_3', 8, '月色回廊', 'The Grand Promenade', { areaLevel: 56, aliases: ['宏伟行道', '大长廊', 'Grand Promenade'] }),
  area('2_8_5', 8, '古兵工厂', 'The Bath House', { hasWaypoint: true, areaLevel: 57, aliases: ['大浴场', '大浴堂', '浴场', 'Bath House'] }),
  area('2_8_4', 8, '贵族花园', 'The High Gardens', { areaLevel: 58, aliases: ['高地花园', '空中花园', '恐惧之池', 'High Gardens'] }),
  area('2_8_6', 8, '月影广场', 'The Lunaris Concourse', { hasWaypoint: true, areaLevel: 58, aliases: ['月影神广场', 'Lunaris Concourse'] }),
  area('2_8_7_1_', 8, '月影神殿 1 层', 'The Lunaris Temple Level 1', { hasWaypoint: true, areaLevel: 59, aliases: ['月影神殿1层', '月影神殿：第一层', '月影神殿 1→2 层', '月影神殿', 'Lunaris Temple Level 1'] }),
  area('2_8_7_2', 8, '月影神殿 2 层', 'The Lunaris Temple Level 2', { areaLevel: 59, aliases: ['月影神殿2层', '月影神殿：第二层', 'Lunaris Temple Level 2'] }),
  area('2_8_13', 8, '港湾大桥', 'The Harbour Bridge', { areaLevel: 60, aliases: ['海港大桥', '天空神殿', 'Harbour Bridge'] }),
  area('2_8_14', 8, '隐藏的薄弱之地', 'The Hidden Underbelly', { areaLevel: 58, aliases: ['暗腹', 'Hidden Underbelly'] }),

  // === 第九章 ===
  area('2_9_1', 9, '赤红通道', 'The Blood Aqueduct', { hasWaypoint: true, areaLevel: 61, aliases: ['血色水渠', '渗血水道', '血渠', 'Blood Aqueduct'] }),
  area('2_9_town', 9, '统治者之殿', 'Highgate', { isTown: true, hasWaypoint: true, areaLevel: 67, aliases: ['高门', '海格特'] }),
  area('2_9_2', 9, '斜坡', 'The Descent', { areaLevel: 61, aliases: ['下沉地区', 'Descent'] }),
  area('2_9_3', 9, '贫瘠之地', 'The Vastiri Desert', { hasWaypoint: true, areaLevel: 61, aliases: ['瓦斯提里沙漠', '瓦斯提里荒漠', 'Vastiri Desert'] }),
  area('2_9_4', 9, '绿洲', 'The Oasis', { areaLevel: 61, aliases: ['幻景绿洲', 'Oasis'] }),
  area('2_9_5', 9, '巨石丘陵', 'The Foothills', { hasWaypoint: true, areaLevel: 62, aliases: ['山麓', 'Foothills'] }),
  area('2_9_6', 9, '沸水湖泊', 'The Boiling Lake', { areaLevel: 62, aliases: ['沸腾湖', '沸腾湖泊', 'Boiling Lake'] }),
  area('2_9_7', 9, '隧道', 'The Tunnel', { hasWaypoint: true, areaLevel: 62, aliases: ['隧道遗迹', 'Tunnel'] }),
  area('2_9_8', 9, '采石场', 'The Quarry', { hasWaypoint: true, areaLevel: 63, aliases: ['废弃挖石场', '风神裂口', 'Quarry'] }),
  area('2_9_9', 9, '精炼厂', 'The Refinery', { areaLevel: 63, aliases: ['炼油厂', '破损炼油厂', 'Refinery'] }),
  area('2_9_10_1', 9, '巨兽沼泽', 'The Belly of the Beast', { areaLevel: 63, aliases: ['巨兽之腹', '兽穴之腹', 'Belly of the Beast'] }),
  area('2_9_10_2', 9, '育灵之室', 'The Rotting Core', { areaLevel: 64, aliases: ['腐化核心', '腐败之核', 'Rotting Core'] }),

  // === 第十章 ===
  area('2_10_town', 10, '奥瑞亚港', 'Oriath Docks', { isTown: true, hasWaypoint: true, areaLevel: 69, aliases: ['奥瑞亚码头', '奥瑞亚港口'] }),
  area('2_10_1', 10, '教堂顶楼', 'The Cathedral Rooftop', { areaLevel: 64, aliases: ['大教堂屋顶', '圣堂屋顶', 'Cathedral Rooftop'] }),
  area('2_10_2', 10, '广场遗迹', 'The Ravaged Square', { hasWaypoint: true, areaLevel: 64, aliases: ['劫后广场', '残摧大广场', '残破广场', 'Ravaged Square'] }),
  area('2_10_9', 10, '藏古堂', 'The Ossuary', { areaLevel: 67, aliases: ['藏骨堂', '葬骨礼堂', 'Ossuary'] }),
  area('2_10_3', 10, '化作火海的高庭', 'The Torched Courts', { areaLevel: 65, aliases: ['折磨之庭', '焚烧大教堂', 'Torched Courts'] }),
  area('2_10_4', 10, '亵渎之间', 'The Desecrated Chambers', { hasWaypoint: true, areaLevel: 65, aliases: ['亵渎之室', 'Desecrated Chambers'] }),
  area('2_10_7', 10, '控制区', 'The Control Blocks', { hasWaypoint: true, areaLevel: 66, aliases: ['镇压地带', '控制街区', 'Control Blocks'] }),
  area('2_10_8', 10, '遗物圣所', 'The Reliquary', { hasWaypoint: true, areaLevel: 67, aliases: ['圣物间', 'Reliquary'] }),
  area('2_10_5', 10, '藏骸运河', 'The Canals', { areaLevel: 66, aliases: ['运河', '阴尸河道', 'Canals'] }),
  area('2_10_6', 10, '饲槽', 'The Feeding Trough', { areaLevel: 67, aliases: ['食槽', '破沿血道', 'Feeding Trough'] }),

  // === 终章 ===
  area('2_11_endgame_town', 11, '卡鲁海滩', 'Karui Shores', { isTown: true, hasWaypoint: true, areaLevel: 69, aliases: ['卡鲁海岸'] })
])

export const STORY_AREA_BY_ID = Object.freeze(
  Object.fromEntries(STORY_AREA_CATALOG.map(entry => [entry.id, entry]))
)

const AREAS_BY_ACT = new Map()
const TOWN_BY_ACT = new Map()
for (const entry of STORY_AREA_CATALOG) {
  if (!AREAS_BY_ACT.has(entry.act)) AREAS_BY_ACT.set(entry.act, [])
  AREAS_BY_ACT.get(entry.act).push(entry)
  if (entry.isTown && !TOWN_BY_ACT.has(entry.act)) {
    TOWN_BY_ACT.set(entry.act, entry)
  }
}

export function normalizeStoryAreaId(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (STORY_AREA_BY_ID[trimmed]) return trimmed
  const underscored = trimmed.replace(/^([12])\s+(\d+)\s+(.+)$/, (_, part, act, rest) => `${part}_${act}_${rest.replace(/\s+/g, '_')}`)
  if (STORY_AREA_BY_ID[underscored]) return underscored
  return trimmed
}

export function isKnownStoryAreaId(raw) {
  const normalized = normalizeStoryAreaId(raw)
  return Boolean(normalized && STORY_AREA_BY_ID[normalized])
}

export function getStoryAreaById(raw) {
  const normalized = normalizeStoryAreaId(raw)
  return normalized ? (STORY_AREA_BY_ID[normalized] || null) : null
}

export function getStoryAreaAct(raw) {
  return getStoryAreaById(raw)?.act ?? null
}

export function isStoryTownArea(raw) {
  return getStoryAreaById(raw)?.isTown === true
}

export function getStoryTownByAct(act) {
  return TOWN_BY_ACT.get(Number(act)) || null
}

export function getStoryAreasByAct(act) {
  return AREAS_BY_ACT.get(Number(act)) || []
}

export function formatStoryActLabel(act, { serverId = 'cn' } = {}) {
  const num = Number(act)
  if (serverId === 'international') {
    return num === 11 ? 'Epilogue' : `Act ${num}`
  }
  return CN_ACT_LABELS[num] || `第${act}章`
}

export function formatStoryAreaLabel(entryOrId, { serverId = 'cn' } = {}) {
  const entry = typeof entryOrId === 'string' ? getStoryAreaById(entryOrId) : entryOrId
  if (!entry) return ''
  if (serverId === 'international') {
    return `${formatStoryActLabel(entry.act, { serverId })} · ${entry.name} / ${entry.enName}`
  }
  return `${formatStoryActLabel(entry.act)} · ${entry.name}`
}

export function getStoryAreaSelectGroups({ serverId = 'cn' } = {}) {
  const acts = [...AREAS_BY_ACT.keys()].sort((a, b) => a - b)
  return acts.map(act => ({
    act,
    label: serverId === 'international'
      ? `${formatStoryActLabel(act, { serverId })} · ${CN_ACT_GROUP_TITLES[act] || formatStoryActLabel(act)}`
      : (CN_ACT_GROUP_TITLES[act] || formatStoryActLabel(act)),
    options: (AREAS_BY_ACT.get(act) || []).map(entry => ({
      value: entry.id,
      label: formatStoryAreaLabel(entry, { serverId }),
      name: entry.name,
      enName: entry.enName,
      isTown: entry.isTown,
      searchText: [entry.name, entry.enName, ...entry.aliases].join(' ').toLowerCase()
    }))
  }))
}

const CN_DIGIT_MAP = Object.freeze({
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10
})

export function inferActNumberFromChapter(chapterName = '', chapterIndex = -1) {
  const text = String(chapterName || '').trim()
  if (text) {
    const arabic = text.match(/(?:第\s*(10|[1-9])\s*章|\bact\s*(10|[1-9])\b)/i)
    if (arabic) return Number(arabic[1] || arabic[2])
    const chinese = text.match(/第\s*([一二三四五六七八九十])\s*章/)
    if (chinese && CN_DIGIT_MAP[chinese[1]]) return CN_DIGIT_MAP[chinese[1]]
  }
  if (Number.isInteger(chapterIndex) && chapterIndex >= 0 && chapterIndex < 10) {
    return chapterIndex + 1
  }
  return null
}

function normalizeMatchText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[：:]/g, ':')
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildSearchTermsForArea(entry) {
  const rawTerms = [entry.name, entry.enName, ...(entry.aliases || [])]
  const seen = new Set()
  const terms = []
  for (const raw of rawTerms) {
    const normalized = normalizeMatchText(raw)
    if (!normalized || normalized.length < 2 || seen.has(normalized)) continue
    seen.add(normalized)
    terms.push({
      term: normalized,
      ascii: /^[a-z0-9 '._-]+$/.test(normalized),
      length: normalized.length
    })
  }
  return terms
}

const SEARCH_INDEX_BY_ACT = new Map()
const ALL_SEARCH_INDEX = []

for (const entry of STORY_AREA_CATALOG) {
  const item = { entry, terms: buildSearchTermsForArea(entry) }
  ALL_SEARCH_INDEX.push(item)
  if (!SEARCH_INDEX_BY_ACT.has(entry.act)) SEARCH_INDEX_BY_ACT.set(entry.act, [])
  SEARCH_INDEX_BY_ACT.get(entry.act).push(item)
}

function findTermPosition(haystack, termObj) {
  if (!termObj.ascii) {
    return haystack.indexOf(termObj.term)
  }
  const regex = new RegExp(`(?<![a-z0-9])${escapeRegExp(termObj.term)}(?![a-z0-9])`, 'i')
  const match = regex.exec(haystack)
  return match ? match.index : -1
}

function findBestMatchInSegment(segment, candidates, { preferNonTown = true, preferEarliest = true } = {}) {
  const normalized = normalizeMatchText(segment)
  if (!normalized) return null
  let best = null
  for (const { entry, terms } of candidates) {
    for (const termObj of terms) {
      const pos = findTermPosition(normalized, termObj)
      if (pos < 0) continue
      const candidate = {
        entry,
        pos,
        length: termObj.length,
        isTown: entry.isTown
      }
      if (!best) {
        best = candidate
        continue
      }
      // 同一位置或重叠子串时，较长词条优先（如“魅影船墓洞穴”优先于“魅影船墓”）
      const overlaps = (candidate.pos <= best.pos && candidate.pos + candidate.length >= best.pos + best.length)
        || (best.pos <= candidate.pos && best.pos + best.length >= candidate.pos + candidate.length)
      if (overlaps) {
        if (candidate.length > best.length) best = candidate
        continue
      }
      if (preferNonTown && candidate.isTown !== best.isTown) {
        // 仅当城镇词明显更靠前（如开头写着“狮眼守望：...”）时才让城镇胜出
        if (!candidate.isTown && best.pos > 0) {
          best = candidate
          continue
        }
        if (candidate.isTown && candidate.pos > 0) {
          continue
        }
      }
      if (preferEarliest) {
        if (candidate.pos < best.pos || (candidate.pos === best.pos && candidate.length > best.length)) {
          best = candidate
        }
      } else if (candidate.length > best.length || (candidate.length === best.length && candidate.pos < best.pos)) {
        best = candidate
      }
    }
  }
  return best?.entry || null
}

function detectExplicitOtherActTown(text) {
  const cnMatch = String(text || '').match(/(?:切回|回到?|前往|去)\s*第\s*(10|[1-9]|[一二三四五六七八九十])\s*章/)
  if (cnMatch) {
    const token = cnMatch[1]
    const act = CN_DIGIT_MAP[token] || Number(token)
    if (act >= 1 && act <= 10) return getStoryTownByAct(act)?.id || null
  }
  const enMatch = String(text || '').match(/(?:return|back|portal|go|warp|waypoint)\s+(?:to\s+)?act\s*(10|[1-9])\b/i)
  if (enMatch) {
    const act = Number(enMatch[1])
    if (act >= 1 && act <= 10) return getStoryTownByAct(act)?.id || null
  }
  return null
}

const LEADING_TOWN_PATTERN = /^(?:\[(?:回城|重登|回城\/重登|重登\/回城|切回[^\]]+|town|logout|relog|town\/logout|logout\/town)\]|回城|return\s+to\s+town\b|back\s+to\s+town\b|portal\s+to\s+town\b|logout\b|relog\b)/i

function extractEnglishDestinationSegment(segment) {
  const value = String(segment || '').trim()
  if (!value) return ''
  const arrowParts = value.split(/\s*(?:->|→)\s*/)
  if (arrowParts.length > 1) {
    return arrowParts[arrowParts.length - 1]
  }
  const prepMatch = value.match(/\b(?:enter|into|to)\s+([^,.;:()[\]]+)$/i)
  if (prepMatch) return prepMatch[1]
  return ''
}

export function inferStoryStepAreaId(stepText, { act = null } = {}) {
  const text = String(stepText || '').trim()
  if (!text) return ''

  const validAct = Number.isInteger(act) && act >= 1 && act <= 10 ? act : null
  const candidates = validAct
    ? [
        ...(SEARCH_INDEX_BY_ACT.get(validAct) || []),
        ...(validAct === 10 ? (SEARCH_INDEX_BY_ACT.get(11) || []) : [])
      ]
    : ALL_SEARCH_INDEX

  // 1. 明确以中/英文回城、重登或切回他章开头
  if (LEADING_TOWN_PATTERN.test(text)) {
    const otherTown = detectExplicitOtherActTown(text)
    if (otherTown) return otherTown
    const warpTarget = text.match(/(?:传|由|从)[^，。,：:]+?(?:进|进入|前往|到)\s*([^，。,：:（(【\[]+)/)
    if (warpTarget) {
      const hit = findBestMatchInSegment(warpTarget[1], candidates, { preferNonTown: true, preferEarliest: true })
      if (hit) return hit.id
    }
    if (validAct) {
      const town = getStoryTownByAct(validAct)
      if (town) return town.id
    }
  }

  // 2. 提取冒号前的主标题段（兼容中文与英文步骤标题）
  const colonIdx = text.search(/[：:]/)
  const header = colonIdx > 0 && colonIdx <= 48 ? text.slice(0, colonIdx) : ''
  if (header) {
    const destMatch = header.match(/(?:进|进入|前往|直奔|上|下|至)\s*([^→\-]+)$/)
    if (destMatch) {
      const destHit = findBestMatchInSegment(destMatch[1], candidates, { preferNonTown: false, preferEarliest: true })
      if (destHit) return destHit.id
    }
    const enDest = extractEnglishDestinationSegment(header)
    if (enDest) {
      const enDestHit = findBestMatchInSegment(enDest, candidates, { preferNonTown: false, preferEarliest: true })
      if (enDestHit) return enDestHit.id
    }
    const headerHit = findBestMatchInSegment(header, candidates, { preferNonTown: false, preferEarliest: true })
    if (headerHit) return headerHit.id
  }

  // 3. 无冒号标题或标题未命中：先检查明确的中文/英文目的地介词与箭头
  const firstClause = text.split(/[，。,；;]/)[0] || text
  const clauseDest = firstClause.match(/(?:进|进入|前往|回|回到)\s*([^，。,；;（(【\[]+)/)
  if (clauseDest) {
    const hit = findBestMatchInSegment(clauseDest[1], candidates, { preferNonTown: false, preferEarliest: true })
    if (hit) return hit.id
  }
  const enClauseDest = extractEnglishDestinationSegment(firstClause)
  if (enClauseDest) {
    const hit = findBestMatchInSegment(enClauseDest, candidates, { preferNonTown: false, preferEarliest: true })
    if (hit) return hit.id
  }
  if (/\b(?:return\s+to\s+town|back\s+to\s+town|portal\s+to\s+town)\b/i.test(firstClause) && validAct) {
    const town = getStoryTownByAct(validAct)
    if (town) return town.id
  }

  const fullHit = findBestMatchInSegment(text, candidates, { preferNonTown: true, preferEarliest: true })
  if (fullHit) return fullHit.id

  // 4. 跨章城镇兜底
  if (validAct) {
    const otherTown = detectExplicitOtherActTown(text)
    if (otherTown) return otherTown
  }

  return ''
}

export function resolveStepAreaId(step, { act = null } = {}) {
  const explicit = normalizeStoryAreaId(step?.areaId)
  if (explicit && isKnownStoryAreaId(explicit)) return explicit
  return inferStoryStepAreaId(step?.text, { act })
}
