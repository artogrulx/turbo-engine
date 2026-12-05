/* Open Meadow — engine/survival.js
 * The everyday survival systems that sit beside crafting:
 *   OM.Chests  – every chest in the world (27 slots each). A chest the world generated fills itself with loot the first
 *                time it is opened (village, dungeon, bastion or citadel loot, chosen from where it stands).
 *   OM.Crops   – grain planted on farmland grows through four stages while its chunk is loaded; bone dust speeds it up.
 *   OM.Trades  – what each kind of villager buys and sells for jade.
 * Pure rules and data (no DOM, no Three.js), like crafting.js.                                                        */
(function () {
  'use strict';
  const OM = window.OM, B = OM.B, I = OM.I, P = OM.P, Items = OM.Items;
  const CHEST_SLOTS = 27;
  const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

  // ------------------------------------------------------------------ loot
  // entries: [itemId, min, max, chance]
  const LOOT = {
    village: [[I.BREAD, 1, 4, 0.8], [I.GRAIN_SEEDS, 2, 6, 0.7], [I.APPLE, 1, 3, 0.6], [I.IRON_INGOT, 1, 3, 0.45], [I.RAW_MEAT, 1, 3, 0.4],
      [I.JADE, 1, 3, 0.4], [I.BOOK, 1, 1, 0.3], [I.HIDE, 1, 3, 0.4], [B.GLOWLAMP, 1, 2, 0.25], [I.STICK, 2, 6, 0.4], [I.GLIMMER_JAR, 1, 1, 0.12], [I.LANTERN, 1, 1, 0.15], [B.TORCH, 4, 12, 0.5]],
    dungeon: [[I.BONE, 2, 6, 0.8], [I.STRING, 1, 4, 0.6], [I.BLAST_POWDER, 1, 3, 0.5], [I.IRON_INGOT, 1, 4, 0.6], [I.GOLD_INGOT, 1, 3, 0.45],
      [I.DIAMOND, 1, 2, 0.22], [I.BREAD, 1, 2, 0.5], [I.ARROW, 4, 10, 0.5], [I.GILDED_APPLE, 1, 1, 0.08], [I.JADE, 1, 4, 0.3],
      [OM.Crafting.armorId(2, 0), 1, 1, 0.12], [I.BOW, 1, 1, 0.12], [I.GRAIN_SEEDS, 2, 4, 0.3]],
    bastion: [[I.GOLD_INGOT, 2, 6, 0.85], [I.GOLD_NUGGET, 4, 12, 0.7], [B.GOLD_BLOCK, 1, 1, 0.15], [I.DIAMOND, 1, 3, 0.4], [I.EMBER_SCRAP, 1, 2, 0.35],
      [OM.Crafting.armorId(1, 1), 1, 1, 0.3], [OM.Crafting.armorId(1, 0), 1, 1, 0.25], [I.ARROW, 4, 12, 0.4], [I.COOKED_MEAT, 2, 5, 0.5],
      [I.GILDED_APPLE, 1, 1, 0.12], [B.OBSIDIAN, 2, 6, 0.3], [I.STRING, 2, 6, 0.3]],
    citadel: [[I.EMBER_ROD, 1, 2, 0.4], [I.IRON_INGOT, 2, 5, 0.6], [I.GOLD_INGOT, 1, 4, 0.5], [I.DIAMOND, 1, 2, 0.25], [B.OBSIDIAN, 2, 4, 0.3],
      [I.FLINT, 1, 4, 0.5], [I.COAL, 3, 8, 0.6], [OM.Crafting.armorId(2, 3), 1, 1, 0.15]]
  };
  function rollLoot(kind) {
    const out = new Array(CHEST_SLOTS).fill(null), table = LOOT[kind] || LOOT.village;
    let filled = 0;
    for (const [id, a, b, chance] of table) {
      if (!Items.get(id) || Math.random() > chance) continue;
      let k = Math.floor(Math.random() * CHEST_SLOTS), guard = 0;
      while (out[k] && guard++ < 40) k = Math.floor(Math.random() * CHEST_SLOTS);
      if (out[k]) continue;
      out[k] = { id, count: Math.min(Items.get(id).max, rnd(a, b)) };
      filled++;
    }
    if (!filled) out[13] = { id: table[0][0], count: table[0][1] };   // never an empty treasure chest
    return out;
  }

  class Chest {
    constructor(slots) { this.slots = slots || new Array(CHEST_SLOTS).fill(null); }
    serialize() { return this.slots.map((s) => (s ? (s.dmg ? [s.id, s.count, s.dmg] : [s.id, s.count]) : 0)); }
    static from(list) {
      const c = new Chest();
      if (Array.isArray(list)) list.slice(0, CHEST_SLOTS).forEach((s, i) => {
        const d = Array.isArray(s) ? Items.get(s[0]) : null;
        if (!d) return;
        c.slots[i] = { id: s[0], count: Math.max(1, Math.min(d.max, s[1] | 0)) };
        if (d.dur && s[2] > 0) c.slots[i].dmg = Math.min(d.dur - 1, s[2] | 0);
      });
      return c;
    }
  }

  /** Every chest in the world, keyed by realm and block position (single player; private to each player in a room). */
  const Chests = {
    map: new Map(),
    realm: 'meadow',
    lootKind: null,              // (x, y, z) => 'village' | 'dungeon' | 'bastion' | 'citadel'; set by main.js from the generators
    key(x, y, z) { return (this.realm === 'meadow' ? '' : this.realm + ':') + x + ',' + y + ',' + z; },
    /** A player just placed this chest: it starts empty. */
    placed(x, y, z) { this.map.set(this.key(x, y, z), new Chest()); },
    /** The chest at a position; a chest the world generated fills with loot the first time. */
    at(x, y, z) {
      const k = this.key(x, y, z);
      let c = this.map.get(k);
      if (!c) {
        const kind = this.lootKind ? this.lootKind(x, y, z) : 'village';
        c = new Chest(rollLoot(kind));
        this.map.set(k, c);
      }
      return c;
    },
    /** Removes a chest and returns what was inside (a never-opened generated chest still gives its loot). */
    take(x, y, z) { const c = this.at(x, y, z); this.map.delete(this.key(x, y, z)); return c.slots.filter(Boolean); },
    clear() { this.map.clear(); },
    serialize() { return Array.from(this.map.entries()).map(([k, c]) => [k, c.serialize()]); },
    deserialize(list) {
      this.map.clear();
      if (Array.isArray(list)) for (const e of list) if (Array.isArray(e) && typeof e[0] === 'string') this.map.set(e[0], Chest.from(e[1]));
    }
  };

  // ------------------------------------------------------------------ crops
  const GRAIN = [P.GRAIN_0, P.GRAIN_1, P.GRAIN_2, P.GRAIN_3];
  const isCrop = (code) => { const d = OM.Plants.defs[code & 255]; return !!d && d.crop >= 0; };
  const Crops = {
    world: null, known: new Set(), t: 0,
    STAGE_SECONDS: 55,           // average time per stage (so a field ripens in about three minutes)
    attach(world) {
      this.world = world;
      this.known.clear();
      world.onChunkCreated = (c) => this.scanChunk(c);
      for (const c of world.chunks.values()) if (c.generated) this.scanChunk(c);
    },
    scanChunk(c) {
      for (const [i, code] of c.plants) if (isCrop(code)) this.known.add((c.x0 + (i & 15)) + ',' + (i >> 8) + ',' + (c.z0 + ((i >> 4) & 15)));
    },
    add(x, y, z) { this.known.add(x + ',' + y + ',' + z); },
    stage(code) { const d = OM.Plants.defs[code & 255]; return d ? d.crop : -1; },
    /** Grows the crop at (x, y, z) one stage; returns true if it grew. */
    grow(x, y, z) {
      const W = this.world, code = W.getPlant(x, y, z), st = this.stage(code);
      if (st < 0 || st >= 3) return false;
      return W.setPlantCode(x, y, z, GRAIN[st + 1] | (code & 0xff00));
    },
    update(dt) {
      this.t += dt;
      if (this.t < 1) return;
      const step = this.t; this.t = 0;
      const W = this.world;
      if (!W) return;
      const p = step / this.STAGE_SECONDS;
      for (const k of this.known) {
        const [x, y, z] = k.split(',').map(Number), code = W.getPlant(x, y, z);
        if (!isCrop(code)) { this.known.delete(k); continue; }
        if (this.stage(code) < 3 && Math.random() < p) this.grow(x, y, z);
      }
    },
    /** What harvesting a crop gives: ripe grain gives grain and seeds, an unripe one just its seed back. */
    harvest(code) {
      const st = this.stage(code);
      if (st < 0) return [];
      if (st === 3) return [[I.GRAIN, 1 + (Math.random() < 0.35 ? 1 : 0)], [I.GRAIN_SEEDS, 1 + Math.floor(Math.random() * 3)]];
      return [[I.GRAIN_SEEDS, 1]];
    },
    isCrop
  };

  // ------------------------------------------------------------------ trades
  // offer: [give id, give n, get id, get n]  (give = what the villager wants from you)
  const TRADES = {
    farmer: { name: 'Farmer', offers: [[I.GRAIN, 12, I.JADE, 1], [B.PUMPKIN, 3, I.JADE, 1], [I.JADE, 1, I.BREAD, 4], [I.JADE, 1, I.APPLE, 3], [I.JADE, 2, I.PUMPKIN_PIE, 2], [I.JADE, 3, I.GRAIN_SEEDS, 16]] },
    smith: { name: 'Smith', offers: [[I.COAL, 12, I.JADE, 1], [I.IRON_INGOT, 4, I.JADE, 1], [I.JADE, 2, I.IRON_INGOT, 3], [I.JADE, 6, OM.Crafting.toolId(2, 0), 1], [I.JADE, 9, OM.Crafting.armorId(2, 1), 1], [I.JADE, 14, I.DIAMOND, 1]] },
    librarian: { name: 'Librarian', offers: [[I.PAPER, 18, I.JADE, 1], [I.BOOK, 2, I.JADE, 1], [I.JADE, 2, B.GLOWLAMP, 3], [I.JADE, 5, B.BOOKSHELF, 1], [I.JADE, 3, I.ARROW, 16], [I.JADE, 8, I.BOW, 1], [I.JADE, 6, I.GLIMMER_JAR, 1]] },
    butcher: { name: 'Butcher', offers: [[I.RAW_MEAT, 8, I.JADE, 1], [I.HIDE, 6, I.JADE, 1], [I.JADE, 1, I.COOKED_MEAT, 4], [I.JADE, 4, OM.Crafting.armorId(0, 1), 1], [I.JADE, 6, B.WOOL_WHITE, 8]] }
  };
  const PROFESSIONS = Object.keys(TRADES);

  OM.Chests = Chests;
  OM.ChestSlots = CHEST_SLOTS;
  OM.Crops = Crops;
  OM.Trades = { TRADES, PROFESSIONS, LOOT, rollLoot };
})();
