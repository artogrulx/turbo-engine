/* Open Meadow — engine/touch.js
 * Touch-screen detection and on-screen controls for phones and tablets.
 *
 * Detection ("auto", the default): the controls switch on when the device's main pointer is a finger
 * (pointer: coarse), and also the moment anything touches the screen — so a touch laptop or a tablet with a
 * keyboard gets them when you use the screen, and loses them again as soon as you use a real mouse.
 * The setting can also force them on or off.
 *
 * Controls while playing:
 *   left thumb   – a movement stick (push it to the rim to sprint; it rows and steers a boat)
 *   right side   – drag anywhere to look around; tap to use / place; touch and hold to mine or attack
 *   buttons      – Jump (double-tap to fly in creative), Crouch (also steps out of a boat), Mine, Use,
 *                  and along the top: Pause, Chat, Bag. Tap a hotbar slot to select it.
 * Purely DOM; main.js passes in the hooks (api) and reads G.input exactly as it does for the keyboard. */
(function () {
  'use strict';
  const OM = window.OM;
  const HOLD_MS = 300, TAP_MOVE = 12, STICK_R = 52, LOOK_GAIN = 2.1;

  const mq = (q) => { try { return window.matchMedia && window.matchMedia(q).matches; } catch (e) { return false; } };
  /** True on a device whose main pointer is a finger. */
  function looksTouch() {
    if (mq('(pointer: coarse)')) return true;
    const pts = navigator.maxTouchPoints || 0;
    return pts > 0 && !mq('(any-pointer: fine)');
  }

  const Touch = {
    active: false, pref: 'auto', api: null, root: null,
    ptrs: new Map(),       // pointerId -> { role, ... }
    stick: { x: 0, y: 0 },

    /** api: { input, look(dx, dy), select(i), tap(), jumpTap(), pause(), inventory(), chat(), playing(), onChange(on) } */
    setup(api) {
      this.api = api;
      this.build();
      // the live detector: a finger on the screen turns the controls on, a real mouse turns them off (auto mode only)
      const seen = (kind) => {
        if (this.pref !== 'auto') return;
        if (kind === 'touch' && !this.active) this.set(true);
        else if (kind === 'mouse' && this.active) this.set(false);
      };
      window.addEventListener('pointerdown', (e) => seen(e.pointerType), true);
      window.addEventListener('touchstart', () => seen('touch'), { capture: true, passive: true });
      // a mouse that moves a fair way (not the single synthetic move some browsers send after a tap) also counts
      let mx = null, my = null, travel = 0;
      window.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse' || !this.active || this.pref !== 'auto') return;
        if (mx !== null) travel += Math.abs(e.clientX - mx) + Math.abs(e.clientY - my);
        mx = e.clientX; my = e.clientY;
        if (travel > 60) { travel = 0; mx = null; seen('mouse'); }
      }, true);
      this.setPref(this.pref, true);
    },
    setPref(p, force) {
      this.pref = p === 'on' || p === 'off' ? p : 'auto';
      const want = this.pref === 'on' ? true : this.pref === 'off' ? false : (this.active || looksTouch());
      if (force || want !== this.active) this.set(want);
    },
    set(on) {
      this.active = !!on;
      document.body.classList.toggle('touch', this.active);
      if (!this.active) this.reset();
      if (this.api && this.api.onChange) this.api.onChange(this.active);
    },

    build() {
      const root = document.createElement('div');
      root.id = 'touch-ui';
      root.innerHTML =
        '<div id="tc-look"></div>' +
        '<div id="tc-stick-zone"><div id="tc-stick"><i id="tc-knob"></i></div></div>' +
        '<div class="tc-top">' +
          '<button type="button" class="tc-btn small" data-a="pause" aria-label="Pause">❚❚</button>' +
          '<button type="button" class="tc-btn small" data-a="chat" aria-label="Chat">Chat</button>' +
          '<button type="button" class="tc-btn small" data-a="inv" aria-label="Inventory">Bag</button>' +
        '</div>' +
        '<div class="tc-pad">' +
          '<button type="button" class="tc-btn" data-a="attack" aria-label="Mine or attack (hold)">Mine</button>' +
          '<button type="button" class="tc-btn" data-a="use" aria-label="Use or place">Use</button>' +
          '<button type="button" class="tc-btn" data-a="sneak" aria-label="Crouch (hold)">▼<small>Crouch</small></button>' +
          '<button type="button" class="tc-btn big" data-a="jump" aria-label="Jump">▲<small>Jump</small></button>' +
        '</div>' +
        '<div id="tc-turn">Turn your device sideways for the best view</div>';
      document.body.appendChild(root);
      this.root = root;
      const opts = { passive: false };
      root.addEventListener('pointerdown', (e) => this.down(e), opts);
      window.addEventListener('pointermove', (e) => this.move(e), opts);
      window.addEventListener('pointerup', (e) => this.up(e), opts);
      window.addEventListener('pointercancel', (e) => this.up(e), opts);
      root.addEventListener('contextmenu', (e) => e.preventDefault());
      // stop the browser from scrolling, zooming or sending fake mouse clicks while a finger is on the controls
      for (const t of ['touchstart', 'touchmove', 'touchend']) root.addEventListener(t, (e) => { if (e.cancelable) e.preventDefault(); }, opts);
      // tap a hotbar slot to select it
      const bar = document.getElementById('hotbar');
      if (bar) bar.addEventListener('pointerdown', (e) => {
        if (!this.active || !this.api.playing()) return;
        const slot = e.target.closest('.slot');
        if (!slot) return;
        e.preventDefault();
        const i = Array.prototype.indexOf.call(bar.children, slot);
        if (i >= 0) this.api.select(i);
      });
    },

    // ---------------------------------------------------------------- pointers
    down(e) {
      if (!this.active || !this.api.playing()) return;
      e.preventDefault();
      const t = e.target, inp = this.api.input;
      const btn = t.closest && t.closest('.tc-btn');
      try { this.root.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
      if (btn) {
        const a = btn.dataset.a;
        btn.classList.add('on');
        this.ptrs.set(e.pointerId, { role: 'btn', a, el: btn });
        if (a === 'jump') { inp.keys.add('Space'); this.api.jumpTap(); }
        else if (a === 'sneak') inp.keys.add('KeyC');
        else if (a === 'attack') { inp.mouseLeft = true; inp.leftPressed = true; }
        else if (a === 'use') { inp.mouseRight = true; inp.rightPressed = true; }
        else if (a === 'pause') this.api.pause();
        else if (a === 'inv') this.api.inventory();
        else if (a === 'chat') this.api.chat();
        return;
      }
      if (t.closest && t.closest('#tc-stick-zone')) {
        const r = document.getElementById('tc-stick').getBoundingClientRect();
        this.ptrs.set(e.pointerId, { role: 'stick', cx: r.left + r.width / 2, cy: r.top + r.height / 2 });
        this.moveStick(e.clientX, e.clientY, this.ptrs.get(e.pointerId));
        return;
      }
      // anywhere else: look (drag), use (tap) or mine (hold)
      const p = { role: 'look', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now(), dragged: false, holding: false };
      p.timer = setTimeout(() => {
        if (!p.dragged && this.ptrs.get(e.pointerId) === p) { p.holding = true; inp.mouseLeft = true; inp.leftPressed = true; }
      }, HOLD_MS);
      this.ptrs.set(e.pointerId, p);
    },
    move(e) {
      const p = this.ptrs.get(e.pointerId);
      if (!p) return;
      e.preventDefault();
      if (p.role === 'stick') this.moveStick(e.clientX, e.clientY, p);
      else if (p.role === 'look') {
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        if (Math.abs(e.clientX - p.sx) + Math.abs(e.clientY - p.sy) > TAP_MOVE) p.dragged = true;
        if (dx || dy) this.api.look(dx * LOOK_GAIN, dy * LOOK_GAIN);
      }
    },
    up(e) {
      const p = this.ptrs.get(e.pointerId);
      if (!p) return;
      this.ptrs.delete(e.pointerId);
      const inp = this.api.input;
      if (p.role === 'btn') {
        p.el.classList.remove('on');
        if (p.a === 'jump') inp.keys.delete('Space');
        else if (p.a === 'sneak') inp.keys.delete('KeyC');
        else if (p.a === 'attack') inp.mouseLeft = false;
        else if (p.a === 'use') inp.mouseRight = false;
      } else if (p.role === 'stick') this.releaseStick();
      else if (p.role === 'look') {
        clearTimeout(p.timer);
        if (p.holding) inp.mouseLeft = false;
        else if (!p.dragged && performance.now() - p.t0 < HOLD_MS && e.type !== 'pointercancel') this.api.tap();
      }
    },

    moveStick(x, y, p) {
      let dx = x - p.cx, dy = y - p.cy;
      const d = Math.hypot(dx, dy), k = d > STICK_R ? STICK_R / d : 1;
      dx *= k; dy *= k;
      const knob = document.getElementById('tc-knob');
      if (knob) knob.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
      const nx = dx / STICK_R, ny = dy / STICK_R, keys = this.api.input.keys;
      const set = (code, on) => { if (on) keys.add(code); else keys.delete(code); };
      set('KeyW', ny < -0.35); set('KeyS', ny > 0.35); set('KeyA', nx < -0.35); set('KeyD', nx > 0.35);
      this.api.input.sprintLatch = ny < -0.35 && Math.hypot(nx, ny) > 0.94;      // push to the rim to sprint
      this.stick.x = nx; this.stick.y = ny;
    },
    releaseStick() {
      const keys = this.api.input.keys;
      for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) keys.delete(c);
      this.api.input.sprintLatch = false;
      this.stick.x = this.stick.y = 0;
      const knob = document.getElementById('tc-knob');
      if (knob) knob.style.transform = '';
    },
    /** Lets go of everything (on pause, menus, losing focus). */
    reset() {
      for (const p of this.ptrs.values()) { if (p.timer) clearTimeout(p.timer); if (p.el) p.el.classList.remove('on'); }
      this.ptrs.clear();
      if (this.api) this.releaseStick();
    }
  };

  OM.Touch = Touch;
  OM.Touch.looksTouch = looksTouch;
})();
