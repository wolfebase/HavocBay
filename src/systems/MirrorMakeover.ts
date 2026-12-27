import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { LOOKS, SKIN_TONES, type Look } from '../entities/CharacterModel';

const X = -64, Z = -18;
const NEAR = 300;
const OFFER_R = 6;
const KEY = 'havocbay-mirror';
const MASK_KEY = 'havocbay-mask';
const HAIRS: (string | null)[] = [null, 'Hair_Buns', 'Hair_Buzzed', 'Hair_BuzzedFemale', 'Hair_Long', 'Hair_SimpleParted'];
const TOPS = [0xe9e9ea, 0x2f4a6d, 0x8a2f2f, 0x2e6b4a, 0xd9b24a, 0x3a3a40, 0xc9c0b0, 0x6b4fa0, 0xe07a3a, 0x4aa3b8, 0xb85a7a, 0x20242b, 0x7f8c4a, 0xf1e3c4, 0xff7a59, 0x35c1c9];
const hex = (v: number) => '#' + v.toString(16).padStart(6, '0');

type RowKey = 'hair' | 'skin' | 'top' | 'mask';
interface RowState { value: string; dot: string; price: string; }

function isColor(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }

function saneLook(raw: unknown): Look | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const base: Look = { ...LOOKS.player, jacket: null, hat: null, shades: false, face: null };
  if (isColor(r.skin)) base.skin = r.skin;
  if (typeof r.hair === 'string' || r.hair === null) base.hair = r.hair;
  if (isColor(r.hairColor)) base.hairColor = r.hairColor;
  if (typeof r.beard === 'boolean') base.beard = r.beard;
  if (isColor(r.top)) base.top = r.top;
  if (isColor(r.bottom)) base.bottom = r.bottom;
  if (r.shoes === null || isColor(r.shoes)) base.shoes = r.shoes;
  if (r.sleeves === 'none' || r.sleeves === 'short' || r.sleeves === 'long') base.sleeves = r.sleeves;
  if (r.legs === 'long' || r.legs === 'shorts') base.legs = r.legs;
  if (r.hat === null || r.hat === 'cap' || r.hat === 'beanie') base.hat = r.hat;
  if (typeof r.shades === 'boolean') base.shades = r.shades;
  if (r.face === 'bandana' || r.face === 'mask' || r.face === null) base.face = r.face;
  if (isColor(r.accColor)) base.accColor = r.accColor;
  return base;
}

/**
 * Mirror Makeover: a vanity mirror on the west edge of Crown Heights plaza (-64, -18).
 * An interact offer opens one tap-row panel in hud 'bc': hair, skin, shirt
 * colour and mask on/off. Hair/skin/shirt re-skin the player through
 * player.applyLook() (CharacterCreator exposes no public Look setter, only
 * open()/debug(); its boot look is preserved via the model's public `look`).
 * Each look row costs PAY.petty once per in-game day (06:00 wrap); the look
 * and paid flags persist in localStorage 'havocbay-mirror' and are re-applied
 * on boot so a reload keeps the new face. The mask row delegates to
 * game.wardrobeMasks when present (real mask, heat discount, its own price),
 * otherwise toggles the Look face mask locally for PAY.petty once per day.
 */
export class MirrorMakeover implements System {
  static anchor = { x: X, z: Z, r: 90 };
  private game: Game;
  private group = new THREE.Group();
  private ring: InstHandle;
  private glass: THREE.MeshStandardMaterial;
  private panel: HTMLDivElement;
  private rows!: Record<RowKey, { val: HTMLSpanElement; dot: HTMLSpanElement; price: HTMLSpanElement; root: HTMLDivElement }>;
  private look: Look;
  private daySeq = 0;
  private prevTod = -1;
  private lastDay = -1e9;
  private paidDay: Partial<Record<RowKey, number>> = {};
  private open = false;
  private restored = false;
  private changed = false;
  private disposed = false;
  private blip = { x: X, z: Z, color: '#ff8ad8', size: 9 };

  constructor(game: Game) {
    this.game = game;
    (game as any).mirrorMakeover = this;
    this.group.name = 'mirror-makeover';
    game.gfx.scene.add(this.group);
    this.look = { ...LOOKS.player, jacket: null, hat: null, shades: false, face: null };
    this.glass = mats.unique({ color: 0xbfe6ff, roughness: 0.08, metalness: 0.9, emissive: 0x88ccff, emissiveIntensity: 0.35 });
    this.build();
    this.ring = inst.add('ring', { x: X, y: 0.06, z: Z, scale: 2.4, color: 0xff8ad8, owner: this.group });
    this.panel = this.buildPanel();
    this.load();
    if (this.restored) this.applyLook();
    try {
      game.player.character.whenReady.then(() => {
        if (!this.disposed && !this.changed && this.restored) this.applyLook();
      }).catch(() => { /* model failed: panel still works via applyLook queue */ });
    } catch { /* player not ready: constructor apply already queued */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const m = new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z);
      g.applyMatrix4(m);
      parts.push(g);
    };
    add(0.1, 1.9, 1.5, X, 1.35, Z);            // dark wood frame
    add(0.5, 0.08, 1.3, X + 0.25, 0.04, Z);    // base
    add(0.09, 0.9, 0.09, X + 0.3, 0.55, Z - 0.7); // stool legs
    add(0.09, 0.9, 0.09, X + 0.3, 0.55, Z + 0.7);
    add(0.4, 0.07, 0.8, X + 0.3, 1.0, Z);      // stool seat
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3d2a18, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 1.65), this.glass);
    glass.rotation.y = Math.PI / 2; glass.position.set(X + 0.06, 1.35, Z);
    glass.castShadow = false;
    glass.matrixAutoUpdate = false; glass.updateMatrix();
    this.group.add(glass);
  }

  private buildPanel(): HTMLDivElement {
    const panel = document.createElement('div');
    panel.style.cssText = 'width:min(380px,86vw);box-sizing:border-box;padding:12px 14px;color:#fff;font-family:Rajdhani,sans-serif;background:rgba(12,12,18,.82);border:1px solid rgba(255,138,216,.55);border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.5);pointer-events:auto;display:none';
    const title = document.createElement('div');
    title.textContent = 'MIRROR MAKEOVER';
    title.style.cssText = 'font:700 18px Rajdhani,sans-serif;letter-spacing:3px;color:#ff8ad8;margin-bottom:2px';
    const sub = document.createElement('div');
    sub.textContent = 'Tap a row to change - first change per row each day costs 40 dollars, then free.';
    sub.style.cssText = 'font-size:12px;opacity:.7;margin-bottom:8px';
    panel.append(title, sub);
    const mk = (key: RowKey, label: string): HTMLDivElement => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:5px 6px;border-top:1px solid rgba(255,255,255,.12)';
      const name = document.createElement('span');
      name.textContent = label;
      name.style.cssText = 'flex:0 0 86px;font-weight:700;letter-spacing:1px;font-size:14px';
      const prev = document.createElement('button');
      prev.textContent = '<';
      const next = document.createElement('button');
      next.textContent = '>';
      const btnCss = 'flex:0 0 34px;height:30px;font:700 16px Rajdhani,sans-serif;color:#fff;background:rgba(255,138,216,.18);border:1px solid rgba(255,138,216,.6);border-radius:6px;cursor:pointer';
      prev.style.cssText = btnCss; next.style.cssText = btnCss;
      const dot = document.createElement('span');
      dot.style.cssText = 'width:14px;height:14px;border-radius:50%;border:1px solid rgba(255,255,255,.6);flex:0 0 14px';
      const val = document.createElement('span');
      val.style.cssText = 'flex:1;font-weight:700;letter-spacing:1px;font-size:14px';
      const price = document.createElement('span');
      price.style.cssText = 'flex:0 0 auto;font-size:12px;color:#ffd98a';
      row.append(name, prev, dot, val, next, price);
      prev.addEventListener('click', () => this.step(key, -1));
      next.addEventListener('click', () => this.step(key, 1));
      val.addEventListener('click', () => this.step(key, 1));
      panel.appendChild(row);
      return row;
    };
    const hairRow = mk('hair', 'HAIR');
    const skinRow = mk('skin', 'SKIN');
    const topRow = mk('top', 'SHIRT');
    const maskRow = mk('mask', 'MASK');
    const close = document.createElement('button');
    close.textContent = 'Close mirror';
    close.style.cssText = 'margin-top:10px;width:100%;height:32px;font:700 14px Rajdhani,sans-serif;letter-spacing:1px;color:#fff;background:rgba(255,138,216,.22);border:1px solid rgba(255,138,216,.6);border-radius:6px;cursor:pointer';
    close.addEventListener('click', () => this.close());
    panel.appendChild(close);
    try { this.game.hud.region('bc').appendChild(panel); } catch { document.body.appendChild(panel); }
    const grab = (el: HTMLDivElement) => ({ val: el.children[3] as HTMLSpanElement, dot: el.children[2] as HTMLSpanElement, price: el.children[5] as HTMLSpanElement, root: el });
    this.rows = { hair: grab(hairRow), skin: grab(skinRow), top: grab(topRow), mask: grab(maskRow) };
    return panel;
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { look?: unknown; daySeq?: number; paidDay?: Partial<Record<RowKey, number>> };
      const lk = saneLook(s.look);
      if (lk) { this.look = lk; this.restored = true; }
      if (typeof s.daySeq === 'number') this.daySeq = s.daySeq;
      if (s.paidDay && typeof s.paidDay === 'object') this.paidDay = s.paidDay;
    } catch { /* first run */ }
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ look: this.look, daySeq: this.daySeq, paidDay: this.paidDay }));
    } catch { /* private mode */ }
    // Also keep the profile look in sync so CharacterCreator / boot wear uses it.
    try {
      const saved = (this.game as any).profile?.get?.('player', 'look', null) as { body?: unknown } | null;
      (this.game as any).profile?.set?.('player', 'look', { body: saved?.body === 'woman' ? 'woman' : 'man', look: { ...this.look, jacket: null } });
    } catch { /* profile optional */ }
  }

  private applyLook() {
    try { this.game.player.applyLook({ ...this.look }); } catch { /* model not ready: queued */ }
  }

  private syncFromModel() {
    // Preserve everything the player already wears; only our four rows change.
    try {
      const cur = this.game.player.character.look;
      if (cur) this.look = { ...cur };
    } catch { /* keep current */ }
    const wm = (this.game as any).wardrobeMasks;
    if (wm && typeof wm.isMasked === 'function') {
      if (wm.isMasked() && this.look.face !== 'mask') this.look.face = 'mask';
      if (!wm.isMasked() && this.look.face === 'mask' && this.restored) { /* keep local face until toggled */ }
    }
  }

  private charge(key: RowKey, price: number): boolean {
    if (this.paidDay[key] === this.daySeq) return true;
    if (this.game.player.cash < price) {
      this.game.hud.toast('NOT ENOUGH CASH', `${price} dollars needed`);
      return false;
    }
    this.game.bus.emit('cash', { amount: -price, reason: 'mirror makeover' });
    this.paidDay[key] = this.daySeq;
    return true;
  }

  private step(key: RowKey, d: number) {
    if (this.disposed || !this.open) return;
    if ((this.game as any).creator?.isOpen) { this.game.hud.toast('CREATOR OPEN', 'close the character creator first'); return; }
    if (key === 'mask') { this.toggleMask(); return; }
    const cycle = <T,>(a: readonly T[], cur: T): T => {
      const i = a.indexOf(cur);
      return a[(i < 0 ? 0 : i + d + a.length) % a.length];
    };
    if (key === 'hair') {
      const next = cycle(HAIRS, this.look.hair);
      if (next === this.look.hair && HAIRS.length > 1) return;
      if (!this.charge('hair', PAY.petty)) return;
      this.look.hair = next;
    } else if (key === 'skin') {
      const next = cycle(SKIN_TONES, this.look.skin as number);
      if (next === this.look.skin) return;
      if (!this.charge('skin', PAY.petty)) return;
      this.look.skin = next;
    } else {
      const next = cycle(TOPS, this.look.top as number);
      if (next === this.look.top) return;
      if (!this.charge('top', PAY.petty)) return;
      this.look.top = next;
    }
    this.changed = true;
    this.applyLook();
    this.save();
    this.refresh();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(X, 1.4, Z) });
  }

  private toggleMask() {
    const wm = (this.game as any).wardrobeMasks;
    if (wm && typeof wm.toggle === 'function') {
      const before = typeof wm.isMasked === 'function' ? wm.isMasked() : false;
      wm.toggle();
      const after = typeof wm.isMasked === 'function' ? wm.isMasked() : !before;
      this.look.face = after ? 'mask' : null;
      if (after) this.look.accColor = 0x14161a;
      this.changed = true;
      this.applyLook();
      this.save();
      this.refresh();
      return;
    }
    if (!this.charge('mask', PAY.petty)) return;
    const on = this.look.face !== 'mask';
    this.look.face = on ? 'mask' : null;
    if (on) this.look.accColor = 0x14161a;
    this.changed = true;
    this.applyLook();
    this.save();
    try { localStorage.setItem(MASK_KEY, JSON.stringify({ masked: on })); } catch { /* private mode */ }
    this.game.hud.toast(on ? 'MASKED' : 'UNMASKED', on ? 'face hidden at the mirror' : 'face is free again');
    this.refresh();
  }

  private rowState(key: RowKey): RowState {
    if (key === 'hair') return { value: this.look.hair === null ? 'NONE' : this.look.hair.replace('Hair_', '').toUpperCase(), dot: '', price: this.paidDay.hair === this.daySeq ? 'FREE' : `${PAY.petty} dollars` };
    if (key === 'skin') return { value: hex(this.look.skin as number), dot: hex(this.look.skin as number), price: this.paidDay.skin === this.daySeq ? 'FREE' : `${PAY.petty} dollars` };
    if (key === 'top') return { value: hex(this.look.top as number), dot: hex(this.look.top as number), price: this.paidDay.top === this.daySeq ? 'FREE' : `${PAY.petty} dollars` };
    const wm = (this.game as any).wardrobeMasks;
    const masked = (wm && typeof wm.isMasked === 'function') ? wm.isMasked() : this.look.face === 'mask';
    const price = wm && typeof wm.toggle === 'function' ? (masked ? 'FREE' : `${PAY.job} dollars`) : this.paidDay.mask === this.daySeq ? 'FREE' : `${PAY.petty} dollars`;
    return { value: masked ? 'ON' : 'OFF', dot: masked ? '#14161a' : '#8a8f96', price };
  }

  private refresh() {
    if (!this.panel) return;
    (Object.keys(this.rows) as RowKey[]).forEach((k) => {
      const r = this.rows[k], s = this.rowState(k);
      if (r.val.textContent !== s.value) r.val.textContent = s.value;
      if (r.price.textContent !== s.price) r.price.textContent = s.price;
      const bg = s.dot || 'transparent';
      if (r.dot.style.background !== bg) r.dot.style.background = bg;
    });
  }

  private openPanel() {
    if (this.open || this.disposed) return;
    if (this.game.dead || this.game.player.vehicle) return;
    if ((this.game as any).creator?.isOpen) return;
    this.syncFromModel();
    this.open = true;
    this.panel.style.display = '';
    this.refresh();
  }

  private close() {
    if (!this.open) return;
    this.open = false;
    this.panel.style.display = 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod >= 6 && this.prevTod >= 0 && this.prevTod < 6 && this.game.time - this.lastDay > 300) { this.lastDay = this.game.time; this.daySeq++; this.save(); }
    this.prevTod = tod;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - X) ** 2 + (cam.z - Z) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.open) this.close(); return; }
    this.glass.emissiveIntensity = 0.3 + Math.sin(this.game.time * 2.2) * 0.12;
    const p = this.game.player;
    if (this.open) {
      if (p.vehicle || this.game.dead || (p.position.x - X) ** 2 + (p.position.z - Z) ** 2 > 64) this.close();
      else return;
    }
    if (!this.game.started || this.game.dead || p.vehicle || (this.game as any).creator?.isOpen) return;
    if ((p.position.x - X) ** 2 + (p.position.z - Z) ** 2 < OFFER_R * OFFER_R) {
      (this.game as any).interact?.offer({
        id: 'mirror-makeover', x: X, y: 1.4, z: Z, r: OFFER_R, priority: 4,
        label: 'Mirror makeover - new face',
        act: () => this.openPanel(),
      });
      this.game.frameBlips.push(this.blip);
    }
  }

  busy() { return this.open; }

  debug() {
    return { active: true, visible: this.group.visible, panel: this.open, hair: this.look.hair, skin: this.look.skin, top: this.look.top, masked: this.look.face === 'mask', daySeq: this.daySeq, restored: this.restored };
  }

  dispose() {
    this.disposed = true;
    this.close();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glass.dispose();
    this.ring.remove();
    this.panel?.remove();
    delete (this.game as any).mirrorMakeover;
  }
}
