/*
 * Site Shelf — pure data logic (v2).
 * No DOM, no chrome.* APIs. Loaded by the service worker, popup, overlay,
 * manager page, and Node tests.
 *
 * Security note: every value that reaches storage passes through sanitizeSite(),
 * which rejects non-http(s) URLs. The UI renders all user text with textContent
 * (never innerHTML), so stored text can never execute.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SiteLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCHEMA_VERSION = 2;
  var MAX_URL_LENGTH = 2048;
  var MAX_TITLE_LENGTH = 120;
  var MAX_NOTE_LENGTH = 500;
  var MAX_DESCRIPTION_LENGTH = 500;
  var MAX_GROUP_LENGTH = 40;
  var MAX_TAG_LENGTH = 24;
  var MAX_TAGS = 30;
  var MAX_ALIAS_LENGTH = 32;
  var MAX_ALIASES = 10;
  var DEFAULT_CAP = 5000;
  var MAX_SITES = DEFAULT_CAP;
  var MAX_QUARANTINE = 200;

  var PRIORITY_RANK = { high: 2, normal: 1, low: 0 };
  var VALID_PRIORITIES = { high: true, normal: true, low: true };
  var VALID_STATUSES = { none: true, later: true, reading: true, done: true };
  var SORT_TIERS = ['pinned', 'priority', 'lastUsedAt', 'uses', 'title'];

  var DEFAULT_SETTINGS = {
    sortMode: 'recency',
    cap: DEFAULT_CAP,
    layout: 'grid',
    audioSync: false,
    iconsOnly: false,
    autoSort: true,
    theme: null
  };

  // Schemes we must never store or open. Anything else that is not http(s) is
  // rejected after parsing below; this list only exists to give a clear error.
  var DENIED_SCHEMES = /^(javascript|data|vbscript|file|blob|about|chrome|chrome-extension|edge|moz-extension|ftp|ftps|mailto|tel|sms|intent|view-source):/i;
  var HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
  var TRACKING_PARAMS = /^(utm_\w+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid|igshid|yclid|spm|ref|ref_src|_ga|si)$/i;

  /* ---------------------------------------------------------------- helpers */

  function emptyLearned() {
    return {
      hostRules: {},
      keywordRules: {},
      groupStats: {},
      rankPrefs: { recencyWeight: 0.55, frequencyWeight: 0.30, groupBoostWeight: 0.15 },
      updatedAt: 0
    };
  }

  function cloneSettings(input) {
    var src = input && typeof input === 'object' ? input : {};
    var cap = Number(src.cap);
    if (!isFinite(cap) || cap < 1) cap = DEFAULT_CAP;
    else cap = Math.min(50000, Math.floor(cap));
    var sortMode = src.sortMode === 'frequency'
      ? 'frequency'
      : (src.sortMode === 'auto' ? 'auto' : 'recency');
    var theme = src.theme && typeof src.theme === 'object' ? Object.assign({}, src.theme) : null;
    return {
      sortMode: sortMode,
      cap: cap,
      layout: src.layout === 'list' ? 'list' : 'grid',
      audioSync: src.audioSync === true,
      iconsOnly: src.iconsOnly === true,
      autoSort: src.autoSort !== false,
      theme: theme
    };
  }

  function emptyState() {
    return {
      version: SCHEMA_VERSION,
      rev: 0,
      settings: cloneSettings(DEFAULT_SETTINGS),
      learned: emptyLearned(),
      sites: []
    };
  }

  function getCap(state) {
    if (state && state.settings && typeof state.settings.cap === 'number' && isFinite(state.settings.cap) && state.settings.cap >= 1) {
      return Math.floor(state.settings.cap);
    }
    return DEFAULT_CAP;
  }

  function getSortMode(stateOrMode) {
    var m = typeof stateOrMode === 'string'
      ? stateOrMode
      : (stateOrMode && stateOrMode.settings ? stateOrMode.settings.sortMode : 'recency');
    if (m === 'frequency') return 'frequency';
    if (m === 'auto') return 'auto';
    return 'recency';
  }

  function newId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // Strip control characters, collapse whitespace, clamp length.
  function cleanText(value, maxLength) {
    if (typeof value !== 'string') return '';
    var out = value
      .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return out.slice(0, maxLength);
  }

  function fold(value) {
    return String(value || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function sanitizeTokenList(value, maxLen, maxCount, forceLower) {
    var list = [];
    if (Array.isArray(value)) list = value;
    else if (typeof value === 'string') list = value.split(',');
    else return [];

    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length && out.length < maxCount; i++) {
      var item = cleanText(String(list[i] || ''), maxLen);
      if (forceLower) item = fold(item).trim();
      if (!item) continue;
      var key = forceLower ? item : item.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push(item);
    }
    return out;
  }

  function unionTokenLists(a, b, maxLen, maxCount, forceLower) {
    return sanitizeTokenList((a || []).concat(b || []), maxLen, maxCount, forceLower);
  }

  function preserveMeta(state, sites) {
    var learned = state && state.learned && typeof state.learned === 'object'
      ? state.learned
      : emptyLearned();
    return {
      version: state && Number.isInteger(state.version) ? state.version : SCHEMA_VERSION,
      rev: state && typeof state.rev === 'number' && isFinite(state.rev) && state.rev >= 0 ? Math.floor(state.rev) : 0,
      settings: cloneSettings(state && state.settings),
      learned: learned,
      sites: sites
    };
  }

  /**
   * Canonical key for duplicate detection only (not identity).
   * Strips tracking params, sorts query params, drops hash, strips trailing
   * slashes (keeping '/' for root), strips 'www.' and default ports, lowercases
   * hostname while preserving path case.
   */
  function dedupeKey(url) {
    try {
      var u = new URL(url);
      var keys = [];
      u.searchParams.forEach(function (_v, k) {
        if (TRACKING_PARAMS.test(k)) keys.push(k);
      });
      for (var i = 0; i < keys.length; i++) u.searchParams.delete(keys[i]);
      u.searchParams.sort();
      u.hash = '';
      var path = u.pathname.replace(/\/+$/, '') || '/';
      var port = (u.port === '80' || u.port === '443' || !u.port) ? '' : ':' + u.port;
      var host = u.hostname.replace(/^www\./i, '').toLowerCase();
      var search = u.searchParams.toString();
      return host + port + path + (search ? '?' + search : '');
    } catch (e) {
      return String(url || '').toLowerCase();
    }
  }

  /* ------------------------------------------------------------ url parsing */

  /**
   * Validate and normalise a user-typed address.
   * @returns {{ok: true, url: string} | {ok: false, error: string}}
   */
  function normalizeUrl(raw) {
    if (typeof raw !== 'string') return { ok: false, error: 'Address must be text.' };

    var value = raw.trim();
    if (!value) return { ok: false, error: 'Enter a website address.' };

    if (DENIED_SCHEMES.test(value)) {
      return { ok: false, error: 'Only http:// and https:// links are allowed.' };
    }

    if (value.length > MAX_URL_LENGTH) return { ok: false, error: 'That address is too long.' };

    // "example.com" -> "https://example.com"
    if (!HAS_SCHEME.test(value)) value = 'https://' + value;

    var parsed;
    try {
      parsed = new URL(value);
    } catch (e) {
      return { ok: false, error: 'That does not look like a valid address.' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// links are allowed.' };
    }

    // Never store credentials inside a saved URL.
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Remove the username and password from the address.' };
    }

    var host = parsed.hostname;
    if (!host) return { ok: false, error: 'That address is missing a domain name.' };

    var isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    var isIPv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    if (!isLocalhost && !isIPv4 && host.indexOf('.') === -1) {
      return { ok: false, error: 'That address is missing a domain name.' };
    }

    return { ok: true, url: parsed.href };
  }

  /** Human-friendly default title: the hostname without "www.". */
  function deriveTitle(url) {
    try {
      var host = new URL(url).hostname.replace(/^www\./i, '');
      return cleanText(host, MAX_TITLE_LENGTH) || 'Untitled site';
    } catch (e) {
      return 'Untitled site';
    }
  }

  /* --------------------------------------------------------- site records */

  /**
   * Turn arbitrary input into a safe v2 site record, or return an error.
   * @returns {{ok: true, site: object} | {ok: false, error: string}}
   */
  function sanitizeSite(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'Invalid entry.' };

    var normalized = normalizeUrl(input.url);
    if (!normalized.ok) return normalized;

    var title = cleanText(input.title, MAX_TITLE_LENGTH);
    if (!title) title = deriveTitle(normalized.url);

    var now = Date.now();
    var createdAt = typeof input.createdAt === 'number' && isFinite(input.createdAt) && input.createdAt >= 0
      ? input.createdAt
      : now;
    var updatedAt = typeof input.updatedAt === 'number' && isFinite(input.updatedAt) && input.updatedAt >= 0
      ? input.updatedAt
      : createdAt;

    var pinned = input.pinned === true;
    var priority = typeof input.priority === 'string' && VALID_PRIORITIES[input.priority]
      ? input.priority
      : 'normal';
    var status = typeof input.status === 'string' && VALID_STATUSES[input.status]
      ? input.status
      : 'none';

    return {
      ok: true,
      site: {
        id: typeof input.id === 'string' && input.id ? cleanText(input.id, 64) : newId(),
        title: title,
        url: normalized.url,
        group: cleanText(input.group, MAX_GROUP_LENGTH),
        tags: sanitizeTokenList(input.tags, MAX_TAG_LENGTH, MAX_TAGS, true),
        aliases: sanitizeTokenList(input.aliases, MAX_ALIAS_LENGTH, MAX_ALIASES, true),
        priority: priority,
        status: status,
        archived: input.archived === true,
        description: cleanText(input.description, MAX_DESCRIPTION_LENGTH),
        note: cleanText(input.note, MAX_NOTE_LENGTH),
        pinned: pinned,
        uses: typeof input.uses === 'number' && isFinite(input.uses) && input.uses >= 0 ? Math.floor(input.uses) : 0,
        lastUsedAt: typeof input.lastUsedAt === 'number' && isFinite(input.lastUsedAt) && input.lastUsedAt >= 0 ? input.lastUsedAt : 0,
        createdAt: createdAt,
        updatedAt: updatedAt,
        autoSorted: input.autoSorted === true,
        autoSortReason: input.autoSorted === true ? cleanText(input.autoSortReason, 160) : '',
        autoSortFields: input.autoSorted === true && Array.isArray(input.autoSortFields)
          ? sanitizeTokenList(input.autoSortFields, 20, 6, true)
          : [],
        autoSortedAt: input.autoSorted === true && typeof input.autoSortedAt === 'number' && isFinite(input.autoSortedAt) && input.autoSortedAt >= 0
          ? input.autoSortedAt
          : 0,
        autoLocked: input.autoLocked === true
      }
    };
  }

  function findDuplicate(sites, url, ignoreId) {
    var key = dedupeKey(url);
    for (var i = 0; i < sites.length; i++) {
      if (sites[i].id === ignoreId) continue;
      if (dedupeKey(sites[i].url) === key) return sites[i];
    }
    return null;
  }

  /**
   * Add a site. Never mutates the input state.
   * @returns {{state, site}} on success or {{error, existing}} on failure.
   */
  function addSite(state, input) {
    var result = sanitizeSite(input);
    if (!result.ok) return { error: result.error };

    var sites = (state && state.sites) || [];
    var cap = getCap(state);
    if (sites.length >= cap) {
      return { error: 'The shelf is full (' + cap + ' sites). Raise the limit or export/remove entries.' };
    }

    var existing = findDuplicate(sites, result.site.url, null);
    if (existing) return { error: 'Already on your shelf.', existing: existing };

    return {
      state: preserveMeta(state, sites.concat([result.site])),
      site: result.site
    };
  }

  function updateSite(state, id, patch) {
    var sites = (state && state.sites) || [];
    var index = -1;
    for (var i = 0; i < sites.length; i++) if (sites[i].id === id) index = i;
    if (index === -1) return { error: 'That site is no longer on your shelf.' };

    var merged = Object.assign({}, sites[index], patch, { id: id, updatedAt: Date.now() });
    var result = sanitizeSite(merged);
    if (!result.ok) return { error: result.error };

    if (dedupeKey(result.site.url) !== dedupeKey(sites[index].url)) {
      var existing = findDuplicate(sites, result.site.url, id);
      if (existing) return { error: 'Another site already uses that address.' };
    }

    var next = sites.slice();
    next[index] = result.site;
    return { state: preserveMeta(state, next), site: result.site };
  }

  function removeSite(state, id) {
    var sites = (state && state.sites) || [];
    return preserveMeta(state, sites.filter(function (s) { return s.id !== id; }));
  }

  function togglePin(state, id) {
    var sites = (state && state.sites) || [];
    var now = Date.now();
    return preserveMeta(state, sites.map(function (s) {
      return s.id === id ? Object.assign({}, s, { pinned: !s.pinned, updatedAt: now }) : s;
    }));
  }

  function recordUse(state, id, timestamp) {
    var sites = (state && state.sites) || [];
    var now = typeof timestamp === 'number' && isFinite(timestamp) ? timestamp : Date.now();
    return preserveMeta(state, sites.map(function (s) {
      if (s.id !== id) return s;
      return Object.assign({}, s, {
        uses: (s.uses || 0) + 1,
        lastUsedAt: now,
        updatedAt: now
      });
    }));
  }

  function updateSettings(state, patch) {
    var current = state || emptyState();
    var nextSettings = cloneSettings(Object.assign({}, current.settings, patch));
    return preserveMeta(Object.assign({}, current, { settings: nextSettings }), (current.sites || []).slice());
  }

  /* -------------------------------------------------------- reading / sorting */

  function autoScore(site, learned, now) {
    var prefs = (learned && learned.rankPrefs) || { recencyWeight: 0.55, frequencyWeight: 0.30, groupBoostWeight: 0.15 };
    var ts = typeof now === 'number' ? now : Date.now();
    var recency = 0;
    if (site.lastUsedAt > 0) {
      var ageDays = Math.max(0, (ts - site.lastUsedAt) / 86400000);
      recency = Math.exp(-ageDays / 14);
    }
    var freq = site.uses > 0 ? Math.min(1, Math.log1p(site.uses) / Math.log1p(50)) : 0;
    var groupBoost = 0;
    if (site.group && learned && learned.groupStats) {
      var gs = learned.groupStats[site.group.toLowerCase()];
      if (gs && gs.uses > 0) {
        groupBoost = Math.min(1, Math.log1p(gs.uses) / Math.log1p(40));
      }
    }
    return recency * (prefs.recencyWeight || 0.55) +
      freq * (prefs.frequencyWeight || 0.30) +
      groupBoost * (prefs.groupBoostWeight || 0.15);
  }

  /**
   * Five-tier shared comparator:
   *  1. pinned (always first)
   *  2. priority (high > normal > low)
   *  3. recency / frequency / adaptive auto score (depending on sortMode)
   *  4. tie-breaker usage metric
   *  5. title (natural, case-insensitive)
   */
  function compareSites(a, b, sortMode, opts) {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return a.pinned ? -1 : 1;

    var priA = PRIORITY_RANK[a.priority] != null ? PRIORITY_RANK[a.priority] : 1;
    var priB = PRIORITY_RANK[b.priority] != null ? PRIORITY_RANK[b.priority] : 1;
    if (priB !== priA) return priB - priA;

    var mode = getSortMode(sortMode);
    if (mode === 'auto') {
      var learned = opts && opts.learned ? opts.learned : null;
      var now = opts && typeof opts.now === 'number' ? opts.now : Date.now();
      var scoreDiff = autoScore(b, learned, now) - autoScore(a, learned, now);
      if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
    } else if (mode === 'frequency') {
      var usesFirst = (b.uses || 0) - (a.uses || 0);
      if (usesFirst !== 0) return usesFirst;
      var recSecond = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
      if (recSecond !== 0) return recSecond;
    } else {
      var recFirst = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
      if (recFirst !== 0) return recFirst;
      var usesSecond = (b.uses || 0) - (a.uses || 0);
      if (usesSecond !== 0) return usesSecond;
    }

    return String(a.title || '').localeCompare(String(b.title || ''), undefined, { numeric: true, sensitivity: 'base' });
  }

  function suggestedSites(sites, limit) {
    var max = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 5;
    return (Array.isArray(sites) ? sites : [])
      .filter(function (s) { return s && (s.uses || 0) > 0; })
      .sort(function (a, b) {
        var usesDiff = (b.uses || 0) - (a.uses || 0);
        if (usesDiff !== 0) return usesDiff;
        var recentDiff = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
        if (recentDiff !== 0) return recentDiff;
        return String(a.title || '').localeCompare(String(b.title || ''), undefined, { numeric: true, sensitivity: 'base' });
      })
      .slice(0, max);
  }

  function sortSites(sites, sortMode, opts) {
    var mode = getSortMode(sortMode);
    var sortOpts = opts || {};
    var now = typeof sortOpts.now === 'number' ? sortOpts.now : Date.now();
    var mergedOpts = { learned: sortOpts.learned || null, now: now };
    return sites.slice().sort(function (a, b) {
      return compareSites(a, b, mode, mergedOpts);
    });
  }

  /** Case-insensitive group name list (preserves first seen display casing). */
  function groupNames(sites) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < sites.length; i++) {
      var g = sites[i].group;
      if (!g) continue;
      var key = g.toLowerCase();
      if (!seen[key]) {
        seen[key] = true;
        out.push(g);
      }
    }
    return out.sort(function (a, b) {
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function matches(site, needle) {
    if (site.title.toLowerCase().indexOf(needle) !== -1) return true;
    if (site.url.toLowerCase().indexOf(needle) !== -1) return true;
    if ((site.group || '').toLowerCase().indexOf(needle) !== -1) return true;
    if ((site.note || '').toLowerCase().indexOf(needle) !== -1) return true;
    if ((site.description || '').toLowerCase().indexOf(needle) !== -1) return true;
    if (Array.isArray(site.tags)) {
      for (var i = 0; i < site.tags.length; i++) {
        if (site.tags[i].indexOf(needle) !== -1) return true;
      }
    }
    if (Array.isArray(site.aliases)) {
      for (var j = 0; j < site.aliases.length; j++) {
        if (site.aliases[j].indexOf(needle) !== -1) return true;
      }
    }
    return false;
  }

  /**
   * Search + group filter + sort, in one pass.
   * @param {Array} sites
   * @param {{query?: string, group?: string, sortMode?: string}} opts group: '' = all, '__none__' = ungrouped
   */
  function filterSites(sites, opts) {
    opts = opts || {};
    var needle = (opts.query || '').trim().toLowerCase();
    var group = opts.group || '';
    var groupKey = group.toLowerCase();

    var out = sites.filter(function (site) {
      if (needle && !matches(site, needle)) return false;
      if (!group) return true;
      if (group === '__none__') return !site.group;
      if (group === '__auto__') return site.autoSorted === true;
      return (site.group || '').toLowerCase() === groupKey;
    });
    return sortSites(out, opts.sortMode, { learned: opts.learned, now: opts.now });
  }

  /* ------------------------------------------------------- import / export */

  function exportPayload(state) {
    var current = state || emptyState();
    var sortMode = getSortMode(current);
    var sites = sortSites(current.sites || [], sortMode);
    return {
      app: 'site-shelf',
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      count: sites.length,
      settings: cloneSettings(current.settings),
      learned: current.learned && typeof current.learned === 'object' ? current.learned : emptyLearned(),
      sites: sites.map(function (s) {
        return {
          id: s.id,
          title: s.title,
          url: s.url,
          group: s.group || '',
          tags: Array.isArray(s.tags) ? s.tags.slice() : [],
          aliases: Array.isArray(s.aliases) ? s.aliases.slice() : [],
          priority: VALID_PRIORITIES[s.priority] ? s.priority : 'normal',
          status: VALID_STATUSES[s.status] ? s.status : 'none',
          archived: s.archived === true,
          description: s.description || '',
          note: s.note || '',
          pinned: !!s.pinned,
          uses: s.uses || 0,
          lastUsedAt: s.lastUsedAt || 0,
          createdAt: s.createdAt || 0,
          updatedAt: s.updatedAt || s.createdAt || 0,
          autoSorted: s.autoSorted === true,
          autoSortReason: s.autoSorted === true ? (s.autoSortReason || '') : '',
          autoSortFields: s.autoSorted === true && Array.isArray(s.autoSortFields) ? s.autoSortFields.slice() : [],
          autoSortedAt: s.autoSorted === true ? (s.autoSortedAt || 0) : 0,
          autoLocked: s.autoLocked === true
        };
      })
    };
  }

  /**
   * Parse an exported (or hand-written) JSON file and merge it into existing sites.
   * Preserves IDs and timestamps on v2 exports, upgrades v1 rows, and reports
   * deferred rows cleanly instead of silently stopping at the cap.
   * @returns {{ok: true, state, added, merged, skipped, deferred, errors: string[]} | {ok: false, error}}
   */
  function importPayload(state, text) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'That file is not valid JSON.' };
    }

    if (data && !Array.isArray(data) && Number.isInteger(data.version) && data.version > SCHEMA_VERSION) {
      return { ok: false, error: 'Cannot import a version ' + data.version + ' file with Site Shelf v' + SCHEMA_VERSION + '.' };
    }

    var rows = Array.isArray(data) ? data : data && Array.isArray(data.sites) ? data.sites : null;
    if (!rows) return { ok: false, error: 'No "sites" list found in that file.' };

    var current = state || emptyState();
    var cap = getCap(current);
    var sites = (current.sites || []).slice();
    var usedIds = Object.create(null);
    var indexByKey = Object.create(null);
    for (var k = 0; k < sites.length; k++) {
      usedIds[sites[k].id] = true;
      var existingKey = dedupeKey(sites[k].url);
      if (!(existingKey in indexByKey)) indexByKey[existingKey] = k;
    }

    var added = 0;
    var merged = 0;
    var skipped = 0;
    var deferred = 0;
    var errors = [];

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (typeof row === 'string') row = { url: row };
      var result = sanitizeSite(row);
      if (!result.ok) {
        skipped++;
        if (errors.length < 50) errors.push('Row ' + (i + 1) + ': ' + result.error);
        continue;
      }

      var key = dedupeKey(result.site.url);
      if (key in indexByKey) {
        var idx = indexByKey[key];
        var existing = sites[idx];
        sites[idx] = Object.assign({}, existing, {
          title: existing.title || result.site.title,
          group: existing.group || result.site.group,
          tags: unionTokenLists(existing.tags, result.site.tags, MAX_TAG_LENGTH, MAX_TAGS, true),
          aliases: unionTokenLists(existing.aliases, result.site.aliases, MAX_ALIAS_LENGTH, MAX_ALIASES, true),
          description: existing.description || result.site.description,
          note: existing.note || result.site.note,
          pinned: existing.pinned || result.site.pinned,
          priority: (PRIORITY_RANK[result.site.priority] || 1) > (PRIORITY_RANK[existing.priority] || 1)
            ? result.site.priority
            : existing.priority,
          status: existing.status !== 'none' ? existing.status : result.site.status,
          uses: Math.max(existing.uses || 0, result.site.uses || 0),
          lastUsedAt: Math.max(existing.lastUsedAt || 0, result.site.lastUsedAt || 0),
          createdAt: Math.min(existing.createdAt || result.site.createdAt, result.site.createdAt || existing.createdAt),
          updatedAt: Math.max(existing.updatedAt || 0, result.site.updatedAt || 0)
        });
        merged++;
      } else {
        if (sites.length >= cap) {
          deferred++;
          continue;
        }
        var incoming = result.site;
        if (usedIds[incoming.id]) {
          incoming = Object.assign({}, incoming, { id: newId() });
        }
        usedIds[incoming.id] = true;
        indexByKey[key] = sites.length;
        sites.push(incoming);
        added++;
      }
    }

    return {
      ok: true,
      state: preserveMeta(current, sites),
      added: added,
      merged: merged,
      skipped: skipped,
      deferred: deferred,
      errors: errors
    };
  }

  /**
   * Validation only. Never truncates on read, never silently drops duplicates,
   * and never overwrites the stored schema version.
   *
   * @returns {{state: object, report: {dropped: number, quarantined: Array, duplicates: Array, overCap: boolean}}}
   */
  function normalizeState(raw) {
    var report = { dropped: 0, quarantined: [], duplicates: [], overCap: false };
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sites)) {
      return { state: emptyState(), report: report };
    }

    var settings = cloneSettings(raw.settings);
    var sites = [];
    var seen = Object.create(null);
    var now = Date.now();

    for (var i = 0; i < raw.sites.length; i++) {
      var row = raw.sites[i];
      var result = sanitizeSite(row);
      if (!result.ok) {
        report.dropped++;
        if (report.quarantined.length < MAX_QUARANTINE) {
          report.quarantined.push({ raw: row, reason: result.error, at: now });
        }
        continue;
      }
      var key = dedupeKey(result.site.url);
      if (key in seen) {
        report.duplicates.push([seen[key], result.site.id]);
      } else {
        seen[key] = result.site.id;
      }
      sites.push(result.site);
    }

    report.overCap = sites.length > settings.cap;

    var out = {
      version: Number.isInteger(raw.version) ? raw.version : 1,
      rev: typeof raw.rev === 'number' && isFinite(raw.rev) && raw.rev >= 0 ? Math.floor(raw.rev) : 0,
      settings: settings,
      learned: raw.learned && typeof raw.learned === 'object' ? raw.learned : emptyLearned(),
      sites: sites
    };
    return { state: out, report: report };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    DEFAULT_CAP: DEFAULT_CAP,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    PRIORITY_RANK: PRIORITY_RANK,
    SORT_TIERS: SORT_TIERS,
    MAX_URL_LENGTH: MAX_URL_LENGTH,
    MAX_TITLE_LENGTH: MAX_TITLE_LENGTH,
    MAX_SITES: MAX_SITES,
    MAX_QUARANTINE: MAX_QUARANTINE,
    emptyState: emptyState,
    cloneSettings: cloneSettings,
    getCap: getCap,
    getSortMode: getSortMode,
    fold: fold,
    normalizeUrl: normalizeUrl,
    deriveTitle: deriveTitle,
    sanitizeSite: sanitizeSite,
    dedupeKey: dedupeKey,
    findDuplicate: findDuplicate,
    addSite: addSite,
    updateSite: updateSite,
    removeSite: removeSite,
    togglePin: togglePin,
    recordUse: recordUse,
    updateSettings: updateSettings,
    compareSites: compareSites,
    suggestedSites: suggestedSites,
    sortSites: sortSites,
    groupNames: groupNames,
    filterSites: filterSites,
    exportPayload: exportPayload,
    importPayload: importPayload,
    normalizeState: normalizeState
  };
});
