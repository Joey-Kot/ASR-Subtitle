import { browserTest } from './harness.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

// Older releases have no Extensions.triggerAction command. In that case
// open the extension menu on the visible local player and click its action.
await browserTest(async ({ lab, page, options: p, context, tap, status, errors }) => {
  console.log('Browser', context.browser().version())
  await p.waitForSelector('#endpoint')
  await p.fill('#endpoint', lab.ws + '/v1/realtime?intent=transcription')
  await p.fill('#key', 'demo')
  await p.check('#remember')
  await p.selectOption('#sample', 'en')
  await p.click('#probe')
  await p.waitForSelector('#result.good', { timeout: 20000 })
  console.log(await p.innerText('#result'))
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.reload()
  await p.waitForSelector('#endpoint')
  assert.equal(await p.inputValue('#key'), 'demo')
  const legacy = await p.evaluate(async () => {
    const local = chrome.storage.local
    return typeof local.setAccessLevel === 'function' ? null : await local.get(null)
  })
  if (legacy) assert.deepEqual(legacy, { useExtensionDatabase: true })
  await page.bringToFront()
  await page.evaluate(async () => {
    const v = document.querySelector('video')
    v.src = '/video.webm'
    await v.play()
  })
  const dev = await context.newCDPSession(page)
  let manual = false
  try {
    await tap()
  } catch (e) {
    if (!String(e).includes('Extensions.triggerAction') || !process.env.HEADED) throw e
    manual = true
    console.log('Click the extension action on the local player.')
  }
  async function caption() {
    const doc = await dev.send('DOM.getDocument', { depth: -1, pierce: true })
    return JSON.stringify(doc).includes('Hello world.')
  }
  for (let i = 0; i < (manual ? 240 : 24) && !(await caption()); i++) await wait(250)
  assert(lab.logs.at(-1)?.nonzero > 0 && lab.peers.size === 1)
  assert.equal((await status()).tabs.filter((t) => t.status === 'active').length, 1)
  await page.evaluate(() => document.querySelector('video').requestFullscreen())
  await wait(450)
  assert(await caption())
  await page.evaluate(() => document.exitFullscreen())
  await p.bringToFront()
  await p.click('#nav-network')
  await p.getByText(/Audio track active/).waitFor()
  console.log('Native fullscreen and diagnostics:', await p.locator('section').first().innerText())
  await page.bringToFront()
  if (manual) await page.reload()
  else await tap()
  await wait(1800)
  assert.equal(lab.peers.size, 0)
  assert(!(await status()).off)
  assert.deepEqual(errors, [])
  console.log('Compatibility check passed')
})
