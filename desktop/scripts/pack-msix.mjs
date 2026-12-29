#!/usr/bin/env node
/**
 * Stage and build a Microsoft Store-ready unsigned MSIX package (runFullTrust) for hsocial.
 *
 * Microsoft Store automatically re-signs uploaded MSIX packages with Microsoft's Store
 * certificate at $0 cost, eliminating Windows Defender SmartScreen warnings for Store installs.
 *
 * Usage (on Windows after `npx tauri build --no-bundle` or `npx tauri build`):
 *   node desktop/scripts/pack-msix.mjs \
 *     --identity-name "12345honestTai.hsocial" \
 *     --publisher "CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX" \
 *     --publisher-display-name "honestTai" \
 *     --out desktop/src-tauri/target/release/bundle/msix/hsocial_0.7.6_x64.msix
 *
 * Cross-platform dry run (stages files & AppxManifest.xml without invoking makeappx.exe):
 *   node desktop/scripts/pack-msix.mjs --stage-only --stage-dir /tmp/hsocial-msix-stage
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const TAURI_DIR = path.join(DESKTOP_DIR, 'src-tauri')

export const REQUIRED_MSIX_ASSETS = [
  'StoreLogo.png',
  'Square44x44Logo.png',
  'Square71x71Logo.png',
  'Square150x150Logo.png',
  'Wide310x150Logo.png',
]

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Convert a semver string (e.g. "0.7.6" or "0.7.6-beta.1") into a valid 4-part
 * MSIX Identity Version ("Major.Minor.Patch.0"), enforcing 0..65535 bounds.
 */
export function toMsixVersion(semver, revision = 0) {
  const core = String(semver || '').trim().replace(/^v/i, '').split(/[-+]/)[0]
  const parts = core.split('.').map((p) => Number(p))
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 65535)) {
    throw new Error(`Invalid semver for MSIX version: ${semver}`)
  }
  const rev = Number(revision)
  if (!Number.isInteger(rev) || rev < 0 || rev > 65535) {
    throw new Error(`Invalid MSIX revision number: ${revision}`)
  }
  return `${parts[0]}.${parts[1]}.${parts[2]}.${rev}`
}

export function renderAppxManifest({
  version,
  identityName = 'honestTai.hsocial',
  publisher = 'CN=F618252C-5882-45E9-B94C-ED27C2FC6769',
  publisherDisplayName = 'honestTai',
  displayName = 'hsocial',
  description = 'Open-source local-first AI agent workspace with Noise IK end-to-end encryption.',
  arch = 'x64',
  executable = 'hsocial-desktop.exe',
  protocolScheme = 'hsocial',
}) {
  const msixVersion = /^\d+\.\d+\.\d+\.\d+$/.test(String(version || ''))
    ? String(version)
    : toMsixVersion(version)

  if (!/^[A-Za-z0-9.-]{3,50}$/.test(identityName)) {
    throw new Error(`Invalid MSIX Identity Name: ${identityName}`)
  }
  if (!/^CN=.+/.test(publisher)) {
    throw new Error(`MSIX Publisher must be an X.500 distinguished name starting with "CN=", got: ${publisher}`)
  }
  if (!['x64', 'arm64', 'x86', 'neutral'].includes(arch)) {
    throw new Error(`Unsupported MSIX ProcessorArchitecture: ${arch}`)
  }

  return `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">

  <Identity
    Name="${xmlEscape(identityName)}"
    Publisher="${xmlEscape(publisher)}"
    Version="${xmlEscape(msixVersion)}"
    ProcessorArchitecture="${xmlEscape(arch)}" />

  <Properties>
    <DisplayName>${xmlEscape(displayName)}</DisplayName>
    <PublisherDisplayName>${xmlEscape(publisherDisplayName)}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>

  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>

  <Resources>
    <Resource Language="en-us" />
    <Resource Language="zh-cn" />
  </Resources>

  <Applications>
    <Application
      Id="App"
      Executable="${xmlEscape(executable)}"
      EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="${xmlEscape(displayName)}"
        Description="${xmlEscape(description)}"
        BackgroundColor="transparent"
        Square150x150Logo="Assets\\Square150x150Logo.png"
        Square44x44Logo="Assets\\Square44x44Logo.png">
        <uap:DefaultTile
          Wide310x150Logo="Assets\\Wide310x150Logo.png"
          Square71x71Logo="Assets\\Square71x71Logo.png" />
      </uap:VisualElements>
      <Extensions>
        <uap:Extension Category="windows.protocol">
          <uap:Protocol Name="${xmlEscape(protocolScheme)}">
            <uap:DisplayName>${xmlEscape(displayName)}</uap:DisplayName>
          </uap:Protocol>
        </uap:Extension>
      </Extensions>
    </Application>
  </Applications>

  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
`
}

function copyTreeClean(src, dst) {
  const st = fs.lstatSync(src)
  if (st.isSymbolicLink()) {
    throw new Error(`Symlinks are forbidden inside MSIX staging payload: ${src}`)
  }
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true })
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue
      copyTreeClean(path.join(src, ent.name), path.join(dst, ent.name))
    }
    return
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
}

export function stageMsixLayout({ stageDir, exePath, runtimeDir, assetsDir, manifestXml, executableName = 'hsocial-desktop.exe' }) {
  if (!fs.existsSync(exePath)) {
    throw new Error(`Missing desktop executable: ${exePath}`)
  }
  for (const rel of ['bridge.js', path.join('node', 'node.exe'), 'remote-desktop.exe']) {
    const candidate = path.join(runtimeDir, rel)
    if (!fs.existsSync(candidate)) {
      throw new Error(`Missing required Windows runtime file: ${candidate}`)
    }
  }
  for (const asset of REQUIRED_MSIX_ASSETS) {
    const candidate = path.join(assetsDir, asset)
    if (!fs.existsSync(candidate)) {
      throw new Error(`Missing required MSIX asset: ${candidate}`)
    }
  }

  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })

  fs.copyFileSync(exePath, path.join(stageDir, executableName))
  copyTreeClean(runtimeDir, path.join(stageDir, 'runtime'))
  copyTreeClean(assetsDir, path.join(stageDir, 'Assets'))
  fs.writeFileSync(path.join(stageDir, 'AppxManifest.xml'), manifestXml, 'utf8')

  return {
    stageDir,
    manifestPath: path.join(stageDir, 'AppxManifest.xml'),
    executablePath: path.join(stageDir, executableName),
  }
}

export function findMakeAppxOnWindows(kitsBinRoot = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin') {
  if (!fs.existsSync(kitsBinRoot)) return null
  const versions = fs
    .readdirSync(kitsBinRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .reverse()
  for (const ver of versions) {
    const candidate = path.join(kitsBinRoot, ver, 'x64', 'makeappx.exe')
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      'identity-name': { type: 'string' },
      publisher: { type: 'string' },
      'publisher-display-name': { type: 'string' },
      'display-name': { type: 'string' },
      arch: { type: 'string', default: 'x64' },
      exe: { type: 'string' },
      runtime: { type: 'string' },
      assets: { type: 'string' },
      'stage-dir': { type: 'string' },
      out: { type: 'string' },
      'stage-only': { type: 'boolean', default: false },
    },
  })

  const tauriConf = JSON.parse(fs.readFileSync(path.join(TAURI_DIR, 'tauri.conf.json'), 'utf8'))
  const version = values.version || tauriConf.version
  const identityName = values['identity-name'] || process.env.MSIX_IDENTITY_NAME || 'honestTai.hsocial'
  const publisher = values.publisher || process.env.MSIX_PUBLISHER || 'CN=F618252C-5882-45E9-B94C-ED27C2FC6769'
  const publisherDisplayName =
    values['publisher-display-name'] || process.env.MSIX_PUBLISHER_DISPLAY_NAME || tauriConf.bundle?.publisher || 'honestTai'
  const displayName = values['display-name'] || tauriConf.productName || 'hsocial'
  const description = tauriConf.bundle?.shortDescription || 'Private cross-device AI Agent workbench'
  const arch = values.arch || 'x64'

  const exePath = path.resolve(values.exe || path.join(TAURI_DIR, 'target', 'release', 'hsocial-desktop.exe'))
  const runtimeDir = path.resolve(values.runtime || path.join(TAURI_DIR, 'runtime'))
  const assetsDir = path.resolve(values.assets || path.join(TAURI_DIR, 'installer', 'msix', 'Assets'))

  const isTempStage = !values['stage-dir']
  const stageDir = values['stage-dir']
    ? path.resolve(values['stage-dir'])
    : fs.mkdtempSync(path.join(os.tmpdir(), 'hsocial-msix-stage-'))

  const outPath = path.resolve(
    values.out || path.join(TAURI_DIR, 'target', 'release', 'bundle', 'msix', `hsocial_${version}_${arch}.msix`),
  )

  const manifestXml = renderAppxManifest({
    version,
    identityName,
    publisher,
    publisherDisplayName,
    displayName,
    description,
    arch,
  })

  try {
    stageMsixLayout({ stageDir, exePath, runtimeDir, assetsDir, manifestXml })
    console.log(`[pack-msix] Staged MSIX payload in ${stageDir} (Identity=${identityName}, Version=${toMsixVersion(version)})`)

    if (values['stage-only']) return

    if (process.platform !== 'win32') {
      throw new Error('makeappx.exe packaging requires Windows; pass --stage-only on macOS/Linux.')
    }
    const makeAppx = findMakeAppxOnWindows()
    if (!makeAppx) {
      throw new Error('makeappx.exe not found under C:\\Program Files (x86)\\Windows Kits\\10\\bin')
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    execFileSync(makeAppx, ['pack', '/d', stageDir, '/p', outPath, '/o'], { stdio: 'inherit' })
    console.log(`[pack-msix] Built Microsoft Store MSIX package: ${outPath}`)
  } finally {
    if (isTempStage && !values['stage-only']) {
      fs.rmSync(stageDir, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
