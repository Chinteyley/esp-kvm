// Runs before the control page on the website (docs/app/), where there is no board.
// It answers the page's requests and passes its key presses to the computer on the landing page.
(() => {
  let host = null;
  try { host = parent === window ? null : parent.espDemo; } catch (_) { /* another site has framed this page */ }
  if (!host) { location.replace('../'); return; }
  const page = parent.document.documentElement;

  // Nothing typed into the demo may stay in the visitor's browser
  const memory = (start) => {
    const kept = new Map(Object.entries(start));
    return {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => { kept.set(key, String(value)); },
      removeItem: (key) => { kept.delete(key); },
    };
  };
  const themeOf = () => (page.dataset.theme === 'light' ? 'light' : 'dark');
  Object.defineProperty(window, 'localStorage', { value: memory({ kvm_os: 'win', kvm_scene: host.screen, kvm_theme: themeOf() }) });
  Object.defineProperty(window, 'sessionStorage', { value: memory({ kvm_captive_dismissed: '1' }) });
  new MutationObserver(() => window.setTheme(themeOf())).observe(page, { attributeFilter: ['data-theme'] });

  const status = {
    ver: '__VERSION__', usb: true, usbSuspended: false, usbMountMs: 60000, caps: false, num: false,
    jiggle: false, jiggleSec: 30, jiggleCnt: 0, apSsid: 'ESP-KVM', apDefault: false, apIp: '192.168.4.1',
    staSsid: '', staIp: '', rssi: 0, clients: 1, heap: 210000,
  };
  const NO_BOARD = 'This is a demo, so there is no board to change.';
  const typed = (text) => [...text].filter((ch) => ch < '\x80').map((ch) => 'KC ' + ch.charCodeAt(0).toString(16)).join('\n');

  // Like the board, these two answer once everything in the request has been typed
  const answers = {
    '/api/status': () => JSON.stringify(status),
    '/api/ev': async (body) => { await host.send(body); return 'OK'; },
    '/api/type': async (body) => { await host.send(typed(body)); return 'OK'; },
    '/api/jiggle': (body) => {
      if (body.has('enabled')) status.jiggle = body.get('enabled') === '1';
      if (body.has('interval')) status.jiggleSec = Number(body.get('interval'));
      return 'OK';
    },
  };
  window.fetch = async (path, { body } = {}) => {
    const answer = answers[String(path).split('?')[0]];
    return answer ? new Response(await answer(body)) : new Response(NO_BOARD, { status: 403 });
  };
  window.WebSocket = undefined;  // the page then sends everything through fetch
  // Only the firmware update uses this
  window.XMLHttpRequest = class {
    upload = {};
    status = 403;
    responseText = NO_BOARD;
    open() {}
    send() { setTimeout(() => this.onload(), 300); }
  };
})();
