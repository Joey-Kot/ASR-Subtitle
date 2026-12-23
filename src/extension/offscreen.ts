import { checkPlatform } from '../asr/spec'
import { capture, sample, type Source } from '../capture/source'
import { audioPipe } from '../audio/graph'
import { UploadClock } from '../audio/clock'
import { RealtimeSession } from '../asr/session'
import { Probe } from '../asr/probe'
import { Timeline } from '../captions/timeline'
import { rpc, trusted, protocolVersion, type Launch, type Status, type Diagnostics } from './messages'
import { Problem, explain, sleep, signalTimeout, accessFor } from '../infra/common'

const runs = new Map<string, Run>()
function observeWorker() {
  const port = chrome.runtime.connect({ name: 'studio' })
  port.onDisconnect.addListener(() => {
    if (chrome.runtime?.id) setTimeout(observeWorker, 500)
  })
}
observeWorker()
const report = (status: Status) => {
  void chrome.runtime
    .sendMessage({
      version: protocolVersion,
      to: status.target ? 'bg' : 'options',
      action: 'progress',
      status,
    })
    .catch(() => {})
}
class Run {
  readonly ctl = new AbortController()
  private timeline = new Timeline()
  private session?: RealtimeSession
  private graph?: ReturnType<typeof audioPipe>
  private source?: Source
  private countdown?: ReturnType<typeof setTimeout>
  private monitor?: ReturnType<typeof setInterval>
  private closing = false
  private started = performance.now()
  private opened?: number
  private lastSample = performance.now()
  private lastSound = performance.now()
  private probe?: Probe
  private releaseWait = () => {}
  private resultReady = new Promise<void>((r) => (this.releaseWait = r))
  private frames = 0
  private samples = 0
  private level?: number
  private queueMs = 0
  private queueBytes = 0
  private firstPacketMs?: number
  private firstTextMs?: number
  private epoch = 0
  private reconnects = 0
  private cycle = 0
  private ttl: number
  private lastView = ''
  status: Status
  constructor(readonly job: Launch & { ttl: number }) {
    this.ttl = job.ttl
    if (!job.target) this.probe = new Probe(job.plan.spec.events)
    this.status = {
      sid: job.sid,
      owner: job.owner,
      profileId: job.plan.profileId,
      access: accessFor(job.plan.endpoint, job.plan.spec.auth.kind === 'openai'),
      target: job.target,
      cycle: 0,
      state: 'connecting',
      phase: '准备音频',
      gaps: 0,
    }
  }
  diagnostics(): Diagnostics {
    const track = this.source?.stream.getAudioTracks()[0]
    const settings = track?.getSettings()
    return {
      phase: this.status.phase,
      state: track?.muted ? '静音' : (track?.readyState ?? '等待音轨'),
      sourceRate: settings?.sampleRate,
      sourceChannels: settings?.channelCount,
      level: this.level,
      frames: this.frames,
      samples: this.samples,
      firstPacketMs: this.firstPacketMs,
      firstTextMs: this.firstTextMs,
      queueMs: this.queueMs,
      queueBytes: this.queueBytes,
      wireBytes: this.session?.buffered() ?? 0,
      gaps: this.status.gaps ?? 0,
      reconnects: this.reconnects,
    }
  }
  private update(changes: Partial<Status>) {
    if (this.ctl.signal.aborted) return
    Object.assign(this.status, changes)
    if (this.probe)
      Object.assign(this.status, {
        latency: this.probe.latency,
        calibration:
          this.status.state === 'passed' && !this.status.gaps ? this.probe.calibration() : undefined,
        late: this.probe.late,
        transcript: this.probe.transcript,
        timing: {
          opened: this.opened,
          ...this.probe.metrics(this.started),
          end: ['passed', 'failed'].includes(this.status.state)
            ? Math.round(performance.now() - this.started)
            : undefined,
        },
      })
    report(this.status)
  }
  private refresh = () => {
    if (
      !this.probe &&
      this.status.state === 'active' &&
      !this.closing &&
      performance.now() - this.lastSample > 5500 &&
      this.status.phase !== '音轨未送入采样'
    ) {
      this.update({ phase: '音轨未送入采样' })
    }
    if (this.probe || this.job.target?.pair || this.ctl.signal.aborted) return
    const current = this.timeline.view(),
      stamp = current.version + '|' + current.text
    if (stamp !== this.lastView) {
      this.lastView = stamp
      this.update({ view: current })
    }
  }
  clear() {
    this.session?.sourceChanged()
    this.timeline.clear()
    this.refresh()
  }
  reposition(cycle: number) {
    if (!this.job.target?.pair || cycle <= this.cycle || this.closing) return
    // A provider may continue emitting anonymous deltas after a seek. Start
    // another realtime session, keeping the original authorized capture.
    this.cycle = cycle
    this.update({ cycle, state: 'connecting', phase: '准备音频' })
    this.session?.abort()
  }
  setTTL(v: number) {
    if (v !== this.ttl) {
      this.timeline.setTTL(this.ttl, v)
      this.ttl = v
      this.refresh()
    }
  }
  private ended = async () => {
    if (this.closing || this.ctl.signal.aborted) return
    this.closing = true
    try {
      if (!this.session) return this.stop('音源已结束')
      await this.graph?.flush()
      this.probe?.cutoff()
      this.session.finishInput()
      this.update({ phase: '等待最终结果' })
      await Promise.race([this.resultReady, sleep(this.job.prefs.endMs, this.ctl.signal)])
      if (this.probe) {
        const error = this.probe.outcome()
        this.stop(error || '实时转写通过', error ? 'failed' : 'passed')
      } else this.stop('播放结束')
    } catch (e) {
      this.stop(explain(e), 'failed')
    }
  }
  stop(phase = '已停止', state: Status['state'] = 'stopped') {
    if (this.ctl.signal.aborted) return
    this.update({ phase, state })
    this.ctl.abort()
    this.session?.abort()
    this.graph?.release()
    this.source?.release()
    clearTimeout(this.countdown)
    clearInterval(this.monitor)
    runs.delete(this.job.sid)
    void chrome.runtime
      .sendMessage({ version: protocolVersion, to: 'bg', action: 'released', sid: this.job.sid })
      .catch(() => {})
  }
  async start() {
    const { signal } = this.ctl
    const { prefs, plan, target, streamId, lang } = this.job
    try {
      this.update({})
      this.source = await signalTimeout(
        target
          ? capture(streamId!, signal, () => void this.ended(), !target.pair)
          : sample(lang ?? 'zh', signal, () => void this.ended()),
        10000,
        signal,
        '打开音频',
      )
      signal.throwIfAborted()
      if (!this.probe) this.monitor = setInterval(this.refresh, 200)
      let retry = 0
      while (!signal.aborted) {
        const epoch = ++this.epoch,
          cycle = this.cycle
        this.status.connectionId = epoch
        let origin = Date.now()
        const upload =
          target?.pair && plan.audio.sampleRate ? new UploadClock(plan.audio.sampleRate) : undefined
        this.timeline.resetConnection(epoch)
        this.refresh()
        let failed: (v: Problem) => void = () => {}
        const failure = new Promise<Problem>((r) => (failed = r))
        const gap = () => {
          this.status.gaps = (this.status.gaps ?? 0) + 1
        }
        const session = (this.session = new RealtimeSession(plan, prefs, epoch, {
          onEvent: (e) => {
            if (epoch !== this.epoch || cycle !== this.cycle || signal.aborted) return
            if (e.kind === 'end') {
              this.releaseWait()
              return
            }
            if (this.probe) {
              this.probe.observe(e, performance.now())
              this.update({ phase: '接收文字' })
            } else {
              if (e.text) this.firstTextMs ??= Math.round(performance.now() - this.started)
              if (target?.pair) {
                void rpc('caption', {
                  sid: this.job.sid,
                  cycle,
                  data: {
                    event: upload ? upload.map(e) : e,
                    received: Date.now(),
                    origin: upload?.origin ?? origin,
                  },
                }).catch(() => {})
                return
              }
              this.timeline.add(e, Date.now(), this.ttl)
              this.refresh()
            }
          },
          onFailure: failed,
          onGap: gap,
          onStage: (phase) => {
            if (cycle !== this.cycle || epoch !== this.epoch) return
            if (phase === '等待就绪') this.opened = Math.round(performance.now() - this.started)
            this.update({ phase, state: 'connecting' })
          },
        }))
        const attempt = async () => {
          await session.open(this.source!.stream, async (url, name, value) => {
            const rule = await rpc<number>('install', { url, name, value, sid: this.job.sid })
            return async () => {
              await rpc('unlock', { rule }).catch(() => {})
            }
          })
          this.status.elapsed = Math.round(performance.now() - this.started)
          session.signal.throwIfAborted()
          const pipe = (this.graph = audioPipe(this.source!.stream, plan, prefs, session.signal, {
            frame: (f, commit, lost, producedAt) => {
              if (!session.writeFrame(f, commit, lost)) return
              upload?.record(f, producedAt)
              this.frames++
              this.samples += f.sampleCount
              this.firstPacketMs ??= Math.round(performance.now() - this.started)
              this.probe?.sent(performance.now())
            },
            commit: () => session.commitTurn(),
            fail: failed,
            signal: (sound, metrics) => {
              if (this.probe) return
              this.level = metrics.level
              this.queueMs = metrics.queueMs
              this.queueBytes = metrics.queueBytes
              this.lastSample = performance.now()
              if (sound) this.lastSound = this.lastSample
              const phase = performance.now() - this.lastSound > 5000 ? '未检测到声音' : '字幕已开启'
              if (phase !== this.status.phase) this.update({ phase })
            },
          }))
          await signalTimeout(pipe.start(), 6000, session.signal, '启动音频处理')
          session.signal.throwIfAborted()
          if (this.probe) {
            this.probe.begin(performance.now(), this.source!.second, this.source!.first)
            if (plan.spec.transport === 'webrtc') this.probe.sent(performance.now())
            this.countdown = setTimeout(
              () => this.stop('测试超时', 'failed'),
              this.source!.duration * 1000 + prefs.endMs + 4000,
            )
          }
          if (plan.spec.transport === 'webrtc')
            this.firstPacketMs ??= Math.round(performance.now() - this.started)
          this.lastSample = this.lastSound = performance.now()
          origin = Date.now()
          session.startTrack()
          this.source!.start()
          this.update({ phase: this.probe ? '正在发送两句样本' : '字幕已开启', state: 'active' })
          return failure
        }
        let problem: Problem
        try {
          problem = await Promise.race([
            attempt(),
            failure,
            new Promise<Problem>((r) =>
              session.signal.addEventListener('abort', () => r(new Problem('已停止')), { once: true }),
            ),
          ])
        } catch (e) {
          problem =
            e instanceof Problem ? e : new Problem('连接初始化失败，请检查协议与目标地址', '连接')
        }
        if (signal.aborted) return
        if (this.closing) {
          if (!problem.retry) this.stop(explain(problem), 'failed')
          this.releaseWait()
          return
        }
        session.abort()
        this.graph?.release()
        if (cycle !== this.cycle) {
          retry = 0
          continue
        }
        if (this.probe || !problem.retry || retry >= prefs.retries) throw problem
        this.update({
          state: 'connecting',
          connectionId: epoch + 1,
          phase: '连接中断，正在重连 ' + (retry + 1),
        })
        this.reconnects++
        await sleep(
          Math.max(problem.retryAfterMs ?? 0, Math.min(10000, 500 * 2 ** retry++)) + Math.random() * 100,
          signal,
        )
      }
    } catch (e) {
      if (!signal.aborted) this.stop(explain(e), 'failed')
    }
  }
}
function dispatch(m: any) {
  if (m.action === 'snapshot') return [...runs.values()].map((r) => r.status)
  if (m.action === 'launch') {
    const job = m.job
    job.prefs = { ...job.prefs, ...job.plan.spec.timeouts }
    checkPlatform(job.plan)
    if ([...runs.values()].some((r) => !!r.job.target === !!job.target))
      throw new Problem(job.target ? '已有活动捕获' : '已有一项测试正在运行')
    const r = new Run(job)
    runs.set(job.sid, r)
    void r.start()
    return true
  }
  const r = runs.get(m.sid)
  if (m.action === 'diagnostics') return r?.diagnostics() ?? null
  if (m.action === 'stop') r?.stop()
  if (m.action === 'clear') r?.clear()
  if (m.action === 'reposition') r?.reposition(m.cycle)
  if (m.action === 'ttl') r?.setTTL(m.ttl)
  return true
}
chrome.runtime.onMessage.addListener((m, from, reply) => {
  if (m.version !== protocolVersion || m.to !== 'studio' || !trusted(from, 'background.js')) return
  try {
    reply({ ok: true, value: dispatch(m) })
  } catch (e) {
    reply({ ok: false, error: explain(e) })
  }
})
