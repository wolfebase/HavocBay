import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 2300, CZ = 690, GY = 56.5;
const NEAR = 300;
const SESSION_S = 240;
const RING_LIFE = 6;
const GATE_N = 5;
const GATE_DX = 11;
const GATE_Y = GY + 1.6;
const ACCENT = 0x35e0ff;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface SmokeRing {
  mesh: THREE.Mesh;
  x: number; z: number; age: number; speed: number; radius: number; alive: boolean;
}

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SmokeRingRelay implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gates: InstBatch | null = null;
  private rings: SmokeRing[] = [];
  private ringMat: THREE.MeshStandardMaterial;
  private ringGeo: THREE.TorusGeometry;
  private fan: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private running = false;
  private left = 0;
  private chain = 0;
  private scored = 0;
  private clean = true;
  private prev: SmokeRing | null = null;
  private charging = false;
  private charge = 0;
  private breathAcc = 0;
  private best = 0;
  private gateShown = -1;

  constructor(private game: Game) {
    (game as any).smokeRingRelay = this;
    this.group.name = 'smoke-ring-relay';
    this.game.gfx.scene.add(this.group);
    this.ringMat = mats.unique({ color: 0xdde8ee, roughness: 0.9, transparent: true, opacity: 0.55, depthWrite: false });
    this.ringGeo = new THREE.TorusGeometry(1, 0.16, 8, 24);
    this.myGeos.push(this.ringGeo);
    this.buildRig();
    this.buildProps();
    this.buildGates();
    for (let i = 0; i < 4; i++) {
      const mesh = new THREE.Mesh(this.ringGeo, this.ringMat);
      mesh.visible = false;
      mesh.castShadow = false;
      this.group.add(mesh);
      this.rings.push({ mesh, x: 0, z: CZ, age: 0, speed: 0, radius: 1, alive: false });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-smoke-ring-relay') ?? '{}').best) || 0; } catch { /* first run */ }
    this.refreshGates();
  }

  private buildRig() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) => {
      const g = geo.toNonIndexed();
      if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
      g.translate(x, y, z);
      parts.push(coloured(g, 0x000000));
    };
    // colours are painted after merge below via a parallel list: rebuild with colour before translate
    parts.length = 0;
    const add = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, ry = 0) => {
      const g = geo.toNonIndexed();
      if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
      g.translate(x, y, z);
      parts.push(coloured(g, color));
    };
    void push;
    // frame: two A-legs, crossbar, fan housing, nozzle, tank, base pad
    add(new THREE.BoxGeometry(0.28, 2.6, 0.28), 0x37424c, CX - 1.1, GY + 1.3, CZ - 0.9);
    add(new THREE.BoxGeometry(0.28, 2.6, 0.28), 0x37424c, CX - 1.1, GY + 1.3, CZ + 0.9);
    add(new THREE.BoxGeometry(0.28, 2.6, 0.28), 0x2c353d, CX - 1.1, GY + 1.3, CZ - 0.9, 0.35);
    add(new THREE.BoxGeometry(0.28, 2.6, 0.28), 0x2c353d, CX - 1.1, GY + 1.3, CZ + 0.9, -0.35);
    add(new THREE.BoxGeometry(0.24, 0.24, 2.4), 0x4a5866, CX - 1.1, GY + 2.5, CZ);
    add(new THREE.CylinderGeometry(1.15, 1.15, 0.5, 20), 0x22303a, CX - 0.5, GY + 1.6, CZ, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.55, 0.8, 1.6, 14), 0x35e0ff, CX + 0.6, GY + 1.6, CZ, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.85, 0.85, 2.0, 14), 0x8a5a3a, CX - 1.7, GY + 1.0, CZ);
    add(new THREE.BoxGeometry(0.3, 0.3, 2.6), 0x35e0ff, CX - 1.1, GY + 0.45, CZ);
    add(new THREE.BoxGeometry(4.4, 0.18, 4.4), 0x3a4248, CX - 0.4, GY + 0.09, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    // spinning fan disc in front of the housing
    const fanGeo = new THREE.CylinderGeometry(0.95, 0.95, 0.12, 20);
    this.myGeos.push(fanGeo);
    this.fan = new THREE.Mesh(fanGeo, mats.basic({ color: 0x9fefff }));
    this.fan.rotation.x = Math.PI / 2;
    this.fan.position.set(CX - 0.25, GY + 1.6, CZ);
    this.fan.castShadow = false;
    this.group.add(this.fan);
  }

  private buildProps() {
    props.add(this.group, 'stall', { x: CX - 5, y: GY, z: CZ + 5.5, rotY: 0.35, text: 'SMOKE', color: ACCENT });
    props.add(this.group, 'lamp', { x: CX - 3.5, y: GY, z: CZ - 5.5 });
    props.add(this.group, 'floodlight', { x: CX + 4, y: GY, z: CZ - 6.5, rotY: -0.4, color: ACCENT });
    props.add(this.group, 'neon', { x: CX - 0.5, y: GY + 4.4, z: CZ - 5.8, text: 'SMOKE', color: ACCENT });
    props.add(this.group, 'crates', { x: CX + 5.5, y: GY, z: CZ + 5, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX + 2, y: GY, z: CZ + 7, rotY: 0.2 });
  }

  private buildGates() {
    this.gates = inst.batch('hoop', GATE_N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    for (let i = 0; i < GATE_N; i++) {
      _m.makeTranslation(CX + GATE_DX * (i + 1), GATE_Y, CZ);
      this.gates.setMatrixAt(i, _m);
    }
  }

  private refreshGates() {
    if (!this.gates) return;
    const target = this.running ? Math.min(this.scored, GATE_N - 1) : -1;
    if (target === this.gateShown) return;
    this.gateShown = target;
    for (let i = 0; i < GATE_N; i++) {
      _c.setHex(i === target ? ACCENT : i < this.scored ? 0x3cdc5a : 0x3a4a55);
      this.gates.setColorAt(i, _c);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  start() { this.tryStart(false); }

  private tryStart(payEntry: boolean) {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('SMOKE RELAY CLOSED', 'Open 10:00 to 18:00'); return; }
    if (payEntry && !charge(this.game, PAY.petty, 'smoke ring relay entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.left = SESSION_S;
    this.chain = 0;
    this.scored = 0;
    this.clean = true;
    this.prev = null;
    this.charging = false;
    this.charge = 0;
    this.clearRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'smoke-ring-relay', text: 'Blow 5 rings through each other' });
    this.game.hud.toast('SMOKE RELAY', 'Hold the prompt to charge, release to blow');
    this.refreshGates();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.charging = false;
    this.prev = null;
    this.clearRings();
    this.refreshGates();
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private clearRings() {
    for (const r of this.rings) { r.alive = false; r.mesh.visible = false; }
  }

  private blow() {
    if (!this.running || this.disposed) return;
    const slot = this.rings.find((r) => !r.alive);
    if (!slot) return;
    const offset = (this.charge - 0.5) * 3.4;
    slot.alive = true;
    slot.x = CX + 1.4;
    slot.z = CZ + offset;
    slot.age = 0;
    slot.speed = 7 + this.charge * 6;
    slot.radius = 1.9;
    slot.mesh.visible = true;
    slot.mesh.position.set(slot.x, GATE_Y, slot.z);
    slot.mesh.scale.setScalar(1);
    slot.mesh.rotation.y = 0;
    this.charging = false;
    this.charge = 0;
    if (!this.prev) this.prev = slot;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1.6, CZ) });
  }

  private breakChain(expired: boolean) {
    if (expired && this.chain > 0) {
      this.clean = false;
      takeUpTo(this.game, PAY.petty, 'smoke ring expired');
      this.game.hud.toast('RING EXPIRED', `-${PAY.petty} dollars, chain broken`);
    } else if (this.chain > 0) {
      this.game.hud.toast('CHAIN BROKEN', 'Thread the last ring before it shrinks');
    }
    this.chain = 0;
  }

  private finish() {
    const pay = this.clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'smoke ring relay' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'smoke-ring-relay' });
    this.game.hud.toast(this.clean ? 'PERFECT RELAY' : 'RELAY COMPLETE', `+${pay} dollars`);
    if (this.scored > this.best) {
      this.best = this.scored;
      try { localStorage.setItem('havocbay-smoke-ring-relay', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    }
    this.stop();
  }

  private updateBreath(dt: number) {
    const p = this.game.player.position;
    const nearRig = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead;
    const down = nearRig && this.game.input.down('KeyE');
    if (down && !this.charging) { this.charging = true; this.charge = 0; }
    if (this.charging) {
      if (down) {
        this.charge = Math.min(1, this.charge + dt / 1.2);
        this.breathAcc += dt;
        if (this.breathAcc >= 0.1) { this.breathAcc = 0; this.setHud(`BREATH ${Math.round(this.charge * 100)}% - release to blow`); }
      } else {
        this.blow();
        this.setHud('');
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.fan) this.fan.rotation.z += d * (this.charging ? 22 : 3);
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && !this.game.dead) {
      if (!this.running) {
        inter.offer({
          id: 'smoke-ring-relay-start', x: CX, y: GY + 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start smoke relay - ${PAY.petty} dollars` : 'Smoke relay - closed 10:00 to 18:00',
          act: () => this.tryStart(true),
        });
      } else {
        // long hold: the prompt button holds KeyE while pressed, we blow on release (or on full hold)
        inter.offer({
          id: 'smoke-ring-relay-blow', x: CX, y: GY + 1, z: CZ, r: 4.5, priority: 5, hold: 1.2,
          label: 'Hold to charge a breath',
          act: () => { if (this.charging) this.blow(); },
        });
        inter.offer({
          id: 'smoke-ring-relay-stop', x: CX, y: GY + 1, z: CZ, r: 4.5, priority: 2,
          label: 'End relay', act: () => this.stop(),
        });
      }
    }
    if (nearPlayer) this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (nearPlayer) this.setHud(this.open() ? `Smoke relay - hold to charge, release to blow (best ${this.best})` : 'Smoke relay open 10:00 to 18:00');
      else this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.game.hud.toast('TIME UP', `Chain ${this.chain} - best ${this.best}`); this.stop(); return; }
    this.updateBreath(d);
    // rings: drift, shrink, expire
    for (const r of this.rings) {
      if (!r.alive) continue;
      const prevX = r.x;
      r.age += d;
      r.x += r.speed * d;
      const shrink = Math.max(0.42, 1 - (r.age / RING_LIFE) * 0.58);
      r.radius = 1.9 * shrink;
      r.mesh.position.set(r.x, GATE_Y, r.z);
      r.mesh.scale.setScalar(shrink);
      r.mesh.material = this.ringMat;
      r.mesh.rotation.y += d * 0.6;
      if (r === this.prev && r.age >= RING_LIFE && this.chain > 0) {
        this.prev = null;
        r.alive = false; r.mesh.visible = false;
        this.breakChain(true);
        continue;
      }
      if (r.age >= RING_LIFE || r.x > CX + 58) { r.alive = false; r.mesh.visible = false; if (r === this.prev) this.prev = null; continue; }
      if (this.prev && r !== this.prev && prevX < this.prev.x && r.x >= this.prev.x) {
        const threaded = Math.abs(r.z - this.prev.z) < this.prev.radius * 0.95;
        const gated = Math.abs(r.z - CZ) < 1.7;
        if (threaded && gated) {
          this.chain++;
          this.scored++;
          this.prev = r;
          this.game.hud.toast(`RING ${this.scored}/5`, this.chain > 1 ? `Chain x${this.chain}` : 'Threaded the last ring');
          if (this.scored >= GATE_N) { this.finish(); return; }
          this.refreshGates();
        } else {
          this.breakChain(false);
          this.prev = r;
        }
      }
    }
    if (!this.charging) {
      this.setHud(`Rings ${this.scored}/5 - chain ${this.chain} - ${Math.ceil(this.left)}s left`);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, chain: this.chain, scored: this.scored, left: Math.max(0, Math.round(this.left)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.gates?.dispose();
    this.gates = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.ringMat.dispose();
    this.hud?.remove();
    delete (this.game as any).smokeRingRelay;
  }
}
