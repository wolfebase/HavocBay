import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

/**
 * S2629 - Sand Dune Carve: ride the face, do not bury the board.
 * A dune face eats speed: carving (A/D) bleeds momentum, so carve early for the
 * rings and run straight to rebuild speed. W rides the face faster, S brakes.
 * 4 rings pays PAY.job, 4 rings with speed kept above 8 m/s pays PAY.score.
 * Running off the face edge or stopping dead buries the board (-PAY.petty).
 * Open 09:00-18:00, PAY.petty entry, 4 minutes. Wind from game.weather pushes you.
 */

const CX = 2140, CZ = -890, GY = 39.2;
const TOP_Z = -928, FACE = 46, HALF_W = 13, CREST = 9.5, RUN_S = 240, NEAR = 300;
const RINGS: { s: number; lat: number }[] = [
  { s: 11, lat: -7 }, { s: 19, lat: 7 }, { s: 28, lat: -7 }, { s: 37, lat: 7 },
];
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), _c = new THREE.Color();

function faceY(s: number): number {
  const t = Math.max(0, Math.min(1, s / FACE));
  return GY + CREST * Math.pow(1 - t, 1.35) + Math.sin(t * 9.0) * 0.22 * (1 - t);
}

export class SandDuneCarve implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private runT = 0;
  private s = 0; private lat = 0; private latV = 0; private speed = 0;
  private nextRing = 0; private ringsHit = 0; private slow = false;
  private checkT = 0; private stillT = 0; private windX = 0; private windZ = 0; private windT = 0;
  private duneGeo: THREE.BufferGeometry | null = null;
  private boardGeo: THREE.BufferGeometry | null = null;
  private board = new THREE.Group();
  private ringsBatch: ReturnType<typeof inst.batch> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: -933, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).sandDuneCarve = this;
    this.group.name = 'sand-dune-carve';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildDune();
    this.buildBoard();
    this.buildProps();
    this.buildRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dunecarve', name: 'DUNE CARVE', glyph: 'D', bg: '#c98a3a',
        rows: () => [
          { t: 'Sand Dune Carve', s: this.running ? 'Ride live' : `Open 09:00-18:00 - entry ${PAY.petty} dollars`, c: '#ffd23f' },
          { t: 'Start a ride', s: this.running ? 'Riding now' : `4 rings pays ${PAY.job} dollars, fast pays ${PAY.score}`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private duneY(x: number, z: number): number {
    let y = faceY(z - TOP_Z);
    if (z < TOP_Z) y += Math.min(1.2, (TOP_Z - z) * 0.12);
    const edge = Math.abs(x - CX);
    if (edge > HALF_W) y -= (edge - HALF_W) * 1.35;
    y += Math.sin(x * 0.35 + z * 0.2) * 0.16;
    return y;
  }

  private buildDune() {
    const NX = 14, NZ = 24, x0 = CX - 15, z0 = -930, stepX = 30 / NX, stepZ = 54 / NZ;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const sand = new THREE.Color(0xd9b06a), dark = new THREE.Color(0xc08f4e), light = new THREE.Color(0xecca8a), tmp = new THREE.Color();
    for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++) {
      const x = x0 + i * stepX, z = z0 + j * stepZ, y = this.duneY(x, z);
      pos.push(x, y, z);
      const v = 0.5 + 0.5 * Math.sin(x * 1.7 + z * 2.3) * Math.sin(z * 0.9 - x * 0.4);
      tmp.copy(dark).lerp(light, v * 0.7).lerp(sand, 0.3);
      if (y > GY + CREST - 1) tmp.lerp(light, 0.4);
      col.push(tmp.r, tmp.g, tmp.b);
    }
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.duneGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 1 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.userData.hero = true;
    this.group.add(mesh);
  }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(0.38, 0.07, 1.25).toNonIndexed(); deck.translate(0, 0, 0); parts.push(deck);
    const tip = new THREE.BoxGeometry(0.34, 0.05, 0.3).toNonIndexed(); tip.translate(0, 0.02, 0.72); parts.push(tip);
    const pad = new THREE.BoxGeometry(0.3, 0.04, 0.5).toNonIndexed(); pad.translate(0, 0.06, -0.1); parts.push(pad);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.boardGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xff7a2a, roughness: 0.45 }));
    mesh.castShadow = false;
    this.board.add(mesh);
    this.board.name = 'sand-board';
    this.board.visible = false;
    this.group.add(this.board);
  }

  private buildProps() {
    const y = GY;
    props.add(this.group, 'gantry', { x: CX, y, z: -933, text: 'DUNE CARVE', color: 0xffb02a });
    props.add(this.group, 'stall', { x: CX - 10, y, z: -932, rotY: 0.25, text: 'DUNE BOARDS', color: 0xd98a2a });
    props.add(this.group, 'lamp', { x: CX + 11, y, z: -932 });
    props.add(this.group, 'floodlight', { x: CX - 13, y, z: -928, rotY: 0.5 });
    props.add(this.group, 'crates', { x: CX + 9, y, z: -934, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX - 6, y, z: -935, rotY: Math.PI / 2 });
  }

  private buildRings() {
    this.ringsBatch = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.6, 2.6, 2.6), color: 0xffd23f });
    for (let i = 0; i < 4; i++) {
      _p.set(CX + RINGS[i].lat, faceY(RINGS[i].s) + 1.15, TOP_Z + RINGS[i].s);
      _q.identity(); _s.set(1, 1, 1);
      _m.compose(_p, _q, _s);
      this.ringsBatch.setMatrixAt(i, _m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || this.disposed || !this.open()) return;
    const p = this.game.player;
    if (!p || p.vehicle || (this.game as any).dead) return;
    if (!charge(this.game, PAY.petty, 'dune carve entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true;
    this.runT = RUN_S; this.s = 0; this.lat = 0; this.latV = 0; this.speed = 5;
    this.nextRing = 0; this.ringsHit = 0; this.slow = false; this.checkT = 0; this.stillT = 0; this.windT = 0;
    for (let i = 0; i < 4; i++) { _c.setHex(0xffd23f); this.ringsBatch?.setColorAt(i, _c); }
    this.board.visible = true;
    this.placeBoard();
    this.game.bus.emit('mission', { kind: 'start', id: 'sand-dune-carve', text: 'Carve 4 rings down the face - keep speed above 8' });
    this.game.hud.toast('RIDE THE FACE', `4 rings in 4 minutes - carve bleeds speed, straight rebuilds it`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, TOP_Z) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.board.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'sand-dune-carve', text: 'Ride stopped' });
  }

  private endRun() { this.running = false; this.board.visible = false; this.setHud(''); }

  private bury() {
    this.endRun();
    const lost = takeUpTo(this.game, PAY.petty, 'board buried in the dune');
    this.game.hud.toast('BOARD BURIED', lost > 0 ? `-${lost} dollars - off the face` : 'Off the face - board buried');
    this.game.bus.emit('mission', { kind: 'fail', id: 'sand-dune-carve', text: 'Board buried' });
  }

  private finish() {
    this.endRun();
    if (this.ringsHit >= 4) {
      if (!this.slow) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'dune carve, speed kept' });
        this.game.hud.toast('SPEED KEPT!', `4 rings above 8 m/s - +${PAY.score} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sand-dune-carve', text: `4 rings, speed kept - +${PAY.score} dollars` });
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'dune carve complete' });
        this.game.hud.toast('FACE RIDDEN', `4 rings - +${PAY.job} dollars (speed dipped below 8)`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sand-dune-carve', text: `4 rings - +${PAY.job} dollars` });
      }
    } else {
      this.game.hud.toast('FACE DONE', `${this.ringsHit}/4 rings - no payout`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'sand-dune-carve', text: `${this.ringsHit}/4 rings` });
    }
  }

  private placeBoard() {
    const y = faceY(this.s);
    this.board.position.set(CX + this.lat, y + 0.12, TOP_Z + this.s);
    const dy = faceY(Math.min(FACE, this.s + 1)) - y;
    this.board.rotation.set(Math.atan2(-dy, 1), -this.latV * 0.08, -this.latV * 0.12);
    const p = this.game.player;
    p.position.set(CX + this.lat, y + 1, TOP_Z + this.s);
    p.facing = 0;
  }

  private sampleWind() {
    try {
      const w = (this.game as any).weather?.wind;
      if (w && typeof w.x === 'number') { this.windX = w.x; this.windZ = w.z; }
    } catch { /* no weather */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.running) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);

    const p = this.game.player;
    if (!this.running) {
      if (this.open() && p && !p.vehicle && !(this.game as any).dead && (p.position.x - CX) ** 2 + (p.position.z + 933) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'sand-dune-carve-start', x: CX, y: GY + 1, z: -933, r: 6, priority: 3,
          label: `Ride the dune face - ${PAY.petty} dollars entry, 4 rings pays ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud('DUNE CARVE - carve bleeds speed, straight rebuilds it');
      } else if (p && !p.vehicle && (p.position.x - CX) ** 2 + (p.position.z + 933) ** 2 < 49) {
        this.setHud('DUNE CARVE - open 09:00-18:00');
      } else this.setHud('');
      return;
    }

    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) {
      this.game.hud.toast('TIME UP', `${this.ringsHit}/4 rings`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'sand-dune-carve', text: 'Time up' });
      this.endRun(); return;
    }

    this.windT += d;
    if (this.windT >= 0.5) { this.windT = 0; this.sampleWind(); }

    const carve = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const stick = typeof this.game.input?.stickX === 'number' ? this.game.input.stickX : 0;
    const steer = carve !== 0 ? carve : Math.max(-1, Math.min(1, stick));
    const stickY = typeof this.game.input?.stickY === 'number' ? this.game.input.stickY : 0;
    const fwd = (typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyS', 'KeyW') : 0) + (stickY !== 0 ? stickY : 0);
    const f = Math.max(-1, Math.min(1, fwd));

    // Carving moves you sideways and eats speed; going straight lets the face rebuild it.
    const wantLatV = steer * 9;
    this.latV += (wantLatV - this.latV) * Math.min(1, d * 8);
    this.lat += this.latV * d + this.windX * 0.35 * d;
    let accel = 4.2 - this.speed * 0.16 + f * (f > 0 ? 3.0 : 6.0) + this.windZ * 0.3;
    accel -= Math.abs(this.latV) * 0.55 + Math.abs(steer) * 2.2;
    this.speed = Math.max(0, Math.min(16, this.speed + accel * d));
    this.s += this.speed * d;

    // Speed kept: judged 10 Hz, once you are past the drop-in.
    this.checkT += d;
    if (this.checkT >= 0.1) {
      this.checkT = 0;
      if (RUN_S - this.runT > 2 && this.speed < 8) this.slow = true;
    }

    if (Math.abs(this.lat) > HALF_W + 0.5) { this.bury(); return; }
    if (this.speed < 1.2) { this.stillT += d; if (this.stillT > 2.5) { this.bury(); return; } }
    else this.stillT = 0;

    if (this.nextRing < 4) {
      const r = RINGS[this.nextRing];
      if (Math.abs(this.s - r.s) < 2.4 && Math.abs(this.lat - r.lat) < 2.6) {
        this.ringsHit++; this.nextRing++;
        _c.setHex(0x3cdc5a); this.ringsBatch?.setColorAt(this.nextRing - 1, _c);
        this.game.hud.toast(`RING ${this.ringsHit}/4`, this.speed >= 8 ? 'Speed kept - on for the big payout' : 'Slow - big payout lost, keep carving early');
      } else if (this.s > r.s + 3) {
        this.nextRing++;
        _c.setHex(0xff5544); this.ringsBatch?.setColorAt(this.nextRing - 1, _c);
      }
    }

    this.placeBoard();
    if (this.s >= FACE) { this.finish(); return; }
    const elapsed = RUN_S - this.runT;
    this.setHud(elapsed < 8
      ? `CARVE ${this.ringsHit}/4 - A/D carve - W speed - S brake`
      : `CARVE ${this.ringsHit}/4 - ${Math.ceil(this.runT)}s - ${Math.round(this.speed)} m/s${this.slow ? ' - SLOW' : ''}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, rings: this.ringsHit, speed: Math.round(this.speed * 10) / 10, slow: this.slow, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.runT)), x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.board.visible = false;
    this.ringsBatch?.dispose(); this.ringsBatch = null;
    this.duneGeo?.dispose(); this.duneGeo = null;
    this.boardGeo?.dispose(); this.boardGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sandDuneCarve;
  }
}
