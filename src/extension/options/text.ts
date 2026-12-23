import {
  state,
  area,
  node,
  section,
  btn,
  setButton,
  notice,
  field,
  select,
  textarea,
  grant,
  update,
  errorText,
} from './ui'
import { icon } from './icons'
import { assert } from '../../infra/common'
import { textKeysFor } from '../../infra/storage'
import { textProfile, checkText, completion, probeText, textRequest } from '../../text-api/client'
import { setText, t, diagnostic, onLanguage, type Label } from './i18n'
import { textEditor, connectionName } from './text-form'
import { generate, classify, type Result } from '../../generator/generate'
import { fresh } from '../../asr/spec'
import { openRow, openWorkflow } from './provider'
import { workflowEditor } from './workflow'
import { setTooltip } from '../tooltip'

let active: AbortController | undefined
let seq = 0
export function leaveText() {
  seq++
  active?.abort()
  active = undefined
}

export async function renderText(
  p = state.config.texts.find((t) => t.id === state.config.textId) ??
    state.config.texts[0] ??
    textProfile(),
) {
  leaveText()
  const n = seq
  const savedKeys = p.revision ? await textKeysFor(p) : {}
  if (n !== seq) return
  const c = state.config
  const layout = node('div', 'text-layout')
  const panel = section('文本连接', '', 'code')
  panel.classList.add('connections')
  panel
    .querySelector('.heading')!
    .append(btn('新建', () => renderText(textProfile()), 'soft subtle', 'new-text', 'plus'))
  const list = node('div', 'connection-list')
  function showList() {
    list.replaceChildren()
    for (const t of state.config.texts) {
      const item = btn('', () => renderText(t), 'connection')
      item.dataset.text = t.id
      item.setAttribute('aria-pressed', String(t.id === p.id))
      const title = node('span', '', () => connectionName(t))
      const model = node('small', '', () => t.model)
      model.dataset.tooltip = t.model
      item.append(icon('code'), title, model)
      if (state.config.textId === t.id) item.append(node('small', 'in-use', '使用中'))
      else if (t.verified === false) item.append(node('small', 'error', '待验证'))
      list.append(item)
    }
    if (!list.childElementCount) list.append(node('p', 'muted', '还没有文本 API 连接。'))
  }
  showList()
  panel.append(
    list,
    node('p', 'hint how', '15 个厂商 · 25 个端点。仅用于生成或修复 Provider，实时字幕不调用文本模型。'),
  )
  const box = section(p.revision ? '编辑文本连接' : '配置文本连接')
  box.classList.add('text-editor')
  const output = node('div', 'test-out')
  output.setAttribute('role', 'status')
  output.id = 'text-result'
  const bar = node('div', 'toolbar form-actions')
  let dirty = false
  let passed = false
  const test = btn('测试连接', () => (active ? reset() : run(false)), 'soft', 'test-text', 'link')
  const save = btn('保存并选用', () => run(true), 'accent', 'save-text', 'check')
  const editor = textEditor(p, savedKeys, () => {
    dirty = true
    passed = false
    reset()
  })
  function reset() {
    active?.abort()
    active = undefined
    setButton(test, '测试连接', 'link')
    test.disabled = save.disabled = false
    output.className = 'test-out'
    output.replaceChildren()
  }
  function status(message: Label, level = '') {
    output.className = 'test-out ' + level
    setText(output, message)
  }
  async function run(saving: boolean) {
    const ctrl = (active = new AbortController())
    save.disabled = true
    setButton(test, '取消测试', 'close')
    try {
      const { row, tokens } = editor.snapshot()
      const { url } = textRequest(row, tokens, '', '')
      await grant(url)
      ctrl.signal.throwIfAborted()
      let failure: (() => string) | undefined
      if (!saving || !passed) {
        passed = false
        status('正在验证认证、模型和 JSON 输出…')
        const start = performance.now()
        try {
          await probeText(row, tokens, ctrl.signal)
          ctrl.signal.throwIfAborted()
          passed = true
          const elapsed = Math.round(performance.now() - start)
          status(() => t('连接测试通过') + ' · ' + elapsed + ' ms', 'good')
        } catch (e) {
          ctrl.signal.throwIfAborted()
          failure = () => errorText(e)
          status(failure, 'error')
        }
      }
      if (!saving) {
        const persisted = state.config.texts.find((t) => t.id === p.id && t.revision === p.revision)
        if (!dirty && persisted && persisted.verified !== passed) {
          await update('verifyText', { id: p.id, revision: p.revision, verified: passed })
          if (ctrl === active) showList()
        }
        return
      }
      test.disabled = true
      const { api_key: token, ...extras } = tokens
      const saved = await update('saveText', {
        row: { ...row, verified: passed },
        token,
        extras,
        select: passed,
      })
      if (ctrl !== active) return
      await renderText(saved.texts.find((item) => item.id === row.id))
      if (state.page !== 'text') return
      const reason = failure
      notice(
        reason ? () => t('已保存，未选用。测试失败：{0}', reason()) : '连接测试通过，已保存并选用',
        !!reason,
      )
    } catch (e) {
      if (ctrl === active) status(() => errorText(e), 'error')
    } finally {
      if (ctrl === active) {
        active = undefined
        test.disabled = save.disabled = false
        setButton(test, '测试连接', 'link')
      }
    }
  }
  bar.append(test, save)
  if (p.revision)
    bar.append(
      node('span', 'spacer'),
      btn(
        '删除连接',
        async () => {
          const alternative =
            c.textId === p.id && c.texts.some((t) => t.id !== p.id && t.verified !== false)
          if (
            !confirm(
              t('删除「{0}」及其凭据？', connectionName(p)) +
                (alternative ? ' ' + t('删除后将选用其他可用连接。') : ''),
            )
          )
            return
          reset()
          await update('deleteText', { id: p.id, revision: p.revision })
          if (n === seq) await renderText()
        },
        'danger',
        'delete-text',
        'trash',
      ),
    )
  box.append(
    editor.grid,
    node('p', 'hint', '测试会发送一条短请求。保存时若尚未通过测试，将自动测试一次。'),
    bar,
    output,
  )
  layout.append(panel, box)
  area().replaceChildren(layout)
}
let source = '',
  request = ''
export function renderGenerate() {
  const c = state.config
  const card = section('Provider 生成器', '', 'file')
  const realtime = node('span', 'realtime', '仅支持实时流')
  onLanguage(realtime, () => {
    setTooltip(realtime, t('只接受同一会话中持续上传音频、输入结束前返回文字且能继续识别下一句的服务。'))
  })
  card.querySelector('.heading')!.append(realtime)
  const area1 = textarea(
    source,
    'material',
    9,
    '粘贴连接地址、鉴权方式、音频规格、发送与返回报文、断句或结束时序…',
  )
  const area2 = textarea(
    request,
    'requirement',
    3,
    '可选，例如：使用文档中 16 kHz 单声道的实时接口，开放模型、语言和热词。',
  )
  const profiles = c.texts.filter((t) => t.verified !== false)
  const list = select(
    profiles.length
      ? profiles.map((t) => [t.id, () => connectionName(t) + ' · ' + t.model])
      : [['', c.texts.length ? '暂无通过测试的连接' : '未配置文本连接']],
    c.textId,
    'generator-api',
  )
  list.disabled = !profiles.length
  const band = node('div', 'generator-connection')
  band.append(
    field('生成器使用的文本 API', list),
    btn(
      profiles.length ? '管理文本 API' : '配置文本 API',
      () => state.go('text'),
      'soft',
      '',
      'sliders',
    ),
  )
  card.append(
    field('厂商文档与时序示例', area1, '只读取粘贴的内容，不打开链接。', true),
    field(
      '目标接口与需求',
      area2,
      '文档和需求原样发送到所选文本 API。格式错误最多自动修复一次，调用可能计费。',
      true,
    ),
    band,
  )
  const result = node('div', 'test-out')
  result.id = 'generation-result'
  result.setAttribute('aria-live', 'polite')
  function stop() {
    active?.abort()
    active = undefined
    setButton(go, '生成 Provider', 'sparkle')
    result.replaceChildren()
  }
  function describe(r: Exclude<Result, { status: 'ready' }>) {
    const title =
      r.status === 'needs_more_information'
        ? '请补充资料'
        : r.reason === 'non_realtime'
          ? '已拒绝非实时接口'
          : '当前缺少所需能力'
    result.className = 'test-out error'
    result.replaceChildren(
      node('strong', '', title),
      node('div', '', () => diagnostic(r.detail)),
    )
  }
  list.onchange = () => {
    stop()
    void update('textId', { id: list.value }).catch((e) => notice(() => errorText(e), true))
  }
  area1.oninput = () => {
    source = area1.value
    stop()
  }
  area2.oninput = () => {
    request = area2.value
    stop()
  }
  const go = btn(
    '生成 Provider',
    async () => {
      if (active) {
        stop()
        return
      }
      result.replaceChildren()
      const known = classify(source, request)
      if (known) {
        if (known.status === 'ready') await openWorkflow(known.spec)
        else describe(known)
        return
      }
      const t = profiles.find((t) => t.id === list.value)
      assert(t, '请先配置文本 API')
      const ctrl = (active = new AbortController())
      result.className = 'test-out'
      setText(result, '准备生成…')
      setButton(go, '取消生成', 'close')
      try {
        await grant(checkText(t))
        const key = await textKeysFor(t)
        ctrl.signal.throwIfAborted()
        let calls = 0
        const r = await generate(
          source,
          request,
          (system, user) => {
            setText(result, ++calls > 1 ? '正在修复格式…' : '正在分析实时协议…')
            return completion(t, key, system, user, ctrl.signal)
          },
          ctrl.signal,
          state.config.language,
        )
        if (ctrl !== active) return
        if (r.status !== 'ready') {
          describe(r)
          return
        }
        const draft = fresh(r.spec)
        draft.source = 'generated'
        await update('draft', {
          row: draft,
          from: { id: t.id, revision: t.revision },
          prior: c.draft?.id,
        })
        if (ctrl === active) {
          await openRow(draft)
          notice('已生成草稿，请核对目标与事件映射，再绑定凭据并测试。')
        }
      } catch (e) {
        if (active === ctrl) {
          result.className = 'test-out error'
          setText(result, () => errorText(e))
        }
      } finally {
        if (active === ctrl) {
          active = undefined
          setButton(go, '生成 Provider', 'sparkle')
        }
      }
    },
    'soft',
    'generate',
    'sparkle',
  )
  const actions = node('div', 'toolbar form-actions')
  actions.append(go)
  if (c.draft) {
    actions.append(
      btn(
        '将草稿定义加入资料',
        () => {
          stop()
          source = area1.value =
            area1.value +
            '\n' +
            t('当前定义（请按需求修复）：') +
            '\n' +
            JSON.stringify(c.draft!.spec, null, 2)
        },
        '',
        '',
        'plus',
      ),
    )
  }
  card.append(actions, result)
  const { panel, editor } = workflowEditor(openWorkflow)
  if (c.draft) {
    panel.querySelector('.heading')!.after(
      btn(
        () => t('打开草稿') + ' · ' + c.draft!.label,
        () => openRow(c.draft!),
        'draft-row',
        '',
        'open',
      ),
    )
  }
  const jump = btn(
    '粘贴 Workflow',
    () => {
      editor.focus({ preventScroll: true })
      panel.scrollIntoView({ block: 'center' })
    },
    'soft',
    'jump-workflow',
    'paste',
  )
  card.querySelector('h2')!.after(jump)
  const layout = node('div', 'generator-layout')
  layout.append(card, panel)
  area().append(layout)
}
