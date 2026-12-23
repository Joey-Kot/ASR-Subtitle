import { WebSocketServer } from 'ws'
import { createSecureServer } from 'node:http2'
import { execFileSync } from 'node:child_process'
import { X509Certificate, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
export async function dual(dir) {
  const key = join(dir, 'localhost.key'),
    cert = join(dir, 'localhost.crt')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  )
  const crt = await readFile(cert)
  const spki = new X509Certificate(crt).publicKey.export({ type: 'spki', format: 'der' })
  const pin = createHash('sha256').update(spki).digest('base64')
  let upstream = false,
    events,
    count = 0,
    concurrent = false
  const server = createSecureServer({ key: await readFile(key), cert: crt, allowHTTP1: true })
  const wss = new WebSocketServer({ noServer: true })
  const secure = []
  server.on('upgrade', (req, socket, head) =>
    wss.handleUpgrade(req, socket, head, (ws) => {
      const entry = { header: req.headers.authorization === 'Bearer demo', frames: 0 }
      secure.push(entry)
      ws.on('message', (_data, binary) => {
        if (!binary) {
          ws.send('{"type":"ready"}')
          return
        }
        if (++entry.frames === 5) ws.send('{"type":"partial","sentence_id":"s","text":"secured"}')
      })
    }),
  )
  server.on('stream', (stream, headers) => {
    const path = headers[':path']
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
    }
    stream.on('error', () => {})
    if (headers[':method'] === 'OPTIONS') {
      stream.respond(cors)
      stream.end()
      return
    }
    if (path === '/start') {
      stream.respond({ ...cors, 'content-type': 'application/json' })
      stream.end('{"session":"local-1"}')
      return
    }
    if (path === '/down/local-1') {
      events = stream
      stream.respond({ ...cors, 'content-type': 'text/event-stream' })
      stream.write(': connected\n\n')
      return
    }
    if (path === '/up/local-1') {
      upstream = true
      stream.on('data', () => {
        count++
        if (events && upstream && !events.destroyed) {
          concurrent = true
          if (count === 8 || count === 130)
            events.write(
              'data: ' +
                JSON.stringify({
                  type: 'final',
                  sentence_id: count,
                  text: count === 8 ? 'Hello world.' : 'Blue sky.',
                }) +
                '\n\n',
            )
        }
      })
      stream.on('end', () => {
        upstream = false
        if (!stream.destroyed) {
          stream.respond(cors)
          stream.end()
        }
        events?.end()
      })
      return
    }
    stream.respond({ ':status': 404 })
    stream.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    endpoint: 'https://127.0.0.1:' + server.address().port + '/start',
    pin,
    secure,
    stats: () => ({ concurrent, count, upstream }),
    close: () => {
      for (const peer of wss.clients) peer.terminate()
      wss.close()
      server.close()
    },
  }
}
