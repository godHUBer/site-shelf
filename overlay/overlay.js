/*
 * Site Shelf — overlay controller (lightweight, synced icon mode).
 *
 * Runs inside a closed shadow root so page CSS cannot touch it and our CSS
 * cannot leak out. Uses the single-writer mutation gateway via ShelfClient.
 */
(function () {
  'use strict';

  if (window.__siteShelfOverlayLoaded) return;
  window.__siteShelfOverlayLoaded = true;

  var L = window.SiteLogic;
  var C = window.ShelfClient;
  var MAX_CARDS = 300;

  var host = null;
  var shadow = null;
  var ui = {};
  var webgl = null;
  var state = L.emptyState();
  var activeGroup = '';
  var iconsOnly = false;
  var pendingPref = null;
  var searchTimer = null;
  var isOpen = false;
  var lastFocused = null;
  var toastTimer = null;
  var closeTimer = null;
  var ctxSite = null;
  var editingSiteId = null;

  function mql(query) {
    try {
      if (typeof window.matchMedia === 'function') return window.matchMedia(query);
    } catch (e) { /* fall through */ }
    return { matches: false, media: query };
  }

  var reducedMotion = mql('(prefers-reduced-motion: reduce)');
  var reducedTransparency = mql('(prefers-reduced-transparency: reduce)');

  /* ------------------------------------------------------------- storage */

  function loadState() {
    return C.readStorage(['state', 'iconsOnly']).then(function (data) {
      var raw = data && data.state;
      var hasExplicit = Boolean(
        raw && raw.settings && typeof raw.settings.iconsOnly === 'boolean'
      );
      var normalized = L.normalizeState(raw).state;
      iconsOnly = hasExplicit
        ? raw.settings.iconsOnly
        : Boolean(data && data.iconsOnly);
      return normalized;
    }).catch(function () {
      return L.emptyState();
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
      setTimeout(function () { ui.toast.hidden = true; }, 180);
    }, 2000);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '');
    } catch (e) {
      return '';
    }
  }

  function supportsFrost() {
    try {
      return (
        typeof CSS !== 'undefined' &&
        CSS.supports &&
        (CSS.supports('backdrop-filter', 'blur(1px)') ||
          CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))
      );
    } catch (e) {
      return false;
    }
  }

  function syncIconModeUI() {
    if (ui.grid && ui.grid.classList) ui.grid.classList.toggle('icons-only', iconsOnly);
    if (ui.iconsOnly) ui.iconsOnly.setAttribute('aria-pressed', String(iconsOnly));
  }

  function getGridCols(container, card) {
    if (!container || !card) return 1;
    var gap = 10;
    var cw = card.getBoundingClientRect().width;
    if (!cw || cw <= 0) return 1;
    // Measure unexpanded column width (fallback to 64px in icons-only mode).
    var baseW = iconsOnly ? 64 : cw;
    return Math.max(1, Math.floor((container.getBoundingClientRect().width + gap) / (baseW + gap)));
  }

  var flipTimers = new WeakMap();

  function flipGrid(parent, mutate) {
    if (!parent || reducedMotion.matches) {
      mutate();
      return;
    }
    var cards = Array.prototype.slice.call(parent.querySelectorAll('.site-card'));
    var before = cards.map(function (c) {
      var r = c.getBoundingClientRect();
      return { left: r.left, top: r.top };
    });

    mutate();

    var moved = [];
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      var after = c.getBoundingClientRect();
      var dx = before[i].left - after.left;
      var dy = before[i].top - after.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;

      var prevTimer = flipTimers.get(c);
      if (prevTimer) clearTimeout(prevTimer);

      c.style.transition = 'none';
      c.style.transform = 'translate3d(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px, 0)';
      moved.push(c);
    }

    if (!moved.length) return;
    // Commit inverted transforms before playing to final slots.
    void parent.offsetWidth;

    for (var j = 0; j < moved.length; j++) {
      (function (el) {
        el.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = 'translate3d(0, 0, 0)';
        var t = setTimeout(function () {
          el.style.removeProperty('transition');
          el.style.removeProperty('transform');
          flipTimers.delete(el);
        }, 240);
        flipTimers.set(el, t);
      })(moved[j]);
    }
  }

  function resetCardExpansion(card) {
    if (!card) return;
    card.classList.remove('is-expanded');
    card.style.removeProperty('grid-column');
    card.style.removeProperty('grid-row');
    delete card.dataset.expandDir;
  }

  function clearExpanded(card) {
    if (!card || !card.classList.contains('is-expanded')) return;
    flipGrid(card.parentNode, function () {
      resetCardExpansion(card);
    });
  }

  function expandCard(card) {
    if (!iconsOnly) return;
    var parent = card.parentNode;
    if (!parent || !parent.children) return;
    var cards = Array.prototype.slice.call(parent.querySelectorAll('.site-card'));
    var idx = cards.indexOf(card);
    if (idx === -1) return;

    var cols = getGridCols(parent, card);
    var span = Math.min(3, cols);
    if (span <= 1) return;

    var row = Math.floor(idx / cols) + 1;
    var col = (idx % cols) + 1;

    var startCol = col;
    var dir = 'right';
    if (col + span - 1 > cols) {
      startCol = Math.max(1, col - span + 1);
      dir = 'left';
    }

    flipGrid(parent, function () {
      cards.forEach(function (c) {
        if (c !== card && c.classList.contains('is-expanded')) resetCardExpansion(c);
      });
      card.dataset.expandDir = dir;
      card.style.gridRow = String(row);
      card.style.gridColumn = startCol + ' / span ' + span;
      card.classList.add('is-expanded');
    });
  }

  /* --------------------------------------------------------------- cards */

  function buildDetails(site, hostText) {
    var box = document.createElement('span');
    box.className = 'site-details';
    box.setAttribute('aria-hidden', 'true');

    var head = document.createElement('span');
    head.className = 'detail-head';

    var title = document.createElement('span');
    title.className = 'detail-title';
    title.textContent = site.title;
    head.appendChild(title);

    if (site.pinned) {
      var pBadge = document.createElement('span');
      pBadge.className = 'detail-badge';
      pBadge.textContent = 'Pinned';
      head.appendChild(pBadge);
    } else if (site.autoSorted) {
      var aBadge = document.createElement('span');
      aBadge.className = 'detail-badge detail-badge-auto';
      aBadge.textContent = 'Auto';
      head.appendChild(aBadge);
    }

    box.appendChild(head);

    if (hostText) {
      var host = document.createElement('span');
      host.className = 'detail-host';
      host.textContent = hostText;
      box.appendChild(host);
    }

    var metaParts = [];
    if (site.group) metaParts.push(site.group);
    if (site.priority === 'high') metaParts.push('High priority');
    else if (site.priority === 'low') metaParts.push('Low priority');
    if (site.uses > 0) metaParts.push(site.uses + (site.uses === 1 ? ' open' : ' opens'));
    if (Array.isArray(site.tags) && site.tags.length > 0) {
      metaParts.push(site.tags.slice(0, 3).map(function (t) { return '#' + t; }).join(' '));
    }
    if (metaParts.length > 0) {
      var meta = document.createElement('span');
      meta.className = 'detail-meta';
      meta.textContent = metaParts.join(' · ');
      box.appendChild(meta);
    }

    if (site.note) {
      var note = document.createElement('span');
      note.className = 'detail-note';
      note.textContent = site.note;
      box.appendChild(note);
    }

    return box;
  }

  function buildCard(site) {
    var card = document.createElement('button');
    card.type = 'button';
    card.className = 'site-card';
    if (site.priority === 'high' || site.priority === 'low') {
      card.dataset.priority = site.priority;
    }
    card.dataset.url = site.url;
    card.setAttribute('aria-label', 'Open ' + site.title);
    if (site.note) card.title = site.note;

    var top = document.createElement('span');
    top.className = 'site-card-top';

    var icon = document.createElement('img');
    icon.className = 'site-favicon';
    icon.alt = '';
    icon.decoding = 'async';
    icon.referrerPolicy = 'no-referrer';
    icon.src = window.Favicon ? window.Favicon.src(site.url, site.title, 64) : '';

    var letter = document.createElement('span');
    letter.className = 'site-letter';
    letter.textContent = (site.title || '?').charAt(0).toUpperCase() || '?';
    letter.hidden = true;

    icon.addEventListener('error', function () {
      icon.hidden = true;
      letter.hidden = false;
    }, { once: true });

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

    var hostText = hostOf(site.url);
    var hostLabel = document.createElement('span');
    hostLabel.className = 'site-host';
    hostLabel.textContent = hostText;
    card.appendChild(hostLabel);

    card.appendChild(buildDetails(site, hostText));

    card.addEventListener('click', function () { openUrl(site); });
    card.addEventListener('contextmenu', function (event) {
      event.preventDefault();
      event.stopPropagation();
      openCtxMenu(site, event.clientX, event.clientY);
    });
    card.addEventListener('pointerenter', function () { expandCard(card); });
    card.addEventListener('pointerleave', function () { clearExpanded(card); });
    card.addEventListener('focus', function () { expandCard(card); });
    card.addEventListener('blur', function () { clearExpanded(card); });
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
    var frag = document.createDocumentFragment();
    if (groups.length) {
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
        frag.appendChild(chip);
      });
    }
    ui.chips.textContent = '';
    ui.chips.appendChild(frag);
  }

  function applyCurrentTheme() {
    var TH = window.ShelfThemes || null;
    if (!TH || !ui.layer) return;
    var raw = state.settings && state.settings.theme;
    if (raw) {
      var clean = TH.applyTheme(raw, ui.layer);
      TH.mountEmojiLayer(ui.layer, clean);
    } else {
      var old = ui.layer.querySelector('.th-emoji-layer');
      if (old) old.remove();
      ui.layer.removeAttribute('data-bg-effect');
      ui.layer.removeAttribute('data-card-style');
      ui.layer.removeAttribute('data-theme-mode');
    }
  }

  function causticColorsFromTheme() {
    var TH = window.ShelfThemes || null;
    var raw = state.settings && state.settings.theme;
    var t = TH ? TH.sanitizeTheme(raw) : null;
    return t ? {
      deep: t.causticColor1 || t.bgAccent1,
      mid: t.causticColor2 || t.bgAccent2,
      hi: t.causticColor3 || t.accent
    } : { deep: '#2d6cdf', mid: '#7b3fe4', hi: '#9fc0ff' };
  }

  function syncCaustics() {
    if (!ui.layer || !isOpen) return;
    // Only run WebGL shader when bgEffect is explicitly "caustics".
    // "gradient" uses pure CSS theme gradients so the two look & perform distinctly.
    var effect = (state.settings && state.settings.theme && state.settings.theme.bgEffect) || 'gradient';
    var wantCaustics = effect === 'caustics';
    if (wantCaustics && !reducedMotion.matches && !reducedTransparency.matches && window.ShelfWebGL) {
      var colors = causticColorsFromTheme();
      if (!webgl) {
        try {
          webgl = window.ShelfWebGL.create(ui.layer, colors);
        } catch (e) {
          webgl = null;
        }
      } else if (typeof webgl.setColors === 'function') {
        webgl.setColors(colors);
      }
    } else if (webgl) {
      try { webgl.destroy(); } catch (e) { /* ignore */ }
      webgl = null;
    }
  }

  function render() {
    applyCurrentTheme();
    syncCaustics();
    syncIconModeUI();
    renderChips();

    ui.sub.textContent = state.sites.length === 1
      ? '1 site on your shelf'
      : state.sites.length + ' sites on your shelf';

    var query = ui.query ? ui.query.value : '';
    var sortMode = state.settings ? state.settings.sortMode : 'recency';
    var NLP = window.SiteNLP || null;
    var visible;
    if (query.trim() && NLP) {
      var base = activeGroup
        ? L.filterSites(state.sites, { query: '', group: activeGroup, sortMode: sortMode, learned: state.learned })
        : state.sites;
      visible = NLP.query(base, query, state.learned).sites;
    } else {
      visible = L.filterSites(state.sites, {
        query: query,
        group: activeGroup,
        sortMode: sortMode,
        learned: state.learned
      });
    }

    var frag = document.createDocumentFragment();

    if (!state.sites.length) {
      frag.appendChild(emptyState('empty'));
      ui.grid.textContent = '';
      ui.grid.appendChild(frag);
      return;
    }
    if (!visible.length) {
      frag.appendChild(emptyState('no-match'));
      ui.grid.textContent = '';
      ui.grid.appendChild(frag);
      return;
    }

    var shown = visible.slice(0, MAX_CARDS);
    var isBrowsingAll = !query.trim() && !activeGroup;
    var suggested = isBrowsingAll && typeof L.suggestedSites === 'function'
      ? L.suggestedSites(state.sites, 5)
      : [];

    if (suggested.length > 0) {
      var sugHead = document.createElement('div');
      sugHead.className = 'shelf-group-head';
      sugHead.textContent = 'Suggested';
      frag.appendChild(sugHead);

      var sugCards = document.createElement('div');
      sugCards.className = 'shelf-cards';
      suggested.forEach(function (site) { sugCards.appendChild(buildCard(site)); });
      frag.appendChild(sugCards);
    }

    var showGroups = isBrowsingAll && L.groupNames(visible).length > 0;

    if (!showGroups) {
      if (suggested.length > 0) {
        var allHead = document.createElement('div');
        allHead.className = 'shelf-group-head';
        allHead.textContent = 'All sites';
        frag.appendChild(allHead);
      }
      var cards = document.createElement('div');
      cards.className = 'shelf-cards';
      shown.forEach(function (site) { cards.appendChild(buildCard(site)); });
      frag.appendChild(cards);
    } else {
      var order = [];
      var buckets = new Map();
      shown.forEach(function (site) {
        var key = site.group || '';
        var bucketKey = key.toLowerCase();
        if (!buckets.has(bucketKey)) {
          buckets.set(bucketKey, { label: key || 'Ungrouped', items: [] });
          order.push(bucketKey);
        }
        buckets.get(bucketKey).items.push(site);
      });
      order.forEach(function (bucketKey) {
        var bucket = buckets.get(bucketKey);
        var head = document.createElement('div');
        head.className = 'shelf-group-head';
        head.textContent = bucket.label;
        frag.appendChild(head);

        var cards = document.createElement('div');
        cards.className = 'shelf-cards';
        bucket.items.forEach(function (site) { cards.appendChild(buildCard(site)); });
        frag.appendChild(cards);
      });
    }

    ui.grid.textContent = '';
    ui.grid.appendChild(frag);
  }

  /* --------------------------------------------------- context menu / edit */

  function closeCtxMenu() {
    ctxSite = null;
    if (ui.ctxMenu) ui.ctxMenu.hidden = true;
  }

  function openCtxMenu(site, clientX, clientY) {
    if (!ui.ctxMenu) return;
    ctxSite = site;
    ui.ctxPin.textContent = site.pinned ? 'Unpin' : 'Pin';
    ui.ctxMenu.hidden = false;
    var rect = ui.ctxMenu.getBoundingClientRect();
    var x = Math.min(clientX, window.innerWidth - rect.width - 8);
    var y = Math.min(clientY, window.innerHeight - rect.height - 8);
    ui.ctxMenu.style.left = Math.max(8, x) + 'px';
    ui.ctxMenu.style.top = Math.max(8, y) + 'px';
  }

  function openEditDialog(site) {
    if (!ui.editBackdrop) return;
    editingSiteId = site.id;
    ui.seTitle.value = site.title || '';
    ui.seUrl.value = site.url || '';
    ui.seGroup.value = site.group || '';
    ui.sePriority.value = site.priority || 'normal';
    ui.seTags.value = Array.isArray(site.tags) ? site.tags.join(', ') : '';
    ui.seNote.value = site.note || '';
    ui.editError.hidden = true;
    ui.editError.textContent = '';
    ui.editBackdrop.hidden = false;
    ui.seTitle.focus();
  }

  function closeEditDialog() {
    editingSiteId = null;
    if (ui.editBackdrop) ui.editBackdrop.hidden = true;
  }

  async function saveEditDialog(event) {
    event.preventDefault();
    if (!editingSiteId) return;
    ui.editError.hidden = true;
    try {
      var res = await C.mutate({
        kind: 'update',
        id: editingSiteId,
        patch: {
          title: ui.seTitle.value,
          url: ui.seUrl.value,
          group: ui.seGroup.value,
          priority: ui.sePriority.value,
          tags: ui.seTags.value,
          note: ui.seNote.value
        }
      });
      state = res.state;
      closeEditDialog();
      render();
      toast('Changes saved');
    } catch (err) {
      ui.editError.textContent = (err && err.message) || 'Could not save changes.';
      ui.editError.hidden = false;
    }
  }

  /* -------------------------------------------------------------- actions */

  async function flushPendingPref() {
    if (!pendingPref) return;
    try { await pendingPref; } catch (_err) { /* handled in caller */ }
  }

  function openUrl(site) {
    var url = site && site.url;
    var siteId = site && site.id;
    if (!url) return;
    flushPendingPref().then(function () {
      C.openSite(siteId, url).catch(function () {
        window.open(url, '_blank', 'noopener');
      });
    });
    close();
  }

  function toggleIconsOnly() {
    var next = !iconsOnly;
    iconsOnly = next;
    syncIconModeUI();
    var req = C.mutate({ kind: 'updateSettings', patch: { iconsOnly: next } })
      .then(function (res) {
        if (res && res.state) state = res.state;
      })
      .catch(function (err) {
        iconsOnly = !next;
        syncIconModeUI();
        toast((err && err.message) || 'Could not save setting.');
      })
      .finally(function () {
        if (pendingPref === req) pendingPref = null;
      });
    pendingPref = req;
  }

  async function addCurrentTab() {
    if (!ui.addCurrent) return;
    ui.addCurrent.disabled = true;
    try {
      var current = await C.getCurrentTab();
      if (!current || !current.url) {
        toast('No page to add here.');
        return;
      }

      var res = await C.mutate({
        kind: 'add',
        input: { url: current.url, title: current.title || '' }
      });
      state = res.state;
      ui.query.value = '';
      activeGroup = '';
      render();
      toast('Added “' + res.site.title + '”');
    } catch (e) {
      toast((e && e.message) || 'Could not save this tab.');
    } finally {
      ui.addCurrent.disabled = false;
    }
  }

  /* ---------------------------------------------------------------- mount */

  function mount() {
    if (host) return;

    var stale = document.getElementById('site-shelf-host');
    if (stale) stale.remove();

    host = document.createElement('div');
    host.id = 'site-shelf-host';
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
    shadow = host.attachShadow({ mode: 'closed' });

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
    ui.iconsOnly = shadow.querySelector('#shelf-icons-only');
    ui.sub = shadow.querySelector('#shelf-sub');
    ui.manage = shadow.querySelector('#shelf-manage');
    ui.ctxMenu = shadow.querySelector('#shelf-ctx-menu');
    ui.ctxPin = shadow.querySelector('#shelf-ctx-pin');
    ui.ctxEdit = shadow.querySelector('#shelf-ctx-edit');
    ui.ctxDelete = shadow.querySelector('#shelf-ctx-delete');
    ui.editBackdrop = shadow.querySelector('#shelf-edit-backdrop');
    ui.editForm = shadow.querySelector('#shelf-edit-form');
    ui.seTitle = shadow.querySelector('#se-title');
    ui.seUrl = shadow.querySelector('#se-url');
    ui.seGroup = shadow.querySelector('#se-group');
    ui.sePriority = shadow.querySelector('#se-priority');
    ui.seTags = shadow.querySelector('#se-tags');
    ui.seNote = shadow.querySelector('#se-note');
    ui.editError = shadow.querySelector('#shelf-edit-error');
    ui.editCancel = shadow.querySelector('#shelf-edit-cancel');

    if (ui.ctxPin) {
      ui.ctxPin.addEventListener('click', function () {
        var site = ctxSite;
        closeCtxMenu();
        if (!site) return;
        C.mutate({ kind: 'pin', id: site.id })
          .then(function (res) { state = res.state; render(); toast(site.pinned ? 'Unpinned' : 'Pinned'); })
          .catch(function (err) { toast((err && err.message) || 'Could not update pin.'); });
      });
    }
    if (ui.ctxEdit) {
      ui.ctxEdit.addEventListener('click', function () {
        var site = ctxSite;
        closeCtxMenu();
        if (site) openEditDialog(site);
      });
    }
    if (ui.ctxDelete) {
      ui.ctxDelete.addEventListener('click', function () {
        var site = ctxSite;
        closeCtxMenu();
        if (!site) return;
        C.mutate({ kind: 'remove', id: site.id })
          .then(function (res) { state = res.state; render(); toast('Deleted “' + site.title + '”'); })
          .catch(function (err) { toast((err && err.message) || 'Could not delete bookmark.'); });
      });
    }
    if (ui.editForm) ui.editForm.addEventListener('submit', saveEditDialog);
    if (ui.editCancel) ui.editCancel.addEventListener('click', closeEditDialog);
    if (ui.editBackdrop) {
      ui.editBackdrop.addEventListener('click', function (event) {
        if (event.target === ui.editBackdrop) closeEditDialog();
      });
    }
    shadow.addEventListener('pointerdown', function (event) {
      if (ui.ctxMenu && !ui.ctxMenu.hidden && !ui.ctxMenu.contains(event.target)) {
        closeCtxMenu();
      }
    });
    ui.grid.addEventListener('scroll', closeCtxMenu, { passive: true });

    if (!supportsFrost()) ui.panel.classList.add('no-frost');
    if (reducedTransparency.matches) ui.layer.classList.add('no-transparency');
    if (reducedMotion.matches) ui.layer.classList.add('no-motion');

    ui.close.addEventListener('click', function () { close(); });
    shadow.querySelector('[data-close="scrim"]').addEventListener('click', function () { close(); });

    ui.query.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(render, 90);
    });
    ui.query.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        var NLP = window.SiteNLP || null;
        var text = ui.query.value.trim();
        if (text && NLP) {
          var parsed = NLP.parseCommand(text, state.learned);
          if (parsed.intent !== 'search') {
            event.preventDefault();
            if (parsed.intent === 'delete' || parsed.intent === 'dedupe') {
              toast('Run delete/dedupe commands in Manage to confirm.');
              return;
            }
            C.mutate({ kind: 'nlpExecute', text: text })
              .then(function (res) {
                if (res && res.state) state = res.state;
                ui.query.value = '';
                render();
                toast(res.intent + ': ' + (res.affectedCount || 0) + ' updated');
              })
              .catch(function (err) { toast((err && err.message) || 'Command failed.'); });
            return;
          }
        }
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
    if (ui.iconsOnly) ui.iconsOnly.addEventListener('click', toggleIconsOnly);

    ui.manage.addEventListener('click', function () {
      C.openManager().catch(function () {});
      close();
    });

    ui.grid.addEventListener('keydown', function (event) {
      var cards = Array.prototype.slice.call(ui.grid.querySelectorAll('.site-card'));
      var index = cards.indexOf(shadow.activeElement || document.activeElement);
      if (index === -1) return;

      var columns = 1;
      var cardsParent = cards[index].parentNode;
      if (cardsParent) {
        var gap = 10;
        var cardWidth = cards[index].getBoundingClientRect().width;
        if (cardWidth > 0) {
          columns = Math.max(1, Math.floor((cardsParent.getBoundingClientRect().width + gap) / (cardWidth + gap)));
        }
      }

      var next = -1;
      if (event.key === 'ArrowRight') next = index + 1;
      else if (event.key === 'ArrowLeft') next = index - 1;
      else if (event.key === 'ArrowDown') next = index + columns;
      else if (event.key === 'ArrowUp') next = index - columns;

      if (next >= 0 && next < cards.length) {
        event.preventDefault();
        cards[next].focus();
      } else if (event.key === 'ArrowUp' && next < 0) {
        event.preventDefault();
        ui.query.focus();
      }
    });

    document.addEventListener('keydown', onDocumentKeydown, true);
  }

  function onDocumentKeydown(event) {
    if (!isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (ui.ctxMenu && !ui.ctxMenu.hidden) { closeCtxMenu(); return; }
      if (ui.editBackdrop && !ui.editBackdrop.hidden) { closeEditDialog(); return; }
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
    mount();
    isOpen = true;
    lastFocused = document.activeElement;

    state = await loadState();
    if (!isOpen) return;
    render();

    host.style.pointerEvents = 'auto';
    ui.layer.setAttribute('aria-hidden', 'false');
    ui.layer.dataset.state = 'open';
    syncCaustics();
    ui.query.focus();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    closeCtxMenu();
    closeEditDialog();
    clearTimeout(closeTimer);
    clearTimeout(searchTimer);

    host.style.pointerEvents = 'none';
    ui.layer.dataset.state = 'closing';
    closeTimer = setTimeout(function () {
      if (isOpen) return;
      ui.layer.dataset.state = 'closed';
      ui.layer.setAttribute('aria-hidden', 'true');
      if (webgl) {
        try { webgl.destroy(); } catch (e) { /* ignore */ }
        webgl = null;
      }
      if (ui.grid) ui.grid.textContent = '';
      if (lastFocused && typeof lastFocused.focus === 'function') {
        try { lastFocused.focus(); } catch (e) { /* ignore */ }
      }
    }, 160);
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  /* ---------------------------------------------------------- storage sync */

  try {
    C.subscribe(function (rawState) {
      if (!isOpen) return;
      var hasExplicit = Boolean(
        rawState && rawState.settings && typeof rawState.settings.iconsOnly === 'boolean'
      );
      var fresh = L.normalizeState(rawState).state;
      if (fresh.rev && fresh.rev === state.rev) return;
      state = fresh;
      if (hasExplicit) iconsOnly = rawState.settings.iconsOnly;
      render();
    });
  } catch (e) { /* ignore */ }

  window.__siteShelf = { open: open, close: close, toggle: toggle };
})();
