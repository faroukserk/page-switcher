// End-to-end verification of Page Switcher in headless Microsoft Edge via CDP.
// Usage: node tests/verify.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// Optional: PS_TEST_ROOT=dist/edge node tests/verify.mjs to test a built package instead of the source folder.
const EXT_ROOT = process.env.PS_TEST_ROOT ? path.resolve(ROOT, process.env.PS_TEST_ROOT) : ROOT;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT_DIR = path.join(ROOT, 'tests', 'artifacts');
fs.mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listen(server, port = 0) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server.address().port)));
}

const TEST_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Test Article</title></head>
<body style="font-family:sans-serif;padding:24px">
  <h1 id="h1">Welcome to our travel magazine</h1>
  <p id="p1">We explore beautiful places around the world and share local stories with our readers.</p>
  <p id="p2">Select this sentence to see an instant translation card appear right next to it.</p>
  <nav><a id="link1" href="#about">About us</a> | <button id="btn1">Contact support</button></nav>
  <input type="search" id="search" placeholder="Search destinations and tips">
  <code id="code1">const message = "Hello world";</code>
  <pre id="pre1">npm install --save-dev typescript</pre>
  <button id="add-btn" onclick="const p=document.createElement('p');p.id='dyn1';p.textContent='Freshly added news about the ocean.';document.body.appendChild(p);">Add paragraph</button>
  ${Array.from({ length: 40 }, (_, i) => `<p class="filler" id="f${i}">Additional paragraph number ${i + 1} with helpful travel information and practical advice for visitors.</p>`).join('\n')}
</body>
</html>`;

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(e));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        const key = (msg.sessionId || '') + ':' + msg.method;
        for (const fn of this.listeners.get(key) || []) fn(msg.params);
        for (const fn of this.listeners.get('*') || []) fn(msg);
      }
    });
  }
  on(method, sessionId, fn) {
    const key = (sessionId || '') + ':' + method;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(fn);
  }
  async send(method, params = {}, sessionId) {
    await this.ready;
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() { try { this.ws.close(); } catch {} }
}

async function evalIn(cdp, sessionId, expression, awaitPromise = true) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true
  }, sessionId);
  if (r.exceptionDetails) {
    throw new Error('Eval exception: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function main() {
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-edge-profile-'));
  const pageServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(TEST_HTML);
  });
  const pagePort = await listen(pageServer);

  // Find free debug port
  const tmpSrv = http.createServer();
  const debugPort = await listen(tmpSrv);
  tmpSrv.close();

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--metrics-recording-only',
    '--mute-audio',
    '--enable-unsafe-extension-debugging',
    '--window-size=820,1600',
    '--disable-features=msEdgeSidebarV2,msEdgeOnboarding,SyncConfirmationDialog',
    `--user-data-dir=${tmpProfile}`,
    `--load-extension=${EXT_ROOT}`,
    `--disable-extensions-except=${EXT_ROOT}`,
    `--remote-debugging-port=${debugPort}`,
    'about:blank'
  ];

  console.log(`Launching Edge headless with extension from ${EXT_ROOT}…`);
  const proc = spawn(EDGE, args, { stdio: 'ignore', windowsHide: true });

  let cdp = null;
  const errors = [];
  const results = [];
  const assert = (cond, label, extra = '') => {
    results.push({ ok: !!cond, label, extra });
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
    if (!cond) process.exitCode = 1;
  };
  const snap = async (session, width, height, file, clipX = 0, clipY = 0) => {
    try {
      const shot = await Promise.race([
        cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: clipX, y: clipY, width, height, scale: 1 } }, session),
        sleep(6000).then(() => null)
      ]);
      if (shot && shot.data) {
        fs.writeFileSync(path.join(OUT_DIR, file), Buffer.from(shot.data, 'base64'));
        return true;
      }
    } catch {}
    return false;
  };

  try {
    // Discover browser WS endpoint
    let versionInfo = null;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        versionInfo = await r.json();
        if (versionInfo.webSocketDebuggerUrl) break;
      } catch {}
      await sleep(300);
    }
    if (!versionInfo) throw new Error('Edge CDP endpoint never came up');

    cdp = new CDP(versionInfo.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Target.setDiscoverTargets', { discover: true });

    // Find our extension service worker by its exact path
    let swTarget = null;
    for (let i = 0; i < 40; i++) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      swTarget = targetInfos.find((t) => t.url.startsWith('chrome-extension://') && t.url.endsWith('/src/background/service-worker.js'));
      if (swTarget) break;
      await sleep(400);
    }
    assert(!!swTarget, 'Service worker registered', swTarget ? swTarget.url : 'not found');
    if (!swTarget) throw new Error('Extension service worker not loaded');
    const extId = new URL(swTarget.url).hostname;

    // Attach to service worker to capture errors
    const swAttach = await cdp.send('Target.attachToTarget', { targetId: swTarget.targetId, flatten: true });
    cdp.on('Runtime.exceptionThrown', swAttach.sessionId, (p) => errors.push('SW exception: ' + JSON.stringify(p.exceptionDetails)));
    cdp.on('Runtime.consoleAPICalled', swAttach.sessionId, (p) => { if (p.type === 'error') errors.push('SW console.error: ' + (p.args || []).map((a) => a.value || a.description).join(' ')); });
    await cdp.send('Runtime.enable', {}, swAttach.sessionId);

    // Open test page
    const { targetId: testTargetId } = await cdp.send('Target.createTarget', { url: `http://127.0.0.1:${pagePort}/` });
    await cdp.send('Target.activateTarget', { targetId: testTargetId });
    const pageAttach = await cdp.send('Target.attachToTarget', { targetId: testTargetId, flatten: true });
    const pageSession = pageAttach.sessionId;
    cdp.on('Runtime.exceptionThrown', pageSession, (p) => errors.push('Page exception: ' + JSON.stringify(p.exceptionDetails)));
    cdp.on('Runtime.consoleAPICalled', pageSession, (p) => { if (p.type === 'error') errors.push('Page console.error: ' + (p.args || []).map((a) => a.value || a.description).join(' ')); });
    await cdp.send('Runtime.enable', {}, pageSession);
    await cdp.send('Page.enable', {}, pageSession);
    await sleep(1200);

    // Open popup in background tab so popup's active-tab query still sees test page
    const { targetId: popupTargetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/src/popup/popup.html`, background: true });
    const popupAttach = await cdp.send('Target.attachToTarget', { targetId: popupTargetId, flatten: true });
    const popupSession = popupAttach.sessionId;
    cdp.on('Runtime.exceptionThrown', popupSession, (p) => errors.push('Popup exception: ' + JSON.stringify(p.exceptionDetails)));
    cdp.on('Runtime.consoleAPICalled', popupSession, (p) => { if (p.type === 'error') errors.push('Popup console.error: ' + (p.args || []).map((a) => a.value || a.description).join(' ')); });
    await cdp.send('Runtime.enable', {}, popupSession);
    await cdp.send('Page.enable', {}, popupSession);
    await sleep(1000);

    const csState = await evalIn(cdp, popupSession, `chrome.tabs.query({active:true,currentWindow:true}).then(t => chrome.runtime.sendMessage({type:'TAB_GET_STATE', tabId: t[0].id, injectIfNeeded: false}).then(r => ({ ok: !!(r && r.ok), url: t[0].url, ballVisible: !!(r && r.ballVisible) })))`);
    assert(csState.ok, 'Content script injected into page', csState.url);
    assert(csState.ballVisible, 'Floating ball visible on page load before any translation');

    const popupLabel = await evalIn(cdp, popupSession, `document.getElementById('toggle-page-label').textContent`);
    assert(!!popupLabel, 'Popup rendered', popupLabel);

    // 1. Page translation via popup hero button
    const t0 = Date.now();
    await evalIn(cdp, popupSession, `document.getElementById('toggle-page-btn').click()`);
    // Wait until p1 becomes French or timeout
    let p1Fr = '';
    for (let i = 0; i < 40; i++) {
      await sleep(200);
      p1Fr = await evalIn(cdp, pageSession, `document.getElementById('p1').textContent`);
      if (p1Fr && !p1Fr.startsWith('We explore')) break;
    }
    const firstSwitchMs = Date.now() - t0;
    assert(p1Fr && !p1Fr.startsWith('We explore'), 'Page translated to French via popup button', `${p1Fr} (${firstSwitchMs}ms)`);

    await sleep(1800); // allow rest of page + placeholders to finish
    const pageDetails = await evalIn(cdp, pageSession, `({
      h1: document.getElementById('h1').textContent,
      link: document.getElementById('link1').textContent,
      btn: document.getElementById('btn1').textContent,
      ph: document.getElementById('search').placeholder,
      code: document.getElementById('code1').textContent,
      pre: document.getElementById('pre1').textContent,
      ballVisible: !document.querySelector('[data-ps-host="page-switcher-ui"]')?.shadowRoot?.getElementById('ps-ball-wrap')?.classList.contains('hidden'),
      ballBadge: document.querySelector('[data-ps-host="page-switcher-ui"]')?.shadowRoot?.getElementById('ps-ball-badge')?.textContent,
      ballActive: document.querySelector('[data-ps-host="page-switcher-ui"]')?.shadowRoot?.getElementById('ps-ball')?.classList.contains('active')
    })`);
    assert(pageDetails.h1 !== 'Welcome to our travel magazine', 'Heading translated', pageDetails.h1);
    assert(pageDetails.ph !== 'Search destinations and tips', 'Input placeholder translated', pageDetails.ph);
    assert(pageDetails.code === 'const message = "Hello world";' && pageDetails.pre === 'npm install --save-dev typescript', 'Code blocks skipped');
    assert(pageDetails.ballVisible && pageDetails.ballActive && pageDetails.ballBadge === 'FR', 'Floating ball active with FR badge', pageDetails.ballBadge);

    // 2. Dynamic content auto-translation via MutationObserver
    await evalIn(cdp, pageSession, `document.getElementById('add-btn').click()`);
    let dynText = '';
    for (let i = 0; i < 20; i++) {
      await sleep(250);
      dynText = await evalIn(cdp, pageSession, `document.getElementById('dyn1')?.textContent || ''`);
      if (dynText && dynText !== 'Freshly added news about the ocean.') break;
    }
    assert(dynText && dynText !== 'Freshly added news about the ocean.', 'Dynamically added content translated', dynText);

    // 3. Switch target language on the fly to Spanish
    const tSwitch = Date.now();
    await evalIn(cdp, popupSession, `(() => {
      const s = document.getElementById('page-target');
      s.value = 'es';
      s.dispatchEvent(new Event('change'));
    })()`);
    let p1Es = '';
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      p1Es = await evalIn(cdp, pageSession, `document.getElementById('p1').textContent`);
      if (p1Es && p1Es !== p1Fr) break;
    }
    assert(p1Es && p1Es !== p1Fr, 'Switched page language to Spanish on the fly', `${p1Es} (${Date.now() - tSwitch}ms)`);

    // 4. Switch back to French -> should be served from langCache (instantaneous)
    const tBack = Date.now();
    await evalIn(cdp, popupSession, `(() => {
      const s = document.getElementById('page-target');
      s.value = 'fr';
      s.dispatchEvent(new Event('change'));
    })()`);
    let backFr = '';
    for (let i = 0; i < 20; i++) {
      await sleep(25);
      backFr = await evalIn(cdp, pageSession, `document.getElementById('p1').textContent`);
      if (backFr === p1Fr) break;
    }
    const backMs = Date.now() - tBack;
    assert(backFr === p1Fr && backMs < 400, 'Switch back to previously translated language is instant (cache)', `${backMs}ms`);

    // 5. Restore original page text
    await evalIn(cdp, popupSession, `document.getElementById('toggle-page-btn').click()`);
    await sleep(300);
    const restored = await evalIn(cdp, pageSession, `({
      h1: document.getElementById('h1').textContent,
      p1: document.getElementById('p1').textContent,
      ph: document.getElementById('search').placeholder,
      ballInactive: !document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.getElementById('ps-ball').classList.contains('active')
    })`);
    assert(restored.h1 === 'Welcome to our travel magazine' && restored.p1.startsWith('We explore') && restored.ph === 'Search destinations and tips' && restored.ballInactive, 'Original text and placeholder restored exactly');

    // 6. Selection auto-translation card
    await evalIn(cdp, popupSession, `chrome.runtime.sendMessage({ type: 'SET_SETTINGS', patch: { selectionMode: 'auto', targetLang: 'fr', sourceLang: 'auto' } })`);
    await sleep(300);
    await evalIn(cdp, pageSession, `(() => {
      const el = document.getElementById('p2');
      const r = document.createRange();
      r.selectNodeContents(el);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    let selText = '';
    let cardVisible = false;
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      const st = await evalIn(cdp, pageSession, `(() => {
        const host = document.querySelector('[data-ps-host="page-switcher-ui"]');
        if (!host || !host.shadowRoot) return { text: '', visible: false };
        const card = host.shadowRoot.getElementById('ps-sel-card');
        return {
          text: host.shadowRoot.getElementById('ps-card-dst')?.textContent || '',
          visible: card ? !card.classList.contains('hidden') : false
        };
      })()`);
      cardVisible = st.visible;
      selText = st.text;
      if (st.visible && selText && selText !== 'Translating…' && !selText.startsWith('Translating')) break;
    }
    assert(cardVisible && selText && selText !== 'Select this sentence to see an instant translation card appear right next to it.', 'Selection card auto-translated individual text', selText);

    // 6b. Hover-mode translation via real mouse move over text
    const hoverToggle = await evalIn(cdp, popupSession, `chrome.tabs.query({active:true,currentWindow:true}).then(t => chrome.runtime.sendMessage({type:'TAB_TOGGLE_HOVER', tabId: t[0].id}))`);
    assert(hoverToggle.ok && hoverToggle.hoverMode === true, 'Hover mode toggled on via popup');
    await evalIn(cdp, pageSession, `window.getSelection().removeAllRanges(); document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.getElementById('ps-sel-card').classList.add('hidden');`);
    const p2Rect = await evalIn(cdp, pageSession, `(() => { const r = document.getElementById('p2').getBoundingClientRect(); return { x: Math.round(r.left + 30), y: Math.round(r.top + 8) }; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p2Rect.x, y: p2Rect.y }, pageSession);
    let hoverText = '';
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      hoverText = await evalIn(cdp, pageSession, `(() => {
        const host = document.querySelector('[data-ps-host="page-switcher-ui"]');
        const tip = host?.shadowRoot?.getElementById('ps-hover-tip');
        return tip && !tip.classList.contains('hidden') ? tip.textContent : '';
      })()`);
      if (hoverText && !hoverText.includes('Translating')) break;
    }
    assert(hoverText && /Sélectionnez|sélection/i.test(hoverText), 'Hover mode translated text under cursor', hoverText.slice(0, 100));
    await evalIn(cdp, popupSession, `chrome.tabs.query({active:true,currentWindow:true}).then(t => chrome.runtime.sendMessage({type:'TAB_TOGGLE_HOVER', tabId: t[0].id}))`);

    // 8. Floating ball: click to translate / click to restore
    await evalIn(cdp, pageSession, `window.getSelection().removeAllRanges();`);
    const tBall = Date.now();
    await evalIn(cdp, pageSession, `document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.getElementById('ps-ball').click()`);
    let ballP1 = '';
    for (let i = 0; i < 25; i++) {
      await sleep(40);
      ballP1 = await evalIn(cdp, pageSession, `document.getElementById('p1').textContent`);
      if (ballP1 && !ballP1.startsWith('We explore')) break;
    }
    assert(ballP1 && !ballP1.startsWith('We explore'), 'Clicking floating ball translates page instantly', `${Date.now() - tBall}ms`);
    await evalIn(cdp, pageSession, `document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.getElementById('ps-ball').click()`);
    await sleep(150);
    const ballRestored = await evalIn(cdp, pageSession, `document.getElementById('p1').textContent`);
    assert(ballRestored.startsWith('We explore'), 'Clicking floating ball again restores original');

    // 9. Drag ball anywhere with real pointer events; no accidental click + position persisted
    const ballBefore = await evalIn(cdp, pageSession, `(() => { const r = document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.getElementById('ps-ball').getBoundingClientRect(); return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ballBefore.x, y: ballBefore.y }, pageSession);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ballBefore.x, y: ballBefore.y, button: 'left', buttons: 1, clickCount: 1 }, pageSession);
    const targetX = Math.max(80, ballBefore.x - 220), targetY = Math.max(120, ballBefore.y - 180);
    for (let s = 1; s <= 6; s++) {
      const x = Math.round(ballBefore.x + (targetX - ballBefore.x) * s / 6);
      const y = Math.round(ballBefore.y + (targetY - ballBefore.y) * s / 6);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 }, pageSession);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: targetX, y: targetY, button: 'left', buttons: 0, clickCount: 1 }, pageSession);
    await sleep(300);
    const ballAfter = await evalIn(cdp, pageSession, `(() => {
      const sr = document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot;
      const r = sr.getElementById('ps-ball').getBoundingClientRect();
      return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), active: sr.getElementById('ps-ball').classList.contains('active'), p1: document.getElementById('p1').textContent };
    })()`);
    assert(Math.abs(ballAfter.x - ballBefore.x) > 100 && Math.abs(ballAfter.y - ballBefore.y) > 100, 'Floating ball dragged to a new position', `${ballBefore.x},${ballBefore.y} -> ${ballAfter.x},${ballAfter.y}`);
    assert(!ballAfter.active && ballAfter.p1.startsWith('We explore'), 'Dragging ball does not trigger translation click');
    const savedPos = await evalIn(cdp, popupSession, `chrome.runtime.sendMessage({type:'GET_SETTINGS'}).then(r => r.settings.ballPosition)`);
    assert(savedPos && typeof savedPos.rx === 'number', 'Ball position persisted in extension settings', JSON.stringify(savedPos));

    // 10. Right-click ball -> language menu with quick chips and all languages
    await evalIn(cdp, pageSession, `document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.getElementById('ps-ball').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
    await sleep(200);
    const menuInfo = await evalIn(cdp, pageSession, `(() => {
      const sr = document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot;
      return { visible: !sr.getElementById('ps-ball-menu').classList.contains('hidden'), optionCount: sr.getElementById('ps-bm-lang').options.length, chips: sr.querySelectorAll('.bm-chip').length };
    })()`);
    assert(menuInfo.visible && menuInfo.optionCount > 50 && menuInfo.chips >= 8, 'Right-click ball opens language menu', JSON.stringify(menuInfo));
    await snap(pageSession, 820, 600, 'ball-menu.png', 0, Math.max(0, ballAfter.y - 380));
    await evalIn(cdp, pageSession, `document.querySelector('[data-ps-host="page-switcher-ui"]').shadowRoot.querySelector('.bm-chip[data-lang="fr"]').click()`);
    let chipFr = '';
    for (let i = 0; i < 25; i++) {
      await sleep(100);
      chipFr = await evalIn(cdp, pageSession, `document.getElementById('p1').textContent`);
      if (chipFr && !chipFr.startsWith('We explore')) break;
    }
    assert(chipFr && !chipFr.startsWith('We explore'), 'Ball language menu quick chip translates page immediately', chipFr.slice(0, 60));

    // 7. Popup text translator input
    await evalIn(cdp, popupSession, `(() => {
      const input = document.getElementById('text-input');
      input.value = 'Where is the nearest train station?';
      input.dispatchEvent(new Event('input'));
    })()`);
    let outText = '';
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      outText = await evalIn(cdp, popupSession, `document.getElementById('text-output').textContent`);
      if (outText && !outText.startsWith('Translating') && !outText.startsWith('Translation appears')) break;
    }
    assert(outText && /gare|train|station/i.test(outText), 'Popup text box translated individual text', outText);

    // Screenshots for visual check (bounded + timeout-guarded)
    await snap(popupSession, 386, 600, 'popup.png');

    // Options page screenshot & sanity
    const { targetId: optTargetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/src/options/options.html`, background: true });
    const optAttach = await cdp.send('Target.attachToTarget', { targetId: optTargetId, flatten: true });
    cdp.on('Runtime.exceptionThrown', optAttach.sessionId, (p) => errors.push('Options exception: ' + JSON.stringify(p.exceptionDetails)));
    await cdp.send('Runtime.enable', {}, optAttach.sessionId);
    await cdp.send('Page.enable', {}, optAttach.sessionId);
    await sleep(900);
    const optVal = await evalIn(cdp, optAttach.sessionId, `document.getElementById('target-lang').value`);
    assert(!!optVal, 'Options page loaded and populated', optVal);
    await snap(optAttach.sessionId, 780, 1500, 'options.png');

    assert(errors.length === 0, 'Zero uncaught runtime exceptions across all extension contexts', errors.join(' | ').slice(0, 400));
  } catch (err) {
    console.error('FATAL TEST ERROR:', err);
    process.exitCode = 1;
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), sleep(1500)]); } catch {}
    if (cdp) cdp.close();
    try { process.kill(proc.pid); } catch {}
    await sleep(800);
    // Kill only Edge processes bound to this run's unique temp profile directory.
    try {
      execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='msedge.exe'\\" | Where-Object { $_.CommandLine -like '*${path.basename(tmpProfile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`, { stdio: 'ignore', timeout: 8000 });
    } catch {}
    await sleep(300);
    try { fs.rmSync(tmpProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
    pageServer.close();
  }
}

main();
