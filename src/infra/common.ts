export class Problem extends Error {
  constructor(
    message: string,
    readonly stage = '配置',
    readonly retry = false,
    readonly code = 'invalid',
    readonly retryAfterMs?: number,
  ) {
    super(message)
  }
}
export function assert(ok: unknown, message: string, stage = '配置'): asserts ok {
  if (!ok) throw new Problem(message, stage)
}
export const plain = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
export const safeName = (s: string) =>
  /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(s) &&
  !Object.hasOwn(Object.prototype, s) &&
  !['prototype', '__proto__'].includes(s)
export const pathOK = (s: string) =>
  s.length < 256 && s.split('.').every((p) => safeName(p) || /^\d+$/.test(p))
export function read(value: any, path?: string) {
  if (!path) return value
  for (const p of path.split('.'))
    value = value != null && Object.hasOwn(value, p) ? value[p] : undefined
  return value
}
export function explain(error: unknown, stage = '运行') {
  const p = error instanceof Problem ? error : null
  return p
    ? p.stage + ' · ' + p.message
    : stage +
        ' · ' +
        (error instanceof Error && error.name === 'AbortError'
          ? '已取消'
          : '操作失败，请检查权限、网络或服务状态')
}
export function signalTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal, label: string) {
  return new Promise<T>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    const timer = setTimeout(() => {
      done()
      reject(new Problem('等待超时', label, true, 'timeout'))
    }, ms)
    function cancel() {
      done()
      reject(new DOMException('已取消', 'AbortError'))
    }
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    p.then(
      (v) => {
        done()
        resolve(v)
      },
      (e) => {
        done()
        reject(e)
      },
    )
  })
}
export function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(timer)
      reject(new DOMException('已取消', 'AbortError'))
    }
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
}
export function limitTree(value: unknown, depth = 0) {
  assert(depth < 20, 'JSON 层级过深')
  if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      assert(!['constructor', 'prototype', '__proto__'].includes(k), '不允许的属性名')
      limitTree(v, depth + 1)
    }
}
export function urlOf(raw: string, ws = false) {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Problem('请填写完整的服务地址')
  }
  assert(
    (ws ? ['ws:', 'wss:'] : ['https:', 'http:']).includes(u.protocol),
    ws ? '需要 ws:// 或 wss:// 地址' : '需要 http:// 或 https:// 地址',
  )
  assert(!u.username && !u.password && !u.hash, '地址不能含用户名、密码或片段')
  for (const k of u.searchParams.keys())
    assert(
      !/(?:token|key|password|secret|signature|authorization|credential|^sig$|^auth$|session_cookie)/i.test(
        k,
      ),
      '请使用独立凭据字段，不要在地址中填写密钥',
    )
  return u
}
export const hostPattern = (raw: string) => {
  const u = new URL(raw)
  return u.protocol + '//' + u.hostname + '/*'
}
export const accessFor = (url: string, exchange = false) => {
  const host = hostPattern(url)
  return exchange ? [host, host.replace(/^ws/, 'http')] : [host]
}
export const uuid = () => crypto.randomUUID() as string
