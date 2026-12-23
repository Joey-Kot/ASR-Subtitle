import { assert, read } from '../infra/common'
import type { ProviderSpec, Rule, SyncMode } from './types'

const textRule = (r: Rule) => ['delta', 'replace', 'final'].includes(r.kind)

// Only declared field semantics are evidence. Never infer a relationship from
// field names, an endpoint, or "previous" (which orders transcript items).
export function syncMode({ events }: Pick<ProviderSpec, 'events'>): SyncMode {
  if (events.some((r) => r.kind !== 'speech' && r.startMs)) return 'direct_timestamp'
  if (events.some((r) => r.sourceId)) return 'linked_item'
  if (events.some((r) => r.kind === 'speech')) return 'turn_based'
  if (events.some((r) => r.frameMs)) return 'frame_timeline'
  return 'calibrated_offset'
}

export function checkSync(spec: ProviderSpec) {
  const rules = spec.events
  const mode = syncMode(spec)
  assert(!spec.sync || spec.sync === mode, 'sync 与事件映射不一致，应为：' + mode)
  const speech = rules.filter((r) => r.kind === 'speech')
  const linked = rules.some((r) => r.sourceId)
  if (linked || speech.length) {
    assert(
      speech.some((r) => r.startMs),
      'speech 需要输入语音起点 startMs',
    )
    if (linked) {
      assert(
        speech.every((r) => r.id),
        'linked_item 的 speech 必须有输入 id',
      )
      assert(
        rules.filter(textRule).every((r) => r.id),
        'linked_item 的字幕必须有输出 id',
      )
    } else {
      assert(mode === 'turn_based', '同一 ID 的时间戳请使用 start，而非 speech')
      assert(
        rules.filter(textRule).every((r) => r.id) || rules.some((r) => r.kind === 'final'),
        'turn_based 需要稳定的响应 ID 或逐轮 final',
      )
    }
  }
  for (const r of rules) {
    const meta = r.kind === 'speech'
    const timing = r.startMs || r.endMs || r.frameMs || r.durationMs
    const output = textRule(r) || r.kind === 'start'
    assert(!meta || (timing && !r.text), 'speech 只能映射语音时间')
    assert(r.kind !== 'link' || (r.id && r.sourceId && !r.text), 'link 需要输出 id 和输入 sourceId')
    assert(
      !r.sourceId || ((output || r.kind === 'link') && r.id && r.sourceId !== r.id),
      'sourceId 需与输出 id 分别映射',
    )
    assert(!timing || output || meta, '该事件不支持时间戳')
    assert(!r.frameMs || textRule(r), 'frameMs 只用于字幕帧')
    assert(!r.durationMs || (r.startMs && !r.endMs), 'durationMs 需搭配 startMs，不能同时指定 endMs')
    assert(!r.unit || timing, 'unit 需要时间字段')
    assert(r.unit !== 'samples' || spec.transport !== 'webrtc', 'track 不支持按采样数对时')
    if (r.when) assert(r.when.path !== r.path, 'when 需要独立的条件字段')
  }
}

// The renderer and probe always consume milliseconds on the input audio
// clock. Bad optional timing data never invalidates otherwise usable text.
export function timingFields(rule: Rule, data: unknown, sampleRate?: number) {
  const ms = (path?: string) => {
    if (!path) return
    let value = read(data, path)
    if (rule.unit === 's' && typeof value === 'string' && /^\d+(?:\.\d+)?s$/.test(value))
      value = Number(value.slice(0, -1))
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return
    const scale = { ms: 1, s: 1000, us: 0.001, ticks: 0.0001, samples: 1000 / (sampleRate ?? 0) }
    const result = value * scale[rule.unit ?? 'ms']
    return Number.isFinite(result) ? result : undefined
  }
  const startMs = ms(rule.startMs)
  const duration = ms(rule.durationMs)
  const end = startMs !== undefined && duration !== undefined ? startMs + duration : ms(rule.endMs)
  const endMs = end !== undefined && (startMs === undefined || end > startMs) ? end : undefined
  return { startMs, endMs, frameMs: ms(rule.frameMs) }
}
