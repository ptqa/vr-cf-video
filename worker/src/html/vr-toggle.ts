/**
 * In-VR controls for flat 3D in the DeoVR web player.
 *
 * 1. Projection switch. The bundled <deo-video> handles a "cinema:toggle-flat-vr" message (flat screen
 *    <-> 180-degree dome), but its VR menu has no button that sends it. We wrap
 *    navigator.xr.requestSession, poll the controllers each XR frame and post the toggle when
 *    either thumbstick is clicked. The player instance is window.__boot (set by the bundle).
 *
 * 2. Zoom for the flat screen. The player's zoom setting (cameraParams.zoom, -1..1, positive =
 *    farther) only moves the 180-degree dome. In VR the flat screen is a fixed plane 900 units
 *    tall at 500 units (about 84 degrees tall), so we scale its width and height from the same
 *    zoom value. The video surface object is internal; we catch it when it first assigns
 *    `leftFlatMesh` (a prototype setter that removes itself from the instance's view).
 *
 * Must load before the bundle, i.e. as an inline script ahead of bundle.js.
 */
export const VR_TOGGLE_JS = `
(function () {
  var xr = navigator.xr;
  if (!xr || typeof xr.requestSession !== 'function') return;
  var THUMBSTICK_PRESS = 3; // xr-standard gamepad mapping
  var FLAT_BASE_SCALE = 0.7; // default flat screen: about 64 degrees tall instead of 84
  var FLAT_ZOOM_RANGE = 1.5; // zoom -1..1 -> 2^1.5 larger .. 2^1.5 smaller

  Object.defineProperty(Object.prototype, 'leftFlatMesh', {
    configurable: true,
    get: function () { return undefined; },
    set: function (mesh) {
      Object.defineProperty(this, 'leftFlatMesh', { value: mesh, writable: true, configurable: true, enumerable: true });
      window.__deoSurface = this;
    }
  });

  function scaleFlatScreen(factor) {
    var surface = window.__deoSurface;
    if (!surface || !surface.leftFlatMesh || !surface.rightFlatMesh) return;
    surface.leftFlatMesh.scale.set(factor, factor, 1);
    surface.rightFlatMesh.scale.set(factor, factor, 1);
  }

  var originalRequestSession = xr.requestSession.bind(xr);
  xr.requestSession = function () {
    return originalRequestSession.apply(null, arguments).then(function (session) {
      var wasPressed = new Map();
      var ended = false;
      session.addEventListener('end', function () { ended = true; scaleFlatScreen(1); });
      function poll() {
        if (ended) return;
        session.inputSources.forEach(function (source) {
          var buttons = source.gamepad ? source.gamepad.buttons : [];
          var pressed = !!(buttons[THUMBSTICK_PRESS] && buttons[THUMBSTICK_PRESS].pressed);
          var player = window.__boot && window.__boot.app;
          if (pressed && !wasPressed.get(source) && player) player.post('cinema:toggle-flat-vr');
          wasPressed.set(source, pressed);
        });
        var surface = window.__deoSurface;
        var zoom = (surface && surface.cameraParams && surface.cameraParams.zoom) || 0;
        scaleFlatScreen(FLAT_BASE_SCALE * Math.pow(2, -zoom * FLAT_ZOOM_RANGE));
        session.requestAnimationFrame(poll);
      }
      session.requestAnimationFrame(poll);
      return session;
    });
  };
})();
`;
