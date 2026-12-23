import { protocolVersion, type Pair, type PairUpdate, type PlaybackLabels } from './messages'
import { sourcePlayer, viewerPlayer } from './players'
import { offsetControl, offsetStyles } from './offset'
import { captionRenderer, defaultStyle, type CaptionStyle } from '../captions/style'
import type { CaptionView } from '../captions/timeline'
type FloatingLabels = { button: string; failure: string; playback: PlaybackLabels }
type Packet = {
  labels: FloatingLabels
  version: number
  sid: string
  action: string
  view: CaptionView
  style: CaptionStyle
  update: PairUpdate
  offsetMs: number
  defaultOffsetMs: number
  fallbackOffsetMs: number
}
const id = chrome.runtime.id
const getHost = () => document.documentElement
function mount(sid: string, labels: FloatingLabels, pair?: Pair) {
  let style = defaultStyle,
    view: CaptionView = { text: '', version: 0, expiry: 0 }
  let dead = false,
    frame = 0,
    timer = 0,
    chosen: Element | null = null,
    source = '',
    lastVideo: Element | null = null
  const cleanup = new AbortController(),
    signal = cleanup.signal
  const host = document.createElement('div')
  const root = host.attachShadow({ mode: 'closed' })
  const layer = document.createElement('div'),
    float = document.createElement('button')
  float.textContent = labels.button
  float.type = 'button'
  const css = new CSSStyleSheet()
  css.replaceSync(`:host{all:initial!important;display:block!important;width:0!important;height:0!important;pointer-events:none!important}
 section{all:initial;position:fixed;inset:0;width:auto;height:auto;display:block;pointer-events:none;user-select:none;z-index:2147483647;color-scheme:light}
 section::backdrop{pointer-events:none;background:transparent}
 section>button{pointer-events:auto;position:absolute;right:16px;top:16px;cursor:pointer;color:white;background:#12203cd9;border:none;padding:9px 14px;font:13px system-ui;border-radius:8px}
 .playback{top:50%;left:50%;right:auto;transform:translate(-50%,-50%);font-size:16px;padding:14px 22px;background:#07745e;box-shadow:0 4px 14px #0003}
 .playback:disabled{background:#101827dc;pointer-events:none}
 ${offsetStyles}`)
  root.adoptedStyleSheets = [css]
  const surface = document.createElement('section')
  root.append(surface)
  surface.append(layer, float)
  const draw = captionRenderer(layer)
  let viewer: ReturnType<typeof viewerPlayer> | undefined
  let offset: ReturnType<typeof offsetControl> | undefined
  if (pair) {
    const control = document.createElement('button')
    control.className = 'playback'
    control.type = 'button'
    surface.append(control)
    offset = offsetControl(
      surface,
      signal,
      sid,
      labels.playback,
      pair.prefs.offsetMs,
      pair.defaultOffsetMs,
    )
    // Chromium can paint a top-layer popover above a fullscreen video but
    // hit-test the video instead. Only redirect real clicks on visible controls.
    function fullscreenButton(e: Event) {
      if (
        !document.fullscreenElement ||
        !e.isTrusted ||
        e.target === host ||
        !(e instanceof MouseEvent) ||
        e.button !== 0
      )
        return
      for (const button of surface.querySelectorAll('button')) {
        const r = button.getBoundingClientRect()
        if (
          !r.width ||
          e.clientX < r.left ||
          e.clientX >= r.right ||
          e.clientY < r.top ||
          e.clientY >= r.bottom ||
          getComputedStyle(button).pointerEvents === 'none'
        )
          continue
        e.preventDefault()
        e.stopPropagation()
        if (e.type === 'click') button.click()
        return
      }
    }
    for (const event of ['click', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup'])
      window.addEventListener(event, fullscreenButton, { capture: true, signal })
    viewer = viewerPlayer(
      sid,
      pair,
      signal,
      control,
      labels.playback,
      () => style.ttl,
      (text) => {
        view.text = text
        schedule()
      },
    )
  }
  let pip: Window | undefined, pipDraw: ReturnType<typeof captionRenderer> | undefined
  function notify(action: string) {
    try {
      void chrome.runtime.sendMessage({ version: protocolVersion, to: 'bg', action, sid }).catch(() => {
        if (!chrome.runtime?.id) remove()
      })
    } catch {
      remove()
    }
  }
  const bounds = () => ({ left: 0, top: 0, width: innerWidth, height: innerHeight })
  function area(el: Element) {
    const r = el.getBoundingClientRect(),
      left = Math.max(0, r.left),
      top = Math.max(0, r.top)
    const width = Math.min(innerWidth, r.right) - left,
      height = Math.min(innerHeight, r.bottom) - top
    if (width < 100 || height < 60 || getComputedStyle(el).visibility === 'hidden') return
    return { left, top, width, height }
  }
  function find() {
    const elements = Array.from(document.querySelectorAll('video,iframe'))
    let best: Element | null = null,
      score = 0
    for (const el of elements) {
      const rect = area(el)
      if (!rect) continue
      const playing = el instanceof HTMLVideoElement && !el.paused && !el.ended
      const n =
        rect.width * rect.height +
        (playing ? 1e10 : 0) +
        (lastVideo === el ? 1e9 : 0) +
        (el instanceof HTMLVideoElement ? 1e8 : 0)
      if (n > score) {
        best = el
        score = n
      }
    }
    return best
  }
  const ro = new ResizeObserver(schedule)
  function updateAnchor() {
    const next = viewer?.video() ?? find()
    if (next !== chosen) {
      if (chosen) ro.unobserve(chosen)
      chosen = next
      if (next) ro.observe(next)
    }
    // A newly duplicated page may show a placeholder before the paired video loads.
    if (viewer && !viewer.video()) return
    const current = chosen instanceof HTMLVideoElement ? chosen.currentSrc : ''
    if (current && source && source !== current) {
      view.text = ''
      notify('sourceChanged')
    }
    if (current) source = current
  }
  function paint() {
    frame = 0
    if (dead) return
    if (!host.isConnected) top()
    const text = viewer || view.expiry > Date.now() ? view.text : ''
    const rect =
      (!document.fullscreenElement && style.anchor !== 'viewport' && chosen && area(chosen)) || bounds()
    draw.draw(text, style, rect)
    const video = viewer?.video()
    if (video) offset?.place(area(video), video.paused)
    float.hidden = !style.pip || !(window as any).documentPictureInPicture
    if (pip && !pip.closed)
      pipDraw?.draw(text, style, { left: 0, top: 0, width: pip.innerWidth, height: pip.innerHeight })
    clearTimeout(timer)
    if (text && !viewer) timer = window.setTimeout(schedule, Math.max(1, view.expiry - Date.now() + 5))
  }
  function schedule() {
    if (!dead && !frame) frame = requestAnimationFrame(paint)
  }
  function move() {
    updateAnchor()
    schedule()
  }
  function top() {
    if (dead) return
    if (!host.isConnected) getHost().append(host)
    if ('showPopover' in surface) {
      try {
        surface.popover = 'manual'
        if (surface.matches(':popover-open')) surface.hidePopover()
        surface.showPopover()
      } catch {
        surface.removeAttribute('popover')
        if (document.fullscreenElement && !pip) notify('lost')
      }
    } else if (document.fullscreenElement && !pip) notify('lost')
    move()
  }
  float.onclick = async () => {
    try {
      if (pip && !pip.closed) {
        pip.close()
        return
      }
      pip = await (window as any).documentPictureInPicture.requestWindow({ width: 560, height: 180 })
      if (!pip || dead) {
        pip?.close()
        return
      }
      pip.document.body.style.background = '#12151a'
      pipDraw = captionRenderer(pip.document.body)
      pip.addEventListener('resize', schedule, { signal })
      pip.addEventListener(
        'pagehide',
        () => {
          pip = undefined
          pipDraw = undefined
          schedule()
        },
        { once: true },
      )
      schedule()
    } catch {
      float.textContent = labels.failure
    }
  }
  let moveFrame = 0
  function layout() {
    if (!moveFrame)
      moveFrame = requestAnimationFrame(() => {
        moveFrame = 0
        move()
      })
  }
  const observer = new MutationObserver((entries) => {
    if (!host.isConnected) {
      layout()
      return
    }
    if (
      entries.some(
        (e) =>
          e.target === chosen ||
          [...e.addedNodes, ...e.removedNodes].some(
            (n) =>
              n instanceof Element && (n.matches('video,iframe') || n.querySelector('video,iframe')),
          ),
      )
    )
      layout()
  })
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src'],
  })
  for (const event of ['scroll', 'resize', 'visibilitychange', 'loadedmetadata', 'pause', 'emptied'])
    window.addEventListener(event, layout, { capture: true, passive: true, signal })
  for (const event of ['playing', 'pointerdown'])
    document.addEventListener(
      event,
      (e) => {
        if (e.target instanceof HTMLVideoElement) {
          lastVideo = e.target
          layout()
        }
      },
      { capture: true, signal },
    )
  document.addEventListener('fullscreenchange', () => requestAnimationFrame(top), { signal })
  window.addEventListener(
    'pagehide',
    () => {
      notify('leaving')
      remove()
    },
    { signal },
  )
  function remove() {
    if (dead) return
    dead = true
    cleanup.abort()
    observer.disconnect()
    ro.disconnect()
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    cancelAnimationFrame(moveFrame)
    pip?.close()
    host.remove()
    chrome.runtime.onMessage.removeListener(receive)
  }
  function receive(m: Packet, from: chrome.runtime.MessageSender, respond: (v: any) => void) {
    if (m.version !== protocolVersion || from.id !== id || m.sid !== sid) return
    if (m.action === 'remove') remove()
    else if (m.action === 'pair') viewer?.update(m.update)
    else if (m.action === 'offset') {
      offset?.update(m.offsetMs, m.defaultOffsetMs)
      viewer?.offset(m.offsetMs, m.defaultOffsetMs, m.fallbackOffsetMs)
    } else if (m.action === 'draw') {
      if (m.view.version >= view.version) view = m.view
      schedule()
    } else if (m.action === 'language') {
      labels = m.labels
      viewer?.language(labels.playback)
      offset?.language(labels.playback)
      float.textContent = labels.button
    } else if (m.action === 'style') {
      style = m.style
      viewer?.render()
      move()
    } else if (m.action !== 'alive') return
    respond(true)
  }
  chrome.runtime.onMessage.addListener(receive)
  top()
  return remove
}
// The bootstrap is idempotent across re-injections into the same isolated world.
const globalSpace = globalThis as typeof globalThis & { __asrBoot?: boolean }
if (!globalSpace.__asrBoot) {
  globalSpace.__asrBoot = true
  let stop: (() => void) | undefined
  let source: ReturnType<typeof sourcePlayer>,
    sourceId = ''
  chrome.runtime.onMessage.addListener((m, s, reply) => {
    if (m.version !== protocolVersion || s.id !== id) return
    if (m.action === 'mount' || m.action === 'source') {
      stop?.()
      source = undefined
      if (m.action === 'source') {
        sourceId = m.sid
        source = sourcePlayer(m.sid)
        stop = source?.remove
        reply(source?.initial ?? null)
        return
      }
      stop = mount(m.sid, m.labels, m.pair)
      reply(true)
    } else if (source && sourceId === m.sid) {
      if (m.action === 'drive') {
        void source.drive(m.command).then(reply)
        return true
      }
      if (m.action === 'remove') {
        source.remove(m.resume !== false)
        source = undefined
      }
      reply(true)
    }
  })
}
