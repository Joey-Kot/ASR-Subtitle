import {
  state,
  area,
  node,
  section,
  btn,
  setButton,
  notice,
  perform,
  field,
  makeInput,
  select,
  check,
  textarea,
  keyField,
  grant,
  update,
  download,
  $,
  input,
} from './ui'
import { setText, onLanguage, t, diagnostic } from './i18n'
import {
  activeValues,
  authHeader,
  checkPlatform,
  compile,
  validate,
  builtins,
  fresh,
  resolveEndpoint,
} from '../../asr/spec'
import type { AudioSpec, Profile, ProviderSpec } from '../../asr/types'
import { parseWorkflow } from '../../asr/workflow'
import { syncMode } from '../../asr/sync'
import { workflowEditor } from './workflow'
import { icon } from './icons'
import { binding, keyFor, tuningKey, type Report } from '../../infra/storage'
import { calibratedOffset, fallbackOffset, offsetLabel } from '../../captions/calibration'
import { assert, uuid } from '../../infra/common'
import { rpc, trusted, type Status } from '../messages'
import { setTooltip } from '../tooltip'

let row = fresh(),
  token = '',
  keyTarget = '',
  revision = 0,
  dirty = false,
  probe = '',
  probeRev = 0
let report: Report | undefined
let lang: 'zh' | 'en' = 'zh'
let loadSeq = 0
let editorJSON: string | undefined
let status: Status | undefined
export async function openRow(p: Profile) {
  const seq = ++loadSeq
  const secret = p.revision ? await keyFor(p) : ''
  if (seq !== loadSeq) return
  row = structuredClone(p)
  token = secret
  keyTarget = secret ? binding(row) : ''
  dirty = false
  revision++
  status = undefined
  report = state.config.tests[tuningKey(row)]
  if (report?.lang === 'en' || report?.lang === 'zh') lang = report.lang
  editorJSON = undefined
  state.go('providers')
}
export async function openCurrent() {
  const c = state.config
  await openRow(c.providers.find((x) => x.id === c.selected?.id) || c.providers[0] || fresh())
}
function invalidate() {
  dirty = true
  revision++
  if (report || status) {
    report = undefined
    status = undefined
    drawTest(true)
  }
}
function targetChanged() {
  if (!token) return
  let valid = false
  try {
    valid = keyTarget === binding(row)
  } catch {}
  if (!valid) {
    token = ''
    keyTarget = ''
    if (document.getElementById('key')) input('key').value = ''
    notice('目标或鉴权方式变化，已清空旧密钥。')
  }
}
function fmt(a: AudioSpec) {
  return a.codec === 'track'
    ? t('WebRTC · 自动协商')
    : [
        a.codec.replace('pcm_s16le', 'PCM16'),
        a.sampleRate! / 1000 + ' kHz',
        t(a.channels === 1 ? '单声道' : '双声道'),
        a.samplesPerPacket ? t('{0} 点', a.samplesPerPacket) : (a.packetMs ?? 20) + ' ms',
      ].join(' · ')
}
const authNames: Record<string, string> = {
  none: '无需密钥',
  openai: 'OpenAI 短期凭据',
  header: '认证请求头',
  message: '初始化消息',
  subprotocol: 'WS 子协议',
  bearer: 'HTTP Bearer',
}
function formatChoices(control: HTMLSelectElement, allowSwitch: boolean) {
  const model = String(activeValues(row.spec.params, row.values).model ?? '')
  row.spec.audio.forEach((audio, i) => {
    const option = control.options[i]
    let unavailable = ''
    try {
      checkPlatform({ spec: row.spec, audio })
    } catch (e) {
      unavailable = e instanceof Error ? e.message : '浏览器不支持'
    }
    if (audio.models && !audio.models.includes(model)) unavailable = '此模型不支持'
    option.disabled = !!unavailable
    setText(option, () => fmt(audio) + (unavailable ? ' · ' + diagnostic(unavailable) : ''))
  })
  if (allowSwitch && control.selectedOptions[0]?.disabled) {
    const alternative = Array.from(control.options).find((o) => !o.disabled)
    if (alternative) {
      control.value = alternative.value
      row.format = Number(alternative.value)
    }
  }
}
function params(parent: HTMLElement) {
  const controls = new Map<string, HTMLElement>()
  function visibility() {
    const values = activeValues(row.spec.params, row.values)
    for (const [id, el] of controls) el.hidden = !Object.hasOwn(values, id)
  }
  for (const p of row.spec.params) {
    const start = row.values[p.id] ?? p.default
    const preset =
      row.source !== 'import' &&
      row.source !== 'generated' &&
      builtins.some(
        (b) =>
          b.name === row.spec.name &&
          b.params.some((x) => x.id === p.id && x.label === p.label && x.help === p.help),
      )
    const targetLanguage =
      preset &&
      (p.id === 'target_language' || p.id === 'targetLanguage') &&
      p.type === 'select' &&
      p.required &&
      p.choices!.every((code) => /^[a-z]{2,3}$/.test(code))
    // Keep the two wire values in the exported workflow, even though the UI is a switch.
    const vadSwitch =
      preset &&
      p.type === 'select' &&
      p.choices?.length === 2 &&
      p.choices[0] === 'server_vad' &&
      p.choices[1] === 'speaker_detection'
    let el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    const id = 'param-' + p.id
    if (vadSwitch || p.type === 'boolean') {
      el = makeInput('', id, 'checkbox')
      el.checked = vadSwitch ? start === 'server_vad' : !!start
    } else if (p.type === 'select' || p.type === 'multi_select') {
      const choices = p.choices!.map((x): [string, () => string] => [x, () => x])
      if (targetLanguage && !p.default) choices.unshift(['', () => t('请选择目标语言')])
      else if (p.type === 'select' && !p.required) choices.unshift(['', () => t('未指定')])
      const list = select(choices, String(start ?? ''), id)
      if (targetLanguage) {
        if (!p.default) list.options[0].disabled = true
        onLanguage(list, () => {
          const names = new Intl.DisplayNames(document.documentElement.lang, { type: 'language' })
          for (const option of list.options) {
            const code = option.value
            if (code) option.textContent = names.of(code) + ' (' + code + ')'
          }
        })
      }
      if (p.type === 'multi_select') {
        list.multiple = true
        for (const op of list.options) op.selected = Array.isArray(start) && start.includes(op.value)
      }
      el = list
    } else if (p.type === 'json_array' || p.type === 'json_object') {
      el = textarea(start == null ? '' : JSON.stringify(start, null, 2), id, 4)
    } else {
      el = makeInput(String(start ?? ''), id, p.type === 'text' ? 'text' : 'number')
      if (p.min != null) el.min = String(p.min)
      if (p.max != null) el.max = String(p.max)
      if (p.type === 'integer') el.step = '1'
      if (p.type === 'number') el.step = 'any'
    }
    const label = targetLanguage ? '目标语言' : p.label
    const help =
      targetLanguage && p.id === 'target_language' ? '选择字幕译文的语言，不影响原声语种。' : p.help
    const group = field(
      () => (preset ? t(label) : label) + (p.required && !vadSwitch ? ' *' : ''),
      el,
      help && !preset ? () => help : help,
      p.type.startsWith('json_'),
    )
    controls.set(p.id, group)
    parent.append(group)
    el.oninput = () => {
      let v: any = el.value
      if (el instanceof HTMLInputElement && el.type === 'checkbox')
        v = vadSwitch ? (el.checked ? 'server_vad' : 'speaker_detection') : el.checked
      if (el instanceof HTMLInputElement && el.type === 'number' && v !== '') v = el.valueAsNumber
      if (el instanceof HTMLSelectElement && el.multiple)
        v = Array.from(el.selectedOptions, (o) => o.value)
      if (p.type.startsWith('json_') && v) {
        try {
          v = JSON.parse(v)
        } catch {}
      }
      row.values[p.id] = v
      if (p.id === 'model' || row.spec.params.some((v) => v.id === 'model' && v.when))
        formatChoices($<HTMLSelectElement>('#format'), true)
      targetChanged()
      visibility()
      invalidate()
      targetInfo()
    }
  }
  visibility()
}
function targetInfo() {
  const el = document.getElementById('destination')
  if (!el) return
  try {
    const url = resolveEndpoint(row.spec, activeValues(row.spec.params, row.values))
    const secure = ['https:', 'wss:'].includes(url.protocol)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    el.classList.toggle('danger', !secure && !local)
    setText(
      el,
      () =>
        t('音频目标：{0}', url.origin + url.pathname) +
        (url.search ? t('（含查询参数）') : '') +
        (!secure && !local ? ' · ' + t('此连接不加密音频') : ''),
    )
  } catch {
    setText(el, '请先补全服务地址及相关参数')
  }
}
// Copying or exporting the editor must not apply it to the active form.
function editedRow(): Profile {
  if (editorJSON === undefined) return row
  const spec = parseWorkflow(editorJSON)
  const values = fresh(spec).values
  for (const p of spec.params) {
    const old = row.spec.params.find((k) => k.id === p.id)
    if (
      old &&
      old.type === p.type &&
      Object.hasOwn(row.values, p.id) &&
      JSON.stringify(old.default) !== JSON.stringify(row.values[p.id])
    )
      values[p.id] = row.values[p.id]
  }
  return { ...row, spec, values, format: Math.min(row.format, spec.audio.length - 1) }
}
function checked() {
  const p = structuredClone(row)
  assert(p.label.trim(), '请填写连接名称')
  const plan = compile(p, token)
  checkPlatform(plan)
  return { p, endpoint: plan.endpoint, secret: p.spec.auth.kind === 'none' ? '' : token }
}
async function save(selectNow: boolean) {
  const { p, endpoint, secret } = checked()
  const stamp = revision
  if (selectNow)
    assert(!report?.late, '上次测试仅在结束输入后返回文字，不能选用。请核对实时协议或重新测试。')
  await grant(endpoint, p.spec.auth.kind === 'openai')
  if (stamp !== revision) return
  if (selectNow && p.revision && !dirty) {
    await update('select', { id: p.id, revision: p.revision })
    await openRow(p)
    notice('已选用，下次开启字幕时生效。')
    return
  }
  const cfg = await update('save', {
    row: p,
    token: secret,
    select: selectNow,
    report,
    reuseTuning: !dirty,
  })
  if (stamp === revision) await openRow(cfg.providers.find((x) => x.id === p.id)!)
  notice(selectNow ? '已选用，下次开启字幕时生效。' : '已保存，当前使用的版本不变。')
}
function drawCalibration() {
  const box = document.getElementById('calibration')
  if (!box) return
  box.replaceChildren()
  const config = state.config
  const key = tuningKey(row)
  const measured = report?.calibration ?? (!dirty ? config.tunings[key]?.calibration : undefined)
  const lead = config.playback.leadSeconds
  const heading = node('div', 'calibration-heading')
  heading.append(icon('clock'), node('strong', '', '延迟自动校准'))
  box.append(heading)
  const mode = syncMode(row.spec)
  const method = node(
    'p',
    'metric',
    {
      direct_timestamp: '字幕同步：原声时间戳',
      linked_item: '字幕同步：消息 ID 关联',
      turn_based: '字幕同步：按对话轮次匹配',
      frame_timeline: '字幕同步：按帧时间估算',
      calibrated_offset: '字幕同步：按出字延迟校准',
    }[mode],
  )
  method.dataset.sync = mode
  box.append(method)
  if (measured) {
    heading.append(node('strong', 'calibration-value', offsetLabel(calibratedOffset(measured, lead))))
    box.append(
      node('p', 'metric', () => t('两句出字延迟：{0} / {1} ms', measured.firstMs, measured.secondMs)),
    )
    box.append(node('p', 'metric', () => t('整句就绪（较慢一句）') + ' · ' + measured.readyMs + ' ms'))
    if (measured.timed)
      box.append(
        node('p', 'hint', () =>
          t('已匹配时间信息。仅在缺少时间信息时补偿 {0}。', offsetLabel(fallbackOffset(measured, lead))),
        ),
      )
    else if (mode !== 'calibrated_offset')
      box.append(node('p', 'hint', '测试中未匹配到时间信息，将使用校准值。'))
    else
      box.append(
        node(
          'p',
          'hint',
          !dirty && tuningKey(config.selected) === key
            ? '已设为双标签页的默认偏移。'
            : '选用此连接后，将自动应用到双标签页。',
        ),
      )
    if (measured.readyMs > lead * 1000)
      box.append(
        node('p', 'hint', () =>
          t(
            '提前 {0} 秒可能来不及显示整句，建议至少 {1} 秒。',
            lead,
            Math.ceil(measured.readyMs / 1000),
          ),
        ),
      )
  } else {
    box.append(node('p', 'hint', '测试会测量两句语音到出字的延迟，自动设置双标签页的默认偏移。'))
  }
  if (status?.state === 'passed' && !status.calibration)
    box.append(node('p', 'hint', '本次测试没有足够的对时数据，偏移未变。'))
}
function drawTest(stale = false) {
  const b = document.querySelector<HTMLButtonElement>('#probe'),
    out = document.querySelector<HTMLElement>('#result')
  if (!b || !out) return
  drawCalibration()
  setButton(b, probe ? '取消测试' : '测试', probe ? 'close' : 'wave')
  b.disabled = editorJSON !== undefined && !probe
  const sample = document.querySelector<HTMLSelectElement>('#sample')
  if (sample) sample.disabled = !!probe
  out.replaceChildren()
  const s = status
  out.className = 'test-out'
  if (s) {
    out.classList.toggle('error', s.state === 'failed')
    out.classList.toggle('good', s.state === 'passed')
    out.append(node('strong', '', () => diagnostic(s.phase)))
    if (s.elapsed != null)
      out.append(
        node(
          'span',
          'metric',
          () =>
            t('就绪') +
            ' ' +
            s.elapsed +
            ' ms' +
            (s.latency != null ? ' · ' + t('首字') + ' ' + s.latency + ' ms' : ''),
        ),
      )
    if (s.timing?.end !== undefined) {
      const info = node('details', 'timing')
      info.append(node('summary', '', '查看测试时序（从开始计时，单位 ms）'))
      const times = s.timing
      info.append(
        node('div', 'metric', () =>
          [
            ['通道打开', times.opened],
            ['就绪', s.elapsed],
            ['首包', times.firstPacket],
            ['首字', times.firstText],
            ['首句定稿', times.firstFinal],
            ['第二句', times.second],
            ['结束输入', times.finish],
            ['测试结束', times.end],
          ]
            .filter(([, v]) => v != null)
            .map(([k, v]) => t(String(k)) + ' ' + v)
            .join(' · '),
        ),
      )
      out.append(info)
    }
    if (s.transcript) out.append(node('div', 'quote', () => s.transcript!))
  } else if (!probe && report && report.revision === row.revision && report.lang === lang) {
    const last = report
    setText(
      out,
      () =>
        t(last.passed ? '上次测试通过' : '上次未通过') +
        ' · ' +
        new Date(last.at).toLocaleString(document.documentElement.lang),
    )
  } else if (stale) setText(out, '配置已变化，待重新测试')
}
function reportLabel(version: number, last?: Report) {
  return last?.revision === version ? (last.passed ? '测试通过' : '未通过') : '未测试'
}
function progress(s: Status) {
  if (!probe || s.sid !== probe) return
  const complete = ['stopped', 'failed', 'passed'].includes(s.state)
  if (complete) probe = ''
  if (probeRev !== revision) {
    drawTest(true)
    return
  }
  status = s
  if (complete && s.state !== 'stopped') {
    report = {
      late: s.late,
      passed: s.state === 'passed',
      revision: row.revision,
      lang,
      latency: s.latency,
      calibration: s.calibration,
      at: Date.now(),
    }
    if (row.revision && !dirty) {
      const { id, revision } = row
      const result = report
      void perform(async () => {
        const config = await update('report', { id, revision, report: result })
        const badge = document.getElementById('report-' + id + '-' + revision)
        if (badge) setText(badge, reportLabel(revision, config.tests[tuningKey({ id, revision })]))
      })
    }
  }
  drawTest()
}
chrome.runtime.onMessage.addListener((m, from) => {
  if (
    m.to === 'options' &&
    m.action === 'progress' &&
    (trusted(from, 'offscreen.html') || trusted(from, 'background.js'))
  )
    progress(m.status)
})
async function test() {
  if (probe) {
    const sid = probe
    probe = ''
    status = undefined
    drawTest()
    await rpc('cancelProbe', { sid })
    return
  }
  const { p, endpoint, secret } = checked()
  const stamp = revision
  const sid = uuid()
  probe = sid
  probeRev = revision
  status = undefined
  drawTest()
  try {
    await grant(endpoint, p.spec.auth.kind === 'openai')
    if (probe !== sid) return
    if (stamp !== revision) {
      probe = ''
      drawTest(true)
      return
    }
    await rpc('probe', { sid, row: p, token: secret, lang })
  } catch (e) {
    if (probe !== sid) return
    probe = ''
    drawTest()
    throw e
  }
}
function jsonEditor(parent: HTMLElement, content: string) {
  const raw = textarea(content, 'definition', 18)
  raw.className = 'code'
  raw.oninput = () => {
    editorJSON = raw.value
    setText($('#destination'), '定义已更改，应用后核对目标')
  }
  const apply = btn(
    '校验并应用到表单',
    () => {
      row = editedRow()
      editorJSON = undefined
      targetChanged()
      invalidate()
      renderProvider()
      notice('定义校验通过')
    },
    'accent',
    '',
    'check',
  )
  parent.append(
    field('Provider JSON', raw, '只接受声明式 JSON。测试、保存或切回表单前先应用更改。', true),
    apply,
    btn('放弃 JSON 修改', () => {
      editorJSON = undefined
      renderProvider()
    }),
  )
}
function list(parent: HTMLElement) {
  const c = state.config
  const band = node('div', 'provider-list')
  for (const p of c.providers) {
    const selected = c.selected?.id === p.id
    const card = btn('', () => openRow(p), p.id === row.id ? 'provider-item picked' : 'provider-item')
    const detail = node('div', 'provider-label')
    const title = node('strong', 'truncate', () => p.label)
    const host = resolveEndpoint(p.spec, p.values).host
    detail.append(
      title,
      node('small', 'truncate', () => host),
    )
    card.append(icon('wave'), detail)
    card.setAttribute('aria-pressed', String(p.id === row.id))
    onLanguage(card, () => {
      const source = p.source === 'generated' ? 'AI' : t(p.source === 'import' ? '导入' : '手动')
      card.setAttribute('aria-description', [source, p.values.model].filter(Boolean).join(' · '))
    })
    const badge = node('small', '', reportLabel(p.revision, c.tests[tuningKey(p)]))
    badge.id = 'report-' + p.id + '-' + p.revision
    const meta = node('div', 'provider-meta')
    meta.append(
      node(
        'span',
        'tag',
        selected ? (c.selected?.revision === p.revision ? '已选用' : '旧版使用中') : 'v' + p.revision,
      ),
      badge,
    )
    const tile = node('div', 'provider-tile')
    const probeSaved = btn(
      '测试',
      async () => {
        assert(!probe, '已有一项测试正在运行，请先取消或等待结果。')
        await openRow(p)
        await test()
      },
      'subtle',
    )
    onLanguage(probeSaved, () => {
      setTooltip(probeSaved, t('向 {0} 发送两句内置样本，可能计费', p.label))
    })
    probeSaved.classList.add('probe-saved')
    meta.append(probeSaved)
    tile.append(card, meta)
    band.append(tile)
  }
  if (c.draft)
    band.append(
      btn(
        () => t('打开草稿') + ' · ' + c.draft!.label,
        () => openRow(c.draft!),
        'soft',
        '',
        'open',
      ),
    )
  if (band.children.length) parent.append(band)
}
export async function openWorkflow(spec: ProviderSpec) {
  await openRow({ ...fresh(spec), source: 'import' })
  notice('已导入为新草稿，请核对地址后再使用。')
}
function definitionText() {
  const { spec } = editedRow()
  validate(spec)
  return JSON.stringify(spec, null, 2)
}
export function renderProvider() {
  const parent = area()
  parent.replaceChildren()
  const layout = node('div', 'engine-layout')
  const library = section('ASR 连接', '', 'wave')
  library.classList.add('connections')
  const tools = node('div', 'engine-tools')
  const paste = btn('粘贴 Workflow', togglePaste, 'soft', 'paste-workflow', 'paste')
  paste.setAttribute('aria-expanded', 'false')
  let panel: HTMLElement | undefined
  function togglePaste() {
    if (panel) {
      panel.remove()
      panel = undefined
      paste.setAttribute('aria-expanded', 'false')
      paste.focus()
      return
    }
    const form = workflowEditor(openWorkflow, togglePaste)
    panel = form.panel
    library.after(panel)
    paste.setAttribute('aria-expanded', 'true')
    form.editor.focus()
  }
  function presetButton(label: string, spec: ProviderSpec) {
    const button = btn(label, () => openRow(fresh(spec)), 'soft', '', 'plus')
    button.querySelector('span')!.classList.add('truncate')
    return button
  }
  tools.append(
    presetButton('OpenAI 实时', builtins[0]),
    presetButton('OpenAI 实时翻译', builtins[2]),
    presetButton(builtins[3].name, builtins[3]),
    presetButton('二进制模板', builtins[1]),
    paste,
    btn('AI 生成', () => state.go('generate'), 'soft', '', 'sparkle'),
  )
  list(library)
  const guide = node('div', 'how')
  guide.append(
    node('strong', '', '在视频页开启字幕'),
    node('p', 'muted', '固定扩展图标，点击一次开启，再次点击关闭。右键可返回选项。'),
  )
  library.append(tools, guide)
  layout.append(library)
  parent.append(layout)
  const card = section(
    row.revision
      ? '编辑连接'
      : row.source === 'generated'
        ? 'AI 生成的草稿'
        : row.source === 'import'
          ? '导入的草稿'
          : '配置新连接',
    '开启字幕后，当前标签页的混合音频会发送到下方实时端点。',
  )
  card.classList.add('engine-form')
  const grid = node('div', 'fields')
  const label = makeInput(row.label, 'label')
  label.oninput = () => {
    row.label = label.value
    invalidate()
  }
  const endpoint = makeInput(row.spec.endpoint, 'endpoint')
  endpoint.oninput = () => {
    row.spec.endpoint = endpoint.value.trim()
    targetChanged()
    targetInfo()
    invalidate()
  }
  const kind = row.spec.auth.kind
  grid.append(field('连接名称', label))
  if (editorJSON === undefined) {
    const method = select(
      (row.spec.transport === 'websocket'
        ? ['openai', 'header', 'none', 'message', 'subprotocol']
        : ['bearer', 'header', 'none', 'message']
      ).map((v) => [v, authNames[v]]),
      kind,
      'auth',
    )
    method.onchange = () => {
      row.spec.auth = {
        kind: method.value as any,
        ...(method.value === 'subprotocol' ? { prefix: 'token.' } : {}),
      }
      targetChanged()
      invalidate()
      renderProvider()
    }
    const transport =
      row.spec.transport === 'websocket'
        ? 'WebSocket'
        : row.spec.transport === 'dual'
          ? '双通道'
          : 'WebRTC'
    grid.append(
      field('鉴权方式', method),
      field(
        () => t('实时端点') + ' · ' + t(transport),
        endpoint,
        kind === 'openai'
          ? '填写 WebSocket 地址或 HTTP 前缀。通过同一服务的 /client_secrets 获取短期凭据。'
          : '填写完整地址，不要将密钥写入网址。',
        true,
      ),
    )
    params(grid)
    const format = select(
      row.spec.audio.map((a, i) => [String(i), fmt(a)]),
      String(row.format),
      'format',
    )
    formatChoices(format, !row.revision)
    format.onchange = () => {
      row.format = Number(format.value)
      invalidate()
    }
    grid.append(field('音频规格', format))
    if (kind === 'header' || kind === 'subprotocol') {
      for (const k of (kind === 'header' ? ['name', 'prefix'] : ['prefix']) as ('name' | 'prefix')[]) {
        const box = makeInput(
          kind === 'header' ? authHeader(row.spec.auth)[k] : (row.spec.auth[k] ?? ''),
          'auth-' + k,
        )
        box.oninput = () => {
          row.spec.auth[k] = box.value
          if (k === 'name' && row.spec.auth.prefix === undefined)
            input('auth-prefix').value = authHeader(row.spec.auth).prefix
          targetChanged()
          invalidate()
        }
        grid.append(field(k === 'name' ? '鉴权头名称' : '凭据前缀（保留空格）', box))
      }
    }
    if (kind !== 'none') {
      grid.append(keyField(token), check('在本机记住密钥（非加密存储）', row.remember, 'remember'))
      const k = grid.querySelector<HTMLInputElement>('#key')!
      k.oninput = () => {
        token = k.value.trim()
        try {
          keyTarget = binding(row)
        } catch {
          keyTarget = ''
        }
        invalidate()
      }
      grid.querySelector<HTMLInputElement>('#remember')!.onchange = () => {
        row.remember = input('remember').checked
        invalidate()
      }
    }
  } else {
    grid.append(field('传输方式', node('div', 'readout', row.spec.transport)))
    jsonEditor(grid, editorJSON)
  }
  const foot = node('div', 'toolbar workflow-actions')
  if (editorJSON === undefined)
    foot.append(
      btn(
        '编辑协议 JSON',
        () => {
          editorJSON = JSON.stringify(row.spec, null, 2)
          renderProvider()
        },
        'subtle',
        'edit-json',
        'code',
      ),
    )
  foot.append(
    btn(
      '复制为新连接',
      () => {
        const current = editedRow()
        const p = fresh(current.spec)
        p.values = structuredClone(current.values)
        p.source = 'manual'
        p.label = t('{0} 副本', row.label)
        p.format = current.format
        return openRow(p)
      },
      'subtle',
      '',
      'duplicate',
    ),
    btn(
      '复制 Workflow',
      async () => {
        await navigator.clipboard.writeText(definitionText())
        notice('已复制 Workflow，不含连接密钥。')
      },
      'subtle',
      'copy-workflow',
      'copy',
    ),
    btn('导出定义', () => download('provider.json', definitionText()), 'subtle', '', 'download'),
  )
  if (row.revision)
    card.querySelector('.heading')!.append(
      btn(
        '删除',
        async () => {
          if (!confirm(t('删除此连接和密钥？'))) return
          await update('delete', { id: row.id, revision: row.revision })
          await openCurrent()
        },
        'danger',
        '',
        'trash',
      ),
    )
  else if (state.config.draft?.id === row.id)
    card.querySelector('.heading')!.append(
      btn(
        '删除草稿',
        async () => {
          await update('draft', { row: null })
          await openCurrent()
        },
        'danger',
        '',
        'trash',
      ),
    )
  if (editorJSON === undefined) {
    const details = node('details', 'protocol')
    details.append(
      node('summary', '', () =>
        t(
          '协议 v{0} · {1} · 查看事件映射',
          row.spec.schemaVersion,
          t(row.spec.turn === 'server' ? '服务端断句' : '客户端断句'),
        ),
      ),
    )
    details.append(
      node(
        'pre',
        '',
        row.spec.events
          .map(
            ({ path, equals, kind, when, ...fields }) =>
              path +
              ' = ' +
              equals +
              (when ? ' & ' + when.path + ' = ' + when.equals : '') +
              ' → ' +
              kind +
              (Object.keys(fields).length ? ' ' + JSON.stringify(fields) : ''),
          )
          .join('\n'),
      ),
    )
    if (row.spec.dual)
      details.append(
        node('p', 'muted', () =>
          t('同源上行：{0} · 事件：{1}', row.spec.dual!.upload, row.spec.dual!.events),
        ),
      )
    if (row.spec.timeouts)
      details.append(
        node('p', 'muted', () => t('固定超时（ms）：{0}', JSON.stringify(row.spec.timeouts))),
      )
    grid.append(details)
  }
  foot.append(
    btn(
      '另存草稿',
      async () => {
        const current = editedRow()
        validate(current.spec)
        const draft = { ...structuredClone(current), id: uuid(), revision: 0, remember: false }
        await update('draft', { row: draft })
        await openRow(draft)
        notice('草稿已保存，不含密钥。')
      },
      'subtle',
      '',
      'save',
    ),
  )
  if (row.revision)
    foot.append(
      btn(
        '恢复已保存版本',
        () => openRow(state.config.providers.find((x) => x.id === row.id)!),
        'subtle',
        '',
        'refresh',
      ),
    )
  const bottom = section('验证与使用', '', 'headphones')
  bottom.classList.add('test-bar')
  const dest = node('p', 'destination')
  dest.id = 'destination'
  const controls = node('div', 'toolbar form-actions')
  const sample = select(
    [
      ['zh', '中文样本 · 8 秒'],
      ['en', '英文样本 · 6 秒'],
    ],
    lang,
    'sample',
  )
  sample.onchange = () => {
    lang = sample.value as 'zh' | 'en'
    if (!probe) {
      status = undefined
      drawTest()
    }
  }
  const result = node('div', 'test-out')
  result.id = 'result'
  result.setAttribute('aria-live', 'polite')
  const calibration = node('div', 'calibration')
  calibration.id = 'calibration'
  controls.append(
    btn('保存', () => save(false), '', 'save', 'save'),
    btn('保存并选用', () => save(true), 'accent', 'activate', 'check'),
  )
  const probeButton = btn('测试', test, 'soft', 'probe', 'wave')
  controls.hidden = editorJSON !== undefined
  card.append(grid, controls)
  bottom.append(
    field('测试样本', sample),
    dest,
    node('p', 'hint', '测试会发送两句内置语音，可能产生费用，不采集网页。保存不会直接开启字幕。'),
    probeButton,
    result,
    calibration,
    foot,
  )
  layout.append(card, bottom)
  if (editorJSON !== undefined && editorJSON !== JSON.stringify(row.spec, null, 2))
    setText(dest, '定义已更改，应用后核对目标')
  else targetInfo()
  drawTest()
}
