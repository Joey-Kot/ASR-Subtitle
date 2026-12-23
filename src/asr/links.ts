import type { TranscriptEvent } from './types'

type Range = Pick<TranscriptEvent, 'startMs' | 'endMs'>
type Output = { source?: string; seen: boolean; conflict?: boolean; direct?: boolean }

function remember<T>(map: Map<string, T>, id: string, data: T) {
  map.set(id, data)
  if (map.size > 128) map.delete(map.keys().next().value!)
}

// One instance per connection. Store only IDs and timing, never speech or text.
// The input and output namespaces are deliberately separate.
export class SpeechLinks {
  private inputs = new Map<string, Range>()
  private outputs = new Map<string, Output>()
  private pending?: string | null
  private anonymous = 0

  constructor(
    private ordered: boolean,
    private patch: (id: string, time: Range & { clearTiming?: boolean }) => void,
  ) {}

  clear() {
    this.pending = undefined
    this.inputs.clear()
    this.outputs.clear()
  }

  speech(id: string | undefined, { startMs, endMs }: Range, begins: boolean) {
    if (!id) {
      if (!this.ordered) return
      if (begins) this.anonymous++
      id = '#' + this.anonymous
    }
    const range = this.inputs.get(id) ?? {}
    if (begins && range.startMs === undefined && this.ordered) {
      // Two unclaimed inputs (interruption, skipped reply, merged turns):
      // never guess which one produced the next response or keep a shifted FIFO.
      this.pending = this.pending === undefined || this.pending === id ? id : null
    }
    if (startMs !== undefined) range.startMs = startMs
    if (endMs !== undefined) range.endMs = endMs
    remember(this.inputs, id, range)
    if (range.startMs === undefined) return
    for (const [key, out] of this.outputs)
      if (out.seen && !out.direct && out.source === id) this.patch(key, range)
  }

  link(id: string, source: string) {
    const out = this.outputs.get(id) ?? { seen: false }
    if (out.direct || out.conflict || out.source === source) return
    if (out.source !== undefined) {
      // Contradictory metadata is not an ordering hint.
      out.conflict = true
      delete out.source
      if (out.seen) this.patch(id, { clearTiming: true })
      return
    }
    out.source = source
    remember(this.outputs, id, out)
    const range = this.inputs.get(source)
    if (out.seen && range?.startMs !== undefined) this.patch(id, range)
  }

  align(e: TranscriptEvent, source?: string) {
    if (source) this.link(e.id, source)
    let out = this.outputs.get(e.id)
    if (!out) {
      out = { seen: false }
      if (this.ordered) {
        out.source = this.pending ?? undefined
        this.pending = undefined
      }
      remember(this.outputs, e.id, out)
    }
    out.seen = e.kind !== 'empty'
    if (e.startMs !== undefined) out.direct = true
    const range = out.source && this.inputs.get(out.source)
    if (range && !out.direct && range.startMs !== undefined) {
      e.startMs = range.startMs
      e.endMs ??= range.endMs
    }
  }
}
