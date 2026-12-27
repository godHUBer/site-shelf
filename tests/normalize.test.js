'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');

test('normalizeState never truncates past legacy 2000 limit on read', () => {
  const sites = [];
  for (let i = 0; i < 2100; i++) {
    sites.push({
      id: 'id-' + i,
      title: 'Site ' + i,
      url: 'https://site-' + i + '.example.com/'
    });
  }
  const { state, report } = L.normalizeState({ version: 2, rev: 7, sites });
  assert.equal(state.sites.length, 2100);
  assert.equal(state.version, 2);
  assert.equal(state.rev, 7);
  assert.equal(report.dropped, 0);
  assert.equal(report.overCap, false);
});

test('normalizeState keeps duplicates and reports them instead of deleting', () => {
  const raw = {
    version: 2,
    sites: [
      { id: 'a', title: 'First', url: 'https://example.com/page' },
      { id: 'b', title: 'Second', url: 'https://www.example.com/page/?utm_source=test' }
    ]
  };
  const { state, report } = L.normalizeState(raw);
  assert.equal(state.sites.length, 2);
  assert.deepEqual(report.duplicates, [['a', 'b']]);
});

test('normalizeState quarantines invalid rows and preserves stored version', () => {
  const raw = {
    version: 1,
    sites: [
      { id: 'ok', title: 'Good', url: 'https://good.example.com' },
      { id: 'bad', title: 'Bad', url: 'javascript:alert(1)' }
    ]
  };
  const { state, report } = L.normalizeState(raw);
  assert.equal(state.version, 1, 'normalizeState must not overwrite stored version');
  assert.equal(state.sites.length, 1);
  assert.equal(report.dropped, 1);
  assert.equal(report.quarantined.length, 1);
  assert.equal(report.quarantined[0].raw.id, 'bad');
});
