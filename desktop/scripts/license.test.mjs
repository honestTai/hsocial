import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const json = path => JSON.parse(read(path))

test('the CLI, desktop, lockfiles and native bundles all carry the MIT license', () => {
  const license = read('LICENSE')
  assert.match(license, /^MIT License/)
  assert.match(license, /Permission is hereby granted, free of charge/)
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/)
  for (const prefix of ['', 'desktop/']) {
    assert.equal(json(prefix + 'package.json').license, 'MIT')
    assert.equal(json(prefix + 'package-lock.json').packages[''].license, 'MIT')
  }
  for (const folder of ['desktop/src-tauri', 'desktop/native/remote-desktop-win']) {
    assert.match(read(folder + '/Cargo.toml'), /^license\s*=\s*"MIT"\s*$/m)
  }
  assert.match(json('desktop/src-tauri/tauri.conf.json').bundle.copyright, /\bMIT\b/)
})
