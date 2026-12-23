import { browserTest } from './harness.mjs'
import { dual } from '../servers/dual.mjs'
import { readFile, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const binary = JSON.parse(await readFile('src/asr/presets/binary.json'))
const h2 = await dual(await mkdtemp(join(tmpdir(), 'asr-h2-')))
try {
  await browserTest(
    async ({ lab, page, options: p, sw, tap, status, errors }) => {
      const edit = async (spec) => {
        await p.click('#edit-json')
        await p.fill('#definition', JSON.stringify(spec))
        await p.getByRole('button', { name: 'Validate and apply' }).click()
        await p.waitForSelector('#endpoint')
      }
      const probe = async () => {
        await p.selectOption('#sample', 'en')
        await p.click('#probe')
        await p.waitForSelector('#result:is(.good,.error)', { timeout: 20000 })
        const result = await p.innerText('#result')
        assert.match(result, /Real-time transcription passed/)
      }
      lab.activity.signal = (sdp) =>
        page.evaluate(async (offer) => {
          const peer = (window.testPeer = new RTCPeerConnection())
          peer.ondatachannel = (e) => {
            const ch = e.channel
            ch.onmessage = async () => {
              ch.send(JSON.stringify({ type: 'ready' }))
              const emit = (id, text) =>
                ch.send(JSON.stringify({ type: 'final', sentence_id: id, text }))
              setTimeout(() => emit('a', 'Hello world.'), 650)
              setTimeout(() => emit('b', 'Blue sky.'), 5100)
            }
          }
          await peer.setRemoteDescription({ type: 'offer', sdp: offer })
          await peer.setLocalDescription(await peer.createAnswer())
          if (peer.iceGatheringState !== 'complete')
            await new Promise((resolve) => {
              peer.onicegatheringstatechange = () => {
                if (peer.iceGatheringState === 'complete') resolve()
              }
            })
          return peer.localDescription.sdp
        }, sdp)
      await p.getByRole('button', { name: /Binary PCM template/ }).click()
      const { finish, ready, ...base } = binary
      await edit({
        ...base,
        transport: 'webrtc',
        endpoint: lab.base + '/rtc',
        audio: [{ codec: 'track' }],
        ready,
        init: { type: 'start' },
      })
      await probe()
      const received = await page.evaluate(async () => {
        const stats = await window.testPeer.getStats()
        window.testPeer.close()
        return [...stats.values()].filter((s) => s.type === 'inbound-rtp').map((s) => s.packetsReceived)
      })
      assert(received[0] > 50)
      console.log('WebRTC RTP packets:', received)
      await edit({
        ...base,
        endpoint: h2.endpoint,
        transport: 'dual',
        dual: {
          sessionPath: 'session',
          events: '/down/{{capture:session}}',
          upload: '/up/{{capture:session}}',
          format: 'sse',
        },
      })
      await probe()
      console.log('HTTP/2 concurrent streams:', h2.stats())
      assert(h2.stats().concurrent)
      for (const [codec, sampleRate, channels, packetMs, bytes] of [
        ['g711_ulaw', 8000, 1, 20, 160],
        ['g711_alaw', 8000, 1, 20, 160],
        ['pcm_s16le', 44100, 2, 15, 2644],
        ['opus', 48000, 1, 20, 0],
      ]) {
        await edit({
          ...binary,
          endpoint: lab.ws + '/live',
          audio: [{ codec, sampleRate, channels, packetMs }],
        })
        await p.click('#probe')
        for (let i = 0; i < 100 && !lab.logs.at(-1)?.nonzero; i++) await wait(50)
        if (!lab.logs.at(-1)?.nonzero || lab.logs.at(-1).closed) await wait(1000)
        const log = lab.logs.at(-1)
        assert(log?.nonzero && !log.closed, codec + ' ' + (await p.innerText('#result')))
        if (bytes) assert.equal(log.first, bytes)
        console.log(codec + ' ' + sampleRate + ' Hz:', log.first, 'bytes')
        await p.click('#probe')
        await wait(200)
      }
      await edit({
        ...binary,
        endpoint: h2.endpoint.replace('https://', 'wss://'),
        auth: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      })
      await p.fill('#key', 'demo')
      await p.click('#probe')
      await p.getByText('secured', { exact: true }).waitFor()
      assert(h2.secure.at(-1)?.header)
      assert.equal(
        await sw.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).length),
        0,
      )
      console.log('WSS Authorization header matched and removed')
      await p.click('#probe')
      await wait(350)
      await page.evaluate(() => document.querySelector('video').play())
      await edit({
        ...binary,
        endpoint: lab.ws + '/live?simulate=no-ready',
        auth: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      })
      await p.fill('#key', 'demo')
      await p.click('#activate')
      await p.waitForSelector('#current.active')
      await tap()
      await wait(700)
      assert.equal(lab.logs.at(-1).frames, 0)
      await tap()
      await wait(1200)
      assert.equal(lab.peers.size, 0)
      assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length, 0)
      assert(!(await status()).off)
      assert.deepEqual(errors, [])
    },
    { extraArgs: ['--ignore-certificate-errors-spki-list=' + h2.pin] },
  )
} finally {
  h2.close()
}
