/* Page Switcher — background translation engine.
 * Handles batching, multi-provider fallback, caching, language detection,
 * context menus, keyboard commands and tab messaging.
 */
'use strict';

// In Firefox MV3, background.scripts loads shared/languages.js into the event page before this file.
// In Chrome/Edge MV3, background.scripts is ignored, so load it via importScripts in the service worker.
if (typeof self.PS_SHARED === 'undefined' && typeof importScripts === 'function') {
  importScripts(chrome.runtime.getURL('src/shared/languages.js'));
}

const { DEFAULTS, lookupQuickDict, baseLang, callApi } = self.PS_SHARED;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
let settings = { ...DEFAULTS };
const SETTINGS_KEY = 'ps_settings';

const readyPromise = (async () => {
  try {
    const data = await chrome.storage.local.get([SETTINGS_KEY, 'ps_cache_v1']);
    if (data[SETTINGS_KEY] && typeof data[SETTINGS_KEY] === 'object') {
      settings = { ...DEFAULTS, ...data[SETTINGS_KEY] };
    }
    if (Array.isArray(data.ps_cache_v1)) {
      for (const entry of data.ps_cache_v1) {
        if (Array.isArray(entry) && entry.length === 2) memCache.set(entry[0], entry[1]);
      }
    }
  } catch (e) {
    // Storage unavailable (rare) — defaults + memory cache still work.
  }
  await setupContextMenus();
})();

// ---------------------------------------------------------------------------
// Caching (fast in-memory LRU + bounded persistent cache)
// ---------------------------------------------------------------------------
const MEM_CACHE_MAX = 40000;
const PERSIST_CACHE_MAX = 6000;
const memCache = new Map();
const inflight = new Map();
let cacheDirty = false;
let flushTimer = null;

function cacheKey(sl, tl, text) {
  return sl + '|' + tl + '|' + text;
}

function cacheSet(key, value) {
  if (!value || typeof value !== 'string') return;
  if (memCache.has(key)) memCache.delete(key);
  memCache.set(key, value);
  if (memCache.size > MEM_CACHE_MAX) {
    const oldest = memCache.keys().next().value;
    memCache.delete(oldest);
  }
  cacheDirty = true;
  scheduleCacheFlush();
}

function scheduleCacheFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flushCache, 3500);
}

async function flushCache() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!cacheDirty) return;
  cacheDirty = false;
  try {
    const entries = Array.from(memCache.entries()).slice(-PERSIST_CACHE_MAX);
    await chrome.storage.local.set({ ps_cache_v1: entries });
  } catch (_) { /* ignore */ }
}

chrome.runtime.onSuspend.addListener(() => {
  if (cacheDirty) {
    chrome.storage.local.set({ ps_cache_v1: Array.from(memCache.entries()).slice(-PERSIST_CACHE_MAX) });
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const HAS_LETTERS = /[\p{L}]/u;

function cleanSegment(t) {
  return String(t).replace(/\s+/g, ' ').trim();
}

function sameLanguage(sl, tl) {
  if (!sl || sl === 'auto' || !tl || tl === 'auto') return false;
  return sl.toLowerCase() === tl.toLowerCase();
}

async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

async function detectLanguage(text) {
  try {
    const result = await callApi(chrome.i18n.detectLanguage, text);
    const best = result && result.languages && result.languages[0];
    return best ? { language: best.language, percentage: best.percentage } : { language: null, percentage: 0 };
  } catch (_) {
    return { language: null, percentage: 0 };
  }
}

// Map Chrome language codes to codes understood by Google / MyMemory.
function normalizeGoogleLang(code) {
  if (!code) return 'auto';
  const map = {
    'zh': 'zh-CN',
    'zh-Hans': 'zh-CN',
    'zh-Hant': 'zh-TW',
    'nb': 'no',
    'nn': 'no',
    'iw': 'he',
    'tl': 'tl'
  };
  return map[code] || code;
}

function normalizeMyMemoryLang(code) {
  if (!code) return 'en';
  const map = { 'no': 'nb-NO', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', 'he': 'he-IL', 'ar': 'ar-SA' };
  return map[code] || code;
}

// ---------------------------------------------------------------------------
// Provider 1: On-device Translator API (zero network when model already present)
// ---------------------------------------------------------------------------
const nativeTranslators = new Map();

async function tryNativeTranslator(texts, sl, tl) {
  try {
    if (typeof self.Translator === 'undefined' || typeof self.Translator.availability !== 'function') return null;
    let concreteSl = normalizeGoogleLang(sl);
    if (sl === 'auto') {
      const sample = texts.slice(0, 10).join(' ').slice(0, 600);
      const det = await detectLanguage(sample);
      if (!det.language) return null;
      concreteSl = normalizeGoogleLang(det.language);
    }
    if (baseLang(concreteSl) === baseLang(tl) && !concreteSl.startsWith('zh')) return null;

    const pairKey = concreteSl + '->' + tl;
    let translator = nativeTranslators.get(pairKey);
    if (!translator) {
      const opts = { sourceLanguage: concreteSl, targetLanguage: normalizeGoogleLang(tl) };
      const avail = await self.Translator.availability(opts);
      if (avail !== 'available') return null;
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('native timeout')), 1500));
      translator = await Promise.race([self.Translator.create(opts), timeout]);
      nativeTranslators.set(pairKey, translator);
    }
    const out = await Promise.all(texts.map((t) =>
      Promise.race([
        translator.translate(t),
        new Promise((_, rej) => setTimeout(() => rej(new Error('native slow')), 2500))
      ]).catch(() => null)
    ));
    if (out.every((x) => typeof x === 'string' && x.trim())) {
      return { translations: out, detected: concreteSl, provider: 'on-device' };
    }
    return null; // fall back to network for reliability
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Provider 2: Google Translate HTTP batching (newline-delimited, recursive bisect)
// ---------------------------------------------------------------------------
function extractDetected(data, fallback) {
  if (Array.isArray(data)) {
    if (typeof data[2] === 'string' && data[2]) return data[2];
    if (Array.isArray(data[data.length - 1])) {
      const tail = data[data.length - 1];
      if (Array.isArray(tail[0]) && typeof tail[0][0] === 'string') return tail[0][0];
    }
  }
  return fallback === 'auto' ? null : fallback;
}

async function googleRequestOnce(texts, sl, tl, client) {
  const clean = texts.map(cleanSegment);
  const joinedQ = clean.join('\n');
  const params = new URLSearchParams({ client, sl: normalizeGoogleLang(sl), tl: normalizeGoogleLang(tl), dt: 't' });
  const res = await fetch('https://translate.googleapis.com/translate_a/single?' + params.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'q=' + encodeURIComponent(joinedQ),
    signal: AbortSignal.timeout(9000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('Unexpected response');
  return { data, clean };
}

async function googleBatch(texts, sl, tl, client = 'dict-chrome-ex', depth = 0) {
  if (texts.length === 1 && cleanSegment(texts[0]).length > 3800) {
    // Split very long individual strings on a space near the middle.
    const s = cleanSegment(texts[0]);
    const cut = s.lastIndexOf(' ', 3600);
    const pos = cut > 1500 ? cut : 3500;
    const [a, b] = await Promise.all([
      googleBatch([s.slice(0, pos)], sl, tl, client, depth + 1),
      googleBatch([s.slice(pos)], sl, tl, client, depth + 1)
    ]);
    return { translations: [a.translations[0] + ' ' + b.translations[0]], detected: a.detected || b.detected };
  }

  const { data, clean } = await googleRequestOnce(texts, sl, tl, client);
  const joined = data[0].map((seg) => (seg && typeof seg[0] === 'string' ? seg[0] : '')).join('');
  let lines = joined.split(/\r?\n/);
  while (lines.length > texts.length && lines[lines.length - 1].trim() === '') lines.pop();

  if (lines.length !== texts.length) {
    if (texts.length === 1) {
      return { translations: [joined.trim() || clean[0]], detected: extractDetected(data, sl) };
    }
    if (depth > 7) throw new Error('Batch alignment failed');
    const mid = Math.ceil(texts.length / 2);
    const [left, right] = await Promise.all([
      googleBatch(texts.slice(0, mid), sl, tl, client, depth + 1),
      googleBatch(texts.slice(mid), sl, tl, client, depth + 1)
    ]);
    return {
      translations: left.translations.concat(right.translations),
      detected: left.detected || right.detected
    };
  }

  return {
    translations: lines.map((line, i) => line.trim() || clean[i]),
    detected: extractDetected(data, sl)
  };
}

// ---------------------------------------------------------------------------
// Provider 3: MyMemory fallback (single-segment requests, limited concurrency)
// ---------------------------------------------------------------------------
async function myMemoryOne(text, sl, tl) {
  const src = normalizeMyMemoryLang(sl);
  const dst = normalizeMyMemoryLang(tl);
  const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) + '&langpair=' + encodeURIComponent(src + '|' + dst);
  const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw new Error('MyMemory HTTP ' + res.status);
  const data = await res.json();
  const tr = data && data.responseData && data.responseData.translatedText;
  if (data.responseStatus !== 200 || !tr || typeof tr !== 'string') {
    throw new Error('MyMemory status ' + data.responseStatus);
  }
  return tr;
}

async function myMemoryBatch(texts, sl, tl) {
  let concreteSl = sl;
  if (sl === 'auto') {
    const det = await detectLanguage(texts.slice(0, 8).join(' ').slice(0, 400));
    concreteSl = det.language || 'en';
  }
  return mapPool(texts, 4, async (t) => {
    try {
      return await myMemoryOne(cleanSegment(t), concreteSl, tl);
    } catch (_) {
      return null;
    }
  });
}

// Build chunks that keep total size and item count bounded for fast parallelism.
function chunkTexts(texts, maxItems = 24, maxChars = 2600) {
  const chunks = [];
  let cur = [];
  let chars = 0;
  for (const t of texts) {
    const len = t.length;
    if (cur.length && (cur.length >= maxItems || chars + len + 1 > maxChars)) {
      chunks.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(t);
    chars += len + 1;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function fetchUniqueStrings(uniqueTexts, sl, tl) {
  const result = new Array(uniqueTexts.length).fill(null);
  const cleanList = uniqueTexts.map(cleanSegment);

  // Try on-device model first (instant, offline, zero quota). Only when user isn't forcing network.
  const nativeResult = await tryNativeTranslator(cleanList, sl, tl);
  if (nativeResult) {
    return { translations: nativeResult.translations, detected: nativeResult.detected, provider: 'on-device' };
  }

  const chunks = chunkTexts(cleanList);
  const chunkResults = await mapPool(chunks, 6, async (chunk) => {
    // Provider A: Chrome's internal endpoint (fast, generous limits).
    try {
      const r = await googleBatch(chunk, sl, tl, 'dict-chrome-ex');
      return { ok: true, ...r, provider: 'google' };
    } catch (_) { /* try next */ }

    // Provider B: Standard gtx endpoint (works on most networks).
    try {
      const r = await googleBatch(chunk, sl, tl, 'gtx');
      return { ok: true, ...r, provider: 'google' };
    } catch (_) { /* try next */ }

    // Provider C: MyMemory (per-string, last resort).
    const mm = await myMemoryBatch(chunk, sl, tl);
    if (mm.some((x) => x !== null)) {
      return { ok: true, translations: mm.map((x, i) => x || chunk[i]), detected: null, provider: 'mymemory' };
    }
    return { ok: false };
  });

  let offset = 0;
  let detected = null;
  let provider = 'google';
  for (let c = 0; c < chunks.length; c++) {
    const r = chunkResults[c];
    const len = chunks[c].length;
    if (r && r.ok) {
      provider = r.provider;
      if (r.detected && !detected) detected = r.detected;
      for (let i = 0; i < len; i++) {
        result[offset + i] = r.translations[i] || cleanList[offset + i];
      }
    }
    offset += len;
  }
  return { translations: result, detected, provider };
}

async function translateTexts(texts, sourceLang, targetLang) {
  await readyPromise;
  const sl = sourceLang || settings.sourceLang || 'auto';
  const tl = targetLang || settings.targetLang || 'fr';

  if (!Array.isArray(texts) || texts.length === 0) {
    return { translations: [], detectedLang: null, failed: 0, provider: 'none' };
  }
  if (sameLanguage(sl, tl)) {
    return { translations: texts.map((t) => t), detectedLang: sl, failed: 0, provider: 'noop' };
  }

  const out = new Array(texts.length).fill(null);
  const toFetch = new Map(); // clean string -> array of original indices
  let cacheHits = 0;

  for (let i = 0; i < texts.length; i++) {
    const raw = String(texts[i] == null ? '' : texts[i]);
    const trimmed = raw.trim();
    if (!trimmed || !HAS_LETTERS.test(trimmed)) {
      out[i] = raw;
      continue;
    }
    const ck = cacheKey(sl, tl, trimmed);
    const cached = memCache.get(ck);
    if (cached) {
      out[i] = cached;
      cacheHits++;
      continue;
    }
    const dictHit = lookupQuickDict(trimmed, tl, sl);
    if (dictHit) {
      cacheSet(ck, dictHit);
      out[i] = dictHit;
      cacheHits++;
      continue;
    }
    if (!toFetch.has(trimmed)) toFetch.set(trimmed, []);
    toFetch.get(trimmed).push(i);
  }

  let provider = 'cache';
  let detectedLang = null;
  let failed = 0;

  if (toFetch.size > 0) {
    const uniqueStrings = Array.from(toFetch.keys());
    // Only fetch strings not already being fetched by a concurrent request.
    const missing = [];
    const missingIndices = [];
    const waitingOnInflight = [];

    uniqueStrings.forEach((s, idx) => {
      const k = cacheKey(sl, tl, s);
      if (inflight.has(k)) {
        waitingOnInflight.push({ s, promise: inflight.get(k) });
      } else {
        missing.push(s);
        missingIndices.push(idx);
      }
    });

    let fetchResult = { translations: new Array(missing.length).fill(null), detected: null, provider: 'none' };
    let batchPromise = null;

    if (missing.length) {
      const posInMissing = new Map(missing.map((s, idx) => [s, idx]));
      batchPromise = fetchUniqueStrings(missing, sl, tl)
        .then((r) => {
          r.translations.forEach((val, idx) => {
            const s = missing[idx];
            const k = cacheKey(sl, tl, s);
            if (typeof val === 'string' && val.trim()) {
              cacheSet(k, val);
              if (sl === 'auto' && r.detected) cacheSet(cacheKey(r.detected, tl, s), val);
            }
          });
          return r;
        })
        .finally(() => {
          missing.forEach((s) => inflight.delete(cacheKey(sl, tl, s)));
        });
      for (const s of missing) inflight.set(cacheKey(sl, tl, s), batchPromise.then((r) => {
        const idx = posInMissing.get(s);
        return typeof idx === 'number' ? r.translations[idx] : null;
      }).catch(() => null));
    }

    const settledBatch = batchPromise ? await batchPromise : null;
    const settledInflight = await Promise.all(waitingOnInflight.map((w) => w.promise));

    // Merge results
    if (settledBatch) {
      provider = settledBatch.provider || provider;
      detectedLang = settledBatch.detected || null;
      for (let j = 0; j < missing.length; j++) {
        const val = settledBatch.translations[j];
        const indices = toFetch.get(missing[j]) || [];
        for (const origIdx of indices) {
          if (typeof val === 'string' && val.trim()) out[origIdx] = val;
          else failed++;
        }
      }
    }
    waitingOnInflight.forEach((w, j) => {
      const val = settledInflight[j];
      const indices = toFetch.get(w.s) || [];
      for (const origIdx of indices) {
        if (typeof val === 'string' && val.trim()) out[origIdx] = val;
        else failed++;
      }
    });

    // Short-text language guard: if target == detected source with high confidence, keep original
    // (Google sometimes returns identical text anyway; leave as-is.)
  }

  return { translations: out, detectedLang, failed, provider, cacheHits };
}

// ---------------------------------------------------------------------------
// Tab messaging with automatic content-script injection for already-open tabs
// ---------------------------------------------------------------------------
async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    return true;
  } catch (_) {
    try {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ['src/content/content.css'] });
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['src/shared/languages.js', 'src/content/content.js']
      });
      return true;
    } catch (err) {
      return false; // chrome:// pages, Web Store, PDF viewer, etc.
    }
  }
}

async function sendToTab(tabId, message, injectIfNeeded = true) {
  if (!tabId) return { ok: false, error: 'No tab id' };
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    if (injectIfNeeded && (await ensureContentScript(tabId))) {
      try {
        return await chrome.tabs.sendMessage(tabId, message);
      } catch (e2) {
        return { ok: false, error: String(e2 && e2.message || e2) };
      }
    }
    return { ok: false, error: String(err && err.message || err) };
  }
}

async function broadcastSettings(settingsObj) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id && t.url && /^https?:/i.test(t.url)) {
        chrome.tabs.sendMessage(t.id, { type: 'SETTINGS_CHANGED', settings: settingsObj }).catch(() => {});
      }
    }
  } catch (_) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Context menus & commands
// ---------------------------------------------------------------------------
async function setupContextMenus() {
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({ id: 'ps-page', title: 'Page Switcher: Translate / restore page', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'ps-selection', title: 'Page Switcher: Translate selection', contexts: ['selection'] });
  } catch (_) { /* ignore */ }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'ps-page') {
    sendToTab(tab.id, { type: 'CMD_TOGGLE_PAGE' });
  } else if (info.menuItemId === 'ps-selection') {
    sendToTab(tab.id, {
      type: 'CMD_TRANSLATE_SELECTION',
      text: info.selectionText || '',
      targetLang: settings.targetLang,
      sourceLang: settings.sourceLang
    });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  if (command === 'toggle-page') {
    sendToTab(tab.id, { type: 'CMD_TOGGLE_PAGE' });
  } else if (command === 'translate-selection') {
    sendToTab(tab.id, { type: 'CMD_TRANSLATE_SELECTION' });
  } else if (command === 'toggle-hover') {
    sendToTab(tab.id, { type: 'CMD_TOGGLE_HOVER_MODE' });
  }
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// Message router
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  const run = (async () => {
    switch (msg.type) {
      case 'GET_SETTINGS':
        await readyPromise;
        return { ok: true, settings };

      case 'SET_SETTINGS': {
        await readyPromise;
        settings = { ...settings, ...(msg.patch || {}) };
        await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
        if (!msg.silentBroadcast) broadcastSettings(settings);
        return { ok: true, settings };
      }

      case 'TRANSLATE_BATCH': {
        const r = await translateTexts(msg.texts || [], msg.sourceLang, msg.targetLang);
        return { ok: true, ...r };
      }

      case 'DETECT_LANG': {
        const det = await detectLanguage(msg.text || '');
        return { ok: true, ...det };
      }

      case 'TAB_GET_STATE': {
        const res = await sendToTab(msg.tabId, { type: 'GET_PAGE_STATE' }, msg.injectIfNeeded !== false);
        return res && res.ok ? res : { ok: false, error: (res && res.error) || 'Unavailable on this page' };
      }

      case 'TAB_SET_PAGE': {
        const res = await sendToTab(msg.tabId, {
          type: 'CMD_SET_PAGE',
          enabled: !!msg.enabled,
          targetLang: msg.targetLang
        }, true);
        if (res && res.ok) {
          const tl = msg.targetLang || settings.targetLang;
          const text = res.active ? String(tl).replace('-', '').toUpperCase().slice(0, 3) : '';
          chrome.action.setBadgeBackgroundColor({ tabId: msg.tabId, color: '#4f46e5' }).catch(() => {});
          chrome.action.setBadgeText({ tabId: msg.tabId, text }).catch(() => {});
        }
        return res || { ok: false, error: 'No response from page' };
      }

      case 'TAB_SET_LANGUAGE': {
        return await sendToTab(msg.tabId, {
          type: 'CMD_SET_LANGUAGE',
          targetLang: msg.targetLang
        }, true);
      }

      case 'TAB_TRANSLATE_SELECTION': {
        return await sendToTab(msg.tabId, {
          type: 'CMD_TRANSLATE_SELECTION',
          text: msg.text || ''
        }, true);
      }

      case 'TAB_TOGGLE_HOVER': {
        return await sendToTab(msg.tabId, { type: 'CMD_TOGGLE_HOVER_MODE' }, true);
      }

      case 'BADGE_UPDATE': {
        const tabId = sender.tab && sender.tab.id;
        if (tabId) {
          const text = msg.active ? String(msg.targetLang || settings.targetLang).replace('-', '').toUpperCase().slice(0, 3) : '';
          chrome.action.setBadgeBackgroundColor({ tabId, color: '#4f46e5' }).catch(() => {});
          chrome.action.setBadgeText({ tabId, text }).catch(() => {});
        }
        return { ok: true };
      }

      case 'OPEN_OPTIONS': {
        try { await chrome.runtime.openOptionsPage(); } catch (_) { /* ignore */ }
        return { ok: true };
      }

      case 'CLEAR_CACHE': {
        memCache.clear();
        cacheDirty = false;
        await chrome.storage.local.remove('ps_cache_v1');
        return { ok: true };
      }

      case 'CACHE_STATS': {
        return { ok: true, size: memCache.size };
      }

      case 'FLUSH_CACHE': {
        await flushCache();
        return { ok: true };
      }

      default:
        return { ok: false, error: 'Unknown message type: ' + msg.type };
    }
  })();

  run.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
  return true; // keep channel open for async response
});
