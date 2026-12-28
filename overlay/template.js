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

    <div class="shelf-panel" id="shelf-panel" role="dialog" aria-modal="true" aria-labelledby="shelf-title">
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
        <input id="shelf-query" type="search" placeholder="Search or ask (e.g. unused python)" autocomplete="off" spellcheck="false" title="Natural-language search with TF-IDF &amp; fuzzy matching. Press Enter on commands like: move unused python to Learning, archive unused, sort recently opened">
        <kbd class="shelf-kbd" id="shelf-esc-hint">esc</kbd>
      </div>

      <nav class="shelf-chips" id="shelf-chips" aria-label="Filter by group"></nav>

      <div class="shelf-grid" id="shelf-grid" aria-live="polite"></div>

      <footer class="shelf-foot">
        <div class="shelf-foot-actions">
          <button class="shelf-ghost" id="shelf-add-current" type="button">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"></path></svg>
            Add this tab
          </button>
          <button class="shelf-ghost shelf-toggle" id="shelf-icons-only" type="button" aria-pressed="false">
            Only show icons
          </button>
        </div>
        <span class="shelf-spacer"></span>
        <button class="shelf-ghost" id="shelf-manage" type="button">Manage</button>
      </footer>
    </div>

    <div class="shelf-ctx-menu" id="shelf-ctx-menu" role="menu" hidden>
      <button class="shelf-ctx-item" id="shelf-ctx-pin" type="button" role="menuitem">Pin</button>
      <button class="shelf-ctx-item" id="shelf-ctx-edit" type="button" role="menuitem">Edit</button>
      <button class="shelf-ctx-item danger" id="shelf-ctx-delete" type="button" role="menuitem">Delete</button>
    </div>

    <div class="shelf-edit-backdrop" id="shelf-edit-backdrop" hidden>
      <form class="shelf-edit-dialog" id="shelf-edit-form" novalidate role="dialog" aria-modal="true" aria-labelledby="shelf-edit-title">
        <h2 id="shelf-edit-title">Edit site</h2>
        <div class="shelf-edit-field">
          <label for="se-title">Name</label>
          <input id="se-title" type="text" maxlength="120" autocomplete="off">
        </div>
        <div class="shelf-edit-field">
          <label for="se-url">Address</label>
          <input id="se-url" type="text" autocomplete="off" spellcheck="false" required>
        </div>
        <div class="shelf-edit-row">
          <div class="shelf-edit-field">
            <label for="se-group">Group</label>
            <input id="se-group" type="text" maxlength="40" autocomplete="off">
          </div>
          <div class="shelf-edit-field shelf-edit-compact">
            <label for="se-priority">Priority</label>
            <select id="se-priority">
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="low">Low</option>
            </select>
          </div>
        </div>
        <div class="shelf-edit-field">
          <label for="se-tags">Tags <span class="shelf-edit-opt">(comma-separated)</span></label>
          <input id="se-tags" type="text" maxlength="240" autocomplete="off">
        </div>
        <div class="shelf-edit-field">
          <label for="se-note">Note</label>
          <input id="se-note" type="text" maxlength="500" autocomplete="off">
        </div>
        <p class="shelf-edit-error" id="shelf-edit-error" role="alert" hidden></p>
        <div class="shelf-edit-actions">
          <button class="shelf-ghost" id="shelf-edit-cancel" type="button">Cancel</button>
          <button class="shelf-ghost shelf-primary" id="shelf-edit-save" type="submit">Save</button>
        </div>
      </form>
    </div>

    <div class="shelf-toast" id="shelf-toast" role="status" aria-live="polite" hidden></div>
  </div>`;
})();
