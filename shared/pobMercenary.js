/**
 * PoE 3.30 Mercenary (佣兵) configuration, warrant parser, embedded PoB XML extractor,
 * and companion build generator for PoB Build Advisor.
 *
 * Pure ES module shared between Electron main/advisor service and Vue renderer.
 */

export const MERCENARY_ROLES = Object.freeze({
  carry: { id: 'carry', label: '主力输出（佣兵主 C）' },
  support: { id: 'support', label: '辅助增益（光环/装备）' }
})

export const MERCENARY_AURA_OPTIONS = Object.freeze([
  { id: 'Wrath', nameEn: 'Wrath', nameZh: '雷霆', summary: '攻击闪电点伤 + 更多法术闪电伤害' },
  { id: 'Anger', nameEn: 'Anger', nameZh: '愤怒', summary: '攻击与法术火焰点伤' },
  { id: 'Hatred', nameEn: 'Hatred', nameZh: '憎恨', summary: '物理额外冰霜伤害' },
  { id: 'Haste', nameEn: 'Haste', nameZh: '迅捷', summary: '攻击速度、施法速度与移动速度' },
  { id: 'Zealotry', nameEn: 'Zealotry', nameZh: '奋锐', summary: '更多法术伤害、法术暴击率与奉献地面' },
  { id: 'Malevolence', nameEn: 'Malevolence', nameZh: '怨毒', summary: '更多持续伤害与技能持续时间' },
  { id: 'Pride', nameEn: 'Pride', nameZh: '骄傲', summary: '附近敌人承受更多物理伤害' },
  { id: 'Precision', nameEn: 'Precision', nameZh: '精准', summary: '命中值与暴击率' },
  { id: 'Grace', nameEn: 'Grace', nameZh: '优雅', summary: '大量基础闪避值' },
  { id: 'Determination', nameEn: 'Determination', nameZh: '坚定', summary: '大量基础护甲与护甲百分比' },
  { id: 'Discipline', nameEn: 'Discipline', nameZh: '纪律', summary: '基础能量护盾与护盾充能率' },
  { id: 'Vitality', nameEn: 'Vitality', nameZh: '活力', summary: '每秒生命回复' },
  { id: 'Purity of Elements', nameEn: 'Purity of Elements', nameZh: '元素净化', summary: '全元素抗性与免疫元素异常' },
  { id: 'Purity of Fire', nameEn: 'Purity of Fire', nameZh: '火焰净化', summary: '火焰抗性与最大火焰抗性' },
  { id: 'Purity of Ice', nameEn: 'Purity of Ice', nameZh: '冰霜净化', summary: '冰霜抗性与最大冰霜抗性' },
  { id: 'Purity of Lightning', nameEn: 'Purity of Lightning', nameZh: '闪电净化', summary: '闪电抗性与最大闪电抗性' },
  { id: 'Grace (Vaal)', nameEn: 'Vaal Grace', nameZh: '瓦尔·优雅', summary: '常规优雅 + 瓦尔闪避爆发', gemName: 'Vaal Grace' },
  { id: 'Haste (Vaal)', nameEn: 'Vaal Haste', nameZh: '瓦尔·迅捷', summary: '常规迅捷 + 瓦尔攻施速爆发', gemName: 'Vaal Haste' }
])

export const MERCENARY_CURSE_OPTIONS = Object.freeze([
  { id: 'Flammability', nameEn: 'Flammability', nameZh: '易燃', summary: '降低敌人火焰抗性' },
  { id: 'Frostbite', nameEn: 'Frostbite', nameZh: '冻伤', summary: '降低敌人冰霜抗性' },
  { id: 'Conductivity', nameEn: 'Conductivity', nameZh: '导电', summary: '降低敌人闪电抗性' },
  { id: 'Elemental Weakness', nameEn: 'Elemental Weakness', nameZh: '元素要害', summary: '降低敌人全元素抗性' },
  { id: 'Despair', nameEn: 'Despair', nameZh: '绝望', summary: '降低敌人混沌抗性' },
  { id: 'Vulnerability', nameEn: 'Vulnerability', nameZh: '脆弱', summary: '提高敌人承受的物理伤害' },
  { id: 'Punishment', nameEn: 'Punishment', nameZh: '惩戒', summary: '低血敌人承受更多伤害' },
  { id: 'Enfeeble', nameEn: 'Enfeeble', nameZh: '衰弱', summary: '降低敌人伤害与命中' },
  { id: 'Temporal Chains', nameEn: 'Temporal Chains', nameZh: '时空锁链', summary: '减缓敌人行动并延长减益' },
  { id: "Assassin's Mark", nameEn: "Assassin's Mark", nameZh: '刺客印记', summary: '提高暴击率与暴击伤害' },
  { id: "Sniper's Mark", nameEn: "Sniper's Mark", nameZh: '狙击印记', summary: '敌人承受更多投射物伤害并分裂' },
  { id: "Poacher's Mark", nameEn: "Poacher's Mark", nameZh: '盗猎者印记', summary: '降低敌人物理减伤并附加物理点伤' }
])

export const MERCENARY_GEAR_OPTIONS = Object.freeze([
  {
    id: 'kingmaker',
    nameEn: 'Kingmaker',
    nameZh: '王者之刃（Kingmaker）',
    slot: 'Weapon 1',
    isUnique: true,
    roleHint: 'support',
    summary: '附近友军 +10 护体、+50% 暴伤、扑杀',
    allyModLines: [
      'You and nearby Allies have +50% to Critical Strike Multiplier',
      'You and nearby Allies have Culling Strike',
      'You and nearby Allies have 30% increased Item Rarity'
    ],
    configInputs: { buffFortification: true, overrideFortification: 10 },
    carryModLines: ['+50% to Global Critical Strike Multiplier', 'Culling Strike']
  },
  {
    id: 'perquils_toe',
    nameEn: "Perquil's Toe",
    nameZh: '珀奎尔之趾（Perquil\'s Toe）',
    slot: 'Amulet',
    isUnique: true,
    roleHint: 'both',
    summary: '附近友军击中伤害获得「幸运（Lucky）」判定',
    allyModLines: ['Damage with Hits is Lucky'],
    carryModLines: ['Damage with Hits is Lucky']
  },
  {
    id: 'doryanis_prototype',
    nameEn: "Doryani's Prototype",
    nameZh: '多里亚尼的原型（负电抗）',
    slot: 'Body Armour',
    isUnique: true,
    roleHint: 'support',
    summary: '附近敌人闪电抗性与佣兵一致（默认按 -150% 电抗估算）',
    allyModLines: ['Nearby Enemies have -150% to Lightning Resistance'],
    carryModLines: ['Nearby Enemies have -150% to Lightning Resistance']
  },
  {
    id: 'garb_of_the_ephemeral',
    nameEn: 'Garb of the Ephemeral',
    nameZh: '无常法袍（免暴/防减速）',
    slot: 'Body Armour',
    isUnique: true,
    roleHint: 'both',
    summary: '附近友军行动速度不低于基础值且敌人无法暴击',
    allyModLines: [
      'Your Action Speed cannot be modified to below Base Value',
      'Nearby Enemies cannot deal Critical Strikes'
    ],
    carryModLines: ['Your Action Speed cannot be modified to below Base Value']
  },
  {
    id: 'legacy_of_fury',
    nameEn: 'Legacy of Fury',
    nameZh: '怒火传承（焦灼减抗）',
    slot: 'Boots',
    isUnique: true,
    roleHint: 'both',
    summary: '附近敌人被焦灼（约 -15% 全元素抗性）',
    allyModLines: ['Nearby Enemies have -15% to Fire, Cold and Lightning Resistances'],
    configInputs: { conditionEnemyScorched: true, conditionScorchedEffect: 15 },
    carryModLines: ['Nearby Enemies have -15% to Fire, Cold and Lightning Resistances']
  },
  {
    id: 'crown_of_the_tyrant',
    nameEn: 'Crown of the Tyrant',
    nameZh: '暴君王冠（-10% 全抗 + 点伤）',
    slot: 'Helmet',
    isUnique: true,
    roleHint: 'support',
    summary: '附近敌人 -10% 全抗（含混沌抗）',
    allyModLines: ['Nearby Enemies have -10% to all Resistances'],
    carryModLines: ['Nearby Enemies have -10% to all Resistances']
  },
  {
    id: 'voltaxic_rift',
    nameEn: 'Voltaxic Rift',
    nameZh: '魔暴之痕（Voltaxic Rift 毒电弓）',
    slot: 'Weapon 1',
    isUnique: true,
    roleHint: 'carry',
    summary: '100% 闪电伤害转为混沌伤害，混沌伤害可感电至高额增伤',
    carryModLines: [
      '100% of Lightning Damage Converted to Chaos Damage',
      'Adds 1 to 750 Lightning Damage',
      '15% increased Attack Speed',
      'Shocks from your Hits always increase Damage taken by at least 30%'
    ]
  },
  {
    id: 'enmitys_embrace',
    nameEn: "Enmity's Embrace",
    nameZh: '仇恨之拥（高火抗转火穿）',
    slot: 'Ring 1',
    isUnique: true,
    roleHint: 'carry',
    summary: '火焰伤害穿透等同于过量火抗（显著放大烈焰连接伤害）',
    carryModLines: ['Damage Penetrates 65% Fire Resistance']
  },
  {
    id: 'rathpith_globe',
    nameEn: 'Rathpith Globe',
    nameZh: '拉斯匹斯之球（高血法术增伤）',
    slot: 'Weapon 2',
    isUnique: true,
    roleHint: 'carry',
    summary: '按佣兵生命大幅提高法术暴击率与法术伤害',
    carryModLines: ['250% increased Spell Damage', '250% increased Critical Strike Chance for Spells']
  },
  {
    id: 'the_taming',
    nameEn: 'The Taming',
    nameZh: '驯服（元素异常增伤）',
    slot: 'Ring 1',
    isUnique: true,
    roleHint: 'carry',
    summary: '根据敌人身上的元素异常提供高额增伤与元素抗性',
    carryModLines: ['120% increased Damage with Hits and Ailments']
  },
  {
    id: 'headhunter',
    nameEn: 'Headhunter',
    nameZh: '猎首（Headhunter）',
    slot: 'Belt',
    isUnique: true,
    roleHint: 'carry',
    summary: '刷图窃取稀有怪词缀，高额属性与清图爆发',
    carryModLines: ['+55 to Strength', '+55 to Dexterity', '+60 to maximum Life', '25% increased Damage with Hits against Rare monsters']
  },
  {
    id: 'asenaths_gentle_touch',
    nameEn: "Asenath's Gentle Touch",
    nameZh: '安赛娜丝的安抚之语（时空锁链+爆炸）',
    slot: 'Gloves',
    isUnique: true,
    roleHint: 'both',
    summary: '击中施加时空锁链，受诅咒敌人死亡爆炸清图',
    curseSkills: ['Temporal Chains'],
    carryModLines: ['+60 to maximum Life', '+60 to maximum Mana']
  },
  {
    id: 'leer_cast',
    nameEn: 'Leer Cast',
    nameZh: '共鸣之面（Leer Cast）',
    slot: 'Helmet',
    isUnique: true,
    roleHint: 'support',
    summary: '你和附近友军伤害提高 50%',
    allyModLines: ['You and nearby Allies deal 50% increased Damage']
  },
  {
    id: 'dying_breath',
    nameEn: 'Dying Breath',
    nameZh: '终息（+18% 光环效果与增伤）',
    slot: 'Weapon 1',
    isUnique: true,
    roleHint: 'support',
    summary: '附近友军伤害提高 18%，附近敌人诅咒效果提高 18%',
    allyModLines: [
      'Nearby Allies gain 18% increased Damage',
      '18% increased effect of Non-Curse Auras from your Skills',
      '18% increased Effect of your Curses'
    ]
  }
])

export const MERCENARY_ARCHETYPES = Object.freeze([
  {
    id: 'kineticist',
    nameEn: 'Kineticist',
    nameZh: '念动师',
    aliases: ['kineticist', '念动师', '念動師', '灵能师', '靈能師', 'kinetic blast'],
    defaultRole: 'carry',
    damageStyle: 'attack_wand',
    primarySkillEn: 'Kinetic Blast of Clustering',
    primarySkillZh: '集群灵能爆破',
    fallbackSkillEn: 'Kinetic Blast',
    defaultSupports: ['Greater Multiple Projectiles', 'Elemental Damage with Attacks', 'Returning Projectiles', 'Increased Critical Damage', 'Faster Attacks'],
    defaultAuras: ['Haste'],
    defaultCurses: [],
    weaponType: 'Wand',
    defaultWeaponRaw: `Rarity: RARE
Mercenary Kinetic Wand
Imbued Wand
Quality: 20
Item Level: 84
Implicits: 1
35% increased Spell Damage
Adds 45 to 95 Fire Damage
Adds 12 to 180 Lightning Damage
22% increased Attack Speed
28% increased Critical Strike Chance
+32% to Global Critical Strike Multiplier`,
    baseMercMods: [
      '+1600 to Accuracy Rating',
      '45% increased Attack Speed',
      '140% increased Projectile Damage',
      '120% increased Elemental Damage with Attack Skills',
      '150% increased Critical Strike Chance',
      '+80% to Global Critical Strike Multiplier',
      '15% more Area Damage'
    ],
    overlapMultiplier: 2.2
  },
  {
    id: 'sniper',
    nameEn: 'Sniper',
    nameZh: '狙击手',
    aliases: ['sniper', '狙击手', '狙擊手', 'tornado shot', 'voltaxic'],
    defaultRole: 'carry',
    damageStyle: 'attack_bow',
    primarySkillEn: 'Tornado Shot',
    primarySkillZh: '龙卷射击',
    fallbackSkillEn: 'Tornado Shot',
    defaultSupports: ['Greater Multiple Projectiles', 'Mirage Archer', 'Chain', 'Elemental Damage with Attacks', 'Faster Projectiles'],
    defaultAuras: ['Grace'],
    defaultCurses: ["Poacher's Mark"],
    weaponType: 'Bow',
    defaultWeaponRaw: `Rarity: RARE
Mercenary Sniper Bow
Spine Bow
Quality: 20
Item Level: 84
Implicits: 0
Adds 70 to 150 Fire Damage
Adds 70 to 150 Cold Damage
Adds 15 to 260 Lightning Damage
16% increased Attack Speed
32% increased Critical Strike Chance
Bow Attacks fire an additional Arrow`,
    baseMercMods: [
      '+1800 to Accuracy Rating',
      '40% increased Attack Speed',
      '150% increased Projectile Damage',
      '130% increased Damage with Bow Skills',
      '160% increased Critical Strike Chance',
      '+90% to Global Critical Strike Multiplier'
    ],
    overlapMultiplier: 2.5
  },
  {
    id: 'thunderquiver',
    nameEn: 'Thunderquiver',
    nameZh: '雷电射手',
    aliases: ['thunderquiver', '雷电射手', '雷電射手', 'lightning arrow'],
    defaultRole: 'carry',
    damageStyle: 'attack_bow',
    primarySkillEn: 'Lightning Arrow',
    primarySkillZh: '闪电箭矢',
    fallbackSkillEn: 'Lightning Arrow',
    defaultSupports: ['Elemental Damage with Attacks', 'Lightning Penetration', 'Faster Attacks', 'Greater Multiple Projectiles', 'Fork'],
    defaultAuras: ['Wrath'],
    defaultCurses: ["Assassin's Mark"],
    weaponType: 'Bow',
    defaultWeaponRaw: `Rarity: RARE
Mercenary Storm Bow
Thicket Bow
Quality: 20
Item Level: 84
Implicits: 0
Adds 18 to 310 Lightning Damage
Adds 55 to 115 Cold Damage
18% increased Attack Speed
28% increased Critical Strike Chance`,
    baseMercMods: [
      '+1700 to Accuracy Rating',
      '38% increased Attack Speed',
      '140% increased Lightning Damage',
      '110% increased Projectile Damage',
      '140% increased Critical Strike Chance',
      '+70% to Global Critical Strike Multiplier'
    ],
    overlapMultiplier: 1.5
  },
  {
    id: 'manyshot',
    nameEn: 'Manyshot',
    nameZh: '连珠射手',
    aliases: ['manyshot', '连珠射手', '連珠射手', 'ice shot'],
    defaultRole: 'carry',
    damageStyle: 'attack_bow',
    primarySkillEn: 'Ice Shot',
    primarySkillZh: '冰霜射击',
    fallbackSkillEn: 'Ice Shot',
    defaultSupports: ['Elemental Damage with Attacks', 'Hypothermia', 'Pierce', 'Fork', 'Increased Critical Damage'],
    defaultAuras: ['Grace'],
    defaultCurses: [],
    weaponType: 'Bow',
    defaultWeaponRaw: `Rarity: RARE
Mercenary Frost Bow
Spine Bow
Quality: 20
Item Level: 84
Implicits: 0
Adds 75 to 155 Cold Damage
Adds 60 to 120 Fire Damage
16% increased Attack Speed
30% increased Critical Strike Chance`,
    baseMercMods: [
      '+1700 to Accuracy Rating',
      '35% increased Attack Speed',
      '140% increased Cold Damage',
      '110% increased Projectile Damage',
      '140% increased Critical Strike Chance',
      '+75% to Global Critical Strike Multiplier'
    ],
    overlapMultiplier: 1.5
  },
  {
    id: 'cruel_mistress',
    nameEn: 'Cruel Mistress',
    nameZh: '恶名残酷女王',
    aliases: ['cruel mistress', 'infamous cruel mistress', '残酷女王', '惡名殘酷女王', '恶名残酷女王', 'chaosminionwitch'],
    defaultRole: 'carry',
    damageStyle: 'spell_chaos',
    primarySkillEn: 'Forbidden Rite',
    primarySkillZh: '禁断典仪',
    fallbackSkillEn: 'Forbidden Rite',
    defaultSupports: ['Spell Totem', 'Faster Casting', 'Added Chaos Damage', 'Increased Critical Strikes', 'Increased Critical Damage'],
    defaultAuras: ['Zealotry'],
    defaultCurses: ['Despair'],
    weaponType: 'Wand',
    defaultWeaponRaw: `Rarity: RARE
Mercenary Chaos Wand
Profane Wand
Quality: 20
Item Level: 84
Implicits: 1
14% increased Cast Speed
85% increased Spell Damage
+1 to Level of all Chaos Spell Skill Gems
22% increased Cast Speed
+30% to Global Critical Strike Multiplier`,
    baseMercMods: [
      '45% increased Cast Speed',
      '160% increased Chaos Damage',
      '120% increased Spell Damage',
      '150% increased Critical Strike Chance for Spells',
      '+80% to Global Critical Strike Multiplier',
      '+1800 to maximum Life'
    ],
    overlapMultiplier: 1.8
  },
  {
    id: 'combatant',
    nameEn: 'Combatant',
    nameZh: '近战猛士',
    aliases: ['combatant', '近战猛士', '近戰猛士', 'bladebiter', 'frost blades', 'striker', 'duelist'],
    defaultRole: 'carry',
    damageStyle: 'attack_melee',
    primarySkillEn: 'Frost Blades',
    primarySkillZh: '冰霜之刃',
    fallbackSkillEn: 'Frost Blades',
    defaultSupports: ['Multistrike', 'Elemental Damage with Attacks', 'Ruthless', 'Increased Critical Damage', 'Cold Penetration'],
    defaultAuras: ['Hatred'],
    defaultCurses: [],
    weaponType: 'One Handed Sword',
    defaultWeaponRaw: `Rarity: RARE
Mercenary Combat Blade
Jewelled Foil
Quality: 20
Item Level: 84
Implicits: 1
+25% to Global Critical Strike Multiplier
Adds 70 to 135 Cold Damage
Adds 65 to 125 Fire Damage
24% increased Attack Speed
32% increased Critical Strike Chance`,
    baseMercMods: [
      '+1700 to Accuracy Rating',
      '42% increased Attack Speed',
      '150% increased Melee Damage',
      '120% increased Elemental Damage with Attack Skills',
      '150% increased Critical Strike Chance',
      '+85% to Global Critical Strike Multiplier'
    ],
    overlapMultiplier: 1.35
  },
  {
    id: 'support_merc',
    nameEn: 'Support Mercenary',
    nameZh: '辅助光环佣兵',
    aliases: ['support', 'aurabot', '辅助', '輔助', '光环佣兵', 'fallen reverend', 'kineticist support', 'bastion', 'stormhand'],
    defaultRole: 'support',
    damageStyle: 'support',
    primarySkillEn: 'Kinetic Blast',
    primarySkillZh: '灵能爆破',
    fallbackSkillEn: 'Kinetic Blast',
    defaultSupports: ['Greater Multiple Projectiles', 'Faster Attacks'],
    defaultAuras: ['Wrath', 'Determination'],
    defaultCurses: [],
    weaponType: 'Wand',
    defaultWeaponRaw: '',
    baseMercMods: ['+1200 to Accuracy Rating', '20% increased Attack Speed', '60% increased Damage'],
    overlapMultiplier: 1.0
  }
])

export const MERCENARY_PRESETS = Object.freeze([
  {
    id: 'carry_kineticist_flamelink',
    label: '念动师主 C（烈焰连接 / 集群灵能爆破）',
    role: 'carry',
    archetypeId: 'kineticist',
    name: '念动师（集群灵能爆破）',
    level: 83,
    primarySkill: 'Kinetic Blast of Clustering',
    supportGems: ['Greater Multiple Projectiles', 'Elemental Damage with Attacks', 'Returning Projectiles', 'Increased Critical Damage', 'Faster Attacks'],
    auras: ['Haste'],
    curses: [],
    gearIds: ['enmitys_embrace', 'perquils_toe'],
    uniqueItemCount: 5
  },
  {
    id: 'carry_sniper_voltaxic',
    label: '毒弓狙击手主 C（龙卷射击 + 魔暴之痕）',
    role: 'carry',
    archetypeId: 'sniper',
    name: '狙击手（毒弓龙卷）',
    level: 83,
    primarySkill: 'Tornado Shot',
    supportGems: ['Greater Multiple Projectiles', 'Mirage Archer', 'Chain', 'Faster Projectiles', 'Elemental Damage with Attacks'],
    auras: ['Grace'],
    curses: ["Poacher's Mark"],
    gearIds: ['voltaxic_rift', 'perquils_toe'],
    uniqueItemCount: 4
  },
  {
    id: 'carry_thunderquiver',
    label: '雷电射手主 C（闪电箭矢）',
    role: 'carry',
    archetypeId: 'thunderquiver',
    name: '雷电射手（闪电箭矢）',
    level: 83,
    primarySkill: 'Lightning Arrow',
    supportGems: ['Elemental Damage with Attacks', 'Lightning Penetration', 'Faster Attacks', 'Greater Multiple Projectiles', 'Fork'],
    auras: ['Wrath'],
    curses: ["Assassin's Mark"],
    gearIds: ['perquils_toe'],
    uniqueItemCount: 4
  },
  {
    id: 'carry_cruel_mistress',
    label: '恶名残酷女王主 C（禁断典仪）',
    role: 'carry',
    archetypeId: 'cruel_mistress',
    name: '恶名残酷女王（禁断典仪）',
    level: 83,
    primarySkill: 'Forbidden Rite',
    supportGems: ['Faster Casting', 'Added Chaos Damage', 'Increased Critical Strikes', 'Increased Critical Damage', 'Returning Projectiles'],
    auras: ['Zealotry'],
    curses: ['Despair'],
    gearIds: ['rathpith_globe'],
    uniqueItemCount: 4
  },
  {
    id: 'carry_combatant_fb',
    label: '近战猛士主 C（冰霜之刃）',
    role: 'carry',
    archetypeId: 'combatant',
    name: '近战猛士（冰霜之刃）',
    level: 83,
    primarySkill: 'Frost Blades',
    supportGems: ['Multistrike', 'Elemental Damage with Attacks', 'Increased Critical Damage', 'Cold Penetration', 'Ruthless'],
    auras: ['Hatred'],
    curses: [],
    gearIds: ['the_taming'],
    uniqueItemCount: 4
  },
  {
    id: 'support_ele_wrath',
    label: '元素增伤辅助佣兵（雷霆 + 王者之刃 + 珀奎尔之趾）',
    role: 'support',
    archetypeId: 'support_merc',
    name: '雷霆辅助佣兵',
    level: 83,
    primarySkill: 'Kinetic Blast',
    supportGems: [],
    auras: ['Wrath'],
    curses: ['Elemental Weakness'],
    gearIds: ['kingmaker', 'perquils_toe', 'garb_of_the_ephemeral'],
    uniqueItemCount: 3
  },
  {
    id: 'support_doryani_lightning',
    label: '多里亚尼负电抗辅助佣兵（雷霆 + 多里亚尼原型）',
    role: 'support',
    archetypeId: 'support_merc',
    name: '多里亚尼辅助佣兵',
    level: 83,
    primarySkill: 'Kinetic Blast',
    supportGems: [],
    auras: ['Wrath'],
    curses: ['Conductivity'],
    gearIds: ['doryanis_prototype', 'perquils_toe'],
    uniqueItemCount: 3
  },
  {
    id: 'support_defensive',
    label: '防御生存辅助佣兵（坚定 + 活力 + 无常法袍 + 王者之刃）',
    role: 'support',
    archetypeId: 'support_merc',
    name: '防御辅助佣兵',
    level: 83,
    primarySkill: 'Shield Charge',
    supportGems: [],
    auras: ['Determination', 'Vitality'],
    curses: ['Enfeeble'],
    gearIds: ['kingmaker', 'garb_of_the_ephemeral', 'legacy_of_fury'],
    uniqueItemCount: 3
  },
  {
    id: 'support_chaos_mistress',
    label: '混沌辅助残酷女王（绝望 + 奋锐）',
    role: 'support',
    archetypeId: 'cruel_mistress',
    name: '恶名残酷女王（辅助）',
    level: 83,
    primarySkill: 'Forbidden Rite',
    supportGems: [],
    auras: ['Zealotry'],
    curses: ['Despair'],
    gearIds: ['garb_of_the_ephemeral', 'crown_of_the_tyrant'],
    uniqueItemCount: 2
  }
])

// ---------------------------------------------------------------------------
// Skill / Support / Aura / Curse Zh<->En Mapping for Warrant & Notes Parsing
// ---------------------------------------------------------------------------
const SKILL_NAME_ZH_TO_EN = Object.freeze({
  // Active carry skills
  '灵能爆破': 'Kinetic Blast',
  '靈能爆破': 'Kinetic Blast',
  '集群灵能爆破': 'Kinetic Blast of Clustering',
  '集群靈能爆破': 'Kinetic Blast of Clustering',
  '聚簇灵能爆破': 'Kinetic Blast of Clustering',
  '高等灵能爆破': 'Kinetic Blast',
  '灵能魔矢': 'Kinetic Bolt',
  '靈能魔矢': 'Kinetic Bolt',
  '龙卷射击': 'Tornado Shot',
  '龍捲射擊': 'Tornado Shot',
  '闪电箭矢': 'Lightning Arrow',
  '閃電箭矢': 'Lightning Arrow',
  '瓦尔：闪电箭矢': 'Vaal Lightning Arrow',
  '瓦爾．閃電箭矢': 'Vaal Lightning Arrow',
  '暴风雷雨': 'Storm Rain',
  '暴風雷雨': 'Storm Rain',
  '冰霜射击': 'Ice Shot',
  '冰霜射擊': 'Ice Shot',
  '瓦尔：冰霜射击': 'Vaal Ice Shot',
  '瓦爾．冰霜射擊': 'Vaal Ice Shot',
  '镜像射击': 'Mirror Arrow',
  '鏡像射擊': 'Mirror Arrow',
  '禁断典仪': 'Forbidden Rite',
  '禁斷典儀': 'Forbidden Rite',
  '禁断典仪图腾': 'Forbidden Rite',
  '禁斷典儀圖騰': 'Forbidden Rite',
  '渎神瀑流': 'Soulrend',
  '瀆神瀑流': 'Soulrend',
  '虚空法球': 'Void Sphere',
  '虛空法球': 'Void Sphere',
  '冰霜之刃': 'Frost Blades',
  '分裂箭矢': 'Split Arrow',
  '诱捕箭': 'Ensnaring Arrow',
  '誘捕箭': 'Ensnaring Arrow',
  '寒霜爆': 'Frost Bomb',
  '虚空匕首': 'Ethereal Knives',
  '屠戮之虚空匕首': 'Ethereal Knives of the Massacre',
  '灼热光线': 'Scorching Ray',
  '电球': 'Spark',
  '電球': 'Spark',
  // Auras
  '雷霆': 'Wrath',
  '愤怒': 'Anger',
  '憤怒': 'Anger',
  '憎恨': 'Hatred',
  '迅捷': 'Haste',
  '瓦尔：迅捷': 'Vaal Haste',
  '瓦爾．迅捷': 'Vaal Haste',
  '奋锐': 'Zealotry',
  '奮銳': 'Zealotry',
  '狂热': 'Zealotry',
  '怨毒': 'Malevolence',
  '骄傲': 'Pride',
  '驕傲': 'Pride',
  '精准': 'Precision',
  '精準': 'Precision',
  '优雅': 'Grace',
  '優雅': 'Grace',
  '瓦尔：优雅': 'Vaal Grace',
  '瓦爾．優雅': 'Vaal Grace',
  '坚定': 'Determination',
  '堅定': 'Determination',
  '纪律': 'Discipline',
  '紀律': 'Discipline',
  '活力': 'Vitality',
  '元素净化': 'Purity of Elements',
  '元素淨化': 'Purity of Elements',
  '火焰净化': 'Purity of Fire',
  '冰霜净化': 'Purity of Ice',
  '闪电净化': 'Purity of Lightning',
  '特拉特斯灵敏': 'Haste',
  '特拉特斯靈敏': 'Haste',
  // Curses & Marks
  '易燃': 'Flammability',
  '冻伤': 'Frostbite',
  '凍傷': 'Frostbite',
  '导电': 'Conductivity',
  '導電': 'Conductivity',
  '元素要害': 'Elemental Weakness',
  '绝望': 'Despair',
  '絕望': 'Despair',
  '脆弱': 'Vulnerability',
  '惩戒': 'Punishment',
  '懲戒': 'Punishment',
  '衰弱': 'Enfeeble',
  '时空锁链': 'Temporal Chains',
  '時空鎖鏈': 'Temporal Chains',
  '刺客印记': "Assassin's Mark",
  '刺客印記': "Assassin's Mark",
  '狙击印记': "Sniper's Mark",
  '狙擊印記': "Sniper's Mark",
  '盗猎者印记': "Poacher's Mark",
  '盜獵者印記': "Poacher's Mark"
})

const SUPPORT_NAME_ZH_TO_EN = Object.freeze({
  '武器元素伤害': 'Elemental Damage with Attacks',
  '武器元素傷害': 'Elemental Damage with Attacks',
  '闪电穿透': 'Lightning Penetration',
  '閃電穿透': 'Lightning Penetration',
  '冰霜穿透': 'Cold Penetration',
  '火焰穿透': 'Fire Penetration',
  '快速攻击': 'Faster Attacks',
  '高等快速攻击': 'Faster Attacks',
  '快速施法': 'Faster Casting',
  '高等快速施法': 'Faster Casting',
  '高阶多重投射': 'Greater Multiple Projectiles',
  '高階多重投射': 'Greater Multiple Projectiles',
  '集中效应': 'Concentrated Effect',
  '集中效應': 'Concentrated Effect',
  '效果区域扩大': 'Increased Area of Effect',
  '高等效果区域扩大': 'Increased Area of Effect',
  '急冻': 'Hypothermia',
  '急凍': 'Hypothermia',
  '穿透': 'Pierce',
  '高等穿透': 'Pierce',
  '分叉': 'Fork',
  '高等分叉': 'Fork',
  '连锁': 'Chain',
  '連鎖': 'Chain',
  '归返': 'Returning Projectiles',
  '歸返': 'Returning Projectiles',
  '投射物返回': 'Returning Projectiles',
  '附加闪电': 'Added Lightning Damage',
  '附加闪电伤害': 'Added Lightning Damage',
  '附加火焰': 'Added Fire Damage',
  '附加冰霜': 'Added Cold Damage',
  '附加混沌': 'Added Chaos Damage',
  '附加混沌伤害': 'Added Chaos Damage',
  '暴击率': 'Increased Critical Strikes',
  '高等暴击率': 'Increased Critical Strikes',
  '提高暴击几率': 'Increased Critical Strikes',
  '暴击伤害': 'Increased Critical Damage',
  '高等暴击伤害': 'Increased Critical Damage',
  '提高暴击伤害': 'Increased Critical Damage',
  '多重打击': 'Multistrike',
  '高等多重打击': 'Multistrike',
  '幻影射手': 'Mirage Archer',
  '快速投射': 'Faster Projectiles',
  '飞箭新星': 'Arrow Nova',
  '持续时间总增': 'Increased Duration',
  '高等持续时间总增': 'Increased Duration',
  '持续时间总降': 'Less Duration',
  '冷却回复': 'Second Wind',
  '高等冷却回复': 'Second Wind',
  '召唤生物伤害': 'Minion Damage',
  '高等召唤生物伤害': 'Minion Damage',
  '物理伤害转为额外混沌': 'Added Chaos Damage',
  '高等物理伤害转为额外混沌': 'Added Chaos Damage',
  '击中产生死亡凋零': 'Withering Touch',
  '幸运闪电伤害': 'Volatility',
  '高等幸运闪电伤害': 'Volatility',
  '冻结几率': 'Ice Bite',
  '助力之风': 'Second Wind',
  '诅咒效果': 'Increased Area of Effect',
  '高等诅咒效果': 'Increased Area of Effect',
  '次级多重范围施法': 'Spell Cascade'
})

const KNOWN_AURA_SET = new Set(MERCENARY_AURA_OPTIONS.map(a => a.nameEn.toLowerCase()))
const KNOWN_CURSE_SET = new Set(MERCENARY_CURSE_OPTIONS.map(c => c.nameEn.toLowerCase()))
const ARCHETYPE_BY_ID = Object.freeze(Object.fromEntries(MERCENARY_ARCHETYPES.map(a => [a.id, a])))
const GEAR_BY_ID = Object.freeze(Object.fromEntries(MERCENARY_GEAR_OPTIONS.map(g => [g.id, g])))

const CARRY_PRIORITY_SKILLS = [
  'Kinetic Blast of Clustering',
  'Kinetic Blast',
  'Tornado Shot',
  'Lightning Arrow',
  'Storm Rain',
  'Ice Shot',
  'Forbidden Rite',
  'Soulrend',
  'Frost Blades',
  'Ethereal Knives of the Massacre',
  'Ethereal Knives',
  'Split Arrow',
  'Kinetic Bolt',
  'Spark',
  'Mirror Arrow'
]

export function getMercenaryArchetype(id) {
  return ARCHETYPE_BY_ID[id] || ARCHETYPE_BY_ID.kineticist
}

export function getMercenaryGearById(id) {
  return GEAR_BY_ID[id] || null
}

export function getMercenaryPresetById(id) {
  return MERCENARY_PRESETS.find(p => p.id === id) || null
}

const PRESERVED_GREATER_SUPPORTS = new Set([
  'greater multiple projectiles',
  'greater volley',
  'greater spell echo',
  'greater spell cascade',
  'greater unleash',
  'greater chain',
  'greater fork',
  'greater multistrike',
  'greater ancestral call',
  'greater devour'
])

function normalizeSkillToken(raw) {
  let s = String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[（(]\s*(?:等阶|等階|tier)\s*[:：]?\s*(\d+)\s*[）)]/gi, '')
    .replace(/\s+Support$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (/^(?:Gilded|Lesser)\s+/i.test(s)) {
    s = s.replace(/^(?:Gilded|Lesser)\s+/i, '').trim()
  } else if (/^Greater\s+/i.test(s) && !PRESERVED_GREATER_SUPPORTS.has(s.toLowerCase())) {
    s = s.replace(/^Greater\s+/i, '').trim()
  }
  return s
}

function mapSkillNameToEn(raw) {
  const cleaned = normalizeSkillToken(raw)
  if (!cleaned) return ''
  if (SKILL_NAME_ZH_TO_EN[cleaned]) return SKILL_NAME_ZH_TO_EN[cleaned]
  const noVaalDot = cleaned.replace(/[．·:：]/g, '：')
  if (SKILL_NAME_ZH_TO_EN[noVaalDot]) return SKILL_NAME_ZH_TO_EN[noVaalDot]
  return cleaned
}

function mapSupportNameToEn(raw) {
  const cleaned = normalizeSkillToken(raw)
  if (!cleaned) return ''
  if (SUPPORT_NAME_ZH_TO_EN[cleaned]) return SUPPORT_NAME_ZH_TO_EN[cleaned]
  const stripped = cleaned.replace(/^(?:高等|次级|次級|镀金|鍍金)/u, '').trim()
  if (SUPPORT_NAME_ZH_TO_EN[stripped]) return SUPPORT_NAME_ZH_TO_EN[stripped]
  return cleaned
}

function matchArchetypeByHints({ buildName = '', skills = [], gearText = '' } = {}) {
  const haystack = [buildName, ...skills, gearText].join(' ').toLowerCase()
  for (const arch of MERCENARY_ARCHETYPES) {
    if (arch.id === 'support_merc') continue
    if (arch.aliases.some(alias => haystack.includes(alias.toLowerCase()))) {
      return arch
    }
  }
  if (/tornado shot|voltaxic|ensnaring arrow|mirage archer/i.test(haystack)) return ARCHETYPE_BY_ID.sniper
  if (/kinetic blast|kinetic bolt|wand/i.test(haystack)) return ARCHETYPE_BY_ID.kineticist
  if (/lightning arrow|storm rain/i.test(haystack)) return ARCHETYPE_BY_ID.thunderquiver
  if (/ice shot|mirror arrow/i.test(haystack)) return ARCHETYPE_BY_ID.manyshot
  if (/forbidden rite|soulrend|despair|void sphere/i.test(haystack)) return ARCHETYPE_BY_ID.cruel_mistress
  if (/frost blades|multistrike|melee/i.test(haystack)) return ARCHETYPE_BY_ID.combatant
  return ARCHETYPE_BY_ID.kineticist
}

export function createEmptyMercenaryConfig() {
  return {
    enabled: false,
    role: 'carry',
    source: 'preset',
    presetId: '',
    archetypeId: 'kineticist',
    name: '',
    buildTitle: '',
    level: 83,
    primarySkill: 'Kinetic Blast of Clustering',
    supportGems: [],
    auras: [],
    curses: [],
    gearIds: [],
    uniqueItemCount: 3,
    customXml: '',
    embeddedItemRaws: [],
    rawWarrantText: '',
    sourceLabel: ''
  }
}

export function sanitizeMercenaryConfig(input = null) {
  const empty = createEmptyMercenaryConfig()
  if (!input || typeof input !== 'object') return empty

  const enabled = Boolean(input.enabled)
  const role = input.role === 'support' ? 'support' : 'carry'
  const archetypeId = ARCHETYPE_BY_ID[input.archetypeId] ? input.archetypeId : (role === 'support' ? 'support_merc' : 'kineticist')
  const arch = getMercenaryArchetype(archetypeId)
  const rawLevel = Number(input.level)
  const level = Number.isFinite(rawLevel) && rawLevel >= 1 ? Math.min(100, Math.max(1, Math.floor(rawLevel))) : 83
  const rawUniqueCount = Number(input.uniqueItemCount)
  const gearIds = Array.isArray(input.gearIds)
    ? [...new Set(input.gearIds.map(id => String(id || '').trim()).filter(id => Boolean(GEAR_BY_ID[id])))]
    : []
  const embeddedItemRaws = Array.isArray(input.embeddedItemRaws)
    ? input.embeddedItemRaws.map(s => String(s || '').trim()).filter(Boolean).slice(0, 12)
    : []
  const inferredUniqueFromEmbedded = embeddedItemRaws.filter(raw => /Rarity:\s*(?:UNIQUE|RELIC)/i.test(raw)).length
  const minUniqueFromGear = gearIds.filter(id => GEAR_BY_ID[id]?.isUnique).length
  const uniqueItemCount = Number.isFinite(rawUniqueCount) && rawUniqueCount >= 0
    ? Math.min(10, Math.max(0, Math.floor(rawUniqueCount)))
    : Math.max(minUniqueFromGear, inferredUniqueFromEmbedded)

  const auras = Array.isArray(input.auras)
    ? [...new Set(input.auras.map(a => String(a || '').trim()).filter(Boolean))].slice(0, 6)
    : []
  const curses = Array.isArray(input.curses)
    ? [...new Set(input.curses.map(c => String(c || '').trim()).filter(Boolean))].slice(0, 4)
    : []
  const supportGems = Array.isArray(input.supportGems)
    ? [...new Set(input.supportGems.map(s => String(s || '').trim()).filter(Boolean))].slice(0, 6)
    : []
  const primarySkill = String(input.primarySkill || '').trim() || arch.primarySkillEn
  const customXml = typeof input.customXml === 'string' && /<PathOfBuilding[\s>]/i.test(input.customXml)
    ? input.customXml
    : ''

  return {
    enabled,
    role,
    source: ['preset', 'warrant', 'pob', 'embedded', 'manual'].includes(input.source) ? input.source : 'preset',
    presetId: String(input.presetId || '').trim(),
    archetypeId,
    name: String(input.name || '').trim() || arch.nameZh,
    buildTitle: String(input.buildTitle || '').trim(),
    level,
    primarySkill,
    supportGems,
    auras,
    curses,
    gearIds,
    uniqueItemCount,
    customXml,
    embeddedItemRaws,
    rawWarrantText: String(input.rawWarrantText || '').trim().slice(0, 6000),
    sourceLabel: String(input.sourceLabel || '').trim()
  }
}

/**
 * Parse in-game Ctrl+C Mercenary Warrant text (CN/TW/EN) or PoB Notes "Merc Skills" text
 * into a structured mercenaryConfig ready for PoB simulation.
 */
export function parseMercenaryWarrantText(rawText, { preferredRole = null } = {}) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!text) return null

  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  if (!lines.length) return null

  // Check if this is a standard Ctrl+C warrant with `--------` dividers
  const hasSeparators = text.includes('--------')
  const isWarrant = hasSeparators && (
    /佣兵凭证|傭兵憑證|Mercenary Warrant|BD构建|BD構建|佣兵等级|傭兵等級|Mercenary Level/i.test(text)
  )

  let mercName = ''
  let buildTitle = ''
  let level = 83
  const parsedGroups = []

  if (isWarrant) {
    const sections = text.split(/\n-{4,}\n/).map(s => s.split('\n').map(l => l.trim()).filter(Boolean)).filter(s => s.length > 0)
    for (let idx = 0; idx < sections.length; idx++) {
      const sec = sections[idx]
      const joined = sec.join('\n')
      // Skip header (Item Class / Rarity / Mercenary Warrant) & footer help text
      if (idx === 0 && /物品类别|物品類別|Item Class|稀\s*有\s*度|Rarity|佣兵凭证|傭兵憑證|Mercenary Warrant/i.test(joined)) {
        continue
      }
      if (/右键点击|右鍵點擊|Right click this item|地图装置|地圖裝置|Map Device/i.test(joined)) {
        continue
      }
      // Build & Level section
      if (/(?:BD构建|BD構建|Build|Archetype)\s*[:：]|(?:佣兵等级|傭兵等級|Mercenary Level|Level)\s*[:：]/i.test(joined)) {
        for (const l of sec) {
          const bMatch = l.match(/^(?:BD构建|BD構建|Build|Archetype)\s*[:：]\s*(.+)$/i)
          if (bMatch) buildTitle = bMatch[1].trim()
          const lvMatch = l.match(/^(?:佣兵等级|傭兵等級|Mercenary Level|Level)\s*[:：]\s*(\d+)/i)
          if (lvMatch) level = Math.min(100, Math.max(1, Number(lvMatch[1]) || 83))
        }
        continue
      }
      // Name section (typically single line right after header, before Build/Level)
      if (!mercName && sec.length === 1 && idx <= 2 && !/(等阶|等階|Tier)/i.test(sec[0])) {
        const mapped = mapSkillNameToEn(sec[0])
        if (!KNOWN_AURA_SET.has(mapped.toLowerCase()) && !KNOWN_CURSE_SET.has(mapped.toLowerCase())) {
          mercName = sec[0]
          continue
        }
      }
      // Skill group section: first line is active skill, following lines are supports with (Tier X) / (等阶：X)
      const activeRaw = sec[0]
      const activeEn = mapSkillNameToEn(activeRaw)
      const supports = []
      let maxTier = 2
      for (const sLine of sec.slice(1)) {
        const tierMatch = sLine.match(/(?:等阶|等階|Tier)\s*[:：]?\s*(\d+)/i)
        if (tierMatch) maxTier = Math.max(maxTier, Number(tierMatch[1]) || 2)
        const supEn = mapSupportNameToEn(sLine)
        if (supEn) supports.push(supEn)
      }
      if (activeEn) {
        parsedGroups.push({ activeRaw, activeEn, supports, maxTier })
      }
    }
  } else {
    // Support PoB Notes format such as:
    //   Merc Skills
    //   Tornado Shot
    //   IIIMirage ArcherIIChainIIFaster ProjectilesIIIGreater Multiple Projectiles
    const cleanedLines = lines.filter(l => !/^merc(?:enary)?\s*skills?$/i.test(l))
    let current = null
    for (const line of cleanedLines) {
      if (/^(?:I{1,3}|[1-3])[A-Z]/.test(line) && current) {
        // Packed roman-numeral tier supports from poe.ninja / PoB Notes
        const parts = line.split(/(?=(?:III|II|I)(?=[A-Z]))/).map(s => s.replace(/^I{1,3}/, '').trim()).filter(Boolean)
        for (const p of parts) {
          const supEn = mapSupportNameToEn(p)
          if (supEn && !/gilded\s+secondary/i.test(p)) {
            current.supports.push(supEn)
          }
        }
      } else if (/\((?:等阶|等階|Tier)\s*[:：]?\s*\d+\)/i.test(line) && current) {
        const supEn = mapSupportNameToEn(line)
        if (supEn) current.supports.push(supEn)
      } else {
        const activeEn = mapSkillNameToEn(line)
        if (activeEn) {
          current = { activeRaw: line, activeEn, supports: [], maxTier: 3 }
          parsedGroups.push(current)
        }
      }
    }
  }

  if (!parsedGroups.length && !buildTitle) return null

  const auras = []
  const curses = []
  const attackOrSpellGroups = []

  for (const grp of parsedGroups) {
    const lower = grp.activeEn.toLowerCase()
    const baseLower = lower.replace(/^vaal\s+/, '')
    if (KNOWN_AURA_SET.has(lower) || KNOWN_AURA_SET.has(baseLower)) {
      const auraMatch = MERCENARY_AURA_OPTIONS.find(a => a.nameEn.toLowerCase() === baseLower || a.nameEn.toLowerCase() === lower)
      if (auraMatch && !auras.includes(auraMatch.nameEn)) {
        auras.push(auraMatch.nameEn)
      }
    } else if (KNOWN_CURSE_SET.has(lower) || KNOWN_CURSE_SET.has(baseLower)) {
      const curseMatch = MERCENARY_CURSE_OPTIONS.find(c => c.nameEn.toLowerCase() === baseLower || c.nameEn.toLowerCase() === lower)
      if (curseMatch && !curses.includes(curseMatch.nameEn)) {
        curses.push(curseMatch.nameEn)
      }
    } else {
      attackOrSpellGroups.push(grp)
    }
  }

  // Pick primary skill: prefer highest-priority carry skill or group with most supports
  let bestGroup = null
  let bestRank = -1
  for (const grp of attackOrSpellGroups) {
    const prioIdx = CARRY_PRIORITY_SKILLS.findIndex(name => name.toLowerCase() === grp.activeEn.toLowerCase())
    const prioBonus = prioIdx >= 0 ? (30 - prioIdx) : 0
    const vaalPenalty = /^vaal\s+/i.test(grp.activeEn) ? -4 : 0
    const score = grp.supports.length * 10 + prioBonus + vaalPenalty
    if (score > bestRank) {
      bestRank = score
      bestGroup = grp
    }
  }

  const arch = matchArchetypeByHints({
    buildName: buildTitle || mercName,
    skills: parsedGroups.map(g => g.activeEn)
  })
  const primarySkill = bestGroup?.activeEn || arch.primarySkillEn
  const supportGems = bestGroup?.supports?.length ? [...new Set(bestGroup.supports)].slice(0, 6) : [...arch.defaultSupports]
  const role = preferredRole || arch.defaultRole || 'carry'

  return sanitizeMercenaryConfig({
    enabled: true,
    role,
    source: 'warrant',
    archetypeId: arch.id,
    name: mercName || (buildTitle ? `${buildTitle}（佣兵）` : arch.nameZh),
    buildTitle: buildTitle || arch.nameZh,
    level,
    primarySkill,
    supportGems,
    auras: auras.length ? auras : [...arch.defaultAuras],
    curses: curses.length ? curses : [...arch.defaultCurses],
    gearIds: [],
    uniqueItemCount: role === 'carry' ? 3 : 2,
    rawWarrantText: text,
    sourceLabel: isWarrant ? `佣兵凭证：${buildTitle || mercName || arch.nameZh}` : '佣兵技能文本'
  })
}

function decodeBasicXmlEntities(str) {
  return String(str || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function detectGearIdsFromItemRaws(itemRaws = []) {
  const joined = itemRaws.join('\n').toLowerCase()
  const matched = []
  for (const gear of MERCENARY_GEAR_OPTIONS) {
    if (joined.includes(gear.nameEn.toLowerCase())) {
      matched.push(gear.id)
    }
  }
  return matched
}

/**
 * Inspect an imported PoB XML for embedded mercenary data:
 *  - <ItemSet title="Mercenary Gear"> / <ItemSet title="Mercenary Ideal Gear ...">
 *  - <Notes> containing "Merc Skills" block or "merc build: https://pobb.in/..."
 *  - <Mercenary ...> metadata block (if previously saved by advisor)
 */
export function extractEmbeddedMercenaryFromXml(xml) {
  const raw = String(xml || '')
  if (!raw || !/<PathOfBuilding[\s>]/i.test(raw)) return null

  const notesMatch = raw.match(/<Notes>([\s\S]*?)<\/Notes>/i)
  const notesText = notesMatch ? decodeBasicXmlEntities(notesMatch[1]).trim() : ''

  // 1. Detect companion Mercenary PoB link in <Notes> (e.g. "merc build:\nhttps://pobb.in/f3eQEdxLd1uN")
  let mercBuildUrl = ''
  if (notesText) {
    const urlNearMerc = notesText.match(/(?:merc(?:enary)?|佣兵)[^\n]*[\s\S]{0,60}?(https?:\/\/(?:pobb\.in|poe\.ninja|poedb\.tw|pob\.codes|pastebin\.com)\/[^\s<]+)/i)
    if (urlNearMerc?.[1]) {
      mercBuildUrl = urlNearMerc[1].trim()
    }
  }

  // 2. Detect <ItemSet title="...Mercenary..."> and collect its equipped item raw texts
  const itemById = new Map()
  for (const m of raw.matchAll(/<Item\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/Item>/gi)) {
    itemById.set(m[1], decodeBasicXmlEntities(m[2]).trim())
  }

  let mercItemSetTitle = ''
  const embeddedItemRaws = []
  let uniqueItemCount = 0

  for (const m of raw.matchAll(/<ItemSet\b([^>]*?)(?<!\/)>([\s\S]*?)<\/ItemSet>/gi)) {
    const attrs = m[1] || ''
    const titleMatch = attrs.match(/\btitle="([^"]+)"/i)
    const title = titleMatch ? decodeBasicXmlEntities(titleMatch[1]).trim() : ''
    if (!title || !/\bmerc(?:enary)?\b|佣兵/i.test(title)) continue
    const body = m[2] || ''
    const seenIds = new Set()
    const slotItems = []
    for (const sm of body.matchAll(/<Slot\b([^>]*)\/?>/gi)) {
      const sAttrs = sm[1] || ''
      const idMatch = sAttrs.match(/\bitemId="(\d+)"/i)
      const nameMatch = sAttrs.match(/\bname="([^"]+)"/i)
      const itemId = idMatch?.[1]
      const slotName = nameMatch ? decodeBasicXmlEntities(nameMatch[1]) : ''
      if (!itemId || itemId === '0' || !slotName || seenIds.has(itemId)) continue
      if (/Flask|Swap/i.test(slotName)) continue
      const itemText = itemById.get(itemId)
      if (itemText) {
        seenIds.add(itemId)
        slotItems.push({ slotName, raw: itemText })
      }
    }
    if (slotItems.length > embeddedItemRaws.length) {
      mercItemSetTitle = title
      embeddedItemRaws.length = 0
      uniqueItemCount = 0
      for (const si of slotItems) {
        embeddedItemRaws.push(`__SLOT__:${si.slotName}\n${si.raw}`)
        if (/Rarity:\s*(?:UNIQUE|RELIC)/i.test(si.raw)) uniqueItemCount += 1
      }
    }
  }

  // 3. Parse "Merc Skills" block in <Notes> if present (e.g. D_Ly78gWLAfN)
  let parsedNotesMerc = null
  if (notesText && /merc(?:enary)?\s*skills?/i.test(notesText)) {
    const blockMatch = notesText.match(/merc(?:enary)?\s*skills?[\s\S]{0,1500}/i)
    if (blockMatch) {
      parsedNotesMerc = parseMercenaryWarrantText(blockMatch[0], { preferredRole: 'carry' })
    }
  }

  if (!mercBuildUrl && !embeddedItemRaws.length && !parsedNotesMerc) {
    return null
  }

  const gearIds = detectGearIdsFromItemRaws(embeddedItemRaws)
  const arch = matchArchetypeByHints({
    buildName: mercItemSetTitle || parsedNotesMerc?.buildTitle || '',
    skills: parsedNotesMerc ? [parsedNotesMerc.primarySkill, ...(parsedNotesMerc.auras || []), ...(parsedNotesMerc.curses || [])] : [],
    gearText: embeddedItemRaws.join('\n')
  })

  const config = sanitizeMercenaryConfig({
    enabled: Boolean(embeddedItemRaws.length || parsedNotesMerc),
    role: 'carry',
    source: 'embedded',
    archetypeId: parsedNotesMerc?.archetypeId || arch.id,
    name: parsedNotesMerc?.name || (mercItemSetTitle ? `${arch.nameZh}（${mercItemSetTitle}）` : arch.nameZh),
    buildTitle: mercItemSetTitle || parsedNotesMerc?.buildTitle || arch.nameZh,
    level: parsedNotesMerc?.level || 83,
    primarySkill: parsedNotesMerc?.primarySkill || arch.primarySkillEn,
    supportGems: parsedNotesMerc?.supportGems?.length ? parsedNotesMerc.supportGems : [...arch.defaultSupports],
    auras: parsedNotesMerc?.auras?.length ? parsedNotesMerc.auras : [...arch.defaultAuras],
    curses: parsedNotesMerc?.curses?.length ? parsedNotesMerc.curses : [...arch.defaultCurses],
    gearIds,
    uniqueItemCount: uniqueItemCount || Math.max(gearIds.length, 3),
    embeddedItemRaws,
    sourceLabel: mercItemSetTitle ? `构筑内嵌装备集：${mercItemSetTitle}` : (mercBuildUrl ? `构筑笔记附带链接` : '构筑笔记技能')
  })

  return {
    config,
    mercBuildUrl,
    hasEmbeddedGear: embeddedItemRaws.length > 0,
    hasNotesSkills: Boolean(parsedNotesMerc),
    itemSetTitle: mercItemSetTitle
  }
}

/**
 * Parse a companion Mercenary PoB XML into a mercenaryConfig so the user can import
 * a separate merc PoB link/code (e.g. pobb.in/f3eQEdxLd1uN) directly.
 */
export function parseMercenaryPobXml(xml, { sourceLabel = '导入的佣兵 PoB', preferredRole = 'carry' } = {}) {
  const raw = String(xml || '')
  if (!raw || !/<PathOfBuilding[\s>]/i.test(raw)) return null

  const buildTag = raw.match(/<Build\b[^>]*>/i)?.[0] || ''
  const levelMatch = buildTag.match(/\blevel="(\d+)"/i)
  const level = levelMatch ? Math.min(100, Math.max(1, Number(levelMatch[1]) || 83)) : 83

  const gemNames = [...raw.matchAll(/\bnameSpec="([^"]+)"/gi)].map(m => decodeBasicXmlEntities(m[1]).trim()).filter(Boolean)
  const auras = []
  const curses = []
  const activeCandidates = []
  const supportCandidates = []

  for (const name of gemNames) {
    const lower = name.toLowerCase()
    const baseLower = lower.replace(/^vaal\s+/, '')
    if (KNOWN_AURA_SET.has(lower) || KNOWN_AURA_SET.has(baseLower)) {
      const auraMatch = MERCENARY_AURA_OPTIONS.find(a => a.nameEn.toLowerCase() === baseLower || a.nameEn.toLowerCase() === lower)
      if (auraMatch && !auras.includes(auraMatch.nameEn)) auras.push(auraMatch.nameEn)
    } else if (KNOWN_CURSE_SET.has(lower) || KNOWN_CURSE_SET.has(baseLower)) {
      const curseMatch = MERCENARY_CURSE_OPTIONS.find(c => c.nameEn.toLowerCase() === baseLower || c.nameEn.toLowerCase() === lower)
      if (curseMatch && !curses.includes(curseMatch.nameEn)) curses.push(curseMatch.nameEn)
    } else if (/Support|Greater Multiple|Faster Attacks|Faster Casting|Elemental Damage|Penetration|Critical|Multistrike|Mirage Archer|Returning|Chain|Fork|Pierce|Hypothermia|Added /i.test(name)) {
      if (!supportCandidates.includes(name)) supportCandidates.push(name)
    } else if (!/Enlighten|Empower|Enhance|Dash|Blink|Leap Slam|Shield Charge|Convocation|Automation/i.test(name)) {
      if (!activeCandidates.includes(name)) activeCandidates.push(name)
    }
  }

  const itemRaws = [...raw.matchAll(/<Item\b[^>]*>([\s\S]*?)<\/Item>/gi)].map(m => decodeBasicXmlEntities(m[1]).trim())
  const gearIds = detectGearIdsFromItemRaws(itemRaws)
  const uniqueCount = Math.min(10, itemRaws.filter(t => /Rarity:\s*(?:UNIQUE|RELIC)/i.test(t)).length)

  const arch = matchArchetypeByHints({
    skills: activeCandidates,
    gearText: itemRaws.join('\n')
  })

  let primarySkill = activeCandidates.find(name => CARRY_PRIORITY_SKILLS.some(p => p.toLowerCase() === name.toLowerCase())) ||
    activeCandidates[0] ||
    arch.primarySkillEn

  return sanitizeMercenaryConfig({
    enabled: true,
    role: preferredRole || arch.defaultRole || 'carry',
    source: 'pob',
    archetypeId: arch.id,
    name: `${arch.nameZh}（已导入 PoB）`,
    buildTitle: sourceLabel,
    level,
    primarySkill,
    supportGems: supportCandidates.length ? supportCandidates.slice(0, 6) : [...arch.defaultSupports],
    auras,
    curses,
    gearIds,
    uniqueItemCount: uniqueCount || Math.max(gearIds.length, 3),
    customXml: raw,
    sourceLabel
  })
}

/**
 * Resolve support-mode injection payload (for applying support mercenary auras, curses,
 * and unique ally-buff gear into the player's PoB calculation).
 */
export function resolveMercenarySupportEffects(config = null) {
  const cfg = sanitizeMercenaryConfig(config)
  if (!cfg.enabled || cfg.role !== 'support') {
    return {
      enabled: false,
      auraSkills: [],
      curseSkills: [],
      allyModLines: [],
      configInputs: {}
    }
  }
  const auraSkills = []
  for (const auraId of cfg.auras) {
    const opt = MERCENARY_AURA_OPTIONS.find(a => a.id === auraId || a.nameEn === auraId)
    const gemName = opt?.gemName || opt?.nameEn || auraId
    if (gemName && !auraSkills.includes(gemName)) auraSkills.push(gemName)
  }
  const curseSkills = []
  for (const curseId of cfg.curses) {
    const opt = MERCENARY_CURSE_OPTIONS.find(c => c.id === curseId || c.nameEn === curseId)
    const gemName = opt?.nameEn || curseId
    if (gemName && !curseSkills.includes(gemName)) curseSkills.push(gemName)
  }

  const allyModLines = []
  const configInputs = {}
  for (const gearId of cfg.gearIds) {
    const gear = GEAR_BY_ID[gearId]
    if (!gear) continue
    for (const line of gear.allyModLines || []) {
      if (!allyModLines.includes(line)) allyModLines.push(line)
    }
    for (const cName of gear.curseSkills || []) {
      if (!curseSkills.includes(cName)) curseSkills.push(cName)
    }
    if (gear.configInputs && typeof gear.configInputs === 'object') {
      Object.assign(configInputs, gear.configInputs)
    }
  }

  return {
    enabled: auraSkills.length > 0 || curseSkills.length > 0 || allyModLines.length > 0 || Object.keys(configInputs).length > 0,
    auraSkills,
    curseSkills,
    allyModLines,
    configInputs,
    level: cfg.level
  }
}

function escapeXmlText(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Build a valid PoB Build XML representing the hired Mercenary (for Headless PoB Carry simulation).
 * - If user imported a full Mercenary PoB XML (`customXml`), use it directly as the base XML.
 * - Otherwise synthesize a clean, level-accurate PoB XML with the mercenary's archetype/warrant
 *   primary skill, linked supports, embedded or template weapon/gear, and innate mercenary scaling.
 */
export function buildMercenaryCompanionXml(config = null) {
  const cfg = sanitizeMercenaryConfig(config)
  if (!cfg.enabled) return ''
  const arch = getMercenaryArchetype(cfg.archetypeId)

  if (cfg.customXml && /<PathOfBuilding[\s>]/i.test(cfg.customXml)) {
    return cfg.customXml
  }

  const items = []
  const slotMap = new Map()
  let nextId = 1

  // Include embedded gear from <ItemSet title="Mercenary Gear"> if present
  for (const entry of cfg.embeddedItemRaws || []) {
    const slotMatch = entry.match(/^__SLOT__:([^\n]+)\n([\s\S]+)$/)
    if (slotMatch) {
      const slotName = slotMatch[1].trim()
      const rawItem = slotMatch[2].trim()
      const id = nextId++
      items.push({ id, raw: rawItem })
      slotMap.set(slotName, id)
    }
  }

  // Ensure Weapon 1 exists for attack archetypes
  if (!slotMap.has('Weapon 1') && arch.defaultWeaponRaw) {
    const id = nextId++
    items.push({ id, raw: arch.defaultWeaponRaw })
    slotMap.set('Weapon 1', id)
  }

  // Default Quiver for bow archetypes when no Weapon 2 is equipped
  if (!slotMap.has('Weapon 2') && arch.weaponType === 'Bow') {
    const id = nextId++
    items.push({
      id,
      raw: `Rarity: RARE
Mercenary Quiver
Broadhead Arrow Quiver
Item Level: 84
Implicits: 1
Adds 6 to 12 Physical Damage to Attacks with Bows
+80 to maximum Life
+35% to Global Critical Strike Multiplier
12% increased Attack Speed
+350 to Accuracy Rating`
    })
    slotMap.set('Weapon 2', id)
  }

  // Baseline mercenary armour + jewellery when no embedded gear was supplied
  if (!slotMap.has('Body Armour')) {
    const id = nextId++
    items.push({
      id,
      raw: `Rarity: RARE
Mercenary Vestment
Astral Plate
Item Level: 84
Implicits: 1
+12% to all Elemental Resistances
+110 to maximum Life
+35% to Fire Resistance
+35% to Cold Resistance
+35% to Lightning Resistance`
    })
    slotMap.set('Body Armour', id)
  }

  const modLines = [
    '+160 to Strength',
    '+160 to Dexterity',
    '+160 to Intelligence',
    '+75% to all Elemental Resistances',
    ...(arch.baseMercMods || [])
  ]
  for (const gearId of cfg.gearIds || []) {
    const gear = GEAR_BY_ID[gearId]
    if (gear?.carryModLines?.length) {
      modLines.push(...gear.carryModLines)
    }
  }

  const skillName = cfg.primarySkill || arch.primarySkillEn
  const supports = (cfg.supportGems && cfg.supportGems.length) ? cfg.supportGems : (arch.defaultSupports || [])
  const gemXml = [
    `<Gem enabled="true" enableGlobal1="true" enableGlobal2="true" level="20" quality="20" nameSpec="${escapeXmlText(skillName)}"/>`,
    ...supports.map(sup => `<Gem enabled="true" enableGlobal1="true" enableGlobal2="true" level="20" quality="20" nameSpec="${escapeXmlText(sup)}"/>`)
  ]

  // Include mercenary's own auras & curses inside its skill list
  const extraSkillGroups = []
  if ((cfg.auras || []).length) {
    const auraGems = cfg.auras.map(a => {
      const opt = MERCENARY_AURA_OPTIONS.find(o => o.id === a || o.nameEn === a)
      const gName = opt?.gemName || opt?.nameEn || a
      return `<Gem enabled="true" enableGlobal1="true" enableGlobal2="true" level="20" quality="0" nameSpec="${escapeXmlText(gName)}"/>`
    })
    extraSkillGroups.push(`<Skill enabled="true" includeInFullDPS="false" label="Mercenary Auras" mainActiveSkill="1">${auraGems.join('')}</Skill>`)
  }
  if ((cfg.curses || []).length) {
    const curseGems = cfg.curses.map(c => {
      const opt = MERCENARY_CURSE_OPTIONS.find(o => o.id === c || o.nameEn === c)
      const gName = opt?.nameEn || c
      return `<Gem enabled="true" enableGlobal1="true" enableGlobal2="true" level="20" quality="0" nameSpec="${escapeXmlText(gName)}"/>`
    })
    extraSkillGroups.push(`<Skill enabled="true" includeInFullDPS="false" label="Mercenary Curses" mainActiveSkill="1">${curseGems.join('')}</Skill>`)
  }

  const itemsXml = items.map(it => `<Item id="${it.id}">${escapeXmlText(it.raw)}</Item>`).join('\n\t\t')
  const slotsXml = [...slotMap.entries()].map(([slotName, id]) => `<Slot name="${escapeXmlText(slotName)}" itemId="${id}"/>`).join('\n\t\t\t')

  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
	<Build level="${cfg.level}" targetVersion="3_0" className="Scion" ascendClassName="None" mainSocketGroup="1" bandit="None" pantheonMajorGod="None" pantheonMinorGod="None"/>
	<Tree activeSpec="1">
		<Spec treeVersion="3_30" classId="0" ascendClassId="0" nodes="58833"/>
	</Tree>
	<Items activeItemSet="1">
		${itemsXml}
		<ItemSet id="1" title="Mercenary">
			${slotsXml}
		</ItemSet>
	</Items>
	<Skills activeSkillSet="1">
		<SkillSet id="1">
			<Skill enabled="true" includeInFullDPS="true" label="Mercenary Main" mainActiveSkill="1" mainActiveSkillCalcs="1">
				${gemXml.join('\n\t\t\t\t')}
			</Skill>
			${extraSkillGroups.join('\n\t\t\t')}
		</SkillSet>
	</Skills>
	<Config activeConfigSet="1">
		<ConfigSet id="1" title="Default">
			<CustomModifierBlock enabled="true" title="Mercenary Innate">
				${escapeXmlText(modLines.join('\n'))}
			</CustomModifierBlock>
		</ConfigSet>
	</Config>
	<Party ShowAdvanceTools="false" append="false" destination="All"/>
</PathOfBuilding>`
}

/**
 * Prepare the Lua-facing payload for mercenaryConfig (attached alongside minionConfig).
 */
export function toLuaMercenaryConfig(config = null) {
  const cfg = sanitizeMercenaryConfig(config)
  if (!cfg.enabled) {
    return { enabled: false, role: cfg.role }
  }
  const arch = getMercenaryArchetype(cfg.archetypeId)
  if (cfg.role === 'support') {
    const support = resolveMercenarySupportEffects(cfg)
    return {
      enabled: true,
      role: 'support',
      name: cfg.name,
      archetypeId: cfg.archetypeId,
      level: cfg.level,
      support
    }
  }
  return {
    enabled: true,
    role: 'carry',
    name: cfg.name,
    archetypeId: cfg.archetypeId,
    archetypeNameZh: arch.nameZh,
    damageStyle: arch.damageStyle,
    level: cfg.level,
    primarySkill: cfg.primarySkill,
    overlapMultiplier: Number(arch.overlapMultiplier) || 1.0,
    uniqueItemCount: cfg.uniqueItemCount,
    gearIds: cfg.gearIds,
    auras: cfg.auras,
    curses: cfg.curses,
    companionXml: buildMercenaryCompanionXml(cfg)
  }
}

/**
 * Detect whether a player build snapshot exhibits Luminary / Mercenary Carry characteristics.
 */
export function detectMercenaryBuildProfile(snapshot = null, mercenaryConfig = null) {
  const summary = snapshot?.summary || {}
  const metrics = snapshot?.metrics || {}
  const skills = snapshot?.skills || []
  const passives = snapshot?.allocatedPassives || []
  const cfg = sanitizeMercenaryConfig(mercenaryConfig)

  const ascendLower = String(summary.ascendClassName || '').trim().toLowerCase()
  const isLuminary = ascendLower === 'luminary'

  const rawLum = snapshot?.luminaryNodes && typeof snapshot.luminaryNodes === 'object'
    ? snapshot.luminaryNodes
    : null
  const luminaryNodes = {
    nobleBlood: Boolean(rawLum?.nobleBlood),
    oathOfFealty: Boolean(rawLum?.oathOfFealty),
    goldenGlory: Boolean(rawLum?.goldenGlory),
    bestowedKnighthood: Boolean(rawLum?.bestowedKnighthood),
    legendaryArms: Boolean(rawLum?.legendaryArms),
    loyalBodyguard: Boolean(rawLum?.loyalBodyguard),
    mercenaryDamageSmallCount: Number(rawLum?.mercenaryDamageSmallCount ?? rawLum?.mercDamageSmallCount ?? 0) || 0,
    mercenaryLifeSmallCount: Number(rawLum?.mercenaryLifeSmallCount ?? rawLum?.mercLifeSmallCount ?? 0) || 0
  }
  const ascendancyPassives = Array.isArray(snapshot?.allocatedAscendancyPassives)
    ? snapshot.allocatedAscendancyPassives
    : []
  let scannedDamageSmall = 0
  let scannedLifeSmall = 0
  for (const p of [...ascendancyPassives, ...passives]) {
    const n = String(p?.name || '').trim().toLowerCase()
    const statsJoined = (p?.stats || []).join(' ').toLowerCase()
    if (n === 'noble blood' || /hire a mercenary permanently/.test(statsJoined)) luminaryNodes.nobleBlood = true
    if (n === 'oath of fealty' || /if your linked mercenary dies/.test(statsJoined)) luminaryNodes.oathOfFealty = true
    if (n === 'golden glory' || /light radius also apply to effect of.*link skill buffs on your mercenary/.test(statsJoined)) luminaryNodes.goldenGlory = true
    if (n === 'bestowed knighthood' || /your mercenary has 50% increased effect of non-curse auras/.test(statsJoined)) luminaryNodes.bestowedKnighthood = true
    if (n === 'legendary arms' || /your mercenary and their minions deal 8% more damage/.test(statsJoined)) luminaryNodes.legendaryArms = true
    if (n === 'loyal bodyguard' || /taken from your mercenary's life before you/.test(statsJoined)) luminaryNodes.loyalBodyguard = true
    if (/your mercenary and their minions deal 15% increased damage/.test(statsJoined)) scannedDamageSmall += 1
    if (/your mercenary and their minions have 15% increased maximum life/.test(statsJoined)) scannedLifeSmall += 1
  }
  luminaryNodes.mercenaryDamageSmallCount = Math.max(luminaryNodes.mercenaryDamageSmallCount, scannedDamageSmall)
  luminaryNodes.mercenaryLifeSmallCount = Math.max(luminaryNodes.mercenaryLifeSmallCount, scannedLifeSmall)

  const activeLinks = []
  const activeOffensiveAuras = []
  for (const grp of skills) {
    if (!grp || grp.enabled === false || grp.slotEnabled === false) continue
    if (/^Advisor\s/i.test(String(grp.label || ''))) continue
    for (const gem of grp.gems || []) {
      if (!gem || gem.enabled === false || gem.isSupport) continue
      const gName = String(gem.name || '').trim()
      if (/^(?:Flame|Destructive|Intuitive|Protective|Soul|Vampiric)\s+Link$/i.test(gName)) {
        if (!activeLinks.includes(gName)) activeLinks.push(gName)
      }
      if (/^(?:Vaal\s+)?(?:Anger|Wrath|Hatred|Haste|Precision|Zealotry|Malevolence|Pride|Smite)$/i.test(gName)) {
        if (!activeOffensiveAuras.includes(gName)) activeOffensiveAuras.push(gName)
      }
    }
  }

  const hasOffensiveLink = activeLinks.some(l => /^(?:Flame|Destructive|Intuitive)\s+Link$/i.test(l))
  const nonMercPrimaryDps = metrics.activeDpsField !== 'MercenaryDPS' ? Number(metrics.primaryDps ?? 0) : 0
  const rawPlayerDps = Math.max(
    Number(metrics.playerRawDps ?? metrics.combinedDps ?? 0),
    Number(metrics.fullDps ?? 0),
    nonMercPrimaryDps,
    Number(metrics.totalDps ?? 0),
    Number(metrics.totalDotDps ?? 0)
  )
  const rawMinionDps = Number(metrics.minionTotalDps ?? metrics.minionDps ?? 0)
  const playerSelfDps = Math.max(rawPlayerDps, rawMinionDps)
  const isPlayerLowSelfDps = playerSelfDps < 50_000

  const isMercenaryConfigured = cfg.enabled
  const isCarryConfigured = cfg.enabled && cfg.role === 'carry'
  const isSupportConfigured = cfg.enabled && cfg.role === 'support'

  const isMercenaryCarryArchetype = Boolean(
    isCarryConfigured ||
    (!isSupportConfigured && isPlayerLowSelfDps && (isLuminary || hasOffensiveLink))
  )

  return {
    isLuminary,
    luminaryNodes,
    activeLinks,
    hasOffensiveLink,
    activeOffensiveAuras,
    playerSelfDps,
    isPlayerLowSelfDps,
    isMercenaryConfigured,
    isCarryConfigured,
    isSupportConfigured,
    isMercenaryCarryArchetype,
    needsMercenaryConfig: isMercenaryCarryArchetype && !isMercenaryConfigured,
    mercenaryRole: isMercenaryConfigured ? cfg.role : (isMercenaryCarryArchetype ? 'carry' : null),
    mercenaryName: isMercenaryConfigured ? cfg.name : '',
    mercenarySkill: isMercenaryConfigured ? cfg.primarySkill : ''
  }
}
