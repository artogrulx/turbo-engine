/* Open Meadow — engine/terrain.js
 * Deterministic world generator: rolling meadows, hills with ridges, river
 * valleys, lakes, beaches, forests, voxel trees with branches, bushes,
 * boulders, ore veins (coal, iron, gold, jade, diamond), hillside springs, procedural plant scattering, pumpkin and
 * melon patches, villages (houses, farms, a well), winding caves with open mouths in the hillsides, buried dungeons,
 * sealed vaults and lava lakes.
 * A chunk can be regenerated at any time and comes out identical; player
 * edits are re-applied on top by world.js. */
(function () {
  'use strict';
  const OM = window.OM;
  const N = OM.Noise, B = OM.B, P = OM.P;
  const { CY, SEA } = OM.CONST;
  const fbm = N.fbm2, smooth = N.smoothstep;

  const WATER_SOURCE = 16 | 8;
  const FORCE = 256; // stamp flag: may replace terrain (used by boulders)
  const WATER_MARK = 512; // stamp flag: an empty cell holding a water source (village wells and farm channels)
  const DUNGEON_CELL = 72, DUNGEON_CHANCE = 0.45;   // buried treasure rooms
  const TREE_CELL = 5, BUSH_CELL = 7, ROCK_CELL = 11, SPRING_CELL = 48;
  const VILLAGE_CELL = 128, VILLAGE_CHANCE = 0.8;    // a village candidate per 128x128 blocks (kept only on flat, dry land)
  const CAVE_CELL = 64, CAVE_REACH = 2;      // cave tunnels start in 64x64 cells and wander up to two cells away
  const CAVE_LAVA_Y = 6;                     // tunnel floors this deep fill with lava
  const VAULT_CELL = 512;                    // one sealed vault (the way to the Void Isle) per 512x512 blocks
  const LAVA_CELL = 52, LAVA_CHANCE = 0.4;   // one candidate lava lake per 52x52 blocks, 40% of which are kept
  const isLeaves = (id) => id === B.OAK_LEAVES || id === B.BIRCH_LEAVES || id === B.SPRUCE_LEAVES;

  const PALETTES = [
    [P.POPPY, P.POPPY, P.DAISY],
    [P.DANDELION, P.BUTTERCUP, P.DAISY],
    [P.CORNFLOWER, P.DAISY, P.POPPY],
    [P.ALLIUM, P.LAVENDER, P.DAISY],
    [P.TULIP_ORANGE, P.TULIP_PINK, P.DAISY],
    [P.LAVENDER, P.LAVENDER, P.CORNFLOWER],
    [P.BUTTERCUP, P.CORNFLOWER, P.DANDELION],
    [P.DAISY, P.DAISY, P.POPPY, P.CORNFLOWER]
  ];
  const MEADOW_FLOWERS = [P.POPPY, P.DANDELION, P.CORNFLOWER, P.DAISY, P.ALLIUM, P.TULIP_ORANGE, P.TULIP_PINK, P.LAVENDER, P.BUTTERCUP];

  // ---------------------------------------------------------------------------
  // Tree / structure builders. Output: flat array [x, y, z, id, ...]
  // ---------------------------------------------------------------------------
  function leafBlob(out, cx, cy, cz, rx, ry, rz, id, rng, holes) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++)
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          const dx = (x - cx) / rx, dy = (y - cy) / ry, dz = (z - cz) / rz;
          const d = dx * dx + dy * dy + dz * dz;
          if (d <= 1 && !(d > 0.55 && rng() < holes)) out.push(x, y, z, id);
        }
  }
  function oak(x, y, z, rng, out) {
    const th = 4 + Math.floor(rng() * 3), top = y + th;
    leafBlob(out, x, top - 0.5, z, 2.6, 2.1, 2.6, B.OAK_LEAVES, rng, 0.35);
    leafBlob(out, x, top + 1.2, z, 1.6, 1.0, 1.6, B.OAK_LEAVES, rng, 0.3);
    const nb = 1 + Math.floor(rng() * 2);
    for (let b = 0; b < nb; b++) {
      const a = rng() * Math.PI * 2, dx = Math.round(Math.cos(a)), dz = Math.round(Math.sin(a));
      if (!dx && !dz) continue;
      const by = top - 2 + Math.floor(rng() * 2);
      out.push(x + dx, by, z + dz, B.OAK_LOG, x + dx * 2, by + 1, z + dz * 2, B.OAK_LOG);
      leafBlob(out, x + dx * 2, by + 1.6, z + dz * 2, 1.7, 1.3, 1.7, B.OAK_LEAVES, rng, 0.3);
    }
    for (let i = 0; i < th; i++) out.push(x, y + i, z, B.OAK_LOG);
  }
  function birch(x, y, z, rng, out) {
    const th = 6 + Math.floor(rng() * 3), top = y + th;
    leafBlob(out, x, top - 1.5, z, 2.1, 2.6, 2.1, B.BIRCH_LEAVES, rng, 0.3);
    leafBlob(out, x, top + 0.5, z, 1.2, 1.0, 1.2, B.BIRCH_LEAVES, rng, 0.2);
    if (rng() < 0.6) { const s = rng() < 0.5 ? 1 : -1; out.push(x + s, y + th - 3, z, B.BIRCH_LOG); }
    for (let i = 0; i < th; i++) out.push(x, y + i, z, B.BIRCH_LOG);
  }
  function bigOak(x, y, z, rng, out) {
    const th = 7 + Math.floor(rng() * 4), top = y + th;
    leafBlob(out, x, top, z, 3.3, 2.4, 3.3, B.OAK_LEAVES, rng, 0.4);
    const nb = 3 + Math.floor(rng() * 3);
    for (let b = 0; b < nb; b++) {
      const a = (b / nb) * Math.PI * 2 + rng() * 0.8;
      const by = y + Math.floor(th * (0.45 + rng() * 0.35));
      const len = 3 + Math.floor(rng() * 2);
      let px = x, pz = z, py = by;
      for (let s = 1; s <= len; s++) {
        px = Math.round(x + Math.cos(a) * s); pz = Math.round(z + Math.sin(a) * s); py = by + Math.floor(s * 0.6);
        out.push(px, py, pz, B.OAK_LOG);
      }
      leafBlob(out, px, py + 1, pz, 2.4, 1.6, 2.4, B.OAK_LEAVES, rng, 0.35);
    }
    for (let i = 0; i < th; i++) out.push(x, y + i, z, B.OAK_LOG);
    const roots = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dz] of roots) if (rng() < 0.6) out.push(x + dx, y, z + dz, B.OAK_LOG);
  }
  function spruce(x, y, z, rng, out) {
    const th = 8 + Math.floor(rng() * 4), top = y + th;
    out.push(x, top, z, B.SPRUCE_LEAVES, x, top + 1, z, B.SPRUCE_LEAVES);
    for (let yy = top - 1; yy >= y + 2; yy--) {
      const layer = top - yy;
      const r = layer % 2 === 0 ? Math.min(3, 1 + Math.floor(layer / 3)) : Math.max(1, Math.min(3, Math.floor(layer / 3)));
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if ((dx === 0 && dz === 0) || dx * dx + dz * dz > r * r + 0.5 || rng() < 0.08) continue;
        out.push(x + dx, yy, z + dz, B.SPRUCE_LEAVES);
      }
    }
    for (let i = 0; i < th; i++) out.push(x, y + i, z, B.SPRUCE_LOG);
  }
  function bush(x, y, z, rng, out, leaves) {
    out.push(x, y, z, leaves);
    leafBlob(out, x, y + 0.2, z, 1.4, 0.9, 1.4, leaves, rng, 0.45);
    if (rng() < 0.5) out.push(x, y + 1, z, leaves);
  }
  function boulder(x, h, z, rng, out, big) {
    const mats = [B.STONE, B.COBBLE, B.MOSSY_COBBLE, B.STONE];
    const pick = () => mats[Math.floor(rng() * mats.length)];
    out.push(x, h, z, pick() | FORCE, x, h + 1, z, pick());
    const n = big ? 7 : 3;
    for (let i = 0; i < n; i++) {
      const dx = Math.floor(rng() * 3) - 1, dz = Math.floor(rng() * 3) - 1, dy = rng() < 0.4 ? 1 : 0;
      out.push(x + dx, h + dy, z + dz, pick() | (dy === 0 ? FORCE : 0));
    }
    if (big) out.push(x, h + 2, z, pick());
  }

  // ---------------------------------------------------------------------------
  class TerrainGen {
    constructor(seed) {
      this.seed = seed | 0;
      const S = N.Simplex, s = this.seed;
      this.nWarp = new S(s ^ 0x6006); this.nCont = new S(s ^ 0x1001); this.nHill = new S(s ^ 0x2002);
      this.nMask = new S(s ^ 0x3003); this.nRoll = new S(s ^ 0x4004); this.nRiver = new S(s ^ 0x5005);
      this.nForest = new S(s ^ 0x7007); this.nFlower = new S(s ^ 0x8008); this.nDetail = new S(s ^ 0x9009);
      this.nLake = new S(s ^ 0xa00a); this.nSoil = new S(s ^ 0xb00b); this.nTint = new S(s ^ 0xc00c);
      this.nPalette = new S(s ^ 0xd00d);
      this.col = { h: 0, river: 0, forest: 0, hill: 0 };
      this.cache = new Map();
      this.lavaCache = new Map();
      this.vaultCache = new Map();
      this.villageCache = new Map();
      this.dungeonCache = new Map();
      this.caveCache = new Map();
      this.hm = new Int16Array(18 * 18);
      this.riv = new Float32Array(18 * 18);
      this.fr = new Float32Array(18 * 18);
      this.hl = new Float32Array(18 * 18);
    }

    riverValue(x, z) {
      const wx = x + this.nWarp.noise2D(x * 0.0042, z * 0.0042) * 26;
      const wz = z + this.nWarp.noise2D(z * 0.0042 + 31.7, x * 0.0042 - 17.3) * 26;
      return fbm(this.nRiver, wx / 620, wz / 620, 3);
    }

    /** Continuous column description. Returns a shared object: copy what you need. */
    sample(x, z) {
      const c = this.col;
      const wx = x + this.nWarp.noise2D(x * 0.0042, z * 0.0042) * 26;
      const wz = z + this.nWarp.noise2D(z * 0.0042 + 31.7, x * 0.0042 - 17.3) * 26;
      const cont = fbm(this.nCont, wx / 900, wz / 900, 3);
      let h = SEA + 7 + cont * 8;
      const hill = smooth(-0.08, 0.5, fbm(this.nMask, wx / 420, wz / 420, 2));
      const hn = fbm(this.nHill, wx / 140, wz / 140, 4) * 0.5 + 0.5;
      const ridge = 1 - Math.abs(this.nHill.noise2D(wx / 310 + 100, wz / 310 - 100));
      h += (Math.pow(hn, 1.55) * 36 + ridge * ridge * ridge * 12) * hill;
      h += fbm(this.nRoll, wx / 52, wz / 52, 3) * (2.0 + hill * 2.6);
      h += this.nDetail.noise2D(x / 13, z / 13) * 0.55;
      const lk = fbm(this.nLake, x / 230, z / 230, 2);
      if (lk > 0.38) h -= (lk - 0.38) * 48 * (1 - hill * 0.5);
      let river = 0;
      const rv = Math.abs(fbm(this.nRiver, wx / 620, wz / 620, 3));
      const RW = 0.06;
      if (rv < RW) {
        const t = rv / RW;
        if (t < 0.36) {
          const q = t / 0.36;
          h = Math.min(h, SEA - 3.2 + q * q * 3.7);
        } else {
          const floor = SEA + 0.5 + (t - 0.36) * 7;
          const lo = Math.min(h, floor);
          h = lo + (h - lo) * smooth(0.36, 1, t);
        }
        river = 1 - t;
      }
      c.h = h; c.river = river; c.hill = hill;
      c.forest = river > 0.45 ? 0 : smooth(0.1, 0.36, fbm(this.nForest, x / 250, z / 250, 3));
      return c;
    }
    heightAt(x, z) { return Math.max(2, Math.min(CY - 24, Math.floor(this.sample(x, z).h))); }

    /** Subtle grass colour variation (multipliers around 1.0). */
    tintAt(x, z, out) {
      const n = this.nTint.noise2D(x / 160, z / 160), m = this.nTint.noise2D(x / 37 + 50, z / 37);
      const dry = N.clamp(n * 0.6 + m * 0.25, -1, 1);
      out[0] = 1 + dry * 0.09; out[1] = 1 + m * 0.035; out[2] = 1 - dry * 0.12;
      return out;
    }

    riverFlow(x, z, out) {
      const e = 2;
      const gx = this.riverValue(x + e, z) - this.riverValue(x - e, z);
      const gz = this.riverValue(x, z + e) - this.riverValue(x, z - e);
      let fx = -gz, fz = gx;
      const len = Math.hypot(fx, fz) || 1;
      fx /= len; fz /= len;
      if (fx * 0.83 + fz * 0.55 < 0) { fx = -fx; fz = -fz; }
      out[0] = fx; out[1] = fz;
      return out;
    }

    biomeAt(x, z) {
      const c = this.sample(x, z);
      if (c.h < SEA) return c.river > 0.3 ? 'River' : 'Lake';
      if (c.river > 0.5) return 'Riverbank';
      if (c.forest > 0.5) return 'Forest';
      if (c.hill > 0.55) return 'Highlands';
      return fbm(this.nFlower, x / 30, z / 30, 2) > 0.2 ? 'Flower Meadow' : 'Open Meadow';
    }

    ore(x, y, z) {
      const s = this.seed;
      if (y < 14) {                                         // buried lava pockets: only found by digging down
        const cx = x >> 3, cy = y >> 3, cz = z >> 3;
        if (N.hash3(cx, cy, cz, s + 307) < 0.09) {
          const px = cx * 8 + 2 + N.hash3(cx, cy, cz, s + 308) * 4, py = cy * 8 + 2 + N.hash3(cx, cy, cz, s + 309) * 4, pz = cz * 8 + 2 + N.hash3(cx, cy, cz, s + 310) * 4;
          const dx = x + 0.5 - px, dy = y + 0.5 - py, dz = z + 0.5 - pz;
          if (dx * dx + dy * dy * 1.6 + dz * dz < 4.2) return B.LAVA;
        }
      }
      if (y < 64 && N.hash3(x >> 1, y >> 1, z >> 1, s + 301) < 0.018 && N.hash3(x, y, z, s + 302) < 0.65) return B.COAL_ORE;
      if (y < 22 && N.hash3(x >> 1, y >> 1, z >> 1, s + 305) < 0.0045 && N.hash3(x, y, z, s + 306) < 0.6) return B.DIAMOND_ORE;   // rare, deep
      if (y < 32 && N.hash3(x >> 1, y >> 1, z >> 1, s + 311) < 0.0055 && N.hash3(x, y, z, s + 312) < 0.6) return B.GOLD_ORE;      // deeper than iron
      if (y > 52 && N.hash3(x, y, z, s + 313) < 0.0016) return B.JADE_ORE;                                                          // single crystals in the hills
      if (y < 44 && N.hash3(x >> 1, y >> 1, z >> 1, s + 303) < 0.009 && N.hash3(x, y, z, s + 304) < 0.6) return B.IRON_ORE;
      return B.STONE;
    }

    /** Surface lava lakes: at most one candidate per LAVA_CELL square, kept only on flat dry land well above the sea. */
    lavaPool(gx, gz) {
      const key = (gx + 2000000) * 4000003 + gz + 2000000;
      const known = this.lavaCache.get(key);
      if (known !== undefined) return known;
      if (this.lavaCache.size > 3000) this.lavaCache.clear();
      let res = null;
      const s = this.seed;
      if (N.hash2(gx, gz, s + 701) < LAVA_CHANCE) {
        const x = gx * LAVA_CELL + 9 + Math.floor(N.hash2(gx, gz, s + 702) * (LAVA_CELL - 18));
        const z = gz * LAVA_CELL + 9 + Math.floor(N.hash2(gx, gz, s + 703) * (LAVA_CELL - 18));
        const r = 3.3 + N.hash2(gx, gz, s + 704) * 2.5;
        const c = this.sample(x, z), h = Math.floor(c.h);
        let ok = h > SEA + 3 && h < 84 && c.river < 0.25;
        for (let a = 0; ok && a < 8; a++) {
          const ang = (a * Math.PI) / 4;
          if (Math.abs(Math.floor(this.sample(x + Math.cos(ang) * (r + 2), z + Math.sin(ang) * (r + 2)).h) - h) > 1) ok = false;
        }
        if (ok) {
          const out = [], R = Math.ceil(r);
          for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
            const d2 = dx * dx + dz * dz;
            if (d2 > r * r) continue;
            const wx = x + dx, wz = z + dz, g = Math.floor(this.sample(wx, wz).h), depth = d2 < r * r * 0.3 ? 3 : 2;
            for (let y = h - depth + 1; y <= h; y++) out.push(wx, y, wz, B.LAVA | FORCE);   // the surface is flush with the ground at the centre
            for (let y = h + 1; y <= Math.max(g, h) + 14; y++) out.push(wx, y, wz, FORCE);   // clears ledges, trunks and canopies above it
          }
          res = { x, z, h, r, blocks: out };
        }
      }
      this.lavaCache.set(key, res);
      return res;
    }
    /** A village: a lantern plaza ringed by 4-7 plank-and-log houses with glass windows, gravel paths and the odd crafting table or
     *  furnace indoors. Only on flat, dry land (the whole site is levelled to the plaza). Returns null when the cell has none. */
    village(gx, gz) {
      const key = (gx + 5000) * 10007 + gz + 5000;
      if (this.villageCache.has(key)) return this.villageCache.get(key);
      if (this.villageCache.size > 400) this.villageCache.clear();
      const s = this.seed;
      let res = null;
      if (N.hash2(gx, gz, s + 951) < VILLAGE_CHANCE) {
        const cx = gx * VILLAGE_CELL + 40 + Math.floor(N.hash2(gx, gz, s + 952) * (VILLAGE_CELL - 80));
        const cz = gz * VILLAGE_CELL + 40 + Math.floor(N.hash2(gx, gz, s + 953) * (VILLAGE_CELL - 80));
        const c = this.sample(cx, cz), h = Math.floor(c.h);
        let ok = h > SEA + 3 && h < 80 && c.river < 0.2 && Math.hypot(cx, cz) > 50;
        for (let a = 0; ok && a < 16; a++) {
          const ang = (a * Math.PI) / 8, rad = a % 2 ? 24 : 15, q = this.sample(cx + Math.cos(ang) * rad, cz + Math.sin(ang) * rad);
          if (Math.abs(Math.floor(q.h) - h) > 3 || q.river > 0.25 || q.h <= SEA + 2) ok = false;
        }
        if (ok && this.lavaNear(cx, cz, 34)) ok = false;
        if (ok) {
          const out = [], put = (x, y, z, id) => out.push(x, y, z, id | FORCE);
          const rng = N.mulberry32(N.hashInt(gx, 17, gz, s + 954));
          const plants = [], water = (x, y, z) => out.push(x, y, z, WATER_MARK | FORCE);
          // the plaza, with a roofed well in the middle and glowlamp posts round its edge
          for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) {
            if (dx * dx + dz * dz > 18) continue;
            for (let y = h + 1; y <= h + 8; y++) put(cx + dx, y, cz + dz, 0);
            put(cx + dx, h, cz + dz, (dx + dz) % 2 === 0 ? B.COBBLE : B.GRAVEL);
          }
          for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
            if (dx || dz) { for (let y = h - 4; y <= h + 1; y++) put(cx + dx, y, cz + dz, B.COBBLE); }   // the shaft is lined all the way down
            else { for (let y = h - 3; y <= h; y++) water(cx, y, cz); put(cx, h - 4, cz, B.COBBLE); }
            if (dx && dz) { put(cx + dx, h + 2, cz + dz, B.OAK_LOG); put(cx + dx, h + 3, cz + dz, B.OAK_LOG); }
            put(cx + dx, h + 4, cz + dz, B.PLANKS);
          }
          for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4]]) { put(cx + dx, h + 1, cz + dz, B.COBBLE); put(cx + dx, h + 2, cz + dz, B.OAK_LOG); put(cx + dx, h + 3, cz + dz, B.GLOWLAMP); }
          const n = 4 + Math.floor(rng() * 4), houses = [];
          const level = (x0, z0, hw, hd) => {                                                            // level a site and clear the air above it
            for (let dz = -hd - 1; dz <= hd + 1; dz++) for (let dx = -hw - 1; dx <= hw + 1; dx++) {
              const x = x0 + dx, z = z0 + dz, g = Math.floor(this.sample(x, z).h);
              for (let y = Math.min(g, h) - 1; y < h; y++) put(x, y, z, B.COBBLE);
              for (let y = h + 1; y <= Math.max(g, h) + 9; y++) put(x, y, z, 0);
            }
          };
          for (let i = 0; i < n; i++) {
            const ang = (i / n) * Math.PI * 2 + rng() * 0.5, rad = 13 + rng() * 6;
            const w = 5 + 2 * Math.floor(rng() * 2), d = 5 + 2 * Math.floor(rng() * 2);
            const hx = Math.round(cx + Math.cos(ang) * rad), hz = Math.round(cz + Math.sin(ang) * rad), hw = (w - 1) / 2, hd = (d - 1) / 2;
            if (houses.some((o) => Math.abs(o.x - hx) < 10 && Math.abs(o.z - hz) < 10)) continue;
            houses.push({ x: hx, z: hz, hw, hd, ang });
            const toX = Math.abs(cx - hx) > Math.abs(cz - hz), sx = Math.sign(cx - hx) || 1, sz = Math.sign(cz - hz) || 1;
            const door = toX ? [hx + sx * hw, hz] : [hx, hz + sz * hd];
            level(hx, hz, hw, hd);
            for (let dz = -hd; dz <= hd; dz++) for (let dx = -hw; dx <= hw; dx++) {
              const x = hx + dx, z = hz + dz, edge = Math.abs(dx) === hw || Math.abs(dz) === hd, corner = Math.abs(dx) === hw && Math.abs(dz) === hd;
              put(x, h, z, B.PLANKS);
              for (let y = h + 1; y <= h + 3; y++) {
                if (!edge) continue;
                if (corner) put(x, y, z, B.OAK_LOG);
                else if (x === door[0] && z === door[1] && y <= h + 2) put(x, y, z, B.DOOR);              // a two-block door
                else if (y === h + 2 && ((Math.abs(dx) === 0 && Math.abs(dz) === hd) || (Math.abs(dz) === 0 && Math.abs(dx) === hw))) put(x, y, z, B.GLASS);
                else put(x, y, z, B.PLANKS);
              }
            }
            for (let k = 0; k < 3; k++) {                                                                // stepped roof
              const rw = hw + 1 - k, rd = hd + 1 - k;
              if (rw < 0 || rd < 0) break;
              for (let dz = -rd; dz <= rd; dz++) for (let dx = -rw; dx <= rw; dx++) put(hx + dx, h + 4 + k, hz + dz, k === 0 && (Math.abs(dx) === rw || Math.abs(dz) === rd) ? B.OAK_LOG : B.PLANKS);
            }
            put(hx, h + 3, hz, B.GLOWLAMP);                                                              // a lamp under the roof
            // a torch on the wall above the door, outside (it hangs on the wall: the wall is on the house's side)
            if (toX) put(door[0] + sx, h + 3, door[1], sx > 0 ? B.TORCH_WALL_NX : B.TORCH_WALL_PX);
            else put(door[0], h + 3, door[1] + sz, sz > 0 ? B.TORCH_WALL_NZ : B.TORCH_WALL_PZ);
            // furniture in the corners away from the door: a bed, then a crafting table, furnace or chest
            const corners = [[-hw + 1, -hd + 1], [hw - 1, -hd + 1], [-hw + 1, hd - 1], [hw - 1, hd - 1]].filter(([dx, dz]) => Math.abs(hx + dx - door[0]) + Math.abs(hz + dz - door[1]) > 2);
            const kit = [B.BED, rng() < 0.6 ? B.CRAFTING_TABLE : B.BOOKSHELF, rng() < 0.45 ? B.CHEST : B.FURNACE];
            corners.slice(0, 3).forEach(([dx, dz], k) => put(hx + dx, h + 1, hz + dz, kit[k]));
            // a gravel path from the doorway to the plaza
            let px = door[0] + (toX ? sx : 0), pz = door[1] + (toX ? 0 : sz);
            for (let step = 0; step < 24 && Math.hypot(px - cx, pz - cz) > 4.5; step++) {
              const g = Math.floor(this.sample(px, pz).h);
              if (Math.abs(g - h) <= 1) put(px, g, pz, B.GRAVEL);
              if (Math.abs(cx - px) > Math.abs(cz - pz)) px += Math.sign(cx - px); else pz += Math.sign(cz - pz);
            }
          }
          // farms in the gaps between houses: tilled rows of grain either side of a water channel, framed with logs
          const sorted = houses.slice().sort((a, b) => a.ang - b.ang), farms = [];
          for (let i = 0; i < sorted.length && farms.length < 3; i++) {
            const a = sorted[i].ang, b = i + 1 < sorted.length ? sorted[i + 1].ang : sorted[0].ang + Math.PI * 2, mid = (a + b) / 2;
            const fx = Math.round(cx + Math.cos(mid) * 16), fz = Math.round(cz + Math.sin(mid) * 16);
            if (houses.some((o) => Math.abs(o.x - fx) < o.hw + 6 && Math.abs(o.z - fz) < o.hd + 5)) continue;
            if (Math.abs(Math.floor(this.sample(fx, fz).h) - h) > 2) continue;
            farms.push({ x: fx, z: fz });
            level(fx, fz, 4, 3);
            for (let dz = -3; dz <= 3; dz++) for (let dx = -4; dx <= 4; dx++) {
              const x = fx + dx, z = fz + dz, rim = Math.abs(dx) === 4 || Math.abs(dz) === 3;
              if (rim) { put(x, h, z, B.OAK_LOG); continue; }
              if (dz === 0) { water(x, h, z); put(x, h - 1, z, B.DIRT); continue; }
              put(x, h, z, B.FARMLAND);
              const stage = Math.floor(rng() * 4);
              plants.push(x, h + 1, z, (P.GRAIN_0 + stage) | ((Math.floor(rng() * 255)) << 8));
            }
            put(fx + 5, h + 1, fz, B.HAY_BALE); put(fx + 5, h + 1, fz + 1, B.HAY_BALE); put(fx + 5, h + 2, fz, B.HAY_BALE);
            if (rng() < 0.6) put(fx - 5, h + 1, fz - 1, B.PUMPKIN);
          }
          res = { x: cx, z: cz, h, r: 28, blocks: out, houses, plants, farms };
        }
      }
      this.villageCache.set(key, res);
      return res;
    }
    villageNear(x, z, range) {
      for (let gz = Math.floor((z - range - 30) / VILLAGE_CELL); gz <= Math.floor((z + range + 30) / VILLAGE_CELL); gz++)
        for (let gx = Math.floor((x - range - 30) / VILLAGE_CELL); gx <= Math.floor((x + range + 30) / VILLAGE_CELL); gx++) {
          const v = this.village(gx, gz);
          if (v && Math.hypot(v.x - x, v.z - z) < range + v.r) return v;
        }
      return null;
    }

    /** The cave tunnels that start in one CAVE_CELL square: "worms" of overlapping spheres that wind through the stone,
     *  widen into the odd chamber, and (about a third of them) open onto the surface as a sloping cave mouth.
     *  Returns a list of { spheres: [x, y, z, r, ...], box: [x0, y0, z0, x1, y1, z1], mouth: [x, z] | null }. */
    caveWorms(gx, gz) {
      const key = (gx + 50000) * 100003 + gz + 50000;
      const known = this.caveCache.get(key);
      if (known) return known;
      if (this.caveCache.size > 900) this.caveCache.clear();
      const s = this.seed, rng = N.mulberry32(N.hashInt(gx, 31, gz, s + 1201));
      const worms = [], n = rng() < 0.2 ? 0 : 1 + Math.floor(rng() * 2.4);
      for (let w = 0; w < n; w++) {
        let x = gx * CAVE_CELL + rng() * CAVE_CELL, z = gz * CAVE_CELL + rng() * CAVE_CELL, y;
        let mouth = rng() < 0.25;
        const top = this.heightAt(Math.floor(x), Math.floor(z));
        if (mouth && (top <= SEA + 3 || Math.hypot(x, z) < 40 || this.villageNear(x, z, 30))) mouth = false;
        y = mouth ? top + 1 : 12 + rng() * 38;
        let yaw = rng() * Math.PI * 2, pitch = mouth ? -0.85 - rng() * 0.2 : (rng() - 0.5) * 0.5;
        const len = 70 + Math.floor(rng() * 60), r0 = 1.35 + rng() * 1.25, phase = rng() * 6;
        const sp = [];
        let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
        const add = (px, py, pz, r) => {
          sp.push(px, py, pz, r);
          x0 = Math.min(x0, px - r); y0 = Math.min(y0, py - r); z0 = Math.min(z0, pz - r);
          x1 = Math.max(x1, px + r); y1 = Math.max(y1, py + r); z1 = Math.max(z1, pz + r);
        };
        for (let i = 0; i < len; i++) {
          let r = r0 * (0.8 + 0.35 * Math.sin(i * 0.13 + phase));
          if (mouth && i < 8) r = Math.max(1.5, Math.min(r, 2.0));
          add(x, y, z, r);
          if (i > 12 && rng() < 0.014) add(x + (rng() - 0.5) * 3, y + 1, z + (rng() - 0.5) * 3, 3.6 + rng() * 2.4);   // a chamber
          const cp = Math.cos(pitch);
          x += Math.cos(yaw) * cp; z += Math.sin(yaw) * cp; y += Math.sin(pitch);
          yaw += (rng() - 0.5) * 0.4;
          pitch = mouth && i < 8 ? pitch : pitch * 0.9 + (rng() - 0.5) * 0.22;
          if (y < 8) pitch = Math.abs(pitch) * 0.5 + 0.05;
          if (y > 58 && !(mouth && i < 8)) pitch = -Math.abs(pitch) - 0.05;
        }
        worms.push({ spheres: sp, box: [x0, y0, z0, x1, y1, z1], mouth: mouth ? [Math.floor(sp[0]), Math.floor(sp[2])] : null });
      }
      this.caveCache.set(key, worms);
      return worms;
    }
    /** True when a cave mouth opens within r blocks of (x, z) (keeps the spawn point on solid ground). */
    caveMouthNear(x, z, r) {
      const R = Math.ceil((r + 4) / CAVE_CELL);
      const gx0 = Math.floor(x / CAVE_CELL), gz0 = Math.floor(z / CAVE_CELL);
      for (let gz = gz0 - R; gz <= gz0 + R; gz++) for (let gx = gx0 - R; gx <= gx0 + R; gx++)
        for (const w of this.caveWorms(gx, gz)) {
          if (!w.mouth) continue;
          const sp = w.spheres;
          for (let i = 0; i < Math.min(sp.length, 64); i += 4) if (Math.hypot(sp[i] - x, sp[i + 2] - z) < r + sp[i + 3]) return true;
        }
      return false;
    }
    /** Hollows the caves out of a freshly filled chunk. Never opens a cave next to sea, lake or river water (a tunnel
     *  keeps at least two blocks of rock between itself and any water above or beside it), never touches bedrock,
     *  and the deepest tunnel floors fill with lava. */
    carveCaves(ch) {
      const hm = this.hm, blocks = ch.blocks, X0 = ch.x0, Z0 = ch.z0;
      const gx0 = Math.floor(X0 / CAVE_CELL) - CAVE_REACH, gx1 = Math.floor((X0 + 15) / CAVE_CELL) + CAVE_REACH;
      const gz0 = Math.floor(Z0 / CAVE_CELL) - CAVE_REACH, gz1 = Math.floor((Z0 + 15) / CAVE_CELL) + CAVE_REACH;
      const safe = (k, y) => {                                   // no water within reach of this cell
        for (const n of [k, k + 1, k - 1, k + 18, k - 18]) if (hm[n] < SEA && y >= hm[n] - 2) return false;
        return true;
      };
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++)
        for (const w of this.caveWorms(gx, gz)) {
          const b = w.box;
          if (b[3] < X0 || b[0] > X0 + 16 || b[5] < Z0 || b[2] > Z0 + 16) continue;
          const sp = w.spheres;
          for (let i = 0; i < sp.length; i += 4) {
            const cx = sp[i], cy = sp[i + 1], cz = sp[i + 2], r = sp[i + 3], r2 = r * r;
            const roof = w.mouth && i < 40 ? 0 : 4;              // only a cave's mouth breaks the surface; the rest keeps 4 blocks of rock overhead
            if (cx + r < X0 || cx - r > X0 + 16 || cz + r < Z0 || cz - r > Z0 + 16) continue;
            const lx0 = Math.max(0, Math.floor(cx - r) - X0), lx1 = Math.min(15, Math.ceil(cx + r) - X0);
            const lz0 = Math.max(0, Math.floor(cz - r) - Z0), lz1 = Math.min(15, Math.ceil(cz + r) - Z0);
            const y0 = Math.max(2, Math.floor(cy - r * 0.8)), y1 = Math.min(CY - 2, Math.ceil(cy + r * 0.8));
            for (let lz = lz0; lz <= lz1; lz++) for (let lx = lx0; lx <= lx1; lx++) {
              const dx = X0 + lx + 0.5 - cx, dz = Z0 + lz + 0.5 - cz, k = (lx + 1) + (lz + 1) * 18, h = hm[k];
              for (let y = y0; y <= Math.min(y1, h - roof); y++) {
                const dy = (y + 0.5 - cy) * 1.25;                // slightly flattened: tunnels are wider than tall
                if (dx * dx + dy * dy + dz * dz > r2) continue;
                const idx = lx + lz * 16 + y * 256, cur = blocks[idx];
                if (!cur || cur === B.BEDROCK || cur === B.LAVA || !safe(k, y)) continue;
                blocks[idx] = y <= CAVE_LAVA_Y ? B.LAVA : 0;
              }
            }
          }
        }
    }

    /** A buried dungeon: a mossy cobblestone room with one or two treasure chests, somewhere under the hills. */
    dungeon(gx, gz) {
      const key = (gx + 5000) * 10007 + gz + 5000;
      if (this.dungeonCache.has(key)) return this.dungeonCache.get(key);
      if (this.dungeonCache.size > 600) this.dungeonCache.clear();
      const s = this.seed;
      let res = null;
      if (N.hash2(gx, gz, s + 961) < DUNGEON_CHANCE) {
        const x = gx * DUNGEON_CELL + 12 + Math.floor(N.hash2(gx, gz, s + 962) * (DUNGEON_CELL - 24));
        const z = gz * DUNGEON_CELL + 12 + Math.floor(N.hash2(gx, gz, s + 963) * (DUNGEON_CELL - 24));
        const top = this.heightAt(x, z), y = 10 + Math.floor(N.hash2(gx, gz, s + 964) * 18);
        if (y + 9 < top) {
          const out = [], put = (px, py, pz, id) => out.push(px, py, pz, id | FORCE);
          for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) for (let dy = 0; dy <= 5; dy++) {
            const wall = Math.abs(dx) === 4 || Math.abs(dz) === 4 || dy === 0 || dy === 5;
            put(x + dx, y + dy, z + dz, wall ? (N.hash3(x + dx, y + dy, z + dz, s + 965) < 0.45 ? B.MOSSY_COBBLE : B.COBBLE) : 0);
          }
          put(x - 3, y + 1, z - 3, B.CHEST);
          if (N.hash2(gx, gz, s + 966) < 0.5) put(x + 3, y + 1, z + 3, B.CHEST);
          put(x, y + 4, z, B.GLOWLAMP);
          res = { x, y, z, blocks: out };
        }
      }
      this.dungeonCache.set(key, res);
      return res;
    }

    /** The vault of a VAULT_CELL square: a buried brick room with a ring of eight gate frames (some already sealed) around a bare floor. */
    vault(gx, gz) {
      const key = (gx + 5000) * 10007 + gz + 5000;
      const known = this.vaultCache.get(key);
      if (known) return known;
      const s = this.seed;
      let x = gx * VAULT_CELL + 70 + Math.floor(N.hash2(gx, gz, s + 901) * (VAULT_CELL - 140));
      const z = gz * VAULT_CELL + 70 + Math.floor(N.hash2(gx, gz, s + 902) * (VAULT_CELL - 140));
      if (Math.hypot(x, z) < 220) x += 300;               // never right beside the spawn
      const out = [], fy = 12;
      const put = (px, py, pz, id) => out.push(px, py, pz, id | FORCE);
      const brick = (px, py, pz) => put(px, py, pz, N.hash3(px, py, pz, s + 905) < 0.22 ? B.MOSSY_COBBLE : B.STONE_BRICKS);
      for (let dz = -8; dz <= 8; dz++) for (let dx = -8; dx <= 8; dx++) {
        const px = x + dx, pz = z + dz, edge = Math.abs(dx) === 8 || Math.abs(dz) === 8;
        brick(px, fy, pz); brick(px, fy + 8, pz);
        for (let y = fy + 1; y < fy + 8; y++) { if (edge) brick(px, y, pz); else put(px, y, pz, 0); }
      }
      for (const [dx, dz] of [[-7, -7], [7, -7], [-7, 7], [7, 7], [-4, -4], [4, -4], [-4, 4], [4, 4], [0, -7], [0, 7], [-7, 0], [7, 0]]) put(x + dx, fy + 7, z + dz, B.EMBERSTONE);   // lamps
      let sealed = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const eye = N.hash3(gx, gz, (dx + 1) * 3 + dz + 1, s + 903) < 0.25;
        if (eye) sealed++;
        put(x + dx, fy + 1, z + dz, eye ? B.GATE_EYE : B.GATE_FRAME);
      }
      if (sealed === 8) put(x, fy + 1, z, B.VOID_GATE);
      for (const [dx, dz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) for (let y = fy + 1; y < fy + 7; y++) brick(x + dx, y, z + dz);    // pillars
      const v = { x, z, y: fy + 1, blocks: out };
      this.vaultCache.set(key, v);
      return v;
    }
    /** The vault closest to (x, z) (the seeker eye follows this). */
    nearestVault(x, z) {
      let best = null, bd = 1e18;
      const gx0 = Math.floor(x / VAULT_CELL), gz0 = Math.floor(z / VAULT_CELL);
      for (let gz = gz0 - 2; gz <= gz0 + 2; gz++) for (let gx = gx0 - 2; gx <= gx0 + 2; gx++) {
        const v = this.vault(gx, gz), d = (v.x - x) * (v.x - x) + (v.z - z) * (v.z - z);
        if (d < bd) { bd = d; best = v; }
      }
      return best;
    }
    /** The nearest lava lake within `range` blocks of (x, z), or null (used to keep the spawn point safe). */
    lavaNear(x, z, range) {
      for (let gz = Math.floor((z - range) / LAVA_CELL); gz <= Math.floor((z + range) / LAVA_CELL); gz++)
        for (let gx = Math.floor((x - range) / LAVA_CELL); gx <= Math.floor((x + range) / LAVA_CELL); gx++) {
          const p = this.lavaPool(gx, gz);
          if (p && Math.hypot(p.x - x, p.z - z) < range + p.r) return p;
        }
      return null;
    }

    // ----- structures (cached because neighbouring chunks share them) -----
    structure(kind, gx, gz) {
      const key = (kind * 4000003 + gx + 2000000) * 4000003 + gz + 2000000;
      if (this.cache.has(key)) return this.cache.get(key);
      if (this.cache.size > 6000) this.cache.clear();
      let res = null;
      const s = this.seed;
      const cell = kind === 0 ? TREE_CELL : kind === 1 ? BUSH_CELL : ROCK_CELL;
      const r = N.hash2(gx, gz, s + 101 + kind * 17);
      const x = gx * cell + Math.floor(N.hash2(gx, gz, s + 102 + kind * 17) * cell);
      const z = gz * cell + Math.floor(N.hash2(gx, gz, s + 103 + kind * 17) * cell);
      const c = this.sample(x, z);
      const h = Math.floor(c.h), forest = c.forest, hill = c.hill, river = c.river;
      let density;
      const highland = hill > 0.55 && h > SEA + 22;
      if (kind === 0) density = highland ? Math.max(0.2, 0.03 + forest * 0.58) : 0.03 + forest * 0.58;
      else if (kind === 1) density = 0.06 + forest * 0.22;
      else density = 0.03 + hill * 0.24;
      if (r < density && h > SEA + 1 && river < 0.3 && h < 92) {
        const hx = Math.floor(this.sample(x + 1, z).h), hz = Math.floor(this.sample(x, z + 1).h);
        const hx2 = Math.floor(this.sample(x - 1, z).h), hz2 = Math.floor(this.sample(x, z - 1).h);
        const slope = Math.max(Math.abs(hx - h), Math.abs(hz - h), Math.abs(hx2 - h), Math.abs(hz2 - h));
        if (slope <= 1) {
          const rng = N.mulberry32(N.hashInt(gx, 7 + kind, gz, s + 104));
          const out = [];
          let type = kind;
          if (kind === 0) {
            const q = rng();
            if (highland) { if (q < 0.8) spruce(x, h + 1, z, rng, out); else birch(x, h + 1, z, rng, out); type = 'tree'; }
            else if (forest > 0.5) { if (q < 0.52) oak(x, h + 1, z, rng, out); else if (q < 0.88) birch(x, h + 1, z, rng, out); else bigOak(x, h + 1, z, rng, out); }
            else if (q < 0.58) oak(x, h + 1, z, rng, out); else if (q < 0.8) birch(x, h + 1, z, rng, out); else bigOak(x, h + 1, z, rng, out);
          } else if (kind === 1) {
            bush(x, h + 1, z, rng, out, rng() < 0.75 ? B.OAK_LEAVES : B.BIRCH_LEAVES);
          } else {
            boulder(x, h, z, rng, out, hill > 0.5 && rng() < 0.6);
          }
          res = { x, z, h, type, blocks: out };
        }
      }
      this.cache.set(key, res);
      return res;
    }

    stamp(ch, list) {
      const x0 = ch.x0, z0 = ch.z0, blocks = ch.blocks, water = ch.water;
      for (let i = 0; i < list.length; i += 4) {
        const lx = list[i] - x0, y = list[i + 1], lz = list[i + 2] - z0;
        if (lx < 0 || lx > 15 || lz < 0 || lz > 15 || y < 1 || y >= CY) continue;
        const idx = lx + lz * 16 + y * 256, raw = list[i + 3], id = raw & 255, cur = blocks[idx];
        if (raw & WATER_MARK) { if (cur !== B.BEDROCK) { blocks[idx] = 0; water[idx] = WATER_SOURCE; } }
        else if (raw & FORCE) { if (cur !== B.BEDROCK) { blocks[idx] = id; water[idx] = 0; } }
        else if (isLeaves(id)) { if (cur === 0 && !water[idx]) blocks[idx] = id; }
        else if (cur === 0 || isLeaves(cur)) { blocks[idx] = id; water[idx] = 0; }
      }
    }

    placeStructures(ch) {
      const kinds = [[0, TREE_CELL, 6], [1, BUSH_CELL, 2], [2, ROCK_CELL, 2]];
      for (const [kind, cell, margin] of kinds) {
        const gx0 = Math.floor((ch.x0 - margin) / cell), gx1 = Math.floor((ch.x0 + 15 + margin) / cell);
        const gz0 = Math.floor((ch.z0 - margin) / cell), gz1 = Math.floor((ch.z0 + 15 + margin) / cell);
        for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
          const st = this.structure(kind, gx, gz);
          if (st) this.stamp(ch, st.blocks);
        }
      }
      // villages (after the trees, so they clear whatever grew in the way)
      const wx0 = Math.floor((ch.x0 - 32) / VILLAGE_CELL), wx1 = Math.floor((ch.x0 + 15 + 32) / VILLAGE_CELL);
      const wz0 = Math.floor((ch.z0 - 32) / VILLAGE_CELL), wz1 = Math.floor((ch.z0 + 15 + 32) / VILLAGE_CELL);
      for (let gz = wz0; gz <= wz1; gz++) for (let gx = wx0; gx <= wx1; gx++) {
        const v = this.village(gx, gz);
        if (v && v.x + 32 >= ch.x0 && v.x - 32 <= ch.x0 + 15 && v.z + 32 >= ch.z0 && v.z - 32 <= ch.z0 + 15) this.stamp(ch, v.blocks);
      }
      // buried dungeons
      const dx0 = Math.floor((ch.x0 - 5) / DUNGEON_CELL), dx1 = Math.floor((ch.x0 + 20) / DUNGEON_CELL);
      const dz0 = Math.floor((ch.z0 - 5) / DUNGEON_CELL), dz1 = Math.floor((ch.z0 + 20) / DUNGEON_CELL);
      for (let gz = dz0; gz <= dz1; gz++) for (let gx = dx0; gx <= dx1; gx++) {
        const d = this.dungeon(gx, gz);
        if (d) this.stamp(ch, d.blocks);
      }
      // sealed vaults (deep underground, nothing grows over them)
      const vx0 = Math.floor((ch.x0 - 10) / VAULT_CELL), vx1 = Math.floor((ch.x0 + 15 + 10) / VAULT_CELL);
      const vz0 = Math.floor((ch.z0 - 10) / VAULT_CELL), vz1 = Math.floor((ch.z0 + 15 + 10) / VAULT_CELL);
      for (let gz = vz0 - 1; gz <= vz1 + 1; gz++) for (let gx = vx0 - 1; gx <= vx1 + 1; gx++) {
        const v = this.vault(gx, gz);
        if (v.x + 9 >= ch.x0 && v.x - 9 <= ch.x0 + 15 && v.z + 9 >= ch.z0 && v.z - 9 <= ch.z0 + 15) this.stamp(ch, v.blocks);
      }
      // lava lakes go in last so they clear whatever grew over them
      const gx0 = Math.floor((ch.x0 - 8) / LAVA_CELL), gx1 = Math.floor((ch.x0 + 15 + 8) / LAVA_CELL);
      const gz0 = Math.floor((ch.z0 - 8) / LAVA_CELL), gz1 = Math.floor((ch.z0 + 15 + 8) / LAVA_CELL);
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
        const pool = this.lavaPool(gx, gz);
        if (pool) this.stamp(ch, pool.blocks);
      }
    }

    meadowFlower(wx, wz) {
      const s = this.seed, q = N.hash2(wx, wz, s + 600);
      if (q < 0.1) return MEADOW_FLOWERS[Math.floor((q / 0.1) * MEADOW_FLOWERS.length)];
      const pn = this.nPalette.noise2D(wx / 70, wz / 70) * 0.5 + 0.5;
      const pal = PALETTES[Math.floor(((pn * 2.3) % 1) * PALETTES.length)];
      return pal[Math.floor(N.hash2(wx, wz, s + 601) * pal.length)];
    }

    placePlants(ch) {
      const s = this.seed, hm = this.hm, fr = this.fr, riv = this.riv, blocks = ch.blocks, water = ch.water;
      for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
        const base = lx + lz * 16;
        // the real top may differ from the heightmap (trees, boulders): find it
        let h = hm[(lx + 1) + (lz + 1) * 18];
        while (h + 1 < CY && blocks[base + (h + 1) * 256] !== 0) h++;
        if (h + 1 >= CY) continue;
        const above = base + (h + 1) * 256;
        if (water[above]) continue;
        const top = blocks[base + h * 256];
        const wx = ch.x0 + lx, wz = ch.z0 + lz, k = (lx + 1) + (lz + 1) * 18;
        const r = N.hash3(wx, h, wz, s + 500);
        const forest = fr[k], meadow = 1 - forest;
        let type = 0;
        if (top === B.GRASS && r < 0.05 && N.hash2(wx >> 3, wz >> 3, s + 620) < 0.035) {            // a pumpkin or melon patch
          ch.blocks[above] = forest > 0.4 ? B.MELON : B.PUMPKIN;
          continue;
        }
        if (top === B.GRASS) {
          const fp = fbm(this.nFlower, wx / 30, wz / 30, 2) + this.nFlower.noise2D(wx / 9, wz / 9) * 0.18;
          const flowerP = Math.min(0.62, 0.03 + Math.max(0, fp - 0.12) * 1.35) * (0.25 + 0.75 * meadow);
          const nearWater = h <= SEA + 2 && riv[k] > 0.15;
          if (nearWater && r < 0.2) type = P.REED;
          else if (r < flowerP) {
            if (forest > 0.5) type = N.hash2(wx, wz, s + 602) < 0.62 ? P.BLUEBELL : [P.DAISY, P.POPPY, P.ALLIUM][Math.floor(N.hash2(wx, wz, s + 603) * 3)];
            else type = this.meadowFlower(wx, wz);
          } else {
            const r2 = (r - flowerP) / (1 - flowerP);
            if (forest > 0.4) {
              if (r2 < 0.2) type = P.FERN;
              else if (r2 < 0.225) type = N.hash2(wx, wz, s + 604) < 0.5 ? P.MUSHROOM_RED : P.MUSHROOM_BROWN;
              else if (r2 < 0.6) type = P.GRASS;
            } else {
              const tallP = 0.08 + 0.24 * Math.max(0, this.nFlower.noise2D(wx / 17 + 40, wz / 17));
              if (r2 < tallP) type = P.TALL_GRASS;
              else if (r2 < tallP + 0.62) type = P.GRASS;
            }
          }
        } else if (top === B.SAND && h >= SEA && h <= SEA + 1 && r < 0.12) {
          type = P.REED;
        } else if (top === B.SNOW && r < 0.15) {
          type = P.GRASS;
        }
        if (type) ch.plants.set(above, type | ((N.hashInt(wx, h, wz, s + 501) & 255) << 8));
      }
      // village crops (stamped after the wild plants so they win)
      const wx0 = Math.floor((ch.x0 - 32) / VILLAGE_CELL), wx1 = Math.floor((ch.x0 + 15 + 32) / VILLAGE_CELL);
      const wz0 = Math.floor((ch.z0 - 32) / VILLAGE_CELL), wz1 = Math.floor((ch.z0 + 15 + 32) / VILLAGE_CELL);
      for (let gz = wz0; gz <= wz1; gz++) for (let gx = wx0; gx <= wx1; gx++) {
        const v = this.village(gx, gz);
        if (!v || !v.plants) continue;
        const L = v.plants;
        for (let i = 0; i < L.length; i += 4) {
          const lx = L[i] - ch.x0, lz = L[i + 2] - ch.z0, y = L[i + 1];
          if (lx < 0 || lx > 15 || lz < 0 || lz > 15) continue;
          const idx = lx + lz * 16 + y * 256;
          if (blocks[idx] === 0 && blocks[idx - 256] === B.FARMLAND) ch.plants.set(idx, L[i + 3]);
        }
      }
      // plants never survive inside a block or under water that a structure put there
      for (const i of Array.from(ch.plants.keys())) if (blocks[i] !== 0 || water[i]) ch.plants.delete(i);
    }

    placeSprings(ch) {
      const s = this.seed, hm = this.hm, hl = this.hl;
      const gx0 = Math.floor(ch.x0 / SPRING_CELL), gx1 = Math.floor((ch.x0 + 15) / SPRING_CELL);
      const gz0 = Math.floor(ch.z0 / SPRING_CELL), gz1 = Math.floor((ch.z0 + 15) / SPRING_CELL);
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
        if (N.hash2(gx, gz, s + 700) > 0.45) continue;
        const sx = gx * SPRING_CELL + Math.floor(N.hash2(gx, gz, s + 701) * SPRING_CELL);
        const sz = gz * SPRING_CELL + Math.floor(N.hash2(gx, gz, s + 702) * SPRING_CELL);
        const lx = sx - ch.x0, lz = sz - ch.z0;
        if (lx < 0 || lx > 15 || lz < 0 || lz > 15) continue;
        const k = (lx + 1) + (lz + 1) * 18, h = hm[k];
        if (h < SEA + 9 || hl[k] < 0.2) continue;
        const nbr = [hm[k + 1], hm[k - 1], hm[k + 18], hm[k - 18]];
        const lower = nbr.some((v) => v < h), cliff = nbr.some((v) => Math.abs(v - h) > 3);
        if (!lower || cliff) continue;
        const idx = lx + lz * 16 + h * 256;
        if (ch.blocks[idx] !== B.GRASS || ch.blocks[idx + 256] !== 0 || !ch.blocks[idx - 256]) continue;   // not over a cave
        ch.blocks[idx] = 0;
        ch.water[idx] = WATER_SOURCE;
        ch.plants.delete(idx + 256);
        ch.springs.push(idx);
      }
    }

    /** Fills a freshly created chunk. */
    generate(ch) {
      const x0 = ch.x0, z0 = ch.z0, s = this.seed;
      const hm = this.hm, riv = this.riv, fr = this.fr, hl = this.hl;
      for (let dz = -1; dz <= 16; dz++) for (let dx = -1; dx <= 16; dx++) {
        const c = this.sample(x0 + dx, z0 + dz), k = (dx + 1) + (dz + 1) * 18;
        hm[k] = Math.max(2, Math.min(CY - 24, Math.floor(c.h)));
        riv[k] = c.river; fr[k] = c.forest; hl[k] = c.hill;
      }
      const blocks = ch.blocks, water = ch.water;
      for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
        const k = (lx + 1) + (lz + 1) * 18, h = hm[k];
        const wx = x0 + lx, wz = z0 + lz, base = lx + lz * 16;
        ch.river[base] = riv[k];
        const slope = Math.max(Math.abs(hm[k + 1] - hm[k - 1]), Math.abs(hm[k + 18] - hm[k - 18]));
        const soil = 3 + ((N.hash2(wx, wz, s + 11) * 2.4) | 0);
        const sn = this.nSoil.noise2D(wx / 24, wz / 24);
        let top, sub;
        if (h < SEA - 1) { top = sn > 0.35 ? B.GRAVEL : sn < -0.45 ? B.CLAY : B.SAND; sub = top === B.CLAY ? B.CLAY : B.SAND; }
        else if (h <= SEA + 1) { top = sn > 0.55 && riv[k] > 0.2 ? B.GRAVEL : B.SAND; sub = B.SAND; }
        else if (slope >= 4 && hl[k] > 0.25) { top = sn > 0.4 ? B.GRAVEL : B.STONE; sub = B.STONE; }
        else if (h > 90 + sn * 4) { top = B.SNOW; sub = B.DIRT; }
        else { top = B.GRASS; sub = B.DIRT; }
        blocks[base] = B.BEDROCK;
        if (N.hash3(wx, 1, wz, s) < 0.5) blocks[base + 256] = B.BEDROCK;
        for (let y = 1; y <= h; y++) {
          const i = base + y * 256;
          if (blocks[i]) continue;
          let id = y === h ? top : y > h - soil ? (sub === B.SAND && y < h - 1 ? B.SANDSTONE : sub) : B.STONE;
          if (id === B.STONE) id = this.ore(wx, y, wz);
          blocks[i] = id;
        }
        for (let y = h + 1; y <= SEA; y++) water[base + y * 256] = WATER_SOURCE;
      }
      this.carveCaves(ch);
      this.placeStructures(ch);
      this.placePlants(ch);
      this.placeSprings(ch);
    }

    // ----- spawn search -----
    spawnScore(x, z) {
      const c = this.sample(x, z);
      const h = Math.floor(c.h), forest = c.forest, river = c.river, hill = c.hill;
      if (h <= SEA + 2 || h > SEA + 30 || forest > 0.12 || river > 0) return -100;
      if (this.lavaNear(x, z, 16)) return -60;                 // never start beside a lava lake
      if (this.villageNear(x, z, 46)) return -45;              // nor inside a village
      if (this.caveMouthNear(x, z, 10)) return -42;            // nor at the lip of a cave
      let maxd = 0;
      const probes = [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [-2, -2], [2, -2], [-2, 2]];
      for (const [dx, dz] of probes) maxd = Math.max(maxd, Math.abs(Math.floor(this.sample(x + dx, z + dz).h) - h));
      if (maxd > 2) return -50;
      for (let kind = 0; kind < 3; kind++) {
        const cell = kind === 0 ? TREE_CELL : kind === 1 ? BUSH_CELL : ROCK_CELL;
        const R = kind === 0 ? 6 : 3;
        for (let gz = Math.floor((z - R) / cell); gz <= Math.floor((z + R) / cell); gz++)
          for (let gx = Math.floor((x - R) / cell); gx <= Math.floor((x + R) / cell); gx++) {
            const st = this.structure(kind, gx, gz);
            if (st && Math.hypot(st.x - x, st.z - z) < R) return -40;
          }
      }
      const flowers = fbm(this.nFlower, x / 30, z / 30, 2);
      return 3 - maxd + flowers * 2.2 - hill * 2;
    }

    /** The village nearest (x, z) (default: the world's centre), within `range` blocks, or null. */
    nearestVillage(range, x, z) {
      x = x || 0; z = z || 0;
      let best = null, bd = 1e18;
      const R = Math.ceil(range / VILLAGE_CELL) + 1, gx0 = Math.floor(x / VILLAGE_CELL), gz0 = Math.floor(z / VILLAGE_CELL);
      for (let gz = gz0 - R; gz <= gz0 + R; gz++) for (let gx = gx0 - R; gx <= gx0 + R; gx++) {
        const v = this.village(gx, gz);
        if (!v) continue;
        const d = Math.hypot(v.x - x, v.z - z);
        if (d < range && d < bd) { bd = d; best = v; }
      }
      return best;
    }

    findSpawn() {
      // a new world starts within sight of a village when there is one near the centre of the map
      const v = this.nearestVillage(420);
      if (v) {
        let vb = null, vs = -1e9;
        for (let rad = 40; rad <= 84; rad += 6) for (let i = 0; i < 28; i++) {
          const a = (i / 28) * Math.PI * 2, x = Math.round(v.x + Math.cos(a) * rad), z = Math.round(v.z + Math.sin(a) * rad);
          const sc = this.spawnScore(x, z) - rad * 0.01;
          if (sc > vs) { vs = sc; vb = { x, z }; }
        }
        if (vb && vs > 0.5) return { x: vb.x + 0.5, y: this.heightAt(vb.x, vb.z) + 1, z: vb.z + 0.5, village: { x: v.x, z: v.z } };
      }
      let best = { x: 0, z: 0 }, bestScore = -1e9;
      for (let ring = 0; ring <= 120; ring++) {
        const steps = ring === 0 ? 1 : ring * 6;
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * Math.PI * 2;
          const x = Math.round(Math.cos(a) * ring * 9), z = Math.round(Math.sin(a) * ring * 9);
          const sc = this.spawnScore(x, z);
          if (sc > bestScore) { bestScore = sc; best = { x, z }; }
        }
        if (bestScore > 2.6 && ring >= 2) break;
      }
      return { x: best.x + 0.5, y: this.heightAt(best.x, best.z) + 1, z: best.z + 0.5 };
    }
  }

  OM.TerrainGen = TerrainGen;
  OM.TerrainGen.WATER_SOURCE = WATER_SOURCE;
})();
