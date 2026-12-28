/*
 * Site Shelf — theme & emoji background engine.
 * Pure vanilla JS, zero dependencies, zero network.
 *
 * Works in Node (tests) and in browser extension contexts (Manager, Popup,
 * Overlay shadow root). Builds DOM strictly via createElement + textContent.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShelfThemes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HEX_RE = /^#[0-9a-f]{6}$/i;
  var VALID_BG_EFFECTS = { gradient: 1, caustics: 1, grid: 1, dots: 1, emojis: 1, solid: 1 };
  var VALID_CARD_STYLES = { glass: 1, solid: 1, outline: 1 };
  var VALID_EMOJI_STYLES = { float: 1, rain: 1, orbit: 1, scatter: 1, tiled: 1 };
  var VALID_DENSITY = { low: 1, medium: 1, high: 1 };
  var VALID_SPEED = { still: 1, slow: 1, normal: 1, fast: 1 };
  var MAX_EMOJIS = 12;

  var DENSITY_COUNT = { low: 10, medium: 20, high: 32 };
  var SPEED_SECONDS = { still: 0, slow: 26, normal: 14, fast: 7 };

  var PRESETS = [
    {
      id: 'midnight',
      name: 'Midnight Glass',
      bg: '#050814',
      bgAccent1: '#2d6cdf',
      bgAccent2: '#7b3fe4',
      surface: '#0a0f1e',
      surfaceOpacity: 0.72,
      accent: '#9fc0ff',
      ink: '#f3f6ff',
      highColor: '#f97316',
      lowColor: '#eab308',
      radius: 26,
      blur: 10,
      cardStyle: 'glass',
      bgEffect: 'gradient',
      causticColor1: '#2d6cdf',
      causticColor2: '#7b3fe4',
      causticColor3: '#9fc0ff',
      emojis: '✨🌙',
      emojiOverlay: false,
      emojiStyle: 'float',
      emojiDensity: 'medium',
      emojiSize: 26,
      emojiOpacity: 0.22,
      emojiSpeed: 'slow'
    },
    {
      id: 'aurora',
      name: 'Arctic Aurora',
      bg: '#041016',
      bgAccent1: '#06b6d4',
      bgAccent2: '#8b5cf6',
      surface: '#071c24',
      surfaceOpacity: 0.74,
      accent: '#67e8f9',
      ink: '#ecfeff',
      highColor: '#f97316',
      lowColor: '#fde047',
      radius: 24,
      blur: 12,
      cardStyle: 'glass',
      bgEffect: 'gradient',
      causticColor1: '#0891b2',
      causticColor2: '#7c3aed',
      causticColor3: '#67e8f9',
      emojis: '❄️✨🌌',
      emojiOverlay: false,
      emojiStyle: 'float',
      emojiDensity: 'medium',
      emojiSize: 24,
      emojiOpacity: 0.20,
      emojiSpeed: 'slow'
    },
    {
      id: 'sunset',
      name: 'Ember Sunset',
      bg: '#160912',
      bgAccent1: '#ec4899',
      bgAccent2: '#f97316',
      surface: '#200f18',
      surfaceOpacity: 0.76,
      accent: '#fdba74',
      ink: '#fff7ed',
      highColor: '#fb7185',
      lowColor: '#facc15',
      radius: 24,
      blur: 10,
      cardStyle: 'glass',
      bgEffect: 'gradient',
      causticColor1: '#be185d',
      causticColor2: '#ea580c',
      causticColor3: '#fdba74',
      emojis: '🌅🔥✨',
      emojiOverlay: false,
      emojiStyle: 'float',
      emojiDensity: 'low',
      emojiSize: 28,
      emojiOpacity: 0.20,
      emojiSpeed: 'slow'
    },
    {
      id: 'forest',
      name: 'Moss Forest',
      bg: '#07130d',
      bgAccent1: '#10b981',
      bgAccent2: '#65a30d',
      surface: '#0b1e15',
      surfaceOpacity: 0.76,
      accent: '#86efac',
      ink: '#f0fdf4',
      highColor: '#f97316',
      lowColor: '#fde047',
      radius: 20,
      blur: 8,
      cardStyle: 'glass',
      bgEffect: 'gradient',
      causticColor1: '#047857',
      causticColor2: '#4d7c0f',
      causticColor3: '#86efac',
      emojis: '🍃🌿✨',
      emojiOverlay: false,
      emojiStyle: 'rain',
      emojiDensity: 'medium',
      emojiSize: 24,
      emojiOpacity: 0.22,
      emojiSpeed: 'slow'
    },
    {
      id: 'lavender',
      name: 'Soft Lavender',
      bg: '#120d1f',
      bgAccent1: '#a855f7',
      bgAccent2: '#f472b6',
      surface: '#1b1430',
      surfaceOpacity: 0.74,
      accent: '#e9d5ff',
      ink: '#faf5ff',
      highColor: '#fb923c',
      lowColor: '#fde047',
      radius: 28,
      blur: 12,
      cardStyle: 'glass',
      bgEffect: 'emojis',
      causticColor1: '#7e22ce',
      causticColor2: '#db2777',
      causticColor3: '#f0abfc',
      emojis: '💜🌸✨',
      emojiOverlay: true,
      emojiStyle: 'float',
      emojiDensity: 'medium',
      emojiSize: 26,
      emojiOpacity: 0.22,
      emojiSpeed: 'slow'
    },
    {
      id: 'crimson',
      name: 'Carbon Crimson',
      bg: '#110709',
      bgAccent1: '#ef4444',
      bgAccent2: '#9333ea',
      surface: '#1a0c10',
      surfaceOpacity: 0.80,
      accent: '#fca5a5',
      ink: '#fef2f2',
      highColor: '#fb923c',
      lowColor: '#facc15',
      radius: 16,
      blur: 8,
      cardStyle: 'outline',
      bgEffect: 'grid',
      causticColor1: '#b91c1c',
      causticColor2: '#7e22ce',
      causticColor3: '#fca5a5',
      emojis: '⚡🔥',
      emojiOverlay: false,
      emojiStyle: 'scatter',
      emojiDensity: 'low',
      emojiSize: 24,
      emojiOpacity: 0.18,
      emojiSpeed: 'still'
    },
    {
      id: 'synth',
      name: 'Neon Synth',
      bg: '#090418',
      bgAccent1: '#e879f9',
      bgAccent2: '#22d3ee',
      surface: '#120a2a',
      surfaceOpacity: 0.72,
      accent: '#22d3ee',
      ink: '#f5f3ff',
      highColor: '#f97316',
      lowColor: '#fde047',
      radius: 18,
      blur: 10,
      cardStyle: 'glass',
      bgEffect: 'grid',
      causticColor1: '#a21caf',
      causticColor2: '#0891b2',
      causticColor3: '#67e8f9',
      emojis: '🚀⭐💎',
      emojiOverlay: false,
      emojiStyle: 'orbit',
      emojiDensity: 'low',
      emojiSize: 24,
      emojiOpacity: 0.24,
      emojiSpeed: 'normal'
    },
    {
      id: 'paper',
      name: 'Light Paper',
      bg: '#eef2f9',
      bgAccent1: '#60a5fa',
      bgAccent2: '#a78bfa',
      surface: '#ffffff',
      surfaceOpacity: 0.86,
      accent: '#2563eb',
      ink: '#0f172a',
      highColor: '#ea580c',
      lowColor: '#ca8a04',
      radius: 20,
      blur: 8,
      cardStyle: 'solid',
      bgEffect: 'dots',
      causticColor1: '#60a5fa',
      causticColor2: '#a78bfa',
      causticColor3: '#2563eb',
      emojis: '☀️☕📚',
      emojiOverlay: false,
      emojiStyle: 'scatter',
      emojiDensity: 'low',
      emojiSize: 24,
      emojiOpacity: 0.18,
      emojiSpeed: 'still'
    }
  ];

  var EMOJI_PACKS = [
    { label: 'Night', value: '✨🌙⭐' },
    { label: 'Sakura', value: '🌸🍃🦋' },
    { label: 'Space', value: '🚀🪐✨' },
    { label: 'Energy', value: '🔥⚡💎' },
    { label: 'Cozy', value: '☕📚🎧' },
    { label: 'Pets', value: '🐾💜🐱' }
  ];

  function hexToRgb(hex) {
    var clean = HEX_RE.test(hex) ? hex : '#0a0f1e';
    return {
      r: parseInt(clean.slice(1, 3), 16),
      g: parseInt(clean.slice(3, 5), 16),
      b: parseInt(clean.slice(5, 7), 16)
    };
  }

  function rgba(hex, alpha) {
    var c = hexToRgb(hex);
    var a = Math.max(0, Math.min(1, Number(alpha)));
    return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + a.toFixed(3) + ')';
  }

  function isLightColor(hex) {
    var c = hexToRgb(hex);
    return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255 > 0.58;
  }

  function clamp(val, min, max, fallback) {
    var n = Number(val);
    if (!isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function sanitizeHex(val, fallback) {
    if (typeof val !== 'string') return fallback;
    var trimmed = val.trim();
    if (HEX_RE.test(trimmed)) return trimmed.toLowerCase();
    return fallback;
  }

  /** Split a string into grapheme clusters (keeps ZWJ & variation selectors intact). */
  function parseEmojis(input) {
    var str = String(input || '').trim();
    if (!str) return [];
    var parts = [];
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      try {
        var seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        var iter = seg.segment(str);
        var it = iter[Symbol.iterator]();
        var step = it.next();
        while (!step.done && parts.length < MAX_EMOJIS) {
          var g = step.value.segment.trim();
          if (g) parts.push(g);
          step = it.next();
        }
        return parts;
      } catch (e) { /* fall through */ }
    }
    var arr = Array.from(str.replace(/\s+/g, ''));
    return arr.slice(0, MAX_EMOJIS);
  }

  function defaultTheme() {
    return Object.assign({}, PRESETS[0]);
  }

  function sanitizeTheme(raw) {
    var base = defaultTheme();
    if (!raw || typeof raw !== 'object') return base;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 32) : 'custom',
      name: typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 40) : 'Custom',
      bg: sanitizeHex(raw.bg, base.bg),
      bgAccent1: sanitizeHex(raw.bgAccent1, base.bgAccent1),
      bgAccent2: sanitizeHex(raw.bgAccent2, base.bgAccent2),
      surface: sanitizeHex(raw.surface, base.surface),
      surfaceOpacity: clamp(raw.surfaceOpacity, 0.25, 0.98, base.surfaceOpacity),
      accent: sanitizeHex(raw.accent, base.accent),
      ink: sanitizeHex(raw.ink, base.ink),
      highColor: sanitizeHex(raw.highColor, base.highColor),
      lowColor: sanitizeHex(raw.lowColor, base.lowColor),
      radius: Math.round(clamp(raw.radius, 8, 32, base.radius)),
      blur: Math.round(clamp(raw.blur, 0, 20, base.blur)),
      cardStyle: VALID_CARD_STYLES[raw.cardStyle] ? raw.cardStyle : base.cardStyle,
      bgEffect: VALID_BG_EFFECTS[raw.bgEffect] ? raw.bgEffect : base.bgEffect,
      causticColor1: sanitizeHex(raw.causticColor1, sanitizeHex(raw.bgAccent1, base.causticColor1)),
      causticColor2: sanitizeHex(raw.causticColor2, sanitizeHex(raw.bgAccent2, base.causticColor2)),
      causticColor3: sanitizeHex(raw.causticColor3, sanitizeHex(raw.accent, base.causticColor3)),
      emojis: typeof raw.emojis === 'string' ? raw.emojis.slice(0, 64) : base.emojis,
      emojiOverlay: raw.emojiOverlay === true || raw.bgEffect === 'emojis',
      emojiStyle: VALID_EMOJI_STYLES[raw.emojiStyle] ? raw.emojiStyle : base.emojiStyle,
      emojiDensity: VALID_DENSITY[raw.emojiDensity] ? raw.emojiDensity : base.emojiDensity,
      emojiSize: Math.round(clamp(raw.emojiSize, 14, 48, base.emojiSize)),
      emojiOpacity: clamp(raw.emojiOpacity, 0.05, 0.65, base.emojiOpacity),
      emojiSpeed: VALID_SPEED[raw.emojiSpeed] ? raw.emojiSpeed : base.emojiSpeed
    };
  }

  function toCssVars(rawTheme) {
    var t = sanitizeTheme(rawTheme);
    var light = isLightColor(t.ink) ? false : isLightColor(t.surface);
    var inkSoft = rgba(t.ink, 0.78);
    var inkFaint = rgba(t.ink, 0.56);
    var line = light ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.16)';
    var lineStrong = light ? 'rgba(15, 23, 42, 0.28)' : 'rgba(255, 255, 255, 0.32)';
    var accentInk = isLightColor(t.accent) ? '#06102c' : '#ffffff';

    return {
      '--th-bg': t.bg,
      '--th-glow-1': rgba(t.bgAccent1, light ? 0.22 : 0.34),
      '--th-glow-2': rgba(t.bgAccent2, light ? 0.20 : 0.30),
      '--th-glow-1-hex': t.bgAccent1,
      '--th-glow-2-hex': t.bgAccent2,
      '--th-caustic-1': t.causticColor1,
      '--th-caustic-2': t.causticColor2,
      '--th-caustic-3': t.causticColor3,
      '--th-surface': rgba(t.surface, t.surfaceOpacity),
      '--th-surface-strong': rgba(t.surface, Math.min(0.98, t.surfaceOpacity + 0.16)),
      '--th-surface-hex': t.surface,
      '--th-accent': t.accent,
      '--th-accent-soft': rgba(t.accent, 0.24),
      '--th-accent-ink': accentInk,
      '--th-ink': t.ink,
      '--th-ink-soft': inkSoft,
      '--th-ink-faint': inkFaint,
      '--th-line': line,
      '--th-line-strong': lineStrong,
      '--th-high': t.highColor,
      '--th-high-soft': rgba(t.highColor, 0.16),
      '--th-high-glow': rgba(t.highColor, 0.34),
      '--th-high-border': rgba(t.highColor, 0.62),
      '--th-low': t.lowColor,
      '--th-low-soft': rgba(t.lowColor, 0.14),
      '--th-low-glow': rgba(t.lowColor, 0.28),
      '--th-low-border': rgba(t.lowColor, 0.56),
      '--th-radius': t.radius + 'px',
      '--th-blur': t.blur + 'px',
      '--th-emoji-size': t.emojiSize + 'px',
      '--th-emoji-opacity': String(t.emojiOpacity),
      '--th-emoji-dur': (SPEED_SECONDS[t.emojiSpeed] || 0) + 's'
    };
  }

  function applyTheme(rawTheme, targetEl) {
    if (!targetEl || !targetEl.style) return sanitizeTheme(rawTheme);
    var t = sanitizeTheme(rawTheme);
    var vars = toCssVars(t);
    var keys = Object.keys(vars);
    for (var i = 0; i < keys.length; i++) {
      targetEl.style.setProperty(keys[i], vars[keys[i]]);
    }
    targetEl.dataset.bgEffect = t.bgEffect;
    targetEl.dataset.cardStyle = t.cardStyle;
    targetEl.dataset.themeMode = isLightColor(t.surface) ? 'light' : 'dark';
    return t;
  }

  // Deterministic pseudo-random helper so emoji layouts stay stable.
  function seeded(index, salt) {
    var x = Math.sin((index + 1) * 127.1 + salt * 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  /**
   * Populate/update a lightweight pure-CSS emoji background layer inside hostEl.
   * Reuses a single `.th-emoji-layer` child and respects prefers-reduced-motion.
   */
  function mountEmojiLayer(hostEl, rawTheme) {
    if (!hostEl || typeof document === 'undefined') return null;
    var t = sanitizeTheme(rawTheme);
    var existing = hostEl.querySelector('.th-emoji-layer');

    var shouldShow = (t.bgEffect === 'emojis' || t.emojiOverlay === true);
    var emojis = shouldShow ? parseEmojis(t.emojis) : [];
    if (!shouldShow || emojis.length === 0) {
      if (existing) existing.remove();
      return null;
    }

    var layer = existing;
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'th-emoji-layer';
      layer.setAttribute('aria-hidden', 'true');
      hostEl.insertBefore(layer, hostEl.firstChild || null);
    }

    layer.dataset.style = t.emojiStyle;
    layer.dataset.speed = t.emojiSpeed;
    layer.style.setProperty('--th-emoji-size', t.emojiSize + 'px');
    layer.style.setProperty('--th-emoji-opacity', String(t.emojiOpacity));
    layer.style.setProperty('--th-emoji-dur', (SPEED_SECONDS[t.emojiSpeed] || 0) + 's');

    var count = t.emojiStyle === 'tiled'
      ? Math.max(12, DENSITY_COUNT[t.emojiDensity] || 20)
      : (DENSITY_COUNT[t.emojiDensity] || 20);

    var frag = document.createDocumentFragment();
    for (var i = 0; i < count; i++) {
      var span = document.createElement('span');
      span.className = 'th-emoji-item';
      span.textContent = emojis[i % emojis.length];

      if (t.emojiStyle === 'tiled') {
        var rot = Math.round((seeded(i, 1) - 0.5) * 28);
        span.style.transform = 'rotate(' + rot + 'deg)';
      } else {
        var left = (seeded(i, 2) * 94 + 3).toFixed(1);
        var top = (seeded(i, 3) * 90 + 4).toFixed(1);
        var delay = (-seeded(i, 4) * (SPEED_SECONDS[t.emojiSpeed] || 14)).toFixed(2);
        var scale = (0.78 + seeded(i, 5) * 0.55).toFixed(2);
        span.style.left = left + '%';
        span.style.top = top + '%';
        span.style.animationDelay = delay + 's';
        span.style.fontSize = Math.round(t.emojiSize * Number(scale)) + 'px';
        if (t.emojiStyle === 'scatter') {
          span.style.transform = 'rotate(' + Math.round((seeded(i, 6) - 0.5) * 44) + 'deg)';
        }
      }
      frag.appendChild(span);
    }

    layer.textContent = '';
    layer.appendChild(frag);
    return layer;
  }

  function exportThemeJson(rawTheme) {
    return JSON.stringify({
      app: 'site-shelf-theme',
      version: 1,
      theme: sanitizeTheme(rawTheme)
    }, null, 2);
  }

  function importThemeJson(text) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'Theme file is not valid JSON.' };
    }
    var raw = data && typeof data === 'object' && data.theme && typeof data.theme === 'object'
      ? data.theme
      : data;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'No theme object found in that file.' };
    }
    return { ok: true, theme: sanitizeTheme(raw) };
  }

  return {
    PRESETS: PRESETS,
    EMOJI_PACKS: EMOJI_PACKS,
    MAX_EMOJIS: MAX_EMOJIS,
    defaultTheme: defaultTheme,
    sanitizeTheme: sanitizeTheme,
    parseEmojis: parseEmojis,
    toCssVars: toCssVars,
    applyTheme: applyTheme,
    mountEmojiLayer: mountEmojiLayer,
    exportThemeJson: exportThemeJson,
    importThemeJson: importThemeJson
  };
});
