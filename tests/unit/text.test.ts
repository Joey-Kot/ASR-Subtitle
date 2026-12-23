import { it, expect } from 'vitest'
import { checkText, textProfile, textRequest, textURL } from '../../src/text-api/client'
import { presets, type Protocol } from '../../src/text-api/presets'
import { editProfile, type TextProfile } from '../../src/text-api/profile'
import { readOutput } from '../../src/text-api/response'

const chat = { ...textProfile('openai-chat'), model: 'test' }
const azure = { ...textProfile('azure-responses'), model: 'deployment.1' }
const vertex = {
  ...textProfile('vertex'),
  endpoint: 'https://region.example/v1',
  model: 'models/model-test',
}
it('has the 25 reference routes, including native and custom variants', () => {
  expect(presets.length).toBe(25)
  for (const p of presets) expect(textProfile(p.id).label).toBe(p.label)
  expect(new Set(presets.map((p) => p.id)).size).toBe(25)
  expect(new Set(presets.map((p) => p.protocol)).size).toBe(7)
  expect(textURL(chat)).toBe('https://api.openai.com/v1/chat/completions')
  expect(textURL(textProfile('deepseek-responses'))).toBe('https://api.deepseek.com/responses')
  expect(textURL(textProfile('dashscope-text'))).toBe(
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation',
  )
  expect(textURL(textProfile('zai-chat'))).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions')
  expect(() => textURL({ ...chat, preset: 'missing' as never })).toThrow('未知')
})
it('resolves prefix overlap, full routes, explicit paths and complete URLs', () => {
  expect(textURL({ ...azure, endpoint: 'https://a.test/gw/openai/v1/' })).toBe(
    'https://a.test/gw/openai/v1/responses',
  )
  expect(textURL({ ...azure, endpoint: 'https://a.test/gw/responses?api-version=x' })).toBe(
    'https://a.test/gw/responses?api-version=x',
  )
  expect(
    textURL({
      ...azure,
      endpoint: 'https://a.test/gw/openai',
      path: '/openai/deployments/{model}/responses?api-version=v2',
    }),
  ).toBe('https://a.test/gw/openai/deployments/deployment.1/responses?api-version=v2')
  expect(textURL({ ...azure, path: 'https://b.test/endpoint/{model}?a=1' })).toBe(
    'https://b.test/endpoint/deployment.1?a=1',
  )
  for (const path of [
    '/endpoint?deployment={model}',
    'https://b.test/endpoint?deployment=%7Bmodel%7D',
  ]) {
    expect(textURL({ ...azure, endpoint: 'https://b.test', path })).toBe(
      'https://b.test/endpoint?deployment=deployment.1',
    )
  }
  expect(textURL({ ...chat, path: 'https://relay.test/custom/' })).toBe('https://relay.test/custom/')
  expect(() => textURL({ ...chat, path: '//bad.test' })).toThrow('端点路径')
  expect(() => textURL({ ...chat, path: '/test?deployment={unknown}' })).toThrow('占位符')
  expect(() => textURL({ ...chat, path: '/test?api_key=abcd' })).toThrow('凭据')
  expect(() => textURL({ ...chat, path: 'https://bad.test/{unknown}' })).toThrow('未知占位符')
})
it('resolves Google paths without repeating models or SSE query parameters', () => {
  expect(() => textURL(vertex)).toThrow('项目')
  expect(() => textURL({ ...vertex, project: 'p' })).toThrow('区域')
  const row = { ...vertex, project: 'p', location: 'us-central1' }
  const base = 'https://region.example/v1/projects/p/locations/us-central1/publishers/google'
  expect(textURL(row)).toBe(base + '/models/model-test:generateContent')
  expect(textURL({ ...vertex, endpoint: base })).toBe(textURL(row))
  expect(textURL({ ...row, stream: true })).toBe(
    base + '/models/model-test:streamGenerateContent?alt=sse',
  )
  const full = 'https://custom.test/models/m:streamGenerateContent?version=1'
  expect(textURL({ ...vertex, path: full })).toBe(full + '&alt=sse')
  expect(textURL({ ...vertex, path: full + '&alt=sse' })).toBe(full + '&alt=sse')
  expect(() => textURL({ ...row, model: '../../unsafe' })).toThrow('路径参数')
})
it('preserves the older single-address config, including custom proxy & auth', () => {
  const legacy = {
    ...textProfile(),
    preset: undefined,
    model: 'm',
    endpoint: 'https://proxy.test/team?region=sh',
    header: 'X-Token',
    prefix: 'Token ',
  }
  const edited = editProfile(legacy)
  expect(edited.preset).toBe('openai-compatible')
  expect(textURL(edited)).toBe('https://proxy.test/team/chat/completions?region=sh')
  for (const row of [legacy, edited]) {
    const { url, headers, body } = textRequest(row, 'old', 's', 'u')
    expect(url).toBe(textURL(edited))
    expect(headers.get('x-token')).toBe('Token old')
    expect(body.response_format).toBeUndefined()
  }
})
it('supports nested parameters, a custom credential, literals and Anthropic output limits', () => {
  const t = {
    ...textProfile('anthropic'),
    model: 'x',
    extra: { max_tokens: 300, metadata: { a: [false, 0] } },
    headers: { 'X-Extra-Key': { $credential: 'other' }, 'X-Client': 'Subtitle' },
  }
  const req = textRequest(t, { api_key: 'abc', other: 'def' }, 'sys', 'user')
  expect(req.headers.get('x-extra-key')).toBe('def')
  expect(req.headers.get('x-api-key')).toBe('abc')
  expect(req.headers.get('x-client')).toBe('Subtitle')
  expect(req.body).toMatchObject({ max_tokens: 300, metadata: { a: [false, 0] } })
  expect(() => textRequest(t, 'abc', 's', 'u')).toThrow('other')
  expect(() => checkText({ ...t, extra: { max_tokens: 0 } })).toThrow('正整数')
  expect(
    textRequest(
      { ...textProfile('openai-responses'), model: 'g', extra: { text: { verbosity: 'low' } } },
      'key',
      's',
      'u',
    ).body.text,
  ).toEqual({ format: { type: 'json_object' }, verbosity: 'low' })
})
it.each([
  { headers: { 'x-API-key': 'plaintext' } },
  { headers: { 'X-Plain': 'Bearer unknown' } },
  { headers: { 'X-Plain': 'abc\r\nother: value' } },
  { headers: { 'X-Plain': 'a', 'x-plain': 'b' } },
  { headers: { 'X-Secret': { $credential: '__proto__' } } },
  { headers: { 'X-Secret': { $credential: 'proxy', other: 'bad' } } },
  { headers: { authorization: { $credential: 'api_key' } } },
  { headers: { 'X-Dashscope-sse': 'enable' } },
  { headers: { 'Sec-Token': { $credential: 'other' } } },
  { extra: { instructions: 'override' } },
  { extra: { systemInstruction: {} } },
  { extra: { response_format: { type: 'text' } } },
  { extra: { stream: true } },
  { extra: JSON.parse('{"other":{"__proto__":{}}}') },
])('rejects ambiguous or unsafe parameter/header fields %#', (mod) => {
  expect(() => checkText({ ...chat, ...mod } as TextProfile)).toThrow()
})
it('uses HTTP for configured text gateways with API keys and credential aliases only when bound', () => {
  const t = {
    ...textProfile(),
    model: 'm',
    endpoint: 'http://relay.test',
    headers: { 'X-Addon': { $credential: 'tenant' } },
  }
  const withKeys = textRequest(t, { tenant: 'bound', api_key: 'key' }, 's', 'u')
  expect(withKeys.url).toBe('http://relay.test/v1/chat/completions')
  expect(withKeys.headers.get('x-addon')).toBe('bound')
  expect(withKeys.headers.get('authorization')).toBe('Bearer key')
  const responses = {
    ...textProfile('openai-responses'),
    model: 'm',
    endpoint: 'http://192.168.7.166:7777/v1',
  }
  const full = 'http://192.168.7.166:7777/v1/responses'
  for (const row of [responses, { ...responses, endpoint: '', path: full }]) {
    const actual = textRequest(row, 'key', 's', 'u')
    expect(actual.url).toBe(full)
    expect(actual.headers.get('authorization')).toBe('Bearer key')
  }
  expect(() =>
    textRequest({ ...responses, endpoint: 'http://relay.test?api_key=x' }, 'key', 's', 'u'),
  ).toThrow()
  expect(() => textRequest({ ...responses, endpoint: 'ftp://relay.test' }, 'key', 's', 'u')).toThrow()
  const req = textRequest({ ...t, headers: {} }, { tenant: 'bound' }, 's', 'u')
  expect(req.headers.has('x-addon')).toBe(false)
  expect(req.headers.has('authorization')).toBe(false)
})
const failures: [Protocol, unknown][] = [
  ['chat', { choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }],
  ['chat', { choices: [{ message: { refusal: 'rejected', content: 'bad' } }] }],
  ['responses', { status: 'incomplete', output_text: 'partial' }],
  ['responses', { output: [{ type: 'message', content: [{ type: 'refusal' }] }] }],
  ['messages', { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'partial' }] }],
  ['gemini', { candidates: [{ content: { parts: [{ text: 'partial' }] } }] }],
  ['gemini', { promptFeedback: { blockReason: 'SAFETY' } }],
  ['dash_text', { code: 'InvalidKey' }],
  [
    'dash_multimodal',
    { output: { choices: [{ finish_reason: 'null', message: { content: 'partial' } }] } },
  ],
  ['mini_max', { base_resp: { status_code: 123 }, choices: [{ message: { content: 'hidden' } }] }],
  ['mini_max', { choices: [{ message: { content: '<think>hidden' } }] }],
]
it.each(failures)(
  'does not pass incomplete or refused %s text to the generator',
  async (protocol, body) => {
    await expect(readOutput(protocol, new Response(JSON.stringify(body)), false)).rejects.toThrow()
  },
)
const partials: [Protocol, unknown][] = [
  ['messages', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } }],
  ['responses', { type: 'response.output_text.delta', delta: 'partial' }],
  ['responses', { type: 'response.failed' }],
  ['gemini', { candidates: [{ content: { parts: [{ text: 'partial' }] } }] }],
  ['dash_text', { output: { choices: [{ message: { content: 'partial' }, finish_reason: 'null' }] } }],
]
it.each(partials)('does not accept [DONE] instead of the %s terminal event', async (protocol, data) => {
  const body = 'data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n'
  await expect(readOutput(protocol, new Response(body), true)).rejects.toThrow()
})
it('decodes SSE records with CR and a CRLF split between network chunks', async () => {
  const body = new ReadableStream({
    start(controller) {
      for (const s of [
        'event: response.output_text.delta\r',
        '\ndata: {"delta":"译文"}\r\r',
        'event: response.completed\rdata: {}\r\r',
      ]) {
        controller.enqueue(new TextEncoder().encode(s))
      }
      controller.close()
    },
  })
  expect(await readOutput('responses', new Response(body), true)).toBe('译文')
})
it('rejects named SSE errors, and never merges hidden reasoning or duplicate final text', async () => {
  const err = 'event: error\ndata: {"message":"failed"}\n\n'
  await expect(readOutput('messages', new Response(err), true)).rejects.toThrow('错误')
  const reply = [
    { type: 'response.reasoning.delta', delta: 'hidden' },
    { type: 'response.output_text.delta', delta: 'partial' },
    { type: 'response.completed', response: { status: 'completed', output_text: 'final' } },
  ]
    .map((record) => 'data: ' + JSON.stringify(record) + '\n\n')
    .join('')
  expect(await readOutput('responses', new Response(reply), true)).toBe('final')
})
