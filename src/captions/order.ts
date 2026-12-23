import type { TranscriptEvent } from '../asr/types'

export interface Position {
  connectionId: number
  rank: number
  order?: number
  previous?: string
  chain: string
  wait: number
}

// Both renderers can receive a start before its ordering metadata, or a
// successor before its predecessor. Keep only the bounded active history.
export class OrderedTurns<T> extends Map<string, T & Position> {
  private next = 0

  record(e: TranscriptEvent, now: number, create: () => T) {
    const key = e.connectionId + ':' + e.id
    const previous = e.previous ? e.connectionId + ':' + e.previous : undefined
    let row = this.get(key)
    if (
      row &&
      (e.order === undefined || row.order === e.order) &&
      (!previous || previous === row.previous)
    )
      return row
    if (!row) {
      row = { ...create(), connectionId: e.connectionId, rank: ++this.next, wait: 0, chain: key }
      this.set(key, row)
      if (this.size > 128) this.delete(this.keys().next().value!)
    }
    if (e.order !== undefined) row.order = e.order
    if (previous && previous !== row.previous) {
      row.previous = previous
      row.wait = this.has(previous) ? 0 : now + 350
    }
    this.reorder(key, row, new Set())
    return row
  }

  private reorder(key: string, row: Position, visited: Set<string>) {
    if (visited.has(key)) return
    visited.add(key)
    const prior = row.previous && this.get(row.previous)
    row.chain = prior ? prior.chain : key
    if (prior) {
      row.wait = 0
      if (row.order === undefined) row.rank = prior.rank + 1
    }
    if (row.order !== undefined) {
      row.rank = row.order
      row.wait = 0
    }
    this.next = Math.max(this.next, row.rank)
    for (const [id, child] of this) if (child.previous === key) this.reorder(id, child, visited)
  }
}
