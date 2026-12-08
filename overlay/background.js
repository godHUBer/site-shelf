/*
 * Site Shelf — background service worker.
 *
 * Owns the privileged actions the content script must not perform directly:
 * opening tabs and reading the active tab. Keeping them here means the content
 * script never needs the tabs permission's reach on its own.
 *
 * Also handles the toolbar click and the keyboard command, which is how the
 * overlay is summoned.
 */
'use strict';

const MSG = {
  TOGGLE: 'shelf:toggle',
  CLOSE: 'shelf:close',
  OPEN: 'shelf:open',
  CURRENT_TAB: 'shelf:currentTab',
  MANAGE: 'shelf:manage'
};

const injectingTabs = new Set();
let cachedOverlayCss = null;

/** Load and cache the overlay stylesheet so it can be injected into the shadow root. */
async function getOverlayCss() {
  if (cachedOverlayCss !== null) return cachedOverlayCss;
  const cssUrl = chrome.runtime.getURL('overlay/overlay.css');
  const res = await fetch(cssUrl);
  if (!res.ok) throw new Error('Could not load overlay.css: ' + res.status);
  cachedOverlayCss = await res.text();
  return cachedOverlayCss;
}

/** Send a message to the content script in a tab, returning its reply or null. */
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    // No content script: brave:// or chrome:// pages, the web store, PDF
    // viewer, or a page loaded before the extension was installed.
    return null;
  }
}

/** Open (or focus) the full-tab manager page when the overlay cannot run on the active tab. */
async function openManager() {
  const managerUrl = chrome.runtime.getURL('manager.html');
  try {
    const tabs = await chrome.tabs.query({ url: managerUrl });
    if (tabs && tabs.length > 0) {
      const existing = tabs[0];
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId != null) {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      return;
    }
  } catch (err) { /* fall through */ }

  try {
    await chrome.runtime.openOptionsPage();
  } catch (err) {
    await chrome.tabs.create({ url: managerUrl, active: true });
  }
}

/** Inject the overlay CSS and modules on demand, in order, then dispatch the toggle. */
async function injectAndSend(tab) {
  if (!tab || !tab.id) return false;
  if (tab.url && !/^https?:|^file:/i.test(tab.url)) return false;
  if (injectingTabs.has(tab.id)) return true;

  injectingTabs.add(tab.id);
  try {
    // Hand the stylesheet to the shadow root BEFORE overlay.js mounts it.
    try {
      const css = await getOverlayCss();
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (text) => { window.__SHELF_CSS__ = text; },
        args: [css]
      });
    } catch (err) {
      console.warn('[Site Shelf] could not inject on this page:', err.message);
      return false;
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: [
          'overlay/content.js',
          'shared/sites.js',
          'shared/favicon.js',
          'shared/liquid-glass.js',
          'overlay/template.js',
          'overlay/webgl-bg.js',
          'overlay/overlay.js'
        ]
      });
    } catch (err) {
      console.warn('[Site Shelf] could not inject on this page:', err.message);
      return false;
    }

    const reply = await sendToTab(tab.id, { type: MSG.TOGGLE });
    return Boolean(reply && reply.ok);
  } finally {
    injectingTabs.delete(tab.id);
  }
}

/** The toolbar icon and the keyboard shortcut both land here. */
async function toggleOnTab(tab) {
  if (!tab) {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tab = tabs && tabs[0];
  }
  if (!tab || !tab.id) {
    await openManager();
    return;
  }

  const reply = await sendToTab(tab.id, { type: MSG.TOGGLE });
  if (reply && reply.ready) return;

  const injected = await injectAndSend(tab);
  if (!injected) {
    await openManager();
  }
}

chrome.action.onClicked.addListener((tab) => {
  toggleOnTab(tab).catch((err) => console.warn('[Site Shelf]', err.message));
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-shelf') {
    toggleOnTab(null).catch((err) => console.warn('[Site Shelf]', err.message));
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;

  // Open a saved site in a new tab, then dismiss the shelf everywhere.
  if (message.type === MSG.OPEN && typeof message.url === 'string') {
    openSavedUrl(message.url, sender)
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Report the active tab so "Add this tab" can save it.
  if (message.type === MSG.CURRENT_TAB) {
    if (sender && sender.tab && sender.tab.url) {
      sendResponse({ url: sender.tab.url || '', title: sender.tab.title || '' });
      return;
    }
    chrome.tabs.query({ active: true, lastFocusedWindow: true })
      .then((tabs) => {
        const tab = tabs && tabs[0];
        sendResponse(tab ? { url: tab.url || '', title: tab.title || '' } : null);
      })
      .catch(() => sendResponse(null));
    return true;
  }

  if (message.type === MSG.MANAGE) {
    openManager()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

/**
 * Validate before opening. Never trust the renderer: a compromised overlay must
 * not be able to hand us a javascript: URL and have us open it.
 */
async function openSavedUrl(url, sender) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  await chrome.tabs.create({ url: parsed.href, active: true });

  // Close the shelf in the tab it was opened from.
  if (sender && sender.tab && sender.tab.id) {
    await sendToTab(sender.tab.id, { type: MSG.CLOSE });
  }
  return true;
}
