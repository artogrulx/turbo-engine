/* Open Meadow — engine/hidpad.js
 * The extras of PlayStation controllers, through WebHID (Chrome, Edge, Opera; not Firefox or Safari):
 *   PS5 DualSense / DualSense Edge   light bar colour, player lights, rumble, adaptive triggers
 *   PS4 DualShock 4                  light bar colour, rumble
 *   both                             the touchpad (a pointer for the menus and the inventory — engine/gamepad.js)
 * Buttons and sticks still come through the Gamepad API (engine/gamepad.js); browsers do not report the touchpad there,
 * so it is read here from the controller's own input reports.
 *
 * The browser asks once ("Open Meadow wants to connect to a HID device"): Settings → "Connect PlayStation controller".
 * After that the game reconnects by itself whenever the controller is plugged in or paired. On Linux the browser needs
 * read/write access to the controller's /dev/hidraw node (a udev rule with TAG+="uaccess" for vendor 054c).
 *
 * Xbox controllers have no light bar; their rumble (and trigger rumble, on Windows) goes through the Gamepad API.
 *
 * Output report layouts follow the Linux kernel's hid-playstation driver; trigger effect encodings follow the
 * DualSense "TriggerEffectGenerator" notes (Nielk1). */
(function () {
  'use strict';
  const OM = window.OM;
  const SONY = 0x054c;
  const PRODUCTS = { 0x0ce6: 'ds5', 0x0df2: 'ds5', 0x05c4: 'ds4', 0x09cc: 'ds4', 0x0ba0: 'ds4' };
  const FILTERS = Object.keys(PRODUCTS).map((p) => ({ vendorId: SONY, productId: Number(p) }));

  // ------------------------------------------------------------ CRC-32 (Bluetooth reports end with one)
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes, seed) {
    let c = 0xffffffff;
    if (seed !== undefined) c = CRC_TABLE[(c ^ seed) & 0xff] ^ (c >>> 8);
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // ------------------------------------------------------------ adaptive trigger effects (11 bytes each)
  const Trigger = {
    off() { const e = new Uint8Array(11); e[0] = 0x05; return e; },
    /** Resistance from `position` (0–9) to the end, `strength` 1–8. */
    feedback(position, strength) {
      const e = new Uint8Array(11); let zones = 0, force = 0;
      const f = (Math.max(1, Math.min(8, strength)) - 1) & 7;
      for (let i = Math.max(0, Math.min(9, position)); i < 10; i++) { force |= f << (3 * i); zones |= 1 << i; }
      e[0] = 0x21; e[1] = zones & 0xff; e[2] = zones >> 8;
      e[3] = force & 0xff; e[4] = (force >>> 8) & 0xff; e[5] = (force >>> 16) & 0xff; e[6] = (force >>> 24) & 0xff;
      return e;
    },
    /** A trigger-pull "click": resistance between start (2–7) and end (start+1 – 8), then it gives. */
    weapon(start, end, strength) {
      const e = new Uint8Array(11);
      start = Math.max(2, Math.min(7, start)); end = Math.max(start + 1, Math.min(8, end));
      const zones = (1 << start) | (1 << end);
      e[0] = 0x25; e[1] = zones & 0xff; e[2] = zones >> 8; e[3] = (Math.max(1, Math.min(8, strength)) - 1) & 7;
      return e;
    },
    /** Buzzing from `position` (0–9), `amplitude` 1–8, `frequency` in Hz (1–255). */
    vibration(position, amplitude, frequency) {
      const e = new Uint8Array(11); let zones = 0, amp = 0;
      const a = (Math.max(1, Math.min(8, amplitude)) - 1) & 7;
      for (let i = Math.max(0, Math.min(9, position)); i < 10; i++) { amp |= a << (3 * i); zones |= 1 << i; }
      e[0] = 0x26; e[1] = zones & 0xff; e[2] = zones >> 8;
      e[3] = amp & 0xff; e[4] = (amp >>> 8) & 0xff; e[5] = (amp >>> 16) & 0xff; e[6] = (amp >>> 24) & 0xff;
      e[9] = Math.max(1, Math.min(255, frequency | 0));
      return e;
    }
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  const HidPad = {
    supported: !!(navigator.hid && navigator.hid.requestDevice),
    device: null, kind: '', bt: false, vibrationV2: true, seq: 0, sentSetup: false,
    onChange: null,
    // what the controller should show; update() sends it when it changes
    want: { r: 0, g: 0, b: 0, players: 0x04, strong: 0, weak: 0, left: Trigger.off(), right: Trigger.off() },
    sent: null, rumbleUntil: 0, sending: false, lastSend: 0,
    // the touchpad, gathered between frames: movement of one finger, two-finger scrolling, taps and clicks
    tp: { active: false, id: -1, x: 0, y: 0, two: false, dx: 0, dy: 0, sdy: 0, start: 0, dist: 0, taps: 0, clicks: 0, click: false, clickedHere: false, wasTwo: false, seen: 0 },

    /** Reconnects a controller the browser already allowed, and follows plugging in / out. */
    setup(onChange) {
      this.onChange = onChange || null;
      if (!this.supported) return;
      navigator.hid.addEventListener('connect', (e) => { if (!this.device && PRODUCTS[e.device.productId] && e.device.vendorId === SONY) this.open(e.device); });
      navigator.hid.addEventListener('disconnect', (e) => { if (e.device === this.device) this.closed(); });
      navigator.hid.getDevices().then((list) => {
        const d = list.find((x) => x.vendorId === SONY && PRODUCTS[x.productId]);
        if (d && !this.device) this.open(d);
      }).catch(() => {});
      // leave the controller as we found it: no stiff triggers after the game closes
      window.addEventListener('pagehide', () => this.reset());
    },
    /** Shows the browser's device picker; must run inside a click. Resolves to a message for the player. */
    async connect() {
      if (!this.supported) return 'This browser cannot reach the controller directly — use Chrome, Edge or Opera.';
      let list;
      try { list = await navigator.hid.requestDevice({ filters: FILTERS }); } catch (e) { return 'The browser did not allow it (' + (e.message || e.name) + ').'; }
      if (!list || !list.length) return 'No controller was chosen.';
      const err = await this.open(list[0]);
      return err || this.name() + ' connected — light bar' + (this.kind === 'ds5' ? ', adaptive triggers' : '') + ' and rumble are on.';
    },
    async open(dev) {
      try {
        if (!dev.opened) await dev.open();
      } catch (e) {
        return 'Could not open the controller (' + (e.message || e.name) + '). On Linux the browser needs access to /dev/hidraw — see the README.';
      }
      this.device = dev; this.kind = PRODUCTS[dev.productId] || 'ds5'; this.seq = 0; this.sentSetup = false; this.sent = null;
      if (!dev.__omInput && dev.addEventListener) { dev.addEventListener('inputreport', (e) => { if (e.device === this.device || e.target === this.device) this.input(e.reportId, e.data); }); dev.__omInput = true; }
      const outs = [];
      for (const c of dev.collections || []) for (const r of c.outputReports || []) outs.push(r.reportId);
      this.bt = this.kind === 'ds5' ? outs.includes(0x31) && !outs.includes(0x02) : outs.includes(0x11) && !outs.includes(0x05);
      // Bluetooth controllers switch to full reports once the calibration report is read; the update version tells
      // which rumble mode the firmware wants (the same checks the Linux driver makes)
      try {
        if (this.kind === 'ds5') {
          if (this.bt) await dev.receiveFeatureReport(0x05);
          const v = await dev.receiveFeatureReport(0x20);
          const o = v.byteLength >= 64 && v.getUint8(0) === 0x20 ? 0 : -1;
          if (v.byteLength + o >= 46) this.vibrationV2 = v.getUint16(44 + o, true) >= 0x0224;
        } else if (this.bt) await dev.receiveFeatureReport(0x02);
      } catch (e) { /* older firmware or a refused read: keep the defaults */ }
      if (this.onChange) this.onChange(true);
      this.flush(true);
      return '';
    },
    closed() {
      this.device = null; this.kind = ''; this.sent = null;
      Object.assign(this.tp, { active: false, click: false, dx: 0, dy: 0, sdy: 0, taps: 0, clicks: 0 });
      if (this.onChange) this.onChange(false);
    },
    connected() { return !!this.device; },
    name() { return this.kind === 'ds4' ? 'PS4 controller' : this.kind === 'ds5' ? 'PS5 controller' : 'Controller'; },

    // ------------------------------------------------------------ what the game asks for
    light(r, g, b) { const w = this.want; w.r = r | 0; w.g = g | 0; w.b = b | 0; },
    players(bits) { this.want.players = bits & 0x1f; },
    triggers(left, right) { this.want.left = left || Trigger.off(); this.want.right = right || Trigger.off(); },
    rumble(strong, weak, ms) {
      const w = this.want;
      w.strong = Math.round(Math.max(0, Math.min(1, strong)) * 255); w.weak = Math.round(Math.max(0, Math.min(1, weak)) * 255);
      this.rumbleUntil = performance.now() + (ms || 160);
      this.flush(false);
    },
    /** Lights to the default blue, triggers loose, no rumble. */
    reset() {
      this.light(0, 0, 64); this.want.strong = this.want.weak = 0; this.triggers(null, null);
      this.flush(true);
    },
    /** Once a frame: stops a finished rumble and sends changes (at most ~30 times a second). */
    update() {
      if (!this.device) return;
      const w = this.want;
      if ((w.strong || w.weak) && performance.now() > this.rumbleUntil) { w.strong = w.weak = 0; }
      this.flush(false);
    },
    flush(force) {
      if (!this.device || !this.device.opened || this.sending) return;
      const w = this.want, s = this.sent, now = performance.now();
      if (!force && s && s.r === w.r && s.g === w.g && s.b === w.b && s.players === w.players && s.strong === w.strong && s.weak === w.weak
        && same(s.left, w.left) && same(s.right, w.right)) return;
      if (!force && now - this.lastSend < 33 && !(s && (s.strong !== w.strong || s.weak !== w.weak))) return;
      const rep = this.report(w);
      this.sending = true; this.lastSend = now;
      this.sent = { r: w.r, g: w.g, b: w.b, players: w.players, strong: w.strong, weak: w.weak, left: w.left.slice(), right: w.right.slice() };
      this.device.sendReport(rep.id, rep.data).catch(() => { this.sent = null; }).then(() => { this.sending = false; });
    },

    // ------------------------------------------------------------ the touchpad (input reports)
    /** Reads the touchpad from an input report. Offsets follow the Linux driver: the DualSense full report has the two
     *  touch points at byte 32 (one byte later over Bluetooth), the DualShock 4 at 34 (USB) / 36 (Bluetooth); the
     *  touchpad button is bit 1 of the third button byte. Each point: bit 7 of the first byte set = not touching,
     *  then a 12-bit x (0–1919) and a 12-bit y (0–1079 on a DualSense, 0–942 on a DualShock 4). */
    input(id, d) {
      let at, btn;
      if (this.kind === 'ds5') {
        const base = id === 0x01 && !this.bt ? 0 : id === 0x31 ? 1 : -1;
        if (base < 0) return;
        at = base + 32; btn = base + 9;
      } else if (id === 0x01 && !this.bt) { at = 34; btn = 6; }
      else if (id === 0x11) { at = 36; btn = 8; }
      else return;
      if (!d || d.byteLength < at + 8) return;
      const pt = (o) => {
        const c = d.getUint8(o), b2 = d.getUint8(o + 2);
        return { on: !(c & 0x80), id: c & 0x7f, x: d.getUint8(o + 1) | ((b2 & 0x0f) << 8), y: (b2 >> 4) | (d.getUint8(o + 3) << 4) };
      };
      const a = pt(at), b = pt(at + 4), t = this.tp, now = performance.now();
      t.seen = now;
      if (a.on) {
        if (t.active && t.id === a.id) {
          const mx = a.x - t.x, my = a.y - t.y;
          if (b.on) { t.sdy += my; t.wasTwo = true; } else { t.dx += mx; t.dy += my; }
          t.dist += Math.abs(mx) + Math.abs(my);
        } else { t.start = now; t.dist = 0; t.clickedHere = false; t.wasTwo = b.on; }
        t.x = a.x; t.y = a.y; t.id = a.id;
      } else if (t.active && now - t.start < 230 && t.dist < 45 && !t.clickedHere && !t.wasTwo) t.taps++;   // a quick tap
      t.active = a.on; t.two = b.on;
      const click = !!(d.getUint8(btn) & 0x02);
      if (click && !t.click) { t.clicks++; t.clickedHere = true; }
      t.click = click;
    },
    /** What the touchpad did since the last call (once a frame). */
    takeTouch() {
      const t = this.tp, out = { dx: t.dx, dy: t.dy, sdy: t.sdy, taps: t.taps, clicks: t.clicks, click: t.click, active: t.active, two: t.two };
      t.dx = t.dy = t.sdy = 0; t.taps = t.clicks = 0;
      return out;
    },

    // ------------------------------------------------------------ output reports
    /** { id, data } for sendReport (data without the report id). */
    report(w) { return this.kind === 'ds4' ? this.ds4(w) : this.ds5(w); },
    ds5(w) {
      const c = new Uint8Array(47);
      c[0] = 0x02 | 0x04 | 0x08 | (this.vibrationV2 ? 0 : 0x01);   // haptics select, right + left trigger, (old rumble)
      c[1] = 0x04 | 0x10;                                           // light bar, player lights
      c[2] = w.weak; c[3] = w.strong;                               // right (fast) and left (strong) motors
      c.set(w.right, 10); c.set(w.left, 21);
      c[38] = this.vibrationV2 ? 0x04 : 0;
      if (!this.sentSetup) { c[38] |= 0x02; c[41] = 0x02; this.sentSetup = true; }   // fade out the blue start-up glow once
      c[43] = (w.players & 0x1f) | 0x20;                            // player lights, switched instantly
      c[44] = w.r; c[45] = w.g; c[46] = w.b;
      if (!this.bt) return { id: 0x02, data: c };
      const buf = new Uint8Array(78);
      buf[0] = 0x31; buf[1] = (this.seq << 4) & 0xf0; buf[2] = 0x10;
      this.seq = (this.seq + 1) & 15;
      buf.set(c, 3);
      const crc = crc32(buf.subarray(0, 74), 0xa2);
      buf[74] = crc & 0xff; buf[75] = (crc >>> 8) & 0xff; buf[76] = (crc >>> 16) & 0xff; buf[77] = crc >>> 24;
      return { id: 0x31, data: buf.slice(1) };
    },
    ds4(w) {
      const c = new Uint8Array(10);
      c[0] = 0x01 | 0x02;                                           // motors, light bar
      c[3] = w.weak; c[4] = w.strong; c[5] = w.r; c[6] = w.g; c[7] = w.b;
      if (!this.bt) { const d = new Uint8Array(31); d.set(c, 0); return { id: 0x05, data: d }; }
      const buf = new Uint8Array(78);
      buf[0] = 0x11; buf[1] = 0xc0;                                 // HID control + CRC32
      buf.set(c, 3);
      const crc = crc32(buf.subarray(0, 74), 0xa2);
      buf[74] = crc & 0xff; buf[75] = (crc >>> 8) & 0xff; buf[76] = (crc >>> 16) & 0xff; buf[77] = crc >>> 24;
      return { id: 0x11, data: buf.slice(1) };
    }
  };

  HidPad.Trigger = Trigger;
  HidPad.crc32 = crc32;
  OM.HidPad = HidPad;
})();
