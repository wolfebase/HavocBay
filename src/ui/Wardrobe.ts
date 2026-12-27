import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { interiorSpots } from '../world/Interiors';
import { ACCESSORIES, OUTFITS, Outfits, type OutfitState } from '../entities/Outfits';
import { hasInteract, offerOrLegacy } from '../systems/InteractCompat';

/** Changing-room trigger radius (m) around the clothing store's `changing` spot. */
const TRIGGER_R = 1.5;
/** a clothes change may drop one wanted star at most once per 5 minutes (game seconds) */
const WANTED_COOLDOWN = 300;

type Row = { kind: 'outfit' | 'acc' | 'none'; id: string; slot?: 'head' | 'eyes' | 'face'; name: string; price: number; sub: string };

/**
 * Walk-in clothing store changing room ("Thread & Tide"). Within 1.5 m of the store's `changing` spot: prompt "E - Change clothes",
 * opens a wardrobe panel with a live preview on the player model (the camera sits in the freest direction around the player; A/D rotate
 * the character). Keys: W/S select, Tab switches OUTFITS / ACCESSORIES, Enter buys / wears, A/D rotate, Esc / Backspace closes.
 * Persisted via Outfits (localStorage). Test hooks: game.wardrobe.open() / close(), game.player.setOutfit(id).
 * Gameplay: wearing a different look while no cop can see you and heat is up drops one star (max once per 5 min); a ski mask / bandana
 * trims heat from every later crime (witness reports) - see disguise().
 */
export class Wardrobe implements System {
  isOpen = false;
  private st: OutfitState = Outfits.load();
  private tab = 0;
  private sel = 0;
  private rows: Row[] = [];
  private root: HTMLDivElement;
  private promptEl: HTMLDivElement;
  private msg = '';
  private msgT = 0;
  private spot: [number, number, number, number] | null = null;
  private savedFacing = 0;
  private savedCamDist = 6.5;
  private savedCamPitch = 0.28;
  private rot = 0;
  private baseYaw = 0;
  private openedFrame = 0;
  private lastDrop = -1e9;
  private dirty = true;

  constructor(private game: Game) {
    (game as any).wardrobe = this;
    this.root = document.createElement('div');
    this.root.id = 'wardrobe';
    this.promptEl = document.createElement('div');
    this.promptEl.id = 'wr-prompt';
    this.promptEl.textContent = 'E — Change clothes';
    document.body.appendChild(this.root);
    document.body.appendChild(this.promptEl);
    const style = document.createElement('style');
    style.textContent = `
      #wr-prompt { position:fixed; left:50%; bottom:112px; transform:translateX(-50%); display:none; z-index:6; pointer-events:none; padding:3px 16px; font-family:var(--f-body, sans-serif); font-weight:700; font-size:var(--fs-m, 15px); color:#fff; background:var(--glass); border:1px solid var(--edge); border-radius:8px; box-shadow:var(--lift); text-shadow:0 2px 6px rgba(0,0,0,.85); }
      #wardrobe { position:fixed; right:3vw; top:50%; transform:translateY(-50%); width:min(380px, 36vw); display:none; z-index:60; pointer-events:auto; padding:14px 16px 12px; box-sizing:border-box; color:#fff; font-family:var(--f-body, sans-serif);
        background:var(--glass); border:1px solid var(--edge); border-radius:10px; box-shadow:var(--lift), 0 8px 30px rgba(0,0,0,.5); text-shadow:0 2px 6px rgba(0,0,0,.85); }
      #wardrobe.on { display:block; }
      @media (max-width: 899px), (max-height: 499px) {
        #wardrobe { top: calc(var(--hb-safe-t, 0px) + 96px); transform:none; max-height: calc(100dvh - var(--hb-safe-t, 0px) - var(--hb-safe-b, 0px) - 104px); overflow-y:auto; overscroll-behavior:contain; -webkit-overflow-scrolling:touch; }
        #wardrobe .wr-list { max-height:none; overflow:visible; }
      }
      #wardrobe .wr-title { font-family:var(--f-disp, 'Bebas Neue'); font-size:calc(var(--fs-l, 28px) * .8); letter-spacing:3px; line-height:1; color:var(--c-accent, #6cf); }
      #wardrobe .wr-sub { font-size:var(--fs-xs, 11px); opacity:.65; letter-spacing:1px; margin:2px 0 8px; }
      #wardrobe .wr-tabs { display:flex; gap:6px; margin-bottom:8px; }
      #wardrobe .wr-tab { flex:1; text-align:center; padding:4px 0; border:1px solid var(--edge); border-radius:6px; font-family:var(--f-disp, 'Bebas Neue'); letter-spacing:2px; font-size:calc(var(--fs-m, 15px) * 1.05); opacity:.55; cursor:pointer; }
      #wardrobe .wr-tab.on { opacity:1; background:rgba(108,204,255,.16); border-color:var(--c-accent, #6cf); }
      #wardrobe .wr-list { max-height:48vh; overflow:auto; scrollbar-width:thin; }
      #wardrobe .wr-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 9px; border-radius:6px; border:1px solid transparent; cursor:pointer; }
      #wardrobe .wr-row.sel { background:rgba(108,204,255,.14); border-color:var(--edge); }
      #wardrobe .wr-name { font-weight:700; letter-spacing:.5px; font-size:var(--fs-m, 15px); }
      #wardrobe .wr-blurb { font-size:var(--fs-xs, 11px); opacity:.6; }
      #wardrobe .wr-tag { font-family:var(--f-disp, 'Bebas Neue'); letter-spacing:1.5px; font-size:calc(var(--fs-m, 15px) * 1.05); white-space:nowrap; }
      #wardrobe .wr-price { color:var(--c-cash, #7dff8a); } #wardrobe .wr-price.no { color:#ff7a6a; }
      #wardrobe .wr-owned { color:#9ab; } #wardrobe .wr-worn { color:var(--c-gold, #ffd45a); }
      #wardrobe .wr-hdr { font-size:var(--fs-xs, 11px); letter-spacing:2px; opacity:.5; margin:6px 2px 2px; }
      #wardrobe .wr-foot { display:flex; justify-content:space-between; align-items:baseline; margin-top:9px; padding-top:7px; border-top:1px solid rgba(255,255,255,.12); }
      #wardrobe .wr-cash { font-family:var(--f-disp, 'Bebas Neue'); color:var(--c-cash, #7dff8a); font-size:calc(var(--fs-l, 28px) * .62); letter-spacing:1px; }
      #wardrobe .wr-msg { font-size:var(--fs-xs, 11px); letter-spacing:1px; color:var(--c-gold, #ffd45a); min-height:14px; }
      #wardrobe .wr-keys { font-size:var(--fs-xs, 11px); opacity:.55; margin-top:4px; letter-spacing:.5px; }`;
    document.head.appendChild(style);
    this.root.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tab],[data-row]');
      if (!t) return;
      if (t.dataset.tab !== undefined) { this.setTab(Number(t.dataset.tab)); return; }
      const i = Number(t.dataset.row);
      if (this.sel === i) this.activate(); else { this.sel = i; this.preview(); this.dirty = true; }
    });
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen || e.repeat) return;
      if (e.code === 'Escape' || e.code === 'Backspace') { e.preventDefault(); e.stopPropagation(); this.close(); }
    }, true);
    document.addEventListener('pointerlockchange', () => { if (this.isOpen && !document.pointerLockElement) this.close(); });
    // wear the saved outfit once the player model exists (applyLook queues until the GLB is ready)
    this.wear();
    // masked crimes are less reported: trim the heat the Wanted system just added for this crime
    game.bus.on('crime', (e) => {
      const k = Outfits.disguise(this.st);
      const w = game.wanted;
      if (k <= 0 || !w || w.heat <= 0) return;
      w.heat = Math.max(0, w.heat - e.heat * k);
      (w as any).refreshLevel?.();
    });
  }

  /** 0..1: how well the current look hides the player (ski mask 0.4, bandana 0.2); scales heat from new crimes */
  get disguise(): number { return Outfits.disguise(this.st); }
  get state(): OutfitState { return this.st; }
  /** Save.ts hooks: wardrobe state travels with the save slot */
  exportState(): OutfitState { return JSON.parse(JSON.stringify(this.st)); }
  importState(s: OutfitState) {
    if (!s || typeof s.outfit !== 'string' || !Array.isArray(s.owned) || !OUTFITS.some((o) => o.id === s.outfit)) return;
    this.st = { owned: s.owned.filter((x) => typeof x === 'string'), outfit: s.outfit, head: s.head, eyes: s.eyes, face: s.face };
    if (!this.st.owned.includes('street')) this.st.owned.push('street');
    Outfits.save(this.st);
    this.wear();
  }

  private findSpot(): [number, number, number, number] | null {
    if (this.spot) return this.spot;
    const e = interiorSpots().find((s) => /thread/i.test(s.name) && s.changing);
    if (e?.changing) this.spot = [e.changing[0], e.changing[1], e.changing[2], e.changing[3]];
    return this.spot;
  }

  // ------------------------------------------------------------------------------------------------ open / close
  /** Open the wardrobe (test hook: works anywhere; the in-world trigger is the store's changing room). */
  open() {
    const g = this.game, p = g.player;
    if (this.isOpen || p.vehicle || g.dead) return;
    this.isOpen = true;
    this.openedFrame = g.frame;
    this.tab = 0; this.sel = Math.max(0, OUTFITS.findIndex((o) => o.id === this.st.outfit));
    this.msg = ''; this.rot = 0;
    p.frozen = true;
    this.savedFacing = p.facing; this.savedCamDist = g.camDist; this.savedCamPitch = g.camPitch;
    g.input.locked = false; // keyboard-only UI: stop Weapons / Melee / mouse-look reacting while the pointer stays captured
    this.baseYaw = this.freestYaw();
    p.facing = this.baseYaw;
    g.input.consume('KeyE');
    this.buildRows();
    this.dirty = true;
    this.root.classList.add('on');
    this.promptEl.style.display = 'none';
    this.preview();
  }

  close() {
    if (!this.isOpen) return;
    const g = this.game;
    this.isOpen = false;
    this.root.classList.remove('on');
    g.player.frozen = false;
    g.player.facing = this.savedFacing;
    g.camDist = this.savedCamDist; g.camPitch = this.savedCamPitch;
    g.input.locked = document.pointerLockElement != null;
    this.wear();
  }

  /** camera direction (yaw, camera sits at +dir from the player) with the most free space, preferring the player's front */
  private freestYaw(): number {
    const g = this.game, p = g.player;
    const o = new THREE.Vector3(p.position.x, p.position.y + 1.4, p.position.z);
    let best = p.facing, bestScore = -1;
    for (let i = 0; i < 12; i++) {
      const yaw = p.facing + (i * Math.PI) / 6;
      const d = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
      const hit = g.world.castRay(new RAPIER.Ray(o, d), 3.2, true, undefined, undefined, undefined, undefined, (c) => { const b = c.parent(); return !b || b.isFixed(); });
      const free = hit ? hit.timeOfImpact : 3.2;
      const score = Math.min(free, 2.6) - 0.12 * Math.min(i, 12 - i); // prefer the front when it is roughly as free
      if (score > bestScore) { bestScore = score; best = yaw; }
    }
    return best;
  }

  // ------------------------------------------------------------------------------------------------ data
  private buildRows() {
    if (this.tab === 0) {
      this.rows = OUTFITS.map((o) => ({ kind: 'outfit', id: o.id, name: o.name, price: o.price, sub: o.blurb }));
    } else {
      this.rows = [
        { kind: 'none', id: 'head', slot: 'head', name: 'NO HAT', price: 0, sub: 'bare head' },
        ...ACCESSORIES.filter((a) => a.slot === 'head').map((a): Row => ({ kind: 'acc', id: a.id, slot: a.slot, name: a.name, price: a.price, sub: 'head' })),
        { kind: 'none', id: 'eyes', slot: 'eyes', name: 'NO GLASSES', price: 0, sub: 'eyes' },
        ...ACCESSORIES.filter((a) => a.slot === 'eyes').map((a): Row => ({ kind: 'acc', id: a.id, slot: a.slot, name: a.name, price: a.price, sub: 'eyes' })),
        { kind: 'none', id: 'face', slot: 'face', name: 'NO FACE COVER', price: 0, sub: 'face' },
        ...ACCESSORIES.filter((a) => a.slot === 'face').map((a): Row => ({ kind: 'acc', id: a.id, slot: a.slot, name: a.name, price: a.price, sub: 'face' })),
      ];
    }
    this.sel = Math.min(this.sel, this.rows.length - 1);
  }

  private setTab(t: number) {
    if (t === this.tab) return;
    this.tab = t; this.sel = t === 0 ? Math.max(0, OUTFITS.findIndex((o) => o.id === this.st.outfit)) : 0;
    this.buildRows(); this.preview(); this.dirty = true;
  }

  private isOwned(r: Row): boolean {
    if (r.kind === 'none') return true;
    if (r.kind === 'outfit') return this.st.owned.includes(r.id);
    return this.st.owned.includes('a:' + r.id);
  }
  private isWorn(r: Row): boolean {
    if (r.kind === 'outfit') return this.st.outfit === r.id;
    if (r.kind === 'none') return Outfits.slot(this.st, r.slot!) === undefined;
    return Outfits.slot(this.st, r.slot!) === r.id;
  }

  /** state the row would produce if worn */
  private stateFor(r: Row): OutfitState {
    const s: OutfitState = { ...this.st };
    if (r.kind === 'outfit') { s.outfit = r.id; s.head = s.eyes = s.face = undefined; }
    else if (r.kind === 'none') s[r.slot!] = 'none';
    else s[r.slot!] = r.id;
    return s;
  }

  private preview() {
    const r = this.rows[this.sel];
    if (r) this.game.player.applyLook(Outfits.look(this.stateFor(r)));
  }

  /** apply the persisted state to the player model */
  private wear() { this.game.player.applyLook(Outfits.look(this.st)); }

  private say(m: string) { this.msg = m; this.msgT = 3; this.dirty = true; }

  private activate() {
    const g = this.game, r = this.rows[this.sel];
    if (!r) return;
    const before = JSON.stringify([this.st.outfit, this.st.head, this.st.eyes, this.st.face]);
    if (!this.isOwned(r)) {
      if (g.player.cash < r.price) { this.say('NOT ENOUGH CASH'); return; }
      g.bus.emit('cash', { amount: -r.price, reason: 'clothing' });
      this.st.owned.push(r.kind === 'outfit' ? r.id : 'a:' + r.id);
      this.say(`BOUGHT ${r.name} · -$${r.price}`);
    } else this.say(this.isWorn(r) ? 'ALREADY WEARING THIS' : `WEARING ${r.name}`);
    this.st = this.stateFor(r);
    Outfits.save(this.st);
    this.wear();
    const after = JSON.stringify([this.st.outfit, this.st.head, this.st.eyes, this.st.face]);
    if (before !== after) this.onChanged();
    this.dirty = true;
  }

  /** Gameplay hook: a fresh look while no cop is watching shakes one star (max once per 5 min). */
  private onChanged() {
    const g = this.game, w = g.wanted;
    if (!w || w.level <= 0) return;
    if (g.time - this.lastDrop < WANTED_COOLDOWN) { this.say('LOOK CHANGED · COPS STILL ON THE LOOKOUT'); return; }
    const watched = w.units.some((u) => u.sees) || w.unseen < 3;
    if (watched) { this.say('A COP CAN SEE YOU — NO LUCK'); return; }
    this.lastDrop = g.time;
    const L = w.level;
    w.heat = L <= 1 ? 0 : (L - 1.8) * 100 + 10; // lowest heat that still reads as L-1 stars
    (w as any).refreshLevel?.();
    g.bus.emit('toast', { big: 'NEW LOOK', small: 'one star shaken off' });
  }

  // ------------------------------------------------------------------------------------------------ frame
  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    if (this.msgT > 0) { this.msgT -= dt; if (this.msgT <= 0) { this.msg = ''; this.dirty = true; } }
    if (!this.isOpen) {
      let near = false;
      const sp = this.findSpot();
      if (sp && g.started && !g.dead && !p.vehicle && g.timeScale > 0.5) {
        const dx = p.position.x - sp[0], dz = p.position.z - sp[2];
        near = dx * dx + dz * dz < TRIGGER_R * TRIGGER_R && Math.abs(p.position.y - sp[1]) < 2.5;
      }
      this.promptEl.style.display = near && !hasInteract(g) ? 'block' : 'none';
      if (near && sp && offerOrLegacy(g, { id: 'wardrobe', x: sp[0], y: sp[1], z: sp[2], r: TRIGGER_R, priority: 8, label: 'Change clothes', act: () => this.open() })) this.open();
      return;
    }
    // ---- open: keyboard UI + camera / character orbit
    if (g.timeScale < 0.05 || g.dead || p.vehicle) { this.close(); return; } // pause menu / death took over
    inp.locked = false;
    if (g.frame !== this.openedFrame) {
      if (inp.pressed('KeyW') || inp.pressed('ArrowUp')) this.move(-1);
      if (inp.pressed('KeyS') || inp.pressed('ArrowDown')) this.move(1);
      if (inp.pressed('Tab') || inp.pressed('KeyQ')) this.setTab(1 - this.tab);
      if (inp.pressed('Enter') || inp.pressed('NumpadEnter') || inp.pressed('KeyE')) this.activate();
    }
    const spin = inp.axis('KeyA', 'KeyD') + inp.axis('ArrowLeft', 'ArrowRight');
    this.rot += spin * 2.4 * dt;
    p.facing = this.baseYaw + this.rot;   // the camera sits at +baseYaw, so the character starts facing it
    g.camYaw = this.baseYaw; g.camPitch = 0.08; g.camDist = 4.4;
    if (this.dirty) this.render();
  }

  private move(d: number) {
    this.sel = (this.sel + d + this.rows.length) % this.rows.length;
    this.preview(); this.dirty = true;
  }

  private render() {
    this.dirty = false;
    const cash = this.game.player.cash;
    let h = `<div class="wr-title">THREAD & TIDE</div><div class="wr-sub">CHANGING ROOM</div>`;
    h += `<div class="wr-tabs"><div class="wr-tab${this.tab === 0 ? ' on' : ''}" data-tab="0">OUTFITS</div><div class="wr-tab${this.tab === 1 ? ' on' : ''}" data-tab="1">ACCESSORIES</div></div><div class="wr-list">`;
    let lastSlot = '';
    this.rows.forEach((r, i) => {
      if (this.tab === 1 && r.kind === 'none' && r.slot !== lastSlot) { lastSlot = r.slot!; h += `<div class="wr-hdr">${r.slot!.toUpperCase()}</div>`; }
      const owned = this.isOwned(r), worn = this.isWorn(r);
      const incl = r.kind === 'acc' && !owned && Outfits.slot({ ...this.st, [r.slot!]: undefined }, r.slot!) === r.id;
      const tag = worn ? '<span class="wr-tag wr-worn">WORN</span>' : owned || incl ? `<span class="wr-tag wr-owned">${incl ? 'INCLUDED' : r.price === 0 ? 'FREE' : 'OWNED'}</span>` : `<span class="wr-tag wr-price${cash < r.price ? ' no' : ''}">$${r.price}</span>`;
      h += `<div class="wr-row${i === this.sel ? ' sel' : ''}" data-row="${i}"><div><div class="wr-name">${r.name}</div><div class="wr-blurb">${r.sub}</div></div>${tag}</div>`;
    });
    h += `</div><div class="wr-foot"><div class="wr-cash">$${Math.floor(cash).toLocaleString()}</div><div class="wr-msg">${this.msg}</div></div>`;
    h += `<div class="wr-keys">W/S select · A/D rotate · TAB switch · ENTER buy / wear · ESC close</div>`;
    this.root.innerHTML = h;
  }
}
