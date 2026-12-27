import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 428, CZ = 104;
const NEAR = 300;
const RADIUS = 12;          // magnet well reach
const CATCH_R = 5;          // gold catch reach
const SESSION = 240;        // 4 minutes
const LIFT_H = 6.5;
const LIFT_T = 2.1;         // seconds to hoist a wreck
const HANG_T = 4.2;         // wreck hangs this long before the gold drops
const GOLD_FALL = 1.1;
const DROP_PENALTY = 10;

interface WellDef { x: number; z: number; wx: number; wz: number } // well centre + wreck parking spot
const WELLS: WellDef[] = [
  { x: 428, z: 63, wx: 435, wz: 63 },
  { x: 428, z: 145, wx: 435, wz: 145 },
  { x: 346, z: 104, wx: 346, wz: 111 },
  { x: 510, z: 104, wx: 510, wz: 111 },
  { x: 428, z: 104, wx: 435, wz: 104 },
];

interface Wreck {
  mesh: THREE.Mesh;
  state: 'parked' | 'lifting' | 'hanging' | 'dropping' | 'falling' | 'done';
  t: number;               // time in current state
  y: number;               // current height
  px: number; pz: number;  // parking spot
  gold: InstHandle | null;
  goldY: number;
  goldT: number;
  awayT: number;           // time spent out of reach while hanging
  yaw: number;
}

const _imp = { x: 0, y: 0, z: 0 };
const _m = new THREE.Matrix4();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class GravityWellJunkyard implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private wrecks: Wreck[] = [];
  private wreckGeo: THREE.BufferGeometry | null = null;
  private rings: InstBatch | null = null;
  private beam: InstHandle | null = null;
  private truck: import('../entities/Vehicle').Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private caught = 0;
  private failed = 0;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).gravityWellJunkyard = this;
    this.group.name = 'gravity-well-junkyard';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildWrecks();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnTruck();
  }

  private buildDressing() {
    const g = this.group;
    props.add(g, 'neon', { x: CX + 14, y: 4.2, z: CZ - 6, rotY: -Math.PI / 2, text: 'WELL', color: 0xffc832 });
    props.add(g, 'crates', { x: CX + 13, z: CZ + 4, rotY: 0.25, color: 0xb07a3a });
    props.add(g, 'crates', { x: CX + 15.5, z: CZ + 9, rotY: -0.2, color: 0x7a6a4a });
    props.add(g, 'barrier', { x: CX + 12, z: CZ - 10, rotY: 0.1, color: 0xff8c1a });
    props.add(g, 'barrier', { x: CX + 15, z: CZ - 10, rotY: -0.08, color: 0xff8c1a });
    props.add(g, 'lamp', { x: CX + 13, z: CZ + 1, color: 0xffd27a });
    props.add(g, 'cones', { x: CX + 11, z: CZ + 13, rotY: Math.PI / 2, color: 0xff6a1a });
    props.add(g, 'pallets', { x: CX + 15, z: CZ - 13, rotY: 0.3, color: 0x8a6a40 });
    // one batch for all five well rings; one beam for the live well
    this.rings = inst.batch('ring', WELLS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(12, 1, 12) });
    for (let i = 0; i < WELLS.length; i++) {
      _m.makeTranslation(WELLS[i].x, 0.06, WELLS[i].z);
      this.rings.setMatrixAt(i, _m);
    }
    this.beam = inst.add('beam', { x: CX, y: 4, z: CZ, sx: 2, sy: 16, sz: 2, color: 0xffd23f, owner: this.group });
    this.beam.setVisible(false);
  }

  private buildWrecks() {
    const body = tint(new THREE.BoxGeometry(3.9, 0.7, 1.7).translate(0, 0.75, 0), 0x8a4a22);
    const cabin = tint(new THREE.BoxGeometry(1.9, 0.65, 1.55).translate(-0.2, 1.42, 0), 0x6e3a1c);
    const hood = tint(new THREE.BoxGeometry(0.9, 0.35, 1.5).translate(1.7, 1.12, 0), 0x9a5426);
    const rust = tint(new THREE.BoxGeometry(3.95, 0.18, 1.75).translate(0, 0.32, 0), 0x4a2c14);
    const parts: THREE.BufferGeometry[] = [body, cabin, hood, rust];
    for (const [wx, wz] of [[-1.35, 0.85], [-1.35, -0.85], [1.35, 0.85], [1.35, -0.85]] as const) {
      parts.push(tint(new THREE.BoxGeometry(0.55, 0.55, 0.32).translate(wx, 0.28, wz), 0x1c1c1e));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.wreckGeo = geo;
    const mat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.35 });
    for (let i = 0; i < WELLS.length; i++) {
      const w = WELLS[i];
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(w.wx, 0, w.wz);
      mesh.rotation.y = i % 2 ? 0.35 : -0.3;
      this.group.add(mesh);
      const gold = inst.add('box', { x: w.x, y: 0.3, z: w.z, sx: 0.7, sy: 0.35, sz: 0.35, color: 0xffd23f, owner: this.group });
      gold.setVisible(false);
      this.wrecks.push({ mesh, state: 'parked', t: 0, y: 0, px: w.wx, pz: w.wz, gold, goldY: 0, goldT: 0, awayT: 0, yaw: mesh.rotation.y });
    }
  }

  private spawnTruck() {
    try {
      const kind = 'truck' in VEHICLE_SPECS ? 'truck' : ('van' in VEHICLE_SPECS ? 'van' : 'sedan');
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 14, 0.9, CZ - 4), -Math.PI / 2, 0x8a6a2a);
      v.input.handbrake = true;
      this.truck = v;
    } catch { this.truck = null; }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.idx = 0; this.left = SESSION; this.caught = 0; this.failed = 0;
    for (const w of this.wrecks) {
      w.state = 'parked'; w.t = 0; w.y = 0; w.awayT = 0;
      w.mesh.visible = true;
      w.mesh.position.set(w.px, 0, w.pz);
      w.mesh.rotation.y = w.yaw;
      w.gold?.setVisible(false);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'gravity-well-junkyard', text: 'Lift 5 wrecks, catch the gold' });
    this.game.hud.toast('GRAVITY WELL', 'Drive into a ring - the magnet does the lifting');
  }

  private stop(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    for (const w of this.wrecks) {
      if (w.state !== 'done') { w.state = 'parked'; w.t = 0; w.y = 0; w.mesh.position.set(w.px, 0, w.pz); w.mesh.rotation.y = w.yaw; }
      w.gold?.setVisible(false);
    }
    this.beam?.setVisible(false);
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'gravity-well-junkyard' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.pulse += dt;
    const p = this.game.player.position;
    if (!this.active) {
      this.setHud('');
      // start offer on the sidewalk, also offered while driving (vehicleOk)
      if (!this.game.dead && this.isOpen() && (p.x - (CX + 13)) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'gravity-well-junkyard', x: CX + 13, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: `Lift the wrecks - ${PAY.job} dollars each, ${PAY.gig} for all 5`,
          act: () => this.start(),
        });
      }
      return;
    }
    // session live: one blip on the current well, beam over its ring, HUD countdown
    const w = WELLS[this.idx];
    if (w) {
      this.blip.x = w.x; this.blip.z = w.z;
      this.game.frameBlips.push(this.blip);
      const on = 0.7 + Math.sin(this.pulse * 4) * 0.3;
      this.beam?.setTRS(w.x, 4, w.z, 2 * on, 16, 2);
      this.beam?.setVisible(true);
    } else this.beam?.setVisible(false);
    this.setHud(`WELL ${this.caught + this.failed + 1}/5 - ${Math.max(0, Math.ceil(this.left))}s - gold ${this.caught}`);
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    this.left -= dt;
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP', `Gold caught: ${this.caught}/5`);
      this.stop(false);
      return;
    }
    const w = this.wrecks[this.idx];
    if (!w) { this.stop(false); return; }
    const def = WELLS[this.idx];
    const p = this.game.player.position;
    const inReach = (p.x - def.x) ** 2 + (p.z - def.z) ** 2 < RADIUS * RADIUS;
    const vehicle = this.game.player.vehicle ?? null;
    const vpos = vehicle ? vehicle.position : p;

    if (w.state === 'parked') {
      if (inReach && vehicle) {
        w.state = 'lifting'; w.t = 0;
        this.game.hud.toast('MAGNET ON', 'Stay in the ring - heavy wrecks drag you');
      }
      return;
    }
    if (w.state === 'lifting') {
      w.t += dt;
      const k = Math.min(1, w.t / LIFT_T);
      w.y = LIFT_H * (1 - (1 - k) * (1 - k));
      w.mesh.position.set(w.px + (def.x - w.px) * k, w.y, w.pz + (def.z - w.pz) * k);
      w.mesh.rotation.y = w.yaw + Math.sin(w.t * 2.1) * 0.12 * k;
      if (k >= 1) { w.state = 'hanging'; w.t = 0; w.awayT = 0; }
      return;
    }
    if (w.state === 'hanging') {
      w.t += dt;
      // heavy wreck hanging over the well drags the driver off course (G2/G7 flavour)
      if (vehicle && inReach) {
        const lv = vehicle.body.linvel();
        _imp.x = -lv.x * 1.6 * dt; _imp.y = 0; _imp.z = -lv.z * 1.6 * dt;
        vehicle.body.applyImpulse(_imp, true);
      }
      w.mesh.position.x = def.x + Math.sin(w.t * 1.3) * 0.35;
      w.mesh.position.z = def.z + Math.cos(w.t * 1.1) * 0.35;
      w.mesh.rotation.z = Math.sin(w.t * 1.3) * 0.08;
      if (!inReach) {
        w.awayT += dt;
        if (w.awayT > 1) { // wreck drops
          w.state = 'falling'; w.t = 0;
          this.left -= DROP_PENALTY;
          this.game.hud.toast('WRECK DROPPED', `-${DROP_PENALTY} seconds`);
          return;
        }
      } else w.awayT = 0;
      if (w.t >= HANG_T) {
        w.state = 'dropping'; w.t = 0; w.goldY = LIFT_H - 0.6; w.goldT = 0;
        w.gold?.setVisible(true);
      }
      return;
    }
    if (w.state === 'dropping') {
      w.t += dt;
      w.goldY -= 13 * dt;
      w.goldT += dt;
      const gold = w.gold;
      if (gold) gold.setTRS(def.x, Math.max(0.3, w.goldY), def.z, 0.7, 0.35, 0.35);
      if (w.goldY <= 0.3) {
        const near = (vpos.x - def.x) ** 2 + (vpos.z - def.z) ** 2 < CATCH_R * CATCH_R;
        w.state = 'done'; w.gold?.setVisible(false);
        if (near) {
          this.caught++;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'gravity well gold' });
          this.game.hud.toast('GOLD CAUGHT', `+${PAY.job} dollars`);
        } else {
          this.failed++;
          this.game.hud.toast('GOLD MISSED', 'Drive under the falling bar');
        }
        if (this.caught === WELLS.length) {
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all five gravity wells' });
          this.game.hud.toast('ALL FIVE LIFTED', `Gig bonus +${PAY.gig} dollars`);
          this.stop(true);
          return;
        }
        if (this.idx + 1 < WELLS.length) { this.idx++; this.setHud(''); }
        else this.stop(false);
      }
      return;
    }
    if (w.state === 'falling') {
      w.t += dt;
      w.y = Math.max(0, w.y - 22 * dt);
      w.mesh.position.y = w.y;
      if (w.y <= 0) { w.state = 'parked'; w.t = 0; w.mesh.rotation.z = 0; w.mesh.position.set(w.px, 0, w.pz); w.mesh.rotation.y = w.yaw; }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      caught: this.caught,
      failed: this.failed,
      well: this.idx + 1,
      timeLeft: Math.max(0, Math.ceil(this.left)),
      open: this.isOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.truck && this.truck !== this.game.player.vehicle && !this.truck.destroyed) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.wreckGeo) m.geometry.dispose(); });
    if (this.wreckGeo) this.wreckGeo.dispose();
    for (const w of this.wrecks) w.gold?.remove();
    this.rings?.handles.forEach((h) => h.remove());
    this.rings = null;
    this.beam?.remove();
    this.beam = null;
    this.wrecks.length = 0;
    this.hud?.remove();
    delete (this.game as any).gravityWellJunkyard;
  }
}
