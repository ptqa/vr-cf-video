/**
 * In-VR projection switch for the DeoVR web player.
 *
 * The bundled <deo-video> handles a "toggle-flat-vr" message (flat screen <-> 180-degree dome),
 * but its VR menu has no button that sends it. This script wraps navigator.xr.requestSession,
 * polls the controllers each XR frame and posts the toggle when either thumbstick is clicked.
 * The player instance is reachable at window.__boot (set by the bundle once it starts).
 *
 * Must load before the bundle asks for an XR session, i.e. before the user taps "Enter VR".
 */
export const VR_TOGGLE_JS = `
(function () {
  var xr = navigator.xr;
  if (!xr || typeof xr.requestSession !== 'function') return;
  var THUMBSTICK_PRESS = 3; // xr-standard gamepad mapping
  var originalRequestSession = xr.requestSession.bind(xr);
  xr.requestSession = function () {
    return originalRequestSession.apply(null, arguments).then(function (session) {
      var wasPressed = new Map();
      function poll() {
        session.inputSources.forEach(function (source) {
          var buttons = source.gamepad ? source.gamepad.buttons : [];
          var pressed = !!(buttons[THUMBSTICK_PRESS] && buttons[THUMBSTICK_PRESS].pressed);
          var player = window.__boot && window.__boot.app;
          if (pressed && !wasPressed.get(source) && player) player.post('toggle-flat-vr');
          wasPressed.set(source, pressed);
        });
        session.requestAnimationFrame(poll);
      }
      session.requestAnimationFrame(poll);
      return session;
    });
  };
})();
`;
