import { playbackRanges } from '../captions/playback'
import { offsetLabel } from '../captions/calibration'
import { rpc, type PlaybackLabels } from './messages'
import { bindTooltips, setTooltip } from './tooltip'

export const offsetStyles = `
.offset {
  position:absolute;transform:translateX(-50%);max-width:calc(100% - 16px);
  gap:2px;align-items:center;padding:4px;border-radius:12px;
  color:white;background:#101b22e8;border:1px solid #ffffff24;box-shadow:0 2px 12px #0003;
  font:500 13px/1.25 system-ui,sans-serif;white-space:nowrap;
  pointer-events:none;opacity:0;transition:opacity .16s ease;
}
.offset:not([hidden]){display:flex}
.offset:is([data-awake],[data-paused],:hover,:has(:focus-visible)){opacity:1;pointer-events:auto}
.offset span{margin:0 9px;color:#e1ecec}
.offset[data-compact] span{display:none}
.offset[data-error] span{color:#ffb8af}
.offset button {
  color:inherit;background:transparent;cursor:pointer;border:0;border-radius:8px;
  width:32px;height:32px;padding:0;font:500 20px system-ui;
}
.offset button.value{width:88px;font:600 13px system-ui;font-variant-numeric:tabular-nums;color:#98efdb}
.offset button:hover:not(:disabled){background:#ffffff22}
.offset button:active:not(:disabled){background:#ffffff38}
.offset button:focus-visible{outline:2px solid #98efdb;outline-offset:-2px}
.offset button:disabled{opacity:.4;cursor:default}
`

type Area = { left: number; top: number; width: number; height: number }

export function offsetControl(
  surface: HTMLElement,
  signal: AbortSignal,
  sid: string,
  labels: PlaybackLabels,
  initial: number,
  defaultMs: number,
) {
  const bar = document.createElement('div')
  bar.className = 'offset'
  bar.hidden = true
  bar.setAttribute('role', 'group')
  const name = document.createElement('span')
  bar.append(name)
  surface.append(bar)
  const hideTooltip = bindTooltips(surface, signal)
  let timer = 0,
    area: Area | undefined
  function show() {
    bar.toggleAttribute('data-awake', true)
    clearTimeout(timer)
    timer = window.setTimeout(() => bar.removeAttribute('data-awake'), 2500)
  }
  signal.addEventListener('abort', () => clearTimeout(timer))
  window.addEventListener(
    'pointermove',
    ({ clientX: x, clientY: y }) => {
      if (
        area &&
        x >= area.left &&
        x < area.left + area.width &&
        y >= area.top &&
        y < area.top + area.height
      )
        show()
    },
    { capture: true, passive: true, signal },
  )
  // Keep the page's play/pause and fullscreen handlers out of the controls.
  for (const event of [
    'click',
    'dblclick',
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'keydown',
    'keyup',
  ])
    bar.addEventListener(event, (e) => e.stopPropagation(), { signal })
  function action(text: string, step: -1 | 0 | 1) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = text
    btn.addEventListener(
      'click',
      () => {
        show()
        void rpc('offset', { sid, step }).catch(() => {
          if (signal.aborted) return
          bar.toggleAttribute('data-error', true)
          name.textContent = labels.unsaved
          show()
        })
      },
      { signal },
    )
    bar.append(btn)
    return btn
  }
  const minus = action('−', -1),
    value = action('', 0),
    plus = action('+', 1)
  value.className = 'value'
  value.setAttribute('aria-live', 'polite')
  function language(next: PlaybackLabels) {
    labels = next
    name.textContent = bar.hasAttribute('data-error') ? labels.unsaved : labels.offset
    bar.setAttribute('aria-label', labels.offset)
    setTooltip(minus, labels.earlier, 'aria-label')
    setTooltip(plus, labels.later, 'aria-label')
    setTooltip(value, labels.reset.replace('{0}', offsetLabel(defaultMs)))
  }
  function update(ms: number, baseline: number) {
    defaultMs = baseline
    bar.removeAttribute('data-error')
    language(labels)
    value.textContent = offsetLabel(ms)
    minus.disabled = ms <= playbackRanges.offsetMs[0]
    plus.disabled = ms >= playbackRanges.offsetMs[1]
    show()
  }
  update(initial, defaultMs)
  return {
    update,
    language,
    place(rect: Area | undefined, paused: boolean) {
      area = rect
      bar.hidden = !rect
      if (!rect) return hideTooltip()
      if (bar.hasAttribute('data-paused') && !paused) show()
      bar.toggleAttribute('data-paused', paused)
      bar.toggleAttribute('data-compact', rect.width < 370)
      bar.style.left = rect.left + rect.width / 2 + 'px'
      bar.style.top = rect.top + Math.min(16, rect.height * 0.06) + 'px'
    },
  }
}
