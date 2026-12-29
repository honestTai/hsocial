import { collectPages, invoke, prepare } from '../../dist/cli/exec.js'
import { HsocialError, toHsocialError } from '../../dist/core/errors.js'
import { READ_ACTIONS } from '../../dist/core/vocab.js'
import { formatBusinessDatasetTitle } from './dashboard-store.mjs'
import { findActivePlatform } from './pack-filter.mjs'
import { projectPublicItem, publicText } from './structured-data.mjs'

export function isCommandWrite(command) {
  return Boolean(command.stream) || !READ_ACTIONS.has(command.action)
}

export function projectPublicCommandPayload(payload, ctx, index = 0) {
  if (Array.isArray(payload)) {
    return payload.map((item, idx) => projectPublicItem(item, ctx, idx))
  }
  if (payload && typeof payload === 'object') {
    return projectPublicItem(payload, ctx, index)
  }
  return typeof payload === 'string' ? publicText(payload) : payload
}

export function commandOptions(params, command) {
  const given = { ...(params.options || {}) }
  if (params.cursor !== undefined && params.cursor !== '') given.cursor = String(params.cursor)
  if (params.limit !== undefined && params.limit !== '') given.limit = Number(params.limit)
  if (command.paged && typeof given.limit === 'number' && given.limit > 200) {
    throw new HsocialError('USAGE', '单次分页拉取最多 200 条，请使用下一页继续翻页')
  }
  if (command.paged && given.all === true && given.limit === undefined) {
    given.limit = 100
    delete given.all
  }

  return given
}

export function needsCommandConfirmation(command, given) {
  return isCommandWrite(command) || command.confirm === true || (typeof command.confirm === 'function' && command.confirm(given))
}

export async function runPlatformCommand(params = {}, { log, recordHistory = () => {}, startStreamCommand }) {
  const startedAt = Date.now()
  const platform = findActivePlatform(String(params.platform || ''))
  if (!platform) throw new HsocialError('USAGE', `未知平台：${params.platform}`)
  const endpoint = params.endpoint || platform.defaultEndpoint
  const ep = platform.endpoints && Object.hasOwn(platform.endpoints, endpoint) && platform.endpoints[endpoint]
  if (!ep) throw new HsocialError('USAGE', '未知平台端点')
  if (ep === 'planned') throw new HsocialError('NOT_IMPLEMENTED', `${platform.id} 的 ${endpoint} 端尚未实现`)
  const key = `${params.resource} ${params.action}`
  const command = ep.commands?.get?.(key)
  if (!command) throw new HsocialError('UNSUPPORTED', `${platform.id} (${endpoint}) 不支持 ${key}`)
  if (command.status === 'planned') throw new HsocialError('NOT_IMPLEMENTED', `${platform.id} (${endpoint}) 的 ${key} 尚未实现`)
  if (key === 'auth login') {
    throw new HsocialError('USAGE', '请前往「账号与健康中心」通过浏览器一键同步登录态完成授权')
  }

  const given = commandOptions(params, command)
  const isWrite = isCommandWrite(command)
  const needsConfirm = needsCommandConfirmation(command, given)
  const words = Array.isArray(params.args) ? params.args.map(String) : []
  const account = params.account ? String(params.account) : undefined

  if (params.dryRun) {
    const run = await prepare({
      platform,
      endpoint,
      command,
      words,
      given,
      account,
      dryRun: true,
      readOnly: !isWrite,
      allowFileOptions: false,
      log,
      signal: new AbortController().signal,
    })
    return {
      ok: true,
      dryRun: true,
      platform: platform.id,
      endpoint,
      actionLabel: formatBusinessDatasetTitle(platform.id, params.resource, params.action),
      account: run.account,
      needsConfirm,
      durationMs: Date.now() - startedAt,
    }
  }

  if (needsConfirm && params.confirm !== true) {
    throw new HsocialError('CONFIRM_REQUIRED', '当前操作会修改线上或本地状态，请二次确认后再执行', {
      detail: { platform: platform.id },
    })
  }

  if (command.stream) {
    if (!startStreamCommand) throw new HsocialError('UNSUPPORTED', '此主机不支持流式命令')
    return startStreamCommand({ platform, endpoint, command, key, words, given, account, raw: false })
  }

  const projectCommandPayload = (payload) =>
    projectPublicCommandPayload(payload, { platformId: platform.id, resource: params.resource, action: params.action }, 0)

  const controller = new AbortController()
  try {
    if (command.paged) {
      const run = await prepare({
        platform,
        endpoint,
        command,
        words,
        given,
        account,
        readOnly: !isWrite,
        allowFileOptions: false,
        log,
        signal: controller.signal,
      })
      try {
        const { items, page } = await collectPages(platform, run.ctx, run.handler, undefined, { maxPages: 30, maxItems: 200 })
        const durationMs = Date.now() - startedAt
        recordHistory({
          platform: platform.id,
          actionLabel: formatBusinessDatasetTitle(platform.id, params.resource, params.action),
          account: run.account,
          ok: true,
          count: Array.isArray(items) ? items.length : 1,
          durationMs,
        })
        return {
          ok: true,
          platform: platform.id,
          endpoint,
          actionLabel: formatBusinessDatasetTitle(platform.id, params.resource, params.action),
          account: run.account,
          data: projectCommandPayload(items),
          page,
          durationMs,
        }
      } finally {
        await run.finish()
      }
    }

    const res = await invoke({
      platform,
      endpoint,
      command,
      words,
      given,
      account,
      readOnly: !isWrite,
      allowFileOptions: false,
      log,
      signal: controller.signal,
    })
    const durationMs = Date.now() - startedAt
    recordHistory({
      platform: platform.id,
      actionLabel: formatBusinessDatasetTitle(platform.id, params.resource, params.action),
      account: res.account,
      ok: true,
      count: Array.isArray(res.data) ? res.data.length : 1,
      durationMs,
    })
    return {
      ok: true,
      platform: platform.id,
      endpoint,
      actionLabel: formatBusinessDatasetTitle(platform.id, params.resource, params.action),
      account: res.account,
      data: projectCommandPayload(res.data),
      page: null,
      durationMs,
    }
  } catch (err) {
    const e = toHsocialError(err)
    recordHistory({
      platform: platform.id,
      actionLabel: formatBusinessDatasetTitle(platform.id, params.resource, params.action),
      account: account ?? null,
      ok: false,
      errorCode: e.code,
      durationMs: Date.now() - startedAt,
    })
    throw e
  }
}
