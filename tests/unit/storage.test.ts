import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { fresh, builtins } from '../../src/asr/spec'
import { textProfile } from '../../src/text-api/client'
import { load, modify, restrict, keyFor, textKeysFor, vaultKey, initial } from '../../src/infra/storage'
const area = () => {
  const records = new Map<string, unknown>()
  return {
    records,
    setAccessLevel: vi.fn(),
    get: async (k: string) => ({ [k]: structuredClone(records.get(k)) }),
    set: async (v: Record<string, unknown>) => {
      for (const [k, x] of Object.entries(v)) records.set(k, structuredClone(x))
    },
    remove: async (ks: string | string[]) => {
      for (const k of Array.isArray(ks) ? ks : [ks]) records.delete(k)
    },
  }
}
let session: ReturnType<typeof area>, local: ReturnType<typeof area>
beforeEach(() => {
  session = area()
  local = area()
  vi.stubGlobal('chrome', { storage: { session, local } })
})
afterEach(() => vi.unstubAllGlobals())
it('defaults new and upgraded settings to English and persists only supported UI languages', async () => {
  expect((await load()).language).toBe('en')
  for (const language of [undefined, 'unknown', 'toString']) {
    await local.set({ config: { version: 1, language } })
    expect((await load()).language).toBe('en')
  }
  const { selected } = await modify('save', { row: fresh(), token: 'asr-secret', select: true })
  for (const language of ['zh', 'de', 'ja', 'fr', 'en']) {
    await modify('language', { language })
    const current = await load()
    expect(current.language).toBe(language)
    expect(current.selected).toEqual(selected)
    expect(await keyFor(current.selected!)).toBe('asr-secret')
  }
  await expect(modify('language', { language: 'xx' })).rejects.toThrow()
  expect((await load()).language).toBe('en')
})
it('follows the system for old configurations and stores explicit theme choices', async () => {
  expect((await load()).theme).toBe('system')
  for (const theme of [undefined, 'unknown', null]) {
    await local.set({ config: { version: 1, language: 'zh', theme } })
    expect((await load()).theme).toBe('system')
  }
  for (const theme of ['light', 'dark', 'system']) {
    await modify('theme', { theme })
    expect(await load()).toMatchObject({ theme, language: 'zh' })
  }
  await expect(modify('theme', { theme: 'unknown' })).rejects.toThrow()
  expect((await load()).theme).toBe('system')
})
it('defaults to a trusted session; no secrets in definitions or settings', async () => {
  await restrict()
  expect(session.setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' })
  expect(local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' })
  const config = await modify('save', { row: fresh(), token: 'confidential', select: true })
  expect(JSON.stringify(config)).not.toContain('confidential')
  expect([...local.records.keys()]).toEqual(['config'])
  const current = config.selected!
  expect(await keyFor(current)).toBe('confidential')
  current.spec.endpoint = 'wss://another.test/stream'
  expect(await keyFor(current)).toBe('')
})
it('separates saving, selecting, deletion, old keys and stale writes', async () => {
  const saved = await modify('save', { row: fresh(), token: 'first', select: true })
  const row = { ...saved.providers[0], remember: true }
  const v2 = await modify('save', { row, token: 'second' })
  await expect(modify('save', { row, token: 'stale' })).rejects.toThrow('版本')
  expect(await keyFor(v2.selected!)).toBe('first')
  expect(await keyFor(v2.providers[0])).toBe('second')
  expect(local.records.has(vaultKey(v2.providers[0]))).toBe(true)
  const ref = { id: row.id, revision: 2 }
  await modify('select', ref)
  expect(session.records.size).toBe(0)
  await modify('delete', ref)
  expect((await load()).selected).toBeNull()
  expect(local.records.size).toBe(1)
})
it('never reuses text secrets as ASR credentials; rejects stale replies', async () => {
  const t = { ...textProfile('openai-chat'), model: 'test' }
  const row = fresh(builtins[1])
  row.id = t.id
  await modify('saveText', { row: t, token: 'testText' })
  const config = await modify('save', { row, token: 'testAudio' })
  expect(await keyFor(config.providers[0])).toBe('testAudio')
  expect(await keyFor(config.texts[0])).toBe('testText')
  await modify('deleteText', { id: t.id })
  await expect(modify('draft', { row, from: { id: t.id, revision: 1 } })).rejects.toThrow('变化')
  expect((await load()).draft).toBeNull()
})
it('loads a 0.1.1 text record with its original credential binding', async () => {
  const row = {
    id: 'legacy',
    revision: 2,
    label: 'old',
    endpoint: 'https://proxy.test/team',
    model: 'm',
    header: 'X-Token',
    prefix: 'Token ',
    stream: false,
    remember: true,
    extra: {},
  }
  const oldBinding = JSON.stringify(['text', 'https://proxy.test', '/team', '', 'X-Token', 'Token '])
  await local.set({
    config: { version: 1, texts: [row], textId: row.id },
    'text:legacy:2': { key: 'prior', target: oldBinding },
  })
  const state = await load()
  expect(await textKeysFor(state.texts[0])).toEqual({ api_key: 'prior' })
  expect(await keyFor({ ...row, endpoint: 'https://other.test' })).toBe('')
})
it('stores only referenced secrets, tied to the resolved path, query, preset and headers', async () => {
  const t = {
    ...textProfile('gemini'),
    model: 'model-1',
    headers: { 'X-Custom-Key': { $credential: 'tenant' } },
  }
  const config = await modify('saveText', {
    row: t,
    token: 'primary-private',
    extras: { tenant: 'other-private', orphan: 'unused' },
  })
  const row = config.texts[0]
  expect(JSON.stringify(config)).not.toContain('private')
  expect(local.records.size).toBe(1)
  expect(await textKeysFor(row)).toEqual({ api_key: 'primary-private', tenant: 'other-private' })
  for (const changed of [
    { model: 'model-2' },
    { stream: true },
    { path: '/different' },
    { endpoint: 'https://api.test' },
    {
      preset: 'vertex' as const,
      path: 'https://generativelanguage.googleapis.com/v1beta/models/model-1:generateContent',
    },
    { headers: { 'X-Other-Key': { $credential: 'tenant' } } },
  ]) {
    expect(await textKeysFor({ ...row, ...changed })).toEqual({ api_key: '' })
  }
  const saved = await modify('saveText', {
    row: { ...row, remember: true },
    token: 'primary',
    extras: { tenant: 'other' },
  })
  expect(session.records.size).toBe(0)
  expect(await textKeysFor(saved.texts[0])).toEqual({ api_key: 'primary', tenant: 'other' })
  await modify('deleteText', { id: row.id })
  expect(local.records.size).toBe(1)
})
it('retains failed profiles without selecting them, and restores a usable fallback', async () => {
  const working = { ...textProfile('anthropic'), model: 'm', verified: true }
  const failed = { ...textProfile('deepseek-chat'), model: 'm2', verified: false }
  const save = (row: typeof working) => modify('saveText', { row, token: 'demo', select: true })
  await save(working)
  const config = await save(failed)
  expect(config.textId).toBe(working.id)
  await expect(modify('textId', { id: failed.id })).rejects.toThrow('先测试')
  const good = await modify('verifyText', { id: failed.id, revision: 1, verified: true })
  expect(good.textId).toBe(working.id)
  const next = await modify('deleteText', { id: working.id })
  expect(next.textId).toBe(failed.id)
  await expect(modify('verifyText', { id: failed.id, revision: 0, verified: false })).rejects.toThrow(
    '变化',
  )
  const bad = await modify('verifyText', { id: failed.id, revision: 1, verified: false })
  expect(bad.textId).toBe('')
})
it('preserves unknown versions and fills older missing settings', async () => {
  await local.set({ config: { version: 1, style: { family: 'serif' } } })
  expect((await load()).style).toEqual({ ...initial.style, family: 'serif' })
  await local.set({ config: { version: 99 } })
  await expect(modify('style', { style: initial.style })).rejects.toThrow('版本')
  expect(local.records.get('config')).toEqual({ version: 99 })
})
it('does not switch credentials if saving a new config fails', async () => {
  const saved = await modify('save', { row: fresh(), token: 'original', select: true })
  vi.spyOn(local, 'set').mockRejectedValueOnce(Error('quota'))
  await expect(
    modify('save', { row: saved.providers[0], token: 'changed', select: true }),
  ).rejects.toThrow('容量')
  expect(await keyFor((await load()).selected!)).toBe('original')
  expect(session.records.size).toBe(1)
})
it('keeps single-tab mode on upgrade and validates the new paired settings', async () => {
  await local.set({ config: { version: 1 } })
  const { net, playback } = await load()
  expect(playback).toEqual({ enabled: false, leadSeconds: 3, offsetMs: 0 })
  const prefs = { enabled: true, leadSeconds: 6, offsetMs: -250 }
  await modify('net', { net, playback: prefs })
  for (const invalid of [
    { enabled: 1 },
    { leadSeconds: -2 },
    { offsetMs: 1.2 },
    { offsetMs: -30001 },
    { offsetMs: 30001 },
  ])
    await expect(modify('net', { net, playback: { ...prefs, ...invalid } })).rejects.toThrow()
  expect((await load()).playback).toEqual(prefs)
})
it('migrates only active untimed compensation and never reapplies it after reset', async () => {
  const playback = { enabled: true, leadSeconds: 8, compensationMs: 1200 }
  await local.set({ config: { version: 1, playback } })
  expect((await load()).playback).toEqual({ enabled: true, leadSeconds: 8, offsetMs: -1200 })
  await modify('offset', { step: 0 })
  expect((await load()).playback).toEqual({ enabled: true, leadSeconds: 8, offsetMs: 0 })
  const selected = fresh()
  selected.spec.events[0].startMs = 'start'
  await local.set({ config: { version: 1, playback, selected } })
  expect((await load()).playback.offsetMs).toBe(0)
  await local.set({ config: { version: 1, playback: { ...playback, enabled: false } } })
  expect((await load()).playback.offsetMs).toBe(0)
})
it('serializes viewer offset clicks without overwriting lead, network or other settings', async () => {
  const click = (step: number) => modify('offset', { step })
  const playback = { enabled: true, leadSeconds: 17, offsetMs: -25 }
  const net = { ...initial.net, retries: 2 }
  await modify('net', { playback, net })
  await Promise.all([click(1), click(1), modify('language', { language: 'de' }), click(-1)])
  expect(await load()).toMatchObject({ playback: { ...playback, offsetMs: 75 }, language: 'de', net })
  await expect(click(2)).rejects.toThrow()
  await Promise.all([click(0), click(-1)])
  expect((await load()).playback.offsetMs).toBe(-100)
  await modify('net', { playback: { ...playback, offsetMs: 29995 }, net })
  expect((await click(1)).playback.offsetMs).toBe(30000)
})
const measured = { firstMs: 1800, secondMs: 2400, readyMs: 4400, timed: false }
const tested = { passed: true, lang: 'en', at: 1000, calibration: measured }
it('uses the measured mean within the lead and resets to the latest calibration after manual changes', async () => {
  const { selected, playback, net } = await modify('save', {
    row: fresh(),
    token: 'demo',
    select: true,
    report: tested,
  })
  expect(playback.offsetMs).toBe(-2100)
  const tune = (step: number) => modify('offset', { step })
  const changeLead = async (leadSeconds: number) =>
    modify('net', { net, playback: { ...(await load()).playback, leadSeconds } })
  expect((await changeLead(1)).playback.offsetMs).toBe(-1000)
  expect((await changeLead(5)).playback.offsetMs).toBe(-2100)
  expect((await tune(-1)).playback.offsetMs).toBe(-2200)
  expect((await changeLead(2)).playback.offsetMs).toBe(-2200)
  expect((await tune(0)).playback.offsetMs).toBe(-2000)
  const { id, revision } = selected!
  const edited = { ...playback, leadSeconds: 2, offsetMs: 175 }
  await modify('net', { net, playback: edited })
  await modify('report', { id, revision, report: { ...tested, passed: false } })
  expect((await load()).playback).toEqual(edited)
  expect((await tune(0)).playback.offsetMs).toBe(-2000)
  const recalibrated = await modify('report', {
    id,
    revision,
    report: { ...tested, calibration: { ...measured, firstMs: 400, secondMs: 750 } },
  })
  expect(recalibrated.playback.offsetMs).toBe(-575)
  await tune(1)
  expect((await tune(0)).playback.offsetMs).toBe(-575)
})
it('isolates calibration by provider and revision, and does not compensate timestamped text twice', async () => {
  const a = (await modify('save', { row: fresh(), token: 'a', select: true, report: tested })).selected!
  await modify('offset', { step: 1 })
  const other = await modify('save', {
    row: fresh(),
    token: 'b',
    select: false,
    report: { ...tested, calibration: { ...measured, timed: true } },
  })
  expect(other.playback.offsetMs).toBe(-2000)
  const b = other.providers[1]
  expect((await modify('select', b)).playback.offsetMs).toBe(0)
  expect((await modify('select', a)).playback.offsetMs).toBe(-2000)
  const update = await modify('save', {
    row: a,
    token: 'a2',
    select: false,
    report: { ...tested, calibration: { ...measured, firstMs: 400 } },
  })
  expect(update.playback.offsetMs).toBe(-2000)
  await modify('report', { id: a.id, revision: a.revision, report: tested })
  expect((await load()).playback.offsetMs).toBe(-2000)
  expect((await modify('select', update.providers[0])).playback.offsetMs).toBe(-1400)
  await modify('delete', update.providers[0])
  expect(Object.keys((await load()).tunings)).toEqual([b.id + ':' + b.revision])
})
it('preserves the prior lead and manual offset when upgrading an existing selection', async () => {
  const selected = { ...fresh(), revision: 1 }
  const playback = { enabled: true, leadSeconds: 10, offsetMs: -400 }
  await local.set({ config: { version: 1, selected, providers: [selected], playback } })
  await modify('language', { language: 'zh' })
  expect((await load()).playback).toEqual(playback)
  expect((await modify('offset', { step: 1 })).playback.offsetMs).toBe(-300)
  expect((await modify('offset', { step: 0 })).playback.offsetMs).toBe(0)
})
it('retains a selected revision’s late report across saves and migrates legacy reports', async () => {
  const a = (await modify('save', { row: fresh(), token: 'first', select: true })).selected!
  const late = { passed: false, at: 100, lang: 'zh', late: true, revision: a.revision }
  await local.set({ config: { ...(await load()), tests: { [a.id]: late } } })
  const first = a.id + ':1'
  const second = a.id + ':2'
  expect((await load()).tests[first]).toEqual(late)
  await expect(modify('select', a)).rejects.toThrow('实时测试')
  const saved = await modify('save', { row: a, token: 'second' })
  expect(saved.selected).toEqual(a)
  expect(saved.tests).toEqual({ [first]: late })
  const b = saved.providers[0]
  const both = await modify('report', { ...b, report: tested })
  expect(both.tests[first]).toEqual(late)
  expect(both.tests[second].passed).toBe(true)
  expect(Object.keys((await modify('select', b)).tests)).toEqual([second])
  expect((await modify('delete', b)).tests).toEqual({})
})
