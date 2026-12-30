import { ProjectAccessNotice } from './ProjectAccessNotice'
import { branchChangeEvent, notifyProjectChange } from '../lib/execution'
import { ProjectGitActionsFooter } from '../features/projects/ProjectGitActionsFooter'
import {
  useProjectGitActions,
  type GitChangedFile,
  type GitStatusResp,
  type WorktreeRemovedContext,
} from '../features/projects/useProjectGitActions'
import { WorktreeBanner } from '../features/projects/WorktreeBanner'
import {
  ArrowLeft,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  GitCompare,
  GitPullRequest,
  Loader2,
  Minus,
  Plus,
  Search,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConfirmRequest } from './ConfirmModal'
import { workspaceRpc, type ExecutionProject } from '../lib/execution'
import { copyText, isMacDesktop } from '../lib/api'
import { rendersInPreview } from '../lib/file-preview-utils'
import { useDesktopI18n } from '../lib/i18n'

interface ProjectFileEntry {
  name: string
  relPath: string
  isDir: boolean
  size: number
}

interface ProjectFileContent {
  projectId: string
  relPath: string
  name: string
  size: number
  binary: boolean
  text: string
  truncated: boolean
}

interface Props {
  /** Projects on this host (the side panel loads remote lists). */
  projects: ExecutionProject[]
  hostId: string
  mode: 'files' | 'changes'
  /** Always the project of the session on the left; the inspector never picks its own. */
  activeProjectId: string | null
  /** The tree is shared by the project; the open file and diff belong to the conversation. */
  sessionId?: string | null
  worktreePath?: string | null
  worktreeBranch?: string | null
  worktreeRemoved?: boolean
  openFileRequest?: { projectId?: string | null; sessionId?: string | null; relPath: string; seq: number } | null
  onPreviewFile?: (relPath: string) => void
  onGitChangedCount?: (count: number) => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onWorktreeRemoved?: (ctx: WorktreeRemovedContext) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function isFolderAccessError(err: unknown) {
  return err instanceof Error && (['EACCES', 'EPERM', 'PROJECT_ACCESS'].includes(String((err as { code?: string }).code))
    || /operation not permitted|permission denied|文件夹读取权限/i.test(err.message))
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// Where each conversation left the inspector. Survives project switches, which remount the pane.
const MAX_VIEWS = 60
const savedViews = new Map<string, { file: string; diff: string; staged: boolean }>()
let lastHandledOpenSeq = 0

export const ProjectInspectorPane = memo(function ProjectInspectorPane({
  projects,
  hostId,
  mode,
  activeProjectId,
  sessionId = null,
  worktreePath = null,
  worktreeBranch = null,
  worktreeRemoved = false,
  openFileRequest = null,
  onPreviewFile,
  onGitChangedCount,
  onRequestConfirm,
  onWorktreeRemoved,
  onToast,
}: Props) {
  const { t } = useDesktopI18n()
  const [branchRevision, setBranchRevision] = useState(0)
  const pickedId = activeProjectId || ''
  const activeProjObj = projects.find((p) => p.id === pickedId)
  const deniedFolder = hostId === 'local' ? activeProjObj?.deniedFolder : undefined
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [accessDenied, setAccessDenied] = useState(false)
  const [slow, setSlow] = useState(false)
  const fileGeneration = useRef(0)
  const macProject = hostId === 'local' && isMacDesktop()

  // Nested expandable file tree state (dirRelPath -> children)
  const [childrenByDir, setChildrenByDir] = useState<Record<string, ProjectFileEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set())
  const expandedDirsRef = useRef(expandedDirs)
  expandedDirsRef.current = expandedDirs
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set())
  const [openFile, setOpenFile] = useState<ProjectFileContent | null>(null)
  const [openFileError, setOpenFileError] = useState<string | null>(null)
  const [treeFilter, setTreeFilter] = useState('')
  const readFileSeqRef = useRef(0)

  // Git status & diff state
  const [gitStatus, setGitStatus] = useState<GitStatusResp | null>(null)
  const gitStatusRef = useRef(gitStatus)
  gitStatusRef.current = gitStatus
  const [selectedDiffPath, setSelectedDiffPath] = useState<string>('')
  const [diffStaged, setDiffStaged] = useState(false)
  const [diffText, setDiffText] = useState('')
  const [diffTruncated, setDiffTruncated] = useState(false)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [gitError, setGitError] = useState('')
  const [diffError, setDiffError] = useState('')
  const gitRequest = useRef(0)
  const contextKey = `${hostId}:${pickedId}:${worktreePath ?? ''}`
  useEffect(() => {
    setDiffText('')
    setDiffError('')
  }, [contextKey])
  useEffect(() => {
    if (!loading) { setSlow(false); return }
    const timer = window.setTimeout(() => setSlow(true), 2800)
    return () => window.clearTimeout(timer)
  }, [loading])

  useEffect(() => {
    const event = branchChangeEvent(hostId, pickedId)
    const update = () => setBranchRevision((n) => n + 1)
    window.addEventListener(event, update)
    return () => window.removeEventListener(event, update)
  }, [hostId, pickedId])

  const fetchDirEntries = useCallback(async (pid: string, dir: string, silent = false) => {
    if (!pid) return
    const generation = fileGeneration.current
    if (!silent) setLoadingDirs((prev) => new Set(prev).add(dir))
    if (dir === '' && !silent) {
      setLoading(true)
      setLoadFailed(false)
    }
    try {
      const res = await workspaceRpc<{ relDir: string; entries: ProjectFileEntry[] }>(hostId, 'projects.files', {
        projectId: pid,
        relDir: dir,
        ...(worktreePath ? { worktreePath } : {}),
      })
      if (generation === fileGeneration.current) setChildrenByDir((prev) => ({ ...prev, [dir]: res.entries || [] }))
    } catch (err) {
      if (generation !== fileGeneration.current) return
      if (dir === '') {
        setLoadFailed(true)
        setAccessDenied(isFolderAccessError(err))
      }
      else onToast?.('error', t('读取目录失败', 'Failed to list files'), err instanceof Error ? err.message : String(err))
    } finally {
      if (generation === fileGeneration.current) {
        setLoadingDirs((prev) => {
          const next = new Set(prev)
          next.delete(dir)
          return next
        })
        if (dir === '') setLoading(false)
      }
    }
  }, [hostId, onToast, t, worktreePath])

  // The file this conversation has open, set as soon as it starts loading.
  const wantedFileRef = useRef('')
  const closeFile = () => { wantedFileRef.current = ''; setOpenFile(null) }
  const loadFileContent = useCallback(async (pid: string, relPath: string, quiet = false) => {
    const reqSeq = ++readFileSeqRef.current
    wantedFileRef.current = relPath
    setLoading(true)
    setOpenFileError(null)
    try {
      const res = await workspaceRpc<ProjectFileContent>(hostId, 'projects.readFile', {
        projectId: pid,
        relPath,
        ...(worktreePath ? { worktreePath } : {}),
      })
      if (reqSeq !== readFileSeqRef.current) return
      // Images, PDFs, office files…: nothing to show as source, so render them instead.
      if (res.binary && onPreviewFile) {
        closeFile()
        onPreviewFile(`project-files/${pid}/${res.relPath}`)
      } else setOpenFile(res)
    } catch (err) {
      if (reqSeq === readFileSeqRef.current) {
        wantedFileRef.current = ''
        if (quiet) return
        const msg = err instanceof Error ? err.message : String(err)
        setOpenFileError(`${relPath}: ${msg}`)
        onToast?.('error', t('读取文件失败', 'Failed to read file'), msg)
      }
    } finally {
      if (reqSeq === readFileSeqRef.current) setLoading(false)
    }
  }, [hostId, onPreviewFile, onToast, t, worktreePath])

  const diffViewRef = useRef({ diff: '', staged: false })
  diffViewRef.current = { diff: selectedDiffPath, staged: diffStaged }
  const loadFileRef = useRef(loadFileContent)
  loadFileRef.current = loadFileContent
  const viewKey = `${hostId}:${pickedId}:${worktreePath ?? ''}:${sessionId ?? 'new'}`
  useEffect(() => {
    const saved = savedViews.get(viewKey)
    readFileSeqRef.current++
    setLoading(false)
    closeFile()
    setOpenFileError(null)
    setSelectedDiffPath(saved?.diff || gitStatusRef.current?.changedFiles[0]?.path || '')
    setDiffStaged(saved?.staged ?? false)
    if (saved?.file) void loadFileRef.current(pickedId, saved.file, true)
    return () => {
      savedViews.delete(viewKey)
      savedViews.set(viewKey, { file: wantedFileRef.current, ...diffViewRef.current })
      if (savedViews.size > MAX_VIEWS) savedViews.delete(savedViews.keys().next().value!)
    }
  }, [viewKey, pickedId])

  // Open a specific project file when clicked from chat (TurnFilesCard or inline links)
  useEffect(() => {
    if (!openFileRequest || !openFileRequest.relPath) return
    if (openFileRequest.seq <= lastHandledOpenSeq || (openFileRequest.sessionId ?? null) !== sessionId) return
    // Files from another project can't open here: the panel follows the session's project.
    if (!pickedId || (openFileRequest.projectId && openFileRequest.projectId !== pickedId)) return
    lastHandledOpenSeq = openFileRequest.seq
    void loadFileContent(pickedId, openFileRequest.relPath)
  }, [openFileRequest, pickedId, sessionId, loadFileContent])

  useEffect(() => {
    if (mode !== 'changes' || !pickedId || !selectedDiffPath || gitStatus?.projectId !== pickedId) return
    let live = true
    setLoadingDiff(true)
    setDiffText('')
    setDiffError('')
    void workspaceRpc<{ diff: string; truncated: boolean }>(hostId, 'projects.gitDiff', {
      projectId: pickedId,
      relPath: selectedDiffPath,
      staged: diffStaged,
      ...(worktreePath ? { worktreePath } : {}),
    }).then((res) => {
      if (!live) return
      setDiffText(res.diff)
      setDiffTruncated(res.truncated)
    }).catch(() => {
      if (live) setDiffError(t('无法读取差异，请刷新后重试。', 'Unable to load this diff. Refresh to retry.'))
    }).finally(() => { if (live) setLoadingDiff(false) })
    return () => { live = false }
  }, [mode, pickedId, hostId, worktreePath, selectedDiffPath, diffStaged, gitStatus, t])

  const loadGit = useCallback(async (pid: string, withDiff = true, silent = false) => {
    if (!pid) return
    const seq = ++gitRequest.current
    if (withDiff && !silent) setLoading(true)
    try {
      const st = await workspaceRpc<GitStatusResp>(hostId, 'projects.gitStatus', {
        projectId: pid,
        ...(worktreePath ? { worktreePath } : {}),
      })
      if (seq !== gitRequest.current) return
      setGitError('')
      setGitStatus(st)
      onGitChangedCount?.(st.totalChangedCount ?? st.changedFiles?.length ?? 0)
      if (withDiff) {
        const firstPath = st.changedFiles[0]?.path || ''
        setSelectedDiffPath((cur) => (cur && st.changedFiles.some((f) => f.path === cur) ? cur : firstPath))
      }
    } catch (err) {
      if (seq !== gitRequest.current) return
      if (withDiff) setAccessDenied(isFolderAccessError(err))
      setGitError(t('无法读取 Git 状态，请刷新后重试。', 'Unable to load Git status. Refresh to retry.'))
      setGitStatus(null)
      onGitChangedCount?.(0)
    } finally {
      if (withDiff && !silent && seq === gitRequest.current) setLoading(false)
    }
  }, [hostId, onGitChangedCount, t, worktreePath])

  const {
    commitMessage,
    setCommitMessage,
    gitActionBusy,
    gitWriteDisabled,
    prFormOpen,
    setPrFormOpen,
    prTitle,
    setPrTitle,
    prBody,
    setPrBody,
    handleStageToggle,
    handleCommit,
    handlePush,
    handleCreatePr,
    handleRemoveWorktree,
  } = useProjectGitActions({
    hostId,
    pickedId,
    sessionId,
    worktreePath,
    worktreeBranch,
    worktreeRemoved,
    gitStatus,
    loading,
    onGitStatusChange: setGitStatus,
    onGitChangedCount,
    onReloadGit: loadGit,
    onRequestConfirm,
    onWorktreeRemoved,
    onToast,
  })

  // Same project + worktree re-announced (project list refresh, branch change, tab switch):
  // keep what is on screen and refresh it quietly instead of blanking the tree.
  const loadedContextRef = useRef('')
  useEffect(() => {
    if (!pickedId || !activeProjObj) return
    const sameContext = loadedContextRef.current === contextKey
    loadedContextRef.current = contextKey
    if (!sameContext) {
      if (!openFileRequest || (openFileRequest.projectId && openFileRequest.projectId !== pickedId)) {
        setOpenFile(null)
        setOpenFileError(null)
      }
      setGitStatus(null)
      setGitError('')
      setLoadingDirs(new Set())
      setAccessDenied(false)
      setLoadFailed(false)
      setChildrenByDir({})
      setExpandedDirs(new Set())
    }
    if (deniedFolder || worktreeRemoved) {
      setLoading(false)
      onGitChangedCount?.(0)
      return
    }
    if (mode === 'files') {
      void fetchDirEntries(pickedId, '', sameContext)
      if (sameContext) for (const dir of expandedDirsRef.current) void fetchDirEntries(pickedId, dir, true)
    }
    void loadGit(pickedId, mode === 'changes', sameContext && gitStatusRef.current?.projectId === pickedId)
    return () => { gitRequest.current++; fileGeneration.current++ }
  }, [pickedId, activeProjObj?.id, contextKey, deniedFolder, worktreeRemoved, branchRevision, mode, loadGit, fetchDirEntries, onGitChangedCount])

  const retry = () => notifyProjectChange(hostId, pickedId)
  const accessHint = macProject && loading
    ? t('正在等待读取结果。如果 macOS 询问，请允许一次。无需反复刷新。', 'Waiting for the folder. If macOS asks, allow access once. No need to refresh.')
    : deniedFolder || (macProject && accessDenied)
    ? <ProjectAccessNotice folder={deniedFolder} />
    : t('请检查执行设备上的项目路径和读取权限。', 'Check the project path and read permissions on the host.')
  const retryAccess = (
    <div className="mt-2 space-y-3 leading-relaxed">
      <p>{accessHint}</p>
      {!loading && <div className="flex flex-wrap justify-center gap-2">
        <button type="button" className="hs-btn-surface px-3 py-1" onClick={retry}>
          {t('重新读取项目', 'Reload project')}
        </button>
      </div>}
    </div>
  )
  const changedFileMap = useMemo(() => {
    const map = new Map<string, GitChangedFile>()
    for (const f of gitStatus?.changedFiles ?? []) {
      map.set(f.path.replace(/\\/g, '/'), f)
    }
    return map
  }, [gitStatus?.changedFiles])

  const rootEntries = childrenByDir[''] ?? []
  const loadedCounts = useMemo(() => {
    let files = 0
    let dirs = 0
    for (const list of Object.values(childrenByDir)) {
      for (const item of list) {
        if (item.isDir) dirs++
        else files++
      }
    }
    return { files, dirs }
  }, [childrenByDir])

  const toggleDir = (relPath: string) => {
    const isExp = expandedDirs.has(relPath)
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (isExp) next.delete(relPath)
      else next.add(relPath)
      return next
    })
    if (!isExp && !childrenByDir[relPath]) {
      void fetchDirEntries(pickedId, relPath)
    }
  }

  const renderTreeEntries = (list: ProjectFileEntry[], depth: number) => {
    const q = treeFilter.trim().toLowerCase()
    const filtered = q
      ? list.filter((entry) => entry.isDir || entry.name.toLowerCase().includes(q) || entry.relPath.toLowerCase().includes(q))
      : list
    return filtered.map((entry) => {
      const isExp = entry.isDir && expandedDirs.has(entry.relPath)
      const isDirLoading = entry.isDir && loadingDirs.has(entry.relPath)
      const gitChange = !entry.isDir ? changedFileMap.get(entry.relPath) : undefined
      const canPreview =
        !entry.isDir &&
        Boolean(onPreviewFile) &&
        rendersInPreview(entry.relPath)
      return (
        <div key={entry.relPath}>
          <div
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            data-quotable-file={!entry.isDir ? entry.relPath : undefined}
            data-quotable-label={!entry.isDir ? entry.name : undefined}
            data-quotable-kind={!entry.isDir ? 'file' : undefined}
            className="group flex h-[28px] w-full items-center justify-between gap-1.5 pr-2.5 text-[12.2px] transition hover:bg-[var(--bg-hover)]"
          >
            <button
              type="button"
              onClick={() =>
                entry.isDir
                  ? toggleDir(entry.relPath)
                  : void loadFileContent(pickedId, entry.relPath)
              }
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {entry.isDir ? (
                <>
                  {isDirLoading ? (
                    <Loader2 size={11.5} className="shrink-0 animate-spin" style={{ color: 'var(--text-tertiary)' }} />
                  ) : isExp ? (
                    <ChevronDown size={12} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                  ) : (
                    <ChevronRight size={12} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                  )}
                  {isExp ? (
                    <FolderOpen size={13.5} className="shrink-0" style={{ color: 'var(--accent)' }} />
                  ) : (
                    <Folder size={13.5} className="shrink-0" style={{ color: 'var(--accent)' }} />
                  )}
                </>
              ) : (
                <>
                  <span className="w-[12px] shrink-0" />
                  <FileCode2 size={13.5} className="shrink-0" style={{ color: gitChange ? 'var(--warning)' : 'var(--text-tertiary)' }} />
                </>
              )}
              <span
                className="truncate font-mono-code text-[11.8px]"
                style={{
                  color: gitChange
                    ? gitChange.untracked
                      ? 'var(--success)'
                      : 'var(--warning)'
                    : 'var(--text-primary)',
                }}
              >
                {entry.name}
              </span>
            </button>

            <span className="flex shrink-0 items-center gap-1.5">
              {canPreview && onPreviewFile && (
                <button
                  type="button"
                  onClick={() => onPreviewFile(`project-files/${pickedId}/${entry.relPath}`)}
                  title={t('在预览栏直接渲染查看', 'Render in Preview tab')}
                  className="rounded px-1.5 py-0.2 text-[10px] font-semibold transition hover:brightness-95"
                  style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                >
                  {t('预览', 'View')}
                </button>
              )}
              {gitChange && (
                <span
                  className="font-mono-code rounded px-1 py-0.2 text-[9.5px] font-semibold"
                  style={{
                    background: gitChange.untracked ? 'var(--success-tint)' : 'var(--warning-tint)',
                    color: gitChange.untracked ? 'var(--success)' : 'var(--warning)',
                  }}
                >
                  {gitChange.untracked ? 'U' : gitChange.code}
                </span>
              )}
              {!entry.isDir && (
                <span className="tabular text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                  {formatSize(entry.size)}
                </span>
              )}
            </span>
          </div>
          {isExp && childrenByDir[entry.relPath] && (
            <div>{renderTreeEntries(childrenByDir[entry.relPath], depth + 1)}</div>
          )}
        </div>
      )
    })
  }

  if (!pickedId) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <Folder size={26} style={{ color: 'var(--text-disabled)' }} />
        <div className="mt-2.5 text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
          {t('这个会话还没有项目文件夹', 'This session has no project folder')}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {/* MODE 1: Nested Expandable File Tree & Source Viewer */}
      {deniedFolder && <div role="status" className="px-4 py-8 text-center text-[12px] text-[var(--text-secondary)]">
        <Folder size={22} className="mx-auto mb-2 text-[var(--text-tertiary)]" />
        <strong>{t('项目需要文件夹权限', 'Folder access required')}</strong>
        {retryAccess}
      </div>}
      {!deniedFolder && mode === 'files' && (
        openFile ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-[12px]" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}>
              <button
                type="button"
                onClick={closeFile}
                className="flex min-w-0 items-center gap-1.5 font-medium hover:underline"
                style={{ color: 'var(--text-primary)' }}
              >
                <ArrowLeft size={13} className="shrink-0" />
                <span className="truncate font-mono-code text-[11.5px]">{openFile.relPath}</span>
              </button>
              <div className="flex shrink-0 items-center gap-1.5">
                {onPreviewFile && rendersInPreview(openFile.relPath) && (
                  <button
                    type="button"
                    onClick={() => onPreviewFile(`project-files/${pickedId}/${openFile.relPath}`)}
                    className="inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] font-semibold transition hover:brightness-95"
                    style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                  >
                    <Eye size={11.5} />
                    <span>{t('渲染预览', 'Preview')}</span>
                  </button>
                )}
                <span className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {formatSize(openFile.size)}
                </span>
                {!openFile.binary && (
                  <button
                    type="button"
                    onClick={() => void copyText(openFile.text, t('已复制源码', 'Copied source'), onToast ?? (() => {}))}
                    className="hs-icon-btn !h-6.5 !w-6.5"
                    title={t('复制', 'Copy')}
                  >
                    <Copy size={12} />
                  </button>
                )}
              </div>
            </div>
            {openFile.binary ? (
              <div className="flex flex-1 items-center justify-center p-6 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('二进制文件，无法以纯文本预览', 'Binary file — cannot display as plain text')}
              </div>
            ) : (
              <pre
                data-quotable-source={openFile.relPath}
                data-quotable-kind="code"
                data-quotable-path={openFile.relPath}
                className="font-mono-code flex-1 overflow-auto whitespace-pre p-3.5 text-[11.5px] leading-relaxed"
                style={{ background: 'var(--bg-code-block)', color: 'var(--text-primary)' }}
              >
                {openFile.text}
                {openFile.truncated ? '\n\n... [file truncated at 512 KB]' : ''}
              </pre>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {openFileError && (
              <div
                role="alert"
                className="mx-2.5 mt-2 flex items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1.5 text-[11.5px]"
                style={{ background: 'var(--danger-soft)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}
              >
                <span className="min-w-0 flex-1 truncate">{openFileError}</span>
                <button type="button" onClick={() => setOpenFileError(null)} className="shrink-0 underline">
                  {t('关闭', 'Dismiss')}
                </button>
              </div>
            )}
            {rootEntries.length > 0 && (
              <div className="shrink-0 px-2.5 pt-2 pb-1">
                <div
                  className="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-[11.5px]"
                  style={{ background: 'var(--bg-subtle)' }}
                >
                  <Search size={12} style={{ color: 'var(--text-tertiary)' }} />
                  <input
                    value={treeFilter}
                    onChange={(e) => setTreeFilter(e.target.value)}
                    placeholder={t('筛选当前目录文件…', 'Filter files…')}
                    className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  {treeFilter && (
                    <button
                      type="button"
                      onClick={() => setTreeFilter('')}
                      className="text-[10.5px] hover:underline"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      {t('清空', 'Clear')}
                    </button>
                  )}
                  {!treeFilter && !loading && (
                    <span className="tabular shrink-0 text-[10.5px]" style={{ color: 'var(--text-disabled)' }}>
                      {t(`${loadedCounts.dirs} 目录 · ${loadedCounts.files} 文件`, `${loadedCounts.dirs} dirs · ${loadedCounts.files} files`)}
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {rootEntries.length === 0 ? (
                <div className="px-4 py-8 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  {!pickedId ? t('选择项目', 'Choose project') : loading || (!loadFailed && !childrenByDir['']) ? t('加载文件树…', 'Loading file tree…')
                    : loadFailed ? t('无法读取项目文件夹', 'Unable to read the project folder') : t('空目录', 'Empty directory')}
                  {pickedId && (loadFailed || (loading && slow)) && retryAccess}
                </div>
              ) : (
                renderTreeEntries(rootEntries, 0)
              )}
            </div>
          </div>
        )
      )}

      {/* MODE 2: Git Changes & Unified Diff Viewer */}
      {!deniedFolder && mode === 'changes' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!gitStatus?.isGit ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
              <GitCompare size={24} className="mb-2 opacity-50" />
              <span>{loading ? t('正在读取 Git 状态…', 'Reading Git status…') : gitError || t('当前项目目录不是 Git 仓库', 'Selected folder is not a Git repository')}</span>
              {(gitError || (loading && slow)) && retryAccess}
            </div>
          ) : (
            <>
              {worktreePath && (
                <WorktreeBanner
                  branch={gitStatus.branch || worktreeBranch}
                  removed={worktreeRemoved}
                  busy={gitActionBusy !== null}
                  onRemove={handleRemoveWorktree}
                />
              )}

              <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11.5px]" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}>
                <div className="flex items-center gap-1.5">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('Diff 视图', 'Diff View')}
                  </span>
                  {gitStatus.truncated && (
                    <span className="text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                      {t(
                        `前 ${gitStatus.changedFiles.length}/${gitStatus.totalChangedCount ?? '?'}`,
                        `${gitStatus.changedFiles.length}/${gitStatus.totalChangedCount ?? '?'}`,
                      )}
                    </span>
                  )}
                  {gitStatus.changedFiles.length > 0 && (
                    <>
                      <button
                        type="button"
                        disabled={gitWriteDisabled}
                        onClick={() => void handleStageToggle([], true, true)}
                        className="rounded border px-1.5 py-0.2 text-[10px] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                        title={t('暂存全部改动', 'Stage all changes')}
                      >
                        {t('全暂存', 'Stage all')}
                      </button>
                      <button
                        type="button"
                        disabled={gitWriteDisabled}
                        onClick={() => void handleStageToggle([], false, true)}
                        className="rounded border px-1.5 py-0.2 text-[10px] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                        title={t('取消全部暂存', 'Unstage all changes')}
                      >
                        {t('取消暂存', 'Unstage')}
                      </button>
                    </>
                  )}
                </div>
                <div className="hs-seg inline-flex">
                  <button
                    type="button"
                    onClick={() => setDiffStaged(false)}
                    className={`hs-seg-btn !px-2 !py-0.5 !text-[10.5px] ${!diffStaged ? 'hs-seg-btn-active' : ''}`}
                  >
                    {t('工作区', 'Working')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiffStaged(true)}
                    className={`hs-seg-btn !px-2 !py-0.5 !text-[10.5px] ${diffStaged ? 'hs-seg-btn-active' : ''}`}
                  >
                    {t('已暂存', 'Staged')}
                  </button>
                </div>
              </div>

              {gitStatus.changedFiles.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  <span>{t('工作区干净，没有未提交的改动', 'Working tree clean — no changes')}</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={gitWriteDisabled}
                      onClick={handlePush}
                      className="inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[11.5px] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
                    >
                      <ArrowUpFromLine size={11.5} />
                      <span>{t('推送分支', 'Push')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={gitWriteDisabled}
                      onClick={() => setPrFormOpen((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[11.5px] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
                    >
                      <GitPullRequest size={11.5} />
                      <span>{t('创建 PR', 'Create PR')}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <div className="max-h-[34%] shrink-0 overflow-y-auto border-b divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                    {gitStatus.changedFiles.map((f) => {
                      const active = selectedDiffPath === f.path
                      return (
                        <div
                          key={f.path}
                          className="flex w-full items-center justify-between gap-1.5 px-3 py-1.5 text-[11.5px] transition hover:bg-[var(--bg-hover)]"
                          style={{ background: active ? 'var(--bg-selected)' : undefined }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDiffPath(f.path)
                              if (!f.unstaged || !f.staged) setDiffStaged(f.staged)
                            }}
                            className="min-w-0 flex-1 truncate text-left font-mono-code"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {f.displayPath || f.path}
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            {f.staged && (
                              <span
                                className="rounded px-1 text-[9.5px] font-semibold"
                                style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                              >
                                S
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={gitWriteDisabled}
                              onClick={() =>
                                void handleStageToggle(
                                  f.oldPath ? [f.path, f.oldPath] : [f.path],
                                  !f.staged,
                                )
                              }
                              title={f.staged ? t('取消暂存此文件', 'Unstage file') : t('暂存此文件', 'Stage file')}
                              className="flex h-5 w-5 items-center justify-center rounded border transition hover:bg-[var(--bg-card)] disabled:opacity-40"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                            >
                              {f.staged ? <Minus size={10.5} /> : <Plus size={10.5} />}
                            </button>
                            <span
                              className="font-mono-code shrink-0 rounded px-1.5 py-0.2 text-[10px] font-semibold"
                              style={{
                                background: f.untracked ? 'var(--success-tint)' : f.code.includes('D') ? 'var(--danger-tint)' : 'var(--warning-tint)',
                                color: f.untracked ? 'var(--success)' : f.code.includes('D') ? 'var(--danger)' : 'var(--warning)',
                              }}
                            >
                              {f.untracked ? 'NEW' : f.code}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  <div
                    data-quotable-source={selectedDiffPath ? `Diff · ${selectedDiffPath}` : 'Git Diff'}
                    data-quotable-kind="diff"
                    data-quotable-path={selectedDiffPath || ''}
                    className="flex-1 overflow-auto p-2.5 font-mono-code text-[11px] leading-[1.55]"
                    style={{ background: 'var(--bg-code-block)' }}
                  >
                    {loadingDiff ? (
                      <div className="flex items-center gap-2 p-3" style={{ color: 'var(--text-tertiary)' }}>
                        <Loader2 size={13} className="animate-spin" />
                        <span>{t('加载 Diff…', 'Loading diff…')}</span>
                      </div>
                    ) : !diffText.trim() ? (
                      <div className="p-3" style={{ color: 'var(--text-tertiary)' }}>
                        {diffError || t('当前过滤视图下无差异（可切换「工作区 / 已暂存」）', 'No diff in this view — switch Working / Staged')}
                      </div>
                    ) : (
                      <div>
                        {diffText.split('\n').map((line, idx) => {
                          const isAdd = line.startsWith('+') && !line.startsWith('+++')
                          const isDel = line.startsWith('-') && !line.startsWith('---')
                          const isHunk = line.startsWith('@@')
                          return (
                            <div
                              key={idx}
                              className="whitespace-pre px-1.5"
                              style={{
                                background: isAdd
                                  ? 'rgba(16, 185, 129, 0.14)'
                                  : isDel
                                    ? 'rgba(239, 68, 68, 0.14)'
                                    : isHunk
                                      ? 'rgba(59, 130, 246, 0.12)'
                                      : undefined,
                                color: isAdd
                                  ? '#10b981'
                                  : isDel
                                    ? '#ef4444'
                                    : isHunk
                                      ? 'var(--accent)'
                                      : 'var(--text-primary)',
                              }}
                            >
                              {line || ' '}
                            </div>
                          )
                        })}
                        {diffTruncated && (
                          <div className="mt-2 px-1.5 text-[10.5px]" style={{ color: 'var(--warning)' }}>
                            {t('Diff 内容较长，已截断至前 256 KB', 'Diff truncated at 256 KB')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <ProjectGitActionsFooter
                hasChanges={gitStatus.changedFiles.length > 0}
                disabled={gitWriteDisabled}
                commitMessage={commitMessage}
                prFormOpen={prFormOpen}
                prTitle={prTitle}
                prBody={prBody}
                onChangeCommitMessage={setCommitMessage}
                onCommit={handleCommit}
                onPush={handlePush}
                onTogglePrForm={() => setPrFormOpen((v) => !v)}
                onChangePrTitle={setPrTitle}
                onChangePrBody={setPrBody}
                onSubmitPr={handleCreatePr}
              />
            </>
          )}
        </div>
      )}
    </div>
  )
})
