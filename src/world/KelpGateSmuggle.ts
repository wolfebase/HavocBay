/**
 * S1121 - Kelp Gate Smuggle: thread the kelp, beat the guard.
 * 19:00-02:00 at the beach (660, 600), an interact.offer on foot boards a boat
 * for a 4-minute smuggle: 4 blipped kelp gates in order, each threaded at over
 * 8 m/s pays PAY.petty (clean pass while wanted pays +25%), all 4 pay PAY.heist.
 * Kelp snags every 25 s (a gate hit in a snag costs 10 s) and a guard boat
 * shadows you - within 3 m costs 10 s. Boats is consulted first
 * (game.feature('Boats')); there is no public boarding API, so the run uses one
 * merged smuggler mesh + one merged guard mesh, falling back to (660, 600).
 * Perf: two merged boats, one inst kelp batch, one hoop per gate, one blip;
 * idle work skips outside hours or camera > 400 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { waterHeight } from '../entities/Boat';

const BX = 660, BZ = 600;
const NEAR = 400;
const RUN_S = 240, COUNT = 4, GATE_R = 5.5, MIN_SPEED = 8;
const SNAG_EVERY = 25, SNAG_DUR = 6, COST_S = 10;
const TOP_SPEED = 18, GUARD_SPEED = 14.5, GUARD_BURST = 17;
const KEY = 'havocbay-kelp-gate-smuggle';

const GATES: { name: string; x: number; z: number; yaw: number }[] = [
  { name: 'GATE 1 - KELP ARCH', x: 642, z: 632, yaw: 0.35 },
  { name: 'GATE 2 - THE DRIFT', x: 682, z: 676, yaw: -0.45 },
  { name: 'GATE 3 - SHOAL KELP', x: 636, z: 730, yaw: 0.5 },
  { name: 'GATE 4 - OPEN WATER', x: 676, z: 792, yaw: -0.3 },
];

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
function boatMesh(hull: number, stripe: number, deck: number): THREE.Mesh | null {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.BoxGeometry(3.2, 0.9, 8), hull, 0, 0.45, 0);
  part(parts, new THREE.BoxGeometry(3.4, 0.35, 8.4), hull, 0, 0.9, 0);
  part(parts, new THREE.BoxGeometry(3.3, 0.5, 1.2), stripe, 0, 1.05, 2.6);
  part(parts, new THREE.BoxGeometry(3.3, 0.5, 1.2), stripe, 0, 1.05, -2.6);
  part(parts, new THREE.BoxGeometry(2.2, 0.9, 2.4), deck, 0, 1.35, -1.4);
  part(parts, new THREE.BoxGeometry(1.4, 1.1, 1.0), deck, 0, 1.9, -1.4);
  part(parts, new THREE.BoxGeometry(0.9, 0.35, 0.9), 0x1a1d20, 0, 2.6, -1.4);
  part(parts, new THREE.CylinderGeometry(0.28, 0.34, 0.8, 10), 0x22252a, -0.9, 1.2, 3.6);
  part(parts, new THREE.CylinderGeometry(0.28, 0.34, 0.8, 10), 0x22252a, 0.9, 1.2, 3.6);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
  mesh.castShadow = false; mesh.receiveShadow = false;
  return mesh;
}

export class KelpGateSmuggle implements System {
  static anchor = { x: BX, z: BZ, r: 90 };
  private group = new THREE.Group();
  private boat: THREE.Group | null = null;
  private guardBoat: THREE.Group | null = null;
  private beacon: THREE.Mesh | null = null;
  private ring!: InstHandle;
  private hoops: InstHandle[] = [];
  private kelp!: InstBatch;
  private blip: Blip = { x: BX, z: BZ, color: '#7dff9a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_S;
  private snagT = SNAG_EVERY;
  private snagLeft = 0;
  private guardCd = 0;
  private slowCd = 0;
  private wins = 0;
  private bx = BX; private bz = BZ + 6; private byaw = 0; private speed = 0;
  private gx = BX + 16; private gz = BZ + 12; private gyaw = 0;
  private lastPlaced = new THREE.Vector3(1e9, 0, 0);

  constructor(private game: Game) {
    (game as any).kelpGateSmuggle = this;
    this.group.name = 'kelp-gate-smuggle';
    game.gfx.scene.add(this.group);
    const bm = boatMesh(0x1d4f3a, 0x7dff9a, 0xb9c0c7);
    if (bm) { this.boat = new THREE.Group(); this.boat.add(bm); this.group.add(this.boat); }
    const gm = boatMesh(0xf2f4f6, 0xd8262c, 0x2a6fd8);
    if (gm) {
      this.guardBoat = new THREE.Group(); this.guardBoat.add(gm);
      const mat = mats.unique({ color: 0x331111, emissive: 0xff2222, emissiveIntensity: 1.6 });
      this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), mat);
      this.beacon.position.set(0, 3.1, -1.4); this.beacon.castShadow = false;
      this.guardBoat.add(this.beacon);
      this.group.add(this.guardBoat);
    }
    this.ring = inst.add('ring', { x: BX, y: 0.1, z: BZ, scale: 3, color: 0x7dff9a, owner: this.group, visible: false });
    for (const g of GATES) {
      this.hoops.push(inst.add('hoop', { x: g.x, y: 1.2, z: g.z, scale: 6, rotY: g.yaw, color: 0x7dff9a, owner: this.group, visible: false }));
    }
    // One instanced kelp batch: 12 fronds ringing each gate.
    this.kelp = inst.batch('cone', COUNT * 12, { owner: this.group, color: 0x2f9e44 });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    let k = 0;
    for (const g of GATES) {
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + 0.26;
        const r = 7.5 + (i % 3) * 1.1;
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
        s.set(0.7, 3.2 + (i % 4) * 0.7, 0.7);
        p.set(g.x + Math.cos(a) * r, waterHeight(g.x, g.z, 0) + 1.2, g.z + Math.sin(a) * r);
        this.kelp.setMatrixAt(k++, m.compose(p, q, s));
      }
    }
    this.kelp.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down in the surf'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'kelpgate', name: 'KELP GATE', glyph: 'K', bg: '#12332a',
        rows: () => [
          { t: 'Kelp Gate Smuggle', s: this.active ? `${this.idx}/${COUNT} gates - ${Math.ceil(this.timeLeft)}s left` : '19:00-02:00, thread 4 gates at speed', c: '#7dff9a' },
          { t: 'Board at the beach', s: `${BX}, ${BZ} - finish pays ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private boatsPresent(): boolean {
    try { return !!(this.game.feature('Boats') ?? (this.game as any).boats); } catch { return false; }
  }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem(KEY) ?? '{}').wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem(KEY, JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private placePlayer(x: number, z: number) {
    if (Math.hypot(x - this.lastPlaced.x, z - this.lastPlaced.z) < 0.3) return;
    this.lastPlaced.set(x, 0, z);
    const p = this.game.player;
    const y = waterHeight(x, z, this.game.time) + 1.15;
    p.position.set(x, y, z);
    try { (p as any).body?.setTranslation({ x, y: y + 0.9, z }, true); } catch { /* body optional */ }
    try { p.velocity?.set(0, 0, 0); } catch { /* optional */ }
  }
  private syncBoat(b: THREE.Group | null, x: number, z: number, yaw: number, phase: number) {
    if (!b) return;
    b.position.set(x, waterHeight(x, z, this.game.time) - 0.25 + Math.sin(this.game.time * 1.3 + phase) * 0.08, z);
    b.rotation.set(Math.sin(this.game.time * 1.1 + phase) * 0.03, yaw, Math.sin(this.game.time * 0.9 + phase) * 0.03);
  }
  private refreshHoops() {
    this.hoops.forEach((h, i) => {
      const g = GATES[i];
      h.set(g.x, waterHeight(g.x, g.z, this.game.time) + 1.4, g.z, 6, g.yaw);
      h.setColor(i === this.idx ? (this.snagLeft > 0 ? 0xff5544 : 0x7dff9a) : i < this.idx ? 0x2f9e44 : 0x3fae5a);
      h.setVisible(true);
    });
  }

  private start() {
    if (this.active || !this.open() || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S;
    this.snagT = SNAG_EVERY; this.snagLeft = 0; this.guardCd = 4; this.slowCd = 0; this.speed = 0;
    this.bx = BX; this.bz = BZ + 6; this.byaw = 0;
    this.gx = BX + 18; this.gz = BZ + 12; this.gyaw = 0;
    if (this.boat) this.boat.visible = true;
    if (this.guardBoat) this.guardBoat.visible = true;
    this.kelp.visible = true;
    this.refreshHoops();
    this.game.bus.emit('mission', { kind: 'start', id: 'kelp-gate-smuggle', text: 'Thread 4 kelp gates at over 8 m/s, past the guard boat' });
    try { this.game.wanted?.addHeat(80); } catch { /* wanted optional */ }
    this.game.hud.toast('KELP GATE SMUGGLE', `Thread 4 gates at over 8 m/s in ${RUN_S / 60} minutes - W/S throttle, A/D rudder - finish pays ${PAY.heist} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(BX, 2, BZ) });
  }

  private threadGate() {
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'kelp gate threaded' });
    const inSnag = this.snagLeft > 0;
    this.game.hud.toast(`${GATES[this.idx].name} CLEAN!`, `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''}${inSnag ? ` - kelp snag! ${COST_S} seconds lost` : ''} - ${this.idx + 1}/${COUNT}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.bx, 1.5, this.bz) });
    if (inSnag) { this.timeLeft = Math.max(1, this.timeLeft - COST_S); this.game.shake = Math.max(this.game.shake, 0.25); }
    this.idx++;
    this.guardCd = Math.max(this.guardCd, 3);
    if (this.idx >= COUNT) { this.finish(); return; }
    this.refreshHoops();
  }

  private finish() {
    this.active = false;
    if (this.boat) this.boat.visible = false;
    if (this.guardBoat) this.guardBoat.visible = false;
    this.hoops.forEach((h) => h.setVisible(false));
    this.kelp.visible = false;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'kelp gate smuggle' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'kelp-gate-smuggle' });
    try { this.game.wanted?.addHeat(-40); } catch { /* wanted optional */ }
    this.wins++; this.save();
    this.game.hud.toast('SMUGGLE COMPLETE!', `All ${COUNT} gates threaded - +${PAY.heist} dollars`);
    this.lastPlaced.set(1e9, 0, 0);
    this.placePlayer(BX, BZ);
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.boat) this.boat.visible = false;
    if (this.guardBoat) this.guardBoat.visible = false;
    this.hoops.forEach((h) => h.setVisible(false));
    this.kelp.visible = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kelp-gate-smuggle' });
      this.game.hud.toast('SMUGGLE LOST', why);
    }
    this.lastPlaced.set(1e9, 0, 0);
    if (this.game.dead) return;
    this.placePlayer(BX, BZ);
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), speed: Math.round(Math.abs(this.speed) * 10) / 10, snag: this.snagLeft > 0, wins: this.wins, boats: this.boatsPresent(), x: Math.round(this.bx), z: Math.round(this.bz) };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - BX) ** 2 + (cam.z - BZ) ** 2 > NEAR * NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.active) { this.updateRun(dt); return; }
    // Run only: no boats or ring on the sand when idle - just the blip and the start offer.
    if (this.boat) this.boat.visible = false;
    if (this.guardBoat) this.guardBoat.visible = false;
    if (this.beacon) this.beacon.visible = false;
    this.ring.setVisible(false);
    if (this.open()) {
      this.blip.x = BX; this.blip.z = BZ; this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && !(this.game as any).flying && (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'kelp-gate-board', x: BX, y: 1, z: BZ, r: 4, priority: 5,
          label: `Board smuggler boat - thread ${COUNT} kelp gates, finish pays ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(`KELP GATE SMUGGLE - thread ${COUNT} gates at over 8 m/s past the guard - finish pays ${PAY.heist} dollars - ${this.wins} banked`);
    } else {
      this.setHud('KELP GATE SMUGGLE - 19:00-02:00 only - thread 4 gates, finish pays ' + PAY.heist + ' dollars');
    }
  }

  private updateRun(dt: number) {
    const target = GATES[this.idx];
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the kelp tangled'); return; }
    if (this.game.dead || this.game.player.vehicle || (this.game as any).flying) { this.end(false, 'Left the boat'); return; }
    this.slowCd = Math.max(0, this.slowCd - dt);
    this.guardCd = Math.max(0, this.guardCd - dt);
    // Snag cycle: every 25 s the kelp tangles for 6 s; a gate hit then costs 10 s.
    if (this.snagLeft > 0) {
      this.snagLeft -= dt;
      if (this.snagLeft <= 0) { this.snagLeft = 0; this.snagT = SNAG_EVERY; }
    } else {
      this.snagT -= dt;
      if (this.snagT <= 0) { this.snagLeft = SNAG_DUR; this.game.hud.toast('KELP SNAG!', 'The kelp tangled - a gate now costs 10 seconds'); }
    }
    // Player boat: W/S throttle, A/D rudder; gentle gate magnetism when hands are off.
    const inp = this.game.input;
    const thr = inp.axis('KeyS', 'KeyW');
    const steerIn = inp.axis('KeyA', 'KeyD');
    const targetSpeed = inp.down('Space') ? 0 : thr > 0 ? TOP_SPEED : thr < 0 ? -6 : 0;
    this.speed += (targetSpeed - this.speed) * Math.min(1, dt * (targetSpeed === 0 ? 3 : 1.1));
    let steer = steerIn;
    if (steer === 0 && Math.abs(this.speed) > 1) {
      const wantYaw = Math.atan2(target.x - this.bx, target.z - this.bz);
      let dyaw = wantYaw - this.byaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      steer = THREE.MathUtils.clamp(-dyaw * 1.2, -1, 1) * 0.6;
    }
    const turn = -steer * (0.9 / (1 + Math.abs(this.speed) * 0.045)) * Math.min(1, Math.abs(this.speed) / 4) * (this.speed >= 0 ? 1 : -1);
    this.byaw += turn * dt;
    this.bx += Math.sin(this.byaw) * this.speed * dt;
    this.bz += Math.cos(this.byaw) * this.speed * dt;
    this.bx = THREE.MathUtils.clamp(this.bx, BX - 120, BX + 120);
    this.bz = THREE.MathUtils.clamp(this.bz, BZ - 20, BZ + 280);
    this.syncBoat(this.boat, this.bx, this.bz, this.byaw, 0);
    this.placePlayer(this.bx, this.bz);
    // Gate check: inside the hoop only counts at speed.
    const gd = Math.hypot(target.x - this.bx, target.z - this.bz);
    if (gd < GATE_R) {
      if (Math.abs(this.speed) > MIN_SPEED) this.threadGate();
      else if (this.slowCd <= 0) { this.slowCd = 2.5; this.game.hud.toast('TOO SLOW', `Thread the gate at over ${MIN_SPEED} m/s - ${Math.round(Math.abs(this.speed))} m/s now`); }
    }
    // Guard shadows the player boat; within 3 m costs 10 s.
    const gdx = this.bx - this.gx, gdz = this.bz - this.gz;
    const dist = Math.hypot(gdx, gdz) || 1;
    const wantGyaw = Math.atan2(gdx, gdz);
    let gyawD = wantGyaw - this.gyaw;
    while (gyawD > Math.PI) gyawD -= Math.PI * 2;
    while (gyawD < -Math.PI) gyawD += Math.PI * 2;
    this.gyaw += THREE.MathUtils.clamp(gyawD, -1.6 * dt, 1.6 * dt);
    const gspd = dist > 16 ? GUARD_BURST : dist > 5 ? GUARD_SPEED : GUARD_SPEED * 0.85;
    this.gx += Math.sin(this.gyaw) * gspd * dt;
    this.gz += Math.cos(this.gyaw) * gspd * dt;
    if (dist < 3 && this.guardCd <= 0) {
      this.guardCd = 8;
      this.timeLeft = Math.max(1, this.timeLeft - COST_S);
      this.game.shake = Math.max(this.game.shake, 0.3);
      this.game.hud.toast('GUARD ON YOU!', `Boarding attempt - ${COST_S} seconds lost`);
      this.gx = this.bx - Math.sin(this.byaw) * 14; this.gz = this.bz - Math.cos(this.byaw) * 14;
    }
    this.syncBoat(this.guardBoat, this.gx, this.gz, this.gyaw, 2.1);
    if (this.beacon) {
      this.beacon.visible = true;
      const m = this.beacon.material as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 1.2 + Math.sin(this.game.time * 6) * 1.2;
    }
    this.refreshHoops();
    this.blip.x = target.x; this.blip.z = target.z; this.blip.color = this.snagLeft > 0 ? '#ff5544' : '#7dff9a'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`KELP GATE ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - speed ${Math.round(Math.abs(this.speed))} m/s${this.snagLeft > 0 ? ' - SNAG!' : ''} - guard ${Math.round(dist)}m`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); if (m === this.beacon) (m.material as THREE.Material).dispose(); } });
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hoops.forEach((h) => h.remove());
    this.kelp.dispose();
    this.hud?.remove();
    delete (this.game as any).kelpGateSmuggle;
  }
}
