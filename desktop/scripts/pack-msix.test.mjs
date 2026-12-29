import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { MSIX_ASSET_SPECS } from './gen-msix-assets.mjs'
import { renderAppxManifest, REQUIRED_MSIX_ASSETS, stageMsixLayout, toMsixVersion } from './pack-msix.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const ASSETS_DIR = path.join(REPO_ROOT, 'desktop', 'src-tauri', 'installer', 'msix', 'Assets')

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath)
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `Not a PNG: ${filePath}`)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

test('MSIX VisualElements PNG assets exist with exact Microsoft Store dimensions', () => {
  for (const spec of MSIX_ASSET_SPECS) {
    const file = path.join(ASSETS_DIR, spec.name)
    assert.equal(fs.existsSync(file), true, `Missing asset: ${spec.name}`)
    const dims = readPngDimensions(file)
    assert.deepEqual(dims, { width: spec.width, height: spec.height }, `Wrong dimensions for ${spec.name}`)
  }
  for (const required of REQUIRED_MSIX_ASSETS) {
    assert.equal(fs.existsSync(path.join(ASSETS_DIR, required)), true)
  }
})

test('toMsixVersion converts semver cleanly and rejects invalid versions', () => {
  assert.equal(toMsixVersion('0.7.6'), '0.7.6.0')
  assert.equal(toMsixVersion('v1.2.3-beta.1', 4), '1.2.3.4')
  assert.throws(() => toMsixVersion('0.7'), /Invalid semver/)
  assert.throws(() => toMsixVersion('0.7.99999'), /Invalid semver/)
})

test('renderAppxManifest emits valid runFullTrust manifest with hsocial protocol and escapes XML', () => {
  const xml = renderAppxManifest({
    version: '0.7.6',
    identityName: '12345honestTai.hsocial',
    publisher: 'CN=11111111-2222-3333-4444-555555555555',
    publisherDisplayName: 'honestTai & Co',
    displayName: 'hsocial',
    description: 'Local-first AI <agent> workbench',
  })

  assert.match(xml, /Name="12345honestTai\.hsocial"/)
  assert.match(xml, /Publisher="CN=11111111-2222-3333-4444-555555555555"/)
  assert.match(xml, /Version="0\.7\.6\.0"/)
  assert.match(xml, /ProcessorArchitecture="x64"/)
  assert.match(xml, /<PublisherDisplayName>honestTai &amp; Co<\/PublisherDisplayName>/)
  assert.match(xml, /Description="Local-first AI &lt;agent&gt; workbench"/)
  assert.match(xml, /Executable="hsocial-desktop\.exe"/)
  assert.match(xml, /EntryPoint="Windows\.FullTrustApplication"/)
  assert.match(xml, /<rescap:Capability Name="runFullTrust" \/>/)
  assert.match(xml, /<uap:Protocol Name="hsocial">/)

  assert.throws(
    () => renderAppxManifest({ version: '0.7.6', publisher: 'BAD_PUBLISHER' }),
    /must be an X\.500 distinguished name/,
  )
})

test('stageMsixLayout copies exe, runtime, assets, and AppxManifest.xml while rejecting symlinks', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hsocial-msix-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const exePath = path.join(root, 'hsocial-desktop.exe')
  const runtimeDir = path.join(root, 'runtime')
  const stageDir = path.join(root, 'stage')

  fs.writeFileSync(exePath, Buffer.from('MZfake-exe'))
  fs.mkdirSync(path.join(runtimeDir, 'node'), { recursive: true })
  fs.writeFileSync(path.join(runtimeDir, 'bridge.js'), 'console.log("ok")')
  fs.writeFileSync(path.join(runtimeDir, 'node', 'node.exe'), Buffer.from('MZnode'))
  fs.writeFileSync(path.join(runtimeDir, 'remote-desktop.exe'), Buffer.from('MZrd'))
  fs.writeFileSync(path.join(runtimeDir, '.DS_Store'), 'junk')

  const manifestXml = renderAppxManifest({ version: '0.7.6' })
  const staged = stageMsixLayout({
    stageDir,
    exePath,
    runtimeDir,
    assetsDir: ASSETS_DIR,
    manifestXml,
  })

  assert.equal(fs.existsSync(staged.manifestPath), true)
  assert.equal(fs.existsSync(path.join(stageDir, 'hsocial-desktop.exe')), true)
  assert.equal(fs.existsSync(path.join(stageDir, 'runtime', 'bridge.js')), true)
  assert.equal(fs.existsSync(path.join(stageDir, 'runtime', 'node', 'node.exe')), true)
  assert.equal(fs.existsSync(path.join(stageDir, 'runtime', 'remote-desktop.exe')), true)
  assert.equal(fs.existsSync(path.join(stageDir, 'runtime', '.DS_Store')), false)
  assert.equal(fs.existsSync(path.join(stageDir, 'Assets', 'StoreLogo.png')), true)

  fs.symlinkSync(path.join(runtimeDir, 'bridge.js'), path.join(runtimeDir, 'bad-link'))
  assert.throws(
    () => stageMsixLayout({ stageDir, exePath, runtimeDir, assetsDir: ASSETS_DIR, manifestXml }),
    /Symlinks are forbidden/,
  )
})
