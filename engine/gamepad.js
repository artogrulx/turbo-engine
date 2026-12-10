/* Open Meadow — engine/gamepad.js
 * Game controllers: PlayStation 5 (DualSense), PlayStation 4 (DualShock 4) and Xbox controllers, plus anything else the
 * browser reports with the "standard" layout. Plug one in (USB or Bluetooth) and press a button: browsers only reveal a
 * controller after a button press.
 *
 *   In the game        left stick move (push it all the way, or click it, to sprint) · right stick look
 *                      R2 / RT mine and attack · L2 / LT use and place · ✕ / A jump (twice quickly: fly in creative)
 *                      ○ / B crouch (and leave a boat) · △ / Y inventory · □ / X pick the block you look at
 *                      L1 R1 / LB RB and D-pad ← → hotbar · D-pad ↑ chat · D-pad ↓ music · Options / Menu pause
 *   In menus           D-pad or left stick move between buttons · ✕ / A press · ○ / B back · ← → change sliders and lists
 *   In the inventory   left stick moves a pointer (the D-pad jumps between slots) · ✕ / A pick up or put down
 *                      □ / X take half or put one · △ / Y move the stack across · ○ / B close
 *   Touchpad (PS5/PS4, once connected in engine/hidpad.js) — in menus, the pause screen and the inventory: slide a
 *                      finger to move a pointer, click the pad (or tap it) to click, two fingers to scroll, hold the
 *                      click on a slider to drag it
 *
 * Works through the Gamepad API (navigator.getGamepads), polled once a frame from main.js. Button prompts follow the
 * controller in use (✕ ○ □ △ for PlayStation, A B X Y for Xbox and others). Pure input handling + a little DOM for the
 * menus; main.js supplies the game actions through setup(api). */
(function () {
  'use strict';
  const OM = window.OM;

  // "standard" button numbers (W3C Gamepad spec)
  const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16 };
  const DEAD = 0.18, MOVE_ON = 0.38, SPRINT_AT = 0.92, TRIGGER_ON = 0.45;

  const LABELS = {
    ps: { A: '✕', B: '○', X: '□', Y: '△', LB: 'L1', RB: 'R1', LT: 'L2', RT: 'R2', START: 'Options', BACK: 'Create', L3: 'L3', R3: 'R3', name: 'PlayStation' },
    xbox: { A: 'A', B: 'B', X: 'X', Y: 'Y', LB: 'LB', RB: 'RB', LT: 'LT', RT: 'RT', START: 'Menu', BACK: 'View', L3: 'LS', R3: 'RS', name: 'Xbox' }
  };
  /** 'ps5' | 'ps4' | 'xbox' | 'other', from the id the browser reports (USB vendor 054c is Sony, 045e is Microsoft). */
  function kindOf(id) {
    const s = String(id || '').toLowerCase();
    if (/dualsense|0ce6|0df2|ps5/.test(s)) return 'ps5';
    if (/054c|dualshock|playstation|ps4|ps3/.test(s)) return 'ps4';
    if (/xbox|xinput|045e|microsoft/.test(s)) return 'xbox';
    if (/wireless controller/.test(s)) return 'ps4';      // what a DualShock 4 calls itself in some browsers
    return 'other';
  }
  const family = (kind) => (kind === 'ps5' || kind === 'ps4' ? 'ps' : 'xbox');
  const kindName = (kind) => ({ ps5: 'PS5 controller', ps4: 'PS4 controller', xbox: 'Xbox controller' }[kind] || 'Controller');
  const dz = (v) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

  const Pad = {
    api: null, index: -1, kind: 'other', active: false,
    prev: [], held: {}, repeatT: 0, repeatDir: '', sprintLatch: false,
    cursor: { x: 0, y: 0, el: null }, hoverEl: null, focusEl: null, pointer: false, dragEl: null,
    move: { x: 0, y: 0 },          // left stick, for the game (main.js reads it in moveInput)
    jump: false, sneak: false, sprint: false,

    /** api: { state(), input, look(dx, dy, dt), select(i), selected(), jumpTap(), pause(), resume(), start(), inventory(),
     *  closeInventory(), chat(), closeChat(), music(), back(), pick(), onActive(on), toast(text), vibration() } */
    setup(api) {
      this.api = api;
      window.addEventListener('gamepadconnected', (e) => this.connected(e.gamepad));
      window.addEventListener('gamepaddisconnected', (e) => {
        if (e.gamepad.index !== this.index) return;
        this.index = -1; this.release();
        this.setActive(false);
        api.toast(kindName(this.kind) + ' disconnected');
      });
      // the mouse or keyboard takes over again as soon as they are used
      const back = () => { if (this.active) this.setActive(false); };
      window.addEventListener('mousemove', (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) back(); });
      window.addEventListener('keydown', back);
    },
    connected(gp) {
      if (!gp) return;
      this.index = gp.index; this.id = gp.id; this.kind = kindOf(gp.id); this.prev = [];
      document.body.dataset.padKind = family(this.kind);   // <body data-pad-kind="ps">
      this.labelPrompts();
      if (this.api) { this.api.toast(kindName(this.kind) + ' connected — ' + this.summary(), 5200); if (this.api.onConnect) this.api.onConnect(this.kind); }
    },
    summary() {
      const L = LABELS[family(this.kind)];
      return L.A + ' jump · ' + L.RT + ' mine · ' + L.LT + ' use · ' + L.Y + ' inventory · ' + L.START + ' pause';
    },
    /** Puts the right button names into every [data-pad] element (e.g. <kbd data-pad="A">). */
    labelPrompts() {
      const L = LABELS[family(this.kind)];
      for (const el of document.querySelectorAll('[data-pad]')) {
        el.textContent = el.dataset.pad.split('+').map((k) => L[k] || k).join(' ');
      }
      for (const el of document.querySelectorAll('[data-pad-name]')) el.textContent = kindName(this.kind);
    },
    setActive(on) {
      if (this.active === on) return;
      this.active = on;
      document.body.classList.toggle('pad', on);
      if (!on) { this.release(); this.showCursor(false); this.setFocus(null); }
      if (this.api) this.api.onActive(on);
    },
    release() {
      const i = this.api && this.api.input;
      if (i) { if (this.held.rt) i.mouseLeft = false; if (this.held.lt) i.mouseRight = false; }
      this.held = {}; this.move.x = this.move.y = 0; this.jump = this.sneak = this.sprint = false;
    },
    get() {
      const list = navigator.getGamepads ? navigator.getGamepads() : [];
      const cur = this.index >= 0 ? list[this.index] : null;
      if (cur && cur.connected !== false) { if (cur.id !== this.id) this.connected(cur); return cur; }
      for (const g of list) if (g && g.connected) { this.connected(g); return g; }
      return null;
    },

    /** Once a frame. */
    update(dt) {
      if (this.api) this.touchUpdate(dt);
      const gp = this.api && this.get();
      if (!gp) return;
      const b = gp.buttons, ax = gp.axes;
      const val = (i) => (b[i] ? (typeof b[i] === 'object' ? b[i].value || (b[i].pressed ? 1 : 0) : b[i]) : 0);
      const down = (i) => i === BTN.LT || i === BTN.RT ? val(i) > TRIGGER_ON : !!(b[i] && (b[i].pressed || val(i) > 0.5));
      const now = []; for (let i = 0; i < 18; i++) now[i] = down(i);
      const pressed = (i) => now[i] && !this.prev[i];
      const lx = dz(ax[0] || 0), ly = dz(ax[1] || 0), rx = dz(ax[2] || 0), ry = dz(ax[3] || 0);
      const anything = now.some(Boolean) || Math.abs(lx) + Math.abs(ly) + Math.abs(rx) + Math.abs(ry) > 0;
      const st = this.api.state();
      if (anything && !this.active) {
        this.setActive(true);
        if (st !== 'playing') { this.direction(0, now, lx, ly); this.prev = now; return; }   // in menus the first press only wakes the controller up
      }
      if (!this.active) { this.prev = now; return; }

      if (st === 'playing') this.game(dt, now, pressed, lx, ly, rx, ry);
      else {
        if (this.held.rt || this.held.lt || this.move.x || this.move.y) this.release();
        if (st === 'inventory') this.inventory(dt, now, pressed, lx, ly);
        else this.menus(dt, now, pressed, lx, ly, st);
      }
      this.prev = now;
    },

    // ------------------------------------------------------------------ in the game
    game(dt, now, pressed, lx, ly, rx, ry) {
      const A = this.api, inp = A.input;
      this.showCursor(false); this.setFocus(null); this.pointer = false;
      this.move.x = lx; this.move.y = ly;
      const mag = Math.hypot(lx, ly);
      if (pressed(BTN.L3)) this.sprintLatch = !this.sprintLatch;
      if (mag < 0.2) this.sprintLatch = false;
      this.sprint = mag > SPRINT_AT && ly < -0.5 || (this.sprintLatch && ly < -0.3);
      this.jump = now[BTN.A]; this.sneak = now[BTN.B];
      if (pressed(BTN.A)) A.jumpTap();
      // looking: speed grows with how far the stick is pushed (squared, for fine aiming)
      if (rx || ry) A.look(rx * Math.abs(rx), ry * Math.abs(ry), dt);
      // triggers: mine / attack and use / place, held like mouse buttons
      if (now[BTN.RT] && !this.held.rt) { inp.mouseLeft = true; inp.leftPressed = true; this.held.rt = true; }
      else if (!now[BTN.RT] && this.held.rt) { inp.mouseLeft = false; this.held.rt = false; }
      if (now[BTN.LT] && !this.held.lt) { inp.mouseRight = true; inp.rightPressed = true; this.held.lt = true; }
      else if (!now[BTN.LT] && this.held.lt) { inp.mouseRight = false; this.held.lt = false; }
      if (pressed(BTN.X) || pressed(BTN.R3)) inp.middlePressed = true;
      const sel = A.selected();
      if (pressed(BTN.LB) || pressed(BTN.LEFT)) A.select((sel + 8) % 9);
      if (pressed(BTN.RB) || pressed(BTN.RIGHT)) A.select((sel + 1) % 9);
      if (pressed(BTN.Y)) { this.release(); A.inventory(); return; }
      if (pressed(BTN.UP) || pressed(BTN.BACK)) { this.release(); A.chat(); return; }
      if (pressed(BTN.DOWN)) { this.release(); A.music(); return; }
      if (pressed(BTN.START)) { this.release(); A.pause(); }
    },

    // ------------------------------------------------------------------ menus: move between buttons
    menus(dt, now, pressed, lx, ly, st) {
      const A = this.api;
      if (!this.pointer) this.showCursor(false);
      if (st === 'chat') {                                   // typing needs a keyboard; the controller can close it
        if (pressed(BTN.B) || pressed(BTN.START) || pressed(BTN.UP)) A.closeChat();
        return;
      }
      const root = this.screen();
      if (!root) return;
      if (!this.pointer && (!this.focusEl || !root.contains(this.focusEl) || !visible(this.focusEl))) this.setFocus(firstIn(root));
      const dir = this.direction(dt, now, lx, ly);
      if (dir && this.pointer) { this.pointer = false; this.showCursor(false); }
      const f = this.focusEl;
      if (dir) {
        if ((dir === 'left' || dir === 'right') && f && adjust(f, dir === 'right' ? 1 : -1)) { /* changed a slider or list */ }
        else { const n = nearest(root, f, dir); if (n) this.setFocus(n); }
      }
      if (pressed(BTN.A) && f) press(f);
      if (pressed(BTN.B)) A.back();
      if (pressed(BTN.START)) { if (st === 'paused') A.resume(); else if (st === 'menu') A.start(); }
      if (pressed(BTN.DOWN) && st === 'paused' && root.id === 'music-screen') A.back();
    },
    /** The D-pad, or the left stick held in one direction, with key-repeat. Returns 'up' | 'down' | 'left' | 'right' | ''. */
    direction(dt, now, lx, ly) {
      let d = now[BTN.UP] ? 'up' : now[BTN.DOWN] ? 'down' : now[BTN.LEFT] ? 'left' : now[BTN.RIGHT] ? 'right' : '';
      if (!d && Math.hypot(lx, ly) > 0.55) d = Math.abs(lx) > Math.abs(ly) ? (lx > 0 ? 'right' : 'left') : (ly > 0 ? 'down' : 'up');
      if (!d) { this.repeatDir = ''; return ''; }
      if (d !== this.repeatDir) { this.repeatDir = d; this.repeatT = 0.42; return d; }
      if ((this.repeatT -= dt) <= 0) { this.repeatT = 0.11; return d; }
      return '';
    },
    /** The menu panel on top: the last visible full-screen overlay. */
    screen() {
      const list = Array.from(document.querySelectorAll('.screen')).filter((s) => !s.classList.contains('hidden') && visible(s) && s.id !== 'loading-screen');
      return list.length ? list[list.length - 1] : null;
    },
    setFocus(el, byPointer) {
      if (this.focusEl) this.focusEl.classList.remove('pad-focus');
      this.focusEl = el;
      if (el) {
        el.classList.add('pad-focus');
        try { el.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
        if (!byPointer) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    },

    // ------------------------------------------------------------------ inventory: a pointer
    inventory(dt, now, pressed, lx, ly) {
      const A = this.api, c = this.cursor;
      this.setFocus(null);
      if (!c.el) this.makeCursor();
      if (c.el.classList.contains('hidden')) {                  // start over the hotbar slot in use
        const s = document.querySelector('.inv-panel .slot.selected') || document.querySelector('.inv-panel .slot');
        const r = s ? s.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
        c.x = r.left + r.width / 2; c.y = r.top + r.height / 2;
        this.showCursor(true);
      }
      const speed = 950 * dt, m = Math.hypot(lx, ly);
      if (m) { c.x += lx * m * speed; c.y += ly * m * speed; }
      const dir = this.direction(dt, now, 0, 0);
      if (dir) { const n = nearestSlot(c.x, c.y, dir); if (n) { const r = n.getBoundingClientRect(); c.x = r.left + r.width / 2; c.y = r.top + r.height / 2; } }
      c.x = Math.max(2, Math.min(innerWidth - 2, c.x)); c.y = Math.max(2, Math.min(innerHeight - 2, c.y));
      c.el.style.transform = 'translate(' + c.x + 'px,' + c.y + 'px)';
      const el = document.elementFromPoint(c.x, c.y);
      if (m || dir) {
        if (el) el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: c.x, clientY: c.y }));
        if (el !== this.hoverEl) { this.hoverEl = el; if (el) el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: c.x, clientY: c.y })); }
      }
      const click = (button, shift) => this.clickAt(button, shift);
      if (pressed(BTN.A)) click(0);
      if (pressed(BTN.X)) click(2);
      if (pressed(BTN.Y)) click(0, true);
      if (pressed(BTN.B) || pressed(BTN.START)) { this.showCursor(false); A.closeInventory(); }
    },
    /** A click where the pointer is (inventory slots take mousedown, everything else a normal click). */
    clickAt(button, shift) {
      const c = this.cursor, el = document.elementFromPoint(c.x, c.y);
      if (!el) return;
      const o = { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, button, shiftKey: !!shift };
      el.dispatchEvent(new MouseEvent('mousedown', o));
      el.dispatchEvent(new MouseEvent('mouseup', o));
      if (button !== 0 || el.closest('#inventory-screen .slot, #inventory-screen [data-item]')) return;
      const ctl = el.closest('input, select');
      if (ctl && ctl.tagName === 'INPUT' && ctl.type === 'range') { this.dragEl = ctl; this.slide(ctl); return; }
      if (ctl && ctl.tagName === 'SELECT') { adjust(ctl, 1); return; }
      el.dispatchEvent(new MouseEvent('click', o));
    },
    /** Sets a slider from where the pointer is. */
    slide(el) {
      const r = el.getBoundingClientRect(), min = Number(el.min) || 0, max = Number(el.max) || 100, step = Number(el.step) || 1;
      const f = Math.max(0, Math.min(1, (this.cursor.x - r.left) / Math.max(1, r.width)));
      const v = Math.round((min + f * (max - min)) / step) * step;
      if (String(v) === el.value) return;
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    /** The PlayStation touchpad as a pointer, in every screen except the game itself (read in engine/hidpad.js). */
    touchUpdate(dt) {
      const H = OM.HidPad;
      if (!H || !H.connected()) return;
      const t = H.takeTouch(), st = this.api.state();
      if (st === 'playing' || st === 'chat' || st === 'loading' || st === 'boot') {
        this.dragEl = null;
        if (this.pointer) { this.pointer = false; this.showCursor(false); }
        return;
      }
      const moved = t.dx || t.dy || t.sdy, acted = t.clicks || t.taps;
      if (!moved && !acted && !this.dragEl) return;
      if (!this.active) this.setActive(true);
      const c = this.cursor;
      if (!c.el) this.makeCursor();
      if (!this.pointer || c.el.classList.contains('hidden')) {           // start where the highlight was, else the middle
        const r = this.focusEl && visible(this.focusEl) ? this.focusEl.getBoundingClientRect() : null;
        c.x = r ? r.left + r.width / 2 : innerWidth / 2; c.y = r ? r.top + r.height / 2 : innerHeight / 2;
        this.pointer = true; this.showCursor(true);
      }
      const k = innerWidth * 1.15 / 1920;                                  // a full swipe crosses the screen
      c.x = Math.max(2, Math.min(innerWidth - 2, c.x + t.dx * k)); c.y = Math.max(2, Math.min(innerHeight - 2, c.y + t.dy * k));
      c.el.style.transform = 'translate(' + c.x + 'px,' + c.y + 'px)';
      const el = document.elementFromPoint(c.x, c.y);
      if (t.dx || t.dy) {
        if (el) el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: c.x, clientY: c.y }));
        if (el !== this.hoverEl) { this.hoverEl = el; if (el) el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: c.x, clientY: c.y })); }
        if (st !== 'inventory') {                                         // the highlight follows the pointer
          const f = el && el.closest(FOCUSABLE);
          if (f && f !== this.focusEl && visible(f)) { this.setFocus(f, true); }
          else if (!f && this.focusEl) this.setFocus(null);
        }
      }
      if (t.sdy && el) {                                                   // two fingers: scroll what is under the pointer
        const can = (e) => e.scrollHeight > e.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(e).overflowY);
        let s = el;
        while (s && s !== document.body && !can(s)) s = s.parentElement;
        if (!s || s === document.body) {                                   // off the panel: scroll the open screen's list
          const root = this.screen();
          s = root ? Array.from(root.querySelectorAll('*')).find((e) => can(e) && visible(e)) : null;
        }
        if (s && s !== document.body) s.scrollTop -= t.sdy * k * 1.4;          // natural: fingers up, page down
      }
      if (this.dragEl) { if (t.click) this.slide(this.dragEl); else this.dragEl = null; }
      for (let i = 0; i < Math.min(2, t.clicks + t.taps); i++) this.clickAt(0, false);
    },
    makeCursor() {
      const el = document.createElement('div');
      el.id = 'pad-cursor'; el.className = 'hidden';
      document.body.appendChild(el);
      this.cursor.el = el;
    },
    showCursor(on) { if (this.cursor.el) this.cursor.el.classList.toggle('hidden', !on); },

    /** A short rumble (when the controller can, and the setting allows it). */
    rumble(strength, ms) {
      if (!this.active || (this.api && !this.api.vibration())) return;
      if (OM.HidPad && OM.HidPad.connected() && family(this.kind) === 'ps') { OM.HidPad.rumble(strength, Math.min(1, strength + 0.2), ms || 160); return; }
      const gp = this.get(), act = gp && gp.vibrationActuator;
      if (!act || !act.playEffect) return;
      act.playEffect(act.type || 'dual-rumble', { duration: ms || 160, strongMagnitude: strength, weakMagnitude: Math.min(1, strength + 0.2) }).catch(() => {});
    },
    /** Rumble in the triggers themselves (Xbox One / Series controllers, in browsers that support it). */
    triggerRumble(left, right, ms) {
      if (!this.active || (this.api && !this.api.vibration())) return;
      const gp = this.get(), act = gp && gp.vibrationActuator;
      if (!act || !act.playEffect || !(act.effects || []).includes('trigger-rumble')) return;
      act.playEffect('trigger-rumble', { duration: ms || 90, strongMagnitude: 0, weakMagnitude: 0, leftTrigger: left, rightTrigger: right }).catch(() => {});
    }
  };

  // ---------------------------------------------------------------- menu helpers
  function visible(el) {
    if (!el || el.disabled) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && el.closest('.hidden') === null;
  }
  const FOCUSABLE = 'button, input:not([type="hidden"]):not([type="file"]), select, [data-pad-focus]';
  function focusables(root) { return Array.from(root.querySelectorAll(FOCUSABLE)).filter(visible); }
  function firstIn(root) {
    const list = focusables(root);
    return list.find((e) => e.classList.contains('primary')) || list[0] || null;
  }
  function center(el) { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, r }; }
  /** The closest element in a direction (things straight ahead win over things off to the side). */
  function nearest(root, from, dir) {
    const list = focusables(root);
    if (!from) return list[0] || null;
    const a = center(from);
    let best = null, bs = Infinity;
    for (const el of list) {
      if (el === from) continue;
      const b = center(el), dx = b.x - a.x, dy = b.y - a.y;
      const main = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
      const side = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
      if (main <= 4) continue;
      const s = main + side * 2.2;
      if (s < bs) { bs = s; best = el; }
    }
    return best;
  }
  function nearestSlot(x, y, dir) {
    let best = null, bs = Infinity;
    for (const el of document.querySelectorAll('#inventory-screen .slot, #inventory-screen [data-item], #inventory-screen button')) {
      if (!visible(el)) continue;
      const b = center(el), dx = b.x - x, dy = b.y - y;
      const main = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
      const side = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
      if (main <= 6) continue;
      const s = main + side * 2.5;
      if (s < bs) { bs = s; best = el; }
    }
    return best;
  }
  /** ← → on a slider or a drop-down list changes it (returns true), anything else moves the focus. */
  function adjust(el, d) {
    if (el.tagName === 'INPUT' && el.type === 'range') {
      const step = Number(el.step) || 1, min = Number(el.min), max = Number(el.max);
      el.value = String(Math.max(min, Math.min(max, Number(el.value) + d * step)));
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (el.tagName === 'SELECT') {
      const n = el.options.length;
      if (!n) return false;
      el.selectedIndex = (el.selectedIndex + d + n) % n;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }
  function press(el) {
    if (el.tagName === 'SELECT') { adjust(el, 1); return; }
    if (el.tagName === 'INPUT' && el.type === 'range') return;
    if (el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'radio') { el.focus(); return; }   // text: type with a keyboard
    el.click();
  }

  OM.Pad = Pad;
  OM.Pad.kindOf = kindOf;
  OM.Pad.LABELS = LABELS;
})();
