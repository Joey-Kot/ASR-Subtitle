import type { TranscriptEvent } from '../asr/types'
import { Cue } from './cue'
import { OrderedTurns, type Position } from './order'

export interface CaptionView {
  text: string
  expiry: number
  version: number
}
interface Line {
  cue: Cue
  locked: boolean
  revision?: number
}
export class Timeline {
  private lines = new OrderedTurns<Line>()
  private connection = 0
  private version = 0
  private retired = new Set<string>()
  resetConnection(id: number) {
    const current = this.current(Date.now())
    for (const [k, v] of this.lines) if (v !== current || !v.locked) this.lines.delete(k)
    this.retired.clear()
    this.connection = id
    this.version++
  }
  clear() {
    for (const k of this.lines.keys()) this.retired.add(k)
    while (this.retired.size > 128) this.retired.delete(this.retired.values().next().value!)
    this.lines.clear()
    this.version++
  }
  setTTL(from: number, to: number) {
    const now = Date.now()
    for (const { cue } of this.lines.values()) if (cue.expiry > now) cue.expiry += to - from
    this.version++
  }
  add(e: TranscriptEvent, now = Date.now(), ttl = 4000) {
    if (e.connectionId !== this.connection || ['end', 'ignore', 'error'].includes(e.kind)) return
    const key = e.connectionId + ':' + e.id
    if (this.retired.has(key)) return
    let row = this.lines.get(key)
    if (
      (row?.locked && e.kind !== 'start') ||
      (row?.revision !== undefined &&
        e.revision !== undefined &&
        (row.revision > e.revision ||
          (row.revision === e.revision && !['final', 'empty'].includes(e.kind))))
    )
      return
    row = this.lines.record(e, now, () => ({ locked: false, cue: new Cue() }))
    if (e.kind === 'start') return
    row.cue.update(e, now, ttl)
    if (e.revision !== undefined) row.revision = e.revision
    row.locked = e.kind === 'final' || e.kind === 'empty'
    this.version++
  }
  private current(now: number) {
    // An empty start isn't a new caption. Once a successor has shown text,
    // its expiry or retraction must not reveal an older item underneath.
    let current: (Line & Position) | undefined
    for (const line of this.lines.values()) {
      if (!line.cue.expiry || line.wait > now) continue
      if (
        !current ||
        line.connectionId > current.connectionId ||
        (line.connectionId === current.connectionId && line.rank >= current.rank)
      )
        current = line
    }
    return current
  }
  view(now = Date.now()): CaptionView {
    const cue = this.current(now)?.cue
    if (!cue?.text || cue.expiry <= now) return { text: '', expiry: 0, version: this.version }
    return { text: cue.text, expiry: cue.expiry, version: this.version }
  }
}
