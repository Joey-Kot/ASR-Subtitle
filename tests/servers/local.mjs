import { createServer } from 'node:http'
import { serveText } from './text.mjs'
import { readFile } from 'node:fs/promises'
import { WebSocketServer } from 'ws'
const audio = await readFile('assets/samples/en.wav')
export async function local() {
  const logs = [],
    answers = [],
    peers = new Set()
  const wss = new WebSocketServer({ noServer: true })
  let activeEvents
  const activity = { uploads: 0, events: 0, inputs: [], texts: [], signal: undefined }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'),
      route = url.pathname
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (route === '/paired') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(await readFile('tests/fixtures/paired.html'))
      return
    }
    if (/^\/(?:video\.webm|local\.m3u8|init\.mp4|local\d\.m4s)$/.test(route)) {
      res.writeHead(200, {
        'Content-Type': route.endsWith('webm')
          ? 'video/webm'
          : route.endsWith('m3u8')
            ? 'application/vnd.apple.mpegurl'
            : 'video/mp4',
      })
      res.end(await readFile('tests/fixtures/media' + route))
      return
    }
    if (route === '/en.wav') {
      res.writeHead(200, { 'Content-Type': 'audio/wav' })
      res.end(audio)
      return
    }
    if (route === '/events/test') {
      activity.events++
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(': ready\n\n')
      activeEvents = res
      return
    }
    let body = ''
    try {
      // A long prompt can split a UTF-8 character across HTTP chunks.
      if (route !== '/audio/test') req.setEncoding('utf8')
      for await (const c of req) {
        if (route !== '/audio/test') body += c
        if (route === '/audio/test' && ++activity.uploads)
          activeEvents?.write('data: {"type":"partial","sentence_id":"3","text":"stream"}\n\n')
      }
    } catch (e) {
      if (req.aborted || e.code === 'ECONNRESET') return
      throw e
    }
    if (route.startsWith('/text-fixture/')) {
      serveText(req, res, url, body, activity.texts, answers.shift())
      return
    }
    if (route === '/limited') {
      res.writeHead(429, { 'Retry-After': '2' })
      res.end()
      return
    }
    if (route === '/rtc') {
      if (!activity.signal) {
        res.writeHead(400)
        res.end()
        return
      }
      try {
        res.setHeader('Content-Type', 'application/sdp')
        res.end(await activity.signal(body))
      } catch {
        res.end('invalid')
      }
      return
    }
    if (route === '/v1/realtime/client_secrets' && req.headers.authorization === 'Bearer expired') {
      res.end(JSON.stringify({ value: 'ek_expired', expires_at: 1 }))
      return
    }
    if (route === '/v1/realtime/client_secrets' && req.headers.authorization === 'Bearer invalid') {
      res.writeHead(401)
      res.end()
      return
    }
    if (route === '/v1/realtime/client_secrets') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ value: 'ek_test_ephemeral' }))
      return
    }
    if (route === '/dual') {
      res.end('{"id":"test"}')
      return
    }
    if (route.endsWith('/chat/completions')) {
      const parsed = JSON.parse(body)
      activity.inputs.push({ keys: Object.keys(parsed), roles: parsed.messages.map((m) => m.role) })
      if (parsed.model === 'slow') {
        res.writeHead(200)
        res.write(' ')
        return
      }
      if (parsed.model === 'truncated') {
        res.end('data: {"choices":[{"delta":{"content":"broken"}}]}\n\n')
        return
      }
      const message = answers.shift() ?? '{"ok":true}'
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        for (const v of [message.slice(0, 5), message.slice(5)])
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: v } }] }) + '\n\n')
        res.end('data: [DONE]\n\n')
      } else res.end(JSON.stringify({ choices: [{ message: { content: message } }] }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><meta charset="utf-8"><title>Local player</title>
 <style>body{margin:0;background:#284957}video{width:100vw;height:100vh}#fs{position:absolute;top:8px;left:8px}</style>
 <div id="player"><video playsinline loop src="/en.wav"></video><button id="fs">full</button></div>
 <script>fs.onclick=()=>player.requestFullscreen();</script>`)
  })
  server.on('upgrade', (req, socket, head) => {
    const accept = () => {
      if (!socket.destroyed)
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
    }
    if (req.url.includes('simulate=hold')) setTimeout(accept, 850)
    else accept()
  })
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const mode = url.searchParams.get('simulate') || 'ok',
      oai = url.pathname.includes('/realtime')
    const report = {
      fromExtension: req.headers.origin?.startsWith('chrome-extension:'),
      start: performance.now(),
      mode,
      oai,
      header: req.headers.authorization === 'Bearer demo',
      protocol: req.headers['sec-websocket-protocol']?.includes('ek_test_ephemeral'),
      estimatedHz: 0,
      frames: 0,
      bytes: 0,
      first: 0,
      nonzero: 0,
      commits: 0,
      closed: false,
      late: false,
    }
    logs.push(report)
    peers.add(ws)
    const send = (o) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(o))
    }
    const event = (kind, id, text) =>
      send(
        oai
          ? {
              type:
                'conversation.item.input_audio_transcription.' +
                (kind === 'partial' ? 'delta' : 'completed'),
              item_id: String(id),
              delta: text,
              transcript: text,
            }
          : { type: kind, sentence_id: String(id), text },
      )
    ws.on('close', () => {
      peers.delete(ws)
      report.closed = true
    })
    ws.on('message', (data, isBinary) => {
      const obj = isBinary ? {} : JSON.parse(data.toString())
      if (['session.update', 'start'].includes(obj.type)) {
        if (mode === 'translate') report.target = obj.session?.audio?.output?.language
        if (mode === 'qwen') report.session = obj.session
        if (mode === 'deny') send({ type: 'error', error: { code: 'denied' }, code: 'denied' })
        else if (mode === 'delayed')
          setTimeout(() => send({ type: oai ? 'session.updated' : 'ready' }), 180)
        else if (mode !== 'no-ready') send({ type: oai ? 'session.updated' : 'ready' })
        return
      }
      if (mode === 'qwen' && obj.type === 'session.finish') {
        report.finished = true
        send({ type: 'session.finished' })
        return
      }
      if (mode === 'translate' && obj.type === 'session.close') {
        report.finished = true
        send({ type: 'session.closed' })
        return
      }
      if (obj.type === 'input_audio_buffer.commit') {
        report.commits++
        return
      }
      if (obj.type === 'finish') {
        if (mode === 'late') event('final', 1, 'only after finish')
        report.late = true
        return
      }
      const buf = isBinary ? data : Buffer.from(obj.audio ?? '', 'base64')
      report.frames++
      report.bytes += buf.length
      if (!report.first) report.first = buf.length
      if (buf.some((x) => x !== 0)) report.nonzero++
      if (buf.length === 1280 && buf.some((x) => x)) {
        let crosses = 0
        for (let i = 2; i < buf.length; i += 2)
          if (buf.readInt16LE(i) > 0 && buf.readInt16LE(i - 2) <= 0) crosses++
        report.estimatedHz = crosses * 25
      }
      if (mode === 'meter') return
      const n = report.frames
      if (mode === 'qwen') {
        if (obj.type !== 'input_audio_buffer.append' || (n !== 10 && n !== 51)) return
        const source = 'in-' + n,
          id = 'out-' + n
        const text = n === 10 ? '你好。' : '蓝天。'
        send({
          type: 'input_audio_buffer.speech_started',
          item_id: source,
          audio_start_ms: n === 10 ? 10 : 3922,
        })
        send({ type: 'input_audio_buffer.speech_stopped', item_id: source, audio_end_ms: n * 100 })
        send({
          type: 'conversation.item.created',
          item: { role: 'assistant', id },
          previous_item_id: source,
        })
        send({ type: 'response.text.delta', item_id: id, event_id: 'd-' + n, delta: text[0] })
        send({ type: 'response.text.done', item_id: id, event_id: 'f-' + n, text })
        return
      }
      if (mode === 'translate') {
        if (obj.type !== 'session.input_audio_buffer.append') return
        if (n === 50 || n === 255) {
          send({ type: 'session.input_transcript.delta', delta: 'Source only.' })
          send({
            type: 'session.output_transcript.delta',
            delta: n === 50 ? 'こんにちは。' : '青い空。',
          })
        }
        return
      }
      if (mode === 'soak' && n % 125 === 1) event('partial', Math.floor(n / 125), 'Live ' + n)
      if (mode === 'soak' && n % 125 === 22) event('final', Math.floor(n / 125), 'Line ' + n)
      if (mode === 'soak') return
      if (mode === 'limit' && n === 2) {
        send({ type: 'error', code: 'rate_limit_exceeded' })
        return
      }
      if (mode === 'broken' && n === 2) {
        ws.send('bad JSON')
        return
      }
      if (mode === 'drop' && n === 8) {
        ws.terminate()
        return
      }
      if (['late', 'ack', 'deny'].includes(mode)) return
      if (mode === 'replay') {
        if (n === 8) {
          event('partial', 1, 'One')
          event('partial', 1, 'One')
        }
        if (n === 10) {
          event('partial', 2, 'Two')
          event('final', 1, 'First.')
        }
        if (n === 12) event('final', 2, 'Second.')
        return
      }
      if (n === 8) event('partial', 1, 'Hello')
      if (n === 16) event('final', 1, 'Hello world.')
      const later = oai ? 255 : 128
      if (n === later) event('partial', 2, 'Blue')
      if (n === later + 14) event('final', 2, 'Blue sky.')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = 'http://127.0.0.1:' + server.address().port
  return {
    logs,
    peers,
    answers,
    activity,
    base,
    ws: base.replace('http', 'ws'),
    close: () => {
      for (const w of peers) w.terminate()
      server.closeAllConnections()
      server.close()
      wss.close()
    },
  }
}
