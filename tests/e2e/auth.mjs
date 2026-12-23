import { browserTest } from './harness.mjs'
import { local } from '../servers/local.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const adjacent = await local()
async function until(ok, why) {
  for (let i = 0; i < 80; i++) {
    if (await ok()) return
    await wait(60)
  }
  throw Error(why)
}
const dial = (p, url) =>
  p.evaluate(
    (s) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(s)
        ws.onopen = () => {
          ws.close()
          resolve()
        }
        ws.onerror = reject
      }),
    url,
  )
try {
  await browserTest(async ({ lab, page, options: p, tap, status, sw, errors }) => {
    const rules = () =>
      sw.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).length)
    await p.getByRole('button', { name: /Binary PCM template/ }).click()
    const endpoint = lab.ws + '/live?simulate=hold'
    await p.fill('#endpoint', endpoint)
    await p.selectOption('#auth', 'header')
    await p.fill('#key', 'demo')
    await p.click('#probe')
    await until(async () => (await rules()) === 1, 'installed DNR')
    await Promise.all([
      dial(page, endpoint),
      dial(p, lab.ws + '/live-other'),
      dial(p, lab.ws + '/live?simulate=ok'),
      dial(p, adjacent.ws + '/live?simulate=hold'),
    ])
    await until(async () => !(await rules()), 'removed DNR')
    const authorized = lab.logs.filter((l) => l.header)
    assert.equal(authorized.length, 1)
    assert(authorized[0].fromExtension)
    assert(!lab.logs.some((l) => !l.fromExtension && l.header))
    assert(!adjacent.logs[0].header)
    await p.click('#probe')
    console.log('exact auth scope: extension issuer, path, query, port')
    await p.click('#probe')
    await until(async () => (await rules()) === 1, 'install on retry')
    await p.click('#probe')
    await until(async () => !(await rules()), 'cancel handshake')
    await p.fill('#endpoint', lab.ws + '/live?simulate=deny')
    await p.fill('#key', 'demo')
    await p.click('#activate')
    await p.waitForSelector('#current.active')
    await tap()
    await until(async () => (await status()).badges.some(([, b]) => b === '!'), 'fatal denial')
    await wait(1600)
    assert.equal(lab.logs.filter((l) => l.mode === 'deny').length, 1)
    assert(!(await status()).off)
    assert(!(await rules()))
    console.log('canceled handshake and non-retryable error')
    await p.bringToFront()
    await p.fill('#endpoint', lab.ws + '/live')
    await p.fill('#key', 'demo')
    await p.click('#activate')
    await until(async () => (await p.innerText('#current')).includes('v2'), 'second revision')
    await tap()
    await until(async () => (await status()).badges.some(([, b]) => b === 'CC'), 'start live')
    const live = lab.logs.at(-1)
    await tap(p)
    await wait(300)
    assert(!live.closed)
    assert.equal(lab.peers.size, 1)
    await tap()
    await wait(1300)
    assert.deepEqual(errors, [])
    console.log('failed takeover preserves original capture')
  })
} finally {
  adjacent.close()
}
