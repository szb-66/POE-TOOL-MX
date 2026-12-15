import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveTemplatePreviewUrl } from '../src/components/configuration/templatePreviewUrl.js'
import { resolveLocalMediaFile } from '../electron/modules/window/localMediaProtocol.js'

test('resolveTemplatePreviewUrl 正确转换国际服、国服、开发态及特殊字符路径为 exile-media 地址', () => {
  // 国际服打包态与开发态（全部四类模板）
  for (const fileName of [
    'stash_title.png',
    'inventory_title.png',
    'junfeng_reward_title.png',
    'allflame_receiver_title.png',
    'stash_title.dev.png',
    'inventory_title.dev.png'
  ]) {
    const intlPath = `C:\\Users\\Alice\\AppData\\Roaming\\流放助手\\servers\\international\\templates\\${fileName}`
    assert.equal(
      resolveTemplatePreviewUrl(intlPath),
      `exile-media://templates/international/${fileName}`
    )
  }

  // 国服及旧版共享模板路径
  assert.equal(
    resolveTemplatePreviewUrl('C:\\Users\\Alice\\AppData\\Roaming\\流放助手\\templates\\stash_title.png'),
    'exile-media://templates/stash_title.png'
  )
  assert.equal(
    resolveTemplatePreviewUrl('C:\\Users\\Alice\\AppData\\Roaming\\流放助手\\templates\\inventory_title.dev.png'),
    'exile-media://templates/inventory_title.dev.png'
  )

  // Windows 用户名含空格、#、% 等特殊字符时不被错误截断
  assert.equal(
    resolveTemplatePreviewUrl(
      'C:\\Users\\My #1 User 100%\\AppData\\Roaming\\流放助手\\servers\\international\\templates\\stash_title.png',
      { version: '2026-12-15T15:00:00.000Z' }
    ),
    'exile-media://templates/international/stash_title.png?v=2026-12-15T15%3A00%3A00.000Z'
  )

  // 历史 file:// URL（含百分号编码与旧 query）也能升级为 exile-media://
  assert.equal(
    resolveTemplatePreviewUrl(
      'file:///C:/Users/A/AppData/Roaming/%E6%B5%81%E6%94%BE%E5%8A%A9%E6%89%8B/servers/international/templates/inventory_title.png?v=old',
      { version: 12345 }
    ),
    'exile-media://templates/international/inventory_title.png?v=12345'
  )

  // 已是 exile-media / https / data / blob 时直接透传且不破坏 data/blob
  assert.equal(
    resolveTemplatePreviewUrl('exile-media://templates/international/stash_title.png', { version: 99 }),
    'exile-media://templates/international/stash_title.png?v=99'
  )
  assert.equal(
    resolveTemplatePreviewUrl('exile-media://templates/international/stash_title.png?foo=1', { version: 99 }),
    'exile-media://templates/international/stash_title.png?foo=1&v=99'
  )
  assert.equal(
    resolveTemplatePreviewUrl('data:image/png;base64,AAAA', { version: 99 }),
    'data:image/png;base64,AAAA'
  )
  assert.equal(
    resolveTemplatePreviewUrl('blob:http://localhost:5173/1234', { version: 99 }),
    'blob:http://localhost:5173/1234'
  )

  // 非 templates 目录的本地路径回退为按段编码的 file:/// 地址
  assert.equal(
    resolveTemplatePreviewUrl('D:\\Custom #1\\100% dir\\title.png', { version: 'v1' }),
    'file:///D:/Custom%20%231/100%25%20dir/title.png?v=v1'
  )

  // 空值与非法后缀/路径穿越不映射为 exile-media://templates
  assert.equal(resolveTemplatePreviewUrl(''), '')
  assert.doesNotMatch(
    resolveTemplatePreviewUrl('C:\\Users\\A\\AppData\\Roaming\\流放助手\\servers\\international\\templates\\evil.html'),
    /^exile-media:\/\//
  )
  assert.doesNotMatch(
    resolveTemplatePreviewUrl('C:\\Users\\A\\AppData\\Roaming\\流放助手\\templates\\..'),
    /^exile-media:\/\//
  )
})

test('resolveTemplatePreviewUrl 与 localMediaProtocol 端到端闭环解析双服模板文件', async t => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-preview-e2e-'))
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

  const userDataPath = path.join(tmpRoot, 'User #1 100%', '流放助手')
  const files = [
    path.join(userDataPath, 'templates', 'stash_title.png'),
    path.join(userDataPath, 'templates', 'inventory_title.dev.png'),
    path.join(userDataPath, 'servers', 'international', 'templates', 'stash_title.png'),
    path.join(userDataPath, 'servers', 'international', 'templates', 'inventory_title.png'),
    path.join(userDataPath, 'servers', 'international', 'templates', 'junfeng_reward_title.png'),
    path.join(userDataPath, 'servers', 'international', 'templates', 'stash_title.dev.png')
  ]

  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from('png-bytes'))
  }

  for (const file of files) {
    const previewUrl = resolveTemplatePreviewUrl(file, { version: '2026-12-15T15:10:00.000Z' })
    assert.ok(previewUrl.startsWith('exile-media://templates/'), `应生成 exile-media 协议 URL: ${previewUrl}`)
    const resolved = resolveLocalMediaFile(previewUrl, { userDataPath })
    assert.equal(resolved.ok, true, `协议处理器应放行并命中文件: ${previewUrl}`)
    assert.equal(resolved.filePath.toLowerCase(), fs.realpathSync(file).toLowerCase())
  }
})

test('index.html CSP 放行 exile-media 且 TemplateCaptureConfigurationField 使用安全预览地址与失败兜底', () => {
  const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.match(indexHtml, /img-src[^;]*exile-media:/)
  assert.match(indexHtml, /media-src[^;]*exile-media:/)
  assert.match(indexHtml, /img-src[^;]*price-check-image:/)

  const fieldSource = fs.readFileSync(
    new URL('../src/components/configuration/TemplateCaptureConfigurationField.vue', import.meta.url),
    'utf8'
  )
  assert.match(fieldSource, /resolveTemplatePreviewUrl/)
  assert.doesNotMatch(fieldSource, /`file:\/\/\/\$\{/)
  assert.match(fieldSource, /@error=/)
  assert.match(fieldSource, /@load=/)
  assert.match(fieldSource, /模板图片加载失败/)
})
