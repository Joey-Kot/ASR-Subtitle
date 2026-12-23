export type Values = Record<string, unknown>
export type Codec = 'pcm_s16le' | 'g711_ulaw' | 'g711_alaw' | 'opus' | 'track'
export interface AudioSpec {
  codec: Codec
  sampleRate?: number
  channels?: number
  packetMs?: number
  samplesPerPacket?: number
  bitrate?: number
  tailPolicy?: 'pad' | 'short'
  container?: 'raw'
  models?: string[]
}
export interface Param {
  id: string
  label: string
  type:
    'text' | 'integer' | 'number' | 'boolean' | 'select' | 'multi_select' | 'json_object' | 'json_array'
  required?: boolean
  default?: any
  min?: number
  max?: number
  choices?: string[]
  help?: string
  when?: { id: string; equals: any }
}
export interface Match {
  path: string
  equals: string | number | boolean
}
export const syncModes = [
  'direct_timestamp',
  'linked_item',
  'turn_based',
  'frame_timeline',
  'calibrated_offset',
] as const
export type SyncMode = (typeof syncModes)[number]
export const timeUnits = ['ms', 's', 'us', 'ticks', 'samples'] as const
export interface Rule extends Match {
  kind:
    'delta' | 'replace' | 'final' | 'empty' | 'error' | 'start' | 'end' | 'ignore' | 'speech' | 'link'
  when?: Match
  text?: string
  id?: string
  previous?: string
  order?: string
  revision?: string
  eventId?: string
  startMs?: string
  endMs?: string
  durationMs?: string
  frameMs?: string
  unit?: (typeof timeUnits)[number]
  sourceId?: string
  code?: string
}
export interface ProviderSpec {
  schemaVersion: 1
  timeouts?: Partial<Pick<NetworkPrefs, 'connectMs' | 'readyMs' | 'endMs'>>
  name: string
  mode: 'realtime_session'
  transport: 'websocket' | 'webrtc' | 'dual'
  endpoint: string
  auth: {
    kind: 'none' | 'openai' | 'header' | 'message' | 'subprotocol' | 'bearer'
    name?: string
    prefix?: string
  }
  protocols?: string[]
  params: Param[]
  audio: AudioSpec[]
  init?: unknown
  ready?: Match
  captures?: Record<string, string>
  frame?: unknown
  turn: 'client' | 'server'
  commit?: unknown
  finish?: unknown
  sync?: SyncMode
  events: Rule[]
  heartbeat?: { everyMs: number; message: unknown }
  dual?: { upload: string; events: string; sessionPath: string; format: 'sse' | 'ndjson' }
  channel?: string
}
export interface Profile {
  source?: 'generated' | 'import' | 'manual'
  id: string
  revision: number
  label: string
  spec: ProviderSpec
  values: Values
  format: number
  remember: boolean
}
export interface Frame {
  startSample: number
  sampleCount: number
  bytes: Uint8Array<ArrayBuffer>
}
export interface SessionPlan {
  readonly profileId: string
  readonly spec: ProviderSpec
  readonly values: Values
  readonly endpoint: string
  readonly audio: AudioSpec
  readonly token: string
}
export interface TranscriptEvent {
  kind: Exclude<Rule['kind'], 'speech' | 'link'>
  id: string
  previous?: string
  text: string
  order?: number
  revision?: number
  eventId?: string
  startMs?: number
  endMs?: number
  frameMs?: number
  // Internal timing-only update if a provider retracts a unique association.
  clearTiming?: boolean
  connectionId: number
}
export interface NetworkPrefs {
  connectMs: number
  readyMs: number
  endMs: number
  bufferMs: number
  maxBytes: number
  retries: number
  silenceMs: number
  threshold: number
  maxTurnMs: number
}
export const netDefaults: NetworkPrefs = {
  connectMs: 10000,
  readyMs: 10000,
  endMs: 3000,
  bufferMs: 500,
  maxBytes: 524288,
  retries: 3,
  silenceMs: 580,
  threshold: -43,
  maxTurnMs: 24000,
}
export const netRanges: Record<keyof NetworkPrefs, [number, number]> = {
  connectMs: [500, 60000],
  readyMs: [500, 60000],
  endMs: [100, 30000],
  bufferMs: [100, 3000],
  maxBytes: [16384, 4194304],
  retries: [0, 10],
  silenceMs: [150, 3000],
  threshold: [-80, -10],
  maxTurnMs: [1000, 60000],
}
