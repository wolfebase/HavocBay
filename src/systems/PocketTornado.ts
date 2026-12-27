import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Pocket Tornado: gather weather at the WIND stall, carry a leaking pocket of wind
// through the plaza, and release it as a vortex that sweeps debris (and peds) into the bin.
// Place: sidewalk strip z=-71, 11 m north of the z=-82 road, stall x=-152, bin x=-127.
const SX = -152, SZ = -71;          // stall / gather point
const BX = -127, BZ = -71;          // bin
const NEED = 8, RUN_T = 180, OPEN_H = 12, CLOSE_H = 20, NEAR = 300;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _s = new THREE.Vector3();

interface Debris { x: number; y: number; z: number; vx: number; vz: number; spin: number; state: 0 | 1 | 2; t: number; kind: number; idx: number; }
interface LocalPed { m: CharacterModel; x: number; z: number; sx: number; sz: number; vx: number; vz: number; yaw: number; heatDone: boolean; }

export class PocketTornado implements System {
  static anchor = { x: -164, z: -82, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private run = false;
  private charge = 0;               // 0..100, 0 = no pocket
  private timeLeft = RUN_T;
  private swept = 0;
  private wind = 0.35;              // 0..1, sampled 1 Hz from game.weather
  private wx = 1.5; private wz = 0.8; // weather wind vector, flavour only
  private leakAcc = 0; private wxAcc = 0;
  private vortexOn = false;
  private vx = 0; private vz = 0; private vSpeed = 0; private vRadius = 4; private vLife = 0; private vYaw = 0;
  private debris: Debris[] = [];
  private boxes: InstBatch | null = null;
  private cones: InstBatch | null = null;
  private peds: LocalPed[] = [];
  private vortexMesh: THREE.Mesh;
  private vortexMat: THREE.MeshBasicMaterial;
  private binRing: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: BX, z: BZ, color: '#7df0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wins = 0;
  private spin = 0;

  constructor(private game: Game) {
    (game as any).pocketTornado = this;
    this.group.name = 'pocket-tornado';
    game.gfx.scene.add(this.group);
    this.vortexMat = mats.uniqueBasic({ color: 0x9beaff, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false });
    this.vortexMesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.5, 4.2, 12, 1, true), this.vortexMat);
    this.vortexMesh.castShadow = false; this.vortexMesh.visible = false;
    this.group.add(this.vortexMesh);
    this.build();
    this.seedDebris();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'pocket-tornado', name: 'POCKET TORNADO', glyph: 'W', bg: '#0e6f8f',
      rows: () => [
        { t: 'Pocket Tornado', s: this.run ? `${this.swept}/${NEED} swept - ${Math.ceil(Math.max(0, this.timeLeft))}s - charge ${Math.round(this.charge)}%` : `12:00-20:00 - sweep ${NEED} into the bin, finish pays ${PAY.gig} dollars`, c: '#aee9ff' },
        { t: this.run ? 'Release vortex' : 'Gather at the WIND stall', s: this.run ? 'Release at 50%+ or the charge is wasted' : 'Gather, carry, release', act: () => { if (this.run && this.charge > 0) this.release(); else this.startRun(); } },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: Math.PI, text: 'WIND', color: 0x35b8e8 });
    props.add(this.group, 'crates', { x: SX + 3.4, z: SZ - 1.2, rotY: 0.3 });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ - 3.4, text: 'WIND', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: SX + 6, z: SZ - 3.2 });
    props.add(this.group, 'lamp', { x: BX - 3, z: BZ - 3.2 });
    props.add(this.group, 'cones', { x: BX - 6, z: BZ + 2.4, rotY: -0.2 });
    // Bin: dark open crate body + rim, merged into one mesh.
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2.4, 1.1, 1.5).toNonIndexed(); body.translate(BX, 0.55, BZ); parts.push(body);
    const rim = new THREE.BoxGeometry(2.7, 0.22, 1.8).toNonIndexed(); rim.translate(BX, 1.18, BZ); parts.push(rim);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x1d6e4d, roughness: 0.6, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.binRing = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2.6, color: 0x35e0ff, owner: this.group });
    this.boxes = inst.batch(prop('crateUnit'), 8, { owner: this.group });
    this.cones = inst.batch('cone', 4, { owner: this.group });
  }

  private seedDebris() {
    this.debris.length = 0;
    const spots: [number, number, number][] = [
      [-149, -69.2, 0], [-146.5, -72.6, 1], [-144, -69.6, 0], [-141.5, -72.4, 0],
      [-139, -69.8, 1], [-136.5, -72.2, 0], [-134, -69.4, 0], [-131.5, -72.6, 1],
      [-147.5, -71, 0], [-143, -71.2, 0], [-138, -71, 0], [-133, -71.1, 0],
    ];
    let bi = 0, ci = 0;
    for (let i = 0; i < spots.length; i++) this.debris.push({ x: spots[i][0], y: 0.45, z: spots[i][1], vx: 0, vz: 0, spin: 0, state: 0, t: 0, kind: spots[i][2], idx: spots[i][2] === 1 ? ci++ : bi++ });
    this.syncDebris();
  }

  private syncDebris() {
    for (const d of this.debris) {
      const batch = d.kind === 1 ? this.cones : this.boxes;
      if (!batch) continue;
      const s = d.state === 2 ? 0.001 : d.kind === 1 ? 0.45 : 0.85;
      _q.setFromAxisAngle(_up, d.spin);
      _m.compose(_v.set(d.x, d.state === 1 ? Math.max(0.45, d.y) : 0.45, d.z), _q, _s.set(s, s, s));
      batch.setMatrixAt(d.idx, _m);
    }
    if (this.boxes) this.boxes.instanceMatrix.needsUpdate = true;
    if (this.cones) this.cones.instanceMatrix.needsUpdate = true;
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private onFoot() { return !this.game.player.vehicle && !this.game.dead; }
  private nearStall(r: number) { const p = this.game.player.position; return (p.x - SX) ** 2 + (p.z - SZ) ** 2 < r * r; }

  start() { this.startRun(true); }
  stop() { this.endRun(false); }

  private startRun(force = false) {
    if (this.run || this.disposed) return;
    if (!force && (!this.inHours() || !this.onFoot())) { if (!this.inHours()) this.game.hud.toast('WIND STALL CLOSED', 'Open 12:00-20:00'); return; }
    this.run = true; this.timeLeft = RUN_T; this.swept = 0; this.charge = 0; this.vortexOn = false;
    this.seedDebris();
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'pocket-tornado', text: `Gather wind, sweep ${NEED} into the bin` });
    this.game.hud.toast('POCKET TORNADO', `Gather at the stall - sweep ${NEED} into the bin`);
  }

  private spawnPeds() {
    for (const p of this.peds) this.group.remove(p.m.object);
    this.peds.length = 0;
    const spots: [number, number][] = [[-148, -70.2], [-145, -71.8], [-142, -70], [-139.5, -72], [-136, -70.4], [-132.5, -71.6]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.25 + i * 0.07));
      m.object.position.set(spots[i][0], 0, spots[i][1]); m.object.rotation.y = i * 0.9;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ m, x: spots[i][0], z: spots[i][1], sx: spots[i][0], sz: spots[i][1], vx: 0, vz: 0, yaw: i * 0.9, heatDone: false });
    }
  }

  private release() {
    if (!this.run || this.vortexOn || this.charge <= 0) return;
    if (this.charge < 50) {
      this.game.hud.toast('TOO EARLY!', 'Pocket wasted - gather to 50%+ first');
      this.charge = 0; return;
    }
    const p = this.game.player.position;
    const dx = BX - p.x, dz = BZ - p.z, len = Math.max(1, Math.hypot(dx, dz));
    this.vx = dx / len; this.vz = dz / len; this.vYaw = Math.atan2(dx, dz);
    this.vSpeed = 8 + this.charge * 0.05; this.vRadius = 3 + this.charge / 20; this.vLife = 6;
    this.vortexOn = true;
    try { (this.game as any).pedestrians?.scare?.(_v.set(p.x, 1, p.z), 12); } catch { /* optional */ }
    this.game.hud.toast('VORTEX!', `Charge ${Math.round(this.charge)}% - ride it to the bin`);
    this.charge = 0;
  }

  private endRun(paid: boolean) {
    if (!this.run) return;
    this.run = false; this.charge = 0; this.vortexOn = false; this.vortexMesh.visible = false;
    for (const p of this.peds) this.group.remove(p.m.object);
    this.peds.length = 0;
    if (paid) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pocket tornado sweep' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'pocket-tornado', text: `${NEED} swept into the bin` });
      this.game.hud.toast('BIN CLEARED!', `+${PAY.gig} dollars`);
    } else if (this.swept > 0 || this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'pocket-tornado', text: `${this.swept}/${NEED} swept` });
      this.game.hud.toast('OUT OF TIME', `${this.swept}/${NEED} swept - no gig payout`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.run; }
  debug() { return { active: this.run, visible: this.group.visible, charge: Math.round(this.charge), swept: this.swept, need: NEED, timeLeft: Math.max(0, Math.round(this.timeLeft)), vortex: this.vortexOn, peds: this.peds.length }; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x + 164, dz = cam.z + 82;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.spin += d * 9;
    // 1 Hz weather sample (game.weather optional)
    this.wxAcc += d;
    if (this.wxAcc >= 1) {
      this.wxAcc = 0;
      try {
        const w = (this.game as any).weather;
        if (w && w.cur && Number.isFinite(w.cur.wind)) this.wind = Math.min(1, Math.max(0.1, w.cur.wind));
        if (w && w.wind && Number.isFinite(w.wind.x)) { this.wx = w.wind.x; this.wz = w.wind.z; }
      } catch { /* calm fallback */ }
    }
    // Gather while near the stall; leak 10 Hz while carrying away from it.
    if (this.run && !this.vortexOn && this.onFoot()) {
      if (this.nearStall(6)) {
        if (this.charge < 100) this.charge = Math.min(100, this.charge + (18 + this.wind * 30) * d);
      } else if (this.charge > 0) {
        this.leakAcc += d;
        if (this.leakAcc >= 0.1) {
          this.leakAcc = 0;
          this.charge = Math.max(0, this.charge - 0.55);
          if (this.charge <= 0) { this.timeLeft -= 10; this.game.hud.toast('POCKET LEAKED!', '-10 seconds - gather again at the stall'); }
        }
      } else this.leakAcc = 0;
    }
    if (this.run) {
      this.timeLeft -= d;
      if (this.swept >= NEED) { this.endRun(true); return; }
      if (this.timeLeft <= 0) { this.endRun(false); return; }
    }
    // Offers: one at a time, chosen by state.
    const p = this.game.player.position;
    if (!this.run) {
      if (this.inHours() && this.onFoot() && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'pocket-tornado-gather', x: SX, y: 1, z: SZ, r: 5, priority: 3, label: `Gather wind - sweep ${NEED} into the bin, ${PAY.gig} dollars`, act: () => this.startRun() });
      }
    } else if (this.charge > 0 && !this.vortexOn && this.onFoot()) {
      (this.game as any).interact?.offer({ id: 'pocket-tornado-release', x: p.x, y: 1, z: p.z, r: 4, priority: 4, label: this.charge >= 50 ? `Release vortex - charge ${Math.round(this.charge)}%` : `Release (weak ${Math.round(this.charge)}% - wasted!)`, act: () => this.release() });
    }
    if (this.run) this.game.frameBlips.push(this.blip);
    // Vortex / carried pocket mesh.
    if (this.vortexOn) {
      this.vLife -= d;
      // advance from previous position stored in mesh
      const ox = this.vortexMesh.position.x, oz = this.vortexMesh.position.z;
      const moved = (this.vortexMesh.visible ? 1 : 0);
      const px = moved ? ox : p.x, pz = moved ? oz : p.z;
      const nx = px + this.vx * this.vSpeed * d, nz = pz + this.vz * this.vSpeed * d;
      const atBin = (nx - BX) ** 2 + (nz - BZ) ** 2 < 4;
      this.vortexMesh.position.set(nx, 2.1, nz);
      this.vortexMesh.rotation.y = this.spin;
      const pulse = 1 + Math.sin(this.spin * 2.2) * 0.12;
      this.vortexMesh.scale.set(this.vRadius * pulse, 1 + Math.sin(this.spin) * 0.08, this.vRadius * pulse);
      this.vortexMat.opacity = 0.38 + this.wind * 0.12;
      this.vortexMesh.visible = true;
      if (this.binRing) this.binRing.setColor(0x7df0ff);
      this.stepDebris(d, nx, nz);
      this.stepPeds(d, nx, nz);
      if (atBin || this.vLife <= 0) { this.vortexOn = false; this.vortexMesh.visible = false; }
    } else if (this.run && this.charge > 0 && this.onFoot()) {
      this.vortexMesh.position.set(p.x, 1.3 + Math.sin(this.game.time * 3) * 0.12, p.z);
      this.vortexMesh.rotation.y = this.spin * 1.4;
      const s = 0.45 + this.charge / 90;
      this.vortexMesh.scale.set(s, s, s);
      this.vortexMat.opacity = 0.3 + this.charge / 220;
      this.vortexMesh.visible = true;
    } else this.vortexMesh.visible = false;
    if (this.run) {
      for (const ped of this.peds) { ped.m.object.position.set(ped.x, 0, ped.z); ped.m.object.rotation.y = ped.yaw; ped.m.locomote(Math.hypot(ped.vx, ped.vz)); ped.m.update(d); }
      this.setHud(`TORNADO ${this.swept}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s - charge ${Math.round(this.charge)}%${this.charge > 0 && !this.nearStall(6) ? ' (leaking!)' : ''}`);
    } else if (near && this.inHours() && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 900) {
      this.setHud(`POCKET TORNADO - gather wind, sweep ${NEED} into the bin`);
    } else this.setHud('');
  }

  private stepDebris(d: number, cx: number, cz: number) {
    let dirty = false;
    for (const it of this.debris) {
      if (it.state === 0) {
        if ((it.x - cx) ** 2 + (it.z - cz) ** 2 < this.vRadius * this.vRadius) {
          it.state = 1; it.t = 0;
          it.vx = this.vx * 9 + -this.vz * 3; it.vz = this.vz * 9 + this.vx * 3;
          it.y = 1.2; dirty = true;
        }
      } else if (it.state === 1) {
        it.t += d; it.x += it.vx * d; it.z += it.vz * d; it.y = Math.max(0.45, it.y + Math.sin(it.t * 10) * d * 1.4); it.spin += d * 12; dirty = true;
        if ((it.x - BX) ** 2 + (it.z - BZ) ** 2 < 7) {
          it.state = 2; this.swept++; this.game.hud.toast(`SWEPT ${this.swept}/${NEED}`, it.kind === 1 ? 'Cone banked' : 'Crate banked');
        } else if (it.t > 2.5) { it.state = 0; it.vx = 0; it.vz = 0; it.y = 0.45; }
      }
    }
      if (dirty) this.syncDebris();
  }


  private stepPeds(d: number, cx: number, cz: number) {
    for (const ped of this.peds) {
      if ((ped.x - cx) ** 2 + (ped.z - cz) ** 2 < (this.vRadius + 0.6) ** 2 && Math.hypot(ped.vx, ped.vz) < 3) {
        ped.vx = this.vx * 7 + -this.vz * 2.5; ped.vz = this.vz * 7 + this.vx * 2.5;
      }
      if (Math.hypot(ped.vx, ped.vz) > 0.05) {
        ped.x += ped.vx * d; ped.z += ped.vz * d;
        ped.yaw = Math.atan2(ped.vx, ped.vz);
        ped.vx *= 1 - 1.6 * d; ped.vz *= 1 - 1.6 * d;
        if (!ped.heatDone && Math.hypot(ped.x - ped.sx, ped.z - ped.sz) > 6) {
          ped.heatDone = true;
          try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
          this.game.hud.toast('PED SWEPT!', '+10 heat - that one went flying');
        }
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.endRunSilently();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.vortexMat.dispose();
    this.binRing?.remove();
    this.boxes?.dispose(); this.cones?.dispose();
    this.hud?.remove();
    delete (this.game as any).pocketTornado;
  }

  private endRunSilently() { this.run = false; this.vortexOn = false; for (const p of this.peds) this.group.remove(p.m.object); this.peds.length = 0; this.setHud(''); }
}
