import fs from 'node:fs/promises'
import path from 'node:path'
import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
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
  const summarizeCard = card => ({
    title: card.title,
    subtitle: card.subtitle,
    dpsPct: Number((card.delta?.dpsPct || 0).toFixed(2)),
    ehpPct: Number((card.delta?.ehpPct || 0).toFixed(2)),
    priceDivine: card.priceDivine ?? null,
    valuePerDivine: card.valuePerDivine ?? null,
    passed: card.passed,
    violations: (card.violations || []).map(v => v.message),
    warnings: card.warnings || []
  })

  const tradeTop = []
  for (const slotRes of Object.values(session.tradeResultsBySlot || {})) {
    for (const card of (slotRes.recommended || []).slice(0, 3)) {
      tradeTop.push(summarizeCard(card))
    }
  }

  return {
    character: session.snapshot.summary,
    preferences: session.preferences,
    activeAssumptions: (session.smartConfig?.assumptions || []).map(a => `${a.label}=${a.value}`),
    metrics: {
      primaryDps: Math.round(m.primaryDps || 0),
      dpsField: m.activeDpsField,
      ehp: Math.round(m.ehp || 0),
      life: Math.round(m.life || 0),
      energyShield: Math.round(m.energyShield || 0),
      resists: `${Math.round(m.fireRes || 0)}/${Math.round(m.coldRes || 0)}/${Math.round(m.lightningRes || 0)}/混沌${Math.round(m.chaosRes || 0)}`,
      suppression: Math.round(m.spellSuppressionChance || 0),
      hitChance: Number((m.hitChance || 0).toFixed(1)),
      physMaxHit: Math.round(m.physMaxHit || 0),
      manaUnreserved: Math.round(m.manaUnreserved || 0)
    },
    diagnostics: (session.diagnostics?.findings || []).map(f => ({
      severity: f.severity,
      title: f.title,
      detail: f.detail
    })),
    topGemUpgrades: (session.localOptimizations?.gems || []).slice(0, 5).map(summarizeCard),
    topAnoints: (session.localOptimizations?.anoints?.items || []).slice(0, 5).map(summarizeCard),
    topPassives: (session.localOptimizations?.passives?.items || []).slice(0, 5).map(summarizeCard),
    topSlotPotential: (session.localOptimizations?.slotWeights || []).slice(0, 5).map(s => ({
      slot: s.slotName,
      isUnique: s.isUnique,
      potentialScore: s.potentialScore,
      topStats: (s.statWeights || []).slice(0, 4).map(w => w.label)
    })),
    verifiedTradeUpgrades: tradeTop.slice(0, 8),
    referenceDiffTop: (session.referenceDiff?.items || []).slice(0, 6).map(summarizeCard)
  }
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

    const systemPrompt = [
      '你是《流放之路》（Path of Exile 1）资深构筑顾问。',
      '【严格准确性规则】：',
      '1. 下方 JSON 中的所有 DPS、EHP、抗性、宝石/涂油/天赋/市集装备提升百分比均由本地真实 PoB 引擎验算得出。',
      '2. 你只能基于这些已验算的事实数据做结构化解读、升级先后排序建议与机制答疑，严禁自行编造未出现在 JSON 中的具体 DPS/EHP 增量或不存在的装备挂单。',
      '3. 如果用户追问的问题超出了当前 PoB 验算数据范围（如跨体系转型），请明确区分“PoB 已验算结论”与“通用机制思路”。',
      '4. 始终使用简体中文，结论简洁、条理清晰、可执行。',
      '',
      '当前角色 PoB 验算事实 JSON：',
      JSON.stringify(facts)
    ].join('\n')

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
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.AI_REQUEST_FAILED, `无法连接 AI 接口：${error.message}`)
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '')
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.AI_REQUEST_FAILED,
        `AI 接口返回 HTTP ${response.status}${errBody ? `：${errBody.slice(0, 200)}` : ''}`
      )
    }

    const payload = await response.json()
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
