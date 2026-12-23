import { browserTest } from './harness.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const seconds = Number(process.env.SOAK_SECONDS || 3600)
await browserTest(async ({ lab, page, context, options: p, tap, status, errors }) => {
  await p.getByRole('button', { name: /Binary PCM template/ }).click()
  await p.fill('#endpoint', lab.ws + '/live?simulate=soak')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await page.evaluate(() => document.querySelector('video').play())
  await tap()
  for (let i = 0; i < 80 && !lab.logs[0]?.frames; i++) await wait(100)
  const started = performance.now()
  const log = lab.logs[0]
  assert(log?.frames)
  const cdp = await context.newCDPSession(page)
  do {
    await wait(Math.min(30000, Math.max(50, seconds * 1000 - performance.now() + started)))
    const elapsed = (performance.now() - started) / 1000
    const heap = await cdp.send('Runtime.getHeapUsage')
    const tree = JSON.stringify((await cdp.send('DOM.getDocument', { depth: -1, pierce: true })).root)
    const live = await p.evaluate(() =>
      chrome.runtime.sendMessage({ version: 1, to: 'bg', action: 'diagnostics' }),
    )
    assert(live.ok && log.nonzero > 0)
    console.log(
      JSON.stringify({
        elapsed,
        metrics: live.value,
        frames: log.frames,
        bytes: log.bytes,
        nonzero: log.nonzero,
        connections: lab.logs.length,
        caption: /Line [0-9]+|Live [0-9]+/.test(tree),
        pageHeap: heap.usedSize,
      }),
    )
    assert.equal(lab.logs.length, 1)
    assert(!log.closed)
    assert(Math.abs(log.frames * 0.04 - elapsed) < Math.max(1.5, elapsed * 0.005))
  } while (performance.now() - started < seconds * 1000)
  await tap()
  await wait(1700)
  const end = await status()
  assert(!end.tabs.some((t) => t.status === 'active') && !end.off && !lab.peers.size)
  assert.deepEqual(errors, [])
  console.log('Released after ' + seconds + ' seconds')
})
