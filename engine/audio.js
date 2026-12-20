/* Open Meadow — engine/audio.js
 * Small synthesised sound layer (Web Audio, no sound files): footsteps and
 * block sounds per material, splashes, a breeze bed, birdsong by day and a
 * bee buzz that swells when bees fly near you. Started from a user gesture,
 * as browsers require. Every call is a safe no-op if audio is unavailable.
 *
 * The PS5 controller's own speaker: plugged in with a USB cable, a DualSense is an ordinary sound device, so the
 * close-up sounds (breaking, placing, hits, getting hurt, picking up) can play from it while the world and the music
 * stay on the normal speakers. A second AudioContext is pointed at it with setSinkId (Chrome, Edge, Opera). Browsers
 * only show sound devices' names after the microphone permission was given once, so findPadSpeaker(true) asks for
 * it; the microphone is closed again at once and never recorded. Over Bluetooth the controller has no sound device
 * a browser can use, so the sounds simply stay on the normal speakers. */
(function () {
  'use strict';
  const OM = window.OM;
  const rnd = (a, b) => a + Math.random() * (b - a);

  const MATERIAL = {
    grass: { type: 'lowpass', f: 900, q: 0.7, dur: 0.09, gain: 0.32 },
    gravel: { type: 'bandpass', f: 1300, q: 0.8, dur: 0.1, gain: 0.4 },
    sand: { type: 'highpass', f: 1800, q: 0.5, dur: 0.11, gain: 0.22 },
    stone: { type: 'bandpass', f: 2100, q: 1.4, dur: 0.06, gain: 0.42 },
    wood: { type: 'bandpass', f: 520, q: 1.6, dur: 0.08, gain: 0.5, tone: 170 },
    leaves: { type: 'highpass', f: 2600, q: 0.6, dur: 0.1, gain: 0.25 },
    glass: { type: 'highpass', f: 3200, q: 2, dur: 0.07, gain: 0.3, tone: 1900 },
    small: { type: 'lowpass', f: 1200, q: 0.6, dur: 0.35, gain: 0.35 }
  };

  const PAD_NAME = /dualsense|wireless controller|dualshock|054c:/i;
  const PAD_KINDS = new Set(['hit', 'break', 'place', 'hurt', 'pop']);   // the close-up sounds the controller plays
  const noiseBuffer = (c) => {
    const len = c.sampleRate * 2, b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return b;
  };

  class AudioFX {
    constructor() {
      this.ctx = null; this.master = null; this.noise = null;
      this.volume = 0.6; this.started = false; this.birdTimer = 3; this.muffle = null;
      // the controller speaker: wanted (the setting), state 'off' | 'none' (not found) | 'blocked' | 'on'
      this.pad = { want: false, volume: 0.8, state: 'off', ctx: null, gain: null, noise: null, id: '', label: '', busy: null };
      this.main = { c: null, out: null, noise: null };
    }
    /** Can this browser send sound to a chosen device at all? */
    static padSupported() {
      const AC = window.AudioContext || window.webkitAudioContext;
      return !!(AC && AC.prototype && typeof AC.prototype.setSinkId === 'function' && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices);
    }
    /** Looks for the controller's speaker; ask = may show the browser's microphone question (needs a click).
     *  Resolves to the new state. */
    findPadSpeaker(ask) {
      if (this.pad.busy) return this.pad.busy;
      this.pad.busy = this._findPad(ask).finally(() => { this.pad.busy = null; });
      return this.pad.busy;
    }
    async _findPad(ask) {
      const P = this.pad;
      if (!AudioFX.padSupported()) return this._padState('none');
      const outputs = async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      let list = await outputs().catch(() => []);
      if (ask && !list.some((d) => d.label)) {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: true });
          s.getTracks().forEach((t) => t.stop());            // only needed so the device names show; nothing is recorded
        } catch (e) { return this._padState('blocked'); }
        list = await outputs().catch(() => []);
      }
      const dev = (window.OM_TEST_PAD_SINK ? list.find((d) => d.deviceId === window.OM_TEST_PAD_SINK.id) : null) ||
                  list.find((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && PAD_NAME.test(d.label));
      if (!dev) { this._closePad(); return this._padState(list.some((d) => d.label) ? 'none' : 'blocked'); }
      if (P.ctx && P.id === dev.deviceId) return this._padState('on');
      this._closePad();
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        const c = new AC();
        await c.setSinkId(dev.deviceId);
        P.gain = c.createGain(); P.gain.gain.value = P.volume; P.gain.connect(c.destination);
        P.noise = noiseBuffer(c);
        P.ctx = c; P.id = dev.deviceId; P.label = (window.OM_TEST_PAD_SINK && window.OM_TEST_PAD_SINK.label) || dev.label;
        if (c.state === 'suspended') c.resume().catch(() => {});
        return this._padState('on');
      } catch (e) {
        console.warn('[OpenMeadow] controller speaker:', e);
        this._closePad();
        return this._padState('none');
      }
    }
    _padState(s) { this.pad.state = s; if (this.onPadChange) this.onPadChange(s); return s; }
    _closePad() {
      const P = this.pad;
      if (P.ctx) { try { P.ctx.close(); } catch (e) { /* ignore */ } }
      P.ctx = P.gain = P.noise = null; P.id = ''; P.label = '';
    }
    /** The setting: on = use the controller speaker when one is plugged in (looks without asking), off = never. */
    setPadSpeaker(on, volume) {
      const P = this.pad;
      if (typeof volume === 'number') { P.volume = volume; if (P.gain) P.gain.gain.setTargetAtTime(volume, P.ctx.currentTime, 0.05); }
      if (on === P.want) return;
      P.want = on;
      if (!on) { this._closePad(); this._padState('off'); return; }
      if (!this._watching && navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
        this._watching = true;      // plugging the controller in or out: look again
        navigator.mediaDevices.addEventListener('devicechange', () => { if (this.pad.want) this.findPadSpeaker(false); });
      }
      this.findPadSpeaker(false);
    }
    padOn() { return !!(this.pad.ctx && this.pad.state === 'on' && this.pad.ctx.state === 'running'); }
    /** A short chime from the controller speaker, so the player can hear where it is. */
    testPad() {
      if (!this.pad.ctx) return false;
      if (this.pad.ctx.state === 'suspended') this.pad.ctx.resume().catch(() => {});
      const bus = this.padBus();
      [660, 880, 1320].forEach((f, i) => setTimeout(() => { try { this.tone(f, 0.16, 'sine', 0.3, null, bus); } catch (e) { /* ignore */ } }, i * 120));
      return true;
    }
    padBus() { const P = this.pad; return { c: P.ctx, out: P.gain, noise: P.noise }; }
    unlock() {
      try {
        if (!this.ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return;
          this.ctx = new AC();
          this.muffle = this.ctx.createBiquadFilter();
          this.muffle.type = 'lowpass'; this.muffle.frequency.value = 20000;
          this.master = this.ctx.createGain();
          this.master.gain.value = this.volume;
          this.muffle.connect(this.master);
          this.master.connect(this.ctx.destination);
          this.noise = noiseBuffer(this.ctx);
        }
        this.main = { c: this.ctx, out: this.muffle, noise: this.noise };
        if (this.ctx.state === 'suspended') this.ctx.resume();
        if (this.pad.ctx && this.pad.ctx.state === 'suspended') this.pad.ctx.resume().catch(() => {});
        if (!this.started) this.startAmbient();
      } catch (e) { console.warn('[OpenMeadow] audio unavailable:', e); this.ctx = null; }
    }
    setVolume(v) {
      this.volume = v;
      if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
    }
    out() { return this.muffle; }
    burst(m, scale, bus) {
      const B = bus || this.main, c = B.c, t = c.currentTime;
      const src = c.createBufferSource();
      src.buffer = B.noise;
      src.playbackRate.value = rnd(0.85, 1.15);
      const f = c.createBiquadFilter();
      f.type = m.type; f.frequency.value = m.f * rnd(0.85, 1.15); f.Q.value = m.q;
      const g = c.createGain();
      const dur = m.dur * scale, peak = m.gain * (scale > 1 ? 1.2 : 1);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(B.out);
      src.start(t, Math.random() * 1.5, dur + 0.05);
      if (m.tone) this.tone(m.tone * rnd(0.9, 1.1), dur * 0.8, 'triangle', m.gain * 0.35, null, B);
    }
    tone(freq, dur, type, gain, slide, bus) {
      const B = bus || this.main, c = B.c, t = c.currentTime;
      const o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(B.out);
      o.start(t); o.stop(t + dur + 0.05);
    }
    play(kind, material) {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const m = MATERIAL[material] || MATERIAL.stone;
      // close-up sounds come out of the controller when its speaker is in use (louder there: it is a tiny speaker)
      const pad = PAD_KINDS.has(kind) && this.padOn(), B = pad ? this.padBus() : this.main, k = pad ? 1.6 : 1;
      if (pad) this.padPlayed = (this.padPlayed || 0) + 1;
      try {
        if (kind === 'step') this.burst(m, 1, B);
        else if (kind === 'hit') this.burst(m, 0.6, B);
        else if (kind === 'break') { this.burst(m, 2.2, B); this.burst(m, 1.2, B); }
        else if (kind === 'place') { this.burst(MATERIAL.gravel, 0.8, B); this.burst(m, 1, B); }
        else if (kind === 'splash') { this.burst(MATERIAL.small, material === 'big' ? 2 : 1, B); this.burst({ type: 'highpass', f: 2500, q: 0.4, dur: 0.25, gain: 0.15 }, 1, B); }
        else if (kind === 'hurt') this.tone(240, 0.18, 'square', 0.12 * k, 150, B);
        else if (kind === 'pop') this.tone(rnd(700, 900), 0.07, 'sine', 0.12 * k, 1400, B);
      } catch (e) { /* ignore audio glitches */ }
    }
    startAmbient() {
      const c = this.ctx;
      const src = c.createBufferSource();
      src.buffer = this.noise; src.loop = true;
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420;
      this.windGain = c.createGain(); this.windGain.gain.value = 0.045;
      const lfo = c.createOscillator(); lfo.frequency.value = 0.07;
      const lg = c.createGain(); lg.gain.value = 0.025;
      lfo.connect(lg); lg.connect(this.windGain.gain);
      src.connect(f); f.connect(this.windGain); this.windGain.connect(this.out());
      src.start(); lfo.start();
      const bf = c.createBiquadFilter(); bf.type = 'bandpass'; bf.frequency.value = 620; bf.Q.value = 1.3;
      this.buzzGain = c.createGain(); this.buzzGain.gain.value = 0;
      for (const fr of [188, 196]) {
        const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fr;
        const vib = c.createOscillator(); vib.frequency.value = rnd(5, 8);
        const vg = c.createGain(); vg.gain.value = 6;
        vib.connect(vg); vg.connect(o.frequency);
        o.connect(bf); o.start(); vib.start();
      }
      bf.connect(this.buzzGain); this.buzzGain.connect(this.out());
      this.started = true;
    }
    /** Rain on the leaves (a hiss), heavier in a storm, softer under a roof. Built the first time it rains. */
    setRain(level, storm, indoor) {
      if (!this.ctx || !this.started || this.ctx.state !== 'running') return;
      const c = this.ctx, t = c.currentTime;
      if (!this.rainGain) {
        if (level <= 0.001) return;
        const src = c.createBufferSource(); src.buffer = this.noise; src.loop = true;
        const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
        this.rainFilter = c.createBiquadFilter(); this.rainFilter.type = 'lowpass'; this.rainFilter.frequency.value = 7000;
        this.rainGain = c.createGain(); this.rainGain.gain.value = 0;
        src.connect(hp); hp.connect(this.rainFilter); this.rainFilter.connect(this.rainGain); this.rainGain.connect(this.out());
        const low = c.createBufferSource(); low.buffer = this.noise; low.loop = true; low.playbackRate.value = 0.5;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260;
        this.rumbleGain = c.createGain(); this.rumbleGain.gain.value = 0;
        low.connect(lp); lp.connect(this.rumbleGain); this.rumbleGain.connect(this.out());
        src.start(); low.start();
      }
      this.rainLevel = level;
      this.rainGain.gain.setTargetAtTime(level * (0.07 + 0.05 * storm) * (1 - indoor * 0.55), t, 0.4);
      this.rainFilter.frequency.setTargetAtTime(indoor > 0.5 ? 1500 : 7000, t, 0.4);   // muffled under a roof
      this.rumbleGain.gain.setTargetAtTime(storm * 0.05, t, 0.6);
    }
    /** A thunderclap: a crack when it is close, then a long low rumble. */
    thunder(near) {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const c = this.ctx, t = c.currentTime;
      const roll = (f, peak, dur, delay, rate) => {
        const src = c.createBufferSource(); src.buffer = this.noise; src.playbackRate.value = rate;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = f;
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, t + delay);
        g.gain.exponentialRampToValueAtTime(peak, t + delay + 0.06);
        g.gain.exponentialRampToValueAtTime(peak * 0.5, t + delay + dur * 0.3);
        g.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur);
        src.connect(lp); lp.connect(g); g.connect(this.out());
        src.start(t + delay, Math.random(), dur + 0.1);
      };
      if (near) roll(2600, 0.5, 0.5, 0, 1);
      roll(340, near ? 0.75 : 0.45, rnd(2.6, 4.2), near ? 0.05 : 0, 0.45);
      roll(150, 0.4, rnd(3, 5), 0.3, 0.3);
    }
    chirp() {
      const base = rnd(2300, 4200), notes = 2 + Math.floor(Math.random() * 4);
      const c = this.ctx;
      for (let i = 0; i < notes; i++) {
        const t = c.currentTime + i * rnd(0.09, 0.16);
        const o = c.createOscillator(), g = c.createGain();
        const f0 = base * rnd(0.85, 1.2);
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f0 * rnd(1.15, 1.6), t + 0.07);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.035, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
        o.connect(g); g.connect(this.out());
        o.start(t); o.stop(t + 0.12);
      }
    }
    /** env: { daylight, underwater (0..1), beeDist, paused } */
    update(dt, env) {
      if (!this.ctx || !this.started || this.ctx.state !== 'running') return;
      const t = this.ctx.currentTime;
      this.master.gain.setTargetAtTime(env.paused ? this.volume * 0.25 : this.volume, t, 0.2);
      this.muffle.frequency.setTargetAtTime(env.underwater > 0.5 ? 650 : 20000, t, 0.15);
      this.windGain.gain.setTargetAtTime(env.underwater > 0.5 ? 0.012 : 0.045, t, 0.3);
      const bd = env.beeDist;
      const buzz = bd < 6 ? Math.pow(1 - bd / 6, 2) * 0.05 : 0;
      this.buzzGain.gain.setTargetAtTime(env.paused ? 0 : buzz, t, 0.1);
      if (!env.paused && env.daylight > 0.3 && env.underwater < 0.5 && !(this.rainLevel > 0.2)) {   // birds keep quiet in the rain
        this.birdTimer -= dt;
        if (this.birdTimer <= 0) { this.birdTimer = rnd(2.5, 8); this.chirp(); }
      }
    }
  }

  OM.AudioFX = AudioFX;
})();
