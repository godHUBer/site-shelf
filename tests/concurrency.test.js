'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');
const M = require('../shared/migrations.js');
const { createGateway } = require('../overlay/background.js');

function createFakeStorage(initial) {
  const store = Object.assign({}, initial);
  return {
    store,
    async get(keys) {
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
      const out = {};
      if (Array.isArray(keys)) {
        for (const k of keys) if (k in store) out[k] = structuredClone(store[k]);
      } else if (typeof keys === 'string') {
        if (keys in store) out[keys] = structuredClone(store[keys]);
      }
      return out;
    },
    async set(items) {
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
      for (const [k, v] of Object.entries(items)) {
        store[k] = structuredClone(v);
      }
    },
    async remove(key) {
      const keys = Array.isArray(key) ? key : [key];
      for (const k of keys) delete store[k];
    }
  };
}

test('200 concurrent mixed ops serialize cleanly with no lost updates and monotonic rev', async () => {
  const storage = createFakeStorage({
    state: L.addSite(L.emptyState(), { id: 'target', title: 'Target', url: 'https://target.example.com' }).state
  });
  const gateway = createGateway(storage, L, M, null);

  const tasks = [];
  for (let i = 0; i < 100; i++) {
    tasks.push(gateway.applyOp({ kind: 'add', input: { id: 's-' + i, title: 'S' + i, url: 'https://s-' + i + '.example.com' } }));
  }
  for (let j = 0; j < 100; j++) {
    tasks.push(gateway.applyOp({ kind: 'recordUse', id: 'target' }));
  }

  const results = await Promise.all(tasks);
  assert.equal(results.every((r) => !r.error), true);

  const revs = results.map((r) => r.rev);
  for (let k = 0; k < revs.length; k++) {
    assert.equal(revs[k], k + 1, 'rev must increment monotonically by 1');
  }

  const final = storage.store.state;
  assert.equal(final.rev, 200);
  assert.equal(final.sites.length, 101);
  const target = final.sites.find((s) => s.id === 'target');
  assert.equal(target.uses, 100);
});

test('failed op does not poison the mutation queue', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gateway = createGateway(storage, L, M, null);

  const [bad, good] = await Promise.all([
    gateway.applyOp({ kind: 'add', input: { url: 'javascript:alert(1)' } }),
    gateway.applyOp({ kind: 'add', input: { id: 'ok-1', url: 'https://ok.example.com' } })
  ]);

  assert.ok(bad.error);
  assert.ok(!good.error);
  assert.equal(storage.store.state.sites.length, 1);
  assert.equal(storage.store.state.rev, 1);
});

test('legacy top-level iconsOnly is preserved on v1->v2 upgrade and cleared once migrated', async () => {
  const storage = createFakeStorage({
    iconsOnly: true,
    state: { version: 1, sites: [{ id: 'a', title: 'A', url: 'https://a.example.com' }] }
  });
  const gateway = createGateway(storage, L, M, null);

  const res = await gateway.applyOp({ kind: 'recordUse', id: 'a' });
  assert.ok(!res.error);
  assert.equal(storage.store.state.settings.iconsOnly, true);
  assert.equal('iconsOnly' in storage.store, false);

  const toggledOff = await gateway.applyOp({ kind: 'updateSettings', patch: { iconsOnly: false } });
  assert.ok(!toggledOff.error);
  assert.equal(storage.store.state.settings.iconsOnly, false);
});

test('shared modules load cleanly in Node without DOM globals', () => {
  assert.equal(typeof globalThis.window, 'undefined');
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(typeof L.SCHEMA_VERSION, 'number');
  assert.equal(typeof M.migrate, 'function');
});
