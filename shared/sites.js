/*
 * Site Shelf — pure data logic.
 * No DOM, no chrome.* APIs. Loaded by the overlay, the manager page, and Node tests.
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

  var SCHEMA_VERSION = 1;
  var MAX_URL_LENGTH = 2048;
  var MAX_TITLE_LENGTH = 120;
  var MAX_NOTE_LENGTH = 500;
  var MAX_GROUP_LENGTH = 40;
  var MAX_SITES = 2000;

  // Schemes we must never store or open. Anything else that is not http(s) is
  // rejected after parsing below; this list only exists to give a clear error.
  var DENIED_SCHEMES = /^(javascript|data|vbscript|file|blob|about|chrome|chrome-extension|edge|moz-extension|ftp|ftps|mailto|tel|sms|intent|view-source):/i;
  var HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

  /* ---------------------------------------------------------------- helpers */

  function emptyState() {
    return { version: SCHEMA_VERSION, sites: [] };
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

  // Two URLs are "the same site" if they differ only by trailing slash, case in
  // the host, or a default port. Used for duplicate detection only.
  function dedupeKey(url) {
    try {
      var u = new URL(url);
      var path = u.pathname.replace(/\/+$/, '');
      return (u.hostname.toLowerCase() + (u.port ? ':' + u.port : '') + path + u.search).toLowerCase();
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
   * Turn arbitrary input into a safe site record, or return an error.
   * @returns {{ok: true, site: object} | {ok: false, error: string}}
   */
  function sanitizeSite(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'Invalid entry.' };

    var normalized = normalizeUrl(input.url);
    if (!normalized.ok) return normalized;

    var title = cleanText(input.title, MAX_TITLE_LENGTH);
    if (!title) title = deriveTitle(normalized.url);

    return {
      ok: true,
      site: {
        id: typeof input.id === 'string' && input.id ? cleanText(input.id, 64) : newId(),
        title: title,
        url: normalized.url,
        group: cleanText(input.group, MAX_GROUP_LENGTH),
        note: cleanText(input.note, MAX_NOTE_LENGTH),
        pinned: input.pinned === true,
        uses: typeof input.uses === 'number' && isFinite(input.uses) && input.uses >= 0 ? Math.floor(input.uses) : 0,
        lastUsedAt: typeof input.lastUsedAt === 'number' && isFinite(input.lastUsedAt) && input.lastUsedAt >= 0 ? input.lastUsedAt : 0,
        createdAt: typeof input.createdAt === 'number' && isFinite(input.createdAt) ? input.createdAt : Date.now()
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
    if (sites.length >= MAX_SITES) return { error: 'The shelf is full (2000 sites).' };

    var existing = findDuplicate(sites, result.site.url, null);
    if (existing) return { error: 'Already on your shelf.', existing: existing };

    return {
      state: { version: SCHEMA_VERSION, sites: sites.concat([result.site]) },
      site: result.site
    };
  }

  function updateSite(state, id, patch) {
    var sites = (state && state.sites) || [];
    var index = -1;
    for (var i = 0; i < sites.length; i++) if (sites[i].id === id) index = i;
    if (index === -1) return { error: 'That site is no longer on your shelf.' };

    var merged = Object.assign({}, sites[index], patch, { id: id });
    var result = sanitizeSite(merged);
    if (!result.ok) return { error: result.error };

    if (dedupeKey(result.site.url) !== dedupeKey(sites[index].url)) {
      var existing = findDuplicate(sites, result.site.url, id);
      if (existing) return { error: 'Another site already uses that address.' };
    }

    var next = sites.slice();
    next[index] = result.site;
    return { state: { version: SCHEMA_VERSION, sites: next }, site: result.site };
  }

  function removeSite(state, id) {
    var sites = (state && state.sites) || [];
    return { version: SCHEMA_VERSION, sites: sites.filter(function (s) { return s.id !== id; }) };
  }

  function togglePin(state, id) {
    var sites = (state && state.sites) || [];
    return {
      version: SCHEMA_VERSION,
      sites: sites.map(function (s) {
        return s.id === id ? Object.assign({}, s, { pinned: !s.pinned }) : s;
      })
    };
  }

  function recordUse(state, id, timestamp) {
    var sites = (state && state.sites) || [];
    var now = typeof timestamp === 'number' && isFinite(timestamp) ? timestamp : Date.now();
    return {
      version: SCHEMA_VERSION,
      sites: sites.map(function (s) {
        if (s.id !== id) return s;
        return Object.assign({}, s, {
          uses: (s.uses || 0) + 1,
          lastUsedAt: now
        });
      })
    };
  }

  /* -------------------------------------------------------- reading / sorting */

  // Most used first, then most recently used, then pinned, then by title.
  function sortSites(sites) {
    return sites.slice().sort(function (a, b) {
      var usesDiff = (b.uses || 0) - (a.uses || 0);
      if (usesDiff !== 0) return usesDiff;
      var recentDiff = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
      if (recentDiff !== 0) return recentDiff;
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function groupNames(sites) {
    var seen = Object.create(null);
    sites.forEach(function (s) { if (s.group) seen[s.group] = true; });
    return Object.keys(seen).sort(function (a, b) {
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function matches(site, needle) {
    return (
      site.title.toLowerCase().indexOf(needle) !== -1 ||
      site.url.toLowerCase().indexOf(needle) !== -1 ||
      (site.group || '').toLowerCase().indexOf(needle) !== -1 ||
      (site.note || '').toLowerCase().indexOf(needle) !== -1
    );
  }

  /**
   * Search + group filter + sort, in one pass.
   * @param {Array} sites
   * @param {{query?: string, group?: string}} opts group: '' = all, '__none__' = ungrouped
   */
  function filterSites(sites, opts) {
    opts = opts || {};
    var needle = (opts.query || '').trim().toLowerCase();
    var group = opts.group || '';

    var out = sites.filter(function (site) {
      if (needle && !matches(site, needle)) return false;
      if (!group) return true;
      if (group === '__none__') return !site.group;
      return site.group === group;
    });
    return sortSites(out);
  }

  /* ------------------------------------------------------- import / export */

  function exportPayload(state) {
    var sites = sortSites((state && state.sites) || []);
    return {
      app: 'site-shelf',
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      count: sites.length,
      sites: sites.map(function (s) {
        return {
          title: s.title,
          url: s.url,
          group: s.group || '',
          note: s.note || '',
          pinned: !!s.pinned,
          uses: s.uses || 0,
          lastUsedAt: s.lastUsedAt || 0
        };
      })
    };
  }

  /**
   * Parse an exported (or hand-written) JSON file and merge it into existing sites.
   * Invalid rows are skipped and reported, never fatal.
   * @returns {{ok: true, state, added, merged, skipped, errors: string[]} | {ok: false, error}}
   */
  function importPayload(state, text) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'That file is not valid JSON.' };
    }

    var rows = Array.isArray(data) ? data : data && Array.isArray(data.sites) ? data.sites : null;
    if (!rows) return { ok: false, error: 'No "sites" list found in that file.' };

    var current = state || emptyState();
    var sites = (current.sites || []).slice();
    var added = 0;
    var merged = 0;
    var skipped = 0;
    var errors = [];

    for (var i = 0; i < rows.length && sites.length < MAX_SITES; i++) {
      var row = rows[i];
      if (typeof row === 'string') row = { url: row };
      var result = sanitizeSite(row);
      if (!result.ok) {
        skipped++;
        errors.push('Row ' + (i + 1) + ': ' + result.error);
        continue;
      }
      var existing = findDuplicate(sites, result.site.url, null);
      if (existing) {
        // Same address: keep the existing entry, fill in anything it is missing.
        var idx = sites.indexOf(existing);
        sites[idx] = Object.assign({}, existing, {
          group: existing.group || result.site.group,
          note: existing.note || result.site.note,
          pinned: existing.pinned || result.site.pinned
        });
        merged++;
      } else {
        sites.push(result.site);
        added++;
      }
    }

    return {
      ok: true,
      state: { version: SCHEMA_VERSION, sites: sites },
      added: added,
      merged: merged,
      skipped: skipped,
      errors: errors
    };
  }

  /** Make sure whatever we read back out of storage is safe to render. */
  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sites)) return emptyState();
    var sites = [];
    var seen = Object.create(null);
    for (var i = 0; i < raw.sites.length && sites.length < MAX_SITES; i++) {
      var result = sanitizeSite(raw.sites[i]);
      if (!result.ok) continue;
      var key = dedupeKey(result.site.url);
      if (seen[key]) continue;
      seen[key] = true;
      sites.push(result.site);
    }
    return { version: SCHEMA_VERSION, sites: sites };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    MAX_URL_LENGTH: MAX_URL_LENGTH,
    MAX_TITLE_LENGTH: MAX_TITLE_LENGTH,
    MAX_SITES: MAX_SITES,
    emptyState: emptyState,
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
    sortSites: sortSites,
    groupNames: groupNames,
    filterSites: filterSites,
    exportPayload: exportPayload,
    importPayload: importPayload,
    normalizeState: normalizeState
  };
});
