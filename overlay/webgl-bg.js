/*
 * Site Shelf — lightweight WebGL background animation (mathematical noise).
 *
 * Uses a single-octave smooth value noise warp combined with layered analytical
 * sine/cosine caustic interference instead of heavy multi-octave FBM loops.
 *
 * Built to stay smooth and frugal:
 *   - renders at 0.35x viewport resolution (upscaled smoothly by CSS)
 *   - capped at ~30 FPS (slow organic motion looks identical, half the work)
 *   - premultiplied alpha blending (no expensive mix-blend-mode: screen pass)
 *   - pauses when tab is hidden, skips under reduced-motion/transparency
 *   - releases WebGL context immediately on destroy()
 */
(function () {
  'use strict';

  var VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  var FRAG = [
    'precision mediump float;',
    'uniform vec2 uRes;',
    'uniform float uTime;',
    '',
    '// Continuous 2D hash in [0, 1)',
    'float hash21(vec2 p) {',
    '  p = fract(p * vec2(123.34, 456.21));',
    '  p += dot(p, p + 45.32);',
    '  return fract(p.x * p.y);',
    '}',
    '',
    '// Smooth single-octave value noise (4 taps, zero gradients)',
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
    '  float t = uTime * 0.28;',
    '',
    '  // Organic domain warp from mathematical value noise',
    '  float n = vnoise(uv * 2.4 + vec2(t * 0.45, -t * 0.35));',
    '  vec2 p = uv * 2.6 + (n - 0.5) * 1.15;',
    '',
    '  // Layered analytical sine/cosine wave interference for caustic filaments',
    '  float w1 = sin(p.x * 1.7 + sin(p.y * 1.4 + t));',
    '  float w2 = cos(p.y * 1.9 - cos(p.x * 1.3 - t * 0.85));',
    '  float w3 = sin((p.x + p.y) * 1.2 + t * 0.7 + n * 3.14159);',
    '  float ridge = 1.0 - abs(w1 + w2 * 0.75 + w3 * 0.55) / 2.3;',
    '  float caustic = ridge * ridge * ridge;',
    '',
    '  // Cool indigo/cyan palette matching the glass overlay',
    '  vec3 deep = vec3(0.08, 0.16, 0.44);',
    '  vec3 mid = vec3(0.24, 0.50, 0.94);',
    '  vec3 hi = vec3(0.68, 0.89, 1.0);',
    '  vec3 col = mix(deep, mid, smoothstep(0.10, 0.68, caustic));',
    '  col = mix(col, hi, smoothstep(0.62, 1.0, caustic));',
    '',
    '  // Soft radial falloff toward screen edges',
    '  float vig = smoothstep(1.35, 0.15, length(uv));',
    '  float alpha = (0.12 + caustic * 0.40) * vig;',
    '  gl_FragColor = vec4(col * alpha, alpha);',
    '}'
  ].join('\n');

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

  function create(container) {
    if (!container || typeof container.appendChild !== 'function') {
      return { destroy: function () {} };
    }

    var canvas = document.createElement('canvas');
    canvas.className = 'shelf-webgl';
    canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(canvas);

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
      return { destroy: function () {} };
    }

    var vs = compile(gl, gl.VERTEX_SHADER, VERT);
    var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) {
      canvas.remove();
      return { destroy: function () {} };
    }

    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[Site Shelf] program link failed:', gl.getProgramInfoLog(program));
      canvas.remove();
      return { destroy: function () {} };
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

    var RES_SCALE = 0.35; // low internal res = ~10-20x fewer pixels, velvety smooth upscale
    var FRAME_MS = 33;    // ~30 FPS cap
    var rafId = null;
    var start = performance.now();
    var lastDraw = 0;
    var running = true;
    var destroyed = false;
    var slowCount = 0;

    function resize() {
      var w = Math.max(64, Math.round(window.innerWidth * RES_SCALE));
      var h = Math.max(64, Math.round(window.innerHeight * RES_SCALE));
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
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Safety watchdog: stop cleanly if GPU stalls persistently.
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
