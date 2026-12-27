/**
 * S3764 - Moto Compound, Palm Flats: the gate is the balance.
 * A coral garage front with a turquoise MOTO neon over three bays and a
 * stunt pad in front of a line of six wheelie gates. The Tip Gate course,
 * started at the desk for PAY.petty, is 120 s: hold to work 1 s through
 * a gate only while it is level. A gate leans on its own (and with A/D);
 * if it tips past its edge it costs 10 s. Six gates bank PAY.job.
 * Parts and wash offers stay, hours 08:00-20:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = 41;
const DESK = { x: 375, z: 32.5 };
const PARTS = { x: 362, z: 32.5 };
const WASH = { x: 358, z: 32.5 };
const GATE_Z = 31.5;
const NEAR = 300;
const JOB_TIME = 120, GATES = 6, WORK_HOLD = 1, TIP_COST = 10;
const OPEN_H = 8, CLOSE_H = 20;
const LEVEL_MAX = 0.32, TIP_AT = 0.95;
const CORAL = 0xff6a4a, TURQ = 0x2fd8ff, STUCCO = 0xe8ddc8, DARK = 0x2b2f36, STEEL = 0x8a939c, SAND = 0xd9c9a3;

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: number) =>
  tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
const cyl = (x: number, y: number, z: number, r: number, h: number, color: number) =>
  tint(new THREE.CylinderGeometry(r, r, h, 12).rotateZ(Math.PI / 2).translate(x, y, z), color);

export class MotoCompound implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private gatesGroup = new THREE.Group();
  private mat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
  private lampMat = mats.unique({ color: 0x223044, emissive: TURQ, emissiveIntensity: 1.2, roughness: 0.4 });
  private gateGeo: THREE.BufferGeometry;
  private panels: THREE.Mesh[] = [];
  private lampHead: THREE.Mesh;
  private ring!: InstHandle;
  private car: Vehicle | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private job = false;
  private jobT = 0;
  private done = 0;
  private lean = new Float32Array(GATES);
  private leanV = new Float32Array(GATES);
  private tipCool = 0;
  private lampState = -1;
  private blip = { x: CX, z: CZ, color: '#ff6a4a', size: 8 };

  constructor(private game: Game) {
    (game as any).motoCompound = this;
    this.group.name = 'moto-compound';
    this.game.gfx.scene.add(this.group);
    this.gateGeo = new THREE.BoxGeometry(2.4, 2.2, 0.12).translate(0, 1.1, 0);
    this.buildStatic();
    this.buildGates();
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.3), this.lampMat);
    this.lampHead.position.set(366, 2.6, 30);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
    this.gatesGroup.visible = false;
    this.group.add(this.gatesGroup);
    this.ring = inst.add('ring', { x: DESK.x, y: 0.05, z: DESK.z, scale: 3, color: CORAL, owner: this.group });
    this.car = this.game.spawnVehicle('hatchback-sports', new THREE.Vector3(356, 0.9, 33.6), 0.7, CORAL);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private gateX(i: number) { return 361 + i * 3.2; }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // coral garage front over three bays
    parts.push(box(CX, 2.3, 35, 22, 4.6, 0.4, STUCCO));
    parts.push(box(CX, 4.75, 35, 22.4, 0.25, 0.7, CORAL));
    parts.push(box(CX, 0.25, 35, 22.4, 0.5, 0.5, CORAL));
    for (const bx of [361, 369, 377]) {
      parts.push(box(bx, 1.55, 34.82, 4.2, 3.1, 0.1, DARK));
      parts.push(box(bx, 3.25, 34.75, 4.6, 0.18, 0.3, CORAL));
    }
    // stunt pad front, sand apron and pad-lamp pole
    parts.push(box(CX, 0.12, 30, 11, 0.24, 3, TURQ));
    parts.push(box(CX, 0.12, 30.95, 11.4, 0.1, 0.3, CORAL));
    parts.push(box(CX, 0.03, 32.5, 26, 0.06, 12, SAND));
    parts.push(box(366, 1.3, 30, 0.12, 2.6, 0.12, DARK));
    // tyre stack by the parts stall
    for (let i = 0; i < 3; i++) parts.push(cyl(359.5, 0.24 + i * 0.46, 33.2, 0.42, 0.4, DARK));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, this.mat);
    mesh.receiveShadow = true;
    mesh.name = 'moto-workshop-front';
    this.group.add(mesh);
    // six PropKit props, front facing south (-z)
    props.add(this.group, 'neon', { x: CX, y: 4.8, z: 34.7, rotY: Math.PI, text: 'MOTO', color: TURQ });
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: Math.PI, text: 'TIP GATES' });
    props.add(this.group, 'stall', { x: PARTS.x, z: PARTS.z, rotY: Math.PI, color: TURQ });
    props.add(this.group, 'lamp', { x: 377, z: 34.2 });
    props.add(this.group, 'floodlight', { x: 361, z: 34.2, rotY: Math.PI });
    props.add(this.group, 'cones', { x: 358, z: 30.4, rotY: Math.PI / 2 });
  }

  private buildGates() {
    const posts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < GATES; i++) {
      const x = this.gateX(i);
      posts.push(box(x - 1.3, 1.3, GATE_Z, 0.18, 2.6, 0.18, CORAL));
      posts.push(box(x + 1.3, 1.3, GATE_Z, 0.18, 2.6, 0.18, CORAL));
      posts.push(box(x, 2.65, GATE_Z, 2.8, 0.16, 0.16, STEEL));
      posts.push(box(x, 0.08, GATE_Z, 2.8, 0.16, 0.5, DARK));
    }
    const merged = mergeGeometries(posts.map((p) => p.toNonIndexed()), false);
    posts.forEach((p) => p.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, this.mat);
      mesh.receiveShadow = true;
      this.gatesGroup.add(mesh);
    }
    for (let i = 0; i < GATES; i++) {
      const panel = new THREE.Mesh(this.gateGeo, this.lampMat);
      panel.position.set(this.gateX(i), 0.16, GATE_Z);
      panel.castShadow = false;
      this.gatesGroup.add(panel);
      this.panels.push(panel);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setLamp(state: number) {
    if (state === this.lampState) return;
    this.lampState = state;
    if (state === 0) { this.lampMat.emissive.setHex(TURQ); this.lampMat.emissiveIntensity = 1.4; }
    else if (state === 1) { this.lampMat.emissive.setHex(0xff3344); this.lampMat.emissiveIntensity = 1.6; }
    else { this.lampMat.emissive.setHex(CORAL); this.lampMat.emissiveIntensity = 0.7; }
  }

  private startJob() {
    if (this.job || this.disposed) return;
    if (!this.isOpen()) {
      this.game.hud.toast('TIP GATES CLOSED', `Opens 08:00, closes 20:00`);
      return;
    }
    if (!charge(this.game, PAY.petty, 'tip gate course')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.job = true; this.jobT = JOB_TIME; this.done = 0; this.tipCool = 0;
    this.lean.fill(0); this.leanV.fill(0);
    this.gatesGroup.visible = true;
    for (const p of this.panels) { p.visible = true; p.rotation.z = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'moto-tip-gates', text: 'Hold 6 tipping gates level' });
    this.game.hud.toast('TIP GATES', 'Hold a gate while it is level - lean it back with A and D');
  }

  private finishJob(won: boolean) {
    this.job = false;
    this.gatesGroup.visible = false;
    this.setLamp(2);
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tip gate course' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'moto-tip-gates' });
      this.game.hud.toast('TIP GATES DONE!', `+${PAY.job} dollars - six gates level`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moto-tip-gates' });
      this.game.hud.toast('TIP GATES OVER', `${this.done} of 6 gates - back to the desk`);
    }
    this.setHud('');
  }

  private completeGate() {
    if (!this.job || this.done >= GATES) return;
    if (Math.abs(this.lean[this.done]) > LEVEL_MAX) return; // only while level
    this.done++;
    if (this.done >= GATES) { this.finishJob(true); return; }
    this.lean[this.done] = 0; this.leanV[this.done] = 0;
    this.panels[this.done - 1].visible = false; // passed gate stands open
    this.game.hud.toast(`GATE ${this.done}/6`, 'Level - next gate');
  }

  private stepGates(d: number) {
    this.tipCool = Math.max(0, this.tipCool - d);
    const t = this.game.time;
    const steer = this.game.input.axis('KeyA', 'KeyD');
    for (let i = 0; i < GATES; i++) {
      if (i < this.done) continue;
      if (i === this.done) {
        const wind = Math.sin(t * 1.9 + i * 1.3) * (0.55 + 0.12 * i);
        this.leanV[i] += (this.lean[i] * 2.4 + wind + steer * 3.5 - this.leanV[i] * 1.2) * d;
        this.lean[i] += this.leanV[i] * d;
        if (Math.abs(this.lean[i]) >= TIP_AT && this.tipCool <= 0) {
          this.tipCool = 1.2;
          this.jobT -= TIP_COST;
          this.lean[i] = 0; this.leanV[i] = Math.random() < 0.5 ? -0.4 : 0.4;
          this.game.hud.toast('GATE TIPPED!', `${TIP_COST} s off the clock`);
          this.setLamp(1);
          if (this.jobT <= 0) { this.finishJob(false); return; }
        } else if (Math.abs(this.lean[i]) <= LEVEL_MAX) this.setLamp(0);
        else this.setLamp(2);
      } else {
        this.lean[i] = Math.sin(t * 1.3 + i * 1.7) * 0.12; // upcoming gates breathe gently
      }
      const panel = this.panels[i];
      if (panel) panel.rotation.z = -this.lean[i] * 0.55;
    }
  }

  private dist(x: number, z: number) {
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (this.dist(CX, CZ) > NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.job) {
      this.jobT -= d;
      if (this.jobT <= 0) { this.finishJob(false); return; }
      this.stepGates(d);
      const level = Math.abs(this.lean[this.done]) <= LEVEL_MAX;
      this.setHud(`GATES ${this.done}/6 · ${Math.ceil(this.jobT)} s · ${level ? 'LEVEL - HOLD!' : 'KEEP IT LEVEL'}`);
    } else {
      this.setLamp(2);
      this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
    if (this.game.dead || this.game.player.vehicle) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    this.ring.setVisible(!this.job);
    if (!this.job && this.dist(DESK.x, DESK.z) < 3) {
      interact.offer({ id: 'moto-tip-gates', x: DESK.x, y: 1, z: DESK.z, r: 3, priority: 3,
        label: this.isOpen() ? `Tip gates - ${PAY.petty} dollars, 120 s, 6 gates` : `Tip gates closed - opens 08:00`,
        act: () => this.startJob() });
    }
    if (this.job && this.done < GATES && Math.abs(this.lean[this.done]) <= LEVEL_MAX
      && this.dist(this.gateX(this.done), GATE_Z) < 3) {
      interact.offer({ id: 'moto-tip-work', x: this.gateX(this.done), y: 1, z: GATE_Z, r: 3, priority: 4, hold: WORK_HOLD,
        label: `Gate ${this.done + 1} of 6 - hold 1 s while level`,
        act: () => this.completeGate() });
    }
    if (this.dist(PARTS.x, PARTS.z) < 3) {
      interact.offer({ id: 'moto-parts', x: PARTS.x, y: 1, z: PARTS.z, r: 3, priority: 2,
        label: `Buy a part - ${PAY.petty} dollars`,
        act: () => {
          if (charge(this.game, PAY.petty, 'moto part')) this.game.hud.toast('PART FITTED', 'Good as new');
          else this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
        } });
    }
    if (this.dist(WASH.x, WASH.z) < 3) {
      interact.offer({ id: 'moto-wash', x: WASH.x, y: 1, z: WASH.z, r: 3, priority: 2,
        label: 'Wash a bike - 20 dollars',
        act: () => {
          if (charge(this.game, 20, 'bike wash')) this.game.hud.toast('SPOTLESS', 'Chain waxed, tank gleaming');
          else this.game.hud.toast('NOT ENOUGH CASH', '20 dollars needed');
        } });
    }
  }

  busy() { return this.job; }

  debug() {
    return { active: this.job, visible: this.group.visible, gates: this.done,
      lean: +this.lean[Math.min(this.done, GATES - 1)].toFixed(2), timeLeft: this.job ? +Math.max(0, this.jobT).toFixed(1) : 0, x: CX, z: CZ };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.job = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry !== this.gateGeo) m.geometry.dispose();
    });
    this.gateGeo.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).motoCompound;
  }
}
