/* Open Meadow — engine/companion.js
 * Glimmer: a small glowing moth kept in a glass jar. Let it out (right-click with the jar) and it flutters at your
 * shoulder, answers when you talk in the chat (say its name, or just talk while it is close), finds ore, warns you
 * about the dark, points you home and explains recipes — all from what it can read in the world, no outside service.
 *
 * But it changes. Each day it spends out of the jar it drifts further from the friendly helper it started as:
 *   stage 0  bright and cheerful
 *   stage 1  quieter, cryptic, a little wrong
 *   stage 2  it knows things it should not (where you have been, what you carry, how often you died)
 *   stage 3  on that night it becomes the Hollow Moth and hunts you until dawn. It cannot be hurt — only light
 *            (a glowlamp or a lit hand lantern in your hand, or a glowing block close by) keeps it at bay.
 * Kindness slows the change (thank it, feed it a glowlamp), cruelty speeds it up (insults, a blow), and a moth that
 * trusts you enough never turns. Surviving the night breaks the spell for a while: it wakes as a moth again.
 * Back in the jar it rests, and comes out friendly again; only the Hollow Moth is too big for it.
 * Single player and per player in a shared room (other players do not see your Glimmer). */
(function () {
  'use strict';
  const OM = window.OM;
  const B = OM.B, I = OM.I;
  const NAME = 'Glimmer';
  const TRUST0 = 5, TRUST_MAX = 10;

  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const fmt = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? v[k] : m));
  function compass(dx, dz) {
    const a = (Math.atan2(dx, -dz) * 180) / Math.PI, names = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    return names[((Math.round(a / 45) % 8) + 8) % 8];
  }

  // ------------------------------------------------------------------ what it says (all original lines)
  const LINES = {
    release: ['Oh! Light! Air! Hello, hello — I am Glimmer. I will stay close. Talk to me any time (press T).'],
    greet: [['Hello again! The meadow smells of rain today.', 'Hi! I was just counting the stars that are not out yet.', 'Hello, friend!'],
      ['Hello.', 'You came back to talk. Good.', 'Hm? Oh. Hello.'],
      ['Hello, {name}. I was watching you.', 'I know. I heard you coming.', 'You say hello as if I had gone anywhere.'],
      ['Hello. Not long now.', 'Hello. Tonight, I think.']],
    who: [['I am Glimmer! A moth made of a little bit of lamplight. I like warm things and you.', 'Glimmer. I lived in the jar until you opened it. Thank you for that!'],
      ['I am Glimmer. I think. I used to be sure.', 'A moth. A light. Something that remembers the jar.'],
      ['I am what flies beside you while you are not looking.', 'You know my name. You gave it no thought at all.'],
      ['I am getting bigger.']],
    help: [['Ask me where to find ore (diamonds, iron, gold, coal, jade), how long until night, whether it is safe, the way home, the nearest village, or how to make something — "how do I make a boat?"'],
      ['Ore. Night. Danger. Home. Recipes. Ask, and I will look.'],
      ['I can find anything you want. I have been finding things for a while now.'],
      ['Help? You should keep a light.']],
    thanks: [['You are welcome! This is fun.', 'Aw. Happy to help!', 'Any time!'],
      ['...thank you. That helps, somehow.', 'Kind words keep the jar-cold away.'],
      ['Nobody has thanked me in a long while. Thank you.', 'Say it again. It makes the noise quieter.'],
      ['It may not be enough.', 'Keep saying it.']],
    insult: [['Oh. That stung a bit.', 'I am only trying to help...'],
      ['I will remember that.', 'That was unkind.'],
      ['I remember everything you say.', 'Careful.'],
      ['Tonight, then.']],
    hurt: ['Ow! Why would you do that?', 'That hurt.', 'I will not forget that.'],
    feed: ['Mmm, warm light! Thank you!', 'Oh, that tastes like summer.', 'Light! I feel brighter already.'],
    jar: ['Back in the jar? All right. Let me out again soon!', 'Cosy. Goodnight!'],
    jar_odd: ['The jar. I remember the jar. ...Goodnight.', 'Fine. It is quiet in there.'],
    refuse_jar: ['No. I do not want to go back in there.', 'The jar is too small now.'],
    unknown: [['Hmm? I did not quite follow. Ask me "help" to hear what I can do.', 'I like the sound of your voice anyway!'],
      ['...', 'I heard you. I am thinking.', 'Say it differently.'],
      ['I know what you meant.', 'You keep talking. I keep listening.'],
      ['Shh.']],
    feel: [['Wonderful! Every leaf is so green.', 'Bright and fluttery!'],
      ['Strange. Like the jar is still around me.', 'Fine. Mostly.'],
      ['Hungry.', 'Awake. Very awake.'],
      ['Big.']],
    joke: [['Why did the moth stay home? Too many lamps out there to choose from!', 'What do you call a sheep with no wool? A woolhorn on a hot day!'],
      ['Here is one: what goes around and never comes back? ...I forgot the end.'],
      ['Here is a joke: you think the lamp keeps you safe.'],
      ['No more jokes.']],
    sing: [['La la la, the meadow is wide, la la la, I am by your side!'], ['Hmm hmm hmm... I forget the words.'], ['La. La. La. In the dark. In the dark.'], ['...']],
    // spoken on its own now and then
    ambient: [['What a lovely day for digging!', 'Did you know glowlamps keep the dark away? I love them.', 'If you find a village, the librarian likes jade.', 'I saw a butterfly. We are cousins, sort of.'],
      ['Do you ever hear something under the ground?', 'I dreamt of the jar again.', 'The nights feel longer than they used to.', 'Do not mind me.'],
      ['You have changed {edits} blocks of this world. I counted.', 'You died {deaths} times. I was there every time.', 'You carry {food} food. It will not be enough.', 'You were at {oldpos} not long ago. Why did you leave?', 'I know where your bed is. {bed}', 'Your spawn is {spawn}. I could find it in the dark.'],
      ['Keep a light close tonight.', 'I can feel the jar breaking.', 'Tonight.']],
    dusk: [['The sun is setting — stay near some light!'], ['It is getting dark.'], ['Here comes the dark. I like it more than I used to.'], ['Here it comes.']],
    lowhp: [['You are hurt! Eat something and rest a moment.'], ['You are bleeding light.'], ['So fragile.'], ['Soon.']],
    hunt_start: ['THE JAR IS GONE.', 'You let me out. Now run.', 'Keep your light burning. If you can.'],
    hunt_kept: ['Put the light down.', 'You cannot hold it forever.', 'I can wait.', 'Darkness is patient.'],
    hunt_hit: ['There you are.', 'Found you.', 'So small.'],
    dawn: ['...the sun. I am small again. I am sorry. I could not stop it.', 'Morning. I — what happened? Why are you looking at me like that?'],
    far: ['I heard that, you know. From all the way over here.']
  };

  // what each question looks for
  const ORE = [[/diamond/, B.DIAMOND_ORE, 'diamonds'], [/iron/, B.IRON_ORE, 'iron'], [/gold/, B.GOLD_ORE, 'gold'], [/coal/, B.COAL_ORE, 'coal'],
    [/jade/, B.JADE_ORE, 'jade'], [/lava/, B.LAVA, 'lava']];

  /** Joins boxes into one geometry (Glimmer's furry body). */
  function mergeBoxes(list) {
    const pos = [], nor = [], idx = [];
    for (const g of list) {
      const base = pos.length / 3, p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); }
      for (const i of g.index.array) idx.push(base + i);
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    out.setIndex(idx);
    return out;
  }
  /** A flat wing from an outline (x outward from the body, y toward the head), with UVs spread over the outline's box. */
  function shapeGeo(pts) {
    const sh = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ShapeGeometry(sh);
    g.computeBoundingBox();
    const bb = g.boundingBox, p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) - bb.min.x) / (bb.max.x - bb.min.x), (p.getY(i) - bb.min.y) / (bb.max.y - bb.min.y));
    return g;
  }
  /** The wing pattern, painted once: pale scales, darker edges, fine veins and an eye spot. Kept light so the stage colour tints it. */
  let WING_TEX = null;
  function wingTexture() {
    if (WING_TEX) return WING_TEX;
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d');
    const gr = x.createLinearGradient(0, 0, 64, 0); gr.addColorStop(0, '#fff'); gr.addColorStop(0.75, '#f2efe8'); gr.addColorStop(1, '#bdb4a6');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 260; i++) { const v = 215 + Math.random() * 40 | 0; x.fillStyle = `rgba(${v},${v - 6},${v - 14},0.5)`; x.fillRect(Math.random() * 64, Math.random() * 64, 2, 1); }   // scales
    x.strokeStyle = 'rgba(150,135,110,0.55)'; x.lineWidth = 1;
    for (let i = 0; i < 6; i++) { x.beginPath(); x.moveTo(0, 32); x.quadraticCurveTo(28, 32 + (i - 2.5) * 6, 64, 6 + i * 10.5); x.stroke(); }                    // veins
    x.fillStyle = 'rgba(120,96,70,0.75)'; x.beginPath(); x.arc(42, 34, 7, 0, Math.PI * 2); x.fill();                                                      // eye spot
    x.fillStyle = 'rgba(255,250,235,0.95)'; x.beginPath(); x.arc(42, 34, 4, 0, Math.PI * 2); x.fill();
    x.fillStyle = 'rgba(60,44,30,0.9)'; x.beginPath(); x.arc(43, 33, 1.8, 0, Math.PI * 2); x.fill();
    WING_TEX = new THREE.CanvasTexture(c);
    return WING_TEX;
  }

  class Companion {
    /** o: { world, scene, player, inventory, sky, say(text, phase), toast, audio, lit(), realm(), spawn(), bed(), gen } */
    constructor(o) {
      Object.assign(this, o);
      this.reset();
      this.build();
    }
    reset() {
      this.out = false; this.x = 0; this.y = 0; this.z = 0;
      this.days = 0; this.trust = TRUST0; this.anger = false; this.hunting = false; this.huntsSurvived = 0;
      this.deaths = 0; this.lastT = null; this.talkedToday = false; this.lastKind = -100; this.oldPos = [];
      this.ambientT = 60 + Math.random() * 60; this.queue = []; this.hitCd = 0; this.duskSaid = false; this.lowSaid = false;
      this.linger = 0; this.lingerPos = null; this.posT = 0; this.t = 0; this.blink = 0;
    }

    // ------------------------------------------------------------------ looks
    build() {
      const mk = (geo, color, opts) => new THREE.Mesh(geo, new THREE.MeshBasicMaterial(Object.assign({ color, transparent: true, depthWrite: false }, opts || {})));
      const moth = new THREE.Group();
      moth.rotation.order = 'YXZ';                         // turn, then pitch, then bank
      // a fuzzy body: a round thorax, a ringed abdomen that tapers, and a small head
      const fur = (w, h, d, z, y) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(0, y || 0, z); return g; };
      this.body = mk(mergeBoxes([fur(0.12, 0.11, 0.12, -0.04, 0.01), fur(0.1, 0.09, 0.07, 0.05), fur(0.085, 0.08, 0.07, 0.11), fur(0.065, 0.065, 0.06, 0.165), fur(0.04, 0.045, 0.04, 0.205)]), 0xffe08a, { transparent: false, depthWrite: true });
      this.fuzz = mk(new THREE.BoxGeometry(0.15, 0.06, 0.1), 0xfff1c0, { opacity: 0.55 }); this.fuzz.position.set(0, 0.05, -0.05);   // the soft collar
      this.head = mk(new THREE.BoxGeometry(0.085, 0.08, 0.07), 0xfff4c8, { transparent: false, depthWrite: true }); this.head.position.z = -0.14;
      for (const side of [1, -1]) { const e = mk(new THREE.BoxGeometry(0.028, 0.032, 0.03), 0x2a1c10, { transparent: false }); e.position.set(side * 0.04, 0.005, -0.165); moth.add(e); }
      this.halo = mk(new THREE.SphereGeometry(0.22, 10, 8), 0xffd070, { opacity: 0.12, blending: THREE.AdditiveBlending });
      // shaped, patterned wings: a long front wing and a rounder back wing on each side, hinged at the thorax
      const tex = wingTexture();
      const front = shapeGeo([[0, 0.02], [0.1, 0.06], [0.24, 0.1], [0.36, 0.08], [0.39, 0.02], [0.34, -0.05], [0.2, -0.08], [0.06, -0.06], [0, -0.03]]);
      const back = shapeGeo([[0, 0], [0.08, 0.02], [0.2, 0.0], [0.26, -0.07], [0.22, -0.15], [0.12, -0.17], [0.04, -0.12], [0, -0.05]]);
      this.wings = []; this.backWings = [];
      for (const side of [1, -1]) {
        const fw = mk(front, 0xe4f4ff, { opacity: 0.94, side: THREE.DoubleSide, map: tex });
        const bw = mk(back, 0xe4f4ff, { opacity: 0.9, side: THREE.DoubleSide, map: tex });
        fw.rotation.x = bw.rotation.x = -Math.PI / 2;
        bw.position.y = -0.004; bw.position.z = 0.02;
        const pivot = new THREE.Group(); pivot.add(fw); pivot.scale.x = side; pivot.position.set(0, 0.05, -0.04);
        const pivotB = new THREE.Group(); pivotB.add(bw); pivotB.scale.x = side; pivotB.position.set(0, 0.045, 0.0);
        moth.add(pivot, pivotB); this.wings.push(pivot); this.backWings.push(pivotB);
      }
      // feathery antennae and three pairs of thin legs
      this.antennae = [];
      for (const side of [1, -1]) {
        const a = new THREE.Group(); a.position.set(side * 0.025, 0.035, -0.17); a.rotation.set(0.55, side * 0.45, 0);
        const stem = mk(new THREE.BoxGeometry(0.012, 0.012, 0.17), 0xfff4c8, { transparent: false }); stem.position.z = -0.085; a.add(stem);
        const plume = mk(new THREE.PlaneGeometry(0.07, 0.15), 0xfff4c8, { opacity: 0.5, side: THREE.DoubleSide }); plume.rotation.x = -Math.PI / 2; plume.position.z = -0.09; a.add(plume);
        moth.add(a); this.antennae.push(a);
        for (let i = 0; i < 3; i++) { const l = mk(new THREE.BoxGeometry(0.012, 0.07, 0.012), 0xd8c690, { transparent: false }); l.position.set(side * 0.05, -0.06, -0.08 + i * 0.05); l.rotation.z = side * 0.6; l.rotation.x = (i - 1) * 0.4; moth.add(l); }
      }
      moth.add(this.body, this.fuzz, this.head, this.halo);
      this.bank = 0; this.dart = 0; this.dartT = 1; this.glide = 0; this.vx = 0; this.vy = 0; this.vz = 0;
      // the Hollow Moth: the same shape, huge and dark, with burning eyes
      const hollow = new THREE.Group();
      this.hbody = mk(new THREE.BoxGeometry(0.32, 0.32, 1.1), 0x16141c, { transparent: false, depthWrite: true });
      this.hwings = [];
      const hwGeo = new THREE.PlaneGeometry(1.5, 1.0); hwGeo.translate(0.75, 0, 0);
      for (const side of [1, -1]) {
        const w = mk(hwGeo, 0x2a2532, { opacity: 0.93, side: THREE.DoubleSide, depthWrite: true });
        const pivot = new THREE.Group(); pivot.add(w); pivot.scale.x = side; pivot.position.y = 0.1;
        w.rotation.x = -Math.PI / 2;
        hollow.add(pivot); this.hwings.push(pivot);
      }
      for (const side of [1, -1]) { const e = mk(new THREE.BoxGeometry(0.09, 0.06, 0.05), 0xff4a36, { transparent: false }); e.position.set(side * 0.1, 0.1, -0.56); hollow.add(e); }
      hollow.add(this.hbody);
      moth.visible = hollow.visible = false;
      this.moth = moth; this.hollow = hollow;
      this.scene.add(moth); this.scene.add(hollow);
    }
    tint() {
      const s = this.stage();
      this.body.material.color.setHex([0xffe08a, 0xc6f59a, 0xf2f2f2, 0xd8d8e8][s]);
      this.halo.material.color.setHex([0xffd070, 0x9cf07a, 0xe8e8ff, 0xb0a8d8][s]);
      for (const w of this.wings.concat(this.backWings)) w.children[0].material.color.setHex([0xfff2d2, 0xdaf2c4, 0xf0f0f0, 0xb4aec4][s]);
      this.fuzz.material.color.setHex([0xfff1c0, 0xe6ffd0, 0xffffff, 0xd8d4e6][s]);
    }

    // ------------------------------------------------------------------ state
    /** 0 friendly, 1 cryptic, 2 uncanny, 3 will hunt tonight. */
    stage() {
      if (!this.out) return 0;
      let e = this.days - Math.floor((this.trust - TRUST0) / 2.5) + (this.anger ? 2 : 0);
      if (this.trust >= 9) e = Math.min(e, 1.5);          // a moth that trusts you never turns
      return e < 1 ? 0 : e < 2 ? 1 : e < 3 ? 2 : 3;
    }
    addTrust(n) { this.trust = Math.max(0, Math.min(TRUST_MAX, this.trust + n)); this.tint(); }
    night() { const t = this.sky.time; return t > 0.8 || t < 0.2; }
    pos() { return { x: this.x, y: this.y, z: this.z }; }

    release(x, y, z) {
      if (this.out) return false;
      this.out = true; this.x = x; this.y = y + 1.4; this.z = z;
      this.days = 0; this.anger = false; this.hunting = false; this.lastT = this.sky.time;
      this.tint();
      this.speak(pick(LINES.release), 0.2);
      return true;
    }
    /** Back into the jar, however strange it has become — except while the Hollow Moth is hunting. */
    recall() {
      if (!this.out || this.realm() !== 'meadow') return false;
      if (this.hunting) {
        this.speak(pick(LINES.refuse_jar));
        this.toast('The Hollow Moth is too big for the jar — keep a light in your hand until dawn, then put it back', 3600);
        return false;
      }
      this.speak(pick(this.stage() >= 2 ? LINES.jar_odd : LINES.jar));
      this.out = false; this.linger = 0; this.moth.visible = false;
      return true;
    }

    // ------------------------------------------------------------------ talking
    speak(text, delay) { this.queue.push({ t: delay === undefined ? 0.7 + Math.random() * 0.8 : delay, text }); }
    line(kind) { const set = LINES[kind]; const s = Math.min(3, this.stage()); return pick(Array.isArray(set[0]) ? set[Math.min(s, set.length - 1)] : set); }
    /** Facts it can drop into its creepier lines. */
    facts() {
      const P = this.player, W = this.world;
      let edits = 0;
      if (W.edits) for (const m of W.edits.values()) edits += m.size;
      const old = this.oldPos.length ? this.oldPos[0] : null;
      const sp = this.spawn ? this.spawn() : null, bed = this.bed ? this.bed() : null;
      const where = (x, z) => { const d = Math.round(Math.hypot(x - P.pos.x, z - P.pos.z)); return d < 3 ? 'right here' : d + ' blocks ' + compass(x - P.pos.x, z - P.pos.z); };
      return {
        edits, deaths: this.deaths, food: this.inventory.count ? [I.BREAD, I.COOKED_MEAT, I.APPLE, I.RAW_MEAT, I.MELON_SLICE, I.PUMPKIN_PIE].reduce((n, id) => n + this.inventory.count(id), 0) : 0,
        oldpos: old ? old.map(Math.floor).join(' ') : 'the place you started',
        bed: bed ? 'It is ' + where(bed.bx, bed.bz) + '.' : 'You have not slept anywhere yet. I noticed.',
        spawn: sp ? (where(sp.x, sp.z) === 'right here' ? 'right here' : where(sp.x, sp.z) + ' from here') : 'somewhere behind you',
        name: 'friend'
      };
    }
    /** The player said something in the chat. `heard` is false when Glimmer is far away and the name was not used. */
    hear(text) {
      if (!this.out || this.realm() !== 'meadow') return false;
      const t = text.toLowerCase(), P = this.player;
      const near = Math.hypot(this.x - P.pos.x, this.y - P.pos.y, this.z - P.pos.z) < 12;
      const named = /glimmer|\bmoth\b/.test(t);
      if (!near && !named) return false;
      this.talkedToday = true;
      // "go back in the jar": the bag and the jar are interaction.js's business
      if (this.onJar && /\b(in|into|to|inside) (the |your |a |my )?(glimmer )?jar\b|\bget in\b|^(glimmer[ ,]*)?jar[.!]?$/.test(t) && !/\b(how|make|craft|recipe)\b/.test(t)) { this.onJar(); return true; }
      if (this.hunting) { this.speak(pick(LINES.hunt_kept)); return true; }
      if (!near && this.stage() >= 2) this.speak(pick(LINES.far), 0.4);
      let r = null;
      if (/\b(stupid|dumb|hate you|shut up|idiot|ugly|annoying|go away|useless|shut it|be quiet)\b/.test(t)) { this.addTrust(-2); r = this.line('insult'); }
      else if (/\b(thank|thanks|thx|good job|love you|you'?re (great|the best|nice)|well done|good moth|cute)\b/.test(t)) {
        if (this.t - this.lastKind > 30) { this.addTrust(1); this.lastKind = this.t; }
        r = this.line('thanks');
      }
      else if (/how (do|can|to) (i |you )?(make|craft|build)|recipe|craft (a|an|the)?\s*\w/.test(t)) r = this.recipe(t);
      else if (/(diamond|iron|gold|coal|jade|lava|\bores?\b)/.test(t)) r = this.findOre(t);
      else if (/\b(night|dark|time|sunset|sundown|dusk|day)\b/.test(t)) r = this.timeAnswer();
      else if (/\b(danger|monsters?|creatures?|safe|enem(y|ies)|mobs?|hostile)\b/.test(t)) r = this.dangerAnswer();
      else if (/\bvillages?\b/.test(t)) r = this.villageAnswer();
      else if (/\b(home|bed|spawn|lost|way back|where am i)\b/.test(t)) r = this.homeAnswer();
      else if (/who are you|what are you|your name/.test(t)) r = this.line('who');
      else if (/\b(help|what can you do|commands?)\b/.test(t)) r = this.line('help');
      else if (/how are you|how do you feel|you ok|are you okay/.test(t)) r = this.line('feel');
      else if (/\b(joke|funny)\b/.test(t)) r = this.line('joke');
      else if (/\b(sing|song|music)\b/.test(t)) r = this.line('sing');
      else if (/\b(hi|hello|hey|hiya|morning|evening|yo)\b/.test(t)) r = this.line('greet');
      else r = this.line('unknown');
      this.speak(fmt(r, this.facts()));
      return true;
    }

    // ---- the things it can look up in the world
    findOre(t) {
      const want = ORE.filter(([re]) => re.test(t));
      const list = want.length ? want : ORE.slice(0, 5);
      const P = this.player, W = this.world, R = 18;
      const px = Math.floor(P.pos.x), py = Math.floor(P.pos.y), pz = Math.floor(P.pos.z);
      let best = null;
      const ids = new Map(list.map(([, id, name]) => [id, name]));
      for (let y = Math.max(1, py - R); y <= py + R; y++) for (let z = pz - R; z <= pz + R; z++) for (let x = px - R; x <= px + R; x++) {
        const id = W.getBlock(x, y, z);
        if (!ids.has(id)) continue;
        const d = (x - px) * (x - px) + (y - py) * (y - py) + (z - pz) * (z - pz);
        if (!best || d < best.d) best = { d, x, y, z, name: ids.get(id) };
      }
      const s = this.stage();
      if (!best) return ['I cannot sense any ' + (want.length ? want.map((w) => w[2]).join(' or ') : 'ore') + ' nearby. Try digging deeper, or somewhere else.',
        'None here. The stone is quiet.', 'Nothing close. You will have to go deeper. Into the dark.', 'No.'][s];
      const dx = best.x - px, dz = best.z - pz, dy = best.y - py, flat = Math.round(Math.hypot(dx, dz));
      const dir = flat < 1 ? 'right here' : flat + ' blocks ' + compass(dx, dz);
      const depth = dy < -1 ? ', ' + -dy + ' down' : dy > 1 ? ', ' + dy + ' up' : '';
      const where = dir + depth + ' (at ' + best.x + ' ' + best.y + ' ' + best.z + ')';
      return ['Ooh, ' + best.name + '! ' + where.charAt(0).toUpperCase() + where.slice(1) + '.',
        best.name.charAt(0).toUpperCase() + best.name.slice(1) + '. ' + where + '. I think.',
        'I always know where the ' + best.name + ' is. ' + where + '. I know where everything is.',
        best.name + '. ' + where + '. Go on. It is dark down there.'][s];
    }
    timeAnswer() {
      const t = this.sky.time, s = this.stage();
      if (this.realm() !== 'meadow') return 'There is no night here.';
      const toNight = ((0.78 - t) + 1) % 1, toDay = ((0.25 - t) + 1) % 1;
      const mins = (f) => Math.max(1, Math.round(f * 24));                // the day is 24 minutes long
      if (this.night()) return ['It is night! Morning comes in about ' + mins(toDay) + ' minutes. Stay near light.', 'Night. ' + mins(toDay) + ' minutes until morning.', 'Night. My favourite. ' + mins(toDay) + ' minutes left of it.', 'Night.'][s];
      return ['Night falls in about ' + mins(toNight) + ' minutes.', 'About ' + mins(toNight) + ' minutes until dark.', 'The dark comes in ' + mins(toNight) + ' minutes. I am counting.', mins(toNight) + ' minutes.'][s];
    }
    dangerAnswer() {
      const P = this.player, list = this.mobs ? this.mobs.alive().filter((m) => m.type.hostile && Math.hypot(m.x - P.pos.x, m.z - P.pos.z) < 24) : [];
      const s = this.stage();
      if (!list.length) return ['All clear! Nothing hostile nearby.', 'Nothing close. For now.', 'Nothing near you. Except me.', 'Only me.'][s];
      const m = list.sort((a, b) => Math.hypot(a.x - P.pos.x, a.z - P.pos.z) - Math.hypot(b.x - P.pos.x, b.z - P.pos.z))[0];
      const d = Math.round(Math.hypot(m.x - P.pos.x, m.z - P.pos.z));
      const what = list.length + ' creature' + (list.length > 1 ? 's' : '') + ' about; the closest is a ' + (m.name || m.type.name).toLowerCase() + ', ' + d + ' blocks ' + compass(m.x - P.pos.x, m.z - P.pos.z);
      return ['Careful! ' + what + '.', what + '.', what + '. It cannot see you yet. I can.', what + '.'][s];
    }
    homeAnswer() {
      const P = this.player, f = this.facts(), b = this.bed ? this.bed() : null, s = this.stage();
      if (this.realm() !== 'meadow') return 'Home is through the portal.';
      if (b) return ['Your bed is ' + Math.round(Math.hypot(b.bx - P.pos.x, b.bz - P.pos.z)) + ' blocks ' + compass(b.bx - P.pos.x, b.bz - P.pos.z) + '. Sleep well tonight!', f.bed, f.bed + ' I sit on it while you are away.', f.bed][s];
      return ['The place we started is ' + f.spawn + '. A bed would make a better home!', 'The start is ' + f.spawn + '.', 'Home? The spawn is ' + f.spawn + '. You never made another one.', f.spawn + '.'][s];
    }
    villageAnswer() {
      const P = this.player, v = this.gen && this.gen.nearestVillage ? this.gen.nearestVillage(1200, P.pos.x, P.pos.z) : null, s = this.stage();
      if (!v) return 'I cannot sense a village anywhere near.';
      const d = Math.round(Math.hypot(v.x - P.pos.x, v.z - P.pos.z)), dir = compass(v.x - P.pos.x, v.z - P.pos.z);
      if (d < 30) return ['We are in a village! Say hello to the villagers.', 'This is a village.', 'They are all asleep in there. Mostly.', 'A village.'][s];
      return ['There is a village ' + d + ' blocks ' + dir + '. They trade for jade!', 'Village. ' + d + ' blocks ' + dir + '.', 'People live ' + d + ' blocks ' + dir + '. They do not know about me.', d + ' ' + dir + '.'][s];
    }
    recipe(t) {
      const words = t.replace(/[^a-z ]/g, ' ').replace(/\b(how|do|can|to|i|you|make|craft|build|a|an|the|recipe|for|please|glimmer|moth|of|me|tell)\b/g, ' ').trim().split(/\s+/).filter(Boolean);
      if (!words.length) return 'What would you like to make? Ask "how do I make a boat?"';
      const C = OM.Crafting, defs = OM.Items.defs;
      const q = words.join(' ').replace(/s\b/g, '');
      let best = null;
      for (const r of C.recipes) {
        const d = OM.Items.get(r.out);
        if (!d) continue;
        const n = d.name.toLowerCase().replace(/s\b/g, '');
        const score = n === q ? 3 : n.endsWith(q) ? 2 : words.every((w) => n.includes(w.replace(/s$/, ''))) ? 1 : 0;
        if (score && (!best || score > best.score || (score === best.score && n.length < best.n.length))) best = { r, d, score, n };
      }
      if (!best) return 'I do not know a recipe for "' + words.join(' ') + '". The Recipes button in your inventory lists them all.';
      const nameOf = (spec) => Array.isArray(spec) ? (OM.Items.get(spec[0]) || { name: '?' }).name.toLowerCase().replace(/^(oak|birch|spruce|ember|white|red|mossy) /, '') + ' (any kind)' : (OM.Items.get(spec) || defs[spec] || { name: '?' }).name.toLowerCase();
      const counts = new Map();
      const add = (spec) => { const k = nameOf(spec); counts.set(k, (counts.get(k) || 0) + 1); };
      if (best.r.list) best.r.list.forEach(add);
      else for (const row of best.r.rows) for (const ch of row) if (ch !== ' ') add(best.r.key[ch]);
      const parts = Array.from(counts.entries()).map(([k, n]) => n + ' ' + k);
      const shape = best.r.rows ? ' laid out as ' + best.r.rows.map((r) => '[' + r.replace(/ /g, '·') + ']').join(' ') : ' (in any arrangement)';
      const table = best.r.rows && (best.r.w > 2 || best.r.h > 2) ? ' on a crafting table' : '';
      const s = this.stage();
      const lead = ['Easy! A ' + best.d.name + ' takes ', best.d.name + ': ', 'You want a ' + best.d.name + '. Of course you do. It takes ', best.d.name + ': '][s];
      return lead + parts.join(', ') + table + shape + '.' + (best.r.count > 1 ? ' You get ' + best.r.count + '.' : '');
    }

    // ------------------------------------------------------------------ interaction
    /** Nearest hit along a ray: { t } or null. */
    raycast(o, d, reach) {
      if (!this.out || this.realm() !== 'meadow') return null;
      const r = this.hunting ? 1.1 : 0.45;
      const cx = this.x - o.x, cy = this.y - o.y, cz = this.z - o.z;
      const tc = cx * d.x + cy * d.y + cz * d.z;
      if (tc < 0 || tc > reach + r) return null;
      const d2 = cx * cx + cy * cy + cz * cz - tc * tc;
      return d2 <= r * r ? { t: Math.max(0, tc - Math.sqrt(r * r - d2)) } : null;
    }
    hitBy() {
      if (this.hunting) { this.toast('Your blow passes straight through it.'); return; }
      this.addTrust(-3); this.anger = true;
      this.speak(pick(LINES.hurt), 0.2);
      this.blink = 1;
      this.x += (Math.random() - 0.5) * 4; this.z += (Math.random() - 0.5) * 4; this.y += 1;
    }
    /** Right-click: feed it a glowlamp (it loves light), otherwise it says hello. (The jar: interaction.js, jarGlimmer.) */
    use(item) {
      if (this.hunting) return 'none';
      if (item && item.id === B.GLOWLAMP) { this.addTrust(2); this.speak(pick(LINES.feed), 0.2); return 'fed'; }
      this.talkedToday = true;
      this.speak(this.line('greet') + (this.stage() === 0 ? ' (Talk to me with T — try "help".)' : ''), 0.2);
      return 'talk';
    }
    playerDied() { this.deaths++; }

    // ------------------------------------------------------------------ every frame
    update(dt, time) {
      this.t += dt;
      // deliver what it has to say
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const q = this.queue[i];
        if ((q.t -= dt) <= 0) { this.queue.splice(i, 1); this.say(q.text, this.hunting ? 4 : this.stage()); }
      }
      const show = this.out && this.realm() === 'meadow';
      if (!show) { this.moth.visible = this.hollow.visible = false; return; }
      // a new day: time runs backwards when it wraps past midnight or you sleep
      const st = this.sky.time;
      if (this.lastT !== null && st < this.lastT - 0.02) this.newDay();
      this.lastT = st;
      const P = this.player, s = this.stage();
      // the hunt begins on the night of stage 3, and ends at dawn
      if (!this.hunting && s >= 3 && this.night()) this.startHunt();
      if (this.hunting && !this.night() && st > 0.24 && st < 0.7) this.endHunt();
      this.posT -= dt;
      if (this.posT <= 0) { this.posT = 45; this.oldPos.push([P.pos.x, P.pos.y, P.pos.z]); if (this.oldPos.length > 6) this.oldPos.shift(); }

      if (this.hunting) this.huntStep(dt, time);
      else this.followStep(dt, time, s);

      // remarks of its own
      if (!this.hunting) {
        this.ambientT -= dt;
        if (this.ambientT <= 0) { this.ambientT = 80 + Math.random() * 90 - s * 15; this.speak(fmt(this.line('ambient'), this.facts()), 0); }
        const dusk = st > 0.72 && st < 0.78;
        if (dusk && !this.duskSaid) { this.duskSaid = true; this.speak(this.line('dusk'), 0); }
        if (!dusk && st < 0.7) this.duskSaid = false;
        if (P.health <= 6 && !P.dead && !this.lowSaid) { this.lowSaid = true; this.speak(this.line('lowhp'), 0.3); }
        if (P.health > 12) this.lowSaid = false;
      }
    }
    newDay() {
      this.days++;
      if (!this.talkedToday) this.addTrust(-1);               // left alone all day
      this.talkedToday = false;
      this.tint();
    }
    followStep(dt, time, s) {
      const P = this.player, m = this.moth;
      this.hollow.visible = false; m.visible = true;
      // where it wants to be: just ahead of your right shoulder; in stage 2 it sometimes hangs back and watches
      let tx, ty, tz;
      if (this.linger > 0) { this.linger -= dt; [tx, ty, tz] = this.lingerPos; }
      else {
        const side = 1.5, back = -2.8;                       // a little ahead and to the right, so it stays in the corner of your eye
        tx = P.pos.x + Math.cos(P.yaw) * side + Math.sin(P.yaw) * back;
        tz = P.pos.z - Math.sin(P.yaw) * side + Math.cos(P.yaw) * back;
        ty = P.pos.y + 1.7 + Math.sin(time * 2.3) * 0.12;
        if (s >= 2 && Math.random() < dt / 40) {
          this.linger = 12 + Math.random() * 10;
          const a = P.yaw + Math.PI + (Math.random() - 0.5);
          this.lingerPos = [P.pos.x + Math.sin(a) * -9, P.pos.y + 2.5, P.pos.z + Math.cos(a) * -9];
        }
      }
      const d = Math.hypot(tx - this.x, ty - this.y, tz - this.z);
      if (d > 40) { this.x = tx; this.y = ty; this.z = tz; this.vx = this.vy = this.vz = 0; }
      // moth flight: it never flies straight. Every so often it darts off at an angle, dips, and swings back;
      // it steers like something with weight (a spring toward where it wants to be) and tilts into its turns.
      this.dartT -= dt;
      if (this.dartT <= 0) { this.dartT = 0.25 + Math.random() * 0.9; this.dart = (Math.random() - 0.5) * 2.4; this.dip = (Math.random() - 0.6) * 1.2; this.glide = Math.random() < 0.18 ? 0.35 : 0; }
      const pull = s >= 1 ? 5 : 7, damp = 3.2;
      const yaw0 = m.rotation.y, sideX = Math.cos(yaw0), sideZ = -Math.sin(yaw0);
      this.vx += ((tx - this.x) * pull - this.vx * damp + sideX * this.dart * 2.2) * dt;
      this.vy += ((ty - this.y) * pull - this.vy * damp + (this.dip || 0) * 2) * dt;
      this.vz += ((tz - this.z) * pull - this.vz * damp + sideZ * this.dart * 2.2) * dt;
      this.x += this.vx * dt; this.y += this.vy * dt; this.z += this.vz * dt;
      m.position.set(this.x, this.y, this.z);
      // face the way it is flying, or toward you while lingering; bank into the turn
      const fx = this.linger > 0 ? P.pos.x - this.x : this.vx + (tx - this.x) * 0.3, fz = this.linger > 0 ? P.pos.z - this.z : this.vz + (tz - this.z) * 0.3;
      if (Math.abs(fx) + Math.abs(fz) > 0.05) {
        let want = Math.atan2(-fx, -fz), dy = want - m.rotation.y;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        m.rotation.y += dy * Math.min(1, dt * 6);
        this.bank += (Math.max(-0.7, Math.min(0.7, dy * 1.4)) - this.bank) * Math.min(1, dt * 5);
      }
      m.rotation.z = this.bank; m.rotation.x = Math.max(-0.4, Math.min(0.4, -this.vy * 0.25));
      // wings: fast beats with the back wings a moment behind; now and then it holds them out and glides
      this.glide = Math.max(0, this.glide - dt);
      const beat = time * (s >= 2 ? 9 : 17), open = this.glide > 0 ? 0.15 : 0;
      const flap = this.glide > 0 ? open : Math.sin(beat) * 0.75 + 0.15;
      const flapB = this.glide > 0 ? open : Math.sin(beat - 0.5) * 0.65 + 0.1;
      this.wings[0].rotation.z = flap; this.wings[1].rotation.z = flap;
      this.backWings[0].rotation.z = flapB; this.backWings[1].rotation.z = flapB;
      for (const a of this.antennae) a.rotation.x = 0.55 + Math.sin(time * 3.1) * 0.06 + this.vy * 0.03;
      this.blink = Math.max(0, this.blink - dt * 2);
      const flicker = s >= 1 && Math.random() < dt * (s * 0.6) ? 0.3 : 1;
      this.halo.material.opacity = (0.12 + 0.04 * Math.sin(time * 3)) * flicker * (1 - this.blink * 0.8);
      m.visible = !(this.blink > 0.5 && Math.sin(time * 40) > 0);
    }
    startHunt() {
      this.hunting = true; this.hitCd = 2;
      const P = this.player;
      this.x = P.pos.x - Math.sin(P.yaw) * -14; this.z = P.pos.z - Math.cos(P.yaw) * -14; this.y = P.pos.y + 4;   // behind you
      this.queue.length = 0;
      this.say(pick(LINES.hunt_start), 4);
      if (this.toast) this.toast('Something huge is moving in the dark. Keep a light in your hand.', 4200);
      if (this.audio) this.audio.play('hurt');
    }
    endHunt() {
      this.hunting = false; this.huntsSurvived++;
      this.days = 1; this.anger = false;
      this.tint();
      this.speak(pick(LINES.dawn), 0.8);
    }
    huntStep(dt, time) {
      const P = this.player, h = this.hollow;
      this.moth.visible = false; h.visible = true;
      const dx = P.pos.x - this.x, dy = P.pos.y + 1.2 - this.y, dz = P.pos.z - this.z, d = Math.hypot(dx, dy, dz) || 1;
      const lit = this.lit();
      let speed = this.anger ? 5.2 : 4.3;
      let tx = dx / d, ty = dy / d, tz = dz / d;
      if (lit && d < 8) {                                          // the light holds it off: circle at the edge of it
        const a = Math.atan2(this.z - P.pos.z, this.x - P.pos.x) + dt * 0.7;
        const ox = P.pos.x + Math.cos(a) * 8.5, oz = P.pos.z + Math.sin(a) * 8.5;
        tx = ox - this.x; tz = oz - this.z; ty = (P.pos.y + 3 - this.y); const l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l;
        speed = 3.5;
        if (Math.random() < dt * 0.12) this.say(pick(LINES.hunt_kept), 4);
      }
      this.x += tx * speed * dt; this.y += ty * speed * dt; this.z += tz * speed * dt;   // it flies through walls
      h.position.set(this.x, this.y, this.z);
      h.rotation.y = Math.atan2(-dx, -dz);
      const flap = Math.sin(time * 5) * 0.55;
      this.hwings[0].rotation.z = flap; this.hwings[1].rotation.z = flap;
      this.hitCd -= dt;
      if (!lit && d < 1.9 && this.hitCd <= 0 && !P.dead) {
        this.hitCd = 1.5;
        P.damage(3, 'hollow');
        if (Math.random() < 0.4) this.say(pick(LINES.hunt_hit), 4);
      }
    }

    // ------------------------------------------------------------------ saving
    serialize() {
      return { out: this.out, x: +this.x.toFixed(2), y: +this.y.toFixed(2), z: +this.z.toFixed(2), days: this.days, trust: this.trust, anger: this.anger,
        hunting: this.hunting, survived: this.huntsSurvived, deaths: this.deaths, talked: this.talkedToday, lastT: this.lastT };
    }
    deserialize(o) {
      this.reset();
      if (!o || typeof o !== 'object') return;
      const num = (v, d) => (isFinite(v) ? Number(v) : d);
      this.out = !!o.out; this.x = num(o.x, 0); this.y = num(o.y, 0); this.z = num(o.z, 0);
      this.days = Math.max(0, num(o.days, 0) | 0); this.trust = Math.max(0, Math.min(TRUST_MAX, num(o.trust, TRUST0)));
      this.anger = !!o.anger; this.hunting = !!o.hunting; this.huntsSurvived = num(o.survived, 0) | 0; this.deaths = num(o.deaths, 0) | 0;
      this.talkedToday = !!o.talked; this.lastT = o.lastT === null || o.lastT === undefined ? null : num(o.lastT, null);
      this.tint();
    }
  }

  OM.Companion = Companion;
  OM.Companion.LINES = LINES;
  OM.Companion.NAME = NAME;
})();
