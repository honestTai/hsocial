import type { AcpAgentInfo } from '../types'

export type AgentGroup = 'installed' | 'managed' | 'manual'

export function agentGroup(agent: AcpAgentInfo): AgentGroup {
  return agent.installed ? 'installed' : agent.supportsAutoInstall ? 'managed' : 'manual'
}

export function missingRecommended(agents: AcpAgentInfo[]) {
  return agents.filter((a) => (a.id === 'codex' || a.id === 'claude-code') && agentGroup(a) === 'managed')
}

const normalize = (s: string) => s.toLowerCase().replace(/[\s._-]+/g, '')

/** Search across install states. Exact IDs such as Pi exclude substring hits like Copilot. */
export function searchAgents(agents: AcpAgentInfo[], query: string) {
  const needle = normalize(query)
  if (!needle) return query.trim() ? [] : agents
  const exact = agents.filter((a) => normalize(a.id) === needle || normalize(a.name) === needle)
  if (exact.length) return exact
  const ranked = agents.map((agent) => {
    const names = [agent.id, agent.name, agent.vendor ?? ''].map(normalize)
    const rank = names.includes(needle) ? 0
      : names.some((name) => name.startsWith(needle)) ? 1
      : names.some((name) => name.includes(needle)) ? 2 : 3
    return { agent, rank }
  })
  return ranked.filter(({ rank }) => rank < 3).sort((a, b) => a.rank - b.rank).map(({ agent }) => agent)
}
