#!/usr/bin/env node
// Build official multi-page hsocial website into website/dist/ (zero framework dependencies)
// Emits 22 Zero-JS pre-rendered HTML pages (11 zh-CN + 11 en) + per-page Schema.org JSON-LD + bidirectional hreflang sitemap.xml + robots.txt + GEO (llms.txt & llms-full.txt)
// Usage:
//   node website/build.mjs           -> generates website/dist/
//   node website/build.mjs --sync    -> refreshes src/github.json from local git commits before building
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES, localePath, renderPageHtml } from './src/templates.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, 'src');
const dist = join(here, 'dist');

const defaultChangelog = JSON.parse(readFileSync(join(src, 'changelog.json'), 'utf8'));
const copy = {
  ...JSON.parse(readFileSync(join(src, 'copy.json'), 'utf8')),
  defaultChangelog,
};
const github = existsSync(join(src, 'github.json'))
  ? JSON.parse(readFileSync(join(src, 'github.json'), 'utf8'))
  : { release: copy.version, commits: 0, days: [] };

if (process.argv.includes('--sync')) {
  try {
    const raw = execFileSync('git', ['log', '--format=%ad', '--date=short'], {
      cwd: join(here, '..'),
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .filter(Boolean);
    const days = {};
    for (const day of raw) days[day] = (days[day] || 0) + 1;
    github.release = copy.version;
    github.days = Object.entries(days).sort().slice(-14);
    github.commits = Object.values(days).reduce((a, b) => a + b, 0);
    writeFileSync(join(src, 'github.json'), JSON.stringify(github, null, 2) + '\n');
  } catch {}
} else {
  github.release = copy.version;
}

const SITE_URL = (copy.siteUrl || 'https://hsocial.app').replace(/\/+$/, '');
const REPO = copy.repo;
const GH = `https://github.com/${REPO}`;
const TESTFLIGHT = copy.iosTestFlightUrl || 'https://testflight.apple.com/join/FnP6fz5z';
const MS_STORE = copy.msStoreUrl || 'https://apps.microsoft.com/detail/9N063TMS0VHH';
const TODAY = new Date().toISOString().slice(0, 10);
const INDEXNOW_KEY = 'hsocial-indexnow-2026-8f4a2c9e1b7d3e6a';
const sponsorsEnabled = Boolean(copy.sponsorsEnabled);

const stripSponsorDict = (dict) => {
  if (!dict || typeof dict !== 'object') return dict;
  const { sponsors: _sponsors, modal: _modal, ...rest } = dict;
  const home = rest.home ? { ...rest.home } : undefined;
  if (home) {
    delete home.partnerLabel;
    delete home.partnerDesc;
  }
  const footer = rest.footer
    ? {
        ...rest.footer,
        links: rest.footer.links ? { ...rest.footer.links } : undefined,
      }
    : undefined;
  if (footer?.links) {
    delete footer.links.sponsor;
    delete footer.links.hrouter;
  }
  const download = rest.download
    ? {
        ...rest.download,
        faqs: Array.isArray(rest.download.faqs) ? rest.download.faqs.filter((f) => !f.sponsorOnly) : rest.download.faqs,
      }
    : undefined;
  return {
    ...rest,
    ...(home ? { home } : {}),
    ...(footer ? { footer } : {}),
    ...(download ? { download } : {}),
  };
};

const siteData = {
  ...copy,
  defaultSponsors: sponsorsEnabled ? copy.defaultSponsors : [],
  zh: sponsorsEnabled ? copy.zh : stripSponsorDict(copy.zh),
  en: sponsorsEnabled ? copy.en : stripSponsorDict(copy.en),
  github,
};
const safeJson = JSON.stringify(siteData).replace(/</g, '\\u003c');

// =========================================================================
// SEO & GEO Metadata Files (robots.txt, multi-page sitemap.xml, llms.txt, llms-full.txt)
// =========================================================================
const robotsTxt = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /dl/

# Explicitly welcome AI search & retrieval crawlers (GEO)
User-agent: GPTBot
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: OAI-SearchBot
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: ChatGPT-User
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: ClaudeBot
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: Claude-Web
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: anthropic-ai
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: PerplexityBot
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: Google-Extended
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: Applebot-Extended
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: DeepSeekBot
Allow: /
Disallow: /api/
Disallow: /dl/

User-agent: DuckAssistBot
Allow: /
Disallow: /api/
Disallow: /dl/

Sitemap: ${SITE_URL}/sitemap.xml
# AI Index: ${SITE_URL}/llms.txt
# AI Full Context: ${SITE_URL}/llms-full.txt
`;

const sitemapEntries = ROUTES.flatMap((r) => {
  const zhHref = `${SITE_URL}${r.path}`;
  const enHref = `${SITE_URL}${localePath(r.path, 'en')}`;
  const alternates = `    <xhtml:link rel="alternate" hreflang="zh-CN" href="${zhHref}" />
    <xhtml:link rel="alternate" hreflang="en" href="${enHref}" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${enHref}" />`;
  return [
    `  <url>
    <loc>${zhHref}</loc>
${alternates}
    <lastmod>${TODAY}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${r.priority}</priority>
  </url>`,
    `  <url>
    <loc>${enHref}</loc>
${alternates}
    <lastmod>${TODAY}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${r.priority}</priority>
  </url>`,
  ];
}).join('\n');

const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${sitemapEntries}
</urlset>
`;

const llmsTxt = `# hsocial — 开源本地多设备 AI Agent 协同工作台 / Open-Source Local-First Multi-Device AI Agent Workbench

> **中文核心定位（MIT 开源 · v${copy.version}）**：**hsocial**（官网 ${SITE_URL}/ · GitHub ${GH}）是 honestTai-studio 打造的**开源本地优先多设备 AI Agent 协同工作台**——让你的 Agent 与设备开始彼此社交。在一座零阴影极简工作台里，跨 **macOS、Windows、7×24 无头 Linux 服务器、iOS 与 Android（零 GMS）** 五端统筹编排 **29 款 AI 编程引擎**（7 款原生托管：Claude Code、Codex、Antigravity、Gemini CLI、Kimi Code、Qwen Code、OpenCode + 22 款 ACP 外部引擎），支持实时会话拓扑画布、分屏监控、Git Worktree 隔离、**P2P 全局 Wiki 与共享记忆同步**、**46 项 MCP 控制中心 v2（OAuth 2.1 + 13 项 Google 服务 + 无密钥跨机同步）**、无限画布、Workspace-App 插件热加载、**手机远程审批**、内置 iOS/Android 模拟器、本地隐私语音、macOS 后台静默操控与 **4K/60fps 硬件远程桌面**，全程 **Noise IK 端到端加密**，零云端账号、零卡密。
> **开源协议与品牌消歧**：hsocial 自 \`v0.8.2\` 起采用 **MIT 开源协议**（此前公开发布的 \`v0.6.0\` 至 \`v0.8.1\` 版本采用 AGPL-3.0）；hsocial 是开发者本地多设备 AI Agent 协同工作台，**并非**消费级社交网络、IM 聊天软件或社媒营销代运营工具。

> **English Summary (MIT Open Source · v${copy.version})**: Open-source (MIT since v0.8.2; earlier public releases v0.6.0–v0.8.1 used AGPL-3.0) local-first multi-device AI Agent workbench by honestTai-studio — where your agents and devices socialize. Orchestrate 29 AI engines (7 first-class managed + 22 external ACP harnesses) across macOS, Windows, 24/7 headless Linux servers, iOS, and Android with live session topology canvas, floating mini-map & split monitor, P2P Global Wiki & shared memory sync, infinite canvas, Git worktrees, 46-entry MCP Control Center v2 (OAuth 2.1 + 13 Google services), sandboxed Workspace-App plugins, 4K/60fps hardware Remote Desktop, built-in iOS & Android simulators, local privacy-first Voice Input, silent macOS background Computer Control, 26-tool stdio MCP, and Noise IK end-to-end encryption — zero cloud accounts, zero license keys.

## Site Map / 站点地图（中文根目录 \`/\` · 英文 \`/en\`）
- [产品概览与实时拓扑 / Overview & Live Multi-Device Topology](${SITE_URL}/) ([EN](${SITE_URL}/en))
- [选型对比 / Compare Workbenches (hsocial vs OpenClaw, Cherry Studio, OpenAgents, OpenCode & DIY Stack)](${SITE_URL}/compare) ([EN](${SITE_URL}/en/compare))
- [官方文档中心 / Documentation Hub](${SITE_URL}/docs) ([EN](${SITE_URL}/en/docs))
- [工作台与 29 款引擎、P2P 全局 Wiki 与 MCP 控制中心 / Workbench & MCP Hub](${SITE_URL}/workbench) ([EN](${SITE_URL}/en/workbench))
- [五端互联与 4K 控屏 / 5-Device Social Mesh & 4K Remote Desktop](${SITE_URL}/remote) ([EN](${SITE_URL}/en/remote))
- [官方插件市场与 26 工具 stdio MCP / Official Marketplace](${SITE_URL}/marketplace) ([EN](${SITE_URL}/en/marketplace))
- [零信任安全架构 / Zero-Trust Security & Permission Matrix](${SITE_URL}/security) ([EN](${SITE_URL}/en/security))
- [五端下载与 Linux 节点部署 / 5-Platform Download & Linux Node](${SITE_URL}/download) ([EN](${SITE_URL}/en/download))
- [更新日志 (v${copy.version} · MIT) / Release Changelog](${SITE_URL}/changelog) ([EN](${SITE_URL}/en/changelog))
- [隐私政策（零数据收集） / Privacy Policy](${SITE_URL}/privacy) ([EN](${SITE_URL}/en/privacy))
- [配对与技术支持 / Support & Quick Setup Guide](${SITE_URL}/support) ([EN](${SITE_URL}/en/support))
- [完整机器可读技术参考 / Full Machine-Readable Technical Reference](${SITE_URL}/llms-full.txt)
- [GitHub Repository](${GH})
- [Windows Microsoft Store (Signed MSIX)](${MS_STORE})
- [Open-Source iOS Companion](https://github.com/${copy.iosRepo || 'honestTai/hsocial-mobile'})
- [Open-Source Android Companion (Zero GMS)](https://github.com/${copy.androidRepo || 'honestTai/hsocial-android'})

## Key Capabilities / 核心能力清单 (v${copy.version})
- **多设备多引擎协同（Agent 与 Agent 社交） / Agent-to-Agent Social & Live Topology Canvas**: 跨 Mac / Windows / Linux 编排 29 款 AI 编程引擎（Claude Code、Codex、Antigravity、Gemini CLI、Kimi Code、Qwen Code、OpenCode + 22 款 ACP，37 套供应商预设、可拖动 \`EffortSlider\`），提供 \`Parent -> Child\` 实时会话拓扑画布、浮窗缩略图、分屏监控、Git Worktree 隔离、AI Tab 续写与 Claude Code / Codex / T3 Code 历史会话一键导入。
- **P2P 全局 Wiki 与共享记忆 / P2P Global Wiki, Force Graph & Shared Memory**: 内置多知识库 Markdown 全局 Wiki 与实时力导图谱（\`WikiLiveGraphCanvas\`），基于 Noise IK 加密在已配对设备间点对点同步全局 Wiki 与共享本地记忆，让多台设备、多款引擎共用同一套项目规范与踩坑记忆。
- **独立 MCP 控制中心 v2 与 26 工具 stdio MCP / Standalone MCP Control Center v2**: 7 大分类 46 项内置目录、引导式 OAuth 2.1、无密钥跨机同步（\`mcp.syncToPeers\`）、远程代理授权、13 项 Google 服务套件（Workspace + Forms/Meet/Classroom/YouTube）、roots 作用域 \`hsocial-chrome\` CDP，以及 26 个全注解开源核心 stdio MCP 工具。
- **无限画布、Workspace-App 插件宿主 v1 与官方市场 / Infinite Canvas & Marketplace**: 无限批注画布、原生 HTML/PDF/Office/音视频预览，平台无关开源核心按需热加载经 SHA-256 校验的工作台应用插件（Creator Studio、ZZ Geo、Device Doctor）至 \`~/.hsocial/plugins/\`，支持移动端桥接、6 小时静默更新与自动回滚。
- **五端 Noise IK 加密网、手机远程审批与 4K 控屏 / 5-Platform Mesh & 4K Remote Desktop**: Mac / Windows / Linux / iOS / Android 一次配对互相引荐（局域网 / Tailscale / 官方免费或自建零知识中继），支持苹果 ScreenCaptureKit+VideoToolbox 与 Windows Rust DXGI+Media Foundation 4K/60fps 硬件控屏、手机单次 \`confirmToken\` 写入审批、内置 iOS/Android 模拟器控制、本地语音输入、macOS 后台静默操控（硬编码密码库屏蔽）、64 MiB 加密收件箱与内置独立 Node.js 运行时。${
  sponsorsEnabled && copy.defaultSponsors?.[0]
    ? `

## Premier Sponsor
- **${copy.defaultSponsors[0].name}** (${String(copy.defaultSponsors[0].websiteUrl || '').split('?')[0]}): ${copy.defaultSponsors[0].enTagline}
- Sponsorship inquiries: ${SITE_URL}/en or ${copy.sponsorEmail}`
    : ''
}
`;

const visibleEnFaqs = (copy.en.download.faqs || []).filter((f) => sponsorsEnabled || !f.sponsorOnly);
const visibleZhCompareFaqs = copy.zh.compare?.faqs || [];
const visibleEnCompareFaqs = copy.en.compare?.faqs || [];

const llmsFullTxt = `# hsocial — Complete Bilingual Product & Technical Reference / 完整产品与技术参考 (v${copy.version})

Canonical URL: ${SITE_URL}/ (English: ${SITE_URL}/en)
Repository: ${GH}
License: MIT (since v0.8.2; earlier public releases from v0.6.0 through v0.8.1 used AGPL-3.0)
Latest Version: v${copy.version}
${sponsorsEnabled ? `Contact & Sponsorship: ${copy.sponsorEmail}` : `Contact: ${copy.sponsorEmail}`}

> **中文品牌消歧与核心定义**：hsocial（${SITE_URL}/）是 honestTai-studio 开源（MIT）的本地多设备 AI Agent 协同工作台，主打「Agent 与 Agent 社交、设备与设备社交」，覆盖 macOS / Windows / 7×24 Linux 无头节点 / iOS / Android，支持 29 款 AI 编程引擎实时拓扑画布、P2P 全局 Wiki 与共享记忆、46 项 MCP 控制中心 v2、手机远程审批、内置 iOS/Android 模拟器与 4K/60fps 硬件远程桌面；不是消费级社交网络、IM 聊天工具或社媒代运营平台。

## 1. Multi-Page Official Site Directory / 官网页面目录
${ROUTES.map((r) => `- **${copy.zh.pages[r.id]?.title || r.id}** (${SITE_URL}${r.path}) / **${copy.en.pages[r.id]?.title || r.id}** (${SITE_URL}${localePath(r.path, 'en')}) — ${copy.en.pages[r.id]?.desc || ''}`).join('\n')}

## 2. Core Architecture & Capabilities / 核心架构与能力
- **Workbench (${SITE_URL}/workbench · EN: ${SITE_URL}/en/workbench)**: ${copy.zh.workbench.sub} | ${copy.en.workbench.sub}
  ${copy.en.workbench.inspectors.map((i) => `  - **${i.tab}**: ${i.desc}`).join('\n')}
  ${copy.en.workbench.specs.map((s) => `  - **${s.k} (${s.t})**: ${s.d}`).join('\n')}
- **Remote Desktop & Device Mesh (${SITE_URL}/remote · EN: ${SITE_URL}/en/remote)**: ${copy.zh.remote.sub} | ${copy.en.remote.sub}
  ${copy.en.remote.rdCards.map((c) => `  - **${c.badge} (${c.title})**: ${c.desc}`).join('\n')}
  ${copy.en.remote.topos.map((tp) => `  - **${tp.tab} (${tp.latency})**: ${tp.desc}`).join('\n')}
- **Security & Zero-Trust Boundaries (${SITE_URL}/security · EN: ${SITE_URL}/en/security)**: ${copy.zh.security.sub} | ${copy.en.security.sub}
  ${copy.en.security.levels.map((l) => `  - **${l.name}**: ${l.desc}`).join('\n')}
  ${copy.en.security.pillars.map((p) => `  - **${p.k}. ${p.t}**: ${p.d}`).join('\n')}

## 3. Architecture & Selection Comparison (${SITE_URL}/compare · EN: ${SITE_URL}/en/compare)
### Local AI Agent Tools Matrix — 中文对比 (hsocial vs OpenClaw / Cherry Studio / OpenAgents / OpenCode)
${(copy.zh.compare?.matrixRows || []).map((row) => `- **${row[0]}**: hsocial = ${row[1]} | OpenClaw = ${row[2]} | Cherry Studio = ${row[3]} | OpenAgents = ${row[4]} | OpenCode = ${row[5]}`).join('\n')}

### Local AI Agent Tools Matrix — English Comparison
${(copy.en.compare?.matrixRows || []).map((row) => `- **${row[0]}**: hsocial = ${row[1]} | OpenClaw = ${row[2]} | Cherry Studio = ${row[3]} | OpenAgents = ${row[4]} | OpenCode = ${row[5]}`).join('\n')}

### All-in-One vs DIY Stack — 中文对比 (ccb + Happy/Remote AI + OpenWiki/Obsidian + Syncthing)
${(copy.zh.compare?.bundleRows || []).map((row) => `- **${row[0]}**: 拼装方案 = ${row[1]} | hsocial 一体化 = ${row[2]}`).join('\n')}

### All-in-One vs DIY Stack — English Comparison
${(copy.en.compare?.bundleRows || []).map((row) => `- **${row[0]}**: DIY Stack = ${row[1]} | hsocial All-in-One = ${row[2]}`).join('\n')}

## 4. Official Marketplace & 26-Tool stdio MCP (${SITE_URL}/marketplace · EN: ${SITE_URL}/en/marketplace)
${copy.defaultMarketplace.map((m) => `- **${m.name} / ${m.enName}** (\`${m.id}\`, ${m.kind}, v${m.version} by ${m.enAuthor}): ${m.description} | ${m.enDescription}`).join('\n')}

## 5. Download & Self-Hosting (${SITE_URL}/download · EN: ${SITE_URL}/en/download)
- macOS Apple Silicon (.dmg, Apple Notarized): ${SITE_URL}/dl/mac-arm
- macOS Homebrew Cask: \`${copy.homebrewCmd || 'brew install --cask honestTai/tap/hsocial'}\`
- Windows x64 (Microsoft Store — Official Signed MSIX, zero SmartScreen): ${MS_STORE}
- Windows x64 Direct Installer (.exe): ${SITE_URL}/dl/win-x64
- iOS Companion (Open Source + TestFlight): ${TESTFLIGHT} · https://github.com/${copy.iosRepo || 'honestTai/hsocial-mobile'}
- Android Companion (Signed APK + In-App OTA Updates, Zero GMS): ${copy.androidApkUrl || `https://github.com/${copy.androidRepo || 'honestTai/hsocial-android'}/releases/latest`} · https://github.com/${copy.androidRepo || 'honestTai/hsocial-android'}
- CLI & 26-Tool stdio MCP:
  \`\`\`bash
  git clone ${GH}.git && cd hsocial
  npm ci && npm run build && npm link
  hsocial doctor && hsocial mcp install --agent claude
  \`\`\`
- Headless Linux Node & Optional Self-Hosted Zero-Knowledge Relay:
  \`\`\`bash
  cd deploy/linux-node && docker compose up -d --build
  docker exec -it hsocial-node node /app/dist-linux/daemon.js pair
  \`\`\`

## 6. Release History (${SITE_URL}/changelog · EN: ${SITE_URL}/en/changelog)
${copy.defaultChangelog.map((r) => `### v${r.version} (${r.date}) — ${r.enTitle}\n${r.enSummary}\n${r.enItems.map((i) => `- ${i}`).join('\n')}`).join('\n\n')}

## 7. Frequently Asked Questions (中文 & English)
${visibleZhCompareFaqs.map((f) => `**问：${f.q}**\n答：${f.a}`).join('\n\n')}

${visibleEnCompareFaqs.map((f) => `**Q: ${f.q}**\nA: ${f.a}`).join('\n\n')}

${visibleEnFaqs.map((f) => `**Q: ${f.q}**\nA: ${f.a}`).join('\n\n')}

## 8. Official Portal Public API Endpoints (${SITE_URL})
- \`GET /api/public/bootstrap\` — Site settings, latest signed release, changelog, GitHub stats${sponsorsEnabled ? ', active sponsors' : ''}.
- \`GET /api/marketplace/catalog\` — Official MCP servers & hot-loadable platform plugins.
- \`GET /api/updater/latest.json\` — Ed25519 (\`HSUPD1\`) signed desktop auto-update manifest.
- \`GET /api/releases/changelog\` — Signed release changelog feed.${
  sponsorsEnabled
    ? `\n- \`POST /api/public/sponsors/apply\` — Self-service sponsor application endpoint.`
    : ''
}
`;

// =========================================================================
// Emit Clean Multi-Page dist/ Output
// =========================================================================
const MEDIA_FILES = [
  'logo.png',
  'og-cover.jpg',
  'hero-launch.mp4',
  'hero-film-poster.jpg',
  'desktop-home.webp',
  'desktop-session.webp',
  'ios-home.webp',
  'canvas-dawn.webp',
  'canvas-dusk.webp',
  'plugins/creator-studio.png',
  'plugins/zz-geo.png',
  'plugins/device-doctor.png',
];

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'media', 'plugins'), { recursive: true });

for (const file of MEDIA_FILES) {
  const srcPath = join(src, 'media', file);
  if (existsSync(srcPath)) cpSync(srcPath, join(dist, 'media', file));
}

writeFileSync(join(dist, 'style.css'), readFileSync(join(src, 'style.css'), 'utf8'));
writeFileSync(join(dist, 'app.js'), readFileSync(join(src, 'app.js'), 'utf8'));
writeFileSync(join(dist, 'robots.txt'), robotsTxt);
writeFileSync(join(dist, 'sitemap.xml'), sitemapXml);
writeFileSync(join(dist, 'llms.txt'), llmsTxt);
writeFileSync(join(dist, 'llms-full.txt'), llmsFullTxt);
writeFileSync(join(dist, `${INDEXNOW_KEY}.txt`), `${INDEXNOW_KEY}\n`);

let totalHtmlKb = 0;
let pageCount = 0;
for (const locale of ['zh', 'en']) {
  for (const route of ROUTES) {
    const html = renderPageHtml(route, copy, github, safeJson, locale);
    const relOut = locale === 'en' ? join('en', route.outFile) : route.outFile;
    const absOut = join(dist, relOut);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, html, 'utf8');
    totalHtmlKb += html.length / 1024;
    pageCount += 1;
  }
}

console.log(
  `[website] Built ${pageCount} dual-language pre-rendered pages (${ROUTES.length} zh-CN + ${ROUTES.length} en) into ${dist} (${totalHtmlKb.toFixed(1)} KB HTML total, ${MEDIA_FILES.length} media assets, + robots.txt/sitemap.xml/llms.txt/llms-full.txt/${INDEXNOW_KEY}.txt)`
);
