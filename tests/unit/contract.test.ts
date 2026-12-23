import { it, expect } from 'vitest'
import { builtins, fresh, compile, render, validate } from '../../src/asr/spec'
import { parseWorkflow } from '../../src/asr/workflow'
import { binding } from '../../src/infra/storage'
import { accessFor } from '../../src/infra/common'
import { checkText, textProfile, textURL } from '../../src/text-api/client'
import { classify, generate } from '../../src/generator/generate'
import { readFileSync } from 'node:fs'
const spec = builtins[1]
it('opens raw, wrapped and Markdown workflows without invoking a model', async () => {
  for (const payload of [
    spec,
    { spec, values: { model: 'private setting' }, remember: true },
    { status: 'ready', spec },
    { workflow: spec },
    { provider: spec },
  ]) {
    for (const text of [JSON.stringify(payload), '```json\n' + JSON.stringify(payload) + '\n```']) {
      expect(parseWorkflow(text)).toEqual(spec)
      const result = await generate(
        text,
        '',
        async () => {
          throw Error('unexpected model request')
        },
        new AbortController().signal,
      )
      expect(result).toEqual({ status: 'ready', spec })
    }
  }
})
it('validates large pasted definitions without a character or file-size gate', () => {
  const long = { ...spec, init: { notes: '字'.repeat(140_000) } }
  expect(parseWorkflow(JSON.stringify(long))).toEqual(long)
})
it.each(['request', 'request_stream', 'async_poll'])(
  'explains non-live Dictate mode %s when pasted',
  (mode) => {
    const text = JSON.stringify({ schema_version: 2, recognition: { mode } })
    expect(() => parseWorkflow(text)).toThrow(/持续输入音频/)
    expect(classify(text)).toMatchObject({ status: 'unsupported', reason: 'non_realtime' })
  },
)
it('rejects invalid, non-realtime or credential-bearing workflows before applying them', () => {
  expect(() => parseWorkflow('{"token":"sensitive"')).toThrow(
    'Workflow JSON 格式不正确，请检查引号、括号和逗号。',
  )
  expect(() => parseWorkflow(JSON.stringify({ status: 'unsupported', spec }))).toThrow()
  for (const change of [
    { mode: 'async_poll' },
    { auth: { kind: 'other' } },
    { init: { authorization: 'private' } },
    { script: 'x' },
  ]) {
    expect(() => parseWorkflow(JSON.stringify({ workflow: { ...spec, ...change } }))).toThrow()
  }
})
it('sends long documentation and requirements verbatim on generation and repair', async () => {
  const material =
    '  Authorization: Bearer <API_KEY>\r\n' +
    'X-Api-Key: YOUR_API_KEY\nCookie: session=<SESSION>\n' +
    'const headers = { "Authorization": "Bearer " + process.env.OPENAI_API_KEY };\n' +
    '\n'.repeat(70_000) +
    spec.endpoint +
    '?token=TOKEN&signature=SIGNATURE&output_language=ja\n24 kHz mono PCM16, streaming partial and final\n'
  const request = '识别实时语音。'.repeat(1500) + '使用示例中的 Authorization: Bearer $API_KEY\n'
  let calls = 0
  const result = await generate(
    material,
    request,
    async (_, input) => {
      const payload = JSON.parse(input)
      expect(payload.documentation).toBe(material)
      expect(payload.request).toBe(request)
      if (calls === 0) expect(payload).not.toHaveProperty('repair')
      else expect(payload.repair).toBeTruthy()
      return ++calls === 1
        ? 'invalid'
        : '```json\n' + JSON.stringify({ status: 'ready', spec }) + '\n```'
    },
    new AbortController().signal,
  )
  expect(calls).toBe(2)
  expect(result.status).toBe('ready')
})
it('keeps the session snapshot independent for presets with a model parameter', () => {
  for (const f of ['binary', 'openai-realtime']) {
    const s = JSON.parse(readFileSync('src/asr/presets/' + f + '.json', 'utf8'))
    validate(s)
    const p = fresh(s)
    const plan = compile(p, 'demo')
    p.values.model = 'other'
    expect(plan.values.model).not.toBe('other')
  }
})
it('requires a target language and sends its code in the translation session only', () => {
  const translation = fresh(builtins[2])
  expect(translation.label).toBe('OpenAI Realtime Translation')
  expect(translation.spec.endpoint).toBe(
    'wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate',
  )
  expect(() => compile(translation, 'demo')).toThrow(/target_language/)
  const languages = 'zh ja en ko fr de es pt it ru hi vi id'.split(' ')
  expect(translation.spec.params[0].choices).toEqual(languages)
  for (const language of languages) {
    translation.values.target_language = language
    const plan = compile(translation, 'demo')
    expect(render(plan.spec.init, { param: plan.values })).toEqual({
      type: 'session.update',
      session: { audio: { output: { language } } },
    })
  }
  translation.values.target_language = 'invalid'
  expect(() => compile(translation, 'demo')).toThrow(/target_language/)
})
it('binds Qwen to the Beijing workspace and validates only active VAD settings', () => {
  const row = fresh(parseWorkflow(JSON.stringify(builtins[3])))
  expect(() => compile(row, 'demo')).toThrow(/workspaceId/)
  row.values.workspaceId = 'ws-demo'
  const plan = compile(row, 'demo')
  expect(plan.endpoint).toBe(
    'wss://ws-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-livetranslate-flash-realtime',
  )
  expect(plan.values).toMatchObject({
    targetLanguage: 'en',
    turnDetection: 'server_vad',
    silenceDurationMs: 1000,
  })
  for (const ms of [200, 2000]) {
    row.values.silenceDurationMs = ms
    expect(compile(row, 'demo').values.silenceDurationMs).toBe(ms)
  }
  for (const ms of [199, 1000.5, 2001]) {
    row.values.silenceDurationMs = ms
    expect(() => compile(row, 'demo')).toThrow(/silenceDurationMs/)
  }
  row.values.turnDetection = 'speaker_detection'
  expect(compile(row, 'demo').values).not.toHaveProperty('silenceDurationMs')
})
it.each([
  { schemaVersion: 2 },
  { mode: 'async_poll' },
  { mode: 'request_stream' },
  { mode: 'request' },
  { endpoint: 'wss://service.test/audio/transcriptions' },
  { endpoint: 'wss://service.test/?api_key=bad' },
  { auth: { kind: 'unknown' } },
  { frame: { audio: 'data' } },
  { init: { key: 'sk-not-a-secret' } },
  { params: [...spec.params, ...spec.params] },
  { init: '{{capture:id}}' },
  { init: '{{js:global}}' },
  { turn: 'client' },
  { init: { a: '{{secret:key}}' } },
  { events: [{ path: 'type', equals: 'ack', kind: 'replace', text: 'message' }] },
  { audio: [{ codec: 'opus', container: 'webm' }] },
  { code: 'eval' },
  { transport: 'dual' },
  { events: [] },
])('rejects %j', (change) => expect(() => validate({ ...spec, ...change })).toThrow())
it('handles static types, false and zero', () => {
  expect(
    render(
      { a: '{{param:a}}', b: 'x{{param:b}}', c: '{{param:c}}' },
      { param: { a: false, b: 0, c: ['a'] } },
    ),
  ).toEqual({ a: false, b: 'x0', c: ['a'] })
  expect(() => render('x{{param:c}}', { param: { c: [] } })).toThrow()
})
it('does not let parameter substitution change origin or carry a secret across services', () => {
  const row = fresh(spec)
  row.spec.endpoint = 'wss://{{param:model}}.example.com/stream'
  row.values.model = 'one'
  const scope = binding(row)
  row.values.model = 'two'
  expect(binding(row)).not.toBe(scope)
  row.values.model = 'other.example'
  expect(() => compile(row)).toThrow()
  expect(accessFor('wss://example.com:4500/live', true)).toEqual([
    'wss://example.com/*',
    'https://example.com/*',
  ])
})
it('normalizes text endpoints without duplicating paths and rejects reserved overrides', () => {
  expect(textURL('https://test.local/')).toBe('https://test.local/v1/chat/completions')
  expect(textURL('https://test.local/a/v1/')).toBe('https://test.local/a/v1/chat/completions')
  expect(textURL('https://test.local/a/chat/completions')).toBe('https://test.local/a/chat/completions')
  expect(() =>
    checkText({ ...textProfile('openai-chat'), model: 'test', extra: { messages: [] } }),
  ).toThrow()
})
it.each([
  '{"mode":"request"}',
  '{"mode":"request_stream"}',
  '{"mode":"async_poll"}',
  'POST /audio/transcriptions stream=true',
  '只能在结束输入后输出',
  '仅支持上传音频文件后返回流式 SSE',
])('locally refuses %s', async (material) => {
  const r = await generate(
    material,
    '',
    async () => {
      throw Error('unexpected call')
    },
    new AbortController().signal,
  )
  expect(r).toMatchObject({ status: 'unsupported', reason: 'non_realtime' })
})
it('keeps documented Authorization examples and accepts the corresponding header prefix', async () => {
  expect(classify('stream:true')?.status).toBe('needs_more_information')
  const input =
    'Authorization: Bearer <TOKEN>\nwss://asr.example.com/realtime 持续输入音频，输入中 partial，按句返回 final 后继续。'
  const definition = { ...spec, auth: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' } }
  const r = await generate(
    input,
    '',
    async (_, text) => {
      expect(JSON.parse(text)).toEqual({ documentation: input, request: '' })
      return JSON.stringify({ status: 'ready', spec: definition })
    },
    new AbortController().signal,
  )
  expect(r).toEqual({ status: 'ready', spec: { ...definition, sync: 'calibrated_offset' } })
  const bad = await generate(
    input,
    '',
    async () => JSON.stringify({ status: 'ready', spec: { ...spec, endpoint: 'wss://other.test' } }),
    new AbortController().signal,
  )
  expect(bad.status).toBe('needs_more_information')
})
it('preserves the protocol examples quoted in the model response', async () => {
  const detail = 'Authorization: Bearer <API_KEY>\nConfirm the PCM16 byte order.'
  const info = { status: 'needs_more_information', detail }
  const r = await generate(
    spec.endpoint + ' continuous audio with transcript deltas',
    '',
    async () => JSON.stringify(info),
    new AbortController().signal,
  )
  expect(r).toEqual(info)
})
it('keeps published JSON blocks identical to importable definitions', () => {
  const source = readFileSync('docs/provider-contract.md', 'utf8')
  const examples = Array.from(source.matchAll(/\x60{3}json\n([\s\S]*?)\n\x60{3}/g), (m) =>
    JSON.parse(m[1]),
  )
  expect(examples).toEqual(builtins)
  for (const s of examples) validate(s)
})
it.each([
  'wss://a.example/ws 只能在结束输入后返回',
  'wss://a.example/live returns text only after the audio stream has ended',
  '{"workflow":{"mode":"request","endpoint":"https://api.example.invalid/v1/chat/completions","body":{"input_audio":"<file>"}}}',
  '{"workflow":{"mode":"request","endpoint":"https://api.example.invalid/v1/audio/transcriptions","multipart":true}}',
  '{"workflow":{"mode":"request","endpoint":"https://api.example.invalid/asr","audio":{"data":"<base64-file>"}}}',
])('does not ask a text model about a known file/close-only workflow: %s', async (doc) => {
  const r = await generate(
    doc,
    '',
    async () => {
      throw Error('unexpected')
    },
    new AbortController().signal,
  )
  expect(r).toMatchObject({ status: 'unsupported', reason: 'non_realtime' })
})
it('omits a conditional parameter even when hidden old inputs are invalid', () => {
  const row = fresh(spec)
  row.spec.params.push(
    { id: 'show', type: 'boolean', label: 'show', default: false },
    { id: 'count', type: 'integer', label: 'count', when: { id: 'show', equals: true }, required: true },
  )
  row.values.count = 'invalid'
  const p = compile(row)
  expect(Object.hasOwn(p.values, 'count')).toBe(false)
  row.values.show = true
  expect(() => compile(row)).toThrow('count')
})
it('uses the workflow mode, not a nested vendor field named mode', () => {
  const workflow = { ...spec, init: { type: 'start', mode: 'request' } }
  expect(classify(JSON.stringify(workflow))).toEqual({ status: 'ready', spec: workflow })
  expect(classify(JSON.stringify(workflow), '更换模型')).toBeUndefined()
})
it('does not reject the live section of mixed file and streaming documentation', () => {
  const docs =
    'POST /audio/transcriptions multipart/form-data file\nWebSocket ' +
    spec.endpoint +
    ' accepts frames and sends partial results during input.'
  expect(classify(docs)).toBeUndefined()
  expect(classify(docs, 'POST /audio/transcriptions')).toMatchObject({ reason: 'non_realtime' })
  expect(classify(docs.replace('during input', 'only after the stream ends'))).toMatchObject({
    reason: 'non_realtime',
  })
})
it('checks the generated path even with a dynamic query, allowing actual path variables', async () => {
  const doc = 'wss://asr.example.com/v1/live?model=streaming continuous transcript delta'
  const run = (endpoint: string, source = doc) =>
    generate(
      source,
      '',
      async () => JSON.stringify({ status: 'ready', spec: { ...spec, endpoint } }),
      new AbortController().signal,
    )
  expect((await run('wss://asr.example.com/v1/other?model={{param:model}}')).status).toBe(
    'needs_more_information',
  )
  expect((await run('wss://asr.example.com/v1/LIVE?model={{param:model}}')).status).toBe(
    'needs_more_information',
  )
  expect((await run('wss://asr.example.com/v1/live?model={{param:model}}')).status).toBe('ready')
  const models = 'wss://ASR.example.com/v1/models/streaming:live. Receives continuous transcript delta'
  expect((await run('wss://asr.example.com/v1/models/{{param:model}}:live', models)).status).toBe(
    'ready',
  )
  expect((await run('wss://asr.example.com/v1/models/{{param:model}}:batch', models)).status).toBe(
    'needs_more_information',
  )
})
it('matches the unchecked boolean control and hides the full conditional subtree', () => {
  const row = fresh(spec)
  row.spec.params.push(
    { id: 'switch', label: 'switch', type: 'boolean', required: true },
    {
      id: 'inner',
      label: 'inner',
      type: 'boolean',
      default: true,
      when: { id: 'switch', equals: true },
    },
    { id: 'leaf', label: 'leaf', type: 'integer', required: true, when: { id: 'inner', equals: true } },
  )
  row.values.inner = true
  expect(compile(row).values).toEqual({ model: 'streaming', switch: false })
  row.values.switch = true
  expect(() => compile(row)).toThrow('leaf')
  row.values.leaf = 0
  expect(compile(row).values.leaf).toBe(0)
})
it.each([0, 6500.5])('rejects an invalid Opus bitrate before starting the worker: %s', (bitrate) => {
  const row = fresh(spec)
  row.spec.audio = [{ codec: 'opus', sampleRate: 48000, channels: 1, bitrate }]
  expect(() => compile(row)).toThrow('Opus')
})
it('stops after one repair and cannot silently override the requested origin', async () => {
  const input = 'wss://not-asr.example.com/realtime 持续上行，收到 partial 和 final'
  const signal = new AbortController().signal
  const result = await generate(input, '', async () => JSON.stringify({ status: 'ready', spec }), signal)
  expect(result.status).toBe('needs_more_information')
  let calls = 0
  await expect(
    generate(
      input,
      '',
      async () => {
        calls++
        return 'invalid'
      },
      signal,
    ),
  ).rejects.toThrow(/一次修复/)
  expect(calls).toBe(2)
})
it.each([
  ['https://provider.test', 'wss://provider.test/v1/realtime?intent=transcription'],
  ['https://provider.test/api/v1/', 'wss://provider.test/api/v1/realtime?intent=transcription'],
  [
    'https://provider.test/api/v1/realtime?intent=transcription',
    'wss://provider.test/api/v1/realtime?intent=transcription',
  ],
  ['wss://provider.test/custom', 'wss://provider.test/custom'],
])('resolves OpenAI endpoint %s once', (address, url) => {
  const p = fresh()
  p.spec.endpoint = address
  expect(compile(p, 'demo').endpoint).toBe(url)
})
it('checks the resolved workspace default against an explicitly requested host', async () => {
  const target = 'wss://team-a.example.test:8443/live'
  const run = (value?: string, request = target) =>
    generate(
      target + ' and wss://team-b.example.test:8443/live continuous transcript delta',
      request,
      async () =>
        JSON.stringify({
          status: 'ready',
          spec: {
            ...spec,
            endpoint: 'wss://{{param:workspace}}.example.test:8443/live',
            params: [
              ...spec.params,
              { id: 'workspace', type: 'text', label: 'Workspace', default: value },
            ],
          },
        }),
      new AbortController().signal,
    )
  expect((await run('team-b')).status).toBe('needs_more_information')
  expect((await run('team-a')).status).toBe('ready')
  expect((await run('team-a', target.replace(':8443', ''))).status).toBe('needs_more_information')
  expect((await run(undefined, target.replace('team-a', 'one.two'))).status).toBe(
    'needs_more_information',
  )
  const empty = await run()
  expect(empty.status).toBe('ready')
  if (empty.status === 'ready') expect(() => compile(fresh(empty.spec))).toThrow('workspace')
})
