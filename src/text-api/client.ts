import { assert, plain, Problem, signalTimeout } from '../infra/common'
import { request } from '../infra/http'
import type { TextProfile, TextKeys } from './profile'
import { authFor, prepareText, textKeys, isDash } from './profile'
import { presetFor } from './presets'
import { readOutput } from './response'
export { checkText, textProfile, textURL } from './profile'

export function textRequest(row: TextProfile, keys: TextKeys | string, system: string, user: string) {
  const { url, body } = prepareText(row, system, user),
    u = new URL(url)
  const credentials = textKeys(row, keys)
  const { protocol } = presetFor(row.preset)
  const sse =
    row.stream ||
    isDash(protocol) ||
    (protocol === 'gemini' && u.pathname.endsWith(':streamGenerateContent'))
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: sse ? 'text/event-stream' : 'application/json',
  })
  const auth = authFor(row)
  if (credentials.api_key) headers.set(auth.name, auth.prefix + credentials.api_key)
  if (protocol === 'messages') headers.set('anthropic-version', '2023-06-01')
  if (isDash(protocol)) headers.set('X-DashScope-SSE', 'enable')
  for (const [name, header] of Object.entries(row.headers ?? {}))
    headers.set(name, typeof header === 'string' ? header : credentials[header.$credential])
  return { url, headers, body, protocol, sse }
}

export async function completion(
  row: TextProfile,
  keys: TextKeys | string,
  system: string,
  user: string,
  outer: AbortSignal,
) {
  outer.throwIfAborted()
  const { url, headers, body, protocol, sse } = textRequest(row, keys, system, user)
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  outer.addEventListener('abort', abort, { once: true })
  async function run() {
    const res = await request(
      url,
      { method: 'POST', headers, signal: ctrl.signal, body: JSON.stringify(body) },
      '文本 API',
    )
    return readOutput(protocol, res, sse)
  }
  try {
    return await signalTimeout(run(), row.timeoutMs ?? 90000, outer, '文本 API')
  } catch (e) {
    if (outer.aborted) throw new Problem('已取消', '文本 API')
    throw e instanceof Problem ? e : new Problem('响应格式或连接异常', '文本 API')
  } finally {
    abort()
    outer.removeEventListener('abort', abort)
  }
}

export async function probeText(row: TextProfile, keys: TextKeys, signal: AbortSignal) {
  const reply = await completion(
    row,
    keys,
    'Return exactly one JSON object.',
    'Reply with this JSON: {"ok":true}',
    signal,
  )
  const json = reply.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? reply
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {}
  assert(
    plain(value) && value.ok === true && Object.keys(value).length === 1,
    '模型未按要求返回 {"ok":true}，请检查模型及参数',
    '文本 API',
  )
}
