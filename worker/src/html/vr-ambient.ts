/**
 * Ambilight-style glow around the flat 3D screen in VR. Instead of a black void, a large plane
 * behind the screen is lit with the colours of the picture's edges: each edge is stretched
 * outward (left edge to the left, top edge up), blurred, made more saturated and faded with
 * distance from the screen.
 *
 * The plane is a child of the left flat mesh, so it shows only while the flat screen does. It is
 * on both eye layers (the glow has no stereo) and sits a little behind the screen. Its size stays
 * fixed while the screen zooms. A few times a second the picture is copied into a tiny canvas,
 * blended with the previous copy so colours change smoothly, then drawn into the glow canvas.
 *
 * Needs window.__deoSurface (set by VR_TOGGLE_JS) and must load before the bundle.
 */
export const VR_AMBIENT_JS = `
(function () {
  var xr = navigator.xr;
  if (!xr || typeof xr.requestSession !== 'function') return;
  var SRC_W = 32, SRC_H = 18;       // tiny copy of the picture the colours come from
  var GLOW_W = 128, GLOW_H = 72;    // glow texture
  var SIZE = 3;                     // glow plane size relative to the unzoomed screen
  var BEHIND = 40;                  // units behind the screen, which is 500 units away
  var LOOK = 'blur(5px) saturate(2.6) brightness(1.7) contrast(1.1)';
  var EVERY_N_FRAMES = 4;           // refresh rate of the glow (about 18 Hz at 72 fps)
  var BLEND = 0.4;                  // weight of each new copy against the previous one

  function eyeRect(video) {
    var el = document.querySelector('deo-video');
    var format = (el && el.getAttribute('format')) || 'LR';
    var w = video.videoWidth, h = video.videoHeight;
    if (format === 'LR') return [0, 0, w / 2, h];
    if (format === 'TB') return [0, 0, w, h / 2];
    return [0, 0, w, h];
  }

  function canvas2d(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c.getContext('2d');
  }

  function build(surface) {
    var screen = surface.leftFlatMesh;
    var map = screen && screen.material && screen.material.map;
    if (!map || !map.image) return null;
    var glow = canvas2d(GLOW_W, GLOW_H);
    var Texture = Object.getPrototypeOf(map.constructor.prototype).constructor;
    var texture = new Texture(glow.canvas);
    texture.generateMipmaps = false;
    texture.minFilter = texture.magFilter = map.magFilter;
    texture.wrapS = texture.wrapT = map.wrapS;
    var material = new screen.material.constructor({ map: texture });
    var size = screen.geometry.parameters;
    var geometry = new screen.geometry.constructor(size.width * SIZE, size.height * SIZE, 1, 1);
    geometry.translate(0, 0, -500 - BEHIND);
    var mesh = new screen.constructor(geometry, material);
    mesh.layers.set(1);
    mesh.layers.enable(2);
    mesh.visible = false;
    screen.add(mesh);
    return { surface: surface, mesh: mesh, video: map.image, texture: texture,
      src: canvas2d(SRC_W, SRC_H), edges: canvas2d(GLOW_W, GLOW_H), glow: glow };
  }

  // Screen picture in the middle, each edge row/column stretched out to the canvas border.
  function drawEdges(ctx, src, scale) {
    var w = GLOW_W * scale / SIZE, h = GLOW_H * scale / SIZE;
    var x0 = (GLOW_W - w) / 2, y0 = (GLOW_H - h) / 2, x1 = x0 + w, y1 = y0 + h;
    var R = SRC_W - 1, B = SRC_H - 1;
    ctx.drawImage(src, 0, 0, SRC_W, SRC_H, x0, y0, w, h);
    ctx.drawImage(src, 0, 0, 1, SRC_H, 0, y0, x0, h);
    ctx.drawImage(src, R, 0, 1, SRC_H, x1, y0, GLOW_W - x1, h);
    ctx.drawImage(src, 0, 0, SRC_W, 1, x0, 0, w, y0);
    ctx.drawImage(src, 0, B, SRC_W, 1, x0, y1, w, GLOW_H - y1);
    ctx.drawImage(src, 0, 0, 1, 1, 0, 0, x0, y0);
    ctx.drawImage(src, R, 0, 1, 1, x1, 0, GLOW_W - x1, y0);
    ctx.drawImage(src, 0, B, 1, 1, 0, y1, x0, GLOW_H - y1);
    ctx.drawImage(src, R, B, 1, 1, x1, y1, GLOW_W - x1, GLOW_H - y1);
    return { x: GLOW_W / 2, y: GLOW_H / 2, r: w / 2 };
  }

  function refresh(g, scale) {
    var video = g.video;
    if (video.readyState < 2 || !video.videoWidth) return;
    var r = eyeRect(video);
    g.src.imageSmoothingQuality = 'high';
    g.src.globalAlpha = BLEND;
    g.src.drawImage(video, r[0], r[1], r[2], r[3], 0, 0, SRC_W, SRC_H);
    var e = g.edges;
    e.imageSmoothingEnabled = false;
    var c = drawEdges(e, g.src.canvas, scale);
    var out = g.glow;
    out.globalCompositeOperation = 'copy';
    out.filter = LOOK;
    out.drawImage(e.canvas, 0, 0);
    out.filter = 'none';
    // Bright next to the screen, darkening to black toward the plane's border. The fade is
    // painted in (not alpha) so the glow is opaque and looks the same in any compositor.
    out.globalCompositeOperation = 'source-over';
    out.save();
    out.translate(c.x, c.y);
    out.scale(1, GLOW_H / GLOW_W);
    var fade = out.createRadialGradient(0, 0, c.r, 0, 0, GLOW_W / 2);
    fade.addColorStop(0, 'rgba(0,0,0,0)');
    fade.addColorStop(0.55, 'rgba(0,0,0,0.35)');
    fade.addColorStop(1, 'rgba(0,0,0,1)');
    out.fillStyle = fade;
    out.fillRect(-GLOW_W / 2, -GLOW_W / 2, GLOW_W, GLOW_W);
    out.restore();
    g.texture.needsUpdate = true;
  }

  var glow = null;
  var originalRequestSession = xr.requestSession.bind(xr);
  xr.requestSession = function () {
    return originalRequestSession.apply(null, arguments).then(function (session) {
      var ended = false, frame = 0;
      session.addEventListener('end', function () { ended = true; if (glow) glow.mesh.visible = false; });
      function tick() {
        if (ended) return;
        var surface = window.__deoSurface;
        if (surface && (!glow || glow.surface !== surface)) glow = build(surface);
        if (glow) {
          var scale = glow.mesh.parent.scale.x;
          glow.mesh.scale.set(1 / scale, 1 / glow.mesh.parent.scale.y, 1);
          glow.mesh.visible = true;
          if (frame++ % EVERY_N_FRAMES === 0) refresh(glow, scale);
        }
        session.requestAnimationFrame(tick);
      }
      session.requestAnimationFrame(tick);
      return session;
    });
  };
})();
`;
