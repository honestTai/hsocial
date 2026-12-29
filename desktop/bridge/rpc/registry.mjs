import { HsocialError } from '../../../dist/core/errors.js'

const targets = new Set(['desktop', 'daemon'])

// Static imports only. Exposure is a second guard behind MobileLink's device,
// grant and method checks. A module cannot grant itself a route through them.
export function createRpcRegistry({ target = 'desktop', modules = [], context = {} } = {}) {
  if (!targets.has(target)) throw new TypeError('Invalid RPC target')
  const plugins = new Set()
  const methods = new Map()
  function register(plugin) {
    if (!plugin?.id || !plugin.methods) throw new TypeError('Invalid RPC module')
    if (plugins.has(plugin.id)) throw new Error(`Duplicate RPC module: ${plugin.id}`)
    const selected = []
    for (const [name, method] of Object.entries(plugin.methods)) {
      if (!name || !Array.isArray(method?.targets) || !method.targets.length || !method.targets.every((t) => targets.has(t)) ||
          !['local', 'paired'].includes(method.exposure) || !['read', 'write'].includes(method.effect) ||
          typeof method.handler !== 'function') throw new TypeError(`Invalid RPC declaration: ${name}`)
      if (!method.targets.includes(target)) continue
      if (methods.has(name)) throw new Error(`Duplicate RPC method: ${name}`)
      selected.push([name, Object.freeze({ ...method })])
    }
    plugins.add(plugin.id)
    for (const [name, method] of selected) methods.set(name, method)
  }
  for (const plugin of modules) register(plugin)
  return {
    register,
    has: (name) => methods.has(name),
    async dispatch(name, params = {}, { remote = false } = {}) {
      const method = methods.get(name)
      if (!method) throw new HsocialError('USAGE', `未知 Bridge 方法：${name}`)
      if (remote && method.exposure !== 'paired') throw new HsocialError('FORBIDDEN', '仅限本机调用')
      const dependencies = typeof context === 'function' ? context() : context
      return method.handler(params, dependencies, target, remote)
    },
  }
}

export const paired = (effect, handler) => ({ targets: ['desktop', 'daemon'], exposure: 'paired', effect, handler })
export const desktop = (effect, handler) => ({ targets: ['desktop'], exposure: 'local', effect, handler })
