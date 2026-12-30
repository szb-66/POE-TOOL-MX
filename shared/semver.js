const STRICT_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
const NUMERIC_IDENTIFIER_RE = /^(?:0|[1-9]\d*)$/
const RELEASE_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(beta|rc)\.(0|[1-9]\d*))?$/

function isValidPrereleaseIdentifiers(identifiers) {
  return identifiers.every((part) => {
    if (!part) return false
    if (/^\d+$/.test(part)) return NUMERIC_IDENTIFIER_RE.test(part)
    return /^[0-9A-Za-z-]+$/.test(part)
  })
}

export function parseSemver(version, { allowVPrefix = false } = {}) {
  const raw = String(version ?? '').trim()
  if (!raw) return null
  const normalized = allowVPrefix ? raw.replace(/^v/i, '') : raw
  const match = normalized.match(STRICT_SEMVER_RE)
  if (!match) return null
  const prereleaseRaw = match[4] || ''
  const prerelease = prereleaseRaw ? prereleaseRaw.split('.') : []
  if (prerelease.length > 0 && !isValidPrereleaseIdentifiers(prerelease)) {
    return null
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    prereleaseRaw,
    build: match[5] || '',
    normalized
  }
}

export function isValidSemver(version, options = {}) {
  return parseSemver(version, options) !== null
}

export function isPrereleaseVersion(version, options = {}) {
  const parsed = parseSemver(version, options)
  return Boolean(parsed && parsed.prerelease.length > 0)
}

function comparePrereleaseIdentifiers(leftList, rightList) {
  const leftHas = leftList.length > 0
  const rightHas = rightList.length > 0
  if (!leftHas && !rightHas) return 0
  if (!leftHas && rightHas) return 1
  if (leftHas && !rightHas) return -1

  const maxLen = Math.max(leftList.length, rightList.length)
  for (let i = 0; i < maxLen; i += 1) {
    const a = leftList[i]
    const b = rightList[i]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue

    const aNum = /^\d+$/.test(a)
    const bNum = /^\d+$/.test(b)
    if (aNum && bNum) {
      const diff = Number(a) - Number(b)
      if (diff !== 0) return diff > 0 ? 1 : -1
      continue
    }
    if (aNum && !bNum) return -1
    if (!aNum && bNum) return 1
    return a < b ? -1 : 1
  }
  return 0
}

export function compareSemver(left, right, options = {}) {
  const a = parseSemver(left, options)
  const b = parseSemver(right, options)
  if (!a || !b) return null
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  return comparePrereleaseIdentifiers(a.prerelease, b.prerelease)
}

export function compareSemverLoose(left, right) {
  const strict = compareSemver(left, right, { allowVPrefix: true })
  if (strict !== null) return strict

  const parseLoose = (value) => {
    const raw = String(value ?? '').trim().replace(/^v/i, '')
    const withoutBuild = raw.split('+')[0]
    const dashIndex = withoutBuild.indexOf('-')
    const coreRaw = dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild
    const preRaw = dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : ''
    const core = coreRaw.split('.').map((part) => {
      const num = Number.parseInt(part, 10)
      return Number.isFinite(num) ? num : 0
    })
    const prerelease = preRaw ? preRaw.split('.').filter(Boolean) : []
    return { core, prerelease }
  }

  const a = parseLoose(left)
  const b = parseLoose(right)
  const len = Math.max(a.core.length, b.core.length, 3)
  for (let i = 0; i < len; i += 1) {
    const diff = (a.core[i] || 0) - (b.core[i] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return comparePrereleaseIdentifiers(a.prerelease, b.prerelease)
}

export function classifyReleaseVersion(version) {
  const normalized = String(version ?? '').trim()
  const match = normalized.match(RELEASE_VERSION_RE)
  if (!match) return null
  const prereleaseTag = match[4] || ''
  const prerelease = Boolean(prereleaseTag)
  return {
    version: normalized,
    channel: prerelease ? 'beta' : 'stable',
    metadataFile: prerelease ? 'beta.yml' : 'latest.yml',
    prerelease,
    prereleaseTag
  }
}
