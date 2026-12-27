/**
 * S1951 - Hook, Line and Sinker: reel in a moving car.
 * Reel rig on the sidewalk at (153, 147), 11 m off the x=164
 * road, hours 12:00-20:00. The fun is a fishing reel, not a chase: the hook
 * only bites a rival car when you drive at its speed (within 2 m/s), reeling
 * only pays while you match, the line pays out 6 m/s when you fall behind,
 * and pulling away too fast strains and snaps the line. Reel 3 rival cars
 * 80 m each in 4 minutes to bank PAY.gig. A snap costs 10 s; a jerk over
 * 8 m/s of speed difference adds 10 heat.
 */
import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from '../systems/Bank';

const CX = 164, CZ = 123;        // road centre (road runs along z)
const SX = 153, SZ = 147;        // reel rig, 11 m off the road centre
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const RUN_T = 240, NEED = 3, TOW_LEN = 80;
const MATCH = 2.5, HOOK_MATCH = 2, PAYOUT = 6, REEL_RATE = 4.5, STRAIN_MAX = 2.5;
const JERK = 8, HOOK_RANGE = 18, SNAP_DIST = 50, ROAD_LO = 70, ROAD_HI = 276;
const KINDS = ['sedan', 'muscle', 'hatchback', 'suv'];

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _mid = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3();
const _m = new THREE.Matrix4(), _c = new THREE.Color();
const _q = new THREE.Quaternion();

interface Rival {
  v?: Vehicle;
  mesh?: THREE.Mesh;
  cruise: number;
  dir: number;   // +1 drives +z, -1 drives -z
  z: number;
  dead: boolean;
}

export class HookLineSinker implements System {
  static anchor = { x: SX, z: SZ, r: 140 }; // rig on the pavement, 11 m off street x=164
  private group = new THREE.Group();
  private ring: InstHandle;
  private cones!: InstBatch;
  private line: THREE.Mesh;
  private lineGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
  private lineMat = mats.uniqueBasic({ color: 0xd9b45a });
  private spool: THREE.Mesh | null = null;
  private lurePivot: THREE.Group | null = null;
  private lureMesh: THREE.Group | null = null;
  private rivals: Rival[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#d9b45a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private tows = 0;
  private timeLeft = 0;
  private hooked: Rival | null = null;
  private reeled = 0;
  private strainT = 0;
  private heatCd = 0;
  private reelAcc = 0;
  private respawnT = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).hookLineSinker = this;
    this.group.name = 'hook-line-sinker';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.line = new THREE.Mesh(this.lineGeo, this.lineMat);
    this.line.castShadow = false;
    this.line.visible = false;
    this.line.frustumCulled = false;
    this.group.add(this.line);
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.cones.count = 0; // run only
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(152.5, 0, 137 + i * 2.8); // pavement, 11.5 m off the road
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(i % 2 ? 0xb04a38 : 0xd9b45a));
    }
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0xd9b45a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'hook-line-sinker', name: 'REEL', glyph: 'R', bg: '#8a5a00',
        rows: () => [
          { t: 'Hook, Line and Sinker', s: this.active ? `${this.tows}/${NEED} towed - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Match speed, reel ${NEED} cars - pays ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#d9b45a' },
          { t: 'Start a tow run', s: this.active ? 'Run live' : 'Get in a car', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.load();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // Giant fishing-reel sculpture on a slate stone, rod leaning west along the pavement.
    const merge = (parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D = this.group) => {
      const geo = parts.length ? mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false) : null; parts.forEach((g) => g.dispose());
      if (!geo) return null;
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      parent.add(m); return m;
    };
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    const stone: THREE.BufferGeometry[] = [], brass: THREE.BufferGeometry[] = [], walnut: THREE.BufferGeometry[] = [], cane: THREE.BufferGeometry[] = [];
    box(stone, 1.3, 0.4, 1.3, SX, 0.2, SZ);
    box(stone, 0.9, 0.15, 0.9, SX, 0.47, SZ);
    // reel frame posts
    box(brass, 0.1, 0.8, 0.1, SX - 0.55, 0.9, SZ); box(brass, 0.1, 0.8, 0.1, SX + 0.55, 0.9, SZ);
    merge(stone, mats.std({ color: 0x4a525c, roughness: 0.9 }));
    merge(walnut, mats.look('wood'));
    // brass reel: two discs + spokes, axis along x
    const reelParts: THREE.BufferGeometry[] = [];
    for (const off of [-0.12, 0.12]) {
      const d = new THREE.CylinderGeometry(0.8, 0.8, 0.08, 24); d.rotateZ(Math.PI / 2); d.translate(SX + off, 1.35, SZ); reelParts.push(d);
      const hub = new THREE.CylinderGeometry(0.14, 0.14, 0.36, 12); hub.rotateZ(Math.PI / 2); hub.translate(SX, 1.35, SZ); reelParts.push(hub);
    }
    for (let i = 0; i < 3; i++) {
      const sp = new THREE.BoxGeometry(0.06, 1.5, 0.1); sp.rotateX((i * Math.PI) / 3); sp.translate(SX, 1.35, SZ); reelParts.push(sp);
    }
    this.spool = merge(reelParts, mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.75 }));
    if (this.spool) this.spool.matrixAutoUpdate = true;
    // walnut crank handle on the reel
    const crank = new THREE.CylinderGeometry(0.04, 0.04, 0.35, 8); crank.rotateZ(Math.PI / 2); crank.translate(SX + 0.35, 1.35, SZ + 0.55);
    const knob = new THREE.SphereGeometry(0.09, 10, 8); knob.translate(SX + 0.55, 1.35, SZ + 0.55);
    merge([crank, knob], mats.look('wood'));
    // bent cane rod: from reel top up-west to 3.2 m, along the pavement (away from road)
    const rod = new THREE.CylinderGeometry(0.035, 0.05, 2.5, 8);
    rod.rotateZ(0.85); rod.translate(SX - 0.85, 2.25, SZ); cane.push(rod);
    const tip = new THREE.SphereGeometry(0.06, 8, 6); tip.translate(SX - 1.85, 3.2, SZ); cane.push(tip);
    merge(cane, mats.std({ color: 0x8a6b45, roughness: 0.7 }));
    // tackle box with bright flies at the foot
    box(walnut, 0.6, 0.35, 0.32, SX + 0.7, 0.18, SZ + 1.3);
    const flies: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const f = new THREE.ConeGeometry(0.05, 0.16, 8); f.translate(SX + 0.5 + i * 0.13, 0.42, SZ + 1.3); flies.push(f);
    }
    merge(flies, mats.std({ color: 0xd8382a, roughness: 0.5 }));
    // swinging lure: tiny red car on a line from the rod tip
    const pivot = new THREE.Group(); pivot.position.set(SX - 1.85, 3.2, SZ); this.group.add(pivot);
    this.lurePivot = pivot;
    const lineG = new THREE.CylinderGeometry(0.012, 0.012, 1.9, 6); lineG.translate(0, -0.95, 0);
    this.myGeos.push(lineG);
    const line = new THREE.Mesh(lineG, mats.basic({ color: 0xd9d9d9 })); line.castShadow = false; pivot.add(line);
    const carParts: THREE.BufferGeometry[] = [], darkParts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.6, 0.16, 0.26).toNonIndexed(); body.translate(0, -1.95, 0); carParts.push(body);
    const cab = new THREE.BoxGeometry(0.3, 0.13, 0.22).toNonIndexed(); cab.translate(-0.02, -1.8, 0); darkParts.push(cab);
    for (const [wx, wz] of [[-0.2, 0.14], [0.2, 0.14], [-0.2, -0.14], [0.2, -0.14]] as const) {
      const w = new THREE.CylinderGeometry(0.06, 0.06, 0.05, 10); w.rotateX(Math.PI / 2); w.translate(wx, -2.05, wz); darkParts.push(w);
    }
    const car = new THREE.Group();
    const cg = mergeGeometries(carParts, false); carParts.forEach((g) => g.dispose());
    if (cg) { this.myGeos.push(cg); const cm = new THREE.Mesh(cg, mats.std({ color: 0xc2262c, roughness: 0.35, metalness: 0.4 })); cm.castShadow = false; car.add(cm); }
    const dg = mergeGeometries(darkParts.map((g) => (g.index ? g.toNonIndexed() : g)), false); darkParts.forEach((g) => g.dispose());
    if (dg) { this.myGeos.push(dg); const dm = new THREE.Mesh(dg, mats.std({ color: 0x1c1e26, roughness: 0.5 })); dm.castShadow = false; car.add(dm); }
    pivot.add(car); this.lureMesh = car;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private load() {
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-hook-line-sinker') ?? '{}').wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-hook-line-sinker', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('REEL RIG CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    this.active = true; this.tows = 0; this.timeLeft = RUN_T;
    this.hooked = null; this.reeled = 0; this.strainT = 0; this.respawnT = 0;
    this.spawnRival(ROAD_LO + 22, 1, 9);
    this.spawnRival(ROAD_HI - 22, -1, 11.5);
    this.game.bus.emit('mission', { kind: 'start', id: 'hook-line-sinker', text: `Reel ${NEED} rival cars ${TOW_LEN} m each` });
    this.game.hud.toast('HOOK, LINE AND SINKER', `Match their speed - reel ${NEED} cars, finish pays ${PAY.gig} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.hooked = null;
    this.clearRivals();
    this.line.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'hook-line-sinker' });
  }

  private spawnRival(z: number, dir: number, cruise: number) {
    const r: Rival = { cruise, dir, z, dead: false };
    const kind = KINDS[this.rivals.length % KINDS.length];
    try {
      const sv = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
      if (typeof sv === 'function') {
        r.v = sv.call(this.game, kind, new THREE.Vector3(CX, 0.9, z), dir > 0 ? 0 : Math.PI, 0xd8382a);
        r.v.driver = 'ai';
        this.rivals.push(r);
        return;
      }
    } catch { /* fall through to the prop car */ }
    // Fallback: a local merged prop car that drives the road itself.
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.6, 0.5, 2).toNonIndexed(); cab.translate(0, 1.05, -0.2); parts.push(cab);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8382a, roughness: 0.4, metalness: 0.5 }));
    mesh.position.set(CX, 0, z);
    mesh.rotation.y = dir > 0 ? 0 : Math.PI;
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    r.mesh = mesh;
    this.rivals.push(r);
  }

  private clearRivals() {
    for (const r of this.rivals) {
      if (r.v && !r.v.destroyed && this.game.player.vehicle !== r.v) {
        try { this.game.removeVehicle(r.v); } catch { /* already gone */ }
      }
      if (r.mesh) { this.group.remove(r.mesh); r.mesh.geometry.dispose(); }
    }
    this.rivals.length = 0;
  }

  private rivalPos(r: Rival, out: THREE.Vector3): THREE.Vector3 {
    if (r.v && !r.v.destroyed) return out.copy(r.v.position);
    if (r.mesh) return out.copy(r.mesh.position);
    return out.set(CX, 1, r.z);
  }

  private rivalSpeed(r: Rival): number {
    if (r.v && !r.v.destroyed) return Math.abs(r.v.speed);
    return r.cruise;
  }

  private playerAnchor(out: THREE.Vector3): THREE.Vector3 {
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) return out.copy(v.position);
    return out.copy(this.game.player.position);
  }

  private playerSpeed(): number {
    const v = this.game.player.vehicle;
    return v && !v.destroyed ? Math.abs(v.speed) : 0;
  }

  private castHook() {
    if (!this.active || this.hooked || !this.game.player.vehicle) return;
    let best: Rival | null = null, bestD = HOOK_RANGE;
    for (const r of this.rivals) {
      if (r.dead) continue;
      const d = this.rivalPos(r, _a).distanceTo(this.playerAnchor(_b));
      if (d < bestD) { bestD = d; best = r; }
    }
    if (!best) { this.game.hud.toast('NO RIVAL NEAR', `Get within ${HOOK_RANGE} m of a rival car`); return; }
    const diff = Math.abs(this.playerSpeed() - this.rivalSpeed(best));
    if (diff > HOOK_MATCH) {
      this.game.hud.toast('HOOK SLIPS', `Match speed first - you differ by ${diff.toFixed(1)} m/s`);
      return;
    }
    this.hooked = best; this.reeled = 0; this.strainT = 0;
    this.game.hud.toast('HOOKED!', `Reel ${TOW_LEN} m - hold REEL, stay matched`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
  }

  private reelBurst() {
    const r = this.hooked;
    if (!r || r.dead) return;
    const diff = Math.abs(this.playerSpeed() - this.rivalSpeed(r));
    if (diff > HOOK_MATCH) {
      this.game.hud.toast('REEL SLIPS', `Match speed first - differ by ${diff.toFixed(1)} m/s`);
      return;
    }
    this.reeled = Math.min(TOW_LEN, this.reeled + 10);
    if (this.reeled >= TOW_LEN) this.completeTow();
  }

  private snapLine(reason: string) {
    if (!this.hooked) return;
    this.hooked = null; this.reeled = 0; this.strainT = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.line.visible = false;
    this.game.hud.toast('LINE SNAPPED', `${reason} - minus 10 seconds`);
  }

  private completeTow() {
    const r = this.hooked;
    this.hooked = null; this.reeled = 0; this.strainT = 0;
    this.line.visible = false;
    if (r) {
      r.dead = true;
      if (r.v) { r.v.input.throttle = 0; r.v.input.steer = 0; r.v.input.handbrake = true; }
    }
    this.tows++;
    this.respawnT = 2;
    this.game.hud.toast(`TOWED ${this.tows}/${NEED}`, r ? 'Car banked - next rival on the road' : '');
    if (this.tows >= NEED) this.win();
  }

  private win() {
    this.active = false; this.wins++; this.save();
    this.clearRivals();
    this.line.visible = false;
    this.setHud('');
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hook line and sinker' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'hook-line-sinker', text: `${NEED} rival cars reeled in` });
    this.game.hud.toast('TOWS BANKED!', `${NEED} cars reeled - +${PAY.gig} dollars`);
  }

  private fail() {
    this.active = false; this.hooked = null;
    this.clearRivals();
    this.line.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'hook-line-sinker', text: `${this.tows}/${NEED} towed` });
    this.game.hud.toast('TIME UP', `${this.tows}/${NEED} towed - no gig payout`);
  }

  private driveRivals(dt: number) {
    for (const r of this.rivals) {
      if (r.dead) continue;
      if (r.v && !r.v.destroyed) {
        const p = r.v.position;
        r.z = p.z;
        if (p.z < ROAD_LO || p.z > ROAD_HI) { r.dead = true; continue; }
        r.v.input.steer = steerLane(r.v, 'x', CX);
        r.v.input.throttle = THREE.MathUtils.clamp((r.cruise - r.v.speed) * 0.35, -0.5, 0.9);
        r.v.input.handbrake = false;
      } else if (r.mesh) {
        r.z += r.dir * r.cruise * dt;
        r.mesh.position.set(CX, 0, r.z);
        if (r.z < ROAD_LO || r.z > ROAD_HI) r.dead = true;
      }
    }
    // Drop spent rivals and keep the road stocked while the run lives.
    if (this.active && this.rivals.some((r) => r.dead)) {
      for (const r of this.rivals) {
        if (!r.dead) continue;
        if (r.v && !r.v.destroyed && this.game.player.vehicle !== r.v) { try { this.game.removeVehicle(r.v); } catch { /* gone */ } }
        if (r.mesh) { this.group.remove(r.mesh); r.mesh.geometry.dispose(); }
      }
      this.rivals = this.rivals.filter((r) => !r.dead);
      if (this.respawnT <= 0) this.respawnT = 2;
    }
    if (this.active && this.respawnT > 0) {
      this.respawnT -= dt;
      if (this.respawnT <= 0 && this.rivals.length < 2) this.spawnRival(this.rivals.length ? ROAD_HI - 22 : ROAD_LO + 22, this.rivals.length ? -1 : 1, 9 + this.rivals.length * 2.5);
    }
  }

  private stepReel(dt: number) {
    const r = this.hooked;
    if (!r || r.dead) return;
    const diff = Math.abs(this.playerSpeed() - this.rivalSpeed(r));
    const dist = this.rivalPos(r, _a).distanceTo(this.playerAnchor(_b));
    if (dist > SNAP_DIST) { this.snapLine('Line pulled too far'); return; }
    if (diff > JERK && this.heatCd <= 0) {
      this.heatCd = 3;
      this.game.wanted.addHeat(10);
      this.game.hud.toast('JERK!', `Speed gap ${diff.toFixed(0)} m/s - +10 heat`);
    }
    if (diff <= MATCH) {
      this.reeled = Math.min(TOW_LEN, this.reeled + REEL_RATE * dt);
      this.strainT = Math.max(0, this.strainT - dt * 2);
      if (this.reeled >= TOW_LEN) { this.completeTow(); return; }
    } else if (this.playerSpeed() - this.rivalSpeed(r) > 4) {
      // Pulling away too fast strains the line until it snaps.
      this.strainT += dt;
      if (this.strainT > STRAIN_MAX) { this.snapLine('Pulled too fast'); return; }
    } else if (this.rivalSpeed(r) - this.playerSpeed() > 3) {
      // Falling behind pays the line back out.
      this.reeled = Math.max(0, this.reeled - PAYOUT * dt);
    }
  }

  private updateLine() {
    const r = this.hooked;
    if (!r || r.dead || !this.active) { if (this.line.visible) this.line.visible = false; return; }
    _a.copy(this.playerAnchor(_a)).setY(1.1);
    this.rivalPos(r, _b).setY(1.1);
    const len = _a.distanceTo(_b);
    if (len < 0.2) return;
    _mid.addVectors(_a, _b).multiplyScalar(0.5);
    _dir.subVectors(_b, _a).divideScalar(len);
    _q.setFromUnitVectors(_up, _dir);
    this.line.position.copy(_mid);
    this.line.quaternion.copy(_q);
    this.line.scale.set(1, len, 1);
    this.line.visible = true;
    // Ring under the hooked rival so the target stays readable.
    this.ring.set(this.rivalPos(r, _a).x, 0.06, this.rivalPos(r, _a).z, 3.4);
    this.ring.setVisible(true);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (dx * dx + dz * dz < 120 * 120) {
      if (this.spool) this.spool.rotation.x += d * 0.25;
      if (this.lurePivot) this.lurePivot.rotation.z = Math.sin(this.game.time * 1.2) * 0.18;
    }
    this.cones.count = this.active ? 8 : 0;
    if (this.active) {
      this.timeLeft -= d;
      this.heatCd = Math.max(0, this.heatCd - d);
      this.driveRivals(d);
      this.reelAcc += d;
      if (this.reelAcc >= 0.1) { this.reelAcc = 0; this.stepReel(0.1); }
      if (this.timeLeft <= 0 && this.active) { this.fail(); return; }
      this.updateLine();
      this.game.frameBlips.push(this.blip);
      const target = this.rivals.find((r) => !r.dead);
      if (!this.hooked && target && this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'hook-line-sinker-cast', x: CX, y: 1, z: this.rivalPos(target, _a).z, r: HOOK_RANGE,
          priority: 5, vehicleOk: true, label: 'Cast hook - match their speed',
          act: () => this.castHook(),
        });
      } else if (this.hooked && this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'hook-line-sinker-reel', x: this.rivalPos(this.hooked, _a).x, y: 1, z: this.rivalPos(this.hooked, _a).z, r: 60,
          priority: 6, vehicleOk: true, hold: 0.8, label: `REEL - ${Math.round(this.reeled)}/${TOW_LEN} m, stay matched`,
          act: () => this.reelBurst(),
        });
      }
      const hookedTxt = this.hooked ? ` | REELED ${Math.round(this.reeled)}/${TOW_LEN}m diff ${(Math.abs(this.playerSpeed() - this.rivalSpeed(this.hooked))).toFixed(1)}` : '';
      this.setHud(`TOWS ${this.tows}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s${hookedTxt}`);
    } else {
      this.line.visible = false;
      this.ring.setVisible(false);
      const nearProp = (this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - SZ) ** 2 < 36;
      this.setHud(nearProp && this.open() ? `REEL RIG - ${NEED} tows pays ${PAY.gig} dollars` : '');
      if (nearProp && this.open() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'hook-line-sinker-start', x: SX, y: 1, z: SZ, r: 6, priority: 3, vehicleOk: true,
          label: `Start REEL run - ${NEED} tows pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.busy(),
      open: this.open(), tows: this.tows, timeLeft: Math.ceil(Math.max(0, this.timeLeft)),
      hooked: !!this.hooked, reeled: Math.round(this.reeled), rivals: this.rivals.length, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hooked = null;
    this.clearRivals();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lineGeo.dispose();
    this.lineMat.dispose();
    this.cones.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).hookLineSinker;
  }
}
