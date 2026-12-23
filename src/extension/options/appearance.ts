import {
  state,
  area,
  node,
  section,
  btn,
  notice,
  field,
  makeInput,
  select,
  check,
  update,
  errorText,
  input,
} from './ui'
import type { Icon } from './icons'
import { onLanguage, setText, t, diagnostic, type Label } from './i18n'
import { defaultStyle, captionRenderer, type CaptionStyle, styleRanges } from '../../captions/style'
import { rpc, type Diagnostics } from '../messages'
import { netDefaults, netRanges, type NetworkPrefs } from '../../asr/types'
import { assert } from '../../infra/common'
import { playbackDefaults, playbackRanges } from '../../captions/playback'
import { calibratedOffset, offsetLabel } from '../../captions/calibration'
import { tuningKey } from '../../infra/storage'

let observer: ResizeObserver | undefined
let pending: CaptionStyle | undefined, saveClock: number, previewFrame: number
function storeStyle() {
  clearTimeout(saveClock)
  if (!pending) return
  const style = pending
  pending = undefined
  void update('style', { style }).catch((e) => notice(() => errorText(e), true))
}
let pollClock = 0
export function leaveStyle() {
  clearTimeout(pollClock)
  observer?.disconnect()
  cancelAnimationFrame(previewFrame)
  storeStyle()
}
window.addEventListener('pagehide', leaveStyle)
type K = keyof CaptionStyle
const samples = [
  '下一站，Lake Como。',
  'The last train leaves at 19:30.\n请站在黄线以外，注意脚下。',
  '山间的风穿过整片树林，带来远处湖水的气息。A very long supercalifragilisticexpialidocious word.',
]
export function renderStyle(start?: CaptionStyle) {
  const parent = area()
  parent.replaceChildren()
  const s = { ...(start ?? state.config.style) }
  const stage = node('div', 'preview')
  stage.innerHTML = `<svg viewBox="0 0 800 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
 <defs>
 <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#667da3"/><stop offset=".45" stop-color="#ffb483"/><stop offset=".6" stop-color="#ffe1ac"/><stop offset="1" stop-color="#88798b"/></linearGradient>
 <linearGradient id="water" x2="0" y2="1"><stop stop-color="#f9b495"/><stop offset="1" stop-color="#586789"/></linearGradient>
 </defs>
 <path fill="url(#sky)" d="M0 0h800v250H0z"/><circle fill="#ffefc1" cx="535" cy="87" r="33"/>
 <path fill="#917e92" d="M0 116L170 62 245 90 292 88 410 129 462 121 523 132 607 106 662 91 694 94 800 54V180H0Z"/>
 <path fill="#575975" d="M0 26L84 54 116 80 194 102 295 134 418 153 543 146 637 128 764 82 800 76V180H0Z"/>
 <path fill="url(#water)" d="M0 151H800V250H0z"/><path stroke="#ffdcad" opacity=".7" stroke-width="2" d="M490 155h80m-32 6h48m-95 7h61m-44 8h85m-76 11h25m-55 12h90m-45 14h27"/>
 <path fill="#25384d" d="M0 83L54 102 86 124 143 145 250 163 294 170 53 174 0 178ZM800 105L740 127 634 154 800 158Z"/>
 <path fill="#e8d3bd" d="M337 165l18-37v37Zm22-31v31h10Z"/><path fill="#27354a" d="M333 168h42l-8 5h-25Z"/>
 </svg>`
  const draw = captionRenderer(stage)
  let sample = 0
  function paint() {
    draw.draw(t(samples[sample]), s, {
      left: 0,
      top: 0,
      width: stage.clientWidth,
      height: stage.clientHeight,
    })
  }
  const tools = node('div', 'toolbar')
  tools.append(
    btn(
      '换一句',
      () => {
        sample = (sample + 1) % samples.length
        paint()
      },
      'soft subtle',
      '',
      'refresh',
    ),
    btn(
      '恢复默认',
      () => {
        Object.assign(s, defaultStyle)
        changed()
        leaveStyle()
        renderStyle(defaultStyle)
      },
      'subtle',
      '',
      'sliders',
    ),
  )
  const preview = section('即时预览 · 自动保存', '', 'captions')
  preview.classList.add('preview-wrap')
  preview.querySelector('.heading')!.append(tools)
  preview.append(stage)
  const settings = node('div', 'caption-controls')
  parent.append(preview, settings)
  observer = new ResizeObserver(paint)
  observer.observe(stage)
  onLanguage(stage, paint)
  function changed() {
    paint()
    pending = { ...s }
    state.config.style = pending
    cancelAnimationFrame(previewFrame)
    previewFrame = requestAnimationFrame(() => void rpc('previewStyle', { style: s }).catch(() => {}))
    clearTimeout(saveClock)
    saveClock = window.setTimeout(storeStyle, 260)
  }
  function group(name: string, glyph: Icon, note = '') {
    const card = section(name, note, glyph)
    const g = node('div', 'fields')
    card.append(g)
    settings.append(card)
    g.addEventListener('change', storeStyle)
    return g
  }
  function setting(k: K, label: string, options?: string[][]) {
    const id = 'style-' + k,
      v = s[k]
    if (typeof v === 'boolean') {
      const wrap = check(label, v, id)
      wrap.querySelector('input')!.oninput = (e) => {
        Object.assign(s, { [k]: (e.target as HTMLInputElement).checked })
        changed()
      }
      return wrap
    }
    if (typeof v === 'number') {
      const [min, max, step] = styleRanges[k]!
      const el = makeInput(String(v), id, 'range'),
        val = makeInput(String(v), id + '-value', 'number')
      for (const x of [el, val]) {
        x.min = String(min)
        x.max = String(max)
        x.step = String(step)
      }
      // A range input clamps the initial value to 0–100 before its bounds are set.
      el.value = String(v)
      const pair = node('div', 'pair')
      pair.append(el, val)
      function progress() {
        el.style.setProperty('--progress', ((el.valueAsNumber - min) / (max - min)) * 100 + '%')
      }
      progress()
      el.oninput = () => {
        val.value = el.value
        progress()
        Object.assign(s, { [k]: el.valueAsNumber })
        changed()
      }
      val.oninput = () => {
        if (val.value && val.validity.valid) {
          el.value = val.value
          progress()
          Object.assign(s, { [k]: el.valueAsNumber })
          changed()
        }
      }
      val.onblur = () => {
        val.value = String(s[k])
      }
      return field(label, pair)
    }
    const el = options
      ? select(options as [string, string][], v, id)
      : makeInput(v, id, v.startsWith('#') ? 'color' : 'text')
    el.oninput = () => {
      Object.assign(s, { [k]: el.value })
      changed()
    }
    return field(label, el)
  }
  const fonts = group('文字', 'font', '字体取自本机。若字符缺失，将依次使用后备字体和系统默认字体。')
  fonts.append(
    setting('family', '字体族', [
      ['system', '系统默认'],
      ['sans', '无衬线 · Arial'],
      ['serif', '衬线 · 宋体'],
      ['mono', '等宽'],
      ['kai', '楷体'],
      ['custom', '自定义'],
    ]),
    setting('custom', '自定义字体名称'),
    field('后备字体（按顺序，用逗号分隔）', makeInput(s.fallback, 'style-fallback'), '', true),
  )
  input('style-custom').addEventListener('input', () => {
    input('style-family').value = s.family = 'custom'
    changed()
  })
  input('style-fallback').oninput = () => {
    s.fallback = input('style-fallback').value
    changed()
  }
  const loadFonts = btn(
    '选择本机字体',
    async () => {
      let names: string[] = []
      try {
        const results: { family: string }[] = await (window as any).queryLocalFonts()
        names = [...new Set(results.map((t) => t.family))].sort((a, b) => a.localeCompare(b))
      } catch {}
      if (!names.length) {
        notice('无法读取本机字体，请手动填写字体名称。')
        return
      }
      const choice = select(
        [['', '请选择字体'], ...names.map((name): [string, () => string] => [name, () => name])],
        '',
      )
      choice.onchange = () => {
        if (choice.value) {
          input('style-custom').value = s.custom = choice.value
          input('style-family').value = s.family = 'custom'
          changed()
        }
      }
      loadFonts.replaceWith(choice)
    },
    'soft',
    'local-fonts',
    'font',
  )
  fonts.append(
    loadFonts,
    setting('italic', '斜体'),
    setting('size', '固定字号 · px'),
    setting('weight', '字重'),
    setting('scale', '按画面高度缩放字号'),
    setting('ratio', '相对字号 · %'),
    setting('color', '文字颜色'),
    setting('alpha', '文字不透明度 · %'),
    setting('spacing', '字间距 · px'),
    setting('leading', '行高 · 倍'),
  )
  group('阴影与描边', 'layers').append(
    setting('shadow', '启用阴影'),
    setting('shadowColor', '阴影颜色'),
    setting('shadowAlpha', '阴影不透明度 · %'),
    setting('blur', '模糊 · px'),
    setting('offsetX', '水平偏移 · px'),
    setting('offsetY', '垂直偏移 · px'),
    setting('outline', '启用描边'),
    setting('strokeColor', '描边颜色'),
    setting('stroke', '描边宽度 · px'),
  )
  group('背景', 'picture').append(
    setting('background', '背景形式', [
      ['none', '透明'],
      ['box', '整块底色'],
      ['lines', '逐行底色'],
    ]),
    setting('bgColor', '背景色'),
    setting('bgAlpha', '背景不透明度 · %'),
    setting('radius', '圆角 · px'),
    setting('padX', '水平内边距 · px'),
    setting('padY', '垂直内边距 · px'),
  )
  group('排版', 'layout', '自定义位置按锚定区域的百分比计算。浮窗需回到视频页面手动打开。').append(
    setting('anchor', '锚定区域', [
      ['auto', '自动跟随播放器'],
      ['viewport', '浏览器视口'],
    ]),
    setting('align', '文字对齐', [
      ['left', '左对齐'],
      ['center', '居中'],
      ['right', '右对齐'],
    ]),
    setting('position', '位置', [
      ['bottom', '底部'],
      ['center', '居中'],
      ['top', '顶部'],
      ['custom', '自定义坐标'],
    ]),
    setting('margin', '顶部 / 底部留白 · %'),
    setting('x', '自定义横坐标 · %'),
    setting('y', '自定义纵坐标 · %'),
    setting('width', '最大宽度 · %'),
    setting('lines', '最多显示行数'),
    setting('ttl', '文字保留时间 · ms'),
    setting('pip', '页面显示「字幕浮窗」入口'),
  )
}
export function renderNetwork() {
  const parent = area()
  parent.replaceChildren()
  const fields: Partial<Record<keyof NetworkPrefs, HTMLInputElement>> = {}
  const live = section('当前会话', '', 'wave')
  const reading = node('p', 'muted')
  live.append(reading)
  const sessionPanel = node('div', 'card')
  const networkPanel = node('div', 'card')
  sessionPanel.append(live)
  const playback = section(
    '双标签页提前识别',
    '使用当前实时引擎。原页提前播放并取音，新页正常观看。仅适用于允许同时播放的点播网站。',
    'captions',
  )
  const toggle = check('启用双标签页模式', state.config.playback.enabled, 'pair-enabled')
  const enabled = toggle.querySelector('input')!
  const timing = node('div', 'fields playback-fields')
  function numberField(key: keyof typeof playbackRanges, title: Label) {
    const [min, max] = playbackRanges[key]
    const el = makeInput(String(state.config.playback[key]), 'pair-' + key, 'number')
    el.min = String(min)
    el.max = String(max)
    el.required = true
    timing.append(field(title, el, min < 0 ? '±' + max : min + ' – ' + max))
    return el
  }
  const lead = numberField('leadSeconds', '提前播放 · 秒')
  const offset = numberField('offsetMs', () => t('字幕偏移') + ' · ms')
  const sample = () => state.config.tunings[tuningKey(state.config.selected)]?.calibration
  const baseline = () =>
    calibratedOffset(
      sample(),
      lead.validity.valid ? lead.valueAsNumber : state.config.playback.leadSeconds,
    )
  let automatic = offset.valueAsNumber === baseline()
  function resetOffset() {
    automatic = true
    offset.value = String(baseline())
  }
  const resetLabel = () => t('恢复默认偏移：{0}', offsetLabel(baseline()))
  const reset = btn(resetLabel, resetOffset, 'soft subtle', 'pair-reset', 'refresh')
  const hint = node(
    'p',
    'muted',
    '负值提前，正值延后。观看页的 − / + 会自动保存，点击数值恢复校准值，未校准时恢复为零。',
  )
  function refreshBaseline() {
    if (automatic) resetOffset()
    setText(reset.querySelector('span')!, resetLabel)
  }
  lead.oninput = refreshBaseline
  offset.oninput = () => {
    automatic = offset.valueAsNumber === baseline()
    refreshBaseline()
  }
  function toggleTiming() {
    timing.hidden = hint.hidden = reset.hidden = !enabled.checked
  }
  enabled.onchange = toggleTiming
  toggleTiming()
  playback.append(toggle, timing, reset, hint)
  sessionPanel.append(playback)
  parent.append(sessionPanel, networkPanel)
  async function readMetrics() {
    try {
      const d = await rpc<Diagnostics | null>('diagnostics')
      if (!d) setText(reading, '未开启实时字幕。此处仅显示播放中的音频和连接状态。')
      else
        setText(reading, () =>
          [
            diagnostic(d.phase),
            t(d.state === 'live' ? '音轨正常' : d.state),
            d.sourceRate && d.sourceRate + ' Hz',
            d.sourceChannels && t('{0} 声道', d.sourceChannels),
            d.level != null && d.level + ' dBFS',
            d.frames > 0 && t('{0} 包', d.frames),
            d.firstPacketMs != null && t('开始上行') + ' ' + d.firstPacketMs + ' ms',
            d.firstTextMs != null && t('首字') + ' ' + d.firstTextMs + ' ms',
            t('排队') + ' ' + d.queueMs + ' ms',
            t('待发') + ' ' + (d.queueBytes + d.wireBytes) + ' B',
            t('缺口') + ' ' + d.gaps,
            t('重连') + ' ' + d.reconnects,
          ]
            .filter(Boolean)
            .join(' · '),
        )
    } catch {
      setText(reading, '暂时无法获取会话状态')
    }
    if (live.isConnected) pollClock = window.setTimeout(readMetrics, 1200)
  }
  void readMetrics()
  const selected = state.config.selected
  const a = selected?.spec.audio[selected.format]
  const summary = () =>
    a
      ? a.codec === 'track'
        ? t('WebRTC 音轨')
        : [
            a.codec,
            a.sampleRate + ' Hz',
            t('{0} 声道', a.channels!),
            a.samplesPerPacket
              ? t('{0} 采样 / 包', a.samplesPerPacket)
              : t('{0} ms / 包', a.packetMs ?? 20),
          ].join(' · ')
      : t('尚未选用连接')
  function group(
    panel: HTMLElement,
    name: string,
    glyph: Icon,
    description: Label,
    keys: [keyof NetworkPrefs, string][],
  ) {
    const box = section(name, description, glyph),
      grid = node('div', 'fields')
    for (const [k, title] of keys) {
      const el = makeInput(String(state.config.net[k]), 'net-' + k, 'number')
      const [min, max] = netRanges[k]
      el.min = String(min)
      el.max = String(max)
      el.required = true
      fields[k] = el
      grid.append(field(title, el, min + ' – ' + max))
    }
    box.append(grid)
    panel.append(box)
  }
  group(
    sessionPanel,
    '音频与断句',
    'sliders',
    () => t('{0}。音频组合在 ASR 引擎中选择。下列三项仅用于客户端断句，不剪除静音。', summary()),
    [
      ['threshold', '起音阈值 · dBFS'],
      ['silenceMs', '句尾静音 · ms'],
      ['maxTurnMs', '单句最长 · ms'],
    ],
  )
  group(
    networkPanel,
    '缓冲与恢复',
    'wifi',
    '缓存只保存在内存中。积压超限会放弃旧音频，优先恢复到实时位置。',
    [
      ['bufferMs', '允许积压 · ms'],
      ['maxBytes', '队列上限 · 字节'],
      ['retries', '临时故障最多重连次数'],
    ],
  )
  group(
    networkPanel,
    '超时',
    'clock',
    '新参数将在下一次测试或开启字幕时使用。若协议明确指定单项超时，则优先使用协议中的值。',
    [
      ['connectMs', '建立连接 · ms'],
      ['readyMs', '等待就绪 · ms'],
      ['endMs', '等待结束结果 · ms'],
    ],
  )
  const actions = node('div', 'toolbar')
  actions.append(
    btn(
      '填入默认值',
      () => {
        enabled.checked = playbackDefaults.enabled
        lead.value = String(playbackDefaults.leadSeconds)
        automatic = true
        refreshBaseline()
        toggleTiming()
        for (const k of Object.keys(fields) as (keyof NetworkPrefs)[])
          fields[k]!.value = String(netDefaults[k])
      },
      'soft',
      '',
      'refresh',
    ),
    node('span', 'spacer'),
    btn(
      '保存设置',
      async () => {
        const net = { ...state.config.net }
        for (const k of Object.keys(fields) as (keyof NetworkPrefs)[]) {
          const el = fields[k]!
          if (!el.reportValidity()) return
          net[k] = el.valueAsNumber
        }
        assert(net.maxTurnMs > net.silenceMs, '最长句子需长于静音间隔')
        if (enabled.checked && (!lead.reportValidity() || !offset.reportValidity())) return
        const playback = {
          enabled: enabled.checked,
          leadSeconds: lead.validity.valid ? lead.valueAsNumber : state.config.playback.leadSeconds,
          offsetMs: offset.validity.valid ? offset.valueAsNumber : state.config.playback.offsetMs,
        }
        await update('net', { net, playback })
        notice('已保存音频与网络设置。')
      },
      'accent',
      'save-net',
      'check',
    ),
  )
  parent.append(actions)
}
