import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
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
const stat = (id, en, tw, cn = tw) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  tw,
  cn,
  stats: { ids: [id], variants: [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }] },
  sourceHash: sha(en)
})

const FIXTURE_ENTRIES = [
  dat('itemclasses', 'Shield', 'Name', 'Shields', '盾牌', '盾牌'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Shields/ShieldInt16', 'Name', 'Titanium Spirit Shield', '巨人魔盾', '巨人魔盾'),
  stat('additional_spell_block_%', '{0:+d}% Chance to Block Spell Damage', '{0:+d}% 法術傷害格擋率', '{0:+d}% 格挡法术伤害几率'),
  stat('base_spell_block_%', '{0}% Chance to Block Spell Damage', '{0}% 法術傷害格擋率', '{0}% 法术伤害格挡几率'),
  stat('old_do_not_use_spell_block_%_from_assumed_block_value', '{0}% Chance to Block Spell Damage', '{0}% 法術傷害格擋率', '{0}% 法术格挡几率'),
  stat('additional_block_%', '{0:+d}% Chance to Block Attack Damage', '{0:+d}% 攻擊傷害格擋率', '{0:+d}% 攻击伤害格挡几率'),
  stat('monster_base_block_%', '{0}% Chance to Block Attack Damage', '{0}% 攻擊傷害格擋率', '{0}% 攻击伤害格挡率'),
  stat('base_spell_critical_strike_chance', '{0}% Critical Strike Chance', '{0}% 暴擊率', '{0}% 暴击率'),
  stat('additional_base_critical_strike_chance', '{0:+d}% to Critical Strike Chance', '{0:+d}% 暴擊率', '{0:+d}% 暴击率'),
  stat('local_maximum_sockets_+', '+{0} to maximum Sockets', '+{0} 最大插槽', '最大插槽 +{0}'),
  stat('local_maximum_sockets_+', '{0} to maximum Sockets', '{0} 最大插槽', '最大插槽 {0}'),
  stat('single_signed_only_stat', '{0:+d}% to Fire Resistance', '{0:+d}% 火焰抗性', '{0:+d}% 火焰抗性')
]

function createIntlService(entries = FIXTURE_ENTRIES) {
  const unmatchedReports = []
  const searches = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'test-signed-stat-disambiguation-v1',
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async (_league, request) => {
        searches.push(request.query)
        return { id: 'test-search', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    }
  })
  service.runtime.enabled = true
  return { service, unmatchedReports, searches }
}

test('线上回归 unmatched_cn_line:01cabf1b：占位符强制符号 {0:+d} 与无符号 {0} 按输入符号精确消歧', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  // 法术伤害格挡率（含/不含 (min-max)、含/不含 +、繁/简）
  assert.equal(dict.toEnglish('5(4-5)% 法術傷害格擋率'), '5(4-5)% Chance to Block Spell Damage')
  assert.equal(dict.toEnglish('5% 法術傷害格擋率'), '5% Chance to Block Spell Damage')
  assert.equal(dict.toEnglish('+5(4-5)% 法術傷害格擋率'), '+5(4-5)% Chance to Block Spell Damage')
  assert.equal(dict.toEnglish('+5% 法術傷害格擋率'), '+5% Chance to Block Spell Damage')
  assert.equal(dict.toEnglish('-5% 法術傷害格擋率'), '-5% Chance to Block Spell Damage')
  assert.equal(dict.toEnglish('5(4-5)% 法术伤害格挡几率'), '5(4-5)% Chance to Block Spell Damage')
  assert.equal(dict.toEnglish('+5(4-5)% 格挡法术伤害几率'), '+5(4-5)% Chance to Block Spell Damage')

  // 同族攻击伤害格挡率与暴击率（含/不含 +、含/不含 (min-max)）
  assert.equal(dict.toEnglish('5(4-5)% 攻擊傷害格擋率'), '5(4-5)% Chance to Block Attack Damage')
  assert.equal(dict.toEnglish('+5(4-5)% 攻擊傷害格擋率'), '+5(4-5)% Chance to Block Attack Damage')
  assert.equal(dict.toEnglish('5% 暴擊率'), '5% Critical Strike Chance')
  assert.equal(dict.toEnglish('+5% 暴擊率'), '+5% to Critical Strike Chance')

  // 字面 +{0} 与无符号 {0} 同骨架消歧
  assert.equal(dict.toEnglish('+2 最大插槽'), '+2 to maximum Sockets')
  assert.equal(dict.toEnglish('2 最大插槽'), '2 to maximum Sockets')
  assert.equal(dict.toEnglish('最大插槽 +2'), '+2 to maximum Sockets')
  assert.equal(dict.toEnglish('最大插槽 2'), '2 to maximum Sockets')

  // 向下兼容：单候选 {0:+d} 即使输入漏 + 号仍可匹配不破坏存量行为
  assert.equal(dict.toEnglish('30% 火焰抗性'), '+30% to Fire Resistance')
})

test('沙箱规则引擎回归：盾牌 5(4-5)% 法術傷害格擋率 随 analysisRules 热更包生效', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const dict = sandbox.createLocalizationDictionary(FIXTURE_ENTRIES)

  const shieldAdv = [
    '物品種類: 盾牌',
    '稀 有 度: 稀有',
    '魔靈 盾',
    '巨人魔盾',
    '--------',
    '格擋率: 24%',
    '能量護盾: 300',
    '--------',
    '物品等級: 84',
    '--------',
    '{ 已汙染固定屬性 — 格擋 }',
    '5(4-5)% 法術傷害格擋率 (implicit)',
    '--------',
    '{ 後綴屬性 "格擋的" (階級: 1) — 格擋 }',
    '+12(10-12)% 法術傷害格擋率',
    '--------',
    '已汙染'
  ].join('\n')

  const resolved = dict.resolve(shieldAdv, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.match(resolved.text, /^5\(4-5\)% Chance to Block Spell Damage \(implicit\)$/m)
  assert.match(resolved.text, /^\+12\(10-12\)% Chance to Block Spell Damage$/m)
})

test('真实 ready.json 回归：官繁盾牌 5(4-5)% 法術傷害格擋率（Ctrl+Alt+C 与 Ctrl+C）零未匹配并精确对应各自官方 stat ID', async (t) => {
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
  const { service, unmatchedReports, searches } = createIntlService(bundle.entries)

  const shieldAdv = [
    '物品種類: 盾牌',
    '稀 有 度: 稀有',
    '魔靈 盾',
    '巨人魔盾',
    '--------',
    '格擋率: 24%',
    '能量護盾: 300',
    '--------',
    '物品等級: 84',
    '--------',
    '{ 已汙染固定屬性 — 格擋 }',
    '5(4-5)% 法術傷害格擋率 (implicit)',
    '--------',
    '{ 後綴屬性 "格擋的" (階級: 1) — 格擋 }',
    '+12(10-12)% 法術傷害格擋率',
    '--------',
    '已汙染'
  ].join('\n')

  const modelAdv = service.parse(shieldAdv, { initialSelection: 'none' })
  assert.equal(modelAdv.identity.type, 'Titanium Spirit Shield')
  assert.deepEqual(modelAdv.unknownStats, [])
  assert.equal(modelAdv.stats.some((s) => s.id === 'implicit.stat_561307714' && s.min === 5), true)
  assert.equal(modelAdv.stats.some((s) => s.id === 'explicit.stat_19803471' && s.min === 12), true)

  const shieldPlain = [
    '物品種類: 盾牌',
    '稀 有 度: 稀有',
    '魔靈 盾',
    '巨人魔盾',
    '--------',
    '格擋率: 24%',
    '能量護盾: 300',
    '--------',
    '物品等級: 84',
    '--------',
    '5% 法術傷害格擋率 (implicit)',
    '--------',
    '+12% 法術傷害格擋率',
    '--------',
    '已汙染'
  ].join('\n')

  const modelPlain = service.parse(shieldPlain, { initialSelection: 'none' })
  assert.equal(modelPlain.identity.type, 'Titanium Spirit Shield')
  assert.deepEqual(modelPlain.unknownStats, [])
  assert.equal(modelPlain.stats.some((s) => s.id === 'implicit.stat_561307714' && s.min === 5), true)
  assert.equal(modelPlain.stats.some((s) => s.id === 'explicit.stat_19803471' && s.min === 12), true)

  for (const text of [shieldAdv, shieldPlain]) {
    await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
    const filters = searches.at(-1).stats.flatMap(group => group.filters)
    assert.deepEqual(filters.map(f => [f.id, f.value.min]).sort(), [['explicit.stat_19803471', 12], ['implicit.stat_561307714', 5]])
  }
  assert.deepEqual(unmatchedReports, [])
})
