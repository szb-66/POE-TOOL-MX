import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FEEDBACK_CONFIG } from '../../electron/modules/feedback/config.js'
import { DEFAULT_LOCALIZATION_RESOURCE_BASE_URL } from '../../electron/modules/localization/downloader.js'
import { classifyReleaseVersion } from '../../shared/semver.js'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

export function validateReleaseVersion(version) {
  const info = classifyReleaseVersion(version)
  if (!info) {
    throw new Error(`package.json 版本不是受支持的发布 semver（仅支持 X.Y.Z、X.Y.Z-beta.N 或 X.Y.Z-rc.N）: ${version}`)
  }
  return info
}

export async function validateReleaseNotesFile({ projectRoot, version, fileSystem = { readFile } } = {}) {
  const notesRelativePath = path.posix.join('docs', 'release-notes', `v${version}.md`)
  const notesFullPath = path.join(projectRoot, 'docs', 'release-notes', `v${version}.md`)
  let content = ''
  try {
    content = await fileSystem.readFile(notesFullPath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`缺少版本更新说明文件: ${notesRelativePath}`)
    }
    throw error
  }
  if (!String(content || '').trim()) {
    throw new Error(`版本更新说明文件为空: ${notesRelativePath}`)
  }
  return notesRelativePath
}

export function validateReleaseFeedbackEndpoint({
  baseUrl = process.env.FEEDBACK_API_BASE_URL || FEEDBACK_CONFIG.baseUrl || '',
  strict = false,
  allowLoopback = process.env.RELEASE_ALLOW_LOOPBACK_FEEDBACK === '1'
} = {}) {
  const raw = String(baseUrl || '').trim()
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`反馈服务地址不是有效 URL: ${raw || '(empty)'}`)
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  const isHttps = parsed.protocol === 'https:'
  const productionReady = isHttps && !isLoopback
  if (strict && !productionReady && !allowLoopback) {
    throw new Error(
      `正式发布禁止将反馈服务指向回环或非 HTTPS 地址 (${parsed.origin})，请通过 FEEDBACK_API_BASE_URL 配置正式 HTTPS 域名`
    )
  }
  return { origin: parsed.origin, isLoopback, isHttps, productionReady }
}

export function validateReleaseLocalizationEndpoint({
  baseUrl = process.env.LOCALIZATION_RESOURCE_BASE_URL || DEFAULT_LOCALIZATION_RESOURCE_BASE_URL,
  strict = false,
  allowLoopback = process.env.RELEASE_ALLOW_LOOPBACK_FEEDBACK === '1'
} = {}) {
  const raw = String(baseUrl || '').trim()
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`翻译资源服务地址不是有效 URL: ${raw || '(empty)'}`)
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  const isHttps = parsed.protocol === 'https:'
  const productionReady = isHttps && !isLoopback
  if (strict && !productionReady && !allowLoopback) {
    throw new Error(
      `正式发布禁止将翻译资源服务指向回环或非 HTTPS 地址 (${parsed.origin})，请通过 LOCALIZATION_RESOURCE_BASE_URL 配置正式 HTTPS 域名`
    )
  }
  return { origin: parsed.origin, isLoopback, isHttps, productionReady }
}

async function main() {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const packageConfig = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'))
  const version = String(packageConfig.version || '').trim()
  const releaseInfo = validateReleaseVersion(version)
  const expectedTag = `v${version}`
  const tag = process.env.RELEASE_TAG || process.env.GITHUB_REF_NAME || ''

  if (tag && tag !== expectedTag) {
    throw new Error(`版本标签不一致: ${tag} != ${expectedTag}`)
  }
  if (process.env.GITHUB_REF_TYPE === 'tag' && !tag) {
    throw new Error('标签发布缺少 GITHUB_REF_NAME')
  }

  const notesFile = await validateReleaseNotesFile({ projectRoot, version })

  const strictFeedback = Boolean(tag) || process.env.GITHUB_REF_TYPE === 'tag' || process.env.RELEASE_STRICT_FEEDBACK === '1'
  const feedback = validateReleaseFeedbackEndpoint({ strict: strictFeedback })
  const localization = validateReleaseLocalizationEndpoint({ strict: strictFeedback })
  if (!feedback.productionReady && !strictFeedback) {
    process.stderr.write(
      `[release:check] 警告：当前反馈服务地址为 ${feedback.origin}（非生产 HTTPS 域名），正式标签发布时将被门禁拦截\n`
    )
  }
  if (!localization.productionReady && !strictFeedback) {
    process.stderr.write(
      `[release:check] 警告：当前翻译资源服务地址为 ${localization.origin}（非生产 HTTPS 域名），正式标签发布时将被门禁拦截\n`
    )
  }

  process.stdout.write(`${JSON.stringify({
    version,
    expectedTag,
    tag: tag || null,
    channel: releaseInfo.channel,
    metadataFile: releaseInfo.metadataFile,
    prerelease: releaseInfo.prerelease,
    notesFile,
    feedback,
    localization
  })}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
