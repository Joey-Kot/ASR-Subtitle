import type { CaptionView } from '../captions/timeline'
import type { Calibration } from '../captions/calibration'
import type { PlaybackPrefs, MediaPoint, TimedEvent } from '../captions/playback'
import type { SessionPlan, NetworkPrefs } from '../asr/types'
import { Problem } from '../infra/common'
export const protocolVersion = 1
export type Command =
  | 'diagnostics'
  | 'probe'
  | 'cancelProbe'
  | 'update'
  | 'previewStyle'
  | 'load'
  | 'snapshot'
  | 'launch'
  | 'stop'
  | 'clear'
  | 'ttl'
  | 'install'
  | 'unlock'
  | 'progress'
  | 'released'
  | 'leaving'
  | 'lost'
  | 'sourceChanged'
  | 'drive'
  | 'offset'
  | 'clock'
  | 'reposition'
  | 'caption'
  | 'pairFailed'
export type Destination = 'bg' | 'studio' | 'options'
export type Page = { tabId: number; documentId: string }
export interface InitialVideo {
  time: number
  duration: number
  paused: boolean
  rate: number
  volume: number
  muted: boolean
}
export type Drive = { cycle: number; play: boolean; rate: number; seek?: number }
export type PairUpdate =
  | { kind: 'clock'; cycle: number; point: MediaPoint }
  | { kind: 'caption'; cycle: number; data: TimedEvent }
  | { kind: 'ready'; cycle: number; connectionId: number; active: boolean }
export type PlaybackLabels = {
  buffer: string
  play: string
  waiting: string
  offset: string
  earlier: string
  later: string
  reset: string
  unsaved: string
}
export type Pair = {
  site: string
  initial: InitialVideo
  prefs: PlaybackPrefs
  viewer?: Page
  tuningKey: string
  defaultOffsetMs: number
  fallbackOffsetMs: number
}
export type Target = Page & { sid: string; pair?: Pair }
export interface Launch {
  owner?: string
  sid: string
  target?: Target
  streamId?: string
  lang?: 'zh' | 'en'
  plan: SessionPlan
  prefs: NetworkPrefs
}
export type Timing = {
  opened?: number
  firstPacket?: number
  firstText?: number
  firstFinal?: number
  second?: number
  finish?: number
  end?: number
}
export interface Diagnostics {
  phase: string
  state: string
  sourceRate?: number
  sourceChannels?: number
  level?: number
  frames: number
  samples: number
  firstPacketMs?: number
  firstTextMs?: number
  queueMs: number
  queueBytes: number
  wireBytes: number
  gaps: number
  reconnects: number
}
export interface Status {
  cycle?: number
  connectionId?: number
  owner?: string
  access?: string[]
  profileId?: string
  timing?: Timing
  calibration?: Calibration
  late?: boolean
  sid: string
  phase: string
  target?: Target
  state: 'connecting' | 'active' | 'stopped' | 'failed' | 'passed'
  elapsed?: number
  latency?: number
  transcript?: string
  cause?: string
  view?: CaptionView
  gaps?: number
}
export async function rpc<T = any>(
  action: Command,
  data: object = {},
  to: Destination = 'bg',
): Promise<T> {
  const msg = await chrome.runtime.sendMessage({ version: protocolVersion, to, action, ...data })
  if (!msg?.ok) throw new Problem(msg?.error || '后台没有响应，请重新加载扩展', '扩展')
  return msg.value
}
export function trusted(from: chrome.runtime.MessageSender, filename: string) {
  return from.id === chrome.runtime.id && from.url?.split(/[?#]/)[0] === chrome.runtime.getURL(filename)
}
