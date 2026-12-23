import type { Language } from '../../infra/language'
import { translator } from '../locale'
import { messages } from './messages'

const { t, diagnostic, has, setLocale } = translator(messages)
export { t, diagnostic }

// Bind only UI-owned text and properties. Detached panels can be collected,
// and switching language never rebuilds forms or replays input events.
const bindings = new WeakMap<Node, () => void>()
export function onLanguage(node: Node, render: () => void) {
  bindings.set(node, render)
  render()
}
export function setLanguage(next: Language) {
  setLocale(next)
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : next
  document.title = 'ASR Subtitle · ' + t('设置')
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) bindings.get(walker.currentNode)?.()
}
export type Label = string | (() => string)
export function setText(el: Element, label: Label) {
  if (typeof label === 'string' && !has(label)) {
    el.textContent = label
    return
  }
  const text = document.createTextNode('')
  el.replaceChildren(text)
  onLanguage(text, () => {
    text.data = typeof label === 'string' ? t(label) : label()
  })
}
export function placeholder(el: HTMLInputElement | HTMLTextAreaElement, label: Label) {
  onLanguage(el, () => {
    el.placeholder = typeof label === 'string' ? t(label) : label()
  })
}
