import { solvePuzzle } from '../../domains/puzzle/solver.js'
import { emptyResult } from './stateNormalizers.js'

function waitForNextPaint() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    } else {
      setTimeout(resolve, 16)
    }
  })
}

export function createPuzzleSolverController({
  executing,
  solving,
  result,
  error,
  solutionIndex,
  counts,
  availableSlots,
  edges,
  rewardStrategy
}) {
  let solveRequestId = 0
  let activeSolve = null

  function invalidatePendingSolve() {
    solveRequestId += 1
    activeSolve?.cancel()
    activeSolve = null
    solving.value = false
  }

  function solveWithWorker(requestId, input) {
    if (typeof Worker !== 'function') return Promise.resolve(solvePuzzle(input))
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('../../domains/puzzle/solverWorker.js', import.meta.url), { type: 'module' })
      let settled = false
      const finish = (callback, value) => {
        if (settled) return
        settled = true
        worker.terminate()
        if (activeSolve?.requestId === requestId) activeSolve = null
        callback(value)
      }
      activeSolve = {
        requestId,
        cancel: () => finish(resolve, null)
      }
      worker.onmessage = ({ data }) => {
        if (Number(data?.requestId) !== requestId) return
        if (data?.error) finish(reject, new Error(data.error))
        else finish(resolve, data?.result || null)
      }
      worker.onerror = event => finish(reject, new Error(event?.message || '海图求解 Worker 运行失败'))
      try {
        worker.postMessage({ requestId, input })
      } catch (caught) {
        finish(reject, caught)
      }
    })
  }

  async function recompute() {
    if (executing.value) {
      invalidatePendingSolve()
      return null
    }
    const requestId = ++solveRequestId
    activeSolve?.cancel()
    activeSolve = null
    solving.value = true
    try {
      // 先绘制 loading，再把可序列化快照交给 Worker；Node 测试环境走同步适配。
      await waitForNextPaint()
      if (requestId !== solveRequestId || executing.value) return null
      const input = JSON.parse(JSON.stringify({
        counts: counts.value,
        slots: availableSlots.value,
        edges: edges.value,
        strategy: rewardStrategy.value,
        solutionLimit: 100
      }))
      const solved = await solveWithWorker(requestId, input)
      if (!solved || requestId !== solveRequestId || executing.value) return null
      result.value = solved
      if (error.value?.code === 'PUZZLE_SOLVER_FAILED') error.value = null
      solutionIndex.value = Math.min(solutionIndex.value, Math.max(0, result.value.solutions.length - 1))
      return solved
    } catch (caught) {
      if (requestId !== solveRequestId) return null
      result.value = emptyResult()
      error.value = { code: 'PUZZLE_SOLVER_FAILED', message: caught?.message || '海图方案计算失败' }
      return null
    } finally {
      if (requestId === solveRequestId) solving.value = false
    }
  }

  return {
    invalidatePendingSolve,
    recompute
  }
}
