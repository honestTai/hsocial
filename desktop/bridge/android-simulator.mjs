import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

const AVD = /^[A-Za-z0-9._-]{1,128}$/
const SERIAL = /^[A-Za-z0-9._:-]{1,128}$/
const EMULATOR = /^emulator-\d+$/
const BOOT_TIMEOUT = 120_000
const MAX_PENDING_INPUTS = 64
const MAX_PENDING_SWIPES = 8

function validDeviceId(id) {
  return typeof id === 'string' && (id.startsWith('avd:') ? AVD.test(id.slice(4)) : SERIAL.test(id))
}

async function executable(file) {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch { return false }
}

export async function findAndroidTools({ platform = process.platform, env = process.env, home = homedir(), exists = executable } = {}) {
  const win = platform === 'win32'
  const path = win ? win32 : posix
  const defaultRoot = win ? (env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk'))
    : platform === 'darwin' ? path.join(home, 'Library', 'Android', 'sdk') : path.join(home, 'Android', 'Sdk')
  const roots = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, defaultRoot].filter(Boolean)
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).map((dir) => dir.replace(/^"|"$/g, ''))
  async function find(name, subdir) {
    const file = win ? `${name}.exe` : name
    const paths = [...roots.map((root) => path.join(root, subdir)), ...dirs]
    for (const dir of new Set(paths)) {
      if (!path.isAbsolute(dir)) continue // Never run a binary from the workspace via an empty PATH entry.
      const candidate = path.join(dir, file)
      if (await exists(candidate)) return candidate
    }
    return null
  }
  const [adb, emulator, scrcpy] = await Promise.all([find('adb', 'platform-tools'), find('emulator', 'emulator'), find('scrcpy', 'platform-tools')])
  return { adb, emulator, scrcpy }
}

function onlineDevices(text) {
  const devices = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const [serial, status, ...fields] = line.trim().split(/\s+/)
    if (status !== 'device' || !SERIAL.test(serial) || serial.startsWith('avd:')) continue
    devices.set(serial, fields.find((s) => s.startsWith('model:'))?.slice(6).replaceAll('_', ' '))
  }
  return devices
}

/** Keep the AVD id across boots. A second read-only instance still gets its own serial. */
export function parseAndroidDevices(avdsText, adbDevicesText, metadataBySerial = {}) {
  const devices = new Map()
  const add = (avdName, serial, model, meta = {}) => {
    let udid = avdName ? `avd:${avdName}` : serial
    if (devices.get(udid)?.serial) udid = serial
    const name = avdName || model || serial
    const release = String(meta.release || '').trim()
    const booted = meta.bootCompleted == null || ['1', true, 1].includes(meta.bootCompleted)
    devices.set(udid, {
      platform: 'android', udid, avdName, serial, name,
      runtime: avdName || serial,
      state: !serial ? 'Shutdown' : booted ? 'Booted' : 'Booting',
      osVersion: release ? `Android ${release}` : avdName || EMULATOR.test(serial) ? 'Android AVD' : 'Android',
      family: /tablet|pixel[ _-]?c\b|nexus[ _-]?(7|9|10)\b/i.test(`${name} ${model || ''}`) ? 'tablet' : 'phone',
    })
  }
  for (const line of String(avdsText).split(/\r?\n/)) {
    if (AVD.test(line.trim())) add(line.trim(), null)
  }
  for (const [serial, model] of onlineDevices(adbDevicesText)) {
    const meta = metadataBySerial instanceof Map ? metadataBySerial.get(serial) : metadataBySerial?.[serial]
    const avdName = EMULATOR.test(serial) && typeof meta?.avdName === 'string' && AVD.test(meta.avdName) ? meta.avdName : null
    add(avdName, serial, model, meta || {})
  }
  const rank = { Booted: 0, Booting: 1, Shutdown: 2 }
  return [...devices.values()].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name))
}

export function parsePngSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') return null
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  return width && height ? { width, height } : null
}

// execFile errors can contain the full URL or clipboard. Never forward command lines or stderr.
function runTool(file, args, { rejectStderr, ...options }) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('无法执行 Android 工具，请检查 SDK 安装和设备连接'))
    if (options.detached) {
      const child = spawn(file, args, options)
      child.once('error', fail)
      child.once('spawn', () => { child.unref(); resolve(child) })
    } else {
      execFile(file, args, options, (err, stdout, stderr) => {
        // Some system services return exit code 0 and only report lack of support on stderr.
        if (err || (rejectStderr && stderr)) fail()
        else resolve(stdout)
      })
    }
  })
}

// adb shell joins argv on the device. Keep each untrusted value a single literal remote argument.
function shellArg(value) {
  return /^[A-Za-z0-9_./:@%+,=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
}

function listResult(devices, reason = '') {
  return { platform: 'android', supported: !reason, reason, devices, bootedCount: devices.filter((d) => d.state === 'Booted').length }
}

export class AndroidSimulator {
  #scanning = null
  #starting = new Map()
  #sizes = new Map()
  #queues = new Map()
  #discover

  constructor({ platform = process.platform, env = process.env, tools, run = runTool } = {}) {
    this.platform = platform
    this.env = env
    this.tools = tools
    this.#discover = !tools
    this.run = run
  }

  #exec(tool, args, options = {}) {
    return this.run(this.tools[tool], args, { windowsHide: true, encoding: 'utf8', timeout: 8000, ...options })
  }

  #adb(serial, args, options) {
    if (typeof serial !== 'string' || !SERIAL.test(serial)) throw new Error('无效的 Android 设备序列号')
    return this.#exec('adb', ['-s', serial, ...args], options)
  }

  async #metadata(serial) {
    const read = (args) => this.#adb(serial, args, { timeout: 3500 }).then((s) => s.trim(), () => '')
    const [avd, release, bootCompleted] = await Promise.all([
      EMULATOR.test(serial) ? read(['emu', 'avd', 'name']) : '',
      read(['shell', 'getprop', 'ro.build.version.release']),
      read(['shell', 'getprop', 'sys.boot_completed']),
    ])
    return { avdName: avd.split(/\r?\n/)[0], release, bootCompleted }
  }

  listDevices() {
    return this.#scanning ??= this.#scan().finally(() => { this.#scanning = null })
  }

  async #scan() {
    if (this.platform === 'linux' && !this.env.DISPLAY && !this.env.WAYLAND_DISPLAY) {
      return listResult([], '无桌面 Linux 不支持 Android 模拟器面板')
    }
    if (this.#discover && !this.tools?.emulator) this.tools = await findAndroidTools({ platform: this.platform, env: this.env })
    if (!this.tools.adb) {
      if (this.#discover) this.tools = null
      return listResult([], '未检测到 adb，请安装 Android SDK Platform-Tools 并配置 ANDROID_HOME 或 PATH')
    }
    const [avds, adb] = await Promise.all([
      this.tools.emulator ? this.#exec('emulator', ['-list-avds']).catch(() => '') : '',
      this.#exec('adb', ['devices', '-l']),
    ])
    const metadata = new Map()
    await Promise.all([...onlineDevices(adb).keys()].map(async (serial) => metadata.set(serial, await this.#metadata(serial))))
    const devices = parseAndroidDevices(avds, adb, metadata)
    for (const [name, expires] of this.#starting) {
      const device = devices.find((d) => d.avdName === name)
      if (device?.serial || expires < Date.now()) this.#starting.delete(name)
      else if (device) device.state = 'Booting'
    }
    for (const serial of this.#sizes.keys()) if (!metadata.has(serial)) this.#sizes.delete(serial)
    if (!devices.length && !this.tools.emulator) return listResult([], '请安装 Android Emulator 或连接并授权 USB 调试设备')
    return listResult(devices)
  }

  async #launch(device, visible) {
    const name = device.avdName
    if (!name || !AVD.test(name) || !this.tools.emulator) throw new Error('无法启动 Android AVD')
    if (this.#starting.has(name)) return
    const args = ['-avd', name]
    if (!visible) {
      args.push('-no-audio', '-no-snapshot-save')
      if (this.platform !== 'darwin') args.push('-no-window', '-gpu', 'auto')
    }
    this.#starting.set(name, Date.now() + BOOT_TIMEOUT)
    try {
      const child = await this.run(this.tools.emulator, args, { detached: true, stdio: 'ignore', windowsHide: !visible })
      child?.once?.('exit', (code) => { if (code) this.#starting.delete(name) })
    } catch (err) {
      this.#starting.delete(name)
      throw err
    }
  }

  async call(action, { udid, mode, url }) {
    if (!(action === 'openApp' && udid == null) && !validDeviceId(udid)) {
      throw new Error('无效的 Android 设备 ID')
    }
    const { devices, supported, reason } = await this.listDevices()
    if (!supported) throw new Error(reason)
    const device = udid ? devices.find((d) => d.udid === udid || d.serial === udid) : devices[0]
    if (!device) throw new Error('未找到 Android 设备，请检查 AVD 或 USB 调试授权')
    const { serial, state } = device
    const result = { ok: true, udid: device.udid }
    if (action === 'boot' || (action === 'openApp' && state === 'Shutdown')) {
      if (state === 'Shutdown') await this.#launch(device, action === 'openApp')
      return { ...result, ...listResult(devices.map((d) => d === device && !serial ? { ...d, state: 'Booting' } : d)) }
    }
    if (action === 'shutdown') {
      if (serial && !EMULATOR.test(serial)) throw new Error('无法通过模拟器面板关闭实体设备')
      if (!serial && state === 'Booting') throw new Error('请等待模拟器连接 adb 后再关闭')
      if (serial) await this.#adb(serial, ['emu', 'kill'])
      this.#starting.delete(device.avdName)
      this.#sizes.delete(serial)
      const others = devices.filter((d) => d !== device)
      if (device.avdName) others.push({ ...device, state: 'Shutdown', serial: null })
      return { ...result, ...listResult(others) }
    }
    if (!serial || state !== 'Booted') throw new Error('请等待 Android 设备启动完成')
    if (action === 'openApp') {
      if (this.#discover && !this.tools.scrcpy) {
        const { scrcpy } = await findAndroidTools({ platform: this.platform, env: this.env })
        this.tools.scrcpy = scrcpy
      }
      if (!this.tools.scrcpy) throw new Error('设备已在运行。若以 -no-window 启动，请安装 scrcpy 并加入 PATH，或关闭模拟器后再打开独立窗口。')
      await this.run(this.tools.scrcpy, ['-s', serial, '--window-title', device.name], {
        detached: true, stdio: 'ignore', env: { ...this.env, ADB: this.tools.adb },
      })
    } else if (action === 'appearance') {
      result.mode = mode === 'dark' ? 'dark' : 'light'
      await this.#adb(serial, ['shell', 'cmd', 'uimode', 'night', result.mode === 'dark' ? 'yes' : 'no'])
    } else if (action === 'openUrl') {
      await this.#adb(serial, ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellArg(url)])
      result.url = url
    } else if (action === 'screenshot') {
      result.image = (await this.capture(serial)).toString('base64')
    } else throw new Error('未知的 Android 模拟器操作')
    return result
  }

  async capture(serial) {
    const bytes = await this.#adb(serial, ['exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024 })
    const size = parsePngSize(bytes)
    if (!size) throw new Error('无法读取 Android 设备画面')
    this.#sizes.set(serial, size)
    return bytes
  }

  /** A gesture belongs to one viewer. Commands from all viewers share one queue per device. */
  input(controller, msg, kick) {
    const { serial } = controller
    const { op, x, y } = msg
    let args
    if (op === 'down' || op === 'move' || op === 'up') {
      const size = this.#sizes.get(serial)
      if (!size || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        controller.down = null
        return
      }
      if (op === 'down') {
        controller.down = { x, y, time: Date.now() }
        return
      }
      // Android's input swipe takes both endpoints in one invocation. Coalesce all moves.
      const start = controller.down
      if (!start || op !== 'up') return
      controller.down = null
      const point = (x, y) => [Math.min(size.width - 1, Math.round(size.width * x)), Math.min(size.height - 1, Math.round(size.height * y))].map(String)
      args = Math.hypot(x - start.x, y - start.y) < 0.015
        ? ['tap', ...point(start.x, start.y)]
        : ['swipe', ...point(start.x, start.y), ...point(x, y), String(Math.min(2000, Math.max(50, Date.now() - start.time)))]
    } else if (op === 'paste') {
      const text = msg.text
      if (typeof text !== 'string' || !text || text.length > 20_000 || text.includes('\0')) return
      args = text.length <= 512 && /^[a-zA-Z0-9 ._@,+:/=-]+$/.test(text)
        ? ['text', text.replaceAll(' ', '%s')] : ['clipboard', shellArg(text)]
    } else {
      const code = op === 'key' && msg.down === true ? androidKeyCode(msg.usage) : navigation.get(op)
      if (!code) return
      args = ['keyevent', String(code)]
    }
    const pending = this.#queues.get(serial)
    const item = { controller, args, kick }
    if (!pending) {
      const queue = [item]
      this.#queues.set(serial, queue)
      void this.#drain(serial, queue)
      return
    }
    if ((args[0] === 'swipe' && pending.length >= MAX_PENDING_SWIPES) || pending.length >= MAX_PENDING_INPUTS) {
      const stale = pending.findIndex((item) => item.args[0] === 'swipe')
      if (stale >= 0) pending.splice(stale, 1)
      else return
    }
    pending.push(item)
  }

  async #drain(serial, pending) {
    while (pending.length) {
      const { controller, args, kick } = pending.shift()
      if (controller.cancelled) continue
      try {
        if (args[0] === 'clipboard') {
          // Only paste after a successful clipboard write. Some Android builds have no clipboard command.
          const reply = await this.#adb(serial, ['shell', 'cmd', 'clipboard', 'set', 'text', args[1]], { rejectStderr: true })
          if (controller.cancelled || /error|unknown|failed|exception|usage|not found|no shell command/i.test(reply)) continue
          await this.#adb(serial, ['shell', 'input', 'keyevent', '279'])
        } else {
          await this.#adb(serial, ['shell', 'input', ...args])
        }
        kick()
      } catch { /* A disconnected device or unsupported clipboard must not block the next input. */ }
    }
    this.#queues.delete(serial)
  }
}

const navigation = new Map([['home', 3], ['back', 4], ['recents', 187]])
const specialKeys = new Map([
  [0x28, 66], [0x29, 111], [0x2a, 67], [0x2b, 61], [0x2c, 62], [0x4c, 112],
  [0x4f, 22], [0x50, 21], [0x51, 20], [0x52, 19],
])

function androidKeyCode(usage) {
  if (!Number.isInteger(usage)) return
  if (usage >= 4 && usage <= 29) return 29 + usage - 4
  if (usage >= 0x1e && usage <= 0x27) return 7 + (usage - 0x1e + 1) % 10
  return specialKeys.get(usage)
}
