/*
 * Site Shelf — favicon source resolution.
 *
 * In Brave/Chrome the extension uses the built-in _favicon/ endpoint, which
 * fetches a site's icon through the browser without the extension making any
 * network request of its own. Outside an extension context (design preview,
 * tests) we fall back to a generated letter tile so nothing ever hits the network.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Favicon = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PALETTE = [
    ['#3b5bdb', '#eef1fd'],
    ['#0f766e', '#e6f4f1'],
    ['#b45309', '#fdf3e3'],
    ['#9d174d', '#fdeef3'],
    ['#4c1d95', '#f1ecfd'],
    ['#166534', '#e8f5ec'],
    ['#9a3412', '#fdeee7'],
    ['#1e40af', '#e8eefd']
  ];

  function hashString(value) {
    var hash = 0;
    var text = String(value || '');
    for (var i = 0; i < text.length; i++) {
      hash = (hash * 31 + text.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }

  function initial(title) {
    var clean = String(title || '').trim().replace(/^www\./i, '');
    return (clean.charAt(0) || '?').toUpperCase();
  }

  /** A self-contained SVG tile, used when a real favicon is unavailable. */
  function letterTile(title, size) {
    var pair = PALETTE[hashString(title) % PALETTE.length];
    var dim = size || 32;
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + dim + '" height="' + dim + '" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="7" fill="' + pair[1] + '"/>' +
      '<text x="16" y="16" text-anchor="middle" dominant-baseline="central" ' +
      'font-family="-apple-system,Segoe UI,Roboto,sans-serif" font-size="17" font-weight="650" ' +
      'fill="' + pair[0] + '">' + escapeXml(initial(title)) + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function escapeXml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Resolve the best available icon URL for a saved site.
   * @param {string} url     the saved address
   * @param {string} title   used for the letter tile fallback
   * @param {number} [size]  rendered size in px
   */
  function src(url, title, size) {
    // chrome.runtime.id only exists inside a real extension context. A plain
    // page (or the design preview's stub) must never hit the _favicon endpoint.
    var canUseBrowserFavicons =
      typeof chrome !== 'undefined' &&
      !!chrome.runtime &&
      typeof chrome.runtime.id === 'string' &&
      chrome.runtime.id.length > 0 &&
      typeof chrome.runtime.getURL === 'function';

    if (!canUseBrowserFavicons) return letterTile(title, size);

    var base;
    try {
      base = chrome.runtime.getURL('/_favicon/');
    } catch (e) {
      return letterTile(title, size);
    }
    return base + '?pageUrl=' + encodeURIComponent(url) + '&size=' + (size || 32);
  }

  return { src: src, letterTile: letterTile, initial: initial };
});
