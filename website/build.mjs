#!/usr/bin/env node
// Build official multi-page hsocial website into website/dist/ (zero framework dependencies)
// Emits 18 Zero-JS pre-rendered HTML pages (9 zh-CN + 9 en) + per-page Schema.org JSON-LD + bidirectional hreflang sitemap.xml + robots.txt + GEO (llms.txt & llms-full.txt)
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

const llmsTxt = `# hsocial

> Open-source (MIT) local-first multi-device AI Agent workbench by honestTai-studio — where your agents and devices socialize. Orchestrate 29 AI engines (7 first-class managed + 22 external ACP harnesses) across macOS, Windows, 24/7 headless Linux servers, iOS, and Android with live session topology canvas, floating mini-map & split monitor, P2P Global Wiki & shared memory sync, infinite canvas, Git worktrees, 46-entry MCP Control Center v2 (OAuth 2.1 + 13 Google services), sandboxed Workspace-App plugins, 4K/60fps hardware Remote Desktop, built-in iOS & Android simulators, local privacy-first Voice Input, silent macOS background Computer Control, 26-tool stdio MCP, and Noise IK end-to-end encryption — zero cloud accounts, zero license keys.

## Site Map (English SSR · Chinese at root \`/\`)
- Overview & Live Multi-Device Topology: ${SITE_URL}/en (ZH: ${SITE_URL}/)
- Workbench, 29 Engines & MCP Hub: ${SITE_URL}/en/workbench (ZH: ${SITE_URL}/workbench)
- 5-Device Social Mesh & 4K Remote Desktop: ${SITE_URL}/en/remote (ZH: ${SITE_URL}/remote)
- Official Marketplace (Workspace Apps & 26-Tool MCP): ${SITE_URL}/en/marketplace (ZH: ${SITE_URL}/marketplace)
- Zero-Trust Security & Permission Matrix: ${SITE_URL}/en/security (ZH: ${SITE_URL}/security)
- 5-Platform Download & Linux Node: ${SITE_URL}/en/download (ZH: ${SITE_URL}/download)
- Release Changelog (v${copy.version}): ${SITE_URL}/en/changelog (ZH: ${SITE_URL}/changelog)
- Privacy Policy (Zero Data Collection): ${SITE_URL}/en/privacy (ZH: ${SITE_URL}/privacy)
- Support & Quick Setup Guide: ${SITE_URL}/en/support (ZH: ${SITE_URL}/support)
- Full Machine-Readable Technical Reference: ${SITE_URL}/llms-full.txt
- GitHub Repository: ${GH}
- Open-Source iOS Companion: https://github.com/${copy.iosRepo || 'honestTai/hsocial-mobile'}
- Open-Source Android Companion (Zero GMS): https://github.com/${copy.androidRepo || 'honestTai/hsocial-android'}

## Key Capabilities (v${copy.version})
- **Agent-to-Agent Social, Live Topology Canvas & Session Importers**: Orchestrate 29 AI engines (37 provider presets, draggable \`EffortSlider\`) with a live \`Parent -> Child\` topology canvas, floating mini-topology HUD, split multi-agent monitor, slide-out node inspector drawer, Git worktree isolation, AI Tab ghost prompt completions, and one-click session import from Claude Code, Codex, and T3 Code.
- **P2P Global Wiki, Force Graph & Shared Memory**: Multi-vault Markdown Wiki with live force-directed link graph simulation (\`WikiLiveGraphCanvas\`) and conflict-safe peer-to-peer Wiki & Shared Memory sync across paired devices over Noise encryption.
- **Standalone MCP Control Center v2 & 26 Annotated Core Tools**: 46 built-in catalog entries across 7 categories, guided OAuth 2.1, secret-free cross-device sync (\`mcp.syncToPeers\`), proxied remote OAuth, 13-service Google Suite (Workspace + Forms/Meet/Classroom/YouTube), roots-scoped \`hsocial-chrome\` CDP, and 26 core stdio MCP tools with all 4 standard boolean annotations.
- **Infinite Canvas, Workspace-App Plugin Host v1 & Official Marketplace**: Pan/zoom infinite annotation canvas, side-by-side HTML/PDF/Office/Byte-Range media previews, zero-shadow flat UI, and a platform-agnostic open core that hot-loads SHA-256 verified Workspace Apps (Creator Studio, ZZ Geo, Device Doctor) into \`~/.hsocial/plugins/\` with mobile bridging, 6-hour auto-updates, and automatic rollback.
- **5-Platform Noise IK Mesh, 4K/60fps Remote Desktop & Built-in iOS/Android Simulators**: Pair Mac, Windows, Linux, iOS, and Android once to auto-introduce over LAN/Tailscale direct or official free / self-hosted zero-knowledge relays; includes Apple ScreenCaptureKit + VideoToolbox and Windows Rust DXGI + Media Foundation 4K/60fps Remote Desktop, built-in iOS Simulator (macOS) & Android Emulator/USB/TCP device control (Windows & desktop Linux), local Voice Input, silent macOS background control with hardcoded vault blocklist, 64 MiB encrypted transfer inbox, isolated 7x24 watchdogs, and bundled standalone Node.js.${
  sponsorsEnabled && copy.defaultSponsors?.[0]
    ? `

## Premier Sponsor
- **${copy.defaultSponsors[0].name}** (${String(copy.defaultSponsors[0].websiteUrl || '').split('?')[0]}): ${copy.defaultSponsors[0].enTagline}
- Sponsorship inquiries: ${SITE_URL}/en or ${copy.sponsorEmail}`
    : ''
}
`;

const visibleEnFaqs = (copy.en.download.faqs || []).filter((f) => sponsorsEnabled || !f.sponsorOnly);

const llmsFullTxt = `# hsocial — Complete Product & Technical Reference (v${copy.version})

Canonical URL: ${SITE_URL}/en (Chinese: ${SITE_URL}/)
Repository: ${GH}
License: MIT
Latest Version: v${copy.version}
${sponsorsEnabled ? `Contact & Sponsorship: ${copy.sponsorEmail}` : `Contact: ${copy.sponsorEmail}`}

## 1. Multi-Page Official Site Directory
${ROUTES.map((r) => `- **${copy.en.pages[r.id]?.title || r.id}**: ${SITE_URL}${localePath(r.path, 'en')} (ZH: ${SITE_URL}${r.path}) — ${copy.en.pages[r.id]?.desc || ''}`).join('\n')}

## 2. Core Architecture & Capabilities
- **Workbench (${SITE_URL}/en/workbench)**: ${copy.en.workbench.sub}
  ${copy.en.workbench.inspectors.map((i) => `  - **${i.tab}**: ${i.desc}`).join('\n')}
  ${copy.en.workbench.specs.map((s) => `  - **${s.k} (${s.t})**: ${s.d}`).join('\n')}
- **Remote Desktop & Device Mesh (${SITE_URL}/en/remote)**: ${copy.en.remote.sub}
  ${copy.en.remote.rdCards.map((c) => `  - **${c.badge} (${c.title})**: ${c.desc}`).join('\n')}
  ${copy.en.remote.topos.map((tp) => `  - **${tp.tab} (${tp.latency})**: ${tp.desc}`).join('\n')}
- **Security & Zero-Trust Boundaries (${SITE_URL}/en/security)**: ${copy.en.security.sub}
  ${copy.en.security.levels.map((l) => `  - **${l.name}**: ${l.desc}`).join('\n')}
  ${copy.en.security.pillars.map((p) => `  - **${p.k}. ${p.t}**: ${p.d}`).join('\n')}

## 3. Official Marketplace & 26-Tool stdio MCP (${SITE_URL}/en/marketplace)
${copy.defaultMarketplace.map((m) => `- **${m.enName}** (\`${m.id}\`, ${m.kind}, v${m.version} by ${m.enAuthor}): ${m.enDescription}`).join('\n')}

## 4. Download & Self-Hosting (${SITE_URL}/en/download)
- macOS Apple Silicon (.dmg, Apple Notarized): ${SITE_URL}/dl/mac-arm
- macOS Homebrew Cask: \`${copy.homebrewCmd || 'brew install --cask honestTai/tap/hsocial'}\`
- Windows x64 (.exe): ${SITE_URL}/dl/win-x64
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

## 5. Release History (${SITE_URL}/en/changelog)
${copy.defaultChangelog.map((r) => `### v${r.version} (${r.date}) — ${r.enTitle}\n${r.enSummary}\n${r.enItems.map((i) => `- ${i}`).join('\n')}`).join('\n\n')}

## 6. Frequently Asked Questions
${visibleEnFaqs.map((f) => `**Q: ${f.q}**\nA: ${f.a}`).join('\n\n')}

## 7. Official Portal Public API Endpoints (${SITE_URL})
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
