/**
 * S83 — The lighthouse keeper's shift. Hollows the S8 striped tower in Beams.ts
 * at (-154, 1936) without rebuilding its exterior bands: a spiral stair
 * (0.22 m risers, 0.85 m treads) climbs ~22 m to a lamp gallery carrying a
 * keeper cabin — log desk, bunk, oil lamp, radio — around the lens pedestal.
 * The rotating beam itself stays Beams' (never a second cone).
 * DO: at night press E at the lamp switch for a 3-minute keeper shift — hit E
 * in the green zone 6 times on a sweeping timing bar, then hold E for 2 s at
 * the log desk for each of 4 passing boats. Completed shift pays 200-400
 * dollars; 3 misses or stepping away from a log ends it unpaid. Press E at
 * the radio for a 5-dollar weather report (+10 HP). Climb all hours.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';

const LH_X = -154, LH_Z = 1936;
const BANDS = 6, BAND_H = 3.4;
const BOATS = ['TIDE RUNNER', 'SALT PINE', 'GULL WING', 'HARBOUR LIGHT', 'PELICAN STAR', 'FORTUNA DAWN'];
const REPORTS = [
  'Clear skies, a light swell and a steady north wind for the bay tonight.',
  'Fog patches on the north shore, visibility fair, gusts easing after midnight.',
  'Rain squalls moving east, seas building — keep the beam sweeping.',
  'A calm, star-lit night. The fleet is running late and the harbour is quiet.',
];
const WOOD = 0x8a6a42, WOOD_D = 0x5a4022, STONE = 0x6e6a60, STONE_D = 0x4c4942, IRON = 0x2a2e34;
const BRASS = 0xc99a3f, CREAM = 0xe8dfc8, RED = 0xc8262c, NAVY = 0x1d3350, AMBER = 0xffc95a;

interface Shift { phase: 1 | 2; marker: number; dir: number; hits: number; misses: number; logs: number; hold: number; left: number; boat: number; }

export class RoomLighthouse implements System {
  private room!: Room;
  private gy = 2.2; // ground floor (city.heightAt at the tower)
  private top = 0; // gallery deck underside (lhY + 2.1 + 6 bands)
  private deckY = 0; // walkable gallery floor
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private keeper!: THREE.Group;
  private lens!: THREE.Group;
  private shift: Shift | null = null;
  private radioCd = 0;
  private visible = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).lighthouse = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(20,16,8,.94);border:1px solid #ffc95a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,201,90,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd98a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#ffc95a;position:absolute;top:0;left:0';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#241a08;border:1px solid #ffc95a;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try { const y = this.game.city.heightAt(LH_X, LH_Z); if (Number.isFinite(y)) this.gy = Math.max(0.4, y); } catch { /* fallback */ }
    this.top = this.gy + 2.1 + BANDS * BAND_H;
    this.deckY = this.top + 0.47;
    this.build();
  }

  debug() {
    return {
      active: !!this.shift, visible: this.visible, shift: this.shift ? (this.shift.phase === 1 ? 'sweep' : 'log') : '',
      hits: this.shift?.hits ?? 0, logs: this.shift?.logs ?? 0,
      x: LH_X, z: LH_Z, groundY: +this.gy.toFixed(1), deckY: +this.deckY.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private night() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 6; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private solidRot(x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.9));
  }

  private build() {
    const root = new THREE.Group(); root.name = 'lighthouse-root'; this.game.gfx.scene.add(root);
    const r = new Room('Lighthouse', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const y0 = this.gy + 0.12; // first interior floor top
    // Ground floor disc + central pole.
    k.prism(LH_X, this.gy, LH_Z, 2.45, 0.12, STONE, 18);
    k.prism(LH_X, y0, LH_Z, 0.35, this.deckY - y0, IRON, 10);
    r.solid(LH_X, y0, LH_Z, 0.35, (this.deckY - y0) / 2, 0.35);
    // Interior wall lining: 12 panels per band, tapering with the tower; band 0 leaves the north entry gap.
    for (let b = 0; b < BANDS; b++) {
      const r0 = 2.55 - (b / BANDS) * 0.7, r1 = 2.55 - ((b + 1) / BANDS) * 0.7;
      const yb = this.gy + 2.1 + b * BAND_H;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
        if (b === 0 && i === 0) continue; // north doorway passage
        const rr = (r0 + r1) / 2;
        k.boxC(LH_X + Math.cos(a) * rr, yb + BAND_H / 2, LH_Z + Math.sin(a) * rr,
          (2 * Math.PI * rr / 12) + 0.06, BAND_H, 0.08, b % 2 ? 0xd8cfbc : 0xc4b8a4, Math.PI / 2 - a);
        // glowing slit window on the cardinal faces of every other band
        if (b % 2 === 1 && (i === 0 || i === 3 || i === 6 || i === 9)) {
          k.boxC(LH_X + Math.cos(a) * (rr - 0.05), yb + 2.1, LH_Z + Math.sin(a) * (rr - 0.05), 0.55, 0.75, 0.03, 0xfff0c8, Math.PI / 2 - a, 0, 0, 1.6);
        }
      }
    }
    // Wall colliders: one rotated slab per face (skip the north entry face).
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      if (i === 0) continue;
      this.solidRot(LH_X + Math.cos(a) * 2.15, this.gy + 2.1 + (this.deckY - this.gy - 2.1) / 2, LH_Z + Math.sin(a) * 2.15,
        1.15, (this.deckY - this.gy - 2.1) / 2 + 0.6, 0.08, Math.PI / 2 - a);
    }
    // Spiral stair: 0.22 m risers around the pole, starting at the north entry.
    const n = Math.max(8, Math.ceil((this.deckY - y0) / 0.22));
    const rise = (this.deckY - y0) / n;
    const stepAngle = (Math.PI * 2) / 10; // 10 steps per turn, 0.85 m tread at r=1.35
    for (let s = 0; s < n; s++) {
      const a = -Math.PI / 2 - s * stepAngle;
      const x = LH_X + Math.cos(a) * 1.35, z = LH_Z + Math.sin(a) * 1.35, y = y0 + rise * (s + 1);
      k.boxC(x, y - 0.045, z, 0.95, 0.09, 0.95, s % 2 ? WOOD : WOOD_D, Math.PI / 2 - a);
      this.solidRot(x, y - 0.03, z, 0.48, 0.06, 0.48, Math.PI / 2 - a);
      if (s % 10 === 0) { // railing post at the outer edge of the first step of each turn
        const px = LH_X + Math.cos(a) * 1.82, pz = LH_Z + Math.sin(a) * 1.82;
        k.prism(px, y, pz, 0.045, 0.9, IRON, 6);
      }
    }
    // Lamp pools: ground floor, four turns up the stair, and the gallery.
    r.lamp(LH_X, y0 + 2.0, LH_Z, 3.2);
    for (const s of [20, 40, 60, 80]) {
      const a = -Math.PI / 2 - s * stepAngle;
      r.lamp(LH_X + Math.cos(a) * 1.35, y0 + rise * (s + 1) + 1.7, LH_Z + Math.sin(a) * 1.35, 3.0);
    }
    r.lamp(LH_X, this.deckY + 2.4, LH_Z, 4.0);
    r.lamp(LH_X - 1.6, this.deckY + 2.2, LH_Z + 1.2, 3.0);
    // Gallery deck + railing ring + ceiling disc.
    k.prism(LH_X, this.top + 0.35, LH_Z, 2.2, 0.12, STONE_D, 18);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      k.prism(LH_X + Math.cos(a) * 2.15, this.deckY, LH_Z + Math.sin(a) * 2.15, 0.05, 1.0, IRON, 6);
    }
    k.prism(LH_X, this.top + 3.0, LH_Z, 1.75, 0.12, NAVY, 14);
    const rail = new THREE.Mesh(new THREE.TorusGeometry(2.15, 0.05, 6, 28).rotateX(Math.PI / 2),
      mats.std({ color: IRON, metalness: 0.7, roughness: 0.4 }));
    rail.position.set(LH_X, this.deckY + 1.0, LH_Z); rail.name = 'lighthouse-railing'; r.group.add(rail);
    // Keeper cabin on the deck: log desk, bunk, radio, oil lamp.
    const desk = { x: LH_X - 1.55, z: LH_Z + 1.15 };
    k.box(desk.x, this.deckY, desk.z, 1.5, 1.0, 0.7, WOOD_D);
    k.box(desk.x, this.deckY + 1.0, desk.z, 1.6, 0.05, 0.8, WOOD);
    k.box(desk.x - 0.4, this.deckY + 1.05, desk.z, 0.55, 0.25, 0.4, CREAM, 0, 0.4);
    k.lump(desk.x + 0.45, this.deckY + 1.05, desk.z, 0.09, 0.1, 0.09, 0x3a5a72, 0, 1.2);
    r.solid(desk.x, this.deckY, desk.z, 0.75, 0.5, 0.35);
    const bunk = { x: LH_X + 1.5, z: LH_Z - 1.2 };
    k.box(bunk.x, this.deckY, bunk.z, 1.0, 0.4, 2.0, WOOD_D);
    k.box(bunk.x, this.deckY + 0.4, bunk.z, 0.92, 0.12, 1.92, 0x2a5a72);
    k.box(bunk.x, this.deckY + 0.4, bunk.z - 0.85, 0.92, 0.12, 0.4, CREAM);
    r.solid(bunk.x, this.deckY, bunk.z, 0.5, 0.2, 1.0);
    const radio = { x: LH_X - 1.55, z: LH_Z - 1.4 };
    k.box(radio.x, this.deckY, radio.z, 0.6, 0.7, 0.35, IRON);
    k.prism(radio.x + 0.25, this.deckY + 0.7, radio.z, 0.015, 0.9, BRASS, 5);
    k.lump(radio.x - 0.15, this.deckY + 0.72, radio.z, 0.07, 0.06, 0.07, 0x7dff9a, 0, 1.6);
    r.solid(radio.x, this.deckY, radio.z, 0.3, 0.35, 0.18);
    k.lump(LH_X + 0.9, this.deckY, LH_Z + 1.35, 0.12, 0.22, 0.12, AMBER, 0, 2.2);
    r.lamp(LH_X + 0.9, this.deckY + 0.35, LH_Z + 1.35, 2.2);
    // Lamp switch post (the shift starter).
    const sw = { x: LH_X + 1.55, z: LH_Z + 1.1 };
    k.prism(sw.x, this.deckY, sw.z, 0.07, 1.1, IRON, 6);
    k.lump(sw.x, this.deckY + 1.12, sw.z, 0.12, 0.1, 0.12, AMBER, 0, 1.8);
    r.solid(sw.x, this.deckY, sw.z, 0.07, 0.55, 0.07);
    // Lens pedestal (visual only — Beams owns the beam cone).
    k.prism(LH_X, this.deckY, LH_Z, 0.55, 0.7, STONE_D, 10);
    this.lens = new THREE.Group(); this.lens.position.set(LH_X, this.deckY + 1.45, LH_Z); this.lens.name = 'lighthouse-lens'; r.group.add(this.lens);
    const lensGlass = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 14),
      mats.std({ color: 0xfff2b0, emissive: AMBER, emissiveIntensity: 1.2, roughness: 0.15, metalness: 0.2 }));
    this.lens.add(lensGlass);
    for (const yy of [-0.45, 0.45]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.05, 6, 16).rotateX(Math.PI / 2),
        mats.std({ color: BRASS, metalness: 0.9, roughness: 0.25 }));
      ring.position.y = yy; this.lens.add(ring);
    }
    // Ground-floor dressing: barrel, crate, rope coil, lantern.
    k.prism(LH_X + 1.6, y0, LH_Z + 1.2, 0.38, 0.85, 0x6a4a2a, 10);
    k.box(LH_X - 1.6, y0, LH_Z + 1.3, 0.7, 0.7, 0.7, WOOD_D);
    k.prism(LH_X - 1.5, y0, LH_Z - 1.4, 0.4, 0.18, 0x9a8a6a, 10);
    k.lump(LH_X + 0.4, y0, LH_Z - 1.5, 0.12, 0.2, 0.12, AMBER, 0, 1.8);
    r.solid(LH_X + 1.6, y0, LH_Z + 1.2, 0.38, 0.43, 0.38);
    r.solid(LH_X - 1.6, y0, LH_Z + 1.3, 0.35, 0.35, 0.35);
    // Keeper figure at the log desk (idle sway in tickRoom).
    this.keeper = new THREE.Group(); this.keeper.name = 'lighthouse-keeper';
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.32, 1.35, 10),
      mats.std({ color: 0x2a4a72, roughness: 0.8 }));
    body.position.y = 0.68; this.keeper.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8),
      mats.std({ color: 0xe8c8a8, roughness: 0.7 }));
    head.position.y = 1.52; this.keeper.add(head);
    const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.14, 10),
      mats.std({ color: IRON, roughness: 0.6 }));
    hat.position.y = 1.72; this.keeper.add(hat);
    this.keeper.position.set(desk.x - 0.55, this.deckY, desk.z);
    this.keeper.rotation.y = Math.PI / 2; r.group.add(this.keeper);
    r.look(desk.x, this.deckY, desk.z, Math.PI / 2);
    r.door('swing', LH_X, this.gy, LH_Z - 5.2, 0, -1, 1.4, 2.4, doorMaterial(), 0x8a5a34);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(LH_X - 2.6, this.gy, LH_Z - 2.6),
      new THREE.Vector3(LH_X + 2.6, this.top + 3.4, LH_Z + 2.6),
      { x: desk.x, y: this.deckY, z: desk.z, yaw: Math.PI / 2 });
    // Exterior: door surround, platform, sign.
    const ex = new DressKit(256);
    ex.box(LH_X - 1.05, this.gy, LH_Z - 5.2, 0.5, 2.7, 0.5, STONE_D);
    ex.box(LH_X + 1.05, this.gy, LH_Z - 5.2, 0.5, 2.7, 0.5, STONE_D);
    ex.box(LH_X, this.gy + 2.7, LH_Z - 5.2, 2.6, 0.4, 0.5, STONE);
    ex.box(LH_X, this.gy - 0.02, LH_Z - 4.9, 3.2, 0.06, 1.6, STONE);
    ex.prism(LH_X - 2.2, this.gy, LH_Z - 4.6, 0.35, 0.85, 0x6a4a2a, 10);
    ex.prism(LH_X + 2.2, this.gy, LH_Z - 4.6, 0.35, 0.85, 0x6a4a2a, 10);
    ex.flush(r.ext, 'lighthouse-ext', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 72, (g) => {
      g.fillStyle = '#141820'; g.fillRect(0, 0, 640, 72);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffc95a'; g.shadowBlur = 14; g.fillStyle = '#ffe9b8'; g.fillText('HAVOC BAY LIGHTHOUSE', 320, 38);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.0, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 0.59), this.signMat);
    sign.position.set(LH_X, this.gy + 3.3, LH_Z - 5.55); sign.rotation.y = Math.PI; sign.name = 'lighthouse-sign'; r.ext.add(sign);
    r.impostor(glowPanel(LH_X, this.gy + 1.0, LH_Z - 5.25, 1.4, 2.4, 0.02, 0xffd9a0, 'lighthouse-impostor'));
  }

  private tickRoom(t: number, dt: number) {
    this.keeper.rotation.y = Math.PI / 2 + Math.sin(t * 0.7) * 0.14;
    this.lens.rotation.y = t * (Math.PI * 2 / 26); // same period as the Beams lighthouse cone
    const near = Math.hypot(this.game.player.position.x - LH_X, this.game.player.position.z - LH_Z) < 600;
    if (near) this.keeper.position.y = this.deckY + Math.abs(Math.sin(t * 0.7)) * 0.015;
    void dt;
  }

  private startShift() {
    this.shift = { phase: 1, marker: -1, dir: 1, hits: 0, misses: 0, logs: 0, hold: 0, left: 180, boat: Math.floor(Math.random() * BOATS.length) };
    this.pTitle.textContent = 'KEEPER SHIFT — SWEEP THE BEAM';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'KEEPER SHIFT STARTED', small: 'Press E in the green zone 6 times, then log 4 boats at the desk' });
  }

  private endShift(ok: boolean) {
    const s = this.shift; this.shift = null;
    this.panel.style.display = 'none';
    if (!s) return;
    if (ok) {
      const pay = Math.min(400, 200 + Math.floor((180 - s.left) * 1.5));
      this.game.bus.emit('cash', { amount: pay, reason: 'lighthouse keeper shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `Beam swept and 4 boats logged — paid ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The beam goes dark — no pay this night' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - LH_X, p.z - LH_Z);
    this.visible = this.room.group.visible;
    if (this.signMat) this.signMat.emissiveIntensity = 0.8 + this.game.gfx.night * 0.7;
    if (pd < 150) this.game.frameBlips.push({ x: LH_X, z: LH_Z, color: '#ffc95a' });
    if (this.shift && this.shift.phase === 2 && pd < 600) {
      const a = this.game.time * 0.12;
      this.game.frameBlips.push({ x: LH_X + Math.cos(a) * 70, z: LH_Z + Math.sin(a) * 70, color: '#7fe8ff' });
    }
    if (this.radioCd > 0) this.radioCd -= dt;
    if (this.shift) {
      const s = this.shift;
      if (pd > 600 || this.game.player.vehicle || !this.night()) { this.endShift(false); return; }
      s.left -= dt;
      if (s.left <= 0) { this.endShift(false); return; }
      const nearDesk = this.dist(LH_X - 1.55, LH_Z + 1.15) < 1.8 && Math.abs(p.y - this.deckY) < 1.6;
      if (s.phase === 1) {
        s.marker += dt * 1.5 * s.dir;
        if (s.marker > 1) { s.marker = 1; s.dir = -1; } else if (s.marker < -1) { s.marker = -1; s.dir = 1; }
        if (this.game.input.pressed('KeyE')) {
          if (Math.abs(s.marker) < 0.18) {
            s.hits++;
            this.game.bus.emit('toast', { big: `BEAM SWEPT ${s.hits}/6`, small: 'Keep the light turning' });
            if (s.hits >= 6) {
              s.phase = 2; s.hold = 0; s.boat = Math.floor(Math.random() * BOATS.length);
              this.pTitle.textContent = 'KEEPER SHIFT — LOG THE BOATS';
              this.game.bus.emit('toast', { big: 'LOG THE BOATS', small: `Hold E at the log desk for 2 s per boat — first: ${BOATS[s.boat]}` });
            }
          } else {
            s.misses++;
            this.game.bus.emit('toast', { big: 'MISSED THE ZONE', small: `${s.misses}/3 misses — hit E when the marker is in the green` });
            if (s.misses >= 3) { this.endShift(false); return; }
          }
        }
        this.pFill.style.width = `${(s.hits / 6) * 100}%`;
        const body = `SWEEP ${s.hits}/6 — marker ${s.marker.toFixed(2)} (green: -0.18 to 0.18) — ${Math.ceil(s.left)} s left`;
        if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      } else {
        if (nearDesk && this.game.input.down('KeyE')) {
          s.hold += dt;
          if (s.hold >= 2) {
            s.hold = 0; s.logs++;
            this.game.bus.emit('toast', { big: `LOGGED: ${BOATS[s.boat]}`, small: `${s.logs}/4 boats` });
            if (s.logs >= 4) { this.endShift(true); return; }
            s.boat = (s.boat + 1 + Math.floor(Math.random() * 2)) % BOATS.length;
          }
        } else s.hold = 0; // stepping away resets the log
        this.pFill.style.width = `${(s.hold / 2) * 100}%`;
        const body = `LOG ${s.logs}/4 — ${BOATS[s.boat]} — hold E at the desk (${s.hold.toFixed(1)}/2 s) — ${Math.ceil(s.left)} s left`;
        if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      }
      this.hint.style.opacity = '0';
      return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const nearSw = this.dist(LH_X + 1.55, LH_Z + 1.1) < 1.8 && Math.abs(p.y - this.deckY) < 1.6;
    const nearDesk = this.dist(LH_X - 1.55, LH_Z + 1.15) < 1.8 && Math.abs(p.y - this.deckY) < 1.8;
    const nearRadio = this.dist(LH_X - 1.55, LH_Z - 1.4) < 1.6 && Math.abs(p.y - this.deckY) < 1.6;
    this.hint.textContent = nearSw ? (this.night() ? 'E — Start the keeper shift (3 min, 200-400 dollars)' : 'LAMP SWITCH — night only (18:00-06:00)')
      : nearRadio ? 'E — Weather report · 5 dollars · +10 HP'
      : nearDesk ? 'Log desk — start the shift at the lamp switch'
      : pd < 12 ? 'LIGHTHOUSE — climb the spiral stair to the gallery' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearSw && this.night()) this.startShift();
    else if (nearRadio) {
      if (this.radioCd > 0) this.game.bus.emit('toast', { big: 'RADIO', small: 'The keeper is mid-report — wait a moment' });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'WEATHER REPORT', small: 'A report is 5 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -5, reason: 'lighthouse weather report' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.radioCd = 30;
        this.game.bus.emit('toast', { big: 'WEATHER REPORT', small: REPORTS[Math.floor(Math.random() * REPORTS.length)] });
      }
    }
  }
}
