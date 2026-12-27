<div align="center">

<img src="icons/icon-128.png" alt="Site Shelf extension logo" width="112" height="112">

# Site Shelf

**Your favorite websites, organized on a beautiful liquid-glass shelf.**

[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=flat&logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![Version](https://img.shields.io/badge/version-2.1.0-7c3aed?style=flat)](manifest.json)
[![Chrome](https://img.shields.io/badge/Chrome-116%2B-4285F4?style=flat&logo=googlechrome&logoColor=white)](manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat)](LICENSE)

*Keep the sites you rely on close at hand—without losing the calm, polished feel of your browser.*

</div>

Site Shelf is a Manifest V3 browser extension for saving, organizing, and opening your go-to websites from a searchable toolbar popup, an optional on-page liquid-glass overlay, or a full-page manager.

> **Privacy by design:** your saved site list and learned preferences stay locally in `chrome.storage.local`. Site Shelf has no backend server and does not upload your collection.

## Contents

[Features](#features) · [Getting started](#getting-started) · [Using Site Shelf](#using-site-shelf) · [Adaptive auto-sort](#adaptive-auto-sort) · [Privacy and permissions](#privacy-and-permissions) · [Architecture](#architecture) · [Development](#development) · [Project structure](#project-structure) · [Contributing](#contributing) · [License](#license)

## Features

- **A shelf wherever you need it:** open the toolbar popup (**Alt+Shift+F**) or toggle the liquid-glass overlay on the active page (**Alt+Shift+S**), injected on demand via `scripting`.
- **Full manager:** add, edit, pin, group, tag, prioritize (`High`, `Normal`, `Low`), search, and filter saved sites in a dedicated tab (`manager.html`).
- **Adaptive auto-sorting:** automatically classifies ungrouped sites using built-in baseline rules and learns from your manual edits, while clearly marking suggestions with an **Auto** badge and respecting locked manual overrides.
- **Quick search & filters:** search by name, address, group, or note, and filter by group chip or dropdown.
- **Multiple sort modes:** keep pinned sites first and order the rest by **Recent first**, **Most used**, or **Auto (learned)**.
- **Icons-only popup view:** toggle compact icon-only display directly from the popup footer.
- **Add the current tab:** save the active page in one click without copying its URL.
- **Safe import & export:** back up or migrate your shelf as JSON with v2 round-trip fidelity (preserving IDs, timestamps, tags, aliases, and descriptions) and duplicate URL merging.
- **Optional audio-reactive glow:** enable an audio-reactive popup glow in Preferences (`tabCapture`, off by default).
- **Privacy-conscious rendering:** only `http://` and `https://` URLs are allowed; user-provided text is rendered safely without executable markup.
- **Automatic schema migrations:** idempotent v1 → v2 upgrades preserve legacy data and store a backup snapshot under `shelf:backup:<version>`.

## Getting started

### Install from source

This repository does not currently include a published release package. To run Site Shelf locally:

1. Clone or download this repository.
2. Open `chrome://extensions` in a Chromium-based browser (**Chrome 116 or newer** is required for `runtime.getContexts`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the repository folder.
5. Pin **Site Shelf** from the extensions menu for quick access.

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Alt+Shift+F` | Open the Site Shelf popup (`_execute_action`) |
| `Alt+Shift+S` | Toggle the on-page Site Shelf overlay (`toggle-shelf`) |

Both shortcuts can be customized at `chrome://extensions/shortcuts`.

## Using Site Shelf

### Save and open sites

- Click **Add this tab** in the popup to save the active page.
- Click **Manage** to open the full manager, where you can add an address along with an optional **Name**, **Group**, **Note**, **Tags** (comma-separated), and **Priority**.
- Click any site card to open it in a tab (opened through the background service worker).
- Use the search field or group filters to narrow your shelf.

Bare domains without a scheme are normalized to HTTPS. Unsafe schemes, credentials in URLs, and missing domains are rejected; `http://`, `https://`, `localhost`, and IPv4 addresses are supported.

### Keep the collection organized

- **Pin** important sites so they always appear above unpinned entries regardless of priority or usage.
- **Sort** unpinned sites by **Recent first**, **Most used**, or **Auto (learned)**.
- **Export / Import** JSON backups from the manager header. Duplicate URLs merge tags, aliases, and descriptions instead of silently overwriting data.
- **Deduplication** strips tracking parameters, hashes, `www.`, default ports, and trailing slashes while preserving path case.

## Adaptive auto-sort

Site Shelf includes a zero-dependency, local learning engine (`shared/autosort.js`) that runs entirely offline:

- **Cold-start defaults:** recognizes common domains and keywords across categories such as `Dev`, `AI`, `Media`, `Social`, `Work`, `Shopping`, `Reading`, and `Learning`.
- **Learns from you:** manual group, tag, and priority edits, confirmed suggestions, and site usage refine `state.learned`.
- **Transparent & reversible:** auto-sorted sites are marked with an **Auto** badge. Confirming a suggestion locks it; manual edits always win and prevent future overwrites.
- **Bootstrap from existing data:** click **Fetch learning from present data** in Preferences to scan your existing manually grouped/tagged sites.
- **Reset anytime:** click **Reset learned data** to clear learned rules without deleting your sites.

## Privacy and permissions

Site Shelf keeps your shelf data and preferences inside your browser profile using `chrome.storage.local`. There is no cloud sync or analytics.

Permissions declared in `manifest.json`:

| Permission | Purpose |
|---|---|
| `storage` | Persist shelf data, settings, learned rules, and migration backups locally. |
| `favicon` | Display favicons for saved links via the browser's favicon service. |
| `activeTab` | Read the active tab when you click **Add this tab** or invoke the overlay. |
| `scripting` | Inject the on-page Site Shelf overlay on demand when you toggle it (avoids requesting broad `tabs` or persistent host permissions). |
| `tabCapture` | Optional audio-reactive popup glow (disabled by default in Preferences). |

Notice that Site Shelf intentionally does **not** request the broad `tabs` permission.

## Architecture

- **Single writer:** `overlay/background.js` is the only file allowed to call `chrome.storage.local.set` or `chrome.tabs.create`. All mutations are serialized through a queue with a monotonic `rev` counter to prevent lost updates under concurrent operations.
- **Pure shared modules:** `shared/sites.js`, `shared/autosort.js`, and `shared/migrations.js` have zero DOM or network dependencies and load cleanly in Node.js for testing.
- **Guardrailed linting:** `scripts/lint.js` enforces manifest sanity, JS syntax checks, single-writer rules, `innerHTML` restrictions, and manager performance invariants (no heavy displacement engine or removed backdrop layers).

## Development

Site Shelf uses plain JavaScript, HTML, and CSS with **zero npm dependencies** and no build step.

### Reloading changes

1. Load the repository as an unpacked extension from `chrome://extensions`.
2. After editing files, click **Reload** on the Site Shelf card.
3. Refresh any open page where you are testing the on-page overlay.

### Lint and tests

Run the repository checks with Node.js:

```bash
npm run lint    # Syntax, manifest, single-writer & perf guardrails (scripts/lint.js)
npm test        # Unit tests via node:test (tests/*.test.js)
npm run check   # Runs lint followed by tests
```

The test suite covers URL normalization and deduplication, sorting, state normalization/quarantining, schema migrations, v2 import/export merging, adaptive auto-sort learning, and concurrent mutation serialization.

## Project structure

```text
.
├── icons/                 Extension icons (16/32/48/128 PNG) and source SVG
├── overlay/
│   ├── background.js      MV3 service worker (single storage writer & tab opener)
│   ├── content.js         On-demand content script entry point
│   ├── overlay.js         On-page liquid-glass shelf UI
│   ├── overlay.css        Overlay styling
│   ├── template.js        Static overlay DOM template
│   └── webgl-bg.js        Optional WebGL background effect for overlay
├── scripts/
│   └── lint.js            Zero-dependency syntax, manifest & architecture checks
├── shared/
│   ├── autosort.js        Adaptive auto-sorting & local preference learning
│   ├── favicon.js         Favicon URL helpers
│   ├── liquid-glass.js    Liquid-glass optical displacement effect
│   ├── migrations.js      Idempotent schema v1 -> v2 migration registry
│   ├── sites.js           URL validation, normalization, sorting & import/export
│   └── ui-client.js       UI message client for communicating with background.js
├── tests/                 Node.js unit test suite (node:test)
├── manager.html/js/css    Full collection manager & preferences
├── popup.html/js/css      Toolbar popup
├── manifest.json          MV3 extension metadata, commands & permissions
└── package.json           Zero-dependency lint & test scripts
```

## Contributing

Bug reports, accessibility feedback, and focused improvements are welcome. Before opening a pull request, please run `npm run check` and ensure all lint rules and tests pass. When sharing screenshots in issues or PRs, blur any personal site names, links, or identifying logos.

## License

Site Shelf is released under the [MIT License](LICENSE).

<div align="center">

**Make space for the sites that matter.**

</div>
