#!/usr/bin/env node
/**
 * 根据版本号与 SHA256SUMS.txt 生成/更新 Homebrew Cask 配方（homebrew/Casks/hsocial.rb）。
 *
 * 用法：
 *   node scripts/update-homebrew-cask.mjs --version 0.7.6 --sums release-v0.7.6/SHA256SUMS.txt
 *   node scripts/update-homebrew-cask.mjs --version 0.7.6 --arm-sha <64hex> [--intel-sha <64hex>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const defaultOutPath = resolve(here, '..', 'homebrew', 'Casks', 'hsocial.rb')

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const SHA256_RE = /^[0-9a-f]{64}$/i

export function parseSha256Sums(text) {
  const map = new Map()
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!m) continue
    map.set(m[2].trim(), m[1].toLowerCase())
  }
  return map
}

export function renderHomebrewCask({ version, armSha256, intelSha256 = null, repo = 'honestTai/hsocial' }) {
  const ver = String(version || '').trim().replace(/^v/, '')
  if (!SEMVER_RE.test(ver)) throw new Error(`无效的版本号：${version}`)
  const arm = String(armSha256 || '').trim().toLowerCase()
  const intel = intelSha256 ? String(intelSha256).trim().toLowerCase() : null
  if (!SHA256_RE.test(arm)) throw new Error(`无效的 Apple Silicon SHA-256：${armSha256}`)
  if (intel && !SHA256_RE.test(intel)) throw new Error(`无效的 Intel SHA-256：${intelSha256}`)

  const dualArch = Boolean(intel)
  const archBlock = dualArch
    ? [
        '  arch arm: "aarch64", intel: "x64"',
        '',
        `  version "${ver}"`,
        `  sha256 arm:   "${arm}",`,
        `         intel: "${intel}"`,
        '',
        `  url "https://github.com/${repo}/releases/download/v#{version}/hsocial_#{version}_macos_#{arch}.dmg"`,
      ]
    : [
        `  version "${ver}"`,
        `  sha256 "${arm}"`,
        '',
        `  url "https://github.com/${repo}/releases/download/v#{version}/hsocial_#{version}_macos_aarch64.dmg"`,
      ]

  const dependsBlock = dualArch
    ? ['  depends_on macos: ">= :sonoma"']
    : ['  depends_on arch: :arm64', '  depends_on macos: ">= :sonoma"']

  return [
    'cask "hsocial" do',
    ...archBlock,
    '  name "hsocial"',
    '  desc "Open-source local-first multi-device AI Agent workbench"',
    '  homepage "https://github.com/honestTai/hsocial"',
    '',
    '  livecheck do',
    '    url :url',
    '    strategy :github_latest',
    '  end',
    '',
    '  auto_updates true',
    ...dependsBlock,
    '',
    '  app "hsocial.app"',
    '',
    '  zap trash: [',
    '    "~/Library/Application Support/studio.honesttai.hsocial",',
    '    "~/Library/Caches/studio.honesttai.hsocial",',
    '    "~/Library/Preferences/studio.honesttai.hsocial.plist",',
    '    "~/Library/Saved Application State/studio.honesttai.hsocial.savedState",',
    '  ]',
    'end',
    '',
  ].join('\n')
}

export function validateHomebrewCask(content) {
  const s = String(content || '')
  const required = [
    /^cask "hsocial" do/m,
    /version "\d+\.\d+\.\d+/m,
    /sha256\s+/m,
    /url "https:\/\/github\.com\/honestTai\/hsocial\/releases\/download\/v#\{version\}\//m,
    /name "hsocial"/m,
    /homepage "https:\/\/github\.com\/honestTai\/hsocial"/m,
    /app "hsocial\.app"/m,
    /depends_on macos: ">= :sonoma"/m,
    /zap trash:/m,
  ]
  for (const re of required) {
    if (!re.test(s)) throw new Error(`Homebrew Cask 校验失败：缺少必要字段 ${re}`)
  }
  return true
}

function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      sums: { type: 'string' },
      'arm-sha': { type: 'string' },
      'intel-sha': { type: 'string' },
      out: { type: 'string', default: defaultOutPath },
    },
  })

  const pkg = JSON.parse(readFileSync(resolve(here, '..', 'package.json'), 'utf8'))
  const version = String(values.version || pkg.version || '').trim().replace(/^v/, '')
  let armSha256 = values['arm-sha'] || ''
  let intelSha256 = values['intel-sha'] || ''

  if (values.sums) {
    const map = parseSha256Sums(readFileSync(resolve(values.sums), 'utf8'))
    armSha256 = armSha256 || map.get(`hsocial_${version}_macos_aarch64.dmg`) || ''
    intelSha256 = intelSha256 || map.get(`hsocial_${version}_macos_x64.dmg`) || ''
  }

  const content = renderHomebrewCask({ version, armSha256, intelSha256: intelSha256 || null })
  validateHomebrewCask(content)
  const outPath = resolve(values.out)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, content, 'utf8')
  console.log(`[homebrew-cask] 已生成 ${outPath} (v${version}, arch=${intelSha256 ? 'arm64+x64' : 'arm64'})`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
