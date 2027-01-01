/**
 * Boss 利润计算器静态数据表（纯 JS，主进程与渲染进程共享）。
 *
 * 定价策略 pricingPolicy 说明：
 * - catalog_exact:      通货 / 碎片 / 邀请 / 地图等标准品，直接取本服共享价格库（可按需核价）
 * - catalog_unique:     固定词缀传奇装备/药剂，国际服取 poe.ninja，国服优先众包并支持本服核价
 * - trade_unidentified: 高方差盲盒暗金（崇高愿景、禁断火/肉、守望之眼、无所遁形、意义的光辉等），
 *                       严禁使用 poe.ninja 已鉴定地板价，必须经本服市集未鉴定核价（identified: false）或手动填价
 * - catalog_gem_lv1:    Boss 专属技能石/强辅，国际服严格匹配 gemLevel === 1 && !corrupted，国服支持本服核价
 * - trade_special:      需特殊市集过滤条件的物品（如希鲁斯希望之线区分 Massive Ring），必须按专属过滤核价或手动填价
 */

export const BOSS_PRICING_POLICIES = Object.freeze([
  'catalog_exact',
  'catalog_unique',
  'trade_unidentified',
  'catalog_gem_lv1',
  'trade_special'
])

export const BOSS_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'pinnacle', label: '经典终局' }),
  Object.freeze({ id: 't17', label: 'T17 梦魇' }),
  Object.freeze({ id: 'memory_seasonal', label: '记忆与赛季' }),
  Object.freeze({ id: 'mechanic', label: '机制终局' })
])

export const BOSS_DIFFICULTIES = Object.freeze([
  Object.freeze({ id: 'all', label: '全部难度' }),
  Object.freeze({ id: 'normal', label: '普通' }),
  Object.freeze({ id: 'uber', label: '终极' })
])

const VALID_POLICY_SET = new Set(BOSS_PRICING_POLICIES)

function ticket(itemKey, nameCn, nameEn, amount, pricingPolicy = 'catalog_exact', extra = {}) {
  if (!VALID_POLICY_SET.has(pricingPolicy)) {
    throw new Error(`Invalid pricingPolicy for ticket ${itemKey}: ${pricingPolicy}`)
  }
  return Object.freeze({
    itemKey,
    nameCn,
    nameEn,
    amount,
    pricingPolicy,
    baseTypeCn: extra.baseTypeCn || '',
    baseTypeEn: extra.baseTypeEn || '',
    aliasesCn: Object.freeze(extra.aliasesCn || []),
    aliasesEn: Object.freeze(extra.aliasesEn || []),
    priceNote: extra.priceNote || '',
    tradeFilter: extra.tradeFilter ? Object.freeze({ ...extra.tradeFilter }) : null
  })
}

function drop(itemKey, nameCn, nameEn, dropRatePct, pricingPolicy = 'catalog_unique', extra = {}) {
  if (!VALID_POLICY_SET.has(pricingPolicy)) {
    throw new Error(`Invalid pricingPolicy for drop ${itemKey}: ${pricingPolicy}`)
  }
  const isBlindBox = pricingPolicy === 'trade_unidentified' || pricingPolicy === 'trade_special'
  return Object.freeze({
    itemKey,
    nameCn,
    nameEn,
    dropRatePct,
    rateApprox: extra.rateApprox || '',
    pricingPolicy,
    highValue: Boolean(extra.highValue || isBlindBox || pricingPolicy === 'catalog_gem_lv1'),
    baseTypeCn: extra.baseTypeCn || '',
    baseTypeEn: extra.baseTypeEn || '',
    aliasesCn: Object.freeze(extra.aliasesCn || []),
    aliasesEn: Object.freeze(extra.aliasesEn || []),
    priceNote: extra.priceNote || '',
    tradeFilter: extra.tradeFilter ? Object.freeze({ ...extra.tradeFilter }) : null
  })
}

function variant(def) {
  return Object.freeze({
    id: def.id,
    bossKey: def.bossKey,
    bossNameCn: def.bossNameCn,
    bossNameEn: def.bossNameEn,
    variantLabelCn: def.variantLabelCn || (def.difficulty === 'uber' ? '终极' : '普通'),
    variantLabelEn: def.variantLabelEn || (def.difficulty === 'uber' ? 'Uber' : 'Normal'),
    difficulty: def.difficulty === 'uber' ? 'uber' : 'normal',
    category: def.category || 'pinnacle',
    defaultDurationSec: Number(def.defaultDurationSec) > 0 ? Number(def.defaultDurationSec) : 90,
    tickets: Object.freeze(def.tickets || []),
    drops: Object.freeze(def.drops || []),
    note: def.note || ''
  })
}

export const BOSS_PROFIT_CATALOG = Object.freeze([
  // ==================== 1. 经典终局 (Classic Pinnacle) ====================
  Object.freeze({
    bossKey: 'shaper',
    bossNameCn: '塑界者',
    bossNameEn: 'The Shaper',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'shaper:normal',
        bossKey: 'shaper',
        bossNameCn: '塑界者',
        bossNameEn: 'The Shaper',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 180,
        tickets: [
          ticket('exact:fragment-of-the-phoenix', '记忆碎片(不死鸟)', 'Fragment of the Phoenix', 1, 'catalog_exact'),
          ticket('exact:fragment-of-the-hydra', '记忆碎片(九头蛇)', 'Fragment of the Hydra', 1, 'catalog_exact'),
          ticket('exact:fragment-of-the-minotaur', '记忆碎片(牛头人)', 'Fragment of the Minotaur', 1, 'catalog_exact'),
          ticket('exact:fragment-of-the-chimera', '记忆碎片(奇美拉)', 'Fragment of the Chimera', 1, 'catalog_exact')
        ],
        drops: [
          drop('exact:fragment-of-knowledge', '知识碎片', 'Fragment of Knowledge', 50, 'catalog_exact', { highValue: true }),
          drop('exact:fragment-of-shape', '塑形碎片', 'Fragment of Shape', 50, 'catalog_exact', { highValue: true }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 2, 'catalog_exact', { highValue: true, rateApprox: '~' }),
          drop('unique:dying-sun', '逝日', 'Dying Sun', 20, 'catalog_unique', { baseTypeCn: '红玉药剂', baseTypeEn: 'Ruby Flask', highValue: true }),
          drop('unique:shapers-touch', '塑界之触', "Shaper's Touch", 45, 'catalog_unique', { baseTypeCn: '圣战手套', baseTypeEn: 'Crusader Gloves' }),
          drop('unique:voidwalker', '虚空行者', 'Voidwalker', 20, 'catalog_unique', { baseTypeCn: '暗影者长靴', baseTypeEn: 'Murder Boots' }),
          drop('unique:solstice-vigil', '至日不眠', 'Solstice Vigil', 13, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet' }),
          drop('unique:starforge', '塑星者', 'Starforge', 2, 'catalog_unique', { baseTypeCn: '狱炎重剑', baseTypeEn: 'Infernal Sword', highValue: true, rateApprox: '~' })
        ]
      }),
      variant({
        id: 'shaper:uber',
        bossKey: 'shaper',
        bossNameCn: '塑界者',
        bossNameEn: 'The Shaper',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 210,
        tickets: [
          ticket('exact:cosmic-fragment', '寰宇碎片', 'Cosmic Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unid:sublime-vision', '崇高愿景', 'Sublime Vision', 2, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            rateApprox: '~',
            priceNote: '已鉴定废光环价格极低，必须按未鉴定盲盒核价'
          }),
          drop('exact:fragment-of-knowledge', '知识碎片', 'Fragment of Knowledge', 50, 'catalog_exact', { highValue: true }),
          drop('exact:fragment-of-shape', '塑形碎片', 'Fragment of Shape', 50, 'catalog_exact', { highValue: true }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 4, 'catalog_exact', { highValue: true, rateApprox: '~' }),
          drop('unique:dying-sun', '逝日', 'Dying Sun', 20, 'catalog_unique', { baseTypeCn: '红玉药剂', baseTypeEn: 'Ruby Flask', highValue: true }),
          drop('unique:echoes-of-creation', '创造回声', 'Echoes of Creation', 14, 'catalog_unique', { baseTypeCn: '皇室坚盔', baseTypeEn: 'Royal Burgonet' }),
          drop('unique:entropic-devastation', '熵能毁灭', 'Entropic Devastation', 14, 'catalog_unique', { baseTypeCn: '刺客护手', baseTypeEn: "Assassin's Mitts" }),
          drop('unique:shapers-touch', '塑界之触', "Shaper's Touch", 40, 'catalog_unique', { baseTypeCn: '圣战手套', baseTypeEn: 'Crusader Gloves' }),
          drop('unique:starforge', '塑星者', 'Starforge', 2.5, 'catalog_unique', { baseTypeCn: '狱炎重剑', baseTypeEn: 'Infernal Sword', highValue: true, rateApprox: '~' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'elder',
    bossNameCn: '裂界者',
    bossNameEn: 'The Elder',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'elder:normal',
        bossKey: 'elder',
        bossNameCn: '裂界者',
        bossNameEn: 'The Elder',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:fragment-of-constriction', '裂界守卫：约束碎片', 'Fragment of Constriction', 1, 'catalog_exact'),
          ticket('exact:fragment-of-enslavement', '裂界守卫：奴役碎片', 'Fragment of Enslavement', 1, 'catalog_exact'),
          ticket('exact:fragment-of-eradication', '裂界守卫：寂灭碎片', 'Fragment of Eradication', 1, 'catalog_exact'),
          ticket('exact:fragment-of-purification', '裂界守卫：净世碎片', 'Fragment of Purification', 1, 'catalog_exact')
        ],
        drops: [
          drop('unid:watchers-eye-ilvl85', '守望之眼（2词）', "Watcher's Eye", 25, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '普通裂界掉落 2 词未鉴定守望之眼（物等 85），核价限定未鉴定+物等 85',
            tradeFilter: { kind: 'watchers_eye_2mod', ilvlMin: 85, ilvlMax: 85 }
          }),
          drop('exact:fragment-of-terror', '恐怖碎片', 'Fragment of Terror', 50, 'catalog_exact', { highValue: true }),
          drop('exact:fragment-of-emptiness', '空虚碎片', 'Fragment of Emptiness', 50, 'catalog_exact', { highValue: true }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 2, 'catalog_exact', { highValue: true, rateApprox: '~' }),
          drop('unique:impresence', '隐逝', 'Impresence', 20, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet' }),
          drop('unique:cyclopean-coil', '巨岩指套', 'Cyclopean Coil', 22, 'catalog_unique', { baseTypeCn: '皮革腰带', baseTypeEn: 'Leather Belt' }),
          drop('unique:blasphemers-grasp', '亵渎者之握', "Blasphemer's Grasp", 20, 'catalog_unique', { baseTypeCn: '刺客护手', baseTypeEn: "Assassin's Mitts" }),
          drop('unique:shimmeron', '低伏暗光', 'Shimmeron', 8, 'catalog_unique', { baseTypeCn: '狂风法杖', baseTypeEn: 'Tornado Wand' }),
          drop('unique:nebuloch', '尼布洛克', 'Nebuloch', 8, 'catalog_unique', { baseTypeCn: '梦魇之锤', baseTypeEn: 'Nightmare Mace' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'uber-elder',
    bossNameCn: '终极裂界者',
    bossNameEn: "The Elder (Shaper's Realm)",
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'uber-elder:normal',
        bossKey: 'uber-elder',
        bossNameCn: '终极裂界者',
        bossNameEn: 'Uber Elder',
        variantLabelCn: '普通',
        variantLabelEn: 'Uber Elder',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:fragment-of-shape', '塑形碎片', 'Fragment of Shape', 1, 'catalog_exact'),
          ticket('exact:fragment-of-knowledge', '知识碎片', 'Fragment of Knowledge', 1, 'catalog_exact'),
          ticket('exact:fragment-of-terror', '恐怖碎片', 'Fragment of Terror', 1, 'catalog_exact'),
          ticket('exact:fragment-of-emptiness', '空虚碎片', 'Fragment of Emptiness', 1, 'catalog_exact')
        ],
        drops: [
          drop('unid:watchers-eye-ilvl86', '守望之眼（3词）', "Watcher's Eye", 35, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '终极裂界掉落 3 词未鉴定守望之眼（物等 86+），核价限定未鉴定+物等 86',
            tradeFilter: { kind: 'watchers_eye_3mod', ilvlMin: 86 }
          }),
          drop('unique:voidforge', '裂空者', 'Voidforge', 2, 'catalog_unique', { baseTypeCn: '狱炎重剑', baseTypeEn: 'Infernal Sword', highValue: true, rateApprox: '~' }),
          drop('unique:the-eternity-shroud', '永恒幽影', 'The Eternity Shroud', 2, 'catalog_unique', { baseTypeCn: '血色之衣', baseTypeEn: 'Blood Raiment', highValue: true, rateApprox: '~' }),
          drop('unique:indigon', '靛蓝之冠', 'Indigon', 18, 'catalog_unique', { baseTypeCn: '灵主之环', baseTypeEn: 'Hubris Circlet' }),
          drop('unique:mark-of-the-shaper', '塑界之印', 'Mark of the Shaper', 20, 'catalog_unique', { baseTypeCn: '蛋白石戒指', baseTypeEn: 'Opal Ring' }),
          drop('unique:mark-of-the-elder', '裂界之印', 'Mark of the Elder', 20, 'catalog_unique', { baseTypeCn: '合金戒指', baseTypeEn: 'Steel Ring' }),
          drop('unique:disintegrator', '裂世轮回', 'Disintegrator', 12, 'catalog_unique', { baseTypeCn: '风暴长杖', baseTypeEn: 'Maelström Staff' }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 3, 'catalog_exact', { highValue: true, rateApprox: '~' })
        ]
      }),
      variant({
        id: 'uber-elder:uber',
        bossKey: 'uber-elder',
        bossNameCn: '终极裂界者',
        bossNameEn: 'Uber Uber Elder',
        variantLabelCn: '终极',
        variantLabelEn: 'Uber Uber Elder',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 150,
        tickets: [
          ticket('exact:decaying-fragment', '枯败碎片', 'Decaying Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unid:watchers-eye-ilvl86', '守望之眼（3词）', "Watcher's Eye", 35, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '3 词未鉴定守望之眼（物等 86+），核价限定未鉴定+物等 86',
            tradeFilter: { kind: 'watchers_eye_3mod', ilvlMin: 86 }
          }),
          drop('unid:sublime-vision', '崇高愿景', 'Sublime Vision', 2, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            rateApprox: '~',
            priceNote: '已鉴定废光环价格极低，必须按未鉴定盲盒核价'
          }),
          drop('unique:voidforge', '裂空者', 'Voidforge', 2.5, 'catalog_unique', { baseTypeCn: '狱炎重剑', baseTypeEn: 'Infernal Sword', highValue: true, rateApprox: '~' }),
          drop('unique:the-eternity-shroud', '永恒幽影', 'The Eternity Shroud', 3, 'catalog_unique', { baseTypeCn: '血色之衣', baseTypeEn: 'Blood Raiment', highValue: true, rateApprox: '~' }),
          drop('unique:call-of-the-void', '虚空召唤', 'Call of the Void', 16, 'catalog_unique', { baseTypeCn: '蓝玉戒指', baseTypeEn: 'Sapphire Ring' }),
          drop('unique:soul-ascension', '灵魂飞升', 'Soul Ascension', 14, 'catalog_unique', { baseTypeCn: '禁礼护手', baseTypeEn: 'Carnal Mitts' }),
          drop('unique:indigon', '靛蓝之冠', 'Indigon', 18, 'catalog_unique', { baseTypeCn: '灵主之环', baseTypeEn: 'Hubris Circlet' }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 4, 'catalog_exact', { highValue: true, rateApprox: '~' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'maven',
    bossNameCn: '贤主',
    bossNameEn: 'The Maven',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'maven:normal',
        bossKey: 'maven',
        bossNameCn: '贤主',
        bossNameEn: 'The Maven',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 150,
        tickets: [
          ticket('exact:the-mavens-writ', '贤主敕令', "The Maven's Writ", 1, 'catalog_exact')
        ],
        drops: [
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 30, 'catalog_exact', { highValue: true }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 18, 'catalog_exact', { highValue: true }),
          drop('unique:legacy-of-fury', '愤恨遗产', 'Legacy of Fury', 25, 'catalog_unique', { baseTypeCn: '地蝮鳞长靴', baseTypeEn: 'Wyrmscale Boots' }),
          drop('unique:doppelganger-guise', '变形者外衣', 'Doppelgänger Guise', 12, 'catalog_unique', { baseTypeCn: '狂虐者束衣', baseTypeEn: 'Sadist Garb', aliasesEn: ['Doppelganger Guise'] }),
          drop('unique:viridis-veil', '维里迪的面纱', "Viridi's Veil", 18, 'catalog_unique', { baseTypeCn: '领主战冠', baseTypeEn: 'Praetor Crown' }),
          drop('unique:arns-anguish', '阿恩的痛苦', "Arn's Anguish", 12, 'catalog_unique', { baseTypeCn: '饰布腰带', baseTypeEn: 'Cloth Belt' }),
          drop('unique:gravens-secret', '葛拉文的秘宝', "Graven's Secret", 12, 'catalog_unique', { baseTypeCn: '饰布腰带', baseTypeEn: 'Cloth Belt' }),
          drop('unique:olesyas-delight', '奥莱西亚的喜悦', "Olesya's Delight", 12, 'catalog_unique', { baseTypeCn: '饰布腰带', baseTypeEn: 'Cloth Belt' }),
          drop('gem1:awakened-enlighten-support', '启蒙（强辅）', 'Awakened Enlighten Support', 0.3, 'catalog_gem_lv1', { highValue: true, rateApprox: '<', priceNote: '仅按 1 级未腐化强辅计价' }),
          drop('gem1:awakened-empower-support', '赋予（强辅）', 'Awakened Empower Support', 0.3, 'catalog_gem_lv1', { highValue: true, rateApprox: '<', priceNote: '仅按 1 级未腐化强辅计价' }),
          drop('gem1:awakened-enhance-support', '增幅（强辅）', 'Awakened Enhance Support', 0.3, 'catalog_gem_lv1', { highValue: true, rateApprox: '<', priceNote: '仅按 1 级未腐化强辅计价' })
        ]
      }),
      variant({
        id: 'maven:uber',
        bossKey: 'maven',
        bossNameCn: '贤主',
        bossNameEn: 'The Maven',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 180,
        tickets: [
          ticket('exact:reality-fragment', '现实碎片', 'Reality Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unique:progenesis', '茁育助长', 'Progenesis', 2, 'catalog_unique', { baseTypeCn: '紫晶药剂', baseTypeEn: 'Amethyst Flask', highValue: true, rateApprox: '~' }),
          drop('unid:impossible-escape', '无所遁形', 'Impossible Escape', 20, 'trade_unidentified', {
            baseTypeCn: '翠绿珠宝',
            baseTypeEn: 'Viridian Jewel',
            highValue: true,
            priceNote: '天生已腐化未鉴定盲盒（已鉴定冷门天赋点地板价极低），核价限定未鉴定+已腐化',
            tradeFilter: { corrupted: true }
          }),
          drop('unid:sublime-vision', '崇高愿景', 'Sublime Vision', 1.5, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            rateApprox: '~',
            priceNote: '必须按未鉴定盲盒核价'
          }),
          drop('gem1:awakened-empower-support', '赋予（强辅）', 'Awakened Empower Support', 1.2, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '仅按 1 级未腐化强辅计价' }),
          drop('gem1:awakened-enlighten-support', '启蒙（强辅）', 'Awakened Enlighten Support', 1.2, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '仅按 1 级未腐化强辅计价' }),
          drop('gem1:awakened-enhance-support', '增幅（强辅）', 'Awakened Enhance Support', 1.2, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '仅按 1 级未腐化强辅计价' }),
          drop('gem1:eclipse-support', '月蚀（辅）', 'Eclipse Support', 2, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '3.30 终极贤主专属卓越辅助（已移除旧版非三赋能强辅），仅按 1 级未腐化计价，社区掉率约 2%' }),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 40, 'catalog_exact', { highValue: true }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 30, 'catalog_exact', { highValue: true }),
          drop('unique:legacy-of-fury', '愤恨遗产', 'Legacy of Fury', 25, 'catalog_unique', { baseTypeCn: '地蝮鳞长靴', baseTypeEn: 'Wyrmscale Boots' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'sirus',
    bossNameCn: '诸界觉者希鲁斯',
    bossNameEn: 'Sirus, Awakener of Worlds',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'sirus:normal',
        bossKey: 'sirus',
        bossNameCn: '诸界觉者希鲁斯',
        bossNameEn: 'Sirus, Awakener of Worlds',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:al-hezmins-crest', '阿尔赫兹敏之冠', "Al-Hezmin's Crest", 1, 'catalog_exact'),
          ticket('exact:barans-crest', '巴兰之冠', "Baran's Crest", 1, 'catalog_exact'),
          ticket('exact:droxs-crest', '狄洛克斯之冠', "Drox's Crest", 1, 'catalog_exact'),
          ticket('exact:veritanias-crest', '维利塔妮娅之冠', "Veritania's Crest", 1, 'catalog_exact')
        ],
        drops: [
          drop('special:thread-of-hope:non-massive', '希望之线（普通圈）', 'Thread of Hope', 20, 'trade_special', {
            baseTypeCn: '赤红珠宝',
            baseTypeEn: 'Crimson Jewel',
            highValue: true,
            priceNote: '普通希鲁斯不掉巨大圈，核价自动排除巨大圈（Massive Ring）',
            tradeFilter: { kind: 'thread_of_hope_non_massive' }
          }),
          drop('exact:awakeners-orb', '觉醒者之石', "Awakener's Orb", 20, 'catalog_exact', { highValue: true }),
          drop('unique:crown-of-the-inward-eye', '内省之冠', 'Crown of the Inward Eye', 35, 'catalog_unique', { baseTypeCn: '箴言战冠', baseTypeEn: 'Prophet Crown' }),
          drop('unique:hands-of-the-high-templar', '神主之手', 'Hands of the High Templar', 22, 'catalog_unique', { baseTypeCn: '圣战手套', baseTypeEn: 'Crusader Gloves' }),
          drop('unique:the-saviour', '救世者', 'The Saviour', 2, 'catalog_unique', { baseTypeCn: '军团长剑', baseTypeEn: 'Legion Sword', highValue: true, rateApprox: '~' }),
          drop('gem1:annihilation-support', '抹灭（辅）', 'Annihilation Support', 1, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '3.30 希鲁斯专属卓越辅助，仅按 1 级未腐化计价（掉率暂按 ~1% 估算，可手动微调）' }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 2, 'catalog_exact', { highValue: true, rateApprox: '~' })
        ]
      }),
      variant({
        id: 'sirus:uber',
        bossKey: 'sirus',
        bossNameCn: '诸界觉者希鲁斯',
        bossNameEn: 'Sirus, Awakener of Worlds',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 150,
        tickets: [
          ticket('exact:awakening-fragment', '觉醒碎片', 'Awakening Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('special:thread-of-hope:massive', '希望之线（巨大圈）', 'Thread of Hope', 12, 'trade_special', {
            baseTypeCn: '赤红珠宝',
            baseTypeEn: 'Crimson Jewel',
            highValue: true,
            priceNote: '终极希鲁斯专属巨大圈（Massive Ring），核价限定已鉴定+未腐化+巨大圈',
            tradeFilter: { kind: 'thread_of_hope_massive' }
          }),
          drop('unique:oriaths-end', '奥瑞亚的尽头', "Oriath's End", 2, 'catalog_unique', { baseTypeCn: '灰岩药剂', baseTypeEn: 'Bismuth Flask', highValue: true, rateApprox: '~' }),
          drop('unique:the-burden-of-truth', '真相之担', 'The Burden of Truth', 16, 'catalog_unique', { baseTypeCn: '水晶腰带', baseTypeEn: 'Crystal Belt' }),
          drop('exact:awakeners-orb', '觉醒者之石', "Awakener's Orb", 25, 'catalog_exact', { highValue: true }),
          drop('unique:the-saviour', '救世者', 'The Saviour', 3, 'catalog_unique', { baseTypeCn: '军团长剑', baseTypeEn: 'Legion Sword', highValue: true, rateApprox: '~' }),
          drop('gem1:annihilation-support', '抹灭（辅）', 'Annihilation Support', 2, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '3.30 终极希鲁斯专属卓越辅助（已移除旧版强辅），仅按 1 级未腐化计价（掉率暂按 ~2% 估算，可手动微调）' }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 4, 'catalog_exact', { highValue: true, rateApprox: '~' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'eater',
    bossNameCn: '灭界者',
    bossNameEn: 'The Eater of Worlds',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'eater:normal',
        bossKey: 'eater',
        bossNameCn: '灭界者',
        bossNameEn: 'The Eater of Worlds',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 45,
        tickets: [
          ticket('exact:screaming-invitation', '咆哮的邀请', 'Screaming Invitation', 1, 'catalog_exact')
        ],
        drops: [
          drop('unid:forbidden-flesh', '禁断之肉', 'Forbidden Flesh', 6, 'trade_unidentified', {
            baseTypeCn: '钴蓝珠宝',
            baseTypeEn: 'Cobalt Jewel',
            highValue: true,
            priceNote: '天生已腐化未鉴定盲盒（已鉴定冷门升华地板价极低），核价限定未鉴定+已腐化',
            tradeFilter: { corrupted: true }
          }),
          drop('unique:ashes-of-the-stars', '群星之灰', 'Ashes of the Stars', 2, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet', highValue: true, rateApprox: '~' }),
          drop('unique:melding-of-the-flesh', '血肉融合', 'Melding of the Flesh', 8, 'catalog_unique', { baseTypeCn: '钴蓝珠宝', baseTypeEn: 'Cobalt Jewel', highValue: true }),
          drop('unique:inextricable-fate', '宿命', 'Inextricable Fate', 25, 'catalog_unique', { baseTypeCn: '逃亡之靴', baseTypeEn: 'Fugitive Boots' }),
          drop('unique:the-eternal-struggle', '永恒之战', 'The Eternal Struggle', 20, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet' }),
          drop('unique:the-gluttonous-tide', '贪婪之潮', 'The Gluttonous Tide', 20, 'catalog_unique', { baseTypeCn: '城塞战弓', baseTypeEn: 'Citadel Bow' }),
          drop('exact:eldritch-chaos-orb', '古灵混沌石', 'Eldritch Chaos Orb', 35, 'catalog_exact'),
          drop('exact:eldritch-orb-of-annulment', '古灵剥离石', 'Eldritch Orb of Annulment', 35, 'catalog_exact'),
          drop('exact:eldritch-exalted-orb', '古灵崇高石', 'Eldritch Exalted Orb', 35, 'catalog_exact'),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 22, 'catalog_exact', { highValue: true })
        ]
      }),
      variant({
        id: 'eater:uber',
        bossKey: 'eater',
        bossNameCn: '灭界者',
        bossNameEn: 'The Eater of Worlds',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 60,
        tickets: [
          ticket('exact:devouring-fragment', '灭界碎片', 'Devouring Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unique:nimis', '尼米斯', 'Nimis', 2, 'catalog_unique', { baseTypeCn: '黄玉戒指', baseTypeEn: 'Topaz Ring', highValue: true, rateApprox: '~' }),
          drop('unid:forbidden-flesh', '禁断之肉', 'Forbidden Flesh', 12, 'trade_unidentified', {
            baseTypeCn: '钴蓝珠宝',
            baseTypeEn: 'Cobalt Jewel',
            highValue: true,
            priceNote: '天生已腐化未鉴定盲盒，核价限定未鉴定+已腐化',
            tradeFilter: { corrupted: true }
          }),
          drop('unique:ashes-of-the-stars', '群星之灰', 'Ashes of the Stars', 4, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet', highValue: true, rateApprox: '~' }),
          drop('unique:melding-of-the-flesh', '血肉融合', 'Melding of the Flesh', 10, 'catalog_unique', { baseTypeCn: '钴蓝珠宝', baseTypeEn: 'Cobalt Jewel', highValue: true }),
          drop('exact:exceptional-eldritch-ichor', '卓越古灵溶液', 'Exceptional Eldritch Ichor', 100, 'catalog_exact'),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 35, 'catalog_exact', { highValue: true }),
          drop('exact:eldritch-chaos-orb', '古灵混沌石', 'Eldritch Chaos Orb', 50, 'catalog_exact'),
          drop('exact:eldritch-orb-of-annulment', '古灵剥离石', 'Eldritch Orb of Annulment', 50, 'catalog_exact'),
          drop('exact:eldritch-exalted-orb', '古灵崇高石', 'Eldritch Exalted Orb', 50, 'catalog_exact')
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'exarch',
    bossNameCn: '焚界者',
    bossNameEn: 'The Searing Exarch',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'exarch:normal',
        bossKey: 'exarch',
        bossNameCn: '焚界者',
        bossNameEn: 'The Searing Exarch',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 45,
        tickets: [
          ticket('exact:incandescent-invitation', '炽焰的邀请', 'Incandescent Invitation', 1, 'catalog_exact')
        ],
        drops: [
          drop('unid:forbidden-flame', '禁断之火', 'Forbidden Flame', 6, 'trade_unidentified', {
            baseTypeCn: '赤红珠宝',
            baseTypeEn: 'Crimson Jewel',
            highValue: true,
            priceNote: '天生已腐化未鉴定盲盒（已鉴定冷门升华地板价极低），核价限定未鉴定+已腐化',
            tradeFilter: { corrupted: true }
          }),
          drop('unique:crystallised-omniscience', '结晶全知', 'Crystallised Omniscience', 2, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet', highValue: true, rateApprox: '~' }),
          drop('unique:dawnbreaker', '破晓者', 'Dawnbreaker', 30, 'catalog_unique', { baseTypeCn: '巨型塔盾', baseTypeEn: 'Colossal Tower Shield' }),
          drop('unique:the-annihilating-light', '摧残之光', 'The Annihilating Light', 25, 'catalog_unique', { baseTypeCn: '细柄长杖', baseTypeEn: 'Quarterstaff' }),
          drop('unique:dissolution-of-the-flesh', '血肉分崩', 'Dissolution of the Flesh', 12, 'catalog_unique', { baseTypeCn: '赤红珠宝', baseTypeEn: 'Crimson Jewel' }),
          drop('exact:eldritch-chaos-orb', '古灵混沌石', 'Eldritch Chaos Orb', 35, 'catalog_exact'),
          drop('exact:eldritch-orb-of-annulment', '古灵剥离石', 'Eldritch Orb of Annulment', 35, 'catalog_exact'),
          drop('exact:eldritch-exalted-orb', '古灵崇高石', 'Eldritch Exalted Orb', 35, 'catalog_exact'),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 22, 'catalog_exact', { highValue: true })
        ]
      }),
      variant({
        id: 'exarch:uber',
        bossKey: 'exarch',
        bossNameCn: '焚界者',
        bossNameEn: 'The Searing Exarch',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 60,
        tickets: [
          ticket('exact:blazing-fragment', '焚焰碎片', 'Blazing Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unid:forbidden-flame', '禁断之火', 'Forbidden Flame', 12, 'trade_unidentified', {
            baseTypeCn: '赤红珠宝',
            baseTypeEn: 'Crimson Jewel',
            highValue: true,
            priceNote: '天生已腐化未鉴定盲盒，核价限定未鉴定+已腐化',
            tradeFilter: { corrupted: true }
          }),
          drop('unique:crystallised-omniscience', '结晶全知', 'Crystallised Omniscience', 4, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet', highValue: true, rateApprox: '~' }),
          drop('unique:dawnbreaker', '破晓者', 'Dawnbreaker', 28, 'catalog_unique', { baseTypeCn: '巨型塔盾', baseTypeEn: 'Colossal Tower Shield' }),
          drop('unique:dissolution-of-the-flesh', '血肉分崩', 'Dissolution of the Flesh', 14, 'catalog_unique', { baseTypeCn: '赤红珠宝', baseTypeEn: 'Crimson Jewel' }),
          drop('exact:exceptional-eldritch-ember', '卓越古灵余烬', 'Exceptional Eldritch Ember', 100, 'catalog_exact'),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 35, 'catalog_exact', { highValue: true }),
          drop('exact:eldritch-chaos-orb', '古灵混沌石', 'Eldritch Chaos Orb', 50, 'catalog_exact'),
          drop('exact:eldritch-orb-of-annulment', '古灵剥离石', 'Eldritch Orb of Annulment', 50, 'catalog_exact'),
          drop('exact:eldritch-exalted-orb', '古灵崇高石', 'Eldritch Exalted Orb', 50, 'catalog_exact')
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'venarius',
    bossNameCn: '脑层 · 维纳留斯',
    bossNameEn: 'Venarius (Cortex)',
    category: 'pinnacle',
    variants: Object.freeze([
      variant({
        id: 'venarius:normal',
        bossKey: 'venarius',
        bossNameCn: '脑层 · 维纳留斯',
        bossNameEn: 'Venarius (Cortex)',
        difficulty: 'normal',
        category: 'pinnacle',
        defaultDurationSec: 120,
        tickets: [
          ticket('unique_map:cortex', '脑层', 'Cortex', 1, 'catalog_exact', {
            baseTypeCn: '地图',
            baseTypeEn: 'Map',
            tradeFilter: { kind: 'unique_map' }
          })
        ],
        drops: [
          drop('unique:bottled-faith', '瓶中信仰', 'Bottled Faith', 6, 'catalog_unique', { baseTypeCn: '硫磺药剂', baseTypeEn: 'Sulphur Flask', highValue: true }),
          drop('unique:rational-doctrine', '理性主义', 'Rational Doctrine', 6, 'catalog_unique', { baseTypeCn: '钴蓝珠宝', baseTypeEn: 'Cobalt Jewel', highValue: true }),
          drop('unique:nebulis', '内布利斯', 'Nebulis', 25, 'catalog_unique', { baseTypeCn: '虚影短杖', baseTypeEn: 'Void Sceptre' }),
          drop('unique:garb-of-the-ephemeral', '无常法袍', 'Garb of the Ephemeral', 22, 'catalog_unique', { baseTypeCn: '智者之袍', baseTypeEn: "Savant's Robe" }),
          drop('unique:offering-to-the-serpent', '暴君之握', 'Offering to the Serpent', 22, 'catalog_unique', { baseTypeCn: '军团手套', baseTypeEn: 'Legion Gloves' })
        ]
      }),
      variant({
        id: 'venarius:uber',
        bossKey: 'venarius',
        bossNameCn: '脑层 · 维纳留斯',
        bossNameEn: 'Venarius (Cortex)',
        difficulty: 'uber',
        category: 'pinnacle',
        defaultDurationSec: 150,
        tickets: [
          ticket('exact:synthesising-fragment', '追忆碎片', 'Synthesising Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unique:bottled-faith', '瓶中信仰', 'Bottled Faith', 10, 'catalog_unique', { baseTypeCn: '硫磺药剂', baseTypeEn: 'Sulphur Flask', highValue: true }),
          drop('unique:rational-doctrine', '理性主义', 'Rational Doctrine', 14, 'catalog_unique', { baseTypeCn: '钴蓝珠宝', baseTypeEn: 'Cobalt Jewel', highValue: true }),
          drop('unique:nebulis', '内布利斯', 'Nebulis', 25, 'catalog_unique', { baseTypeCn: '虚影短杖', baseTypeEn: 'Void Sceptre' }),
          drop('unique:garb-of-the-ephemeral', '无常法袍', 'Garb of the Ephemeral', 22, 'catalog_unique', { baseTypeCn: '智者之袍', baseTypeEn: "Savant's Robe" }),
          drop('unique:offering-to-the-serpent', '暴君之握', 'Offering to the Serpent', 20, 'catalog_unique', { baseTypeCn: '军团手套', baseTypeEn: 'Legion Gloves' }),
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 4, 'catalog_exact', { highValue: true, rateApprox: '~' })
        ]
      })
    ])
  }),

  // ==================== 2. T17 梦魇地图 (5 张) ====================
  Object.freeze({
    bossKey: 't17-ziggurat',
    bossNameCn: '灵祭塔庙（T17）',
    bossNameEn: 'Ziggurat (T17)',
    category: 't17',
    variants: Object.freeze([
      variant({
        id: 't17-ziggurat:normal',
        bossKey: 't17-ziggurat',
        bossNameCn: '灵祭塔庙（T17）',
        bossNameEn: 'Ziggurat (T17)',
        difficulty: 'normal',
        category: 't17',
        defaultDurationSec: 180,
        note: '仅统计首领保底碎片与首领专属暗金，不含小怪清图收益',
        tickets: [
          ticket('map:ziggurat', '灵祭塔庙', 'Ziggurat Map', 1, 'catalog_exact', {
            baseTypeCn: '梦魇地图',
            baseTypeEn: 'Nightmare Map',
            aliasesCn: ['灵祭塔庙地图', '灵祭塔庙（梦魇）', '梦魇地图'],
            aliasesEn: ['Ziggurat Nightmare Map', 'Nightmare Map'],
            priceNote: '3.30 统一使用底材「梦魇地图 / Nightmare Map」入图（无地图阶级属性）',
            tradeFilter: { kind: 'map_t17' }
          })
        ],
        drops: [
          drop('exact:blazing-fragment', '焚焰碎片', 'Blazing Fragment', 75, 'catalog_exact', { highValue: true }),
          drop('exact:devouring-fragment', '灭界碎片', 'Devouring Fragment', 75, 'catalog_exact', { highValue: true }),
          drop('unique:ravenous-passion', '吞灭之情', 'Ravenous Passion', 12, 'catalog_unique', { baseTypeCn: '热战之盔', baseTypeEn: 'Zealot Helmet' }),
          drop('unique:the-utmost', '临峰', 'The Utmost', 2, 'catalog_unique', {
            baseTypeCn: '帝金护身符',
            baseTypeEn: 'Gold Amulet',
            highValue: true,
            rateApprox: '~',
            priceNote: '4 奇珍拼合天生已腐化，核价限定已腐化',
            tradeFilter: { corrupted: true }
          })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 't17-abomination',
    bossNameCn: '憎恨之地（T17）',
    bossNameEn: 'Abomination (T17)',
    category: 't17',
    variants: Object.freeze([
      variant({
        id: 't17-abomination:normal',
        bossKey: 't17-abomination',
        bossNameCn: '憎恨之地（T17）',
        bossNameEn: 'Abomination (T17)',
        difficulty: 'normal',
        category: 't17',
        defaultDurationSec: 165,
        note: '仅统计首领保底碎片与首领专属暗金，不含小怪清图收益',
        tickets: [
          ticket('map:abomination', '憎恨之地', 'Abomination Map', 1, 'catalog_exact', {
            baseTypeCn: '梦魇地图',
            baseTypeEn: 'Nightmare Map',
            aliasesCn: ['憎恨之地地图', '憎恨之地（梦魇）', '梦魇地图'],
            aliasesEn: ['Abomination Nightmare Map', 'Nightmare Map'],
            priceNote: '3.30 统一使用底材「梦魇地图 / Nightmare Map」入图（无地图阶级属性）',
            tradeFilter: { kind: 'map_t17' }
          })
        ],
        drops: [
          drop('exact:awakening-fragment', '觉醒碎片', 'Awakening Fragment', 75, 'catalog_exact', { highValue: true }),
          drop('exact:reality-fragment', '现实碎片', 'Reality Fragment', 75, 'catalog_exact', { highValue: true }),
          drop('unique:wraithlord', '幽冥灵王', 'Wraithlord', 10, 'catalog_unique', { baseTypeCn: '灵骨之冠', baseTypeEn: 'Bone Circlet' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 't17-citadel',
    bossNameCn: '幽闭城塞（T17）',
    bossNameEn: 'Citadel (T17)',
    category: 't17',
    variants: Object.freeze([
      variant({
        id: 't17-citadel:normal',
        bossKey: 't17-citadel',
        bossNameCn: '幽闭城塞（T17）',
        bossNameEn: 'Citadel (T17)',
        difficulty: 'normal',
        category: 't17',
        defaultDurationSec: 150,
        note: '仅统计首领保底碎片与首领专属暗金，不含小怪清图收益',
        tickets: [
          ticket('map:citadel', '幽闭城塞', 'Citadel Map', 1, 'catalog_exact', {
            baseTypeCn: '梦魇地图',
            baseTypeEn: 'Nightmare Map',
            aliasesCn: ['幽闭城塞地图', '幽闭城塞（梦魇）', '梦魇地图'],
            aliasesEn: ['Citadel Nightmare Map', 'Nightmare Map'],
            priceNote: '3.30 统一使用底材「梦魇地图 / Nightmare Map」入图（无地图阶级属性）',
            tradeFilter: { kind: 'map_t17' }
          })
        ],
        drops: [
          drop('exact:cosmic-fragment', '寰宇碎片', 'Cosmic Fragment', 75, 'catalog_exact', { highValue: true }),
          drop('exact:synthesising-fragment', '追忆碎片', 'Synthesising Fragment', 75, 'catalog_exact', { highValue: true }),
          drop('unique:grace-of-the-goddess', '女神的恩典', 'Grace of the Goddess', 10, 'catalog_unique', { baseTypeCn: '箴言法杖', baseTypeEn: 'Prophecy Wand' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 't17-sanctuary',
    bossNameCn: '没落圣所（T17）',
    bossNameEn: 'Sanctuary (T17)',
    category: 't17',
    variants: Object.freeze([
      variant({
        id: 't17-sanctuary:normal',
        bossKey: 't17-sanctuary',
        bossNameCn: '没落圣所（T17）',
        bossNameEn: 'Sanctuary (T17)',
        difficulty: 'normal',
        category: 't17',
        defaultDurationSec: 150,
        note: '仅统计首领保底碎片与首领专属暗金，不含小怪清图收益',
        tickets: [
          ticket('map:sanctuary', '没落圣所', 'Sanctuary Map', 1, 'catalog_exact', {
            baseTypeCn: '梦魇地图',
            baseTypeEn: 'Nightmare Map',
            aliasesCn: ['没落圣所地图', '没落圣所（梦魇）', '梦魇地图'],
            aliasesEn: ['Sanctuary Nightmare Map', 'Nightmare Map'],
            priceNote: '3.30 统一使用底材「梦魇地图 / Nightmare Map」入图（无地图阶级属性）',
            tradeFilter: { kind: 'map_t17' }
          })
        ],
        drops: [
          drop('exact:lonely-fragment', '孤寂碎片', 'Lonely Fragment', 50, 'catalog_exact', { highValue: true }),
          drop('exact:traumatic-fragment', '创痛碎片', 'Traumatic Fragment', 50, 'catalog_exact', { highValue: true }),
          drop('exact:reverent-fragment', '虔敬碎片', 'Reverent Fragment', 50, 'catalog_exact', { highValue: true }),
          drop('unique:yoke-of-suffering', '苦难羁绊', 'Yoke of Suffering', 10, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet', highValue: true })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 't17-fortress',
    bossNameCn: '上古堡垒（T17）',
    bossNameEn: 'Fortress (T17)',
    category: 't17',
    variants: Object.freeze([
      variant({
        id: 't17-fortress:normal',
        bossKey: 't17-fortress',
        bossNameCn: '上古堡垒（T17）',
        bossNameEn: 'Fortress (T17)',
        difficulty: 'normal',
        category: 't17',
        defaultDurationSec: 150,
        note: '仅统计首领保底碎片与首领专属暗金，不含小怪清图收益',
        tickets: [
          ticket('map:fortress', '上古堡垒', 'Fortress Map', 1, 'catalog_exact', {
            baseTypeCn: '梦魇地图',
            baseTypeEn: 'Nightmare Map',
            aliasesCn: ['上古堡垒地图', '上古堡垒（梦魇）', '梦魇地图'],
            aliasesEn: ['Fortress Nightmare Map', 'Nightmare Map'],
            priceNote: '3.30 统一使用底材「梦魇地图 / Nightmare Map」入图（无地图阶级属性）',
            tradeFilter: { kind: 'map_t17' }
          })
        ],
        drops: [
          drop('exact:decaying-fragment', '枯败碎片', 'Decaying Fragment', 150, 'catalog_exact', { highValue: true, rateApprox: '~', priceNote: '首领平均掉落约 1.5 片枯败碎片' }),
          drop('unique:yoke-of-suffering', '苦难羁绊', 'Yoke of Suffering', 8, 'catalog_unique', { baseTypeCn: '黑曜护身符', baseTypeEn: 'Onyx Amulet', highValue: true }),
          drop('unique:grace-of-the-goddess', '女神的恩典', 'Grace of the Goddess', 8, 'catalog_unique', { baseTypeCn: '箴言法杖', baseTypeEn: 'Prophecy Wand' })
        ]
      })
    ])
  }),

  // ==================== 3. 3.26~3.30 记忆与赛季高频 Boss ====================
  Object.freeze({
    bossKey: 'incarnation-dread',
    bossNameCn: '惊怖化形',
    bossNameEn: 'Incarnation of Dread',
    category: 'memory_seasonal',
    variants: Object.freeze([
      variant({
        id: 'incarnation-dread:normal',
        bossKey: 'incarnation-dread',
        bossNameCn: '惊怖化形',
        bossNameEn: 'Incarnation of Dread',
        difficulty: 'normal',
        category: 'memory_seasonal',
        defaultDurationSec: 90,
        tickets: [
          ticket('exact:echo-of-reverence', '敬仰之回响', 'Echo of Reverence', 1, 'catalog_exact')
        ],
        drops: [
          drop('unique:whispers-of-infinity', '无尽呢喃', 'Whispers of Infinity', 12, 'catalog_unique', { baseTypeCn: '海晶护符', baseTypeEn: 'Seaglass Amulet', highValue: true }),
          drop('unique:wine-of-the-prophet', '先知之茗', 'Wine of the Prophet', 2, 'catalog_unique', { baseTypeCn: '黄金药剂', baseTypeEn: 'Gold Flask', highValue: true, rateApprox: '~' }),
          drop('unid:bound-by-destiny', '命运的拘束', 'Bound By Destiny', 15, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '势力词缀方差极大，必须按未鉴定盲盒核价'
          }),
          drop('unique:seven-teachings', '七大教义', 'Seven Teachings', 18, 'catalog_unique', { baseTypeCn: '蜡封束衣', baseTypeEn: 'Waxed Garb' })
        ]
      }),
      variant({
        id: 'incarnation-dread:uber',
        bossKey: 'incarnation-dread',
        bossNameCn: '惊怖化形',
        bossNameEn: 'Incarnation of Dread',
        difficulty: 'uber',
        category: 'memory_seasonal',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:reverent-fragment', '虔敬碎片', 'Reverent Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unique:wine-of-the-prophet', '先知之茗', 'Wine of the Prophet', 5, 'catalog_unique', { baseTypeCn: '黄金药剂', baseTypeEn: 'Gold Flask', highValue: true, rateApprox: '~' }),
          drop('unique:whispers-of-infinity', '无尽呢喃', 'Whispers of Infinity', 16, 'catalog_unique', { baseTypeCn: '海晶护符', baseTypeEn: 'Seaglass Amulet', highValue: true }),
          drop('unid:bound-by-destiny', '命运的拘束', 'Bound By Destiny', 22, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '必须按未鉴定盲盒核价'
          }),
          drop('unique:seven-teachings', '七大教义', 'Seven Teachings', 20, 'catalog_unique', { baseTypeCn: '蜡封束衣', baseTypeEn: 'Waxed Garb' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'incarnation-neglect',
    bossNameCn: '漠视化形',
    bossNameEn: 'Incarnation of Neglect',
    category: 'memory_seasonal',
    variants: Object.freeze([
      variant({
        id: 'incarnation-neglect:normal',
        bossKey: 'incarnation-neglect',
        bossNameCn: '漠视化形',
        bossNameEn: 'Incarnation of Neglect',
        difficulty: 'normal',
        category: 'memory_seasonal',
        defaultDurationSec: 90,
        tickets: [
          ticket('exact:echo-of-loneliness', '孤寂之回响', 'Echo of Loneliness', 1, 'catalog_exact')
        ],
        drops: [
          drop('unique:coiling-whisper', '盘绕低语', 'Coiling Whisper', 16, 'catalog_unique', { baseTypeCn: '紫晶戒指', baseTypeEn: 'Amethyst Ring', highValue: true }),
          drop('unique:starcaller', '唤星', 'Starcaller', 4, 'catalog_unique', { baseTypeCn: '深渊巨斧', baseTypeEn: 'Abyssal Axe', highValue: true, rateApprox: '~' }),
          drop('unid:bound-by-destiny', '命运的拘束', 'Bound By Destiny', 15, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '必须按未鉴定盲盒核价'
          }),
          drop('unique:the-grey-wind', '灰风', 'The Grey Wind', 18, 'catalog_unique', { baseTypeCn: '幽魂之斧', baseTypeEn: 'Spectral Axe' })
        ]
      }),
      variant({
        id: 'incarnation-neglect:uber',
        bossKey: 'incarnation-neglect',
        bossNameCn: '漠视化形',
        bossNameEn: 'Incarnation of Neglect',
        difficulty: 'uber',
        category: 'memory_seasonal',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:lonely-fragment', '孤寂碎片', 'Lonely Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unique:coiling-whisper', '盘绕低语', 'Coiling Whisper', 22, 'catalog_unique', { baseTypeCn: '紫晶戒指', baseTypeEn: 'Amethyst Ring', highValue: true }),
          drop('unique:starcaller', '唤星', 'Starcaller', 8, 'catalog_unique', { baseTypeCn: '深渊巨斧', baseTypeEn: 'Abyssal Axe', highValue: true, rateApprox: '~' }),
          drop('unid:bound-by-destiny', '命运的拘束', 'Bound By Destiny', 22, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '必须按未鉴定盲盒核价'
          }),
          drop('unique:the-grey-wind', '灰风', 'The Grey Wind', 20, 'catalog_unique', { baseTypeCn: '幽魂之斧', baseTypeEn: 'Spectral Axe' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'incarnation-fear',
    bossNameCn: '畏惧化形',
    bossNameEn: 'Incarnation of Fear',
    category: 'memory_seasonal',
    variants: Object.freeze([
      variant({
        id: 'incarnation-fear:normal',
        bossKey: 'incarnation-fear',
        bossNameCn: '畏惧化形',
        bossNameEn: 'Incarnation of Fear',
        difficulty: 'normal',
        category: 'memory_seasonal',
        defaultDurationSec: 90,
        tickets: [
          ticket('exact:echo-of-trauma', '创伤之回响', 'Echo of Trauma', 1, 'catalog_exact')
        ],
        drops: [
          drop('unique:enmitys-embrace', '敌意的怀抱', "Enmity's Embrace", 14, 'catalog_unique', { baseTypeCn: '朱砂之戒', baseTypeEn: 'Vermillion Ring', highValue: true }),
          drop('unid:bound-by-destiny', '命运的拘束', 'Bound By Destiny', 15, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '必须按未鉴定盲盒核价'
          }),
          drop('unique:whispers-of-infinity', '无尽呢喃', 'Whispers of Infinity', 8, 'catalog_unique', { baseTypeCn: '海晶护符', baseTypeEn: 'Seaglass Amulet', highValue: true }),
          drop('unique:the-grey-wind', '灰风', 'The Grey Wind', 18, 'catalog_unique', { baseTypeCn: '幽魂之斧', baseTypeEn: 'Spectral Axe' })
        ]
      }),
      variant({
        id: 'incarnation-fear:uber',
        bossKey: 'incarnation-fear',
        bossNameCn: '畏惧化形',
        bossNameEn: 'Incarnation of Fear',
        difficulty: 'uber',
        category: 'memory_seasonal',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:traumatic-fragment', '创痛碎片', 'Traumatic Fragment', 4, 'catalog_exact')
        ],
        drops: [
          drop('unique:enmitys-embrace', '敌意的怀抱', "Enmity's Embrace", 20, 'catalog_unique', { baseTypeCn: '朱砂之戒', baseTypeEn: 'Vermillion Ring', highValue: true }),
          drop('unid:bound-by-destiny', '命运的拘束', 'Bound By Destiny', 22, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '必须按未鉴定盲盒核价'
          }),
          drop('unique:whispers-of-infinity', '无尽呢喃', 'Whispers of Infinity', 12, 'catalog_unique', { baseTypeCn: '海晶护符', baseTypeEn: 'Seaglass Amulet', highValue: true }),
          drop('unique:starcaller', '唤星', 'Starcaller', 5, 'catalog_unique', { baseTypeCn: '深渊巨斧', baseTypeEn: 'Abyssal Axe', highValue: true, rateApprox: '~' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'zorath',
    bossNameCn: '佐拉斯，恶孽合体',
    bossNameEn: 'Zorath, Vile Assembled',
    category: 'memory_seasonal',
    variants: Object.freeze([
      variant({
        id: 'zorath:normal',
        bossKey: 'zorath',
        bossNameCn: '佐拉斯，恶孽合体',
        bossNameEn: 'Zorath, Vile Assembled',
        difficulty: 'normal',
        category: 'memory_seasonal',
        defaultDurationSec: 120,
        note: '3.30 地心系终局 Boss；若新赛季价格库暂未收录，请使用「核查本服实价」或手动填价',
        tickets: [
          ticket('exact:eye-of-zorath-inevitable', '必然之佐拉斯之眼', "Zorath's Eye of the Inevitable", 1, 'catalog_exact'),
          ticket('exact:eye-of-zorath-ominous', '恶意之佐拉斯之眼', "Zorath's Eye of Malevolence", 1, 'catalog_exact'),
          ticket('exact:eye-of-zorath-grasping', '威权之佐拉斯之眼', "Zorath's Eye of Authority", 1, 'catalog_exact'),
          ticket('exact:eye-of-zorath-endless', '无尽之佐拉斯之眼', "Zorath's Eye of the Endless", 1, 'catalog_exact')
        ],
        drops: [
          drop('exact:orb-of-dominance', '统御宝珠', 'Orb of Dominance', 10, 'catalog_exact', { highValue: true, rateApprox: '~' }),
          drop('unid:reclaimed-malevolence', '再造恶意', 'Reclaimed Malevolence', 15, 'trade_unidentified', {
            baseTypeCn: '聚合之凝珠宝',
            baseTypeEn: 'Assembled Eye Jewel',
            highValue: true,
            rateApprox: '~',
            priceNote: '3.30 佐拉斯专属聚合之凝珠宝，数值与深渊天赋种子方差极大，必须按未鉴定盲盒核价'
          })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'it-that-was-esh-tul',
    bossNameCn: '曾为艾许 / 托沃之物',
    bossNameEn: 'It That Was Esh / Tul',
    category: 'memory_seasonal',
    variants: Object.freeze([
      variant({
        id: 'it-that-was-esh-tul:normal',
        bossKey: 'it-that-was-esh-tul',
        bossNameCn: '曾为艾许 / 托沃之物',
        bossNameEn: 'It That Was Esh / Tul',
        difficulty: 'normal',
        category: 'memory_seasonal',
        defaultDurationSec: 90,
        tickets: [
          ticket('exact:hivebrain-gland', '虫脑腺体', 'Hivebrain Gland', 1, 'catalog_exact')
        ],
        drops: [
          drop('unique:eshs-mirror', '艾许之镜', "Esh's Mirror", 18, 'catalog_unique', { baseTypeCn: '瓦尔魔盾', baseTypeEn: 'Vaal Spirit Shield' }),
          drop('unique:eshs-visage', '艾许之面', "Esh's Visage", 18, 'catalog_unique', { baseTypeCn: '瓦尔魔盾', baseTypeEn: 'Vaal Spirit Shield' }),
          drop('unique:the-will-of-tul', '托沃的意志', 'The Will of Tul', 16, 'catalog_unique', { baseTypeCn: '冰凝戒指', baseTypeEn: 'Cryonic Ring', highValue: true }),
          drop('unique:tulfall', '托沃卧', 'Tulfall', 15, 'catalog_unique', { baseTypeCn: '灵石法杖', baseTypeEn: 'Opal Wand' })
        ]
      })
    ])
  }),

  // ==================== 4. 机制与经典终局 Boss ====================
  Object.freeze({
    bossKey: 'oshabi',
    bossNameCn: '欧莱娜（奥沙比）',
    bossNameEn: 'Oshabi, Avatar of the Grove',
    category: 'mechanic',
    variants: Object.freeze([
      variant({
        id: 'oshabi:normal',
        bossKey: 'oshabi',
        bossNameCn: '欧莱娜（奥沙比）',
        bossNameEn: 'Oshabi, Avatar of the Grove',
        difficulty: 'normal',
        category: 'mechanic',
        defaultDurationSec: 75,
        tickets: [
          ticket('exact:sacred-blossom', '神圣之花', 'Sacred Blossom', 1, 'catalog_exact')
        ],
        drops: [
          drop('exact:sacred-crystallised-lifeforce', '神圣白晶命能', 'Sacred Crystallised Lifeforce', 100, 'catalog_exact', { highValue: true, priceNote: '击败欧莱娜 100% 保底掉落' }),
          drop('unid:forbidden-shako', '禁断的军帽', 'Forbidden Shako', 12, 'trade_unidentified', {
            baseTypeCn: '强化巨盔',
            baseTypeEn: 'Great Crown',
            highValue: true,
            priceNote: '随机高等级辅助宝石词缀方差极大，须按未鉴定盲盒核价'
          })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'king-in-the-mists',
    bossNameCn: '迷雾之王',
    bossNameEn: 'The King in the Mists',
    category: 'mechanic',
    variants: Object.freeze([
      variant({
        id: 'king-in-the-mists:normal',
        bossKey: 'king-in-the-mists',
        bossNameCn: '迷雾之王',
        bossNameEn: 'The King in the Mists',
        difficulty: 'normal',
        category: 'mechanic',
        defaultDurationSec: 90,
        tickets: [
          ticket('exact:an-audience-with-the-king', '谒王之约', 'An Audience With The King', 1, 'catalog_exact')
        ],
        drops: [
          drop('unid:the-light-of-meaning', '意义的光辉', 'The Light of Meaning', 25, 'trade_unidentified', {
            baseTypeCn: '三相珠宝',
            baseTypeEn: 'Prismatic Jewel',
            highValue: true,
            priceNote: '不同属性（混沌抗/ES/物理伤害等）价差悬殊，须按未鉴定盲盒核价'
          }),
          drop('unique:pragmatism', '独断专行', 'Pragmatism', 20, 'catalog_unique', { baseTypeCn: '决斗之铠', baseTypeEn: 'Colosseum Plate' }),
          drop('unique:the-untouched-soul', '不动之魂', 'The Untouched Soul', 15, 'catalog_unique', { baseTypeCn: '帝金护身符', baseTypeEn: 'Gold Amulet' }),
          drop('unique:the-burden-of-shadows', '暗影的重负', 'The Burden of Shadows', 20, 'catalog_unique', { baseTypeCn: '史典长杖', baseTypeEn: 'Primordial Staff' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'atziri',
    bossNameCn: '瓦尔女王阿兹里',
    bossNameEn: 'Atziri, Queen of the Vaal',
    category: 'mechanic',
    variants: Object.freeze([
      variant({
        id: 'atziri:normal',
        bossKey: 'atziri',
        bossNameCn: '瓦尔女王阿兹里',
        bossNameEn: 'Atziri, Queen of the Vaal',
        difficulty: 'normal',
        category: 'mechanic',
        defaultDurationSec: 90,
        tickets: [
          ticket('exact:sacrifice-at-dusk', '黄昏的奉献', 'Sacrifice at Dusk', 1, 'catalog_exact'),
          ticket('exact:sacrifice-at-midnight', '午夜的奉献', 'Sacrifice at Midnight', 1, 'catalog_exact'),
          ticket('exact:sacrifice-at-dawn', '黎明的奉献', 'Sacrifice at Dawn', 1, 'catalog_exact'),
          ticket('exact:sacrifice-at-noon', '正午的奉献', 'Sacrifice at Noon', 1, 'catalog_exact')
        ],
        drops: [
          drop('exact:mortal-grief', '凡人的哀伤', 'Mortal Grief', 25, 'catalog_exact'),
          drop('exact:mortal-rage', '凡人的愤怒', 'Mortal Rage', 25, 'catalog_exact'),
          drop('exact:mortal-hope', '凡人的希望', 'Mortal Hope', 25, 'catalog_exact'),
          drop('exact:mortal-ignorance', '凡人的无知', 'Mortal Ignorance', 25, 'catalog_exact'),
          drop('unique:atziris-promise', '阿兹里的诺言', "Atziri's Promise", 45, 'catalog_unique', { baseTypeCn: '紫晶药剂', baseTypeEn: 'Amethyst Flask' }),
          drop('unique:atziris-step', '阿兹里的金履', "Atziri's Step", 30, 'catalog_unique', { baseTypeCn: '迷踪短靴', baseTypeEn: 'Slink Boots' }),
          drop('unique:doryanis-invitation', '多里亚尼之约', "Doryani's Invitation", 20, 'catalog_unique', { baseTypeCn: '重革腰带', baseTypeEn: 'Heavy Belt' })
        ]
      }),
      variant({
        id: 'atziri:uber',
        bossKey: 'atziri',
        bossNameCn: '瓦尔女王阿兹里',
        bossNameEn: 'Uber Atziri (Lv84)',
        variantLabelCn: '终极',
        variantLabelEn: 'Uber Atziri',
        difficulty: 'uber',
        category: 'mechanic',
        defaultDurationSec: 120,
        note: '已合并 4 枚凡人碎片门票与 84 级终极阿兹里完整掉落表',
        tickets: [
          ticket('exact:mortal-grief', '凡人的哀伤', 'Mortal Grief', 1, 'catalog_exact'),
          ticket('exact:mortal-rage', '凡人的愤怒', 'Mortal Rage', 1, 'catalog_exact'),
          ticket('exact:mortal-hope', '凡人的希望', 'Mortal Hope', 1, 'catalog_exact'),
          ticket('exact:mortal-ignorance', '凡人的无知', 'Mortal Ignorance', 1, 'catalog_exact')
        ],
        drops: [
          drop('unique:atziris-acuity', '阿兹里的捷思', "Atziri's Acuity", 8, 'catalog_unique', { baseTypeCn: '瓦尔护手', baseTypeEn: 'Vaal Gauntlets', highValue: true }),
          drop('gem1:greater-spell-echo-support', '高阶施法回响（辅）', 'Greater Spell Echo Support', 2, 'catalog_gem_lv1', { highValue: true, rateApprox: '~', priceNote: '3.30 终极阿兹里专属卓越辅助，仅按 1 级未腐化计价（掉率暂按 ~2% 估算，可手动微调）' }),
          drop('unique:atziris-disfavour', '阿兹里的刑刃', "Atziri's Disfavour", 15, 'catalog_unique', { baseTypeCn: '瓦尔巨斧', baseTypeEn: 'Vaal Axe', highValue: true }),
          drop('unique:atziris-splendour', '阿兹里的威权', "Atziri's Splendour", 25, 'catalog_unique', { baseTypeCn: '祭礼束衣', baseTypeEn: 'Sacrificial Garb' }),
          drop('unique:atziris-rule', '阿兹里的统治', "Atziri's Rule", 18, 'catalog_unique', { baseTypeCn: '审判长杖', baseTypeEn: 'Judgement Staff' }),
          drop('unique:the-vertex', '谜容', 'The Vertex', 30, 'catalog_unique', { baseTypeCn: '瓦尔之面', baseTypeEn: 'Vaal Mask' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'chayula',
    bossNameCn: '逐梦者夏乌拉',
    bossNameEn: 'Chayula, Who Dreamt',
    category: 'mechanic',
    variants: Object.freeze([
      variant({
        id: 'chayula:normal',
        bossKey: 'chayula',
        bossNameCn: '逐梦者夏乌拉',
        bossNameEn: 'Chayula, Who Dreamt',
        difficulty: 'normal',
        category: 'mechanic',
        defaultDurationSec: 120,
        tickets: [
          ticket('exact:chayulas-breachstone', '夏乌拉裂隙石', "Chayula's Breachstone", 1, 'catalog_exact')
        ],
        drops: [
          drop('exact:blessing-of-chayula', '夏乌拉的祝福', 'Blessing of Chayula', 50, 'catalog_exact', { highValue: true }),
          drop('unique:skin-of-the-loyal', '忠诚之肤', 'Skin of the Loyal', 25, 'catalog_unique', { baseTypeCn: '简易之袍', baseTypeEn: 'Simple Robe' }),
          drop('unique:severed-in-sleep', '离异梦寐', 'Severed in Sleep', 20, 'catalog_unique', { baseTypeCn: '军用长刃', baseTypeEn: 'Cutlass' }),
          drop('unique:the-green-dream', '青影梦境', 'The Green Dream', 5, 'catalog_unique', { baseTypeCn: '翠绿珠宝', baseTypeEn: 'Viridian Jewel' }),
          drop('unique:the-blue-dream', '碧影梦境', 'The Blue Dream', 5, 'catalog_unique', { baseTypeCn: '钴蓝珠宝', baseTypeEn: 'Cobalt Jewel' }),
          drop('unique:the-red-dream', '赤影梦境', 'The Red Dream', 5, 'catalog_unique', { baseTypeCn: '赤红珠宝', baseTypeEn: 'Crimson Jewel' })
        ]
      }),
      variant({
        id: 'chayula:uber',
        bossKey: 'chayula',
        bossNameCn: '逐梦者夏乌拉',
        bossNameEn: 'Flawless Chayula',
        variantLabelCn: '无瑕',
        variantLabelEn: 'Flawless',
        difficulty: 'uber',
        category: 'mechanic',
        defaultDurationSec: 150,
        tickets: [
          ticket('exact:chayulas-flawless-breachstone', '夏乌拉的无暇裂隙石', "Chayula's Flawless Breachstone", 1, 'catalog_exact', {
            aliasesCn: ['无瑕夏乌拉裂隙石', '夏乌拉的无瑕裂隙石']
          })
        ],
        drops: [
          drop('exact:blessing-of-chayula', '夏乌拉的祝福', 'Blessing of Chayula', 100, 'catalog_exact', { highValue: true }),
          drop('unid:skin-of-the-lords', '君主之肤', 'Skin of the Lords', 35, 'trade_unidentified', {
            baseTypeCn: '简易之袍',
            baseTypeEn: 'Simple Robe',
            highValue: true,
            priceNote: '天生已腐化未鉴定盲盒（核心天赋与孔色组合价差大），核价限定未鉴定+已腐化',
            tradeFilter: { corrupted: true }
          }),
          drop('unique:united-in-dream', '合流梦寐', 'United in Dream', 25, 'catalog_unique', { baseTypeCn: '军用长刃', baseTypeEn: 'Cutlass' }),
          drop('unique:the-green-nightmare', '青影梦魇', 'The Green Nightmare', 8, 'catalog_unique', { baseTypeCn: '翠绿珠宝', baseTypeEn: 'Viridian Jewel' }),
          drop('unique:the-blue-nightmare', '碧影梦魇', 'The Blue Nightmare', 8, 'catalog_unique', { baseTypeCn: '钴蓝珠宝', baseTypeEn: 'Cobalt Jewel' }),
          drop('unique:the-red-nightmare', '赤影梦魇', 'The Red Nightmare', 8, 'catalog_unique', { baseTypeCn: '赤红珠宝', baseTypeEn: 'Crimson Jewel' })
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'black-star',
    bossNameCn: '漆黑之星',
    bossNameEn: 'The Black Star',
    category: 'mechanic',
    variants: Object.freeze([
      variant({
        id: 'black-star:normal',
        bossKey: 'black-star',
        bossNameCn: '漆黑之星',
        bossNameEn: 'The Black Star',
        difficulty: 'normal',
        category: 'mechanic',
        defaultDurationSec: 45,
        tickets: [
          ticket('exact:polaric-invitation', '极星的邀请', 'Polaric Invitation', 1, 'catalog_exact', { aliasesCn: ['极地邀请', '极地的邀请'] })
        ],
        drops: [
          drop('unique:polaric-devastation', '毁灭激波', 'Polaric Devastation', 20, 'catalog_unique', { baseTypeCn: '蛋白石戒指', baseTypeEn: 'Opal Ring', aliasesCn: ['极地毁灭'], highValue: true }),
          drop('exact:grand-eldritch-ember', '上级古灵余烬', 'Grand Eldritch Ember', 60, 'catalog_exact'),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 12, 'catalog_exact')
        ]
      })
    ])
  }),

  Object.freeze({
    bossKey: 'infinite-hunger',
    bossNameCn: '无限饥饿',
    bossNameEn: 'The Infinite Hunger',
    category: 'mechanic',
    variants: Object.freeze([
      variant({
        id: 'infinite-hunger:normal',
        bossKey: 'infinite-hunger',
        bossNameCn: '无限饥饿',
        bossNameEn: 'The Infinite Hunger',
        difficulty: 'normal',
        category: 'mechanic',
        defaultDurationSec: 45,
        tickets: [
          ticket('exact:writhing-invitation', '蠕动的邀请', 'Writhing Invitation', 1, 'catalog_exact', { aliasesCn: ['扭曲邀请', '扭曲的邀请'] })
        ],
        drops: [
          drop('unique:ceaseless-feast', '无尽盛宴', 'Ceaseless Feast', 25, 'catalog_unique', { baseTypeCn: '扣钉手套', baseTypeEn: 'Spiked Gloves' }),
          drop('exact:grand-eldritch-ichor', '上级古灵溶液', 'Grand Eldritch Ichor', 60, 'catalog_exact'),
          drop('exact:orb-of-conflict', '冲突石', 'Orb of Conflict', 12, 'catalog_exact')
        ]
      })
    ])
  })
])

export function flattenBossVariants(catalog = BOSS_PROFIT_CATALOG) {
  const list = []
  for (const boss of Array.isArray(catalog) ? catalog : []) {
    if (!boss || !Array.isArray(boss.variants)) continue
    for (const v of boss.variants) {
      if (v) list.push(v)
    }
  }
  return list
}

export function findBossVariantById(variantId, catalog = BOSS_PROFIT_CATALOG) {
  const target = String(variantId || '').trim()
  if (!target) return null
  for (const v of flattenBossVariants(catalog)) {
    if (v.id === target) return v
  }
  return null
}

export function collectCatalogPricingItems(catalog = BOSS_PROFIT_CATALOG) {
  const byKey = new Map()
  for (const v of flattenBossVariants(catalog)) {
    for (const item of [...(v.tickets || []), ...(v.drops || [])]) {
      if (!item?.itemKey) continue
      if (!byKey.has(item.itemKey)) {
        byKey.set(item.itemKey, item)
      }
    }
  }
  return [...byKey.values()]
}
