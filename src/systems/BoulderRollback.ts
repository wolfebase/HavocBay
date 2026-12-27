// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 380, CZ = -2170;
const GY = 79.8;
const OPEN_H = 9, CLOSE_H = 17;
const RUN_TIME = 240, NEAR = 300, BOULDER_R = 1.6;
const START_Z = CZ + 18;                       // boulder start (downhill end)
const RING_Z = [CZ + 8, CZ - 4, CZ - 16];      // in order, uphill = -z
const RING_D = [10, 22, 34];                   // progress (metres uphill from start) of each ring
const PUSH_ACCEL = 8, DOWN_ACCEL = 5, SLOPE_ACCEL = 3.4, REACH = 4.4;

const _m = new THREE.Matrix4();
const _f = { x: 0, y: 0, z: 0 };
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class BoulderRollback implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private boulderMesh!: THREE.Mesh;
  private boulderGeo: THREE.BufferGeometry | null = null;
  private boulderMat: THREE.MeshStandardMaterial | null = null;
  private body: RAPIER.RigidBody | null = null;
  private rings!: InstBatch;
  private startMark: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = RUN_TIME;
  private nextRing = 0;
  private hit: boolean[] = [false, false, false];
  private charged: boolean[] = [false, false, false];  // rollback fee already taken for this ring
  private fullRollback = false;
  private wasRollingBack = false;
  private pushing = false;
  private wasPushing = false;
  private ringColors: number[] = [0xffd23f, 0xffd23f, 0xffd23f];

  constructor(private game: Game) {
    (game as any).boulderRollback = this;
    this.group.name = 'boulder-rollback';
    game.gfx.scene.add(this.group);
    let gy = GY;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    this.build(gy);
    this.buildBoulder(gy);
    this.buildBody(gy);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build(gy: number) {
    // Dirt lane, side berms and chalk chevrons (uphill = -z), merged per material.
    const parts: THREE.BufferGeometry[] = [];
    part(parts, 0x8a6a44, CX, gy + 0.06, CZ, 5.4, 0.12, 44);                       // lane bed
    part(parts, 0x6f5638, CX - 3.2, gy + 0.22, CZ, 1.1, 0.44, 44);                 // west berm
    part(parts, 0x6f5638, CX + 3.2, gy + 0.22, CZ, 1.1, 0.44, 44);                 // east berm
    for (let i = 0; i < 6; i++) {
      const z = CZ + 16 - i * 6;
      part(parts, 0xffd23f, CX, gy + 0.14, z, 3.2, 0.04, 0.5, 0.35);              // chevron bars
      part(parts, 0xffd23f, CX, gy + 0.14, z - 0.7, 3.2, 0.04, 0.5, -0.35);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 1 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Props: stall at the downhill end, lamps, floodlight and a gantry over the top ring.
    props.add(this.group, 'stall', { x: CX - 7, y: gy, z: CZ + 20, rotY: 0.5, text: 'BOULDER\nPUSH', color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX + 5, y: gy, z: CZ + 19, color: 0x24332f });
    props.add(this.group, 'lamp', { x: CX - 5, y: gy, z: CZ - 14, color: 0x24332f });
    props.add(this.group, 'floodlight', { x: CX + 6, y: gy, z: CZ - 19, rotY: -0.6, color: 0xf0b01c });
    props.add(this.group, 'gantry', { x: CX, y: gy, z: RING_Z[2], rotY: Math.PI / 2, text: 'TOP RING', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 6.5, y: gy, z: CZ + 17.5, rotY: 0.3, color: 0xb07a3a });
    props.add(this.group, 'barrels', { x: CX + 6.5, y: gy, z: CZ + 15, rotY: -0.2, color: 0xc8432a });
    props.add(this.group, 'cones', { x: CX - 4.5, y: gy, z: CZ + 21, rotY: 0, color: 0xf0621c });
    // 3 checkpoint rings in one batch (upright hoops facing along the track).
    this.rings = inst.batch('hoopEmber', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0xffd23f });
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(CX, gy + 2.2, RING_Z[i]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(0xffd23f));
    }
    this.startMark = inst.add('ring', { x: CX, y: gy + 0.06, z: START_Z, scale: 3, color: 0x3cdc5a, owner: this.group });
  }

  private buildBoulder(gy: number) {
    const geo = new THREE.IcosahedronGeometry(BOULDER_R, 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const n = 1 + 0.07 * Math.sin(i * 12.9898) * Math.cos(i * 78.233);
      pos.setXYZ(i, pos.getX(i) * n, pos.getY(i) * n, pos.getZ(i) * n);
    }
    geo.computeVertexNormals();
    this.boulderGeo = geo;
    this.boulderMat = mats.unique({ color: 0x7d7f82, roughness: 0.95, flatShading: true });
    this.boulderMesh = new THREE.Mesh(geo, this.boulderMat);
    this.boulderMesh.castShadow = false; this.boulderMesh.receiveShadow = true;
    this.boulderMesh.position.set(CX, gy + BOULDER_R, START_Z);
    this.boulderMesh.userData.hero = true;
    this.group.add(this.boulderMesh);
  }

  private buildBody(gy: number) {
    try {
      const b = this.game.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(CX, gy + BOULDER_R + 0.2, START_Z)
          .setLinearDamping(0.12).setAngularDamping(0.5),
      );
      this.game.world.createCollider(
        RAPIER.ColliderDesc.ball(BOULDER_R).setMass(220).setFriction(0.55).setRestitution(0.05), b,
      );
      this.body = b;
    } catch { this.body = null; }
  }

  private resetBoulder() {
    if (!this.body) { this.buildBody(GY); }
    if (this.body) {
      try {
        this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.body.setTranslation({ x: CX, y: GY + BOULDER_R + 0.2, z: START_Z }, true);
        this.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      } catch { /* body already gone */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.body) this.buildBody(GY);
    if (!charge(this.game, PAY.petty, 'boulder entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`);
      return;
    }
    this.resetBoulder();
    this.active = true; this.timeLeft = RUN_TIME; this.nextRing = 0;
    this.hit = [false, false, false]; this.charged = [false, false, false];
    this.fullRollback = false; this.wasRollingBack = false; this.pushing = false; this.wasPushing = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'boulder-rollback', text: 'Push the boulder to the top ring' });
    this.game.hud.toast('BOULDER ROLLBACK', 'Hold W to push uphill - it rolls back when you stop');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.resetBoulder();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'boulder-rollback' });
    this.game.hud.toast('RUN OVER', 'Boulder reset - pay entry to push again');
  }

  busy(): boolean { return this.active; }

  private payRing(i: number) {
    this.hit[i] = true; this.nextRing++;
    const last = i === 2;
    if (last) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'top ring' });
      if (!this.fullRollback) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'top ring, no full rollback' });
        this.game.hud.toast('TOP RING - NO ROLLBACK', `+${PAY.job + PAY.score} dollars`);
      } else {
        this.game.hud.toast('TOP RING', `+${PAY.job} dollars - rolled back before`);
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, GY + 1, RING_Z[i]) });
      this.setRingColor(i, 0x3cdc5a);
      this.game.bus.emit('mission', { kind: 'pass', id: 'boulder-rollback' });
      this.active = false; this.setHud('');
      this.resetBoulder();
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.job, reason: `ring ${i + 1}` });
    this.game.hud.toast(`RING ${i + 1} HIT`, `+${PAY.job} dollars - keep it rolling`);
    this.setRingColor(i, 0x3cdc5a);
  }

  private setRingColor(i: number, hex: number) {
    if (this.ringColors[i] === hex) return;
    this.ringColors[i] = hex;
    this.rings.setColorAt(i, _col.setHex(hex));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    const b = this.body;
    if (!b || !this.active) return;
    try { if (!b.isValid()) return; } catch { return; }
    const t = b.translation();
    // Keep the boulder on the plot and above the ground.
    if (t.y < GY + 1.0) b.setTranslation({ x: t.x, y: GY + BOULDER_R, z: t.z }, true);
    if (Math.abs(t.x - CX) > 20) b.setTranslation({ x: CX, y: Math.max(t.y, GY + BOULDER_R), z: t.z }, true);
    if (t.z > START_Z + 14 || t.z < RING_Z[2] - 14) {
      b.setTranslation({ x: CX, y: Math.max(t.y, GY + BOULDER_R), z: Math.min(Math.max(t.z, RING_Z[2] - 13), START_Z + 13) }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }
    const p = this.game.player.position;
    const nearB = !this.game.player.vehicle && !this.game.dead &&
      (p.x - t.x) ** 2 + (p.y - t.y) ** 2 + (p.z - t.z) ** 2 < REACH * REACH;
    const axis = this.game.input.axis('KeyS', 'KeyW');       // +1 = W (uphill), -1 = S (downhill)
    const stick = this.game.input.stickY;                    // phone: forward = uphill when facing the boulder
    let push = 0;
    if (nearB && axis > 0) push = 1;
    else if (nearB && axis < 0) push = -1;
    else if (nearB && stick > 0.4) push = 1;
    else if (nearB && stick < -0.4) push = -1;
    this.pushing = push !== 0;
    const mass = 220;
    _f.x = 0; _f.y = 0; _f.z = SLOPE_ACCEL * mass;            // gravity with a timer: always pulling back
    if (push > 0) _f.z -= PUSH_ACCEL * mass;
    else if (push < 0) _f.z += DOWN_ACCEL * mass;
    b.addForce(_f, true);
    void dt;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    const b = this.body;
    if (b) {
      try {
        if (b.isValid()) {
          const t = b.translation(), r = b.rotation();
          this.boulderMesh.position.set(t.x, t.y, t.z);
          this.boulderMesh.quaternion.set(r.x, r.y, r.z, r.w);
        }
      } catch { /* body gone */ }
    }
    // Offer at the stall, every frame while near and on foot.
    const p = this.game.player.position;
    const inter = (this.game as any).interact;
    if (!this.active && inter && !this.game.dead && !this.game.player.vehicle && this.hoursOpen() &&
        (p.x - (CX - 7)) ** 2 + (p.z - (CZ + 20)) ** 2 < 49) {
      inter.offer({
        id: 'boulder-rollback', x: CX - 7, y: GY + 1, z: CZ + 20, r: 5, priority: 3,
        label: `Push the boulder - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    if (!this.active) {
      // Idle rings pulse amber; keep the next ring gold, hit rings green.
      for (let i = 0; i < 3; i++) this.setRingColor(i, this.hit[i] ? 0x3cdc5a : 0xffd23f);
      return;
    }
    this.frameBlipPush();
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.stop(); this.game.hud.toast('TIME UP', 'The boulder won this round'); return; }
    if (!b) return;
    let t: { x: number; y: number; z: number };
    try { t = b.translation(); } catch { return; }
    const progress = START_Z - t.z;                            // metres uphill from start
    const vel = (() => { try { return b.linvel(); } catch { return null; } })();
    const rollingBack = !!vel && vel.z > 0.6;
    if (rollingBack && !this.wasRollingBack) {
      this.game.hud.toast('ROLLING BACK!', 'Burst-push with W before it passes a ring');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_001.ogg', { volume: 0.4, position: new THREE.Vector3(t.x, GY + 1, t.z) });
    }
    this.wasRollingBack = rollingBack;
    if (this.pushing && !this.wasPushing) this.game.hud.toast('PUSH!', 'Keep it moving');
    this.wasPushing = this.pushing;
    // Rings in order: boulder centre within the hoop.
    if (this.nextRing < 3 && Math.abs(t.z - RING_Z[this.nextRing]) < 2.0 && Math.abs(t.x - CX) < 2.6) {
      this.payRing(this.nextRing);
      return;
    }
    // Rollback past a passed ring costs, once per ring until re-hit.
    for (let i = 0; i < this.nextRing; i++) {
      if (progress < RING_D[i] - 3 && !this.charged[i]) {
        this.charged[i] = true;
        const lost = takeUpTo(this.game, PAY.petty, 'boulder rollback');
        this.game.hud.toast(`ROLLED PAST RING ${i + 1}`, lost > 0 ? `-${lost} dollars` : 'No cash to fine');
        if (i === 0) this.fullRollback = true;
      }
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    const mm = Math.floor(secs / 60), ss = String(secs % 60).padStart(2, '0');
    this.setHud(`BOULDER ${this.nextRing}/3 rings - ${mm}:${ss} - ${rollingBack ? 'ROLLING BACK' : this.pushing ? 'PUSHING' : 'HOLD W TO PUSH'}`);
  }

  private frameBlipPush() { this.game.frameBlips.push(this.blip); }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      ringsHit: this.nextRing, fullRollback: this.fullRollback,
      timeLeft: Math.round(this.timeLeft), open: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.body) { try { if (this.body.isValid()) this.game.world.removeRigidBody(this.body); } catch { /* gone */ } this.body = null; }
    this.startMark?.remove();
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        if (m.geometry && m.geometry !== this.boulderGeo) m.geometry.dispose();
        if (m.material && (m.material === this.boulderMat)) (m.material as THREE.Material).dispose();
      }
    });
    if (this.boulderGeo) this.boulderGeo.dispose();
    this.boulderGeo = null;
    this.hud?.remove();
    delete (this.game as any).boulderRollback;
  }
}
