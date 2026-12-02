/* Open Meadow — engine/boats.js
 * Wooden boats. Craft one from five planks, right-click water (or the ground) to set it down, right-click it to climb
 * in. While aboard, W / S row forward and back, A / D turn, and C (crouch) steps out. Boats float on any water, glide
 * fast on it, and only crawl over dry land. Hit a boat twice to break it back into an item.
 * Boats are kept per realm and saved with the world (single player; in a shared room each player's boats are their own). */
(function () {
  'use strict';
  const OM = window.OM;
  const SOLID = OM.Blocks.SOLID;
  const HALF_W = 0.62, HALF_L = 0.95;           // hull footprint (the collision uses a circle of radius HALF_W)
  const WATER_SPEED = 7.2, LAND_SPEED = 1.1, TURN = 2.3, GRAV = 22;
  const SEAT = 0.12;                            // the rider's feet sit this far above the hull bottom

  function hullGeometry() {
    // a flat-bottomed punt: floor, two long sides and two short ends, with darker gunwales (vertex colours)
    const boxes = [
      [0, 0.08, 0, HALF_W * 2, 0.16, HALF_L * 2, 0.82],
      [-HALF_W + 0.06, 0.32, 0, 0.12, 0.46, HALF_L * 2, 1],
      [HALF_W - 0.06, 0.32, 0, 0.12, 0.46, HALF_L * 2, 1],
      [0, 0.3, -HALF_L + 0.06, HALF_W * 2 - 0.24, 0.42, 0.12, 0.94],
      [0, 0.3, HALF_L - 0.06, HALF_W * 2 - 0.24, 0.42, 0.12, 0.94],
      [0, 0.22, 0.1, HALF_W * 2 - 0.24, 0.08, 0.3, 0.7]         // the bench
    ];
    const geos = [];
    for (const [x, y, z, w, h, d, shade] of boxes) {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      const n = g.attributes.position.count, col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const top = g.attributes.position.getY(i) > y;
        const k = shade * (top ? 1 : 0.8);
        col[i * 3] = 0.62 * k; col[i * 3 + 1] = 0.42 * k; col[i * 3 + 2] = 0.24 * k;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geos.push(g.toNonIndexed ? g.toNonIndexed() : g);
    }
    // merge by hand (no BufferGeometryUtils in the plain build)
    let total = 0;
    for (const g of geos) total += g.attributes.position.count;
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3);
    let o = 0;
    for (const g of geos) {
      pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); col.set(g.attributes.color.array, o * 3);
      o += g.attributes.position.count;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return out;
  }

  class Boats {
    constructor(world, scene) {
      this.world = world; this.scene = scene;
      this.list = []; this.riding = null; this.realm = 'meadow';
      this.geo = null; this.mat = null;
      this.onBreak = null;            // (boat) => give the item back (main.js)
    }
    ensureAssets() {
      if (this.geo) return;
      this.geo = hullGeometry();
      this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    }
    /** Puts a boat down; y is the hull bottom. */
    spawn(x, y, z, yaw, realm) {
      this.ensureAssets();
      const mesh = new THREE.Mesh(this.geo, this.mat);
      this.scene.add(mesh);
      const b = { x, y, z, yaw: yaw || 0, vx: 0, vy: 0, vz: 0, speed: 0, realm: realm || this.realm, mesh, hits: 0, hitT: 0, rock: 0, inWater: false };
      this.list.push(b);
      this.syncMesh(b, 0);
      return b;
    }
    remove(b) {
      if (this.riding === b) this.riding = null;
      this.scene.remove(b.mesh);
      this.list.splice(this.list.indexOf(b), 1);
    }
    clear() { for (const b of this.list.slice()) this.remove(b); }
    setRealm(r) { this.realm = r; if (this.riding && this.riding.realm !== r) this.riding = null; for (const b of this.list) b.mesh.visible = b.realm === r; }

    /** Nearest boat along a ray (skipping the one you sit in): { boat, t } or null. */
    raycast(o, d, reach) {
      let best = null;
      for (const b of this.list) {
        if (b.realm !== this.realm || b === this.riding) continue;
        const r = HALF_L, min = [b.x - r, b.y, b.z - r], max = [b.x + r, b.y + 0.62, b.z + r];
        const org = [o.x, o.y, o.z], dir = [d.x, d.y, d.z];
        let t0 = 0, t1 = reach, ok = true;
        for (let a = 0; a < 3 && ok; a++) {
          if (Math.abs(dir[a]) < 1e-9) { if (org[a] < min[a] || org[a] > max[a]) ok = false; }
          else {
            let ta = (min[a] - org[a]) / dir[a], tb = (max[a] - org[a]) / dir[a];
            if (ta > tb) { const s = ta; ta = tb; tb = s; }
            if (ta > t0) t0 = ta;
            if (tb < t1) t1 = tb;
            if (t0 > t1) ok = false;
          }
        }
        if (ok && (!best || t0 < best.t)) best = { boat: b, t: t0 };
      }
      return best;
    }
    /** A hit from the player: two hits within a second (one in creative) break the boat. Returns true if it broke. */
    hit(b, creative) {
      b.hits = b.hitT > 0 ? b.hits + 1 : 1;
      b.hitT = 1;
      b.rock = 1;
      if (creative || b.hits >= 2) {
        if (this.onBreak) this.onBreak(b);
        this.remove(b);
        return true;
      }
      return false;
    }

    /** The water surface under/around the hull, or -1. */
    waterLevel(b) {
      const W = this.world.water;
      if (!W) return -1;
      const ix = Math.floor(b.x), iz = Math.floor(b.z), iy = Math.floor(b.y + 0.3);
      for (let y = iy + 1; y >= iy - 1; y--) {
        const s = W.surfaceAt(ix, y, iz);
        if (s >= 0) return s;
      }
      return -1;
    }
    blocked(x, y, z) {
      // a circle of radius HALF_W at hull height (y + 0.15 .. y + 0.55) against solid blocks
      const W = this.world;
      for (const yy of [Math.floor(y + 0.15), Math.floor(y + 0.55)])
        for (const [dx, dz] of [[0, 0], [HALF_W, 0], [-HALF_W, 0], [0, HALF_W], [0, -HALF_W], [0.44, 0.44], [-0.44, 0.44], [0.44, -0.44], [-0.44, -0.44]]) {
          const id = W.getBlock(Math.floor(x + dx), yy, Math.floor(z + dz));
          if (id > 0 && SOLID[id]) return true;
        }
      return false;
    }
    onGround(b) {
      const W = this.world;
      for (const [dx, dz] of [[0, 0], [0.4, 0.4], [-0.4, 0.4], [0.4, -0.4], [-0.4, -0.4]]) {
        const id = W.getBlock(Math.floor(b.x + dx), Math.floor(b.y - 0.02), Math.floor(b.z + dz));
        if (id > 0 && SOLID[id]) return true;
      }
      return false;
    }

    /** inp: the rider's move input (forward/back/left/right) or null. Returns the yaw change this step (the rider turns with the boat). */
    stepBoat(b, dt, inp) {
      const lvl = this.waterLevel(b);
      b.inWater = lvl >= 0 && lvl > b.y - 0.05;
      let dyaw = 0;
      if (inp) {
        const turn = (inp.left ? 1 : 0) - (inp.right ? 1 : 0);
        dyaw = turn * TURN * dt * (b.inWater ? 1 : 0.6);
        b.yaw += dyaw;
        const thrust = (inp.forward ? 1 : 0) - (inp.back ? 0.5 : 0);
        const top = b.inWater ? WATER_SPEED : LAND_SPEED;
        b.speed += (thrust * top - b.speed) * Math.min(1, dt * (thrust ? 1.6 : 0.8));
      } else b.speed *= Math.max(0, 1 - dt * (b.inWater ? 0.9 : 6));
      if (!b.inWater && Math.abs(b.speed) > LAND_SPEED) b.speed *= Math.max(0, 1 - dt * 5);
      // the hull points along -Z of its local frame, like the camera
      const fx = -Math.sin(b.yaw), fz = -Math.cos(b.yaw);
      b.vx = fx * b.speed; b.vz = fz * b.speed;
      // float, or fall
      if (b.inWater) {
        const target = lvl - 0.08;      // the floor rides just above the water line, so no water shows inside the hull
        b.vy += (target - b.y) * 30 * dt - b.vy * 6 * dt;
      } else b.vy -= GRAV * dt;
      // move one axis at a time
      const nx = b.x + b.vx * dt;
      if (!this.blocked(nx, b.y, b.z)) b.x = nx;
      else if (!this.blocked(nx, b.y + 1, b.z) && !b.inWater && this.onGround(b) && Math.abs(b.speed) > 0.2) { b.x = nx; b.y += 1; }   // hop a one-block step on land
      else { b.vx = 0; b.speed *= 0.4; }
      const nz = b.z + b.vz * dt;
      if (!this.blocked(b.x, b.y, nz)) b.z = nz;
      else if (!this.blocked(b.x, b.y + 1, nz) && !b.inWater && this.onGround(b) && Math.abs(b.speed) > 0.2) { b.z = nz; b.y += 1; }
      else { b.vz = 0; b.speed *= 0.4; }
      const ny = b.y + b.vy * dt;
      if (b.vy < 0 && this.blockedBelow(b, ny)) { b.y = Math.floor(ny) + 1; b.vy = 0; }
      else if (b.vy > 0 && this.blocked(b.x, ny + 0.5, b.z)) b.vy = 0;
      else b.y = ny;
      if (b.y < -40) b.y = -40;
      b.hitT -= dt;
      b.rock = Math.max(0, b.rock - dt * 2.5);
      return dyaw;
    }
    blockedBelow(b, ny) {
      const W = this.world, y = Math.floor(ny);
      for (const [dx, dz] of [[0, 0], [0.4, 0.4], [-0.4, 0.4], [0.4, -0.4], [-0.4, -0.4]]) {
        const id = W.getBlock(Math.floor(b.x + dx), y, Math.floor(b.z + dz));
        if (id > 0 && SOLID[id]) return true;
      }
      return false;
    }
    syncMesh(b, t) {
      const bob = b.inWater ? Math.sin(t * 2.1 + b.x * 0.3) * 0.03 : 0;
      b.mesh.position.set(b.x, b.y + bob, b.z);
      b.mesh.rotation.set(Math.sin(t * 1.7 + b.z) * (b.inWater ? 0.02 : 0) + b.rock * 0.18 * Math.sin(t * 30), b.yaw, 0, 'YXZ');
    }

    /** Runs the boats. When the player rides one, the player is carried in its seat and `inp` steers it. */
    update(dt, t, player, inp) {
      for (const b of this.list) {
        if (b.realm !== this.realm) continue;
        if (!this.world.isAreaReady || this.world.isAreaReady(b.x, b.z)) {
          const rider = b === this.riding;
          const dyaw = this.stepBoat(b, dt, rider ? inp : null);
          if (rider && player) {
            player.prev.copy(player.pos);
            player.pos.set(b.x, b.y + SEAT, b.z);
            player.vel.set(b.vx, 0, b.vz);
            player.yaw += dyaw;
            player.onGround = false; player.fallStart = null;
          }
        }
        this.syncMesh(b, t);
      }
    }
    mount(b, player) {
      this.riding = b;
      b.speed = 0;
      player.flying = false; player.sneaking = false; player.height = 1.8; player.eye = 1.12;   // sitting down
      player.inWater = false; player.headUnder = false; player.submerged = 0; player.air = player.maxAir; player.drownTimer = 0;
      player.prev.set(b.x, b.y + SEAT, b.z); player.pos.copy(player.prev); player.vel.set(0, 0, 0);
      player.yaw = b.yaw;
    }
    /** Steps out beside the boat, onto dry land if there is some, else on top of it. */
    dismount(player) {
      const b = this.riding;
      if (!b) return;
      this.riding = null;
      player.eye = 1.62; player.height = 1.8;
      const W = this.world, solid = (x, y, z) => { const id = W.getBlock(Math.floor(x), Math.floor(y), Math.floor(z)); return id > 0 && SOLID[id]; };
      const sides = [[1.4, 0], [-1.4, 0], [0, 1.4], [0, -1.4]].map(([dx, dz]) => {
        const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
        return [b.x + dx * c + dz * s, b.z - dx * s + dz * c];
      });
      for (const [x, z] of sides) for (const dy of [0, 1, -1]) {
        const y = Math.floor(b.y + 0.3) + dy;
        if (solid(x, y - 1, z) && !solid(x, y, z) && !solid(x, y + 1, z)) { player.spawnAt(x, y + 0.01, z); return; }
      }
      player.spawnAt(b.x, b.y + 0.7, b.z);
    }

    serialize() { return this.list.map((b) => [b.realm, +b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2), +b.yaw.toFixed(3)]); }
    deserialize(list) {
      this.clear();
      if (!Array.isArray(list)) return;
      for (const e of list.slice(0, 200)) if (Array.isArray(e) && typeof e[0] === 'string' && [1, 2, 3, 4].every((i) => isFinite(e[i]))) {
        const b = this.spawn(e[1], e[2], e[3], e[4], e[0]);
        b.mesh.visible = b.realm === this.realm;
      }
    }
  }

  OM.Boats = Boats;
  OM.Boats.SEAT = SEAT;
})();
