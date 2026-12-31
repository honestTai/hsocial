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
  localePath: (routePath: string, locale?: 'zh' | 'en') => string
  renderPageHtml: (
    route: WebsiteRoute,
    copy: Record<string, unknown>,
    github: Record<string, unknown>,
    safeSiteDataJson: string,
    locale?: 'zh' | 'en',
  ) => string
}

const WEBSITE_SRC = resolve(process.cwd(), 'website/src')
const APP_JS = readFileSync(resolve(WEBSITE_SRC, 'app.js'), 'utf8')
const STYLE_CSS = readFileSync(resolve(WEBSITE_SRC, 'style.css'), 'utf8')
const COPY = {
  ...JSON.parse(readFileSync(resolve(WEBSITE_SRC, 'copy.json'), 'utf8')),
  defaultChangelog: JSON.parse(readFileSync(resolve(WEBSITE_SRC, 'changelog.json'), 'utf8')),
}
const SAFE_JSON = JSON.stringify({ ...COPY, github: { release: COPY.version, stars: 100, days: [] } }).replace(/</g, '\\u003c')
const templatesMod = (await import(pathToFileURL(resolve(WEBSITE_SRC, 'templates.mjs')).href)) as TemplatesModule

// CJK ideographs + full-width CJK punctuation
const CJK_RE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/

const BANNED_MIXED_IN_ZH = [
  'Privacy Policy',
  'Zero data collection',
  'Get started with',
  'Quick Setup in 3 Steps',
  'Troubleshooting',
  'Contact & Community',
  'Effective Date',
  'LAUNCH FILM',
  'OFFICIAL MARKETPLACE',
  'ZERO-TRUST · NOISE IK',
  'WORKBENCH ·',
  'CHANGELOG ·',
  'Code signing policy',
  'Release Thread',
  '(Premier',
  '(Company',
  '(Personal',
]

function renderRoute(id: string, locale: 'zh' | 'en' = 'zh'): string {
  const route = templatesMod.ROUTES.find((r) => r.id === id)
  if (!route) throw new Error(`Unknown route: ${id}`)
  return templatesMod.renderPageHtml(route, COPY, { release: COPY.version, days: [] }, SAFE_JSON, locale)
}

async function runPage(options: {
  routeId: string
  url: string
  locale?: 'zh' | 'en'
  navigatorLanguage?: string
}): Promise<JSDOM> {
  const html = renderRoute(options.routeId, options.locale ?? 'zh').replace(/<script defer src="\/app\.js[^"]*"><\/script>/, '')
  const dom = new JSDOM(html, {
    url: options.url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(win) {
      if (options.navigatorLanguage) {
        Object.defineProperty(win.navigator, 'language', {
          value: options.navigatorLanguage,
          configurable: true,
        })
        Object.defineProperty(win.navigator, 'languages', {
          value: [options.navigatorLanguage],
          configurable: true,
        })
      }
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
      win.fetch = (async () => ({
        ok: true,
        async json() {
          return {
            ok: true,
            data: {
              sponsors: COPY.defaultSponsors,
              latestRelease: { version: COPY.version, pubDate: Date.now(), artifacts: {} },
            },
          }
        },
      })) as unknown as typeof win.fetch
    },
  })

  dom.window.eval(APP_JS)
  await new Promise((r) => setTimeout(r, 20))
  return dom
}

function collectVisibleAndAccessibleText(doc: Document): string[] {
  const clone = doc.body.cloneNode(true) as HTMLElement
  clone.querySelectorAll('script, style, [data-lang-toggle]').forEach((el) => el.remove())

  const chunks: string[] = [doc.title]
  const metaDesc = doc.querySelector('meta[name="description"]')?.getAttribute('content')
  if (metaDesc) chunks.push(metaDesc)

  const bodyText = clone.textContent || ''
  chunks.push(bodyText)

  clone.querySelectorAll('[alt], [placeholder], [aria-label]').forEach((el) => {
    for (const attr of ['alt', 'placeholder', 'aria-label']) {
      const val = el.getAttribute(attr)
      if (val) chunks.push(val)
    }
  })

  return chunks
}

describe('hsocial website strict single-language isolation & mobile nav contracts', () => {
  it('renders strictly English (zero CJK anywhere outside the language toggle) on all 11 pages for ?lang=en', async () => {
    for (const route of templatesMod.ROUTES) {
      const dom = await runPage({
        routeId: route.id,
        url: `https://hsocial.app${route.path}?lang=en`,
        navigatorLanguage: 'zh-CN',
      })
      const doc = dom.window.document

      expect(doc.documentElement.lang, `${route.id} lang`).toBe('en')
      expect(doc.querySelector('[data-lang-toggle]')?.textContent?.trim(), `${route.id} toggle`).toBe('中文')

      const chunks = collectVisibleAndAccessibleText(doc)
      for (const chunk of chunks) {
        const match = chunk.match(CJK_RE)
        expect(match, `${route.id} leaked CJK "${match?.[0]}" in: ${chunk.slice(0, 200)}`).toBeNull()
      }

      // Check English doc links in footer
      const quickStartHref = doc.querySelector('[data-i18n="footer.links.quickstart"]')?.getAttribute('href')
      expect(quickStartHref, `${route.id} quickstart link`).toContain('/docs/en/quick-start.md')
      const policyHref = doc.querySelector('[data-i18n="footer.links.codeSigningPolicy"]')?.getAttribute('href')
      expect(policyHref, `${route.id} code signing policy link`).toContain('/blob/master/CODE_SIGNING_POLICY.md')

      dom.window.close()
    }
  })

  it('renders strictly Chinese (zero mixed bilingual headers/copy) on all 11 pages for ?lang=zh', async () => {
    for (const route of templatesMod.ROUTES) {
      const dom = await runPage({
        routeId: route.id,
        url: `https://hsocial.app${route.path}?lang=zh`,
        navigatorLanguage: 'en-US',
      })
      const doc = dom.window.document

      expect(doc.documentElement.lang, `${route.id} lang`).toBe('zh-CN')
      expect(doc.querySelector('[data-lang-toggle]')?.textContent?.trim(), `${route.id} toggle`).toBe('EN')

      const combined = collectVisibleAndAccessibleText(doc).join('\n')
      for (const banned of BANNED_MIXED_IN_ZH) {
        expect(combined, `${route.id} should not contain mixed English "${banned}" in ZH mode`).not.toContain(banned)
      }

      // Check Chinese doc links in footer
      const quickStartHref = doc.querySelector('[data-i18n="footer.links.quickstart"]')?.getAttribute('href')
      expect(quickStartHref, `${route.id} quickstart link`).toContain('/docs/zh-CN/quick-start.md')
      const policyHref = doc.querySelector('[data-i18n="footer.links.codeSigningPolicy"]')?.getAttribute('href')
      expect(policyHref, `${route.id} code signing policy link`).toContain('/docs/zh-CN/code-signing-policy.md')

      dom.window.close()
    }
  })

  it('defaults non-Chinese browser locales strictly to English and Chinese locales strictly to Chinese', async () => {
    for (const locale of ['en-US', 'ja-JP', 'fr-FR', 'de-DE', 'ko-KR']) {
      const dom = await runPage({
        routeId: 'privacy',
        url: 'https://hsocial.app/privacy',
        navigatorLanguage: locale,
      })
      expect(dom.window.document.documentElement.lang, `locale=${locale}`).toBe('en')
      const combined = collectVisibleAndAccessibleText(dom.window.document).join('\n')
      expect(CJK_RE.test(combined), `locale=${locale} should contain zero CJK`).toBe(false)
      dom.window.close()
    }

    for (const locale of ['zh-CN', 'zh-TW', 'zh-HK']) {
      const dom = await runPage({
        routeId: 'support',
        url: 'https://hsocial.app/support',
        navigatorLanguage: locale,
      })
      expect(dom.window.document.documentElement.lang, `locale=${locale}`).toBe('zh-CN')
      expect(dom.window.document.querySelector('h1')?.textContent).toContain('快速上手')
      dom.window.close()
    }
  })

  it('toggles language cleanly across ?lang= URLs and controls the mobile navigation drawer', async () => {
    const dom = await runPage({
      routeId: 'privacy',
      url: 'https://hsocial.app/privacy?lang=en',
      navigatorLanguage: 'zh-CN',
    })
    const doc = dom.window.document

    expect(doc.documentElement.lang).toBe('en')
    const toggleBtn = doc.querySelector('[data-lang-toggle]') as HTMLButtonElement
    toggleBtn.click()
    expect(doc.documentElement.lang).toBe('zh-CN')
    expect(dom.window.location.search).toBe('?lang=zh')
    expect(dom.window.localStorage.getItem('hsocial_lang')).toBe('zh')

    const menuBtn = doc.querySelector('#nav-menu-btn') as HTMLButtonElement
    const drawer = doc.querySelector('#mobile-nav-drawer') as HTMLElement
    expect(drawer.hidden).toBe(true)
    menuBtn.click()
    expect(drawer.hidden).toBe(false)
    expect(menuBtn.getAttribute('aria-expanded')).toBe('true')

    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(drawer.hidden).toBe(true)
    expect(menuBtn.getAttribute('aria-expanded')).toBe('false')

    dom.window.close()
  })

  it('emits Zero-JS dual-language SSR HTML with strict SEO canonical, bidirectional hreflang, and localized JSON-LD', () => {
    for (const route of templatesMod.ROUTES) {
      const zhUrl = `https://hsocial.app${route.path}`
      const enUrl = `https://hsocial.app${templatesMod.localePath(route.path, 'en')}`

      // 1) Zero-JS English SSR HTML (no JS executed)
      const enHtml = renderRoute(route.id, 'en')
      const enDom = new JSDOM(enHtml, { url: enUrl })
      const enDoc = enDom.window.document

      expect(enDoc.documentElement.lang, `${route.id} en SSR lang`).toBe('en')
      expect(enDoc.querySelector('link[rel="canonical"]')?.getAttribute('href'), `${route.id} en canonical`).toBe(enUrl)
      expect(enDoc.querySelector('link[hreflang="zh-CN"]')?.getAttribute('href')).toBe(zhUrl)
      expect(enDoc.querySelector('link[hreflang="en"]')?.getAttribute('href')).toBe(enUrl)
      expect(enDoc.querySelector('link[hreflang="x-default"]')?.getAttribute('href')).toBe(enUrl)
      expect(enDoc.querySelector('meta[property="og:locale"]')?.getAttribute('content')).toBe('en_US')

      for (const chunk of collectVisibleAndAccessibleText(enDoc)) {
        const m = chunk.match(CJK_RE)
        expect(m, `${route.id} Zero-JS en SSR leaked CJK "${m?.[0]}" in: ${chunk.slice(0, 160)}`).toBeNull()
      }

      const enLdRaw = enDoc.querySelector('script[type="application/ld+json"]')?.textContent || ''
      expect(CJK_RE.test(enLdRaw), `${route.id} en JSON-LD should contain zero CJK`).toBe(false)
      const enLd = JSON.parse(enLdRaw) as { '@graph': Array<Record<string, unknown>> }
      const enWebPage = enLd['@graph'].find((g) => g['@type'] === 'WebPage')
      expect(enWebPage?.inLanguage).toBe('en')
      expect(enWebPage?.url).toBe(enUrl)
      const enBc = enLd['@graph'].find((g) => g['@type'] === 'BreadcrumbList') as
        | { itemListElement: Array<{ name: string }> }
        | undefined
      if (route.id === 'privacy') expect(enBc?.itemListElement[1]?.name).toBe('Privacy Policy')
      if (route.id === 'support') expect(enBc?.itemListElement[1]?.name).toBe('Support')
      enDom.window.close()

      // 2) Zero-JS Chinese SSR HTML (no JS executed)
      const zhHtml = renderRoute(route.id, 'zh')
      const zhDom = new JSDOM(zhHtml, { url: zhUrl })
      const zhDoc = zhDom.window.document

      expect(zhDoc.documentElement.lang, `${route.id} zh SSR lang`).toBe('zh-CN')
      expect(zhDoc.querySelector('link[rel="canonical"]')?.getAttribute('href'), `${route.id} zh canonical`).toBe(zhUrl)
      expect(zhDoc.querySelector('link[hreflang="zh-CN"]')?.getAttribute('href')).toBe(zhUrl)
      expect(zhDoc.querySelector('link[hreflang="en"]')?.getAttribute('href')).toBe(enUrl)
      expect(zhDoc.querySelector('link[hreflang="x-default"]')?.getAttribute('href')).toBe(enUrl)
      expect(zhDoc.querySelector('meta[property="og:locale"]')?.getAttribute('content')).toBe('zh_CN')

      const zhLd = JSON.parse(zhDoc.querySelector('script[type="application/ld+json"]')?.textContent || '{}') as {
        '@graph': Array<Record<string, unknown>>
      }
      const zhWebPage = zhLd['@graph'].find((g) => g['@type'] === 'WebPage')
      expect(zhWebPage?.inLanguage).toBe('zh-CN')
      const zhBc = zhLd['@graph'].find((g) => g['@type'] === 'BreadcrumbList') as
        | { itemListElement: Array<{ name: string }> }
        | undefined
      if (route.id === 'privacy') expect(zhBc?.itemListElement[1]?.name).toBe('隐私政策')
      if (route.id === 'support') expect(zhBc?.itemListElement[1]?.name).toBe('技术支持')
      zhDom.window.close()
    }
  })

  it('switches canonical path cleanly between /privacy and /en/privacy when toggling language without ?lang=', async () => {
    const dom = await runPage({
      routeId: 'privacy',
      locale: 'en',
      url: 'https://hsocial.app/en/privacy',
      navigatorLanguage: 'zh-CN',
    })
    const doc = dom.window.document

    expect(doc.documentElement.lang).toBe('en')
    expect(doc.querySelector('a[data-page-href="/support"]')?.getAttribute('href')).toBe('/en/support')

    const toggleBtn = doc.querySelector('[data-lang-toggle]') as HTMLButtonElement
    toggleBtn.click()

    expect(doc.documentElement.lang).toBe('zh-CN')
    expect(dom.window.location.pathname).toBe('/privacy')
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://hsocial.app/privacy')
    expect(doc.querySelector('a[data-page-href="/support"]')?.getAttribute('href')).toBe('/support')

    toggleBtn.click()
    expect(doc.documentElement.lang).toBe('en')
    expect(dom.window.location.pathname).toBe('/en/privacy')
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://hsocial.app/en/privacy')
    expect(doc.querySelector('a[data-page-href="/support"]')?.getAttribute('href')).toBe('/en/support')

    dom.window.close()
  })

  it('ships responsive CSS for mobile drawer, mobile hub, and editorial doc cards without undefined classes', () => {
    expect(STYLE_CSS).toContain('.mobile-nav-drawer')
    expect(STYLE_CSS).toContain('.hub-mobile')
    expect(STYLE_CSS).toContain('.doc-card')
    expect(STYLE_CSS).toContain('.cmp-table-scroll')
    expect(STYLE_CSS).toContain('.docs-grid')
    expect(STYLE_CSS).toContain('overflow-wrap: anywhere')
  })

  it('syncs OpenGraph, Twitter, and JSON-LD metadata on language toggle and preserves /compare DOM across bootstrap refresh', async () => {
    const dom = await runPage({
      routeId: 'compare',
      locale: 'zh',
      url: 'https://hsocial.app/compare',
      navigatorLanguage: 'zh-CN',
    })
    const doc = dom.window.document

    const firstTable = doc.querySelector('#compare-content table')
    expect(firstTable).not.toBeNull()
    expect(doc.querySelector('meta[property="og:locale"]')?.getAttribute('content')).toBe('zh_CN')

    const toggleBtn = doc.querySelector('[data-lang-toggle]') as HTMLButtonElement
    toggleBtn.click()

    expect(doc.documentElement.lang).toBe('en')
    expect(doc.querySelector('meta[property="og:locale"]')?.getAttribute('content')).toBe('en_US')
    expect(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')).toContain('Compare')
    expect(doc.querySelector('meta[name="twitter:title"]')?.getAttribute('content')).toContain('Compare')

    const ldRaw = doc.querySelector('script[type="application/ld+json"]')?.textContent || ''
    expect(CJK_RE.test(ldRaw)).toBe(false)
    const ld = JSON.parse(ldRaw) as { '@graph': Array<Record<string, unknown>> }
    const webPage = ld['@graph'].find((g) => g['@type'] === 'WebPage')
    const faqPage = ld['@graph'].find((g) => g['@type'] === 'FAQPage')
    expect(webPage?.inLanguage).toBe('en')
    expect(webPage?.url).toBe('https://hsocial.app/en/compare')
    expect(faqPage?.inLanguage).toBe('en')

    dom.window.close()
  })
})
