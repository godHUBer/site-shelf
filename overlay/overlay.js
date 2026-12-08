/*
 * Site Shelf — overlay controller.
 *
 * Runs inside a closed shadow root so page CSS cannot touch it and our CSS
 * cannot leak out. Responsibilities:
 *
 *   - mount the liquid glass panel and attach the lens
 *   - pointer-driven 3D tilt on the CARDS only (never the refracting panel,
 *     because transform + url() backdrop-filter breaks the lens geometry)
 *   - optional WebGL caustics behind the glass, off by default on weak GPUs
 *   - focus trap, Esc to close, arrow-key navigation
 *   - respect prefers-reduced-motion and prefers-reduced-transparency
 *
 * Data comes from chrome.storage.local through the same SiteLogic module the
 * manager page uses, so there is one source of truth for validation.
 */
(function () {
  'use strict';

  if (window.__siteShelfOverlayLoaded) return;
  window.__siteShelfOverlayLoaded = true;

  var L = window.SiteLogic;
  var LG = window.LiquidGlass;
  var MAX_CARDS = 300;

  var host = null;
  var shadow = null;
  var ui = {};
  var lens = null;
  var webgl = null;
  var state = L.emptyState();
  var activeGroup = '';
  var isOpen = false;
  var lastFocused = null;
  var toastTimer = null;
  var openTimer = null;
  var closeTimer = null;

  /**
   * matchMedia is not universal (older engines, some test environments). A
   * missing media-query API must never take the whole overlay down, so fall
   * back to a stub that reports "preference not set".
   */
  function mql(query) {
    try {
      if (typeof window.matchMedia === 'function') return window.matchMedia(query);
    } catch (e) { /* fall through */ }
    return {
      matches: false,
      media: query,
      addEventListener: function () {},
      removeEventListener: function () {},
      addListener: function () {},
      removeListener: function () {}
    };
  }

  var reducedMotion = mql('(prefers-reduced-motion: reduce)');
  var reducedTransparency = mql('(prefers-reduced-transparency: reduce)');

  /* ------------------------------------------------------------- storage */

  function loadState() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get('state', function (data) {
          if (chrome.runtime.lastError) {
            resolve(L.emptyState());
            return;
          }
          resolve(L.normalizeState(data && data.state));
        });
      } catch (e) {
        resolve(L.emptyState());
      }
    });
  }

  /* ----------------------------------------------------------------- ui */

  function toast(message) {
    if (!ui.toast) return;
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    void ui.toast.offsetHeight;
    ui.toast.dataset.visible = 'true';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      ui.toast.dataset.visible = 'false';
      setTimeout(function () { ui.toast.hidden = true; }, 220);
    }, 2000);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '');
    } catch (e) {
      return '';
    }
  }

  /* --------------------------------------------------------------- cards */

  function buildCard(site) {
    var card = document.createElement('button');
    card.type = 'button';
    card.className = 'site-card';
    card.dataset.url = site.url;
    card.setAttribute('aria-label', 'Open ' + site.title);

    var top = document.createElement('span');
    top.className = 'site-card-top';

    var icon = document.createElement('img');
    icon.className = 'site-favicon';
    icon.alt = '';
    icon.loading = 'lazy';
    icon.referrerPolicy = 'no-referrer';
    icon.src = window.Favicon ? window.Favicon.src(site.url, site.title, 64) : '';

    var letter = document.createElement('span');
    letter.className = 'site-letter';
    letter.textContent = (site.title || '?').charAt(0).toUpperCase() || '?';
    letter.hidden = true;

    icon.addEventListener('error', function () {
      icon.hidden = true;
      letter.hidden = false;
    });

    top.appendChild(icon);
    top.appendChild(letter);

    if (site.pinned) {
      var pin = document.createElement('span');
      pin.className = 'site-pin';
      pin.setAttribute('aria-hidden', 'true');
      top.appendChild(pin);
    }

    var name = document.createElement('span');
    name.className = 'site-name';
    name.textContent = site.title;

    card.appendChild(top);
    card.appendChild(name);

    if (site.note) {
      var note = document.createElement('span');
      note.className = 'site-note';
      note.textContent = site.note;
      card.appendChild(note);
    }

    var hostLabel = document.createElement('span');
    hostLabel.className = 'site-host';
    hostLabel.textContent = hostOf(site.url);
    card.appendChild(hostLabel);

    card.addEventListener('click', function () {
      openUrl(site.url);
    });

    attachTilt(card);
    return card;
  }

  function emptyState(kind) {
    var box = document.createElement('div');
    box.className = 'shelf-empty';
    var strong = document.createElement('strong');
    var text = document.createElement('span');

    if (kind === 'empty') {
      strong.textContent = 'Your shelf is empty';
      text.textContent = 'Add the sites you open every day, or use “Add this tab”.';
    } else {
      strong.textContent = 'Nothing matches';
      text.textContent = 'Try a different word, or clear the search.';
    }

    box.appendChild(strong);
    box.appendChild(text);
    return box;
  }

  function renderChips() {
    var groups = L.groupNames(state.sites);
    ui.chips.textContent = '';

    if (!groups.length) return;

    var options = [{ id: '', label: 'All' }].concat(
      groups.map(function (g) { return { id: g, label: g }; })
    );

    options.forEach(function (opt) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'shelf-chip';
      chip.textContent = opt.label;
      chip.setAttribute('aria-pressed', String(activeGroup === opt.id));
      chip.addEventListener('click', function () {
        activeGroup = opt.id;
        render();
      });
      ui.chips.appendChild(chip);
    });
  }

  function render() {
    renderChips();

    ui.sub.textContent = state.sites.length === 1
      ? '1 site on your shelf'
      : state.sites.length + ' sites on your shelf';

    var query = ui.query ? ui.query.value : '';
    var visible = L.filterSites(state.sites, { query: query, group: activeGroup });
    ui.grid.textContent = '';

    if (!state.sites.length) {
      ui.grid.appendChild(emptyState('empty'));
      return;
    }
    if (!visible.length) {
      ui.grid.appendChild(emptyState('no-match'));
      return;
    }

    var shown = visible.slice(0, MAX_CARDS);
    var showGroups = !query.trim() && !activeGroup && L.groupNames(visible).length > 0;

    if (!showGroups) {
      var cards = document.createElement('div');
      cards.className = 'shelf-cards';
      shown.forEach(function (site) { cards.appendChild(buildCard(site)); });
      ui.grid.appendChild(cards);
    } else {
      var order = [];
      var buckets = new Map();
      shown.forEach(function (site) {
        var key = site.group || '';
        if (!buckets.has(key)) { buckets.set(key, []); order.push(key); }
        buckets.get(key).push(site);
      });
      order.forEach(function (key) {
        var head = document.createElement('div');
        head.className = 'shelf-group-head';
        head.textContent = key || 'Ungrouped';
        ui.grid.appendChild(head);

        var cards = document.createElement('div');
        cards.className = 'shelf-cards';
        buckets.get(key).forEach(function (site) { cards.appendChild(buildCard(site)); });
        ui.grid.appendChild(cards);
      });
    }
  }

  /* ----------------------------------------------------------------- 3D */

  /**
   * Pointer tilt for a single card. Writes CSS custom properties rather than
   * transforms, so the hover transition stays smooth and one rAF per card
   * keeps it off the main thread's critical path.
   */
  function attachTilt(card) {
    if (reducedMotion.matches) return;

    var pending = null;
    var rafId = null;

    function onMove(event) {
      pending = event;
      if (rafId) return;
      rafId = requestAnimationFrame(function () {
        rafId = null;
        var ev = pending;
        if (!ev) return;
        pending = null;

        var rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        var px = (ev.clientX - rect.left) / rect.width;
        var py = (ev.clientY - rect.top) / rect.height;

        // Clamp to +/-10deg so cards tilt without ever reading as broken.
        var ry = (px - 0.5) * 20;
        var rx = (0.5 - py) * 20;

        card.style.setProperty('--rx', rx.toFixed(2) + 'deg');
        card.style.setProperty('--ry', ry.toFixed(2) + 'deg');
        card.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
        card.style.setProperty('--my', (py * 100).toFixed(1) + '%');
      });
    }

    function onLeave() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      pending = null;
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
    }

    card.addEventListener('pointermove', onMove);
    card.addEventListener('pointerleave', onLeave);
    card.addEventListener('blur', onLeave);
  }

  /** The panel's specular highlight follows the pointer, cheaply. */
  function attachPanelSheen() {
    if (reducedMotion.matches) return;
    var panel = ui.panel;
    var pending = null;
    var scheduled = null;

    panel.addEventListener('pointermove', function (event) {
      pending = event;
      if (scheduled) return;
      scheduled = requestAnimationFrame(function () {
        scheduled = null;
        if (!pending) return;
        var rect = panel.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        var x = ((pending.clientX - rect.left) / rect.width) * 100;
        var y = ((pending.clientY - rect.top) / rect.height) * 100;
        panel.style.setProperty('--sheen-x', x.toFixed(1) + '%');
        panel.style.setProperty('--sheen-y', y.toFixed(1) + '%');
        pending = null;
      });
    });
  }

  /* -------------------------------------------------------------- actions */

  function openUrl(url) {
    try {
      chrome.runtime.sendMessage({ type: 'shelf:open', url: url }, function () {
        // The background page closes the overlay for us after opening.
        if (chrome.runtime.lastError) {
          // No background listener (e.g. preview): fall back to window.open.
          window.open(url, '_blank', 'noopener');
        }
      });
      close();
    } catch (e) {
      window.open(url, '_blank', 'noopener');
      close();
    }
  }

  async function addCurrentTab() {
    if (!ui.addCurrent) return;
    ui.addCurrent.disabled = true;
    try {
      var current = await new Promise(function (resolve) {
        try {
          chrome.runtime.sendMessage({ type: 'shelf:currentTab' }, function (response) {
            resolve(chrome.runtime.lastError ? null : response);
          });
        } catch (e) {
          resolve(null);
        }
      });

      if (!current || !current.url) {
        toast('No page to add here.');
        return;
      }

      var result = L.addSite(state, { url: current.url, title: current.title });
      if (result.error) {
        toast(result.error);
        return;
      }
      state = result.state;
      await new Promise(function (resolve) {
        chrome.storage.local.set({ state: state }, resolve);
      });
      ui.query.value = '';
      activeGroup = '';
      render();
      toast('Added “' + result.site.title + '”');
    } finally {
      ui.addCurrent.disabled = false;
    }
  }

  /* ---------------------------------------------------------------- mount */

  function mount() {
    if (host) return;

    // Clean up any orphaned host left behind by an earlier extension reload.
    var stale = document.getElementById('site-shelf-host');
    if (stale) stale.remove();

    host = document.createElement('div');
    host.id = 'site-shelf-host';
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
    shadow = host.attachShadow({ mode: 'closed' });

    // CSS is injected by the background script (window.__SHELF_CSS__).
    // Prefer adoptedStyleSheets so strict page style-src CSP never blocks it.
    if (window.__SHELF_CSS__) {
      var applied = false;
      if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
        try {
          var sheet = new CSSStyleSheet();
          sheet.replaceSync(window.__SHELF_CSS__);
          shadow.adoptedStyleSheets = [sheet];
          applied = true;
        } catch (e) { /* fall back to <style> */ }
      }
      if (!applied) {
        var style = document.createElement('style');
        style.textContent = window.__SHELF_CSS__;
        shadow.appendChild(style);
      }
    }

    var template = document.createElement('template');
    template.innerHTML = window.ShelfTemplate || '';
    shadow.appendChild(template.content.cloneNode(true));

    (document.documentElement || document.body).appendChild(host);

    ui.layer = shadow.querySelector('#shelf-layer');
    ui.panel = shadow.querySelector('#shelf-panel');
    ui.grid = shadow.querySelector('#shelf-grid');
    ui.chips = shadow.querySelector('#shelf-chips');
    ui.query = shadow.querySelector('#shelf-query');
    ui.close = shadow.querySelector('#shelf-close');
    ui.toast = shadow.querySelector('#shelf-toast');
    ui.addCurrent = shadow.querySelector('#shelf-add-current');
    ui.sub = shadow.querySelector('#shelf-sub');
    ui.manage = shadow.querySelector('#shelf-manage');

    // Capability classes drive the CSS fallbacks.
    if (!LG.supportsFrost()) ui.panel.classList.add('no-frost');
    if (reducedTransparency.matches) ui.layer.classList.add('no-transparency');
    if (reducedMotion.matches) ui.layer.classList.add('no-motion');

    ui.close.addEventListener('click', function () { close(); });
    shadow.querySelector('[data-close="scrim"]').addEventListener('click', function () { close(); });

    ui.query.addEventListener('input', render);
    ui.query.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        var first = ui.grid.querySelector('.site-card');
        if (first) first.click();
      } else if (event.key === 'Escape') {
        if (ui.query.value) {
          ui.query.value = '';
          render();
        } else {
          close();
        }
      } else if (event.key === 'ArrowDown') {
        var first = ui.grid.querySelector('.site-card');
        if (first) { event.preventDefault(); first.focus(); }
      }
    });

    ui.addCurrent.addEventListener('click', addCurrentTab);

    ui.manage.addEventListener('click', function () {
      try {
        chrome.runtime.sendMessage({ type: 'shelf:manage' });
      } catch (e) { /* ignore */ }
      close();
    });

    // Arrow-key movement between cards, like a grid.
    ui.grid.addEventListener('keydown', function (event) {
      var cards = Array.prototype.slice.call(ui.grid.querySelectorAll('.site-card'));
      var index = cards.indexOf(shadow.activeElement || document.activeElement);
      if (index === -1) return;

      var columns = 1;
      var cardsParent = cards[index].parentNode;
      if (cardsParent) {
        columns = Math.max(1, Math.round(cardsParent.getBoundingClientRect().width /
          (cards[index].getBoundingClientRect().width + 12)));
      }

      var next = -1;
      if (event.key === 'ArrowRight') next = index + 1;
      else if (event.key === 'ArrowLeft') next = index - 1;
      else if (event.key === 'ArrowDown') next = index + columns;
      else if (event.key === 'ArrowUp') next = index - columns;

      if (next >= 0 && next < cards.length) {
        event.preventDefault();
        cards[next].focus();
      }
    });

    attachPanelSheen();
    document.addEventListener('keydown', onDocumentKeydown, true);
  }

  function onDocumentKeydown(event) {
    if (!isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      trapFocus(event);
    }
  }

  function trapFocus(event) {
    var focusable = shadow.querySelectorAll(
      'button:not([disabled]), input, [tabindex]:not([tabindex="-1"])'
    );
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    var active = shadow.activeElement;

    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------ open/close */

  async function open() {
    if (isOpen) return;

    clearTimeout(closeTimer);
    clearTimeout(openTimer);
    mount();
    isOpen = true;
    lastFocused = document.activeElement;

    state = await loadState();
    if (!isOpen) return;
    render();

    host.style.pointerEvents = 'auto';
    ui.layer.setAttribute('aria-hidden', 'false');
    ui.layer.dataset.state = 'opening';

    // Kick the transition on the next frame so the entrance actually animates.
    requestAnimationFrame(function () {
      if (!isOpen) return;
      ui.layer.dataset.state = 'open';

      // Start the caustic field only once the panel is on screen.
      if (!reducedMotion.matches && !webgl) {
        try {
          webgl = window.ShelfWebGL.create(ui.layer);
        } catch (e) {
          webgl = null;
        }
      }

      // Geometry is only valid after layout settles. Attaching here, with the
      // panel at its final transform, is what keeps the lens from going crooked.
      openTimer = setTimeout(function () {
        if (!isOpen) return;
        if (!lens) lens = LG.attach(ui.panel, { bezel: 34, scale: 34 });
        else lens.update(true);
      }, 420);

      ui.query.focus();
    });
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    clearTimeout(openTimer);
    clearTimeout(closeTimer);

    host.style.pointerEvents = 'none';
    ui.layer.dataset.state = 'closing';
    closeTimer = setTimeout(function () {
      if (isOpen) return;
      ui.layer.dataset.state = 'closed';
      ui.layer.setAttribute('aria-hidden', 'true');

      // Release the GPU context: a per-tab WebGL context held open forever is
      // exactly how you hit the context limit after a few dozen tabs.
      if (webgl) {
        try { webgl.destroy(); } catch (e) { /* ignore */ }
        webgl = null;
      }
      if (ui.grid) ui.grid.textContent = '';
      if (lastFocused && typeof lastFocused.focus === 'function') {
        try { lastFocused.focus(); } catch (e) { /* ignore */ }
      }
    }, 240);
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  /* -------------------------------------------------------------- storage sync */

  // Keep an open shelf in sync when the manager page edits the list.
  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (!isOpen || area !== 'local' || !changes.state) return;
      var fresh = L.normalizeState(changes.state.newValue);
      if (JSON.stringify(fresh) === JSON.stringify(state)) return;
      state = fresh;
      render();
    });
  } catch (e) { /* ignore */ }

  // Public hook for the content script.
  window.__siteShelf = { open: open, close: close, toggle: toggle };
})();
