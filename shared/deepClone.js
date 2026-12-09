/**
 * Pure ECMAScript deep clone helper safe inside minimal vm.createContext() sandboxes
 * where host/Web APIs like structuredClone are intentionally absent.
 */
export function deepClone(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value)

  if (Array.isArray(value)) {
    const out = new Array(value.length)
    seen.set(value, out)
    for (let i = 0; i < value.length; i += 1) {
      if (i in value) out[i] = deepClone(value[i], seen)
    }
    return out
  }

  const tag = Object.prototype.toString.call(value)
  if (tag === '[object Date]') return new Date(value.getTime())
  if (tag === '[object RegExp]') {
    const cloned = new RegExp(value.source, value.flags)
    cloned.lastIndex = value.lastIndex
    return cloned
  }
  if (tag === '[object Map]') {
    const out = new Map()
    seen.set(value, out)
    for (const [k, v] of value.entries()) {
      out.set(deepClone(k, seen), deepClone(v, seen))
    }
    return out
  }
  if (tag === '[object Set]') {
    const out = new Set()
    seen.set(value, out)
    for (const item of value.values()) {
      out.add(deepClone(item, seen))
    }
    return out
  }
  if (tag === '[object ArrayBuffer]') {
    return value.slice(0)
  }
  if (ArrayBuffer.isView(value)) {
    if (tag === '[object DataView]') {
      return new DataView(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
    }
    return new value.constructor(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
  }

  const out = Object.getPrototypeOf(value) === null ? Object.create(null) : {}
  seen.set(value, out)
  const keys = Object.keys(value)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    out[key] = deepClone(value[key], seen)
  }
  return out
}
