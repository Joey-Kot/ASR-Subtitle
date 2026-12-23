import { browserTest } from './harness.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const binary = JSON.parse(await readFile('src/asr/presets/binary.json'))
async function until(fn, why) {
  for (let i = 0; i < 65; i++) {
    if (await fn()) return
    await wait(100)
  }
  throw Error(why)
}
let exported
await browserTest(async ({ lab, options: p, errors }) => {
  const preset = JSON.parse(await readFile('src/asr/presets/openai-realtime-translate.json', 'utf8'))
  await p.getByRole('button', { name: 'OpenAI Realtime Translate', exact: true }).click()
  assert.equal(await p.inputValue('#label'), preset.name)
  assert.equal(await p.inputValue('#endpoint'), preset.endpoint)
  assert.equal(await p.inputValue('#auth'), 'header')
  const language = p.locator('#param-target_language')
  assert.equal(await language.inputValue(), '')
  assert.deepEqual(
    await language.locator('option:enabled').evaluateAll((items) => items.map((o) => o.value)),
    preset.params[0].choices,
  )
  await language.selectOption('ja')
  for (const locale of ['zh', 'de', 'ja', 'fr', 'en']) {
    await p.selectOption('#language', locale)
    assert.equal(await language.inputValue(), 'ja')
    assert.match(await language.locator('option:checked').innerText(), /\(ja\)$/)
  }
  const downloaded = p.waitForEvent('download')
  await p.getByRole('button', { name: 'Export definition' }).click()
  assert.deepEqual(JSON.parse(await readFile(await (await downloaded).path())), preset)
  assert.equal(lab.logs.length, 0)
  await p.fill('#endpoint', lab.ws + '/v1/realtime/translations?simulate=translate')
  await p.fill('#key', 'demo')
  await p.selectOption('#sample', 'en')
  await p.click('#probe')
  await p.waitForSelector('#result.good', { timeout: 19_000 })
  assert.equal(await p.innerText('#result .quote'), 'こんにちは。青い空。')
  assert.equal(lab.logs.length, 1)
  const [report] = lab.logs
  assert(report.header && report.finished)
  assert.equal(report.target, 'ja')
  assert.equal(report.first, 960)
  assert.equal(report.commits, 0)
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.reload()
  await language.waitFor()
  assert.equal(await language.inputValue(), 'ja')
  assert.deepEqual(errors, [])
  console.log(
    'Realtime Translate preset: 13 targets, localized selection, export, header, translated deltas, reload',
  )
})
await browserTest(async ({ lab, options: p, errors }) => {
  const preset = JSON.parse(await readFile('src/asr/presets/qwen-livetranslate.json'))
  const button = p.getByRole('button', { name: preset.name, exact: true })
  await button.waitFor()
  assert.equal(
    await button.evaluate((el) => el.previousElementSibling.innerText),
    'OpenAI Realtime Translate',
  )
  await button.click()
  const vad = p.locator('#param-turnDetection')
  const silence = p.locator('#param-silenceDurationMs')
  const target = p.locator('#param-targetLanguage')
  assert(await vad.isChecked())
  assert.equal(await silence.inputValue(), '1000')
  assert.equal(await target.inputValue(), 'en')
  assert.equal(await target.locator('option:enabled').count(), 60)
  await target.selectOption('yue')
  await silence.fill('750')
  await vad.uncheck()
  assert(await silence.isHidden())
  for (const locale of ['zh', 'de', 'ja', 'fr', 'en']) {
    await p.selectOption('#language', locale)
    assert.match(await target.locator('option:checked').innerText(), /\(yue\)$/)
    assert(!(await vad.isChecked()))
  }
  await vad.check()
  assert(await silence.isVisible())
  assert.equal(await silence.inputValue(), '750')
  await p.fill('#param-workspaceId', 'ws-demo')
  assert.match(await p.innerText('#destination'), /ws-demo\.cn-beijing\.maas\.aliyuncs\.com/)
  const downloaded = p.waitForEvent('download')
  await p.getByRole('button', { name: 'Export definition' }).click()
  assert.deepEqual(JSON.parse(await readFile(await (await downloaded).path())), preset)
  await p.fill('#endpoint', lab.ws + '/api-ws/v1/realtime?simulate=qwen')
  await p.fill('#key', 'demo')
  await p.selectOption('#sample', 'en')
  for (const enabled of [true, false]) {
    await vad.setChecked(enabled)
    await p.click('#probe')
    await p.waitForSelector('#result.good', { timeout: 19_000 })
    assert.equal(await p.innerText('#result .quote'), '你好。\n蓝天。')
    assert.match(await p.innerText('#calibration'), /Timing matched/)
    const report = lab.logs.at(-1)
    assert(report.header && report.finished)
    assert.equal(report.first, 3200)
    assert.equal(report.commits, 0)
    assert.deepEqual(report.session.audio.input.format, { type: 'pcm', sample_rate: 16000 })
    assert.equal(report.session.translation.language, 'yue')
    assert.deepEqual(
      report.session.audio.input.turn_detection,
      enabled ? { type: 'server_vad', silence_duration_ms: 750 } : { type: 'speaker_detection' },
    )
  }
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.reload()
  await vad.waitFor()
  assert(!(await vad.isChecked()))
  assert(await silence.isHidden())
  assert.deepEqual(errors, [])
  console.log(
    'Qwen LiveTranslate: workspace, 60 targets, VAD switch, linked translations, export and reload',
  )
})
await browserTest(async ({ lab, context, options: p, page, sw, client, id, tap, errors }) => {
  await p.selectOption('#language', 'zh')
  await p.getByRole('button', { name: /二进制模板/ }).click()
  await p.fill('#endpoint', lab.ws + '/live')
  await p.selectOption('#auth', 'header')
  await p.fill('#key', 'demo-secret')
  await p.fill('#endpoint', lab.ws + '/new')
  assert.equal(await p.inputValue('#key'), '')
  await p.fill('#endpoint', lab.ws + '/live')
  await p.fill('#key', 'demo-secret')
  const downloaded = p.waitForEvent('download')
  await p.getByRole('button', { name: '导出定义' }).click()
  exported = await readFile(await (await downloaded).path())
  assert(!exported.toString().includes('demo-secret'))
  await p.click('#edit-json')
  await p.fill('#definition', JSON.stringify({ ...binary, mode: 'request_stream' }))
  await p.getByRole('button', { name: /校验并应用/ }).click()
  await until(async () => (await p.innerText('#notice')).includes('持续输入'), 'invalid definition')
  assert(await p.isDisabled('#probe'))
  assert.equal(lab.logs.length, 0)
  await p.getByRole('button', { name: '放弃 JSON 修改' }).click()
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.fill('#label', 'v2')
  await p.click('#save')
  await p.getByText('旧版使用中').waitFor()
  await p.reload()
  await p.waitForSelector('#endpoint')
  assert.equal(await p.inputValue('#label'), 'v2')
  assert.equal(await p.inputValue('#key'), 'demo-secret')
  await p.click('#activate')
  await until(async () => (await p.innerText('#current')).includes('v2'), 'switch to saved version')
  const config = await sw.evaluate(() => chrome.storage.local.get(null))
  assert(!JSON.stringify(config).includes('demo-secret'))
  console.log('versions, export without keys, editor validation, target binding')
  await p.click('#nav-style')
  await p.fill('#style-custom', 'DejaVu Serif')
  await p.fill('#style-fallback', 'WenQuanYi Zen Hei, PingFang SC, Microsoft YaHei')
  await p.selectOption('#style-background', 'lines')
  await p.fill('#style-bgAlpha-value', '0')
  await p.check('#style-pip')
  await p.click('h1')
  const cdp = await context.newCDPSession(p)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '.preview span',
  })
  const fonts = (await cdp.send('CSS.getPlatformFontsForNode', { nodeId })).fonts
  console.log(
    'preview glyph families:',
    fonts.map((f) => f.familyName),
  )
  const style = await p
    .locator('.preview span')
    .evaluate((s) => ({ color: getComputedStyle(s).color, bg: getComputedStyle(s).backgroundColor }))
  assert.match(style.bg, /, 0\)$/)
  assert.equal(style.color, 'rgb(255, 255, 255)')
  if (await p.evaluate(() => typeof window.queryLocalFonts === 'function')) {
    const origin = 'chrome-extension://' + id
    await client.send('Browser.setPermission', {
      origin,
      permission: { name: 'local-fonts' },
      setting: 'denied',
    })
    await p.click('#local-fonts')
    await until(async () => (await p.innerText('#notice')).includes('手动填写'), 'deny local fonts')
    assert.equal(await p.inputValue('#style-custom'), 'DejaVu Serif')
    await client.send('Browser.setPermission', {
      origin,
      permission: { name: 'local-fonts' },
      setting: 'granted',
    })
    await p.click('#local-fonts')
    await p.waitForSelector('#local-fonts', { state: 'detached' })
    console.log('manual font fallback, enumerated local fonts')
  }
  await page.evaluate(() => document.querySelector('video').play())
  await tap()
  await until(() => lab.logs[0]?.frames >= 10, 'subtitle')
  const supported = await page.evaluate(() => !!window.documentPictureInPicture)
  if (supported) {
    const inspect = await context.newCDPSession(page)
    const overlay = async () =>
      JSON.stringify(await inspect.send('DOM.getDocument', { depth: -1, pierce: true }))
    await until(async () => (await overlay()).includes('字幕浮窗'), 'Chinese floating caption control')
    await p.selectOption('#language', 'en')
    await until(
      async () => (await overlay()).includes('Floating captions'),
      'localized floating caption control',
    )
    await page.bringToFront()
    await page.mouse.click(page.viewportSize().width - 54, 34)
    await until(() => context.pages().length > 2, 'PiP user gesture')
    const pip = context.pages().at(-1)
    await until(async () => (await pip.locator('body').innerText()).includes('Hello'), 'caption in PiP')
    await tap()
    await until(() => pip.isClosed(), 'close PiP with live run')
    console.log('document PiP opens with a real user gesture and closes with session')
  } else {
    console.log('Document PiP unavailable')
    await tap()
  }
  assert.deepEqual(errors, [])
})
await browserTest(async ({ lab, options: p, errors }) => {
  await p.selectOption('#language', 'zh')
  await p.fill('#key', 'old-credential')
  await p.click('#paste-workflow')
  assert(await p.locator('#workflow').evaluate((el) => el === document.activeElement))
  assert(await p.isDisabled('#apply-workflow'))
  await p.fill('#workflow', '{"bad":')
  await p.click('#apply-workflow')
  assert.match(await p.innerText('#workflow-result'), /格式不正确/)
  await p.selectOption('#language', 'en')
  assert.match(await p.innerText('#workflow-result'), /Invalid workflow JSON/)
  assert.equal(await p.inputValue('#workflow'), '{"bad":')
  await p.click('#cancel-workflow')
  assert.equal(await p.inputValue('#key'), 'old-credential')
  await p.selectOption('#language', 'zh')
  await p.click('#paste-workflow')
  await p.fill('#workflow', exported.toString())
  await p.click('#apply-workflow')
  await p.getByText('导入的草稿').waitFor()
  assert.equal(await p.inputValue('#key'), '')
  assert.equal(lab.logs.length, 0)
  assert.equal(await p.innerText('#current'), '未选用 ASR')
  await p.fill('#key', 'not-part-of-the-workflow')
  await p.click('#copy-workflow')
  await p.waitForSelector('#notice:has-text("已复制 Workflow")')
  await p.click('#nav-generate')
  assert(await p.isDisabled('#generator-api'))
  await p.click('#workflow')
  await p.keyboard.press('Control+v')
  assert.equal(await p.inputValue('#workflow'), exported.toString())
  await p.click('#apply-workflow')
  await p.getByText('导入的草稿').waitFor()
  assert.equal(await p.inputValue('#key'), '')
  await p.click('#nav-generate')
  await p.fill('#workflow', JSON.stringify({ ...binary, mode: 'async_poll' }))
  await p.click('#apply-workflow')
  assert.match(await p.innerText('#workflow-result'), /持续输入/)
  await p.click('#clear-workflow')
  assert(await p.isHidden('#workflow-result'))
  await p.fill('#material', exported.toString())
  await p.click('#generate')
  await p.getByText('导入的草稿').waitFor()
  await p.click('#nav-generate')
  const spec = { ...binary, endpoint: lab.ws + '/live', name: 'Pasted binary' }
  const wrapped = '```json\n' + JSON.stringify({ status: 'ready', spec }) + '\n```'
  await p.fill('#workflow', wrapped)
  await p.click('#nav-providers')
  await p.click('#nav-generate')
  assert.equal(await p.inputValue('#workflow'), wrapped)
  await p.click('#apply-workflow')
  await p.waitForSelector('#endpoint')
  assert.equal(await p.inputValue('#endpoint'), spec.endpoint)
  assert.equal(await p.inputValue('#param-model'), 'streaming')
  assert.equal(lab.activity.texts.length, 0)
  assert.equal(lab.logs.length, 0)
  assert.equal(await p.innerText('#current'), '未选用 ASR')
  await p.selectOption('#sample', 'en')
  await p.click('#probe')
  await p.waitForSelector('#result.good', { timeout: 19_000 })
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.reload()
  await p.waitForSelector('#endpoint')
  assert.equal(await p.inputValue('#label'), spec.name)
  assert.equal(lab.activity.texts.length, 0)
  assert.equal(lab.logs.length, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Local Workflow paste on both tabs, clipboard without secrets, no text API, explicit ASR test and save',
  )
})

await browserTest(async ({ lab, options: p, errors }) => {
  await p.selectOption('#language', 'zh')
  await p.fill('#key', 'current-model-key')
  const original = await p.inputValue('#endpoint')
  await p.click('#edit-json')
  const edit = JSON.parse(await p.inputValue('#definition'))
  edit.endpoint = lab.ws + '/v1/realtime'
  const raw = JSON.stringify(edit)
  await p.fill('#definition', raw)
  await p.click('#copy-workflow')
  await p.waitForSelector('#notice:has-text("已复制 Workflow")')
  await p.getByRole('button', { name: '放弃 JSON 修改' }).click()
  assert.equal(await p.inputValue('#endpoint'), original)
  assert.equal(await p.inputValue('#key'), 'current-model-key')
  await p.click('#edit-json')
  await p.fill('#definition', raw + ',')
  await p.click('#nav-style')
  await p.click('#nav-providers')
  assert.equal(await p.inputValue('#definition'), raw + ',')
  await p.fill('#definition', raw)
  await p.getByRole('button', { name: /校验并应用/ }).click()
  assert.equal(await p.inputValue('#endpoint'), edit.endpoint)
  assert.equal(await p.inputValue('#key'), '')
  assert.equal(lab.logs.length, 0)
  assert.deepEqual(errors, [])
  console.log('Protocol editor: tab retention, side-effect-free copying, explicit apply and discard')

  const spec = {
    ...binary,
    endpoint: lab.ws + '/live',
    auth: { kind: 'header' },
    params: [
      ...binary.params,
      { id: 'outer', label: 'Outer', type: 'boolean', required: true },
      {
        id: 'inner',
        label: 'Inner',
        type: 'boolean',
        default: true,
        when: { id: 'outer', equals: true },
      },
      { id: 'leaf', label: 'Leaf', type: 'text', required: true, when: { id: 'inner', equals: true } },
    ],
  }
  await p.click('#paste-workflow')
  await p.fill('#workflow', JSON.stringify(spec))
  await p.click('#apply-workflow')
  assert.equal(await p.inputValue('#auth-name'), 'Authorization')
  assert.equal(await p.inputValue('#auth-prefix'), 'Bearer ')
  await p.fill('#auth-name', 'X-Api-Key')
  assert.equal(await p.inputValue('#auth-prefix'), '')
  await p.fill('#auth-name', 'Authorization')
  assert.equal(await p.inputValue('#auth-prefix'), 'Bearer ')
  await p.fill('#key', 'demo-credential')
  await p.check('#param-outer')
  assert(await p.isVisible('#param-leaf'))
  await p.uncheck('#param-outer')
  assert(await p.isHidden('#param-inner'))
  assert(await p.isHidden('#param-leaf'))
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  const badge = p.locator('.provider-meta small')
  assert.equal(await badge.innerText(), '未测试')
  await p.selectOption('#sample', 'en')
  await p.click('#probe')
  await p.waitForSelector('#result.good', { timeout: 19_000 })
  await until(async () => (await badge.innerText()) === '测试通过', 'saved test badge updated in place')
  await p.selectOption('#sample', 'zh')
  assert.equal(await p.innerText('#result'), '')
  await p.reload()
  await p.waitForSelector('#sample')
  assert.equal(await p.inputValue('#sample'), 'en')
  assert.match(await p.innerText('#result'), /上次测试通过/)
  assert.deepEqual(errors, [])
  console.log('Header defaults, nested visibility, stored test badge and matching sample')
})
