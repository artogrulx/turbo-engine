/* Open Meadow — main.js
 * Boot sequence, the single game state machine, input routing, pointer lock,
 * HUD, settings, saving and the main loop.
 *
 * Start-up / pointer-lock design (the cause of the old "Start Game does
 * nothing" bug was competing start handlers and pointer-lock listeners):
 *   - exactly ONE state variable (G.state): loading → menu → playing ⇄ paused,
 *     playing ⇄ inventory, playing → dead
 *   - exactly ONE pointerlockchange listener; it only ever moves
 *     playing → paused (when the browser releases the mouse)
 *   - Start / Resume switch to "playing" immediately and THEN request the lock
 *     inside the same click handler (the browser requires a user gesture).
 *     If the browser refuses (Chrome's re-lock cooldown after Esc, iframes,
 *     unsupported Linux options...), the game keeps running and asks for one
 *     more click on the view, instead of silently staying on the menu.
 *   - hidden screens use display:none so they can neither swallow clicks
 *     nor be re-triggered by Space/Enter through keyboard focus.          */
(function () {
  'use strict';
  const OM = (window.OM = window.OM || {});
  const $ = (id) => document.getElementById(id);
  const STEP = 1 / 120;
  const SAVE_KEY = 'openmeadow.save.v1', SETTINGS_KEY = 'openmeadow.settings.v1', SEED_KEY = 'openmeadow.newseed';
  const HID_ASKED = 'openmeadow.hid.asked', HID_LATER = 'openmeadow.hid.later';   // the PS controller permission card
  const NEW_MOBS = 'openmeadow.newmobs';   // the Mobs choice for the next new world ('off' = no animals or monsters)
  const MODE_KEY = 'openmeadow.mode';   // the last game mode chosen (a new world starts in it)
  const MP_SAVE = 'openmeadow.mpsave.v1:'; // multiplayer keeps only the inventory locally; the world itself lives on the server
  const DEFAULTS = {
    renderDistance: 6, shadows: 'high', vegetation: 'high', sensitivity: 1, fov: 75,
    invertY: false, autoJump: true, viewBob: true, dayCycle: true, volume: 0.6, resolution: 1, fancyLeaves: true,
    touch: 'auto',  // on-screen touch controls: 'auto' (detect a touch screen), 'on' or 'off'
    padSensitivity: 1, padVibration: true,  // game controllers (engine/gamepad.js): look speed and rumble
    padEffects: true,                       // PlayStation light bar and adaptive triggers (engine/hidpad.js)
    effects: 'realistic', weather: true,    // engine/weather.js: rain, storms, sun haze and mist ('simple' = lighter on slow computers)
    padSpeaker: true, padSpeakerVolume: 0.8 // close-up sounds from the PS5 controller's speaker when it is plugged in (engine/audio.js)
  };
  const NO_INPUT = { forward: false, back: false, left: false, right: false, jump: false, sneak: false, sprint: false };
  const GAME_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'KeyW', 'KeyA', 'KeyS', 'KeyD',
    'ShiftLeft', 'ShiftRight', 'KeyC', 'KeyE', 'Slash', 'Quote', 'Backquote', 'Enter']);

  const store = {
    get(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    remove(k) { try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };

  const G = {
    state: 'boot', settings: null, renderer: null, scene: null, camera: null, textures: null, materials: null,
    world: null, water: null, sky: null, nature: null, wildlife: null, player: null, inventory: null, interaction: null, audio: null,
    seed: 0, save: null, spawn: null, startPos: null, started: false, ready: false,
    mp: null, remote: null, mpCfg: null, mpLostShown: false,
    time: 0, acc: 0, lastT: 0, underwater: 0, lockFailures: 0, lastUnlock: 0, lockHintTimer: 0,
    debug: false, frames: 0, fpsTime: 0, fps: 0, hudTimer: 0, saveTimer: 0, confirmNew: false, pixelScale: 1,
    fog: { near: 50, far: 100, color: null },
    input: { keys: new Set(), mouseLeft: false, mouseRight: false, leftPressed: false, rightPressed: false, middlePressed: false, sprintTap: 0, sprintLatch: false }
  };
  OM.game = G; // handy for debugging from the console

  // ---------------------------------------------------------------- helpers
  function show(id, on) { const el = $(id); if (el) el.classList.toggle('hidden', !on); }
  function toast(msg, ms) {
    const box = $('toasts');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, ms || 2200);
  }
  function setLoading(p, text) {
    const bar = $('loading-bar');
    if (bar) bar.style.width = `${Math.round(p * 100)}%`;
    if (text) { const t = $('loading-text'); if (t) t.textContent = text; }
  }
  /** Full-screen message. `mp` adds the "Play single-player instead" button (used for multiplayer problems). */
  function showError(title, text, mp) {
    show('loading-screen', false);
    show('menu-screen', false);
    show('mp-screen', false);
    const box = $('error-screen');
    if (!box) return;
    $('error-title').textContent = title;
    $('error-text').textContent = text;
    show('btn-error-solo', !!mp);
    $('btn-error-reload').textContent = mp ? 'Try again' : 'Reload';
    box.classList.remove('hidden');
  }
  function fatal(title, err) {
    console.error('[OpenMeadow]', title, err);
    showError(title, err ? String(err && err.stack ? err.stack : err) : '', false);
  }
  let lastErrorToast = 0;
  function reportError(err) {
    console.error('[OpenMeadow] runtime error:', err);
    const now = performance.now();
    if (now - lastErrorToast > 4000) { lastErrorToast = now; toast(`Error: ${err && err.message ? err.message : err}`, 4000); }
  }

  function loadSettings() {
    let s = {};
    try { s = JSON.parse(store.get(SETTINGS_KEY) || '{}') || {}; } catch (e) { s = {}; }
    // the Windows app has the computer to itself: its first start uses a longer view distance
    if (window.OM_DESKTOP && !Object.keys(s).length) s = { renderDistance: 10 };
    return Object.assign({}, DEFAULTS, s);
  }
  function saveSettings() { store.set(SETTINGS_KEY, JSON.stringify(G.settings)); }
  function loadSave() {
    try {
      const raw = store.get(SAVE_KEY);
      if (!raw) return null;
      const d = JSON.parse(raw);
      return d && d.version === 1 && typeof d.seed === 'number' ? d : null;
    } catch (e) { console.warn('[OpenMeadow] save could not be read, starting fresh', e); return null; }
  }
  const plantDistanceFor = (s) => Math.min(s.renderDistance, { low: 2, medium: 3, high: 4 }[s.vegetation] || 4);

  // ------------------------------------------------------------------ boot
  function boot() {
    window.addEventListener('error', (e) => { if (G.state !== 'boot') reportError(e.error || e.message); });
    window.addEventListener('unhandledrejection', (e) => reportError(e.reason));
    if (!window.THREE) {
      fatal('Three.js could not be loaded', 'The 3D library is fetched from a CDN (jsDelivr / unpkg). Check your internet connection and reload the page.');
      return;
    }
    const missing = ['Noise', 'Blocks', 'Textures', 'TerrainGen', 'Mesher', 'World', 'Water', 'Sky', 'Nature', 'Wildlife', 'Player', 'Interaction', 'AudioFX', 'Net', 'RemotePlayers', 'MpUI', 'Inventory', 'Crafting', 'Furnaces', 'Mobs', 'Realms', 'Chests', 'Crops', 'Trades', 'Boats', 'Touch', 'Companion', 'Messenger', 'Music', 'Pad', 'HidPad']
      .filter((k) => !OM[k]);
    if (missing.length) {
      fatal('Some game files did not load', `Missing modules: ${missing.join(', ')}. If the game was just updated, your browser may be mixing the new page with older cached files — refresh with Ctrl+Shift+R (Cmd+Shift+R on a Mac). Otherwise make sure the engine/ folder sits next to index.html.`);
      return;
    }
    const solo = $('btn-error-solo');
    if (solo) solo.addEventListener('click', leaveMultiplayer);
    G.settings = loadSettings();
    try { initRenderer(); } catch (e) { fatal('WebGL is not available', e); return; }
    setLoading(0.03, 'Painting textures…');
    setTimeout(() => {
      try { initGame(); } catch (e) { fatal('The game failed to start', e); }
    }, 30);
  }

  function initRenderer() {
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.autoClear = false;
    renderer.info.autoReset = false; // count both render passes (world + held item) in the F3 stats
    renderer.shadowMap.enabled = G.settings.shadows !== 'off';
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.id = 'game-canvas';
    $('canvas-host').appendChild(renderer.domElement);
    G.renderer = renderer;
    G.scene = new THREE.Scene();
    G.camera = new THREE.PerspectiveCamera(G.settings.fov, window.innerWidth / window.innerHeight, 0.05, 1500);
    G.camera.rotation.order = 'YXZ';
    applyResolution();
  }

  function createMaterials() {
    const common = Object.assign({ uTime: { value: 0 }, uCaustics: { value: 1 } }, OM.Atmos.make());   // + sun haze, mist, wetness, wind
    const make = (cutout) => {
      const m = new THREE.MeshLambertMaterial({ map: G.textures.block.texture, vertexColors: true, alphaTest: cutout ? 0.5 : 0 });
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, common);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aWet;\nattribute float aLamp;\nuniform float uTime;\nuniform float uWind;\nvarying float vWet;\nvarying float vGlow;\nvarying float vLamp;\nvarying vec3 vOmWorld;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vec4 omWp = modelMatrix * vec4(transformed, 1.0);
            float omSway = step(0.4, aWet) * (1.0 - step(0.75, aWet));
            transformed.x += sin(uTime * 1.7 * (0.7 + 0.3 * uWind) + omWp.x * 0.6 + omWp.y * 0.4) * 0.035 * uWind * omSway;
            transformed.z += cos(uTime * 1.3 * (0.7 + 0.3 * uWind) + omWp.z * 0.5 + omWp.y * 0.3) * 0.03 * uWind * omSway;
            vWet = step(0.75, aWet);
            vGlow = step(0.15, aWet) * (1.0 - step(0.4, aWet));
            vLamp = aLamp;
            vOmWorld = omWp.xyz;`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uCaustics;\n' + OM.Atmos.PARS + 'varying float vWet;\nvarying float vGlow;\nvarying float vLamp;\nvarying vec3 vOmWorld;')
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            if (vGlow > 0.5) {
              float shimmer = 0.9 + 0.1 * sin(vOmWorld.x * 3.1 + uTime * 1.3) * sin(vOmWorld.z * 2.7 - uTime * 0.9) + 0.05 * sin(uTime * 2.1 + vOmWorld.y * 5.0);
              totalEmissiveRadiance += diffuseColor.rgb * shimmer * 0.95;
            }
            totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.82, 0.58) * min(1.2, vLamp * vLamp * 7.5);   // glowlamps, lava and torches light up caves and nights (10x stronger since 8.1.14, capped below white)`)
          .replace('#include <fog_fragment>', `if (vWet > 0.5) {
              vec2 cp = vOmWorld.xz * 0.9 + vOmWorld.y * 0.3;
              float c1 = sin(cp.x * 2.1 + uTime * 1.3) * sin(cp.y * 2.3 - uTime * 1.1);
              float c2 = sin((cp.x + cp.y) * 1.7 - uTime * 1.6) * sin((cp.x - cp.y) * 1.9 + uTime * 0.9);
              float caust = pow(clamp(abs(c1 + c2) * 0.6, 0.0, 1.0), 3.0);
              gl_FragColor.rgb = gl_FragColor.rgb * vec3(0.8, 0.93, 0.96) + caust * 0.2 * uCaustics;
            }
            gl_FragColor.rgb *= 1.0 - 0.17 * uWet * (1.0 - vGlow) * (1.0 - step(0.02, vLamp));   // rain darkens the ground
            ${OM.Atmos.fog('vOmWorld')}`);
      };
      m.customProgramCacheKey = () => (cutout ? 'om-terrain-cutout-v4' : 'om-terrain-v4');
      return m;
    };
    return { opaque: make(false), cutout: make(true), water: null, common };
  }

  function initGame() {
    G.textures = OM.Textures.build(G.renderer);
    setLoading(0.08, 'Shaping the land…');
    const cfg = OM.Net.loadConfig();
    G.mpCfg = cfg;
    if (cfg.auto && cfg.server) connectThenStart(cfg);
    else startWorld(null, null);
  }

  /** Multiplayer: the server owns the world seed and the edit list, so connect FIRST and build the world from them. */
  /** Connects to the room. A free Render server may be asleep and refuse the first attempts while it starts, so for
   *  *.onrender.com the connection is retried for about 90 seconds; real refusals (room full, bad address) are not. */
  async function connectPatiently(cfg, host, slow) {
    const deadline = Date.now() + 90000;
    for (let attempt = 1; ; attempt++) {
      const net = new OM.Net(cfg);
      try {
        return { net, welcome: await net.connect(slow ? 30000 : 25000) };
      } catch (err) {
        if (!slow || (err && err.permanent) || Date.now() > deadline) throw err;
        setLoading(0.1, `Waking up ${host}… a free Render server needs about a minute (try ${attempt + 1})`);
        await new Promise((resolve) => setTimeout(resolve, 4000));
      }
    }
  }

  function connectThenStart(cfg) {
    const srv = OM.Net.normalizeServer(cfg.server);
    const host = srv ? srv.host : cfg.server;
    const slow = !!srv && OM.Net.isSlowStartHost(srv.host);
    setLoading(0.1, `Connecting to ${host}…${slow ? ' (a free Render server can take about a minute to wake up)' : ''}`);
    connectPatiently(cfg, host, slow).then(({ net, welcome }) => {
      try { startWorld(welcome, net); } catch (e) { fatal('The game failed to start', e); }
    }).catch((err) => showError('Could not join the multiplayer room', err && err.message ? err.message : String(err), true));
  }

  function startWorld(welcome, net) {
    const mp = welcome ? { net, id: welcome.id, room: welcome.room, host: net.server.host } : null;
    G.mp = mp;
    const save = mp ? null : loadSave();
    let seed;
    if (mp) seed = welcome.seed;
    else if (save) seed = save.seed;
    else {
      const pending = Number(store.get(SEED_KEY));
      seed = Number.isFinite(pending) && pending ? pending : (Math.random() * 2147483646 + 1) | 0;
      store.remove(SEED_KEY);
    }
    // creatures: chosen when the world was made (New World → Mobs); old saves and shared worlds have them
    G.mobsOn = mp ? true : save ? save.mobs !== false : store.get(NEW_MOBS) !== 'off';
    if (!mp && !save) store.remove(NEW_MOBS);
    G.save = save; G.seed = seed;
    G.fog.color = new THREE.Color();

    G.materials = createMaterials();
    G.world = new OM.World({
      seed, scene: G.scene, textures: G.textures, materials: G.materials,
      renderDistance: G.settings.renderDistance, plantDistance: plantDistanceFor(G.settings)
    });
    G.gens = { meadow: G.world.gen, ember: new OM.Realms.EmberGen(seed ^ 0x5eed), end: new OM.Realms.EndGen(seed ^ 0xe11d) };
    G.realm = 'meadow'; G.travel = null; G.portalT = 0; G.portalCool = 0; G.fade = 0; G.gatePos = null;
    G.endState = { bossDead: false, bossHealth: null }; G.endingTimer = -1;
    G.water = new OM.Water(G.world);
    G.world.water = G.water;
    G.materials.water = G.water.createMaterial(G.textures);
    G.sky = new OM.Sky(G.scene, { time: mp ? net.dayTime() : save && typeof save.time === 'number' ? save.time : 0.29 });
    G.weather = new OM.Weather({ scene: G.scene, world: G.world, audio: G.audio, seed });
    G.sky.weather = G.weather;
    G.nature = new OM.Nature(G.world, G.scene, G.textures);
    G.world.nature = G.nature;
    G.wildlife = new OM.Wildlife(G.world, G.scene, G.textures);
    G.player = new OM.Player(G.world);
    G.inventory = new OM.Inventory({
      hotbar: $('hotbar'), itemName: $('item-name'), screen: $('inventory-screen'), main: $('inv-main'), bar: $('inv-hotbar'),
      trash: $('inv-trash'), sortBtn: $('inv-sort'), tooltip: $('inv-tooltip'), cursor: $('cursor-stack'),
      title: $('inv-title'), craft: $('craft-area'), craftGrid: $('craft-grid'), craftResult: $('craft-result'),
      furnace: $('furnace-area'), furnIn: $('furn-in'), furnFuel: $('furn-fuel'), furnOut: $('furn-out'), furnFlame: $('furn-flame'), furnProg: $('furn-prog'),
      recipesBtn: $('inv-recipes'), recipePanel: $('recipe-panel'),
      creativePanel: $('creative-panel'), creativeGrid: $('creative-grid'), creativeSearch: $('creative-search'),
      armor: $('armor-col'), chestArea: $('chest-area'), chestGrid: $('chest-grid'), tradeArea: $('trade-area'), tradeList: $('trade-list'), tradeTip: $('trade-tip')
    });
    G.inventory.notify = (text) => toast(text);
    G.audio = new OM.AudioFX();
    G.interaction = new OM.Interaction({
      world: G.world, player: G.player, inventory: G.inventory, scene: G.scene, camera: G.camera,
      textures: G.textures, audio: G.audio, toast
    });
    G.interaction.onUse = (block, x, y, z) => {
      if (block === OM.B.CRAFTING_TABLE) openInventory('table');
      else if (block === OM.B.FURNACE) openInventory('furnace', OM.Furnaces.at(x, y, z));
      else if (block === OM.B.CHEST) openInventory('chest', OM.Chests.at(x, y, z));
      else if (block === OM.B.BED) sleepInBed(x, y, z);
    };
    G.interaction.onTrade = (m, tip) => openInventory('trade', { profession: m.profession, tip: 'Villager: ' + tip });
    G.player.armor = () => OM.Crafting.armorReduction(G.inventory.armor);
    G.player.onArmorHit = () => { for (const name of G.inventory.wearArmor(1)) toast('Your ' + name + ' broke'); };
    G.player.onHunger = (f) => { if (f === 6) toast('You are getting hungry — eat something (right-click with food)', 3200); };
    OM.Crops.attach(G.world);
    OM.Chests.lootKind = (x, y, z) => {
      if (G.realm === 'ember') { const g = G.gens.ember; return g.bastionNear && g.bastionNear(x, z, 20) ? 'bastion' : 'citadel'; }
      return y < 34 ? 'dungeon' : 'village';
    };
    G.mobs = new OM.Mobs(G.world, G.scene, { player: G.player, audio: G.audio, toast, give: (id, n) => G.interaction.give(id, n) });
    G.mobs.creatures = G.mobsOn;
    G.mobs.onBossDeath = () => { G.endState.bossDead = true; G.endState.bossHealth = null; G.endingTimer = 2.8; OM.Realms.openExit(G.world, G.mp ? G.mp.net : null); };
    G.interaction.mobs = G.mobs;
    G.boats = new OM.Boats(G.world, G.scene);
    G.boats.onBreak = () => { if (!G.player.creative) G.interaction.give(OM.I.BOAT, 1); };
    G.interaction.boats = G.boats;
    G.interaction.onPlaceBoat = (x, y, z, yaw) => G.boats.spawn(x, y, z, yaw);
    G.companion = new OM.Companion({
      world: G.world, scene: G.scene, player: G.player, inventory: G.inventory, sky: G.sky, mobs: G.mobs, gen: G.gens.meadow, audio: G.audio, toast,
      say: (text, stage) => OM.MpUI.chatAdd({ name: OM.Companion.NAME, color: ['#ffe08a', '#b8f08a', '#e8e8ff', '#c8b8ff', '#ff6a50'][stage] || '#ffe08a', text }),
      lit: () => playerLit(), realm: () => G.realm, spawn: () => G.spawn, bed: () => G.bedSpawn
    });
    G.interaction.companion = G.companion;
    G.companion.onJar = () => G.interaction.jarGlimmer();
    G.interaction.onRelease = () => G.companion.release(G.player.pos.x, G.player.pos.y, G.player.pos.z);
    G.handLight = new THREE.PointLight(0xffc878, 0, 13, 1.5);     // a glowlamp or lit lantern in your hand lights the way
    G.scene.add(G.handLight);
    G.interaction.onBoat = (b) => {
      G.boats.mount(b, G.player);
      toast(G.touch ? 'In the boat — the stick rows and steers, ⇩ steps out' : 'In the boat — W / S row, A / D steer, C steps out', 2600);
    };
    hookPlayer();

    OM.Furnaces.clear(); OM.Chests.clear(); OM.Chests.realm = 'meadow';
    if (mp) {
      setupMultiplayer(welcome, net);
      const ms = loadMpSave();
      if (!(ms && ms.seed === seed && G.inventory.deserialize(ms.inventory))) G.inventory.starterKit();
      else { OM.Furnaces.deserialize(ms.furnaces); OM.Chests.deserialize(ms.chests); G.boats.deserialize(ms.boats); G.companion.deserialize(ms.companion); }   // furnaces and chests are private to each player in a room (the server only knows blocks)
    } else if (save) {
      try { G.world.deserialize(save.world || {}); } catch (e) { console.warn('[OpenMeadow] world edits could not be restored', e); }
      if (!G.inventory.deserialize(save.inventory)) G.inventory.starterKit();
      if (save.realm && G.gens[save.realm] && save.realm !== 'meadow') setRealm(save.realm);
      G.gatePos = save.gatePos || null;
      if (save.end) G.endState = { bossDead: !!save.end.bossDead, bossHealth: save.end.bossHealth || null };
      OM.Furnaces.deserialize(save.furnaces);
      OM.Chests.deserialize(save.chests);
      G.boats.deserialize(save.boats);
      G.companion.deserialize(save.companion);
      G.bedSpawn = save.bedSpawn || null;
    } else G.inventory.starterKit();

    setMode((save && !mp && save.mode) || (mp && loadMpSave() && loadMpSave().mode) || store.get(MODE_KEY) || 'survival', true);

    G.spawn = G.world.gen.findSpawn();
    const sp = save && save.player;
    G.startPos = sp && isFinite(sp.x) && isFinite(sp.y) && isFinite(sp.z) ? { x: sp.x, y: sp.y, z: sp.z, exact: true } : spawnPoint();
    G.player.yaw = sp && isFinite(sp.yaw) ? sp.yaw : Math.random() * Math.PI * 2;
    G.player.pitch = sp && isFinite(sp.pitch) ? sp.pitch : -0.12;
    if (sp && isFinite(sp.health)) G.player.health = Math.max(1, Math.min(20, sp.health));
    if (sp && isFinite(sp.food)) G.player.food = Math.max(0, Math.min(20, sp.food));

    setupInput();
    setupUI();
    setupTouch();
    setupGamepad();
    setupHid();
    OM.MpUI.setEnabled(true);   // the chat box works alone too (/commands); in a room it also talks to everyone
    setupMessenger();
    setupMusic();
    applySettings(true);
    window.addEventListener('resize', onResize);
    onResize();
    setState('loading');
    setLoading(0.12, 'Growing the meadow…');
    requestAnimationFrame(loop);
  }

  function hookPlayer() {
    const P = G.player;
    P.onDamage = (amount, cause) => {
      const o = $('damage-overlay');
      o.classList.remove('flash'); void o.offsetWidth; o.classList.add('flash');
      G.audio.play('hurt');
      OM.Pad.rumble(Math.min(1, 0.35 + amount * 0.12), 140 + Math.min(260, amount * 40));
      G.hurtGlow = 0.35;                                   // the PlayStation light bar flashes red
      if (cause === 'drown') toast('You are running out of air!', 1200);
    };
    P.onDeath = (cause) => {
      const msg = {
        fall: 'You fell from a great height.', drown: 'You ran out of air.', void: 'You fell out of the world.',
        lava: 'You tried to swim in lava.', fire: 'You burned to a crisp.', mob: 'A creature got you.', blast: 'You were blown up.',
        arrow: 'You were shot by an arrow.', starve: 'You starved.', hollow: 'The Hollow Moth found you in the dark.',
        player: 'You were defeated by ' + (G.lastHitBy || 'another player') + '.'
      }[cause] || 'You blacked out.';
      if (cause === 'player' && G.mp && G.mp.net) G.mp.net.sendChat('☠ was defeated by ' + (G.lastHitBy || 'another player'));
      $('death-reason').textContent = msg;
      if (G.companion) G.companion.playerDied();
      if (cause === 'void') { respawn(); toast('You fell out of the world — back to the meadow.'); return; }
      setState('dead');
      if (isLocked()) document.exitPointerLock();
    };
    P.onSplash = (v) => G.audio.play('splash', v > 12 ? 'big' : 'small');
    P.onStep = (b) => { if (b) G.audio.play('step', OM.Blocks.defs[b].sound); };
    P.onLand = (dist, b) => { if (dist > 1.2 && b) G.audio.play('step', OM.Blocks.defs[b].sound); };
  }

  // ------------------------------------------------------- player placement
  function safeY(x, y, z) {
    const W = G.world, bx = Math.floor(x), bz = Math.floor(z);
    for (let yy = Math.max(1, Math.floor(y)); yy < OM.CONST.CY - 2; yy++) {
      if (W.isSolid(bx, yy, bz) || W.isSolid(bx, yy + 1, bz)) continue;
      const below = W.getBlock(bx, yy - 1, bz);
      if (below > 0 && OM.Blocks.SOLID[below] && W.getWater(bx, yy, bz) <= 0) return yy;
    }
    return W.topY(bx, bz) + 1;
  }
  function placePlayer(pos) {
    const P = G.player;
    G.pendingPlace = null;
    if (!G.world.isAreaReady(pos.x, pos.z)) {
      // the ground there is not loaded yet (respawning far from where you died, or coming home from another realm):
      // wait above the spot and settle on the real ground once it has loaded, instead of guessing a height inside it
      G.pendingPlace = { x: pos.x, y: pos.y, z: pos.z, exact: !!pos.exact, t: 0 };
      P.spawnAt(pos.x, Math.max(pos.y, OM.CONST.SEA + 2) + 1, pos.z);
      return;
    }
    if (pos.exact) {
      P.spawnAt(pos.x, pos.y, pos.z);
      if (!P.boxFree(pos.x, pos.y, pos.z, P.height)) P.spawnAt(pos.x, safeY(pos.x, pos.y, pos.z), pos.z);
    } else P.spawnAt(pos.x, safeY(pos.x, pos.y, pos.z), pos.z);
  }
  function respawn() {
    if (G.boats.riding) G.boats.dismount(G.player);
    G.player.resetVitals();
    G.interaction.resetMining();
    G.mobs.clear();
    G.travel = null; G.portalT = 0;
    if (G.realm === 'end') {                                  // a fall or a bite in the Void Isle only costs the walk back: you wake on the arrival platform
      const spot = OM.Realms.arriveEnd(G.world, null);
      G.player.spawnAt(spot.x, spot.y, spot.z); G.player.yaw = spot.yaw; G.player.pitch = -0.1;
      G.mobs.clear(); spawnBoss();
      return;
    }
    if (G.realm !== 'meadow') setRealm('meadow');
    const bed = G.bedSpawn && !G.mp && G.world.getBlock(G.bedSpawn.bx, G.bedSpawn.by, G.bedSpawn.bz);
    if (bed === OM.B.BED || bed < 0) placePlayer({ x: G.bedSpawn.bx + 0.5, y: G.bedSpawn.by + 1, z: G.bedSpawn.bz + 0.5, exact: true });   // wake by your bed
    else { if (G.bedSpawn && bed >= 0) { G.bedSpawn = null; toast('Your bed was missing, so you woke at the world spawn'); } placePlayer(spawnPoint()); }
    G.player.yaw = Math.random() * Math.PI * 2;
    G.player.pitch = -0.1;
  }

  // -------------------------------------------------------- state machine
  function setState(s) {
    G.state = s;
    show('loading-screen', s === 'loading');
    show('menu-screen', s === 'menu');
    show('pause-screen', s === 'paused');
    if (s === 'paused') show('pause-backup-row', !G.mp);
    show('death-screen', s === 'dead');
    show('hud', s === 'playing' || s === 'inventory' || s === 'chat');
    show('ending-screen', s === 'ending');
    if (s !== 'menu' && s !== 'paused') { show('settings-screen', false); show('controls-screen', false); show('mp-screen', false); show('music-screen', false); show('newworld-screen', false); show('ideas-screen', false); }
    document.body.classList.toggle('in-game', s === 'playing');
    if (s !== 'playing') { clearInput(); setLockHint(false); }
    if (s !== 'inventory' && G.inventory && G.inventory.isOpen) G.inventory.close();
    if (s !== 'chat') OM.MpUI.chatClose();
    if (G.interaction && s !== 'playing') G.interaction.resetMining();
    if (s === 'menu') {
      $('btn-start').textContent = G.started || G.save ? 'Continue' : 'Start Game';
      show('btn-new', !G.mp);
      show('menu-backup-row', !G.mp);
      show('btn-leave-mp', !!G.mp);
    }
    if (s === 'paused' && G.started) saveGame(true);
    if (G.hidOffer) G.hidOffer();
    if (G.autoUpdate) G.autoUpdate();
  }
  function clearInput() {
    const i = G.input;
    i.keys.clear(); i.mouseLeft = i.mouseRight = false; i.leftPressed = i.rightPressed = i.middlePressed = false; i.sprintLatch = false;
    if (OM.Touch) OM.Touch.reset();
  }

  // --------------------------------------------------------- pointer lock
  function canvas() { return G.renderer.domElement; }
  function isLocked() { return document.pointerLockElement === canvas(); }
  function lockSupported() { return typeof canvas().requestPointerLock === 'function'; }
  function fallbackMode() { return !lockSupported() || G.lockFailures >= 3; }
  /** Must be called from inside a click/keydown handler. */
  function requestLock() {
    if (isLocked() || G.touch || G.pad) return;        // touch screens and controllers look around without a captured mouse
    if (!lockSupported()) { setLockHint(true); return; }
    G.lockAttempt = (G.lockAttempt || 0) + 1;
    try {
      const p = canvas().requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(lockFailed);
    } catch (err) { lockFailed(err); }
    clearTimeout(G.lockHintTimer);
    G.lockHintTimer = setTimeout(() => { if (G.state === 'playing' && !isLocked()) setLockHint(true); }, 1200);
  }
  function lockFailed(err) {
    // Chrome reports one refusal twice (rejected promise + pointerlockerror): count it once
    if (G.failedAttempt === G.lockAttempt) return;
    G.failedAttempt = G.lockAttempt;
    G.lockFailures++;
    console.warn(`[OpenMeadow] The browser refused mouse capture (${(err && (err.name || err.message)) || 'unknown reason'}).`);
    if (G.state === 'playing') setLockHint(true);
  }
  function setLockHint(on) {
    const el = $('lock-hint');
    if (!el) return;
    if (G.touch || G.pad) on = false;
    if (on) {
      $('lock-hint-text').textContent = fallbackMode()
        ? 'Mouse capture is blocked here. Look around with the arrow keys — mining and building still work. Press Enter to try capturing again.'
        : 'Click the view to capture the mouse';
      el.classList.toggle('fallback', fallbackMode());
    }
    el.classList.toggle('hidden', !on);
  }
  function onLockChange() {
    const locked = isLocked();
    if (locked) { G.lockFailures = 0; setLockHint(false); return; }
    if (G.state === 'playing') { G.lastUnlock = performance.now(); setState('paused'); }
  }

  function startOrContinue() {
    if (!G.ready) return;
    G.audio.unlock();
    if (!G.started) { G.started = true; placePlayer(G.startPos); showHint(); }
    setState('playing');
    requestLock();
  }
  function resume() { G.audio.unlock(); setState('playing'); requestLock(); }
  /** mode: 'inv' (E), 'table' (a crafting table), 'furnace' / 'chest' (pass it) or 'trade' (pass { profession, tip }). */
  function openInventory(mode, target) {
    setState('inventory');
    G.inventory.open(mode, target);
    if (isLocked()) document.exitPointerLock();
  }
  /** Survival or creative. Creative: nothing hurts, no hunger, fly with a double-tap of Space, endless blocks, instant
   *  breaking and a picker with every item in the inventory. The choice is saved with the world (and remembered for new ones). */
  function setMode(m, quiet) {
    G.mode = m === 'creative' ? 'creative' : 'survival';
    const c = G.mode === 'creative';
    G.player.creative = c;
    if (!c) G.player.flying = false;
    G.inventory.creative = c;
    document.body.classList.toggle('creative', c);
    for (const id of ['btn-mode', 'btn-menu-mode']) if ($(id)) $(id).textContent = 'Game Mode: ' + (c ? 'Creative' : 'Survival');
    store.set(MODE_KEY, G.mode);
    if (!quiet) { toast(c ? 'Creative mode — double-tap Space to fly, E for every item' : 'Survival mode', 2600); if (G.started) saveGame(true); }
  }
  G.setMode = setMode;
  /** A bed sets where you wake after dying, and at night (with no creatures close by) sleeps you through to morning. */
  function sleepInBed(x, y, z) {
    if (G.realm !== 'meadow') { toast('Beds only work in the meadow world — this one has no night to sleep through'); return; }
    G.bedSpawn = { bx: x, by: y, bz: z };
    const night = G.sky.time > 0.78 || G.sky.time < 0.22;
    if (!night) { toast('Respawn point set — you will wake here. Sleep in it at night to skip to morning.', 2800); return; }
    if (G.mp) { toast('Respawn point set. In a shared world the night passes for everyone together.', 2600); return; }
    const near = G.mobs.alive().some((m) => m.type.hostile && Math.hypot(m.x - G.player.pos.x, m.z - G.player.pos.z) < 10);
    if (near) { toast('You may not rest now — there are creatures nearby', 2400); return; }
    G.sky.time = 0.26;
    for (const m of G.mobs.alive()) if (m.type.hostile && !m.type.fireproof) m.health = 0, m.deadT = 0.6;   // the night's creatures are gone with the dark
    G.player.health = Math.min(G.player.maxHealth, G.player.health + 4);
    const o = $('sleep-overlay'); if (o) { o.classList.remove('show'); void o.offsetWidth; o.classList.add('show'); }
    toast('You sleep through the night. Good morning!', 2600);
    saveGame(true);
  }
  function closeInventory(backToGame) {
    G.inventory.close();
    if (backToGame) { setState('playing'); requestLock(); } else setState('paused');
  }
  function showHint() {
    const h = $('hint');
    if (!h) return;
    h.classList.add('show');
    setTimeout(() => h.classList.remove('show'), 9000);
  }

  // ---------------------------------------------------------------- input
  function moveInput() {
    const k = G.input.keys, p = G.pad ? OM.Pad : null, m = p ? p.move : { x: 0, y: 0 };
    return {
      forward: k.has('KeyW') || m.y < -0.38, back: k.has('KeyS') || m.y > 0.38, left: k.has('KeyA') || m.x < -0.38, right: k.has('KeyD') || m.x > 0.38,
      jump: k.has('Space') || !!(p && p.jump), sneak: k.has('KeyC') || !!(p && p.sneak),
      sprint: k.has('ShiftLeft') || k.has('ShiftRight') || G.input.sprintLatch || !!(p && p.sprint)
    };
  }
  /** PlayStation extras over WebHID (engine/hidpad.js): the Settings button asks the browser once, after that the
   *  controller is reconnected by itself. */
  function setupHid() {
    const H = OM.HidPad, btn = $('btn-hid-connect');
    const label = () => {
      if (!btn) return;
      btn.textContent = H.connected() ? H.name() + ' ✓' : 'Connect PS controller';
      btn.disabled = !H.supported;
      btn.title = H.supported ? 'Lets the game set the light bar, rumble and (PS5) adaptive triggers' : 'Needs Chrome, Edge or Opera';
    };
    H.setup((on) => { label(); hidOffer(); if (on) toast(H.name() + ': light bar' + (H.kind === 'ds5' ? ', adaptive triggers' : '') + ' and rumble on'); });
    label();
    const ask = async (e) => {
      e.preventDefault();
      const msg = await H.connect();                        // the browser's own permission prompt (needs this click)
      store.set(HID_ASKED, '1');
      label(); hidOffer(); toast(msg, 3600);
    };
    if (btn) btn.addEventListener('click', ask);
    if ($('hid-offer-allow')) $('hid-offer-allow').addEventListener('click', ask);
    if ($('hid-offer-later')) $('hid-offer-later').addEventListener('click', (e) => {
      e.preventDefault(); store.set(HID_LATER, '1'); hidOffer();
      toast('You can still connect it any time: Settings → Connect PS controller', 3200);
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && H.connected()) { H.triggers(null, null); H.flush(true); } });
  }
  /** The permission card: when a PlayStation controller is in use but the game cannot reach its light bar and triggers
   *  yet, the title and pause screens ask (browsers only show their device prompt after a click). "Not now" is
   *  remembered in this browser. */
  function hidOffer() {
    const el = $('hid-offer'), H = OM.HidPad;
    if (!el) return;
    const k = OM.Pad && OM.Pad.kind, ps = (k === 'ps5' || k === 'ps4') && OM.Pad.index >= 0;
    const on = H.supported && ps && !H.connected() && store.get(HID_LATER) !== '1' && (G.state === 'menu' || G.state === 'paused');
    if (on) {
      $('hid-offer-name').textContent = k === 'ps5' ? 'PS5 controller' : 'PS4 controller';
      $('hid-offer-what').textContent = k === 'ps5' ? 'light bar, rumble, adaptive triggers and touchpad' : 'light bar, rumble and touchpad';
    }
    el.classList.toggle('hidden', !on);
  }
  G.hidOffer = hidOffer;
  /** Each frame: the light bar shows your health (red flash when hurt, bluer under water), the triggers push back
   *  depending on what you hold (a sword clicks, a bow pulls harder the further it is drawn, mining buzzes).
   *  Xbox controllers get a little trigger rumble while mining, where the browser supports it. */
  function padEffects(dt) {
    const H = OM.HidPad, P = G.player, I = G.interaction, st = G.state;
    G.hurtGlow = Math.max(0, (G.hurtGlow || 0) - dt);
    const slot = G.inventory && G.inventory.selectedItem(), it = slot ? OM.Items.get(slot.id) : null;
    const mining = st === 'playing' && I && I.mining && I.progress > 0 && G.input.mouseLeft;
    if (mining && G.pad && OM.Pad.kind === 'xbox' && (G.trigBuzz = (G.trigBuzz || 0) - dt) <= 0) { G.trigBuzz = 0.22; OM.Pad.triggerRumble(0, 0.35, 90); }
    if (!H.connected()) return;
    if (!G.settings.padEffects) { H.light(0, 0, 64); H.triggers(null, null); H.update(); return; }
    let r, g, b;
    if (st === 'playing' || st === 'inventory' || st === 'chat') {
      const h = P.maxHealth ? Math.max(0, Math.min(1, P.health / P.maxHealth)) : 1;
      if (h > 0.5) { const t = (h - 0.5) / 0.5; r = 255 * (1 - t) + 40 * t; g = 200; b = 30 + 30 * t; }
      else { const t = h / 0.5; r = 255; g = 30 + 170 * t; b = 20; }
      if (h <= 0.3 && !P.creative) { const k = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(G.time * 7)); r *= k; g *= k; b *= k; }
      const u = Math.min(1, G.underwater || 0) * 0.75;
      r += (20 - r) * u; g += (110 - g) * u; b += (255 - b) * u;
      const f = Math.min(1, G.hurtGlow / 0.25);
      r += (255 - r) * f; g -= g * f; b -= b * f;
    } else if (st === 'dead') { r = 120; g = 0; b = 0; }
    else { r = 40; g = 150; b = 60; }                       // menus: meadow green
    H.light(r, g, b);
    const T = H.Trigger;
    let left = null, right = null;
    if (st === 'playing' && H.kind === 'ds5') {
      if (mining) right = T.vibration(2, 4, 30);
      else if (it && it.kind === 'tool' && it.tool === 'sword') right = T.weapon(3, 6, 6);
      else if (it && it.kind === 'tool') right = T.feedback(3, 3);
      if (it && it.kind === 'bow') left = T.feedback(1, I && I.bowCharge > 0 ? 3 + Math.round(5 * I.bowCharge) : 3);
      else if (it && it.kind === 'block') left = T.weapon(4, 6, 2);
    }
    H.triggers(left, right);
    H.update();
  }
  /** PS5 / PS4 / Xbox controllers (engine/gamepad.js). Pressing any button switches to the controller; moving the mouse
   *  or typing switches back. While a controller is in use the mouse is not captured. */
  function setupGamepad() {
    let lastJump = 0;
    const visibleId = (ids) => ids.find((id) => $(id) && !$(id).classList.contains('hidden') && $(id).closest('.hidden') === null);
    OM.Pad.setup({
      input: G.input,
      state: () => G.state,
      look: (x, y, dt) => {                              // full tilt turns about 2.6 radians a second (× the setting)
        const r = 2.6 * (G.settings.padSensitivity || 1) * dt / 0.0022;
        G.player.look(x * r, y * r * 0.75, 0.0022, G.settings.invertY);
      },
      select: (i) => G.inventory.select(i),
      selected: () => G.inventory.selected,
      jumpTap: () => {
        if (!G.player.creative) return;
        const now = performance.now();
        if (now - lastJump < 320) { G.player.flying = !G.player.flying; lastJump = 0; if (G.player.flying) G.player.vel.y = 2; }
        else lastJump = now;
      },
      pause: () => setState('paused'),
      resume: () => resume(),
      start: () => startOrContinue(),
      inventory: () => openInventory('inv'),
      closeInventory: () => closeInventory(true),
      chat: () => openChat(),
      closeChat: () => closeChat(false),
      music: () => openMusic(),
      back: () => {
        const sub = visibleId(['music-screen', 'settings-screen', 'controls-screen', 'mp-screen', 'newworld-screen', 'ideas-screen']);
        if (sub) {
          const btn = { 'music-screen': 'btn-music-back', 'settings-screen': 'btn-settings-back', 'controls-screen': 'btn-controls-back', 'mp-screen': 'mp-back', 'newworld-screen': 'nw-back', 'ideas-screen': 'idea-back' }[sub];
          if ($(btn) && !$(btn).classList.contains('hidden') && $(btn).offsetParent) $(btn).click(); else closeSub(sub);
        } else if (G.state === 'paused') resume();
      },
      vibration: () => G.settings.padVibration !== false,
      onConnect: (kind) => {
        hidOffer();
        if ((kind === 'ps5' || kind === 'ps4') && OM.HidPad.supported && !OM.HidPad.connected() && G.state === 'playing') {
          setTimeout(() => { if (!OM.HidPad.connected()) toast('For the light bar' + (kind === 'ps5' ? ' and adaptive triggers' : '') + ': pause and click Allow', 4500); }, 5600);
        }
      },
      toast: (text, ms) => toast(text, ms),
      onActive: (on) => {
        G.pad = on;
        hidOffer();
        if (on) setLockHint(false);
        else if (G.state === 'playing' && !isLocked() && !G.touch) setLockHint(true);
      }
    });
  }
  /** On-screen controls for phones and tablets (engine/touch.js); they switch on by themselves on a touch screen. */
  function setupTouch() {
    let lastJump = 0;
    OM.Touch.pref = G.settings.touch;
    OM.Touch.setup({
      input: G.input,
      playing: () => G.state === 'playing',
      look: (dx, dy) => G.player.look(dx, dy, 0.0022 * G.settings.sensitivity, G.settings.invertY),
      select: (i) => G.inventory.select(i),
      tap: () => {                                         // a quick tap: hit the creature in front of you, otherwise use / place
        const m = G.mobs && G.mobs.target;
        if (m && !(m.type.talk || m.type.shearable)) { G.input.mouseLeft = true; G.input.leftPressed = true; setTimeout(() => { G.input.mouseLeft = false; }, 90); }
        else G.input.rightPressed = true;
      },
      jumpTap: () => {
        if (!G.player.creative) return;
        const now = performance.now();
        if (now - lastJump < 320) { G.player.flying = !G.player.flying; lastJump = 0; if (G.player.flying) G.player.vel.y = 2; }
        else lastJump = now;
      },
      pause: () => setState('paused'),
      inventory: () => openInventory('inv'),
      chat: () => openChat(),
      onChange: (on) => {
        G.touch = on;
        if (on) { setLockHint(false); if (isLocked()) document.exitPointerLock(); }
        else if (G.state === 'playing' && !isLocked()) setLockHint(true);
      }
    });
  }
  function setupInput() {
    const cv = canvas();
    document.addEventListener('pointerlockchange', onLockChange);
    document.addEventListener('pointerlockerror', () => lockFailed(new Error('pointerlockerror')));

    cv.addEventListener('mousedown', (e) => {
      if (G.state !== 'playing' || G.touch) return;
      e.preventDefault();
      if (G.pad) OM.Pad.setActive(false);              // clicking the view hands control back to the mouse
      if (!isLocked() && !fallbackMode()) { requestLock(); return; }
      const i = G.input;
      if (e.button === 0) { i.mouseLeft = true; i.leftPressed = true; }
      else if (e.button === 2) { i.mouseRight = true; i.rightPressed = true; }
      else if (e.button === 1) i.middlePressed = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) G.input.mouseLeft = false;
      else if (e.button === 2) G.input.mouseRight = false;
    });
    document.addEventListener('mousemove', (e) => {
      if (G.state !== 'playing' || !isLocked()) return;
      const dx = e.movementX || 0, dy = e.movementY || 0;
      if (Math.abs(dx) > 500 || Math.abs(dy) > 500) return; // ignore the jump some browsers report right after locking
      G.player.look(dx, dy, 0.0022 * G.settings.sensitivity, G.settings.invertY);
    });
    window.addEventListener('wheel', (e) => {
      if (G.state !== 'playing') return;
      e.preventDefault();
      if (e.deltaY) G.inventory.scroll(e.deltaY);
    }, { passive: false });
    window.addEventListener('contextmenu', (e) => { if (G.state === 'playing' || G.state === 'inventory') e.preventDefault(); });

    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
      // fullscreen with the Escape key captured (setupFullscreen): the browser no longer frees the mouse itself
      if (e.code === 'Escape' && isLocked()) { e.preventDefault(); document.exitPointerLock(); return; }
      if (e.code === 'F3') { e.preventDefault(); G.debug = !G.debug; show('debug', G.debug); return; }
      const st = G.state;
      if (st === 'playing') {
        if (GAME_KEYS.has(e.code) || e.code.startsWith('Digit')) e.preventDefault();
        if (e.code === 'Space' && !e.repeat && G.player.creative) {            // double-tap Space: take off / land
          const now = performance.now();
          if (now - (G.input.spaceTap || 0) < 300) { G.player.flying = !G.player.flying; G.input.spaceTap = 0; if (G.player.flying) G.player.vel.y = 2; }
          else G.input.spaceTap = now;
        }
        if (e.code === 'KeyW' && !e.repeat) {
          const now = performance.now();
          if (now - G.input.sprintTap < 280) G.input.sprintLatch = true;
          G.input.sprintTap = now;
        }
        G.input.keys.add(e.code);
        if (e.code.startsWith('Digit')) {
          const n = Number(e.code.slice(5)) - 1;
          if (n >= 0 && n < 9) G.inventory.select(n);
        } else if (e.code === 'KeyE' && !e.repeat) openInventory('inv');
        else if (e.code === 'KeyT' && !e.repeat) { e.preventDefault(); openChat(); }
        else if (e.code === 'Slash' && !e.repeat) { e.preventDefault(); openChat('/'); }
        else if (e.code === 'KeyM' && !e.repeat) { e.preventDefault(); openMusic(); }
        else if (e.code === 'Tab' && G.mp) OM.MpUI.showPlayers(true);
        else if (e.code === 'Enter' && !isLocked()) { G.lockFailures = 0; requestLock(); }
        else if (e.code === 'Escape' && !isLocked() && performance.now() - G.lastUnlock > 400) setState('paused');
      } else if (st === 'paused' && !$('music-screen').classList.contains('hidden')) {
        if (e.code === 'Escape' || (e.code === 'KeyM' && !e.repeat)) { e.preventDefault(); closeSub('music-screen'); }
        else if (e.code === 'Space' && !e.repeat && !(e.target && e.target.tagName === 'BUTTON')) { e.preventDefault(); G.music.toggle(); }
      } else if (st === 'chat') {
        if (e.code === 'Escape') { e.preventDefault(); closeChat(true); }
      } else if (st === 'inventory') {
        if (e.code === 'KeyE' && !e.repeat) { e.preventDefault(); closeInventory(true); }
        else if (e.code === 'Escape') { e.preventDefault(); closeInventory(false); }
        else if (e.code.startsWith('Digit')) G.inventory.swapWithHotbar(Number(e.code.slice(5)) - 1);
      }
    });
    window.addEventListener('keyup', (e) => {
      G.input.keys.delete(e.code);
      if (e.code === 'KeyW') G.input.sprintLatch = false;
      if (e.code === 'Tab' && G.mp) OM.MpUI.showPlayers(false);
    });
    window.addEventListener('blur', () => { clearInput(); if (G.mp) OM.MpUI.showPlayers(false); if (G.state === 'playing') setState('paused'); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (G.state === 'playing') setState('paused'); if (G.started) saveGame(true); }
    });
    window.addEventListener('beforeunload', () => { if (G.started) saveGame(true); });
  }

  // ------------------------------------------------------------------ UI
  function bindClick(id, fn) {
    const el = $(id);
    if (!el) return;
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); el.blur(); fn(e); });
  }
  function openSub(id, from) {
    G.subFrom = from;
    show(from, false);
    show(id, true);
  }
  function closeSub(id) {
    show(id, false);
    show(G.subFrom || 'menu-screen', true);
  }
  /** Copies that update themselves (engine/updater.js): save before turning into the new page, offer a download that
   *  arrived after the game started, and say so after an update. */
  function setupUpdates() {
    const U = OM.Updater;
    if (window.__omUpdated) setTimeout(() => toast('Updated from v' + window.__omUpdated.from + ' to v' + window.__omUpdated.to + ' from the server', 4200), 600);
    if (!U) return;
    U.onBeforeSwap = () => { if (G.started) saveGame(true); };
    const offer = (v) => {
      for (const b of document.querySelectorAll('.btn-update')) { b.textContent = '⬆ Update to v' + v; b.classList.remove('hidden'); }
      if (G.autoUpdate()) return;
      toast('Open Meadow v' + v + (U.desktopApp ? ' downloaded — it installs when you go back to the title screen or close the game'
        : ' downloaded — it installs by itself when you pause or open the title screen'), 4600);
    };
    // auto-update: a newer version from the server installs itself (world saved first) at a calm moment —
    // on the title screen, or when the game is paused. Never in the middle of playing or in a shared room.
    G.autoUpdate = () => {
      if (!U.available || G.mp || G.updating) return false;
      if (!(G.state === 'menu' || (G.state === 'paused' && !U.desktopApp) || G.state === 'loading' || G.state === 'boot' || !G.started)) return false;   // the app restarts to update: never from the pause screen
      G.updating = true;
      toast('Updating to v' + U.available.version + '…', 3000);
      setTimeout(() => U.updateNow(), 900);
      return true;
    };
    U.onAvailable = offer;
    if (U.available) offer(U.available.version);
    for (const b of document.querySelectorAll('.btn-update')) b.addEventListener('click', (e) => { e.preventDefault(); U.updateNow(); });
  }
  // ---------------------------------------------------------------- fullscreen
  /** The Fullscreen buttons of the title and pause screens. The whole page goes fullscreen, so every menu stays usable.
   *  Browsers leave fullscreen on Escape, which is also the pause key: where the Keyboard Lock API exists (Chrome, Edge,
   *  Opera) Escape is captured so it only pauses, and holding it leaves fullscreen. */
  function setupFullscreen() {
    const root = document.documentElement, btns = [$('btn-fullscreen'), $('btn-pause-fullscreen')].filter(Boolean);
    const request = root.requestFullscreen || root.webkitRequestFullscreen, exit = document.exitFullscreen || document.webkitExitFullscreen;
    const active = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (!request || !exit || !(document.fullscreenEnabled || document.webkitFullscreenEnabled)) { btns.forEach((b) => b.remove()); return; }   // iPhones, some embedded pages
    const kb = navigator.keyboard;
    const label = () => {
      const on = active();
      for (const b of btns) { b.textContent = on ? 'Exit Fullscreen' : '⛶ Fullscreen'; b.setAttribute('aria-pressed', String(on)); }
      if (!on && kb && kb.unlock) kb.unlock();
    };
    const toggle = async () => {
      try {
        if (active()) { await exit.call(document); return; }
        await request.call(root);
        if (kb && kb.lock) await kb.lock(['Escape']).catch(() => {});
      } catch (e) { toast('The browser did not allow fullscreen — click the button with the mouse, or press F11', 3600); }
    };
    for (const b of btns) bindClick(b.id, toggle);
    document.addEventListener('fullscreenchange', label);
    document.addEventListener('webkitfullscreenchange', label);
    label();
  }

  // ---------------------------------------------------------------- ideas box
  // Players write what they would like added; it goes to the game's server (POST /api/ideas), where the owner reads
  // it (GET /api/ideas, and as GitHub issues labelled "idea" when the server has a GitHub token). An idea that cannot
  // be sent (offline, a sleeping server) waits in the browser and is sent the next time the game starts.
  const IDEAS_WAITING = 'openmeadow.ideas.waiting';
  function ideasServer() {
    // the room you are in, else the server chosen in the Multiplayer screen (or built into this copy), else the home server
    const own = G.mp && G.mp.net && G.mp.net.server ? G.mp.net.server : OM.Net.normalizeServer(OM.Net.loadConfig().server || OM.Net.HOME_SERVER);
    return own ? own.http : OM.Net.HOME_SERVER;
  }
  async function sendIdea(idea, server) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 75000) : 0;      // a sleeping free server takes up to a minute to wake
    try {
      const res = await fetch(server + '/api/ideas', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(idea), signal: ctl ? ctl.signal : undefined });
      const out = await res.json().catch(() => ({}));
      return { ok: res.ok && out.ok, msg: out.msg || ('The server answered ' + res.status), keep: res.status >= 500 };
    } catch (e) {
      return { ok: false, msg: 'Could not reach the server', keep: true };
    } finally { clearTimeout(timer); }
  }
  function waitingIdeas() { try { return JSON.parse(store.get(IDEAS_WAITING) || '[]') || []; } catch (e) { return []; } }
  async function sendWaitingIdeas() {
    const list = waitingIdeas();
    if (!list.length || !navigator.onLine) return;
    const left = [];
    for (const it of list) { const r = await sendIdea(it.idea, it.server); if (!r.ok && r.keep) left.push(it); }
    if (left.length) store.set(IDEAS_WAITING, JSON.stringify(left)); else store.remove(IDEAS_WAITING);
    if (left.length < list.length) toast((list.length - left.length) + ' saved idea' + (list.length - left.length > 1 ? 's were' : ' was') + ' sent — thank you!', 3200);
  }
  function setupIdeas() {
    const status = (text, kind) => { $('idea-status').textContent = text; $('idea-status').className = kind || 'muted'; };
    const count = () => { $('idea-count').textContent = $('idea-text').value.length + ' / 600'; };
    const open = (from) => {
      if (!$('idea-name').value) $('idea-name').value = (OM.Net.loadConfig().name || '').slice(0, 16);
      const n = waitingIdeas().length;
      status(n ? n + ' idea' + (n > 1 ? 's are' : ' is') + ' waiting to be sent' : '');
      count();
      openSub('ideas-screen', from);
      setTimeout(() => $('idea-text').focus(), 50);
    };
    bindClick('btn-ideas', () => open('menu-screen'));
    bindClick('btn-pause-ideas', () => open('pause-screen'));
    bindClick('idea-back', () => closeSub('ideas-screen'));
    $('idea-text').addEventListener('input', count);
    $('idea-text').addEventListener('keydown', (e) => { if (e.code === 'Escape') { e.preventDefault(); closeSub('ideas-screen'); } });
    bindClick('idea-send', async () => {
      const text = $('idea-text').value.trim();
      if (text.length < 3) { status('Write your idea first', 'bad'); $('idea-text').focus(); return; }
      const idea = { text, name: $('idea-name').value.trim(), version: OM.VERSION || '' }, server = ideasServer();
      $('idea-send').disabled = true;
      status(OM.Net.isSlowStartHost(server.replace(/^https?:\/\//, '')) ? 'Sending… (a sleeping server can take up to a minute to wake)' : 'Sending…');
      const r = await sendIdea(idea, server);
      $('idea-send').disabled = false;
      if (r.ok) { $('idea-text').value = ''; count(); status(r.msg || 'Thank you! Your idea was sent.', 'good'); toast('Idea sent — thank you!'); return; }
      if (r.keep) {                                         // offline or the server is down: keep it and send it later
        const list = waitingIdeas(); list.push({ idea, server }); store.set(IDEAS_WAITING, JSON.stringify(list.slice(-20)));
        $('idea-text').value = ''; count();
        status('No connection right now — your idea is saved and will be sent automatically next time.', 'good');
        return;
      }
      status(r.msg, 'bad');
    });
    setTimeout(sendWaitingIdeas, 8000);
    window.addEventListener('online', () => setTimeout(sendWaitingIdeas, 3000));
  }

  function setupUI() {
    for (const el of document.querySelectorAll('.om-version')) el.textContent = 'v' + (OM.VERSION || '?');   // this publish's version
    setupUpdates();
    setupIdeas();
    setupFullscreen();
    if (OM.VERSION) document.title = 'Open Meadow v' + OM.VERSION;
    bindClick('btn-start', startOrContinue);
    bindClick('btn-new', () => {                         // New World: choose Mobs on / off, then make it
      show('nw-warn', !!(G.save || G.started));
      $('nw-mobs').value = G.mobsOn === false ? 'off' : 'on';
      openSub('newworld-screen', 'menu-screen');
    });
    bindClick('nw-back', () => closeSub('newworld-screen'));
    bindClick('nw-create', () => {
      if ((G.save || G.started) && !G.confirmNew) {
        G.confirmNew = true;
        $('nw-create').textContent = 'Click again to replace your world';
        setTimeout(() => { G.confirmNew = false; $('nw-create').textContent = 'Create World'; }, 3500);
        return;
      }
      store.remove(SAVE_KEY);
      store.set(SEED_KEY, String((Math.random() * 2147483646 + 1) | 0));
      store.set(NEW_MOBS, $('nw-mobs').value === 'off' ? 'off' : 'on');
      G.started = false; // stops the unload handler from re-saving the old world
      window.location.reload();
    });
    bindClick('btn-settings', () => openSub('settings-screen', 'menu-screen'));
    bindClick('btn-controls', () => openSub('controls-screen', 'menu-screen'));
    bindClick('btn-resume', resume);
    bindClick('btn-pause-settings', () => openSub('settings-screen', 'pause-screen'));
    bindClick('btn-pause-controls', () => openSub('controls-screen', 'pause-screen'));
    bindClick('btn-save', () => saveGame(false));
    bindClick('btn-mode', () => setMode(G.mode === 'creative' ? 'survival' : 'creative'));
    bindClick('btn-menu-mode', () => setMode(G.mode === 'creative' ? 'survival' : 'creative'));
    bindClick('btn-quit', () => { saveGame(true); setState('menu'); });
    bindClick('btn-settings-back', () => closeSub('settings-screen'));
    bindClick('btn-controls-back', () => closeSub('controls-screen'));
    bindClick('btn-respawn', () => { respawn(); resume(); });
    bindClick('btn-export', exportWorld); bindClick('btn-menu-export', exportWorld);
    bindClick('btn-import', () => $('import-file').click()); bindClick('btn-menu-import', () => $('import-file').click());
    $('import-file').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; importWorld(f); });
    bindClick('inv-close', () => closeInventory(!!G.touch));   // on a touch screen ✕ goes straight back to the game
    bindClick('btn-ending-continue', resume);
    bindClick('lock-hint-btn', () => { G.lockFailures = 0; requestLock(); });
    bindClick('btn-multiplayer', () => {
      openSub('mp-screen', 'menu-screen');
      OM.MpUI.fill(G.mpCfg, G.mp ? { host: G.mp.host, room: G.mp.room } : null);
    });
    bindClick('btn-leave-mp', leaveMultiplayer);
    OM.MpUI.setup({
      onJoin: joinMultiplayer, onLeave: leaveMultiplayer, onBack: () => closeSub('mp-screen'),
      onChatSend: sendChat, onChatClose: (viaEscape) => closeChat(viaEscape)
    });
    if (G.mpCfg && G.mpCfg.fromUrl && !G.mp) { // a shared link like ?server=my-game.onrender.com&room=friends opens the dialog
      G.pendingMpDialog = true;
    }

    // settings form
    const s = G.settings;
    const bindRange = (id, key, fmt, cast) => {
      const el = $(id), out = $(`${id}-val`);
      el.value = s[key];
      if (out) out.textContent = fmt(s[key]);
      el.addEventListener('input', () => {
        s[key] = cast ? cast(el.value) : Number(el.value);
        if (out) out.textContent = fmt(s[key]);
        applySettings(false); saveSettings();
      });
    };
    const bindSelect = (id, key, cast) => {
      const el = $(id);
      el.value = String(s[key]);
      el.addEventListener('change', () => { s[key] = cast ? cast(el.value) : el.value; applySettings(false); saveSettings(); });
    };
    const bindCheck = (id, key) => {
      const el = $(id);
      el.checked = !!s[key];
      el.addEventListener('change', () => { s[key] = el.checked; applySettings(false); saveSettings(); });
    };
    bindRange('set-render', 'renderDistance', (v) => `${v} chunks`);
    bindRange('set-sensitivity', 'sensitivity', (v) => `${Number(v).toFixed(2)}×`);
    bindRange('set-fov', 'fov', (v) => `${v}°`);
    bindRange('set-volume', 'volume', (v) => `${Math.round(v * 100)}%`);
    bindSelect('set-shadows', 'shadows');
    bindSelect('set-vegetation', 'vegetation');
    bindSelect('set-resolution', 'resolution', Number);
    bindCheck('set-invert', 'invertY');
    bindCheck('set-autojump', 'autoJump');
    bindCheck('set-bob', 'viewBob');
    bindCheck('set-daycycle', 'dayCycle');
    bindCheck('set-leaves', 'fancyLeaves');
    bindSelect('set-touch', 'touch');
    bindRange('set-pad-sens', 'padSensitivity', (v) => `${Number(v).toFixed(2)}×`);
    bindCheck('set-pad-vibration', 'padVibration');
    bindCheck('set-pad-effects', 'padEffects');
    bindSelect('set-effects', 'effects');
    bindCheck('set-weather', 'weather');
    bindCheck('set-pad-speaker', 'padSpeaker');
    bindRange('set-pad-speaker-vol', 'padSpeakerVolume', (v) => `${Math.round(v * 100)}%`);
    setupPadSpeaker();
    $('seed-label').textContent = String(G.seed);
  }

  /** The PS5 controller speaker (engine/audio.js): a status line, and "Find speaker", which may show the browser's
   *  microphone question once (that is how browsers reveal sound device names) and then plays a chime from it. */
  function setupPadSpeaker() {
    const A = G.audio, el = $('pad-speaker-status'), btn = $('btn-pad-speaker');
    const say = (st) => {
      const text = {
        on: '🔊 Playing close-up sounds from ' + (A.pad.label || 'the controller') + '.',
        none: 'No controller speaker found — plug the PS5 controller in with a USB cable (Bluetooth has no speaker the browser can use).',
        blocked: 'Press "Find speaker" and allow the browser to see your sound devices (the game records nothing).',
        off: ''
      }[st] || '';
      el.textContent = OM.AudioFX.padSupported() ? text : (G.settings.padSpeaker ? 'This browser cannot choose a sound device — use Chrome, Edge or Opera.' : '');
      btn.disabled = !G.settings.padSpeaker || !OM.AudioFX.padSupported();
    };
    A.onPadChange = say;
    bindClick('btn-pad-speaker', async () => {
      G.audio.unlock();
      el.textContent = 'Looking…';
      const st = await A.findPadSpeaker(true);
      if (st === 'on') { A.testPad(); toast('Controller speaker on — you should hear a chime from it'); }
      say(st);
    });
    $('set-pad-speaker').addEventListener('change', () => say(A.pad.state));
    say(A.pad.state);
  }

  function applySettings(initial) {
    const s = G.settings;
    if (OM.Touch && OM.Touch.api) OM.Touch.setPref(s.touch);
    const pd = plantDistanceFor(s);
    G.world.setRenderDistance(s.renderDistance, pd);
    G.nature.setDistance(pd);
    const dens = { low: 0.35, medium: 0.65, high: 1 }[s.vegetation] || 1;
    if (G.nature.density !== dens) G.nature.setDensity(dens);
    const shadowsOn = s.shadows !== 'off';
    if (initial || G.sky.shadowQuality !== s.shadows) {
      G.sky.setShadowQuality(s.shadows);
      if (G.renderer.shadowMap.enabled !== shadowsOn) {
        G.renderer.shadowMap.enabled = shadowsOn;
        G.scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
      }
    }
    if (G.world.fancyLeaves !== s.fancyLeaves) {
      G.world.fancyLeaves = s.fancyLeaves;
      for (const c of G.world.chunks.values()) if (c.meshed) G.world.urgent.add(c);
    }
    G.player.autoJump = s.autoJump;
    G.sky.cycle = G.mp ? false : s.dayCycle; // in multiplayer the room's shared clock drives the sky
    G.audio.setVolume(s.volume);
    if (G.weather) { G.weather.enabled = !!s.weather; G.weather.quality = s.effects; if (initial) G.weather.settle(); }   // a world opens with its weather already in place
    G.audio.setPadSpeaker(!!s.padSpeaker, s.padSpeakerVolume);
    if (!initial) applyResolution();
  }
  function applyResolution() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    G.renderer.setPixelRatio(dpr * (G.settings.resolution || 1));
    onResize();
  }
  function onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    G.renderer.setSize(w, h);
    G.camera.aspect = w / h;
    G.camera.updateProjectionMatrix();
    if (G.interaction) G.interaction.setAspect(w / h);
    G.pixelScale = (h / 900) * G.renderer.getPixelRatio();
  }

  // ----------------------------------------------------------- multiplayer
  /** Where this player appears. Everyone starts at the world's spawn meadow; extra players are spread on a small ring. */
  function spawnPoint() {
    const s = G.spawn;
    if (!G.mp) return { x: s.x, y: s.y, z: s.z };
    const id = G.mp.id, a = id * 2.399963, r = id % 7 === 1 ? 0 : 1.5 + (id % 3) * 0.8;
    return { x: s.x + Math.cos(a) * r, y: s.y, z: s.z + Math.sin(a) * r };
  }

  function refreshPlayers() {
    if (!G.mp) return;
    const net = G.mp.net;
    const list = [net.me].concat(Array.from(net.players.values()));
    OM.MpUI.setPlayers(list, net.id);
    OM.MpUI.setBadge('ok', `${G.mp.room} · ${list.length} online`);
    if ($('menu-status') && G.state === 'menu') $('menu-status').textContent = `Connected to ${G.mp.host} · room "${G.mp.room}" · ${list.length} online`;
  }

  /** A block placed by someone else landed inside us: step up onto it instead of being stuck inside. */
  function pushOutOfBlock(x, y, z) {
    const P = G.player;
    if (!G.started || !P.intersectsBlock(x, y, z)) return;
    P.pos.y = safeY(P.pos.x, y + 1, P.pos.z);
    P.vel.set(0, 0, 0);
    P.prev.copy(P.pos);
  }

  const REALM_NAMES = ['meadow', 'ember', 'end'];              // realm numbers on the wire
  const realmNum = (name) => Math.max(0, REALM_NAMES.indexOf(name));
  function setupMultiplayer(welcome, net) {
    net.me = welcome.you || { id: welcome.id, name: net.cfg.name, color: net.cfg.color };
    const others = {};
    for (const k of Object.keys(welcome.edits.realms || {})) if (REALM_NAMES[k]) others[REALM_NAMES[k]] = welcome.edits.realms[k];
    G.world.loadRemoteEdits(welcome.edits, others);
    G.remote = new OM.RemotePlayers(G.scene);
    G.interaction.net = net;
    G.mobs.net = net;     // explosions spare the blocks in shared worlds
    G.interaction.remote = G.remote;
    for (const p of welcome.players) G.remote.add(p);
    net.onJoin = (p) => { G.remote.add(p); refreshPlayers(); };
    net.onLeave = (id) => { G.remote.remove(id); refreshPlayers(); };
    net.onState = (id, x, y, z, yaw, pitch, f, r) => G.remote.setState(id, x, y, z, yaw, pitch, f, r);
    const here = (r) => REALM_NAMES[r] === G.realm;
    net.onBlock = (x, y, z, v, r) => { G.world.applyRemoteIn(REALM_NAMES[r] || 'meadow', 'b', x, y, z, v); if (v && here(r)) pushOutOfBlock(x, y, z); };
    net.onWater = (x, y, z, v, r) => G.world.applyRemoteIn(REALM_NAMES[r] || 'meadow', 'w', x, y, z, v);
    net.onPlant = (x, y, z, v, r) => G.world.applyRemoteIn(REALM_NAMES[r] || 'meadow', 'p', x, y, z, v);
    // players can hit each other: your hits go through the server, theirs arrive here
    G.interaction.onHitPlayer = (id, d, kx, kz) => net.sendHit(id, d, kx, kz);
    net.onHit = (m) => {
      const P = G.player;
      if (P.dead || G.travel || !G.started) return;
      G.lastHitBy = String(m.name || 'Someone');
      P.damage(m.d, 'player');
      if (!P.creative) { P.vel.x += (m.kx || 0) * 6; P.vel.z += (m.kz || 0) * 6; P.vel.y = Math.max(P.vel.y, 4.5); }
    };
    net.setRealm(realmNum(G.realm)); G.remote.setRealm(realmNum(G.realm));
    net.onChat = (m) => { OM.MpUI.chatAdd(m); if (m.id !== net.id) G.audio.play('pop'); };
    net.onSys = (text) => OM.MpUI.chatAdd({ sys: true, text });
    net.onClose = mpLost;
    OM.MpUI.setEnabled(true);
    refreshPlayers();
    if (welcome.motd) OM.MpUI.chatAdd({ sys: true, text: welcome.motd });
    OM.MpUI.chatAdd({ sys: true, text: `Joined room "${welcome.room}" as ${net.me.name}. Press T to chat, hold Tab for the player list.` });
  }

  function mpLost() {
    if (G.mpLostShown) return;
    G.mpLostShown = true;
    OM.MpUI.setBadge('bad', 'Disconnected');
    if (isLocked()) document.exitPointerLock();
    if (G.state === 'playing' || G.state === 'inventory' || G.state === 'chat') setState('paused');
    showError('Disconnected from the server', 'The connection to the multiplayer server was lost. The shared world is stored on the server, so rejoin to continue.', true);
  }

  function leaveUrlParams() {
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) { /* file:// pages in some browsers */ }
  }
  function joinMultiplayer(c) {
    const cfg = Object.assign({}, G.mpCfg, c, { auto: true });
    delete cfg.fromUrl;
    OM.Net.saveConfig(cfg);
    leaveUrlParams();
    if (G.started) saveGame(true);   // keep the current world / inventory before the page reloads into the room
    window.location.reload();
  }
  function leaveMultiplayer() {
    const cfg = OM.Net.loadConfig();
    cfg.auto = false;
    delete cfg.fromUrl;
    OM.Net.saveConfig(cfg);
    leaveUrlParams();
    if (G.mp && G.started) saveGame(true);
    G.started = false;
    window.location.reload();
  }

  function openChat(prefill) {
    setState('chat');
    OM.MpUI.chatOpen(prefill);
    if (isLocked()) document.exitPointerLock();
  }
  const say = (text) => OM.MpUI.chatAdd({ sys: true, text });
  /** A line typed in the chat box: a /command runs here; anything else goes to the room (or, alone, just to your own log). */
  function sendChat(text) {
    if (text[0] === '/') { runCommand(text); return; }
    if (G.mp && G.mp.net.connected) G.mp.net.sendChat(text);
    else if (G.messenger && G.messenger.ready) groupSend(text);   // alone and signed in: plain chat goes to the group
    else {
      const cfg = G.mpCfg || {};
      OM.MpUI.chatAdd({ name: cfg.name || 'You', color: /^#[0-9a-f]{6}$/i.test(cfg.color) ? cfg.color : '#ffe08a', text });
      if (G.mp) say('Not connected — only you can see that.');
    }
    if (G.companion) G.companion.hear(text);                  // Glimmer listens when it is close or hears its name
  }
  // ------------------------------------------------------------- messenger (the owner's messaging app)
  const GROUP_TAG = OM.Messenger.GROUP_NAME;
  const NAME_COLORS = ['#ffd166', '#8ce99a', '#74c0fc', '#ffa8a8', '#e599f7', '#ffc078', '#63e6be', '#a5d8ff'];
  const nameColor = (n) => { let h = 0; for (const ch of String(n)) h = (h * 31 + ch.charCodeAt(0)) | 0; return NAME_COLORS[Math.abs(h) % NAME_COLORS.length]; };
  /** Writes in the MINECRAFT gamer group (shown at once, sent in the background). */
  function groupSend(text) {
    const M = G.messenger;
    if (!M.ready) { say(M.signedIn ? M.describe() : 'Sign in to your messaging app first: Settings → Messenger.'); return; }
    OM.MpUI.chatAdd({ tag: GROUP_TAG, name: (M.me && M.me.display_name) || M.username, color: nameColor((M.me && M.me.display_name) || M.username), text });
    M.send(text).then((r) => { if (!r.ok) say('Not sent to ' + GROUP_TAG + ': ' + r.text); });
  }
  // ---------------------------------------------------------------- music player (your own MP3s, kept in this browser)
  function openMusic() {
    if (G.state === 'playing') { setState('paused'); if (isLocked()) document.exitPointerLock(); }
    if (G.state === 'menu') openSub('music-screen', 'menu-screen');
    else if (G.state === 'paused') openSub('music-screen', 'pause-screen');
    else return;
    renderMusic(true);
  }
  function setupMusic() {
    const Mu = G.music = new OM.Music();
    let seeking = false, armed = null, armTimer = 0;
    const visible = () => !$('music-screen').classList.contains('hidden');
    const msg = (t) => { $('music-msg').textContent = t || ''; };
    Mu.onChange = () => renderMusic(false);
    Mu.onError = (t) => { msg(t); if (!visible()) toast('♪ ' + t, 3200); };
    Mu.onTrack = (m) => { msg(''); if (!visible() && G.state === 'playing') toast('♪ Now playing: ' + m.name + (m.artist ? ' — ' + m.artist : ''), 2600); };
    G.renderMusicList = true;

    bindClick('btn-music', openMusic);
    bindClick('btn-pause-music', openMusic);
    bindClick('btn-music-back', () => closeSub('music-screen'));
    bindClick('music-play', () => { G.audio.unlock(); Mu.toggle(); });
    bindClick('music-next', () => Mu.next());
    bindClick('music-prev', () => Mu.prev());
    bindClick('music-shuffle', () => Mu.setShuffle(!Mu.shuffle));
    bindClick('music-repeat', () => Mu.cycleRepeat());
    bindClick('music-add', () => $('music-file').click());
    bindClick('now-playing', openMusic);
    const addFiles = (files) => {
      if (!files || !files.length) return;
      msg('Saving ' + files.length + (files.length === 1 ? ' song' : ' songs') + '…');
      $('music-add').disabled = true;
      Mu.add(files).then((r) => {
        G.renderMusicList = true;
        const parts = [];
        if (r.added) parts.push('Added ' + r.added + (r.added === 1 ? ' song' : ' songs') + (Mu.persistent ? ' — saved in this browser.' : ' — kept until you close the page.'));
        if (r.skipped.length) parts.push('Skipped: ' + r.skipped.join('; ') + '.');
        msg(parts.join(' ') || 'Nothing was added.');
      }).catch((e) => msg('Could not add the songs: ' + (e && e.message ? e.message : e)))
        .then(() => { $('music-add').disabled = false; renderMusic(true); });
    };
    $('music-file').addEventListener('change', (e) => { const f = Array.from(e.target.files || []); e.target.value = ''; addFiles(f); });
    const drop = $('music-drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragging'); });
    drop.addEventListener('dragleave', (e) => { if (e.target === drop) drop.classList.remove('dragging'); });
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('dragging'); addFiles(Array.from((e.dataTransfer && e.dataTransfer.files) || [])); });
    $('music-volume').addEventListener('input', (e) => Mu.setVolume(Number(e.target.value)));
    const seek = $('music-seek');
    seek.addEventListener('input', () => { seeking = true; $('music-time').textContent = OM.Music.fmtTime(Number(seek.value) / 1000 * Mu.duration); });
    seek.addEventListener('change', () => { Mu.seek(Number(seek.value) / 1000); seeking = false; });
    if (Mu.audio) Mu.audio.addEventListener('timeupdate', () => { if (visible() && !seeking) renderProgress(); });
    $('music-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-id]');
      if (!b) return;
      const id = b.dataset.id;
      if (b.dataset.act === 'play') { G.audio.unlock(); if (id === Mu.current) Mu.toggle(); else Mu.play(id); }
      else if (b.dataset.act === 'remove') {
        if (armed !== id) {                         // first click asks, second click removes
          armed = id; clearTimeout(armTimer);
          armTimer = setTimeout(() => { armed = null; G.renderMusicList = true; renderMusic(false); }, 3500);
          G.renderMusicList = true; renderMusic(false); return;
        }
        armed = null;
        const name = (Mu.tracks.find((t) => t.id === id) || {}).name;
        Mu.remove(id).then(() => { msg('Removed "' + name + '".'); G.renderMusicList = true; renderMusic(true); });
      }
    });
    function renderProgress() {
      const d = Mu.duration, t = Mu.time;
      $('music-time').textContent = OM.Music.fmtTime(t);
      $('music-length').textContent = OM.Music.fmtTime(d);
      seek.value = d ? String(Math.round((t / d) * 1000)) : '0';
      seek.disabled = !Mu.track;
    }
    G.musicRender = function (full) {
      const tr = Mu.track, n = Mu.tracks.length;
      // the little label in the corner of the game
      show('now-playing', !!(tr && Mu.playing));
      if (tr) $('now-playing-text').textContent = tr.name + (tr.artist ? ' — ' + tr.artist : '');
      if (!visible() && !full) return;
      $('music-title').textContent = tr ? tr.name : (n ? 'Press play' : 'No songs yet');
      $('music-artist').textContent = tr && tr.artist ? tr.artist : '';
      $('music-count').textContent = n ? n + (n === 1 ? ' song' : ' songs') : '';
      const pl = $('music-play');
      pl.textContent = Mu.playing ? '❚❚' : '▶';
      pl.setAttribute('aria-label', Mu.playing ? 'Pause' : 'Play');
      for (const id of ['music-play', 'music-next', 'music-prev']) $(id).disabled = !n;
      const sh = $('music-shuffle');
      sh.classList.toggle('on', Mu.shuffle); sh.setAttribute('aria-pressed', String(Mu.shuffle));
      const rp = $('music-repeat');
      rp.textContent = Mu.repeat === 'one' ? '↻ One' : Mu.repeat === 'off' ? '→ Off' : '↻ All';
      rp.title = Mu.repeat === 'one' ? 'Repeat this song' : Mu.repeat === 'off' ? 'Stop after the last song' : 'Repeat the whole list';
      rp.classList.toggle('on', Mu.repeat !== 'off');
      $('music-volume').value = String(Mu.volume);
      $('music-volume-val').textContent = Math.round(Mu.volume * 100) + '%';
      if (!seeking) renderProgress();
      if (full || G.renderMusicList) {
        G.renderMusicList = false;
        const list = $('music-list');
        list.textContent = '';
        if (!n) {
          const li = document.createElement('li');
          li.className = 'music-empty muted';
          li.textContent = 'Your list is empty. Add MP3s from your computer — they are copied into this browser and stay here, even offline. Nothing is uploaded to the internet.';
          list.appendChild(li);
        }
        for (const t of Mu.tracks) {
          const li = document.createElement('li');
          li.className = 'music-item' + (t.id === Mu.current ? ' current' : '');
          const play = document.createElement('button');
          play.type = 'button'; play.className = 'btn small icon'; play.dataset.id = t.id; play.dataset.act = 'play';
          play.textContent = t.id === Mu.current && Mu.playing ? '❚❚' : '▶';
          play.setAttribute('aria-label', (t.id === Mu.current && Mu.playing ? 'Pause ' : 'Play ') + t.name);
          const info = document.createElement('span'); info.className = 'music-info';
          const name = document.createElement('b'); name.textContent = t.name;
          const sub = document.createElement('span'); sub.className = 'muted';
          sub.textContent = [t.artist, OM.Music.fmtTime(t.duration), t.builtin ? 'comes with the game' : OM.Music.fmtSize(t.size)].filter(Boolean).join(' · ');
          info.append(name, sub);
          if (t.builtin) { li.classList.add('builtin'); li.append(play, info); list.appendChild(li); continue; }
          const rm = document.createElement('button');
          rm.type = 'button'; rm.className = 'btn small' + (armed === t.id ? ' danger' : ' icon'); rm.dataset.id = t.id; rm.dataset.act = 'remove';
          rm.textContent = armed === t.id ? 'Remove?' : '✕';
          rm.setAttribute('aria-label', 'Remove ' + t.name);
          li.append(play, info, rm);
          list.appendChild(li);
        }
        const own = Mu.tracks.filter((t) => !t.builtin), total = own.reduce((a, t) => a + (t.size || 0), 0);
        $('music-store').textContent = Mu.persistent
          ? (own.length ? 'Saved in this browser: ' + OM.Music.fmtSize(total) + '. ' : 'Add your own songs too. ') + 'Songs stay until you remove them or clear this site\'s data.'
          : 'This browser will not let the game keep files (a private window?), so songs last only until you close the page.';
      } else {
        for (const li of $('music-list').querySelectorAll('.music-item')) {
          const b = li.querySelector('button[data-act="play"]'), cur = b.dataset.id === Mu.current;
          li.classList.toggle('current', cur);
          b.textContent = cur && Mu.playing ? '❚❚' : '▶';
        }
      }
    };
    Mu.ready.then(() => { G.renderMusicList = true; renderMusic(false); });
  }
  function renderMusic(full) { if (G.musicRender) G.musicRender(full); }
  function setupMessenger() {
    const M = G.messenger = new OM.Messenger();
    let shown = M.status, busy = false;
    const paint = (st, text) => {
      const el = $('msg-status');
      el.textContent = text;
      el.classList.toggle('ok', st === 'on');
      el.classList.toggle('bad', st === 'error' || st === 'nogroup');
      show('msg-signout', M.signedIn);
      $('msg-signin').textContent = M.signedIn ? 'Sign in again' : 'Sign in';
    };
    M.onStatus = (st, text) => {
      paint(st, text);
      if (st !== shown && G.started) {
        if (st === 'on') say('Messenger: you are in the ' + GROUP_TAG + ' chat. ' + (G.mp ? 'Use /g to write there.' : 'Anything you type goes there (or use /g).'));
        else if (st === 'nogroup' || (st === 'error' && !M.signedIn)) say('Messenger: ' + text);
      }
      shown = st;
    };
    M.onMessage = (m, history) => {
      OM.MpUI.chatAdd({ tag: GROUP_TAG, name: m.sender_name + (m.sender_role === 'owner' ? ' ★' : ''), color: nameColor(m.sender_name), text: m.body });
      if (!history && G.audio) G.audio.play('pop');
    };
    $('msg-server').value = M.server;
    $('msg-user').value = M.username;
    const go = async () => {
      if (busy) return;
      busy = true; $('msg-signin').disabled = true;
      const r = await M.signIn($('msg-server').value, $('msg-user').value, $('msg-pass').value);
      $('msg-pass').value = '';                              // never kept on the page either
      if (r.ok) $('msg-server').value = M.server;
      busy = false; $('msg-signin').disabled = false;
      paint(M.status, r.text);
    };
    bindClick('msg-signin', go);
    bindClick('msg-signout', () => { M.signOut(); });
    $('msg-form').addEventListener('submit', (e) => { e.preventDefault(); go(); });
    for (const id of ['msg-server', 'msg-user', 'msg-pass']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    paint(M.status, M.describe());
  }

  function compass(dx, dz) {
    const a = (Math.atan2(dx, -dz) * 180) / Math.PI, names = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    return names[((Math.round(a / 45) % 8) + 8) % 8];
  }
  function runCommand(line) {
    const parts = line.slice(1).trim().split(/\s+/), c = (parts[0] || '').toLowerCase(), a = parts.slice(1), P = G.player;
    const num = (v, base) => { if (v === undefined) return NaN; if (v[0] === '~') return base + (v.length > 1 ? Number(v.slice(1)) : 0); return Number(v); };
    switch (c) {
      case 'help': case '?':
        say('Commands: /g <message> (the ' + GROUP_TAG + ' chat) · /day · /night · /time <hour 0-24> · /weather clear|rain|storm · /mode survival|creative · /tp <x> [y] <z> · /spawn · /where · /village · /seed · /music [play|pause|next|prev|shuffle|volume N] · /clear');
        break;
      case 'day': case 'night': case 'time': {
        if (G.mp) { say('In a shared world the server keeps the time.'); break; }
        if (G.realm !== 'meadow') { say('This realm has no day or night.'); break; }
        const h = c === 'day' ? 7 : c === 'night' ? 21 : a[0] === 'day' ? 7 : a[0] === 'noon' ? 12 : a[0] === 'night' ? 21 : a[0] === 'midnight' ? 0 : Number(a[0]);
        if (!isFinite(h)) { say('Usage: /time <hour 0-24>, or /time day|noon|night|midnight'); break; }
        G.sky.time = (((h % 24) + 24) % 24) / 24;
        say('The time is now ' + String(Math.floor(((h % 24) + 24) % 24)).padStart(2, '0') + ':00.');
        break;
      }
      case 'weather': {
        const k = (a[0] || '').toLowerCase();
        if (!k) { say('Weather: ' + G.weather.describe() + '. Use /weather clear|cloudy|rain|storm|auto.'); break; }
        if (G.mp) { say('In a shared world everyone has the same weather; it cannot be changed here.'); break; }
        if (!G.settings.weather) { say('Weather is switched off in Settings.'); break; }
        if (!G.weather.force(k)) { say('Usage: /weather clear|cloudy|rain|storm|auto'); break; }
        say(k === 'auto' ? 'The weather will change by itself again.' : 'The weather turns to ' + k + ' for ten minutes.');
        break;
      }
      case 'mode': case 'gamemode': case 'gm': {
        const m = (a[0] || '').toLowerCase();
        const to = m === 'c' || m === '1' || m === 'creative' ? 'creative' : m === 's' || m === '0' || m === 'survival' ? 'survival' : G.mode === 'creative' ? 'survival' : 'creative';
        setMode(to);
        say('Game mode: ' + to + '.');
        break;
      }
      case 'tp': case 'teleport': {
        const x = num(a[0], P.pos.x), three = a.length >= 3;
        const z = num(three ? a[2] : a[1], P.pos.z);
        let y = three ? num(a[1], P.pos.y) : NaN;
        if (!isFinite(x) || !isFinite(z) || (three && !isFinite(y)) || Math.abs(x) > 1e6 || Math.abs(z) > 1e6) { say('Usage: /tp <x> [y] <z>  (~ means "where I am", e.g. /tp ~10 ~ ~)'); break; }
        if (!three) y = G.realm === 'meadow' ? G.world.gen.heightAt(Math.floor(x), Math.floor(z)) + 1 : P.pos.y;
        y = Math.max(1, Math.min(OM.CONST.CY - 2, y));
        if (G.boats.riding) G.boats.dismount(P);
        P.spawnAt(x, y, z);
        say('Teleported to ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + '.');
        break;
      }
      case 'spawn':
        if (G.realm !== 'meadow') { say('Go home through a portal first.'); break; }
        if (G.boats.riding) G.boats.dismount(P);
        placePlayer(spawnPoint());
        say('Back at the world spawn.');
        break;
      case 'where': case 'pos': {
        const x = Math.floor(P.pos.x), y = Math.floor(P.pos.y), z = Math.floor(P.pos.z);
        say('You are at ' + x + ' ' + y + ' ' + z + (G.realm === 'meadow' ? ' — ' + G.world.gen.biomeAt(x, z) : '') + '.');
        break;
      }
      case 'village': {
        if (G.realm !== 'meadow') { say('There are no villages in this realm.'); break; }
        const v = G.world.gen.nearestVillage(1500, P.pos.x, P.pos.z);
        if (!v) { say('No village within 1500 blocks.'); break; }
        const dx = v.x - P.pos.x, dz = v.z - P.pos.z, d = Math.round(Math.hypot(dx, dz));
        say(d < 30 ? 'You are in a village.' : 'The nearest village is ' + d + ' blocks ' + compass(dx, dz) + ', at ' + v.x + ' ' + v.z + '.');
        break;
      }
      case 'g': case 'group': case 'gc': {
        const msg = line.replace(/^\/\S+\s*/, '');
        if (msg) groupSend(msg); else say('Messenger: ' + G.messenger.describe());
        break;
      }
      case 'seed': say('World seed: ' + G.seed); break;
      case 'clear': $('chat-log').textContent = ''; break;
      case 'music': case 'm': {
        const Mu = G.music, w = (a[0] || '').toLowerCase();
        if (!Mu.tracks.length) { say('No songs yet — press M (or Pause → Music) and add some MP3s.'); break; }
        if (w === 'next' || w === 'skip') Mu.next();
        else if (w === 'prev' || w === 'back') Mu.prev();
        else if (w === 'pause' || w === 'stop') Mu.pause();
        else if (w === 'play' || w === '') { if (w === '' && Mu.playing) Mu.pause(); else Mu.play(); }
        else if (w === 'shuffle') { Mu.setShuffle(!Mu.shuffle); say('Shuffle ' + (Mu.shuffle ? 'on' : 'off') + '.'); }
        else if (w === 'volume' || w === 'vol') {
          const v = Number(a[1]);
          if (!isFinite(v)) { say('Usage: /music volume <0-100>'); break; }
          Mu.setVolume(v / 100); say('Music volume ' + Math.round(Mu.volume * 100) + '%.');
        } else say('Usage: /music [play|pause|next|prev|shuffle|volume <0-100>]');
        break;
      }
      default: say('Unknown command "/' + c + '" — type /help');
    }
  }
  /** Runs inside the chat box's keydown handler, so requesting the mouse again is allowed (user gesture).
   *  After Escape the mouse is NOT re-requested: browsers treat Escape as "release the mouse" and would cancel
   *  the new lock at once, which would look like the user left the game. A click on the view captures it again. */
  function closeChat(viaEscape) {
    if (G.state !== 'chat') return;
    setState('playing');
    if (viaEscape === true) setLockHint(true);
    else requestLock();
  }

  const mpSaveKey = () => MP_SAVE + G.mp.host + '|' + G.mp.room;
  function loadMpSave() {
    try { const d = JSON.parse(store.get(mpSaveKey()) || 'null'); return d && d.version === 1 ? d : null; } catch (e) { return null; }
  }

  // ---------------------------------------------------------------- realms
  /** Swaps the loaded world, sky, creatures and furnace keys over to another realm. */
  function setRealm(to) {
    G.realm = to;
    if (G.boats.riding) G.boats.dismount(G.player);
    OM.Furnaces.realm = to; OM.Chests.realm = to; G.boats.setRealm(to);
    G.world.switchRealm(to, G.gens[to]);
    G.sky.setRealm(to);
    G.mobs.clear();
    G.mobs.realm = to; G.mobs.realmGen = G.gens[to];
    G.interaction.resetMining();
    applyFog();
    if (G.mp && G.mp.net) { G.mp.net.setRealm(realmNum(to)); if (G.remote) G.remote.setRealm(realmNum(to)); }   // others see you leave / arrive
  }
  /** kind: 'portal' (meadow <-> the Ashlands, 8 blocks there are 1 here) or 'gate' (a vault gate <-> the Void Isle). */
  function startTravel(kind) {
    const P = G.player;
    if (G.mp && !(G.mp.net && G.mp.net.realms)) { toast('This server is too old for portals — it needs Open Meadow 8.1.16 or newer'); G.portalCool = 6; return; }
    let to, tx, tz;
    if (kind === 'portal') {
      to = G.realm === 'meadow' ? 'ember' : 'meadow';
      tx = to === 'ember' ? P.pos.x / 8 : P.pos.x * 8; tz = to === 'ember' ? P.pos.z / 8 : P.pos.z * 8;
    } else if (G.realm === 'end') {
      to = 'meadow'; const g = G.gatePos || { x: G.spawn.x, y: G.spawn.y, z: G.spawn.z }; tx = g.x; tz = g.z;
    } else { to = 'end'; G.gatePos = { x: P.pos.x, y: P.pos.y, z: P.pos.z }; tx = 0.5; tz = -30.5; }
    setRealm(to);
    G.travel = { to, kind, tx, tz, t: 0 };
    P.vel.set(0, 0, 0); P.burning = 0;
    P.spawnAt(tx, to === 'end' ? 80 : 70, tz);
    $('portal-text').textContent = to === 'ember' ? 'Crossing into the Ashlands…' : to === 'end' ? 'Falling toward the Void Isle…' : 'Returning to the meadow…';
  }
  function finishTravel() {
    const T = G.travel, W = G.world, P = G.player;
    // in a shared world the blocks built on arrival (a shrine, the landing platform) are sent once the server knows where you are
    const queue = [], net = G.mp && G.mp.net, qnet = net ? { sendBlock: (x, y, z, v) => { queue.push([x, y, z, v]); return true; } } : null;
    let spot;
    if (T.to === 'end') spot = OM.Realms.arriveEnd(W, qnet);
    else if (T.kind === 'gate') spot = G.gatePos ? { x: G.gatePos.x, y: G.gatePos.y, z: G.gatePos.z + 3, yaw: 0 } : (() => { const s = spawnPoint(); return { x: s.x, y: s.y, z: s.z, yaw: 0 }; })();   // beside the gate, not inside it
    else spot = OM.Realms.arrive(W, T.to, T.tx, T.tz, qnet);
    P.spawnAt(spot.x, spot.y, spot.z);
    if (net) { net.setRealm(realmNum(G.realm)); net.update(0, P); for (const q of queue) net.sendBlock(q[0], q[1], q[2], q[3]); }
    if (T.kind === 'gate' && T.to === 'meadow') placePlayer({ x: spot.x, y: spot.y, z: spot.z, exact: true });
    P.yaw = spot.yaw; P.pitch = -0.05; P.vel.set(0, 0, 0);
    G.travel = null; G.portalT = 0; G.portalCool = 3.5; G.fade = 1;
    if (T.to === 'end') spawnBoss();
    toast(T.to === 'ember' ? 'The Ashlands — lava below, fire above' : T.to === 'end' ? 'The Void Isle' : 'Home again', 2200);
    saveGame(true);
  }
  function spawnBoss() {
    if (G.endState.bossDead || G.mobs.alive().some((m) => m.type.boss)) return;
    const m = G.mobs.spawn('starwyrm', 0, OM.Realms.ISLE_TOP + 16, 0);
    m.cx = 0; m.cz = 0; m.cy = OM.Realms.ISLE_TOP;
    if (G.endState.bossHealth) m.health = Math.max(1, Math.min(m.maxHealth, G.endState.bossHealth));
  }
  function updatePortals(dt) {
    const P = G.player, po = $('portal-overlay');
    if (G.travel) {
      G.travel.t += dt;
      let ready = true;
      for (let dz = -2; dz <= 2 && ready; dz++) for (let dx = -2; dx <= 2; dx++) {
        const c = G.world.getChunk((Math.floor(G.travel.tx) >> 4) + dx, (Math.floor(G.travel.tz) >> 4) + dz);
        if (!c || !c.generated) { ready = false; break; }
      }
      if (ready || G.travel.t > 25) finishTravel();
    } else if (P.inPortal && !P.dead) {
      if (G.portalCool <= 0) { G.portalT += dt; if (G.portalT >= 2.2) { G.portalT = 0; startTravel(P.inPortal); } }
    } else G.portalT = Math.max(0, G.portalT - dt * 3);
    G.portalCool = Math.max(0, G.portalCool - dt);
    let a = 0;
    if (G.travel) a = 1;
    else if (G.fade > 0) { G.fade = Math.max(0, G.fade - dt * 0.8); a = G.fade; }
    else if (P.inPortal && G.portalCool <= 0) a = Math.min(0.85, G.portalT / 2.2);
    po.style.opacity = a.toFixed(2);
    $('portal-text').style.opacity = G.travel ? '1' : '0';
  }

  // ---------------------------------------------------------------- backups
  /** The whole single-player save (world edits in every realm, inventory, furnaces, progress) as a text file. */
  function exportText() {
    if (G.started && !G.mp) saveGame(true);
    return store.get(SAVE_KEY);
  }
  function exportWorld() {
    if (G.mp) { toast('In a multiplayer room the world lives on the server — there is nothing to export here'); return; }
    const text = exportText();
    if (!text) { toast('Play for a moment first, so there is something to back up'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = 'open-meadow-world-' + (G.seed || 'save') + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('World exported (' + Math.max(1, Math.round(text.length / 1024)) + ' KB) — keep the file somewhere safe', 3200);
  }
  /** Validates a backup and makes it the saved world; the page then reloads into it. Returns an error text or '' on success. */
  function importText(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { return 'That file is not a world backup (it is not valid JSON).'; }
    if (!d || d.version !== 1 || !Number.isFinite(d.seed) || !d.inventory || !Array.isArray(d.inventory.slots) || !d.world || typeof d.world !== 'object') return 'That file is not an Open Meadow world backup.';
    if (!store.set(SAVE_KEY, JSON.stringify(d))) return 'Your browser has no room to store that world.';
    G.started = false;                                    // so the unload handler does not overwrite it with the old world
    window.location.reload();
    return '';
  }
  function importWorld(file) {
    if (G.mp) { toast('Leave the multiplayer room first — imports replace your single-player world'); return; }
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) { toast('That file is too large to be a world backup'); return; }
    if (!window.confirm('Replace your current world with "' + file.name + '"? The world you have now will be overwritten.')) return;
    const r = new FileReader();
    r.onload = () => { const err = importText(String(r.result)); if (err) toast(err, 3600); };
    r.onerror = () => toast('The file could not be read');
    r.readAsText(file);
  }
  G.exportText = exportText; G.importText = importText;
  G.setRealm = (to) => setRealm(to);   // for the console and the browser tests

  // ---------------------------------------------------------------- saving
  function saveGame(silent) {
    if (!G.started) return false;
    if (G.mp) { // the world is on the server: keep only this player's inventory, per server + room
      const ok = store.set(mpSaveKey(), JSON.stringify({ version: 1, seed: G.seed, savedAt: Date.now(), inventory: G.inventory.serialize(), furnaces: OM.Furnaces.serialize(), chests: OM.Chests.serialize(), boats: G.boats.serialize(), companion: G.companion.serialize(), mode: G.mode }));
      if (!silent) toast(ok ? 'Inventory saved (the world lives on the server)' : 'Could not save — browser storage is unavailable or full');
      return ok;
    }
    const P = G.player;
    const data = {
      version: 1, seed: G.seed, time: G.sky.time, savedAt: Date.now(),
      player: { x: P.pos.x, y: P.pos.y, z: P.pos.z, yaw: P.yaw, pitch: P.pitch, health: P.health, food: P.food },
      realm: G.realm, gatePos: G.gatePos, end: G.endState, bedSpawn: G.bedSpawn || null, mode: G.mode, mobs: G.mobsOn !== false,
      inventory: G.inventory.serialize(), furnaces: OM.Furnaces.serialize(), chests: OM.Chests.serialize(), boats: G.boats.serialize(), companion: G.companion.serialize(), world: G.world.serialize()
    };
    const ok = store.set(SAVE_KEY, JSON.stringify(data));
    if (ok) G.save = data;
    if (!silent) toast(ok ? 'World saved' : 'Could not save — browser storage is unavailable or full');
    return ok;
  }

  // ------------------------------------------------------------------ HUD
  function updateHUD() {
    const P = G.player;
    const boss = G.mobs && G.realm === 'end' ? G.mobs.alive().find((m) => m.type.boss) : null;
    $('boss-bar').classList.toggle('hidden', !boss);
    if (boss) { $('boss-hp').style.width = Math.max(0, (100 * boss.health) / boss.maxHealth).toFixed(0) + '%'; G.endState.bossHealth = boss.health; }
    const tm = G.mobs && G.mobs.target;
    $('mob-bar').classList.toggle('hidden', !tm);
    if (tm) { $('mob-name').textContent = tm.name || tm.type.name; $('mob-hp').style.width = Math.max(0, (100 * tm.health) / tm.maxHealth).toFixed(0) + '%'; }
    const hearts = $('hearts').children;
    for (let i = 0; i < hearts.length; i++) {
      const v = P.health - i * 2;
      hearts[i].className = v >= 2 ? 'heart full' : v === 1 ? 'heart half' : 'heart empty';
    }
    const food = $('hunger').children;
    for (let i = 0; i < food.length; i++) {
      const v = P.food - i * 2;
      food[i].className = v >= 2 ? 'drum full' : v === 1 ? 'drum half' : 'drum empty';
    }
    $('hunger').classList.toggle('starving', P.food <= 0);
    const bubbles = $('bubbles');
    const showAir = P.headUnder || P.air < P.maxAir - 0.05;
    bubbles.classList.toggle('hidden', !showAir);
    if (showAir) {
      const n = Math.ceil((P.air / P.maxAir) * 10);
      const b = bubbles.children;
      for (let i = 0; i < b.length; i++) b[i].className = i < n ? 'bubble' : 'bubble empty';
    }
    if (G.debug) {
      const W = G.world, c = G.camera.position;
      const wl = G.wildlife.activeCount();
      const info = G.renderer.info.render;
      let visible = 0;
      for (const ch of W.chunks.values()) if (ch.meshed && ch.visible) visible++;
      $('debug').textContent =
        `Open Meadow v${OM.VERSION || '?'}  ·  ${G.fps} fps\n` +
        `XYZ ${P.pos.x.toFixed(1)} / ${P.pos.y.toFixed(1)} / ${P.pos.z.toFixed(1)}   chunk ${Math.floor(P.pos.x) >> 4}, ${Math.floor(P.pos.z) >> 4}\n` +
        `Biome ${W.gen.biomeAt(Math.floor(c.x), Math.floor(c.z))}   time ${G.sky.timeString()}\n` +
        `Weather ${G.weather.describe()}\n` +
        `Chunks ${W.chunks.size} loaded, ${visible} visible   water ${G.water.lastUpdates}/tick (${G.water.pending.size} queued)\n` +
        `Wildlife ${wl.butterflies} butterflies, ${wl.bees} bees   flowers nearby ${G.wildlife.flowers.length}\n` +
        `Draw calls ${info.calls}   triangles ${(info.triangles / 1000).toFixed(0)}k\n` +
        `${P.onGround ? 'on ground' : 'airborne'}${P.inWater ? '  in water ' + (P.submerged * 100).toFixed(0) + '%' : ''}${P.headUnder ? '  submerged' : ''}\n` +
        (G.mp ? `Multiplayer ${G.mp.host} / ${G.mp.room}  ·  ${G.mp.net.players.size + 1} online  ·  ping ${G.mp.net.rtt} ms\n` : '') +
        `Seed ${G.seed}`;
    }
  }

  // ------------------------------------------------------------- main loop
  function loop(nowMs) {
    requestAnimationFrame(loop);
    const t = nowMs / 1000;
    let dt = G.lastT ? t - G.lastT : 1 / 60;
    G.lastT = t;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.1) dt = 0.1;
    try { if (G.ready) { OM.Pad.update(dt); padEffects(dt); } frame(dt); } catch (err) { reportError(err); }
    const i = G.input;
    i.leftPressed = i.rightPressed = i.middlePressed = false;
  }

  function loadingStep() {
    const p = G.startPos;
    G.world.update(p.x, p.z, 30);
    const r = G.world.readiness(p.x, p.z, 3);
    setLoading(0.12 + 0.88 * (r.ready / r.total), r.ready < r.total ? `Growing the meadow… ${r.ready}/${r.total}` : 'Ready');
    if (r.ready >= r.total) {
      G.ready = true;
      setState('menu');
      $('menu-status').textContent = G.mp ? `Connected to ${G.mp.host} · room "${G.mp.room}" · ${G.mp.net.players.size + 1} online`
        : G.save ? 'Your meadow is waiting where you left it.' : 'A fresh meadow has been generated for you.';
      if (G.pendingMpDialog) { G.pendingMpDialog = false; $('btn-multiplayer').click(); }
    }
  }

  /** The shared atmosphere uniforms (engine/weather.js): warm haze toward the sun, valley mist, wet ground, wind. */
  function updateAtmosphere() {
    const A = OM.Atmos.uniforms, S = G.sky, W = G.weather, meadow = G.realm === 'meadow', real = G.settings.effects !== 'simple';
    A.uSunDir.value.copy(S.sunDir);
    A.uSunFog.value.copy(S.sunColor).lerp(S.fogColor, 0.35);
    const up = OM.Noise.smoothstep(-0.06, 0.08, S.sunDir.y);
    A.uScatter.value = real && meadow ? up * (0.3 + 0.7 * S.golden) * (1 - 0.85 * W.cloud) * (1 - G.underwater) : 0;
    const t = S.time, dawn = Math.max(0, 1 - Math.abs(t - 0.255) / 0.075);   // around six in the morning
    A.uMist.value = real && meadow ? Math.min(0.85, dawn * 0.75 + W.rain * 0.4) * (1 - G.underwater) : 0;
    A.uWet.value = meadow ? W.wet : 0;
    A.uWind.value = meadow ? W.wind : 1;
    G.nature.uniforms.uWind.value = A.uWind.value;
  }
  let UNDERWATER_FOG = null, tmpColor = null; // created lazily: THREE may be missing at load time
  function applyFog() {
    if (!UNDERWATER_FOG) { UNDERWATER_FOG = new THREE.Color(0.06, 0.26, 0.32); tmpColor = new THREE.Color(); }
    let far = Math.max(40, G.world.renderDistance * 16 - 6), near = far * 0.5;
    if (G.realm === 'ember') { far = Math.min(far, 84); near = 16; }
    const rain = G.realm === 'meadow' ? G.weather.rain : 0;
    far *= 1 - 0.45 * rain; near *= 1 - 0.7 * rain;                          // rain closes in the view
    const u = G.underwater;
    const fog = G.scene.fog;
    fog.near = near + (0.5 - near) * u;
    fog.far = far + (22 - far) * u;
    tmpColor.copy(UNDERWATER_FOG).multiplyScalar(0.35 + 0.65 * G.sky.daylight);
    fog.color.copy(G.sky.fogColor).lerp(tmpColor, u);
    G.renderer.setClearColor(fog.color);
    G.sky.material.uniforms.uFogColor.value.copy(fog.color);
    G.fog.near = fog.near; G.fog.far = fog.far; G.fog.color.copy(fog.color);
  }

  function nearestBeeDistance() {
    let best = 99;
    const p = G.camera.position;
    for (const b of G.wildlife.bees.list) if (b.active) { const d = b.pos.distanceTo(p); if (d < best) best = d; }
    return best;
  }

  /** True when you hold a light (a glowlamp, or a hand lantern with charge left) or stand close to a glowing block. */
  function heldLight() {
    const s = G.inventory.selectedItem();
    if (!s) return false;
    if (s.id === OM.B.GLOWLAMP || s.id === OM.B.TORCH) return true;
    return s.id === OM.I.LANTERN && (s.dmg || 0) < OM.Items.get(OM.I.LANTERN).dur - 1;
  }
  function playerLit() {
    if (heldLight()) return true;
    const now = G.time;
    if (G.litCheckT === undefined || now - G.litCheckT > 0.5) {
      G.litCheckT = now; G.litNear = false;
      const W = G.world, p = G.player.pos, x0 = Math.floor(p.x), y0 = Math.floor(p.y), z0 = Math.floor(p.z), GLOW = OM.Blocks.GLOW;
      for (let y = y0 - 2; y <= y0 + 4 && !G.litNear; y++) for (let z = z0 - 4; z <= z0 + 4 && !G.litNear; z++) for (let x = x0 - 4; x <= x0 + 4; x++) {
        const id = W.getBlock(x, y, z);
        if (id === OM.B.GLOWLAMP || (GLOW[id] && id !== OM.B.LAVA)) { G.litNear = true; break; }
      }
    }
    return G.litNear;
  }
  /** The light in your hand, and the hand lantern's charge running down (one point a second; coal refills it). */
  function updateHandLight(dt) {
    const on = G.state !== 'menu' && heldLight();
    const L = G.handLight;
    L.intensity += ((on ? 1.7 : 0) - L.intensity) * Math.min(1, dt * 8);
    L.position.copy(G.camera.position);
    const s = G.inventory.selectedItem();
    if (s && s.id === OM.I.LANTERN && !G.player.creative && G.state === 'playing') {
      G.lanternT = (G.lanternT || 0) + dt;
      if (G.lanternT >= 1) {
        G.lanternT = 0;
        const max = OM.Items.get(OM.I.LANTERN).dur - 1;
        if ((s.dmg || 0) < max) {
          s.dmg = (s.dmg || 0) + 1;
          if (s.dmg >= max) toast('Your hand lantern has gone out — craft it with a piece of coal to refill it', 3200);
          G.inventory.render();
        }
      }
    }
  }

  function frame(dt) {
    const st = G.state;
    if (st === 'loading') { loadingStep(); return; }
    if (st === 'boot') return;
    const P = G.player, cam = G.camera;
    const simulate = st === 'playing' || st === 'inventory' || st === 'chat';
    G.time += dt;

    if (simulate) {
      const k = G.input.keys, turn = 2.2 * dt;
      if (st === 'playing') {
        if (k.has('ArrowLeft')) P.yaw += turn;
        if (k.has('ArrowRight')) P.yaw -= turn;
        if (k.has('ArrowUp')) P.look(0, -turn / 0.0022, 0.0022, false);
        if (k.has('ArrowDown')) P.look(0, turn / 0.0022, 0.0022, false);
      }
      if (G.world.isAreaReady(P.pos.x, P.pos.z) && !G.travel) {
        G.acc += dt;
        const inp = st === 'playing' ? moveInput() : NO_INPUT;
        if (G.boats.riding && inp.sneak) G.boats.dismount(P);      // crouch to step out of a boat
        let n = 0;
        while (G.acc >= STEP && n < 12) {
          G.boats.update(STEP, G.time, P, inp);                   // a boat you sit in carries you instead of your legs
          if (!G.boats.riding) P.step(STEP, inp);
          G.acc -= STEP; n++;
        }
        if (n >= 12) G.acc = 0;
      } else { G.acc = 0; P.prev.copy(P.pos); }
      P.updateCamera(cam, dt, G.acc / STEP, { fov: G.settings.fov, bob: G.settings.viewBob });
    } else if (st === 'menu' && !G.started) {
      // title screen: slow orbit around the place the player will appear
      const a = G.time * 0.045, s = G.startPos;
      const cx = s.x + Math.cos(a) * 18, cz = s.z + Math.sin(a) * 18;
      const ground = G.world.topY(Math.floor(cx), Math.floor(cz));
      const cy = Math.max(s.y + 8.5, ground + 4);
      G.menuCamY = G.menuCamY === undefined ? cy : G.menuCamY + (cy - G.menuCamY) * Math.min(1, dt * 2);
      cam.position.set(cx, G.menuCamY, cz);
      cam.lookAt(s.x, s.y + 1.5, s.z);
    }

    const center = st === 'menu' && !G.started ? G.startPos : P.pos;
    if (!G.centerVec) G.centerVec = new THREE.Vector3();
    G.centerVec.set(center.x, center.y, center.z);
    G.world.update(center.x, center.z, st === 'menu' ? 10 : 6);
    if (simulate || st === 'menu') {
      G.water.update(dt);
      if (simulate && !G.mp) G.world.randomTick(P.pos.x, P.pos.z, dt); // grass growth is local-only, so it stays off in shared worlds
    }
    if (G.mp) {
      if (G.started) G.mp.net.update(dt, P);   // not before the player has been placed in the world
      G.remote.update(dt, cam.position);
      G.sky.time = G.mp.net.dayTime();
    }

    const s = G.water.surfaceAt(Math.floor(cam.position.x), Math.floor(cam.position.y), Math.floor(cam.position.z));
    const under = s > cam.position.y + 0.02 ? 1 : 0;
    G.underwater += (under - G.underwater) * Math.min(1, dt * 7);
    if (Math.abs(G.underwater - under) < 0.01) G.underwater = under;

    const live = simulate || st === 'menu';
    if (live) G.weather.update(Math.min(dt, 0.1), { cam: cam.position, realm: G.realm, underwater: G.underwater, daylight: G.sky.daylight });
    G.sky.update(live ? dt : 0, cam.position, G.underwater);
    updateAtmosphere();
    applyFog();
    G.materials.common.uTime.value = G.time;
    G.nature.update(G.time, cam.position, G.sky.daylight, G.underwater, G.pixelScale);
    if (live) G.wildlife.update(dt, G.centerVec, G.sky.daylight, G.fog.color, G.fog.near, G.fog.far);
    G.water.updateUniforms(G.time, G.sky, G.fog.near, G.fog.far, G.fog.color, G.realm === 'meadow' ? G.weather : null);
    G.interaction.setHandLight(G.sky.daylight, G.sky.sun.color);
    if (simulate) {
      G.interaction.update(dt, G.input, st === 'playing' && !G.travel);
      OM.Furnaces.update(Math.min(dt, 0.25));
      if (!G.travel) OM.Crops.update(Math.min(dt, 0.25));
      if (G.started && !G.travel) G.companion.update(Math.min(dt, 0.1), G.time);
      updateHandLight(dt);
      G.inventory.update();
      if (G.started && !G.travel) G.mobs.update(Math.min(dt, 0.1), { daylight: G.sky.daylight, realm: G.realm });
      updatePortals(dt);
      if (G.pendingPlace) {                                  // waiting for the ground at the respawn point to load
        const q = G.pendingPlace, P = G.player;
        q.t += dt;
        if (G.world.isAreaReady(q.x, q.z)) { G.pendingPlace = null; placePlayer(q); }
        else { P.pos.set(q.x, Math.max(q.y, OM.CONST.SEA + 2) + 1, q.z); P.prev.copy(P.pos); P.vel.set(0, 0, 0); P.fallStart = null; }
      }
      // safety net: stuck inside solid blocks for half a second -> lifted UP to the surface above (in the Ashlands, which have a roof: to the nearest space above)
      if (G.started && !G.travel && !G.pendingPlace && !G.player.dead && G.world.isAreaReady(G.player.pos.x, G.player.pos.z)) {
        const P = G.player;
        if (!P.boxFree(P.pos.x, P.pos.y, P.pos.z, P.height)) {
          G.stuckT = (G.stuckT || 0) + dt;
          if (G.stuckT > 0.5) { G.stuckT = 0; P.pos.y = safeY(P.pos.x, G.realm === 'meadow' ? G.world.topY(Math.floor(P.pos.x), Math.floor(P.pos.z)) + 1 : P.pos.y, P.pos.z); P.prev.copy(P.pos); P.vel.set(0, 0, 0); P.fallStart = null; }
        } else G.stuckT = 0;
      }
      if (G.endingTimer > 0 && (G.endingTimer -= dt) <= 0) { G.endingTimer = -1; if (document.pointerLockElement) document.exitPointerLock(); setState('ending'); }
    }
    if (G.messenger && st !== 'loading') G.messenger.update(Math.min(dt, 1));
    G.audio.update(dt, { daylight: G.sky.daylight, underwater: G.underwater, beeDist: nearestBeeDistance(), paused: !live });

    $('underwater-overlay').style.opacity = (G.underwater * 0.85).toFixed(3);
    $('lava-overlay').style.opacity = P.lavaHead ? '0.94' : '0';
    $('fire-overlay').style.opacity = P.burning > 0 && !P.dead ? (0.55 + 0.25 * Math.sin(G.time * 11)).toFixed(2) : '0';

    G.frames++; G.fpsTime += dt;
    if (G.fpsTime >= 0.5) { G.fps = Math.round(G.frames / G.fpsTime); G.frames = 0; G.fpsTime = 0; }
    G.hudTimer -= dt;
    if (simulate && G.hudTimer <= 0) { G.hudTimer = 0.1; updateHUD(); }
    if (st === 'playing') {
      G.saveTimer += dt;
      if (G.saveTimer > 60) { G.saveTimer = 0; saveGame(true); }
    }

    const r = G.renderer;
    r.info.reset();
    r.clear();
    r.render(G.scene, cam);
    if (simulate && G.interaction.handMesh) {
      r.clearDepth();
      r.render(G.interaction.handScene, G.interaction.handCamera);
    }
  }

  // a copy of the game first checks its server for a newer version (engine/updater.js) and may turn into it
  const begin = () => { const U = OM.Updater; if (U && U.gate) U.gate.then(boot); else boot(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin);
  else begin();
})();
