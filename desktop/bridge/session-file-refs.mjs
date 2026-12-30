/** @typedef {{kind:string, text?:string, command?:string, category?:string, status?:string, writtenPaths?:string[], attachments?:{id:string}[]}} Entry
 * @typedef {{projectId?:string,projectPath?:string,worktreePath?:string,entries?:Entry[],artifacts?:unknown}} Session */
// File evidence comes from the session detail, never the session index, tool output or user prose.
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { hsocialHome } from './core-io.mjs'
import { artifactPaths } from './artifact-paths.mjs'
import { sanitizeArtifacts } from './artifacts.mjs'
import { cleanText } from './secret-guard.mjs'
import { pathKey } from './file-preview.mjs'
import { inside } from './safe-local.mjs'

/** @param {unknown} value */
export const slashes = value => String(value || '').replaceAll('\\', '/')
const WRITE_TOOL_RE = /^(?:mcp__\w+__|[\w-]+[.:]\s*)?(?:write|create|edit|multiedit|notebookedit|apply_patch|str_replace_editor|(?:write|edit|create)_file|generate_image|generate_video|publish_artifact)\b\s*[:(]?\s*/i

/** @param {Entry} entry */
export function isFileWrite(entry) {
  return ['edit', 'write'].includes(entry.category ?? '') || WRITE_TOOL_RE.test(String(entry.command || '').trim())
}

/** @param {unknown} path @returns {path is string} */
const validWritePath = path => typeof path === 'string' && !!path.trim() && path.length <= 4096 &&
  !/[\x00-\x1f]/.test(path) && !slashes(path).split('/').includes('..') && cleanText(path) === path

// Preserve individual outputs independently of the shortened display command.
/** @typedef {{path:string,kind?:string|{type?:string,move_path?:string,movePath?:string}}} Change
 * @param {{changes:Change[],status?:string}} item @param {boolean} completed @param {string} cwd */
export function fileChangePatch(item, completed, cwd) {
  const status = !completed ? 'running' : item.status && !['completed', 'done'].includes(item.status) ? 'error' : 'done'
  const paths = [], written = new Set()
  for (const change of item.changes) {
    const kind = change?.kind
    const action = typeof kind === 'string' ? kind : kind?.type
    const path = typeof kind === 'object' ? kind?.movePath ?? kind?.move_path ?? change.path : change?.path
    if (!validWritePath(path)) continue
    const name = inside(cwd, resolve(cwd, path)) ? slashes(relative(cwd, resolve(cwd, path))) : path
    paths.push(name)
    if (status === 'done' && (!action || ['add', 'update', 'edit', 'create', 'write'].includes(action))) written.add(name)
  }
  return { command: `edit ${paths.join(', ')}`, status, writtenPaths: [...written] }
}

/** @param {Entry} entry */
export function storedWrittenPaths(entry) {
  if (!Object.hasOwn(entry, 'writtenPaths')) return {}
  const success = (entry.status === 'done' || entry.status === 'completed') && isFileWrite(entry)
  return { writtenPaths: success && Array.isArray(entry.writtenPaths) ? entry.writtenPaths.filter(validWritePath) : [] }
}

/** @param {Entry} entry */
function* toolPaths(entry) {
  if ((entry.status !== 'done' && entry.status !== 'completed') || !isFileWrite(entry)) return
  if (Object.hasOwn(entry, 'writtenPaths')) {
    yield* storedWrittenPaths(entry).writtenPaths ?? []
    return
  }
  const command = String(entry.command || '').trim()
  const match = WRITE_TOOL_RE.exec(command)
  const args = command.slice(match?.[0].length || 0).trim().replace(/\)$/, '')
  if (args.startsWith('{')) {
    let data
    try { data = JSON.parse(args) } catch { return }
    for (const key of ['path', 'file_path', 'filePath', 'save_to', 'output_path', 'outputPath']) {
      if (typeof data?.[key] === 'string') yield data[key]
    }
    return
  }
  if (/\r|\n/.test(args)) {
    for (const line of args.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) yield line[1].trim()
    return
  }
  yield args.replace(/^(?:path|file_path|save_to|output_path)\s*[:=]\s*/i, '').replace(/^(["'`])(.+)\1$/, '$2')
}

/** @param {string} text */
function* assistantPaths(text) {
  const normalized = slashes(text)
  yield* artifactPaths(normalized)
  // Bare drive paths, file URLs and quoted paths are not Markdown links.
  for (const m of normalized.matchAll(/(?:^|[\s（(，。：“、])((?:[a-z]:\/|file:\/\/\/|~\/)[^\s`"'<>，。）、)]+)|["']([^"'\r\n]{1,500})["']/gi)) yield m[1] || m[2]
  // A single path with spaces can also be the entire reply.
  if (normalized.length <= 1024 && !/[`"'<>\r\n]/.test(normalized)) yield normalized.trim().replace(/\.$/, '')
}

/** @param {string} raw @param {string} base */
export function filePath(raw, base) {
  let path = slashes(raw)
  if (/^file:\/\/\//i.test(path)) {
    try { path = decodeURIComponent(path.slice(7)).replace(/^\/(?=[a-z]:\/)/i, '') } catch { return null }
  }
  if (!path || /[\x00-\x1f]|^\/\/|^[a-z]:[^/]/i.test(path) || slashes(path).split('/').includes('..')) return null
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return resolve(base, path)
}

// Prose is evidence only for deliverables. Referencing a source file while
// reviewing it must not grant access to that file on a paired device.
/** @param {string} base @param {string} path @param {boolean} project @param {boolean} shared */
function deliverable(base, path, project, shared) {
  if (project && inside(base, path)) return shared && inside(join(base, 'exports'), path)
  return inside(join(hsocialHome(), 'workspace'), path) || inside(join(hsocialHome(), 'exports'), path)
}

// Relative references bind to exactly one checkout. Never match by suffix or basename.
/** @param {Session} session */
export function sessionReferences(session, base = session?.worktreePath || session?.projectPath || join(hsocialHome(), 'workspace'), local = false, shared = false) {
  /** @type {Map<string,string>} */
  const refs = new Map()
  /** @param {string} raw */
  const add = (raw, evidence = 'tool') => {
    if (evidence !== 'artifact' && !session.projectId && !session.projectPath) raw = slashes(raw).replace(/^workspace\//, '')
    const path = filePath(raw, base)
    if (path && (evidence !== 'prose' || local || deliverable(base, path, !!(session.projectId || session.projectPath), shared))) refs.set(pathKey(path), path)
  }
  for (const artifact of sanitizeArtifacts(session?.artifacts)) {
    if (!artifact.projectId || artifact.projectId === session.projectId) add(artifact.relPath, 'artifact')
  }
  for (const entry of session?.entries || []) {
    if (entry?.kind === 'assistant') for (const path of assistantPaths(entry.text ?? '')) {
      if (/%[a-f\d]{2}/i.test(path) && !/^file:/i.test(path)) {
        try { add(decodeURI(path), 'prose') } catch { /* Invalid encoded path. */ }
      } else add(path, 'prose')
    }
    if (entry?.kind === 'tool') for (const path of toolPaths(entry)) add(path)
  }
  return refs
}

/** @param {Session} session @param {string} path */
export function sessionMentionsFile(session, path) {
  const base = session?.worktreePath || session?.projectPath || join(hsocialHome(), 'workspace')
  const file = filePath(session?.projectId || session?.projectPath ? path : slashes(path).replace(/^workspace\//, ''), base)
  return !!file && sessionReferences(session, base, !session.projectId && !session.projectPath).has(pathKey(file))
}

// External deliveries keep their host directory private. A handle is always looked up
// in freshly authorized references, never converted back into a caller-selected path.
/** @param {string} base @param {string} path */
export function sessionPath(base, path) {
  if (inside(base, path)) return slashes(relative(base, path))
  const key = createHash('sha256').update(pathKey(path)).digest('hex').slice(0, 32)
  return `@external/${key}/${basename(path)}`
}
