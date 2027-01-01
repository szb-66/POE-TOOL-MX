import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import {
  createResilientAsyncLoader,
  isRecoverableAsyncImportError
} from '../src/utils/resilientAsyncComponent.js'
import { loadSkillCatalog } from '../src/domains/story/skillCatalog.js'

const source = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('isRecoverableAsyncImportError 仅放行动态导入/依赖刷新类瞬时错误', () => {
  assert.equal(
    isRecoverableAsyncImportError(new TypeError('Failed to fetch dynamically imported module: http://localhost:3000/src/domains/settings/FeedbackSettings.vue')),
    true
  )
  assert.equal(
    isRecoverableAsyncImportError(new Error('504 (Outdated Optimize Dep)')),
    true
  )
  assert.equal(
    isRecoverableAsyncImportError(new Error('Importing a module script failed.')),
    true
  )
  assert.equal(
    isRecoverableAsyncImportError(new Error('Loading chunk 42 failed.')),
    true
  )
  assert.equal(
    isRecoverableAsyncImportError(new ReferenceError('foo is not defined')),
    false
  )
  assert.equal(isRecoverableAsyncImportError(null), false)
})

test('createResilientAsyncLoader 对可恢复加载失败按次数退避重试，超限或不可恢复错误立即失败并渲染兜底组件', () => {
  const scheduled = []
  let retryCalls = 0
  let failCalls = 0
  let userRetryCalls = 0

  const options = createResilientAsyncLoader(
    () => Promise.resolve({ default: {} }),
    {
      label: '覆盖层设置',
      maxRetries: 2,
      retryDelayMs: 200,
      onRetry: () => { userRetryCalls += 1 },
      schedule: (fn, delay) => {
        scheduled.push(delay)
        fn()
      }
    }
  )

  const retry = () => { retryCalls += 1 }
  const fail = () => { failCalls += 1 }
  const fetchErr = new TypeError('Failed to fetch dynamically imported module: http://localhost:3000/src/domains/settings/panels/OverlaySettingsPanel.vue')

  options.onError(fetchErr, retry, fail, 1)
  options.onError(fetchErr, retry, fail, 2)
  options.onError(fetchErr, retry, fail, 3)

  assert.deepEqual(scheduled, [200, 400])
  assert.equal(retryCalls, 2)
  assert.equal(failCalls, 1)

  // 非网络/动态导入类错误不应重试
  options.onError(new SyntaxError('Unexpected token'), retry, fail, 1)
  assert.equal(retryCalls, 2)
  assert.equal(failCalls, 2)

  // 兜底组件应单根节点、包含明确模块名与重试按钮，且不依赖 Element Plus
  assert.ok(options.errorComponent && typeof options.errorComponent.setup === 'function')
  const render = options.errorComponent.setup()
  const vnode = render()
  assert.equal(vnode.type, 'div')
  assert.equal(vnode.props?.role, 'alert')
  const titleNode = vnode.children[0]
  assert.equal(titleNode.children, '覆盖层设置加载失败')
  const actionsNode = vnode.children[2]
  const retryBtn = actionsNode.children.find(child => child.children === '重试加载')
  assert.ok(retryBtn, '应渲染“重试加载”按钮')
  retryBtn.props.onClick()
  assert.equal(userRetryCalls, 1)
})

test('SettingsView 全部 6 个异步设置面板均接入 createResilientAsyncLoader 与重试回调', () => {
  const settingsView = source('../src/domains/settings/SettingsView.vue')
  assert.match(settingsView, /import \{ createResilientAsyncLoader \} from '@\/utils\/resilientAsyncComponent'/)

  const asyncComponents = [
    'InterfaceDetectionSettings',
    'StashTabSelectionSettings',
    'FeedbackSettings',
    'AutomationSettingsPanel',
    'SystemSettingsPanel',
    'OverlaySettingsPanel'
  ]
  for (const name of asyncComponents) {
    const pattern = new RegExp(`const ${name} = defineAsyncComponent\\(createResilientAsyncLoader\\(`)
    assert.match(settingsView, pattern, `${name} 应通过 createResilientAsyncLoader 包装`)
  }
})

test('vite.config.js 开发态预构建显式包含 element-plus/es，避免 ElementPlusResolver 触发二次预构建与 504', () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { default: config } = await import('./vite.config.js')
    console.log(JSON.stringify(config.optimizeDeps))
  `], { cwd: new URL('..', import.meta.url), env, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  const optimizeDeps = JSON.parse(result.stdout)
  assert.ok(optimizeDeps.include.includes('element-plus'), '应预构建 element-plus')
  assert.ok(optimizeDeps.include.includes('element-plus/es'), '应预构建 element-plus/es 以匹配 ElementPlusResolver 输出')
  assert.ok(optimizeDeps.include.includes('element-plus/es/components/*/style/css'), '应预构建 Element Plus 组件样式')
})

test('skillCatalog.js 在 Vite 运行时省略 JSON import attribute 并在 Node 单测下保持可用', async () => {
  const src = source('../src/domains/story/skillCatalog.js')
  assert.match(src, /if \(typeof import\.meta\.env !== 'undefined'\)/)
  assert.match(src, /import\('\.\/skillCatalog\.json'\)/)
  assert.match(src, /import\('\.\/skillCatalog\.international\.json'\)/)

  const cn = await loadSkillCatalog('cn')
  const intl = await loadSkillCatalog('international')
  assert.ok(Array.isArray(cn?.skills) && cn.skills.length > 0)
  assert.ok(Array.isArray(intl?.skills) && intl.skills.length > 0)
})
