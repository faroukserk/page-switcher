/* Page Switcher — popup controller */
(function () {
  'use strict';

  const { LANGUAGES, LANG_MAP, DEFAULTS, callApi, getCommandShortcuts } = window.PS_SHARED;

  const $ = (id) => document.getElementById(id);
  const els = {
    pageTarget: $('page-target'),
    textSource: $('text-source'),
    textTarget: $('text-target'),
    toggleBtn: $('toggle-page-btn'),
    toggleLabel: $('toggle-page-label'),
    statusText: $('page-status-text'),
    statusDot: $('status-dot'),
    heroCard: $('hero-card'),
    progressTrack: $('progress-track'),
    progressFill: $('progress-fill'),
    hoverModeBtn: $('hover-mode-btn'),
    hoverModeLabel: $('hover-mode-label'),
    pageHint: $('page-hint'),
    selectionMode: $('selection-mode'),
    textInput: $('text-input'),
    textOutput: $('text-output'),
    textDetected: $('text-detected'),
    swapLangs: $('swap-langs'),
    pasteBtn: $('paste-btn'),
    copyBtn: $('copy-btn'),
    showOnPageBtn: $('show-on-page-btn'),
    openOptions: $('open-options'),
    footerOptions: $('footer-options')
  };

  let settings = { ...DEFAULTS };
  let currentTab = null;
  let tabId = null;
  let pageState = { active: false, targetLang: null, total: 0, done: 0, progress: 0, hoverMode: false, excluded: false };
  let statePollTimer = null;
  let optimisticUntil = 0;

  function sendBg(msg) {
    return callApi(chrome.runtime.sendMessage, msg)
      .then((res) => res || { ok: false })
      .catch((err) => ({ ok: false, error: String(err && err.message || err) }));
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme || 'auto');
  }

  function populateSelect(selectEl, includeAuto, selectedCode, compact = false) {
    let html = includeAuto
      ? `<option value="auto" title="Auto-detect language">${compact ? 'Auto-detect' : 'Auto-detect language'}</option>`
      : '';
    for (const l of LANGUAGES) {
      const label = compact ? l.native : `${l.native} — ${l.name}`;
      html += `<option value="${l.code}" title="${escapeHtml(l.name)}">${escapeHtml(label)}</option>`;
    }
    selectEl.innerHTML = html;
    selectEl.value = selectedCode || (includeAuto ? 'auto' : 'en');
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function langName(code) {
    if (!code || code === 'auto') return 'Auto';
    return (LANG_MAP[code] && LANG_MAP[code].name) || code;
  }

  function updatePageUI() {
    const target = els.pageTarget.value || settings.targetLang;
    els.pageTarget.value = target;
    const busy = pageState.active && pageState.total > 0 && pageState.done < pageState.total;

    els.heroCard.classList.toggle('active', !!pageState.active);
    els.statusDot.classList.toggle('active', !!pageState.active && !busy);
    els.statusDot.classList.toggle('busy', busy);

    if (pageState.active) {
      els.statusText.textContent = busy
        ? `Translating to ${langName(currentTargetLang())}… ${pageState.progress || 0}%`
        : `Translated to ${langName(currentTargetLang())}`;
      els.toggleBtn.classList.add('restore');
      els.toggleLabel.textContent = 'Switch back to original';
      els.progressTrack.classList.toggle('hidden', !busy);
      if (busy) els.progressFill.style.width = `${Math.max(3, pageState.progress || 0)}%`;
      els.pageHint.textContent = pageState.excluded ? 'Excluded site' : 'Click ball = original · Right-click = languages';
    } else {
      els.statusText.textContent = pageState.excluded ? 'Original page (excluded site)' : 'Current page';
      els.toggleBtn.classList.remove('restore');
      els.toggleLabel.textContent = 'Translate this page';
      els.progressTrack.classList.add('hidden');
      els.pageHint.textContent = 'Click the ball to translate · Drag to move';
    }

    els.hoverModeBtn.classList.toggle('on', !!pageState.hoverMode);
    els.hoverModeLabel.textContent = pageState.hoverMode ? 'Hover mode: On' : 'Hover mode: Off';

    // Alt-hover key hint
    if (!pageState.active) {
      const hk = settings.hoverKey || 'alt';
      if (hk !== 'off') els.pageHint.title = `Hold ${hk.toUpperCase()} and hover over text to translate it`;
    }
  }

  function currentTargetLang() {
    return pageState.targetLang || els.pageTarget.value || settings.targetLang;
  }

  async function refreshPageState(injectIfNeeded = false) {
    if (!tabId) return;
    const res = await sendBg({ type: 'TAB_GET_STATE', tabId, injectIfNeeded });
    if (res && res.ok) {
      if (Date.now() < optimisticUntil && !res.active && pageState.active) return; // keep optimistic state briefly
      pageState = {
        active: !!res.active,
        targetLang: res.targetLang || pageState.targetLang || els.pageTarget.value,
        total: res.total || 0,
        done: res.done || 0,
        progress: typeof res.progress === 'number' ? res.progress : 0,
        hoverMode: !!res.hoverMode,
        excluded: !!res.excluded
      };
      updatePageUI();
    } else if (!injectIfNeeded) {
      const isRestricted = currentTab && currentTab.url && !/^https?:|^file:/i.test(currentTab.url);
      if (isRestricted) {
        els.pageHint.textContent = 'Not available on browser pages';
      }
    }
  }

  function startStatePolling() {
    clearInterval(statePollTimer);
    statePollTimer = setInterval(() => {
      if (pageState.active || Date.now() < optimisticUntil) refreshPageState(false);
    }, 400);
  }

  async function togglePage() {
    if (!tabId) return;
    if (pageState.active) {
      pageState = { ...pageState, active: false };
      updatePageUI();
      const res = await sendBg({ type: 'TAB_SET_PAGE', tabId, enabled: false });
      if (!res || !res.ok) refreshPageState(false);
      pageState.active = false;
      updatePageUI();
    } else {
      const tl = els.pageTarget.value || settings.targetLang;
      pageState = { ...pageState, active: true, targetLang: tl, progress: 0, total: 1, done: 0 };
      optimisticUntil = Date.now() + 2500;
      updatePageUI();

      // Persist default target language choice.
      settings.targetLang = tl;
      sendBg({ type: 'SET_SETTINGS', patch: { targetLang: tl } });
      if (els.textTarget.value !== tl) {
        els.textTarget.value = tl;
        triggerTextTranslate();
      }

      const res = await sendBg({ type: 'TAB_SET_PAGE', tabId, enabled: true, targetLang: tl });
      if (!res || !res.ok) {
        pageState.active = false;
        updatePageUI();
        if (res && res.error) els.pageHint.textContent = 'Cannot translate this page';
      } else {
        refreshPageState(false);
      }
    }
  }

  async function onPageTargetChange() {
    const tl = els.pageTarget.value;
    settings.targetLang = tl;
    sendBg({ type: 'SET_SETTINGS', patch: { targetLang: tl } });
    if (els.textTarget.value !== tl) {
      els.textTarget.value = tl;
      triggerTextTranslate();
    }
    if (tabId && pageState.active) {
      optimisticUntil = Date.now() + 2500;
      pageState.targetLang = tl;
      updatePageUI();
      await sendBg({ type: 'TAB_SET_PAGE', tabId, enabled: true, targetLang: tl });
      refreshPageState(false);
    } else {
      updatePageUI();
    }
  }

  async function onHoverModeClick() {
    if (!tabId) return;
    const res = await sendBg({ type: 'TAB_TOGGLE_HOVER', tabId });
    if (res && res.ok) {
      pageState.hoverMode = !!res.hoverMode;
      updatePageUI();
    } else {
      els.pageHint.textContent = 'Cannot run on this browser page';
    }
  }

  // -------------------------------------------------------------------------
  // Quick text translation
  // -------------------------------------------------------------------------
  const textCache = new Map();
  let textTimer = null;
  let textReqToken = 0;
  let lastTranslatedOutput = '';
  let lastDetectedSource = null;

  async function runTextTranslationNow() {
    const text = els.textInput.value.trim();
    if (!text) {
      textReqToken++;
      els.textOutput.textContent = 'Translation appears instantly as you type';
      els.textOutput.className = 'output-text placeholder';
      els.textDetected.classList.add('hidden');
      lastTranslatedOutput = '';
      return;
    }

    const sl = els.textSource.value || 'auto';
    const tl = els.textTarget.value || settings.targetLang;
    const key = sl + '|' + tl + '|' + text.replace(/\s+/g, ' ');

    const token = ++textReqToken;
    if (textCache.has(key)) {
      renderTextOutput(textCache.get(key), sl, tl, null);
      return;
    }

    els.textOutput.className = 'output-text';
    els.textOutput.textContent = 'Translating…';

    const res = await sendBg({ type: 'TRANSLATE_BATCH', texts: [text], sourceLang: sl, targetLang: tl });
    if (token !== textReqToken) return;

    if (res && res.ok && res.translations && res.translations[0]) {
      const tr = res.translations[0];
      textCache.set(key, tr);
      renderTextOutput(tr, sl, tl, res.detectedLang);
    } else {
      els.textOutput.className = 'output-text error';
      els.textOutput.textContent = (res && res.error) || 'Translation unavailable. Check your internet connection.';
    }
  }

  function renderTextOutput(tr, sl, tl, detected) {
    lastTranslatedOutput = tr;
    lastDetectedSource = sl === 'auto' ? (detected || lastDetectedSource) : sl;
    els.textOutput.className = 'output-text';
    els.textOutput.textContent = tr;
    els.textOutput.dir = ['ar', 'he', 'fa', 'ur'].includes(tl.split('-')[0]) ? 'rtl' : 'ltr';
    if (sl === 'auto' && lastDetectedSource) {
      els.textDetected.textContent = 'Detected: ' + langName(lastDetectedSource);
      els.textDetected.classList.remove('hidden');
    } else {
      els.textDetected.classList.add('hidden');
    }
  }

  function triggerTextTranslate(delay = 180) {
    clearTimeout(textTimer);
    textTimer = setTimeout(runTextTranslationNow, delay);
  }

  function onSwap() {
    const sl = els.textSource.value;
    const tl = els.textTarget.value;
    const nextSrc = tl;
    const nextDst = sl === 'auto' ? (lastDetectedSource || 'en') : sl;

    els.textSource.value = nextSrc;
    els.textTarget.value = nextDst;
    settings.targetLang = nextDst;
    els.pageTarget.value = nextDst;
    sendBg({ type: 'SET_SETTINGS', patch: { targetLang: nextDst } });

    if (lastTranslatedOutput) {
      els.textInput.value = lastTranslatedOutput;
      triggerTextTranslate(0);
    }
  }

  // -------------------------------------------------------------------------
  // Init & events
  // -------------------------------------------------------------------------
  async function init() {
    const shortcuts = await getCommandShortcuts();
    if (shortcuts['toggle-page']) $('page-kbd').textContent = shortcuts['toggle-page'];
    if (shortcuts['translate-selection']) $('text-kbd').textContent = shortcuts['translate-selection'];

    const res = await sendBg({ type: 'GET_SETTINGS' });
    if (res && res.ok && res.settings) settings = { ...DEFAULTS, ...res.settings };
    applyTheme(settings.theme);

    populateSelect(els.pageTarget, false, settings.targetLang);
    populateSelect(els.textTarget, false, settings.targetLang, true);
    populateSelect(els.textSource, true, settings.sourceLang || 'auto', true);
    els.selectionMode.value = settings.selectionMode || 'auto';
    updatePageUI();

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tabs && tabs[0];
    tabId = currentTab ? currentTab.id : null;

    if (tabId) {
      await refreshPageState(false);
      startStatePolling();
      // Proactively inject content script on normal web pages so Alt+hover & select-to-translate are ready.
      if (currentTab && /^https?:/i.test(currentTab.url || '')) refreshPageState(true);
    } else {
      els.pageHint.textContent = 'No active tab';
    }

    els.toggleBtn.addEventListener('click', togglePage);
    els.pageTarget.addEventListener('change', onPageTargetChange);
    els.hoverModeBtn.addEventListener('click', onHoverModeClick);

    els.textInput.addEventListener('input', () => triggerTextTranslate(180));
    els.textInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        clearTimeout(textTimer);
        runTextTranslationNow();
      }
    });
    els.textSource.addEventListener('change', () => {
      settings.sourceLang = els.textSource.value;
      sendBg({ type: 'SET_SETTINGS', patch: { sourceLang: settings.sourceLang } });
      triggerTextTranslate(0);
    });
    els.textTarget.addEventListener('change', () => {
      const tl = els.textTarget.value;
      settings.targetLang = tl;
      els.pageTarget.value = tl;
      sendBg({ type: 'SET_SETTINGS', patch: { targetLang: tl } });
      if (pageState.active && tabId) {
        pageState.targetLang = tl;
        updatePageUI();
        sendBg({ type: 'TAB_SET_PAGE', tabId, enabled: true, targetLang: tl }).then(() => refreshPageState(false));
      }
      updatePageUI();
      triggerTextTranslate(0);
    });
    els.swapLangs.addEventListener('click', onSwap);

    els.copyBtn.addEventListener('click', async () => {
      const txt = lastTranslatedOutput || els.textOutput.textContent;
      if (!txt || els.textOutput.classList.contains('placeholder')) return;
      try { await navigator.clipboard.writeText(txt); } catch (_) { /* ignore */ }
      const orig = els.copyBtn.textContent;
      els.copyBtn.textContent = 'Copied!';
      setTimeout(() => { els.copyBtn.textContent = orig; }, 1200);
    });

    els.pasteBtn.addEventListener('click', async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (t) {
          els.textInput.value = t;
          runTextTranslationNow();
        }
      } catch (_) { els.textInput.focus(); }
      els.textInput.focus();
    });

    els.showOnPageBtn.addEventListener('click', async () => {
      const text = els.textInput.value.trim();
      if (!text || !tabId) return;
      await sendBg({ type: 'TAB_TRANSLATE_SELECTION', text, tabId });
    });

    els.selectionMode.addEventListener('change', () => {
      settings.selectionMode = els.selectionMode.value;
      sendBg({ type: 'SET_SETTINGS', patch: { selectionMode: settings.selectionMode } });
    });

    const openOpts = () => { try { chrome.runtime.openOptionsPage(); } catch (_) { window.open('../options/options.html'); } };
    els.openOptions.addEventListener('click', openOpts);
    els.footerOptions.addEventListener('click', openOpts);

    // Shortcuts inside popup (match active browser binding when possible)
    window.addEventListener('keydown', (e) => {
      const key = shortcuts['toggle-page'] || 'Alt+Shift+T';
      const parts = key.split('+');
      const wantsAlt = parts.includes('Alt');
      const wantsShift = parts.includes('Shift');
      const targetKey = parts[parts.length - 1].toLowerCase();
      if (e.altKey === wantsAlt && e.shiftKey === wantsShift && e.key.toLowerCase() === targetKey) {
        e.preventDefault();
        togglePage();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.ps_settings && changes.ps_settings.newValue) {
        settings = { ...settings, ...changes.ps_settings.newValue };
        applyTheme(settings.theme);
        els.selectionMode.value = settings.selectionMode || 'auto';
      }
    });

    // Focus input if no active web page text translation likely
    els.textInput.focus();
  }

  init();
})();
