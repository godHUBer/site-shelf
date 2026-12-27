'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../shared/migrations.js');

const V1_FIXTURE = {
  version: 1,
  sites: [
    {
      id: 'legacy-1',
      title: 'GitHub',
      url: 'https://github.com/',
      group: 'Dev',
      note: 'Code hosting',
      pinned: true,
      uses: 12,
      lastUsedAt: 1700000000000,
      createdAt: 1690000000000
    }
  ]
};

test('migrates v1 fixture to v2 while preserving legacy group and offering backup', () => {
  const res = M.migrate(V1_FIXTURE);
  assert.equal(res.ok, true);
  assert.deepEqual(res.applied, [2]);
  assert.equal(res.state.version, 2);
  assert.equal(res.state.rev, 0);
  assert.equal(res.state.settings.audioSync, false);
  assert.equal(res.state.settings.sortMode, 'recency');
  assert.ok(res.backup && res.backup.key === 'shelf:backup:1');
  assert.equal(res.backup.value.version, 1);

  const site = res.state.sites[0];
  assert.equal(site.id, 'legacy-1');
  assert.equal(site.group, 'Dev');
  assert.deepEqual(site.tags, []);
  assert.deepEqual(site.aliases, []);
  assert.equal(site.priority, 'high');
  assert.equal(site.status, 'none');
  assert.equal(site.archived, false);
  assert.equal(site.updatedAt, 1690000000000);
});

test('migration is idempotent', () => {
  const first = M.migrate(V1_FIXTURE);
  const second = M.migrate(first.state);
  assert.equal(second.ok, true);
  assert.deepEqual(second.applied, []);
  assert.equal(second.backup, null);
  assert.deepEqual(second.state, first.state);
});

test('unknown future version is rejected without mutating data', () => {
  const future = { version: 99, sites: [{ id: 'x', url: 'https://x.test' }] };
  const res = M.migrate(future);
  assert.equal(res.ok, false);
  assert.equal(res.future, true);
});
