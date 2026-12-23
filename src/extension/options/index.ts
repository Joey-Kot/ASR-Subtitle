import { protocolVersion, rpc, trusted } from '../messages'
import { themes, tuningKey, type Settings } from '../../infra/storage'
import { icon, type Icon } from './icons'
import { languages, isLanguage } from '../../infra/language'
import { onLanguage, setLanguage, setText, t } from './i18n'
import { app, area, btn, node, state, perform, $, select, update } from './ui'
import { openCurrent, renderProvider } from './provider'
import { bindTooltips, setTooltip } from '../tooltip'
import { renderStyle, renderNetwork, leaveStyle } from './appearance'
import { leaveText, renderGenerate, renderText } from './text'

const menu: [string, string, Icon, () => unknown][] = [
  ['providers', 'ASR 引擎', 'wave', renderProvider],
  ['generate', '生成 Provider', 'sliders', renderGenerate],
  ['text', '文本 API', 'code', renderText],
  ['style', '字幕样式', 'captions', renderStyle],
  ['network', '音频与网络', 'wifi', renderNetwork],
]

function themeControl() {
  const prefersDark = matchMedia('(prefers-color-scheme: dark)')
  const names = { system: '跟随系统', light: '浅色', dark: '深色' }
  let theme = state.config.theme
  const control = btn(
    '',
    async () => {
      theme = themes[(themes.indexOf(theme) + 1) % themes.length]
      render()
      const next = theme
      try {
        await update('theme', { theme })
      } catch (err) {
        if (theme === next) {
          theme = state.config.theme
          render()
        }
        throw err
      }
    },
    'theme',
    'theme',
  )
  function render() {
    const root = document.documentElement
    root.dataset.theme = theme
    root.classList.toggle('dark', theme === 'system' ? prefersDark.matches : theme === 'dark')
    setTooltip(control, t(names[theme]) + ' · ' + t('切换主题'), 'aria-label')
    control.replaceChildren(icon(theme))
  }
  prefersDark.addEventListener('change', render)
  onLanguage(control, render)
  return control
}
function watch() {
  const port = chrome.runtime.connect({ name: 'options' })
  port.onDisconnect.addListener(() => {
    if (chrome.runtime?.id) setTimeout(watch, 500)
  })
}
async function start() {
  watch()
  state.config = await rpc<Settings>('load')
  chrome.runtime.onMessage.addListener((m, from) => {
    if (
      m.to !== 'options' ||
      m.version !== protocolVersion ||
      m.action !== 'offset' ||
      !trusted(from, 'background.js')
    )
      return
    if (m.tuning) state.config.tunings[m.key] = m.tuning
    if (m.key !== tuningKey(state.config.selected)) return
    state.config.playback.offsetMs = m.offsetMs
    const input = document.querySelector<HTMLInputElement>('#pair-offsetMs')
    if (input) {
      input.value = String(m.offsetMs)
      input.dispatchEvent(new Event('input'))
    }
  })
  setLanguage(state.config.language)
  app.innerHTML = `<header class="topbar">
    <div class="topline">
      <div class="brand"><span class="brand-mark"></span>ASR Subtitle</div>
      <div class="engine-status"><span id="current"></span></div>
      <div class="header-controls"><label class="language"><span class="field-title sr-only"></span></label></div>
    </div>
  </header>
  <main class="workspace">
    <h1></h1>
    <div class="settings-layout">
      <nav class="settings-tabs"></nav>
      <div id="body"></div>
    </div>
  </main>`
  $('.brand-mark').append(icon('brand'))
  setTooltip($('.brand'), 'ASR Subtitle · v' + chrome.runtime.getManifest().version)
  $('.engine-status').prepend(icon('wave'))
  $('.language').prepend(icon('globe'))
  $('.header-controls').append(themeControl())
  const language = select(Object.entries(languages), state.config.language, 'language')
  setText($('.language span'), '界面语言')
  $('.language').append(language)
  language.onchange = () =>
    void perform(async () => {
      const next = language.value
      if (!isLanguage(next)) return
      setLanguage(next)
      try {
        await update('language', { language: next })
      } catch (err) {
        if (language.value === next) {
          language.value = state.config.language
          setLanguage(state.config.language)
        }
        throw err
      }
    })
  const nav = $('nav')
  onLanguage(nav, () => nav.setAttribute('aria-label', t('设置')))
  for (const [key, title, glyph] of menu) {
    const b = btn(
      '',
      () => {
        if (state.page !== key) state.go(key)
      },
      'nav',
      'nav-' + key,
    )
    b.append(icon(glyph), node('span', '', title))
    nav.append(b)
  }
  state.go = (key) => {
    leaveText()
    leaveStyle()
    const item = menu.find((m) => m[0] === key)!
    state.page = key
    area().dataset.page = key
    for (const [id] of menu) $('#nav-' + id).setAttribute('aria-current', String(id === key))
    setText($('h1'), item[1])
    const chosen = state.config.selected
    setText(
      $('#current'),
      chosen ? () => t('已选用：{0}', chosen.label) + ' · v' + chosen.revision : '未选用 ASR',
    )
    setTooltip($('#current'), chosen?.label ?? '')
    $('#current').className = chosen ? 'active' : ''
    area().replaceChildren()
    window.scrollTo({ top: 0, behavior: 'instant' })
    void perform(() => item[3]())
  }
  bindTooltips(document.body)
  await openCurrent()
}
void perform(start)
