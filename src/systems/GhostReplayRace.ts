/**
 * S1547 - Ghost Replay Grand Prix: outdrive your own last lap.
 * Day (12:00-19:00), start (205, 164), square circuit 164..246, 3 laps in 4 min.
 * Ghost replays demo (lap 1) then your previous lap; beat it by 2 s per lap
 * for PAY.job, all 3 laps for PAY.gig. Ghost crash costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 205, CZ = 164;
const SIGN_X = 205, SIGN_Z = 152; // at rest: only GHOST sign + one ring, 12 m north of street z = 164 (pavement, not the road)
const NEAR = 300;
const RUN_S = 240;
const LAPS = 3;
const OPEN_H = 12, CLOSE_H = 19;
const OFFER_R = 12;
const CP_R = 18;
const SAMPLES = 14400; // 4 minutes at 60 Hz
const GHOST_COLOR = 0x33e0ff;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Cp { x: number; z: number; name: string }
const CPS: Cp[] = [
  { x: 205, z: 164, name: 'START' },
  { x: 246, z: 164, name: 'EAST GATE' },
  { x: 246, z: 246, name: 'SOUTH TURN' },
  { x: 164, z: 246, name: 'WEST BEND' },
  { x: 164, z: 164, name: 'NORTH SWEEP' },
];
// Rectangle path in order, for the demo-lap recording.
const PATH: [number, number][] = [[205, 164], [246, 164], [246, 246], [164, 246], [164, 164], [205, 164]];

export class GhostReplayRace implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry, neon, floodlight, barrier: run only
  private ring!: InstHandle;
  private hoop!: InstHandle;
  private beam!: InstHandle;
  private cones!: InstBatch;
  private carLamp: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#33e0ff', size: 9 };
  private disposed = false;
  private active = false;
  private lap = 1;
  private cp = 1; // next checkpoint index
  private elapsed = 0;
  private lapStart = 0;
  private timeLeft = RUN_S;
  private beats: boolean[] = [];
  private playerLapTimes: number[] = [];
  private wins = 0;
  private bestTotal = 0;
  private cooldownUntil = 0;
  private acc = 0;
  private crashCd = 0;
  private ghost: Vehicle | null = null;
  private ghostFallback: THREE.Group | null = null;
  private demo: Float32Array = new Float32Array(0);
  private demoDur = 0;
  private curRec = new Float32Array(SAMPLES * 4);
  private curCount = 0;
  private prevRec = new Float32Array(SAMPLES * 4);
  private prevCount = 0;
  private prevDur = 0;

  constructor(private game: Game) {
    (game as any).ghostReplayRace = this;
    this.group.name = 'ghost-replay-race';
    this.runGroup.name = 'ghost-replay-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'sign', { x: SIGN_X, z: SIGN_Z, text: 'GHOST', color: 0xfff3d6 });
    this.build();
    this.demo = this.makeDemo();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: GHOST_COLOR, owner: this.group, visible: false });
    this.hoop = inst.add('hoop', { x: CX, y: 1.2, z: CZ, scale: 5, color: GHOST_COLOR, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 26, sz: 1.4, color: GHOST_COLOR, owner: this.group, visible: false });
    this.cones = inst.batch(prop('coneUnit'), 44, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.9, 0.35), color: 0xff7722 });
    this.placeCones();
    this.cones.visible = false; // course cones stand on the circuit roads: run only
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#9be9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    this.spawnGhostDisplay();
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghostreplay', name: 'GHOST GP', glyph: 'G', bg: '#0e5a73',
        rows: () => [
          { t: 'Ghost Grand Prix', s: this.active ? `Lap ${this.lap}/${LAPS} - ${Math.ceil(this.timeLeft)} s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - beat your ghost, ${PAY.gig} dollars` },
          { t: 'Start race', s: this.active ? 'Race live' : `Drive to ${CX}, ${CZ} in a car`, act: () => this.start() },
        ],
      });
    } catch { /* phone not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'busted'); });
  }

  private build(): void {
    // Run only: gantry over the street, neon, floodlight, barrier.
    props.add(this.runGroup, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'GHOST GRAND PRIX', color: GHOST_COLOR });
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: CZ - 9, text: 'GHOST GP', color: GHOST_COLOR });
    props.add(this.runGroup, 'floodlight', { x: CX - 12, z: CZ + 9.5, rotY: Math.PI });
    props.add(this.runGroup, 'barrier', { x: CX + 20, z: CZ - 9.5, rotY: 0.1 });
    // Run only: muted stall on the pavement north of the street.
    props.add(this.runGroup, 'stall', { x: CX - 9, z: CZ - 9, rotY: 0.15, text: 'GHOST GP', color: 0x4f7280 });
    this.buildClothCar();
  }

  /** Ghost car under a white cloth (203, 153): front edge lifted, wheel + lamp show. Lamp glows every 15 s. */
  private buildClothCar(): void {
    const parts: THREE.BufferGeometry[] = [];
    const cloth = new THREE.SphereGeometry(1, 14, 10).scale(1.9, 0.62, 1.0).toNonIndexed();
    cloth.translate(203, 0.62, 153); parts.push(cloth);
    for (const dx of [-1.4, -0.7, 0, 0.7]) { // drape folds to the ground
      const f = new THREE.BoxGeometry(0.22, 0.9, 1.7).toNonIndexed();
      f.translate(203 + dx, 0.45, 153); parts.push(f);
    }
    const wheel = new THREE.CylinderGeometry(0.42, 0.42, 0.12, 14).rotateZ(Math.PI / 2).toNonIndexed();
    wheel.translate(203 + 1.75, 0.42, 153); parts.push(wheel);
    for (let k = 0; k < 3; k++) { const sp = new THREE.BoxGeometry(0.08, 0.7, 0.06).toNonIndexed(); sp.rotateX(k * Math.PI / 3); sp.translate(203 + 1.75, 0.42, 153); parts.push(sp); }
    const geo = mergeGeometries(parts, false);
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ color: 0xe8e2d0, roughness: 0.9 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.runGroup.add(m); }
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), mats.uniqueBasic({ color: 0xffc27a, transparent: true, opacity: 0 }));
    lamp.position.set(203 + 1.85, 0.62, 153); this.runGroup.add(lamp); this.carLamp = lamp;
    const num: THREE.BufferGeometry[] = []; // faded red 7 on the cloth side
    const v = new THREE.BoxGeometry(0.1, 0.42, 0.04).toNonIndexed(); v.translate(202.7, 0.85, 153 + 0.95); num.push(v);
    const top = new THREE.BoxGeometry(0.36, 0.1, 0.04).toNonIndexed(); top.translate(202.7, 1.05, 153 + 0.95); num.push(top);
    const mid = new THREE.BoxGeometry(0.36, 0.1, 0.04).toNonIndexed(); mid.translate(202.7, 0.85, 153 + 0.95); num.push(mid);
    const ngeo = mergeGeometries(num, false);
    if (ngeo) { const nm = new THREE.Mesh(ngeo, mats.std({ color: 0xa84a3a, roughness: 0.85 })); nm.matrixAutoUpdate = false; nm.updateMatrix(); this.runGroup.add(nm); }
    const cups: THREE.BufferGeometry[] = []; // two silver cups on the stall
    for (const dx of [-0.4, 0.25]) { const c = new THREE.CylinderGeometry(0.11, 0.08, 0.22, 10).toNonIndexed(); c.translate(CX - 9 + dx, 1.15, CZ - 9.4); cups.push(c); }
    const cgeo = mergeGeometries(cups, false);
    if (cgeo) { const cm = new THREE.Mesh(cgeo, mats.std({ color: 0xd8d8dc, roughness: 0.25, metalness: 0.95 })); cm.matrixAutoUpdate = false; cm.updateMatrix(); this.runGroup.add(cm); }
  }

  /** Parked ghost car is run only: hidden (and physics off) until a race starts. */
  private setGhostDisplay(show: boolean): void {
    if (this.ghost && !this.ghost.destroyed) {
      if (this.ghost.mesh) this.ghost.mesh.visible = show;
      try { this.ghost.body.setEnabled(show); } catch { /* body gone */ }
    }
    if (this.ghostFallback) this.ghostFallback.visible = show;
  }

  private placeCones(): void {
    let i = 0;
    const put = (x: number, z: number) => {
      if (i >= this.cones.handles.length) return;
      _m.makeTranslation(x, 0, z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _col.setHex(0xff7722));
      i++;
    };
    // One cone every ~10 m along each straight, offset 6.5 m toward the block centre.
    for (let s = 0; s < PATH.length - 1; s++) {
      const [ax, az] = PATH[s], [bx, bz] = PATH[s + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const steps = Math.floor(len / 10);
      const nx = (CX - ax) / Math.max(1, Math.hypot(CX - ax, CZ - az));
      const nz = (CZ - az) / Math.max(1, Math.hypot(CX - ax, CZ - az));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const x = ax + (bx - ax) * t + nx * 6.5;
        const z = az + (bz - az) * t + nz * 6.5;
        if (Math.abs(x - 205) < 1 && Math.abs(z - 164) < 1) continue; // keep the start line clear
        put(x, z);
      }
    }
    this.cones.count = i;
  }

  /** Pre-built demo lap: rectangle at 18 m/s, braking to 9 m/s near corners. */
  private makeDemo(): Float32Array {
    const out = new Float32Array(SAMPLES * 4);
    let s = 0, n = 0;
    const segLen: number[] = []; for (let i = 0; i < PATH.length - 1; i++) segLen.push(Math.hypot(PATH[i + 1][0] - PATH[i][0], PATH[i + 1][1] - PATH[i][1]));
    const total = segLen.reduce((a, b) => a + b, 0);
    const posAt = (d: number): [number, number] => {
      let rem = ((d % total) + total) % total;
      for (let i = 0; i < segLen.length; i++) {
        if (rem <= segLen[i]) {
          const t = segLen[i] ? rem / segLen[i] : 0;
          return [PATH[i][0] + (PATH[i + 1][0] - PATH[i][0]) * t, PATH[i][1] + (PATH[i + 1][1] - PATH[i][1]) * t];
        }
        rem -= segLen[i];
      }
      return PATH[0];
    };
    const cornerDist = (d: number) => { let best = 1e9, acc = 0; for (const L of segLen) { best = Math.min(best, Math.abs(d - acc), Math.abs(d - (acc + L))); acc += L; } return best; };
    while (n < SAMPLES && s < total) { const cd = cornerDist(s), speed = cd < 12 ? 9 + (cd / 12) * 9 : 18;
      const [x, z] = posAt(s), [nx, nz] = posAt(s + 1);
      out[n * 4] = s; out[n * 4 + 1] = x; out[n * 4 + 2] = z; out[n * 4 + 3] = Math.atan2(nx - x, nz - z); n++; s += speed / 60; }
    this.demoDur = n / 60;
    return out.subarray(0, n * 4);
  }

  private dist2(ax: number, az: number, bx: number, bz: number): number { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; }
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
  private load(): void {
    try { const s = JSON.parse(localStorage.getItem('havocbay-ghost-replay') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestTotal = Number(s.best) || 0; } catch { /* first run */ }
  }
  private save(): void {
    try { localStorage.setItem('havocbay-ghost-replay', JSON.stringify({ wins: this.wins, best: this.bestTotal })); } catch { /* private mode */ }
  }

  private spawnGhostDisplay(): void {
    const sv = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
    if (typeof sv !== 'function') { this.makeFallbackGhost(); return; }
    for (const kind of ['sports', 'sedan']) {
      try {
        const v = sv.call(this.game, kind, new THREE.Vector3(CX + 9, 0.9, CZ), Math.PI / 2, GHOST_COLOR);
        if (v) { v.driver = null; v.input.handbrake = true; this.ghost = v; this.setGhostDisplay(false); return; }
      } catch { /* try next kind */ }
    }
    this.makeFallbackGhost();
  }

  private makeFallbackGhost(): void {
    if (this.ghostFallback) return;
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.2), mats.std({ color: GHOST_COLOR, roughness: 0.35, metalness: 0.5, emissive: GHOST_COLOR, emissiveIntensity: 0.35 }));
    body.position.y = 0.55; g.add(body);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 2.2), mats.std({ color: 0x10141a, roughness: 0.15, metalness: 0.6 }));
    cabin.position.set(0, 1.1, -0.2); g.add(cabin);
    const wg = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12).rotateZ(Math.PI / 2);
    for (const [x, z] of [[-0.9, 1.4], [0.9, 1.4], [-0.9, -1.4], [0.9, -1.4]] as const) {
      const w = new THREE.Mesh(wg, mats.std({ color: 0x111111, roughness: 0.9 }));
      w.position.set(x, 0.38, z); g.add(w);
    }
    g.position.set(CX + 9, 0, CZ); g.rotation.y = Math.PI / 2;
    g.visible = false;
    this.group.add(g);
    this.ghostFallback = g;
  }

  private ghostPos(out: { x: number; z: number; yaw: number }): void {
    if (this.ghost && !this.ghost.destroyed) {
      const p = this.ghost.position;
      out.x = p.x; out.z = p.z; out.yaw = this.ghost.yaw;
    } else if (this.ghostFallback) {
      out.x = this.ghostFallback.position.x; out.z = this.ghostFallback.position.z; out.yaw = this.ghostFallback.rotation.y;
    } else { out.x = CX; out.z = CZ; out.yaw = Math.PI / 2; }
  }

  start(): void {
    if (this.active || this.game.dead || this.game.time < this.cooldownUntil || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (this.dist2(v.position.x, v.position.z, SIGN_X, SIGN_Z) > OFFER_R * OFFER_R) return;
    this.active = true; this.runGroup.visible = true; this.setGhostDisplay(true); this.cones.visible = true; this.lap = 1; this.cp = 1; this.elapsed = 0; this.lapStart = 0;
    this.timeLeft = RUN_S; this.beats = []; this.playerLapTimes = [];
    this.curCount = 0; this.prevCount = 0; this.prevDur = 0; this.crashCd = 0;
    if (this.ghost && !this.ghost.destroyed) {
      try {
        this.ghost.body.setTranslation({ x: CX, y: 0.9, z: CZ }, true);
        this.ghost.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);
        this.ghost.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.ghost.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* body gone */ }
      this.ghost.driver = 'ai'; this.ghost.input.throttle = 0; this.ghost.input.steer = 0; this.ghost.input.handbrake = false;
    }
    if (this.ghostFallback) { this.ghostFallback.position.set(CX, 0, CZ); this.ghostFallback.rotation.y = Math.PI / 2; }
    try { (this.game as any).music?.setMood?.('drive'); } catch { /* music optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-replay-race', text: `3 laps against your own ghost in ${RUN_S / 60} minutes` });
    this.game.hud.toast('GHOST GRAND PRIX', `Lap 1: beat the demo ghost by 2 s - ${PAY.job} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }

  stop(): void { this.end(false, 'manual'); }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.cones.visible = false;
    const total = this.elapsed;
    if (this.ghost && !this.ghost.destroyed && this.game.player.vehicle !== this.ghost) {
      this.ghost.input.throttle = 0; this.ghost.input.steer = 0; this.ghost.input.handbrake = true;
      try {
        this.ghost.body.setTranslation({ x: CX + 9, y: 0.9, z: CZ }, true);
        this.ghost.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);
        this.ghost.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.ghost.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* body gone */ }
      this.ghost.driver = null;
    }
    if (this.ghostFallback) { this.ghostFallback.position.set(CX + 9, 0, CZ); this.ghostFallback.rotation.y = Math.PI / 2; }
    this.setGhostDisplay(false);
    this.ring.setVisible(false); this.hoop.setVisible(false); this.beam.setVisible(false);
    this.cooldownUntil = this.game.time + 20;
    if (ok) {
      const allBeats = this.beats.length === LAPS && this.beats.every(Boolean);
      if (allBeats) {
        this.wins++;
        if (!this.bestTotal || total < this.bestTotal) this.bestTotal = total;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost grand prix all laps beaten' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-replay-race', text: `All 3 laps beaten - +${PAY.gig} dollars` });
        this.game.hud.toast('GHOST BEATEN - ALL 3 LAPS!', `+${PAY.gig} dollars in ${total.toFixed(1)} s - wins ${this.wins}`);
      } else {
        this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-replay-race', text: `3 laps done in ${total.toFixed(1)} s` });
        this.game.hud.toast('RACE DONE', `3 laps in ${total.toFixed(1)} s - beat every lap by 2 s for ${PAY.gig} dollars`);
      }
      try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
      this.save();
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position);
    } else if (why === 'timeout') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-replay-race' });
      this.game.hud.toast('GHOST GRAND PRIX', 'Out of time - the ghost keeps your line');
    } else if (why === 'left') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-replay-race' });
      this.game.hud.toast('GHOST GRAND PRIX', 'Race aborted - you left your car');
    }
    this.setHud('');
  }

  private lapDone(): void {
    const lapT = this.elapsed - this.lapStart;
    this.playerLapTimes.push(lapT);
    const target = this.lap === 1 ? this.demoDur : this.prevDur;
    const beat = target > 0 && lapT < target - 2;
    this.beats.push(beat);
    if (beat) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost replay lap beaten' });
      this.game.hud.toast(`LAP ${this.lap} BEATS THE GHOST!`, `${lapT.toFixed(1)} s vs ghost ${target.toFixed(1)} s - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast(`LAP ${this.lap}`, `${lapT.toFixed(1)} s - ghost ${target > 0 ? target.toFixed(1) + ' s' : 'n/a'} - ghost learns this lap`);
    }
    this.sound(beat ? '/assets/audio/kenney-interface-sounds/bong_001.ogg' : '/assets/audio/kenney-interface-sounds/negative_001.ogg', this.game.player.position);
    this.prevRec.set(this.curRec.subarray(0, this.curCount * 4));
    this.prevCount = this.curCount; this.prevDur = lapT;
    this.curCount = 0; this.lapStart = this.elapsed;
    if (this.lap >= LAPS) { this.end(true, 'done'); return; }
    this.lap++; this.cp = 1;
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = this.dist2(cam.x, cam.z, CX, CZ) < NEAR * NEAR;
    this.group.visible = nearCam || this.active;
    if (!nearCam && !this.active) { this.setHud(''); this.ring.setVisible(false); this.hoop.setVisible(false); this.beam.setVisible(false); return; }
    if (this.carLamp) (this.carLamp.material as THREE.MeshBasicMaterial).opacity = (this.game.time % 15) < 1.5 ? 0.95 : 0;
    const v = this.game.player.vehicle;
    const interact = (this.game as any).interact as { offer?: (o: unknown) => void } | undefined;

    if (!this.active) {
      if (this.ghost && !this.ghost.destroyed && this.ghost.mesh) this.ghost.mesh.visible = false;
      const atStart = v && !v.destroyed && v.driver === 'player' && this.dist2(v.position.x, v.position.z, SIGN_X, SIGN_Z) < OFFER_R * OFFER_R;
      if (this.open() && atStart && !this.game.dead && this.game.time >= this.cooldownUntil && interact?.offer) {
        this.ring.set(SIGN_X, 0.06, SIGN_Z, 3);
        this.ring.setColor(GHOST_COLOR); this.ring.setVisible(true);
        this.beam.setVisible(false);
        this.hoop.setVisible(false);
        interact.offer({
          id: 'ghost-replay-start', x: SIGN_X, y: 1.3, z: SIGN_Z, r: OFFER_R, priority: 6, vehicleOk: true,
          label: `Ghost Grand Prix - 3 laps, beat your ghost ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`GHOST GRAND PRIX - 3 laps vs your own ghost${this.wins ? ` - wins ${this.wins}` : ''}${this.bestTotal ? ` - best ${this.bestTotal.toFixed(1)} s` : ''}`);
        if (nearCam) this.game.frameBlips.push(this.blip);
      } else { this.ring.set(SIGN_X, 0.06, SIGN_Z, 3); this.ring.setColor(GHOST_COLOR); this.ring.setVisible(true); this.beam.setVisible(false); this.hoop.setVisible(false);
        const nearStart = !this.game.dead && v && this.dist2(v.position.x, v.position.z, SIGN_X, SIGN_Z) < 625;
        this.setHud(nearStart && !this.open() ? 'GHOST GRAND PRIX - opens 12:00-19:00' : '');
        if (this.open() && nearCam && v && !this.game.dead && this.game.time >= this.cooldownUntil) this.game.frameBlips.push(this.blip); }
      return;
    }

    // Active: 1 Hz lap / checkpoint check (physics & recording are in fixedUpdate).
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'timeout'); return; }
    if (!v || v.destroyed || this.game.dead || v.driver !== 'player') { this.end(false, 'left'); return; }
    const next = CPS[this.cp];
    this.blip.x = next.x; this.blip.z = next.z;
    this.game.frameBlips.push(this.blip);
    const pulse = 1 + Math.sin(this.game.time * 6) * 0.08;
    this.ring.set(next.x, 0.06, next.z, 6 * pulse);
    this.ring.setColor(this.timeLeft < 30 ? 0xff2233 : GHOST_COLOR); this.ring.setVisible(true);
    this.hoop.set(next.x, 1.2, next.z, 5.5 * pulse);
    this.hoop.setColor(this.timeLeft < 30 ? 0xff2233 : GHOST_COLOR); this.hoop.setVisible(true);
    this.beam.setTRS(next.x, 0, next.z, 1.4, 26, 1.4); this.beam.setVisible(true);

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.dist2(v.position.x, v.position.z, next.x, next.z) < CP_R * CP_R) {
        if (this.cp === CPS.length - 1) this.lapDone(); else this.cp++;
      }
    }
    const ghostTarget = this.lap === 1 ? this.demoDur : this.prevDur;
    const ghostT = this.elapsed - this.lapStart;
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.ceil(Math.max(0, this.timeLeft) % 60);
    this.setHud(`GHOST GP LAP ${this.lap}/${LAPS} ${next.name} - ${mins}:${String(secs).padStart(2, '0')} - you ${ghostT.toFixed(0)} s / ghost ${ghostTarget > 0 ? ghostTarget.toFixed(0) + ' s' : '...'}`);
  }

  fixedUpdate(dt: number): void {
    if (!this.active || this.disposed) return;
    this.elapsed += dt;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    // Record this lap exactly (fixedUpdate only, preallocated buffer).
    if (this.curCount < SAMPLES) {
      const i = this.curCount * 4;
      this.curRec[i] = this.elapsed - this.lapStart;
      this.curRec[i + 1] = v.position.x; this.curRec[i + 2] = v.position.z; this.curRec[i + 3] = v.yaw;
      this.curCount++;
    }
    // Ghost replays the demo (lap 1) or the previous lap (laps 2-3), interpolated.
    const rec = this.lap === 1 ? this.demo : this.prevRec;
    const count = this.lap === 1 ? Math.floor(this.demo.length / 4) : this.prevCount;
    if (count < 2) return;
    const gt = this.elapsed - this.lapStart;
    const f = Math.min(gt * 60, count - 1.001);
    const i0 = Math.floor(f), frac = f - i0;
    const a = i0 * 4, b = (i0 + 1) * 4;
    const gx = rec[a + 1] + (rec[b + 1] - rec[a + 1]) * frac;
    const gz = rec[a + 2] + (rec[b + 2] - rec[a + 2]) * frac;
    let dy = rec[b + 3] - rec[a + 3];
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const gy = rec[a + 3] + dy * frac;
    if (this.ghost && !this.ghost.destroyed && this.ghost !== v) {
      this.ghost.input.throttle = 0; this.ghost.input.steer = 0; this.ghost.input.handbrake = false;
      try {
        this.ghost.body.setTranslation({ x: gx, y: 0.9, z: gz }, true);
        this.ghost.body.setRotation({ x: 0, y: Math.sin(gy / 2), z: 0, w: Math.cos(gy / 2) }, true);
        this.ghost.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.ghost.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* body gone */ }
    } else if (this.ghostFallback) {
      this.ghostFallback.position.set(gx, 0, gz);
      this.ghostFallback.rotation.y = gy;
    }
    // Crashing into your ghost costs 10 s.
    this.crashCd -= dt;
    if (this.crashCd <= 0 && this.dist2(v.position.x, v.position.z, gx, gz) < 4.5 * 4.5 && Math.abs(v.speed) > 3) {
      this.crashCd = 2;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CRASHED YOUR GHOST', '-10 s - it was only you, 10 seconds ago');
      this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', v.position);
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, lap: this.active ? this.lap : 0,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.timeLeft)) : 0, beats: this.beats.slice(),
      playerLapTimes: this.playerLapTimes.slice(), wins: this.wins, bestTotal: this.bestTotal, open: this.open(),
      ghostMode: this.active ? (this.lap === 1 ? 'demo' : 'previous-lap') : 'idle' };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    if (this.ghost && !this.ghost.destroyed && this.game.player.vehicle !== this.ghost) {
      try { this.game.removeVehicle(this.ghost); } catch { /* already gone */ }
    }
    this.ghost = null;
    if (this.ghostFallback) {
      this.group.remove(this.ghostFallback);
      this.ghostFallback.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
      this.ghostFallback = null;
    }
    this.ring?.remove(); this.hoop?.remove(); this.beam?.remove(); this.cones?.dispose();
    this.game.gfx.scene.remove(this.group); // PropKit geometry is shared/cached: remove only
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).ghostReplayRace;
  }
}
