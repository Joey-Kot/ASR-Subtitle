import type { Frame, NetworkPrefs } from '../asr/types'
export interface Output {
  frame: Frame
  commit: boolean
  lost: boolean
  producedAt: number
}
// Posted messages cannot be withdrawn. Keep only two in flight and
// retain the remaining transferable buffers in a drop-oldest queue.
export class FrameBuffer {
  private queue: Output[] = []
  private bytes = 0
  private count = 0
  private flight = 0
  private flush?: () => void
  constructor(
    private prefs: NetworkPrefs,
    private rate: number,
    private post: (data: Output) => void,
  ) {}
  get length() {
    return this.queue.length
  }
  get duration() {
    return (this.count * 1000) / this.rate
  }
  get byteLength() {
    return this.bytes
  }
  push(data: Output) {
    this.queue.push(data)
    this.count += data.frame.sampleCount
    this.bytes += data.frame.bytes.byteLength
    while (
      this.length > 1 &&
      (this.bytes > this.prefs.maxBytes || this.duration > this.prefs.bufferMs || this.length > 256)
    ) {
      this.shift()
      this.queue[0].lost = true
    }
    this.pump()
  }
  private shift() {
    const data = this.queue.shift()!
    this.count -= data.frame.sampleCount
    this.bytes -= data.frame.bytes.byteLength
    return data
  }
  private pump() {
    while (this.flight < 2 && this.length) {
      this.flight++
      this.post(this.shift())
    }
    if (!this.flight) {
      this.flush?.()
      this.flush = undefined
    }
  }
  acknowledge() {
    this.flight = Math.max(0, this.flight - 1)
    this.pump()
  }
  drain() {
    if (!this.flight) return Promise.resolve()
    return new Promise<void>((resolve) => {
      this.flush = resolve
    })
  }
}
