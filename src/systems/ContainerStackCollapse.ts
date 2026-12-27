import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Rust Docks yard (-369, 205): six 3-high container stacks on wooden blocks.
// The top container of every stack leans; the player decides once per stack:
// TIP pays double but locks that lane for the rest of the run (a later stack
// in a locked lane costs 10 s), BRACE pays steady and keeps every lane open.
// Six stacks bank PAY.gig; a clean yard (no locked-lane decision) clears 25 heat.

const CX = -369, CZ = 205;
const NEAR = 300;
const RUN_SECS = 180;
const ENTRY = PAY.petty;
const GOLD = 0xffc93c, RED = 0xff5544, TEAL = 0x2fd8c8, RUST = 0xa85a30;
const GOLD_CSS = '#ffc93c';

interface StackDef { x: number; z: number; color: number; lane: number; leanDx: number; leanDz: number; }
const STACKS: StackDef[] = [
  { x: -369, z: 205, color: 0xa8382a, lane: 1, leanDx: 1, leanDz: 0.25 },
  { x: -385, z: 196, color: 0x1e5a9a, lane: 0, leanDx: 0.6, leanDz: 1 },
  { x: -353, z: 196, color: 0x2f7a4a, lane: 2, leanDx: -0.6, leanDz: 1 },
  { x: -385, z: 214, color: 0xd8742a, lane: 0, leanDx: 0.6, leanDz: -1 },
  { x: -353, z: 214, color: 0x8a8e92, lane: 2, leanDx: -0.6, leanDz: -1 },
  { x: -369, z: 222, color: 0xd8b02a, lane: 1, leanDx: -1, leanDz: 0.25 },
];
const TOP_Y = 5.4; // top container centre (blocks 0.35 + two 2.5-high containers)

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (yaw) g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw));
  return paint(g.translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}
// One container body with corrugation ribs, trim and a darker foot - weathered, not a plain box.
function containerParts(x: number, y: number, z: number, hex: number, yaw = 0): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  out.push(box(x, y, z, 6.1, 2.5, 2.4, hex, yaw));
  for (let i = -2; i <= 2; i++) out.push(box(x + i * 1.15, y, z + 1.24, 0.22, 2.3, 0.06, 0x2a2c30, yaw));
  for (let i = -2; i <= 2; i++) out.push(box(x + i * 1.15, y, z - 1.24, 0.22, 2.3, 0.06, 0x2a2c30, yaw));
  out.push(box(x, y + 1.32, z, 6.2, 0.12, 2.5, 0xd8d0bc, yaw));
  out.push(box(x, y - 1.32, z, 6.2, 0.12, 2.5, 0x3a3a3e, yaw));
  return out;
}

export class ContainerStackCollapse implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private left = 0;
  private elapsed = 0;
  private doneCount = 0;
  private clean = true;
  private lockedLane = -1; // lane locked by a tip; -1 = none (first tip locks, later tips in other lanes lock theirs too)
  private lockedLanes = [false, false, false];
  private states: ('pending' | 'tipped' | 'braced')[] = STACKS.map(() => 'pending');
  private leans = new Float32Array(STACKS.length);
  private truck: Vehicle | null = null;
  private truckCd = 0;
  private tops!: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x332211, emissive: TEAL, emissiveIntensity: 1.2, roughness: 0.5 });
  private lamp!: THREE.Mesh;
  private blip: Blip = { x: CX, z: CZ, color: GOLD_CSS, size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private colScratch: THREE.Color[] = [];
  private topsColoured = false;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private axis = new THREE.Vector3();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private wins = 0;

  constructor(private game: Game) {
    (game as any).containerStackCollapse = this;
    this.group.name = 'container-stack-collapse';
    this.runGroup.name = 'container-stack-collapse-run';
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildRun();
    this.tops = inst.batch('box', STACKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(6.1, 2.5, 2.4) });
    this.lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), this.lampMat);
    this.lamp.position.set(CX + 3.2, TOP_Y, CZ + 1.4);
    this.group.add(this.lamp);
    this.myGeos.push(this.lamp.geometry);
    this.myMats.push(this.lampMat);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 7, scale: 3, color: GOLD, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.spawnTruck();
    this.syncTops();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-yard'); });
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-container-stack-collapse') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-container-stack-collapse', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
    try {
      this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 28, 0.9, CZ + 14), Math.PI / 2, RUST);
      this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }

  // Hero stack (lower two containers + blocks), rust gate arch, ground pad. One merged mesh.
  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(CX, 0.08, CZ, 44, 0.16, 34, 0x4a4f55)); // yard pad (flat paint under the stacks)
    parts.push(box(CX, 0.1, CZ + 7, 8, 0.12, 8, 0x5a6068));
    // Hero lower stack on wooden blocks
    parts.push(box(CX, 0.18, CZ, 6.4, 0.36, 2.7, 0x8a6a42));
    parts.push(box(CX - 2, 0.5, CZ, 2.4, 0.28, 2.5, 0x6e5230), box(CX + 2, 0.5, CZ, 2.4, 0.28, 2.5, 0x6e5230));
    for (const p of containerParts(CX, 1.9, CZ, 0xa8382a, 0.02)) parts.push(p);
    for (const p of containerParts(CX, 4.45, CZ, 0x2a8a8a, -0.02)) parts.push(p);
    // Rust gate arch at the yard mouth (east, off the road centre lines)
    const gx = CX + 24, gz = CZ + 14;
    parts.push(box(gx - 4, 3, gz, 0.6, 6, 0.6, RUST), box(gx + 4, 3, gz, 0.6, 6, 0.6, RUST));
    parts.push(box(gx, 6.3, gz, 9.2, 0.55, 0.7, 0x8a3c20));
    parts.push(box(gx, 5.7, gz, 9.2, 0.18, 0.75, GOLD));
    parts.push(cyl(gx - 4, 6.6, gz, 0.12, 0.5, 0xffd98a), cyl(gx + 4, 6.6, gz, 0.12, 0.5, 0xffd98a));
    // Kerb dressing kept off the driving lanes
    parts.push(box(CX - 20, 0.55, CZ - 13, 3.2, 1.1, 1.5, 0x4a5560, 0.3));
    parts.push(box(CX - 20, 1.72, CZ - 13, 3.4, 0.16, 1.7, 0xd8742a, 0.3));
    this.mergeInto(this.group, parts);
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 6.2, text: 'STACK', color: TEAL });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ - 8, color: 0xffd98a });
  }

  // The other five stacks + run dressing. Hidden until a run starts.
  private buildRun() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 1; i < STACKS.length; i++) {
      const d = STACKS[i]; if (!d) continue;
      parts.push(box(d.x, 0.18, d.z, 6.4, 0.36, 2.7, 0x8a6a42));
      parts.push(box(d.x - 2, 0.5, d.z, 2.4, 0.28, 2.5, 0x6e5230), box(d.x + 2, 0.5, d.z, 2.4, 0.28, 2.5, 0x6e5230));
      const lower = i % 2 ? 0x8a8e92 : 0x6a3a7a;
      for (const p of containerParts(d.x, 1.9, d.z, lower, i * 0.03 - 0.05)) parts.push(p);
      for (const p of containerParts(d.x, 4.45, d.z, d.color, -i * 0.02)) parts.push(p);
    }
    this.mergeInto(this.runGroup, parts);
    props.add(this.runGroup, 'floodlight', { x: CX - 16, z: CZ - 12, rotY: 0.6, color: 0xffe9a8 });
    props.add(this.runGroup, 'crates', { x: CX - 14, z: CZ + 13, rotY: 0.4, color: 0xc9a15a });
    props.add(this.runGroup, 'sign', { x: CX + 12, z: CZ - 12, rotY: -0.4, text: 'TIP OR BRACE', color: GOLD });
    props.add(this.runGroup, 'cones', { x: CX + 10, z: CZ + 13, rotY: 0.2, color: 0xff7722 });
    this.runGroup.visible = false;
  }

  private mergeInto(parent: THREE.Object3D, parts: THREE.BufferGeometry[]) {
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, ENTRY, 'container stack shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${ENTRY} dollars to start the shift`); return; }
    this.active = true; this.left = RUN_SECS; this.elapsed = 0; this.doneCount = 0; this.clean = true;
    this.lockedLanes = [false, false, false]; this.lockedLane = -1;
    this.states = STACKS.map(() => 'pending');
    this.leans.fill(0);
    this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'container-stack-collapse', text: 'Tip or brace all 6 stacks' });
    this.game.hud.toast('TIP OR BRACE', `6 stacks - tip pays double but locks the lane - ${RUN_SECS}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.syncTops();
  }

  private async decide(i: number) {
    if (!this.active || this.disposed || this.states[i] !== 'pending') return;
    const d = STACKS[i]; if (!d) return;
    const dlg = (this.game as any).dialogue;
    let pick: unknown = 'brace';
    if (dlg?.play) {
      pick = await dlg.play([{ who: 'Foreman', text: `Stack ${i + 1} is leaning. Tip it for double pay - but that lane stays locked for the rest of the run. Brace it for steady pay and every lane stays open.`, choice: [{ label: 'TIP it - double pay, lane locks', value: 'tip' }, { label: 'BRACE it - steady pay', value: 'brace' }] }]);
      if (this.disposed || !this.active || this.states[i] !== 'pending') return;
    }
    this.resolve(i, pick === 'tip');
  }

  private resolve(i: number, tip: boolean) {
    const d = STACKS[i]; if (!d || this.states[i] !== 'pending') return;
    const locked = this.lockedLanes[d.lane];
    if (locked) { this.left -= 10; this.clean = false; this.game.hud.toast('LOCKED LANE', 'This lane was tipped -10 seconds'); }
    if (tip) {
      this.states[i] = 'tipped';
      if (!locked) { this.lockedLanes[d.lane] = true; this.lockedLane = d.lane; }
      this.game.bus.emit('cash', { amount: PAY.petty * 2, reason: 'stack tipped' });
      this.game.hud.toast(`STACK ${i + 1} TIPPED`, `+${PAY.petty * 2} dollars - lane ${['WEST', 'CENTRE', 'EAST'][d.lane]} locked`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.55, position: new THREE.Vector3(d.x, 1.2, d.z) });
    } else {
      this.states[i] = 'braced';
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stack braced' });
      this.game.hud.toast(`STACK ${i + 1} BRACED`, `+${PAY.petty} dollars - lane stays open`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(d.x, 1.2, d.z) });
    }
    this.doneCount++;
    if (this.doneCount >= STACKS.length) this.finish();
    else this.syncTops();
  }

  private finish() {
    if (!this.active) return;
    this.active = false;
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'container yard cleared' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'container-stack-collapse', text: 'Yard cleared' });
    if (this.clean) { this.game.wanted.addHeat(-25); this.game.hud.toast('YARD BANKED', `+${PAY.gig} dollars - clean yard, 25 heat cleared`); }
    else this.game.hud.toast('YARD BANKED', `+${PAY.gig} dollars - locked-lane time lost`);
    this.runGroup.visible = false;
    this.setHud('');
    this.syncTops();
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'container-stack-collapse', text: why });
      this.game.hud.toast('SHIFT PULLED', why);
      this.game.wanted.addHeat(20);
    }
    this.runGroup.visible = false;
    this.states = STACKS.map(() => 'pending');
    this.setHud('');
    this.syncTops();
  }

  private syncTops() {
    for (let i = 0; i < STACKS.length; i++) {
      const d = STACKS[i]; if (!d) continue;
      let angle = 0, x = d.x, y = TOP_Y, z = d.z;
      const st = this.states[i];
      if (st === 'tipped') { angle = 1.15; x += d.leanDx * 2.6; z += d.leanDz * 2.6; y = 1.6; }
      else if (st === 'braced') { angle = 0; }
      else angle = this.leans[i] * 0.38;
      this.axis.set(d.leanDz, 0, -d.leanDx);
      this.q.setFromAxisAngle(this.axis, angle);
      this.m.compose(this.v.set(x, y, z), this.q, this.s);
      this.tops.setMatrixAt(i, this.m);
      if (!this.topsColoured) { (this.colScratch[i] ??= new THREE.Color()).set(d.color); this.tops.setColorAt(i, this.colScratch[i]); }
    }
    this.topsColoured = true;
    this.tops.instanceMatrix.needsUpdate = true;
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    // Lean lamp breathes with the hero stack's lean; hero top leans gently at rest.
    this.leans[0] = this.active ? Math.min(0.55, 0.12 + this.elapsed * 0.004) : 0.18 + Math.sin(this.game.time * 0.9) * 0.08;
    this.lampMat.emissiveIntensity = 0.8 + (this.leans[0] * 2.2) * (0.5 + 0.5 * Math.sin(this.game.time * 3.2));
    this.lamp.position.set(CX + 3.2 + this.leans[0] * 0.6, TOP_Y, CZ + 1.4);
    if (!this.truck || this.truck.destroyed) { this.truckCd -= dt; if (this.truckCd <= 0) { this.truckCd = 5; this.spawnTruck(); } }
    const p = this.game.player.position;
    if (!this.active) {
      const nearStart = (p.x - CX) ** 2 + (p.z - (CZ + 7)) ** 2 < 49;
      this.setHud(nearStart && !this.game.player.vehicle ? `Tip or brace 6 stacks - ${ENTRY} dollars to start` : '');
      if (nearStart && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'container-stack-start', x: CX, y: 1, z: CZ + 7, r: 6, priority: 5, label: `Container yard - tip or brace - ${RUN_SECS}s - ${PAY.gig} dollars${this.wins ? ` (done ${this.wins}x)` : ''}`, act: () => this.start() });
      }
      this.syncTops();
      return;
    }
    this.elapsed += d; this.left -= d;
    if (this.left <= 0) { this.end(false, 'Out of time - the shift was pulled'); return; }
    let dirty = false;
    for (let i = 1; i < STACKS.length; i++) {
      if (this.states[i] !== 'pending') continue;
      const want = Math.min(0.55, 0.12 + this.elapsed * 0.004 + Math.sin(this.game.time * 0.7 + i * 1.3) * 0.05);
      if (Math.abs(want - this.leans[i]) > 0.01) { this.leans[i] = want; dirty = true; }
    }
    if (dirty) this.syncTops();
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < STACKS.length; i++) {
      if (this.states[i] !== 'pending' || this.game.player.vehicle || this.game.dead) continue;
      const dd = STACKS[i]; if (!dd) continue;
      if ((p.x - dd.x) ** 2 + (p.z - dd.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: `container-stack-${i}`, x: dd.x, y: 1, z: dd.z, r: 5, priority: 6,
          label: `Stack ${i + 1} - tip for double, brace for steady${this.lockedLanes[dd.lane] ? ' - LANE LOCKED: -10s' : ''}`,
          act: () => { void this.decide(i); },
        });
      }
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`STACKS ${this.doneCount}/6 - ${mm}:${String(ss).padStart(2, '0')} left - tip locks a lane, brace keeps it open`);
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, done: this.doneCount, clean: this.clean, lockedLanes: [...this.lockedLanes], timeLeft: this.active ? Math.max(0, Math.ceil(this.left)) : 0, lean: Math.round(this.leans[0] * 100) / 100, wins: this.wins }; }

  dispose() {
    this.disposed = true;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) this.game.removeVehicle(this.truck);
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.tops.dispose();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).containerStackCollapse;
  }
}
