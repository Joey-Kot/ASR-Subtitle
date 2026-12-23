import { t, diagnostic, onLanguage, setText, placeholder, type Label } from './i18n'
import { icon, type Icon } from './icons'
import { stylePicker } from './picker'
import { rpc } from '../messages'
import { setTooltip } from '../tooltip'
import { accessFor, explain, Problem } from '../../infra/common'
import { initial, type Settings } from '../../infra/storage'
export const state = { config: initial, page: 'providers', go: (_page: string) => {} }
export const app = document.querySelector<HTMLElement>('#app')!
export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!
export const area = () => $('#body')
export const input = (id: string) => $<HTMLInputElement>('#' + id)
export function node<K extends keyof HTMLElementTagNameMap>(tag: K, cl = '', text: Label = '') {
  const el = document.createElement(tag)
  el.className = cl
  if (text) setText(el, text)
  return el
}
export function section(title: Label, description: Label = '', glyph: Icon = 'sliders') {
  const box = node('section', 'card')
  const h = node('div', 'heading')
  const mark = node('span', 'section-icon')
  mark.append(icon(glyph))
  const heading = node('h2')
  heading.append(mark, node('span', '', title))
  h.append(heading)
  box.append(h)
  if (description) box.append(node('p', 'muted', description))
  return box
}
export function setButton(el: HTMLButtonElement, label: Label, glyph: Icon) {
  el.replaceChildren(icon(glyph), node('span', '', label))
}
export function btn(label: Label, action: () => any, cl = '', id = '', glyph?: Icon) {
  const el = node('button', cl)
  if (glyph) setButton(el, label, glyph)
  else if (label) setText(el, label)
  el.type = 'button'
  if (id) el.id = id
  el.onclick = () => void perform(action)
  return el
}
let toastClock = 0
export function notice(msg: Label, error = false) {
  const el = $('#notice')
  el.hidden = false
  el.className = error ? 'bad' : ''
  setText(el, msg)
  clearTimeout(toastClock)
  toastClock = window.setTimeout(
    () => {
      el.hidden = true
    },
    error ? 6800 : 3200,
  )
}
export function errorText(e: unknown) {
  return diagnostic(
    e instanceof Problem
      ? e.message
      : e instanceof Error && e.name === 'AbortError'
        ? '已取消'
        : explain(e),
  )
}
export async function perform(f: () => any) {
  try {
    await f()
  } catch (e) {
    notice(() => errorText(e), true)
  }
}
export function field(title: Label, control: HTMLElement, help: Label = '', full = false) {
  const label = node('label', full ? 'field wide' : 'field')
  const name = node('span', 'field-title', title)
  label.append(name, control)
  if (help) label.append(node('span', 'hint', help))
  return label
}
export function makeInput(value: string, id = '', type = 'text', hint: Label = '') {
  const el = node('input')
  el.type = type
  el.value = value
  if (hint) placeholder(el, hint)
  el.spellcheck = false
  el.autocomplete = type === 'password' ? 'new-password' : 'off'
  if (id) el.id = id
  return el
}
export function select(choices: [string, Label][], value: string, id = '') {
  const el = node('select')
  for (const [key, label] of choices) {
    const op = node('option', '', label)
    op.value = key
    el.append(op)
  }
  el.value = value
  if (id) el.id = id
  stylePicker(el)
  return el
}
export function check(label: string, value: boolean, id = '') {
  const el = makeInput('', id, 'checkbox')
  el.checked = value
  const wrap = node('label', 'check')
  wrap.append(el, node('span', '', label))
  return wrap
}
export function textarea(value: string, id: string, rows = 7, hint: Label = '') {
  const el = node('textarea')
  el.rows = rows
  el.value = value
  el.id = id
  el.spellcheck = false
  if (hint) placeholder(el, hint)
  return el
}
export function keyField(
  key: string,
  title: Label = 'API Key',
  id = 'key',
  hint = '默认仅在本次浏览器会话中保留。',
) {
  const el = makeInput(key, id, 'password', '输入当前连接的 API Key')
  const wrap = node('div', 'key')
  const toggle = btn(
    '',
    () => {
      el.type = el.type === 'password' ? 'text' : 'password'
      describe()
    },
    'visibility',
  )
  toggle.append(icon('eye'))
  function describe() {
    const shown = el.type === 'text'
    toggle.setAttribute('aria-pressed', String(shown))
    setTooltip(toggle, t(shown ? '隐藏' : '显示'), 'aria-label')
  }
  onLanguage(toggle, describe)
  wrap.append(el, toggle)
  return field(title, wrap, hint, true)
}
export function parse(text: string, name: string) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Problem(t('{0} 不是有效 JSON，请检查引号、括号和逗号', t(name)))
  }
}
export async function update(op: string, payload: any) {
  const c = await rpc<Settings>('update', { op, payload })
  state.config = c
  return c
}
export async function grant(url: string, exchange = false) {
  const origins = accessFor(url, exchange)
  let ok = false
  try {
    ok = await chrome.permissions.request({ origins })
  } catch {}
  if (!ok) throw new Problem(t('未获得目标站点权限。请重新点击并允许访问 {0}', new URL(url).hostname))
}
export function download(name: string, text: string) {
  const link = node('a')
  link.download = name
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
