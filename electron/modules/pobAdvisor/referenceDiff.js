import { filterAwakenedGemCards, isAwakenedGemName, slotLabel } from '../../../shared/pobAdvisor.js'
import { evaluateConstraints } from './constraintGuard.js'
import { analyzeResistanceProfile } from './resistanceMechanics.js'
import { analyzeReferenceRepairability } from './craftSimulator.js'
import { pobLocalizer } from './localizer.js'

function normalizeRawForCompare(raw) {
  return String(raw || '')
    .replace(/^Unique ID:.*$/gim, '')
    .replace(/\r\n/g, '\n')
    .trim()
}

function normalizeGemKey(name) {
  return String(name || '')
    .replace(/^Awakened\s+/i, '')
    .replace(/\s+Support$/i, '')
    .trim()
    .toLowerCase()
}

function normalizeSupportForCurrentLeague(gem) {
  const rawName = String(gem?.name || '').trim()
  if (!isAwakenedGemName(rawName)) {
    return {
      name: rawName,
      level: gem?.level,
      quality: gem?.quality
    }
  }
  const baseName = rawName.replace(/^Awakened\s+/i, '').trim()
  const isExceptional = /^(Empower|Enhance|Enlighten)(\s+Support)?$/i.test(baseName)
  return {
    name: baseName,
    level: isExceptional ? Math.min(Number(gem?.level) || 3, 3) : 20,
    quality: Math.min(Number(gem?.quality) || 20, 20)
  }
}

function flaskLabel(slotName) {
  const m = String(slotName || '').match(/^Flask\s+(\d+)$/i)
  return m ? `药剂槽 ${m[1]}` : (slotName || '药剂')
}

function buildJewelSignature(jewel) {
  const name = String(jewel?.name || jewel?.baseName || '').trim().toLowerCase()
  const mods = (jewel?.mods || []).map(m => String(m || '').trim().toLowerCase()).sort().join('|')
  return `${name}::${mods}`
}

function buildReferenceBossOnlyOverrides(configOverrides) {
  if (!configOverrides || typeof configOverrides !== 'object') return {}
  // Only align Boss/Mapping enemy preset when loading Reference PoB so current build's
  // charges/wither/debuff overrides do not distort the reference build's own baseline.
  if (configOverrides.enemyIsBoss !== undefined) {
    return { enemyIsBoss: configOverrides.enemyIsBoss }
  }
  return {}
}

function computePassiveDiffCards(currentSnapshot, refSnapshot) {
  const curPassives = Array.isArray(currentSnapshot?.allocatedPassives) ? currentSnapshot.allocatedPassives : []
  const refPassives = Array.isArray(refSnapshot?.allocatedPassives) ? refSnapshot.allocatedPassives : []
  if (!refPassives.length) return { cards: [], passiveDiffs: [] }

  const curIds = new Set(curPassives.map(p => Number(p.id)))
  const curMasteryEffects = new Set(curPassives.filter(p => p.type === 'Mastery' && p.effectId).map(p => Number(p.effectId)))

  const missingKeystones = []
  const missingMasteries = []
  const missingNotables = []

  for (const p of refPassives) {
    if (p.type === 'Mastery') {
      if (p.effectId && !curMasteryEffects.has(Number(p.effectId))) {
        missingMasteries.push({
          id: p.id,
          effectId: p.effectId,
          type: 'Mastery',
          nameEn: p.name,
          nameZh: pobLocalizer.passive(p.name),
          statsZh: (p.stats || []).map(s => pobLocalizer.modLine(s))
        })
      }
      continue
    }
    if (!curIds.has(Number(p.id))) {
      const entry = {
        id: p.id,
        type: p.type,
        nameEn: p.name,
        nameZh: pobLocalizer.passive(p.name),
        statsZh: (p.stats || []).map(s => pobLocalizer.modLine(s))
      }
      if (p.type === 'Keystone') missingKeystones.push(entry)
      else if (p.type === 'Notable') missingNotables.push(entry)
    }
  }

  const passiveDiffs = [...missingKeystones, ...missingMasteries, ...missingNotables]
  const cards = []

  if (missingKeystones.length) {
    const names = missingKeystones.map(k => k.nameZh).join('、')
    cards.push({
      id: `ref:passive:keystones:${missingKeystones.map(k => k.id).join('_')}`,
      category: 'reference',
      subType: 'passiveDiff',
      passiveDiffKind: 'keystone',
      passiveEntries: missingKeystones,
      title: `参考关键基石差异（${missingKeystones.length} 项）：${names}`,
      subtitle: missingKeystones.slice(0, 2).map(k => `${k.nameZh}：${k.statsZh[0] || ''}`).join('；'),
      delta: { dpsPct: 0, ehpPct: 0 },
      score: 0.4,
      effectiveScore: 0.4,
      passed: true,
      violations: [],
      warnings: ['基石差异仅供参考，切换前请核对流派运转模型'],
      patch: null
    })
  }

  if (missingMasteries.length) {
    const summaryList = missingMasteries.slice(0, 4).map(m => `${m.nameZh}（${m.statsZh[0] || ''}）`)
    cards.push({
      id: `ref:passive:masteries:${missingMasteries.slice(0, 4).map(m => m.effectId || m.id).join('_')}`,
      category: 'reference',
      subType: 'passiveDiff',
      passiveDiffKind: 'mastery',
      passiveEntries: missingMasteries,
      title: `参考专精选择差异（未点 ${missingMasteries.length} 项）`,
      subtitle: summaryList.join('；'),
      delta: { dpsPct: 0, ehpPct: 0 },
      score: 0.35,
      effectiveScore: 0.35,
      passed: true,
      violations: [],
      warnings: [],
      patch: null
    })
  }

  if (missingNotables.length) {
    const topNames = missingNotables.slice(0, 8).map(n => n.nameZh).join('、')
    const suffix = missingNotables.length > 8 ? ` 等 ${missingNotables.length} 个核心大点` : ''
    cards.push({
      id: `ref:passive:notables:${missingNotables.slice(0, 6).map(n => n.id).join('_')}`,
      category: 'reference',
      subType: 'passiveDiff',
      passiveDiffKind: 'notable',
      passiveEntries: missingNotables,
      title: `参考核心大点差异（未点 ${missingNotables.length} 个）`,
      subtitle: `${topNames}${suffix}`,
      delta: { dpsPct: 0, ehpPct: 0 },
      score: 0.3,
      effectiveScore: 0.3,
      passed: true,
      violations: [],
      warnings: [],
      patch: null
    })
  }

  return { cards, passiveDiffs }
}

export async function runReferenceDiff(runtime, {
  currentXml,
  currentSnapshot,
  referenceXml,
  configOverrides,
  activateUtilityFlasks,
  mainSocketGroup,
  mainActiveSkill = null,
  skillOverrides = [],
  fullDpsGroupIndices = null,
  minionConfig = null,
  preferences = {},
  resistanceProfile = null,
  signal,
  onProgress
}) {
  if (!referenceXml) return null
  const resolvedResistanceProfile = resistanceProfile || (currentSnapshot ? analyzeResistanceProfile(currentSnapshot) : null)
  const guardOptions = resolvedResistanceProfile ? { resistanceProfile: resolvedResistanceProfile } : {}

  onProgress?.({ phase: 'reference', percent: 91, message: '正在解析参考 PoB 并批量借装试算全维度差距…' })
  const refSnapshotRaw = await runtime.call('loadBuildXml', {
    xml: referenceXml,
    configOverrides: buildReferenceBossOnlyOverrides(configOverrides),
    autoSelectMainSkill: true
  }, { signal })
  const refSnapshot = pobLocalizer.localizeSnapshot(refSnapshotRaw)

  const currentSlotMap = new Map((currentSnapshot.slots || []).map(s => [s.slotName, s]))
  const currentFlaskMap = new Map((currentSnapshot.flasks || []).map(f => [f.slotName, f]))

  // 1. Collect slot candidates (equipment + flasks)
  const slotCandidates = []
  const slotMetaById = new Map()

  for (const refSlot of refSnapshot.slots || []) {
    if (!refSlot.equipped || !refSlot.raw) continue
    const curSlot = currentSlotMap.get(refSlot.slotName)
    if (curSlot?.raw && normalizeRawForCompare(curSlot.raw) === normalizeRawForCompare(refSlot.raw)) {
      continue
    }
    const id = `ref-slot-${refSlot.slotName}`
    slotCandidates.push({ id, slotName: refSlot.slotName, rawText: refSlot.raw })
    slotMetaById.set(id, { kind: 'slot', refSlot, curSlot })
  }

  // Match flasks by slotName (avoiding duplicates of identical flask raw text across slots)
  const currentFlaskRawSet = new Set(
    (currentSnapshot.flasks || [])
      .filter(f => f?.raw)
      .map(f => normalizeRawForCompare(f.raw))
  )
  for (const refFlask of refSnapshot.flasks || []) {
    if (!refFlask?.raw || !refFlask.slotName) continue
    const normRef = normalizeRawForCompare(refFlask.raw)
    if (currentFlaskRawSet.has(normRef)) continue
    const curFlask = currentFlaskMap.get(refFlask.slotName)
    const id = `ref-flask-${refFlask.slotName}`
    slotCandidates.push({
      id,
      slotName: refFlask.slotName,
      rawText: refFlask.raw,
      activate: activateUtilityFlasks !== false
    })
    slotMetaById.set(id, { kind: 'flask', refFlask, curFlask })
  }

  // 2. Collect Jewel & Cluster Jewel diffs
  const curJewels = Array.isArray(currentSnapshot.jewels) ? currentSnapshot.jewels : []
  const refJewels = Array.isArray(refSnapshot.jewels) ? refSnapshot.jewels : []
  const curJewelRawSet = new Set(curJewels.filter(j => j.raw).map(j => normalizeRawForCompare(j.raw)))
  const curJewelSigSet = new Set(curJewels.map(buildJewelSignature))
  const curJewelBySlot = new Map(curJewels.map(j => [j.slotName, j]))

  const jewelDiffs = []
  const jewelMetaById = new Map()
  const clusterJewelDiffCards = []

  for (let i = 0; i < refJewels.length; i++) {
    const rj = refJewels[i]
    if (!rj?.raw) continue
    if (curJewelRawSet.has(normalizeRawForCompare(rj.raw)) || curJewelSigSet.has(buildJewelSignature(rj))) {
      continue
    }
    const refNameZh = pobLocalizer.itemName(rj.name || rj.baseName)
    const modsZh = (rj.mods || []).map(m => pobLocalizer.modLine(m))
    if (rj.isCluster) {
      clusterJewelDiffCards.push({
        id: `ref:cluster:${rj.slotName || i}:${rj.name || rj.baseName}`,
        category: 'reference',
        subType: 'jewel',
        isCluster: true,
        isUnique: Boolean(rj.isUnique),
        title: `参考星团珠宝差异：${refNameZh}`,
        subtitle: modsZh.slice(0, 3).join('；') || '参考构筑配置了该星团珠宝',
        mods: modsZh,
        delta: { dpsPct: 0, ehpPct: 0 },
        score: 0.45,
        effectiveScore: 0.45,
        passed: true,
        violations: [],
        warnings: ['星团珠宝涉及天赋扩展拓扑，建议结合天赋树一并抄录'],
        patch: null
      })
      continue
    }
    const id = `ref-jewel-${i}`
    const matchedCur = curJewelBySlot.get(rj.slotName)
    jewelDiffs.push({
      id,
      slotName: matchedCur ? rj.slotName : '',
      socketNodeId: matchedCur ? rj.nodeId : null,
      rawText: rj.raw
    })
    jewelMetaById.set(id, { refJewel: rj, curJewel: matchedCur || null, refNameZh, modsZh })
  }

  // 3. Collect Amulet Anoint diff
  const refAmulet = (refSnapshot.slots || []).find(s => s.slotName === 'Amulet')
  const curAmulet = currentSlotMap.get('Amulet')
  const refAnoint = refAmulet?.anoints?.[0] || ''
  const curAnoint = curAmulet?.anoints?.[0] || ''
  const anointNodeName = refAnoint && refAnoint !== curAnoint && curAmulet?.equipped ? refAnoint : ''

  // 4. Collect Main Skill Gem Upgrades + Support Setup Swap
  const curMain = (currentSnapshot.skills || []).find(g => g.isMain)
  const refMain = (refSnapshot.skills || []).find(g => g.isMain)
  const gemUpgrades = []
  const gemMetaById = new Map()
  let mainSupportSwap = null
  let supportDiffSummary = null

  if (curMain && refMain) {
    const refGemMap = new Map()
    for (const g of refMain.gems || []) {
      refGemMap.set(normalizeGemKey(g.name), g)
    }
    for (const cg of curMain.gems || []) {
      const rg = refGemMap.get(normalizeGemKey(cg.name))
      if (!rg) continue
      // Awakened support gems are removed in current league: never recommend upgrading into or leveling Awakened gems
      if (isAwakenedGemName(rg.name) || isAwakenedGemName(cg.name)) continue
      const needsUpgrade = rg.name !== cg.name || rg.level > cg.level || rg.quality > cg.quality
      if (!needsUpgrade) continue
      const id = `ref-gem-${cg.gemIndex}-${rg.name}`
      gemUpgrades.push({
        id,
        groupIndex: curMain.index,
        gemIndex: cg.gemIndex,
        gemName: rg.name,
        level: rg.level,
        quality: rg.quality
      })
      gemMetaById.set(id, { curGem: cg, refGem: rg, groupIndex: curMain.index })
    }

    const curSupports = (curMain.gems || []).filter(g => g.isSupport && g.enabled && g.name)
    const refSupports = (refMain.gems || [])
      .filter(g => g.isSupport && g.enabled && g.name)
      .map(normalizeSupportForCurrentLeague)
    if (refSupports.length > 0) {
      const curSet = new Set(curSupports.map(g => normalizeGemKey(g.name)))
      const refSet = new Set(refSupports.map(g => normalizeGemKey(g.name)))
      const added = refSupports.filter(g => !curSet.has(normalizeGemKey(g.name)))
      const removed = curSupports.filter(g => !refSet.has(normalizeGemKey(g.name)))
      if (added.length > 0 || removed.length > 0) {
        mainSupportSwap = {
          groupIndex: curMain.index,
          supports: refSupports.map(g => ({
            name: g.name,
            level: g.level,
            quality: g.quality
          }))
        }
        supportDiffSummary = { added, removed, refSupports }
      }
    }
  }

  // 5. Execute single-load batch evaluation in Lua (5x+ faster than per-item reloads)
  const batchRes = await runtime.call('evaluateReferenceDiffBatch', {
    xml: currentXml,
    configOverrides,
    activateUtilityFlasks,
    mainSocketGroup,
    mainActiveSkill,
    skillOverrides,
    ...(Array.isArray(fullDpsGroupIndices) ? { fullDpsGroupIndices } : {}),
    minionConfig,
    objective: preferences?.objective || 'balanced',
    slotCandidates,
    jewelDiffs,
    mainSupportSwap,
    anointNodeName,
    gemUpgrades
  }, { signal })

  const items = []

  // 5a. Process equipment & flask results
  for (const outcome of batchRes?.slotResults || []) {
    if (!outcome?.ok) continue
    const meta = slotMetaById.get(outcome.id)
    if (!meta) continue

    if (meta.kind === 'slot') {
      const { refSlot, curSlot } = meta
      const check = evaluateConstraints({
        before: outcome.before,
        after: outcome.after,
        delta: outcome.delta,
        slotInfo: curSlot,
        isReferenceReplacement: true,
        allowUniqueReplacement: true,
        options: guardOptions,
        preferences
      })
      const repairabilityTips = !check.passed
        ? analyzeReferenceRepairability({
            rawText: refSlot.raw,
            slotName: refSlot.slotName,
            violations: check.violations,
            slotInfo: curSlot
          })
        : []
      const warnings = [...(check.warnings || [])]
      const refTitle = refSlot.nameZh || pobLocalizer.itemName(refSlot.name || refSlot.baseName)
      const curTitle = curSlot?.equipped ? (curSlot.nameZh || pobLocalizer.itemName(curSlot.name || curSlot.baseName)) : ''
      items.push({
        id: `ref:slot:${refSlot.slotName}`,
        category: 'reference',
        subType: 'slot',
        slotName: refSlot.slotName,
        slotLabel: slotLabel(refSlot.slotName),
        title: `抄作业替换【${slotLabel(refSlot.slotName)}】：${refTitle}`,
        subtitle: curSlot?.equipped
          ? `当前：${curTitle} → 参考：${refTitle}`
          : `当前未装备 → 参考：${refTitle}`,
        isUnique: Boolean(refSlot.isUnique),
        repairabilityTips,
        delta: outcome.delta,
        score: check.score,
        effectiveScore: check.effectiveScore ?? check.score,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings,
        patch: {
          type: 'equipItem',
          slotName: refSlot.slotName,
          rawText: refSlot.raw
        }
      })
    } else if (meta.kind === 'flask') {
      const { refFlask, curFlask } = meta
      const check = evaluateConstraints({
        before: outcome.before,
        after: outcome.after,
        delta: outcome.delta,
        isReferenceReplacement: true,
        allowUniqueReplacement: true,
        options: guardOptions,
        preferences
      })
      if (check.score <= 0.15 && check.passed) continue
      const refName = refFlask.nameZh || refFlask.baseNameZh || pobLocalizer.itemName(refFlask.name || refFlask.baseName)
      const curName = curFlask ? (curFlask.nameZh || curFlask.baseNameZh || pobLocalizer.itemName(curFlask.name || curFlask.baseName)) : ''
      items.push({
        id: `ref:flask:${refFlask.slotName}`,
        category: 'reference',
        subType: 'flask',
        slotName: refFlask.slotName,
        slotLabel: flaskLabel(refFlask.slotName),
        title: `抄作业药剂【${flaskLabel(refFlask.slotName)}】：${refName}`,
        subtitle: curName ? `当前：${curName} → 参考：${refName}` : `参考药剂：${refName}`,
        isUnique: Boolean(refFlask.isUnique),
        mods: refFlask.modsZh || (refFlask.mods || []).map(m => pobLocalizer.modLine(m)),
        delta: outcome.delta,
        score: check.score,
        effectiveScore: check.effectiveScore ?? check.score,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings: check.warnings,
        patch: {
          type: 'equipFlask',
          slotName: refFlask.slotName,
          rawText: refFlask.raw
        }
      })
    }
  }

  // 5b. Process jewel results + cluster jewel diffs
  for (const outcome of batchRes?.jewelResults || []) {
    const meta = jewelMetaById.get(outcome?.id)
    if (!meta) continue
    const { refJewel, curJewel, refNameZh, modsZh } = meta
    if (!outcome?.ok) {
      // Even if no socket was available for simulation, expose notable unique jewels for reference
      if (refJewel.isUnique) {
        items.push({
          id: `ref:jewel:info:${refJewel.slotName || outcome.id}`,
          category: 'reference',
          subType: 'jewel',
          isUnique: true,
          title: `参考暗金珠宝差异：${refNameZh}`,
          subtitle: modsZh.slice(0, 3).join('；') || '参考构筑装备了该暗金珠宝',
          mods: modsZh,
          delta: { dpsPct: 0, ehpPct: 0 },
          score: 0.4,
          effectiveScore: 0.4,
          passed: true,
          violations: [],
          warnings: ['当前无对应可用珠宝孔，需先分配珠宝孔后再装备'],
          patch: null
        })
      }
      continue
    }
    const check = evaluateConstraints({
      before: outcome.before,
      after: outcome.after,
      delta: outcome.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    if (check.score <= 0.2 && check.passed && !refJewel.isUnique) continue
    const curNameZh = curJewel ? pobLocalizer.itemName(curJewel.name || curJewel.baseName) : ''
    items.push({
      id: `ref:jewel:${outcome.slotName}:${refJewel.name || refJewel.baseName}`,
      category: 'reference',
      subType: 'jewel',
      slotName: outcome.slotName,
      isUnique: Boolean(refJewel.isUnique),
      isCluster: false,
      title: `抄作业珠宝：${refNameZh}`,
      subtitle: curNameZh
        ? `替换「${curNameZh}」· ${modsZh.slice(0, 2).join('；')}`
        : (modsZh.slice(0, 2).join('；') || `插入孔位 ${outcome.slotName}`),
      mods: modsZh,
      delta: outcome.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: {
        type: 'equipJewel',
        slotName: outcome.slotName,
        nodeId: refJewel.nodeId || null,
        rawText: refJewel.raw
      }
    })
  }
  items.push(...clusterJewelDiffCards)

  // 5c. Process Main Skill Support Setup Swap
  const supOutcome = batchRes?.mainSupportSwapResult
  if (supOutcome?.ok && supportDiffSummary) {
    const check = evaluateConstraints({
      before: supOutcome.before,
      after: supOutcome.after,
      delta: supOutcome.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    if (check.score > 0.25 || !check.passed) {
      const addedZh = supportDiffSummary.added.map(g => pobLocalizer.skill(g.name))
      const removedZh = supportDiffSummary.removed.map(g => pobLocalizer.skill(g.name))
      const subParts = []
      if (addedZh.length) subParts.push(`新增：${addedZh.join('、')}`)
      if (removedZh.length) subParts.push(`替换掉：${removedZh.join('、')}`)
      items.push({
        id: `ref:supports:${supOutcome.groupIndex}`,
        category: 'reference',
        subType: 'supportSet',
        title: `抄作业主技能辅助组合（${supportDiffSummary.refSupports.length} 辅）`,
        subtitle: subParts.join(' · ') || '同步参考构筑的主技能辅助连法',
        addedSupports: addedZh,
        removedSupports: removedZh,
        delta: supOutcome.delta,
        score: check.score,
        effectiveScore: check.effectiveScore ?? check.score,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings: check.warnings,
        patch: supOutcome.patch
      })
    }
  }

  // 5d. Process Amulet Anoint
  const anointOutcome = batchRes?.anointResult
  if (anointOutcome?.ok && anointNodeName) {
    const check = evaluateConstraints({
      before: anointOutcome.before,
      after: anointOutcome.after,
      delta: anointOutcome.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    const refAnointZh = pobLocalizer.passive(anointNodeName)
    const curAnointZh = curAnoint ? pobLocalizer.passive(curAnoint) : ''
    items.push({
      id: `ref:anoint:${anointNodeName}`,
      category: 'reference',
      subType: 'anoint',
      title: `抄作业涂油：${refAnointZh}`,
      subtitle: curAnointZh ? `当前「${curAnointZh}」→ 参考「${refAnointZh}」` : `当前未涂油 → 参考「${refAnointZh}」`,
      delta: anointOutcome.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: anointOutcome.patch || { type: 'setAnoint', nodeName: anointNodeName }
    })
  }

  // 5e. Process Gem Upgrades
  for (const gOut of batchRes?.gemUpgradeResults || []) {
    if (!gOut?.ok) continue
    const meta = gemMetaById.get(gOut.id)
    if (!meta) continue
    const { curGem, refGem } = meta
    const check = evaluateConstraints({
      before: gOut.before,
      after: gOut.after,
      delta: gOut.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    if (check.score <= 0.2 && check.passed) continue
    const rgZh = pobLocalizer.skill(refGem.name)
    const cgZh = pobLocalizer.skill(curGem.name)
    items.push({
      id: `ref:gem:${curGem.gemIndex}:${refGem.name}:${refGem.level}:${refGem.quality}`,
      category: 'reference',
      subType: 'gem',
      title: `抄作业宝石升级：${rgZh} (${refGem.level}/${refGem.quality})`,
      subtitle: `当前 ${cgZh} (${curGem.level}/${curGem.quality})`,
      delta: gOut.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: gOut.patch
    })
  }

  // 5f. Process Key Passive / Mastery Diffs
  const { cards: passiveDiffCards, passiveDiffs } = computePassiveDiffCards(currentSnapshot, refSnapshot)
  items.push(...passiveDiffCards)

  items.sort((a, b) => {
    if (Boolean(b.passed) !== Boolean(a.passed)) return Number(b.passed) - Number(a.passed)
    const ea = a.effectiveScore ?? a.score ?? 0
    const eb = b.effectiveScore ?? b.score ?? 0
    if (eb !== ea) return eb - ea
    return (b.score ?? 0) - (a.score ?? 0)
  })

  const sanitizedItems = filterAwakenedGemCards(items)

  return {
    referenceSummary: refSnapshot.summary,
    referenceMetrics: refSnapshot.metrics,
    dpsGapPct: currentSnapshot.metrics.primaryDps > 0
      ? Number((((refSnapshot.metrics.primaryDps - currentSnapshot.metrics.primaryDps) / currentSnapshot.metrics.primaryDps) * 100).toFixed(1))
      : 0,
    ehpGapPct: currentSnapshot.metrics.ehp > 0
      ? Number((((refSnapshot.metrics.ehp - currentSnapshot.metrics.ehp) / currentSnapshot.metrics.ehp) * 100).toFixed(1))
      : 0,
    passiveDiffs,
    items: sanitizedItems
  }
}
