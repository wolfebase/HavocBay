import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Harbour Buoy Choice: pick a side, the harbour remembers. Fishermen pay
// PAY.gig but raise patrol heat; yachts pay PAY.job but hide you. One stall
// dialogue picks (or flips, for 25 dollars) the side; then set 4 buoys in
// water south of the sand, on foot, 09:00-18:00, in 5 minutes. A buoy set
// after flipping mid-run is on the wrong side and costs 10 s. The harbour
// wears the chosen colours (flag, ambient buoys, finished buoys) for a day.
const CX = 460, CZ = 580;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 18;
const RUN_TIME = 300;
const NEED = 4;
const FLIP_COST = 25;
const FISH_HEAT = 60, YACHT_COVER = 40;
const FISH_COL = 0xff4433, YACHT_COL = 0x35e0ff, GREY = 0x8a8f96;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Buoy {
  x: number; z: number; y: number; phase: number;
  set: boolean; ring: InstHandle | null;
}

export class HarbourBuoyChoice implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private buoys: Buoy[] = [];          // first NEED are task buoys, rest ambient
  private batch: InstBatch | null = null;
  private wallBatch: InstBatch | null = null;
  private wallTex: THREE.Texture[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private flagMat = mats.unique({ color: GREY, emissive: GREY, emissiveIntensity: 0.4, roughness: 0.6, side: THREE.DoubleSide });
  private active = false;
  private runT = 0;
  private targetSide: '' | 'fishermen' | 'yachts' = '';
  private side: '' | 'fishermen' | 'yachts' = '';
  private cooldown = 0;
  private worn = false;                // finished buoys stay painted for a day
  private talking = false;
  private bobBucket = -1;
  private stallX = 472;
  private stallZ = 580;
  private waterZ = 592;

  constructor(private game: Game) {
    (game as any).harbourBuoyChoice = this;
    this.group.name = 'harbour-buoy-choice';
    this.game.gfx.scene.add(this.group);
    try { void this.game.player; void this.game.hud; void (this.game as any).dialogue; } catch { /* local fallbacks below */ }
    this.loadSide();
    this.buildDressing();
    this.buildBuoys();
    this.applySide();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city?.heightAt?.(x, z); if (typeof h === 'number' && isFinite(h)) return h; } catch { /* fallback */ }
    return -0.6;
  }

  private waterY(x: number, z: number): number {
    try { const w = this.game.city?.waterLevel?.(x, z); if (typeof w === 'number' && isFinite(w)) return w; } catch { /* fallback */ }
    return -0.5;
  }

  private findWaterline(): number {
    try {
      for (let z = CZ + 2; z <= CZ + 40; z += 2) if (this.game.city?.isWater?.(CX, z)) return z;
    } catch { /* fallback */ }
    return CZ + 12;
  }

  private buildDressing() {
    this.waterZ = this.findWaterline();
    this.stallZ = this.waterZ - 12;
    const gy = this.ground(this.stallX, this.stallZ);
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); parts.push(g);
    };
    const tinted = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    // Driftwood rack, 5 m wide, 2.4 m high, facing the sea (+z).
    const X = this.stallX, Z = this.stallZ;
    for (const dx of [-2.4, -0.8, 0.8, 2.4]) put(new THREE.CylinderGeometry(0.09, 0.12, 2.4, 7), 0x8a6c4c, X + dx, gy + 1.2, Z, 0, 0, dx * 0.03);
    for (const y of [0.35, 1.25, 2.15]) put(new THREE.CylinderGeometry(0.08, 0.08, 5.1, 7), 0x9a7b58, X, gy + y, Z, 0, 0, Math.PI / 2);
    put(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 7), 0x8a6c4c, X - 1.6, gy + 1.2, Z - 0.3, 0, 0, 0.6);
    put(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 7), 0x8a6c4c, X + 1.6, gy + 1.2, Z - 0.3, 0, 0, -0.6);
    // Nets between the rails: thin dark mesh lines.
    for (let i = 0; i <= 5; i++) put(new THREE.BoxGeometry(0.03, 1.9, 0.03), 0x4a4f57, X - 2.3 + i * 0.92, gy + 1.25, Z + 0.06);
    for (const y of [0.5, 1.25, 2.0]) put(new THREE.BoxGeometry(4.8, 0.03, 0.03), 0x4a4f57, X, gy + y, Z + 0.06);
    // Flag pole on the rack end: the harbour wears the picked side.
    const pole = new THREE.CylinderGeometry(0.06, 0.08, 3.6, 7); pole.translate(X - 2.9, gy + 1.8, Z);
    const flag = new THREE.BoxGeometry(1.5, 0.85, 0.04); flag.translate(X - 2.15, gy + 3.2, Z);
    const colouredParts: THREE.BufferGeometry[] = [];
    for (const g of parts) colouredParts.push(tinted(g.index ? g.toNonIndexed() : g, 0x9a7b58));
    const geo2 = mergeGeometries(colouredParts, false);
    colouredParts.forEach((g) => g.dispose());
    if (geo2) {
      this.geos.push(geo2);
      const mesh = new THREE.Mesh(geo2, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const flagGeo = mergeGeometries([pole.toNonIndexed(), flag.toNonIndexed()], false);
    pole.dispose(); flag.dispose();
    if (flagGeo) {
      this.geos.push(flagGeo);
      const mesh = new THREE.Mesh(flagGeo, this.flagMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Hand-painted BUOYS board on two posts in front of the rack.
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const g2 = cv.getContext('2d')!; g2.fillStyle = '#24384e'; g2.fillRect(0, 0, 512, 128);
    g2.fillStyle = '#f2ece0'; g2.font = '900 72px Arial,sans-serif'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
    g2.fillText('BUOYS', 256, 66);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; this.wallTex.push(tex);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.65), mats.uniqueBasic({ map: tex }));
    board.position.set(X, gy + 1.55, Z + 1.1); this.group.add(board);
    for (const dx of [-1.15, 1.15]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 1.6, 7), mats.std({ color: 0x6b4a2e, roughness: 0.9 }));
      post.position.set(X + dx, gy + 0.8, Z + 1.1); this.group.add(post);
    }
    // 20 hung buoys: 5 columns x 4 rows, one InstancedMesh (SharedInst batch).
    if (!inst.hasKind('harbour-wall-buoy')) {
      const body = new THREE.SphereGeometry(0.32, 12, 10); body.scale(1, 0.85, 1); body.translate(0, 0, 0);
      const collar = new THREE.CylinderGeometry(0.2, 0.22, 0.14, 10); collar.translate(0, 0.26, 0);
      const g = mergeGeometries([body.toNonIndexed(), collar.toNonIndexed()], false);
      body.dispose(); collar.dispose();
      if (g) { this.geos.push(g); inst.defineKind('harbour-wall-buoy', g, mats.std({ color: 0xffffff, roughness: 0.55 })); }
    }
    const cols = [0xb8503f, 0xf2ece0, 0x24384e, 0x5f9a94];
    this.wallBatch = inst.batch('harbour-wall-buoy', 20, { owner: this.group });
    const _m2 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3();
    let idx = 0;
    for (let row = 0; row < 4; row++) for (let col = 0; col < 5; col++) {
      _v.set(X - 2.1 + col * 1.05, gy + 1.95 - row * 0.48, Z + 0.12);
      _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (col % 2 ? 0.15 : -0.12) + row * 0.05);
      _s.set(1, 1, 1);
      _m2.compose(_v, _q, _s);
      this.wallBatch.setMatrixAt(idx, _m2);
      this.wallBatch.setColorAt(idx, _c.setHex(cols[idx % 4]));
      idx++;
    }
    this.wallBatch.visible = true;
  }

  private buildBuoys() {
    if (!inst.hasKind('harbour-buoy')) {
      const body = new THREE.CylinderGeometry(0.45, 0.55, 0.7, 10);
      body.translate(0, 0.35, 0);
      const top = new THREE.ConeGeometry(0.3, 0.6, 8);
      top.translate(0, 1.0, 0);
      const geo = mergeGeometries([body.toNonIndexed(), top.toNonIndexed()], false);
      body.dispose(); top.dispose();
      if (geo) { this.geos.push(geo); inst.defineKind('harbour-buoy', geo, mats.std({ color: 0xffffff, roughness: 0.55 })); }
    }
    const taskZ = [this.waterZ + 10, this.waterZ + 16, this.waterZ + 12, this.waterZ + 18];
    const taskX = [436, 452, 468, 484];
    for (let i = 0; i < NEED; i++) {
      const x = taskX[i], z = taskZ[i];
      const ring = inst.add('ring', { x, y: this.waterY(x, z) + 0.12, z, scale: 1.8, color: 0xffd23f, owner: this.group });
      ring.setVisible(false);
      this.buoys.push({ x, z, y: this.waterY(x, z), phase: i * 1.7, set: false, ring });
    }
    const ambX = [424, 444, 476, 496];
    for (let i = 0; i < ambX.length; i++) {
      const x = ambX[i], z = this.waterZ + 26;
      this.buoys.push({ x, z, y: this.waterY(x, z), phase: (i + 4) * 1.7, set: false, ring: null });
    }
    this.batch = inst.batch('harbour-buoy', this.buoys.length, { owner: this.group, color: GREY });
    this.batch.visible = false; // run only: no buoys float until a run starts (stall, sign and flag stay)
    this.layoutBuoys(true);
  }

  private layoutBuoys(force: boolean) {
    if (!this.batch) return;
    const t = this.game.time;
    for (let i = 0; i < this.buoys.length; i++) {
      const b = this.buoys[i];
      _m.makeTranslation(b.x, b.y + Math.sin(t * 1.2 + b.phase) * 0.08, b.z);
      this.batch.setMatrixAt(i, _m);
      if (i < NEED) {
        const col = b.set ? (this.worn ? this.sideColor(this.side) : this.sideColor(this.targetSide || this.side)) : GREY;
        this.batch.setColorAt(i, _c.setHex(col));
      } else {
        this.batch.setColorAt(i, _c.setHex(this.side === '' ? GREY : this.sideColor(this.side)));
      }
    }
    void force;
  }

  private sideColor(s: string): number { return s === 'fishermen' ? FISH_COL : s === 'yachts' ? YACHT_COL : GREY; }

  private loadSide() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-harbour-buoy-choice') ?? '{}');
      if ((s.side === 'fishermen' || s.side === 'yachts') && Date.now() - Number(s.at || 0) < 86400000) this.side = s.side;
    } catch { /* first run */ }
  }

  private saveSide() {
    try { localStorage.setItem('havocbay-harbour-buoy-choice', JSON.stringify({ side: this.side, at: Date.now() })); } catch { /* private mode */ }
  }

  private applySide() {
    this.flagMat.color.setHex(this.side === '' ? GREY : this.sideColor(this.side));
    this.flagMat.emissive.setHex(this.side === '' ? GREY : this.sideColor(this.side));
    this.layoutBuoys(true);
  }

  private open(): boolean {
    try { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; } catch { return true; }
  }

  start(side: 'fishermen' | 'yachts') {
    if (this.active || this.disposed) return;
    this.side = side; this.targetSide = side; this.saveSide();
    for (let i = 0; i < NEED; i++) {
      const b = this.buoys[i];
      b.set = false;
      if (b.ring) { b.ring.setVisible(true); b.ring.setColor(this.sideColor(side)); }
    }
    this.worn = false;
    this.active = true; this.runT = RUN_TIME; this.cooldown = 0;
    if (this.batch) this.batch.visible = true;
    this.applySide();
    try { this.game.bus.emit('mission', { kind: 'start', id: 'harbour-buoy-choice', text: `Set ${NEED} buoys for ${side}` }); } catch { /* optional */ }
    this.game.hud.toast('SET THE BUOYS', `${side} colours - ${NEED} in 5 minutes`);
    this.setHud(`SET 0/${NEED} - ${side} colours`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.batch) this.batch.visible = false;
    for (let i = 0; i < NEED; i++) { const r = this.buoys[i]?.ring; if (r) r.setVisible(false); }
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private setBuoy(b: Buoy) {
    if (!this.active || this.cooldown > 0 || b.set) return;
    if (this.side !== this.targetSide) {
      this.cooldown = 10;
      this.game.hud.toast('WRONG SIDE', `Buoys are ${this.targetSide} colours - 10 s`);
      return;
    }
    b.set = true;
    if (b.ring) b.ring.setVisible(false);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: b.x, y: 1, z: b.z } }); } catch { /* no audio */ }
    const done = this.buoys.slice(0, NEED).filter((x) => x.set).length;
    if (done >= NEED) {
      this.worn = true;
      this.applySide();
      const pay = this.targetSide === 'fishermen' ? PAY.gig : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'harbour buoys' });
      if (this.targetSide === 'fishermen') {
        try { this.game.wanted?.addHeat(FISH_HEAT); } catch { /* optional */ }
        this.game.hud.toast('FISHERMEN PAID', `+${pay} dollars - patrols are watching`);
      } else {
        try { const w = this.game.wanted as any; if (w && w.heat > 0) w.addHeat(-Math.min(YACHT_COVER, w.heat)); } catch { /* optional */ }
        this.game.hud.toast('YACHTS PAID', `+${pay} dollars - and you are harder to spot`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-buoy-choice' });
      this.stop();
      return;
    }
    this.game.hud.toast('BUOY SET', `${done}/${NEED} - harbour is turning ${this.targetSide}`);
  }

  private flip() {
    if (this.game.player.cash < FLIP_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${FLIP_COST} dollars needed to flip`); return; }
    this.game.bus.emit('cash', { amount: -FLIP_COST, reason: 'buoy flip' });
    this.side = this.side === 'fishermen' ? 'yachts' : 'fishermen';
    this.saveSide(); this.applySide();
    this.game.hud.toast('SIDES FLIPPED', `Now backing ${this.side} - ${FLIP_COST} dollars`);
  }

  private async talk() {
    if (this.talking || this.disposed) return;
    this.talking = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (!dlg || typeof dlg.play !== 'function') { if (!this.active && this.open()) this.start(this.side || 'fishermen'); return; }
      if (this.active) {
        const pick = await dlg.play([
          { who: 'Marisol', text: `Your ${this.targetSide} buoys are still out. Flip sides and the colours you set turn wrong.` },
          { who: 'player', text: 'Keep the run going?', choice: [
            { label: 'Keep going', value: 'keep' },
            { label: `Flip sides - ${FLIP_COST} dollars`, value: 'flip' },
            { label: 'Leave', value: 'leave' },
          ] },
        ]);
        if (!this.disposed && pick === 'flip') this.flip();
      } else if (!this.open()) {
        this.game.hud.toast('BUOYS CLOSED', 'Open 09:00-18:00 - the harbour keeps your colours overnight');
      } else if (this.side === '') {
        const pick = await dlg.play([
          { who: 'Marisol', text: 'Fishermen pay big but patrols watch them. Yachts pay less, but they hide you. Pick a side - the harbour will show it for a day.' },
          { who: 'player', text: 'Whose buoys?', choice: [
            { label: `Back the fishermen - ${PAY.gig} dollars`, value: 'fishermen' },
            { label: `Back the yachts - ${PAY.job} dollars`, value: 'yachts' },
            { label: 'Not now', value: 'none' },
          ] },
        ]);
        if (!this.disposed && (pick === 'fishermen' || pick === 'yachts')) this.start(pick);
      } else {
        const other = this.side === 'fishermen' ? 'yachts' : 'fishermen';
        const pick = await dlg.play([
          { who: 'Marisol', text: `You are ${this.side}. The harbour still wears your colours.` },
          { who: 'player', text: 'Work it again?', choice: [
            { label: `Set buoys - ${this.side === 'fishermen' ? PAY.gig : PAY.job} dollars`, value: 'start' },
            { label: `Flip to ${other} - ${FLIP_COST} dollars`, value: 'flip' },
            { label: 'Not now', value: 'none' },
          ] },
        ]);
        if (!this.disposed && pick === 'start') this.start(this.side);
        else if (!this.disposed && pick === 'flip') { this.flip(); if (!this.disposed) this.start(this.side); }
      }
    } catch { /* dialogue optional */ } finally { this.talking = false; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const bucket = Math.floor(this.game.time * 10);
    if (bucket !== this.bobBucket) { this.bobBucket = bucket; this.layoutBuoys(false); }
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.active) {
      this.runT -= d;
      const done = this.buoys.slice(0, NEED).filter((x) => x.set).length;
      if (this.runT <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-buoy-choice' });
        this.game.hud.toast('BUOYS LEFT', `Only ${done}/${NEED} set`);
        this.stop();
        return;
      }
      this.setHud(this.cooldown > 0 ? `WRONG SIDE - ${Math.ceil(this.cooldown)}s  ${done}/${NEED}` : `SET ${done}/${NEED} - ${this.targetSide}  ${Math.ceil(this.runT)}s`);
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead || this.game.player?.vehicle) return;
    if ((p.x - this.stallX) ** 2 + (p.z - this.stallZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'harbour-buoy-stall', x: this.stallX, y: 1, z: this.stallZ, r: 6, priority: 3,
        label: this.active ? 'Talk buoys - flip sides' : this.side === '' ? `Pick a side - ${NEED} buoys` : `Set buoys - ${this.side}`,
        act: () => void this.talk(),
      });
    }
    if (this.active && this.cooldown <= 0) {
      for (let i = 0; i < NEED; i++) {
        const b = this.buoys[i];
        if (b.set) continue;
        if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: `harbour-buoy-${i}`, x: b.x, y: 1, z: b.z, r: 5, priority: 3,
            label: `Set buoy - ${this.side === this.targetSide ? this.targetSide : 'wrong side'}`,
            act: () => this.setBuoy(b),
          });
          break;
        }
      }
    }
    if (!this.active && this.open()) {
      this.blip.x = this.stallX; this.blip.z = this.stallZ;
      this.game.frameBlips.push(this.blip);
    } else if (this.active) {
      let best: Buoy | null = null, bd = 1e9;
      for (let i = 0; i < NEED; i++) {
        const b = this.buoys[i];
        if (b.set) continue;
        const dist = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
        if (dist < bd) { bd = dist; best = b; }
      }
      if (best) { this.blip.x = best.x; this.blip.z = best.z; this.game.frameBlips.push(this.blip); }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      side: this.side,
      targetSide: this.targetSide,
      set: this.buoys.slice(0, NEED).filter((x) => x.set).length,
      runT: Math.ceil(this.runT),
      open: this.open(),
      buoys: this.buoys.length,
      worn: this.worn,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.wallBatch?.dispose(); this.wallBatch = null;
    for (const tx of this.wallTex) tx.dispose(); this.wallTex.length = 0;
    this.batch?.dispose();
    this.batch = null;
    for (const b of this.buoys) b.ring?.remove();
    this.buoys.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.flagMat.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).harbourBuoyChoice;
  }
}
