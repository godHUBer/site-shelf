/*
 * Site Shelf — lightweight WebGL background animation (mathematical noise).
 *
 * Uses a single-octave smooth value noise warp combined with layered analytical
 * sine/cosine caustic interference instead of heavy multi-octave FBM loops.
 * Supports live theme colors via setColors({ deep, mid, hi }).
 */
(function () {
  'use strict';

  var HEX_RE = /^#[0-9a-f]{6}$/i;

  var VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  var FRAG = [
    'precision mediump float;',
    'uniform vec2 uRes;',
    'uniform float uTime;',
    'uniform vec3 uDeep;',
    'uniform vec3 uMid;',
    'uniform vec3 uHi;',
    '',
    'float hash21(vec2 p) {',
    '  p = fract(p * vec2(123.34, 456.21));',
    '  p += dot(p, p + 45.32);',
    '  return fract(p.x * p.y);',
    '}',
    '',
    'float vnoise(vec2 p) {',
    '  vec2 i = floor(p);',
    '  vec2 f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  return mix(',
    '    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),',
    '    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),',
    '    u.y',
    '  );',
    '}',
    '',
    'void main() {',
    '  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / max(1.0, min(uRes.x, uRes.y));',
    '  float t = uTime * 0.30;',
    '',
    '  float n = vnoise(uv * 2.4 + vec2(t * 0.45, -t * 0.35));',
    '  vec2 p = uv * 2.6 + (n - 0.5) * 1.15;',
    '',
    '  float w1 = sin(p.x * 1.7 + sin(p.y * 1.4 + t));',
    '  float w2 = cos(p.y * 1.9 - cos(p.x * 1.3 - t * 0.85));',
    '  float w3 = sin((p.x + p.y) * 1.2 + t * 0.7 + n * 3.14159);',
    '  float ridge = 1.0 - abs(w1 + w2 * 0.75 + w3 * 0.55) / 2.3;',
    '  float caustic = ridge * ridge * ridge;',
    '',
    '  vec3 col = mix(uDeep, uMid, smoothstep(0.08, 0.64, caustic));',
    '  col = mix(col, uHi, smoothstep(0.58, 1.0, caustic));',
    '',
    '  float vig = smoothstep(1.38, 0.14, length(uv));',
    '  float alpha = (0.14 + caustic * 0.48) * vig;',
    '  gl_FragColor = vec4(col * alpha, alpha);',
    '}'
  ].join('\n');

  function hexToVec3(hex, fallback) {
    var clean = typeof hex === 'string' && HEX_RE.test(hex.trim()) ? hex.trim() : fallback;
    return [
      parseInt(clean.slice(1, 3), 16) / 255,
      parseInt(clean.slice(3, 5), 16) / 255,
      parseInt(clean.slice(5, 7), 16) / 255
    ];
  }

  function compile(gl, type, source) {
    var shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('[Site Shelf] shader compile failed:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function create(container, initialColors) {
    if (!container || typeof container.appendChild !== 'function') {
      return { setColors: function () {}, destroy: function () {} };
    }

    var canvas = document.createElement('canvas');
    canvas.className = 'shelf-webgl';
    canvas.setAttribute('aria-hidden', 'true');
    container.insertBefore(canvas, container.firstChild || null);

    var gl = null;
    try {
      var attrs = {
        alpha: true,
        premultipliedAlpha: true,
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
      return { setColors: function () {}, destroy: function () {} };
    }

    var vs = compile(gl, gl.VERTEX_SHADER, VERT);
    var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) {
      canvas.remove();
      return { setColors: function () {}, destroy: function () {} };
    }

    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[Site Shelf] program link failed:', gl.getProgramInfoLog(program));
      canvas.remove();
      return { setColors: function () {}, destroy: function () {} };
    }

    gl.useProgram(program);

    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW
    );
    var aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    var uRes = gl.getUniformLocation(program, 'uRes');
    var uTime = gl.getUniformLocation(program, 'uTime');
    var uDeep = gl.getUniformLocation(program, 'uDeep');
    var uMid = gl.getUniformLocation(program, 'uMid');
    var uHi = gl.getUniformLocation(program, 'uHi');

    var deepVec = [0.18, 0.42, 0.87];
    var midVec = [0.48, 0.25, 0.89];
    var hiVec = [0.62, 0.75, 1.0];

    function setColors(colors) {
      var c = colors || {};
      deepVec = hexToVec3(c.deep, '#2d6cdf');
      midVec = hexToVec3(c.mid, '#7b3fe4');
      hiVec = hexToVec3(c.hi, '#9fc0ff');
      if (!destroyed) {
        gl.useProgram(program);
        gl.uniform3f(uDeep, deepVec[0], deepVec[1], deepVec[2]);
        gl.uniform3f(uMid, midVec[0], midVec[1], midVec[2]);
        gl.uniform3f(uHi, hiVec[0], hiVec[1], hiVec[2]);
      }
    }

    var RES_SCALE = 0.35;
    var FRAME_MS = 33;
    var rafId = null;
    var start = performance.now();
    var lastDraw = 0;
    var running = true;
    var destroyed = false;
    var slowCount = 0;

    setColors(initialColors);

    function resize() {
      var cw = container.clientWidth || window.innerWidth || 800;
      var ch = container.clientHeight || window.innerHeight || 600;
      var w = Math.max(64, Math.round(cw * RES_SCALE));
      var h = Math.max(64, Math.round(ch * RES_SCALE));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
    }

    function frame(now) {
      if (!running || destroyed) return;
      rafId = requestAnimationFrame(frame);

      if (now - lastDraw < FRAME_MS) return;
      var drawStart = performance.now();
      lastDraw = now;

      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.uniform3f(uDeep, deepVec[0], deepVec[1], deepVec[2]);
      gl.uniform3f(uMid, midVec[0], midVec[1], midVec[2]);
      gl.uniform3f(uHi, hiVec[0], hiVec[1], hiVec[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (performance.now() - drawStart > 16) {
        slowCount++;
        if (slowCount >= 12) stop();
      } else {
        slowCount = 0;
      }
    }

    function startLoop() {
      if (rafId != null) return;
      lastDraw = 0;
      rafId = requestAnimationFrame(frame);
    }

    function stop() {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function onVisibility() {
      if (document.hidden) stop();
      else if (running && !destroyed) startLoop();
    }

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', resize, { passive: true });

    resize();
    startLoop();

    return {
      setColors: setColors,
      destroy: function () {
        destroyed = true;
        running = false;
        stop();
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('resize', resize);
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        canvas.remove();
        try {
          var lose = gl.getExtension('WEBGL_lose_context');
          if (lose) lose.loseContext();
        } catch (e) { /* ignore */ }
      }
    };
  }

  window.ShelfWebGL = { create: create };
})();
