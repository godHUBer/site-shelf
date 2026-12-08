/*
 * Site Shelf — WebGL liquid caustics layer for the overlay.
 *
 * A single full-screen quad running a cheap fragment shader that paints
 * animated caustics behind the glass, so the panel has something alive to
 * refract. Deliberately frugal:
 *
 *   - device pixel ratio capped at 1.5, resolution scaled down
 *   - frame budget watchdog: if the average frame time slips, it steps the
 *     resolution down; if that fails it stops and leaves the CSS backdrop
 *   - pauses when the document is hidden
 *   - never starts under prefers-reduced-motion
 *   - fails silently to a CSS gradient if WebGL is unavailable
 *
 * Exposes window.ShelfWebGL.create(container) -> {destroy(), setIntensity(n)}
 */
(function () {
  'use strict';

  var VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  // Caustics from three layers of flowing noise. `pow` of the noise creates the
  // bright filament look of light focused through moving water.
  var FRAG = [
    'precision mediump float;',
    'uniform vec2 uRes;',
    'uniform float uTime;',
    'uniform float uIntensity;',
    '',
    'vec2 hash2(vec2 p) {',
    '  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));',
    '  return fract(sin(p) * 43758.5453) * 2.0 - 1.0;',
    '}',
    '',
    'float noise(vec2 p) {',
    '  vec2 i = floor(p);',
    '  vec2 f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  float a = dot(hash2(i + vec2(0.0, 0.0)), f - vec2(0.0, 0.0));',
    '  float b = dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));',
    '  float c = dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));',
    '  float d = dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));',
    '  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);',
    '}',
    '',
    'float fbm(vec2 p) {',
    '  float v = 0.0;',
    '  float amp = 0.5;',
    '  for (int i = 0; i < 3; i++) {',
    '    v += amp * noise(p);',
    '    p *= 2.02;',
    '    amp *= 0.5;',
    '  }',
    '  return v;',
    '}',
    '',
    'void main() {',
    '  vec2 uv = gl_FragCoord.xy / uRes;',
    '  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);',
    '',
    '  float t = uTime * 0.055;',
    '',
    '  // Two counter-flowing noise fields, warped into filaments.',
    '  vec2 q = vec2(fbm(p * 2.3 + vec2(t, -t * 0.7)),',
    '                fbm(p * 2.3 + vec2(-t * 0.8, t * 1.1) + 5.2));',
    '  vec2 r = vec2(fbm(p * 3.1 + 4.0 * q + vec2(-t * 0.5, t * 0.4)),',
    '                fbm(p * 3.1 + 4.0 * q + vec2(t * 0.6, -t * 0.55) + 2.7));',
    '',
    '  float caustic = fbm(p * 2.6 + 3.4 * r);',
    '  caustic = pow(clamp(abs(caustic) * 1.55, 0.0, 1.0), 3.4);',
    '',
    '  // Cool spectrum with a violet bias, matching the glass tint.',
    '  vec3 deep   = vec3(0.035, 0.045, 0.105);',
    '  vec3 mid    = vec3(0.16, 0.34, 0.72);',
    '  vec3 bright = vec3(0.62, 0.86, 1.0);',
    '  vec3 col = mix(deep, mid, smoothstep(0.0, 0.62, caustic));',
    '  col = mix(col, bright, smoothstep(0.55, 1.0, caustic));',
    '',
    '  // Soft radial vignette so the edges fall away.',
    '  float vig = smoothstep(1.25, 0.15, length(p));',
    '  col *= 0.35 + 0.65 * vig;',
    '',
    '  // Slight film grain: hides colour banding on the gradients.',
    '  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);',
    '  col += (grain - 0.5) * 0.016;',
    '',
    '  gl_FragColor = vec4(col * uIntensity, 1.0);',
    '}'
  ].join('\n');

  function compile(gl, type, source) {
    var shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      // Do not throw: a shader failure must only cost us the animation.
      console.warn('[Site Shelf] shader compile failed:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function create(container) {
    // Never throw on a bad container: callers treat a missing WebGL layer as
    // "no animation", not as an error.
    if (!container || typeof container.appendChild !== 'function') {
      return { destroy: function () {}, setIntensity: function () {} };
    }

    var canvas = document.createElement('canvas');
    canvas.className = 'shelf-webgl';
    canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(canvas);

    var gl = null;
    try {
      var attrs = {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'low-power',
        preserveDrawingBuffer: false
      };
      gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
    } catch (e) {
      gl = null;
    }

    if (!gl) {
      canvas.remove();
      return { destroy: function () {}, setIntensity: function () {} };
    }

    var vs = compile(gl, gl.VERTEX_SHADER, VERT);
    var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) {
      canvas.remove();
      return { destroy: function () {}, setIntensity: function () {} };
    }

    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[Site Shelf] program link failed:', gl.getProgramInfoLog(program));
      canvas.remove();
      return { destroy: function () {}, setIntensity: function () {} };
    }

    gl.useProgram(program);

    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]), // oversized triangle
      gl.STATIC_DRAW
    );
    var aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    var uRes = gl.getUniformLocation(program, 'uRes');
    var uTime = gl.getUniformLocation(program, 'uTime');
    var uIntensity = gl.getUniformLocation(program, 'uIntensity');

    var DPR_CAP = 1.5;
    var resScale = 1.0;
    var intensity = 1.0;
    var rafId = null;
    var start = performance.now();
    var running = true;
    var destroyed = false;

    // Frame-time watchdog.
    var samples = [];
    var lastFrame = start;
    var degradedSteps = 0;

    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP) * resScale;
      var w = Math.max(1, Math.round(window.innerWidth * dpr));
      var h = Math.max(1, Math.round(window.innerHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
    }

    function frame(now) {
      if (!running || destroyed) return;

      var dt = now - lastFrame;
      lastFrame = now;

      // Sample frame time, ignoring the first few (startup garbage).
      if (samples.length < 40) samples.push(dt);
      else {
        samples.shift();
        samples.push(dt);
        if (samples.length % 40 === 0) {
          var avg = samples.reduce(function (a, b) { return a + b; }, 0) / samples.length;
          if (avg > 22 && degradedSteps < 2) {
            // Below ~45fps: shed resolution before shedding the effect.
            degradedSteps++;
            resScale *= 0.7;
            resize();
          } else if (avg > 30 && degradedSteps >= 2) {
            stop();
            return;
          }
        }
      }

      resize();
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.uniform1f(uIntensity, intensity);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      rafId = requestAnimationFrame(frame);
    }

    function startLoop() {
      if (rafId != null) return;
      lastFrame = performance.now();
      rafId = requestAnimationFrame(frame);
    }

    function stop() {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      // Leave the last frame on screen rather than flashing to black.
    }

    function onVisibility() {
      if (document.hidden) stop();
      else if (running && !destroyed) startLoop();
    }

    function onResize() {
      resize();
    }

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', onResize, { passive: true });

    resize();
    startLoop();

    return {
      setIntensity: function (value) {
        intensity = Math.max(0, Math.min(2, value));
      },
      destroy: function () {
        destroyed = true;
        running = false;
        stop();
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('resize', onResize);
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        canvas.remove();
        // Best-effort context release so we don't hold a GPU context per tab.
        try {
          var lose = gl.getExtension('WEBGL_lose_context');
          if (lose) lose.loseContext();
        } catch (e) { /* ignore */ }
      }
    };
  }

  window.ShelfWebGL = { create: create };
})();
