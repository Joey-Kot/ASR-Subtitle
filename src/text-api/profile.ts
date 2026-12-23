import type { Values } from '../asr/types'
import { assert, limitTree, plain, urlOf, uuid } from '../infra/common'
import { presetFor, type Preset, type Protocol } from './presets'

export type TextHeaders = Record<string, string | { $credential: string }>
export interface TextProfile {
  // Older saved connections have only endpoint (base URL), header and prefix.
  preset?: Preset['id']
  path?: string
  project?: string
  location?: string
  headers?: TextHeaders
  verified?: boolean
  timeoutMs?: number
  id: string
  revision: number
  label: string
  autoLabel?: boolean
  endpoint: string
  model: string
  stream: boolean
  extra: Values
  remember: boolean
  header: string
  prefix: string
}

export function textProfile(id: Preset['id'] = 'openai-compatible'): TextProfile {
  const preset = presetFor(id)
  return {
    id: uuid(),
    revision: 0,
    preset: id,
    label: preset.label,
    model: '',
    endpoint: '',
    path: '',
    project: '',
    location: '',
    header: preset.auth === 'bearer' ? 'Authorization' : preset.auth,
    prefix: preset.auth === 'bearer' ? 'Bearer ' : '',
    headers: {},
    extra: {},
    stream: false,
    remember: false,
    timeoutMs: 90000,
  }
}

const complete: Record<Protocol, RegExp> = {
  chat: /\/chat\/completions$/,
  responses: /\/responses$/,
  messages: /\/messages$/,
  gemini: /:(?:generateContent|streamGenerateContent)$/,
  dash_text: /\/generation$/,
  dash_multimodal: /\/generation$/,
  mini_max: /\/chatcompletion_v2$/,
}
function append(base: string, path: string) {
  const a = base.split('/').filter(Boolean),
    b = path.split('/').filter(Boolean)
  let n = Math.min(a.length, b.length)
  while (n && a.slice(-n).join('/') !== b.slice(0, n).join('/')) n--
  return '/' + [...a, ...b.slice(n)].join('/')
}
function substitute(path: string, row: TextProfile) {
  const result = path
    .replace(/%7B/gi, '{')
    .replace(/%7D/gi, '}')
    .replace(/\{(model|project|location)\}/g, (_, key: 'model' | 'project' | 'location') => {
      let value = row[key]?.trim()
      if (key === 'model') value = value?.replace(/^models\//, '')
      const label = { model: '模型', project: 'Google Cloud 项目', location: '区域' }[key]
      assert(value, '请填写' + label)
      assert(/^[a-zA-Z0-9_@.-]+$/.test(value) && !/^\.{1,2}$/.test(value), label + '不能用作路径参数')
      return value
    })
  assert(!/[{}]/.test(result), '端点中有未知占位符')
  return result
}

// Keep 0.1.1 proxy prefixes exactly as originally configured until re-saved.
export function textURL(input: TextProfile | string) {
  if (typeof input === 'string' || !input.preset) {
    const u = urlOf((typeof input === 'string' ? input : input.endpoint).trim())
    const path = u.pathname.replace(/\/+$/, '') || '/v1'
    u.pathname = complete.chat.test(path) ? path : path + '/chat/completions'
    return u.href
  }
  const row = input,
    preset = presetFor(row.preset)
  const override = row.path?.trim() || ''
  const full = /^https?:\/\//i.test(override)
  const u = urlOf(full ? override : row.endpoint.trim() || preset.base)
  const base = u.pathname.replace(/\/+$/, '')
  let path = full ? u.pathname : base || '/'
  if (!full && override) {
    assert(/^\/(?!\/)/.test(override) && !/[#\\]/.test(override), '端点路径须以 / 开头，或填写完整 URL')
    const [part, query] = override.split(/\?(.*)/s)
    path = append(base, part)
    if (query) u.search = substitute(query, row)
  } else if (!override && !complete[preset.protocol].test(base)) {
    const suffix =
      preset.id === 'vertex' && /\/publishers\/google$/.test(base)
        ? '/models/{model}:generateContent'
        : preset.path
    path = append(base, suffix)
  }
  u.pathname = substitute(path, row)
  if (u.search && /(?:\{|%7B)(model|project|location)(?:\}|%7D)/i.test(u.search))
    u.search = substitute(u.search, row)
  if (preset.protocol === 'gemini') {
    if (row.stream) u.pathname = u.pathname.replace(/:generateContent$/, ':streamGenerateContent')
    if (u.pathname.endsWith(':streamGenerateContent') && !u.searchParams.has('alt'))
      u.searchParams.set('alt', 'sse')
  }
  return urlOf(u.href).href
}

export function editProfile(row: TextProfile) {
  const draft = structuredClone(row)
  if (!draft.preset) {
    draft.preset = 'openai-compatible'
    const original = textURL(row)
    if (textURL(draft) !== original) draft.path = '/chat/completions'
    if (textURL(draft) !== original) draft.path = original
  }
  return draft
}

export const isDash = (protocol: Protocol) => protocol === 'dash_text' || protocol === 'dash_multimodal'

export function authFor(row: TextProfile) {
  const preset = presetFor(row.preset)
  if (preset.id === 'openai-compatible') return { name: row.header, prefix: row.prefix }
  return preset.auth === 'bearer'
    ? { name: 'Authorization', prefix: 'Bearer ' }
    : { name: preset.auth, prefix: '' }
}

const reservedHeader =
  /^(?:authorization|content-type|content-length|accept|accept-encoding|host|cookie2?|set-cookie|connection|transfer-encoding|origin|referer|user-agent|te|trailer|upgrade|keep-alive|expect|via|date|anthropic-version|x-dashscope-sse|(?:sec|proxy|access-control-request)-.*)$/i
const sensitive = /(?:key|token|secret|credential|auth|cookie|signature|password)/i
export function credentialHeaders(headers: TextHeaders = {}) {
  return Object.entries(headers)
    .flatMap(([k, v]) => (typeof v === 'string' ? [] : [[k.toLowerCase(), v.$credential]]))
    .sort()
}
export function credentialNames(headers: TextHeaders = {}) {
  assert(plain(headers), '额外请求头应为 JSON 对象')
  const aliases = new Set(['api_key'])
  for (const v of Object.values(headers)) {
    if (typeof v === 'string') continue
    assert(
      plain(v) &&
        Object.keys(v).length === 1 &&
        typeof v.$credential === 'string' &&
        /^[\w-]{1,64}$/.test(v.$credential) &&
        !Object.hasOwn(Object.prototype, v.$credential) &&
        v.$credential !== 'prototype',
      '额外请求头应填字符串或 {"$credential":"名称"}',
    )
    aliases.add(v.$credential)
  }
  return [...aliases]
}

function validateHeaders(row: TextProfile) {
  const { name, prefix } = authFor(row)
  assert(
    /^(authorization|(?:x-)?[a-z0-9-]*(key|token|auth)[a-z0-9-]*)$/i.test(name) &&
      (name.toLowerCase() === 'authorization' || !reservedHeader.test(name)) &&
      /^[\x20-\x7e]*$/.test(prefix),
    '请填写合法的鉴权头与前缀',
  )
  const seen = new Set([name.toLowerCase()])
  const headers = row.headers === undefined ? {} : row.headers
  limitTree(headers)
  credentialNames(headers)
  for (const [key, v] of Object.entries(headers)) {
    const k = key.toLowerCase()
    assert(/^[a-z0-9!#$%&'*+.^_|~-]+$/i.test(k), '请求头名称格式无效')
    assert(!reservedHeader.test(k) && !seen.has(k), '请求头重复或由协议设置：' + key)
    seen.add(k)
    if (typeof v === 'string') {
      assert(/^[\t\x20-\x7e]*$/.test(v), '请求头的值含有无效字符')
      assert(
        !sensitive.test(k) && !/^(?:bearer |basic |sk-|ek_|AIza|AKIA)/i.test(v.trim()),
        '敏感请求头请使用 $credential 引用，勿填写明文',
      )
    }
  }
}

const reservedParam =
  /^(?:model|stream|messages|tools|input|system|instructions|contents|systemInstruction|url|headers|api[_-]?key|authorization|credentials|token|access_token|password|secret)$/i
function merge(into: Values, extra: Values, path = '') {
  for (const [key, value] of Object.entries(extra)) {
    assert(path || !reservedParam.test(key), '不能覆盖保留字段 ' + key)
    if (!Object.hasOwn(into, key)) into[key] = value
    else {
      const nested = into[key]
      assert(plain(nested) && plain(value), '额外参数与协议字段冲突：' + path + key)
      merge(nested, value, path + key + '.')
    }
  }
}

function textBody(row: TextProfile, system: string, user: string) {
  const { id, protocol } = presetFor(row.preset)
  const model = row.model.trim(),
    stream = row.stream
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
  const extra = row.extra
  assert(plain(extra), '额外参数应为 JSON 对象')
  limitTree(extra)
  let body: Values
  switch (protocol) {
    case 'responses':
      body = { model, instructions: system, input: user, stream }
      if (id === 'openai-responses') body.text = { format: { type: 'json_object' } }
      break
    case 'messages':
      body = { model, system, messages: [messages[1]], stream }
      if (Object.hasOwn(extra, 'max_tokens')) {
        assert(
          Number.isSafeInteger(extra.max_tokens) && Number(extra.max_tokens) > 0,
          'max_tokens 应为正整数',
        )
      } else body.max_tokens = 8192
      break
    case 'gemini':
      body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
      }
      break
    case 'dash_text':
      body = {
        model,
        input: { messages },
        parameters: { result_format: 'message', incremental_output: true },
      }
      break
    case 'dash_multimodal':
      body = {
        model,
        input: {
          messages: messages.map(({ role, content }) => ({ role, content: [{ text: content }] })),
        },
        parameters: { incremental_output: true },
      }
      break
    case 'chat':
    case 'mini_max':
      body = { model, messages, stream }
      if (id === 'openai-chat') body.response_format = { type: 'json_object' }
      break
  }
  merge(body, extra)
  return body
}

export function prepareText(row: TextProfile, system: string, user: string) {
  const url = textURL(row)
  assert(row.model.trim() && row.label.trim(), '请填写文本连接名称和模型')
  const timeout = row.timeoutMs ?? 90000
  assert(Number.isInteger(timeout) && timeout >= 1000 && timeout <= 300000, '超时需在 1–300 秒之间')
  validateHeaders(row)
  return { url, body: textBody(row, system, user) }
}
export function checkText(row: TextProfile) {
  return prepareText(row, '', '').url
}

export type TextKeys = Record<string, string>

export function textKeys(row: TextProfile, keys: TextKeys | string) {
  const input = typeof keys === 'string' ? { api_key: keys } : keys
  const out: TextKeys = {}
  for (const alias of credentialNames(row.headers)) {
    const value = Object.hasOwn(input, alias) ? input[alias] : ''
    assert(typeof value === 'string' && /^[\x20-\x7e]*$/.test(value), '凭据格式无效')
    assert(
      value.trim() ||
        (alias === 'api_key' &&
          presetFor(row.preset).id === 'openai-compatible' &&
          !Object.values(row.headers ?? {}).some(
            (h) => typeof h !== 'string' && h.$credential === alias,
          )),
      '请填写凭据：' + alias,
    )
    out[alias] = value.trim()
  }
  return out
}
