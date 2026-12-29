import type { AgentLifecycleJob } from '../types'

/**
 * Render localized progress wording for an agent install/update job based on
 * structured `phase` and `action` so English UI never displays raw Chinese backend text.
 */
export function formatAgentJobMessage(job: AgentLifecycleJob, isEn: boolean): string {
  const isUpdate = job.action === 'update'
  const isCompanion = job.trigger === 'companion'
  switch (job.phase) {
    case 'preparing':
      if (isCompanion) {
        return isEn ? 'Desktop app detected, preparing companion runtime…' : '已检测到桌面端，正在自动补齐连接组件…'
      }
      return isEn
        ? isUpdate
          ? 'Preparing update…'
          : 'Preparing installation…'
        : isUpdate
          ? '正在准备更新环境…'
          : '正在准备隔离安装环境…'
    case 'downloading':
      if (isCompanion) {
        return isEn ? 'Downloading official companion runtime…' : '正在后台下载官方连接组件…'
      }
      return isEn ? 'Downloading official runtime package…' : '正在下载官方最新运行包…'
    case 'installing':
      if (isCompanion) {
        return isEn ? 'Setting up companion runtime & syncing sign-in…' : '正在配置连接组件并复用桌面端登录态…'
      }
      return isEn ? 'Installing dependencies & entry…' : '正在安装依赖并配置本地入口…'
    case 'verifying':
      return isEn ? 'Verifying version & model capabilities…' : '正在核验版本与模型能力…'
    case 'done':
      if (isCompanion) {
        return isEn ? 'Companion runtime ready' : '连接组件已补齐，已就绪'
      }
      return isEn
        ? isUpdate
          ? 'Updated to latest version'
          : 'Installed and ready'
        : isUpdate
          ? '已更新至最新版本'
          : '安装完成，已就绪'
    case 'cancelled':
      return isEn ? 'Cancelled' : '已取消操作'
    case 'error':
      return isEn ? 'Operation failed, please retry' : job.message || '操作未能完成，请重试'
    default:
      return isEn ? 'Working…' : job.message || '正在处理…'
  }
}
