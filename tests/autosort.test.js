'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');
const M = require('../shared/migrations.js');
const A = require('../shared/autosort.js');
const { createGateway } = require('../overlay/background.js');

function createFakeStorage(initial) {
  const store = Object.assign({}, initial);
  return {
    store,
    async get(keys) {
      const out = {};
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) if (k in store) out[k] = structuredClone(store[k]);
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store[k] = structuredClone(v);
      }
    },
    async remove(key) {
      const list = Array.isArray(key) ? key : [key];
      for (const k of list) delete store[k];
    }
  };
}

test('adding ungrouped site auto-sorts with heuristic and marks it Auto', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gw = createGateway(storage, L, M, null, A);

  const res = await gw.applyOp({ kind: 'add', input: { id: 'gh', title: 'GitHub', url: 'https://github.com/org/repo' } });
  assert.ok(!res.error);
  assert.equal(res.site.group, 'Dev');
  assert.equal(res.site.autoSorted, true);
  assert.ok(res.site.autoSortReason.includes('Dev'));
  assert.ok(res.site.autoSortFields.includes('group'));
  assert.equal(res.site.autoLocked, false);

  const filtered = L.filterSites(res.state.sites, { group: '__auto__' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'gh');
});

test('manual customization learns preference, locks site, and overrides heuristics', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gw = createGateway(storage, L, M, null, A);

  // User adds GitHub under custom group "Code", overriding built-in "Dev".
  await gw.applyOp({ kind: 'add', input: { id: 'gh1', title: 'GitHub Home', url: 'https://github.com/' } });
  const customized = await gw.applyOp({
    kind: 'update',
    id: 'gh1',
    patch: { group: 'Code', tags: ['git'] }
  });
  assert.equal(customized.site.group, 'Code');
  assert.equal(customized.site.autoSorted, false);
  assert.equal(customized.site.autoLocked, true);
  assert.equal(customized.state.learned.hostRules['github.com'].group, 'Code');

  // Re-running auto-sort must never overwrite the user's locked choice.
  const rerun = await gw.applyOp({ kind: 'autoSort', force: true });
  assert.equal(rerun.state.sites.find((s) => s.id === 'gh1').group, 'Code');

  // A new github.com URL should now learn and pick "Code" automatically.
  const second = await gw.applyOp({ kind: 'add', input: { id: 'gh2', title: 'Issues', url: 'https://github.com/issues' } });
  assert.equal(second.site.group, 'Code');
  assert.equal(second.site.autoSorted, true);
  assert.ok(second.site.autoSortReason.includes('github.com'));
});

test('confirmAutoSort clears Auto badge, locks entry, and reinforces learned rule', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gw = createGateway(storage, L, M, null, A);

  await gw.applyOp({ kind: 'add', input: { id: 'yt', title: 'YouTube', url: 'https://youtube.com/' } });
  const confirmed = await gw.applyOp({ kind: 'confirmAutoSort', id: 'yt' });
  assert.equal(confirmed.confirmedCount, 1);

  const yt = confirmed.state.sites.find((s) => s.id === 'yt');
  assert.equal(yt.autoSorted, false);
  assert.equal(yt.autoLocked, true);
  assert.equal(confirmed.state.learned.hostRules['youtube.com'].group, 'Media');
});

test('recordUse learns group affinity and auto sort mode boosts preferred groups while keeping pinned first', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gw = createGateway(storage, L, M, null, A);
  const now = Date.now();

  await gw.applyOp({ kind: 'add', input: { id: 'pinned', title: 'Pinned', url: 'https://p.example.com', group: 'Misc', pinned: true } });
  await gw.applyOp({ kind: 'add', input: { id: 'work1', title: 'Work1', url: 'https://w1.example.com', group: 'Work' } });
  await gw.applyOp({ kind: 'add', input: { id: 'other1', title: 'Other1', url: 'https://o1.example.com', group: 'Other' } });

  for (let i = 0; i < 6; i++) {
    await gw.applyOp({ kind: 'recordUse', id: 'work1', timestamp: now - 1000 });
  }
  const final = storage.store.state;
  assert.equal(final.learned.groupStats.work.uses, 6);

  const sorted = L.sortSites(final.sites, 'auto', { learned: final.learned, now });
  assert.equal(sorted[0].id, 'pinned');
  assert.equal(sorted[1].id, 'work1');
});

test('learnFromPresent scans existing manual sites, skips unconfirmed auto guesses, and powers auto group', async () => {
  const initialState = Object.assign(L.emptyState(), {
    sites: [
      L.sanitizeSite({ id: 'm1', title: 'Repo One', url: 'https://mygit.internal/one', group: 'Engineering', uses: 4, lastUsedAt: 1000 }).site,
      L.sanitizeSite({ id: 'm2', title: 'Repo Two', url: 'https://mygit.internal/two', group: 'Engineering', uses: 6, lastUsedAt: 2000 }).site,
      L.sanitizeSite({ id: 'guess', title: 'Guess', url: 'https://guess.test/', group: 'RandomGuess', autoSorted: true, autoLocked: false }).site,
      L.sanitizeSite({ id: 'u1', title: 'Repo Three', url: 'https://mygit.internal/three', group: '' }).site
    ]
  });

  const storage = createFakeStorage({ state: initialState });
  const gw = createGateway(storage, L, M, null, A);

  const learnedRes = await gw.applyOp({ kind: 'learnFromPresent' });
  assert.ok(!learnedRes.error);
  assert.equal(learnedRes.sitesScanned, 2);
  assert.equal(learnedRes.state.learned.hostRules['mygit.internal'].group, 'Engineering');
  assert.equal(learnedRes.state.learned.hostRules['guess.test'], undefined);
  assert.equal(learnedRes.state.learned.groupStats.engineering.uses, 10);

  const grouped = await gw.applyOp({ kind: 'autoSort' });
  assert.equal(grouped.sortedCount, 1);
  const u1 = grouped.state.sites.find((s) => s.id === 'u1');
  assert.equal(u1.group, 'Engineering');
  assert.equal(u1.autoSorted, true);
  assert.ok(u1.autoSortReason.includes('mygit.internal'));
});

test('resetLearned clears learned profile without deleting sites', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gw = createGateway(storage, L, M, null, A);

  await gw.applyOp({ kind: 'add', input: { id: 's1', title: 'Docs', url: 'https://custom.test', group: 'Ref' } });
  assert.equal(Object.keys(storage.store.state.learned.hostRules).length, 1);

  const cleared = await gw.applyOp({ kind: 'resetLearned' });
  assert.equal(Object.keys(cleared.state.learned.hostRules).length, 0);
  assert.equal(cleared.state.sites.length, 1);
  assert.equal(cleared.state.sites[0].group, 'Ref');
});
