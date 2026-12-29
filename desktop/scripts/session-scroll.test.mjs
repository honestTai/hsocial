import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import tailwind from '@tailwindcss/vite'
import { build } from 'esbuild'
import { build as buildStyles } from 'vite'
import { BrowserManager, systemChromeCandidates } from '../../dist/browser/manager.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const skip = !systemChromeCandidates().some(existsSync)

test('Scrolling through lazy chat images keeps row positions across load, release and re-entry', { skip }, async (t) => {
  const previous = process.env.HSOCIAL_HOME
  const home = mkdtempSync(join(tmpdir(), 'hsocial-scroll-'))
  process.env.HSOCIAL_HOME = home
  const browser = new BrowserManager()
  t.after(async () => {
    await browser.closeAll()
    if (previous === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  })
  // Compile the actual thread and stylesheet in memory, independently of any prior UI build.
  const { output } = await buildStyles({
    root, configFile: false, logLevel: 'error', plugins: [tailwind()],
    build: { write: false, rollupOptions: { input: join(root, 'src/index.css') } },
  })
  const css = output.find((file) => file.fileName.endsWith('.css')).source
  const { outputFiles } = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { SessionView } from './src/views/SessionView'
      const entries = []
      for (let i = 0; i < 8; i++) {
        const at = new Date(1000 * (i + 1)).toISOString()
        const names = Array.from({length: 6}, (_, j) => 'image-' + i + '-' + j + '.png')
        const attachments = names.map(name => ({ id: name, name, path: name }))
        entries.push({ kind: 'user', id: 'u' + i, at, text: 'Look', attachments })
        entries.push({ kind: 'assistant', id: 'a' + i, at, text: names.map(name => '\`exports/' + name + '\`').join(' ') })
      }
      const session = {id: 'test', agentId: 'codex', entries}
      const el = document.body.appendChild(document.createElement('div'))
      el.id = 'root'
      createRoot(el, { onUncaughtError(error) { window.renderError = error.message } }).render(<SessionView session={session} executionHostId="test" agents={[]}
        selectedAgentId="codex" artifacts={[]} running={false} onPreviewFile={() => {}} />)
    ` },
    bundle: true, write: false, minify: true, jsx: 'automatic',
    plugins: [{ name: 'omit-lazy-panes', setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => args.kind === 'dynamic-import' ? { path: args.path, external: true } : undefined)
    } }],
  })
  await browser.launch({ headless: true, mockKeychain: true, windowSize: { width: 960, height: 800 } })
  const evaluate = (expression) => browser.evaluate('default', expression)
  await evaluate(`
    document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css)}
    window.EventSource = class extends EventTarget { close() {} }
    const ready = new Promise(resolve => window.release = resolve)
    window.fetch = async (_, { body }) => {
      if (body.includes('image-0-')) await ready
      return Response.json({ok: true, data: {file: {kind: 'svg'}, text: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"/>'}})
    }
    ${outputFiles[0].text}
  `)
  const result = await evaluate(`(async () => {
    const waitFor = async fn => {
      const start = performance.now()
      while (!fn()) {
        if (window.renderError) throw new Error(window.renderError)
        if (performance.now() - start > 4000) throw new Error('Timed out waiting for ' + fn)
        await new Promise(requestAnimationFrame)
      }
    }
    await waitFor(() => document.querySelector('[data-select-scope="thread"]'))
    const scroller = document.querySelector('[data-select-scope="thread"]')
    const buttons = [...scroller.querySelectorAll('button[title$=".png"]')]
    const first = buttons[0], reply = buttons[6], last = buttons.at(-1)
    const loaded = b => b.querySelector('img')?.naturalWidth > 0
    const layout = () => [scroller.scrollHeight, ...buttons.map(b => [b.offsetTop, b.offsetWidth, b.offsetHeight])]
    await waitFor(() => loaded(last))
    scroller.scrollTop = 0
    await waitFor(() => !last.querySelector('img'))
    const loading = layout()
    window.release()
    await waitFor(() => loaded(first) && loaded(reply))
    const visible = layout()
    scroller.scrollBy(0, 2400)
    await waitFor(() => !first.querySelector('img') && !reply.querySelector('img'))
    const released = layout(), top = scroller.scrollTop
    scroller.scrollTop = 0
    await waitFor(() => loaded(first) && loaded(reply))
    return {loading, visible, released, reloaded: layout(), top, lastLoaded: !!last.querySelector('img')}
  })().catch(error => ({error: String(error), top: document.querySelector('[data-select-scope="thread"]')?.scrollTop, images: document.images.length}))`)
  assert.ok(!result.error, JSON.stringify(result))
  assert.equal(result.loading.length, 97)
  assert.deepEqual(result.visible, result.loading)
  assert.deepEqual(result.released, result.visible)
  assert.deepEqual(result.reloaded, result.visible)
  assert.equal(result.top, 2400)
  assert.equal(result.lastLoaded, false)
})
