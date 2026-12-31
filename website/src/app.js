(() => {
  const DATA = window.__HSOCIAL_SITE__ || {};
  const d = document;
  const $ = (sel, root = d) => root.querySelector(sel);
  const $$ = (sel, root = d) => [...root.querySelectorAll(sel)];
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Enable progressive enhancement animations
  d.documentElement.classList.add('js');
  const PAGE = d.documentElement.getAttribute('data-page') || 'home';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const safeUrl = (raw) => {
    try {
      const u = new URL(String(raw || ''));
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
    } catch {
      return '';
    }
  };

  const hostOf = (raw) => {
    try {
      return new URL(String(raw || '')).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  };

  const formatBytes = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return '';
    if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
    if (v >= 1024) return `${Math.round(v / 1024)} KB`;
    return `${v} B`;
  };

  const formatDate = (raw) => {
    if (!raw) return '';
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      const ms = num > 1e12 ? num : num * 1000;
      const dt = new Date(ms);
      return Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
    }
    const dt = new Date(String(raw));
    return Number.isNaN(dt.getTime()) ? String(raw).slice(0, 10) : dt.toISOString().slice(0, 10);
  };

  const isOfficialItem = (it) => {
    if (!it || typeof it !== 'object') return false;
    const origin = String(it.origin || '').trim().toLowerCase();
    if (origin === 'hsocial' || origin === 'first_party' || origin === 'first-party') return true;
    if (origin === 'vendor' || origin === 'third_party' || origin === 'third-party' || origin === 'local') return false;
    const a = String(it.author || '').trim();
    const ea = String(it.enAuthor || '').trim();
    return /^hsocial(?:\s|$|官方|official|[-_])/i.test(a) || /^hsocial(?:\s|$|官方|official|[-_])/i.test(ea);
  };

  // Preserve campaign & external referrer attribution in sessionStorage (zero cookies, zero PII)
  const cleanCampaignSrc = (v) =>
    String(v || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 32);

  const cleanRefHost = (raw) => {
    const v = String(raw || '').trim().toLowerCase();
    if (!v || v.length > 80) return '';
    const h = v.replace(/^www\./, '');
    const selfHost = String(location.hostname || '').toLowerCase().replace(/^www\./, '');
    if (
      !h ||
      h === 'hsocial.app' ||
      h.endsWith('.hsocial.app') ||
      (selfHost && h === selfHost) ||
      h === 'localhost' ||
      /^\d+(?:\.\d+){3}$/.test(h) ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h)
    ) {
      return '';
    }
    return h.slice(0, 80);
  };

  const extractExternalRefHost = (rawReferrer) => {
    const raw = String(rawReferrer || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      return cleanRefHost(u.hostname);
    } catch {
      return '';
    }
  };

  const normalizeReferrerSource = (host) => {
    const h = cleanRefHost(host);
    if (!h) return '';
    if (h === 't.co' || h === 'x.com' || h.endsWith('.x.com') || h === 'twitter.com' || h.endsWith('.twitter.com')) return 'x';
    if (h === 'zhihu.com' || h.endsWith('.zhihu.com')) return 'zhihu';
    if (h === 'juejin.cn' || h.endsWith('.juejin.cn')) return 'juejin';
    if (h === 'nodeloc.com' || h.endsWith('.nodeloc.com')) return 'nodeloc';
    if (h === '2libra.com' || h.endsWith('.2libra.com')) return '2libra';
    if (h === 'github.com' || h.endsWith('.github.com')) return 'github';
    if (h === 'google.com' || h.startsWith('google.') || h.endsWith('.google.com') || /\.google\.[a-z.]+$/.test(h)) return 'google';
    if (h === 'bing.com' || h.endsWith('.bing.com')) return 'bing';
    if (h === 'v2ex.com' || h.endsWith('.v2ex.com')) return 'v2ex';
    if (h === 'linux.do' || h.endsWith('.linux.do')) return 'linuxdo';
    if (h === 'baidu.com' || h.endsWith('.baidu.com')) return 'baidu';
    return cleanCampaignSrc(h);
  };

  const cleanLandingPath = (raw) => {
    const s = String(raw || '').trim().split(/[?#]/)[0];
    if (!s || !s.startsWith('/')) return '/';
    const trimmed = s.length > 1 ? s.replace(/\/+$/, '') || '/' : '/';
    return /^\/[A-Za-z0-9._/-]{0,63}$/.test(trimmed) && !trimmed.includes('..') ? trimmed : '/';
  };

  const attribution = (() => {
    let src = '';
    let refHost = '';
    let landing = '';
    try {
      const q = new URLSearchParams(location.search);
      const fromUrl = cleanCampaignSrc(q.get('s') || q.get('src') || q.get('utm_source'));
      const extRef = extractExternalRefHost(d.referrer);
      const storedRef = cleanRefHost(sessionStorage.getItem('hsocial_ref') || '');
      refHost = storedRef || extRef;
      if (!storedRef && extRef) {
        sessionStorage.setItem('hsocial_ref', extRef);
      }

      const storedSrc = cleanCampaignSrc(sessionStorage.getItem('hsocial_src') || '');
      if (fromUrl) {
        src = fromUrl;
        sessionStorage.setItem('hsocial_src', fromUrl);
      } else if (storedSrc) {
        src = storedSrc;
      } else if (refHost) {
        const fromRef = normalizeReferrerSource(refHost);
        if (fromRef) {
          src = fromRef;
          sessionStorage.setItem('hsocial_src', fromRef);
        }
      }

      const storedLanding = sessionStorage.getItem('hsocial_landing') || '';
      if (storedLanding) {
        landing = cleanLandingPath(storedLanding);
      } else {
        landing = cleanLandingPath(location.pathname);
        sessionStorage.setItem('hsocial_landing', landing);
      }
    } catch {
      try {
        const q = new URLSearchParams(location.search);
        refHost = extractExternalRefHost(d.referrer);
        src = cleanCampaignSrc(q.get('s') || q.get('src') || q.get('utm_source')) || normalizeReferrerSource(refHost);
        landing = cleanLandingPath(location.pathname);
      } catch {}
    }
    return { src, refHost, landing };
  })();

  const campaignSrc = attribution.src;
  const referrerHost = attribution.refHost;
  const landingPath = attribution.landing;

  const isLiveOrigin = location.protocol === 'https:' || location.protocol === 'http:';
  function trackedDlUrl(target, placement, fallbackUrl) {
    if (!isLiveOrigin) return fallbackUrl;
    const src = campaignSrc ? `${campaignSrc}:${placement}` : placement;
    const refPart = referrerHost ? `&ref=${encodeURIComponent(referrerHost)}` : '';
    return `/dl/${target}?src=${encodeURIComponent(src)}${refPart}`;
  }

  // Safe inline Markdown renderer for live release notes & doc prose
  const renderInlineMd = (raw, ctx = {}) => {
    let text = String(raw ?? '');
    if (ctx.email) text = text.replace(/`\{email\}`|\{email\}/g, 'EMAIL_PLACEHOLDER');
    let out = esc(text);
    out = out.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g, (_, label, url) => {
      const cleaned = url.replace(/&amp;/g, '&');
      if (cleaned.startsWith('/')) {
        return `<a href="${esc(pageHrefFor(cleaned))}" data-page-href="${esc(cleaned)}" class="doc-link">${label}</a>`;
      }
      const href = safeUrl(cleaned);
      return href ? `<a href="${esc(href)}" class="doc-link" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    });
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    if (ctx.email) {
      const safeEmail = esc(ctx.email);
      out = out.replace(/EMAIL_PLACEHOLDER/g, `<a href="mailto:${safeEmail}" class="doc-link">${safeEmail}</a>`);
    }
    return out;
  };

  const parseReleaseNoteBullets = (notes) => {
    const items = [];
    let section = '';
    for (const rawLine of String(notes || '').split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const heading = /^#{1,4}\s+(.+)$/.exec(line);
      if (heading) {
        section = heading[1].trim();
        continue;
      }
      if (/^(?:完整变更记录见|Full release history)/i.test(line)) continue;
      const bullet = line.replace(/^[-*]\s+/, '').trim();
      if (!bullet) continue;
      items.push(section && !/^[-*]\s+/.test(rawLine) ? `${section}: ${bullet}` : bullet);
    }
    return items;
  };

  const normalizeLang = (raw) => {
    const v = String(raw || '').trim().toLowerCase();
    if (!v) return '';
    return v.startsWith('zh') ? 'zh' : 'en';
  };

  const isEnPath = (pathname) => {
    const p = String(pathname || '/').replace(/\/+$/, '') || '/';
    return p === '/en' || p.startsWith('/en/');
  };

  const stripEnPrefix = (pathname) => {
    const p = String(pathname || '/');
    if (p === '/en' || p === '/en/') return '/';
    if (p.startsWith('/en/')) return p.slice(3) || '/';
    return p || '/';
  };

  let lang = (() => {
    try {
      const qRaw = new URLSearchParams(location.search).get('lang');
      const qLang = normalizeLang(qRaw);
      if (qLang) {
        try { sessionStorage.setItem('hsocial_lang', qLang); } catch {}
        return qLang;
      }
    } catch {}
    if (isEnPath(location.pathname) || d.documentElement.getAttribute('data-locale') === 'en') {
      return 'en';
    }
    try {
      const saved = normalizeLang(localStorage.getItem('hsocial_lang'));
      if (saved) return saved;
    } catch {}
    try {
      const sess = normalizeLang(sessionStorage.getItem('hsocial_lang'));
      if (sess) return sess;
    } catch {}
    const browserLang = (Array.isArray(navigator.languages) && navigator.languages[0]) || navigator.language || '';
    return browserLang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  })();

  const pageHrefFor = (rawPath) => {
    const raw = String(rawPath || '/');
    const hashIdx = raw.indexOf('#');
    const base = stripEnPrefix(hashIdx >= 0 ? raw.slice(0, hashIdx) : raw);
    const hash = hashIdx >= 0 ? raw.slice(hashIdx) : '';
    if (lang !== 'en') return `${base}${hash}`;
    const enBase = base === '/' ? '/en' : `/en${base.startsWith('/') ? base : '/' + base}`;
    return `${enBase}${hash}`;
  };

  const initialOfficialMarketplace = (Array.isArray(DATA.defaultMarketplace) ? DATA.defaultMarketplace : []).filter(isOfficialItem);
  const initialLoadedPlugins = Object.fromEntries(initialOfficialMarketplace.map((it) => [it.id, true]));

  const SPONSORS_ENABLED = Boolean(DATA.sponsorsEnabled);

  const state = {
    version: DATA.version || '0.8.2',
    releaseDate: '',
    repo: DATA.repo || 'honestTai/hsocial',
    github: DATA.github || {},
    androidRelease: {
      version: DATA.androidApkVersion || '1.0.1',
      build: 0,
      downloadUrl: DATA.androidApkUrl || '',
      sha256: '',
      size: 0,
    },
    sponsorEmail: DATA.sponsorEmail || 'sponsor@hsocial.app',
    sponsorTeaser: '',
    sponsors: SPONSORS_ENABLED && Array.isArray(DATA.defaultSponsors) ? DATA.defaultSponsors.slice() : [],
    sponsorsHydrated: false,
    announcement: { enabled: false, text: '' },
    marketplace: initialOfficialMarketplace,
    marketplaceHydrated: false,
    changelog: Array.isArray(DATA.defaultChangelog) ? DATA.defaultChangelog.slice() : [],
    artifacts: {},
    rdLive: true,
    voiceLive: true,
    topoSelected: 'n1',
    topoApproved: {},
    topoTabAccepted: false,
    topoTick: 0,
    wbTab: 0,
    wbApproved: false,
    remoteTopo: 0,
    mktFilter: 'all',
    mktQuery: '',
    loadedPlugins: initialLoadedPlugins,
    secTier: 1,
    dlTab: 'cli',
    clFilter: 'all',
    filmUserPaused: false,
  };

  const t = () => DATA[lang] || DATA.zh;
  const isEn = () => lang === 'en';

  function getPath(obj, path) {
    return path.split('.').reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), obj);
  }

  function detectPlatform() {
    const ua = navigator.userAgent || '';
    const plat = navigator.platform || '';
    if (/Windows/i.test(ua)) return 'win';
    if (/Linux/i.test(ua) && !/Android/i.test(ua)) return 'linux';
    if (/Mac/i.test(ua) || /Mac/i.test(plat)) return 'mac';
    return 'mac';
  }

  function renderAnnouncement() {
    const bar = $('#ann-bar');
    if (!bar) return;
    if (state.announcement.enabled && state.announcement.text) {
      bar.textContent = state.announcement.text;
      bar.hidden = false;
    } else {
      bar.hidden = true;
    }
  }

  function renderSponsorsBanner() {
    if (!SPONSORS_ENABLED) {
      const homeMount = $('#sponsors-mount');
      if (homeMount) homeMount.hidden = true;
      const clMount = $('#cl-sponsor-bar');
      if (clMount) clMount.hidden = true;
      $$('[data-partner-footer-link], [data-open-sponsor]').forEach((el) => {
        if (el.parentElement && el.parentElement.tagName === 'LI') el.parentElement.hidden = true;
        else el.hidden = true;
      });
      return;
    }
    const sponsors = Array.isArray(state.sponsors) ? state.sponsors : [];
    const applyTxt = t().sponsors?.applyCta || (isEn() ? 'Apply Online' : '提交赞助意向');

    const renderRow = (sp, dark) => {
      const name = sp.name || 'Partner';
      const defaultBadge =
        sp.tier === 'platinum'
          ? isEn() ? 'Premier Partner' : '首席生态伙伴'
          : sp.tier === 'personal'
            ? isEn() ? 'Community Backer' : '社区个人赞助'
            : isEn() ? 'Ecosystem Partner' : '生态合作伙伴';
      const badge = isEn() ? sp.enBadge || defaultBadge : sp.badge || defaultBadge;
      const desc = isEn() ? sp.enTagline || sp.tagline || '' : sp.tagline || sp.enTagline || '';
      const siteHref = safeUrl(sp.websiteUrl);
      const host = hostOf(siteHref) || (isEn() ? 'Visit Site' : '访问官网');
      const logoSrc = safeUrl(sp.logoUrl);
      const letter = esc(String(sp.logoLetter || name.trim().charAt(0) || 'H').toUpperCase());
      const logoHtml = logoSrc
        ? `<img src="${esc(logoSrc)}" alt="${esc(name)}" style="width:36px;height:36px;border-radius:10px;object-fit:cover;flex-shrink:0" />`
        : `<span style="width:36px;height:36px;border-radius:10px;background:${dark ? 'rgba(255,90,0,0.18)' : 'var(--ember-soft)'};color:${dark ? '#ff8547' : 'var(--ember)'};font-weight:800;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0">${letter}</span>`;

      if (dark) {
        return `
          <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:18px;padding:20px 24px;display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
              ${logoHtml}
              <div>
                <strong style="font-size:14.5px;color:#ffffff">${esc(badge)} · ${esc(name)}</strong>
                ${desc ? `<div style="font-size:13px;color:var(--d-ink-2);max-width:540px;margin-top:2px">${esc(desc)}</div>` : ''}
              </div>
            </div>
            <div style="display:flex;gap:14px;align-items:center">
              ${siteHref ? `<a style="font-size:13px;font-weight:600;color:var(--d-ink-2)" href="${esc(siteHref)}" target="_blank" rel="noopener">${esc(host)} ↗</a>` : ''}
              <button type="button" style="font-size:13px;font-weight:600;color:#ff8547" data-open-sponsor>${esc(applyTxt)} →</button>
            </div>
          </div>
        `;
      }
      return `
        <div class="wcard" style="display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap">
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
            ${logoHtml}
            <div>
              <strong style="font-size:15px">${esc(badge)} · ${esc(name)}</strong>
              ${desc ? `<div style="font-size:13px;color:var(--ink-2);max-width:520px;margin-top:2px">${esc(desc)}</div>` : ''}
            </div>
          </div>
          <div style="display:flex;gap:14px;align-items:center">
            ${siteHref ? `<a style="font-size:13.5px;font-weight:600;color:var(--ink-2)" href="${esc(siteHref)}" target="_blank" rel="noopener">${esc(host)} ↗</a>` : ''}
            <button type="button" style="font-size:13.5px;font-weight:600;color:var(--ember)" data-open-sponsor>${esc(applyTxt)} →</button>
          </div>
        </div>
      `;
    };

    const renderEmpty = (dark) => {
      const title = t().sponsors?.applyCardTitle || (isEn() ? 'Partner with hsocial' : '加入生态共建席位');
      const desc = (!isEn() && state.sponsorTeaser) || t().sponsors?.applyCardSub || '';
      if (dark) {
        return `
          <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:18px;padding:20px 24px;display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap">
            <div>
              <strong style="font-size:14.5px;color:#ffffff">${esc(title)}</strong>
              <div style="font-size:13px;color:var(--d-ink-2);max-width:540px;margin-top:2px">${esc(desc)}</div>
            </div>
            <button type="button" style="font-size:13px;font-weight:600;color:#ff8547" data-open-sponsor>${esc(applyTxt)} →</button>
          </div>
        `;
      }
      return `
        <div class="wcard" style="display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap">
          <div>
            <strong style="font-size:15px">${esc(title)}</strong>
            <div style="font-size:13px;color:var(--ink-2);max-width:520px;margin-top:2px">${esc(desc)}</div>
          </div>
          <button type="button" style="font-size:13.5px;font-weight:600;color:var(--ember)" data-open-sponsor>${esc(applyTxt)} →</button>
        </div>
      `;
    };

    const homeMount = $('#sponsors-mount');
    if (homeMount) {
      homeMount.innerHTML = sponsors.length
        ? `<div style="display:grid;gap:12px">${sponsors.map((sp) => renderRow(sp, true)).join('')}</div>`
        : renderEmpty(true);
    }

    const clMount = $('#cl-sponsor-bar');
    if (clMount) {
      clMount.className = '';
      clMount.style.marginTop = '30px';
      clMount.innerHTML = sponsors.length
        ? `<div style="display:grid;gap:12px">${sponsors.map((sp) => renderRow(sp, false)).join('')}</div>`
        : renderEmpty(false);
    }

    // Keep footer premier partner link synced with live sponsor[0]
    const first = sponsors[0];
    $$('[data-partner-footer-link]').forEach((el) => {
      if (first && safeUrl(first.websiteUrl)) {
        el.href = safeUrl(first.websiteUrl);
        const badge = isEn() ? first.enBadge || 'Premier Partner' : first.badge || '首席伙伴';
        el.textContent = isEn() ? `${first.name} (${badge})` : `${first.name}（${badge}）`;
        el.parentElement && (el.parentElement.hidden = false);
      } else if (state.sponsorsHydrated) {
        el.parentElement && (el.parentElement.hidden = true);
      }
    });
  }

  function renderGithubLive() {
    const ghUrl = `https://github.com/${state.repo}`;
    $$('[data-github-link]').forEach((el) => { el.href = ghUrl; });
    $$('[data-repo-path]').forEach((el) => { el.href = `${ghUrl}${el.dataset.repoPath || ''}`; });
    $$('[data-repo-path-zh]').forEach((el) => {
      const p = isEn() ? (el.dataset.repoPathEn || el.dataset.repoPathZh || '') : (el.dataset.repoPathZh || '');
      el.href = `${ghUrl}${p}`;
    });
    const stars = Number(state.github?.stars || 0);
    $$('[data-gh-stars]').forEach((el) => {
      el.textContent = stars > 0 ? `★ ${stars}` : '';
    });
    $$('[data-gh-stars-pill]').forEach((el) => {
      if (stars > 0) {
        el.textContent = `Star · ${stars}`;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    });
    const toastCount = $('#dl-star-toast-count');
    if (toastCount) {
      if (stars > 0) {
        toastCount.textContent = `Star · ${stars}`;
        toastCount.hidden = false;
      } else {
        toastCount.textContent = '';
        toastCount.hidden = true;
      }
    }
  }

  function renderWorkbenchInteractive() {
    if (PAGE !== 'workbench') return;
    const w = t().workbench;
    const cur = w.inspectors[state.wbTab] || w.inspectors[0];
    const img = $('#wb-main-img');
    const title = $('#wb-insp-title');
    const desc = $('#wb-insp-desc');
    if (img) img.src = state.wbTab <= 1 ? '/media/desktop-session.webp' : '/media/desktop-home.webp';
    if (title) title.textContent = cur.title;
    if (desc) desc.textContent = cur.desc;
    $$('[data-wb-tab]').forEach((btn, i) => {
      btn.setAttribute('aria-pressed', String(i === state.wbTab));
      if (w.inspectors[i]) btn.textContent = w.inspectors[i].tab;
    });
    $$('[data-wb-spec]').forEach((el, i) => {
      const sp = w.specs[i];
      const keyEl = $('[data-spec-k]', el);
      const lbl = $('[data-spec-t]', el);
      if (sp && keyEl) keyEl.textContent = sp.k;
      if (sp && lbl) lbl.textContent = sp.t;
    });
    const apBtn = $('#wb-approve-btn');
    if (apBtn) {
      apBtn.textContent = state.wbApproved ? w.apSent : w.apConfirm;
      apBtn.style.background = state.wbApproved ? '#16a34a' : 'var(--ember)';
    }
  }

  function renderRemoteInteractive() {
    if (PAGE !== 'remote') return;
    const r = t().remote;
    const tp = r.topos[state.remoteTopo] || r.topos[0];
    $$('[data-remote-topo]').forEach((btn, i) => {
      const item = r.topos[i];
      btn.setAttribute('aria-pressed', String(i === state.remoteTopo));
      if (item) btn.textContent = i === 0 ? `${item.tab} · 2ms` : item.tab;
    });
    const lat = $('#remote-topo-latency');
    const latM = $('#remote-topo-latency-m');
    const latCard = $('#remote-topo-latency-card');
    const tt = $('#remote-topo-title');
    const td = $('#remote-topo-desc');
    if (lat) lat.textContent = `Noise IK · ${tp.latency}`;
    if (latM) latM.textContent = `Noise IK · ${tp.latency}`;
    if (latCard) latCard.textContent = tp.latency;
    if (tt) tt.textContent = tp.title;
    if (td) td.textContent = tp.desc;
    $$('.fiber-pulse').forEach((p) => {
      p.style.animationDuration = tp.id === 'lan' ? '1.2s' : tp.id === 'vpn' ? '1.8s' : '2.4s';
    });
    $$('[data-rm-metric]').forEach((el, i) => {
      const m = r.metrics[i];
      const v = $('[data-metric-v]', el);
      const u = $('[data-metric-u]', el);
      const l = $('[data-metric-l]', el);
      if (m && v) v.textContent = m.v;
      if (m && u) u.textContent = m.u;
      if (m && l) l.textContent = m.l;
    });
    $$('[data-rd-card]').forEach((el, i) => {
      const c = r.rdCards[i];
      if (!c) return;
      const b = $('[data-rd-badge]', el);
      const ti = $('[data-rd-title]', el);
      const ds = $('[data-rd-desc]', el);
      if (b) b.textContent = c.badge;
      if (ti) ti.textContent = c.title;
      if (ds) ds.textContent = c.desc;
    });
  }

  const LOCAL_PLUGIN_ICONS = {
    'creator-studio': '/media/plugins/creator-studio.png',
    'zz-geo': '/media/plugins/zz-geo.png',
    'device-doctor': '/media/plugins/device-doctor.png',
  };

  function kindBadgeLabel(it, m) {
    if (it.kind === 'workspace-app') return m.workspaceAppBadge || (isEn() ? 'Workspace App' : '工作台应用');
    if (it.kind === 'plugin') return m.pluginBadge || (isEn() ? 'Hot-load Plugin' : '热加载插件');
    return m.mcpBadge || (isEn() ? 'Official MCP' : '官方 MCP');
  }

  function marketplaceGlyph(it) {
    const id = String(it.id || '').toLowerCase();
    const customIcon = safeUrl(it.icon);
    const localIcon = LOCAL_PLUGIN_ICONS[id];
    const src = customIcon || localIcon;
    if (src) {
      return `<img src="${esc(src)}" alt="" class="mkt-ic-img" width="36" height="36" loading="lazy" />`;
    }
    const presets = {
      x: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
      youtube: '<svg width="22" height="22" viewBox="0 0 24 24" fill="#ef4444"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1c.5-1.9.5-5.8.5-5.8s0-3.9-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/></svg>',
      tiktok: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.87a8.16 8.16 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-1-.3z"/></svg>',
      bilibili: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#00a1d6" stroke-width="1.9"><rect x="3" y="6.5" width="18" height="12.5" rx="3.2"/><path d="M8.5 3.5L11 6.5M15.5 3.5L13 6.5M9 12v2M15 12v2" stroke-linecap="round"/></svg>',
    };
    if (presets[id]) return presets[id];
    const letter = esc(String(it.enName || it.name || it.id || 'H').trim().charAt(0).toUpperCase());
    return `<span class="mono" style="font-weight:800;color:var(--ember)">${letter}</span>`;
  }

  function renderHomePlugins() {
    if (PAGE !== 'home') return;
    const grid = $('#home-plugins-grid');
    if (!grid) return;
    const m = t().marketplace;
    const officialAll = (Array.isArray(state.marketplace) ? state.marketplace : []).filter(isOfficialItem);
    const mktHref = pageHrefFor('/marketplace');
    const officialLbl = m.officialBadge || (isEn() ? 'hsocial Official' : 'hsocial 官方');
    grid.innerHTML = officialAll
      .map((it) => {
        const name = isEn() ? it.enName || it.name : it.name;
        const desc = isEn() ? it.enDescription || it.description : it.description;
        const badge = kindBadgeLabel(it, m);
        return `
          <a class="home-plug-card" href="${esc(mktHref)}" data-page-href="/marketplace">
            <div class="home-plug-top">
              <span class="mkt-ic">${marketplaceGlyph(it)}</span>
              <div style="min-width:0;flex:1">
                <div class="home-plug-title-row">
                  <strong class="home-plug-name">${esc(name)}</strong>
                  <span class="mono home-plug-pill">${esc(officialLbl)}</span>
                </div>
                <span class="mono home-plug-meta">v${esc(it.version)} · ${esc(badge)}</span>
              </div>
            </div>
            <p class="home-plug-desc">${esc(desc)}</p>
          </a>
        `;
      })
      .join('');
  }

  const OS_IC = {
    mac: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z"/></svg>',
    win: '<svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 3.8L10.8 2.5v8.6H2V3.8zm10 8.8H22V2l-10 1.5v9.1zM2 12.6h8.8v8.9L2 20.2v-7.6zm10 0H22V22l-10-1.4v-8z"/></svg>',
    linux: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><circle cx="7" cy="7" r="1" fill="currentColor"/><circle cx="7" cy="17" r="1" fill="currentColor"/></svg>',
  };

  const CODEX_PATH =
    'M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z';
  const AGY_PATH =
    'M14.1452 14.6818C14.9937 15.3182 16.2664 14.894 15.0997 13.7273C11.5998 10.3333 12.3421 1 7.99366 1C3.64518 1 4.3876 10.3333 0.887603 13.7273C-0.385123 15 0.993664 15.3182 1.84215 14.6818C5.13002 12.4545 4.9179 8.5303 7.99366 8.5303C11.0694 8.5303 10.8573 12.4545 14.1452 14.6818Z';
  const AGY_BLOBS = [
    { color: '#ffe432', cx: 59.62, cy: 5.05, rx: 51.6, ry: 58.1, rot: 96.48, stops: [['0%', 1], ['25%', 1], ['50%', 0.972], ['72%', 0.494], ['88%', 0.078], ['100%', 0]] },
    { color: '#fc413d', cx: 155.16, cy: 54.93, rx: 120, ry: 121, rot: 76.92, stops: [['0%', 0.716], ['25%', 0.554], ['50%', 0.24], ['72%', 0.064], ['88%', 0.016], ['100%', 0]] },
    { color: '#00b95c', cx: 14.6, cy: 65.44, rx: 111.2, ry: 125.9, rot: 74.13, stops: [['0%', 0.993], ['25%', 0.948], ['50%', 0.612], ['72%', 0.187], ['88%', 0.044], ['100%', 0]] },
    { color: '#3186ff', cx: 92, cy: 148, rx: 109.4, ry: 142.4, rot: 35, stops: [['0%', 1], ['25%', 0.988], ['50%', 0.755], ['72%', 0.24], ['88%', 0.042], ['100%', 0]] },
    { color: '#fbbc04', cx: 88.81, cy: 0.02, rx: 107.1, ry: 110, rot: 114.18, stops: [['0%', 0.957], ['25%', 0.837], ['50%', 0.438], ['72%', 0.116], ['88%', 0.025], ['100%', 0]] },
    { color: '#fc413d', cx: 148.93, cy: 36.73, rx: 107, ry: 80.1, rot: 34.08, stops: [['0%', 1], ['25%', 0.985], ['50%', 0.739], ['72%', 0.23], ['88%', 0.041], ['100%', 0]] },
  ];

  function agentLogoSvg(agentName, size, uid) {
    const k = String(agentName || '').toLowerCase();
    if (k.includes('codex')) {
      return `<svg width="${size}" height="${size}" viewBox="2 2 20 20" fill="none" aria-hidden="true"><defs><linearGradient id="${uid}" gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#b1a7ff"/><stop offset="0.5" stop-color="#7a9dff"/><stop offset="1" stop-color="#3941ff"/></linearGradient></defs><path fill="url(#${uid})" d="${CODEX_PATH}"/></svg>`;
    }
    if (k.includes('antigravity') || k === 'agy') {
      const grads = AGY_BLOBS.map(
        (b, idx) =>
          `<radialGradient id="${uid}-g${idx}" cx="50%" cy="50%" r="50%">${b.stops
            .map(([o, op]) => `<stop offset="${o}" stop-color="${b.color}" stop-opacity="${op}"/>`)
            .join('')}</radialGradient>`
      ).join('');
      const ellipses = AGY_BLOBS.map(
        (b, idx) => `<ellipse cx="${b.cx}" cy="${b.cy}" rx="${b.rx}" ry="${b.ry}" transform="rotate(${b.rot} ${b.cx} ${b.cy})" fill="url(#${uid}-g${idx})"/>`
      ).join('');
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true"><defs><clipPath id="${uid}-c"><path d="${AGY_PATH}"/></clipPath>${grads}</defs><path fill="#3186ff" d="${AGY_PATH}"/><g clip-path="url(#${uid}-c)"><g transform="translate(-2.17333 -2.18182) scale(.113131)">${ellipses}</g></g></svg>`;
    }
    return '';
  }

  function buildHomeFanSvg(nodes, direction) {
    const count = Math.max(1, nodes.length);
    const w = 720;
    const h = 34;
    const mid = w / 2;
    const step = w / count;
    const paths = nodes
      .map((n, idx) => {
        const x = step * idx + step / 2;
        const pathD =
          direction === 'out'
            ? `M ${mid} 0 C ${mid} ${(h * 0.56).toFixed(1)}, ${x.toFixed(1)} ${(h * 0.44).toFixed(1)}, ${x.toFixed(1)} ${h}`
            : `M ${x.toFixed(1)} 0 C ${x.toFixed(1)} ${(h * 0.56).toFixed(1)}, ${mid} ${(h * 0.44).toFixed(1)}, ${mid} ${h}`;
        const st = n.effectiveStatus;
        const baseCls = st === 'done' ? 'wf-edge-done' : 'wf-edge-base';
        let overlay = '';
        if (st === 'running') {
          overlay = `<path d="${pathD}" class="${n.scope === 'local' ? 'wf-edge-active-warm' : 'wf-edge-active-blue'}" />`;
        } else if (st === 'waiting') {
          overlay = `<path d="${pathD}" class="wf-edge-waiting" />`;
        }
        return `<g><path d="${pathD}" class="${baseCls}" />${overlay}</g>`;
      })
      .join('');
    return `<svg class="wf-fan-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>`;
  }

  function renderHomeTopology() {
    if (PAGE !== 'home') return;
    const canvas = $('#home-wf-canvas');
    const insp = $('#home-wf-inspector');
    if (!canvas || !insp) return;
    const h = t().home;
    const rawNodes = Array.isArray(h.topoNodes) ? h.topoNodes : [];
    if (rawNodes.length === 0) return;

    const nodes = rawNodes.map((n) => ({
      ...n,
      effectiveStatus: state.topoApproved[n.id] ? 'done' : n.status,
    }));
    if (!nodes.some((n) => n.id === state.topoSelected)) state.topoSelected = nodes[0].id;

    const runningCnt = nodes.filter((n) => n.effectiveStatus === 'running').length;
    const waitingCnt = nodes.filter((n) => n.effectiveStatus === 'waiting').length;
    const allDone = nodes.every((n) => n.effectiveStatus === 'done');

    const countEl = $('#home-topo-count');
    if (countEl) {
      countEl.textContent = allDone
        ? `${nodes.length}/${nodes.length} ${isEn() ? 'merged' : '已收敛'}`
        : `${runningCnt}/${nodes.length} ${isEn() ? 'live' : '运行中'}`;
    }

    const sumEl = $('#home-topo-summary');
    if (sumEl) {
      sumEl.innerHTML =
        `<span class="wb-chip"><span class="ember-dot"></span><span>${esc(h.topoLocalBadge)}</span></span>` +
        `<span class="wb-chip"><span class="mist-dot"></span><span>${esc(h.topoRemoteBadge)}</span></span>` +
        (waitingCnt > 0
          ? `<span class="wb-chip warn"><span class="amber-dot"></span><span>${waitingCnt} ${isEn() ? 'waiting' : '待确认'}</span></span>`
          : `<span class="wb-chip"><span class="green-dot"></span><span>${isEn() ? 'All cleared' : '审批已清零'}</span></span>`);
    }

    const typedEl = $('#home-comp-typed');
    const ghostEl = $('#home-comp-ghost');
    if (typedEl && ghostEl) {
      if (state.topoTabAccepted) {
        typedEl.textContent = `${h.topoTyped}${h.topoGhost}`;
        ghostEl.textContent = '';
      } else {
        typedEl.textContent = h.topoTyped;
        ghostEl.textContent = h.topoGhost;
      }
    }

    const orbFor = (n) => {
      if (n.effectiveStatus === 'done') return '<span class="wf-orb-done" aria-hidden="true">✓</span>';
      if (n.effectiveStatus === 'waiting') return '<span class="wf-orb wf-orb-amber" aria-hidden="true"></span>';
      return `<span class="wf-orb ${n.scope === 'local' ? 'wf-orb-warm' : 'wf-orb-blue'}" aria-hidden="true"></span>`;
    };

    const workersHtml = nodes
      .map((n, idx) => {
        const isSel = n.id === state.topoSelected;
        const baseSec = Number(n.dur) || 2;
        const timePart =
          n.effectiveStatus === 'running'
            ? `<span data-live-base="${baseSec}">${baseSec + (state.topoTick % 45)}s</span>`
            : n.effectiveStatus === 'waiting'
              ? isEn() ? 'waiting' : '待审批'
              : isEn() ? 'done' : '已完成';
        const subStr =
          n.scope === 'local'
            ? `${esc(n.agent)} · ${timePart}`
            : `${esc(n.agent)} · ${esc(n.transport)} · ${timePart}`;
        return `
          <button type="button" class="wf-worker" data-topo-node="${esc(n.id)}" data-scope="${esc(n.scope)}" aria-pressed="${String(isSel)}">
            <div class="wf-worker-head">
              <span class="wf-worker-title">
                ${n.scope === 'local' ? `<span class="agent-mark">${agentLogoSvg(n.agent, 12, `dyn-wk-${idx}`) || esc(n.mark)}</span>` : `<span style="color:var(--ink-2);display:inline-flex">${OS_IC[n.os] || OS_IC.linux}</span>`}
                <span class="txt">${esc(n.title)}</span>
              </span>
              ${orbFor(n)}
            </div>
            <div class="wf-worker-meta mono">
              ${n.scope === 'remote' ? `<span class="agent-mark" style="width:15px;height:15px">${agentLogoSvg(n.agent, 11, `dyn-wkm-${idx}`) || esc(n.mark)}</span>` : ''}
              <span>${subStr}</span>
            </div>
            <div class="wf-worker-role">${esc(n.role)}</div>
          </button>
        `;
      })
      .join('');

    const joinSub = allDone
      ? h.topoJoinDone.replace('{n}', String(nodes.length))
      : waitingCnt > 0
        ? h.topoJoinWait.replace('{r}', String(runningCnt)).replace('{w}', String(waitingCnt))
        : h.topoJoinRunning.replace('{r}', String(runningCnt));

    const mergeSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 9v6a3 3 0 0 0 3 3h6"/></svg>';

    canvas.innerHTML = `
      <div class="wf-center-card">
        <div class="wf-center-top">
          <span style="display:inline-flex;align-items:center;gap:6px">${OS_IC.win}<span>${esc(h.topoRootTitle)}</span></span>
          ${allDone ? '<span class="wf-orb-done">✓</span>' : '<span class="wf-orb wf-orb-warm"></span>'}
        </div>
        <div class="wf-center-sub">
          <span class="agent-mark" style="width:16px;height:16px">${agentLogoSvg('antigravity', 11, 'dyn-root')}</span>
          <span>${esc(h.topoRootSub)}</span>
        </div>
      </div>
      ${buildHomeFanSvg(nodes, 'out')}
      <div class="wf-workers-row">${workersHtml}</div>
      ${buildHomeFanSvg(nodes, 'in')}
      <div class="wf-center-card ${allDone ? 'join-ready' : waitingCnt > 0 ? 'join-wait' : ''}">
        <div class="wf-center-top">
          <span style="display:inline-flex;align-items:center;gap:6px"><span style="color:var(--ink-3);display:inline-flex">${mergeSvg}</span><span>${esc(h.topoJoinTitle)}</span></span>
          <span class="mono" style="font-size:11px;color:${allDone ? 'var(--green-ink)' : 'var(--ink-3)'}">${allDone ? (isEn() ? 'Merged' : '已收敛') : 'Join'}</span>
        </div>
        <div class="wf-center-sub">${esc(joinSub)}</div>
      </div>
    `;

    const cur = nodes.find((n) => n.id === state.topoSelected) || nodes[0];
    const needsConfirm = cur.effectiveStatus === 'waiting';
    const statePill =
      cur.effectiveStatus === 'done'
        ? `<span class="st-pill st-done">✓ ${isEn() ? 'Done' : '已完成'}</span>`
        : needsConfirm
          ? `<span class="st-pill st-waiting"><span class="amber-dot"></span>${isEn() ? 'Waiting' : '待审批'}</span>`
          : `<span class="st-pill ${cur.scope === 'local' ? 'st-running-local' : 'st-running-remote'}">${isEn() ? 'Running' : '运行中'}</span>`;

    insp.innerHTML = `
      <div style="display:grid;gap:10px">
        <div class="wf-insp-bar">
          <div class="wf-insp-crumbs">
            <span style="display:inline-flex;align-items:center;gap:5px">${OS_IC[cur.os] || OS_IC.linux}<span>${esc(cur.host)}</span></span>
            <span class="agent-mark">${agentLogoSvg(cur.agent, 12, 'dyn-insp') || esc(cur.mark)}</span>
            <span>${esc(cur.agent)}</span>
            <span class="wf-scope-pill mono">${esc(cur.transport)}</span>
            ${statePill}
          </div>
          <span class="mono" style="font-size:11px;color:var(--ink-3)">${esc(cur.role)}</span>
        </div>
        <div class="wf-task-card">${esc(cur.log)}</div>
      </div>
      ${
        needsConfirm
          ? `<div class="insp-approve-bar">
              <span class="mono" style="font-size:11px;color:var(--ink-2);overflow-wrap:anywhere">${esc(cur.confirmCmd || '')}</span>
              <button type="button" class="btn btn-ember btn-sm" style="padding:5px 12px;font-size:12px" data-approve-topo="${esc(cur.id)}">${esc(h.topoApprove)}</button>
            </div>`
          : `<div class="wf-exec-row">
              ${
                cur.effectiveStatus === 'running'
                  ? `<span style="display:inline-flex;align-items:center;gap:8px"><span class="exec-bars${cur.scope === 'remote' ? ' blue' : ''}"><i></i><i></i><i></i></span><span>${esc(cur.agent)} ${isEn() ? 'is executing…' : '正在执行…'}</span></span>`
                  : `<span style="color:var(--green-ink);font-weight:600">${isEn() ? '✓ Approved via confirmToken & merged' : '✓ 已通过 confirmToken 放行并收敛'}</span>`
              }
              ${
                state.topoApproved[cur.id]
                  ? `<button type="button" class="tab-accept-btn" data-reset-topo="${esc(cur.id)}">${esc(h.topoReset)}</button>`
                  : '<span class="mono" style="font-size:11px;color:var(--ink-3)">Noise IK · Parent → Child</span>'
              }
            </div>`
      }
    `;
  }

  function renderMarketplaceInteractive() {
    if (PAGE !== 'marketplace') return;
    const m = t().marketplace;
    const grid = $('#mkt-grid');
    const tabsHost = $('#mkt-tabs');
    const liveBadge = $('#mkt-live-badge');

    // Strictly show ONLY hsocial first-party official extensions
    const officialAll = (Array.isArray(state.marketplace) ? state.marketplace : []).filter(isOfficialItem);
    const kindCounts = {
      'workspace-app': officialAll.filter((it) => it.kind === 'workspace-app').length,
      plugin: officialAll.filter((it) => it.kind === 'plugin').length,
      mcp: officialAll.filter((it) => it.kind === 'mcp').length,
    };
    const activeKinds = Object.entries(kindCounts).filter(([, c]) => c > 0);
    const hasMultiKinds = activeKinds.length > 1;
    if (!hasMultiKinds && state.mktFilter !== 'all') state.mktFilter = 'all';

    if (liveBadge) {
      const tpl = m.liveSynced || (isEn() ? 'Live from Official Registry · {n} official extension(s)' : '实时同步自官方市场 · 共 {n} 项官方扩展');
      liveBadge.innerHTML = `<span class="ember-dot" style="width:7px;height:7px"></span><span>${esc(tpl.replace('{n}', String(officialAll.length)))}</span>`;
    }

    if (tabsHost) {
      const tabLabelMap = Object.fromEntries((m.tabs || []).map((tb) => [tb.id, tb.label]));
      const tabs = [{ id: 'all', label: `${tabLabelMap.all || (isEn() ? 'All Official' : '全部官方')} (${officialAll.length})` }];
      if (hasMultiKinds) {
        for (const [k, cnt] of activeKinds) {
          tabs.push({ id: k, label: `${tabLabelMap[k] || k} (${cnt})` });
        }
      }
      tabsHost.innerHTML = tabs
        .map((tb) => `<button type="button" class="mkt-tab" data-mkt-tab="${esc(tb.id)}" aria-pressed="${String(tb.id === state.mktFilter)}">${esc(tb.label)}</button>`)
        .join('');
    }

    $$('[data-sdk-card]').forEach((el, i) => {
      const c = m.sdkCards[i];
      if (!c) return;
      const ti = $('[data-sdk-t]', el);
      const ds = $('[data-sdk-d]', el);
      if (ti) ti.textContent = c.t;
      if (ds) ds.textContent = c.d;
    });

    if (!grid) return;
    const q = state.mktQuery.trim().toLowerCase();
    const list = officialAll.filter((it) => {
      if (state.mktFilter !== 'all' && it.kind !== state.mktFilter) return false;
      if (!q) return true;
      const tagsStr = Array.isArray(it.tags) ? it.tags.join(' ') : '';
      const hay = `${it.id} ${it.name} ${it.enName || ''} ${it.description || ''} ${it.enDescription || ''} ${tagsStr}`.toLowerCase();
      return hay.includes(q);
    });

    if (list.length === 0) {
      grid.innerHTML = `<div class="wcard center" style="grid-column:1/-1;padding:44px;color:var(--ink-3)">${esc(m.empty)}</div>`;
    } else {
      const officialLbl = m.officialBadge || (isEn() ? 'hsocial Official' : 'hsocial 官方');
      grid.innerHTML = list
        .map((it) => {
          const on = Boolean(state.loadedPlugins[it.id]);
          const name = isEn() ? it.enName || it.name : it.name;
          const desc = isEn() ? it.enDescription || it.description : it.description;
          const kindLbl = kindBadgeLabel(it, m);
          const btnTxt = on ? (isEn() ? '✓ Loaded' : '✓ 已热加载') : isEn() ? 'Try load' : '安装预览';
          const sizeTxt = formatBytes(it.size);
          const metaParts = [it.id];
          if (sizeTxt) metaParts.push(sizeTxt);
          if (it.sha256) metaParts.push('SHA-256');
          if (Number(it.installs) > 0) metaParts.push(`${Number(it.installs)} ${m.installsUnit || ''}`.trim());
          return `
            <article class="mkt-card">
              <div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px">
                  <div style="display:flex;align-items:center;gap:12px">
                    <span class="mkt-ic">${marketplaceGlyph(it)}</span>
                    <div>
                      <strong style="font-size:16px;display:block">${esc(name)}</strong>
                      <span class="mono" style="font-size:12px;color:var(--ink-3)">v${esc(it.version)} · ${esc(kindLbl)}</span>
                    </div>
                  </div>
                  <span class="mono" style="font-size:11px;padding:3px 9px;border-radius:99px;background:var(--ember-soft);color:var(--ember);font-weight:600;white-space:nowrap">${esc(officialLbl)}</span>
                </div>
                <p style="margin:0;font-size:13.5px;color:var(--ink-2)">${esc(desc)}</p>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <span class="mono" style="font-size:11.5px;color:var(--ink-3)">${esc(metaParts.join(' · '))}</span>
                <button type="button" class="plug-btn" data-toggle-plug="${esc(it.id)}" aria-pressed="${String(on)}">${btnTxt}</button>
              </div>
            </article>
          `;
        })
        .join('');
    }

    const pre = $('#mkt-term-pre');
    if (pre) {
      const validIds = new Set(officialAll.map((it) => it.id));
      const loaded = Object.entries(state.loadedPlugins)
        .filter(([k, v]) => v && validIds.has(k))
        .map(([k]) => k);
      const summary = isEn()
        ? `# ${loaded.length} official plugin(s) previewed in ~/.hsocial/plugins/: ${loaded.join(', ') || 'none'}`
        : `# 已在上方模拟热加载 ${loaded.length} 个官方插件至 ~/.hsocial/plugins/: ${loaded.join(', ') || '无'}`;
      pre.innerHTML = `<span style="color:#ff7a33">$</span> hsocial mcp install --agent claude\n<span style="color:#ff7a33">$</span> hsocial doctor\n<span style="color:#8c857b">${esc(summary)}</span>`;
    }
  }

  function renderSecurityInteractive() {
    if (PAGE !== 'security') return;
    const s = t().security;
    const matrix = [
      ['yes', 'no', 'yes', 'no', 'no'],
      ['yes', 'yes', 'extra', 'extra', 'no'],
      ['yes', 'yes', 'yes', 'yes', 'yes'],
    ];
    const lv = s.levels[state.secTier] || s.levels[1];
    const rowStates = matrix[state.secTier] || matrix[1];

    $$('[data-sec-tier]').forEach((btn, i) => {
      btn.setAttribute('aria-pressed', String(i === state.secTier));
      if (s.levels[i]) btn.textContent = s.levels[i].name;
    });
    const descEl = $('#sec-tier-desc');
    if (descEl) descEl.textContent = lv.desc;

    s.rows.forEach((lbl, i) => {
      const lblEl = $(`[data-perm-row-label="${i}"]`);
      const stEl = $(`[data-perm-row-st="${i}"]`);
      if (lblEl) lblEl.textContent = lbl;
      if (stEl) {
        const st = rowStates[i];
        stEl.innerHTML = `<span class="pdot pdot-${st}"></span><span>${esc(s[st])}</span>`;
      }
    });

    $$('[data-sec-pillar]').forEach((el, i) => {
      const p = s.pillars[i];
      if (!p) return;
      const ti = $('[data-p-t]', el);
      const ds = $('[data-p-d]', el);
      if (ti) ti.textContent = p.t;
      if (ds) ds.textContent = p.d;
    });
  }

  function renderAndroidRelease() {
    const ar = state.androidRelease;
    const apk = $('#dl-android-apk');
    if (apk) apk.href = safeUrl(ar.downloadUrl) || `https://github.com/${DATA.androidRepo || 'honestTai/hsocial-android'}/releases/latest`;
    const meta = $('#dl-android-meta');
    if (meta) {
      const parts = [`Android APK v${ar.version}`, formatBytes(ar.size), ar.sha256 && 'SHA-256', t().download.androidOtaNote];
      meta.textContent = parts.filter(Boolean).join(' · ');
    }
  }

  function renderDownloadInteractive() {
    if (PAGE !== 'download') return;
    const dl = t().download;
    const os = detectPlatform();
    const recMac = $('#rec-mac');
    const recWin = $('#rec-win');
    if (recMac) recMac.hidden = os === 'win';
    if (recWin) recWin.hidden = os !== 'win';

    const relDateEl = $('#dl-release-date');
    if (relDateEl) relDateEl.textContent = state.releaseDate ? ` · ${state.releaseDate}` : '';

    const macMetaEl = $('#dl-mac-meta');
    const macArt = state.artifacts['darwin-arm64'];
    if (macMetaEl) {
      const sz = formatBytes(macArt?.size);
      const parts = [`v${state.version}`];
      if (sz) parts.push(sz);
      if (macArt?.sha256) parts.push('SHA-256');
      macMetaEl.textContent = parts.join(' · ');
    }

    const winMetaEl = $('#dl-win-meta');
    const winArt = state.artifacts['win32-x64'];
    if (winMetaEl) {
      const sz = formatBytes(winArt?.size);
      const parts = [`v${state.version}`];
      if (sz) parts.push(sz);
      if (winArt?.sha256) parts.push('SHA-256');
      winMetaEl.textContent = parts.join(' · ');
    }

    const cliCmd = `git clone https://github.com/${state.repo}.git && cd hsocial\nnpm ci && npm run build && npm link\nhsocial doctor && hsocial mcp install --agent claude`;
    const linuxCmd = `cd deploy/linux-node && docker compose up -d --build\ndocker exec -it hsocial-node node /app/dist-linux/daemon.js pair`;
    const cmd = state.dlTab === 'linux' ? linuxCmd : cliCmd;

    $$('[data-dl-tab]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.dlTab === state.dlTab)));
    const pre = $('#dl-term-pre');
    const cp = $('#dl-copy-btn');
    if (pre) pre.textContent = cmd;
    if (cp) cp.dataset.copyText = cmd;

    const faqList = $('#faq-list');
    if (faqList) {
      const visibleFaqs = (dl.faqs || []).filter((f) => SPONSORS_ENABLED || !f.sponsorOnly);
      faqList.innerHTML = visibleFaqs
        .map(
          (f, i) => `
        <details class="faq-row"${i === 0 ? ' open' : ''}>
          <summary><span>${esc(f.q)}</span><span class="mono faq-plus">+</span></summary>
          <div class="faq-ans">${esc(f.a)}</div>
        </details>
      `
        )
        .join('');
    }
  }

  function renderChangelogInteractive() {
    if (PAGE !== 'changelog') return;
    const c = t().changelog;
    const pills = $('#cl-pills');
    const tl = $('#cl-timeline');
    if (pills) {
      pills.innerHTML = [
        `<button type="button" class="cl-pill" data-cl-filter="all" aria-pressed="${String(state.clFilter === 'all')}">${esc(c.allVersions)}</button>`,
        ...state.changelog.map(
          (e) => `<button type="button" class="cl-pill mono" data-cl-filter="${esc(e.version)}" aria-pressed="${String(state.clFilter === e.version)}">v${esc(e.version)}</button>`
        ),
      ].join('');
    }
    if (tl) {
      const shown = state.clFilter === 'all' ? state.changelog : state.changelog.filter((e) => e.version === state.clFilter);
      tl.innerHTML = shown
        .map((entry) => {
          const isLatest = entry.version === state.version;
          const title = isEn() ? entry.enTitle || entry.title : entry.title;
          const summary = isEn() ? entry.enSummary || entry.summary : entry.summary;
          const bullets = (isEn() ? entry.enItems || entry.items : entry.items) || [];
          return `
            <article class="cl-row">
              <div>
                <div class="mono" style="font-size:20px;font-weight:700;display:flex;align-items:center;gap:8px">${isLatest ? '<span class="ember-dot"></span>' : ''}v${esc(entry.version)}</div>
                <div class="mono" style="font-size:12.5px;color:var(--ink-3);margin-top:5px">${esc(entry.date || '')}</div>
              </div>
              <div class="cl-right">
                <h2 style="margin:0 0 8px;font-size:21px;letter-spacing:-0.02em">${esc(title)}</h2>
                ${summary ? `<p style="margin:0;font-size:14.5px;color:var(--ink-2)">${esc(summary)}</p>` : ''}
                <ul class="cl-bullets">${bullets.map((b) => `<li>${renderInlineMd(b)}</li>`).join('')}</ul>
              </div>
            </article>
          `;
        })
        .join('');
    }
  }

  function renderPrivacyInteractive() {
    if (PAGE !== 'privacy') return;
    const p = t().privacy;
    const host = $('#privacy-sections');
    if (!p || !host) return;
    const ghUrl = `https://github.com/${state.repo}`;
    const signingPath = isEn() ? '/blob/master/CODE_SIGNING_POLICY.md' : '/blob/master/docs/zh-CN/code-signing-policy.md';
    const ctx = { email: state.sponsorEmail || 'sponsor@hsocial.app' };
    const ghSvg = '<svg width="21" height="21" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';

    host.innerHTML = p.sections
      .map((sec, idx) => {
        const body = Array.isArray(sec.items)
          ? `<ul class="doc-list">${sec.items.map((item) => `<li>${renderInlineMd(item, ctx)}</li>`).join('')}</ul>`
          : (sec.paragraphs || []).map((para) => `<p class="doc-p">${renderInlineMd(para, ctx)}</p>`).join('');
        const actions =
          idx === p.sections.length - 1
            ? `<div class="doc-actions">
                <a class="btn btn-ink" href="${esc(ghUrl)}" target="_blank" rel="noopener noreferrer">${ghSvg} <span>${esc(p.ctaGithub)}</span></a>
                <a class="btn btn-white-out" href="${esc(ghUrl + signingPath)}" target="_blank" rel="noopener noreferrer">${esc(p.ctaSigning)}</a>
                <a class="btn btn-white-out" href="${esc(pageHrefFor('/security'))}" data-page-href="/security">${esc(p.ctaSecurity)}</a>
                <a class="btn btn-white-out" href="${esc(pageHrefFor('/support'))}" data-page-href="/support">${esc(p.ctaSupport)}</a>
              </div>`
            : '';
        return `
          <article class="wcard doc-card">
            <h2 class="doc-h2">${esc(sec.title)}</h2>
            ${body}
            ${actions}
          </article>
        `;
      })
      .join('');
  }

  function renderSupportInteractive() {
    if (PAGE !== 'support') return;
    const sp = t().support;
    if (!sp) return;
    const ctx = { email: state.sponsorEmail || 'sponsor@hsocial.app' };
    const setupEl = $('#support-setup-steps');
    const troubleEl = $('#support-trouble-items');
    const contactEl = $('#support-contact-desc');
    if (setupEl && Array.isArray(sp.setupSteps)) {
      setupEl.innerHTML = sp.setupSteps.map((item) => `<li>${renderInlineMd(item, ctx)}</li>`).join('');
    }
    if (troubleEl && Array.isArray(sp.troubleItems)) {
      troubleEl.innerHTML = sp.troubleItems.map((item) => `<li>${renderInlineMd(item, ctx)}</li>`).join('');
    }
    if (contactEl && sp.contactDesc) {
      contactEl.innerHTML = renderInlineMd(sp.contactDesc, ctx);
    }
  }

  const initialSsrLocale = d.documentElement.getAttribute('data-locale') || 'zh';
  let compareRenderedLocale = PAGE === 'compare' ? initialSsrLocale : '';
  let docsRenderedLocale = PAGE === 'docs' ? initialSsrLocale : '';

  function renderCompareInteractive() {
    if (PAGE !== 'compare') return;
    if (compareRenderedLocale === lang) return;
    const cmp = t().compare;
    if (!cmp) return;
    const notice = $('#compare-disambiguation');
    if (notice && cmp.disambiguation) notice.innerHTML = renderInlineMd(cmp.disambiguation);
    const host = $('#compare-content');
    if (!host) return;
    compareRenderedLocale = lang;
    host.innerHTML = `
      <article class="wcard doc-card">
        <h2 class="doc-h2">${esc(cmp.matrixTitle)}</h2>
        <p class="doc-p">${esc(cmp.matrixNote)}</p>
        <div class="cmp-table-scroll">
          <table class="cmp-table">
            <thead><tr>${(cmp.matrixCols || []).map((col, idx) => `<th${idx === 1 ? ' class="cmp-col-self"' : ''}>${esc(col)}</th>`).join('')}</tr></thead>
            <tbody>${(cmp.matrixRows || [])
              .map((row) => `<tr>${row.map((cell, idx) => `<td${idx === 1 ? ' class="cmp-col-self"' : ''}>${renderInlineMd(cell)}</td>`).join('')}</tr>`)
              .join('')}</tbody>
          </table>
        </div>
      </article>
      <article class="wcard doc-card">
        <h2 class="doc-h2">${esc(cmp.bundleTitle)}</h2>
        <p class="doc-p">${esc(cmp.bundleNote)}</p>
        <div class="cmp-table-scroll">
          <table class="cmp-table cmp-table-narrow">
            <thead><tr>${(cmp.bundleCols || []).map((col, idx) => `<th${idx === 2 ? ' class="cmp-col-self"' : ''}>${esc(col)}</th>`).join('')}</tr></thead>
            <tbody>${(cmp.bundleRows || [])
              .map((row) => `<tr>${row.map((cell, idx) => `<td${idx === 2 ? ' class="cmp-col-self"' : ''}>${renderInlineMd(cell)}</td>`).join('')}</tr>`)
              .join('')}</tbody>
          </table>
        </div>
      </article>
      <article class="wcard doc-card">
        <h2 class="doc-h2">${esc(cmp.scenariosTitle)}</h2>
        <div class="cmp-grid">${(cmp.scenarios || [])
          .map((item) => `<div class="cmp-card"><span class="cmp-tag">${esc(item.badge)}</span><h3 class="cmp-card-title">${esc(item.title)}</h3><p class="doc-p">${renderInlineMd(item.desc)}</p></div>`)
          .join('')}</div>
      </article>
      <article class="wcard doc-card">
        <h2 class="doc-h2">${esc(cmp.faqsTitle)}</h2>
        <div class="cmp-faq-list">${(cmp.faqs || [])
          .map((item) => `<div class="cmp-faq-item"><h3 class="cmp-faq-q">${esc(item.q)}</h3><p class="doc-p">${renderInlineMd(item.a)}</p></div>`)
          .join('')}</div>
      </article>
    `;
  }

  function renderDocsInteractive() {
    if (PAGE !== 'docs') return;
    if (docsRenderedLocale === lang) return;
    const dc = t().docs;
    const host = $('#docs-groups');
    if (!dc || !host || !Array.isArray(dc.groups)) return;
    docsRenderedLocale = lang;
    host.innerHTML = dc.groups
      .map(
        (group) => `
      <article class="wcard doc-card">
        <h2 class="doc-h2">${esc(group.title)}</h2>
        <p class="doc-p">${esc(group.desc)}</p>
        <ul class="docs-link-list">
          ${(group.links || [])
            .map((lnk) => {
              const ext = /^https?:\/\//.test(lnk.href);
              const href = ext ? safeUrl(lnk.href) : pageHrefFor(lnk.href);
              return `<li><a href="${esc(href)}"${ext ? ' target="_blank" rel="noopener noreferrer"' : ` data-page-href="${esc(lnk.href)}"`}><span>${esc(lnk.label)}</span><span aria-hidden="true">${ext ? '↗' : '→'}</span></a></li>`;
            })
            .join('')}
        </ul>
      </article>`
      )
      .join('');
  }

  function setMobileMenuOpen(open) {
    const drawer = $('#mobile-nav-drawer');
    const btn = $('#nav-menu-btn');
    if (!drawer || !btn) return;
    const isOpen = Boolean(open);
    drawer.hidden = !isOpen;
    btn.setAttribute('aria-expanded', String(isOpen));
    const navDict = t().nav || {};
    btn.setAttribute('aria-label', isOpen ? (navDict.ariaMobileMenuClose || 'Close menu') : (navDict.ariaMobileMenu || 'Open menu'));
    const icOpen = $('.nav-menu-ic-open', btn);
    const icClose = $('.nav-menu-ic-close', btn);
    if (icOpen) icOpen.hidden = isOpen;
    if (icClose) icClose.hidden = !isOpen;
  }

  function updateHomeControls() {
    if (PAGE !== 'home') return;
    const h = t().home;
    const rdSt = $('#home-rd-status');
    const rdDot = $('#home-rd-dot');
    const rdLbl = $('#home-rd-btn-label');
    if (rdSt) {
      rdSt.textContent = state.rdLive
        ? isEn() ? '● LIVE · 4K / 60fps' : '● 在线 · 4K / 60fps'
        : isEn() ? '○ STOPPED · ZERO CAPTURE' : '○ 已急停 · 画面零采集';
      rdSt.style.color = state.rdLive ? '#4ade80' : '#a1a1aa';
    }
    if (rdDot) rdDot.style.background = state.rdLive ? '#ef4444' : '#4ade80';
    if (rdLbl) rdLbl.textContent = state.rdLive ? h.rdStop : h.rdResume;

    const vBtn = $('#home-voice-toggle');
    const vWave = $('#home-voice-wave');
    if (vBtn) {
      vBtn.setAttribute('aria-pressed', String(state.voiceLive));
      vBtn.textContent = state.voiceLive ? h.voiceLive : h.voicePaused;
    }
    if (vWave) vWave.classList.toggle('paused', !state.voiceLive);
  }

  function updateFilmControlLabels() {
    const vid = $('#hero-film-video');
    const pp = $('#film-pp');
    const mute = $('#film-mute');
    const fs = $('#film-fs');
    const f = t().film;
    if (pp && vid) {
      const paused = state.filmUserPaused || vid.paused;
      pp.textContent = paused ? `▶ ${f.play}` : `❚❚ ${f.pause}`;
      pp.setAttribute('aria-pressed', String(paused));
    }
    if (mute && vid) {
      mute.textContent = vid.muted ? f.soundOn : f.mute;
      mute.classList.toggle('sound-cta', vid.muted);
      mute.setAttribute('aria-pressed', String(!vid.muted));
    }
    if (fs) fs.textContent = f.fs;
    $$('[data-film-beat]').forEach((btn, i) => {
      const b = f.beats?.[i];
      const lbl = $('[data-beat-name]', btn);
      if (b && lbl) lbl.textContent = b.name;
    });
  }

  function syncHeadSeoMetadata(dict, pMeta, siteOrigin, canonicalHref) {
    const en = isEn();
    const inLang = en ? 'en' : 'zh-CN';
    const metaKeywords = $('meta[name="keywords"]');
    if (metaKeywords && dict.keywords) metaKeywords.setAttribute('content', dict.keywords);
    const ogTitle = $('meta[property="og:title"]');
    if (ogTitle && pMeta?.title) ogTitle.setAttribute('content', pMeta.title);
    const ogDesc = $('meta[property="og:description"]');
    if (ogDesc && pMeta?.desc) ogDesc.setAttribute('content', pMeta.desc);
    const ogLocale = $('meta[property="og:locale"]');
    if (ogLocale) ogLocale.setAttribute('content', en ? 'en_US' : 'zh_CN');
    const ogLocaleAlt = $('meta[property="og:locale:alternate"]');
    if (ogLocaleAlt) ogLocaleAlt.setAttribute('content', en ? 'zh_CN' : 'en_US');
    const twTitle = $('meta[name="twitter:title"]');
    if (twTitle && pMeta?.title) twTitle.setAttribute('content', pMeta.title);
    const twDesc = $('meta[name="twitter:description"]');
    if (twDesc && pMeta?.desc) twDesc.setAttribute('content', pMeta.desc);

    const ldEl = $('script[type="application/ld+json"]');
    if (!ldEl?.textContent) return;
    try {
      const ld = JSON.parse(ldEl.textContent);
      const graph = Array.isArray(ld?.['@graph']) ? ld['@graph'] : null;
      if (!graph) return;
      const homeUrl = `${siteOrigin}${pageHrefFor('/')}`;
      const pageNameMap = {
        home: dict.nav?.overview,
        workbench: dict.nav?.workbench,
        remote: dict.nav?.remote,
        marketplace: dict.nav?.marketplace,
        security: dict.nav?.security,
        download: dict.nav?.download,
        changelog: dict.nav?.changelog,
        compare: dict.footer?.links?.compare,
        docs: dict.footer?.links?.docs,
        privacy: dict.footer?.links?.privacy,
        support: dict.footer?.links?.support,
      };
      for (const node of graph) {
        if (!node || typeof node !== 'object') continue;
        if (node['@type'] === 'WebSite' && dict.metaDesc) {
          node.description = dict.metaDesc;
        } else if (node['@type'] === 'SoftwareApplication') {
          node.alternateName = en ? 'hsocial AI Agent Workbench' : 'hsocial AI Agent 工作台';
          node.url = homeUrl;
          node.downloadUrl = `${siteOrigin}${pageHrefFor('/download')}`;
          if (dict.metaDesc) node.description = dict.metaDesc;
          node.disambiguatingDescription = en
            ? 'hsocial (https://hsocial.app, MIT License) is an open-source local-first multi-device AI Agent workbench by honestTai-studio where your AI agents and devices socialize — not a consumer social network, chat app, or social-media marketing agency tool.'
            : 'hsocial（https://hsocial.app，MIT 开源）是 honestTai-studio 打造的开源本地多设备 AI Agent 协同工作台，主打 Agent 与 Agent 社交、设备与设备社交，并非消费级社交网络、IM 聊天软件或社媒营销代运营工具。';
          node.featureList = en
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
              ];
        } else if (node['@type'] === 'WebPage') {
          node['@id'] = `${canonicalHref}#webpage`;
          node.url = canonicalHref;
          if (pMeta?.title) node.name = pMeta.title;
          if (pMeta?.desc) node.description = pMeta.desc;
          node.inLanguage = inLang;
        } else if (node['@type'] === 'BreadcrumbList' && Array.isArray(node.itemListElement)) {
          if (node.itemListElement[0]) node.itemListElement[0].item = homeUrl;
          if (node.itemListElement[1]) {
            node.itemListElement[1].name = pageNameMap[PAGE] || PAGE;
            node.itemListElement[1].item = canonicalHref;
          }
        } else if (node['@type'] === 'VideoObject') {
          node['@id'] = `${canonicalHref}#launch-film`;
          node.name = en
            ? 'hsocial — Open-Source Multi-Device AI Agent Workbench Launch Film'
            : 'hsocial — 开源本地多设备 AI Agent 工作台官方发布会短片';
          node.inLanguage = inLang;
          if (dict.metaDesc) node.description = dict.metaDesc;
        } else if (node['@type'] === 'ItemList' && Array.isArray(DATA.defaultMarketplace)) {
          node.name = en ? 'hsocial Official Marketplace & MCP Catalog' : 'hsocial 官方插件市场与扩展目录';
          node.itemListElement = DATA.defaultMarketplace.map((item, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: en ? item.enName || item.name : item.name,
            description: en ? item.enDescription || item.description : item.description,
          }));
        } else if (node['@type'] === 'FAQPage') {
          node['@id'] = `${canonicalHref}#faq`;
          node.inLanguage = inLang;
          const faqs = PAGE === 'compare'
            ? (dict.compare?.faqs || [])
            : (dict.download?.faqs || []).filter((item) => Boolean(DATA.sponsorsEnabled) || !item.sponsorOnly);
          if (faqs.length) {
            node.mainEntity = faqs.map((item) => ({
              '@type': 'Question',
              name: item.q,
              acceptedAnswer: { '@type': 'Answer', text: item.a },
            }));
          }
        }
      }
      ldEl.textContent = JSON.stringify(ld).replace(/</g, '\\u003c');
    } catch {}
  }

  function renderAllBindings() {
    const dict = t();
    d.documentElement.lang = isEn() ? 'en' : 'zh-CN';
    d.documentElement.setAttribute('data-locale', isEn() ? 'en' : 'zh');
    const pMeta = dict.pages?.[PAGE] || dict.pages?.home;
    if (pMeta?.title) d.title = pMeta.title;
    const metaDesc = $('meta[name="description"]');
    if (metaDesc && pMeta?.desc) metaDesc.setAttribute('content', pMeta.desc);
    const siteOrigin = (DATA.siteUrl || 'https://hsocial.app').replace(/\/+$/, '');
    const pageRoutePath = PAGE === 'home' ? '/' : `/${PAGE}`;
    const canonicalHref = `${siteOrigin}${pageHrefFor(pageRoutePath)}`;
    const canonEl = $('link[rel="canonical"]');
    if (canonEl) canonEl.setAttribute('href', canonicalHref);
    const ogUrlEl = $('meta[property="og:url"]');
    if (ogUrlEl) ogUrlEl.setAttribute('content', canonicalHref);
    syncHeadSeoMetadata(dict, pMeta, siteOrigin, canonicalHref);

    $$('[data-page-href]').forEach((el) => {
      const baseHref = el.getAttribute('data-page-href');
      if (baseHref) el.setAttribute('href', pageHrefFor(baseHref));
    });

    $$('[data-i18n]').forEach((el) => {
      const val = getPath(dict, el.getAttribute('data-i18n') || '');
      if (typeof val === 'string') el.textContent = val;
    });
    $$('[data-i18n-ph]').forEach((el) => {
      const val = getPath(dict, el.getAttribute('data-i18n-ph') || '');
      if (typeof val === 'string') el.setAttribute('placeholder', val);
    });
    $$('[data-i18n-alt]').forEach((el) => {
      const val = getPath(dict, el.getAttribute('data-i18n-alt') || '');
      if (typeof val === 'string') el.setAttribute('alt', val);
    });
    $$('[data-i18n-aria]').forEach((el) => {
      const val = getPath(dict, el.getAttribute('data-i18n-aria') || '');
      if (typeof val === 'string') el.setAttribute('aria-label', val);
    });
    const menuBtn = $('#nav-menu-btn');
    if (menuBtn) {
      const expanded = menuBtn.getAttribute('aria-expanded') === 'true';
      menuBtn.setAttribute('aria-label', expanded ? dict.nav.ariaMobileMenuClose : dict.nav.ariaMobileMenu);
    }
    $$('[data-i18n-period]').forEach((el) => {
      el.textContent = isEn() ? '.' : '。';
    });
    $$('[data-ver-text]').forEach((el) => {
      el.textContent = `v${state.version}`;
    });

    // OS-aware Hero & Closing Download CTAs with /dl/:target?src=... tracking
    const os = detectPlatform();
    const relFallback = `https://github.com/${state.repo}/releases/latest`;
    let target = 'mac-arm';
    let dlFallback = safeUrl(state.artifacts['darwin-arm64']?.installerUrl) || relFallback;
    let dlLabel = dict.home.ctaPrimaryMac;
    if (os === 'win') {
      target = 'win-x64';
      dlFallback = safeUrl(state.artifacts['win32-x64']?.installerUrl) || relFallback;
      dlLabel = dict.home.ctaPrimaryWin;
    } else if (os === 'linux') {
      target = '';
      dlFallback = pageHrefFor('/download#linux');
      dlLabel = dict.home.ctaPrimaryLinux;
    }
    const heroBtn = $('#hero-cta-btn');
    const heroLbl = $('#hero-cta-label');
    if (heroBtn && heroLbl) {
      heroLbl.textContent = dlLabel;
      heroBtn.href = target ? trackedDlUrl(target, 'hero', dlFallback) : dlFallback;
    }
    const closingBtn = $('#cinema-dl-btn');
    if (closingBtn) {
      closingBtn.href = target ? trackedDlUrl(target, 'closing', dlFallback) : dlFallback;
      const sp = $('span', closingBtn);
      if (sp) sp.textContent = dlLabel;
    }

    // Download Page, Remote & Footer iOS Links with /dl/* attribution
    const macArm = $('#dl-mac-arm');
    const macIntel = $('#dl-mac-intel');
    const winExe = $('#dl-win-exe');
    const iosTf = $('#dl-ios-tf');
    const iosFallback = safeUrl(DATA.iosTestFlightUrl) || 'https://testflight.apple.com/join/FnP6fz5z';
    if (macArm) macArm.href = trackedDlUrl('mac-arm', 'download', safeUrl(state.artifacts['darwin-arm64']?.installerUrl) || relFallback);
    if (macIntel) macIntel.href = trackedDlUrl('mac-intel', 'download', safeUrl(state.artifacts['darwin-x64']?.installerUrl) || `https://github.com/${state.repo}#-quick-start`);
    if (winExe) winExe.href = trackedDlUrl('win-x64', 'download', safeUrl(state.artifacts['win32-x64']?.installerUrl) || relFallback);
    if (iosTf) iosTf.href = trackedDlUrl('ios', `${PAGE}-ios`, iosFallback);
    renderAndroidRelease();
    $$('[data-dl-footer-ios]').forEach((el) => {
      el.href = trackedDlUrl('ios', 'footer', iosFallback);
    });

    // Sponsor modal tier options
    const tierSel = $('#sp-tier');
    if (tierSel && dict.modal?.tiers) {
      const cur = tierSel.value || 'company';
      tierSel.innerHTML = dict.modal.tiers.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
      tierSel.value = cur;
    }

    renderAnnouncement();
    renderSponsorsBanner();
    renderGithubLive();
    updateHomeControls();
    renderHomeTopology();
    renderHomePlugins();
    updateFilmControlLabels();
    renderWorkbenchInteractive();
    renderRemoteInteractive();
    renderMarketplaceInteractive();
    renderSecurityInteractive();
    renderDownloadInteractive();
    renderChangelogInteractive();
    renderPrivacyInteractive();
    renderSupportInteractive();
    renderCompareInteractive();
    renderDocsInteractive();
  }

  // Launch Film 1080p 60fps 5-Beat Controller (Home Page)
  function initLaunchFilm() {
    const vid = $('#hero-film-video');
    if (!vid) return;
    const pp = $('#film-pp');
    const mute = $('#film-mute');
    const fs = $('#film-fs');
    const beatBtns = $$('[data-film-beat]');
    const defaultBeats = [0, 3.0, 6.8, 10.8, 13.6];
    const beatStarts = beatBtns.length
      ? beatBtns.map((btn, i) => {
          const v = Number(btn.dataset.at);
          return Number.isFinite(v) ? v : defaultBeats[i] || 0;
        })
      : defaultBeats;
    let inViewport = false;

    const tryAutoPlay = () => {
      if (state.filmUserPaused || reducedMotion || !inViewport) return;
      if (!vid.dataset.userUnmuted) vid.muted = true;
      vid.play().catch(() => {});
    };

    const syncBeats = () => {
      const dur = Number.isFinite(vid.duration) && vid.duration > 1 ? vid.duration : 16;
      const cur = vid.currentTime || 0;
      let activeIdx = 0;
      for (let i = 0; i < beatStarts.length; i++) {
        if (cur >= beatStarts[i]) activeIdx = i;
      }
      beatBtns.forEach((btn, i) => {
        const start = beatStarts[i];
        const end = i < beatStarts.length - 1 ? beatStarts[i + 1] : dur;
        const p = cur < start ? 0 : cur >= end ? 1 : (cur - start) / Math.max(0.1, end - start);
        btn.style.setProperty('--p', p.toFixed(3));
        btn.setAttribute('aria-pressed', String(i === activeIdx));
      });
    };

    const tick = () => {
      syncBeats();
      requestAnimationFrame(tick);
    };

    beatBtns.forEach((btn, i) => {
      btn.addEventListener('click', () => {
        vid.currentTime = beatStarts[i] || 0;
        state.filmUserPaused = false;
        vid.play().catch(() => {});
        syncBeats();
        updateFilmControlLabels();
      });
    });

    if (pp) {
      pp.addEventListener('click', () => {
        if (vid.paused) {
          state.filmUserPaused = false;
          vid.play().catch(() => {});
        } else {
          state.filmUserPaused = true;
          vid.pause();
        }
        updateFilmControlLabels();
      });
    }

    if (mute) {
      mute.addEventListener('click', () => {
        vid.muted = !vid.muted;
        vid.dataset.userUnmuted = vid.muted ? '' : '1';
        if (!vid.muted && vid.paused) {
          state.filmUserPaused = false;
          vid.play().catch(() => {});
        }
        updateFilmControlLabels();
      });
    }

    if (fs) {
      fs.addEventListener('click', () => {
        if (vid.requestFullscreen) vid.requestFullscreen().catch(() => {});
        else if (vid.webkitEnterFullscreen) vid.webkitEnterFullscreen();
      });
    }

    vid.addEventListener('play', updateFilmControlLabels);
    vid.addEventListener('pause', updateFilmControlLabels);
    vid.addEventListener('volumechange', updateFilmControlLabels);
    vid.addEventListener('loadeddata', tryAutoPlay);
    vid.addEventListener('canplay', tryAutoPlay);

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(
        (entries) => {
          entries.forEach((e) => {
            inViewport = e.isIntersecting;
            if (inViewport && !state.filmUserPaused) tryAutoPlay();
            else if (!inViewport) vid.pause();
          });
        },
        { threshold: 0.08 }
      ).observe(vid);
    }

    syncBeats();
    updateFilmControlLabels();
    requestAnimationFrame(tick);
  }

  // GPU Motion Engine: Scroll Reveal + Scroll Progress Hairline + Desktop 3D Stage Tilt
  function initMotion() {
    const rail = $('#scroll-rail-fill');
    const nav = $('.gnav');
    const onScroll = () => {
      const y = window.scrollY || 0;
      if (nav) nav.classList.toggle('scrolled', y > 16);
      if (rail) {
        const max = Math.max(1, d.documentElement.scrollHeight - window.innerHeight);
        rail.style.transform = `scaleX(${Math.min(1, Math.max(0, y / max)).toFixed(4)})`;
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    if ('IntersectionObserver' in window && !reducedMotion) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((e) => {
            if (e.isIntersecting) {
              e.target.classList.add('in');
              io.unobserve(e.target);
            }
          });
        },
        { threshold: 0.1, rootMargin: '0px 0px -32px 0px' }
      );
      $$('[data-reveal]').forEach((el) => io.observe(el));
    } else {
      $$('[data-reveal]').forEach((el) => el.classList.add('in'));
    }

    // Subtle 3D tilt + foreground iPhone depth parallax on Home Dawn Canvas
    const stage = $('#home-dawn-stage');
    const desk = $('#hero-desk-tilt');
    const phone = $('#hero-iphone-parallax');
    if (stage && desk && !reducedMotion && matchMedia('(hover: hover)').matches) {
      stage.addEventListener('pointermove', (e) => {
        const r = stage.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        desk.style.setProperty('--tilt-x', `${(-ny * 3.2).toFixed(2)}deg`);
        desk.style.setProperty('--tilt-y', `${(nx * 3.8).toFixed(2)}deg`);
        if (phone) {
          phone.style.setProperty('--shift-x', `${(nx * 14).toFixed(1)}px`);
          phone.style.setProperty('--shift-y', `${(ny * 10).toFixed(1)}px`);
        }
      });
      stage.addEventListener('pointerleave', () => {
        desk.style.setProperty('--tilt-x', '0deg');
        desk.style.setProperty('--tilt-y', '0deg');
        if (phone) {
          phone.style.setProperty('--shift-x', '0px');
          phone.style.setProperty('--shift-y', '0px');
        }
      });
    }
  }

  function openSponsorModal() {
    if (!SPONSORS_ENABLED) return;
    const bg = $('#sponsor-modal');
    if (!bg) return;
    bg.hidden = false;
    d.body.style.overflow = 'hidden';
    const msg = $('#sp-form-msg');
    if (msg) { msg.className = 'form-msg'; msg.textContent = ''; }
    const first = $('#sp-brand');
    if (first) setTimeout(() => first.focus(), 40);
  }

  function closeSponsorModal() {
    const bg = $('#sponsor-modal');
    if (bg) bg.hidden = true;
    d.body.style.overflow = '';
  }

  // Post-download lightweight GitHub Star toast (non-blocking, auto-fades after 12s, persists dismiss/star)
  const DL_STAR_STORAGE_KEY = 'hsocial_dl_star_prompt';
  const DL_STAR_AUTO_HIDE_MS = 12000;
  let dlStarSessionSuppressed = false;
  let dlStarAutoTimer = 0;
  let dlStarHideTimer = 0;
  let dlStarHovered = false;

  function readDlStarPreference() {
    if (dlStarSessionSuppressed) return 'starred';
    try {
      const saved = localStorage.getItem(DL_STAR_STORAGE_KEY);
      if (saved === 'starred' || saved === 'dismissed') return saved;
    } catch {}
    try {
      const sess = sessionStorage.getItem(DL_STAR_STORAGE_KEY);
      if (sess === 'starred' || sess === 'dismissed') return sess;
    } catch {}
    return '';
  }

  function persistDlStarPreference(value) {
    dlStarSessionSuppressed = true;
    try { localStorage.setItem(DL_STAR_STORAGE_KEY, value); } catch {}
    try { sessionStorage.setItem(DL_STAR_STORAGE_KEY, value); } catch {}
  }

  function isInstallerDownloadLink(anchor) {
    if (!anchor || anchor.tagName !== 'A') return false;
    const rawHref = anchor.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#')) return false;
    let pathname = '';
    try {
      pathname = new URL(rawHref, location.origin).pathname;
    } catch {
      pathname = rawHref.split(/[?#]/)[0];
    }
    if (/^\/dl\/(?:mac-arm(?:-zip)?|mac-intel|win-x64)(?:\/|$)/i.test(pathname)) return true;
    if (/\.apk$/i.test(pathname)) return true;
    if (anchor.matches('#hero-cta-btn, #cinema-dl-btn, #dl-mac-arm, #dl-mac-intel, #dl-win-exe, #dl-android-apk')) {
      return !/^\/(?:en\/)?download\/?$/i.test(pathname);
    }
    return false;
  }

  function clearDlStarTimers() {
    if (dlStarAutoTimer) {
      clearTimeout(dlStarAutoTimer);
      dlStarAutoTimer = 0;
    }
    if (dlStarHideTimer) {
      clearTimeout(dlStarHideTimer);
      dlStarHideTimer = 0;
    }
  }

  function hideDownloadStarToast(immediate = false) {
    const toast = $('#dl-star-toast');
    if (!toast) return;
    clearDlStarTimers();
    toast.classList.remove('is-open');
    if (immediate || reducedMotion) {
      toast.hidden = true;
      return;
    }
    dlStarHideTimer = setTimeout(() => {
      if (!toast.classList.contains('is-open')) toast.hidden = true;
      dlStarHideTimer = 0;
    }, 260);
  }

  function scheduleDownloadStarAutoHide(delayMs = DL_STAR_AUTO_HIDE_MS) {
    if (dlStarAutoTimer) clearTimeout(dlStarAutoTimer);
    dlStarAutoTimer = setTimeout(() => {
      dlStarAutoTimer = 0;
      if (!dlStarHovered) hideDownloadStarToast(false);
    }, delayMs);
  }

  function showDownloadStarToast() {
    if (readDlStarPreference()) return;
    const toast = $('#dl-star-toast');
    if (!toast) return;
    clearDlStarTimers();
    renderGithubLive();
    toast.hidden = false;
    requestAnimationFrame(() => {
      toast.classList.add('is-open');
    });
    scheduleDownloadStarAutoHide(DL_STAR_AUTO_HIDE_MS);
  }

  function validateAndroidApkUrl(raw) {
    if (typeof raw !== 'string' || /\s/.test(raw)) return '';
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
      if (u.hostname === 'dl.hsocial.app' || u.hostname === 'hsocial.app') {
        return /^\/releases\/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\/hsocial_[0-9A-Za-z._-]+\.apk$/i.test(u.pathname) ? u.href : '';
      }
      if (u.hostname === 'github.com') {
        return /^\/honestTai\/(?:hsocial-android|hsocial)\/releases\/download\/v[0-9A-Za-z._-]+\/[0-9A-Za-z._-]+\.apk$/i.test(u.pathname) ? u.href : '';
      }
    } catch {}
    return '';
  }

  async function hydrateAndroidRelease() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch('/android/latest.json', { signal: controller.signal });
      if (!response.ok) return;
      const a = await response.json();
      if (controller.signal.aborted || typeof a?.version !== 'string') return;
      const version = a.version.replace(/^v/, '');
      const downloadUrl = validateAndroidApkUrl(a.downloadUrl);
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || !downloadUrl) return;
      if (a.sha256 !== undefined && (typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(a.sha256))) return;
      if (a.size !== undefined && (!Number.isInteger(a.size) || a.size <= 0 || a.size > 256 * 1024 * 1024)) return;

      state.androidRelease = {
        version,
        build: Number(a.build) || 0,
        downloadUrl,
        sha256: a.sha256?.toLowerCase() ?? '',
        size: a.size ?? 0,
      };
      renderAndroidRelease();
    } catch {
      // Keep the bundled release on timeout, network errors, or malformed JSON.
    } finally {
      clearTimeout(timeout);
    }
  }

  // Live Official Portal Hydration (/api/public/bootstrap, /api/marketplace/catalog?origin=hsocial & /api/releases/changelog)
  async function hydrateLivePortal() {
    if (!isLiveOrigin) return;
    try {
      const bootParams = new URLSearchParams();
      if (campaignSrc) bootParams.set('src', campaignSrc);
      if (referrerHost) bootParams.set('ref', referrerHost);
      if (landingPath) bootParams.set('landing', landingPath);
      const bootQs = bootParams.toString();
      const bootUrl = bootQs ? `/api/public/bootstrap?${bootQs}` : '/api/public/bootstrap';
      const fetches = [fetch(bootUrl).then((r) => (r.ok ? r.json() : null))];
      if (PAGE === 'download' || PAGE === 'remote') void hydrateAndroidRelease();
      const catIdx = PAGE === 'marketplace' || PAGE === 'home' ? fetches.push(fetch('/api/marketplace/catalog?origin=hsocial').then((r) => (r.ok ? r.json() : null))) - 1 : -1;
      const clIdx = PAGE === 'changelog' ? fetches.push(fetch('/api/releases/changelog').then((r) => (r.ok ? r.json() : null))) - 1 : -1;

      const settled = await Promise.allSettled(fetches);
      const bootRes = settled[0];
      const catRes = catIdx >= 0 ? settled[catIdx] : null;
      const clRes = clIdx >= 0 ? settled[clIdx] : null;

      let liveReleases = null;

      if (bootRes.status === 'fulfilled' && bootRes.value?.ok && bootRes.value.data) {
        const b = bootRes.value.data;
        if (b.site?.githubRepo) state.repo = String(b.site.githubRepo).trim();
        if (b.site?.sponsorContactEmail) state.sponsorEmail = b.site.sponsorContactEmail;
        if (SPONSORS_ENABLED && b.site?.sponsorTeaser) state.sponsorTeaser = String(b.site.sponsorTeaser).trim();
        if (b.site) {
          state.announcement = {
            enabled: Boolean(b.site.announcementEnabled),
            text: String(b.site.announcementText || '').trim(),
          };
        }
        if (b.github && typeof b.github === 'object') {
          state.github = b.github;
        }
        if (SPONSORS_ENABLED && Array.isArray(b.sponsors)) {
          state.sponsors = b.sponsors;
          state.sponsorsHydrated = true;
        }
        if (b.latestRelease?.version) {
          state.version = String(b.latestRelease.version).replace(/^v/, '');
          state.releaseDate = formatDate(b.latestRelease.pubDate);
          state.artifacts = b.latestRelease.artifacts || {};
        }
        if (Array.isArray(b.releases) && b.releases.length > 0) {
          liveReleases = b.releases;
        }
      }

      if (clRes && clRes.status === 'fulfilled' && clRes.value?.ok) {
        const fullRels = clRes.value.releases || clRes.value.data?.releases;
        if (Array.isArray(fullRels) && fullRels.length > 0) {
          liveReleases = fullRels;
        }
      }

      if (Array.isArray(liveReleases) && liveReleases.length > 0) {
        const curated = new Map((Array.isArray(DATA.defaultChangelog) ? DATA.defaultChangelog : []).map((e) => [String(e.version), e]));
        state.changelog = liveReleases.map((r) => {
          const ver = String(r.version || '').replace(/^v/, '');
          const liveDate = formatDate(r.pubDate);
          const preset = curated.get(ver);
          if (preset) return { ...preset, date: liveDate || preset.date };
          const parsedItems = parseReleaseNoteBullets(r.notes);
          return {
            version: ver,
            date: liveDate,
            title: `版本 v${ver}`,
            enTitle: `Release v${ver}`,
            summary: '',
            items: parsedItems,
            enItems: parsedItems,
          };
        });
        if (!state.releaseDate && state.changelog[0]?.date) {
          state.releaseDate = state.changelog[0].date;
        }
      }

      if (catRes && catRes.status === 'fulfilled' && catRes.value?.ok && Array.isArray(catRes.value.items)) {
        const officialLive = catRes.value.items.filter(isOfficialItem);
        state.marketplace = officialLive;
        state.marketplaceHydrated = true;
        for (const it of officialLive) {
          if (state.loadedPlugins[it.id] === undefined) state.loadedPlugins[it.id] = true;
        }
      }

      renderAllBindings();
    } catch {}
  }

  function bindEvents() {
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-lang-toggle]')) {
        lang = lang === 'zh' ? 'en' : 'zh';
        try { localStorage.setItem('hsocial_lang', lang); } catch {}
        try { sessionStorage.setItem('hsocial_lang', lang); } catch {}
        try {
          const url = new URL(location.href);
          if (url.searchParams.has('lang')) {
            url.searchParams.set('lang', lang);
            history.replaceState(null, '', url.pathname + url.search + url.hash);
          } else {
            const nextPath = pageHrefFor(stripEnPrefix(url.pathname));
            history.replaceState(null, '', nextPath + url.search + url.hash);
          }
        } catch {}
        renderAllBindings();
        return;
      }

      const menuBtn = e.target.closest('#nav-menu-btn');
      if (menuBtn) {
        const isOpen = menuBtn.getAttribute('aria-expanded') === 'true';
        setMobileMenuOpen(!isOpen);
        return;
      }

      if (e.target.closest('#mobile-nav-drawer a')) {
        setMobileMenuOpen(false);
        return;
      }

      const drawer = $('#mobile-nav-drawer');
      if (drawer && !drawer.hidden && !e.target.closest('.gnav')) {
        setMobileMenuOpen(false);
      }

      const engRow = e.target.closest('[data-eng-row]');
      if (engRow) {
        $$('[data-eng-row]').forEach((el) => el.classList.toggle('active', el === engRow));
        return;
      }

      const topoNode = e.target.closest('[data-topo-node]');
      if (topoNode) {
        state.topoSelected = topoNode.dataset.topoNode;
        renderHomeTopology();
        return;
      }

      const apTopo = e.target.closest('[data-approve-topo]');
      if (apTopo) {
        state.topoApproved[apTopo.dataset.approveTopo] = true;
        renderHomeTopology();
        return;
      }

      const rstTopo = e.target.closest('[data-reset-topo]');
      if (rstTopo) {
        delete state.topoApproved[rstTopo.dataset.resetTopo];
        renderHomeTopology();
        return;
      }

      if (e.target.closest('#home-tab-btn')) {
        state.topoTabAccepted = !state.topoTabAccepted;
        renderHomeTopology();
        return;
      }

      if (e.target.closest('#home-rd-toggle')) {
        state.rdLive = !state.rdLive;
        updateHomeControls();
        return;
      }

      if (e.target.closest('#home-voice-toggle')) {
        state.voiceLive = !state.voiceLive;
        updateHomeControls();
        return;
      }

      const wbTab = e.target.closest('[data-wb-tab]');
      if (wbTab) {
        state.wbTab = Number(wbTab.dataset.wbTab) || 0;
        renderWorkbenchInteractive();
        return;
      }

      const wbAp = e.target.closest('[data-wb-approve]');
      if (wbAp) {
        state.wbApproved = wbAp.dataset.wbApprove === '1';
        renderWorkbenchInteractive();
        return;
      }

      const rTopo = e.target.closest('[data-remote-topo]');
      if (rTopo) {
        state.remoteTopo = Number(rTopo.dataset.remoteTopo) || 0;
        renderRemoteInteractive();
        return;
      }

      const mTab = e.target.closest('[data-mkt-tab]');
      if (mTab) {
        state.mktFilter = mTab.dataset.mktTab || 'all';
        renderMarketplaceInteractive();
        return;
      }

      const plugBtn = e.target.closest('[data-toggle-plug]');
      if (plugBtn) {
        const id = plugBtn.dataset.togglePlug;
        state.loadedPlugins[id] = !state.loadedPlugins[id];
        renderMarketplaceInteractive();
        return;
      }

      const sTier = e.target.closest('[data-sec-tier]');
      if (sTier) {
        state.secTier = Number(sTier.dataset.secTier) || 0;
        renderSecurityInteractive();
        return;
      }

      if (e.target.closest('#sec-regen-pair')) {
        const digits = $('#sec-pair-digits');
        if (digits) {
          let steps = 0;
          const timer = setInterval(() => {
            const a = String(Math.floor(100 + Math.random() * 900));
            const b = String(Math.floor(100 + Math.random() * 900));
            digits.textContent = `${a} · ${b}`;
            steps++;
            if (steps >= 6) clearInterval(timer);
          }, 42);
        }
        return;
      }

      const dTab = e.target.closest('[data-dl-tab]');
      if (dTab) {
        state.dlTab = dTab.dataset.dlTab || 'cli';
        renderDownloadInteractive();
        return;
      }

      const clBtn = e.target.closest('[data-cl-filter]');
      if (clBtn) {
        state.clFilter = clBtn.dataset.clFilter || 'all';
        renderChangelogInteractive();
        return;
      }

      const cpBtn = e.target.closest('[data-copy-text]');
      if (cpBtn) {
        const val = cpBtn.dataset.copyText || '';
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(val).catch(() => {});
        cpBtn.textContent = t().download.copied;
        setTimeout(() => { cpBtn.textContent = t().download.copy; }, 1500);
        return;
      }

      if (SPONSORS_ENABLED && e.target.closest('[data-open-sponsor]')) {
        openSponsorModal();
        return;
      }
      if (e.target.closest('#sp-modal-close') || e.target.id === 'sponsor-modal') {
        closeSponsorModal();
        return;
      }

      if (e.target.closest('#dl-star-toast-close')) {
        persistDlStarPreference('dismissed');
        hideDownloadStarToast(false);
        return;
      }

      if (e.target.closest('#dl-star-toast-cta')) {
        persistDlStarPreference('starred');
        hideDownloadStarToast(false);
        return;
      }

      const dlAnchor = e.target.closest('a[href]');
      if (dlAnchor && isInstallerDownloadLink(dlAnchor)) {
        // Never intercept default download navigation or /dl/*?src=... attribution tracking
        showDownloadStarToast();
      }
    });

    const dlStarToast = $('#dl-star-toast');
    if (dlStarToast) {
      const pauseAutoHide = () => {
        dlStarHovered = true;
        if (dlStarAutoTimer) {
          clearTimeout(dlStarAutoTimer);
          dlStarAutoTimer = 0;
        }
      };
      const resumeAutoHide = () => {
        dlStarHovered = false;
        if (!dlStarToast.hidden && dlStarToast.classList.contains('is-open')) {
          scheduleDownloadStarAutoHide(4500);
        }
      };
      dlStarToast.addEventListener('mouseenter', pauseAutoHide);
      dlStarToast.addEventListener('mouseleave', resumeAutoHide);
      dlStarToast.addEventListener('focusin', pauseAutoHide);
      dlStarToast.addEventListener('focusout', (ev) => {
        if (!dlStarToast.contains(ev.relatedTarget)) resumeAutoHide();
      });
    }

    const mktSearch = $('#mkt-search');
    if (mktSearch) {
      mktSearch.addEventListener('input', () => {
        state.mktQuery = mktSearch.value || '';
        renderMarketplaceInteractive();
      });
    }

    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSponsorModal();
        setMobileMenuOpen(false);
        hideDownloadStarToast(false);
      }
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 860) setMobileMenuOpen(false);
    }, { passive: true });

    // Backward compatibility for legacy single-page hash links (#sponsor, #download, #changelog, #marketplace, #security)
    if (PAGE === 'home' && location.hash) {
      if (SPONSORS_ENABLED && location.hash === '#sponsor') openSponsorModal();
      else if (location.hash === '#download') location.replace('/download');
      else if (location.hash === '#changelog') location.replace('/changelog');
      else if (location.hash === '#marketplace') location.replace('/marketplace');
      else if (location.hash === '#security') location.replace('/security');
    }

    const form = $('#sponsor-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const dict = t().modal;
        const msg = $('#sp-form-msg');
        const submitBtn = $('#sp-submit-btn');
        const fd = new FormData(form);
        const payload = {
          brandName: String(fd.get('brandName') || '').trim(),
          applicantName: String(fd.get('applicantName') || '').trim(),
          email: String(fd.get('email') || '').trim(),
          tier: String(fd.get('tier') || 'company'),
          tagline: String(fd.get('tagline') || '').trim(),
          websiteUrl: String(fd.get('websiteUrl') || '').trim(),
          message: String(fd.get('message') || '').trim(),
          _hp: String(fd.get('_hp') || ''),
        };

        submitBtn.disabled = true;
        submitBtn.textContent = dict.submitting;
        msg.className = 'form-msg';
        msg.textContent = '';

        try {
          const resp = await fetch('/api/public/sponsors/apply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await resp.json().catch(() => null);
          if (resp.ok && body?.ok) {
            msg.className = 'form-msg ok';
            msg.textContent = dict.okMsg.replace('{id}', String(body.data?.id || '1'));
            form.reset();
          } else {
            msg.className = 'form-msg err';
            msg.textContent = body?.message || dict.offlineMsg;
          }
        } catch {
          msg.className = 'form-msg err';
          msg.textContent = dict.offlineMsg;
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = dict.submit;
        }
      });
    }
  }

  renderAllBindings();
  bindEvents();
  initLaunchFilm();
  initMotion();
  if (PAGE === 'home' && !reducedMotion) {
    setInterval(() => {
      state.topoTick += 1;
      $$('[data-live-base]').forEach((el) => {
        const base = Number(el.getAttribute('data-live-base')) || 2;
        el.textContent = `${base + (state.topoTick % 45)}s`;
      });
    }, 1000);
  }
  void hydrateLivePortal();
})();
