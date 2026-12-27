import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -620, CZ = -540;          // anchor / shore reference
const STALL_X = -630, STALL_Z = -540; // 15 m east of the waterline (x ~ -645)
const SEA_Y = -0.6;
const PX = -672, PZ = -540;          // play centre, open water
const NEAR = 300;
const RUN_TIME = 300;
const BERTHS: { x: number; z: number }[] = [
  { x: -694, z: -540 }, // west
  { x: -672, z: -566 }, // north
  { x: -672, z: -514 }, // south
  { x: -692, z: -518 }, // south-west
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _hands = new THREE.Vector3();

function merged(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  geo = geo.toNonIndexed();
  if (ry) geo.rotateY(ry);
  geo.translate(x, y, z);
  return geo;
}

export class WakeBargePush implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private barge = new THREE.Group();
  private berths: InstBatch;
  private hands: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#37d8ff', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private prevCamDist = 6.5;
  private running = false;
  private timeLeft = 0;
  private done: boolean[] = [false, false, false, false];
  private dwell = [0, 0, 0, 0];
  private doneCount = 0;
  private touched = false;
  private touchCd = 0;
  private wakeT = 0;
  private wakes: { h: ReturnType<typeof inst.add>; life: number }[] = [];
  // boat state
  private bx = -660; private bz = -540; private byaw = -Math.PI / 2; private bspeed = 0;
  // barge state
  private gx = -672; private gz = -540; private gyaw = 0.3; private gvx = 0; private gvz = 0;
  private craft: { mesh: THREE.Object3D; root: THREE.Object3D };

  constructor(private game: Game) {
    (game as any).wakeBargePush = this;
    this.group.name = 'wake-barge-push';
    this.game.gfx.scene.add(this.group);
    this.craft = { mesh: this.boat, root: this.boat };
    this.buildSetDressing();
    this.buildBoat(this.boat, 0x2fd8ff);
    this.group.add(this.boat);
    const moored = this.makeBoatMesh(0xffb02e);
    moored.position.set(-649, SEA_Y + 0.35, -534); // clear of the liner at the cruise terminal (CruiseDay.ts)
    moored.rotation.y = 0.7;
    this.group.add(moored);
    this.buildBarge();
    this.group.add(this.barge);
    this.berths = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(BERTHS[i].x, SEA_Y + 0.12, BERTHS[i].z);
      this.berths.setMatrixAt(i, _m);
      this.berths.setColorAt(i, _c.set(0xffd23f));
    }
    this.buildHands();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false, true); });
    this.syncBoatMesh(0);
    this.syncBargeMesh(0);
  }

  busy(): boolean { return this.running; }
  debug() {
    return { active: this.running, visible: this.group.visible, berths: this.doneCount, timeLeft: Math.ceil(this.timeLeft), touched: this.touched };
  }

  private buildSetDressing() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'WAKE PUSH', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: -628, z: -549, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: -632, z: -531, rotY: -Math.PI / 2, color: 0x9fe8ff });
    props.add(this.group, 'crates', { x: -626, z: -547, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: -634, z: -534, rotY: -0.2, color: 0xff8a3d });
    props.add(this.group, 'bench', { x: -628, z: -533, rotY: Math.PI / 2 });
    props.add(this.group, 'neon', { x: STALL_X, y: 3.6, z: STALL_Z + 2.4, rotY: -Math.PI / 2, text: 'NO TOUCHING', color: 0xff5a8a });
    // dock planks + posts (merged, one draw)
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) parts.push(merged(new THREE.BoxGeometry(1.9, 0.18, 2.2), -644 + i * 1.95, 0.28, STALL_Z));
    for (let i = 0; i < 5; i++) parts.push(merged(new THREE.BoxGeometry(0.3, 1.2, 0.3), -643.5 + i * 4, -0.3, STALL_Z - 1.9));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.look('wood'));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private makeBoatMesh(color: number): THREE.Group {
    const g = new THREE.Group();
    const hullGeo = new THREE.BoxGeometry(2, 0.7, 6).toNonIndexed();
    const bowGeo = new THREE.BoxGeometry(2, 0.6, 1.6).toNonIndexed();
    bowGeo.rotateY(Math.PI / 4); bowGeo.translate(0, 0.05, 3.5);
    const hg = mergeGeometries([hullGeo, bowGeo], false);
    if (hg) {
      this.myGeos.push(hg);
      const hull = new THREE.Mesh(hg, mats.std({ color, roughness: 0.35, metalness: 0.4 }));
      hull.castShadow = false;
      g.add(hull);
    }
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.9, 2.2), mats.std({ color: 0xf2f4f6, roughness: 0.4, metalness: 0.2 }));
    cab.position.set(0, 0.75, -0.6); cab.castShadow = false;
    g.add(cab);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 0.1), mats.basic({ color: 0x9fe8ff }));
    glass.position.set(0, 0.85, 0.55); glass.castShadow = false;
    g.add(glass);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.6, 6), mats.std({ color: 0x333333, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(0.7, 1.2, -1.6); pole.castShadow = false;
    g.add(pole);
    this.myGeos.push(cab.geometry, glass.geometry, pole.geometry);
    return g;
  }

  private buildBoat(g: THREE.Group, color: number) {
    const built = this.makeBoatMesh(color);
    for (const child of built.children) g.add(child);
  }

  private buildBarge() {
    const hull = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.1, 8), mats.std({ color: 0x4a5a66, roughness: 0.6, metalness: 0.5 }));
    hull.position.y = 0.1; hull.castShadow = false;
    this.barge.add(hull);
    const rim = new THREE.Mesh(new THREE.BoxGeometry(3.7, 0.3, 8.3), mats.std({ color: 0xff8a3d, roughness: 0.55, metalness: 0.3 }));
    rim.position.y = 0.72; rim.castShadow = false;
    this.barge.add(rim);
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.4, 2.6), mats.std({ color: 0x2f8f5b, roughness: 0.7 }));
    c1.position.set(0, 1.5, -2.2); c1.castShadow = false;
    this.barge.add(c1);
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.4, 2.6), mats.std({ color: 0x2a6fd8, roughness: 0.7 }));
    c2.position.set(0, 1.5, 1.8); c2.castShadow = false;
    this.barge.add(c2);
    const mast = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.6, 0.18), mats.std({ color: 0xdddddd, roughness: 0.5 }));
    mast.position.set(1.3, 2.2, 0); mast.castShadow = false;
    this.barge.add(mast);
    this.myGeos.push(hull.geometry, rim.geometry, c1.geometry, c2.geometry, mast.geometry);
  }

  private buildHands() {
    const spots: [number, number, number][] = [
      [STALL_X - 2.4, STALL_Z - 2, -Math.PI / 2], [STALL_X + 2.6, STALL_Z + 1.5, Math.PI], [-636, -537, -1.2], [-643, -546, 0.4],
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.hands.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    const h = this.game.gfx.timeOfDay;
    if (h < 9 || h >= 18) { this.game.hud.toast('WAKE PUSH CLOSED', 'Open 09:00 to 18:00'); return; }
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'wake barge push entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`); return;
    }
    this.done = [false, false, false, false];
    this.dwell = [0, 0, 0, 0];
    this.doneCount = 0; this.touched = false; this.touchCd = 0;
    this.timeLeft = RUN_TIME;
    this.bx = -660; this.bz = -540; this.byaw = -Math.PI / 2; this.bspeed = 0;
    this.gx = PX; this.gz = PZ; this.gyaw = 0.3; this.gvx = 0; this.gvz = 0;
    for (let i = 0; i < 4; i++) this.berths.setColorAt(i, _c.set(0xffd23f));
    this.running = true;
    const p = this.game.player;
    this.prevCamDist = this.game.camDist;
    (this.game as any).flying = this.craft;
    p.body.setEnabled(false);
    p.mesh.visible = false;
    this.game.camDist = 6;
    this.game.camYaw = this.byaw + Math.PI;
    this.game.hud.toast('WAKE PUSH', 'Circle the barge - push it with the wake, never touch it');
    this.game.bus.emit('mission', { kind: 'start', id: 'wake-barge-push', text: 'Push the barge into 4 berths with your wake' });
    this.syncBoatMesh(0);
    this.syncBargeMesh(0);
  }

  private endRun(success: boolean, died = false) {
    if (!this.running) return;
    this.running = false;
    const p = this.game.player;
    (this.game as any).flying = null;
    (this.game as any).craftExitT = this.game.time;
    if (!died) {
      p.body.setEnabled(true);
      p.body.setTranslation({ x: STALL_X + 1, y: 1.0, z: STALL_Z + 3 }, true);
      p.position.set(STALL_X + 1, 0.9, STALL_Z + 3);
      p.velocity.set(0, 0, 0);
      p.mesh.visible = true;
      p.mesh.position.copy(p.position);
    }
    this.game.camDist = this.prevCamDist;
    this.setHud('');
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all 4 berths' });
      this.game.hud.toast('ALL 4 BERTHS', `+${PAY.job} dollars`);
      if (!this.touched) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'untouched barge' });
        this.game.hud.toast('UNTOUCHED BARGE', `+${PAY.score} dollars bonus`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'wake-barge-push' });
    } else if (!died) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wake-barge-push' });
    }
  }

  private syncBoatMesh(dt: number) {
    this.boat.position.set(this.bx, SEA_Y + 0.35 + Math.sin(this.game.time * 1.4) * 0.05, this.bz);
    this.boat.rotation.set(Math.sin(this.game.time * 1.1) * 0.02, this.byaw, -this.bspeed * 0.008);
    void dt;
  }

  private syncBargeMesh(dt: number) {
    this.barge.position.set(this.gx, SEA_Y + 0.28 + Math.sin(this.game.time * 1.2 + 1) * 0.06, this.gz);
    this.barge.rotation.set(Math.sin(this.game.time * 0.9) * 0.015, this.gyaw, Math.sin(this.game.time * 1.05) * 0.02);
    void dt;
  }

  private spawnWake() {
    const sx = this.bx - Math.sin(this.byaw) * 4.2, sz = this.bz - Math.cos(this.byaw) * 4.2;
    const h = inst.add('ring', { x: sx, y: SEA_Y + 0.12, z: sz, scale: 1, color: 0xdff6ff, owner: this.group });
    this.wakes.push({ h, life: 0 });
  }

  private stepBoat(dt: number) {
    const inp = this.game.input;
    const thr = inp.axis('KeyS', 'KeyW');
    const steer = inp.axis('KeyA', 'KeyD');
    this.bspeed += thr * 7 * dt;
    this.bspeed -= this.bspeed * (thr ? 0.35 : 1.1) * dt;
    if (inp.down('Space')) this.bspeed *= Math.exp(-3 * dt);
    this.bspeed = THREE.MathUtils.clamp(this.bspeed, -4, 11);
    this.byaw += steer * THREE.MathUtils.clamp(this.bspeed / 5, -1, 1) * 1.15 * dt;
    const fx = Math.sin(this.byaw), fz = Math.cos(this.byaw);
    this.bx += fx * this.bspeed * dt;
    this.bz += fz * this.bspeed * dt;
    if (this.bx > -647.5) { this.bx = -647.5; this.bspeed *= 0.5; }
    if (this.bx < -706) { this.bx = -706; this.bspeed *= 0.5; }
    if (this.bz > -488) { this.bz = -488; this.bspeed *= 0.5; }
    if (this.bz < -592) { this.bz = -592; this.bspeed *= 0.5; }
    this.syncBoatMesh(dt);
    // seat the player at the helm
    const p = this.game.player;
    const hx = this.bx + fx * 0.6, hz = this.bz + fz * 0.6;
    p.body.setTranslation({ x: hx, y: 1.0, z: hz }, false);
    p.position.set(hx, 0.4, hz);
    p.velocity.set(0, 0, 0);
    p.moveSpeed = 0;
    p.grounded = true;
    p.facing = this.byaw;
    p.mesh.position.copy(p.position);
    p.mesh.rotation.y = this.byaw;
    if (Math.abs(this.bspeed) > 2.5) {
      this.wakeT -= dt;
      if (this.wakeT <= 0) { this.wakeT = 0.13; this.spawnWake(); }
    }
  }

  private stepBarge(dt: number) {
    const sx = this.bx - Math.sin(this.byaw) * 4.2, sz = this.bz - Math.cos(this.byaw) * 4.2;
    const dx = this.gx - sx, dz = this.gz - sz;
    const dist = Math.hypot(dx, dz);
    if (dist < 15 && dist > 0.001 && Math.abs(this.bspeed) > 2.5) {
      const fall = 1 - dist / 15;
      const fwdX = Math.sin(this.byaw), fwdZ = Math.cos(this.byaw);
      let px = (dx / dist) - fwdX * 0.3, pz = (dz / dist) - fwdZ * 0.3;
      const pl = Math.hypot(px, pz) || 1;
      const acc = this.bspeed * this.bspeed * 0.16 * fall;
      this.gvx += (px / pl) * acc * dt;
      this.gvz += (pz / pl) * acc * dt;
    }
    const drag = Math.exp(-0.55 * dt);
    this.gvx *= drag; this.gvz *= drag;
    const sp = Math.hypot(this.gvx, this.gvz);
    if (sp > 3.2) { this.gvx *= 3.2 / sp; this.gvz *= 3.2 / sp; }
    this.gx += this.gvx * dt;
    this.gz += this.gvz * dt;
    if (this.gx > -648.5) { this.gx = -648.5; this.gvx = Math.min(0, this.gvx); }
    if (this.gx < -704) { this.gx = -704; this.gvx = Math.max(0, this.gvx); }
    if (this.gz > -588) { this.gz = -588; this.gvz = Math.min(0, this.gvz); }
    if (this.gz < -492) { this.gz = -492; this.gvz = Math.max(0, this.gvz); }
    if (sp > 0.4) {
      const want = Math.atan2(this.gvx, this.gvz);
      let d = want - this.gyaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.gyaw += d * Math.min(1, 0.7 * dt);
    }
    this.syncBargeMesh(dt);
    // touch: boat vs barge footprint in barge-local space
    this.touchCd -= dt;
    const lx = Math.cos(this.gyaw) * (this.bx - this.gx) + Math.sin(this.gyaw) * (this.bz - this.gz);
    const lz = -Math.sin(this.gyaw) * (this.bx - this.gx) + Math.cos(this.gyaw) * (this.bz - this.gz);
    if (this.touchCd <= 0 && Math.abs(lx) < 5.4 && Math.abs(lz) < 2.9) {
      this.touchCd = 1.5;
      this.touched = true;
      takeUpTo(this.game, PAY.petty, 'touched the barge');
      this.dwell = [0, 0, 0, 0];
      let nearest = -1, nd = 1e9;
      for (let i = 0; i < 4; i++) {
        const d = Math.hypot(this.gx - BERTHS[i].x, this.gz - BERTHS[i].z);
        if (d < nd) { nd = d; nearest = i; }
      }
      if (nearest >= 0 && nd < 10 && this.done[nearest]) {
        this.done[nearest] = false;
        this.doneCount--;
        this.berths.setColorAt(nearest, _c.set(0xffd23f));
        this.game.hud.toast('TOUCHED THE BARGE', `-${PAY.petty} dollars - berth reset`);
      } else {
        this.game.hud.toast('TOUCHED THE BARGE', `-${PAY.petty} dollars - push with the wake`);
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _hands.set(this.gx, 1, this.gz) });
    }
    // berths: hands-free dwell, no touch needed
    for (let i = 0; i < 4; i++) {
      if (this.done[i]) continue;
      const d = Math.hypot(this.gx - BERTHS[i].x, this.gz - BERTHS[i].z);
      if (d < 3.4) {
        this.dwell[i] += dt;
        if (this.dwell[i] >= 1) {
          this.done[i] = true;
          this.doneCount++;
          this.berths.setColorAt(i, _c.set(0x3cdc5a));
          this.game.bus.emit('cash', { amount: PAY.petty, reason: `berth ${i + 1}` });
          this.game.hud.toast(`BERTH ${this.doneCount}/4`, `+${PAY.petty} dollars`);
          if (this.doneCount >= 4) { this.endRun(true); return; }
        }
      } else this.dwell[i] = Math.max(0, this.dwell[i] - dt * 2);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.running) return;
    // wake foam ages always while running (cheap, few handles)
    for (let i = this.wakes.length - 1; i >= 0; i--) {
      const w = this.wakes[i];
      w.life += d;
      if (w.life > 1.4) { w.h.remove(); this.wakes.splice(i, 1); }
      else w.h.set(w.h.m[12], SEA_Y + 0.12, w.h.m[14], 1 + w.life * 3);
    }
    if (this.running) {
      this.timeLeft -= d;
      if (this.game.input.pressed('KeyF') || this.game.dead) { this.endRun(false); return; }
      this.stepBoat(d);
      if (this.running) this.stepBarge(d);
      if (this.running) {
        if (this.timeLeft <= 0) { this.endRun(false); return; }
        const t = Math.ceil(this.timeLeft);
        this.setHud(`BERTHS ${this.doneCount}/4 - ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} left - push with the wake`);
      }
      return;
    }
    // idle: gentle bob, offers, blip, dockhands
    this.syncBoatMesh(d);
    this.syncBargeMesh(d);
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    if (h >= 9 && h < 18 && !this.game.player.vehicle && !(this.game as any).flying && !this.game.dead
      && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'wake-barge-push', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3,
        label: `Wake push - ${PAY.petty} dollars entry`,
        act: () => this.startRun(),
      });
    }
    if (cam.distanceToSquared(_hands.set(CX, 0, CZ)) < 120 * 120) {
      for (const m of this.hands) m.update(d);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.running) {
      this.running = false;
      (this.game as any).flying = null;
      const p = this.game.player;
      p.body.setEnabled(true);
      p.body.setTranslation({ x: STALL_X + 1, y: 1.0, z: STALL_Z + 3 }, true);
      p.position.set(STALL_X + 1, 0.9, STALL_Z + 3);
      p.mesh.visible = true;
    }
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.berths.dispose();
    for (const w of this.wakes) w.h.remove();
    this.wakes.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).wakeBargePush;
  }
}
