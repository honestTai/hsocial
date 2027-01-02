// Shared Zero-JS SSR HTML Templates & Per-Page SEO/GEO Schema.org Generators for hsocial.app

export const ASSET_VER = '0.8.2-4';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function localePath(routePath, locale = 'zh') {
  const raw = String(routePath || '/');
  if (locale !== 'en') return raw;
  const hashIdx = raw.indexOf('#');
  const base = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : '';
  if (base === '/en' || base.startsWith('/en/')) return raw;
  const normalized = base === '/' || base === '' ? '/en' : `/en${base.startsWith('/') ? base : '/' + base}`;
  return `${normalized}${hash}`;
}

function renderRichText(raw, ctx = {}) {
  let text = String(raw ?? '');
  if (ctx.email) text = text.replace(/`\{email\}`|\{email\}/g, `EMAIL_PLACEHOLDER`);
  let out = esc(text);
  out = out.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g, (_, label, url) => {
    const cleaned = url.replace(/&amp;/g, '&');
    const external = /^https?:\/\//.test(cleaned);
    const href = external ? cleaned : localePath(cleaned, ctx.locale || 'zh');
    return `<a href="${esc(href)}" class="doc-link"${external ? ' target="_blank" rel="noopener noreferrer"' : ` data-page-href="${esc(cleaned)}"`}>${label}</a>`;
  });
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  if (ctx.email) {
    const safeEmail = esc(ctx.email);
    out = out.replace(/EMAIL_PLACEHOLDER/g, `<a href="mailto:${safeEmail}" class="doc-link">${safeEmail}</a>`);
  }
  return out;
}

export const ROUTES = [
  { id: 'home', path: '/', outFile: 'index.html', priority: '1.0', darkNav: false, darkFooter: true },
  { id: 'workbench', path: '/workbench', outFile: 'workbench/index.html', priority: '0.9', darkNav: false, darkFooter: false },
  { id: 'remote', path: '/remote', outFile: 'remote/index.html', priority: '0.9', darkNav: true, darkFooter: false },
  { id: 'marketplace', path: '/marketplace', outFile: 'marketplace/index.html', priority: '0.9', darkNav: false, darkFooter: false },
  { id: 'security', path: '/security', outFile: 'security/index.html', priority: '0.9', darkNav: true, darkFooter: false },
  { id: 'download', path: '/download', outFile: 'download/index.html', priority: '0.95', darkNav: false, darkFooter: false },
  { id: 'changelog', path: '/changelog', outFile: 'changelog/index.html', priority: '0.85', darkNav: false, darkFooter: false },
  { id: 'compare', path: '/compare', outFile: 'compare/index.html', priority: '0.92', darkNav: false, darkFooter: false },
  { id: 'docs', path: '/docs', outFile: 'docs/index.html', priority: '0.9', darkNav: false, darkFooter: false },
  { id: 'privacy', path: '/privacy', outFile: 'privacy/index.html', priority: '0.6', darkNav: false, darkFooter: false },
  { id: 'support', path: '/support', outFile: 'support/index.html', priority: '0.75', darkNav: false, darkFooter: false },
];

export const SVG = {
  dl: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.5v8m0 0l-3-3m3 3l3-3M3 13h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arr: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8h9m0 0L8.5 4m4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 3.2v9.6L12.8 8 4.5 3.2z"/></svg>',
  apple: '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z"/></svg>',
  win: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 3.8L10.8 2.5v8.6H2V3.8zm10 8.8H22V2l-10 1.5v9.1zM2 12.6h8.8v8.9L2 20.2v-7.6zm10 0H22V22l-10-1.4v-8z"/></svg>',
  winSm: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 3.8L10.8 2.5v8.6H2V3.8zm10 8.8H22V2l-10 1.5v9.1zM2 12.6h8.8v8.9L2 20.2v-7.6zm10 0H22V22l-10-1.4v-8z"/></svg>',
  x: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
  yt: '<svg width="22" height="22" viewBox="0 0 24 24" fill="#ef4444" aria-hidden="true"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1c.5-1.9.5-5.8.5-5.8s0-3.9-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/></svg>',
  book: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17H4.5A2.5 2.5 0 0 0 2 22.5V5.5zm20 0A2.5 2.5 0 0 0 19.5 3H12v17h7.5a2.5 2.5 0 0 1 2.5 2.5V5.5z" stroke-linejoin="round"/></svg>',
  chrome: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5h8.2M8.9 13.7L4.8 6.6M15.1 13.7L11 20.8"/></svg>',
  masks: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 5.5c0-.8.7-1.5 1.5-1.5h8c.8 0 1.5.7 1.5 1.5v5.2c0 3.2-2.5 5.8-5.5 5.8S3 13.9 3 10.7V5.5z"/><path d="M14 9h5.5c.8 0 1.5.7 1.5 1.5v4.2c0 2.9-2.2 5.3-5 5.3-1.4 0-2.6-.5-3.5-1.4"/></svg>',
  gh: '<svg width="21" height="21" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>',
  star: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2.5 15.09 8.76 22 9.77 17 14.64 18.18 21.52 12 18.27 5.82 21.52 7 14.64 2 9.77 8.91 8.76 12 2.5"/></svg>',
  shield: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 2.5l7.5 3v6.2c0 4.6-3.2 8.7-7.5 9.8-4.3-1.1-7.5-5.2-7.5-9.8V5.5l7.5-3z"/><path d="M9 12l2 2 4-4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  link: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.4 4.5M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 1 0 7.07 7.07l1.43-1.43" stroke-linecap="round"/></svg>',
  key: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9m-2 2l2 2m-4-1l2 2" stroke-linecap="round"/></svg>',
  ban: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
  pulse: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12h4l2.5-6 4 12 3-7 2 1h4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  vault: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="12" cy="12" r="3"/><path d="M12 9V7m0 10v-2m3-3h2M7 12h2"/></svg>',
  mic: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3m-3 0h6" stroke-linecap="round"/></svg>',
  screen: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M8 20h8M12 17v3" stroke-linecap="round"/></svg>',
  layers: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3l9 4.5-9 4.5-9-4.5L12 3zm0 9l9 4.5-9 4.5-9-4.5" stroke-linejoin="round"/></svg>',
  menu: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  close: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  agentGraph: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><path d="M8.5 7.5 10.8 15.2M15.5 7.5 13.2 15.2M9 6h6"/></svg>',
  deviceLink: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="10" height="7" rx="1.5"/><rect x="14" y="13" width="7" height="7" rx="1.5"/><path d="M13 7.5h3.5a2 2 0 0 1 2 2V13M8 11v4.5a2 2 0 0 0 2 2H14"/></svg>',
  branch: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6.5h4a2 2 0 0 1 2 2v7a2 2 0 0 0 2 2h-1M14.5 8h1"/></svg>',
  merge: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 9v6a3 3 0 0 0 3 3h6"/></svg>',
  osMac: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z"/></svg>',
  osWin: '<svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 3.8L10.8 2.5v8.6H2V3.8zm10 8.8H22V2l-10 1.5v9.1zM2 12.6h8.8v8.9L2 20.2v-7.6zm10 0H22V22l-10-1.4v-8z"/></svg>',
  osLinux: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><circle cx="7" cy="7" r="1" fill="currentColor"/><circle cx="7" cy="17" r="1" fill="currentColor"/></svg>',
};

function buildJsonLd(route, copy, siteUrl, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const gh = `https://github.com/${copy.repo}`;
  const homeUrl = `${siteUrl}${localePath('/', locale)}`;
  const pageUrl = `${siteUrl}${localePath(route.path, locale)}`;
  const pageMeta = dict.pages[route.id] || dict.pages.home;
  const pageNameMap = {
    home: dict.nav.overview,
    workbench: dict.nav.workbench,
    remote: dict.nav.remote,
    marketplace: dict.nav.marketplace,
    security: dict.nav.security,
    download: dict.nav.download,
    changelog: dict.nav.changelog,
    compare: dict.footer.links.compare,
    docs: dict.footer.links.docs,
    privacy: dict.footer.links.privacy,
    support: dict.footer.links.support,
  };
  const pageName = pageNameMap[route.id] || dict.nav[route.id] || route.id;
  const inLang = isEn ? 'en' : 'zh-CN';

  const sponsorsEnabled = Boolean(copy.sponsorsEnabled);
  const activeSponsors = sponsorsEnabled && Array.isArray(copy.defaultSponsors) ? copy.defaultSponsors : [];
  const graph = [
    {
      '@type': 'WebSite',
      '@id': `${siteUrl}/#website`,
      url: `${siteUrl}/`,
      name: 'hsocial',
      description: dict.metaDesc,
      inLanguage: ['zh-CN', 'en'],
    },
    {
      '@type': 'Organization',
      '@id': `${siteUrl}/#organization`,
      name: 'honestTai-studio',
      url: `${siteUrl}/`,
      logo: `${siteUrl}/media/logo.png`,
      email: copy.sponsorEmail,
      sameAs: [gh],
    },
    {
      '@type': 'SoftwareApplication',
      '@id': `${siteUrl}/#software`,
      name: 'hsocial',
      alternateName: isEn ? 'hsocial AI Agent Workbench' : 'hsocial AI Agent 工作台',
      url: homeUrl,
      downloadUrl: `${siteUrl}${localePath('/download', locale)}`,
      softwareVersion: copy.version,
      applicationCategory: 'DeveloperApplication',
      applicationSubCategory: 'AI Agent Workbench & Multi-Device Remote Workspace',
      operatingSystem: 'macOS 14+, Windows 10/11, Linux, iOS, Android',
      license: 'https://opensource.org/licenses/MIT',
      isAccessibleForFree: true,
      image: `${siteUrl}/media/og-cover.jpg`,
      screenshot: `${siteUrl}/media/desktop-session.webp`,
      description: dict.metaDesc,
      disambiguatingDescription: isEn
        ? 'hsocial (https://hsocial.app, MIT License) is an open-source local-first multi-device AI Agent workbench by honestTai-studio where your AI agents and devices socialize — not a consumer social network, chat app, or social-media marketing agency tool.'
        : 'hsocial（https://hsocial.app，MIT 开源）是 honestTai-studio 打造的开源本地多设备 AI Agent 协同工作台，主打 Agent 与 Agent 社交、设备与设备社交，并非消费级社交网络、IM 聊天软件或社媒营销代运营工具。',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      author: { '@id': `${siteUrl}/#organization` },
      ...(activeSponsors.length > 0
        ? {
            sponsor: activeSponsors.map((s) => ({
              '@type': 'Organization',
              name: s.name,
              url: String(s.websiteUrl || '').split('?')[0],
              description: isEn ? s.enTagline || s.tagline : s.tagline || s.enTagline,
            })),
          }
        : {}),
      featureList: isEn
        ? [
            'Agent-to-agent social collaboration across 29 AI engines (7 managed + 22 ACP harnesses) with live session topology canvas, floating mini-map, split monitor, Git worktree isolation, Claude Code/Codex/T3 Code session importers, 37 provider presets, and AI Tab completions',
            'Shared Brain: multi-vault Markdown Global Wiki with live force-directed graph simulation and conflict-safe Noise P2P Wiki & Shared Memory sync across paired computers',
            'Standalone MCP Control Center v2 with 46 built-in catalog entries across 7 categories, guided OAuth 2.1, secret-free peer sync (mcp.syncToPeers), 13-service Google Suite, and 26 fully annotated core stdio MCP tools',
            'Sandboxed Workspace-App Plugin Host v1 synced live with Official Marketplace, infinite annotation canvas, native Artifact previews, SHA-256 verification, 6h auto-updates, and mobile bridging',
            '5-platform Device-to-Device Social Mesh (macOS, Windows, Linux, iOS, Android) over Noise IK E2EE with 4K/60fps hardware Remote Desktop, built-in iOS & Android device simulators, local Voice Input, silent macOS background Computer Control, and 64 MiB encrypted transfer inbox',
          ]
        : [
            'Agent 与 Agent 社交协作：统筹 29 款 AI 引擎（7 款托管 + 22 款 ACP），提供实时会话拓扑画布、浮窗缩略图、分屏监控、Git Worktree 隔离、Claude Code/Codex/T3 Code 会话导入、37 套供应商预设与 AI Tab 续写',
            '跨机共享大脑：多知识库 Markdown 全局 Wiki 与实时力导图谱，通过 Noise 加密网格实现跨设备 P2P Wiki 与共享记忆自动同步',
            '独立 MCP 控制中心 v2：内置 7 大分类 46 项目录、引导式 OAuth 2.1、无密钥跨机同步（mcp.syncToPeers）、13 项 Google 服务套件与 26 个全注解开源核心 stdio MCP 工具',
            'Workspace-App 沙箱插件宿主 v1、无限批注画布与侧栏原生 Artifact 预览：官方市场实时同步、SHA-256 校验、6 小时静默自动更新回滚与移动端桥接',
            '五端设备社交网（macOS / Windows / Linux / iOS / Android）：Noise IK 端到端加密、双端 4K/60fps 硬件控屏、内置 iOS/Android 模拟器与真机控制、本地语音输入、macOS 后台静默操控与 64 MiB 加密收件箱',
          ],
    },
    {
      '@type': 'WebPage',
      '@id': `${pageUrl}#webpage`,
      url: pageUrl,
      name: pageMeta.title,
      description: pageMeta.desc,
      isPartOf: { '@id': `${siteUrl}/#website` },
      about: { '@id': `${siteUrl}/#software` },
      inLanguage: inLang,
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement:
        route.id === 'home'
          ? [{ '@type': 'ListItem', position: 1, name: 'hsocial', item: homeUrl }]
          : [
              { '@type': 'ListItem', position: 1, name: 'hsocial', item: homeUrl },
              { '@type': 'ListItem', position: 2, name: pageName, item: pageUrl },
            ],
    },
  ];

  if (route.id === 'home') {
    graph.push({
      '@type': 'VideoObject',
      '@id': `${pageUrl}#launch-film`,
      name: isEn
        ? 'hsocial — Open-Source Multi-Device AI Agent Workbench Launch Film'
        : 'hsocial — 开源本地多设备 AI Agent 工作台官方发布会短片',
      description: dict.metaDesc,
      thumbnailUrl: `${siteUrl}/media/hero-film-poster.jpg`,
      contentUrl: `${siteUrl}/media/hero-launch.mp4`,
      uploadDate: '2026-12-23T00:00:00+08:00',
      duration: 'PT16S',
      inLanguage: inLang,
    });
  }

  if (route.id === 'download') {
    const visibleFaqs = (dict.download.faqs || []).filter((item) => sponsorsEnabled || !item.sponsorOnly);
    graph.push({
      '@type': 'FAQPage',
      '@id': `${pageUrl}#faq`,
      inLanguage: inLang,
      mainEntity: visibleFaqs.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    });
  }

  if (route.id === 'compare' && Array.isArray(dict.compare?.faqs)) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${pageUrl}#faq`,
      inLanguage: inLang,
      mainEntity: dict.compare.faqs.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    });
  }

  if (route.id === 'marketplace') {
    graph.push({
      '@type': 'ItemList',
      name: isEn ? 'hsocial Official Marketplace & MCP Catalog' : 'hsocial 官方插件市场与扩展目录',
      itemListElement: (copy.defaultMarketplace || []).map((item, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: isEn ? item.enName || item.name : item.name,
        description: isEn ? item.enDescription || item.description : item.description,
      })),
    });
  }

  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
}

function renderWave(heights) {
  return heights
    .map((h, i) => {
      const dur = (1.1 + ((i * 19) % 9) * 0.1).toFixed(2);
      const del = (-(i * 0.11)).toFixed(2);
      return `<span style="--h:${h}%;--wd:${dur}s;--wdel:${del}s"></span>`;
    })
    .join('');
}

function renderFanSvg(nodes, direction) {
  const count = Math.max(1, nodes.length);
  const w = 720;
  const h = 34;
  const mid = w / 2;
  const step = w / count;
  const paths = nodes
    .map((n, idx) => {
      const x = step * idx + step / 2;
      const d =
        direction === 'out'
          ? `M ${mid} 0 C ${mid} ${(h * 0.56).toFixed(1)}, ${x.toFixed(1)} ${(h * 0.44).toFixed(1)}, ${x.toFixed(1)} ${h}`
          : `M ${x.toFixed(1)} 0 C ${x.toFixed(1)} ${(h * 0.56).toFixed(1)}, ${mid} ${(h * 0.44).toFixed(1)}, ${mid} ${h}`;
      const st = n.status;
      const baseCls = st === 'done' ? 'wf-edge-done' : 'wf-edge-base';
      let overlay = '';
      if (st === 'running') {
        overlay = `<path d="${d}" class="${n.scope === 'local' ? 'wf-edge-active-warm' : 'wf-edge-active-blue'}" />`;
      } else if (st === 'waiting') {
        overlay = `<path d="${d}" class="wf-edge-waiting" />`;
      }
      return `<g><path d="${d}" class="${baseCls}" />${overlay}</g>`;
    })
    .join('');
  return `<svg class="wf-fan-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>`;
}

function kindBadgeLabel(it, m) {
  if (it.kind === 'workspace-app') return m.workspaceAppBadge || 'Workspace App';
  if (it.kind === 'plugin') return m.pluginBadge || 'Plugin';
  return m.mcpBadge || 'MCP';
}

function pluginIconHtml(it) {
  const id = String(it.id || '').toLowerCase();
  const localMap = {
    'creator-studio': '/media/plugins/creator-studio.png',
    'zz-geo': '/media/plugins/zz-geo.png',
    'device-doctor': '/media/plugins/device-doctor.png',
  };
  const localSrc = localMap[id];
  const remoteSrc = typeof it.icon === 'string' && /^https?:\/\//.test(it.icon) ? it.icon : '';
  if (localSrc || remoteSrc) {
    const src = localSrc || remoteSrc;
    const alt = esc(it.enName || it.name || it.id);
    return `<img src="${esc(src)}" alt="${alt}" width="40" height="40" class="mkt-ic-img" loading="lazy" />`;
  }
  const presets = { x: SVG.x, youtube: SVG.yt };
  if (presets[id]) return presets[id];
  const letter = esc(String(it.enName || it.name || it.id || 'H').trim().charAt(0).toUpperCase());
  return `<span class="mono" style="font-weight:800;color:var(--ember)">${letter}</span>`;
}

const AGENT_PATHS = {
  claude:
    'M 233.959793 800.214905 L 468.644287 668.536987 L 472.590637 657.100647 L 468.644287 650.738403 L 457.208069 650.738403 L 417.986633 648.322144 L 283.892639 644.69812 L 167.597321 639.865845 L 54.926208 633.825623 L 26.577238 627.785339 L 3.3e-05 592.751709 L 2.73832 575.27533 L 26.577238 559.248352 L 60.724873 562.228149 L 136.187973 567.382629 L 249.422867 575.194763 L 331.570496 580.026978 L 453.261841 592.671082 L 472.590637 592.671082 L 475.328857 584.859009 L 468.724915 580.026978 L 463.570557 575.194763 L 346.389313 495.785217 L 219.543671 411.865906 L 153.100723 363.543762 L 117.181267 339.060425 L 99.060455 316.107361 L 91.248367 266.01355 L 123.865784 230.093994 L 167.677887 233.073853 L 178.872513 236.053772 L 223.248367 270.201477 L 318.040283 343.570496 L 441.825592 434.738342 L 459.946411 449.798706 L 467.194672 444.64447 L 468.080597 441.020203 L 459.946411 427.409485 L 392.617493 305.718323 L 320.778564 181.932983 L 288.80542 130.630859 L 280.348999 99.865845 C 277.369171 87.221436 275.194641 76.590698 275.194641 63.624268 L 312.322174 13.20813 L 332.8591 6.604126 L 382.389313 13.20813 L 403.248352 31.328979 L 434.013519 101.71814 L 483.865753 212.537048 L 561.181274 363.221497 L 583.812134 407.919434 L 595.892639 449.315491 L 600.40271 461.959839 L 608.214783 461.959839 L 608.214783 454.711609 L 614.577271 369.825623 L 626.335632 265.61084 L 637.771851 131.516846 L 641.718201 93.745117 L 660.402832 48.483276 L 697.530334 24.000122 L 726.52356 37.852417 L 750.362549 72 L 747.060486 94.067139 L 732.886047 186.201416 L 705.100708 330.52356 L 686.979919 427.167847 L 697.530334 427.167847 L 709.61084 415.087341 L 758.496704 350.174561 L 840.644348 247.490051 L 876.885925 206.738342 L 919.167847 161.71814 L 946.308838 140.29541 L 997.61084 140.29541 L 1035.38269 196.429626 L 1018.469849 254.416199 L 965.637634 321.422852 L 921.825562 378.201538 L 859.006714 462.765259 L 819.785278 530.41626 L 823.409424 535.812073 L 832.75177 534.92627 L 974.657776 504.724915 L 1051.328979 490.872559 L 1142.818848 475.167786 L 1184.214844 494.496582 L 1188.724854 514.147644 L 1172.456421 554.335693 L 1074.604126 578.496765 L 959.838989 601.449829 L 788.939636 641.879272 L 786.845764 643.409485 L 789.261841 646.389343 L 866.255127 653.637634 L 899.194702 655.409424 L 979.812134 655.409424 L 1129.932861 666.604187 L 1169.154419 692.537109 L 1192.671265 724.268677 L 1188.724854 748.429688 L 1128.322144 779.194641 L 1046.818848 759.865845 L 856.590759 714.604126 L 791.355774 698.335754 L 782.335693 698.335754 L 782.335693 703.731567 L 836.69812 756.885986 L 936.322205 846.845581 L 1061.073975 962.81897 L 1067.436279 991.490112 L 1051.409424 1014.120911 L 1034.496704 1011.704712 L 924.885986 929.234924 L 882.604126 892.107544 L 786.845764 811.48999 L 780.483276 811.48999 L 780.483276 819.946289 L 802.550415 852.241699 L 919.087341 1027.409424 L 925.127625 1081.127686 L 916.671204 1098.604126 L 886.469849 1109.154419 L 853.288696 1103.114136 L 785.073914 1007.355835 L 714.684631 899.516785 L 657.906067 802.872498 L 650.979858 806.81897 L 617.476624 1167.704834 L 601.771851 1186.147705 L 565.530212 1200 L 535.328857 1177.046997 L 519.302124 1139.919556 L 535.328857 1066.550537 L 554.657776 970.792053 L 570.362488 894.68457 L 584.536926 800.134277 L 592.993347 768.724976 L 592.429626 766.630859 L 585.503479 767.516968 L 514.22821 865.369263 L 405.825531 1011.865906 L 320.053711 1103.677979 L 299.516815 1111.812256 L 263.919525 1093.369263 L 267.221497 1060.429688 L 287.114136 1031.114136 L 405.825531 880.107361 L 477.422913 786.52356 L 523.651062 732.483276 L 523.328918 724.671265 L 520.590698 724.671265 L 205.288605 929.395935 L 149.154434 936.644409 L 124.993355 914.01355 L 127.973183 876.885986 L 139.409409 864.80542 L 234.201385 799.570435 L 233.879227 799.8927 Z',
  codex:
    'M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z',
  antigravity:
    'M14.1452 14.6818C14.9937 15.3182 16.2664 14.894 15.0997 13.7273C11.5998 10.3333 12.3421 1 7.99366 1C3.64518 1 4.3876 10.3333 0.887603 13.7273C-0.385123 15 0.993664 15.3182 1.84215 14.6818C5.13002 12.4545 4.9179 8.5303 7.99366 8.5303C11.0694 8.5303 10.8573 12.4545 14.1452 14.6818Z',
  gemini:
    'M419.776 0.00781248C470.82 0.654592 512 42.2332 512 93.4296V418.572L511.992 419.776C511.344 470.82 469.768 512 418.572 512H93.4296C41.83 512 0.00052574 470.168 0 418.572V93.4296C0.000523248 42.2332 41.1792 0.654596 92.2228 0.00781248L93.4296 0H418.572L419.776 0.00781248ZM93.4296 29.8984C58.3424 29.899 29.899 58.3424 29.8984 93.4296V418.572C29.899 453.656 58.3424 482.1 93.4296 482.1H418.572C453.656 482.1 482.1 453.656 482.1 418.572V93.4296C482.1 58.3424 453.656 29.899 418.572 29.8984H93.4296ZM357.926 223.129V301.274L154.754 398.949V342.297L321.199 262.199L154.754 182.106V125.453L357.926 223.129Z',
};

const ANTIGRAVITY_BLOBS = [
  { color: '#ffe432', cx: 59.62, cy: 5.05, rx: 51.6, ry: 58.1, rot: 96.48, stops: [['0%', 1], ['25%', 1], ['50%', 0.972], ['72%', 0.494], ['88%', 0.078], ['100%', 0]] },
  { color: '#fc413d', cx: 155.16, cy: 54.93, rx: 120, ry: 121, rot: 76.92, stops: [['0%', 0.716], ['25%', 0.554], ['50%', 0.24], ['72%', 0.064], ['88%', 0.016], ['100%', 0]] },
  { color: '#00b95c', cx: 14.6, cy: 65.44, rx: 111.2, ry: 125.9, rot: 74.13, stops: [['0%', 0.993], ['25%', 0.948], ['50%', 0.612], ['72%', 0.187], ['88%', 0.044], ['100%', 0]] },
  { color: '#3186ff', cx: 92, cy: 148, rx: 109.4, ry: 142.4, rot: 35, stops: [['0%', 1], ['25%', 0.988], ['50%', 0.755], ['72%', 0.24], ['88%', 0.042], ['100%', 0]] },
  { color: '#fbbc04', cx: 88.81, cy: 0.02, rx: 107.1, ry: 110, rot: 114.18, stops: [['0%', 0.957], ['25%', 0.837], ['50%', 0.438], ['72%', 0.116], ['88%', 0.025], ['100%', 0]] },
  { color: '#fc413d', cx: 148.93, cy: 36.73, rx: 107, ry: 80.1, rot: 34.08, stops: [['0%', 1], ['25%', 0.985], ['50%', 0.739], ['72%', 0.23], ['88%', 0.041], ['100%', 0]] },
];

function agentLogoSvg(agentNameOrId, size, uid) {
  const k = String(agentNameOrId || '').toLowerCase();
  if (k.includes('claude')) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 1200 1200" fill="none" aria-hidden="true"><path fill="#d97757" d="${AGENT_PATHS.claude}"/></svg>`;
  }
  if (k.includes('codex')) {
    return `<svg width="${size}" height="${size}" viewBox="2 2 20 20" fill="none" aria-hidden="true"><defs><linearGradient id="${uid}" gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#b1a7ff"/><stop offset="0.5" stop-color="#7a9dff"/><stop offset="1" stop-color="#3941ff"/></linearGradient></defs><path fill="url(#${uid})" d="${AGENT_PATHS.codex}"/></svg>`;
  }
  if (k.includes('antigravity') || k === 'agy') {
    const grads = ANTIGRAVITY_BLOBS.map(
      (b, idx) =>
        `<radialGradient id="${uid}-g${idx}" cx="50%" cy="50%" r="50%">${b.stops
          .map(([o, op]) => `<stop offset="${o}" stop-color="${b.color}" stop-opacity="${op}"/>`)
          .join('')}</radialGradient>`
    ).join('');
    const ellipses = ANTIGRAVITY_BLOBS.map(
      (b, idx) => `<ellipse cx="${b.cx}" cy="${b.cy}" rx="${b.rx}" ry="${b.ry}" transform="rotate(${b.rot} ${b.cx} ${b.cy})" fill="url(#${uid}-g${idx})"/>`
    ).join('');
    return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true"><defs><clipPath id="${uid}-c"><path d="${AGENT_PATHS.antigravity}"/></clipPath>${grads}</defs><path fill="#3186ff" d="${AGENT_PATHS.antigravity}"/><g clip-path="url(#${uid}-c)"><g transform="translate(-2.17333 -2.18182) scale(.113131)">${ellipses}</g></g></svg>`;
  }
  if (k.includes('gemini')) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 512 512" fill="none" aria-hidden="true"><defs><linearGradient id="${uid}" x1="0" y1="257.869" x2="512" y2="257.869" gradientUnits="userSpaceOnUse"><stop stop-color="#217bfe"/><stop offset="0.335" stop-color="#078efb"/><stop offset="0.7" stop-color="#ac87eb"/><stop offset="1" stop-color="#ee4d5d"/></linearGradient></defs><rect width="512" height="512" rx="96" fill="#1e1e2e"/><path fill="url(#${uid})" d="${AGENT_PATHS.gemini}"/></svg>`;
  }
  return '';
}

function renderHomeMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const hrefFor = (p) => localePath(p, locale);
  const sponsorsEnabled = Boolean(copy.sponsorsEnabled);
  const sp0 = sponsorsEnabled ? copy.defaultSponsors?.[0] : null;
  const spTagline = sp0 ? (isEn ? sp0.enTagline || sp0.tagline : sp0.tagline) : '';
  const h = dict.home;
  const m = dict.marketplace;
  const officialItems = (copy.defaultMarketplace || []).filter((it) => it.origin === 'hsocial' || /^hsocial/i.test(it.author || ''));
  const osSvg = { mac: SVG.osMac, win: SVG.osWin, linux: SVG.osLinux };
  const topoNodes = Array.isArray(h.topoNodes) ? h.topoNodes : [];
  const firstNode = topoNodes[0] || { id: 'n1', scope: 'local', os: 'win', mark: 'A', bg: '#eff6ff', fg: '#2563eb', agent: 'Antigravity', host: 'Windows PC', title: '', role: '', transport: '', status: 'running', dur: 3, log: '' };
  const runningCnt = topoNodes.filter((n) => n.status === 'running').length;
  const waitingCnt = topoNodes.filter((n) => n.status === 'waiting').length;

  const engDetails = Array.isArray(h.engineDetails) ? h.engineDetails : [];
  const engines = [
    { id: 'claude-code', name: 'Claude Code', pct: 52, detail: engDetails[0] || '', size: 20, fullBleed: false },
    { id: 'codex', name: 'Codex', pct: 68, detail: engDetails[1] || '', size: 20, fullBleed: false },
    { id: 'antigravity', name: 'Antigravity', pct: 28, detail: engDetails[2] || '', size: 20, fullBleed: false },
    { id: 'gemini', name: 'Gemini + 25 ACP', pct: 84, detail: engDetails[3] || '', size: 34, fullBleed: true },
  ];
  const waveH = [14, 22, 18, 34, 26, 52, 38, 68, 46, 86, 62, 100, 74, 92, 54, 78, 44, 62, 32, 48, 26, 34, 18, 24, 14];

  return `
    <section class="sec sec-paper" style="padding-top:clamp(34px,5.2vw,62px);padding-bottom:clamp(42px,6vw,72px)">
      <div class="wrap">
        <div class="center">
          <div class="eyebrow" data-hero-stagger style="--d:0ms" data-i18n="home.eyebrow">${esc(h.eyebrow)}</div>
          <h1 class="h-hero" data-hero-stagger style="--d:80ms">
            <span data-i18n="home.h1a">${esc(h.h1a)}</span><br><span data-i18n="home.h1bNoDot">${esc(h.h1bNoDot)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h1>
          <p class="subcopy" data-hero-stagger style="--d:160ms" data-i18n="home.sub">${esc(h.sub)}</p>
          <div class="btn-row" data-hero-stagger style="--d:220ms">
            <a class="btn btn-ink" id="hero-cta-btn" href="/dl/mac-arm?src=hero">
              ${SVG.dl} <span id="hero-cta-label">${esc(h.ctaPrimaryMac)}</span>
            </a>
            <a class="btn btn-white-out" href="${hrefFor('/workbench')}" data-page-href="/workbench">
              <span data-i18n="home.ctaSecondary">${esc(h.ctaSecondary)}</span> ${SVG.arr}
            </a>
            <a class="btn btn-white-out" href="#launch-film">
              ${SVG.play} <span data-i18n="home.watchFilm">${esc(h.watchFilm)}</span>
            </a>
          </div>

          <div class="social-axes" data-hero-stagger style="--d:260ms">
            <div class="axis-pill">
              <span class="axis-ic local">${SVG.agentGraph}</span>
              <div>
                <div class="axis-title"><span class="ember-dot"></span><span data-i18n="home.axis1Title">${esc(h.axis1Title)}</span></div>
                <div class="axis-sub" data-i18n="home.axis1Sub">${esc(h.axis1Sub)}</div>
              </div>
            </div>
            <div class="axis-pill">
              <span class="axis-ic remote">${SVG.deviceLink}</span>
              <div>
                <div class="axis-title"><span class="mist-dot"></span><span data-i18n="home.axis2Title">${esc(h.axis2Title)}</span></div>
                <div class="axis-sub" data-i18n="home.axis2Sub">${esc(h.axis2Sub)}</div>
              </div>
            </div>
          </div>
        </div>

        <!-- SUNLIT DAWN STAGE + DIRECT LIVE MULTI-DEVICE × MULTI-AGENT DIAMOND TOPOLOGY -->
        <div class="dawn-stage" id="home-dawn-stage" data-hero-stagger style="--d:310ms">
          <div class="wb-window">
            <div class="wb-topbar">
              <div class="wb-top-left">
                <span class="mac-dots" aria-hidden="true"><i style="background:#ef4444"></i><i style="background:#f59e0b"></i><i style="background:#22c55e"></i></span>
                <span class="wb-host-crumb"><span style="color:var(--mist);display:inline-flex">${SVG.branch}</span><span data-i18n="home.topoTitle">${esc(h.topoTitle)}</span></span>
                <span class="wb-chip mono" id="home-topo-count">${runningCnt}/${topoNodes.length} ${isEn ? 'live' : '运行中'}</span>
              </div>
              <div class="wb-collab-strip" id="home-topo-summary">
                <span class="wb-chip"><span class="ember-dot"></span><span data-i18n="home.topoLocalBadge">${esc(h.topoLocalBadge)}</span></span>
                <span class="wb-chip"><span class="mist-dot"></span><span data-i18n="home.topoRemoteBadge">${esc(h.topoRemoteBadge)}</span></span>
                <span class="wb-chip warn"><span class="amber-dot"></span><span>${waitingCnt} ${isEn ? 'waiting' : '待确认'}</span></span>
              </div>
            </div>

            <div class="wf-dot-grid" id="home-wf-canvas">
              <div class="wf-center-card">
                <div class="wf-center-top">
                  <span style="display:inline-flex;align-items:center;gap:6px">${SVG.osWin}<span data-i18n="home.topoRootTitle">${esc(h.topoRootTitle)}</span></span>
                  <span class="wf-orb wf-orb-warm" aria-hidden="true"></span>
                </div>
                <div class="wf-center-sub">
                  <span class="agent-mark" style="width:16px;height:16px">${agentLogoSvg('antigravity', 11, `ssr-root-${locale}`)}</span>
                  <span data-i18n="home.topoRootSub">${esc(h.topoRootSub)}</span>
                </div>
              </div>

              ${renderFanSvg(topoNodes, 'out')}

              <div class="wf-workers-row">
                ${topoNodes
                  .map(
                    (n, i) => `
                  <button type="button" class="wf-worker" data-topo-node="${esc(n.id)}" data-scope="${esc(n.scope)}" aria-pressed="${i === 0 ? 'true' : 'false'}">
                    <div class="wf-worker-head">
                      <span class="wf-worker-title">
                        ${n.scope === 'local' ? `<span class="agent-mark">${agentLogoSvg(n.agent, 12, `ssr-wk-${locale}-${i}`)}</span>` : `<span style="color:var(--ink-2);display:inline-flex">${osSvg[n.os] || SVG.osLinux}</span>`}
                        <span class="txt">${esc(n.title)}</span>
                      </span>
                      <span class="wf-orb ${n.status === 'waiting' ? 'wf-orb-amber' : n.scope === 'local' ? 'wf-orb-warm' : 'wf-orb-blue'}" aria-hidden="true"></span>
                    </div>
                    <div class="wf-worker-meta mono">
                      ${n.scope === 'remote' ? `<span class="agent-mark" style="width:15px;height:15px">${agentLogoSvg(n.agent, 11, `ssr-wkm-${locale}-${i}`)}</span>` : ''}
                      <span>${esc(n.scope === 'local' ? `${n.agent} · ${n.dur}s` : `${n.agent} · ${n.transport} · ${n.status === 'waiting' ? (isEn ? 'waiting' : '待审批') : `${n.dur}s`}`)}</span>
                    </div>
                    <div class="wf-worker-role">${esc(n.role)}</div>
                  </button>
                `
                  )
                  .join('')}
              </div>

              ${renderFanSvg(topoNodes, 'in')}

              <div class="wf-center-card join-wait">
                <div class="wf-center-top">
                  <span style="display:inline-flex;align-items:center;gap:6px"><span style="color:var(--ink-3);display:inline-flex">${SVG.merge}</span><span data-i18n="home.topoJoinTitle">${esc(h.topoJoinTitle)}</span></span>
                  <span class="mono" style="font-size:11px;color:var(--ink-3)">Join</span>
                </div>
                <div class="wf-center-sub">${esc(h.topoJoinWait.replace('{r}', String(runningCnt)).replace('{w}', String(waitingCnt)))}</div>
              </div>
            </div>

            <div class="wf-lower">
              <div class="wf-insp-pane" id="home-wf-inspector">
                <div style="display:grid;gap:10px">
                  <div class="wf-insp-bar">
                    <div class="wf-insp-crumbs">
                      <span style="display:inline-flex;align-items:center;gap:5px">${SVG.osWin}<span>${esc(firstNode.host)}</span></span>
                      <span class="agent-mark">${agentLogoSvg(firstNode.agent, 12, `ssr-insp-${locale}`)}</span>
                      <span>${esc(firstNode.agent)}</span>
                      <span class="wf-scope-pill mono">${esc(firstNode.transport)}</span>
                      <span class="st-pill st-running-local">${isEn ? 'Running' : '运行中'}</span>
                    </div>
                    <span class="mono" style="font-size:11px;color:var(--ink-3)">${esc(firstNode.role)}</span>
                  </div>
                  <div class="wf-task-card">${esc(firstNode.log)}</div>
                </div>
                <div class="wf-exec-row">
                  <span style="display:inline-flex;align-items:center;gap:8px"><span class="exec-bars"><i></i><i></i><i></i></span><span>${esc(firstNode.agent)} ${isEn ? 'is executing…' : '正在执行…'}</span></span>
                  <span class="mono" style="font-size:11px;color:var(--ink-3)">Noise IK · Parent → Child</span>
                </div>
              </div>
              <div class="wf-insp-side">
                <div>
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
                    <strong style="font-size:12px" data-i18n="home.topoPromptLbl">${esc(h.topoPromptLbl)}</strong>
                    <span class="mono" style="font-size:11px;color:var(--ink-3)" data-i18n="home.topoDemoHint">${esc(h.topoDemoHint)}</span>
                  </div>
                  <div style="font-size:12.5px;color:var(--ink-2);line-height:1.6" data-i18n="home.topoPromptText">${esc(h.topoPromptText)}</div>
                </div>
                <div class="wb-composer">
                  <div class="wb-comp-line">
                    <span id="home-comp-typed" data-i18n="home.topoTyped">${esc(h.topoTyped)}</span><span class="ai-ghost" id="home-comp-ghost" data-i18n="home.topoGhost">${esc(h.topoGhost)}</span>
                  </div>
                  <div class="wb-comp-foot">
                    <span class="mono" style="font-size:11px;color:var(--ink-3)" data-i18n="home.topoTarget">${esc(h.topoTarget)}</span>
                    <button type="button" class="tab-accept-btn" id="home-tab-btn"><span class="mono">Tab</span> <span data-i18n="home.topoTabAccept">${esc(h.topoTabAccept)}</span></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- CONCISE LIVE-SYNCED OFFICIAL PLUGINS STRIP (Synced with /api/marketplace/catalog?origin=hsocial) -->
        <div class="home-plugins-block" id="home-plugins-sec" data-reveal>
          <div class="home-plugins-head">
            <div>
              <div class="eyebrow" style="margin-bottom:6px;display:inline-flex;align-items:center;gap:6px">
                <span class="ember-dot"></span>
                <span data-i18n="home.pluginsEyebrow">${esc(h.pluginsEyebrow)}</span>
              </div>
              <h2 style="margin:0;font-size:clamp(1.3rem,2.6vw,1.75rem);letter-spacing:-0.024em" data-i18n="home.pluginsTitle">${esc(h.pluginsTitle)}</h2>
              <p style="margin:6px 0 0;font-size:13.5px;color:var(--ink-2);max-width:660px" data-i18n="home.pluginsSub">${esc(h.pluginsSub)}</p>
            </div>
            <a class="btn btn-white-out btn-sm" href="${hrefFor('/marketplace')}" data-page-href="/marketplace">
              <span data-i18n="home.pluginsMore">${esc(h.pluginsMore)}</span> ${SVG.arr}
            </a>
          </div>
          <div class="home-plug-grid" id="home-plugins-grid">
            ${officialItems
              .map((it) => {
                const name = isEn ? it.enName || it.name : it.name;
                const desc = isEn ? it.enDescription || it.description : it.description;
                const badge = kindBadgeLabel(it, m);
                return `
                  <a class="home-plug-card" href="${hrefFor('/marketplace')}" data-page-href="/marketplace">
                    <div class="home-plug-top">
                      <span class="mkt-ic">${pluginIconHtml(it)}</span>
                      <div style="min-width:0;flex:1">
                        <div class="home-plug-title-row">
                          <strong class="home-plug-name">${esc(name)}</strong>
                          <span class="mono home-plug-pill">${esc(m.officialBadge)}</span>
                        </div>
                        <span class="mono home-plug-meta">v${esc(it.version)} · ${esc(badge)}</span>
                      </div>
                    </div>
                    <p class="home-plug-desc">${esc(desc)}</p>
                  </a>
                `;
              })
              .join('')}
          </div>
        </div>

        <!-- ASYMMETRIC 3-CARD BENTO -->
        <div class="home-bento">
          <article class="wcard hover-lift" data-reveal style="--stagger:0ms;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <h2 style="margin:0 0 8px;font-size:22px;letter-spacing:-0.02em" data-i18n="home.bentoEnginesTitle">${esc(h.bentoEnginesTitle)}</h2>
              <p style="margin:0;font-size:14px;color:var(--ink-2)" data-i18n="home.bentoEnginesSub">${esc(h.bentoEnginesSub)}</p>
              <div class="engine-list" id="home-engine-list">
                ${engines
                  .map(
                    (eg, i) => `
                  <div class="engine-row${i === 0 ? ' active' : ''}" data-eng-row="${i}" role="button" tabindex="0">
                    <span class="engine-badge-ic${eg.fullBleed ? ' full-bleed' : ''}">${agentLogoSvg(eg.id, eg.size, `ssr-eng-${locale}-${i}`)}</span>
                    <div style="min-width:0">
                      <div class="engine-row-head">
                        <strong style="font-size:14.5px;white-space:nowrap">${esc(eg.name)}</strong>
                        <span class="mono engine-row-detail" data-i18n="home.engineDetails.${i}">${esc(eg.detail)}</span>
                      </div>
                      <div class="quota-track"><div class="quota-bar-fill" style="--target-w:${eg.pct}%"></div></div>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>
            </div>
            <div style="margin-top:18px;font-size:13px">
              <a href="${hrefFor('/workbench')}" data-page-href="/workbench" style="color:var(--ember);font-weight:600;display:inline-flex;align-items:center;gap:4px">
                <span data-i18n="home.bentoEnginesMore">${esc(h.bentoEnginesMore)}</span> ${SVG.arr}
              </a>
            </div>
          </article>

          <div class="home-bento-right">
            <article class="dcard" data-reveal style="--stagger:90ms">
              <div>
                <h2 style="margin:0 0 8px;font-size:22px;letter-spacing:-0.02em;color:#ffffff" data-i18n="home.bentoRdTitle">${esc(h.bentoRdTitle)}</h2>
                <p style="margin:0;font-size:14px;color:var(--d-ink-2)" data-i18n="home.bentoRdSub">${esc(h.bentoRdSub)}</p>
              </div>
              <div class="rd-hud">
                <div style="display:flex;align-items:center;gap:10px">
                  <span style="opacity:0.85">${SVG.screen}</span>
                  <div>
                    <div style="font-size:13px;font-weight:600;color:#ffffff">MacBook Pro ↔ Windows PC</div>
                    <div class="mono" id="home-rd-status" style="font-size:11.5px;color:#4ade80">${isEn ? '● LIVE · 4K / 60fps' : '● 在线 · 4K / 60fps'}</div>
                  </div>
                </div>
                <button type="button" class="kill-btn" id="home-rd-toggle">
                  <span id="home-rd-dot" style="width:8px;height:8px;border-radius:2px;background:#ef4444"></span>
                  <span id="home-rd-btn-label" data-i18n="home.rdStop">${esc(h.rdStop)}</span>
                </button>
              </div>
            </article>

            <article class="wcard hover-lift" data-reveal style="--stagger:170ms;display:flex;flex-direction:column;justify-content:space-between">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
                <div>
                  <h2 style="margin:0 0 6px;font-size:21px;letter-spacing:-0.02em" data-i18n="home.bentoVoiceTitle">${esc(h.bentoVoiceTitle)}</h2>
                  <p style="margin:0;font-size:13.5px;color:var(--ink-2)" data-i18n="home.bentoVoiceSub">${esc(h.bentoVoiceSub)}</p>
                </div>
                <button type="button" class="plug-btn" id="home-voice-toggle" aria-pressed="true" data-i18n="home.voiceLive">${esc(h.voiceLive)}</button>
              </div>
              <div class="sym-wave" id="home-voice-wave" aria-hidden="true">${renderWave(waveH)}</div>
            </article>
          </div>
        </div>
      </div>
    </section>

    <!-- OFFICIAL 1080P 60FPS LAUNCH FILM SHOWCASE -->
    <section class="film-section" id="launch-film" aria-label="${esc(h.filmAriaSection)}" data-i18n-aria="home.filmAriaSection">
      <div class="wrap">
        <div class="center" data-reveal>
          <div class="eyebrow" style="color:var(--ember)" data-i18n="home.filmBadge">${esc(h.filmBadge)}</div>
          <h2 class="h-sec" style="color:#ffffff">
            <span data-i18n="home.filmTitleNoDot">${esc(h.filmTitleNoDot)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h2>
          <p class="subcopy" data-i18n="home.filmSub">${esc(h.filmSub)}</p>
        </div>

        <div class="film-frame" data-reveal style="--stagger:110ms">
          <div class="film-screen">
            <video
              id="hero-film-video"
              src="/media/hero-launch.mp4"
              poster="/media/hero-film-poster.jpg"
              autoplay
              muted
              loop
              playsinline
              preload="metadata"
              aria-label="${esc(h.filmAriaVideo)}"
              data-i18n-aria="home.filmAriaVideo"
            ></video>
            <div class="film-controls-overlay">
              <button type="button" class="film-ctrl-btn" id="film-pp" aria-pressed="false">❚❚ ${esc(dict.film.pause)}</button>
              <button type="button" class="film-ctrl-btn sound-cta" id="film-mute" aria-pressed="false">${esc(dict.film.soundOn)}</button>
              <button type="button" class="film-ctrl-btn" id="film-fs">${esc(dict.film.fs)}</button>
            </div>
          </div>
          <div class="film-beats-bar" role="group" aria-label="${esc(h.filmAriaBeats)}" data-i18n-aria="home.filmAriaBeats">
            ${dict.film.beats
              .map(
                (b, i) => `
              <button type="button" class="film-beat" data-film-beat="${i}" data-at="${b.at}" aria-pressed="${i === 0 ? 'true' : 'false'}">
                <div class="film-beat-track"><div class="film-beat-fill"></div></div>
                <span class="film-beat-name" data-beat-name>${esc(b.name)}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      </div>
    </section>

    <!-- CLOSING SECURITY CTA${sponsorsEnabled ? ' & PREMIER PARTNER' : ''} -->
    <section class="sec sec-dusk" style="padding:56px 0;border-top:1px solid var(--line-dark)">
      <div class="wrap">
        <div class="center" data-reveal>
          <h2 class="h-sec" style="color:#ffffff" data-i18n="home.closingTitle">${esc(h.closingTitle)}</h2>
          <div class="btn-row" style="margin-top:20px">
            <a class="btn btn-ghost-dark" href="${hrefFor('/security')}" data-page-href="/security"><span data-i18n="home.closingCta">${esc(h.closingCta)}</span> ${SVG.arr}</a>
            <a class="btn btn-ember" id="cinema-dl-btn" href="/dl/mac-arm?src=closing">${SVG.dl} <span data-i18n="home.ctaPrimaryMac">${esc(h.ctaPrimaryMac)}</span></a>
          </div>
        </div>${
          sponsorsEnabled && sp0
            ? `
        <div id="sponsors-mount" style="margin-top:42px" data-reveal style="--stagger:100ms">
          <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:18px;padding:20px 24px;display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
              <span style="width:36px;height:36px;border-radius:10px;background:rgba(255,90,0,0.18);color:#ff8547;font-weight:800;display:inline-flex;align-items:center;justify-content:center">H</span>
              <div>
                <strong style="font-size:14.5px;color:#ffffff" data-i18n="home.partnerLabel">${esc(h.partnerLabel)}</strong>
                <div style="font-size:13px;color:var(--d-ink-2);max-width:520px" data-i18n="home.partnerDesc">${esc(spTagline)}</div>
              </div>
            </div>
            <div style="display:flex;gap:14px;align-items:center">
              <a style="font-size:13px;font-weight:600;color:var(--d-ink-2)" href="${esc(sp0.websiteUrl)}" target="_blank" rel="noopener">hrouter.net ↗</a>
              <button type="button" style="font-size:13px;font-weight:600;color:#ff8547" data-open-sponsor data-i18n="sponsors.applyCta">${esc(dict.sponsors.applyCta)} →</button>
            </div>
          </div>
        </div>`
            : ''
        }
      </div>
    </section>
  `;
}

function renderWorkbenchMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const w = dict.workbench;
  const waveH = [12, 20, 16, 36, 28, 56, 42, 76, 52, 94, 68, 100, 74, 88, 50, 68, 38, 52, 26, 38, 18, 26, 14];

  return `
    <section class="sec sec-paper" style="padding-top:clamp(36px,5.5vw,66px)">
      <div class="wrap">
        <div class="center">
          <div class="eyebrow eyebrow-ember" data-hero-stagger style="--d:0ms" data-i18n="workbench.eyebrowFull">${esc(w.eyebrowFull)}</div>
          <h1 class="h-hero" data-hero-stagger style="--d:80ms">
            <span data-i18n="workbench.h1Short">${esc(w.h1Short)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h1>
          <p class="subcopy" data-hero-stagger style="--d:160ms" data-i18n="workbench.sub">${esc(w.sub)}</p>
        </div>

        <div class="dawn-stage" data-hero-stagger style="--d:240ms">
          <div class="desk-win" style="max-width:940px;margin:0 auto">
            <img id="wb-main-img" src="/media/desktop-session.webp" alt="${esc(w.altMain)}" data-i18n-alt="workbench.altMain" width="1600" height="1000" fetchpriority="high" />
          </div>
          <div class="float-seg-wrap">
            <div class="float-seg" role="group" aria-label="${esc(w.ariaModules)}" data-i18n-aria="workbench.ariaModules">
              ${w.inspectors
                .map((it, i) => `<button type="button" class="seg-pill" data-wb-tab="${i}" aria-pressed="${i === 0 ? 'true' : 'false'}">${esc(it.tab)}</button>`)
                .join('')}
            </div>
          </div>
        </div>

        <div class="center" style="margin-top:22px;max-width:680px;margin-left:auto;margin-right:auto" data-reveal>
          <strong style="font-size:16px" id="wb-insp-title">${esc(w.inspectors[0].title)}</strong>
          <p style="margin:6px 0 0;font-size:14px;color:var(--ink-2)" id="wb-insp-desc">${esc(w.inspectors[0].desc)}</p>
        </div>
      </div>
    </section>

    <section class="sec sec-white" id="workflows">
      <div class="wrap">
        <div class="wf-3col">
          <div class="wf-col" data-reveal style="--stagger:0ms">
            <div>
              <h2 style="margin:0 0 8px;font-size:20px" data-i18n="workbench.wf1Title">${esc(w.wf1Title)}</h2>
              <p style="margin:0;font-size:14px;color:var(--ink-2)" data-i18n="workbench.wf1Desc">${esc(w.wf1Desc)}</p>
            </div>
            <div class="micro-ui">
              <div style="display:flex;justify-content:space-between;padding-bottom:8px;margin-bottom:8px;border-bottom:1px solid var(--line)">
                <span class="mono" style="font-weight:600">src/agent/workbench.ts</span>
                <span class="mono"><span style="color:#16a34a">+14</span> <span style="color:#dc2626">-6</span></span>
              </div>
              <pre class="mono" style="margin:0;font-size:11.5px;line-height:1.65;overflow-x:auto">120  export async function run() {
<span style="background:#fee2e2;color:#991b1b;display:block;padding:0 4px">121 -  return startAgent();</span><span style="background:#dcfce7;color:#166534;display:block;padding:0 4px">122 +  return startAgent({
123 +    workbench: true,
124 +    engines: ['claude', 'codex'],
125 +  });</span>}</pre>
            </div>
          </div>

          <div class="wf-col" data-reveal style="--stagger:90ms">
            <div>
              <h2 style="margin:0 0 8px;font-size:20px" data-i18n="workbench.wf2Title">${esc(w.wf2Title)}</h2>
              <p style="margin:0;font-size:14px;color:var(--ink-2)" data-i18n="workbench.wf2Desc">${esc(w.wf2Desc)}</p>
            </div>
            <div class="micro-ui" style="background:#ffffff">
              <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:6px"><span class="ember-dot"></span><span data-i18n="workbench.approveTitle">${esc(w.approveTitle)}</span></div>
              <div style="font-size:11.5px;color:var(--ink-3);margin-bottom:10px">hsocial <span data-ver-text>v${esc(copy.version)}</span> <span data-i18n="workbench.approveSub">${esc(w.approveSub)}</span></div>
              <div style="display:grid;gap:6px;margin-bottom:12px">
                <div style="display:flex;justify-content:space-between"><span data-i18n="workbench.ap1">${esc(w.ap1)}</span><span style="color:var(--green-ink)" data-i18n="workbench.apDone">${esc(w.apDone)}</span></div>
                <div style="display:flex;justify-content:space-between"><span data-i18n="workbench.ap2">${esc(w.ap2)}</span><span style="color:var(--green-ink)" data-i18n="workbench.apPass">${esc(w.apPass)}</span></div>
                <div style="display:flex;justify-content:space-between"><span data-i18n="workbench.ap3">${esc(w.ap3)}</span><span style="color:var(--green-ink)" data-i18n="workbench.apPass">${esc(w.apPass)}</span></div>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
                <button type="button" class="btn-sm" style="border:1px solid var(--line-strong);border-radius:9px;font-weight:600;padding:6px" data-wb-approve="0" data-i18n="workbench.apReject">${esc(w.apReject)}</button>
                <button type="button" class="btn-sm" id="wb-approve-btn" style="background:var(--ember);color:#fff;border-radius:9px;font-weight:600;padding:6px" data-wb-approve="1" data-i18n="workbench.apConfirm">${esc(w.apConfirm)}</button>
              </div>
            </div>
          </div>

          <div class="wf-col" data-reveal style="--stagger:180ms">
            <div>
              <h2 style="margin:0 0 8px;font-size:20px" data-i18n="workbench.wf3Title">${esc(w.wf3Title)}</h2>
              <p style="margin:0;font-size:14px;color:var(--ink-2)" data-i18n="workbench.wf3Desc">${esc(w.wf3Desc)}</p>
            </div>
            <div class="micro-ui" style="background:#ffffff">
              <div style="display:flex;justify-content:space-between;padding-bottom:8px;margin-bottom:8px;border-bottom:1px solid var(--line)">
                <strong class="mono">exports/</strong>
                <span style="color:var(--ink-3)" data-i18n="workbench.exportsCount">${esc(w.exportsCount)}</span>
              </div>
              <div style="display:grid;gap:8px">
                <div style="display:flex;justify-content:space-between"><span>q4-summary.md</span><span class="mono" style="color:var(--ink-3)">12.4 KB</span></div>
                <div style="display:flex;justify-content:space-between"><span>launch-deck.pptx</span><span class="mono" style="color:var(--ink-3)">5.8 MB</span></div>
                <div style="display:flex;justify-content:space-between"><span>report.pdf</span><span class="mono" style="color:var(--ink-3)">1.2 MB</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="sec sec-dusk dusk-backdrop" id="native">
      <div class="wrap">
        <div class="hw-2col" style="margin-top:0">
          <div data-reveal>
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
              <span style="width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,0.08);display:inline-flex;align-items:center;justify-content:center">${SVG.mic}</span>
              <h2 style="margin:0;font-size:20px;color:#ffffff" data-i18n="workbench.voiceTitle">${esc(w.voiceTitle)}</h2>
            </div>
            <p style="margin:0;font-size:14px;color:var(--d-ink-2)" data-i18n="workbench.voiceDesc">${esc(w.voiceDesc)}</p>
            <div style="display:flex;align-items:center;gap:14px;margin-top:18px;flex-wrap:wrap">
              <div class="sym-wave" style="margin-top:0;height:38px;flex:1;justify-content:flex-start">${renderWave(waveH)}</div>
              <span class="mono" style="font-size:12px;padding:6px 12px;border-radius:99px;border:1px solid rgba(255,255,255,0.18);color:var(--d-ink)" data-i18n="workbench.voiceBadge">${esc(w.voiceBadge)}</span>
            </div>
          </div>

          <div data-reveal style="--stagger:110ms">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
              <span style="width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,0.08);display:inline-flex;align-items:center;justify-content:center">${SVG.screen}</span>
              <h2 style="margin:0;font-size:20px;color:#ffffff" data-i18n="workbench.controlTitle">${esc(w.controlTitle)}</h2>
            </div>
            <p style="margin:0;font-size:14px;color:var(--d-ink-2)" data-i18n="workbench.controlDesc">${esc(w.controlDesc)}</p>
            <div class="native-control-row">
              <div class="native-term-box">
                <div class="mac-dots" style="margin-bottom:8px"><i style="background:#ef4444"></i><i style="background:#f59e0b"></i><i style="background:#22c55e"></i></div>
                <div class="mono" style="font-size:12px;color:#d6d3cd" data-i18n="workbench.controlTerm">${esc(w.controlTerm)}</div>
              </div>
              <span class="mono native-pill" data-i18n="workbench.controlBadge">${esc(w.controlBadge)}</span>
            </div>
          </div>
        </div>

        <div class="dark-spec-4" data-reveal style="--stagger:180ms">
          ${w.specs
            .map(
              (sp, idx) => `
            <div data-wb-spec="${idx}">
              <div class="mono" style="font-size:15px;font-weight:700;color:#ffffff;margin-bottom:4px" data-spec-k>${esc(sp.k)}</div>
              <div style="font-size:12.5px;color:var(--d-ink-3)" data-spec-t>${esc(sp.t)}</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    </section>
  `;
}

function renderRemoteMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const hrefFor = (p) => localePath(p, locale);
  const r = dict.remote;
  const h = dict.home;
  const topo0 = r.topos[0];

  return `
    <section class="sec sec-dusk dusk-backdrop" style="padding-top:clamp(42px,6vw,74px)">
      <div class="wrap">
        <div class="center">
          <h1 class="h-hero" style="color:#ffffff" data-hero-stagger style="--d:0ms">
            <span data-i18n="remote.h1Short">${esc(r.h1Short)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h1>
          <p class="subcopy" data-hero-stagger style="--d:90ms" data-i18n="remote.sub">${esc(r.sub)}</p>
          <div style="margin-top:26px" data-hero-stagger style="--d:170ms">
            <div class="dark-seg" role="group" aria-label="${esc(r.ariaTopos)}" data-i18n-aria="remote.ariaTopos">
              ${r.topos
                .map((tp, i) => `<button type="button" class="dark-seg-btn" data-remote-topo="${i}" aria-pressed="${i === 0 ? 'true' : 'false'}">${esc(tp.tab)}${i === 0 ? ' · 2ms' : ''}</button>`)
                .join('')}
            </div>
          </div>
        </div>

        <div class="hub-stage" data-hero-stagger style="--d:240ms">
          <svg class="hub-svg-desktop" viewBox="0 0 880 340" width="100%" aria-label="${esc(r.ariaHub)}" data-i18n-aria="remote.ariaHub">
            <defs>
              <radialGradient id="hubGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#ff5a00" stop-opacity="0.54"/>
                <stop offset="100%" stop-color="#ff5a00" stop-opacity="0"/>
              </radialGradient>
              <linearGradient id="fiber" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#ff853d" stop-opacity="0.92"/>
                <stop offset="100%" stop-color="#ff5a00" stop-opacity="0.45"/>
              </linearGradient>
            </defs>
            <ellipse cx="440" cy="170" rx="220" ry="110" fill="url(#hubGlow)"/>
            <ellipse cx="440" cy="170" rx="340" ry="125" fill="none" stroke="rgba(255,90,0,0.14)" stroke-width="1"/>
            <!-- Base optical conduits -->
            <path d="M440 170 C330 170, 290 88, 200 88" fill="none" stroke="rgba(255,90,0,0.28)" stroke-width="2"/>
            <path d="M440 170 C550 170, 590 88, 680 88" fill="none" stroke="rgba(255,90,0,0.28)" stroke-width="2"/>
            <path d="M440 170 C330 170, 290 256, 200 256" fill="none" stroke="rgba(255,90,0,0.28)" stroke-width="2"/>
            <path d="M440 170 C550 170, 590 256, 680 256" fill="none" stroke="rgba(255,90,0,0.28)" stroke-width="2"/>
            <!-- Animated light pulses along conduits -->
            <path class="fiber-pulse" d="M440 170 C330 170, 290 88, 200 88" fill="none" stroke="url(#fiber)" stroke-width="2.4"/>
            <path class="fiber-pulse" d="M440 170 C550 170, 590 88, 680 88" fill="none" stroke="url(#fiber)" stroke-width="2.4"/>
            <path class="fiber-pulse" d="M440 170 C330 170, 290 256, 200 256" fill="none" stroke="url(#fiber)" stroke-width="2.4"/>
            <path class="fiber-pulse" d="M440 170 C550 170, 590 256, 680 256" fill="none" stroke="url(#fiber)" stroke-width="2.4"/>

            <g class="hub-center-rect">
              <rect x="394" y="124" width="92" height="92" rx="22" fill="#181715" stroke="rgba(255,140,80,0.68)" stroke-width="1.5"/>
              <text x="434" y="186" text-anchor="middle" fill="#ffffff" font-size="46" font-weight="800" font-family="-apple-system,sans-serif">h</text>
              <circle cx="461" cy="148" r="7" fill="#ff5a00"/>
            </g>

            <rect x="34" y="42" width="196" height="90" rx="16" fill="#1d1b19" stroke="rgba(255,255,255,0.14)"/>
            <circle cx="206" cy="87" r="4.5" fill="#ff5a00"/>
            <text x="58" y="80" fill="#f6f4ef" font-size="16" font-weight="600" data-i18n="remote.nodeMac">${esc(r.nodeMac)}</text>
            <text x="58" y="104" fill="#8c857b" font-size="12" font-family="ui-monospace,monospace" data-i18n="remote.nodeMacSub">${esc(r.nodeMacSub)}</text>

            <rect x="650" y="42" width="196" height="90" rx="16" fill="#1d1b19" stroke="rgba(255,255,255,0.14)"/>
            <circle cx="822" cy="87" r="4.5" fill="#ff5a00"/>
            <text x="674" y="80" fill="#f6f4ef" font-size="16" font-weight="600" data-i18n="remote.nodeWin">${esc(r.nodeWin)}</text>
            <text x="674" y="104" fill="#8c857b" font-size="12" font-family="ui-monospace,monospace" data-i18n="remote.nodeWinSub">${esc(r.nodeWinSub)}</text>

            <rect x="34" y="210" width="196" height="90" rx="16" fill="#1d1b19" stroke="rgba(255,255,255,0.14)"/>
            <circle cx="206" cy="255" r="4.5" fill="#ff5a00"/>
            <text x="58" y="248" fill="#f6f4ef" font-size="16" font-weight="600" data-i18n="remote.nodeLinux">${esc(r.nodeLinux)}</text>
            <text x="58" y="272" fill="#8c857b" font-size="12" font-family="ui-monospace,monospace" data-i18n="remote.nodeLinuxSub">${esc(r.nodeLinuxSub)}</text>

            <rect x="650" y="210" width="196" height="90" rx="16" fill="#1d1b19" stroke="rgba(255,255,255,0.14)"/>
            <circle cx="822" cy="255" r="4.5" fill="#ff5a00"/>
            <text x="674" y="248" fill="#f6f4ef" font-size="16" font-weight="600" data-i18n="remote.nodeIphone">${esc(r.nodeIphone)}</text>
            <text x="674" y="272" id="remote-topo-latency" fill="#ff8547" font-size="12" font-family="ui-monospace,monospace">Noise IK · ${esc(topo0.latency)}</text>
          </svg>

          <div class="hub-mobile" aria-hidden="false">
            <div class="hub-mobile-core">
              <div class="hub-mobile-badge">h<span class="hub-mobile-dot"></span></div>
              <span class="mono hub-mobile-pill" id="remote-topo-latency-m">Noise IK · ${esc(topo0.latency)}</span>
            </div>
            <div class="hub-mobile-grid">
              <div class="hub-node-card">
                <div class="hub-node-head"><strong data-i18n="remote.nodeMac">${esc(r.nodeMac)}</strong><span class="ember-dot"></span></div>
                <div class="mono hub-node-sub" data-i18n="remote.nodeMacSub">${esc(r.nodeMacSub)}</div>
              </div>
              <div class="hub-node-card">
                <div class="hub-node-head"><strong data-i18n="remote.nodeWin">${esc(r.nodeWin)}</strong><span class="ember-dot"></span></div>
                <div class="mono hub-node-sub" data-i18n="remote.nodeWinSub">${esc(r.nodeWinSub)}</div>
              </div>
              <div class="hub-node-card">
                <div class="hub-node-head"><strong data-i18n="remote.nodeLinux">${esc(r.nodeLinux)}</strong><span class="ember-dot"></span></div>
                <div class="mono hub-node-sub" data-i18n="remote.nodeLinuxSub">${esc(r.nodeLinuxSub)}</div>
              </div>
              <div class="hub-node-card">
                <div class="hub-node-head"><strong data-i18n="remote.nodeIphone">${esc(r.nodeIphone)}</strong><span class="ember-dot"></span></div>
                <div class="mono hub-node-sub" id="remote-topo-latency-card">${esc(topo0.latency)}</div>
              </div>
            </div>
          </div>

          <div class="center" style="margin-top:14px;font-size:14px;color:var(--d-ink-2)">
            <strong style="color:#ffffff" id="remote-topo-title">${esc(topo0.title)}</strong> — <span id="remote-topo-desc">${esc(topo0.desc)}</span>
          </div>
        </div>

        <div class="metric-4" data-reveal>
          ${r.metrics
            .map(
              (m, idx) => `
            <div class="metric-4-item" data-rm-metric="${idx}">
              <div class="metric-big mono"><span data-metric-v>${esc(m.v)}</span><span data-metric-u style="font-size:0.55em;color:#ff853d;margin-left:3px">${esc(m.u)}</span></div>
              <div style="font-size:12.5px;color:var(--d-ink-3);margin-top:4px" data-metric-l>${esc(m.l)}</div>
            </div>
          `
            )
            .join('')}
        </div>

        <div class="hw-2col" data-reveal style="--stagger:90ms">
          ${r.rdCards
            .map(
              (c, i) => `
            <article class="hw-glass" data-rd-card="${i}">
              <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
                <span style="color:var(--ember)">${i === 0 ? SVG.apple : SVG.win}</span>
                <div>
                  <strong style="font-size:17px;color:#ffffff" data-rd-badge>${esc(c.badge)}</strong>
                  <div class="mono" style="font-size:12px;color:var(--d-ink-3)" data-rd-title>${esc(c.title)}</div>
                </div>
              </div>
              <p style="margin:0;font-size:13.5px;color:var(--d-ink-2)" data-rd-desc>${esc(c.desc)}</p>
            </article>
          `
            )
            .join('')}
        </div>
      </div>
    </section>

    <section class="sec sec-paper">
      <div class="wrap">
        <div class="ios-split">
          <div data-reveal>
            <div class="eyebrow" style="display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:99px;background:#ffffff;border:1px solid var(--line);color:var(--ink)" data-i18n="home.iosEyebrow">${esc(h.iosEyebrow)}</div>
            <h2 class="h-hero" style="font-size:clamp(2rem,4.4vw,3.3rem)">
              <span data-i18n="home.iosTitleNoDot">${esc(h.iosTitleNoDot)}</span><span class="ember-period" data-i18n-period>${period}</span>
            </h2>
            <p class="subcopy" style="margin-left:0" data-i18n="home.iosSub">${esc(h.iosSub)}</p>
            <div class="btn-row btn-row-left">
              <a class="btn btn-ink" id="dl-ios-tf" href="/dl/ios?src=remote-ios" target="_blank" rel="noopener"><span data-i18n="home.iosCta">${esc(h.iosCta)}</span> ${SVG.arr}</a>
              <a class="btn btn-white-out" id="dl-android-apk" href="${esc(copy.androidApkUrl || `https://github.com/${copy.androidRepo || 'honestTai/hsocial-android'}/releases/latest`)}">${SVG.dl} <span data-i18n="download.androidApkCta">${esc(dict.download.androidApkCta)}</span></a>
              <a class="btn btn-white-out" href="https://github.com/${esc(copy.androidRepo || 'honestTai/hsocial-android')}" target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="download.androidRepoCta">${esc(dict.download.androidRepoCta)}</span></a>
              <a class="btn btn-white-out" href="${hrefFor('/download#linux')}" data-page-href="/download#linux"><span data-i18n="remote.ctaSecondary">${esc(r.ctaSecondary)}</span></a>
            </div>
          </div>
          <div style="display:flex;justify-content:center" data-reveal style="--stagger:120ms">
            <div class="iphone-float" style="position:static;width:min(286px,78vw)">
              <div class="iphone-float-in"><img src="/media/ios-home.webp" alt="${esc(r.altIphone)}" data-i18n-alt="remote.altIphone" width="750" height="1624" loading="lazy" /></div>
            </div>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderMarketplaceMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const m = dict.marketplace;
  const officialItems = (copy.defaultMarketplace || []).filter((it) => it.origin === 'hsocial' || /^hsocial/i.test(it.author || ''));

  return `
    <section class="sec sec-paper mkt-hero-bg" style="padding-top:clamp(38px,5.5vw,68px)">
      <div class="wrap">
        <div class="center" style="margin-bottom:34px">
          <div class="eyebrow-pill" data-hero-stagger style="--d:0ms" data-i18n="marketplace.eyebrowFull">${esc(m.eyebrowFull)}</div>
          <h1 class="h-hero" data-hero-stagger style="--d:80ms">
            <span data-i18n="marketplace.h1NoDot">${esc(m.h1NoDot)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h1>
          <p class="subcopy" data-hero-stagger style="--d:160ms" data-i18n="marketplace.sub">${esc(m.sub)}</p>
          <div class="mono" id="mkt-live-badge" data-hero-stagger style="--d:200ms;margin-top:16px;display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--ink-3);padding:5px 12px;border-radius:99px;background:rgba(255,255,255,0.72);border:1px solid var(--line)">
            <span class="ember-dot" style="width:7px;height:7px"></span>
            <span>${esc(m.liveSynced.replace('{n}', String(officialItems.length)))}</span>
          </div>
        </div>

        <div class="mkt-toolbar" data-hero-stagger style="--d:220ms">
          <div class="mkt-tabs" id="mkt-tabs" role="group" aria-label="${esc(m.ariaTabs)}" data-i18n-aria="marketplace.ariaTabs">
            <button type="button" class="mkt-tab" data-mkt-tab="all" aria-pressed="true">${esc(m.tabs[0].label)} (${officialItems.length})</button>
          </div>
          <input type="search" id="mkt-search" class="mkt-search" placeholder="${esc(m.searchPh)}" data-i18n-ph="marketplace.searchPh" aria-label="${esc(m.searchPh)}" data-i18n-aria="marketplace.searchPh" />
        </div>

        <div class="mkt-grid" id="mkt-grid">
          ${officialItems
            .map((it, idx) => {
              const itemName = isEn ? it.enName || it.name : it.name;
              const itemDesc = isEn ? it.enDescription || it.description : it.description;
              const kindLbl = kindBadgeLabel(it, m);
              const btnLabel = isEn ? '✓ Loaded' : '✓ 已热加载';
              return `
                <article class="mkt-card" data-reveal style="--stagger:${Math.min(idx * 55, 280)}ms">
                  <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px">
                      <div style="display:flex;align-items:center;gap:12px">
                        <span class="mkt-ic">${pluginIconHtml(it)}</span>
                        <div>
                          <strong style="font-size:16px;display:block">${esc(itemName)}</strong>
                          <span class="mono" style="font-size:12px;color:var(--ink-3)">v${esc(it.version)} · ${esc(kindLbl)}</span>
                        </div>
                      </div>
                      <span class="mono" style="font-size:11px;padding:3px 9px;border-radius:99px;background:var(--ember-soft);color:var(--ember);font-weight:600">${esc(m.officialBadge)}</span>
                    </div>
                    <p style="margin:0;font-size:13.5px;color:var(--ink-2)">${esc(itemDesc)}</p>
                  </div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                    <span class="mono" style="font-size:11.5px;color:var(--ink-3)">${esc(it.id)} · SHA-256</span>
                    <button type="button" class="plug-btn" data-toggle-plug="${esc(it.id)}" aria-pressed="true">${btnLabel}</button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </div>
    </section>

    <section class="sec sec-dusk" id="sdk">
      <div class="wrap">
        <div class="center" data-reveal>
          <h2 class="h-sec" style="color:#ffffff" data-i18n="marketplace.devTitle">${esc(m.devTitle)}</h2>
          <svg width="140" height="10" viewBox="0 0 140 10" style="margin:8px auto 0"><path d="M4 7 Q70 1 136 6" stroke="#ff5a00" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg>
        </div>
        <div class="term-card" data-reveal style="--stagger:90ms">
          <div class="term-top">
            <div class="mac-dots"><i style="background:#ef4444"></i><i style="background:#f59e0b"></i><i style="background:#22c55e"></i></div>
            <button type="button" class="kill-btn" style="padding:4px 12px;font-size:12px" data-copy-text="hsocial mcp install --agent claude && hsocial doctor" data-i18n="download.copy">${esc(dict.download.copy)}</button>
          </div>
          <pre id="mkt-term-pre"><span style="color:#ff7a33">$</span> hsocial mcp install --agent claude
<span style="color:#ff7a33">$</span> hsocial doctor
<span style="color:#8c857b">${isEn ? '# ~/.hsocial/plugins/ — automatic 6h background updates with rollback' : '# ~/.hsocial/plugins/ — 支持后台 6h 自动更新与失败自动回滚'}</span></pre>
        </div>
        <div class="mkt-grid" style="margin-top:34px" data-reveal style="--stagger:150ms">
          ${m.sdkCards
            .map(
              (c, i) => `
            <div style="display:flex;gap:12px;align-items:flex-start" data-sdk-card="${i}">
              <span style="color:var(--ember);margin-top:3px">${[SVG.layers, SVG.screen, SVG.shield][i]}</span>
              <div>
                <strong style="display:block;font-size:15px;color:#ffffff;margin-bottom:4px" data-sdk-t>${esc(c.t)}</strong>
                <p style="margin:0;font-size:13px;color:var(--d-ink-3)" data-sdk-d>${esc(c.d)}</p>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    </section>
  `;
}

function renderSecurityMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const s = dict.security;
  const rowsDefault = ['yes', 'yes', 'extra', 'extra', 'no'];
  const rowIcons = [SVG.dl, SVG.dl, SVG.link, SVG.screen, SVG.layers];
  const pillarIcons = [SVG.link, SVG.vault, SVG.key, SVG.ban, SVG.pulse, SVG.shield];

  return `
    <section class="sec sec-dusk dusk-backdrop" style="padding-top:clamp(42px,6vw,74px)">
      <div class="wrap">
        <div class="center">
          <div class="eyebrow" data-hero-stagger style="--d:0ms" data-i18n="security.eyebrowFull">${esc(s.eyebrowFull)}</div>
          <h1 class="h-hero" style="color:#ffffff" data-hero-stagger style="--d:80ms">
            <span data-i18n="security.h1NoDot">${esc(s.h1NoDot)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h1>
          <p class="subcopy" data-hero-stagger style="--d:160ms" data-i18n="security.sub">${esc(s.sub)}</p>
        </div>

        <div class="pair-stage" data-hero-stagger style="--d:240ms">
          <div class="mini-dev mini-dev-a">
            <img src="/media/logo.png" alt="" style="width:32px;height:32px;border-radius:8px" />
            <span class="mono" style="font-size:11.5px;color:var(--d-ink-3)">MacBook Pro</span>
          </div>
          <div class="pair-dots" aria-hidden="true"></div>
          <div class="pair-code-box">
            <div style="font-size:12.5px;color:var(--d-ink-2)" data-i18n="security.pairLabel">${esc(s.pairLabel)}</div>
            <div class="pair-digits" id="sec-pair-digits">482 · 917</div>
            <div style="display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap">
              <span style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:#ffb085">${SVG.shield} <span data-i18n="security.pairVerified">${esc(s.pairVerified)}</span></span>
              <button type="button" class="kill-btn" style="padding:4px 10px;font-size:11.5px" id="sec-regen-pair" data-i18n="security.pairRefresh">${esc(s.pairRefresh)}</button>
            </div>
          </div>
          <div class="pair-dots" aria-hidden="true"></div>
          <div class="mini-dev mini-dev-b">
            <img src="/media/logo.png" alt="" style="width:32px;height:32px;border-radius:8px" />
            <span class="mono" style="font-size:11.5px;color:var(--d-ink-3)">Linux / iPhone</span>
          </div>
        </div>
      </div>
    </section>

    <section class="sec sec-white" id="matrix">
      <div class="wrap">
        <div class="center" data-reveal>
          <h2 class="h-sec" data-i18n="security.matrixTitle">${esc(s.matrixTitle)}</h2>
          <div style="margin-top:24px">
            <div class="tier-seg" role="group" aria-label="${esc(s.ariaTiers)}" data-i18n-aria="security.ariaTiers">
              ${s.levels.map((lv, i) => `<button type="button" class="tier-btn" data-sec-tier="${i}" aria-pressed="${i === 1 ? 'true' : 'false'}">${esc(lv.name)}</button>`).join('')}
            </div>
          </div>
          <p style="margin:18px auto 0;max-width:560px;font-size:14.5px;color:var(--ink-2)" id="sec-tier-desc">${esc(s.levels[1].desc)}</p>
        </div>

        <div class="perm-list" id="sec-perm-list" data-reveal style="--stagger:90ms">
          ${s.rows
            .map((lbl, i) => {
              const st = rowsDefault[i];
              return `
                <div class="perm-row">
                  <span style="display:inline-flex;align-items:center;gap:12px;font-weight:500">
                    <span style="color:var(--ink-2)">${rowIcons[i]}</span>
                    <span data-perm-row-label="${i}">${esc(lbl)}</span>
                  </span>
                  <span class="perm-status" data-perm-row-st="${i}">
                    <span class="pdot pdot-${st}"></span>
                    <span>${esc(s[st])}</span>
                  </span>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    </section>

    <section class="sec sec-paper" id="pillars">
      <div class="wrap">
        <h2 class="h-sec" data-reveal data-i18n="security.pillarsTitle">${esc(s.pillarsTitle)}</h2>
        <div class="defense-grid">
          ${s.pillars
            .map(
              (p, i) => `
            <article class="defense-item" data-reveal style="--stagger:${i * 55}ms" data-sec-pillar="${i}">
              <div class="mono" style="font-size:12px;color:var(--ink-3);margin-bottom:10px">${esc(p.k)}</div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
                <span style="color:var(--ember)">${pillarIcons[i]}</span>
                <strong style="font-size:16px" data-p-t>${esc(p.t)}</strong>
              </div>
              <p style="margin:0;font-size:13.5px;color:var(--ink-2)" data-p-d>${esc(p.d)}</p>
            </article>
          `
            )
            .join('')}
        </div>
      </div>
    </section>
  `;
}

function renderDownloadMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const d = dict.download;
  const sponsorsEnabled = Boolean(copy.sponsorsEnabled);
  const visibleFaqs = (d.faqs || []).filter((f) => sponsorsEnabled || !f.sponsorOnly);
  const gh = `https://github.com/${copy.repo}`;
  const iosRepoUrl = `https://github.com/${copy.iosRepo || 'honestTai/hsocial-mobile'}`;
  const androidRepoUrl = `https://github.com/${copy.androidRepo || 'honestTai/hsocial-android'}`;
  const androidApkUrl = copy.androidApkUrl || `${androidRepoUrl}/releases/latest`;
  const androidApkVer = copy.androidApkVersion || '1.0.1';
  const brewCmd = copy.homebrewCmd || 'brew install --cask honestTai/tap/hsocial';
  const msStoreUrl = copy.msStoreUrl || 'https://apps.microsoft.com/detail/9N063TMS0VHH';
  const signingHref = isEn ? `${gh}/blob/master/CODE_SIGNING_POLICY.md` : `${gh}/blob/master/docs/zh-CN/code-signing-policy.md`;
  const cliCmd = `git clone https://github.com/${copy.repo}.git && cd hsocial\nnpm ci && npm run build && npm link\nhsocial doctor && hsocial mcp install --agent claude`;

  return `
    <section class="sec sec-paper" style="padding-top:clamp(38px,5.5vw,68px)">
      <div class="wrap">
        <div class="center">
          <img src="/media/logo.png" alt="${esc(d.altLogo)}" data-i18n-alt="download.altLogo" width="68" height="68" data-hero-stagger style="--d:0ms;width:68px;height:68px;border-radius:18px;margin:0 auto 16px;box-shadow:0 16px 32px -10px rgba(0,0,0,0.28)" />
          <div class="eyebrow mono" data-hero-stagger style="--d:70ms;margin-bottom:10px"><span data-ver-text>v${esc(copy.version)}</span><span id="dl-release-date"></span> · <span data-i18n="download.signMeta">${esc(d.signMeta)}</span></div>
          <h1 class="h-hero" data-hero-stagger style="--d:140ms">
            <span data-i18n="download.h1Short">${esc(d.h1Short)}</span><span class="ember-period" data-i18n-period>${period}</span>
          </h1>
        </div>

        <div class="dl-2col" data-hero-stagger style="--d:220ms">
          <article class="wcard hover-lift" style="display:flex;flex-direction:column;justify-content:space-between;gap:20px">
            <div>
              <div class="rec-badge" id="rec-mac"><span class="ember-dot"></span><span data-i18n="download.recommended">${esc(d.recommended)}</span></div>
              <div style="display:flex;align-items:center;gap:14px;margin-bottom:12px">
                <span>${SVG.apple}</span>
                <div>
                  <h2 style="margin:0;font-size:22px" data-i18n="download.macTitle">${esc(d.macTitle)}</h2>
                  <div style="font-size:13px;color:var(--ink-3)" data-i18n="download.macMeta">${esc(d.macMeta)}</div>
                </div>
              </div>
              <p style="margin:0;font-size:14px;color:var(--ink-2)" data-i18n="download.macDesc">${esc(d.macDesc)}</p>
            </div>
            <div>
              <a class="btn btn-ink" id="dl-mac-arm" style="width:100%" href="/dl/mac-arm?src=download">${SVG.dl} <span data-i18n="download.macArm">${esc(d.macArm)}</span></a>
              <div class="center mono" id="dl-mac-meta" style="margin-top:8px;font-size:11.5px;color:var(--ink-3)"></div>
              <div class="brew-strip">
                <code class="mono">${esc(brewCmd)}</code>
                <button type="button" class="plug-btn" style="padding:4px 10px;font-size:11.5px" data-copy-text="${esc(brewCmd)}" data-i18n="download.copy">${esc(d.copy)}</button>
              </div>
              <div class="center" style="margin-top:8px">
                <a id="dl-mac-intel" style="font-size:13px;color:var(--ink-2)" href="/dl/mac-intel?src=download"><span data-i18n="download.macIntel">${esc(d.macIntel)}</span> →</a>
              </div>
            </div>
          </article>

          <article class="wcard hover-lift" style="display:flex;flex-direction:column;justify-content:space-between;gap:20px">
            <div>
              <div class="rec-badge" id="rec-win" hidden><span class="ember-dot"></span><span data-i18n="download.recommended">${esc(d.recommended)}</span></div>
              <div style="display:flex;align-items:center;gap:14px;margin-bottom:12px">
                <span>${SVG.win}</span>
                <div>
                  <h2 style="margin:0;font-size:22px" data-i18n="download.winTitle">${esc(d.winTitle)}</h2>
                  <div style="font-size:13px;color:var(--ink-3)" data-i18n="download.winMeta">${esc(d.winMeta)}</div>
                </div>
              </div>
              <p style="margin:0;font-size:14px;color:var(--ink-2)" data-i18n="download.winDesc">${esc(d.winDesc)}</p>
            </div>
            <div>
              <div class="win-cta-stack">
                <a class="btn btn-ink" id="dl-win-store" style="width:100%" href="${esc(msStoreUrl)}" target="_blank" rel="noopener noreferrer">${SVG.winSm} <span data-i18n="download.winStoreBtn">${esc(d.winStoreBtn)}</span> ↗</a>
                <a class="btn btn-white-out" id="dl-win-exe" style="width:100%" href="/dl/win-x64?src=download">${SVG.dl} <span data-i18n="download.winBtn">${esc(d.winBtn)}</span></a>
              </div>
              <div class="center mono" id="dl-win-meta" style="margin-top:8px;font-size:11.5px;color:var(--ink-3)"></div>
              <div class="center" style="margin-top:8px;font-size:12px;color:var(--ink-3);line-height:1.5">
                <span data-i18n="download.winSigningNote">${esc(d.winSigningNote)}</span> ·
                <a id="dl-win-signing-policy" style="color:var(--ink-2);text-decoration:underline" href="${esc(signingHref)}" data-repo-path-zh="/blob/master/docs/zh-CN/code-signing-policy.md" data-repo-path-en="/blob/master/CODE_SIGNING_POLICY.md" target="_blank" rel="noopener noreferrer"><span data-i18n="download.winSigningPolicy">${esc(d.winSigningPolicy)}</span> ↗</a>
              </div>
            </div>
          </article>
        </div>

        <div class="ios-banner" data-reveal>
          <div class="ios-banner-copy">
            <h2 style="margin:0 0 10px;font-size:24px" data-i18n="download.iosBannerTitle">${esc(d.iosBannerTitle)}</h2>
            <p style="margin:0 0 20px;font-size:14.5px;color:var(--ink-2)" data-i18n="download.iosDesc">${esc(d.iosDesc)}</p>
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <a class="btn btn-ink" id="dl-android-apk" href="${esc(androidApkUrl)}">${SVG.dl} <span data-i18n="download.androidApkCta">${esc(d.androidApkCta)}</span></a>
              <a class="btn btn-ink" id="dl-ios-tf" href="/dl/ios?src=download" target="_blank" rel="noopener"><span data-i18n="download.iosCta">${esc(d.iosCta)}</span> ↗</a>
              <a class="btn btn-white-out" href="${esc(iosRepoUrl)}" target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="download.iosRepoCta">${esc(d.iosRepoCta)}</span></a>
              <a class="btn btn-white-out" href="${esc(androidRepoUrl)}" target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="download.androidRepoCta">${esc(d.androidRepoCta)}</span></a>
            </div>
            <div class="mono" id="dl-android-meta" style="margin-top:10px;font-size:11.5px;color:var(--ink-3)">Android APK v${esc(androidApkVer)} · ${esc(d.androidOtaNote)}</div>
          </div>
          <div style="display:flex;justify-content:center">
            <div class="iphone-float" style="position:static;width:240px;margin-bottom:-72px">
              <div class="iphone-float-in"><img src="/media/ios-home.webp" alt="${esc(d.altIphone)}" data-i18n-alt="download.altIphone" width="750" height="1624" loading="lazy" /></div>
            </div>
          </div>
        </div>

        <div class="term-card" id="linux" style="max-width:none;margin-top:22px" data-reveal>
          <div class="term-top">
            <div class="dark-seg" style="padding:3px" role="group" aria-label="${esc(d.ariaCliTabs)}" data-i18n-aria="download.ariaCliTabs">
              <button type="button" class="dark-seg-btn" style="padding:5px 14px;font-size:12.5px" data-dl-tab="cli" aria-pressed="true" data-i18n="download.tabCli">${esc(d.tabCli)}</button>
              <button type="button" class="dark-seg-btn" style="padding:5px 14px;font-size:12.5px" data-dl-tab="linux" aria-pressed="false" data-i18n="download.tabLinux">${esc(d.tabLinux)}</button>
            </div>
            <button type="button" class="kill-btn" id="dl-copy-btn" style="padding:5px 12px;font-size:12px" data-copy-text="${esc(cliCmd)}" data-i18n="download.copy">${esc(d.copy)}</button>
          </div>
          <pre id="dl-term-pre">${esc(cliCmd)}</pre>
        </div>

        <div style="margin-top:46px" id="faq" data-reveal>
          <h2 style="margin:0 0 16px;font-size:22px" data-i18n="download.faqTitle">${esc(d.faqTitle)}</h2>
          <div id="faq-list">
            ${visibleFaqs
              .map(
                (f, i) => `
              <details class="faq-row"${i === 0 ? ' open' : ''}>
                <summary><span>${esc(f.q)}</span><span class="mono faq-plus">+</span></summary>
                <div class="faq-ans">${esc(f.a)}</div>
              </details>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="dl-oss-bar" data-reveal>
          <div class="dl-oss-left">
            <span class="dl-oss-ic">${SVG.gh}</span>
            <span class="dl-oss-text" data-i18n="download.ossLead">${esc(d.ossLead)}</span>
          </div>
          <a class="dl-oss-link" href="${esc(gh)}" data-github-link target="_blank" rel="noopener noreferrer">
            <span data-i18n="download.ossCta">${esc(d.ossCta)}</span>
            <span class="mono dl-oss-stars" data-gh-stars-pill hidden></span>
          </a>
        </div>
      </div>
    </section>
  `;
}

function renderChangelogMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const c = dict.changelog;
  const sponsorsEnabled = Boolean(copy.sponsorsEnabled);
  const sp0 = sponsorsEnabled ? copy.defaultSponsors?.[0] : null;
  const spTagline = sp0 ? (isEn ? sp0.enTagline || sp0.tagline : sp0.tagline) : '';
  const list = copy.defaultChangelog || [];

  return `
    <section class="sec sec-paper" style="padding-top:clamp(38px,5.5vw,68px)">
      <div class="wrap">
        <div class="eyebrow eyebrow-ember" data-hero-stagger style="--d:0ms" data-i18n="changelog.eyebrowFull">${esc(c.eyebrowFull)}</div>
        <h1 class="h-serif-hero" data-hero-stagger style="--d:80ms">
          <span data-i18n="changelog.h1Short">${esc(c.h1Short)}</span><span class="ember-period" data-i18n-period>${period}</span>
        </h1>

        <div class="cl-pills" id="cl-pills" data-hero-stagger style="--d:160ms">
          <button type="button" class="cl-pill" data-cl-filter="all" aria-pressed="true" data-i18n="changelog.allVersions">${esc(c.allVersions)}</button>
          ${list.map((e) => `<button type="button" class="cl-pill mono" data-cl-filter="${esc(e.version)}" aria-pressed="false">v${esc(e.version)}</button>`).join('')}
        </div>

        <div style="margin-top:34px" id="cl-timeline">
          ${list
            .map((entry, idx) => {
              const title = isEn ? entry.enTitle || entry.title : entry.title;
              const summary = isEn ? entry.enSummary || entry.summary : entry.summary;
              const bullets = (isEn ? entry.enItems || entry.items : entry.items) || [];
              return `
            <article class="cl-row" data-reveal style="--stagger:${Math.min(idx * 50, 200)}ms">
              <div>
                <div class="mono" style="font-size:20px;font-weight:700;display:flex;align-items:center;gap:8px">${idx === 0 ? '<span class="ember-dot"></span>' : ''}v${esc(entry.version)}</div>
                <div class="mono" style="font-size:12.5px;color:var(--ink-3);margin-top:5px">${esc(entry.date)}</div>
              </div>
              <div class="cl-right">
                <h2 style="margin:0 0 8px;font-size:21px;letter-spacing:-0.02em">${esc(title)}</h2>
                <p style="margin:0;font-size:14.5px;color:var(--ink-2)">${esc(summary)}</p>
                <ul class="cl-bullets">${bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
              </div>
            </article>
          `;
            })
            .join('')}
        </div>${
          sponsorsEnabled && sp0
            ? `

        <div class="wcard" id="cl-sponsor-bar" style="margin-top:30px;display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap" data-reveal>
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
            <span style="width:36px;height:36px;border-radius:10px;background:var(--ember-soft);color:var(--ember);font-weight:800;display:inline-flex;align-items:center;justify-content:center">H</span>
            <div>
              <strong style="font-size:15px" data-i18n="home.partnerLabel">${esc(dict.home.partnerLabel)}</strong>
              <div style="font-size:13px;color:var(--ink-2);max-width:480px" data-i18n="home.partnerDesc">${esc(spTagline)}</div>
            </div>
          </div>
          <div style="display:flex;gap:14px;align-items:center">
            <a style="font-size:13.5px;font-weight:600;color:var(--ink-2)" href="${esc(sp0.websiteUrl)}" target="_blank" rel="noopener">hrouter.net ↗</a>
            <button type="button" style="font-size:13.5px;font-weight:600;color:var(--ember)" data-open-sponsor data-i18n="sponsors.applyCta">${esc(dict.sponsors.applyCta)} →</button>
          </div>
        </div>`
            : ''
        }
      </div>
    </section>
  `;
}

function renderPrivacyMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const hrefFor = (p) => localePath(p, locale);
  const gh = `https://github.com/${copy.repo}`;
  const signingHref = isEn ? `${gh}/blob/master/CODE_SIGNING_POLICY.md` : `${gh}/blob/master/docs/zh-CN/code-signing-policy.md`;
  const email = copy.sponsorEmail || 'sponsor@hsocial.app';
  const p = dict.privacy;
  return `
    <section class="sec sec-paper doc-hero">
      <div class="wrap doc-wrap">
        <div class="eyebrow eyebrow-ember" data-hero-stagger style="--d:0ms" data-i18n="privacy.eyebrow">${esc(p.eyebrow)}</div>
        <h1 class="h-hero" data-hero-stagger style="--d:80ms">
          <span data-i18n="privacy.h1">${esc(p.h1)}</span><span class="ember-period" data-i18n-period>${period}</span>
        </h1>
        <p class="subcopy doc-lead" data-hero-stagger style="--d:160ms" data-i18n="privacy.lead">${esc(p.lead)}</p>

        <div class="doc-stack" id="privacy-sections" data-hero-stagger style="--d:220ms">
          ${p.sections
            .map((sec, idx) => {
              const body = Array.isArray(sec.items)
                ? `<ul class="doc-list">${sec.items.map((item) => `<li>${renderRichText(item, { email, locale })}</li>`).join('')}</ul>`
                : (sec.paragraphs || []).map((para) => `<p class="doc-p">${renderRichText(para, { email, locale })}</p>`).join('');
              const footerActions =
                idx === p.sections.length - 1
                  ? `<div class="doc-actions">
                      <a class="btn btn-ink" href="${esc(gh)}" data-github-link target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="privacy.ctaGithub">${esc(p.ctaGithub)}</span></a>
                      <a class="btn btn-white-out" href="${esc(signingHref)}" data-repo-path-zh="/blob/master/docs/zh-CN/code-signing-policy.md" data-repo-path-en="/blob/master/CODE_SIGNING_POLICY.md" target="_blank" rel="noopener noreferrer" data-i18n="privacy.ctaSigning">${esc(p.ctaSigning)}</a>
                      <a class="btn btn-white-out" href="${hrefFor('/security')}" data-page-href="/security" data-i18n="privacy.ctaSecurity">${esc(p.ctaSecurity)}</a>
                      <a class="btn btn-white-out" href="${hrefFor('/support')}" data-page-href="/support" data-i18n="privacy.ctaSupport">${esc(p.ctaSupport)}</a>
                    </div>`
                  : '';
              return `
                <article class="wcard doc-card">
                  <h2 class="doc-h2">${esc(sec.title)}</h2>
                  ${body}
                  ${footerActions}
                </article>
              `;
            })
            .join('')}
        </div>
      </div>
    </section>
  `;
}

function renderSupportMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const hrefFor = (p) => localePath(p, locale);
  const gh = `https://github.com/${copy.repo}`;
  const email = copy.sponsorEmail || 'sponsor@hsocial.app';
  const sp = dict.support;
  return `
    <section class="sec sec-paper doc-hero">
      <div class="wrap doc-wrap">
        <div class="eyebrow eyebrow-ember" data-hero-stagger style="--d:0ms" data-i18n="support.eyebrow">${esc(sp.eyebrow)}</div>
        <h1 class="h-hero" data-hero-stagger style="--d:80ms">
          <span data-i18n="support.h1">${esc(sp.h1)}</span><span class="ember-period" data-i18n-period>${period}</span>
        </h1>
        <p class="subcopy doc-lead" data-hero-stagger style="--d:160ms" data-i18n="support.lead">${esc(sp.lead)}</p>
        <div class="doc-actions doc-hero-actions" data-hero-stagger style="--d:220ms">
          <a class="btn btn-ink" href="${esc(gh)}" data-github-link target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="support.ctaGithub">${esc(sp.ctaGithub)}</span></a>
          <a class="btn btn-white-out" href="${esc(gh)}/issues" data-repo-path="/issues" target="_blank" rel="noopener noreferrer" data-i18n="support.ctaIssues">${esc(sp.ctaIssues)}</a>
          <a class="btn btn-white-out" href="${hrefFor('/download')}" data-page-href="/download" data-i18n="support.ctaDownload">${esc(sp.ctaDownload)}</a>
        </div>

        <div class="doc-stack" data-hero-stagger style="--d:260ms">
          <article class="wcard doc-card">
            <h2 class="doc-h2" data-i18n="support.setupTitle">${esc(sp.setupTitle)}</h2>
            <ol class="doc-list doc-ol" id="support-setup-steps">
              ${sp.setupSteps.map((item) => `<li>${renderRichText(item, { email, locale })}</li>`).join('')}
            </ol>
          </article>

          <article class="wcard doc-card">
            <h2 class="doc-h2" data-i18n="support.troubleTitle">${esc(sp.troubleTitle)}</h2>
            <ul class="doc-list" id="support-trouble-items">
              ${sp.troubleItems.map((item) => `<li>${renderRichText(item, { email, locale })}</li>`).join('')}
            </ul>
          </article>

          <article class="wcard doc-card">
            <h2 class="doc-h2" data-i18n="support.contactTitle">${esc(sp.contactTitle)}</h2>
            <p class="doc-p" id="support-contact-desc">${renderRichText(sp.contactDesc, { email, locale })}</p>
            <div class="doc-actions">
              <a class="btn btn-ink" href="${esc(gh)}/issues/new" data-repo-path="/issues/new" target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="support.ctaNewIssue">${esc(sp.ctaNewIssue)}</span></a>
              <a class="btn btn-white-out" href="${esc(gh)}/releases" data-repo-path="/releases" target="_blank" rel="noopener noreferrer" data-i18n="support.ctaReleases">${esc(sp.ctaReleases)}</a>
              <a class="btn btn-white-out" href="${hrefFor('/privacy')}" data-page-href="/privacy" data-i18n="support.ctaPrivacy">${esc(sp.ctaPrivacy)}</a>
            </div>
          </article>
        </div>
      </div>
    </section>
  `;
}

function renderCompareMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const hrefFor = (p) => localePath(p, locale);
  const cmp = dict.compare;
  return `
    <section class="sec sec-paper doc-hero">
      <div class="wrap cmp-wrap">
        <div class="eyebrow eyebrow-ember" data-hero-stagger style="--d:0ms" data-i18n="compare.eyebrow">${esc(cmp.eyebrow)}</div>
        <h1 class="h-hero" data-hero-stagger style="--d:80ms">
          <span data-i18n="compare.h1">${esc(cmp.h1)}</span><span class="ember-period" data-i18n-period>${period}</span>
        </h1>
        <p class="subcopy doc-lead" data-hero-stagger style="--d:140ms" data-i18n="compare.lead">${esc(cmp.lead)}</p>
        <div class="doc-actions doc-hero-actions" data-hero-stagger style="--d:200ms">
          <a class="btn btn-ink" href="${hrefFor('/download')}" data-page-href="/download">${SVG.dl} <span data-i18n="compare.ctaDownload">${esc(cmp.ctaDownload)}</span></a>
          <a class="btn btn-white-out" href="${hrefFor('/workbench')}" data-page-href="/workbench" data-i18n="compare.ctaWorkbench">${esc(cmp.ctaWorkbench)}</a>
          <a class="btn btn-white-out" href="${hrefFor('/docs')}" data-page-href="/docs" data-i18n="compare.ctaDocs">${esc(cmp.ctaDocs)}</a>
        </div>

        <div class="doc-stack" id="compare-content" data-hero-stagger style="--d:260ms">
          <article class="wcard doc-card">
            <h2 class="doc-h2">${esc(cmp.matrixTitle)}</h2>
            <p class="doc-p">${esc(cmp.matrixNote)}</p>
            <div class="cmp-table-scroll">
              <table class="cmp-table">
                <thead>
                  <tr>
                    ${cmp.matrixCols.map((col, idx) => `<th${idx === 1 ? ' class="cmp-col-self"' : ''}>${esc(col)}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${cmp.matrixRows
                    .map(
                      (row) =>
                        `<tr>${row
                          .map((cell, idx) => `<td${idx === 1 ? ' class="cmp-col-self"' : ''}>${renderRichText(cell, { locale })}</td>`)
                          .join('')}</tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </article>

          <article class="wcard doc-card">
            <h2 class="doc-h2">${esc(cmp.bundleTitle)}</h2>
            <p class="doc-p">${esc(cmp.bundleNote)}</p>
            <div class="cmp-table-scroll">
              <table class="cmp-table cmp-table-narrow">
                <thead>
                  <tr>
                    ${cmp.bundleCols.map((col, idx) => `<th${idx === 2 ? ' class="cmp-col-self"' : ''}>${esc(col)}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${cmp.bundleRows
                    .map(
                      (row) =>
                        `<tr>${row
                          .map((cell, idx) => `<td${idx === 2 ? ' class="cmp-col-self"' : ''}>${renderRichText(cell, { locale })}</td>`)
                          .join('')}</tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </article>

          <article class="wcard doc-card">
            <h2 class="doc-h2">${esc(cmp.scenariosTitle)}</h2>
            <div class="cmp-grid">
              ${cmp.scenarios
                .map(
                  (item) => `
                <div class="cmp-card">
                  <span class="cmp-tag">${esc(item.badge)}</span>
                  <h3 class="cmp-card-title">${esc(item.title)}</h3>
                  <p class="doc-p">${renderRichText(item.desc, { locale })}</p>
                </div>`
                )
                .join('')}
            </div>
          </article>

          <article class="wcard doc-card">
            <h2 class="doc-h2">${esc(cmp.faqsTitle)}</h2>
            <div class="cmp-faq-list">
              ${cmp.faqs
                .map(
                  (item) => `
                <div class="cmp-faq-item">
                  <h3 class="cmp-faq-q">${esc(item.q)}</h3>
                  <p class="doc-p">${renderRichText(item.a, { locale })}</p>
                </div>`
                )
                .join('')}
            </div>
          </article>
        </div>
      </div>
    </section>
  `;
}

function renderDocsMain(copy, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const period = isEn ? '.' : '。';
  const hrefFor = (p) => localePath(p, locale);
  const gh = `https://github.com/${copy.repo}`;
  const docsPath = isEn ? '/tree/master/docs/en' : '/tree/master/docs/zh-CN';
  const dc = dict.docs;
  return `
    <section class="sec sec-paper doc-hero">
      <div class="wrap cmp-wrap">
        <div class="eyebrow eyebrow-ember" data-hero-stagger style="--d:0ms" data-i18n="docs.eyebrow">${esc(dc.eyebrow)}</div>
        <h1 class="h-hero" data-hero-stagger style="--d:80ms">
          <span data-i18n="docs.h1">${esc(dc.h1)}</span><span class="ember-period" data-i18n-period>${period}</span>
        </h1>
        <p class="subcopy doc-lead" data-hero-stagger style="--d:140ms" data-i18n="docs.lead">${esc(dc.lead)}</p>
        <div class="doc-actions doc-hero-actions" data-hero-stagger style="--d:200ms">
          <a class="btn btn-ink" href="${hrefFor('/compare')}" data-page-href="/compare" data-i18n="docs.ctaCompare">${esc(dc.ctaCompare)}</a>
          <a class="btn btn-white-out" href="${hrefFor('/download')}" data-page-href="/download" data-i18n="docs.ctaDownload">${esc(dc.ctaDownload)}</a>
          <a class="btn btn-white-out" href="${hrefFor('/support')}" data-page-href="/support" data-i18n="docs.ctaSupport">${esc(dc.ctaSupport)}</a>
          <a class="btn btn-white-out" href="${esc(gh + docsPath)}" data-repo-path-zh="/tree/master/docs/zh-CN" data-repo-path-en="/tree/master/docs/en" target="_blank" rel="noopener noreferrer">${SVG.gh} <span data-i18n="docs.ctaGithub">${esc(dc.ctaGithub)}</span></a>
        </div>

        <div class="docs-grid" id="docs-groups" data-hero-stagger style="--d:250ms">
          ${dc.groups
            .map(
              (group) => `
            <article class="wcard doc-card">
              <h2 class="doc-h2">${esc(group.title)}</h2>
              <p class="doc-p">${esc(group.desc)}</p>
              <ul class="docs-link-list">
                ${group.links
                  .map((lnk) => {
                    const ext = /^https?:\/\//.test(lnk.href);
                    const href = ext ? lnk.href : hrefFor(lnk.href);
                    return `<li><a href="${esc(href)}"${ext ? ' target="_blank" rel="noopener noreferrer"' : ` data-page-href="${esc(lnk.href)}"`}><span>${esc(lnk.label)}</span><span aria-hidden="true">${ext ? '↗' : '→'}</span></a></li>`;
                  })
                  .join('')}
              </ul>
            </article>`
            )
            .join('')}
        </div>

        <div class="doc-stack" data-hero-stagger style="--d:300ms">
          <article class="wcard doc-card">
            <h2 class="doc-h2" data-i18n="docs.cliTitle">${esc(dc.cliTitle)}</h2>
            <p class="doc-p" data-i18n="docs.cliNote">${esc(dc.cliNote)}</p>
            <pre class="docs-cli-pre"><code>${esc(dc.cliSnippet)}</code></pre>
          </article>
        </div>
      </div>
    </section>
  `;
}

export function renderPageHtml(route, copy, github, safeSiteDataJson, locale = 'zh') {
  const isEn = locale === 'en';
  const dict = isEn ? copy.en : copy.zh;
  const sponsorsEnabled = Boolean(copy.sponsorsEnabled);
  const footerPartner = sponsorsEnabled ? copy.defaultSponsors?.[0] : null;
  const siteUrl = (copy.siteUrl || 'https://hsocial.app').replace(/\/+$/, '');
  const gh = `https://github.com/${copy.repo}`;
  const hrefFor = (p) => localePath(p, locale);
  const pageMeta = dict.pages[route.id] || dict.pages.home;
  const zhUrl = `${siteUrl}${route.path}`;
  const enUrl = `${siteUrl}${localePath(route.path, 'en')}`;
  const canonical = isEn ? enUrl : zhUrl;
  const quickStartHref = isEn ? `${gh}/blob/master/docs/en/quick-start.md` : `${gh}/blob/master/docs/zh-CN/quick-start.md`;
  const mcpHref = isEn ? `${gh}/blob/master/docs/en/mcp.md` : `${gh}/blob/master/docs/zh-CN/mcp.md`;
  const signingHref = isEn ? `${gh}/blob/master/CODE_SIGNING_POLICY.md` : `${gh}/blob/master/docs/zh-CN/code-signing-policy.md`;
  const navTone = route.darkNav ? 'tone-white' : route.id === 'home' ? 'tone-ink' : 'tone-ember';
  const navOrder = [
    ['home', '/', 'nav.overview', dict.nav.overview],
    ['workbench', '/workbench', 'nav.workbench', dict.nav.workbench],
    ['remote', '/remote', 'nav.remote', dict.nav.remote],
    ['marketplace', '/marketplace', 'nav.marketplace', dict.nav.marketplace],
    ['security', '/security', 'nav.security', dict.nav.security],
    ['changelog', '/changelog', 'nav.changelog', dict.nav.changelog],
  ];

  let mainBody = '';
  if (route.id === 'workbench') mainBody = renderWorkbenchMain(copy, locale);
  else if (route.id === 'remote') mainBody = renderRemoteMain(copy, locale);
  else if (route.id === 'marketplace') mainBody = renderMarketplaceMain(copy, locale);
  else if (route.id === 'security') mainBody = renderSecurityMain(copy, locale);
  else if (route.id === 'download') mainBody = renderDownloadMain(copy, locale);
  else if (route.id === 'changelog') mainBody = renderChangelogMain(copy, locale);
  else if (route.id === 'compare') mainBody = renderCompareMain(copy, locale);
  else if (route.id === 'docs') mainBody = renderDocsMain(copy, locale);
  else if (route.id === 'privacy') mainBody = renderPrivacyMain(copy, locale);
  else if (route.id === 'support') mainBody = renderSupportMain(copy, locale);
  else mainBody = renderHomeMain(copy, locale);

  const jsonLd = buildJsonLd(route, copy, siteUrl, locale);

  return `<!doctype html>
<html lang="${isEn ? 'en' : 'zh-CN'}" data-page="${esc(route.id)}" data-locale="${locale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(pageMeta.title)}</title>
  <meta name="description" content="${esc(pageMeta.desc)}" />
  <meta name="keywords" content="${esc(dict.keywords)}" />
  <meta name="author" content="honestTai-studio" />
  <meta name="theme-color" content="${route.darkNav ? '#121110' : '#f7f6f2'}" />
  <link rel="canonical" href="${esc(canonical)}" />
  <link rel="alternate" hreflang="zh-CN" href="${esc(zhUrl)}" />
  <link rel="alternate" hreflang="en" href="${esc(enUrl)}" />
  <link rel="alternate" hreflang="x-default" href="${esc(enUrl)}" />
  <link rel="alternate" type="text/plain" title="LLMs.txt" href="${esc(siteUrl)}/llms.txt" />
  <link rel="icon" type="image/png" href="/media/logo.png" />
  <link rel="apple-touch-icon" href="/media/logo.png" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="hsocial" />
  <meta property="og:title" content="${esc(pageMeta.title)}" />
  <meta property="og:description" content="${esc(pageMeta.desc)}" />
  <meta property="og:url" content="${esc(canonical)}" />
  <meta property="og:image" content="${esc(siteUrl)}/media/og-cover.jpg" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="675" />
  <meta property="og:locale" content="${isEn ? 'en_US' : 'zh_CN'}" />
  <meta property="og:locale:alternate" content="${isEn ? 'zh_CN' : 'en_US'}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(pageMeta.title)}" />
  <meta name="twitter:description" content="${esc(pageMeta.desc)}" />
  <meta name="twitter:image" content="${esc(siteUrl)}/media/og-cover.jpg" />
  <link rel="stylesheet" href="/style.css?v=${ASSET_VER}" />
  <script type="application/ld+json">${jsonLd}</script>
</head>
<body>
  <div class="ann-bar" id="ann-bar" hidden></div>

  <header class="gnav${route.darkNav ? ' nav-dark' : ''}">
    <div class="gnav-in">
      <a class="brand" href="${hrefFor('/')}" data-page-href="/">
        <img src="/media/logo.png" alt="hsocial" width="26" height="26" />
        <span>hsocial</span>
      </a>
      <nav class="gnav-links" aria-label="${esc(dict.nav.ariaMain)}" data-i18n-aria="nav.ariaMain">
        ${navOrder
          .map(
            ([id, href, i18nKey, label]) =>
              `<a class="gnav-link" href="${hrefFor(href)}" data-page-href="${href}" data-i18n="${i18nKey}"${id === route.id ? ' aria-current="page"' : ''}>${esc(label)}</a>`
          )
          .join('')}
      </nav>
      <div class="gnav-right">
        <button type="button" class="lang-btn" data-lang-toggle data-i18n="nav.lang" data-i18n-aria="nav.ariaLang" aria-label="${esc(dict.nav.ariaLang)}">${esc(dict.nav.lang)}</button>
        <a class="nav-dl-btn ${navTone}" href="${hrefFor('/download')}" data-page-href="/download">${SVG.dl} <span data-i18n="nav.downloadCta">${esc(dict.nav.downloadCta)}</span></a>
        <button type="button" class="nav-menu-btn" id="nav-menu-btn" aria-expanded="false" aria-controls="mobile-nav-drawer" aria-label="${esc(dict.nav.ariaMobileMenu)}">
          <span class="nav-menu-ic-open">${SVG.menu}</span>
          <span class="nav-menu-ic-close" hidden>${SVG.close}</span>
        </button>
      </div>
    </div>
    <div class="scroll-rail" aria-hidden="true"><div class="scroll-rail-fill" id="scroll-rail-fill"></div></div>
    <nav class="mobile-nav-drawer" id="mobile-nav-drawer" aria-label="${esc(dict.nav.ariaMain)}" data-i18n-aria="nav.ariaMain" hidden>
      <div class="mobile-nav-list">
        ${navOrder
          .map(
            ([id, href, i18nKey, label]) =>
              `<a class="mobile-nav-link" href="${hrefFor(href)}" data-page-href="${href}" data-i18n="${i18nKey}"${id === route.id ? ' aria-current="page"' : ''}>${esc(label)}</a>`
          )
          .join('')}
      </div>
      <div class="mobile-nav-foot">
        <a class="btn ${route.darkNav ? 'btn-ember' : 'btn-ink'}" style="width:100%" href="${hrefFor('/download')}" data-page-href="/download">${SVG.dl} <span data-i18n="nav.downloadCta">${esc(dict.nav.downloadCta)}</span></a>
      </div>
    </nav>
  </header>

  <main>${mainBody}</main>

  <footer class="${route.darkFooter ? 'gfooter-dark' : 'gfooter-light'}">
    <div class="wrap">
      <div class="foot-cols">
        <div>
          <a href="${hrefFor('/')}" data-page-href="/" style="display:inline-flex;align-items:center;gap:8px;margin-bottom:8px;font-weight:700;color:${route.darkFooter ? '#ffffff' : 'var(--ink)'}">
            <img src="/media/logo.png" alt="" width="20" height="20" style="width:20px;height:20px;border-radius:5px" />
            <span>hsocial</span>
          </a>
          <p style="margin:0;max-width:230px;line-height:1.6" data-i18n="footer.tagline">${esc(dict.footer.tagline)}</p>
        </div>
        <div class="foot-col">
          <h4 data-i18n="footer.cols.explore">${esc(dict.footer.cols.explore)}</h4>
          <ul>
            <li><a href="${hrefFor('/')}" data-page-href="/" data-i18n="footer.links.overview">${esc(dict.footer.links.overview)}</a></li>
            <li><a href="${hrefFor('/workbench')}" data-page-href="/workbench" data-i18n="footer.links.workbench">${esc(dict.footer.links.workbench)}</a></li>
            <li><a href="${hrefFor('/remote')}" data-page-href="/remote" data-i18n="footer.links.remote">${esc(dict.footer.links.remote)}</a></li>
            <li><a href="${hrefFor('/marketplace')}" data-page-href="/marketplace" data-i18n="footer.links.marketplace">${esc(dict.footer.links.marketplace)}</a></li>
            <li><a href="${hrefFor('/compare')}" data-page-href="/compare" data-i18n="footer.links.compare">${esc(dict.footer.links.compare)}</a></li>
          </ul>
        </div>
        <div class="foot-col">
          <h4 data-i18n="footer.cols.dev">${esc(dict.footer.cols.dev)}</h4>
          <ul>
            <li><a href="${hrefFor('/docs')}" data-page-href="/docs" data-i18n="footer.links.docs">${esc(dict.footer.links.docs)}</a></li>
            <li><a href="${esc(gh)}" data-github-link target="_blank" rel="noopener noreferrer">GitHub ↗ <span class="mono" data-gh-stars style="font-size:11px;opacity:0.75"></span></a></li>
            <li><a href="${esc(gh)}/blob/master/LICENSE" data-repo-path="/blob/master/LICENSE" target="_blank" rel="noopener noreferrer">MIT License</a></li>
            <li><a href="${esc(quickStartHref)}" data-repo-path-zh="/blob/master/docs/zh-CN/quick-start.md" data-repo-path-en="/blob/master/docs/en/quick-start.md" target="_blank" rel="noopener noreferrer" data-i18n="footer.links.quickstart">${esc(dict.footer.links.quickstart)}</a></li>
            <li><a href="${esc(mcpHref)}" data-repo-path-zh="/blob/master/docs/zh-CN/mcp.md" data-repo-path-en="/blob/master/docs/en/mcp.md" target="_blank" rel="noopener noreferrer" data-i18n="footer.links.mcp">${esc(dict.footer.links.mcp)}</a></li>
          </ul>
        </div>
        <div class="foot-col">
          <h4 data-i18n="footer.cols.get">${esc(dict.footer.cols.get)}</h4>
          <ul>
            <li><a href="${hrefFor('/download')}" data-page-href="/download" data-i18n="footer.links.download">${esc(dict.footer.links.download)}</a></li>
            <li><a href="${esc(copy.msStoreUrl || 'https://apps.microsoft.com/detail/9N063TMS0VHH')}" target="_blank" rel="noopener noreferrer" data-i18n="footer.links.msStore">${esc(dict.footer.links.msStore)}</a></li>
            <li><a href="/dl/ios?src=footer" data-dl-footer-ios target="_blank" rel="noopener" data-i18n="footer.links.ios">${esc(dict.footer.links.ios)}</a></li>
            <li><a href="https://github.com/${esc(copy.androidRepo || 'honestTai/hsocial-android')}" target="_blank" rel="noopener noreferrer" data-i18n="footer.links.android">${esc(dict.footer.links.android)}</a></li>
            <li><a href="${hrefFor('/changelog')}" data-page-href="/changelog" data-i18n="footer.links.changelog">${esc(dict.footer.links.changelog)}</a></li>
            <li><a href="/llms.txt">llms.txt</a></li>
          </ul>
        </div>
        <div class="foot-col">
          <h4 data-i18n="footer.cols.eco">${esc(dict.footer.cols.eco)}</h4>
          <ul>
            <li><a href="${hrefFor('/security')}" data-page-href="/security" data-i18n="footer.links.security">${esc(dict.footer.links.security)}</a></li>
            <li><a href="${esc(signingHref)}" data-repo-path-zh="/blob/master/docs/zh-CN/code-signing-policy.md" data-repo-path-en="/blob/master/CODE_SIGNING_POLICY.md" target="_blank" rel="noopener noreferrer" data-i18n="footer.links.codeSigningPolicy">${esc(dict.footer.links.codeSigningPolicy)}</a></li>
            <li><a href="${hrefFor('/privacy')}" data-page-href="/privacy" data-i18n="footer.links.privacy">${esc(dict.footer.links.privacy)}</a></li>
            <li><a href="${hrefFor('/support')}" data-page-href="/support" data-i18n="footer.links.support">${esc(dict.footer.links.support)}</a></li>${
              sponsorsEnabled
                ? `${
                    footerPartner
                      ? `
            <li><a href="${esc(footerPartner.websiteUrl)}" data-partner-footer-link target="_blank" rel="noopener" data-i18n="footer.links.hrouter">${esc(dict.footer.links.hrouter)}</a></li>`
                      : ''
                  }
            <li><button type="button" data-open-sponsor data-i18n="footer.links.sponsor">${esc(dict.footer.links.sponsor)}</button></li>`
                : ''
            }
          </ul>
        </div>
      </div>
      <div class="foot-bottom">
        <span data-i18n="footer.legal">${esc(dict.footer.legal)}</span>
        <span class="mono"><span data-ver-text>v${esc(copy.version)}</span> · honestTai-studio</span>
      </div>
    </div>
  </footer>${
    sponsorsEnabled
      ? `

  <!-- Sponsor Application Modal (Live POST /api/public/sponsors/apply) -->
  <div class="modal-bg" id="sponsor-modal" hidden>
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="sp-modal-title">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <h3 id="sp-modal-title" style="margin:0;font-size:19px" data-i18n="modal.title">${esc(dict.modal.title)}</h3>
        <button type="button" id="sp-modal-close" aria-label="${esc(dict.modal.close)}" data-i18n-aria="modal.close" style="font-size:18px;opacity:0.65">✕</button>
      </div>
      <p style="margin:0 0 16px;font-size:13.5px;color:var(--ink-2)" data-i18n="modal.sub">${esc(dict.modal.sub)}</p>
      <form id="sponsor-form">
        <input type="text" name="_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;opacity:0" aria-hidden="true" />
        <div class="m-field"><label for="sp-brand" data-i18n="modal.brand">${esc(dict.modal.brand)}</label><input id="sp-brand" name="brandName" required placeholder="${esc(dict.modal.brandPh)}" data-i18n-ph="modal.brandPh" /></div>
        <div class="m-field"><label for="sp-applicant" data-i18n="modal.applicant">${esc(dict.modal.applicant)}</label><input id="sp-applicant" name="applicantName" placeholder="${esc(dict.modal.applicantPh)}" data-i18n-ph="modal.applicantPh" /></div>
        <div class="m-field"><label for="sp-email" data-i18n="modal.email">${esc(dict.modal.email)}</label><input id="sp-email" name="email" type="email" required placeholder="${esc(dict.modal.emailPh)}" data-i18n-ph="modal.emailPh" /></div>
        <div class="m-field">
          <label for="sp-tier" data-i18n="modal.tier">${esc(dict.modal.tier)}</label>
          <select id="sp-tier" name="tier">
            ${dict.modal.tiers.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}
          </select>
        </div>
        <div class="m-field"><label for="sp-tagline" data-i18n="modal.tagline">${esc(dict.modal.tagline)}</label><input id="sp-tagline" name="tagline" placeholder="${esc(dict.modal.taglinePh)}" data-i18n-ph="modal.taglinePh" /></div>
        <div class="m-field"><label for="sp-website" data-i18n="modal.website">${esc(dict.modal.website)}</label><input id="sp-website" name="websiteUrl" type="url" placeholder="https://" /></div>
        <div class="m-field"><label for="sp-msg" data-i18n="modal.message">${esc(dict.modal.message)}</label><textarea id="sp-msg" name="message" rows="2" placeholder="${esc(dict.modal.messagePh)}" data-i18n-ph="modal.messagePh"></textarea></div>
        <button type="submit" id="sp-submit-btn" class="btn btn-ink" style="width:100%;margin-top:4px" data-i18n="modal.submit">${esc(dict.modal.submit)}</button>
        <div class="form-msg" id="sp-form-msg"></div>
      </form>
    </div>
  </div>`
      : ''
  }

  <!-- Post-Download Lightweight GitHub Star Toast -->
  <aside class="dl-star-toast" id="dl-star-toast" role="status" aria-live="polite" aria-labelledby="dl-star-toast-title" hidden>
    <div class="dl-star-toast-head">
      <div class="dl-star-toast-title-row">
        <span class="dl-star-toast-dot" aria-hidden="true"></span>
        <strong class="dl-star-toast-title" id="dl-star-toast-title" data-i18n="downloadToast.title">${esc(dict.downloadToast.title)}</strong>
      </div>
      <button type="button" class="dl-star-toast-close" id="dl-star-toast-close" aria-label="${esc(dict.downloadToast.closeAria)}" data-i18n-aria="downloadToast.closeAria">×</button>
    </div>
    <p class="dl-star-toast-body" data-i18n="downloadToast.body">${esc(dict.downloadToast.body)}</p>
    <div class="dl-star-toast-foot">
      <a class="dl-star-toast-cta" id="dl-star-toast-cta" href="${esc(gh)}" data-github-link target="_blank" rel="noopener noreferrer">
        ${SVG.star}
        <span data-i18n="downloadToast.cta">${esc(dict.downloadToast.cta)}</span>
      </a>
      <span class="dl-star-toast-count mono" id="dl-star-toast-count" hidden></span>
    </div>
  </aside>

  <script>window.__HSOCIAL_SITE__=${safeSiteDataJson};</script>
  <script defer src="/app.js?v=${ASSET_VER}"></script>
</body>
</html>
`;
}
