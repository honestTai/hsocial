export function pathKey(path: string): string
export function classifyPreviewExtension(name: string): { ext: string, kind: string, mime: string } | null
export type Project = { id: string, path: string, name: string, shareExports?: boolean, worktree?: boolean }
export type FileItem = {
  id: string, name: string, relPath: string, realPath: string, ext: string, kind: string, mime: string,
  size: number, mtimeMs: number, updatedAt: string, projectId?: string, projectName?: string, revealOnly?: boolean
}
export type MediaUrl = (item: FileItem, stat: import('node:fs').Stats) => Promise<string> | string
type ListOptions = { projects?: Project[], scope?: string | null, forceRefresh?: boolean, root?: string }
export const REMOTE_PREVIEW_MAX: number
export function listPreviewableFiles(options?: ListOptions): Promise<FileItem[]>
export function uniquePreviewFiles(items: FileItem[]): FileItem[]
export function openFileInOs(item: FileItem, reveal?: boolean): Promise<{ok: boolean, name: string, relPath: string}>
export function resolvePreviewTarget(target: string, options?: ListOptions): Promise<{item: FileItem, candidates: FileItem[]}>
export function readItemPayload(item: FileItem, candidates?: {relPath: string}[], options?: {
  original?: boolean, stream?: boolean, mediaUrl?: MediaUrl, remote?: boolean, expectedHash?: string
}): Promise<{file: Omit<FileItem, 'realPath' | 'mtimeMs'>, encoding: string, text?: string, base64?: string}>
