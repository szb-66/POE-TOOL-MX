import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { normalizeItemTextLanguage } from '../shared/itemTextLanguage.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const hash = (text) => createHash('sha256').update(String(text)).digest('hex')

const dat = (table, id, field, en, cn, tw = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en)
})

const stat = (id, en, cn, tw, variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: hash(en),
  stats: { ids: [id], variants }
})

const FIXTURE_ENTRIES = [
  dat('words', 'UniqueNameForbiddenFlame', 'Text', 'Forbidden Flame', '禁断之火', '禁忌烈焰'),
  dat('words', 'UniqueNameForbiddenFlesh', 'Text', 'Forbidden Flesh', '禁断之肉', '禁忌血肉'),
  dat('baseitemtypes', 'Metadata/Items/Jewels/JewelStr', 'Name', 'Crimson Jewel', '赤红珠宝', '赤紅珠寶'),
  dat('baseitemtypes', 'Metadata/Items/Jewels/JewelInt', 'Name', 'Cobalt Jewel', '钴蓝珠宝', '鈷藍珠寶'),
  // 真实 3.30 ClientStrings：ItemRequiredClass 自带冒号，导致客户端拼出 "職業：: 野蠻人 (unmet)" / "Class:: Marauder (unmet)"
  dat('clientstrings', 'ItemRequiredClass', 'Text', 'Class:', '职业：', '職業：'),
  dat('clientstrings', 'ItemPopupRequirements', 'Text', 'Requirements', '需求', '需求'),
  dat('clientstrings', 'JewelItemLimit', 'Text', 'Limited to', '仅限', '僅限'),
  // 真实 characters 表 + 与之同名的其他表冲突项（验证必须限定 characters/ascendancy，不能走无限定 translate 触发歧义）
  dat('characters', 'Metadata/Characters/Str/Str', 'Name', 'Marauder', '野蛮人', '野蠻人'),
  dat('characters', 'Metadata/Characters/Dex/Dex', 'Name', 'Ranger', '游侠', '遊俠'),
  dat('characters', 'Metadata/Characters/Int/Int', 'Name', 'Witch', '女巫', '女巫'),
  dat('characters', 'Metadata/Characters/StrDex/StrDex', 'Name', 'Duelist', '决斗者', '決鬥者'),
  dat('characters', 'Metadata/Characters/StrInt/StrInt', 'Name', 'Templar', '圣堂武僧', '聖堂武僧'),
  dat('characters', 'Metadata/Characters/DexInt/DexInt', 'Name', 'Shadow', '暗影', '暗影刺客'),
  dat('characters', 'Metadata/Characters/StrDexInt/StrDexInt', 'Name', 'Scion', '贵族', '貴族'),
  // 故意放入真实 3.30 中存在的多表同名碰撞项
  dat('passiveskills', 'marauder594', 'Name', 'MARAUDER', '野蛮人', '野蠻人'),
  dat('characterstartstates', 'StrConsoleDemo', 'Description', 'Sunderer (40)', '野蛮人', '野蠻人'),
  dat('passiveskills', 'shadow_opportunistic', 'Name', 'Opportunistic', '暗影', '暗影刺客'),
  dat('baseitemtypes', 'Metadata/Items/DivinationCards/DivinationCardTheWitch', 'Name', 'The Witch', '女巫', '女巫'),
  dat('alternatetreeversions', 'Templars', 'Name', 'Templars', '圣堂武僧', '聖堂武僧'),
  // 真实词缀（验证绝不被职业/需求标签规则误伤）
  stat('jewel_effect_per_allocated_passive_from_class_start', '{0}% increased Effect of this Jewel Socket per Allocated Passive Skill between your Class starting location and this Jewel Socket', '从你职业的出发位置到该珠宝槽之间 每一点配置的天赋就使该珠宝插槽的效果提高 {0}%', '每個此珠寶插槽和你職業起始位置間 已配置的天賦點，增加此珠寶插槽 {0}% 效果。'),
  stat('attribute_requirements_+%_local', '{0}% reduced Attribute Requirements', '属性需求降低 {0}%', '減少 {0}% 能力值需求')
]

test('繁中/简中/英文职业需求行（含双冒号 職業：: 与 unmet 变体）稳定还原为 Class: <Class>，零未匹配', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  const twReported = [
    '物品種類: 珠寶',
    '稀 有 度: 傳奇',
    '禁忌烈焰',
    '赤紅珠寶',
    '--------',
    '僅限: 1',
    '--------',
    '需求:',
    '職業：: 野蠻人 (unmet)',
    '--------',
    '物品等級: 86',
    '--------',
    '減少 15% 能力值需求',
    '--------',
    '已汙染'
  ].join('\n')

  const resolvedTw = dict.resolve(twReported, { allowUnresolvedModifiers: true })
  assert.equal(resolvedTw.unresolvedModifierLines, undefined)
  assert.ok(resolvedTw.text.includes('Class: Marauder (unmet)'), resolvedTw.text)
  assert.ok(resolvedTw.text.includes('15% reduced Attribute Requirements'), resolvedTw.text)

  const parsedTw = parseItemInfo(resolvedTw.text)
  assert.equal(parsedTw.name, 'Forbidden Flame')
  assert.equal(parsedTw.baseName, 'Crimson Jewel')
  assert.deepEqual(parsedTw.explicitMods, ['15% reduced Attribute Requirements'])

  const variants = [
    ['職業：: 野蠻人 (unmet)', 'Class: Marauder (unmet)'],
    ['職業：: 野蠻人', 'Class: Marauder'],
    ['職業：: 野蠻人 (未滿足)', 'Class: Marauder (unmet)'],
    ['職業：: 野蠻人（未滿足）', 'Class: Marauder (unmet)'],
    ['职业：: 野蛮人 (unmet)', 'Class: Marauder (unmet)'],
    ['职业: 野蛮人 (未满足)', 'Class: Marauder (unmet)'],
    ['职业：: 野蛮人（未满足）', 'Class: Marauder (unmet)'],
    ['## 職業：: 野蠻人 (unmet)', 'Class: Marauder (unmet)'],
    ['Class:: Marauder (unmet)', 'Class: Marauder (unmet)'],
    ['Class: Marauder (unmet)', 'Class: Marauder (unmet)'],
    ['職業：: 遊俠 (unmet)', 'Class: Ranger (unmet)'],
    ['职业：: 游侠', 'Class: Ranger'],
    ['職業：: 女巫 (unmet)', 'Class: Witch (unmet)'],
    ['職業：: 決鬥者 (unmet)', 'Class: Duelist (unmet)'],
    ['职业：: 决斗者 (未满足)', 'Class: Duelist (unmet)'],
    ['職業：: 聖堂武僧 (unmet)', 'Class: Templar (unmet)'],
    ['职业：: 圣堂武僧', 'Class: Templar'],
    ['職業：: 暗影刺客 (unmet)', 'Class: Shadow (unmet)'],
    ['职业：: 暗影 (unmet)', 'Class: Shadow (unmet)'],
    ['職業：: 貴族 (unmet)', 'Class: Scion (unmet)'],
    ['职业：: 贵族 (未满足)', 'Class: Scion (unmet)']
  ]

  for (const [rawClassLine, expected] of variants) {
    const item = [
      '物品種類: 珠寶',
      '稀 有 度: 傳奇',
      '禁忌烈焰',
      '赤紅珠寶',
      '--------',
      '需求:',
      rawClassLine,
      '--------',
      '物品等級: 86'
    ].join('\n')
    const res = dict.resolve(item, { allowUnresolvedModifiers: true })
    assert.equal(res.unresolvedModifierLines, undefined, `${rawClassLine} should resolve cleanly`)
    assert.ok(res.text.split('\n').includes(expected), `${rawClassLine} -> expected ${expected}, got:\n${res.text}`)
  }
})

test('缺少 characters 词条表时兜底静态 7 职业映射，但绝不静默放行未知中文职业名', () => {
  const minimalEntries = FIXTURE_ENTRIES.filter((entry) => entry.table !== 'characters')
  const dict = createLocalizationDictionary(minimalEntries)

  const okRes = dict.resolve([
    '物品種類: 珠寶',
    '稀 有 度: 傳奇',
    '禁忌烈焰',
    '赤紅珠寶',
    '--------',
    '需求:',
    '職業：: 暗影刺客 (unmet)',
    '--------',
    '物品等級: 86'
  ].join('\n'), { allowUnresolvedModifiers: true })
  assert.equal(okRes.unresolvedModifierLines, undefined)
  assert.ok(okRes.text.includes('Class: Shadow (unmet)'))

  const unknownRes = dict.resolve([
    '物品種類: 珠寶',
    '稀 有 度: 傳奇',
    '禁忌烈焰',
    '赤紅珠寶',
    '--------',
    '需求:',
    '職業：: 未知职业 (unmet)',
    '--------',
    '物品等級: 86'
  ].join('\n'), { allowUnresolvedModifiers: true })
  assert.ok(Array.isArray(unknownRes.unresolvedModifierLines))
  assert.ok(unknownRes.unresolvedModifierLines.some((line) => line.includes('未知职业')))
})

test('normalizeItemTextLanguage 与 parseItemInfo 对英文 Class::、Limited to 及无物品等级剪贴板保持一致且不误伤真实词缀', () => {
  const enWithoutIlvl = [
    'Item Class: Jewels',
    'Rarity: Unique',
    'Forbidden Flame',
    'Crimson Jewel',
    '--------',
    'Limited to: 1',
    '--------',
    'Requirements:',
    'Class:: Marauder (unmet)',
    '--------',
    'Allocates Undeniable if you have the matching modifier on Forbidden Flesh'
  ].join('\n')

  const normalized = normalizeItemTextLanguage(enWithoutIlvl)
  assert.ok(normalized.includes('限制: 1'), normalized)
  assert.ok(normalized.includes('职业: Marauder (unmet)'), normalized)

  const parsedEn = parseItemInfo(enWithoutIlvl)
  assert.equal(parsedEn.name, 'Forbidden Flame')
  assert.equal(parsedEn.baseName, 'Crimson Jewel')
  assert.deepEqual(parsedEn.explicitMods, [
    'Allocates Undeniable if you have the matching modifier on Forbidden Flesh'
  ])

  // 简/繁中直接传入 parseItemInfo 且无物品等级行，也不得将需求行当成显式词缀，同时保留真实含“职业”字样词缀
  const cnWithoutIlvl = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '禁断之火',
    '赤红珠宝',
    '--------',
    '仅限: 1',
    '--------',
    '需求:',
    '职业：: 野蛮人 (unmet)',
    '等级: 60 (未满足)',
    '--------',
    '从你职业的出发位置到该珠宝槽之间 每一点配置的天赋就使该珠宝插槽的效果提高 12%',
    '你在天赋树上连接到一个职业的出发位置时，你获得： 野蛮人：近战技能效果区域扩大 10%'
  ].join('\n')

  const parsedCn = parseItemInfo(cnWithoutIlvl)
  assert.deepEqual(parsedCn.explicitMods, [
    '从你职业的出发位置到该珠宝槽之间 每一点配置的天赋就使该珠宝插槽的效果提高 12%',
    '你在天赋树上连接到一个职业的出发位置时，你获得： 野蛮人：近战技能效果区域扩大 10%'
  ])
})

test('analysisRules 云端规则 VM 沙箱同步生效：打包后引擎正确还原 職業：: 野蠻人 (unmet) 并通过 parseItemInfo', async () => {
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const dict = vmEngine.createLocalizationDictionary(FIXTURE_ENTRIES)

  const rawItem = [
    '物品種類: 珠寶',
    '稀 有 度: 傳奇',
    '禁忌烈焰',
    '赤紅珠寶',
    '--------',
    '僅限: 1',
    '--------',
    '需求:',
    '職業：: 野蠻人 (unmet)',
    '--------',
    '物品等級: 86',
    '--------',
    '減少 15% 能力值需求'
  ].join('\n')

  const resolved = dict.resolve(rawItem, { allowUnresolvedModifiers: true })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.ok(resolved.text.includes('Class: Marauder (unmet)'))

  const parsed = vmEngine.parseItemInfo(resolved.text)
  assert.equal(parsed.name, 'Forbidden Flame')
  assert.deepEqual(parsed.explicitMods, ['15% reduced Attribute Requirements'])
})

test('真实签名 3.30.0f ready.json 全量回归：7 大职业繁简双冒号需求行与 (unmet) 零未匹配、零表冲突', (t) => {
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
  const dict = createLocalizationDictionary(bundle.entries)

  const reqClassEntry = bundle.entries.find(
    (entry) => entry.kind === 'dat' && /clientstrings/i.test(entry.table) && entry.id === 'ItemRequiredClass'
  )
  assert.ok(reqClassEntry, 'ready.json 应包含 ItemRequiredClass')
  assert.equal(reqClassEntry.en, 'Class:')
  assert.equal(reqClassEntry.cn, '职业：')
  assert.equal(reqClassEntry.tw, '職業：')

  const characterEntries = bundle.entries.filter(
    (entry) => entry.kind === 'dat' && /^characters$/i.test(entry.table) && entry.field === 'Name'
  )
  assert.equal(characterEntries.length, 7)

  for (const entry of characterEntries) {
    for (const [labelText, classText] of [
      [reqClassEntry.tw, entry.tw],
      [reqClassEntry.cn, entry.cn]
    ]) {
      const clipboard = [
        '物品種類: 珠寶',
        '稀 有 度: 傳奇',
        '禁忌烈焰',
        '赤紅珠寶',
        '--------',
        '需求:',
        `${labelText}: ${classText} (unmet)`,
        '--------',
        '物品等級: 86'
      ].join('\n')
      const res = dict.resolve(clipboard, { allowUnresolvedModifiers: true })
      assert.equal(res.unresolvedModifierLines, undefined, `${labelText}: ${classText} unresolved: ${JSON.stringify(res.unresolvedModifierLines)}`)
      assert.ok(res.text.includes(`Class: ${entry.en} (unmet)`), `${labelText}: ${classText} -> ${res.text}`)
    }
  }
})
