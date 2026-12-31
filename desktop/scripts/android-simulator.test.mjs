import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { findAndroidTools, parseAndroidDevices, parsePngSize } from '../bridge/android-simulator.mjs'
import { WorkspaceSimulator } from '../bridge/workspace-simulator.mjs'

const serial = 'emulator-5554'
const udid = 'avd:Pixel_9'
const usb = 'USB.1-abc'
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000043800000960', 'hex')
const local = { session: 'test' }

async function until(predicate) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail(`Timed out waiting for ${predicate}`)
}

function setup(t, { running = true, scrcpy = 'scrcpy', platform = 'linux' } = {}) {
  const mock = { running, bootCompleted: '1', calls: [], inputs: [], active: 0, peak: 0, frames: 0, png }
  const tools = { adb: 'adb', emulator: 'emulator', scrcpy }
  const run = async (file, args, options) => {
    mock.calls.push({ file, args, options })
    if (options.detached) return
    if (file === 'emulator' && args[0] === '-list-avds') return 'Pixel_9\nTablet_API_35\n'
    if (args[0] === 'devices') return `List of devices attached\n${mock.running ? `${serial} device model:sdk_phone\n` : ''}${usb} device model:USB_Test\n`
    const cmd = args.slice(2).join(' ')
    if (cmd === 'emu avd name') return 'Pixel_9\r\nOK\r\n'
    if (cmd === 'shell getprop ro.build.version.release') return '15\n'
    if (cmd === 'shell getprop sys.boot_completed') return args[1] === usb ? '1' : mock.bootCompleted
    if (cmd === 'emu kill') mock.running = false
    if (cmd === 'exec-out screencap -p') {
      mock.frames++
      return mock.png
    }
    if (cmd.startsWith('shell input ') || cmd.startsWith('shell cmd clipboard ')) {
      mock.peak = Math.max(mock.peak, ++mock.active)
      mock.inputs.push(args.slice(3))
      await (mock.block || delay(3))
      mock.active--
      if (mock.clipboardFailure && cmd.startsWith('shell cmd clipboard ')) throw new Error('unsupported')
    }
    return ''
  }
  const sim = new WorkspaceSimulator(null, undefined, { platform, env: { WAYLAND_DISPLAY: 'wayland-0' }, tools, run })
  t.after(() => sim.dispose())
  mock.call = (action, extra = {}) => sim.call(local, action, { udid, ...extra })
  mock.sim = sim
  return mock
}

async function connect(t, mock) {
  const ws = new WebSocket((await mock.call('stream')).url)
  ws.binaryType = 'arraybuffer'
  const states = [], frames = []
  ws.onmessage = ({ data }) => typeof data === 'string' ? states.push(JSON.parse(data)) : frames.push(Buffer.from(data))
  t.after(() => ws.close())
  await until(() => states.length)
  return { states, frames, send: (op, args = {}) => ws.send(JSON.stringify({ op, ...args })) }
}

test('SDK discovery respects SDK roots, platform defaults, executable suffixes and PATH', async () => {
  const files = new Set(['D:\\custom\\platform-tools\\adb.exe', 'C:\\Local\\Android\\Sdk\\emulator\\emulator.exe', 'C:\\Other Tools\\scrcpy.exe'])
  const win = await findAndroidTools({ platform: 'win32', env: { ANDROID_HOME: 'D:\\custom', LOCALAPPDATA: 'C:\\Local', Path: ';"C:\\Other Tools"' }, exists: (p) => files.has(p) })
  assert.deepEqual(Object.values(win), [...files])
  for (const [platform, root] of [['linux', '/home/test/Android/Sdk'], ['darwin', '/home/test/Library/Android/sdk']]) {
    const expected = { adb: `${root}/platform-tools/adb`, emulator: '/sdk/emulator/emulator', scrcpy: '/tools/scrcpy' }
    const tools = await findAndroidTools({ platform, home: '/home/test', env: { ANDROID_SDK_ROOT: '/sdk', PATH: ':/tools' }, exists: (p) => Object.values(expected).includes(p) })
    assert.deepEqual(tools, expected)
  }
})

test('headless Linux and missing adb are unsupported, injected simctl stays iOS', async (t) => {
  for (const platform of ['linux', 'win32']) {
    const sim = new WorkspaceSimulator(null, undefined, { platform, env: {}, tools: platform === 'linux' ? { adb: 'adb' } : {}, run: () => assert.fail('unexpected command') })
    t.after(() => sim.dispose())
    const info = await sim.call(local, 'status')
    assert.equal(info.platform, 'android')
    assert.equal(info.supported, false)
    assert.match(info.reason, platform === 'linux' ? /Linux/ : /adb/)
  }
  const ios = new WorkspaceSimulator(async () => ({ stdout: '{}' }))
  t.after(() => ios.dispose())
  assert.equal((await ios.listDevices()).platform, 'ios')
})

test('merges emulator and AVD by exact name, preserves USB and TCP devices and rejects unsafe identifiers', () => {
  const list = parseAndroidDevices(`Pixel_9\r\nPixel_9\nTablet_API_35\nbad name\n../bad\n${'a'.repeat(129)}\n`, [
    'List of devices attached', `${serial}\tdevice model:virtual`, `${usb} device usb:2-1 model:Pixel_7`, '10.0.0.1:5555 device',
    'ignored offline', 'bad;id device', 'locked unauthorized', `${'b'.repeat(129)} device`,
  ].join('\n'), { [serial]: { avdName: 'Pixel_9', release: '15', bootCompleted: '1' } })
  assert.equal(list.length, 4)
  assert.deepEqual(list.find((d) => d.udid === udid), {
    platform: 'android', udid, serial, name: 'Pixel_9', avdName: 'Pixel_9', family: 'phone', runtime: 'Pixel_9', osVersion: 'Android 15', state: 'Booted',
  })
  assert.equal(list.find((d) => d.udid === usb).name, 'Pixel 7')
  assert.equal(list.find((d) => d.udid === '10.0.0.1:5555').avdName, null)
  assert.equal(list.at(-1).family, 'tablet')
  assert.equal(list.at(-1).state, 'Shutdown')
  const [booting] = parseAndroidDevices('', `${serial} device`, new Map([[serial, { avdName: 'bad;name', bootCompleted: '0' }]]))
  assert.equal(booting.udid, serial)
  assert.equal(booting.state, 'Booting')
})

test('boot notifies a pinned viewer before adb is online, reuses the AVD, then kills only the emulator', async (t) => {
  const mock = setup(t, { running: false, platform: 'win32' })
  const { states, send } = await connect(t, mock)
  send('select', { udid })
  await until(() => states.at(-1).selectedUdid === udid)
  const boot = await mock.call('boot')
  assert.equal(boot.platform, 'android')
  await until(() => states.at(-1).selected.state === 'Booting')
  assert.equal(states.at(-1).input, false)
  await mock.call('boot')
  mock.running = true
  mock.bootCompleted = '0'
  assert.equal((await mock.call('list')).devices.find((d) => d.udid === udid).state, 'Booting')
  mock.bootCompleted = '1'
  send('refresh')
  await until(() => states.at(-1).input)
  assert.equal(states.at(-1).selected.serial, serial)
  assert.equal((await mock.call('boot')).bootedCount, 2)
  const launched = mock.calls.filter((c) => c.options.detached)
  assert.equal(launched.length, 1)
  assert.deepEqual(launched[0].args, ['-avd', 'Pixel_9', '-no-audio', '-no-snapshot-save', '-no-window', '-gpu', 'auto'])
  await assert.rejects(mock.call('shutdown', { udid: usb }), /实体/)
  const stopped = await mock.call('shutdown')
  assert.equal(stopped.bootedCount, 1)
  await until(() => states.at(-1).selected.state === 'Shutdown')
  assert.equal(states.at(-1).input, false)
  assert.deepEqual(mock.calls.filter((c) => c.args.includes('kill')).map((c) => c.args), [['-s', serial, 'emu', 'kill']])
})

test('RPC checks ids, blocks agents and unsafe schemes, quotes device-shell arguments, supports both window modes', async (t) => {
  const mock = setup(t)
  await assert.rejects(mock.sim.call({ agent: true }, 'list'), /本机/)
  for (const id of ['avd:a/b', 'bad;id', 'avd:bad name', 'avd:' + 'x'.repeat(129)]) await assert.rejects(mock.call('boot', { udid: id }), /ID/)
  for (const url of ['file:///x', 'data:,x', 'javascript:alert(1)', 'a b', 'https://a/\nx']) await assert.rejects(mock.call('openUrl', { url }))
  assert.equal(mock.calls.length, 0)
  for (const mode of ['dark', 'light']) await mock.call('appearance', { mode })
  const url = "demo://a?q=a&b='$(id);x'"
  assert.equal((await mock.call('openUrl', { url })).url, url)
  assert.deepEqual(mock.calls.filter((c) => ['am', 'cmd'].includes(c.args[3])).map((c) => c.args), [
    ['-s', serial, 'shell', 'cmd', 'uimode', 'night', 'yes'], ['-s', serial, 'shell', 'cmd', 'uimode', 'night', 'no'],
    ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', "'demo://a?q=a&b='\\''$(id);x'\\'''"],
  ])
  await mock.call('openApp')
  assert.equal(mock.calls.at(-1).file, 'scrcpy')
  assert.deepEqual(mock.calls.at(-1).args, ['-s', serial, '--window-title', 'Pixel_9'])
  assert.equal(mock.calls.at(-1).options.env.ADB, 'adb')
  assert.ok(mock.calls.every((c) => !c.options.shell))
  const noWindow = setup(t, { scrcpy: null })
  await assert.rejects(noWindow.call('openApp'), /scrcpy/)
  noWindow.running = false
  await noWindow.call('openApp')
  assert.deepEqual(noWindow.calls.at(-1).args, ['-avd', 'Pixel_9'])
  assert.ok(noWindow.calls.at(-1).options.detached)
  assert.equal(noWindow.calls.at(-1).options.windowsHide, false)
})

test('PNG size, base64 screenshot, unchanged frame header, ACK backpressure and SHA-1 deduplication', async (t) => {
  assert.deepEqual(parsePngSize(png), { width: 1080, height: 2400 })
  assert.equal(parsePngSize(png.subarray(0, 23)), null)
  assert.equal(parsePngSize(Buffer.alloc(24)), null)
  const mock = setup(t)
  assert.equal((await mock.call('screenshot')).image, png.toString('base64'))
  const { options, args } = mock.calls.at(-1)
  assert.deepEqual(args, ['-s', serial, 'exec-out', 'screencap', '-p'])
  assert.equal(options.encoding, 'buffer')
  assert.equal(options.maxBuffer, 24 * 1024 * 1024)
  const { states, frames, send } = await connect(t, mock)
  assert.equal(states[0].platform, 'android')
  assert.equal(states[0].input, true)
  await until(() => frames.length)
  assert.deepEqual(frames[0], Buffer.concat([Buffer.from([1, 0, 0, 0, 1]), png]))
  await delay(300)
  assert.equal(mock.frames, 2)
  send('ack')
  await until(() => mock.frames >= 3)
  assert.equal(frames.length, 1)
  mock.png = Buffer.concat([png, Buffer.from([1])])
  await until(() => frames.length === 2)
  assert.equal(frames[1].readUInt32BE(1), 2)
  assert.deepEqual(frames[1].subarray(5), mock.png)
})

test('WebSocket serializes gestures, navigation, HID down and safe paste, then kicks capture', async (t) => {
  const mock = setup(t)
  const { frames, send } = await connect(t, mock)
  await until(() => frames.length)
  send('ack')
  send('down', { x: 0.5, y: 0.2 })
  send('up', { x: 0.51, y: 0.2 })
  send('down', { x: 0.25, y: 0.5 })
  send('move', { x: 0.7, y: 0.8 })
  send('up', { x: 1, y: 1 })
  for (const op of ['back', 'home', 'recents']) send(op)
  for (const usage of [4, 29, 30, 39, 40, 41, 42, 43, 44, 79, 80, 81, 82, 999]) {
    send('key', { usage, down: true })
    send('key', { usage, down: false })
  }
  send('paste', { text: 'Hi 123' })
  send('paste', { text: "你好';$(id)" })
  const codes = [4, 3, 187, 29, 54, 8, 7, 66, 111, 67, 61, 62, 22, 21, 20, 19]
  await until(() => mock.inputs.length >= codes.length + 5 && !mock.active && frames.length >= 2)
  assert.equal(mock.peak, 1)
  assert.deepEqual(mock.inputs[0], ['input', 'tap', '540', '480'])
  assert.deepEqual(mock.inputs[1].slice(0, -1), ['input', 'swipe', '270', '1200', '1079', '2399'])
  assert.ok(Number(mock.inputs[1].at(-1)) >= 50)
  assert.deepEqual(mock.inputs.slice(2), [
    ...codes.map((code) => ['input', 'keyevent', String(code)]), ['input', 'text', 'Hi%s123'],
    ['cmd', 'clipboard', 'set', 'text', "'你好'\\'';$(id)'"], ['input', 'keyevent', '279'],
  ])
})

test('stale swipes are dropped and switching devices cancels pending input', async (t) => {
  const mock = setup(t)
  const { frames, states, send } = await connect(t, mock)
  await until(() => frames.length)
  const gate = Promise.withResolvers()
  mock.block = gate.promise
  send('home')
  for (let i = 0; i < 20; i++) {
    send('down', { x: 0, y: 0 })
    send('up', { x: (i + 1) / 20, y: 1 })
  }
  send('back')
  send('select', { udid })
  await until(() => mock.active === 1 && states.length >= 2)
  gate.resolve()
  await until(() => mock.inputs.at(-1)?.at(-1) === '4' && !mock.active)
  assert.equal(mock.inputs.length, 10)
  assert.equal(mock.inputs.at(-2)[4], '1079')
  const next = Promise.withResolvers()
  mock.block = next.promise
  send('recents')
  send('back')
  send('select', { udid: usb })
  await until(() => states.at(-1).selectedUdid === usb)
  next.resolve()
  await until(() => !mock.active)
  assert.equal(mock.inputs.at(-1).at(-1), '187')
  mock.clipboardFailure = true
  send('paste', { text: '中文' })
  send('home')
  await until(() => mock.inputs.at(-1)?.at(-1) === '3')
  assert.equal(mock.inputs.at(-2)[1], 'clipboard')
})

test('paused and hidden viewers discard unfinished touches and never send device input', async (t) => {
  const mock = setup(t)
  const { frames, states, send } = await connect(t, mock)
  await until(() => frames.length)
  send('down', { x: 0.25, y: 0.5 })
  send('pause', { paused: true })
  send('back')
  send('pause', { paused: false })
  send('up', { x: 0.25, y: 0.5 })
  send('view', { visible: false })
  send('recents')
  send('view', { visible: true })
  await until(() => states.length >= 4 && frames.length >= 2)
  send('select', { udid: 'unlisted' })
  send('home')
  await until(() => mock.inputs.length)
  assert.equal(states.at(-1).selectedUdid, udid)
  assert.deepEqual(mock.inputs, [['input', 'keyevent', '3']])
})
