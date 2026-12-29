import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultCustomRelayUrl, formatRouteLabel, parseServerAddress, routeText, summarizeLink } from '../src/lib/device-link.ts'

const t = (zh) => zh
const relay = (connection) => ({ url: 'https://hk.example', connection })
const on = { enabled: true, lanListening: true, relays: [] }

test('the devices page shows the route in use and says plainly when remote is impossible', () => {
  const at = (status, peers = [], devices = []) => summarizeLink(status, peers, devices, t)
  assert.equal(at({ ...on, relays: [relay('online')] }, [{ online: true, transport: 'relay' }]).label, '已连接 · 中继')
  assert.equal(at({ ...on, relays: [relay('online')] }, [{ online: true, transport: 'relay' }], [{ online: true, transport: 'lan' }]).label, '已连接 · 局域网')
  assert.match(at(on, [{ online: true, transport: 'lan' }]).hint, /添加一台服务器/)
  assert.equal(at({ ...on, relays: [relay('error'), relay('online')] }, [{ online: false }]).label, '可随时远程 · 自建中继优先')
  assert.equal(at({ ...on, relays: [relay('connecting')] }, [{ online: false }]).tone, 'wait')

  const none = at(on, [{ online: false }])
  assert.deepEqual([none.label, none.needsServer], ['现在不能远程', true])
  const broken = at({ ...on, relays: [relay('error')] }, [{ online: false }])
  assert.deepEqual([broken.label, broken.needsServer], ['现在不能远程', false])

  const down = at(on, [{ online: false, relays: ['https://hk.example'] }])
  assert.deepEqual([down.label, down.needsServer], ['设备离线', false], 'a server that is down is not a missing server')

  // Nothing is wrong on a fresh install, and a removed computer is not a connection.
  assert.equal(at(on).label, '局域网可用')
  assert.equal(at({ enabled: false }).label, '未开启')
  assert.equal(at(on, [{ online: true, revoked: true, transport: 'lan' }]).tone, 'bad')
})

test('each device names its relay and delay', () => {
  const relays = [{ name: '香港中继', url: 'https://hk.example' }]
  assert.equal(routeText({ online: true, transport: 'relay', routeLabel: 'https://hk.example', latencyMs: 38.4 }, relays, t), '香港中继 · 38 ms')
  assert.equal(routeText({ online: true, transport: 'relay', routeLabel: 'https://other.example' }, relays, t), '中继')
  assert.equal(routeText({ online: true, transport: 'lan', routeLabel: '192.168.1.8:18642', latencyMs: 2 }, relays, t), '局域网 · 2 ms')
  assert.equal(routeText({ online: false, transport: 'lan', latencyMs: 2 }, relays, t), '离线')
})

test('official relays are identified and an enabled pool never requires buying a server', () => {
  const free = { ...relay('online'), isOfficial: true, relayId: 'hk', name: '香港', enName: 'Hong Kong' }
  const summary = relays => summarizeLink({ ...on, officialEnabled: true, relays }, [{ online: false }], [], t)
  assert.equal(summary([free]).label, '可随时远程 · 官方免费中继')
  assert.equal(summary([free, { url: 'https://custom.example', connection: 'online' }]).label, '可随时远程 · 自建中继优先')
  assert.equal(summary([]).needsServer, false)
  assert.equal(summary([{ ...free, connection: 'error' }]).needsServer, false)
  const device = { online: true, transport: 'relay', routeLabel: free.url, latencyMs: 22.8 }
  assert.equal(routeText(device, [free], t), '官方免费 · 香港 · 23 ms')
  assert.equal(routeText(device, [free], (_, en) => en), 'Free official relay · Hong Kong · 23 ms')
  assert.equal(formatRouteLabel(free.url, [free], t), '官方免费 · 香港')
  assert.equal(formatRouteLabel('192.168.1.8:18642', [free], t), '192.168.1.8:18642')
  assert.equal(formatRouteLabel('https://mine.example', [{ name: '私有中继', url: 'https://mine.example' }, free], t), '私有中继')
  assert.equal(formatRouteLabel('', [free], t, '连接中'), '连接中')
  assert.equal(defaultCustomRelayUrl({ relayUrl: free.url, relays: [free] }), '')
  assert.equal(
    defaultCustomRelayUrl({ relayUrl: 'https://custom.example', relays: [{ url: 'https://custom.example', connection: 'online', isOfficial: false }, free] }),
    'https://custom.example',
  )
})

test('a server address can be typed or pasted in the usual forms', () => {
  assert.deepEqual(parseServerAddress(' 43.132.88.10 '), { host: '43.132.88.10' })
  assert.deepEqual(parseServerAddress('root@43.132.88.10:2222'), { host: '43.132.88.10', port: 2222, username: 'root' })
  assert.deepEqual(parseServerAddress('ssh -p 54927 ubuntu@hk.example.com'), { host: 'hk.example.com', port: 54927, username: 'ubuntu' })
  assert.deepEqual(parseServerAddress('ssh ubuntu@hk.example.com -p 54927'), { host: 'hk.example.com', port: 54927, username: 'ubuntu' })
  assert.deepEqual(parseServerAddress('ssh -i ~/.ssh/key root@1.2.3.4'), { host: '1.2.3.4', username: 'root' })
  assert.deepEqual(parseServerAddress('2a01:4f8::1'), { host: '2a01:4f8::1' })
  assert.deepEqual(parseServerAddress('[2a01:4f8::1]:2222'), { host: '[2a01:4f8::1]', port: 2222 })
  assert.deepEqual(parseServerAddress('1.2.3.4; rm -rf /'), { host: '1.2.3.4; rm -rf /' })
})
