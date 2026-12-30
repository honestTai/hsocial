import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(root, '../..')

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
  }
}

async function loadDesktopModules() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { createElement } from 'react'
        import { renderToStaticMarkup } from 'react-dom/server'
        import { DesktopI18nProvider } from './lib/i18n.tsx'
        import * as starLib from './lib/github-star.ts'
        import { SidebarGitHubStarEntry, UpdateModalStarFooter } from './components/GitHubStarPrompts.tsx'
        export { starLib }
        export const renderSidebarStar = (props) =>
          renderToStaticMarkup(createElement(DesktopI18nProvider, null, createElement(SidebarGitHubStarEntry, props)))
        export const renderUpdateFooter = (props) =>
          renderToStaticMarkup(createElement(DesktopI18nProvider, null, createElement(UpdateModalStarFooter, props)))
      `,
      resolveDir: join(root, '../src'),
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs',
    jsx: 'automatic',
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(
    mod,
    mod.exports,
    createRequire(import.meta.url),
  )
  return mod.exports
}

test('github-star.ts persists dismiss and starred actions safely', async () => {
  const { starLib } = await loadDesktopModules()
  const storage = createMemoryStorage()

  assert.equal(starLib.HSOCIAL_GITHUB_REPO_URL, 'https://github.com/honestTai/hsocial')

  const initial = starLib.readGitHubStarPromptPrefs(storage)
  assert.deepEqual(initial, { starred: false, dismissedSidebar: false, dismissedUpdate: false })
  assert.equal(starLib.shouldShowSidebarStarEntry(initial, 'pending'), true)
  assert.equal(starLib.shouldShowUpdateModalStarFooter(initial, 'pending'), true)

  // Dismissing update modal only hides update modal, not sidebar
  const afterDismissUpdate = starLib.writeGitHubStarPromptAction('dismiss_update', storage)
  assert.equal(starLib.shouldShowUpdateModalStarFooter(afterDismissUpdate, 'pending'), false)
  assert.equal(starLib.shouldShowSidebarStarEntry(afterDismissUpdate, 'pending'), true)

  // Dismissing sidebar hides sidebar permanently
  const afterDismissSidebar = starLib.writeGitHubStarPromptAction('dismiss_sidebar', storage)
  assert.equal(starLib.shouldShowSidebarStarEntry(afterDismissSidebar, 'pending'), false)

  // Clicking star hides both surfaces permanently
  const freshStorage = createMemoryStorage()
  const afterStar = starLib.writeGitHubStarPromptAction('starred', freshStorage)
  assert.equal(starLib.shouldShowSidebarStarEntry(afterStar, 'pending'), false)
  assert.equal(starLib.shouldShowUpdateModalStarFooter(afterStar, 'pending'), false)

  // Existing bridge 'starred' status suppresses prompts even on empty localStorage
  assert.equal(starLib.shouldShowSidebarStarEntry(initial, 'starred'), false)
  assert.equal(starLib.shouldShowUpdateModalStarFooter(initial, 'starred'), false)

  // Corrupted storage falls back cleanly without throwing
  const badStorage = createMemoryStorage()
  badStorage.setItem(starLib.GITHUB_STAR_PROMPT_STORAGE_KEY, '{broken-json')
  assert.deepEqual(starLib.readGitHubStarPromptPrefs(badStorage), {
    starred: false,
    dismissedSidebar: false,
    dismissedUpdate: false,
  })
})

test('SidebarGitHubStarEntry and UpdateModalStarFooter render expected restrained UI', async () => {
  const { renderSidebarStar, renderUpdateFooter } = await loadDesktopModules()

  const expandedHtml = renderSidebarStar({
    compact: false,
    starCount: 11,
    onOpenStar: () => {},
    onDismiss: () => {},
  })
  assert.match(expandedHtml, /GitHub Star/)
  assert.match(expandedHtml, /· 11/)
  assert.match(expandedHtml, /开源免费 · 去 GitHub 点个 Star 支持持续维护/)

  const compactHtml = renderSidebarStar({
    compact: true,
    starCount: 11,
    onOpenStar: () => {},
    onDismiss: () => {},
  })
  assert.doesNotMatch(compactHtml, />GitHub Star</)
  assert.match(compactHtml, /开源免费 · 去 GitHub 点个 Star 支持持续维护/)

  const footerHtml = renderUpdateFooter({
    onOpenStar: () => {},
    onDismiss: () => {},
  })
  assert.match(footerHtml, /开源免费、持续高频更新中 —— 如果 hsocial 帮到了你，欢迎去 GitHub 点个 Star/)
  assert.match(footerHtml, /去点 Star ↗/)
  assert.match(footerHtml, /不再提示/)
})

test('website built dist includes post-download Star toast and Windows format highlights', async () => {
  const [zhHome, zhDl, enDl, appJs] = await Promise.all([
    readFile(join(repoRoot, 'website/dist/index.html'), 'utf8'),
    readFile(join(repoRoot, 'website/dist/download/index.html'), 'utf8'),
    readFile(join(repoRoot, 'website/dist/en/download/index.html'), 'utf8'),
    readFile(join(repoRoot, 'website/dist/app.js'), 'utf8'),
  ])

  // Chinese toast markup present on home & download pages
  for (const html of [zhHome, zhDl]) {
    assert.match(html, /id="dl-star-toast"/)
    assert.match(html, /安装包已开始下载/)
    assert.match(html, /hsocial 开源免费、无商业套路，顺手点个 Star 就是最大支持/)
    assert.match(html, /去 GitHub 点 Star ↗/)
    assert.match(html, /https:\/\/github\.com\/honestTai\/hsocial/)
  }

  // English download page toast & Windows formats
  assert.match(enDl, /Download started/)
  assert.match(enDl, /hsocial is open-source and free\. A GitHub Star helps more devs discover it\./)
  assert.match(enDl, /Star on GitHub ↗/)

  // Download page highlights .exe / .msi / .msix and gentle GitHub repo bar
  for (const html of [zhDl, enDl]) {
    assert.match(html, /<code>\.exe<\/code><code>\.msi<\/code><code>\.msix<\/code>/)
    assert.match(html, /class="dl-oss-bar"/)
  }

  // app.js covers all installer routes and buttons without blocking default download navigation
  assert.match(appJs, /mac-arm\(\?:-zip\)\?\|mac-intel\|win-x64/)
  assert.match(appJs, /#hero-cta-btn, #cinema-dl-btn, #dl-mac-arm, #dl-mac-intel, #dl-win-exe/)
  assert.match(appJs, /DL_STAR_AUTO_HIDE_MS = 12000/)
  assert.match(appJs, /localStorage\.setItem\(DL_STAR_STORAGE_KEY/)
})
