import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  classifyTemplateAuthGroup,
  computeAgentPickerPatch,
  formatAuthModeLabel,
  formatBindingCell,
  formatItemSubtitle,
  formatMcpCategoryLabel,
  formatMcpHealthBadge,
  formatQuietRowStatus,
  getEffectiveAgentInfo,
  getMcpFilterCounts,
  isDiscoveredUnshared,
  isScopeIdIncluded,
  isTrustedOfficialTemplate,
  matchTemplateInstances,
  MCP_CATEGORY_META,
  needsAttention,
  normalizeMcpCategory,
  partitionCatalogTemplates,
  partitionMcpItems,
  resolveCatalogCategories,
  sortMcpItemsStably,
  summarizeItemUsage,
  toggleScopeId,
  validateRemoteMcpUrl,
} from '../src/views/mcp/mcp-helpers.ts'
import { MCP_CATALOG, MCP_CATALOG_CATEGORIES } from '../bridge/mcp/catalog.mjs'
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
  assert.ok(mcpCenterSrc.includes("'mcp.oauthStart'") && mcpCenterSrc.includes("'mcp.oauthSignOut'"), 'McpCenterView wires native MCP OAuth RPCs')
  assert.ok(mcpCenterSrc.includes('McpAgentSharePill'), 'McpCenterView exposes inline per-row agent sharing controls')
  assert.ok(mcpCenterSrc.includes('McpDetailView') && mcpCenterSrc.includes('McpDiscoverView'), 'McpCenterView uses docked inspector & official directory views')
  assert.ok(mcpAddSrc.includes("'remote'") && mcpAddSrc.includes("'paste'") && mcpAddSrc.includes("'manual'"), 'McpAddDialog supports remote OAuth/HTTP, local STDIO, and paste modes')
  assert.ok(sidebarSrc.includes("id: 'mcp'"), 'Sidebar exposes independent MCP Control Center navigation')
})

test('OAuth row status, catalog partitioning, stable list ordering, and filter counts work cleanly', () => {
  const oauthNeedsAuth = {
    ...makeBaseExternalItem(),
    id: 'mcp_notion',
    name: 'Notion',
    owner: 'hsocial',
    transport: 'http',
    authMode: 'oauth',
    oauth: { supported: true, state: 'needs_auth', expiresAt: null, hasCustomClient: false, hasRefreshToken: false },
    health: { status: 'needs_auth', tools: [], checkedAt: null, error: null },
    actions: { ...makeBaseExternalItem().actions, canOAuth: true },
  }
  assert.equal(needsAttention(oauthNeedsAuth), true)
  assert.deepEqual(formatQuietRowStatus(oauthNeedsAuth, null, false), {
    tone: 'warn',
    label: '需授权登录',
    action: 'oauth_signin',
  })

  const oauthSigningIn = {
    ...oauthNeedsAuth,
    oauth: { ...oauthNeedsAuth.oauth, state: 'signing_in' },
  }
  assert.deepEqual(formatQuietRowStatus(oauthSigningIn, null, false), {
    tone: 'warn',
    label: '等待浏览器授权…',
    action: 'oauth_cancel',
  })

  const oauthConnected = {
    ...oauthNeedsAuth,
    oauth: { ...oauthNeedsAuth.oauth, state: 'connected' },
    health: { status: 'untested', tools: [], checkedAt: null, error: null },
  }
  assert.equal(needsAttention(oauthConnected), false)
  assert.deepEqual(formatQuietRowStatus(oauthConnected, null, false), {
    tone: 'ok',
    label: '已授权',
    action: null,
  })
  assert.equal(formatAuthModeLabel('oauth', 'http', false), 'OAuth')

  // Stable sort order does not jump items when toggling shareWithOtherAgents
  const agentA = { ...makeBaseExternalItem(), id: 'ext_a', name: 'Alpha' }
  const agentAShared = { ...agentA, policy: { ...agentA.policy, shareWithOtherAgents: true } }
  const hsB = { ...oauthConnected, id: 'mcp_b', name: 'Beta' }
  assert.deepEqual(
    sortMcpItemsStably([agentA, hsB]).map((i) => i.id),
    sortMcpItemsStably([agentAShared, hsB]).map((i) => i.id),
  )

  const counts = getMcpFilterCounts([agentA, oauthNeedsAuth, oauthConnected])
  assert.equal(counts.all, 3)
  assert.equal(counts.fromAgents, 1)
  assert.equal(counts.unsharedFromAgents, 1)
  assert.equal(counts.attention, 1)

  const groups = partitionCatalogTemplates([
    { id: 'n', name: 'Notion', enName: 'Notion', category: 'docs', origin: 'vendor', author: 'Notion', featured: true, authMode: 'oauth', docsUrl: null, keyUrl: null, description: '', enDescription: '', transport: 'http', requiredEnvKeys: [], trusted: true, requiresInstall: false },
    { id: 'c', name: 'Context7', enName: 'Context7', category: 'coding', origin: 'vendor', author: 'Upstash', featured: true, authMode: 'none', docsUrl: null, keyUrl: null, description: '', enDescription: '', transport: 'stdio', requiredEnvKeys: [], trusted: true, requiresInstall: true },
    { id: 't', name: 'Tavily', enName: 'Tavily', category: 'search', origin: 'vendor', author: 'Tavily', featured: true, authMode: 'api_key', docsUrl: null, keyUrl: null, description: '', enDescription: '', transport: 'stdio', requiredEnvKeys: ['TAVILY_API_KEY'], trusted: true, requiresInstall: true },
  ])
  assert.deepEqual(groups.oauth.map((x) => x.id), ['n'])
  assert.deepEqual(groups.instant.map((x) => x.id), ['c'])
  assert.deepEqual(groups.apiKey.map((x) => x.id), ['t'])
})

test('built-in declarative MCP catalog is well-categorized, unique, secret-free, and covers official OAuth servers', () => {
  const categoryIds = new Set(MCP_CATALOG_CATEGORIES.map((c) => c.id))
  assert.equal(categoryIds.size, 7)
  assert.deepEqual(
    MCP_CATEGORY_META.map((c) => c.id),
    MCP_CATALOG_CATEGORIES.map((c) => c.id),
    'UI category metadata stays aligned with backend catalog-builtin.json',
  )
  assert.ok(MCP_CATALOG.length >= 35, `expected rich curated built-in catalog, got ${MCP_CATALOG.length}`)

  const seenIds = new Set()
  let oauthCount = 0
  let instantCount = 0
  let apiKeyCount = 0
  for (const entry of MCP_CATALOG) {
    assert.ok(!seenIds.has(entry.id), `duplicate catalog id: ${entry.id}`)
    seenIds.add(entry.id)
    assert.ok(categoryIds.has(entry.category), `invalid category "${entry.category}" on ${entry.id}`)
    assert.ok(['oauth', 'none', 'api_key'].includes(entry.authMode), `invalid authMode on ${entry.id}`)
    if (entry.authMode === 'oauth') {
      oauthCount++
      assert.equal(entry.transport, 'http', `OAuth entry ${entry.id} must use HTTP transport`)
      assert.match(entry.url || '', /^https:\/\//, `OAuth entry ${entry.id} must use HTTPS URL`)
    } else if (entry.authMode === 'none') {
      instantCount++
    } else {
      apiKeyCount++
    }
    for (const [k, v] of Object.entries(entry.env || {})) {
      assert.equal(v, '', `built-in catalog entry ${entry.id} must never ship non-empty secret for ${k}`)
    }
  }
  assert.ok(oauthCount >= 14, `expected >= 14 official OAuth connectors, got ${oauthCount}`)
  assert.ok(instantCount >= 7, `expected >= 7 zero-config tools, got ${instantCount}`)
  assert.ok(apiKeyCount >= 12, `expected >= 12 API-key integrations, got ${apiKeyCount}`)
  assert.equal(normalizeMcpCategory('docs'), 'workspace')
  assert.equal(formatMcpCategoryLabel('database', false), '数据库')
  assert.equal(formatMcpCategoryLabel('developer', true), 'Developer')
})

test('frontend audit fixes: trusted catalog separation, URL validation, category resolution, refreshing state, and UI source contracts', () => {
  // P0-07: Only trusted non-community templates belong to official catalog sections
  const officialTpl = {
    id: 'notion',
    name: 'Notion',
    enName: 'Notion',
    category: 'workspace',
    origin: 'vendor',
    author: 'Notion',
    featured: true,
    authMode: 'oauth',
    docsUrl: null,
    keyUrl: null,
    description: '',
    enDescription: '',
    transport: 'http',
    requiredEnvKeys: [],
    trusted: true,
    requiresInstall: false,
  }
  const communityTpl = { ...officialTpl, id: 'community_foo', origin: 'community', trusted: false }
  const untrustedVendorTpl = { ...officialTpl, id: 'untrusted_bar', trusted: false }
  assert.equal(isTrustedOfficialTemplate(officialTpl), true)
  assert.equal(isTrustedOfficialTemplate(communityTpl), false)
  assert.equal(isTrustedOfficialTemplate(untrustedVendorTpl), false)

  // P2-07: classifyTemplateAuthGroup stays consistent even when an OAuth template also lists requiredEnvKeys
  const oauthWithExtra = { ...officialTpl, requiredEnvKeys: ['ORG_ID'] }
  assert.equal(classifyTemplateAuthGroup(oauthWithExtra), 'oauth')
  assert.deepEqual(
    partitionCatalogTemplates([oauthWithExtra]).oauth.map((x) => x.id),
    ['notion'],
  )

  // P2-06: resolveCatalogCategories honors server categories and preserves order
  const dynamicCats = resolveCatalogCategories([
    { id: 'ai_agents', name: 'AI 代理', enName: 'AI Agents', order: 2 },
    { id: 'workspace', name: '办公', enName: 'Workspace', order: 1 },
  ])
  assert.deepEqual(dynamicCats.map((c) => c.id), ['workspace', 'ai_agents'])
  assert.equal(formatMcpCategoryLabel('ai_agents', true, dynamicCats), 'AI Agents')

  // P1-10: validateRemoteMcpUrl rejects commands, embedded credentials, and non-loopback HTTP
  assert.equal(validateRemoteMcpUrl('https://mcp.notion.com/mcp', true), null)
  assert.equal(validateRemoteMcpUrl('http://127.0.0.1:8787/mcp', true), null)
  assert.equal(validateRemoteMcpUrl('http://localhost:3000/mcp', true), null)
  assert.ok(validateRemoteMcpUrl('npx -y @foo/bar', true))
  assert.ok(validateRemoteMcpUrl('http://example.com/mcp', true))
  assert.ok(validateRemoteMcpUrl('https://user:pass@mcp.example.com/mcp', true))
  assert.ok(validateRemoteMcpUrl('file:///etc/passwd', true))

  // Refreshing OAuth state & Google granted count status
  const refreshingItem = {
    ...makeBaseExternalItem(),
    id: 'mcp_linear',
    owner: 'hsocial',
    transport: 'http',
    authMode: 'oauth',
    oauth: { supported: true, state: 'refreshing', expiresAt: null, hasCustomClient: false, hasRefreshToken: true },
    actions: { ...makeBaseExternalItem().actions, canOAuth: true },
  }
  assert.deepEqual(formatQuietRowStatus(refreshingItem, null, false), {
    tone: 'warn',
    label: '刷新授权中…',
    action: null,
  })

  const googleItem = { ...makeBaseExternalItem(), id: 'google', owner: 'builtin', transport: 'builtin' }
  const googleStatus = {
    available: true,
    connected: true,
    expired: false,
    signingIn: false,
    email: 'me@example.com',
    services: [
      { id: 'gmail', name: 'Gmail', description: '', granted: true, enabled: true },
      { id: 'forms', name: 'Forms', description: '', granted: true, enabled: true },
      { id: 'youtube', name: 'YouTube', description: '', granted: false, enabled: false },
    ],
  }
  assert.deepEqual(formatQuietRowStatus(googleItem, googleStatus, false), {
    tone: 'ok',
    label: '已连接 · 2 项服务',
    action: null,
  })

  // Source contracts for P0-07, P1-07, P1-09, P1-10, P1-11, P2-02, P2-04, P2-05, Sync & Google Suite
  const mcpCenterSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpCenterView.tsx'), 'utf8')
  const mcpDetailSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpDetailView.tsx'), 'utf8')
  const mcpDiscoverSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpDiscoverView.tsx'), 'utf8')
  const mcpAddSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpAddDialog.tsx'), 'utf8')
  const mcpSyncSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/mcp/McpSyncModal.tsx'), 'utf8')

  assert.ok(mcpCenterSrc.includes("'mcp.syncToPeers'"), 'McpCenterView wires cross-device sync RPC')
  assert.ok(mcpCenterSrc.includes("'mcp.oauthUrl'"), 'McpCenterView fetches active OAuth URL via local-only RPC (P2-02)')
  assert.ok(mcpCenterSrc.includes("'google.setServices'"), 'McpCenterView wires Google per-service control')
  assert.ok(mcpCenterSrc.includes('snapshotSeqRef') && mcpCenterSrc.includes('McpSyncModal'), 'McpCenterView guards cross-host races and renders sync modal')
  assert.ok(mcpCenterSrc.includes('e.target !== e.currentTarget'), 'Row keydown ignores nested controls (P2-04)')
  assert.ok(mcpDetailSrc.includes('headerKeys') && mcpDetailSrc.includes('onGoogleSetServices'), 'McpDetailView supports HTTP header secrets and Google suite toggles')
  assert.ok(!mcpDetailSrc.includes('oauth.signingInUrl'), 'McpDetailView must not read signingInUrl from snapshot (P2-02)')
  assert.ok(mcpDiscoverSrc.includes('isTrustedOfficialTemplate') && mcpDiscoverSrc.includes('resolveCatalogCategories'), 'McpDiscoverView isolates untrusted templates and uses server categories')
  assert.ok(mcpAddSrc.includes('validateRemoteMcpUrl') && mcpAddSrc.includes('expectedTransport') && mcpAddSrc.includes('previewKey'), 'McpAddDialog enforces URL & transport validation and blocks stale preview submits')
  assert.ok(mcpSyncSrc.includes('canRemoteOAuth') && mcpSyncSrc.includes('onStartRemoteOAuth'), 'McpSyncModal supports post-sync remote OAuth proxy action')
})
