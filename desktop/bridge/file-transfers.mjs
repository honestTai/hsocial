/** @import { Download, Inbox, Relay, Source, TransferFile, TransferOptions, TransferRequest } from './file-types.mjs' */
/** @import { FileItem, MediaUrl } from './file-preview.mjs' */
/** @import { Stats } from 'node:fs' */
/** @import { FileHandle } from 'node:fs/promises' */
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { link, open, realpath, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { ensureSecureDir, readPrivateText, writeJsonAtomic } from './sessions/file-store.mjs'
import { contentGuard } from './file-content-guard.mjs'
import { sessionExportTarget, toItem } from './agent-files.mjs'
import { openFileInOs, readItemPayload, REMOTE_PREVIEW_MAX, resolvePreviewTarget } from './file-preview.mjs'

export const TRANSFER_WRITES = ['transfers.begin', 'transfers.write', 'transfers.finish', 'transfers.cancel', 'transfers.remove']
export const TRANSFER_METHODS = [...TRANSFER_WRITES, 'transfers.list', 'transfers.read', 'transfers.preview', 'transfers.openExport']
const CHUNK = 64 * 1024
const MAX = 64 * 1024 * 1024
export const TRANSFER_PROTOCOL = { version: 1, chunkBytes: CHUNK, maxBytes: MAX, hash: 'sha256' }
const TTL = 30 * 60_000
const FILE_ID = /^ft_[a-f0-9-]{36}$/
const noFollow = constants.O_NOFOLLOW || 0
// Match `fs/promises.realpath` (uv_fs_realpath / GetFinalPathNameByHandleW) so
// Windows 8.3 short paths (e.g. RUNNER~1) canonicalize identically in init() and checkedFile().
const realpathNativeSync = realpathSync.native ?? realpathSync
/** @param {string} message */
const fault = (message) => Object.assign(new Error(message), { code: 'TRANSFER' })
const unavailable = () => fault('文件不存在、已变化或当前设备无权访问')
/** @param {unknown} value */
const safeName = (value) => String(value || '').normalize('NFC')
  .replace(/[\x00-\x1f\x7f/\\:*?"<>|\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 120).replace(/^\.+|[. ]+$/g, '') || 'file'
/** @param {unknown} value */
const safeMime = (value) => typeof value === 'string' && /^[\w.+-]{1,40}\/[\w.+-]{1,80}$/.test(value) ? value : 'application/octet-stream'
/** @param {unknown} value */
const validPurpose = (value) => value === 'inbox' || value === 'attachment'
/** @param {TransferFile} file */
const publicFile = ({ id, name, mime, size, sha256, createdAt, sender, purpose }) => ({
  id, name, mime, size, sha256, createdAt, sender, purpose: purpose === 'attachment' ? 'attachment' : 'inbox',
})
/** @param {Source} source */
const ownerOf = ({ sourceDeviceId, viaDeviceId }) => sourceDeviceId ? `${sourceDeviceId}${viaDeviceId ? `:${viaDeviceId}` : ''}` : 'local'
/** @param {Inbox} f */
const dataName = (f) => {
  const ext = extname(f.name).match(/^\.[a-zA-Z0-9]{1,12}$/)?.[0] || '.bin'
  return f.id + (/^\.(part|json)$/i.test(ext) ? '.data' : '') + ext
}
/** @param {Stats} s */
const stamp = (s) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`

/** @template T @param {string} path @param {number} flags @param {(handle:FileHandle, stat:Stats)=>T|Promise<T>} work */
async function checkedFile(path, flags, work) {
  const handle = await open(path, flags | noFollow)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(path) !== path) throw unavailable()
    return await work(handle, stat)
  } finally { await handle.close() }
}
/** @param {FileHandle} handle @param {Stats} stat @param {string|false} [remoteName] */
async function digest(handle, stat, remoteName) {
  const scan = remoteName ? contentGuard(remoteName) : null
  const hash = createHash('sha256')
  const buf = Buffer.alloc(CHUNK)
  for (let offset = 0; offset < stat.size;) {
    const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, stat.size - offset), offset)
    if (!bytesRead) throw unavailable()
    const part = buf.subarray(0, bytesRead)
    hash.update(part)
    scan?.(part, offset + bytesRead === stat.size)
    offset += bytesRead
  }
  if (stamp(await handle.stat()) !== stamp(stat)) throw unavailable()
  return hash.digest('hex')
}

// One private spool per execution host. Serializing spool mutations also makes a
// lost acknowledgement safe to retry. Other session/network RPCs stay independent.
/** Preview target of a file the user attached: `attachment/<transfer id>`. */
/** @param {unknown} target */
export const attachmentTargetId = (target) => /^attachment\/(ft_[a-f0-9-]{36})$/.exec(String(target || ''))?.[1] || null

export class FileTransfers {
  /** @param {string} dir @param {TransferOptions} [options] */
  constructor(dir, { validate, projects, scopedProjects, sessionExport, isSessionAttachment, recipients, onChange } = {}) {
    this.dir = dir
    this.validate = validate
    this.projects = projects
    this.scopedProjects = scopedProjects
    this.sessionExport = sessionExport
    this.isSessionAttachment = isSessionAttachment
    this.recipients = recipients
    this.onChange = onChange
    this.root = ''
    /** @type {MediaUrl|undefined} */
    this.mediaUrl = undefined
    /** @type {Map<string,Inbox>} */
    this.files = new Map()
    /** @type {Map<string,Download>} */
    this.exports = new Map()
    this.tail = Promise.resolve()
  }

  /** @template T @param {()=>T|Promise<T>} operation */
  run(operation) {
    const result = this.tail.then(async () => {
      try {
        this.init()
        return await operation()
      } catch (err) {
        if (err instanceof Error && 'code' in err && err.code === 'TRANSFER') throw err
        throw fault('文件不可用，请刷新列表或检查设备存储空间')
      }
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }

  init() {
    if (this.root) {
      if (!lstatSync(this.dir).isDirectory() || realpathNativeSync(this.dir) !== this.root) throw unavailable()
      return
    }
    ensureSecureDir(this.dir)
    this.root = realpathNativeSync(this.dir)
    const names = new Set(readdirSync(this.root))
    for (const name of names) {
      // begin() can stop between opening the private file and saving its manifest.
      if (name.endsWith('.part') && FILE_ID.test(name.slice(0, -5)) && !names.has(name.slice(0, -5) + '.json')) {
        const path = join(this.root, name)
        const st = lstatSync(path, { throwIfNoEntry: false })
        if (st?.isFile() && st.nlink === 1 && !st.size) unlinkSync(path)
      }
      if (!name.endsWith('.json') || !FILE_ID.test(name.slice(0, -5))) continue
      try {
        const f = JSON.parse(readPrivateText(join(this.root, name)))
        if (f.id !== name.slice(0, -5) || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > MAX || f.name !== safeName(f.name) ||
            typeof f.complete !== 'boolean' || !/^[a-f0-9]{64}$/.test(f.sha256) || typeof f.owner !== 'string' ||
            (f.purpose !== undefined && !validPurpose(f.purpose)) ||
            (f.complete && typeof f.createdAt !== 'string') || f.realPath != null) continue
        let st = lstatSync(this.path(f))
        // finish() links before committing the manifest. On either side of that
        // commit discard only a second link to the very same regular file.
        if (st.isFile() && st.nlink === 2) {
          const extra = this.path({ ...f, complete: !f.complete })
          const other = lstatSync(extra)
          if (other.isFile() && other.dev === st.dev && other.ino === st.ino) {
            unlinkSync(extra)
            st = lstatSync(this.path(f))
          }
        }
        if (st.isFile() && st.nlink === 1 && (f.complete ? st.size === f.size : st.size <= f.size)) {
          f.touched = st.mtimeMs
          this.files.set(f.id, f)
        }
      } catch { /* Ignore invalid local records. Never derive a path from their contents. */ }
    }
    this.sweep()
    this.cleanup = setInterval(() => { void this.run(() => this.sweep()).catch(() => {}) }, 5 * 60_000)
    this.cleanup.unref?.()
  }
  dispose() { this.disposed = true; clearInterval(this.cleanup); this.exports.clear() }

  /** @param {Inbox} f */
  path(f) { return join(this.root, f.complete ? dataName(f) : `${f.id}.part`) }
  /** @param {Inbox} f */
  manifest(f) { return join(this.root, `${f.id}.json`) }
  /** @param {Inbox} f */
  drop(f) {
    for (const path of [this.path(f), this.manifest(f)]) {
      try { unlinkSync(path) } catch (err) { if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) throw err }
    }
    this.files.delete(f.id)
  }
  sweep() {
    const expired = Date.now() - TTL
    for (const f of this.files.values()) if (!f.complete && f.touched < expired) this.drop(f)
    for (const [id, f] of this.exports) if (f.touched < expired) this.exports.delete(id)
  }
  /** @param {Source} p */
  check(p, write = false) {
    if (!p.sourceDeviceId) return
    const grant = this.validate?.(p.sourceDeviceId)
    if (!grant?.valid || grant.epoch !== p.sourceGrantEpoch || (write && (grant.grant === 'readonly' || p.permissionCeiling === 'readonly'))) {
      throw fault('设备权限已变化，请重新连接')
    }
  }
  /** @param {Inbox} f @param {string} owner */
  visible(f, owner) { return owner === 'local' || owner === f.owner || owner === f.recipient }
  // Only non-owners without direct recipient access depend on a posted attachment.
  // The lookup may itself await cold session storage. Recheck the live record last.
  /** @param {Inbox} file @param {Source} source */
  async #requireSessionAttachment(file, source) {
    if (file.purpose !== 'attachment') throw unavailable()
    let posted
    try { posted = await this.isSessionAttachment?.(file.id, source.sessionId) }
    catch { throw unavailable() }
    if (posted !== true || this.files.get(file.id) !== file || !file.complete || file.purpose !== 'attachment') throw unavailable()
  }

  /** @param {Source} source */
  summary(source) {
    return this.run(() => {
      this.check(source)
      this.sweep()
      const owner = ownerOf(source)
      let total = 0, incoming = 0, latest = null
      for (const f of this.files.values()) {
        if (!f.complete || f.purpose === 'attachment' || !this.visible(f, owner)) continue
        total++
        if (f.owner === owner) continue
        incoming++
        if (!latest || (f.createdAt ?? '') > (latest.createdAt ?? '')) latest = f
      }
      return { total, incoming, latestId: latest?.id ?? null, latestCreatedAt: latest?.createdAt ?? null }
    })
  }
  /** @param {Inbox} f @param {boolean} added */
  changed(f, added) {
    // A failed notification must never turn a committed transfer into a retry.
    try { this.onChange?.({ added, recipient: f.recipient, incoming: f.owner !== 'local' && f.purpose !== 'attachment' }) } catch {}
  }

  /** @param {Inbox} f */
  #markChatAttachment(f) {
    writeJsonAtomic(this.manifest(f), { ...f, purpose: 'attachment' })
    f.purpose = 'attachment'
  }

  /** @param {Set<string>} referencedIds */
  reconcileReferencedAttachments(referencedIds) {
    return this.run(() => {
      // A history scan can repair many manifests. Refresh each recipient just once.
      const refresh = new Map()
      for (const f of this.files.values()) {
        if (!f.complete || f.purpose != null || !referencedIds.has(f.id)) continue
        try {
          this.#markChatAttachment(f)
          refresh.set(f.recipient, f)
        } catch { /* Retry only this manifest on a later startup. */ }
      }
      for (const f of refresh.values()) this.changed(f, false)
    })
  }

  /** @param {{referencedAttachmentIds:(ids:Set<string>)=>Promise<Set<string>>}} store @param {{workLedger?:{targetHostId?:string,attachmentIds?:string[]}[]}[]} [bots] */
  async reconcileHistory(store, bots = []) {
    // Snapshot legacy IDs, then leave the transfer queue free while reading history.
    const candidates = await this.run(() => new Set([...this.files.values()]
      .filter((f) => f.complete && f.purpose == null).map((f) => f.id)))
    if (!candidates.size) return
    const referencedIds = await store.referencedAttachmentIds(candidates)
    for (const bot of bots) {
      for (const job of bot.workLedger || []) {
        if ((job?.targetHostId && job.targetHostId !== 'local') || !Array.isArray(job?.attachmentIds)) continue
        for (const id of job.attachmentIds) if (candidates.has(id)) referencedIds.add(id)
      }
    }
    if (!this.disposed && referencedIds.size) await this.reconcileReferencedAttachments(referencedIds)
  }
  // Agent inputs are resolved afresh on dequeue. A client path is never accepted.
  /** @param {string[]} ids @param {Source} source @param {{preview?:boolean,markChatAttachment?:boolean}} [options] */
  attachments(ids, source, options = {}) {
    return this.run(async () => {
      this.check(source)
      if (!Array.isArray(ids) || ids.length > 6 || new Set(ids).size !== ids.length) throw fault('每次最多附带 6 个文件')
      const owner = ownerOf(source)
      const files = []
      for (const id of ids) {
        const f = this.files.get(id)
        if (!f?.complete) throw unavailable()
        if (!this.visible(f, owner)) {
          if (!options.preview) throw unavailable()
          await this.#requireSessionAttachment(f, source)
        }
        if (options.preview && source.sourceDeviceId && f.size > REMOTE_PREVIEW_MAX) throw fault('文件超过跨设备预览上限 8 MB，请保存到本机查看')
        const path = this.path(f)
        await checkedFile(path, constants.O_RDONLY, async (handle, stat) => {
          if (stat.size !== f.size || await digest(handle, stat) !== f.sha256) throw unavailable()
        })
        files.push(f)
      }
      this.check(source)
      // Only a verified batch submitted by its uploader can change legacy metadata.
      if (options.markChatAttachment === true) {
        for (const f of files) {
          if (f.owner !== owner || f.purpose != null) continue
          this.#markChatAttachment(f)
          this.changed(f, false)
        }
      }
      return files.map((f) => ({ ...publicFile(f), path: this.path(f) }))
    })
  }

  /** @param {string} id @param {Source} source */
  async previewItem(id, source) {
    const [file] = await this.attachments([id], source, { preview: true })
    const item = await toItem({ id: `attachment/${id}`, relPath: file.name, realPath: file.path, stat: lstatSync(file.path) })
    return { ...item, name: file.name, sha256: file.sha256 }
  }
  // Parsing stays outside the queue so a large document never holds up a transfer.
  /** @param {TransferRequest} p */
  async preview(p) {
    if (!p.id) throw unavailable()
    const id = p.id
    const item = await this.previewItem(id, p)
    const localStream = p.stream === true && !p.sourceDeviceId
    const payload = await readItemPayload(item, [], {
      stream: localStream, remote: Boolean(p.sourceDeviceId), expectedHash: p.sourceDeviceId ? item.sha256 : undefined,
      mediaUrl: localStream ? this.mediaUrl : undefined,
    })
    const live = this.files.get(id)
    if (!live?.complete || live.sha256 !== item.sha256) throw unavailable()
    if (!this.visible(live, ownerOf(p))) await this.#requireSessionAttachment(live, p)
    this.check(p)
    return payload
  }
  /** @param {string} id @param {boolean} reveal */
  async openInOs(id, reveal) {
    const item = await this.previewItem(id, {})
    if (!reveal && item.revealOnly) throw fault('此类文件只能在文件夹中定位，不直接打开')
    return openFileInOs(item, reveal)
  }

  /** @param {string} method @param {TransferRequest} [p] */
  dispatch(method, p = {}) {
    if (method === 'transfers.preview') return this.preview(p)
    return this.run(async () => {
      const write = TRANSFER_WRITES.includes(method)
      this.check(p, write)
      const owner = ownerOf(p)
      if (method === 'transfers.list') {
        this.sweep()
        const files = [...this.files.values()].filter((f) => f.complete && this.visible(f, owner))
          .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
          .map((f) => ({ ...publicFile(f), canRemove: owner === 'local' || owner === f.owner, incoming: f.owner !== owner && f.purpose !== 'attachment' }))
        return { ...TRANSFER_PROTOCOL, files,
          ...(owner === 'local' && { recipients: this.recipients?.() || [] }) }
      }
      if (method === 'transfers.begin') return this.begin(p, owner)
      if (method === 'transfers.openExport') return this.openExport(p, owner)
      if (method === 'transfers.read') return this.read(p, owner)
      if (!p.id) throw unavailable()
      const f = this.files.get(p.id)
      if (!f || (owner !== f.owner && !(method === 'transfers.remove' && owner === 'local'))) throw unavailable()
      if (method === 'transfers.remove' && f.complete && p.confirmed === true) {
        this.drop(f)
        this.changed(f, false)
        return { ok: true }
      }
      if (method === 'transfers.finish' && f.complete) return publicFile(f)
      if (f.complete || f.epoch !== p.sourceGrantEpoch) throw unavailable()
      if (method === 'transfers.cancel') {
        this.drop(f)
        return { ok: true }
      }
      if (method === 'transfers.write') {
        if (typeof p.data !== 'string' || !p.data.length || p.data.length > 4 * Math.ceil(CHUNK / 3)) throw fault('文件分块大小无效')
        const buf = Buffer.from(p.data, 'base64')
        if (!buf.length || buf.length > CHUNK || buf.toString('base64') !== p.data) throw fault('文件分块编码无效')
        return checkedFile(this.path(f), constants.O_WRONLY, async (handle, stat) => {
          if (p.offset !== stat.size || stat.size + buf.length > f.size) throw fault('传输偏移不一致，请断点续传')
          this.check(p, true)
          for (let written = 0; written < buf.length;) {
            const { bytesWritten } = await handle.write(buf, written, buf.length - written, stat.size + written)
            if (!bytesWritten) throw fault('设备无法保存文件')
            written += bytesWritten
          }
          f.touched = Date.now()
          return { offset: stat.size + buf.length }
        })
      }
      if (method !== 'transfers.finish') throw fault('无效的传输操作')
      const hash = await checkedFile(this.path(f), constants.O_RDONLY, async (handle, stat) => {
        if (stat.size !== f.size) throw fault('文件尚未传完')
        return digest(handle, stat)
      })
      this.check(p, true)
      if (hash !== f.sha256) { this.drop(f); throw fault('文件校验失败，已丢弃临时文件') }
      const done = { ...f, complete: true, createdAt: new Date().toISOString() }
      // Link is atomic and never overwrites an existing destination.
      await link(this.path(f), this.path(done))
      try {
        this.check(p, true)
        writeJsonAtomic(this.manifest(done), done)
      } catch (err) { await unlink(this.path(done)); throw err }
      await unlink(this.path(f))
      this.files.set(f.id, done)
      this.changed(done, true)
      return publicFile(done)
    })
  }

  /** @param {TransferRequest} p @param {string} owner */
  async begin(p, owner) {
    this.sweep()
    const { size, sha256, requestId, purpose } = p
    if (purpose !== undefined && !validPurpose(purpose)) throw fault('无效的传输用途')
    if (p.recipientDeviceId && purpose === 'attachment') throw fault('投递给手机的文件不能标记为聊天附件')
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > MAX || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
        typeof requestId !== 'string' || !/^[\w-]{8,96}$/.test(requestId)) throw fault('请检查文件信息，单文件上限为 64 MiB')
    const name = safeName(p.name)
    const recipient = p.recipientDeviceId || null
    if (recipient && (owner !== 'local' || !this.recipients?.().some((d) => d.deviceId === recipient))) throw unavailable()
    const all = [...this.files.values()]
    const prior = all.find((f) => f.owner === owner && f.requestId === requestId)
    if (prior) {
      if (name !== prior.name || size !== prior.size || sha256 !== prior.sha256 || recipient !== prior.recipient ||
          (purpose ?? null) !== (prior.purpose ?? null) || prior.epoch !== p.sourceGrantEpoch) throw fault('文件或授权已改变，请重新传输')
      const offset = await checkedFile(this.path(prior), constants.O_RDONLY, (_, stat) => stat.size)
      return { id: prior.id, offset, chunkBytes: CHUNK, complete: prior.complete }
    }
    const active = all.filter((f) => !f.complete)
    if (active.length >= 12 || active.filter((f) => f.source === (p.sourceDeviceId || 'local')).length >= 3) throw fault('同时传输的文件过多，请稍后重试')
    if (all.length >= 256 || all.reduce((total, f) => total + f.size, size) > 512 * 1024 * 1024) throw fault('收件箱已满，请先清理文件')
    const f = { id: `ft_${randomUUID()}`, owner, recipient, purpose, source: p.sourceDeviceId || 'local', epoch: p.sourceGrantEpoch, requestId,
      name, size, sha256, mime: safeMime(p.mime), sender: p.sourceDeviceId ? safeName(p.sourceLabel || '配对设备') : '本机', complete: false, touched: Date.now() }
    const handle = await open(this.path(f), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600)
    await handle.close()
    try { this.check(p, true); writeJsonAtomic(this.manifest(f), f) } catch (err) { await unlink(this.path(f)); throw err }
    this.files.set(f.id, f)
    return { id: f.id, offset: 0, chunkBytes: CHUNK, complete: false }
  }

  /** @param {TransferRequest} p @param {string} owner */
  async openExport(p, owner) {
    this.sweep()
    if (typeof p.target !== 'string') throw unavailable()
    const remote = owner !== 'local'
    const { target, sessionId, worktreePath, projectId } = p
    const registered = this.projects?.(remote) || []
    const alias = remote ? sessionExportTarget({ target, sessionId, projectId }, registered) : null
    /** @type {FileItem} */
    let item
    /** @type {string|undefined} */
    let projectPath
    /** @type {(()=>boolean)|undefined} */
    let authorized
    if (target.startsWith('session-files/') || alias) {
      if (!this.sessionExport) throw unavailable()
      const resolved = await this.sessionExport({ remote, target, sessionId, worktreePath, projectId, ...alias })
      item = resolved.item
      authorized = resolved.authorized
      if (!authorized) throw unavailable()
    } else {
      if (!/^(workspace|home-exports|project-exports)\//.test(target)) throw unavailable()
      const scoped = sessionId != null || worktreePath != null || projectId != null
      let projects = registered
      if (scoped) {
        if (!this.scopedProjects) throw unavailable()
        projects = await this.scopedProjects({ remote, target, sessionId, worktreePath, projectId })
      }
      item = (await resolvePreviewTarget(target, { projects, forceRefresh: true })).item
      if (item.relPath !== target || (projectId && item.projectId !== projectId)) throw unavailable()
      // Sharing belongs to the registered checkout, not its worktree.
      projectPath = item.projectId && registered.find(prj => prj.id === item.projectId)?.path
      if (item.projectId && !projectPath) throw unavailable()
    }
    const f = await checkedFile(item.realPath, constants.O_RDONLY, async (handle, stat) => {
      if (stat.size > MAX) throw fault('单文件上限为 64 MiB')
      return { ...item, name: safeName(item.name), id: `export_${randomUUID()}`, owner, touched: Date.now(), size: stat.size,
        projectPath, authorized, stamp: stamp(stat), sha256: await digest(handle, stat, remote && item.name) }
    })
    this.check(p)
    if (authorized && !authorized()) throw unavailable()
    const oldest = this.exports.keys().next().value
    if (this.exports.size >= 128 && oldest) this.exports.delete(oldest)
    this.exports.set(f.id, f)
    return publicFile(f)
  }

  /** @param {TransferRequest} p @param {string} owner */
  async read(p, owner) {
    const { id, offset } = p
    if (!id || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw unavailable()
    const f = this.files.get(id) || this.exports.get(id)
    if (!f || offset > f.size) throw unavailable()
    const authorize = () => {
      this.check(p)
      if ('realPath' in f) {
        if (f.owner !== owner || Date.now() - f.touched > TTL) throw unavailable()
        if (f.authorized) {
          if (!f.authorized()) throw unavailable()
        } else if (f.projectId && !this.projects?.(owner !== 'local')
          .some(prj => prj.id === f.projectId && prj.path === f.projectPath)) throw unavailable()
      } else if (!f.complete || !this.visible(f, owner)) throw unavailable()
    }
    authorize()
    const path = 'realPath' in f ? f.realPath : this.path(f)
    const chunk = await checkedFile(path, constants.O_RDONLY, async (handle, stat) => {
      if (stat.size !== f.size || ('stamp' in f && stamp(stat) !== f.stamp)) throw unavailable()
      const buf = Buffer.alloc(Math.min(CHUNK, f.size - offset))
      const { bytesRead } = await handle.read(buf, 0, buf.length, offset)
      if (bytesRead !== buf.length) throw unavailable()
      return { offset: offset + bytesRead, data: buf.toString('base64'), eof: offset + bytesRead === f.size }
    })
    authorize()
    if ('realPath' in f) f.touched = Date.now()
    return chunk
  }
}

// Delegation copies exactly the user-attached object. The initiating host's
// filesystem path and the local inbox manifest never travel to the other host.
/** @param {Relay} request */
export async function forwardAttachment({ transfers, source, id, hostId, callPeer, check }) {
  const [file] = await transfers.attachments([id], source)
  /** @param {string} op @param {object} params */
  const rpc = (op, params) => callPeer(hostId, `transfers.${op}`, { expectedHostId: hostId, ...params }, 30_000)
  check()
  const begin = await rpc('begin', { requestId: randomUUID(), purpose: 'attachment', name: file.name, mime: file.mime, size: file.size, sha256: file.sha256 })
  if (!begin?.id || !FILE_ID.test(begin.id) || begin.offset !== 0 || begin.chunkBytes !== CHUNK) throw fault('目标设备不支持此传输协议')
  try {
    let offset = 0
    while (offset < file.size) {
      check()
      const part = await transfers.dispatch('transfers.read', { ...source, id, offset })
      check()
      if (!('data' in part) || typeof part.data !== 'string' || !('offset' in part) || part.offset <= offset) throw unavailable()
      const ack = await rpc('write', { id: begin.id, offset, data: part.data })
      if (ack?.offset !== part.offset) throw fault('目标设备返回了错误的偏移')
      offset = part.offset
    }
    check()
    const done = await rpc('finish', { id: begin.id })
    if (done?.id !== begin.id || done.sha256 !== file.sha256 || done.size !== file.size) throw fault('目标文件校验失败')
    return { id: done.id, name: file.name, size: file.size, host: hostId }
  } catch (err) {
    await rpc('cancel', { id: begin.id }).catch(() => {})
    throw err
  }
}
