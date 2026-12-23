// Chromium versions without ::picker(select) still have Popover and the
// native listbox. Keep the original select as the only form value.
export function stylePicker(select: HTMLSelectElement) {
  if (CSS.supports('appearance', 'base-select')) return

  function open(event: Event) {
    if (select.multiple || select.disabled || !select.length) return
    event.preventDefault()
    const list = select.cloneNode(true) as HTMLSelectElement
    list.removeAttribute('id')
    list.className = 'picker-list'
    list.size = Math.max(2, Math.min(9, list.length))
    list.selectedIndex = select.selectedIndex
    list.popover = 'auto'
    const label = select.labels?.[0]?.querySelector('.field-title')?.textContent
    if (label) list.setAttribute('aria-label', label)
    const box = select.getBoundingClientRect()
    list.style.minWidth = box.width + 'px'
    document.body.append(list)
    list.showPopover()
    const left = Math.max(
      6,
      Math.min(box.left, document.documentElement.clientWidth - list.offsetWidth - 6),
    )
    const top =
      box.bottom + 5 + list.offsetHeight <= innerHeight
        ? box.bottom + 5
        : box.top - list.offsetHeight - 5
    list.style.left = left + 'px'
    list.style.top = Math.max(6, top) + 'px'
    list.focus({ preventScroll: true })
    list.selectedOptions[0]?.scrollIntoView({ block: 'nearest' })
    function close(commit: boolean) {
      const next = list.selectedIndex
      list.hidePopover()
      select.focus({ preventScroll: true })
      if (!commit || next < 0 || next === select.selectedIndex || select.options[next]?.disabled) return
      select.selectedIndex = next
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    list.onclick = (e) => {
      if (e.target instanceof HTMLOptionElement && !e.target.disabled) close(true)
    }
    list.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape' || e.key === 'Tab') {
        if (e.key !== 'Tab') e.preventDefault()
        close(e.key !== 'Escape')
      }
    }
    const dismiss = () => list.hidePopover()
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss)
    list.addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState !== 'closed') return
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss)
      queueMicrotask(() => list.remove())
    })
  }
  select.addEventListener('mousedown', (e) => {
    if (e.button === 0 && !select.multiple) e.preventDefault()
  })
  select.addEventListener('click', open)
  select.addEventListener('keydown', (e) => {
    if ([' ', 'Enter', 'F4'].includes(e.key) || (e.altKey && e.key === 'ArrowDown')) open(e)
  })
}
