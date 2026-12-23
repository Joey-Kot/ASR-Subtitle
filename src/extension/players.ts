import { PlaybackCaptions, project, type MediaPoint } from '../captions/playback'
import {
  rpc,
  type Drive,
  type InitialVideo,
  type Pair,
  type PairUpdate,
  type PlaybackLabels,
} from './messages'

// Only the page's own main player can supply a controllable media clock.
function video(duration?: number) {
  return Array.from(document.querySelectorAll('video'))
    .filter((v) => v.readyState >= 1 && v.duration > 0 && Number.isFinite(v.duration))
    .filter(
      (v) => duration === undefined || Math.abs(v.duration - duration) <= Math.max(2, duration * 0.001),
    )
    .sort(
      (a, b) =>
        Number(!b.paused) - Number(!a.paused) ||
        b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
    )[0]
}

function watch(v: HTMLVideoElement, signal: AbortSignal, lost: () => void) {
  const observer = new MutationObserver(() => {
    if (!v.isConnected) lost()
  })
  observer.observe(document, { childList: true, subtree: true })
  signal.addEventListener('abort', () => observer.disconnect(), { once: true })
  for (const event of ['emptied', 'error']) v.addEventListener(event, lost, { signal })
}

async function seek(v: HTMLVideoElement, time: number, signal: AbortSignal) {
  if (Math.abs(v.currentTime - time) > 0.03) v.currentTime = time
  if (v.seeking)
    await new Promise<void>((resolve, reject) => {
      function done() {
        clearTimeout(timer)
        v.removeEventListener('seeked', done)
        signal.removeEventListener('abort', done)
        if (signal.aborted || v.seeking) reject()
        else resolve()
      }
      const timer = setTimeout(done, 15000)
      v.addEventListener('seeked', done)
      signal.addEventListener('abort', done)
    })
  signal.throwIfAborted()
  if (Math.abs(v.currentTime - time) > 0.5) throw new Error('seek')
}

export function sourcePlayer(sid: string) {
  const v = video()
  if (!v || v.ended) return
  const initial: InitialVideo = {
    time: v.currentTime,
    duration: v.duration,
    rate: v.playbackRate,
    paused: v.paused,
    muted: v.muted,
    volume: v.volume,
  }
  v.pause()
  const controller = new AbortController(),
    signal = controller.signal
  let cycle = 0,
    playing = false,
    controlled = false,
    serial = 0,
    buffering = false
  function failed() {
    if (!signal.aborted) void rpc('pairFailed', { sid }).catch(() => remove())
  }
  function tick(e?: Event) {
    if (!controlled || signal.aborted || v.seeking) return
    if (e?.type === 'waiting') buffering = true
    if (e?.type === 'playing') buffering = false
    const point: MediaPoint = {
      time: v.currentTime,
      rate: v.playbackRate,
      wall: Date.now(),
      running: !v.paused && !v.ended && !buffering,
      ended: v.ended,
    }
    void rpc('clock', { sid, cycle, point }).catch(() => remove())
  }
  function remove(resume = true) {
    if (signal.aborted) return
    controller.abort()
    v.pause()
    if (controlled) {
      v.playbackRate = initial.rate
      v.muted = initial.muted
      v.volume = initial.volume
    } else if (resume && !initial.paused) void v.play().catch(() => {})
  }
  async function drive(command: Drive) {
    if (signal.aborted || command.cycle < cycle) return false
    const order = ++serial
    cycle = command.cycle
    controlled = true
    playing = command.play
    if (!playing) v.pause()
    if (v.playbackRate !== command.rate) v.playbackRate = command.rate
    try {
      if (command.seek !== undefined) await seek(v, command.seek, signal)
      if (signal.aborted || order !== serial) return false
      if (playing && !v.ended) {
        // tabCapture suppresses local output. Element muting would also mute the input.
        if (v.muted) v.muted = false
        if (!v.volume) v.volume = 1
        tick()
        await v.play()
      }
      tick()
      return true
    } catch {
      if (!signal.aborted && order === serial) failed()
      return false
    }
  }
  watch(v, signal, failed)
  for (const event of ['playing', 'waiting', 'pause', 'timeupdate', 'ended', 'ratechange'])
    v.addEventListener(event, tick, { signal })
  v.addEventListener(
    'play',
    () => {
      if (!playing) v.pause()
    },
    { signal },
  )
  window.addEventListener(
    'pagehide',
    () => {
      void rpc('leaving', { sid }).catch(() => {})
      remove()
    },
    { signal },
  )
  return { initial, drive, remove }
}

function waitForVideo(signal: AbortSignal, duration: number) {
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    const observer = new MutationObserver(check)
    const timer = setTimeout(() => finish(), 20000)
    function finish(v?: HTMLVideoElement) {
      clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('loadedmetadata', check, true)
      document.removeEventListener('durationchange', check, true)
      signal.removeEventListener('abort', stop)
      if (v) resolve(v)
      else reject()
    }
    function stop() {
      finish()
    }
    function check() {
      // MSE can publish a sequence of temporary durations while loading.
      const v = video(duration)
      if (v) finish(v)
    }
    signal.addEventListener('abort', stop)
    observer.observe(document, { childList: true, subtree: true })
    for (const evt of ['loadedmetadata', 'durationchange']) document.addEventListener(evt, check, true)
    check()
  })
}

export function viewerPlayer(
  sid: string,
  pair: Pair,
  signal: AbortSignal,
  button: HTMLButtonElement,
  labels: PlaybackLabels,
  ttl: () => number,
  draw: (text: string) => void,
) {
  const { initial, prefs } = pair
  let v: HTMLVideoElement | undefined, point: MediaPoint | undefined
  const newCaptions = () =>
    new PlaybackCaptions(prefs.offsetMs, pair.defaultOffsetMs, pair.fallbackOffsetMs)
  let captions = newCaptions()
  let cycle = 0,
    online = false,
    filling = true,
    ready = false,
    stalled = false,
    waitingClick = false,
    throttled = false
  let wantPlay = !initial.paused,
    lastDrive = '',
    lastText = '',
    frame = 0,
    timeout = 0,
    seeking = false,
    positioning = false
  const missing = () => {
    if (!signal.aborted) void rpc('pairFailed', { sid }).catch(() => {})
  }
  function render() {
    if (!v || signal.aborted) return
    const text = seeking || filling || waitingClick ? '' : captions.at(v.currentTime, ttl())
    if (text !== lastText) {
      lastText = text
      draw(text)
    }
  }
  function animate() {
    frame = 0
    render()
    if (v && !v.paused && !signal.aborted) frame = requestAnimationFrame(animate)
  }
  function indicate() {
    button.hidden = !(waitingClick || filling || !online)
    if (button.hidden) return
    button.disabled = !waitingClick
    const text = waitingClick
      ? labels.play
      : !point || !online
        ? labels.waiting
        : labels.buffer.replace(
            '{0}',
            String(
              Math.max(
                0,
                Math.ceil(
                  (prefs.leadSeconds - point.time + (v?.currentTime ?? initial.time)) / point.rate,
                ),
              ),
            ),
          )
    if (button.textContent !== text) button.textContent = text
  }
  function drive(play: boolean) {
    if (!v || !ready || seeking || positioning || signal.aborted) return
    const rate = v.playbackRate
    const key = [cycle, play, rate].join(':')
    if (key === lastDrive) return
    lastDrive = key
    const command: Drive = { cycle, play, rate }
    void rpc('drive', { sid, command }).catch(missing)
  }
  function prompt() {
    if (signal.aborted) return
    waitingClick = true
    wantPlay = false
    drive(false)
    indicate()
  }
  function resume() {
    if (!v || signal.aborted) return
    const seq = cycle
    waitingClick = false
    wantPlay = true
    indicate()
    void v.play().catch(() => {
      if (cycle === seq && !filling && wantPlay) prompt()
    })
  }
  function watchdog() {
    clearTimeout(timeout)
    if (filling || (!point?.ended && online && wantPlay && !stalled && !throttled))
      timeout = window.setTimeout(missing, 25000)
  }
  function sync() {
    if (!v || !ready || signal.aborted || seeking || positioning) return
    const lead = point ? project(point, Math.min(Date.now(), point.wall + 400)) - v.currentTime : 0
    const target = prefs.leadSeconds
    if (!online) {
      clearTimeout(timeout)
      if (!v.paused || filling) filling = true
      v.pause()
      drive(false)
    } else if (filling) {
      if (point?.ended || lead >= target - 0.04) {
        filling = false
        if (wantPlay) resume()
        else prompt()
      } else drive(true)
    } else if (point?.ended) {
      clearTimeout(timeout)
      drive(false)
    } else if (!wantPlay || stalled || waitingClick) {
      drive(false)
      clearTimeout(timeout)
    } else if (lead < Math.max(0.35, target * 0.7)) {
      // The source stalled. Never skip unprocessed audio by seeking it forward.
      filling = true
      v.pause()
      drive(true)
      watchdog()
    } else {
      if (lead > target + 0.7) throttled = true
      if (lead <= target + 0.1) throttled = false
      drive(!throttled)
    }
    indicate()
  }
  function update(msg: PairUpdate) {
    if (msg.cycle !== cycle || signal.aborted) return
    if (msg.kind === 'caption') {
      captions.add(msg.data)
      render()
      return
    }
    if (msg.kind === 'ready') {
      if (!captions.resetConnection(msg.connectionId)) return
      render()
      if (online === msg.active) return
      online = msg.active
      if (online) watchdog()
    } else {
      if (point && point.wall > msg.point.wall) return
      if (!point || msg.point.time > point.time) watchdog()
      point = msg.point
      captions.clock.record(point)
    }
    sync()
  }
  function jump() {
    if (!v || !ready || v.seeking || !seeking || signal.aborted) return
    if (v.ended) {
      void rpc('leaving', { sid }).catch(() => {})
      return
    }
    seeking = false
    // Keep rate/play changes local until the source has acknowledged this seek.
    // Otherwise a pause command can supersede it before the ASR cycle advances.
    positioning = true
    const command: Drive = { cycle, play: false, rate: v.playbackRate, seek: v.currentTime }
    void rpc('drive', { sid, command }).then(
      () => {
        if (command.cycle !== cycle || signal.aborted) return
        positioning = false
        sync()
      },
      () => {
        if (command.cycle === cycle) missing()
      },
    )
  }
  async function start() {
    indicate()
    const player = await waitForVideo(signal, initial.duration)
    signal.throwIfAborted()
    v = player
    player.pause()
    player.playbackRate = initial.rate
    player.volume = initial.volume
    player.muted = initial.muted
    await seek(player, initial.time, signal)
    signal.throwIfAborted()
    watch(player, signal, missing)
    ready = true
    button.onclick = resume
    player.addEventListener(
      'play',
      () => {
        wantPlay = true
        waitingClick = false
        if (filling || seeking || !online) player.pause()
        else {
          stalled = false
          sync()
          watchdog()
        }
      },
      { signal },
    )
    player.addEventListener(
      'pause',
      () => {
        if (!filling && !seeking && !player.ended && player.paused) {
          wantPlay = false
          stalled = false
          sync()
        }
      },
      { signal },
    )
    player.addEventListener(
      'playing',
      () => {
        stalled = false
        if (!frame) animate()
        sync()
      },
      { signal },
    )
    player.addEventListener(
      'waiting',
      () => {
        if (!filling && !seeking && !player.paused) {
          stalled = true
          sync()
        }
      },
      { signal },
    )
    player.addEventListener(
      'timeupdate',
      () => {
        render()
        sync()
      },
      { signal },
    )
    player.addEventListener('ratechange', sync, { signal })
    player.addEventListener(
      'seeking',
      () => {
        if (seeking) return
        seeking = true
        cycle++
        captions = newCaptions()
        point = undefined
        online = waitingClick = stalled = throttled = false
        filling = true
        player.pause()
        render()
        indicate()
        // Stop sending audio from the previous position while the seek loads.
        void rpc('drive', {
          sid,
          command: { cycle: cycle - 1, play: false, rate: player.playbackRate },
        }).catch(missing)
        watchdog()
      },
      { signal },
    )
    player.addEventListener('seeked', jump, { signal })
    player.addEventListener('ended', () => void rpc('leaving', { sid }).catch(() => {}), { signal })
    sync()
    watchdog()
  }
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame)
    clearTimeout(timeout)
    button.onclick = null
    if (ready && v && filling && wantPlay && !v.ended) void v.play().catch(() => {})
  })
  void start().catch(missing)
  return {
    update,
    render,
    offset(ms: number, defaultMs: number, fallbackMs: number) {
      prefs.offsetMs = ms
      pair.defaultOffsetMs = defaultMs
      pair.fallbackOffsetMs = fallbackMs
      captions.setOffset(ms, defaultMs, fallbackMs)
      render()
    },
    language(next: PlaybackLabels) {
      labels = next
      indicate()
    },
    video: () => v,
  }
}
