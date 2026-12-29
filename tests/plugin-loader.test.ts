import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HsocialError, toHsocialError } from '../src/core/errors.js'
import { inspectAuthHealth } from '../src/core/health.js'
import { newCredential, writeCredential } from '../src/core/auth-store.js'
import { RAW } from '../src/core/schemas.js'
import { BUILTIN_PLATFORMS } from '../src/platforms/builtins.js'
import { findPlatform, PLATFORMS, syncInstalledPlatformPlugins, unregisterExternalPlatform, workspaceProvidesPlatform } from '../src/platforms/index.js'
import { cli, useTempHome } from './helpers.js'

describe('开源核心与插件热加载机制', () => {
  const home = useTempHome()

  it('开源核心默认零内置闭源社交平台', async () => {
    expect(BUILTIN_PLATFORMS).toEqual([])
    expect(PLATFORMS).toEqual([])
    const r = await cli('platforms')
    expect(r.code).toBe(0)
    expect(r.env.data).toEqual([])
  })

  it('通过 host Plugin SDK 热加载与卸载外部 .cjs 插件（含自定义错误、RAW 与健康钩子）', async () => {
    const pluginDir = join(home.dir, 'plugins', 'acme')
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(
      join(pluginDir, 'manifest.json'),
      JSON.stringify({ id: 'acme', kind: 'plugin', name: 'Acme Social', entry: 'index.cjs', enabled: true }),
      'utf8',
    )
    writeFileSync(
      join(pluginDir, 'index.cjs'),
      `
const sdk = globalThis[Symbol.for('hsocial.pluginSdk')];
const { definePlatform } = sdk.registry;
const { HsocialError } = sdk.errors;
const { RAW } = sdk.schemas;
module.exports = definePlatform({
  id: 'acme',
  name: 'Acme',
  aliases: ['ac'],
  item: '动态',
  endpoints: {
    web: {
      guest: true,
      login: { methods: ['cookie'], default: 'cookie' },
      commands: {
        'item get': {
          coverage: 'full',
          handler: async () => async (ctx) => {
            if (ctx.args.item === 'boom') throw new HsocialError('RISK_CONTROL', 'triggered');
            const out = { id: String(ctx.args.item) };
            out[RAW] = { raw_id: ctx.args.item };
            return out;
          },
        },
      },
    },
    app: 'planned',
    pc: 'planned',
  },
  hooks: {
    health: {
      keyCookies: ['acme_sid'],
      securityKey: 'acme_security',
      securitySummary: (cred) => ({ ready: Boolean(cred?.device?.token) }),
    },
  },
});
`,
      'utf8',
    )

    const loaded = await syncInstalledPlatformPlugins()
    expect(loaded.loaded).toEqual(['acme'])
    expect(loaded.errors).toEqual([])
    expect(findPlatform('ac')?.id).toBe('acme')

    const ok = await cli('ac', 'item', 'get', '42')
    expect(ok.code).toBe(0)
    expect(ok.env.data).toEqual({ id: '42' })

    const raw = await cli('acme', 'item', 'get', '42', '--raw')
    expect(raw.code).toBe(0)
    expect(raw.env.data).toEqual({ raw_id: '42' })

    const err = await cli('acme', 'item', 'get', 'boom')
    expect(err.code).toBe(5)
    expect(err.env.error.code).toBe('RISK_CONTROL')

    const cred = newCredential({ platform: 'acme', endpoint: 'web', account: 'default', method: 'cookie' })
    cred.scopes.main!.cookies = [{ name: 'acme_sid', value: 'v1', domain: '.acme.test', path: '/', expires: null }]
    cred.device.token = 'ok'
    await writeCredential(cred)
    const health = await inspectAuthHealth({ platform: 'acme' })
    expect(health.accounts[0]).toMatchObject({
      platform: 'acme',
      status: 'healthy',
      acme_security: { ready: true },
    })

    // 卸载目录后热同步自动移除
    rmSync(pluginDir, { recursive: true, force: true })
    await syncInstalledPlatformPlugins()
    expect(findPlatform('acme')).toBeUndefined()
    expect(existsSync(pluginDir)).toBe(false)
  })

  it('热加载工作台应用内嵌平台，拒绝越界和符号链接，停用或删除后注销', async () => {
    const app = join(home.dir, 'plugins', 'suite')
    const child = join(app, 'adapters', 'demo')
    mkdirSync(child, { recursive: true })
    const configure = (platformsDir = 'adapters', enabled = true) => writeFileSync(join(app, 'manifest.json'), JSON.stringify({
      id: 'suite', name: 'Suite', kind: 'workspace-app', protocolVersion: '1', version: '1.0.0', permissions: [],
      provides: { platformsDir }, enabled,
    }))
    writeFileSync(join(child, 'manifest.json'), JSON.stringify({ id: 'demo', kind: 'platform' }))
    writeFileSync(join(child, 'index.cjs'), `module.exports = { id:'demo', name:'Demo', aliases:['dm'], defaultEndpoint:'web', endpoints:{} }`)
    configure()
    expect(await syncInstalledPlatformPlugins()).toEqual({ loaded: ['demo'], errors: [] })
    expect(findPlatform('dm')?.id).toBe('demo')
    configure('adapters', false)
    await syncInstalledPlatformPlugins()
    expect(findPlatform('dm')).toBeUndefined()
    symlinkSync(join(app, 'adapters'), join(app, 'link'), 'junction')
    for (const dir of ['../suite/adapters', join(app, 'adapters'), 'link']) {
      configure(dir)
      const { loaded, errors } = await syncInstalledPlatformPlugins()
      expect(loaded).toEqual([])
      expect(errors).toMatchObject([{ id: 'suite' }])
    }
    configure()
    symlinkSync(child, join(app, 'adapters', 'alias'), 'junction')
    const mixed = await syncInstalledPlatformPlugins()
    expect(mixed.loaded).toEqual(['demo'])
    expect(mixed.errors).toHaveLength(1)
    rmSync(app, { recursive: true, force: true })
    await syncInstalledPlatformPlugins()
    expect(findPlatform('demo')).toBeUndefined()
  })

  it('同名独立平台优先执行，保留两个工作台的归属并在热卸载时清理', async () => {
    const root = join(home.dir, 'plugins')
    const adapter = (dir: string, name: string, enabled = true) => {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'demo', kind: 'platform', enabled }))
      writeFileSync(join(dir, 'index.cjs'), `module.exports = {
        id:'demo', name:'${name}', aliases:['${name}'], defaultEndpoint:'web', endpoints:{}
      }`)
    }
    for (const id of ['alpha', 'zulu']) {
      const dir = join(root, id)
      adapter(join(dir, 'nested', 'demo'), id)
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        id, kind: 'workspace-app', provides: { platformsDir: 'nested' },
      }))
    }
    const standalone = join(root, 'demo')
    adapter(standalone, 'dev')
    const marker = join(home.dir, 'executed')
    writeFileSync(join(root, 'alpha/nested/demo/index.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'shadowed')\nmodule.exports = {id:'demo', name:'alpha', aliases:[], defaultEndpoint:'web', endpoints:{}}`)
    expect(await syncInstalledPlatformPlugins()).toEqual({ loaded: ['demo'], errors: [] })
    expect(findPlatform('demo')?.name).toBe('dev')
    expect(workspaceProvidesPlatform('alpha', 'demo')).toBe(true)
    expect(workspaceProvidesPlatform('zulu', 'demo')).toBe(true)
    expect(existsSync(marker)).toBe(false)
    expect(unregisterExternalPlatform('demo')).toBe(true)
    expect(workspaceProvidesPlatform('alpha', 'demo')).toBe(false)
    rmSync(join(root, 'alpha'), { recursive: true })
    adapter(standalone, 'dev', false)
    await syncInstalledPlatformPlugins()
    expect(findPlatform('dev')).toBeUndefined()
    expect(findPlatform('demo')?.name).toBe('zulu')
    expect(workspaceProvidesPlatform('alpha', 'demo')).toBe(false)
    expect(workspaceProvidesPlatform('zulu', 'demo')).toBe(true)
    adapter(standalone, 'dev')
    adapter(join(root, 'zulu', 'nested', 'demo'), 'zulu', false)
    adapter(join(root, 'zulu', 'nested', 'wrong'), 'invalid')
    expect((await syncInstalledPlatformPlugins()).errors).toMatchObject([{ id: 'zulu' }])
    expect(findPlatform('demo')?.name).toBe('dev')
    expect(workspaceProvidesPlatform('zulu', 'demo')).toBe(false)
  })

  it('规范平台 ID 优先于后加载插件声明的同名别名', async () => {
    const root = join(home.dir, 'plugins')
    for (const id of ['alpha', 'zulu']) {
      const dir = join(root, id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, kind: 'platform' }))
      writeFileSync(join(dir, 'index.cjs'), `module.exports = {
        id:'${id}', name:'${id}', aliases:['ALPHA','ZULU','shared'], defaultEndpoint:'web', endpoints:{}
      }`)
    }
    await syncInstalledPlatformPlugins()
    expect(findPlatform('alpha')?.id).toBe('alpha')
    expect(findPlatform('zulu')?.id).toBe('zulu')
    expect(findPlatform('shared')).toBeDefined()
    unregisterExternalPlatform('alpha')
    unregisterExternalPlatform('zulu')
  })

  it('跨 realm HsocialError 鸭子类型兼容与 RAW Symbol.for 共享', () => {
    const fakeErr = Object.assign(new Error('rate limited'), { name: 'HsocialError', code: 'RISK_CONTROL', hint: 'wait' })
    const converted = toHsocialError(fakeErr)
    expect(converted).toBeInstanceOf(HsocialError)
    expect(converted.code).toBe('RISK_CONTROL')
    expect(converted.hint).toBe('wait')
    expect(RAW).toBe(Symbol.for('hsocial.raw'))
  })
})
