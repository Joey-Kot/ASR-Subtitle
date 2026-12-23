// Local-only responses selected by the actual route, not by the client's preset ID.
export function serveText(req, res, url, input, lab, message = '{"ok":true}') {
  const path = url.pathname
  const body = JSON.parse(input)
  const headers = req.headers
  const stream = headers.accept === 'text/event-stream' && !url.searchParams.has('reply-json')
  const auth = ['authorization', 'api-key', 'x-api-key', 'x-goog-api-key'].filter(
    (name) => headers[name] === (name === 'authorization' ? 'Bearer ' : '') + 'test-model-key',
  )
  lab.push({
    path: path + url.search,
    body,
    auth,
    extra: headers['x-custom-key'] === 'test-aux',
    tenant: headers['x-tenant'],
    version: headers['anthropic-version'],
    dash: headers['x-dashscope-sse'],
    accept: headers.accept,
  })
  const first = message.slice(0, 4),
    rest = message.slice(4)
  const json = (data) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  const send = (data, event = '') =>
    res.write((event ? 'event: ' + event + '\r\n' : '') + 'data: ' + JSON.stringify(data) + '\r\n\r\n')
  if (stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(': hello\r\n\r\nevent: ping\r\ndata: ping\r\n\r\n')
  }
  if (path.endsWith('/responses')) {
    const result = {
      status: 'completed',
      output: [
        { type: 'reasoning', content: [{ text: 'hidden' }] },
        { type: 'message', content: [{ type: 'output_text', text: message }] },
      ],
    }
    if (!stream) return json(result)
    send({ delta: first }, 'response.output_text.delta')
    send({ type: 'response.output_text.delta', delta: rest })
    send({ type: 'response.completed', response: result })
  } else if (path.endsWith('/messages')) {
    if (!stream)
      return json({
        content: [
          { type: 'thinking', text: 'hidden' },
          { type: 'text', text: message },
        ],
        stop_reason: 'end_turn',
      })
    send({ type: 'content_block_start', content_block: { type: 'text', text: first } })
    send({ delta: { type: 'thinking_delta', thinking: 'hidden' } }, 'content_block_delta')
    send({ delta: { type: 'text_delta', text: rest } }, 'content_block_delta')
    send({ delta: { stop_reason: 'end_turn' } }, 'message_delta')
    send({}, 'message_stop')
  } else if (/:(streamG|g)enerateContent$/.test(path)) {
    const chunk = (s, reason) => ({
      candidates: [
        { content: { parts: [{ thought: true, text: 'hide' }, { text: s }] }, finishReason: reason },
      ],
    })
    if (!stream) return json(chunk(message, 'STOP'))
    send(chunk(first))
    send(chunk(rest, 'STOP'))
  } else if (path.endsWith('/generation')) {
    const chunk = (s, reason) => ({
      output: {
        choices: [
          {
            finish_reason: reason,
            message: { content: path.includes('multimodal-generation') ? [{ text: s }] : s },
          },
        ],
      },
    })
    if (!stream) return json(chunk(message, 'stop'))
    send(chunk(first, 'null'))
    send(chunk(rest, 'stop'))
  } else if (path.endsWith('/chat/completions') || path.endsWith('/text/chatcompletion_v2')) {
    const prefix = path.endsWith('chatcompletion_v2') ? '<think>hidden</think>' : ''
    if (!stream)
      return json({
        choices: [
          { finish_reason: 'stop', message: { content: prefix + message, reasoning_content: 'hidden' } },
        ],
      })
    send({ choices: [{ delta: { content: prefix + first, reasoning_content: 'hidden' } }] })
    send({ choices: [{ delta: { content: rest }, finish_reason: 'stop' }] })
    res.write('data: [DONE]\r\n\r\n')
  } else return res.end('unknown endpoint')
  res.end()
}
