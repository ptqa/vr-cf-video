/**
 * Ambient glow around the flat 3D screen in VR, like a TV's ambient light: instead of a black
 * void, a large plane behind the screen shows a blurred, dimmed copy of the picture that fades
 * out toward the edges.
 *
 * The plane is a child of the left flat mesh, so it shows only while the flat screen does. It is
 * on both eye layers (the glow has no stereo) and sits a little behind the screen. Its size stays
 * fixed while the screen zooms. The picture is copied into a small canvas a few times a second,
 * blended with the previous copy so it changes smoothly, then masked with an elliptical fade.
 *
 * Needs window.__deoSurface (set by VR_TOGGLE_JS) and must load before the bundle.
 */
export const VR_AMBIENT_JS = `
(function () {
  var xr = navigator.xr;
  if (!xr || typeof xr.requestSession !== 'function') return;
  var CANVAS_W = 64, CANVAS_H = 32;
  var SIZE = 2.4;          // plane size relative to the unzoomed screen
  var BEHIND = 40;         // units behind the screen, which is 500 units away
  var OPACITY = 0.6;       // glow brightness over the black background
  var EVERY_N_FRAMES = 4;  // refresh rate of the glow (about 18 Hz at 72 fps)
  var BLEND = 0.35;        // weight of each new copy against the previous one

  function eyeRect(video) {
    var el = document.querySelector('deo-video');
    var format = (el && el.getAttribute('format')) || 'LR';
    var w = video.videoWidth, h = video.videoHeight;
    if (format === 'LR') return [0, 0, w / 2, h];
    if (format === 'TB') return [0, 0, w, h / 2];
    return [0, 0, w, h];
  }

  function build(surface) {
    var screen = surface.leftFlatMesh;
    var map = screen && screen.material && screen.material.map;
    if (!map || !map.image) return null;
    var accum = document.createElement('canvas');
    var canvas = document.createElement('canvas');
    accum.width = canvas.width = CANVAS_W;
    accum.height = canvas.height = CANVAS_H;
    var Texture = Object.getPrototypeOf(map.constructor.prototype).constructor;
    var texture = new Texture(canvas);
    texture.generateMipmaps = false;
    texture.minFilter = texture.magFilter = map.magFilter;
    texture.wrapS = texture.wrapT = map.wrapS;
    var material = new screen.material.constructor({ map: texture, transparent: true, depthWrite: false, opacity: OPACITY });
    var size = screen.geometry.parameters;
    var geometry = new screen.geometry.constructor(size.width * SIZE, size.height * SIZE, 1, 1);
    geometry.translate(0, 0, -500 - BEHIND);
    var mesh = new screen.constructor(geometry, material);
    mesh.layers.set(1);
    mesh.layers.enable(2);
    mesh.visible = false;
    screen.add(mesh);
    var ctx = canvas.getContext('2d');
    var fade = ctx.createRadialGradient(CANVAS_W / 2, CANVAS_W / 2, 0, CANVAS_W / 2, CANVAS_W / 2, CANVAS_W / 2);
    fade.addColorStop(0, 'rgba(0,0,0,1)');
    fade.addColorStop(0.45, 'rgba(0,0,0,1)');
    fade.addColorStop(1, 'rgba(0,0,0,0)');
    return { surface: surface, mesh: mesh, video: map.image, texture: texture, accum: accum.getContext('2d'), ctx: ctx, fade: fade };
  }

  function refresh(glow) {
    var video = glow.video;
    if (video.readyState < 2 || !video.videoWidth) return;
    var r = eyeRect(video), a = glow.accum;
    a.imageSmoothingQuality = 'high';
    a.filter = 'blur(2px)';
    a.globalAlpha = BLEND;
    a.drawImage(video, r[0], r[1], r[2], r[3], 0, 0, CANVAS_W, CANVAS_H);
    var c = glow.ctx;
    c.globalCompositeOperation = 'copy';
    c.drawImage(a.canvas, 0, 0);
    c.globalCompositeOperation = 'destination-in';
    c.save();
    c.scale(1, CANVAS_H / CANVAS_W); // stretch the circle into an ellipse that fits the canvas
    c.fillStyle = glow.fade;
    c.fillRect(0, 0, CANVAS_W, CANVAS_W);
    c.restore();
    glow.texture.needsUpdate = true;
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
          var parent = glow.mesh.parent.scale;
          glow.mesh.scale.set(1 / parent.x, 1 / parent.y, 1);
          glow.mesh.visible = true;
          if (frame++ % EVERY_N_FRAMES === 0) refresh(glow);
        }
        session.requestAnimationFrame(tick);
      }
      session.requestAnimationFrame(tick);
      return session;
    });
  };
})();
`;
