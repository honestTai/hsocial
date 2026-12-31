# hsocial Official Multi-Page Website (`website/`)

Zero-dependency multi-page static website built for `https://hsocial.app` (Cloudflare Workers + R2 `STATIC_BUCKET` in `hsocial-portal`).

## Pages

- `/` (`index.html`) — Flagship overview, sunlit Dawn showcase, asymmetric Bento, and 16s Launch Film theater (`hero-launch.mp4`)
- `/workbench` (`workbench/index.html`) — Multi-engine workbench explorer, three real workflows, local Voice Input, and silent macOS control
- `/remote` (`remote/index.html`) — Animated Noise IK device mesh hub, dual-platform 4K/60fps hardware Remote Desktop, and iPhone companion
- `/marketplace` (`marketplace/index.html`) — Official MCP & hot-loadable plugin catalog with live search, filter, and 26-tool MCP quick start
- `/security` (`security/index.html`) — Noise IK 6-digit pairing verification, interactive 3-tier device permission matrix, and 6-layer defense architecture
- `/download` (`download/index.html`) — OS-aware macOS/Windows installer cards (`/dl/*` attribution), iPhone TestFlight banner, CLI/Linux node switcher, and FAQ
- `/changelog` (`changelog/index.html`) — Editorial release journal with version filtering and Ed25519 signature metadata
- `/compare` (`compare/index.html`) — Factual architecture & workbench comparison (`hsocial` vs OpenClaw / Cherry Studio / OpenAgents / OpenCode & stitched stacks) with `FAQPage` JSON-LD
- `/docs` (`docs/index.html`) — Bilingual documentation & architecture guide hub indexing all core guides and CLI/MCP quick verification
- `/privacy` (`privacy/index.html`) — Strict bilingual zero-data-collection privacy policy and iOS permission disclosures
- `/support` (`support/index.html`) — Strict bilingual quick setup guide, LAN/relay troubleshooting, and GitHub support channels

## Build

```bash
node website/build.mjs          # Build all 22 dual-language SSR pages (11 zh-CN + 11 en) + SEO/GEO files into website/dist/
node website/build.mjs --sync   # Refresh 14-day GitHub commit cadence from local git history before building
```

## SEO, GEO & Live Portal APIs

- Every route ships dual-language Zero-JS pre-rendered semantic HTML (`/`…`/support` for `zh-CN` and `/en`…`/en/support` for `en`), self-referencing canonical URLs, bidirectional `hreflang` (`zh-CN`, `en`, `x-default` → `/en`), OpenGraph/Twitter tags, and localized Schema.org `@graph` JSON-LD (`WebSite`, `Organization`, `SoftwareApplication`, `WebPage`, `VideoObject`, `FAQPage`, `ItemList`, `BreadcrumbList`).
- Machine-readable AI discovery files: `robots.txt`, `sitemap.xml`, `llms.txt`, `llms-full.txt`, and IndexNow verification key.
- Hydrates live on `https://hsocial.app` via `/api/public/bootstrap`, `/api/marketplace/catalog`, and tracked `/dl/:target?src=...` redirects.
