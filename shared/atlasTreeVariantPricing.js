/**
 * PoE 3.30 异界天赋盘多选变体大点实时行情匹配、格式化与优选评分引擎（纯函数）。
 *
 * 严格基于 src/assets/data/atlas-tree-3.30.json 全部 33 个 isMultipleChoiceVariant 节点
 * 以及国服/国际服官方物品目录核对结果：
 * - 13 个涉及明确可计价掉落物的变体大点接入当前服实时行情；
 * - 20 个纯机制/玩法/词缀难度偏好变体保持静态默认推荐，绝不伪造价格。
 *
 * 原则：
 * 1. 同一变体大点内所有子项必须按同一计价基准（tier）横向比较，避免跨基准错比；
 * 2. 至少命中 2 个有效正数价格才产出推荐项，否则静默回退静态推荐；
 * 3. 「不会掉落某类丝线」的屏蔽节点（61620 解开丝线 / 64980 残损丝线）采用 min 模式，
 *    自动推荐屏蔽当前最便宜的丝线。
 */

function normalizePriceKey(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function buildEssenceOption(effectId, cnBase, enBase) {
  return {
    effectId,
    tiers: [
      {
        basisKey: 'deafening_essence',
        basisLabel: '破空精华',
        basisLabelEn: 'Deafening Essence',
        items: [
          {
            canonicalName: `${cnBase}之破空精华`,
            canonicalNameEn: `Deafening Essence of ${enBase}`,
            aliases: [
              `${cnBase}之破空精华`,
              `Deafening Essence of ${enBase}`,
              `${cnBase}之破空精髓`
            ]
          }
        ]
      },
      {
        basisKey: 'shrieking_essence',
        basisLabel: '尖啸精华',
        basisLabelEn: 'Shrieking Essence',
        items: [
          {
            canonicalName: `${cnBase}之尖啸精华`,
            canonicalNameEn: `Shrieking Essence of ${enBase}`,
            aliases: [
              `${cnBase}之尖啸精华`,
              `Shrieking Essence of ${enBase}`,
              `${cnBase}之尖啸精髓`
            ]
          }
        ]
      }
    ]
  }
}

function buildThreadOption(effectId, cnName, enName) {
  return {
    effectId,
    tiers: [
      {
        basisKey: 'thread',
        basisLabel: '丝线单价',
        basisLabelEn: 'Thread',
        items: [
          {
            canonicalName: cnName,
            canonicalNameEn: enName,
            aliases: [cnName, enName]
          }
        ]
      }
    ]
  }
}

/**
 * 全部 13 个可客观映射至市价库的 3.30 变体大点规则表。
 * 所有 nodeId 与 effectId 均与 src/assets/data/atlas-tree-3.30.json 一一核对。
 */
export const PRICEABLE_VARIANT_SPECS = Object.freeze({
  // 12826 树木栽培 (Arboriculture) - 庄园三种命能
  '12826': {
    nodeId: '12826',
    selectionMode: 'max',
    displayScale: 1000,
    unitMode: 'per1000',
    aggregation: 'first',
    options: [
      {
        effectId: 10181, // 活性根须 / Vivid Roots
        tiers: [
          {
            basisKey: 'lifeforce',
            basisLabel: '命能（每千个）',
            basisLabelEn: 'Lifeforce (per 1k)',
            items: [
              {
                canonicalName: '活性黄晶命能',
                canonicalNameEn: 'Vivid Crystallised Lifeforce',
                aliases: [
                  '活性黄晶命能',
                  'Vivid Crystallised Lifeforce',
                  '生机结晶命能',
                  '黄晶命能'
                ]
              }
            ]
          }
        ]
      },
      {
        effectId: 47548, // 荒野根须 / Wild Roots
        tiers: [
          {
            basisKey: 'lifeforce',
            basisLabel: '命能（每千个）',
            basisLabelEn: 'Lifeforce (per 1k)',
            items: [
              {
                canonicalName: '狂野紫晶命能',
                canonicalNameEn: 'Wild Crystallised Lifeforce',
                aliases: [
                  '狂野紫晶命能',
                  'Wild Crystallised Lifeforce',
                  '荒野结晶命能',
                  '紫晶命能'
                ]
              }
            ]
          }
        ]
      },
      {
        effectId: 13897, // 原始根须 / Primal Roots
        tiers: [
          {
            basisKey: 'lifeforce',
            basisLabel: '命能（每千个）',
            basisLabelEn: 'Lifeforce (per 1k)',
            items: [
              {
                canonicalName: '原始蓝晶命能',
                canonicalNameEn: 'Primal Crystallised Lifeforce',
                aliases: [
                  '原始蓝晶命能',
                  'Primal Crystallised Lifeforce',
                  '原始结晶命能',
                  '蓝晶命能'
                ]
              }
            ]
          }
        ]
      }
    ]
  },

  // 41332 压抑情感 (Repressed Emotion) - 6 种精华
  '41332': {
    nodeId: '41332',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildEssenceOption(39523, '煎熬', 'Anguish'),
      buildEssenceOption(46511, '折磨', 'Torment'),
      buildEssenceOption(6505, '苦难', 'Suffering'),
      buildEssenceOption(50056, '恐惧', 'Fear'),
      buildEssenceOption(31550, '热情', 'Zeal'),
      buildEssenceOption(45357, '厌恶', 'Loathing')
    ]
  },

  // 42092 恶劣情绪 (Ill Feeling) - 4 种精华
  '42092': {
    nodeId: '42092',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildEssenceOption(42547, '凄惨', 'Misery'),
      buildEssenceOption(30259, '傲视', 'Scorn'),
      buildEssenceOption(3743, '忌惮', 'Dread'),
      buildEssenceOption(2272, '忌妒', 'Envy')
    ]
  },

  // 50917 埋藏情感 (Buried Feeling) - 4 种精华
  '50917': {
    nodeId: '50917',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildEssenceOption(53191, '愤怒', 'Anger'),
      buildEssenceOption(56739, '憎恨', 'Hatred'),
      buildEssenceOption(13246, '雷霆', 'Wrath'),
      buildEssenceOption(22534, '轻视', 'Contempt')
    ]
  },

  // 56429 失格情感 (Unbecoming Emotion) - 6 种精华
  '56429': {
    nodeId: '56429',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildEssenceOption(5899, '悲痛', 'Woe'),
      buildEssenceOption(52262, '贪婪', 'Greed'),
      buildEssenceOption(13574, '疑惑', 'Doubt'),
      buildEssenceOption(53137, '肆虐', 'Rage'),
      buildEssenceOption(22483, '刻毒', 'Spite'),
      buildEssenceOption(41971, '哀惜', 'Sorrow')
    ]
  },

  // 39977 血仇 (Blood Feud) - 军团五阵营（优先雾隐水晶，回退永恒印记/裂片）
  '39977': {
    nodeId: '39977',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      {
        effectId: 61534, // 卡鲁军队
        tiers: [
          {
            basisKey: 'enshrouding_crystal',
            basisLabel: '雾隐水晶',
            basisLabelEn: 'Enshrouding Crystal',
            items: [{ canonicalName: '卡鲁雾隐水晶', canonicalNameEn: 'Karui Enshrouding Crystal', aliases: ['卡鲁雾隐水晶', 'Karui Enshrouding Crystal'] }]
          },
          {
            basisKey: 'timeless_emblem',
            basisLabel: '永恒印记',
            basisLabelEn: 'Timeless Emblem',
            items: [{ canonicalName: '永恒卡鲁印记', canonicalNameEn: 'Timeless Karui Emblem', aliases: ['永恒卡鲁印记', 'Timeless Karui Emblem'] }]
          },
          {
            basisKey: 'timeless_splinter',
            basisLabel: '永恒裂片',
            basisLabelEn: 'Timeless Splinter',
            items: [{ canonicalName: '永恒卡鲁裂片', canonicalNameEn: 'Timeless Karui Splinter', aliases: ['永恒卡鲁裂片', 'Timeless Karui Splinter'] }]
          }
        ]
      },
      {
        effectId: 34298, // 永恒帝国军队
        tiers: [
          {
            basisKey: 'enshrouding_crystal',
            basisLabel: '雾隐水晶',
            basisLabelEn: 'Enshrouding Crystal',
            items: [{ canonicalName: '帝国雾隐水晶', canonicalNameEn: 'Imperial Enshrouding Crystal', aliases: ['帝国雾隐水晶', 'Imperial Enshrouding Crystal'] }]
          },
          {
            basisKey: 'timeless_emblem',
            basisLabel: '永恒印记',
            basisLabelEn: 'Timeless Emblem',
            items: [{ canonicalName: '永恒帝国印记', canonicalNameEn: 'Timeless Eternal Emblem', aliases: ['永恒帝国印记', 'Timeless Eternal Emblem'] }]
          },
          {
            basisKey: 'timeless_splinter',
            basisLabel: '永恒裂片',
            basisLabelEn: 'Timeless Splinter',
            items: [{ canonicalName: '永恒帝国裂片', canonicalNameEn: 'Timeless Eternal Empire Splinter', aliases: ['永恒帝国裂片', 'Timeless Eternal Empire Splinter'] }]
          }
        ]
      },
      {
        effectId: 35722, // 瓦尔军队
        tiers: [
          {
            basisKey: 'enshrouding_crystal',
            basisLabel: '雾隐水晶',
            basisLabelEn: 'Enshrouding Crystal',
            items: [{ canonicalName: '瓦尔雾隐水晶', canonicalNameEn: 'Vaal Enshrouding Crystal', aliases: ['瓦尔雾隐水晶', 'Vaal Enshrouding Crystal'] }]
          },
          {
            basisKey: 'timeless_emblem',
            basisLabel: '永恒印记',
            basisLabelEn: 'Timeless Emblem',
            items: [{ canonicalName: '永恒瓦尔印记', canonicalNameEn: 'Timeless Vaal Emblem', aliases: ['永恒瓦尔印记', 'Timeless Vaal Emblem'] }]
          },
          {
            basisKey: 'timeless_splinter',
            basisLabel: '永恒裂片',
            basisLabelEn: 'Timeless Splinter',
            items: [{ canonicalName: '永恒瓦尔裂片', canonicalNameEn: 'Timeless Vaal Splinter', aliases: ['永恒瓦尔裂片', 'Timeless Vaal Splinter'] }]
          }
        ]
      },
      {
        effectId: 35281, // 圣堂教团军队
        tiers: [
          {
            basisKey: 'enshrouding_crystal',
            basisLabel: '雾隐水晶',
            basisLabelEn: 'Enshrouding Crystal',
            items: [{ canonicalName: '圣堂雾隐水晶', canonicalNameEn: 'Templar Enshrouding Crystal', aliases: ['圣堂雾隐水晶', 'Templar Enshrouding Crystal'] }]
          },
          {
            basisKey: 'timeless_emblem',
            basisLabel: '永恒印记',
            basisLabelEn: 'Timeless Emblem',
            items: [{ canonicalName: '永恒圣堂印记', canonicalNameEn: 'Timeless Templar Emblem', aliases: ['永恒圣堂印记', 'Timeless Templar Emblem'] }]
          },
          {
            basisKey: 'timeless_splinter',
            basisLabel: '永恒裂片',
            basisLabelEn: 'Timeless Splinter',
            items: [{ canonicalName: '永恒圣堂裂片', canonicalNameEn: 'Timeless Templar Splinter', aliases: ['永恒圣堂裂片', 'Timeless Templar Splinter'] }]
          }
        ]
      },
      {
        effectId: 64739, // 马拉克斯军队
        tiers: [
          {
            basisKey: 'enshrouding_crystal',
            basisLabel: '雾隐水晶',
            basisLabelEn: 'Enshrouding Crystal',
            items: [{ canonicalName: '马拉克斯雾隐水晶', canonicalNameEn: 'Maraketh Enshrouding Crystal', aliases: ['马拉克斯雾隐水晶', 'Maraketh Enshrouding Crystal'] }]
          },
          {
            basisKey: 'timeless_emblem',
            basisLabel: '永恒印记',
            basisLabelEn: 'Timeless Emblem',
            items: [{ canonicalName: '永恒马拉克斯印记', canonicalNameEn: 'Timeless Maraketh Emblem', aliases: ['永恒马拉克斯印记', 'Timeless Maraketh Emblem'] }]
          },
          {
            basisKey: 'timeless_splinter',
            basisLabel: '永恒裂片',
            basisLabelEn: 'Timeless Splinter',
            items: [{ canonicalName: '永恒马拉克斯裂片', canonicalNameEn: 'Timeless Maraketh Splinter', aliases: ['永恒马拉克斯裂片', 'Timeless Maraketh Splinter'] }]
          }
        ]
      }
    ]
  },

  // 54685 右旋丝线 (Dextral Threads) - 丝线掉落偏向 +200% (max)
  '54685': {
    nodeId: '54685',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildThreadOption(52289, '裂隙丝线', 'Breach Thread'),
      buildThreadOption(36845, '仪式丝线', 'Ritual Thread'),
      buildThreadOption(64463, '致命贪婪丝线', 'Ultimatum Thread'),
      buildThreadOption(46985, '先祖秘藏丝线', 'Expedition Thread'),
      buildThreadOption(56313, '穿越丝线', 'Incursion Thread')
    ]
  },

  // 61484 左旋丝线 (Sinistral Threads) - 丝线掉落偏向 +200% (max)
  '61484': {
    nodeId: '61484',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildThreadOption(47843, '深渊丝线', 'Abyss Thread'),
      buildThreadOption(29857, '猎魔丝线', 'Bestiary Thread'),
      buildThreadOption(14897, '菌潮丝线', 'Blight Thread'),
      buildThreadOption(1451, '背叛者丝线', 'Betrayal Thread'),
      buildThreadOption(44328, '军团丝线', 'Legion Thread')
    ]
  },

  // 61620 解开丝线 (Unthreaded) - 不会掉落指定类型丝线 -> 推荐屏蔽最便宜 (min)
  '61620': {
    nodeId: '61620',
    selectionMode: 'min',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildThreadOption(30960, '深渊丝线', 'Abyss Thread'),
      buildThreadOption(31094, '猎魔丝线', 'Bestiary Thread'),
      buildThreadOption(59208, '菌潮丝线', 'Blight Thread'),
      buildThreadOption(57958, '背叛者丝线', 'Betrayal Thread'),
      buildThreadOption(6251, '军团丝线', 'Legion Thread')
    ]
  },

  // 64980 残损丝线 (Threadbare) - 不会掉落指定类型丝线 -> 推荐屏蔽最便宜 (min)
  '64980': {
    nodeId: '64980',
    selectionMode: 'min',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      buildThreadOption(53700, '裂隙丝线', 'Breach Thread'),
      buildThreadOption(44382, '仪式丝线', 'Ritual Thread'),
      buildThreadOption(48744, '致命贪婪丝线', 'Ultimatum Thread'),
      buildThreadOption(43149, '先祖秘藏丝线', 'Expedition Thread'),
      buildThreadOption(8451, '穿越丝线', 'Incursion Thread')
    ]
  },

  // 7788 卡古兰情谊 (Kalguuran Companionship) - 先祖秘藏首领专属刷新通货
  '7788': {
    nodeId: '7788',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      {
        effectId: 15072, // 罗格 / Rog
        tiers: [
          {
            basisKey: 'expedition_reroll',
            basisLabel: '刷新通货',
            basisLabelEn: 'Reroll Currency',
            items: [{ canonicalName: '废金属', canonicalNameEn: 'Scrap Metal', aliases: ['废金属', 'Scrap Metal'] }]
          }
        ]
      },
      {
        effectId: 23532, // 桂温妮 / Gwennen
        tiers: [
          {
            basisKey: 'expedition_reroll',
            basisLabel: '刷新通货',
            basisLabelEn: 'Reroll Currency',
            items: [{ canonicalName: '骨牌', canonicalNameEn: 'Astragali', aliases: ['骨牌', 'Astragali'] }]
          }
        ]
      },
      {
        effectId: 131, // 图金 / Tujen
        tiers: [
          {
            basisKey: 'expedition_reroll',
            basisLabel: '刷新通货',
            basisLabelEn: 'Reroll Currency',
            items: [{ canonicalName: '异域铸币', canonicalNameEn: 'Exotic Coinage', aliases: ['异域铸币', 'Exotic Coinage'] }]
          }
        ]
      },
      {
        effectId: 53929, // 丹宁 / Dannig
        tiers: [
          {
            basisKey: 'expedition_reroll',
            basisLabel: '刷新通货',
            basisLabelEn: 'Reroll Currency',
            items: [{ canonicalName: '葬礼徽章', canonicalNameEn: 'Burial Medallion', aliases: ['葬礼徽章', 'Burial Medallion'] }]
          }
        ]
      }
    ]
  },

  // 7018 狩猎场 (Hunting Grounds) - 四大红兽族群最高价红兽对比
  '7018': {
    nodeId: '7018',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'peak',
    aggregation: 'max',
    options: [
      {
        effectId: 16876, // 水渊 / The Deep
        tiers: [
          {
            basisKey: 'bestiary_peak',
            basisLabel: '高价红兽',
            basisLabelEn: 'Top Red Beast',
            items: [
              { canonicalName: '深海鸣蛙', canonicalNameEn: 'Craicic Croaker', aliases: ['深海鸣蛙', '深海奇美拉', 'Craicic Croaker', 'Craicic Chimeral'] },
              { canonicalName: '深海附庸', canonicalNameEn: 'Craicic Vassal', aliases: ['深海附庸', 'Craicic Vassal'] },
              { canonicalName: '活性守望者', canonicalNameEn: 'Vivid Watcher', aliases: ['活性守望者', 'Vivid Watcher'] },
              { canonicalName: '深海初子 克林斯昂', canonicalNameEn: 'Craiceann, First of the Deep', aliases: ['深海初子 克林斯昂', '深海初子克林斯昂', '深海之初·克莱森', 'Craiceann, First of the Deep'] },
              { canonicalName: '原始碎爪蟹', canonicalNameEn: 'Primal Crushclaw', aliases: ['原始碎爪蟹', 'Primal Crushclaw'] },
              { canonicalName: '深海蛛蟹', canonicalNameEn: 'Craicic Spider Crab', aliases: ['深海蛛蟹', 'Craicic Spider Crab'] }
            ]
          }
        ]
      },
      {
        effectId: 36075, // 荒野 / The Wilds
        tiers: [
          {
            basisKey: 'bestiary_peak',
            basisLabel: '高价红兽',
            basisLabelEn: 'Top Red Beast',
            items: [
              { canonicalName: '荒野母兽', canonicalNameEn: 'Wild Bristle Matron', aliases: ['荒野母兽', '荒野鬃毛母兽', 'Wild Bristle Matron'] },
              { canonicalName: '荒野头狼', canonicalNameEn: 'Wild Hellion Alpha', aliases: ['荒野头狼', 'Wild Hellion Alpha'] },
              { canonicalName: '荒野荆背', canonicalNameEn: 'Wild Brambleback', aliases: ['荒野荆背', 'Wild Brambleback'] },
              { canonicalName: '大地初子 法瑞尔', canonicalNameEn: 'Farrul, First of the Plains', aliases: ['大地初子 法瑞尔', '大地初子法瑞尔', '大地之初·法瑞尔', 'Farrul, First of the Plains'] },
              { canonicalName: '大地巨虎', canonicalNameEn: 'Farric Tiger Alpha', aliases: ['大地巨虎', 'Farric Tiger Alpha'] },
              { canonicalName: '大地巨狼', canonicalNameEn: 'Farric Wolf Alpha', aliases: ['大地巨狼', '大地狼首领', 'Farric Wolf Alpha'] },
              { canonicalName: '大地巨型猞猁', canonicalNameEn: 'Farric Lynx Alpha', aliases: ['大地巨型猞猁', '大地山猫首领', 'Farric Lynx Alpha'] }
            ]
          }
        ]
      },
      {
        effectId: 31688, // 洞穴 / The Caverns
        tiers: [
          {
            basisKey: 'bestiary_peak',
            basisLabel: '高价红兽',
            basisLabelEn: 'Top Red Beast',
            items: [
              { canonicalName: '暗夜异蛛', canonicalNameEn: 'Fenumal Plagued Arachnid', aliases: ['暗夜异蛛', '暗夜瘟疫蜘蛛', 'Fenumal Plagued Arachnid'] },
              { canonicalName: '暗夜初子 费努姆斯', canonicalNameEn: 'Fenumus, First of the Night', aliases: ['暗夜初子 费努姆斯', '暗夜初子费努姆斯', '暗夜之初·菲努姆斯', 'Fenumus, First of the Night'] },
              { canonicalName: '暗夜杂交蛛', canonicalNameEn: 'Fenumal Hybrid Arachnid', aliases: ['暗夜杂交蛛', 'Fenumal Hybrid Arachnid'] },
              { canonicalName: '活性畸蛛', canonicalNameEn: 'Vivid Abberarach', aliases: ['活性畸蛛', 'Vivid Abberarach'] },
              { canonicalName: '原始囊唤者', canonicalNameEn: 'Primal Cystcaller', aliases: ['原始囊唤者', 'Primal Cystcaller'] }
            ]
          }
        ]
      },
      {
        effectId: 31858, // 沙漠 / The Sands
        tiers: [
          {
            basisKey: 'bestiary_peak',
            basisLabel: '高价红兽',
            basisLabelEn: 'Top Red Beast',
            items: [
              { canonicalName: '活性秃鹫', canonicalNameEn: 'Vivid Vulture', aliases: ['活性秃鹫', 'Vivid Vulture'] },
              { canonicalName: '苍空初子 萨奇沃', canonicalNameEn: 'Saqawal, First of the Sky', aliases: ['苍空初子 萨奇沃', '苍空初子萨奇沃', '天空之初·萨奇沃', 'Saqawal, First of the Sky'] },
              { canonicalName: '苍空猛禽', canonicalNameEn: 'Saqawine Rhex', aliases: ['苍空猛禽', 'Saqawine Rhex'] },
              { canonicalName: '原始猛禽族母', canonicalNameEn: 'Primal Rhex Matriarch', aliases: ['原始猛禽族母', 'Primal Rhex Matriarch'] },
              { canonicalName: '苍空毒血蛇', canonicalNameEn: 'Saqawine Blood Viper', aliases: ['苍空毒血蛇', '天空血毒蛇', 'Saqawine Blood Viper'] }
            ]
          }
        ]
      }
    ]
  },

  // 48364 肥沃土地 (Fertile Ground) - 3.30 孕育赠礼（行情入库即自动生效，无价静默回退）
  '48364': {
    nodeId: '48364',
    selectionMode: 'max',
    displayScale: 1,
    unitMode: 'unit',
    aggregation: 'first',
    options: [
      {
        effectId: 1963, // 供养 / Provisioning
        tiers: [
          {
            basisKey: 'wombgift',
            basisLabel: '孕育赠礼',
            basisLabelEn: 'Wombgift',
            items: [{ canonicalName: '供养孕育赠礼', canonicalNameEn: 'Provisioning Wombgift', aliases: ['供养孕育赠礼', 'Provisioning Wombgift'] }]
          }
        ]
      },
      {
        effectId: 56958, // 丰裕 / Lavish
        tiers: [
          {
            basisKey: 'wombgift',
            basisLabel: '孕育赠礼',
            basisLabelEn: 'Wombgift',
            items: [{ canonicalName: '丰裕孕育赠礼', canonicalNameEn: 'Lavish Wombgift', aliases: ['丰裕孕育赠礼', 'Lavish Wombgift'] }]
          }
        ]
      },
      {
        effectId: 64808, // 远古 / Ancient
        tiers: [
          {
            basisKey: 'wombgift',
            basisLabel: '孕育赠礼',
            basisLabelEn: 'Wombgift',
            items: [{ canonicalName: '远古孕育赠礼', canonicalNameEn: 'Ancient Wombgift', aliases: ['远古孕育赠礼', 'Ancient Wombgift'] }]
          }
        ]
      },
      {
        effectId: 62656, // 神秘 / Mysterious
        tiers: [
          {
            basisKey: 'wombgift',
            basisLabel: '孕育赠礼',
            basisLabelEn: 'Wombgift',
            items: [{ canonicalName: '神秘孕育赠礼', canonicalNameEn: 'Mysterious Wombgift', aliases: ['神秘孕育赠礼', 'Mysterious Wombgift'] }]
          }
        ]
      }
    ]
  }
})

export const PRICEABLE_VARIANT_NODE_IDS = Object.freeze(Object.keys(PRICEABLE_VARIANT_SPECS))

/**
 * 3.30 全部 10 种基础丝线规范表（按默认「不扰图优先」顺序排列，用于实时行情查询与倍增词缀最便宜丝线优选）。
 */
export const ATLAS_THREAD_SPECS = Object.freeze([
  Object.freeze({
    id: 'expedition',
    canonicalName: '先祖秘藏丝线',
    canonicalNameEn: 'Expedition Thread',
    shortLabel: '先祖秘藏',
    shortLabelEn: 'Expedition',
    aliases: ['先祖秘藏丝线', 'Expedition Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'blight',
    canonicalName: '菌潮丝线',
    canonicalNameEn: 'Blight Thread',
    shortLabel: '菌潮',
    shortLabelEn: 'Blight',
    aliases: ['菌潮丝线', 'Blight Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'incursion',
    canonicalName: '穿越丝线',
    canonicalNameEn: 'Incursion Thread',
    shortLabel: '穿越',
    shortLabelEn: 'Incursion',
    aliases: ['穿越丝线', 'Incursion Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'breach',
    canonicalName: '裂隙丝线',
    canonicalNameEn: 'Breach Thread',
    shortLabel: '裂隙',
    shortLabelEn: 'Breach',
    aliases: ['裂隙丝线', 'Breach Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'ritual',
    canonicalName: '仪式丝线',
    canonicalNameEn: 'Ritual Thread',
    shortLabel: '仪式',
    shortLabelEn: 'Ritual',
    aliases: ['仪式丝线', '驱灵丝线', 'Ritual Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'legion',
    canonicalName: '军团丝线',
    canonicalNameEn: 'Legion Thread',
    shortLabel: '军团',
    shortLabelEn: 'Legion',
    aliases: ['军团丝线', 'Legion Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'abyss',
    canonicalName: '深渊丝线',
    canonicalNameEn: 'Abyss Thread',
    shortLabel: '深渊',
    shortLabelEn: 'Abyss',
    aliases: ['深渊丝线', 'Abyss Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'ultimatum',
    canonicalName: '致命贪婪丝线',
    canonicalNameEn: 'Ultimatum Thread',
    shortLabel: '致命贪婪',
    shortLabelEn: 'Ultimatum',
    aliases: ['致命贪婪丝线', 'Ultimatum Thread'],
    disruptive: false
  }),
  Object.freeze({
    id: 'bestiary',
    canonicalName: '猎魔丝线',
    canonicalNameEn: 'Bestiary Thread',
    shortLabel: '猎魔',
    shortLabelEn: 'Bestiary',
    aliases: ['猎魔丝线', 'Bestiary Thread'],
    disruptive: true
  }),
  Object.freeze({
    id: 'betrayal',
    canonicalName: '背叛者丝线',
    canonicalNameEn: 'Betrayal Thread',
    shortLabel: '背叛者',
    shortLabelEn: 'Betrayal',
    aliases: ['背叛者丝线', 'Betrayal Thread'],
    disruptive: true
  })
])

/**
 * 3.30 常用刷图耗材规范表（不灭余烬、贤主钉、丝线雾玉等）。
 */
export const ATLAS_CONSUMABLE_SPECS = Object.freeze([
  Object.freeze({
    id: 'allflame_cloister',
    canonicalName: '回廊之不灭余烬',
    canonicalNameEn: 'Allflame Ember of the Cloister',
    shortLabel: '回廊之不灭余烬',
    shortLabelEn: 'Allflame of the Cloister',
    aliases: ['回廊之不灭余烬', 'Allflame Ember of the Cloister']
  }),
  Object.freeze({
    id: 'chisel_avarice',
    canonicalName: '贪婪之贤主钉',
    canonicalNameEn: "Maven's Chisel of Avarice",
    shortLabel: '贪婪之贤主钉',
    shortLabelEn: 'Chisel of Avarice',
    aliases: ['贪婪之贤主钉', "Maven's Chisel of Avarice"]
  }),
  Object.freeze({
    id: 'chisel_threads',
    canonicalName: '丝线之贤主钉',
    canonicalNameEn: "Maven's Chisel of Threads",
    shortLabel: '丝线之贤主钉',
    shortLabelEn: 'Chisel of Threads',
    aliases: ['丝线之贤主钉', "Maven's Chisel of Threads"]
  }),
  Object.freeze({
    id: 'chisel_divination',
    canonicalName: '神恩之贤主钉',
    canonicalNameEn: "Maven's Chisel of Divination",
    shortLabel: '神恩之贤主钉',
    shortLabelEn: 'Chisel of Divination',
    aliases: ['神恩之贤主钉', "Maven's Chisel of Divination"]
  }),
  Object.freeze({
    id: 'chisel_proliferation',
    canonicalName: '激增之贤主钉',
    canonicalNameEn: "Maven's Chisel of Proliferation",
    shortLabel: '激增之贤主钉',
    shortLabelEn: 'Chisel of Proliferation',
    aliases: ['激增之贤主钉', "Maven's Chisel of Proliferation"]
  }),
  Object.freeze({
    id: 'chisel_procurement',
    canonicalName: '征用之贤主钉',
    canonicalNameEn: "Maven's Chisel of Procurement",
    shortLabel: '征用之贤主钉',
    shortLabelEn: 'Chisel of Procurement',
    aliases: ['征用之贤主钉', "Maven's Chisel of Procurement"]
  }),
  Object.freeze({
    id: 'threaded_delirium_orb',
    canonicalName: '丝线的雾魇宝珠',
    canonicalNameEn: 'Threaded Delirium Orb',
    shortLabel: '丝线雾玉',
    shortLabelEn: 'Threaded Delirium Orb',
    aliases: ['丝线的雾魇宝珠', '丝线雾玉', 'Threaded Delirium Orb']
  })
])

export const ATLAS_THREAD_BY_ID = Object.freeze(
  Object.fromEntries(ATLAS_THREAD_SPECS.map((item) => [item.id, item]))
)

export const ATLAS_CONSUMABLE_BY_ID = Object.freeze(
  Object.fromEntries(ATLAS_CONSUMABLE_SPECS.map((item) => [item.id, item]))
)

export function isPriceableVariantNode(nodeId) {
  return Boolean(PRICEABLE_VARIANT_SPECS[String(nodeId || '')])
}

/**
 * 紧凑格式化混沌石数值，确保无 NaN / Infinity 且小数位整洁。
 */
export function formatCompactChaos(value) {
  const num = positiveFinite(value)
  if (!num) return ''
  if (num >= 100) return `${Math.round(num)}`
  if (num >= 10) return num.toFixed(1).replace(/\.0$/, '')
  if (num >= 1) return num.toFixed(2).replace(/\.?0+$/, '')
  if (num >= 0.1) return num.toFixed(3).replace(/\.?0+$/, '')
  return num.toFixed(4).replace(/\.?0+$/, '')
}

/**
 * 根据节点的展示模式格式化价格文本（中英文双语）。
 */
export function formatVariantPriceDisplay(chaosValue, { unitMode = 'unit', displayScale = 1 } = {}) {
  const unitChaos = positiveFinite(chaosValue)
  if (!unitChaos) {
    return { displayText: '', displayTextEn: '', unitDisplayText: '', unitDisplayTextEn: '' }
  }

  if (unitMode === 'per1000') {
    const perThousand = unitChaos * (displayScale || 1000)
    const perThousandText = formatCompactChaos(perThousand)
    const perOneText = formatCompactChaos(unitChaos)
    return {
      displayText: `${perThousandText} C/千`,
      displayTextEn: `${perThousandText} C/1k`,
      unitDisplayText: `${perOneText} C/个`,
      unitDisplayTextEn: `${perOneText} C/ea`
    }
  }

  const baseText = formatCompactChaos(unitChaos)
  if (unitMode === 'peak') {
    return {
      displayText: `最高 ${baseText} C`,
      displayTextEn: `Top ${baseText} C`,
      unitDisplayText: '',
      unitDisplayTextEn: ''
    }
  }

  return {
    displayText: `${baseText} C`,
    displayTextEn: `${baseText} C`,
    unitDisplayText: '',
    unitDisplayTextEn: ''
  }
}

/**
 * 将主进程价格库目录（buildPriceCatalog 结果）、国服原始快照或简单键值表
 * 统一归一化为 Map<normalizedName, { name, engname, chaosValue }>。
 */
export function buildPriceLookupFromCatalog(source) {
  const map = new Map()
  if (!source || typeof source !== 'object') return map

  const put = (rawKey, entry) => {
    const key = normalizePriceKey(rawKey)
    const chaosValue = positiveFinite(entry?.chaosValue ?? entry?.chaos ?? entry)
    if (!key || !chaosValue) return
    if (!map.has(key)) {
      map.set(key, {
        name: String(entry?.name || rawKey || '').trim(),
        engname: String(entry?.engname || '').trim(),
        chaosValue
      })
    }
  }

  if (source instanceof Map) {
    for (const [k, v] of source.entries()) {
      put(k, v)
    }
    return map
  }

  // 1. 标准 buildPriceCatalog 结果（CnPriceDbProvider / PoeNinjaPriceProvider 共用结构）
  if (source.indexes && typeof source.indexes.exactByName === 'object') {
    for (const [key, entry] of Object.entries(source.indexes.exactByName)) {
      if (!entry || typeof entry !== 'object') continue
      const chaosValue = positiveFinite(entry.chaosValue ?? entry.chaos)
      if (!chaosValue) continue
      put(key, entry)
      if (entry.name) put(entry.name, entry)
      if (entry.engname) put(entry.engname, entry)
    }
    return map
  }

  // 2. 国服原始 snapshot.json（currency.items + 可选 itemsByLeague）
  if (Array.isArray(source.currency?.items)) {
    for (const item of source.currency.items) {
      if (!item || typeof item !== 'object') continue
      const chaosValue = positiveFinite(item.chaos ?? item.chaosValue)
      if (!chaosValue) continue
      if (item.name) put(item.name, { name: item.name, engname: item.engname || '', chaosValue })
      if (item.engname) put(item.engname, { name: item.name || item.engname, engname: item.engname, chaosValue })
    }
    if (source.itemsByLeague && typeof source.itemsByLeague === 'object') {
      for (const bucket of Object.values(source.itemsByLeague)) {
        for (const entry of Array.isArray(bucket?.entries) ? bucket.entries : []) {
          const chaosValue = positiveFinite(entry?.chaos ?? entry?.chaosValue)
          if (!chaosValue) continue
          if (entry.name) put(entry.name, { name: entry.name, engname: entry.engname || '', chaosValue })
        }
      }
    }
    return map
  }

  // 3. 简单对象键值表（便于单测与预览注入，例如 { 'Vivid Crystallised Lifeforce': 0.05 }）
  for (const [key, value] of Object.entries(source)) {
    put(key, value)
  }
  return map
}

function lookupSpecItem(priceLookup, itemSpec) {
  for (const alias of itemSpec.aliases || []) {
    const hit = priceLookup.get(normalizePriceKey(alias))
    if (hit && positiveFinite(hit.chaosValue)) {
      return {
        name: itemSpec.canonicalName || hit.name,
        nameEn: itemSpec.canonicalNameEn || hit.engname || hit.name,
        chaosValue: Number(hit.chaosValue.toFixed(6))
      }
    }
  }
  return null
}

function evaluateOptionTier(priceLookup, tierSpec, aggregation = 'first') {
  const matched = []
  for (const itemSpec of tierSpec.items || []) {
    const hit = lookupSpecItem(priceLookup, itemSpec)
    if (hit) matched.push(hit)
  }
  if (!matched.length) return null

  matched.sort((a, b) => b.chaosValue - a.chaosValue)

  let chaosValue = matched[0].chaosValue
  if (aggregation === 'avg') {
    chaosValue = matched.reduce((sum, item) => sum + item.chaosValue, 0) / matched.length
  }

  return {
    chaosValue: Number(chaosValue.toFixed(6)),
    sampleItems: matched.slice(0, 3)
  }
}

/**
 * 提取全部 10 种 3.30 丝线与常用刷图耗材的实时单价字典（仅保留有效正数价格）。
 */
export function evaluateStrategyItemPrices(catalogOrLookup) {
  const lookup = catalogOrLookup instanceof Map
    ? catalogOrLookup
    : buildPriceLookupFromCatalog(catalogOrLookup)
  const itemPrices = {}

  const collect = (specs, kind) => {
    for (const spec of specs) {
      const hit = lookupSpecItem(lookup, spec)
      if (!hit || !positiveFinite(hit.chaosValue)) continue
      const formatted = formatVariantPriceDisplay(hit.chaosValue, { unitMode: 'unit', displayScale: 1 })
      itemPrices[spec.id] = {
        id: spec.id,
        kind,
        name: spec.canonicalName,
        nameEn: spec.canonicalNameEn,
        shortLabel: spec.shortLabel,
        shortLabelEn: spec.shortLabelEn,
        chaosValue: hit.chaosValue,
        displayText: formatted.displayText,
        displayTextEn: formatted.displayTextEn
      }
    }
  }

  collect(ATLAS_THREAD_SPECS, 'thread')
  collect(ATLAS_CONSUMABLE_SPECS, 'consumable')
  return itemPrices
}

/**
 * 基于价格目录计算全部可计价变体大点的实时参考价与推荐子项，并附带丝线/耗材单价字典。
 */
export function evaluateVariantMarketPrices(catalogOrLookup, {
  serverId = 'cn',
  league = '',
  provider = '',
  updatedAt = '',
  fetchedAt = 0,
  fromCache = true,
  refreshing = false
} = {}) {
  const lookup = buildPriceLookupFromCatalog(catalogOrLookup)
  const resolvedUpdatedAt = String(
    updatedAt
    || catalogOrLookup?.updatedAt
    || catalogOrLookup?.currencyCleanedAt
    || catalogOrLookup?.snapshotGeneratedAt
    || (Number(fetchedAt || catalogOrLookup?.fetchedAt) > 0
      ? new Date(Number(fetchedAt || catalogOrLookup?.fetchedAt)).toISOString()
      : '')
  )
  const resolvedFetchedAt = Number(fetchedAt || catalogOrLookup?.fetchedAt) || 0
  const resolvedLeague = String(league || catalogOrLookup?.league || '').trim()
  const resolvedProvider = String(provider || catalogOrLookup?.provider || '').trim()

  const nodes = {}
  let pricedNodeCount = 0

  for (const [nodeId, spec] of Object.entries(PRICEABLE_VARIANT_SPECS)) {
    const maxTierCount = Math.max(...spec.options.map((opt) => (opt.tiers || []).length), 0)
    let chosenTierIndex = -1
    let chosenResults = null
    let bestHitCount = 0

    // 同一节点内强制使用同一 tier 基准横向比较，优先选最早（最贴合 3.30 机制）且命中 >= 2 项的 tier
    for (let t = 0; t < maxTierCount; t += 1) {
      const trial = spec.options.map((opt) => {
        const tierSpec = opt.tiers?.[t]
        if (!tierSpec) return { opt, tierSpec: null, hit: null }
        return {
          opt,
          tierSpec,
          hit: evaluateOptionTier(lookup, tierSpec, spec.aggregation)
        }
      })
      const hits = trial.filter((row) => row.hit && positiveFinite(row.hit.chaosValue)).length
      if (hits >= 2) {
        chosenTierIndex = t
        chosenResults = trial
        bestHitCount = hits
        break
      }
      if (hits > bestHitCount) {
        bestHitCount = hits
        chosenTierIndex = t
        chosenResults = trial
      }
    }

    if (chosenTierIndex === -1 || !chosenResults || bestHitCount === 0) {
      continue
    }

    const firstTier = chosenResults.find((row) => row.tierSpec)?.tierSpec
    const basisLabel = firstTier?.basisLabel || ''
    const basisLabelEn = firstTier?.basisLabelEn || ''

    // 仅当至少 2 个选项有真实市价时，才产出自动优选推荐项（避免单项盲选）
    let recommendedEffectId = null
    if (bestHitCount >= 2) {
      const pricedRows = chosenResults.filter((row) => row.hit && positiveFinite(row.hit.chaosValue))
      pricedRows.sort((a, b) => {
        const diff = spec.selectionMode === 'min'
          ? a.hit.chaosValue - b.hit.chaosValue
          : b.hit.chaosValue - a.hit.chaosValue
        if (Math.abs(diff) > 1e-9) return diff
        // 同价稳定打破平局：保持节点原始选项顺序
        return spec.options.indexOf(a.opt) - spec.options.indexOf(b.opt)
      })
      recommendedEffectId = pricedRows[0]?.opt.effectId ?? null
    }

    const optionsMap = {}
    for (const row of chosenResults) {
      const effId = row.opt.effectId
      const chaosValue = row.hit ? row.hit.chaosValue : null
      const formatted = chaosValue
        ? formatVariantPriceDisplay(chaosValue, {
            unitMode: spec.unitMode,
            displayScale: spec.displayScale
          })
        : { displayText: '', displayTextEn: '', unitDisplayText: '', unitDisplayTextEn: '' }

      optionsMap[String(effId)] = {
        effectId: effId,
        chaosValue,
        score: chaosValue !== null ? Number((chaosValue * (spec.displayScale || 1)).toFixed(4)) : null,
        displayText: formatted.displayText,
        displayTextEn: formatted.displayTextEn,
        unitDisplayText: formatted.unitDisplayText,
        unitDisplayTextEn: formatted.unitDisplayTextEn,
        basisLabel,
        basisLabelEn,
        isRecommended: recommendedEffectId !== null && recommendedEffectId === effId,
        sampleItems: row.hit ? row.hit.sampleItems : []
      }
    }

    nodes[nodeId] = {
      nodeId,
      selectionMode: spec.selectionMode,
      recommendedEffectId,
      basisLabel,
      basisLabelEn,
      pricedOptionCount: bestHitCount,
      totalOptionCount: spec.options.length,
      updatedAt: resolvedUpdatedAt,
      options: optionsMap
    }

    if (recommendedEffectId !== null) {
      pricedNodeCount += 1
    }
  }

  const itemPrices = evaluateStrategyItemPrices(lookup)

  return {
    ready: pricedNodeCount > 0,
    serverId: serverId === 'international' ? 'international' : 'cn',
    league: resolvedLeague,
    provider: resolvedProvider,
    updatedAt: resolvedUpdatedAt,
    fetchedAt: resolvedFetchedAt,
    fromCache: Boolean(fromCache),
    refreshing: Boolean(refreshing),
    pricedNodeCount,
    nodes,
    itemPrices
  }
}

/**
 * 提取所有已具备可靠行情推荐的变体映射 `{ [nodeId]: effectId }`。
 */
export function extractRecommendedVariantMap(marketData) {
  const result = {}
  const nodes = marketData?.nodes
  if (!nodes || typeof nodes !== 'object') return result
  for (const [nodeId, info] of Object.entries(nodes)) {
    const rec = Number(info?.recommendedEffectId)
    if (Number.isInteger(rec) && rec > 0) {
      result[String(nodeId)] = rec
    }
  }
  return result
}
