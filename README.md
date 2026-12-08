<div align="center">

<img src="icons/icon-128.png" alt="Site Shelf extension logo" width="112" height="112">

# Site Shelf

**Your favorite websites, organized on a beautiful liquid-glass shelf.**

[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=flat&logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![Version](https://img.shields.io/badge/version-2.0.0-7c3aed?style=flat)](manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat)](LICENSE)

*Keep the sites you rely on close at hand—without losing the calm, polished feel of your browser.*

</div>

Site Shelf is a browser extension for saving and opening your go-to websites from a searchable popup or an optional on-page shelf. Organize links into groups, pin favorites, and keep your collection in your browser profile.

> **Privacy by design:** your saved site list is stored locally with the browser's extension storage. Site Shelf does not upload your collection to a Site Shelf server.

## Contents

[Features](#features) · [Getting started](#getting-started) · [Using Site Shelf](#using-site-shelf) · [Privacy and permissions](#privacy-and-permissions) · [Development](#development) · [Project structure](#project-structure) · [Contributing](#contributing) · [License](#license)

## Screenshots

The screenshots below show the popup and full manager. Saved site names and addresses, along with a few identifying site icons, have been selectively blurred for privacy while keeping the interface visible.

<p align="center">
  <img src="docs/screenshots/site-manager-redacted.png" alt="Site Shelf manager with saved site details blurred" width="780">
</p>

<p align="center"><em>Full manager: add, search, group, edit, pin, import, and export saved sites.</em></p>

| Popup: icon shelf | Popup: compact cards |
|---|---|
| <img src="docs/screenshots/popup-icons-redacted.png" alt="Site Shelf popup showing a blurred icon grid" width="240"> | <img src="docs/screenshots/popup-cards-redacted.png" alt="Site Shelf popup showing blurred site cards" width="240"> |

| Popup: focused site | Popup: icons-only view |
|---|---|
| <img src="docs/screenshots/popup-focused-redacted.png" alt="Site Shelf popup with a selected, blurred site card" width="240"> | <img src="docs/screenshots/popup-icons-only-redacted.png" alt="Site Shelf popup with blurred icons-only grid" width="240"> |

## Features

- **A shelf wherever you need it:** open the browser action popup or toggle the liquid-glass shelf over a page.
- **Quick search:** find saved sites by name, address, group, or note.
- **Groups and pins:** organize sites into collections and keep important links easy to reach.
- **Add the current tab:** save the page you're on without copying its address.
- **Custom details:** give a site a name, group, and optional note.
- **Usage-aware ordering:** frequently and recently opened sites rise naturally in the list.
- **Import and export:** back up your shelf as JSON or move it to another browser profile.
- **Privacy-conscious rendering:** saved links are restricted to HTTP(S); user-provided text is rendered as text rather than executable markup.
- **Thoughtful accessibility:** keyboard-friendly controls and support for reduced-motion preferences.

## Getting started

### Install from source

This repository does not currently include a published release package. To try the extension locally:

1. Clone or download this repository.
2. Open `chrome://extensions` in a Chromium-based browser.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select the repository folder.
5. Pin **Site Shelf** from the extensions menu for quick access.

The manifest declares Chrome 104 or newer. Browser support can vary for Chromium-based browsers and individual extension APIs.

### Open your shelf

Click the Site Shelf toolbar button to open the popup. From a web page, use the extension's **Open Site Shelf** command (default: **Alt+Shift+S**) to toggle the on-page shelf when available. The shortcut can be changed in the browser's Extensions keyboard-shortcut settings.

## Using Site Shelf

### Save and open sites

- Choose **Add this tab** in the popup to save the active page.
- Use **Manage** to open the full manager, where you can add an address and optionally set its display name, group, and note.
- Click a card to open its website in a tab.
- Use the search field or group filters to narrow the shelf.

Addresses without a scheme are treated as HTTPS. Only `http://` and `https://` addresses are accepted; browser-internal pages and other URL schemes are not saved as sites.

### Keep the collection organized

Pin favorites, edit site details, and group related links. The manager supports searching and filtering, along with JSON import and export for backups. Review imported data before relying on it; imported addresses are validated before they are stored.

## Privacy and permissions

Site Shelf is designed to keep your saved collection in the current browser profile. The extension uses `chrome.storage.local` for its shelf data; it does not provide a cloud-sync service.

The extension requests these permissions in `manifest.json`:

| Permission | Purpose |
|---|---|
| `storage` | Save the shelf and popup preferences locally in the browser profile. |
| `favicon` | Display site icons for saved links. Icon availability depends on the browser and the site. |
| `activeTab` | Read the active tab when you explicitly add the current page. |
| `tabCapture` | Support the popup's optional tab-audio visualizer experience. |

Site favicons are retrieved through the browser's favicon facility. Opening a site navigates to the URL you chose. As with any browser extension, review the source and permissions before installing if you have additional privacy requirements.

## Development

Site Shelf is built with plain JavaScript, HTML, and CSS; no package installation or build step is required for the current source tree.

1. Load the repository as an unpacked extension using the steps above.
2. After editing files, reload the extension from `chrome://extensions`.
3. Refresh any page where the on-page shelf is being tested.

Core site-data logic lives in `shared/sites.js` and can also be loaded by Node-based tests. There is no formal test or lint command configured in this repository at present.

## Project structure

```text
.
├── icons/                 Extension icons and source SVG
├── overlay/               On-page shelf, overlay styling, and glass effects
├── shared/                Site validation, favicon helpers, shared effects
├── manager.html/js/css    Full collection manager
├── popup.html/js/css      Toolbar popup
└── manifest.json           Extension metadata and permissions
```

## Contributing

Bug reports, accessibility feedback, and focused improvements are welcome. Please include the browser and version, steps to reproduce, and—if relevant—a screenshot with any personal site names, links, or identifying logos blurred before sharing.

## License

Site Shelf is released under the [MIT License](LICENSE).

<div align="center">

**Make space for the sites that matter.**

</div>
