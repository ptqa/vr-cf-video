/**
 * Ambilight-style glow around the flat 3D screen in VR. A large plane sits a little behind the
 * screen and is lit with the colours of the picture's border, so the screen does not float in a
 * black void.
 *
 * Every 50 ms one eye's picture (minus any black bars) is copied into a tiny thumbnail and blended
 * with the previous one by time-based exponential smoothing. The glow canvas then gets nested,
 * progressively larger copies of that thumbnail centred on the screen, largest first: each ring
 * outward shows the picture's outer band a little more magnified, so shapes near the border carry
 * outward. Past the largest copy its border pixels are stretched to the plane's edge, and the
 * result is blurred. The canvas holds colour only.
 *
 * The glow material's fragment shader (patched via onBeforeCompile) does the rest in float: a
 * vibrance curve that saturates dull colours more than vivid ones, a capped gain that lifts dim
 * colours toward a target level (so dim neon glows but near-white is not boosted), a
 * floor that holds near-black glow at a steady level so dark scenes do not flicker, a fixed
 * overall intensity, a fade to black that starts on the screen's outline (corners included) at
 * every zoom, and +-1/255 noise so the fade does not band in 8-bit output.
 *
 * Once a second a 64x36 probe of the picture is read back to find letterbox and pillarbox bars:
 * drawn in one XR frame, read from a timer a few frames later, outside any XR frame. A new crop
 * is used only after three checks in a row agree. A dark run over 40% of an axis could be a
 * dark scene, so that axis keeps its current crop. The crop applies to the glow source, not
 * the screen.
 *
 * The plane is a child of the left flat mesh, so it shows only while the flat screen does. It is
 * on both eye layers (the glow has no stereo) and counter-scaled so its size stays fixed while
 * the screen zooms. Needs window.__deoSurface (set by VR_TOGGLE_JS) and must load before the
 * bundle.
 */
export const VR_AMBIENT_JS = `
(function () {
  var SRC_W = 32, SRC_H = 18;        // thumbnail the glow colours come from
  var GLOW_W = 128, GLOW_H = 72;     // glow texture
  var SIZE = 3;                      // glow plane size relative to the unzoomed screen
  var BEHIND = 40;                   // units behind the screen, which is 500 units away
  var EDGE = (500 + BEHIND) / 500;   // screen outline projected onto the glow plane from the eye
  var SPREAD_COPIES = 8;             // nested copies of the picture around the screen
  var SPREAD_BAND = 0.12;            // outer share of the picture each ring shows
  var BLUR = 'blur(8px)';            // softens the seams between rings and the corner creases
  var REFRESH_MS = 50;               // thumbnail refresh interval
  var SMOOTH_TAU_MS = 150;           // smoothing time constant: 63% of a change after 150 ms
  var VIBRANCE = 1.6;                // saturation up to x2.6 for grey-ish colours, x1 for vivid ones
  var TARGET = 0.9;                  // brightest channel is lifted toward this level...
  var MAX_GAIN = 2;                  // ...by at most this much, so dim neon glows but white is not boosted
  var INTENSITY = 0.85;              // overall glow level, so bright scenes are not a white wall
  var DARK_FLOOR = 0.03;             // glow darker than this is held at this neutral level
  var FADE_START = 0;                // share of the way to the plane's border kept at full glow
  var FADE_CURVE = 0.6;              // below 1 falls off sooner: about half brightness 30% of the way out
  var PROBE_W = 64, PROBE_H = 36;    // black bar probe
  var BAR_CHECK_MS = 1000;           // black bar check interval
  var BAR_READ_DELAY_MS = 40;        // probe drawn in one frame, read back about 3 frames later
  var BAR_THRESHOLD = 0.1;           // a row or column whose brightest pixel is below 10% is bar
  var BAR_CONFIRM = 3;               // checks in a row that must agree before the crop changes
  var BAR_MAX_CROP = 0.4;            // more than this per axis is a dark scene, not bars
  var BAR_MARGIN = 1;                // probe rows past a bar also dropped: they blend bar and picture

  var SPREAD_RATIO = 1 / (1 - SPREAD_BAND);

  // Black bars in an RGBA pixel array: the number of rows (top, bottom) and columns (left,
  // right) whose brightest pixel is under threshold (0..1 of full scale). An axis where the dark
  // run covers more than maxCrop of the picture (an all-dark frame included) cannot be told
  // apart from a dark scene and reports null for both its sides.
  function detectBars(px, w, h, threshold, maxCrop) {
    var limit = threshold * 255, rowMax = [], colMax = [], x, y;
    for (y = 0; y < h; y++) rowMax.push(0);
    for (x = 0; x < w; x++) colMax.push(0);
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var i = (y * w + x) * 4;
        var luma = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        if (luma > rowMax[y]) rowMax[y] = luma;
        if (luma > colMax[x]) colMax[x] = luma;
      }
    }
    function run(max, from, step) {
      var n = 0;
      for (var k = from; k >= 0 && k < max.length && max[k] < limit; k += step) n++;
      return n;
    }
    // An all-dark axis runs the full length from both ends, so it is always over the cap.
    function sides(max, cap) {
      var a = run(max, 0, 1), b = run(max, max.length - 1, -1);
      return a + b > cap ? [null, null] : [a, b];
    }
    var rows = sides(rowMax, maxCrop * h), cols = sides(colMax, maxCrop * w);
    return { top: rows[0], bottom: rows[1], left: cols[0], right: cols[1] };
  }

  // Bar counts in probe pixels -> crop fractions of the eye picture.
  function barCrop(bars) {
    function part(n, total) { return n ? (n + BAR_MARGIN) / total : 0; }
    return { top: part(bars.top, PROBE_H), bottom: part(bars.bottom, PROBE_H),
      left: part(bars.left, PROBE_W), right: part(bars.right, PROBE_W) };
  }

  // Feeds one probe's bars into the crop state g (bars, crop, candidate, agreed). An axis the
  // probe could not judge keeps its confirmed bars, and a probe that judged neither axis changes
  // nothing, so a fade to black or a night scene does not reset a letterbox crop.
  function acceptBars(g, bars) {
    if (bars.top === null && bars.left === null) return;
    var b = { top: bars.top, bottom: bars.bottom, left: bars.left, right: bars.right };
    if (b.top === null) { b.top = g.bars.top; b.bottom = g.bars.bottom; }
    if (b.left === null) { b.left = g.bars.left; b.right = g.bars.right; }
    var key = [b.top, b.bottom, b.left, b.right].join();
    if (key !== g.candidate) { g.candidate = key; g.agreed = 0; }
    if (++g.agreed >= BAR_CONFIRM) { g.bars = b; g.crop = barCrop(b); }
  }

  var xr = navigator.xr;
  if (!xr || typeof xr.requestSession !== 'function') return;

  function glslFloat(x) { return x.toFixed(4); }

  // Runs on the texel right after map_fragment; vUv spans the glow plane.
  var GRADE_GLSL = [
    'vec3 glowC = diffuseColor.rgb;',
    'float glowHi = max(max(glowC.r, glowC.g), glowC.b);',
    'float glowLo = min(min(glowC.r, glowC.g), glowC.b);',
    'float glowSat = (glowHi - glowLo) / max(glowHi, 0.0001);',
    // Vibrance: scale HSV saturation by 1 + V(1 - s), keeping hue and value.
    'glowC = glowHi - (glowHi - glowC) * (1.0 + ' + glslFloat(VIBRANCE) + ' * (1.0 - glowSat));',
    'glowC = max(glowC, 0.0);',
    'glowC *= min(' + glslFloat(MAX_GAIN) + ', ' + glslFloat(TARGET) + ' / max(glowHi, 0.0001));',
    'float glowFloor = ' + glslFloat(DARK_FLOOR) + ';',
    'glowC = mix(vec3(glowFloor), glowC, smoothstep(glowFloor, 2.0 * glowFloor, glowHi));',
    // Distance outside the screen rectangle (glowInner per axis): 0 anywhere on its outline,
    // corners included, 1 at the middle of the plane's border, rounded toward the plane corners.
    'vec2 glowQ = max(abs(vUv - 0.5) * 2.0 - vec2(glowInner), 0.0) / max(1.0 - glowInner, 0.0001);',
    'float glowT = clamp(length(glowQ), 0.0, 1.0);',
    'float glowX = clamp((glowT - ' + glslFloat(FADE_START) + ') / ' + glslFloat(1 - FADE_START) +
      ', 0.00001, 1.0);',
    'float glowFade = 1.0 - smoothstep(0.0, 1.0, pow(glowX, ' + glslFloat(FADE_CURVE) + '));',
    'diffuseColor = vec4(glowC * (' + glslFloat(INTENSITY) + ' * glowFade), 1.0);'
  ].join('\\n');

  // meshbasic has no dithering chunk in r108, so the noise goes after its last chunk.
  var DITHER_GLSL = 'gl_FragColor.rgb += (rand(gl_FragCoord.xy) - 0.5) * (2.0 / 255.0);';

  function patch(source, anchor, before, after) {
    if (source.indexOf(anchor) < 0) console.warn('vr-ambient: shader chunk missing:', anchor);
    return source.replace(anchor, [before, anchor, after].join('\\n'));
  }

  function eyeRect(video) {
    var el = document.querySelector('deo-video');
    var format = (el && el.getAttribute('format')) || 'LR';
    var w = video.videoWidth, h = video.videoHeight;
    if (format === 'LR') return [0, 0, w / 2, h];
    if (format === 'TB') return [0, 0, w, h / 2];
    return [0, 0, w, h];
  }

  function cropRect(r, c) {
    return [r[0] + r[2] * c.left, r[1] + r[3] * c.top,
      r[2] * (1 - c.left - c.right), r[3] * (1 - c.top - c.bottom)];
  }

  function canvas2d(w, h, options) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c.getContext('2d', options);
  }

  function build(surface) {
    var screen = surface.leftFlatMesh;
    var map = screen && screen.material && screen.material.map;
    if (!map || !map.image) return null;
    var opaque = { alpha: false };
    var glow = canvas2d(GLOW_W, GLOW_H, opaque);
    glow.globalCompositeOperation = 'copy';
    var Texture = Object.getPrototypeOf(map.constructor.prototype).constructor;
    var texture = new Texture(glow.canvas);
    texture.generateMipmaps = false;
    texture.minFilter = texture.magFilter = map.magFilter;
    texture.wrapS = texture.wrapT = map.wrapS;
    var inner = { value: 0 };
    var material = new screen.material.constructor({ map: texture });
    material.onBeforeCompile = function (shader) {
      shader.uniforms.glowInner = inner;
      var fs = patch(shader.fragmentShader, 'void main() {', 'uniform float glowInner;', '');
      fs = patch(fs, '#include <map_fragment>', '', GRADE_GLSL);
      shader.fragmentShader = patch(fs, '#include <fog_fragment>', '', DITHER_GLSL);
    };
    var size = screen.geometry.parameters;
    var geometry = new screen.geometry.constructor(size.width * SIZE, size.height * SIZE, 1, 1);
    geometry.translate(0, 0, -500 - BEHIND);
    var mesh = new screen.constructor(geometry, material);
    mesh.layers.set(1);
    mesh.layers.enable(2);
    mesh.visible = false;
    screen.add(mesh);
    return { surface: surface, mesh: mesh, video: map.image, texture: texture, inner: inner,
      src: canvas2d(SRC_W, SRC_H, opaque), spread: canvas2d(GLOW_W, GLOW_H, opaque), glow: glow,
      probe: canvas2d(PROBE_W, PROBE_H, opaque),
      read: canvas2d(PROBE_W, PROBE_H, { willReadFrequently: true }),
      bars: { top: 0, bottom: 0, left: 0, right: 0 }, crop: { top: 0, bottom: 0, left: 0, right: 0 },
      candidate: '', agreed: 0, lastRefresh: -Infinity, lastProbe: -Infinity, probeDrawn: null };
  }

  // Border pixels of the rectangle stretched out to the canvas border, corners included.
  function stretchEdges(ctx, src, x0, y0, w, h) {
    var x1 = x0 + w, y1 = y0 + h, R = SRC_W - 1, B = SRC_H - 1;
    ctx.drawImage(src, 0, 0, 1, SRC_H, 0, y0, x0, h);
    ctx.drawImage(src, R, 0, 1, SRC_H, x1, y0, GLOW_W - x1, h);
    ctx.drawImage(src, 0, 0, SRC_W, 1, x0, 0, w, y0);
    ctx.drawImage(src, 0, B, SRC_W, 1, x0, y1, w, GLOW_H - y1);
    ctx.drawImage(src, 0, 0, 1, 1, 0, 0, x0, y0);
    ctx.drawImage(src, R, 0, 1, 1, x1, 0, GLOW_W - x1, y0);
    ctx.drawImage(src, 0, B, 1, 1, 0, y1, x0, GLOW_H - y1);
    ctx.drawImage(src, R, B, 1, 1, x1, y1, GLOW_W - x1, GLOW_H - y1);
  }

  // Nested copies centred on the screen, largest first: each ring shows the picture's outer
  // SPREAD_BAND, and the edge stretch covers the rest of the plane.
  function drawSpread(ctx, src, scale) {
    var w = GLOW_W * scale * EDGE / SIZE, h = GLOW_H * scale * EDGE / SIZE;
    var cx = GLOW_W / 2, cy = GLOW_H / 2, f = Math.pow(SPREAD_RATIO, SPREAD_COPIES - 1);
    ctx.imageSmoothingEnabled = false;
    stretchEdges(ctx, src, cx - w * f / 2, cy - h * f / 2, w * f, h * f);
    ctx.imageSmoothingEnabled = true;
    for (var i = 0; i < SPREAD_COPIES; i++, f /= SPREAD_RATIO) {
      ctx.drawImage(src, cx - w * f / 2, cy - h * f / 2, w * f, h * f);
    }
  }

  function refresh(g, scale, now) {
    var video = g.video;
    if (video.readyState < 2 || !video.videoWidth) return;
    var r = cropRect(eyeRect(video), g.crop);
    g.src.imageSmoothingQuality = 'high';
    g.src.globalAlpha = 1 - Math.exp(-(now - g.lastRefresh) / SMOOTH_TAU_MS);
    g.src.drawImage(video, r[0], r[1], r[2], r[3], 0, 0, SRC_W, SRC_H);
    g.lastRefresh = now;
    drawSpread(g.spread, g.src.canvas, scale);
    g.glow.filter = BLUR;
    g.glow.drawImage(g.spread.canvas, 0, 0);
    g.glow.filter = 'none';
    g.texture.needsUpdate = true;
  }

  // Bar probe, step 1, in an XR frame: draw the eye picture into the GPU probe canvas. Nothing
  // is read back here; the canvas is flushed to the GPU when the frame's task ends.
  function drawProbe(g, now) {
    g.lastProbe = now;
    var video = g.video;
    if (!g.read || video.readyState < 2 || !video.videoWidth) return false;
    var r = eyeRect(video);
    g.probe.drawImage(video, r[0], r[1], r[2], r[3], 0, 0, PROBE_W, PROBE_H);
    g.probeDrawn = now;
    return true;
  }

  // Step 2, from a timer outside the XR frame, a few frames later so the probe's GPU work has
  // run: copy its 64x36 pixels to the CPU-side canvas and read them. The synchronous readback
  // then blocks only between frames, never in front of the player's rendering.
  function readProbe(g) {
    if (!g.read) return;
    g.read.drawImage(g.probe.canvas, 0, 0);
    var px;
    try { px = g.read.getImageData(0, 0, PROBE_W, PROBE_H).data; } catch (e) { g.read = null; return; }
    acceptBars(g, detectBars(px, PROBE_W, PROBE_H, BAR_THRESHOLD, BAR_MAX_CROP));
  }

  var glow = null;
  var originalRequestSession = xr.requestSession.bind(xr);
  xr.requestSession = function () {
    return originalRequestSession.apply(null, arguments).then(function (session) {
      var ended = false;
      session.addEventListener('end', function () { ended = true; if (glow) glow.mesh.visible = false; });
      function tick(time) {
        if (ended) return;
        var now = time || performance.now();
        var surface = window.__deoSurface;
        if (surface && (!glow || glow.surface !== surface)) glow = build(surface);
        if (glow) {
          var scale = glow.mesh.parent.scale.x;
          glow.mesh.scale.set(1 / scale, 1 / glow.mesh.parent.scale.y, 1);
          glow.mesh.visible = true;
          glow.inner.value = scale * EDGE / SIZE;
          // The frame that draws the probe skips the refresh, so no frame draws the video twice.
          var probing = false;
          if (glow.probeDrawn !== null && now - glow.probeDrawn >= BAR_READ_DELAY_MS) {
            var g = glow;
            g.probeDrawn = null;
            setTimeout(function () { readProbe(g); }, 0);
          } else if (now - glow.lastProbe >= BAR_CHECK_MS) {
            probing = drawProbe(glow, now);
          }
          if (!probing && now - glow.lastRefresh >= REFRESH_MS) refresh(glow, scale, now);
        }
        session.requestAnimationFrame(tick);
      }
      session.requestAnimationFrame(tick);
      return session;
    });
  };
})();
`;
