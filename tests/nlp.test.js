'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');
const M = require('../shared/migrations.js');
const A = require('../shared/autosort.js');
const NLP = require('../shared/nlp.js');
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
      for (const [k, v] of Object.entries(items)) store[k] = structuredClone(v);
    },
    async remove(key) {
      const list = Array.isArray(key) ? key : [key];
      for (const k of list) delete store[k];
    }
  };
}

test('parses natural-language inactive topic query and filters stale Python sites', () => {
  const now = 1766800000000;
  const old = now - 45 * 86400000;
  const sites = [
    L.sanitizeSite({ id: 'py-old', title: 'Python Docs', url: 'https://docs.python.org', tags: ['python'], uses: 3, lastUsedAt: old }).site,
    L.sanitizeSite({ id: 'py-new', title: 'PyPI', url: 'https://pypi.org', tags: ['python'], uses: 5, lastUsedAt: now - 1000 }).site,
    L.sanitizeSite({ id: 'js-old', title: 'MDN', url: 'https://developer.mozilla.org', tags: ['js'], uses: 1, lastUsedAt: old }).site
  ];

  const res = NLP.query(sites, "Show me those Python websites I haven't visited recently", {}, now);
  assert.equal(res.parsed.intent, 'search');
  assert.equal(res.parsed.filters.activity, 'inactive');
  assert.deepEqual(res.parsed.filters.topics, ['python']);
  assert.deepEqual(res.sites.map((s) => s.id), ['py-old']);
});

test('fuzzy matching handles typos and letter transpositions', () => {
  const sites = [
    L.sanitizeSite({ id: 'py', title: 'Python Tutorial', url: 'https://docs.python.org' }).site,
    L.sanitizeSite({ id: 'gh', title: 'GitHub', url: 'https://github.com' }).site,
    L.sanitizeSite({ id: 'yt', title: 'YouTube', url: 'https://youtube.com' }).site,
    L.sanitizeSite({ id: 'go', title: 'Go Docs', url: 'https://go.dev' }).site
  ];
  assert.deepEqual(NLP.query(sites, 'pythn', {}).sites.map((s) => s.id), ['py']);
  assert.deepEqual(NLP.query(sites, 'pytohn', {}).sites.map((s) => s.id), ['py']);
  assert.deepEqual(NLP.query(sites, 'gihub', {}).sites.map((s) => s.id), ['gh']);
  assert.deepEqual(NLP.query(sites, 'yotuube', {}).sites.map((s) => s.id), ['yt']);
});

test('composable command moves matching unused Python bookmarks to Learning via gateway', async () => {
  const now = Date.now();
  const old = now - 60 * 86400000;
  const initialState = Object.assign(L.emptyState(), {
    sites: [
      L.sanitizeSite({ id: 'py1', title: 'Python Guide', url: 'https://py.test', tags: ['python'], uses: 0, lastUsedAt: 0 }).site,
      L.sanitizeSite({ id: 'py2', title: 'Python Active', url: 'https://py2.test', tags: ['python'], uses: 4, lastUsedAt: now - 1000 }).site,
      L.sanitizeSite({ id: 'rs1', title: 'Rust Book', url: 'https://rs.test', tags: ['rust'], uses: 0, lastUsedAt: 0 }).site
    ]
  });

  const storage = createFakeStorage({ state: initialState });
  const gw = createGateway(storage, L, M, null, A, NLP);

  const res = await gw.applyOp({
    kind: 'nlpExecute',
    text: 'Find unused Python bookmarks and move them to Learning',
    now
  });
  assert.ok(!res.error);
  assert.equal(res.affectedCount, 1);
  assert.equal(res.state.sites.find((s) => s.id === 'py1').group, 'Learning');
  assert.equal(res.state.sites.find((s) => s.id === 'py2').group, '');
  assert.equal(res.state.sites.find((s) => s.id === 'rs1').group, '');
});

test('learns personal vocabulary and resolves it in queries', async () => {
  const initialState = Object.assign(L.emptyState(), {
    sites: [
      L.sanitizeSite({ id: 'd1', title: 'GitHub', url: 'https://github.com', group: 'Development' }).site,
      L.sanitizeSite({ id: 'm1', title: 'YouTube', url: 'https://youtube.com', group: 'Media' }).site
    ]
  });

  const storage = createFakeStorage({ state: initialState });
  const gw = createGateway(storage, L, M, null, A, NLP);

  await gw.applyOp({ kind: 'learnVocab', phrase: 'workshop', targetGroup: 'Development' });
  // Ensure autosort learning on recordUse preserves learned.vocab.
  await gw.applyOp({ kind: 'recordUse', id: 'd1' });
  assert.equal(storage.store.state.learned.vocab.workshop.maps_to, 'Development');

  const res = NLP.query(storage.store.state.sites, 'show workshop', storage.store.state.learned);
  assert.deepEqual(res.sites.map((s) => s.id), ['d1']);

  await gw.applyOp({ kind: 'removeVocab', phrase: 'workshop' });
  assert.equal(storage.store.state.learned.vocab.workshop, undefined);
});

test('supports archive unused, remove duplicates, and sort recently opened commands', async () => {
  const now = Date.now();
  const initialState = Object.assign(L.emptyState(), {
    sites: [
      L.sanitizeSite({ id: 'a', title: 'Dup A', url: 'https://dup.example.com/', uses: 0, lastUsedAt: 0 }).site,
      L.sanitizeSite({ id: 'b', title: 'Dup B', url: 'https://www.dup.example.com/?utm_source=x', uses: 0, lastUsedAt: 0 }).site,
      L.sanitizeSite({ id: 'c', title: 'Active', url: 'https://active.example.com/', uses: 5, lastUsedAt: now - 1000 }).site
    ]
  });

  const storage = createFakeStorage({ state: initialState });
  const gw = createGateway(storage, L, M, null, A, NLP);

  const arch = await gw.applyOp({ kind: 'nlpExecute', text: 'archive unused', now });
  assert.equal(arch.intent, 'archive');
  assert.equal(arch.affectedCount, 2);
  assert.equal(arch.state.sites.find((s) => s.id === 'c').archived, false);

  const dedupe = await gw.applyOp({ kind: 'nlpExecute', text: 'remove duplicates', now });
  assert.equal(dedupe.intent, 'dedupe');
  assert.equal(dedupe.affectedCount, 1);
  assert.equal(dedupe.state.sites.length, 2);

  const sort = await gw.applyOp({ kind: 'nlpExecute', text: 'sort recently opened', now });
  assert.equal(sort.intent, 'sort');
  assert.equal(sort.state.settings.sortMode, 'recency');
});

test('exposes structured entities and pipeline for natural-language commands', () => {
  const parsed = NLP.parseCommand("Show me those Python websites I haven't visited recently", {});
  assert.equal(parsed.intent, 'search');
  assert.deepEqual(parsed.entities.topic, ['python']);
  assert.equal(parsed.entities.activity, 'inactive');
  assert.equal(parsed.entities.time, 'recently');
  assert.deepEqual(parsed.pipeline, ['search']);

  const move = NLP.parseCommand('Find unused Python bookmarks and move them to Learning', {});
  assert.equal(move.intent, 'move');
  assert.deepEqual(move.pipeline, ['filter', 'move']);
  assert.equal(move.entities.group, 'Learning');
});
