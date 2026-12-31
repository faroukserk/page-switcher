/* Page Switcher — options page */
(function () {
  'use strict';

  const { LANGUAGES, DEFAULTS, callApi, getCommandShortcuts } = window.PS_SHARED;
  const $ = (id) => document.getElementById(id);

  let settings = { ...DEFAULTS };

  function sendBg(msg) {
    return callApi(chrome.runtime.sendMessage, msg)
      .then((res) => res || { ok: false })
      .catch(() => ({ ok: false }));
  }

  function savePatch(patch) {
    settings = { ...settings, ...patch };
    sendBg({ type: 'SET_SETTINGS', patch });
  }

  function fillSelect(el, includeAuto, selected) {
    let html = includeAuto ? '<option value="auto">Auto-detect language</option>' : '';
    for (const l of LANGUAGES) {
      html += `<option value="${l.code}">${escapeHtml(l.native)} — ${escapeHtml(l.name)}</option>`;
    }
    el.innerHTML = html;
    el.value = selected;
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function syncThemeUI() {
    document.documentElement.setAttribute('data-theme', settings.theme || 'auto');
    document.querySelectorAll('#theme-group button').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-theme-val') === (settings.theme || 'auto'));
    });
  }

  function syncInputs() {
    fillSelect($('target-lang'), false, settings.targetLang);
    fillSelect($('source-lang'), true, settings.sourceLang || 'auto');
    $('hover-key').value = settings.hoverKey || 'alt';
    $('show-floating-bar').checked = settings.showFloatingBar !== false;
    $('excluded-sites').value = (settings.excludedSites || []).join('\n');
    const mode = settings.selectionMode || 'auto';
    document.querySelectorAll('input[name="selection-mode"]').forEach((r) => { r.checked = r.value === mode; });
    syncThemeUI();
  }

  async function loadShortcuts() {
    const map = await getCommandShortcuts();
    if (map['translate-selection']) $('opt-selection-kbd').textContent = map['translate-selection'];
    const items = [
      ['Toggle page translation / restore original', map['toggle-page'] || 'Alt+Shift+T'],
      ['Translate selected text', map['translate-selection'] || 'Alt+Shift+S'],
      ['Toggle hover-to-translate mode', map['toggle-hover'] || 'Alt+Shift+H']
    ];
    $('shortcuts-list').innerHTML = items.map(([label, key]) =>
      `<div class="sc-row"><span>${escapeHtml(label)}</span><kbd>${escapeHtml(key)}</kbd></div>`
    ).join('') +
    '<div class="sc-row"><span>Preview original text on a translated page (hover)</span><kbd>Shift + Hover</kbd></div>' +
    `<div class="sc-row"><span>Quick translate hovered text</span><kbd>Hold ${escapeHtml((settings.hoverKey || 'alt').toUpperCase())} + Hover</kbd></div>`;
  }

  async function refreshCacheInfo() {
    const r = await sendBg({ type: 'CACHE_STATS' });
    if (r && r.ok) {
      $('cache-info').textContent = `${r.size.toLocaleString()} cached translations ready for zero-delay switching.`;
    }
  }

  async function init() {
    const res = await sendBg({ type: 'GET_SETTINGS' });
    if (res && res.ok && res.settings) settings = { ...DEFAULTS, ...res.settings };
    syncInputs();
    loadShortcuts();
    refreshCacheInfo();

    $('target-lang').addEventListener('change', (e) => savePatch({ targetLang: e.target.value }));
    $('source-lang').addEventListener('change', (e) => savePatch({ sourceLang: e.target.value }));
    $('hover-key').addEventListener('change', (e) => {
      savePatch({ hoverKey: e.target.value });
      loadShortcuts();
    });
    $('show-floating-bar').addEventListener('change', (e) => savePatch({ showFloatingBar: e.target.checked }));

    document.querySelectorAll('input[name="selection-mode"]').forEach((r) => {
      r.addEventListener('change', () => { if (r.checked) savePatch({ selectionMode: r.value }); });
    });

    document.querySelectorAll('#theme-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        savePatch({ theme: btn.getAttribute('data-theme-val') });
        syncThemeUI();
      });
    });

    $('excluded-sites').addEventListener('change', (e) => {
      const list = e.target.value.split(/[\n,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
      savePatch({ excludedSites: list });
      e.target.value = list.join('\n');
    });

    $('customize-shortcuts').addEventListener('click', () => {
      try {
        if (chrome.commands && typeof chrome.commands.openShortcutSettings === 'function') {
          chrome.commands.openShortcutSettings();
        } else {
          chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        }
      } catch (_) { /* ignore */ }
    });

    $('clear-cache').addEventListener('click', async () => {
      const r = await sendBg({ type: 'CLEAR_CACHE' });
      if (r && r.ok) {
        const btn = $('clear-cache');
        btn.textContent = 'Cache cleared';
        setTimeout(() => { btn.textContent = 'Clear translation cache'; }, 1400);
        refreshCacheInfo();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.ps_settings && changes.ps_settings.newValue) {
        settings = { ...DEFAULTS, ...changes.ps_settings.newValue };
        syncInputs();
      }
    });
  }

  init();
})();
