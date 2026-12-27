/**
 * S1015 / S2736 - Harbour Wall Run: the quay wall is a wall of fire.
 * Start line (-369, 82), ground y 0. A gantrywide HARBOUR MILE arch, sodium
 * lamps and a real car staged at the line, a marshal ped, barrel chicanes on
 * the wall side only. A live run (90 s, player's own car) has 4 checkpoints
 * 40 m apart along +z. The wall is the weapon: hitting a checkpoint lights
 * a flare on the wall at that station and the NEXT checkpoint moves to the
 * lit side - wall side (-372.5) or open lane (-364), alternating - so the
 * player drives the lit wall, not a fixed line. Checkpoint check only while
 * a run is live. Each hit pays PAY.petty (+25% while wanted) and adds 25
 * heat; finishing pays PAY.score. No new lights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -369;
const START_Z = 82;
const PARK_X = CX, PARK_Z = START_Z + 11.5; // staged car on the pavement north of the z=82 street, parallel to it
const GY = 0;
const WALL_X = -378;
const WALL_SIDE_X = WALL_X + 5.5; // -372.5, hugging the lit wall
const OPEN_X = CX + 5; // -364, the open lane
const RUN_S = 90;
const MIN_SPEED = 18;
const SLOW_SPEED = 12;
const SLOW_LIMIT = 3;
const CHECK_R = 9;
const OPEN_H = 11;
const CLOSE_H = 19;
const NEAR = 340;
const STATIONS: number[] = [122, 162, 202, 242];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class HarbourWallRun implements System {
  static anchor = { x: CX, z: START_Z, r: 90 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private checkRing!: InstHandle;
  private checkHoop!: InstHandle;
  private flares: InstHandle[] = [];
  private flareOrbs: InstHandle[] = [];
  private bollards: InstBatch | null = null;
  private blip: Blip = { x: CX, z: START_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private side = 0; // 0 = open lane, 1 = wall side (the lit side after a hit)
  private slowT = 0;
  private slowWarned = false;
  private runs = 0;
  private wins = 0;
  private best = 0;
  private staged: Vehicle | null = null;
  private marshal: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).harbourWallRun = this;
    this.group.name = 'harbour-wall-run';
    this.group.visible = false;
    this.loadBest();
    this.build();
    game.gfx.scene.add(this.group);
    this.startRing = inst.add('ring', { x: PARK_X, y: GY + 0.1, z: PARK_Z, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
    this.checkRing = inst.add('ring', { x: OPEN_X, y: GY + 0.1, z: STATIONS[0], scale: CHECK_R, color: 0x3cdc5a, owner: this.group, visible: false });
    this.checkHoop = inst.add('hoopEmber', { x: OPEN_X, y: GY + 1, z: STATIONS[0], scale: 5, color: 0x3cdc5a, owner: this.group, visible: false });
    // One flare (beam + orb) per station on the wall face: lit on a hit, the
    // next checkpoint then moves to the lit side.
    for (const z of STATIONS) {
      this.flares.push(inst.add('beam', { x: WALL_X + 0.3, y: GY, z, color: 0xff6a1a, owner: this.group, visible: false }));
      this.flareOrbs.push(inst.add('orb', { x: WALL_X + 0.6, y: GY + 5.2, z, scale: 0.55, color: 0xffa03a, owner: this.group, visible: false }));
    }
    const batch = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 1.1, 0.45) });
    const m = new THREE.Matrix4();
    let placed = 0;
    for (let i = 0; i < 12; i++) {
      const z = 58 + i * 22;
      if (Math.abs(z - Math.round(z / 82) * 82) < 9.5) continue; // keep cones off the z = 82 / 164 streets
      m.makeTranslation(WALL_X + 1.2, GY, z); batch.setMatrixAt(placed++, m);
    }
    this.bollards = batch;
    this.spawnMarshal();
    this.ensureCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'harbour-wall', name: 'HARBOUR WALL', glyph: 'H', bg: '#14505e',
        rows: () => [
          { t: 'Harbour Wall Run', s: this.active ? `Checkpoint ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left, follow the lit wall` : `Start in a car at ${PARK_X}, ${PARK_Z}, ${OPEN_H}:00-${CLOSE_H}:00 - 4 checkpoints, finish pays ${PAY.score} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : 'Keep over 18 m/s at each lit checkpoint', act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, checkpoint: this.idx, timeLeft: Math.max(0, Math.ceil(this.left)), runs: this.runs, wins: this.wins, best: this.best, x: CX, z: START_Z };
  }

  stop() { if (this.active) this.end(false, 'Run called off'); }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private cpX(): number { return this.side === 1 ? WALL_SIDE_X : OPEN_X; }

  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-harbour-wall') ?? '{}').best) || 0; } catch { this.best = 0; } }
  private saveBest() { try { localStorage.setItem('havocbay-harbour-wall', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private spawnMarshal() {
    try {
      this.marshal = new CharacterModel(MODELS.man);
      this.marshal.applyLook(randomLook('worker', false, () => 0.3));
      this.marshal.object.position.set(CX + 8, GY, START_Z + 3);
      this.marshal.object.rotation.y = -Math.PI / 2; // face the wall / start line
      this.marshal.whenReady.then(() => this.marshal?.play('idle', 0)).catch(() => {});
      this.group.add(this.marshal.object);
    } catch { this.marshal = null; }
  }

  private ensureCar() {
    if (this.disposed || this.active || this.staged && !this.staged.destroyed) return;
    try {
      this.staged = this.game.spawnVehicle('sports', new THREE.Vector3(PARK_X, 0.9, PARK_Z), Math.PI / 2, 0xff8a2e);
      this.staged.input.handbrake = true;
    } catch { this.staged = null; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    // Quay wall: stepped concrete face + coping, segmented so it reads at speed.
    for (let z = 52; z <= 268; z += 18) {
      if (Math.abs(z + 9 - Math.round((z + 9) / 82) * 82) < 18) continue;
      add(coloured(new THREE.BoxGeometry(1.6, 1.5, 17.6), 0x6e7680), WALL_X, GY + 0.75, z + 9);
      add(coloured(new THREE.BoxGeometry(2.2, 0.35, 18), 0x9aa2ac), WALL_X, GY + 1.65, z + 9);
      add(coloured(new THREE.BoxGeometry(0.5, 1.1, 17.6), 0x2c3e50), WALL_X - 1.05, GY + 0.55, z + 9);
      add(coloured(new THREE.BoxGeometry(0.3, 2.4, 0.4), 0x3a3f46), WALL_X + 0.85, GY + 1.2, z + 9); // lamp-post foot strip
    }
    // Checkered start strip.
    for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++)
      add(coloured(new THREE.BoxGeometry(1.6, 0.06, 1.6), (i + j) % 2 ? 0xf2f2f2 : 0x16181c), CX - 6.4 + i * 1.8, GY + 0.05, START_Z - 1 + j * 1.8);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'harbour-wall'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // HARBOUR MILE arch, 20 m before the line (off the z=82 crossing so the
    // posts stay out of the lanes and off the wall), offset east of it.
    props.add(this.group, 'gantrywide', { x: CX + 3, z: START_Z - 20, rotY: 0, text: 'HARBOUR MILE', color: 0xff8a2e });
    // Sodium lamps down the wall side (no new lights: prop emissives only).
    for (let i = 0; i < 7; i++) {
      const z = 70 + i * 32;
      if (Math.abs(z - Math.round(z / 82) * 82) < 9.5) continue; // keep lamps off the z = 82 / 164 streets
      props.add(this.group, 'lamp', { x: WALL_X + 1.6, z, rotY: Math.PI / 2, color: 0xd8a63a });
    }
    // Neon on the wall face, facing the lane.
    props.add(this.group, 'neon', { x: WALL_X + 0.6, y: GY + 3.2, z: 132, rotY: Math.PI / 2, text: 'WALL OF FIRE', color: 0xff7a1a });
    // Barrel chicanes on the wall side only: squeeze the wall-side line.
    for (let i = 0; i < 4; i++) props.add(this.group, 'barrels', { x: WALL_X + 2.2, z: 102 + i * 40, rotY: 0.25 - i * 0.12, color: 0xff8a2e });
  }

  private startRun() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('HARBOUR WALL RUN', `Closed - back ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player;
    if (!p.vehicle) { this.game.hud.toast('HARBOUR WALL RUN', 'Get in a car first - take the staged car at the line'); return; }
    if (Math.hypot(p.position.x - PARK_X, p.position.z - PARK_Z) > 12) { this.game.hud.toast('HARBOUR WALL RUN', `Go to the staged car at ${PARK_X}, ${PARK_Z}`); return; }
    this.active = true; this.left = RUN_S; this.idx = 0; this.side = 0; this.slowT = 0; this.slowWarned = false;
    this.runs++;
    this.setFlares(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-wall-run', text: 'Follow the lit wall: 4 checkpoints over 18 m/s, do not drop below 12 m/s' });
    this.game.hud.toast('HARBOUR WALL RUN', `90 seconds - checkpoint 1 is in the open lane, hit it to light the wall`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private setFlares(on: boolean, upto = -1) {
    for (let i = 0; i < this.flares.length; i++) {
      if (upto >= 0 && i > upto) continue;
      const v = on;
      this.flares[i].setVisible(v);
      this.flareOrbs[i].setVisible(v);
    }
  }

  private checkpointHit() {
    // Light the flare on the wall at this station; the next checkpoint
    // moves to the lit side (wall / open, alternating).
    const station = this.idx;
    this.flares[station].setTRS(WALL_X + 0.3, GY, STATIONS[station], 1.3, 7.5, 1.3);
    this.flares[station].setVisible(true);
    this.flareOrbs[station].setTRS(WALL_X + 0.6, GY + 5.2, STATIONS[station], 0.55, 0.55, 0.55);
    this.flareOrbs[station].setVisible(true);
    const wanted = (this.game as any).wanted?.level > 0;
    let pay: number = PAY.petty;
    if (wanted) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'harbour wall checkpoint' });
    try { this.game.wanted?.addHeat(25); } catch { /* optional */ }
    this.idx++;
    this.side = 1 - this.side;
    this.slowWarned = false;
    const nextSide = this.idx < STATIONS.length ? (this.side === 1 ? 'wall side - follow the lit wall' : 'open lane') : 'finish line';
    this.game.hud.toast(`CHECKPOINT ${this.idx}/4`, `+${pay} dollars${wanted ? ' - wanted bonus' : ''} - wall lit, next: ${nextSide}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= STATIONS.length) this.end(true, `All 4 checkpoints with ${Math.ceil(this.left)}s to spare`);
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setFlares(false);
    this.checkRing.setVisible(false); this.checkHoop.setVisible(false);
    const g = this.game;
    if (won) {
      this.wins++;
      const elapsed = Math.round(RUN_S - this.left);
      if (!this.best || elapsed < this.best) { this.best = elapsed; this.saveBest(); }
      g.bus.emit('cash', { amount: PAY.score, reason: 'harbour wall run finish' });
      g.bus.emit('mission', { kind: 'pass', id: 'harbour-wall-run', text: 'Harbour Wall Run finished' });
      g.hud.toast('WALL RUN DONE!', `${why} - +${PAY.score} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'harbour-wall-run', text: why });
      g.hud.toast('RUN OVER', why);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - START_Z) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); this.startRing.setVisible(false); return; }
    if (this.marshal && camNear) this.marshal.update(dt);
    this.ensureCar();
    if (!this.active) {
      this.checkRing.setVisible(false); this.checkHoop.setVisible(false);
      this.startRing.set(PARK_X, GY + 0.1, PARK_Z, 4 + Math.sin(g.time * 3) * 0.4);
      this.startRing.setVisible(camNear);
      this.blip.x = PARK_X; this.blip.z = PARK_Z; this.blip.color = this.open() ? '#ffd23f' : '#8a8f96'; this.blip.size = 9;
      g.frameBlips.push(this.blip);
      const nearStart = Math.hypot(p.position.x - PARK_X, p.position.z - PARK_Z) < 12;
      if (this.open() && !g.dead && p.vehicle && nearStart) {
        (g as any).interact?.offer({
          id: 'harbour-wall-run', x: PARK_X, y: 1.2, z: PARK_Z, r: 12, priority: 4, vehicleOk: true,
          label: `Start a Harbour Wall Run - 4 lit checkpoints over 18 m/s, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(!this.open()
        ? `HARBOUR WALL RUN - closed, back ${OPEN_H}:00-${CLOSE_H}:00`
        : nearStart && !p.vehicle
          ? `HARBOUR WALL RUN - get in the staged car at the line (${PAY.score} dollars to finish)`
          : `HARBOUR WALL RUN - start line ${CX}, ${START_Z} - ${this.runs ? `${this.wins}/${this.runs} finished${this.best ? `, best ${this.best}s` : ''}` : 'first run free'}`);
      return;
    }
    // ---- live run: stay in the car, keep the pace, follow the lit wall ----
    this.startRing.setVisible(false);
    const v = p.vehicle;
    if (!v || g.dead) { this.end(false, 'You left the car'); return; }
    const speed = Math.abs(v.speed || 0);
    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on checkpoint ${this.idx + 1} of 4`); return; }
    if (speed < SLOW_SPEED) {
      this.slowT += dt;
      if (this.slowT >= SLOW_LIMIT) { this.end(false, `Slowed below ${SLOW_SPEED} m/s - the wall crew waves you off`); return; }
    } else this.slowT = 0;
    const cx = this.cpX(), cz = STATIONS[this.idx];
    this.blip.x = cx; this.blip.z = cz; this.blip.color = speed >= MIN_SPEED ? '#ff8a2e' : '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    const pulse = 1 + Math.sin(g.time * 5) * 0.06;
    this.checkRing.set(cx, GY + 0.1, cz, CHECK_R * pulse);
    this.checkRing.setVisible(true);
    this.checkHoop.set(cx, GY + 1, cz, 5 * pulse);
    this.checkHoop.setVisible(true);
    const d = Math.hypot(p.position.x - cx, p.position.z - cz);
    if (d < CHECK_R) {
      if (speed >= MIN_SPEED) this.checkpointHit();
      else if (!this.slowWarned) {
        this.slowWarned = true;
        this.game.hud.toast('TOO SLOW', `Checkpoint needs ${MIN_SPEED} m/s - you are at ${Math.round(speed)} m/s`);
      }
    } else if (d > CHECK_R + 4) this.slowWarned = false;
    if (!this.active) return; // checkpointHit may have finished the run
    this.setHud(`WALL RUN ${this.idx + 1}/4 - ${Math.ceil(this.left)}s - ${Math.round(d)}m - ${Math.round(speed)} m/s - ${this.side === 1 ? 'WALL SIDE' : 'OPEN LANE'}${speed < MIN_SPEED ? ' - SPEED UP!' : ''}${this.slowT > 0 ? ` - SLOW ${Math.ceil(SLOW_LIMIT - this.slowT)}s` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.startRing.remove(); } catch { /* already gone */ }
    try { this.checkRing.remove(); } catch { /* already gone */ }
    try { this.checkHoop.remove(); } catch { /* already gone */ }
    for (const f of this.flares) try { f.remove(); } catch { /* already gone */ }
    for (const f of this.flareOrbs) try { f.remove(); } catch { /* already gone */ }
    try { this.bollards?.dispose(); } catch { /* already gone */ }
    if (this.staged && !this.staged.destroyed && this.game.player?.vehicle !== this.staged) {
      try { this.game.removeVehicle(this.staged); } catch { /* already gone */ }
    }
    this.staged = null;
    if (this.marshal) { this.group.remove(this.marshal.object); this.marshal = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).harbourWallRun;
  }
}
