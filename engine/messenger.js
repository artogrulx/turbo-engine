/* Open Meadow — engine/messenger.js
 * A link to the owner's own messaging app (a separate project: server.py on Render, chat.html, dashboard.html).
 * Sign in once in Settings with your messaging-app username and password; the game then shows the group chat
 * called "MINECRAFT gamer" inside its own chat box and can post to it. Who is in that group is decided in the
 * messaging app's dashboard, not here.
 *
 * What is kept in this browser: the server address, the username and the session token the server hands back.
 * The password is sent once, to the server, at sign-in, and is never stored.
 *
 * Server API used (JSON over POST, "Authorization: Bearer <token>"):
 *   /api/login   { username, password, remember }  -> { token, me }
 *   /api/logout  {}
 *   /api/sync    { after }                         -> { me, conversations: [{ id, name, kind?, ... }], messages, cursor }
 *   /api/history { conv }                          -> { messages }
 *   /api/send    { conv, body }                    -> { message }
 * A group appears in `conversations` with a negative id (and kind "group") for its members only; see the
 * integration notes for the messaging app. Pure logic + fetch; main.js owns the screens. */
(function () {
  'use strict';
  const OM = window.OM;
  const KEY = 'openmeadow.messenger.v1';
  const GROUP_NAME = 'MINECRAFT gamer';
  const DEFAULT_SERVER = 'https://messaging-app-cby7.onrender.com';
  const POLL_SECONDS = 4, MAX_BODY = 4000;

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch (e) { return {}; } };
  const save = (o) => { try { localStorage.setItem(KEY, JSON.stringify(o)); return true; } catch (e) { return false; } };

  /** https://host[:port], or http:// for this computer only. Returns '' when the address is not acceptable. */
  function cleanServer(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^[a-z]+:\/\//i.test(s)) s = (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(s) ? 'http://' : 'https://') + s;
    let u;
    try { u = new URL(s); } catch (e) { return ''; }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return '';
    return u.origin;
  }
  const isGroup = (c) => c && (c.kind === 'group' || c.id < 0) && String(c.name || '').trim().toLowerCase() === GROUP_NAME.toLowerCase();

  class Messenger {
    constructor() {
      const d = load();
      this.server = cleanServer(d.server) || DEFAULT_SERVER;
      this.username = typeof d.username === 'string' ? d.username : '';
      this.token = typeof d.token === 'string' ? d.token : '';
      this.me = null; this.group = null; this.cursor = null;
      this.status = this.token ? 'connecting' : 'off';     // off | connecting | on | nogroup | error
      this.error = '';
      this.busy = false; this.wait = 0; this.fails = 0; this.seen = new Set();
      this.onMessage = null;   // (msg, isHistory) => void   msg: { id, sender_name, sender_role, body, at, mine }
      this.onStatus = null;    // (status, text) => void
    }
    get signedIn() { return !!this.token; }
    get ready() { return this.status === 'on' && !!this.group; }

    persist() { save({ server: this.server, username: this.username, token: this.token }); }
    setStatus(s, text) {
      this.status = s; this.error = text || '';
      if (this.onStatus) this.onStatus(s, this.describe());
    }
    describe() {
      switch (this.status) {
        case 'off': return 'Not signed in. Enter your messaging-app username and password to join the ' + GROUP_NAME + ' chat.';
        case 'connecting': return 'Connecting to ' + this.server.replace(/^https?:\/\//, '') + '… (a sleeping free server can take about a minute to wake up)';
        case 'on': return 'Signed in as ' + ((this.me && this.me.display_name) || this.username) + ' — the ' + GROUP_NAME + ' chat shows in the game chat (T).';
        case 'nogroup': return 'Signed in as ' + ((this.me && this.me.display_name) || this.username) + ', but you are not in the ' + GROUP_NAME +
          ' group yet. The owner adds people to it in the messaging app\'s dashboard.';
        default: return this.error || 'Something went wrong.';
      }
    }

    async call(path, body, timeoutMs) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 75000) : null;
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (this.token) headers.Authorization = 'Bearer ' + this.token;
        const r = await fetch(this.server + path, { method: 'POST', headers, body: JSON.stringify(body || {}), signal: ctl ? ctl.signal : undefined, cache: 'no-store' });
        let data = null;
        try { data = await r.json(); } catch (e) { data = null; }
        if (!r.ok) { const err = new Error((data && (data.error || data.message)) || ('The server answered ' + r.status + '.')); err.status = r.status; throw err; }
        return data || {};
      } catch (e) {
        if (e.name === 'AbortError') { const err = new Error('The messaging server did not answer in time.'); err.status = 0; throw err; }
        if (e.status === undefined) { const err = new Error('Could not reach the messaging server (' + this.server.replace(/^https?:\/\//, '') + ').'); err.status = 0; throw err; }
        throw e;
      } finally { if (timer) clearTimeout(timer); }
    }

    /** Signs in; resolves to { ok, text }. */
    async signIn(server, username, password) {
      const s = cleanServer(server);
      if (!s) return { ok: false, text: 'That server address does not look right — it should start with https://' };
      username = String(username || '').trim();
      if (!username || !password) return { ok: false, text: 'Type your username and password.' };
      this.server = s; this.username = username; this.token = '';
      this.setStatus('connecting');
      try {
        const r = await this.call('/api/login', { username, password, remember: true });
        if (!r.token) throw new Error('The server did not hand back a session.');
        this.token = r.token; this.me = r.me || null; this.cursor = null; this.group = null; this.seen.clear();
        this.persist();
        await this.refresh(true);
        return { ok: true, text: this.describe() };
      } catch (e) {
        this.token = ''; this.persist();
        this.setStatus('error', e.status === 401 ? 'Wrong username or password.' : e.message);
        return { ok: false, text: this.describe() };
      }
    }
    async signOut() {
      const had = this.token;
      if (had) { try { await this.call('/api/logout', {}, 8000); } catch (e) { /* signed out here anyway */ } }
      this.token = ''; this.me = null; this.group = null; this.cursor = null; this.seen.clear();
      this.persist();
      this.setStatus('off');
    }

    /** One sync with the server (first time: find the group and show its last few messages). */
    async refresh(first) {
      if (!this.token) return;
      const r = await this.call('/api/sync', { after: this.cursor }, first ? 75000 : 30000);
      this.me = r.me || this.me;
      const g = (r.conversations || []).find(isGroup) || null;
      const joined = g && (!this.group || this.group.id !== g.id);
      this.group = g;
      const prevCursor = this.cursor;
      if (typeof r.cursor === 'number') this.cursor = r.cursor;
      if (joined) {                                         // just signed in, or just added to the group: show recent history
        const h = await this.call('/api/history', { conv: g.id }, 30000);
        for (const m of (h.messages || []).slice(-6)) this.deliver(m, true);
      }
      if (prevCursor !== null && g) for (const m of r.messages || []) if (m.conv === g.id) this.deliver(m, false);
      const st = g ? 'on' : 'nogroup';
      if (st !== this.status || first) this.setStatus(st);
    }
    deliver(m, history) {
      if (!m || this.seen.has(m.id)) return;
      this.seen.add(m.id);
      if (this.seen.size > 500) this.seen = new Set(Array.from(this.seen).slice(-300));
      const mine = !!(this.me && m.sender_id === this.me.id);
      if (mine && !history) return;                          // already shown when it was sent
      if (this.onMessage) this.onMessage({ id: m.id, sender_name: m.sender_name, sender_role: m.sender_role, body: String(m.body || ''), at: m.at, mine }, history);
    }
    /** Posts to the group. Resolves to { ok, text }. */
    async send(text) {
      text = String(text || '').trim().slice(0, MAX_BODY);
      if (!text) return { ok: false, text: 'Write a message first.' };
      if (!this.token) return { ok: false, text: 'Sign in to the messaging app first (Settings → Messenger).' };
      if (!this.group) return { ok: false, text: 'You are not in the ' + GROUP_NAME + ' group yet.' };
      try {
        const r = await this.call('/api/send', { conv: this.group.id, body: text }, 30000);
        if (r.message) this.seen.add(r.message.id);
        return { ok: true };
      } catch (e) {
        if (e.status === 401) { this.token = ''; this.persist(); this.setStatus('error', 'Your messaging-app session ended — sign in again in Settings.'); }
        return { ok: false, text: e.message };
      }
    }

    /** Call every frame; polls every few seconds while signed in. */
    update(dt) {
      if (!this.token || this.busy) return;
      if ((this.wait -= dt) > 0) return;
      this.busy = true;
      const first = this.status === 'connecting' || this.status === 'error';
      this.refresh(first).then(() => { this.fails = 0; this.wait = POLL_SECONDS; })
        .catch((e) => {
          this.fails++;
          if (e.status === 401) { this.token = ''; this.persist(); this.setStatus('error', 'Your messaging-app session ended — sign in again in Settings.'); return; }
          this.wait = Math.min(60, POLL_SECONDS * Math.pow(2, Math.min(4, this.fails)));
          if (this.fails === 1 || this.status !== 'error') this.setStatus('error', e.message + ' Trying again…');
        })
        .then(() => { this.busy = false; });
    }
  }

  OM.Messenger = Messenger;
  OM.Messenger.GROUP_NAME = GROUP_NAME;
  OM.Messenger.DEFAULT_SERVER = DEFAULT_SERVER;
  OM.Messenger.cleanServer = cleanServer;
})();
