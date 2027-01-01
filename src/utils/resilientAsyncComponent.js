import { defineComponent, h } from 'vue'

const RECOVERABLE_IMPORT_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /outdated optimize dep/i,
  /loading chunk .* failed/i,
  /\b504\b/
]

export function isRecoverableAsyncImportError(error) {
  const message = typeof error === 'string'
    ? error
    : String(error?.message || error || '')
  return RECOVERABLE_IMPORT_ERROR_PATTERNS.some(pattern => pattern.test(message))
}

function createAsyncLoadErrorComponent({ label = '页面模块', onRetry = null } = {}) {
  return defineComponent({
    name: 'AsyncComponentLoadError',
    setup() {
      const handleRetry = () => {
        if (typeof onRetry === 'function') {
          onRetry()
          return
        }
        if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
          window.location.reload()
        }
      }
      const handleReload = () => {
        if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
          window.location.reload()
        }
      }

      return () => h(
        'div',
        {
          class: 'async-panel-load-error',
          role: 'alert',
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            minHeight: '220px',
            padding: '24px',
            borderRadius: '8px',
            border: '1px solid var(--border-base)',
            background: 'var(--surface-1, var(--bg-primary))',
            color: 'var(--text-primary)',
            textAlign: 'center'
          }
        },
        [
          h('strong', { style: { fontSize: '15px' } }, `${label}加载失败`),
          h(
            'p',
            { style: { margin: 0, fontSize: '13px', color: 'var(--text-secondary)', maxWidth: '460px', lineHeight: 1.6 } },
            '可能因模块依赖更新或资源暂未就绪导致加载中断，可重试加载或刷新页面恢复。'
          ),
          h(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '4px' } },
            [
              typeof onRetry === 'function'
                ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'el-button el-button--primary el-button--small',
                    style: { cursor: 'pointer' },
                    onClick: handleRetry
                  },
                  '重试加载'
                )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  class: typeof onRetry === 'function' ? 'el-button el-button--small' : 'el-button el-button--primary el-button--small',
                  style: { cursor: 'pointer' },
                  onClick: handleReload
                },
                '刷新页面'
              )
            ].filter(Boolean)
          )
        ]
      )
    }
  })
}

export function createResilientAsyncLoader(
  loader,
  {
    label = '页面模块',
    maxRetries = 2,
    retryDelayMs = 250,
    onRetry = null,
    schedule = (fn, delay) => setTimeout(fn, delay)
  } = {}
) {
  return {
    loader,
    errorComponent: createAsyncLoadErrorComponent({ label, onRetry }),
    onError(error, retry, fail, attempts) {
      if (attempts <= maxRetries && isRecoverableAsyncImportError(error)) {
        const delay = Math.max(0, Number(retryDelayMs) || 0) * attempts
        if (delay > 0) schedule(retry, delay)
        else retry()
        return
      }
      fail()
    }
  }
}
