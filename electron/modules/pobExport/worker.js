import { parentPort, workerData } from 'node:worker_threads'
import { serializePobError } from './errors.js'
// Third-party converters can log raw input on failure. Keep it inside this worker.
console.log = console.error = () => {}

const { convertBuild, getActiveConverterRuntimeMeta } = await import('./converter.js')

if (workerData?.persistent) {
  parentPort.on('message', (message) => {
    const id = message?.id
    if (message?.type === 'stats') {
      parentPort.postMessage({ id, result: getActiveConverterRuntimeMeta() })
      return
    }
    try {
      const result = convertBuild(message?.payload)
      parentPort.postMessage({ id, result })
    } catch (error) {
      parentPort.postMessage({ id, error: serializePobError(error) })
    }
  })
} else {
  try {
    parentPort.postMessage({ result: convertBuild(workerData) })
  } catch (error) {
    parentPort.postMessage({ error: serializePobError(error) })
  }
}
