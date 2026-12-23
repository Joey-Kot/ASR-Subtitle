import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { browserTest } from './harness.mjs'

async function until(fn, label, timeout = 7500) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const result = await fn()
    if (result) return result
    await wait(45)
  }
  throw Error(label)
}

function media(p) {
  return p.evaluate(() => {
    const v = document.querySelector('video')
    return { time: v.currentTime, paused: v.paused, speed: v.playbackRate }
  })
}
async function overlay(cdp) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
  const shadow = root.children.find((x) => x.nodeName === 'HTML').children.find((x) => x.shadowRoots)
    ?.shadowRoots[0]
  return shadow?.children.find((el) => el.nodeName === 'SECTION')
}
async function offsetButtons(cdp) {
  const bar = (await overlay(cdp))?.children.find((x) => x.attributes?.includes('offset'))
  return bar?.children.filter((x) => x.nodeName === 'BUTTON')
}
async function clickButton(page, cdp, button, count = 1) {
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId: button.nodeId })
  const x = (model.border[0] + model.border[4]) / 2
  const y = (model.border[1] + model.border[5]) / 2
  for (let i = 0; i < count; i++) await page.mouse.click(x, y)
}
await browserTest(async ({ lab, page, context, sw, options: p, tap, status, errors }) => {
  const workflow = {
    name: 'Real-time translation test',
    schemaVersion: 1,
    mode: 'realtime_session',
    transport: 'websocket',
    endpoint: lab.ws + '/realtime/translations?simulate=ack',
    auth: { kind: 'none' },
    params: [],
    audio: [{ codec: 'pcm_s16le', sampleRate: 24000, channels: 1, container: 'raw' }],
    init: { type: 'session.update', session: { audio: { output: { language: 'zh' } } } },
    ready: { path: 'type', equals: 'session.updated' },
    frame: { type: 'session.input_audio_buffer.append', audio: '{{audio:base64}}' },
    events: [{ kind: 'delta', path: 'type', equals: 'session.output_transcript.delta', text: 'delta' }],
    finish: { type: 'session.close' },
    turn: 'server',
  }
  await p.click('#nav-generate')
  await p.fill('#workflow', JSON.stringify(workflow))
  await p.click('#apply-workflow')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.click('#nav-network')
  assert(!(await p.isChecked('#pair-enabled')))
  await p.check('#pair-enabled')
  assert.equal(await p.inputValue('#pair-leadSeconds'), '3')
  assert.equal(await p.inputValue('#pair-offsetMs'), '0')
  await p.fill('#pair-offsetMs', '-500')
  await p.click('#save-net')
  await p.waitForFunction(async () => (await chrome.storage.local.get('config')).config.playback.enabled)
  await page.bringToFront()
  await page.goto(lab.base + '/paired')
  await page.waitForFunction(() => {
    const d = document.querySelector('video').duration
    return Number.isFinite(d) && d > 40
  })
  await page.click('#start')
  await until(async () => (await media(page)).time > 0.45, 'source playing')
  const state = () => sw.evaluate(async () => (await chrome.storage.session.get('binding')).binding)
  try {
    await tap()
    const other = await until(
      () => context.pages().find((v) => v !== p && v !== page && v.url() === page.url()),
      'duplicate',
    )
    const cdp = await context.newCDPSession(other)
    const tree = async () =>
      JSON.stringify(await cdp.send('DOM.getDocument', { depth: -1, pierce: true }))
    const pair = await until(async () => (await state())?.pair, 'binding')
    const t0 = pair.initial.time
    await until(async () => (await media(page)).time > t0 + 1.15, 'capturing before viewer')
    assert((await media(other)).paused)
    const [peer] = lab.peers
    const send = (ws, delta) =>
      ws.send(JSON.stringify({ type: 'session.output_transcript.delta', delta }))
    send(peer, '首句')
    await wait(190)
    send(peer, '字幕。')
    await wait(250)
    assert(!(await tree()).includes('首句'), 'cannot draw when ASR text arrives')
    assert.equal((await status()).tabs.filter((t) => t.status === 'active').length, 1)
    assert(lab.logs[0].nonzero > 0)
    async function play() {
      await until(
        async () => !(await media(other)).paused || (await tree()).includes('Click to play'),
        'ready to watch',
      )
      if ((await media(other)).paused) await other.click('#start')
    }
    await play()
    await until(async () => (await tree()).includes('首句字幕。'), 'show entire translated line')
    const showing = await media(other)
    assert(showing.time >= t0 + 0.42 && showing.time < t0 + 2, 'mapped first delta to source media time')
    await other.click('#pause')
    await until(async () => (await media(page)).paused, 'linked pause')
    const frozen = await media(page)
    await wait(400)
    assert(Math.abs((await media(page)).time - frozen.time) < 0.075)
    assert((await tree()).includes('首句字幕。'))
    const paused = await media(other)
    const reset = (await offsetButtons(cdp))[1]
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId: reset.nodeId })
    const { border } = model
    await other.mouse.move((border[0] + border[4]) / 2, (border[1] + border[5]) / 2)
    const tooltip = async () =>
      (await overlay(cdp)).children.find((x) => x.attributes?.includes('overflow-tooltip dark'))
    await until(
      async () => (await tooltip())?.children?.[0]?.nodeValue === 'Reset subtitle offset to 0 ms',
      'offset tooltip',
    )
    await other.mouse.move(0, 0)
    await until(async () => !(await tooltip())?.children?.length, 'offset tooltip dismissed')
    const adjust = async (index, count, expected) => {
      const buttons = await offsetButtons(cdp)
      await clickButton(other, cdp, buttons[index], count)
      await until(
        async () =>
          (await p.inputValue('#pair-offsetMs')) === String(expected) &&
          (await tree()).includes((expected > 0 ? '+' : '') + expected + ' ms'),
        'viewer and options should agree on ' + expected,
      )
    }
    // Moving only the subtitle playhead must also re-render a frozen frame.
    await adjust(2, 10, 500)
    await until(async () => !(await tree()).includes('首句字幕。'), 'shift cue later')
    await adjust(1, 1, 0)
    await adjust(0, 6, -600)
    await until(async () => (await tree()).includes('首句字幕。'), 'restore earlier cue')
    assert.deepEqual(await media(other), paused)
    await p.bringToFront()
    await p.reload()
    await p.click('#nav-network')
    assert.equal(await p.inputValue('#pair-offsetMs'), '-600')
    assert.equal(await p.inputValue('#pair-leadSeconds'), '3')
    await p.fill('#pair-offsetMs', '750')
    await p.click('#save-net')
    await until(async () => (await tree()).includes('+750 ms'), 'apply settings to viewer')
    await other.bringToFront()
    await until(async () => !(await tree()).includes('首句字幕。'), 'settings shift cue later')
    await other.evaluate(() => document.querySelector('video').requestFullscreen())
    await other.waitForFunction(() => !!document.fullscreenElement)
    await other.mouse.move(200, 150)
    await wait(200)
    await adjust(1, 1, 0)
    await adjust(0, 5, -500)
    await until(async () => (await tree()).includes('首句字幕。'), 'fullscreen controls')
    await other.evaluate(() => document.exitFullscreen())
    assert.deepEqual(await media(other), paused)
    assert.equal(lab.logs.length, 1)
    assert.equal(lab.logs[0].closed, false)
    await other.evaluate(() => {
      document.querySelector('video').playbackRate = 1.5
    })
    await until(async () => (await media(page)).speed === 1.5, 'linked speed')
    await other.click('#start')
    await until(async () => !(await media(page)).paused, 'linked resume')
    await adjust(2, 1, -400)
    assert(!(await media(other)).paused)
    assert.equal(lab.logs.length, 1)
    const lead = (await media(page)).time - (await media(other)).time
    assert(Math.abs(lead - 3) < 0.55, 'lead=' + lead)
    send(peer, '旧片段。')
    // Delay the source seek acknowledgement while the viewer changes speed.
    await page.evaluate(() => {
      const video = document.querySelector('video')
      video.addEventListener(
        'seeked',
        (e) => {
          e.stopImmediatePropagation()
          setTimeout(() => video.dispatchEvent(new Event('seeked')), 500)
        },
        { capture: true, once: true },
      )
    })
    await other.evaluate(() => {
      const video = document.querySelector('video')
      video.addEventListener(
        'seeked',
        () => {
          setTimeout(() => (video.playbackRate = 1.25), 100)
        },
        { once: true },
      )
      video.currentTime = 19
    })
    await until(() => lab.logs[0].closed && lab.logs[1]?.nonzero, 'new session after seek, same capture')
    assert(!(await tree()).includes('首句字幕。'))
    const [next] = lab.peers
    await until(async () => (await media(page)).time > 20, 'source advances from seek')
    assert.equal((await media(page)).speed, 1.25)
    send(next, '跳转后的字幕。')
    await play()
    await until(async () => (await tree()).includes('跳转后的字幕。'), 'new cue after seek')
    assert((await tree()).includes('-400 ms'))
    assert(!(await tree()).includes('旧片段'))
    assert.equal(lab.logs.length, 2)
    assert.equal(lab.activity.texts.length, 0)
    // A parallel test of the selected workflow must calibrate the live viewer,
    // not restart the stream or measure the connection handshake.
    await other.click('#pause')
    await p.bringToFront()
    await p.click('#nav-providers')
    await p.selectOption('#sample', 'en')
    await p.click('#probe')
    await until(() => lab.logs[2]?.frames >= 60, 'first sample phrase')
    const testing = [...lab.peers].find((ws) => ws !== next)
    send(testing, 'One')
    await until(() => lab.logs[2].frames >= 120, 'first phrase punctuation')
    send(testing, '.')
    await until(() => lab.logs[2].frames >= 265, 'second sample phrase')
    send(testing, 'Two.')
    await p.waitForSelector('#result.good', { timeout: 11000 })
    const baseline = parseInt(await p.innerText('.calibration-value'), 10)
    assert(baseline < -1050 && baseline > -1650, 'two measured speech onsets: ' + baseline)
    assert.match(await p.innerText('#calibration'), /at least 4 s/)
    await until(async () => (await tree()).includes(baseline + ' ms'), 'live calibrated offset')
    await p.click('#nav-network')
    assert.equal(await p.inputValue('#pair-offsetMs'), String(baseline))
    await p.fill('#pair-leadSeconds', '1')
    assert.equal(await p.inputValue('#pair-offsetMs'), '-1000')
    await p.fill('#pair-leadSeconds', '3')
    assert.equal(await p.inputValue('#pair-offsetMs'), String(baseline))
    await other.bringToFront()
    await adjust(2, 2, baseline + 200)
    await adjust(1, 1, baseline)
    assert.equal(lab.logs.length, 3)
    assert(!lab.logs[1].closed)
    await other.click('#start')
    await until(async () => !(await media(other)).paused, 'resume after calibration')
    await other.evaluate(() => history.replaceState(null, '', '#viewer'))
    await tap(other)
    await until(async () => !lab.peers.size && !(await status()).off, 'stop from viewer')
    assert((await media(page)).paused)
    assert(!(await media(other)).paused)
    assert(!(await tree()).includes('跳转后的字幕'))
    assert.deepEqual(errors, [])
    console.log(
      'Two-tab VOD: real-time queue, signed offset, live calibration and reset, fullscreen, pause, rate, seek, teardown',
    )
  } catch (error) {
    console.error(
      await status(),
      await state(),
      lab.logs.map((x) => [x.frames, x.nonzero, x.closed]),
      await Promise.all(
        context
          .pages()
          .filter((x) => x !== p)
          .map((x) => media(x).catch(() => null)),
      ),
    )
    throw error
  }
})

// A short tail must still be watchable when it cannot fill the entire lead.
// Reuse the same source page and then close either side while preloading.
await browserTest(async ({ lab, page, context, options: p, tap, id, errors, status }) => {
  await p.getByRole('button', { name: /Binary PCM template/ }).click()
  await p.fill('#endpoint', lab.ws + '/live?simulate=ack')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  await p.click('#nav-network')
  await p.check('#pair-enabled')
  await p.click('#save-net')
  await p.waitForFunction(async () => (await chrome.storage.local.get('config')).config.playback.enabled)
  await page.bringToFront()
  await page.goto(lab.base + '/paired')
  const idle = () =>
    until(
      async () => !lab.peers.size && !(await p.evaluate(() => chrome.offscreen.hasDocument())),
      'pair released',
    )
  const launch = async (time) => {
    await page.bringToFront()
    await page.waitForFunction(() => {
      const d = document.querySelector('video').duration
      return d > 40 && Number.isFinite(d)
    })
    await page.evaluate((t) => {
      const v = document.querySelector('video')
      v.pause()
      v.currentTime = t < 0 ? v.duration + t : t
    }, time)
    await page.waitForFunction(() => !document.querySelector('video').seeking)
    await tap()
    const viewer = await until(
      () => context.pages().find((v) => v !== p && v !== page && v.url() === page.url()),
      'copy',
    )
    await until(async () => !(await media(page)).paused, 'source starts after connection')
    return viewer
  }
  const viewer = await launch(-1.9)
  const cdp = await context.newCDPSession(viewer)
  const tree = async () => cdp.send('DOM.getDocument', { depth: -1, pierce: true })
  await until(() => page.evaluate(() => document.querySelector('video').ended), 'source tail')
  assert((await media(viewer)).paused)
  const [peer] = lab.peers
  peer.send(JSON.stringify({ type: 'final', sentence_id: 'tail', text: 'The last sentence.' }))
  const button = await until(async () => {
    return (await overlay(cdp))?.children.find((x) => x.children?.[0]?.nodeValue === 'Click to play')
  }, 'autoplay fallback')
  await clickButton(viewer, cdp, button)
  await until(async () => JSON.stringify(await tree()).includes('The last sentence.'), 'tail caption')
  await idle()
  assert(await viewer.evaluate(() => document.querySelector('video').ended))
  await viewer.close()
  const second = await launch(2)
  const [previous] = lab.peers
  previous.send(JSON.stringify({ type: 'partial', sentence_id: 'stale', text: 'Discard on reconnect' }))
  await wait(250)
  previous.terminate()
  await until(
    () => lab.logs.length === 3 && lab.logs.at(-1).nonzero,
    'resume capture after real-time reconnect',
  )
  const client = await context.newCDPSession(p)
  let worker
  client.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    worker =
      versions.find(
        (v) =>
          v.scriptURL === 'chrome-extension://' + id + '/background.js' && v.runningStatus === 'running',
      ) ?? worker
  })
  await client.send('ServiceWorker.enable')
  await until(() => worker, 'running worker')
  await client.send('ServiceWorker.stopWorker', { versionId: worker.versionId })
  const mark = (await media(page)).time
  await until(async () => (await media(page)).time > mark + 1, 'playback survives worker restart')
  assert.equal(lab.logs.length, 3)
  assert.equal(context.pages().length, 3)
  const settings = p.url()
  await p.goto('about:blank')
  const playback = await context.newCDPSession(second)
  await until(async () => !!(await offsetButtons(playback)), 'viewer controls after reconnect')
  await second.click('#start')
  await until(async () => (await media(second)).time > 2.8, 'viewer playback after reconnect')
  assert(!JSON.stringify(await overlay(playback)).includes('Discard on reconnect'))
  await second.click('#pause')
  const controls = await offsetButtons(playback)
  await clickButton(second, playback, controls[2])
  await until(
    async () => (await offsetButtons(playback))[1].children[0].nodeValue === '+100 ms',
    'offset applies without an options page after worker restart',
  )
  await p.goto(settings)
  await second.close()
  await idle()
  assert((await media(page)).paused)
  const third = await launch(3)
  const next = await context.newCDPSession(third)
  assert.equal((await offsetButtons(next))[1].children[0].nodeValue, '+100 ms')
  await p.bringToFront()
  await p.click('#nav-providers')
  p.once('dialog', (d) => d.accept())
  await p.click('.engine-form button.danger')
  await idle()
  assert(!(await overlay(next)), 'deleting the live provider unmounts the viewer')
  assert((await status()).badges.every(([, badge]) => !badge))
  await third.close()
  await p.getByRole('button', { name: /Binary PCM template/ }).click()
  await p.fill('#endpoint', lab.ws + '/live?simulate=ack')
  await p.click('#activate')
  await p.waitForSelector('#current.active')
  const fourth = await launch(4)
  await page.close()
  await idle()
  assert(!fourth.isClosed())
  assert.deepEqual(errors, [])
  console.log(
    'Two-tab VOD: end of stream, start button, reconnect, worker restart, offset persistence, viewer/source close',
  )
})

// Same server, unknown event names, no vendor-specific paths. Deliver every
// transcript well after its source interval. Arrival-time scheduling fails here.
const speech = { kind: 'speech', path: 'op', equals: 'range', id: 'clip', startMs: 'a', endMs: 'b' }
const final = { kind: 'final', path: 'op', equals: 'caption', id: 'reply', text: 'line' }
const mappings = {
  direct_timestamp: [{ ...final, startMs: 'a', endMs: 'b' }],
  linked_item: [
    speech,
    { kind: 'link', path: 'op', equals: 'join', id: 'reply', sourceId: 'clip' },
    final,
  ],
  turn_based: [speech, final],
  frame_timeline: [{ ...final, frameMs: 'a' }],
}
for (const [mode, events] of Object.entries(mappings)) {
  await browserTest(async ({ lab, page, context, options: p, tap, errors }) => {
    const workflow = {
      name: 'Subtitle timing',
      schemaVersion: 1,
      mode: 'realtime_session',
      transport: 'websocket',
      endpoint: lab.ws + '/live?simulate=ack',
      auth: { kind: 'none' },
      params: [],
      audio: [{ codec: 'pcm_s16le', sampleRate: 16000, channels: 1, packetMs: 20 }],
      init: { type: 'start' },
      ready: { path: 'type', equals: 'ready' },
      turn: 'server',
      events,
      sync: mode,
    }
    await p.click('#nav-generate')
    await p.fill('#workflow', JSON.stringify(workflow))
    await p.click('#apply-workflow')
    await p.waitForSelector('[data-sync="' + mode + '"]')
    const deliver = (line, reply, a, b) => {
      const [peer] = lab.peers
      const emit = (msg) => peer.send(JSON.stringify(msg))
      if (mode === 'turn_based') emit({ op: 'range', clip: 'in' + reply, a, b })
      emit({ op: 'caption', line, reply, a, b })
      if (mode === 'linked_item') {
        emit({ op: 'join', clip: 'in' + reply, reply })
        emit({ op: 'range', clip: 'in' + reply, a, b })
      }
    }
    if (mode === 'linked_item') {
      await p.selectOption('#sample', 'en')
      await p.click('#probe')
      await until(() => lab.logs[0]?.frames >= 55, 'probe first')
      deliver('Test one.', 'first', 10, 950)
      await until(() => lab.logs[0]?.frames >= 255, 'probe second')
      deliver('Test two.', 'second', 3922, 4800)
      await p.waitForSelector('#result.good', { timeout: 11000 })
      assert.match(await p.innerText('#calibration'), /Timing matched/)
      assert.equal(await p.innerText('.calibration-value'), '0 ms')
      await until(() => lab.peers.size === 0, 'test stopped')
    }
    await p.click('#activate')
    await p.waitForSelector('#current.active')
    await p.click('#nav-network')
    await p.check('#pair-enabled')
    await p.click('#save-net')
    await p.waitForFunction(
      async () => (await chrome.storage.local.get('config')).config.playback.enabled,
    )
    await page.bringToFront()
    await page.goto(lab.base + '/paired')
    await page.waitForFunction(() => Number.isFinite(document.querySelector('video').duration))
    await page.click('#start')
    await until(async () => (await media(page)).time > 0.35, 'playing')
    await tap()
    const viewer = await until(
      () => context.pages().find((v) => v !== p && v !== page && v.url() === page.url()),
      'copy',
    )
    const cdp = await context.newCDPSession(viewer)
    const visible = async (line) =>
      JSON.stringify(await cdp.send('DOM.getDocument', { depth: -1, pierce: true })).includes(line)
    const pair = await until(
      async () => p.evaluate(async () => (await chrome.storage.session.get('binding')).binding?.pair),
      'pair',
    )
    const start = pair.initial.time
    await until(async () => (await media(page)).time > start + 2.25, 'audio sent')
    const ms = lab.logs.at(-1).frames * 20
    assert(ms >= 1600, mode + ' not enough captured audio, got ' + ms + ' ms')
    deliver('Synced line.', 'x', ms - 1600, ms - 500)
    assert(!(await visible('Synced line.')))
    await until(
      async () => !(await media(viewer)).paused || (await visible('Click to play')),
      'playback',
    )
    if ((await media(viewer)).paused) await viewer.click('#start')
    await until(() => visible('Synced line.'), 'timed line: ' + mode).catch(async (error) => {
      console.error({
        mode,
        sentMs: ms,
        start,
        source: await media(page),
        viewer: await media(viewer),
        frames: lab.logs.at(-1).frames,
        connections: lab.peers.size,
        errors,
      })
      throw error
    })
    const at = (await media(viewer)).time - start
    assert(at > 0.17 && at < 1.22, mode + ' expected a cue near 0.7s, got ' + at)
    if (mode !== 'frame_timeline') {
      await until(async () => !(await visible('Synced line.')), 'timed expiry')
      const end = (await media(viewer)).time - start
      assert(end > 1.2 && end < 2.3, mode + ' expected expiry near 1.8s, got ' + end)
    }
    if (mode === 'linked_item') {
      // The probe learned a delay for untimed results even though both
      // samples were timecoded and the viewer's default offset is zero.
      const sourceTime = (await media(page)).time
      const [peer] = lab.peers
      peer.send(JSON.stringify({ op: 'caption', reply: 'unknown', line: 'Missing clock.' }))
      await until(() => visible('Missing clock.'), 'per-line fallback')
      const delta = sourceTime - (await media(viewer)).time
      assert(delta > 0.6 && delta < 1.6, 'fallback lag in s: ' + delta)
    }
    assert.deepEqual(errors, [])
    await tap(viewer)
    await until(() => lab.peers.size === 0, 'released')
    console.log('Two-tab VOD: ' + mode + ', source time ' + at.toFixed(2) + 's')
  })
}
