import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { browserTest } from './harness.mjs'

const languages = ['en', 'zh', 'de', 'ja', 'fr']
const tabs = ['providers', 'generate', 'text', 'style', 'network']
const labels = {
  en: ['ASR engines', 'Generate Provider', 'Text API', 'Caption style', 'Audio & network'],
  zh: ['ASR 引擎', '生成 Provider', '文本 API', '字幕样式', '音频与网络'],
  de: ['ASR-Engines', 'Provider erstellen', 'Text-API', 'Untertitelstil', 'Audio & Netzwerk'],
  ja: ['ASR エンジン', 'Provider を生成', 'テキスト API', '字幕スタイル', '音声とネットワーク'],
  fr: ['Moteurs ASR', 'Créer un Provider', 'API de texte', 'Sous-titres', 'Audio et réseau'],
}
const gateway = 'text-gateway.test'
async function checkTooltip(page, selector, expected) {
  const target = page.locator(selector)
  await target.hover()
  assert.equal(await target.getAttribute('title'), null)
  assert.match(await page.innerText('.overflow-tooltip:popover-open'), expected)
  await page.mouse.move(0, 0)
  assert.equal(await page.locator('.overflow-tooltip:popover-open').count(), 0)
}
await browserTest(
  async ({ options: p, lab, errors }) => {
    await p.waitForSelector('#endpoint')
    assert.equal(await p.inputValue('#language'), 'en')
    assert.equal(await p.innerText('.language .field-title'), 'Language')
    assert.deepEqual(
      await p.locator('#language option').evaluateAll((os) => os.map((o) => o.value)),
      languages,
    )
    assert(
      await p.evaluate(
        () =>
          document.querySelector('#language').getBoundingClientRect().bottom <
          document.querySelector('#nav-providers').getBoundingClientRect().top,
      ),
    )
    await p.fill('#key', 'unsaved')
    await checkTooltip(p, '.brand-mark', /^ASR Subtitle · v/)
    await checkTooltip(p, '#theme', /^System · Switch theme$/)
    await checkTooltip(p, '.key .visibility', /^Show$/)
    await p.click('.key .visibility')
    await checkTooltip(p, '.key .visibility', /^Hide$/)
    await p.click('.key .visibility')
    const model = await p.inputValue('#param-model')
    const theme = () => p.locator('html').getAttribute('data-theme')
    const isDark = () =>
      p.evaluate(() => getComputedStyle(document.documentElement).colorScheme === 'dark')
    assert.equal(await theme(), 'system')
    await p.emulateMedia({ colorScheme: 'dark' })
    await p.waitForFunction(() => document.documentElement.classList.contains('dark'))
    await p.click('#theme')
    assert.equal(await theme(), 'light')
    assert.equal(await isDark(), false)
    await p.click('#theme')
    await p.emulateMedia({ colorScheme: 'light' })
    assert.equal(await isDark(), true)
    assert.equal(await theme(), 'dark')
    assert.equal(await p.inputValue('#key'), 'unsaved')
    for (const lang of languages) {
      await p.selectOption('#language', lang)
      assert.deepEqual(await p.locator('nav button span').allTextContents(), labels[lang])
      assert.equal(await p.inputValue('#key'), 'unsaved')
      assert.equal(await p.inputValue('#param-model'), model)
      assert.equal(await p.innerText('h1'), labels[lang][0])
    }
    await p.waitForFunction(
      async () => (await chrome.storage.local.get('config')).config?.language === 'fr',
    )
    await p.reload()
    assert.equal(await p.inputValue('#language'), 'fr')
    assert.equal(await theme(), 'dark')
    assert.equal(await isDark(), true)
    await p.click('#theme')
    assert.equal(await theme(), 'system')
    assert.equal(await isDark(), false)
    assert.equal(await p.evaluate(() => chrome.action.getTitle({})), 'Activer les sous-titres')
    await p.selectOption('#language', 'en')
    const layout = () =>
      p.evaluate(() =>
        ['.brand', '#nav-providers', 'header', '#body'].map((s) => {
          const { x, y, width } = document.querySelector(s).getBoundingClientRect()
          return [x, y, width]
        }),
      )
    for (const width of [1920, 1280, 820, 390]) {
      await p.setViewportSize({ width, height: 800 })
      await p.click('#nav-providers')
      const fixed = await layout()
      for (const [i, tab] of tabs.entries()) {
        await p.click('#nav-' + tab)
        await p.waitForSelector('#body > :first-child')
        assert.equal(await p.innerText('h1'), labels.en[i])
        assert.deepEqual(await layout(), fixed, tab + ' at ' + width)
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
          tab + ' overflow at ' + width,
        )
        if (tab === 'providers' && width >= 1280) {
          const [connections, form, test] = await p
            .locator('.engine-layout > .card')
            .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect()))
          assert(connections.right < form.left && form.right < test.left)
          assert.equal(connections.top, test.top)
        }
        if (tab === 'style') {
          for (const key of ['weight', 'leading']) {
            assert.equal(
              await p.inputValue('#style-' + key),
              await p.inputValue('#style-' + key + '-value'),
            )
          }
        }
        if (tab === 'generate') {
          const [generator, draft] = await p
            .locator('.generator-layout > .card')
            .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect()))
          if (width > 1130) {
            assert(generator.right < draft.left)
            assert.equal(generator.top, draft.top)
            assert.equal(generator.height, draft.height)
          } else assert(generator.bottom < draft.top)
          assert.equal(await p.isVisible('#jump-workflow'), width <= 1130)
          if (width <= 1130) {
            await p.click('#jump-workflow')
            assert(await p.locator('#workflow').evaluate((el) => el === document.activeElement))
          }
        }
        if (width > 790 && tab === 'style') {
          await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
          assert.deepEqual((await layout()).slice(0, 3), fixed.slice(0, 3))
        }
      }
    }
    console.log(
      'Language: five locales, English by default, reload and draft retention; stable tab positions at four widths',
    )

    await p.setViewportSize({ width: 1440, height: 900 })
    await p.click('#nav-text')
    const selectedName = () => p.locator('#text-preset option:checked').textContent()
    const defaultName = 'Custom · OpenAI-compatible Chat Completions'
    assert.equal(await selectedName(), defaultName)
    const names = await p.locator('#text-preset option').allTextContents()
    assert.equal(new Set(names).size, 25)
    assert(names.includes('Alibaba Cloud Qwen · Multimodal generation'))
    assert(names.includes('Moonshot Kimi · Responses'))
    assert(names.includes('Tencent Cloud TokenHub · Chat Completions'))
    for (const lang of languages) {
      await p.selectOption('#language', lang)
      assert.equal(await p.inputValue('#text-label'), await selectedName())
      const choices = await p.locator('#text-preset option').allTextContents()
      assert.equal(new Set(choices).size, 25)
      assert(choices.every((label) => label.includes(' · ')))
    }
    await p.fill('#text-label', 'My custom name')
    await p.selectOption('#language', 'en')
    await p.selectOption('#text-preset', 'openai-chat')
    assert.equal(await p.inputValue('#text-label'), 'My custom name')
    await p.click('#new-text')
    await p.click('#text-preset')
    if (await p.evaluate(() => CSS.supports('appearance', 'base-select'))) {
      assert(
        await p.evaluate(() => {
          const s = document.querySelector('#text-preset')
          return (
            s.matches(':open') &&
            getComputedStyle(s, '::picker(select)').borderRadius === '12px' &&
            getComputedStyle(s.selectedOptions[0]).color ===
              getComputedStyle(document.querySelector('.section-icon')).color &&
            getComputedStyle(s.selectedOptions[0]).backgroundColor ===
              getComputedStyle(document.querySelector('.section-icon')).backgroundColor &&
            getComputedStyle(document.querySelector('#nav-text')).backgroundColor ===
              getComputedStyle(document.querySelector('#save-text')).backgroundColor
          )
        }),
      )
    }
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    assert.equal(await p.inputValue('#text-preset'), 'openai-responses')
    assert.equal(await p.inputValue('#text-label'), 'OpenAI · Responses')
    const base = lab.base.replace('127.0.0.1', gateway) + '/text-fixture/v1'
    await p.fill('#text-url', base)
    await p.fill('#text-model', 'test-model')
    await p.fill('#key', 'test-model-key')
    await p.click('#text-options summary')
    await p.fill('#text-headers', '{"X-Custom-Key":{"$credential":"tenant"}}')
    await p.fill('#text-key-tenant', 'test-aux')
    await p.selectOption('#language', 'zh')
    assert.equal(await p.inputValue('#key'), 'test-model-key')
    assert.equal(await p.inputValue('#text-key-tenant'), 'test-aux')
    assert.equal(await p.innerText('#resolved-endpoint'), base + '/responses')
    assert(await p.isVisible('.http-hint'))
    await p.click('#test-text')
    await p.waitForSelector('#text-result.good')
    await p.click('#save-text')
    await p.waitForSelector('.connection .in-use')
    assert.equal(lab.activity.texts.length, 1)
    assert.equal(await p.innerText('.connection > span'), 'OpenAI · Responses')
    await checkTooltip(p, '.connection small:first-of-type', /^test-model$/)
    await p.click('#nav-generate')
    await checkTooltip(p, '.realtime', /^只接受同一会话/)
    const spec = JSON.parse(await readFile('src/asr/presets/binary.json'))
    spec.endpoint = lab.ws + '/live'
    spec.auth = { kind: 'header', name: 'Authorization', prefix: 'Bearer ' }
    spec.events.push(
      { path: 'type', equals: 'span', kind: 'speech', id: 'input', startMs: 'position' },
      { path: 'type', equals: 'mapping', kind: 'link', id: 'sentence_id', sourceId: 'input' },
    )
    lab.answers.push('invalid JSON', JSON.stringify({ status: 'ready', spec }))
    const documentation =
      'Authorization: Bearer <API_KEY>\n' +
      'const headers = { "Authorization": "Bearer " + process.env.API_KEY };\n' +
      'WebSocket audio example.\n'.repeat(4000) +
      spec.endpoint +
      '?output_language=ja&token=TOKEN\nstreaming audio, partial and final events for each turn. ' +
      'span gives the position in ms of speech onset for input. mapping links sentence_id to input.'
    const request = '实时识别语音。\n'.repeat(1000) + '使用 Authorization: Bearer $API_KEY\n'
    const paste = async (selector, value) => {
      await p.click(selector)
      await p.evaluate((text) => navigator.clipboard.writeText(text), value)
      await p.keyboard.press('Control+a')
      await p.keyboard.press('Control+v')
      assert.equal(await p.inputValue(selector), value)
    }
    await paste('#material', documentation)
    await paste('#requirement', request)
    await p.click('#generate')
    await p.waitForSelector('#endpoint')
    assert.equal(await p.inputValue('#endpoint'), spec.endpoint)
    assert.equal(await p.inputValue('#auth-name'), 'Authorization')
    assert.equal(await p.inputValue('#auth-prefix'), 'Bearer ')
    await p.waitForSelector('#calibration [data-sync="linked_item"]')
    assert.equal(lab.activity.texts.length, 3)
    const [generation, repair] = lab.activity.texts.slice(1).map((entry) => entry.body)
    assert.equal(repair.instructions, generation.instructions)
    assert.match(generation.instructions, /原文.*译文/)
    assert.match(generation.instructions, /events.*触发条件.*默认值.*init/)
    for (const mode of [
      'direct_timestamp',
      'linked_item',
      'turn_based',
      'frame_timeline',
      'calibrated_offset',
    ])
      assert.ok(generation.instructions.includes(mode))
    assert.doesNotMatch(
      generation.instructions,
      /gpt-realtime-translate|session\.(input|output)_transcript/,
    )
    const first = JSON.parse(generation.input)
    const retry = JSON.parse(repair.input)
    assert.deepEqual(first, { documentation, request })
    assert(retry.repair)
    assert.deepEqual(retry, { ...first, repair: retry.repair })
    const draft = () => p.evaluate(async () => (await chrome.storage.local.get('config')).config.draft)
    const saved = await draft()
    await p.click('#nav-generate')
    await p.click('#load-workflow')
    assert.deepEqual(JSON.parse(await p.inputValue('#workflow')), { ...spec, sync: 'linked_item' })
    const pasted = { ...spec, name: 'Other workflow', init: { text: '字'.repeat(140_000) } }
    await paste('#workflow', JSON.stringify(pasted))
    await p.click('#apply-workflow')
    await p.waitForSelector('#endpoint')
    assert.equal(await p.inputValue('#label'), pasted.name)
    await p.click('#edit-json')
    assert.deepEqual(JSON.parse(await p.inputValue('#definition')), pasted)
    assert.deepEqual(await draft(), saved)
    assert.equal(lab.activity.texts.length, 3)
    assert.equal(lab.logs.length, 0)
    console.log(
      'Responses received unmodified documentation and request on both generation and repair:',
      documentation.length,
      request.length,
      'characters; pasted Workflow:',
      JSON.stringify(pasted).length,
    )
    for (const request of lab.activity.texts) {
      assert.equal(request.path, '/text-fixture/v1/responses')
      assert.deepEqual(request.auth, ['authorization'])
      assert(request.extra)
    }
    assert.deepEqual(errors, [])
    console.log(
      'Full preset names, picker keyboard navigation and authenticated HTTP gateway: test, save and generate',
    )

    // Force the feature-detected fallback for browsers without customizable select.
    await p.addInitScript(() => {
      const supports = CSS.supports.bind(CSS)
      CSS.supports = (...args) =>
        args.join(' ') === 'appearance base-select' ? false : supports(...args)
    })
    await p.reload()
    await p.click('#language')
    await p.waitForSelector('.picker-list:popover-open')
    await p.keyboard.press('Home')
    await p.keyboard.press('Enter')
    assert.equal(await p.inputValue('#language'), 'en')
    await p.click('#nav-text')
    await p.click('#new-text')
    await p.click('#text-preset')
    const option = p.locator('.picker-list option[value="openai-responses"]')
    const rect = await option.boundingBox()
    await p.mouse.click(rect.x + 10, rect.y + 10)
    assert.equal(await p.inputValue('#text-preset'), 'openai-responses')
    assert.equal(await p.locator('.picker-list').count(), 0)
    assert.deepEqual(errors, [])
    console.log('Fallback picker: mouse selection, keyboard selection and cleanup')
  },
  {
    // Exercise a non-localhost URL without sending traffic to an external service.
    origins: ['http://' + gateway + '/*'],
    extraArgs: ['--host-resolver-rules=MAP ' + gateway + ' 127.0.0.1', '--no-proxy-server'],
  },
)

const host = 'workspace-with-a-long-name.example.test'
await browserTest(
  async ({ options: p, errors }) => {
    const name = 'Qwen 3.8 LiveTranslate Flash Realtime'
    const preset = p.getByRole('button', { name, exact: true })
    const tip = p.locator('.overflow-tooltip:popover-open')
    await preset.hover()
    assert.equal(await tip.innerText(), name)
    assert.equal(await tip.getAttribute('data-placement'), 'right')
    await preset.click()
    assert.equal(await tip.count(), 0)
    await p.fill('#param-workspaceId', 'demo')
    await p.fill('#endpoint', 'wss://' + host + '/live')
    await p.fill('#key', 'demo')
    await p.click('#activate')
    const card = p.locator('.provider-item')
    await checkTooltip(p, '#current', /^Qwen 3.8 LiveTranslate Flash Realtime$/)
    await checkTooltip(p, '.probe-saved', /Charges may apply/)
    for (const [selector, text] of [
      ['strong', name],
      ['small', host],
    ]) {
      const label = card.locator(selector)
      await label.hover()
      assert(
        await label.evaluate(
          (el) =>
            el.scrollWidth > el.clientWidth &&
            getComputedStyle(el).textOverflow === 'ellipsis' &&
            el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)),
        ),
      )
      assert.equal(await tip.innerText(), text)
    }
    await p.mouse.move(0, 0)
    assert.equal(await tip.count(), 0)
    await p.locator('.probe-saved').focus()
    await p.keyboard.press('Shift+Tab')
    assert.equal(await tip.innerText(), name)
    await p.keyboard.press('Escape')
    assert.equal(await tip.count(), 0)

    await p.emulateMedia({ colorScheme: 'dark' })
    await p.setViewportSize({ width: 390, height: 800 })
    await preset.hover()
    assert.equal(await tip.innerText(), name)
    assert.match(await tip.getAttribute('data-placement'), /top|bottom/)
    const rect = await tip.boundingBox()
    assert(rect.x >= 0 && rect.x + rect.width <= 390 && rect.y >= 0 && rect.y + rect.height <= 800)
    await p.getByRole('button', { name: 'OpenAI Realtime', exact: true }).hover()
    assert.equal(await tip.count(), 0)
    assert.deepEqual(errors, [])
    console.log('Single-line ASR labels, hover and keyboard tooltips, narrow viewport placement')
  },
  { origins: ['https://' + host + '/*', 'wss://' + host + '/*'] },
)
