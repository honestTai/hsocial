import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..')

function readRepoFile(relPath) {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8')
}

test('CODE_SIGNING_POLICY.md and Chinese mirror document Microsoft Store MSIX, checksums, and network disclosures', () => {
  const en = readRepoFile('CODE_SIGNING_POLICY.md')
  const zh = readRepoFile('docs/zh-CN/code-signing-policy.md')

  assert.match(en, /Microsoft Store/)
  assert.match(en, /MSIX/)
  assert.match(en, /hsocial-desktop\.exe/)
  assert.match(en, /runtime\/remote-desktop\.exe/)
  assert.match(en, /-setup\.exe/)
  assert.match(en, /\.msi/)
  assert.match(en, /\.github\/workflows\/desktop-release\.yml/)
  assert.match(en, /@honestTai/)
  assert.match(en, /MFA/)
  assert.match(en, /https:\/\/hsocial\.app\/privacy/)
  assert.match(en, /https:\/\/hsocial\.app\/api\/updater\/latest\.json/)

  assert.match(zh, /Microsoft Store/)
  assert.match(zh, /MSIX/)
  assert.match(zh, /hsocial-desktop\.exe/)
  assert.match(zh, /runtime\/remote-desktop\.exe/)
})

test('README, SECURITY, docs, and website expose visible Code signing policy links', () => {
  const readmeEn = readRepoFile('README.md')
  const readmeZh = readRepoFile('README.zh-CN.md')
  const securityEn = readRepoFile('SECURITY.md')
  const securityZh = readRepoFile('docs/zh-CN/security.md')
  const websiteTemplates = readRepoFile('website/src/templates.mjs')
  const websiteCopy = JSON.parse(readRepoFile('website/src/copy.json'))

  assert.match(readmeEn, /\[Code signing policy\]\(CODE_SIGNING_POLICY\.md\)/)
  assert.match(readmeZh, /docs\/zh-CN\/code-signing-policy\.md/)
  assert.match(securityEn, /CODE_SIGNING_POLICY\.md/)
  assert.match(securityZh, /code-signing-policy\.md/)

  assert.equal(websiteCopy.en.footer.links.codeSigningPolicy, 'Code signing policy')
  assert.equal(websiteCopy.en.download.winSigningPolicy, 'Code signing policy')
  assert.match(websiteTemplates, /\/blob\/master\/CODE_SIGNING_POLICY\.md/)
  assert.match(websiteTemplates, /dl-win-signing-policy/)
})

test('desktop-release.yml integrates Microsoft Store MSIX packaging and keeps optional SignPath XMLs in sync', () => {
  const binXmlPath = '.github/signpath/artifact-configuration-binaries.xml'
  const instXmlPath = '.github/signpath/artifact-configuration-installers.xml'
  assert.equal(existsSync(resolve(REPO_ROOT, binXmlPath)), true)
  assert.equal(existsSync(resolve(REPO_ROOT, instXmlPath)), true)
  assert.equal(existsSync(resolve(REPO_ROOT, '.github/msix/README.md')), true)

  const binXml = readRepoFile(binXmlPath)
  const instXml = readRepoFile(instXmlPath)
  const workflow = readRepoFile('.github/workflows/desktop-release.yml')

  assert.match(binXml, /xmlns="http:\/\/signpath\.io\/artifact-configuration\/v1"/)
  assert.match(binXml, /<pe-file path="hsocial-desktop\.exe">/)
  assert.match(binXml, /<pe-file path="runtime\/remote-desktop\.exe">/)

  assert.match(instXml, /xmlns="http:\/\/signpath\.io\/artifact-configuration\/v1"/)
  assert.match(instXml, /<pe-file path="\*-setup\.exe"/)
  assert.match(instXml, /<msi-file path="\*\.msi"/)

  // Microsoft Store MSIX packaging steps and artifact upload
  assert.match(workflow, /build_msix:/)
  assert.match(workflow, /node desktop\/scripts\/pack-msix\.mjs/)
  assert.match(workflow, /MSIX_IDENTITY_NAME:\s*\$\{\{\s*vars\.MSIX_IDENTITY_NAME\s*\}\}/)
  assert.match(workflow, /MSIX_PUBLISHER:\s*\$\{\{\s*vars\.MSIX_PUBLISHER\s*\}\}/)
  assert.match(workflow, /bundle\/msix\/\*\.msix/)

  // Optional SignPath workflow stays valid and defaults safely to skip
  assert.match(workflow, /actions:\s*read/)
  assert.match(workflow, /signpath\/github-action-submit-signing-request@v3/)
  assert.match(workflow, /npx tauri bundle --bundles "\$\{\{ matrix\.bundles \}\}" --no-sign --no-binary-patching/)
  assert.match(workflow, /verify \/pa \/v/)
})
