import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const src = resolve('website/src')
const app = readFileSync(resolve(src, 'app.js'), 'utf8')
const copy = JSON.parse(readFileSync(resolve(src, 'copy.json'), 'utf8'))
const { ROUTES, renderPageHtml } = await import(pathToFileURL(resolve(src, 'templates.mjs')).href)
const apkPath = '/releases/v2.0.0/hsocial_2.0.0_android.apk'
const release = {
  version: 'v2.0.0',
  downloadUrl: `https://dl.hsocial.app${apkPath}`,
  size: 12.5 * 1024 * 1024,
  sha256: 'aB'.repeat(32),
}
const defaults = {
  href: copy.androidApkUrl,
  meta: `Android APK v${copy.androidApkVersion} · ${copy.zh.download.androidOtaNote}`,
}

let dom: JSDOM
afterEach(() => {
  dom?.window.close()
  vi.useRealTimers()
})

async function openPage(android: Promise<Response>, locale: 'zh' | 'en' = 'zh', page = 'download') {
  const route = ROUTES.find((r: { id: string }) => r.id === page)
  const html = renderPageHtml(route, copy, { release: copy.version, days: [] }, JSON.stringify(copy), locale)
  dom = new JSDOM(html, {
    url: `https://hsocial.app${locale === 'en' ? '/en' : ''}/${page}`,
    runScripts: 'dangerously',
  })
  const win = dom.window
  win.sessionStorage.setItem('hsocial_lang', locale)
  win.matchMedia = () => ({ matches: true } as MediaQueryList)
  win.requestAnimationFrame = () => 0
  const fetchUrls: string[] = []
  let signal: AbortSignal | null | undefined
  win.fetch = async (input, init) => {
    const url = String(input)
    fetchUrls.push(url)
    if (url === '/android/latest.json') {
      signal = init?.signal
      return android
    }
    if (!url.startsWith('/api/public/bootstrap?')) throw new Error(`Unexpected fetch ${url}`)
    return Response.json({ ok: true, data: { latestRelease: { version: 'v9.8.7' } } })
  }
  win.eval(app)
  // Flush resolved fetches without waiting for a pending Android response or its timeout.
  await setImmediate()
  const androidInfo = () => ({
    href: win.document.querySelector('#dl-android-apk')?.getAttribute('href'),
    meta: win.document.querySelector('#dl-android-meta')?.textContent,
  })
  return { fetchUrls, signal, androidInfo, desktop: win.document.querySelector('#dl-win-meta') }
}

describe('Android APK release on the website', () => {
  it.each(['zh', 'en'] as const)('updates the APK and localized metadata together (%s)', async (locale) => {
    const { androidInfo, fetchUrls } = await openPage(Promise.resolve(Response.json(release)), locale)
    expect(fetchUrls[0]).toMatch(/^\/api\/public\/bootstrap\?/)
    const ota = locale === 'zh' ? '零 GMS · 支持应用内远程更新' : 'Zero GMS · In-App OTA Updates'
    expect(androidInfo()).toEqual({
      href: release.downloadUrl,
      meta: `Android APK v2.0.0 · 12.5 MB · SHA-256 · ${ota}`,
    })
    if (locale === 'en') expect(androidInfo().meta).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/)
  })

  it.each([
    'https://hsocial.app/releases/v2.0.0-rc.1/hsocial_android.apk',
    'https://github.com/honestTai/hsocial-android/releases/download/v2.0.0-rc.1/app.apk',
    'https://github.com/honestTai/hsocial/releases/download/v2.0.0-rc.1/app.apk',
  ])('allows releases without optional metadata from %s', async (downloadUrl) => {
    const { androidInfo } = await openPage(Promise.resolve(Response.json({ version: '2.0.0-rc.1', downloadUrl })))
    expect(androidInfo()).toEqual({
      href: downloadUrl,
      meta: `Android APK v2.0.0-rc.1 · ${copy.zh.download.androidOtaNote}`,
    })
  })

  it.each([
    { downloadUrl: 'https://github.com/evil/repo/releases/download/v2.0.0/fake.apk' },
    { downloadUrl: `https://example.org${apkPath}` },
    { downloadUrl: `http://dl.hsocial.app${apkPath}` },
    { downloadUrl: `https://hsocial.app:8443${apkPath}` },
    { downloadUrl: `https://user@hsocial.app${apkPath}` },
    { downloadUrl: ` ${release.downloadUrl}` },
    { downloadUrl: `${release.downloadUrl}.zip` },
    { downloadUrl: 'https://hsocial.app/releases/v2.0.0/fake.apk' },
    { version: 'v2.0' },
    { version: '2.0.0+build' },
    { version: ['2.0.0'] },
    { sha256: 'g'.repeat(64) },
    { sha256: 'a'.repeat(63) },
    { sha256: null },
    { size: 0 },
    { size: -1 },
    { size: 1.5 },
    { size: '123' },
    { size: 256 * 1024 * 1024 + 1 },
  ])('keeps both defaults for invalid fields %j', async (fields) => {
    const { androidInfo } = await openPage(Promise.resolve(Response.json({ ...release, ...fields })))
    expect(androidInfo()).toEqual(defaults)
  })

  it('keeps desktop updates working on an Android 404', async () => {
    const { fetchUrls, desktop, androidInfo } = await openPage(Promise.resolve(new Response(null, { status: 404 })))
    expect(fetchUrls).toEqual(['/api/public/bootstrap?landing=%2Fdownload', '/android/latest.json'])
    expect(desktop?.textContent).toBe('v9.8.7')
    expect(androidInfo()).toEqual(defaults)
  })

  it('renders desktop before a slow APK response and accepts a later update', async () => {
    const pending = Promise.withResolvers<Response>()
    const { desktop, androidInfo } = await openPage(pending.promise)
    expect(desktop?.textContent).toBe('v9.8.7')
    expect(androidInfo()).toEqual(defaults)
    pending.resolve(Response.json({ ...release, size: 256 * 1024 * 1024 }))
    await setImmediate()
    expect(androidInfo().href).toBe(release.downloadUrl)
    expect(androidInfo().meta).toContain('256.0 MB')
    expect(desktop?.textContent).toBe('v9.8.7')
  })

  it('renders desktop immediately and aborts a hanging APK request at 4000 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { desktop, androidInfo, signal } = await openPage(new Promise(() => {}))
    expect(desktop?.textContent).toBe('v9.8.7')
    await vi.advanceTimersByTimeAsync(3999)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal?.aborted).toBe(true)
    expect(androidInfo()).toEqual(defaults)
  })

  it('updates the remote page APK link too', async () => {
    const { androidInfo } = await openPage(Promise.resolve(Response.json(release)), 'zh', 'remote')
    expect(androidInfo().href).toBe(release.downloadUrl)
  })
})
