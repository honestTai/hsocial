import { rpc } from './api'
import { workspaceRpc } from './execution'
import { attachmentTargetId, isAgentFileTarget } from './file-preview-utils'

export interface PreviewReadContext {
  sessionId?: string | null
  worktreePath?: string | null
  projectId?: string | null
}

/** Use the same device, file permissions, worktree context and transfer inbox for inline and full previews. */
export function readPreview<T>(
  target: string,
  hostId: string,
  signal: AbortSignal,
  forceRefresh = false,
  context?: PreviewReadContext,
) {
  const attachment = attachmentTargetId(target)
  if (attachment) {
    return workspaceRpc<T>(
      hostId,
      'transfers.preview',
      {
        id: attachment,
        stream: hostId === 'local',
        ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
      },
      signal,
    )
  }
  const scoped = {
    ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
    ...(context?.worktreePath ? { worktreePath: context.worktreePath } : {}),
    ...(context?.projectId ? { projectId: context.projectId } : {}),
  }
  if (isAgentFileTarget(target)) {
    return workspaceRpc<T>(hostId, 'files.readAgent', { target, stream: hostId === 'local', ...scoped }, signal)
  }
  return hostId === 'local'
    ? rpc<T>('files.read', { target, forceRefresh, stream: true, ...scoped }, signal)
    : rpc<T>('peers.fileRead', { hostId, target, forceRefresh, ...scoped }, signal)
}
