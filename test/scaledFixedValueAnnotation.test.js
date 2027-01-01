import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripDetailedNumericAnnotation } from '../shared/itemModifierText.js'
import { statNumber } from '../electron/modules/localization/statVariants.js'
import { canonicalOrderSkeleton, statSkeleton } from '../electron/modules/localization/approximateStat.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { matchMapTerm } from '../electron/modules/item/matcher.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { evaluatePatchInspection } from '../electron/modules/affixPatch/evaluator.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const hash = (value) => createHash('sha256').update(String(value)).digest('hex')
const dat = (table, id, field, en, cn, tw = cn) => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en)
})
const statEntry = (id, en, cn, placeholders = ['{0}'], tw = cn) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: hash(en),
  stats: {
    ids: [id],
    variants: [{ condition: '#', handlers: '', placeholders }]
  }
})

const [{ catalog: intlCatalog }, { catalog: cnCatalog }] = await Promise.all([
  loadTradeCatalog('electron/modules/priceCheck/catalog.international.json'),
  loadTradeCatalog('electron/modules/priceCheck/catalog.json')
])

const baseReportedEntries = JSON.parse(
  readFileSync('test/fixtures/price-check-reported-items-entries.json', 'utf8')
)

test('stripDetailedNumericAnnotation & statNumber 支持缩放固定值单数基值标注且不误伤独立括号数字', () => {
  assert.equal(stripDetailedNumericAnnotation('攻击技能的效果区域扩大 24(20)%'), '攻击技能的效果区域扩大 24%')
  assert.equal(
    stripDetailedNumericAnnotation('获得等同武器物理伤害 784(700)% 的随机一种额外火焰，冰霜，或者闪电伤害'),
    '获得等同武器物理伤害 784% 的随机一种额外火焰，冰霜，或者闪电伤害'
  )
  assert.equal(stripDetailedNumericAnnotation('+12(+10)% 所有元素抗性'), '+12% 所有元素抗性')
  assert.equal(stripDetailedNumericAnnotation('-24(-20)% 冰霜抗性'), '-24% 冰霜抗性')
  assert.equal(stripDetailedNumericAnnotation('攻击技能的效果区域扩大 24（20）%'), '攻击技能的效果区域扩大 24%')
  assert.equal(stripDetailedNumericAnnotation('该装备附加 24(20) - 48(40) 基础火焰伤害'), '该装备附加 24 - 48 基础火焰伤害')
  assert.equal(stripDetailedNumericAnnotation('法术伤害提高 18(15-20)%'), '法术伤害提高 18%')
  // 独立括号数字不得误删
  assert.equal(stripDetailedNumericAnnotation('Map (Tier 16)'), 'Map (Tier 16)')
  assert.equal(stripDetailedNumericAnnotation('每 1 点力量 (20)'), '每 1 点力量 (20)')
  assert.equal(stripDetailedNumericAnnotation('召唤生物 (2)'), '召唤生物 (2)')

  assert.equal(statNumber('24(20)'), 24)
  assert.equal(statNumber('784(700)'), 784)
  assert.equal(statNumber('+12(+10)'), 12)
  assert.equal(statNumber('+12(10)'), 12)
  assert.equal(statNumber('-24(-20)'), -24)
  assert.equal(statNumber('1.2(1)'), 1.2)
  assert.equal(statNumber('18(15-20)'), 18)
  assert.equal(statNumber('24(abc)'), null)
  assert.equal(statNumber('24()'), null)
  assert.equal(statNumber('24(20-)'), null)
})

test('国际服汉化查价：虚空之剑 Ctrl+Alt+C 缩放固定值 24(20)% 与 784(700)% 精准还原并匹配官方过滤项', async () => {
  const entries = [
    ...baseReportedEntries,
    dat('itemclasses', 'TwoHandSword', 'Name', 'Two Hand Swords', '双手剑', '雙手劍'),
    dat('words', 'UniqueNameVoidforge', 'Text', 'Voidforge', '虚空之剑', '虛空之劍'),
    dat('baseitemtypes', 'Metadata/Items/Weapons/TwoHandWeapons/TwoHandSwords/TwoHandSword19', 'Name', 'Infernal Sword', '狱炎重剑', '獄炎重劍'),
    statEntry(
      'attack_area_of_effect_+%',
      '{0}% increased Area of Effect for Attacks',
      '攻击技能的效果区域扩大 {0}%',
      ['%', '{0}']
    ),
    statEntry(
      'weapon_physical_damage_%_to_add_as_random_element',
      'Gain {0}% of Weapon Physical Damage as Extra Damage of a random Element',
      '获得等同武器物理伤害 {0}% 的随机一种额外火焰，冰霜，或者闪电伤害',
      ['%', '{0}']
    ),
    statEntry(
      'local_attack_speed_+%',
      '{0}% increased Attack Speed',
      '攻击速度加快 {0}%',
      ['%', '{0}']
    )
  ]

  const requests = []
  const unmatchedReports = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => entries,
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        requests.push({ league, query })
        return { id: 'voidforge-scaled', total: 0, result: [] }
      },
      async fetch() {
        return { result: [] }
      }
    }
  })
  service.runtime.enabled = true

  const voidforgeCn = [
    '物品类别: 双手剑',
    '稀 有 度: 传奇',
    '虚空之剑',
    '狱炎重剑',
    '--------',
    '双手剑',
    '品质: +20% (augmented)',
    '物理伤害: 74-154 (augmented)',
    '攻击暴击率: 5.00%',
    '每秒攻击次数: 1.46 (augmented)',
    '--------',
    '需求:',
    '等级: 67',
    '力量: 113',
    '敏捷: 113',
    '--------',
    '插槽: R-R-R-G-G-B',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 传奇属性— 攻击,速度 }',
    '攻击速度加快 8(5-8)%',
    '{ 传奇属性— 攻击 }',
    '攻击技能的效果区域扩大 24(20)%',
    '{ 传奇属性— 伤害,物理,元素 }',
    '获得等同武器物理伤害 784(700)% 的随机一种额外火焰，冰霜，或者闪电伤害'
  ].join('\n')

  const result = await service.check({
    text: voidforgeCn,
    league: 'Mirage',
    options: { initialSelection: 'all' }
  })

  assert.equal(result.model.identity.name, 'Voidforge')
  assert.equal(result.model.identity.type, 'Infernal Sword')
  assert.deepEqual(result.model.unknownStats, [])

  const aoe = result.model.stats.find((s) => s.text === '24% increased Area of Effect for Attacks')
  assert.ok(aoe, '应匹配 24% increased Area of Effect for Attacks')
  assert.deepEqual(aoe.values, [24])
  assert.equal(aoe.displayText, '攻击技能的效果区域扩大 24(20)%')

  const extra = result.model.stats.find((s) => s.text === 'Gain 784% of Weapon Physical Damage as Extra Damage of a random Element')
  assert.ok(extra, '应匹配 Gain 784% of Weapon Physical Damage as Extra Damage of a random Element')
  assert.deepEqual(extra.values, [784])
  assert.equal(extra.displayText, '获得等同武器物理伤害 784(700)% 的随机一种额外火焰，冰霜，或者闪电伤害')
  assert.deepEqual(unmatchedReports, [])
  assert.equal(requests.length, 1)
})

test('沙箱规则引擎回归：虚空之剑 24(20)% 与 784(700)% 随 analysisRules 云端规则包端到端生效', async () => {
  const entries = [
    ...baseReportedEntries,
    dat('itemclasses', 'TwoHandSword', 'Name', 'Two Hand Swords', '双手剑', '雙手劍'),
    dat('words', 'UniqueNameVoidforge', 'Text', 'Voidforge', '虚空之剑', '虛空之劍'),
    dat('baseitemtypes', 'Metadata/Items/Weapons/TwoHandWeapons/TwoHandSwords/TwoHandSword19', 'Name', 'Infernal Sword', '狱炎重剑', '獄炎重劍'),
    statEntry(
      'attack_area_of_effect_+%',
      '{0}% increased Area of Effect for Attacks',
      '攻击技能的效果区域扩大 {0}%',
      ['%', '{0}']
    ),
    statEntry(
      'weapon_physical_damage_%_to_add_as_random_element',
      'Gain {0}% of Weapon Physical Damage as Extra Damage of a random Element',
      '获得等同武器物理伤害 {0}% 的随机一种额外火焰，冰霜，或者闪电伤害',
      ['%', '{0}']
    )
  ]
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const dict = sandbox.createLocalizationDictionary(entries)
  const raw = [
    '物品类别: 双手剑',
    '稀 有 度: 传奇',
    '虚空之剑',
    '狱炎重剑',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 传奇属性— 攻击 }',
    '攻击技能的效果区域扩大 24(20)%',
    '{ 传奇属性— 伤害,物理,元素 }',
    '获得等同武器物理伤害 784(700)% 的随机一种额外火焰，冰霜，或者闪电伤害'
  ].join('\n')
  const resolved = dict.resolve(raw, { normalizeStatSigns: true, catalog: intlCatalog, allowUnresolvedModifiers: true })
  assert.deepEqual(resolved.unresolvedModifierLines || [], [])
  const parsed = sandbox.parseItemInfo(resolved.text)
  const model = sandbox.applyOriginalModifierText(
    sandbox.createPriceCheckModel(parsed, intlCatalog, { initialSelection: 'all' }),
    resolved.lineMappings
  )
  assert.deepEqual(model.unknownStats, [])
  assert.deepEqual(model.stats.map((s) => s.values), [[24], [784]])
  assert.equal(model.stats[0].displayText, '攻击技能的效果区域扩大 24(20)%')
  assert.equal(model.stats[1].displayText, '获得等同武器物理伤害 784(700)% 的随机一种额外火焰，冰霜，或者闪电伤害')
})

test('国服与英文原版解析：Ctrl+Alt+C 缩放固定值 24(20)% / 784(700)% 正确清洗并匹配查价模型', () => {
  const cnText = [
    '物品类别: 双手剑',
    '稀 有 度: 传奇',
    '虚空之剑',
    '狱炎重剑',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 传奇属性— 攻击 }',
    '攻击技能的效果区域扩大 24(20)%',
    '{ 传奇属性— 伤害,物理,元素 }',
    '获得等同武器物理伤害 784(700)% 的随机一种额外火焰，冰霜，或者闪电伤害'
  ].join('\n')

  const parsedCn = parseItemInfo(cnText)
  assert.deepEqual(parsedCn.modifiers.map((m) => m.text), [
    '攻击技能的效果区域扩大 24%',
    '获得等同武器物理伤害 784% 的随机一种额外火焰，冰霜，或者闪电伤害'
  ])
  const cnModel = createPriceCheckModel(parsedCn, cnCatalog, { initialSelection: 'all' })
  assert.deepEqual(cnModel.unknownStats, [])
  assert.equal(cnModel.stats.length, 2)
  assert.deepEqual(cnModel.stats.map((s) => s.values), [[24], [784]])

  const enText = [
    'Item Class: Two Hand Swords',
    'Rarity: Unique',
    'Voidforge',
    'Infernal Sword',
    '--------',
    'Item Level: 86',
    '--------',
    '{ Unique Modifier — Attack }',
    '24(20)% increased Area of Effect for Attacks',
    '{ Unique Modifier — Damage, Physical, Elemental }',
    'Gain 784(700)% of Weapon Physical Damage as Extra Damage of a random Element'
  ].join('\n')

  const parsedEn = parseItemInfo(enText)
  assert.deepEqual(parsedEn.modifiers.map((m) => m.text), [
    '24% increased Area of Effect for Attacks',
    'Gain 784% of Weapon Physical Damage as Extra Damage of a random Element'
  ])
  const enModel = createPriceCheckModel(parsedEn, intlCatalog, { initialSelection: 'all' })
  assert.deepEqual(enModel.unknownStats, [])
  assert.equal(enModel.stats.length, 2)
  assert.deepEqual(enModel.stats.map((s) => s.values), [[24], [784]])
})

test('approximateStat、matcher 与 affixPatch evaluator 对 value(base) 保持一致', () => {
  assert.equal(statSkeleton('攻击技能的效果区域扩大 24(20)%'), statSkeleton('攻击技能的效果区域扩大 #%'))
  assert.equal(canonicalOrderSkeleton('物理伤害提高 24(20)%'), canonicalOrderSkeleton('物理伤害提高 #%'))
  assert.equal(matchMapTerm('玩家的最大所有抗性 -12(-10)%', '玩家的最大所有抗性 -#%'), true)

  const inspection = evaluatePatchInspection({
    csdSamples: [{
      file: 'stat_descriptions.csd',
      statIds: ['attack_area_of_effect_+%'],
      en: '{0}% increased Area of Effect for Attacks',
      cnRaw: '攻击技能的效果区域扩大 24(20)%'
    }]
  }, { serverMode: 'cn', catalog: cnCatalog })
  assert.equal(inspection.status, 'ready')
  assert.deepEqual(inspection.issueFlags, [])
})
