import type { ProviderSpec } from '../../asr/types'
import { parseWorkflow } from '../../asr/workflow'
import { setText } from './i18n'
import { btn, errorText, field, node, section, state, textarea } from './ui'

// Keep edits across settings tabs, but never store or submit unvalidated input.
let buffer = ''

export function workflowEditor(open: (spec: ProviderSpec) => Promise<void>, cancel?: () => void) {
  const panel = section(cancel ? '粘贴 Workflow' : 'Provider 草稿', '', 'sparkle')
  panel.classList.add('workflow-editor')
  const editor = textarea(buffer, 'workflow', 13, '粘贴已有的 Provider 定义或生成结果…')
  const result = node('div', 'test-out error')
  result.id = 'workflow-result'
  result.setAttribute('role', 'alert')
  editor.setAttribute('aria-describedby', result.id)
  const apply = btn(
    '校验并配置',
    async () => {
      let spec: ProviderSpec
      try {
        spec = parseWorkflow(editor.value)
      } catch (e) {
        editor.setAttribute('aria-invalid', 'true')
        setText(result, () => errorText(e))
        editor.focus({ preventScroll: true })
        result.scrollIntoView({ block: 'nearest' })
        return
      }
      await open(spec)
      buffer = ''
    },
    'accent',
    'apply-workflow',
    'check',
  )
  const bar = node('div', 'toolbar')
  const clear = btn('清空', () => fill(''), 'subtle danger', 'clear-workflow', 'trash')
  function changed() {
    buffer = editor.value
    editor.removeAttribute('aria-invalid')
    result.replaceChildren()
    apply.disabled = !buffer.trim()
    clear.disabled = !buffer
  }
  function fill(text: string) {
    editor.value = text
    changed()
    editor.focus()
  }
  editor.oninput = changed
  changed()
  const tools = node('div', 'toolbar')
  panel.querySelector('.heading')!.append(tools)
  tools.append(clear)
  const draft = state.config.draft
  if (draft && !cancel)
    tools.append(
      btn(
        '填入草稿',
        () => fill(JSON.stringify(draft.spec, null, 2)),
        'soft subtle',
        'load-workflow',
        'paste',
      ),
    )
  bar.append(apply)
  if (cancel) bar.append(btn('取消', cancel, '', 'cancel-workflow', 'close'))
  panel.append(
    field('工作流 JSON', editor, '本地校验，无需文本 API。通过后可直接配置、测试和保存。'),
    bar,
    result,
  )
  return { panel, editor }
}
