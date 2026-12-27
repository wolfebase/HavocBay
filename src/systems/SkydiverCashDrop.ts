import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 1700, CZ = -910;
const NEAR = 240;
const JUMP_H = 60;
const OPEN_FROM = 10, OPEN_TO = 17;
const RESPAWN_S = 10;

interface RingDef { x: number; z: number; dy: number; r: number; gold: boolean }

export class SkydiverCashDrop implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 0.18;
  private rings: RingDef[] = [];
  private ringBatch: InstBatch | null = null;
  private padRing: InstHandle | null = null;
  private canopyOverPad = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'falling' | 'respawn' = 'idle';
  private nextRing = 0;
  private prevY = 0;
  private wasAir = false;
  private respawnT = 0;
  private runs = 0;
  private best = 0;
  private flagMat = mats.unique({ color: 0xff5a1a, roughness: 0.7, side: THREE.DoubleSide });
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private _ringSig = '';

  constructor(private game: Game) {
    (game as any).skydiverCashDrop = this;
    this.group.name = 'skydiver-cash-drop';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.18, y); } catch { /* flat fallback */ }
    this.rings = [
      { x: CX + 10, z: CZ + 7, dy: 38, r: 5.5, gold: false },
      { x: CX + 18, z: CZ - 4, dy: 23, r: 5.5, gold: false },
      { x: CX + 24, z: CZ - 12, dy: 10, r: 4.5, gold: false },
      { x: CX + 28, z: CZ - 18, dy: 1.2, r: 6, gold: true },
    ];
    this.build();
    this.ringBatch = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    const pad = this.rings[3];
    this.padRing = inst.add('ring', { x: pad.x, y: this.gy + 0.06, z: pad.z, scale: pad.r, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.load();
  }

  private build() {
    const steel: THREE.BufferGeometry[] = [], accent: THREE.BufferGeometry[] = [], cash: THREE.BufferGeometry[] = [];
    const add = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) { const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw); g.applyQuaternion(q); }
      g.translate(x, y, z); arr.push(g);
    };
    for (const [dx, dz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]]) {
      add(steel, 0.45, 11, 0.45, CX + dx, this.gy + 5.5, CZ + dz);
      add(steel, 0.35, 3.2, 0.35, CX + dx, this.gy + 11.6, CZ + dz);
    }
    add(steel, 6.4, 0.5, 6.4, CX, this.gy + 11.3, CZ);
    add(steel, 0.4, 8, 0.4, CX, this.gy + 15, CZ);
    add(accent, 6.8, 0.35, 6.8, CX, this.gy + 11.55, CZ);
    add(accent, 0.5, 0.5, 0.5, CX, this.gy + 11.9, CZ);
    add(accent, 2.4, 1.4, 0.12, CX + 0.4, this.gy + 15.6, CZ - 0.1, Math.PI);
    for (let i = 0; i < 3; i++) add(cash, 0.9, 0.35, 0.6, CX - 1.6 + i * 1.6, this.gy + 11.75, CZ + 1.2);
    add(cash, 0.9, 0.35, 0.6, CX - 1.6, this.gy + 11.75, CZ + 2.1);
    const flagGeo = new THREE.PlaneGeometry(2.2, 1.3, 1, 1);
    flagGeo.translate(CX + 1.15, this.gy + 15.6, CZ - 0.1);
    const flag = new THREE.Mesh(flagGeo, this.flagMat);
    flag.castShadow = false; flag.frustumCulled = false; flag.userData.noBatch = true;
    this.group.add(flag);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(steel, mats.std({ color: 0x4a5560, roughness: 0.6, metalness: 0.7 }));
    mk(accent, mats.std({ color: 0xff7a1a, roughness: 0.55, metalness: 0.3 }));
    mk(cash, mats.std({ color: 0x2fae5e, roughness: 0.8 }));
    // ground pad ring under tower via SharedInst (idle marker)
    this.group.userData.noBatch = true;
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-skydiver') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-skydiver', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  private startJump() {
    if (this.state !== 'idle' || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player;
    p.teleport(new THREE.Vector3(CX, this.gy + JUMP_H, CZ));
    p.velocity.set(0, -12, 0);
    this.state = 'falling'; this.nextRing = 0; this.prevY = p.position.y; this.wasAir = false; this.canopyOverPad = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'skydiver-cash-drop', text: 'Cash drop: steer through 3 rings, land in the gold ring' });
    this.game.hud.toast('JUMP!', 'Steer through the rings - SPACE opens the chute');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 11, CZ) });
  }

  private payRing(r: RingDef) {
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skydiver cash ring' });
    this.game.hud.toast(`RING ${this.nextRing + 1} +${PAY.petty}`, 'dollars - next ring ahead');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private land() {
    const p = this.game.player;
    const gold = this.rings[3];
    const d = Math.hypot(p.position.x - gold.x, p.position.z - gold.z);
    const hitGold = d <= gold.r;
    const hitAll = this.nextRing >= 3;
    if (hitGold) {
      const doubled = this.canopyOverPad;
      const amount = doubled ? PAY.gig * 2 : PAY.gig;
      this.game.bus.emit('cash', { amount, reason: doubled ? 'skydiver pad canopy double' : 'skydiver gold landing' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'skydiver-cash-drop', text: `Gold landing +${amount}${doubled ? ' (canopy over pad: double)' : ''}` });
      this.game.hud.toast(doubled ? 'DOUBLE GOLD LANDING!' : 'GOLD LANDING!', `+${amount} dollars${doubled ? ' - canopy opened over the pad!' : hitAll ? ' - clean run, every ring!' : ` - ${3 - Math.min(this.nextRing, 3)} ring(s) missed`}`);
      if (hitAll && this.best < 1) { this.best = 1; this.save(); }
      this.runs++;
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'skydiver-cash-drop', text: 'Missed the gold ring' });
      this.game.hud.toast('MISSED THE GOLD', `Back at the tower in ${RESPAWN_S} seconds`);
      this.state = 'respawn'; this.respawnT = RESPAWN_S;
      return;
    }
    this.state = 'idle';
  }

  private respawn() {
    this.game.player.teleport(new THREE.Vector3(CX, this.gy + 0.1, CZ + 3));
    this.game.player.velocity.set(0, 0, 0);
    this.state = 'idle';
    this.game.hud.toast('BACK AT THE TOWER', this.open() ? 'Jump again when ready' : 'Drops run 10:00-17:00');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // ring batch: matrices/colours depend only on state + nextRing, so upload once per change
    if (this.ringBatch) {
      const sig = this.state + ':' + this.nextRing;
      this.ringBatch.visible = this.state === 'falling' || this.state === 'respawn';
      if (sig !== this._ringSig) {
        this._ringSig = sig;
        for (let i = 0; i < 4; i++) {
          const r = this.rings[i];
          this._m.makeScale(r.r, 1, r.r).setPosition(r.x, this.gy + r.dy, r.z);
          this.ringBatch.setMatrixAt(i, this._m);
          const active = this.state === 'falling' && i === this.nextRing;
          const done = this.state === 'falling' && i < this.nextRing;
          this._c.setHex(active ? (r.gold ? 0xffd23f : 0x3cdc5a) : done ? 0x557755 : (r.gold ? 0x8a7a2a : 0x2a6a3a));
          this.ringBatch.setColorAt(i, this._c);
        }
        this.ringBatch.instanceMatrix.needsUpdate = true;
        if (this.ringBatch.instanceColor) this.ringBatch.instanceColor.needsUpdate = true;
      }
    }

    const p = this.game.player;
    if (this.state === 'respawn') {
      this.respawnT -= dt;
      this.setHud(`MISSED - respawning at tower in ${Math.max(0, Math.ceil(this.respawnT))}s`);
      if (this.respawnT <= 0) this.respawn();
      return;
    }

    if (this.state === 'falling') {
      if (this.game.dead || p.vehicle) { this.state = 'idle'; this.setHud(''); return; }
      const chute = this.game.feature<{ state?: string }>('Parachute');
      const airborne = !p.grounded;
      if (airborne) this.wasAir = true;
      const r = this.rings[this.nextRing];
      if (r && this.prevY > this.gy + r.dy && p.position.y <= this.gy + r.dy) {
        const d = Math.hypot(p.position.x - r.x, p.position.z - r.z);
        if (r.gold) {
          if (d <= r.r) this.nextRing++;
        } else if (d <= r.r) { this.payRing(r); this.nextRing++; }
      }
      this.prevY = p.position.y;
      if (!this.canopyOverPad && chute?.state === 'chute' && p.position.y > this.gy + 3) {
        const gold = this.rings[3];
        if (Math.hypot(p.position.x - gold.x, p.position.z - gold.z) <= gold.r) this.canopyOverPad = true;
      }
    if (this.wasAir && p.grounded) { this.wasAir = false; this.land(); return; }
    const target = this.rings[Math.min(this.nextRing, 3)];
      this.blip.x = target.x; this.blip.z = target.z; this.blip.color = target.gold ? '#ffd23f' : '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      const alt = Math.max(0, p.position.y - this.gy).toFixed(0);
      this.setHud(`${chute?.state === 'chute' ? 'CANOPY' : 'FREEFALL'} ${alt} m - ring ${Math.min(this.nextRing + 1, 4)}/4 ${target.gold ? '(GOLD - land inside!)' : ''}${this.canopyOverPad ? ' - DOUBLE ARMED' : ''} - A/D steer, W faster, S flare`);
      return;
    }

    // idle at tower
    if (!p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
      if (this.open()) {
        (this.game as any).interact?.offer({
          id: 'skydiver-cash-drop', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Jump the cash drop - 3 rings +${PAY.petty} each, gold landing +${PAY.gig}`,
          act: () => this.startJump(),
        });
        this.setHud(`CASH DROP OPEN - jump from 60 m, steer 3 rings (+${PAY.petty} each), land in gold (+${PAY.gig})`);
      } else {
        this.setHud(`CASH DROP CLOSED - drops run 10:00-17:00 (now ${String(Math.floor(this.game.gfx.timeOfDay)).padStart(2, '0')}:${String(Math.floor((this.game.gfx.timeOfDay % 1) * 60)).padStart(2, '0')})`);
      }
    } else {
      this.setHud(near && this.open() ? `CASH DROP OPEN 10:00-17:00 - tower at ${CX}, ${CZ}` : '');
    }
    if (this.open()) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
  }

  busy() { return this.state === 'falling' || this.state === 'respawn'; }

  debug() { return { active: this.state !== 'idle' || this.open(), visible: this.group.visible, state: this.state, nextRing: this.nextRing, runs: this.runs, canopyOverPad: this.canopyOverPad, pad: { x: this.rings[3]?.x, z: this.rings[3]?.z, r: this.rings[3]?.r } }; }

  dispose() {
    this.disposed = true;
    this.ringBatch?.dispose();
    this.padRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.flagMat.dispose();
    this.hud?.remove();
    delete (this.game as any).skydiverCashDrop;
  }
}
