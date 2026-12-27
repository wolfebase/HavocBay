/**
 * S313 - The Havoc Bay Street-Racing League. A sanctioned sprint league on
 * the x = 164 avenue (z -164 to 164): start gantry, finish arch, tyre-wall
 * barriers, pit cabin on the pavement at (174.8, -21) and a countdown board. Press E at the pit
 * cabin (18:00-23:00, 20 dollars, in a car) for a 3-sprint league against
 * 3 AI rivals on the existing traffic-driver path. Hit all 6 cones in order
 * each sprint; a missed cone or a hard wall hit costs 10 dollars. League
 * position pays 300-600 (1st, scaled by best sprint) / 120 / 60, plus a
 * 50-dollar clean-sprint bonus per sprint under 30 s with no penalties.
 * Best total persisted in localStorage havocbay-streetleague.
 * Perf: kit one merged mesh, cones + crowd one InstancedMesh each, one beam.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const X = 164, START_Z = -164, FINISH_Z = 164, PIT_Z = -21;
const OPEN = 18, CLOSE = 23, ENTRY = 20, PENALTY = 10, CLEAN_BONUS = 50;
const SPRINTS = 3, MAX_DIST = 600, KEY = 'havocbay-streetleague';
const CONES = [
  { x: X - 5.2, z: -120 }, { x: X + 5.2, z: -80 }, { x: X - 5.2, z: -40 },
  { x: X + 5.2, z: 0 }, { x: X - 5.2, z: 40 }, { x: X + 5.2, z: 80 },
];
const RIVALS = [
  { kind: 'sports', cruise: 22, color: 0xd8121f },
  { kind: 'muscle', cruise: 20, color: 0x2e86ff },
  { kind: 'sedan-sports', cruise: 19, color: 0xffc62e },
];
const POINTS = [4, 3, 2, 1];

interface Rival { v: any; next: number; done: boolean; base: number; points: number; finishAt: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  part(parts, new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}

export class StreetLeague implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private cones!: THREE.InstancedMesh;
  private crowd!: THREE.InstancedMesh;
  private beam!: THREE.Group;
  private beamMat!: THREE.MeshBasicMaterial;
  private hint: HTMLDivElement;
  private hudEl: HTMLDivElement;
  private phase: 'idle' | 'countdown' | 'racing' = 'idle';
  private sprint = 0;
  private next = 0;
  private hit = new Array<boolean>(CONES.length).fill(false);
  private sprintTime = 0;
  private countT = 0;
  private lastCount = 4;
  private rivals: Rival[] = [];
  private playerPoints = 0;
  private penalties = 0;
  private cleanBonus = 0;
  private bestSprint = Infinity;
  private wallCool = -1;
  private bestPoints = 0;
  private bestSprintSaved = 0;
  private dummy = new THREE.Object3D();
  private crowdBase = new Float32Array(24 * 3);
  private crowdPhase = new Float32Array(24);
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).streetLeague = this;
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { points?: number; sprint?: number };
      if (typeof s.points === 'number') this.bestPoints = s.points;
      if (typeof s.sprint === 'number') this.bestSprintSaved = s.sprint;
    } catch { /* storage unavailable */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hudEl = document.createElement('div');
    this.hudEl.style.cssText = 'position:fixed;left:50%;top:120px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hudEl);
    this.buildKit();
    this.buildCones();
    this.buildCrowd();
    this.buildBeam();
    game.gfx.scene.add(this.group, this.cones, this.crowd, this.beam);
    game.bus.on('playerDied', () => this.abort());
    game.bus.on('playerExitVehicle', () => this.abort());
    game.bus.on('vehicleDestroyed', (e: any) => { if (game.player.vehicle === e.vehicle) this.abort(); });
    game.bus.on('impact', (e: any) => {
      if (this.phase !== 'racing' || e.vehicle !== game.player.vehicle || !e.vehicle.spec?.mass) return;
      if (e.force / e.vehicle.spec.mass >= 120 && game.time > this.wallCool) {
        this.wallCool = game.time + 2;
        this.penalties++;
        game.bus.emit('cash', { amount: -PENALTY, reason: 'Street League wall hit' });
        game.hud?.toast('WALL HIT -10', 'Slow down and line up the cones', 2);
        game.shake = Math.max(game.shake, 0.02);
      }
    });
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, position: this.phase === 'racing' ? this.position() : 0,
      sprints: this.sprint, sprint: this.sprint + 1, cones: this.hit.filter(Boolean).length,
      points: this.playerPoints, bestPoints: this.bestPoints, bestSprint: this.bestSprintSaved || 0,
      phase: this.phase, rivals: this.rivals.length,
    };
  }

  private persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ points: this.bestPoints, sprint: this.bestSprintSaved })); } catch { /* unavailable */ }
  }

  private buildKit() {
    // one mesh per city block (82 m): as one 329 m mesh it was drawn from everywhere and could not step aside for the camera
    const blocks: THREE.BufferGeometry[][] = [[], [], [], []];
    const at = (z: number) => blocks[Math.min(3, Math.max(0, Math.floor((z + 164) / 82)))];
    const arch = (z: number, hex: number) => {
      const parts = at(z);
      box(parts, 1.2, 7, 1.2, X - 10.6, 3.5, z, hex);
      box(parts, 1.2, 7, 1.2, X + 10.6, 3.5, z, hex);
      box(parts, 22.4, 1.4, 1.4, X, 7.3, z, hex);
      box(parts, 12, 2.2, 0.4, X, 6.1, z + (z < 0 ? 0.9 : -0.9), 0x111111);
      box(parts, 1.1, 1.1, 1.1, X - 10.6, 6.2, z, 0xffe95a);
      box(parts, 1.1, 1.1, 1.1, X + 10.6, 6.2, z, 0xffe95a);
    };
    arch(START_Z + 12, 0xff5533); arch(FINISH_Z - 12, 0xffd23f); // legs on the pavement, clear of the cross streets
    for (let z = -158; z <= 158; z += 8) {
      if (Math.abs(z - Math.round(z / 82) * 82) < 13) continue; // no barrier across a side street
      box(at(z), 0.9, 0.55, 3.4, X - 9.4, 0.28, z, z % 16 === 0 ? 0xff3333 : 0xf0ede6);
      if (Math.abs(z - PIT_Z) > 5) box(at(z), 0.9, 0.55, 3.4, X + 9.4, 0.28, z, z % 16 === 0 ? 0xff3333 : 0xf0ede6);
    }
    const pit = at(PIT_Z); // turned to the avenue, on its pavement
    box(pit, 2, 2.6, 3.6, X + 10.8, 1.3, PIT_Z, 0x3a6ea5);
    box(pit, 2.5, 0.25, 4.2, X + 10.8, 2.7, PIT_Z, 0x223044);
    box(pit, 0.12, 1, 1.8, X + 9.8, 1.45, PIT_Z, 0x141414);
    box(pit, 0.12, 0.45, 3, X + 9.78, 2.25, PIT_Z, 0xffd23f);
    const board = at(-144);
    box(board, 0.9, 4.6, 0.9, X + 10.4, 2.3, -144, 0x8a8d94);
    box(board, 4.6, 2.2, 0.3, X + 10.4, 4.6, -144, 0x111111);
    box(board, 3.8, 0.5, 0.2, X + 10.4, 4.9, -143.8, 0xff5533);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.group.name = 'street-league';
    for (let i = 0; i < 4; i++) {
      const mesh = new THREE.Mesh(mergeGeometries(blocks[i], false)!, mat);
      mesh.name = `street-league-${i}`; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  private buildCones() {
    const geo = new THREE.ConeGeometry(0.45, 0.9, 10);
    geo.translate(0, 0.45, 0);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xff6a1f }), CONES.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.visible = false; // course cones sit in driving lanes: only while a sprint runs
    this.cones = mesh;
    this.refreshCones();
  }

  private refreshCones() {
    for (let i = 0; i < CONES.length; i++) {
      this.dummy.position.set(CONES[i].x, 0, CONES[i].z);
      this.dummy.rotation.set(0, 0, 0);
      const s = this.phase === 'racing' && i < this.next ? 0.55 : 1;
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.cones.setMatrixAt(i, this.dummy.matrix);
      this.cones.setColorAt(i, new THREE.Color(this.hit[i] || (this.phase === 'racing' && i < this.next) ? 0x555555 : 0xff6a1f));
    }
    this.cones.instanceMatrix.needsUpdate = true;
    if (this.cones.instanceColor) this.cones.instanceColor.needsUpdate = true;
  }

  private buildCrowd() {
    const geo = new THREE.CapsuleGeometry(0.3, 0.9, 3, 8);
    geo.translate(0, 0.95, 0);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ vertexColors: false }), 24);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const cols = [0xff5533, 0x2ee6ff, 0xffd23f, 0x3aff7a, 0xff4fd8, 0xffffff];
    for (let i = 0; i < 24; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = i < 12 ? START_Z + 14 + (i % 6) * 2.2 : FINISH_Z - 14 - ((i - 12) % 6) * 2.2;
      this.crowdBase[i * 3] = X + side * 12.5; this.crowdBase[i * 3 + 1] = 0; this.crowdBase[i * 3 + 2] = z;
      this.crowdPhase[i] = i * 1.37;
      mesh.setColorAt(i, new THREE.Color(cols[i % cols.length]));
    }
    this.crowd = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, act: (i) => (i % 3 ? 'cheer' : 'clap') });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  private buildBeam() {
    this.beamMat = new THREE.MeshBasicMaterial({ color: 0xffe95a, transparent: true, opacity: 0.16, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.9, 30, 14, 1, true), this.beamMat);
    cyl.position.y = 15;
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.9, 3, 24), new THREE.MeshBasicMaterial({ color: 0xffe95a, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.15;
    this.beam = new THREE.Group(); this.beam.add(cyl, ring); this.beam.visible = false;
  }

  private targetFor(idx: number) { return idx < CONES.length ? CONES[idx] : { x: X, z: FINISH_Z }; }

  private startLeague() {
    const g = this.game;
    if (!g.player.vehicle || g.dead || g.autopilot.active) return;
    const tod = g.gfx.timeOfDay;
    if (tod < OPEN || tod >= CLOSE) { g.hud?.toast('LEAGUE CLOSED', 'Street League runs 18:00-23:00', 2); return; }
    g.bus.emit('cash', { amount: -ENTRY, reason: 'Street League entry' });
    this.phase = 'idle'; // resetRivals sets countdown
    this.sprint = 0; this.playerPoints = 0; this.cleanBonus = 0; this.bestSprint = Infinity;
    g.hud?.toast('STREET LEAGUE', '3 sprints - cones in order - good luck', 3);
    this.resetSprint(true);
  }

  private resetSprint(countdown: boolean) {
    const g = this.game;
    for (const r of this.rivals) { try { g.traffic.release(r.v); } catch { /* gone */ } if (g.vehicles.includes(r.v)) g.removeVehicle(r.v); }
    this.rivals = [];
    this.next = 0; this.hit.fill(false); this.sprintTime = 0; this.penalties = 0; this.wallCool = -1;
    RIVALS.forEach((r, i) => {
      const back = 10 + i * 7;
      const v = g.spawnVehicle(r.kind, new THREE.Vector3(X + (i % 2 === 0 ? 3 : -3), 0.9, START_Z - back), 0, r.color);
      v.input.handbrake = true;
      this.rivals.push({ v, next: 0, done: false, base: r.cruise, points: 0, finishAt: 0 });
    });
    this.refreshCones();
    this.beam.position.set(CONES[0].x, 0, CONES[0].z);
    this.beam.visible = true;
    this.phase = 'countdown';
    this.countT = countdown ? 3.6 : 2.6; this.lastCount = 4;
    g.frameBlips.push({ x: X, z: START_Z, color: '#ffd23f', size: 12 });
  }

  private launch() {
    this.phase = 'racing';
    for (const r of this.rivals) {
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.adopt(r.v, 0.9);
      d.cruise = r.base; d.lane = 2.2;
      const t = this.targetFor(r.next);
      d.goal = new THREE.Vector3(t.x, 0, t.z);
    }
  }

  private progress(idx: number, x: number, z: number): number {
    const t = this.targetFor(idx);
    return idx * 1000 - Math.hypot(t.x - x, t.z - z);
  }

  private position(): number {
    const pv = this.game.player.vehicle;
    if (!pv) return 4;
    let ahead = 0;
    for (const r of this.rivals) {
      if (r.done) { ahead++; continue; }
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      if (this.progress(r.next, r.v.position.x, r.v.position.z) > this.progress(this.next, pv.position.x, pv.position.z)) ahead++;
    }
    return ahead + 1;
  }

  private updateRivals(dt: number) {
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const t = this.targetFor(r.next);
      if (Math.hypot(t.x - r.v.position.x, t.z - r.v.position.z) < 6) {
        if (r.next >= CONES.length) { r.done = true; r.finishAt = this.sprintTime; }
        else {
          r.next++;
          const d = this.game.traffic.drivers.get(r.v);
          const nt = this.targetFor(r.next);
          if (d) d.goal = new THREE.Vector3(nt.x, 0, nt.z);
        }
      }
    }
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) return;
    const pp = this.progress(this.next, pv.position.x, pv.position.z);
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.drivers.get(r.v); if (!d) continue;
      const gap = pp - this.progress(r.next, r.v.position.x, r.v.position.z);
      const target = Math.abs(gap) < 12 ? r.base : r.base * (1 + Math.max(-0.12, Math.min(0.2, gap * 0.003)));
      d.cruise += (target - d.cruise) * Math.min(1, dt * 2);
    }
  }

  private finishSprint() {
    const g = this.game;
    const pos = this.position();
    this.playerPoints += POINTS[pos - 1];
    const doneRivals = this.rivals.filter((r) => r.done).sort((a, b) => a.finishAt - b.finishAt);
    doneRivals.forEach((r, i) => { r.points += POINTS[i + 1]; });
    if (this.sprintTime < this.bestSprint) this.bestSprint = this.sprintTime;
    const clean = this.sprintTime < 30 && this.penalties === 0;
    if (clean) { this.cleanBonus += CLEAN_BONUS; g.bus.emit('cash', { amount: CLEAN_BONUS, reason: 'Clean sprint bonus' }); }
    g.hud?.toast(`SPRINT ${this.sprint + 1} - ${pos === 1 ? '1st' : pos === 2 ? '2nd' : pos === 3 ? '3rd' : '4th'}`, `${this.sprintTime.toFixed(1)}s${clean ? ` - CLEAN +$${CLEAN_BONUS}` : ''} - league points ${this.playerPoints}`, 3);
    g.bus.emit('mission', { kind: 'checkpoint', id: 'street-league', text: `Sprint ${this.sprint + 1} finished ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'}` });
    this.sprint++;
    if (this.sprint >= SPRINTS) this.finishLeague();
    else this.resetSprint(false);
  }

  private finishLeague() {
    const g = this.game;
    const ahead = this.rivals.filter((r) => r.points > this.playerPoints).length;
    const pos = ahead + 1;
    let pay = 0;
    if (pos === 1) pay = Math.round(300 + 300 * Math.max(0, Math.min(1, 1 - (this.bestSprint === Infinity ? 45 : this.bestSprint) / 45)));
    else if (pos === 2) pay = 120;
    else if (pos === 3) pay = 60;
    pay += this.cleanBonus;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Street League prize' });
    if (this.playerPoints > this.bestPoints) this.bestPoints = this.playerPoints;
    if (Number.isFinite(this.bestSprint) && (!this.bestSprintSaved || this.bestSprint < this.bestSprintSaved)) this.bestSprintSaved = this.bestSprint;
    this.persist();
    g.hud?.toast(pos === 1 ? `LEAGUE CHAMPION +$${pay}` : `LEAGUE ${pos}${pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} +$${pay}`, `${this.playerPoints} points - best sprint ${Number.isFinite(this.bestSprint) ? this.bestSprint.toFixed(1) + 's' : '-' }`, 4);
    g.bus.emit('mission', { kind: 'pass', id: 'street-league', text: `League finished ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} in ${this.playerPoints} points` });
    this.cleanup();
  }

  private abort() {
    if (this.phase === 'idle') return;
    this.game.hud?.toast('LEAGUE CANCELLED', '', 2);
    this.cleanup();
  }

  private cleanup() {
    for (const r of this.rivals) { try { this.game.traffic.release(r.v); } catch { /* gone */ } if (this.game.vehicles.includes(r.v)) this.game.removeVehicle(r.v); }
    this.rivals = []; this.phase = 'idle'; this.beam.visible = false;
    this.hudEl.style.opacity = '0'; this.hint.style.opacity = '0';
    this.refreshCones();
  }

  update(dt: number) {
    const g = this.game;
    this.cones.visible = this.phase !== 'idle';
    const px = g.player.position.x, pz = g.player.position.z;
    const nearPit = Math.hypot(px - X, pz - PIT_Z) < 14;
    if (this.phase === 'idle') {
      const tod = g.gfx.timeOfDay;
      const open = tod >= OPEN && tod < CLOSE;
      this.hint.style.opacity = nearPit && g.player.vehicle && open && !g.dead && !g.autopilot.active ? '1' : '0';
      if (nearPit && open && g.player.vehicle && !g.dead && !g.autopilot.active) (this.game as any).interact?.line?.('Start the Street League');
      if (nearPit && open && g.player.vehicle && g.input.pressed('KeyE') && !g.dead && !g.autopilot.active) this.startLeague();
      else       if (nearPit && !open && g.input.pressed('KeyE')) g.hud?.toast('LEAGUE CLOSED', 'Street League runs 18:00-23:00', 2);
      this.animateCrowd(dt);
      return;
    }
    if (g.input.pressed('KeyX')) { this.abort(); return; }
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed || g.dead) { this.abort(); return; }
    if (this.phase === 'countdown') {
      this.countT -= dt;
      const n = Math.ceil(this.countT);
      if (n !== this.lastCount && n >= 0) { this.lastCount = n; if (n > 0) g.shake = Math.max(g.shake, 0.008); }
      this.hudEl.style.opacity = '1';
      this.hudEl.textContent = this.countT > 0 ? `SPRINT ${this.sprint + 1} - ${n}` : 'GO!';
      if (this.countT <= -0.5) this.launch();
      this.animateCrowd(dt);
      return;
    }
    this.sprintTime += dt;
    this.updateRivals(dt);
    if (this.next < CONES.length) {
      const c = CONES[this.next];
      if (!this.hit[this.next] && Math.hypot(c.x - pv.position.x, c.z - pv.position.z) < 4.5) {
        this.hit[this.next] = true; this.next++;
        g.bus.emit('mission', { kind: 'checkpoint', id: 'street-league', text: `Cone ${this.next}/${CONES.length}` });
        if (this.next < CONES.length) this.beam.position.set(CONES[this.next].x, 0, CONES[this.next].z);
        this.refreshCones();
      } else if (!this.hit[this.next] && pv.position.z > c.z + 8) {
        this.hit[this.next] = true; this.penalties++;
        g.bus.emit('cash', { amount: -PENALTY, reason: 'Street League cone cut' });
        g.hud?.toast('CONE CUT -10', 'Hit cones in order next time', 2);
        this.next++;
        if (this.next < CONES.length) this.beam.position.set(CONES[this.next].x, 0, CONES[this.next].z);
        this.refreshCones();
      }
    }
    if (pv.position.z >= FINISH_Z) { this.finishSprint(); return; }
    this.beamMat.opacity = 0.13 + Math.sin(g.time * 5) * 0.05;
    if (Math.hypot(px - X, pz - 0) < 300) g.frameBlips.push({ x: this.targetFor(this.next).x, z: this.targetFor(this.next).z, color: '#ffe95a', size: 10 });
    const pos = this.position();
    this.hudEl.style.opacity = '1';
    this.hudEl.textContent = `SPRINT ${this.sprint + 1}/3 - ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'}/4 - cone ${Math.min(this.next + 1, CONES.length)}/${CONES.length} - ${this.sprintTime.toFixed(1)}s - ${Math.max(0, Math.round(FINISH_Z - pv.position.z))} m - X abort`;
    this.animateCrowd(dt);
  }

  private animateCrowd(dt: number) {
    if (Math.hypot(this.game.player.position.x - X, this.game.player.position.z) > MAX_DIST) return;
    for (let i = 0; i < 24; i++) {
      this.dummy.position.set(this.crowdBase[i * 3], Math.abs(Math.sin(this.game.time * 3 + this.crowdPhase[i])) * 0.18, this.crowdBase[i * 3 + 2]);
      this.dummy.rotation.set(0, i % 2 === 0 ? Math.PI / 2 : -Math.PI / 2, 0); this.dummy.scale.set(1, 1, 1); // they look at the road
      this.dummy.updateMatrix();
      this.crowd.setMatrixAt(i, this.dummy.matrix);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
    void dt;
  }
}
