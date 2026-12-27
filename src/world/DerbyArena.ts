/**
 * S231 - The Docks Demolition Derby. An outdoor 40 x 30 m fenced dirt oval at
 * block centre (-451, 41) in Rust Docks, with wreck barriers, a judges hut
 * at the north gate, a trophy arch to the south, floodlights and 6 spectators.
 * Press E at the hut for a 15 dollar entry: you get a battered muscle car and
 * five AI cars drive the oval via the traffic system. Smash all five by
 * hitting them over 10 m/s within 4 minutes - each smash pays, a clean
 * five-smash crown pays 250-500 dollars scaled by damage dealt. E at the
 * trophy arch buys a 5 dollar souvenir (+10 HP, 30 s cooldown). Open
 * 10:00-23:00. Procedural kit only: CC0 GLB/texture downloads are optional
 * dressing, the arena is complete without them. Two draws (merged kit +
 * instanced spectators); cars reuse the existing vehicle system.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import type { Vehicle } from '../entities/Vehicle';

const CX = -451, CZ = 41;
const HUT = { x: -451, z: 22 };
const ARCH = { x: -451, z: 61 };
const ENTRY = 15, SOUVENIR = 5, ROUND = 240;
const WAY: { x: number; z: number }[] = [
  { x: -471, z: 26 }, { x: -431, z: 26 }, { x: -431, z: 56 }, { x: -471, z: 56 },
];
const FOES: { kind: string; color: number; cruise: number; wp: number }[] = [
  { kind: 'sedan', color: 0x2456d6, cruise: 11, wp: 1 },
  { kind: 'suv', color: 0x2fa84f, cruise: 10, wp: 2 },
  { kind: 'van', color: 0xf2b705, cruise: 9, wp: 3 },
  { kind: 'hatchback-sports', color: 0x9b30ff, cruise: 12, wp: 0 },
  { kind: 'muscle', color: 0xff7a1a, cruise: 11, wp: 1 },
];
interface Foe { v: Vehicle; smashed: boolean; wp: number; cool: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class DerbyArena implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private spectators!: THREE.InstancedMesh;
  private flood!: THREE.PointLight;
  private hint = document.createElement('div');
  private hud = document.createElement('div');
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private active = false;
  private foes: Foe[] = [];
  private playerCar: Vehicle | null = null;
  private smashes = 0; private damage = 0; private left = 0;
  private souvenirCool = 0;
  private wasVisible = false; private announced = false;
  position = new THREE.Vector3(CX, 1, CZ);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).derby = this;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildSpectators();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.flood.position.set(CX, 8, CZ);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cars: this.foes.length + (this.playerCar ? 1 : 0),
      smashes: this.smashes, left: +this.left.toFixed(1), damage: this.damage, open: this.open(),
      pos: [Math.round(this.position.x), Math.round(this.position.z)] };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private solid(x: number, z: number, hx: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 1.2, hz).setTranslation(x, 1.2, z).setFriction(0.9));
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // dirt apron + oval
    parts.push(part(new THREE.BoxGeometry(48, 0.3, 38), CX, 0.0, CZ, 0, 0, 0, 0x6e5a3a));
    parts.push(part(new THREE.BoxGeometry(42, 0.12, 32), CX, 0.2, CZ, 0, 0, 0, 0x8a6b42));
    parts.push(part(new THREE.BoxGeometry(40, 0.06, 30), CX, 0.28, CZ, 0, 0, 0, 0x9c7c4e));
    // white oval edge lines
    parts.push(part(new THREE.BoxGeometry(40.6, 0.03, 0.5), CX, 0.32, CZ - 15, 0, 0, 0, 0xf2f0e8));
    parts.push(part(new THREE.BoxGeometry(40.6, 0.03, 0.5), CX, 0.32, CZ + 15, 0, 0, 0, 0xf2f0e8));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.03, 30.6), CX - 20, 0.32, CZ, 0, 0, 0, 0xf2f0e8));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.03, 30.6), CX + 20, 0.32, CZ, 0, 0, 0, 0xf2f0e8));
    // fence: posts + two rails on a 44 x 34 rectangle, gap at the north gate
    for (let x = CX - 22; x <= CX + 22; x += 4.4) {
      if (x > CX - 4 && x < CX + 4) { /* gate gap */ }
      else parts.push(part(new THREE.BoxGeometry(0.22, 2.2, 0.22), x, 1.1, CZ - 17, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(0.22, 2.2, 0.22), x, 1.1, CZ + 17, 0, 0, 0, 0x3a3f4a));
    }
    for (let z = CZ - 17; z <= CZ + 17; z += 4.25)
      for (const sx of [-22, 22]) parts.push(part(new THREE.BoxGeometry(0.22, 2.2, 0.22), CX + sx, 1.1, z, 0, 0, 0, 0x3a3f4a));
    for (let x = CX - 22; x <= CX + 22; x += 4.4) {
      if (x > CX - 4 && x < CX + 4) continue;
      parts.push(part(new THREE.BoxGeometry(4.5, 0.14, 0.1), x, 1.85, CZ - 17, 0, 0, 0, 0xd8b13a));
      parts.push(part(new THREE.BoxGeometry(4.5, 0.14, 0.1), x, 0.85, CZ - 17, 0, 0, 0, 0xd8b13a));
    }
    for (let x = CX - 22; x <= CX + 22; x += 4.4) {
      parts.push(part(new THREE.BoxGeometry(4.5, 0.14, 0.1), x, 1.85, CZ + 17, 0, 0, 0, 0xd8b13a));
      parts.push(part(new THREE.BoxGeometry(4.5, 0.14, 0.1), x, 0.85, CZ + 17, 0, 0, 0, 0xd8b13a));
    }
    for (let z = CZ - 17; z <= CZ + 17; z += 4.25) for (const sx of [-22, 22]) {
      parts.push(part(new THREE.BoxGeometry(0.1, 0.14, 4.4), CX + sx, 1.85, z, 0, 0, 0, 0xd8b13a));
      parts.push(part(new THREE.BoxGeometry(0.1, 0.14, 4.4), CX + sx, 0.85, z, 0, 0, 0, 0xd8b13a));
    }
    // 4 wreck barriers inside the corners
    const barr: [number, number, number, number][] = [[-18.5, -12.5, 0.6, 0xb05a1a], [18.5, -12.5, -0.6, 0x7d2fc2], [-18.5, 12.5, -0.6, 0x2456d6], [18.5, 12.5, 0.6, 0x2fa84f]];
    for (const [bx, bz, yaw, c] of barr) {
      parts.push(part(new THREE.BoxGeometry(5, 0.9, 1), CX + bx, 0.65, CZ + bz, 0, yaw, 0, c));
      parts.push(part(new THREE.BoxGeometry(5.2, 0.35, 1.1), CX + bx, 1.25, CZ + bz, 0, yaw, 0, 0x3a3f4a));
    }
    // judges hut (north)
    parts.push(part(new THREE.BoxGeometry(7, 0.25, 4.5), HUT.x, 0.12, HUT.z, 0, 0, 0, 0x8a5a34));
    parts.push(part(new THREE.BoxGeometry(7, 2.6, 0.2), HUT.x, 1.4, HUT.z - 2.1, 0, 0, 0, 0x3a4048));
    parts.push(part(new THREE.BoxGeometry(7, 2.6, 0.2), HUT.x, 1.4, HUT.z + 2.1, 0, 0, 0, 0x3a4048));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 4.5), HUT.x - 3.4, 1.4, HUT.z, 0, 0, 0, 0x3a4048));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 4.5), HUT.x + 3.4, 1.4, HUT.z, 0, 0, 0, 0x3a4048));
    parts.push(part(new THREE.BoxGeometry(7.6, 0.2, 5.1), HUT.x, 2.85, HUT.z, 0, 0, 0, 0xff7a1a));
    parts.push(part(new THREE.BoxGeometry(1.7, 2.1, 0.15), HUT.x, 1.15, HUT.z + 2.2, 0, 0, 0, 0xffe9a0));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.9, 0.7), HUT.x, 0.6, HUT.z + 2.6, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 3.2, 8), HUT.x + 3, 3.3, HUT.z - 1.6, 0, 0, 0, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.8, 0.06), HUT.x + 3, 5.1, HUT.z - 1.6, 0, 0, 0, 0xd8121f));
    // trophy arch (south)
    parts.push(part(new THREE.BoxGeometry(0.35, 5, 0.35), ARCH.x - 5, 2.5, ARCH.z, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.35, 5, 0.35), ARCH.x + 5, 2.5, ARCH.z, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(11, 0.5, 0.4), ARCH.x, 5.1, ARCH.z, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.CylinderGeometry(0.55, 0.8, 1.1, 12), ARCH.x, 4.1, ARCH.z, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.SphereGeometry(0.45, 12, 8), ARCH.x, 4.75, ARCH.z, 0, 0, 0, 0xffe9a0));
    // floodlight poles
    for (const [px, pz] of [[CX - 24, CZ - 19], [CX + 24, CZ - 19], [CX - 24, CZ + 19], [CX + 24, CZ + 19]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.16, 7, 7), px, 3.5, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.5, 0.45, 0.4), px, 7.1, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xffe9b0));
    }
    // gate posts at the north gap
    parts.push(part(new THREE.BoxGeometry(0.3, 3.2, 0.3), CX - 4, 1.6, CZ - 17, 0, 0, 0, 0xd8b13a));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.2, 0.3), CX + 4, 1.6, CZ - 17, 0, 0, 0, 0xd8b13a));
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
    kit.name = 'derby-kit';
    this.group.add(kit);
    // fence colliders (north split for the gate)
    this.solid(CX - 14, CZ - 17, 8, 0.3); this.solid(CX + 14, CZ - 17, 8, 0.3);
    this.solid(CX, CZ + 17, 22, 0.3);
    this.solid(CX - 22, CZ, 0.3, 17); this.solid(CX + 22, CZ, 0.3, 17);
  }

  private buildSpectators() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.3, 1.1, 0, 0, 0, 0, 0xff7a1a));
    this.spectators = new THREE.InstancedMesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 6);
    this.spectators.name = 'derby-spectators'; this.spectators.frustumCulled = false;
    this.spectators.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const cols = [0xe23b2e, 0x2456d6, 0xf2b705, 0x2fa84f, 0x9b30ff, 0x26c6d9];
    for (let i = 0; i < 6; i++) this.spectators.setColorAt(i, this.tmp.setHex(cols[i]));
    if (this.spectators.instanceColor) this.spectators.instanceColor.needsUpdate = true;
    this.group.add(this.spectators);
    this.folk = dressPeople(this.spectators, 'casual', { trial: true, owner: this.spectators, yaw: Math.PI, act: (i) => (i % 2 ? 'cheer' : 'clap') }); // the boxes had their backs to the derby
  }

  private placeSpectators(t: number) {
    const spots: [number, number, number][] = [
      [CX - 12, CZ - 20.5, Math.PI], [CX - 4, CZ - 20.5, Math.PI], [CX + 4, CZ - 20.5, Math.PI],
      [CX - 12, CZ + 20.5, 0], [CX + 4, CZ + 20.5, 0], [CX + 13, CZ + 20.5, 0],
    ];
    for (let i = 0; i < 6; i++) {
      const bob = this.active ? Math.abs(Math.sin(t * 6 + i * 1.3)) * 0.18 : Math.abs(Math.sin(t * 1.4 + i)) * 0.03;
      this.euler.set(0, spots[i][2], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(spots[i][0], bob, spots[i][1]); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.spectators.setMatrixAt(i, this.mat);
    }
    this.spectators.instanceMatrix.needsUpdate = true;
  }

  private start() {
    const g = this.game;
    if (g.player.cash < ENTRY) { g.bus.emit('toast', { big: 'DERBY', small: `Entry is ${ENTRY} dollars` }); return; }
    g.bus.emit('cash', { amount: -ENTRY, reason: 'derby entry' });
    this.active = true; this.smashes = 0; this.damage = 0; this.left = ROUND;
    this.playerCar = g.spawnVehicle('muscle', new THREE.Vector3(-461, 0.9, CZ), Math.PI / 2, 0xb03028);
    this.playerCar.input.handbrake = true;
    g.player.enter(this.playerCar);
    g.bus.emit('playerEnterVehicle', { vehicle: this.playerCar });
    this.foes = [];
    FOES.forEach((f, i) => {
      const v = g.spawnVehicle(f.kind, new THREE.Vector3(WAY[f.wp].x, 0.9, WAY[f.wp].z), Math.PI / 2, f.color);
      v.input.handbrake = false;
      const d = g.traffic.adopt(v, 0.7);
      d.civilian = false; d.obeySignals = false; d.cruise = f.cruise;
      d.goal = new THREE.Vector3(WAY[(f.wp + 1) % WAY.length].x, 0, WAY[(f.wp + 1) % WAY.length].z);
      this.foes.push({ v, smashed: false, wp: (f.wp + 1) % WAY.length, cool: 0 });
    });
    g.bus.emit('toast', { big: 'DEMOLITION DERBY!', small: `Smash 5 cars over 10 m/s in ${ROUND / 60} minutes - ${ENTRY} dollars entry` });
  }

  private end(pay: number, reason: string) {
    const g = this.game;
    this.active = false; this.left = 0;
    for (const f of this.foes) {
      g.traffic.release(f.v);
      if (g.vehicles.includes(f.v)) g.removeVehicle(f.v);
    }
    this.foes = [];
    if (this.playerCar && g.vehicles.includes(this.playerCar)) {
      if (g.player.vehicle === this.playerCar) g.player.exit();
      g.removeVehicle(this.playerCar);
    }
    this.playerCar = null;
    this.hud.style.opacity = '0'; this.lastHud = '';
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'derby' });
    g.bus.emit('toast', { big: pay > 0 ? 'DERBY CROWN!' : 'DERBY OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateFoes(dt: number) {
    const g = this.game;
    for (const f of this.foes) {
      f.cool = Math.max(0, f.cool - dt);
      if (f.smashed || f.v.destroyed || !g.vehicles.includes(f.v)) continue;
      const goal = WAY[f.wp];
      if (Math.hypot(f.v.position.x - goal.x, f.v.position.z - goal.z) < 7) {
        f.wp = (f.wp + 1) % WAY.length;
        const d = g.traffic.drivers.get(f.v);
        if (d) d.goal = new THREE.Vector3(WAY[f.wp].x, 0, WAY[f.wp].z);
      }
    }
  }

  private checkSmashes() {
    const pv = this.playerCar;
    if (!pv) return;
    const speed = Math.abs(pv.speed);
    if (speed <= 10) return;
    for (const f of this.foes) {
      if (f.smashed || f.cool > 0 || !this.game.vehicles.includes(f.v) || f.v.destroyed) continue;
      if (Math.hypot(pv.position.x - f.v.position.x, pv.position.z - f.v.position.z) < 3.6) {
        f.smashed = true; f.cool = 2;
        const pay = 40 + Math.min(40, Math.floor((speed - 10) * 3));
        this.smashes++; this.damage += 40;
        f.v.health = Math.max(5, f.v.health - 45);
        this.game.traffic.release(f.v);
        f.v.input.throttle = 0; f.v.input.steer = 0; f.v.input.handbrake = true;
        this.game.shake += 0.12;
        this.game.bus.emit('cash', { amount: pay, reason: 'derby smash' });
        this.game.bus.emit('toast', { big: `SMASH ${this.smashes}/5!`, small: `+${pay} dollars - damage dealt ${this.damage}` });
        if (this.smashes >= 5) {
          const crown = 250 + Math.min(250, this.damage);
          this.end(crown, `All five wrecked with ${this.damage} damage dealt`);
        }
        return;
      }
    }
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near && !this.active) this.setHint(''); }
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'DOCKS DEMOLITION DERBY', small: 'Entry at the judges hut - smash five cars, take the crown' }); }
    this.souvenirCool = Math.max(0, this.souvenirCool - dt);
    this.flood.intensity = g.gfx.night * 110;
    if (near) this.placeSpectators(g.time);
    if (this.active) {
      this.position.copy(this.playerCar?.position ?? new THREE.Vector3(CX, 1, CZ));
      if (near) g.frameBlips.push({ x: CX, z: CZ, color: '#ff7a1a', size: 1.4 });
      const pv = g.player.vehicle;
      if (!pv || pv.destroyed || g.dead) { this.end(0, pv?.destroyed ? 'Your car was wrecked' : 'Derby over'); return; }
      this.left -= dt;
      if (this.left <= 0) { this.end(0, `Time - ${this.smashes}/5 smashed`); return; }
      this.updateFoes(dt);
      this.checkSmashes();
      if (!this.active) return;
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.1;
        const line = `SMASHES ${this.smashes}/5  ·  ${Math.floor(Math.abs(pv.speed) * 3.6)} km/h\n${Math.floor(Math.max(0, this.left) / 60)}:${String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0')} LEFT  ·  DAMAGE ${this.damage}`;
        if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
        this.hud.style.opacity = '1';
      }
      return;
    }
    if (!near || g.player.vehicle || g.dead) { this.setHint(''); return; }
    if (!this.open()) { this.setHint(this.dist(HUT.x, HUT.z) < 60 ? 'DERBY - CLOSED (10:00-23:00)' : ''); return; }
    const nearHut = this.dist(HUT.x, HUT.z) < 3.4;
    const nearArch = this.dist(ARCH.x, ARCH.z) < 3.4;
    this.setHint(nearHut ? `E - Derby entry, ${ENTRY} dollars, smash 5` : nearArch ? `E - Trophy souvenir, ${SOUVENIR} dollars, +10 HP` : '');
    if (!g.input.pressed('KeyE')) return;
    if (nearHut) this.start();
    else if (nearArch) {
      if (this.souvenirCool > 0) { g.bus.emit('toast', { big: 'DERBY', small: 'Souvenir cooldown - 30 s' }); return; }
      if (g.player.cash < SOUVENIR) { g.bus.emit('toast', { big: 'DERBY', small: `Souvenir is ${SOUVENIR} dollars` }); return; }
      g.bus.emit('cash', { amount: -SOUVENIR, reason: 'derby souvenir' });
      g.player.health = Math.min(100, g.player.health + 10);
      this.souvenirCool = 30;
      g.bus.emit('toast', { big: 'TROPHY SOUVENIR!', small: '+10 HP - good luck out there' });
    }
  }
}
