import { sha256Hex } from '../../../shared/pureSha256.js'

// PoE 官方 3.30.0 `stat_descriptions.csd`（12 组）与 `map_stat_descriptions.csd`（1 组，
// 另一组 map_unstable_breach_spawns_boss 已由 stat_descriptions.csd 导出）存在同名 stat ID
// 的重复 description 块。PoE 客户端按“后定义覆盖先定义（last-wins）”生效，但历史导出的
// ready.json 在解析重名块时会将重复 ID 整组跳过，导致这些官方原版词缀在查价/汉化还原时
// 落入 unmatched_cn_line（如腰带腐化基底 base_cannot_gain_bleeding 的官繁「流血對你沒有影響」）。
// 仅当已加载词库包含对应 CSD 表且缺失该 stat ID 时按官方 last-wins 条目补全；
// 若新版 ready.json 或客户端词典已原生包含该 (table, id)，则完全以资源内条目为准。
const OFFICIAL_DUPLICATE_CSD_SPECS = [
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'base_cannot_gain_bleeding',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: [],
        en: 'Bleeding cannot be inflicted on you',
        tw: '流血對你沒有影響',
        cn: '免疫流血'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'cannot_be_poisoned',
    variants: [
      {
        condition: '1|#',
        handlers: '',
        placeholders: [],
        en: 'Cannot be Poisoned',
        tw: '不會中毒',
        cn: '不会中毒'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'offering_spells_effect_+%',
    variants: [
      {
        condition: '1|#',
        handlers: '',
        placeholders: ['%', '{0}'],
        en: '{0}% increased effect of Offerings',
        tw: '增加 {0}% 奉獻效果',
        cn: '奉献效果提高 {0}%'
      },
      {
        condition: '#|-1',
        handlers: 'negate 1',
        placeholders: ['%', '{0}'],
        en: '{0}% reduced effect of Offerings',
        tw: '減少 {0}% 奉獻效果',
        cn: '奉献效果降低 {0}%'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'all_damage_can_freeze',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: [],
        en: 'All Damage can Freeze',
        tw: '所有傷害可以造成冰凍',
        cn: '所有伤害均可冻结'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'all_damage_can_ignite',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: [],
        en: 'All Damage can Ignite',
        tw: '所有傷害可以造成點燃',
        cn: '所有伤害均可点燃'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'all_damage_can_shock',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: [],
        en: 'All Damage can Shock',
        tw: '所有傷害可以造成感電',
        cn: '所有伤害均可感电'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'base_minion_dot_multiplier_+',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: ['%', '{0:+d}'],
        en: 'Minions have {0:+d}% to Damage over Time Multiplier',
        tw: '召喚物擁有{0:+d}%持續傷害加成',
        cn: '召唤生物的持续伤害加成 {0:+d}%'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'lightning_damage_can_ignite',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: [],
        en: 'Your Lightning Damage can Ignite',
        tw: '你的閃電傷害可以點燃',
        cn: '你的闪电伤害可以造成点燃'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'map_breach_monster_quantity_+%',
    variants: [
      {
        condition: '1|#',
        handlers: '',
        placeholders: ['%', '{0}'],
        en: 'Breach Monsters in Area have {0}% increased Pack Size',
        tw: '區域內的裂痕怪物增加{0}%怪物群大小',
        cn: '区域内的裂隙怪物群规模提高 {0}%'
      },
      {
        condition: '#|-1',
        handlers: 'negate 1',
        placeholders: ['%', '{0}'],
        en: 'Breach Monsters in Area have {0}% reduced Pack Size',
        tw: '區域內的裂痕怪物減少{0}%怪物群大小',
        cn: '区域内的裂隙怪物群规模降低 {0}%'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'map_player_shrine_buff_effect_on_self_+%',
    variants: [
      {
        condition: '1|#',
        handlers: '',
        placeholders: ['%', '{0}'],
        en: '{0}% increased Effect of Shrine Buffs on Players',
        tw: '增加 {0}% 玩家身上神殿增益的效果',
        cn: '玩家身上的神龛增益效果增强{0}%'
      },
      {
        condition: '#|-1',
        handlers: 'negate 1',
        placeholders: ['%', '{0}'],
        en: '{0}% reduced Effect of Shrine Buffs on Players',
        tw: '減少 {0}% 玩家身上神殿增益的效果',
        cn: '玩家身上的神龛增益效果减弱{0}%'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'splitting_steel_area_of_effect_+%',
    variants: [
      {
        condition: '1|#',
        handlers: '',
        placeholders: ['%', '{0}'],
        en: 'Splitting Steel has {0}% increased Area of Effect',
        tw: '鋼之裂化增加 {0}% 範圍效果',
        cn: '分裂钢刃的效果区域扩大 {0}%'
      },
      {
        condition: '#|-1',
        handlers: 'negate 1',
        placeholders: ['%', '{0}'],
        en: 'Splitting Steel has {0}% reduced Area of Effect',
        tw: '鋼之裂化減少 {0}% 範圍效果',
        cn: '分裂钢刃的效果区域缩小 {0}%'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'your_ailments_deal_damage_faster_%_while_affected_by_malevolence',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: ['%', '{0}'],
        en: 'Damaging Ailments you inflict deal Damage {0}% [DamageFaster|Faster] while affected by Malevolence',
        tw: '被惡意影響時，你造成的傷害型異常狀態所造成的傷害加速 {0}%',
        cn: '受怨毒光环影响时，你造成的伤害类异常状态的伤害生效速度加快 {0}%'
      }
    ]
  },
  {
    table: 'metadata/statdescriptions/map_stat_descriptions.csd',
    id: 'map_player_quantity_does_not_apply',
    variants: [
      {
        condition: '#',
        handlers: '',
        placeholders: [],
        en: 'Player Modifiers to Item Quantity do not apply in Area',
        tw: '針對物品數量的玩家詞綴無法套用於區域',
        cn: '玩家的物品数量词缀在区域内无效'
      }
    ]
  }
]

export function normalizeStatTableBasename(table) {
  return String(table || '').replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').toLowerCase()
}

export const OFFICIAL_DUPLICATE_CSD_STAT_GROUPS = Object.freeze(
  OFFICIAL_DUPLICATE_CSD_SPECS.map((spec) => {
    const tableBasename = normalizeStatTableBasename(spec.table)
    const statsShape = Object.freeze({
      ids: Object.freeze([spec.id]),
      variants: Object.freeze(
        spec.variants.map((variant) => Object.freeze({
          condition: variant.condition,
          handlers: variant.handlers,
          placeholders: Object.freeze([...variant.placeholders])
        }))
      )
    })
    const entries = Object.freeze(
      spec.variants.map((variant, index) => Object.freeze({
        kind: 'stat',
        table: spec.table,
        id: spec.id,
        field: `variant:${index}`,
        en: variant.en,
        cn: variant.cn,
        tw: variant.tw,
        sourceHash: sha256Hex(variant.en),
        stats: statsShape
      }))
    )
    return Object.freeze({
      tableBasename,
      id: spec.id,
      key: `${tableBasename}\0${spec.id}`,
      entries
    })
  })
)
