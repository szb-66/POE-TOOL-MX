import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../cnPriceDb/cnPriceDbProvider.js'

export class CnDcRateService {
  constructor({
    server = getServer('cn'),
    cnPriceDbProvider,
    getLeague = () => '',
    now = () => Date.now()
  } = {}) {
    this.server = getServer(server?.id || 'cn')
    this.cnPriceDbProvider = cnPriceDbProvider
    this.getLeague = typeof getLeague === 'function' ? getLeague : () => ''
    this.now = now
  }

  async fetchRate({ league = '', force = false } = {}) {
    const resolvedLeague = String(league || this.getLeague() || '').trim()
    if (isChallengeCurrencyIsolatedLeague(resolvedLeague)) {
      throw Object.assign(
        new Error(`当前为「${resolvedLeague}」，国服价格库仅提供当前挑战赛季自动比例，请手动填写神圣石比例`),
        { code: 'PERMANENT_LEAGUE_UNSUPPORTED' }
      )
    }
    if (!this.cnPriceDbProvider || typeof this.cnPriceDbProvider.fetchCurrencySummary !== 'function') {
      throw Object.assign(new Error('国服价格库服务未初始化'), { code: 'PRICE_SOURCE_UNAVAILABLE' })
    }
    const summary = await this.cnPriceDbProvider.fetchCurrencySummary({
      league: resolvedLeague,
      force: Boolean(force)
    })
    const rawChaosPerDivine = Number(summary?.divineChaosRate)
    if (!Number.isFinite(rawChaosPerDivine) || rawChaosPerDivine <= 0) {
      throw Object.assign(new Error('国服价格库暂无有效神圣石比例，请手动填写'), { code: 'PRICE_SOURCE_UNAVAILABLE' })
    }
    const chaosPerDivine = Math.max(1, Math.round(rawChaosPerDivine))
    return {
      league: resolvedLeague || '当前挑战赛季',
      leagues: this.cnPriceDbProvider.listSnapshotLeagues?.() || [],
      chaosPerDivine,
      rawChaosPerDivine: Number(rawChaosPerDivine.toFixed(4)),
      updatedAt: String(summary.cleanedAt || new Date(this.now()).toISOString()),
      fromCache: Boolean(summary.fromCache),
      source: 'cn-price-db'
    }
  }
}
