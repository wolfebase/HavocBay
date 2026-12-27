import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 176, CZ = 25; // pavement east of x=164; run lane is x=167.6
const NEAR = 300;
const RUN_TIME = 240;
const START = { x: 176.5, z: 25 }; // pavement east of x=164, back to the house
const OPEN_H = 12, CLOSE_H = 20;
const COLORS = [0xd8121f, 0x2a6fd8, 0x2fa84f, 0xf0b01c, 0x8a3fd8];

interface Roof {
  kind: string;
  x: number;
  z: number;
  yaw: number;
  vehicle: Vehicle | null;
  mesh: THREE.Object3D | null;
  roofY: number;
  hx: number;
  hz: number;
  done: boolean;
  ring: InstHandle | null;
}

// Street row only, and only during a run: cars appear at start, gone at end.
// At rest the kerb shows only a ROOF sign + 2.5 m ring at START (pavement, east of x=164).
const ROOF_DEFS: { kind: string; x: number; z: number; yaw: number }[] = [
  { kind: 'sedan', x: 167.6, z: 30, yaw: 0 },
  { kind: 'suv', x: 167.6, z: 39, yaw: Math.PI },
  { kind: 'sports', x: 167.6, z: 48, yaw: 0 },
  { kind: 'hatchback-sports', x: 167.6, z: 57, yaw: Math.PI },
  { kind: 'muscle', x: 167.6, z: 66, yaw: 0 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.translate(x, y, z);
  return tint(n, hex);
}

export class RoofRunner implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  // Run-only dressing (stair, street cars, beam): hidden at rest.
  private liveGroup = new THREE.Group();
  private startRing: InstHandle | null = null;
  private roofs: Roof[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private chain = 0;
  private bestChain = 0;
  private left = 0;
  private tickAcc = 0;
  private wasHigh = false;
  private gigPaid = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private beam: InstHandle | null = null;
  private blip: Blip = { x: 176.5, z: 30, color: '#ffd23f', size: 10 };

  constructor(private game: Game) {
    (game as any).roofRunner = this;
    this.group.name = 'roof-runner';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'roof-runner-live'; this.liveGroup.visible = false; this.group.add(this.liveGroup);
    // At rest: only a ROOF sign (east of the ring, on the pavement) and a 2.5 m ring at START.
    props.add(this.group, 'sign', { x: 180.3, z: START.z, rotY: -Math.PI / 2, text: 'ROOF', color: 0xffd23f });
    this.startRing = inst.add('ring', { x: START.x, y: 0.05, z: START.z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.buildDressing();
    this.beam = inst.add('beam', { x: 167.6, y: 1.6, z: 30, sx: 1.6, sy: 7, sz: 1.6, color: 0xffd23f, owner: this.liveGroup, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Taken out mid-run'); });
    this.game.bus.on('playerExitVehicle', () => { /* chain checks resume on foot */ });
  }

  private buildDressing() {
    this.buildSpiralStair();
    props.add(this.liveGroup, 'neon', { x: 176.5, y: 4.4, z: 22.2, rotY: -Math.PI / 2, text: 'ROOF\nRUNNER', color: 0xffd23f });
    props.add(this.liveGroup, 'desk', { x: 176.5, z: 28.5, rotY: -Math.PI / 2, text: 'ROOF RUNNER' });
    props.add(this.liveGroup, 'cones', { x: 176.5, z: 22.8, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'lamp', { x: 176.5, z: 31, color: 0xffd23f });
  }

  /** Iron spiral stair: 3 turns, 3.2 m high, old running shoes on the rail. */
  private buildSpiralStair() {
    const sx = 175.9, sz = 25, R = 0.68, STEPS = 18, parts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.09, 0.09, 3.2, 8); pole.translate(sx, 1.6, sz); parts.push(tint(pole, 0x2f3a40));
    for (let i = 0; i < STEPS; i++) {
      const a = (i / STEPS) * Math.PI * 2 * 3, y = (i / STEPS) * 3.2;
      const step = new THREE.BoxGeometry(0.95, 0.07, 0.3); step.rotateY(-a); step.translate(sx + Math.sin(a) * R, y + 0.04, sz + Math.cos(a) * R); parts.push(tint(step, i % 2 ? 0x4a525c : 0x6b7a6e));
      if (i < STEPS - 1) {
        const a2 = ((i + 1) / STEPS) * Math.PI * 2 * 3, rail = new THREE.BoxGeometry(0.06, 0.06, 0.42);
        rail.rotateY(-(a + a2) / 2); rail.translate(sx + Math.sin(a) * 1.05, y + 0.95, sz + Math.cos(a) * 1.05); parts.push(tint(rail, 0x8a6a42));
      }
    }
    const top = new THREE.CylinderGeometry(1.05, 1.05, 0.08, 12); top.translate(sx, 3.24, sz); parts.push(tint(top, 0x4a525c));
    const sa = Math.PI * 1.5, sy = 1.55;
    for (const off of [-0.12, 0.12]) {
      const sole = new THREE.BoxGeometry(0.13, 0.05, 0.3); sole.rotateY(-sa + off); sole.translate(sx + Math.sin(sa) * 1.05, sy, sz + Math.cos(sa) * 1.05); parts.push(tint(sole, 0xefe4cc));
      const upper = new THREE.BoxGeometry(0.11, 0.13, 0.24); upper.rotateY(-sa + off); upper.translate(sx + Math.sin(sa) * 1.05, sy + 0.09, sz + Math.cos(sa) * 1.05); parts.push(tint(upper, 0x8d4f3f));
    }
    const geo = mergeGeometries(parts, false); parts.forEach((pp) => pp.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true;
    this.liveGroup.add(mesh);
  }

  private clearRoofs() {
    for (const r of this.roofs) {
      if (r.vehicle && !r.vehicle.destroyed && this.game.player.vehicle !== r.vehicle) {
        try { this.game.removeVehicle(r.vehicle); } catch { /* already gone */ }
      }
      if (r.mesh) {
        this.group.remove(r.mesh);
        r.mesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const gi = this.myGeos.indexOf(m.geometry); if (gi >= 0) this.myGeos.splice(gi, 1); } });
      }
      r.ring?.remove();
    }
    this.roofs.length = 0;
  }

  private spawnRoofs() {
    this.clearRoofs();
    const defs = ROOF_DEFS;
    const canSpawn = typeof (this.game as any).spawnVehicle === 'function';
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i];
      const kind = d.kind in VEHICLE_SPECS ? d.kind : 'sedan';
      const spec = VEHICLE_SPECS[kind] ?? VEHICLE_SPECS.sedan;
      const x = d.x, z = d.z;
      let vehicle: Vehicle | null = null;
      let mesh: THREE.Object3D | null = null;
      if (canSpawn) {
        try {
          vehicle = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), d.yaw, COLORS[i % COLORS.length]);
          vehicle.input.handbrake = true;
        } catch { vehicle = null; }
      }
      if (!vehicle) mesh = this.makeFallbackCar(x, z, COLORS[i % COLORS.length]);
      const roofY = vehicle ? vehicle.position.y + vehicle.spec.cy + vehicle.spec.hy + 0.1 : 1.45;
      const ring = inst.add('ring', { x, y: roofY + 0.06, z, scale: 1.6, color: 0x9fb4c8, owner: this.liveGroup });
      this.roofs.push({ kind, x, z, yaw: d.yaw, vehicle, mesh, roofY, hx: spec.hx, hz: spec.hz, done: false, ring });
    }
  }

  private makeFallbackCar(x: number, z: number, color: number): THREE.Object3D {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.8, 0.55, 4.4), 0, 0.55, 0, color));
    parts.push(part(new THREE.BoxGeometry(1.55, 0.5, 2.2), 0, 1.05, -0.2, 0x1b2c3e));
    parts.push(part(new THREE.BoxGeometry(1.7, 0.12, 4.55), 0, 1.32, 0, color));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), -0.6, 0.35, 2.25, 0xfff2b0));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), 0.6, 0.35, 2.25, 0xfff2b0));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), -0.6, 0.35, -2.25, 0xff3020));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, -2.25), 0, 0, 0, 0));
    parts.pop();
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), 0.6, 0.35, -2.25, 0xff3020));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    const g = new THREE.Group();
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.5 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    g.position.set(x, 0, z);
    this.liveGroup.add(g);
    return g;
  }

  private roofPos(r: Roof): { x: number; z: number; y: number } {
    if (r.vehicle && !r.vehicle.destroyed) return { x: r.vehicle.position.x, z: r.vehicle.position.z, y: r.vehicle.position.y + r.vehicle.spec.cy + r.vehicle.spec.hy + 0.1 };
    return { x: r.x, z: r.z, y: r.roofY };
  }

  private onHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private start() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.onHours()) { this.game.hud.toast('ROOF RUNNER CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.spawnRoofs(); // street row for the run
    this.liveGroup.visible = true;
    for (const r of this.roofs) {
      r.done = false;
      if (r.ring) { r.ring.set(r.x, this.roofPos(r).y + 0.06, r.z, 1.6); r.ring.setColor(0x9fb4c8); r.ring.setVisible(true); }
    }
    this.active = true; this.idx = 0; this.chain = 0; this.left = RUN_TIME; this.tickAcc = 0; this.wasHigh = false; this.gigPaid = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'roof-runner', text: 'Chain 5 car roofs' });
    this.game.hud.toast('ROOF RUNNER', 'Jump roof to roof - do not touch the ground');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.liveGroup.visible = false; this.beam?.setVisible(false);
    this.clearRoofs(); // street row gone: only the ROOF sign + start ring remain
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'roof-runner', text: why });
    this.game.hud.toast(ok ? 'ROOF RUNNER CLEAR' : 'ROOF RUNNER OVER', why);
    if (ok) (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private addHeat(h: number) {
    try { (this.game.wanted as any)?.addHeat?.(h); } catch { /* wanted may not be ready */ }
  }

  private tick() {
    if (!this.active) return;
    this.left -= 1;
    if (this.left <= 0) { this.end(false, `Time up - ${this.idx} of 5 roofs`); return; }
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    const cur = this.roofs[this.idx];
    if (cur && !cur.done) {
      const rp = this.roofPos(cur);
      const dx = p.position.x - rp.x, dz = p.position.z - rp.z;
      const lx = dx * Math.cos(cur.yaw) - dz * Math.sin(cur.yaw);
      const lz = dx * Math.sin(cur.yaw) + dz * Math.cos(cur.yaw);
      if (Math.abs(p.position.y - rp.y) < 0.9 && Math.abs(lx) < cur.hx + 0.6 && Math.abs(lz) < cur.hz + 0.6) {
        this.land(cur, rp);
        return;
      }
    }
    if (this.wasHigh && p.grounded && p.position.y < 0.6) {
      this.wasHigh = false;
      if (this.chain > 0) {
        this.chain = 0;
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('FALL!', 'Chain reset - 10 seconds lost');
      }
    }
  }

  private land(cur: Roof, rp: { x: number; z: number; y: number }) {
    cur.done = true;
    this.chain++;
    this.bestChain = Math.max(this.bestChain, this.chain);
    const pay = PAY.petty + (this.chain - 1) * 20;
    this.game.bus.emit('cash', { amount: pay, reason: 'roof runner' });
    this.addHeat(6);
    if (cur.ring) { cur.ring.setColor(0x3cdc5a); cur.ring.setVisible(true); }
    if (this.chain >= 5 && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'roof runner chain of 5' });
      this.game.hud.toast('CHAIN OF 5!', `Gig banked - ${PAY.gig} dollars`);
    } else {
      this.game.hud.toast(`ROOF ${this.idx + 1}/5`, `Chain x${this.chain} - +${pay} dollars`);
    }
    this.wasHigh = false;
    this.idx++;
    if (this.idx >= this.roofs.length) this.end(true, `All 5 roofs - best chain ${this.bestChain}`);
    else this.game.bus.emit('mission', { kind: 'checkpoint', id: 'roof-runner', text: `Roof ${this.idx + 1} of 5` });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = this.active;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player;
    if (this.active) {
      if (p.position.y > 1.2 && !p.vehicle) this.wasHigh = true;
      this.tickAcc += dt;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
      if (this.active) {
        const cur = this.roofs[this.idx];
        if (cur) {
          const rp = this.roofPos(cur);
          this.blip.x = rp.x; this.blip.z = rp.z;
          this.game.frameBlips.push(this.blip);
          if (cur.ring) {
            cur.ring.set(rp.x, rp.y + 0.06, rp.z, 1.6 + Math.sin(this.game.time * 5) * 0.25);
            cur.ring.setColor(0xffd23f);
          }
        }
        if (this.beam) {
          const rp = cur ? this.roofPos(cur) : { x: 167.6, z: 30, y: 1.4 };
          this.beam.set(rp.x, rp.y + 0.1, rp.z, 1.6);
          this.beam.setVisible(true);
        }
        this.setHud(`ROOF RUNNER ${this.idx}/5 - chain x${this.chain} - ${Math.ceil(this.left)}s`);
      }
    } else {
      if (this.beam) this.beam.setVisible(false);
      const open = this.onHours();
      if (!p.vehicle && !this.game.dead && open && (p.position.x - START.x) ** 2 + (p.position.z - START.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'roof-runner-start', x: START.x, y: 1, z: START.z, r: 5, priority: 3,
          label: `Start Roof Runner - chain 5 roofs, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud('ROOF RUNNER - tap the prompt to start');
      } else this.setHud(open ? '' : (p.position.x - START.x) ** 2 + (p.position.z - START.z) ** 2 < 100 ? `Roof Runner opens ${OPEN_H}:00` : '');
    }
    if (!this.active) {
      for (const r of this.roofs) {
        if (r.ring) {
          const rp = this.roofPos(r);
          r.ring.set(rp.x, rp.y + 0.06, rp.z, 1.6);
          if (!r.done) r.ring.setColor(0x9fb4c8);
        }
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, roofs: this.roofs.length, done: this.idx, chain: this.chain, bestChain: this.bestChain, timeLeft: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRoofs();
    this.startRing?.remove(); this.startRing = null;
    this.beam?.remove(); this.beam = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).roofRunner;
  }
}
