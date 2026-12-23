import type { SessionPlan, TranscriptEvent, Frame, Match, NetworkPrefs } from './types'
import { render } from './spec'
import { syncMode, timingFields } from './sync'
import { SpeechLinks } from './links'
import { Problem, assert, limitTree, read, uuid, signalTimeout } from '../infra/common'
import { connect, type Wire, type Hooks, type Payload } from '../infra/net'
function matches(m: Match, value: unknown) {
  return read(value, m.path) === m.equals
}
function b64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(s)
}
function scalar(v: unknown) {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : undefined
}
type Handler = {
  onEvent: (e: TranscriptEvent) => void
  onFailure: (e: Problem) => void
  onStage: (stage: string) => void
  onGap: () => void
}
export class RealtimeSession {
  private wire?: Wire
  private controller = new AbortController()
  readonly signal = this.controller.signal
  private terminal = false
  private ready = false
  private turn = 0
  private speech = false
  private captures: Record<string, unknown> = {}
  private sessionKey = uuid()
  private omit = new Set<string>()
  private beat?: ReturnType<typeof setInterval>
  private done = false
  private resolveReady = () => {}
  private readyPromise = new Promise<void>((res) => (this.resolveReady = res))
  private applied = new Set<string>()
  private links?: SpeechLinks
  constructor(
    private plan: SessionPlan,
    private prefs: NetworkPrefs,
    readonly connectionId: number,
    private handler: Handler,
  ) {
    if (plan.spec.events.some((r) => r.kind === 'speech'))
      this.links = new SpeechLinks(syncMode(plan.spec) === 'turn_based', (id, time) =>
        handler.onEvent({ kind: 'start', id, text: '', connectionId, ...time }),
      )
    for (const p of plan.spec.params) {
      const value = plan.values[p.id]
      if (value == null || (value === '' && !(p.type === 'text' && p.default === '')))
        this.omit.add('{{param:' + p.id + '}}')
    }
  }
  private fail = (error: Problem) => {
    if (this.terminal || this.signal.aborted) return
    this.terminal = true
    this.handler.onFailure(error)
  }
  private message(template: any, bytes?: Uint8Array) {
    const { values, audio, token } = this.plan
    const value = render(template, {
      omit: this.omit,
      param: values,
      secret: { key: token },
      capture: this.captures,
      audio: {
        codec: audio.codec,
        channels: audio.channels,
        rate: audio.sampleRate,
        base64: bytes && b64(bytes),
      },
      runtime: { uuid: this.sessionKey, unix_ms: Date.now() },
    })
    return typeof value === 'string' ? value : JSON.stringify(value)
  }
  private input = (raw: string) => {
    if (this.signal.aborted || this.terminal) return
    try {
      assert(typeof raw === 'string' && raw.length <= 1048576, '消息过长或不是文本', '协议')
      const data = JSON.parse(raw)
      limitTree(data)
      const s = this.plan.spec
      if (s.ready && matches(s.ready, data)) {
        for (const [k, path] of Object.entries(s.captures ?? {})) {
          const v = scalar(read(data, path))
          assert(v !== undefined, '未收到会话字段 ' + path, '初始化')
          this.captures[k] = v
        }
        this.resolveReady()
        return
      }
      const rule =
        s.events.find((r) => r.when && matches(r, data) && matches(r.when, data)) ??
        s.events.find((r) => !r.when && matches(r, data))
      if (!rule || rule.kind === 'ignore') return
      const field = (path?: string) => (path ? read(data, path) : undefined)
      if (rule.kind === 'error') {
        const code = scalar(field(rule.code))
        const safe =
          code &&
          /^[a-zA-Z0-9_.-]{1,50}$/.test(code) &&
          (!this.plan.token || !code.includes(this.plan.token)) &&
          !/^(sk-|ek_|AKIA|AIza)/i.test(code)
            ? code
            : ''
        const retry =
          /^(?:429|503|rate_limit(?:_exceeded)?|server_error|temporarily_unavailable|service_unavailable|overloaded|connection_timeout)$/i.test(
            safe,
          )
        const reason = /^(?:429|rate_limit)/i.test(safe)
          ? '请求受限'
          : /auth|forbidden|invalid_api_key|denied/i.test(safe)
            ? '认证失败'
            : /model/i.test(safe)
              ? '模型不可用'
              : '服务端返回错误'
        throw new Problem(reason + (safe ? '：' + safe : ''), '识别', retry, safe || 'remote')
      }
      if (rule.kind === 'end') {
        if (!this.done) throw new Problem('服务提前结束会话', '识别', true)
        this.handler.onEvent({ id: 'end', kind: 'end', text: '', connectionId: this.connectionId })
        return
      }
      const eventId = scalar(field(rule.eventId))
      if (eventId) {
        if (this.applied.has(eventId)) return
        this.applied.add(eventId)
        if (this.applied.size > 512) this.applied.delete(this.applied.values().next().value!)
      }
      let id = scalar(field(rule.id))
      const source = scalar(field(rule.sourceId))
      const timing = timingFields(rule, data, this.plan.audio.sampleRate)
      if (rule.kind === 'speech') {
        if (!rule.id || (id && id.length < 512)) this.links?.speech(id, timing, !!rule.startMs)
        return
      }
      if (rule.kind === 'link') {
        if (id && id.length < 512 && source && source.length < 512) this.links?.link(id, source)
        return
      }
      if (rule.id && (!id || id.length >= 512)) {
        // Missing optional boundary metadata must not kill the audio session.
        if (rule.kind === 'start') return
        throw new Problem('缺少有效的句子 ID', '解析')
      }
      id ??= 'local-' + this.turn
      let kind = rule.kind
      const rawText = field(rule.text)
      const val =
        typeof rawText === 'string' && this.plan.token.length >= 6
          ? rawText.replaceAll(this.plan.token, '[已隐藏]')
          : rawText
      if (rule.text)
        assert(
          typeof val === 'string' || (val === null && kind === 'final'),
          '缺少有效的转写文本',
          '解析',
        )
      if (kind === 'final' && !val?.trim()) kind = 'empty'
      if (kind === 'final' || kind === 'empty') this.turn++
      const event: TranscriptEvent = {
        kind,
        id,
        connectionId: this.connectionId,
        text: typeof val === 'string' ? val : '',
        eventId,
        ...timing,
        previous: scalar(field(rule.previous)),
        order: Number.isFinite(field(rule.order)) ? field(rule.order) : undefined,
        revision: Number.isFinite(field(rule.revision)) ? field(rule.revision) : undefined,
      }
      this.links?.align(event, source && source.length < 512 ? source : undefined)
      this.handler.onEvent(event)
    } catch (e) {
      this.fail(e instanceof Problem ? e : new Problem('收到无法解析的实时消息', '解析'))
    }
  }
  async open(stream: MediaStream, lock?: Hooks['lock']) {
    const s = this.plan.spec
    this.handler.onStage('连接中')
    const init = s.init !== undefined ? this.message(s.init) : undefined
    this.wire = await signalTimeout(
      connect(this.plan, {
        signal: this.signal,
        stream,
        lock,
        input: this.input,
        fail: this.fail,
        init,
      }),
      this.prefs.connectMs,
      this.signal,
      '连接',
    )
    this.signal.throwIfAborted()
    this.handler.onStage('等待就绪')
    if (init !== undefined && s.transport !== 'dual') this.wire.send(init)
    if (s.ready) await signalTimeout(this.readyPromise, this.prefs.readyMs, this.signal, '等待协议就绪')
    this.ready = true
    if (s.heartbeat)
      this.beat = setInterval(() => this.send(this.message(s.heartbeat!.message)), s.heartbeat.everyMs)
  }
  buffered() {
    return this.wire?.buffered() ?? 0
  }
  sourceChanged() {
    // The timeline retired the previous clip's IDs. A delta-only service
    // never sends a final to advance our synthetic ID on its own.
    this.turn++
    this.links?.clear()
  }
  startTrack() {
    this.wire?.startTrack?.()
  }
  private send(data: Payload) {
    if (!this.ready || !this.wire || this.terminal || this.signal.aborted) return false
    try {
      const a = this.plan.audio
      const kbps =
        a.codec === 'opus'
          ? (a.bitrate ?? 32000)
          : a.codec === 'track'
            ? 256000
            : a.sampleRate! * a.channels! * (a.codec === 'pcm_s16le' ? 16 : 8)
      const budget = Math.min(
        this.prefs.maxBytes,
        Math.max(2048, ((kbps * this.prefs.bufferMs) / 8000) * (this.plan.spec.frame ? 1.6 : 1)),
      )
      const size = typeof data === 'string' ? new TextEncoder().encode(data).byteLength : data.byteLength
      const buffered = this.wire.buffered()
      if (size > this.prefs.maxBytes) throw new Problem('单包超出字节上限，请缩短分包或增大上限', '网络')
      if (buffered > budget || buffered + size > this.prefs.maxBytes) {
        this.handler.onGap()
        throw new Problem('网络发送积压，丢弃旧连接', '网络', true, 'backlog')
      }
      this.wire.send(data)
      return true
    } catch (e) {
      this.fail(e instanceof Problem ? e : new Problem('发送失败', '网络', true))
      return false
    }
  }
  writeFrame(frame: Frame, commit = false, lost = false) {
    if (this.done || !this.ready || this.terminal || this.signal.aborted) return
    if (lost) {
      this.speech = false
      this.handler.onGap()
    }
    const tmpl = this.plan.spec.frame
    try {
      if (this.send(tmpl === undefined ? frame.bytes : this.message(tmpl, frame.bytes))) {
        this.speech = true
        if (commit) this.commitTurn()
        return true
      }
    } catch {
      this.fail(new Problem('送帧模板无效', '协议'))
    }
  }
  commitTurn() {
    const s = this.plan.spec
    if (s.turn !== 'client' || this.done || (!this.speech && s.transport !== 'webrtc')) return
    this.send(this.message(s.commit))
    this.speech = false
  }
  finishInput() {
    if (this.done) return
    this.done = true
    clearInterval(this.beat)
    if (this.plan.spec.finish !== undefined) this.send(this.message(this.plan.spec.finish))
    this.wire?.finish?.()
  }
  abort() {
    if (this.signal.aborted) return
    this.terminal = true
    clearInterval(this.beat)
    this.controller.abort()
    this.wire?.close()
    this.wire = undefined
  }
}
