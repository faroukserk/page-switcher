/*
 * Build versioned, installable Page Switcher release packages.
 *
 * Usage: node scripts/package.mjs [version]
 *   version defaults to the version in manifest.json (e.g. 1.0.0).
 *
 * Output (dist/releases/):
 *   Page-Switcher-v<version>-Chromium.crx   signed CRX3 (Chromium / Chrome / Brave / Vivaldi / Opera)
 *   Page-Switcher-v<version>-Chromium.zip   unpacked Chromium ZIP + INSTALL.txt
 *   Page-Switcher-v<version>-Edge.crx       signed CRX3 (Microsoft Edge)
 *   Page-Switcher-v<version>-Edge.zip       unpacked Edge ZIP + INSTALL.txt
 *   Page-Switcher-v<version>-Firefox.xpi    Firefox WebExtension (with gecko.id)
 *   Page-Switcher-v<version>-Firefox.zip    unpacked Firefox ZIP + INSTALL.txt
 *   SHA256SUMS.txt                          checksums of the above
 *
 * Signing keys live in .keys/ (gitignored) and are never published.
 * The CRX3 files are signed with a local developer key, so browsers may show
 * an "unverified publisher" warning. Unpacked ZIPs are the fallback.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const RELEASES = path.join(DIST, 'releases');
const KEYS = path.join(ROOT, '.keys');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PACKER = fs.existsSync(CHROME) ? CHROME : EDGE;

const rootManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const VERSION = process.argv[2] || rootManifest.version;
if (!/^\d+\.\d+\.\d+$/.test(VERSION)) {
  console.error('Usage: node scripts/package.mjs <version>, e.g. 1.0.0');
  process.exit(1);
}
const PREFIX = `Page-Switcher-v${VERSION}`;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: 120000, ...opts });
  if (r.status !== 0) throw new Error(`Command failed: ${cmd} ${args.join(' ')}\n${r.stderr || r.stdout}`);
  return r;
}

function installText(browser, min, extUrl) {
  return (
    `Page Switcher ${VERSION} - ${browser} edition\n` +
    '='.repeat(`Page Switcher ${VERSION} - ${browser} edition`.length) + '\n\n' +
    `Requires: ${min}\n\n` +
    'Install:\n' +
    '1. Extract this ZIP to a permanent folder.\n' +
    `2. Open ${extUrl}\n` +
    '3. Enable Developer mode, then click Load unpacked.\n' +
    '4. Select the extracted folder (the one containing manifest.json).\n\n' +
    'Do not load the .zip directly and do not select the parent folder.\n' +
    'To update later: click Reload on the Page Switcher extension card, then refresh your tabs.\n\n' +
    'Full guide: https://github.com/faroukserk/page-switcher#readme\n' +
    'Author: Farouk Serkini (https://ko-fi.com/faroukserkini)\n'
  );
}

function zipFromFolder(folder, zipPath, install) {
  const entries = [];
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const arc = rel ? `${rel}/${name}` : name;
      if (fs.statSync(full).isDirectory()) walk(full, arc);
      else entries.push({ src: full, name: arc });
    }
  };
  walk(folder, '');
  if (install) entries.push({ name: 'INSTALL.txt', data: install });

  const script =
    'import sys,zipfile,json\n' +
    'dest=sys.argv[1]; items=json.loads(sys.argv[2])\n' +
    'with zipfile.ZipFile(dest,"w",zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n' +
    '  for it in items:\n' +
    '    if it.get("src"): z.write(it["src"], it["name"])\n' +
    '    else: z.writestr(it["name"], it["data"])\n';
  run('python', ['-c', script, zipPath, JSON.stringify(entries)]);
}

function ensureKey(browserName, sourceFolder) {
  fs.mkdirSync(KEYS, { recursive: true });
  const keyPath = path.join(KEYS, `${browserName}.pem`);
  if (fs.existsSync(keyPath)) return keyPath;

  // Edge/Chrome generates a fresh RSA key alongside the CRX when no key is given.
  const tempDir = path.join(ROOT, `.pack-${browserName}`);
  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.cpSync(sourceFolder, tempDir, { recursive: true });
  try {
    run(PACKER, [
      '--headless=new', '--disable-gpu', '--no-first-run',
      `--pack-extension=${tempDir}`
    ]);
    const generated = `${tempDir}.pem`;
    if (!fs.existsSync(generated)) throw new Error(`No PEM generated for ${browserName}`);
    fs.copyFileSync(generated, keyPath);
    fs.rmSync(generated, { force: true });
    console.log(`Generated signing key .keys/${browserName}.pem`);
    return keyPath;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(`${tempDir}.crx`, { force: true });
  }
}

function packCrx(browserName, sourceFolder, outCrx) {
  const keyPath = ensureKey(browserName, sourceFolder);
  const tempDir = path.join(ROOT, `.pack-${browserName}`);
  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.cpSync(sourceFolder, tempDir, { recursive: true });
  const generated = `${tempDir}.crx`;
  fs.rmSync(generated, { force: true });
  try {
    run(PACKER, [
      '--headless=new', '--disable-gpu', '--no-first-run',
      `--pack-extension=${tempDir}`,
      `--pack-extension-key=${keyPath}`
    ]);
    if (!fs.existsSync(generated)) throw new Error(`CRX not produced for ${browserName}`);
    const magic = fs.readFileSync(generated).subarray(0, 4).toString('ascii');
    if (magic !== 'Cr24') throw new Error(`Invalid CRX header for ${browserName}: ${magic}`);
    fs.copyFileSync(generated, outCrx);
    console.log(`Packed ${path.basename(outCrx)} (${fs.statSync(outCrx).size.toLocaleString()} bytes)`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(generated, { force: true });
  }
}

// 1. Refresh dist/chrome, dist/edge, dist/firefox and their base archives.
run('python', ['scripts/build.py']);

// 2. Ensure both manifests carry the requested version.
for (const mf of ['manifest.json', 'manifest.firefox.json']) {
  const p = path.join(ROOT, mf);
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (m.version !== VERSION) {
    m.version = VERSION;
    fs.writeFileSync(p, JSON.stringify(m, null, 2) + '\n', 'utf8');
    console.log(`Bumped ${mf} to ${VERSION}`);
  }
}
run('python', ['scripts/build.py']);

fs.rmSync(RELEASES, { recursive: true, force: true });
fs.mkdirSync(RELEASES, { recursive: true });

const specs = [
  {
    key: 'Chromium', folder: path.join(DIST, 'chrome'),
    min: 'Chrome / Chromium 121+ (also Brave, Vivaldi, Opera)', ext: 'chrome://extensions',
    crx: true, zip: true
  },
  {
    key: 'Edge', folder: path.join(DIST, 'edge'),
    min: 'Microsoft Edge 121+', ext: 'edge://extensions',
    crx: true, zip: true
  },
  {
    key: 'Firefox', folder: path.join(DIST, 'firefox'),
    min: 'Mozilla Firefox 140+', ext: 'about:debugging#/runtime/this-firefox',
    crx: false, zip: true
  }
];

const outputs = [];
for (const s of specs) {
  const base = `${PREFIX}-${s.key}`;
  if (s.crx) {
    const crx = path.join(RELEASES, `${base}.crx`);
    packCrx(s.key, s.folder, crx);
    outputs.push(path.basename(crx));
  }
  const zip = path.join(RELEASES, `${base}.zip`);
  zipFromFolder(s.folder, zip, installText(s.key, s.min, s.ext));
  outputs.push(path.basename(zip));
  console.log(`Packed ${path.basename(zip)} (${fs.statSync(zip).size.toLocaleString()} bytes)`);
}

// Firefox XPI (Firefox WebExtension archive with gecko.id).
const xpi = path.join(RELEASES, `${PREFIX}-Firefox.xpi`);
fs.copyFileSync(path.join(DIST, 'page-switcher-firefox.xpi'), xpi);
outputs.push(path.basename(xpi));
console.log(`Packed ${path.basename(xpi)} (${fs.statSync(xpi).size.toLocaleString()} bytes)`);

const sums = outputs.map((name) => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(RELEASES, name))).digest('hex');
  return `${hash}  ${name}`;
}).join('\n') + '\n';
fs.writeFileSync(path.join(RELEASES, 'SHA256SUMS.txt'), sums, 'utf8');

console.log(`\nDone: ${PREFIX} release packages in dist/releases/ (${outputs.length + 1} files).`);
