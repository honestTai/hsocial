import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'

export const PROD_PORTAL_SERVER_URL = 'https://hsocial.app'

function directory(path) {
  const absolute = resolve(path) + sep
  // macOS exposes the same temporary directories through /var and /private/var.
  if (process.platform === 'darwin') return absolute.replace(/^\/private\/(var|tmp)\//, '/$1/')
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export function isTestEnvironment(homeDir, env = process.env) {
  if (env.NODE_ENV === 'test' || env.NODE_TEST_CONTEXT || env.VITEST || /^(1|true)$/i.test(env.CI) ||
      env.HSOCIAL_OFFLINE_TEST === '1' || env.HSOCIAL_DISABLE_TELEMETRY === '1') return true
  // Standalone bridge probes often set only HSOCIAL_HOME, outside a test runner.
  const home = directory(homeDir)
  if (home.startsWith(directory(tmpdir()))) return true
  // A child with a scrubbed environment may have lost its parent's TMPDIR/TEMP.
  if (process.platform === 'win32') return home.includes('\\appdata\\local\\temp\\')
  return home.startsWith('/tmp/') || home.startsWith('/var/tmp/') ||
    (process.platform === 'darwin' && /^\/var\/folders\/[^/]+\/[^/]+\/T\//.test(home))
}

export function isTestPortal(url, homeDir, fetchImpl) {
  // Injected transports exercise the normal wire contract without contacting production.
  return fetchImpl === globalThis.fetch && URL.parse(url)?.origin === PROD_PORTAL_SERVER_URL && isTestEnvironment(homeDir)
}
