import { Worker } from 'node:worker_threads'
import { PobExportError } from './errors.js'

const WORKER_TIMEOUT_MS = 60000

let sharedWorker = null
let requestSeq = 0
let inFlight = null
const queue = []

function resetWorker(failureError) {
  const worker = sharedWorker
  sharedWorker = null
  if (worker) {
    worker.removeAllListeners()
    void worker.terminate()
  }
  if (inFlight) {
    const current = inFlight
    inFlight = null
    clearTimeout(current.timer)
    current.reject(failureError || new PobExportError('CONVERSION_FAILED', '构筑转换进程提前退出'))
  }
  if (queue.length) pumpQueue()
}

function ensureWorker() {
  if (sharedWorker) return sharedWorker
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: { persistent: true }
  })
  worker.on('message', (message) => {
    if (!inFlight || message?.id !== inFlight.id) return
    const current = inFlight
    inFlight = null
    clearTimeout(current.timer)
    if (!queue.length) worker.unref()
    if (message.error) {
      current.reject(new PobExportError(message.error.code, message.error.message, message.error.details))
    } else {
      current.resolve(message.result)
    }
    pumpQueue()
  })
  worker.on('error', () => {
    resetWorker(new PobExportError('CONVERSION_FAILED', '构筑转换失败，请检查角色数据后重试'))
  })
  worker.on('exit', () => {
    if (sharedWorker === worker) {
      resetWorker(new PobExportError('CONVERSION_FAILED', '构筑转换进程提前退出'))
    }
  })
  worker.unref()
  sharedWorker = worker
  return worker
}

function pumpQueue() {
  if (inFlight || !queue.length) return
  const next = queue.shift()
  const worker = ensureWorker()
  const id = ++requestSeq
  worker.ref()
  const timer = setTimeout(() => {
    resetWorker(new PobExportError('CONVERSION_FAILED', '构筑转换超时，请重试'))
  }, WORKER_TIMEOUT_MS)
  inFlight = { id, timer, resolve: next.resolve, reject: next.reject }
  try {
    worker.postMessage(next.message(id))
  } catch {
    resetWorker(new PobExportError('CONVERSION_FAILED', '构筑转换失败，请检查角色数据后重试'))
  }
}

export function convertInWorker(data) {
  return new Promise((resolve, reject) => {
    queue.push({
      resolve,
      reject,
      message: (id) => ({ id, payload: data })
    })
    pumpQueue()
  })
}

export function getWorkerRuntimeMeta() {
  return new Promise((resolve, reject) => {
    queue.push({
      resolve,
      reject,
      message: (id) => ({ id, type: 'stats' })
    })
    pumpQueue()
  })
}

export function disposePobExportWorker() {
  while (queue.length) {
    const pending = queue.shift()
    pending.reject(new PobExportError('CONVERSION_FAILED', '构筑转换服务已停止'))
  }
  resetWorker(new PobExportError('CONVERSION_FAILED', '构筑转换服务已停止'))
}
