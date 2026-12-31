import fs from 'node:fs/promises'
import path from 'node:path'
import {
  ADVISOR_ERROR_CODES,
  MAX_CHARACTER_LEVEL,
  filterAwakenedGemCards,
  filterPassiveCardsForLevel,
  getRemainingLevelUpPoints,
  isMaxLevelCharacter
} from '../../../shared/pobAdvisor.js'
import { PobAdvisorError } from './runtime.js'

const CONFIG_FILENAME = 'pob-advisor-ai.json'

async function loadSafeStorage() {
  try {
    const electron = await import('electron')
    return electron?.safeStorage || null
  } catch {
    return null
  }
}

function normalizeBaseUrl(url) {
  const trimmed = String(url || '').trim().replace(/\/+$/, '')
  if (!trimmed) return 'https://api.openai.com/v1'
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.AI_NOT_CONFIGURED, 'API Base URL 格式无效')
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new PobAdvisorError(ADVISOR_ERROR_CODES.AI_NOT_CONFIGURED, 'API Base URL 仅支持 http/https 协议')
  }
  return trimmed
}

export function buildFactContextSummary(session) {
  if (!session?.snapshot) return {}
  const m = session.snapshot.metrics || {}
  const summarizeCard = card => {
    const isAsymptotic = Boolean(card.delta?.ehpAsymptotic)
    const displayEhp = isAsymptotic && Number.isFinite(Number(card.delta?.effectiveEhpPct))
      ? Number(card.delta.effectiveEhpPct)
      : Number(card.delta?.ehpPct || 0)
    return {
      title: card.title,
      subtitle: card.subtitle,
      dpsPct: Number((card.delta?.dpsPct || 0).toFixed(2)),
      ehpPct: Number(displayEhp.toFixed(2)),
      ...(isAsymptotic
        ? {
            rawEhpPct: Number((card.delta?.ehpPct || 0).toFixed(2)),
            ehpAsymptotic: true,
            physMaxHitPct: Number((card.delta?.physMaxHitPct || 0).toFixed(2)),
            eleMaxHitPct: Number((card.delta?.eleMaxHitPct || 0).toFixed(2))
          }
        : {}),
      priceDivine: card.priceDivine ?? null,
      valuePerDivine: card.valuePerDivine ?? null,
      passed: card.passed,
      violations: (card.violations || []).map(v => v.message),
      warnings: card.warnings || []
    }
  }

  const tradeTop = []
  for (const slotRes of Object.values(session.tradeResultsBySlot || {})) {
    for (const card of (slotRes.recommended || []).slice(0, 3)) {
      tradeTop.push(summarizeCard(card))
    }
  }

  const summary = session.snapshot.summary || {}
  const remainingLevelUpPoints = getRemainingLevelUpPoints(summary.level)
  const isMaxLevel = isMaxLevelCharacter(summary.level)
  const sanitizedDiagnostics = (session.diagnostics?.findings || [])
    .filter(f => !(f?.category === 'attributes' && f?.severity === 'warning') && f?.title !== '属性余量紧张')
    .map(f => ({
      severity: f.severity,
      title: f.title,
      detail: f.detail
    }))
  const eligiblePassives = filterPassiveCardsForLevel(
    session.localOptimizations?.passives?.items || [],
    summary.level
  )

  return {
    character: {
      ...summary,
      maxLevel: MAX_CHARACTER_LEVEL,
      isMaxLevel,
      remainingLevelUpPoints
    },
    preferences: session.preferences,
    activeAssumptions: (session.smartConfig?.assumptions || []).map(a => `${a.label}=${a.value}`),
    metrics: {
      primaryDps: Math.round(m.primaryDps || 0),
      dpsField: m.activeDpsField,
      ehp: Math.round(m.ehp || 0),
      life: Math.round(m.life || 0),
      energyShield: Math.round(m.energyShield || 0),
      resists: `${Math.round(m.fireRes || 0)}/${Math.round(m.coldRes || 0)}/${Math.round(m.lightningRes || 0)}/混沌${Math.round(m.chaosRes || 0)}`,
      exemptResists: [
        ...(session.diagnostics?.resistanceProfile?.exemptElementalKeys || []),
        ...(session.diagnostics?.resistanceProfile?.exemptChaos ? ['chaos'] : [])
      ],
      specialDefenseMechanics: (session.diagnostics?.resistanceProfile?.mechanics || []).map(item => `${item.name}（${item.detail}）`),
      suppression: Math.round(m.spellSuppressionChance || 0),
      hitChance: Number((m.hitChance || 0).toFixed(1)),
      physMaxHit: Math.round(m.physMaxHit || 0),
      manaUnreserved: Math.round(m.manaUnreserved || 0)
    },
    diagnostics: sanitizedDiagnostics,
    topGemUpgrades: filterAwakenedGemCards(session.localOptimizations?.gems || []).slice(0, 5).map(summarizeCard),
    topAnoints: (session.localOptimizations?.anoints?.items || []).slice(0, 5).map(summarizeCard),
    topPassives: eligiblePassives.slice(0, 5).map(summarizeCard),
    topSlotPotential: (session.localOptimizations?.slotWeights || []).slice(0, 5).map(s => ({
      slot: s.slotName,
      isUnique: s.isUnique,
      potentialScore: s.potentialScore,
      topStats: (s.statWeights || []).slice(0, 4).map(w => w.label)
    })),
    verifiedTradeUpgrades: tradeTop.slice(0, 8),
    referenceDiffTop: filterAwakenedGemCards(session.referenceDiff?.items || []).slice(0, 6).map(summarizeCard)
  }
}

export function buildAiSystemPrompt(facts = {}) {
  const rules = [
    '你是《流放之路》（Path of Exile 1）资深构筑顾问。',
    '【严格准确性规则】：',
    '1. 下方 JSON 中的所有 DPS、EHP、抗性、宝石/涂油/天赋/市集装备提升百分比均由本地真实 PoB 引擎验算得出。',
    '2. 你只能基于这些已验算的事实数据做结构化解读、提升先后排序建议与机制答疑，严禁自行编造未出现在 JSON 中的具体 DPS/EHP 增量或不存在的装备挂单。',
    '3. 如果用户追问的问题超出了当前 PoB 验算数据范围（如跨体系转型），请明确区分“PoB 已验算结论”与“通用机制思路”。',
    '4. 属性判定原则：力量/敏捷/智慧只要满足装备与技能石需求（当前值 >= 需求值）即为达标，“属性余量紧张”或刚好踩线不算构筑短板或缺陷，严禁将其列为优化短板或要求专门补属性；仅当属性确实低于需求值导致装备或宝石失效时才视为问题。',
    '4a. 强辅技能石已移除约束：《流放之路》新赛季已移除强辅技能石（觉醒辅助技能石 / Awakened Support Gems）。严禁在任何建议、排序或追问回复中推荐购买、替换或升级任何强辅技能石；宝石提升仅限普通技能石/辅助宝石的等级品质提升或常规辅助替换。'
  ]

  if (Array.isArray(facts?.metrics?.exemptResists) && facts.metrics.exemptResists.length > 0) {
    rules.push(
      `4b. 特殊抗性机制豁免：当前构筑已触发特殊防御机制（${(facts.metrics.specialDefenseMechanics || []).join('；')}），已豁免抗性：${facts.metrics.exemptResists.join('、')}。严禁将这些已豁免抗性（即使为负值）误判为构筑红线或建议补满它们。`
    )
  }

  if (facts?.character?.isMaxLevel) {
    rules.push(
      '5. 满级天赋约束：当前角色已达 100 级满级（《流放之路 1》等级上限），剩余可升级天赋点为 0，不存在任何后续升级天赋点。严禁在优化方向或建议中推荐继续升级、练级拿点或靠升级获取新天赋点；天赋建议仅限 0 点消耗的专精切换或退点改点/分支重组等现有配点调整。'
    )
    rules.push('6. 始终使用简体中文，结论简洁、条理清晰、可执行。')
  } else if (typeof facts?.character?.remainingLevelUpPoints === 'number' && facts.character.remainingLevelUpPoints < 10) {
    rules.push(
      `5. 等级与天赋点约束：当前角色 Lv.${facts.character.level}，距离 100 级满级仅剩 ${facts.character.remainingLevelUpPoints} 个可升级天赋点，涉及升级加点建议时不得超出剩余可升级点数。`
    )
    rules.push('6. 始终使用简体中文，结论简洁、条理清晰、可执行。')
  } else {
    rules.push('5. 始终使用简体中文，结论简洁、条理清晰、可执行。')
  }

  return [
    ...rules,
    '',
    '当前角色 PoB 验算事实 JSON：',
    JSON.stringify(facts)
  ].join('\n')
}

function formatAiNetworkError(error) {
  const causeCode = String(error?.cause?.code || error?.code || '').trim().toUpperCase()
  const causeMsg = String(error?.cause?.message || '').trim()
  const rawMsg = String(error?.message || '').trim()
  if (error?.name === 'TimeoutError' || /TIMEOUT/.test(causeCode)) {
    return '连接 AI 接口超时，请检查网络连通性、代理设置或 API Base URL 是否可访问'
  }
  if (causeCode === 'ECONNREFUSED') {
    return '无法连接 AI 接口（连接被拒绝），若使用本地 Ollama 等服务请确认服务已启动且端口正确'
  }
  if (causeCode === 'ENOTFOUND' || causeCode === 'EAI_AGAIN') {
    return '无法连接 AI 接口（域名解析失败），请检查 API Base URL 拼写与网络/DNS 设置'
  }
  const detail = causeCode || causeMsg || rawMsg || '网络错误'
  return `无法连接 AI 接口（${detail}），请检查 API Base URL、网络或代理设置`
}

function formatAiHttpError(status, errBody, model) {
  const bodyText = String(errBody || '').trim()
  let apiCode = ''
  let apiMessage = ''
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText)
      apiCode = String(parsed?.error?.code || parsed?.code || '').trim()
      apiMessage = String(parsed?.error?.message || parsed?.message || '').trim()
    } catch { /* 非 JSON 错误体直接走原文匹配 */ }
  }
  const combined = `${apiCode} ${apiMessage} ${bodyText}`
  if (
    status === 403
    && (/unsupported_country_region_territory/i.test(combined) || /country,\s*region,\s*or\s*territory\s*not\s*supported/i.test(combined))
  ) {
    return '当前网络地区不受该 AI 服务商支持（HTTP 403），请切换支持当前地区的服务商（如 DeepSeek、本地 Ollama）或在设置中填写可用的中转 API Base URL'
  }
  if (
    status === 404
    && (/model_not_found/i.test(combined) || /model\s+['"]?[^'"]+['"]?\s+not\s+found/i.test(combined))
  ) {
    return `未找到模型「${model}」（HTTP 404），请填写服务商实际支持的模型名或本地 Ollama 已拉取的具体模型名（如 qwen2.5:7b，而非 ollama）`
  }
  if (status === 401) {
    return 'AI 接口鉴权失败（HTTP 401），请检查 API Key 是否正确或已过期'
  }
  return `AI 接口返回 HTTP ${status}${bodyText ? `：${bodyText.slice(0, 200)}` : ''}`
}

export class AiExplainerService {
  constructor({ userData, fetchImpl = fetch }) {
    this.configFile = path.join(userData, CONFIG_FILENAME)
    this.fetchImpl = fetchImpl
  }

  async readRawConfig() {
    try {
      return JSON.parse(await fs.readFile(this.configFile, 'utf8'))
    } catch {
      return {}
    }
  }

  async getPublicConfig() {
    const raw = await this.readRawConfig()
    return {
      enabled: Boolean(raw.enabled),
      baseUrl: raw.baseUrl || 'https://api.openai.com/v1',
      model: raw.model || 'gpt-4o-mini',
      hasApiKey: Boolean(raw.encryptedKey || raw.plainKey)
    }
  }

  async saveConfig({ enabled, baseUrl, model, apiKey, clearApiKey = false }) {
    const current = await this.readRawConfig()
    const next = {
      enabled: Boolean(enabled),
      baseUrl: normalizeBaseUrl(baseUrl || current.baseUrl || 'https://api.openai.com/v1'),
      model: String(model || current.model || 'gpt-4o-mini').trim(),
      encryptedKey: current.encryptedKey || '',
      plainKey: current.plainKey || ''
    }
    if (clearApiKey) {
      next.encryptedKey = ''
      next.plainKey = ''
    } else if (typeof apiKey === 'string' && apiKey.trim()) {
      const safeStorage = await loadSafeStorage()
      if (safeStorage?.isEncryptionAvailable?.()) {
        next.encryptedKey = safeStorage.encryptString(apiKey.trim()).toString('base64')
        next.plainKey = ''
      } else {
        next.plainKey = apiKey.trim()
        next.encryptedKey = ''
      }
    }
    await fs.mkdir(path.dirname(this.configFile), { recursive: true })
    await fs.writeFile(this.configFile, JSON.stringify(next, null, 2), 'utf8')
    return await this.getPublicConfig()
  }

  async resolveApiKey(raw) {
    if (raw.encryptedKey) {
      const safeStorage = await loadSafeStorage()
      if (safeStorage?.isEncryptionAvailable?.()) {
        return safeStorage.decryptString(Buffer.from(raw.encryptedKey, 'base64'))
      }
    }
    return raw.plainKey || ''
  }

  async ask({ session, messages = [], mode = 'summary', signal }) {
    const raw = await this.readRawConfig()
    const apiKey = await this.resolveApiKey(raw)
    if (!raw.enabled || !apiKey) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.AI_NOT_CONFIGURED, '请先在 AI 解读设置中启用并填入你的 API Key')
    }
    const baseUrl = normalizeBaseUrl(raw.baseUrl)
    const model = String(raw.model || 'gpt-4o-mini').trim()
    const facts = buildFactContextSummary(session)
    const systemPrompt = buildAiSystemPrompt(facts)

    const userMessages = Array.isArray(messages) && messages.length
      ? messages.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }))
      : [{
          role: 'user',
          content: mode === 'summary'
            ? '请结合这份 PoB 验算结果，帮我总结：1）当前角色最紧迫的短板；2）按性价比从高到低排出的前 3~5 步具体提升顺序；3）哪些部位暂时不用动或有机制风险需要注意。'
            : '请解读当前构筑的提升方向。'
        }]

    const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`
    let response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        signal: signal || AbortSignal.timeout(45_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          messages: [{ role: 'system', content: systemPrompt }, ...userMessages]
        })
      })
    } catch (error) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.AI_REQUEST_FAILED, formatAiNetworkError(error))
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '')
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.AI_REQUEST_FAILED,
        formatAiHttpError(response.status, errBody, model)
      )
    }

    let payload
    try {
      payload = await response.json()
    } catch {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.AI_REQUEST_FAILED,
        'AI 接口返回了非 JSON 响应，请检查 API Base URL 是否指向兼容 OpenAI 的接口地址'
      )
    }
    const content = payload?.choices?.[0]?.message?.content
    if (!content) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.AI_REQUEST_FAILED, 'AI 接口未返回有效内容')
    }
    return {
      content: String(content),
      model: payload?.model || model,
      usage: payload?.usage || null
    }
  }
}
