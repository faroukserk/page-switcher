#!/usr/bin/env python3
"""Build browser-specific Page Switcher packages for Chrome, Edge and Firefox (MV3).

The extension logic in src/ is shared; only the manifest differs per browser:
  - Chrome / Edge: manifest.json          (MV3 service_worker, no Firefox-only keys)
  - Firefox:       manifest.firefox.json  (MV3 background.scripts + gecko settings)

Usage: python scripts/build.py
Outputs:
  dist/chrome/   dist/edge/   dist/firefox/          (ready to load unpacked / temporary add-on)
  dist/page-switcher-chrome.zip  dist/page-switcher-edge.zip  dist/page-switcher-firefox.zip (+ .xpi)
"""
import json
import os
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
SRC_DIR = os.path.join(ROOT, 'src')
ICONS_DIR = os.path.join(ROOT, 'icons')

TARGETS = [
    # (folder name, manifest source file, zip names)
    ('chrome', 'manifest.json', ['page-switcher-chrome.zip']),
    ('edge', 'manifest.json', ['page-switcher-edge.zip']),
    ('firefox', 'manifest.firefox.json', ['page-switcher-firefox.zip', 'page-switcher-firefox.xpi']),
]


def manifest_assets(manifest):
    assets = []
    bg = manifest.get('background', {})
    assets += bg.get('scripts', [])
    if bg.get('service_worker'):
        assets.append(bg['service_worker'])
    for cs in manifest.get('content_scripts', []):
        assets += cs.get('js', []) + cs.get('css', [])
    if manifest.get('action', {}).get('default_popup'):
        assets.append(manifest['action']['default_popup'])
    if manifest.get('options_ui', {}).get('page'):
        assets.append(manifest['options_ui']['page'])
    assets += list(manifest.get('icons', {}).values())
    assets += list(manifest.get('action', {}).get('default_icon', {}).values())
    return assets


def collect_shared_files():
    files = []
    for base in (SRC_DIR, ICONS_DIR):
        for dp, _, names in os.walk(base):
            for name in sorted(names):
                files.append(os.path.relpath(os.path.join(dp, name), ROOT).replace('\\', '/'))
    return sorted(files)


def main():
    # Syntax-check all JavaScript files in src/.
    for dp, _, names in os.walk(SRC_DIR):
        for name in sorted(names):
            if name.endswith('.js'):
                subprocess.run(['node', '--check', os.path.join(dp, name)], check=True)

    shared_files = collect_shared_files()

    # Validate both manifests and their referenced assets.
    manifests = {}
    for manifest_file in ('manifest.json', 'manifest.firefox.json'):
        with open(os.path.join(ROOT, manifest_file), encoding='utf-8') as f:
            m = json.load(f)
        for rel in manifest_assets(m):
            if not os.path.isfile(os.path.join(ROOT, rel)):
                raise SystemExit(f'{manifest_file}: missing asset {rel}')
        manifests[manifest_file] = m

    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    os.makedirs(DIST, exist_ok=True)

    for folder, manifest_file, zip_names in TARGETS:
        out_dir = os.path.join(DIST, folder)
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(ROOT, manifest_file), encoding='utf-8') as f:
            manifest_text = f.read()
        with open(os.path.join(out_dir, 'manifest.json'), 'w', encoding='utf-8', newline='\n') as f:
            f.write(manifest_text)

        entries = ['manifest.json']
        for rel in shared_files:
            dst = os.path.join(out_dir, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(os.path.join(ROOT, rel), dst)
            entries.append(rel)

        for zip_name in zip_names:
            zip_path = os.path.join(DIST, zip_name)
            with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
                for rel in entries:
                    zf.write(os.path.join(out_dir, rel), arcname=rel)
            print(f'Built dist/{folder}/ and {zip_name} ({os.path.getsize(zip_path):,} bytes, {len(entries)} files)')

    print('Load unpacked:  dist/chrome/  (Chrome)  ·  dist/edge/  (Edge)  ·  dist/firefox/  (Firefox via about:debugging)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
