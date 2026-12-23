import { browserTest } from './harness.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
async function until(f, label) {
  for (let i = 0; i < 60; i++) {
    if (await f()) return
    await wait(100)
  }
  throw Error(label)
}
await browserTest(async ({ options: p, lab, context, page, tap, id, errors }) => {
  await p.getByRole('button', { name: /Binary PCM template/ }).click()
  await p.fill('#endpoint', lab.ws + '/live?simulate=soak')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await page.evaluate(() => document.querySelector('video').play())
  const state = () =>
    p.evaluate(async (url) => {
      const t = (await chrome.tabs.query({})).find((t) => t.url === url)
      return {
        badge: t && (await chrome.action.getBadgeText({ tabId: t.id })),
        off: await chrome.offscreen.hasDocument(),
        active: (await chrome.tabCapture.getCapturedTabs()).filter((t) => t.status === 'active').length,
      }
    }, page.url())
  const idle = () =>
    until(async () => {
      const s = await state()
      return !s.off && !s.active && !lab.peers.size && !s.badge
    }, 'release after rapid clicks')
  for (let i = 0; i < 3; i++) {
    await tap()
    await wait(i * 80)
    await tap()
    await wait(200)
  }
  await idle()
  const cdp = await context.newCDPSession(p)
  let worker
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    worker =
      versions.find(
        (v) =>
          v.scriptURL === 'chrome-extension://' + id + '/background.js' && v.runningStatus === 'running',
      ) ?? worker
  })
  await cdp.send('ServiceWorker.enable')
  await tap()
  await until(async () => (await state()).badge === 'CC', 'running')
  const active = lab.logs.at(-1)
  await until(() => !!worker, 'worker version')
  const count = lab.logs.length
  await cdp.send('ServiceWorker.stopWorker', { versionId: worker.versionId })
  await wait(800)
  const current = await state()
  assert.equal(current.badge, 'CC')
  assert.equal(current.active, 1)
  assert.equal(count, lab.logs.length)
  const frames = active.frames
  await wait(350)
  assert(active.frames > frames)
  console.log('rapid clicks, worker recovery without reconnect')
  await p.evaluate(() => chrome.offscreen.closeDocument())
  await until(async () => {
    const x = await state()
    return !x.active && !x.off && x.badge === '!'
  }, 'offscreen termination clears CC')
  assert.equal(lab.peers.size, 0)
  await tap()
  await until(async () => (await state()).badge === 'CC', 'restart manually')
  await tap()
  await idle()
  console.log('offscreen termination, explicit restart')
  await tap()
  await until(async () => (await state()).badge === 'CC', 'restart')
  await page.close()
  await until(
    async () => !lab.peers.size && !(await p.evaluate(() => chrome.offscreen.hasDocument())),
    'closed tab',
  )
  assert.deepEqual(errors, [])
  console.log('tab close')
})

// Hold the permission check to make cancellation during preflight repeatable.
for (const action of ['cancel', 'close', 'delete-live', 'delete-probe']) {
  await browserTest(async ({ options: p, lab, sw, errors, tap, status }) => {
    await p.getByRole('button', { name: /Binary PCM template/ }).click()
    await p.fill('#endpoint', lab.ws + '/live')
    if (action.startsWith('delete')) {
      await p.click('#activate')
      await p.waitForSelector('#current.active')
    }
    await sw.evaluate(() => {
      const original = chrome.permissions.contains
      chrome.permissions.contains = () =>
        new Promise((resolve) => {
          globalThis.resumeProbe = () => {
            chrome.permissions.contains = original
            resolve(true)
          }
        })
    })
    if (action === 'delete-live') await tap()
    else await p.click('#probe')
    await until(() => sw.evaluate(() => !!globalThis.resumeProbe), 'waiting for permission check')
    if (action === 'close') await p.close()
    else if (action.startsWith('delete')) {
      await p.bringToFront()
      p.once('dialog', (d) => d.accept())
      await p.click('.engine-form button.danger')
      await p.waitForSelector('#current:not(.active)')
    } else {
      await p.click('#probe')
      await p.waitForFunction(() => document.querySelector('#probe').textContent.trim() === 'Test')
    }
    await sw.evaluate(() => globalThis.resumeProbe())
    await wait(1200)
    assert.equal(lab.logs.length, 0, 'a cancelled job must not open a session')
    assert.equal((await status()).tabs.length, 0)
    assert.equal(await sw.evaluate(() => chrome.offscreen.hasDocument()), false)
    assert.deepEqual(errors, [])
    console.log('A cancelled preflight cannot start a session:', action)
  })
}
