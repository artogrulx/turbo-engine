/* Open Meadow — engine/crafting.js
 * Materials, tool tiers, crafting recipes, tool-aware mining rules and the furnace.
 * Pure rules and data (no DOM, no Three.js): the screens live in inventory.js and the
 * world hooks in interaction.js, which makes everything here easy to test on its own.
 *
 * Item ids: blocks 1-99 (the block id), plants 101-120, buckets 200-202, materials 210-237, food 240-246,
 *           bow 250, boat 251, glimmer jar 252, hand lantern 253, empty jar 254, tools 300-319 (tier * 4 + kind), hoes 350-354, armour 400-419 (tier * 4 + piece).          */
(function () {
  'use strict';
  const OM = window.OM;
  const B = OM.B, I = OM.I, Items = OM.Items, BL = OM.Blocks;

  // ----------------------------------------------------------------- materials
  const MATERIALS = [['STICK', 210, 'Stick'], ['COAL', 211, 'Coal'], ['RAW_IRON', 212, 'Raw Iron'],
    ['IRON_INGOT', 213, 'Iron Ingot'], ['DIAMOND', 214, 'Diamond'], ['FLINT', 215, 'Flint'],
    ['EMBER_ROD', 216, 'Ember Rod'], ['VOID_PEARL', 217, 'Void Pearl'],
    ['EMBER_SCRAP', 220, 'Ember Scrap'], ['EMBER_INGOT', 221, 'Emberforged Ingot'],
    ['GOLD_INGOT', 222, 'Gold Ingot'], ['RAW_GOLD', 223, 'Raw Gold'], ['GOLD_NUGGET', 224, 'Gold Nugget'], ['STRING', 225, 'Silk Thread'],
    ['BONE', 226, 'Bone'], ['BONE_DUST', 227, 'Bone Dust'], ['BLAST_POWDER', 228, 'Blast Powder'], ['HIDE', 229, 'Hide'],
    ['FEATHER', 230, 'Feather'], ['PAPER', 231, 'Paper'], ['BOOK', 232, 'Book'], ['GRAIN', 233, 'Grain'], ['JADE', 234, 'Jade'],
    ['JELLY', 235, 'Bog Jelly'], ['ARROW', 236, 'Arrow']];
  for (const [key, id, name] of MATERIALS) {
    I[key] = id;
    Items.defs[id] = { id, name, kind: 'material', max: 64, icon: null, material: key.toLowerCase() };
  }
  // seeds are planted on farmland (see interaction.js); bone dust also makes a crop grow a stage
  I.GRAIN_SEEDS = 237;
  Items.defs[237] = { id: 237, name: 'Grain Seeds', kind: 'seeds', plant: OM.P.GRAIN_0, material: 'seeds', max: 64, icon: null };
  // food: right-click to eat when you are hungry. food = hunger points restored (the bar holds 20), heal = health given back at once
  const FOODS = [['BREAD', 240, 'Bread', 5], ['RAW_MEAT', 241, 'Raw Meat', 3], ['COOKED_MEAT', 242, 'Roast Meat', 8], ['APPLE', 243, 'Apple', 4],
    ['MELON_SLICE', 244, 'Melon Slice', 2], ['GILDED_APPLE', 245, 'Gilded Apple', 4, 8], ['PUMPKIN_PIE', 246, 'Pumpkin Pie', 8]];
  for (const [key, id, name, food, heal] of FOODS) {
    I[key] = id;
    Items.defs[id] = { id, name, kind: 'food', food, heal: heal || 0, max: 64, icon: null, material: key.toLowerCase() };
  }
  // the bow: hold right-click to draw, let go to loose an arrow (needs arrows in the bag)
  I.BOW = 250;
  Items.defs[250] = { id: 250, name: 'Bow', kind: 'bow', material: 'bow', dur: 200, max: 1, icon: null };
  // the boat: right-click water to set it down, right-click it to climb in (see boats.js)
  I.BOAT = 251;
  Items.defs[251] = { id: 251, name: 'Boat', kind: 'boat', material: 'boat', max: 1, icon: null };
  // Glimmer, the moth in the jar: right-click to let it out and it keeps you company (see companion.js)
  I.GLIMMER_JAR = 252;
  Items.defs[252] = { id: 252, name: 'Glimmer Jar', kind: 'companion', material: 'glimmer_jar', max: 1, icon: null };
  // what is left in your hand while Glimmer is out: right-click with it and Glimmer goes back in
  I.EMPTY_JAR = 254;
  Items.defs[254] = { id: 254, name: 'Empty Jar', kind: 'companion', material: 'empty_jar', max: 1, icon: null };
  // a hand lantern lights your way while you hold it; its charge (shown as wear) runs down and coal refills it
  I.LANTERN = 253;
  Items.defs[253] = { id: 253, name: 'Hand Lantern', kind: 'lantern', material: 'lantern', dur: 600, max: 1, icon: null };

  // --------------------------------------------------------------------- tools
  const KINDS = ['pickaxe', 'axe', 'shovel', 'sword'];
  const KIND_NAME = { pickaxe: 'Pickaxe', axe: 'Axe', shovel: 'Shovel', sword: 'Sword' };
  const TOOL_CODE = { pickaxe: 1, axe: 2, shovel: 3 };           // matches BL.TOOL
  // level = what the tier can harvest (BL.LEVEL); speed multiplies mining speed; dur = blocks before it breaks
  const TIERS = [
    { key: 'wood', name: 'Wooden', level: 1, speed: 2.0, dur: 48, color: [172, 134, 80] },
    { key: 'stone', name: 'Stone', level: 2, speed: 3.2, dur: 110, color: [132, 132, 138] },
    { key: 'iron', name: 'Iron', level: 3, speed: 4.5, dur: 240, color: [218, 220, 226] },
    { key: 'diamond', name: 'Diamond', level: 4, speed: 6.5, dur: 1100, color: [86, 226, 230] },
    { key: 'ember', name: 'Emberforged', level: 5, speed: 9, dur: 2400, color: [255, 128, 52] }     // upgraded from diamond with ingots smelted from Ashlands ore
  ];
  const toolId = (tier, kind) => 300 + tier * 4 + kind;
  TIERS.forEach((t, ti) => KINDS.forEach((k, ki) => {
    const id = toolId(ti, ki);
    Items.defs[id] = { id, name: t.name + ' ' + KIND_NAME[k], kind: 'tool', tool: k, tier: t.level, tierIdx: ti, speed: t.speed, dur: t.dur, max: 1, icon: null };
  }));

  // The seeker eye drifts toward the nearest vault, and seals the frames of its gate (see interaction.js).
  I.SEEKER = 218;
  Items.defs[218] = { id: 218, name: 'Seeker Eye', kind: 'seeker', material: 'seeker', max: 16, icon: null };
  // The igniter lights an obsidian frame (see interaction.js); it wears out like a tool.
  I.IGNITER = 219;
  Items.defs[219] = { id: 219, name: 'Igniter', kind: 'igniter', tool: 'igniter', dur: 64, max: 1, icon: null };
  // Melee damage by held item (hearts are 2 hp): swords hit hardest, other tools a bit less, bare hands 1.
  const DAMAGE = { sword: [4, 5, 6, 7, 9], axe: [3, 4, 5, 6, 8], pickaxe: [2, 3, 4, 5, 6], shovel: [2, 3, 4, 5, 6] };
  function weaponDamage(itemId) {
    const it = itemId ? Items.get(itemId) : null;
    return it && it.kind === 'tool' ? DAMAGE[it.tool][it.tierIdx] : 1;
  }

  // Which tool a block prefers and which tier it needs before it drops anything.
  function setTool(ids, kind, level) { for (const id of ids) { BL.TOOL[id] = TOOL_CODE[kind]; BL.LEVEL[id] = level; } }
  setTool([B.STONE, B.COBBLE, B.MOSSY_COBBLE, B.BRICKS, B.STONE_BRICKS, B.COAL_ORE, B.FURNACE], 'pickaxe', 1);
  setTool([B.IRON_ORE], 'pickaxe', 2);
  setTool([B.DIAMOND_ORE], 'pickaxe', 3);
  setTool([B.OBSIDIAN], 'pickaxe', 4);
  setTool([B.ASHSTONE, B.CINDERBRICK, B.VOIDSTONE], 'pickaxe', 1);
  setTool([B.EMBERSTONE], 'pickaxe', 0);
  setTool([B.ASH_ORE], 'pickaxe', 4);                           // ember ore (only in the Ashlands) wants a diamond pickaxe                          // only a diamond pickaxe can harvest obsidian
  setTool([B.OAK_LOG, B.BIRCH_LOG, B.SPRUCE_LOG, B.PLANKS, B.BIRCH_PLANKS, B.CRAFTING_TABLE], 'axe', 0);
  setTool([B.DIRT, B.GRASS, B.SAND, B.GRAVEL, B.CLAY, B.SNOW], 'shovel', 0);
  setTool([B.SANDSTONE, B.DUSKSTONE, B.DUSK_BRICKS, B.GILDED_DUSK, B.SEARING_ROCK, B.MOSSY_STONE_BRICKS, B.SMOOTH_STONE, B.COAL_BLOCK], 'pickaxe', 1);
  setTool([B.IRON_BLOCK], 'pickaxe', 2);
  setTool([B.GOLD_ORE, B.GOLD_BLOCK, B.DIAMOND_BLOCK, B.JADE_ORE, B.JADE_BLOCK], 'pickaxe', 3);
  setTool([B.CHEST, B.BOOKSHELF, B.PUMPKIN, B.MELON, B.SCAFFOLD, B.DOOR, B.DOOR_OPEN, B.SPRUCE_PLANKS, B.EMBER_STEM, B.EMBER_PLANKS, B.BED], 'axe', 0);
  setTool([B.FARMLAND, B.CINDER_SAND], 'shovel', 0);

  // Ores drop raw materials; gravel sometimes yields flint.
  BL.defs[B.COAL_ORE].drop = I.COAL;
  BL.defs[B.IRON_ORE].drop = I.RAW_IRON;
  BL.defs[B.DIAMOND_ORE].drop = I.DIAMOND;
  BL.defs[B.ASH_ORE].drop = I.EMBER_SCRAP;
  BL.defs[B.GOLD_ORE].drop = I.RAW_GOLD;
  BL.defs[B.JADE_ORE].drop = I.JADE;
  function dropFor(block, rand) {
    if (block === B.GRAVEL && (rand === undefined ? Math.random() : rand) < 0.25) return I.FLINT;
    return BL.defs[block].drop;
  }
  /** Everything a broken block yields: a list of [itemId, count]. */
  function dropsOf(block, rand) {
    const r = rand === undefined ? Math.random() : rand;
    if (block === B.MELON) return [[I.MELON_SLICE, 3 + Math.floor(r * 4)]];
    if (block === B.BOOKSHELF) return [[I.BOOK, 3]];
    if (block === B.GILDED_DUSK) return r < 0.4 ? [[I.GOLD_NUGGET, 2 + Math.floor(r * 10)]] : [[B.GILDED_DUSK, 1]];
    if (block === B.OAK_LEAVES || block === B.BIRCH_LEAVES) return r < 0.06 ? [[block, 1], [I.APPLE, 1]] : [[block, 1]];
    const id = dropFor(block, r);
    return id ? [[id, 1]] : [];
  }

  /** How a held item (0 = bare hand) deals with a block: seconds to break it, and whether it drops anything. */
  function mining(block, itemId) {
    const need = BL.LEVEL[block], want = BL.TOOL[block];
    const it = itemId ? Items.get(itemId) : null;
    const tool = it && it.kind === 'tool' ? it : null;
    const matches = !!tool && want !== 0 && TOOL_CODE[tool.tool] === want;
    const ok = need === 0 || (matches && tool.tier >= need);
    let speed = matches ? tool.speed : 1;
    if (!ok) speed *= 0.3;                      // the wrong tool is slow, and yields nothing
    return { time: BL.HARD[block] / speed, drops: ok, matches };
  }

  // ------------------------------------------------------------------ recipes
  // A recipe is shaped (pattern rows + key) or shapeless (list); every ingredient is an item id or a list of
  // acceptable ids. The 2x2 hand grid and the 3x3 crafting-table grid share one matcher.
  const G = {
    planks: [B.PLANKS, B.BIRCH_PLANKS, B.SPRUCE_PLANKS, B.EMBER_PLANKS], logs: [B.OAK_LOG, B.BIRCH_LOG, B.SPRUCE_LOG, B.EMBER_STEM],
    cobble: [B.COBBLE, B.MOSSY_COBBLE], wool: [B.WOOL_WHITE, B.WOOL_RED, B.WOOL_BLUE, B.WOOL_YELLOW, B.WOOL_GREEN, B.WOOL_BLACK]
  };
  const recipes = [];
  const shaped = (rows, key, out, count) => recipes.push({ rows, key, out, count: count || 1, w: Math.max.apply(null, rows.map((r) => r.length)), h: rows.length });
  const shapeless = (list, out, count) => recipes.push({ list, out, count: count || 1 });
  const matches = (spec, id) => (Array.isArray(spec) ? spec.indexOf(id) >= 0 : spec === id);

  shapeless([B.OAK_LOG], B.PLANKS, 4);
  shapeless([B.BIRCH_LOG], B.BIRCH_PLANKS, 4);
  shapeless([B.SPRUCE_LOG], B.SPRUCE_PLANKS, 4);
  shapeless([B.EMBER_STEM], B.EMBER_PLANKS, 4);
  shaped(['P', 'P'], { P: G.planks }, I.STICK, 4);
  shaped(['PP', 'PP'], { P: G.planks }, B.CRAFTING_TABLE, 1);
  shaped(['CCC', 'C C', 'CCC'], { C: G.cobble }, B.FURNACE, 1);
  shaped(['SS', 'SS'], { S: B.STONE }, B.STONE_BRICKS, 4);
  shaped(['I I', ' I '], { I: I.IRON_INGOT }, I.BUCKET, 1);
  shapeless([I.FLINT, I.IRON_INGOT], I.IGNITER, 1);
  shapeless([I.EMBER_ROD, I.VOID_PEARL], I.SEEKER, 1);
  const HEADS = [G.planks, G.cobble, I.IRON_INGOT, I.DIAMOND];
  const PATTERN = { pickaxe: ['MMM', ' S ', ' S '], axe: ['MM', 'MS', ' S'], shovel: ['M', 'S', 'S'], sword: ['M', 'M', 'S'] };
  TIERS.forEach((t, ti) => KINDS.forEach((k, ki) => {
    if (HEADS[ti]) shaped(PATTERN[k], { M: HEADS[ti], S: I.STICK }, toolId(ti, ki), 1);
    else shapeless([toolId(ti - 1, ki), I.EMBER_INGOT, I.EMBER_INGOT], toolId(ti, ki), 1);   // the top tier: a diamond tool and two emberforged ingots
  }));

  // ---- hoes (till grass or dirt into farmland), one per tier
  const HOE0 = 350;
  TIERS.forEach((t, ti) => {
    const id = HOE0 + ti;
    Items.defs[id] = { id, name: t.name + ' Hoe', kind: 'hoe', tierIdx: ti, dur: t.dur, max: 1, icon: null };
    if (HEADS[ti]) shaped(['MM', ' S', ' S'], { M: HEADS[ti], S: I.STICK }, id, 1);
    else shapeless([id - 1, I.EMBER_INGOT, I.EMBER_INGOT], id, 1);
  });

  // ---- armour: four pieces per material; worn pieces soften blows from creatures, arrows and blasts
  const PIECES = [['helmet', 'Cap', ['MMM', 'M M']], ['chest', 'Tunic', ['M M', 'MMM', 'MMM']], ['legs', 'Leggings', ['MMM', 'M M', 'M M']], ['feet', 'Boots', ['M M', 'M M']]];
  const ARMOR_TIERS = [
    { key: 'hide', name: 'Hide', mat: I.HIDE, pts: [1, 3, 2, 1], dur: 80, color: [150, 98, 58] },
    { key: 'gold', name: 'Golden', mat: I.GOLD_INGOT, pts: [2, 5, 3, 1], dur: 100, color: [250, 206, 60] },
    { key: 'iron', name: 'Iron', mat: I.IRON_INGOT, pts: [2, 6, 5, 2], dur: 240, color: [218, 220, 226] },
    { key: 'diamond', name: 'Diamond', mat: I.DIAMOND, pts: [3, 8, 6, 3], dur: 520, color: [86, 226, 230] },
    { key: 'ember', name: 'Emberforged', mat: null, pts: [4, 9, 7, 4], dur: 740, color: [255, 128, 52] }
  ];
  const DUR_K = [0.85, 1.25, 1.15, 1];
  const armorId = (tier, piece) => 400 + tier * 4 + piece;
  ARMOR_TIERS.forEach((t, ti) => PIECES.forEach(([key, word, rows], pi) => {
    const id = armorId(ti, pi);
    Items.defs[id] = { id, name: (t.key === 'hide' && key === 'chest' ? 'Hide Tunic' : t.name + ' ' + (key === 'helmet' ? 'Helmet' : key === 'chest' ? 'Chestplate' : word)),
      kind: 'armor', slot: pi, points: t.pts[pi], tierIdx: ti, dur: Math.round(t.dur * DUR_K[pi]), max: 1, icon: null };
    if (t.mat) shaped(rows, { M: t.mat }, id, 1);
    else shapeless([armorId(ti - 1, pi), I.EMBER_INGOT, I.EMBER_INGOT], id, 1);
  }));
  /** The share of a creature's blow that worn armour soaks up (0 .. 0.8). */
  function armorReduction(armor) {
    let pts = 0;
    for (const s of armor || []) { const d = s ? Items.get(s.id) : null; if (d && d.kind === 'armor') pts += d.points; }
    return Math.min(0.8, pts * 0.04);
  }

  // ---- everything else: storage, furniture, light, farming, cloth, books, food, metals, archery and more
  const P = OM.P, PL = (p) => 100 + p;
  shaped(['PPP', 'P P', 'PPP'], { P: G.planks }, B.CHEST, 1);
  shaped(['PP', 'PP', 'PP'], { P: G.planks }, B.DOOR, 3);
  shaped(['WWW', 'PPP'], { W: G.wool, P: G.planks }, B.BED, 1);
  shaped(['PPP', 'BBB', 'PPP'], { P: G.planks, B: I.BOOK }, B.BOOKSHELF, 1);
  shaped(['RRR'], { R: PL(P.REED) }, I.PAPER, 3);
  shapeless([I.PAPER, I.PAPER, I.PAPER, I.HIDE], I.BOOK, 1);
  shaped(['SS', 'SS'], { S: I.STRING }, B.WOOL_WHITE, 1);
  shapeless([B.WOOL_WHITE, PL(P.POPPY)], B.WOOL_RED, 1);
  shapeless([B.WOOL_WHITE, [PL(P.CORNFLOWER), PL(P.BLUEBELL)]], B.WOOL_BLUE, 1);
  shapeless([B.WOOL_WHITE, [PL(P.DANDELION), PL(P.BUTTERCUP)]], B.WOOL_YELLOW, 1);
  shapeless([B.WOOL_WHITE, PL(P.FERN)], B.WOOL_GREEN, 1);
  shapeless([B.WOOL_WHITE, I.COAL], B.WOOL_BLACK, 1);
  shapeless([[B.WOOL_RED, B.WOOL_BLUE, B.WOOL_YELLOW, B.WOOL_GREEN, B.WOOL_BLACK], I.BONE_DUST], B.WOOL_WHITE, 1);
  shaped(['GGG', 'GGG', 'GGG'], { G: I.GRAIN }, B.HAY_BALE, 1);
  shapeless([B.HAY_BALE], I.GRAIN, 9);
  shaped(['GGG'], { G: I.GRAIN }, I.BREAD, 1);
  shapeless([B.PUMPKIN, I.GRAIN, I.GRAIN], I.PUMPKIN_PIE, 1);
  shaped(['MMM', 'MMM', 'MMM'], { M: I.MELON_SLICE }, B.MELON, 1);
  shaped(['GGG', 'GAG', 'GGG'], { G: I.GOLD_INGOT, A: I.APPLE }, I.GILDED_APPLE, 1);
  shapeless([I.BONE], I.BONE_DUST, 3);
  shaped([' G ', 'GCG', ' G '], { G: B.GLASS, C: I.COAL }, B.GLOWLAMP, 1);
  shaped(['S S', 'SSS', 'S S'], { S: I.STICK }, B.SCAFFOLD, 4);
  shaped(['PSP', 'SPS', 'PSP'], { P: I.BLAST_POWDER, S: B.SAND }, B.BLAST_KEG, 1);
  shaped([' ST', 'S T', ' ST'], { S: I.STICK, T: I.STRING }, I.BOW, 1);
  shaped(['P P', 'PPP'], { P: G.planks }, I.BOAT, 1);
  shaped(['GPG', 'GLG', 'GGG'], { G: B.GLASS, P: G.planks, L: B.GLOWLAMP }, I.GLIMMER_JAR, 1);
  shaped(['I', 'G', 'C'], { I: I.IRON_INGOT, G: B.GLASS, C: I.COAL }, I.LANTERN, 1);
  shaped(['C', 'S'], { C: I.COAL, S: I.STICK }, B.TORCH, 4);          // coal on a stick: four torches
  shaped(['S S', 'SSS', 'S S'], { S: I.STICK }, B.LADDER, 3);          // seven sticks: three ladders
  shapeless([I.LANTERN, I.COAL], I.LANTERN, 1);                       // refill a lantern that has run down
  shaped(['F', 'S', 'E'], { F: I.FLINT, S: I.STICK, E: I.FEATHER }, I.ARROW, 4);
  shaped(['SS', 'SS'], { S: B.SAND }, B.SANDSTONE, 1);
  shaped(['DD', 'DD'], { D: B.DUSKSTONE }, B.DUSK_BRICKS, 4);
  shapeless([B.COBBLE, PL(P.FERN)], B.MOSSY_COBBLE, 1);
  shapeless([B.STONE_BRICKS, PL(P.FERN)], B.MOSSY_STONE_BRICKS, 1);
  for (const [unit, block] of [[I.IRON_INGOT, B.IRON_BLOCK], [I.GOLD_INGOT, B.GOLD_BLOCK], [I.DIAMOND, B.DIAMOND_BLOCK], [I.COAL, B.COAL_BLOCK], [I.JADE, B.JADE_BLOCK]]) {
    shaped(['MMM', 'MMM', 'MMM'], { M: unit }, block, 1);
    shapeless([block], unit, 9);
  }
  shaped(['NNN', 'NNN', 'NNN'], { N: I.GOLD_NUGGET }, I.GOLD_INGOT, 1);
  shapeless([I.GOLD_INGOT], I.GOLD_NUGGET, 9);

  function shapedMatches(r, cells, x0, y0, w, h, mirror) {
    for (let y = 0; y < h; y++) {
      const row = r.rows[y];
      for (let x = 0; x < w; x++) {
        const ch = row.charAt(mirror ? w - 1 - x : x) || ' ';
        const cell = cells[(y0 + y) * 3 + (x0 + x)];
        if (ch === ' ') { if (cell) return false; } else if (!cell || !matches(r.key[ch], cell.id)) return false;
      }
    }
    return true;
  }
  /** `cells` = 9 stacks (3x3, row-major, null = empty). Returns the result { id, count } or null. */
  function find(cells) {
    const ids = [];
    let minX = 3, minY = 3, maxX = -1, maxY = -1;
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
      const s = cells[y * 3 + x];
      if (!s) continue;
      ids.push(s.id);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    if (!ids.length) return null;
    const w = maxX - minX + 1, h = maxY - minY + 1;
    for (const r of recipes) {
      if (r.list) {
        if (r.list.length !== ids.length) continue;
        const pool = ids.slice();
        let ok = true;
        for (const spec of r.list) {
          const k = pool.findIndex((id) => matches(spec, id));
          if (k < 0) { ok = false; break; }
          pool.splice(k, 1);
        }
        if (ok) return { id: r.out, count: r.count };
      } else if (r.w === w && r.h === h) {
        if (shapedMatches(r, cells, minX, minY, w, h, false) || shapedMatches(r, cells, minX, minY, w, h, true)) return { id: r.out, count: r.count };
      }
    }
    return null;
  }

  // ----------------------------------------------------------------- smelting
  const SMELT = new Map([[I.RAW_IRON, I.IRON_INGOT], [I.EMBER_SCRAP, I.EMBER_INGOT], [B.COBBLE, B.STONE], [B.MOSSY_COBBLE, B.STONE], [B.SAND, B.GLASS], [B.CLAY, B.BRICKS],
    [I.RAW_GOLD, I.GOLD_INGOT], [I.RAW_MEAT, I.COOKED_MEAT], [B.STONE, B.SMOOTH_STONE]]);
  const FUEL = new Map([[I.COAL, 80], [B.COAL_BLOCK, 720], [B.OAK_LOG, 15], [B.BIRCH_LOG, 15], [B.SPRUCE_LOG, 15], [B.PLANKS, 15], [B.BIRCH_PLANKS, 15],
    [B.SPRUCE_PLANKS, 15], [B.CRAFTING_TABLE, 15], [B.CHEST, 15], [B.BOOKSHELF, 15], [B.SCAFFOLD, 5], [I.STICK, 5], [B.HAY_BALE, 10], [I.BOW, 15], [I.BOAT, 20]]);
  const SMELT_SECONDS = 8;

  /** One furnace: slots[0] input, slots[1] fuel, slots[2] output. burn = seconds of fire left. */
  class Furnace {
    constructor() { this.slots = [null, null, null]; this.burn = 0; this.burnMax = 0; this.prog = 0; }
    result() { const s = this.slots[0]; return s ? SMELT.get(s.id) : undefined; }
    canSmelt() {
      const r = this.result();
      if (r === undefined) return false;
      const o = this.slots[2];
      return !o || (o.id === r && o.count < Items.get(r).max);
    }
    update(dt) {
      const can = this.canSmelt();
      if (this.burn <= 0 && can) {
        const f = this.slots[1];
        if (f && FUEL.has(f.id)) { this.burn = this.burnMax = FUEL.get(f.id); if (--f.count <= 0) this.slots[1] = null; }
      }
      if (this.burn > 0) {
        this.burn = Math.max(0, this.burn - dt);
        if (can) {
          this.prog += dt;
          if (this.prog >= SMELT_SECONDS) {
            this.prog -= SMELT_SECONDS;
            const r = this.result(), inp = this.slots[0], out = this.slots[2];
            if (--inp.count <= 0) this.slots[0] = null;
            if (out) out.count++; else this.slots[2] = { id: r, count: 1 };
          }
        } else this.prog = Math.max(0, this.prog - dt * 2);
      } else this.prog = Math.max(0, this.prog - dt * 2);
    }
    serialize() { return { s: this.slots.map((s) => (s ? [s.id, s.count] : 0)), b: this.burn, m: this.burnMax, p: this.prog }; }
    static from(d) {
      const f = new Furnace();
      if (d && Array.isArray(d.s)) d.s.slice(0, 3).forEach((s, i) => { if (s && Items.get(s[0])) f.slots[i] = { id: s[0], count: Math.max(1, s[1] | 0) }; });
      f.burn = Math.max(0, +d.b || 0); f.burnMax = Math.max(0, +d.m || 0); f.prog = Math.max(0, +d.p || 0);
      return f;
    }
  }

  /** Every furnace placed in the world, keyed by block position. */
  const Furnaces = {
    map: new Map(),
    realm: 'meadow',                // furnaces in the other realms are keyed apart (same coordinates, different world)
    key(x, y, z) { return (this.realm === 'meadow' ? '' : this.realm + ':') + x + ',' + y + ',' + z; },
    at(x, y, z) { const k = this.key(x, y, z); let f = this.map.get(k); if (!f) this.map.set(k, (f = new Furnace())); return f; },
    /** Removes a furnace and returns what was inside it. */
    take(x, y, z) { const k = this.key(x, y, z), f = this.map.get(k); this.map.delete(k); return f ? f.slots.filter(Boolean) : []; },
    update(dt) { for (const f of this.map.values()) f.update(dt); },
    clear() { this.map.clear(); },
    serialize() { return Array.from(this.map.entries()).map(([k, f]) => [k, f.serialize()]); },
    deserialize(list) {
      this.map.clear();
      if (Array.isArray(list)) for (const e of list) if (Array.isArray(e) && typeof e[0] === 'string' && e[1]) this.map.set(e[0], Furnace.from(e[1]));
    }
  };

  OM.Crafting = { recipes, find, mining, dropFor, dropsOf, weaponDamage, TIERS, KINDS, toolId, GROUP: G, SMELT, FUEL, SMELT_SECONDS, Furnace,
    ARMOR_TIERS, armorId, armorReduction, HOE0 };
  OM.Furnaces = Furnaces;
})();
