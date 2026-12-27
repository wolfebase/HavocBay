/**
 * S691 - Wax Museum Warden: poses, dust, no touching.
 * Extends RoomWaxMuseum (real desk -199.2, -554.2, first 5 legends; falls back
 * to a 5-figure annex at (138, -70) when game.waxMuseum is absent). An
 * interact.offer at either desk starts a 3-minute warden shift: 5 blipped
 * figures in a shuffled order, hold to work 1 s to re-pose each for
 * PAY.petty, finishing clean pays PAY.job. A grabby visitor ped tries to
 * touch a figure (30% per re-pose, forced by the 4th) - hold to work 1 s
 * to escort them off or lose that figure. One blip, one ped, idle when no
 * shift is live. Hours 10:00-21:00, like the museum itself.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const SHIFT_SECONDS = 180;
const HOLD = 1;
const GRAB_WINDOW = 18;
const NEAR = 300;
const COUNT = 5;
const FB_X = 138, FB_Z = -70;
const FB_OFF: [number, number][] = [[-8, 0], [-4, 0], [0, 0], [4, 0], [8, 0]];
const COATS = [0x2a6ab8, 0xd83a3a, 0x9a4ad8, 0x2e8a6a, 0x7a4a22];
const POSES = [0, Math.PI / 2, Math.PI, -Math.PI / 2];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
function partAt(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, dx: number, y: number, dz: number, yaw: number, ox: number, oz: number) {
  if (yaw) g.rotateY(yaw);
  g.translate(ox + dx, y, oz + dz);
  list.push(tint(g.toNonIndexed(), hex));
}

export class WaxMuseumWarden implements System {
  static anchor = { x: FB_X, z: FB_Z, r: 320 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: FB_X, z: FB_Z, color: '#ff9fe4', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private site: 'real' | 'fallback' = 'fallback';
  private deskX = FB_X;
  private deskZ = FB_Z;
  private realFigs: { x: number; z: number }[] = [];
  private fbFigs: { x: number; z: number }[] = FB_OFF.map(([ox, oz]) => ({ x: FB_X + ox, z: FB_Z + oz }));
  private figs: { x: number; z: number }[] = this.fbFigs;
  private order: number[] = [0, 1, 2, 3, 4];
  private done = 0;
  private lost = 0;
  private timeLeft = 0;
  private shifts = 0;
  private sheetBatch: InstBatch | null = null;
  private sheetCount = -1;
  private fbYaw: number[] = [0, 0, 0, 0, 0];
  private figuresMesh: THREE.Mesh | null = null;
  private _m = new THREE.Matrix4();
  private ped: CharacterModel | null = null;
  private grabbing = false;
  private grabLeft = 0;
  private grabDone = false;
  private pedEscaping = 0;
  private puffT = 0;
  private puffX = 0;
  private puffZ = 0;

  constructor(private game: Game) {
    (game as any).waxMuseumWarden = this;
    this.group.name = 'wax-museum-warden';
    this.game.gfx.scene.add(this.group);
    this.resolveReal();
    this.buildFallbackFigures();
    this.buildSheets();
    this.ring = inst.add('ring', { x: FB_X, y: 0.05, z: FB_Z, scale: 2.2, color: 0xff9fe4, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: 0, y: 2.1, z: 0, scale: 0.3, color: 0xff5a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9f5;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'wax-warden', name: 'WAX WARDEN', glyph: 'W', bg: '#6b2a6b',
        rows: () => [
          { t: 'Wax Museum Warden', s: this.active ? `Figure ${this.done + this.lost + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 figures, no touching', c: '#ff9fe4' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Finish clean pays ${PAY.job} dollars`, act: () => this.startShift(this.nearDeskSite()) },
        ],
      });
    } catch { /* phone optional */ }
    const ped = new CharacterModel(MODELS.woman);
    try { ped.applyLook(randomLook('casual', true, () => 0.47)); } catch { /* default look */ }
    ped.object.visible = false;
    ped.whenReady.then(() => { try { ped.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(ped.object);
    this.ped = ped;
  }

  private resolveReal() {
    try {
      const wm: any = (this.game as any).waxMuseum;
      const at = wm?.debug?.(), X2 = 2 * (at?.x ?? 0), Z2 = 2 * (at?.z ?? 0); // the museum is turned half round (RoomTurn)
      const dp = at && wm?.deskPos;
      if (dp && Number.isFinite(dp.x) && Number.isFinite(dp.z)) { this.deskX = X2 - dp.x; this.deskZ = Z2 - dp.z; }
      const figs = wm?.figs;
      if (Array.isArray(figs) && figs.length >= COUNT) {
        this.realFigs = figs.slice(0, COUNT).map((f: any) => ({ x: X2 - f.x, z: Z2 - f.z }));
        return;
      }
      const d = wm?.debug?.();
      if (d && Number.isFinite(d.x) && Number.isFinite(d.z)) {
        this.realFigs = [-9, -4.5, 0, 4.5, 9].map((u) => ({ x: d.x + u, z: d.z + 3.6 }));
      }
    } catch { /* room may be gone */ }
  }

  private buildFallbackFigures() {
    const plinths: THREE.BufferGeometry[] = [];
    for (let i = 0; i < COUNT; i++) {
      const p = new THREE.BoxGeometry(1.3, 0.45, 1.3);
      p.translate(this.fbFigs[i].x, 0.22, this.fbFigs[i].z);
      plinths.push(p.toNonIndexed());
    }
    const plinthGeo = mergeGeometries(plinths, false);
    plinths.forEach((g) => g.dispose());
    if (plinthGeo) {
      const plinth = new THREE.Mesh(plinthGeo, mats.std({ color: 0x8a7a62, roughness: 0.8 }));
      plinth.name = 'warden-plinths';
      plinth.castShadow = false; plinth.receiveShadow = true;
      plinth.matrixAutoUpdate = false; plinth.updateMatrix();
      this.group.add(plinth);
    }
    this.rebuildFigures();
  }

  private rebuildFigures() {
    if (this.figuresMesh) { this.group.remove(this.figuresMesh); this.figuresMesh.geometry.dispose(); this.figuresMesh = null; }
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < COUNT; i++) {
      const f = this.fbFigs[i], yaw = this.fbYaw[i] ?? 0;
      partAt(parts, new THREE.BoxGeometry(0.44, 0.85, 0.26), 0x2c2c34, 0, 0.87, 0, yaw, f.x, f.z);
      partAt(parts, new THREE.BoxGeometry(0.64, 0.78, 0.34), COATS[i], 0, 1.69, 0, yaw, f.x, f.z);
      partAt(parts, new THREE.BoxGeometry(0.15, 0.7, 0.2), COATS[i], -0.4, 1.73, 0, yaw, f.x, f.z);
      partAt(parts, new THREE.BoxGeometry(0.15, 0.7, 0.2), COATS[i], 0.4, 1.73, 0, yaw, f.x, f.z);
      partAt(parts, new THREE.SphereGeometry(0.18, 10, 8), 0xf2d5c0, 0, 2.33, 0, yaw, f.x, f.z);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    mesh.name = 'warden-fallback-figures';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.figuresMesh = mesh;
  }

  private buildSheets() {
    const total = this.realFigs.length + COUNT;
    if (total === this.sheetCount && this.sheetBatch) return;
    if (this.sheetBatch) { this.sheetBatch.dispose(); this.sheetBatch = null; }
    if (!inst.hasKind('wax-warden-sheet')) {
      inst.defineKind('wax-warden-sheet', new THREE.BoxGeometry(0.85, 1.9, 0.45),
        mats.unique({ color: 0xe8e2d4, roughness: 0.9, transparent: true, opacity: 0.55 }), 2);
    }
    this.sheetBatch = inst.batch('wax-warden-sheet', total, { owner: this.group });
    const all = [...this.realFigs, ...this.fbFigs];
    for (let i = 0; i < all.length; i++) {
      this._m.makeTranslation(all[i].x, 1.55, all[i].z);
      this.sheetBatch.setMatrixAt(i, this._m);
      this.sheetBatch.handles[i]?.setVisible(false);
    }
    this.sheetCount = total;
  }

  private setSheet(i: number, visible: boolean) { this.sheetBatch?.handles[i]?.setVisible(visible); }
  private hideSheets() { if (this.sheetBatch) for (let i = 0; i < this.sheetBatch.handles.length; i++) this.sheetBatch.handles[i].setVisible(false); }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 21; }

  private nearDeskSite(): 'real' | 'fallback' {
    const p = this.game.player.position;
    const dReal = Math.hypot(p.x - this.deskX, p.z - this.deskZ);
    const dFb = Math.hypot(p.x - FB_X, p.z - FB_Z);
    return dFb <= dReal ? 'fallback' : 'real';
  }

  private startShift(site: 'real' | 'fallback') {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('WAX WARDEN', 'The museum runs warden shifts 10:00-21:00'); return; }
    const p = this.game.player.position;
    const nearReal = Math.hypot(p.x - this.deskX, p.z - this.deskZ) < 6;
    const nearFb = Math.hypot(p.x - FB_X, p.z - FB_Z) < 6;
    if (!nearReal && !nearFb) { this.game.hud.toast('WAX WARDEN', 'Go to a warden desk first'); return; }
    if (site === 'real' && this.realFigs.length < COUNT) site = 'fallback';
    if (site === 'fallback' && !nearFb) site = 'real';
    if (site === 'real' && !nearReal) site = 'fallback';
    this.site = site;
    this.figs = site === 'real' ? this.realFigs : this.fbFigs;
    this.active = true; this.done = 0; this.lost = 0; this.timeLeft = SHIFT_SECONDS;
    this.grabbing = false; this.grabDone = false; this.grabLeft = 0; this.pedEscaping = 0;
    this.order = [0, 1, 2, 3, 4];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.buildSheets();
    for (let i = 0; i < this.sheetCount; i++) {
      const inSite = site === 'real' ? i < this.realFigs.length : i >= this.realFigs.length;
      this.setSheet(i, inSite);
    }
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'wax-museum-warden', text: 'Re-pose 5 wax figures - no touching' });
    this.game.hud.toast('WARDEN SHIFT', `5 figures in 3 minutes - finish clean pays ${PAY.job} dollars`);
    this.playSound('select_001.ogg', 0.5);
  }

  private currentFig() { return this.figs[this.order[this.done + this.lost] ?? 0]; }

  private showCurrent() {
    const f = this.currentFig();
    if (!f) return;
    this.blip.x = f.x; this.blip.z = f.z;
    this.blip.color = '#ff9fe4'; this.blip.size = 9;
    this.ring.set(f.x, 0.05, f.z, 1.6); this.ring.setColor(0xff9fe4); this.ring.setVisible(true);
    this.orb.set(f.x, 2.3, f.z, 0.3); this.orb.setVisible(true);
  }

  private rePose() {
    if (!this.active || this.grabbing) return;
    const idx = this.order[this.done + this.lost] ?? 0;
    const f = this.figs[idx];
    if (!f) return;
    this.done++;
    const sheetIdx = this.site === 'real' ? idx : this.realFigs.length + idx;
    this.setSheet(sheetIdx, false);
    if (this.site === 'fallback') {
      this.fbYaw[idx] = POSES[Math.floor(Math.random() * POSES.length)];
      this.rebuildFigures();
    }
    this.puffX = f.x; this.puffZ = f.z; this.puffT = 0.6;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wax figure re-posed' });
    this.game.hud.toast(`FIGURE ${this.done}/${COUNT}`, `Re-posed - +${PAY.petty} dollars, dust gone`);
    this.playSound('success_001.ogg', 0.5);
    if (this.done + this.lost >= COUNT) { this.finishShift(); return; }
    if (!this.grabDone && (Math.random() < 0.3 || this.done >= 3)) { this.grabDone = true; this.startGrab(); return; }
    this.showCurrent();
  }

  private startGrab() {
    const f = this.currentFig();
    if (!this.active || !f) return;
    this.grabbing = true; this.grabLeft = GRAB_WINDOW;
    if (this.ped) {
      this.ped.object.position.set(f.x + 2.4, 0, f.z + 1.2);
      this.ped.object.visible = true;
    }
    this.blip.x = f.x + 2.4; this.blip.z = f.z + 1.2; this.blip.color = '#ff5a3a'; this.blip.size = 10;
    this.ring.set(f.x, 0.05, f.z, 2.0); this.ring.setColor(0xff5a3a); this.ring.setVisible(true);
    this.orb.set(f.x, 2.3, f.z, 0.45); this.orb.setVisible(true);
    this.game.hud.toast('GRABBY VISITOR!', 'They are reaching for the wax! Hold to work 1 s to escort them off');
    this.playSound('error_001.ogg', 0.5);
  }

  private escort() {
    if (!this.active || !this.grabbing) return;
    this.grabbing = false; this.grabLeft = 0;
    this.pedEscaping = 2.5;
    this.game.hud.toast('ESCORTED OFF', 'Visitor gone - the figure is safe');
    this.playSound('select_001.ogg', 0.5);
    this.showCurrent();
  }

  private loseFigure() {
    this.grabbing = false; this.grabLeft = 0; this.lost++;
    if (this.ped) this.ped.object.visible = false;
    this.game.hud.toast('TOUCHED!', 'The visitor grabbed the wax - that figure is lost');
    this.playSound('error_001.ogg', 0.5);
    if (this.done + this.lost >= COUNT) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    this.active = false; this.grabbing = false;
    this.ring.setVisible(false); this.orb.setVisible(false);
    this.hideSheets();
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    if (this.lost === 0) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wax museum warden shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wax-museum-warden', text: '5 figures re-posed, no touching' });
      this.game.hud.toast('SHIFT BANKED!', `5 figures re-posed - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wax-museum-warden', text: `${this.lost} figure(s) touched` });
      this.game.hud.toast('SHIFT OVER', `${this.done}/5 re-posed, ${this.lost} touched - no job bonus`);
    }
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.grabbing = false;
    this.ring.setVisible(false); this.orb.setVisible(false);
    this.hideSheets();
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wax-museum-warden', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, done: this.done, lost: this.lost,
      count: COUNT, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      grabbing: this.grabbing, grabDone: this.grabDone, site: this.site,
      deskX: Math.round(this.deskX), deskZ: Math.round(this.deskZ),
      x: this.site === 'real' ? this.deskX : FB_X, z: this.site === 'real' ? this.deskZ : FB_Z,
      shifts: this.shifts, open: this.open(), realFigs: this.realFigs.length,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.realFigs.length) { this.resolveReal(); if (this.realFigs.length) this.buildSheets(); }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - FB_X, cam.z - FB_Z) < NEAR ||
      (this.realFigs.length >= COUNT && Math.hypot(cam.x - this.deskX, cam.z - this.deskZ) < NEAR);
    this.visible = camNear || this.active;
    this.group.visible = this.visible;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;

    if (!this.active) {
      const nearReal = Math.hypot(p.x - this.deskX, p.z - this.deskZ) < 6;
      const nearFb = Math.hypot(p.x - FB_X, p.z - FB_Z) < 6;
      const desk = nearFb ? { x: FB_X, z: FB_Z } : nearReal ? { x: this.deskX, z: this.deskZ } : null;
      if (desk) {
        this.ring.set(desk.x, 0.05, desk.z, 2.2 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xff9fe4); this.ring.setVisible(camNear);
        this.blip.x = desk.x; this.blip.z = desk.z; this.blip.color = '#ff9fe4'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        if (!this.game.dead && !this.game.player.vehicle && this.open()) {
          (this.game as any).interact?.offer({
            id: 'wax-museum-warden-start', x: desk.x, y: 1, z: desk.z, r: 4.5, priority: 4,
            label: `Start warden shift - 5 figures, finish pays ${PAY.job} dollars`,
            act: () => this.startShift(this.nearDeskSite()),
          });
        } else if (camNear) this.setHud('WAX WARDEN - shifts run 10:00-21:00');
        else this.setHud('');
      } else {
        this.ring.setVisible(false);
        if (camNear) { this.blip.x = FB_X; this.blip.z = FB_Z; this.blip.color = '#ff9fe4'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
        this.setHud('');
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the dust wins'); return; }
    if (this.puffT > 0) {
      this.puffT -= dt;
      this.orb.set(this.puffX, 2.3 + (0.6 - this.puffT) * 0.5, this.puffZ, 0.3 + (0.6 - this.puffT) * 0.4);
      if (this.puffT <= 0 && !this.grabbing) this.showCurrent();
    }
    if (this.grabbing) {
      this.grabLeft -= dt;
      const f = this.currentFig();
      if (this.ped && f) {
        const m = this.ped.object;
        const dx = f.x - m.position.x, dz = f.z - m.position.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.9) { m.position.x += (dx / d) * dt * 2.2; m.position.z += (dz / d) * dt * 2.2; m.rotation.y = Math.atan2(dx, dz); }
        this.blip.x = m.position.x; this.blip.z = m.position.z;
      }
      this.ring.set(f ? f.x : this.blip.x, 0.05, f ? f.z : this.blip.z, 2.0 + Math.sin(this.game.time * 6) * 0.2);
      this.ring.setColor(0xff5a3a); this.ring.setVisible(true);
      if (this.grabLeft <= 0) { this.loseFigure(); return; }
    } else if (this.pedEscaping > 0) {
      this.pedEscaping -= dt;
      if (this.ped) {
        this.ped.object.position.x += dt * 2.5;
        this.ped.object.rotation.y = Math.PI / 2;
        if (this.pedEscaping <= 0) this.ped.object.visible = false;
      }
    }
    if (this.ped?.object.visible && Math.hypot(cam.x - this.ped.object.position.x, cam.z - this.ped.object.position.z) < 120) {
      try { this.ped.update(dt); } catch { /* not ready yet */ }
    }
    this.game.frameBlips.push(this.blip);
    if (!this.grabbing && this.puffT <= 0) this.ring.set(this.blip.x, 0.05, this.blip.z, 1.6 + Math.sin(this.game.time * 5) * 0.2);
    if (!this.game.dead && !this.game.player.vehicle) {
      if (this.grabbing && this.ped) {
        (this.game as any).interact?.offer({
          id: 'wax-museum-warden-escort', x: this.ped.object.position.x, y: 1.3, z: this.ped.object.position.z, r: 3.5, priority: 6, hold: HOLD,
          label: `Escort the grabby visitor off - hold to work - ${Math.ceil(Math.max(0, this.grabLeft))}s left`,
          act: () => this.escort(),
        });
      } else if (!this.grabbing) {
        const f = this.currentFig();
        if (f && (p.x - f.x) ** 2 + (p.z - f.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: 'wax-museum-warden-repose', x: f.x, y: 1.3, z: f.z, r: 3.5, priority: 5, hold: HOLD,
            label: `Re-pose figure ${this.done + this.lost + 1}/${COUNT} - hold to work, +${PAY.petty} dollars`,
            act: () => this.rePose(),
          });
        }
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.grabbing
      ? `GRABBY VISITOR - ESCORT THEM OFF - ${Math.ceil(Math.max(0, this.grabLeft))}s - ${this.done}/${COUNT} re-posed`
      : `FIGURE ${this.done + this.lost + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${this.done} re-posed${this.lost ? `, ${this.lost} lost` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.grabbing = false;
    try { this.ring.remove(); this.orb.remove(); } catch { /* already gone */ }
    try { this.sheetBatch?.dispose(); } catch { /* already gone */ }
    this.sheetBatch = null; this.sheetCount = -1;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).waxMuseumWarden;
  }
}
