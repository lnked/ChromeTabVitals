import { test, expect, chromium } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
test('packaged extension protects tabs, discards and restores, records history', async ({
  browserName,
}, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(150000)
  const version = JSON.parse(readFileSync('public/manifest.json', 'utf8')).version
  const dir = info.outputPath('extension')
  for (const [name, data] of Object.entries(
    unzipSync(readFileSync('artifacts/ChromeTabVitals-' + version + '.zip')),
  )) {
    const path = resolve(dir, name)
    mkdirSync(resolve(path, '..'), { recursive: true })
    writeFileSync(path, data)
  }
  const stable = process.env.TABVITALS_STABLE === '1'
  const context = await chromium.launchPersistentContext('', {
    channel: stable ? 'chrome' : 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--mute-audio', '--disable-extensions'],
    args: [
      '--disable-audio-output',
      '--autoplay-policy=no-user-gesture-required',
      ...(stable
        ? ['--enable-unsafe-extension-debugging']
        : ['--disable-extensions-except=' + dir, '--load-extension=' + dir]),
    ],
    viewport: { width: 720, height: 920 },
  })
  let hits = 0
  const server = createServer((req, res) => {
    if (req.url === '/one') hits++
    res.setHeader('content-type', 'text/html')
    res.setHeader('Cache-Control', 'no-store')
    res.end('<title>Document ' + req.url + '</title><h1>Local page</h1>')
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing port')
    const host = 'http://127.0.0.1:' + address.port
    if (stable) {
      const session = await context.browser()!.newBrowserCDPSession()
      await session.send('Extensions.loadUnpacked', { path: dir })
    }
    console.log('Browser', context.browser()?.version())
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 12000 }))
    const base = 'chrome-extension://' + new URL(worker.url()).host
    const target = context.pages()[0]!
    await target.goto(host + '/one')
    const pinned = await context.newPage()
    await pinned.goto(host + '/pinned')
    const page = await context.newPage()
    page.on('pageerror', (e) => console.error(e.message))
    await page.goto(base + '/options.html')
    await expect(page.locator('#idleMinutes')).toHaveValue('30')
    await page.screenshot({ path: info.outputPath('options.png'), fullPage: true })
    // A native notification prompt cannot be answered reliably in headless mode.
    await page.evaluate(() =>
      Object.defineProperty(chrome.permissions, 'request', { value: async () => false }),
    )
    await page.locator('#notifications').check()
    await page.getByText('Сохранить', { exact: true }).click()
    await expect(page.locator('#notice')).toContainText('не разрешены')
    await expect(page.locator('#notifications')).not.toBeChecked()
    await page.locator('#idleMinutes').fill('0')
    await page.getByText('Сохранить', { exact: true }).click()
    await expect(page.locator('#notice')).toContainText('сохранены')
    const cdp = await context.newCDPSession(page)
    await cdp.send('ServiceWorker.enable')
    await worker.evaluate(() => Reflect.set(globalThis, 'testBeforeStop', true))
    await cdp.send('ServiceWorker.stopAllWorkers')
    await page.reload()
    await expect(page.locator('#idleMinutes')).toHaveValue('0')
    expect(
      await context
        .serviceWorkers()
        .at(-1)!
        .evaluate(() => Reflect.has(globalThis, 'testBeforeStop')),
    ).toBe(false)
    await page.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url)!
      await chrome.tabs.update(tab.id!, { pinned: true })
    }, host + '/pinned')
    const audio = await context.newPage()
    await audio.goto(host + '/audio')
    await audio.evaluate(async () => {
      const ctx = new AudioContext()
      const osc = ctx.createOscillator(),
        gain = ctx.createGain()
      gain.gain.value = 0.4
      osc.connect(gain).connect(ctx.destination)
      osc.start()
      await ctx.resume()
    })
    await expect
      .poll(() => page.evaluate(async () => (await chrome.tabs.query({ audible: true })).length))
      .toBe(1)
    const other = await page.evaluate(
      async (url) => (await chrome.windows.create({ url, focused: false }))?.id,
      host + '/second-window',
    )
    await page.bringToFront()
    await page.goto(base + '/popup.html')
    await expect(page.locator('.row')).toHaveCount(1)
    await expect(page.locator('#count')).toHaveText('1')
    await page.evaluate(async (id) => {
      if (id !== undefined) await chrome.windows.remove(id)
    }, other)
    await audio.close()
    await page.locator('#all').check()
    await page.locator('body').screenshot({ path: info.outputPath('popup.png') })
    await page.locator('#discard').click()
    await page.getByText('Отмена').click()
    await expect(page.locator('.row')).toHaveCount(1)
    await page.locator('#discard').click()
    await page.locator('#yes').click()
    await expect(page.locator('#notice')).toContainText('Выгружено 1')
    expect(
      await page.evaluate(async () =>
        (await chrome.tabs.query({ discarded: true })).map((t) => t.url),
      ),
    ).toEqual([host + '/one'])
    // Chrome may replace the tab id when discarding a page.
    await page.evaluate(async () => {
      const [sleeping] = await chrome.tabs.query({ discarded: true })
      await chrome.tabs.update(sleeping.id!, { active: true })
    })
    await expect.poll(() => hits).toBeGreaterThan(1)
    await expect
      .poll(() =>
        page.evaluate(
          async (url) =>
            (await chrome.tabs.query({})).some(
              (t) => t.url === url && t.status === 'complete' && !t.discarded,
            ),
          host + '/one',
        ),
      )
      .toBe(true)
    await page.bringToFront()
    await page.reload()
    await page.locator('.row button').click()
    await page.locator('#yes').click()
    await expect(page.locator('.row')).toHaveCount(0)
    await page.goto(base + '/options.html#history')
    await expect(page.locator('#events')).toContainText('Выгружено 1')
    await page.screenshot({ path: info.outputPath('history.png'), fullPage: true })
    page.once('dialog', (d) => d.accept())
    await page.locator('#clear').click()
    await expect(page.locator('#events')).toContainText('Записей пока нет')
    await page.evaluate(async () => {
      const { monitor } = (await chrome.storage.local.get('monitor')) as {
        monitor?: import('../src/core/monitor').Monitor
      }
      if (!monitor) throw Error('Missing system sample')
      await chrome.storage.local.set({
        monitor: {
          ...monitor,
          sample: {
            ...monitor.sample,
            at: Date.now(),
            ram: 87,
            available: 2.08 * 2 ** 30,
            capacity: 16 * 2 ** 30,
            cpu: 34,
            level: 'high',
            source: 'RAM',
            status: 'ok',
          },
        },
      })
    })
    await page.goto(base + '/popup.html')
    await expect(page.locator('#level')).toHaveText('Мало свободной памяти')
    await expect(page.locator('#ram')).toHaveText('87%')
    await expect(page.locator('#cpu')).toHaveText('34%')
    await expect(page.locator('.row')).toHaveCount(0)
    await page.locator('body').screenshot({ path: info.outputPath('pressure.png') })
  } finally {
    server.close()
    await context.close()
  }
})
