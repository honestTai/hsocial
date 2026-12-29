import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { BrowserManager, systemChromeCandidates } from '../../dist/browser/manager.js'
import { AGENT_LIFECYCLE_CATALOG } from '../bridge/agent-manager.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const agents = Object.values(AGENT_LIFECYCLE_CATALOG).map(({ id, name, vendor, supportsAutoInstall }) => ({
  id, name, vendor, supportsAutoInstall, installed: ['codex', 'copilot', 'openclaw'].includes(id),
  defaultModel: 'default', models: [{ id: 'default', name: 'Default', efforts: [] }],
}))
const { outputFiles } = await build({
  entryPoints: [join(root, 'src/lib/agent-directory.ts')], bundle: true, write: false, format: 'esm',
})
const { agentGroup, searchAgents, missingRecommended } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
)

test('agent directory separates install states and matches names, IDs and vendors across groups', () => {
  const ids = (q) => searchAgents(agents, q).map((a) => a.id)
  assert.deepEqual(ids(' PI '), ['pi'])
  assert.deepEqual(ids('gitlab duo'), ['gitlab-duo'])
  assert.deepEqual(ids('deepseek'), ['dsh'])
  assert.deepEqual(ids('nonexistent'), [])
  assert.equal(ids('').length, agents.length)
  for (const agent of agents) {
    assert.equal(agentGroup(agent), agent.installed ? 'installed' : agent.supportsAutoInstall ? 'managed' : 'manual')
  }
  assert.deepEqual(missingRecommended(agents).map((a) => a.id), ['claude-code'])
  assert.deepEqual(missingRecommended(agents.map((a) => ({ ...a, installed: true }))), [])
})

test('picker keeps selection explicit and settings can reopen the same agent from search', {
  skip: !systemChromeCandidates().some(existsSync),
}, async (t) => {
  const oldHome = process.env.HSOCIAL_HOME
  const home = mkdtempSync(join(tmpdir(), 'hsocial-picker-'))
  process.env.HSOCIAL_HOME = home
  const browser = new BrowserManager()
  t.after(async () => {
    await browser.closeAll()
    if (oldHome === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = oldHome
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  })
  const bundle = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { AgentModelPicker } from './src/components/AgentModelPicker'
      import { AgentDirectory } from './src/components/AgentDirectory'
      import { SettingsView } from './src/views/SettingsView'
      const agents = ${JSON.stringify(agents)}
      const claw = agents.find(a => a.id === 'openclaw')
      claw.defaultModel = 'CLI default'
      claw.models = [{ id: claw.defaultModel, name: claw.defaultModel, efforts: [] }]
      agents.find(a => a.id === 'claude-code').desktopAppDetected = true
      Object.assign(agents.find(a => a.id === 'codex'), {
        installedVersion: '1.0', latestVersion: '1.1', supportsAutoUpdate: true, updateAvailable: true,
      })
      const root = document.body.appendChild(document.createElement('main'))
      window.fetch = async () => Response.json({ ok: true, data: { agents: {} } })
      window.selected = []
      function LockedDirectory() {
        const [query, setQuery] = useState('')
        return <AgentDirectory agents={agents} locked query={query} onQueryChange={setQuery} />
      }
      createRoot(root).render(<>
        <AgentModelPicker agents={agents} selectedAgentId="openclaw" selectedModelId={claw.defaultModel}
          onSelectAgentModel={(id, model) => window.selected.push([id, model])} />
        <LockedDirectory />
        <section id="settings">
          <SettingsView agents={agents} start={{ section: 'agents' }} updater={{ status: {} }}
            agentSettings={{ autoUpdateEnabled: false, checkIntervalHours: 12 }} platforms={[]} doctorChecks={[]} />
        </section>
      </>)
    ` },
    bundle: true, write: false, minify: true, jsx: 'automatic',
    define: { 'import.meta.glob': 'mockGlob' },
    banner: { js: 'var mockGlob = () => ({}); window.onerror = message => { window.uiError = message };' },
  })
  await browser.launch({ headless: true, mockKeychain: true, windowSize: { width: 960, height: 720 } })
  const evaluate = (js) => browser.evaluate('default', js)
  await evaluate(bundle.outputFiles[0].text)
  const result = await evaluate(`(async () => {
    const wait = async fn => {
      const start = performance.now()
      while (!fn()) {
        if (window.uiError) throw new Error(window.uiError)
        if (performance.now() - start > 4000) throw new Error('Missing ' + fn)
        await new Promise(requestAnimationFrame)
      }
    }
    const get = s => document.querySelector(s)
    const ids = () => [...document.querySelectorAll('[data-agent-id]')].map(el => el.dataset.agentId)
    const type = (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await wait(() => get('[aria-haspopup="dialog"]'))
    get('[aria-haspopup="dialog"]').click()
    await wait(() => ids().length === 3)
    const initial = ids()
    const defaultOnly = document.querySelectorAll('[role=dialog] input').length === 1
    get('[role=dialog] .hs-btn-primary').click()
    await wait(() => !get('[role=dialog]'))
    get('[aria-haspopup="dialog"]').click()
    await wait(() => ids().length === 3)
    const input = get('[role=dialog] input')
    type(input, 'pi')
    await wait(() => ids().length === 1)
    const filtered = ids()
    type(input, 'copilot')
    await wait(() => ids()[0] === 'copilot')
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}))
    await wait(() => get('[data-highlighted]'))
    const before = window.selected.length
    get('[data-highlighted]').click()
    await wait(() => !get('[role=dialog]'))
    const versions = get('[data-row="Codex"]').textContent.includes('v1.0 → v1.1')
    type(get('main input'), 'Claude')
    await wait(() => get('[data-row="Claude Code"]'))
    const signInNotice = /登录状态|desktop sign-in/.test(get('[data-row="Claude Code"]').textContent)
    type(get('main input'), 'cline')
    await wait(() => get('[data-row="Cline"]'))
    const locked = get('[data-row="Cline"] button').disabled
    const clineLogo = Boolean(get('[data-row="Cline"] [data-agent-mark="cline"] svg')) && !get('[data-row="Cline"] svg text')
    type(get('main input'), 'droid')
    await wait(() => get('[data-row="Factory Droid"]'))
    const droidLogo = Boolean(get('[data-row="Factory Droid"] [data-agent-mark="droid"] svg')) && !get('[data-row="Factory Droid"] svg text')
    const search = get('#settings nav input')
    const matches = []
    const visits = []
    for (let i = 0; i < 2; i++) {
      type(search, 'Pi')
      await wait(() => get('#settings nav button small'))
      matches.push(document.querySelectorAll('#settings nav button').length)
      get('#settings nav button').click()
      await wait(() => !search.value)
      visits.push(Boolean(get('#settings [data-row="Pi"]')))
      type(get('#settings input:not([type=search])'), '')
      await wait(() => !get('#settings [data-row="Pi"]'))
    }
    return { initial, defaultOnly, filtered, before, selected: window.selected, locked, clineLogo, droidLogo, versions, signInNotice, matches, visits }
  })().catch(error => ({ error: error.message }))`)
  assert.deepEqual(result, {
    initial: ['openclaw', 'codex', 'copilot'], defaultOnly: true, filtered: ['pi'], before: 1,
    selected: [['openclaw', 'CLI default'], ['copilot', 'default']], locked: true, clineLogo: true, droidLogo: true, versions: true, signInNotice: true,
    matches: [1, 1], visits: [true, true],
  })
})
