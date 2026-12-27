import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -459, CZ = 552; // shipyard yard, ground y 0
const NEAR = 300;
const DURATION = 180;
const GOAL = 6;
const TURN_MIN = 0.22; // rad/s: below this the tug counts as stopped
const POST_X = CX + 9, POST_Z = CZ + 7; // skipper / fire post, east of the quay
const CAR_X = CX + 12, CAR_Z = CZ + 13; // yard gate, off every road line
const RAIL_X = 0, RAIL_Y = 4.6, RAIL_Z = -5.2; // rocket rail, tug-local (bow, -z)
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

interface Rocket { x: number; y: number; z: number; t: number; live: boolean; parked: boolean }

export class DocksTugboatFireworks implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private tug = new THREE.Group();
  private lampHead: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: POST_X, z: POST_Z, color: '#2fe8d0', size: 10 };
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private state: 'idle' | 'active' = 'idle';
  private rocketsFired = 0;
  private timeLeft = 0;
  private phase = 0; // tug turn phase
  private turning = false;
  private checkAcc = 0;
  private fireCd = 0;
  private disposed = false;
  private rocketBatch: InstBatch | null = null;
  private burstBatch: InstBatch | null = null;
  private rockets: Rocket[] = [];
  private burstT = 0;
  private burstX = 0; private burstY = 0; private burstZ = 0;
  private burstDir: number[][] = []; // 20 x [dx, dy, dz]
  private burstColor = 0x2fe8d0;

  constructor(private game: Game) {
    (game as any).docksTugboatFireworks = this;
    this.group.name = 'docks-tugboat-fireworks';
    this.lampMat = mats.unique({ color: 0x554411, emissive: 0xffb03a, emissiveIntensity: 1.4, roughness: 0.5 });
    this.build();
    this.game.gfx.scene.add(this.group);
    this.spawnCar();
    this.spawnPed();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, rockets: this.rocketsFired, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0, turning: this.turning, hasCar: !!this.car };
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true;
    return m;
  }

  private build() {
    const mat = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.3 });
    // Static quay: pad, bollards, control post, rail footings.
    const s: THREE.BufferGeometry[] = [];
    s.push(part(new THREE.BoxGeometry(26, 0.35, 20), CX, 0.18, CZ, 0x4a4e55));
    s.push(part(new THREE.BoxGeometry(26.3, 0.14, 0.5), CX, 0.37, CZ - 10, 0x2fe8d0));
    s.push(part(new THREE.BoxGeometry(26.3, 0.14, 0.5), CX, 0.37, CZ + 10, 0x2fe8d0));
    for (const bx of [-11, -4, 4, 11]) for (const bz of [-9, 9]) {
      s.push(part(new THREE.CylinderGeometry(0.45, 0.55, 0.8, 8), CX + bx, 0.75, CZ + bz, 0x2b2f36));
    }
    s.push(part(new THREE.BoxGeometry(1.1, 1.2, 1.1), POST_X, 0.6, POST_Z, 0x2f7fd8));
    s.push(part(new THREE.BoxGeometry(1.4, 0.25, 1.4), POST_X, 1.32, POST_Z, 0xffd23f));
    s.push(part(new THREE.BoxGeometry(0.5, 4.4, 0.5), CX - 11, 2.2, CZ - 9, 0x39434e));
    s.push(part(new THREE.BoxGeometry(1.2, 0.8, 1.2), CX - 11, 4.8, CZ - 9, 0x8a3b22));
    const staticMesh = this.merge(s, mat);
    if (staticMesh) { staticMesh.matrixAutoUpdate = false; staticMesh.updateMatrix(); this.group.add(staticMesh); }
    // Tug deck front + rocket rail: ONE merged mesh, built tug-local, turns on the quay.
    const t: THREE.BufferGeometry[] = [];
    t.push(part(new THREE.BoxGeometry(6.4, 1.1, 12), 0, 1.0, 0, 0x8a3b22)); // hull
    t.push(part(new THREE.BoxGeometry(6.8, 0.35, 12.6), 0, 0.55, 0, 0x4a2c18)); // keel band
    t.push(part(new THREE.BoxGeometry(5.6, 0.8, 11), 0, 1.95, 0, 0xb5531c)); // deck
    t.push(part(new THREE.BoxGeometry(5.8, 0.18, 11.2), 0, 2.4, 0, 0x2fe8d0)); // teal deck trim
    t.push(part(new THREE.BoxGeometry(3.6, 2.6, 3.2), 0, 3.7, 3.4, 0xd8d3c8)); // wheelhouse
    t.push(part(new THREE.BoxGeometry(3.8, 0.35, 3.4), 0, 5.2, 3.4, 0x2f7fd8)); // house roof
    t.push(part(new THREE.BoxGeometry(3.7, 1.0, 0.2), 0, 4.3, 1.78, 0x1a2a44)); // windows
    t.push(part(new THREE.CylinderGeometry(0.55, 0.65, 2.4, 10), -1.6, 3.6, -1.5, 0xc98a12)); // stack
    t.push(part(new THREE.CylinderGeometry(0.6, 0.6, 0.3, 10), -1.6, 4.9, -1.5, 0x222222)); // stack cap
    t.push(part(new THREE.CylinderGeometry(0.55, 0.65, 2.0, 10), 1.6, 3.5, -1.5, 0x8f5a0e)); // second stack
    t.push(part(new THREE.CylinderGeometry(0.08, 0.1, 3.6, 6), 0, 4.6, 3.4, 0x39434e)); // mast
    // Rocket rail: bow frame with 4 tubes, pointing up-forward.
    t.push(part(new THREE.BoxGeometry(3.4, 0.5, 1.2), RAIL_X, RAIL_Y - 1.0, RAIL_Z, 0x39434e));
    t.push(part(new THREE.BoxGeometry(0.4, 2.2, 0.4), -1.4, RAIL_Y - 0.4, RAIL_Z, 0x6a6f76));
    t.push(part(new THREE.BoxGeometry(0.4, 2.2, 0.4), 1.4, RAIL_Y - 0.4, RAIL_Z, 0x6a6f76));
    for (const dx of [-1.1, -0.37, 0.37, 1.1]) {
      t.push(part(new THREE.CylinderGeometry(0.26, 0.26, 1.6, 8), dx, RAIL_Y + 0.4, RAIL_Z, 0x2f7fd8));
      t.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.25, 8), dx, RAIL_Y + 1.25, RAIL_Z, 0xffd23f));
    }
    t.push(part(new THREE.BoxGeometry(4.2, 0.3, 0.4), 0, RAIL_Y - 1.3, RAIL_Z - 0.6, 0xffd23f));
    const tugMesh = this.merge(t, mat);
    if (tugMesh) this.tug.add(tugMesh);
    this.tug.position.set(CX, 0.35, CZ);
    this.group.add(this.tug);
    const headGeo = new THREE.SphereGeometry(0.34, 10, 8);
    this.geos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(0, 6.6, 3.4); // tug-local: masthead, turns with the tug
    this.tug.add(this.lampHead);
    try {
      props.add(this.group, 'neon', { x: CX - 10.5, y: 4.2, z: CZ - 8.6, rotY: Math.PI / 2, text: 'SHOW', color: 0x2fe8d0 });
      props.add(this.group, 'lamp', { x: POST_X + 3, z: POST_Z + 3 });
      props.add(this.group, 'floodlight', { x: CX - 11, z: CZ - 8, rotY: Math.PI / 2 });
      props.add(this.group, 'cones', { x: POST_X - 3, z: POST_Z + 2.5, rotY: Math.PI / 2 });
    } catch { /* dressing is optional */ }
    this.rockets = [];
    for (let i = 0; i < 6; i++) this.rockets.push({ x: 0, y: -20, z: 0, t: 0, live: false, parked: false });
    this.rocketBatch = inst.batch('sphere', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.burstBatch = inst.batch('orb', 20, { owner: this.group, base: new THREE.Matrix4().makeScale(0.3, 0.3, 0.3) });
    for (let i = 0; i < 20; i++) this.burstDir.push([0, 0, 0]);
    this.parkAll();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x2fe8d0, owner: this.group });
  }

  private parkAll() {
    if (this.rocketBatch) for (let i = 0; i < this.rockets.length; i++) { _m.makeTranslation(0, -20, 0); this.rocketBatch.setMatrixAt(i, _m); this.rockets[i].parked = true; }
    if (this.burstBatch) for (let i = 0; i < 20; i++) { _m.makeTranslation(0, -20, 0); this.burstBatch.setMatrixAt(i, _m); }
  }

  private spawnCar() {
    try {
      if (!this.game.spawnVehicle) return;
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), -Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(POST_X, 0, POST_Z);
      m.object.rotation.y = -Math.PI * 0.25;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.state === 'active') return;
    if (this.game.player?.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Fire the rockets on foot'); return; }
    if (!charge(this.game, PAY.petty, 'tugboat fireworks show')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a fireworks show`);
      return;
    }
    this.state = 'active';
    this.rocketsFired = 0; this.timeLeft = DURATION; this.checkAcc = 0; this.fireCd = 0; this.turning = false;
    for (const r of this.rockets) { r.live = false; r.parked = false; }
    this.burstT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-tugboat-fireworks', text: `Fire ${GOAL} rockets on the turn` });
    this.game.hud.toast('FIREWORKS SHOW', `${GOAL} rockets - fire only while the tug is still turning`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private stop(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    for (const r of this.rockets) { r.live = false; r.parked = false; }
    this.burstT = 0;
    this.parkAll();
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tugboat fireworks banked' });
      if (this.game.wanted) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-tugboat-fireworks' });
      this.game.hud.toast('SHOW BANKED', `${GOAL} clean rockets - +${PAY.gig} dollars, 25 heat cleared`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-tugboat-fireworks' });
      this.game.hud.toast('SHOW OVER', why || 'Out of time');
    }
  }

  private railWorld(out: { x: number; z: number }) {
    const s = Math.sin(this.tug.rotation.y), c = Math.cos(this.tug.rotation.y);
    out.x = CX + RAIL_X * c + RAIL_Z * s;
    out.z = CZ - RAIL_X * s + RAIL_Z * c;
  }

  private fire() {
    if (this.state !== 'active' || this.fireCd > 0) return;
    this.fireCd = 0.8;
    if (!this.turning) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('TUG STOPPED', '-10 seconds - fire only while the tug is turning');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.stop(false, 'Out of time');
      return;
    }
    const r = this.rockets.find((k) => !k.live);
    if (!r) { this.fireCd = 0.4; return; }
    const w = { x: 0, z: 0 }; this.railWorld(w);
    r.x = w.x; r.y = RAIL_Y + 1.5; r.z = w.z; r.t = 0; r.live = true; r.parked = false;
    this.rocketsFired++;
    this.game.hud.toast(`ROCKET ${this.rocketsFired}/${GOAL}`, 'Clean - fired on the turn');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.rocketsFired >= GOAL) this.stop(true);
  }

  private stepTug(d: number) {
    // The turn is the fuse: a slow wide swing during a show, a gentle idle sway otherwise.
    const amp = this.state === 'active' ? 0.95 : 0.4;
    const speed = this.state === 'active' ? 0.75 : 0.3;
    this.phase += d * speed;
    this.tug.rotation.y = Math.sin(this.phase) * amp;
    // Turn check at 10 Hz only, and only while a show is live.
    if (this.state === 'active') {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const vel = Math.cos(this.phase) * amp * speed; // analytic yaw velocity at the sample
        this.turning = Math.abs(vel) > TURN_MIN;
      }
    }
  }

  private stepRockets(d: number) {
    if (!this.rocketBatch) return;
    for (let i = 0; i < this.rockets.length; i++) {
      const r = this.rockets[i];
      if (!r.live) { if (!r.parked) { _m.makeTranslation(0, -20, 0); this.rocketBatch.setMatrixAt(i, _m); r.parked = true; } continue; }
      r.t += d; r.y += 26 * d;
      _m.makeTranslation(r.x, r.y, r.z); this.rocketBatch.setMatrixAt(i, _m);
      this.rocketBatch.setColorAt(i, _c.setHex(0xffd23f));
      if (r.t > 1.1) { r.live = false; this.burst(r.x, r.y, r.z); }
    }
    if (this.burstBatch && this.burstT > 0) {
      this.burstT -= d;
      const k = 1 - Math.max(0, this.burstT) / 0.8;
      for (let i = 0; i < 20; i++) {
        const b = this.burstDir[i];
        _m.makeTranslation(this.burstX + b[0] * k * 11, this.burstY + b[1] * k * 9 - k * k * 3, this.burstZ + b[2] * k * 11);
        this.burstBatch.setMatrixAt(i, _m);
        this.burstBatch.setColorAt(i, _c.setHex(this.burstColor));
      }
      if (this.burstT <= 0) for (let i = 0; i < 20; i++) { _m.makeTranslation(0, -20, 0); this.burstBatch.setMatrixAt(i, _m); }
    }
  }

  private burst(x: number, y: number, z: number) {
    this.burstX = x; this.burstY = y; this.burstZ = z; this.burstT = 0.8;
    this.burstColor = [0x2fe8d0, 0xffd23f, 0xff6a3a, 0xff4ad8][this.rocketsFired % 4];
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2, e = Math.sin(i * 2.399) * 0.7;
      this.burstDir[i][0] = Math.cos(a) * Math.cos(e); this.burstDir[i][1] = Math.abs(Math.sin(i * 1.7)) * 0.8 + 0.2; this.burstDir[i][2] = Math.sin(a) * Math.cos(e);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx?.camera?.position;
    if (!cam || Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.lampMat.emissiveIntensity = 1.3 + Math.sin(this.game.time * 2.2) * 0.55;
    if (this.ped && Math.hypot(cam.x - POST_X, cam.z - POST_Z) < 120) this.ped.update(d);
    this.stepTug(d);
    if (this.state === 'active') {
      this.timeLeft -= d;
      this.fireCd = Math.max(0, this.fireCd - d);
      if (this.timeLeft <= 0) { this.stop(false, 'Out of time'); return; }
      this.stepRockets(d);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`FIREWORKS ${this.rocketsFired}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${this.turning ? 'TUG TURNING - fire now' : 'TUG STOPPED - wait for the turn'}`);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player?.position;
      if (!p || this.game.dead) { this.stop(false, 'Show over'); return; }
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - POST_X, p.z - POST_Z) < 7) {
        inter.offer({ id: 'docks-tug-fire', x: POST_X, y: 1.3, z: POST_Z, r: 6, priority: 9, label: this.turning ? `Fire rocket ${this.rocketsFired + 1}/${GOAL} - tug turning` : `Fire rocket ${this.rocketsFired + 1}/${GOAL} - wait for the turn`, act: () => this.fire() });
      }
      return;
    }
    const p = this.game.player?.position;
    if (p && !this.game.dead && Math.hypot(p.x - POST_X, p.z - POST_Z) < 12) {
      this.setHud(`TUGBOAT FIREWORKS - ${GOAL} rockets pay ${PAY.gig} dollars`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle) {
        inter.offer({ id: 'docks-tug-start', x: POST_X, y: 1.3, z: POST_Z, r: 5, priority: 8, label: `Start fireworks show - ${GOAL} rockets, ${PAY.petty} dollars`, act: () => this.start() });
      }
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    if (this.car && this.game.player?.vehicle !== this.car && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.rocketBatch?.dispose();
    this.burstBatch?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).docksTugboatFireworks;
  }
}
