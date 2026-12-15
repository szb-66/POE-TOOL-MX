import fs from 'node:fs/promises'
import path from 'node:path'

export const ALT_COMBO_CATEGORIES = Object.freeze([
  { id: 'caster_weapon', label: '法杖 / 短杖 / 匕首' },
  { id: 'amulet', label: '项链' },
  { id: 'armour_shield', label: '防御护甲 / 盾牌' },
  { id: 'bow_quiver', label: '弓 / 箭袋' },
  { id: 'ring_belt', label: '戒指 / 腰带' },
  { id: 'flask', label: '功能药剂' },
  { id: 'cluster', label: '星团珠宝' },
  { id: 'custom', label: '自定义关注' }
])

/**
 * 内置 23 条精选 PoE1 高价改造词缀组合（每条均绑定双服真实离线 dataset 标识）。
 */
export const BUILTIN_ALT_PRESETS = Object.freeze([
  // 1. 法杖 / 短杖 / 匕首
  Object.freeze({
    id: 'builtin:profane-wand-all-spell',
    builtin: true,
    category: 'caster_weapon',
    title: '亵渎法杖 · +1 全法术技能石',
    note: '法系毕业法杖核心合成器胚子，单条 +1 全法术即可直接出货或合 +2 法杖',
    baseId: 'base:07aecf09a1b95401',
    baseNameCn: '亵渎法杖',
    baseNameEn: 'Profane Wand',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'IncreaseSocketedGemLevel',
        affixType: 'prefix',
        cnEffectKey: '所有法术主动技能石等级 #',
        enEffectKey: '# to Level of all Spell Skill Gems',
        minTier: 1,
        labelCn: '+1 所有法术技能石',
        labelEn: '+1 All Spell Skill Gems'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:convoking-wand-all-minion',
    builtin: true,
    category: 'caster_weapon',
    title: '召集法杖 · +1 召唤生物技能石',
    note: '召唤流派毕业法杖主底材，改造出 +1 召唤或 +1 全法术均为热门胚子',
    baseId: 'base:4ac36f84850264cb',
    baseNameCn: '召集法杖',
    baseNameEn: 'Convoking Wand',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'IncreaseSpecificSocketedGemLevel',
        affixType: 'prefix',
        cnEffectKey: '所有召唤生物主动技能石等级 #',
        enEffectKey: '# to Level of all Minion Skill Gems',
        minTier: 1,
        labelCn: '+1 召唤生物技能石',
        labelEn: '+1 All Minion Skill Gems'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:void-sceptre-all-spell',
    builtin: true,
    category: 'caster_weapon',
    title: '虚影短杖 · +1 全法术技能石',
    note: '正火 / 元素法系短杖做装与合成器高频刚需胚子',
    baseId: 'base:85ecff0f66a903ed',
    baseNameCn: '虚影短杖',
    baseNameEn: 'Void Sceptre',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'IncreaseSocketedGemLevel',
        affixType: 'prefix',
        cnEffectKey: '所有法术主动技能石等级 #',
        enEffectKey: '# to Level of all Spell Skill Gems',
        minTier: 1,
        labelCn: '+1 所有法术技能石',
        labelEn: '+1 All Spell Skill Gems'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:imperial-skean-all-spell',
    builtin: true,
    category: 'caster_weapon',
    title: '帝国短匕 · +1 全法术技能石',
    note: 'COC / 法暴符文匕首高端做装胚子，权重稀缺单条即高溢价',
    baseId: 'base:a92fab99443e4ac7',
    baseNameCn: '帝国短匕',
    baseNameEn: 'Imperial Skean',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'IncreaseSocketedGemLevel',
        affixType: 'prefix',
        cnEffectKey: '所有法术主动技能石等级 #',
        enEffectKey: '# to Level of all Spell Skill Gems',
        minTier: 1,
        labelCn: '+1 所有法术技能石',
        labelEn: '+1 All Spell Skill Gems'
      })
    ])
  }),

  // 2. 项链
  Object.freeze({
    id: 'builtin:onyx-amulet-all-skill',
    builtin: true,
    category: 'amulet',
    title: '黑曜护身符 · +1 全技能石等级',
    note: '全流派 +2 项链必经起点，稳定高流动性的改造出货组合',
    baseId: 'base:040d0f7a11b01914',
    baseNameCn: '黑曜护身符',
    baseNameEn: 'Onyx Amulet',
    minItemLevel: 82,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'GlobalSkillGemLevel',
        affixType: 'prefix',
        cnEffectKey: '所有主动技能石等级 #',
        enEffectKey: '# to Level of all Skill Gems',
        minTier: 1,
        labelCn: '+1 所有主动技能石',
        labelEn: '+1 All Skill Gems'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:onyx-amulet-dot-multi',
    builtin: true,
    category: 'amulet',
    title: '黑曜护身符 · T1 持续伤害加成',
    note: '点燃 / 毒 / 混沌 DOT 流派合成器常用后缀胚子',
    baseId: 'base:040d0f7a11b01914',
    baseNameCn: '黑曜护身符',
    baseNameEn: 'Onyx Amulet',
    minItemLevel: 82,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'GlobalDamageOverTimeMultiplier',
        affixType: 'suffix',
        cnEffectKey: '+#% 持续伤害加成',
        enEffectKey: '+#% to Damage over Time Multiplier',
        minTier: 1,
        labelCn: 'T1 持续伤害加成 (24-26%)',
        labelEn: 'T1 DoT Multiplier (24-26%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:simplex-amulet-all-skill',
    builtin: true,
    category: 'amulet',
    title: '朴实项链 · +1 全技能石等级',
    note: '顶级终局项链底材洗 +1 全技能，常用于印记/锁前做毕业项链',
    baseId: 'base:049e074cb365ae49',
    baseNameCn: '朴实项链',
    baseNameEn: 'Simplex Amulet',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'GlobalSkillGemLevel',
        affixType: 'prefix',
        cnEffectKey: '所有主动技能石等级 #',
        enEffectKey: '# to Level of all Skill Gems',
        minTier: 1,
        labelCn: '+1 所有主动技能石',
        labelEn: '+1 All Skill Gems'
      })
    ])
  }),

  // 3. 顶级 85/86 防御护甲 & 盾牌
  Object.freeze({
    id: 'builtin:twilight-regalia-es-percent',
    builtin: true,
    category: 'armour_shield',
    title: '86 暮光法衣 · T1 百分比能量护盾',
    note: '千盾 ES 胸甲合成器核心前缀胚子（需物等 86+）',
    baseId: 'base:628f5c4217a8591d',
    baseNameCn: '暮光法衣',
    baseNameEn: 'Twilight Regalia',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'DefencesPercent',
        affixType: 'prefix',
        cnEffectKey: '该装备的能量护盾提高 #%',
        enEffectKey: '#% increased Energy Shield',
        minTier: 1,
        labelCn: 'T1 能量护盾提高 (101-110%)',
        labelEn: 'T1 % Energy Shield (101-110%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:twilight-regalia-flat-es',
    builtin: true,
    category: 'armour_shield',
    title: '86 暮光法衣 · T1 固定最大能量护盾',
    note: '与 T1 百分比护盾配对进合成器的高需求 ES 胸甲前缀',
    baseId: 'base:628f5c4217a8591d',
    baseNameCn: '暮光法衣',
    baseNameEn: 'Twilight Regalia',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'BaseLocalDefences',
        affixType: 'prefix',
        cnEffectKey: '+# 最大能量护盾',
        enEffectKey: '+# to maximum Energy Shield',
        minTier: 1,
        labelCn: 'T1 最大能量护盾 (+91-100)',
        labelEn: 'T1 Flat Energy Shield (+91-100)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:necrotic-armour-suppress',
    builtin: true,
    category: 'armour_shield',
    title: '86 幽魂之甲 · T1 法术伤害压制率',
    note: '顶级闪避/护盾胸甲底材，86+ 物等 T1 20-22% 法压合成器胚子',
    baseId: 'base:b1b032112aec7114',
    baseNameCn: '幽魂之甲',
    baseNameEn: 'Necrotic Armour',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'ChanceToSuppressSpells',
        affixType: 'suffix',
        cnEffectKey: '法术伤害压制率 +#%',
        enEffectKey: '+#% chance to Suppress Spell Damage',
        minTier: 1,
        labelCn: 'T1 法术压制 (+20-22%)',
        labelEn: 'T1 Spell Suppression (+20-22%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:royal-plate-pdr',
    builtin: true,
    category: 'armour_shield',
    title: '86 皇家战铠 · T1 额外物理伤害减免',
    note: '纯护甲毕业底材核心后缀，T1 8% 物理减伤合成器刚需',
    baseId: 'base:ff87c955d9e024aa',
    baseNameCn: '皇家战铠',
    baseNameEn: 'Royal Plate',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'ReducedPhysicalDamageTaken',
        affixType: 'suffix',
        cnEffectKey: '#% 额外物理伤害减免',
        enEffectKey: '#% additional Physical Damage Reduction',
        minTier: 1,
        labelCn: 'T1 额外物理减免 (8%)',
        labelEn: 'T1 Additional PDR (8%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:lich-circlet-es-percent',
    builtin: true,
    category: 'armour_shield',
    title: '84 巫妖之冠 · T1 百分比能量护盾',
    note: '高护盾 CI / 智堆头盔主流合成器基底',
    baseId: 'base:b6b5911d4c2dea2b',
    baseNameCn: '巫妖之冠',
    baseNameEn: "Lich's Circlet",
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'DefencesPercent',
        affixType: 'prefix',
        cnEffectKey: '该装备的能量护盾提高 #%',
        enEffectKey: '#% increased Energy Shield',
        minTier: 1,
        labelCn: 'T1 能量护盾提高 (92-100%)',
        labelEn: 'T1 % Energy Shield (92-100%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:titanium-shield-es-percent',
    builtin: true,
    category: 'armour_shield',
    title: '86 巨人魔盾 · T1 百分比能量护盾',
    note: '450+ 护盾毕业魔盾合成器主底材，需物等 86+',
    baseId: 'base:80a15ed086ea5c9a',
    baseNameCn: '巨人魔盾',
    baseNameEn: 'Titanium Spirit Shield',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'DefencesPercent',
        affixType: 'prefix',
        cnEffectKey: '该装备的能量护盾提高 #%',
        enEffectKey: '#% increased Energy Shield',
        minTier: 1,
        labelCn: 'T1 能量护盾提高 (101-110%)',
        labelEn: 'T1 % Energy Shield (101-110%)'
      })
    ])
  }),

  // 4. 高物等弓 / 箭袋
  Object.freeze({
    id: 'builtin:spine-bow-add-2-arrows',
    builtin: true,
    category: 'bow_quiver',
    title: '86 脊弓 · +2 额外箭矢',
    note: '弓系最稀缺后缀之一（权重 100），86+ 脊弓出 +2 箭矢即高价值胚子',
    baseId: 'base:9f48f46cdd9a55ba',
    baseNameCn: '脊弓',
    baseNameEn: 'Spine Bow',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'AdditionalArrows',
        affixType: 'suffix',
        cnEffectKey: '弓类攻击发射 # 支额外箭矢',
        enEffectKey: 'Bow Attacks fire # additional Arrows',
        minTier: 1,
        labelCn: 'T1 +2 额外箭矢',
        labelEn: 'T1 +2 Additional Arrows'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:spine-bow-t1-lightning',
    builtin: true,
    category: 'bow_quiver',
    title: '82+ 脊弓 · T1 闪电点伤',
    note: '三元素弓合成器核心前缀之一，改造期望成本可控',
    baseId: 'base:9f48f46cdd9a55ba',
    baseNameCn: '脊弓',
    baseNameEn: 'Spine Bow',
    minItemLevel: 82,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'LightningDamage',
        affixType: 'prefix',
        cnEffectKey: '该装备附加 # - # 基础闪电伤害',
        enEffectKey: 'Adds # to # Lightning Damage',
        minTier: 1,
        labelCn: 'T1 闪电点伤',
        labelEn: 'T1 Added Lightning Damage'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:broadhead-quiver-add-arrow',
    builtin: true,
    category: 'bow_quiver',
    title: '86 宽矢箭袋 · +1 额外箭矢',
    note: '暴击/元素弓箭袋必备后缀胚子，86+ 底材后续可锁后洗 T1 弓伤',
    baseId: 'base:66441808373aa782',
    baseNameCn: '宽矢箭袋',
    baseNameEn: 'Broadhead Arrow Quiver',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'AdditionalArrows',
        affixType: 'suffix',
        cnEffectKey: '弓类攻击发射 # 支额外箭矢',
        enEffectKey: 'Bow Attacks fire # additional Arrows',
        minTier: 1,
        labelCn: '+1 额外箭矢',
        labelEn: '+1 Additional Arrow'
      })
    ])
  }),

  // 5. 高物等戒指 / 腰带
  Object.freeze({
    id: 'builtin:amethyst-ring-t1-chaos-res',
    builtin: true,
    category: 'ring_belt',
    title: '84 紫晶戒指 · T1 混沌抗性',
    note: '双高混沌抗戒指合成器胚子，赛季中后期消耗极大',
    baseId: 'base:118e33e527bdb22e',
    baseNameCn: '紫晶戒指',
    baseNameEn: 'Amethyst Ring',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'ChaosResistance',
        affixType: 'suffix',
        cnEffectKey: '+#% 混沌抗性',
        enEffectKey: '+#% to Chaos Resistance',
        minTier: 1,
        labelCn: 'T1 混沌抗性 (+31-35%)',
        labelEn: 'T1 Chaos Resistance (+31-35%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:helical-ring-t1-chaos-res',
    builtin: true,
    category: 'ring_belt',
    title: '84 螺纹戒指 · T1 混沌抗性',
    note: '劫盗高端戒指底材洗核心抗性/属性，适合镜像级做装起步',
    baseId: 'base:27e2c00ece1676f3',
    baseNameCn: '螺纹戒指',
    baseNameEn: 'Helical Ring',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'ChaosResistance',
        affixType: 'suffix',
        cnEffectKey: '+#% 混沌抗性',
        enEffectKey: '+#% to Chaos Resistance',
        minTier: 1,
        labelCn: 'T1 混沌抗性 (+31-35%)',
        labelEn: 'T1 Chaos Resistance (+31-35%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:stygian-vise-t1-wed',
    builtin: true,
    category: 'ring_belt',
    title: '86 深渊腰带 · T1 攻击元素伤害',
    note: '攻击流派深渊腰带 86+ 专属高价值前缀胚子',
    baseId: 'base:8f1cc6553f943c4f',
    baseNameCn: '深渊腰带',
    baseNameEn: 'Stygian Vise',
    minItemLevel: 86,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'IncreasedWeaponElementalDamagePercent',
        affixType: 'prefix',
        cnEffectKey: '攻击技能的元素伤害提高 #%',
        enEffectKey: '#% increased Elemental Damage with Attack Skills',
        minTier: 1,
        labelCn: 'T1 攻击元素伤害 (43-50%)',
        labelEn: 'T1 Elemental Damage with Attacks (43-50%)'
      })
    ])
  }),

  // 6. 84/85 功能药剂（经典双词缀魔血洗药组合）
  Object.freeze({
    id: 'builtin:quicksilver-flask-effect-ms',
    builtin: true,
    category: 'flask',
    title: '85 水银药剂 · 25% 效果 + T1 移速',
    note: '魔血（法师之血）毕业水银药标配双词缀，改造+增幅热门搬砖项',
    baseId: 'base:36d8f3fb40da074f',
    baseNameCn: '水银药剂',
    baseNameEn: 'Quicksilver Flask',
    minItemLevel: 85,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'FlaskRecoverySpeed',
        affixType: 'prefix',
        cnEffectKey: '生效时间缩短 #%\n效果提高 #%',
        enEffectKey: '#% reduced Duration\n#% increased effect',
        minTier: 1,
        labelCn: '25% 药剂效果提高',
        labelEn: '25% Increased Effect'
      }),
      Object.freeze({
        groupId: 'FlaskBuffWhileHealing',
        affixType: 'suffix',
        cnEffectKey: '生效期间，移动速度加快 #%',
        enEffectKey: '#% increased Movement Speed during Effect',
        minTier: 1,
        labelCn: 'T1 移动速度 (12-14%)',
        labelEn: 'T1 Movement Speed (12-14%)'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:amethyst-flask-effect-armour',
    builtin: true,
    category: 'flask',
    title: '84 紫晶药剂 · 25% 效果 + T1 护甲',
    note: '魔血高防混抗通用药剂双词缀，稳定高溢价易出货',
    baseId: 'base:6870f8f21a9dc213',
    baseNameCn: '紫晶药剂',
    baseNameEn: 'Amethyst Flask',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'FlaskRecoverySpeed',
        affixType: 'prefix',
        cnEffectKey: '生效时间缩短 #%\n效果提高 #%',
        enEffectKey: '#% reduced Duration\n#% increased effect',
        minTier: 1,
        labelCn: '25% 药剂效果提高',
        labelEn: '25% Increased Effect'
      }),
      Object.freeze({
        groupId: 'FlaskBuffWhileHealing',
        affixType: 'suffix',
        cnEffectKey: '生效期间，护甲提高 #%',
        enEffectKey: '#% increased Armour during Effect',
        minTier: 1,
        labelCn: 'T1 护甲提高 (56-60%)',
        labelEn: 'T1 Increased Armour (56-60%)'
      })
    ])
  }),

  // 7. 84+ 星团珠宝
  Object.freeze({
    id: 'builtin:large-cluster-35-effect',
    builtin: true,
    category: 'cluster',
    title: '84+ 大型星团 · 35% 小天赋效果提高',
    note: '12 天赋大型星团（召唤/弓/属性）洗 35% 效果核心前缀',
    baseId: 'base:23923e2b56bfc2e1',
    baseNameCn: '大型星团珠宝',
    baseNameEn: 'Large Cluster Jewel',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'AfflictionJewelSmallPassivesHaveIncreasedEffect',
        affixType: 'prefix',
        cnEffectKey: '增加的小天赋效果提高 #%',
        enEffectKey: 'Added Small Passive Skills have #% increased Effect',
        minTier: 1,
        labelCn: 'T1 小天赋效果提高 35%',
        labelEn: 'T1 35% Increased Effect'
      })
    ])
  }),
  Object.freeze({
    id: 'builtin:small-cluster-35-effect',
    builtin: true,
    category: 'cluster',
    title: '84+ 小型星团 · 35% 小天赋效果提高',
    note: '3 天赋魔力保留/能量护盾小型星团核心 35% 效果前缀',
    baseId: 'base:75e2973b1459dd93',
    baseNameCn: '小型星团珠宝',
    baseNameEn: 'Small Cluster Jewel',
    minItemLevel: 84,
    targets: Object.freeze([
      Object.freeze({
        groupId: 'AfflictionJewelSmallPassivesHaveIncreasedEffect',
        affixType: 'prefix',
        cnEffectKey: '增加的小天赋效果提高 #%',
        enEffectKey: 'Added Small Passive Skills have #% increased Effect',
        minTier: 1,
        labelCn: 'T1 小天赋效果提高 35%',
        labelEn: 'T1 35% Increased Effect'
      })
    ])
  })
])

function sanitizeTarget(raw) {
  if (!raw || typeof raw !== 'object') return null
  const groupId = String(raw.groupId || '').trim()
  const affixType = raw.affixType === 'suffix' ? 'suffix' : (raw.affixType === 'prefix' ? 'prefix' : '')
  const cnEffectKey = String(raw.cnEffectKey || '').trim()
  const enEffectKey = String(raw.enEffectKey || '').trim()
  const effectKey = String(raw.effectKey || '').trim()
  const minTier = Math.max(1, Math.trunc(Number(raw.minTier) || 1))
  if (!affixType || (!groupId && !cnEffectKey && !enEffectKey && !effectKey)) return null
  return {
    groupId,
    affixType,
    cnEffectKey: cnEffectKey || effectKey,
    enEffectKey: enEffectKey || effectKey,
    minTier,
    labelCn: String(raw.labelCn || cnEffectKey || effectKey || groupId).trim(),
    labelEn: String(raw.labelEn || enEffectKey || effectKey || groupId).trim()
  }
}

export function normalizeCustomAltPreset(raw, { idFallback = '' } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('无效的自定义组合数据')
  const baseId = String(raw.baseId || '').trim()
  const baseNameCn = String(raw.baseNameCn || '').trim()
  const baseNameEn = String(raw.baseNameEn || '').trim()
  if (!baseId && !baseNameCn && !baseNameEn) throw new Error('请选择有效的装备底材')
  const minItemLevel = Math.max(1, Math.min(100, Math.trunc(Number(raw.minItemLevel) || 84)))
  const targets = (Array.isArray(raw.targets) ? raw.targets : []).map(sanitizeTarget).filter(Boolean)
  if (targets.length < 1 || targets.length > 2) throw new Error('改造目标词缀需选择 1 至 2 条')
  const prefixCount = targets.filter((t) => t.affixType === 'prefix').length
  const suffixCount = targets.filter((t) => t.affixType === 'suffix').length
  if (prefixCount > 1 || suffixCount > 1) {
    throw new Error('魔法物品最多包含 1 条前缀与 1 条后缀，请勿选择两条同侧词缀')
  }
  const id = String(raw.id || idFallback || `custom:${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`).trim()
  const defaultTitle = `${baseNameCn || baseNameEn} · ${targets.map((t) => t.labelCn || t.labelEn).join(' + ')}`
  return {
    id,
    builtin: false,
    category: 'custom',
    title: String(raw.title || defaultTitle).trim().slice(0, 80),
    note: String(raw.note || '自定义关注组合').trim().slice(0, 160),
    baseId,
    baseNameCn: baseNameCn || baseNameEn,
    baseNameEn: baseNameEn || baseNameCn,
    minItemLevel,
    targets,
    createdAt: String(raw.createdAt || new Date().toISOString()),
    updatedAt: new Date().toISOString()
  }
}

export class CustomAltPresetRepository {
  constructor(filePath) {
    this.filePath = String(filePath || '')
    this.loaded = false
    this.items = []
  }

  async ensureLoaded() {
    if (this.loaded) return this.items
    this.loaded = true
    if (!this.filePath) return this.items
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'))
      const rawList = Array.isArray(parsed?.items) ? parsed.items : []
      this.items = rawList.map((entry) => {
        try { return normalizeCustomAltPreset(entry) } catch { return null }
      }).filter(Boolean)
    } catch {
      this.items = []
    }
    return this.items
  }

  async persist() {
    if (!this.filePath) return
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    await fs.writeFile(this.filePath, JSON.stringify({ version: 1, items: this.items }, null, 2), 'utf8')
  }

  async list() {
    await this.ensureLoaded()
    return structuredClone(this.items)
  }

  async save(input) {
    await this.ensureLoaded()
    const normalized = normalizeCustomAltPreset(input)
    const index = this.items.findIndex((item) => item.id === normalized.id)
    if (index >= 0) {
      this.items[index] = { ...normalized, createdAt: this.items[index].createdAt }
    } else {
      this.items.unshift(normalized)
    }
    await this.persist()
    return structuredClone(normalized)
  }

  async remove(id) {
    await this.ensureLoaded()
    const key = String(id || '').trim()
    const before = this.items.length
    this.items = this.items.filter((item) => item.id !== key)
    if (this.items.length === before) return false
    await this.persist()
    return true
  }
}
