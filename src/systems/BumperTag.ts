import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -138, CZ = -140; // clear of the diner, the pigeon loft and the pond
const HALF_W = 10, HALF_D = 7;
const ROUND = 90, GOAL = 3;
const SIGN = { x: CX + 3.4, z: CZ }; // at rest: only this TAG sign + the 2.5 m ring at CX, CZ
const DEFS = [
  { kind: 'hatchback-sports', color: 0xd8121f, x: CX - 6, z: CZ + 3.5, yaw: Math.PI * 0.75 },
  { kind: 'sedan', color: 0x2456d6, x: CX - 6, z: CZ - 3.5, yaw: Math.PI * 0.25 },
  { kind: 'suv', color: 0x2fa84f, x: CX + 6, z: CZ - 3.5, yaw: -Math.PI * 0.25 },
  { kind: 'muscle', color: 0xff7a1a, x: CX + 6, z: CZ + 3.5, yaw: Math.PI * 0.75 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}
const wrapAng = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export class BumperTag implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private bankRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private cars: Vehicle[] = [];
  private display = false;
  private scores = [0, 0, 0, 0];
  private left = 0;
  private bumpAcc = 0;
  private slowT = [0, 0, 0, 0];
  private lastHit = [-1, -1, -1, -1];
  private lastHitT = [0, 0, 0, 0];
  private bankCd = [0, 0, 0, 0];
  private pairCd = new Array(16).fill(0);
  private bankFx = 0; private bankFxX = CX; private bankFxZ = CZ;
  private drivers: CharacterModel[] = [];
  private marshal: CharacterModel | null = null;
  private cols: RAPIER.Collider[] = [];
  private ringCols: RAPIER.Collider[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).bumperTag = this;
    this.group.name = 'bumper-tag';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.bankRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.bankRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You were taken out'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'bump', name: 'BUMP RINK', glyph: 'B', bg: '#c9a227',
      rows: () => [{ t: 'Bump Rink', s: this.active ? `You ${this.scores[0]}/${GOAL} - ${Math.ceil(this.left)}s` : `Push rivals into the rim - ${GOAL} banks wins`, c: '#ffd23f' },
        { t: 'Start a match', s: `${PAY.gig} dollars to the winner`, act: () => this.startRound() }],
    });
    // No display fleet at rest: cars appear only in startRound() and are cleared in end().
  }

  private build() {
    // Run-only: low tyre wall round the 20 x 14 m ring. At rest: TAG sign + 2.5 m ring only.
    const parts: THREE.BufferGeometry[] = [];
    const tyreZ = (x: number, z: number) => {
      const g = new THREE.CylinderGeometry(0.35, 0.35, 0.35, 10); g.rotateX(Math.PI / 2);
      parts.push(part(g, x, 0.35, z, 0, 0x1c1c20));
    };
    const tyreX = (x: number, z: number) => {
      const g = new THREE.CylinderGeometry(0.35, 0.35, 0.35, 10); g.rotateZ(Math.PI / 2);
      parts.push(part(g, x, 0.35, z, 0, 0x1c1c20));
    };
    for (let x = CX - HALF_W - 0.4; x <= CX + HALF_W + 0.4; x += 0.75) { tyreZ(x, CZ - HALF_D - 0.4); tyreZ(x, CZ + HALF_D + 0.4); }
    for (let z = CZ - HALF_D + 0.75; z <= CZ + HALF_D - 0.75; z += 0.75) { tyreX(CX - HALF_W - 0.4, z); tyreX(CX + HALF_W + 0.4, z); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // At rest: one TAG sign only (ring is added in the constructor). Cars, wall and drivers are run-only.
    props.add(this.group, 'sign', { x: SIGN.x, z: SIGN.z, rotY: -Math.PI / 2, text: 'TAG', color: 0xffd23f });
    try {
      for (let i = 0; i < 3; i++) {
        const d = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        d.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.13));
        d.whenReady.then(() => d.play('drive', 0)).catch(() => {});
        d.object.visible = false;
        this.group.add(d.object); this.drivers.push(d);
      }
    } catch { this.marshal = null; this.drivers.length = 0; }
  }

  private spawnFleet(display: boolean) {
    this.clearFleet();
    this.display = display;
    try {
      this.cars = DEFS.map((d, i) => {
        const v = this.game.spawnVehicle(d.kind, new THREE.Vector3(d.x, 0.9, d.z), d.yaw, d.color);
        v.driver = display ? null : (i === 0 ? 'player' : 'ai');
        v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
        return v;
      });
    } catch {
      this.cars.forEach((c) => { try { this.game.removeVehicle(c); } catch { /* gone */ } });
      this.cars.length = 0;
    }
  }
  private clearFleet() {
    for (const c of this.cars) {
      if (c.destroyed) continue;
      if (this.game.player.vehicle === c) { try { this.game.player.exit(); } catch { /* out */ } }
      try { if (this.game.vehicles.includes(c)) this.game.removeVehicle(c); } catch { /* gone */ }
    }
    this.cars.length = 0;
    for (const d of this.drivers) d.object.visible = false;
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Round stopped'); }
  start() { this.startRound(); }

  private setRingColliders(on: boolean) {
    if (!on) {
      for (const c of this.ringCols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
      this.ringCols.length = 0;
      return;
    }
    const wall = (x: number, z: number, hx: number, hz: number) => {
      this.ringCols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 0.7, hz).setTranslation(x, 0.7, z).setFriction(0.8)));
    };
    wall(CX, CZ - HALF_D - 0.4, HALF_W + 0.4, 0.3); wall(CX, CZ + HALF_D + 0.4, HALF_W + 0.4, 0.3);
    wall(CX - HALF_W - 0.4, CZ, 0.3, HALF_D + 0.4); wall(CX + HALF_W + 0.4, CZ, 0.3, HALF_D + 0.4);
  }

  private startRound() {
    if (this.active || this.disposed || this.game.dead) return;
    this.runGroup.visible = true;
    this.setRingColliders(true);
    this.spawnFleet(false);
    if (!this.cars.length) return;
    this.game.player.enter(this.cars[0]);
    this.game.bus.emit('playerEnterVehicle', { vehicle: this.cars[0] });
    this.active = true; this.scores = [0, 0, 0, 0]; this.left = ROUND; this.bumpAcc = 0;
    this.slowT = [0, 0, 0, 0]; this.lastHit = [-1, -1, -1, -1]; this.bankCd = [0, 0, 0, 0]; this.pairCd.fill(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'bumper-tag', text: 'Push a rival into the gold rim to bank - first to 3 banks wins' });
    this.game.hud.toast('BUMP RINK!', 'The wall is the weapon: drive through a rival and into the gold rim');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* silent */ }
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.setRingColliders(false);
    this.setHud('');
    this.clearFleet();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bumper rink crown' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bumper-tag' });
      this.game.hud.toast('BUMP RINK KING!', `+${PAY.gig} dollars - ${this.scores[0]} rim banks`);
      try { this.game.wanted?.addHeat?.(-30); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bumper-tag' });
      this.game.hud.toast('BUMP RINK OVER', reason);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private velOf(v: Vehicle): { x: number; z: number } {
    try { const l = v.body.linvel(); return { x: l.x, z: l.z }; } catch { return { x: 0, z: 0 }; }
  }

  private checkBumps() {
    if (!this.active) return;
    for (let i = 0; i < this.cars.length; i++) for (let j = i + 1; j < this.cars.length; j++) {
      const a = this.cars[i], b = this.cars[j];
      if (!a || !b || a.destroyed || b.destroyed) continue;
      if (this.pairCd[i * 4 + j] > 0) continue;
      const dx = b.position.x - a.position.x, dz = b.position.z - a.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 4.6 || d < 0.01) continue;
      const av = this.velOf(a), bv = this.velOf(b);
      const ux = dx / d, uz = dz / d;
      const closing = (av.x - bv.x) * ux + (av.z - bv.z) * uz;
      if (closing < 1.5) continue;
      const aToward = av.x * ux + av.z * uz, bToward = -(bv.x * ux + bv.z * uz);
      const attacker = aToward >= bToward ? i : j;
      const victim = attacker === i ? j : i;
      const vc = this.cars[victim];
      try {
        vc.body.applyImpulse({ x: ux * (attacker === i ? 1500 : -1500), y: 0, z: uz * (attacker === i ? 1500 : -1500) }, true);
        vc.body.wakeUp();
        const ac = this.cars[attacker];
        ac.body.applyImpulse({ x: -ux * (attacker === i ? 450 : -450), y: 0, z: -uz * (attacker === i ? 450 : -450) }, true);
        ac.body.wakeUp();
      } catch { /* body gone */ }
      this.lastHit[victim] = attacker; this.lastHitT[victim] = this.game.time;
      this.pairCd[i * 4 + j] = 0.4;
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* silent */ }
    }
    // Rim bank: a recently bumped rival that reaches the rim banks for its bumper
    for (let i = 0; i < this.cars.length; i++) {
      const v = this.cars[i];
      if (!v || v.destroyed || this.lastHit[i] < 0 || this.bankCd[i] > 0) continue;
      if (this.game.time - this.lastHitT[i] > 2.5) { this.lastHit[i] = -1; continue; }
      const nearRim = Math.abs(v.position.x - CX) > HALF_W - 1.6 || Math.abs(v.position.z - CZ) > HALF_D - 1.6;
      const sp = Math.hypot(this.velOf(v).x, this.velOf(v).z);
      if (!nearRim || sp < 2.5) continue;
      const attacker = this.lastHit[i];
      this.lastHit[i] = -1; this.bankCd[i] = 2;
      this.scores[attacker]++;
      this.slowT[i] = 3;
      try {
        v.body.applyImpulse({ x: -Math.sign(v.position.x - CX) * 500, y: 0, z: -Math.sign(v.position.z - CZ) * 500 }, true);
        v.body.wakeUp();
      } catch { /* body gone */ }
      this.bankFx = 1.2; this.bankFxX = v.position.x; this.bankFxZ = v.position.z;
      if (attacker === 0) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bumper rink - rim bank' });
        this.game.hud.toast(`RIM BANK! ${this.scores[0]}/${GOAL}`, `+${PAY.petty} dollars - rival sent to the slow lane`);
      } else if (i === 0) {
        this.game.hud.toast('RIMMED!', 'You were bumped into the rim - slow lane for 3 seconds');
      } else {
        this.game.hud.toast(`RIM BANK - rival ${this.scores[attacker]}/${GOAL}`, 'A rival banked a point off the wall');
      }
      if (this.scores[attacker] >= GOAL) { this.end(attacker === 0, attacker === 0 ? 'Three rim banks - crown won' : 'A rival banked three first'); return; }
    }
  }

  private driveAI(i: number, dt: number) {
    const v = this.cars[i];
    if (!v || v.destroyed) return;
    const targetIdx = (i + 1) % 4;
    const t = this.cars[targetIdx];
    if (!t || t.destroyed) return;
    let tx = CX, tz = CZ, boost = 0.85;
    if (this.slowT[i] > 0) {
      tx = CX + Math.sin(this.game.time * 0.7 + i * 2) * 8; tz = CZ + Math.cos(this.game.time * 0.7 + i * 2) * 5;
      boost = 0.3;
    } else {
      const tv = this.velOf(t);
      const dx = t.position.x - v.position.x, dz = t.position.z - v.position.z;
      const len = Math.hypot(dx, dz) || 1;
      tx = t.position.x + (dx / len) * 6 + tv.x * 0.5;
      tz = t.position.z + (dz / len) * 6 + tv.z * 0.5;
      if (len < 5) boost = 1;
    }
    if (v.position.x < CX - HALF_W + 4) tx = CX + 7; else if (v.position.x > CX + HALF_W - 4) tx = CX - 7;
    if (v.position.z < CZ - HALF_D + 3) tz = CZ + 5; else if (v.position.z > CZ + HALF_D - 3) tz = CZ - 5;
    const diff = wrapAng(Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw);
    v.input.steer = clamp(-diff * 1.5, -1, 1);
    v.input.throttle = Math.abs(diff) > 2.4 ? -0.8 : boost;
    v.input.handbrake = false;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < 300 * 300;
    if (!this.group.visible) return;
    if (dx * dx + dz * dz < 140 * 140) {
      if (this.marshal) this.marshal.update(dt);
      for (const d of this.drivers) if (d.object.visible) d.update(dt);
    }
    const p = this.game.player.position;
    const nearDesk = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    this.game.frameBlips.push(this.blip);
    // Drivers sit in the AI cars whenever a fleet is on the rink
    for (let k = 0; k < this.drivers.length; k++) {
      const car = this.cars[k + 1];
      const d = this.drivers[k];
      if (car && !car.destroyed) {
        d.object.visible = true;
        d.object.position.set(car.position.x, car.position.y + 0.55, car.position.z);
        d.object.rotation.y = car.yaw;
      } else d.object.visible = false;
    }
    if (this.bankFx > 0) {
      this.bankFx -= dt;
      this.bankRing.set(this.bankFxX, 0.08, this.bankFxZ, 3 + (1.2 - this.bankFx) * 3);
      this.bankRing.setVisible(this.bankFx > 0);
    } else this.bankRing.setVisible(false);
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.5 + Math.sin(this.game.time * 2.4) * 0.2);
      this.ring.setVisible(true);
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && nearDesk && !this.game.dead && !this.game.player.vehicle) {
        interact.offer({
          id: 'bumper-tag-start', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start Bumper Rink - first to ${GOAL} rim banks wins ${PAY.gig} dollars`,
          act: () => this.startRound(),
        });
      }
      this.setHud(nearDesk ? 'BUMP RINK: drive through a rival into the gold rim' : '');
      return;
    }
    this.left -= dt;
    for (let i = 0; i < 4; i++) { this.slowT[i] = Math.max(0, this.slowT[i] - dt); this.bankCd[i] = Math.max(0, this.bankCd[i] - dt); }
    for (let i = 0; i < 16; i++) this.pairCd[i] = Math.max(0, this.pairCd[i] - dt);
    const pv = this.cars[0];
    if (!pv || pv.destroyed || this.game.player.vehicle !== pv || this.game.dead) { this.end(false, 'You left the rink car'); return; }
    if (this.left <= 0) {
      const best = Math.max(this.scores[1], this.scores[2], this.scores[3]);
      this.end(this.scores[0] > best && this.scores[0] > 0, `Time - you ${this.scores[0]}, best rival ${best}`);
      return;
    }
    for (let i = 1; i < this.cars.length; i++) this.driveAI(i, dt);
    if (this.slowT[0] > 0) {
      const v = this.velOf(pv);
      try { pv.body.applyImpulse({ x: -v.x * 90, y: 0, z: -v.z * 90 }, true); pv.body.wakeUp(); } catch { /* body gone */ }
    }
    for (const c of this.cars) {
      if (!c || c.destroyed) continue;
      const ox = c.position.x - CX, oz = c.position.z - CZ, px = Math.abs(ox) - HALF_W, pz = Math.abs(oz) - HALF_D;
      if (px <= 0 && pz <= 0) continue;
      try {
        c.body.applyImpulse({ x: px > 0 ? -Math.sign(ox) * 500 : 0, y: 0, z: pz > 0 ? -Math.sign(oz) * 500 : 0 }, true);
        c.body.wakeUp();
      } catch { /* body gone */ }
    }
    this.bumpAcc += dt;
    while (this.bumpAcc >= 0.1) { this.bumpAcc -= 0.1; this.checkBumps(); if (!this.active) return; }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.ring.set(pv.position.x, 0.06, pv.position.z, 2.5 + Math.sin(this.game.time * 6) * 0.2);
    this.ring.setVisible(true);
    this.setHud(`BUMP RINK you ${this.scores[0]}/${GOAL} - best rival ${Math.max(this.scores[1], this.scores[2], this.scores[3])}/${GOAL} - ${mm}:${ss} left - push rivals into the gold rim`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, scores: this.scores, left: +this.left.toFixed(1), cars: this.cars.length, display: this.display, goal: GOAL };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearFleet();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    for (const c of this.ringCols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.ringCols.length = 0;
    this.ring?.remove(); this.bankRing?.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).bumperTag;
  }
}
