import { it, expect, describe } from 'vitest'
import { alaw, mulaw, encodePCM, Packetizer, TurnDetector } from '../../src/audio/pcm'
import { netDefaults, type AudioSpec } from '../../src/asr/types'
import { formatOK } from '../../src/asr/spec'

describe('audio clock', () => {
  it.each([
    [24000, 20, 180000],
    [44100, 15, 240000],
  ])('hour at %i Hz, %i ms', (rate, ms, expected) => {
    let total = 0,
      n = 0,
      error = 0
    const p = new Packetizer(
      { codec: 'pcm_s16le', sampleRate: rate, channels: 1, packetMs: ms },
      (_, start, count) => {
        n++
        total += count
        error = Math.max(
          error,
          Math.abs(total - Math.floor((n * rate * ms) / 1000)),
          Math.abs(start + count - total),
        )
      },
    )
    const chunks = [73, 128, 441, 183, 1003].map((x) => new Float32Array(x))
    for (let i = 0, r = rate * 3600; r > 0; i++) {
      const next = chunks[i % chunks.length].subarray(0, r)
      p.push(next)
      r -= next.length
    }
    p.flush()
    expect([n, total, error]).toEqual([expected, rate * 3600, 0])
  })
  it('interleaves stereo in little endian, saturating amplitudes', () => {
    const b = encodePCM(new Float32Array([-2, 1, 0, 0.5, -0.5, 2]), 'pcm_s16le')
    expect([...b]).toEqual([0, 128, 255, 127, 0, 0, 0, 64, 0, 192, 255, 127])
  })
  it('reference G.711 codewords', () => {
    expect([0, 1, -1, 1000, -1000, 32767, -32768].map(mulaw)).toEqual([255, 255, 127, 206, 78, 128, 0])
    expect([0, 1, -1, 1000, -1000, 32767, -32768].map(alaw)).toEqual([213, 213, 85, 250, 122, 170, 42])
  })
  it.each(['short', 'pad'] as const)('partial frames and gaps (%s)', (tailPolicy) => {
    const out: unknown[] = []
    const p = new Packetizer(
      { codec: 'pcm_s16le', sampleRate: 8000, channels: 2, samplesPerPacket: 2, tailPolicy },
      (b, start, n) => out.push([start, n, ...b]),
    )
    p.push(Float32Array.of(1, 2, 3, 4, 5, 6))
    p.reset(90)
    p.push(Float32Array.of(7, 8))
    p.flush()
    expect(out).toEqual([
      [0, 2, 1, 2, 3, 4],
      [90, 1, 7, 8, ...(tailPolicy === 'pad' ? [0, 0] : [])],
    ])
  })
  it.each([
    { codec: 'g711_ulaw', sampleRate: 16000, channels: 1 },
    { codec: 'opus', sampleRate: 44100, channels: 1 },
    { codec: 'opus', sampleRate: 48000, channels: 2, packetMs: 15 },
    { codec: 'pcm_s16le', sampleRate: 16000, channels: 1, samplesPerPacket: 64, packetMs: 10 },
  ])('rejects invalid audio %j', (a) => {
    expect(() => formatOK(a as AudioSpec, false)).toThrow()
  })
  it('commits once per pause, never for silence alone, and limits continuous turns', () => {
    const vad = new TurnDetector({ ...netDefaults, maxTurnMs: 2000, silenceMs: 400 })
    const feed = (db: number, n: number) =>
      Array.from({ length: n }, () => vad.update(db, 20)).filter(Boolean).length
    expect(feed(-95, 100)).toBe(0)
    expect(feed(-32, 40)).toBe(0)
    expect(feed(-95, 19)).toBe(0)
    expect(feed(-95, 120)).toBe(1)
    expect(feed(-15, 200)).toBe(2)
    expect(vad.finish()).toBe(false)
    feed(-25, 20)
    expect(vad.finish()).toBe(true)
    expect(vad.finish()).toBe(false)
  })
})
import { FrameBuffer, type Output } from '../../src/audio/buffer'
it('bounds time and bytes, drops stale turn markers and drains in order', async () => {
  const sent: Output[] = []
  const q = new FrameBuffer({ ...netDefaults, bufferMs: 60, maxBytes: 800 }, 8000, (d) => sent.push(d))
  for (let i = 0; i < 40; i++)
    q.push({
      frame: { startSample: i * 160, sampleCount: 160, bytes: new Uint8Array(320) },
      commit: i === 5,
      lost: false,
      producedAt: i * 20,
    })
  expect(q.duration).toBe(40)
  expect(q.byteLength).toBe(640)
  expect(sent).toHaveLength(2)
  let ended = false
  const done = q.drain().then(() => (ended = true))
  q.acknowledge()
  q.acknowledge()
  expect(ended).toBe(false)
  q.acknowledge()
  q.acknowledge()
  await done
  expect(sent.map((x) => x.producedAt)).toEqual([0, 20, 760, 780])
  expect(sent[2].lost).toBe(true)
  expect(sent.every((x) => !x.commit)).toBe(true)
  expect(q.length).toBe(0)
})
