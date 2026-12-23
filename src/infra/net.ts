import { assert, Problem, read, signalTimeout } from './common'
import { request, bodyText, records } from './http'
import type { SessionPlan } from '../asr/types'
import { authHeader } from '../asr/spec'
export type Payload = string | Uint8Array<ArrayBuffer>
export type Wire = {
  send: (data: Payload) => void
  buffered: () => number
  close: () => void
  finish?: () => void
  startTrack?: () => void
}
export interface Hooks {
  input: (s: string) => void
  fail: (p: Problem) => void
  signal: AbortSignal
  stream: MediaStream
  init?: string
  lock?: (url: string, name: string, value: string) => Promise<() => Promise<void>>
}
export function credential(plan: SessionPlan) {
  const { name, prefix } = authHeader(plan.spec.auth)
  return { name, value: prefix + plan.token }
}
async function ephemeral(p: SessionPlan, signal: AbortSignal) {
  const url = new URL(p.endpoint)
  url.protocol = url.protocol === 'ws:' ? 'http:' : 'https:'
  url.search = ''
  url.pathname = url.pathname.replace(/\/+$/, '') + '/client_secrets'
  const session = {
    type: 'transcription',
    audio: { input: { transcription: { model: p.values.model } } },
  }
  const r = await request(
    url.href,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + p.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session }),
      signal,
    },
    '短期凭据',
  )
  const json = JSON.parse(await bodyText(r, 65536))
  const value = json.value ?? json.client_secret?.value
  const expires = json.expires_at ?? json.client_secret?.expires_at
  if (expires != null && (!Number.isFinite(expires) || expires * 1000 <= Date.now()))
    throw new Problem('短期凭据已过期，请检查系统时间', '鉴权', true, 'expired')
  if (json.session?.type) assert(json.session.type === 'transcription', '凭据类型不是转写会话', '鉴权')
  assert(typeof value === 'string' && value.length > 0, '服务没有返回短期凭据', '鉴权')
  return value
}
function transportError(message = '通道意外断开') {
  return new Problem(message, '连接', true, 'disconnected')
}
const handshakes = new Set<string>()
async function socket(p: SessionPlan, h: Hooks): Promise<Wire> {
  if (handshakes.has(p.endpoint)) throw new Problem('同一地址正在握手，请稍后重试', '鉴权', true)
  handshakes.add(p.endpoint)
  try {
    return await handshake(p, h)
  } finally {
    handshakes.delete(p.endpoint)
  }
}
async function handshake(p: SessionPlan, h: Hooks): Promise<Wire> {
  const { auth, protocols = [] } = p.spec
  const subs = [...protocols]
  let unlock: (() => Promise<void>) | undefined
  if (auth.kind === 'openai')
    subs.push('realtime', 'openai-insecure-api-key.' + (await ephemeral(p, h.signal)))
  if (auth.kind === 'subprotocol') subs.push(auth.prefix + p.token)
  if (auth.kind === 'header') {
    assert(h.lock, '缺少握手头适配器', '鉴权')
    const { name, value } = credential(p)
    unlock = await h.lock(p.endpoint, name, value)
  }
  try {
    h.signal.throwIfAborted()
    const ws = new WebSocket(p.endpoint, subs)
    ws.binaryType = 'arraybuffer'
    const close = () => {
      ws.onclose = ws.onerror = ws.onmessage = ws.onopen = null
      ws.close()
    }
    h.signal.addEventListener('abort', close, { once: true })
    await signalTimeout(
      new Promise<void>((ok, bad) => {
        ws.onopen = () => ok()
        ws.onmessage = (e) => {
          try {
            h.input(
              typeof e.data === 'string'
                ? e.data
                : new TextDecoder('utf-8', { fatal: true }).decode(e.data),
            )
          } catch {
            h.fail(new Problem('响应不是 UTF-8 消息', '协议'))
          }
        }
        ws.onerror = () =>
          bad(transportError('WebSocket 握手失败，浏览器未提供响应码。请核对地址、鉴权与网络'))
        ws.onclose = (e) => {
          const p = new Problem(
            'WebSocket 已断开（' + e.code + '）',
            '连接',
            ![1002, 1003, 1008, 4001, 4003, 4401, 4403].includes(e.code),
            String(e.code),
          )
          bad(p)
          h.fail(p)
        }
      }),
      60000,
      h.signal,
      '连接',
    )
    return {
      send: (d) => {
        if (ws.readyState !== 1) throw transportError()
        ws.send(d)
      },
      buffered: () => ws.bufferedAmount,
      close,
    }
  } finally {
    await unlock?.()
  }
}
function httpHeaders(p: SessionPlan, content?: string) {
  const headers = new Headers()
  if (content) headers.set('Content-Type', content)
  if (['header', 'bearer'].includes(p.spec.auth.kind)) {
    const { name, value } = credential(p)
    headers.set(name, value)
  }
  return headers
}
async function rtc(p: SessionPlan, h: Hooks): Promise<Wire> {
  assert(typeof RTCPeerConnection !== 'undefined', '浏览器缺少 WebRTC', '能力')
  const peer = new RTCPeerConnection()
  const audio = h.stream.getAudioTracks()[0].clone()
  audio.enabled = false
  peer.addTrack(audio)
  const channel = peer.createDataChannel(p.spec.channel || 'oai-events')
  function close() {
    channel.onclose = channel.onerror = channel.onmessage = peer.onconnectionstatechange = null
    channel.close()
    audio.stop()
    peer.close()
  }
  h.signal.addEventListener('abort', close, { once: true })
  channel.onmessage = (e) => h.input(e.data)
  channel.onclose = channel.onerror = () => h.fail(transportError('WebRTC 数据通道中断'))
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed') h.fail(transportError('WebRTC 协商失败'))
  }
  await peer.setLocalDescription(await peer.createOffer())
  if (peer.iceGatheringState !== 'complete') {
    await signalTimeout(
      new Promise<void>((ok) => {
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === 'complete') ok()
        }
      }),
      5000,
      h.signal,
      'ICE 候选收集',
    )
  }
  const res = await request(
    p.endpoint,
    {
      method: 'POST',
      body: peer.localDescription!.sdp,
      headers: httpHeaders(p, 'application/sdp'),
      signal: h.signal,
    },
    'SDP 协商',
  )
  await peer.setRemoteDescription({ type: 'answer', sdp: await bodyText(res) })
  if (channel.readyState !== 'open')
    await signalTimeout(
      new Promise<void>((ok) => {
        channel.onopen = () => ok()
      }),
      30000,
      h.signal,
      'WebRTC',
    )
  return {
    send: (d) => {
      if (typeof d === 'string') channel.send(d)
      else channel.send(d)
    },
    buffered: () => channel.bufferedAmount,
    startTrack: () => {
      audio.enabled = true
    },
    close,
  }
}
async function dual(p: SessionPlan, h: Hooks): Promise<Wire> {
  const { signal } = h,
    d = p.spec.dual!
  const start = await request(
    p.endpoint,
    { method: 'POST', signal, headers: httpHeaders(p, 'application/json'), body: h.init ?? '{}' },
    '双通道初始化',
  )
  const id = read(JSON.parse(await bodyText(start)), d.sessionPath)
  assert(
    (typeof id === 'string' || typeof id === 'number') && /^[\w-]{1,256}$/.test(String(id)),
    '未取得合法的双通道会话 ID',
    '初始化',
  )
  function address(path: string) {
    const url = new URL(
      path.replaceAll('{{capture:session}}', encodeURIComponent(String(id))),
      p.endpoint,
    )
    assert(url.origin === new URL(p.endpoint).origin, '双通道请求不能跨目标', '鉴权')
    return url.href
  }
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  let pending = 0,
    ended = false
  const fail = (e: unknown) => {
    if (!signal.aborted) h.fail(e instanceof Problem ? e : transportError('双通道连接断开'))
  }
  const events = request(address(d.events), { signal, headers: httpHeaders(p) }, '事件通道')
  const init: RequestInit & { duplex: string } = {
    method: 'POST',
    signal,
    body: stream.readable,
    duplex: 'half',
    headers: httpHeaders(p, 'application/octet-stream'),
  }
  void request(address(d.upload), init, '上传通道')
    .then((r) => {
      void r.body?.cancel()
      if (!ended) fail(null)
    })
    .catch(fail)
  const response = await events
  void (async () => {
    for await (const line of records(response, d.format === 'sse')) h.input(line)
    if (!ended) fail(null)
  })().catch(fail)
  signal.addEventListener(
    'abort',
    () => {
      void writer.abort().catch(() => {})
    },
    { once: true },
  )
  return {
    send: (data) => {
      assert(typeof data !== 'string', '双通道只发送二进制')
      pending += data.length
      void writer
        .write(data)
        .catch(fail)
        .finally(() => {
          pending -= data.length
        })
    },
    finish: () => {
      ended = true
      void writer.close().catch(fail)
    },
    buffered: () => pending,
    close: () => {
      void writer.abort().catch(() => {})
    },
  }
}
export function connect(plan: SessionPlan, h: Hooks) {
  return plan.spec.transport === 'dual'
    ? dual(plan, h)
    : plan.spec.transport === 'webrtc'
      ? rtc(plan, h)
      : socket(plan, h)
}
