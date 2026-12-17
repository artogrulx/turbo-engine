/* Open Meadow — engine/interaction.js
 * Everything the player does to the world with the mouse:
 *   - targeting (voxel ray cast, plants included) with an outline box
 *   - hold-to-mine with hardness-based timing (tools, harvest levels and wear: see crafting.js) and a crack overlay
 *   - block / flower / water placement with occupancy and body checks; crafting tables, furnaces, chests and beds open
 *     instead, doors swing, hoes till, seeds and bone dust farm, food is eaten, the bow is drawn and loosed
 *   - break particles and the first-person held-item view with swing     */
(function () {
  'use strict';
  const OM = window.OM;
  const BL = OM.Blocks, I = OM.I;
  const REACH = 5.5, MAX_PARTICLES = 140;
  const rnd = (a, b) => a + Math.random() * (b - a);

  class Interaction {
    constructor(o) {
      this.world = o.world; this.player = o.player; this.inventory = o.inventory;
      this.scene = o.scene; this.camera = o.camera; this.textures = o.textures;
      this.audio = o.audio || null; this.toast = o.toast || (() => {});
      this.net = null;     // OM.Net while in a multiplayer room: every player-made change is also sent to the server
      this.remote = null;  // OM.RemotePlayers: blocks may not be placed inside another player
      this.onUse = null;   // (blockId, x, y, z) => void — right-clicking a crafting table, furnace, chest or bed
      this.onTrade = null; // (villager, tip) => void — right-clicking a villager opens its trades
      this.onEat = null;   // (itemDef) => void
      this.bowCharge = 0; this.eatCd = 0;
      this.mobs = null;    // OM.Mobs: a creature under the crosshair is attacked instead of mined
      this.boats = null;   // OM.Boats: right-click a boat to climb in, hit it twice to break it
      this.onBoat = null;  // (boat) => void — climb into this boat
      this.onPlaceBoat = null;   // (x, y, z, yaw) => void — put a boat down (y = hull bottom)
      this.companion = null;     // OM.Companion: right-click Glimmer to greet or feed it, crouch + right-click to jar it
      this.onRelease = null;     // () => bool — let Glimmer out of its jar
      this.dir = new THREE.Vector3();
      this.target = null;
      this.mining = false; this.progress = 0; this.mx = 0; this.my = 0; this.mz = 0;
      this.cooldown = 0; this.placeRepeat = 0; this.igniterCd = 0; this.eyeCd = 0; this.eye = null; this.eyeMesh = null;
      this.swingT = 1; this.swingLoop = false;
      this.heldId = -1;

      // outline
      const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
      this.outline = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x101010, transparent: true, opacity: 0.55, depthWrite: false }));
      this.outline.visible = false;
      this.outline.renderOrder = 3;
      this.scene.add(this.outline);

      // crack overlay
      this.crack = new THREE.Mesh(new THREE.BoxGeometry(1.004, 1.004, 1.004), new THREE.MeshBasicMaterial({
        map: this.textures.cracks, transparent: true, depthWrite: false, opacity: 0.9,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
      }));
      this.crack.visible = false;
      this.crack.renderOrder = 2;
      this.scene.add(this.crack);

      // particles
      this.particles = [];
      for (let i = 0; i < MAX_PARTICLES; i++) this.particles.push({ life: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(), size: 0.1, color: new THREE.Color() });
      this.pIdx = 0;
      this.pMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), MAX_PARTICLES);
      this.pMesh.frustumCulled = false;
      this.pMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < MAX_PARTICLES; i++) this.pMesh.setColorAt(i, new THREE.Color(1, 1, 1));
      this.scene.add(this.pMesh);
      this.dummy = new THREE.Object3D();
      this.updateParticles(0);

      // held item view
      this.handScene = new THREE.Scene();
      this.handCamera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);
      this.handAmbient = new THREE.AmbientLight(0xffffff, 0.55);
      this.handSun = new THREE.DirectionalLight(0xffffff, 0.75);
      this.handSun.position.set(-0.6, 1, 0.8);
      this.handScene.add(this.handAmbient, this.handSun);
      this.handPivot = new THREE.Group();
      this.handScene.add(this.handPivot);
      this.handMesh = null;
      this.blockHandMat = new THREE.MeshLambertMaterial({ map: this.textures.block.texture, alphaTest: 0.5 });
      this.iconTex = {};

      this.world.onPlantRemoved = (code, x, y, z, cause) => {
        const d = OM.Plants.defs[code & 255];
        if (cause === 'player' || cause === 'support') {
          const item = OM.Items.plantItem(code & 255);
          if (item) this.give(item, 1);
          if (d && d.crop >= 0) for (const [id, n] of OM.Crops.harvest(code)) this.give(id, n);                       // grain and seeds
          else if (d && (d.id === OM.P.GRASS || d.id === OM.P.TALL_GRASS) && Math.random() < 0.12) this.give(I.GRAIN_SEEDS, 1);   // seeds hide in the grass
          if (d) this.burst(x + 0.5, y + 0.3, z + 0.5, d.flower ? d.color : [80, 140, 50], 6, 0.6);
        }
      };
    }

    give(itemId, n) {
      const left = this.inventory.add(itemId, n);
      if (left > 0) this.toast('Inventory full — item lost');
    }

    /** Glimmer back into its jar: fills the empty jar you carry, else hands you a new one (moths let out before there were
     *  empty jars, or whose jar was lost). Right-click with a jar, crouch + right-click the moth, or ask it in the chat. */
    jarGlimmer() {
      const C = this.companion, inv = this.inventory, I = OM.I;
      if (!C || !C.out) return false;
      if (C.realm() !== 'meadow') { this.toast('Glimmer is waiting for you in the meadow'); return false; }
      const inHand = inv.selectedItem(), empty = inv.count(I.EMPTY_JAR) > 0, spare = this.player.creative && inv.count(I.GLIMMER_JAR) > 0;
      if (!empty && !spare && !inv.roomFor(I.GLIMMER_JAR)) { this.toast('Your bag is full — make room for the jar first'); return false; }
      if (!C.recall()) return false;
      if (inHand && inHand.id === I.EMPTY_JAR) inv.setSelected(I.GLIMMER_JAR, 1);
      else if (empty) { inv.removeItems(I.EMPTY_JAR, 1); this.give(I.GLIMMER_JAR, 1); }
      else if (!spare) this.give(I.GLIMMER_JAR, 1);
      this.swing(false);
      if (this.audio) this.audio.play('pop');
      this.toast('Glimmer is back in the jar');
      return true;
    }

    /** In creative mode the hand never runs out and tools never wear. */
    use(n) { if (!this.player.creative) this.inventory.consumeSelected(n); else this.inventory.render(); }
    wear(n) { return this.player.creative ? false : this.inventory.damageSelected(n); }
    swing(loop) { if (this.swingT >= 1 || !loop) this.swingT = 0; this.swingLoop = !!loop; }

    resetMining() { this.mining = false; this.progress = 0; this.crack.visible = false; }

    update(dt, input, active) {
      const W = this.world, cam = this.camera;
      cam.getWorldDirection(this.dir);
      const stack = this.inventory.selectedItem();
      const item = stack ? OM.Items.get(stack.id) : null;
      const hit = active ? W.raycast(cam.position.x, cam.position.y, cam.position.z, this.dir.x, this.dir.y, this.dir.z, REACH,
        { plants: true, water: !!(item && (item.kind === 'bucket' || item.kind === 'boat')) }) : null;
      this.target = hit;

      // a creature nearer than any block is hit instead of mined
      let mobHit = null;
      if (active && this.mobs) {
        const m = this.mobs.raycast(cam.position, this.dir, 4.2);
        if (m && (!hit || m.t < hit.t)) mobHit = m;
      }
      // Glimmer, when it is nearer than anything else
      if (active && this.companion) {
        const ch = this.companion.raycast(cam.position, this.dir, 4.2);
        if (ch && (!hit || ch.t < hit.t) && (!mobHit || ch.t < mobHit.t)) {
          if (this.mobs) this.mobs.setTarget(null);
          this.outline.visible = false;
          this.resetMining();
          this.cooldown -= dt;
          if (input.mouseLeft && this.cooldown <= 0) { this.cooldown = 0.6; this.swing(false); this.companion.hitBy(); }
          else if (input.rightPressed) {
            if (this.player.sneaking || (item && item.kind === 'companion')) this.jarGlimmer();
            else if (this.companion.use(stack) === 'fed') this.use(1);
          }
          this.updateParticles(dt);
          this.updateHeld(dt);
          return;
        }
      }
      // a boat nearer than both: right-click climbs in, a hit knocks it (two hits break it)
      if (active && this.boats) {
        const bh = this.boats.raycast(cam.position, this.dir, 4.2);
        if (bh && (!hit || bh.t < hit.t) && (!mobHit || bh.t < mobHit.t)) {
          if (this.mobs) this.mobs.setTarget(null);
          this.outline.visible = false;
          this.resetMining();
          this.cooldown -= dt;
          if (input.mouseLeft && this.cooldown <= 0) {
            this.cooldown = 0.35;
            this.swing(false);
            if (this.audio) this.audio.play('hit', 'wood');
            if (this.boats.hit(bh.boat, this.player.creative) && this.audio) this.audio.play('break', 'wood');
          } else if (input.rightPressed && this.onBoat) this.onBoat(bh.boat);
          this.updateParticles(dt);
          this.updateHeld(dt);
          return;
        }
      }
      // another player nearer than anything else: a left click hits them (multiplayer)
      if (active && this.remote && this.onHitPlayer && input.mouseLeft && this.remote.raycast) {
        const ph = this.remote.raycast(cam.position, this.dir, 4.2);
        if (ph && (!hit || ph.t < hit.t) && (!mobHit || ph.t < mobHit.t)) {
          if (this.mobs) this.mobs.setTarget(null);
          this.outline.visible = false;
          this.resetMining();
          this.cooldown -= dt;
          if (this.cooldown <= 0) { this.cooldown = 0.5; this.attackPlayer(ph.avatar); }
          this.updateParticles(dt);
          this.updateHeld(dt);
          return;
        }
      }
      if (this.mobs) this.mobs.setTarget(mobHit ? mobHit.mob : null);

      if (hit && hit.kind !== 'water' && !mobHit) {
        this.outline.visible = true;
        if (hit.kind === 'plant' || hit.box) {   // plants and torches: outline just their shape
          const b = hit.box;
          this.outline.position.set((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
          this.outline.scale.set(b[3] - b[0] + 0.01, b[4] - b[1] + 0.01, b[5] - b[2] + 0.01);
        } else {
          this.outline.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
          this.outline.scale.set(1.004, 1.004, 1.004);
        }
      } else this.outline.visible = false;

      this.cooldown -= dt;
      this.placeRepeat -= dt;
      this.eatCd -= dt;
      // the bow: hold right-click to draw (up to a second), let go to loose an arrow
      if (item && item.kind === 'bow' && active) {
        if (input.mouseRight) this.bowCharge = Math.min(1, this.bowCharge + dt);
        else if (this.bowCharge > 0) { this.loose(this.bowCharge); this.bowCharge = 0; }
      } else this.bowCharge = 0;
      this.igniterCd -= dt;
      this.eyeCd -= dt;
      this.updateEye(dt);
      const friendly = mobHit && (mobHit.mob.type.talk || mobHit.mob.type.shearable) && !(item && item.kind === 'bow');
      if (friendly && !input.mouseLeft) {
        this.resetMining();
        if (active && input.rightPressed) { if (mobHit.mob.type.talk) this.talk(mobHit.mob); else this.shear(mobHit.mob); }
      } else if (mobHit) {
        this.resetMining();
        if (input.mouseLeft && this.cooldown <= 0) { this.attack(mobHit.mob); this.cooldown = 0.42; }
      } else if (active && input.mouseLeft && hit && hit.kind !== 'water') {
        if (hit.kind === 'plant') {
          if (this.cooldown <= 0) {
            if (W.removePlant(hit.x, hit.y, hit.z, 'player') && this.net) this.net.sendPlant(hit.x, hit.y, hit.z, 0);
            this.cooldown = 0.2;
            this.swing(false);
            if (this.audio) this.audio.play('break', 'grass');
          }
          this.resetMining();
        } else if (this.cooldown <= 0) {
          let mine = OM.Crafting.mining(hit.block, stack ? stack.id : 0);   // the held tool decides speed and whether anything drops
          if (this.player.creative) mine = { time: BL.HARD[hit.block] === Infinity && hit.block !== OM.B.BEDROCK ? Infinity : 0.001, drops: false, matches: true };   // creative: one click breaks it, nothing drops
          if (this.mining && this.mx === hit.x && this.my === hit.y && this.mz === hit.z) this.progress += dt / mine.time;
          else { this.mining = true; this.mx = hit.x; this.my = hit.y; this.mz = hit.z; this.progress = dt / mine.time; }
          this.swing(true);
          if (this.audio && Math.random() < dt * 5) this.audio.play('hit', BL.defs[hit.block].sound);
          if (this.progress >= 1) {
            this.breakBlock(hit, mine);
            this.resetMining();
            this.cooldown = this.player.creative ? 0.2 : 0.14;
          }
        }
      } else {
        this.mining = false; this.progress = 0; this.swingLoop = false;
      }

      if (this.mining && this.progress > 0 && isFinite(this.progress)) {
        this.crack.visible = true;
        this.crack.position.set(this.mx + 0.5, this.my + 0.5, this.mz + 0.5);
        this.textures.cracks.offset.x = Math.min(9, Math.floor(this.progress * 10)) / 10;
      } else this.crack.visible = false;

      // holding the button repeats, except with the jar: Glimmer would go in and out of it
      const again = input.mouseRight && this.placeRepeat <= 0 && !(item && item.kind === 'companion');
      if (active && !friendly && (input.rightPressed || again)) {
        this.place(hit, item, stack);
        this.placeRepeat = input.rightPressed ? 0.3 : 0.2;
      }
      if (active && input.middlePressed && hit && hit.kind === 'block') this.inventory.pick(hit.block);

      this.updateParticles(dt);
      this.updateHeld(dt);
    }

    /** A torch goes on top of a block or on its side (never under it), on something solid, into an empty dry cell. */
    placeTorch(hit, tx, ty, tz, item) {
      const W = this.world;
      if (hit.kind !== 'block') return;
      const ladder = BL.SHAPE[item.block] === 2;
      const id = ladder ? BL.ladderFor(hit.nx, hit.ny, hit.nz) : BL.torchFor(hit.nx, hit.ny, hit.nz);
      if (!id) { this.toast(ladder ? 'A ladder hangs on the side of a block' : 'A torch can stand on a block or hang on its side, but not under a ceiling'); return; }
      if (!BL.SOLID[hit.block] || BL.SHAPE[hit.block] || BL.LIQUID[hit.block]) return;
      if (!ladder && W.getWater(tx, ty, tz) > 0) { this.toast('A torch will not burn in water'); return; }
      if (W.setBlock(tx, ty, tz, id)) {
        if (this.net) this.net.sendBlock(tx, ty, tz, id);
        this.use(1);
        this.swing(false);
        if (this.audio) this.audio.play('place', 'wood');
      }
    }
    /** Torches that hung on a block that is gone fall off (and you get them back). */
    dropLooseTorches(x, y, z) {
      const W = this.world;
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]]) {
        const b = W.getBlock(x + dx, y + dy, z + dz);
        const s = b > 0 && BL.torchSupport(b);
        if (!s || s[0] !== -dx || s[1] !== -dy || s[2] !== -dz) continue;   // it hangs on something else
        if (!W.setBlock(x + dx, y + dy, z + dz, 0)) continue;
        if (this.net) this.net.sendBlock(x + dx, y + dy, z + dz, 0);
        this.give(BL.defs[b].drop || OM.B.TORCH, 1);           // a torch, or a ladder
      }
    }
    breakBlock(hit, mine) {
      const def = BL.defs[hit.block];
      if (!this.world.setBlock(hit.x, hit.y, hit.z, 0)) return;
      if (this.net) this.net.sendBlock(hit.x, hit.y, hit.z, 0);
      this.dropLooseTorches(hit.x, hit.y, hit.z);
      mine = mine || OM.Crafting.mining(hit.block, 0);
      if (mine.drops) for (const [id, n] of OM.Crafting.dropsOf(hit.block)) this.give(id, n);
      if (hit.block === OM.B.FURNACE) for (const s of OM.Furnaces.take(hit.x, hit.y, hit.z)) this.give(s.id, s.count);   // its contents are never lost
      if (hit.block === OM.B.CHEST) for (const s of OM.Chests.take(hit.x, hit.y, hit.z)) this.give(s.id, s.count);
      if (hit.block === OM.B.OBSIDIAN) OM.Realms.collapse(this.world, hit.x, hit.y, hit.z, this.net);   // a broken frame puts its portal out
      this.wearTool();
      this.burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, def.color, 16, 1);
      if (this.audio) this.audio.play('break', def.sound);
    }

    /** A villager's advice (a hint about the next step of the adventure, in rotation) and its trades. */
    talk(m) {
      const tips = [
        'Stone needs a pickaxe, iron needs a stone one, and diamonds an iron one. Dig deep for diamonds.',
        'Lava lakes lie on the surface and buried in the deep. Pour water on lava and it turns to obsidian.',
        'Obsidian takes a diamond pickaxe. Frame a doorway of it, 4 wide and 5 tall, and light it with an igniter — flint and iron.',
        'The Ashlands are a world of lava and ash. Their cinder-brick citadels are home to cinderlings that carry ember rods.',
        'Void stalkers drop pearls. An ember rod and a pearl make a seeker eye.',
        'A seeker eye drifts toward a buried vault. Eight gate frames, eight eyes — then the Void Gate opens.',
        'The dragon of the Void Isle circles above. Bring a sword and strike it when it dives at you.'
      ];
      m.line = ((m.line || 0) + 1) % tips.length;
      this.swing(false);
      if (this.audio) this.audio.play('pop');
      if (this.onTrade && m.profession) { this.onTrade(m, tips[m.line]); return; }
      this.toast('Villager: ' + tips[m.line], 5200);
    }
    /** Shearing a woolhorn: a little wool now, and it grows back in a minute. */
    shear(m) {
      if (m.shornAt && performance.now() - m.shornAt < 60000) { this.toast('Its fleece has not grown back yet'); return; }
      m.shornAt = performance.now();
      const n = 1 + Math.floor(Math.random() * 2);
      this.give(OM.B.WOOL_WHITE, n);
      this.toast('+' + n + ' White Wool', 1100);
      this.burst(m.x, m.y + 1, m.z, [240, 240, 236], 10, 0.8);
      this.swing(false);
      if (this.audio) this.audio.play('break', 'grass');
    }
    /** Looses an arrow from the drawn bow; needs an arrow in the bag. */
    loose(charge) {
      if (charge < 0.15 || !this.mobs) return;
      if (!this.player.creative) {
        if (this.inventory.count(I.ARROW) <= 0) { this.toast('You have no arrows'); return; }
        this.inventory.removeItems(I.ARROW, 1);
      }
      const c = this.camera.position, d = this.dir, speed = 12 + charge * 24;
      this.mobs.shootArrow(c.x + d.x * 0.6, c.y + d.y * 0.6 - 0.1, c.z + d.z * 0.6, d.x * speed, d.y * speed, d.z * speed, 2 + Math.round(charge * 7), 'player');
      if (this.wear(1)) this.toast('Your Bow broke');
      this.swing(false);
      if (this.audio) this.audio.play('hit', 'wood');
    }

    /** One blow at a creature with whatever is in hand. */
    /** Hits another player: the damage of the held weapon, sent through the server, with a knock-back away from you. */
    attackPlayer(a) {
      const stack = this.inventory.selectedItem(), id = stack ? stack.id : 0;
      const dmg = Math.max(1, Math.round(OM.Crafting.weaponDamage(id)));
      const l = Math.hypot(this.dir.x, this.dir.z) || 1;
      this.onHitPlayer(a.id, dmg, this.dir.x / l, this.dir.z / l);
      this.swing(false);
      a.flash = 0.3;
      this.burst(a.px, a.py + 1.1, a.pz, [200, 40, 30], 7, 0.6);
      if (this.audio) this.audio.play('hurt');
      const item = stack ? OM.Items.get(stack.id) : null;
      if (item && item.kind === 'tool' && this.wear(item.tool === 'sword' ? 1 : 2)) this.toast('Your ' + item.name + ' broke');
    }

    attack(mob) {
      const stack = this.inventory.selectedItem(), id = stack ? stack.id : 0;
      const dmg = OM.Crafting.weaponDamage(id);
      if (!this.mobs.hurt(mob, dmg, this.dir.x, this.dir.z)) return;
      this.swing(false);
      this.burst(mob.x, mob.y + mob.type.h * 0.6, mob.z, [200, 40, 30], 7, 0.6);
      const item = stack ? OM.Items.get(stack.id) : null;
      if (item && item.kind === 'tool' && this.wear(item.tool === 'sword' ? 1 : 2)) {
        this.toast('Your ' + item.name + ' broke');
      }
    }

    /** Breaking a block costs the held tool one use (a sword two); a tool at zero is gone. */
    wearTool() {
      const stack = this.inventory.selectedItem(), item = stack ? OM.Items.get(stack.id) : null;
      if (!item || item.kind !== 'tool') return;
      if (this.wear(item.tool === 'sword' ? 2 : 1)) {
        this.toast('Your ' + item.name + ' broke');
        if (this.audio) this.audio.play('break', 'stone');
      }
    }

    place(hit, item, stack) {
      const W = this.world, B = OM.B;
      if (hit && hit.kind === 'block' && !this.player.sneaking) {
        const b = hit.block;
        if (this.onUse && (b === B.CRAFTING_TABLE || b === B.FURNACE || b === B.CHEST || b === B.BED)) { this.onUse(b, hit.x, hit.y, hit.z); return; }   // crouch to build against them instead
        if (b === B.DOOR || b === B.DOOR_OPEN) { this.toggleDoor(hit.x, hit.y, hit.z, b); return; }
      }
      if (!item) return;
      if (item.kind === 'boat') {
        if (!hit || !this.onPlaceBoat) return;
        let x, y, z;
        if (hit.kind === 'water') {
          const top = W.water ? W.water.surfaceAt(hit.x, hit.y, hit.z) : -1;
          x = hit.x + 0.5; z = hit.z + 0.5; y = (top >= 0 ? top : hit.y + 1) - 0.08;
        } else if (hit.kind === 'block' && hit.ny === 1 && OM.Blocks.SOLID[hit.block]) { x = hit.x + 0.5; y = hit.y + 1; z = hit.z + 0.5; }
        else return;
        this.onPlaceBoat(x, y, z, this.player.yaw);
        this.use(1);
        this.swing(false);
        if (this.audio) this.audio.play('place', 'wood');
        return;
      }
      if (item.kind === 'seeker') { this.useSeeker(hit); return; }
      if (item.kind === 'lantern') return;                 // it just lights the way while held (main.js)
      if (item.kind === 'companion') {
        if (this.companion && this.companion.out) { this.jarGlimmer(); return; }
        if (item.id === OM.I.EMPTY_JAR) { this.toast('The jar is empty'); return; }
        if (this.onRelease && this.onRelease()) {
          if (this.player.creative) this.use(1); else this.inventory.setSelected(OM.I.EMPTY_JAR, 1);      // the jar stays in your hand
          this.swing(false); if (this.audio) this.audio.play('pop');
          this.toast('Right-click with the jar again to put Glimmer back', 3200);
        }
        return;
      }
      if (item.kind === 'bow') return;                    // drawn in update()
      if (item.kind === 'armor') { if (this.inventory.equipSelected()) { this.toast('You put on the ' + item.name, 1200); if (this.audio) this.audio.play('place', 'stone'); } return; }
      if (item.kind === 'food') {
        if (this.eatCd > 0) return;
        if (this.player.eat(item)) {
          this.eatCd = 0.9;
          this.use(1);
          this.swing(false);
          if (this.audio) this.audio.play('pop');
          if (this.onEat) this.onEat(item);
        } else { this.eatCd = 0.9; this.toast('You are not hungry'); }
        return;
      }
      if (item.kind === 'hoe') {
        if (hit && hit.kind === 'block' && (hit.block === B.GRASS || hit.block === B.DIRT) && W.getBlock(hit.x, hit.y + 1, hit.z) === 0) {
          W.removePlant(hit.x, hit.y + 1, hit.z, 'player');
          if (W.setBlock(hit.x, hit.y, hit.z, B.FARMLAND)) {
            if (this.net) this.net.sendBlock(hit.x, hit.y, hit.z, B.FARMLAND);
            this.swing(false);
            if (this.audio) this.audio.play('place', 'gravel');
            if (this.wear(1)) this.toast('Your ' + item.name + ' broke');
          }
        }
        return;
      }
      if (item.kind === 'seeds') {
        if (hit && hit.kind === 'block' && hit.block === B.FARMLAND) {
          const code = item.plant | (((Math.random() * 255) | 0) << 8);
          if (W.addPlant(hit.x, hit.y + 1, hit.z, code)) {
            if (this.net) this.net.sendPlant(hit.x, hit.y + 1, hit.z, code);
            this.use(1);
            this.swing(false);
            if (this.audio) this.audio.play('place', 'grass');
          }
        } else if (hit && hit.kind === 'block') this.toast('Seeds need farmland — till grass or dirt with a hoe', 1800);
        return;
      }
      if (stack && stack.id === I.BONE_DUST && hit && hit.kind === 'plant') {
        const code = W.getPlant(hit.x, hit.y, hit.z);
        if (OM.Crops.isCrop(code) && OM.Crops.grow(hit.x, hit.y, hit.z)) {
          this.use(1);
          this.burst(hit.x + 0.5, hit.y + 0.4, hit.z + 0.5, [140, 220, 100], 10, 0.8);
          this.swing(false);
        }
        return;
      }
      if (item.kind === 'igniter' && hit && hit.kind === 'block' && hit.block === B.BLAST_KEG) {
        if (W.setBlock(hit.x, hit.y, hit.z, 0)) {
          if (this.net) this.net.sendBlock(hit.x, hit.y, hit.z, 0);
          if (this.mobs) this.mobs.primeKeg(hit.x, hit.y, hit.z);
          this.swing(false);
          if (this.wear(1)) this.toast('Your Igniter wore out');
        }
        return;
      }
      if (item.kind === 'igniter') {
        if (hit && hit.kind === 'block' && this.igniterCd <= 0) { this.igniterCd = 0.7; this.useIgniter(hit.x + hit.nx, hit.y + hit.ny, hit.z + hit.nz); }
        return;
      }
      if (item.kind === 'bucket') {
        if (hit && hit.kind === 'block' && hit.block === OM.B.LAVA && W.setBlock(hit.x, hit.y, hit.z, 0)) {   // scoop up lava
          if (this.net) this.net.sendBlock(hit.x, hit.y, hit.z, 0);
          if (this.player.creative) { /* the bucket stays empty in creative */ }
          else if (stack.count > 1) { this.use(1); this.give(I.LAVA_BUCKET, 1); }
          else this.inventory.setSelected(I.LAVA_BUCKET, 1);
          this.swing(false);
          this.burst(hit.x + 0.5, hit.y + 0.8, hit.z + 0.5, [255, 140, 40], 8, 0.6);
          if (this.audio) this.audio.play('place', 'stone');
          return;
        }
        if (hit && hit.kind === 'water' && W.setWater(hit.x, hit.y, hit.z, 0)) {
          if (this.net) this.net.sendWater(hit.x, hit.y, hit.z, 0);
          if (this.player.creative) { /* the bucket stays empty in creative */ }
          else if (stack.count > 1) { this.use(1); this.give(I.WATER_BUCKET, 1); }
          else this.inventory.setSelected(I.WATER_BUCKET, 1);
          this.swing(false);
          if (this.audio) this.audio.play('splash', 'small');
        }
        return;
      }
      if (!hit || hit.kind === 'water') return;
      let tx, ty, tz;
      if (hit.kind === 'plant' && item.kind !== 'plant') { tx = hit.x; ty = hit.y; tz = hit.z; }
      else {
        if (!hit.nx && !hit.ny && !hit.nz) return;
        tx = hit.x + hit.nx; ty = hit.y + hit.ny; tz = hit.z + hit.nz;
      }
      if (ty < 1 || ty >= OM.CONST.CY - 1) return;
      const here = W.getBlock(tx, ty, tz);
      if (here === OM.B.LAVA && (item.kind === 'block' || item.kind === 'water_bucket')) {
        // pouring water on lava, or building into it, is allowed: water turns the lava to obsidian, a block simply replaces it
        if (item.kind === 'water_bucket') { this.pourOnLava(tx, ty, tz); return; }
      } else if (here !== 0) return; // occupied (or not loaded)
      if (item.kind === 'block' && BL.SHAPE[item.block]) { this.placeTorch(hit, tx, ty, tz, item); return; }
      if (item.kind === 'block') {
        if (this.player.intersectsBlock(tx, ty, tz)) return;
        if (this.remote && this.remote.intersectsBlock(tx, ty, tz)) return; // never wall in another player
        if (W.setBlock(tx, ty, tz, item.block)) {
          if (this.net) this.net.sendBlock(tx, ty, tz, item.block);
          if (item.block === OM.B.CHEST) OM.Chests.placed(tx, ty, tz);
          this.use(1);
          this.swing(false);
          if (this.audio) this.audio.play('place', BL.defs[item.block].sound);
        }
      } else if (item.kind === 'plant') {
        const code = item.plant | (((Math.random() * 255) | 0) << 8);
        if (W.addPlant(tx, ty, tz, code)) {
          if (this.net) this.net.sendPlant(tx, ty, tz, code);
          this.use(1);
          this.swing(false);
          if (this.audio) this.audio.play('place', 'grass');
        }
      } else if (item.kind === 'lava_bucket') {                 // pour the lava out again (it turns to obsidian in water)
        if (this.player.intersectsBlock(tx, ty, tz)) return;
        if (this.remote && this.remote.intersectsBlock(tx, ty, tz)) return;
        const wet = W.getWater(tx, ty, tz) > 0;
        const put = wet ? OM.B.OBSIDIAN : OM.B.LAVA;
        if (wet) W.setWater(tx, ty, tz, 0);
        if (W.setBlock(tx, ty, tz, put)) {
          if (this.net) this.net.sendBlock(tx, ty, tz, put);
          if (!this.player.creative) this.inventory.setSelected(I.BUCKET, 1);
          this.swing(false);
          if (this.audio) this.audio.play(wet ? 'splash' : 'place', wet ? 'small' : 'stone');
        }
      } else if (item.kind === 'water_bucket') {
        if (W.setWater(tx, ty, tz, OM.Water.SOURCE | OM.Water.FULL)) {
          if (this.net) this.net.sendWater(tx, ty, tz, OM.Water.SOURCE | OM.Water.FULL);
          if (!this.player.creative) this.inventory.setSelected(I.BUCKET, 1);
          this.swing(false);
          if (this.audio) this.audio.play('splash', 'small');
          this.quenchLavaAround(tx, ty, tz);                  // water that touches lava hardens it
        }
      }
    }

    /** Opens or closes a door, together with the door blocks stacked right above and below it. */
    toggleDoor(x, y, z, id) {
      const W = this.world, B = OM.B, to = id === B.DOOR ? B.DOOR_OPEN : B.DOOR;
      if (to === B.DOOR) for (let yy = y - 1; yy <= y + 1; yy++) if (this.player.intersectsBlock(x, yy, z) && W.getBlock(x, yy, z) === id) return;   // never close a door on yourself
      let lo = y, hi = y;
      while (W.getBlock(x, lo - 1, z) === id && y - lo < 3) lo--;
      while (W.getBlock(x, hi + 1, z) === id && hi - y < 3) hi++;
      for (let yy = lo; yy <= hi; yy++) if (W.setBlock(x, yy, z, to) && this.net) this.net.sendBlock(x, yy, z, to);
      this.swing(false);
      if (this.audio) this.audio.play('place', 'wood');
    }

    /** A seeker eye either seals a gate frame (right-click the frame) or drifts toward the nearest vault. */
    useSeeker(hit) {
      const W = this.world;
      if (hit && hit.kind === 'block' && hit.block === OM.B.GATE_FRAME) {
        if (W.setBlock(hit.x, hit.y, hit.z, OM.B.GATE_EYE)) {
          if (this.net) this.net.sendBlock(hit.x, hit.y, hit.z, OM.B.GATE_EYE);
          this.use(1);
          this.swing(false);
          this.burst(hit.x + 0.5, hit.y + 1.1, hit.z + 0.5, [110, 255, 200], 12, 0.8);
          if (this.audio) this.audio.play('place', 'stone');
          this.toast(OM.Realms.checkGate(W, hit.x, hit.y, hit.z, this.net) ? 'The Void Gate opens!' : 'The frame takes the eye', 2400);
        }
        return;
      }
      if (this.eyeCd > 0 || this.eye) return;
      if (W.realm !== 'meadow') { this.toast('The eye only answers in the meadow world'); return; }
      const p = this.player.pos, v = W.gen.nearestVault(p.x, p.z);
      if (!v) return;
      const dx = v.x - p.x, dz = v.z - p.z, d = Math.hypot(dx, dz) || 1;
      this.use(1);
      this.eyeCd = 1.2;
      this.eye = { x: p.x, y: p.y + 1.7, z: p.z, ux: dx / d, uz: dz / d, t: 0, near: d < 28, trail: 0 };
      if (!this.eyeMesh) {
        this.eyeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshBasicMaterial({ color: 0x66ffcc }));
        this.scene.add(this.eyeMesh);
      }
      this.eyeMesh.visible = true;
      this.eyeMesh.position.set(this.eye.x, this.eye.y, this.eye.z);
      const names = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
      const dir = names[((Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) % 8) + 8) % 8];
      this.toast(this.eye.near ? 'The eye sinks into the ground — a vault lies right below. Dig down!' : 'The eye drifts ' + dir + '…', 2600);
      this.swing(false);
    }
    updateEye(dt) {
      const e = this.eye;
      if (!e) return;
      e.t += dt;
      const dur = 2.4, k = Math.min(1, e.t / dur);
      e.x += e.ux * 8 * dt; e.z += e.uz * 8 * dt;
      e.y = (this.player.pos.y + 1.7) + (e.near ? -k * k * 5 + Math.sin(k * 3) * 1.2 : Math.sin(k * Math.PI) * 4.5);
      this.eyeMesh.position.set(e.x, e.y, e.z);
      this.eyeMesh.rotation.y += dt * 6;
      e.trail -= dt;
      if (e.trail <= 0) { e.trail = 0.07; this.burst(e.x, e.y, e.z, [110, 255, 200], 1, 0.15); }
      if (e.t >= dur) {
        this.eyeMesh.visible = false;
        this.eye = null;
        if (Math.random() < 0.72) { this.give(OM.I.SEEKER, 1); this.toast('The eye drifts back to you'); }
        else { this.burst(e.x, e.y, e.z, [110, 255, 200], 16, 1); this.toast('The eye shatters'); }
      }
    }

    /** Lights an obsidian frame whose opening contains the cell (x, y, z). */
    useIgniter(x, y, z) {
      const n = OM.Realms.light(this.world, x, y, z, this.net);
      this.swing(false);
      if (n > 0) {
        this.toast('The portal hums to life');
        this.burst(x + 0.5, y + 1, z + 0.5, [190, 110, 255], 14, 1.2);
        if (this.audio) this.audio.play('splash', 'small');
        if (this.wear(1)) this.toast('Your Igniter wore out');
      } else this.toast('Nothing catches — you need a closed obsidian frame, at least 4 wide and 5 tall outside', 2200);
    }

    /** Lava cools to obsidian where water touches it. Returns how many blocks changed. */
    quenchLavaAround(x, y, z) {
      const W = this.world;
      let n = 0;
      for (const [dx, dy, dz] of [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
        if (W.getBlock(x + dx, y + dy, z + dz) !== OM.B.LAVA) continue;
        if (W.setBlock(x + dx, y + dy, z + dz, OM.B.OBSIDIAN)) {
          if (this.net) this.net.sendBlock(x + dx, y + dy, z + dz, OM.B.OBSIDIAN);
          this.burst(x + dx + 0.5, y + dy + 0.8, z + dz + 0.5, [200, 200, 210], 6, 0.7);   // steam
          n++;
        }
      }
      if (n && this.audio) this.audio.play('splash', 'small');
      return n;
    }
    /** A water bucket emptied straight onto a lava block: that block and the lava around it become obsidian. */
    pourOnLava(x, y, z) {
      const W = this.world;
      if (W.setBlock(x, y, z, OM.B.OBSIDIAN)) {
        if (this.net) this.net.sendBlock(x, y, z, OM.B.OBSIDIAN);
        this.quenchLavaAround(x, y, z);
        if (!this.player.creative) this.inventory.setSelected(I.BUCKET, 1);
        this.swing(false);
        if (this.audio) this.audio.play('splash', 'small');
      }
    }

    // ------------------------------------------------------------ particles
    burst(x, y, z, color, n, spread) {
      const s = spread || 1;
      for (let k = 0; k < n; k++) {
        const p = this.particles[this.pIdx++ % MAX_PARTICLES];
        p.life = rnd(0.55, 1.1);
        p.pos.set(x + rnd(-0.35, 0.35) * s, y + rnd(-0.35, 0.35) * s, z + rnd(-0.35, 0.35) * s);
        p.vel.set(rnd(-2.2, 2.2), rnd(1, 4.2), rnd(-2.2, 2.2));
        const t = rnd(0.75, 1.1) / 255;
        p.color.setRGB(color[0] * t, color[1] * t, color[2] * t);
        p.size = rnd(0.07, 0.14);
      }
    }
    updateParticles(dt) {
      const W = this.world, d = this.dummy;
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = this.particles[i];
        if (p.life > 0) {
          p.life -= dt;
          p.vel.y -= 18 * dt;
          const nx = p.pos.x + p.vel.x * dt, ny = p.pos.y + p.vel.y * dt, nz = p.pos.z + p.vel.z * dt;
          if (W.isSolid(Math.floor(nx), Math.floor(ny), Math.floor(nz))) { p.vel.multiplyScalar(0.3); p.vel.y = 0; }
          else p.pos.set(nx, ny, nz);
          this.pMesh.setColorAt(i, p.color);
        }
        d.position.copy(p.pos);
        d.rotation.set(p.life * 3, p.life * 5, 0);
        d.scale.setScalar(p.life > 0 ? p.size * Math.min(1, p.life * 4) : 0);
        d.updateMatrix();
        this.pMesh.setMatrixAt(i, d.matrix);
      }
      this.pMesh.instanceMatrix.needsUpdate = true;
      if (this.pMesh.instanceColor) this.pMesh.instanceColor.needsUpdate = true;
    }

    // ------------------------------------------------------------ held item
    rebuildHeld(id) {
      if (this.handMesh) { this.handPivot.remove(this.handMesh); this.handMesh.geometry.dispose(); this.handMesh = null; }
      const item = OM.Items.get(id);
      if (!item) return;
      if (item.kind === 'block' && BL.SHAPE[item.block] === 2) {    // a ladder: a flat panel in the hand
        if (!this.torchHandMat) this.torchHandMat = new THREE.MeshBasicMaterial({ map: this.textures.block.texture, alphaTest: 0.5, side: THREE.DoubleSide });
        const g = new THREE.PlaneGeometry(0.8, 0.8), T = this.textures.block.uv, tile = BL.TILE[item.block * 6 + 2];
        const u0 = T[tile * 4], v0 = T[tile * 4 + 1], u1 = T[tile * 4 + 2], v1 = T[tile * 4 + 3], uv = g.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + (u1 - u0) * uv.getX(i), v1 + (v0 - v1) * uv.getY(i));
        this.handMesh = new THREE.Mesh(g, this.torchHandMat);
        this.handMesh.position.set(-0.05, 0.1, 0);
        this.handMesh.rotation.set(0.1, -0.7, 0.1);
      } else if (item.kind === 'block' && BL.SHAPE[item.block]) {          // a torch: a small 3D stick with its flame, drawn fully lit
        if (!this.torchHandMat) this.torchHandMat = new THREE.MeshBasicMaterial({ map: this.textures.block.texture, alphaTest: 0.5, side: THREE.DoubleSide });
        this.handMesh = new THREE.Mesh(this.torchGeometry(BL.TILE[item.block * 6 + 2]), this.torchHandMat);
        this.handMesh.scale.setScalar(0.55);
        this.handMesh.position.set(-0.05, 0.22, 0);
        this.handMesh.rotation.set(0.2, -0.6, 0.18);
      } else if (item.kind === 'block') {
        const g = new THREE.BoxGeometry(1, 1, 1);
        const uv = g.attributes.uv, T = this.textures.block.uv;
        for (let f = 0; f < 6; f++) {
          const tile = BL.TILE[item.block * 6 + f];
          const u0 = T[tile * 4], v0 = T[tile * 4 + 1], u1 = T[tile * 4 + 2], v1 = T[tile * 4 + 3];
          for (let k = 0; k < 4; k++) {
            const i = f * 4 + k;
            uv.setXY(i, u0 + (u1 - u0) * uv.getX(i), v1 + (v0 - v1) * uv.getY(i));
          }
        }
        uv.needsUpdate = true;
        this.handMesh = new THREE.Mesh(g, this.blockHandMat);
        this.handMesh.scale.setScalar(0.4);
        this.handMesh.rotation.set(0.1, -0.75, 0);
      } else {
        let tex = this.iconTex[id];
        if (!tex) {
          tex = this.iconTex[id] = new THREE.TextureLoader().load(item.icon);
          tex.magFilter = THREE.NearestFilter;
        }
        const m = new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide });
        this.handMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
        this.handMesh.scale.setScalar(0.62);
        this.handMesh.rotation.set(0, -0.45, 0.15);
      }
      this.handPivot.add(this.handMesh);
    }
    /** The held torch: the stick (tile pixels x 14..18, rows 12..32) as four sides and a top, plus two crossed flame quads
     *  (x 10..22, rows 0..12) — the same regions the world mesher uses. Centred on the stick, about one unit tall. */
    torchGeometry(tile) {
      const T = this.textures.block.uv, u0 = T[tile * 4], v0 = T[tile * 4 + 1], du = T[tile * 4 + 2] - u0, dv = T[tile * 4 + 3] - v0;
      const pos = [], uv = [], idx = [];
      const quad = (c, t) => {
        const b = pos.length / 3;
        for (let k = 0; k < 4; k++) { pos.push(c[k][0], c[k][1], c[k][2]); uv.push(u0 + du * t[k][0] / 32, v0 + dv * t[k][1] / 32); }
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      };
      const w = 1 / 16, y0 = -0.45, y1 = y0 + 10 / 16;
      const sides = [[[w, -w], [w, w]], [[-w, w], [-w, -w]], [[w, w], [-w, w]], [[-w, -w], [w, -w]]];
      for (const [a, c] of sides) quad([[a[0], y0, a[1]], [c[0], y0, c[1]], [c[0], y1, c[1]], [a[0], y1, a[1]]], [[14, 32], [18, 32], [18, 12], [14, 12]]);
      quad([[-w, y1, -w], [w, y1, -w], [w, y1, w], [-w, y1, w]], [[14, 12], [18, 12], [18, 16], [14, 16]]);
      const f = 3 / 16, fb = y1 - 1.5 / 16, ft = fb + 6 / 16;
      quad([[-f, fb, 0], [f, fb, 0], [f, ft, 0], [-f, ft, 0]], [[10, 12], [22, 12], [22, 0], [10, 0]]);
      quad([[0, fb, -f], [0, fb, f], [0, ft, f], [0, ft, -f]], [[10, 12], [22, 12], [22, 0], [10, 0]]);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    }
    updateHeld(dt) {
      const stack = this.inventory.selectedItem();
      const id = stack ? stack.id : 0;
      if (id !== this.heldId) { this.heldId = id; this.rebuildHeld(id); this.swingT = 0.5; }
      if (this.swingT < 1) {
        this.swingT += dt * 3.6;
        if (this.swingT >= 1) this.swingT = this.swingLoop ? 0 : 1;
      }
      const s = Math.sin(Math.min(1, this.swingT) * Math.PI);
      const p = this.player;
      const bob = p.bobAmount || 0;
      const pull = this.bowCharge;
      this.handPivot.position.set(0.62 + Math.cos(p.bobPhase) * 0.03 * bob - s * 0.12 - pull * 0.2, -0.6 - Math.abs(Math.sin(p.bobPhase)) * 0.04 * bob + s * 0.1 + pull * 0.12, -1.05 - s * 0.18 + pull * 0.25);
      this.handPivot.rotation.set(-s * 0.9, s * 0.3, 0);
    }
    setHandLight(daylight, color) {
      this.handAmbient.intensity = 0.25 + 0.4 * daylight;
      this.handSun.intensity = 0.2 + 0.65 * daylight;
      this.handSun.color.copy(color);
    }
    setAspect(a) { this.handCamera.aspect = a; this.handCamera.updateProjectionMatrix(); }
  }

  OM.Interaction = Interaction;
})();
