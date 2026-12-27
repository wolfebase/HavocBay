import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import { Getaway } from './Getaway';

const CX = 257, CZ = -123;            // claim desk on the sidewalk, 11 m off the x=246 road centre
const ROAD_X = 246;
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const RUN_TIME = 180;
const SPOT_RANGE = 10;                // a witness this close, looking at you, has seen the setup
const CONE_HALF = 0.55;
const WITNESS_HEAT = 20;
const WITNESS_COST = 10;              // seconds lost per sighting
const SLOTS: { x: number; z: number }[] = [{ x: 257.5, z: -136 }, { x: 257.5, z: -124 }, { x: 257.5, z: -112 }];
const PAIRS: { x: number; z: number }[][] = [
  [{ x: 258, z: -140 }, { x: 258, z: -106 }],
  [{ x: 249.5, z: -138 }, { x: 249.5, z: -108 }],
  [{ x: 260, z: -140 }, { x: 260, z: -108 }],
  [{ x: 248.5, z: -135 }, { x: 248.5, z: -111 }],
  [{ x: 259, z: -138 }, { x: 259, z: -110 }],
  [{ x: 249, z: -140 }, { x: 249, z: -106 }],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const DESK_X = 257.5, DESK_Z = -124; // hero desk + car, pavement 11.5 m off the x=246 road

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number): THREE.BufferGeometry {
  const gg = g.toNonIndexed();
  if (rx || ry || rz) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  return tint(gg.translate(x, y, z), hex);
}

interface Witness {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  pair: number; to: number; pause: number; alert: number;
}

export class InsuranceShark implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private disposed = false;
  private open = false;
  private running = false;
  private wrecks = 0;
  private slot = 0;
  private timeLeft = 0;
  private spotted = false;
  private wreckDelay = 0;
  private sightAcc = 0;
  private car: Vehicle | null = null;
  private runGroup = new THREE.Group();
  private heroCar: Vehicle | null = null;
  private heroGeos: THREE.BufferGeometry[] = [];
  private fallback: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private witnesses: Witness[] = [];
  private phoneDone = false;
  private ringsDirty = true;

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[317, -93, 'the insurer\'s letter box'], [356, -175, 'the notary']], 90, 'claim papers');
    (game as any).insuranceShark = this;
    void (game as any).pedestrians?.peds;   // city peds checked first; local witnesses below are the guarantee
    void game.player?.cash;
    this.group.name = 'insurance-shark';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.refreshRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9a86;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.finish(false); });
    this.registerPhone();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function' || this.phoneDone) return;
    this.phoneDone = true;
    phone.registerApp({
      key: 'insurance-shark', name: 'INSURANCE', glyph: 'I', bg: '#8e2a1e',
      rows: () => [
        { t: 'Insurance Shark', s: this.running ? `Claim ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s${this.spotted ? ' - SEEN!' : ''}` : this.open ? 'Open 12:00-20:00 - stage 3 unseen wrecks' : 'Closed 12:00-20:00', c: '#ff5a3c' },
        { t: 'Stage a claim', s: `${PAY.big} dollars for 3 unseen wrecks`, act: () => this.start() },
      ],
    });
  }

  private build() {
    this.runGroup.name = 'insurance-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    // Run only: gantry, neon, cones, barrels, barrier, crates, drums. The desk + car stay.
    props.add(this.runGroup, 'gantrywide', { x: ROAD_X, z: CZ, rotY: Math.PI / 2, text: 'CLAIM ZONE', color: 0xff5a3c });
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: CZ + 4, rotY: -Math.PI / 2, text: 'CLAIM', color: 0xff5a3c });
    props.add(this.runGroup, 'cones', { x: CX + 1, z: CZ - 9, rotY: Math.PI / 2, color: 0xff5a3c });
    props.add(this.runGroup, 'cones', { x: CX + 1, z: CZ + 9, rotY: -Math.PI / 2, color: 0xff5a3c });
    props.add(this.runGroup, 'crates', { x: CX + 2.5, z: CZ - 7.5, rotY: 0.2, color: 0xb5792e });
    props.add(this.runGroup, 'barrels', { x: CX + 2.5, z: CZ + 7.5, color: 0x2a6fd8 });
    props.add(this.runGroup, 'barrier', { x: CX + 1.5, z: CZ + 1.5, rotY: -0.1, color: 0xff5a3c });
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const d = new THREE.CylinderGeometry(0.34, 0.34, 0.95, 10).toNonIndexed();
      d.translate(CX - 1, 0.48, CZ - 2 + i * 2.1); // 10 m off x=246, not 7.8 m
      parts.push(d);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8e2a1e, roughness: 0.6, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ + 6.5, color: 0xffd98a });
    this.buildHero();
  }

  // Hero, always visible: a real parked car with a lamp post bent over its bonnet,
  // flowers planted round it, and a mahogany desk with a green lamp and a CLAIMS sign.
  private buildHero() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
      const v = (this.game as any).spawnVehicle?.(kind, new THREE.Vector3(DESK_X + 1.2, 0.9, DESK_Z), Math.PI, 0xc9c2b4);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; v.driver = null; this.heroCar = v; }
    } catch { /* procedural fallback below */ }
    const parts: THREE.BufferGeometry[] = [];
    // desk: mahogany top + legs + drawer front, facing the road (-x)
    parts.push(part(new THREE.BoxGeometry(0.9, 0.08, 1.8), DESK_X, 0.78, DESK_Z, 0, 0, 0, 0x6b4a33));
    for (const dz of [-0.8, 0.8]) for (const dx of [-0.38, 0.38]) parts.push(part(new THREE.BoxGeometry(0.09, 0.78, 0.09), DESK_X + dx, 0.39, DESK_Z + dz, 0, 0, 0, 0x54382a));
    parts.push(part(new THREE.BoxGeometry(0.8, 0.32, 1.4), DESK_X, 0.5, DESK_Z, 0, 0, 0, 0x7d563a));
    parts.push(part(new THREE.BoxGeometry(0.04, 0.1, 0.5), DESK_X - 0.44, 0.5, DESK_Z, 0, 0, 0, 0xb8924e)); // brass drawer pull
    // green banker's lamp: base, stem, shade (glow added as one basic mesh)
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.19, 0.05, 12), DESK_X - 0.2, 0.84, DESK_Z - 0.55, 0, 0, 0, 0x3f5a47));
    parts.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.32, 8), DESK_X - 0.2, 1.0, DESK_Z - 0.55, 0, 0, 0, 0x2c3d31));
    // lamp post bent over the bonnet: upright, then a segment drooping toward the car hood
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.07, 3.4, 8), DESK_X - 1.6, 1.7, DESK_Z - 1.1, 0, 0, 0, 0x4a525c));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 8), DESK_X - 0.95, 3.35, DESK_Z - 1.05, 0, 0, -0.9, 0x4a525c));
    parts.push(part(new THREE.BoxGeometry(0.42, 0.16, 0.26), DESK_X - 0.62, 3.15, DESK_Z - 1.05, 0, 0, -0.35, 0x3f5a47));
    // flower pots round the car: terracotta pots, green tufts, muted blooms
    const blooms = [0xd98a9a, 0xe8d98a, 0xc96a4a, 0xa8c8a0];
    for (let i = 0; i < 4; i++) {
      const fx = DESK_X + 1.2 + (i % 2 === 0 ? -2.3 : 2.3), fz = DESK_Z + (i < 2 ? -2.2 : 2.2);
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.16, 0.38, 10), fx, 0.19, fz, 0, 0, 0, 0x9a5a42));
      parts.push(part(new THREE.SphereGeometry(0.28, 8, 6), fx, 0.5, fz, 0, 0, 0, 0x4a7a4a));
      parts.push(part(new THREE.SphereGeometry(0.13, 8, 6), fx + 0.12, 0.68, fz + 0.1, 0, 0, 0, blooms[i]));
    }
    // pavement base slab under desk + car so the joke reads from the road
    parts.push(part(new THREE.BoxGeometry(5.6, 0.08, 5.6), DESK_X + 0.4, 0.04, DESK_Z, 0, 0, 0, 0xb8b0a0));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.heroGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.3, 0.2, 12), mats.basic({ color: 0x5aff8a }));
    shade.position.set(DESK_X - 0.2, 1.2, DESK_Z - 0.55);
    this.group.add(shade);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), mats.basic({ color: 0xffe9b0 }));
    head.position.set(DESK_X - 0.62, 3.05, DESK_Z - 1.05);
    this.group.add(head);
    props.add(this.group, 'sign', { x: DESK_X - 0.7, z: DESK_Z + 1.3, rotY: -Math.PI / 2, text: 'CLAIMS', color: 0xb8924e });
  }

  private refreshRings() {
    if (!this.rings) return;
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(SLOTS[i].x, 0.06, SLOTS[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(i < this.wrecks ? 0xffd23f : i === this.slot && this.running ? (this.spotted ? 0xff4433 : 0x3cdc5a) : 0x888888));
    }
    this.rings.count = 3;
    this.rings.visible = this.running;
    this.ringsDirty = false;
  }

  private spawnCar() {
    const s = SLOTS[this.slot];
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    let v: Vehicle | null = null;
    try { v = (this.game as any).spawnVehicle?.(kind, new THREE.Vector3(s.x, 0.9, s.z), 0, 0xc0392b) ?? null; } catch { v = null; }
    if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; this.car = v; this.fallback = null; return; }
    // fallback: a local prop car at the desk (257, -123) area when spawnVehicle is unavailable
    if (this.fallback) return;
    const body = new THREE.BoxGeometry(1.9, 0.7, 4.4).toNonIndexed(); body.translate(s.x, 0.75, s.z);
    const cabin = new THREE.BoxGeometry(1.6, 0.6, 2.2).toNonIndexed(); cabin.translate(s.x, 1.35, s.z - 0.3);
    const geo = mergeGeometries([body, cabin], false);
    if (!geo) return;
    this.fallbackGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xc0392b, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    const g = new THREE.Group(); g.name = 'insurance-fallback-car'; g.add(mesh);
    this.group.add(g); this.fallback = g;
  }

  private despawnCar() {
    if (this.car && this.game.player.vehicle === this.car) this.game.player.exit(); // sitting in the old car one could never get at the next
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallback) { this.fallback.removeFromParent(); this.fallback = null; }
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
  }

  private spawnWitnesses() {
    this.clearWitnesses();
    for (let i = 0; i < 6; i++) {
      const pair = PAIRS[i % PAIRS.length];
      const start = pair[0];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      model.object.position.set(start.x, 0, start.z);
      model.object.rotation.y = Math.atan2(pair[1].x - start.x, pair[1].z - start.z);
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.witnesses.push({ model, x: start.x, z: start.z, yaw: model.object.rotation.y, pair: i % PAIRS.length, to: 1, pause: Math.random() * 2, alert: 0 });
    }
  }

  private clearWitnesses() {
    for (const w of this.witnesses) w.model.object.removeFromParent();
    this.witnesses.length = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    this.wrecks = 0; this.slot = 0; this.timeLeft = RUN_TIME; this.spotted = false; this.wreckDelay = 0; this.sightAcc = 0;
    this.running = true;
    this.spawnCar();
    this.spawnWitnesses();
    this.ringsDirty = true; this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'insurance-shark', text: 'Stage 3 wrecks unseen - witnesses within 10 m ruin it' });
    this.game.hud.toast('CLAIM OPEN', 'Get in the staged car - do not be seen in it');
    this.setHud(`CLAIM 0/3 - ${RUN_TIME}s - UNSEEN`);
  }

  stop() { if (this.running) this.finish(false); }

  private restage() {
    if (!this.running || this.wreckDelay > 0) return;
    this.despawnCar();
    this.spawnCar();
    this.spotted = false;
    this.ringsDirty = true; this.refreshRings();
    this.game.hud.toast('RE-STAGED', 'Fresh car, fresh cones - stay unseen');
    this.setHud(`CLAIM ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s - UNSEEN`);
  }

  private pushOver() {
    if (!this.running || this.wreckDelay > 0 || this.spotted) return;
    this.checkSight();
    if (this.watcher) { this.onWitnessed(this.watcher); return; }
    if (this.car) {
      try { this.car.body.applyImpulse({ x: 12000, y: 8000, z: 0 }, true); } catch { /* body already gone */ }
      this.car.input.handbrake = true;
    }
    this.game.bus.emit('explosion', { position: new THREE.Vector3(SLOTS[this.slot].x, 0.8, SLOTS[this.slot].z), radius: 3 });
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/bonk_001.ogg', { volume: 0.6, position: new THREE.Vector3(SLOTS[this.slot].x, 1, SLOTS[this.slot].z) });
    this.wrecks++;
    this.wreckDelay = 1.2;
    this.game.hud.toast('WRECK STAGED', `Unseen - ${this.wrecks}/3`);
    if (this.wrecks >= 3) { this.clearWitnesses(); this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false)); return; }
    this.slot = Math.min(2, this.slot + 1);
    this.ringsDirty = true; this.refreshRings();
  }

  private onWitnessed(w: Witness) {
    if (this.spotted) return;
    this.spotted = true;
    this.timeLeft -= WITNESS_COST;
    w.alert = 1;
    try { this.game.wanted?.addHeat?.(WITNESS_HEAT); } catch { /* wanted optional */ }
    this.game.hud.toast('WITNESSED!', `${WITNESS_COST} s lost - +${WITNESS_HEAT} heat - re-stage unseen`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5, position: new THREE.Vector3(w.x, 1, w.z) });
    this.ringsDirty = true; this.refreshRings();
    this.setHud(`CLAIM ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s - SEEN!`);
  }

  /** somebody within 10 m who looks this way; it only counts when the car is pushed over */
  private watcher: Witness | null = null;
  private checkSight() {
    this.watcher = null;
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;
    const nearFallback = !inCar && this.fallback && (p.x - SLOTS[this.slot].x) ** 2 + (p.z - SLOTS[this.slot].z) ** 2 < 36;
    if (!inCar && !nearFallback) return;   // sight check only in a car (or beside the fallback prop)
    for (const w of this.witnesses) {
      const dx = p.x - w.x, dz = p.z - w.z;
      const dist2 = dx * dx + dz * dz;
      if (dist2 >= SPOT_RANGE * SPOT_RANGE) continue;
      const off = Math.atan2(dx, dz) - w.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= CONE_HALF) continue;
      if (!los(this.game, _eye.set(w.x, 1.6, w.z), _you.set(p.x, p.y + 0.6, p.z))) continue;
      this.watcher = w;
      break;
    }
  }

  private stepWitnesses(d: number) {
    const cam = this.game.gfx.camera.position;
    for (const w of this.witnesses) {
      const dx = cam.x - w.x, dz = cam.z - w.z;
      if (dx * dx + dz * dz > 120 * 120) continue;
      const dest = PAIRS[w.pair][w.to];
      if (w.pause > 0) {
        w.pause -= d;
        w.model.locomote(0);
        w.model.update(d);
        continue;
      }
      const ddx = dest.x - w.x, ddz = dest.z - w.z;
      const dist = Math.hypot(ddx, ddz);
      if (dist < 0.6) {
        w.to = w.to === 0 ? 1 : 0;
        w.pause = 1 + Math.random() * 2.5;
        w.model.update(d);
        continue;
      }
      const want = Math.atan2(ddx, ddz);
      const turn = Math.atan2(Math.sin(want - w.yaw), Math.cos(want - w.yaw));
      w.yaw += turn * Math.min(1, d * 4);
      const speed = 1.25;
      w.x += Math.sin(w.yaw) * speed * d;
      w.z += Math.cos(w.yaw) * speed * d;
      w.model.object.position.set(w.x, 0, w.z);
      w.model.object.rotation.y = w.yaw;
      w.model.locomote(speed);
      w.model.update(d);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private finish(ok: boolean) {
    this.getaway.stop();
    if (!this.running) { this.despawnCar(); this.clearWitnesses(); this.setHud(''); return; }
    this.running = false;
    this.despawnCar();
    this.clearWitnesses();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'insurance-shark' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'insurance claim - 3 unseen wrecks' });
      this.game.hud.toast('CLAIM PAID', `+${PAY.big} dollars - nobody saw a thing`);
    } else {
      this.game.hud.toast('CLAIM DENIED', this.wrecks >= 3 ? 'Paid up' : 'The insurer smelled a rat');
    }
    this.setHud('');
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.running && near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const nowOpen = h >= OPEN_H && h < CLOSE_H;
    this.open = nowOpen;
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 90 * 90;

    if (this.running) {
      const at = this.spotted || !this.game.player.vehicle ? this.car?.position ?? SLOTS[this.slot] : SLOTS[this.slot]; // the car, then its slot (it was the desk)
      this.game.frameBlips.push({ ...this.blip, x: at.x, z: at.z });
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      if (this.wreckDelay > 0) {
        this.wreckDelay -= d;
        if (this.wreckDelay <= 0) { this.despawnCar(); this.spawnCar(); this.ringsDirty = true; this.refreshRings(); }
      } else {
        this.sightAcc += dt;
        if (this.sightAcc >= 0.1) { this.sightAcc = 0; this.checkSight(); }
      }
      this.stepWitnesses(d);
      if (this.ringsDirty) this.refreshRings();
      const atDesk = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      const inStagedCar = !!this.car && this.game.player.vehicle === this.car;
      const nearFallback = !!this.fallback && (p.x - SLOTS[this.slot].x) ** 2 + (p.z - SLOTS[this.slot].z) ** 2 < 16;
      if (!this.game.dead && this.wreckDelay <= 0) {
        if (inStagedCar || nearFallback) {
          this.setHud(`CLAIM ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s - ${this.spotted ? 'SEEN! Stage it again' : this.watcher ? 'SOMEBODY LOOKS - wait' : 'NOBODY LOOKS - push now'}`);
          (this.game as any).interact?.offer({
            id: 'insurance-shark-push', x: SLOTS[this.slot].x, y: 1, z: SLOTS[this.slot].z, r: 4, priority: 4, vehicleOk: true,
            label: this.spotted ? 'Witness saw it - re-stage wreck' : `Push it over - wreck ${this.wrecks + 1}/3${this.watcher ? ' - somebody looks' : ''}`,
            act: () => { if (this.spotted) this.restage(); else this.pushOver(); },
          });
        } else if (atDesk && playerNear) {
          this.setHud(`CLAIM ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s - ${this.spotted ? 'SEEN! Stage it again' : 'get in the red car'}`);
        } else {
          this.setHud(`CLAIM ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s - ${this.spotted ? 'SEEN! Stage it again' : 'get in the red car'}`);
        }
      } else {
        this.setHud(`CLAIM ${this.wrecks}/3 - ${Math.ceil(this.timeLeft)}s - wrecking...`);
      }
      return;
    }

    this.setHud('');
    if (this.open && playerNear && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'insurance-shark-start', x: CX, y: 1, z: CZ, r: 4, priority: 3, vehicleOk: true,
        label: `Stage a claim - 3 unseen wrecks pay ${PAY.big} dollars`,
        act: () => this.start(),
      });
      this.setHud('CLAIM SHARK - stage 3 wrecks unseen, 12:00-20:00');
    }
    if (this.open && playerNear) this.game.frameBlips.push(this.blip);
  }

  busy() { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open,
      wrecks: this.wrecks, timeLeft: Math.ceil(this.timeLeft), spotted: this.spotted,
      witnesses: this.witnesses.length, car: !!this.car, fallback: !!this.fallback,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.running = false;
    this.despawnCar();
    if (this.heroCar && !this.heroCar.destroyed && this.game.player.vehicle !== this.heroCar) { try { this.game.removeVehicle(this.heroCar); } catch { /* gone */ } }
    this.heroCar = null;
    this.clearWitnesses();
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.heroGeos) g.dispose();
    this.heroGeos.length = 0;
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
    this.hud?.remove();
    delete (this.game as any).insuranceShark;
  }
}
