import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'

const workerFile = fileURLToPath(new URL('./plannerWorker.js', import.meta.url))

export class CraftingTaskManager {
  constructor() { this.tasks = new Map() }

  start({ request, dataset, priceMap, priceTime, options = {}, onEvent, prepareRequest = null }) {
    const taskId = randomUUID()
    const abortController = new AbortController()
    const task = { worker: null, abortController, onEvent, cancelled: false }
    this.tasks.set(taskId, task)

    const launchWorker = (finalRequest) => {
      if (task.cancelled || !this.tasks.has(taskId)) return
      const worker = new Worker(workerFile)
      task.worker = worker
      worker.on('message', (message) => {
        if (message.taskId !== taskId || !this.tasks.has(taskId) || task.cancelled) return
        onEvent?.(message)
        if (['complete', 'error', 'cancelled'].includes(message.type)) this.finish(taskId)
      })
      worker.on('error', (error) => {
        if (!this.tasks.has(taskId) || task.cancelled) return
        onEvent?.({ type: 'error', taskId, error: error.message })
        this.finish(taskId)
      })
      worker.postMessage({ type: 'plan', taskId, request: finalRequest, dataset, priceMap, priceTime, options })
    }

    if (typeof prepareRequest === 'function') {
      Promise.resolve()
        .then(async () => {
          if (task.cancelled || !this.tasks.has(taskId)) return
          const prepared = await prepareRequest({
            signal: abortController.signal,
            onProgress: (progress) => {
              if (task.cancelled || !this.tasks.has(taskId)) return
              onEvent?.({ type: 'progress', taskId, progress })
            }
          })
          if (task.cancelled || !this.tasks.has(taskId)) return
          launchWorker(prepared || request)
        })
        .catch((error) => {
          if (!this.tasks.has(taskId) || task.cancelled || abortController.signal.aborted) return
          onEvent?.({ type: 'error', taskId, error: error?.message || '准备试算参数失败' })
          this.finish(taskId)
        })
    } else {
      launchWorker(request)
    }
    return taskId
  }

  finish(taskId) {
    const task = this.tasks.get(taskId)
    if (!task) return false
    this.tasks.delete(taskId)
    try { task.abortController?.abort() } catch { /* ignore */ }
    if (task.worker) {
      task.worker.terminate().catch(() => { /* 终止已退出或异常 worker 时的清理错误可忽略 */ })
    }
    return true
  }

  cancel(taskId) {
    const task = this.tasks.get(taskId)
    if (!task) return false
    task.cancelled = true
    try { task.abortController?.abort() } catch { /* ignore */ }
    if (task.worker) {
      task.worker.postMessage({ type: 'cancel', taskId })
      setTimeout(() => this.finish(taskId), 250)
    } else {
      this.tasks.delete(taskId)
    }
    task.onEvent?.({ type: 'cancelled', taskId })
    return true
  }

  cleanup() {
    for (const taskId of [...this.tasks.keys()]) this.finish(taskId)
  }
}
