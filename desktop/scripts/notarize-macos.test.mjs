import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  buildNotarySubmitArgs,
  collectNestedMachOs,
  isMachOFile,
  pickDeveloperIdIdentity,
  selectEntitlementsForMachO,
} from './notarize-macos.mjs'
import {
  parseSha256Sums,
  renderHomebrewCask,
  validateHomebrewCask,
} from '../../scripts/update-homebrew-cask.mjs'

test('notarize-macos detects Mach-O magic, collects nested binaries deepest-first, and picks entitlements safely', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hsocial-notary-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const app = join(dir, 'hsocial.app')
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(app, 'Contents', 'Resources', 'runtime', 'node'), { recursive: true })
  mkdirSync(join(app, 'Contents', 'Resources', 'runtime', 'node_modules', 'pkg'), { recursive: true })

  const macho64 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00, 0x00, 0x00])
  const textBuf = Buffer.from('#!/bin/sh\necho hi\n')

  writeFileSync(join(app, 'Contents', 'MacOS', 'hsocial-desktop'), macho64)
  writeFileSync(join(app, 'Contents', 'Resources', 'runtime', 'node', 'node'), macho64)
  writeFileSync(join(app, 'Contents', 'Resources', 'runtime', 'voice-input'), macho64)
  writeFileSync(join(app, 'Contents', 'Resources', 'runtime', 'node_modules', 'pkg', 'addon.node'), macho64)
  writeFileSync(join(app, 'Contents', 'Resources', 'runtime', 'node', 'npm'), textBuf)
  symlinkSync(
    join(app, 'Contents', 'Resources', 'runtime', 'node', 'node'),
    join(app, 'Contents', 'Resources', 'runtime', 'node', 'node-link'),
  )

  assert.equal(isMachOFile(join(app, 'Contents', 'Resources', 'runtime', 'node', 'node')), true)
  assert.equal(isMachOFile(join(app, 'Contents', 'Resources', 'runtime', 'node', 'npm')), false)
  assert.equal(isMachOFile(join(app, 'Contents', 'Resources', 'runtime', 'node', 'node-link')), false)

  const nested = collectNestedMachOs(app)
  assert.deepEqual(
    nested.map((x) => x.rel),
    [
      'Contents/Resources/runtime/node_modules/pkg/addon.node',
      'Contents/Resources/runtime/node/node',
      'Contents/Resources/runtime/voice-input',
    ],
  )

  const entOpts = { appEntitlements: '/ent/app.plist', nodeEntitlements: '/ent/node.plist' }
  assert.equal(selectEntitlementsForMachO('Contents/Resources/runtime/node/node', entOpts), '/ent/node.plist')
  assert.equal(selectEntitlementsForMachO('Contents/Resources/runtime/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude', entOpts), '/ent/node.plist')
  assert.equal(selectEntitlementsForMachO('Contents/Resources/runtime/voice-input', entOpts), '/ent/app.plist')
  assert.equal(selectEntitlementsForMachO('Contents/Resources/runtime/remote-desktop', entOpts), null)
  assert.equal(selectEntitlementsForMachO('Contents/Resources/runtime/node_modules/pkg/addon.node', entOpts), null)
})

test('notarize-macos parses Developer ID identity SHA-1 and builds notarytool args across all auth modes', () => {
  const sample = `
  1) 6C85057096E9498E99DB1CA4998CEA9192A28714 "Apple Development: honest tai (4PRKS7K6UU)"
  2) 344E4886660484A15A7B7D3F9FE672402EC5B52A "Developer ID Application: honest tai (QA2AVNA553)"
  3) FF571549AB746B4873182F9AF85C04E2D2816763 "Developer ID Application: honest tai (QA2AVNA553)"
  `
  const picked = pickDeveloperIdIdentity(sample)
  assert.deepEqual(picked, {
    sha1: '344E4886660484A15A7B7D3F9FE672402EC5B52A',
    name: 'Developer ID Application: honest tai (QA2AVNA553)',
  })
  assert.equal(pickDeveloperIdIdentity('1) AAA "Apple Development: x"'), null)

  const kcArgs = buildNotarySubmitArgs('/tmp/app.dmg', { keychainProfile: 'hsocial-notary' })
  assert.ok(kcArgs.includes('--keychain-profile'))
  assert.ok(kcArgs.includes('hsocial-notary'))
  assert.ok(kcArgs.includes('--wait'))

  const apiArgs = buildNotarySubmitArgs('/tmp/app.dmg', {
    apiKeyPath: '/tmp/AuthKey.p8',
    apiKeyId: 'KEY123',
    apiIssuer: 'ISS456',
  })
  assert.ok(apiArgs.includes('--key-id'))
  assert.ok(apiArgs.includes('KEY123'))
  assert.ok(apiArgs.includes('--issuer'))

  assert.throws(() => buildNotarySubmitArgs('/tmp/app.dmg', {}), /缺少 Apple 公证凭据/)
})

test('update-homebrew-cask parses SHA256SUMS and generates valid arm64-only and dual-arch Casks', () => {
  const armSha = 'a'.repeat(64)
  const intelSha = 'b'.repeat(64)
  const sums = parseSha256Sums(`
    ${armSha}  hsocial_0.7.6_macos_aarch64.dmg
    ${intelSha} *hsocial_0.7.6_macos_x64.dmg
  `)
  assert.equal(sums.get('hsocial_0.7.6_macos_aarch64.dmg'), armSha)
  assert.equal(sums.get('hsocial_0.7.6_macos_x64.dmg'), intelSha)

  const armOnly = renderHomebrewCask({ version: '0.7.6', armSha256: armSha })
  assert.equal(validateHomebrewCask(armOnly), true)
  assert.match(armOnly, /depends_on arch: :arm64/)
  assert.match(armOnly, new RegExp(`sha256 "${armSha}"`))

  const dual = renderHomebrewCask({ version: '0.7.6', armSha256: armSha, intelSha256: intelSha })
  assert.equal(validateHomebrewCask(dual), true)
  assert.match(dual, /arch arm: "aarch64", intel: "x64"/)
  assert.match(dual, new RegExp(`intel: "${intelSha}"`))
  assert.doesNotMatch(dual, /depends_on arch: :arm64/)
})
