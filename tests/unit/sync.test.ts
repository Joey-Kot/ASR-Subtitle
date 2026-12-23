import { expect, it } from 'vitest'
import { builtins, validate } from '../../src/asr/spec'
import { syncMode, timingFields } from '../../src/asr/sync'
import { parseWorkflow } from '../../src/asr/workflow'
import { generate } from '../../src/generator/generate'
import { UploadClock } from '../../src/audio/clock'
import type { Rule, SyncMode } from '../../src/asr/types'

const base = builtins[1]
const say: Rule = { path: 'action', equals: 'say', kind: 'delta', text: 'sentence', id: 'answer' }
const speech: Rule = {
  path: 'action',
  equals: 'hear',
  kind: 'speech',
  id: 'utterance',
  startMs: 'begin',
}
const link: Rule = {
  path: 'action',
  equals: 'connect',
  kind: 'link',
  id: 'answer',
  sourceId: 'utterance',
}
const modes: [SyncMode, Rule[]][] = [
  ['direct_timestamp', [{ ...say, startMs: 'begin', durationMs: 'length' }]],
  ['linked_item', [speech, link, say]],
  ['turn_based', [speech, say]],
  ['frame_timeline', [{ ...say, frameMs: 'position' }]],
  ['calibrated_offset', [{ ...say, previous: 'prior' }]],
]
it.each(modes)(
  'selects %s from documented event mappings even if the model omitted the sync label',
  async (mode, events) => {
    const spec = { ...base, events }
    const article = spec.endpoint + ' streaming realtime audio, ' + JSON.stringify(events)
    const result = await generate(
      article,
      '',
      async (system) => {
        for (const [key] of modes) expect(system).toContain(key)
        expect(system).toContain('不要把普通上一条消息 ID 当作关联')
        return JSON.stringify({ status: 'ready', spec })
      },
      new AbortController().signal,
    )
    expect(result).toEqual({ status: 'ready', spec: { ...spec, sync: mode } })
    expect(parseWorkflow(JSON.stringify(result))).toEqual({ ...spec, sync: mode })
    expect(syncMode(parseWorkflow(JSON.stringify(spec)))).toBe(mode)
  },
)
it('repairs an unsupported pairing claim instead of inventing a link', async () => {
  const spec = { ...base, events: [speech, say] }
  const calls: string[] = []
  const result = await generate(
    spec.endpoint + ' streaming realtime audio with one answer per turn',
    '',
    async (_, input) => {
      calls.push(input)
      return JSON.stringify({
        status: 'ready',
        spec: { ...spec, sync: calls.length === 1 ? 'linked_item' : 'turn_based' },
      })
    },
    new AbortController().signal,
  )
  expect(JSON.parse(calls[1]).repair).toContain('sync')
  expect(result).toMatchObject({ status: 'ready', spec: { sync: 'turn_based' } })
})
it.each([
  { sync: 'untrusted' },
  { sync: 'frame_timeline' },
  { events: [say, link] },
  { events: [say, { ...speech, id: '__proto__' }] },
  { events: [say, speech, { ...link, sourceId: 'answer' }] },
  { events: [say, speech, { ...link, when: { path: 'constructor', equals: 1 } }] },
  { events: [say, speech, { ...link, when: { path: 'role', equals: {} } }] },
  { events: [say, speech, { ...link, when: { path: 'action', equals: 1 } }] },
  { events: [say, { ...speech, text: 'raw' }] },
  { events: [say, { ...speech, startMs: undefined, endMs: 'end' }] },
  { events: [{ ...say, durationMs: 'len' }] },
  { events: [{ ...say, unit: 'seconds', startMs: 'begin' }] },
  { events: [{ ...say, startMs: 'begin', durationMs: 'len', endMs: 'end' }] },
  { events: [{ ...say, id: undefined }, speech] },
])('rejects impossible alignment: %j', (change) =>
  expect(() => validate({ ...base, ...change })).toThrow(),
)

it.each([
  ['s', 1.25, 0.5],
  ['s', '1.25s', '0.5s'],
  ['ticks', 12500000, 5000000],
  ['us', 1250000, 500000],
  ['samples', 20000, 8000],
  ['ms', 1250, 500],
] as const)('converts %s offsets and durations on the same input clock', (unit, begin, length) => {
  const rule: Rule = { ...say, startMs: 'part.begin', durationMs: 'part.length', unit }
  expect(timingFields(rule, { part: { begin, length } }, 16000)).toMatchObject({
    startMs: 1250,
    endMs: 1750,
  })
  expect(timingFields(rule, { part: { begin: -100, length } }, 16000).startMs).toBeUndefined()
})
it('rejects inverted ranges and does not coerce arbitrary timing strings', () => {
  const rule = { ...say, startMs: 'at', endMs: 'end', frameMs: 'frame' }
  expect(timingFields(rule, { at: 8, end: 1, frame: 'unknown' })).toEqual({
    startMs: 8,
    endMs: undefined,
    frameMs: undefined,
  })
})
it('maps the actual upload over missing samples without storing a frame per packet', () => {
  const c = new UploadClock(16000)
  const push = (startSample: number, produced: number) =>
    c.record({ startSample, sampleCount: 1600, bytes: new Uint8Array() }, produced)
  push(8000, 10100)
  push(9600, 10270)
  push(14400, 10500)
  push(16000, 10600)
  expect(c.origin).toBe(10000)
  const item = { kind: 'final', id: '1', text: 'abc', connectionId: 1 } as const
  expect(c.map({ ...item, startMs: 0, endMs: 200 })).toMatchObject({ startMs: 0, endMs: 200 })
  expect(c.map({ ...item, startMs: 200, endMs: 400, frameMs: 300 })).toMatchObject({
    startMs: 400,
    endMs: 600,
    frameMs: 500,
  })
  expect(c.map({ ...item, startMs: 10000 }).startMs).toBeUndefined()
})
