/* Open Meadow — engine/weather.js
 * Weather and atmosphere for the meadow.
 *
 * Weather: clear, cloudy, rain or a thunderstorm. It is picked from the world seed and the real clock (a new spell
 * every few minutes), so everybody in a multiplayer room sees the same sky without the server saying anything.
 * Changes fade in over about forty seconds. /weather (single player) forces one for ten minutes.
 *   - rain: falling streaks around the camera that stop on roofs, leaves and water and splash there; the ground
 *     darkens as it gets wet and dries slowly afterwards
 *   - clouds thicken, the sky greys, sunlight weakens, the haze closes in and the wind picks up (plants and leaves)
 *   - storms add lightning flashes and thunder that follows a moment later
 * Atmosphere (OM.Atmos, used by the terrain and plant shaders): distance haze that glows warm toward the sun and
 * low mist that lies in the valleys at dawn and in the rain.
 * Settings: effects 'realistic' or 'simple' (fewer raindrops, no splashes, no sun glow or mist), weather on or off. */
(function () {
  'use strict';
  const OM = window.OM;
  const KINDS = {
    clear: { rain: 0, cloud: 0, wind: 1, storm: 0 },
    cloudy: { rain: 0, cloud: 0.7, wind: 1.5, storm: 0 },
    rain: { rain: 0.75, cloud: 1, wind: 1.9, storm: 0 },
    storm: { rain: 1, cloud: 1, wind: 3, storm: 1 }
  };
  const SPELL_MS = 7 * 60 * 1000;            // a new weather every 7 real minutes (most of them clear)
  const RADIUS = 22, MAX_DROPS = 1600, SPLASHES = 260;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const approach = (v, to, step) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));

  // ------------------------------------------------------------------ the shared atmosphere (terrain + plant shaders)
  const Atmos = {
    uniforms: null,
    make() {
      if (!this.uniforms) {
        this.uniforms = {
          uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunFog: { value: new THREE.Color(1, 0.8, 0.6) },
          uScatter: { value: 0 }, uMist: { value: 0 }, uWet: { value: 0 }, uWind: { value: 1 }
        };
      }
      return this.uniforms;
    },
    /** GLSL declarations for a fragment shader. */
    PARS: 'uniform vec3 uSunDir;\nuniform vec3 uSunFog;\nuniform float uScatter;\nuniform float uMist;\nuniform float uWet;\n',
    /** Replaces three.js's fog: the same distance fog, tinted by sunlight when you look toward the sun, plus low mist.
     *  Needs the world position in `worldPos`. */
    fog(worldPos) {
      return `#ifdef USE_FOG
        float omFogF = smoothstep(fogNear, fogFar, vFogDepth);
        vec3 omView = normalize(${worldPos} - cameraPosition);
        float omSun = pow(max(dot(omView, uSunDir), 0.0), 5.0) * uScatter;
        float omMist = uMist * (1.0 - smoothstep(${OM.CONST.SEA - 1}.0, ${OM.CONST.SEA + 16}.0, ${worldPos}.y)) * smoothstep(3.0, 46.0, vFogDepth);
        omFogF = clamp(omFogF + omMist * (1.0 - omFogF) * 0.75, 0.0, 1.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(fogColor, uSunFog, omSun), omFogF);
      #endif`;
    }
  };

  // ------------------------------------------------------------------ the weather
  class Weather {
    /** o: { scene, world, audio, seed } */
    constructor(o) {
      Object.assign(this, o);
      this.kind = 'clear'; this.forced = null; this.realm = 'meadow'; this.forcedUntil = 0;
      this.rain = 0; this.cloud = 0; this.wind = 1; this.storm = 0; this.wet = 0; this.flash = 0; this.indoor = 0;
      this.enabled = true; this.quality = 'realistic';
      this.windAngle = Math.random() * Math.PI * 2;
      this.lightningT = rnd(6, 14); this.thunder = [];
      this.cols = new Map(); this.colsT = 0;
      this.buildRain();
    }
    buildRain() {
      const n = MAX_DROPS;
      this.drops = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), v: new Float32Array(n), hide: new Float32Array(n) };
      this.dropPos = new Float32Array(n * 6);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(this.dropPos, 3).setUsage(THREE.DynamicDrawUsage));
      g.setDrawRange(0, 0);
      this.rainMat = new THREE.LineBasicMaterial({ color: 0xaab8c8, transparent: true, opacity: 0.42, depthWrite: false });
      this.rainLines = new THREE.LineSegments(g, this.rainMat);
      this.rainLines.frustumCulled = false; this.rainLines.renderOrder = 5; this.rainLines.visible = false;
      this.scene.add(this.rainLines);
      this.splashPos = new Float32Array(SPLASHES * 3).fill(-9999);
      this.splashLife = new Float32Array(SPLASHES);
      this.splashNext = 0;
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(this.splashPos, 3).setUsage(THREE.DynamicDrawUsage));
      this.splashMat = new THREE.PointsMaterial({ color: 0xd8e4f0, size: 0.09, transparent: true, opacity: 0.7, depthWrite: false });
      this.splashes = new THREE.Points(sg, this.splashMat);
      this.splashes.frustumCulled = false; this.splashes.visible = false;
      this.scene.add(this.splashes);
      this.placed = false;
    }

    /** The weather for this stretch of real time: the same for everyone with the same seed. */
    scheduled(now) {
      const slot = Math.floor(now / SPELL_MS);
      let h = (Math.imul(slot ^ 0x5bd1e995, 0x27d4eb2d) ^ Math.imul((this.seed | 0) + 0x9e37, 0x165667b1)) >>> 0;
      h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0; h = (h ^ (h >>> 13)) >>> 0;
      const r = (h % 1000) / 1000;
      return r < 0.55 ? 'clear' : r < 0.75 ? 'cloudy' : r < 0.93 ? 'rain' : 'storm';
    }
    /** /weather: clear | cloudy | rain | storm for ten minutes, or 'auto'. Returns false for a name it does not know. */
    force(kind) {
      if (kind === 'auto') { this.forced = null; return true; }
      if (!KINDS[kind]) return false;
      this.forced = kind; this.forcedUntil = Date.now() + 10 * 60 * 1000;
      return true;
    }
    /** Fills in the weather at once (no fade), e.g. when a world opens. */
    settle() {
      const k = KINDS[this.target()];
      this.rain = k.rain; this.cloud = k.cloud; this.wind = k.wind; this.storm = k.storm; this.wet = k.rain > 0.3 ? 0.8 : 0;
    }
    target() {
      if (!this.enabled || this.realm !== 'meadow') return 'clear';
      if (this.forced && Date.now() > this.forcedUntil) this.forced = null;
      return this.forced || this.scheduled(Date.now());
    }

    /** The highest block in a column (rain stops on it). Cached for a second; the world changes slowly. */
    top(x, z, fromY) {
      const k = x * 65536 + z;
      let t = this.cols.get(k);
      if (t === undefined) {
        const W = this.world;
        t = -1;
        for (let y = Math.min(OM.CONST.CY - 1, fromY); y > 0; y--) if (W.getBlock(x, y, z) !== 0) { t = y + 1; break; }
        this.cols.set(k, t);
      }
      return t;
    }

    /** ctx: { cam (Vector3), sky, realm, underwater, daylight } */
    update(dt, ctx) {
      this.realm = ctx.realm;
      this.kind = this.target();
      const T = KINDS[this.kind], s = dt / 40;
      this.rain = approach(this.rain, T.rain, s); this.cloud = approach(this.cloud, T.cloud, s);
      this.wind = approach(this.wind, T.wind, s * 2); this.storm = approach(this.storm, T.storm, s);
      this.wet = this.rain > 0.2 ? approach(this.wet, 1, dt / 25) : approach(this.wet, 0, dt / 120);
      this.windAngle += dt * 0.01;
      this.colsT -= dt;
      if (this.colsT <= 0) { this.colsT = 1; this.cols.clear(); }
      const cam = ctx.cam;
      const above = this.top(Math.floor(cam.x), Math.floor(cam.z), Math.floor(cam.y) + 40);
      this.indoor = approach(this.indoor, above > cam.y + 0.5 ? 1 : 0, dt * 2);
      this.updateLightning(dt, ctx);
      this.updateRain(dt, ctx);
      if (this.audio && this.audio.setRain) this.audio.setRain(ctx.underwater > 0.5 ? 0 : this.rain, this.storm, this.indoor);
    }
    updateLightning(dt, ctx) {
      this.flash = Math.max(0, this.flash - dt * 3.2);
      for (let i = this.thunder.length - 1; i >= 0; i--) {
        if ((this.thunder[i].t -= dt) <= 0) { if (this.audio && this.audio.thunder) this.audio.thunder(this.thunder[i].near); this.thunder.splice(i, 1); }
      }
      if (this.storm < 0.6) return;
      this.lightningT -= dt;
      if (this.lightningT > 0) return;
      this.lightningT = rnd(7, 22);
      const dist = rnd(0.2, 1);                                   // how far away: further means dimmer and later
      this.flash = 1.2 - dist * 0.6;
      this.flicker = Math.random() < 0.6;
      this.thunder.push({ t: 0.4 + dist * 3.2, near: dist < 0.4 });
    }
    /** How bright the lightning is right now (flickers once or twice). */
    flashLevel() { return this.flash <= 0 ? 0 : this.flicker && this.flash > 0.55 && this.flash < 0.8 ? this.flash * 0.25 : this.flash; }

    updateRain(dt, ctx) {
      const want = ctx.realm === 'meadow' && ctx.underwater < 0.5 ? this.rain : 0;
      const real = this.quality !== 'simple';
      const n = Math.floor((real ? MAX_DROPS : 450) * want);
      const D = this.drops, cam = ctx.cam;
      this.rainLines.visible = n > 0;
      this.splashes.visible = real && n > 0;
      if (!n) { this.placed = false; return; }
      const wx = Math.cos(this.windAngle) * this.wind * 1.4, wz = Math.sin(this.windAngle) * this.wind * 1.4;
      const spawn = (i, anyHeight) => {
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * RADIUS;
        D.x[i] = cam.x + Math.cos(a) * r; D.z[i] = cam.z + Math.sin(a) * r;
        D.y[i] = anyHeight ? cam.y + rnd(-10, 20) : cam.y + rnd(12, 22);
        D.v[i] = rnd(17, 23); D.hide[i] = 0;
      };
      if (!this.placed) { for (let i = 0; i < MAX_DROPS; i++) spawn(i, true); this.placed = true; }
      const P = this.dropPos, light = 0.35 + 0.65 * ctx.daylight;
      this.rainMat.color.setRGB(0.62 * light + 0.3 * this.flashLevel(), 0.7 * light + 0.3 * this.flashLevel(), 0.8 * light + 0.3 * this.flashLevel());
      this.rainMat.opacity = 0.18 + 0.3 * want;
      for (let i = 0; i < n; i++) {
        if (D.hide[i] > 0) { D.hide[i] -= dt; if (D.hide[i] <= 0) spawn(i); P.fill(-9999, i * 6, i * 6 + 6); continue; }
        D.x[i] += wx * dt; D.z[i] += wz * dt; D.y[i] -= D.v[i] * dt;
        const dx = D.x[i] - cam.x, dz = D.z[i] - cam.z;
        if (dx * dx + dz * dz > RADIUS * RADIUS * 1.2 || D.y[i] < cam.y - 14) { spawn(i); }
        const floor = this.top(Math.floor(D.x[i]), Math.floor(D.z[i]), Math.floor(cam.y) + 24);
        if (floor > D.y[i] + 1.5) { D.hide[i] = rnd(0.1, 0.5); P.fill(-9999, i * 6, i * 6 + 6); continue; }   // under a roof or in a cave
        if (D.y[i] <= floor) {
          if (real && floor > 0) this.splash(D.x[i], floor + 0.03, D.z[i]);
          spawn(i);
        }
        const len = 0.45 + D.v[i] * 0.025, k = len / D.v[i];
        const o = i * 6;
        P[o] = D.x[i]; P[o + 1] = D.y[i]; P[o + 2] = D.z[i];
        P[o + 3] = D.x[i] - wx * k; P[o + 4] = D.y[i] + len; P[o + 5] = D.z[i] - wz * k;
      }
      const g = this.rainLines.geometry;
      g.setDrawRange(0, n * 2);
      g.attributes.position.needsUpdate = true;
      if (real) {
        const S = this.splashPos;
        for (let i = 0; i < SPLASHES; i++) if (this.splashLife[i] > 0 && (this.splashLife[i] -= dt) <= 0) S[i * 3 + 1] = -9999;
        this.splashes.geometry.attributes.position.needsUpdate = true;
      }
    }
    splash(x, y, z) {
      const i = this.splashNext, S = this.splashPos;
      this.splashNext = (i + 1) % SPLASHES;
      S[i * 3] = x + rnd(-0.05, 0.05); S[i * 3 + 1] = y; S[i * 3 + 2] = z + rnd(-0.05, 0.05);
      this.splashLife[i] = rnd(0.08, 0.18);
    }

    /** One line for F3 and /weather. */
    describe() {
      return this.kind + (this.forced ? ' (forced)' : '') + ' · rain ' + Math.round(this.rain * 100) + '% · clouds ' + Math.round(this.cloud * 100) + '% · wind ' + this.wind.toFixed(1);
    }
  }

  OM.Atmos = Atmos;
  OM.Weather = Weather;
  OM.Weather.KINDS = KINDS;
})();
