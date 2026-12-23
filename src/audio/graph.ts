import type { Frame, NetworkPrefs, SessionPlan } from '../asr/types'
import { Problem, signalTimeout } from '../infra/common'
type Sink = {
  frame: (frame: Frame, commit: boolean, lost: boolean, producedAt: number) => void
  commit: () => void
  fail: (err: Problem) => void
  signal: (sound: boolean, info: { level: number; queueMs: number; queueBytes: number }) => void
}
export function audioPipe(
  stream: MediaStream,
  plan: SessionPlan,
  prefs: NetworkPrefs,
  signal: AbortSignal,
  sink: Sink,
) {
  const audio =
    plan.audio.codec === 'track' ? { ...plan.audio, sampleRate: 16000, channels: 1 } : plan.audio
  let ctx: AudioContext | undefined, worker: Worker | undefined, node: AudioWorkletNode | undefined
  let stale = false,
    disposed = false,
    finish = () => {}
  const stopped = new Promise<void>((res) => (finish = res))
  const release = () => {
    if (disposed) return
    disposed = true
    signal.removeEventListener('abort', release)
    node?.disconnect()
    node?.port.close()
    worker?.terminate()
    void ctx?.close().catch(() => {})
    finish()
  }
  signal.addEventListener('abort', release, { once: true })
  async function start() {
    try {
      signal.throwIfAborted()
      const opts = { sampleRate: audio.sampleRate, sinkId: { type: 'none' } }
      ctx = new AudioContext(opts as AudioContextOptions)
      await ctx.suspend()
      if (ctx.sampleRate !== audio.sampleRate) throw new Problem('浏览器未能使用目标采样率', '音频')
      await ctx.audioWorklet.addModule('reader.worklet.js')
      signal.throwIfAborted()
      worker = new Worker('encoder.worker.js')
      const link = new MessageChannel()
      node = new AudioWorkletNode(ctx, 'tab-reader', {
        channelCountMode: 'explicit',
        channelCount: audio.channels,
        channelInterpretation: 'speakers',
        numberOfOutputs: 1,
        outputChannelCount: [1],
      })
      const ready = new Promise<void>((ok, reject) => {
        const failed = () => {
          const e = new Problem('音频转换失败，请核对采样率、编码器和音频权限', '编码')
          reject(e)
          sink.fail(e)
        }
        worker!.onerror = failed
        node!.onprocessorerror = failed
        worker!.onmessage = ({ data: d }) => {
          if (disposed) return
          switch (d.type) {
            case 'ready':
              ok()
              break
            case 'frame':
              if (performance.timeOrigin + performance.now() - d.producedAt > prefs.bufferMs)
                stale = true
              else {
                sink.frame(d.frame, d.commit, d.lost || stale, d.producedAt)
                stale = false
              }
              worker?.postMessage('ack')
              break
            case 'commit':
              if (!stale) sink.commit()
              break
            case 'signal':
              sink.signal(d.sound, d)
              break
            case 'finished':
              finish()
              break
            case 'error':
              failed()
          }
        }
      })
      worker.postMessage({ audio, prefs, client: plan.spec.turn === 'client', port: link.port1 }, [
        link.port1,
      ])
      await signalTimeout(ready, 4000, signal, '音频工作线程')
      signal.throwIfAborted()
      const workletReady = new Promise<void>((resolve) => {
        node!.port.onmessage = () => resolve()
      })
      node.port.postMessage(link.port2, [link.port2])
      ctx.createMediaStreamSource(stream).connect(node).connect(ctx.destination)
      await ctx.resume()
      await signalTimeout(workletReady, 4000, signal, '采样器')
    } catch (e) {
      release()
      throw e instanceof Problem ? e : new Problem('无法创建音频处理节点', '音频')
    }
  }
  return {
    start,
    release,
    async flush() {
      if (!node || disposed) return
      node.port.postMessage('finish')
      await signalTimeout(stopped, 1500, signal, '编码收尾')
    },
  }
}
