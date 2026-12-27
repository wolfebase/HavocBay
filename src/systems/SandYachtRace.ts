/**
 * S1171 - Sand Yacht Tide Race. A 4-gate beach race on the sand at (287, 540),
 * between BEACH_Z and the shore line: borrow a sand yacht on foot, sail W/S
 * and steer A/D (tap-stick on phones) through 4 blipped gates in order, and
 * hold the prompt 1 s at each gate to trim the sail. A gate cleared in under
 * 40 s pays double; the tide rises every 30 s and floods gates from the back
 * (a flooded gate costs 10 s), and a beach ped drops towels across the sand
 * (hitting one costs 10 s). 4 minutes, 4 gates, finish pays PAY.score.
 * Open 09:00-17:00. One merged yacht kit (2 instances), one rival, one ped.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { terrainHeight, shoreZ, SEA, BEACH_Z, sstep } from '../world/Layout';

const CX = 287, CZ = 540;
const START = { x: 287, z: 540 };
const GATES = [
  { x: 247, z: 528 }, { x: 327, z: 528 }, { x: 327, z: 568 }, { x: 247, z: 568 },
];
const LIMIT = 240, GATE_R = 6.5, TOWEL_R = 1.7;
const NEAR = 300;
const PED_SPOTS = [{ x: 268, z: 546 }, { x: 306, z: 552 }, { x: 287, z: 562 }, { x: 262, z: 532 }];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class SandYachtRace implements System {
  static anchor = { x: 287, z: 540, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private racing = false;
  private base = 0.1;
  private gateY = new Float32Array(GATES.length);
  private yachts!: THREE.InstancedMesh;
  private tideMesh: THREE.Mesh | null = null;
  private tideMat: THREE.MeshStandardMaterial | null = null;
  private hoops: InstHandle[] = [];
  private rings: InstHandle[] = [];
  private towel: InstHandle | null = null;
  private ped: CharacterModel | null = null;
  private pedSpot = 0; private pedX = PED_SPOTS[0].x; private pedZ = PED_SPOTS[0].z; private pedYaw = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#ffd23f', size: 8 };
  private px = START.x; private pz = START.z; private pyaw = Math.PI / 2; private speed = 0;
  private rx = START.x + 6; private rz = START.z + 4; private ryaw = -Math.PI / 2;
  private nextGate = 0; private gateStart = 0; private raceT = 0;
  private rivalGate = 0; private rivalDone = false;
  private tideSec = 0; private tideStage = 0; private secAcc = 0;
  private towelOn = false; private towelX = 0; private towelZ = 0; private towelT = 0; private towelCd = 6;
  private gateColorState = -1;
  private flag: THREE.Mesh | null = null; private flagMat: THREE.MeshBasicMaterial | null = null;
  private sandDisc: InstHandle | null = null;
  private surf = 1; private grip = 0.8; private windSpd = 0; private windX = 2; private windZ = 1;
  private surfBand = '';
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).sandYachtRace = this;
    this.group.name = 'sand-yacht-race';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    for (let i = 0; i < GATES.length; i++) {
      try { const y = game.city.heightAt(GATES[i].x, GATES[i].z); this.gateY[i] = Number.isFinite(y) ? y : this.base; }
      catch { this.gateY[i] = this.base; }
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildStatic();
    this.buildFlag();
    this.buildYachts();
    this.buildGates();
    this.buildPed();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed && this.racing) this.endRace(false, 'You went down'); });
  }

  debug() {
    return { active: this.racing, visible: this.group.visible, gate: this.nextGate + 1, rivalGate: this.rivalGate + 1, rivalDone: this.rivalDone, tideStage: this.tideStage, timeLeft: this.racing ? Math.max(0, Math.ceil(LIMIT - this.raceT)) : LIMIT, x: +this.px.toFixed(1), z: +this.pz.toFixed(1), open: this.open(), surf: +this.surf.toFixed(2), grip: +this.grip.toFixed(2), wind: +this.windSpd.toFixed(1), band: this.surfBand };
  }

  busy() { return this.racing; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  private onWater(x: number, z: number) { try { return terrainHeight(x, z) < SEA + 0.02; } catch { return false; } }
  private flooded(i: number) { return this.tideStage >= 4 - i; }
  private groundY(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ } return terrainHeight(x, z); }
  // 0 = dry boardwalk sand, 1 = waterline. Hard-packed near the water, soft in the centre.
  private shoreT(x: number, z: number) { const d = shoreZ(x) - BEACH_Z; return d > 1 ? THREE.MathUtils.clamp((z - BEACH_Z) / d, 0, 1) : 1; }
  private surfaceFactor(x: number, z: number) { return 0.55 + 0.9 * sstep(0.3, 0.75, this.shoreT(x, z)); }
  private surfName(t: number) { return t >= 0.75 ? 'PACKED' : t >= 0.45 ? 'FIRM' : 'SOFT SAND'; }
  private readWind() {
    const w = (this.game as any).weather?.wind as { x?: number; z?: number } | undefined;
    if (w && Number.isFinite(w.x) && Number.isFinite(w.z) && w.x !== undefined && w.z !== undefined) { this.windX = w.x; this.windZ = w.z; }
    this.windSpd = Math.hypot(this.windX, this.windZ);
  }
  // Sail grip 0.25..1: beam wind lifts best, a tailwind pushes, a headwind stalls you (tack diagonally).
  private windGrip(yaw: number) {
    if (this.windSpd < 0.5) return 0.8;
    const hx = Math.sin(yaw), hz = Math.cos(yaw);
    const along = (this.windX * hx + this.windZ * hz) / this.windSpd;
    const cross = Math.abs(this.windX * hz - this.windZ * hx) / this.windSpd;
    return THREE.MathUtils.clamp(0.55 + 0.3 * along + 0.35 * cross, 0.25, 1);
  }
  private buildFlag() {
    this.flagMat = mats.uniqueBasic({ color: 0xff9500, side: THREE.DoubleSide });
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.35, 4, 1), this.flagMat);
    this.flag.position.set(START.x + 5.55, this.base + 4.05, START.z - 3);
    this.flag.geometry.translate(0.65, 0, 0);
    this.group.add(this.flag);
    this.sandDisc = inst.add('disc', { x: START.x, y: 0.1, z: START.z, scale: 1.6, color: 0xfff2c0, owner: this.group });
    this.sandDisc.setVisible(false);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    // launch hut, flag pole and sand strip dressing around the start
    for (const sx of [-2.2, 2.2]) parts.push(part(new THREE.BoxGeometry(0.14, 2.2, 0.14), START.x + sx, b + 1.1, START.z - 3, 0, 0, 0, 0x6b4a2a));
    parts.push(part(new THREE.BoxGeometry(5.6, 0.16, 3.4), START.x, b + 2.3, START.z - 1.5, -0.25, 0, 0, 0xc94f2e));
    parts.push(part(new THREE.BoxGeometry(5.0, 1.0, 0.1), START.x, b + 1.3, START.z - 0.1, 0, 0, 0, 0xf2b705));
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.08, 4.6, 7), START.x + 4.5, b + 2.3, START.z - 3, 0, 0, 0, 0x555a66));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.8, 0.04), START.x + 5.25, b + 4.1, START.z - 3, 0, 0, 0, 0xff9500));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.name = 'sand-yacht-launch'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.tideMat = mats.unique({ color: 0x2a7ad8, roughness: 0.35, metalness: 0.1, transparent: true, opacity: 0.55 });
    this.tideMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.tideMat);
    this.tideMesh.rotation.x = -Math.PI / 2;
    this.tideMesh.position.set(CX, b + 0.12, shoreZ(CX) - 4);
    this.tideMesh.scale.set(150, 1.5, 1);
    this.tideMesh.visible = false;
    this.tideMesh.name = 'sand-yacht-tide';
    this.group.add(this.tideMesh);
  }

  private yachtGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.1, 0.28, 3.2), 0, 0.55, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.8, 0.5, 1.2), 0, 0.95, -0.6, 0, 0, 0, 0x2b3a55));
    for (const [sx, sz] of [[-0.62, 1.1], [0.62, 1.1], [-0.62, -1.1], [0.62, -1.1]])
      parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 10), sx, 0.3, sz, 0, 0, Math.PI / 2, 0x222222));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 4.2, 7), 0, 2.6, -0.9, -0.12, 0, 0, 0x777d88));
    parts.push(part(new THREE.BoxGeometry(0.06, 2.7, 1.7), 0.12, 2.6, -0.75, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.16, 8, 6), 0, 1.35, 0.15, 0, 0, 0, 0xc98f6b));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo!;
  }

  private buildYachts() {
    const geo = this.yachtGeometry();
    this.yachts = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1 }), 2);
    this.yachts.name = 'sand-yacht-race-yachts'; this.yachts.frustumCulled = false; this.yachts.castShadow = false;
    this.yachts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tmp.setHex(0xff9500); this.yachts.setColorAt(0, this.tmp);
    this.tmp.setHex(0x2456d6); this.yachts.setColorAt(1, this.tmp);
    if (this.yachts.instanceColor) this.yachts.instanceColor.needsUpdate = true;
    this.group.add(this.yachts);
    this.placeYacht(0, this.px, this.pz, this.pyaw);
    this.placeYacht(1, this.rx, this.rz, this.ryaw);
  }

  private placeYacht(i: number, x: number, z: number, yaw: number) {
    this.euler.set(0, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.groundY(x, z), z); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.yachts.setMatrixAt(i, this.mat);
    this.yachts.instanceMatrix.needsUpdate = true;
  }

  private buildGates() {
    for (let i = 0; i < GATES.length; i++) {
      const g = GATES[i], nxt = GATES[(i + 1) % GATES.length];
      const rotY = Math.atan2(nxt.x - g.x, nxt.z - g.z);
      this.hoops.push(inst.add('hoop', { x: g.x, y: this.gateY[i] + 0.1, z: g.z, scale: 3.4, rotY, color: 0xffd23f, owner: this.group }));
      this.rings.push(inst.add('ring', { x: g.x, y: this.gateY[i] + 0.06, z: g.z, scale: 4.4, color: 0xffd23f, owner: this.group }));
    }
    this.towel = inst.add('box', { x: 0, y: -10, z: 0, sx: 1.7, sy: 0.07, sz: 1.1, color: 0xff5a8a, owner: this.group });
    this.towel.setVisible(false);
  }

  private buildPed() {
    this.ped = new CharacterModel(MODELS.woman);
    this.ped.applyLook(randomLook('beach', true, () => 0.3));
    this.ped.object.position.set(this.pedX, this.groundY(this.pedX, this.pedZ), this.pedZ);
    this.ped.whenReady.then(() => { if (!this.disposed) this.ped?.play('walk', 0); }).catch(() => {});
    this.group.add(this.ped.object);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRace() {
    if (this.racing || !this.open()) return;
    this.racing = true;
    this.px = START.x; this.pz = START.z; this.pyaw = Math.PI / 2; this.speed = 0;
    this.rx = START.x + 6; this.rz = START.z + 4; this.ryaw = -Math.PI / 2;
    this.nextGate = 0; this.gateStart = 0; this.raceT = 0;
    this.rivalGate = 0; this.rivalDone = false;
    this.tideSec = 0; this.tideStage = 0; this.secAcc = 0; this.gateColorState = -1; this.surfBand = '';
    this.towelOn = false; this.towelCd = 6; this.towel?.setVisible(false);
    if (this.tideMesh) this.tideMesh.visible = true;
    const p = this.game.player;
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.px, this.groundY(this.px, this.pz), this.pz)); p.facing = this.pyaw;
    this.game.bus.emit('mission', { kind: 'start', id: 'sand-yacht-tide-race', text: '4 gates before the tide' });
    this.game.hud.toast('TIDE RACE', 'Beat the rival through 4 gates - hold at each gate to trim the sail');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private endRace(finished: boolean, reason: string) {
    if (!this.racing) return;
    this.racing = false;
    if (this.tideMesh) this.tideMesh.visible = false;
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(START.x, this.groundY(START.x, START.z), START.z)); p.facing = Math.PI / 2;
    this.px = START.x; this.pz = START.z; this.speed = 0;
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'fail', id: 'sand-yacht-tide-race', text: reason });
    if (finished) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'sand yacht tide race' });
      this.game.hud.toast('RACE WON!', `${this.rivalDone ? 'Rival got there first, but the finish still pays ' : 'You beat the rival - '}+${PAY.score} dollars in ${Math.round(this.raceT)}s`);
    } else {
      this.game.hud.toast('RACE OVER', reason);
    }
    this.setHud('');
  }

  private clearGate() {
    if (!this.racing) return;
    const i = this.nextGate, g = GATES[i];
    const took = this.raceT - this.gateStart;
    const fast = took < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.flooded(i)) { this.raceT += 10; this.game.hud.toast('GATE FLOODED', `+10s penalty - gate ${i + 1} is under water`); }
    this.game.bus.emit('cash', { amount: pay, reason: 'sand yacht gate' });
    this.game.hud.toast(`GATE ${i + 1}/4`, `Sail trimmed in ${Math.round(took)}s - +${pay} dollars${fast ? ' (double: under 40s)' : ''}`);
    this.nextGate++;
    if (this.nextGate >= GATES.length) { this.endRace(true, `4 gates in ${Math.round(this.raceT)}s`); return; }
    this.gateStart = this.raceT;
    this.gateColorState = -1;
  }

  private refreshGateColors(t: number) {
    for (let i = 0; i < GATES.length; i++) {
      const g = GATES[i];
      const next = this.racing && i === this.nextGate;
      const done = this.racing && i < this.nextGate;
      const col = done ? 0x3cdc5a : this.flooded(i) ? 0x3aa8ff : next ? 0xffd23f : 0xff6a4d;
      this.hoops[i].setColor(col); this.rings[i].setColor(col);
      const s = next ? 4.4 + Math.sin(t * 5) * 0.35 : 4.4;
      this.rings[i].set(g.x, this.gateY[i] + 0.06, g.z, s);
    }
  }

  private updateRival(dt: number) {
    if (this.rivalDone) return;
    const t = GATES[this.rivalGate];
    const dx = t.x - this.rx, dz = t.z - this.rz, d = Math.hypot(dx, dz);
    const target = Math.atan2(dx, dz);
    let dy = target - this.ryaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.ryaw += THREE.MathUtils.clamp(dy, -2.1 * dt, 2.1 * dt);
    const sp = 9.5 * this.surfaceFactor(this.rx, this.rz) * this.windGrip(this.ryaw);
    this.rx += Math.sin(this.ryaw) * sp * dt;
    this.rz += Math.cos(this.ryaw) * sp * dt;
    if (d < 4) {
      this.rivalGate++;
      if (this.rivalGate >= GATES.length) { this.rivalDone = true; this.game.hud.toast('RIVAL FINISHED', 'The blue yacht beat you to gate 4 - finish anyway for the score payout'); }
    }
  }

  private updatePed(dt: number) {
    if (!this.ped) return;
    const spot = PED_SPOTS[this.pedSpot];
    const dx = spot.x - this.pedX, dz = spot.z - this.pedZ, d = Math.hypot(dx, dz);
    if (d < 1) {
      this.pedSpot = (this.pedSpot + 1) % PED_SPOTS.length;
      this.ped.whenReady.then(() => { if (!this.disposed) this.ped?.play('walk', 0); }).catch(() => {});
      return;
    }
    const sp = 2.2;
    this.pedX += (dx / d) * sp * dt; this.pedZ += (dz / d) * sp * dt;
    this.pedYaw = Math.atan2(dx, dz);
    this.ped.object.position.set(this.pedX, this.groundY(this.pedX, this.pedZ), this.pedZ);
    this.ped.object.rotation.y = this.pedYaw;
    this.ped.update(dt);
  }

  private updateRace(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRace(false, 'Race abandoned'); return; }
    this.raceT += dt;
    if (this.raceT >= LIMIT) { this.endRace(false, 'The tide won - 4 minutes up'); return; }
    // 1 Hz tide check
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc -= 1; this.tideSec++;
      if (this.tideSec % 30 === 0 && this.tideStage < 4) {
        this.tideStage++;
        if (this.tideMesh) this.tideMesh.scale.set(150, 1.5, 1);
        this.game.hud.toast('TIDE RISING', `Gate ${4 - this.tideStage + 1} is flooding - a flooded gate costs 10s`);
      }
      if (!this.towelOn) {
        this.towelCd -= 1;
        if (this.towelCd <= 0) {
          this.towelOn = true; this.towelT = 10;
          this.towelX = 235 + Math.random() * 78; this.towelZ = 522 + Math.random() * 44;
          this.towel?.setTRS(this.towelX, this.groundY(this.towelX, this.towelZ) + 0.08, this.towelZ, 1.7, 0.07, 1.1, 0.6);
          this.towel?.setVisible(true);
        }
      }
    }
    if (this.towelOn) {
      this.towelT -= dt;
      if (this.towelT <= 0 || Math.hypot(this.px - this.towelX, this.pz - this.towelZ) < TOWEL_R) {
        if (Math.hypot(this.px - this.towelX, this.pz - this.towelZ) < TOWEL_R) {
          this.raceT += 10; this.game.hud.toast('TOWEL!', 'A beach towel snagged the sail - +10s');
        }
        this.towelOn = false; this.towelCd = 10; this.towel?.setVisible(false);
      }
    }
    // sailing: sand writes the line. Packed waterline sand is fast, soft centre drags;
    // wind grip (beam best, headwind stalls) scales both top speed and steering.
    this.readWind();
    this.surf = this.surfaceFactor(this.px, this.pz);
    this.grip = this.windGrip(this.pyaw);
    const steer = inp.axis('KeyA', 'KeyD');
    this.pyaw += steer * 1.8 * dt * (0.55 + 0.65 * this.grip) * (this.speed < -0.5 ? -1 : 1);
    const top = 14 * this.surf * this.grip;
    const want = inp.down('KeyW') ? top : inp.down('KeyS') ? -4 * this.surf : 0;
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? (this.surf < 0.8 ? 1.1 : 1.9) : 2.6) * dt);
    const band = this.surfName(this.shoreT(this.px, this.pz));
    if (band !== this.surfBand) {
      if (this.surfBand) this.game.hud.toast(band, band === 'PACKED' ? 'Hard-packed sand - flat out' : band === 'SOFT SAND' ? 'Soft centre - the sail drags' : 'Firm sand');
      this.surfBand = band;
    }
    this.px += Math.sin(this.pyaw) * this.speed * dt;
    this.pz += Math.cos(this.pyaw) * this.speed * dt;
    if (this.px < 228 || this.px > 346) { this.px = THREE.MathUtils.clamp(this.px, 228, 346); this.speed = 0; }
    if (this.pz < 520) { this.pz = 520; this.speed = 0; }
    const maxZ = shoreZ(this.px) - 3;
    if (this.pz > maxZ) { this.pz = maxZ; this.speed = 0; }
    p.teleport(new THREE.Vector3(this.px, this.groundY(this.px, this.pz), this.pz));
    p.facing = this.pyaw;
    this.placeYacht(0, this.px, this.pz, this.pyaw);
    this.updateRival(dt);
    this.placeYacht(1, this.rx, this.rz, this.ryaw);
    if (this.flag) this.flag.rotation.y = Math.atan2(-this.windZ, this.windX);
    if (this.sandDisc) {
      const soft = this.surf < 0.8 && Math.abs(this.speed) > 3;
      this.sandDisc.setVisible(soft);
      if (soft) this.sandDisc.set(this.px, this.groundY(this.px, this.pz) + 0.08, this.pz, 1.6 + Math.min(1, Math.abs(this.speed) * 0.06));
    }
    // trim offer at the next gate
    const gate = GATES[this.nextGate];
    if (Math.hypot(this.px - gate.x, this.pz - gate.z) < GATE_R) {
      const fast = this.raceT - this.gateStart < 40;
      (g as any).interact?.offer({
        id: 'sand-yacht-trim', x: gate.x, y: 1, z: gate.z, r: GATE_R, priority: 8, hold: 1, vehicleOk: true,
        label: `Trim the sail at gate ${this.nextGate + 1}/4 - +${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double!)' : ''}${this.flooded(this.nextGate) ? ' - GATE FLOODED, +10s' : ''}`,
        act: () => this.clearGate(),
      });
    }
    const left = Math.max(0, Math.ceil(LIMIT - this.raceT));
    const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][(Math.round((Math.atan2(this.windX, -this.windZ) * 180 / Math.PI + 360) / 45) % 8)];
    this.setHud(`GATE ${Math.min(4, this.nextGate + 1)}/4 · ${Math.abs(Math.floor(this.speed))} m/s · ${this.surfBand || this.surfName(this.shoreT(this.px, this.pz))} · wind ${compass} ${Math.round(this.windSpd)} · ${left}s`);
    this.blip.x = gate.x; this.blip.z = gate.z; this.blip.color = this.flooded(this.nextGate) ? '#3aa8ff' : '#ffd23f';
    g.frameBlips.push(this.blip);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    for (const h of this.hoops) h.setVisible(this.racing);
    if (!near && !this.racing) return;
    if (!this.racing && !this.open()) {
      const p = g.player.position;
      if (near && !g.player.vehicle && !g.dead && Math.hypot(p.x - START.x, p.z - START.z) < 6) this.setHud('TIDE RACE CLOSED - sails run 09:00-17:00');
      else this.setHud('');
      return;
    }
    if (near && !this.racing) g.frameBlips.push(this.blip);
    if (this.racing) {
      this.updateRace(dt);
    } else {
      this.blip.x = START.x; this.blip.z = START.z; this.blip.color = '#ffd23f';
      this.placeYacht(0, this.px, this.pz, this.pyaw);
      this.placeYacht(1, this.rx, this.rz, this.ryaw);
      const p = g.player.position;
      if (!g.player.vehicle && !g.dead && !this.onWater(p.x, p.z) && Math.hypot(p.x - START.x, p.z - START.z) < 6) {
        this.setHud(`TIDE RACE - 4 gates, finish pays ${PAY.score} dollars`);
        (g as any).interact?.offer({
          id: 'sand-yacht-race-start', x: START.x, y: 1, z: START.z, r: 6, priority: 5,
          label: `Borrow a sand yacht - 4-gate tide race, finish pays ${PAY.score} dollars`,
          act: () => this.startRace(),
        });
      } else this.setHud('');
    }
    if (near) {
      this.readWind();
      if (this.flag) this.flag.rotation.y = Math.atan2(-this.windZ, this.windX);
      this.updatePed(dt);
      if (this.gateColorState !== this.nextGate || this.racing) this.refreshGateColors(g.time);
    }
  }

  dispose() {
    this.disposed = true;
    if (this.racing) { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mt = m.material as THREE.Material; if (mt === this.tideMat) mt.dispose(); } });
    for (const h of this.hoops) h.remove();
    for (const h of this.rings) h.remove();
    this.towel?.remove();
    this.sandDisc?.remove(); this.sandDisc = null;
    this.flagMat?.dispose(); this.flagMat = null; this.flag = null;
    this.hoops.length = 0; this.rings.length = 0;
    this.hud?.remove();
    delete (this.game as any).sandYachtRace;
  }
}
