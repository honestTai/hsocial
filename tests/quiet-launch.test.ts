import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager } from '../src/browser/manager.js'
import { appBundleOf, launchQuietly } from '../src/browser/quiet-launch.js'
import { chromeKeychainArgs, openChromium } from '../src/core/chromium.js'
import { createLogger } from '../src/core/log.js'
import { useTempHome } from './helpers.js'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

vi.mock(import('node:child_process'), { spy: true })

describe('Chrome keychain isolation', () => {
  useTempHome()
  afterEach(() => { vi.unstubAllEnvs() })

  it('only enables the mock keychain on macOS with an explicit opt-in', () => {
    expect(chromeKeychainArgs(true, 'darwin')).toEqual(['--use-mock-keychain'])
    expect(chromeKeychainArgs(false, 'darwin')).toEqual([])
    expect(chromeKeychainArgs(undefined, 'darwin')).toEqual([])
    expect(chromeKeychainArgs(true, 'linux')).toEqual([])
    expect(chromeKeychainArgs(true, 'win32')).toEqual([])
  })

  // Capture the real argument list before starting a process or opening a keychain.
  async function launchArgs(start: () => Promise<unknown>) {
    const mock = vi.mocked(spawn).mockImplementationOnce(() => { throw new Error('launch intercepted') })
    await expect(start()).rejects.toThrow('launch intercepted')
    return mock.mock.lastCall?.[1]
  }

  it.each([true, false])('isolates temporary pipe profiles by default (headed=%s)', async (headed) => {
    const args = await launchArgs(() => openChromium({ executable: process.execPath, proxy: null, log: createLogger(), headed }))
    expect(args).toContain('--remote-debugging-pipe')
    expect(args?.includes('--use-mock-keychain')).toBe(process.platform === 'darwin')
  })

  it('keeps managed profiles on their original keychain unless a fixture opts in', async () => {
    vi.stubEnv('HSOCIAL_CHROME_PATH', process.execPath)
    vi.stubEnv('HSOCIAL_CHROME_NO_SANDBOX', '1')
    const browser = new BrowserManager()
    for (const profile of ['ws-default', 'hsocial-vault', 'acct-user', 'dev-user']) {
      const args = await launchArgs(() => browser.launch({ profile, headless: true }))
      expect(args).toContain('--headless=new')
      expect(args).not.toContain('--use-mock-keychain')
    }
    const args = await launchArgs(() => browser.launch({ profile: 'ws-fixture', mockKeychain: true }))
    expect(args?.includes('--use-mock-keychain')).toBe(process.platform === 'darwin')
  })
})

describe('starting headless Chrome without a Dock icon', () => {
  it('only takes over the main program of a macOS app', () => {
    expect(appBundleOf(CHROME, 'darwin')).toBe('/Applications/Google Chrome.app')
    expect(appBundleOf('/Applications/Google Chrome.app/Contents/MacOS/wrapper', 'darwin')).toBeNull()
    expect(appBundleOf('/opt/homebrew/bin/chromium', 'darwin')).toBeNull()
    expect(appBundleOf(CHROME, 'linux')).toBeNull()
  })

  it('falls back to an ordinary start when the system cannot do it', async () => {
    for (const out of ['', 'unsupported', 'failed', '0', '-1', '1']) {
      expect(await launchQuietly(CHROME, [], async () => out, 'darwin')).toBeNull()
    }
    let asked = false
    expect(await launchQuietly('/usr/bin/google-chrome', [], async () => { asked = true; return '42' }, 'linux')).toBeNull()
    expect(asked).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('passes the arguments on and notices when the process ends', async () => {
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    let seen: unknown
    const proc = await launchQuietly(CHROME, ['--headless=new', 'about:blank'], async (app, args) => { seen = [app, args]; return `${child.pid}\n` }, 'darwin')
    expect(seen).toEqual(['/Applications/Google Chrome.app', ['--headless=new', 'about:blank']])
    expect(proc?.pid).toBe(child.pid)
    expect(proc?.exitCode).toBeNull()
    const ended = once(proc as never, 'exit')
    proc?.kill('SIGTERM')
    await ended
    expect(proc?.exitCode).toBe(0)
  })
})
