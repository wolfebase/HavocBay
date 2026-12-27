/**
 * S938 - Street Racer Ghost Race: beat the ghost on the grid.
 * Night (19:00-24:00) at the yard grid (260, 260): drive your own car and
 * race a ghost car through 5 blipped checkpoints in 4 minutes. Hitting a
 * checkpoint before the ghost pays PAY.petty; finishing first pays PAY.score.
 * The ghost makes a mistake (20% per checkpoint, stalls 6 s, banks you a bonus
 * PAY.petty) and a checkpoint the ghost reaches first costs you 10 s.
 * The ghost learns your line: beating it copies your last lap into its next
 * run and makes it 2 s faster; a lap that retraces the learned line costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const AX = 260, AZ = 260; // yard corner, 14 m east / south of the x=246 and z=246 roads
const RUN_S = 240;
const CP_R = 13;
const OFFER_R = 10;
const OPEN_H = 19, CLOSE_H = 24;
const NEAR = 340;
const GHOST_R = 14;

interface Cp { x: number; z: number; name: string }
const CPS: Cp[] = [
  { x: 246, z: 172, name: 'NORTH GATE' },
  { x: 322, z: 172, name: 'EAST TURN' },
  { x: 322, z: 318, name: 'SOUTH BEND' },
  { x: 170, z: 318, name: 'WEST SWEEP' },
  { x: 170, z: 172, name: 'FINAL FLAT' },
];

export class StreetRacerGhostRace implements System {
  static anchor = { x: AX, z: AZ, r: 80 };
  private group = new THREE.Group();
  private cpGroup = new THREE.Group(); // checkpoint posts/pads: on-road, shown only while a race runs
  private ring!: InstHandle;
  private hoop!: InstHandle;
  private beam!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: AX, z: AZ, color: '#ff2e88', size: 9 };
  private active = false;
  private cp = 0;
  private timeLeft = 0;
  private wins = 0;
  private cooldownUntil = 0;
  private ghost: Vehicle | null = null;
  private ghostCp = 0;
  private ghostDone = false;
  private ghostElapsed = 0;
  private ghostPassed: boolean[] = CPS.map(() => false);
  private ghostMistakeT = 0;
  private ghostMistaked: boolean[] = CPS.map(() => false);
  private ahead = 0;
  private behind = 0;
  private fwd = new THREE.Vector3();
  private disposed = false;
  // Learned line: one polyline per checkpoint segment (start -> CP0, CP0 -> CP1, ...).
  private learned: { x: number; z: number }[][] | null = null;
  private ghostBoost = 0; // seconds faster per beat, cumulative
  private ghostWp = 0; // waypoint index in the learned segment the ghost is following
  private rec: { x: number; z: number }[][] = CPS.map(() => []);
  private recT = 0;
  private lastRecX = 0; private lastRecZ = 0;
  private lineDots: InstBatch | null = null;
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).streetRacerGhostRace = this;
    this.group.name = 'street-racer-ghost-race';
    this.game.gfx.scene.add(this.group);
    this.cpGroup.name = 'street-racer-checkpoints';
    this.cpGroup.visible = false;
    this.group.add(this.cpGroup);
    this.build();
    this.ring = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 3, color: 0xff2e88, owner: this.group, visible: false });
    this.hoop = inst.add('hoop', { x: AX, y: 1.2, z: AZ, scale: 5, color: 0xff2e88, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: AX, y: 0, z: AZ, sx: 1.4, sy: 26, sz: 1.4, color: 0xff2e88, owner: this.group, visible: false });
    this.lineDots = inst.batch('orb', 60, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0x22e6ff });
    this.lineDots.visible = false;
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghostrace', name: 'GHOST RACE', glyph: 'G', bg: '#8e1f4d',
        rows: () => [
          { t: 'Street Grid', s: this.active ? `Checkpoint ${this.cp + 1}/5 - ${Math.ceil(this.timeLeft)} s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - finish ${PAY.score} dollars` },
          { t: 'Start ghost race', s: this.active ? 'Race live' : `Drive to ${AX}, ${AZ} in a car`, act: () => this.start() },
        ],
      });
    } catch { /* phone not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'busted'); });
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const cpParts: THREE.BufferGeometry[] = [];
    const addTo = (list: THREE.BufferGeometry[]) => (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geo.translate(x, y, z);
      list.push(geo);
    };
    const add = addTo(parts);
    const addCp = addTo(cpParts);
    add(0.5, 5, 0.5, AX - 4.5, 2.5, AZ, 0x8a929a);
    add(0.5, 5, 0.5, AX + 4.5, 2.5, AZ, 0x8a929a);
    add(9.5, 1, 0.5, AX, 4.6, AZ, 0x2b343d);
    add(9.5, 0.35, 0.55, AX, 4.1, AZ, 0xff2e88);
    add(9.5, 0.35, 0.55, AX, 5.1, AZ, 0xff2e88);
    for (const c of CPS) {
      addCp(0.6, 1.6, 0.6, c.x - 4.5, 0.8, c.z, 0xff2e88);
      addCp(0.6, 1.6, 0.6, c.x + 4.5, 0.8, c.z, 0xff2e88);
      addCp(9, 0.25, 4, c.x, 0.12, c.z, 0x3a2d1c);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const cpMerged = mergeGeometries(cpParts, false);
    cpParts.forEach((g) => g.dispose());
    if (cpMerged) {
      const mesh = new THREE.Mesh(cpMerged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.cpGroup.add(mesh);
    }
  }

  private dist2(ax: number, az: number, bx: number, bz: number): number {
    const dx = ax - bx, dz = az - bz;
    return dx * dx + dz * dz;
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, pos: THREE.Vector3 | undefined): void {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: pos }); } catch { /* audio optional */ }
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.time < this.cooldownUntil || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (this.dist2(v.position.x, v.position.z, AX, AZ) > OFFER_R * OFFER_R) return;
    this.active = true; this.cp = 0; this.timeLeft = RUN_S;
    this.ghostCp = 0; this.ghostDone = false; this.ghostElapsed = 0; this.ghostWp = 0;
    this.ghostMistakeT = 0; this.ahead = 0; this.behind = 0;
    for (const s of this.rec) s.length = 0;
    this.recT = 0; this.lastRecX = v.position.x; this.lastRecZ = v.position.z;
    if (this.learned) this.lineDots!.visible = true;
    this.ghostPassed = CPS.map(() => false);
    this.ghostMistaked = CPS.map(() => false);
    this.spawnGhost();
    try { (this.game as any).music?.setMood?.('drive'); } catch { /* music optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'street-racer-ghost-race', text: `Beat the ghost through 5 checkpoints in ${RUN_S / 60} minutes` });
    this.game.hud.toast('GHOST RACE START', `5 checkpoints - ahead pays ${PAY.petty} dollars, finish first ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }

  private recordLine(v: Vehicle, dt: number): void {
    this.recT += dt;
    if (this.recT < 0.12) return;
    this.recT = 0;
    if (this.dist2(v.position.x, v.position.z, this.lastRecX, this.lastRecZ) < 16) return;
    this.lastRecX = v.position.x; this.lastRecZ = v.position.z;
    const seg = this.rec[this.cp];
    if (seg.length < 24) seg.push({ x: v.position.x, z: v.position.z });
  }
  private lineMatch(segIdx: number): boolean {
    const learned = this.learned?.[segIdx]; const run = this.rec[segIdx];
    if (!learned || learned.length < 3 || !run || run.length < 3) return false;
    let hit = 0;
    for (const p of run) {
      for (const q of learned) if (this.dist2(p.x, p.z, q.x, q.z) < 49) { hit++; break; }
    }
    return hit / run.length >= 0.6;
  }
  private learnLine(): void {
    const next: { x: number; z: number }[][] = [];
    let any = false;
    for (let i = 0; i < CPS.length; i++) {
      const pts = this.rec[i].map((p) => ({ x: p.x, z: p.z }));
      if (pts.length >= 3) { any = true; pts.push({ x: CPS[i].x, z: CPS[i].z }); }
      next.push(pts);
    }
    if (any) { this.learned = next; this.rebuildDots(); }
  }
  private rebuildDots(): void {
    if (!this.lineDots || !this.learned) return;
    let n = 0;
    for (const seg of this.learned) for (const p of seg) {
      if (n >= 60) break;
      this._m.makeTranslation(p.x, 0.5, p.z);
      this.lineDots.setMatrixAt(n, this._m); n++;
    }
    this.lineDots.count = n;
    this.lineDots.visible = n > 0;
  }

  private spawnGhost(): void {
    let car: Vehicle | null = null;
    try { car = this.game.spawnVehicle('sports', new THREE.Vector3(AX + 9, 0.9, AZ), Math.PI / 2, 0xff2e88); }
    catch { try { car = this.game.spawnVehicle('sedan', new THREE.Vector3(AX + 9, 0.9, AZ), Math.PI / 2, 0xff2e88); } catch { car = null; } }
    if (!car) return;
    car.driver = 'ai';
    this.ghost = car;
  }

  private clearGhost(): void {
    const c = this.ghost;
    this.ghost = null;
    if (!c || c.destroyed || this.game.player.vehicle === c) return;
    try { this.game.removeVehicle(c); } catch { /* already gone */ }
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    const elapsed = RUN_S - Math.max(0, this.timeLeft);
    this.clearGhost();
    this.cpGroup.visible = false;
    this.ring.setVisible(false); this.hoop.setVisible(false); this.beam.setVisible(false);
    this.cooldownUntil = this.game.time + 20;
    if (ok) {
      const beat = !this.ghostDone || elapsed < this.ghostElapsed;
      const pay = beat ? PAY.score : PAY.job;
      if (beat) {
        this.wins++;
        this.ghostBoost += 2;
        this.learnLine();
        this.game.hud.toast('GHOST LEARNED YOUR LINE', `Ghost copies your lap and is 2 s faster now - change your line next time`);
      }
      this.game.bus.emit('cash', { amount: pay, reason: 'street racer ghost race finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'street-racer-ghost-race', text: beat ? `Beat the ghost - +${pay} dollars` : `Ghost was first - +${pay} dollars` });
      this.game.hud.toast(beat ? 'GHOST BEATEN!' : 'GHOST RACE DONE', beat ? `+${pay} dollars - ahead ${this.ahead}, behind ${this.behind} - wins ${this.wins}` : `+${pay} dollars - ghost first, ${this.ahead} ahead, ${this.behind} behind`);
      try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position);
    } else if (why === 'timeout') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'street-racer-ghost-race' });
      this.game.hud.toast('GHOST RACE', 'Out of time - the ghost takes the grid');
    } else if (why === 'left') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'street-racer-ghost-race' });
      this.game.hud.toast('GHOST RACE', 'Race aborted - you left your car');
    }
    this.setHud('');
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = this.dist2(cam.x, cam.z, AX, AZ) < NEAR * NEAR;
    this.group.visible = nearCam || this.active;
    this.cpGroup.visible = this.active;
    if (!nearCam && !this.active) { this.setHud(''); this.ring.setVisible(false); this.hoop.setVisible(false); this.beam.setVisible(false); return; }

    const v = this.game.player.vehicle;
    const interact = (this.game as any).interact as { offer?: (o: unknown) => void } | undefined;

    if (!this.active) {
      if (this.open() && v && !v.destroyed && !this.game.dead && v.driver === 'player'
        && this.game.time >= this.cooldownUntil
        && this.dist2(v.position.x, v.position.z, AX, AZ) < OFFER_R * OFFER_R) {
        this.ring.set(AX, 0.06, AZ, 3 + Math.sin(this.game.time * 5) * 0.3);
        this.ring.setColor(0xff2e88); this.ring.setVisible(true);
        this.beam.setTRS(AX, 0, AZ, 1.4, 26, 1.4); this.beam.setVisible(true);
        this.hoop.setVisible(false);
        if (interact?.offer) interact.offer({
          id: 'street-ghost-start', x: AX, y: 1.3, z: AZ, r: OFFER_R, priority: 6, vehicleOk: true,
          label: `Ghost race - 5 checkpoints, finish first ${PAY.score} dollars`,
          act: () => this.start(),
        });
        this.setHud(`GHOST RACE - ${this.wins ? `wins ${this.wins} - ` : ''}5 checkpoints, ahead pays ${PAY.petty} dollars, finish first ${PAY.score} dollars${this.learned ? ` - ghost knows your line (${this.ghostBoost} s faster)` : ''}`);
        if (nearCam) this.game.frameBlips.push(this.blip);
      } else {
        this.ring.setVisible(false); this.beam.setVisible(false); this.hoop.setVisible(false);
        this.setHud(this.open() ? '' : (v && !this.game.dead ? 'GHOST RACE CLOSED - opens 19:00-24:00' : ''));
        if (this.open() && nearCam && v && !this.game.dead && this.game.time >= this.cooldownUntil) this.game.frameBlips.push(this.blip);
      }
      return;
    }

    const c = CPS[this.cp];
    this.blip.x = c.x; this.blip.z = c.z;
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'timeout'); return; }
    if (!v || v.destroyed || this.game.dead || v.driver !== 'player') { this.end(false, 'left'); return; }

    this.recordLine(v, dt);
    const pulse = 1 + Math.sin(this.game.time * 6) * 0.08;
    this.ring.set(c.x, 0.06, c.z, 6 * pulse);
    this.ring.setColor(this.timeLeft < 30 ? 0xff2233 : 0xff2e88); this.ring.setVisible(true);
    this.hoop.set(c.x, 1.2, c.z, 5.5 * pulse);
    this.hoop.setColor(this.timeLeft < 30 ? 0xff2233 : 0xff2e88); this.hoop.setVisible(true);
    this.beam.setTRS(c.x, 0, c.z, 1.4, 26, 1.4); this.beam.setVisible(true);

    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.ceil(Math.max(0, this.timeLeft) % 60);
    const ghostTxt = this.ghostDone ? `ghost done ${this.ghostElapsed.toFixed(0)} s` : `ghost ${Math.min(this.ghostCp + 1, 5)}/5${this.ghostMistakeT > 0 ? ' STALLING' : ''}`;
    this.setHud(`CHECKPOINT ${this.cp + 1}/5 ${c.name} - ${mins}:${String(secs).padStart(2, '0')} - ahead ${this.ahead} behind ${this.behind} - ${ghostTxt}${this.learned ? ' - ghost on your line!' : ''}`);

    if (this.dist2(v.position.x, v.position.z, c.x, c.z) < CP_R * CP_R) {
      if (this.learned && this.lineMatch(this.cp)) {
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('SAME LINE AS GHOST', `${c.name} - you retraced the ghost's line, -10 s`);
        this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', v.position);
      }
      if (!this.ghostPassed[this.cp]) {
        this.ahead++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost race checkpoint ahead' });
        this.game.hud.toast(`CHECKPOINT ${this.cp + 1}/5 AHEAD`, `${c.name} - beat the ghost, +${PAY.petty} dollars`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
      } else {
        this.behind++;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast(`CHECKPOINT ${this.cp + 1}/5 MISSED`, `${c.name} - ghost got there first, -10 s`);
        this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', v.position);
      }
      this.cp++;
      if (this.cp >= CPS.length) { this.end(true, 'done'); return; }
    }
  }

  fixedUpdate(dt: number): void {
    const g = this.ghost;
    if (!this.active || !g || this.disposed || g.destroyed || this.ghostDone || this.game.player.vehicle === g) return;
    if (this.ghostMistakeT > 0) {
      this.ghostMistakeT -= dt;
      g.input.throttle = 0; g.input.steer = 0; g.input.handbrake = true;
      if (this.ghostMistakeT <= 0) g.input.handbrake = false;
      return;
    }
    // Follow the learned line when we have one; otherwise drive straight at the checkpoint.
    let tx = CPS[Math.min(this.ghostCp, CPS.length - 1)].x;
    let tz = CPS[Math.min(this.ghostCp, CPS.length - 1)].z;
    let atCp = true;
    const seg = this.learned?.[this.ghostCp];
    if (seg && seg.length) {
      while (this.ghostWp < seg.length && this.dist2(g.position.x, g.position.z, seg[this.ghostWp].x, seg[this.ghostWp].z) < 81) this.ghostWp++;
      if (this.ghostWp < seg.length) { tx = seg[this.ghostWp].x; tz = seg[this.ghostWp].z; atCp = false; }
    }
    const f = g.forward(this.fwd); f.y = 0;
    const dx = tx - g.position.x, dz = tz - g.position.z;
    const dist = Math.hypot(dx, dz);
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const boost = Math.min(0.22, this.ghostBoost * 0.035);
    let th = (Math.abs(ang) > 1.2 ? 0.25 : Math.abs(ang) > 0.5 ? 0.45 : 0.65) + boost;
    if (Math.abs(ang) > 2.8 && dist < 25) th = -0.5;
    g.input.throttle = th;
    g.input.steer = THREE.MathUtils.clamp(-ang * (2.2 + Math.min(0.6, this.ghostBoost * 0.03)), -1, 1) * (th < 0 ? -1 : 1);
    g.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(g.speed) > 12 + this.ghostBoost * 2 && th > 0;
    if (atCp && dist < GHOST_R) {
      this.ghostPassed[this.ghostCp] = true;
      this.ghostWp = 0;
      if (!this.ghostMistaked[this.ghostCp] && Math.random() < Math.max(0.08, 0.2 - this.ghostBoost * 0.01)) {
        this.ghostMistaked[this.ghostCp] = true;
        this.ghostMistakeT = 6;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost mistake bonus' });
        this.game.hud.toast('GHOST MISTAKE', `The ghost stalls at ${CPS[this.ghostCp].name} - bonus +${PAY.petty} dollars`);
      }
      this.ghostCp++;
      if (this.ghostCp >= CPS.length) {
        this.ghostDone = true;
        this.ghostElapsed = RUN_S - Math.max(0, this.timeLeft);
        g.input.throttle = 0; g.input.steer = 0; g.input.handbrake = true;
        this.game.hud.toast('GHOST FINISHES', `Ghost time ${this.ghostElapsed.toFixed(0)} s - beat it to bank ${PAY.score} dollars`);
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      checkpoint: this.active ? this.cp + 1 : 0,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      wins: this.wins,
      ahead: this.ahead,
      behind: this.behind,
      ghostCheckpoint: this.ghostCp,
      ghostDone: this.ghostDone,
      learnedLine: !!this.learned,
      ghostBoost: this.ghostBoost,
      open: this.open(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearGhost();
    this.ring?.remove();
    this.hoop?.remove();
    this.beam?.remove();
    this.lineDots?.dispose(); this.lineDots = null; this.learned = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).streetRacerGhostRace;
  }
}
