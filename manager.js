/* Site Shelf — manager page behaviour (add, edit, delete, import, export). */
'use strict';

const L = self.SiteLogic;
const F = self.Favicon;
const LG = self.LiquidGlass;

const dom = {
  form: document.getElementById('add-form'),
  url: document.getElementById('f-url'),
  title: document.getElementById('f-title'),
  group: document.getElementById('f-group'),
  note: document.getElementById('f-note'),
  groupList: document.getElementById('group-list'),
  formError: document.getElementById('form-error'),
  formTitle: document.getElementById('form-title'),
  submitBtn: document.getElementById('submit-btn'),
  cancelEdit: document.getElementById('cancel-edit'),
  list: document.getElementById('list'),
  count: document.getElementById('count'),
  search: document.getElementById('m-search'),
  groupFilter: document.getElementById('m-group'),
  exportBtn: document.getElementById('export-btn'),
  importBtn: document.getElementById('import-btn'),
  importFile: document.getElementById('import-file'),
  clearAll: document.getElementById('clear-all'),
  dangerZone: document.getElementById('danger-zone'),
  toast: document.getElementById('toast'),
  dialog: document.getElementById('confirm-dialog'),
  confirmTitle: document.getElementById('confirm-title'),
  confirmBody: document.getElementById('confirm-body'),
  confirmOk: document.getElementById('confirm-ok')
};

let state = L.emptyState();
let editingId = null;
let toastTimer = null;

/* ---------------------------------------------------------------- storage */

function loadState() {
  return new Promise((resolve) => {
    chrome.storage.local.get('state', (data) => {
      if (chrome.runtime.lastError) {
        console.error('Could not read storage:', chrome.runtime.lastError.message);
        resolve(L.emptyState());
        return;
      }
      resolve(L.normalizeState(data && data.state));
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

async function commit(next) {
  try {
    await saveState(next);
    state = next;
    render();
  } catch (err) {
    console.error('Could not save:', err);
    showError('Could not save to browser storage: ' + err.message);
  }
}

/* ------------------------------------------------------------------- ui */

function toast(message) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  void dom.toast.offsetHeight;
  dom.toast.dataset.visible = 'true';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.dataset.visible = 'false';
    setTimeout(() => { dom.toast.hidden = true; }, 200);
  }, 2400);
}

function showError(message) {
  dom.formError.textContent = message;
  dom.formError.hidden = false;
}

function clearError() {
  dom.formError.hidden = true;
  dom.formError.textContent = '';
}

function confirmAction(title, body) {
  dom.confirmTitle.textContent = title;
  dom.confirmBody.textContent = body;
  dom.dialog.returnValue = '';
  dom.dialog.showModal();
  return new Promise((resolve) => {
    dom.dialog.addEventListener('close', () => resolve(dom.dialog.returnValue === 'ok'), { once: true });
  });
}

/* --------------------------------------------------------------- rendering */

function buildRow(site) {
  const row = document.createElement('div');
  row.className = 'row';

  const icon = document.createElement('img');
  icon.className = 'row-icon';
  icon.alt = '';
  icon.loading = 'lazy';
  icon.referrerPolicy = 'no-referrer';
  icon.src = F.src(site.url, site.title, 32);

  const fallback = document.createElement('img');
  fallback.className = 'row-icon';
  fallback.alt = '';
  fallback.src = F.letterTile(site.title, 32);
  fallback.hidden = true;
  icon.addEventListener('error', () => { icon.hidden = true; fallback.hidden = false; });

  const text = document.createElement('div');
  text.className = 'row-text';

  const titleLine = document.createElement('div');
  titleLine.className = 'row-title';

  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = site.title;
  titleLine.appendChild(name);

  if (site.pinned) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'Pinned';
    titleLine.appendChild(badge);
  }

  const urlLine = document.createElement('span');
  urlLine.className = 'row-url';
  urlLine.textContent = site.url;

  text.append(titleLine, urlLine);

  if (site.note) {
    const note = document.createElement('span');
    note.className = 'row-note';
    note.textContent = site.note;
    text.appendChild(note);
  }

  const actions = document.createElement('div');
  actions.className = 'row-actions';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'mini-btn';
  openBtn.textContent = 'Open';
  openBtn.addEventListener('click', async () => {
    try {
      await commit(L.recordUse(state, site.id));
    } catch (err) { /* non-fatal */ }
    chrome.tabs.create({ url: site.url, active: true }).catch((err) => {
      console.error('Could not open tab:', err);
      toast('Could not open that site.');
    });
  });

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'mini-btn';
  pinBtn.textContent = site.pinned ? 'Unpin' : 'Pin';
  pinBtn.setAttribute('aria-pressed', String(!!site.pinned));
  pinBtn.setAttribute('aria-label', (site.pinned ? 'Unpin ' : 'Pin ') + site.title);
  pinBtn.addEventListener('click', () => commit(L.togglePin(state, site.id)));

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'mini-btn';
  editBtn.textContent = 'Edit';
  editBtn.addEventListener('click', () => startEdit(site));

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'mini-btn danger';
  delBtn.textContent = 'Delete';
  delBtn.setAttribute('aria-label', 'Delete ' + site.title);
  delBtn.addEventListener('click', async () => {
    const ok = await confirmAction('Delete "' + site.title + '"?', 'This removes the entry from your shelf.');
    if (!ok) return;
    await commit(L.removeSite(state, site.id));
    if (editingId === site.id) resetForm();
    toast('Deleted');
  });

  actions.append(openBtn, pinBtn, editBtn, delBtn);
  row.append(icon, fallback, text, actions);
  return row;
}

function renderGroupOptions() {
  const groups = L.groupNames(state.sites);

  // Filter dropdown: preserve the current selection if it still exists.
  const previous = dom.groupFilter.value;
  dom.groupFilter.textContent = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'All groups';
  const none = document.createElement('option');
  none.value = '__none__';
  none.textContent = 'Ungrouped';
  dom.groupFilter.append(all, none);
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g;
    dom.groupFilter.appendChild(opt);
  });
  const stillValid = Array.from(dom.groupFilter.options).some((o) => o.value === previous);
  dom.groupFilter.value = stillValid ? previous : '';

  // Datalist for the add form.
  dom.groupList.textContent = '';
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    dom.groupList.appendChild(opt);
  });
}

function render() {
  renderGroupOptions();

  const query = dom.search.value;
  const group = dom.groupFilter.value;
  const visible = L.filterSites(state.sites, { query: query, group: group });

  dom.list.textContent = '';
  dom.count.textContent = String(state.sites.length);
  dom.dangerZone.hidden = state.sites.length === 0;

  if (state.sites.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nothing on the shelf yet. Add your first site above.';
    dom.list.appendChild(empty);
    return;
  }

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No sites match that search.';
    dom.list.appendChild(empty);
    return;
  }

  // Group headings when browsing the whole shelf without a search.
  if (!query.trim() && !group) {
    const order = [];
    const buckets = new Map();
    visible.forEach((site) => {
      const key = site.group || '';
      if (!buckets.has(key)) { buckets.set(key, []); order.push(key); }
      buckets.get(key).push(site);
    });
    order.forEach((key) => {
      const label = document.createElement('div');
      label.className = 'group-label';
      label.textContent = key || 'Ungrouped';
      dom.list.appendChild(label);
      buckets.get(key).forEach((site) => dom.list.appendChild(buildRow(site)));
    });
  } else {
    visible.forEach((site) => dom.list.appendChild(buildRow(site)));
  }
}

/* ------------------------------------------------------------------ form */

function resetForm() {
  editingId = null;
  dom.form.reset();
  dom.formTitle.textContent = 'Add a site';
  dom.submitBtn.textContent = 'Add to shelf';
  dom.cancelEdit.hidden = true;
  clearError();
}

function startEdit(site) {
  editingId = site.id;
  dom.url.value = site.url;
  dom.title.value = site.title;
  dom.group.value = site.group || '';
  dom.note.value = site.note || '';
  dom.formTitle.textContent = 'Edit site';
  dom.submitBtn.textContent = 'Save changes';
  dom.cancelEdit.hidden = false;
  clearError();
  dom.url.focus();
  dom.form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function handleSubmit(event) {
  event.preventDefault();
  clearError();

  const input = {
    url: dom.url.value,
    title: dom.title.value,
    group: dom.group.value,
    note: dom.note.value
  };

  const result = editingId
    ? L.updateSite(state, editingId, input)
    : L.addSite(state, input);

  if (result.error) {
    showError(result.error);
    dom.url.focus();
    return;
  }

  const wasEditing = Boolean(editingId);
  await commit(result.state);
  resetForm();
  toast(wasEditing ? 'Changes saved' : 'Added to shelf');
}

/* --------------------------------------------------------- import/export */

function exportSites() {
  if (state.sites.length === 0) {
    toast('Nothing to export yet.');
    return;
  }
  const payload = L.exportPayload(state);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 10);

  const link = document.createElement('a');
  link.href = url;
  link.download = 'site-shelf-' + stamp + '.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Exported ' + payload.count + ' sites');
}

async function handleImportFile(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;

  if (file.size > 5 * 1024 * 1024) {
    showError('That file is too large (limit 5 MB).');
    return;
  }

  let text;
  try {
    text = await file.text();
  } catch (err) {
    console.error('Could not read file:', err);
    showError('Could not read that file.');
    return;
  }

  const result = L.importPayload(state, text);
  if (!result.ok) {
    showError(result.error);
    return;
  }

  await commit(result.state);
  const parts = [];
  if (result.added) parts.push(result.added + ' added');
  if (result.merged) parts.push(result.merged + ' already on the shelf');
  if (result.skipped) parts.push(result.skipped + ' skipped');
  toast(parts.length ? 'Import: ' + parts.join(', ') : 'Nothing to import');

  if (result.errors.length) {
    console.warn('Import skipped rows:', result.errors);
    showError(result.skipped + ' row(s) were skipped. First problem: ' + result.errors[0]);
  }
}

async function clearAllSites() {
  const ok = await confirmAction(
    'Delete all ' + state.sites.length + ' sites?',
    'This cannot be undone. Export a backup first if you might want them back.'
  );
  if (!ok) return;

  await commit(L.emptyState());
  resetForm();
  toast('Shelf cleared');
}

/* ------------------------------------------------------------------ wiring */

dom.form.addEventListener('submit', handleSubmit);
dom.cancelEdit.addEventListener('click', resetForm);
dom.search.addEventListener('input', render);
dom.groupFilter.addEventListener('change', render);
dom.exportBtn.addEventListener('click', exportSites);
dom.importBtn.addEventListener('click', () => dom.importFile.click());
dom.importFile.addEventListener('change', handleImportFile);
dom.clearAll.addEventListener('click', clearAllSites);

// Keep two open manager tabs in sync.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.state) return;
  const fresh = L.normalizeState(changes.state.newValue);
  if (JSON.stringify(fresh) === JSON.stringify(state)) return;
  state = fresh;
  render();
});

/* -------------------------------------------------------------- liquid glass */

/**
 * Pointer-driven specular sheen across the unified glass menu.
 * Sets CSS custom properties so no layout or filter geometry is invalidated.
 */
function attachGlassSheen(el) {
  if (!el) return;
  if (LG && typeof LG.prefersReducedMotion === 'function' && LG.prefersReducedMotion()) return;

  let pending = null;
  let rafId = null;

  el.addEventListener('pointermove', (event) => {
    pending = event;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!pending) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((pending.clientX - rect.left) / rect.width) * 100;
      const y = ((pending.clientY - rect.top) / rect.height) * 100;
      el.style.setProperty('--sheen-x', x.toFixed(1) + '%');
      el.style.setProperty('--sheen-y', y.toFixed(1) + '%');
      pending = null;
    });
  });
}

/**
 * Give the unified glass menu a side-warping optical lens.
 *
 * Chromium only: attach() detects the engine and no-ops everywhere else, so the
 * menu falls back to clear glass with bezel highlights. The menu container is
 * transform-static; hover movement lives on .row instead, because a url()
 * backdrop-filter distorts its coordinate space when its element is scaled.
 */
function initGlass() {
  const menu = document.getElementById('menu-glass');
  if (!menu) return;

  attachGlassSheen(menu);

  if (!LG || typeof LG.attach !== 'function') return;
  const lens = LG.attach(menu, {
    bezel: 56,
    scale: 48,
    curvature: 1.45,
    cornerBias: 1.4
  });
  // Re-measure once the initial layout and fonts have settled.
  window.setTimeout(() => lens.update(true), 260);
}

/* ------------------------------------------------------------------- init */

(async function init() {
  state = await loadState();
  render();
  dom.url.focus();
  initGlass();
})();
