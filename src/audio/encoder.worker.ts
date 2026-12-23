import { FrameBuffer } from './buffer'
import { Packetizer, encodePCM, TurnDetector } from './pcm'
import type { AudioSpec, NetworkPrefs } from '../asr/types'
const worker = self as unknown as {
  postMessage: (m: unknown, t?: Transferable[]) => void
  onmessage: (e: MessageEvent) => void
}
let output: FrameBuffer,
  lost = false
function send(
  bytes: Uint8Array<ArrayBuffer>,
  startSample: number,
  sampleCount: number,
  commit: boolean,
) {
  output.push({
    frame: { bytes, startSample, sampleCount },
    commit,
    lost,
    producedAt: performance.timeOrigin + performance.now(),
  })
  lost = false
}
function fail() {
  worker.postMessage({ type: 'error' })
}
worker.onmessage = async ({ data }) => {
  if (data === 'ack') {
    output.acknowledge()
    return
  }
  const {
    audio: a,
    prefs,
    client,
    port,
  }: { audio: AudioSpec; prefs: NetworkPrefs; client: boolean; port: MessagePort } = data
  const rate = a.sampleRate!,
    c = a.channels!
  const detector = new TurnDetector(prefs)
  output = new FrameBuffer(prefs, rate, (data) =>
    worker.postMessage({ type: 'frame', ...data }, [data.frame.bytes.buffer]),
  )
  let encoder: AudioEncoder | undefined
  const queue: { start: number; count: number; commit: boolean }[] = []
  let outputEnd = 0
  let first = -1,
    expected = -1,
    lastSignal = 0,
    sound = false,
    peak = -100
  if (a.codec === 'opus') {
    const config = {
      codec: 'opus',
      sampleRate: rate,
      numberOfChannels: c,
      bitrate: a.bitrate ?? 32000,
      opus: { format: 'opus' as const, frameDuration: (a.packetMs ?? 20) * 1000 },
    }
    try {
      if (!self.AudioEncoder || !(await AudioEncoder.isConfigSupported(config)).supported) return fail()
      encoder = new AudioEncoder({
        error: fail,
        output: (chunk) => {
          const meta = queue.shift() ?? { start: outputEnd, count: 0, commit: false }
          outputEnd = meta.start + meta.count
          const bytes = new Uint8Array(chunk.byteLength)
          chunk.copyTo(bytes)
          send(bytes, meta.start, meta.count, meta.commit)
        },
      })
      encoder.configure(config)
    } catch {
      return fail()
    }
  }
  const chunks = new Packetizer(a, (x, start, count) => {
    let power = 0
    for (const s of x) power += s * s
    const db = 10 * Math.log10(Math.max(1e-10, power / x.length))
    sound ||= db > -75
    peak = Math.max(peak, db)
    if (start + count - lastSignal >= rate * 0.5) {
      worker.postMessage({
        type: 'signal',
        sample: start + count,
        sound,
        level: Math.round(peak),
        queueMs: Math.round(output.duration),
        queueBytes: output.byteLength,
      })
      lastSignal = start + count
      sound = false
      peak = -100
    }
    const commit = client && detector.update(db, (count * 1000) / rate)
    if (a.codec === 'track') {
      if (commit) worker.postMessage({ type: 'commit' })
      return
    }
    if (encoder) {
      if (encoder.encodeQueueSize >= 20 || queue.length >= 25) {
        fail()
        return
      }
      queue.push({ start, count, commit })
      const data = new AudioData({
        format: 'f32',
        sampleRate: rate,
        numberOfChannels: c,
        numberOfFrames: x.length / c,
        timestamp: Math.round((start * 1e6) / rate),
        data: x as Float32Array<ArrayBuffer>,
      })
      encoder.encode(data)
      data.close()
    } else send(encodePCM(x, a.codec), start, count, commit)
  })
  port.onmessage = async (e) => {
    const m = e.data
    try {
      if (m === 'finish') {
        chunks.flush()
        if (encoder) {
          await encoder.flush()
          encoder.close()
        }
        await output.drain()
        if (client && detector.finish()) worker.postMessage({ type: 'commit' })
        worker.postMessage({ type: 'finished' })
        return
      }
      if (first < 0) first = m.start
      if (expected !== -1 && expected !== m.start) {
        chunks.reset(m.start - first)
        detector.reset()
        lost = true
      }
      expected = m.start + m.buffer.byteLength / (c * 4)
      chunks.push(new Float32Array(m.buffer))
      port.postMessage(m.buffer, [m.buffer])
    } catch {
      fail()
    }
  }
  worker.postMessage({ type: 'ready' })
}
