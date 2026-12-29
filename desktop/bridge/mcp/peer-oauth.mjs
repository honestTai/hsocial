import { listenOAuthCallback } from './oauth.mjs'
import { remoteMcpInput, remoteMcpResult } from './remote.mjs'
import { fail } from './policy-store.mjs'

const receivers = new WeakMap()
export function closePeerFlows(reg) {
  for (const flow of receivers.get(reg)?.values() || []) flow.close()
}
export async function peerOAuth(reg, mesh, action, params) {
  const { hostId, instanceId, flowId } = params
  if (!receivers.has(reg)) receivers.set(reg, new Map())
  const pending = receivers.get(reg)
  const key = JSON.stringify([hostId, instanceId])
  const previous = pending.get(key)
  const call = async (method, values) => {
    const input = remoteMcpInput(method, { ...values, instanceId, expectedHostId: hostId })
    const response = await mesh.callPeer(hostId, method, input, 60_000)
    return remoteMcpResult(method, response)
  }
  if (flowId != null && previous && previous.flowId !== flowId) throw fail('授权流程已改变', 'REVISION_CONFLICT')
  if (action === 'oauthUrl') return { url: previous?.url || null, flowId: previous?.flowId || null }
  if (action !== 'oauthStart') {
    const result = await call(`mcp.${action}`, { ...params, flowId: flowId ?? previous?.flowId })
    previous?.close()
    return result
  }
  const flow = { close() {
    clearTimeout(flow.timer)
    flow.receiver?.close()
    if (pending.get(key) === flow) pending.delete(key)
  } }
  previous?.close()
  pending.set(key, flow)
  try {
    flow.receiver = await listenOAuthCallback(async (state, code) => {
      if (!flow.state || flow.state !== state || flow.busy || pending.get(key) !== flow) throw fail('授权回调无效')
      flow.busy = true
      try { return await call('mcp.oauthFinish', { flowId: flow.flowId, state, code }) }
      finally { flow.close() }
    })
    if (pending.get(key) !== flow) throw fail('授权已取消', 'REVISION_CONFLICT')
    flow.timer = setTimeout(flow.close, 600_000).unref()
    const { redirectUri } = flow.receiver
    const result = await call('mcp.oauthBegin', { ...params, redirectUri })
    if (pending.get(key) !== flow) throw fail('授权已取消', 'REVISION_CONFLICT')
    if (result.status !== 'redirect') flow.close()
    else {
      const url = new URL(result.url)
      const state = url.searchParams.get('state')
      if (!state || url.searchParams.get('redirect_uri') !== redirectUri || url.searchParams.get('code_challenge_method') !== 'S256') throw fail('授权地址与本机回调不匹配')
      Object.assign(flow, { state, url: result.url, flowId: result.flowId })
    }
    return result
  } catch (error) {
    flow.close()
    throw error
  }
}
