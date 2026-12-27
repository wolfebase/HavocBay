// S4317 - The North Forest Lantern Constellation. Five lanterns stand in one
// straight line on a forest clearing; only while all five burn does the sky
// answer. Light a dark lantern beside a burning neighbour for a clean lock;
// light one with both neighbours dark and the lock costs 10 s. Six clean
// locks pay the gig, and every clean lock clears 25 heat.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -568, CZ = -1498, GY = 69.6;
const NEAR = 300;
const DURATION = 180;
const HOLD_S = 3;
const NEED_CLEAN = 6;
const LANTERN_X = [-10, -5, 0, 5, 10];
const RELAY_Z = CZ + 7;
const CAR_X = CX + 15, CAR_Z = CZ + 9;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();

function groundY(game: Game, x: number, z: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
  return GY;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}

export class NorthForestLanternConstellation implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private flames!: InstBatch;
  private lampMat = mats.unique({ color: 0x2a1f08, emissive: 0xffb830, emissiveIntensity: 0.15, roughness: 0.4 });
  private lamp!: THREE.Mesh;
  private ped: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb830', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private lit = [true, true, true, false, false];
  private clean = true;
  private timeLeft = 0;
  private holdT = 0;
  private checkAcc = 0;
  private cleanLocks = 0;
  private litShown = -1;

  constructor(private game: Game) {
    (game as any).northForestLanternConstellation = this;
    this.group.name = 'north-forest-lantern-constellation';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.spawnCar();
    this.spawnPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.refreshFlames();
  }

  busy(): boolean { return this.live; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const ry = groundY(this.game, CX, RELAY_Z);
    // Relay frame: two stone posts, crossbeam, rust foot plates, gold trim.
    parts.push(part(new THREE.BoxGeometry(0.7, 3.6, 0.7), 0x8b8d90, CX - 2.4, ry + 1.8, RELAY_Z));
    parts.push(part(new THREE.BoxGeometry(0.7, 3.6, 0.7), 0x8b8d90, CX + 2.4, ry + 1.8, RELAY_Z));
    parts.push(part(new THREE.BoxGeometry(6.2, 0.5, 0.8), 0x6e4a2e, CX, ry + 3.8, RELAY_Z));
    parts.push(part(new THREE.BoxGeometry(6.4, 0.25, 1.0), 0xc9a227, CX, ry + 4.15, RELAY_Z));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.3, 1.1), 0x7a3b22, CX - 2.4, ry + 0.15, RELAY_Z));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.3, 1.1), 0x7a3b22, CX + 2.4, ry + 0.15, RELAY_Z));
    // Lantern poles and cage frames in the same merged mesh (one material).
    for (const dx of LANTERN_X) {
      const x = CX + dx, y = groundY(this.game, x, CZ);
      parts.push(part(new THREE.BoxGeometry(0.22, 3.0, 0.22), 0x6e4a2e, x, y + 1.5, CZ));
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.55, 0.35, 8), 0x8b8d90, x, y + 0.18, CZ));
      parts.push(part(new THREE.BoxGeometry(0.7, 0.9, 0.7), 0x7a3b22, x, y + 3.35, CZ));
      parts.push(part(new THREE.ConeGeometry(0.62, 0.5, 6), 0xc9a227, x, y + 4.05, CZ));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Constellation lamp: the one unique emissive material.
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 12), this.lampMat);
    this.lamp.position.set(CX, ry + 4.9, RELAY_Z);
    this.lamp.castShadow = false;
    this.group.add(this.lamp);
    this.flames = inst.batch('orb', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    // Props: neon SKY sign, lamp, floodlight, cones (4 props).
    props.add(this.group, 'neon', { x: CX, y: ry + 5.6, z: RELAY_Z, text: 'SKY', color: 0xffb830 });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ + 6, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 9, z: CZ + 10, rotY: 0.3 });
  }

  private spawnCar() {
    try {
      const y = groundY(this.game, CAR_X, CAR_Z);
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, y + 0.5, CAR_Z), -Math.PI / 2, 0xc9a227);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private spawnPed() {
    try {
      this.ped = new CharacterModel(MODELS.woman ?? MODELS.man);
      this.ped.applyLook(randomLook('worker', true, () => 0.42));
      const y = groundY(this.game, CX + 3.4, RELAY_Z);
      this.ped.object.position.set(CX + 3.4, y, RELAY_Z);
      this.ped.object.rotation.y = Math.PI;
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
  }

  private refreshFlames() {
    for (let i = 0; i < 5; i++) {
      const x = CX + LANTERN_X[i], y = groundY(this.game, x, CZ);
      _m.compose(new THREE.Vector3(x, y + 3.35, CZ), _q.identity(), new THREE.Vector3(1, 1, 1));
      this.flames.setMatrixAt(i, _m);
      _c.setHex(this.lit[i] ? 0xffb830 : 0x3a3428);
      this.flames.setColorAt(i, _c);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'lantern constellation lock')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true; this.timeLeft = DURATION; this.holdT = 0; this.checkAcc = 0; this.clean = true;
    this.lit = [true, true, true, false, false];
    this.refreshFlames();
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-lantern-constellation', text: 'Light all five lanterns in one line' });
    this.game.hud.toast('CONSTELLATION LOCK', 'Light the two dark lanterns - neighbours first');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private relight(i: number) {
    if (!this.live || this.lit[i]) return;
    const neighbourLit = (i > 0 && this.lit[i - 1]) || (i < 4 && this.lit[i + 1]);
    this.lit[i] = true;
    if (!neighbourLit) {
      this.clean = false;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DARK NEIGHBOUR', 'No neighbour burned - 10 s lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    } else {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
    }
    this.refreshFlames();
  }

  private dim(i: number) {
    if (!this.live || !this.lit[i]) return;
    this.lit[i] = false; this.clean = false; this.holdT = 0;
    this.refreshFlames();
    this.game.hud.toast('LANTERN DIMMED', 'The line is broken');
  }

  private bank() {
    const clean = this.clean;
    this.live = false; this.holdT = 0;
    if (clean) {
      this.cleanLocks++;
      if (this.cleanLocks >= NEED_CLEAN) {
        this.cleanLocks = 0;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lantern constellation - six clean locks' });
        this.game.hud.toast('CONSTELLATION BANKED', `Six clean locks - +${PAY.gig} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-lantern-constellation', text: `+${PAY.gig} dollars` });
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lantern constellation - clean lock' });
        this.game.wanted.addHeat(-25);
        this.game.hud.toast('CLEAN LOCK', `+${PAY.job} dollars - 25 heat cleared (${this.cleanLocks}/${NEED_CLEAN})`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-lantern-constellation', text: `+${PAY.job} dollars` });
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 });
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lantern constellation - dirty lock' });
      this.game.hud.toast('CONSTELLATION LOCKED', `Dirty lock - +${PAY.petty} dollars refund`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-lantern-constellation', text: `+${PAY.petty} dollars` });
    }
    this.lampMat.emissiveIntensity = 0.15;
    this.setHud('');
  }

  private expire() {
    this.live = false; this.holdT = 0;
    this.game.hud.toast('TIME UP', 'The sky did not answer');
    this.game.bus.emit('mission', { kind: 'fail', id: 'north-forest-lantern-constellation', text: 'Time up' });
    this.lampMat.emissiveIntensity = 0.15;
    this.setHud('');
  }

  stop() { if (this.live) this.expire(); }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1200;
    if (nearPlayer) this.game.frameBlips.push(this.blip);
    if (this.ped && nearPlayer) { try { this.ped.update(dt); } catch { /* ped not ready */ } }
    const interact = (this.game as any).interact;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot) {
      if (!this.live && (p.x - CX) ** 2 + (p.z - RELAY_Z) ** 2 < 36) {
        interact?.offer({ id: 'nflc-start', x: CX, y: GY + 1, z: RELAY_Z, r: 5, priority: 4, label: `Light the constellation - ${PAY.petty} dollars, 3 minutes`, act: () => this.start() });
      }
      if (this.live) {
        for (let i = 0; i < 5; i++) {
          const x = CX + LANTERN_X[i];
          if ((p.x - x) ** 2 + (p.z - CZ) ** 2 < 9) {
            interact?.offer({
              id: `nflc-lantern-${i}`, x, y: GY + 1, z: CZ, r: 3, priority: 6,
              label: this.lit[i] ? `Dim lantern ${i + 1}` : `Relight lantern ${i + 1}`,
              act: () => { if (this.lit[i]) this.dim(i); else this.relight(i); },
            });
          }
        }
      }
    }
    if (!this.live) { this.setHud(nearPlayer && !onFoot ? '' : ''); return; }
    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) { this.expire(); return; }
    // Line check 10 Hz only while live: all five lit, held for HOLD_S.
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.lit.every(Boolean)) {
        this.holdT += 0.1;
        this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 6) * 0.5;
        if (this.holdT >= HOLD_S) this.bank();
      } else {
        this.holdT = 0;
        this.lampMat.emissiveIntensity = 0.3;
      }
    }
    const litCount = this.lit.filter(Boolean).length;
    this.setHud(`LANTERNS ${litCount}/5 - ${Math.ceil(this.timeLeft)}s${this.holdT > 0 ? ' - HOLD THE LINE' : ''}`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, lit: this.lit.filter(Boolean).length, cleanLocks: this.cleanLocks, timeLeft: Math.ceil(Math.max(0, this.timeLeft)), clean: this.clean };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.flames?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.ped = null;
    delete (this.game as any).northForestLanternConstellation;
  }
}
