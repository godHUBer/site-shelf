'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');

test('v2 export/import round-trip preserves id, timestamps, tags, aliases, and description', () => {
  let state = L.emptyState();
  const added = L.addSite(state, {
    id: 'stable-id-42',
    title: 'MDN',
    url: 'https://developer.mozilla.org/en-US/',
    group: 'Docs',
    tags: ['Web', 'HTML', 'web'],
    aliases: ['mdn'],
    priority: 'high',
    status: 'reading',
    description: 'Web platform docs',
    note: 'Reference',
    pinned: true,
    uses: 5,
    lastUsedAt: 1700000005000,
    createdAt: 1700000001000,
    updatedAt: 1700000006000
  });
  state = added.state;

  const exported = L.exportPayload(state);
  assert.equal(exported.version, 2);
  assert.equal(exported.sites[0].id, 'stable-id-42');
  assert.equal(exported.sites[0].createdAt, 1700000001000);
  assert.equal(exported.sites[0].updatedAt, 1700000006000);

  const imported = L.importPayload(L.emptyState(), JSON.stringify(exported));
  assert.equal(imported.ok, true);
  assert.equal(imported.added, 1);
  assert.deepEqual(imported.state.sites[0], state.sites[0]);
});

test('import merges tags, aliases, and description on duplicate URL', () => {
  const initial = L.addSite(L.emptyState(), {
    title: 'Example',
    url: 'https://example.com/',
    tags: ['one'],
    aliases: ['ex']
  }).state;

  const incoming = JSON.stringify({
    version: 2,
    sites: [{
      title: 'Example',
      url: 'https://www.example.com/?utm_source=news',
      tags: ['two', 'one'],
      aliases: ['sample'],
      description: 'Filled description',
      note: 'Filled note'
    }]
  });

  const res = L.importPayload(initial, incoming);
  assert.equal(res.ok, true);
  assert.equal(res.merged, 1);
  assert.equal(res.added, 0);
  assert.deepEqual(res.state.sites[0].tags, ['one', 'two']);
  assert.deepEqual(res.state.sites[0].aliases, ['ex', 'sample']);
  assert.equal(res.state.sites[0].description, 'Filled description');
  assert.equal(res.state.sites[0].note, 'Filled note');
});

test('import reports deferred rows when cap is reached instead of stopping silently', () => {
  const state = L.updateSettings(L.emptyState(), { cap: 2 });
  const payload = JSON.stringify([
    { url: 'https://one.example.com' },
    { url: 'https://two.example.com' },
    { url: 'https://three.example.com' },
    { url: 'https://four.example.com' }
  ]);
  const res = L.importPayload(state, payload);
  assert.equal(res.ok, true);
  assert.equal(res.added, 2);
  assert.equal(res.deferred, 2);
  assert.equal(res.state.sites.length, 2);
});
