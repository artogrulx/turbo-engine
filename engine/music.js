/* Open Meadow — engine/music.js
 * A music player for your own songs. You add MP3s (or other audio files the browser can play) from your computer;
 * they are copied into this browser's own storage (IndexedDB), so they are still there the next time you open the
 * game — nothing is uploaded anywhere. Plays through a plain <audio> element with its own volume, separate from the
 * game's sound effects, and keeps playing while the game is paused.
 *
 * Storage: database "openmeadow-music" with two stores — "meta" ({ id, name, artist, type, size, duration, added })
 * and "blobs" ({ id, blob }) — so listing the songs never reads the audio itself. If this browser refuses IndexedDB
 * (some private windows), songs are kept only until the page is closed, and the player says so.
 * Player choices (volume, shuffle, repeat, last song) live in localStorage under openmeadow.music.v1.
 * Pure logic + DOM-free; main.js owns the screen. */
(function () {
  'use strict';
  const OM = window.OM;
  const DB_NAME = 'openmeadow-music', DB_VERSION = 1, PREFS = 'openmeadow.music.v1';
  const MAX_FILE = 60 * 1024 * 1024;           // per song
  const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i;

  const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || 'null') || {}; } catch (e) { return {}; } };
  const savePrefs = (o) => { try { localStorage.setItem(PREFS, JSON.stringify(o)); } catch (e) { /* ignore */ } };
  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v)));

  /** "3:07" */
  function fmtTime(s) {
    if (!isFinite(s) || s < 0) return '–:––';
    s = Math.floor(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + sec : m + ':' + sec;
  }
  function fmtSize(b) { return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }

  /** Title and artist from an MP3's ID3v2 tag (TIT2 / TPE1), or null. Only the first 256 KB are looked at. */
  async function readTags(file) {
    try {
      const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
      if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return null;          // "ID3"
      const ver = head[3];
      if (ver < 3 || ver > 4) return null;
      const size = ((head[6] & 127) << 21) | ((head[7] & 127) << 14) | ((head[8] & 127) << 7) | (head[9] & 127);
      const buf = new Uint8Array(await file.slice(10, 10 + Math.min(size, 262144)).arrayBuffer());
      const out = {};
      let p = 0;
      if (head[5] & 0x40) {                         // skip the extended header: v2.3 size leaves itself out, v2.4 (syncsafe) counts itself
        p = ver === 3 ? 4 + ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3])
          : ((buf[0] & 127) << 21) | ((buf[1] & 127) << 14) | ((buf[2] & 127) << 7) | (buf[3] & 127);
      }
      while (p + 10 <= buf.length) {
        const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const len = ver === 4 ? ((buf[p + 4] & 127) << 21) | ((buf[p + 5] & 127) << 14) | ((buf[p + 6] & 127) << 7) | (buf[p + 7] & 127)
          : (buf[p + 4] << 24) | (buf[p + 5] << 16) | (buf[p + 6] << 8) | buf[p + 7];
        if (len <= 0 || p + 10 + len > buf.length) break;
        if (id === 'TIT2' || id === 'TPE1') {
          const enc = buf[p + 10], body = buf.subarray(p + 11, p + 10 + len);
          const label = enc === 0 ? 'latin1' : enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : 'utf-8';
          const text = new TextDecoder(label).decode(body).replace(/\u0000+$/, '').split('\u0000')[0].trim();
          if (text) out[id === 'TIT2' ? 'title' : 'artist'] = text.slice(0, 120);
        }
        p += 10 + len;
      }
      return out.title || out.artist ? out : null;
    } catch (e) { return null; }
  }
  /** Length in seconds, read by the browser itself. */
  function readDuration(blob) {
    return new Promise((resolve) => {
      const a = document.createElement('audio'), url = URL.createObjectURL(blob);
      let done = false;
      const end = (v) => { if (done) return; done = true; URL.revokeObjectURL(url); a.removeAttribute('src'); resolve(v); };
      a.preload = 'metadata';
      a.onloadedmetadata = () => end(isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => end(-1);
      setTimeout(() => end(0), 8000);
      a.src = url;
    });
  }

  // ------------------------------------------------------------------ storage
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('no IndexedDB')); return; }
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB refused'));
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  }
  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('storage error'));
      tx.onabort = () => reject(tx.error || new Error('storage full'));
    });
  }
  function reqDone(req) {
    return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  }

  class Music {
    constructor() {
      const p = loadPrefs();
      this.volume = p.volume === undefined ? 0.7 : clamp01(p.volume);
      this.shuffle = !!p.shuffle;
      this.repeat = p.repeat === 'one' || p.repeat === 'off' ? p.repeat : 'all';
      this.lastId = typeof p.lastId === 'string' ? p.lastId : null;
      this.tracks = [];          // meta objects, oldest first
      this.current = null;       // id of the loaded song
      this.playing = false;
      this.persistent = false;   // true once IndexedDB works
      this.memory = new Map();   // id -> blob, when IndexedDB is unavailable
      this.db = null; this.url = null; this.history = [];
      this.onChange = null;      // () => void — anything the screen should redraw
      this.onTrack = null;       // (meta) => void — a new song started
      this.onError = null;       // (text) => void
      this.audio = typeof Audio === 'function' ? new Audio() : null;
      if (this.audio) {
        this.audio.preload = 'auto';
        this.audio.volume = this.volume;
        this.audio.addEventListener('ended', () => this.ended());
        this.audio.addEventListener('play', () => { this.playing = true; this.mediaState(); this.changed(); });
        this.audio.addEventListener('pause', () => { this.playing = false; this.mediaState(); this.changed(); });
        this.audio.addEventListener('error', () => { if (this.current) this.fail('That song could not be played — the file may be damaged or in a format this browser does not know.'); });
      }
      this.ready = this.init();
    }

    async init() {
      try {
        this.db = await openDB();
        const all = await reqDone(this.db.transaction('meta').objectStore('meta').getAll());
        this.tracks = all.sort((a, b) => a.added - b.added || (a.id < b.id ? -1 : 1));
        this.persistent = true;
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      } catch (e) {
        this.db = null; this.persistent = false;
        console.warn('[OpenMeadow] music storage unavailable, songs last until the page closes:', e && e.message);
      }
      // the songs that come with the game go first; they live in the page (or next to it), not in storage
      const built = (OM.BUILTIN_SONGS || []).map((s) => Object.assign({ builtin: true, size: 0, added: 0, fileName: '' }, s));
      this.tracks = built.concat(this.tracks.filter((t) => !built.some((b) => b.id === t.id)));
      if (this.lastId && this.tracks.some((t) => t.id === this.lastId)) this.current = this.lastId;
      this.setupMediaKeys();
      this.changed();
    }
    savePrefs() { savePrefs({ volume: this.volume, shuffle: this.shuffle, repeat: this.repeat, lastId: this.current }); }
    changed() { if (this.onChange) this.onChange(); }
    fail(text) { if (this.onError) this.onError(text); this.changed(); }
    get track() { return this.tracks.find((t) => t.id === this.current) || null; }
    get time() { return this.audio ? this.audio.currentTime || 0 : 0; }
    get duration() { const d = this.audio && this.audio.duration; return isFinite(d) && d > 0 ? d : (this.track ? this.track.duration : 0); }

    /** How much room the browser says is used / available (bytes), or null. */
    async usage() {
      try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); return { used: e.usage || 0, quota: e.quota || 0 }; } } catch (e) { /* ignore */ }
      return null;
    }

    /** Copies audio files into storage. Resolves to { added, skipped: [reasons] }. */
    async add(fileList) {
      await this.ready;
      const files = Array.from(fileList || []);
      const skipped = [];
      let added = 0;
      const probe = this.audio || document.createElement('audio');
      for (const f of files) {
        const isAudio = (f.type && f.type.startsWith('audio/')) || AUDIO_EXT.test(f.name);
        if (!isAudio) { skipped.push(f.name + ' is not an audio file'); continue; }
        if (f.size > MAX_FILE) { skipped.push(f.name + ' is too big (over ' + fmtSize(MAX_FILE) + ')'); continue; }
        if (f.type && probe.canPlayType && probe.canPlayType(f.type) === '') { skipped.push(f.name + ' is a kind of audio this browser cannot play'); continue; }
        if (this.tracks.some((t) => t.fileName === f.name && t.size === f.size)) { skipped.push(f.name + ' is already in your list'); continue; }
        const duration = await readDuration(f);
        if (duration < 0) { skipped.push(f.name + ' could not be read as audio'); continue; }
        const tags = await readTags(f);
        const meta = {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
          name: (tags && tags.title) || f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled',
          artist: (tags && tags.artist) || '',
          fileName: f.name, type: f.type || 'audio/mpeg', size: f.size, duration, added: Date.now() + added
        };
        try {
          if (this.db) {
            const blob = new Blob([await f.arrayBuffer()], { type: meta.type });   // a real copy, not a link to the file
            const tx = this.db.transaction(['meta', 'blobs'], 'readwrite');
            tx.objectStore('blobs').put({ id: meta.id, blob });
            tx.objectStore('meta').put(meta);
            await txDone(tx);
          } else {
            this.memory.set(meta.id, f);
          }
          this.tracks.push(meta); added++;
        } catch (e) {
          const full = e && (e.name === 'QuotaExceededError' || /quota|full/i.test(e.message || ''));
          skipped.push(f.name + (full ? ' did not fit — the browser\'s storage for this game is full' : ' could not be saved (' + ((e && e.message) || 'storage error') + ')'));
          if (full) break;
        }
      }
      if (added && !this.current) { this.current = this.tracks[this.tracks.length - added].id; this.savePrefs(); }
      this.changed();
      return { added, skipped };
    }

    async remove(id) {
      await this.ready;
      const i = this.tracks.findIndex((t) => t.id === id);
      if (i < 0 || this.tracks[i].builtin) return false;      // songs that come with the game stay
      let resume = null;
      if (this.current === id) {
        const next = this.tracks[i + 1] || this.tracks[i - 1] || null;
        if (this.playing && next) resume = next.id;
        this.stop();
        this.current = next ? next.id : null;
      }
      this.tracks.splice(i, 1);
      this.history = this.history.filter((h) => h !== id);
      await this.drop(id);
      this.savePrefs(); this.changed();
      if (resume) await this.play(resume, true);
      return true;
    }
    async drop(id) {
      this.memory.delete(id);
      if (!this.db) return;
      try { const tx = this.db.transaction(['meta', 'blobs'], 'readwrite'); tx.objectStore('meta').delete(id); tx.objectStore('blobs').delete(id); await txDone(tx); } catch (e) { /* gone anyway */ }
    }
    async blobOf(id) {
      if (this.memory.has(id)) return this.memory.get(id);
      if (!this.db) return null;
      const row = await reqDone(this.db.transaction('blobs').objectStore('blobs').get(id));
      return row ? row.blob : null;
    }

    /** Starts a song (or the current one). Must follow a click or key press the first time — browsers insist. */
    async play(id, goingBack) {
      await this.ready;
      if (!this.audio) { this.fail('This browser cannot play audio.'); return; }
      if (!this.tracks.length) return;
      id = id || this.current || this.tracks[0].id;
      if (id !== this.current || !this.audio.src) {
        const meta = this.tracks.find((t) => t.id === id);
        if (!meta) return;
        let blob = null;
        if (!meta.builtin) {
          try { blob = await this.blobOf(id); } catch (e) { blob = null; }
          if (!blob) { this.fail('"' + meta.name + '" is missing from storage — remove it and add it again.'); return; }
        }
        if (this.url) URL.revokeObjectURL(this.url);
        this.url = blob ? URL.createObjectURL(blob) : null;
        if (this.current && this.current !== id && !goingBack) { this.history.push(this.current); if (this.history.length > 50) this.history.shift(); }
        this.current = id;
        this.audio.src = this.url || meta.src;
        this.savePrefs();
        this.mediaMeta(meta);
        if (this.onTrack) this.onTrack(meta);
      }
      try { await this.audio.play(); } catch (e) {
        if (e && e.name === 'NotAllowedError') this.fail('Press play once to start the music (the browser waits for a click).');
        else if (e && e.name !== 'AbortError') this.fail('That song could not be played.');
      }
      this.changed();
    }
    pause() { if (this.audio) this.audio.pause(); }
    toggle() { if (this.playing) this.pause(); else this.play(); }
    stop() {
      if (!this.audio) return;
      this.audio.pause();
      this.audio.removeAttribute('src'); this.audio.load();
      if (this.url) { URL.revokeObjectURL(this.url); this.url = null; }
      this.playing = false;
    }
    pickNext() {
      const n = this.tracks.length;
      if (!n) return null;
      const i = this.tracks.findIndex((t) => t.id === this.current);
      if (this.shuffle && n > 1) {
        const recent = new Set(this.history.slice(-Math.floor(n / 2)).concat([this.current]));
        const pool = this.tracks.filter((t) => !recent.has(t.id));
        const from = pool.length ? pool : this.tracks.filter((t) => t.id !== this.current);
        return from[Math.floor(Math.random() * from.length)].id;
      }
      if (i + 1 < n) return this.tracks[i + 1].id;
      return this.repeat === 'off' ? null : this.tracks[0].id;
    }
    next() { const id = this.pickNext() || (this.tracks[0] && this.tracks[0].id); if (id) return this.play(id); }
    prev() {
      if (this.time > 3) { this.audio.currentTime = 0; return this.play(); }
      while (this.history.length) {                 // the song played before this one
        const back = this.history.pop();
        if (back !== this.current && this.tracks.some((t) => t.id === back)) return this.play(back, true);
      }
      const i = this.tracks.findIndex((t) => t.id === this.current);
      const n = this.tracks.length;
      if (n) return this.play(this.tracks[(i - 1 + n) % n].id);
    }
    ended() {
      if (this.repeat === 'one') { this.audio.currentTime = 0; this.play(); return; }
      const id = this.pickNext();
      if (id) this.play(id); else { this.playing = false; this.audio.currentTime = 0; this.changed(); }
    }
    seek(fraction) { if (this.audio && this.duration) { this.audio.currentTime = clamp01(fraction) * this.duration; this.changed(); } }
    setVolume(v) { this.volume = clamp01(v); if (this.audio) this.audio.volume = this.volume; this.savePrefs(); this.changed(); }
    setShuffle(on) { this.shuffle = !!on; this.savePrefs(); this.changed(); }
    cycleRepeat() { this.repeat = this.repeat === 'all' ? 'one' : this.repeat === 'one' ? 'off' : 'all'; this.savePrefs(); this.changed(); }

    // ---- keyboard media keys / lock screen controls
    setupMediaKeys() {
      const ms = navigator.mediaSession;
      if (!ms || !ms.setActionHandler) return;
      const on = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) { /* not supported */ } };
      on('play', () => this.play()); on('pause', () => this.pause());
      on('nexttrack', () => this.next()); on('previoustrack', () => this.prev());
    }
    mediaMeta(meta) {
      try { if (navigator.mediaSession && window.MediaMetadata) navigator.mediaSession.metadata = new MediaMetadata({ title: meta.name, artist: meta.artist || '', album: 'Open Meadow' }); } catch (e) { /* ignore */ }
    }
    mediaState() { try { if (navigator.mediaSession) navigator.mediaSession.playbackState = this.playing ? 'playing' : 'paused'; } catch (e) { /* ignore */ } }
  }

  OM.Music = Music;
  OM.Music.fmtTime = fmtTime;
  OM.Music.fmtSize = fmtSize;
  OM.Music.readTags = readTags;
})();
