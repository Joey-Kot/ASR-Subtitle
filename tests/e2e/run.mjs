import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { browserTest } from './harness.mjs'

async function until(ok, description, ms = 8000) {
  const end = Date.now() + ms
  do {
    if (await ok()) return
    await wait(85)
  } while (Date.now() < end)
  throw Error('Timeout: ' + description)
}
const binary = JSON.parse(await readFile('src/asr/presets/binary.json'))
await browserTest(async ({ lab, context, page, options: p, sw, tap, status, errors }) => {
  const cdp = await context.newCDPSession(page)
  async function dom() {
    return JSON.stringify((await cdp.send('DOM.getDocument', { depth: -1, pierce: true })).root)
  }
  const cfg = () => p.evaluate(async () => (await chrome.storage.local.get('config')).config)
  const badge = async (text) => (await status()).badges.some(([, name]) => name === text)
  const idle = () =>
    until(async () => {
      const s = await status()
      return !s.tabs.some((t) => t.status === 'active') && !s.off && !lab.peers.size
    }, 'close audio and offscreen')
  const probe = async (pass = true) => {
    await p.selectOption('#sample', 'en')
    await p.click('#probe')
    await p.waitForSelector('#result:is(.good,.error)', { timeout: 19000 })
    const result = await p.innerText('#result')
    console.log('probe:', result.replaceAll('\n', ' '))
    assert.equal(result.includes('Real-time transcription passed'), pass)
    if (pass) {
      assert.match(result, /First text/)
      assert.match(result, /Blue sky/)
    } else assert.match(result, /only after input ended/)
  }
  try {
    await p.waitForSelector('#endpoint')
    await tap()
    await until(() => badge('!'), 'not configured')
    assert.equal((await status()).tabs.length, 0)
    assert.equal(lab.logs.length, 0)
    console.log('E01 unconfigured')
    await p.bringToFront()
    await p.fill('#endpoint', lab.ws + '/v1/realtime?intent=transcription')
    await p.fill('#key', 'demo')
    await probe()
    const calibration = parseInt(await p.innerText('.calibration-value'), 10)
    assert(calibration < 0)
    assert.match(await p.innerText('#calibration'), /when you select this connection/)
    assert.equal(lab.logs[0].protocol, true)
    assert.equal(lab.logs[0].first, 960)
    assert(lab.logs[0].commits >= 2)
    assert.equal((await status()).tabs.length, 0)
    await p.click('#activate')
    await p.waitForSelector('#current.active')
    assert.equal((await cfg()).selected.revision, 1)
    assert.equal((await cfg()).playback.offsetMs, calibration)
    assert(!JSON.stringify(await cfg()).includes('demo'))
    await page.evaluate(() => document.querySelector('video').play())
    await tap()
    await until(async () => (await dom()).includes('Hello world.'), 'live subtitle')
    assert(await badge('CC'))
    assert(lab.logs.at(-1).nonzero > 0)
    await page.click('#fs')
    await until(() => page.evaluate(() => !!document.fullscreenElement), 'fullscreen')
    await until(async () => (await dom()).includes('Hello world.'), 'fullscreen text')
    await page.evaluate(() => document.exitFullscreen())
    await p.bringToFront()
    await p.click('#nav-style')
    await p.fill('#style-size-value', '37')
    await p.selectOption('#style-background', 'lines')
    await p.fill('#style-custom', 'Arial')
    await until(async () => (await cfg()).style.size === 37, 'persist style')
    await page.bringToFront()
    await until(async () => (await dom()).includes('font-size: 37px'), 'live style')
    assert.equal(lab.logs.length, 2)
    await p.bringToFront()
    await p.click('#nav-providers')
    await p.click('#probe')
    await until(() => lab.peers.size === 2, 'live + test')
    await p.click('#probe')
    await until(() => lab.peers.size === 1, 'cancel one test')
    assert.equal((await cfg()).playback.offsetMs, calibration)
    assert(await badge('CC'))
    await tap()
    await idle()
    assert(!(await dom()).includes('Hello world.'))
    console.log('E02,E11,E12,E13,E16 action, frames, shadow text, fullscreen, live style, cancellation')
    await p.bringToFront()
    await p.click('#nav-generate')
    await p.fill('#material', '仅支持上传音频文件后 SSE 返回')
    await p.click('#generate')
    assert.match(await p.innerText('#generation-result'), /rejected/)
    await p.click('#nav-text')
    await p.fill('#text-url', lab.base)
    await p.fill('#text-model', 'local-model')
    await p.fill('#key', 'text-secret')
    await p.click('#text-options > summary')
    await p.check('#stream')
    await p.click('#test-text')
    await p.waitForSelector('#text-result.good')
    await p.click('#save-text')
    await until(async () => (await cfg()).texts.length === 1, 'text profile')
    await p.click('#nav-generate')
    const spec = { ...binary, endpoint: lab.ws + '/live', name: 'Test binary' }
    lab.answers.push(JSON.stringify({ status: 'ready', spec }))
    await p.fill(
      '#material',
      spec.endpoint +
        ' 连接后发送 start，ready 后连续发送 PCM，每句话都有 partial 与 final，持续输入，结束时发 finish。',
    )
    await p.click('#generate')
    await p.waitForSelector('#endpoint')
    assert.equal(await p.inputValue('#endpoint'), spec.endpoint)
    assert.equal((await cfg()).selected.revision, 1)
    await p.selectOption('#auth', 'header')
    await p.fill('#key', 'demo')
    await probe()
    assert.equal(lab.logs.at(-1).header, true)
    assert.equal(lab.logs.at(-1).first, 1280)
    assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length, 0)
    await p.click('#activate')
    await until(async () => (await cfg()).selected.label === 'Test binary', 'select generated')
    await p.click('#nav-text')
    p.once('dialog', (d) => d.accept())
    await p.click('#delete-text')
    await until(async () => (await cfg()).texts.length === 0, 'delete text')
    await p.click('#nav-providers')
    await tap()
    await until(
      () => lab.logs.at(-1).header && lab.logs.at(-1).frames > 10 && !lab.logs.at(-1).closed,
      'binary live',
    )
    const b = await context.newPage()
    await b.goto(lab.base + '/other')
    await b.evaluate(() => document.querySelector('video').play())
    assert.equal(lab.peers.size, 1)
    const old = lab.logs.at(-1)
    await tap(b)
    await until(() => old.closed && lab.logs.at(-1).frames > 4 && !lab.logs.at(-1).closed, 'take over')
    assert.equal((await status()).tabs.filter((t) => t.status === 'active').length, 1)
    await b.reload()
    await idle()
    console.log('E05,E06,E17,E18,E20 generation, isolated auth, takeover and reload')
    await p.bringToFront()
    await p.fill('#endpoint', spec.endpoint + '?simulate=late')
    await p.selectOption('#auth', 'none')
    await p.click('#activate')
    await until(async () => (await cfg()).selected.revision === 2, 'select before testing')
    await probe(false)
    assert.equal(lab.logs.at(-1).header, false)
    await p.click('#save')
    await until(
      async () => (await cfg()).providers.some((row) => row.revision === 3),
      'save new revision',
    )
    const testedCount = lab.logs.length
    await tap()
    await until(() => badge('!'), 'the selected late revision remains blocked')
    assert.equal(lab.logs.length, testedCount)
    await p.bringToFront()
    await p.fill('#endpoint', spec.endpoint + '?simulate=drop')
    await p.click('#activate')
    await until(async () => (await cfg()).selected.revision === 4, 'save drop')
    const before = lab.logs.length
    await tap()
    await until(() => lab.logs.length >= before + 2, 'reconnect')
    await tap()
    await idle()
    await wait(800)
    assert.equal(lab.logs.length, before + 2)
    console.log('E04,E14,E15 close-only rejected, reconnect canceled')
    assert.deepEqual(errors, [])
  } catch (e) {
    console.error(
      'last state:',
      await status(),
      lab.logs.slice(-2),
      await p.locator('#notice').textContent(),
      await p.locator('#result,#generation-result,#text-result').allTextContents(),
    )
    throw e
  }
})
