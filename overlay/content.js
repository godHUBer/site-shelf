/*
 * Site Shelf — content script.
 *
 * The only file that runs in the page's own context, and it is deliberately
 * thin. The full overlay (markup, styling, lens engine, WebGL) runs inside a
 * CLOSED shadow root, so the page cannot read it, query it, or restyle it, and
 * the overlay cannot restyle the page.
 *
 * What it does on every page:
 *   - registers a message listener for shelf:toggle / shelf:close
 *   - stores the last message so a toggle that arrives before the async modules
 *     finish injecting is not lost
 *
 * Nothing runs until a toggle arrives. No observers, no timers, no DOM writes
 * at page load.
 *
 * ISOLATED world: this shares the DOM but not the JS context with the page, so
 * window.SiteLogic etc. are visible only to extension scripts.
 */
(function () {
  'use strict';

  if (window.__siteShelfInjected) return;
  window.__siteShelfInjected = true;

  function ready() {
    return Boolean(window.__siteShelf && typeof window.__siteShelf.toggle === 'function');
  }

  function deliver(message) {
    if (!ready()) return false;
    if (message.type === 'shelf:toggle') window.__siteShelf.toggle();
    else if (message.type === 'shelf:close') window.__siteShelf.close();
    return true;
  }

  try {
    chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
      if (!message || typeof message.type !== 'string') return;
      if (message.type !== 'shelf:toggle' && message.type !== 'shelf:close') return;

      var handled = deliver(message);
      // Respond synchronously, so do not return true (that would keep the
      // message channel open waiting for a reply that never comes).
      sendResponse({ ok: true, ready: handled });
    });
  } catch (e) {
    // Without a runtime the overlay is inert; fail quietly rather than
    // throwing into the page's console.
  }
})();
