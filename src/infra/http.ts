import { assert, Problem } from './common'
export async function request(url: string, init: RequestInit, stage: string) {
  let r: Response
  try {
    r = await fetch(url, {
      ...init,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
  } catch {
    throw new Problem('无法连接，检查网络、目标地址和站点授权', stage, true, 'network')
  }
  if (!r.ok) {
    const header = r.headers.get('Retry-After')
    const after = header
      ? /^\d+$/.test(header)
        ? Number(header) * 1000
        : Date.parse(header) - Date.now()
      : NaN
    void r.body?.cancel()
    throw new Problem(
      'HTTP ' +
        r.status +
        (r.status === 401 || r.status === 403
          ? '，请核对密钥和访问权限'
          : r.status === 429
            ? '，请求受限'
            : ''),
      stage,
      r.status === 429 || r.status >= 500,
      String(r.status),
      Number.isFinite(after) && after > 0 ? Math.min(after, 300000) : undefined,
    )
  }
  return r
}
export async function* bodyChunks(r: Response, max = 2_000_000) {
  assert(r.body, '缺少响应正文', '响应')
  const reader = r.body.getReader(),
    decoder = new TextDecoder()
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      assert(size <= max, '响应超过大小限制', '响应')
      yield decoder.decode(value, { stream: true })
    }
    const tail = decoder.decode()
    if (tail) yield tail
  } finally {
    void reader.cancel().catch(() => {})
  }
}
export async function bodyText(r: Response, max?: number) {
  let result = ''
  for await (const part of bodyChunks(r, max)) result += part
  return result
}
export async function* eventRecords(r: Response, sse: boolean, max = Infinity) {
  let event = ''
  let afterCR = false
  let pending = '',
    data: string[] = [],
    size = 0
  for await (const part of bodyChunks(r, max)) {
    if (!part) continue
    // SSE accepts CR, LF and CRLF, including CRLF split across reads.
    if (sse) {
      const chunk = afterCR && part.startsWith('\n') ? part.slice(1) : part
      pending += chunk.replace(/\r\n?/g, '\n')
      afterCR = part.endsWith('\r')
    } else pending += part
    let n: number
    while ((n = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, n).replace(/\r$/, '')
      pending = pending.slice(n + 1)
      if (!sse) {
        if (line.trim()) yield { event, data: line }
        continue
      }
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) {
        size += line.length
        assert(size <= 1048576, '单个事件过长', '事件')
        data.push(line.slice(5).replace(/^ /, ''))
      } else if (!line) {
        if (data.length || event === 'error') yield { event, data: data.join('\n') }
        event = ''
        data = []
        size = 0
      }
    }
    assert(pending.length < 1_000_000 && data.length <= 4096, '单个事件过长', '事件')
  }
  if (!sse && pending.trim()) yield { event, data: pending }
}
export async function* records(r: Response, sse: boolean, max = Infinity) {
  for await (const part of eventRecords(r, sse, max)) if (part.data) yield part.data
}
