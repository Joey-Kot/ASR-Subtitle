import { assert, plain, Problem } from '../infra/common'
import { bodyText, eventRecords } from '../infra/http'
import { isDash } from './profile'
import type { Protocol } from './presets'

const stage = '文本 API'
function checked(value: unknown, protocol: Protocol) {
  assert(plain(value), '文本服务返回了无效的消息', stage)
  assert(
    !value.error &&
      value.type !== 'error' &&
      !(isDash(protocol) && value.code) &&
      !(protocol === 'mini_max' && Number(value.base_resp?.status_code ?? 0) !== 0),
    '文本服务返回错误，请检查模型、权限和请求参数',
    stage,
  )
  return value
}
const text = (value: unknown) => (typeof value === 'string' ? value : '')
function blocks(value: unknown) {
  if (!Array.isArray(value)) return text(value)
  let result = ''
  for (const block of value) {
    assert(block?.type !== 'refusal', '文本模型拒绝输出', stage)
    if (block && !block.thought && (!block.type || ['text', 'output_text'].includes(block.type)))
      result += text(block.text)
  }
  return result
}
function finish(reason: unknown, ...valid: string[]) {
  if (reason == null) return false
  assert(typeof reason === 'string' && valid.includes(reason), '模型输出未完成、已截断或被拒绝', stage)
  return true
}

function responsesBody(value: unknown) {
  const data = checked(value, 'responses')
  finish(data.status, 'completed')
  let out = ''
  for (const item of data.output ?? []) {
    if (item.type !== 'message') continue
    finish(item.status, 'completed')
    out += blocks(item.content)
  }
  return out || text(data.output_text)
}

function readBlock(protocol: Protocol, data: Record<string, any>, streaming: boolean) {
  if (protocol === 'gemini') {
    assert(!data.promptFeedback?.blockReason, '文本模型拒绝输入', stage)
    const first = data.candidates?.[0]
    const done = finish(first?.finishReason, 'STOP', 'FINISH_REASON_STOP')
    assert(streaming || done, 'Gemini 未返回完整结果', stage)
    return { content: blocks(first?.content?.parts), done }
  }
  const dash = isDash(protocol)
  const first = (dash ? data.output : data)?.choices?.[0]
  const message = streaming && !dash ? first?.delta : first?.message
  assert(message?.refusal == null, '文本模型拒绝输出', stage)
  const reason = first?.finish_reason
  const done = !(dash && reason === 'null') && finish(reason, 'stop')
  assert(!dash || streaming || done, '百炼未返回完整结果', stage)
  return { content: blocks(message?.content), done }
}

function full(protocol: Protocol, value: unknown) {
  const data = checked(value, protocol)
  if (protocol === 'responses') return responsesBody(data)
  if (protocol === 'messages') {
    finish(data.stop_reason, 'end_turn', 'stop_sequence')
    return blocks(data.content)
  }
  return readBlock(protocol, data, false).content
}

async function stream(protocol: Protocol, response: Response) {
  let output = '',
    messageEnded = false
  for await (const { event, data } of eventRecords(response, true, 2_000_000)) {
    assert(event !== 'error', '文本服务返回了流式错误', stage)
    if (!data.trim() || event === 'ping') continue
    if (data.trim() === '[DONE]') {
      if (protocol === 'chat' || protocol === 'mini_max') return output
      break
    }
    const value = checked(JSON.parse(data), protocol)
    const kind = value.type ?? event
    if (protocol === 'messages') {
      if (kind === 'content_block_start' && value.content_block?.type === 'text')
        output += text(value.content_block.text)
      if (kind === 'content_block_delta' && value.delta?.type === 'text_delta')
        output += text(value.delta.text)
      if (kind === 'message_delta')
        messageEnded = finish(value.delta?.stop_reason, 'end_turn', 'stop_sequence') || messageEnded
      if (kind === 'message_stop' && messageEnded) return output
    } else if (protocol === 'responses') {
      assert(
        ![
          'response.incomplete',
          'response.failed',
          'response.cancelled',
          'response.refusal.delta',
          'response.refusal.done',
        ].includes(kind),
        'Responses 未完成或拒绝输出',
        stage,
      )
      if (kind === 'response.output_text.delta') output += text(value.delta)
      if (kind === 'response.completed') return responsesBody(value.response ?? {}) || output
    } else {
      const block = readBlock(protocol, value, true)
      output += block.content
      if (block.done) return output
    }
  }
  throw new Problem('文本流提前结束，未收到完整输出', stage)
}

export async function readOutput(protocol: Protocol, response: Response, sse: boolean) {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const streamed = mime === 'text/event-stream' || (sse && !mime?.includes('json'))
  let result = (
    streamed ? await stream(protocol, response) : full(protocol, JSON.parse(await bodyText(response)))
  ).trim()
  if (protocol === 'mini_max') {
    while (result.startsWith('<think>')) {
      const end = result.indexOf('</think>')
      assert(end >= 0, 'MiniMax 推理未结束', stage)
      result = result.slice(end + 8).trim()
    }
  }
  assert(result, '文本服务未返回内容', stage)
  return result
}
