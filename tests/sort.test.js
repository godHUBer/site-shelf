'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');

test('pinned always beats unpinned regardless of priority or usage', () => {
  const pinnedUnused = { id: '1', title: 'Zeta', url: 'https://a.test', pinned: true, priority: 'low', uses: 0, lastUsedAt: 0 };
  const unpinnedHot = { id: '2', title: 'Alpha', url: 'https://b.test', pinned: false, priority: 'high', uses: 500, lastUsedAt: 999999999 };
  const sorted = L.sortSites([unpinnedHot, pinnedUnused], 'recency');
  assert.equal(sorted[0].id, '1');
  assert.equal(sorted[1].id, '2');
});

test('priority orders sites within same pin status', () => {
  const low = { id: 'l', title: 'A', url: 'https://a.test', pinned: false, priority: 'low', uses: 100, lastUsedAt: 500 };
  const normal = { id: 'n', title: 'B', url: 'https://b.test', pinned: false, priority: 'normal', uses: 50, lastUsedAt: 400 };
  const high = { id: 'h', title: 'C', url: 'https://c.test', pinned: false, priority: 'high', uses: 0, lastUsedAt: 0 };
  assert.deepEqual(L.sortSites([low, normal, high]).map((s) => s.id), ['h', 'n', 'l']);
});

test('sortMode switches between recency and frequency', () => {
  const recentOnce = { id: 'r', title: 'R', url: 'https://r.test', pinned: false, priority: 'normal', uses: 1, lastUsedAt: 1000 };
  const frequentOld = { id: 'f', title: 'F', url: 'https://f.test', pinned: false, priority: 'normal', uses: 40, lastUsedAt: 100 };

  assert.deepEqual(L.sortSites([frequentOld, recentOnce], 'recency').map((s) => s.id), ['r', 'f']);
  assert.deepEqual(L.sortSites([frequentOld, recentOnce], 'frequency').map((s) => s.id), ['f', 'r']);
});

test('suggestedSites returns most used sites with uses > 0 ordered by uses then recency', () => {
  const sites = [
    { id: 'zero', title: 'Unused', url: 'https://zero.test', uses: 0, lastUsedAt: 0 },
    { id: 'low', title: 'Low', url: 'https://low.test', uses: 2, lastUsedAt: 500 },
    { id: 'tie-old', title: 'Tie Old', url: 'https://to.test', uses: 5, lastUsedAt: 100 },
    { id: 'tie-new', title: 'Tie New', url: 'https://tn.test', uses: 5, lastUsedAt: 900 },
    { id: 'top', title: 'Top', url: 'https://top.test', uses: 20, lastUsedAt: 200 }
  ];
  assert.deepEqual(L.suggestedSites(sites, 5).map((s) => s.id), ['top', 'tie-new', 'tie-old', 'low']);
  assert.deepEqual(L.suggestedSites(sites, 2).map((s) => s.id), ['top', 'tie-new']);
});

test('groupNames is case-insensitive', () => {
  const sites = [
    { id: '1', title: 'One', url: 'https://one.test', group: 'Dev' },
    { id: '2', title: 'Two', url: 'https://two.test', group: 'dev' },
    { id: '3', title: 'Three', url: 'https://three.test', group: 'Work' }
  ];
  assert.deepEqual(L.groupNames(sites), ['Dev', 'Work']);
  assert.equal(L.filterSites(sites, { group: 'DEV' }).length, 2);
});
