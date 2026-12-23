import { Problem } from '../infra/common'
export interface Source {
  stream: MediaStream
  start: () => void
  release: () => void
  duration: number
  first: number
  second: number
}
export async function capture(
  id: string,
  signal: AbortSignal,
  end: () => void,
  monitor = true,
): Promise<Source> {
  let stream: MediaStream | undefined, ctx: AudioContext | undefined
  function release() {
    signal.removeEventListener('abort', release)
    stream?.getTracks().forEach((t) => {
      t.onended = null
      t.stop()
    })
    void ctx?.close().catch(() => {})
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: id },
      } as MediaTrackConstraints,
      video: false,
    })
    signal.throwIfAborted()
    signal.addEventListener('abort', release, { once: true })
    const track = stream.getAudioTracks()[0]
    track.onended = end
    if (monitor) {
      ctx = new AudioContext()
      ctx.createMediaStreamSource(stream).connect(ctx.destination)
      await ctx.resume()
    }
    signal.throwIfAborted()
    return { stream, start() {}, release, duration: 0, first: 0, second: 0 }
  } catch {
    release()
    throw new Problem('无法捕获此标签页的声音，检查页面权限和共享状态', '捕获')
  }
}
export async function sample(lang: 'zh' | 'en', signal: AbortSignal, end: () => void): Promise<Source> {
  const ctx = new AudioContext()
  const origin = ctx.createBufferSource(),
    dest = ctx.createMediaStreamDestination()
  let stopped = false
  function release() {
    if (stopped) return
    stopped = true
    signal.removeEventListener('abort', release)
    origin.onended = null
    origin.disconnect()
    dest.stream.getTracks().forEach((t) => t.stop())
    void ctx.close().catch(() => {})
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    const resp = await fetch('samples/' + (lang === 'en' ? 'en' : 'zh') + '.wav', { signal })
    const buf = await ctx.decodeAudioData(await resp.arrayBuffer())
    signal.throwIfAborted()
    origin.buffer = buf
    origin.connect(dest)
    origin.onended = end
    await ctx.resume()
    return {
      stream: dest.stream,
      start() {
        origin.start()
      },
      duration: buf.duration,
      // Speech onsets measured in the bundled WAVs, not the start of the silence padding.
      first: lang === 'en' ? 0.01 : 0.04,
      second: lang === 'en' ? 3.922 : 4.881,
      release,
    }
  } catch {
    release()
    throw new Problem('无法打开内置语音样本', '测试')
  }
}
