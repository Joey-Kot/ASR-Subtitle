import { defaultStyle, styleFrom, type CaptionStyle } from '../captions/style'
import { offsetStepMs, playbackDefaults, playbackRanges, type PlaybackPrefs } from '../captions/playback'
import { calibratedOffset, fallbackOffset, type Calibration, type Tuning } from '../captions/calibration'
import { type NetworkPrefs, netRanges, netDefaults, type Profile } from '../asr/types'
import {
  authFor,
  credentialHeaders,
  checkText,
  textKeys,
  textURL,
  type TextProfile,
  type TextKeys,
} from '../text-api/profile'
import { validate, compile, resolveEndpoint } from '../asr/spec'
import { isLanguage, type Language } from './language'
import { assert, Problem, urlOf } from './common'
export type Entry = Profile | TextProfile
export interface Report {
  late?: boolean
  revision: number
  passed: boolean
  at: number
  lang: string
  latency?: number
  calibration?: Calibration
}
export const themes = ['system', 'light', 'dark'] as const
export type Theme = (typeof themes)[number]
export interface Settings {
  version: 1
  language: Language
  theme: Theme
  providers: Profile[]
  selected: Profile | null
  texts: TextProfile[]
  textId: string
  draft: Profile | null
  style: CaptionStyle
  playback: PlaybackPrefs
  tunings: Record<string, Tuning>
  net: NetworkPrefs
  tests: Record<string, Report>
}
export const initial: Settings = {
  version: 1,
  language: 'en',
  theme: 'system',
  providers: [],
  selected: null,
  texts: [],
  textId: '',
  draft: null,
  style: defaultStyle,
  playback: playbackDefaults,
  tunings: {},
  net: netDefaults,
  tests: {},
}
export function binding(row: Entry) {
  if ('spec' in row) {
    const u = resolveEndpoint(row.spec, row.values)
    return JSON.stringify(['asr', u.origin, u.pathname, u.search, row.spec.auth])
  }
  if (!row.preset) {
    const u = urlOf(row.endpoint)
    return JSON.stringify(['text', u.origin, u.pathname, u.search, row.header, row.prefix])
  }
  const aliases = credentialHeaders(row.headers)
  return JSON.stringify(['text', row.preset, textURL(row), authFor(row), aliases])
}
export const vaultKey = (p: Entry) => ('spec' in p ? 'asr:' : 'text:') + p.id + ':' + p.revision
export { restrict } from './private-store'
import { localStore } from './private-store'
export function tuningKey(profile?: Pick<Profile, 'id' | 'revision'> | null) {
  return profile ? profile.id + ':' + profile.revision : ''
}
export function playbackOffsets(state: Settings, key = tuningKey(state.selected)) {
  const tuning = state.tunings[key]
  const defaultOffsetMs = calibratedOffset(tuning?.calibration, state.playback.leadSeconds)
  return {
    defaultOffsetMs,
    offsetMs: tuning?.manualMs ?? defaultOffsetMs,
    fallbackOffsetMs: fallbackOffset(tuning?.calibration, state.playback.leadSeconds),
  }
}
function storeReport(state: Settings, profile: Profile, result: Report) {
  const { calibration, ...report } = result
  state.tests[tuningKey(profile)] = { ...report, revision: profile.revision }
  // Keep the last good calibration (and any manual adjustment) on failure.
  if (report.passed && !report.late && calibration) {
    const { firstMs, secondMs, readyMs, timed } = calibration
    if (
      typeof timed !== 'boolean' ||
      ![firstMs, secondMs, readyMs].every(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= playbackRanges.offsetMs[1],
      )
    )
      return
    state.tunings[tuningKey(profile)] = { calibration: { firstMs, secondMs, readyMs, timed } }
  }
}
function playbackFrom(config?: Settings): PlaybackPrefs {
  const saved: (Partial<PlaybackPrefs> & { compensationMs?: number }) | undefined = config?.playback
  const { enabled, leadSeconds, offsetMs, compensationMs } = { ...playbackDefaults, ...saved }
  // v0.2.0 subtracted compensation only for untimed streams. Don't introduce
  // a shift for timecoded providers or users who never enabled paired playback.
  if (
    saved?.offsetMs === undefined &&
    enabled &&
    compensationMs &&
    Number.isInteger(compensationMs) &&
    compensationMs > 0 &&
    compensationMs <= playbackRanges.offsetMs[1] &&
    !config?.selected?.spec.events.some((rule) => rule.startMs)
  )
    return { enabled, leadSeconds, offsetMs: -compensationMs }
  return { enabled, leadSeconds, offsetMs }
}
export async function load(): Promise<Settings> {
  const { config } = (await (await localStore()).get('config')) as { config?: Settings }
  assert(!config || config.version === 1, '配置版本不同，请先更新扩展')
  const playback = playbackFrom(config)
  const tunings = config?.tunings ?? {}
  // Older settings indexed reports by ID, even when another revision was selected.
  const tests: Settings['tests'] = {}
  for (const profile of [...(config?.providers ?? []), ...(config?.selected ? [config.selected] : [])]) {
    const key = tuningKey(profile)
    const report = config?.tests?.[key] ?? config?.tests?.[profile.id]
    if (report?.revision === profile.revision) tests[key] = report
  }
  if (!config?.tunings && playback.offsetMs)
    tunings[tuningKey(config?.selected)] = { manualMs: playback.offsetMs }
  return {
    ...structuredClone(initial),
    ...config,
    language: isLanguage(config?.language) ? config.language : initial.language,
    theme: config && themes.includes(config.theme) ? config.theme : initial.theme,
    style: styleFrom(config?.style ?? {}),
    playback,
    tunings,
    tests,
    net: { ...netDefaults, ...config?.net },
  }
}
async function vaultEntry(row: Entry) {
  const id = vaultKey(row),
    v = (await (row.remember ? await localStore() : chrome.storage.session).get(id))[id] as
      { target: string; key: string; extras?: TextKeys } | undefined
  if (v && v.target === binding(row)) return v
}
export async function keyFor(row: Entry) {
  return (await vaultEntry(row))?.key ?? ''
}
export async function textKeysFor(row: TextProfile): Promise<TextKeys> {
  const v = await vaultEntry(row)
  return { ...v?.extras, api_key: v?.key ?? '' }
}
function selectText(state: Settings, preferred: string) {
  const usable = state.texts.filter((t) => t.verified !== false)
  state.textId = (usable.find((t) => t.id === preferred) ?? usable[0])?.id ?? ''
}
let writes: Promise<any> = Promise.resolve()
export function modify(op: string, payload: any): Promise<Settings> {
  const result = writes.then(async () => {
    const state = await load(),
      local = await localStore()
    const priorKey = tuningKey(state.selected)
    const existing = [...state.providers, ...state.texts, ...(state.selected ? [state.selected] : [])]
    let created: string | undefined
    const { row, token, id, revision } = payload
    if (op === 'save' || op === 'saveText') {
      const text = op === 'saveText'
      const list: Entry[] = text ? state.texts : state.providers
      const i = list.findIndex((p) => p.id === row.id)
      if (row.revision !== (i < 0 ? 0 : list[i].revision))
        throw new Problem('此版本已变化，请重新载入后编辑')
      assert(row.label?.trim(), '请填写连接名称')
      if (text) checkText(row)
      else {
        compile(row, token)
        assert(!payload.select || !payload.report?.late, '仅在结束输入后返回文字，不能选用此配置')
      }
      const copy = { ...row, revision: row.revision + 1 }
      assert(typeof token === 'string' && !/[\r\n]/.test(token), '密钥格式无效')
      const secrets = text ? textKeys(copy, { ...payload.extras, api_key: token }) : { api_key: token }
      const { api_key, ...extras } = secrets
      if (api_key || Object.keys(extras).length) {
        created = vaultKey(copy)
        await (copy.remember ? local : chrome.storage.session).set({
          [created]: { key: api_key, target: binding(copy), ...(text ? { extras } : {}) },
        })
      }
      if (i < 0) list.push(copy)
      else list[i] = copy
      if (text) {
        selectText(state, payload.select && copy.verified !== false ? row.id : state.textId)
      } else {
        if (payload.select) state.selected = copy
        if (state.draft?.id === row.id) state.draft = null
        if (payload.reuseTuning && row.revision && state.tunings[tuningKey(row)])
          state.tunings[tuningKey(copy)] = { ...state.tunings[tuningKey(row)] }
        if (payload.report) storeReport(state, copy, payload.report)
      }
    } else if (op === 'select' || op === 'delete') {
      const found = state.providers.find((p) => p.id === id && p.revision === revision)
      assert(found, 'Provider 已变更，请刷新')
      if (op === 'select') {
        assert(!state.tests[tuningKey(found)]?.late, '请先通过实时测试')
        state.selected = found
      } else {
        state.providers = state.providers.filter((p) => p.id !== id)
        if (state.selected?.id === id) state.selected = null
        if (state.draft?.id === id) state.draft = null
      }
    } else if (op === 'deleteText') {
      if (revision !== undefined)
        assert(
          state.texts.some((t) => t.id === id && t.revision === revision),
          '文本连接已变化',
        )
      state.texts = state.texts.filter((p) => p.id !== id)
      selectText(state, state.textId)
    } else if (op === 'verifyText') {
      const current = state.texts.find((t) => t.id === id && t.revision === revision)
      assert(current, '文本连接已变化')
      current.verified = payload.verified === true
      selectText(state, state.textId)
    } else if (op === 'textId') {
      assert(
        state.texts.some((t) => t.id === id && t.verified !== false),
        '请先测试文本连接',
      )
      state.textId = id
    } else if (op === 'language') {
      assert(isLanguage(payload.language), 'Invalid language')
      state.language = payload.language
    } else if (op === 'theme') {
      assert(themes.includes(payload.theme), 'Invalid theme')
      state.theme = payload.theme
    } else if (op === 'offset') {
      // Apply relative clicks inside the write queue, never to a stale copy from the viewer.
      const { step } = payload
      assert(step === -1 || step === 0 || step === 1, '网络参数无效')
      const key = payload.key ?? priorKey
      const current = playbackOffsets(state, key)
      const tuning = (state.tunings[key] ??= {})
      const [min, max] = playbackRanges.offsetMs
      const next = Math.max(min, Math.min(max, current.offsetMs + step * offsetStepMs))
      if (step === 0 || next === current.defaultOffsetMs) delete tuning.manualMs
      else tuning.manualMs = next
    } else if (op === 'style') state.style = styleFrom(payload.style)
    else if (op === 'net') {
      for (const k of Object.keys(netDefaults) as (keyof NetworkPrefs)[])
        assert(
          Number.isInteger(payload.net[k]) &&
            payload.net[k] >= netRanges[k][0] &&
            payload.net[k] <= netRanges[k][1],
          '网络参数无效',
        )
      if (payload.playback) {
        const p = payload.playback
        assert(
          typeof p.enabled === 'boolean' &&
            Object.entries(playbackRanges).every(
              ([key, [min, max]]) => Number.isInteger(p[key]) && p[key] >= min && p[key] <= max,
            ),
          '网络参数无效',
        )
        const tuning = (state.tunings[priorKey] ??= {})
        const changed = p.offsetMs !== state.playback.offsetMs
        state.playback.enabled = p.enabled
        state.playback.leadSeconds = p.leadSeconds
        if (p.offsetMs === playbackOffsets(state).defaultOffsetMs) delete tuning.manualMs
        else if (changed) tuning.manualMs = p.offsetMs
      }
      state.net = payload.net
    } else if (op === 'draft') {
      if (payload.from)
        assert(
          state.draft?.id === payload.prior &&
            state.texts.some((t) => t.id === payload.from.id && t.revision === payload.from.revision),
          '草稿或文本连接已变化，未覆盖已有设置',
        )
      if (row) validate(row.spec)
      state.draft = row
    } else if (op === 'report') {
      const tested = state.providers.find((p) => p.id === id && p.revision === revision)
      if (tested) storeReport(state, tested, payload.report)
    } else throw new Problem('未知配置操作')
    if (op === 'save' || op === 'select' || op === 'delete') {
      // The selected revision may be older than the one currently in the editor.
      const selected = tuningKey(state.selected)
      if (!priorKey && selected && state.tunings[''] && !state.tunings[selected])
        state.tunings[selected] = state.tunings['']
      const keep = new Set([selected, ...state.providers.map(tuningKey)])
      for (const key of Object.keys(state.tunings)) if (!keep.has(key)) delete state.tunings[key]
      for (const key of Object.keys(state.tests)) if (!keep.has(key)) delete state.tests[key]
    }
    state.playback.offsetMs = playbackOffsets(state).offsetMs
    try {
      await local.set({ config: state })
      // Legacy IndexedDB storage cannot be queried synchronously with the
      // browser gesture. Only mirror the non-sensitive mode switch.
      if (op === 'net' && local !== chrome.storage.local)
        await chrome.storage.local.set({ pairedTabs: state.playback.enabled })
    } catch {
      if (created) await Promise.all([chrome.storage.session.remove(created), local.remove(created)])
      throw new Problem('无法保存，请检查存储容量')
    }
    const keep = new Set(
      [...state.providers, ...state.texts, ...(state.selected ? [state.selected] : [])].map(vaultKey),
    )
    const stale = existing.map(vaultKey).filter((k) => !keep.has(k))
    if (stale.length) await Promise.all([local.remove(stale), chrome.storage.session.remove(stale)])
    return state
  })
  writes = result.catch(() => {})
  return result
}
