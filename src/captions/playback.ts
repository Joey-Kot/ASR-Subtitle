import type { TranscriptEvent } from '../asr/types'
import { splitCues } from './cue'
import { settleMs } from './calibration'
import { OrderedTurns, type Position } from './order'

export interface PlaybackPrefs {
  enabled: boolean
  leadSeconds: number
  offsetMs: number
}
export const playbackDefaults: PlaybackPrefs = { enabled: false, leadSeconds: 3, offsetMs: 0 }
export const playbackRanges = { leadSeconds: [1, 60], offsetMs: [-30000, 30000] } as const
export const offsetStepMs = 100

export interface MediaPoint {
  time: number
  wall: number
  rate: number
  running: boolean
  ended: boolean
}

export function project(point: MediaPoint, wall: number) {
  return point.time + (point.running ? (Math.max(0, wall - point.wall) * point.rate) / 1000 : 0)
}

const minCueSeconds = 0.9

// Rewind along the source's actual clock, including pauses and rate changes.
// Neither the viewer's currentTime nor elapsed time since opening the tab is an audio clock.
export class MediaClock {
  private history: MediaPoint[] = []
  record(point: MediaPoint) {
    const last = this.history.at(-1)
    if (last && point.wall < last.wall) return
    this.history.push(point)
    while (this.history.length > 1024 || this.history[1]?.wall < point.wall - 120000)
      this.history.shift()
  }
  at(wall: number) {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const p = this.history[i]
      if (wall >= p.wall)
        return Math.min(project(p, Math.min(wall, p.wall + 500)), this.history[i + 1]?.time ?? Infinity)
    }
    return this.history[0]?.time
  }
  untimedStart(received: number) {
    const last = this.history.at(-1)
    // A final received after EOF cannot start at duration: the viewer would
    // close before it was ever visible. Reserve the last cue slot instead.
    if (last?.ended && received >= last.wall)
      return Math.max(this.history[0].time, last.time - minCueSeconds)
    return this.at(received)
  }
}

export interface TimedEvent {
  event: TranscriptEvent
  received: number
  origin: number
}

interface Segment {
  text: string
  estimate: number
  frame?: number
  last: number
  complete: boolean
  shown?: boolean
}
interface Turn {
  pieces: Segment[]
  revision?: number
  locked: boolean
  start?: number
  end?: number
  lastFrame?: number
}

interface CuePosition {
  row: Position
  timed: boolean
  start: number
}

// Prefer two real audio anchors. Otherwise, a late predecessor must not
// displace its successor just because its final arrived later.
function precedes(row: Position, timed: boolean, start: number, other?: CuePosition) {
  if (!other) return false
  const prior = other.row
  if (
    row.connectionId === prior.connectionId &&
    (!timed || !other.timed || start === other.start) &&
    (row.chain === prior.chain || (row.order !== undefined && prior.order !== undefined)) &&
    row.rank !== prior.rank
  )
    return row.rank < prior.rank
  return start < other.start
}

const hasWords = /[\p{L}\p{N}\p{S}]/u
// A translation stream may have neither IDs nor a final. Wait for the next
// sentence or a quiet interval in TEXT delivery; never partition the audio.
export class PlaybackCaptions {
  readonly clock = new MediaClock()
  private turns = new OrderedTurns<Turn>()
  private connection = 0
  private floor?: CuePosition
  constructor(
    private offsetMs = 0,
    private defaultMs = 0,
    private fallbackMs = 0,
  ) {}

  resetConnection(id: number) {
    if (id < this.connection) return false
    if (id === this.connection) return true
    this.connection = id
    for (const [key, row] of this.turns) if (!row.locked) this.turns.delete(key)
    return true
  }

  setOffset(ms: number, defaultMs = this.defaultMs, fallbackMs = this.fallbackMs) {
    if (ms === this.offsetMs && defaultMs === this.defaultMs && fallbackMs === this.fallbackMs) return
    this.offsetMs = ms
    this.defaultMs = defaultMs
    this.fallbackMs = fallbackMs
    // A timing edit may put an earlier cue back under the playhead.
    this.floor = undefined
  }

  add({ event: e, received, origin }: TimedEvent) {
    if (!this.resetConnection(e.connectionId)) return
    const key = e.connectionId + ':' + e.id
    let row = this.turns.get(key)
    if (
      (row?.locked && e.kind !== 'start') ||
      (e.kind !== 'start' &&
        row?.revision !== undefined &&
        e.revision !== undefined &&
        (e.revision < row.revision ||
          (e.revision === row.revision && e.kind !== 'final' && e.kind !== 'empty')))
    )
      return
    row = this.turns.record(e, received, () => ({ pieces: [], locked: false }))
    const offset = (ms?: number) =>
      ms !== undefined && ms >= 0 && origin + ms <= received + 250
        ? this.clock.at(origin + ms)
        : undefined
    const start = offset(e.startMs),
      end = offset(e.endMs)
    const estimate = this.clock.untimedStart(received)
    if (estimate === undefined) return
    if (e.clearTiming) row.start = row.end = undefined
    if (start !== undefined && !row.pieces[0]?.shown) row.start = start
    if (end !== undefined) row.end = end
    // A link or speech boundary may arrive after the text, even after its final.
    // It may retime a queued line, but must never reopen the transcript.
    // A start event can mean "audio committed", not "speaker started".
    // Without an offset, anchor the first actual text instead.
    if (e.kind === 'start') return
    if (e.revision !== undefined) row.revision = e.revision
    row.locked = e.kind === 'final' || e.kind === 'empty'
    if (e.kind === 'empty') {
      row.pieces = []
      return
    }
    if (!e.text) return
    const last = row.pieces.at(-1)
    const delta = e.kind === 'delta'
    // When the next burst starts after an unpunctuated line, don't append
    // the new sentence to an already visible line. Attach trailing punctuation.
    const gap = last && (received - last.last >= settleMs || last.shown) && hasWords.test(e.text)
    const append = delta && last && !gap
    const text = append ? last.text + e.text : e.text
    const from = delta ? row.pieces.length - (append ? 1 : 0) : 0
    const parts = splitCues(text.slice(-4096))
    let frame = offset(e.frameMs)
    if (frame !== undefined && row.lastFrame !== undefined && frame < row.lastFrame) frame = undefined
    if (frame !== undefined) row.lastFrame = frame
    const next: Segment[] = []
    for (const [i, part] of parts.entries()) {
      const prior = row.pieces[from + i]
      const piece = {
        text: part,
        // A frame clock identifies a point in the stream, not a token or a
        // sentence ID. Don't slide a cue forward on every subsequent delta.
        frame: prior ? prior.frame : frame,
        estimate: prior?.estimate ?? estimate,
        last: received,
        complete: row.locked || i < parts.length - 1,
      }
      if (prior?.shown) {
        // A late final may correct the displayed cue once, not on each token.
        if (row.locked || (append && !hasWords.test(e.text)))
          Object.assign(prior, piece, { complete: true })
        next.push(prior)
      } else {
        next.push(piece)
      }
    }
    if (from && row.pieces[from - 1]) row.pieces[from - 1].complete = true
    row.pieces.splice(from, row.pieces.length - from, ...next)
    if (row.pieces.length > 128) row.pieces.splice(0, row.pieces.length - 128)
  }

  at(viewerTime: number, ttlMs: number, wall = Date.now()) {
    // Manual adjustment is relative to the displayed baseline. Apply the
    // measured lag only to individual cues without a usable source anchor.
    const time = Math.round(viewerTime * 1000) - (this.offsetMs - this.defaultMs)
    let best: Segment | undefined,
      position: CuePosition | undefined,
      until = 0
    for (const row of this.turns.values()) {
      const span =
        row.start !== undefined && row.end !== undefined && row.end > row.start ? row.end - row.start : 0
      const length = span ? row.pieces.reduce((n, p) => n + p.text.length, 0) : 0
      let cursor = 0,
        previous = -Infinity
      for (const [i, part] of row.pieces.entries()) {
        let start =
          Math.round((part.frame ?? part.estimate) * 1000) +
          (part.frame === undefined ? this.fallbackMs : 0)
        const anchor = row.start
        const anchored = anchor !== undefined && (i === 0 || length > 0)
        if (anchored) start = Math.round((anchor + (length ? (span * cursor) / length : 0)) * 1000)
        cursor += part.text.length
        // Multiple lines can arrive in one packet or share one frame.
        if (start <= previous) start = previous + minCueSeconds * 1000
        previous = start
        if (start > time) continue
        if (!part.complete && wall - part.last < settleMs) continue
        if (!hasWords.test(part.text)) continue
        const timed = anchored || part.frame !== undefined
        if (precedes(row, timed, start, this.floor) || precedes(row, timed, start, position)) continue
        best = part
        position = { row, timed, start }
        const end = row.end === undefined ? undefined : Math.round(row.end * 1000)
        until = end !== undefined && end > start && i === row.pieces.length - 1 ? end : start + ttlMs
      }
    }
    if (!best) return ''
    this.floor = position
    best.shown = true
    return time < until ? best.text.trim() : ''
  }
}
