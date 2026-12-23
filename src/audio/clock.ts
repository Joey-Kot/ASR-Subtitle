import type { Frame, TranscriptEvent } from '../asr/types'

// A server counts only the samples we actually uploaded. After queue drops
// that position differs from the captured audio clock. One numeric anchor
// per discontinuity suffices; neither packets nor their contents are kept.
export class UploadClock {
  private anchors: { at: number; skipped: number }[] = []
  private sent = 0
  private first = 0
  origin = 0
  constructor(private rate: number) {}

  record({ startSample, sampleCount }: Frame, producedAt: number) {
    if (!sampleCount) return
    if (!this.sent) {
      this.origin = producedAt - (sampleCount * 1000) / this.rate
      this.first = startSample
    }
    const skipped = startSample - this.first - this.sent
    if (skipped !== this.anchors.at(-1)?.skipped) {
      this.anchors.push({ at: (this.sent * 1000) / this.rate, skipped })
      if (this.anchors.length > 128) this.anchors.shift()
    }
    this.sent += sampleCount
  }

  private position(ms?: number, end = false) {
    if (ms === undefined || ms > (this.sent * 1000) / this.rate + 250) return
    // Half-open intervals: the end of the last packet before a gap belongs
    // to the earlier segment, the next start belongs to the later one.
    const anchor = this.anchors.findLast((p) => p.at < ms || (!end && p.at === ms))
    return anchor && ms + (anchor.skipped * 1000) / this.rate
  }

  map(e: TranscriptEvent) {
    return {
      ...e,
      startMs: this.position(e.startMs),
      endMs: this.position(e.endMs, true),
      frameMs: this.position(e.frameMs),
    }
  }
}
