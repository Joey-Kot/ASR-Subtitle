import type { Language } from '../infra/language'
import { translator } from './locale'
import { compile } from '../asr/spec'
import { assert, explain, Problem, uuid, accessFor } from '../infra/common'
import {
  keyFor,
  load,
  modify,
  playbackOffsets,
  restrict,
  tuningKey,
  type Settings,
} from '../infra/storage'
import {
  rpc,
  trusted,
  type Status,
  type Target,
  type Page,
  type PairUpdate,
  type Launch,
  type Command,
  protocolVersion,
} from './messages'
import type { CaptionStyle } from '../captions/style'
import { offsetStepMs } from '../captions/playback'
const { t: label, diagnostic, setLocale } = translator()
const api = chrome.runtime
const dnr = chrome.declarativeNetRequest
const studio = (action: Command, data: object = {}) => rpc(action, data, 'studio')
const hasStudio = async () =>
  !!(await api.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] })).length
let creating: Promise<void> | undefined
let closing: Promise<void> | undefined
async function ensureStudio() {
  clearTimeout(closeTimer)
  if (closing) await closing
  if (!creating)
    creating = (async () => {
      if (!(await hasStudio()))
        await chrome.offscreen.createDocument({
          url: 'offscreen.html',
          reasons: [
            chrome.offscreen.Reason.USER_MEDIA,
            chrome.offscreen.Reason.WORKERS,
            chrome.offscreen.Reason.WEB_RTC,
          ],
          justification:
            'Capture one tab, restore playback and stream audio to the selected caption service.',
        })
      await studio('snapshot')
    })().finally(() => {
      creating = undefined
    })
  await creating
}
async function snapshot(): Promise<Status[]> {
  return (await hasStudio()) ? studio('snapshot') : []
}
const titles = new Map<number, string>()
function floatingLabels() {
  return {
    button: label('字幕浮窗'),
    failure: label('无法打开浮窗'),
    playback: {
      buffer: label('提前识别中 · 还需 {0} 秒'),
      play: label('点击播放'),
      waiting: label('正在准备双标签页'),
      offset: label('字幕偏移'),
      earlier: label('字幕提前 {0} ms', offsetStepMs),
      later: label('字幕延后 {0} ms', offsetStepMs),
      reset: label('恢复默认偏移：{0}'),
      unsaved: label('偏移未保存'),
    },
  }
}
async function applyLanguage(language: Language) {
  setLocale(language)
  const changes: Promise<unknown>[] = [chrome.action.setTitle({ title: label('开启实时字幕') })]
  for (const [tabId, title] of titles)
    changes.push(chrome.action.setTitle({ tabId, title: diagnostic(title) }))
  if (current) changes.push(screen(current, 'language', { labels: floatingLabels() }))
  await Promise.allSettled(changes)
}
async function badge(tabId: number, text: string, title: string) {
  titles.set(tabId, title)
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setTitle({ tabId, title: diagnostic(title) }),
    chrome.action.setBadgeBackgroundColor({
      tabId,
      color: text === '!' ? '#CB384F' : text === '…' ? '#AD6D0C' : '#08795D',
    }),
  ]).catch(() => {
    titles.delete(tabId)
  })
}
function tab(target: Page & { sid: string }, action: string, data: object = {}) {
  return chrome.tabs.sendMessage(
    target.tabId,
    { version: protocolVersion, sid: target.sid, action, ...data },
    { documentId: target.documentId },
  )
}
async function screen(t: Target, action: string, data: object = {}) {
  if (!t.pair) return tab(t, action, data)
  const viewer = t.pair.viewer
  if (viewer?.documentId) return tab({ ...viewer, sid: t.sid }, action, data)
}
function paired(t: Target, id: number) {
  return t.tabId === id || t.pair?.viewer?.tabId === id
}
function matches(page: Page | undefined, sender: chrome.runtime.MessageSender) {
  return !!page && sender.tab?.id === page.tabId && sender.documentId === page.documentId
}
const joining = new Set<string>()
async function forward(t: Target, update: PairUpdate) {
  if (closed.has(t.sid)) return
  await screen(t, 'pair', { update }).catch(() => stop(t, '观看页已断开'))
}
let current: Target | undefined
let expected: number | null | undefined
let intent = 0,
  pending = 0
let handling = Promise.resolve()
let scheduled = Promise.resolve()
const hadTest = new Map<string, string>()
// Jobs awaiting permission or capture are not yet visible in the offscreen snapshot.
const starting = new Map<string, string>()
let closeTimer: ReturnType<typeof setTimeout> | undefined
const closed = new Set<string>()
function markClosed(sid: string) {
  closed.add(sid)
  if (closed.size > 100) closed.delete(closed.values().next().value!)
}
function releaseDocument() {
  clearTimeout(closeTimer)
  closeTimer = setTimeout(async () => {
    const busy = () => creating || closing || pending || current || hadTest.size
    if (busy()) return
    try {
      if (!(await hasStudio()) || (await studio('snapshot')).length || busy()) return
      closing = chrome.offscreen
        .closeDocument()
        .catch(() => {})
        .finally(() => {
          closing = undefined
        })
      await closing
    } catch {
      // The document can disappear between the context lookup and snapshot.
    }
  }, 800)
}
async function detach(t: Target, err?: string) {
  markClosed(t.sid)
  if (current?.sid === t.sid) {
    current = undefined
    if (expected === t.tabId) expected = null
    await chrome.storage.session.remove('binding')
  }
  await tab(t, 'remove', { resume: !t.pair?.viewer }).catch(() => {})
  if (t.pair?.viewer) {
    await screen(t, 'remove').catch(() => {})
    const id = t.pair.viewer.tabId
    if (!current || !paired(current, id)) await badge(id, err ? '!' : '', err || '开启实时字幕')
  }
  if (current?.tabId !== t.tabId) await badge(t.tabId, err ? '!' : '', err || '开启实时字幕')
}
async function stop(t: Target, err?: string) {
  if (closed.has(t.sid)) return
  // The offscreen snapshot predates tabs.duplicate and has no viewer binding.
  if (current?.sid === t.sid) t = current
  markClosed(t.sid)
  // Pause the source before tabCapture releases its suppression of local sound.
  if (t.pair) await tab(t, 'remove', { resume: !t.pair.viewer }).catch(() => {})
  if (await hasStudio()) await studio('stop', { sid: t.sid }).catch(() => {})
  await detach(t, err)
  releaseDocument()
}
async function sendStyle(t: Target, style: CaptionStyle) {
  await screen(t, 'style', { style })
  if (await hasStudio()) await studio('ttl', { sid: t.sid, ttl: style.ttl })
}
async function publishOffset(config: Settings, key = tuningKey(config.selected)) {
  const offsets = playbackOffsets(config, key)
  const options = api.sendMessage({
    version: protocolVersion,
    to: 'options',
    action: 'offset',
    key,
    tuning: config.tunings[key],
    ...offsets,
  })
  await Promise.allSettled([
    options,
    current?.pair?.tuningKey === key && screen(current, 'offset', offsets),
  ])
}
async function progress(s: Status) {
  const t = current
  if (!t || closed.has(t.sid) || s.target?.sid !== t.sid) return
  if (['failed', 'stopped'].includes(s.state)) {
    await detach(t, s.state === 'failed' ? s.phase : undefined)
    releaseDocument()
    return
  }
  await badge(t.tabId, s.state === 'connecting' ? '…' : 'CC', s.phase + ' · 点击关闭')
  if (t.pair) {
    if (joining.has(t.sid)) return
    if (!t.pair.viewer) {
      if (s.state === 'active') {
        joining.add(t.sid)
        void openViewer(t)
          .catch(() => stop(t, '无法打开观看页，请检查网站权限和播放器'))
          .finally(() => joining.delete(t.sid))
      }
      return
    }
    if (!t.pair.viewer.documentId) return stop(t, '观看页已断开')
    await viewerStatus(t, s)
    return
  }
  if (s.view)
    try {
      await tab(t, 'draw', { view: s.view })
    } catch {
      if (current?.sid === t.sid) await stop(t)
    }
}
async function viewerStatus(t: Target, s: Status) {
  const viewer = t.pair?.viewer
  if (!viewer || current?.sid !== t.sid || closed.has(t.sid)) return
  await badge(viewer.tabId, s.state === 'active' ? 'CC' : '…', s.phase + ' · 点击关闭')
  await forward(t, {
    kind: 'ready',
    cycle: s.cycle ?? 0,
    connectionId: s.connectionId ?? 0,
    active: s.state === 'active',
  })
}
function loaded(tabId: number) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => done(false), 25000)
    function done(ok: boolean) {
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(removed)
      if (ok) resolve()
      else reject()
    }
    function updated(id: number, info: { status?: string }) {
      if (id === tabId && info.status === 'complete') done(true)
    }
    function removed(id: number) {
      if (id === tabId) done(false)
    }
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onRemoved.addListener(removed)
    void chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === 'complete' && tab.url !== 'about:blank') done(true)
      },
      () => done(false),
    )
  })
}
function siteFor(raw?: string) {
  if (!raw || !/^https?:\/\//.test(raw)) return ''
  const url = new URL(raw)
  return url.protocol + '//' + url.hostname + '/*'
}
async function openViewer(t: Target) {
  const pair = t.pair!
  const live = () => current?.sid === t.sid && !closed.has(t.sid)
  const copy = await chrome.tabs.duplicate(t.tabId)
  if (!live()) return
  assert(copy?.id !== undefined, '观看页已断开')
  const viewer = (pair.viewer = { tabId: copy.id, documentId: '' })
  await chrome.storage.session.set({ binding: t })
  await chrome.tabs.update(viewer.tabId, { active: true })
  await badge(viewer.tabId, '…', '正在准备双标签页')
  await loaded(viewer.tabId)
  if (!live()) return
  assert(siteFor((await chrome.tabs.get(viewer.tabId)).url) === pair.site, '观看页已断开')
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: viewer.tabId },
    files: ['content.js'],
  })
  if (!live()) return
  assert(result?.documentId, '观看页已断开')
  viewer.documentId = result.documentId
  await chrome.storage.session.set({ binding: t })
  const config = await load()
  const offsets = playbackOffsets(config, pair.tuningKey)
  pair.prefs.offsetMs = offsets.offsetMs
  pair.defaultOffsetMs = offsets.defaultOffsetMs
  pair.fallbackOffsetMs = offsets.fallbackOffsetMs
  if (!live()) return
  assert(await screen(t, 'mount', { labels: floatingLabels(), pair }), '字幕加载失败')
  await screen(t, 'style', { style: config.style })
  const latest = (await snapshot()).find((s) => s.sid === t.sid)
  if (latest) await viewerStatus(t, latest)
}
const locks = new Map<number, { url: string; timer: ReturnType<typeof setTimeout> }>()
async function unlock(rule: number) {
  if (!locks.has(rule)) return
  await dnr.updateSessionRules({ removeRuleIds: [rule] })
  clearTimeout(locks.get(rule)?.timer)
  locks.delete(rule)
}
async function install(url: string, name: string, value: string) {
  assert(
    url.startsWith('wss://') || /^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/])/.test(url),
    '不允许不安全的握手头',
  )
  assert(![...locks.values()].some((x) => x.url === url), '同一端点正在握手，请稍后重试')
  const id = 1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 1000000000)
  const regexFilter = '^' + url.replace(/[.*+?^$`{}()|[\]\\]/g, '\\$&') + '$'
  const timer = setTimeout(() => void unlock(id).catch(() => {}), 15000)
  locks.set(id, { url, timer })
  try {
    await dnr.updateSessionRules({
      addRules: [
        {
          id,
          priority: 1,
          condition: {
            regexFilter,
            isUrlFilterCaseSensitive: true,
            initiatorDomains: [api.id],
            resourceTypes: [dnr.ResourceType.WEBSOCKET],
          },
          action: {
            type: dnr.RuleActionType.MODIFY_HEADERS,
            requestHeaders: [{ header: name, operation: dnr.HeaderOperation.SET, value }],
          },
        },
      ],
    })
    return id
  } catch {
    clearTimeout(timer)
    locks.delete(id)
    throw new Problem('浏览器不支持当前握手头或缺少主机权限')
  }
}
const restored = (async () => {
  await restrict()
  await load()
    .then((c) => applyLanguage(c.language))
    .catch(() => {})
  if (dnr) {
    const stale = await dnr.getSessionRules()
    if (stale.length) await dnr.updateSessionRules({ removeRuleIds: stale.map((x) => x.id) })
  }
  const previous = (await chrome.storage.session.get('binding')).binding as Target | undefined
  const statuses = await snapshot().catch(() => [] as Status[])
  const live = statuses.find((x) => x.target)
  for (const s of statuses) if (s.owner) hadTest.set(s.sid, s.owner)
  current = previous && previous.sid === live?.sid ? previous : live?.target
  expected = current?.tabId ?? null
  if (previous && previous.sid !== current?.sid) await detach(previous)
  if (live) await progress(live)
})()
async function allowed(endpoint: string, exchange = false) {
  return chrome.permissions.contains({ origins: accessFor(endpoint, exchange) })
}
// Keep the permission request in the Chrome API callback of the actual
// click. Waiting for the intent queue (or an IndexedDB read) loses the gesture.
function requestSite(clicked: chrome.tabs.Tab) {
  const site = siteFor(clicked.url)
  if (!site || (current && paired(current, clicked.id!))) return Promise.resolve('')
  return new Promise<string>((resolve) => {
    chrome.storage.local.get(['config', 'pairedTabs'], (store) => {
      const config = store.config as Settings | undefined
      const enabled = config ? config.selected && config.playback?.enabled : store.pairedTabs
      if (api.lastError || !enabled) return resolve('')
      void chrome.permissions.request({ origins: [site] }).then(
        (ok) => resolve(ok ? site : ''),
        () => resolve(''),
      )
    })
  })
}
async function launchTab(
  sid: string,
  tabId: number,
  operation: number,
  site: string,
  access: Promise<string>,
) {
  const config = await load(),
    profile = config.selected
  if (!profile) {
    await api.openOptionsPage()
    throw new Problem('请先配置并选用 ASR 连接')
  }
  starting.set(sid, profile.id)
  const cancelled = () => operation !== intent || !starting.has(sid) || closed.has(sid)
  const prior = config.tests[tuningKey(profile)]
  if (prior?.revision === profile.revision && prior.late) {
    await api.openOptionsPage()
    throw new Problem('上次测试仅在输入结束后返回文字，请核对协议后重试')
  }
  const token = await keyFor(profile)
  if (cancelled()) return
  if (profile.spec.auth.kind !== 'none' && !token) {
    await api.openOptionsPage()
    throw new Problem('请重新填写会话密钥')
  }
  const plan = compile(profile, token)
  if (config.playback.enabled) {
    assert(site, '双标签页模式需要可跳转的网页视频')
    const ok = (await access) === site || (await chrome.permissions.contains({ origins: [site] }))
    assert(ok, '请允许访问视频网站以控制观看页')
    if (cancelled()) return
    assert(siteFor((await chrome.tabs.get(tabId)).url) === site, '观看页已断开')
  }
  if (!(await allowed(plan.endpoint, plan.spec.auth.kind === 'openai'))) {
    await api.openOptionsPage()
    throw new Problem('请在设置页重新授权服务地址')
  }
  if (cancelled()) return
  await badge(tabId, '…', '准备实时字幕')
  const [result] = await chrome.scripting
    .executeScript({ target: { tabId }, files: ['content.js'] })
    .catch(() => {
      throw new Problem('此页面无法挂载字幕，请在普通视频网页中使用')
    })
  assert(result?.documentId, '网页已切换，请重新点击')
  const t: Target = { tabId, documentId: result.documentId, sid }
  let success = false
  try {
    if (cancelled()) return
    if (config.playback.enabled) {
      const initial = await tab(t, 'source')
      assert(initial, '双标签页模式需要可跳转的网页视频')
      const { defaultOffsetMs, fallbackOffsetMs } = playbackOffsets(config)
      t.pair = {
        site,
        initial,
        prefs: config.playback,
        tuningKey: tuningKey(profile),
        defaultOffsetMs,
        fallbackOffsetMs,
      }
    } else {
      assert(await tab(t, 'mount', { labels: floatingLabels() }), '字幕加载失败')
      await tab(t, 'style', { style: config.style })
    }
    if (cancelled()) return
    await ensureStudio()
    // A storage read that began before deletion can return after it. Check
    // membership before taking over, without replacing the launch snapshot.
    if (!(await load()).providers.some((p) => p.id === profile.id)) return
    if (cancelled()) return
    if (current) await stop(current)
    if (cancelled()) return
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId })
    if (cancelled()) return
    assert(await tab(t, 'alive'), '页面已更新')
    if (cancelled()) return
    current = t
    await chrome.storage.session.set({ binding: t })
    if (cancelled()) return
    await studio('launch', {
      job: { sid: t.sid, target: t, streamId, plan, prefs: config.net, ttl: config.style.ttl },
    })
    success = starting.has(sid)
  } finally {
    if (!success) {
      if (current?.sid === t.sid) await stop(t)
      else await detach(t)
    }
  }
}
chrome.action.onClicked.addListener((clicked) => {
  const id = clicked.id
  if (id === undefined) return
  const access = requestSite(clicked)
  handling = handling
    .then(async () => {
      await restored
      const sourceId = current && paired(current, id) ? current.tabId : id
      expected = expected === sourceId ? null : sourceId
      const rev = ++intent,
        want = expected
      pending++
      scheduled = scheduled
        .then(async () => {
          if (rev !== intent) return
          if (want === null) {
            if (current && paired(current, id)) await stop(current)
            return
          }
          if (current?.tabId !== want) {
            const sid = uuid()
            try {
              await launchTab(sid, want, rev, siteFor(clicked.url), access)
            } finally {
              starting.delete(sid)
            }
          }
        })
        .catch(async (e) => {
          if (rev === intent) await badge(id, '!', explain(e, '启动'))
        })
        .finally(() => {
          pending--
          if (rev === intent) expected = current?.tabId ?? null
          releaseDocument()
        })
    })
    .catch(() => badge(id, '!', '后台初始化失败，请重载扩展'))
})
async function verifyTarget(tabId: number) {
  await restored
  const t = current
  if (!t || !paired(t, tabId) || (joining.has(t.sid) && tabId !== t.tabId)) return
  try {
    if ((await (t.tabId === tabId ? tab(t, 'alive') : screen(t, 'alive'))) && (await hasStudio())) return
  } catch {}
  if (current?.sid === t.sid) await stop(t)
}
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.status === 'complete') void verifyTarget(id)
})
chrome.tabs.onRemoved.addListener((id) => {
  titles.delete(id)
  void restored.then(() => {
    if (current && paired(current, id)) return stop(current)
  })
})
chrome.tabs.onReplaced.addListener((_, id) => void verifyTarget(id))
chrome.permissions.onRemoved.addListener(
  () =>
    void restored
      .then(async () => {
        for (const s of await snapshot()) {
          if (
            current?.pair &&
            s.sid === current.sid &&
            !(await chrome.permissions.contains({ origins: [current.pair.site] }))
          ) {
            await stop(current)
            continue
          }
          if (!s.access || (await chrome.permissions.contains({ origins: s.access }))) continue
          if (s.target) await stop(s.target)
          else await studio('stop', { sid: s.sid })
        }
      })
      .catch(() => {
        if (current) void stop(current)
      }),
)
api.onConnect.addListener((port) => {
  if (port.name === 'studio' && trusted(port.sender!, 'offscreen.html')) {
    port.onDisconnect.addListener(() => {
      if (closing) return
      // A new test can already be in preflight by the time this timer fires.
      const target = current
      const tests = [...hadTest.keys()]
      const rules = [...locks.keys()]
      setTimeout(async () => {
        if (await hasStudio()) return
        if (target && current?.sid === target.sid)
          await detach(target, '离屏音频页已关闭，请重新点击开启')
        for (const sid of tests) {
          if (!hadTest.delete(sid)) continue
          void api
            .sendMessage({
              version: protocolVersion,
              to: 'options',
              action: 'progress',
              status: { sid, state: 'failed', phase: '离屏音频页已关闭' },
            })
            .catch(() => {})
        }
        for (const id of rules) await unlock(id).catch(() => {})
      }, 180)
    })
    return
  }
  if (port.name !== 'options' || !trusted(port.sender!, 'options.html')) return
  const owner = port.sender!.documentId
  port.onDisconnect.addListener(async () => {
    for (const [sid, doc] of hadTest)
      if (doc === owner) {
        hadTest.delete(sid)
        if (await hasStudio()) await studio('stop', { sid }).catch(() => {})
      }
    releaseDocument()
  })
})
async function handle(m: any, sender: chrome.runtime.MessageSender) {
  await restored
  assert(sender.id === api.id, '未授权的来源')
  if (trusted(sender, 'offscreen.html')) {
    if (m.action === 'progress') return progress(m.status)
    if (m.action === 'caption' && current?.pair && current.sid === m.sid) {
      return forward(current, { kind: 'caption', cycle: m.cycle, data: m.data })
    }
    if (m.action === 'released') {
      hadTest.delete(m.sid)
      releaseDocument()
      return
    }
    if (m.action === 'install') return install(m.url, m.name, m.value)
    if (m.action === 'unlock') return unlock(m.rule)
  } else if (trusted(sender, 'options.html')) {
    if (m.action === 'load') return load()
    if (m.action === 'diagnostics')
      return current && (await hasStudio()) ? studio('diagnostics', { sid: current.sid }) : null
    if (m.action === 'update') {
      const c = await modify(m.op, m.payload)
      if (m.op === 'language') await applyLanguage(c.language)
      if (m.op === 'style' && current) await sendStyle(current, c.style).catch(() => {})
      if (m.op === 'net' && m.payload.playback) await publishOffset(c)
      if (
        m.op === 'report' &&
        m.payload.report?.passed &&
        m.payload.report.calibration &&
        c.tests[tuningKey(m.payload)]?.revision === m.payload.revision
      )
        await publishOffset(c, tuningKey(m.payload))
      if (m.op === 'delete') {
        for (const [sid, id] of starting) if (id === m.payload.id) starting.delete(sid)
        for (const s of await snapshot()) {
          if (s.profileId !== m.payload.id) continue
          if (s.target) await stop(s.target)
          else await studio('stop', { sid: s.sid })
        }
      }
      return c
    }
    if (m.action === 'previewStyle') {
      if (current) await sendStyle(current, m.style)
      return
    }
    if (m.action === 'probe') {
      // Register before the first await: cancellation or a closing options
      // page must invalidate even a probe waiting for settings/permissions.
      hadTest.set(m.sid, sender.documentId!)
      starting.set(m.sid, m.row.id)
      try {
        const c = await load(),
          plan = compile(m.row, m.token)
        assert(
          !m.row.revision || c.providers.some((p) => p.id === plan.profileId),
          'Provider 已变更，请刷新',
        )
        assert(await allowed(plan.endpoint, plan.spec.auth.kind === 'openai'), '尚未取得主机权限')
        if (!hadTest.has(m.sid)) return
        assert(starting.has(m.sid), 'Provider 已变更，请刷新')
        const job: Launch & { ttl: number } = {
          sid: m.sid,
          owner: sender.documentId,
          lang: m.lang,
          plan,
          prefs: c.net,
          ttl: c.style.ttl,
        }
        await ensureStudio()
        assert(starting.has(m.sid), 'Provider 已变更，请刷新')
        if (hadTest.has(job.sid)) await studio('launch', { job })
        else releaseDocument()
      } catch (e) {
        hadTest.delete(m.sid)
        releaseDocument()
        throw e
      } finally {
        starting.delete(m.sid)
      }
      return
    }
    if (m.action === 'cancelProbe') {
      if (!hadTest.has(m.sid)) return
      assert(hadTest.get(m.sid) === sender.documentId, '无权取消其他测试')
      hadTest.delete(m.sid)
      if (await hasStudio()) await studio('stop', { sid: m.sid })
      releaseDocument()
      return
    }
  } else if (
    current &&
    (matches(current, sender) || matches(current.pair?.viewer, sender)) &&
    m.sid === current.sid
  ) {
    const t = current
    if (m.action === 'leaving' || m.action === 'lost') return stop(t)
    if (t.pair) {
      if (m.action === 'sourceChanged' || m.action === 'pairFailed')
        return stop(t, '无法同步两个播放器，请检查播放权限和视频进度')
      if (m.action === 'clock' && matches(t, sender))
        return forward(t, { kind: 'clock', cycle: m.cycle, point: m.point })
      if (m.action === 'offset' && matches(t.pair.viewer, sender) && !closed.has(t.sid)) {
        const key = t.pair.tuningKey
        const saved = await modify('offset', { step: m.step, key })
        return publishOffset(saved, key)
      }
      if (m.action === 'drive' && matches(t.pair.viewer, sender)) {
        const ok = await tab(t, 'drive', { command: m.command })
        if (ok && m.command.seek !== undefined && current?.sid === t.sid)
          await studio('reposition', { sid: m.sid, cycle: m.command.cycle })
        return
      }
    }
    if (m.action === 'sourceChanged' && (await hasStudio())) return studio('clear', { sid: m.sid })
  }
  throw new Problem('操作不可用')
}
api.onMessage.addListener((m, sender, reply) => {
  if (m?.to !== 'bg' || m.version !== protocolVersion) return
  void handle(m, sender).then(
    (value) => reply({ ok: true, value }),
    (err) => reply({ ok: false, error: explain(err) }),
  )
  return true
})
