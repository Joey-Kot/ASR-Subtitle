import { chromium } from 'playwright-core'
import { mkdtemp, readFile, cp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { local } from '../servers/local.mjs'
export async function browserTest(
  run,
  { grant = true, origins = [], extraArgs = [], dist = process.env.EXT_DIR || 'dist' } = {},
) {
  const lab = await local()
  const dir = await mkdtemp(path.join(tmpdir(), 'asr-test-'))
  const extension = path.resolve(dir, 'extension')
  await cp(dist, extension, { recursive: true })
  const json = extension + '/manifest.json'
  if (grant) {
    const manifest = JSON.parse(await readFile(json))
    manifest.host_permissions = [
      'http://127.0.0.1/*',
      'ws://127.0.0.1/*',
      'https://127.0.0.1/*',
      'wss://127.0.0.1/*',
      ...origins,
    ]
    await writeFile(json, JSON.stringify(manifest))
  }
  let context
  try {
    context = await chromium.launchPersistentContext(path.join(dir, 'user'), {
      channel: 'chromium',
      executablePath: process.env.CHROME_PATH || undefined,
      headless: !process.env.HEADED,
      viewport: { width: 1280, height: 840 },
      args: [
        ...extraArgs,
        '--load-extension=' + extension,
        '--disable-extensions-except=' + extension,
        '--enable-unsafe-extension-debugging',
      ],
      ignoreDefaultArgs: ['--mute-audio'],
    })
    const page = context.pages()[0]
    page.setDefaultTimeout(6000)
    const errors = []
    context.on('weberror', (e) => {
      errors.push(e.error().message)
      console.error(e.error().message)
    })
    await page.goto(lab.base)
    const sw =
      context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 6000 }))
    const id = new URL(sw.url()).hostname
    const client = await context.browser().newBrowserCDPSession()
    async function tap(p = page) {
      await p.bringToFront()
      const { targetInfos } = await client.send('Target.getTargets', { filter: [{ type: 'tab' }] })
      const t = targetInfos.find((t) => t.url === p.url())
      await client.send('Extensions.triggerAction', { id, targetId: t.targetId })
    }
    const options = await context.newPage()
    options.setDefaultTimeout(7000)
    await options.goto('chrome-extension://' + id + '/options.html')
    async function status() {
      return sw.evaluate(async () => ({
        tabs: await chrome.tabCapture.getCapturedTabs(),
        off: await chrome.offscreen.hasDocument(),
        badges: await Promise.all(
          (await chrome.tabs.query({})).map(async (t) => [
            t.id,
            await chrome.action.getBadgeText({ tabId: t.id }),
            await chrome.action.getTitle({ tabId: t.id }),
          ]),
        ),
      }))
    }
    await run({ sw, lab, context, page, options, id, client, tap, status, errors, dir })
  } finally {
    await context?.close()
    lab.close()
  }
}
