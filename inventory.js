/* Open Meadow — inventory.js
 * Inventory model (9 hotbar + 27 storage slots, stacks up to 64, tools that wear out) and its screens:
 *   - hotbar with icons, counts, durability bars, selection frame and item-name popup
 *   - inventory screen (E): click to pick up / place / swap / merge, right-click to split or place one,
 *     Shift+click to quick-move, 1-9 while hovering to swap with a hotbar slot, trash slot, sort
 *   - crafting: a 2x2 grid in the inventory and a 3x3 grid at a crafting table, both with a result slot
 *     (the rules live in engine/crafting.js)
 *   - furnace screen: input / fuel / output slots with a flame and a progress arrow
 *   - four armour slots (inventory screen), a 27-slot chest screen and a villager trading screen
 *   - a recipe book listing every crafting and smelting recipe
 * The inventory never touches pointer lock itself; main.js owns that. */
(function () {
  'use strict';
  const OM = (window.OM = window.OM || {});
  const HOTBAR = 9, TOTAL = 36;
  // Where each grid's cells sit inside the 3x3 that the recipe matcher looks at.
  const GRID_CELLS = { inv: [0, 1, 3, 4], table: [0, 1, 2, 3, 4, 5, 6, 7, 8] };
  const TITLES = { inv: 'Inventory', table: 'Crafting Table', furnace: 'Furnace', chest: 'Chest', trade: 'Trading' };
  const ARMOR_NAMES = ['Head', 'Body', 'Legs', 'Feet'];

  const copy = (s, n) => { const c = { id: s.id, count: n === undefined ? s.count : n }; if (s.dmg) c.dmg = s.dmg; return c; };
  const encode = (s) => (s ? (s.dmg ? [s.id, s.count, s.dmg] : [s.id, s.count]) : 0);

  class Inventory {
    constructor(dom) {
      this.dom = dom;
      this.slots = new Array(TOTAL).fill(null);
      this.selected = 0;
      this.cursor = null;
      this.isOpen = false;
      this.mode = 'inv';                                     // 'inv' | 'table' | 'furnace' | 'chest' | 'trade'
      this.armor = [null, null, null, null];                 // head, body, legs, feet
      this.chest = null;                                     // the OM.Chests chest shown in chest mode
      this.trader = null;                                    // { profession, tip } in trade mode
      this.creative = false;                                 // creative mode: a picker with every item sits beside the inventory
      this.grids = { inv: new Array(4).fill(null), table: new Array(9).fill(null) };
      this.furnace = null;                                   // the OM.Crafting.Furnace shown in furnace mode
      this.hovered = null;                                   // { area, index } under the pointer
      this.onChange = null;
      this.notify = null;                                    // (text) => void, set by main.js
      this.nameTimer = 0;
      this.hotbarEls = [];
      this.els = { inv: new Array(TOTAL), craft: [], furn: [], result: null, armor: [], chest: [] };
      this.recipesBuilt = false;
      this.buildDOM();
      this.render();
    }

    // ------------------------------------------------------------ DOM
    makeSlot(area, index, extraClass) {
      const el = document.createElement('div');
      el.className = 'slot' + (extraClass ? ' ' + extraClass : '');
      el.dataset.area = area; el.dataset.index = String(index);
      this.decorate(el);
      return el;
    }
    /** Adds the icon / count / durability children every slot needs. */
    decorate(el) {
      if (!el.querySelector('.slot-icon')) {
        const img = document.createElement('img');
        img.className = 'slot-icon'; img.alt = ''; img.draggable = false;
        el.appendChild(img);
      }
      if (!el.querySelector('.slot-count')) {
        const cnt = document.createElement('span');
        cnt.className = 'slot-count';
        el.appendChild(cnt);
      }
      if (!el.querySelector('.slot-dur')) {
        const dur = document.createElement('div');
        dur.className = 'slot-dur'; dur.appendChild(document.createElement('i'));
        el.appendChild(dur);
      }
      return el;
    }
    buildDOM() {
      const d = this.dom;
      d.hotbar.innerHTML = '';
      for (let i = 0; i < HOTBAR; i++) {
        const el = this.makeSlot('inv', i, 'hotbar-slot');
        const key = document.createElement('span');
        key.className = 'slot-key'; key.textContent = String(i + 1);
        el.appendChild(key);
        d.hotbar.appendChild(el);
        this.hotbarEls.push(el);
      }
      d.main.innerHTML = ''; d.bar.innerHTML = '';
      for (let i = HOTBAR; i < TOTAL; i++) { const el = this.makeSlot('inv', i); d.main.appendChild(el); this.els.inv[i] = el; }
      for (let i = 0; i < HOTBAR; i++) { const el = this.makeSlot('inv', i); d.bar.appendChild(el); this.els.inv[i] = el; }
      this.decorate(d.cursor);
      if (d.craftResult) { d.craftResult.dataset.area = 'result'; d.craftResult.dataset.index = '0'; this.decorate(d.craftResult); this.els.result = d.craftResult; }
      if (d.armor) {
        d.armor.innerHTML = '';
        for (let i = 0; i < 4; i++) { const el = this.makeSlot('armor', i, 'armor-slot'); el.title = ARMOR_NAMES[i]; el.dataset.label = ARMOR_NAMES[i]; d.armor.appendChild(el); this.els.armor.push(el); }
      }
      if (d.chestGrid) {
        d.chestGrid.innerHTML = '';
        for (let i = 0; i < 27; i++) { const el = this.makeSlot('chest', i); d.chestGrid.appendChild(el); this.els.chest.push(el); }
      }
      if (d.tradeList) d.tradeList.addEventListener('click', (e) => {
        const b = e.target.closest('[data-offer]');
        if (b && this.isOpen && this.mode === 'trade') { e.preventDefault(); this.trade(Number(b.dataset.offer)); }
      });
      [d.furnIn, d.furnFuel, d.furnOut].forEach((el, i) => {
        if (!el) return;
        el.dataset.area = 'furn'; el.dataset.index = String(i);
        this.decorate(el);
        this.els.furn[i] = el;
      });

      d.screen.addEventListener('mousedown', (e) => {
        const el = e.target.closest('.slot');
        if (!el || !this.isOpen) return;
        e.preventDefault();
        if (el === d.trash) { if (this.cursor) { this.cursor = null; this.render(); } return; }
        if (!el.dataset.area) return;
        this.click(el.dataset.area, Number(el.dataset.index), e.button, e.shiftKey);
      });
      d.screen.addEventListener('contextmenu', (e) => e.preventDefault());
      d.screen.addEventListener('mousemove', (e) => this.moveCursor(e.clientX, e.clientY));
      d.screen.addEventListener('mouseover', (e) => {
        const el = e.target.closest('.slot');
        if (!el || !el.dataset.area) { this.hovered = null; this.showTooltip(null); return; }
        this.hovered = { area: el.dataset.area, index: Number(el.dataset.index) };
        this.showTooltip(this.stackAt(this.hovered.area, this.hovered.index), el);
      });
      d.screen.addEventListener('mouseleave', () => { this.hovered = null; this.showTooltip(null); });
      if (d.sortBtn) d.sortBtn.addEventListener('click', (e) => { e.preventDefault(); this.sort(); });
      if (d.creativePanel) {
        d.creativePanel.addEventListener('mousedown', (e) => {
          const el = e.target.closest('[data-item]');
          if (!el || !this.isOpen) return;
          e.preventDefault();
          this.pickCreative(Number(el.dataset.item), e.shiftKey, e.button === 2);
        });
        d.creativePanel.addEventListener('contextmenu', (e) => e.preventDefault());
        if (d.creativeSearch) d.creativeSearch.addEventListener('input', () => this.filterCreative(d.creativeSearch.value));
      }
      if (d.recipesBtn) d.recipesBtn.addEventListener('click', (e) => { e.preventDefault(); this.toggleRecipes(); });
    }
    buildCraftGrid() {
      const d = this.dom, n = this.mode === 'table' ? 9 : 4, side = n === 9 ? 3 : 2;
      d.craftGrid.innerHTML = '';
      d.craftGrid.style.gridTemplateColumns = `repeat(${side}, var(--slot))`;
      this.els.craft = [];
      for (let i = 0; i < n; i++) { const el = this.makeSlot('craft', i); d.craftGrid.appendChild(el); this.els.craft.push(el); }
    }
    moveCursor(x, y) {
      const c = this.dom.cursor;
      c.style.transform = `translate(${x - 26}px, ${y - 26}px)`;
    }
    elAt(h) {
      if (!h) return null;
      if (h.area === 'inv') return this.els.inv[h.index];
      if (h.area === 'craft') return this.els.craft[h.index];
      if (h.area === 'furn') return this.els.furn[h.index];
      if (h.area === 'armor') return this.els.armor[h.index];
      if (h.area === 'chest') return this.els.chest[h.index];
      return this.els.result;
    }
    showTooltip(stack, el) {
      const t = this.dom.tooltip;
      if (!stack || !el) { t.classList.remove('show'); return; }
      const def = OM.Items.get(stack.id);
      let text = def ? def.name : '';
      if (def && def.dur) text += `  ·  ${def.dur - (stack.dmg || 0)} / ${def.dur} uses left`;
      t.textContent = text;
      const r = el.getBoundingClientRect();
      t.style.left = `${r.left + r.width / 2}px`;
      t.style.top = `${r.top - 8}px`;
      t.classList.add('show');
    }
    renderSlot(el, stack) {
      if (!el) return;
      const img = el.querySelector('.slot-icon'), cnt = el.querySelector('.slot-count'), dur = el.querySelector('.slot-dur');
      if (stack) {
        const def = OM.Items.get(stack.id);
        if (img.dataset.id !== String(stack.id)) { img.src = def && def.icon ? def.icon : ''; img.dataset.id = String(stack.id); }
        img.style.visibility = 'visible';
        cnt.textContent = stack.count > 1 ? String(stack.count) : '';
        if (dur) {
          if (def && def.dur && stack.dmg > 0) {
            const f = Math.max(0, 1 - stack.dmg / def.dur), bar = dur.firstChild;
            dur.style.display = 'block';
            bar.style.width = (f * 100).toFixed(1) + '%';
            bar.style.background = `hsl(${Math.round(f * 118)}, 78%, 48%)`;
          } else dur.style.display = 'none';
        }
      } else {
        img.style.visibility = 'hidden';
        img.dataset.id = '';
        cnt.textContent = '';
        if (dur) dur.style.display = 'none';
      }
    }
    render() {
      for (let i = 0; i < HOTBAR; i++) {
        this.renderSlot(this.hotbarEls[i], this.slots[i]);
        this.hotbarEls[i].classList.toggle('selected', i === this.selected);
      }
      if (this.isOpen) {
        for (let i = 0; i < TOTAL; i++) this.renderSlot(this.els.inv[i], this.slots[i]);
        for (let i = 0; i < 4; i++) this.renderSlot(this.els.armor[i], this.armor[i]);
        if (this.mode === 'furnace') this.renderFurnace();
        else if (this.mode === 'chest') { for (let i = 0; i < 27; i++) this.renderSlot(this.els.chest[i], this.chest ? this.chest.slots[i] : null); }
        else if (this.mode === 'trade') this.renderTrades();
        else {
          const g = this.grid();
          for (let i = 0; i < g.length; i++) this.renderSlot(this.els.craft[i], g[i]);
          this.renderSlot(this.els.result, this.craftResult());
        }
      }
      const c = this.dom.cursor;
      if (this.cursor) { this.renderSlot(c, this.cursor); c.classList.add('show'); }
      else c.classList.remove('show');
      if (this.isOpen && this.hovered) this.showTooltip(this.stackAt(this.hovered.area, this.hovered.index), this.elAt(this.hovered));
      if (this.onChange) this.onChange();
    }
    renderFurnace() {
      const f = this.furnace;
      if (!f) return;
      for (let i = 0; i < 3; i++) this.renderSlot(this.els.furn[i], f.slots[i]);
      const flame = this.dom.furnFlame, prog = this.dom.furnProg;
      if (flame) flame.style.setProperty('--fill', f.burn > 0 && f.burnMax > 0 ? Math.min(1, f.burn / f.burnMax).toFixed(3) : '0');
      if (prog) prog.style.setProperty('--fill', Math.min(1, f.prog / OM.Crafting.SMELT_SECONDS).toFixed(3));
    }
    /** Called every frame by main.js: keeps an open furnace screen in step with the fire. */
    update() { if (this.isOpen && this.mode === 'furnace' && this.furnace) this.renderFurnace(); }

    // ------------------------------------------------------------ crafting model
    grid() { return this.grids[this.mode === 'table' ? 'table' : 'inv']; }
    craftResult() {
      if (this.mode !== 'inv' && this.mode !== 'table') return null;
      const cells = new Array(9).fill(null), map = GRID_CELLS[this.mode === 'table' ? 'table' : 'inv'];
      this.grid().forEach((s, i) => { cells[map[i]] = s; });
      return OM.Crafting.find(cells);
    }
    stackAt(area, i) {
      if (area === 'inv') return this.slots[i] || null;
      if (area === 'craft') return this.grid()[i] || null;
      if (area === 'furn') return this.furnace ? this.furnace.slots[i] || null : null;
      if (area === 'armor') return this.armor[i] || null;
      if (area === 'chest') return this.chest ? this.chest.slots[i] || null : null;
      if (area === 'result') return this.craftResult();
      return null;
    }
    put(area, i, s) {
      if (area === 'inv') this.slots[i] = s;
      else if (area === 'craft') this.grid()[i] = s;
      else if (area === 'furn' && this.furnace) this.furnace.slots[i] = s;
      else if (area === 'armor') this.armor[i] = s;
      else if (area === 'chest' && this.chest) this.chest.slots[i] = s;
    }
    /** Furnace slots only take what belongs there; armour slots only their own piece; the output slot only gives. */
    accepts(area, i, id) {
      if (area === 'furn') { const C = OM.Crafting; return i === 0 ? C.SMELT.has(id) : i === 1 ? C.FUEL.has(id) : false; }
      if (area === 'armor') { const d = OM.Items.get(id); return !!d && d.kind === 'armor' && d.slot === i; }
      return area !== 'result';
    }
    consumeGrid() {
      const g = this.grid();
      for (let i = 0; i < g.length; i++) if (g[i] && --g[i].count <= 0) g[i] = null;
    }
    /** Takes one result out of the grid: onto the cursor, or (shift) straight into the bag. */
    craftOne(toCursor) {
      const r = this.craftResult();
      if (!r) return false;
      const max = this.maxOf(r.id);
      if (toCursor) {
        const c = this.cursor;
        if (c) { if (c.id !== r.id || max <= 1 || c.count + r.count > max) return false; c.count += r.count; }
        else this.cursor = { id: r.id, count: r.count };
      } else {
        if (this.roomFor(r.id) < r.count) return false;
        this.addQuiet(r.id, r.count);
      }
      this.consumeGrid();
      return true;
    }
    clickResult(shift) {
      if (!this.craftResult()) return;
      if (shift) { let guard = 0; while (guard++ < 700 && this.craftOne(false)) { /* craft until the ingredients or the room run out */ } }
      else this.craftOne(true);
      this.render();
    }

    // ------------------------------------------------------------ model
    maxOf(id) { const d = OM.Items.get(id); return d ? d.max : 64; }
    roomFor(id) {
      const max = this.maxOf(id);
      let room = 0;
      for (const s of this.slots) room += !s ? max : s.id === id && !s.dmg ? Math.max(0, max - s.count) : 0;
      return room;
    }
    addQuiet(id, n) {
      if (!OM.Items.get(id) || n <= 0) return n;
      const max = this.maxOf(id);
      for (let i = 0; i < TOTAL && n > 0; i++) {
        const s = this.slots[i];
        if (s && s.id === id && !s.dmg && s.count < max) { const k = Math.min(n, max - s.count); s.count += k; n -= k; }
      }
      for (let i = 0; i < TOTAL && n > 0; i++) {
        if (!this.slots[i]) { const k = Math.min(n, max); this.slots[i] = { id, count: k }; n -= k; }
      }
      return n;
    }
    /** Adds items to the bag; returns how many did not fit. */
    add(id, n) { const left = this.addQuiet(id, n); this.render(); return left; }
    count(id) { let n = 0; for (const s of this.slots) if (s && s.id === id) n += s.count; return n; }
    selectedItem() { return this.slots[this.selected]; }
    consumeSelected(n) {
      const s = this.slots[this.selected];
      if (!s) return;
      s.count -= n;
      if (s.count <= 0) this.slots[this.selected] = null;
      this.render();
    }
    setSelected(id, count) { this.slots[this.selected] = id ? { id, count } : null; this.render(); }
    /** Wears the selected tool; returns true when it broke (and is gone). */
    damageSelected(n) {
      const s = this.slots[this.selected], def = s ? OM.Items.get(s.id) : null;
      if (!def || !def.dur) return false;
      s.dmg = (s.dmg || 0) + n;
      const broke = s.dmg >= def.dur;
      if (broke) this.slots[this.selected] = null;
      this.render();
      return broke;
    }
    /** Each worn piece takes `n` wear from a blow; returns the names of pieces that broke. */
    wearArmor(n) {
      const broke = [];
      for (let i = 0; i < 4; i++) {
        const s = this.armor[i], d = s ? OM.Items.get(s.id) : null;
        if (!d || !d.dur) continue;
        s.dmg = (s.dmg || 0) + n;
        if (s.dmg >= d.dur) { this.armor[i] = null; broke.push(d.name); }
      }
      if (broke.length || this.isOpen) this.render();
      return broke;
    }
    /** Right-clicking with an armour piece in hand puts it on (swapping with what was worn). */
    equipSelected() {
      const s = this.slots[this.selected], d = s ? OM.Items.get(s.id) : null;
      if (!d || d.kind !== 'armor') return false;
      this.slots[this.selected] = this.armor[d.slot];
      this.armor[d.slot] = s;
      this.render();
      return true;
    }
    select(i) {
      i = ((i % HOTBAR) + HOTBAR) % HOTBAR;
      if (i === this.selected) return;
      this.selected = i;
      this.render();
      this.flashName();
    }
    scroll(dir) { this.select(this.selected + (dir > 0 ? 1 : -1)); }
    flashName() {
      const s = this.slots[this.selected], el = this.dom.itemName;
      if (!el) return;
      const def = s ? OM.Items.get(s.id) : null;
      el.textContent = def ? def.name : '';
      el.classList.toggle('show', !!def);
      clearTimeout(this.nameTimer);
      this.nameTimer = setTimeout(() => el.classList.remove('show'), 1600);
    }
    /** Middle-click "pick block": select or fetch a matching stack. */
    pick(blockId) {
      const want = OM.Blocks.defs[blockId] && OM.Items.get(blockId) ? blockId : 0;
      if (!want) return;
      for (let i = 0; i < HOTBAR; i++) if (this.slots[i] && this.slots[i].id === want) { this.select(i); return; }
      for (let i = HOTBAR; i < TOTAL; i++) {
        if (this.slots[i] && this.slots[i].id === want) {
          const t = this.slots[this.selected];
          this.slots[this.selected] = this.slots[i]; this.slots[i] = t;
          this.render(); this.flashName();
          return;
        }
      }
    }

    // ------------------------------------------------------------ clicks
    click(area, i, button, shift) {
      if (area === 'result') { if (button === 0 || button === 2) this.clickResult(shift); return; }
      if (button === 0) this.leftClick(area, i, shift);
      else if (button === 2) this.rightClick(area, i);
    }
    leftClick(area, i, shift) {
      const s = this.stackAt(area, i), c = this.cursor;
      if (shift) { if (s) this.quickMove(area, i); return; }
      if (area === 'armor' && c && c.count > 1) return;
      if (area === 'furn' && i === 2) {                      // the furnace output only gives
        if (s && !c) { this.cursor = s; this.put(area, i, null); }
        else if (s && c && c.id === s.id && this.maxOf(c.id) > 1 && c.count + s.count <= this.maxOf(c.id)) { c.count += s.count; this.put(area, i, null); }
        this.render();
        return;
      }
      if (!c && s) { this.cursor = s; this.put(area, i, null); }
      else if (c && !s) { if (!this.accepts(area, i, c.id)) return; this.put(area, i, c); this.cursor = null; }
      else if (c && s) {
        if (!this.accepts(area, i, c.id)) return;
        if (c.id === s.id && this.maxOf(s.id) > 1) {
          const k = Math.min(c.count, this.maxOf(s.id) - s.count);
          s.count += k; c.count -= k;
          if (c.count <= 0) this.cursor = null;
        } else { this.put(area, i, c); this.cursor = s; }
      }
      this.render();
    }
    rightClick(area, i) {
      if (area === 'furn' && i === 2) { this.leftClick(area, i, false); return; }
      const s = this.stackAt(area, i), c = this.cursor;
      if (!c && s) {
        const k = Math.ceil(s.count / 2);
        this.cursor = copy(s, k);
        s.count -= k;
        if (s.count <= 0) this.put(area, i, null);
      } else if (c && !s) {
        if (!this.accepts(area, i, c.id)) return;
        this.put(area, i, copy(c, 1));
        if (--c.count <= 0) this.cursor = null;
      } else if (c && s && c.id === s.id && s.count < this.maxOf(s.id)) {
        s.count++;
        if (--c.count <= 0) this.cursor = null;
      }
      this.render();
    }
    moveInto(stack, from, to, arr) {
      const list = arr || this.slots, max = this.maxOf(stack.id);
      for (let i = from; i < to && stack.count > 0; i++) {
        const s = list[i];
        if (s && s.id === stack.id && !s.dmg && !stack.dmg && s.count < max) { const k = Math.min(stack.count, max - s.count); s.count += k; stack.count -= k; }
      }
      for (let i = from; i < to && stack.count > 0; i++) {
        if (!list[i]) { list[i] = copy(stack); stack.count = 0; }
      }
    }
    /** Moves a furnace-bound item (something to smelt, or fuel) from the bag into the open furnace. */
    toFurnace(i) {
      const s = this.slots[i], C = OM.Crafting, f = this.furnace;
      if (!s || !f) return false;
      const target = C.SMELT.has(s.id) ? 0 : C.FUEL.has(s.id) ? 1 : -1;
      if (target < 0) return false;
      const dst = f.slots[target];
      if (!dst) { f.slots[target] = s; this.slots[i] = null; }
      else if (dst.id === s.id) {
        const k = Math.min(s.count, this.maxOf(s.id) - dst.count);
        if (k > 0) { dst.count += k; s.count -= k; if (s.count <= 0) this.slots[i] = null; }
      } else return false;
      this.render();
      return true;
    }
    quickMove(area, i) {
      const s = this.stackAt(area, i);
      if (!s) return;
      if (area === 'inv') {
        if (this.mode === 'furnace' && this.toFurnace(i)) return;
        const d = OM.Items.get(s.id);
        if (this.mode === 'chest' && this.chest) {                       // bag -> chest
          this.slots[i] = null;
          this.moveInto(s, 0, 27, this.chest.slots);
          if (s.count > 0) this.slots[i] = s;
          this.render();
          return;
        }
        if (d && d.kind === 'armor' && !this.armor[d.slot]) { this.armor[d.slot] = s; this.slots[i] = null; this.render(); return; }
        this.slots[i] = null;
        if (i < HOTBAR) this.moveInto(s, HOTBAR, TOTAL); else this.moveInto(s, 0, HOTBAR);
        if (s.count > 0) {
          // nowhere to go: put the remainder back where it came from
          if (!this.slots[i]) this.slots[i] = s; else this.moveInto(s, 0, TOTAL);
        }
      } else {
        this.put(area, i, null);                             // crafting grid / furnace -> bag
        this.moveInto(s, HOTBAR, TOTAL);
        if (s.count > 0) this.moveInto(s, 0, HOTBAR);
        if (s.count > 0) this.put(area, i, s);
      }
      this.render();
    }
    swapWithHotbar(n) {
      const h = this.hovered;
      if (!h || n < 0 || n >= HOTBAR || h.area === 'result' || h.area === 'armor' || (h.area === 'inv' && h.index === n)) return;
      const a = this.stackAt(h.area, h.index), b = this.slots[n];
      if (b && !this.accepts(h.area, h.index, b.id)) return;
      this.put(h.area, h.index, b);
      this.slots[n] = a;
      this.render();
    }
    sort() {
      const keep = [], merged = new Map();
      for (let i = HOTBAR; i < TOTAL; i++) {
        const s = this.slots[i];
        this.slots[i] = null;
        if (!s) continue;
        if (this.maxOf(s.id) <= 1) keep.push(s); else merged.set(s.id, (merged.get(s.id) || 0) + s.count);
      }
      const ids = Array.from(merged.keys()).sort((a, b) => a - b);
      let k = HOTBAR;
      for (const id of ids) {
        let n = merged.get(id);
        const max = this.maxOf(id);
        while (n > 0 && k < TOTAL) { const c = Math.min(n, max); this.slots[k++] = { id, count: c }; n -= c; }
      }
      keep.sort((a, b) => a.id - b.id);
      for (const s of keep) { if (k < TOTAL) this.slots[k++] = s; else this.moveInto(s, 0, TOTAL); }
      this.render();
    }

    // ------------------------------------------------------------ creative picker
    buildCreative() {
      const d = this.dom;
      if (this.creativeBuilt || !d.creativeGrid) return;
      this.creativeBuilt = true;
      d.creativeGrid.innerHTML = '';
      for (const def of OM.Items.defs) {
        if (!def || !def.icon) continue;
        const el = document.createElement('div');
        el.className = 'citem'; el.dataset.item = String(def.id); el.dataset.name = def.name.toLowerCase(); el.title = def.name;
        const im = new Image(); im.src = def.icon; im.alt = ''; im.draggable = false; el.appendChild(im);
        d.creativeGrid.appendChild(el);
      }
    }
    filterCreative(q) {
      q = (q || '').trim().toLowerCase();
      for (const el of this.dom.creativeGrid.children) el.classList.toggle('hidden', !!q && el.dataset.name.indexOf(q) < 0);
    }
    /** Click: a full stack on the cursor (or one with right-click); Shift+click: a full stack straight into the bag. */
    pickCreative(id, shift, one) {
      const def = OM.Items.get(id);
      if (!def) return;
      const n = one ? 1 : def.max;
      if (shift) this.addQuiet(id, n);
      else if (this.cursor && this.cursor.id === id && def.max > 1) this.cursor.count = Math.min(def.max, this.cursor.count + n);
      else this.cursor = { id, count: n };
      this.render();
    }

    // ------------------------------------------------------------ trading
    renderTrades() {
      const d = this.dom, t = this.trader;
      if (!t || !d.tradeList) return;
      const prof = OM.Trades.TRADES[t.profession];
      if (!this.tradeBuilt) {
        this.tradeBuilt = true;
        d.tradeList.innerHTML = '';
        if (d.tradeTip) d.tradeTip.textContent = t.tip || '';
        const icon = (id, n) => {
          const def = OM.Items.get(id), w = document.createElement('span');
          w.className = 'toffer-item'; w.title = def.name;
          const im = new Image(); im.src = def.icon; im.alt = ''; im.draggable = false; w.appendChild(im);
          if (n > 1) { const c = document.createElement('b'); c.textContent = String(n); w.appendChild(c); }
          return w;
        };
        prof.offers.forEach((o, k) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'toffer'; b.dataset.offer = String(k);
          b.appendChild(icon(o[0], o[1]));
          const ar = document.createElement('span'); ar.className = 'rarrow'; ar.textContent = '→'; b.appendChild(ar);
          b.appendChild(icon(o[2], o[3]));
          const nm = document.createElement('span'); nm.className = 'toffer-name'; nm.textContent = OM.Items.get(o[2]).name; b.appendChild(nm);
          d.tradeList.appendChild(b);
        });
      }
      d.tradeList.querySelectorAll('[data-offer]').forEach((b) => {
        const o = prof.offers[Number(b.dataset.offer)];
        b.classList.toggle('poor', this.count(o[0]) < o[1]);
      });
    }
    /** Pays for and receives one offer; returns true if the trade happened. */
    trade(k) {
      const t = this.trader, o = t && OM.Trades.TRADES[t.profession].offers[k];
      if (!o) return false;
      if (this.count(o[0]) < o[1]) { if (this.notify) this.notify('You need ' + o[1] + ' ' + OM.Items.get(o[0]).name); return false; }
      if (this.roomFor(o[2]) < o[3] && this.count(o[0]) > o[1]) { if (this.notify) this.notify('Your bag is full'); return false; }
      this.removeItems(o[0], o[1]);
      const left = this.addQuiet(o[2], o[3]);
      if (left > 0 && this.notify) this.notify('Your bag is full — some of the goods were lost');
      this.render();
      return true;
    }
    /** Takes `n` of an item out of the bag (smallest stacks first). */
    removeItems(id, n) {
      for (let i = TOTAL - 1; i >= 0 && n > 0; i--) {
        const s = this.slots[i];
        if (!s || s.id !== id) continue;
        const k = Math.min(n, s.count);
        s.count -= k; n -= k;
        if (s.count <= 0) this.slots[i] = null;
      }
      return n === 0;
    }

    // ------------------------------------------------------------ recipe book
    toggleRecipes(force) {
      const d = this.dom;
      if (!d.recipePanel) return;
      const show = force === undefined ? d.recipePanel.classList.contains('hidden') : !!force;
      if (show && !this.recipesBuilt) this.buildRecipes();
      d.recipePanel.classList.toggle('hidden', !show);
      if (d.recipesBtn) d.recipesBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
    }
    buildRecipes() {
      const C = OM.Crafting, panel = this.dom.recipePanel;
      this.recipesBuilt = true;
      panel.innerHTML = '';
      const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
      const first = (spec) => (Array.isArray(spec) ? spec[0] : spec);
      const names = (spec) => (Array.isArray(spec) ? spec : [spec]).map((id) => OM.Items.get(id).name).join(' or ');
      const cell = (spec) => {
        const el = h('div', 'rcell'), d = OM.Items.get(first(spec));
        if (d && d.icon) { const im = new Image(); im.src = d.icon; im.alt = ''; im.draggable = false; el.appendChild(im); }
        el.title = names(spec);
        return el;
      };
      panel.appendChild(h('h2', null, 'Recipes'));
      panel.appendChild(h('p', 'muted', 'Make small things in the 2×2 grid of your inventory. Anything bigger needs a crafting table (3×3). Shaped recipes also work mirrored.'));
      panel.appendChild(h('div', 'inv-label', 'Crafting'));
      for (const r of C.recipes) {
        const row = h('div', 'recipe'), grid = h('div', 'rgrid');
        if (r.list) {
          grid.style.gridTemplateColumns = `repeat(${r.list.length}, 30px)`;
          r.list.forEach((spec) => grid.appendChild(cell(spec)));
        } else {
          grid.style.gridTemplateColumns = `repeat(${r.w}, 30px)`;
          for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
            const ch = r.rows[y].charAt(x) || ' ';
            grid.appendChild(ch === ' ' ? h('div', 'rcell empty') : cell(r.key[ch]));
          }
        }
        const out = cell(r.out);
        if (r.count > 1) out.appendChild(h('span', 'rcount', String(r.count)));
        row.appendChild(grid);
        row.appendChild(h('span', 'rarrow', '→'));
        row.appendChild(out);
        row.appendChild(h('div', 'rname', OM.Items.get(r.out).name + (!r.list && (r.w > 2 || r.h > 2) ? ' · table' : '')));
        panel.appendChild(row);
      }
      panel.appendChild(h('div', 'inv-label', 'Furnace (' + C.SMELT_SECONDS + ' s per item)'));
      for (const [from, to] of C.SMELT) {
        const row = h('div', 'recipe');
        row.appendChild(cell(from));
        row.appendChild(h('span', 'rarrow', '→'));
        row.appendChild(cell(to));
        row.appendChild(h('div', 'rname', OM.Items.get(from).name + ' → ' + OM.Items.get(to).name));
        panel.appendChild(row);
      }
      panel.appendChild(h('div', 'inv-label', 'Fuel (seconds of fire)'));
      const fuels = h('div', 'rfuels');
      for (const [id, secs] of C.FUEL) {
        const c = cell(id);
        c.title = OM.Items.get(id).name + ' — burns ' + secs + ' s';
        c.appendChild(h('span', 'rcount', String(secs)));
        fuels.appendChild(c);
      }
      panel.appendChild(fuels);
      panel.appendChild(h('p', 'muted', 'Tools: a better pickaxe digs deeper — wood and stone for coal and iron, iron for diamonds. Right-click a crafting table or furnace to use it.'));
    }

    // ------------------------------------------------------------ open/close
    /** mode: 'inv' (E), 'table' (crafting table), 'furnace' / 'chest' (pass the furnace or chest) or 'trade' (pass { profession, tip }). */
    open(mode, target) {
      if (this.isOpen) return;
      this.mode = mode === 'table' || ((mode === 'furnace' || mode === 'chest' || mode === 'trade') && target) ? mode : 'inv';
      this.furnace = this.mode === 'furnace' ? target : null;
      this.chest = this.mode === 'chest' ? target : null;
      this.trader = this.mode === 'trade' ? target : null;
      this.tradeBuilt = false;
      this.isOpen = true;
      const d = this.dom, m = this.mode;
      if (d.title) d.title.textContent = m === 'trade' && OM.Trades.TRADES[target.profession] ? OM.Trades.TRADES[target.profession].name : TITLES[m];
      d.craft.classList.toggle('hidden', m !== 'inv' && m !== 'table');
      d.furnace.classList.toggle('hidden', m !== 'furnace');
      if (d.chestArea) d.chestArea.classList.toggle('hidden', m !== 'chest');
      if (d.tradeArea) d.tradeArea.classList.toggle('hidden', m !== 'trade');
      if (d.armor) d.armor.classList.toggle('hidden', m !== 'inv');
      if (m === 'inv' || m === 'table') this.buildCraftGrid();
      if (d.creativePanel) {
        const showC = this.creative && m !== 'trade';
        if (showC) this.buildCreative();
        d.creativePanel.classList.toggle('hidden', !showC);
      }
      d.screen.classList.remove('hidden');
      this.render();
    }
    close() {
      if (!this.isOpen) return;
      // Ingredients go back to the bag; whatever does not fit stays in the grid / in the hand for next time.
      const crafting = this.mode === 'inv' || this.mode === 'table';
      if (crafting) {
        const g = this.grid();
        for (let i = 0; i < g.length; i++) { const s = g[i]; if (s) { this.moveInto(s, 0, TOTAL); if (s.count <= 0) g[i] = null; } }
      }
      const c = this.cursor;
      if (c) { this.moveInto(c, 0, TOTAL); if (c.count <= 0) this.cursor = null; }
      if (c && this.cursor && this.chest) { this.moveInto(c, 0, 27, this.chest.slots); if (c.count <= 0) this.cursor = null; }
      if (this.notify && (this.cursor || (crafting && this.grid().some(Boolean)))) this.notify('Your bag is full — some items stayed in the crafting grid or in your hand');
      this.isOpen = false;
      this.hovered = null;
      this.furnace = null; this.chest = null; this.trader = null;
      this.showTooltip(null);
      this.dom.screen.classList.add('hidden');
      this.render();
    }

    // ------------------------------------------------------------ persistence
    starterKit() {
      const B = OM.B, I = OM.I, P = OM.P;
      this.slots.fill(null);
      this.grids.inv.fill(null); this.grids.table.fill(null);
      this.cursor = null;
      this.armor = [null, null, null, null];
      const kit = [[B.PLANKS, 32], [B.COBBLE, 32], [B.GLASS, 16], [B.STONE_BRICKS, 24], [B.OAK_LOG, 12], [I.WATER_BUCKET, 1], [B.BRICKS, 16], [I.BREAD || (100 + P.POPPY), 6], [100 + P.DAISY, 6]];
      kit.forEach(([id, n], i) => { this.slots[i] = { id, count: n }; });
      this.selected = 0;
      this.render();
    }
    serialize() {
      return {
        slots: this.slots.map(encode), selected: this.selected,
        grids: { inv: this.grids.inv.map(encode), table: this.grids.table.map(encode) },
        cursor: encode(this.cursor), armor: this.armor.map(encode)
      };
    }
    decode(s) {
      if (!Array.isArray(s)) return null;
      const def = OM.Items.get(s[0]);
      if (!def) return null;
      const out = { id: s[0], count: Math.max(1, Math.min(def.max, s[1] | 0)) };
      if (def.dur && s[2] > 0) out.dmg = Math.min(def.dur - 1, s[2] | 0);
      return out;
    }
    deserialize(d) {
      if (!d || !Array.isArray(d.slots)) return false;
      this.slots = new Array(TOTAL).fill(null);
      d.slots.slice(0, TOTAL).forEach((s, i) => { this.slots[i] = this.decode(s); });
      this.selected = Math.max(0, Math.min(HOTBAR - 1, d.selected | 0));
      for (const key of ['inv', 'table']) {
        this.grids[key] = new Array(key === 'table' ? 9 : 4).fill(null);
        const saved = d.grids && Array.isArray(d.grids[key]) ? d.grids[key] : [];
        saved.slice(0, this.grids[key].length).forEach((s, i) => { this.grids[key][i] = this.decode(s); });
      }
      this.armor = [null, null, null, null];
      if (Array.isArray(d.armor)) d.armor.slice(0, 4).forEach((s, i) => { const st = this.decode(s), def = st && OM.Items.get(st.id); if (def && def.kind === 'armor' && def.slot === i) this.armor[i] = st; });
      this.cursor = this.decode(d.cursor);
      if (this.cursor) { this.moveInto(this.cursor, 0, TOTAL); if (this.cursor.count <= 0) this.cursor = null; }
      this.render();
      return true;
    }
  }

  OM.Inventory = Inventory;
})();
