/**
 * S3789 / S4307 - Sunset Sandboard Downhill, the drift rebuild.
 * The fun is: the board returns. It shoots south down the coral dune
 * front, drifts wide, and comes back north toward the ramp - so you
 * ride the slide and then catch your own drift. Start at the ramp for
 * PAY.petty: a 120-second run. Hold to catch for 1 s only while the
 * board is drifting back toward you. A missed pass costs 10 s.
 * Six catches bank PAY.job.
 * S4307 merge: every standing part (dune, rails, ramp, beach props,
 * spare boards) is one vertex-colour mesh; glow is a second mesh;
 * the BOARD sign is a third. The moving board is one SharedInst batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -287, CZ = 520, GY = 0.1;
const NEAR = 300, RUN_S = 120, NEED = 6, HOLD_S = 1, MISS_COST = 10;
const TOP_Z = 508, RAMP_Z = 520, END_Z = 531;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}
/** Dune profile: high coral lip at the top, flat sand by the ramp. */
function groundY(z: number): number {
  if (z <= TOP_Z + 1) return 2.2;
  if (z >= TOP_Z + 9) return GY + 0.06;
  return 2.2 - ((z - TOP_Z - 1) / 8) * (2.2 - GY - 0.06);
}

export class SunsetSandboardDownhill implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private boardBatch: InstBatch;
  // At most 3 materials in this file: shared vertex-colour, glow, sign.
  private staticMat = mats.std({ vertexColors: true, roughness: 0.9 });
  private glowMat = mats.unique({ color: 0x123a3a, emissive: 0x35e0ff, emissiveIntensity: 0.6, roughness: 0.4 });
  private signMat = mats.unique({ color: 0x0a2a2a, emissive: 0x35e0ff, emissiveIntensity: 1.4, roughness: 0.5 });
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private disposed = false;
  private active = false;
  private phase: 'out' | 'back' = 'out';
  private left = 0; private catches = 0; private misses = 0;
  private runs = 0; private wins = 0;
  private bz = TOP_Z; private bx = CX; private caughtPass = true;
  private pulse = 0;
  private lastGlow = -1;
  private lastBx = NaN; private lastBz = NaN; private lastYaw = NaN; private lastBoardVis = false;

  constructor(private game: Game) {
    (game as any).sunsetSandboardDownhill = this;
    this.group.name = 'sunset-sandboard-downhill';
    game.gfx.scene.add(this.group);
    this.buildSet();
    this.boardBatch = inst.batch('box', 3, { owner: this.group });
    this.boardBatch.setColorAt(0, _c.setHex(0xff5a3c));
    this.boardBatch.setColorAt(1, _c.setHex(0x222222));
    this.boardBatch.setColorAt(2, _c.setHex(0x222222));
    this.boardBatch.visible = false;
    this.syncBoard();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: RAMP_Z, scale: 2.6, color: 0x35e0ff, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Run ended'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sunset-sandboard', name: 'SANDBOARD', glyph: 'S', bg: '#b45a1a',
        rows: () => [
          { t: 'Drift Catch', s: this.active ? `${this.catches}/${NEED} catches - ${Math.ceil(this.left)}s left` : `Catch the returning board, ${PAY.job} dollars`, c: '#35e0ff' },
          { t: 'Start a run', s: this.active ? 'Run live' : `${PAY.petty} dollars entry - hold to catch`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }
  stop() { this.end(false, 'Run ended early'); }

  debug() {
    return { active: this.active, visible: this.group.visible, catches: this.catches, misses: this.misses, phase: this.phase, boardZ: Math.round(this.bz * 10) / 10, timeLeft: this.active ? Math.max(0, Math.ceil(this.left)) : 0, runs: this.runs, wins: this.wins, x: CX, z: CZ };
  }

  /** Standing set: dune, ramp, rails, lamp, floodlight, stall, cones, barrier, crates, spare boards. One mesh, one material. */
  private buildSet() {
    const p: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = TOP_Z + 1.4 + i * 1.8, h = groundY(z + 0.9) - GY;
      p.push(part(new THREE.BoxGeometry(13, Math.max(0.3, h), 2.1), i % 2 ? 0xff8a66 : 0xff7a5a, CX, GY + h / 2, z));
    }
    p.push(part(new THREE.BoxGeometry(13, 0.45, 2.6), 0xff6a4a, CX, 2.2 - 0.22, TOP_Z - 0.4));
    p.push(part(new THREE.BoxGeometry(13.4, 0.18, 0.4), 0x35e0ff, CX, 2.32, TOP_Z - 1.6));
    p.push(part(new THREE.BoxGeometry(2.4, 1.2, 30), 0xf2b06a, CX - 7.4, GY + 0.6, CZ + 4, 0, 0, 0.16));
    p.push(part(new THREE.BoxGeometry(2.4, 1.2, 30), 0xf2b06a, CX + 7.4, GY + 0.6, CZ + 4, 0, 0, -0.16));
    // Drift ramp: inclined deck with side rails, facing the returning board.
    p.push(part(new THREE.BoxGeometry(3.2, 0.35, 4.4), 0x35e0ff, CX, GY + 0.45, RAMP_Z, 0.32));
    p.push(part(new THREE.BoxGeometry(0.22, 0.7, 4.4), 0xff7a5a, CX - 1.7, GY + 0.8, RAMP_Z, 0.32));
    p.push(part(new THREE.BoxGeometry(0.22, 0.7, 4.4), 0xff7a5a, CX + 1.7, GY + 0.8, RAMP_Z, 0.32));
    p.push(part(new THREE.BoxGeometry(0.22, 1.5, 0.22), 0x6e4520, CX - 1.7, GY + 0.75, RAMP_Z - 2));
    p.push(part(new THREE.BoxGeometry(0.22, 1.5, 0.22), 0x6e4520, CX + 1.7, GY + 0.75, RAMP_Z - 2));
    // Lamp post (glow orb is in the glow mesh).
    p.push(part(new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8), 0x2e3136, CX - 7.5, GY + 1.7, TOP_Z + 5));
    p.push(part(new THREE.BoxGeometry(1.0, 0.09, 0.09), 0x2e3136, CX - 7.2, GY + 3.4, TOP_Z + 5));
    // Floodlight rig.
    p.push(part(new THREE.BoxGeometry(0.14, 2.6, 0.14), 0x2e3136, CX + 6.9, GY + 1.3, RAMP_Z + 2));
    p.push(part(new THREE.BoxGeometry(0.14, 2.6, 0.14), 0x2e3136, CX + 8.1, GY + 1.3, RAMP_Z + 2));
    p.push(part(new THREE.BoxGeometry(1.5, 0.9, 0.35), 0x2e3136, CX + 7.5, GY + 2.9, RAMP_Z + 2, -0.5, -0.6));
    // Sand shack stall, facing east.
    const sx = CX - 8.5;
    for (const dz of [-1.3, 1.3]) { p.push(part(new THREE.BoxGeometry(0.14, 2.5, 0.14), 0x6e4520, sx - 0.6, GY + 1.25, RAMP_Z + dz)); p.push(part(new THREE.BoxGeometry(0.14, 2.5, 0.14), 0x6e4520, sx + 0.6, GY + 1.25, RAMP_Z + dz)); }
    p.push(part(new THREE.BoxGeometry(1.7, 0.95, 2.9), 0x8a5a34, sx + 0.35, GY + 0.48, RAMP_Z));
    p.push(part(new THREE.BoxGeometry(2.2, 0.12, 3.3), 0xff7a5a, sx, GY + 2.6, RAMP_Z, 0.12));
    p.push(part(new THREE.BoxGeometry(0.1, 2.4, 2.9), 0x5a3a22, sx - 0.7, GY + 1.2, RAMP_Z));
    // Cones.
    for (let i = 0; i < 3; i++) p.push(part(new THREE.ConeGeometry(0.28, 0.65, 10), i % 2 ? 0xffffff : 0xff5a2a, CX + 3.6 + i * 0.95, GY + 0.32, RAMP_Z + 5));
    // Barrier.
    p.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), 0x2e3136, CX - 5.6, GY + 0.55, RAMP_Z + 5));
    p.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), 0x2e3136, CX - 3.4, GY + 0.55, RAMP_Z + 5));
    for (let i = 0; i < 4; i++) p.push(part(new THREE.BoxGeometry(0.55, 0.32, 0.08), i % 2 ? 0xeeeeee : 0xff5a2a, CX - 5.4 + i * 0.6, GY + 1.05, RAMP_Z + 5));
    // Crates by the stall.
    p.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x8a6a40, sx + 1.6, GY + 0.45, RAMP_Z - 2.2, 0, 0.3));
    p.push(part(new THREE.BoxGeometry(0.7, 0.7, 0.7), 0x6e4520, sx + 1.6, GY + 1.25, RAMP_Z - 2.2, 0, 0.1));
    // Spare boards on a rack, leaning.
    p.push(part(new THREE.BoxGeometry(0.16, 1.1, 0.16), 0x2e3136, CX + 3.4, GY + 0.55, RAMP_Z - 4.4));
    p.push(part(new THREE.BoxGeometry(0.16, 1.1, 0.16), 0x2e3136, CX + 3.4, GY + 0.55, RAMP_Z - 2.8));
    const boardCols = [0xff5a3c, 0x35e0ff, 0xffd23f];
    for (let i = 0; i < 3; i++) p.push(part(new THREE.BoxGeometry(0.42, 0.09, 1.8), boardCols[i], CX + 3.4, GY + 0.85, RAMP_Z - 4.4 + i * 0.8, 0, 0, 0.28));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Glow mesh: lamp orb, floodlight head, two ramp lamps. Second material.
    const gp: THREE.BufferGeometry[] = [];
    gp.push(part(new THREE.SphereGeometry(0.28, 10, 8), 0xffffff, CX - 6.7, GY + 3.4, TOP_Z + 5));
    gp.push(part(new THREE.BoxGeometry(1.2, 0.7, 0.1), 0xffffff, CX + 7.5, GY + 2.9, RAMP_Z + 2, -0.5, -0.6));
    gp.push(part(new THREE.SphereGeometry(0.18, 8, 6), 0xffffff, CX - 1.7, GY + 1.6, RAMP_Z - 2));
    gp.push(part(new THREE.SphereGeometry(0.18, 8, 6), 0xffffff, CX + 1.7, GY + 1.6, RAMP_Z - 2));
    const ggeo = mergeGeometries(gp, false);
    gp.forEach((g) => g.dispose());
    if (ggeo) {
      this.geos.push(ggeo);
      const glow = new THREE.Mesh(ggeo, this.glowMat);
      glow.castShadow = false; glow.matrixAutoUpdate = false; glow.updateMatrix();
      this.group.add(glow);
    }
    // Sign mesh: BOARD in five letter bars on a dark backing. Third material.
    const sp: THREE.BufferGeometry[] = [];
    sp.push(part(new THREE.BoxGeometry(3.8, 1.1, 0.14), 0x0a2a2a, 0, 0, 0));
    for (let i = 0; i < 5; i++) sp.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.1), 0x35e0ff, -1.5 + i * 0.75, 0, 0.09));
    sp.push(part(new THREE.BoxGeometry(3.8, 0.1, 0.1), 0x35e0ff, 0, 0.52, 0.09));
    sp.push(part(new THREE.BoxGeometry(3.8, 0.1, 0.1), 0x35e0ff, 0, -0.52, 0.09));
    const sgeo = mergeGeometries(sp, false);
    sp.forEach((g) => g.dispose());
    if (sgeo) {
      this.geos.push(sgeo);
      const sign = new THREE.Mesh(sgeo, this.signMat);
      sign.position.set(CX, GY + 3.6, CZ - 5);
      sign.rotation.y = Math.PI;
      sign.castShadow = false;
      this.group.add(sign);
    }
  }

  /** Moving board: one SharedInst batch, written only when position / yaw / visibility changed. */
  private syncBoard() {
    const vis = this.active;
    if (vis !== this.lastBoardVis) { this.lastBoardVis = vis; this.boardBatch.visible = vis; }
    const yaw = Math.sin(this.game.time * 1.1) * 0.12;
    if (this.bx === this.lastBx && this.bz === this.lastBz && Math.abs(yaw - this.lastYaw) < 0.0005) return;
    this.lastBx = this.bx; this.lastBz = this.bz; this.lastYaw = yaw;
    const y = groundY(this.bz) + 0.16, s = Math.sin(yaw), c = Math.cos(yaw);
    _q.setFromAxisAngle(_up, yaw);
    const parts: Array<[number, number, number, number, number, number]> = [
      [0, 0, 0, 0.42, 0.09, 1.8], [0, 0.07, -0.4, 0.46, 0.06, 0.55], [0, 0.07, 0.4, 0.46, 0.06, 0.55],
    ];
    for (let i = 0; i < 3; i++) {
      const d = parts[i];
      // Local (0, dy, dz) under yaw -> world offset (sin*dz, dy, cos*dz).
      _m.compose(_p.set(this.bx + s * d[2], y + d[1], this.bz + c * d[2]), _q, _s.set(d[3], d[4], d[5]));
      this.boardBatch.setMatrixAt(i, _m);
    }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle || (this.game as any).flying) return;
    if (!charge(this.game, PAY.petty, 'sandboard entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`); return; }
    this.active = true; this.runs++;
    this.left = RUN_S; this.catches = 0; this.misses = 0;
    this.phase = 'out'; this.bz = TOP_Z; this.bx = CX; this.caughtPass = true;
    this.ensureCar(); this.syncBoard();
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-sandboard-downhill', text: 'Catch the returning board 6 times' });
    this.game.hud.toast('DRIFT CATCH', `Catch the board coming back - ${PAY.job} dollars for ${NEED}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private catchBoard() {
    if (!this.active || this.phase !== 'back' || Math.abs(this.bz - RAMP_Z) > 7) { if (this.active) this.miss('Held too late - the drift passed'); return; }
    this.catches++; this.caughtPass = true;
    this.game.hud.toast(`CAUGHT ${this.catches}/${NEED}`, 'Nice - catch it again on the next drift');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.catches >= NEED) this.end(true, 'Six drifts caught');
  }

  private miss(why: string) {
    if (!this.active) return;
    this.misses++; this.left -= MISS_COST;
    this.game.hud.toast('MISSED DRIFT', `${why} - -${MISS_COST} s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45 }); } catch { /* optional */ }
    if (this.left <= 0) this.end(false, 'Out of time after a missed drift');
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9.5, GY + 0.9, CZ - 4), -Math.PI / 2, 0xff7a2e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }
  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.removeCar(); this.syncBoard();
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six drift catches' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-sandboard-downhill', text: 'Drift catch banked' });
      this.game.hud.toast('DRIFT CATCH BANKED', `${why} - +${PAY.job} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-sandboard-downhill', text: why });
      this.game.hud.toast('RUN OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) return;
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const g = this.game, p = g.player;
    if (!this.active) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#35e0ff'; this.blip.size = 9;
      if ((p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 900) g.frameBlips.push(this.blip);
      if (!g.dead && !p.vehicle && !(g as any).flying && (p.position.x - CX) ** 2 + (p.position.z - RAMP_Z) ** 2 < 49) {
        (g as any).interact?.offer({
          id: 'sunset-sandboard-start', x: CX, y: 1.2, z: RAMP_Z, r: 6, priority: 4,
          label: `Start the drift catch - ${PAY.petty} dollars, ${NEED} catches pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`DRIFT CATCH - ${NEED} catches pay ${PAY.job} dollars, wins ${this.wins}`);
      } else this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The run ran out of time'); return; }
    if (this.phase === 'out') {
      this.bz += 6.5 * d;
      this.bx = CX + Math.sin(this.bz * 0.35) * 0.8;
      if (this.bz >= END_Z) { this.bz = END_Z; this.phase = 'back'; this.caughtPass = false; }
    } else {
      this.bz -= 4.5 * d;
      this.bx = CX + Math.sin(this.bz * 0.3) * 1.3;
      if (!this.caughtPass && this.bz < RAMP_Z - 1) this.miss('The board drifted past the ramp');
      if (this.bz <= TOP_Z) { this.bz = TOP_Z; this.phase = 'out'; this.caughtPass = true; }
    }
    this.syncBoard();
    this.pulse += d * (this.phase === 'back' ? 7 : 2.5);
    const glow = this.phase === 'back' ? 1.6 + Math.sin(this.pulse) * 0.9 : 0.7 + Math.sin(this.pulse) * 0.25;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    this.blip.x = this.bx; this.blip.z = this.bz; this.blip.color = '#35e0ff'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    if (this.phase === 'back' && !p.vehicle && !g.dead && this.bz > RAMP_Z - 1 && this.bz < RAMP_Z + 7 && (p.position.x - CX) ** 2 + (p.position.z - RAMP_Z) ** 2 < 49) {
      (g as any).interact?.offer({
        id: 'sunset-sandboard-catch', x: CX, y: 1.2, z: RAMP_Z, r: 6, priority: 6, hold: HOLD_S,
        label: `Catch the drift - hold - ${this.catches}/${NEED}`,
        act: () => this.catchBoard(),
      });
    }
    const state = this.phase === 'back' ? (this.bz > RAMP_Z ? 'BOARD COMING BACK - hold to catch' : 'board past the ramp') : 'board sliding out';
    this.setHud(`DRIFT CATCH ${this.catches}/${NEED} - ${Math.ceil(this.left)}s - ${state}`);
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.end(false, 'Run ended');
    this.active = false;
    this.removeCar();
    this.boardBatch.dispose();
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const geo of this.geos) geo.dispose();
    this.geos.length = 0;
    this.glowMat.dispose(); this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sunsetSandboardDownhill;
  }
}
