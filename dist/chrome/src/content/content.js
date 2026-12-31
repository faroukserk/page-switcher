/* Page Switcher — content script.
 * Fast viewport-first full-page translation, zero-delay restore, selection cards,
 * Alt-hover & hover-mode translation, Shadow DOM UI isolated from page styles.
 */
(function () {
  'use strict';

  if (window.__pageSwitcherLoaded) return;
  window.__pageSwitcherLoaded = true;

  const { DEFAULTS, LANGUAGES, LANG_MAP, baseLang, callApi, getCommandShortcuts } = window.PS_SHARED;
  const IS_TOP = window.top === window;

  let settings = { ...DEFAULTS };
  let shortcuts = {};
  function shortcutFor(cmd, fallback) {
    return shortcuts[cmd] || fallback;
  }
  getCommandShortcuts().then((map) => { shortcuts = map; });
  callApi(chrome.storage.local.get, 'ps_settings').then((data) => {
    if (data && data.ps_settings) settings = { ...settings, ...data.ps_settings };
  }).catch(() => { /* ignore */ });

  // -------------------------------------------------------------------------
  // Utilities
  // -------------------------------------------------------------------------
  const SKIP_SELECTOR = [
    'script', 'style', 'noscript', 'template', 'code', 'pre', 'kbd', 'samp', 'var',
    'svg', 'math', 'canvas', 'textarea', 'audio', 'video',
    '[contenteditable]:not([contenteditable="false"])',
    '[translate="no"]', '.notranslate', '[data-ps-host]'
  ].join(',');

  const HAS_LETTERS = /[\p{L}]/u;
  const skipElementCache = new WeakMap();

  function isSkippedElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const cached = skipElementCache.get(el);
    if (cached !== undefined) return cached;
    let result = false;
    try {
      result = el.matches(SKIP_SELECTOR);
    } catch (_) { result = false; }
    skipElementCache.set(el, result);
    return result;
  }

  function hasSkippedAncestor(el) {
    let cur = el;
    while (cur) {
      if (cur.nodeType === 1) {
        if (cur.hasAttribute && cur.hasAttribute('data-ps-host')) return true;
        if (isSkippedElement(cur)) return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function splitWhitespace(text) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    if (!m) return { leading: '', core: text.trim(), trailing: '' };
    return { leading: m[1], core: m[2], trailing: m[3] };
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isExcludedSite() {
    const list = settings.excludedSites || [];
    if (!list.length) return false;
    const host = location.hostname.toLowerCase();
    return list.some((entry) => {
      const e = String(entry).trim().toLowerCase();
      return e && (host === e || host.endsWith('.' + e));
    });
  }

  function isRtl(code) {
    const l = LANG_MAP[code];
    if (l && l.rtl) return true;
    return ['ar', 'he', 'fa', 'ur'].includes(baseLang(code));
  }

  function shortCode(code) {
    if (!code || code === 'auto') return 'Auto';
    return String(code).toUpperCase().replace('-', ' ');
  }

  function sendBg(message) {
    return callApi(chrome.runtime.sendMessage, message)
      .then((res) => res || { ok: false })
      .catch((err) => ({ ok: false, error: String(err && err.message || err) }));
  }

  async function requestTranslation(texts, sourceLang, targetLang, retries = 1) {
    const res = await sendBg({
      type: 'TRANSLATE_BATCH',
      texts,
      sourceLang,
      targetLang
    });
    if (!res.ok && retries > 0) {
      await new Promise((r) => setTimeout(r, 250));
      return requestTranslation(texts, sourceLang, targetLang, retries - 1);
    }
    return res;
  }

  // -------------------------------------------------------------------------
  // Shadow DOM UI (constructed stylesheet -> immune to page CSP & page CSS)
  // -------------------------------------------------------------------------
  let host = null;
  let shadow = null;
  let ui = {};

  const SVG = {
    bolt: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M13 2L4.5 13.5H11L10 22l8.5-11.5H12L13 2z"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>',
    globe: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/></svg>',
    minimize: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    pin: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5M8 3h8l-1 7 3 3H6l3-3-1-7z"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17.94 17.94A10 10 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19M1 1l22 22"/><path d="M9.88 9.88a3 3 0 104.24 4.24"/></svg>'
  };

  const SHADOW_CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    .ps-root {
      position: fixed; inset: 0; width: 0; height: 0; pointer-events: none; z-index: 2147483647;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 13px; line-height: 1.45; color: #0f172a; color-scheme: light dark;
      direction: ltr; text-align: left; unicode-bidi: isolate;
      -webkit-font-smoothing: antialiased;
    }
    .hidden { display: none !important; }

    /* Selection mini button */
    .sel-icon {
      position: fixed; pointer-events: auto; width: 30px; height: 30px; border-radius: 9px;
      background: linear-gradient(135deg, #4f46e5, #7c3aed 60%, #0891b2);
      color: #fff; display: flex; align-items: center; justify-content: center;
      box-shadow: 0 4px 14px rgba(79,70,229,.4), 0 0 0 1px rgba(255,255,255,.25) inset;
      cursor: pointer; transition: transform .12s ease, box-shadow .12s ease;
      border: none; padding: 0;
    }
    .sel-icon:hover { transform: scale(1.1); box-shadow: 0 6px 18px rgba(79,70,229,.55); }

    /* Selection translation card */
    .sel-card {
      position: fixed; pointer-events: auto; width: 360px; max-width: calc(100vw - 16px);
      background: rgba(255,255,255,.97); backdrop-filter: blur(14px);
      border-radius: 14px; overflow: hidden;
      box-shadow: 0 12px 40px rgba(15,23,42,.20), 0 2px 8px rgba(15,23,42,.10), 0 0 0 1px rgba(15,23,42,.09);
      animation: psIn .14s ease-out;
    }
    @keyframes psIn { from { opacity: 0; transform: translateY(4px) scale(.985); } to { opacity: 1; transform: none; } }
    .card-head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 9px 11px 8px 13px; border-bottom: 1px solid rgba(148,163,184,.2);
    }
    .lang-row { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; color: #475569; min-width: 0; }
    .lang-pill {
      background: #eef2ff; color: #4338ca; padding: 2px 7px; border-radius: 6px;
      font-size: 11px; font-weight: 700; letter-spacing: .02em; white-space: nowrap;
    }
    .lang-arrow { color: #94a3b8; font-size: 11px; }
    .ps-select {
      appearance: none; -webkit-appearance: none; border: 1px solid rgba(148,163,184,.35);
      background: #f8fafc; color: #1e293b; font-size: 11.5px; font-weight: 600;
      border-radius: 7px; padding: 3px 20px 3px 7px; cursor: pointer; max-width: 150px;
      background-image: linear-gradient(45deg, transparent 50%, #64748b 50%), linear-gradient(135deg, #64748b 50%, transparent 50%);
      background-size: 4px 4px, 4px 4px; background-repeat: no-repeat;
      background-position: calc(100% - 10px) 52%, calc(100% - 6px) 52%;
      outline: none;
    }
    .ps-select:hover, .ps-select:focus { border-color: #6366f1; }
    .head-btns { display: flex; align-items: center; gap: 4px; }
    .icon-btn {
      width: 25px; height: 25px; border-radius: 6px; border: none; background: transparent;
      color: #64748b; display: inline-flex; align-items: center; justify-content: center;
      cursor: pointer; padding: 0; flex-shrink: 0;
    }
    .icon-btn:hover { background: rgba(148,163,184,.2); color: #0f172a; }
    .card-body { padding: 10px 13px 11px; max-height: 270px; overflow-y: auto; }
    .src-text {
      font-size: 12px; color: #64748b; margin-bottom: 7px; line-height: 1.45;
      max-height: 56px; overflow: hidden; word-break: break-word;
    }
    .src-text.expanded { max-height: none; cursor: pointer; }
    .src-text.collapsed { cursor: pointer; }
    .dst-text {
      font-size: 14px; font-weight: 500; color: #0f172a; line-height: 1.55;
      word-break: break-word; white-space: pre-wrap;
    }
    .dst-text[dir="rtl"] { text-align: right; }
    .err-text { color: #dc2626; font-size: 12.5px; }
    .spinner {
      display: inline-block; width: 13px; height: 13px; border: 2px solid rgba(99,102,241,.22);
      border-top-color: #6366f1; border-radius: 50%; animation: spin .65s linear infinite;
      vertical-align: -2px; margin-right: 6px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .card-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      padding: 7px 11px; border-top: 1px solid rgba(148,163,184,.18); background: rgba(248,250,252,.7);
    }
    .brand { font-size: 10.5px; color: #94a3b8; font-weight: 600; letter-spacing: .02em; }
    .btn-row { display: flex; gap: 5px; }
    .btn {
      display: inline-flex; align-items: center; gap: 4px; border: 1px solid rgba(148,163,184,.35);
      background: #fff; color: #334155; font-size: 11.5px; font-weight: 600; border-radius: 7px;
      padding: 3px 9px; cursor: pointer; font-family: inherit;
    }
    .btn:hover { background: #f1f5f9; border-color: #94a3b8; }
    .btn-primary { background: #4f46e5; color: #fff; border-color: #4f46e5; }
    .btn-primary:hover { background: #4338ca; border-color: #4338ca; color: #fff; }

    /* Hover tooltip */
    .hover-tip {
      position: fixed; pointer-events: none; max-width: 380px; min-width: 40px;
      background: rgba(17,24,39,.95); color: #f8fafc; backdrop-filter: blur(8px);
      border-radius: 10px; padding: 8px 11px; font-size: 13px; line-height: 1.5;
      box-shadow: 0 8px 26px rgba(0,0,0,.28); z-index: 2147483647;
      word-break: break-word; white-space: pre-wrap;
    }
    .hover-tip .ht-meta { font-size: 10px; font-weight: 700; color: #a5b4fc; text-transform: uppercase; letter-spacing: .05em; margin-bottom: 3px; display: block; }
    .hover-tip[dir="rtl"] { direction: rtl; text-align: right; }

    /* Small draggable floating ball */
    .ball-wrap {
      position: fixed; pointer-events: auto; width: 44px; height: 44px;
      bottom: 18px; right: 18px; user-select: none; z-index: 2147483647;
    }
    .ps-ball {
      all: unset; position: relative; display: flex; align-items: center; justify-content: center;
      width: 44px; height: 44px; border-radius: 50%; cursor: grab;
      background: linear-gradient(135deg, #4f46e5, #7c3aed 55%, #0891b2);
      color: #fff; box-shadow: 0 5px 18px rgba(79,70,229,.38), 0 0 0 1px rgba(255,255,255,.28) inset;
      transition: transform .14s ease, box-shadow .18s ease, opacity .18s ease;
      opacity: .92; touch-action: none; box-sizing: border-box;
    }
    .ps-ball:hover { opacity: 1; transform: scale(1.07); box-shadow: 0 7px 24px rgba(79,70,229,.5), 0 0 0 1px rgba(255,255,255,.4) inset; }
    .ps-ball:active { cursor: grabbing; transform: scale(.96); }
    .ps-ball:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .ps-ball.active {
      background: linear-gradient(135deg, #0d9488, #0891b2 55%, #4f46e5);
      box-shadow: 0 5px 20px rgba(8,145,178,.45), 0 0 0 2px rgba(16,185,129,.7), 0 0 0 1px rgba(255,255,255,.35) inset;
    }
    .ps-ball.dragging { cursor: grabbing; transform: scale(1.06); transition: none; opacity: 1; }
    .ball-icon { display: flex; align-items: center; justify-content: center; transform: translate(-2px, -2px); }
    .ball-icon svg { width: 17px; height: 17px; }
    .ball-badge {
      position: absolute; right: -3px; bottom: -3px; min-width: 19px; height: 19px;
      padding: 0 4px; border-radius: 999px; background: #fff; color: #4338ca;
      font-size: 9px; font-weight: 800; letter-spacing: .02em; line-height: 19px; text-align: center;
      box-shadow: 0 2px 6px rgba(15,23,42,.28); border: 1px solid rgba(99,102,241,.18);
    }
    .ps-ball.active .ball-badge { color: #0f766e; border-color: rgba(13,148,136,.25); }
    .ball-progress { position: absolute; inset: -3px; width: 50px; height: 50px; pointer-events: none; opacity: 0; transition: opacity .2s ease; }
    .ball-wrap.busy .ball-progress { opacity: 1; }
    .ball-wrap.busy .ps-ball { animation: ballGlow 1.6s ease-in-out infinite; }
    @keyframes ballGlow { 50% { box-shadow: 0 5px 22px rgba(99,102,241,.62), 0 0 0 2px rgba(99,102,241,.5); } }

    /* Right-click language menu anchored to the ball */
    .ball-menu {
      position: fixed; pointer-events: auto; width: 218px; border-radius: 14px;
      background: rgba(255,255,255,.98); backdrop-filter: blur(14px);
      box-shadow: 0 14px 40px rgba(15,23,42,.22), 0 0 0 1px rgba(15,23,42,.1);
      padding: 11px; animation: psIn .13s ease-out; z-index: 2147483647;
    }
    .bm-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 9px; }
    .bm-title { font-size: 12px; font-weight: 750; color: #1e293b; }
    .bm-label { font-size: 10.5px; font-weight: 650; color: #64748b; margin-bottom: 5px; display: block; }
    .ball-menu .ps-select { width: 100%; max-width: none; margin-bottom: 8px; }
    .bm-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 10px; }
    .bm-chip {
      border: 1px solid rgba(148,163,184,.3); background: #f8fafc; color: #334155;
      border-radius: 7px; padding: 3px 7px; font-size: 10.5px; font-weight: 700; cursor: pointer; font-family: inherit;
    }
    .bm-chip:hover, .bm-chip.sel { background: #eef2ff; color: #4338ca; border-color: #c7d2fe; }
    .bm-actions { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid rgba(148,163,184,.2); padding-top: 8px; }
    .bm-btn {
      border: none; background: transparent; color: #334155; font-size: 11.5px; font-weight: 600;
      text-align: left; padding: 5px 7px; border-radius: 7px; cursor: pointer; font-family: inherit;
      display: flex; align-items: center; gap: 7px;
    }
    .bm-btn:hover { background: rgba(99,102,241,.1); color: #4338ca; }

    /* Toast */
    .ps-toast {
      position: fixed; bottom: 22px; left: 50%; transform: translateX(-50%);
      background: rgba(17,24,39,.92); color: #f8fafc; padding: 8px 15px; border-radius: 999px;
      font-size: 12px; font-weight: 600; box-shadow: 0 6px 20px rgba(0,0,0,.25);
      pointer-events: none; animation: psIn .15s ease-out;
    }

    @media (prefers-color-scheme: dark) {
      .sel-card { background: rgba(23,25,35,.97); box-shadow: 0 14px 44px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.1); }
      .card-head, .card-foot { border-color: rgba(148,163,184,.15); }
      .card-foot { background: rgba(15,17,26,.6); }
      .lang-row { color: #94a3b8; }
      .lang-pill { background: rgba(99,102,241,.2); color: #c7d2fe; }
      .ps-select { background-color: #1e293b; color: #e2e8f0; border-color: rgba(148,163,184,.3); }
      .icon-btn { color: #94a3b8; }
      .icon-btn:hover { background: rgba(148,163,184,.18); color: #f8fafc; }
      .src-text { color: #94a3b8; }
      .dst-text { color: #f8fafc; }
      .btn { background: #1e293b; color: #cbd5e1; border-color: rgba(148,163,184,.25); }
      .btn:hover { background: #334155; color: #fff; }
      .btn-primary { background: #4f46e5; color: #fff; border-color: #6366f1; }
      .ball-badge { background: #1e293b; color: #c7d2fe; border-color: rgba(99,102,241,.35); }
      .ps-ball.active .ball-badge { color: #5eead4; }
      .ball-menu { background: rgba(23,25,35,.98); box-shadow: 0 14px 44px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.11); }
      .bm-title { color: #f1f5f9; }
      .bm-label { color: #94a3b8; }
      .bm-chip { background: #1e293b; color: #cbd5e1; border-color: rgba(148,163,184,.25); }
      .bm-chip:hover, .bm-chip.sel { background: rgba(99,102,241,.22); color: #c7d2fe; border-color: rgba(99,102,241,.4); }
      .bm-actions { border-color: rgba(148,163,184,.15); }
      .bm-btn { color: #cbd5e1; }
      .bm-btn:hover { background: rgba(99,102,241,.2); color: #c7d2fe; }
    }
  `;

  const TOP_LANGS_FOR_DROPDOWN = [
    'en', 'fr', 'es', 'de', 'it', 'pt', 'nl', 'ru', 'ja', 'ko', 'zh-CN', 'zh-TW', 'ar', 'hi', 'tr', 'vi', 'pl', 'uk', 'id'
  ];

  function buildLangOptions(selectedCode) {
    const seen = new Set();
    const list = [];
    for (const code of TOP_LANGS_FOR_DROPDOWN) {
      const l = LANG_MAP[code];
      if (l) { list.push(l); seen.add(code); }
    }
    if (selectedCode && LANG_MAP[selectedCode] && !seen.has(selectedCode)) {
      list.push(LANG_MAP[selectedCode]);
      seen.add(selectedCode);
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    return list.map((l) => `<option value="${l.code}"${l.code === selectedCode ? ' selected' : ''}>${escapeHtml(l.name)}</option>`).join('');
  }

  function buildAllLangOptions(selectedCode) {
    return LANGUAGES.slice().sort((a, b) => a.name.localeCompare(b.name))
      .map((l) => `<option value="${l.code}"${l.code === selectedCode ? ' selected' : ''}>${escapeHtml(l.native)} — ${escapeHtml(l.name)}</option>`)
      .join('');
  }

  function setSelectLang(sel, code) {
    if (!sel) return;
    if (![...sel.options].some((o) => o.value === code)) sel.innerHTML = buildLangOptions(code);
    sel.value = code;
  }

  function ensureUI() {
    if (shadow && ui.card && shadow.contains(ui.card)) return;
    host = document.createElement('div');
    host.setAttribute('data-ps-host', 'page-switcher-ui');
    // Inline safety styles ensure the host NEVER blocks page interaction.
    host.style.cssText = 'all:initial!important;position:fixed!important;left:0!important;top:0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;pointer-events:none!important;z-index:2147483647!important;';
    (document.documentElement || document.body).appendChild(host);
    shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });

    const sheet = new CSSStyleSheet();
    try { sheet.replaceSync(SHADOW_CSS); shadow.adoptedStyleSheets = [sheet]; } catch (_) {
      const st = document.createElement('style');
      st.textContent = SHADOW_CSS;
      shadow.appendChild(st);
    }

    const root = document.createElement('div');
    root.className = 'ps-root';
    root.innerHTML = `
      <button class="sel-icon hidden" id="ps-sel-icon" title="Translate selection with Page Switcher (Alt+S)" type="button">${SVG.bolt}</button>

      <div class="sel-card hidden" id="ps-sel-card" role="dialog" aria-label="Page Switcher translation">
        <div class="card-head">
          <div class="lang-row">
            <span class="lang-pill" id="ps-src-badge">Auto</span>
            <span class="lang-arrow">→</span>
            <select class="ps-select" id="ps-card-lang" aria-label="Target language"></select>
          </div>
          <div class="head-btns">
            <button class="icon-btn" id="ps-card-pin" title="Keep card open" type="button">${SVG.pin}</button>
            <button class="icon-btn" id="ps-card-close" title="Close (Esc)" type="button">${SVG.close}</button>
          </div>
        </div>
        <div class="card-body">
          <div class="src-text" id="ps-card-src"></div>
          <div class="dst-text" id="ps-card-dst" dir="auto"></div>
        </div>
        <div class="card-foot">
          <span class="brand">Page Switcher</span>
          <div class="btn-row">
            <button class="btn hidden" id="ps-card-replace" type="button" title="Replace selected text with translation">Replace</button>
            <button class="btn" id="ps-card-copy" type="button">${SVG.copy}<span>Copy</span></button>
          </div>
        </div>
      </div>

      <div class="hover-tip hidden" id="ps-hover-tip" dir="auto"></div>

      <div class="ball-wrap hidden" id="ps-ball-wrap">
        <button class="ps-ball" id="ps-ball" type="button" aria-label="Translate this page with Page Switcher">
          <span class="ball-icon">${SVG.bolt}</span>
          <span class="ball-badge" id="ps-ball-badge">FR</span>
          <svg class="ball-progress" viewBox="0 0 50 50" aria-hidden="true">
            <circle cx="25" cy="25" r="22" fill="none" stroke="rgba(99,102,241,.28)" stroke-width="2.5"/>
            <circle id="ps-ball-arc" cx="25" cy="25" r="22" fill="none" stroke="#fff" stroke-width="2.5"
              stroke-linecap="round" stroke-dasharray="138.23" stroke-dashoffset="138.23" transform="rotate(-90 25 25)"/>
          </svg>
        </button>
      </div>

      <div class="ball-menu hidden" id="ps-ball-menu" role="dialog" aria-label="Page Switcher language menu">
        <div class="bm-head">
          <span class="bm-title">Page Switcher</span>
          <button class="icon-btn" id="ps-bm-close" type="button" title="Close">${SVG.close}</button>
        </div>
        <span class="bm-label">Translate page to</span>
        <select class="ps-select" id="ps-bm-lang" aria-label="Page target language"></select>
        <div class="bm-chips" id="ps-bm-chips"></div>
        <div class="bm-actions">
          <button class="bm-btn" id="ps-bm-orig" type="button">${SVG.globe} Show original text</button>
          <button class="bm-btn" id="ps-bm-settings" type="button">${SVG.gear} Settings &amp; shortcuts</button>
          <button class="bm-btn" id="ps-bm-hide" type="button">${SVG.eyeOff} Hide floating ball</button>
        </div>
      </div>

      <div class="ps-toast hidden" id="ps-toast"></div>
    `;
    shadow.appendChild(root);

    ui = {
      root,
      selIcon: root.querySelector('#ps-sel-icon'),
      card: root.querySelector('#ps-sel-card'),
      srcBadge: root.querySelector('#ps-src-badge'),
      cardLang: root.querySelector('#ps-card-lang'),
      cardPin: root.querySelector('#ps-card-pin'),
      cardClose: root.querySelector('#ps-card-close'),
      cardSrc: root.querySelector('#ps-card-src'),
      cardDst: root.querySelector('#ps-card-dst'),
      cardReplace: root.querySelector('#ps-card-replace'),
      cardCopy: root.querySelector('#ps-card-copy'),
      hoverTip: root.querySelector('#ps-hover-tip'),
      ballWrap: root.querySelector('#ps-ball-wrap'),
      ball: root.querySelector('#ps-ball'),
      ballBadge: root.querySelector('#ps-ball-badge'),
      ballArc: root.querySelector('#ps-ball-arc'),
      ballMenu: root.querySelector('#ps-ball-menu'),
      bmClose: root.querySelector('#ps-bm-close'),
      bmLang: root.querySelector('#ps-bm-lang'),
      bmChips: root.querySelector('#ps-bm-chips'),
      bmOrig: root.querySelector('#ps-bm-orig'),
      bmSettings: root.querySelector('#ps-bm-settings'),
      bmHide: root.querySelector('#ps-bm-hide'),
      toast: root.querySelector('#ps-toast')
    };

    ui.cardLang.innerHTML = buildLangOptions(settings.targetLang);
    ui.bmLang.innerHTML = buildAllLangOptions(settings.targetLang);
    const QUICK_CHIPS = ['fr', 'es', 'de', 'it', 'pt', 'ja', 'zh-CN', 'ar', 'ru'];
    ui.bmChips.innerHTML = QUICK_CHIPS.map((code) =>
      `<button class="bm-chip" data-lang="${code}" type="button">${escapeHtml(code.split('-')[0].toUpperCase())}</button>`
    ).join('');
    ui.bmChips.addEventListener('click', (e) => {
      const btn = e.target.closest('.bm-chip');
      if (!btn) return;
      e.stopPropagation();
      setBallLanguage(btn.getAttribute('data-lang'));
    });
    ui.selIcon.title = `Translate selection with Page Switcher (${shortcutFor('translate-selection', 'Alt+Shift+S')})`;

    // Card events
    ui.cardClose.addEventListener('click', (e) => { e.stopPropagation(); hideSelectionCard(); });
    ui.cardPin.addEventListener('click', (e) => {
      e.stopPropagation();
      cardPinned = !cardPinned;
      ui.cardPin.style.background = cardPinned ? 'rgba(99,102,241,.2)' : '';
      ui.cardPin.style.color = cardPinned ? '#4f46e5' : '';
    });
    ui.cardLang.addEventListener('change', (e) => {
      e.stopPropagation();
      const newLang = ui.cardLang.value;
      sendBg({ type: 'SET_SETTINGS', patch: { targetLang: newLang } });
      settings.targetLang = newLang;
      if (cardState.text) translateCardText(cardState.text, cardState.lang || settings.sourceLang, newLang);
    });
    ui.cardCopy.addEventListener('click', async (e) => {
      e.stopPropagation();
      const txt = cardState.translation || '';
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
      } catch (_) {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.cssText = 'position:fixed;opacity:0;';
        shadow.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (__) { /* ignore */ }
        ta.remove();
      }
      const label = ui.cardCopy.querySelector('span');
      if (label) { label.textContent = 'Copied!'; setTimeout(() => { if (label.isConnected) label.textContent = 'Copy'; }, 1200); }
    });
    ui.cardReplace.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = cardState.editable;
      const tr = cardState.translation;
      if (!r || !tr) return;
      try {
        r.el.focus();
        r.el.setRangeText(tr, r.start, r.end, 'end');
        r.el.dispatchEvent(new Event('input', { bubbles: true }));
        if (r.el.isContentEditable) {
          // execCommand fallback for rich editors
        }
        hideSelectionCard();
      } catch (_) { /* ignore */ }
    });
    ui.cardSrc.addEventListener('click', (e) => {
      e.stopPropagation();
      ui.cardSrc.classList.toggle('expanded');
      ui.cardSrc.classList.toggle('collapsed');
    });
    ui.card.addEventListener('mousedown', (e) => e.stopPropagation());
    ui.card.addEventListener('mouseup', (e) => e.stopPropagation());

    // Mini icon
    ui.selIcon.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    ui.selIcon.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      const info = pendingIconInfo || getSelectionInfo();
      if (info) {
        lastAutoTranslatedKey = info.text.trim() + '@' + Math.round(info.rect.left) + ',' + Math.round(info.rect.top);
        showSelectionCard(info.text, info.rect);
      }
    });

    // Floating ball events
    setupBallEvents();

    // Ball menu events
    ui.bmClose.addEventListener('click', (e) => { e.stopPropagation(); hideBallMenu(); });
    ui.bmLang.addEventListener('change', (e) => { e.stopPropagation(); setBallLanguage(ui.bmLang.value); });
    ui.bmOrig.addEventListener('click', (e) => { e.stopPropagation(); disablePage(); hideBallMenu(); });
    ui.bmSettings.addEventListener('click', (e) => {
      e.stopPropagation(); hideBallMenu();
      sendBg({ type: 'OPEN_OPTIONS' });
    });
    ui.bmHide.addEventListener('click', (e) => {
      e.stopPropagation(); hideBallMenu();
      settings.showFloatingBar = false;
      hideFloatingBall();
      sendBg({ type: 'SET_SETTINGS', patch: { showFloatingBar: false } });
    });
    ui.ballMenu.addEventListener('mousedown', (e) => e.stopPropagation());
    ui.ballMenu.addEventListener('mouseup', (e) => e.stopPropagation());

    // Outside clicks & Esc dismiss card / ball menu
    document.addEventListener('pointerdown', (e) => {
      if (!IS_TOP || !shadow) return;
      if (e.composedPath && e.composedPath().includes(host)) return;
      if (e.target && e.target.nodeType === 1 && e.target.closest && e.target.closest('[data-ps-host]')) return;
      hideBallMenu();
      if (ui.card.classList.contains('hidden')) return;
      if (!cardPinned) hideSelectionCard();
      else {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) hideSelectionCard();
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideSelectionCard();
        hideHoverTip();
        hideBallMenu();
      }
    }, true);
  }

  const BALL_SIZE = 44;
  const BALL_ARC_LEN = 138.23;
  let ballDrag = null;
  let suppressBallClick = false;
  let longPressTimer = null;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function positionBall() {
    if (!ui.ballWrap) return;
    const pos = settings.ballPosition;
    const w = ui.ballWrap.offsetWidth || BALL_SIZE;
    const h = ui.ballWrap.offsetHeight || BALL_SIZE;
    if (pos && typeof pos.rx === 'number' && typeof pos.ry === 'number' &&
        (pos.rx < 0.995 || pos.ry < 0.995)) {
      const left = clamp(pos.rx * Math.max(1, window.innerWidth - w - 6), 6, Math.max(6, window.innerWidth - w - 6));
      const top = clamp(pos.ry * Math.max(1, window.innerHeight - h - 6), 6, Math.max(6, window.innerHeight - h - 6));
      ui.ballWrap.style.left = Math.round(left) + 'px';
      ui.ballWrap.style.top = Math.round(top) + 'px';
      ui.ballWrap.style.right = 'auto';
      ui.ballWrap.style.bottom = 'auto';
    } else {
      ui.ballWrap.style.left = 'auto';
      ui.ballWrap.style.top = 'auto';
      ui.ballWrap.style.right = '18px';
      ui.ballWrap.style.bottom = '18px';
    }
  }

  function saveBallPosition() {
    const rect = ui.ballWrap.getBoundingClientRect();
    const rx = clamp(rect.left / Math.max(1, window.innerWidth - BALL_SIZE - 6), 0, 1);
    const ry = clamp(rect.top / Math.max(1, window.innerHeight - BALL_SIZE - 6), 0, 1);
    settings.ballPosition = { rx, ry };
    sendBg({ type: 'SET_SETTINGS', patch: { ballPosition: { rx, ry } } });
  }

  function showFloatingBall() {
    if (!IS_TOP || settings.showFloatingBar === false || isExcludedSite()) {
      hideFloatingBall();
      return;
    }
    ensureUI();
    positionBall();
    ui.ballWrap.classList.remove('hidden');
    updateBallUI();
  }

  function hideFloatingBall() {
    if (shadow && ui.ballWrap) ui.ballWrap.classList.add('hidden');
    hideBallMenu();
  }

  function updateBallUI() {
    if (!shadow || !ui.ball || !ui.ballWrap) return;
    const tl = currentTargetLang || settings.targetLang || 'fr';
    const code = tl.split('-')[0].toUpperCase().slice(0, 3);
    ui.ballBadge.textContent = code;
    ui.ball.classList.toggle('active', !!pageActive);
    const targetName = LANG_MAP[tl] ? LANG_MAP[tl].name : tl;
    ui.ball.title = pageActive
      ? `Page Switcher: click to show original · Drag to move · Right-click for languages`
      : `Page Switcher: click to translate to ${targetName} instantly · Drag to move · Right-click for languages`;
    ui.ball.setAttribute('aria-label', ui.ball.title);
    ui.ballWrap.classList.toggle('busy', !!(pageActive && doneCount < totalCount));
    if (ui.ballArc) ui.ballArc.style.strokeDashoffset = String(BALL_ARC_LEN * (1 - (totalCount ? doneCount / totalCount : 1)));
    if (ui.bmLang) {
      const desired = ui.bmLang.value || tl;
      setSelectLang(ui.bmLang, desired);
      ui.bmChips.querySelectorAll('.bm-chip').forEach((c) => c.classList.toggle('sel', c.getAttribute('data-lang') === desired));
    }
  }

  function placeBallMenu() {
    const b = ui.ballWrap.getBoundingClientRect();
    const w = ui.ballMenu.offsetWidth || 218;
    const h = ui.ballMenu.offsetHeight || 260;
    const vw = window.innerWidth || 1000;
    const vh = window.innerHeight || 800;
    let left = b.left - w - 10;
    if (left < 8) left = Math.min(vw - w - 8, b.right + 10);
    let top = b.bottom - h;
    if (top < 8) top = 8;
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    ui.ballMenu.style.left = Math.round(left) + 'px';
    ui.ballMenu.style.top = Math.round(top) + 'px';
  }

  function hideBallMenu() {
    if (shadow && ui.ballMenu) ui.ballMenu.classList.add('hidden');
  }

  function toggleBallMenu() {
    if (!ui.ballMenu) return;
    const willOpen = ui.ballMenu.classList.contains('hidden');
    if (willOpen) {
      ui.ballMenu.classList.remove('hidden');
      placeBallMenu();
    } else hideBallMenu();
  }

  function setBallLanguage(lang) {
    if (!lang) return;
    settings.targetLang = lang;
    sendBg({ type: 'SET_SETTINGS', patch: { targetLang: lang } });
    enablePage(lang, true);
    hideBallMenu();
  }

  function onBallClick() {
    if (pageActive) disablePage();
    else enablePage(settings.targetLang || currentTargetLang, true);
  }

  function setupBallEvents() {
    const ball = ui.ball;
    ball.addEventListener('mousedown', (e) => e.stopPropagation());
    ball.addEventListener('mouseup', (e) => e.stopPropagation());
    ball.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      clearTimeout(longPressTimer);
      toggleBallMenu();
    });
    ball.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (suppressBallClick) { suppressBallClick = false; return; }
      onBallClick();
    });

    ball.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const rect = ui.ballWrap.getBoundingClientRect();
      ballDrag = { startX: e.clientX, startY: e.clientY, origLeft: rect.left, origTop: rect.top, moved: false, pointerType: e.pointerType };
      try { ball.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (e.pointerType === 'touch') {
        longPressTimer = setTimeout(() => {
          if (ballDrag && !ballDrag.moved) {
            ballDrag.moved = true;
            suppressBallClick = true;
            toggleBallMenu();
          }
        }, 520);
      }
    });
    ball.addEventListener('pointermove', (e) => {
      if (!ballDrag) return;
      const dx = e.clientX - ballDrag.startX;
      const dy = e.clientY - ballDrag.startY;
      if (!ballDrag.moved && Math.hypot(dx, dy) > 5) {
        ballDrag.moved = true;
        clearTimeout(longPressTimer);
        ui.ball.classList.add('dragging');
        hideBallMenu();
      }
      if (!ballDrag.moved) return;
      const left = clamp(ballDrag.origLeft + dx, 6, Math.max(6, window.innerWidth - BALL_SIZE - 6));
      const top = clamp(ballDrag.origTop + dy, 6, Math.max(6, window.innerHeight - BALL_SIZE - 6));
      ui.ballWrap.style.left = Math.round(left) + 'px';
      ui.ballWrap.style.top = Math.round(top) + 'px';
      ui.ballWrap.style.right = 'auto';
      ui.ballWrap.style.bottom = 'auto';
    });
    const endDrag = (e) => {
      clearTimeout(longPressTimer);
      if (!ballDrag) return;
      const moved = ballDrag.moved;
      ballDrag = null;
      ui.ball.classList.remove('dragging');
      try { ball.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (moved) {
        suppressBallClick = true;
        saveBallPosition();
        setTimeout(() => { suppressBallClick = false; }, 60);
      }
    };
    ball.addEventListener('pointerup', endDrag);
    ball.addEventListener('pointercancel', endDrag);
  }

  window.addEventListener('resize', () => {
    if (shadow && ui.ballWrap && !ui.ballWrap.classList.contains('hidden')) {
      positionBall();
      if (ui.ballMenu && !ui.ballMenu.classList.contains('hidden')) placeBallMenu();
    }
  }, { passive: true });

  function placeNearRect(el, rect, preferAbove = false) {
    const w = el.offsetWidth || 340;
    const h = el.offsetHeight || 120;
    const vw = window.innerWidth || 1000;
    const vh = window.innerHeight || 800;
    let left = rect.left + rect.width / 2 - w / 2;
    if (rect.width < 2) left = rect.left - w / 2;
    left = Math.max(8, Math.min(vw - w - 8, left));

    let top = preferAbove ? rect.top - h - 8 : rect.bottom + 8;
    if (top + h > vh - 8) top = rect.top - h - 8;
    if (top < 8) top = Math.min(vh - h - 8, rect.bottom + 8);
    top = Math.max(8, top);

    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  let toastTimer = null;
  function showToast(text, ms = 2200) {
    if (!IS_TOP) return;
    ensureUI();
    ui.toast.textContent = text;
    ui.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), ms);
  }

  // -------------------------------------------------------------------------
  // Full-page translation
  // -------------------------------------------------------------------------
  let pageActive = false;
  let currentTargetLang = settings.targetLang;
  let pageSourceLang = settings.sourceLang || 'auto';
  let records = new Map(); // Text node -> record
  let placeholderRecords = new Map(); // element -> { orig, applied }
  const langCache = new Map(); // `${tl}|${core}` -> translated string
  let runToken = 0;
  let observer = null;
  let mutationTimer = null;
  let dynamicNodes = new Set();
  let totalCount = 0;
  let doneCount = 0;
  let failedCount = 0;
  let lastProgressPaint = 0;

  function makeRecord(node) {
    const original = node.nodeValue;
    const { leading, core, trailing } = splitWhitespace(original);
    return {
      node,
      original,
      leading,
      core,
      trailing,
      expectedCurrent: original,
      appliedLang: null,
      queued: false
    };
  }

  function updateRecordOriginal(rec, newText) {
    const { leading, core, trailing } = splitWhitespace(newText);
    rec.original = newText;
    rec.leading = leading;
    rec.core = core;
    rec.trailing = trailing;
    rec.expectedCurrent = newText;
  }

  function collectTextNodesIn(rootEl) {
    const out = [];
    if (!rootEl) return out;
    if (rootEl.nodeType === 3) {
      const p = rootEl.parentElement;
      if (p && !hasSkippedAncestor(p)) {
        const v = rootEl.nodeValue;
        if (v && /\S/.test(v) && HAS_LETTERS.test(v)) out.push(rootEl);
      }
      return out;
    }
    if (rootEl.nodeType !== 1) return out;
    if (hasSkippedAncestor(rootEl)) return out;

    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const v = node.nodeValue;
        if (!v || v.length < 2 || !/\S/.test(v) || !HAS_LETTERS.test(v)) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p || isSkippedElement(p)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let n;
    while ((n = walker.nextNode())) {
      if (!hasSkippedAncestor(n.parentNode)) out.push(n);
    }

    // Translate placeholders of text inputs too.
    const inputs = rootEl.querySelectorAll ? rootEl.querySelectorAll('input[placeholder], textarea[placeholder]') : [];
    for (const el of inputs) {
      if (hasSkippedAncestor(el.parentElement)) continue;
      if (!el.placeholder || !HAS_LETTERS.test(el.placeholder)) continue;
      const existing = placeholderRecords.get(el);
      if (existing) {
        if (el.placeholder !== existing.applied && el.placeholder !== existing.orig) existing.orig = el.placeholder;
        placeholderRecords.set(el, existing);
      } else {
        placeholderRecords.set(el, { orig: el.placeholder, applied: el.placeholder, appliedLang: null });
      }
    }
    return out;
  }

  function applyRecordLang(rec, tl) {
    if (!rec.core) return false;
    const cached = langCache.get(tl + '|' + rec.core);
    if (cached) {
      const val = rec.leading + cached + rec.trailing;
      rec.expectedCurrent = val;
      rec.appliedLang = tl;
      if (rec.node.nodeValue !== val) rec.node.nodeValue = val;
      return true;
    }
    return false;
  }

  function applyPlaceholderLang(el, rec, tl) {
    const key = tl + '|' + rec.orig.trim();
    const cached = langCache.get(key);
    if (cached) {
      el.placeholder = cached;
      rec.applied = cached;
      rec.appliedLang = tl;
      return true;
    }
    return false;
  }

  function updateBallProgress(force = false) {
    if (!IS_TOP || !shadow || !ui.ballWrap || ui.ballWrap.classList.contains('hidden')) return;
    const now = performance.now();
    if (!force && now - lastProgressPaint < 90) return;
    lastProgressPaint = now;
    updateBallUI();
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver((mutations) => {
      if (!pageActive) return;
      let sawNode = false;
      for (const m of mutations) {
        if (m.type === 'characterData') {
          const node = m.target;
          const rec = records.get(node);
          if (rec) {
            if (node.nodeValue !== rec.expectedCurrent) {
              // Page script modified this node -> retranslate updated original.
              updateRecordOriginal(rec, node.nodeValue);
              rec.appliedLang = null;
              dynamicNodes.add(node);
              sawNode = true;
            }
          } else if (node.parentElement && !hasSkippedAncestor(node.parentElement)) {
            const v = node.nodeValue;
            if (v && /\S/.test(v) && HAS_LETTERS.test(v)) {
              const nr = makeRecord(node);
              records.set(node, nr);
              dynamicNodes.add(nr.node);
              sawNode = true;
            }
          }
        } else if (m.type === 'childList') {
          for (const added of m.addedNodes) {
            if (added.nodeType !== 1 && added.nodeType !== 3) continue;
            if (added.nodeType === 1 && (added.hasAttribute('data-ps-host') || isSkippedElement(added))) continue;
            if (added.nodeType === 1 && hasSkippedAncestor(added)) continue;
            const nodes = collectTextNodesIn(added);
            for (const n of nodes) {
              if (!records.has(n)) {
                records.set(n, makeRecord(n));
              } else {
                const r = records.get(n);
                if (r.node.nodeValue !== r.expectedCurrent) {
                  updateRecordOriginal(r, n.nodeValue);
                  r.appliedLang = null;
                } else continue;
              }
              dynamicNodes.add(n);
            }
            sawNode = sawNode || nodes.length > 0;
          }
        }
      }
      if (sawNode) {
        clearTimeout(mutationTimer);
        mutationTimer = setTimeout(flushDynamicNodes, 90);
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  async function flushDynamicNodes() {
    if (!pageActive || dynamicNodes.size === 0) return;
    const nodes = Array.from(dynamicNodes);
    dynamicNodes.clear();
    const tl = currentTargetLang;
    const token = runToken;
    const items = [];
    for (const node of nodes) {
      if (!node.isConnected) continue;
      const rec = records.get(node);
      if (!rec || rec.appliedLang === tl || !rec.core) continue;
      if (applyRecordLang(rec, tl)) continue;
      items.push(rec);
    }
    await translateRecordsGroup(items, tl, token);
  }

  async function translateRecordsGroup(recs, tl, token) {
    if (!recs.length || token !== runToken) return;
    const toFetch = recs.filter((r) => r.core);
    for (let i = 0; i < toFetch.length; i += 140) {
      if (token !== runToken || !pageActive) return;
      // Smooth scrolling: don't hammer CPU/DOM mid-scroll, keep network flowing though.
      const slice = toFetch.slice(i, i + 140);
      const texts = slice.map((r) => r.core);
      const res = await requestTranslation(texts, pageSourceLang, tl);
      if (token !== runToken) return;

      if (res && res.ok) {
        if (pageSourceLang === 'auto' && res.detectedLang) pageSourceLang = res.detectedLang;
        for (let j = 0; j < slice.length; j++) {
          const rec = slice[j];
          const tr = res.translations[j];
          if (typeof tr === 'string' && tr.trim()) {
            langCache.set(tl + '|' + rec.core, tr);
            if (rec.node.isConnected && pageActive && currentTargetLang === tl) {
              // Apply only if user didn't switch back or edit meanwhile.
              if (rec.node.nodeValue === rec.expectedCurrent || rec.node.nodeValue === rec.original || rec.appliedLang !== null) {
                const val = rec.leading + tr + rec.trailing;
                rec.expectedCurrent = val;
                rec.appliedLang = tl;
                rec.node.nodeValue = val;
              }
            }
          } else {
            failedCount++;
          }
        }
      } else {
        failedCount += slice.length;
      }
      doneCount += slice.length;
      updateBallProgress();
    }
  }

  async function translatePlaceholders(tl, token) {
    const missing = [];
    for (const [el, rec] of placeholderRecords) {
      if (!el.isConnected) continue;
      if (rec.appliedLang !== tl) {
        if (!applyPlaceholderLang(el, rec, tl)) missing.push([el, rec]);
      }
    }
    for (let i = 0; i < missing.length; i += 30) {
      if (token !== runToken || !pageActive) return;
      const batch = missing.slice(i, i + 30);
      const res = await requestTranslation(batch.map((b) => b[1].orig.trim()), pageSourceLang, tl);
      if (token !== runToken || !pageActive || !res || !res.ok) continue;
      batch.forEach(([el, rec], j) => {
        const tr = res.translations[j];
        if (tr && el.isConnected) {
          langCache.set(tl + '|' + rec.orig.trim(), tr);
          el.placeholder = tr;
          rec.applied = tr;
          rec.appliedLang = tl;
        }
      });
    }
  }

  async function enablePage(targetLang, manual = false) {
    const tl = targetLang || currentTargetLang || settings.targetLang;
    if (isExcludedSite() && !manual) {
      showToast('Page Switcher is disabled on this site (excluded in settings)');
      return { ok: false, excluded: true };
    }

    const token = ++runToken;
    const wasActive = pageActive;
    pageActive = true;
    currentTargetLang = tl;
    doneCount = 0;
    failedCount = 0;
    totalCount = 0;
    settings.targetLang = tl;

    showFloatingBall();

    // Gather all connected text nodes, refreshing nodes not yet tracked.
    const freshNodes = document.body ? collectTextNodesIn(document.body) : [];
    for (const n of freshNodes) {
      if (!records.has(n)) records.set(n, makeRecord(n));
      else {
        const r = records.get(n);
        if (n.nodeValue !== r.expectedCurrent) updateRecordOriginal(r, n.nodeValue);
      }
    }

    const viewportMissing = [];
    const otherMissing = [];
    const allTracked = Array.from(records.values()).filter((r) => r.core);
    for (const rec of allTracked) {
      if (!rec.node.isConnected) { records.delete(rec.node); continue; }
      if (applyRecordLang(rec, tl)) doneCount++;
      else { rec.queued = true; viewportMissing.push(rec); }
    }
    totalCount = doneCount + viewportMissing.length;

    // Prioritize currently visible text using a single batched read pass.
    if (viewportMissing.length > 60) {
      const vh = window.innerHeight || 800;
      const readLimit = Math.min(viewportMissing.length, 2500);
      const inView = [];
      const offscreen = [];
      for (let i = 0; i < readLimit; i++) {
        const rec = viewportMissing[i];
        let rect = null;
        try { rect = rec.node.parentElement && rec.node.parentElement.getBoundingClientRect(); } catch (_) { /* ignore */ }
        if (rect && rect.bottom > -120 && rect.top < vh + 120) inView.push(rec);
        else offscreen.push(rec);
      }
      for (let i = readLimit; i < viewportMissing.length; i++) offscreen.push(viewportMissing[i]);
      viewportMissing = inView;
      otherMissing = offscreen;
    }

    updateBallProgress(true);
    sendBg({ type: 'BADGE_UPDATE', active: true, targetLang: tl });
    startObserver();

    // Translate viewport immediately, then stream the rest of the page.
    const runAll = (async () => {
      await Promise.all([
        translateRecordsGroup(viewportMissing, tl, token),
        translatePlaceholders(tl, token)
      ]);
      // Stream background chunks with small yields so UI stays buttery smooth.
      const chunkSize = 180;
      for (let i = 0; i < otherMissing.length; i += chunkSize) {
        if (token !== runToken || !pageActive) return;
        while (token === runToken && Date.now() - lastScrollAt < 110) {
          await new Promise((r) => setTimeout(r, 60));
        }
        const part = otherMissing.slice(i, i + chunkSize);
        await translateRecordsGroup(part, tl, token);
      }
      if (token === runToken) updateBallProgress(true);
    })();

    if (wasActive) { /* keep loop running */ }
    return { ok: true, active: true, targetLang: currentTargetLang };
  }

  function disablePage() {
    runToken++;
    pageActive = false;
    clearTimeout(mutationTimer);
    dynamicNodes.clear();
    if (observer) { observer.disconnect(); observer = null; }

    for (const [node, rec] of records) {
      try {
        if (node.isConnected && node.nodeValue !== rec.original) node.nodeValue = rec.original;
      } catch (_) { /* ignore */ }
    }
    records.clear();

    for (const [el, rec] of placeholderRecords) {
      try { if (el.isConnected && el.placeholder !== rec.orig) el.placeholder = rec.orig; } catch (_) { /* ignore */ }
    }
    placeholderRecords.clear();

    updateBallProgress(true);
    sendBg({ type: 'BADGE_UPDATE', active: false });
    return { ok: true, active: false };
  }

  let lastScrollAt = 0;
  window.addEventListener('scroll', () => { lastScrollAt = Date.now(); }, { passive: true, capture: true });

  // Periodic cleanup of detached nodes so SPAs never leak memory.
  setInterval(() => {
    if (records.size < 15000) return;
    for (const [node, rec] of records) {
      if (!node.isConnected || records.get(node) !== rec) records.delete(node);
    }
  }, 20000);

  // -------------------------------------------------------------------------
  // Selection translation card
  // -------------------------------------------------------------------------
  let cardPinned = false;
  let pendingIconInfo = null;
  let cardState = { text: '', translation: '', lang: null, editable: null };
  let selDebounceTimer = null;
  let lastAutoTranslatedKey = '';

  function getSelectionInfo() {
    // Inputs / textareas
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
      const type = (ae.type || '').toLowerCase();
      if (type === 'text' || type === 'search' || type === 'url' || ae.tagName === 'TEXTAREA') {
        const s = ae.selectionStart, e = ae.selectionEnd;
        if (typeof s === 'number' && e > s) {
          const text = ae.value.slice(s, e);
          const rect = ae.getBoundingClientRect();
          if (text.trim()) return { text, rect, editable: { el: ae, start: s, end: e } };
        }
      }
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const text = sel.toString();
    if (!text || !text.trim()) return null;
    let range;
    try { range = sel.getRangeAt(0).cloneRange(); } catch (_) { return null; }
    let rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      const rects = range.getClientRects();
      if (rects && rects.length) rect = rects[0];
    }
    if (!rect) return null;
    // Avoid selecting content inside our own shadow host.
    const container = range.commonAncestorContainer;
    const el = container.nodeType === 1 ? container : container.parentElement;
    if (el && el.closest && el.closest('[data-ps-host]')) return null;
    return { text, rect, editable: null };
  }

  function hideSelectionCard() {
    if (shadow && ui.card) ui.card.classList.add('hidden');
    if (shadow && ui.selIcon) ui.selIcon.classList.add('hidden');
  }

  async function translateCardText(text, sl, tl) {
    ensureUI();
    const clean = text.trim().replace(/\s+/g, ' ');
    const cacheId = sl + '|' + tl + '|' + clean;
    const reqId = Symbol('req');
    cardState.reqId = reqId;

    ui.srcBadge.textContent = sl === 'auto' ? 'Auto' : shortCode(sl);
    ui.cardDst.dir = isRtl(tl) ? 'rtl' : 'ltr';
    setSelectLang(ui.cardLang, tl);

    ui.cardDst.innerHTML = `<span class="spinner"></span>Translating…`;
    ui.cardDst.classList.remove('err-text');
    ui.cardLang.disabled = false;

    const res = await requestTranslation([clean], sl, tl);
    if (cardState.reqId !== reqId) return; // superseded

    if (res && res.ok && res.translations && res.translations[0]) {
      cardState.translation = res.translations[0];
      if (sl === 'auto' && res.detectedLang) {
        cardState.lang = res.detectedLang;
        ui.srcBadge.textContent = shortCode(res.detectedLang);
      }
      ui.cardDst.textContent = cardState.translation;
      if (cardState.editable) ui.cardReplace.classList.remove('hidden');
    } else {
      ui.cardDst.textContent = (res && res.error) || 'Could not reach translation service. Check your connection and try again.';
      ui.cardDst.classList.add('err-text');
    }
  }

  function showSelectionCard(text, rect, focusTarget = false) {
    if (!IS_TOP) return;
    ensureUI();
    const clean = String(text || '').trim();
    if (!clean) return;

    cardState = { text: clean, translation: '', lang: null, editable: cardState.editable || null };
    // Re-read editable info from activeElement if matching
    const info = getSelectionInfo();
    if (info && info.text.trim() === clean) {
      cardState.editable = info.editable;
      rect = info.rect || rect;
    } else {
      cardState.editable = null;
    }
    ui.cardReplace.classList.toggle('hidden', !cardState.editable);

    ui.cardSrc.textContent = clean;
    ui.cardSrc.classList.toggle('collapsed', clean.length > 90);
    ui.cardSrc.classList.toggle('expanded', clean.length <= 90);

    ui.selIcon.classList.add('hidden');
    ui.card.classList.remove('hidden');

    if (rect) {
      placeNearRect(ui.card, rect);
      // Re-place once content settles (size may grow).
      requestAnimationFrame(() => { if (!ui.card.classList.contains('hidden') && rect) placeNearRect(ui.card, rect); });
    }

    // Detect source language locally for instant badge feedback when non-auto
    translateCardText(clean, settings.sourceLang || 'auto', settings.targetLang || currentTargetLang);
  }

  // Selection change handling (top window only).
  if (IS_TOP) {
    document.addEventListener('selectionchange', () => {
      clearTimeout(selDebounceTimer);
      selDebounceTimer = setTimeout(() => {
        const info = getSelectionInfo();
        if (!info || info.text.length < 2 || !HAS_LETTERS.test(info.text)) {
          if (shadow && ui.selIcon) ui.selIcon.classList.add('hidden');
          return;
        }
        // Ignore while typing inside inputs for auto mode
        const inInput = info.editable && info.editable.el && info.editable.el.tagName === 'INPUT';
        if (settings.selectionMode === 'hotkey' || inInput) return;
        if (isExcludedSite()) return;

        // Don't re-trigger for the exact selection that was just closed/auto-translated.
        const key = info.text.trim() + '@' + Math.round(info.rect.left) + ',' + Math.round(info.rect.top);
        if (key === lastAutoTranslatedKey) return;

        if (settings.selectionMode === 'icon' || info.text.length > 1500) {
          if (shadow && ui.card && !ui.card.classList.contains('hidden')) return;
          ensureUI();
          pendingIconInfo = info;
          ui.selIcon.classList.remove('hidden');
          const r = info.rect;
          const vw = window.innerWidth || 1000;
          const left = Math.min(vw - 38, Math.max(8, r.right + 6));
          const top = Math.max(8, Math.min((window.innerHeight || 800) - 38, r.bottom + 4));
          ui.selIcon.style.left = left + 'px';
          ui.selIcon.style.top = top + 'px';
        } else if (settings.selectionMode === 'auto') {
          lastAutoTranslatedKey = key;
          showSelectionCard(info.text, info.rect);
        }
      }, 210);
    });
  }

  // -------------------------------------------------------------------------
  // Hover translation (Alt key or pinned hover mode via Alt+H)
  // -------------------------------------------------------------------------
  const hoverCache = new Map();
  let hoverModePinned = false;
  const pressedMods = new Set();
  const keysDown = new Set();
  let hoverDebounce = null;
  let lastHoverText = '';
  let lastMouse = { x: 0, y: 0 };
  let hoverReqToken = 0;

  function configuredHoverKey() {
    const k = settings.hoverKey || 'alt';
    if (k === 'alt') return 'Alt';
    if (k === 'ctrl') return 'Control';
    if (k === 'shift') return 'Shift';
    return null;
  }

  function isHoverActive() {
    if (hoverModePinned) return true;
    const hk = configuredHoverKey();
    return !!hk && pressedMods.has(hk) && keysDown.size <= 1;
  }

  function findHoverText(target) {
    let el = target && target.nodeType === 1 ? target : (target && target.parentElement);
    if (!el || hasSkippedAncestor(el)) return '';
    const candidates = el.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, button, a, label, summary, figcaption, dt, dd, span, div');
    if (!candidates) return '';
    let text = (candidates.innerText || candidates.textContent || '').trim().replace(/\s+/g, ' ');
    if (!text) return '';
    if (text.length > 320) {
      // Try to isolate a sentence near cursor selection or truncate cleanly.
      text = text.slice(0, 320).replace(/\s+\S*$/, '');
    }
    return text.length >= 2 ? text : '';
  }

  function hideHoverTip() {
    if (shadow && ui.hoverTip) ui.hoverTip.classList.add('hidden');
    lastHoverText = '';
  }

  function positionHoverTip(x, y) {
    const tip = ui.hoverTip;
    const w = tip.offsetWidth || 200;
    const h = tip.offsetHeight || 50;
    const vw = window.innerWidth || 1000;
    const vh = window.innerHeight || 800;
    let left = x + 16;
    if (left + w > vw - 10) left = Math.max(8, x - w - 14);
    let top = y + 20;
    if (top + h > vh - 10) top = Math.max(8, y - h - 14);
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }

  async function updateHoverTranslation(text) {
    if (!text || !isHoverActive()) return hideHoverTip();
    ensureUI();
    const tl = settings.targetLang || 'fr';
    const sl = settings.sourceLang || 'auto';
    const token = ++hoverReqToken;

    const ck = sl + '|' + tl + '|' + text;
    const cached = hoverCache.get(ck);
    ui.hoverTip.dir = isRtl(tl) ? 'rtl' : 'ltr';
    if (cached) {
      ui.hoverTip.innerHTML = `<span class="ht-meta">${escapeHtml(shortCode(sl === 'auto' ? 'auto' : sl))} → ${escapeHtml(shortCode(tl))}</span>`;
      const span = document.createElement('span');
      span.textContent = cached;
      ui.hoverTip.appendChild(span);
      ui.hoverTip.classList.remove('hidden');
      positionHoverTip(lastMouse.x, lastMouse.y);
      return;
    }

    ui.hoverTip.innerHTML = `<span class="ht-meta">${escapeHtml(shortCode(tl))}</span><span class="spinner"></span>`;
    ui.hoverTip.classList.remove('hidden');
    positionHoverTip(lastMouse.x, lastMouse.y);

    const res = await requestTranslation([text], sl, tl);
    if (token !== hoverReqToken || !isHoverActive()) return;
    if (res && res.ok && res.translations && res.translations[0]) {
      const tr = res.translations[0];
      hoverCache.set(ck, tr);
      const det = (sl === 'auto' && res.detectedLang) ? res.detectedLang : sl;
      ui.hoverTip.dir = isRtl(tl) ? 'rtl' : 'ltr';
      ui.hoverTip.innerHTML = `<span class="ht-meta">${escapeHtml(shortCode(det || 'auto'))} → ${escapeHtml(shortCode(tl))}</span>`;
      const span = document.createElement('span');
      span.textContent = tr;
      ui.hoverTip.appendChild(span);
      positionHoverTip(lastMouse.x, lastMouse.y);
    }
  }

  if (IS_TOP) {
    window.addEventListener('keydown', (e) => {
      keysDown.add(e.key);
      if (e.key === 'Alt' || e.key === 'Control' || e.key === 'Shift') {
        pressedMods.add(e.key);
      }
      // Ignore modifier shortcuts (Alt+letter, Ctrl+letter)
      if (e.altKey || e.ctrlKey) {
        if (e.key !== 'Alt' && e.key !== 'Control') {
          setTimeout(() => { hideHoverTip(); }, 0);
        }
      }
    }, true);

    window.addEventListener('keyup', (e) => {
      keysDown.delete(e.key);
      if (e.key === 'Alt' || e.key === 'Control' || e.key === 'Shift') pressedMods.delete(e.key);
      if (!isHoverActive()) hideHoverTip();
    }, true);

    window.addEventListener('blur', () => {
      keysDown.clear();
      pressedMods.clear();
      if (!hoverModePinned) hideHoverTip();
    });

    document.addEventListener('mousemove', (e) => {
      lastMouse.x = e.clientX; lastMouse.y = e.clientY;
      if (isExcludedSite()) { if (shadow && ui.hoverTip && !ui.hoverTip.classList.contains('hidden')) hideHoverTip(); return; }

      // Shift + hover over translated page -> show original text instantly (zero network).
      if (e.shiftKey && pageActive) {
        let el = e.target && e.target.nodeType === 1 ? e.target : null;
        let found = null;
        while (el && el !== document.body) {
          for (const child of el.childNodes) {
            if (child.nodeType === 3 && records.has(child)) { found = records.get(child); break; }
          }
          if (found) break;
          el = el.parentElement;
        }
        if (found) {
          ensureUI();
          ui.hoverTip.dir = 'ltr';
          ui.hoverTip.innerHTML = '<span class="ht-meta">Original text</span>';
          const s = document.createElement('span');
          s.textContent = found.original.trim();
          ui.hoverTip.appendChild(s);
          ui.hoverTip.classList.remove('hidden');
          positionHoverTip(e.clientX, e.clientY);
          return;
        }
      }

      if (!isHoverActive()) { if (shadow && ui.hoverTip && !ui.hoverTip.classList.contains('hidden')) hideHoverTip(); return; }

      const text = findHoverText(e.target);
      if (!text) return;
      if (text === lastHoverText) return;
      lastHoverText = text;
      clearTimeout(hoverDebounce);
      hoverDebounce = setTimeout(() => updateHoverTranslation(text), hoverCache.has(text) ? 10 : 110);
    }, { passive: true });

    document.addEventListener('mouseleave', () => { if (!hoverModePinned) hideHoverTip(); }, { passive: true });
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;

    switch (msg.type) {
      case 'PING':
        sendResponse({ ok: true });
        return false;

      case 'GET_PAGE_STATE':
        sendResponse({
          ok: true,
          active: pageActive,
          targetLang: currentTargetLang,
          sourceLang: pageSourceLang,
          total: totalCount,
          done: doneCount,
          progress: totalCount ? Math.round((doneCount / totalCount) * 100) : 100,
          hoverMode: hoverModePinned,
          ballVisible: !!(shadow && ui.ballWrap && !ui.ballWrap.classList.contains('hidden')),
          excluded: isExcludedSite()
        });
        return false;

      case 'CMD_SET_PAGE': {
        const manual = true;
        const p = msg.enabled ? enablePage(msg.targetLang, manual) : Promise.resolve(disablePage());
        p.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
        return true;
      }

      case 'CMD_TOGGLE_PAGE': {
        const p = pageActive && (!msg.targetLang || msg.targetLang === currentTargetLang)
          ? Promise.resolve(disablePage())
          : enablePage(msg.targetLang || settings.targetLang, true);
        p.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
        return true;
      }

      case 'CMD_SET_LANGUAGE': {
        const tl = msg.targetLang || settings.targetLang;
        settings.targetLang = tl;
        const p = pageActive ? enablePage(tl, true) : Promise.resolve({ ok: true, active: false, targetLang: tl });
        p.then(sendResponse);
        return true;
      }

      case 'CMD_TRANSLATE_SELECTION': {
        if (!IS_TOP) { sendResponse({ ok: true, ignored: true }); return false; }
        let text = msg.text && String(msg.text).trim() ? msg.text : '';
        let rect = null;
        if (!text) {
          const info = getSelectionInfo();
          if (info) { text = info.text; rect = info.rect; }
        } else {
          const info = getSelectionInfo();
          if (info) rect = info.rect;
          if (!rect) rect = { left: window.innerWidth / 2 - 120, top: window.innerHeight / 2 - 60, width: 240, height: 30, right: window.innerWidth / 2 + 120, bottom: window.innerHeight / 2 };
        }
        if (!text || !text.trim()) {
          showToast(`Select some text on the page first, then press ${shortcutFor('translate-selection', 'Alt+Shift+S')}`);
          sendResponse({ ok: false, error: 'No text selected' });
          return false;
        }
        const sel = window.getSelection();
        if (sel && sel.toString().trim() === text.trim()) lastAutoTranslatedKey = text.trim() + '@' + Math.round(rect.left) + ',' + Math.round(rect.top);
        showSelectionCard(text, rect, true);
        sendResponse({ ok: true });
        return false;
      }

      case 'CMD_TOGGLE_HOVER_MODE': {
        if (!IS_TOP) { sendResponse({ ok: true, ignored: true }); return false; }
        hoverModePinned = !hoverModePinned;
        if (!hoverModePinned) hideHoverTip();
        showToast(hoverModePinned
          ? `Hover mode ON — move your mouse over any text to translate (${shortcutFor('toggle-hover', 'Alt+Shift+H')} to exit)`
          : 'Hover mode OFF');
        sendResponse({ ok: true, hoverMode: hoverModePinned });
        return false;
      }

      case 'SETTINGS_CHANGED': {
        settings = { ...settings, ...(msg.settings || {}) };
        if (shadow && ui.cardLang) setSelectLang(ui.cardLang, settings.targetLang);
        if (settings.showFloatingBar === false) hideFloatingBall();
        else showFloatingBall();
        if (settings.ballPosition) positionBall();
        updateBallUI();
        sendResponse({ ok: true });
        return false;
      }

      case 'TOGGLE_HOVER_MODE_FORCE': {
        if (IS_TOP) hoverModePinned = !!msg.enabled;
        sendResponse({ ok: true, hoverMode: hoverModePinned });
        return false;
      }

      default:
        return false;
    }
  });

  // Initial settings sync from service worker (covers cases where storage.local was changed).
  sendBg({ type: 'GET_SETTINGS' }).then((res) => {
    if (res && res.ok && res.settings) {
      settings = { ...settings, ...res.settings };
      currentTargetLang = settings.targetLang || currentTargetLang;
      pageSourceLang = settings.sourceLang || 'auto';
    }
    showFloatingBall();
  }).catch(() => showFloatingBall());
})();
