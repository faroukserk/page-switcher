**By [Farouk Serkini](https://ko-fi.com/faroukserkini) · [Support on Ko-Fi](https://ko-fi.com/faroukserkini)**

# Page Switcher

Instantly translate any web page or individual text, then switch back to the original in a single click. A small draggable floating ball on every page makes translation one tap away — Chrome, Edge, and Firefox from one codebase.

[Downloads](#downloads-v100) · [Install](#install) · [How to use](#how-to-use) · [Shortcuts](#keyboard-shortcuts) · [Settings](#settings) · [Permissions & privacy](#permissions--privacy) · [Development](#development)

![Page Switcher floating ball and language menu](tests/artifacts/ball-menu.png)

---

## Downloads (v1.0.0)

All versioned, installable packages are attached to the **[v1.0.0 Release](https://github.com/faroukserk/page-switcher/releases/tag/v1.0.0)**. Checksums are in [`SHA256SUMS.txt`](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/SHA256SUMS.txt).

| Browser | Installable package | Unpacked ZIP | How to install |
|---|---|---|---|
| **Chromium** (Chrome 121+, Brave, Vivaldi, Opera) | **[Page-Switcher-v1.0.0-Chromium.crx](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/Page-Switcher-v1.0.0-Chromium.crx)** | [ZIP](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/Page-Switcher-v1.0.0-Chromium.zip) | Open `chrome://extensions` → enable **Developer mode** → drag the `.crx` onto the page. If blocked, extract the ZIP and choose **Load unpacked**. |
| **Microsoft Edge** (121+) | **[Page-Switcher-v1.0.0-Edge.crx](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/Page-Switcher-v1.0.0-Edge.crx)** | [ZIP](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/Page-Switcher-v1.0.0-Edge.zip) | Open `edge://extensions` → enable **Developer mode** → drag the `.crx` onto the page, or extract the ZIP and choose **Load unpacked**. |
| **Firefox** (140+) | **[Page-Switcher-v1.0.0-Firefox.xpi](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/Page-Switcher-v1.0.0-Firefox.xpi)** | [ZIP](https://github.com/faroukserk/page-switcher/releases/download/v1.0.0/Page-Switcher-v1.0.0-Firefox.zip) | `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** and select the `.xpi` or the `manifest.json` inside the extracted ZIP. |

> **About signing:** the `.crx` files are signed with local developer keys that are deliberately never published (`.keys/` is gitignored), so Chromium and Edge may show an "unverified publisher" warning. Extracting the ZIP and using **Load unpacked** is the most reliable alternative. The Firefox `.xpi` is unsigned for the same reason: in Firefox Developer Edition / Nightly you can install it directly with `xpinstall.signatures.required = false`, while permanent installs on standard Firefox require uploading the ZIP to Mozilla Add-ons (AMO) for signing — the Firefox manifest already includes `page-switcher@faroukserkini` and the required `data_collection_permissions` declaration.

The same packages also live locally in [`dist/releases/`](dist/releases/), and the ready-to-load unpacked folders are in [`dist/chrome/`](dist/chrome), [`dist/edge/`](dist/edge), and [`dist/firefox/`](dist/firefox).

## Install

1. Download or clone this repo and keep the folder in a permanent location.
2. **Chrome / Edge:** open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the repository root (or `dist/chrome` / `dist/edge`).
3. **Firefox:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `dist/firefox/manifest.json`.
4. Click **Reload** on the extension card after updating.

### Why separate manifests?

Chrome/Edge strictly validate Manifest V3 and reject `background.scripts` and unknown permissions; Firefox MV3 still uses `background.scripts` for its event page and requires `browser_specific_settings.gecko`. So the shared `src/` code stays identical and only the manifest differs:

- [`manifest.json`](manifest.json) — Chrome & Edge MV3 (`background.service_worker`, no Firefox-only keys)
- [`manifest.firefox.json`](manifest.firefox.json) — Firefox MV3 (`background.scripts` + `gecko` settings)

`python scripts/build.py` produces both sets of folders and archives.

---

## Highlights

- **Floating translation ball:** a 44 px circular button on every page, draggable anywhere with mouse or touch. Its position is saved and reused on every page and reload.
  - **Click:** translate the page to the target language; click again to restore the exact original text.
  - **Right-click / long-press:** compact language menu with all 65 languages, 9 quick-switch chips, **Show original text**, **Settings & shortcuts**, and **Hide floating ball**.
  - **Visual feedback:** target-language badge (`FR`, `ES`, `ZH`, …), teal glow while translated, and a thin progress ring during translation.
- **Whole-page translation in milliseconds:** visible text is translated first, then the rest streams in. Switching between already-translated languages is a pure DOM string swap — typically **30–60 ms**, with no network wait.
- **Individual text translation:** select any word or phrase (double-click a word) for an inline translation card with language switcher, copy, and replace-in-field. Choose Auto-translate, Floating icon, or Shortcut/right-click only.
- **Hover translation:** hold the configured key over text for an instant tooltip, or toggle pinned hover mode. Hold `Shift` on a translated page to preview the original text.
- **Popup translator:** type or paste text for live auto-detected translation, with language swap, copy, and "Show on page".
- **65 languages**, automatic source detection, RTL support, dark/light/system theme, excluded sites, context menus, customizable shortcuts, and a one-click cache clear.
- **Isolated UI:** all on-page controls live in Shadow DOM with constructed stylesheets, so site CSS and strict CSPs can't break them.

![Popup](tests/artifacts/popup.png) · ![Settings](tests/artifacts/options.png)

---

## How to use

| What you want | Do this |
|---|---|
| Translate the current page | **Click the floating ball**, or click **Translate this page** in the popup, or press `Alt+Shift+T` |
| Restore the original page | **Click the ball again**, or choose **Show original text** in its right-click menu, or press `Alt+Shift+T` |
| Change the target language | **Right-click the ball** and pick a language or quick chip, or use the language dropdown in the popup |
| Translate a word or phrase | **Select / double-click it** → a translation card appears right beside it (or press `Alt+Shift+S`) |
| Translate by hovering | Hold `Alt` (Chrome/Edge) or `Ctrl` (Firefox default) and hover over any text; press `Alt+Shift+H` to pin hover mode |
| Preview original text on a translated page | Hold `Shift` and hover over the translated text |
| Translate your own text | Open the popup and type or paste into the text box |

---

## Keyboard shortcuts

| Action | Default shortcut |
|---|---|
| Translate this page / switch back to original | `Alt+Shift+T` |
| Translate selected text | `Alt+Shift+S` |
| Toggle hover-to-translate mode | `Alt+Shift+H` |
| Quick hover translation | Hold `Alt` (Chrome/Edge) or `Ctrl` (Firefox) + hover |
| Preview original text | Hold `Shift` + hover on a translated page |

Plain `Alt+T` is avoided because Firefox reserves it for the Tools menu. Shortcuts can be remapped in the browser's extension shortcuts page via **Customize shortcuts** in Settings; UI hints read the live bindings.

---

## Settings

Open the popup's gear icon or **All settings** to configure:

- **Default target / source language** — source defaults to auto-detect.
- **When you select text** — Auto-translate, Floating icon, or Shortcut / right-click only.
- **Hold-to-translate key** — Alt, Ctrl, Shift, or Off; Firefox defaults to Ctrl.
- **Floating translation ball** — show/hide the draggable ball.
- **Excluded websites** — one domain per line; disables automatic selection and hover translation there (manual popup translation still works).
- **Theme** — System, Light, or Dark.
- **Cache & data** — view cache usage and clear all cached translations.

---

## Why it feels instantaneous

- **Two-tier cache:** 40,000-entry in-memory LRU plus 6,000 locally persisted entries, with in-flight request deduplication and a small offline mini-dictionary for common UI strings.
- **Multi-provider fallback:** on-device `Translator` API (when available) → Google Chrome-ex endpoint → `gtx` → MyMemory, with automatic recovery if a provider fails.
- **POST batching:** up to ~24 strings per request, 6 batches in parallel, newline-delimited responses with automatic bisect retry on mismatch.
- **Viewport-first prioritization:** text you can see is translated first; the rest follows in the background.
- **Whitespace-preserving text nodes** and `MutationObserver` for SPAs and dynamic content, while skipping `<code>`, `<pre>`, `<textarea>`, `contenteditable`, and `translate="no"`.

---

## Permissions & privacy

| Permission | Why it's needed |
|---|---|
| `activeTab`, `scripting`, `tabs` | Access the current tab and inject the translator UI |
| `storage` | Save your settings, ball position, and translation cache locally |
| `contextMenus` | Add "Translate / restore page" and "Translate selection" right-click items |
| `clipboardWrite`, `clipboardRead` | Copy translations and support the popup's Paste button |
| `<all_urls>` | Translate text on any website you choose |

**Privacy:** there is no analytics, no telemetry, and no account or API key required. Text you ask to translate is sent from the background worker to the translation providers listed above (or handled on-device when the browser's `Translator` API is available). The Firefox manifest declares `websiteContent` and `searchTerms` data collection permissions accordingly. Use **Excluded websites** or **Clear translation cache** for full control over your data.

---

## Development

Requirements: **Node.js** (for syntax checks and tests) and **Python 3** (for packaging). The end-to-end test also uses Microsoft Edge installed at `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe` (edit `EDGE` in `tests/verify.mjs` for another path).

```bash
# Build browser-specific folders and base archives in dist/
python scripts/build.py

# Build versioned, signed release packages in dist/releases/ (CRX3, XPI, ZIP, SHA256SUMS)
node scripts/package.mjs 1.0.0

# Static cross-browser MV3 compatibility checks (32 checks)
node tests/check-compat.mjs

# End-to-end tests in headless Edge (26 checks: ball, page, selection, hover, popup, options)
node tests/verify.mjs

# Test a built Edge package instead of the source folder
PS_TEST_ROOT=dist/edge node tests/verify.mjs
```

### Project structure

```text
manifest.json                  Chrome / Edge MV3 manifest
manifest.firefox.json          Firefox MV3 manifest
icons/                         Extension icons (16, 32, 48, 128)
src/
  shared/languages.js          65 languages, defaults, cross-browser API bridge, quick dictionary
  background/service-worker.js Batching, multi-provider translation, cache, context menus, commands
  content/content.js           DOM translation engine, floating ball, selection card, hover tooltip
  content/content.css          Host page styles
  popup/                       Toolbar popup (page toggle + live text translator)
  options/                     Settings page
scripts/build.py               Builds dist/chrome, dist/edge, dist/firefox and base archives
scripts/package.mjs            Builds versioned signed CRX3 / XPI / ZIP release packages
tests/check-compat.mjs         Static MV3 cross-browser checks
tests/verify.mjs               Headless Edge CDP end-to-end suite
tests/artifacts/               Screenshots from the test suite
dist/releases/                 Versioned, installable packages for GitHub Releases
dist/                          Built, ready-to-load packages
```

---

## Author & support

Created by **[Farouk Serkini](https://ko-fi.com/faroukserkini)**.

If Page Switcher saves you time, you can [support the project on Ko-Fi](https://ko-fi.com/faroukserkini) — thank you!

Licensed under the [MIT License](LICENSE).
