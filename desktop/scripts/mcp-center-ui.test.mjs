import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  computeAgentPickerPatch,
  formatBindingCell,
  formatItemSubtitle,
  formatMcpHealthBadge,
  formatQuietRowStatus,
  getEffectiveAgentInfo,
  isDiscoveredUnshared,
  isScopeIdIncluded,
  matchTemplateInstances,
  needsAttention,
  partitionMcpItems,
  summarizeItemUsage,
  toggleScopeId,
} from '../src/views/mcp/mcp-helpers.ts'
import { WORKBENCH_VIEW_REGISTRY } from '../src/app/workbench-descriptors.ts'

const DESKTOP_ROOT = fileURLToPath(new URL('../', import.meta.url))

const makeBaseExternalItem = () => ({
  id: 'ext_demo',
  legacyIds: [],
  definitionId: 'def_1',
  name: 'GitHub',
  label: 'GitHub',
  description: '',
  owner: 'agent',
  pluginId: null,
  catalogId: 'io.github.modelcontextprotocol/github',
  distribution: 'vendor',
  publisher: 'GitHub',
  transport: 'stdio',
  displayTarget: 'npx',
  missingTarget: false,
  credentials: { envKeys: [], headerKeys: [], missingKeys: [] },
  sources: [
    {
      id: 'src_1',
      label: '~/.claude.json',
      kind: 'config',
      agentId: 'claude-code',
      agentName: 'Claude Code',
      projectId: null,
      pluginId: null,
      nativeName: 'github',
      status: 'present',
      disabled: false,
    },
  ],
  policy: {
    mode: 'follow_native',
    agents: { mode: 'all' },
    projects: { mode: 'all' },
    disabledTools: [],
    shareWithOtherAgents: false,
    isolation: 'session',
    hidden: false,
    preferredSourceId: null,
    revision: 1,
  },
  bindings: [{ agentId: 'claude-code', mode: 'native', enforcement: 'external', reasonCode: 'follow_native' }],
  health: { status: 'untested', tools: [], checkedAt: null, error: null },
  actions: {
    canShare: true,
    canManage: true,
    canToggle: true,
    canEditPolicy: true,
    canCheck: true,
    canRemove: false,
    canForget: true,
    canEditCredentials: false,
    canManageApp: false,
  },
})

test('toggleScopeId never collapses empty selection into all and preserves explicit none scope', () => {
  const agents = ['claude-code', 'codex', 'gemini']
  // Turning off the last included agent yields explicit `{ mode: 'none' }`, NEVER `{ mode: 'all' }`
  assert.deepEqual(
    toggleScopeId({ mode: 'include', ids: ['claude-code'] }, agents, 'claude-code'),
    { mode: 'none' },
  )
  // Re-enabling one from `none` produces `{ mode: 'include', ids: ['codex'] }`
  assert.deepEqual(
    toggleScopeId({ mode: 'none' }, agents, 'codex'),
    { mode: 'include', ids: ['codex'] },
  )
  // Turning off one from `all` excludes just that agent
  assert.deepEqual(
    toggleScopeId({ mode: 'all' }, agents, 'gemini'),
    { mode: 'include', ids: ['claude-code', 'codex'] },
  )
  // Turning on the last remaining agent promotes cleanly back to `{ mode: 'all' }`
  assert.deepEqual(
    toggleScopeId({ mode: 'include', ids: ['claude-code', 'codex'] }, agents, 'gemini'),
    { mode: 'all' },
  )
  assert.equal(isScopeIdIncluded({ mode: 'none' }, 'claude-code'), false)
  assert.equal(isScopeIdIncluded({ mode: 'exclude', ids: ['codex'] }, 'codex'), false)
  assert.equal(isScopeIdIncluded({ mode: 'exclude', ids: ['codex'] }, 'claude-code'), true)
})

test('partitionMcpItems separates unshared agent-native configs into Discovered section while keeping shared/managed/attention in Installed', () => {
  const unsharedNative = makeBaseExternalItem()
  const sharedExternal = {
    ...makeBaseExternalItem(),
    id: 'ext_shared',
    policy: { ...makeBaseExternalItem().policy, shareWithOtherAgents: true },
  }
  const brokenNative = {
    ...makeBaseExternalItem(),
    id: 'ext_broken',
    missingTarget: true,
  }
  const hsocialManaged = {
    ...makeBaseExternalItem(),
    id: 'hs_playwright',
    owner: 'hsocial',
    policy: { ...makeBaseExternalItem().policy, mode: 'managed' },
  }
  const disabledNative = {
    ...makeBaseExternalItem(),
    id: 'ext_off',
    policy: { ...makeBaseExternalItem().policy, mode: 'disabled' },
  }

  assert.equal(isDiscoveredUnshared(unsharedNative), true)
  assert.equal(isDiscoveredUnshared(sharedExternal), false)
  assert.equal(isDiscoveredUnshared(brokenNative), false)
  assert.equal(isDiscoveredUnshared(hsocialManaged), false)
  assert.equal(isDiscoveredUnshared(disabledNative), false)

  const { installed, discovered } = partitionMcpItems([
    unsharedNative,
    sharedExternal,
    brokenNative,
    hsocialManaged,
    disabledNative,
  ])
  assert.deepEqual(
    discovered.map((i) => i.id),
    ['ext_demo'],
  )
  assert.deepEqual(
    installed.map((i) => i.id),
    ['ext_shared', 'ext_broken', 'hs_playwright', 'ext_off'],
  )
})

test('unified agent picker reflects honest effective agents and auto-enables sharing when adding non-native agents', () => {
  const agents = [
    { id: 'claude-code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
    { id: 'gemini', name: 'Gemini CLI' },
  ]
  const allIds = agents.map((a) => a.id)
  const nativeOnly = makeBaseExternalItem()

  // Even though raw policy.agents is { mode: 'all' }, unshared external MCP must show ONLY its native agent!
  const infoNative = getEffectiveAgentInfo(nativeOnly, agents, false)
  assert.equal(infoNative.isAll, false)
  assert.deepEqual(infoNative.agentIds, ['claude-code'])
  assert.equal(infoNative.label, '仅 Claude Code')

  // Clicking Codex in the unified picker automatically shares and includes Claude Code + Codex
  const addCodexPatch = computeAgentPickerPatch(nativeOnly, allIds, { type: 'toggle', agentId: 'codex' })
  assert.deepEqual(addCodexPatch, {
    agents: { mode: 'include', ids: ['claude-code', 'codex'] },
    shareWithOtherAgents: true,
  })

  // Selecting All agents automatically sets shareWithOtherAgents: true
  const allPatch = computeAgentPickerPatch(nativeOnly, allIds, { type: 'all' })
  assert.deepEqual(allPatch, {
    agents: { mode: 'all' },
    shareWithOtherAgents: true,
  })

  // Unchecking the last non-native agent cleanly turns sharing back off while keeping native agent
  const sharedTwo = {
    ...nativeOnly,
    policy: {
      ...nativeOnly.policy,
      shareWithOtherAgents: true,
      agents: { mode: 'include', ids: ['claude-code', 'codex'] },
    },
  }
  const removeCodexPatch = computeAgentPickerPatch(sharedTwo, allIds, { type: 'toggle', agentId: 'codex' })
  assert.deepEqual(removeCodexPatch, {
    agents: { mode: 'include', ids: ['claude-code'] },
    shareWithOtherAgents: false,
  })

  // Unchecking the last agent explicitly produces mode: 'none' (never collapses to all)
  const removeLastPatch = computeAgentPickerPatch(nativeOnly, allIds, { type: 'toggle', agentId: 'claude-code' })
  assert.deepEqual(removeLastPatch, {
    agents: { mode: 'none' },
    shareWithOtherAgents: false,
  })
})

test('formatQuietRowStatus keeps healthy rows calm while surfacing actionable key/error states and formatMcpHealthBadge stays honest', () => {
  const baseItem = makeBaseExternalItem()

  assert.equal(formatMcpHealthBadge(baseItem, false).label, '未检测')
  assert.equal(formatMcpHealthBadge(baseItem, true).label, 'Unchecked')
  assert.equal(needsAttention(baseItem), false)

  // Quiet row status avoids alarming gray "Unchecked" badges on normal enabled servers
  assert.deepEqual(formatQuietRowStatus(baseItem, null, false), {
    tone: 'ok',
    label: '已开启',
    action: null,
  })
  assert.equal(formatItemSubtitle(baseItem, false), '来自 Claude Code')
  assert.equal(
    formatItemSubtitle({ ...baseItem, policy: { ...baseItem.policy, shareWithOtherAgents: true } }, false),
    '共享自 Claude Code',
  )

  const missingKeyItem = {
    ...baseItem,
    credentials: { envKeys: ['GITHUB_TOKEN'], headerKeys: [], missingKeys: ['GITHUB_TOKEN'] },
    health: { status: 'needs_config', tools: [], checkedAt: null, error: null },
  }
  assert.equal(needsAttention(missingKeyItem), true)
  assert.match(formatMcpHealthBadge(missingKeyItem, false).label, /待填 1 项密钥/)
  assert.deepEqual(formatQuietRowStatus(missingKeyItem, null, false), {
    tone: 'warn',
    label: '需填写密钥',
    action: 'configure',
  })

  const unsuppressible = formatBindingCell(
    { agentId: 'cursor', mode: 'disabled', enforcement: 'external', reasonCode: 'cannot_suppress' },
    'agent',
    false,
  )
  assert.equal(unsuppressible.label, '原生残留')
  assert.match(summarizeItemUsage(baseItem, false), /Claude Code/)

  const matched = matchTemplateInstances(
    {
      id: 'io.github.modelcontextprotocol/github',
      name: 'GitHub MCP',
      enName: 'GitHub MCP',
      category: 'developer',
      origin: 'vendor',
      author: 'GitHub',
      featured: true,
      description: '',
      enDescription: '',
      transport: 'stdio',
      requiredEnvKeys: [],
      trusted: true,
      requiresInstall: true,
    },
    [baseItem],
  )
  assert.equal(matched.length, 1)
  assert.equal(matched[0].id, 'ext_demo')
})

test('MCP Center and first-party Marketplace are separated cleanly in navigation and source contracts', () => {
  assert.equal(WORKBENCH_VIEW_REGISTRY.mcp.id, 'mcp')
  const marketSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/MarketplaceView.tsx'), 'utf8')
  const mcpCenterSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpCenterView.tsx'), 'utf8')
  const mcpAddSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpAddDialog.tsx'), 'utf8')
  const sidebarSrc = readFileSync(join(DESKTOP_ROOT, 'src/components/Sidebar.tsx'), 'utf8')

  assert.ok(!marketSrc.includes("rpc('mcp.add'"), 'MarketplaceView must no longer own third-party MCP installation')
  assert.ok(!marketSrc.includes('plugins.importDiscovered'), 'MarketplaceView must not trigger legacy copy-import')
  assert.ok(mcpCenterSrc.includes("'mcp.list'") && mcpCenterSrc.includes("'mcp.refresh'"), 'McpCenterView uses unified v2 MCP RPCs')
  assert.ok(mcpCenterSrc.includes("'mcp.previewAdd'"), 'McpCenterView previews and deduplicates before adding custom MCPs')
  assert.ok(mcpCenterSrc.includes('McpDetailView') && mcpCenterSrc.includes('McpDiscoverView'), 'McpCenterView uses full-page detail & recommended views')
  assert.ok(mcpAddSrc.includes("'paste'") && mcpAddSrc.includes("'manual'"), 'McpAddDialog supports both paste and manual form modes')
  assert.ok(sidebarSrc.includes("id: 'mcp'"), 'Sidebar exposes independent MCP Control Center navigation')
})
