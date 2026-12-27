/**
 * Domino Cars - the chain is the domino.
 * Front at (-176, -96), on the pavement west of street x = -164, ground y 0.
 * A steel domino front with an amber DOMINO neon sign stands behind four real
 * cars on blocks, lined up along z. A car only tips in the chain while the
 * car before it is falling: tip in the chain, not in a row.
 * The Chain Tip: one offer starts a 120-second course for PAY.petty. Hold
 * 1 s to tip the next car while the previous one falls; a flat tip costs
 * 10 s and does not count. 6 chain tips pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -176, CZ = -96;
const NEAR = 300;
const CAR_X = -175.2;
const CAR_Z = [-112, -106.5, -101, -95.5];
const KINDS = ['sedan', 'hatchback-sports', 'sedan-sports', 'suv'];
const COLORS = [0xd8382a, 0x2a6fd8, 0xe8b32a, 0x2e8b57];
const RUN_S = 120, TIPS_NEEDED = 6, FLAT_COST = 10;
const FALL_S = 0.9, WINDOW_S = 2.6, RESET_S = 1.2;

interface Slot {
  x: number; z: number; yaw: number; kind: string; color: number;
  v: any; state: 'up' | 'falling' | 'down'; t: number; window: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

const _q = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);

export class DominoCars implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private tips = 0;
  private round = 0;
  private acc = 0;
  private resetT = 0;
  private slots: Slot[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private ownMats: THREE.Material[] = [];
  private ring: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private lampLevel = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).dominoCars = this;
    this.group.name = 'domino-cars';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x4a2a00, emissive: 0xffb020, emissiveIntensity: 0.35, roughness: 0.5 });
    this.ownMats.push(this.lampMat);
    this.buildFront();
    this.buildProps();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.6, color: 0xffb020, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'domino-cars', name: 'DOMINO', glyph: 'D', bg: '#b3541e',
        rows: () => [
          { t: 'Domino Cars', s: this.active ? `${this.tips}/${TIPS_NEEDED} chain tips - ${Math.ceil(this.timeLeft)}s left` : `Chain of 4 - ${TIPS_NEEDED} chain tips pay ${PAY.job} dollars`, c: '#ffb020' },
          { t: 'Start the chain', s: this.active ? 'Course live' : `Entry ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy() { return this.active; }

  private buildFront() {
    const steel: THREE.BufferGeometry[] = [];
    const glass: THREE.BufferGeometry[] = [];
    const z0 = -115, z1 = -93;
    for (const z of [z0, z1]) {
      const g = new THREE.BoxGeometry(0.3, 3.6, 0.3).toNonIndexed();
      g.translate(CX - 0.5, 1.8, z); steel.push(tint(g, 0x9aa3ad));
      const pg = new THREE.BoxGeometry(0.3, 1.4, 0.3).toNonIndexed();
      pg.translate(CX - 0.5, 4.3, z); steel.push(tint(pg, 0x6d767f));
    }
    const beam = new THREE.BoxGeometry(0.25, 0.3, z1 - z0 + 0.3).toNonIndexed();
    beam.translate(CX - 0.5, 3.55, (z0 + z1) / 2); steel.push(tint(beam, 0x6d767f));
    const plinth = new THREE.BoxGeometry(0.7, 0.25, z1 - z0 + 0.4).toNonIndexed();
    plinth.translate(CX - 0.5, 0.12, (z0 + z1) / 2); steel.push(tint(plinth, 0x3a4046));
    for (let i = 0; i < 5; i++) {
      const g = new THREE.BoxGeometry(0.1, 0.1, 3.4).toNonIndexed();
      g.rotateZ(0.5); g.translate(CX - 0.45, 0.6, z0 + 2 + i * 4.4); steel.push(tint(g, 0x848e98));
    }
    for (const z of [-111.5, -104.5, -97.5]) {
      const g = new THREE.BoxGeometry(0.06, 2.2, 5.2).toNonIndexed();
      g.translate(CX - 0.5, 1.75, z); glass.push(g);
    }
    for (const z of CAR_Z) {
      for (const dx of [-0.65, 0.65]) for (const dz of [-1.3, 1.3]) {
        const g = new THREE.BoxGeometry(0.5, 0.25, 0.4).toNonIndexed();
        g.translate(CAR_X + dx, 0.13, z + dz); steel.push(tint(g, 0x555f68));
      }
    }
    const sGeo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (sGeo) {
      this.geos.push(sGeo);
      const m = mats.unique({ vertexColors: true, metalness: 0.7, roughness: 0.35 });
      this.ownMats.push(m);
      const mesh = new THREE.Mesh(sGeo, m);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const gGeo = mergeGeometries(glass, false);
    glass.forEach((g) => g.dispose());
    if (gGeo) {
      this.geos.push(gGeo);
      const m = mats.unique({ color: 0x2e4a5e, metalness: 0.9, roughness: 0.15, emissive: 0xffb020, emissiveIntensity: 0.06 });
      this.ownMats.push(m);
      const mesh = new THREE.Mesh(gGeo, m);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const lampGeo = new THREE.BoxGeometry(0.08, 0.18, z1 - z0 - 1).toNonIndexed();
    lampGeo.translate(CX - 0.34, 3.3, (z0 + z1) / 2);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.castShadow = false;
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX - 0.5, y: 4.2, z: -104, rotY: Math.PI / 2, text: 'DOMINO', color: 0xffb020 });
    props.add(this.group, 'floodlight', { x: -174.8, z: -110, rotY: Math.PI / 2, color: 0xffb020 });
    props.add(this.group, 'lamp', { x: -174.8, z: -90, color: 0xffe9a8 });
    props.add(this.group, 'stall', { x: -174.8, z: -99, rotY: Math.PI / 2, text: 'TIP\nTHE CHAIN', color: 0xffb020 });
    props.add(this.group, 'sign', { x: -174.8, z: -93, rotY: Math.PI / 2, text: '6 TIPS\nPAY BIG', color: 0xffb020 });
    props.add(this.group, 'cones', { x: -174.8, z: -108, rotY: Math.PI / 2, color: 0xff7a1a });
  }

  private clearCars() {
    for (const s of this.slots) {
      if (s.v && !s.v.destroyed && this.game.player.vehicle !== s.v) {
        try { this.game.removeVehicle(s.v); } catch { /* already gone */ }
      }
    }
    this.slots.length = 0;
  }

  private spawnCars() {
    this.clearCars();
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    for (let i = 0; i < CAR_Z.length; i++) {
      const v = this.game.spawnVehicle(KINDS[i], new THREE.Vector3(CAR_X, 1.15, CAR_Z[i]), 0, COLORS[i]);
      if (!v) continue;
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.slots.push({ x: CAR_X, z: CAR_Z[i], yaw: 0, kind: KINDS[i], color: COLORS[i], v, state: 'up', t: 0, window: 0 });
    }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'domino chain entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.spawnCars();
    if (this.slots.length < 2) { this.game.hud.toast('NO CARS', 'The chain cannot run right now'); return; }
    this.active = true; this.timeLeft = RUN_S; this.tips = 0; this.round = 1; this.acc = 0; this.resetT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'domino-cars', text: 'Tip the chain: hold on the first car, then only while the last falls' });
    this.game.hud.toast('DOMINO CHAIN', `Tip while the last car falls - ${TIPS_NEEDED} chain tips pay ${PAY.job} dollars`);
    this.setHud('');
  }

  stop(passed: boolean) {
    if (!this.active) return;
    this.active = false; this.timeLeft = 0;
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'abandon', id: 'domino-cars' });
    this.clearCars();
    this.setHud('');
    this.setLamp(0);
    if (this.ring) { this.ring.set(CX, 0.05, CZ, 2.6); this.ring.setVisible(true); }
  }

  private setLamp(level: number) {
    const q = Math.round(level * 10) / 10;
    if (q === this.lampLevel) return;
    this.lampLevel = q;
    this.lampMat.emissiveIntensity = q;
  }

  private nextIndex(): number {
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i].state === 'up') return i;
    return -1;
  }

  private prevFalling(idx: number): boolean {
    if (idx <= 0) return true;
    const p = this.slots[idx - 1];
    return !!p && p.state === 'falling' && p.window > 0;
  }

  private tip(idx: number) {
    const s = this.slots[idx];
    if (!s || s.state !== 'up' || !this.active) return;
    const chain = this.prevFalling(idx);
    s.state = 'falling'; s.t = 0; s.window = WINDOW_S;
    if (chain) {
      this.tips++;
      this.game.hud.toast('CHAIN TIP', `${this.tips}/${TIPS_NEEDED} - keep the chain falling`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
      if (this.tips >= TIPS_NEEDED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'domino chain' });
        this.game.wanted.addHeat(5);
        this.game.hud.toast('CHAIN BANKED', `+${PAY.job} dollars`);
        this.stop(true);
        return;
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - FLAT_COST);
      this.game.hud.toast('FLAT TIP', `Previous car had settled - ${FLAT_COST} seconds lost`);
    }
    if (this.nextIndex() < 0) this.resetT = RESET_S;
  }

  private resetRound() {
    this.round++;
    this.resetT = 0;
    for (const s of this.slots) {
      s.state = 'up'; s.t = 0; s.window = 0;
      this.pin(s, 0);
    }
  }

  private pin(s: Slot, angle: number) {
    const v = s.v;
    if (!v || v.destroyed) return;
    try {
      const eased = angle * angle;
      const y = 1.15 + Math.sin(eased * 1.35) * 0.5;
      const z = s.z + Math.sin(eased * 1.35) * 0.35;
      _q.setFromAxisAngle(_axisX, eased * 1.35);
      v.body.setTranslation({ x: s.x, y, z }, true);
      v.body.setRotation(_q, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      this.setLamp(0.35);
      if (!this.game.dead && (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'domino-chain-start', x: CX, y: 1, z: CZ, r: 10, priority: 5,
          label: `Start the Domino Chain - entry ${PAY.petty} dollars, ${TIPS_NEEDED} chain tips pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    const p = this.game.player.position;
    const next = this.nextIndex();
    let falling = false;
    for (const s of this.slots) {
      if (s.state === 'falling') {
        falling = true;
        s.window -= d;
        if (s.window <= 0) { s.state = 'down'; s.t = 1; }
        else if (s.t < 1) {
          s.t = Math.min(1, s.t + d / FALL_S);
          this.pin(s, s.t);
        } else this.pin(s, 1);
      } else if (s.state === 'down') this.pin(s, 1);
      else if (s.state === 'up' && s.t !== 0) { s.t = 0; this.pin(s, 0); }
    }
    this.setLamp(falling ? 2.4 : 0.9);
    if (next >= 0) {
      const s = this.slots[next];
      this.blip.x = s.x; this.blip.z = s.z; this.blip.color = falling ? '#ff5a3c' : '#ffb020';
      this.game.frameBlips.push(this.blip);
      if (this.ring) { this.ring.set(s.x, 0.05, s.z, 2.6); this.ring.setVisible(true); }
      const chain = this.prevFalling(next);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: `domino-tip-${next}`, x: s.x, y: 1, z: s.z, r: 7, priority: 6, hold: 1,
          label: chain
            ? `Tip car ${next + 1} in the chain - hold to work`
            : `Tip car ${next + 1} flat - ${FLAT_COST} seconds lost`,
          act: () => this.tip(next),
        });
      }
      this.setHud(`CHAIN ${this.tips}/${TIPS_NEEDED} - ${Math.ceil(this.timeLeft)}s left - tip car ${next + 1}${chain && next > 0 ? ' NOW' : ''}`);
    } else {
      this.setHud(`CHAIN ${this.tips}/${TIPS_NEEDED} - ${Math.ceil(this.timeLeft)}s left - chain down, resetting`);
      if (this.resetT > 0) {
        this.resetT -= d;
        if (this.resetT <= 0) this.resetRound();
      }
    }
    this.acc += d;
    if (this.acc < 1) return;
    this.acc = 0;
    this.timeLeft -= 1;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'domino-cars' });
      this.game.hud.toast('TIME UP', `${this.tips}/${TIPS_NEEDED} chain tips`);
      this.stop(false);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, tips: this.tips, timeLeft: Math.ceil(this.timeLeft), cars: this.slots.length, round: this.round };
  }

  dispose() {
    this.disposed = true;
    this.clearCars();
    for (const g of this.geos) g.dispose();
    for (const m of this.ownMats) m.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).dominoCars;
  }
}
