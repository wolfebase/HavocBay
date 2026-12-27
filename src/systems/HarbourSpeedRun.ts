/**
 * S1132 - Harbour Speed Run: thread the buoys, outrun the rival.
 * At the pier (262, 720) an interact.offer boards a speedboat for a
 * 4-minute run through 4 blipped buoys in order. Threading a buoy over
 * 12 m/s pays PAY.petty (double over 16 m/s); a slow pass under 10 m/s
 * costs 10 s. One rival boat races the same buoys and cuts the second
 * buoy once (10 s). Finishing first pays PAY.score, +25% on a clean
 * run while wanted. Boats (game.feature('Boats')) has no spawn API, so
 * the boats here are real Boat entities, left out of its list.
 * Hours 10:00-18:00, one blip, one buoy batch, one rival.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const PX = 262, PZ = 720;
const RUN_S = 240, PENALTY_S = 10, BUOY_R = 12, NEAR = 400;
const OPEN_H = 10, CLOSE_H = 18;
const FAST = 12, FAST_PLUS = 16, SLOW = 10;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class HarbourSpeedRun implements System {
  static anchor = { x: PX, z: PZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private buoys!: InstBatch;
  private blip: Blip = { x: PX, z: PZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private start = new THREE.Vector3(PX, SEA_Y, PZ);
  private course: { x: number; z: number }[] = [];
  private playerBoat: Boat | null = null;
  private rival: { boat: Boat | null; idx: number; finished: boolean } | null = null;
  private prevCamDist = 6.5;
  private wantedStart = false;
  private clean = true;
  private cutDone = false;
  private runs = 0;
  private wins = 0;
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).harbourSpeedRun = this;
    this.group.name = 'harbour-speed-run';
    this.group.visible = false;
    this.start = this.waterSpot(PX, PZ);
    this.buildCourse();
    this.buildPier();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: PX, y: 0.1, z: PZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.buoys = inst.batch('cone', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.8, 2.6, 1.8), color: 0xff8a2e });
    this.refreshBuoys();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'harbour-speed-run', name: 'HARBOUR RUN', glyph: 'H', bg: '#0e4d5c',
        rows: () => [
          { t: 'Harbour Speed Run', s: this.active ? `Buoy ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : `Pier ${PX}, ${PZ}, ${OPEN_H}:00-${CLOSE_H}:00 - finish pays ${PAY.score} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : '4 buoys, one rival', act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, buoy: this.idx, runs: this.runs, wins: this.wins, timeLeft: Math.max(0, Math.ceil(this.left)), x: PX, z: PZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    for (let z = z0; z < z0 + 500; z += 3)
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 2.2) return new THREE.Vector3(x, SEA_Y, z);
    return new THREE.Vector3(x, SEA_Y, z0 + 60);
  }

  private buildCourse() {
    const legs: [number, number][] = [[-30, 70], [32, 155], [-28, 240], [26, 325]];
    let prevZ = this.start.z;
    for (const [dx, dz] of legs) {
      const x = this.start.x + dx;
      let z = prevZ + dz;
      for (let t = 0; t < 40 && !(this.game.city.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.6); t++) z += 5;
      this.course.push({ x, z });
      prevZ = z;
    }
  }

  private buildPier() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    const x = this.start.x, z = this.start.z;
    add(coloured(new THREE.BoxGeometry(7, 2.6, 3.4), 0x7a5230), x - 6, 1.3, z - 4);
    add(coloured(new THREE.BoxGeometry(7.6, 0.12, 4), 0x4e3018), x - 6, 2.65, z - 4);
    add(coloured(new THREE.BoxGeometry(5.4, 0.9, 0.12), 0x2fb8e6), x - 6, 1.8, z - 2.3);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 4.6, 6), 0x39434e), x - 10, 2.3, z + 3);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 4.6, 6), 0x39434e), x + 10, 2.3, z + 3);
    add(coloured(new THREE.BoxGeometry(20.6, 0.7, 0.14), 0xffd23f), x, 4.6, z + 3);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'speed-run-pier'; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private def(id: string) { return BOAT_DEFS.find((d) => d.id === id) ?? BOAT_DEFS[0]; }

  private startRun() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    const p = this.game.player;
    if (p.vehicle || (this.game as any).flying) { this.game.hud.toast('HARBOUR RUN', 'Step out of your vehicle first'); return; }
    const boats: any = this.game.feature('Boats');
    if (boats?.active) { this.game.hud.toast('HARBOUR RUN', 'Leave your Boats boat first'); return; }
    if (Math.hypot(p.position.x - PX, p.position.z - PZ) > 14 && Math.hypot(p.position.x - this.start.x, p.position.z - this.start.z) > 14) {
      this.game.hud.toast('HARBOUR RUN', `Go to the pier at ${PX}, ${PZ}`); return;
    }
    try {
      this.playerBoat = new Boat(this.game, this.def('speed-a'), this.start.clone(), 0);
    } catch (e) { console.warn('speed run player boat failed', e); this.playerBoat = null; }
    if (!this.playerBoat) { this.game.hud.toast('HARBOUR RUN', 'No race boat available right now'); return; }
    this.playerBoat.moored = false; this.playerBoat.driver = 'player'; this.playerBoat.reset();
    try {
      const rb = new Boat(this.game, this.def('speed-h'), new THREE.Vector3(this.start.x - 9, SEA_Y, this.start.z + 6), 0);
      rb.moored = false; rb.driver = 'ai'; rb.reset();
      this.rival = { boat: rb, idx: 0, finished: false };
    } catch (e) { console.warn('speed run rival failed', e); this.rival = { boat: null, idx: 0, finished: false }; }
    this.prevCamDist = this.game.camDist; this.game.camDist = 5.5;
    p.body.setEnabled(false);
    this.active = true; this.buoys.visible = true; this.runs++; this.left = RUN_S; this.idx = 0;
    this.wantedStart = this.game.wanted.level > 0;
    this.clean = true; this.cutDone = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-speed-run', text: 'Thread 4 buoys over 12 m/s, beat the rival' });
    this.game.hud.toast('HARBOUR SPEED RUN', 'Thread the buoys over 12 m/s - finish pays ' + PAY.score + ' dollars');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private penalty(why: string) {
    this.left -= PENALTY_S;
    this.clean = false;
    this.game.hud.toast(why, `-${PENALTY_S} s - ${Math.max(0, Math.ceil(this.left))} s left`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private threadBuoy(i: number) {
    const speed = Math.abs(this.playerBoat?.speed ?? 0);
    if (speed >= FAST) {
      const pay = speed > FAST_PLUS ? PAY.petty * 2 : PAY.petty;
      this.game.bus.emit('cash', { amount: pay, reason: `harbour buoy ${i + 1}` });
      this.game.hud.toast(`BUOY ${i + 1}/4`, `+${pay} dollars at ${Math.round(speed)} m/s${speed > FAST_PLUS ? ' - DOUBLE' : ''}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else if (speed >= SLOW) {
      this.game.hud.toast(`BUOY ${i + 1}/4`, `Too slow at ${Math.round(speed)} m/s - no pay, next buoy`);
    } else {
      this.penalty(`BUOY ${i + 1}/4 HIT SLOW`);
    }
    this.idx++;
    if (this.idx >= this.course.length) this.end(true, 'All 4 buoys threaded');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.buoys.visible = false;
    const g = this.game, p = g.player;
    if (this.playerBoat) {
      try { this.playerBoat.driver = null; this.playerBoat.input.throttle = 0; this.playerBoat.input.steer = 0; this.playerBoat.input.brake = true; this.playerBoat.dispose(); } catch { /* gone */ }
      this.playerBoat = null;
    }
    if (this.rival?.boat) { try { this.rival.boat.dispose(); } catch { /* gone */ } }
    this.rival = null;
    p.body.setEnabled(true);
    p.body.setTranslation({ x: PX, y: waterLevelAt(PX, PZ) + 1.5, z: PZ + 2 }, true);
    p.velocity.set(0, 0, 0); p.position.set(PX, waterLevelAt(PX, PZ) + 1.5, PZ + 2);
    p.mesh.visible = true; g.camDist = this.prevCamDist;
    if (won) {
      this.wins++;
      const bonus = this.wantedStart && this.clean;
      const pay = bonus ? Math.round(PAY.score * 1.25) : PAY.score;
      g.bus.emit('cash', { amount: pay, reason: 'harbour speed run win' });
      g.bus.emit('mission', { kind: 'pass', id: 'harbour-speed-run', text: 'Harbour speed run won' });
      g.hud.toast('RUN WON!', `${why} - +${pay} dollars${bonus ? ' - clean wanted bonus' : ''}`);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'harbour-speed-run', text: why });
      g.hud.toast('RUN OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private refreshBuoys() {
    this.buoys.visible = this.active; // cones are run only; the start ring stays
    for (let i = 0; i < this.course.length; i++) {
      const b = this.course[i];
      const bob = Math.sin(this.game.time * 2 + i * 1.7) * 0.25;
      this._m.makeTranslation(b.x, waterLevelAt(b.x, b.z) + 0.4 + bob, b.z);
      this.buoys.setMatrixAt(i, this._m);
      this.buoys.setColorAt(i, this.active ? (i < this.idx ? new THREE.Color(0x3cdc5a) : i === this.idx ? new THREE.Color(0xffd23f) : new THREE.Color(0xff8a2e)) : new THREE.Color(0xff8a2e));
    }
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.game.dead) return;
    const inp = this.game.input;
    if (this.playerBoat) {
      this.playerBoat.input.throttle = inp.axis('KeyS', 'KeyW');
      this.playerBoat.input.steer = inp.axis('KeyA', 'KeyD');
      this.playerBoat.input.brake = inp.down('Space');
      this.playerBoat.input.boost = inp.down('ShiftLeft');
      this.playerBoat.fixedUpdate(dt, this.game.time);
    }
    const r = this.rival;
    if (r?.boat && !r.finished) {
      const b = r.boat;
      const tgt = this.course[r.idx];
      if (!tgt) { b.input.throttle = 0; b.fixedUpdate(dt, this.game.time); return; }
      const dx = tgt.x - b.position.x, dz = tgt.z - b.position.z;
      if (Math.hypot(dx, dz) < BUOY_R) {
        r.idx++;
        if (r.idx >= this.course.length) { r.finished = true; b.input.throttle = 0; }
        else if (r.idx === 2 && this.idx < 2 && !this.cutDone) {
          this.cutDone = true;
          this.penalty('RIVAL CUT THE BUOY');
        }
      }
      const err = Math.atan2(Math.sin(Math.atan2(dx, dz) - b.yaw), Math.cos(Math.atan2(dx, dz) - b.yaw));
      const ax = b.position.x + Math.sin(b.yaw) * 45, az = b.position.z + Math.cos(b.yaw) * 45;
      b.input.steer = THREE.MathUtils.clamp(-err * 1.6, -1, 1);
      b.input.throttle = Math.abs(err) > 1 ? 0.3 : 0.62;
      b.input.brake = false; b.input.boost = false;
      if (!this.game.city.isWater(ax, az) || SEA_Y - terrainHeight(ax, az) < 1.5) { b.input.steer = 1; b.input.throttle = Math.min(b.input.throttle, 0.3); }
      b.fixedUpdate(dt, this.game.time);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - PX, cam.z - PZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); this.ring.setVisible(false); this.buoys.visible = false; return; }
    this.refreshBuoys();
    if (!this.active) {
      this.ring.set(this.start.x, waterLevelAt(this.start.x, this.start.z) + 0.15, this.start.z, 4 + Math.sin(g.time * 3) * 0.4);
      this.ring.setVisible(camNear);
      this.blip.x = PX; this.blip.z = PZ; this.blip.color = this.open() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      if (this.open() && !g.dead && !p.vehicle && !(g as any).flying && Math.hypot(p.position.x - PX, p.position.z - PZ) < 9) {
        (g as any).interact?.offer({
          id: 'harbour-speed-run-start', x: PX, y: 1.2, z: PZ, r: 9, priority: 4,
          label: `Board a speedboat - 4 buoys over 12 m/s, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(this.open()
        ? `HARBOUR SPEED RUN - 4 buoys, ${PAY.petty} dollars each (double over 16 m/s), finish ${PAY.score} dollars - ${this.runs ? `${this.wins}/${this.runs} won` : 'first run free'}`
        : `HARBOUR SPEED RUN CLOSED - back ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.ring.setVisible(false);
    this.left -= dt;
    if (this.left <= 0) { this.end(false, 'Out of time - the rival takes the harbour'); return; }
    if (this.rival?.finished) { this.end(false, 'The rival threaded all 4 buoys first'); return; }
    const pb = this.playerBoat;
    if (!pb) { this.end(false, 'Race boat lost'); return; }
    if (this.playerBoat) this.playerBoat.syncMesh(0);
    if (this.rival?.boat) this.rival.boat.syncMesh(0);
    const seat = pb.local(0, pb.def.seatY, -pb.hl * 0.1);
    p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
    p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true;
    p.facing = pb.yaw; p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = pb.yaw;
    const tgt = this.course[this.idx];
    if (tgt) {
      this.blip.x = tgt.x; this.blip.z = tgt.z; this.blip.color = '#3cdc5a'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      this.ring.set(tgt.x, waterLevelAt(tgt.x, tgt.z) + 0.15, tgt.z, BUOY_R + Math.sin(g.time * 4) * 0.5);
      this.ring.setVisible(true);
      if (Math.hypot(pb.position.x - tgt.x, pb.position.z - tgt.z) < BUOY_R) { this.threadBuoy(this.idx); return; }
    } else this.ring.setVisible(false);
    const dist = tgt ? Math.round(Math.hypot(pb.position.x - tgt.x, pb.position.z - tgt.z)) : 0;
    this.setHud(`BUOY ${Math.min(4, this.idx + 1)}/4 - ${Math.ceil(this.left)}s - ${dist}m - speed ${Math.abs(pb.speed).toFixed(1)} m/s - rival buoy ${Math.min(4, (this.rival?.idx ?? 0) + 1)}/4`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.playerBoat) { try { this.playerBoat.dispose(); } catch { /* gone */ } this.playerBoat = null; }
    if (this.rival?.boat) { try { this.rival.boat.dispose(); } catch { /* gone */ } }
    this.rival = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.buoys.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).harbourSpeedRun;
  }
}
