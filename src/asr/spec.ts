import { assert, limitTree, pathOK, plain, Problem, safeName, urlOf, uuid } from '../infra/common'
import { netRanges, syncModes } from './types'
import { checkSync } from './sync'
import { schema, checkSchema } from './schema'
import type { AudioSpec, Match, Param, Profile, ProviderSpec, SessionPlan, Values } from './types'
import oai from './presets/openai-realtime.json'
import binary from './presets/binary.json'
import translate from './presets/openai-realtime-translate.json'
import qwen from './presets/qwen-livetranslate.json'
export const builtins = [oai, binary, translate, qwen] as ProviderSpec[]
export const capabilities = {
  sync: syncModes,
  transport: ['websocket', 'webrtc', 'dual'],
  codec: ['pcm_s16le', 'g711_ulaw', 'g711_alaw', 'opus', 'track'],
  auth: ['none', 'openai', 'header', 'message', 'subprotocol', 'bearer'],
  mode: 'realtime_session',
}
export function authHeader(auth: ProviderSpec['auth']) {
  const name = auth.name ?? 'Authorization'
  return { name, prefix: auth.prefix ?? (name.toLowerCase() === 'authorization' ? 'Bearer ' : '') }
}
export function fresh(spec: ProviderSpec = builtins[0]): Profile {
  return {
    id: uuid(),
    revision: 0,
    label: spec.name,
    spec: structuredClone(spec),
    format: 0,
    remember: false,
    values: Object.fromEntries(
      spec.params.filter((p) => p.default !== undefined).map((p) => [p.id, p.default]),
    ),
  }
}
export const variable = /\{\{(param|secret|capture|audio|runtime):([\w-]+)\}\}/g
export function render(template: any, vars: Record<string, any>): any {
  if (Array.isArray(template))
    return template.filter((v) => !vars.omit?.has(v)).map((v) => render(v, vars))
  if (plain(template))
    return Object.fromEntries(
      Object.entries(template)
        .filter(([, v]) => !(typeof v === 'string' && vars.omit?.has(v)))
        .map(([k, v]) => [k, render(v, vars)]),
    )
  if (typeof template !== 'string') return template
  function value(k: string, id: string) {
    const v = vars[k]?.[id]
    assert(v !== undefined, '无法解析 ' + k + ':' + id, '消息模板')
    return v
  }
  const match = /^\{\{(\w+):([\w-]+)\}\}$/.exec(template)
  if (match) return value(match[1], match[2])
  return template.replace(variable, (_, k, id) => {
    const v = value(k, id)
    assert(!plain(v) && !Array.isArray(v), '数组或对象只能作为完整 JSON 值')
    return String(v)
  })
}
function unsupported(message: string, why = 'missing_capability'): never {
  throw new Problem(message, '协议', false, why)
}
function validateParam(p: Param, v: any) {
  const tag = p.label + ' (' + p.id + ')'
  if (v == null || v === '') {
    assert(!p.required, tag + ' 为必填项')
    return
  }
  switch (p.type) {
    case 'boolean':
      assert(typeof v === 'boolean', tag + ' 需要布尔值')
      break
    case 'integer':
    case 'number':
      assert(
        Number.isFinite(v) &&
          (p.type !== 'integer' || Number.isInteger(v)) &&
          v >= (p.min ?? -Infinity) &&
          v <= (p.max ?? Infinity),
        tag + ' 数值或范围无效',
      )
      break
    case 'select':
      assert(p.choices!.includes(v), tag + ' 不在候选值内')
      break
    case 'multi_select':
      assert(
        Array.isArray(v) &&
          (!p.required || v.length) &&
          new Set(v).size === v.length &&
          v.every((x) => p.choices!.includes(x)),
        tag + ' 多选无效',
      )
      break
    case 'json_object':
      assert(plain(v), tag + ' 应为 JSON 对象')
      break
    case 'json_array':
      assert(Array.isArray(v), tag + ' 应为 JSON 数组')
      break
    default:
      assert(typeof v === 'string' && (!p.required || v.trim()), tag + ' 应为有效文本')
  }
}
export function formatOK(a: AudioSpec, rtc: boolean) {
  if (a.codec === 'track') {
    assert(
      rtc && Object.keys(a).every((k) => ['codec', 'models'].includes(k)),
      'track 仅供 WebRTC 原生协商',
    )
    return
  }
  assert(!rtc, 'WebRTC 需要 track')
  if (!capabilities.codec.includes(a.codec) || (a.container && a.container !== 'raw'))
    unsupported('缺少编码器或容器适配器')
  const { sampleRate: r = 0, channels: c = 0, packetMs: ms, samplesPerPacket: n } = a
  assert(
    Number.isInteger(r) && r >= 8000 && r <= 96000 && [1, 2].includes(c),
    '采样率需为 8000–96000 Hz，声道数为 1 或 2',
  )
  assert(ms === undefined || n === undefined, '每包时长与采样数只能指定一种')
  if (n !== undefined) assert(Number.isInteger(n) && n >= 1 && n <= r, '固定包长不合法')
  if (ms !== undefined)
    assert(Number.isInteger(ms) && ms > 0 && ms <= 1000, '包时长需为 1–1000 ms 的整数')
  if (a.codec.startsWith('g711')) assert(r === 8000 && c === 1, 'G.711 仅支持 8 kHz 单声道')
  if (a.codec !== 'opus') assert(a.bitrate === undefined, '只有裸 Opus 支持指定码率')
  if (a.codec === 'opus') {
    assert(a.tailPolicy !== 'short', '裸 Opus 尾包必须补零')
    assert(
      [8000, 12000, 16000, 24000, 48000].includes(r) && [5, 10, 20, 40, 60].includes(ms ?? 20) && !n,
      '不支持此 Opus 配置',
    )
    assert(
      a.bitrate === undefined ||
        (Number.isInteger(a.bitrate) && a.bitrate >= 6000 && a.bitrate <= 510000),
      'Opus 码率无效',
    )
  }
}
function walk(x: unknown, visit: (s: string, key: string) => void, key = '') {
  if (typeof x === 'string') visit(x, key)
  else if (x && typeof x === 'object')
    for (const [k, v] of Object.entries(x)) {
      assert(!k.includes('{{'), '模板字段名不可动态生成')
      walk(v, visit, k)
    }
}
export function validate(spec: any): asserts spec is ProviderSpec {
  assert(plain(spec), '需要 JSON 对象')
  limitTree(spec)
  // Dictate workflows put the mode under recognition. Explain file-only workflows
  // before reporting any differences in the rest of the schema.
  const mode = spec.mode ?? spec.recognition?.mode
  if (
    (mode && mode !== 'realtime_session') ||
    (spec.stream === true && !spec.mode) ||
    /\/audio\/transcriptions(?:[/?]|$)/i.test(String(spec.endpoint))
  )
    unsupported('仅支持同一会话持续输入音频并在结束前返回文字的接口', 'non_realtime')
  if (spec.transport && !capabilities.transport.includes(spec.transport)) unsupported('未支持的传输方式')
  if (spec.auth?.kind && !capabilities.auth.includes(spec.auth.kind)) unsupported('缺少所需的鉴权方式')
  if (
    Array.isArray(spec.audio) &&
    spec.audio.some(
      (a: any) =>
        a &&
        a.codec &&
        (!capabilities.codec.includes(a.codec) || (a.container && a.container !== 'raw')),
    )
  )
    unsupported('缺少编码或封装适配器')
  checkSchema(schema, spec)
  const s = spec as ProviderSpec
  if (s.timeouts)
    for (const k of ['connectMs', 'readyMs', 'endMs'] as const) {
      const v = s.timeouts[k]
      if (v != null)
        assert(
          Number.isInteger(v) && v >= netRanges[k][0] && v <= netRanges[k][1],
          'timeouts.' + k + ' 超出允许范围',
        )
    }
  assert(s.name.trim() && s.name.length <= 90 && s.endpoint.length <= 2048, '请检查名称或地址')
  const ids = new Map<string, Param>()
  for (const p of s.params) {
    assert(safeName(p.id) && !ids.has(p.id) && p.label.trim(), '参数名无效或重复：' + p.id)
    if (p.type.includes('select'))
      assert(
        p.choices?.length && new Set(p.choices).size === p.choices.length,
        p.id + ' 需要不重复的候选值',
      )
    if (p.min != null && p.max != null) assert(p.min <= p.max, p.id + ' 最小值不得大于最大值')
    if (p.when) assert(ids.has(p.when.id), '显隐条件只能引用之前的参数')
    if (p.default !== undefined) validateParam(p, p.default)
    assert(
      !/^(?:key|api[_-]?key|authorization|password|secret|token|access[_-]?token|cookie)$/i.test(p.id),
      '凭据必须由独立密钥输入框提供',
    )
    ids.set(p.id, p)
  }
  if (s.protocols)
    assert(
      s.transport === 'websocket' &&
        s.protocols.every((v) => /^[!#$%&'*+.^_|~a-z0-9-]+$/i.test(v)) &&
        new Set(s.protocols).size === s.protocols.length,
      'WebSocket 子协议不合法或重复',
    )
  const rtc = s.transport === 'webrtc',
    dual = s.transport === 'dual',
    auth = s.auth
  assert(s.audio.length > 0, '缺少音频规格')
  for (const a of s.audio) {
    formatOK(a, rtc)
    if (a.models) assert(a.models.length && ids.has('model'), '音频组合指定了模型，需要声明 model 参数')
  }
  if (dual !== !!s.dual) unsupported('双通道需要提供会话 ID、上传与事件地址')
  if (s.dual) {
    for (const route of [s.dual.events, s.dual.upload])
      assert(
        /^\/(?!\/)/.test(route) && !route.includes('\\') && route.includes('{{capture:session}}'),
        '双通道路径须在同一源，且包含 {{capture:session}}',
      )
    assert(
      pathOK(s.dual.sessionPath) &&
        s.turn === 'server' &&
        !s.ready &&
        !s.frame &&
        !s.finish &&
        !s.heartbeat,
      '双通道仅支持原始字节上行和服务端断句',
    )
  }
  if (rtc) assert(s.frame === undefined, 'WebRTC 直接使用音轨')
  if (s.channel) assert(rtc, '数据通道仅用于 WebRTC')
  if (dual) assert(auth.kind !== 'message', '双通道鉴权需要请求头')
  if (auth.kind === 'openai')
    assert(!s.protocols?.includes('realtime'), '短期凭据模式会自动添加 realtime 子协议')
  if (auth.kind === 'openai')
    assert(s.transport === 'websocket' && ids.has('model'), '短期凭据模式需要 WebSocket 和 model 参数')
  if (auth.kind === 'subprotocol') assert(s.transport === 'websocket' && auth.prefix, '请声明子协议前缀')
  if (auth.kind === 'bearer') assert(s.transport !== 'websocket', 'WebSocket 握手头请选 header')
  if (auth.kind === 'header')
    assert(
      /^(?:authorization|(?:x-)?[a-z0-9-]*(?:key|token|auth)[a-z0-9-]*)$/i.test(authHeader(auth).name),
      '请填写合法的认证头名称',
    )
  assert(!/[\r\n]/.test(auth.prefix ?? ''), '认证前缀无效')
  if (
    s.commit !== undefined &&
    s.finish !== undefined &&
    JSON.stringify(s.commit) === JSON.stringify(s.finish)
  )
    unsupported('结束音频与提交本句必须区分', 'non_realtime')
  assert(
    (s.turn === 'client') === (s.commit !== undefined),
    '客户端断句需声明 commit，服务端断句不得再提交',
  )
  if (s.captures) assert(!dual, '双通道使用 sessionPath 获取会话 ID')
  if (s.heartbeat) assert(s.heartbeat.everyMs >= 2000 && s.heartbeat.everyMs <= 600000, '心跳间隔无效')
  assert(
    s.events.some((e) => ['delta', 'replace', 'final'].includes(e.kind)),
    '缺少实时文字事件',
  )
  const patterns = new Set<string>()
  const checkMatch = (r: Match) =>
    assert(
      pathOK(r.path) && ['string', 'number', 'boolean'].includes(typeof r.equals),
      '事件匹配必须为单值路径',
    )
  if (s.ready) checkMatch(s.ready)
  for (const r of s.events) {
    checkMatch(r)
    if (r.when) checkMatch(r.when)
    const ident = JSON.stringify([r.path, r.equals, r.when?.path, r.when?.equals])
    assert(
      !patterns.has(ident) && !(s.ready?.path === r.path && s.ready.equals === r.equals),
      '相同事件规则冲突',
    )
    patterns.add(ident)
  }
  checkSync(s)
  for (const e of s.events) {
    const text = ['delta', 'replace', 'final'].includes(e.kind)
    for (const [key, v] of Object.entries(e))
      if (!['kind', 'equals', 'when', 'unit'].includes(key)) assert(pathOK(v), '无效事件字段：' + key)
    if (text) {
      assert(e.text && e.text !== e.path, '文字事件需有独立的文本路径')
      if (
        /^(?:ack|progress|started|ready|ping|pong|heartbeat|usage|session\.updated|session\.closed|session\.ended|file\.completed|task\.finished|stream\.closed|stream\.ended|upload\.completed)$/i.test(
          String(e.equals),
        )
      )
        unsupported('确认和进度不是转写文本', 'non_realtime')
    }
  }
  for (const [k, p] of Object.entries(s.captures ?? {}))
    assert(s.ready && safeName(k) && pathOK(p), '捕获变量需要就绪事件和合法路径')
  let hasKey = false,
    hasAudio = false
  for (const [stage, data] of Object.entries({
    init: s.init,
    frame: s.frame,
    finish: s.finish,
    commit: s.commit,
    heartbeat: s.heartbeat,
  })) {
    assert(
      data === undefined || typeof data === 'string' || plain(data) || Array.isArray(data),
      stage + ' 消息模板无效',
    )
    walk(data, (str, k) => {
      assert(
        !/^(?:api[_-]?key|x-api-key|password|authorization|(?:access[_-]?)?token|secret|cookie)$/i.test(
          k,
        ) || str.includes('{{secret:key}}'),
        '请移除硬编码凭据',
      )
      for (const [token, kind, id] of str.matchAll(variable)) {
        if (kind === 'audio') {
          if (rtc) assert(id === 'codec', 'WebRTC 通过原生音轨协商采样率与声道')
          assert(['base64', 'rate', 'channels', 'codec'].includes(id), '未知音频变量')
          if (id === 'base64') {
            assert(stage === 'frame', '音频内容只能在送帧时使用')
            hasAudio = true
          }
        } else if (kind === 'secret') {
          assert(id === 'key' && stage === 'init' && auth.kind === 'message', '凭据位置无效')
          hasKey = true
        } else if (kind === 'param') {
          const p = ids.get(id)
          assert(p, '未声明参数 ' + id)
          assert(
            token === str || !['json_array', 'json_object', 'multi_select'].includes(p.type),
            '复合值不能拼入文本',
          )
        } else if (kind === 'runtime') assert(['uuid', 'unix_ms'].includes(id), '不支持的运行时变量')
        else assert(stage !== 'init' && Object.hasOwn(s.captures ?? {}, id), '变量在取值前被引用')
      }
      assert(!str.replace(variable, '').includes('{{'), '未知模板语法')
    })
  }
  assert(auth.kind !== 'message' || hasKey, 'message 鉴权必须在 init 引用 {{secret:key}}')
  assert(s.frame === undefined || hasAudio, '帧模板缺少 {{audio:base64}}；二进制请省略 frame')
  walk(s, (value, key) => {
    if (
      /^(?:api[_-]?key|x-api-key|password|authorization|access[_-]?token|secret|cookie|signature)$/i.test(
        key,
      )
    )
      assert(value.includes('{{secret:key}}'), '定义中包含静态凭据字段，请移除')
  })
  walk(s, (str) =>
    assert(
      !/(?:\b(?:sk-|ek_)[A-Za-z0-9_-]{8,}|Bearer\s+(?!\{\{)[\w.-]{8,})/i.test(str),
      '定义中可能存在密钥，请移除',
    ),
  )
  if (s.dual)
    for (const route of [s.dual.upload, s.dual.events]) {
      assert(!route.replaceAll('{{capture:session}}', '').includes('{{'), '未知双通道路径变量')
      urlOf(new URL(route, 'https://target.invalid').href)
    }
  const example = resolveEndpoint(s, {}, true)
  assert(!example.href.includes('%7B%7B'), '地址模板不合法')
}
export function resolveEndpoint(s: ProviderSpec, values: Values, preview = false) {
  const target = s.endpoint.replace(variable, (token, kind, id, index) => {
    assert(
      kind === 'param' &&
        s.params.some((p) => p.id === id && ['text', 'select', 'integer', 'number'].includes(p.type)),
      '地址只能使用已声明的标量参数',
    )
    const v = String(values[id] ?? (preview ? 'sample' : ''))
    const prefix = s.endpoint.slice(0, index)
    assert(v && v !== '.' && v !== '..', '地址参数缺失或无效：' + id)
    if (/^[\w]+:\/\/$/.test(prefix))
      assert(
        s.endpoint.slice(index + token.length).startsWith('.') &&
          /^[\da-z](?:[\da-z-]{0,61}[\da-z])?$/i.test(v),
        '工作空间只允许单个域名标签',
      )
    else assert(/^[a-z]+:\/\/[^/]+\//i.test(prefix), '地址参数不能更改目标主机')
    return encodeURIComponent(v)
  })
  assert(!target.includes('{{'), '未知地址变量')
  // Explicit WS URLs are used verbatim. In OpenAI exchange mode an HTTP
  // base URL is also accepted as shorthand for its transcription WS path.
  if (s.transport === 'websocket' && s.auth.kind === 'openai' && /^https?:\/\//i.test(target)) {
    const url = urlOf(target)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    let path = url.pathname.replace(/\/+$/, '')
    if (!path) path = '/v1'
    if (!path.endsWith('/realtime')) path += '/realtime'
    url.pathname = path
    if (!url.searchParams.has('intent')) url.searchParams.set('intent', 'transcription')
    return url
  }
  return urlOf(target, s.transport === 'websocket')
}
export function checkPlatform(plan: Pick<SessionPlan, 'spec' | 'audio'>) {
  const { spec, audio } = plan
  if (spec.transport === 'webrtc' && typeof RTCPeerConnection === 'undefined')
    unsupported('此浏览器不支持 WebRTC')
  if (spec.transport === 'dual') {
    let duplex = false
    try {
      const init = {
        method: 'POST',
        body: new ReadableStream(),
        get duplex() {
          duplex = true
          return 'half'
        },
      }
      const req = new Request('https://example.invalid/', init)
      if (!duplex || req.headers.has('Content-Type')) unsupported('此浏览器不支持持续上传的请求流')
    } catch {
      unsupported('此浏览器不支持双通道所需的请求流')
    }
  }
  if (audio.codec === 'opus' && typeof AudioEncoder === 'undefined')
    unsupported('当前浏览器缺少 WebCodecs 音频编码器')
}
// Resolve conditions in declaration order. A hidden parent cannot enable a
// grandchild through a stale input; retain that input only in the editor.
export function activeValues(params: Param[], inputs: Values): Values {
  const values: Values = {}
  for (const p of params) {
    if (p.when && (!Object.hasOwn(values, p.when.id) || values[p.when.id] !== p.when.equals)) continue
    const fallback = p.default ?? (p.type === 'boolean' ? false : '')
    values[p.id] = Object.hasOwn(inputs, p.id) ? inputs[p.id] : fallback
  }
  return values
}
export function compile(profile: Profile, token = ''): SessionPlan {
  const { spec, values: inputs, format } = structuredClone(profile)
  validate(spec)
  assert(plain(inputs), '参数不合法')
  limitTree(inputs)
  const values = activeValues(spec.params, inputs)
  for (const p of spec.params) {
    if (Object.hasOwn(values, p.id)) validateParam(p, values[p.id])
  }
  const audio = spec.audio[format]
  assert(audio && (!audio.models || audio.models.includes(String(values.model))), '模型与音频组合不兼容')
  const url = resolveEndpoint(spec, values)
  assert(spec.auth.kind === 'none' || token.trim(), '请填写 ASR 凭据')
  assert(!/[\r\n]/.test(token), '凭据格式不正确')
  assert(
    !token ||
      ['https:', 'wss:'].includes(url.protocol) ||
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname),
    '远程凭据需通过 HTTPS 或 WSS 发送',
  )
  return Object.freeze({
    profileId: profile.id,
    spec,
    values,
    audio,
    endpoint: url.href,
    token: spec.auth.kind === 'none' ? '' : token,
  })
}
