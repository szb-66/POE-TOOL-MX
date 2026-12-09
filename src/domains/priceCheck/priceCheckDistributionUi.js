export function canLoadDistribution(snapshot) {
  if (!snapshot || snapshot.status !== 'ready') return false
  const queryId = String(snapshot.result?.queryId || '')
  const distribution = snapshot.result?.distribution
  if (!queryId || !distribution || distribution.complete) return false
  return true
}

export function shouldAutoLoadDistribution({
  previewMode = false,
  resultView = 'list',
  autoLoadDistribution = true,
  snapshot = null,
  loadingQueryId = '',
  autoAttemptedQueryId = ''
} = {}) {
  if (previewMode) return false
  if (resultView !== 'distribution') return false
  if (!autoLoadDistribution) return false
  if (!canLoadDistribution(snapshot)) return false
  if (snapshot.rateLimit) return false
  const queryId = String(snapshot.result.queryId)
  if (loadingQueryId === queryId || autoAttemptedQueryId === queryId) return false
  return true
}

export function shouldShowManualDistributionLoad({
  snapshot = null,
  autoLoadDistribution = true,
  loading = false
} = {}) {
  if (loading || !canLoadDistribution(snapshot)) return false
  return !autoLoadDistribution || Boolean(snapshot?.rateLimit)
}

export function createDistributionLoadController({
  loadDistribution,
  onLoadingChange = () => {}
} = {}) {
  let token = 0
  let loadingQueryId = ''
  let autoAttemptedQueryId = ''

  function setLoading(nextLoading, queryId = '') {
    loadingQueryId = nextLoading ? queryId : ''
    onLoadingChange(nextLoading)
  }

  function reset() {
    token += 1
    autoAttemptedQueryId = ''
    if (loadingQueryId) setLoading(false)
  }

  function syncSnapshot(snapshot) {
    const queryId = snapshot?.status === 'ready' ? String(snapshot.result?.queryId || '') : ''
    if (!queryId) {
      reset()
      return
    }
    if (autoAttemptedQueryId && autoAttemptedQueryId !== queryId) {
      autoAttemptedQueryId = ''
    }
    if (loadingQueryId && loadingQueryId !== queryId) {
      token += 1
      setLoading(false)
    }
  }

  async function runLoad(snapshot, { force = false } = {}) {
    if (!canLoadDistribution(snapshot)) return false
    const queryId = String(snapshot.result.queryId)
    if (loadingQueryId === queryId) return false
    if (!force && (snapshot.rateLimit || autoAttemptedQueryId === queryId)) return false
    const currentToken = ++token
    if (!force) autoAttemptedQueryId = queryId
    setLoading(true, queryId)
    try {
      await loadDistribution()
      return true
    } finally {
      if (currentToken === token) {
        setLoading(false)
      }
    }
  }

  function maybeAutoLoad({ previewMode = false, resultView = 'list', autoLoadDistribution = true, snapshot = null } = {}) {
    syncSnapshot(snapshot)
    if (!shouldAutoLoadDistribution({
      previewMode,
      resultView,
      autoLoadDistribution,
      snapshot,
      loadingQueryId,
      autoAttemptedQueryId
    })) {
      return Promise.resolve(false)
    }
    return runLoad(snapshot, { force: false })
  }

  return {
    reset,
    syncSnapshot,
    maybeAutoLoad,
    loadManually: (snapshot) => runLoad(snapshot, { force: true })
  }
}
