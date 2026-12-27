/**
 * S1369/S2120 - Car Wash Current: the foam follows the current, not the brush.
 * At (287, -225), 08:00-20:00, a vehicleOk offer enters a 3-minute wash
 * (z=-227 entry to z=-182 exit). One current field drives foam, brush
 * pushes and the 3 gates in order: foam advects with currentAt(z), gates
 * only count while the current flows (a stall band drifts through the bay -
 * wait it out), and brushing against the current pushes foam away for -10 s.
 * Shine fills 1 Hz only when centred, flowing and in foam. Keep the pay,
 * the timer, the gutter and trap penalties, and the rival gust.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';

const CX = 287, CZ = -225;
const ENTRY_Z = -227, EXIT_Z = -182, BAY_LEN = 45; // 20 m south: exit 14 m off the -164 road
const HALF_W = 3.4;
const NEAR = 300;
const DURATION = 180;
const FOAM_N = 160;
const RIVAL_X = 298;
const GATE_Z = [ENTRY_Z + 9, ENTRY_Z + 22, ENTRY_Z + 35];
const GATE_HALF = 1.0;
const TRAP_Z0 = ENTRY_Z + 16, TRAP_Z1 = ENTRY_Z + 19;
const STALL_CUR = 0.35; // |current| below this: foam pools, gates will not count

const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class CarWashCurrent implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private waxRing!: InstHandle;
  private brushes: THREE.Mesh[] = [];
  private blip: Blip = { x: CX, z: ENTRY_Z, color: '#39e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private shine = 0;
  private err = 99;
  private inBay = false;
  private hzAcc = 0;
  private penCd = 0;
  private gutCd = 0;
  private gustT = 0;
  private gustSide = 1;
  private gustPending = false;
  private footT = 0;
  private rival: Vehicle | null = null;
  private gateHoops: InstHandle[] = [];
  private gateRings: InstHandle[] = [];
  private trapDisc!: InstHandle;
  private gateState = [0, 0, 0]; // 0 waiting, 1 done, 2 missed, 3 stalled
  private flowShown = [1, 1, 1];
  private brushCd = 0;
  private prevZ = ENTRY_Z;
  private trapArmed = true;
  private trapCd = 0;
  private pendingCar = false;
  private washCar: Vehicle | null = null;
  private rivalZ = -224;
  private rivalDir = 1;
  private foam!: THREE.Points;
  private foamPos!: THREE.BufferAttribute;
  private foamVel = new Float32Array(FOAM_N * 3);
  private foamLife = new Float32Array(FOAM_N);
  private foamMat = mats.uniqueBasic({ color: 0xeaf8ff, transparent: true, opacity: 0.85, depthWrite: false });
  private signMat = mats.unique({ color: 0x06222e, emissive: 0x39e0ff, emissiveIntensity: 0.9, roughness: 0.4 });
  private frontShift: unknown = undefined;

  constructor(private game: Game) {
    (game as any).carWashCurrent = this;
    this.group.name = 'car-wash-current';
    this.frontGroup.name = 'car-wash-front';
    this.liveGroup.name = 'car-wash-live';
    this.liveGroup.visible = false;
    this.group.add(this.frontGroup, this.liveGroup);
    game.gfx.scene.add(this.group);
    // Existing front-shift wash (41, -205) may be streamed out: never depend on it.
    this.frontShift = game.feature('CarWashFrontShift');
    this.buildHall();
    this.buildFoam();
    // At rest: only the WASH sign beside the entry lane and the entry ring.
    props.add(this.frontGroup, 'sign', { x: CX - 5.5, z: ENTRY_Z - 2, rotY: Math.PI / 2, text: 'WASH', color: 0x39e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: ENTRY_Z, scale: 2.5, color: 0x39e0ff, owner: this.frontGroup });
    this.waxRing = inst.add('ring', { x: CX, y: 0.06, z: EXIT_Z + 1, scale: 2.6, color: 0xffd23f, owner: this.liveGroup });
    for (const gz of GATE_Z) {
      this.gateHoops.push(inst.add('hoop', { x: CX, y: 1.6, z: gz, scale: 2.2, color: 0xffd23f, owner: this.liveGroup }));
      this.gateRings.push(inst.add('ring', { x: CX, y: 0.06, z: gz, scale: 1.6, color: 0xffd23f, owner: this.liveGroup }));
    }
    this.trapDisc = inst.add('disc', { x: CX, y: 0.05, z: (TRAP_Z0 + TRAP_Z1) / 2, scale: 3.2, color: 0xff5722, owner: this.liveGroup });
    this.setRunOnly(false);
    // Bay dressing is run-only: it appears with the hall when a wash is live.
    props.add(this.liveGroup, 'stall', { x: CX - 9, z: ENTRY_Z - 5, rotY: Math.PI / 2, text: 'WASH\nWAX', color: 0x39e0ff });
    props.add(this.liveGroup, 'cones', { x: CX + 7, z: ENTRY_Z - 2, rotY: Math.PI / 2, color: 0xff5722 });
    props.add(this.liveGroup, 'barrels', { x: CX + 9, z: EXIT_Z + 5, color: 0x39e0ff });
    props.add(this.liveGroup, 'lamp', { x: CX - 9, z: EXIT_Z + 4, color: 0xffd23f });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down in the wash'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'carwash-current', name: 'CAR WASH', glyph: 'W', bg: '#0e7a9e',
        rows: () => [
          { t: 'Car Wash Current', s: this.active ? `${Math.ceil(this.timeLeft)}s left - brushes ${this.gateState.filter((g) => g === 1).length}/3 - shine ${Math.round(this.shine)}%` : this.pendingCar ? 'Wash car ready - get in' : '08:00-20:00, line up all 3 brushes', c: '#39e0ff' },
          { t: 'Enter the wash', s: this.active ? 'Wash live' : `Finish centred pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildHall() {
    const parts: THREE.BufferGeometry[] = [];
    const midZ = (ENTRY_Z + EXIT_Z) / 2;
    part(parts, new THREE.BoxGeometry(12, 0.3, BAY_LEN + 6), 0x4a7a8a, CX + 5.5, 4.2, midZ);
    for (const dx of [CX + 5.5 - 5.7, CX + 5.5 + 5.7]) for (const dz of [ENTRY_Z + 2, midZ, EXIT_Z - 2]) part(parts, new THREE.BoxGeometry(0.3, 4.2, 0.3), 0x8a939c, dx, 2.1, dz);
    for (const bx of [CX, RIVAL_X]) {
      part(parts, new THREE.BoxGeometry(7.6, 0.08, BAY_LEN), 0x2a343c, bx, 0.04, midZ);
      part(parts, new THREE.BoxGeometry(0.12, 0.7, BAY_LEN), 0x39e0ff, bx - 3.7, 0.35, midZ);
      part(parts, new THREE.BoxGeometry(0.12, 0.7, BAY_LEN), 0x39e0ff, bx + 3.7, 0.35, midZ);
      part(parts, new THREE.BoxGeometry(7.6, 0.12, 0.12), 0xffd23f, bx, 0.1, ENTRY_Z + 1);
      part(parts, new THREE.BoxGeometry(7.6, 0.12, 0.12), 0xffd23f, bx, 0.1, EXIT_Z - 1);
    }
    for (let z = ENTRY_Z + 4; z < EXIT_Z - 2; z += 4) part(parts, new THREE.BoxGeometry(0.25, 0.05, 1.6), 0xffffff, CX, 0.09, z);
    for (let i = 0; i < 5; i++) {
      const z = ENTRY_Z + 7 + i * 9;
      part(parts, new THREE.BoxGeometry(0.2, 3.2, 0.2), 0x39e0ff, CX - 3.4, 1.6, z);
      part(parts, new THREE.BoxGeometry(0.2, 3.2, 0.2), 0x39e0ff, CX + 3.4, 1.6, z);
      part(parts, new THREE.BoxGeometry(7.0, 0.2, 0.2), 0x39e0ff, CX, 3.2, z);
    }
    part(parts, new THREE.BoxGeometry(12, 1.8, 0.15), 0x06222e, CX + 5.5, 4.9, midZ - 6);
    part(parts, new THREE.CylinderGeometry(0.6, 0.6, 1.1, 12), 0xb87333, CX - 8, 0.55, ENTRY_Z - 4);
    part(parts, new THREE.CylinderGeometry(0.6, 0.6, 1.1, 12), 0x3ad88a, CX + 8, 0.55, ENTRY_Z - 4);
    part(parts, new THREE.BoxGeometry(1.6, 1.4, 1.2), 0xd84a6a, CX + 9, 0.7, EXIT_Z + 4);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 })); mesh.name = 'car-wash-current-hall'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.liveGroup.add(mesh); }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(11.4, 1.2, 0.1), this.signMat); sign.position.set(CX + 5.5, 4.9, midZ - 5.9); this.liveGroup.add(sign);
    const brushGeo = new THREE.CylinderGeometry(0.55, 0.55, 2.6, 10);
    const brushMat = mats.std({ color: 0xffd23f, roughness: 0.9 });
    for (let i = 0; i < 5; i++) for (const side of [-1, 1]) {
      const b = new THREE.Mesh(brushGeo, brushMat);
      b.position.set(CX + side * 2.9, 1.5, ENTRY_Z + 7 + i * 9);
      b.rotation.z = Math.PI / 2; b.castShadow = false;
      this.liveGroup.add(b); this.brushes.push(b);
    }
    this.group.userData.brushGeo = brushGeo;
  }

  private setRunOnly(v: boolean) {
    // Front entry ring stays always on (owner frontGroup); run markers are live-only.
    this.waxRing?.setVisible(v);
    for (const h of this.gateHoops) h.setVisible(v);
    for (const h of this.gateRings) h.setVisible(v);
    this.trapDisc?.setVisible(v);
  }

  private buildFoam() {
    const geo = new THREE.BufferGeometry();
    this.foamPos = new THREE.BufferAttribute(new Float32Array(FOAM_N * 3), 3);
    geo.setAttribute('position', this.foamPos);
    this.foam = new THREE.Points(geo, this.foamMat); this.foam.frustumCulled = false; this.foam.visible = false;
    this.group.add(this.foam);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('WASH CLOSED', 'Open 08:00-20:00'); return; }
    const v = this.game.player.vehicle;
    if (!v) { this.spawnWashCar(); return; }
    if (this.pendingCar && this.washCar && v !== this.washCar) this.pendingCar = false;
    const p = this.game.player.position;
    if (Math.abs(p.x - CX) > 6 || p.z < ENTRY_Z - 8 || p.z > ENTRY_Z + 8) { this.game.hud.toast('PULL IN FIRST', 'Stop at the entry ring'); return; }
    this.beginRun();
  }

  private spawnWashCar() {
    if (this.pendingCar && this.washCar && !this.washCar.destroyed) { this.game.hud.toast('WASH CAR READY', 'Get in at the entry ring'); return; }
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, ENTRY_Z - 3), 0, 0x39e0ff);
      if (!v) return;
      v.input.handbrake = true;
      this.washCar = v; this.pendingCar = true;
      this.game.hud.toast('WASH CAR READY', 'Get in at the entry ring');
    } catch { this.game.hud.toast('NEED A CAR', 'Drive in first'); }
  }

  // One flow field for foam, brushes and gates: travelling wave killed inside
  // a slowly drifting stall band, so foam pools there and gates will not count.
  private currentAt(z: number): number {
    const t = this.game.time;
    const wave = Math.sin((z - ENTRY_Z) * 0.16 - t * 1.2) * 0.95 + Math.sin(t * 0.33) * 0.25;
    const d = Math.abs(z - (ENTRY_Z + 22 + Math.sin(t * 0.09) * 13));
    const gate = d < 4 ? 0.12 : d < 7 ? 0.35 + (d - 4) * 0.15 : 1;
    return wave * gate;
  }
  private foamNear(x: number, z: number): number {
    let n = 0;
    for (let i = 0; i < FOAM_N; i++) {
      if (this.foamLife[i] <= 0) continue;
      const dx = this.foamPos.getX(i) - x, dz = this.foamPos.getZ(i) - z;
      if (dx * dx + dz * dz < 10.24) n++;
    }
    return n;
  }
  private fightingCurrent(): boolean {
    const v = this.game.player.vehicle;
    if (!v) return false;
    try {
      const lv = v.body.linvel();
      const cur = this.currentAt(v.position.z);
      return Math.abs(cur) > STALL_CUR && Math.abs(lv.x) > 1.2 && Math.sign(lv.x) !== Math.sign(cur);
    } catch { return false; }
  }
  private brushFoam() {
    if (!this.active || this.brushCd > 0) return;
    this.brushCd = 1.2;
    const p = this.game.player.position;
    const cur = this.currentAt(p.z);
    if (Math.abs(cur) < STALL_CUR) { this.game.hud.toast('CURRENT STALLED', 'Wait for the foam - do not brush against the pool'); return; }
    if (this.fightingCurrent()) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.burstFoam(p.x, p.z, 26, -Math.sign(cur));
      this.game.hud.toast('AGAINST THE CURRENT', 'Foam pushed away - 10 seconds off');
      return;
    }
    this.shine = Math.min(100, this.shine + 2);
    this.burstFoam(p.x, p.z, 18, Math.sign(cur));
  }
  private beginRun() {
    this.active = true; this.pendingCar = false;
    this.timeLeft = DURATION; this.shine = 0;
    this.hzAcc = 0; this.penCd = 0; this.gutCd = 0; this.gustT = 20; this.footT = 0; this.brushCd = 0;
    this.gateState = [0, 0, 0]; this.flowShown = [1, 1, 1]; this.prevZ = this.game.player.position.z; this.trapArmed = true; this.trapCd = 0;
    this.foamLife.fill(0); this.foam.visible = false;
    this.liveGroup.visible = true;
    this.setRunOnly(true);
    for (let i = 0; i < 3; i++) { this.gateHoops[i]?.setColor(0xffd23f); this.gateRings[i]?.setColor(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'start', id: 'car-wash-current', text: 'Ride the foam - line up all 3 brushes' });
    this.game.hud.toast('WASH LIVE', 'Ride the foam, line up each brush');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, ENTRY_Z) });
    this.spawnRival();
    this.burstFoam(CX, ENTRY_Z + 3, 40);
  }

  private checkGates() {
    const p = this.game.player.position;
    for (let i = 0; i < 3; i++) {
      const gz = GATE_Z[i];
      if ((this.gateState[i] === 2 || this.gateState[i] === 3) && p.z < gz - 1) { this.gateState[i] = 0; this.gateHoops[i]?.setColor(0xffd23f); this.gateRings[i]?.setColor(0xffd23f); }
      if (this.gateState[i] !== 0 || this.prevZ >= gz || p.z < gz) continue;
      const cur = this.currentAt(gz);
      if (Math.abs(cur) < STALL_CUR) {
        this.gateState[i] = 3;
        this.gateHoops[i]?.setColor(0xffaa00); this.gateRings[i]?.setColor(0xffaa00);
        this.game.hud.toast(`BRUSH ${i + 1} STALLED`, 'Foam pooled - back up and wait for the flow');
        continue;
      }
      if (this.fightingCurrent()) {
        this.gateState[i] = 2;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.gateHoops[i]?.setColor(0xff4444); this.gateRings[i]?.setColor(0xff4444);
        this.burstFoam(p.x, p.z, 30, -Math.sign(cur));
        this.game.hud.toast(`BRUSH ${i + 1} AGAINST THE FLOW`, 'Foam pushed away - 10 seconds off');
        continue;
      }
      if (Math.abs(p.x - CX) <= GATE_HALF) {
        this.gateState[i] = 1;
        this.shine = Math.min(100, this.shine + 15);
        this.gateHoops[i]?.setColor(0x3cdc5a); this.gateRings[i]?.setColor(0x3cdc5a);
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'brush line-up' });
        this.game.hud.toast(`BRUSH ${i + 1} LINED UP`, `+${PAY.job} dollars`);
        this.burstFoam(p.x, p.z, 28, Math.sign(cur));
      } else {
        this.gateState[i] = 2;
        this.gateHoops[i]?.setColor(0xff4444); this.gateRings[i]?.setColor(0xff4444);
        this.game.hud.toast(`BRUSH ${i + 1} MISSED`, 'Too far off centre - go back and line up');
      }
    }
  }

  private checkTrap() {
    const p = this.game.player.position;
    const inTrap = p.z > TRAP_Z0 && p.z < TRAP_Z1;
    if (!inTrap) { this.trapArmed = true; return; }
    if (this.trapArmed && this.trapCd <= 0 && Math.abs(p.x - CX) > 1.8) {
      this.trapArmed = false; this.trapCd = 10;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('TRAPPED IN THE CURRENT', '10 seconds off - fight back to centre');
      this.burstFoam(p.x, p.z, 30);
    }
  }

  private spawnRival() {
    this.rival = null;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(RIVAL_X, 0.9, ENTRY_Z + 3), 0, 0xd83a2a);
      if (v) { v.input.handbrake = true; this.rival = v; this.rivalZ = ENTRY_Z + 3; this.rivalDir = 1; }
    } catch { /* rival is flavour: wash still runs */ }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.foam.visible = false;
    this.liveGroup.visible = false;
    this.setRunOnly(false);
    this.setHud('');
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) { try { this.game.removeVehicle(this.rival); } catch { /* gone */ } }
    this.rival = null;
    if (ok) {
      const wax = this.shine >= 80 && this.err < 1;
      const pay = wax ? PAY.gig + PAY.job : this.err < 1 ? PAY.gig : this.err < 2 ? PAY.job : PAY.petty;
      this.game.bus.emit('cash', { amount: pay, reason: 'car wash current' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'car-wash-current' });
      this.game.hud.toast(wax ? 'WAX BONUS' : 'WASH DONE', `+${pay} dollars - shine ${Math.round(this.shine)}%`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'car-wash-current' });
      this.game.hud.toast('WASH FAILED', why);
    }
  }

  // dir: +1 foam carried with the current, -1 pushed against it.
  private burstFoam(x: number, z: number, n: number, dir = 1) {
    const cur = this.currentAt(z) * dir;
    for (let i = 0; i < n; i++) {
      const idx = (i * 7) % FOAM_N;
      this.foamPos.setXYZ(idx, x + (Math.random() - 0.5) * 6, 0.6 + Math.random() * 2.2, z + (Math.random() - 0.5) * 6);
      this.foamVel[idx * 3] = cur * 1.3 + (Math.random() - 0.5) * 0.8;
      this.foamVel[idx * 3 + 1] = 1 + Math.random() * 1.6;
      this.foamVel[idx * 3 + 2] = 1.1 * dir + (Math.random() - 0.5) * 0.8;
      this.foamLife[idx] = 1.2 + Math.random() * 1.4;
    }
    this.foamPos.needsUpdate = true;
    this.foam.visible = true;
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.liveGroup.visible = this.active;
    const d = Math.min(dt, 0.05);
    if (this.active) for (let i = 0; i < this.brushes.length; i++) this.brushes[i].rotation.x += d * 4;
    if (this.foam.visible) this.stepFoam(d);
    const v = this.game.player.vehicle;
    const p = this.game.player.position;
    this.inBay = p.z > ENTRY_Z && p.z < EXIT_Z + 2;
    this.err = this.inBay ? Math.abs(p.x - CX) : 99;
    if (!this.active) {
      if (this.pendingCar && this.washCar?.destroyed) { this.pendingCar = false; this.washCar = null; }
      if (this.pendingCar && this.washCar && v === this.washCar && Math.abs(p.x - CX) <= 6 && p.z > ENTRY_Z - 8 && p.z < ENTRY_Z + 8) this.beginRun();
      if (v && this.open() && !this.game.dead && p.z > ENTRY_Z - 8 && p.z < ENTRY_Z + 8 && Math.abs(p.x - CX) < 6) {
        (this.game as any).interact?.offer({
          id: 'car-wash-current', x: CX, y: 1, z: ENTRY_Z, r: 7, priority: 3, vehicleOk: true,
          label: `Run the wash current - finish centred for ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      } else if (this.open() && !this.game.dead && p.z > ENTRY_Z - 8 && p.z < ENTRY_Z + 8 && Math.abs(p.x - CX) < 6) {
        (this.game as any).interact?.offer({
          id: 'car-wash-current-foot', x: CX, y: 1, z: ENTRY_Z, r: 6, priority: 2,
        label: 'Get a wash car - ride the foam',
        act: () => this.start(),
        });
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    // Active: countdown, exit / abandon, 1 Hz shine + penalties.
    this.timeLeft -= d;
    if (!v) { this.footT += d; if (this.footT > 4) { this.end(false, 'You left the car'); return; } } else this.footT = 0;
    if (v && p.z >= EXIT_Z - 0.5) { this.end(true, ''); return; }
    if (this.timeLeft <= 0) { this.end(false, 'Time ran out before the exit'); return; }
    if (this.brushCd > 0) this.brushCd -= d;
    if (v && this.inBay) {
      for (let i = 0; i < 3; i++) {
        if (this.gateState[i] !== 0) continue;
        const flowing = Math.abs(this.currentAt(GATE_Z[i])) >= STALL_CUR;
        if (flowing !== !!this.flowShown[i]) { this.flowShown[i] = flowing ? 1 : 0; this.gateHoops[i]?.setColor(flowing ? 0xffd23f : 0xffaa00); this.gateRings[i]?.setColor(flowing ? 0xffd23f : 0xffaa00); }
      }
      (this.game as any).interact?.offer({
        id: 'car-wash-brush', x: CX, y: 1, z: p.z, r: 4, priority: 4, vehicleOk: true,
        label: 'Brush the foam with the current', act: () => this.brushFoam(),
      });
      if (Math.random() < d * 5) this.burstFoam(CX + (Math.random() - 0.5) * 5, ENTRY_Z + Math.random() * 6, 2);
    }
    if (v) { this.checkGates(); this.checkTrap(); }
    if (this.trapCd > 0) this.trapCd -= d;
    this.prevZ = p.z;
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      this.penCd -= 1; this.gutCd -= 1;
      if (v && this.inBay) {
        if (this.err < 1 && Math.abs(this.currentAt(p.z)) >= STALL_CUR && this.foamNear(p.x, p.z) >= 4) this.shine = Math.min(100, this.shine + 3);
        else if (this.err > 2 && this.penCd <= 0) {
          this.penCd = 3;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('BRUSH HIT', '10 seconds off - steer back to centre');
          this.burstFoam(p.x, p.z, 24);
        }
        if (this.err > HALF_W && this.gutCd <= 0) { this.gutCd = 5; this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'gutter ride' }); this.game.hud.toast('GUTTER RIDE', `${PAY.petty} dollars in repair`); }
      }
    }
    if (v && this.inBay && Math.random() < d * 2) this.burstFoam(p.x, p.z, 3, Math.sign(this.currentAt(p.z) || 1));
    this.gustT -= d;
    if (this.gustT <= 0) {
      this.gustT = 20;
      this.gustSide = -this.gustSide;
      this.gustPending = true;
      if (v && this.inBay) this.game.hud.toast('RIVAL FOAM GUST', 'Sideways push - counter-steer');
      this.burstFoam(v ? v.position.x : CX, v ? v.position.z : CZ, 30);
    }
    const hits = (this.gateState[0] === 1 ? 1 : 0) + (this.gateState[1] === 1 ? 1 : 0) + (this.gateState[2] === 1 ? 1 : 0);
    const flowing = Math.abs(this.currentAt(p.z)) >= STALL_CUR;
    this.setHud(`WASH ${Math.ceil(this.timeLeft)}s - BRUSHES ${hits}/3 - SHINE ${Math.round(this.shine)}% - ${!flowing ? 'STALLED - WAIT' : this.err < 1 ? 'FLOWING - CENTRED' : this.err > HALF_W ? 'GUTTER!' : this.err > 2 ? 'BRUSH ZONE' : 'DRIFTING'}`);
    this.game.frameBlips.push(this.blip);
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    if (!v || !v.body.isValid()) return;
    const p = v.position;
    if (p.z <= ENTRY_Z || p.z >= EXIT_Z + 2) return;
    const mass = v.spec.mass;
    const lv = v.body.linvel();
    const belt = lv.z < 6 ? mass * 1.4 : 0;
    const inTrap = p.z > TRAP_Z0 && p.z < TRAP_Z1;
    const current = (inTrap ? Math.sign(p.x - CX || 1) * (1.2 + Math.abs(p.x - CX) * 0.45) : 0) + this.currentAt(p.z);
    try { v.body.applyImpulse({ x: current * mass * (inTrap ? 2.4 : 1.7), y: 0, z: belt }, true); } catch { /* physics optional */ }
    if (this.gustPending) { this.gustPending = false; try { v.body.applyImpulse({ x: this.gustSide * mass * 4.2, y: 0, z: 0 }, true); } catch { /* optional */ } }
    const r = this.rival;
    if (r && !r.destroyed && r.body.isValid()) {
      this.rivalZ += this.rivalDir * dt * 3;
      if (this.rivalZ > EXIT_Z - 4) this.rivalDir = -1;
      if (this.rivalZ < ENTRY_Z + 3) this.rivalDir = 1;
      const rv = r.body.linvel();
      try { r.body.applyImpulse({ x: 0, y: 0, z: this.rivalDir * r.spec.mass * 1.2 * (Math.abs(rv.z) < 3.5 ? 1 : 0) }, true); } catch { /* optional */ }
    }
  }

  private stepFoam(d: number) {
    let any = false;
    for (let i = 0; i < FOAM_N; i++) {
      if (this.foamLife[i] <= 0) continue;
      any = true;
      this.foamLife[i] -= d;
      const px = this.foamPos.getX(i), pz = this.foamPos.getZ(i);
      const cur = this.currentAt(pz); // foam rides the current: pools in stalls, carried in flow
      this.foamVel[i * 3 + 1] -= d * 1.4;
      this.foamVel[i * 3] += (cur * 1.6 - this.foamVel[i * 3]) * Math.min(1, d * 3);
      this.foamVel[i * 3 + 2] += ((0.9 + cur * 0.2) - this.foamVel[i * 3 + 2]) * Math.min(1, d * 2);
      this.foamPos.setXYZ(i, Math.max(CX - 3.4, Math.min(CX + 3.4, px + this.foamVel[i * 3] * d)), Math.max(0.2, this.foamPos.getY(i) + this.foamVel[i * 3 + 1] * d), Math.max(ENTRY_Z, Math.min(EXIT_Z, pz + this.foamVel[i * 3 + 2] * d)));
    }
    if (any) this.foamPos.needsUpdate = true;
    else this.foam.visible = false;
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, shine: Math.round(this.shine), err: Math.round(this.err * 10) / 10, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), inBay: this.inBay, open: this.open(), hasFrontShift: this.frontShift !== undefined, rival: !!this.rival, brushes: this.gateState.filter((g) => g === 1).length, trap: this.trapCd > 0, pendingCar: this.pendingCar };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) { try { this.game.removeVehicle(this.rival); } catch { /* gone */ } }
    this.rival = null;
    if (this.washCar && !this.washCar.destroyed && this.game.player.vehicle !== this.washCar) { try { this.game.removeVehicle(this.washCar); } catch { /* gone */ } }
    this.washCar = null; this.pendingCar = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.foamMat.dispose(); this.signMat.dispose(); this.ring.remove(); this.waxRing.remove();
    for (const h of this.gateHoops) h.remove();
    for (const h of this.gateRings) h.remove();
    this.trapDisc?.remove();
    this.hud?.remove();
    delete (this.game as any).carWashCurrent;
  }
}
