import { it, beforeEach, afterEach, expect } from 'vitest'
import { local } from '../servers/local.mjs'
import { completion, probeText, textProfile, textURL } from '../../src/text-api/client'
import { presets } from '../../src/text-api/presets'

let lab: Awaited<ReturnType<typeof local>>
beforeEach(async () => {
  lab = await local()
})
afterEach(() => lab.close())

const modes = presets.flatMap((preset) => [false, true].map((stream) => ({ ...preset, stream })))
it.each(modes)('routes $id and reads only its visible output (SSE=$stream)', async (preset) => {
  const { id, protocol, stream } = preset
  const dash = id.startsWith('dashscope-')
  const row = {
    ...textProfile(id),
    endpoint: lab.base + '/text-fixture' + (!stream && dash ? '?reply-json=1' : ''),
    model: 'm1',
    project: 'p1',
    location: 'us-central1',
    stream,
    headers: { 'X-Custom-Key': { $credential: 'custom' }, 'X-Tenant': 'group' },
    extra: dash ? { parameters: { temperature: 0 } } : { metadata: { nested: { flag: false } } },
  }
  const reply = '{"value":"正常返回"}'
  lab.answers.push(reply)
  expect(
    await completion(
      row,
      { api_key: 'test-model-key', custom: 'test-aux' },
      'system text',
      'user text',
      new AbortController().signal,
    ),
  ).toBe(reply)
  expect(lab.activity.texts).toHaveLength(1)
  const input = lab.activity.texts[0]
  const path = preset.path
    .replace('{model}', 'm1')
    .replace('{project}', 'p1')
    .replace('{location}', 'us-central1')
  const expected =
    '/text-fixture' +
    (stream
      ? path.replace(':generateContent', ':streamGenerateContent?alt=sse')
      : path + (dash ? '?reply-json=1' : ''))
  expect(input.path).toBe(expected)
  expect(textURL(row)).toBe(lab.base + expected)
  const auth = id.startsWith('azure-')
    ? 'api-key'
    : id === 'anthropic'
      ? 'x-api-key'
      : id === 'gemini'
        ? 'x-goog-api-key'
        : 'authorization'
  expect(input.auth).toEqual([auth])
  expect(input.extra).toBe(true)
  expect(input.tenant).toBe('group')
  expect(input.accept).toBe(stream || dash ? 'text/event-stream' : 'application/json')
  expect(input.version).toBe(id === 'anthropic' ? '2023-06-01' : undefined)
  expect(input.dash).toBe(dash ? 'enable' : undefined)
  const { body } = input
  const messages = [
    { role: 'system', content: 'system text' },
    { role: 'user', content: 'user text' },
  ]
  expect(body.model).toBe(protocol === 'gemini' ? undefined : 'm1')
  expect(body.stream).toBe(protocol === 'gemini' || dash ? undefined : stream)
  expect(JSON.stringify(body)).not.toContain('test-model-key')
  expect(body.metadata).toEqual(dash ? undefined : { nested: { flag: false } })
  if (protocol === 'gemini') {
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'system text' }] })
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'user text' }] }])
  } else if (protocol === 'messages') {
    expect(body.system).toBe('system text')
    expect(body.max_tokens).toBe(8192)
    expect(body.messages).toEqual([messages[1]])
  } else if (protocol === 'responses') {
    expect(body.instructions).toBe('system text')
    expect(body.input).toBe('user text')
    expect(body.text).toEqual(
      id === 'openai-responses' ? { format: { type: 'json_object' } } : undefined,
    )
  } else if (dash) {
    expect(body.parameters).toMatchObject({ temperature: 0, incremental_output: true })
    if (id === 'dashscope-text') expect(body.parameters.result_format).toBe('message')
    expect(body.input.messages).toEqual(
      id === 'dashscope-text'
        ? messages
        : messages.map(({ role, content }) => ({ role, content: [{ text: content }] })),
    )
  } else {
    expect(body.messages).toEqual(messages)
    expect(body.response_format).toEqual(id === 'openai-chat' ? { type: 'json_object' } : undefined)
  }
})
it('validates JSON for a probe and does not return a raw failed reply in the error', async () => {
  const row = {
    ...textProfile('anthropic'),
    endpoint: lab.base + '/text-fixture',
    model: 'm1',
    stream: true,
  }
  const probe = () => probeText(row, { api_key: 'test-model-key' }, new AbortController().signal)
  lab.answers.push('```json\n{"ok":true}\n```', 'anything', '{"ok":true,"why":"unexpected"}')
  await expect(probe()).resolves.toBeUndefined()
  await expect(probe()).rejects.toThrow('按要求返回')
  await expect(probe()).rejects.toThrow('按要求返回')
})
