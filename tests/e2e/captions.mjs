import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { browserTest } from './harness.mjs'

// Exercise the live path with one OpenAI item spanning several sentences.
// The local server acknowledges the session, then we control the transcript.
await browserTest(async ({ lab, context, page, options: p, tap, errors }) => {
  await p.fill('#endpoint', lab.ws + '/v1/realtime?intent=transcription&simulate=ack')
  await p.fill('#key', 'demo')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.click('#nav-style')
  await p.fill('#style-ttl-value', '1200')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('config')).config.style.ttl === 1200,
  )
  await page.evaluate(() => document.querySelector('video').play())
  await tap()
  for (let i = 0; i < 80 && !(lab.logs[0]?.frames > 5); i++) await wait(60)
  assert(lab.logs[0]?.frames > 5)
  const [peer] = lab.peers
  const send = (item_id, text, final = false) =>
    peer.send(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.' + (final ? 'completed' : 'delta'),
        item_id,
        [final ? 'transcript' : 'delta']: text,
      }),
    )

  const cdp = await context.newCDPSession(page)
  async function caption() {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const host = root.children
      .find((el) => el.nodeName === 'HTML')
      .children.find((el) => el.shadowRoots?.some((s) => s.shadowRootType === 'closed'))
    assert(host, 'caption host must stay mounted')
    const section = host.shadowRoots[0].children.find((el) => el.nodeName === 'SECTION')
    const span = section.children[0].children[0].children[0].children[0]
    assert.equal(span.nodeName, 'SPAN')
    return span.children?.[0]?.nodeValue ?? ''
  }
  async function expectCaption(text, timeout = 900) {
    const until = Date.now() + timeout
    do {
      if ((await caption()) === text) return
      await wait(30)
    } while (Date.now() < until)
    assert.equal(await caption(), text)
  }

  send('a', 'まもなく到着します')
  await expectCaption('まもなく到着します')
  send('a', '。')
  await expectCaption('まもなく到着します。')
  send('a', '準備はいいですか？')
  await expectCaption('準備はいいですか？')
  send('a', 'はい。行きます')
  await expectCaption('行きます')
  await expectCaption('', 2000)
  send('a', '次の駅')
  await expectCaption('次の駅')
  send('a', 'まもなく到着します。準備はいいですか？はい。行きます次の駅。', true)
  await expectCaption('次の駅。')
  send('b', 'お待ちください')
  await expectCaption('お待ちください')
  await expectCaption('', 2000)
  send('b', 'お待ちください。', true)
  await wait(300)
  assert.equal(await caption(), '')
  assert.equal(lab.logs.length, 1)
  assert(!lab.logs[0].closed)
  await tap()
  assert.deepEqual(errors, [])
  console.log('OpenAI item: sentence changes, expiry, continuation, late final, single live connection')
})

await browserTest(async ({ lab, context, page, options: p, tap, errors }) => {
  const spec = JSON.parse(await readFile('src/asr/presets/binary.json'))
  spec.endpoint = lab.ws + '/live?simulate=ack'
  spec.events = [{ kind: 'delta', path: 'type', equals: 'words', text: 'delta' }]
  await p.click('#paste-workflow')
  await p.fill('#workflow', JSON.stringify(spec))
  await p.click('#apply-workflow')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await page.evaluate(() => document.querySelector('video').play())
  await tap()
  for (let i = 0; i < 80 && !(lab.logs[0]?.frames > 5); i++) await wait(60)
  const [peer] = lab.peers
  const send = (delta) => peer.send(JSON.stringify({ type: 'words', delta }))
  const cdp = await context.newCDPSession(page)
  async function expectLine(current, previous) {
    for (let i = 0; i < 32; i++) {
      const doc = JSON.stringify(await cdp.send('DOM.getDocument', { depth: -1, pierce: true }))
      if ((!current || doc.includes(current)) && (!previous || !doc.includes(previous))) return
      await wait(30)
    }
    assert.fail('Expected caption: ' + current + ', retired: ' + previous)
  }
  send('Clip one')
  await expectLine('Clip one')
  await page.evaluate(async () => {
    const video = document.querySelector('video')
    video.src = '/en.wav?next'
    await video.play()
  })
  await expectLine('', 'Clip one')
  send('Clip two')
  await expectLine('Clip two', 'Clip one')
  await p.click('#nav-style')
  await p.selectOption('#style-anchor', 'viewport')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('config')).config.style.anchor === 'viewport',
  )
  await page.bringToFront()
  await page.evaluate(() => document.querySelector('video').requestFullscreen())
  await page.evaluate(async () => {
    const video = document.querySelector('video')
    video.src = '/en.wav?third'
    await video.play()
  })
  await expectLine('', 'Clip two')
  send('Clip three')
  await expectLine('Clip three', 'Clip two')
  await page.evaluate(() => document.exitFullscreen())
  assert.equal(lab.logs.length, 1)
  await tap()
  assert.deepEqual(errors, [])
  console.log('ID-less deltas continue on one connection after replacing the video source')
})
