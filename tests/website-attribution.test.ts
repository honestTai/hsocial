import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'

interface WebsiteRoute {
  id: string
  path: string
  outFile: string
}

interface TemplatesModule {
  ROUTES: WebsiteRoute[]
  renderPageHtml: (
    route: WebsiteRoute,
    copy: Record<string, unknown>,
    github: Record<string, unknown>,
    safeSiteDataJson: string,
  ) => string
}

const WEBSITE_SRC = resolve(process.cwd(), 'website/src')
const APP_JS = readFileSync(resolve(WEBSITE_SRC, 'app.js'), 'utf8')
const COPY = {
  ...JSON.parse(readFileSync(resolve(WEBSITE_SRC, 'copy.json'), 'utf8')),
  defaultChangelog: JSON.parse(readFileSync(resolve(WEBSITE_SRC, 'changelog.json'), 'utf8')),
}
const templatesMod = (await import(pathToFileURL(resolve(WEBSITE_SRC, 'templates.mjs')).href)) as TemplatesModule

function renderRoute(id: string, copyOverride: Record<string, unknown> = COPY): string {
  const route = templatesMod.ROUTES.find((r) => r.id === id)
  if (!route) throw new Error(`Unknown route: ${id}`)
  const safeJson = JSON.stringify({ ...copyOverride, github: { release: copyOverride.version, stars: 100, days: [] } }).replace(/</g, '\\u003c')
  return templatesMod.renderPageHtml(route, copyOverride, { release: copyOverride.version, days: [] }, safeJson)
}

interface PageRunResult {
  dom: JSDOM
  fetchUrls: string[]
  sessionData: Record<string, string>
}

async function runWebsitePage(options: {
  routeId: string
  url: string
  referrer?: string
  initialSession?: Record<string, string>
  bootstrapPayload?: Record<string, unknown>
  copyOverride?: Record<string, unknown>
}): Promise<PageRunResult> {
  const html = renderRoute(options.routeId, options.copyOverride ?? COPY).replace(/<script defer src="\/app\.js[^"]*"><\/script>/, '')
  const fetchUrls: string[] = []
  const dom = new JSDOM(html, {
    url: options.url,
    ...(options.referrer ? { referrer: options.referrer } : {}),
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(win) {
      Object.defineProperty(win.navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        configurable: true,
      })
      Object.defineProperty(win.navigator, 'platform', {
        value: 'MacIntel',
        configurable: true,
      })
      win.matchMedia = () =>
        ({
          matches: false,
          media: '',
          onchange: null,
          addListener() {},
          removeListener() {},
          addEventListener() {},
          removeEventListener() {},
          dispatchEvent() {
            return false
          },
        }) as unknown as MediaQueryList
      win.requestAnimationFrame = () => 0
      win.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input)
        fetchUrls.push(u)
        return {
          ok: true,
          async json() {
            return {
              ok: true,
              data: options.bootstrapPayload ?? {
                sponsors: COPY.defaultSponsors,
                latestRelease: { version: COPY.version, pubDate: Date.now(), artifacts: {} },
              },
            }
          },
        } as unknown as Response
      }) as typeof win.fetch
      if (options.initialSession) {
        for (const [k, v] of Object.entries(options.initialSession)) {
          win.sessionStorage.setItem(k, v)
        }
      }
    },
  })

  dom.window.eval(APP_JS)
  await new Promise((r) => setTimeout(r, 20))

  const sessionData: Record<string, string> = {}
  for (let i = 0; i < dom.window.sessionStorage.length; i++) {
    const key = dom.window.sessionStorage.key(i)
    if (key) sessionData[key] = dom.window.sessionStorage.getItem(key) || ''
  }

  return { dom, fetchUrls, sessionData }
}

describe('hsocial website full-funnel attribution & referrer integrity', () => {
  it('persists ?s=x from home across navigation to /download and emits /dl/mac-arm?src=x:download with zero cookies', async () => {
    const landing = await runWebsitePage({
      routeId: 'home',
      url: 'https://hsocial.app/?s=x',
      referrer: '',
    })

    expect(landing.dom.window.document.cookie).toBe('')
    expect(landing.sessionData.hsocial_src).toBe('x')
    expect(landing.sessionData.hsocial_ref).toBeUndefined()
    expect(landing.sessionData.hsocial_landing).toBe('/')
    expect(landing.fetchUrls[0]).toBe('/api/public/bootstrap?src=x&landing=%2F')

    const heroHref = landing.dom.window.document.querySelector('#hero-cta-btn')?.getAttribute('href')
    expect(heroHref).toBe('/dl/mac-arm?src=x%3Ahero')

    // Simulate internal navigation to /download (self referrer, no query string)
    const download = await runWebsitePage({
      routeId: 'download',
      url: 'https://hsocial.app/download',
      referrer: 'https://hsocial.app/?s=x',
      initialSession: landing.sessionData,
    })

    expect(download.dom.window.document.cookie).toBe('')
    expect(download.sessionData.hsocial_src).toBe('x')
    expect(download.sessionData.hsocial_ref).toBeUndefined()
    expect(download.fetchUrls[0]).toBe('/api/public/bootstrap?src=x&landing=%2F')

    const macHref = download.dom.window.document.querySelector('#dl-mac-arm')?.getAttribute('href')
    expect(macHref).toBe('/dl/mac-arm?src=x%3Adownload')

    const footerIosHref = download.dom.window.document.querySelector('[data-dl-footer-ios]')?.getAttribute('href')
    expect(footerIosHref).toBe('/dl/ios?src=x%3Afooter')

    landing.dom.window.close()
    download.dom.window.close()
  })

  it('captures external document.referrer=https://t.co/... without query params and forwards src=x:... & ref=t.co', async () => {
    const landing = await runWebsitePage({
      routeId: 'home',
      url: 'https://hsocial.app/',
      referrer: 'https://t.co/abc123XYZ',
    })

    expect(landing.sessionData.hsocial_src).toBe('x')
    expect(landing.sessionData.hsocial_ref).toBe('t.co')
    expect(landing.fetchUrls[0]).toBe('/api/public/bootstrap?src=x&ref=t.co&landing=%2F')

    const download = await runWebsitePage({
      routeId: 'download',
      url: 'https://hsocial.app/download',
      referrer: 'https://hsocial.app/',
      initialSession: landing.sessionData,
    })

    const macHref = download.dom.window.document.querySelector('#dl-mac-arm')?.getAttribute('href')
    expect(macHref).toBe('/dl/mac-arm?src=x%3Adownload&ref=t.co')
    expect(download.fetchUrls[0]).toBe('/api/public/bootstrap?src=x&ref=t.co&landing=%2F')

    landing.dom.window.close()
    download.dom.window.close()
  })

  it('normalizes known external referrers and preserves lowercase hostname for unknown external domains', async () => {
    const cases: Array<[string, string, string]> = [
      ['https://link.zhihu.com/?target=https%3A%2F%2Fhsocial.app', 'zhihu', 'link.zhihu.com'],
      ['https://www.zhihu.com/question/12345', 'zhihu', 'zhihu.com'],
      ['https://juejin.cn/post/123', 'juejin', 'juejin.cn'],
      ['https://www.nodeloc.com/d/123', 'nodeloc', 'nodeloc.com'],
      ['https://2libra.com/post/abc', '2libra', '2libra.com'],
      ['https://github.com/honestTai/hsocial', 'github', 'github.com'],
      ['https://www.google.co.jp/search?q=hsocial', 'google', 'google.co.jp'],
      ['https://www.bing.com/search?q=hsocial', 'bing', 'bing.com'],
      ['https://news.ycombinator.com/item?id=1', 'news.ycombinator.com', 'news.ycombinator.com'],
    ]

    for (const [referrer, expectedSrc, expectedRef] of cases) {
      const res = await runWebsitePage({
        routeId: 'home',
        url: 'https://hsocial.app/',
        referrer,
      })
      expect(res.sessionData.hsocial_src, `referrer=${referrer}`).toBe(expectedSrc)
      expect(res.sessionData.hsocial_ref, `referrer=${referrer}`).toBe(expectedRef)
      res.dom.window.close()
    }
  })

  it('keeps direct visits clean without ref param and ignores self-origin hsocial.app referrer', async () => {
    const direct = await runWebsitePage({
      routeId: 'download',
      url: 'https://hsocial.app/download',
      referrer: 'https://www.hsocial.app/',
    })

    expect(direct.sessionData.hsocial_src).toBeUndefined()
    expect(direct.sessionData.hsocial_ref).toBeUndefined()
    expect(direct.fetchUrls[0]).toBe('/api/public/bootstrap?landing=%2Fdownload')
    expect(direct.dom.window.document.querySelector('#dl-mac-arm')?.getAttribute('href')).toBe('/dl/mac-arm?src=download')
    expect(direct.dom.window.document.querySelector('#dl-ios-tf')?.getAttribute('href')).toBe('/dl/ios?src=download-ios')
    direct.dom.window.close()
  })

  it('removes noreferrer from internal /dl/* links and hides all sponsor/promotion UI when sponsorsEnabled is false', async () => {
    for (const routeId of ['home', 'remote', 'download', 'changelog']) {
      const res = await runWebsitePage({
        routeId,
        url: `https://hsocial.app${routeId === 'home' ? '/' : `/${routeId}`}`,
      })
      const doc = res.dom.window.document

      const dlLinks = [...doc.querySelectorAll('a[href^="/dl/"]')]
      for (const a of dlLinks) {
        const rel = a.getAttribute('rel') || ''
        expect(rel, `${routeId} dl link ${a.getAttribute('href')}`).not.toContain('noreferrer')
        if (a.getAttribute('target') === '_blank') {
          expect(rel).toContain('noopener')
        }
      }

      // Even when /api/public/bootstrap returns sponsors, promotion surfaces remain hidden while sponsorsEnabled=false
      expect(doc.querySelector('#sponsors-mount'), `${routeId} #sponsors-mount`).toBeNull()
      expect(doc.querySelector('#cl-sponsor-bar'), `${routeId} #cl-sponsor-bar`).toBeNull()
      expect(doc.querySelector('#sponsor-modal'), `${routeId} #sponsor-modal`).toBeNull()
      expect(doc.querySelectorAll('[data-open-sponsor]').length, `${routeId} sponsor triggers`).toBe(0)
      expect(doc.querySelectorAll('a[href*="hrouter.net"]').length, `${routeId} hrouter links`).toBe(0)

      if (routeId === 'download') {
        const faqText = doc.querySelector('#faq-list')?.textContent || ''
        expect(faqText).not.toContain('赞助商')
        expect(faqText).not.toContain('sponsor hsocial')
      }

      res.dom.window.close()
    }
  })

  it('preserves sponsor attribution links (rel=noopener, s=hsocial_site-sponsor) when sponsorsEnabled is re-enabled', async () => {
    const enabledCopy = { ...COPY, sponsorsEnabled: true }
    for (const routeId of ['home', 'changelog']) {
      const res = await runWebsitePage({
        routeId,
        url: `https://hsocial.app${routeId === 'home' ? '/' : `/${routeId}`}`,
        copyOverride: enabledCopy,
      })
      const doc = res.dom.window.document

      const hrouterLinks = [...doc.querySelectorAll('a[href*="hrouter.net"]')]
      expect(hrouterLinks.length, `${routeId} should render sponsor links when enabled`).toBeGreaterThan(0)
      for (const a of hrouterLinks) {
        const rel = a.getAttribute('rel') || ''
        expect(rel, `${routeId} sponsor link`).toBe('noopener')
        expect(a.getAttribute('href')).toContain('s=hsocial_site-sponsor')
      }

      res.dom.window.close()
    }
  })
})
