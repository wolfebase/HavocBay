import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 2060, CZ = -696;
const NEAR = 300;
const PEN = 10; // half-size of the 20 m pen
const GATE_Z = CZ - PEN; // gate on the north side
const SIREN_R = 15;
const RUN_S = 240;
const WISE_S = 10;
const FLEE_S = 20;

type PedState = 'idle' | 'lured' | 'wise' | 'penned';

interface Ped {
  model: CharacterModel;
  x: number; z: number;
  yaw: number;
  state: PedState;
  exposure: number;
  fleeT: number;
  wx: number; wz: number; // wander target
  speed: number;
}

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SirenLure implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private peds: Ped[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private base = 30.1;
  private open = false;

  private running = false;
  private runT = 0;
  private penned = 0;
  private gateClosed = false;
  private gateT = 0;
  private gateMesh: THREE.Mesh | null = null;
  private gatePivot = new THREE.Group();
  private horn: THREE.Group = new THREE.Group();
  private hornMat: THREE.MeshStandardMaterial;
  private hornX = CX - 16; private hornZ = CZ + 6;
  private ring: InstHandle;
  private hornRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private sndT = 0;
  private lastGateInside = 0;

  constructor(private game: Game) {
    (game as any).sirenLure = this;
    this.group.name = 'siren-lure';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* fallback */ }
    this.hornMat = mats.unique({ color: 0xd83a2a, roughness: 0.4, metalness: 0.5, emissive: 0xff2200, emissiveIntensity: 0.15 });
    this.myMats.push(this.hornMat);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildPeds();
    this.ring = inst.add('ring', { x: CX, y: this.base + 0.08, z: CZ, scale: PEN + 0.6, color: 0xffd23f, owner: this.group });
    this.hornRing = inst.add('ringThin', { x: this.hornX, y: this.base + 0.08, z: this.hornZ, scale: SIREN_R, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const addBox = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(coloured(g, hex));
    };
    // pen fence: posts + two rails, gap on the north side for the gate
    for (let i = -PEN; i <= PEN; i += 2.5) {
      addBox(0x6b4a2a, 0.18, 1.25, 0.18, CX + i, this.base + 0.62, CZ + PEN);
      addBox(0x6b4a2a, 0.18, 1.25, 0.18, CX + i, this.base + 0.62, CZ - PEN);
      if (Math.abs(i) > 1.6) {
        addBox(0x6b4a2a, 0.18, 1.25, 0.18, CX + PEN, this.base + 0.62, CZ + i);
        addBox(0x6b4a2a, 0.18, 1.25, 0.18, CX - PEN, this.base + 0.62, CZ + i);
      }
    }
    for (const z of [CZ + PEN, CZ - PEN]) {
      addBox(0x8a6a42, PEN * 2, 0.12, 0.1, CX, this.base + 1.05, z);
      addBox(0x8a6a42, PEN * 2, 0.12, 0.1, CX, this.base + 0.55, z);
    }
    for (const x of [CX + PEN, CX - PEN]) {
      addBox(0x8a6a42, 0.1, 0.12, PEN * 2, x, this.base + 1.05, CZ);
      addBox(0x8a6a42, 0.1, 0.12, PEN * 2, x, this.base + 0.55, CZ);
    }
    // tripod legs + crossbar at the horn spot
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      addBox(0x3a3f45, 0.12, 2.2, 0.12, this.hornX + Math.sin(a) * 0.55, this.base + 1.1, this.hornZ + Math.cos(a) * 0.55, a);
    }
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // gate: hinged panel on the north side
    this.gatePivot.position.set(CX - 2.4, this.base, GATE_Z);
    const gateGeo = new THREE.BoxGeometry(4.8, 1.25, 0.1);
    this.myGeos.push(gateGeo);
    this.gateMesh = new THREE.Mesh(gateGeo, mats.std({ color: 0xc23a2a, roughness: 0.6, metalness: 0.3 }));
    this.gateMesh.position.set(2.4, 0.62, 0);
    this.gateMesh.castShadow = false;
    this.gatePivot.add(this.gateMesh);
    this.group.add(this.gatePivot);
    // portable horn (follows the player during a run, rests on the tripod otherwise)
    const hornGeo = new THREE.ConeGeometry(0.55, 1.1, 12);
    this.myGeos.push(hornGeo);
    const hornMesh = new THREE.Mesh(hornGeo, this.hornMat);
    hornMesh.rotation.x = Math.PI / 2;
    hornMesh.position.set(0, 2.3, 0);
    hornMesh.castShadow = false;
    this.horn.add(hornMesh);
    const baseGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    this.myGeos.push(baseGeo);
    const stem = new THREE.Mesh(baseGeo, mats.std({ color: 0x2a2e33, roughness: 0.5, metalness: 0.6 }));
    stem.position.set(0, 2.0, 0);
    this.horn.add(stem);
    this.horn.position.set(this.hornX, this.base, this.hornZ);
    this.group.add(this.horn);
    // dressing
    props.add(this.group, 'stall', { x: CX - 15, z: CZ + 10, rotY: 0.3, text: 'SIREN SHOW', color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX + 14, z: CZ + 9, rotY: -0.2, color: 0xff8844 });
    props.add(this.group, 'barrier', { x: CX + 15.5, z: CZ + 7, rotY: 0.4, color: 0xff8844 });
    props.add(this.group, 'lamp', { x: CX - 13, z: CZ - 13, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 13, z: CZ - 13, rotY: Math.PI, color: 0xbfe8ff });
    props.add(this.group, 'cones', { x: CX + 12, z: CZ + 12, color: 0xff6622 });
  }

  private buildPeds() {
    for (let i = 0; i < 10; i++) {
      const female = i % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', female, () => 0.15 + i * 0.07));
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      const a = (i / 10) * Math.PI * 2 + 0.4;
      const r = 13 + (i % 3) * 5;
      const ped: Ped = {
        model, x: CX + Math.sin(a) * r, z: CZ + Math.cos(a) * r, yaw: a + Math.PI,
        state: 'idle', exposure: 0, fleeT: 0, wx: CX, wz: CZ, speed: 0,
      };
      ped.model.object.position.set(ped.x, this.base, ped.z);
      ped.model.object.rotation.y = ped.yaw;
      this.group.add(ped.model.object);
      this.peds.push(ped);
    }
  }

  private insidePen(x: number, z: number): boolean {
    return Math.abs(x - CX) < PEN && Math.abs(z - CZ) < PEN;
  }

  private startRun() {
    if (this.running || !this.open) return;
    if (!charge(this.game, PAY.petty, 'siren lure entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`);
      return;
    }
    this.running = true; this.runT = RUN_S; this.penned = 0;
    this.gateClosed = false; this.gateT = 0; this.gatePivot.rotation.y = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-lure', text: 'Lure townsfolk into the pen' });
    this.game.hud.toast('SIREN LURE', 'Move with W A S D - peds follow the horn');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.hornX, this.base + 2, this.hornZ) });
  }

  private closeGate() {
    if (!this.running || this.gateClosed) return;
    const inside = this.peds.filter((p) => p.state !== 'penned' && this.insidePen(p.x, p.z));
    if (inside.length === 0) return;
    this.gateClosed = true; this.gateT = 3;
    for (const p of inside) {
      p.state = 'penned'; p.exposure = 0; p.speed = 0;
      p.model.play('idle', 0.2);
      this.penned++;
    }
    this.game.hud.toast('GATE SHUT', `${inside.length} penned - ${this.penned} total`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.base + 1, GATE_Z) });
    if (this.penned >= 10) this.finishRun(true);
  }

  private finishRun(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.gateClosed = false; this.gateT = 0; this.gatePivot.rotation.y = 0;
    const win = this.penned >= 8;
    if (win) {
      const amount = this.penned >= 10 ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount, reason: 'siren lure' });
      this.game.hud.toast('SIREN LURE DONE', `${this.penned} penned - +${amount} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'siren-lure' });
    } else {
      this.game.hud.toast('SIREN LURE OVER', `${this.penned} penned - need 8`);
      this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'siren-lure' });
    }
    for (const p of this.peds) { p.state = 'idle'; p.exposure = 0; }
    this.setHud('');
  }

  stop() { this.finishRun(false); }
  cancel() { this.stop(); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private stepPed(p: Ped, d: number) {
    const dx = this.hornX - p.x, dz = this.hornZ - p.z;
    const dist = Math.hypot(dx, dz);
    let tx = p.x, tz = p.z, speed = 0;
    if (p.state === 'penned') {
      // penned townsfolk mill about inside the pen
      if (Math.hypot(p.x - p.wx, p.z - p.wz) < 1.2) {
        p.wx = CX + (Math.random() - 0.5) * (PEN * 1.4);
        p.wz = CZ + (Math.random() - 0.5) * (PEN * 1.4);
      }
      tx = p.wx; tz = p.wz; speed = 0.8;
    } else if (p.state === 'wise') {
      p.fleeT -= d;
      tx = p.x - dx / Math.max(dist, 0.01) * 8; tz = p.z - dz / Math.max(dist, 0.01) * 8;
      speed = 3.4;
      if (p.fleeT <= 0) { p.state = 'idle'; p.exposure = 0; }
    } else if (this.running && dist < SIREN_R && !this.gateClosed) {
      p.state = 'lured';
      tx = this.hornX; tz = this.hornZ; speed = 2.4;
      p.exposure += d;
      if (p.exposure >= WISE_S) {
        p.state = 'wise'; p.fleeT = FLEE_S; p.exposure = 0;
        p.model.play('idle', 0.2);
        this.game.hud.toast('HE WISEDS UP', 'Too long in the horn - he walks off');
        return;
      }
    } else {
      p.state = 'idle'; p.exposure = Math.max(0, p.exposure - d * 2);
      if (Math.hypot(p.x - p.wx, p.z - p.wz) < 1.2 || !this.running) {
        p.wx = CX + (Math.random() - 0.5) * 56;
        p.wz = CZ + (Math.random() - 0.5) * 56;
      }
      tx = p.wx; tz = p.wz; speed = 1.1;
    }
    const mx = tx - p.x, mz = tz - p.z;
    const md = Math.hypot(mx, mz);
    if (md > 0.25 && speed > 0) {
      const step = Math.min(md, speed * d);
      p.x += (mx / md) * step; p.z += (mz / md) * step;
      const want = Math.atan2(mx, mz);
      let off = want - p.yaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      p.yaw += off * Math.min(1, d * 6);
    }
    // keep townsfolk in the clearing
    const rx = p.x - CX, rz = p.z - CZ, rr = Math.hypot(rx, rz);
    if (rr > 48) { p.x = CX + (rx / rr) * 48; p.z = CZ + (rz / rr) * 48; }
    p.model.object.position.set(p.x, this.base, p.z);
    p.model.object.rotation.y = p.yaw;
    if (p.state === 'wise') p.model.locomote(3.2);
    else if (p.state === 'lured') p.model.locomote(2.4);
    else if (speed > 0.2) p.model.locomote(speed);
    else p.model.play('idle', 0.25);
    p.model.update(d);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const h = this.game.gfx.timeOfDay;
    this.open = h >= 9 && h < 19;
    const p = this.game.player.position;

    if (!this.running) {
      if (this.open && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        (this.game as any).interact?.offer({
          id: 'siren-lure-start', x: this.hornX, y: this.base + 1, z: this.hornZ, r: 6, priority: 3,
          label: `Siren Lure - ${PAY.petty} dollars entry, pen 8 for ${PAY.job} dollars`,
          act: () => this.startRun(),
        });
        this.setHud(`SIREN LURE 09:00-19:00 - pen 8 peds for ${PAY.job} dollars`);
      } else this.setHud('');
      this.hornX += (this.hornX0() - this.hornX) * Math.min(1, d * 3);
      this.hornZ += (this.hornZ0() - this.hornZ) * Math.min(1, d * 3);
    } else {
      this.runT -= d;
      // the siren is carried: it follows the player (W A S D / stick already move the player)
      const tx = p.x + Math.sin(this.game.player.facing) * 1.4;
      const tz = p.z + Math.cos(this.game.player.facing) * 1.4;
      this.hornX += (tx - this.hornX) * Math.min(1, d * 5);
      this.hornZ += (tz - this.hornZ) * Math.min(1, d * 5);
      // gate hold offer: only while a ped is inside the pen
      let insideCount = 0;
      for (const ped of this.peds) if (ped.state !== 'penned' && this.insidePen(ped.x, ped.z)) insideCount++;
      if (!this.gateClosed && insideCount > 0 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'siren-lure-gate', x: CX, y: this.base + 1, z: GATE_Z, r: 12, priority: 8, hold: 1.2,
          label: `Hold to shut the gate - ${insideCount} inside`, act: () => this.closeGate(),
        });
      }
      if (this.gateClosed) {
        this.gateT -= d;
        this.gatePivot.rotation.y = -1.9 * (1 - Math.max(this.gateT, 0) / 3);
        if (this.gateT <= 0) { this.gateClosed = false; this.gatePivot.rotation.y = 0; }
      }
      this.sndT -= d;
      if (this.sndT <= 0) {
        this.sndT = 2.2;
        this.hornMat.emissiveIntensity = 0.9;
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.hornX, this.base + 2, this.hornZ) });
      }
      this.hornMat.emissiveIntensity = Math.max(0.15, this.hornMat.emissiveIntensity - d * 2.5);
      this.setHud(`SIREN LURE ${Math.ceil(this.runT / 60)}:${String(Math.ceil(this.runT % 60)).padStart(2, '0')} - penned ${this.penned}/8`);
      if (this.runT <= 0) this.finishRun(false);
    }

    this.horn.position.set(this.hornX, this.base, this.hornZ);
    this.horn.rotation.y = this.hornX > p.x ? 0 : Math.PI;
    this.hornRing.set(this.hornX, this.base + 0.08, this.hornZ, this.running ? SIREN_R : 2);
    this.hornRing.setColor(this.running ? 0x3cdc5a : 0xffd23f);
    this.ring.setColor(this.running ? 0xffd23f : 0x8899aa);
    if (this.open && !this.running) this.game.frameBlips.push(this.blip);
    for (const ped of this.peds) this.stepPed(ped, d);
    this.lastGateInside = 0;
  }

  private hornX0() { return CX - 16; }
  private hornZ0() { return CZ + 6; }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open, penned: this.penned, peds: this.peds.length, gateClosed: this.gateClosed };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove(); this.hornRing.remove();
    this.hud?.remove();
    delete (this.game as any).sirenLure;
  }
}
