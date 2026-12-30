import type { AcpSessionDetail, SessionArtifact } from '../types'
import {
  attachmentTarget,
  canonicalFileKey,
  extractPreviewableFilesFromText,
  isImageFile,
  resolveChatFileTarget,
} from './file-preview-utils.ts'
import type { SessionCanvasImageItem } from '../features/canvas/InfiniteCanvasStage'

export type ChatArtifact = SessionArtifact & { target: string }

/**
 * All blocks of a turn share one deduplicated file list.
 * A republish updates the file in place (both creating and updating turns can open it),
 * while duplicate references to the same physical file within a turn are collapsed to one card.
 */
export function indexTurnArtifacts(
  blocks: readonly ({ kind: 'steps' } | { kind: 'single'; entry: { kind: string; at: string } })[],
  artifacts: readonly ChatArtifact[],
  project?: { id: string; path?: string | null; worktreePath?: string | null; caseInsensitive?: boolean } | null,
) {
  const turns: { start: number; end: number; files: ChatArtifact[]; seenKeys: Set<string> }[] = []
  const byBlock = blocks.map((block, index) => {
    const user = block.kind === 'single' && block.entry.kind === 'user' ? block.entry : null
    if (user || !turns.length) {
      turns.push({ start: user ? Date.parse(user.at) || 0 : 0, end: index, files: [], seenKeys: new Set() })
    }
    const turn = turns[turns.length - 1]
    turn.end = index
    return turn
  })
  const revTurns = [...turns].reverse()
  const addToTurn = (turn: (typeof turns)[number] | undefined, file: ChatArtifact) => {
    if (!turn) return
    const ctx =
      project && (!file.projectId || file.projectId === project.id)
        ? project
        : file.projectId
          ? { id: file.projectId }
          : null
    const key = canonicalFileKey(file.target || file.relPath, ctx)
    if (key) {
      if (turn.seenKeys.has(key)) return
      turn.seenKeys.add(key)
    }
    turn.files.unshift(file)
  }
  for (const file of artifacts) {
    const latest = revTurns.find((turn) => turn.start <= file.updatedAt)
    addToTurn(latest, file)
    if (latest && file.createdAt < latest.start) {
      addToTurn(
        revTurns.find((turn) => turn.start <= file.createdAt),
        file,
      )
    }
  }
  return byBlock.map(({ start, end, files }) => ({ start, end, files }))
}

/** A published file can be named by a relative path, an absolute link or its preview target.
 * Always open it through the target authorized for this device. */
export function publishedFile(
  ref: string,
  files: readonly ChatArtifact[],
  project: { id: string; path?: string | null; worktreePath?: string | null; caseInsensitive?: boolean } | null,
  sessionId: string,
) {
  if (!files.length) return undefined
  const effectiveProject = project
    ? {
        id: project.id,
        path: project.worktreePath || project.path,
        worktreePath: project.worktreePath,
        caseInsensitive: project.caseInsensitive,
      }
    : null
  const key = (path: string) => {
    const resolved = resolveChatFileTarget(path, effectiveProject, sessionId)
    const raw = resolved.mode === 'preview' ? resolved.target : `project-files/${resolved.projectId}/${resolved.relPath}`
    return canonicalFileKey(raw, project)
  }
  const targetKey = key(ref)
  return files.find(
    (file) =>
      targetKey === canonicalFileKey(file.target, project) ||
      ((file.projectId ?? null) === (project?.id ?? null) && targetKey === key(file.relPath)),
  )
}

/**
 * Collects all deduplicated images belonging to a session in chronological order
 * (user image attachments, inline reply images, and published image artifacts)
 * so the right-side Infinite Canvas supports seamless Prev / Next browsing.
 */
export function collectSessionImages(
  session: Pick<AcpSessionDetail, 'id' | 'entries' | 'projectId' | 'projectPath' | 'worktreePath'>,
  artifacts: readonly ChatArtifact[],
): SessionCanvasImageItem[] {
  const project = session.projectId
    ? { id: session.projectId, path: session.projectPath, worktreePath: session.worktreePath ?? null }
    : null
  const effectiveProject = project
    ? { id: project.id, path: project.worktreePath || project.path, worktreePath: project.worktreePath }
    : null
  const seen = new Set<string>()
  const out: SessionCanvasImageItem[] = []

  const add = (target: string, name: string) => {
    if (!target) return
    const key = canonicalFileKey(target, project)
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ target, name: name || target.split('/').pop() || target })
  }

  for (const entry of session.entries || []) {
    if (entry.kind === 'user' && Array.isArray(entry.attachments)) {
      for (const att of entry.attachments) {
        const t = attachmentTarget(att)
        if (t && isImageFile(att.name)) add(t, att.name)
      }
    } else if (entry.kind === 'assistant' && entry.text) {
      for (const ref of extractPreviewableFilesFromText(entry.text)) {
        const pub = publishedFile(ref, artifacts, project, session.id)
        if (pub && (pub.kind === 'image' || pub.kind === 'svg')) {
          add(pub.target, pub.title || pub.relPath.split('/').pop() || ref)
          continue
        }
        const resolved = resolveChatFileTarget(ref, effectiveProject, session.id)
        const target = resolved.mode === 'project' ? `project-files/${resolved.projectId}/${resolved.relPath}` : resolved.target
        const name = target.split('/').pop() || ref
        if (isImageFile(name)) add(target, name)
      }
    }
  }

  for (const art of artifacts) {
    if (art.kind === 'image' || art.kind === 'svg') {
      add(art.target, art.title || art.relPath.split('/').pop() || art.target)
    }
  }

  return out
}
