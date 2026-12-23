import { it, vi, expect, afterEach } from 'vitest'
import { signalTimeout, sleep, Problem } from '../../src/infra/common'
import { RealtimeSession } from '../../src/asr/session'
import { netDefaults } from '../../src/asr/types'
import { builtins, compile, fresh, checkPlatform } from '../../src/asr/spec'
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('cancels pending timeout and reconnect timers deterministically', async () => {
  vi.useFakeTimers()
  const c = new AbortController()
  const timed = signalTimeout(new Promise(() => {}), 100, c.signal, 'timeout')
  const check = expect(timed).rejects.toMatchObject({ code: 'timeout' })
  await vi.advanceTimersByTimeAsync(100)
  await check
  const waiting = sleep(5000, c.signal)
  c.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  expect(vi.getTimerCount()).toBe(0)
})
it('fails only the requested capability when no Opus encoder exists', () => {
  const p = fresh(builtins[1])
  vi.stubGlobal('AudioEncoder', undefined)
  expect(() => checkPlatform({ spec: p.spec, audio: { codec: 'opus' } })).toThrow('WebCodecs')
  expect(() => checkPlatform(compile(p))).not.toThrow()
})
it('sends typed parameters and omits inactive and unset fields from init', async () => {
  const sent: unknown[] = []
  class Socket {
    bufferedAmount = 0
    readyState = 1
    onopen?: () => void
    constructor() {
      queueMicrotask(() => this.onopen?.())
    }
    close() {}
    send(data: string) {
      sent.push(JSON.parse(data))
    }
  }
  vi.stubGlobal('WebSocket', Socket)
  const row = fresh(builtins[1])
  delete row.spec.ready
  row.spec.params.push(
    { id: 'flag', label: 'Flag', type: 'boolean', required: true },
    { id: 'count', label: 'Count', type: 'integer', default: 0 },
    { id: 'bias', label: 'Bias', type: 'number' },
    { id: 'prompt', label: 'Prompt', type: 'text', default: '' },
    { id: 'child', label: 'Child', type: 'text', default: 'hidden', when: { id: 'flag', equals: true } },
  )
  row.spec.init = {
    flag: '{{param:flag}}',
    list: ['{{param:bias}}', '{{param:count}}', '{{param:child}}'],
    child: '{{param:child}}',
    bias: '{{param:bias}}',
    prompt: '{{param:prompt}}',
  }
  const session = new RealtimeSession(compile(row), netDefaults, 1, {
    onGap: vi.fn(),
    onStage: vi.fn(),
    onFailure: vi.fn(),
    onEvent: vi.fn(),
  })
  await session.open({} as MediaStream)
  session.abort()
  expect(sent).toEqual([{ flag: false, list: [0], prompt: '' }])
})
it('backs out of a slow browser queue without replay', async () => {
  let written = 0,
    closed = false,
    gaps = 0
  const issues: Problem[] = []
  class SlowSocket {
    bufferedAmount = 500000
    readyState = 1
    onopen?: () => void
    constructor() {
      queueMicrotask(() => this.onopen?.())
    }
    close() {
      closed = true
    }
    send() {
      written++
    }
  }
  vi.stubGlobal('WebSocket', SlowSocket)
  const profile = fresh(builtins[1])
  delete profile.spec.ready
  const session = new RealtimeSession(compile(profile), netDefaults, 1, {
    onGap: () => gaps++,
    onStage: () => {},
    onFailure: (p) => issues.push(p),
    onEvent: () => {},
  })
  await session.open({} as MediaStream)
  for (let i = 0; i < 50; i++)
    session.writeFrame({ startSample: i * 640, sampleCount: 640, bytes: new Uint8Array(1280) })
  session.abort()
  expect(written).toBe(1)
  expect(issues).toHaveLength(1)
  expect(issues[0]).toMatchObject({ code: 'backlog', retry: true })
  expect(gaps).toBe(1)
  expect(closed).toBe(true)
})
