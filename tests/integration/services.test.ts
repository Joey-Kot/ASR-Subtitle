import { it, beforeEach, afterEach, expect, vi } from 'vitest'
import { local } from '../servers/local.mjs'
import { RealtimeSession } from '../../src/asr/session'
import { netDefaults, type TranscriptEvent, type Profile } from '../../src/asr/types'
import { builtins, fresh, compile } from '../../src/asr/spec'
import { completion, textProfile } from '../../src/text-api/client'
import { generate } from '../../src/generator/generate'
import { records, request } from '../../src/infra/http'
import { Problem } from '../../src/infra/common'
let lab: Awaited<ReturnType<typeof local>>
const sessions: RealtimeSession[] = []
beforeEach(async () => {
  lab = await local()
})
afterEach(() => {
  for (const s of sessions.splice(0)) s.abort()
  lab.close()
})
const frame = { bytes: Uint8Array.of(1, 3, 2, 4, 0, 1), startSample: 0, sampleCount: 3 }
function profile(i: number, mode = 'ok') {
  const p = fresh(builtins[i])
  p.spec.endpoint = lab.ws + (i === 0 ? '/v1/realtime' : '/live') + '?simulate=' + mode
  return p
}
function testSession(row: Profile, key = 'demo', readyMs = 1500) {
  const state = { events: [] as TranscriptEvent[], errors: [] as Problem[], steps: [] as string[] }
  const s = new RealtimeSession(compile(row, key), { ...netDefaults, readyMs }, 1, {
    onEvent: (e) => state.events.push(e),
    onFailure: (e) => state.errors.push(e),
    onStage: (e) => state.steps.push(e),
    onGap: () => {},
  })
  sessions.push(s)
  return { ...state, s, open: () => s.open({} as MediaStream) }
}
it.each([0, 1])('streams both directions before input ends (protocol %i)', async (i) => {
  const t = testSession(profile(i))
  await t.open()
  for (let n = 0; n < 16; n++) t.s.writeFrame(frame, n === 15)
  await vi.waitFor(() => expect(t.events.length).toBe(2))
  expect(t.events.map((e) => e.kind)).toEqual([i === 0 ? 'delta' : 'replace', 'final'])
  expect(lab.logs[0]).toMatchObject({ frames: 16, first: 6, commits: i === 0 ? 1 : 0, closed: false })
  if (i === 0) expect(lab.logs[0].protocol).toBe(true)
  t.s.finishInput()
  t.s.writeFrame(frame)
  t.s.abort()
  t.s.abort()
  await vi.waitFor(() => expect(lab.peers.size).toBe(0))
  expect(lab.logs[0].frames).toBe(16)
})
it('does not send before ready and stops waiting on cancel', async () => {
  const t = testSession(profile(1, 'delayed'))
  const running = t.open()
  await vi.waitFor(() => expect(lab.logs.length).toBe(1))
  t.s.writeFrame(frame)
  expect(lab.logs[0].frames).toBe(0)
  await running
  t.s.writeFrame(frame)
  await vi.waitFor(() => expect(lab.logs[0].frames).toBe(1))
  t.s.abort()
  const b = testSession(profile(1, 'no-ready'))
  const promise = b.open()
  await vi.waitFor(() => expect(b.steps.length).toBe(2))
  b.s.abort()
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
})
it('times out an unacknowledged session', async () => {
  const t = testSession(profile(1, 'no-ready'), 'demo', 50)
  await expect(t.open()).rejects.toMatchObject({ retry: true, code: 'timeout' })
})
it('reports malformed packets without using their contents as subtitles', async () => {
  const t = testSession(profile(1, 'broken'))
  await t.open()
  for (let n = 0; n < 20; n++) t.s.writeFrame(frame)
  await vi.waitFor(() => expect(t.errors[0]?.stage).toBe('解析'))
  expect(t.events).toHaveLength(0)
})
it.each([
  ['expired', 'expired', true],
  ['invalid', '401', false],
] as const)('rejects bad credential %s', async (key, code, retry) => {
  const t = testSession(profile(0), key)
  await expect(t.open()).rejects.toMatchObject({ retry, code })
  expect(lab.logs).toHaveLength(0)
})
it('joins independent SSE + upload, with the message received before closing input', async () => {
  const p = profile(1)
  const { ready, finish, ...base } = p.spec
  p.spec = {
    ...base,
    endpoint: lab.base + '/dual',
    transport: 'dual',
    dual: {
      events: '/events/{{capture:session}}',
      upload: '/audio/{{capture:session}}',
      sessionPath: 'id',
      format: 'sse',
    },
  }
  const t = testSession(p)
  await t.open()
  t.s.writeFrame(frame)
  await vi.waitFor(() => expect(t.events[0]?.text).toBe('stream'))
  expect(lab.activity.events).toBe(1)
  expect(lab.activity.uploads).toBe(1)
  t.s.finishInput()
})
it.each([true, false])('uses text connection in generation (stream=%s)', async (stream) => {
  const t = { ...textProfile(), model: 'demo', endpoint: lab.base, stream }
  const spec = profile(1).spec
  lab.answers.push('bad format', JSON.stringify({ status: 'ready', spec }))
  const signal = new AbortController().signal
  const r = await generate(
    spec.endpoint + ' 连续输入音频，实时收到 partial 和 final，可继续下一句。',
    '',
    (system, user) => completion(t, '', system, user, signal),
    signal,
  )
  expect(r.status).toBe('ready')
  expect(lab.activity.inputs).toHaveLength(2)
  expect(lab.activity.inputs[0].roles).toEqual(['system', 'user'])
})
it('distinguishes early end and cancellation', async () => {
  const t = { ...textProfile(), model: 'truncated', endpoint: lab.base, stream: true }
  const c = new AbortController()
  await expect(completion(t, '', 'a', 'b', c.signal)).rejects.toThrow('提前结束')
  const promise = completion({ ...t, model: 'slow' }, '', 'a', 'b', c.signal)
  await vi.waitFor(() => expect(lab.activity.inputs).toHaveLength(2))
  c.abort()
  await expect(promise).rejects.toThrow('已取消')
})
it('handles UTF-8 split at every byte, CRLF, comments and multiline SSE', async () => {
  const bytes = new TextEncoder().encode(':test\r\ndata: 一二\r\ndata: test\r\n\r\ndata: [DONE]\n\n')
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const b of bytes) c.enqueue(Uint8Array.of(b))
        c.close()
      },
    }),
  )
  const lines = []
  for await (const line of records(response, true)) lines.push(line)
  expect(lines).toEqual(['一二\ntest', '[DONE]'])
})
it('retains rate-limit semantics for HTTP and WebSocket errors', async () => {
  await expect(request(lab.base + '/limited', {}, 'test')).rejects.toMatchObject({
    code: '429',
    retry: true,
    retryAfterMs: 2000,
  })
  const t = testSession(profile(1, 'limit'))
  await t.open()
  t.s.writeFrame(frame)
  t.s.writeFrame(frame)
  await vi.waitFor(() => expect(t.errors[0]).toMatchObject({ code: 'rate_limit_exceeded', retry: true }))
})
it('keeps independent IDs on late finals and duplicate snapshots', async () => {
  const t = testSession(profile(1, 'replay'))
  await t.open()
  for (let i = 0; i < 12; i++) t.s.writeFrame(frame)
  await vi.waitFor(() => expect(t.events.length).toBe(5))
  expect(t.events.map((e) => e.id)).toEqual(['1', '1', '2', '1', '2'])
})

it('maps optional millisecond offsets on the live socket, ignoring invalid offsets', async () => {
  const row = profile(1, 'ack')
  const event = row.spec.events.find((e) => e.kind === 'final')!
  event.startMs = 'alignment.start'
  event.endMs = 'alignment.end'
  const t = testSession(row)
  await t.open()
  const [peer] = lab.peers
  for (const [i, alignment] of [
    { start: 0, end: 540 },
    { start: -1, end: 'unknown' },
  ].entries()) {
    peer.send(JSON.stringify({ type: 'final', sentence_id: String(i), text: 'line', alignment }))
  }
  await vi.waitFor(() => expect(t.events).toHaveLength(2))
  expect(t.events[0]).toMatchObject({ startMs: 0, endMs: 540 })
  expect(t.events[1].startMs).toBeUndefined()
  expect(t.events[1].endMs).toBeUndefined()
  expect(t.errors).toHaveLength(0)
})

const speechEvents = [
  { kind: 'speech', path: 'type', equals: 'on', id: 'segment', startMs: 't' },
  { kind: 'speech', path: 'type', equals: 'off', id: 'segment', endMs: 't' },
] as const
const captionEvents = [
  { kind: 'delta', path: 'type', equals: 'progressive', id: 'answer', text: 'words' },
  { kind: 'final', path: 'type', equals: 'complete', id: 'answer', text: 'words' },
] as const
async function replay(events: Profile['spec']['events']) {
  const row = profile(1, 'ack')
  row.spec.events = events
  const t = testSession(row)
  await t.open()
  const [peer] = lab.peers
  return {
    ...t,
    send: (messages: object[]) => {
      for (const msg of messages) peer.send(JSON.stringify(msg))
    },
  }
}
it('joins out-of-order messages on the wire, with distinct input/output IDs and guarded link events', async () => {
  const t = await replay([
    ...speechEvents,
    ...captionEvents,
    {
      path: 'type',
      equals: 'record',
      kind: 'link',
      when: { path: 'data.role', equals: 'out' },
      id: 'data.id',
      sourceId: 'parent',
    },
    { path: 'type', equals: 'record', kind: 'ignore' },
  ])
  t.send([
    { type: 'on', segment: 'A', t: 20 },
    { type: 'on', segment: 'B', t: 750 },
    { type: 'record', data: { role: 'in', id: 'y' }, parent: 'A' },
    { type: 'record', data: { role: 'out', id: 'y' }, parent: 'B' },
    { type: 'off', segment: 'A', t: 500 },
    { type: 'complete', words: 'two', answer: 'y' },
    { type: 'complete', words: 'one', answer: 'x' },
    { type: 'record', data: { role: 'out', id: 'x' }, parent: 'A' },
    { type: 'off', segment: 'B', t: 1800 },
    { type: 'complete', words: 'unlinked', answer: 'z' },
  ])
  await vi.waitFor(() => expect(t.events.length).toBe(5))
  expect(t.events).toMatchObject([
    { id: 'y', kind: 'final', text: 'two', startMs: 750 },
    { id: 'x', kind: 'final', text: 'one', startMs: undefined },
    { id: 'x', kind: 'start', startMs: 20, endMs: 500, text: '' },
    { id: 'y', kind: 'start', startMs: 750, endMs: 1800, text: '' },
    { id: 'z', kind: 'final', startMs: undefined },
  ])
  expect(t.errors).toEqual([])
})
it('uses an inline source key and does not carry mappings over a source change', async () => {
  const t = await replay([...speechEvents, { ...captionEvents[1], sourceId: 'parent' }])
  t.send([
    { type: 'on', segment: 0, t: 0 },
    { type: 'complete', words: 'A', answer: 'r', parent: 0 },
  ])
  await vi.waitFor(() => expect(t.events[0]?.startMs).toBe(0))
  t.s.sourceChanged()
  t.send([
    { type: 'complete', words: 'B', answer: 'r', parent: 0 },
    { type: 'on', segment: 0, t: 1000 },
  ])
  await vi.waitFor(() => expect(t.events.length).toBe(3))
  expect(t.events[1].startMs).toBeUndefined()
  expect(t.events[2]).toMatchObject({ kind: 'start', id: 'r', startMs: 1000 })
})
it('uses direct timing ahead of links and withdraws ambiguous links without losing the text stream', async () => {
  const t = await replay([
    ...speechEvents,
    { ...captionEvents[1], startMs: 'exact' },
    { path: 'type', equals: 'join', kind: 'link', id: 'answer', sourceId: 'utterance' },
  ])
  t.send([
    { type: 'on', segment: 'a', t: 200 },
    { type: 'join', answer: 'R1', utterance: 'a' },
    { type: 'join', answer: 'R2', utterance: 'a' },
    { type: 'complete', words: 'one', answer: 'R1', exact: 175 },
    { type: 'complete', words: 'two', answer: 'R2' },
    { type: 'off', segment: 'a', t: 1700 },
    { type: 'join', answer: 'R2', utterance: 'b' },
    { type: 'on', segment: 'b', t: 2300 },
    { type: 'complete', words: 'three', answer: 'R3' },
  ])
  await vi.waitFor(() => expect(t.events.length).toBe(5))
  expect(t.events).toMatchObject([
    { id: 'R1', startMs: 175 },
    { id: 'R2', startMs: 200 },
    { id: 'R2', endMs: 1700 },
    { id: 'R2', clearTiming: true },
    { id: 'R3', text: 'three' },
  ])
})
it('pairs turns once, respects cancellations, and refuses ambiguous or stale order', async () => {
  const t = await replay([
    ...speechEvents,
    ...captionEvents,
    { kind: 'start', path: 'type', equals: 'reply', id: 'response.id' },
    { kind: 'empty', path: 'type', equals: 'cancel', id: 'answer' },
  ])
  t.send([
    { type: 'on', segment: 'A', t: 20 },
    { type: 'off', segment: 'A', t: 600 },
    { type: 'reply', response: { id: '1' } },
    { type: 'on', segment: 'B', t: 710 },
    { type: 'progressive', answer: '1', words: 'yes' },
    { type: 'complete', answer: '1', words: 'yes!' },
    { type: 'cancel', answer: '2' },
    { type: 'complete', answer: '3', words: 'orphan' },
    { type: 'on', segment: 'C', t: 1400 },
    { type: 'on', segment: 'D', t: 1700 },
    { type: 'complete', answer: '4', words: 'ambiguous' },
    { type: 'on', segment: 'E', t: 2300 },
    { type: 'complete', answer: '5', words: 'recover' },
  ])
  await vi.waitFor(() => expect(t.events.length).toBe(7))
  expect(t.events.map((x) => x.startMs)).toEqual([20, 20, 20, 710, undefined, undefined, 2300])
  expect(t.events[2].endMs).toBe(600)
})
it('parses shared frame offsets independently from the event ID', async () => {
  const t = await replay([
    {
      kind: 'delta',
      path: 'type',
      equals: 'stream',
      text: 'body',
      frameMs: 'offset',
      unit: 's',
      eventId: 'nonce',
    },
  ])
  t.send([
    { type: 'stream', body: 'A', offset: '0.2s', nonce: 1 },
    { type: 'stream', body: 'B', offset: '0.2s', nonce: 2 },
    { type: 'stream', body: 'B', offset: '0.2s', nonce: 2 },
    { type: 'stream', body: 'C', nonce: 3 },
  ])
  await vi.waitFor(() => expect(t.events.map((x) => x.text)).toEqual(['A', 'B', 'C']))
  expect(t.events.map((x) => x.frameMs)).toEqual([200, 200, undefined])
})
