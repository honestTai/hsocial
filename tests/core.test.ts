import { createHash, createHmac } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { errors as undiciErrors } from 'undici'
import { z } from 'zod'
import { satisfies } from '../src/cli/commands/doctor.js'
import { nativeHint } from '../src/cli/hints.js'
import { ACCOUNT_RE, checkAccountName, getCurrent, listAccounts, newCredential, readCredential, setCurrent, writeCredential } from '../src/core/auth-store.js'
import { checkProxy, getConfig, listConfig, loadConfig, parseKey, resolveNetwork, setConfig, unsetConfig } from '../src/core/config.js'
import { CookieJar } from '../src/core/cookies.js'
import { EXIT_CODES } from '../src/core/errors.js'
import { isoNow, writeFileAtomic } from '../src/core/fsutil.js'
import { hmacSha256Hex, md5Hex, sha256Hex } from '../src/core/hash.js'
import { toNetworkError } from '../src/core/http.js'
import { createLogger, redact } from '../src/core/log.js'
import * as n from '../src/core/normalize.js'
import { describeOption, filter, flagName, parseDuration, PUBLISH } from '../src/core/options.js'
import { jsonLoads } from '../src/core/py.js'
import { checkMsgSend } from '../src/core/vocab.js'
import { cli, useTempHome } from './helpers.js'

const home = useTempHome({ mockPlatforms: true })

describe('errors', () => {
  it('退出码（AGENTS 6.4）', () => {
    expect(EXIT_CODES).toEqual({
      ERROR: 1,
      USAGE: 2,
      UNSUPPORTED: 2,
      CONFIRM_REQUIRED: 2,
      AUTH_REQUIRED: 3,
      AUTH_EXPIRED: 3,
      NOT_IMPLEMENTED: 4,
      RISK_CONTROL: 5,
      NETWORK: 6,
      UPSTREAM: 7,
    })
  })
})

describe('log.redact', () => {
  it('Basic 凭证在独立文本和日志中打码，保留 Markdown、标点和正常文案', () => {
    const candidates = ['a', 'é', '中文'].map(name => Buffer.from(`${name}:b`).toString('base64'))
    const cases = ['Basic UI', 'Basic setup', 'Basic setup: overview', 'Basic settings', 'Basic authentication flow',
      'Basic navigation'].map(text => [text, text])
    for (const candidate of candidates) {
      for (const suffix of ['', '`', '**', ':', '：', '…', '.', ')', ']', '。', '"', "'"]) {
        const prefix = ['`', '**'].includes(suffix) ? suffix : ''
        cases.push([`${prefix}Basic ${candidate}${suffix}`, `${prefix}Basic ***${suffix}`])
      }
    }
    // A literal password has no punctuation boundary. Only a matching outer wrapper survives.
    const plain = 'Basic user:'
    for (const char of "*[](){},;\"'`.:：…!&") {
      for (const password of [char + 'fixture', `pa${char}ss`, 'fixture' + char]) {
        cases.push([plain + password, 'Basic ***'])
      }
    }
    const mixed = ['a*b', '(c,d;e'].join('')
    cases.push([plain + mixed, 'Basic ***'], ['Authorization: ' + plain + mixed, 'Authorization: Basic ***'],
      ['(' + plain + mixed + ']', '(Basic ***'], [plain + 'fixture!)', 'Basic ***'])
    for (const [open, close] of [['`', '`'], ['**', '**'], ['"', '"'], ["'", "'"], ['(', ')'], ['[', ']'], ['{', '}']]) {
      cases.push([`${open}${plain}p*ss${close}`, `${open}Basic ***${close}`])
    }
    expectRedactedLogs(cases)
  })

  it('Basic 不跨越 JSON 字段，截断日志也会遮住相邻的授权信息', () => {
    const authorization = 'Bearer ' + 'fixtureMarker'
    const cases: string[][] = []
    for (const title of ['Basic UI', 'Basic user:' + 'pass', 'Basic user:' + '*[a(b,c;d', 'Basic user:' + 'a"b']) {
      const safeTitle = title === 'Basic UI' ? title : 'Basic ***'
      const raw = { title, authorization, next: 'visible' }
      const safe = { title: safeTitle, authorization: '***', next: 'visible' }
      cases.push([JSON.stringify(raw), JSON.stringify(safe)], [JSON.stringify([raw]), JSON.stringify([safe])])
    }
    for (const quote of ['"', "'"]) {
      const wrapped = `${quote}Basic user:a,;b${quote},${quote}next${quote}:${quote}visible${quote}`
      cases.push([wrapped, `${quote}Basic ***${quote},${quote}next${quote}:${quote}visible${quote}`])
    }
    cases.push([`{"title":"Basic UI","authorization":"${authorization}`, '{"title":"Basic UI","authorization":"***'])
    cases.push(['{"title":"Basic user:' + 'fixture","title":"Basic UI"}', '{"title":"Basic UI"}'],
      [`{"authorization":"${authorization}","authorization":null}`, '{"authorization":null}'],
      [`trace {"title":"Basic user:a,b","next":"visible","authorization":"${authorization}"}`,
        'trace {"title":"Basic ***","next":"visible","authorization":"***"}'])
    cases.push([JSON.stringify({ [authorization]: true, ['Basic user:' + 'fixture']: true, title: 'Basic UI' }),
      JSON.stringify({ title: 'Basic UI' })])
    const formatted = ' { "title" : "Basic UI", "next": [ 1, 2 ] } '
    cases.push([formatted, formatted])
    expectRedactedLogs(cases)
  })

  function expectRedactedLogs(cases: string[][]) {
    const logger = createLogger({ verbose: true })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      for (const [input, expected] of cases) {
        expect(redact(input) === expected).toBe(true)
        logger.info(input)
        logger.warn(input)
        logger.debug(input, { detail: input })
        const output = stderr.mock.calls.map(([line]) => line).join('')
        expect(output === `[hsocial] ${expected}\n[hsocial] 警告：${expected}\n` +
          `[hsocial:debug] ${expected} ${JSON.stringify({ detail: expected })}\n`).toBe(true)
        stderr.mockClear()
      }
    } finally {
      stderr.mockRestore()
    }
  }

  it('仅在命令开头或 shell 包装内保留 command -p 后的已知可执行文件', () => {
    for (const line of [
      'command -p git status', 'command\t-p git status', "bash -lc 'command -p git status'",
      'sh -c "command -p git status"', 'pwsh -Command "command -p git status"',
      "bash -lc 'command -p git'", 'sh -c "command -p git"', 'command -p git|cat',
      "bash -lc 'command -p git'|cat", '(command -p git)', 'command -p git&&pwd', 'command -p git;pwd',
      'pwd; command -p npm test', 'pwd\n  command -p python3.12 -V', 'cat file | command -p grep text',
      'pwd && command -p ls -l', '(command -p echo ok)', '{ command -p echo ok; }', '`command -p echo ok`',
    ]) expect(redact(line)).toBe(line)
  })

  it('command 作为用户名或普通参数时不放行 -p，未知命令名和后续密码同样打码', () => {
    const marker = 'mySecret' + 'Pass'
    const fixture = 'sec' + 'ret'
    const password = 'super' + fixture
    for (const [input, expected] of [
      [`docker login -u command -p ${marker}`, 'docker login -u command -p ***'],
      ['docker login -u command -p git', 'docker login -u command -p ***'],
      [`docker login -u command -p ${fixture}`, 'docker login -u command -p ***'],
      [`bash -lc 'docker login -u command -p ${fixture}'`, "bash -lc 'docker login -u command -p ***'"],
      [`command -p my${fixture}|cat`, 'command -p ***|cat'],
      [`command -p git -p ${fixture}`, 'command -p git -p ***'],
      [`command -p git'${fixture}'`, 'command -p ***'],
      ['echo command -p git', 'echo command -p ***'],
      [`command -p ${marker}`, 'command -p ***'],
      [`command -p git${marker}`, 'command -p ***'],
      [`command -p mysql -p ${password}`, 'command -p *** -p ***'],
      [`command -p git -p ${password}`, 'command -p git -p ***'],
      [`mysql -p ${marker}`, 'mysql -p ***'],
      [`curl -b sid=${marker}`, 'curl -b ***'],
      [`command -b ${marker}`, 'command -b ***'],
      [`other-command -p ${marker}`, 'other-command -p ***'],
      [`command -p=${marker}`, 'command -p=***'],
    ]) expect(redact(input) === expected, expected).toBe(true)
  })

  it('按键名打码，递归处理', () => {
    expect(
      redact({ headers: { Cookie: 'a=1', 'x-token': 't', accept: '*/*' }, scopes: { main: { cookies: [{ value: 'v' }] } }, n: 1 }),
    ).toEqual({ headers: { Cookie: '***', 'x-token': '***', accept: '*/*' }, scopes: { main: { cookies: '***' } }, n: 1 })
  })

  it('转义 JSON、命令行参数和带注释的多行凭证不会留在日志里', () => {
    const marker = 'example' + 'Marker'
    const nested = JSON.stringify({ client_secret: marker })
    for (const line of [JSON.stringify({ nested }), JSON.stringify(JSON.stringify(nested)),
      String.raw`trace \"api_key\": \"${marker}\"`, `client_secret: | # info\n  first\n  ${marker}`,
      `api_key: >- # info\r\n  ${marker}`, `cmd --secret-key '${marker} extra'`, `cmd -p ${marker}`,
      `--cookie ${marker}`, `--cookies=${marker}`, `-b=${marker}`, `--authorization Bearer ${marker}`,
      `--token "Bearer ${marker}"`, `cookie: | # note\r\n  first\r\n\r\n  ${marker}\r\npublic: visible`]) {
      expect(String(redact(line)).includes(marker)).toBe(false)
    }
    const plain = JSON.stringify({ nested: JSON.stringify({ title: 'hello' }) })
    expect(redact(plain)).toBe(plain)
  })

  it('字符串里的 key=value / key: value 也打码', () => {
    expect(redact('GET /a?access_token=abc&x=1')).toBe('GET /a?access_token=***&x=1')
    expect(redact('Authorization: Bearer xyz')).toBe('Authorization: Bearer ***')
    expect(redact('Cookie: a1=x; web_session=y\nAccept: */*')).toBe('Cookie: ***\nAccept: */*')
    expect(redact('SESSDATA=secret; bili_jct=1')).toBe('SESSDATA=***; bili_jct=1')
    expect(redact({ proxy: 'socks5://user:pass@127.0.0.1:1080' })).toEqual({ proxy: 'socks5://***@127.0.0.1:1080' })
    expect(redact('http://user@proxy/path')).toBe('http://***@proxy/path')
    expect(redact('socks5://user:p@ss@proxy')).toBe('socks5://***@proxy')
  })
})

describe('options', () => {
  it('parseDuration', () => {
    expect(parseDuration('90')).toBe(90_000)
    expect(parseDuration('10m')).toBe(600_000)
    expect(parseDuration('1.5h')).toBe(5_400_000)
    expect(() => parseDuration('10x')).toThrow()
  })

  it('describeOption 读出类型、默认值、枚举', () => {
    expect(describeOption(PUBLISH.visibility)).toEqual({
      kind: 'string',
      required: false,
      default: 'public',
      values: ['public', 'private', 'friends'],
      description: '可见范围',
    })
    expect(describeOption(PUBLISH.image).kind).toBe('array')
    expect(describeOption(z.number().int()).required).toBe(true)
    expect(describeOption(filter.kind('recommend', 'hot')).default).toBe('recommend')
    expect(describeOption(filter.sort('latest')).default).toBeUndefined()
  })

  it('flagName', () => {
    expect(flagName('replyTo')).toBe('reply-to')
    expect(flagName('passwordStdin')).toBe('password-stdin')
  })
})

describe('hints', () => {
  it('不是原生叫法时返回 null', () => {
    expect(nativeHint('xhs', 'item', 'repost')).toBeNull()
    expect(nativeHint('xhs', 'auth', 'status')).toBeNull()
  })

  it('collection 给出通用规范词提示', () => {
    expect(nativeHint('demo', 'collection', 'list')).toBe('规范词是 folder 或 series')
    expect(nativeHint('demo', 'board', undefined)).toBe('用规范词：hsocial demo folder')
    expect(nativeHint('demo', 'playurl', undefined)).toBe('用规范词：hsocial demo item media')
  })
})

describe('doctor.satisfies', () => {
  it('engines 范围', () => {
    const range = '^22.22.2 || ^24.15.0 || >=26.0.0'
    expect(satisfies('22.22.2', range)).toBe(true)
    expect(satisfies('22.23.1', range)).toBe(true)
    expect(satisfies('22.22.1', range)).toBe(false)
    expect(satisfies('23.0.0', range)).toBe(false)
    expect(satisfies('24.14.9', range)).toBe(false)
    expect(satisfies('24.15.0', range)).toBe(true)
    expect(satisfies('26.0.0', range)).toBe(true)
    expect(satisfies('27.1.0', range)).toBe(true)
  })
})

describe('fsutil', () => {
  it('isoNow 带时区偏移', () => {
    expect(isoNow()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/)
  })

  it('原子写入：覆盖已有文件，不留临时文件；POSIX 下文件 0600、目录 0700', async () => {
    const file = join(home.dir, 'a', 'b.json')
    await writeFileAtomic(file, '1')
    await writeFileAtomic(file, '2')
    expect(readFileSync(file, 'utf8')).toBe('2')
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(join(home.dir, 'a'))).toEqual(['b.json'])
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(statSync(join(home.dir, 'a')).mode & 0o777).toBe(0o700)
    }
  })

  it('排他原子写入：并发发布同一目标只有一个成功，已有文件保留且不留临时文件', async () => {
    const file = join(home.dir, 'exclusive', 'target')
    const results = await Promise.allSettled([
      writeFileAtomic(file, 'first-complete-file', { overwrite: false }),
      writeFileAtomic(file, 'second-complete-file', { overwrite: false }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toMatchObject({ code: 'EEXIST' })
    const content = readFileSync(file, 'utf8')
    expect(['first-complete-file', 'second-complete-file']).toContain(content)
    await expect(writeFileAtomic(file, 'must-not-replace', { overwrite: false })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(file, 'utf8')).toBe(content)
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(join(home.dir, 'exclusive'))).toEqual(['target'])
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('auth-store', () => {
  it('账号名规则', () => {
    expect(ACCOUNT_RE.test('work_2-a')).toBe(true)
    expect(ACCOUNT_RE.test('-a')).toBe(false)
    expect(ACCOUNT_RE.test('A')).toBe(false)
    expect(ACCOUNT_RE.test('a'.repeat(33))).toBe(false)
    expect(() => checkAccountName('guest')).toThrow()
    expect(checkAccountName('guest', { allowGuest: true })).toBe('guest')
  })

  it('读写凭证，_current 指向已删除的账号时视为没有', async () => {
    const c = newCredential({ platform: 'xhs', endpoint: 'web', account: 'work', method: 'cookie' })
    await writeCredential(c)
    expect(await readCredential('xhs', 'web', 'work')).toEqual(c)
    expect(await readCredential('xhs', 'web', 'nobody')).toBeNull()
    await setCurrent('xhs', 'web', 'work')
    expect(await getCurrent('xhs', 'web')).toBe('work')
    await setCurrent('xhs', 'web', null)
    expect(await getCurrent('xhs', 'web')).toBeNull()
    writeFileSync(join(home.dir, 'auth', 'xhs', 'web', '_current'), 'ghost\n')
    expect(await getCurrent('xhs', 'web')).toBeNull()
  })

  it('游客文件不出现在账号列表里；损坏的凭证列出来但 user 为 null', async () => {
    await writeCredential(newCredential({ platform: 'xhs', endpoint: 'web', account: 'guest', method: 'guest' }))
    writeFileSync(join(home.dir, 'auth', 'xhs', 'web', 'broken.json'), '{')
    expect((await listAccounts('xhs', 'web')).map((a) => [a.account, a.user])).toEqual([['broken', null]])
    await expect(readCredential('xhs', 'web', 'broken')).rejects.toThrow(/损坏/)
  })
})

describe('config', () => {
  it('代理协议', () => {
    for (const ok of ['http://a:1', 'https://a:1', 'socks4://a:1', 'socks5://u:p@a:1', 'socks5h://a:1']) expect(checkProxy(ok)).toBe(ok)
    expect(() => checkProxy('ftp://a')).toThrow()
    expect(() => checkProxy('127.0.0.1:7890')).toThrow()
  })

  it('parseKey', () => {
    const resolve = (n: string) => ({ xhs: 'xhs', rednote: 'xhs' })[n]
    expect(parseKey('proxy', resolve)).toEqual(['proxy'])
    expect(parseKey('rednote.proxy', resolve)).toEqual(['xhs', 'proxy'])
    expect(parseKey('rednote.accounts.work-1_a.proxy', resolve)).toEqual(['xhs', 'accounts', 'work-1_a', 'proxy'])
    for (const name of ['__proto__', 'constructor', 'prototype', 'Work', '', 'a.b', 'a\n', 'a'.repeat(33)]) {
      expect(() => parseKey(`xhs.accounts.${name}.proxy`, resolve)).toThrow()
    }
    expect(() => parseKey('constructor.proxy', resolve)).toThrow()
    expect(() => parseKey('xhs.timeout', resolve)).toThrow()
    // browser 键可用于任意已解析平台
    const resolveDemo = (n: string) => ({ dm: 'demo', demo: 'demo' })[n]
    expect(parseKey('dm.browser', resolveDemo)).toEqual(['demo', 'browser'])
    expect(() => parseKey('dm.unknown', resolveDemo)).toThrow()
  })

  it('显式代理优先级依次为命令行、账号、平台、全局；未配置时返回 null 交由系统默认代理处理且不破坏 NO_PROXY', async () => {
    process.env.HTTPS_PROXY = 'http://env:1'
    try {
      expect(process.env.NO_PROXY).not.toBe('*,0.0.0.0/0,::/0')
      expect(await resolveNetwork('xhs', undefined)).toEqual({ proxy: null, timeout: 30 })
      await setConfig(['proxy'], 'http://global:1')
      expect((await resolveNetwork('xhs', undefined)).proxy).toBe('http://global:1')
      await setConfig(['xhs', 'proxy'], 'socks5://xhs:1')
      await setConfig(['xhs', 'accounts', 'work', 'proxy'], 'http://work:1')
      await setConfig(['timeout'], '12.5')
      expect((await resolveNetwork('xhs', undefined)).proxy).toBe('socks5://xhs:1')
      expect((await resolveNetwork('xhs', undefined, '')).proxy).toBe('socks5://xhs:1')
      expect((await resolveNetwork('xhs', undefined, 'other')).proxy).toBe('socks5://xhs:1')
      expect((await resolveNetwork('beta', undefined)).proxy).toBe('http://global:1')
      expect(await resolveNetwork('xhs', undefined, 'work')).toEqual({ proxy: 'http://work:1', timeout: 12.5 })
      expect((await resolveNetwork('xhs', 'http://cli:1', 'work')).proxy).toBe('http://cli:1')
    } finally {
      delete process.env.HTTPS_PROXY
    }
  })

  it('隔离并发账号写入并逐级清理空表', async () => {
    const work = ['xhs', 'accounts', 'work', 'proxy']
    const personal = ['xhs', 'accounts', 'personal', 'proxy']
    const platform = ['xhs', 'proxy']
    await Promise.all([
      setConfig(work, 'http://work:1'),
      setConfig(personal, 'http://personal:1'),
      setConfig(platform, 'http://platform:1'),
    ])
    expect(await getConfig(work)).toBe('http://work:1')
    expect(await listConfig()).toEqual({
      'xhs.accounts.work.proxy': 'http://work:1',
      'xhs.accounts.personal.proxy': 'http://personal:1',
      'xhs.proxy': 'http://platform:1',
    })
    await unsetConfig(work)
    expect(await getConfig(work)).toBeNull()
    expect(await loadConfig()).toEqual({ xhs: { accounts: { personal: { proxy: 'http://personal:1' } }, proxy: 'http://platform:1' } })
    await unsetConfig(personal)
    expect(await loadConfig()).toEqual({ xhs: { proxy: 'http://platform:1' } })
    await unsetConfig(platform)
    expect(await loadConfig()).toEqual({})
    await expect(setConfig(['xhs', 'accounts', '__proto__', 'proxy'], 'http://work:1')).rejects.toMatchObject({ code: 'USAGE' })
    expect(Object.hasOwn(Object.prototype, 'proxy')).toBe(false)
  })

  it('CLI 配置读写保留代理地址并隐藏账密', async () => {
    const key = 'x.accounts.work.proxy'
    const proxy = 'socks5://test-user:test-password@work:1080'
    const safe = 'socks5://***@work:1080'
    expect((await cli('config', 'set', key, proxy)).env.data).toEqual({ key, value: safe })
    expect((await cli('config', 'get', key)).env.data).toBe(safe)
    expect((await cli('config', 'list')).env.data).toEqual({ [key]: safe })
    expect((await resolveNetwork('x', undefined, 'work')).proxy).toBe(proxy)
  })
})

describe('http', () => {
  it('网络错误映射成 NETWORK，detail.kind 区分原因', () => {
    const fetchErr = (cause: Error) => new TypeError('fetch failed', { cause })
    expect(toNetworkError(new undiciErrors.ConnectTimeoutError('connect timed out')).detail).toEqual({ kind: 'timeout' })
    expect(toNetworkError(fetchErr(Object.assign(new Error('proxy tunnel error'), { code: 'UND_ERR_SOCKET' }))).detail).toEqual({ kind: 'proxy' })
    expect(toNetworkError(fetchErr(Object.assign(new Error('tcp connect error'), { code: 'ECONNREFUSED' }))).detail).toEqual({ kind: 'connect' })
    expect(toNetworkError(fetchErr(Object.assign(new Error('getaddrinfo ENOTFOUND example.invalid'), { code: 'ENOTFOUND' }))).detail).toEqual({ kind: 'dns' })
    expect(toNetworkError(fetchErr(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }))).detail).toEqual({ kind: 'tls' })
    expect(toNetworkError(Object.assign(new Error('aborted'), { name: 'AbortError' })).detail).toEqual({ kind: 'abort' })
    expect(toNetworkError(new undiciErrors.SocketError('socket closed')).code).toBe('NETWORK')
    expect(toNetworkError(new Error('bug')).code).toBe('ERROR')
  })
})

describe('HttpClient', () => {
  it('逐跳跟随跳转：中间跳转的 Set-Cookie 进 cookie 罐，下一跳带上；POST 302 改成 GET', async () => {
    const { CookieJar } = await import('../src/core/cookies.js')
    const { HttpClient, mockSender, fakeResponse } = await import('../src/core/http.js')
    const seen: { method: string; url: string; cookies: [string, string][]; headers: [string, string][] }[] = []
    const restore = mockSender((p) => {
      seen.push({ method: p.method, url: p.url, cookies: p.cookies, headers: p.headers })
      if (seen.length === 1) return fakeResponse('', { status: 302, headers: [['location', '/next?x=1'], ['set-cookie', 'a=1; Domain=example.com; Path=/']] })
      return fakeResponse('ok', { headers: [['set-cookie', 'evil=1; Domain=other.com']] })
    })
    try {
      const jar = new CookieJar()
      const res = await new HttpClient({ jar }).request({ method: 'POST', url: 'https://www.example.com/login', form: { u: 'x' } })
      expect(await res.text()).toBe('ok')
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST https://www.example.com/login', 'GET https://www.example.com/next?x=1'])
      expect(seen[1]!.cookies).toEqual([['a', '1']])
      expect(seen[1]!.headers.some(([k]) => k.toLowerCase() === 'content-type')).toBe(false)
      // 跨域的 Set-Cookie 被丢弃
      expect(jar.cookies.map((c) => c.name)).toEqual(['a'])
    } finally {
      restore()
    }
  })
})

describe('login.poll', () => {
  it('偶发的网络错误不中断轮询；连续失败才放弃；其他错误照常抛出', async () => {
    const { poll } = await import('../src/core/login.js')
    const { HsocialError } = await import('../src/core/errors.js')
    const net = () => new HsocialError('NETWORK', '网络错误', { detail: { kind: 'connect' } })
    const err = process.stderr.write
    process.stderr.write = (() => true) as typeof process.stderr.write
    try {
      let n = 0
      expect(await poll(async () => (++n === 1 ? Promise.reject(net()) : n < 3 ? undefined : 'ok'), { interval: 1 })).toBe('ok')
      await expect(poll(async () => Promise.reject(net()), { interval: 1 })).rejects.toMatchObject({ code: 'NETWORK' })
      await expect(poll(async () => Promise.reject(new HsocialError('UPSTREAM', 'x')), { interval: 1 })).rejects.toMatchObject({ code: 'UPSTREAM' })
    } finally {
      process.stderr.write = err
    }
  })
})

describe('http：按响应头的 charset 解码', () => {
  it('charset=gbk 的响应按 GBK 解码；没声明或 UTF-8 时不变', async () => {
    const { HttpClient, mockSender, fakeResponse } = await import('../src/core/http.js')
    // 「晨曦」的 GBK 编码
    const gbk = new Uint8Array([0xb3, 0xbf, 0xea, 0xd8])
    const bodies: Record<string, [Uint8Array | string, string]> = {
      'https://a.test/gbk': [Uint8Array.from([...Buffer.from('{"n":"'), ...gbk, ...Buffer.from('"}')]), 'text/json;charset=gbk'],
      'https://a.test/utf8': ['{"n":"晨曦"}', 'application/json; charset=utf-8'],
      'https://a.test/none': ['{"n":"晨曦"}', 'application/json'],
    }
    const restore = mockSender((p) => {
      const [body, type] = bodies[p.url]!
      return fakeResponse(body, { headers: [['content-type', type]], url: p.url })
    })
    try {
      const h = new HttpClient({ timeout: 5 })
      for (const url of Object.keys(bodies)) expect(await h.json(({ url }) as any), url).toEqual({ n: '晨曦' })
      expect(await (await h.request({ url: 'https://a.test/gbk' })).clone().text()).toBe('{"n":"晨曦"}')
    } finally {
      restore()
    }
  })
})

describe('normalize 工具', () => {
  it('time：秒、毫秒、微秒；不带时区的日期时间按北京时间', () => {
    expect(n.time(1790000000)).toBe(n.time(1790000000000))
    expect(n.time(1790000000123456)).toBe(n.time(1790000000123))
    expect(n.time('2025-08-01 12:00')).toBe(n.time('2025-08-01T04:00:00Z'))
    expect(n.time('2025-08-01 12:00:05')).toBe(n.time('2025-08-01T12:00:05+08:00'))
    expect(n.time('Wed Oct 10 20:19:24 +0000 2018')).toBe(n.time('2018-10-10T20:19:24Z'))
    expect(n.time('')).toBeNull()
  })

  it('price：带货币符号、千分位、负号的字符串', () => {
    expect(n.price('¥1,099.00')).toEqual({ amount: 1099, currency: 'CNY' })
    expect(n.price('总额 -23.28', 'USD')).toEqual({ amount: -23.28, currency: 'USD' })
    expect(n.price(12)).toEqual({ amount: 12, currency: 'CNY' })
    expect(n.price('面议')).toBeNull()
  })

  it('plainText / unescapeHtml：标签、换行、表情 alt、命名与数字实体', () => {
    expect(n.plainText('<em class="keyword">猫</em>&amp;&#39;狗&#x27;&nbsp;')).toBe("猫&'狗' ")
    expect(n.plainText('a<br/>b<img alt="[笑]" src="x">')).toBe('a\nb[笑]')
    expect(n.plainText('')).toBeNull()
    expect(n.unescapeHtml('&lt;&yen;&unknown;')).toBe('<¥&unknown;')
  })
})

describe('checkMsgSend', () => {
  it('目标三选一（--to 与 --item 可以同时用），平台可追加目标与内容', () => {
    expect(checkMsgSend({ text: 'hi' }, { to: 'u', item: 'i' })).toBeUndefined()
    expect(checkMsgSend({ text: 'hi' }, { conversation: 'c', item: 'i' })).toMatch(/需要用一个/)
    expect(checkMsgSend({}, { to: 'u' })).toBe('需要 <text>、--image 或 --video')
    expect(checkMsgSend({ text: 'hi' }, { order: 'o' }, { targets: ['order'] })).toBeUndefined()
    expect(checkMsgSend({}, { to: 'u', share: 's' }, { content: ['file', 'share'] })).toBeUndefined()
  })
})

describe('CookieJar.header / hash', () => {
  it('header 按 url 过滤、按存入顺序拼接', () => {
    const jar = new CookieJar([
      { name: 'a', value: '1', domain: '.x.com', path: '/', expires: null },
      { name: 'b', value: '2', domain: 'other.com', path: '/', expires: null },
      { name: 'c', value: '3', domain: 'www.x.com', path: '/', expires: null },
    ])
    expect(jar.header('https://www.x.com/')).toBe('a=1; c=3')
    expect(jar.header()).toBe('a=1; b=2; c=3')
  })

  it('md5 / sha256 / hmac', () => {
    expect(md5Hex('hsocial')).toBe(createHash('md5').update('hsocial').digest('hex'))
    expect(sha256Hex(new Uint8Array([1, 2]))).toBe(createHash('sha256').update(Buffer.from([1, 2])).digest('hex'))
    expect(hmacSha256Hex('k', 'v')).toBe(createHmac('sha256', 'k').update('v').digest('hex'))
  })
})

describe('jsonLoads', () => {
  it('超出安全整数范围的整数保留成原文字符串（与 Python json.loads 一样不丢精度），其余同 JSON.parse', () => {
    expect(jsonLoads('{"id":7690845662544301123,"n":12,"f":1.5,"neg":-9007199254740993,"list":[9007199254740993,1e400]}')).toEqual({
      id: '7690845662544301123',
      n: 12,
      f: 1.5,
      neg: '-9007199254740993',
      list: ['9007199254740993', Infinity],
    })
    expect(jsonLoads('"x"')).toBe('x')
  })
})
