/*
 * Site Shelf — background service worker.
 *
 * Owns:
 *  - Single-writer mutation gateway (serialised with promise chain + Web Locks)
 *  - Schema migration execution + pre-migration backup + quarantine persistence
 *  - Privileged tab actions (opening saved sites + recording usage, focusing
 *    the manager tab via runtime.getContexts without needing the `tabs` permission)
 *  - On-demand overlay injection & toggle command
 */
'use strict';

if (typeof importScripts === 'function' && typeof self !== 'undefined' && !self.SiteLogic) {
  importScripts('/shared/sites.js', '/shared/migrations.js', '/shared/autosort.js', '/shared/nlp.js', '/shared/themes.js');
}

const MSG = {
  TOGGLE: 'shelf:toggle',
  CLOSE: 'shelf:close',
  OPEN: 'shelf:open',
  CURRENT_TAB: 'shelf:currentTab',
  MANAGE: 'shelf:manage',
  MUTATE: 'shelf:mutate'
};

const LOCK_NAME = 'site-shelf:state';
const QUARANTINE_KEY = 'shelf:quarantine';
const BACKUP_PREFIX = 'shelf:backup:';

/* ----------------------------------------------------------- mutation ops */

function buildOps(logic, autoSort, nlp) {
  return {
    add(state, op) {
      const input = op.input || {};
      const res = logic.addSite(state, input);
      if (res.error) return { error: res.error, existing: res.existing || null };

      let nextState = res.state;
      let site = res.site;
      const userSpecifiedGroup = Boolean(typeof input.group === 'string' && input.group.trim());

      if (autoSort) {
        if (userSpecifiedGroup) {
          site = Object.assign({}, site, { autoSorted: false, autoSortReason: '', autoSortFields: [], autoSortedAt: 0, autoLocked: true });
          const nextSites = nextState.sites.map((s) => (s.id === site.id ? site : s));
          nextState = Object.assign({}, nextState, {
            sites: nextSites,
            learned: autoSort.learnFromSite(state.learned, site)
          });
        } else if (nextState.settings && nextState.settings.autoSort !== false) {
          const applied = autoSort.applyToSite(site, state.learned);
          if (applied.changed) {
            site = applied.site;
            const nextSites = nextState.sites.map((s) => (s.id === site.id ? site : s));
            nextState = Object.assign({}, nextState, { sites: nextSites });
          }
        }
      }
      return { state: nextState, site: site };
    },
    update(state, op) {
      const patch = op.patch || {};
      const touchesPref = ('group' in patch) || ('tags' in patch) || ('priority' in patch);
      const mergedPatch = touchesPref
        ? Object.assign({}, patch, { autoSorted: false, autoSortReason: '', autoSortFields: [], autoSortedAt: 0, autoLocked: true })
        : patch;

      const res = logic.updateSite(state, op.id, mergedPatch);
      if (res.error) return { error: res.error };

      let nextState = res.state;
      if (autoSort && touchesPref) {
        nextState = Object.assign({}, nextState, {
          learned: autoSort.learnFromSite(state.learned, res.site)
        });
      }
      return { state: nextState, site: res.site };
    },
    remove(state, op) {
      return { state: logic.removeSite(state, op.id) };
    },
    pin(state, op) {
      return { state: logic.togglePin(state, op.id) };
    },
    recordUse(state, op) {
      let nextState = logic.recordUse(state, op.id, op.timestamp);
      if (autoSort) {
        const opened = nextState.sites.find((s) => s.id === op.id);
        if (opened) {
          nextState = Object.assign({}, nextState, {
            learned: autoSort.learnFromOpen(state.learned, opened, nextState.sites, op.timestamp)
          });
        }
      }
      return { state: nextState };
    },
    autoSort(state, op) {
      if (!autoSort) return { error: 'Auto-sort module unavailable.' };
      const res = autoSort.applyToAll(state.sites, state.learned, { force: Boolean(op.force) });
      return {
        state: Object.assign({}, state, { sites: res.sites }),
        sortedCount: res.count
      };
    },
    learnFromPresent(state, op) {
      if (!autoSort) return { error: 'Auto-sort module unavailable.' };
      const res = autoSort.learnFromSites(state.sites, state.learned, { merge: Boolean(op.merge) });
      const info = autoSort.summary(res.learned);
      return {
        state: Object.assign({}, state, { learned: res.learned }),
        sitesScanned: res.sitesScanned,
        summary: info
      };
    },
    confirmAutoSort(state, op) {
      if (!autoSort) return { error: 'Auto-sort module unavailable.' };
      let learned = state.learned;
      let confirmed = 0;
      const sites = state.sites.map((s) => {
        if (op.id && s.id !== op.id) return s;
        if (!s.autoSorted) return s;
        confirmed++;
        learned = autoSort.learnFromSite(learned, s);
        return Object.assign({}, s, {
          autoSorted: false,
          autoSortReason: '',
          autoSortFields: [],
          autoSortedAt: 0,
          autoLocked: true
        });
      });
      return {
        state: Object.assign({}, state, { sites, learned }),
        confirmedCount: confirmed
      };
    },
    resetLearned(state) {
      if (!autoSort) return { error: 'Auto-sort module unavailable.' };
      return {
        state: Object.assign({}, state, { learned: autoSort.emptyLearned() })
      };
    },
    learnVocab(state, op) {
      if (!nlp) return { error: 'NLP module unavailable.' };
      const phrase = String(op.phrase || '').trim();
      const targetGroup = String(op.targetGroup || '').trim();
      if (!phrase || !targetGroup) return { error: 'Enter both a phrase and a target group.' };
      return {
        state: Object.assign({}, state, {
          learned: nlp.learnVocab(state.learned, phrase, targetGroup)
        })
      };
    },
    removeVocab(state, op) {
      if (!nlp) return { error: 'NLP module unavailable.' };
      return {
        state: Object.assign({}, state, {
          learned: nlp.removeVocab(state.learned, op.phrase)
        })
      };
    },
    nlpExecute(state, op) {
      if (!nlp) return { error: 'NLP module unavailable.' };
      const res = nlp.query(state.sites, op.text, state.learned, op.now);
      const parsed = res.parsed;
      const matched = res.sites;
      const matchedIds = new Set(matched.map((s) => s.id));
      const now = typeof op.now === 'number' ? op.now : Date.now();

      if (parsed.intent === 'search') {
        return { intent: 'search', parsed, matchedIds: Array.from(matchedIds), affectedCount: matched.length };
      }

      if (parsed.intent === 'sort' && parsed.action && parsed.action.sortMode) {
        return {
          state: logic.updateSettings(state, { sortMode: parsed.action.sortMode }),
          intent: 'sort',
          parsed,
          affectedCount: 1
        };
      }

      if (parsed.intent === 'dedupe') {
        const seen = new Set();
        const kept = [];
        let removed = 0;
        for (const s of state.sites) {
          const key = logic.dedupeKey(s.url);
          if (seen.has(key)) { removed++; continue; }
          seen.add(key);
          kept.push(s);
        }
        return {
          state: Object.assign({}, state, { sites: kept }),
          intent: 'dedupe',
          parsed,
          affectedCount: removed
        };
      }

      if (parsed.intent === 'move' && parsed.action && parsed.action.targetGroup) {
        const target = parsed.action.targetGroup;
        let learned = state.learned;
        let affected = 0;
        const sites = state.sites.map((s) => {
          if (!matchedIds.has(s.id)) return s;
          affected++;
          const updated = Object.assign({}, s, {
            group: target,
            autoSorted: false,
            autoSortReason: '',
            autoSortFields: [],
            autoSortedAt: 0,
            autoLocked: true,
            updatedAt: now
          });
          if (autoSort) learned = autoSort.learnFromSite(learned, updated, now);
          return updated;
        });
        return {
          state: Object.assign({}, state, { sites, learned }),
          intent: 'move',
          parsed,
          targetGroup: target,
          affectedCount: affected
        };
      }

      if (parsed.intent === 'archive' || parsed.intent === 'unarchive') {
        const flag = parsed.intent === 'archive';
        let affected = 0;
        const sites = state.sites.map((s) => {
          if (!matchedIds.has(s.id)) return s;
          if (s.archived === flag) return s;
          affected++;
          return Object.assign({}, s, { archived: flag, updatedAt: now });
        });
        return {
          state: Object.assign({}, state, { sites }),
          intent: parsed.intent,
          parsed,
          affectedCount: affected
        };
      }

      if (parsed.intent === 'pin' || parsed.intent === 'unpin') {
        const flag = parsed.intent === 'pin';
        let affected = 0;
        const sites = state.sites.map((s) => {
          if (!matchedIds.has(s.id)) return s;
          if (Boolean(s.pinned) === flag) return s;
          affected++;
          return Object.assign({}, s, { pinned: flag, updatedAt: now });
        });
        return {
          state: Object.assign({}, state, { sites }),
          intent: parsed.intent,
          parsed,
          affectedCount: affected
        };
      }

      if (parsed.intent === 'delete') {
        const kept = state.sites.filter((s) => !matchedIds.has(s.id));
        return {
          state: Object.assign({}, state, { sites: kept }),
          intent: 'delete',
          parsed,
          affectedCount: state.sites.length - kept.length
        };
      }

      return { intent: parsed.intent, parsed, affectedCount: 0 };
    },
    import(state, op) {
      const res = logic.importPayload(state, op.text);
      if (!res.ok) return { error: res.error };
      return {
        state: res.state,
        added: res.added,
        merged: res.merged,
        skipped: res.skipped,
        deferred: res.deferred,
        errors: res.errors
      };
    },
    clear(state) {
      return {
        state: Object.assign({}, logic.emptyState(), {
          rev: state.rev || 0,
          settings: logic.cloneSettings(state.settings),
          learned: state.learned
        })
      };
    },
    updateSettings(state, op) {
      return { state: logic.updateSettings(state, op.patch || {}) };
    }
  };
}

/**
 * Create a serialized single-writer mutation gateway.
 * Exported for concurrency testing in Node without needing a real browser.
 */
function createGateway(storage, logic, migrations, locksApi, autoSort, nlp) {
  const ops = buildOps(logic, autoSort || null, nlp || null);
  let queue = Promise.resolve();

  function withLock(task) {
    if (locksApi && typeof locksApi.request === 'function') {
      return locksApi.request(LOCK_NAME, task);
    }
    return task();
  }

  function mutate(fn) {
    const run = queue.then(() => withLock(async () => {
      const data = await storage.get(['state', QUARANTINE_KEY, 'iconsOnly']);
      const raw = data ? data.state : undefined;
      const hadExplicitIconsOnly = Boolean(
        raw && raw.settings && typeof raw.settings.iconsOnly === 'boolean'
      );

      const migrated = migrations.migrate(raw);
      if (!migrated.ok) {
        return { error: migrated.error, future: Boolean(migrated.future) };
      }

      const normalized = logic.normalizeState(migrated.state);
      const current = normalized.state;
      const report = normalized.report;

      // Preserve legacy top-level `iconsOnly` preference when upgrading from v1.
      const legacyIconsOnly = data && typeof data.iconsOnly === 'boolean' ? data.iconsOnly : null;
      if (!hadExplicitIconsOnly && legacyIconsOnly !== null) {
        current.settings.iconsOnly = legacyIconsOnly;
      }

      const outcome = fn(current, report);
      if (!outcome || outcome.error) {
        return outcome || { error: 'Mutation failed.' };
      }

      const writes = {};
      if (migrated.backup) {
        writes[migrated.backup.key] = migrated.backup.value;
      }

      if (report.quarantined && report.quarantined.length > 0) {
        const existingQ = Array.isArray(data && data[QUARANTINE_KEY]) ? data[QUARANTINE_KEY] : [];
        const maxQ = logic.MAX_QUARANTINE || 200;
        writes[QUARANTINE_KEY] = existingQ.concat(report.quarantined).slice(-maxQ);
      }

      if (outcome.state) {
        const next = {
          version: logic.SCHEMA_VERSION,
          rev: (current.rev || 0) + 1,
          settings: logic.cloneSettings(outcome.state.settings || current.settings),
          learned: outcome.state.learned || current.learned || (autoSort ? autoSort.emptyLearned() : {}),
          sites: outcome.state.sites
        };
        writes.state = next;
        await storage.set(writes);
        if (!hadExplicitIconsOnly && legacyIconsOnly !== null && typeof storage.remove === 'function') {
          await storage.remove('iconsOnly').catch(() => {});
        }
        return Object.assign({}, outcome, { state: next, rev: next.rev });
      }

      if (Object.keys(writes).length > 0) {
        await storage.set(writes);
      }
      return outcome;
    }));

    // Never let one failure poison subsequent queued operations.
    queue = run.catch(() => {});
    return run;
  }

  function applyOp(op) {
    const kind = op && op.kind;
    const handler = kind ? ops[kind] : null;
    if (!handler) {
      return Promise.resolve({ error: 'Unknown operation.' });
    }
    return mutate((state) => handler(state, op));
  }

  return { mutate, applyOp, ops };
}

/* ----------------------------------------------------- browser runtime */

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  const logic = self.SiteLogic;
  const migrations = self.SiteMigrations;
  const autoSort = self.AutoSort || null;
  const nlp = self.SiteNLP || null;
  const gateway = createGateway(
    chrome.storage.local,
    logic,
    migrations,
    typeof navigator !== 'undefined' ? navigator.locks : null,
    autoSort,
    nlp
  );

  // Coalesce concurrent injections per tab with a Promise instead of a Set.
  const injections = new Map();
  let cachedOverlayCss = null;

  /** Load and cache the overlay stylesheet so it can be injected into the shadow root. */
  async function getOverlayCss() {
    if (cachedOverlayCss !== null) return cachedOverlayCss;
    const cssUrl = chrome.runtime.getURL('overlay/overlay.css');
    const res = await fetch(cssUrl);
    if (!res.ok) throw new Error('Could not load overlay.css: ' + res.status);
    cachedOverlayCss = await res.text();
    return cachedOverlayCss;
  }

  /** Send a message to the content script in a tab, returning its reply or null. */
  async function sendToTab(tabId, message) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      return null;
    }
  }

  /**
   * Open (or focus) the full-tab manager page using runtime.getContexts (Chrome 116+)
   * so we never need the broad `tabs` permission.
   */
  async function openManager() {
    const managerUrl = chrome.runtime.getURL('manager.html');
    try {
      if (typeof chrome.runtime.getContexts === 'function') {
        const contexts = await chrome.runtime.getContexts({
          contextTypes: ['TAB'],
          documentUrls: [managerUrl]
        });
        if (contexts && contexts.length > 0) {
          const existing = contexts[0];
          if (typeof existing.tabId === 'number' && existing.tabId >= 0) {
            await chrome.tabs.update(existing.tabId, { active: true });
          }
          if (typeof existing.windowId === 'number' && existing.windowId >= 0) {
            await chrome.windows.update(existing.windowId, { focused: true });
          }
          return;
        }
      }
    } catch (err) { /* fall through */ }

    try {
      await chrome.runtime.openOptionsPage();
    } catch (err) {
      await chrome.tabs.create({ url: managerUrl, active: true });
    }
  }

  async function doInject(tab) {
    try {
      const css = await getOverlayCss();
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (text) => { window.__SHELF_CSS__ = text; },
        args: [css]
      });
    } catch (err) {
      console.warn('[Site Shelf] could not inject CSS on this page:', err.message);
      return false;
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: [
          'overlay/content.js',
          'shared/sites.js',
          'shared/nlp.js',
          'shared/themes.js',
          'shared/favicon.js',
          'shared/ui-client.js',
          'overlay/template.js',
          'overlay/webgl-bg.js',
          'overlay/overlay.js'
        ]
      });
    } catch (err) {
      console.warn('[Site Shelf] could not inject scripts on this page:', err.message);
      return false;
    }

    const reply = await sendToTab(tab.id, { type: MSG.TOGGLE });
    return Boolean(reply && reply.ok);
  }

  /** Inject the overlay CSS and modules on demand, coalescing fast double-taps. */
  function injectAndSend(tab) {
    if (!tab || !tab.id) return Promise.resolve(false);
    if (tab.url && !/^https?:|^file:/i.test(tab.url)) return Promise.resolve(false);
    const inflight = injections.get(tab.id);
    if (inflight) return inflight;

    const run = doInject(tab).finally(() => injections.delete(tab.id));
    injections.set(tab.id, run);
    return run;
  }

  async function toggleOnTab(tab) {
    if (!tab) {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      tab = tabs && tabs[0];
    }
    if (!tab || !tab.id) {
      await openManager();
      return;
    }

    const reply = await sendToTab(tab.id, { type: MSG.TOGGLE });
    if (reply && reply.ready) return;

    const injected = await injectAndSend(tab);
    if (!injected) {
      await openManager();
    }
  }

  /**
   * Validate before opening and record usage in the single writer.
   * Every UI surface routes opens here so usage tracking is consistent.
   */
  async function openSavedUrl(url, siteId, sender) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      return false;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;

    await chrome.tabs.create({ url: parsed.href, active: true });

    if (siteId) {
      await gateway.applyOp({ kind: 'recordUse', id: siteId }).catch(() => {});
    }

    if (sender && sender.tab && sender.tab.id) {
      await sendToTab(sender.tab.id, { type: MSG.CLOSE });
    }
    return true;
  }

  chrome.commands.onCommand.addListener((command) => {
    if (command === 'toggle-shelf') {
      toggleOnTab(null).catch((err) => console.warn('[Site Shelf]', err.message));
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === MSG.MUTATE) {
      gateway.applyOp(message.op)
        .then((outcome) => sendResponse(Object.assign({ ok: !outcome.error }, outcome)))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Mutation failed.' }));
      return true;
    }

    if (message.type === MSG.OPEN && typeof message.url === 'string') {
      openSavedUrl(message.url, message.siteId, sender)
        .then((ok) => sendResponse({ ok }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === MSG.TOGGLE) {
      toggleOnTab(null)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === MSG.CURRENT_TAB) {
      if (sender && sender.tab && sender.tab.url) {
        sendResponse({ url: sender.tab.url || '', title: sender.tab.title || '' });
        return;
      }
      chrome.tabs.query({ active: true, lastFocusedWindow: true })
        .then((tabs) => {
          const tab = tabs && tabs[0];
          sendResponse(tab ? { url: tab.url || '', title: tab.title || '' } : null);
        })
        .catch(() => sendResponse(null));
      return true;
    }

    if (message.type === MSG.MANAGE) {
      openManager()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
  });
}

if (typeof module === 'object' && module.exports) {
  module.exports = { createGateway, buildOps, QUARANTINE_KEY, BACKUP_PREFIX };
}
