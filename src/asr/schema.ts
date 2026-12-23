import { assert, plain } from '../infra/common'
import { syncModes, timeUnits } from './types'
// A restricted JSON Schema vocabulary: same data for validation and model instructions.
type S = {
  type?: string
  enum?: unknown[]
  items?: S
  properties?: Record<string, S>
  required?: string[]
  additionalProperties?: boolean | S
  maxLength?: number
}
const str: S = { type: 'string' },
  num: S = { type: 'number' },
  bool: S = { type: 'boolean' }
const list = (items: S): S => ({ type: 'array', items })
const choices = (...a: unknown[]): S => ({ enum: a })
const obj = (required: string, properties: Record<string, S>): S => ({
  type: 'object',
  properties,
  required: required.split(' ').filter(Boolean),
  additionalProperties: false,
})
const match = { path: str, equals: {} }
export const schema = obj('schemaVersion name mode transport endpoint auth params audio turn events', {
  schemaVersion: choices(1),
  timeouts: obj('', { connectMs: num, readyMs: num, endMs: num }),
  name: str,
  mode: choices('realtime_session'),
  transport: choices('websocket', 'webrtc', 'dual'),
  endpoint: str,
  auth: obj('kind', {
    kind: choices('none', 'openai', 'header', 'message', 'subprotocol', 'bearer'),
    name: str,
    prefix: str,
  }),
  protocols: list(str),
  params: list(
    obj('id label type', {
      id: str,
      label: str,
      type: choices(
        'text',
        'integer',
        'number',
        'boolean',
        'select',
        'multi_select',
        'json_object',
        'json_array',
      ),
      required: bool,
      default: {},
      min: num,
      max: num,
      choices: list(str),
      help: str,
      when: obj('id equals', { id: str, equals: {} }),
    }),
  ),
  audio: list(
    obj('codec', {
      codec: choices('pcm_s16le', 'g711_ulaw', 'g711_alaw', 'opus', 'track'),
      sampleRate: num,
      channels: num,
      packetMs: num,
      samplesPerPacket: num,
      bitrate: num,
      tailPolicy: choices('pad', 'short'),
      container: choices('raw'),
      models: list(str),
    }),
  ),
  init: {},
  ready: obj('path equals', match),
  captures: { type: 'object', additionalProperties: str },
  frame: {},
  turn: choices('client', 'server'),
  commit: {},
  finish: {},
  sync: choices(...syncModes),
  events: list(
    obj('path equals kind', {
      ...match,
      kind: choices(
        'delta',
        'replace',
        'final',
        'empty',
        'error',
        'start',
        'end',
        'ignore',
        'speech',
        'link',
      ),
      when: obj('path equals', match),
      text: str,
      id: str,
      previous: str,
      order: str,
      revision: str,
      eventId: str,
      startMs: str,
      endMs: str,
      durationMs: str,
      frameMs: str,
      unit: choices(...timeUnits),
      sourceId: str,
      code: str,
    }),
  ),
  heartbeat: obj('everyMs message', { everyMs: num, message: {} }),
  dual: obj('upload events sessionPath format', {
    upload: str,
    events: str,
    sessionPath: str,
    format: choices('sse', 'ndjson'),
  }),
  channel: str,
})
export function checkSchema(s: S, value: any, path = 'Provider') {
  if (s.enum) assert(s.enum.includes(value), path + ' 只支持 ' + s.enum.join(' / '))
  if (s.type === 'array') {
    assert(Array.isArray(value) && value.length <= 128, path + ' 应为数组，最多 128 项')
    value.forEach((v, i) => checkSchema(s.items!, v, path + '[' + i + ']'))
  } else if (s.type === 'object') {
    assert(plain(value), path + ' 应为对象')
    for (const k of s.required ?? []) assert(Object.hasOwn(value, k), path + '.' + k + ' 缺失')
    for (const [k, v] of Object.entries(value)) {
      const sub = s.properties?.[k] ?? s.additionalProperties
      assert(sub && typeof sub === 'object', path + '.' + k + ' 不是受支持的字段')
      checkSchema(sub, v, path + '.' + k)
    }
  } else if (s.type)
    assert(
      typeof value === s.type && (s.type !== 'number' || Number.isFinite(value)),
      path + ' 类型应为 ' + s.type,
    )
}
