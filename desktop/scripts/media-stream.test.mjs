import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readAgentFile } from '../bridge/agent-files.mjs'
import { invalidatePreviewFileCache, readPreviewFilePayload } from '../bridge/file-preview.mjs'
import { FileTransfers } from '../bridge/file-transfers.mjs'
import { MediaStreamServer, parseByteRange } from '../bridge/media-server.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'
import { isPreviewableFileReference } from '../src/lib/file-preview-utils.ts'

function requestRaw(urlStr, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr)
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

test('parseByteRange covers RFC 9110 single-range, open-ended, suffix, clamping, and invalid cases', () => {
  assert.deepEqual(parseByteRange(undefined, 100), { kind: 'none' })
  assert.deepEqual(parseByteRange('bytes=0-1', 100), { kind: 'range', start: 0, end: 1 })
  assert.deepEqual(parseByteRange('bytes=10-20', 100), { kind: 'range', start: 10, end: 20 })
  assert.deepEqual(parseByteRange('bytes=50-', 100), { kind: 'range', start: 50, end: 99 })
  assert.deepEqual(parseByteRange('bytes=-15', 100), { kind: 'range', start: 85, end: 99 })
  assert.deepEqual(parseByteRange('bytes=-500', 100), { kind: 'range', start: 0, end: 99 })
  assert.deepEqual(parseByteRange('bytes=90-9999', 100), { kind: 'range', start: 90, end: 99 })
  assert.deepEqual(parseByteRange('bytes=100-101', 100), { kind: 'unsatisfiable' })
  assert.deepEqual(parseByteRange('bytes=50-40', 100), { kind: 'unsatisfiable' })
  assert.deepEqual(parseByteRange('bytes=0-0', 0), { kind: 'unsatisfiable' })
  assert.deepEqual(parseByteRange('bytes=-0', 100), { kind: 'unsatisfiable' })
  assert.deepEqual(parseByteRange('bytes=0-1, 2-3', 100), { kind: 'ignore' })
  assert.deepEqual(parseByteRange('items=0-1', 100), { kind: 'ignore' })
})

test('MediaStreamServer serves loopback Range 206/200/416/HEAD, enforces token/host/TOCTOU, and cleans up on dispose', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hsocial-media-stream-')))
  const media = new MediaStreamServer({ maxGrants: 4, ttlMs: 60_000 })
  t.after(() => {
    media.dispose()
    rmSync(root, { recursive: true, force: true })
  })

  const videoPath = join(root, '剪辑好的口播视频（终版）.mp4')
  const sample = Buffer.alloc(128 * 1024)
  for (let i = 0; i < sample.length; i++) sample[i] = (i * 31) & 0xff
  writeFileSync(videoPath, sample)

  const url = await media.grant({ realPath: videoPath, name: '剪辑好的口播视频（终版）.mp4', mime: 'video/mp4' })
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/media\/[A-Za-z0-9_-]{32,64}\.mp4$/)
  // Real filename and directory path must never leak into the streaming URL.
  assert.equal(url.includes('口播'), false)
  assert.equal(url.includes(root), false)

  // Re-granting the exact same immutable version reuses the active grant.
  const sameUrl = await media.grant({ realPath: videoPath, name: '剪辑好的口播视频（终版）.mp4', mime: 'video/mp4' })
  assert.equal(sameUrl, url)

  // AVFoundation 2-byte initial probe (`Range: bytes=0-1`)
  const probe = await requestRaw(url, { headers: { range: 'bytes=0-1', origin: 'tauri://localhost' } })
  assert.equal(probe.status, 206)
  assert.equal(probe.headers['accept-ranges'], 'bytes')
  assert.equal(probe.headers['content-type'], 'video/mp4')
  assert.equal(probe.headers['content-range'], `bytes 0-1/${sample.length}`)
  assert.equal(probe.headers['content-length'], '2')
  assert.equal(probe.headers['access-control-allow-origin'], 'tauri://localhost')
  assert.deepEqual(probe.body, sample.subarray(0, 2))

  // Tail suffix range (`moov` atom at end of MP4/MOV)
  const tail = await requestRaw(url, { headers: { range: 'bytes=-1024' } })
  assert.equal(tail.status, 206)
  assert.equal(tail.headers['content-range'], `bytes ${sample.length - 1024}-${sample.length - 1}/${sample.length}`)
  assert.deepEqual(tail.body, sample.subarray(sample.length - 1024))

  // HEAD request returns exact headers with empty body
  const head = await requestRaw(url, { method: 'HEAD', headers: { range: 'bytes=100-199' } })
  assert.equal(head.status, 206)
  assert.equal(head.headers['content-length'], '100')
  assert.equal(head.body.length, 0)

  // Full 200 GET without Range
  const full = await requestRaw(url)
  assert.equal(full.status, 200)
  assert.equal(full.headers['content-length'], String(sample.length))
  assert.deepEqual(full.body, sample)

  // Unsatisfiable range returns 416
  const badRange = await requestRaw(url, { headers: { range: `bytes=${sample.length}-` } })
  assert.equal(badRange.status, 416)
  assert.equal(badRange.headers['content-range'], `bytes */${sample.length}`)

  // Non-GET/HEAD method returns 405, wrong Host returns 403, unknown token returns 404
  assert.equal((await requestRaw(url, { method: 'POST' })).status, 405)
  assert.equal((await requestRaw(url, { headers: { host: 'evil.example:80' } })).status, 403)
  assert.equal((await requestRaw(url.replace(/\.mp4$/, '.mov'))).status, 404)
  assert.equal((await requestRaw(`${new URL(url).origin}/media/${'a'.repeat(43)}.mp4`)).status, 404)

  // Zero-byte file handled safely
  const emptyPath = join(root, 'empty.mp4')
  writeFileSync(emptyPath, Buffer.alloc(0))
  const emptyUrl = await media.grant({ realPath: emptyPath, name: 'empty.mp4', mime: 'video/mp4' })
  assert.equal((await requestRaw(emptyUrl)).status, 200)
  assert.equal((await requestRaw(emptyUrl, { headers: { range: 'bytes=0-1' } })).status, 416)

  // Modifying the underlying file invalidates the old grant (TOCTOU protection)
  writeFileSync(videoPath, Buffer.from('updated-video'))
  assert.equal((await requestRaw(url)).status, 404)

  if (process.platform !== 'win32') {
    const linkPath = join(root, 'link.mp4')
    symlinkSync(videoPath, linkPath)
    await assert.rejects(media.grant({ realPath: linkPath, name: 'link.mp4', mime: 'video/mp4' }))
  }
})

test('Local video previews stream over Range URL across exports, agent files, and large attachments without 256 MB cap', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hsocial-video-preview-')))
  const prevHome = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = join(root, '.hsocial')
  mkdirSync(join(root, '.hsocial/workspace'), { recursive: true })
  mkdirSync(join(root, 'proj/exports'), { recursive: true })

  const media = new MediaStreamServer()
  const grantMediaUrl = (item, liveStat) => media.grant(item, liveStat)
  const manager = new WorkbenchManager({ homeDir: join(root, 'state'), skillRoots: [] })
  await manager.init()
  const project = await manager.addProject({ path: join(root, 'proj') })
  const transfers = new FileTransfers(join(root, '.hsocial/mobile'))
  transfers.mediaUrl = grantMediaUrl

  t.after(() => {
    media.dispose()
    manager.dispose()
    invalidatePreviewFileCache()
    if (prevHome == null) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = prevHome
    rmSync(root, { recursive: true, force: true })
  })

  // Sparse 300 MiB video (> old 256 MiB MAX_STREAM_BYTES limit) streams instantly with zero RAM copy.
  const hugeVideo = join(root, 'proj/exports/口播视频（终版）.mp4')
  writeFileSync(hugeVideo, Buffer.from('00000018ftypmp42'))
  truncateSync(hugeVideo, 300 * 1024 * 1024)

  const exportTarget = `project-exports/${project.id}/口播视频（终版）.mp4`
  const exportRes = await readPreviewFilePayload(exportTarget, {
    projects: manager.projects,
    stream: true,
    mediaUrl: grantMediaUrl,
  })
  assert.equal(exportRes.encoding, 'media')
  assert.equal(exportRes.file.size, 300 * 1024 * 1024)
  assert.match(exportRes.mediaUrl, /^http:\/\/127\.0\.0\.1:\d+\/media\/[A-Za-z0-9_-]{32,64}\.mp4$/)
  const firstBytes = await requestRaw(exportRes.mediaUrl, { headers: { range: 'bytes=0-15' } })
  assert.equal(firstBytes.status, 206)
  assert.equal(firstBytes.body.toString('utf8'), '00000018ftypmp42')

  // Agent file outside exports/ also receives a Range URL locally, but NEVER remotely.
  const session = { id: 'sess_v', entries: [{ kind: 'assistant', text: `见 \`${hugeVideo}\`` }] }
  const store = { getSession: (id) => (id === 'sess_v' ? session : null) }
  const agentRes = await readAgentFile(
    { target: `project-files/${project.id}/exports/口播视频（终版）.mp4`, stream: true },
    { manager, store, mediaUrl: grantMediaUrl },
  )
  assert.equal(agentRes.encoding, 'media')
  assert.equal(agentRes.mediaUrl, exportRes.mediaUrl)
  await assert.rejects(
    readAgentFile(
      { target: `project-files/${project.id}/exports/口播视频（终版）.mp4`, stream: true },
      { manager, store, remote: true, mediaUrl: grantMediaUrl },
    ),
  )

  // Local attachment video (> 10 MB) streams via Range URL instead of failing the 10 MB inline limit.
  const attBytes = Buffer.alloc(11 * 1024 * 1024)
  attBytes.write('ftypqt  ', 4, 'ascii')
  const sha256 = createHash('sha256').update(attBytes).digest('hex')
  const begin = await transfers.dispatch('transfers.begin', {
    requestId: 'req_video_preview_01',
    name: '剪辑口播.mov',
    size: attBytes.length,
    mime: 'video/quicktime',
    sha256,
  })
  const chunkSize = 64 * 1024
  for (let off = 0; off < attBytes.length; off += chunkSize) {
    await transfers.dispatch('transfers.write', {
      id: begin.id,
      offset: off,
      data: attBytes.subarray(off, Math.min(off + chunkSize, attBytes.length)).toString('base64'),
    })
  }
  await transfers.dispatch('transfers.finish', { id: begin.id })
  const attPreview = await transfers.dispatch('transfers.preview', { id: begin.id, stream: true })
  assert.equal(attPreview.encoding, 'media')
  assert.match(attPreview.mediaUrl, /\.mov$/)
  const movProbe = await requestRaw(attPreview.mediaUrl, { headers: { range: 'bytes=4-11' } })
  assert.equal(movProbe.status, 206)
  assert.equal(movProbe.body.toString('ascii'), 'ftypqt  ')

  // Chinese punctuation video references in chat are recognized as clickable deliverables.
  assert.equal(isPreviewableFileReference('exports/口播视频（终版）.mp4'), true)
  assert.equal(isPreviewableFileReference('【口播】第1期_剪辑版.m4v'), true)
})
