import type { Rule, TranscriptEvent } from './types'
import { settleMs, type Calibration } from '../captions/calibration'

type Phrase = { id: string; first: number; last: number; final?: number }

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export class Probe {
  private firstId?: string
  private previous = ''
  private readonly continuous: boolean
  private lastDeltaAt?: number
  private split?: string
  private closed = false
  private last = new Map<string, string>()
  private firstAt?: number
  private firstFinal?: number
  private secondAt?: number
  private cutoffAt?: number
  private firstSpeech = 0
  private phrases: Phrase[] = []
  private timedIds = new Set<string>()
  sentAt?: number
  started = 0
  second = 0
  constructor(rules: Rule[] = []) {
    const text = rules.filter((r) => r.text)
    this.continuous = text.length > 0 && text.every((r) => r.kind === 'delta' && !r.id)
  }
  begin(now: number, seconds: number, first = 0) {
    this.started = now
    this.firstSpeech = first * 1000
    this.second = seconds * 1000
  }
  sent(now: number) {
    this.sentAt ??= now
  }
  cutoff(now = performance.now()) {
    this.closed = true
    this.cutoffAt = now
  }
  // ID-less deltas share one local turn. Both samples have a 1.2 s pause.
  // Require a sentence boundary or a gap, not merely two successive tokens.
  private nextPhrase(text: string, now: number) {
    const last = this.lastDeltaAt
    this.lastDeltaAt = now
    const second = this.started + this.second
    if (last === undefined || this.closed || this.firstAt! >= second || now < second + 80) return false
    if (
      (last < second && now - last >= 600) ||
      /[\p{Sentence_Terminal}…\n][\p{Pe}\p{Pf}"'\s]*$/u.test(this.previous)
    )
      this.split ??= this.previous
    if (!this.split || !text.startsWith(this.split)) return false
    const first = words(this.split)
    const next = words(text.slice(this.split.length))
    return !!first && !!next && !first.startsWith(next) && !next.startsWith(first)
  }
  observe(e: TranscriptEvent, now: number) {
    if (e.clearTiming) this.timedIds.delete(e.id)
    const anchor = e.startMs ?? e.frameMs
    if (!this.closed && anchor !== undefined && anchor >= 0 && anchor <= now - this.started + 250)
      this.timedIds.add(e.id)
    if (!['delta', 'replace', 'final'].includes(e.kind) || !e.text.trim() || this.sentAt === undefined)
      return
    if (e.kind === 'final') this.firstFinal ??= now
    const text = (e.kind === 'delta' ? (this.last.get(e.id) ?? '') + e.text : e.text).slice(-2048)
    if (this.last.get(e.id) === text) {
      // The final can confirm an unchanged partial. It still ends the wait.
      if (e.kind === 'final') this.measure(e, now)
      return
    }
    if (this.last.size >= 16 && !this.last.has(e.id)) this.last.delete(this.last.keys().next().value!)
    this.last.set(e.id, text)
    this.firstAt ??= now
    if (!this.firstId && !this.closed) this.firstId = e.id
    if (e.id === this.firstId) {
      if (this.continuous && e.kind === 'delta' && this.nextPhrase(text, now)) this.secondAt ??= now
      this.previous = text
    } else if (
      this.firstId &&
      text.trim() !== this.previous.trim() &&
      now >= this.started + this.second + 80
    ) {
      this.secondAt ??= now
    }
    this.measure(e, now)
  }
  private measure(e: TranscriptEvent, now: number) {
    if (this.closed || !this.firstId) return
    const index = this.secondAt !== undefined && (this.continuous || e.id !== this.firstId) ? 1 : 0
    if (!index && e.id !== this.firstId) return
    if (!this.phrases[index] && !words(e.text)) return
    const phrase = (this.phrases[index] ??= { id: e.id, first: now, last: now })
    if (phrase.id !== e.id || phrase.final !== undefined) return
    phrase.last = now
    if (e.kind === 'final') phrase.final = now
  }
  calibration(): Calibration | undefined {
    const [a, b] = this.phrases
    if (!a || !b || this.outcome()) return
    const first = this.started + this.firstSpeech,
      second = this.started + this.second
    if (a.first < first || b.first < second || b.first <= a.first) return
    // Never use post-finish flushes as steady-state timing. ID-less streams
    // may also close the first subtitle as the next sentence starts.
    const readyA = a.final ?? Math.min(a.last + settleMs, this.continuous ? b.first : Infinity)
    const readyB = b.final ?? b.last + settleMs
    return {
      firstMs: Math.round(a.first - first),
      secondMs: Math.round(b.first - second),
      readyMs: Math.round(Math.max(readyA - first, readyB - second)),
      timed: this.timedIds.has(a.id) || this.timedIds.has(b.id),
    }
  }
  get latency() {
    return this.firstAt === undefined ? undefined : Math.max(0, Math.round(this.firstAt - this.sentAt!))
  }
  get transcript() {
    return [...this.last.values()].slice(-4).join('\n')
  }
  get late() {
    return this.firstAt !== undefined && !this.firstId
  }
  metrics(origin: number) {
    const rel = (t?: number) => (t === undefined ? undefined : Math.round(t - origin))
    return {
      firstPacket: rel(this.sentAt),
      firstText: rel(this.firstAt),
      firstFinal: rel(this.firstFinal),
      second: rel(this.secondAt),
      finish: rel(this.cutoffAt),
    }
  }
  outcome() {
    if (this.firstAt === undefined) return '已连接，但未收到有效文字。请核对语种、编码和事件映射。'
    if (this.late) return '未通过实时性测试：仅在结束输入后返回文字。'
    if (this.secondAt === undefined) return '已收到文字，但未确认第二句。请检查断句、语种及句子 ID。'
    return ''
  }
}
