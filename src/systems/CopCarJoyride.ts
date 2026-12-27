import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 82, CZ = -82;
const PARK_X = 70, PARK_Z = -70; // pavement west of x=82, 12 m off both roads; car spawns here only for a run
const DURATION = 240;
const CP_R = 12;
const RAM_SPEED = 15;
const RAM_R = 4.6;
// Dream phase (folded in from DreamDoorHeist): after the 3 checkpoints the
// door opens on the south pavement of the 82, -82 crossing, 12 m off the
// road centre so the lanes stay drivable. Pocket 4 shards on foot; the same
// PAY.gig payout as the joyride, no second system or prompt.
const DOOR_X = 82, DOOR_Z = -94;
const DREAM_TIME = 180;
const HOLD_S = 1.5;
const WORK_R = 4;
const COLLAPSE_EVERY = 25;
const COLLAPSE_LEN = 4;
const DREAM_SHARDS: ReadonlyArray<readonly [number, number]> = [[-5, -3], [5, -3], [-5, 4], [5, 4]];
const CHECKPOINTS: ReadonlyArray<{ x: number; z: number; name: string }> = [
  { x: 82, z: -41, name: 'North gate' },
  { x: 164, z: -82, name: 'East depot' },
  { x: 82, z: -164, name: 'South harbour' },
];
interface Barrier { x: number; z: number; spanX: boolean; hit: boolean; mesh: THREE.Mesh | null; col: RAPIER.Collider | null }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CopCarJoyride implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private cpRing: InstHandle;
  private disposed = false;
  private car: Vehicle | null = null;
  private active = false;
  private phase: 'joyride' | 'dream' = 'joyride';
  private index = 0;
  private timeLeft = 0;
  private rams = 0;
  private dreamIdx = 0;
  private collapseT = COLLAPSE_EVERY;
  private collapseLeft = 0;
  private pulseT = 0;
  private doorMat: THREE.MeshBasicMaterial | null = null;
  private doorSlab: THREE.Mesh | null = null;
  private shards: InstBatch | null = null;
  private dummy = new THREE.Object3D();
  private barriers: Barrier[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PARK_X, z: PARK_Z, color: '#ff3040', size: 10 };

  constructor(private game: Game) {
    (game as any).copCarJoyride = this;
    this.group.name = 'cop-car-joyride';
    game.gfx.scene.add(this.group);
    this.buildBarriers();
    this.buildDreamDoor();
    props.add(this.group, 'sign', { x: PARK_X, z: PARK_Z, rotY: Math.PI / 2, text: 'JOYRIDE', color: 0xff3040 });
    this.ring = inst.add('ring', { x: PARK_X, y: 0.06, z: PARK_Z, scale: 2.4, color: 0xff3040, owner: this.group });
    this.cpRing = inst.add('hoopEmber', { x: CX, y: 0, z: CZ, scale: 6, color: 0xff3040, owner: this.group });
    this.cpRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ff98a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'BUSTED', 'the patrol car was left behind'); });
    // No parked car at rest: the patrol car spawns only when a joyride starts.
  }

  busy(): boolean { return this.active; }

  private buildDreamDoor() {
    this.doorMat = mats.uniqueBasic({ color: 0xb388ff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false, fog: false });
    this.doorSlab = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 5.2), this.doorMat);
    this.doorSlab.position.set(DOOR_X, 2.7, DOOR_Z);
    this.doorSlab.visible = false;
    this.doorSlab.castShadow = false;
    this.doorSlab.userData.hero = true;
    this.group.add(this.doorSlab);
    this.shards = inst.batch('orb', 4, { owner: this.group, color: 0xc9a6ff, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.hideShards();
  }

  private placeShard(i: number, x: number, y: number, z: number, scale = 1) {
    if (!this.shards) return;
    this.dummy.position.set(x, y, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(scale);
    this.dummy.updateMatrix();
    this.shards.setMatrixAt(i, this.dummy.matrix);
  }

  private hideShards() { for (let i = 0; i < 4; i++) this.placeShard(i, 0, -50, 0, 0.001); }

  private spawnParked() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(PARK_X, 0.9, PARK_Z), 0);
    v.input.handbrake = true;
    this.car = v;
  }

  private buildBarriers() {
    const spots: Array<[number, number, boolean]> = [[82, -62, true], [123, -82, false], [82, -123, true]];
    for (const [x, z, spanX] of spots) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (geo: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => {
        parts.push(tint(geo, hex)); parts[parts.length - 1].translate(px, py, pz);
      };
      const len = spanX ? 8 : 0.7, wid = spanX ? 0.7 : 8;
      push(new THREE.BoxGeometry(len, 0.5, wid).toNonIndexed(), 0xd8d8d8, 0, 0.25, 0);
      push(new THREE.BoxGeometry(len, 0.45, wid).toNonIndexed(), 0xe03a2a, 0, 0.72, 0);
      const px1 = spanX ? -3.4 : 0, pz1 = spanX ? 0 : -3.4, px2 = spanX ? 3.4 : 0, pz2 = spanX ? 0 : 3.4;
      push(new THREE.BoxGeometry(0.5, 1.1, 0.5).toNonIndexed(), 0x3a3f47, px1, 0.55, pz1);
      push(new THREE.BoxGeometry(0.5, 1.1, 0.5).toNonIndexed(), 0x3a3f47, px2, 0.55, pz2);
      push(new THREE.BoxGeometry(spanX ? 8 : 0.9, 0.25, spanX ? 0.9 : 8).toNonIndexed(), 0xffd23f, 0, 1.12, 0);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      let mesh: THREE.Mesh | null = null;
      if (geo) {
        mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
        // Shift 1 m along the span: the 8 m bar covers -3..+5, leaving the
        // + side lane 4 m wide (9-5) and the - side 6 m, so both right-hand
        // lanes stay open. Shown only while a run is active.
        mesh.position.set(x + (spanX ? 1 : 0), 0, z + (spanX ? 0 : 1));
        mesh.visible = false;
        mesh.castShadow = false; mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.group.add(mesh);
      }
      this.barriers.push({ x, z, spanX, hit: false, mesh, col: null });
    }
  }

  private startJoyride() {
    if (this.active || this.game.dead) return;
    this.spawnParked();
    if (!this.car || this.car.destroyed) return;
    const p = this.game.player;
    if (p.vehicle && p.vehicle !== this.car) p.exit();
    p.enter(this.car);
    this.car.input.handbrake = false;
    this.car.siren = true;
    this.active = true;
    this.index = 0;
    this.timeLeft = DURATION;
    this.rams = 0;
    for (const b of this.barriers) { b.hit = false; this.resetBarrier(b); }
    this.game.bus.emit('mission', { kind: 'start', id: 'cop-car-joyride', text: 'Cop car joyride - hit the checkpoints' });
    this.game.hud.toast('JOYRIDE', `Siren on - 3 checkpoints, ${DURATION / 60} minutes`);
    try { this.game.wanted?.addHeat(30); } catch { /* wanted optional */ }
  }

  private resetBarrier(b: Barrier) {
    b.hit = false;
    if (b.mesh) b.mesh.visible = true;
    if (!b.col) {
      b.col = this.game.world.createCollider(b.spanX ? RAPIER_Cuboid(4, 0.5, 0.4, b.x + 1, 0.5, b.z) : RAPIER_Cuboid(0.4, 0.5, 4, b.x, 0.5, b.z + 1));
    }
  }

  private hideBarriers() {
    for (const b of this.barriers) {
      if (b.mesh) b.mesh.visible = false;
      if (b.col) { try { this.game.world.removeCollider(b.col, false); } catch { /* gone */ } b.col = null; }
    }
  }

  private ram(b: Barrier) {
    b.hit = true; this.rams++;
    if (b.mesh) b.mesh.visible = false;
    if (b.col) { try { this.game.world.removeCollider(b.col, false); } catch { /* gone */ } b.col = null; }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'barricade ram' });
    this.game.hud.toast('BARRICADE RAMMED', `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactHeavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(b.x, 1, b.z) });
  }

  private hitCheckpoint() {
    const cp = CHECKPOINTS[this.index];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'checkpoint' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cop-car-joyride' });
    try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
    this.game.hud.toast('CHECKPOINT', `${cp.name} - +${PAY.petty} dollars - heat up`);
    this.index++;
    if (this.index >= CHECKPOINTS.length) this.enterDream();
  }

  private enterDream() {
    this.phase = 'dream';
    this.dreamIdx = 0;
    this.timeLeft = DREAM_TIME;
    this.collapseT = COLLAPSE_EVERY;
    this.collapseLeft = 0;
    this.pulseT = 0;
    this.hideBarriers();
    if (this.car && !this.car.destroyed) this.car.siren = false;
    if (this.game.player.vehicle === this.car) this.game.player.exit();
    if (this.doorSlab) this.doorSlab.visible = true;
    for (let k = 0; k < 4; k++) this.placeShard(k, DOOR_X + DREAM_SHARDS[k][0], 1.6, DOOR_Z + DREAM_SHARDS[k][1], k === 0 ? 1 : 0.6);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cop-car-joyride' });
    this.game.hud.toast('THE DREAM DOOR OPENS', `Step out - pocket 4 shards at the crossing, ${DOOR_Z} side, finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private pocketShard() {
    if (this.phase !== 'dream') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const wasCollapsing = this.collapseLeft > 0;
    this.placeShard(this.dreamIdx, 0, -50, 0, 0.001);
    if (wasCollapsing) this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.bus.emit('cash', { amount: pay, reason: 'dream shard' });
    this.game.bus.emit('crime', { kind: 'dream-door-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.hud.toast(`DREAM SHARD ${this.dreamIdx + 1}/4`, wasCollapsing ? `+${pay} dollars, but the collapse costs 10 s` : (wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`));
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.dreamIdx++;
    if (this.dreamIdx >= DREAM_SHARDS.length) this.end(true, 'JOYRIDE COMPLETE', `Dream door opened - +${PAY.gig} dollars banked`);
  }

  private end(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'joyride';
    this.blip.color = '#ff3040';
    this.hideBarriers();
    if (this.doorSlab) this.doorSlab.visible = false;
    this.hideShards();
    if (this.car && !this.car.destroyed) this.car.siren = false;
    this.cpRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cop-car-joyride' });
    if (ok) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cop car joyride' });
    this.game.hud.toast(big, small);
    this.setHud('');
    // Run over: the patrol car leaves with the run (if the player is still
    // driving it, update() removes it as soon as they step out).
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
      this.car = null;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 320 * 320;
    if (far && !this.active) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.car || this.car.destroyed) this.car = null;
    if (!this.active) {
      // At rest only the sign and ring remain: no patrol car on the pavement.
      if (this.car && this.game.player.vehicle !== this.car) {
        try { this.game.removeVehicle(this.car); } catch { /* gone */ }
        this.car = null;
      }
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - PARK_X) ** 2 + (p.z - PARK_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'cop-car-joyride-steal', x: PARK_X, y: 1, z: PARK_Z, r: 5, priority: 4, vehicleOk: true,
          label: 'Steal the patrol car - joyride',
          act: () => this.startJoyride(),
        });
      }
      return;
    }
    const car = this.car;
    if (this.phase === 'dream') { this.stepDream(dt); return; }
    if (!car || this.game.player.vehicle !== car || this.game.dead) { this.end(false, 'JOYRIDE OVER', 'you left the patrol car'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'TIME UP', 'the checkpoint run ran cold'); return; }
    const cp = CHECKPOINTS[this.index];
    this.blip.x = cp.x; this.blip.z = cp.z;
    this.game.frameBlips.push(this.blip);
    this.cpRing.set(cp.x, 0.06, cp.z, 6 + Math.sin(this.game.time * 4) * 0.6);
    this.cpRing.setColor(this.index === 2 ? 0xffd23f : 0xff3040);
    const p = car.position;
    if ((p.x - cp.x) ** 2 + (p.z - cp.z) ** 2 < CP_R * CP_R) this.hitCheckpoint();
    if (this.active && this.phase === 'joyride') {
      const spd = Math.abs(car.speed);
      if (spd > RAM_SPEED) {
        for (const b of this.barriers) {
          if (!b.hit && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < RAM_R * RAM_R) this.ram(b);
        }
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`CHECKPOINT ${this.index + 1}/3 - ${CHECKPOINTS[this.index].name} - ${mins}:${String(secs).padStart(2, '0')} - RAMS ${this.rams}`);
    }
  }

  private stepDream(dt: number) {
    if (this.game.dead || this.game.player.vehicle) { this.end(false, 'DREAM LOST', 'the door closes on a moving car'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'TIME UP', 'the dream collapsed'); return; }
    if (this.collapseLeft > 0) {
      this.collapseLeft -= dt;
      if (this.collapseLeft <= 0) this.collapseLeft = 0;
    } else {
      this.collapseT -= dt;
      if (this.collapseT <= 0) {
        this.collapseLeft = COLLAPSE_LEN; this.collapseT = COLLAPSE_EVERY;
        this.game.hud.toast('THE DREAM IS COLLAPSING', 'Pocketing a shard right now costs 10 seconds');
      }
    }
    const [sx, sz] = DREAM_SHARDS[this.dreamIdx];
    this.blip.x = DOOR_X + sx; this.blip.z = DOOR_Z + sz; this.blip.color = '#c9a6ff';
    this.game.frameBlips.push(this.blip);
    const cam = this.game.gfx.camera.position;
    const nearDoor = (cam.x - DOOR_X) ** 2 + (cam.z - DOOR_Z) ** 2 < 260 * 260;
    if (nearDoor) {
      this.pulseT += dt;
      const collapsing = this.collapseLeft > 0;
      if (this.doorMat) {
        this.doorMat.opacity = collapsing ? 0.35 + 0.35 * Math.sin(this.pulseT * 14) : 0.6 + 0.2 * Math.sin(this.pulseT * 2.4);
        this.doorMat.color.setHex(collapsing ? 0xff8844 : 0xb388ff);
      }
      this.cpRing.set(DOOR_X + sx, 0.06, DOOR_Z + sz, 3 + Math.sin(this.pulseT * 5) * 0.3);
      this.cpRing.setColor(collapsing ? 0xff8800 : 0xc9a6ff);
      this.cpRing.setVisible(true);
      for (let k = 0; k < 4; k++) {
        if (k < this.dreamIdx) continue;
        this.placeShard(k, DOOR_X + DREAM_SHARDS[k][0], 1.6 + Math.sin(this.pulseT * 2.6 + k * 1.3) * 0.25, DOOR_Z + DREAM_SHARDS[k][1], k === this.dreamIdx ? 1 + 0.12 * Math.sin(this.pulseT * 4) : 0.6);
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`DREAM SHARD ${this.dreamIdx + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left${this.collapseLeft > 0 ? ' - COLLAPSING: pocketing costs 10 s' : ` - collapse in ${Math.ceil(this.collapseT)} s`} - finish pays ${PAY.gig} dollars`);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && (p.x - (DOOR_X + sx)) ** 2 + (p.z - (DOOR_Z + sz)) ** 2 < WORK_R * WORK_R) {
      const wanted = this.game.wanted.level > 0;
      (this.game as any).interact?.offer({
        id: 'cop-car-joyride-dream-shard', x: DOOR_X + sx, y: 1, z: DOOR_Z + sz, r: WORK_R, priority: 8, hold: HOLD_S,
        label: `Hold to pocket dream shard ${this.dreamIdx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.collapseLeft > 0 ? ' - COLLAPSING: -10 s' : ''}`,
        act: () => this.pocketShard(),
      });
    }
  }

  debug() {
    return {
      active: this.active, phase: this.phase, visible: this.group.visible, hasCar: !!this.car && !this.car?.destroyed,
      index: this.index, dreamIdx: this.dreamIdx, collapsing: this.collapseLeft > 0,
      rams: this.rams, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      x: PARK_X, z: PARK_Z, siren: !!this.car && this.car.siren,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed) {
      this.car.siren = false;
      if (this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    }
    this.car = null;
    for (const b of this.barriers) if (b.col) { try { this.game.world.removeCollider(b.col, false); } catch { /* gone */ } b.col = null; }
    try { this.shards?.dispose(); } catch { /* gone */ }
    try { this.doorSlab?.geometry.dispose(); this.doorMat?.dispose(); } catch { /* gone */ }
    this.doorSlab = null; this.doorMat = null; this.shards = null;
    try { this.ring.remove(); this.cpRing.remove(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).copCarJoyride;
  }
}
function RAPIER_Cuboid(hx: number, hy: number, hz: number, x: number, y: number, z: number) {
  return RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z);
}
