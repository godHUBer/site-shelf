/* Site Shelf — manager page controller (lightweight, single-writer client). */
'use strict';

const L = self.SiteLogic;
const F = self.Favicon;
const C = self.ShelfClient;
const NLP = self.SiteNLP || null;
const TH = self.ShelfThemes || null;

const RENDER_BATCH = 150;
const STORAGE_QUOTA_BYTES = 10 * 1024 * 1024;

const dom = {
  form: document.getElementById('add-form'),
  url: document.getElementById('f-url'),
  title: document.getElementById('f-title'),
  group: document.getElementById('f-group'),
  note: document.getElementById('f-note'),
  tags: document.getElementById('f-tags'),
  priority: document.getElementById('f-priority'),
  groupList: document.getElementById('group-list'),
  formError: document.getElementById('form-error'),
  formTitle: document.getElementById('form-title'),
  submitBtn: document.getElementById('submit-btn'),
  cancelEdit: document.getElementById('cancel-edit'),
  notice: document.getElementById('notice-banner'),
  list: document.getElementById('list'),
  moreWrap: document.getElementById('more-wrap'),
  showMore: document.getElementById('show-more'),
  count: document.getElementById('count'),
  search: document.getElementById('m-search'),
  groupFilter: document.getElementById('m-group'),
  sortSelect: document.getElementById('m-sort'),
  autosortBtn: document.getElementById('autosort-btn'),
  prefAutosort: document.getElementById('pref-autosort'),
  learnedSummary: document.getElementById('learned-summary'),
  learnPresent: document.getElementById('learn-present'),
  resetLearned: document.getElementById('reset-learned'),
  vocabPhrase: document.getElementById('vocab-phrase'),
  vocabTarget: document.getElementById('vocab-target'),
  vocabAdd: document.getElementById('vocab-add'),
  vocabList: document.getElementById('vocab-list'),
  prefAudio: document.getElementById('pref-audio'),
  exportBtn: document.getElementById('export-btn'),
  importBtn: document.getElementById('import-btn'),
  importFile: document.getElementById('import-file'),
  clearAll: document.getElementById('clear-all'),
  dangerZone: document.getElementById('danger-zone'),
  storageMeter: document.getElementById('storage-meter'),
  ctxMenu: document.getElementById('ctx-menu'),
  ctxPin: document.getElementById('ctx-pin'),
  ctxEdit: document.getElementById('ctx-edit'),
  ctxDelete: document.getElementById('ctx-delete'),
  toast: document.getElementById('toast'),
  themePresets: document.getElementById('theme-presets'),
  themePreview: document.getElementById('theme-preview'),
  thBg: document.getElementById('th-bg'),
  thGlow1: document.getElementById('th-glow1'),
  thGlow2: document.getElementById('th-glow2'),
  thSurface: document.getElementById('th-surface'),
  thAccent: document.getElementById('th-accent'),
  thInk: document.getElementById('th-ink'),
  thHigh: document.getElementById('th-high'),
  thLow: document.getElementById('th-low'),
  thOpacity: document.getElementById('th-opacity'),
  thOpacityVal: document.getElementById('th-opacity-val'),
  thRadius: document.getElementById('th-radius'),
  thRadiusVal: document.getElementById('th-radius-val'),
  thBlur: document.getElementById('th-blur'),
  thBlurVal: document.getElementById('th-blur-val'),
  thCardStyle: document.getElementById('th-card-style'),
  thBgEffect: document.getElementById('th-bg-effect'),
  thCausticBox: document.getElementById('theme-caustic-colors'),
  thCaustic1: document.getElementById('th-caustic1'),
  thCaustic2: document.getElementById('th-caustic2'),
  thCaustic3: document.getElementById('th-caustic3'),
  thEmojiOverlay: document.getElementById('th-emoji-overlay'),
  thEmojis: document.getElementById('th-emojis'),
  emojiPacks: document.getElementById('emoji-packs'),
  thEmojiStyle: document.getElementById('th-emoji-style'),
  thEmojiDensity: document.getElementById('th-emoji-density'),
  thEmojiSpeed: document.getElementById('th-emoji-speed'),
  thEmojiSize: document.getElementById('th-emoji-size'),
  thEmojiSizeVal: document.getElementById('th-emoji-size-val'),
  thEmojiOpacity: document.getElementById('th-emoji-opacity'),
  thEmojiOpacityVal: document.getElementById('th-emoji-opacity-val'),
  thSave: document.getElementById('th-save'),
  thReset: document.getElementById('th-reset'),
  thExport: document.getElementById('th-export'),
  thImport: document.getElementById('th-import'),
  thImportFile: document.getElementById('th-import-file'),
  dialog: document.getElementById('confirm-dialog'),
  confirmTitle: document.getElementById('confirm-title'),
  confirmBody: document.getElementById('confirm-body'),
  confirmOk: document.getElementById('confirm-ok')
};

let state = L.emptyState();
let lastReport = { dropped: 0, duplicates: [], quarantined: [], overCap: false };
let quarantineCount = 0;
let editingId = null;
let renderLimit = RENDER_BATCH;
let searchTimer = null;
let toastTimer = null;
let ctxSite = null;
let draftTheme = TH ? TH.defaultTheme() : null;
let bgWebgl = null;
let previewWebgl = null;

/* ---------------------------------------------------------------- storage */

async function loadState() {
  const data = await C.readStorage(['state', 'shelf:quarantine']);
  const normalized = L.normalizeState(data && data.state);
  lastReport = normalized.report;
  quarantineCount = Array.isArray(data && data['shelf:quarantine']) ? data['shelf:quarantine'].length : 0;
  return normalized.state;
}

async function runOp(op) {
  try {
    const res = await C.mutate(op);
    if (res && res.state) {
      state = res.state;
    }
    render();
    refreshStorageMeter();
    return res;
  } catch (err) {
    showError((err && err.message) || 'Could not save to browser storage.');
    return null;
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function refreshStorageMeter() {
  if (!dom.storageMeter || !chrome.storage || !chrome.storage.local.getBytesInUse) return;
  try {
    chrome.storage.local.getBytesInUse(null, (bytes) => {
      if (chrome.runtime.lastError || typeof bytes !== 'number') return;
      dom.storageMeter.textContent = '· ' + formatBytes(bytes) + ' of ' + formatBytes(STORAGE_QUOTA_BYTES) + ' used';
    });
  } catch (err) { /* ignore */ }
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
    setTimeout(() => { dom.toast.hidden = true; }, 180);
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

function updateNotice() {
  const parts = [];
  if (lastReport.duplicates && lastReport.duplicates.length > 0) {
    parts.push(lastReport.duplicates.length + ' duplicate address(es) detected (kept safely — review and edit if desired).');
  }
  if (lastReport.overCap) {
    parts.push('Shelf is above your configured limit; existing entries are preserved.');
  }
  if (quarantineCount > 0) {
    parts.push(quarantineCount + ' unreadable entry(s) were moved to quarantine.');
  }
  if (parts.length > 0) {
    dom.notice.textContent = parts.join(' ');
    dom.notice.hidden = false;
  } else {
    dom.notice.hidden = true;
  }
}

/* --------------------------------------------------------------- rendering */

function buildRow(site) {
  const row = document.createElement('div');
  row.className = 'row';
  if (site.priority === 'high' || site.priority === 'low') {
    row.dataset.priority = site.priority;
  }

  const icon = document.createElement('img');
  icon.className = 'row-icon';
  icon.alt = '';
  icon.decoding = 'async';
  icon.referrerPolicy = 'no-referrer';
  icon.src = F.src(site.url, site.title, 32);
  // Generate fallback letter tile only if loading actually fails (halves DOM & memory).
  icon.addEventListener('error', () => {
    icon.src = F.letterTile(site.title, 32);
  }, { once: true });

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

  if (site.autoSorted) {
    const aBadge = document.createElement('span');
    aBadge.className = 'badge badge-auto';
    aBadge.textContent = 'Auto';
    if (site.autoSortReason) aBadge.title = site.autoSortReason + ' — click Keep to confirm or Edit to customize';
    titleLine.appendChild(aBadge);
  }

  if (site.priority === 'high') {
    const pBadge = document.createElement('span');
    pBadge.className = 'badge badge-high';
    pBadge.textContent = 'High';
    titleLine.appendChild(pBadge);
  } else if (site.priority === 'low') {
    const pBadge = document.createElement('span');
    pBadge.className = 'badge badge-low';
    pBadge.textContent = 'Low';
    titleLine.appendChild(pBadge);
  }

  if (Array.isArray(site.tags) && site.tags.length > 0) {
    const limit = Math.min(site.tags.length, 3);
    for (let i = 0; i < limit; i++) {
      const tBadge = document.createElement('span');
      tBadge.className = 'badge badge-tag';
      tBadge.textContent = '#' + site.tags[i];
      titleLine.appendChild(tBadge);
    }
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
    const ok = await C.openSite(site.id, site.url).catch(() => false);
    if (!ok) toast('Could not open that site.');
  });

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'mini-btn';
  pinBtn.textContent = site.pinned ? 'Unpin' : 'Pin';
  pinBtn.setAttribute('aria-pressed', String(!!site.pinned));
  pinBtn.setAttribute('aria-label', (site.pinned ? 'Unpin ' : 'Pin ') + site.title);
  pinBtn.addEventListener('click', () => runOp({ kind: 'pin', id: site.id }));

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
    const res = await runOp({ kind: 'remove', id: site.id });
    if (!res) return;
    if (editingId === site.id) resetForm();
    toast('Deleted');
  });

  if (site.autoSorted) {
    const keepBtn = document.createElement('button');
    keepBtn.type = 'button';
    keepBtn.className = 'mini-btn';
    keepBtn.textContent = 'Keep';
    keepBtn.title = 'Confirm this auto-sort and reinforce your preference';
    keepBtn.addEventListener('click', async () => {
      const res = await runOp({ kind: 'confirmAutoSort', id: site.id });
      if (res) toast('Confirmed & saved to your preferences');
    });
    actions.appendChild(keepBtn);
  }

  actions.append(openBtn, pinBtn, editBtn, delBtn);
  row.append(icon, text, actions);
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openCtxMenu(site, event.clientX, event.clientY);
  });
  return row;
}

function closeCtxMenu() {
  ctxSite = null;
  if (dom.ctxMenu) dom.ctxMenu.hidden = true;
}

function openCtxMenu(site, clientX, clientY) {
  if (!dom.ctxMenu) return;
  ctxSite = site;
  dom.ctxPin.textContent = site.pinned ? 'Unpin' : 'Pin';
  dom.ctxMenu.hidden = false;
  const rect = dom.ctxMenu.getBoundingClientRect();
  const x = Math.min(clientX, window.innerWidth - rect.width - 8);
  const y = Math.min(clientY, window.innerHeight - rect.height - 8);
  dom.ctxMenu.style.left = Math.max(8, x) + 'px';
  dom.ctxMenu.style.top = Math.max(8, y) + 'px';
}

function renderGroupOptions() {
  const groups = L.groupNames(state.sites);

  const previous = dom.groupFilter.value;
  dom.groupFilter.textContent = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'All groups';
  const none = document.createElement('option');
  none.value = '__none__';
  none.textContent = 'Ungrouped';
  const autoOpt = document.createElement('option');
  autoOpt.value = '__auto__';
  autoOpt.textContent = 'Auto-sorted';
  dom.groupFilter.append(all, none, autoOpt);
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g;
    dom.groupFilter.appendChild(opt);
  });
  const stillValid = Array.from(dom.groupFilter.options).some((o) => o.value === previous);
  dom.groupFilter.value = stillValid ? previous : '';

  dom.groupList.textContent = '';
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    dom.groupList.appendChild(opt);
  });
}

function renderVocabList() {
  if (!dom.vocabList) return;
  dom.vocabList.textContent = '';
  const vocab = (state.learned && state.learned.vocab) || {};
  const keys = Object.keys(vocab);
  for (const phrase of keys) {
    const entry = vocab[phrase];
    const target = typeof entry === 'string' ? entry : (entry && entry.maps_to) || '';
    if (!target) continue;
    const chip = document.createElement('span');
    chip.className = 'vocab-chip';
    const text = document.createElement('span');
    text.textContent = '"' + phrase + '" → ' + target;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = '×';
    rm.title = 'Forget "' + phrase + '"';
    rm.setAttribute('aria-label', 'Forget ' + phrase);
    rm.addEventListener('click', () => runOp({ kind: 'removeVocab', phrase }));
    chip.append(text, rm);
    dom.vocabList.appendChild(chip);
  }
}

function syncPrefsUI() {
  const settings = state.settings || L.DEFAULT_SETTINGS;
  dom.sortSelect.value = settings.sortMode === 'frequency'
    ? 'frequency'
    : (settings.sortMode === 'auto' ? 'auto' : 'recency');
  dom.prefAudio.checked = settings.audioSync === true;
  if (dom.prefAutosort) dom.prefAutosort.checked = settings.autoSort !== false;
  if (dom.learnedSummary) {
    const learned = state.learned || {};
    const hosts = learned.hostRules ? Object.keys(learned.hostRules).length : 0;
    const keywords = learned.keywordRules ? Object.keys(learned.keywordRules).length : 0;
    const groups = learned.groupStats ? Object.keys(learned.groupStats).length : 0;
    const vocabCount = learned.vocab ? Object.keys(learned.vocab).length : 0;
    dom.learnedSummary.textContent =
      'Learned: ' + hosts + ' domain' + (hosts === 1 ? '' : 's') +
      ', ' + keywords + ' keyword' + (keywords === 1 ? '' : 's') +
      ', ' + groups + ' group' + (groups === 1 ? '' : 's') +
      (vocabCount > 0 ? ', ' + vocabCount + ' vocab' : '');
  }
  renderVocabList();
}

async function runAutoGroup() {
  const res = await runOp({ kind: 'autoSort' });
  if (!res) return;
  if (res.sortedCount > 0) {
    toast('Auto-grouped ' + res.sortedCount + ' site' + (res.sortedCount === 1 ? '' : 's') + ' (marked Auto)');
  } else {
    toast('No ungrouped sites matched yet');
  }
}

function makeAutoGroupButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mini-btn group-action';
  btn.textContent = 'Auto group';
  btn.title = 'Use your learned preferences to automatically group ungrouped sites';
  btn.addEventListener('click', runAutoGroup);
  return btn;
}

function render() {
  renderGroupOptions();
  syncPrefsUI();
  updateNotice();

  const query = dom.search.value;
  const group = dom.groupFilter.value;
  const sortMode = state.settings ? state.settings.sortMode : 'recency';
  let visible;
  if (query.trim() && NLP) {
    const base = group
      ? L.filterSites(state.sites, { query: '', group: group, sortMode: sortMode, learned: state.learned })
      : state.sites;
    visible = NLP.query(base, query, state.learned).sites;
  } else {
    visible = L.filterSites(state.sites, { query: query, group: group, sortMode: sortMode, learned: state.learned });
  }

  const frag = document.createDocumentFragment();
  dom.count.textContent = String(state.sites.length);
  dom.dangerZone.hidden = state.sites.length === 0;

  if (state.sites.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nothing on the shelf yet. Add your first site above.';
    frag.appendChild(empty);
    dom.list.textContent = '';
    dom.list.appendChild(frag);
    dom.moreWrap.hidden = true;
    return;
  }

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No sites match that search.';
    frag.appendChild(empty);
    dom.list.textContent = '';
    dom.list.appendChild(frag);
    dom.moreWrap.hidden = true;
    return;
  }

  const shown = visible.slice(0, renderLimit);
  const remaining = visible.length - shown.length;

  if (!query.trim() && !group) {
    const suggested = typeof L.suggestedSites === 'function'
      ? L.suggestedSites(state.sites, 5)
      : [];
    if (suggested.length > 0) {
      const sugLabel = document.createElement('div');
      sugLabel.className = 'group-label';
      sugLabel.textContent = 'Suggested';
      frag.appendChild(sugLabel);
      suggested.forEach((site) => frag.appendChild(buildRow(site)));
    }

    const order = [];
    const buckets = new Map();
    shown.forEach((site) => {
      const key = site.group || '';
      const bucketKey = key.toLowerCase();
      if (!buckets.has(bucketKey)) {
        buckets.set(bucketKey, { label: key || 'Ungrouped', items: [] });
        order.push(bucketKey);
      }
      buckets.get(bucketKey).items.push(site);
    });
    order.forEach((bucketKey) => {
      const bucket = buckets.get(bucketKey);
      const label = document.createElement('div');
      label.className = 'group-label';
      label.textContent = bucket.label;
      if (bucketKey === '') {
        label.appendChild(makeAutoGroupButton());
      }
      frag.appendChild(label);
      bucket.items.forEach((site) => frag.appendChild(buildRow(site)));
    });
  } else {
    if (group === '__none__') {
      const label = document.createElement('div');
      label.className = 'group-label';
      label.textContent = 'Ungrouped';
      label.appendChild(makeAutoGroupButton());
      frag.appendChild(label);
    }
    shown.forEach((site) => frag.appendChild(buildRow(site)));
  }

  dom.list.textContent = '';
  dom.list.appendChild(frag);

  if (remaining > 0) {
    dom.showMore.textContent = 'Show more (' + remaining + ' remaining)';
    dom.moreWrap.hidden = false;
  } else {
    dom.moreWrap.hidden = true;
  }
}

/* ------------------------------------------------------------------ form */

function resetForm() {
  editingId = null;
  dom.form.reset();
  dom.priority.value = 'normal';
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
  dom.tags.value = Array.isArray(site.tags) ? site.tags.join(', ') : '';
  dom.priority.value = site.priority || 'normal';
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
    note: dom.note.value,
    tags: dom.tags.value,
    priority: dom.priority.value
  };

  const wasEditing = Boolean(editingId);
  const res = wasEditing
    ? await runOp({ kind: 'update', id: editingId, patch: input })
    : await runOp({ kind: 'add', input: input });

  if (!res) {
    dom.url.focus();
    return;
  }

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

  if (file.size > 10 * 1024 * 1024) {
    showError('That file is too large (limit 10 MB).');
    return;
  }

  let text;
  try {
    text = await file.text();
  } catch (err) {
    showError('Could not read that file.');
    return;
  }

  const result = await runOp({ kind: 'import', text: text });
  if (!result) return;

  const parts = [];
  if (result.added) parts.push(result.added + ' added');
  if (result.merged) parts.push(result.merged + ' merged');
  if (result.skipped) parts.push(result.skipped + ' skipped');
  if (result.deferred) parts.push(result.deferred + ' deferred (cap reached)');
  toast(parts.length ? 'Import: ' + parts.join(', ') : 'Nothing to import');

  if (result.errors && result.errors.length) {
    showError(result.skipped + ' row(s) skipped. First problem: ' + result.errors[0]);
  }
}

async function clearAllSites() {
  const ok = await confirmAction(
    'Delete all ' + state.sites.length + ' sites?',
    'This cannot be undone. Export a backup first if you might want them back.'
  );
  if (!ok) return;

  const res = await runOp({ kind: 'clear' });
  if (!res) return;
  resetForm();
  toast('Shelf cleared');
}

/* ------------------------------------------------------------------ wiring */

dom.form.addEventListener('submit', handleSubmit);
dom.cancelEdit.addEventListener('click', resetForm);

dom.search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    renderLimit = RENDER_BATCH;
    render();
  }, 120);
});

dom.search.addEventListener('keydown', async (event) => {
  if (event.key !== 'Enter' || !NLP) return;
  const text = dom.search.value.trim();
  if (!text) return;
  const parsed = NLP.parseCommand(text, state.learned);
  if (parsed.intent === 'search') return;
  event.preventDefault();
  if (parsed.intent === 'delete' || parsed.intent === 'dedupe') {
    const label = parsed.intent === 'dedupe'
      ? 'Remove duplicate bookmarks?'
      : 'Delete matching bookmarks?';
    const ok = await confirmAction(label, 'Command: "' + text + '"');
    if (!ok) return;
  }
  const res = await runOp({ kind: 'nlpExecute', text });
  if (!res) return;
  dom.search.value = '';
  render();
  toast(res.intent + ': ' + (res.affectedCount || 0) + ' updated');
});

if (dom.vocabAdd) {
  dom.vocabAdd.addEventListener('click', async () => {
    const phrase = dom.vocabPhrase.value.trim();
    const targetGroup = dom.vocabTarget.value.trim();
    if (!phrase || !targetGroup) {
      toast('Enter both a phrase and a group.');
      return;
    }
    const res = await runOp({ kind: 'learnVocab', phrase, targetGroup });
    if (!res) return;
    dom.vocabPhrase.value = '';
    dom.vocabTarget.value = '';
    toast('Learned "' + phrase + '" → ' + targetGroup);
  });
}

dom.groupFilter.addEventListener('change', () => {
  renderLimit = RENDER_BATCH;
  render();
});

dom.sortSelect.addEventListener('change', () => {
  runOp({ kind: 'updateSettings', patch: { sortMode: dom.sortSelect.value } });
});

if (dom.autosortBtn) {
  dom.autosortBtn.addEventListener('click', runAutoGroup);
}

if (dom.learnPresent) {
  dom.learnPresent.addEventListener('click', async () => {
    const res = await runOp({ kind: 'learnFromPresent' });
    if (!res) return;
    const s = res.summary || { hosts: 0, keywords: 0, groups: 0 };
    if (res.sitesScanned > 0) {
      toast('Learned from ' + res.sitesScanned + ' site' + (res.sitesScanned === 1 ? '' : 's') +
        ' (' + s.hosts + ' domains, ' + s.keywords + ' keywords)');
    } else {
      toast('No grouped or tagged sites found to learn from yet');
    }
  });
}

if (dom.prefAutosort) {
  dom.prefAutosort.addEventListener('change', () => {
    runOp({ kind: 'updateSettings', patch: { autoSort: dom.prefAutosort.checked } });
  });
}

if (dom.resetLearned) {
  dom.resetLearned.addEventListener('click', async () => {
    const ok = await confirmAction(
      'Reset learned preferences?',
      'Your saved sites and custom groups will stay intact, but auto-sort will forget learned domain/keyword rules.'
    );
    if (!ok) return;
    const res = await runOp({ kind: 'resetLearned' });
    if (res) toast('Learned preferences cleared');
  });
}

dom.prefAudio.addEventListener('change', () => {
  runOp({ kind: 'updateSettings', patch: { audioSync: dom.prefAudio.checked } });
});

dom.showMore.addEventListener('click', () => {
  renderLimit += RENDER_BATCH;
  render();
});

dom.exportBtn.addEventListener('click', exportSites);
dom.importBtn.addEventListener('click', () => dom.importFile.click());
dom.importFile.addEventListener('change', handleImportFile);
dom.clearAll.addEventListener('click', clearAllSites);

if (dom.ctxPin) {
  dom.ctxPin.addEventListener('click', () => {
    const site = ctxSite;
    closeCtxMenu();
    if (site) runOp({ kind: 'pin', id: site.id });
  });
}
if (dom.ctxEdit) {
  dom.ctxEdit.addEventListener('click', () => {
    const site = ctxSite;
    closeCtxMenu();
    if (site) startEdit(site);
  });
}
if (dom.ctxDelete) {
  dom.ctxDelete.addEventListener('click', async () => {
    const site = ctxSite;
    closeCtxMenu();
    if (!site) return;
    const ok = await confirmAction('Delete "' + site.title + '"?', 'This removes the entry from your shelf.');
    if (!ok) return;
    const res = await runOp({ kind: 'remove', id: site.id });
    if (!res) return;
    if (editingId === site.id) resetForm();
    toast('Deleted');
  });
}
document.addEventListener('pointerdown', (event) => {
  if (dom.ctxMenu && !dom.ctxMenu.hidden && !dom.ctxMenu.contains(event.target)) {
    closeCtxMenu();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && dom.ctxMenu && !dom.ctxMenu.hidden) closeCtxMenu();
});
window.addEventListener('scroll', closeCtxMenu, { passive: true });

// Keep multiple open surfaces in sync using cheap revision comparison.
C.subscribe((rawState) => {
  const normalized = L.normalizeState(rawState);
  if (normalized.state.rev && normalized.state.rev === state.rev) return;
  state = normalized.state;
  lastReport = normalized.report;
  render();
  refreshStorageMeter();
});

/* ---------------------------------------------------------- theme studio */

function syncCausticsLayer(host, instanceRef, theme, active) {
  if (!host || !window.ShelfWebGL) return null;
  if (!active) {
    if (instanceRef) {
      try { instanceRef.destroy(); } catch (_err) { /* ignore */ }
    }
    return null;
  }
  const colors = {
    deep: theme.causticColor1 || theme.bgAccent1,
    mid: theme.causticColor2 || theme.bgAccent2,
    hi: theme.causticColor3 || theme.accent
  };
  if (!instanceRef) {
    try { return window.ShelfWebGL.create(host, colors); } catch (_err) { return null; }
  }
  if (typeof instanceRef.setColors === 'function') instanceRef.setColors(colors);
  return instanceRef;
}

function applyLiveTheme(theme) {
  if (!TH || !theme) return;
  const clean = TH.applyTheme(theme, document.documentElement);
  TH.mountEmojiLayer(document.body, clean);
  const wantCaustics = clean.bgEffect === 'caustics';
  bgWebgl = syncCausticsLayer(document.body, bgWebgl, clean, wantCaustics);
  if (dom.themePreview) {
    TH.applyTheme(clean, dom.themePreview);
    TH.mountEmojiLayer(dom.themePreview, clean);
    previewWebgl = syncCausticsLayer(dom.themePreview, previewWebgl, clean, wantCaustics);
  }
  if (dom.thCausticBox) {
    dom.thCausticBox.hidden = !wantCaustics;
  }
}

function syncThemeControls(theme) {
  if (!TH || !dom.thBg || !theme) return;
  const t = TH.sanitizeTheme(theme);
  dom.thBg.value = t.bg;
  dom.thGlow1.value = t.bgAccent1;
  dom.thGlow2.value = t.bgAccent2;
  dom.thSurface.value = t.surface;
  dom.thAccent.value = t.accent;
  dom.thInk.value = t.ink;
  dom.thHigh.value = t.highColor;
  dom.thLow.value = t.lowColor;
  dom.thOpacity.value = String(t.surfaceOpacity);
  dom.thOpacityVal.textContent = Math.round(t.surfaceOpacity * 100) + '%';
  dom.thRadius.value = String(t.radius);
  dom.thRadiusVal.textContent = t.radius + 'px';
  dom.thBlur.value = String(t.blur);
  dom.thBlurVal.textContent = t.blur + 'px';
  dom.thCardStyle.value = t.cardStyle;
  dom.thBgEffect.value = t.bgEffect;
  if (dom.thCaustic1) dom.thCaustic1.value = t.causticColor1;
  if (dom.thCaustic2) dom.thCaustic2.value = t.causticColor2;
  if (dom.thCaustic3) dom.thCaustic3.value = t.causticColor3;
  dom.thEmojiOverlay.checked = t.emojiOverlay === true || t.bgEffect === 'emojis';
  dom.thEmojis.value = t.emojis;
  dom.thEmojiStyle.value = t.emojiStyle;
  dom.thEmojiDensity.value = t.emojiDensity;
  dom.thEmojiSpeed.value = t.emojiSpeed;
  dom.thEmojiSize.value = String(t.emojiSize);
  dom.thEmojiSizeVal.textContent = t.emojiSize + 'px';
  dom.thEmojiOpacity.value = String(t.emojiOpacity);
  dom.thEmojiOpacityVal.textContent = Math.round(t.emojiOpacity * 100) + '%';
}

function readDraftFromControls() {
  if (!TH) return null;
  return TH.sanitizeTheme({
    id: 'custom',
    name: 'Custom',
    bg: dom.thBg.value,
    bgAccent1: dom.thGlow1.value,
    bgAccent2: dom.thGlow2.value,
    surface: dom.thSurface.value,
    surfaceOpacity: Number(dom.thOpacity.value),
    accent: dom.thAccent.value,
    ink: dom.thInk.value,
    highColor: dom.thHigh.value,
    lowColor: dom.thLow.value,
    radius: Number(dom.thRadius.value),
    blur: Number(dom.thBlur.value),
    cardStyle: dom.thCardStyle.value,
    bgEffect: dom.thBgEffect.value,
    causticColor1: dom.thCaustic1 ? dom.thCaustic1.value : dom.thGlow1.value,
    causticColor2: dom.thCaustic2 ? dom.thCaustic2.value : dom.thGlow2.value,
    causticColor3: dom.thCaustic3 ? dom.thCaustic3.value : dom.thAccent.value,
    emojis: dom.thEmojis.value,
    emojiOverlay: dom.thEmojiOverlay.checked || dom.thBgEffect.value === 'emojis',
    emojiStyle: dom.thEmojiStyle.value,
    emojiDensity: dom.thEmojiDensity.value,
    emojiSize: Number(dom.thEmojiSize.value),
    emojiOpacity: Number(dom.thEmojiOpacity.value),
    emojiSpeed: dom.thEmojiSpeed.value
  });
}

function initThemeStudio() {
  if (!TH || !dom.themePresets) return;

  dom.themePresets.textContent = '';
  TH.PRESETS.forEach((preset) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-btn';
    const sw = document.createElement('span');
    sw.className = 'preset-swatch';
    sw.style.background = 'linear-gradient(135deg, ' + preset.bgAccent1 + ', ' + preset.bgAccent2 + ')';
    const label = document.createElement('span');
    label.textContent = preset.name;
    btn.append(sw, label);
    btn.addEventListener('click', () => {
      draftTheme = TH.sanitizeTheme(preset);
      syncThemeControls(draftTheme);
      applyLiveTheme(draftTheme);
    });
    dom.themePresets.appendChild(btn);
  });

  if (dom.emojiPacks) {
    dom.emojiPacks.textContent = '';
    TH.EMOJI_PACKS.forEach((pack) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-btn';
      btn.textContent = pack.value + ' ' + pack.label;
      btn.addEventListener('click', () => {
        dom.thEmojis.value = pack.value;
        dom.thEmojiOverlay.checked = true;
        draftTheme = readDraftFromControls();
        applyLiveTheme(draftTheme);
      });
      dom.emojiPacks.appendChild(btn);
    });
  }

  const liveInputs = [
    dom.thBg, dom.thGlow1, dom.thGlow2, dom.thSurface, dom.thAccent, dom.thInk,
    dom.thHigh, dom.thLow, dom.thOpacity, dom.thRadius, dom.thBlur, dom.thCardStyle,
    dom.thBgEffect, dom.thCaustic1, dom.thCaustic2, dom.thCaustic3,
    dom.thEmojiOverlay, dom.thEmojis, dom.thEmojiStyle,
    dom.thEmojiDensity, dom.thEmojiSpeed, dom.thEmojiSize, dom.thEmojiOpacity
  ];
  liveInputs.forEach((el) => {
    if (!el) return;
    el.addEventListener('input', () => {
      draftTheme = readDraftFromControls();
      syncThemeControls(draftTheme);
      applyLiveTheme(draftTheme);
    });
    el.addEventListener('change', () => {
      draftTheme = readDraftFromControls();
      syncThemeControls(draftTheme);
      applyLiveTheme(draftTheme);
    });
  });

  dom.thSave.addEventListener('click', async () => {
    draftTheme = readDraftFromControls();
    const res = await runOp({ kind: 'updateSettings', patch: { theme: draftTheme } });
    if (res) {
      applyLiveTheme(draftTheme);
      toast('Theme saved across Popup, Overlay & Manager');
    }
  });

  dom.thReset.addEventListener('click', async () => {
    draftTheme = TH.defaultTheme();
    syncThemeControls(draftTheme);
    applyLiveTheme(draftTheme);
    const res = await runOp({ kind: 'updateSettings', patch: { theme: null } });
    if (res) toast('Theme reset to default');
  });

  dom.thExport.addEventListener('click', () => {
    const json = TH.exportThemeJson(draftTheme || TH.defaultTheme());
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'site-shelf-theme.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Theme exported');
  });

  dom.thImport.addEventListener('click', () => dom.thImportFile.click());
  dom.thImportFile.addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = TH.importThemeJson(text);
      if (!parsed.ok) { toast(parsed.error); return; }
      draftTheme = parsed.theme;
      syncThemeControls(draftTheme);
      applyLiveTheme(draftTheme);
      toast('Theme loaded — click Save theme to apply everywhere');
    } catch (err) {
      toast('Could not read theme file.');
    }
  });
}

/* ------------------------------------------------------------------- init */

(async function init() {
  state = await loadState();
  if (TH) {
    draftTheme = state.settings && state.settings.theme
      ? TH.sanitizeTheme(state.settings.theme)
      : TH.defaultTheme();
    initThemeStudio();
    syncThemeControls(draftTheme);
    applyLiveTheme(draftTheme);
  }
  render();
  refreshStorageMeter();
  dom.url.focus();
})();
