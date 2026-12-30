import type { FileItem, MediaUrl, Project } from './file-preview.mjs'
import type { Manager, Session } from './sessions/worktrees.mjs'
import type { Session as Evidence } from './session-file-refs.mjs'

export type FileManager = Omit<Manager, 'getProjectSync'> & {
  projects: Project[]
  previewProjects(remote?: boolean): Project[]
  getProjectSync(id: string): Project | null
  resolveProjectFile(id: string, path: string, dir?: string): Promise<{
    project: Project, relPaths: string[], targetReal: string, lstatInfo: import('node:fs').Stats
  }>
}
export type FileSession = Session & Evidence
export type FileStore = {
  getSession(id: string): FileSession | null | undefined
  getSessionForFileAccess?(id: string): FileSession | null | undefined
  referencedAttachmentIds?(ids: Set<string>, options: {postedOnly: boolean}): Promise<Set<string>>
}
export type Scope = { sessionId?: string, worktreePath?: string, projectId?: string, remote?: boolean, download?: boolean }
export type Target = Scope & { target: string }
export type FileContext = Scope & { manager: FileManager, store: FileStore, _grant?: string, mediaUrl?: MediaUrl }
export type Resolution = { item: FileItem, candidates: {relPath: string}[], authorized?: () => boolean }

export type Source = { sourceDeviceId?: string, sourceGrantEpoch?: number, viaDeviceId?: string,
  permissionCeiling?: string, sourceLabel?: string, sessionId?: string }
export type TransferRequest = Scope & Source & {
  id?: string, confirmed?: boolean, stream?: boolean, offset?: number, data?: string, target?: string,
  purpose?: 'attachment' | 'inbox', recipientDeviceId?: string, name?: string, mime?: string,
  size?: number, sha256?: string, requestId?: string
}
export type TransferOptions = {
  validate?(id: string): { valid: boolean, grant: string, epoch: number } | undefined
  projects?(remote: boolean): Project[]
  scopedProjects?(request: Target): Promise<Project[]>
  sessionExport?(request: Target): Promise<Resolution>
  isSessionAttachment?(id: string, sessionId?: string): Promise<boolean>
  recipients?(): { deviceId: string, name: string }[]
  onChange?(event: { added: boolean, incoming: boolean, recipient: string | null }): void
}
export type TransferFile = {
  id: string, name: string, mime: string, size: number, sha256: string, createdAt?: string, sender?: string,
  purpose?: 'attachment' | 'inbox', owner: string, touched: number
}
export type Inbox = TransferFile & {
  recipient: string | null, epoch?: number, source: string, requestId: string, complete: boolean
}
export type Download = TransferFile & FileItem & { stamp: string, projectPath?: string, authorized?: () => boolean }
export type Relay = {
  transfers: import('./file-transfers.mjs').FileTransfers, source: Source, id: string, hostId: string, check(): void,
  callPeer(host: string, method: string, params: object, timeout: number): Promise<{
    id?: string, offset?: number, chunkBytes?: number, sha256?: string, size?: number
  }>
}
