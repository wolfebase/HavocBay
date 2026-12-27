import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge, pay, takeUpTo } from '../core/Wallet';

const CX = 2000, CZ = -2060;
const COLS = 9, START_COL = 4, LANES = 5;
const LOG_COLS = new Set([0, 2, 4, 6, 8]);
const OPEN = 9, CLOSE = 19, RUN_TIME = 240, NEAR = 300;
const KINDS = ['sedan', 'hatchback-sports', 'muscle', 'suv', 'van', 'sedan-sports'];
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  return tint(n, hex);
}
const cellX = (col: number) => CX - 10 + col * 2.5;
const cellZ = (row: number) => row === 0 ? CZ + 7.2 : row <= LANES ? CZ + 4.8 - (row - 1) * 2.4 : row === 6 ? CZ - 7.2 : CZ - 9.6;
const laneZ = (lane: number) => CZ + 4.8 - lane * 2.4;

interface CarSlot { v: Vehicle | null; lane: number; dir: number; speed: number; x: number; }

export class CountryRoadFrogger implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private kit: THREE.Mesh | null = null;
  private frog: THREE.Group;
  private lanes!: InstBatch;
  private startRing!: InstHandle;
  private bankRing!: InstHandle;
  private frogShadow!: InstHandle;
  private drivers: CharacterModel[] = [];
  private cars: CarSlot[] = [];
  private hud: HTMLDivElement | null = null;
  private blip = { x: CX, z: CZ + 7.2, color: '#3cdc5a', size: 9 };
  private disposed = false;
  private base = 62.5;
  private active = false;
  private col = START_COL; private row = 0;
  private fromCol = START_COL; private fromRow = 0;
  private hopT = 0; private hopDur = 0.28;
  private timeLeft = 0; private maxRow = 0; private backHops = 0;
  private invuln = 0; private lastHud = ''; private openCache = false;
  private frogX = CX; private frogZ = CZ + 7.2;

  constructor(private game: Game) {
    (game as any).countryRoadFrogger = this;
    this.group.name = 'country-road-frogger';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* 62.5 fallback */ }
    this.frog = this.buildFrog();
    this.group.add(this.frog);
    this.build();
    this.placeFrog();
    this.spawnCars();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8ff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.gfx.scene.add(this.group);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return this.base;
  }

  private build() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // South + north banks, road strip, painted lane lines, stream.
    parts.push(part(new THREE.BoxGeometry(34, 0.18, 4.4), CX, b - 0.08, CZ + 8.4, 0, 0, 0, 0x4d8f3a));
    parts.push(part(new THREE.BoxGeometry(34, 0.18, 3.2), CX, b - 0.08, CZ - 11.2, 0, 0, 0, 0x558f3d));
    parts.push(part(new THREE.BoxGeometry(34, 0.2, 12.4), CX, b - 0.09, CZ, 0, 0, 0, 0x3a3a3f));
    parts.push(part(new THREE.BoxGeometry(34, 0.06, 0.45), CX, b + 0.03, CZ - 6, 0, 0, 0, 0xd8d2c0));
    parts.push(part(new THREE.BoxGeometry(34, 0.06, 0.45), CX, b + 0.03, CZ + 6, 0, 0, 0, 0xd8d2c0));
    for (let i = 0; i <= LANES; i++) parts.push(part(new THREE.BoxGeometry(34, 0.05, 0.22), CX, b + 0.03, CZ - 4.8 + i * 2.4, 0, 0, 0, 0xffe45a));
    for (let i = 0; i < 12; i++) parts.push(part(new THREE.BoxGeometry(1.4, 0.05, 0.22), CX - 14.5 + i * 2.7, b + 0.03, CZ, 0, 0, 0, 0xffe45a));
    parts.push(part(new THREE.BoxGeometry(34, 0.14, 2.6), CX, b - 0.1, CZ - 7.2, 0, 0, 0, 0x2e7fb8));
    for (const c of LOG_COLS) {
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.45, 2.6, 10), cellX(c), b + 0.12, CZ - 7.2, 0, 0, Math.PI / 2, 0x8a5a2e));
      parts.push(part(new THREE.CylinderGeometry(0.34, 0.34, 2.6, 8), cellX(c), b + 0.2, CZ - 7.2, 0, 0, Math.PI / 2, 0xa67a44));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      this.kit.castShadow = false; this.kit.receiveShadow = true;
      this.kit.matrixAutoUpdate = false; this.kit.updateMatrix();
      this.group.add(this.kit);
    }
    props.add(this.group, 'stall', { x: CX - 13.5, y: this.gy(CX - 13.5, CZ + 10.5), z: CZ + 10.5, rotY: 0.3, text: 'FROG TOSS', color: 0x3cdc5a });
    props.add(this.group, 'cones', { x: CX - 12, y: this.gy(CX - 12, CZ + 8.6), z: CZ + 8.6, color: 0xff6a2a });
    props.add(this.group, 'cones', { x: CX + 12, y: this.gy(CX + 12, CZ + 8.6), z: CZ + 8.6, color: 0xff6a2a });
    props.add(this.group, 'lamp', { x: CX + 13.5, y: this.gy(CX + 13.5, CZ + 9.5), z: CZ + 9.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 13.5, y: this.gy(CX + 13.5, CZ - 12.5), z: CZ - 12.5, rotY: -Math.PI / 2, color: 0xffffff });
    this.lanes = inst.batch('disc', LANES, { owner: this.group, color: 0xffe45a });
    for (let i = 0; i < LANES; i++) { _m.makeTranslation(CX, b + 0.06, laneZ(i)); _m.multiply(new THREE.Matrix4().makeScale(1.1, 1, 1.1)); this.lanes.setMatrixAt(i, _m); }
    this.startRing = inst.add('ring', { x: cellX(START_COL), y: b + 0.08, z: cellZ(0), scale: 1.4, color: 0x3cdc5a, owner: this.group });
    this.bankRing = inst.add('ring', { x: CX, y: b + 0.08, z: cellZ(7), scale: 3.2, color: 0xffd23f, owner: this.group });
    this.frogShadow = inst.add('shadow', { x: cellX(START_COL), y: b + 0.05, z: cellZ(0), scale: 0.7, owner: this.group });
    const spots: [number, number, number][] = [[CX - 12, CZ + 11.4, 0.3], [CX - 10.5, CZ + 11.2, 0.5], [CX + 12, CZ - 13, Math.PI], [CX - 13, CZ - 12.5, Math.PI / 2]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(spots[i][0], this.gy(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.drivers.push(m);
      this.group.add(m.object);
    }
  }

  private buildFrog(): THREE.Group {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.SphereGeometry(0.42, 12, 9), 0, 0.32, 0, 0, 0, 0, 0x3fae3a));
    parts.push(part(new THREE.SphereGeometry(0.3, 12, 9), 0, 0.58, -0.12, 0, 0, 0, 0x4cc444));
    parts.push(part(new THREE.SphereGeometry(0.09, 8, 6), -0.15, 0.82, -0.22, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.09, 8, 6), 0.15, 0.82, -0.22, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.045, 8, 6), -0.15, 0.85, -0.3, 0, 0, 0, 0x111111));
    parts.push(part(new THREE.SphereGeometry(0.045, 8, 6), 0.15, 0.85, -0.3, 0, 0, 0, 0x111111));
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 0.4, 8), -0.34, 0.18, 0.15, 0, 0, 0.5, 0x2f8f2f));
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 0.4, 8), 0.34, 0.18, 0.15, 0, 0, -0.5, 0x2f8f2f));
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 0.3, 8), -0.2, 0.12, -0.38, 0.9, 0, 0, 0x2f8f2f));
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 0.3, 8), 0.2, 0.12, -0.38, 0.9, 0, 0, 0x2f8f2f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    return g;
  }

  private spawnCars() {
    const plan: [number, number, number][] = [[0, 1, 7.5], [1, -1, 9], [2, 1, 8], [3, -1, 10.5], [4, 1, 7], [2, -1, 11]];
    for (let i = 0; i < plan.length; i++) {
      const [lane, dir, speed] = plan[i];
      const kind = KINDS[i % KINDS.length];
      const x = CX + (dir > 0 ? -16 + i * 3 : 16 - i * 3);
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.gy(x, laneZ(lane)) + 0.9, laneZ(lane)), dir > 0 ? Math.PI / 2 : -Math.PI / 2, [0xc0392b, 0x2a6fd8, 0xe8d44d, 0x27ae60, 0x8e44ad, 0xe67e22][i]);
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = false;
      this.cars.push({ v, lane, dir, speed, x });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'frogger entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to hop`); return; }
    this.active = true; this.timeLeft = RUN_TIME; this.col = START_COL; this.row = 0;
    this.fromCol = START_COL; this.fromRow = 0; this.hopT = 0; this.maxRow = 0; this.backHops = 0; this.invuln = 0;
    this.frogX = cellX(START_COL); this.frogZ = cellZ(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'country-road-frogger', text: 'Cross the road' });
    this.game.hud.toast('FROGGER', 'Hop W forward - mind the cars');
    this.placeFrog();
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.hopT = 0; this.col = START_COL; this.row = 0; this.fromCol = START_COL; this.fromRow = 0;
    this.frogX = cellX(START_COL); this.frogZ = cellZ(0);
    this.setHud('');
    this.placeFrog();
  }

  busy(): boolean { return this.active; }

  private placeFrog() {
    this.frog.position.set(this.frogX, this.base, this.frogZ);
    this.frog.rotation.y = this.row > this.fromRow ? Math.PI : this.row < this.fromRow ? 0 : this.col > this.fromCol ? Math.PI / 2 : -Math.PI / 2;
    this.frogShadow.set(this.frogX, this.base + 0.05, this.frogZ, 0.7);
  }

  private hop(dc: number, dr: number) {
    if (this.hopT > 0 || this.disposed) return;
    const nc = this.col + dc, nr = this.row + dr;
    if (nc < 0 || nc >= COLS || nr < 0 || nr > 7) return;
    this.fromCol = this.col; this.fromRow = this.row;
    this.col = nc; this.row = nr;
    if (dr < 0) this.backHops++;
    this.hopT = this.hopDur;
    if (nr === 6 && !LOG_COLS.has(nc)) {
      this.game.hud.toast('SPLASH!', 'Logs only - hop back');
      this.col = START_COL; this.row = 0; this.fromCol = START_COL; this.fromRow = 0; this.hopT = 0; this.maxRow = 0;
      this.frogX = cellX(START_COL); this.frogZ = cellZ(0);
      this.placeFrog();
      return;
    }
    if (nr > this.maxRow && nr >= 1 && nr <= LANES) {
      this.maxRow = nr;
      pay(this.game, PAY.petty, 'frogger lane');
      this.game.hud.toast(`LANE ${nr} / 5`, `+${PAY.petty} dollars`);
    }
    if (nr === 6 && this.fromRow === 5) this.game.hud.toast('FIRST LOG!', 'One more hop to the bank');
    if (nr === 7) this.finish();
  }

  private finish() {
    this.active = false; this.hopT = 0;
    pay(this.game, PAY.job, 'frogger bank');
    this.game.hud.toast('FAR BANK!', `+${PAY.job} dollars`);
    if (this.backHops === 0) { pay(this.game, PAY.score, 'frogger no back-hop'); this.game.hud.toast('PERFECT CROSSING', `+${PAY.score} dollars - no back-hops`); }
    this.game.bus.emit('mission', { kind: 'pass', id: 'country-road-frogger' });
    this.placeFrog();
  }

  private hitCar() {
    const lost = takeUpTo(this.game, PAY.petty, 'frogger hit');
    this.game.hud.toast('SQUASHED!', lost ? `-${lost} dollars - back to the start` : 'Back to the start');
    this.col = START_COL; this.row = 0; this.fromCol = START_COL; this.fromRow = 0; this.hopT = 0;
    this.maxRow = 0; this.invuln = 1.2;
    this.frogX = cellX(START_COL); this.frogZ = cellZ(0);
    this.placeFrog();
  }

  private driveCars(d: number, open: boolean) {
    for (const c of this.cars) {
      const v = c.v;
      if (!v || v.destroyed || this.game.player.vehicle === v) continue;
      if (!open) { v.input.handbrake = true; continue; }
      v.input.handbrake = false;
      c.x += c.dir * c.speed * d;
      if (c.x > CX + 18) c.x = CX - 18;
      if (c.x < CX - 18) c.x = CX + 18;
      try {
        v.body.setTranslation({ x: c.x, y: this.base + 0.9, z: laneZ(c.lane) }, true);
        v.body.setLinvel({ x: c.dir * c.speed, y: 0, z: 0 }, true);
        v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* physics busy */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const hour = this.game.gfx.timeOfDay;
    this.openCache = hour >= OPEN && hour < CLOSE;
    if (!this.openCache && this.active) this.stop();
    this.driveCars(d, this.openCache);
    if (this.openCache) this.game.frameBlips.push(this.blip);
    for (const m of this.drivers) m.update(dt);
    if (!this.active) {
      if (this.openCache && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - cellX(START_COL)) ** 2 + (p.z - cellZ(0)) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'country-road-frogger-start', x: cellX(START_COL), y: this.base + 1, z: cellZ(0), r: 4, priority: 3,
            label: `Hop the frog - ${PAY.petty} dollars`,
            act: () => this.startRun(),
          });
        }
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); this.game.hud.toast('TIME UP', 'The cars win this round'); return; }
    const inp = this.game.input;
    if (inp.pressed('KeyW') || inp.pressed('ArrowUp')) this.hop(0, 1);
    else if (inp.pressed('KeyS') || inp.pressed('ArrowDown')) this.hop(0, -1);
    else if (inp.pressed('KeyA') || inp.pressed('ArrowLeft')) this.hop(-1, 0);
    else if (inp.pressed('KeyD') || inp.pressed('ArrowRight')) this.hop(1, 0);
    if (this.hopT > 0) {
      this.hopT -= d;
      const t = 1 - Math.max(0, this.hopT) / this.hopDur;
      this.frogX = cellX(this.fromCol) + (cellX(this.col) - cellX(this.fromCol)) * t;
      this.frogZ = cellZ(this.fromRow) + (cellZ(this.row) - cellZ(this.fromRow)) * t;
      this.frog.position.set(this.frogX, this.base + Math.sin(Math.PI * t) * 0.7, this.frogZ);
      this.frogShadow.set(this.frogX, this.base + 0.05, this.frogZ, 0.7);
    } else {
      this.frogX = cellX(this.col); this.frogZ = cellZ(this.row);
      this.frog.position.set(this.frogX, this.base, this.frogZ);
      this.frogShadow.set(this.frogX, this.base + 0.05, this.frogZ, 0.7);
    }
    this.invuln -= d;
    if (this.invuln <= 0 && this.row >= 1 && this.row <= LANES) {
      for (const c of this.cars) {
        if (!c.v || c.v.destroyed) continue;
        if (Math.abs(c.x - this.frogX) < 2.4 && Math.abs(laneZ(c.lane) - this.frogZ) < 1.3) { this.hitCar(); break; }
      }
    }
    this.setHud(`FROG lane ${Math.min(this.row, 5)}/5 - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, open: this.openCache, row: this.row, col: this.col, cars: this.cars.length, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    for (const c of this.cars) if (c.v && !c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* already gone */ } }
    this.cars.length = 0;
    this.lanes?.dispose();
    this.startRing?.remove(); this.bankRing?.remove(); this.frogShadow?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.kit) { this.kit.geometry.dispose(); this.kit = null; }
    this.frog.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).countryRoadFrogger;
  }
}
