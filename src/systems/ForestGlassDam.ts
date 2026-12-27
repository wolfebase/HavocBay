// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -264, CZ = -1143, NEAR = 300;
const RUN_TIME = 180, GOAL = 6, STILL_COST = 10, HEAT_CLEAR = 25;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function box(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = tint(new THREE.BoxGeometry(w, h, d), hex);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}
function cyl(hex: number, rT: number, rB: number, h: number, x: number, y: number, z: number, seg = 10): THREE.BufferGeometry {
  const g = tint(new THREE.CylinderGeometry(rT, rB, h, seg), hex);
  g.translate(x, y, z);
  return g;
}
function merge(parts: THREE.BufferGeometry[], mat: THREE.Material, cast = false): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast; m.receiveShadow = true;
  return m;
}

export class ForestGlassDam implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private disposed = false;
  private gy = 59.4;
  private gate: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x333333, emissive: 0xffc94d, emissiveIntensity: 1.4, roughness: 0.4 });
  private lampOrb: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private live = false;
  private timeLeft = 0;
  private holds = 0;
  private stillHolds = 0;
  private breathing = false;
  private breathAcc = 0;
  private phase = 0;
  private lampState = -1;
  private flashT = 0;

  constructor(private game: Game) {
    (game as any).forestGlassDam = this;
    this.group.name = 'forest-glass-dam';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 59.4 */ }
    this.buildDam();
    this.buildGate();
    this.buildPool();
    this.buildLamp();
    this.buildPed();
    this.buildCar();
    props.add(this.group, 'neon', { x: CX + 1, y: this.gy + 4.2, z: CZ - 4.6, rotY: Math.PI, text: 'DAM', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ - 5, rotY: 0.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ - 5, rotY: -0.5, color: 0xfff2c0 });
    props.add(this.group, 'cones', { x: CX - 8, z: CZ - 8, rotY: 0.3, color: 0xff7722 });
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ - 3.5, scale: 2.2, color: 0x35c8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private buildDam() {
    const stone = mats.std({ vertexColors: true, roughness: 0.9 });
    const parts: THREE.BufferGeometry[] = [];
    // stone base, stepped, along x
    parts.push(box(0x8d8578, 18, 1.2, 2.4, 0, 0.6, 0));
    parts.push(box(0x7a7263, 17, 1.4, 1.8, 0, 1.9, 0));
    parts.push(box(0x9a9384, 16, 1.2, 1.5, 0, 3.2, 0));
    // rust piers either side of the gate opening
    parts.push(box(0x9a5a2e, 1.4, 4.6, 1.6, -3.1, 2.3, 0));
    parts.push(box(0x9a5a2e, 1.4, 4.6, 1.6, 3.1, 2.3, 0));
    // gold trim along the top
    parts.push(box(0xc9a227, 17.4, 0.28, 1.7, 0, 4.62, 0));
    parts.push(box(0xc9a227, 0.5, 0.5, 0.5, -8.4, 4.95, 0));
    parts.push(box(0xc9a227, 0.5, 0.5, 0.5, 8.4, 4.95, 0));
    // bank stones behind the wall (pool rim)
    parts.push(box(0x8d8578, 20, 0.8, 1.2, 0, 0.4, 4.4));
    parts.push(box(0x7a7263, 20, 0.6, 1.0, 0, 0.3, -4.4));
    for (let i = -2; i <= 2; i++) parts.push(cyl(0x6e675c, 0.55, 0.7, 0.9, i * 3.4, 0.45, 5.2, 8));
    const dam = merge(parts, stone, true);
    if (dam) { dam.position.set(CX, this.gy, CZ); this.group.add(dam); }
    // glass panels in the upper wall, one merged mesh
    const glassParts: THREE.BufferGeometry[] = [];
    for (const gx of [-6.5, -4.5, 4.5, 6.5]) glassParts.push(box(0x6aa0c8, 1.6, 1.5, 0.18, gx, 3.9, 0.72));
    const glass = merge(glassParts, mats.std({ color: 0x6aa0c8, roughness: 0.1, transparent: true, opacity: 0.45 }));
    if (glass) { glass.position.set(CX, this.gy, CZ); this.group.add(glass); }
  }

  private buildGate() {
    // local coords: hinge at origin (bottom of the opening), gate swings up / open around x
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(0x9a5a2e, 4.4, 0.3, 0.3, 0, 0.15, 0)); // bottom bar
    parts.push(box(0x9a5a2e, 4.4, 0.3, 0.3, 0, 3.3, 0)); // top bar
    parts.push(box(0xb57a3a, 0.28, 3.6, 0.28, -2.1, 1.8, 0));
    parts.push(box(0xb57a3a, 0.28, 3.6, 0.28, 0, 1.8, 0));
    parts.push(box(0xb57a3a, 0.28, 3.6, 0.28, 2.1, 1.8, 0));
    parts.push(box(0x8fb8d8, 4.0, 2.9, 0.12, 0, 1.8, -0.05)); // pale gate pane
    parts.push(box(0xc9a227, 4.6, 0.18, 0.4, 0, 3.55, 0)); // gold cap
    parts.push(cyl(0x6e3f1f, 0.14, 0.14, 1.0, -2.1, 3.9, 0, 8)); // winch posts
    parts.push(cyl(0x6e3f1f, 0.14, 0.14, 1.0, 2.1, 3.9, 0, 8));
    const gate = merge(parts, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
    if (!gate) return;
    gate.position.set(CX, this.gy + 0.6, CZ + 0.15);
    gate.castShadow = false;
    this.group.add(gate);
    this.gate = gate;
  }

  private buildPool() {
    const water = new THREE.Mesh(new THREE.BoxGeometry(15, 0.25, 6.5), mats.basic({ color: 0x2f8fc8, transparent: true, opacity: 0.85 }));
    water.position.set(CX, this.gy + 1.05, CZ + 4.6);
    water.receiveShadow = true;
    this.group.add(water);
    const fall = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.9, 0.5), mats.basic({ color: 0x9fd8f0, transparent: true, opacity: 0.7 }));
    fall.position.set(CX, this.gy + 0.9, CZ + 0.6);
    this.group.add(fall);
  }

  private buildLamp() {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8), mats.std({ color: 0x4a4a4e, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX - 3.4, this.gy + 1.3, CZ - 3.2);
    this.group.add(pole);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 9), this.lampMat);
    orb.position.set(CX - 3.4, this.gy + 2.75, CZ - 3.2);
    this.group.add(orb);
    this.lampOrb = orb;
  }

  private buildPed() {
    try {
      const m = new CharacterModel(MODELS['man'] ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CX - 2.2, this.gy, CZ - 2.4);
      m.object.rotation.y = 0.7;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 12, this.gy + 0.9, CZ + 9), -0.6, 0xc9a227);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.live; }
  start() { this.begin(); }
  stop(ok = false) { this.end(ok); }

  private begin() {
    if (this.live) return;
    if (!charge(this.game, PAY.petty, 'glass dam hold')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.timeLeft = RUN_TIME; this.holds = 0; this.stillHolds = 0; this.breathAcc = 0; this.flashT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'forest-glass-dam', text: 'Hold the sluice gate only while it breathes' });
    this.game.hud.toast('GLASS DAM', `Hold ${GOAL} times on the breath - ${RUN_TIME} seconds`);
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    if (this.holds >= GOAL) this.game.bus.emit('mission', { kind: 'pass', id: 'forest-glass-dam' });
    else if (ok) this.game.bus.emit('mission', { kind: 'fail', id: 'forest-glass-dam' });
    this.setLamp(2); this.lampState = 2;
    this.setHud('');
  }

  private finish() {
    if (this.holds < GOAL) { this.game.hud.toast('DAM FAILED', `${this.holds}/${GOAL} holds - try again`); this.end(true); return; }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'glass dam hold' });
    if (this.stillHolds === 0) {
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - HEAT_CLEAR);
      this.game.hud.toast('CLEAN DAM', `+${PAY.gig} dollars, ${HEAT_CLEAR} heat cleared`);
    } else {
      this.game.hud.toast('DAM HELD', `+${PAY.gig} dollars - ${this.stillHolds} still hold${this.stillHolds > 1 ? 's' : ''}`);
    }
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.end(false);
  }

  private hold() {
    if (!this.live) return;
    this.holds++;
    if (this.breathing) {
      this.setLamp(1); this.flashT = 0.6;
      this.game.hud.toast('ON THE BREATH', `${this.holds}/${GOAL} holds`);
      this.audio('/assets/audio/kenney-interface-sounds/drop_002.ogg');
    } else {
      this.stillHolds++; this.timeLeft -= STILL_COST; this.setLamp(0); this.flashT = 0.6;
      this.game.hud.toast('GATE STILL!', `-${STILL_COST} seconds, ${this.holds}/${GOAL} holds`);
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg');
    }
    if (this.holds >= GOAL) this.finish();
  }

  // 10 Hz while live: the gate "breathes" when it is mid-travel, still when near an end of the swing.
  private breathCheck() {
    const w = (this.game as any).weather;
    const wind = Math.hypot(w?.wind?.x ?? 1.5, w?.wind?.z ?? 0.8);
    this.phase += 0.1 * (1.5 + Math.min(1, wind * 0.06));
    const open = 0.5 + 0.5 * Math.sin(this.phase);
    const speed = Math.abs(Math.cos(this.phase));
    this.breathing = speed > 0.35 && open > 0.22 && open < 0.88;
    if (this.flashT <= 0) this.setLamp(this.breathing ? 1 : 0);
  }

  private setLamp(state: number) {
    if (state === this.lampState && this.flashT <= 0) return;
    this.lampState = state;
    if (state === 1) { this.lampMat.emissive.setHex(0x51ff7a); this.lampMat.emissiveIntensity = 1.9; }
    else if (state === 0) { this.lampMat.emissive.setHex(0xff4433); this.lampMat.emissiveIntensity = 0.9; }
    else { this.lampMat.emissive.setHex(0xffc94d); this.lampMat.emissiveIntensity = 1.4; }
  }

  private audio(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const nearPlayer = pd2 < 49 && !this.game.player.vehicle && !this.game.dead;

    // gate breathes always when on camera, so the show spot sees life before any run
    if (this.gate) {
      const t = this.live ? this.phase : this.game.time * 0.55;
      const open = 0.5 + 0.5 * Math.sin(t);
      this.gate.rotation.x = -open * 1.15;
    }
    if (this.lampOrb && this.flashT > 0) { this.flashT -= d; if (this.flashT <= 0 && this.live) this.setLamp(this.breathing ? 1 : 0); }

    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(); }
      else {
        this.breathAcc += d;
        if (this.breathAcc >= 0.1) { this.breathAcc = 0; this.breathCheck(); }
        if (nearPlayer) {
          (this.game as any).interact?.offer({
            id: 'forest-glass-dam-hold', x: CX, y: this.gy + 1, z: CZ - 3.5, r: 7, priority: 4,
            label: this.breathing ? 'Hold the gate - BREATHING' : 'Hold the gate - still, -10 seconds',
            act: () => this.hold(),
          });
        }
        this.setHud(this.breathing ? `BREATHING! Hold now - ${this.holds}/${GOAL}, ${Math.ceil(this.timeLeft)}s` : `DAM - wait for the breath - ${this.holds}/${GOAL}, ${Math.ceil(this.timeLeft)}s`);
        this.game.frameBlips.push(this.blip);
      }
    } else {
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'forest-glass-dam-start', x: CX, y: this.gy + 1, z: CZ - 3.5, r: 6, priority: 3,
          label: `Hold the glass dam - ${PAY.petty} dollars`,
          act: () => this.begin(),
        });
      }
      this.setHud('');
    }
    if (this.ped && pd2 < 144 * 144) this.ped.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, breathing: this.breathing, holds: this.holds, stillHolds: this.stillHolds, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).forestGlassDam;
  }
}
