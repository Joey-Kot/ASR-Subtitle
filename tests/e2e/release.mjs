import { browserTest } from './harness.mjs'
import { archiveFiles, archiveName } from '../../scripts/files.mjs'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const pkg = JSON.parse(await readFile('package.json'))
const name = archiveName(pkg.version)
const artifact = 'artifacts/' + name
const archive = await readFile(artifact)
const digest = createHash('sha256').update(archive).digest('hex')
assert.equal(await readFile(artifact + '.sha256', 'utf8'), digest + '  ' + name + '\n')
const dist = await mkdtemp(join(tmpdir(), 'asr-release-'))
const files = unzipSync(archive)
assert.deepEqual(Object.keys(files).sort(), [...archiveFiles].sort())
for (const file of ['LICENSE', 'NOTICE', 'samples/NOTICE.txt']) {
  const source = file.startsWith('samples/') ? 'assets/' + file : file
  assert.deepEqual(Buffer.from(files[file]), await readFile(source))
}
assert.match(Buffer.from(files.LICENSE).toString(), /GNU GENERAL PUBLIC LICENSE\s+Version 3,/)
assert.match(Buffer.from(files.NOTICE).toString(), /GPL-3\.0-or-later/)
for (const [name, data] of Object.entries(files)) {
  assert(!name.includes('..') && !name.startsWith('/'))
  const path = join(dist, name)
  assert.deepEqual(Buffer.from(data), await readFile(join('dist', name)))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
}
const manifest = JSON.parse(await readFile(join(dist, 'manifest.json')))
assert.equal(manifest.version, pkg.version)
assert.equal(manifest.host_permissions, undefined)
assert(!manifest.action.default_popup)
await browserTest(
  async ({ options: p, page, lab, context, tap, status, errors }) => {
    await p.waitForSelector('#endpoint')
    assert.equal(await p.inputValue('#language'), 'en')
    assert.equal(await p.innerText('h1'), 'ASR engines')
    assert.equal(await p.inputValue('#param-model'), 'gpt-live-transcribe')
    await p.fill('#key', 'test-only')
    await p.click('#copy-workflow')
    await p.waitForSelector('#notice:has-text("Workflow copied")')
    await p.click('#nav-generate')
    await p.click('#workflow')
    await p.keyboard.press('Control+v')
    const pasted = await p.inputValue('#workflow')
    assert(!pasted.includes('test-only'))
    await p.click('#apply-workflow')
    await p.waitForSelector('#endpoint')
    assert.equal(await p.inputValue('#endpoint'), JSON.parse(pasted).endpoint)
    assert.equal(await p.inputValue('#key'), '')
    assert.equal(lab.activity.texts.length, 0)
    assert.equal((await p.evaluate(() => chrome.permissions.getAll())).origins.length, 0)
    assert.equal(lab.logs.length, 0)
    assert.deepEqual(errors, [])
    console.log('Unmodified ZIP loaded, copied and pasted a workflow without site grants:', artifact)
    if (!process.env.HEADED) return
    await p.fill('#endpoint', lab.ws + '/v1/realtime?intent=transcription')
    await p.fill('#key', 'demo')
    await p.selectOption('#sample', 'en')
    await p.click('#probe')
    console.log('Allow the local 127.0.0.1 host in the isolated browser window.')
    await p.waitForSelector('#result.good', { timeout: 70000 })
    await p.click('#activate')
    await p.waitForSelector('#current.active')
    assert(lab.logs[0].protocol)
    await page.evaluate(async () => {
      const v = document.querySelector('video')
      v.src = '/video.webm'
      await v.play()
    })
    await tap()
    const session = await context.newCDPSession(page)
    let visible = false
    for (let i = 0; i < 55; i++) {
      const doc = await session.send('DOM.getDocument', { depth: -1, pierce: true })
      if (JSON.stringify(doc).includes('Hello world.')) {
        visible = true
        break
      }
      await wait(80)
    }
    assert(visible && lab.logs[1].nonzero > 0)
    assert.equal((await status()).tabs.filter((t) => t.status === 'active').length, 1)
    await tap()
    await wait(1500)
    assert(!lab.peers.size && !(await status()).off)
    assert.deepEqual(errors, [])
    console.log('E24: host permissions, live capture, caption and release passed on unpacked ZIP')
  },
  { grant: false, dist },
)
