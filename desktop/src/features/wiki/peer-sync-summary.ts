import type { PeerSyncPeerState, PeerSyncRunResult } from '../../types'

export type PeerSyncOutcomeKind =
  | 'no_peers'
  | 'all_skipped'
  | 'needs_resync'
  | 'partial_unresolved'
  | 'all_failed'
  | 'partial_failed'
  | 'conflicts'
  | 'synced'
  | 'up_to_date_with_skipped'
  | 'up_to_date'

export interface PeerSyncOutcomeSummary {
  kind: PeerSyncOutcomeKind
  okCount: number
  failedCount: number
  /** Count of ALL active peers that need resync (including mixed stale + hard-error peers). */
  resyncCount: number
  /** Count of peers whose current round succeeded on a subset of domains while prior errors remain unresolved. */
  unresolvedCount: number
  /** Domains that succeeded in this round on peers that still have unresolved errors in `status.peers`. */
  completedDomains: string[]
  skippedCount: number
  pulled: number
  pushed: number
  conflicts: number
  firstFailureDetail?: string
  unresolvedErrorDetail?: string
}

export interface PeerSyncToastMessage {
  kind: 'success' | 'error' | 'info'
  title: string
  detail?: string
}

function hasDomainError(r: PeerSyncRunResult): boolean {
  if (Array.isArray(r.errors) && r.errors.length > 0) return true
  if (r.domainErrors && Object.keys(r.domainErrors).length > 0) return true
  return false
}

function isResyncRequired(r: PeerSyncRunResult): boolean {
  return Boolean(r.needsResync || (Array.isArray(r.staleDomains) && r.staleDomains.length > 0))
}

function isSkippedResult(r: PeerSyncRunResult): boolean {
  if (r.skipped) return true
  if (
    r.ok &&
    Array.isArray(r.attemptedDomains) &&
    r.attemptedDomains.length === 0 &&
    !r.error &&
    !hasDomainError(r) &&
    !isResyncRequired(r)
  ) {
    return true
  }
  return false
}

function resultHadPartialSuccess(r: PeerSyncRunResult): boolean {
  if (Array.isArray(r.succeededDomains)) {
    return r.succeededDomains.length > 0
  }
  if (Array.isArray(r.attemptedDomains)) {
    const errCount = Array.isArray(r.errors)
      ? r.errors.length
      : r.domainErrors
        ? Object.keys(r.domainErrors).length
        : r.error
          ? r.attemptedDomains.length
          : 0
    const staleCount = Array.isArray(r.staleDomains) ? r.staleDomains.length : 0
    return r.attemptedDomains.length > 0 && errCount + staleCount < r.attemptedDomains.length
  }
  const moved =
    (r.wikiPulled || 0) +
    (r.wikiPushed || 0) +
    (r.memoryPulled || 0) +
    (r.memoryPushed || 0) +
    (r.conflicts || 0)
  return moved > 0
}

function formatFailureDetail(r?: PeerSyncRunResult): string | undefined {
  if (!r) return undefined
  if (Array.isArray(r.errors) && r.errors.length > 0) {
    return r.errors.map((e) => `${e.domain}: ${e.message}`).join('；')
  }
  if (r.domainErrors) {
    const entries = Object.entries(r.domainErrors)
    if (entries.length > 0) return entries.map(([dom, msg]) => `${dom}: ${msg}`).join('；')
  }
  return r.error
}

/**
 * Classifies batch peer sync outcomes using BOTH the current round's participating/completed/stale
 * domains (`results`) AND each touched peer's live post-round state (`statusPeers`).
 * Ensures a partial-domain round (e.g. Memory only) NEVER reports "all devices up to date" while
 * another domain (e.g. Wiki) still has an unresolved error or concurrent resync requirement.
 */
export function classifyPeerSyncResults(
  results: readonly PeerSyncRunResult[],
  statusPeers?: readonly PeerSyncPeerState[] | null,
): PeerSyncOutcomeSummary {
  const peerByHost = new Map((statusPeers ?? []).map((p) => [p.hostId, p]))
  const skippedResults = results.filter(isSkippedResult)
  const activeResults = results.filter((r) => !isSkippedResult(r))

  const hasUnresolvedPeerState = (r: PeerSyncRunResult) => {
    const peer = peerByHost.get(r.hostId)
    return Boolean(peer && (peer.state === 'error' || Boolean(peer.lastError)))
  }

  const okCleanResults = activeResults.filter((r) => r.ok && !isResyncRequired(r) && !hasUnresolvedPeerState(r))
  const unresolvedOkResults = activeResults.filter((r) => r.ok && !isResyncRequired(r) && hasUnresolvedPeerState(r))
  const allResyncResults = activeResults.filter(isResyncRequired)
  const resyncOnlyResults = allResyncResults.filter((r) => !hasDomainError(r))
  const hardFailedResults = activeResults.filter((r) => !r.ok && (!isResyncRequired(r) || hasDomainError(r)))
  const failedResults = activeResults.filter((r) => !r.ok || isResyncRequired(r))

  const pulled = activeResults.reduce((acc, r) => acc + (r.wikiPulled || 0) + (r.memoryPulled || 0), 0)
  const pushed = activeResults.reduce((acc, r) => acc + (r.wikiPushed || 0) + (r.memoryPushed || 0), 0)
  const conflicts = activeResults.reduce((acc, r) => acc + (r.conflicts || 0), 0)
  const hasPartialDomainSuccess = hardFailedResults.some(resultHadPartialSuccess)
  const firstFailureDetail = formatFailureDetail(hardFailedResults[0] ?? failedResults[0])

  const completedDomainsSet = new Set<string>()
  let unresolvedErrorDetail: string | undefined
  for (const r of unresolvedOkResults) {
    for (const d of r.succeededDomains ?? r.attemptedDomains ?? []) {
      completedDomainsSet.add(d)
    }
    const err = peerByHost.get(r.hostId)?.lastError
    if (err && !unresolvedErrorDetail) unresolvedErrorDetail = err
  }
  const completedDomains = [...completedDomainsSet]

  let kind: PeerSyncOutcomeKind
  if (results.length === 0) {
    kind = 'no_peers'
  } else if (activeResults.length === 0 && skippedResults.length > 0) {
    kind = 'all_skipped'
  } else if (allResyncResults.length > 0 && hardFailedResults.length === 0) {
    kind = 'needs_resync'
  } else if (
    hardFailedResults.length > 0 &&
    okCleanResults.length === 0 &&
    unresolvedOkResults.length === 0 &&
    resyncOnlyResults.length === 0 &&
    !hasPartialDomainSuccess
  ) {
    kind = 'all_failed'
  } else if (failedResults.length > 0) {
    kind = 'partial_failed'
  } else if (unresolvedOkResults.length > 0) {
    kind = 'partial_unresolved'
  } else if (conflicts > 0) {
    kind = 'conflicts'
  } else if (pulled > 0 || pushed > 0) {
    kind = 'synced'
  } else if (skippedResults.length > 0) {
    kind = 'up_to_date_with_skipped'
  } else {
    kind = 'up_to_date'
  }

  return {
    kind,
    okCount: okCleanResults.length,
    failedCount: hardFailedResults.length,
    resyncCount: allResyncResults.length,
    unresolvedCount: unresolvedOkResults.length,
    completedDomains,
    skippedCount: skippedResults.length,
    pulled,
    pushed,
    conflicts,
    firstFailureDetail,
    unresolvedErrorDetail,
  }
}

/**
 * Formats the user-facing toast message for a classified sync outcome, always surfacing
 * unresolved historical peer errors (`unresolvedCount`, `completedDomains`, `unresolvedErrorDetail`)
 * alongside concurrent resync notices and hard failures in mixed multi-device batches.
 */
export function buildPeerSyncToast(
  summary: PeerSyncOutcomeSummary,
  t: (zh: string, en: string) => string,
): PeerSyncToastMessage {
  const domainLabel = (d: string) => (d === 'wiki' ? t('知识库', 'Wiki') : d === 'memory' ? t('记忆', 'Memory') : d)
  const doneLabel = summary.completedDomains.length
    ? summary.completedDomains.map(domainLabel).join(' / ')
    : t('部分类别', 'some domains')
  const skipSuffix =
    summary.skippedCount > 0
      ? t(`（另有 ${summary.skippedCount} 台因无共同类别已跳过）`, ` (${summary.skippedCount} skipped: no shared domains)`)
      : ''

  if (summary.kind === 'no_peers') {
    return { kind: 'info', title: t('暂无可同步的在线配对设备', 'No eligible online paired devices') }
  }
  if (summary.kind === 'all_skipped') {
    return {
      kind: 'info',
      title: t('未执行同步：所选设备暂无共同启用的同步类别', 'Sync skipped: no shared sync domains enabled'),
    }
  }
  if (summary.kind === 'needs_resync') {
    const unresolvedTitlePart =
      summary.unresolvedCount > 0
        ? t(
            `（另有 ${summary.unresolvedCount} 台已完成 ${doneLabel} 但仍有未解决异常）`,
            ` (${summary.unresolvedCount} other ${summary.unresolvedCount === 1 ? 'device' : 'devices'} synced ${doneLabel} with unresolved errors)`,
          )
        : ''
    const detailParts = [
      t('对端存在尚未合并的新变更，请再次点击同步完成收敛', 'Peer changed concurrently; run sync again to converge'),
    ]
    if (summary.unresolvedCount > 0 && summary.unresolvedErrorDetail) {
      detailParts.push(summary.unresolvedErrorDetail)
    }
    return {
      kind: 'info',
      title:
        t(
          `${summary.resyncCount} 台设备检测到并发修改，需要重新同步`,
          `${summary.resyncCount} ${summary.resyncCount === 1 ? 'device' : 'devices'} had concurrent edits — please sync again`,
        ) + unresolvedTitlePart + skipSuffix,
      detail: detailParts.join(' · '),
    }
  }
  if (summary.kind === 'partial_unresolved') {
    const detailParts = [summary.unresolvedErrorDetail].filter(Boolean) as string[]
    if (summary.pulled > 0 || summary.pushed > 0) {
      detailParts.push(t(`本次拉取 ${summary.pulled} 项 · 推送 ${summary.pushed} 项`, `Pulled ${summary.pulled} · Pushed ${summary.pushed}`))
    }
    return {
      kind: 'info',
      title:
        t(
          `已完成 ${doneLabel} 同步，但仍有 ${summary.unresolvedCount} 台设备存在未解决异常`,
          `${doneLabel} synced, but ${summary.unresolvedCount} device(s) still have unresolved errors`,
        ) + skipSuffix,
      detail: detailParts.join(' · ') || undefined,
    }
  }
  if (summary.kind === 'all_failed') {
    const resyncSuffix =
      summary.resyncCount > 0
        ? t(`（${summary.resyncCount} 台检测到并发修改需重新同步）`, ` (${summary.resyncCount} need resync after concurrent edit)`)
        : ''
    const detailParts = [summary.firstFailureDetail].filter(Boolean) as string[]
    if (summary.resyncCount > 0) {
      detailParts.push(t('检测到并发修改，请稍后重新同步', 'Concurrent edit detected — please sync again'))
    }
    return {
      kind: 'error',
      title: t('跨设备同步失败', 'Cross-device sync failed') + resyncSuffix + skipSuffix,
      detail: detailParts.join(' · ') || undefined,
    }
  }
  if (summary.kind === 'partial_failed') {
    const detailParts = [summary.firstFailureDetail].filter(Boolean) as string[]
    if (summary.resyncCount > 0) {
      detailParts.push(
        t(
          `${summary.resyncCount} 台检测到并发修改，需要重新同步`,
          `${summary.resyncCount} device(s) had concurrent edits and need resync`,
        ),
      )
    }
    if (summary.unresolvedCount > 0) {
      const unresolvedMsg = summary.unresolvedErrorDetail
        ? t(
            `另有 ${summary.unresolvedCount} 台已完成 ${doneLabel}，但仍有未解决异常（${summary.unresolvedErrorDetail}）`,
            `${summary.unresolvedCount} device(s) synced ${doneLabel} but still have unresolved errors (${summary.unresolvedErrorDetail})`,
          )
        : t(
            `另有 ${summary.unresolvedCount} 台已完成 ${doneLabel}，但仍有未解决异常`,
            `${summary.unresolvedCount} device(s) synced ${doneLabel} but still have unresolved errors`,
          )
      detailParts.push(unresolvedMsg)
    }
    if (summary.pulled > 0 || summary.pushed > 0) {
      detailParts.push(t(`已拉取 ${summary.pulled} 项 · 推送 ${summary.pushed} 项`, `Pulled ${summary.pulled} · Pushed ${summary.pushed}`))
    }
    if (summary.skippedCount > 0) {
      detailParts.push(t(`跳过 ${summary.skippedCount} 台`, `${summary.skippedCount} skipped`))
    }
    const extraParts: string[] = []
    if (summary.resyncCount > 0) {
      extraParts.push(t(`${summary.resyncCount} 台需重新同步`, `${summary.resyncCount} need resync`))
    }
    if (summary.unresolvedCount > 0) {
      extraParts.push(t(`${summary.unresolvedCount} 台有历史未解决异常`, `${summary.unresolvedCount} with unresolved errors`))
    }
    const extraSuffix = extraParts.length > 0 ? t(`，${extraParts.join('，')}`, `, ${extraParts.join(', ')}`) : ''
    return {
      kind: 'error',
      title: t(
        `部分同步未完成（成功 ${summary.okCount} 台，异常 ${summary.failedCount} 台${extraSuffix}）`,
        `Partial sync (${summary.okCount} succeeded, ${summary.failedCount} with errors${extraSuffix})`,
      ),
      detail: detailParts.join(' · ') || undefined,
    }
  }
  if (summary.kind === 'conflicts') {
    return {
      kind: 'info',
      title: t(`同步完成，保留了 ${summary.conflicts} 份冲突副本`, `Synced with ${summary.conflicts} preserved conflict copies`) + skipSuffix,
      detail: t('可在冲突列表中对比或让 Agent 协助合并', 'Review or let an Agent merge the conflict copies'),
    }
  }
  if (summary.kind === 'synced') {
    return {
      kind: 'success',
      title: t('跨设备同步完成', 'Cross-device sync complete') + skipSuffix,
      detail: t(`拉取 ${summary.pulled} 项 · 推送 ${summary.pushed} 项`, `Pulled ${summary.pulled} · Pushed ${summary.pushed}`),
    }
  }
  if (summary.kind === 'up_to_date_with_skipped') {
    return {
      kind: 'info',
      title: t(
        `${summary.okCount} 台设备已是最新，${summary.skippedCount} 台因无共同类别已跳过`,
        `${summary.okCount} up to date, ${summary.skippedCount} skipped (no shared domains)`,
      ),
    }
  }
  return { kind: 'info', title: t('所有配对设备已是最新状态', 'All paired devices are already up to date') }
}
