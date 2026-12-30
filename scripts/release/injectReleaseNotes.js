import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyReleaseVersion } from '../../shared/semver.js'

function normalizeText(value) {
  return String(value || '').replace(/\r\n?/g, '\n')
}
function metadataVersion(metadata) {
  return normalizeText(metadata).match(/^version:\s*['"]?([^'"\s]+)['"]?\s*$/m)?.[1] || ''
}

function withoutTopLevelReleaseNotes(metadata) {
  const lines = normalizeText(metadata).split('\n')
  const start = lines.findIndex(line => /^releaseNotes:\s*/.test(line))
  if (start < 0) return lines.join('\n').replace(/\n+$/, '')
  let end = start + 1
  while (end < lines.length && (lines[end] === '' || /^\s/.test(lines[end]))) end += 1
  lines.splice(start, end - start)
  return lines.join('\n').replace(/\n+$/, '')
}

export function resolveReleaseMetadataFile(version) {
  const info = classifyReleaseVersion(version)
  if (!info) {
    throw new Error(`无法确定版本对应的更新元数据文件: ${version}`)
  }
  return info.metadataFile
}

export function injectReleaseNotesText(metadata, releaseNotes, expectedVersion, metadataName = 'latest.yml') {
  const notes = normalizeText(releaseNotes).trim()
  if (!notes) throw new Error('发布说明为空')
  const actualVersion = metadataVersion(metadata)
  if (!actualVersion || actualVersion !== String(expectedVersion || '').trim()) {
    throw new Error(`${metadataName} 版本不匹配：期望 ${expectedVersion}，实际 ${actualVersion || '缺失'}`)
  }
  const base = withoutTopLevelReleaseNotes(metadata)
  const yamlNotes = notes.split('\n').map(line => `  ${line}`).join('\n')
  return `${base}\nreleaseNotes: |-\n${yamlNotes}\n`
}

async function readMetadataWithFallback(metadataPath, fallbackMetadataPaths, fileSystem) {
  try {
    return await fileSystem.readFile(metadataPath, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT' || !Array.isArray(fallbackMetadataPaths) || !fallbackMetadataPaths.length) {
      throw error
    }
    for (const fallbackPath of fallbackMetadataPaths) {
      try {
        return await fileSystem.readFile(fallbackPath, 'utf8')
      } catch (fallbackError) {
        if (fallbackError?.code !== 'ENOENT') throw fallbackError
      }
    }
    throw error
  }
}

export async function injectReleaseNotes({
  metadataPath,
  notesPath,
  expectedVersion,
  fileSystem = fs,
  fallbackMetadataPaths = []
}) {
  const [metadata, releaseNotes] = await Promise.all([
    readMetadataWithFallback(metadataPath, fallbackMetadataPaths, fileSystem),
    fileSystem.readFile(notesPath, 'utf8')
  ])
  const metadataName = path.basename(metadataPath || 'latest.yml')
  const output = injectReleaseNotesText(metadata, releaseNotes, expectedVersion, metadataName)
  await fileSystem.writeFile(metadataPath, output, 'utf8')
  return output
}

async function main() {
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const packageJson = JSON.parse(await fs.readFile(path.join(repositoryRoot, 'package.json'), 'utf8'))
  const version = String(packageJson.version || '').trim()
  const releaseInfo = classifyReleaseVersion(version)
  if (!releaseInfo) {
    throw new Error(`package.json 版本不是受支持的发布 semver: ${version}`)
  }
  const metadataFile = releaseInfo.metadataFile
  const distDir = path.join(repositoryRoot, 'dist-electron')
  const fallbackMetadataPaths = releaseInfo.prerelease && releaseInfo.prereleaseTag && releaseInfo.prereleaseTag !== 'beta'
    ? [path.join(distDir, `${releaseInfo.prereleaseTag}.yml`)]
    : []
  await injectReleaseNotes({
    expectedVersion: version,
    metadataPath: path.join(distDir, metadataFile),
    notesPath: path.join(repositoryRoot, 'docs', 'release-notes', `v${version}.md`),
    fallbackMetadataPaths
  })
  process.stdout.write(`Injected release notes into ${metadataFile} for v${version}\n`)
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (entryPath === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`${error?.message || error}\n`)
    process.exitCode = 1
  })
}
