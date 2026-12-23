import type { TranscriptEvent } from '../asr/types'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const content = /[\p{L}\p{N}\p{S}]/u
const wide =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60]/u
const terminal = /[\p{Sentence_Terminal}…\r\n]/u
const closing = /[\p{Pe}\p{Pf}\s]/u
const clause = /[,，、;；]/u
const limit = 56 // Approx. 28 full-width characters, independent of the player's resolution.

function endsSentence(text: string, index: number, glyph: string) {
  if (!terminal.test(glyph)) return false
  if (glyph !== '.' && glyph !== '．') return true
  // Decimals, domains, initials and common titles aren't sentence breaks.
  if (/[a-z0-9０-９]/i.test(text[index + 1] ?? '')) return false
  return !/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|[a-z]\.[a-z])$/i.test(
    text.slice(Math.max(0, index - 8), index),
  )
}

// A boundary is pending until the next word arrives: keep punctuation and
// closing quotes on screen rather than flashing blank between two deltas.
function cueStart(text: string, cuts?: number[]) {
  let start = 0,
    pending = 0,
    width = 0,
    space = 0,
    spaceWidth = 0
  for (const { index, segment } of graphemes.segment(text)) {
    const end = index + segment.length
    const size = wide.test(segment) ? 2 : 1
    if (content.test(segment) && (pending || width + size > limit)) {
      start = pending || space || index
      cuts?.push(start)
      width = pending || !space ? 0 : width - spaceWidth
      pending = space = 0
    }
    width += size
    if (endsSentence(text, index, segment) || (width >= limit / 2 && clause.test(segment))) {
      pending = end
    } else if (
      pending &&
      (closing.test(segment) || (/["']/.test(segment) && !/\s/.test(text[index - 1])))
    ) {
      pending = end
    } else if (width >= limit / 2 && /\s/u.test(segment)) {
      space = end
      spaceWidth = width
    }
  }
  return start
}

// Buffered playback needs every subtitle in a snapshot, not just the last one.
export function splitCues(text: string) {
  const cuts = [0]
  cueStart(text, cuts)
  return cuts.map((start, i) => text.slice(start, cuts[i + 1]))
}

// Snapshots can change punctuation in an already displayed prefix. Match the
// spoken characters as a fallback, but allow a genuinely rewritten snapshot.
function skipPrefix(text: string, prefix: string) {
  if (text.startsWith(prefix)) return prefix.length
  const chars = text.matchAll(/[\p{L}\p{N}\p{S}]/gu)
  let end = 0
  for (const glyph of prefix) {
    if (!content.test(glyph)) continue
    const match = chars.next().value
    if (!match || match[0] !== glyph) return 0
    end = match.index + glyph.length
  }
  return end
}

// The provider owns the transcript of a turn; the player sees just its
// current cue. Retain a bounded tail for cumulative snapshots and late finals.
export class Cue {
  private raw = ''
  private discarded = 0
  private start = 0
  text = ''
  expiry = 0

  update(e: TranscriptEvent, now: number, ttl: number) {
    const expired = this.expiry !== 0 && this.expiry <= now
    const hidden = expired ? this.raw.length : this.start
    const delta = e.kind === 'delta'
    let next = e.kind === 'empty' ? '' : delta ? this.raw + e.text : e.text
    // Long-running cumulative streams still use offsets from the start of the turn.
    if (!delta && this.discarded) {
      if (next.startsWith(this.raw.slice(0, hidden), this.discarded)) next = next.slice(this.discarded)
      else this.discarded = 0
    }
    if (next === this.raw) return
    const skip = delta ? hidden : skipPrefix(next, this.raw.slice(0, hidden))
    // A delayed correction of a silent turn shouldn't put it back on screen.
    if (expired && e.kind === 'final' && this.raw && !skip) return

    const clipped = Math.max(0, next.length - 4096)
    const tail = next.slice(Math.max(skip, clipped))
    const offset = cueStart(tail)
    const visible = tail.slice(offset).trim()
    const text = content.test(visible) ? visible : ''
    const newPage = offset > 0 && next.startsWith(this.raw)
    if (text && (expired || newPage || this.text !== text)) this.expiry = now + ttl
    this.discarded += clipped
    this.raw = next.slice(clipped)
    this.start = Math.max(0, skip - clipped) + offset
    this.text = text
  }
}
