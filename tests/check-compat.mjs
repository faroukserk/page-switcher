// Static cross-browser MV3 compatibility checker for Page Switcher.
// Validates BOTH manifests (Chrome/Edge and Firefox) against browser-specific rules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const firefoxManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.firefox.json'), 'utf8'));

let failures = 0;
const check = (cond, label, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
};

// --- Chrome / Edge manifest (root manifest.json) ---
check(chromeManifest.manifest_version === 3, 'Chrome/Edge: Manifest V3');
check(!!chromeManifest.background?.service_worker, 'Chrome/Edge: background.service_worker declared');
check(!('scripts' in (chromeManifest.background || {})), 'Chrome/Edge: no background.scripts (fixes MV3 validation error)');
check(!(chromeManifest.permissions || []).includes('i18n'), 'Chrome/Edge: no unknown "i18n" permission');
check(!('browser_specific_settings' in chromeManifest), 'Chrome/Edge: no Firefox-only manifest keys');
check(Number(chromeManifest.minimum_chrome_version) >= 121, 'Chrome/Edge: minimum_chrome_version >= 121', chromeManifest.minimum_chrome_version);

// --- Firefox manifest (manifest.firefox.json) ---
check(firefoxManifest.manifest_version === 3, 'Firefox: Manifest V3');
check(Array.isArray(firefoxManifest.background?.scripts) && firefoxManifest.background.scripts.length > 0, 'Firefox: background.scripts declared');
check(!('service_worker' in (firefoxManifest.background || {})), 'Firefox: no unsupported background.service_worker');
check(firefoxManifest.background.scripts?.includes('src/shared/languages.js'), 'Firefox: shared bridge loaded before background script');
check(!(firefoxManifest.permissions || []).includes('i18n'), 'Firefox: no unnecessary "i18n" permission');
const gecko = firefoxManifest.browser_specific_settings?.gecko;
check(!!gecko?.id && /^[a-zA-Z0-9-._]*@[a-zA-Z0-9-._]+$/.test(gecko.id), 'Firefox: gecko.id valid', gecko?.id);
check(!!gecko?.strict_min_version && Number(gecko.strict_min_version.split('.')[0]) >= 140, 'Firefox: strict_min_version >= 140 (built-in data consent)');
check(Array.isArray(gecko?.data_collection_permissions?.required) && gecko.data_collection_permissions.required.includes('websiteContent'), 'Firefox: AMO data collection declared honestly');
check(!('minimum_chrome_version' in firefoxManifest), 'Firefox: no Chrome-only minimum_chrome_version');

// --- Shared parity between both manifests ---
const strip = (m) => {
  const c = JSON.parse(JSON.stringify(m));
  delete c.background;
  delete c.browser_specific_settings;
  delete c.minimum_chrome_version;
  return c;
};
check(JSON.stringify(strip(chromeManifest)) === JSON.stringify(strip(firefoxManifest)), 'Both manifests share identical version, permissions, content scripts, action, icons, options and commands');

const VALID_COMMANDS = /^(Alt|Ctrl|Command|MacCtrl)(\+(Alt|Ctrl|Command|MacCtrl|Shift))?\+([A-Z0-9]|F([1-9]|1[0-2]))$/;
for (const [name, cmd] of Object.entries(chromeManifest.commands || {})) {
  const key = cmd.suggested_key?.default;
  check(VALID_COMMANDS.test(key || ''), `Command "${name}" shortcut valid in Chrome, Edge & Firefox`, key);
}

// All referenced files exist in both manifests
for (const [label, manifest] of [['Chrome/Edge', chromeManifest], ['Firefox', firefoxManifest]]) {
  const refs = [
    ...(manifest.background?.scripts || []),
    manifest.background?.service_worker,
    ...manifest.content_scripts.flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
    manifest.action?.default_popup,
    manifest.options_ui?.page,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {})
  ].filter(Boolean);
  check(refs.every((r) => fs.existsSync(path.join(ROOT, r))), `${label}: all manifest-referenced assets exist`, `${refs.length} refs`);
}

// --- Source checks ---
const jsFiles = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.name.endsWith('.js')) jsFiles.push(p);
  }
};
walk(path.join(ROOT, 'src'));

const shared = fs.readFileSync(path.join(ROOT, 'src/shared/languages.js'), 'utf8');
check(/function callApi\(/.test(shared) && /callApi,/.test(shared), 'Promise/callback bridge exported from shared module');
check(/IS_FIREFOX/.test(shared) && /hoverKey: IS_FIREFOX \? 'ctrl' : 'alt'/.test(shared), 'Firefox-safe default hover key');
check(/ballPosition: null/.test(shared), 'Floating ball position persisted in settings');
const contentCode = fs.readFileSync(path.join(ROOT, 'src/content/content.js'), 'utf8');
check(/id="ps-ball"/.test(contentCode) && /setupBallEvents/.test(contentCode) && /pointerType === 'touch'/.test(contentCode), 'Draggable floating ball with click, right-click menu and touch long-press');

// Disallow raw callback-style chrome.* API calls outside the callApi helper.
let rawCallbackAPIs = [];
for (const file of jsFiles) {
  const code = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const clean = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const patterns = [
    /\bchrome\.runtime\.sendMessage\([^)]*,\s*\(/g,
    /\bchrome\.i18n\.detectLanguage\([^)]*,\s*\(/g,
    /\bchrome\.storage\.local\.(get|set|remove)\([^)]*,\s*\(/g,
    /\bchrome\.contextMenus\.removeAll\(\s*\(/g,
    /\bchrome\.commands\.getAll\(\s*\(/g,
    /\bchrome\.tabs\.query\([^)]*,\s*\(/g
  ];
  for (const rx of patterns) {
    if (rx.test(clean)) rawCallbackAPIs.push(`${rel}: ${rx.source}`);
  }
}
check(rawCallbackAPIs.length === 0, 'No callback-only WebExtension API calls (Firefox Promise-safe)', rawCallbackAPIs.join(' | '));

const optionsCode = fs.readFileSync(path.join(ROOT, 'src/options/options.js'), 'utf8');
check(/openShortcutSettings/.test(optionsCode) && /chrome:\/\/extensions\/shortcuts/.test(optionsCode), 'Shortcut settings open natively on Firefox and Chrome');

const bgCode = fs.readFileSync(path.join(ROOT, 'src/background/service-worker.js'), 'utf8');
check(/typeof self\.Translator === 'undefined'/.test(bgCode), 'On-device Translator API feature-detected (Firefox-safe)');
check(/typeof self\.PS_SHARED === 'undefined'/.test(bgCode) && /importScripts\(chrome\.runtime\.getURL/.test(bgCode), 'Background guards importScripts (Firefox loads shared script via background.scripts; Chrome/Edge via importScripts)');

// --- Built packages (if dist/ exists) ---
if (fs.existsSync(path.join(ROOT, 'dist'))) {
  for (const [folder, manifestFile] of [['chrome', 'manifest.json'], ['edge', 'manifest.json'], ['firefox', 'manifest.firefox.json']]) {
    const dir = path.join(ROOT, 'dist', folder);
    const mp = path.join(dir, 'manifest.json');
    if (!fs.existsSync(mp)) { check(false, `dist/${folder}/ built`); continue; }
    const built = JSON.parse(fs.readFileSync(mp, 'utf8'));
    const expected = JSON.parse(fs.readFileSync(path.join(ROOT, manifestFile), 'utf8'));
    check(JSON.stringify(built) === JSON.stringify(expected) && fs.existsSync(path.join(dir, 'src/content/content.js')), `dist/${folder}/ contains the correct manifest and shared source`);
  }
}

console.log(`\n${failures === 0 ? 'ALL COMPATIBILITY CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures ? 1 : 0);
