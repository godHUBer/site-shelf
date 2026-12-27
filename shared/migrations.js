/*
 * Site Shelf — schema migration registry.
 * Pure, zero dependencies. Loaded by the service worker and Node tests.
 *
 * Invariants:
 *  - Idempotent: running migrate() on current state is a no-op.
 *  - Forward-only: unknown future versions return { ok: false, future: true }
 *    so an older build never destroys a newer profile.
 *  - Backup-friendly: when any migration runs, returns a deep snapshot of the
 *    original raw blob so the writer can persist it under shelf:backup:<v>.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SiteMigrations = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCHEMA_VERSION = 2;

  function cloneValue(value) {
    try {
      if (typeof structuredClone === 'function') return structuredClone(value);
    } catch (e) { /* fall through */ }
    return JSON.parse(JSON.stringify(value));
  }

  function defaultV2State() {
    return {
      version: SCHEMA_VERSION,
      rev: 0,
      settings: {
        sortMode: 'recency',
        cap: 5000,
        layout: 'grid',
        audioSync: false,
        iconsOnly: false
      },
      sites: []
    };
  }

  var MIGRATIONS = {
    // 1 -> 2: keep legacy `group` as a manual folder alongside tags; add
    // priority/status/archived/description/aliases/updatedAt, settings, and rev.
    1: function (s) {
      var now = Date.now();
      var srcSites = Array.isArray(s.sites) ? s.sites : [];
      var sites = srcSites.map(function (x) {
        if (!x || typeof x !== 'object') return x;
        var createdAt = typeof x.createdAt === 'number' && isFinite(x.createdAt) ? x.createdAt : now;
        return Object.assign({}, x, {
          tags: Array.isArray(x.tags) ? x.tags : [],
          aliases: Array.isArray(x.aliases) ? x.aliases : [],
          priority: x.priority || (x.pinned ? 'high' : 'normal'),
          status: x.status || 'none',
          archived: x.archived === true,
          description: typeof x.description === 'string' ? x.description : '',
          updatedAt: typeof x.updatedAt === 'number' && isFinite(x.updatedAt) ? x.updatedAt : createdAt
        });
      });

      var prevSettings = s.settings && typeof s.settings === 'object' ? s.settings : {};
      return Object.assign({}, s, {
        sites: sites,
        settings: Object.assign({
          sortMode: 'recency',
          cap: 5000,
          layout: 'grid',
          audioSync: false,
          iconsOnly: false
        }, prevSettings),
        rev: typeof s.rev === 'number' && isFinite(s.rev) && s.rev >= 0 ? Math.floor(s.rev) : 0
      });
    }
  };

  /**
   * Migrate a raw persisted state object up to SCHEMA_VERSION.
   * @returns {{ok: true, state: object, applied: number[], backup: {key: string, value: object} | null}
   *          | {ok: false, error: string, future?: boolean}}
   */
  function migrate(raw) {
    if (!raw || typeof raw !== 'object') {
      return { ok: true, state: defaultV2State(), applied: [], backup: null };
    }

    var startVersion = Number.isInteger(raw.version) ? raw.version : 1;
    if (startVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        future: true,
        error: 'Cannot read a version ' + startVersion + ' shelf. Export it and update Site Shelf.'
      };
    }

    if (startVersion === SCHEMA_VERSION) {
      return { ok: true, state: raw, applied: [], backup: null };
    }

    var snapshot = cloneValue(raw);
    var state = cloneValue(raw);
    var version = startVersion;
    var applied = [];

    while (version < SCHEMA_VERSION) {
      var step = MIGRATIONS[version];
      if (!step) {
        return {
          ok: false,
          error: 'Cannot migrate a version ' + version + ' shelf. Export it and file a bug.'
        };
      }
      state = step(state);
      version += 1;
      state.version = version;
      applied.push(version);
    }

    return {
      ok: true,
      state: state,
      applied: applied,
      backup: { key: 'shelf:backup:' + startVersion, value: snapshot }
    };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    MIGRATIONS: MIGRATIONS,
    migrate: migrate
  };
});
