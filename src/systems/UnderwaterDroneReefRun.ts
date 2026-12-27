import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 262, CZ = 640, FAR = 350;
const RUN_TIME = 240, HOLD_T = 1, BATTERY_DRAIN = 0.4, START_H = 8, END_H = 18;
const GATE_R = 5, GATE_3D = 4.6, TOUCH_R = 3.6;
const GATES: { x: number; y: number; z: number }[] = [
  { x: 262, y: -7, z: 665 }, { x: 240, y: -8, z: 685 }, { x: 285, y: -6.5, z: 700 },
  { x: 245, y: -8, z: 715 }, { x: 262, y: -7, z: 730 },
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class UnderwaterDroneReefRun implements System {
  static anchor = { x: CX, z: CZ, r: 180 };
  private group = new THREE.Group();
  private drone!: THREE.Mesh;
  private coral!: THREE.InstancedMesh;
  private gates!: InstBatch;
  private jellies: THREE.Group[] = [];
  private jellyData: { x: number; z: number; y: number; ph: number; speed: number; cd: number }[] = [];
  private blip: Blip = { x: CX, z: CZ + 25, color: '#37e0ff', size: 8 };
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gate = 0;
  private timeLeft = 0;
  private battery = 100;
  private gateT = 0;
  private earned = 0;
  private px = CX; private py = -7; private pz = CZ + 15;
  private yaw = 0;
  private currentMag = 2.2;
  private acc1Hz = 0;
  private t = 0;
  private lastSub = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).underwaterDroneReefRun = this;
    this.group.name = 'underwater-drone-reef-run';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bff3ff;text-shadow:0 2px 5px #000;pointer-events:none;text-align:center;white-space:pre';
    game.hud.region('bc').appendChild(this.hud);
    this.buildDrone();
    this.buildCoral();
    this.buildJellies();
    this.gates = inst.batch('hoop', GATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4, 4, 4), color: 0x37e0ff });
    this.layoutGates();
  }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, gate: this.gate, battery: Math.round(this.battery), timeLeft: Math.round(this.timeLeft), current: +this.currentMag.toFixed(2), x: +this.px.toFixed(1), y: +this.py.toFixed(1), z: +this.pz.toFixed(1), gates: GATES.length, open: this.open() }; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private diving(): boolean {
    try {
      const s = this.game.feature<{ debug?: () => { active?: boolean } }>('Submersible');
      return s?.debug?.()?.active === true;
    } catch { return false; }
  }

  private buildDrone() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(1.1, 0.3, 1.3), 0, 0, 0, 0xdfe6ee),
      part(new THREE.SphereGeometry(0.28, 10, 8), 0, 0.18, 0.55, 0x37e0ff),
      part(new THREE.BoxGeometry(0.12, 0.12, 1.4), 0.55, 0.1, 0, 0x2a6f8f),
      part(new THREE.BoxGeometry(0.12, 0.12, 1.4), -0.55, 0.1, 0, 0x2a6f8f),
      part(new THREE.BoxGeometry(0.9, 0.06, 0.9), 0, 0.32, 0, 0x0e3a4d),
      part(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12), 0.55, 0.42, 0.55, 0x9fb4c4, 0, 0, 0),
      part(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12), -0.55, 0.42, 0.55, 0x9fb4c4, 0, 0, 0),
      part(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12), 0.55, 0.42, -0.55, 0x9fb4c4, 0, 0, 0),
      part(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12), -0.55, 0.42, -0.55, 0x9fb4c4, 0, 0, 0),
      part(new THREE.BoxGeometry(0.14, 0.22, 0.3), 0.55, -0.1, 0.55, 0xffd23f),
      part(new THREE.BoxGeometry(0.14, 0.22, 0.3), -0.55, -0.1, -0.55, 0xff5566),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.drone = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.55 }));
    this.drone.castShadow = false;
    this.drone.position.set(this.px, this.py, this.pz);
    this.drone.visible = false;
    this.group.add(this.drone);
  }

  private buildCoral() {
    const rnd = mulberry32(1286);
    const geo = new THREE.ConeGeometry(0.55, 2.2, 7);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3).fill(1), 3));
    this.coral = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.85, vertexColors: true }), 56);
    this.coral.castShadow = false;
    const palette = [0xff6b9d, 0xff8c42, 0x3cdc5a, 0x9b5de5, 0xffd23f, 0x37e0ff, 0xff5566];
    for (let i = 0; i < 56; i++) {
      const x = CX - 40 + rnd() * 80, z = CZ + 12 + rnd() * 95;
      if (GATES.some((g) => Math.hypot(g.x - x, g.z - z) < 5)) { this._m.makeScale(0.001, 0.001, 0.001); this.coral.setMatrixAt(i, this._m); continue; }
      const s = 0.7 + rnd() * 1.3, lean = (rnd() - 0.5) * 0.35;
      this._m.compose(
        new THREE.Vector3(x, -10.5 + rnd() * 1.2, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(lean, rnd() * Math.PI, (rnd() - 0.5) * 0.35)),
        new THREE.Vector3(s, s * (0.8 + rnd() * 0.9), s),
      );
      this.coral.setMatrixAt(i, this._m);
      this.coral.setColorAt(i, this._c.setHex(palette[i % palette.length]));
    }
    this.coral.instanceMatrix.needsUpdate = true;
    if (this.coral.instanceColor) this.coral.instanceColor.needsUpdate = true;
    this.group.add(this.coral);
  }

  private buildJellies() {
    const rnd = mulberry32(640);
    for (let i = 0; i < 6; i++) {
      const g = new THREE.Group();
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.55),
        mats.unique({ color: 0xf9a8d4, roughness: 0.4, transparent: true, opacity: 0.65, emissive: 0xd63384, emissiveIntensity: 0.5 }));
      dome.castShadow = false;
      g.add(dome);
      const tend = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.02, 1.6, 5),
        mats.std({ color: 0xffc2e0, roughness: 0.6, transparent: true, opacity: 0.7 }));
      tend.position.y = -0.9;
      g.add(tend);
      this.group.add(g);
      this.jellies.push(g);
      this.jellyData.push({
        x: CX - 28 + rnd() * 56, z: CZ + 20 + rnd() * 80, y: -6.5 - rnd() * 2.5,
        ph: rnd() * Math.PI * 2, speed: 0.7 + rnd() * 0.7, cd: 0,
      });
      const j = this.jellyData[i]; g.position.set(j.x, j.y, j.z);
    }
  }

  private layoutGates() {
    GATES.forEach((g, i) => {
      this._m.makeRotationY(0);
      this._m.setPosition(g.x, g.y, g.z);
      this.gates.setMatrixAt(i, this._m);
    });
    this.gates.instanceMatrix.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.active) return;
    const fromSub = this.diving();
    this.lastSub = fromSub;
    let sx = CX, sz = CZ + 15;
    if (fromSub) {
      const s = this.game.feature<{ position?: THREE.Vector3 }>('Submersible');
      if (s?.position) { sx = s.position.x; sz = s.position.z; }
    }
    this.px = sx; this.py = -7; this.pz = sz;
    this.yaw = Math.atan2(GATES[0].x - sx, GATES[0].z - sz);
    this.gate = 0; this.timeLeft = RUN_TIME; this.battery = 100; this.gateT = 0; this.earned = 0;
    this.currentMag = 2.2;
    this.active = true;
    this.drone.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'underwater-drone-reef-run', text: 'Thread 5 reef gates on the drone' });
    this.game.bus.emit('toast', { big: 'DRONE DEPLOYED!', small: 'W/S thrust, A/D yaw, hold the gate prompt inside a hoop' });
  }

  private completeGate() {
    const seg = this.gateT;
    const pay = seg < 40 ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'reef gate' });
    this.game.bus.emit('toast', { big: `GATE ${this.gate + 1}/5 THREADED!`, small: `${seg < 40 ? 'Fast thread, double pay: ' : ''}+${pay} dollars - current strengthens 10 percent` });
    this.gate++;
    this.gateT = 0;
    if (this.gate >= GATES.length) this.endRun(true, 'All 5 reef gates threaded');
  }

  private endRun(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.drone.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'underwater-drone-reef-run' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'reef run finish' });
      this.game.bus.emit('toast', { big: 'REEF RUN COMPLETE!', small: `+${PAY.big} dollars bonus - the drone surfaces clean` });
    } else {
      this.game.bus.emit('toast', { big: 'DRONE SURFACED', small: `${why} - ${this.gate}/5 gates, +${this.earned} dollars kept` });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) return;

    const p = this.game.player.position;
    const nearPier = Math.hypot(p.x - CX, p.z - CZ) < 7;
    const open = this.open();
    const eligible = !this.game.player.vehicle || this.diving();

    if (!this.active) {
      this.setHud(!open && nearPier ? 'REEF DRONE RUN - open 08:00-18:00' : '');
      if (open && nearPier && eligible && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'underwater-drone-reef-run', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Pilot the reef drone - 5 gates, ${PAY.big} dollars finish`,
          act: () => this.startRun(),
        });
      }
      this.gates.visible = false;
      return;
    }

    this.gates.visible = true;
    this.timeLeft -= dt;
    this.battery -= BATTERY_DRAIN * dt;
    this.gateT += dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time'); return; }
    if (this.battery <= 0) { this.battery = 0; this.endRun(false, 'Battery died'); return; }

    this.acc1Hz += dt;
    if (this.acc1Hz >= 1) {
      this.acc1Hz -= 1;
      this.currentMag = 2.2 * Math.pow(1.1, this.gate) * (0.85 + 0.3 * Math.sin(this.t * 0.7));
    }

    const inp = this.game.input;
    if (inp.down('KeyA')) this.yaw += 2.0 * dt;
    if (inp.down('KeyD')) this.yaw -= 2.0 * dt;
    const thrust = (inp.down('KeyW') ? 13 : 0) + (inp.down('KeyS') ? -7 : 0);
    this.px += Math.sin(this.yaw) * thrust * dt + this.currentMag * dt;
    this.pz += Math.cos(this.yaw) * thrust * dt + this.currentMag * 0.35 * dt;
    this.py = -7 + Math.sin(this.t * 1.6) * 0.25;
    this.px = THREE.MathUtils.clamp(this.px, CX - 55, CX + 55);
    this.pz = THREE.MathUtils.clamp(this.pz, CZ + 6, CZ + 115);
    this.drone.position.set(this.px, this.py, this.pz);
    this.drone.rotation.y = this.yaw;
    this.drone.rotation.z = Math.sin(this.t * 2.2) * 0.06;

    for (const j of this.jellyData) j.cd = Math.max(0, j.cd - dt);
    for (let i = 0; i < this.jellies.length; i++) {
      const j = this.jellyData[i];
      j.x += Math.sin(this.t * j.speed + j.ph) * dt * 2.2;
      j.z += Math.cos(this.t * j.speed * 0.6 + j.ph) * dt * 1.1;
      if (j.x < CX - 45) j.x = CX + 45; else if (j.x > CX + 45) j.x = CX - 45;
      const y = j.y + Math.sin(this.t * 1.4 + j.ph) * 0.4;
      this.jellies[i].position.set(j.x, y, j.z);
      this.jellies[i].rotation.y += dt * 0.4;
      if (j.cd <= 0 && Math.hypot(j.x - this.px, y - this.py, j.z - this.pz) < TOUCH_R) {
        j.cd = 2;
        this.timeLeft -= 10;
        this.battery -= 20;
        this.game.shake = Math.max(this.game.shake ?? 0, 0.25);
        this.game.bus.emit('toast', { big: 'JELLYFISH STING!', small: '-10 seconds, -20 battery' });
      }
    }

    const g = GATES[this.gate];
    if (g) {
      this.blip.x = g.x; this.blip.z = g.z;
      this.game.frameBlips.push(this.blip);
      const d = Math.hypot(this.px - g.x, this.py - g.y, this.pz - g.z);
      if (d < GATE_3D) {
        (this.game as any).interact?.offer({
          id: 'underwater-drone-reef-gate', x: g.x, y: g.y, z: g.z, r: GATE_R, priority: 6, hold: HOLD_T,
          label: `Thread gate ${this.gate + 1}/5 - hold to work`,
          act: () => this.completeGate(),
        });
      }
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`REEF DRONE  GATE ${this.gate + 1}/5  ·  BATTERY ${Math.round(this.battery)}%  ·  ${mm}:${String(ss).padStart(2, '0')}  ·  CURRENT ${this.currentMag.toFixed(1)} m/s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.gates.dispose();
    this.coral.geometry.dispose();
    this.coral.dispose();
    for (const j of this.jellies) {
      j.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); if (m === j.children[0]) (m.material as THREE.Material).dispose(); } });
    }
    this.drone?.geometry.dispose();
    this.hud?.remove();
    delete (this.game as any).underwaterDroneReefRun;
  }
}
