/* Open Meadow — engine/updater.js
 * Copies keep themselves up to date. When the single-file game (open-meadow.html, opened from a disk or USB stick) has
 * a multiplayer server built in, it asks that server for the newest version as it opens:
 *   1. GET <server>/api/info → { game: "8.1.12", … }
 *   2. if that is newer than this file: GET <server>/download/open-meadow.html, keep it in the browser (IndexedDB),
 *      and turn this page into it — before the game starts, so nothing is lost. The copy's own settings line
 *      (server, multiplayer name) is carried over into the new page.
 *   3. next time the file opens, the kept copy is used straight away (also without internet), and the server is asked
 *      again in case there is something newer still.
 * If the server is slow to answer (a free Render service can take a minute to wake up), the game starts as it is and
 * an "Update to vX" button appears on the title and pause screens once the download is done.
 * The file on the disk itself is not changed (a web page cannot write to its own file). Add ?noupdate to skip all this.
 * The game itself (main.js) waits for OM.Updater.gate before it starts.
 * The Windows app (desktop/, window.OM_DESKTOP) updates differently: the app itself downloads a new installer in the
 * background and installs it when it closes, like a web browser does; this file only passes that on to the game's
 * Update buttons, so nothing here talks to the server there. */
(function () {
  'use strict';
  const OM = (window.OM = window.OM || {});
  const OWN = OM.VERSION || '0';
  const WAIT_FIRST = 6000, WAIT_CACHED = 1500;
  const CHECK_EVERY = 5 * 60 * 1000;                       // while the game runs, ask the server again this often            // how long the game waits for the server before it starts
  const DB = 'openmeadow-update', STORE = 'pages', KEY = 'latest';
  const CONFIG_RE = /window\.OPEN_MEADOW_CONFIG = \{[^}]*\};/;
  const VERSION_RE = /OM\.VERSION = '([0-9][0-9.]*)'/;

  /** -1, 0 or 1, comparing "8.1.10" with "8.1.9" number by number. */
  function cmp(a, b) {
    const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ------------------------------------------------------------ the kept page (IndexedDB)
  function db() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('no IndexedDB')); return; }
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
  }
  async function load() {
    const d = await db();
    return new Promise((resolve) => {
      const rq = d.transaction(STORE).objectStore(STORE).get(KEY);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror = () => resolve(null);
    });
  }
  async function keep(page) {
    const d = await db();
    return new Promise((resolve) => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(page, KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  }

  const Updater = {
    cmp, OWN,
    server: '', enabled: false, status: 'off', available: null, onBeforeSwap: null, onAvailable: null,
    gate: Promise.resolve(),

    init() {
      if (window.OM_DESKTOP) { this.desktop(window.OM_DESKTOP); return; }
      const cfg = window.OPEN_MEADOW_CONFIG || {};
      let s = String(cfg.server || '').trim().replace(/\/+$/, '');
      if (s && !/^https?:\/\//i.test(s)) s = 'https://' + s;
      this.server = s;
      const me = document.currentScript;
      const single = !!me && !me.src;                       // inlined: the single-file game, not the website
      let elsewhere = true;
      try { elsewhere = !s || new URL(s).origin !== location.origin; } catch (e) { elsewhere = false; }
      const can = !!(single && s && elsewhere && !/[?&]noupdate\b/.test(location.search));
      if (can && window.__omUpdated) {                      // this page was just put in by an update: no check before
        this.enabled = true; this.status = 'current';       // starting, but keep asking the server while the game runs
        this.watch(null);
        return;
      }
      this.enabled = can;
      if (!this.enabled) return;
      this.status = 'checking';
      this.gate = new Promise((resolve) => { this.run(resolve).catch(() => resolve()); });
    },

    /** The Windows app: its own updater (desktop/main.js) downloads the new version; "update now" saves the world and
     *  lets the app close, install it quietly and open again. */
    desktop(D) {
      this.enabled = true; this.desktopApp = true; this.status = 'current';
      D.onUpdate((u) => {
        if (!u) return;
        if (u.state === 'downloading') { this.status = 'downloading'; return; }
        if (u.state === 'ready') {
          this.status = 'ready'; this.available = { version: u.version };
          if (this.onAvailable) this.onAvailable(u.version);
        }
      });
      this.updateNow = () => {
        if (this.onBeforeSwap) { try { this.onBeforeSwap(); } catch (e) { /* save what we can */ } }
        setTimeout(() => D.installUpdate(), 400);
      };
    },

    /** Decides before the game starts; resolves the gate unless the page is being replaced. */
    async run(start) {
      this.say('Looking for a newer version…');
      let kept = null;
      try { kept = await load(); } catch (e) { /* no storage: just ask the server */ }
      const best0 = kept && kept.html && cmp(kept.version, OWN) > 0 ? kept : null;
      const asking = this.ask(kept);
      const got = await Promise.race([asking, sleep(best0 ? WAIT_CACHED : WAIT_FIRST).then(() => 'late')]);
      let best = best0;
      if (got && got !== 'late' && cmp(got.version, best ? best.version : OWN) > 0) best = got;
      if (best) { this.swap(best); return; }
      this.status = got === 'late' ? 'late' : 'current';
      start();
      this.watch(kept);
      if (got === 'late') {                                  // the server answered after the game started: offer it
        asking.then((p) => {
          if (p && cmp(p.version, OWN) > 0) { this.available = p; this.status = 'available'; if (this.onAvailable) this.onAvailable(p.version); }
        });
      }
    },
    /** Asks the server; downloads and keeps the page when it is newer than both this file and the kept copy. */
    async ask(kept) {
      try {
        const info = await (await fetch(this.server + '/api/info', { cache: 'no-store' })).json();
        const v = info && info.game;
        const have = kept && cmp(kept.version, OWN) > 0 ? kept.version : OWN;
        if (!v || cmp(v, have) <= 0) return null;
        const res = await fetch(this.server + '/download/open-meadow.html', { cache: 'no-store' });
        if (!res.ok) return null;
        const html = await res.text();
        const m = VERSION_RE.exec(html);
        if (!m || cmp(m[1], have) <= 0 || html.length < 100000 || !/<\/html>\s*$/i.test(html) || !CONFIG_RE.test(html)) return null;
        const page = { version: m[1], html, saved: Date.now() };
        try { page.kept = await keep(page); } catch (e) { page.kept = false; /* it still works for this time */ }
        return page;
      } catch (e) {
        return null;                                         // offline, or the server is asleep
      }
    },
    /** While the game runs: asks the server every few minutes (and when the tab comes back) for a newer version.
     *  A newer page is downloaded and kept, then offered (main.js installs it at the next safe moment). */
    watch(kept) {
      let have = kept && cmp(kept.version, OWN) > 0 ? kept : null, busy = false, last = Date.now();
      const check = async () => {
        if (busy || this.available || this.status === 'updating') return;
        busy = true; last = Date.now();
        try {
          const p = await this.ask(have);
          if (p && cmp(p.version, OWN) > 0) { have = p; this.available = p; this.status = 'available'; if (this.onAvailable) this.onAvailable(p.version); }
        } finally { busy = false; }
      };
      this.check = check;
      setInterval(check, CHECK_EVERY);
      document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - last > 60000) check(); });
    },
    /** Turns this page into the newer one (this copy's server and name carried over). */
    swap(page) {
      this.status = 'updating';
      if (this.onBeforeSwap) { try { this.onBeforeSwap(); } catch (e) { /* save what we can */ } }
      const cfg = JSON.stringify(window.OPEN_MEADOW_CONFIG || {});
      const html = page.html.replace(CONFIG_RE, () => 'window.OPEN_MEADOW_CONFIG = ' + cfg + ';');
      window.__omUpdated = { from: OWN, to: page.version };
      this.say('Updating to v' + page.version + '…');
      document.open();
      document.write(html);
      document.close();
    },
    /** The "Update to vX" button, while the game is already running: save, then open the file again — the kept page
     *  takes over at once. (Turning a running game into another page would leave the old one running underneath.) */
    updateNow() {
      const p = this.available;
      if (!p) return;
      if (this.onBeforeSwap) { try { this.onBeforeSwap(); } catch (e) { /* save what we can */ } }
      this.onBeforeSwap = null;
      if (p.kept) location.reload(); else this.swap(p);
    },
    say(text) { const el = document.getElementById('loading-text'); if (el) el.textContent = text; }
  };

  OM.Updater = Updater;
  Updater.init();
})();
