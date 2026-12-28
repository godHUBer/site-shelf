'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const TH = require('../shared/themes.js');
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

test('all built-in presets sanitize cleanly with valid hex colors', () => {
  assert.ok(TH.PRESETS.length >= 6);
  for (const preset of TH.PRESETS) {
    const clean = TH.sanitizeTheme(preset);
    assert.match(clean.bg, /^#[0-9a-f]{6}$/);
    assert.match(clean.accent, /^#[0-9a-f]{6}$/);
    assert.match(clean.highColor, /^#[0-9a-f]{6}$/);
    assert.match(clean.lowColor, /^#[0-9a-f]{6}$/);
  }
});

test('sanitizeTheme rejects invalid colors and clamps numeric ranges', () => {
  const clean = TH.sanitizeTheme({
    bg: 'not-a-color',
    surfaceOpacity: 99,
    radius: -5,
    blur: 999,
    emojiSize: 2,
    emojiOpacity: 5,
    bgEffect: 'invalid-effect',
    emojiStyle: 'invalid-style'
  });
  assert.equal(clean.bg, TH.defaultTheme().bg);
  assert.equal(clean.surfaceOpacity, 0.98);
  assert.equal(clean.radius, 8);
  assert.equal(clean.blur, 20);
  assert.equal(clean.emojiSize, 14);
  assert.equal(clean.emojiOpacity, 0.65);
  assert.equal(clean.bgEffect, 'gradient');
  assert.equal(clean.emojiStyle, 'float');
});

test('parseEmojis preserves compound emojis and respects max cap', () => {
  const parsed = TH.parseEmojis('✨🌸🚀💜🌙');
  assert.deepEqual(parsed, ['✨', '🌸', '🚀', '💜', '🌙']);

  const capped = TH.parseEmojis('1234567890123456');
  assert.equal(capped.length, TH.MAX_EMOJIS);
});

test('exportThemeJson and importThemeJson round-trip cleanly', () => {
  const custom = TH.sanitizeTheme({
    name: 'My Vibe',
    bg: '#112233',
    accent: '#ff66aa',
    bgEffect: 'emojis',
    emojis: '🌸✨',
    emojiStyle: 'rain',
    emojiDensity: 'high'
  });
  const json = TH.exportThemeJson(custom);
  const res = TH.importThemeJson(json);
  assert.equal(res.ok, true);
  assert.equal(res.theme.bg, '#112233');
  assert.equal(res.theme.accent, '#ff66aa');
  assert.equal(res.theme.bgEffect, 'emojis');
  assert.equal(res.theme.emojiStyle, 'rain');
  assert.equal(res.theme.emojiDensity, 'high');
});

test('custom theme persists in state.settings.theme via mutation gateway', async () => {
  const storage = createFakeStorage({ state: L.emptyState() });
  const gw = createGateway(storage, L, M, null, A, NLP);

  const custom = TH.sanitizeTheme({
    bg: '#0b1020',
    accent: '#22d3ee',
    bgEffect: 'emojis',
    emojis: '🚀⭐',
    emojiStyle: 'orbit'
  });
  const res = await gw.applyOp({ kind: 'updateSettings', patch: { theme: custom } });
  assert.ok(!res.error);
  assert.equal(storage.store.state.settings.theme.accent, '#22d3ee');
  assert.equal(storage.store.state.settings.theme.emojiStyle, 'orbit');

  const vars = TH.toCssVars(storage.store.state.settings.theme);
  assert.equal(vars['--th-bg'], '#0b1020');
  assert.equal(vars['--th-accent'], '#22d3ee');
  assert.equal(vars['--th-caustic-3'], '#22d3ee');

  const causticCustom = TH.sanitizeTheme({
    bgEffect: 'caustics',
    causticColor1: '#ff3366',
    causticColor2: '#7700ff',
    causticColor3: '#ffee55'
  });
  const cVars = TH.toCssVars(causticCustom);
  assert.equal(cVars['--th-caustic-1'], '#ff3366');
  assert.equal(cVars['--th-caustic-2'], '#7700ff');
  assert.equal(cVars['--th-caustic-3'], '#ffee55');
});
