import { Worker } from 'node:worker_threads'

const DEFAULT_WORKER_TIMEOUT_MS = 30_000
const IDLE_TERMINATE_MS = 2_000
const WORKER_SCRIPT_URL = new URL('./assetLoaderWorker.js', import.meta.url)

let sharedWorker = null
let requestSeq = 0
let inFlight = null
let idleTimer = null
const queue = []

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleTerminate() {
  clearIdleTimer()
  if (!sharedWorker || inFlight || queue.length) return
  sharedWorker.unref()
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (sharedWorker && !inFlight && !queue.length) {
      const worker = sharedWorker
      sharedWorker = null
      worker.removeAllListeners()
      void worker.terminate().catch(() => {})
    }
  }, IDLE_TERMINATE_MS)
  idleTimer.unref?.()
}

function resetWorker(error) {
  clearIdleTimer()
  const worker = sharedWorker
  sharedWorker = null
  if (worker) {
    worker.removeAllListeners()
    void worker.terminate().catch(() => {})
  }
  if (inFlight) {
    const current = inFlight
    inFlight = null
    clearTimeout(current.timer)
    current.reject(error || new Error('valuableBases asset worker exited early'))
  }
  if (queue.length) pumpQueue()
}

function ensureWorker() {
  if (sharedWorker) return sharedWorker
  const worker = new Worker(WORKER_SCRIPT_URL)
  worker.on('message', (message) => {
    if (!inFlight || message?.id !== inFlight.id) return
    const current = inFlight
    inFlight = null
    clearTimeout(current.timer)
    if (message.ok) current.resolve(message.result)
    else current.reject(new Error(message?.error || 'valuableBases asset worker failed'))
    if (queue.length) pumpQueue()
    else scheduleIdleTerminate()
  })
  worker.on('error', (error) => {
    if (sharedWorker === worker) resetWorker(error)
  })
  worker.on('exit', (code) => {
    if (sharedWorker === worker) {
      resetWorker(new Error(`valuableBases asset worker exited early with code ${code}`))
    }
  })
  worker.unref()
  sharedWorker = worker
  return worker
}

function pumpQueue() {
  if (inFlight || !queue.length) return
  clearIdleTimer()
  const next = queue.shift()
  let worker
  try {
    worker = ensureWorker()
  } catch (error) {
    next.reject(error)
    if (queue.length) pumpQueue()
    return
  }
  const id = ++requestSeq
  worker.ref()
  const timer = setTimeout(() => {
    resetWorker(new Error(`valuableBases asset worker timed out (${next.payload?.task || 'unknown'})`))
  }, next.timeoutMs)
  timer.unref?.()
  inFlight = { id, timer, resolve: next.resolve, reject: next.reject }
  try {
    worker.postMessage({ id, payload: next.payload })
  } catch (error) {
    resetWorker(error)
  }
}

/**
 * 复用单工作线程串行执行大 JSON 资产读取与精简提取，既避免阻塞 Electron 主事件循环，
 * 又防止并发起多个 Worker 造成内存峰值抖动；空闲 2s 自动退出不常驻占内存。
 */
export function runValuableBasesAssetWorker(payload, { timeoutMs = DEFAULT_WORKER_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    queue.push({ payload, timeoutMs, resolve, reject })
    pumpQueue()
  })
}
