export function safeQuery(value, maximum = 120) {
  return String(value ?? '').slice(0, maximum)
}

export function safeId(value) {
  const id = String(value ?? '')
  if (!/^[\p{L}\p{N}:_.+-]{1,200}$/u.test(id)) throw new Error('ID 格式无效')
  return id
}

export function sanitizeTargetPoolsPayload(rawPools) {
  if (!Array.isArray(rawPools)) return undefined
  const out = []
  const seen = new Set()
  for (let i = 0; i < Math.min(rawPools.length, 16); i += 1) {
    const entry = rawPools[i]
    if (!entry || typeof entry !== 'object') continue
    const side = entry.side === 'suffix' ? 'suffix' : 'prefix'
    const fallbackId = `${side}-pool-${i + 1}`
    let id = fallbackId
    if (entry.id !== undefined && entry.id !== null && String(entry.id).trim()) {
      try {
        id = safeId(String(entry.id).trim())
      } catch {
        id = fallbackId
      }
    }
    if (seen.has(id)) continue
    seen.add(id)
    const rawCount = entry.targetCount != null ? Math.trunc(Number(entry.targetCount)) : null
    const targetCount = Number.isFinite(rawCount) ? Math.max(0, Math.min(6, rawCount)) : null
    out.push({
      id,
      side,
      label: safeQuery(entry.label || (side === 'suffix' ? '后缀匹配池' : '前缀匹配池'), 60),
      ...(targetCount !== null ? { targetCount } : {})
    })
  }
  return out
}

export function sanitizeExplicitTargetsPoolFields(rawTargets) {
  if (!Array.isArray(rawTargets)) return undefined
  return rawTargets.slice(0, 48).filter((t) => t && typeof t === 'object').map((t) => {
    const { poolId: rawPoolId, ...rest } = t
    let poolId = ''
    if (rawPoolId !== undefined && rawPoolId !== null && String(rawPoolId).trim()) {
      try {
        poolId = safeId(String(rawPoolId).trim())
      } catch {
        poolId = ''
      }
    }
    return {
      ...rest,
      ...(poolId ? { poolId } : {}),
      ...(t.pinned !== undefined ? { pinned: Boolean(t.pinned) } : {})
    }
  })
}
