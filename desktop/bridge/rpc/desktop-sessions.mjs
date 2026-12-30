import { randomUUID } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { HsocialError } from '../../../dist/core/errors.js'
import { writeFileAtomic } from '../../../dist/core/fsutil.js'
import { hsocialHome } from '../../../dist/core/paths.js'
import { sanitizeSessionForClient } from '../sessions/projection.mjs'
import { isScheduledSessionMeta } from '../sessions/text.mjs'
import { desktop } from './registry.mjs'

export const desktopSessionsRpc = {
  id: 'desktop-sessions',
  methods: {
    'acp.events': desktop('read', (params, { acpHost }) => {
      const sid = String(params.sessionId || '')
      const batch = acpHost.getSessionEventBatch({
        sessionId: sid,
        afterSeq: Number(params.afterSeq || 0),
        limit: Number(params.limit || 200),
      })
      return {
        sessionId: sid,
        ...batch,
      }
    }),
    'acp.delegateSession': desktop('write', async (params, { store: dashboardStore, acpHost }) => {
      const parentSessionId = String(params.parentSessionId || '').trim()
      const parent = parentSessionId ? dashboardStore.getSession(parentSessionId) : null
      if (!parent) throw new HsocialError('NOT_FOUND', '未找到父会话，无法委派子 Agent')
      const prompt = String(params.prompt || '').trim()
      if (!prompt) throw new HsocialError('INVALID_INPUT', '请输入要委派给子 Agent 的任务指令')
      const parentMode = parent.permissionMode || 'readonly'
      const requestedMode = params.permissionMode ? String(params.permissionMode) : parentMode
      const modeRank = { readonly: 0, confirm_writes: 1, full: 2 }
      const childMode =
        (modeRank[requestedMode] ?? 0) <= (modeRank[parentMode] ?? 0) ? requestedMode : parentMode
      const parentIsScheduled = isScheduledSessionMeta(parent)
      const child = await acpHost.createSession({
        useWorktree: params.useWorktree === true, worktreeBranch: params.worktreeBranch,
        title: String(params.title || '').trim() || prompt.slice(0, 42),
        agentId: String(params.agentId || parent.agentId || 'codex'),
        modelId: params.modelId !== undefined ? String(params.modelId) : '',
        effort: params.effort !== undefined ? params.effort : null,
        permissionMode: childMode,
        parentSessionId: parent.id,
        projectId: parent.projectId,
        mcpServerIds: parent.mcpServerIds,
        delegateRole: params.delegateRole ? String(params.delegateRole) : null,
        ...(parentIsScheduled
          ? {
              origin: 'schedule',
              scheduleId: parent.scheduleId || null,
              scheduleName: parent.scheduleName || null,
              scheduleRunId: parent.scheduleRunId || null,
            }
          : { origin: 'delegate' }),
      })
      try {
        const result = await acpHost.sendPrompt({
          sessionId: child.id,
          text: prompt,
          agentId: child.agentId,
          modelId: child.modelId,
          effort: child.effort,
          permissionMode: child.permissionMode,
        })
        if (result?.running !== true || result.cancelled || result.ok === false) {
          throw new HsocialError('ERROR', '子会话未能启动或已取消')
        }
      } catch (error) {
        const current = dashboardStore.getSession(child.id)
        if (current === child && !current.pinned && !current.queuedPrompts?.length && !acpHost.activeRuns?.has(child.id) &&
            (!current.entries?.length || (current.entries.length === 1 && current.entries[0].kind === 'error'))) {
          acpHost.deleteSession(child.id)
        }
        throw error
      }
      return {
        started: true,
        session: sanitizeSessionForClient(child),
        sessions: dashboardStore.listSessions(),
      }
    }),
    'acp.saveAttachment': desktop('write', async (params) => {
      const ALLOWED_MIMES = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/webp': 'webp',
        'image/gif': 'gif',
        'image/bmp': 'bmp',
      }
      const mime = String(params?.mime || 'image/png').toLowerCase().trim()
      const ext = ALLOWED_MIMES[mime]
      if (!ext) {
        throw new HsocialError('USAGE', '仅支持粘贴 PNG / JPG / WebP / GIF / BMP 格式图片')
      }
      const rawB64 = String(params?.base64 || '').replace(/^data:[^;]+;base64,/, '').trim()
      if (!rawB64) throw new HsocialError('USAGE', '图片内容为空')
      if (rawB64.length > 22 * 1024 * 1024) {
        throw new HsocialError('USAGE', '图片体积超出 15 MiB 上限')
      }
      const buf = Buffer.from(rawB64, 'base64')
      if (buf.length === 0 || buf.length > 15 * 1024 * 1024) {
        throw new HsocialError('USAGE', '图片体积无效或超出 15 MiB 上限')
      }
      const attachDir = join(hsocialHome(), 'attachments')
      await mkdir(attachDir, { recursive: true, mode: 0o700 })
      const st = await lstat(attachDir)
      if (st.isSymbolicLink()) {
        throw new HsocialError('FORBIDDEN', '附件目录不能为符号链接')
      }
      const id = `img_${randomUUID().slice(0, 10)}`
      const safeOrigName = String(params?.name || `pasted-${id}.${ext}`)
        .replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_')
        .slice(0, 64)
      const fileName = `${id}.${ext}`
      const fullPath = resolve(attachDir, fileName)
      if (!fullPath.startsWith(resolve(attachDir))) {
        throw new HsocialError('FORBIDDEN', '非法附件路径')
      }
      await writeFileAtomic(fullPath, buf)
      return {
        id,
        name: safeOrigName || fileName,
        mime,
        size: buf.length,
        path: fullPath,
      }
    }),
    'acp.cancelWatch': desktop('write', (params, { acpHost }) => ({ ok: acpHost.cancelWatch(String(params.sessionId || '')) })),
    'acp.stopBackgroundTask': desktop('write', (params, { acpHost }) => acpHost.stopBackgroundTask({
      sessionId: String(params.sessionId || ''), taskId: String(params.taskId || ''),
    })),
  },
}
