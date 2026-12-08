/* Site Shelf — extension popup controller. */
'use strict';

(function () {
  const L = self.SiteLogic;
  const F = self.Favicon;
  const MAX_CARDS = 300;

  const ui = {
    sub: document.getElementById('popup-sub'),
    manage: document.getElementById('popup-manage'),
    query: document.getElementById('popup-query'),
    chips: document.getElementById('popup-chips'),
    grid: document.getElementById('popup-grid'),
    addCurrent: document.getElementById('popup-add-current'),
    iconsOnly: document.getElementById('popup-icons-only'),
    toast: document.getElementById('popup-toast')
  };

  let state = L.emptyState();
  let activeGroup = '';
  let iconsOnly = false;
  let toastTimer = null;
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

  function loadState() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['state', 'iconsOnly'], (data) => {
        if (chrome.runtime.lastError) {
          resolve({ state: L.emptyState(), iconsOnly: false });
          return;
        }
        resolve({
          state: L.normalizeState(data && data.state),
          iconsOnly: Boolean(data && data.iconsOnly)
        });
      });
    });
  }

  function saveState(next) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set({ state: next }, () => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    });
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
      const next = L.recordUse(state, site.id);
      state = next;
      await saveState(next).catch(() => {});
      await chrome.tabs.create({ url: site.url, active: true });
      window.close();
    } catch (e) {
      toast('Could not open that site.');
    }
  }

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
        stopTabAudioSync();
        window.close();
        return;
      }
    } catch (e) { /* fall through */ }

    try {
      await chrome.runtime.openOptionsPage();
    } catch (e) {
      await chrome.tabs.create({ url: managerUrl, active: true });
    }
    stopTabAudioSync();
    window.close();
  }

  /* ------------------------------------------------------------- rendering */

  function buildCard(site) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'site-card';
    card.setAttribute('aria-label', 'Open ' + site.title);
    if (site.note) card.title = site.note;

    const top = document.createElement('span');
    top.className = 'card-top';

    const icon = document.createElement('img');
    icon.className = 'site-favicon';
    icon.alt = '';
    icon.loading = 'lazy';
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

  function render() {
    syncIconModeUI();
    renderChips();
    updateSubtitle();

    const query = ui.query.value;
    const visible = L.filterSites(state.sites, { query: query, group: activeGroup });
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
    const cards = document.createElement('div');
    cards.className = 'cards';
    shown.forEach((site) => cards.appendChild(buildCard(site)));
    ui.grid.appendChild(cards);
  }

  /* ------------------------------------------------------------- actions */

  async function addCurrentTab() {
    ui.addCurrent.disabled = true;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs && tabs[0];
      if (!tab || !tab.url) {
        toast('Cannot read this tab.');
        return;
      }

      const result = L.addSite(state, { url: tab.url, title: tab.title || '' });
      if (result.error) {
        toast(result.error);
        return;
      }

      await saveState(result.state);
      state = result.state;
      ui.query.value = '';
      activeGroup = '';
      render();
      toast('Added “' + result.site.title + '”');
    } catch (e) {
      toast('Could not save this tab.');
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

  ui.manage.addEventListener('click', openManager);
  ui.addCurrent.addEventListener('click', addCurrentTab);
  if (ui.iconsOnly) {
    ui.iconsOnly.addEventListener('click', () => {
      iconsOnly = !iconsOnly;
      resetWave();
      render();
      chrome.storage.local.set({ iconsOnly: iconsOnly });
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

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let changed = false;
    if (changes.state) {
      const fresh = L.normalizeState(changes.state.newValue);
      if (JSON.stringify(fresh) !== JSON.stringify(state)) {
        state = fresh;
        changed = true;
      }
    }
    if (changes.iconsOnly && Boolean(changes.iconsOnly.newValue) !== iconsOnly) {
      iconsOnly = Boolean(changes.iconsOnly.newValue);
      changed = true;
    }
    if (changed) render();
  });

  (async function init() {
    const loaded = await loadState();
    state = loaded.state;
    iconsOnly = loaded.iconsOnly;
    render();
    ui.query.focus();
    startTabAudioSync();
  })();
})();
