export function setTooltip(
  el: HTMLElement,
  text: string,
  attribute: 'aria-description' | 'aria-label' = 'aria-description',
) {
  if (!text) {
    delete el.dataset.tooltip
    el.removeAttribute(attribute)
    return
  }
  el.dataset.tooltip = text
  el.setAttribute(attribute, text)
}

// Only listen for tooltip targets inside the extension UI, never in the host page.
export function bindTooltips(container: HTMLElement, signal?: AbortSignal) {
  const tree = container.getRootNode()
  const root = tree instanceof ShadowRoot ? tree : document
  const overlay = root instanceof ShadowRoot
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(styles)
  root.adoptedStyleSheets.push(sheet)
  const tip = document.createElement('div')
  tip.className = 'overflow-tooltip'
  tip.classList.toggle('dark', overlay)
  tip.popover = 'manual'
  tip.setAttribute('aria-hidden', 'true')
  container.append(tip)

  function hide() {
    if (!tip.matches(':popover-open')) return
    tip.hidePopover()
    tip.textContent = ''
  }
  const overflows = (el: HTMLElement) => el.scrollWidth > el.clientWidth
  function show(target: EventTarget | null) {
    if (!(target instanceof Element)) return
    const button = target.closest('button')
    const explicit =
      target.closest<HTMLElement>('[data-tooltip]') ??
      (button === target ? button.querySelector<HTMLElement>('[data-tooltip]') : null)
    const label =
      target.closest<HTMLElement>('.truncate') ??
      (button && Array.from(button.querySelectorAll<HTMLElement>('.truncate')).find(overflows))
    const text = explicit?.dataset.tooltip || (label && overflows(label) ? label.textContent : '')
    const anchor = button ?? explicit ?? label
    if (!text || !anchor) return hide()
    tip.textContent = text
    if (!tip.matches(':popover-open')) tip.showPopover()
    // Keep the adjacent offset buttons visible while hovering one of them.
    position(tip, anchor, overlay)
  }

  // Rebuilding a form under a stationary pointer fires pointerover again after clicking.
  let hovered: EventTarget | null = null
  container.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch' || event.target === hovered) return
      hovered = event.target
      show(hovered)
    },
    { signal },
  )
  container.addEventListener(
    'pointerout',
    () => {
      hovered = null
      hide()
    },
    { signal },
  )
  container.addEventListener(
    'focusin',
    (event) => {
      if (event.target instanceof Element && event.target.matches(':focus-visible')) show(event.target)
    },
    { signal },
  )
  container.addEventListener('focusout', hide, { signal })
  container.addEventListener('click', hide, { capture: true, signal })
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') hide()
    },
    { capture: true, signal },
  )
  window.addEventListener('resize', hide, { signal })
  window.addEventListener('scroll', hide, { capture: true, signal })
  return hide
}

function position(tip: HTMLElement, anchor: HTMLElement, vertical: boolean) {
  const { left, right, top, bottom } = anchor.getBoundingClientRect()
  const { clientWidth, clientHeight } = document.documentElement
  const { offsetWidth: width, offsetHeight: height } = tip
  const gap = 14,
    gutter = 10
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))
  const fitsRight = right + gap + width <= clientWidth - gutter
  let x, y, arrow
  if (!vertical && (fitsRight || left - gap - width >= gutter)) {
    tip.dataset.placement = fitsRight ? 'right' : 'left'
    x = fitsRight ? right + gap : left - gap - width
    y = clamp(cy - height / 2, gutter, clientHeight - height - gutter)
    arrow = clamp(cy - y, 16, height - 16)
  } else {
    const below = clientHeight - bottom
    const down = below >= height + gap + gutter || below >= top
    tip.dataset.placement = down ? 'bottom' : 'top'
    x = clamp(cx - width / 2, gutter, clientWidth - width - gutter)
    y = clamp(down ? bottom + gap : top - gap - height, gutter, clientHeight - height - gutter)
    arrow = clamp(cx - x, 16, width - 16)
  }
  tip.style.left = x + 'px'
  tip.style.top = y + 'px'
  tip.style.setProperty('--arrow', arrow + 'px')
}

const styles = `
.overflow-tooltip {
  --tip-bg: #f4fcf8;
  --tip-line: #a7c8bb;
  --tip-shadow: #0e302b33;
  box-sizing: border-box;
  position: fixed;
  inset: 0 auto auto 0;
  margin: 0;
  width: max-content;
  max-width: min(32rem, calc(100% - 20px));
  padding: 8px 12px;
  border: 1px solid var(--tip-line);
  border-radius: 11px;
  color: #183035;
  background: var(--tip-bg);
  box-shadow: 0 5px 14px var(--tip-shadow);
  overflow: visible;
  overflow-wrap: anywhere;
  pointer-events: none;
  font-size: 0.93rem;
  font-weight: 610;
}
.dark .overflow-tooltip,
.overflow-tooltip.dark {
  color: #ecf5f1;
  --tip-bg: #28433f;
  --tip-line: #52796c;
  --tip-shadow: #07171860;
}
.overflow-tooltip::before {
  box-sizing: border-box;
  content: '';
  position: absolute;
  width: 9px;
  height: 9px;
  background: inherit;
  border: solid var(--tip-line);
  transform: translate(-50%, -50%) rotate(45deg);
}
.overflow-tooltip[data-placement='right']::before {
  left: 0;
  top: var(--arrow);
  border-width: 0 0 1px 1px;
}
.overflow-tooltip[data-placement='left']::before {
  left: 100%;
  top: var(--arrow);
  border-width: 1px 1px 0 0;
}
.overflow-tooltip[data-placement='bottom']::before {
  left: var(--arrow);
  top: 0;
  border-width: 1px 0 0 1px;
}
.overflow-tooltip[data-placement='top']::before {
  left: var(--arrow);
  top: 100%;
  border-width: 0 1px 1px 0;
}
.overflow-tooltip.dark {
  font: 610 14px/1.55 system-ui, sans-serif;
  max-width: min(480px, calc(100% - 20px));
}
@media (forced-colors: active) {
  .overflow-tooltip,
  .overflow-tooltip::before {
    background: Canvas;
    border-color: CanvasText;
  }
}
`
