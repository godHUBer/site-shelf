/*
 * Site Shelf — overlay template.
 *
 * The shadow-root markup, kept as a module rather than a fetched HTML file so
 * the content script never depends on an async request that could fail or race
 * with the first toggle. Styling lives in overlay.css; both are injected into a
 * closed shadow root.
 *
 * Sanitising note: this string is static and contains no interpolated user data.
 * All site titles, notes and URLs are inserted later with textContent.
 */
(function () {
  'use strict';
  window.ShelfTemplate = `<!-- Everything lives inside this host so page styles cannot leak in. -->
  <div id="shelf-layer" class="shelf-layer" data-state="closed" aria-hidden="true">
    <div class="shelf-scrim" data-close="scrim"></div>

    <!-- The refracting panel. Never transformed: a url() backdrop-filter
         distorts its own coordinate space if the element is scaled or rotated. -->
    <div class="shelf-panel lg-glass" id="shelf-panel" role="dialog" aria-modal="true" aria-labelledby="shelf-title">
      <div class="shelf-sheen" aria-hidden="true"></div>
      <div class="shelf-caustic" aria-hidden="true"></div>

      <header class="shelf-head">
        <div class="shelf-titles">
          <h1 id="shelf-title">Site Shelf</h1>
          <p class="shelf-sub" id="shelf-sub">Your important sites</p>
        </div>
        <button class="shelf-icon-btn" id="shelf-close" type="button" aria-label="Close shelf" title="Close (Esc)">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M6 6l12 12M18 6L6 18"></path>
          </svg>
        </button>
      </header>

      <div class="shelf-search">
        <svg class="shelf-search-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="10.5" cy="10.5" r="6.5"></circle>
          <path d="M15.5 15.5 21 21"></path>
        </svg>
        <label class="sr-only" for="shelf-query">Search sites</label>
        <input id="shelf-query" type="search" placeholder="Search your shelf" autocomplete="off" spellcheck="false">
        <kbd class="shelf-kbd" id="shelf-esc-hint">esc</kbd>
      </div>

      <nav class="shelf-chips" id="shelf-chips" aria-label="Filter by group"></nav>

      <div class="shelf-grid" id="shelf-grid" aria-live="polite"></div>

      <footer class="shelf-foot">
        <button class="shelf-ghost" id="shelf-add-current" type="button">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"></path></svg>
          Add this tab
        </button>
        <span class="shelf-spacer"></span>
        <button class="shelf-ghost" id="shelf-manage" type="button">Manage</button>
      </footer>
    </div>

    <div class="shelf-toast" id="shelf-toast" role="status" aria-live="polite" hidden></div>
  </div>`;
})();
