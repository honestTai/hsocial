#!/usr/bin/env node
/**
 * macOS Developer ID 深度签名 + Apple Notarization (notarytool) + Stapler 装订 + Gatekeeper 验收脚本。
 *
 * 用法示例（本地 Keychain 凭据，推荐）：
 *   # 首次一次性存入 Apple 公证凭据（使用 App 专用密码，不落盘明文）：
 *   xcrun notarytool store-credentials hsocial-notary \
 *     --apple-id "you@example.com" --team-id "QA2AVNA553"
 *
 *   # 对打包产物进行深度签名、公证、装订与 Gatekeeper 验收：
 *   node desktop/scripts/notarize-macos.mjs \
 *     --app desktop/src-tauri/target/release/bundle/macos/hsocial.app \
 *     --dmg release-v0.7.6/hsocial_0.7.6_macos_aarch64.dmg \
 *     --zip-out release-v0.7.6/hsocial_0.7.6_macos_aarch64.app.zip \
 *     --keychain-profile hsocial-notary
 *
 * 仅做本地深度签名自检（不上传公证）：
 *   node desktop/scripts/notarize-macos.mjs --app /path/to/hsocial.app --sign-only
 */
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const defaultAppEntitlements = resolve(here, '..', 'src-tauri', 'Entitlements.plist')
const defaultNodeEntitlements = resolve(here, '..', 'src-tauri', 'NodeEntitlements.plist')

const MACHO_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe, // MH_CIGAM_64
  0xcafebabe, // FAT_MAGIC
  0xbebafeca, // FAT_CIGAM
  0xcafebabf, // FAT_MAGIC_64
  0xbfbafeca, // FAT_CIGAM_64
])

export function isMachOFile(filePath) {
  let fd
  try {
    const st = lstatSync(filePath)
    if (!st.isFile() || st.size < 4) return false
    fd = openSync(filePath, 'r')
    const buf = Buffer.alloc(4)
    if (readSync(fd, buf, 0, 4, 0) < 4) return false
    return MACHO_MAGICS.has(buf.readUInt32BE(0))
  } catch {
    return false
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }
}

/**
 * 扫描 `.app` 内部全部嵌套 Mach-O 二进制（排除由外层 bundle 统一签名的 `Contents/MacOS/` 主可执行文件），
 * 按路径深度从深到浅排序，确保内层动态库/插件/子进程先签名。
 */
export function collectNestedMachOs(appPath) {
  const root = resolve(appPath)
  const found = []
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue
      const full = join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full)
      } else if (ent.isFile()) {
        const rel = relative(root, full).replace(/\\/g, '/')
        if (/^Contents\/MacOS\/[^/]+$/.test(rel)) continue
        if (isMachOFile(full)) found.push({ full, rel })
      }
    }
  }
  walk(root)
  found.sort((a, b) => {
    const depthDiff = b.rel.split('/').length - a.rel.split('/').length
    if (depthDiff !== 0) return depthDiff
    return a.rel.localeCompare(b.rel)
  })
  return found
}

/**
 * 为嵌套 Mach-O 选择对应的 Hardened Runtime entitlements：
 * - 内置 Node.js 与嵌入式 JS 运行时（如 claude）需要 JIT / 无签名可执行内存 / 动态加载 `.node` 权限；
 * - `voice-input` 需要麦克风访问权限；
 * - 其余 `.node` 动态库与普通 helper 不附加额外 entitlements。
 */
export function selectEntitlementsForMachO(
  relPath,
  { appEntitlements = defaultAppEntitlements, nodeEntitlements = defaultNodeEntitlements } = {},
) {
  const norm = String(relPath || '').replace(/\\/g, '/')
  const base = norm.split('/').pop()?.toLowerCase() || ''
  if (norm.endsWith('/runtime/node/node') || base === 'node' || base === 'claude' || base === 'bun' || base === 'deno') {
    return nodeEntitlements
  }
  if (norm.endsWith('/runtime/voice-input') || base === 'voice-input') {
    return appEntitlements
  }
  return null
}

/**
 * 解析 `security find-identity -v -p codesigning` 输出，挑选可用的 Developer ID Application 证书哈希。
 * 使用 40 位 SHA-1 指纹传给 `codesign -s`，避免钥匙串存在同名多张证书时触发 ambiguous 报错。
 */
export function pickDeveloperIdIdentity(findIdentityOutput) {
  const matches = []
  const re = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"(Developer ID Application:[^"]+)"/gm
  let m
  while ((m = re.exec(String(findIdentityOutput || '')))) {
    matches.push({ sha1: m[1].toUpperCase(), name: m[2] })
  }
  return matches[0] || null
}

/**
 * 组装 `xcrun notarytool submit` 参数（严禁在日志中打印凭据明文）。
 * 优先级：Keychain Profile > App Store Connect API Key > Apple ID + App 专用密码。
 */
export function buildNotarySubmitArgs(artifactPath, auth = {}) {
  const args = ['notarytool', 'submit', resolve(artifactPath), '--wait']
  if (auth.keychainProfile) {
    args.push('--keychain-profile', String(auth.keychainProfile).trim())
    return args
  }
  if (auth.apiKeyPath && auth.apiKeyId && auth.apiIssuer) {
    args.push(
      '--key', resolve(String(auth.apiKeyPath)),
      '--key-id', String(auth.apiKeyId).trim(),
      '--issuer', String(auth.apiIssuer).trim(),
    )
    return args
  }
  if (auth.appleId && auth.teamId && auth.appSpecificPassword) {
    args.push(
      '--apple-id', String(auth.appleId).trim(),
      '--team-id', String(auth.teamId).trim(),
      '--password', String(auth.appSpecificPassword),
    )
    return args
  }
  throw new Error(
    '缺少 Apple 公证凭据：请传入 --keychain-profile <name>（推荐，用 xcrun notarytool store-credentials 创建），' +
    '或配置 APPLE_API_KEY_PATH + APPLE_API_KEY_ID + APPLE_API_ISSUER，' +
    '或配置 APPLE_ID + APPLE_TEAM_ID + APPLE_APP_SPECIFIC_PASSWORD。',
  )
}

function runTool(bin, args, { dryRun = false, redactSecrets = false } = {}) {
  if (dryRun) {
    const printable = redactSecrets
      ? args.map((v, i) => (args[i - 1] === '--password' ? '<redacted>' : v))
      : args
    console.log(`[dry-run] ${bin} ${printable.join(' ')}`)
    return ''
  }
  return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export function signAppBundle({
  appPath,
  identity,
  appEntitlements = defaultAppEntitlements,
  nodeEntitlements = defaultNodeEntitlements,
  dryRun = false,
}) {
  const absApp = resolve(appPath)
  if (!existsSync(absApp)) throw new Error(`找不到 .app 包：${absApp}`)
  const nested = collectNestedMachOs(absApp)
  console.log(`[notarize-macos] 待签名嵌套 Mach-O：${nested.length} 个`)
  for (const item of nested) {
    const ent = selectEntitlementsForMachO(item.rel, { appEntitlements, nodeEntitlements })
    const args = ['--force', '--options', 'runtime', '--timestamp', '--sign', identity]
    if (ent && existsSync(ent)) args.push('--entitlements', ent)
    args.push(item.full)
    runTool('/usr/bin/codesign', args, { dryRun })
  }
  const bundleArgs = ['--force', '--options', 'runtime', '--timestamp', '--sign', identity]
  if (appEntitlements && existsSync(appEntitlements)) bundleArgs.push('--entitlements', appEntitlements)
  bundleArgs.push(absApp)
  runTool('/usr/bin/codesign', bundleArgs, { dryRun })
  runTool('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', absApp], { dryRun })
  return { signedCount: nested.length + 1 }
}

function resolveIdentity(explicit) {
  const raw = String(explicit || process.env.APPLE_SIGNING_IDENTITY || '').trim()
  if (raw) return raw
  const out = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
  const picked = pickDeveloperIdIdentity(out)
  if (!picked) {
    throw new Error('本机钥匙串未找到有效的 "Developer ID Application" 证书，请先在 Xcode 或 Apple Developer 安装。')
  }
  console.log(`[notarize-macos] 自动选用证书：${picked.name} (${picked.sha1})`)
  return picked.sha1
}

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('notarize-macos.mjs 仅支持在 macOS 上运行')
  }
  const { values } = parseArgs({
    options: {
      app: { type: 'string' },
      dmg: { type: 'string' },
      'zip-out': { type: 'string' },
      identity: { type: 'string' },
      'keychain-profile': { type: 'string' },
      'app-entitlements': { type: 'string', default: defaultAppEntitlements },
      'node-entitlements': { type: 'string', default: defaultNodeEntitlements },
      'sign-only': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  })

  if (!values.app && !values.dmg) {
    throw new Error('请至少传入 --app <path/to/hsocial.app> 或 --dmg <path/to/hsocial.dmg>')
  }

  const dryRun = Boolean(values['dry-run'])
  const identity = dryRun ? (values.identity || '<auto-developer-id>') : resolveIdentity(values.identity)
  const auth = {
    keychainProfile: values['keychain-profile'] || process.env.APPLE_NOTARY_KEYCHAIN_PROFILE || '',
    apiKeyPath: process.env.APPLE_API_KEY_PATH || '',
    apiKeyId: process.env.APPLE_API_KEY_ID || '',
    apiIssuer: process.env.APPLE_API_ISSUER || '',
    appleId: process.env.APPLE_ID || '',
    teamId: process.env.APPLE_TEAM_ID || '',
    appSpecificPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD || '',
  }

  if (values.app) {
    const absApp = resolve(values.app)
    signAppBundle({
      appPath: absApp,
      identity,
      appEntitlements: resolve(values['app-entitlements']),
      nodeEntitlements: resolve(values['node-entitlements']),
      dryRun,
    })
    console.log(`[notarize-macos] .app 深度签名与 strict 校验通过：${absApp}`)

    if (!values['sign-only']) {
      const tmp = mkdtempSync(join(tmpdir(), 'hsocial-notary-'))
      const submitZip = join(tmp, 'hsocial-submit.zip')
      try {
        runTool('/usr/bin/ditto', ['-c', '-k', '--keepParent', absApp, submitZip], { dryRun })
        console.log('[notarize-macos] 正在上传 .app 到 Apple 公证服务并等待结果...')
        runTool('/usr/bin/xcrun', buildNotarySubmitArgs(submitZip, auth), { dryRun, redactSecrets: true })
        runTool('/usr/bin/xcrun', ['stapler', 'staple', absApp], { dryRun })
        runTool('/usr/bin/xcrun', ['stapler', 'validate', absApp], { dryRun })
        runTool('/usr/sbin/spctl', ['-a', '-vv', '-t', 'exec', absApp], { dryRun })
        console.log(`[notarize-macos] .app 公证、装订与 Gatekeeper 验收全部通过：${absApp}`)
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    }

    if (values['zip-out']) {
      const zipOut = resolve(values['zip-out'])
      if (existsSync(zipOut) && !dryRun) rmSync(zipOut)
      runTool('/usr/bin/ditto', ['-c', '-k', '--keepParent', absApp, zipOut], { dryRun })
      console.log(`[notarize-macos] 已生成更新包：${zipOut}`)
    }
  }

  if (values.dmg) {
    const absDmg = resolve(values.dmg)
    if (!existsSync(absDmg)) throw new Error(`找不到 .dmg 文件：${absDmg}`)
    runTool('/usr/bin/codesign', ['--force', '--timestamp', '--sign', identity, absDmg], { dryRun })
    runTool('/usr/bin/codesign', ['--verify', '--verbose=2', absDmg], { dryRun })
    if (!values['sign-only']) {
      console.log('[notarize-macos] 正在上传 .dmg 到 Apple 公证服务并等待结果...')
      runTool('/usr/bin/xcrun', buildNotarySubmitArgs(absDmg, auth), { dryRun, redactSecrets: true })
      runTool('/usr/bin/xcrun', ['stapler', 'staple', absDmg], { dryRun })
      runTool('/usr/bin/xcrun', ['stapler', 'validate', absDmg], { dryRun })
      runTool('/usr/sbin/spctl', ['-a', '-vv', '-t', 'open', '--context', 'context:primary-signature', absDmg], { dryRun })
      console.log(`[notarize-macos] .dmg 公证、装订与 Gatekeeper 验收全部通过：${absDmg}`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`[notarize-macos] 失败：${err?.stderr?.toString?.() || err?.message || err}`)
    process.exit(1)
  })
}
