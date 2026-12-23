import assert from 'node:assert/strict'
import { browserTest } from './harness.mjs'
import { local } from '../servers/local.mjs'
import { setTimeout as wait } from 'node:timers/promises'
async function until(fn, name) {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return
    await wait(100)
  }
  throw new Error(name)
}
const child = await local()
try {
  await browserTest(async ({ lab, context, page, options: p, tap, status, errors }) => {
    await p.getByRole('button', { name: /Binary PCM template/ }).click()
    await p.fill('#endpoint', lab.ws + '/live?simulate=soak')
    await p.click('#activate')
    await p.waitForSelector('#current.active')
    const cdp = await context.newCDPSession(page)
    async function caption() {
      const doc = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
      return /Live [0-9]+|Line [0-9]+/.test(JSON.stringify(doc))
    }
    const current = () => lab.logs.at(-1)
    const tone = (hz) =>
      until(
        () => Math.abs(current()?.estimatedHz - hz) < 60,
        'expected ' + hz + ' Hz; observed ' + current()?.estimatedHz,
      )
    await tap()
    await until(() => current()?.frames > 10, 'capture before playback')
    const other = await context.newPage()
    await other.goto(child.base)
    await other.evaluate(async () => {
      const v = document.querySelector('video')
      v.src = '/video.webm'
      await v.play()
    })
    await wait(700)
    assert.equal(current().nonzero, 0)
    await page.bringToFront()
    await page.evaluate(async () => {
      const v = document.querySelector('video')
      v.src = '/video.webm'
      await v.play()
    })
    await tone(600)
    await until(caption, 'WebM caption')
    await page.locator('video').evaluate((v) => v.requestFullscreen())
    await until(
      () => page.evaluate(() => document.fullscreenElement?.tagName === 'VIDEO'),
      'native fullscreen',
    )
    await until(caption, 'fullscreen caption')
    await page.evaluate(() => document.exitFullscreen())
    for (const prop of ['mute', 'pause']) {
      await page.locator('video').evaluate((v, action) => {
        if (action === 'mute') v.muted = true
        else v.pause()
      }, prop)
      await wait(400)
      const n = current().nonzero
      await wait(300)
      assert.equal(current().nonzero, n)
      await page.locator('video').evaluate(async (v) => {
        v.muted = false
        await v.play()
      })
      await until(() => current().nonzero > n + 2, 'signal recovered')
    }
    assert.equal(lab.logs.length, 1)
    console.log('WebM 600Hz, tab isolation, mute, pause, resume, native fullscreen')
    await page.evaluate(async () => {
      const v = document.querySelector('video')
      v.pause()
      const playlist = await (await fetch('/local.m3u8')).text()
      const entries = [
        playlist.match(/URI="([^"]+)"/)[1],
        ...playlist.split('\n').filter((s) => s.endsWith('.m4s')),
      ]
      const ms = new MediaSource()
      v.src = URL.createObjectURL(ms)
      await new Promise((ok) => (ms.onsourceopen = ok))
      const buf = ms.addSourceBuffer('video/mp4; codecs="avc1.42c01e, mp4a.40.2"')
      for (const path of entries) {
        const bytes = await (await fetch(path)).arrayBuffer()
        await new Promise((ok, fail) => {
          buf.onupdateend = ok
          buf.onerror = fail
          buf.appendBuffer(bytes)
        })
      }
      ms.endOfStream()
      await v.play()
    })
    await tone(900)
    await until(caption, 'MSE caption')
    console.log('MSE + local HLS fMP4 playlist 900Hz')
    await page.evaluate((url) => {
      document.querySelector('video').pause()
      const iframe = document.createElement('iframe')
      iframe.src = url
      iframe.allowFullscreen = true
      iframe.style = 'width:95vw;height:90vh'
      document.querySelector('#player').replaceWith(iframe)
    }, child.base + '/frame')
    const frame = page.frameLocator('iframe')
    const v = frame.locator('video')
    await v.evaluate(async (el) => {
      el.src = '/video.webm'
      await el.play()
    })
    await tone(600)
    await v.evaluate((el) => el.requestFullscreen())
    await until(
      () => page.evaluate(() => document.fullscreenElement?.tagName === 'IFRAME'),
      'iframe fullscreen',
    )
    await until(caption, 'iframe caption')
    await page.evaluate(() => document.exitFullscreen())
    console.log('cross-origin iframe playback + fullscreen')
    await page.evaluate(async () => {
      document.querySelector('iframe').remove()
      const audio = (window.player = new Audio('/video.webm'))
      audio.loop = true
      document.body.append(audio)
      await audio.play()
    })
    await tone(600)
    // Check both tones on a *single* mono frame; separate tabs must not mix.
    const [peer] = lab.peers
    let mixed = false
    function amplitude(buf, hz) {
      let x = 0,
        y = 0
      for (let i = 0; i < 640; i++) {
        const angle = (i * 2 * Math.PI * hz) / 16000
        const sample = buf.readInt16LE(2 * i) / 32768
        x += Math.cos(angle) * sample
        y += Math.sin(angle) * sample
      }
      return (2 * Math.hypot(x, y)) / 640
    }
    const inspect = (data, binary) => {
      if (binary && data.length === 1280 && amplitude(data, 600) > 0.045 && amplitude(data, 750) > 0.045)
        mixed = true
    }
    peer.on('message', inspect)
    await page.evaluate(async () => {
      const ctx = (window.ctx = new AudioContext({ sampleRate: 44100 }))
      const tone = ctx.createOscillator(),
        gain = ctx.createGain()
      tone.frequency.value = 750
      gain.gain.value = 0.1
      tone.connect(gain).connect(ctx.destination)
      await ctx.resume()
      tone.start()
    })
    await until(() => mixed, 'same-tab mixed tones')
    peer.off('message', inspect)
    await page.evaluate(() => window.player.pause())
    await tone(750)
    const begin = performance.now()
    peer.send(JSON.stringify({ type: 'partial', sentence_id: 'timing', text: 'Paint marker' }))
    let seen = false
    for (let i = 0; i < 90; i++) {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
      if (JSON.stringify(root).includes('Paint marker')) {
        seen = true
        break
      }
      await wait(6)
    }
    assert(seen)
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
    console.log(
      'Audio element, same-tab mix, local message to two animation frames:',
      Math.round(performance.now() - begin),
      'ms',
    )
    assert.equal(lab.logs.length, 1)
    const old = current()
    await p.bringToFront()
    await p.click('#probe')
    await until(() => lab.peers.size === 2, 'parallel test')
    await p.close()
    await until(() => lab.peers.size === 1, 'close options and release probe')
    assert(!old.closed)
    await tap()
    await until(async () => !(await status()).off, 'release')
    assert(old.closed)
    assert.deepEqual(errors, [])
    console.log('Web Audio 750Hz, close parallel test page, clean stop')
  })
} finally {
  child.close()
}
