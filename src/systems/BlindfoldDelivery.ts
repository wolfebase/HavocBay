import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -398, CZ = 267; // sidewalk centre, 12 m off the x = -410 road and 21 m off the z = 246 road
const SX = -387, SZ = 267; // stall / start point on the sidewalk
const NEAR = 300;
const NEED = 4, TIME = 240, OPEN_H = 11, CLOSE_H = 19;
// Facade strip between the z=246 road (edge 255) and z=328 road (edge 319):
// doors z 259-314, wall z 256.5-316.5 - nothing stands on either road.
const DOORS: { x: number; z: number }[] = [
  { x: -385.6, z: 259 }, { x: -385.6, z: 270 }, { x: -385.6, z: 281 },
  { x: -385.6, z: 292 }, { x: -385.6, z: 303 }, { x: -385.6, z: 314 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();
const DING = '/assets/audio/kenney-interface-sounds/confirmation_001.ogg';

function wrap(a: number) { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class BlindfoldDelivery implements System {
  static anchor = { x: -398, z: 267, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private order: number[] = [];
  private idx = 0;
  private timeLeft = TIME;
  private lostT = 0;
  private toneAcc = 0;
  private ringAcc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: SX, z: SZ, color: '#ff9de2', size: 8 };
  private rings!: InstBatch;
  private parcels!: InstBatch;
  private peds: CharacterModel[] = [];
  private done = new Set<number>();
  private lastDir = '';

  constructor(private game: Game) {
    (game as any).blindfoldDelivery = this;
    this.group.name = 'blindfold-delivery';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ears', name: 'EARS', glyph: 'E', bg: '#8e2f6d',
      rows: () => [{ t: 'Blindfold Delivery', s: this.running ? `Parcel ${this.idx + 1}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ff9de2' },
        { t: 'Take 4 parcels by ear', s: `${NEED * PAY.job} + ${PAY.gig} dollars`, act: () => this.start() }],
    });
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'EARS DELIVERY', color: 0xff9de2 });
    props.add(this.group, 'lamp', { x: SX + 1, z: SZ + 4, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: SX - 1, z: SZ - 4, color: 0xffd98a });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'EARS', color: 0xff4fd8 });
    props.add(this.group, 'crates', { x: SX + 2.2, z: SZ + 2.2, color: 0xff9de2 });
    props.add(this.group, 'barrier', { x: SX - 3, z: SZ + 5, rotY: 0.3, color: 0xff9de2 });
    this.buildDoors();
    this.rings = inst.batch('ring', DOORS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6), color: 0x888888 });
    this.parcels = inst.batch('box', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.38, 0.38), color: 0xffd23f });
    for (let i = 0; i < DOORS.length; i++) { _m.makeTranslation(DOORS[i].x, 0.06, DOORS[i].z + 1.4); this.rings.setMatrixAt(i, _m); this.rings.setColorAt(i, _c.setHex(0x777777)); }
    this.placeParcels();
    for (let i = 0; i < DOORS.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(DOORS[i].x + 0.6, 0, DOORS[i].z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private placeParcels() {
    for (let i = 0; i < NEED; i++) this.parcels.setMatrixAt(i, _m.makeRotationY(i * 0.35).setPosition(SX + 1.1, 0.22, SZ + 0.8 - i * 0.55));
    this.parcels.count = this.running ? NEED - this.idx : NEED;
  }

  private buildDoors() {
    const facade: THREE.BufferGeometry[] = [], slabs: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(0.5, 4.2, 60); wall.translate(-386.4, 2.1, 286.5); facade.push(wall);
    for (const d of DOORS) {
      const slab = new THREE.BoxGeometry(0.16, 2.15, 1.05); slab.translate(d.x, 1.08, d.z); slabs.push(slab);
      const postL = new THREE.BoxGeometry(0.2, 2.3, 0.14); postL.translate(d.x - 0.05, 1.15, d.z - 0.6); trim.push(postL);
      const postR = new THREE.BoxGeometry(0.2, 2.3, 0.14); postR.translate(d.x - 0.05, 1.15, d.z + 0.6); trim.push(postR);
      const lintel = new THREE.BoxGeometry(0.2, 0.16, 1.35); lintel.translate(d.x - 0.05, 2.36, d.z); trim.push(lintel);
      const knob = new THREE.SphereGeometry(0.07, 10, 8); knob.translate(d.x - 0.16, 1.05, d.z + 0.38); trim.push(knob);
      const bell = new THREE.BoxGeometry(0.14, 0.3, 0.3); bell.translate(d.x - 0.18, 2.05, d.z - 0.35); trim.push(bell);
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(facade, mats.std({ color: 0x7a4a3a, roughness: 0.9 }));
    mk(slabs, mats.std({ color: 0x9c5a2e, roughness: 0.7 }));
    mk(trim, mats.std({ color: 0x3a2a22, roughness: 0.6, metalness: 0.3 }));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.running || this.disposed) return;
    const order = DOORS.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
    this.order = order.slice(0, NEED); this.idx = 0; this.done.clear();
    this.timeLeft = TIME; this.lostT = 0; this.ringAcc = 0; this.running = true;
    this.placeParcels(); this.refreshRings(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'blindfold-delivery', text: 'Deliver 4 parcels by ear' });
    this.game.hud.toast('EARS DELIVERY', `Follow the doorbell. ${NEED} parcels, ${TIME / 60} minutes`);
    this.ring(0.9, 1);
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.refreshRings(0);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'blindfold-delivery' });
  }

  busy() { return this.running; }

  private ring(vol: number, rate = 1) {
    try { (this.game as any).audio?.play(DING, { volume: vol, rate, position: _pos.set(SX, 1.2, SZ) }); } catch { /* audio optional */ }
  }

  private doorbell(d: number) {
    const target = DOORS[this.order[this.idx]];
    try { (this.game as any).audio?.play(DING, { volume: 0.15 + 0.7 * (1 - d / 20), rate: 0.9 + (1 - d / 20) * 0.35, position: _pos.set(target.x, 1.2, target.z) }); } catch { /* audio optional */ }
  }

  private refreshRings(pulse: number) {
    for (let i = 0; i < DOORS.length; i++) {
      const target = this.running && this.order[this.idx] === i;
      const s = target ? 1.6 + Math.sin(pulse * 6) * 0.35 : 1.6;
      _m.makeScale(s / 1.6, s / 1.6, s / 1.6).setPosition(DOORS[i].x, 0.06, DOORS[i].z + 1.4);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(this.done.has(i) ? 0x3cdc5a : target ? 0xff4fd8 : 0x777777));
    }
  }

  private tryDeliver(doorIdx: number) {
    if (!this.running) return;
    const d = DOORS[doorIdx];
    if (doorIdx !== this.order[this.idx]) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRONG DOOR', '-10 seconds');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    const p = this.game.player.position;
    const bearing = Math.atan2(d.x - p.x, d.z - p.z);
    if (Math.abs(wrap(bearing - this.game.player.facing)) > 0.6) {
      this.game.hud.toast('NOT FACING THE DOOR', 'Turn by ear, then deliver');
      return;
    }
    this.done.add(doorIdx);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'doorbell delivery' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'blindfold-delivery' });
    this.game.hud.toast('DELIVERED', `+${PAY.job} dollars - by ear`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6, position: _pos.set(d.x, 1.2, d.z) }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= NEED) { this.finish(true); return; }
    this.placeParcels(); this.refreshRings(0);
  }

  private finish(ok: boolean) {
    this.running = false; this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'blindfold delivery gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'blindfold-delivery' });
      this.game.hud.toast('EARS GIG DONE', `+${PAY.gig} dollars - blindfolded`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'blindfold-delivery' });
      this.game.hud.toast('TIME UP', 'The parcels came back');
    }
    this.placeParcels(); this.refreshRings(0);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player?.position;
    if (!p) return;
    const d = Math.min(dt, 0.05);
    const nearStall = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 22;
    if (!this.running) {
      if (nearStall && !this.game.player.vehicle && !(this.game as any).dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({ id: 'blindfold-start', x: SX, y: 1, z: SZ, r: 4.5, priority: 3, label: `Ears Delivery - ${NEED * PAY.job} + ${PAY.gig} dollars`, act: () => this.start() });
          this.setHud(`EARS DELIVERY open ${OPEN_H}:00-${CLOSE_H}:00`);
        } else this.setHud(`EARS DELIVERY opens ${OPEN_H}:00`);
      } else {
        this.setHud('');
        if (this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 200 * 200) this.game.frameBlips.push(this.blip);
      }
      if (Math.hypot(cam.x + 385.6, cam.z - 286.5) < 120) for (const v of this.peds) v.update(dt);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const target = DOORS[this.order[this.idx]];
    const dist = Math.hypot(p.x - target.x, p.z - target.z);
    this.toneAcc += d;
    if (this.toneAcc >= 0.1) {
      this.toneAcc = 0;
      if (dist < 20) { this.lostT = 0; this.ringAcc += 0.1; if (this.ringAcc >= 0.45) { this.ringAcc = 0; this.doorbell(dist); } }
    }
    if (dist > 20) { this.lostT += d; if (this.lostT >= 20) { this.lostT = 0; this.timeLeft = Math.max(0, this.timeLeft - 10); this.game.hud.toast('LOST THE TONE', '-10 seconds'); } }
    this.refreshRings(this.game.time);
    let nearest = -1, nd = 3.2;
    for (let i = 0; i < DOORS.length; i++) {
      const dd = Math.hypot(p.x - DOORS[i].x, p.z - DOORS[i].z);
      if (dd < nd) { nd = dd; nearest = i; }
    }
    if (nearest >= 0 && !this.game.player.vehicle && !(this.game as any).dead) {
      (this.game as any).interact?.offer({ id: 'blindfold-deliver', x: DOORS[nearest].x, y: 1, z: DOORS[nearest].z, r: 3.2, priority: 5, label: nearest === this.order[this.idx] ? 'Deliver parcel' : 'Deliver parcel', act: () => this.tryDeliver(nearest) });
    }
    const bearing = Math.atan2(target.x - p.x, target.z - p.z);
    const diff = wrap(bearing - this.game.player.facing);
    const dir = Math.abs(diff) < 0.4 ? 'AHEAD' : diff > 0 ? 'LEFT' : 'RIGHT';
    const tone = dist >= 20 ? 'silent' : dist <= 15 ? 'loud' : 'faint';
    const line = `EARS ${this.idx + 1}/${NEED} - ${Math.ceil(this.timeLeft)}s - tone ${tone} ${dir}${Math.abs(diff) <= 0.6 ? ' - FACE THE DOOR' : ''}`;
    if (dir !== this.lastDir) this.lastDir = dir;
    this.setHud(line);
    if (dist < 120) for (const v of this.peds) v.update(dt);
  }

  debug() { return { active: this.running, visible: this.group.visible, delivered: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft)), doors: DOORS.length }; }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.rings?.dispose(); this.parcels?.dispose();
    this.hud?.remove();
    delete (this.game as any).blindfoldDelivery;
  }
}
