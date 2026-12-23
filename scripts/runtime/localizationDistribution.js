import fs from 'node:fs'
import path from 'node:path'
import { createHash, createPublicKey } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { verifyMarketRuntime } from './marketDistribution.js'

const EXPECTED_LIBGGPK_COMMIT = '50c2d279b3806366f79e831acc1c03bc35bb6442'

export function verifyLocalizationRuntime(projectRoot, { run = spawnSync } = {}) {
  const root = path.join(projectRoot, '.runtime', 'localization-helper')
  const required = [
    'LocalizationHelper.exe',
    'LocalizationHelper.dll',
    'LibBundle3.dll',
    'LibGGPK3.dll',
    'LibBundledGGPK3.dll',
    'SystemExtensions.dll',
    'oo2core.dll',
    'schema.json',
    'source-schema-cn.json',
    'dependencies.json',
    'LibBundle3-LICENSE.txt',
    'LibGGPK3-LICENSE.txt',
    'ooz-LICENSE.txt',
    'coreclr.dll',
    'hostfxr.dll',
    'hostpolicy.dll',
    'System.Private.CoreLib.dll'
  ]
  const missing = required.filter(name => !fs.existsSync(path.join(root, name)))
  if (missing.length) throw new Error(`汉化组件分发不完整：${missing.join(', ')}。请先执行 npm run localization:build`)
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'dependencies.json'), 'utf8'))
  const schemaHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'schema.json'))).digest('hex')
  const sourceSchemaHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'source-schema-cn.json'))).digest('hex')
  const repoSchemaPath = path.join(projectRoot, 'electron', 'native', 'localization-helper', 'schema.json')
  const repoSourceSchemaPath = path.join(projectRoot, 'electron', 'native', 'localization-helper', 'source-schema-cn.json')
  const repoSchemaHash = fs.existsSync(repoSchemaPath)
    ? createHash('sha256').update(fs.readFileSync(repoSchemaPath)).digest('hex')
    : schemaHash
  const repoSourceSchemaHash = fs.existsSync(repoSourceSchemaPath)
    ? createHash('sha256').update(fs.readFileSync(repoSourceSchemaPath)).digest('hex')
    : sourceSchemaHash
  if (metadata.protocolVersion !== 1 || metadata.engineVersion !== 1
    || metadata.libBundleCommit !== EXPECTED_LIBGGPK_COMMIT
    || metadata.libGgpkCommit !== EXPECTED_LIBGGPK_COMMIT
    || metadata.schemaSha256 !== schemaHash || metadata.schemaSha256 !== repoSchemaHash
    || metadata.sourceSchemaSha256 !== sourceSchemaHash || metadata.sourceSchemaSha256 !== repoSourceSchemaHash) {
    throw new Error('汉化组件协议或资源结构指纹不一致，请重新构建组件')
  }
  const publicKey = createPublicKey(fs.readFileSync(path.join(projectRoot, 'electron', 'assets', 'localization-public-key.pem')))
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('翻译资源发布公钥必须为 Ed25519')
  const result = run(path.join(root, 'LocalizationHelper.exe'), [], { input: `${JSON.stringify({ protocolVersion: 1, operation: 'self-test' })}\n`, encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('汉化组件自检失败，不能生成缺失或不可用组件的安装包')
  const messages = String(result.stdout || '').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  const terminal = messages.filter(message => message.type === 'result')
  if (terminal.length !== 1 || terminal[0].protocolVersion !== 1 || terminal[0].success !== true || terminal[0].data?.passed !== true) throw new Error('汉化组件未通过协议与资源读写自检')
  if (!(Number(terminal[0].data?.patchInspectorCases) > 0)) throw new Error('汉化组件缺少词缀与画面补丁检测自检（patchInspectorCases），请重新执行 npm run localization:build')
  if (!(Number(terminal[0].data?.compatibilityProbeCases) > 0)) throw new Error('汉化组件缺少版本与兼容探测自检（compatibilityProbeCases），请重新执行 npm run localization:build')
  const market = verifyMarketRuntime(projectRoot, { run })
  return { ready: true, protocolVersion: 1, engineVersion: 1, schemaSha256: schemaHash, market }
}
