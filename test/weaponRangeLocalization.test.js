import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const catalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)

const sha = (value) => createHash('sha256').update(value).digest('hex')
const dat = (table, id, field, en, tw, cn = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  ...(tw ? { tw } : {}),
  ...(cn ? { cn } : {}),
  sourceHash: sha(en)
})
const stat = (id, en, cn, tw = cn) => ({
  kind: 'stat',
  table: 'stat_descriptions.csd',
  id,
  field: 'Text',
  en,
  cn,
  tw,
  sourceHash: sha(en)
})

const FIXTURE_ENTRIES = [
  dat('itemclasses', 'TwoHandSword', 'Name', 'Two Hand Swords', '雙手劍', '双手剑'),
  dat('baseitemtypes', 'Metadata/Items/Weapons/TwoHandWeapons/TwoHandSwords/TwoHandSword17', 'Name', 'Vaal Greatsword', '瓦爾巨劍', '瓦尔巨剑'),
  dat('clientstrings', 'ItemDisplayWeaponRange1', 'Text', 'Weapon Range: {0} metre', '武器距離: {0} 米', '武器范围：{0} 米'),
  dat('clientstrings', 'ItemDisplayWeaponRange', 'Text', 'Weapon Range: {0} metres', '武器距離: {0} 米', '武器范围：{0} 米'),
  stat('local_physical_damage_+%', '{0}% increased Physical Damage', '物理伤害提高 {0}%', '增加 {0}% 物理傷害'),
  stat('additional_strength', '+{0} to Strength', '+{0} 力量', '+{0} 力量')
]

function buildCnSwordClip(rangeLine, { includeItemLevel = true } = {}) {
  return [
    '物品类别: 双手剑',
    '稀 有 度: 稀有',
    '毁灭之刃',
    '瓦尔巨剑',
    '--------',
    '双手剑',
    '物理伤害: 200-400 (augmented)',
    '攻击暴击率: 5.00%',
    '每秒攻击次数: 1.35',
    rangeLine,
    '--------',
    '需求:',
    '等级: 67',
    '力量: 119',
    '敏捷: 122',
    '--------',
    '插槽: R-R-G ',
    ...(includeItemLevel ? ['--------', '物品等级: 84'] : []),
    '--------',
    '物理伤害提高 100%',
    '+30 力量'
  ].join('\n')
}

function createIntlService(entries = FIXTURE_ENTRIES) {
  const unmatchedReports = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'test-weapon-range-v1',
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async () => ({ id: 'test-search', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    }
  })
  service.runtime.enabled = true
  return { service, unmatchedReports }
}

test('线上回归 unmatched_cn_line:81094e45：Weapon Range 中英/繁简混排与前置 (augmented)/(增幅) 全部正确归一且零未匹配', () => {
  const dictionary = createLocalizationDictionary(FIXTURE_ENTRIES)
  const cases = [
    ['Weapon Range: 1.5 (augmented) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['Weapon Range: 1 (augmented) 米', 'Weapon Range: 1 (augmented) metre'],
    ['Weapon Range: 1.3 米', 'Weapon Range: 1.3 metres'],
    ['Weapon Range: 1.5 米 (augmented)', 'Weapon Range: 1.5 metres (augmented)'],
    ['Weapon Range: 1.5 (增幅) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['Weapon Range: 1.5（增幅）米', 'Weapon Range: 1.5 (augmented) metres'],
    ['Weapon Range: 1.5 (augmented) 公尺', 'Weapon Range: 1.5 (augmented) metres'],
    ['Weapon Range: 1.5 公尺', 'Weapon Range: 1.5 metres'],
    ['Weapon Range: 1.5 公尺 (augmented)', 'Weapon Range: 1.5 metres (augmented)'],
    ['Weapon Range：1.5 (augmented) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['武器范围: 1.5 (augmented) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['武器范围：1.5 (augmented) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['武器范围: 1.5 (增幅) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['武器范围: 1.5 米 (augmented)', 'Weapon Range: 1.5 metres (augmented)'],
    ['武器範圍: 1.5 (augmented) 公尺', 'Weapon Range: 1.5 (augmented) metres'],
    ['武器距离: 1.5 (augmented) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['武器距離: 1.5 (augmented) 公尺', 'Weapon Range: 1.5 (augmented) metres'],
    ['攻击距离: 1.5 (augmented) 米', 'Weapon Range: 1.5 (augmented) metres'],
    ['攻擊距離: 1.5 (augmented) 公尺', 'Weapon Range: 1.5 (augmented) metres'],
    ['Weapon Range: 1.5 (augmented) metres', 'Weapon Range: 1.5 (augmented) metres'],
    ['Weapon Range: 1.5 metres (augmented)', 'Weapon Range: 1.5 metres (augmented)']
  ]

  for (const [inputRange, expectedRange] of cases) {
    const resolved = dictionary.resolve(buildCnSwordClip(inputRange), { allowUnresolvedModifiers: true })
    assert.equal(resolved.unresolvedModifierLines, undefined, `${inputRange} 不应触发未匹配词缀行`)
    assert.ok(
      resolved.text.split('\n').includes(expectedRange),
      `${inputRange} 应归一为 ${expectedRange}，实际输出：\n${resolved.text}`
    )
  }

  // 英文头部 + 混排中文单位同样完整还原且不留中文
  const mixedEnClip = [
    'Item Class: Two Hand Swords',
    'Rarity: Rare',
    'Doom Edge',
    'Vaal Greatsword',
    '--------',
    'Two Handed Sword',
    'Physical Damage: 200-400 (augmented)',
    'Critical Strike Chance: 5.00%',
    'Attacks per Second: 1.35',
    'Weapon Range: 1.5 (augmented) 米',
    '--------',
    'Item Level: 84',
    '--------',
    '100% increased Physical Damage',
    '+30 to Strength'
  ].join('\n')
  const mixedResolved = dictionary.resolve(mixedEnClip, { allowUnresolvedModifiers: true })
  assert.equal(mixedResolved.unresolvedModifierLines, undefined)
  assert.ok(mixedResolved.text.split('\n').includes('Weapon Range: 1.5 (augmented) metres'))
})

test('parseItemInfo 兜底：无物品等级行时各类 Weapon Range/武器范围/攻击距离 属性行也不误收为显式词缀', () => {
  const variants = [
    'Weapon Range: 1.5 (augmented) 米',
    'Weapon Range: 1.5 (augmented) 公尺',
    '武器范围：1.5 (augmented) 米',
    '武器範圍: 1.5 (augmented) 公尺',
    '武器距离: 1.5 (augmented) 米',
    '武器距離: 1.5 (augmented) 公尺',
    '攻击距离: 1.5 (augmented) 米',
    '攻擊距離: 1.5 (augmented) 公尺'
  ]
  for (const rangeLine of variants) {
    const parsed = parseItemInfo(buildCnSwordClip(rangeLine, { includeItemLevel: false }))
    assert.equal(
      parsed.explicitMods.some((mod) => /Weapon Range|武器范围|武器範圍|武器距离|武器距離|攻击距离|攻擊距離/.test(mod)),
      false,
      `${rangeLine} 不应被误判为显式词缀`
    )
    assert.ok(parsed.explicitMods.includes('物理伤害提高 100%'))
    assert.ok(parsed.explicitMods.includes('+30 力量'))
  }
})

test('沙箱规则引擎回归：Weapon Range 混排与增幅单位修复随 analysisRules 热更包生效', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const dictionary = sandbox.createLocalizationDictionary(FIXTURE_ENTRIES)
  const resolved = dictionary.resolve(buildCnSwordClip('Weapon Range: 1.5 (augmented) 米'), {
    allowUnresolvedModifiers: true
  })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.ok(resolved.text.split('\n').includes('Weapon Range: 1.5 (augmented) metres'))

  const parsed = sandbox.parseItemInfo(buildCnSwordClip('攻击距离: 1.5 (augmented) 米', { includeItemLevel: false }))
  assert.equal(parsed.explicitMods.some((mod) => /攻击距离/.test(mod)), false)
  assert.ok(parsed.explicitMods.includes('物理伤害提高 100%'))
})

test('真实 ready.json 回归：双手剑 Weapon Range 混排与繁简增幅样本在真实国际服词库下零未匹配且无 unknownStats', (t) => {
  const storageRoot = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'),
    '流放助手/servers/international/localization'
  )
  if (!existsSync(path.join(storageRoot, 'ready.json'))) {
    t.skip(`本机未安装签名 ready.json（${storageRoot}），跳过真实现场校验`)
    return
  }
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKeyFile: path.resolve('electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')
  const { service, unmatchedReports } = createIntlService(bundle.entries)

  for (const rangeLine of [
    'Weapon Range: 1.5 (augmented) 米',
    'Weapon Range: 1.3 米',
    '武器范围：1.5 (augmented) 米',
    '武器距離: 1.5 (augmented) 公尺',
    '攻击距离: 1.5 (augmented) 米',
    '攻擊距離: 1.5 (augmented) 公尺'
  ]) {
    unmatchedReports.length = 0
    const model = service.parse(buildCnSwordClip(rangeLine), { initialSelection: 'none' })
    assert.equal(model.identity.type, 'Vaal Greatsword')
    assert.deepEqual(model.unknownStats, [], `${rangeLine} 不应产生 unknownStats`)
    assert.equal(unmatchedReports.length, 0, `${rangeLine} 不应上报 unmatched_cn_line`)
  }
})
