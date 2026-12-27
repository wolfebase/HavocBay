import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { BeltGround } from '../world/BeltGround';

const CX = 328, CZ = 536;
const NEAR = 400;
const OPEN_FROM = 6, OPEN_TO = 12;
const RUN_S = 240;
const LIFT_CYCLE = 20, LIFT_GROUND = 14;
const HOLD_S = 1.5;
const LIFT_H = 16, LIFT_DRIFT = 18;
const GUARD_SPEED = 3.2;

const CRATES: { x: number; z: number }[] = [
  { x: CX - 22, z: CZ - 14 },
  { x: CX + 24, z: CZ - 10 },
  { x: CX - 20, z: CZ + 20 },
  { x: CX + 22, z: CZ + 22 },
];
const GUARD_WPS: [number, number][] = [[CX - 30, CZ - 26], [CX + 30, CZ - 26], [CX + 30, CZ + 26], [CX - 30, CZ + 26]];

interface Crate {
  idx: number; x: number; z: number; mesh: THREE.Mesh;
  hooked: boolean; loaded: boolean; hookT: number;
}

export class CargoPlaneAirlift implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [339, 2, 503.5, 327, 2, 537];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private planeGroup = new THREE.Group();
  private disposed = false;
  private gy = 0;
  private state: 'idle' | 'running' | 'done' = 'idle';
  private t = 0;
  private cycle = 0;
  private wasLifting = false;
  private hookedCount = 0;
  private crates: Crate[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private bandGeos: THREE.BufferGeometry[] = [];
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private catchCd = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private ring: InstHandle;
  private targetRing: InstHandle;
  private beacon: InstHandle;
  private beaconMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private timer = 0;
  private _hookTarget = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).cargoPlaneAirlift = this;
    this.group.name = 'cargo-plane-airlift';
    this.planeGroup.name = 'airlift-plane';
    this.group.add(this.planeGroup);
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0, y); } catch { /* flat fallback */ }
    this.buildStatic();
    this.buildPlane();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 10, color: 0xffd23f, owner: this.group });
    this.beacon = inst.add('beam', { x: CX, y: this.gy, z: CZ, sy: 30, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CRATES[0].x, y: this.gy + 0.06, z: CRATES[0].z, scale: 4, color: 0xffd23f, owner: this.group });
    this.targetRing.setVisible(false);
    this.beaconMat = mats.unique({ color: 0xff4040, emissive: 0xff2222, emissiveIntensity: 2 });
    this.myMats.push(this.beaconMat);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cargo-airlift', name: 'CARGO AIRLIFT', glyph: 'A', bg: '#b8862e',
      rows: () => [
        { t: 'Morning Airlift', s: this.state === 'running' ? `Hooked ${this.hookedCount}/4 - plane lifts every 20s` : `Open ${OPEN_FROM}:00-${OPEN_TO}:00 at the apron`, c: '#ffd23f' },
        { t: 'Start an airlift', s: `${PAY.heist} dollars for 4 crates`, act: () => this.start() },
      ],
    });
    this.buildPropBlades();
    this.belt = new BeltGround(game.gfx.scene, { name: 'AIRSTRIP', x0: 293, x1: 360, z0: 507, z1: 566, hole: [302, 354, 516, 556], gate: ['n', 326.5], path: [[326.5, 505.6]], floor: 'boards', edge: 'rope', trees: [[364, 564], [318, 570], [336, 570], [296, 570]], tree: 'bush', people: [[325, 509, 0.1], [328, 509, -1.6], [319, 508, 0.3], [334, 508, -1.6]] });
  }

  private buildPropBlades() {
    const parts: THREE.BufferGeometry[] = [], x = 320, z = 511, gy = this.groundY(x, z);
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(this.tint(g.toNonIndexed(), hex));
    push(new THREE.CylinderGeometry(0.12, 0.16, 2.6, 9).translate(x, gy + 1.3, z), 0x6b4a33);
    push(new THREE.BoxGeometry(0.7, 0.18, 0.7).translate(x, gy + 0.09, z), 0x8a5a2b);
    push(new THREE.SphereGeometry(0.26, 12, 9).translate(x, gy + 2.55, z), 0x3a4048);
    const angles = [0, 1.1, 2.4, 3.6];
    angles.forEach((a, i) => {
      const y = gy + 2.55 + (i % 2 ? 0.12 : -0.05);
      const blade = new THREE.BoxGeometry(0.34, 0.07, 1.25).translate(0, 0, 0.72);
      blade.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a));
      blade.translate(x, y, z); parts.push(this.tint(blade.toNonIndexed(), 0xefe4cc));
      const tip = new THREE.BoxGeometry(0.36, 0.08, 0.32).translate(0, 0, 1.38);
      tip.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a));
      tip.translate(x, y, z); parts.push(this.tint(tip.toNonIndexed(), 0x8a1f1f));
    });
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.1 }));
    mesh.name = 'airstrip-prop-blades'; mesh.castShadow = false;
    this.group.add(mesh);
  }

  private tint(g: THREE.BufferGeometry, hex: number) {
    const c = new THREE.Color(hex);
    const n = (g.attributes.position.count ?? 0) * 3;
    const arr = new Float32Array(n);
    for (let i = 0; i < arr.length; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
      g.translate(x, y, z);
      parts.push(this.tint(g, hex));
    };
    add(52, 0.25, 40, CX, this.gy + 0.12, CZ, 0x555b64); // apron, south of the last street (z 492)
    add(44, 0.12, 32, CX, this.gy + 0.26, CZ, 0x43484f);
    add(6, 1.4, 4.5, CX - 28, this.gy + 0.7, CZ - 18, 0x6d7680, 0.3); // west side of the apron
    add(4, 1.1, 3.2, CX - 26, this.gy + 2.0, CZ - 18, 0x5a6b4a, 0.3);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      add(0.35, 7, 0.35, CX + Math.cos(a) * 28, this.gy + 3.5, CZ + Math.sin(a) * 28, 0x8a8f96);
      add(1.1, 0.25, 1.1, CX + Math.cos(a) * 28, this.gy + 7.1, CZ + Math.sin(a) * 28, 0xffe08a);
    }
    add(1.6, 1.1, 0.3, CX - 8, this.gy + 0.55, CZ - 4, 0xffd23f);
    add(1.6, 1.1, 0.3, CX + 8, this.gy + 0.55, CZ - 4, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(this.tint(g, hex));
    };
    add(3.6, 3.6, 21, 0, 2.2, 0, 0x9aa2ab);
    add(2.7, 2.5, 3.4, 0, 2.5, 11.6, 0xd8dee6);
    add(26, 0.55, 3.8, 0, 2.9, 1, 0x6d7680);
    add(10, 0.5, 2.6, 0, 3.2, -9.5, 0x6d7680);
    add(0.5, 3.4, 3.1, 0, 3.4, -9.8, 0xd8453c);
    add(1.6, 1.6, 4.6, -13.5, 2.9, 1, 0x4a525c);
    add(1.6, 1.6, 4.6, 13.5, 2.9, 1, 0x4a525c);
    add(2.7, 2.7, 0.3, 0, 1.9, 2.2, 0xffd23f);
    add(0.5, 3.6, 0.5, -1.1, 0.4, 0, 0x33383f);
    add(0.5, 3.6, 0.5, 1.1, 0.4, 0, 0x33383f);
    add(0.4, 0.4, 0.4, 0, -0.2, 0, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
    mesh.castShadow = false;
    this.planeGroup.add(mesh);
    const lampGeo = new THREE.SphereGeometry(0.45, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.beaconMat);
    lamp.position.set(0, 5.4, -1);
    this.planeGroup.add(lamp);
    this.planeGroup.position.set(CX, this.gy, CZ);
    this.planeGroup.rotation.y = Math.PI / 2;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(0, y); } catch { /* flat */ }
    return this.gy;
  }

  private audio(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }

  private spawnCrates() {
    this.clearCrates();
    this.crateGeo = new THREE.BoxGeometry(2.2, 2.2, 2.2).toNonIndexed();
    const mat = mats.std({ color: 0xb5893c, roughness: 0.8 });
    const strap = mats.std({ color: 0x2e3a2a, roughness: 0.9 });
    for (let i = 0; i < CRATES.length; i++) {
      const mesh = new THREE.Mesh(this.crateGeo, mat);
      mesh.position.set(CRATES[i].x, this.groundY(CRATES[i].x, CRATES[i].z) + 1.1, CRATES[i].z);
      mesh.castShadow = false;
      const band = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.35, 2.3).toNonIndexed(), strap);
      band.position.y = 0;
      mesh.add(band);
      this.bandGeos.push(band.geometry);
      this.group.add(mesh);
      this.crates.push({ idx: i, x: CRATES[i].x, z: CRATES[i].z, mesh, hooked: false, loaded: false, hookT: 0 });
    }
  }

  private clearCrates() {
    for (const c of this.crates) this.group.remove(c.mesh);
    this.crates = [];
    for (const g of this.bandGeos) g.dispose();
    this.bandGeos = [];
    if (this.crateGeo) { this.crateGeo.dispose(); this.crateGeo = null; }
  }

  private spawnGuard() {
    this.clearGuard();
    try {
      const g = new CharacterModel(MODELS.man);
      g.applyLook(randomLook('police', false, () => 0.35));
      g.object.position.set(GUARD_WPS[0][0], this.groundY(GUARD_WPS[0][0], GUARD_WPS[0][1]), GUARD_WPS[0][1]);
      g.whenReady.then(() => { if (!this.disposed && this.guard === g) g.play('walk', 0); }).catch(() => {});
      this.group.add(g.object);
      this.guard = g;
      this.guardWp = 1;
    } catch { /* no guard this run */ }
  }

  private clearGuard() {
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
  }

  private start() {
    if (this.state !== 'idle' || this.game.dead || !this.open()) return;
    this.state = 'running';
    this.t = 0; this.cycle = 0; this.wasLifting = false; this.hookedCount = 0; this.catchCd = 0;
    this.spawnCrates();
    this.spawnGuard();
    this.targetRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'cargo-plane-airlift', text: 'Hook 4 crates to the cargo plane' });
    this.game.wanted?.addHeat(50);
    this.game.hud.toast('Airlift started!', 'Hook all 4 crates before the clock runs out');
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
  }

  private end(ok: boolean) {
    if (this.state === 'idle') return;
    this.state = 'done';
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cargo-plane-airlift' });
    this.clearCrates();
    this.clearGuard();
    this.targetRing.setVisible(false);
    this.setHud('');
    this.timer = window.setTimeout(() => { if (!this.disposed && this.state === 'done') this.state = 'idle'; }, 4000);
  }

  private hook(crate: Crate) {
    if (this.state !== 'running' || crate.hooked || this.crates[this.hookedCount] !== crate) return;
    crate.hooked = true;
    crate.hookT = 0;
    this.hookedCount++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'hooked cargo crate' });
    const lifting = this.cycle >= LIFT_GROUND;
    if (lifting) {
      this.t += 10;
      this.game.hud.toast('MID-LIFT HOOK!', 'The plane bucked - minus 10 seconds');
      this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', crate.x, crate.z);
    } else {
      this.game.hud.toast(`CRATE ${this.hookedCount} HOOKED`, `+${PAY.petty} dollars`);
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', crate.x, crate.z);
    }
    this.game.wanted?.addHeat(15);
    if (this.hookedCount >= 4) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cargo plane airlift heist' });
      this.game.wanted?.addHeat(80);
      this.game.hud.toast('Airlift complete!', `+${PAY.heist} dollars banked`);
      this.audio('/assets/audio/kenney-interface-sounds/drop_001.ogg', CX, CZ);
      this.end(true);
    }
  }

  private updatePlane(dt: number) {
    const lifting = this.cycle >= LIFT_GROUND;
    const liftT = lifting ? (this.cycle - LIFT_GROUND) / (LIFT_CYCLE - LIFT_GROUND) : 0;
    const arc = lifting ? Math.sin(Math.min(1, liftT) * Math.PI) : 0;
    this.planeGroup.position.set(CX + arc * LIFT_DRIFT, this.gy + arc * LIFT_H, CZ);
    this.planeGroup.rotation.y = Math.PI / 2;
    this.planeGroup.rotation.z = lifting ? -0.06 * Math.sin(liftT * Math.PI * 2) : 0;
    this.beaconMat.emissiveIntensity = 1.2 + Math.sin(this.t * 6) * 1.2;
    if (lifting && !this.wasLifting) this.audio('/assets/audio/kenney-interface-sounds/drop_001.ogg', CX, CZ);
    if (!lifting && this.wasLifting) {
      for (const c of this.crates) if (c.hooked && !c.loaded) { c.loaded = true; c.mesh.visible = false; }
    }
    this.wasLifting = lifting;
  }

  private updateCrates(dt: number) {
    for (const c of this.crates) {
      if (!c.hooked || c.loaded) continue;
      c.hookT += dt;
      const target = this._hookTarget.set(
        this.planeGroup.position.x - Math.cos(this.planeGroup.rotation.y) * 2,
        this.planeGroup.position.y - 1.2,
        this.planeGroup.position.z - Math.sin(this.planeGroup.rotation.y) * 2,
      );
      const k = Math.min(1, c.hookT / 0.6);
      c.mesh.position.lerp(target, k * 0.35 + 0.05);
      if (k >= 1) c.mesh.position.copy(target);
    }
    const next = this.crates[this.hookedCount];
    if (next && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `airlift-hook-${next.idx}`, x: next.x, y: 1, z: next.z, r: 4, priority: 6, hold: HOLD_S,
          label: `Hook crate ${next.idx + 1} of 4 - ${PAY.petty} dollars`,
          act: () => this.hook(next),
        });
      }
    }
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    if (this.catchCd > 0) this.catchCd -= dt;
    const [wx, wz] = GUARD_WPS[this.guardWp];
    const pos = g.object.position;
    const dx = wx - pos.x, dz = wz - pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 2.5) {
      this.guardWp = (this.guardWp + 1) % GUARD_WPS.length;
      return;
    }
    pos.x += (dx / d) * GUARD_SPEED * dt;
    pos.z += (dz / d) * GUARD_SPEED * dt;
    pos.y = this.groundY(pos.x, pos.z);
    g.object.rotation.y = Math.atan2(dx, dz);
    try { g.update(dt); } catch { /* model still loading */ }
    if (this.state === 'running' && this.catchCd <= 0 && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 < 9) {
        this.t += 10;
        this.catchCd = 6;
        this.guardWp = (this.guardWp + 2) % GUARD_WPS.length;
        this.game.wanted?.addHeat(40);
        this.game.hud.toast('CAUGHT BY THE GUARD!', 'Minus 10 seconds - keep clear');
        this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', pos.x, pos.z);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    this.ring.setColor(this.state === 'running' ? 0xffd23f : this.open() ? 0x38c8ff : 0x666666);
    this.beacon.setColor(this.state === 'running' ? 0xffd23f : this.open() ? 0x38c8ff : 0x333333);
    if (this.state === 'idle') {
      if (pd2 < 49 && !this.game.player.vehicle && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'cargo-plane-airlift-start', x: CX, y: 1, z: CZ, r: 7, priority: 5,
            label: `Start airlift - ${PAY.heist} dollars for 4 crates`,
            act: () => this.start(),
          });
        } else {
          this.setHud(`Airlift closed - runs ${OPEN_FROM}:00-${OPEN_TO}:00`);
        }
      } else this.setHud('');
      if (pd2 < 4900) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#38c8ff' : '#888888'; this.game.frameBlips.push(this.blip); }
      return;
    }
    if (this.state === 'done') { this.setHud(''); return; }
    this.t += dt;
    this.cycle += dt;
    if (this.cycle >= LIFT_CYCLE) this.cycle -= LIFT_CYCLE;
    if (this.t >= RUN_S) {
      this.game.hud.toast('Airlift window closed', 'The plane left without your crates');
      this.end(false);
      return;
    }
    const next = this.crates[this.hookedCount];
    if (next) {
      this.targetRing.set(next.x, this.gy + 0.06, next.z, 4);
      this.targetRing.setVisible(true);
      this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }
    this.updatePlane(dt);
    this.updateCrates(dt);
    this.updateGuard(dt);
    const left = Math.max(0, Math.ceil(RUN_S - this.t));
    this.setHud(`CRATES ${this.hookedCount}/4 HOOKED - ${this.cycle >= LIFT_GROUND ? 'PLANE LIFTING!' : 'Plane grounded'} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.state === 'running'; }

  debug() {
    return { active: this.state === 'running', visible: this.group.visible, state: this.state, hooked: this.hookedCount, lifting: this.state === 'running' && this.cycle >= LIFT_GROUND };
  }

  dispose() {
    this.disposed = true;
    this.belt?.dispose(); this.belt = null;
    window.clearTimeout(this.timer);
    this.clearCrates();
    this.clearGuard();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove(); this.targetRing.remove(); this.beacon.remove();
    this.hud?.remove();
    delete (this.game as any).cargoPlaneAirlift;
  }
}
