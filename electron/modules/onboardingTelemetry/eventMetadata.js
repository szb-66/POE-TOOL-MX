const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function eventMetadata(raw) {
  if (typeof raw?.event_id !== 'string' || !uuid.test(raw.event_id)) return null
  if (typeof raw.occurred_at !== 'string' || !Number.isFinite(Date.parse(raw.occurred_at)) ||
      new Date(raw.occurred_at).toISOString() !== raw.occurred_at) return null
  if (typeof raw.client_version !== 'string' || !/^v?\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/.test(raw.client_version) ||
      raw.client_version.length > 32) return null
  return {
    event_id: raw.event_id,
    occurred_at: raw.occurred_at,
    client_version: raw.client_version
  }
}
