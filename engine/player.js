/* Open Meadow — engine/player.js
 * First-person player: swept AABB collision against the voxel grid (resolved
 * one axis at a time, so you can never end up inside a block), walking,
 * sprinting, crouching with edge protection, optional auto-jump, swimming
 * with buoyancy / drag / currents, fall damage, breath and health, hunger (food), armour that softens
 * blows, climbable scaffolding, slow cinder sand and searing rock that burns your feet.
 * Physics runs at a fixed 120 Hz; the camera is interpolated between steps. */
(function () {
  'use strict';
  const OM = window.OM;
  const G = 32, JUMP_V = 8.9, EPS = 1e-4;
  const LAVA = OM.B.LAVA, PORTAL = OM.B.PORTAL, VOID_GATE = OM.B.VOID_GATE;
  const BL = OM.Blocks;
  const ARMORED = { mob: 1, blast: 1, arrow: 1, player: 1 };   // the kinds of harm armour softens

  class Player {
    constructor(world) {
      this.world = world;
      this.pos = new THREE.Vector3();
      this.prev = new THREE.Vector3();
      this.vel = new THREE.Vector3();
      this.yaw = 0; this.pitch = 0;
      this.width = 0.6; this.height = 1.8; this.eye = 1.62;
      this.onGround = false; this.wasOnGround = false;
      this.submerged = 0; this.inWater = false; this.headUnder = false;
      this.inLava = false; this.lavaHead = false; this.lavaTimer = 0; this.burning = 0; this.burnTimer = 0;
      this.inPortal = '';        // 'portal' or 'gate' while the body overlaps one (main.js turns a few seconds of that into a journey)   // lava and the fire it leaves on you
      this.sneaking = false; this.sprinting = false; this.collidedH = false; this.hitAxis = false;
      this.health = 20; this.maxHealth = 20; this.air = 15; this.maxAir = 15;
      this.food = 20; this.maxFood = 20; this.exhaust = 0; this.starveTimer = 0; this.hotTimer = 0; this.climbing = false;
      this.armor = null;          // () => share of a blow the worn armour soaks up (set by main.js)
      this.onArmorHit = null;     // called when worn armour takes a blow (it wears down)
      this.onHunger = null;
      this.creative = false; this.flying = false;   // creative mode: no harm, no hunger, and double-tap Space to fly
      this.fallStart = null; this.lastDamage = -100; this.regenTimer = 0; this.drownTimer = 0;
      this.bobPhase = 0; this.bobAmount = 0;
      this.autoJump = true; this.dead = false;
      this.onDamage = null; this.onDeath = null; this.onSplash = null; this.onStep = null; this.onLand = null;
      this.flow = [0, 0, 0];
      this.stepDist = 0; this.jumpCooldown = 0; this.time = 0;
    }

    spawnAt(x, y, z) {
      this.pos.set(x, y, z); this.prev.copy(this.pos); this.vel.set(0, 0, 0);
      this.fallStart = null; this.onGround = false; this.dead = false;
    }
    resetVitals() { this.health = this.maxHealth; this.air = this.maxAir; this.drownTimer = 0; this.regenTimer = 0; this.burning = 0; this.lavaTimer = 0; this.inLava = false; this.lavaHead = false; this.food = this.maxFood; this.exhaust = 0; this.starveTimer = 0; }
    /** True when any part of the body box overlaps a block with the given lookup flag set (e.g. BL.CLIMB). */
    touchesFlag(table) {
      const p = this.pos, hw = this.width / 2, W = this.world;
      for (let by = Math.floor(p.y + EPS); by <= Math.floor(p.y + this.height - EPS); by++)
        for (let bz = Math.floor(p.z - hw + EPS); bz <= Math.floor(p.z + hw - EPS); bz++)
          for (let bx = Math.floor(p.x - hw + EPS); bx <= Math.floor(p.x + hw - EPS); bx++) { const id = W.getBlock(bx, by, bz); if (id > 0 && table[id]) return true; }
      return false;
    }
    /** Eats a food item definition; returns false when you are not hungry (gilded apples always work). */
    eat(def) {
      if (!def || def.kind !== 'food') return false;
      if (this.food >= this.maxFood && !def.heal) return false;
      this.food = Math.min(this.maxFood, this.food + def.food);
      if (def.heal) this.health = Math.min(this.maxHealth, this.health + def.heal);
      this.exhaust = 0;
      return true;
    }
    /** True when any part of the body box overlaps a block of this id. */
    touches(id) {
      const p = this.pos, hw = this.width / 2, W = this.world;
      for (let by = Math.floor(p.y + EPS); by <= Math.floor(p.y + this.height - EPS); by++)
        for (let bz = Math.floor(p.z - hw + EPS); bz <= Math.floor(p.z + hw - EPS); bz++)
          for (let bx = Math.floor(p.x - hw + EPS); bx <= Math.floor(p.x + hw - EPS); bx++)
            if (W.getBlock(bx, by, bz) === id) return true;
      return false;
    }

    look(dx, dy, sens, invert) {
      this.yaw -= dx * sens;
      this.pitch -= dy * sens * (invert ? -1 : 1);
      const lim = Math.PI / 2 - 0.01;
      if (this.pitch > lim) this.pitch = lim;
      if (this.pitch < -lim) this.pitch = -lim;
    }

    // ------------------------------------------------------------ collision
    sweep(axis, d) {
      this.hitAxis = false;
      if (d === 0) return 0;
      const W = this.world, p = this.pos, hw = this.width / 2;
      const min0 = p.x - hw, min1 = p.y, min2 = p.z - hw, max0 = p.x + hw, max1 = p.y + this.height, max2 = p.z + hw;
      const mins = [min0, min1, min2], maxs = [max0, max1, max2];
      const lo = mins[axis], hi = maxs[axis];
      if (d < 0) mins[axis] += d; else maxs[axis] += d;
      const x0 = Math.floor(mins[0] + EPS), x1 = Math.floor(maxs[0] - EPS);
      const y0 = Math.floor(mins[1] + EPS), y1 = Math.floor(maxs[1] - EPS);
      const z0 = Math.floor(mins[2] + EPS), z1 = Math.floor(maxs[2] - EPS);
      let res = d;
      for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        if (!W.isSolid(x, y, z)) continue;
        const b = axis === 0 ? x : axis === 1 ? y : z;
        if (d > 0) {
          const gap = b - hi;
          if (gap > -EPS && gap < res) res = Math.max(0, gap);
        } else {
          const gap = b + 1 - lo;
          if (gap < EPS && gap > res) res = Math.min(0, gap);
        }
      }
      if (res !== d) this.hitAxis = true;
      return res;
    }
    boxFree(x, y, z, h) {
      const W = this.world, hw = this.width / 2;
      for (let by = Math.floor(y + EPS); by <= Math.floor(y + h - EPS); by++)
        for (let bz = Math.floor(z - hw + EPS); bz <= Math.floor(z + hw - EPS); bz++)
          for (let bx = Math.floor(x - hw + EPS); bx <= Math.floor(x + hw - EPS); bx++)
            if (W.isSolid(bx, by, bz)) return false;
      return true;
    }
    groundBelow() {
      const p = this.pos, hw = this.width / 2, y = Math.floor(p.y - 0.06);
      for (let bz = Math.floor(p.z - hw + EPS); bz <= Math.floor(p.z + hw - EPS); bz++)
        for (let bx = Math.floor(p.x - hw + EPS); bx <= Math.floor(p.x + hw - EPS); bx++)
          if (this.world.isSolid(bx, y, bz)) return true;
      return false;
    }
    canStepUp(dx, dz) {
      const p = this.pos;
      return this.boxFree(p.x, p.y + 1.05, p.z, this.height) && this.boxFree(p.x + dx * 0.4, p.y + 1.05, p.z + dz * 0.4, this.height);
    }
    /** True if the unit block at (bx,by,bz) would overlap the player's body. */
    intersectsBlock(bx, by, bz) {
      const p = this.pos, hw = this.width / 2 - 0.001;
      return bx < p.x + hw && bx + 1 > p.x - hw && by < p.y + this.height - 0.001 && by + 1 > p.y + 0.001 && bz < p.z + hw && bz + 1 > p.z - hw;
    }
    blockBelow() {
      const b = this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y - 0.2), Math.floor(this.pos.z));
      return b > 0 ? b : 0;
    }

    damage(amount, cause) {
      if (this.dead || amount <= 0) return;
      if (this.creative && cause !== 'void') return;      // nothing hurts in creative (falling out of the world still sends you back)
      if (ARMORED[cause] && this.armor) {
        const red = this.armor();
        if (red > 0) { amount = Math.max(1, Math.round(amount * (1 - red))); if (this.onArmorHit) this.onArmorHit(); }
      }
      this.health -= amount;
      this.lastDamage = this.time;
      if (this.onDamage) this.onDamage(amount, cause);
      if (this.health <= 0) {
        this.health = 0; this.dead = true;
        if (this.onDeath) this.onDeath(cause);
      }
    }

    // --------------------------------------------------------------- physics
    step(dt, inp) {
      if (this.dead) return;
      this.time += dt;
      this.prev.copy(this.pos);
      const W = this.world, water = W.water, p = this.pos;

      // environment
      this.submerged = water ? water.submersion(p.x, p.y, p.z, this.height) : 0;
      const eyeY = p.y + this.eye;
      this.headUnder = water ? water.surfaceAt(Math.floor(p.x), Math.floor(eyeY), Math.floor(p.z)) > eyeY : false;
      const wasInWater = this.inWater;
      this.inWater = this.submerged > 0.02;
      if (this.inWater && !wasInWater && this.vel.y < -4 && this.onSplash) this.onSplash(-this.vel.y);
      this.inLava = this.touches(LAVA);
      this.lavaHead = this.inLava && W.getBlock(Math.floor(p.x), Math.floor(p.y + this.eye), Math.floor(p.z)) === LAVA;
      this.inPortal = this.touches(PORTAL) ? 'portal' : this.touches(VOID_GATE) ? 'gate' : '';
      this.climbing = !this.inLava && this.touchesFlag(BL.CLIMB);
      const under = this.onGround ? this.blockBelow() : 0;

      // stance
      const wantSneak = inp.sneak && !this.inWater && !this.flying;
      if (wantSneak) { this.sneaking = true; this.height = 1.5; this.eye = 1.27; }
      else if (this.sneaking) {
        if (this.boxFree(p.x, p.y, p.z, 1.8)) { this.sneaking = false; this.height = 1.8; this.eye = 1.62; }
      }
      if (!inp.forward || inp.back || this.sneaking) this.sprinting = false;
      else if (inp.sprint) this.sprinting = true;

      // wish direction (yaw 0 looks toward -Z)
      let fx = 0, fz = 0;
      if (inp.forward) fz += 1;
      if (inp.back) fz -= 1;
      if (inp.right) fx += 1;
      if (inp.left) fx -= 1;
      const len = Math.hypot(fx, fz);
      if (len > 0) { fx /= len; fz /= len; }
      const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
      const wx = -s * fz + c * fx, wz = -c * fz - s * fx;

      if (this.flying && !this.creative) this.flying = false;
      if (this.flying) {                                   // creative flight: no gravity, Space rises, C sinks, Shift goes faster
        const sp = this.sprinting || inp.sprint ? 21 : 10.9, k = 1 - Math.exp(-8 * dt);
        this.vel.x += (wx * sp - this.vel.x) * k;
        this.vel.z += (wz * sp - this.vel.z) * k;
        this.vel.y += (((inp.jump ? 1 : 0) - (inp.sneak ? 1 : 0)) * 8 - this.vel.y) * k;
        this.fallStart = null;
      } else if (this.inLava) {                                   // thick, heavy and deadly: slow wading, you sink slowly, Space claws upward
        const k = 1 - Math.exp(-3 * dt);
        this.vel.x += (wx * 1.7 - this.vel.x) * k;
        this.vel.z += (wz * 1.7 - this.vel.z) * k;
        this.vel.y += (-G * 0.12 + (inp.jump ? 22 : 0)) * dt;
        this.vel.y *= Math.exp(-3.4 * dt);
        if (inp.jump && this.collidedH) this.vel.y = Math.max(this.vel.y, 5.2);
        this.fallStart = null;
      } else if (this.inWater) {
        const speed = this.sprinting ? 3.9 : 2.5;
        const k = 1 - Math.exp(-4 * dt);
        this.vel.x += (wx * speed - this.vel.x) * k;
        this.vel.z += (wz * speed - this.vel.z) * k;
        let ay = -G + G * 1.06 * Math.min(1, this.submerged / 0.88);
        if (inp.jump) ay += 16;
        if (inp.sneak) ay -= 16;
        if (this.headUnder && fz > 0 && !inp.jump && !inp.sneak) ay += Math.sin(this.pitch) * 20;
        this.vel.y += ay * dt;
        this.vel.y *= Math.exp(-3.2 * dt);
        water.flowAt(Math.floor(p.x), Math.floor(p.y + 0.4), Math.floor(p.z), this.flow);
        this.vel.x += this.flow[0] * 5 * dt;
        this.vel.z += this.flow[1] * 5 * dt;
        if (this.flow[2]) this.vel.y -= 6 * dt;
        if (inp.jump && this.collidedH && this.submerged < 0.85) this.vel.y = Math.max(this.vel.y, 5.4);
        this.fallStart = null;
      } else if (this.climbing) {                          // scaffolding: Space (or walking into it) climbs, Shift holds on, otherwise slide down slowly
        const k = 1 - Math.exp(-10 * dt);
        this.vel.x += (wx * 2.6 - this.vel.x) * k;
        this.vel.z += (wz * 2.6 - this.vel.z) * k;
        if (inp.jump || (this.collidedH && len > 0)) this.vel.y = 3.4;
        else if (inp.sneak) this.vel.y = 0;
        else this.vel.y = Math.max(this.vel.y - G * dt, -2.6);
        this.fallStart = null;
      } else {
        let speed = this.sneaking ? 1.35 : this.sprinting ? 5.7 : 4.3;
        if (BL.SLOW[under]) speed *= 0.45;                // cinder sand drags at your feet
        const k = 1 - Math.exp(-(this.onGround ? 18 : 3.2) * dt);
        this.vel.x += (wx * speed - this.vel.x) * k;
        this.vel.z += (wz * speed - this.vel.z) * k;
        this.vel.y -= G * dt;
        if (this.vel.y < -56) this.vel.y = -56;
        this.jumpCooldown -= dt;
        if (inp.jump && this.onGround && this.jumpCooldown <= 0) {
          this.vel.y = JUMP_V; this.onGround = false; this.jumpCooldown = 0.12; this.exhaust += 0.025;
          if (this.sprinting) { this.vel.x += wx * 1.1; this.vel.z += wz * 1.1; }
        }
      }

      // ---- move: Y first, then X, then Z ----
      this.wasOnGround = this.onGround;
      if (this.flying && this.onGround && inp.sneak) this.flying = false;   // touching down while sinking ends the flight
      const dy = this.vel.y * dt;
      const my = this.sweep(1, dy);
      p.y += my;
      if (this.hitAxis) { if (dy < 0) this.onGround = true; this.vel.y = 0; }
      else if (dy !== 0) this.onGround = false;

      this.collidedH = false;
      const ox = p.x, oz = p.z;
      const mx = this.sweep(0, this.vel.x * dt);
      if (this.hitAxis) { this.collidedH = true; this.vel.x = 0; }
      p.x += mx;
      if (this.sneaking && this.onGround && !this.groundBelow()) { p.x -= mx; this.vel.x = 0; }
      const mz = this.sweep(2, this.vel.z * dt);
      if (this.hitAxis) { this.collidedH = true; this.vel.z = 0; }
      p.z += mz;
      if (this.sneaking && this.onGround && !this.groundBelow()) { p.z -= mz; this.vel.z = 0; }

      if (this.autoJump && this.collidedH && this.onGround && !this.inWater && len > 0 && this.canStepUp(wx, wz)) {
        this.vel.y = JUMP_V; this.onGround = false;
      }

      // ---- falling & landing ----
      if (this.climbing) this.fallStart = null;
      else if (!this.onGround && !this.inWater) {
        if (this.vel.y > 0) this.fallStart = null;
        else if (this.fallStart === null) this.fallStart = p.y;
      }
      if (this.onGround && !this.wasOnGround && !this.inLava) {
        let dist = 0;
        if (this.fallStart !== null) {
          dist = this.fallStart - p.y;
          if (dist > 3.4) this.damage(Math.floor(dist - 3), 'fall');
        }
        if (this.onLand) this.onLand(dist, this.blockBelow());
        this.fallStart = null;
      }

      // ---- breath, regeneration, void ----
      if (this.headUnder) {
        this.air -= dt;
        if (this.air <= 0) {
          this.air = 0; this.drownTimer += dt;
          if (this.drownTimer >= 1) { this.drownTimer = 0; this.damage(2, 'drown'); }
        }
      } else { this.air = Math.min(this.maxAir, this.air + dt * 4); this.drownTimer = 0; }
      // ---- lava burns hard, and sets you alight until you reach water ----
      if (this.inLava) {
        this.burning = 8;
        this.lavaTimer -= dt;
        if (this.lavaTimer <= 0) { this.lavaTimer += 0.45; this.damage(3, 'lava'); }
      } else this.lavaTimer = 0;
      if (this.burning > 0) {
        if (this.inWater) this.burning = 0;
        else {
          this.burning -= dt; this.burnTimer += dt;
          if (this.burnTimer >= 1) { this.burnTimer = 0; this.damage(1, 'fire'); }
        }
      } else this.burnTimer = 0;
      // ---- searing rock burns unless you creep across it ----
      if (BL.HOT[under] && !this.sneaking) { this.hotTimer += dt; if (this.hotTimer >= 1) { this.hotTimer = 0; this.damage(1, 'fire'); } } else this.hotTimer = 0;
      // ---- hunger: moving about makes you hungry; a full belly heals you, an empty one hurts ----
      if (this.creative) { this.food = this.maxFood; this.exhaust = 0; this.burning = 0; this.air = this.maxAir; }
      this.exhaust += dt * (0.0125 + (this.sprinting ? 0.045 : 0) + (this.inWater ? 0.01 : 0));   // half the old rate since 8.1.14
      if (this.exhaust >= 1) { this.exhaust -= 1; if (this.food > 0) { this.food--; if (this.onHunger) this.onHunger(this.food); } }
      if (this.health < this.maxHealth && this.time - this.lastDamage > 5 && this.food >= 14) {
        this.regenTimer += dt;
        if (this.regenTimer > 2.5) { this.regenTimer = 0; this.health = Math.min(this.maxHealth, this.health + 1); this.exhaust += 0.25; }
      }
      if (this.food <= 0) {
        this.starveTimer += dt;
        if (this.starveTimer >= 4) { this.starveTimer = 0; if (this.health > 2) this.damage(1, 'starve'); }
      } else this.starveTimer = 0;
      if (p.y < -24) this.damage(1000, 'void');

      if (this.onGround && !this.inWater) {
        this.stepDist += Math.hypot(p.x - ox, p.z - oz);
        if (this.stepDist > 2.2) { this.stepDist = 0; if (this.onStep) this.onStep(this.blockBelow()); }
      }
    }

    /** Places the camera at the interpolated eye position with view bobbing. */
    updateCamera(camera, dt, alpha, opts) {
      const ix = this.prev.x + (this.pos.x - this.prev.x) * alpha;
      const iy = this.prev.y + (this.pos.y - this.prev.y) * alpha;
      const iz = this.prev.z + (this.pos.z - this.prev.z) * alpha;
      this.eyeSmooth = this.eyeSmooth === undefined ? this.eye : this.eyeSmooth + (this.eye - this.eyeSmooth) * Math.min(1, dt * 12);
      const hs = Math.hypot(this.vel.x, this.vel.z);
      const moving = this.onGround && hs > 0.5 && !this.inWater;
      this.bobAmount += ((moving && opts.bob ? Math.min(1, hs / 4.3) : 0) - this.bobAmount) * Math.min(1, dt * 8);
      this.bobPhase += hs * dt * 1.9;
      const by = Math.abs(Math.sin(this.bobPhase)) * 0.06 * this.bobAmount;
      const bx = Math.cos(this.bobPhase) * 0.035 * this.bobAmount;
      const swim = this.inWater && !this.headUnder ? Math.sin(this.time * 2.2) * 0.04 : 0;
      camera.position.set(ix + Math.cos(this.yaw) * bx, iy + this.eyeSmooth + by + swim, iz - Math.sin(this.yaw) * bx);
      camera.rotation.set(this.pitch, this.yaw, Math.cos(this.bobPhase) * 0.004 * this.bobAmount, 'YXZ');
      const target = opts.fov + (this.sprinting && hs > 3 ? 8 : 0) - (this.headUnder ? 6 : 0);
      if (Math.abs(camera.fov - target) > 0.05) {
        camera.fov += (target - camera.fov) * Math.min(1, dt * 8);
        camera.updateProjectionMatrix();
      }
    }
  }

  OM.Player = Player;
})();
