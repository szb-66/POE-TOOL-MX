import { isPrereleaseVersion } from '../../shared/semver.js'

export const UPDATE_MODE_MANUAL = 'manual'
export const UPDATE_MODE_AUTOMATIC = 'automatic'
export const UPDATE_SOURCE_CNB = 'cnb'
export const UPDATE_SOURCE_GITHUB = 'github'
export const UPDATE_CHANNEL_STABLE = 'stable'
export const UPDATE_CHANNEL_BETA = 'beta'
export const DEFAULT_UPDATE_AUTO_DOWNLOAD = false

export function normalizeUpdateMode(mode) {
  return mode === UPDATE_MODE_AUTOMATIC ? UPDATE_MODE_AUTOMATIC : UPDATE_MODE_MANUAL
}

export function normalizeUpdateSource(source) {
  return source === UPDATE_SOURCE_GITHUB ? UPDATE_SOURCE_GITHUB : UPDATE_SOURCE_CNB
}

export function resolveDefaultUpdateChannel(appVersion = '') {
  return isPrereleaseVersion(appVersion) ? UPDATE_CHANNEL_BETA : UPDATE_CHANNEL_STABLE
}

export function normalizeUpdateChannel(channel, fallback = UPDATE_CHANNEL_STABLE) {
  if (channel === UPDATE_CHANNEL_BETA) return UPDATE_CHANNEL_BETA
  if (channel === UPDATE_CHANNEL_STABLE) return UPDATE_CHANNEL_STABLE
  return fallback === UPDATE_CHANNEL_BETA ? UPDATE_CHANNEL_BETA : UPDATE_CHANNEL_STABLE
}

export function normalizeUpdateAutoDownload(value) {
  return value === true
}
