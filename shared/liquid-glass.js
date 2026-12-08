/*
 * Site Shelf — Liquid Glass lens engine.
 *
 * Generates a displacement map from the signed distance field of a rounded
 * rectangle and installs an SVG filter that bends the real page behind the
 * panel. Chromium-only by nature: Safari/WebKit 245510 is still open and
 * Firefox silently skips feImage/feDisplacementMap in the backdrop path.
 *
 * Four things this file is careful about, all of which are documented
 * failure modes:
 *
 *  1. @supports lies. `backdrop-filter: url(#x)` is valid grammar, so Safari
 *     and Firefox accept the declaration and then draw nothing. Detection is by
 *     script (navigator.userAgentData.brands), and the refraction class is only
 *     added by script.
 *  2. Never combine url() with blur() in one declaration. A browser that
 *     rejects one part drops the whole value, losing the blur too. The frost
 *     layer and the lens layer are separate elements.
 *  3. Transforming an element with a url() backdrop-filter distorts the
 *     filter's coordinate space. The lens geometry is therefore always
 *     measured after the panel's own entrance animation settles, and the 3D
 *     tilt is applied to inner cards, never to the refracting panel.
 *  4. PNG displacement maps can be premultiplied by alpha. Maps are emitted as
 *     fully opaque, so the R/G channels survive decoding intact.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LiquidGlass = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------ detection */

  /**
   * Chromium is the only engine that renders an SVG filter as a backdrop-filter
   * today. userAgentData only exists in Chromium, which makes it a cheap and
   * reasonably honest signal; the UA string is the fallback for older builds.
   */
  function isChromium() {
    try {
      if (navigator.userAgentData && Array.isArray(navigator.userAgentData.brands) && navigator.userAgentData.brands.length > 0) {
        return navigator.userAgentData.brands.some(function (b) {
          return /Chromium|Brave|Google Chrome|Microsoft Edge/i.test(b.brand);
        });
      }
    } catch (e) { /* fall through */ }

    var ua = navigator.userAgent || '';
    // Exclude the Chromium-based browsers that are really something else, and
    // the mobile WebKit shells that carry "CriOS"/"EdgiOS" in their UA.
    if (/FxiOS|EdgiOS|CriOS/i.test(ua)) return false;
    return /Chrome\/|Chromium\//i.test(ua) && !/Firefox\//i.test(ua);
  }

  /** blur()/saturate() alone are supported far more widely than url(). */
  function supportsFrost() {
    try {
      return (
        typeof CSS !== 'undefined' &&
        CSS.supports &&
        (CSS.supports('backdrop-filter', 'blur(1px)') ||
          CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))
      );
    } catch (e) {
      return false;
    }
  }

  function prefersReducedMotion() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) {
      return false;
    }
  }

  function prefersReducedTransparency() {
    try {
      return window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
    } catch (e) {
      return false;
    }
  }

  /* --------------------------------------------------------- displacement */

  /**
   * Rounded-rect signed distance field, negative inside.
   * Standard SDF: distance to the rectangle grown by r, minus r.
   */
  function roundedRectSDF(x, y, w, h, r) {
    var hw = w / 2;
    var hh = h / 2;
    var px = Math.abs(x - hw) - (hw - r);
    var py = Math.abs(y - hh) - (hh - r);
    var outside = Math.sqrt(Math.pow(Math.max(px, 0), 2) + Math.pow(Math.max(py, 0), 2));
    return outside + Math.min(Math.max(px, py), 0) - r;
  }

  /**
   * Build the pixel buffer for a lens.
   *
   * Flat interior stays neutral (128,128) so text and imagery under the middle
   * of the glass read cleanly. Inside the bezel band the displacement ramps
   * along the inward surface normal with a convex falloff, which is what makes
   * a corner read as a lens instead of a smear.
   *
   * @param {number} width   map width in px
   * @param {number} height  map height in px
   * @param {number} radius  corner radius in px
   * @param {number} bezel   bezel band thickness in px
   * @param {object} [opts]  { curvature, cornerBias }
   * @returns {{data: Uint8ClampedArray, width: number, height: number}}
   */
  function buildDisplacementPixels(width, height, radius, bezel, opts) {
    opts = opts || {};
    var curvature = opts.curvature || 2.1;   // >1 tightens the ramp toward the rim
    var cornerBias = opts.cornerBias || 1.35; // corners bend a little harder

    var w = Math.max(2, Math.round(width));
    var h = Math.max(2, Math.round(height));
    var r = Math.max(0, Math.min(Math.round(radius), Math.min(w, h) / 2));
    var band = Math.max(1, Math.min(bezel, Math.min(w, h) / 2));

    var data = new Uint8ClampedArray(w * h * 4);
    var cx = w / 2;
    var cy = h / 2;

    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = (y * w + x) * 4;

        // Pixel centres, so the SDF is symmetric.
        var px = x + 0.5;
        var py = y + 0.5;

        var dist = roundedRectSDF(px, py, w, h, r);

        // Outside the shape: neutral. The filter clips to the border box anyway,
        // but a neutral margin prevents bleed at the rounded corners.
        if (dist > 0) {
          data[i] = 128; data[i + 1] = 128; data[i + 2] = 128; data[i + 3] = 255;
          continue;
        }

        // depth: 0 at the rim, 1 at the inner edge of the bezel band.
        var depth = Math.min(1, -dist / band);

        // Convex falloff: gentle in the middle, steep at the rim.
        var t = Math.pow(1 - depth, curvature);

        // Inward normal, taken from the SDF gradient. Near edges this points
        // straight in; in corners it points diagonally, which is the corner
        // warp. The gradient of the SDF is stable and cheap to approximate.
        var eps = 1;
        var nx = roundedRectSDF(px + eps, py, w, h, r) - roundedRectSDF(px - eps, py, w, h, r);
        var ny = roundedRectSDF(px, py + eps, w, h, r) - roundedRectSDF(px, py - eps, w, h, r);
        var len = Math.sqrt(nx * nx + ny * ny) || 1;
        nx /= len;
        ny /= len;

        // The SDF gradient points outward. Negate it so a pixel at the rim is
        // sampled from further INSIDE the panel: the background compresses
        // toward the edge and folds around the corner, which is what reads as a
        // bevelled lens. Left as-is, content from beyond the panel is dragged in
        // and the edge clips hard. Verified by rendering both maps.
        nx = -nx;
        ny = -ny;

        // Corners: distance from the straight-edge region sharpens the bend.
        var cornerWeight = Math.min(1, Math.abs(nx) * Math.abs(ny) * 2);
        t *= 1 + (cornerBias - 1) * cornerWeight;

        if (t > 1) t = 1;

        // Push pixels inward by t. 128 is neutral; the sign flips with direction.
        data[i] = Math.round(128 + nx * t * 127);
        data[i + 1] = Math.round(128 + ny * t * 127);
        data[i + 2] = 128;
        data[i + 3] = 255; // opaque, so premultiplication can't zero the channels
      }
    }

    return { data: data, width: w, height: h };
  }

  /** Encode a displacement buffer as a PNG data URL via canvas. */
  function pixelsToDataURL(pixels) {
    try {
      var canvas = document.createElement('canvas');
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      var ctx = canvas.getContext('2d');
      if (!ctx) return null;
      var imageData = ctx.createImageData(pixels.width, pixels.height);
      imageData.data.set(pixels.data);
      ctx.putImageData(imageData, 0, 0);
      return canvas.toDataURL('image/png');
    } catch (e) {
      return null;
    }
  }

  /* -------------------------------------------------------------- runtime */

  var uid = 0;
  var registry = new WeakMap();

  function ensureDefs(host) {
    var defs = host.querySelector('svg.lg-defs');
    if (!defs) {
      defs = document.createElementNS(SVG_NS, 'svg');
      defs.setAttribute('class', 'lg-defs');
      defs.setAttribute('aria-hidden', 'true');
      defs.setAttribute('focusable', 'false');
      defs.style.position = 'absolute';
      defs.style.width = '0';
      defs.style.height = '0';
      defs.style.overflow = 'hidden';
      defs.style.pointerEvents = 'none';
      host.appendChild(defs);
    }
    return defs;
  }

  /**
   * Attach a lens to an element.
   *
   * @param {HTMLElement} el       the element that will refract the page
   * @param {object} [options]
   *   bezel     {number}  bezel band thickness in px (default 26)
   *   scale     {number}  displacement strength in px (default 34)
   *   radius    {number}  override corner radius (default: computed)
   *   curvature {number}  ramp tightness (default 2.1)
   * @returns {{update: Function, destroy: Function, active: boolean}}
   */
  function attach(el, options) {
    options = options || {};

    var existing = registry.get(el);
    if (existing) existing.destroy();

    var canRefract = isChromium() && !prefersReducedTransparency();
    var state = { active: false, filterId: null, destroyed: false };

    if (!canRefract) {
      // Frost-only build. Nothing is generated, nothing is downloaded, and the
      // element keeps whatever blur the stylesheet already gave it.
      state.update = function () {};
      state.destroy = function () { registry.delete(el); };
      registry.set(el, state);
      return state;
    }

    var doc = el.ownerDocument;
    var rootNode = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
    var defsHost = (rootNode && rootNode.host) ? rootNode : (doc.body || doc.documentElement);
    var defs = ensureDefs(defsHost);
    var filterId = 'lg-lens-' + ++uid;
    var mapId = filterId + '-map';

    var filter = doc.createElementNS(SVG_NS, 'filter');
    filter.setAttribute('id', filterId);
    // userSpaceOnUse with an oversized region keeps the displaced pixels from
    // being clipped at the border box.
    filter.setAttribute('filterUnits', 'userSpaceOnUse');
    filter.setAttribute('color-interpolation-filters', 'sRGB');

    var feImage = doc.createElementNS(SVG_NS, 'feImage');
    feImage.setAttribute('id', mapId);
    feImage.setAttribute('preserveAspectRatio', 'none');
    feImage.setAttribute('result', 'map');

    var feDisplace = doc.createElementNS(SVG_NS, 'feDisplacementMap');
    feDisplace.setAttribute('in', 'SourceGraphic');
    feDisplace.setAttribute('in2', 'map');
    feDisplace.setAttribute('xChannelSelector', 'R');
    feDisplace.setAttribute('yChannelSelector', 'G');

    filter.appendChild(feImage);
    filter.appendChild(feDisplace);
    defs.appendChild(filter);

    state.filterId = filterId;

    var lastKey = '';

    function geometry() {
      var rect = el.getBoundingClientRect();
      var computed = null;
      try {
        computed = getComputedStyle(el);
      } catch (e) { /* ignore */ }

      var radius = options.radius;
      if (radius == null && computed) {
        radius = parseFloat(computed.borderTopLeftRadius) || 0;
      }
      // A url() backdrop-filter is unreliable on a sub-pixel or zero-size box.
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        radius: Math.max(0, Math.round(radius || 0))
      };
    }

    function update(force) {
      if (state.destroyed) return;
      var g = geometry();
      if (g.width < 24 || g.height < 24) return;

      var key = g.width + 'x' + g.height + 'r' + g.radius;
      if (key === lastKey && !force) return;
      lastKey = key;

      var bezel = options.bezel != null ? options.bezel : Math.round(Math.min(28, Math.min(g.width, g.height) * 0.18));
      var pixels = buildDisplacementPixels(g.width, g.height, g.radius, bezel, {
        curvature: options.curvature,
        cornerBias: options.cornerBias
      });

      var url = pixelsToDataURL(pixels);
      if (!url) return;

      feImage.setAttribute('href', url);
      feImage.setAttribute('x', '0');
      feImage.setAttribute('y', '0');
      feImage.setAttribute('width', String(g.width));
      feImage.setAttribute('height', String(g.height));

      // feDisplacementMap shifts by (C/255 - 0.5) * scale, so the useful travel
      // is scale/2. Compensate so `scale` reads as desired pixels.
      var desired = options.scale != null ? options.scale : 32;
      feDisplace.setAttribute('scale', String(desired * 2));

      var pad = Math.max(40, Math.ceil(desired) + 12);
      filter.setAttribute('x', String(-pad));
      filter.setAttribute('y', String(-pad));
      filter.setAttribute('width', String(g.width + pad * 2));
      filter.setAttribute('height', String(g.height + pad * 2));

      // The class carries the url() declaration. Applying it by script means a
      // non-Chromium engine never sees the declaration at all.
      el.style.setProperty('--lg-lens', 'url(#' + filterId + ')');
      el.classList.add('lg-refracting');
      state.active = true;
    }

    // Rebuild only when the shape changes, never when the element merely moves.
    // Debounce resize updates so window dragging stays responsive.
    var ro = null;
    var resizeTimer = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(function () {
        if (state.destroyed) return;
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          resizeTimer = null;
          update(false);
        }, 75);
      });
      ro.observe(el);
    }

    state.update = update;
    state.destroy = function () {
      state.destroyed = true;
      state.active = false;
      if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = null; }
      if (ro) ro.disconnect();
      el.classList.remove('lg-refracting');
      el.style.removeProperty('--lg-lens');
      if (filter.parentNode) filter.parentNode.removeChild(filter);
      registry.delete(el);
    };

    // Geometry is only valid once the element is laid out. Callers that animate
    // the panel in should call update() after the animation settles.
    update(true);

    return state;
  }

  return {
    isChromium: isChromium,
    supportsFrost: supportsFrost,
    prefersReducedMotion: prefersReducedMotion,
    prefersReducedTransparency: prefersReducedTransparency,
    attach: attach,
    // exported for tests
    roundedRectSDF: roundedRectSDF,
    buildDisplacementPixels: buildDisplacementPixels,
    pixelsToDataURL: pixelsToDataURL
  };
});
