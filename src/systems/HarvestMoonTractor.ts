/**
 * Harvest Moon Tractor - the moon is the engine.
 * A timber field front with a gold MOON neon and one moon dial on a pull rail.
 * Start (PAY.petty) opens a 150 s Rise Pull and spawns one real tractor.
 * Tap to pull only while the dial rises (first half of its 24 s sweep);
 * a pull while it sets costs 10 s. 6 clean pulls bank PAY.job.
 * The tractor exists only while a pull is live; at rest only the MOON
 * sign, the front and one ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 140, CZ = -2190;
const GY = 86;
const NEAR = 300;
const RUN_S = 150;
const NEED = 6;
const DIAL_PERIOD = 24;
const SET_COST = 10;
const COOLDOWN = 2;
const FRONT_Z = CZ - 11;
const RAIL_X = CX + 4;
const TRACTOR_Z0 = CZ + 8;
const START = { x: RAIL_X, z: CZ + 9 };
const DIAL = { x: CX, y: 3.4, z: FRONT_Z - 0.7 };
const CAR_KIND = 'tractor' in VEHICLE_SPECS ? 'tractor' : ('van' in VEHICLE_SPECS ? 'van' : 'sedan');

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const _v = new THREE.Vector3();

export class HarvestMoonTractor implements System {
  static anchor = { x: CX, z: CZ, r: 52 };
  private group = new THREE.Group();
  private disposed = false;
  private base = GY;
  private active = false;
  private pulls = 0;
  private timeLeft = RUN_S;
  private cooldown = 0;
  private tractorZ = TRACTOR_Z0;
  private tractor: Vehicle | null = null;
  private hand: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial;
  private frontMat: THREE.MeshStandardMaterial;
  private ring!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRising = false;
  private lastPhase = -1;

  constructor(private game: Game) {
    (game as any).harvestMoonTractor = this;
    this.group.name = 'harvest-moon-tractor';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* fallback */ }
    this.frontMat = mats.std({ vertexColors: true, roughness: 0.85 });
    this.glowMat = mats.unique({ color: 0xffe9a8, roughness: 0.4, emissive: 0xffd23f, emissiveIntensity: 1 });
    this.buildFront();
    props.add(this.group, 'neon', { x: CX, y: this.base + 5.1, z: FRONT_Z - 0.4, rotY: Math.PI, text: 'MOON', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 9, y: this.base, z: CZ - 8, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 10, y: this.base, z: CZ - 6, rotY: Math.PI, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 9, y: this.base, z: CZ - 2, rotY: 0.3, color: 0xb85a30 });
    props.add(this.group, 'cones', { x: CX + 9, y: this.base, z: CZ + 2, rotY: Math.PI / 2, color: 0xd86a2a });
    props.add(this.group, 'stall', { x: CX - 10, y: this.base, z: CZ + 4, rotY: 0.25, text: 'MOON HAY', color: 0xffd23f });
    this.ring = inst.add('ring', { x: START.x, y: this.base + 0.06, z: START.z, scale: 2.8, color: 0xffd23f, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
  }

  private buildFront() {
    const b = this.base, p: THREE.BufferGeometry[] = [];
    // Stone slab + timber front (north face toward the show camera).
    p.push(part(new THREE.BoxGeometry(20, 0.25, 3.4), CX, b + 0.12, FRONT_Z, 0, 0, 0, 0x8a8578));
    p.push(part(new THREE.BoxGeometry(18, 2.2, 1.1), CX, b + 1.1, FRONT_Z, 0, 0, 0, 0x7a5a34));
    p.push(part(new THREE.BoxGeometry(18.4, 0.35, 1.3), CX, b + 2.35, FRONT_Z, 0, 0, 0, 0x5a3f22));
    p.push(part(new THREE.BoxGeometry(18.4, 0.3, 1.3), CX, b + 0.2, FRONT_Z, 0, 0, 0, 0x8f8a7a));
    for (let i = 0; i < 5; i++) p.push(part(new THREE.BoxGeometry(0.45, 2.2, 1.25), CX - 8 + i * 4, b + 1.1, FRONT_Z, 0, 0, 0, 0x9a7242));
    // Pitched roof, rust trim, gold cornice.
    p.push(part(new THREE.BoxGeometry(19.5, 0.18, 3.6), CX - 2.2, b + 3.9, FRONT_Z + 0.4, 0.5, 0, 0, 0xb85a30));
    p.push(part(new THREE.BoxGeometry(19.5, 0.18, 3.6), CX + 2.2, b + 3.9, FRONT_Z - 0.4, -0.5, 0, 0, 0xa34e28));
    p.push(part(new THREE.BoxGeometry(19.8, 0.25, 1.6), CX, b + 4.35, FRONT_Z, 0, 0, 0, 0xd8b64a));
    // Door + windows on the north face.
    p.push(part(new THREE.BoxGeometry(1.5, 2.2, 0.15), CX - 6, b + 1.1, FRONT_Z - 0.6, 0, 0, 0, 0x3a2a18));
    p.push(part(new THREE.BoxGeometry(1.9, 1.1, 0.15), CX + 6.5, b + 1.6, FRONT_Z - 0.6, 0, 0, 0, 0x2a3438));
    p.push(part(new THREE.BoxGeometry(1.9, 0.16, 0.2), CX + 6.5, b + 2.25, FRONT_Z - 0.62, 0, 0, 0, 0xd8b64a));
    // Moon dial: dark disc, gold rim, tick ring, crescent moon.
    const dz = FRONT_Z - 0.7;
    p.push(part(new THREE.CylinderGeometry(1.75, 1.75, 0.22, 28), CX, b + DIAL.y, dz, Math.PI / 2, 0, 0, 0x2a2620));
    p.push(part(new THREE.TorusGeometry(1.75, 0.12, 8, 28), CX, b + DIAL.y, dz - 0.12, 0, 0, 0, 0xd8b64a));
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2;
      p.push(part(new THREE.BoxGeometry(0.12, 0.35, 0.1), CX + Math.cos(a) * 1.45, b + DIAL.y + Math.sin(a) * 1.45, dz - 0.14, 0, 0, -a + Math.PI / 2, i % 2 ? 0xd8b64a : 0xb85a30));
    }
    p.push(part(new THREE.SphereGeometry(0.55, 12, 8), CX + 0.45, b + DIAL.y + 0.4, dz - 0.2, 0, 0, 0, 0xffe9a8));
    p.push(part(new THREE.SphereGeometry(0.5, 12, 8), CX + 0.65, b + DIAL.y + 0.5, dz - 0.22, 0, 0, 0, 0x2a2620));
    // Dial posts down to the slab.
    p.push(part(new THREE.BoxGeometry(0.35, 1.8, 0.35), CX - 1.6, b + 0.9, dz, 0, 0, 0, 0x5a3f22));
    p.push(part(new THREE.BoxGeometry(0.35, 1.8, 0.35), CX + 1.6, b + 0.9, dz, 0, 0, 0, 0x5a3f22));
    // Pull rail: posts, bar, chain links and gold end plates, south from the front.
    for (let i = 0; i < 5; i++) {
      const z = FRONT_Z + 3 + i * 4.5;
      p.push(part(new THREE.BoxGeometry(0.3, 1.15, 0.3), RAIL_X, b + 0.57, z, 0, 0, 0, 0x6e5230));
      p.push(part(new THREE.BoxGeometry(0.6, 0.14, 0.6), RAIL_X, b + 1.2, z, 0, 0, 0, 0x8a6a3e));
    }
    p.push(part(new THREE.BoxGeometry(0.22, 0.22, 21), RAIL_X, b + 1.15, CZ + 1, 0, 0, 0, 0x4a4744));
    for (let i = 0; i < 8; i++) p.push(part(new THREE.TorusGeometry(0.16, 0.045, 6, 10), RAIL_X - 0.45, b + 1.15, FRONT_Z + 2 + i * 2.6, 0, Math.PI / 2, 0, 0xd8b64a));
    p.push(part(new THREE.BoxGeometry(0.9, 0.5, 0.9), RAIL_X, b + 1.15, FRONT_Z + 1.6, 0, 0, 0, 0xd8b64a));
    p.push(part(new THREE.BoxGeometry(0.9, 0.5, 0.9), RAIL_X, b + 1.15, CZ + 10.5, 0, 0, 0, 0xb85a30));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.frontMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Moving hand on the unique emissive material, plus the front lamp on the same material.
    const handGeo = new THREE.BoxGeometry(0.18, 1.4, 0.08);
    handGeo.translate(0, 0.65, 0);
    this.myGeos.push(handGeo);
    this.hand = new THREE.Mesh(handGeo, this.glowMat);
    this.hand.position.set(DIAL.x, b + DIAL.y, dz - 0.2);
    this.hand.castShadow = false;
    this.group.add(this.hand);
    const lampGeo = new THREE.BoxGeometry(0.55, 0.35, 0.15);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.position.set(CX - 6, b + 2.75, FRONT_Z - 0.62);
    this.group.add(lamp);
  }

  private dialPhase() {
    return ((this.game.time % DIAL_PERIOD) + DIAL_PERIOD) % DIAL_PERIOD / DIAL_PERIOD;
  }
  private rising() { return this.dialPhase() < 0.5; }

  private spawnTractor() {
    if (this.tractor && !this.tractor.destroyed) return;
    try {
      this.tractor = this.game.spawnVehicle(CAR_KIND, _v.set(RAIL_X, this.base + 1, this.tractorZ), Math.PI, 0xb85a30);
      this.tractor.input.handbrake = true;
    } catch { this.tractor = null; }
  }
  private despawnTractor() {
    if (this.tractor && !this.tractor.destroyed && this.game.player.vehicle !== this.tractor) {
      try { this.game.removeVehicle(this.tractor); } catch { /* already gone */ }
    }
    this.tractor = null;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'harvest moon rise pull')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start`);
      return;
    }
    this.active = true; this.pulls = 0; this.timeLeft = RUN_S; this.cooldown = 0;
    this.tractorZ = TRACTOR_Z0;
    this.spawnTractor();
    this.game.bus.emit('mission', { kind: 'start', id: 'harvest-moon-tractor', text: 'Pull 6 times while the moon dial rises' });
    this.game.hud.toast('RISE PULL LIVE', `6 pulls on the rise pay ${PAY.job} dollars - never at the set`);
    this.sound('confirmation_001.ogg');
  }
  stop() { if (this.active) this.finish(false, 'Pull called off'); }
  cancel() { this.stop(); }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.despawnTractor();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'harvest-moon-tractor' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'harvest moon rise pull' });
      this.game.hud.toast('FIELD BANKED', `+${PAY.job} dollars - pulled on the rise`);
      this.sound('bong_001.ogg', 0.7);
    } else this.game.hud.toast('PULL ENDED', why);
  }

  private pull() {
    if (!this.active || this.cooldown > 0) return;
    this.cooldown = COOLDOWN;
    if (this.rising()) {
      this.pulls++;
      this.tractorZ = Math.max(FRONT_Z + 2, this.tractorZ - 2.5);
      if (this.tractor && !this.tractor.destroyed && this.game.player.vehicle !== this.tractor) {
        try {
          this.tractor.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          this.tractor.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          this.tractor.body.setTranslation({ x: RAIL_X, y: this.base + 1, z: this.tractorZ }, true);
        } catch { /* physics busy */ }
      }
      this.game.hud.toast(`CLEAN PULL ${this.pulls}/${NEED}`, 'On the rise - the tractor pulls');
      this.sound('confirmation_001.ogg');
      if (this.pulls >= NEED) this.finish(true, '');
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - SET_COST);
      this.game.hud.toast('SETTING PULL', `The dial is falling - -${SET_COST} s. Wait for the rise.`);
      this.sound('back_001.ogg');
    }
  }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, this.base + 1, CZ) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const phase = this.dialPhase();
    const rising = phase < 0.5;
    if (this.hand) this.hand.rotation.z = -phase * Math.PI * 2;
    if (rising !== this.lastRising || Math.floor(phase * 20) !== this.lastPhase) {
      this.lastRising = rising; this.lastPhase = Math.floor(phase * 20);
      this.glowMat.emissiveIntensity = rising ? 1.9 : 0.3;
    }
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) this.finish(false, 'Time up - the moon set');
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.disposed && !this.game.dead && !this.game.player.vehicle) {
      if (!this.active && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'harvest-moon-start', x: START.x, y: this.base + 1, z: START.z, r: 5, priority: 3,
          label: `Start the rise pull - ${PAY.petty} dollars, 6 clean pulls pay ${PAY.job} dollars`, act: () => this.start(),
        });
      } else if (this.active && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'harvest-moon-stop', x: START.x, y: this.base + 1, z: START.z, r: 5, priority: 3,
          label: 'Stop the pull', act: () => this.stop(),
        });
      }
      if (this.active && (p.x - RAIL_X) ** 2 + (p.z - this.tractorZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'harvest-moon-pull', x: RAIL_X, y: this.base + 1, z: this.tractorZ, r: 6, priority: 5,
          label: rising ? `Pull ${this.pulls + 1}/${NEED} - dial on the rise` : `Pull ${this.pulls + 1}/${NEED} - dial setting -${SET_COST} s`, act: () => this.pull(),
        });
      }
    }
    if (this.active) this.setHud(`RISE PULL ${this.pulls}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - dial ${rising ? 'RISING' : 'setting'}`);
    else this.setHud('');
  }

  debug() {
    const phase = this.dialPhase();
    return { active: this.active, visible: this.group.visible, pulls: this.pulls,
      rising: phase < 0.5, phase: Math.round(phase * 100) / 100,
      timeLeft: Math.round(Math.max(0, this.timeLeft)), tractor: !!this.tractor && !this.tractor.destroyed };
  }
  busy(): boolean { return this.active; }

  dispose() {
    this.disposed = true; this.active = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.despawnTractor();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glowMat.dispose();
    delete (this.game as any).harvestMoonTractor;
  }
}
