import type { AudioSpec, NetworkPrefs } from '../asr/types'
export function linear(x: number) {
  return Math.max(-32768, Math.min(32767, Math.round(x * 32768)))
}
export function mulaw(sample: number) {
  const sign = sample < 0 ? 0x80 : 0
  const n = Math.min(Math.abs(sample), 32635) + 132
  const exp = Math.max(0, 31 - Math.clz32(n) - 7)
  return ~(sign | (exp << 4) | ((n >> (exp + 3)) & 15)) & 255
}
export function alaw(sample: number) {
  const sign = sample < 0 ? 0x55 : 0xd5
  const n = sample < 0 ? -sample - 1 : sample
  const exp = Math.max(0, 31 - Math.clz32(n) - 7)
  return sign ^ ((exp << 4) | ((n >> (exp ? exp + 3 : 4)) & 15))
}
export function encodePCM(x: Float32Array, codec: string) {
  const pcm = codec === 'pcm_s16le'
  const bytes = new Uint8Array(x.length * (pcm ? 2 : 1))
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < x.length; i++) {
    const n = linear(x[i])
    if (pcm) view.setInt16(2 * i, n, true)
    else bytes[i] = codec === 'g711_ulaw' ? mulaw(n) : alaw(n)
  }
  return bytes
}
export class Packetizer {
  private buf: Float32Array
  private used = 0
  private rem = 0
  private limit = 0
  private next = 0
  private readonly c: number
  private readonly milli: number
  constructor(
    private a: AudioSpec,
    private emit: (samples: Float32Array, start: number, count: number) => void,
  ) {
    this.c = a.channels ?? 1
    this.milli = a.samplesPerPacket ? 1000 * a.samplesPerPacket : a.sampleRate! * (a.packetMs ?? 20)
    this.buf = new Float32Array(Math.ceil(this.milli / 1000) * this.c)
    this.allocate()
  }
  private allocate() {
    this.used = 0
    this.rem += this.milli
    this.limit = Math.floor(this.rem / 1000)
    this.rem %= 1000
  }
  private send(tail = false) {
    const len = this.used / this.c
    if (!len) return
    if (tail && (this.a.tailPolicy === 'pad' || this.a.codec === 'opus')) {
      this.buf.fill(0, this.used)
      this.used = this.limit * this.c
    }
    this.emit(this.buf.subarray(0, this.used), this.next, len)
    this.next += len
    this.allocate()
  }
  reset(start: number) {
    this.next = start
    this.rem = 0
    this.allocate()
  }
  push(block: Float32Array) {
    let i = 0
    while (i < block.length) {
      const len = Math.min(block.length - i, this.limit * this.c - this.used)
      this.buf.set(block.subarray(i, i + len), this.used)
      i += len
      this.used += len
      if (this.used === this.limit * this.c) this.send()
    }
  }
  flush() {
    this.send(true)
  }
}
export class TurnDetector {
  private active = 0
  private voice = 0
  private quiet = 0
  private noise = -70
  constructor(private prefs: NetworkPrefs) {}
  update(db: number, ms: number) {
    const hot =
      db >= Math.max(this.prefs.threshold, Math.min(-28, this.noise + 9)) - (this.active ? 5 : 0)
    if (!hot && !this.active) this.noise = this.noise * 0.96 + db * 0.04
    if (!this.active) {
      this.voice = hot ? this.voice + ms : 0
      if (this.voice >= 65) this.active = this.voice
      return false
    }
    this.active += ms
    this.quiet = hot ? 0 : this.quiet + ms
    if (this.quiet >= this.prefs.silenceMs || this.active >= this.prefs.maxTurnMs) {
      this.reset()
      return true
    }
    return false
  }
  reset() {
    this.voice = this.active = this.quiet = 0
  }
  finish() {
    const was = !!this.active || this.voice > 0
    this.reset()
    return was
  }
}
