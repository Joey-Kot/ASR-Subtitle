import { onLanguage, placeholder, setText, t } from './i18n'
import { binding } from '../../infra/storage'
import {
  authFor,
  credentialHeaders,
  credentialNames,
  editProfile,
  isDash,
  textURL,
  type TextHeaders,
  type TextKeys,
  type TextProfile,
} from '../../text-api/profile'
import { presets, presetFor } from '../../text-api/presets'
import {
  errorText,
  node,
  field,
  check,
  textarea,
  select,
  keyField,
  makeInput,
  notice,
  parse,
} from './ui'

function usesPresetName(row: TextProfile) {
  if (row.autoLabel != null) return row.autoLabel
  const preset = presetFor(row.preset)
  // Pre-0.1.3 profiles did not record whether the label was a default.
  return (
    row.label === preset.label || (row.preset === 'openai-compatible' && row.label === 'OpenAI 兼容')
  )
}
export function connectionName(row: TextProfile) {
  return usesPresetName(row) ? t(presetFor(row.preset).label) : row.label
}

export function textEditor(profile: TextProfile, savedKeys: TextKeys, onEdit: () => void) {
  const row = editProfile(profile)
  let preset = presetFor(row.preset)
  const grid = node('div', 'fields text-fields')
  const label = makeInput(row.label, 'text-label')
  row.autoLabel = usesPresetName(row)
  label.oninput = () => {
    row.autoLabel = false
  }
  onLanguage(label, () => {
    if (row.autoLabel) label.value = t(preset.label)
  })
  const protocol = select(
    presets.map((p) => [p.id, p.label]),
    preset.id,
    'text-preset',
  )
  const model = makeInput(row.model, 'text-model', 'text', '填写模型 ID 或部署名称')
  const base = makeInput(row.endpoint, 'text-url', 'url')
  const path = makeInput(row.path ?? '', 'text-path')
  const project = makeInput(row.project ?? '', 'text-project', 'text', 'my-project')
  const location = makeInput(row.location ?? '', 'text-location', 'text', 'us-central1')
  const vertex = node('div', 'fields wide')
  vertex.id = 'vertex-fields'
  vertex.append(field('Google Cloud 项目', project), field('区域', location))
  const preview = node('div', 'text-preview wide')
  const destination = node('code')
  destination.id = 'resolved-endpoint'
  const httpHint = node('span', 'hint http-hint', 'HTTP 不加密请求内容和凭据。')
  preview.append(node('span', 'hint', '最终请求地址'), destination, httpHint)
  const credentials = node('div', 'fields wide')
  credentials.id = 'text-credentials'
  const remember = check('在本机记住凭据（非加密存储）', row.remember, 'remember')
  remember.classList.add('wide')
  const toggle = check('流式响应（SSE）', row.stream, 'stream')
  const stream = toggle.querySelector('input')!
  const timeout = makeInput(String((row.timeoutMs ?? 90000) / 1000), 'timeout', 'number')
  timeout.min = '1'
  timeout.max = '300'
  const custom = node('div', 'fields wide')
  const customAuth = preset.id === 'openai-compatible'
  const header = makeInput(customAuth ? row.header : 'Authorization', 'text-header'),
    prefix = makeInput(customAuth ? row.prefix : 'Bearer ', 'text-prefix')
  custom.append(field('鉴权头', header), field('前缀（保留空格）', prefix))
  const json = (value: object) => (Object.keys(value).length ? JSON.stringify(value, null, 2) : '')
  const headers = textarea(
    json(row.headers ?? {}),
    'text-headers',
    3,
    '{"X-Custom-Key":{"$credential":"custom_key"}}',
  )
  const params = textarea(json(row.extra), 'extra', 4)
  const options = node('details')
  options.id = 'text-options'
  const advanced = node('div', 'fields')
  advanced.append(
    toggle,
    field('超时（秒）', timeout),
    custom,
    field(
      '额外请求头（JSON）',
      headers,
      '敏感值用 {"$credential":"名称"} 引用，凭据输入框会自动出现。',
      true,
    ),
    field('额外请求参数（JSON）', params, '支持嵌套对象，不覆盖模型、输入和协议固定字段。', true),
  )
  options.append(node('summary', '', '请求选项'), advanced)
  grid.append(
    field('连接名称', label, '', true),
    field('文本协议', protocol),
    field('模型或部署名称', model),
    field('API 根地址', base),
    field('端点路径或完整 URL', path),
    vertex,
    preview,
    credentials,
    remember,
    options,
  )

  const keys = new Map<string, HTMLInputElement>()
  // Saved credentials never go into the password inputs. Reuse is confined
  // to the same profile and target; changing either discards the old binding.
  const retained = new Map(Object.entries(savedKeys).filter(([, value]) => value))
  function updateHints() {
    for (const [name, el] of keys) {
      placeholder(
        el,
        retained.has(name)
          ? '已保存，留空沿用'
          : name !== 'api_key'
            ? () => t('输入凭据 · {0}', name)
            : preset.id === 'vertex'
              ? '输入 OAuth 访问令牌'
              : preset.id === 'openai-compatible'
                ? '本地免鉴权服务可留空'
                : '输入当前连接的 API Key',
      )
    }
  }
  let mappings = credentialHeaders(row.headers)
  function bindKeys(headers: TextHeaders = {}) {
    const names = credentialNames(headers)
    const next = credentialHeaders(headers)
    const scopeFor = (entries: string[][], alias: string) =>
      entries
        .filter(([, name]) => name === alias)
        .map(([key]) => key)
        .join(' ')
    let cleared = false
    for (const [alias, el] of keys) {
      if (scopeFor(mappings, alias) === scopeFor(next, alias)) continue
      cleared ||= !!el.value || retained.has(alias)
      el.value = ''
      retained.delete(alias)
      if (names.includes(alias)) continue
      el.closest('label')!.remove()
      keys.delete(alias)
    }
    mappings = next
    if (cleared) notice('认证目标已变化，请重新输入凭据。')
    for (const alias of names) {
      if (keys.has(alias)) continue
      const main = alias === 'api_key'
      const item = keyField(
        '',
        main ? 'API Key' : () => t('凭据 · {0}', alias),
        main ? 'key' : 'text-key-' + alias,
        main ? '默认仅在本次浏览器会话中保留。' : '',
      )
      credentials.append(item)
      keys.set(alias, item.querySelector('input')!)
    }
    updateHints()
  }
  bindKeys(row.headers)
  function presetFields() {
    vertex.hidden = preset.id !== 'vertex'
    custom.hidden = preset.id !== 'openai-compatible'
    placeholder(
      base,
      preset.base ||
        (preset.id.startsWith('azure-')
          ? 'https://资源名.openai.azure.com'
          : preset.id === 'vertex'
            ? 'https://us-central1-aiplatform.googleapis.com'
            : '填写服务商 API 地址'),
    )
    path.placeholder = preset.path
    const main = keys.get('api_key')!
    const title = preset.id === 'vertex' ? 'OAuth 访问令牌' : 'API Key'
    setText(main.closest('label')!.querySelector('.field-title')!, title)
    updateHints()
    params.placeholder =
      preset.protocol === 'gemini'
        ? '{"generationConfig":{"temperature":0.2}}'
        : isDash(preset.protocol)
          ? '{"parameters":{"temperature":0.2}}'
          : preset.protocol === 'messages'
            ? '{"max_tokens":8192}'
            : '{"temperature":0.2}'
  }
  function readTarget() {
    row.preset = preset.id
    row.endpoint = base.value.trim()
    row.path = path.value.trim()
    row.model = model.value.trim()
    row.project = vertex.hidden ? '' : project.value.trim()
    row.location = vertex.hidden ? '' : location.value.trim()
    const auth = authFor(row)
    row.header = custom.hidden ? auth.name : header.value.trim()
    row.prefix = custom.hidden ? auth.prefix : prefix.value
    row.stream = stream.checked
  }
  function readHeaders(): TextHeaders {
    return headers.value.trim() ? parse(headers.value, '额外请求头') : {}
  }
  let scope = '',
    preferredStream = row.stream
  function refresh(event?: Event) {
    if (event) onEdit()
    if (event?.target === protocol) {
      const previous = preset
      preset = presetFor(protocol.value)
      if (!label.value || row.autoLabel) {
        row.autoLabel = true
        label.value = t(preset.label)
      }
      const provided = previous.id === 'openai-compatible' ? presetFor('openai-chat') : previous
      if (provided.base && [provided.base, provided.base + provided.path].includes(base.value.trim()))
        base.value = ''
      presetFields()
    }
    if (event?.target === stream) preferredStream = stream.checked
    readTarget()
    const forced =
      isDash(preset.protocol) ||
      (preset.protocol === 'gemini' &&
        (row.path || row.endpoint).split('?')[0].replace(/\/+$/, '').endsWith(':streamGenerateContent'))
    stream.disabled = forced
    stream.checked = row.stream = forced || preferredStream
    setText(toggle.querySelector('span')!, forced ? '流式响应（端点要求）' : '流式响应（SSE）')
    httpHint.hidden = true
    let next = ''
    try {
      const url = textURL(row)
      httpHint.hidden = !url.startsWith('http:')
      destination.textContent = url
      destination.className = ''
      // The Gemini stream switch only changes the method on the same model.
      next = binding({ ...row, stream: false, headers: {} })
    } catch (e) {
      const empty = !row.endpoint && !preset.base && !row.path
      setText(destination, empty ? '填写 API 根地址或完整端点后显示' : () => errorText(e))
      destination.className = empty ? 'muted' : 'error'
    }
    if (
      event &&
      ((scope && scope !== next) || event.target === protocol) &&
      (retained.size || [...keys.values()].some((el) => el.value))
    ) {
      for (const el of keys.values()) el.value = ''
      retained.clear()
      updateHints()
      notice('认证目标已变化，请重新输入凭据。')
    }
    scope = next
    if (event?.target === headers) {
      try {
        bindKeys(readHeaders())
      } catch {
        // Keep fields intact while the user is typing an incomplete JSON object.
      }
    }
  }
  presetFields()
  refresh()
  grid.addEventListener('input', refresh)
  function snapshot() {
    readTarget()
    row.label = label.value.trim()
    row.remember = remember.querySelector('input')!.checked
    row.timeoutMs = timeout.valueAsNumber * 1000
    row.extra = params.value.trim() ? parse(params.value, '额外请求参数') : {}
    row.headers = readHeaders()
    bindKeys(row.headers)
    const tokens = Object.fromEntries(
      [...keys].map(([name, input]) => [name, input.value.trim() || retained.get(name) || '']),
    )
    return { row: structuredClone(row), tokens }
  }
  return { grid, snapshot }
}
