import { spawn } from 'node:child_process'

export const CRAFTING_PYTHON_MODULES = Object.freeze(['pynput', 'pyperclip'])
export const STASH_TAB_CRAFTING_MODULES = Object.freeze(['rapidocr', 'onnxruntime', 'cv2', 'mss', 'numpy'])
export const DEFAULT_NATIVE_THREAD_ENV = Object.freeze({
  OPENBLAS_NUM_THREADS: '1',
  OMP_NUM_THREADS: '1',
  MKL_NUM_THREADS: '1',
  NUMEXPR_NUM_THREADS: '1'
})

export function withDefaultNativeThreadEnv(env = process.env) {
  const merged = env && typeof env === 'object' ? { ...env } : {}
  for (const [key, value] of Object.entries(DEFAULT_NATIVE_THREAD_ENV)) {
    if (!merged[key]) merged[key] = value
  }
  return merged
}

export function resolveCraftingPython(python, requireStashTabOcr = false) {
  if (typeof python?.detectPythonPathWithModules !== 'function') return null
  const modules = requireStashTabOcr
    ? [...CRAFTING_PYTHON_MODULES, ...STASH_TAB_CRAFTING_MODULES]
    : [...CRAFTING_PYTHON_MODULES]
  return python.detectPythonPathWithModules(modules)
}

export async function resolveCraftingPythonAsync(python, requireStashTabOcr = false) {
  const modules = requireStashTabOcr
    ? [...CRAFTING_PYTHON_MODULES, ...STASH_TAB_CRAFTING_MODULES]
    : [...CRAFTING_PYTHON_MODULES]
  if (typeof python?.resolvePythonRuntimeAsync === 'function') {
    const runtime = await python.resolvePythonRuntimeAsync(modules)
    return runtime?.path || null
  }
  return resolveCraftingPython(python, requireStashTabOcr)
}

export function createPythonProcess({
  pythonPath,
  scriptPath,
  args = [],
  stdin = 'ignore',
  enableParsePipe = false,
  spawnProcess = spawn,
  env = process.env
}) {
  const effectiveStdin = enableParsePipe && stdin === 'ignore' ? 'pipe' : stdin
  const child = spawnProcess(pythonPath, [scriptPath, ...args], {
    shell: false,
    windowsHide: true,
    env: {
      ...withDefaultNativeThreadEnv(env),
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      ...(enableParsePipe ? { POE_PARSE_TRANSPORT: 'pipe' } : {})
    },
    stdio: [effectiveStdin, 'pipe', 'pipe']
  })

  const started = new Promise((resolve, reject) => {
    const onSpawn = () => {
      child.removeListener('error', onStartupError)
      resolve(child)
    }
    const onStartupError = (error) => {
      child.removeListener('spawn', onSpawn)
      reject(error)
    }
    child.once('spawn', onSpawn)
    child.once('error', onStartupError)
  })

  return { process: child, started }
}

export async function startPythonProcess(options) {
  const launch = createPythonProcess(options)
  await launch.started
  return launch.process
}
