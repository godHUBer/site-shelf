# Site Shelf — Architecture Audit & Fix Plan

**Audience:** Pushpan (maintainer)
**Scope:** Every architectural problem raised in the review (§5 and §7), plus seven defects found while verifying the code. Each problem gets: evidence → root cause → concrete fix → acceptance criteria.
**Baseline:** `main` @ `15861a1` (v2.0.0, MV3, ~3,500 lines, no build step, no tests).

**How to use this doc:** read §0 for the verdict, then work §1 top to bottom (these are blockers), then §2 (the review's items), then §3–§5 which define the target architecture the rest of the fixes hang off. §10 is the PR-sized execution order.

---

## 0. Executive summary

### 0.1 Claim verification

I read every file the review cites. Here is what holds up.

| # | Review claim | Verdict | Evidence |
|---|---|---|---|
| 1 | `SCHEMA_VERSION = 1`, no real migrations | **True** | `shared/sites.js:16`, `normalizeState()` ignores the stored version and stamps the current one (`:362-378`) |
| 2 | Hard cap of 2,000 sites | **True — and worse than stated** | `MAX_SITES` at `:21`, enforced on the **read path** at `:366` (see P0-4) |
| 3 | Search is naive substring only | **True** | `matches()` at `:252-259` |
| 4 | One group per site | **True** | `group` is a single string, `:126-147` |
| 5 | Usage sorting runs before pin sorting | **True** | `sortSites()` at `:233-244` |
| 6 | JSON-only import/export, no HTML | **True** | `exportPayload()` `:282`, `importPayload()` `:305` |
| 7 | Local storage only | **True** | `chrome.storage.local` in all three surfaces |
| 8 | Mutations are scattered across UI contexts | **True, and it already causes lost updates** | see P0-5 |
| 9 | `scripting` permission missing despite `chrome.scripting` use | **True** | `manifest.json:7-12` vs `overlay/background.js:89,103` |
| 10 | Background listens for `toggle-shelf`, manifest declares `_execute_action` | **True, but the diagnosis is incomplete** | `background.js:138` vs `manifest.json:33-40` — see P0-1/P0-2, the worker is never loaded at all |
| 11 | No formal test/lint command | **True** | `README.md:111` |

### 0.2 What the review missed (all confirmed by reading the code)

| # | Defect | Severity |
|---|---|---|
| P0-1 | **`manifest.json` has no `"background"` key.** `overlay/background.js` is dead code. Nothing handles `shelf:open`, `shelf:toggle`, `shelf:currentTab`, `shelf:manage`. | Blocker |
| P0-2 | Because `action.default_popup` is set, `chrome.action.onClicked` **can never fire** — and `_execute_action` opens the popup, not the overlay. The README's "toggle the liquid-glass shelf over a page" is unreachable. | Blocker |
| P0-3 | `chrome.tabs.query({url: managerUrl})` (`popup.js:118`, `manager` focus path, `background.js:57`) requires the `tabs` permission, which is absent. This throws instead of focusing the existing manager tab. | High |
| P0-4 | `normalizeState()` **drops everything past `MAX_SITES` on read** (`sites.js:366`). A profile with 2,100 sites loses 100 the moment any UI writes state back. Silent, permanent data loss. | Critical |
| P0-5 | Three surfaces do `storage.local.get → mutate → storage.local.set(full state)`. Any two concurrent mutations lose one (`popup.js:57-63`, `manager.js:41-62`, `overlay.js:381`). | Critical |
| P0-6 | The overlay never records usage at all: `openUrl()` (`overlay.js:339-352`) messages the background, which calls `chrome.tabs.create` without bumping `uses`/`lastUsedAt`. Popup and manager both do. | High |
| P0-7 | `injectingTabs` guard returns `true` ("injected") while an injection is still in flight (`background.js:82`), so a fast second toggle is silently dropped. | Low |

### 0.3 The three root causes

Everything below is a symptom of three structural gaps:

1. **No single writer.** State is a single mutable blob that four contexts read-modify-write independently. Fixing individual bugs cannot fix this; it needs one mutation gateway.
2. **One storage item holds everything.** Every pin toggle rewrites the entire collection and broadcasts a full-state `onChanged` to every open surface. This blocks every scale feature (tags, history, analytics, workspaces).
3. **No version/migration seam.** `normalizeState()` is doing three jobs at once — validation, dedupe, and truncation — with no place to put a v1→v2 transformation.

---

## 1. P0 fixes (do these first, in this order)

### P0-1 — Register the service worker

**Symptom.** Every privileged path is dead: toolbar overlay toggle, keyboard overlay toggle, `shelf:open` from the overlay (falls back to `window.open`), `shelf:currentTab` (overlay always toasts "No page to add here"), `shelf:manage` (falls back to the popup's own duplicated logic in `popup.js:115-136`).

**Root cause.** `manifest.json` declares `action`, `options_ui`, `commands`, and `icons` — but no `background` entry.

**Fix.**

```jsonc
"background": { "service_worker": "overlay/background.js", "type": "module" },
```

`type: "module"` is optional (the file uses no `import`), but adopt it now — the background worker will grow `importScripts`-hostile dependencies in Phase 1 (`shared/sites.js`, `shared/search.js`, `shared/rules.js`). Then convert those shared files from the UMD shim to ES modules and have the popup/overlay/manager import them with `<script type="module">`. Keep a Node-compatible `export` boundary so tests still load them without a bundler (§8).

**Done when.** `chrome://extensions` → *service worker* link appears for Site Shelf, and clicking the icon once the popup path is fixed (P0-2) no longer logs `Could not establish connection`.

---

### P0-2 — Decide the entry points explicitly

**Symptom.** Two competing interaction models are half-implemented. `action.default_popup` wins over `action.onClicked`; `commands._execute_action` is Chrome's reserved "open the action" command, so it opens the popup too. `background.js:138` waits for `toggle-shelf`, which nothing declares.

**Fix — pick one model and make the manifest say so:**

| Surface | Trigger | Implementation |
|---|---|---|
| Popup (primary) | toolbar icon click | `action.default_popup: "popup.html"` — keep |
| On-page overlay | `Alt+Shift+S` **and** a "Show on page" button in the popup | custom command `toggle-shelf` + `chrome.runtime.sendMessage({type:'shelf:toggle'})` routed by the background to the active tab |

```jsonc
"commands": {
  "toggle-shelf": {
    "suggested_key": { "default": "Alt+Shift+S", "mac": "Alt+Shift+S" },
    "description": "Toggle the Site Shelf overlay on this page"
  },
  "_execute_action": {
    "suggested_key": { "default": "Alt+Shift+F", "mac": "Alt+Shift+F" },
    "description": "Open the Site Shelf popup"
  }
}
```

Delete `chrome.action.onClicked.addListener` (`background.js:133`) — with a popup declared it is unreachable code and misleads future readers. Keep `toggleOnTab()`; it is now called from the `toggle-shelf` command and from the new popup button.

**Done when.** `Alt+Shift+S` toggles the overlay on an http(s) page and `Alt+Shift+F` opens the popup; both are documented in the README's feature list; neither silently no-ops.

---

### P0-3 — Fix the permission set

**Symptom.** `chrome.scripting.executeScript` throws (`background.js:89,103`), and `chrome.tabs.query({url})` throws in all three surfaces.

**Fix.** Request the minimum that makes the declared behaviour work:

```jsonc
"permissions": ["storage", "favicon", "activeTab", "scripting", "tabs"],
```

`scripting` is mandatory for the injection path. `tabs` is what `tabs.query({url})` requires — **or** avoid `tabs` entirely by replacing the tab lookup with `chrome.runtime.getContexts({contextTypes: ['TAB']})` (Chrome 116+), which returns your own extension pages without a permission. That requires bumping `minimum_chrome_version` from `104` to `116`.

**Recommendation:** bump to `"minimum_chrome_version": "116"`, add `scripting`, use `getContexts()`, and **do not** add `tabs`. Fewer permissions is worth losing Chrome 104–115 (a ~1% population now). Every new permission after this must be justified in the README table (§7).

**Also fix in the same PR:** `injectingTabs` (P0-7). Return a promise per tab instead of a boolean:

```js
const injections = new Map();               // tabId -> Promise<boolean>

function injectAndSend(tab) {
  if (!tab?.id) return Promise.resolve(false);
  if (!/^https?:|^file:/i.test(tab.url || '')) return Promise.resolve(false);
  const inflight = injections.get(tab.id);
  if (inflight) return inflight;            // coalesce, don't fabricate success
  const run = doInject(tab).finally(() => injections.delete(tab.id));
  injections.set(tab.id, run);
  return run;
}
```

**Done when.** No `Could not inject on this page` warnings on a normal https page, and a double-tap of the shortcut produces exactly one overlay.

---

### P0-4 — Stop truncating on read (data loss)

**Symptom.** `normalizeState()` (`sites.js:362-378`) iterates `raw.sites` with `sites.length < MAX_SITES` and `continue`s on any invalid row. Because every UI writes the normalised state back, a read that dropped rows becomes a write that deletes them. The same applies to duplicate removal: two entries collapsing into one is fine to *report*, not fine to silently persist.

**Fix.** Split the function's three responsibilities.

```js
// Validation only. Never drops, never truncates. Reports what it changed.
function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sites)) {
    return { state: emptyState(), report: { dropped: 0, duplicates: [], truncated: false } };
  }
  const report = { dropped: 0, duplicates: [], truncated: false };
  const sites = [];
  const seen = new Map();
  for (const row of raw.sites) {
    const r = sanitizeSite(row);
    if (!r.ok) { report.dropped++; continue; }          // quarantine, don't delete
    const key = dedupeKey(r.site.url);
    if (seen.has(key)) { report.duplicates.push([seen.get(key).id, r.site.id]); continue; }
    seen.set(key, r.site);
    sites.push(r.site);
  }
  report.truncated = sites.length > cap();
  return { state: { ...raw, version: raw.version, sites }, report };
}
```

Rules that follow from this:

1. **Never enforce a cap on read.** The cap applies only to `addSite`/`import`, with an actionable error.
2. **`report.duplicates` is surfaced in the manager as merge suggestions** (§2.6) — the user decides.
3. Reads that produce a non-empty report must **not** be written back automatically. Persist only when the user acts.
4. Invalid rows go to a `shelf:quarantine` key (bounded to 200) so a hand-edited import is recoverable rather than vaporised.

**Done when.** `tests/normalize.test.js` asserts that a 2,100-row input survives a load→save round trip with all 2,100 rows intact.

---

### P0-5 — One writer, serialised mutations

**Symptom.** `popup.js:57-63` + `:105-108`, `manager.js:41-62` + `:168`, `overlay.js:381` all do `get('state') → apply SiteLogic → set({state})`. Reproduce: open the popup and the manager, pin in one, delete in the other; the second write silently resurrects the deleted row or drops the pin.

**Fix.** Introduce a background mutation gateway. UIs become read-only subscribers.

```js
/* overlay/background.js */
let queue = Promise.resolve();

function mutate(fn) {
  const run = queue.then(() => navigator.locks.request('site-shelf:state', async () => {
    const { state: raw } = await chrome.storage.local.get('state');
    const current = SiteLogic.migrateAndNormalize(raw);      // §2.1
    const outcome = fn(current);                             // pure: (state) => {state?, error?}
    if (outcome.state) {
      const next = { ...outcome.state, rev: (current.rev || 0) + 1, syncedAt: 0 };
      await chrome.storage.local.set({ state: next });
    }
    return outcome;
  }));
  queue = run.catch(() => {});        // never let one failure poison the chain
  return run;
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg?.type !== 'shelf:mutate') return;
  const op = OPS[msg.op?.kind];
  if (!op) { respond({ ok: false, error: 'Unknown operation.' }); return; }
  mutate((state) => op(state, msg.op, msg.meta)).then(
    (outcome) => respond({ ok: !outcome.error, ...outcome }),
    (err)      => respond({ ok: false, error: err.message })
  );
  return true;
});
```

```js
/* shared/ui-client.js — the only storage API any UI may use */
export async function mutate(op) {
  const res = await chrome.runtime.sendMessage({ type: 'shelf:mutate', op });
  if (!res?.ok) throw new Error(res?.error || 'Could not save.');
  return res;
}
export function subscribe(cb) {
  const on = (changes, area) => area === 'local' && changes.state && cb(changes.state.newValue);
  chrome.storage.onChanged.addListener(on);
  return () => chrome.storage.onChanged.removeListener(on);
}
```

Why `navigator.locks` on top of the promise chain: the MV3 worker can be evicted between two messages, which resets the in-memory `queue`. The Web Locks API gives a real cross-eviction mutex and is available in service workers. Both layers are needed — the chain coalesces bursts, the lock survives restarts.

**Follow-on cleanup.** Delete `saveState()` from `popup.js`, `manager.js`, and the `storage.local.set` in `overlay.js`. That is ~40 lines removed, and it makes the *popup's* `openSite` a two-message flow (mutate + `tabs.create`) that also fixes P0-6 for free.

**Done when.** `tests/concurrency.test.js` fires 200 mixed ops through a fake storage adapter and asserts: final `uses` equals the number of open events, `rev` increased monotonically by exactly 200, and no created id is missing.

---

### P0-6 — Consistent usage tracking

**Symptom.** `manager.js:168` and `popup.js:105` call `recordUse`; `overlay.js:339` does not. So the surface the README markets hardest contributes zero ranking signal.

**Fix.** Usage becomes a background-side effect of *opening*, not a UI responsibility.

```js
/* background.js — the single place a saved site is opened */
async function openSavedUrl(url, siteId) {
  const parsed = new URL(url);                       // keep existing validation
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return false;
  await chrome.tabs.create({ url: parsed.href, active: true });
  if (siteId) {
    await mutate((state) => ({ state: SiteLogic.recordUse(state, siteId) }));   // + history append, §2.4
  }
  return true;
}
```

Every surface then sends `{type:'shelf:open', siteId, url}` (the overlay already has this message; add `siteId`). Remove `recordUse` from `popup.js:105` and `manager.js:168` so there is exactly one call site.

**Done when.** Opening a site from popup, overlay *and* manager each increment `uses` by exactly 1; opening a fresh tab directly from Chrome (not via Site Shelf) increments nothing.

---

### P0-7 — Pin ordering

**Symptom.** `sortSites()` compares `uses` then `lastUsedAt` before looking at `pinned`, so a hot unpinned bookmark outranks a pinned one. Confirmed by reading `sites.js:233-244`.

**Fix.** Adopt the five-tier comparator from the review, and make the tier list a shared constant so the popup, overlay, manager and command palette cannot drift.

```js
const TIERS = ['pinned', 'priority', 'lastUsedAt', 'uses', 'title'];

function compareSites(a, b) {
  if (!!b.pinned !== !!a.pinned) return a.pinned ? -1 : 1;            // 1. pinned
  const pri = (PRIORITY_RANK[b.priority] ?? 1) - (PRIORITY_RANK[a.priority] ?? 1);
  if (pri) return pri;                                               // 2. priority (high/normal/low)
  const recent = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
  if (recent) return recent;                                          // 3. recently used
  const freq = (b.uses || 0) - (a.uses || 0);
  if (freq) return freq;                                              // 4. frequently used
  return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
}
```

Two notes on the review's proposal. First, "recently used before frequently used" makes the shelf feel alive but demotes a genuinely daily-used tool after one week away; expose a settings toggle (`sortMode: 'recency' | 'frequency'`) defaulting to recency. Second, on a fresh collection every `lastUsedAt` is `0`, so tiers 3 and 4 collapse and you get alphabetical — which is correct, but means new users see no "learning" behaviour until first use. Surface "Suggested" pins on first run rather than faking ranking.

**Done when.** `tests/sort.test.js` covers: pinned+unused beats unpinned+used-100; priority high beats pinned-normal? **No** — pinned wins; document that one case explicitly in the test name so the intended precedence is legible.

---

## 2. The review's architectural items, solved

### 2.1 — `SCHEMA_VERSION = 1` with no migrations

**Problem.** `normalizeState()` overwrites the stored version with the current one (`sites.js:377`), so an older payload is indistinguishable from a corrupt one, and there is nowhere to hang a transformation.

**Fix — a migration registry plus a one-way pipeline.**

```js
/* shared/migrations.js */
const MIGRATIONS = {
  // 1 -> 2: introduce tags/priority/status, shard storage keys
  1: (s) => ({
    ...s,
    sites: (s.sites || []).map((x) => ({
      ...x,
      tags: x.group ? [x.group] : [],       // legacy single group becomes a tag
      group: undefined,
      priority: x.pinned ? 'high' : 'normal',
      status: 'none',
      archived: false,
      updatedAt: x.createdAt || Date.now(),
      aliases: [],
    })),
    settings: { sortMode: 'recency', cap: 5000, layout: 'grid' },
    rev: 0,
  }),
};

function migrate(raw) {
  if (!raw || typeof raw !== 'object') return { ok: true, state: emptyState(), applied: [] };
  let version = Number.isInteger(raw.version) ? raw.version : 1;
  let state = raw;
  const applied = [];
  while (version < SCHEMA_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) return { ok: false, error: `Cannot read a version ${version} shelf. Export it and file a bug.` };
    state = step(state);
    version += 1;
    state.version = version;
    applied.push(version);
  }
  return { ok: true, state, applied };
}
```

Invariants, all tested:

1. **Idempotent** — running the pipeline on already-current state is a no-op.
2. **Forward-only** — a payload newer than the build returns a clear error and is *not* written back (never destroy a newer profile by opening an older build).
3. **Backup before migrate** — the first time `applied.length > 0`, copy the raw blob to `shelf:backup:<version>` (keep 2) before writing.
4. **`normalizeState` no longer touches `version`.** Validation and migration are separate concerns.
5. `state.version` is persisted on every write, not stamped on read.

**Done when.** `tests/migrations.test.js` holds a real v1 JSON fixture (produced by the current build), asserts the v2 shape field-by-field, asserts running migration twice equals running it once, and asserts an unknown future version is rejected without a write.

---

### 2.2 — Hard 2,000 limit → configurable and storage-aware

**Problem.** A constant, enforced in three places, with two silent behaviours (read truncation, import loop stop) and one loud one (`addSite` error at `:150`). Fixing P0-4 removes the silent half; this adds the honest half.

**Fix.**

- **Byte budget, not row count.** `chrome.storage.local` gives 10 MB (`QUOTA_BYTES = 10,485,760`). Measure with `chrome.storage.local.getBytesInUse()`; the manager shows a meter ("1.2 MB of 10 MB used").
- **Two thresholds.** Soft cap (default 5,000 records, user-configurable in settings) blocks `add` with an actionable message; hard budget at 90% of the real quota triggers progressive degradation — stop appending visit history first (it is the only unbounded grower), then ignore non-essential fields, never drop bookmarks.
- **Estimate before write.** `TextEncoder().encode(JSON.stringify(record)).length` on the record being added; refuse with "This bookmark is 340 KB, larger than your remaining space" rather than failing after the write.
- **Import is resumable.** Today's `for (... sites.length < MAX_SITES)` loop (`sites.js:326`) silently stops mid-file. Replace with an explicit `{ added, merged, skipped, deferred }` result and a "continue importing the remaining 340" button.
- **Add `"unlimitedStorage"`?** No. It raises local storage past 10 MB and removes the pressure to shard, which is the change that actually matters (§4).

**Done when.** Importing a 3,000-row file with a cap of 2,000 reports `added: 1998, deferred: 1002` (no silent stop), and the manager shows a live byte meter.

---

### 2.3 — Substring search → deterministic search engine

**Problem.** `matches()` (`sites.js:252`) is three `indexOf` calls. No ranking (so `git` returns GitHub, GitLab and `digitalgarden.net` in insertion order), no alias support, no tag awareness, no diacritic folding, and it scans every character of every note on every keystroke.

**Fix — `shared/search.js`, pure, no dependencies, ~120 lines.**

```js
// Fold: NFKD → strip combining marks → lowercase. Makes "café" find "cafe".
function fold(s) { return String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

const FIELDS = [
  ['title',   6], ['aliases', 5], ['tags', 4], ['host', 4],
  ['group',   3], ['url', 2],     ['description', 2], ['note', 1],
];

// Match quality, highest first.
function quality(needle, hay) {
  if (hay === needle) return 100;
  if (hay.startsWith(needle)) return 60;
  if (hay.includes(' ' + needle)) return 45;          // word boundary
  if (hay.includes(needle)) return 20;
  if (isSubsequence(needle, hay)) return 8;            // fuzzy: "ghp" -> "github page"
  return 0;
}

function scoreSite(site, tokens) {
  let total = 0;
  for (const token of tokens) {                        // every token must match somewhere (AND)
    let best = 0;
    for (const [field, weight] of FIELDS) {
      const hay = fold(fieldValues(site, field));
      if (!hay) continue;
      const q = quality(token, hay);
      if (q * weight > best) best = q * weight;
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}
```

Then:

- **Ranked results** — sort by `score`, tie-break with `compareSites()` so pinned things stay pinned.
- **Field-scoped queries** — `tag:ai`, `host:github.com`, `is:unread`, `status:reading`, `group:dev`, `alias:docs`. Cheap to parse, and it is the foundation for the command palette (§6).
- **Aliases** — `aliases: ['docs', 'ml']` makes `ml` open the PyTorch docs. This is the review's "bookmark aliases" idea, implemented inside search rather than as a separate index.
- **Performance** — precompute a `haystack` string per record at write time (`title + aliases + tags + host + group`), memoised by `id + updatedAt`. At 5,000 records a linear scan over precomputed haystacks is ~2 ms, which is fine; no inverted index, no dependency, no stale-cache bugs. Revisit only if real users exceed 20k.
- **Highlighting** — return `{ site, score, spans }` so the popup can bold the match without `innerHTML` (wrap matched ranges in `<mark>` via `textContent`-built nodes).

**Done when.** `tests/search.test.js` fixes the ordering of a 12-record fixture across 20 queries, including `cafe`→`Café`, `gh`→GitHub before GitLab, `tag:ai` excluding untagged, and an empty query returning pure `compareSites()` order.

---

### 2.4 — One group → tags, smart collections, and lifecycle

**Problem.** `group: string` cannot express "this is a Python *and* an AI resource". `groupNames()` is case-sensitive (`sites.js:246`), so `Dev` and `dev` become two collections — a real, already-shipping bug.

**Fix — three layered structures.** Manual folders stay (users like them), tags become the organisational primitive, smart collections are saved queries.

```jsonc
{
  "id": "uuid",
  "title": "Some Project",
  "url": "https://github.com/example/project",
  "aliases": ["proj"],
  "tags": ["development", "python", "ai"],       // normalised: fold + trim + singular
  "group": "Work",                                // kept: manual folder, zero or one
  "priority": "high",                             // high | normal | low
  "status": "learning",                           // none | later | reading | done
  "archived": false,
  "description": "…",                             // from metadata capture, editable
  "note": "Useful implementation reference",
  "coverUrl": null,
  "color": "#7c3aed",
  "revisitAt": null,
  "relations": [],                                // §Phase 4, reserved
  "uses": 12, "lastUsedAt": 1766800000000,
  "createdAt": 1766000000000, "updatedAt": 1766800000000
}
```

**Tag hygiene (must-have, or tags rot):** `fold()` + trim + cap 24 chars + drop empties + dedupe, applied in `sanitizeSite`. Offer a "merge selected tags" action in the manager; that is the only maintenance burden tags create.

**Smart collections** are declarative, not code:

```jsonc
{
  "id": "sc_ai", "name": "AI Research", "icon": "sparkles", "color": "#8b5cf6",
  "rules": [
    { "field": "tags",  "op": "has",      "value": "ai" },
    { "field": "host",  "op": "contains", "value": "huggingface.co" },
    { "field": "tags",  "op": "has",      "value": "machine-learning" }
  ],
  "match": "any",                                  // any | all
  "exclude": [ { "field": "archived", "op": "is", "value": true } ]
}
```

```js
/* shared/rules.js — pure evaluator */
const OPS = {
  has:        (a, v) => asArray(a).includes(fold(v)),
  contains:   (a, v) => fold(a).includes(fold(v)),
  is:         (a, v) => a === v,
  gt:         (a, v) => Number(a) > Number(v),
  lt:         (a, v) => Number(a) < Number(v),
  withinDays: (a, v) => a > 0 && Date.now() - a < v * 864e5,
  olderThan:  (a, v) => a > 0 && Date.now() - a > v * 864e5,
  isEmpty:    (a)    => a == null || a === '' || (Array.isArray(a) && !a.length),
};

function matchesCollection(site, c) {
  const hit = (r) => (OPS[r.op] || (() => false))(site[r.field], r.value);
  const ok = c.match === 'all' ? c.rules.every(hit) : c.rules.some(hit);
  return ok && !(c.exclude || []).some(hit);
}
```

Semantics that must be written down (they will otherwise be re-litigated in every bug report):

- `rules` are **positive** — combined with `any` (OR) or `all` (AND).
- `exclude` rules are **always ANDed as negations**, regardless of `match`. This is the model every smart-playlist UI uses, and "Forgotten Resources" (the review's example) needs it: `exclude: [archived is true] AND olderThan(30d)`.
- Evaluated lazily against the in-memory index — never materialised into storage. A smart collection cannot go stale, so there is no "Automatically update: ON" toggle to break. Auto-update is the only behaviour.
- Counts are computed on the index (`O(n)` over a precomputed array), so the manager can show "AI Research (14)" without re-reading records.

**Done when.** The review's two example collections are covered by fixture tests; creating a collection is possible without reloading any surface; `groupNames()` is case-insensitive.

---

### 2.5 — Sorting (cross-reference)

Covered in P0-7. Additional requirement: `sortSites`/`compareSites` must become the *only* comparator, referenced by `filterSites`, the popup, the overlay, the manager, and the command palette. Today `filterSites` is the single funnel, so this is cheap — replace the body of `sortSites` and everything follows.

---

### 2.6 — Import/export fidelity, duplicates, link health

**Problems in current code.**

| Issue | Location | Consequence |
|---|---|---|
| `exportPayload()` omits `id`, `createdAt`, `updatedAt` | `sites.js:282-302` | A backup→restore cycle mints new ids and new timestamps. All future history/relations/annotations attach to ids that no longer exist. **Fix before shipping any feature keyed on `id`.** |
| Import merges only `group`/`note`/`pinned` | `sites.js:340-347` | Tags and descriptions from the imported file are discarded |
| `dedupeKey` keeps `?utm_source=…` and lowercases the path | `sites.js:51-59` | Tracking-param duplicates are never detected; case-sensitive servers can produce false merges (`/Docs` ≠ `/docs`) |
| No HTML import | — | Chrome bookmark migration needs Netscape format |
| No conflict decision | — | Silent keep-existing on every URL collision |

**Fix 1 — versioned, lossless export.**

```jsonc
{ "app": "site-shelf", "version": 2, "exportedAt": "…",
  "checksum": "sha256:…",                    // integrity, computed over `sites`
  "settings": { … }, "collections": [ … ], "sites": [ …full records incl. id… ] }
```

Round-trip must be an identity for a v2 file (test: `import(export(state)).state` deep-equals `state`). v1 files still import via the §2.1 migration.

**Fix 2 — URL keys built for dedupe, not for identity.**

```js
const TRACKING = /^(utm_\w+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid|igshid|yclid|spm|ref|ref_src|_ga|si)$/i;

function dedupeKey(url) {
  const u = new URL(url);
  for (const p of [...u.searchParams.keys()]) if (TRACKING.test(p)) u.searchParams.delete(p);
  u.searchParams.sort();
  u.hash = '';
  const path = u.pathname.replace(/\/+$/, '') || '/';       // preserve case
  const port = u.port === '80' || u.port === '443' ? '' : ':' + u.port;
  return (u.hostname.replace(/^www\./i, '').toLowerCase() + port + path +
          (u.searchParams.toString() ? '?' + u.searchParams : ''));
}
```

Because this changes behaviour, migration must **recompute keys and report collisions**, never delete: "3 bookmarks now look like the same page — review?" with a merge dialog that concatenates notes and unions tags.

**Fix 3 — HTML import/export.** Netscape bookmark files are a flat `<DL><DT><H3>` tree; map folders → `group`, `ICON` → `coverUrl`, `ADD_DATE` (Unix seconds) → `createdAt`. ~80 lines, no dependency, and it is what makes "Import Chrome bookmarks" (§6.3) possible. Also emit HTML on export so the collection is portable *out* of Site Shelf.

**Fix 4 — duplicate & link health as an opt-in job** (not on load):

- Exact/near duplicates from `dedupeKey` collisions — surfaced, user merges.
- Same-host clusters (`github.com/*` × 14) — offer a group, not a merge.
- Link health: `HEAD` with a 5 s timeout, 10 at a time, results cached 30 days in `shelf:linkhealth`. **Requires host permissions** → `optional_host_permissions: ["http://*/*", "https://*/*"]`, requested only when the user clicks "Check links", and revocable. Never bundle this with capture.
- "Dead-link museum": on 404/410/ENOTFOUND, do not delete — set `linkState: 'gone'`, `linkCheckedAt`, keep the record and its notes.

---

### 2.7 — Local-only → optional sync, without rewriting the app

**Constraint the review is right about:** you cannot put a 5,000-record blob in `chrome.storage.sync`. Limits are **8 KB per item, 512 items, 100 KB total, 1,800 writes/hour**.

**Fix — a storage adapter with a sync implementation on top of the sharded layout (§4).**

```js
/* shared/store.js */
export const Local = {
  name: 'local',
  get:  (k) => chrome.storage.local.get(k),
  set:  (k) => chrome.storage.local.set(k),
  remove: (k) => chrome.storage.local.remove(k),
};

export const Sync = {
  name: 'sync',
  async set(items) {
    for (const [k, v] of Object.entries(items)) {
      const bytes = new TextEncoder().encode(JSON.stringify(v)).length;
      if (bytes > 8192) throw new Error(`"${k}" is ${bytes} B; sync allows 8,192.`);
    }
    return chrome.storage.sync.set(items);
  },
  // …same surface, plus QUOTA_BYTES_PER_ITEM / MAX_ITEMS / MAX_WRITE_OPERATIONS_PER_HOUR guards
};
```

Rules:

1. **Local is always the source of truth on this device.** Sync is a mirror, never a read path — so a sync quota failure degrades to "not synced", never to "lost".
2. **One item per record** (`shelf:bm:<id>`), ids generated locally (UUIDv4 — already the case, `sites.js:33`), so two devices cannot collide.
3. **LWW with tombstones.** Every record carries `updatedAt` and, on delete, is replaced by `{id, deletedAt}` for 30 days. Merge = per-record max(`updatedAt`); tombstones beat older edits. No server, no vector clocks, and it is honest about what it is.
4. **Index is the exception** — `shelf:meta` must stay under 8 KB, so under sync it holds *only* settings + tombstones; each device rebuilds its index from `shelf:bm:*` on first run. Shrink further by storing the index gzipped (`CompressionStream('gzip')`, base64) if the settings blob ever approaches the limit.
5. **Opt-in and revocable.** Settings → "Sync across my Chrome profiles" is off by default; turning it off calls `chrome.storage.sync.clear()` and keeps local data. `chrome.storage.sync` requires being signed in — handle the "sync unavailable, using local only" state explicitly in the manager.
6. **Self-hosted sync (Phase 6) reuses the same `Store` interface** — a WebDAV/S3 adapter that stores NDJSON shards. Design for it now, build it only if users ask.

**Done when.** `tests/sync.test.js` runs two simulated devices against an in-memory `Sync` with real quota checks: 300 records sync with no item over 8 KB; a delete on device A beats a stale edit on device B; total usage stays under 100 KB at 400 records or fails loudly with the byte count.

---

### 2.8 — Centralise mutations

Solved structurally by P0-5. The contract, written down so it cannot decay:

| Message | Direction | Payload | Reply |
|---|---|---|---|
| `shelf:mutate` | UI → SW | `{kind, …}` (add/update/remove/pin/recordUse/setStatus/setTags/archive/import/createCollection/…)` | `{ok, rev, result?, error?}` |
| `shelf:state` | SW → UI | `chrome.storage.onChanged` is the broadcast — no custom fan-out | — |
| `shelf:open` | UI → SW | `{siteId, url}` | `{ok}` |
| `shelf:currentTab` | UI → SW | — | `{url, title}` |
| `shelf:toggle` / `shelf:close` | SW → tab | — | `{ok, ready}` |
| `shelf:capture` | SW → tab | `{mode}` | `{title, url, description, ogImage, selection}` |

**Rules for the UI layer**, enforceable by a lint rule (§8):

- No `chrome.storage.local.set` outside `background.js`.
- No `chrome.tabs.create` outside `background.js` (it is the only place that can pair an open with `recordUse`).
- Every `SiteLogic` call that returns `{state}` is a *candidate op*; the UI only ever sends it, never persists it.

---

## 3. Target data model (v2)

```
shelf:settings        { version:2, rev, sortMode, layout, cap, sync:{enabled}, privacy:{…} }
shelf:meta            { version:2, rev, index:[ BookmarkSummary ] }   // ← popup reads only this
shelf:bm:<id>         Bookmark                                        // ← full record
shelf:collections     [ SmartCollection ]
shelf:workspaces      [ Workspace ]
shelf:history         { events:[ {id, at, kind:'open'|'edit'|'add', device} ] }  // ring, cap 1000
shelf:linkhealth      { [id]: {state, checkedAt, status} }
shelf:quarantine      [ {raw, reason, at} ]                            // cap 200 (P0-4)
shelf:backup:<v>      <pre-migration blob>                             // keep 2
```

- `BookmarkSummary` = the fields the shelf/manager list needs: `id, title, url, host, aliases, tags, group, priority, status, pinned, archived, uses, lastUsedAt, createdAt, updatedAt`.
- The popup loads **only** `shelf:meta` — ~250 B per record instead of ~1.5 KB. At 5,000 sites that is 1.2 MB → 250 KB, on a surface that opens dozens of times a day.
- Notes, descriptions, annotations, relations and per-bookmark history live in `shelf:bm:<id>`, read on demand (edit dialog, detail view).
- Every write bumps `meta.rev`; `onChanged` on `meta` is the cheap broadcast. Surfaces subscribe to `meta` only.
- **Migration to sharded keys is itself a schema version (v1 → v2),** executed in the background with progress, one record at a time, and it keeps the pre-migration blob in `shelf:backup:1`.

---

## 4. Storage & performance budget

| Surface | Reads | Writes | Budget |
|---|---|---|---|
| Popup | `meta` only | none (via SW) | open in < 50 ms at 5,000 sites |
| Overlay | `meta` only | none (via SW) | first paint < 80 ms |
| Manager | `meta` + lazily `bm:<id>` | none (via SW) | list of 5,000 virtualised |
| Background | everything | everything | single writer |

Numbers to hold the design honest: `storage.local` quota is 10 MB; a summary record is ~250 B → 5,000 records ≈ 1.25 MB, leaving ~8 MB for full records, history and backups. Add a test that fails if a 5,000-record fixture exceeds 4 MB, so nobody quietly makes records fat.

---

## 5. Capture engine (what makes the model usable)

The richer model only pays off if capture stays one click. That means *never* prompting for fields at save time (the review's "don't force users to fill in all these fields") and extracting locally.

**Local metadata extraction — no network, no service.** When the user explicitly captures, inject into the active tab (which `activeTab` already permits):

```js
/* runs in the page, returns only plain strings */
function readMeta() {
  const m = (p) => document.querySelector(`meta[property="${p}"],meta[name="${p}"]`)?.content || '';
  return {
    title: document.title || '',
    description: m('description') || m('og:description'),
    siteName: m('og:site_name'),
    ogImage: m('og:image'),
    canonical: document.querySelector('link[rel="canonical"]')?.href || '',
    selection: String(getSelection()).slice(0, 4000),
  };
}
```

- `og:image` is stored **as a URL** (`coverUrl`), rendered with `referrerPolicy="no-referrer"` and `loading="lazy"` — no image bytes in storage, no quota pressure, no fetching outside the capture moment.
- Canonical URL: if present and same-host, offer it ("Save canonical address?") — never rewrite silently.
- Favicon colour extraction (`--color`): draw the `/_favicon/` result to a 16×16 `<canvas>`, average the non-white pixels. Cheap, deterministic, no permission. Fall back to a hash-of-host hue so every card has a stable accent.

**This is where privacy is decided,** so state it as policy in the README:

> Site Shelf reads page metadata only when you save a page, only in that tab, and never stores it anywhere but your local browser storage. It does not observe browsing, does not fetch pages you have not asked it to save, and has no server.

Context menu, bulk tab capture, workspace snapshots, command palette and omnibox are all Phase 2–5 features that sit on top of this protocol (`shelf:capture`); they add no new data paths.

---

## 6. Permissions, privacy and review risk

| Permission | Status | Justification | Risk |
|---|---|---|---|
| `storage` | keep | the product | — |
| `favicon` | keep | icons via `/_favicon/` | — |
| `activeTab` | keep | explicit "add this tab" only | — |
| `scripting` | **add** (P0-3) | overlay injection | none extra when paired with `activeTab` |
| `tabs` | **avoid** — use `runtime.getContexts` | focusing the manager tab | adding it grants URL visibility on every tab: don't |
| `contextMenus` | Phase 2 | right-click capture | low |
| `omnibox` | Phase 3 | `shelf python` | low |
| `bookmarks` | Phase 2, **`optional_permissions`** | import Chrome bookmarks | reads the user's entire bookmark tree: request on demand, explain why |
| `alarms` | Phase 4 | revisit reminders | low |
| `notifications` | Phase 4 | reminders | low |
| `optional_host_permissions` | Phase 2/6 | link checking only | broad; must be user-initiated and revocable |
| `tabCapture` | keep, **gate it** | audio-reactive glass | an extension capturing tab audio is a Web Store review flag and a trust cost. Keep it behind a default-off setting, capture only while the popup is open, and never write audio anywhere |
| `unlimitedStorage` | **don't** | — | removes the pressure to shard properly |

`tabCapture` deserves a note in the README's privacy section: it is the only permission that can observe content the user did not explicitly hand the extension, and it exists purely for a visual effect.

---

## 7. Testing & CI (zero dependencies)

`node --test` ships with Node 20+, needs no `package.json` dependencies, and `shared/*.js` is already dual-mode (`module.exports` / `root.SiteLogic`) — `sites.js:9-12` — so it loads in Node today. Preserve that pattern for every new `shared/` module.

```
tests/
  url.test.js          dedupeKey + normalizeUrl tables (40 cases: creds, IDN, ports, tracking, trailing slash, case)
  sort.test.js         the 5 tiers + documented precedence edge cases
  search.test.js       ranking fixture, field queries, folding, 20 queries
  rules.test.js        smart-collection semantics (any/all/exclude)
  normalize.test.js    2,100 rows survive round trip (P0-4); quarantine path
  migrations.test.js   v1 fixture → v2 snapshot; idempotent; future version rejected
  import.test.js       JSON v1/v2 round-trip identity, Netscape HTML fixture, resumable cap
  concurrency.test.js  200 mixed ops through the fake adapter; no lost update; monotonic rev
  sync.test.js         two devices, quota guards, tombstone wins
  lint.test.js         `shared/**` must not reference `document`/`window` at top level
```

```jsonc
// package.json — dev-only, no runtime dependencies
{
  "name": "site-shelf",
  "private": true,
  "scripts": {
    "test": "node --test tests/",
    "lint": "node scripts/lint.js",
    "check": "npm run lint && npm test"
  }
}
```

`scripts/lint.js` is ~60 lines of `node:fs` + `node:vm`: `new vm.Script(src)` on every JS file (syntax gate without a parser dependency), plus the three grep-style guards that protect §2.8 (no `storage.local.set`, no `tabs.create`, no `innerHTML` outside `background.js` / approved files). CI = `.github/workflows/ci.yml` running `npm run check` on Node 20 and 22, plus a `manifest.json` JSON-parse step and a `web-ext lint`-equivalent MV3 schema sanity check.

**Non-negotiable test:** `concurrency.test.js`. It is the regression guard for the only bug class in this codebase that destroys user data.

---

## 8. What *not* to build (guardrails)

Written down because "everything + optional AI" is a scope trap:

1. **No AI in Phase 1–3.** Deterministic tags, rules and search give 90% of the perceived intelligence at 0% of the model-download, latency and privacy cost. If AI arrives, it is a *suggestion* surface (propose tags, propose a collection) that writes nothing without a click, runs on-device via WebGPU in an offscreen document, and is never in the capture hot path.
2. **No server, ever, for the core.** No accounts. Sync is `chrome.storage.sync` or the user's own storage.
3. **No `innerHTML`** anywhere a stored value can reach (`README.md` claims textContent-only rendering — keep that true; the lint script enforces it).
4. **No full-state writes outside the background.**
5. **No permission without a README row.**
6. **Don't unify the visual layer.** The closed shadow root + injected-CSS approach in `content.js` / `background.js` is genuinely good (page cannot read or restyle the overlay). Rewriting it as React/Tailwind would cost the no-build-step property that makes this repo hackable.
7. **Don't implement all six roadmap phases before shipping v2.1.** Phase 1 + P0s is a release. Ship it.

---

## 9. Risk register

| Risk | Likelihood | Mitigation |
|---|---|---|
| Sharded-storage migration corrupts data on a large profile | Medium | pre-migration backup key, per-record progress, resumable, tested on a 5,000-record fixture, `rev` guarded |
| `navigator.locks` + MV3 eviction interleaving produces a stuck queue | Low | chain reset via `.catch`, lock has no timeout by design, every op re-reads state |
| Search quality regressions as fields are added | Medium | fixed ranking fixture in `tests/search.test.js`; ranking changes require updating the fixture deliberately |
| Tag rot makes smart collections useless | High (product risk) | tag merge UI, autocomplete from existing tags, singular/fold normalisation at write time |
| `tabCapture` triggers Web Store review or user distrust | Medium | default-off setting, documented, removable without touching core |
| Scope creep stalls the rewrite | High | §10 is PR-sized and dependency-ordered; nothing after PR 8 is required for a release |
| Two-way sync eats a week | High | LWW + tombstones only; no CRDTs. If it fights back, ship sync v1 as export/import over the user's own storage |

---

## 10. Execution order (PR-sized)

| PR | Title | Touches | Fixes | Est. |
|---|---|---|---|---|
| 1 | Fix manifest: register worker, permissions, commands | `manifest.json`, `background.js` | P0-1, P0-2, P0-3, P0-7 | S |
| 2 | Add `package.json`, `node --test` harness, lint, CI | `package.json`, `scripts/`, `.github/`, `tests/` | §7 | S |
| 3 | Mutation gateway + `navigator.locks` + client | `background.js`, `shared/store.js`, `shared/ui-client.js`, all 3 UIs | P0-5, P0-6, §2.8 | M |
| 4 | `normalizeState` split: no truncation, quarantine | `shared/sites.js` | P0-4 | S |
| 5 | Comparator v2 (tiers, priority) | `shared/sites.js` | P0-7, §2.5 | S |
| 6 | Migration registry + `state.version` persistence | `shared/migrations.js`, `shared/sites.js` | §2.1 | M |
| 7 | Data model v2 fields + lossless export/import | `shared/sites.js`, `manager.*` | §2.6 | M |
| 8 | **Release v2.1** — README truth-up, permission table | `README.md` | §6 | S |
| 9 | Sharded storage + `meta` index + byte budget | `shared/store.js`, background, all UIs | §2.2, §3, §4 | L |
| 10 | Search engine + aliases + tags UI | `shared/search.js`, popup, manager | §2.3, §2.4 | M |
| 11 | Smart collections + rules engine | `shared/rules.js`, manager | §2.4 | M |
| 12 | Capture engine: context menu, metadata, bulk tabs, quick capture | `background.js`, `shared/capture.js`, overlay | §5 | L |
| 13 | HTML bookmark import/export | `shared/netscape.js` | §2.6 | S |
| 14 | Command palette + omnibox | popup, `background.js` | §2.3 | M |
| 15 | Reading lifecycle + revisit reminders | manager, `alarms` | §2.4 | M |
| 16 | Workspaces (tab snapshots + restore) | `shared/workspaces.js`, background | — | L |
| 17 | Analytics (local only, from `shelf:history`) | manager | — | M |
| 18 | Optional `storage.sync` adapter | `shared/store.js` | §2.7 | M |
| 19 | Link health + duplicate/merge UI | `background.js`, manager | §2.6 | M |
| 20 | Knowledge graph / annotations / optional local AI | — | Phase 4–6 | XL |

**Critical path:** 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8. PRs 1–5 are bugs, not features; they are hours of work and they remove every data-loss path in the codebase. PRs 6–7 unlock everything else. PR 8 is the first releasable version of this plan.

---

## 11. Decisions I need from you

1. **`minimum_chrome_version` 116** (needed for `runtime.getContexts`, lets us avoid the `tabs` permission) — accept, or keep 104 and grant `tabs`?
2. **Legacy `group` field** — keep it as a manual folder alongside tags (my recommendation, one line of UI, no data loss), or migrate it fully into tags and drop it?
3. **Sync target** — `chrome.storage.sync` first (zero infra, 100 KB ceiling, honest), or build the adapter registry now and leave the second backend empty until someone asks?
4. **AI** — confirm "no AI through PR 20", or is there a specific assistant behaviour (auto-tagging? natural-language search?) worth pulling forward into Phase 3? If yes, it stays suggestion-only and on-device.

---

### Appendix A — verified defect index

| ID | File:line | Defect |
|---|---|---|
| P0-1 | `manifest.json` (no `background`) | worker never loads |
| P0-2 | `manifest.json:33-40`, `background.js:133,138` | overlay unreachable; reserved command; unhandled command name |
| P0-3 | `manifest.json:7-12` vs `background.js:89,103`, `popup.js:118` | `scripting` and `tabs` absent |
| P0-4 | `sites.js:366` | read-path truncation → permanent loss on next write |
| P0-5 | `popup.js:57-63`, `manager.js:41-62`, `overlay.js:381` | three independent read-modify-write writers |
| P0-6 | `overlay.js:339-352` vs `popup.js:105`, `manager.js:168` | usage not recorded from overlay |
| P0-7 | `background.js:82` | in-flight injection reports success |
| D-1 | `sites.js:233-244` | pin precedence inverted |
| D-2 | `sites.js:246-250` | `groupNames` case-sensitive → duplicate collections |
| D-3 | `sites.js:51-59` | `dedupeKey` keeps tracking params, lowercases path |
| D-4 | `sites.js:282-302` | export drops `id`/`createdAt`/`updatedAt` |
| D-5 | `sites.js:340-347` | import discards tags/description on merge |
| D-6 | `sites.js:326` | import stops silently at cap |
| D-7 | `sites.js:377` | stored schema version overwritten on read |
| D-8 | `sites.js:252-259` | unranked substring search |
| D-9 | `popup.js:425-441` | `tabCapture` audio visualiser enabled by default (privacy/review risk) |
| D-10 | `README.md:111` | no test/lint command |
