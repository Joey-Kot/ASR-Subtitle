export const defaultStyle = {
  family: 'system',
  custom: '',
  fallback: 'PingFang SC, Microsoft YaHei, Noto Sans CJK SC, WenQuanYi Zen Hei',
  size: 26,
  scale: false,
  ratio: 4.2,
  weight: 600,
  italic: false,
  color: '#ffffff',
  alpha: 100,
  spacing: 0,
  shadow: true,
  shadowColor: '#000000',
  shadowAlpha: 80,
  offsetX: 0,
  offsetY: 2,
  blur: 3,
  outline: false,
  stroke: 1,
  strokeColor: '#000000',
  background: 'box',
  bgColor: '#080f17',
  bgAlpha: 60,
  radius: 6,
  padX: 13,
  padY: 5,
  anchor: 'auto',
  align: 'center',
  position: 'bottom',
  margin: 10,
  width: 88,
  lines: 2,
  leading: 1.35,
  ttl: 4200,
  x: 50,
  y: 84,
  pip: false,
}
export type CaptionStyle = typeof defaultStyle
export const styleRanges: Partial<Record<keyof CaptionStyle, [number, number, number]>> = {
  size: [8, 128, 1],
  ratio: [1, 16, 0.1],
  weight: [100, 900, 100],
  alpha: [0, 100, 1],
  spacing: [-3, 16, 0.5],
  shadowAlpha: [0, 100, 1],
  offsetX: [-16, 16, 1],
  offsetY: [-16, 16, 1],
  blur: [0, 32, 1],
  stroke: [0, 6, 0.5],
  bgAlpha: [0, 100, 1],
  radius: [0, 36, 1],
  padX: [0, 48, 1],
  padY: [0, 32, 1],
  margin: [0, 45, 1],
  width: [10, 100, 1],
  lines: [1, 10, 1],
  leading: [1, 2.5, 0.05],
  ttl: [500, 30000, 100],
  x: [0, 100, 1],
  y: [0, 100, 1],
}
export function styleFrom(s: Partial<CaptionStyle>): CaptionStyle {
  const t: any = { ...defaultStyle }
  for (const [k, v] of Object.entries(s ?? {})) {
    if (Object.hasOwn(t, k) && typeof t[k] === typeof v) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        const [low, high] = styleRanges[k as keyof CaptionStyle]!
        t[k] = Math.min(high, Math.max(low, v))
      }
      if (typeof v === 'string' && v.length <= 512) t[k] = v
      if (typeof v === 'boolean') t[k] = v
    }
  }
  return t
}
export function typeface(s: CaptionStyle) {
  const lists: Record<string, string> = {
    system: 'system-ui',
    sans: 'Arial',
    serif: 'Georgia, "Songti SC", SimSun, serif',
    mono: 'Consolas, "SFMono-Regular", "WenQuanYi Zen Hei Mono", monospace',
    kai: 'KaiTi, STKaiti',
  }
  const quote = (name: string) => '"' + CSS.escape(name.trim()) + '"'
  return [
    s.family === 'custom' && s.custom ? quote(s.custom) : lists[s.family] || 'system-ui',
    ...s.fallback
      .split(',')
      .filter((t) => t.trim())
      .map(quote),
    'sans-serif',
  ].join(',')
}
function tint(hex: string, percent: number) {
  return /^#[a-f0-9]{6}$/i.test(hex)
    ? hex +
        Math.round((Math.min(100, Math.max(0, percent)) * 255) / 100)
          .toString(16)
          .padStart(2, '0')
    : 'transparent'
}
export function captionRenderer(parent: HTMLElement) {
  const doc = parent.ownerDocument
  const outer = doc.createElement('div'),
    box = doc.createElement('div'),
    span = doc.createElement('span')
  outer.append(box)
  box.append(span)
  parent.append(outer)
  Object.assign(outer.style, {
    position: 'absolute',
    display: 'grid',
    gridTemplateColumns: 'minmax(0,1fr)',
    boxSizing: 'border-box',
    overflow: 'hidden',
    pointerEvents: 'none',
    userSelect: 'none',
    direction: 'ltr',
  })
  Object.assign(box.style, {
    boxSizing: 'border-box',
    overflow: 'hidden',
    minWidth: '0',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    paintOrder: 'stroke fill',
  })
  span.style.setProperty('-webkit-box-decoration-break', 'clone')
  span.style.setProperty('box-decoration-break', 'clone')
  return {
    draw(
      text: string,
      s: CaptionStyle,
      rect: { left: number; top: number; width: number; height: number },
    ) {
      outer.hidden = !text
      outer.style.display = text ? 'grid' : 'none'
      if (!text) {
        span.textContent = ''
        return
      }
      const px = (v: number) => v + 'px',
        custom = s.position === 'custom'
      const size = s.scale
        ? Math.max(12, Math.min(150, (s.ratio * rect.height) / 100))
        : Math.max(8, s.size)
      const pad = px(s.padY) + ' ' + px(s.padX),
        bg = tint(s.bgColor, s.bgAlpha)
      const height = Math.max(size * s.leading, size) + (s.background === 'lines' ? 2 * s.padY : 0)
      const margin = s.position === 'center' || custom ? 0 : (rect.height * s.margin) / 100
      Object.assign(outer.style, {
        left: px(rect.left),
        top: px(rect.top),
        width: px(rect.width),
        height: px(rect.height),
        justifyItems: custom
          ? 'start'
          : s.align === 'center'
            ? 'center'
            : s.align === 'right'
              ? 'end'
              : 'start',
        alignItems:
          custom || s.position === 'top' ? 'start' : s.position === 'center' ? 'center' : 'end',
        padding: custom ? '0' : px(margin) + ' ' + px(rect.width * 0.02),
      })
      Object.assign(box.style, {
        position: custom ? 'absolute' : 'relative',
        top: '0',
        left: '0',
        maxWidth: s.width + '%',
        fontFamily: typeface(s),
        fontSize: px(size),
        fontWeight: String(s.weight),
        fontStyle: s.italic ? 'italic' : 'normal',
        textAlign: s.align,
        lineHeight: px(height),
        letterSpacing: px(s.spacing),
        color: tint(s.color, s.alpha),
        textShadow: s.shadow
          ? [px(s.offsetX), px(s.offsetY), px(s.blur), tint(s.shadowColor, s.shadowAlpha)].join(' ')
          : 'none',
        webkitTextStroke: s.outline ? px(s.stroke) + ' ' + s.strokeColor : '0 transparent',
        padding: s.background === 'box' ? pad : '0',
        backgroundColor: s.background === 'box' ? bg : 'transparent',
        borderRadius: px(s.radius),
        maxHeight: px(
          Math.min(
            rect.height - 2 * margin,
            Math.ceil(height * s.lines) + (s.background === 'box' ? 2 * s.padY : 0),
          ),
        ),
      })
      Object.assign(span.style, {
        padding: s.background === 'lines' ? pad : '0',
        backgroundColor: s.background === 'lines' ? bg : 'transparent',
        borderRadius: px(s.radius),
      })
      if (span.textContent !== text) span.textContent = text
      box.scrollTop = box.scrollHeight
      if (custom) {
        box.style.left = px(
          Math.max(
            0,
            Math.min(rect.width - box.offsetWidth, (s.x * rect.width) / 100 - box.offsetWidth / 2),
          ),
        )
        box.style.top = px(
          Math.max(
            0,
            Math.min(rect.height - box.offsetHeight, (s.y * rect.height) / 100 - box.offsetHeight / 2),
          ),
        )
      }
    },
  }
}
