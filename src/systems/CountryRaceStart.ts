import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1496, CZ = -1303;
const GY = 45.7;
const NEAR = 300;
const RUN_S = 75, NEED = 6, CYCLE = 3.6, PHASE = 1.2, AUTO_EVERY = 360;
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

/** Country race start: the flag only drops on the marshal's exhale.
 *  Breath runs in order INHALE (stone grey lamp) -> HOLD (rust lamp) -> EXHALE (gold lamp, flag down).
 *  Launch only on the exhale: 6 clean launches bank PAY.job in 75 s; a wrong-order launch costs 10 s. */
export class CountryRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring: InstHandle | null = null;
  private cars: Vehicle[] = [];
  private marshal: CharacterModel | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private mergedMesh: THREE.Mesh | null = null;
  private marshalY = GY;
  private lampMat = mats.unique({ color: 0x8a8578, emissive: 0x8a8578, emissiveIntensity: 0.6, roughness: 0.35 });
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private running = false;
  private left = RUN_S;
  private launches = 0;
  private cooldown = 0;
  private autoIn = 45;
  private tickAcc = 0;
  private lurch = 0;
  private lastPhase = -1;
  private phaseName = 'INHALE';

  constructor(private game: Game) {
    (game as any).countryRaceStart = this;
    this.group.name = 'country-race-start';
    this.live.name = 'country-race-start-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the START sign and this ring (scale 2, at the anchor).
    props.add(this.group, 'sign', { x: CX + 5, y: this.yAt(CX + 5, CZ), z: CZ, rotY: -Math.PI / 2, text: 'START', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.25, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private yAt(x: number, z: number): number { try { const y = this.game.city?.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ } return GY; }

  private phase(): number { const t = ((this.game.time % CYCLE) + CYCLE) % CYCLE; return Math.min(2, Math.floor(t / PHASE)); }
  private phaseInfo(): string { return ['INHALE', 'HOLD', 'EXHALE'][this.phase()]; }
  private breathVal(): number { const t = ((this.game.time % CYCLE) + CYCLE) % CYCLE; return 0.5 - 0.5 * Math.cos((t / CYCLE) * Math.PI * 2); }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // start pen: stone slab, gold start line, rust kerbs (one merged mesh)
    part(parts, new THREE.BoxGeometry(12, 0.24, 9), 0x9a958a, CX, GY + 0.12, CZ - 3);
    part(parts, new THREE.BoxGeometry(12, 0.12, 0.7), 0xffd23f, CX, GY + 0.26, CZ - 6.4);
    part(parts, new THREE.BoxGeometry(0.5, 0.35, 9), 0xa44a28, CX - 6.2, GY + 0.2, CZ - 3);
    part(parts, new THREE.BoxGeometry(0.5, 0.35, 9), 0xa44a28, CX + 6.2, GY + 0.2, CZ - 3);
    // gantry: stone feet, rust posts, gold beam and trim
    for (const sx of [-5.6, 5.6]) {
      part(parts, new THREE.BoxGeometry(1.3, 0.6, 1.3), 0x8f8a7e, CX + sx, GY + 0.3, CZ - 7.4);
      part(parts, new THREE.BoxGeometry(0.6, 5.2, 0.6), 0x9a4a2a, CX + sx, GY + 2.9, CZ - 7.4);
      part(parts, new THREE.BoxGeometry(0.8, 0.35, 0.8), 0xffd23f, CX + sx, GY + 5.5, CZ - 7.4);
    }
    part(parts, new THREE.BoxGeometry(12.4, 1.1, 0.6), 0x7d3a20, CX, GY + 5.0, CZ - 7.4);
    part(parts, new THREE.BoxGeometry(12.4, 0.3, 0.66), 0xffd23f, CX, GY + 4.4, CZ - 7.4);
    part(parts, new THREE.BoxGeometry(12.4, 0.3, 0.66), 0xffd23f, CX, GY + 5.6, CZ - 7.4);
    // flag lamp pole (lamp head is a separate mesh so its material can breathe)
    part(parts, new THREE.CylinderGeometry(0.13, 0.18, 3.6, 8), 0x3a3f45, CX - 4.8, GY + 1.8, CZ - 7.4);
    part(parts, new THREE.BoxGeometry(0.7, 0.25, 0.7), 0x8f8a7e, CX - 4.8, GY + 0.12, CZ - 7.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.mergedMesh = mesh; this.live.add(mesh);
    }
    const lampGeo = new THREE.SphereGeometry(0.42, 14, 10);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX - 4.8, GY + 3.85, CZ - 7.4);
    this.live.add(this.lampMesh);
    // PropKit: sign, floodlight, cones (3 props)
    props.add(this.live, 'floodlight', { x: CX - 8.6, y: this.yAt(CX - 8.6, CZ - 3), z: CZ - 3, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.live, 'cones', { x: CX, y: this.yAt(CX, CZ + 4.5), z: CZ + 4.5, rotY: Math.PI / 2, color: 0xff6a1a });
    // the marshal: one breathing ped on the gantry line
    try {
      const m = new CharacterModel(MODELS['man'] ?? MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.35));
      this.marshalY = this.yAt(CX + 4.8, CZ - 7.4);
      m.object.position.set(CX + 4.8, this.marshalY, CZ - 7.4);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.marshal = m; this.live.add(m.object);
    } catch { /* marshal stays absent; lamp and HUD still carry the breath */ }
  }

  private spawnCar(kind: string, x: number, z: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sports', new THREE.Vector3(x, this.yAt(x, z) + 0.9, z), 0, color);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v;
    } catch { return null; }
  }

  private dropCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) {
      try { c.driver = null; c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
    }
    this.cars.length = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.live.visible = true; this.left = RUN_S; this.launches = 0; this.cooldown = 0; this.lurch = 0;
    this.dropCars();
    const a = this.spawnCar('race', CX - 3, CZ - 3.4, 0xffd23f);
    const b = this.spawnCar('sports', CX + 3, CZ - 3.4, 0xa44a28);
    if (a) this.cars.push(a); if (b) this.cars.push(b);
    this.game.bus.emit('mission', { kind: 'start', id: 'country-race-start', text: 'Launch on the marshal exhale - 6 clean launches' });
    this.game.hud.toast('COUNTRY RACE START', 'Watch the lamp: INHALE, HOLD, EXHALE - launch on EXHALE');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'Start over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) { this.live.visible = false; if (this.ring) { this.ring.set(CX, GY + 0.25, CZ, 2); this.ring.setColor(0xffd23f); this.ring.setVisible(true); } return; }
    this.running = false; this.live.visible = false; this.setHud('');
    this.dropCars();
    if (this.ring) { this.ring.set(CX, GY + 0.25, CZ, 2); this.ring.setColor(0xffd23f); this.ring.setVisible(true); }
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'country-race-start' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean marshal start' });
      this.game.hud.toast('START BANKED', `6 clean launches - ${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'country-race-start' });
      this.game.hud.toast('COUNTRY RACE START', why);
    }
  }

  private launch() {
    if (!this.running || this.cooldown > 0) return;
    this.cooldown = 1.4;
    if (this.phase() === 2) {
      this.launches++; this.lurch = 0.9;
      for (const c of this.cars) if (!c.destroyed) { c.input.handbrake = false; c.input.throttle = 1; }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.launches >= NEED) { this.endRun(true, ''); return; }
      this.game.hud.toast(`CLEAN LAUNCH ${this.launches}/${NEED}`, 'Flag down on the exhale - wait for the next breath');
    } else {
      this.left -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('WRONG BREATH', `-10 seconds - ${this.phaseName} is not the exhale`);
      if (this.left <= 0) this.endRun(false, 'Out of time');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const ph = this.phase();
    const exhale = ph === 2;
    if (this.running) {
      if (ph !== this.lastPhase) {
        this.lastPhase = ph; this.phaseName = this.phaseInfo();
        this.lampMat.emissive.setHex(ph === 2 ? 0xffd23f : ph === 1 ? 0xd8582a : 0x8f8a7e);
        this.lampMat.color.setHex(this.lampMat.emissive.getHex());
        if (this.ring) this.ring.setColor(exhale ? 0xffd23f : ph === 1 ? 0xff6a3a : 0xb8b2a2);
      }
      this.lampMat.emissiveIntensity = (exhale ? 1.8 : 0.5) + this.breathVal() * 0.5;
      if (this.lampMesh) { const s = 1 + this.breathVal() * 0.22; this.lampMesh.scale.set(s, s, s); }
      if (this.marshal && this.marshal.object.parent) {
        this.marshal.object.position.y = this.marshalY + this.breathVal() * 0.06;
        this.marshal.update(d);
      }
    }
    if (!this.running) {
      // auto-start every 6 real minutes inside 17:00-22:00
      this.autoIn -= d;
      const h = this.game.gfx.timeOfDay;
      if (this.autoIn <= 0) {
        this.autoIn = AUTO_EVERY;
        if (h >= 17 && h < 22) this.start();
      }
      this.setHud('');
      if (!this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
          (this.game as any).interact?.offer({
            id: 'country-race-start', x: CX, y: GY + 1, z: CZ, r: 12, priority: 3,
            label: `Country race start - launch on the breath - ${PAY.job} dollars`,
            act: () => this.start(),
          });
          this.game.frameBlips.push(this.blip);
        }
      }
      return;
    }
    // live: logic at 10 Hz only; visuals above stay smooth and cheap
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.left -= 0.1; this.cooldown = Math.max(0, this.cooldown - 0.1);
      if (this.lurch > 0) { this.lurch -= 0.1; if (this.lurch <= 0) for (const c of this.cars) if (!c.destroyed) c.input.handbrake = true; }
      if (this.game.dead || this.left <= 0) { this.endRun(false, 'Out of time'); return; }
      this.setHud(`BREATH ${this.launches}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s - ${this.phaseName}${exhale ? ' - FLAG DOWN' : ''}`);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'country-race-launch', x: CX, y: GY + 1, z: CZ, r: 12, priority: 5,
        label: exhale ? `LAUNCH on the exhale ${this.launches}/${NEED}` : `Wait for exhale - ${this.phaseName} ${this.launches}/${NEED}`,
        act: () => this.launch(),
      });
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, launches: this.launches, left: Math.ceil(this.left), phase: this.phaseName, cars: this.cars.length };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; this.dropCars(); }
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    // PropKit and CharacterModel share cached geometries: dispose only ours.
    this.mergedMesh?.geometry.dispose();
    this.lampMesh?.geometry.dispose();
    this.lampMat.dispose();
    delete (this.game as any).countryRaceStart;
  }
}
