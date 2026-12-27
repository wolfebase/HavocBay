import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -448, CZ = 432;
const AZ = 437; // arena centre z
const HW = 24, HD = 8.5;
const ROUND = 240, GOAL = 5, HIT_DIST = 5.2;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _y = new THREE.Vector3(0, 1, 0);
const wrapAng = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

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

export class JunkyardJoust implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private tyres: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private fallback = false;
  private playerCar: Vehicle | null = null;
  private rivalCar: Vehicle | null = null;
  private displayCar: Vehicle | null = null;
  private fbPlayer: THREE.Mesh | null = null;
  private fbRival: THREE.Mesh | null = null;
  private fbAngle = 0;
  private quarterHits = 0;
  private rivalHp = 100;
  private playerHp = 100;
  private left = 0;
  private tickAcc = 0;
  private hitCd = 0;
  private jukeT = 0;
  private jukeDir = 1;
  private lastHit = 'Line up a quarter hit - hit his side, not his nose';
  private blip = { x: CX, z: CZ, color: '#ff9f1c', size: 9 };
  private ownGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).junkyardJoust = this;
    this.group.name = 'junkyard-joust';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff9f1c, owner: this.group });
    this.orb = inst.add('orb', { x: CX, y: 3.4, z: CZ, scale: 0.5, color: 0xff9f1c, owner: this.group, visible: false });
    this.buildTyres();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You were taken out'); });
    if (typeof (this.game as any).spawnVehicle === 'function') this.spawnDisplay();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 19; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(HW * 2 + 2, 0.25, HD * 2 + 2), CX, 0.1, AZ, 0, 0x3a3f45));
    parts.push(part(new THREE.BoxGeometry(HW * 2, 0.08, HD * 2), CX, 0.24, AZ, 0, 0x565b63));
    parts.push(part(new THREE.BoxGeometry(HW * 2, 0.04, 0.5), CX, 0.3, AZ - HD + 0.3, 0, 0xf2f0e8));
    parts.push(part(new THREE.BoxGeometry(HW * 2, 0.04, 0.5), CX, 0.3, AZ + HD - 0.3, 0, 0xf2f0e8));
    parts.push(part(new THREE.CylinderGeometry(4.2, 4.2, 0.05, 28), CX, 0.3, AZ, 0, 0xd8262c));
    parts.push(part(new THREE.CylinderGeometry(0.5, 0.5, 0.06, 12), CX, 0.31, AZ, 0, 0xf2f0e8));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(part(new THREE.BoxGeometry(0.5, 0.04, 3), CX + Math.sin(a) * 4.2, 0.31, AZ + Math.cos(a) * 4.2, a, 0xf2f0e8));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 1, text: 'JOUST', color: 0xff9f1c });
    props.add(this.group, 'desk', { x: CX, z: CZ, text: 'JOUST' });
    props.add(this.group, 'sign', { x: CX - 9, z: CZ - 1, text: 'QUARTER\nHITS', color: 0xff9f1c });
    props.add(this.group, 'sign', { x: CX + 9, z: CZ - 1, rotY: 0.2, text: 'HEAD-ON\n-10s', color: 0xd8262c });
    props.add(this.group, 'tyres', { x: CX - 18, z: CZ - 1, color: 0xd8322a });
    props.add(this.group, 'tyres', { x: CX + 18, z: CZ - 1, rotY: 0.3, color: 0x2f8f5b });
    props.add(this.group, 'crates', { x: CX - 13, z: CZ + 12, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX + 13, z: CZ + 12, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX - 22, z: CZ + 4, color: 0xff9f1c });
    props.add(this.group, 'barrels', { x: CX + 22, z: CZ + 4, color: 0x2456d6 });
    props.add(this.group, 'pallets', { x: CX - 6, z: CZ + 13, rotY: 0.5 });
    props.add(this.group, 'floodlight', { x: CX - 24, z: CZ + 13, rotY: Math.PI * 0.75, color: 0xf0b01c });
    props.add(this.group, 'floodlight', { x: CX + 24, z: CZ + 13, rotY: Math.PI * 0.25, color: 0xf0b01c });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 14 });
    for (let x = CX - 20; x <= CX + 20; x += 10) props.add(this.group, 'barrier', { x, z: AZ + HD + 1, color: 0xff9f1c });
    props.add(this.group, 'cones', { x: CX - 20, z: AZ - HD - 0.5, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 20, z: AZ - HD - 0.5, rotY: -Math.PI / 2 });
  }

  private buildTyres() {
    if (inst.hasKind('joust-tyre')) return;
    const geo = new THREE.TorusGeometry(0.55, 0.28, 8, 14).rotateX(Math.PI / 2);
    inst.defineKind('joust-tyre', geo, mats.std({ color: 0x181818, roughness: 0.95 }));
    this.tyres = inst.batch('joust-tyre', 14, { owner: this.group, color: 0xffffff });
    const spots: [number, number][] = [];
    for (let i = 0; i < 3; i++) spots.push([CX - 24, AZ - HD - 1.2 - i * 0.15], [CX + 24, AZ - HD - 1.2 - i * 0.15]);
    for (let i = 0; i < 4; i++) spots.push([CX - 20 + i * 2.2, AZ + HD + 1.4], [CX - 8 + i * 2.2, AZ - HD - 1.2]);
    spots.forEach(([x, z], i) => {
      _q.setFromAxisAngle(_y, (i % 3) * 0.4);
      _m.compose(_p.set(x, 0.3 + Math.floor(i / 4) * 0.12, z), _q, _s.set(1, 1, 1));
      this.tyres!.setMatrixAt(i, _m);
    });
  }

  private spawnDisplay() {
    try {
      const v = this.game.spawnVehicle('muscle', new THREE.Vector3(CX - 14, 0.9, CZ + 8), Math.PI / 2, 0xb06a1c);
      v.input.handbrake = true; v.driver = null;
      this.displayCar = v;
    } catch { this.displayCar = null; }
  }

  private removeDisplay() {
    if (this.displayCar && !this.displayCar.destroyed && this.game.vehicles.includes(this.displayCar)) {
      try { this.game.removeVehicle(this.displayCar); } catch { /* gone */ }
    }
    this.displayCar = null;
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Joust stopped'); }
  start() { this.startRound(true); }

  private startRound(force: boolean) {
    if (this.active || this.disposed || this.game.dead) return;
    if (!force && !this.open()) { this.game.hud.toast('JOUST', 'Open 12:00 to 19:00'); return; }
    this.removeDisplay();
    this.quarterHits = 0; this.rivalHp = 100; this.playerHp = 100; this.left = ROUND;
    this.hitCd = 0; this.tickAcc = 0; this.jukeT = 0; this.lastHit = 'Line up a quarter hit - hit his side, not his nose';
    if (typeof (this.game as any).spawnVehicle !== 'function') { this.startFallback(); return; }
    if (this.game.player.vehicle) { try { this.game.player.exit(); } catch { /* out */ } }
    try {
      this.playerCar = this.game.spawnVehicle('muscle', new THREE.Vector3(CX - 12, 0.9, AZ), Math.PI / 2, 0xd8121f);
      this.rivalCar = this.game.spawnVehicle('suv', new THREE.Vector3(CX + 12, 0.9, AZ), -Math.PI / 2, 0x2456d6);
      this.playerCar.driver = 'player'; this.rivalCar.driver = 'ai';
      this.playerCar.input.handbrake = true; this.rivalCar.input.handbrake = true;
      this.game.player.enter(this.playerCar);
      this.game.bus.emit('playerEnterVehicle', { vehicle: this.playerCar });
    } catch {
      this.cleanupCars(); return;
    }
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'junkyard-joust', text: 'Five quarter hits wreck the rival wreck' });
    this.game.hud.toast('JOUST!', 'Hit his SIDE for 20 damage - head-on breaks you both and costs 10 seconds');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* silent */ }
  }

  private startFallback() {
    const mk = (color: number, x: number, yaw: number): THREE.Mesh => {
      const parts = [part(new THREE.BoxGeometry(1.9, 0.6, 4.4), 0, 0.6, 0, 0, color),
        part(new THREE.BoxGeometry(1.7, 0.5, 2), 0, 1.1, -0.3, 0, 0x222222)];
      const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
      const mesh = geo ? new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 })) : new THREE.Mesh();
      if (geo) this.ownGeos.push(geo);
      mesh.position.set(x, 0, AZ); mesh.rotation.y = yaw;
      this.group.add(mesh);
      return mesh;
    };
    this.fbPlayer = mk(0xd8121f, CX - 12, Math.PI / 2);
    this.fbRival = mk(0x2456d6, CX + 12, -Math.PI / 2);
    this.fallback = true; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'junkyard-joust', text: 'Five quarter hits wreck the rival wreck' });
    this.game.hud.toast('JOUST!', 'Walk into the rival wreck - five hits wreck it');
  }

  private cleanupCars() {
    for (const c of [this.playerCar, this.rivalCar]) {
      if (c && !c.destroyed && this.game.vehicles.includes(c)) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.playerCar = null; this.rivalCar = null;
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    if (this.playerCar && this.game.player.vehicle === this.playerCar) { try { this.game.player.exit(); } catch { /* out */ } }
    this.cleanupCars();
    if (this.fbPlayer) { this.group.remove(this.fbPlayer); this.fbPlayer = null; }
    if (this.fbRival) { this.group.remove(this.fbRival); this.fbRival = null; }
    this.fallback = false;
    this.orb.setVisible(false);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'junkyard joust - wrecked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'junkyard-joust' });
      this.game.hud.toast('WRECKED!', `+${PAY.gig} dollars - ${this.quarterHits} quarter hits, you kept ${Math.round(this.playerHp)} hull`);
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'junkyard-joust' });
      this.game.hud.toast('JOUST OVER', reason);
    }
    if (!this.disposed && typeof (this.game as any).spawnVehicle === 'function') this.spawnDisplay();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private velOf(v: Vehicle) {
    try { const l = v.body.linvel(); return { x: l.x, z: l.z }; } catch { return { x: 0, z: 0 }; }
  }

  private driveRival(dt: number) {
    const v = this.rivalCar, p = this.playerCar;
    if (!v || !p || v.destroyed) return;
    const dx = v.position.x - p.position.x, dz = v.position.z - p.position.z;
    const dist = Math.hypot(dx, dz) || 1;
    let tx = v.position.x + (dx / dist) * 12, tz = v.position.z + (dz / dist) * 12;
    this.jukeT -= dt;
    if (dist < 15 && this.jukeT <= 0) { this.jukeT = 1.8 + Math.random(); this.jukeDir = Math.random() < 0.5 ? -1 : 1; }
    if (dist < 15 && this.jukeT > 0) { tx += (-dz / dist) * this.jukeDir * 7; tz += (dx / dist) * this.jukeDir * 7; }
    if (v.position.x < CX - HW + 4) tx = CX + 6; else if (v.position.x > CX + HW - 4) tx = CX - 6;
    if (v.position.z < AZ - HD + 3) tz = AZ + 4; else if (v.position.z > AZ + HD - 3) tz = AZ - 4;
    const diff = wrapAng(Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw);
    v.input.steer = clamp(-diff * 1.5, -1, 1);
    v.input.throttle = Math.abs(diff) > 2.4 ? -0.7 : 0.85;
    v.input.handbrake = false;
  }

  private keepInBounds(c: Vehicle, player: boolean) {
    const ox = c.position.x - CX, oz = c.position.z - AZ;
    const px = Math.abs(ox) - HW, pz = Math.abs(oz) - HD;
    if (px <= 0 && pz <= 0) return;
    try {
      c.body.applyImpulse({ x: px > 0 ? -Math.sign(ox) * 700 : 0, y: 0, z: pz > 0 ? -Math.sign(oz) * 700 : 0 }, true);
      c.body.wakeUp();
    } catch { /* body gone */ }
    if (player && Math.abs(c.speed) > 6) c.input.handbrake = true;
  }

  private checkAngle() {
    const p = this.playerCar, r = this.rivalCar;
    if (!p || !r || p.destroyed || r.destroyed || this.hitCd > 0) return;
    const dx = r.position.x - p.position.x, dz = r.position.z - p.position.z;
    if (dx * dx + dz * dz > HIT_DIST * HIT_DIST) return;
    const vel = this.velOf(p), speed = Math.hypot(vel.x, vel.z);
    if (speed < 5) return;
    const dl = Math.hypot(dx, dz) || 1;
    if ((vel.x * dx + vel.z * dz) / (speed * dl) < 0.25) return; // not closing
    const frx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
    const along = (vel.x * frx + vel.z * fz) / speed; // -1 head-on, 0 side, +1 tailgate
    if (along < -0.7) {
      this.hitCd = 2.5; this.playerHp -= 18; this.rivalHp -= 18; this.left = Math.max(0, this.left - 10);
      this.lastHit = 'HEAD-ON! Both broke -10s';
      this.game.hud.toast('HEAD-ON CLASH', 'You both broke -10 seconds. Hit his side instead');
    } else if (Math.abs(along) < 0.55) {
      this.hitCd = 2; this.rivalHp -= 20; this.quarterHits++;
      this.lastHit = `QUARTER HIT ${this.quarterHits}/${GOAL} - side only!`;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'junkyard joust - quarter hit' });
      this.game.hud.toast(`QUARTER HIT ${this.quarterHits}/${GOAL}`, `+${PAY.job} dollars - his side, no damage to you`);
    } else {
      this.hitCd = 1.5; this.rivalHp -= 8; this.playerHp -= 5;
      this.lastHit = 'Glancing blow - line up the side';
      this.game.hud.toast('GLANCING BLOW', 'Not square on the side - re-aim');
    }
    if (p) p.health = clamp(this.playerHp, 1, 100);
    if (r) r.health = clamp(this.rivalHp, 1, 100);
    if (this.rivalHp <= 0) { this.rivalHp = 0; this.end(true, 'Wrecked'); return; }
    if (this.playerHp <= 0) { this.playerHp = 0; this.end(false, 'Your wreck gave up'); }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < 300 * 300;
    if (!this.group.visible) { if (this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    this.game.frameBlips.push(this.blip);
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 2.4) * 0.3);
      this.ring.setVisible(true);
      const nearDesk = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.dead;
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && nearDesk) {
        interact.offer({
          id: 'junkyard-joust-start', x: CX, y: 1, z: CZ, r: 5, priority: 3, vehicleOk: true,
          label: this.open() ? `Start Junkyard Joust - 5 quarter hits, ${PAY.gig} dollars to wreck` : 'Junkyard Joust - open 12:00 to 19:00',
          act: () => this.startRound(false),
        });
      }
      this.setHud(nearDesk && this.open() ? 'JOUST: hit his side, not his nose' : '');
      return;
    }
    this.left -= dt;
    this.hitCd = Math.max(0, this.hitCd - dt);
    if (this.fallback) {
      if (this.fbRival) {
        this.fbAngle += dt * 0.35;
        this.fbRival.position.set(CX + Math.sin(this.fbAngle) * 14, 0, AZ + Math.cos(this.fbAngle) * 5);
        this.fbRival.rotation.y = this.fbAngle + Math.PI / 2;
      }
      if (this.fbRival && (p.x - this.fbRival.position.x) ** 2 + (p.z - this.fbRival.position.z) ** 2 < 12 && this.hitCd <= 0) {
        this.hitCd = 2; this.quarterHits++; this.rivalHp -= 20;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'junkyard joust - quarter hit' });
        this.game.hud.toast(`QUARTER HIT ${this.quarterHits}/${GOAL}`, `+${PAY.job} dollars`);
        if (this.quarterHits >= GOAL) { this.end(true, 'Wrecked'); return; }
      }
      if (this.left <= 0) { this.end(false, 'Time - rival still rolling'); return; }
      const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
      this.setHud(`JOUST ${this.quarterHits}/${GOAL} - ${mm}:${ss} left`);
      return;
    }
    const pc = this.playerCar, rc = this.rivalCar;
    if (!pc || !rc || pc.destroyed || rc.destroyed || this.game.player.vehicle !== pc || this.game.dead) {
      this.end(false, 'You left your wreck'); return;
    }
    if (this.left <= 0) { this.end(this.quarterHits >= GOAL, `Time - ${this.quarterHits}/${GOAL} quarter hits`); return; }
    this.driveRival(dt);
    this.keepInBounds(pc, true); this.keepInBounds(rc, false);
    this.ring.set(rc.position.x, 0.06, rc.position.z, 3.4 + Math.sin(this.game.time * 6) * 0.35);
    this.ring.setColor(this.rivalHp > 50 ? 0xff9f1c : this.rivalHp > 25 ? 0xffd23e : 0xff3040);
    this.orb.set(rc.position.x, 3.4, rc.position.z, 0.5);
    this.orb.setVisible(true);
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.checkAngle(); if (!this.active) return; }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`JOUST ${this.quarterHits}/${GOAL} - rival ${Math.max(0, Math.round(this.rivalHp))} you ${Math.max(0, Math.round(this.playerHp))} - ${mm}:${ss} - ${this.lastHit}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, quarterHits: this.quarterHits, goal: GOAL,
      rivalHp: this.rivalHp, playerHp: this.playerHp, left: +this.left.toFixed(1),
      cars: this.playerCar ? 2 : 0, open: this.open(), fallback: this.fallback,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) {
      this.active = false;
      if (this.playerCar && this.game.player.vehicle === this.playerCar) { try { this.game.player.exit(); } catch { /* out */ } }
      this.cleanupCars();
      if (this.fbPlayer) this.group.remove(this.fbPlayer);
      if (this.fbRival) this.group.remove(this.fbRival);
    }
    this.removeDisplay();
    this.ring?.remove(); this.orb?.remove();
    this.tyres?.dispose(); this.tyres = null;
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).junkyardJoust;
  }
}
