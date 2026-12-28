/* Site Shelf — extension popup controller. */
'use strict';

(function () {
  const L = self.SiteLogic;
  const F = self.Favicon;
  const C = self.ShelfClient;
  const TH = self.ShelfThemes || null;
  const MAX_CARDS = 300;

  const ui = {
    sub: document.getElementById('popup-sub'),
    overlay: document.getElementById('popup-overlay'),
    manage: document.getElementById('popup-manage'),
    query: document.getElementById('popup-query'),
    chips: document.getElementById('popup-chips'),
    grid: document.getElementById('popup-grid'),
    addCurrent: document.getElementById('popup-add-current'),
    iconsOnly: document.getElementById('popup-icons-only'),
    toast: document.getElementById('popup-toast'),
    ctxMenu: document.getElementById('popup-ctx-menu'),
    ctxPin: document.getElementById('popup-ctx-pin'),
    ctxEdit: document.getElementById('popup-ctx-edit'),
    ctxDelete: document.getElementById('popup-ctx-delete'),
    editBackdrop: document.getElementById('popup-edit-backdrop'),
    editForm: document.getElementById('popup-edit-form'),
    peTitle: document.getElementById('pe-title'),
    peUrl: document.getElementById('pe-url'),
    peGroup: document.getElementById('pe-group'),
    pePriority: document.getElementById('pe-priority'),
    peTags: document.getElementById('pe-tags'),
    peNote: document.getElementById('pe-note'),
    editError: document.getElementById('popup-edit-error'),
    editCancel: document.getElementById('popup-edit-cancel')
  };

  let state = L.emptyState();
  let activeGroup = '';
  let iconsOnly = false;
  let pendingPref = null;
  let toastTimer = null;
  let ctxSite = null;
  let editingSiteId = null;
  let waveRaf = null;
  let wavePending = null;
  let audioStream = null;
  let audioCtx = null;
  let audioRaf = null;
  let audioSynced = false;

  const reducedMotion = (() => {
    try {
      if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-reduced-motion: reduce)');
      }
    } catch (e) { /* ignore */ }
    return { matches: false };
  })();

  /* ------------------------------------------------------------- storage */

  async function loadState() {
    const data = await C.readStorage(['state', 'iconsOnly']);
    const raw = data && data.state;
    const hasExplicit = Boolean(
      raw && raw.settings && typeof raw.settings.iconsOnly === 'boolean'
    );
    const normalized = L.normalizeState(raw).state;
    const pref = hasExplicit
      ? raw.settings.iconsOnly
      : Boolean(data && data.iconsOnly);
    return { state: normalized, iconsOnly: pref };
  }

  async function flushPendingPref() {
    if (!pendingPref) return;
    try { await pendingPref; } catch (_err) { /* handled in caller */ }
  }

  /* ------------------------------------------------------------------ ui */

  function toast(message) {
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    void ui.toast.offsetHeight;
    ui.toast.dataset.visible = 'true';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      ui.toast.dataset.visible = 'false';
      setTimeout(() => { ui.toast.hidden = true; }, 200);
    }, 2000);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '');
    } catch (e) {
      return '';
    }
  }

  function isSafeHttpUrl(url) {
    try {
      const parsed = new URL(url);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !parsed.username && !parsed.password;
    } catch (e) {
      return false;
    }
  }

  async function openSite(site) {
    if (!isSafeHttpUrl(site.url)) {
      toast('Only http:// and https:// links can be opened.');
      return;
    }
    try {
      stopTabAudioSync();
      await flushPendingPref();
      const ok = await C.openSite(site.id, site.url);
      if (!ok) {
        toast('Could not open that site.');
        return;
      }
      window.close();
    } catch (e) {
      toast('Could not open that site.');
    }
  }

  async function openManager() {
    stopTabAudioSync();
    await flushPendingPref();
    try {
      await C.openManager();
    } catch (e) {
      try { await chrome.runtime.openOptionsPage(); } catch (_err) { /* ignore */ }
    }
    window.close();
  }

  async function openOverlay() {
    stopTabAudioSync();
    await flushPendingPref();
    try {
      await C.toggleOverlay();
    } catch (e) {
      toast('Could not open overlay on this page.');
      return;
    }
    window.close();
  }

  /* ------------------------------------------------------------- rendering */

  function buildCard(site) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'site-card';
    if (site.priority === 'high' || site.priority === 'low') {
      card.dataset.priority = site.priority;
    }
    card.setAttribute('aria-label', 'Open ' + site.title);
    if (site.note) card.title = site.note;

    const top = document.createElement('span');
    top.className = 'card-top';

    const icon = document.createElement('img');
    icon.className = 'site-favicon';
    icon.alt = '';
    icon.decoding = 'async';
    icon.referrerPolicy = 'no-referrer';
    icon.src = F.src(site.url, site.title, 64);

    const letter = document.createElement('span');
    letter.className = 'site-letter';
    letter.textContent = F.initial(site.title);
    letter.hidden = true;

    icon.addEventListener('error', () => {
      icon.hidden = true;
      letter.hidden = false;
    });

    top.append(icon, letter);

    if (site.pinned) {
      const pin = document.createElement('span');
      pin.className = 'site-pin';
      pin.setAttribute('aria-hidden', 'true');
      top.appendChild(pin);
    }

    const name = document.createElement('span');
    name.className = 'site-name';
    name.textContent = site.title;

    const host = document.createElement('span');
    host.className = 'site-host';
    host.textContent = hostOf(site.url);

    card.append(top, name, host);
    card.addEventListener('click', () => openSite(site));
    card.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openCtxMenu(site, event.clientX, event.clientY);
    });
    card.addEventListener('focus', () => updateLabelSide(card));
    attachTilt(card);
    return card;
  }

  function updateLabelSide(card) {
    if (!iconsOnly || !ui.grid || typeof card.getBoundingClientRect !== 'function') return;
    const gridRect = ui.grid.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    if (!gridRect.width || !rect.width) return;
    const cx = rect.left + rect.width / 2;
    card.dataset.labelSide = cx > gridRect.left + gridRect.width * 0.56 ? 'left' : 'right';
  }

  function resetWave() {
    if (waveRaf) {
      cancelAnimationFrame(waveRaf);
      waveRaf = null;
    }
    wavePending = null;
    const cards = ui.grid.querySelectorAll('.site-card');
    Array.prototype.forEach.call(cards, (card) => {
      card.style.setProperty('--wave', '0');
      card.style.setProperty('--wave-z', '0');
    });
  }

  function applyWave(clientX, clientY) {
    if (!iconsOnly || reducedMotion.matches) return;
    const gridRect = ui.grid.getBoundingClientRect();
    const cards = ui.grid.querySelectorAll('.site-card');
    const radius = 135;

    Array.prototype.forEach.call(cards, (card) => {
      const rect = card.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dist = Math.hypot(clientX - cx, clientY - cy);
      const wave = dist < radius ? Math.pow(Math.cos((dist / radius) * (Math.PI / 2)), 1.55) : 0;
      card.style.setProperty('--wave', wave.toFixed(3));
      card.style.setProperty('--wave-z', String(Math.round(wave * 20)));
      if (gridRect.width) {
        card.dataset.labelSide = cx > gridRect.left + gridRect.width * 0.56 ? 'left' : 'right';
      }
    });
  }

  /** Tilt each card in the direction of the pointer and position the blue spotlight. */
  function attachTilt(card) {
    if (reducedMotion.matches) return;

    let rafId = null;
    let pending = null;

    function onMove(event) {
      pending = event;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const ev = pending;
        pending = null;
        if (!ev) return;

        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        const px = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const py = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));

        // Tilt toward the pointer's quadrant (+rx dips top, +ry dips right).
        const rx = (0.5 - py) * 18;
        const ry = (px - 0.5) * 18;

        card.style.setProperty('--rx', rx.toFixed(2) + 'deg');
        card.style.setProperty('--ry', ry.toFixed(2) + 'deg');
        card.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
        card.style.setProperty('--my', (py * 100).toFixed(1) + '%');
      });
    }

    function onLeave() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      pending = null;
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
    }

    card.addEventListener('pointermove', onMove);
    card.addEventListener('pointerleave', onLeave);
    card.addEventListener('blur', onLeave);
  }

  function renderEmpty(kind) {
    const box = document.createElement('div');
    box.className = 'empty';
    const strong = document.createElement('strong');
    const text = document.createElement('span');

    if (kind === 'empty') {
      strong.textContent = 'Your shelf is empty';
      text.textContent = 'Use “Add this tab” below or open Manage to add sites.';
    } else {
      strong.textContent = 'Nothing matches';
      text.textContent = 'Try a different word or clear the search.';
    }

    box.append(strong, text);
    return box;
  }

  function renderChips() {
    const groups = L.groupNames(state.sites);
    ui.chips.textContent = '';
    if (!groups.length) return;

    const options = [{ id: '', label: 'All' }].concat(
      groups.map((g) => ({ id: g, label: g }))
    );

    options.forEach((opt) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = opt.label;
      chip.setAttribute('aria-pressed', String(activeGroup === opt.id));
      chip.addEventListener('click', () => {
        activeGroup = opt.id;
        render();
      });
      ui.chips.appendChild(chip);
    });
  }

  function updateSubtitle() {
    const countLabel = state.sites.length === 1
      ? '1 site on your shelf'
      : state.sites.length + ' sites on your shelf';
    ui.sub.textContent = audioSynced ? countLabel + ' · Audio synced' : countLabel;
  }

  function syncIconModeUI() {
    if (ui.grid.classList) ui.grid.classList.toggle('icons-only', iconsOnly);
    if (ui.iconsOnly) ui.iconsOnly.setAttribute('aria-pressed', String(iconsOnly));
  }

  function applyCurrentTheme() {
    if (!TH) return;
    const raw = state.settings && state.settings.theme;
    if (raw) {
      const clean = TH.applyTheme(raw, document.documentElement);
      TH.mountEmojiLayer(document.body, clean);
    } else {
      const layer = document.querySelector('.th-emoji-layer');
      if (layer) layer.remove();
      document.documentElement.removeAttribute('data-bg-effect');
      document.documentElement.removeAttribute('data-card-style');
      document.documentElement.removeAttribute('data-theme-mode');
    }
  }

  function render() {
    applyCurrentTheme();
    syncIconModeUI();
    renderChips();
    updateSubtitle();

    const query = ui.query.value;
    const sortMode = state.settings ? state.settings.sortMode : 'recency';
    const NLP = self.SiteNLP || null;
    let visible;
    if (query.trim() && NLP) {
      const base = activeGroup
        ? L.filterSites(state.sites, { query: '', group: activeGroup, sortMode: sortMode, learned: state.learned })
        : state.sites;
      visible = NLP.query(base, query, state.learned).sites;
    } else {
      visible = L.filterSites(state.sites, { query: query, group: activeGroup, sortMode: sortMode, learned: state.learned });
    }
    ui.grid.textContent = '';

    if (!state.sites.length) {
      ui.grid.appendChild(renderEmpty('empty'));
      return;
    }
    if (!visible.length) {
      ui.grid.appendChild(renderEmpty('no-match'));
      return;
    }

    const shown = visible.slice(0, MAX_CARDS);
    const isBrowsingAll = !query.trim() && !activeGroup;
    const suggested = isBrowsingAll && typeof L.suggestedSites === 'function'
      ? L.suggestedSites(state.sites, 5)
      : [];

    if (suggested.length > 0) {
      const sugHead = document.createElement('div');
      sugHead.className = 'group-head';
      sugHead.textContent = 'Suggested';
      ui.grid.appendChild(sugHead);

      const sugCards = document.createElement('div');
      sugCards.className = 'cards';
      suggested.forEach((site) => sugCards.appendChild(buildCard(site)));
      ui.grid.appendChild(sugCards);

      const allHead = document.createElement('div');
      allHead.className = 'group-head';
      allHead.textContent = 'All sites';
      ui.grid.appendChild(allHead);
    }

    const cards = document.createElement('div');
    cards.className = 'cards';
    shown.forEach((site) => cards.appendChild(buildCard(site)));
    ui.grid.appendChild(cards);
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
    const rect = ui.ctxMenu.getBoundingClientRect();
    const x = Math.min(clientX, window.innerWidth - rect.width - 8);
    const y = Math.min(clientY, window.innerHeight - rect.height - 8);
    ui.ctxMenu.style.left = Math.max(8, x) + 'px';
    ui.ctxMenu.style.top = Math.max(8, y) + 'px';
  }

  function openEditDialog(site) {
    if (!ui.editBackdrop) return;
    editingSiteId = site.id;
    ui.peTitle.value = site.title || '';
    ui.peUrl.value = site.url || '';
    ui.peGroup.value = site.group || '';
    ui.pePriority.value = site.priority || 'normal';
    ui.peTags.value = Array.isArray(site.tags) ? site.tags.join(', ') : '';
    ui.peNote.value = site.note || '';
    ui.editError.hidden = true;
    ui.editError.textContent = '';
    ui.editBackdrop.hidden = false;
    ui.peTitle.focus();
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
      const res = await C.mutate({
        kind: 'update',
        id: editingSiteId,
        patch: {
          title: ui.peTitle.value,
          url: ui.peUrl.value,
          group: ui.peGroup.value,
          priority: ui.pePriority.value,
          tags: ui.peTags.value,
          note: ui.peNote.value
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

  if (ui.ctxPin) {
    ui.ctxPin.addEventListener('click', () => {
      const site = ctxSite;
      closeCtxMenu();
      if (!site) return;
      C.mutate({ kind: 'pin', id: site.id })
        .then((res) => { state = res.state; render(); toast(site.pinned ? 'Unpinned' : 'Pinned'); })
        .catch((err) => toast((err && err.message) || 'Could not update pin.'));
    });
  }
  if (ui.ctxEdit) {
    ui.ctxEdit.addEventListener('click', () => {
      const site = ctxSite;
      closeCtxMenu();
      if (site) openEditDialog(site);
    });
  }
  if (ui.ctxDelete) {
    ui.ctxDelete.addEventListener('click', () => {
      const site = ctxSite;
      closeCtxMenu();
      if (!site) return;
      C.mutate({ kind: 'remove', id: site.id })
        .then((res) => { state = res.state; render(); toast('Deleted “' + site.title + '”'); })
        .catch((err) => toast((err && err.message) || 'Could not delete bookmark.'));
    });
  }
  if (ui.editForm) ui.editForm.addEventListener('submit', saveEditDialog);
  if (ui.editCancel) ui.editCancel.addEventListener('click', closeEditDialog);
  if (ui.editBackdrop) {
    ui.editBackdrop.addEventListener('click', (event) => {
      if (event.target === ui.editBackdrop) closeEditDialog();
    });
  }
  document.addEventListener('pointerdown', (event) => {
    if (ui.ctxMenu && !ui.ctxMenu.hidden && !ui.ctxMenu.contains(event.target)) {
      closeCtxMenu();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (ui.ctxMenu && !ui.ctxMenu.hidden) { event.preventDefault(); closeCtxMenu(); }
    else if (ui.editBackdrop && !ui.editBackdrop.hidden) { event.preventDefault(); closeEditDialog(); }
  });
  ui.grid.addEventListener('scroll', closeCtxMenu, { passive: true });

  /* ------------------------------------------------------------- actions */

  async function addCurrentTab() {
    ui.addCurrent.disabled = true;
    try {
      let tab = null;
      try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        tab = tabs && tabs[0];
      } catch (e) {
        tab = await C.getCurrentTab();
      }
      if (!tab || !tab.url) {
        toast('Cannot read this tab.');
        return;
      }

      const res = await C.mutate({
        kind: 'add',
        input: { url: tab.url, title: tab.title || '' }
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

  /* --------------------------------------------------------- tab audio sync */

  function stopTabAudioSync() {
    if (audioRaf) {
      cancelAnimationFrame(audioRaf);
      audioRaf = null;
    }
    if (audioStream) {
      try {
        audioStream.getTracks().forEach((t) => t.stop());
      } catch (e) { /* ignore */ }
      audioStream = null;
    }
    if (audioCtx) {
      try {
        audioCtx.close();
      } catch (e) { /* ignore */ }
      audioCtx = null;
    }
    audioSynced = false;
    if (document.body && document.body.classList) {
      document.body.classList.remove('audio-synced');
    }
    if (document.documentElement && document.documentElement.style) {
      document.documentElement.style.removeProperty('--audio-level');
      document.documentElement.style.removeProperty('--audio-bass');
      document.documentElement.style.removeProperty('--glow-angle');
    }
  }

  async function startTabAudioSync() {
    if (reducedMotion.matches) return;
    if (!chrome.tabCapture || typeof chrome.tabCapture.capture !== 'function') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    let tab = null;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs && tabs[0];
    } catch (e) {
      return;
    }

    if (!tab || !tab.audible || !tab.url || !/^https?:/i.test(tab.url)) return;

    try {
      chrome.tabCapture.capture({ audio: true, video: false }, (stream) => {
        if (chrome.runtime.lastError || !stream) return;

        try {
          audioStream = stream;
          audioCtx = new AudioCtx();
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          analyser.smoothingTimeConstant = 0.72;

          // Keep audio playing out loud while analyzing its spectrum.
          source.connect(analyser);
          source.connect(audioCtx.destination);
          if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }

          const bins = new Uint8Array(analyser.frequencyBinCount);
          let smoothLevel = 0;
          let smoothBass = 0;
          let glowAngle = 0;
          let lastTime = performance.now();

          audioSynced = true;
          document.body.classList.add('audio-synced');
          updateSubtitle();

          function tick(now) {
            if (!audioStream) return;
            const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
            lastTime = now;

            analyser.getByteFrequencyData(bins);

            let bassSum = 0;
            for (let i = 0; i < 4; i++) bassSum += bins[i];
            const rawBass = Math.min(1, (bassSum / (4 * 255)) * 1.45);

            let midSum = 0;
            const midEnd = Math.min(36, bins.length);
            for (let i = 4; i < midEnd; i++) midSum += bins[i];
            const rawLevel = Math.min(1, (midSum / ((midEnd - 4) * 255)) * 1.65);

            smoothBass += (rawBass - smoothBass) * (rawBass > smoothBass ? 0.48 : 0.16);
            smoothLevel += (rawLevel - smoothLevel) * (rawLevel > smoothLevel ? 0.42 : 0.15);

            const speedDegPerSec = 95 + smoothBass * 320 + smoothLevel * 110;
            glowAngle = (glowAngle + speedDegPerSec * dt) % 360;

            const rootStyle = document.documentElement.style;
            rootStyle.setProperty('--audio-level', smoothLevel.toFixed(3));
            rootStyle.setProperty('--audio-bass', smoothBass.toFixed(3));
            rootStyle.setProperty('--glow-angle', glowAngle.toFixed(1) + 'deg');

            audioRaf = requestAnimationFrame(tick);
          }

          audioRaf = requestAnimationFrame(tick);
        } catch (e) {
          stopTabAudioSync();
        }
      });
    } catch (e) {
      stopTabAudioSync();
    }
  }

  /* -------------------------------------------------------------- wiring */

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', stopTabAudioSync);
  }

  if (ui.overlay) ui.overlay.addEventListener('click', openOverlay);
  ui.manage.addEventListener('click', openManager);
  ui.addCurrent.addEventListener('click', addCurrentTab);
  if (ui.iconsOnly) {
    ui.iconsOnly.addEventListener('click', () => {
      const next = !iconsOnly;
      iconsOnly = next;
      resetWave();
      render();
      const req = C.mutate({ kind: 'updateSettings', patch: { iconsOnly: next } })
        .then((res) => {
          state = res.state;
        })
        .catch((err) => {
          iconsOnly = !next;
          render();
          toast((err && err.message) || 'Could not save setting.');
        })
        .finally(() => {
          if (pendingPref === req) pendingPref = null;
        });
      pendingPref = req;
    });
  }
  ui.query.addEventListener('input', render);

  ui.grid.addEventListener('pointermove', (event) => {
    if (!iconsOnly || reducedMotion.matches) return;
    wavePending = { x: event.clientX, y: event.clientY };
    if (waveRaf) return;
    waveRaf = requestAnimationFrame(() => {
      waveRaf = null;
      if (!wavePending) return;
      const pt = wavePending;
      wavePending = null;
      applyWave(pt.x, pt.y);
    });
  });

  ui.grid.addEventListener('pointerleave', resetWave);

  ui.query.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const NLP = self.SiteNLP || null;
      const text = ui.query.value.trim();
      if (text && NLP) {
        const parsed = NLP.parseCommand(text, state.learned);
        if (parsed.intent !== 'search') {
          event.preventDefault();
          if (parsed.intent === 'delete' || parsed.intent === 'dedupe') {
            toast('Run delete/dedupe commands in Manage to confirm.');
            return;
          }
          C.mutate({ kind: 'nlpExecute', text: text })
            .then((res) => {
              if (res && res.state) state = res.state;
              ui.query.value = '';
              render();
              toast(res.intent + ': ' + (res.affectedCount || 0) + ' updated');
            })
            .catch((err) => toast((err && err.message) || 'Command failed.'));
          return;
        }
      }
      const first = ui.grid.querySelector('.site-card');
      if (first) first.click();
    } else if (event.key === 'Escape' && ui.query.value) {
      event.preventDefault();
      ui.query.value = '';
      render();
    } else if (event.key === 'ArrowDown') {
      const first = ui.grid.querySelector('.site-card');
      if (first) { event.preventDefault(); first.focus(); }
    }
  });

  ui.grid.addEventListener('keydown', (event) => {
    const cards = Array.from(ui.grid.querySelectorAll('.site-card'));
    const index = cards.indexOf(document.activeElement);
    if (index === -1) return;

    const cols = iconsOnly ? 5 : 2;
    let next = -1;
    if (event.key === 'ArrowRight') next = index + 1;
    else if (event.key === 'ArrowLeft') next = index - 1;
    else if (event.key === 'ArrowDown') next = index + cols;
    else if (event.key === 'ArrowUp') next = index - cols;

    if (next >= 0 && next < cards.length) {
      event.preventDefault();
      cards[next].focus();
    } else if (event.key === 'ArrowUp' && next < 0) {
      event.preventDefault();
      ui.query.focus();
    }
  });

  C.subscribe((rawState) => {
    const hasExplicit = Boolean(
      rawState && rawState.settings && typeof rawState.settings.iconsOnly === 'boolean'
    );
    const fresh = L.normalizeState(rawState).state;
    if (fresh.rev && fresh.rev === state.rev) return;
    state = fresh;
    if (hasExplicit) {
      iconsOnly = rawState.settings.iconsOnly;
    }
    render();
    if (fresh.settings && fresh.settings.audioSync === true && !audioStream) {
      startTabAudioSync();
    } else if ((!fresh.settings || fresh.settings.audioSync !== true) && audioStream) {
      stopTabAudioSync();
      updateSubtitle();
    }
  });

  (async function init() {
    const loaded = await loadState();
    state = loaded.state;
    iconsOnly = loaded.iconsOnly;
    render();
    ui.query.focus();
    // Tab audio sync is opt-in (default off) for privacy and performance.
    if (state.settings && state.settings.audioSync === true) {
      startTabAudioSync();
    }
  })();
})();
