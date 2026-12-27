import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

// Rocket sled on the pavement at (340, 192) on street x = 328, running +z to the finish.
// Show spot: 340,2,207,12,340,6,200
const CX = 340;
const START_Z = 201;
const RAMP_END_Z = 216;
const FINISH_Z = 275;
const RUN_SECS = 180;
const OPEN_H = 10;
const CLOSE_H = 18;
const GATE_Z = [219, 233, 247, 261];
const NEAR = 400;

function heightAt(z: number): number {
  if (z <= START_Z) return 6;
  if (z >= RAMP_END_Z) return 0;
  return 6 * (1 - (z - START_Z) / (RAMP_END_Z - START_Z));
}

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, color));
}

export class RocketSledRampRun implements System {
  static anchor = { x: CX, z: START_Z, r: 90 };
  private group = new THREE.Group();
  private trackMesh: THREE.Mesh | null = null;
  private sled: THREE.Mesh | null = null;
  private gates: InstHandle[] = [];
  private cones: InstBatch | null = null;
  private conePos: { x: number; z: number; alive: boolean }[] = [];
  private blip: Blip = { x: CX, z: GATE_Z[0], color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private elapsed = 0;
  private penalty = 0;
  private dist = START_Z;
  private speed = 0;
  private prevZ = START_Z;
  private gateIdx = 0;
  private tucked = false;
  private tuckT = 0;
  private sledX = CX;
  private sledY = 6.4;
  private coneM = new THREE.Matrix4();
  private coneC = new THREE.Color();
  private gateDone: boolean[] = [false, false, false, false];

  constructor(private game: Game) {
    (game as any).rocketSledRampRun = this;
    this.group.name = 'rocket-sled-ramp-run';
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildTrack();
    this.buildSled();
    this.buildGatesAndCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.running; }

  private buildStatic(): void {
    const parts: THREE.BufferGeometry[] = [];
    // Ramp deck: stepped slabs descending from the start platform.
    for (let i = 0; i < 10; i++) {
      const z = START_Z + 1.5 + i * 1.5;
      box(parts, 5, 0.5, 2.2, CX, heightAt(z) - 0.25, z, i % 2 ? 0x3a4a5a : 0x4a5f75);
    }
    // Start platform and support legs.
    box(parts, 6, 1, 4, CX, 5.5, START_Z - 1, 0x5a4a33);
    for (const sx of [-2.4, 2.4]) for (let i = 0; i < 5; i++) {
      const z = START_Z + 2 + i * 3.5;
      box(parts, 0.4, heightAt(z) + 0.4, 0.4, CX + sx, (heightAt(z) + 0.4) / 2, z, 0x6b6f75);
    }
    // Guard rails along the deck.
    for (const sx of [-2.6, 2.6]) for (let i = 0; i < 9; i++) {
      const z = START_Z + 1 + i * 2;
      box(parts, 0.25, 0.25, 2.2, CX + sx, heightAt(z) + 1.1, z, 0xffd23f);
    }
    box(parts, 5, 0.06, 1, CX, 0.22, START_Z + 0.5, 0xff3b30);
    // Banner posts at the start.
    for (const sx of [-4, 4]) {
      box(parts, 0.3, 7, 0.3, CX + sx, 3.5, START_Z - 3, 0xdddddd);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true;
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    props.add(this.group, 'sign', { x: CX, z: START_Z - 3.3, text: 'ROCKET\nSLED', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 2, z: START_Z - 4, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 5, z: START_Z - 4, color: 0xffd98a });
  }

  // Flat track, finish line and side walls: only while a run is live, so
  // nothing stands in the z=246 street before the player starts.
  private buildTrack(): void {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 5, 0.2, 62, CX, 0.1, 245, 0x333a42);
    box(parts, 5, 0.06, 1, CX, 0.22, FINISH_Z, 0xffffff);
    for (const sx of [-3, 3]) box(parts, 0.3, 0.9, 62, CX + sx, 0.45, 245, 0x2e6b4f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true; mesh.visible = false;
    mesh.userData.noBatch = true;
    this.trackMesh = mesh;
    this.group.add(mesh);
  }

  private buildSled(): void {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 1.1, 0.28, 4.2, 0, 0.35, 0, 0xe8e8e8);
    box(parts, 0.8, 0.3, 1.6, 0, 0.55, -1.2, 0xff3b30);
    box(parts, 0.5, 0.5, 0.8, 0, 0.5, 1.9, 0x222222);
    box(parts, 0.9, 0.12, 0.5, 0, 0.18, 2.3, 0xffd23f);
    box(parts, 0.16, 0.5, 0.3, -0.5, 0.5, -0.6, 0x222222);
    box(parts, 0.16, 0.5, 0.3, 0.5, 0.5, -0.6, 0x222222);
    const wheel = new THREE.CylinderGeometry(0.32, 0.32, 0.18, 12);
    wheel.rotateZ(Math.PI / 2);
    for (const [wx, wz] of [[-0.55, 1.3], [0.55, 1.3], [-0.55, -1.3], [0.55, -1.3]] as const) {
      const w = wheel.clone(); w.translate(wx, 0.32, wz); parts.push(tint(w, 0x111111));
    }
    const nozzle = new THREE.ConeGeometry(0.3, 0.7, 12);
    nozzle.rotateX(-Math.PI / 2); nozzle.translate(0, 0.4, -2.35);
    parts.push(tint(nozzle, 0xffd23f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.sled = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
    this.sled.castShadow = false;
    this.sled.position.set(CX, heightAt(START_Z) + 0.4, START_Z);
    this.group.add(this.sled);
  }

  private buildGatesAndCones(): void {
    for (let i = 0; i < GATE_Z.length; i++) {
      const h = inst.add('hoopThick', { x: CX, y: heightAt(GATE_Z[i]) + 2.6, z: GATE_Z[i], scale: 2.6, color: 0xffd23f, owner: this.group, visible: false });
      this.gates.push(h);
    }
    const list: { x: number; z: number }[] = [];
    for (let z = 218; z <= 272; z += 5) {
      const side = ((z / 5) % 2 === 0) ? -1 : 1;
      list.push({ x: CX + side * 1.7, z });
      list.push({ x: CX - side * 3.4, z });
    }
    this.conePos = list.map((c) => ({ x: c.x, z: c.z, alive: true }));
    this.cones = inst.batch(prop('coneUnit'), this.conePos.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.9, 0.35) });
    this.cones.visible = false;
  }

  private placeCones(): void {
    if (!this.cones) return;
    for (let i = 0; i < this.conePos.length; i++) {
      const c = this.conePos[i];
      this.coneM.makeTranslation(c.x, 0, c.z);
      this.cones.setMatrixAt(i, this.coneM);
      this.cones.setColorAt(i, this.coneC.set(c.alive ? 0xff6a00 : 0x555555));
      this.cones.visible = this.running;
    }
    this.cones.instanceMatrix.needsUpdate = true;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start(): void {
    if (this.running || !this.open() || this.disposed) return;
    this.running = true; this.elapsed = 0; this.penalty = 0;
    this.dist = START_Z; this.prevZ = START_Z; this.speed = 6;
    this.gateIdx = 0; this.tucked = false; this.tuckT = 0;
    this.gateDone = [false, false, false, false];
    if (this.trackMesh) this.trackMesh.visible = true;
    for (const g of this.gates) g.setVisible(true);
    for (const c of this.conePos) c.alive = true;
    this.placeCones();
    for (const g of this.gates) g.setColor(0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'rocket-sled-ramp-run', text: 'Rocket sled: hit 4 speed gates, then finish' });
    this.game.hud.toast('SLED LAUNCH', 'Hold the tuck prompt to tuck - faster pays more');
  }

  private finishRun(ok: boolean): void {
    this.running = false;
    if (this.trackMesh) this.trackMesh.visible = false;
    for (const g of this.gates) g.setVisible(false);
    if (this.cones) this.cones.visible = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'rocket sled finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rocket-sled-ramp-run' });
      this.game.hud.toast('SLED FINISH', `+${PAY.score} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rocket-sled-ramp-run' });
      this.game.hud.toast('TIME UP', 'The sled rolled to a stop - try again');
    }
    if (this.sled) this.sled.position.set(CX, heightAt(START_Z) + 0.4, START_Z);
    this.setHud('');
  }

  private passGate(i: number): void {
    const v = this.speed;
    if (v < 12) {
      this.penalty += 10;
      this.gateDone[i] = true;
      this.gates[i].setColor(0xff3b30);
      this.game.hud.toast('GATE MISSED', `Under 12 m/s - +10 seconds penalty`);
      return;
    }
    this.gateDone[i] = true;
    this.gates[i].setColor(0x3cdc5a);
    if (this.tucked && v > 18) {
      let pay = v > 24 ? PAY.petty * 2 : PAY.petty;
      if (this.game.wanted.level > 0) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'rocket sled gate' });
      this.game.hud.toast(`GATE ${i + 1} CLEAR`, `${v.toFixed(1)} m/s tucked - +${pay} dollars`);
    } else {
      this.game.hud.toast(`GATE ${i + 1} CLEAR`, `${v.toFixed(1)} m/s - tuck to earn cash`);
    }
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - 235;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearRamp = (p.x - CX) ** 2 + (p.z - START_Z) ** 2 < 36;
    const interact = (this.game as any).interact;

    if (!this.running) {
      if (!this.open()) {
        this.setHud(nearRamp ? `Rocket sled closed - opens ${String(OPEN_H).padStart(2, '0')}:00` : '');
        return;
      }
      if (!this.game.player.vehicle && !this.game.dead && nearRamp) {
        interact?.offer({ id: 'rocket-sled-launch', x: CX, y: 1, z: START_Z, r: 5, priority: 5,
          label: `Launch the rocket sled - finish pays ${PAY.score} dollars`, act: () => this.start() });
      }
      this.setHud('');
      return;
    }

    // --- live run ---
    this.elapsed += dt;
    const timeLeft = RUN_SECS - this.elapsed - this.penalty;
    if (this.tuckT > 0) { this.tuckT -= dt; if (this.tuckT <= 0) this.tucked = false; }
    const onRamp = this.dist < RAMP_END_Z;
    if (onRamp) this.speed += 10 * (1 - this.speed / 34) * dt;
    else this.speed += (this.tucked ? 3.2 : 0.8) * dt;
    this.speed = Math.min(this.speed, 34);
    this.prevZ = this.dist;
    this.dist += this.speed * dt;
    this.sledX = CX + Math.sin(this.game.time * 0.9) * 1.4 * Math.min(1, this.speed / 20);
    this.sledY = heightAt(this.dist) + 0.4;
    if (this.sled) { this.sled.position.set(this.sledX, this.sledY, this.dist); this.sled.rotation.z = this.tucked ? -0.12 : 0.05; }
    p.set(this.sledX, this.sledY + 0.2, this.dist);
    this.game.player.facing = Math.PI;

    // Gate checks, in order.
    while (this.gateIdx < GATE_Z.length && this.dist >= GATE_Z[this.gateIdx]) {
      this.passGate(this.gateIdx);
      this.gateIdx++;
    }
    // Blip only the next gate.
    if (this.gateIdx < GATE_Z.length) {
      this.blip.x = CX; this.blip.z = GATE_Z[this.gateIdx];
      this.blip.color = this.tucked ? '#3cdc5a' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }
    // Cone crashes.
    for (let i = 0; i < this.conePos.length; i++) {
      const c = this.conePos[i];
      if (!c.alive) continue;
      if (Math.abs(c.z - this.dist) < 1.2 && Math.abs(c.x - this.sledX) < 1.1) {
        c.alive = false; this.penalty += 10; this.speed *= 0.7;
        this.placeCones();
        this.game.hud.toast('CONE CRASH', '+10 seconds penalty');
      }
    }
    // Tuck: hold for 1 s, then tucked for 8 s (hands-free flight after).
    if (!this.tucked) {
      interact?.offer({ id: 'rocket-sled-tuck', x: this.sledX, y: 1, z: this.dist, r: 4, priority: 8, hold: 1,
        label: `Hold to tuck - over 18 m/s pays, over 24 m/s pays double`, act: () => { this.tucked = true; this.tuckT = 8; } });
    }
    this.setHud(`SLED ${this.speed.toFixed(1)} m/s${this.tucked ? '  TUCKED' : ''}  gates ${this.gateIdx}/4  time ${Math.max(0, Math.ceil(timeLeft))}s${this.penalty ? `  penalties +${this.penalty}s` : ''}`);
    if (this.dist >= FINISH_Z) this.finishRun(true);
    else if (timeLeft <= 0) this.finishRun(false);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, speed: this.speed, gate: this.gateIdx, tucked: this.tucked };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const g of this.gates) g.remove();
    this.gates = [];
    this.cones?.dispose(); this.cones = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).rocketSledRampRun;
  }
}
