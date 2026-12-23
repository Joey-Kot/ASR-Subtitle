import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { browserTest } from './harness.mjs'
import { setTimeout as wait } from 'node:timers/promises'

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return
    await wait(50)
  }
  throw new Error('Timed out waiting for text settings')
}

await browserTest(async ({ lab, options: p, errors }) => {
  await p.selectOption('#language', 'zh')
  const cfg = () => p.evaluate(async () => (await chrome.storage.local.get('config')).config)
  const waitCount = (count) => until(async () => (await cfg())?.texts.length === count)
  const choose = (id) => p.selectOption('#text-preset', id)
  const url = () => p.innerText('#resolved-endpoint')
  await p.click('#nav-text')
  const ids = await p.locator('#text-preset option').evaluateAll((list) => list.map((o) => o.value))
  assert.equal(new Set(ids).size, 25)
  assert.equal(await p.inputValue('#text-preset'), 'openai-compatible')
  await choose('openai-responses')
  assert.equal(await url(), 'https://api.openai.com/v1/responses')
  await choose('vertex')
  await p.waitForSelector('#vertex-fields')
  await p.fill('#text-model', 'model-x')
  await p.fill('#text-project', 'demo')
  await p.fill('#text-location', 'us-central1')
  await p.fill('#text-url', lab.base + '/text-fixture')
  await p.click('#text-options > summary')
  await p.check('#stream')
  assert.equal(
    await url(),
    lab.base +
      '/text-fixture/v1/projects/demo/locations/us-central1/publishers/google/models/model-x:streamGenerateContent?alt=sse',
  )
  // Each protocol goes through the extension's actual permission, preview,
  // test request and response parser. No vendor credentials or hosts.
  for (const id of ids) {
    await choose(id)
    if (id !== 'vertex') assert(await p.isHidden('#vertex-fields'))
    if (id.startsWith('dashscope-'))
      assert((await p.isDisabled('#stream')) && (await p.isChecked('#stream')))
    assert.equal(await p.inputValue('#key'), '')
    await p.fill('#key', 'test-model-key')
    const preview = await url()
    assert(preview.startsWith(lab.base + '/text-fixture/'), id + ': ' + preview)
    await p.click('#test-text')
    await p.waitForSelector('#text-result:is(.good,.error)')
    assert.match(await p.innerText('#text-result'), /通过/, id)
    assert.equal(lab.base + lab.activity.texts.at(-1).path, preview, id)
  }
  assert.equal(lab.activity.texts.length, 25)
  console.log('25 text presets: browser preview, local HTTP route, per-protocol JSON probe')

  await choose('anthropic')
  await p.fill('#text-label', '本地 Messages')
  await p.fill('#text-headers', '{"X-Custom-Key":{"$credential":"tenant"},"X-Tenant":"app"}')
  await p.fill('#extra', '{"max_tokens":1024,"metadata":{"count":0}}')
  await p.fill('#key', 'test-model-key')
  await p.fill('#text-key-tenant', 'test-aux')
  await p.click('#test-text')
  await p.waitForSelector('#text-result.good')
  await p.click('#save-text')
  await waitCount(1)
  await p.waitForSelector('.connection .in-use')
  assert.equal(
    lab.activity.texts.length,
    26,
    'saving a successfully tested snapshot must not bill twice',
  )
  assert(lab.activity.texts.at(-1).extra)
  assert.equal(lab.activity.texts.at(-1).body.max_tokens, 1024)
  const config = await cfg()
  assert.equal(config.texts[0].verified, true)
  assert.equal(config.textId, config.texts[0].id)
  assert(!/test-model-key|test-aux/.test(JSON.stringify(config)))
  await p.reload()
  await p.click('#nav-text')
  await p.waitForSelector('#text-key-tenant')
  assert.equal(await p.inputValue('#text-preset'), 'anthropic')
  assert.equal(await p.inputValue('#text-key-tenant'), '')
  assert.equal(await p.inputValue('#key'), '')
  assert.match(await p.getAttribute('#text-key-tenant', 'placeholder'), /留空沿用/)
  await p.click('#test-text')
  await p.waitForSelector('#text-result.good')
  assert(lab.activity.texts.at(-1).extra)
  await p.click('#text-options > summary')
  const count = lab.activity.texts.length
  await p.fill('#text-headers', '{"x-custom-key":{"$credential":"tenant"},"X-Tenant":"updated"}')
  assert.match(await p.getAttribute('#text-key-tenant', 'placeholder'), /留空沿用/)
  await p.fill('#text-headers', '{"X-Tenant":{"$credential":"tenant"}}')
  assert.doesNotMatch(await p.getAttribute('#text-key-tenant', 'placeholder'), /留空沿用/)
  assert.match(await p.getAttribute('#key', 'placeholder'), /留空沿用/)
  await p.click('#test-text')
  await p.waitForSelector('#text-result.error')
  assert.equal(lab.activity.texts.length, count, 'no request with an old key under a new header')
  await p.fill('#text-key-tenant', 'test-aux')
  await p.fill('#text-headers', '{"X-Custom-Key":{"$credential":"tenant"}}')
  assert.equal(await p.inputValue('#text-key-tenant'), '')
  await p.fill('#text-path', '/v1/other')
  assert.equal(await p.inputValue('#key'), '')
  assert.equal(await p.inputValue('#text-key-tenant'), '')
  assert.doesNotMatch(await p.getAttribute('#key', 'placeholder'), /留空沿用/)
  await p.click('#test-text')
  await p.waitForSelector('#text-result.error')
  assert.match(await p.innerText('#text-result'), /请填写凭据/)
  await p.click('#new-text')
  await choose('openai-responses')
  await p.fill('#text-model', 'test-response')
  await p.fill('#text-url', lab.base + '/text-fixture')
  await p.fill('#key', 'test-model-key')
  lab.answers.push('not JSON')
  await p.click('#save-text')
  await waitCount(2)
  await p.waitForSelector('.connection .error')
  const failed = await cfg()
  assert.equal(failed.textId, config.textId)
  assert.equal(failed.texts[1].verified, false)
  await p.click('#nav-generate')
  assert.equal(await p.locator('#generator-api option').count(), 1)
  const spec = JSON.parse(await readFile('src/asr/presets/binary.json'))
  spec.endpoint = lab.ws + '/live'
  lab.answers.push(JSON.stringify({ status: 'needs_more_information', detail: 'Missing event' }))
  await p.fill(
    '#material',
    spec.endpoint + ' ready 后连续输入音频，支持 partial 与 final，继续第二句并在最后发 finish。',
  )
  await p.click('#generate')
  await p.waitForSelector('#generation-result.error')
  assert.match(await p.innerText('#generation-result'), /Missing event/)
  assert.doesNotMatch(await p.innerText('#generation-result'), /正在/)
  lab.answers.push(JSON.stringify({ status: 'ready', spec }))
  await p.click('#generate')
  await p.waitForSelector('#endpoint')
  assert.equal(await p.inputValue('#endpoint'), spec.endpoint)
  const actual = lab.activity.texts.at(-1)
  assert(actual.extra)
  assert.equal(actual.tenant, 'app')
  assert.equal(actual.version, '2023-06-01')
  assert.equal(actual.body.max_tokens, 1024)
  assert(!JSON.stringify(actual.body).includes('test-aux'))
  await p.click('#nav-text')
  await p.click('.connection:has(.error)')
  await p.click('#test-text')
  await p.waitForSelector('#text-result.good')
  await p.waitForSelector('.connection .error', { state: 'detached' })
  await p.click('#save-text')
  await until(async () => (await cfg()).textId === failed.texts[1].id)
  await p.waitForSelector('.connection[aria-pressed=true] .in-use')
  p.once('dialog', (dialog) => dialog.accept())
  await p.click('#delete-text')
  await waitCount(1)
  assert.equal((await cfg()).textId, config.textId)
  assert.deepEqual(errors, [])
  console.log(
    'Multiple text credentials, revision, failed verification, retest, generation and fallback',
  )
})

// Upgrade a saved 0.1.1 connection in place. A gateway prefix previously
// gained /chat/completions (no implicit version) and the vault used the base.
await browserTest(async ({ lab, options: p, errors }) => {
  const base = lab.base + '/text-fixture'
  await p.waitForSelector('#nav-text')
  await p.evaluate(async (endpoint) => {
    const row = {
      id: 'old-text',
      revision: 3,
      endpoint,
      label: 'Legacy',
      model: 'old-model',
      remember: true,
      stream: false,
      header: 'Authorization',
      prefix: 'Bearer ',
      extra: { temperature: 0 },
    }
    const u = new URL(endpoint)
    const target = JSON.stringify(['text', u.origin, u.pathname, u.search, row.header, row.prefix])
    await chrome.storage.local.set({
      config: { version: 1, texts: [row], textId: row.id },
      'text:old-text:3': { key: 'test-model-key', target },
    })
  }, base)
  await p.reload()
  await p.click('#nav-text')
  await p.waitForSelector('#text-preset')
  assert.equal(await p.inputValue('#text-preset'), 'openai-compatible')
  assert.equal(await p.innerText('#resolved-endpoint'), base + '/chat/completions')
  assert.equal(await p.inputValue('#language'), 'en')
  assert.match(await p.getAttribute('#key', 'placeholder'), /Leave blank/)
  await p.click('#save-text')
  await until(() =>
    p.evaluate(async () => {
      const saved = await chrome.storage.local.get(['config', 'text:old-text:3'])
      return saved.config.texts[0].revision === 4 && !saved['text:old-text:3']
    }),
  )
  assert.deepEqual(lab.activity.texts.at(-1).auth, ['authorization'])
  assert.equal(lab.activity.texts.at(-1).path, '/text-fixture/chat/completions')
  assert.equal(lab.activity.texts.at(-1).body.temperature, 0)
  const saved = await p.evaluate(async () => {
    const s = await chrome.storage.local.get(['config', 'text:old-text:3', 'text:old-text:4'])
    return { current: s.config.textId, prior: !!s['text:old-text:3'], newKey: !!s['text:old-text:4'] }
  })
  assert.deepEqual(saved, { current: 'old-text', prior: false, newKey: true })
  assert.deepEqual(errors, [])
  console.log('0.1.1 upgrade: same host, legacy prefix, auth, extra parameters and new revision')
})
