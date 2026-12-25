import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { auditStats, isAuditItemStatEntry, NON_ITEM_STAT_TABLES } from '../scripts/auditPriceCheckRoundTrip.js'

const catalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)))
const hash = (text) => createHash('sha256').update(text).digest('hex')
const dat = (table, id, field, en, cn, tw = '') => ({ kind: 'dat', table, id, field, en, cn, tw, sourceHash: hash(en) })
const stat = (table, id, en, cn, tw = '', variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat', table, id, field: 'variant:0', en, cn, tw, sourceHash: hash(en), stats: { ids: [id], variants }
})

function createAuditService(entries) {
  return new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search() { return { id: 'audit', total: 0, result: [] } },
      async fetch() { return { result: [] } }
    }
  })
}

test('isAuditItemStatEntry 排除非装备来源表并保留真实装备与地图/圣物词缀表', () => {
  for (const table of NON_ITEM_STAT_TABLES) {
    assert.equal(isAuditItemStatEntry({ kind: 'stat', table: `metadata/statdescriptions/${table}.csd` }), false)
    assert.equal(isAuditItemStatEntry({ kind: 'stat', table: `METADATA\\StatDescriptions\\${table.toUpperCase()}.CSD` }), false)
  }
  for (const table of [
    'metadata/statdescriptions/stat_descriptions.csd',
    'metadata/statdescriptions/atlas_stat_descriptions.csd',
    'metadata/statdescriptions/map_stat_descriptions.csd',
    'metadata/statdescriptions/heist_equipment_stat_descriptions.csd',
    'metadata/statdescriptions/tincture_stat_descriptions.csd',
    'metadata/statdescriptions/graft_stat_descriptions.csd',
    'metadata/statdescriptions/atlas_relic_stat_descriptions.csd'
  ]) {
    assert.equal(isAuditItemStatEntry({ kind: 'stat', table }), true)
  }
  assert.equal(isAuditItemStatEntry({ kind: 'dat', table: 'baseitemtypes' }), false)
})

test('auditStats 排除怪物表与技能宝石表来源，不再因跨表同名译文产生假失败', () => {
  const entries = [
    dat('baseitemtypes', 'Metadata/Items/Rings/Ring14', 'Name', 'Gold Ring', '金光戒指', '金光戒指'),
    stat('metadata/statdescriptions/stat_descriptions.csd', 'base_cannot_be_frozen', 'Cannot be Frozen', '无法被冻结', '不能被冰凍', [{ condition: '#', handlers: '', placeholders: [] }]),
    stat('metadata/statdescriptions/stat_descriptions.csd', 'base_immune_to_freeze', 'Immune to Freeze', '免疫冻结', '免疫冰凍', [{ condition: '#', handlers: '', placeholders: [] }]),
    stat('metadata/statdescriptions/monster_stat_descriptions.csd', 'base_avoid_freeze_%', 'Cannot be Frozen', '免疫冻结', '不會被冰凍', [{ condition: '#', handlers: '', placeholders: [] }]),
    stat('metadata/statdescriptions/stat_descriptions.csd', 'base_chance_to_ignite_%', '{0}% chance to Ignite', '有 {0}% 的几率点燃', '{0}% 機率使用火焰傷害擊中敵人造成點燃效果'),
    stat('metadata/statdescriptions/stat_descriptions.csd', 'attack_ignite_chance_%', 'Attacks have {0}% chance to Ignite', '火焰伤害击中时有 {0}% 的几率点燃敌人', '火焰傷害的攻擊有 {0}% 機率點燃敵人'),
    stat('metadata/statdescriptions/active_skill_gem_stat_descriptions.csd', 'base_chance_to_ignite_%', '{0}% chance to Ignite', '火焰伤害击中时有 {0}% 的几率点燃敌人', '{0}% 機率造成點燃')
  ]
  const miniCatalog = {
    ...catalog,
    stats: (catalog.stats || []).filter(item =>
      item.ids?.explicit === 'explicit.stat_876831634' ||
      item.ids?.implicit === 'implicit.stat_876831634' ||
      item.ids?.explicit === 'explicit.stat_1335054179'
    )
  }
  const service = createAuditService(entries)
  const { summary, failures } = auditStats(service, entries, miniCatalog)
  assert.equal(summary.checked, 6)
  assert.equal(summary.ok, 6)
  assert.deepEqual(failures, [])
})
