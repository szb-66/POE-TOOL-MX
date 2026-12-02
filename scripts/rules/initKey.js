#!/usr/bin/env node
import { generateKeyPairSync, createPublicKey, createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

export const DEFAULT_PRIVATE_KEY_PATH = path.join(os.homedir(), '.poe-helper-keys', 'analysis-rules-private.pem')
export const DEFAULT_PUBLIC_KEY_PATH = path.join(repoRoot, 'electron', 'assets', 'analysis-rules-public-key.pem')

function computeKeyId(publicKeyPem) {
  const key = createPublicKey(publicKeyPem)
  const spkiDer = key.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(spkiDer).digest('hex').slice(0, 16)
}

function parseArgs(argv) {
  const args = {
    force: false,
    privateKeyPath: process.env.ANALYSIS_RULES_PRIVATE_KEY_FILE || DEFAULT_PRIVATE_KEY_PATH,
    publicKeyPath: DEFAULT_PUBLIC_KEY_PATH
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--force') args.force = true
    else if (token === '--private-key' && argv[i + 1]) args.privateKeyPath = path.resolve(argv[++i])
    else if (token === '--public-key' && argv[i + 1]) args.publicKeyPath = path.resolve(argv[++i])
  }
  return args
}

export function initAnalysisRulesKeyPair({
  force = false,
  privateKeyPath = DEFAULT_PRIVATE_KEY_PATH,
  publicKeyPath = DEFAULT_PUBLIC_KEY_PATH
} = {}) {
  const resolvedPrivate = path.resolve(privateKeyPath)
  const resolvedPublic = path.resolve(publicKeyPath)

  // 安全防线：绝不允许将私钥写入 Git 仓库目录内
  const normalizedRepo = path.resolve(repoRoot).toLowerCase()
  if (resolvedPrivate.toLowerCase().startsWith(normalizedRepo + path.sep) || resolvedPrivate.toLowerCase() === normalizedRepo) {
    throw new Error(`拒绝将私钥写入仓库目录内：${resolvedPrivate}`)
  }

  let publicKeyPem
  let created = false

  if (existsSync(resolvedPrivate) && !force) {
    const existingPrivate = readFileSync(resolvedPrivate, 'utf8')
    const publicKeyObj = createPublicKey(existingPrivate)
    if (publicKeyObj.asymmetricKeyType !== 'ed25519') {
      throw new Error(`已有私钥不是 Ed25519 类型：${resolvedPrivate}`)
    }
    publicKeyPem = publicKeyObj.export({ type: 'spki', format: 'pem' }).toString()
  } else {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    })
    mkdirSync(path.dirname(resolvedPrivate), { recursive: true })
    writeFileSync(resolvedPrivate, privateKey, { encoding: 'utf8', mode: 0o600 })
    publicKeyPem = publicKey
    created = true
  }

  mkdirSync(path.dirname(resolvedPublic), { recursive: true })
  writeFileSync(resolvedPublic, publicKeyPem, 'utf8')

  return {
    created,
    privateKeyPath: resolvedPrivate,
    publicKeyPath: resolvedPublic,
    keyId: computeKeyId(publicKeyPem),
    publicKeyPem
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  const result = initAnalysisRulesKeyPair(args)
  console.log(result.created ? '已生成新的 Ed25519 离线签名密钥对。' : '检测到已有私钥，未覆盖（如需重生成请传 --force），已同步导出公钥。')
  console.log(`私钥路径（严禁提交至 Git）：${result.privateKeyPath}`)
  console.log(`客户端公钥路径：${result.publicKeyPath}`)
  console.log(`公钥指纹 keyId：${result.keyId}`)
  console.log('请同步将公钥复制到后台仓库 server/analysis-rules-public-key.pem。')
}
