'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../shared/sites.js');

test('normalizeUrl accepts valid http(s), bare domains, localhost, and IPv4', () => {
  assert.equal(L.normalizeUrl('example.com').url, 'https://example.com/');
  assert.equal(L.normalizeUrl('http://localhost:3000/app').url, 'http://localhost:3000/app');
  assert.equal(L.normalizeUrl('http://127.0.0.1:8080').url, 'http://127.0.0.1:8080/');
  assert.equal(L.normalizeUrl('192.168.1.1').url, 'https://192.168.1.1/');
});

test('normalizeUrl rejects unsafe schemes, credentials, and missing domains', () => {
  assert.equal(L.normalizeUrl('javascript:alert(1)').ok, false);
  assert.equal(L.normalizeUrl('data:text/html,hi').ok, false);
  assert.equal(L.normalizeUrl('file:///etc/passwd').ok, false);
  assert.equal(L.normalizeUrl('https://user:pass@example.com').ok, false);
  assert.equal(L.normalizeUrl('').ok, false);
  assert.equal(L.normalizeUrl('notadomain').ok, false);
});

test('dedupeKey strips tracking params, hash, www, default ports, and trailing slash while preserving path case', () => {
  const a = L.dedupeKey('https://www.Example.com:443/Docs/?utm_source=x&b=2&a=1#top');
  const b = L.dedupeKey('http://example.com:80/Docs?a=1&b=2&fbclid=abc');
  assert.equal(a, b);
  assert.equal(a, 'example.com/Docs?a=1&b=2');

  const lower = L.dedupeKey('https://example.com/docs');
  assert.notEqual(a, lower, 'path case must be preserved');

  assert.equal(L.dedupeKey('https://example.com/'), 'example.com/');
  assert.equal(L.dedupeKey('https://example.com'), 'example.com/');
});
