import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// S844 - Surf School Ladder: pop up, ride, wipe out.
// Surf school at (302, -226) on the pavement east of street x=328, 08:00-18:00. Hold 1 s to ride each of 5 wave
// lanes in order (one blip, hoop batch), each pays PAY.petty. A wipeout
// (35%, guaranteed on lane 3) needs a hold to paddle back within 12 s or
// the lane is lost; a barrel ride (20%) pays double. Clearing all 5 in
// 3 minutes pays PAY.score and raises stamina via game.skills (award/gain
// when exposed, else field bump + toast). Reads game.feature('SurfSchoolShift')
// debug with ?. and game.weather cur.rain / raining for flavour + poll.
const CX = 302, CZ = -226;
const NEAR = 300, OPEN = 8, CLOSE = 18, DURATION = 180, HOLD = 1;
const LANES = 5, WIPE_CHANCE = 0.35, BARREL_CHANCE = 0.2, WIPE_WINDOW = 12;
const NAMES = ['FOAM LINE', 'SIDE WASH', 'BREAK ZONE', 'OUTSIDE PEAK', 'BIG ONE'];
const REL: [number, number][] = [[0, 0], [-4, 9], [4, 18], [8, 27], [8, 36]];
const LANES_DONE = 2; // guaranteed wipeout lane index (0-based) so every run shows one

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(g.index ? g.toNonIndexed() : g, hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}

export class SurfSchoolLadder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private hoops!: InstBatch;
  private beam!: InstHandle;
  private homeRing!: InstHandle;
  private board!: THREE.Mesh;
  private boardMat = mats.unique({ color: 0xff5a3a, roughness: 0.4, emissive: 0xff5a3a, emissiveIntensity: 0.3 });
  private blip: Blip = { x: CX, z: CZ, color: '#14a8a0', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private lane = 0;
  private timeLeft = 0;
  private wiped = false;
  private wipeTimer = 0;
  private rode = 0;
  private lost = 0;
  private barrels = 0;
  private wins = 0;
  private pollAcc = 0;
  private prevShiftActive = false;
  private peds: CharacterModel[] = [];
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).surfSchoolLadder = this;
    this.group.name = 'surf-school-ladder';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hoops = inst.batch('hoop', LANES, { owner: this.group, base: new THREE.Matrix4().makeScale(2.8, 2.8, 2.8) });
    this.hoops.visible = false;
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.7, sy: 12, sz: 0.7, color: 0x14a8a0, owner: this.group, visible: false });
    this.homeRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x14a8a0, owner: this.group });
    this.board = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 2.3), this.boardMat);
    this.board.name = 'ladder-board'; this.board.castShadow = false; this.board.visible = false;
    this.group.add(this.board);
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-ladder'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'surf-ladder', name: 'SURF LADDER', glyph: 'S', bg: '#0e6a7a',
        rows: () => [
          { t: 'Surf School Ladder', s: this.active ? `Lane ${this.lane + 1}/${LANES} - ${Math.ceil(this.timeLeft)}s left` : `08:00-18:00 at ${CX}, ${CZ} - finish pays ${PAY.score} dollars`, c: '#7fd8e8' },
          { t: 'Start a ladder run', s: this.active ? 'Run live' : `5 lanes, 3 minutes, each ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPeds();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private shiftActive(): boolean {
    try { const d = this.game.feature('SurfSchoolShift')?.debug?.() as { active?: unknown } | undefined; return d?.active === true; } catch { return false; }
  }
  private raining(): boolean {
    try {
      const w = (this.game as any).weather as { raining?: boolean; cur?: { rain?: number } } | undefined;
      return w?.raining === true || (w?.cur?.rain ?? 0) > 0.3;
    } catch { return false; }
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-surf-ladder') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-surf-ladder', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }
  private gainStamina(n: number) {
    const sk = (this.game as any).skills as { award?: unknown; gain?: unknown; stamina?: number } | undefined;
    try {
      if (sk && typeof sk.award === 'function') { (sk.award as (k: string, v: number) => void).call(sk, 'stamina', n); return; }
      if (sk && typeof sk.gain === 'function') { (sk.gain as (k: string, v: number) => void).call(sk, 'stamina', n); return; }
      if (sk && typeof sk.stamina === 'number') {
        const before = sk.stamina; sk.stamina = Math.min(100, before + n);
        this.game.hud.toast('STAMINA SKILL UP', `Stamina ${before} to ${sk.stamina}`);
      }
    } catch { /* toast only */ }
  }

  private build() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const CREAM = 0xefe4cc, SEA = 0x3f7a6b, SEA_D = 0x2c5a4e, WALNUT = 0x6b4a33, GLASS = 0x2a3a44;
    // Round-nosed camper van, nose to the street (north, -z).
    parts.push(box(2.2, 1.5, 4.6, CX, gy + 1.15, CZ, CREAM)); // upper cream body
    parts.push(box(2.3, 0.85, 4.8, CX, gy + 0.55, CZ, SEA)); // sea-green skirt
    const nose = new THREE.SphereGeometry(1.1, 12, 8);
    nose.scale(1, 0.62, 0.62); nose.translate(CX, gy + 1.05, CZ - 2.55);
    parts.push(part(nose.toNonIndexed(), 0, 0, 0, CREAM));
    const grill = new THREE.SphereGeometry(0.55, 8, 6);
    grill.scale(1, 0.7, 0.4); grill.translate(CX, gy + 0.7, CZ - 2.95);
    parts.push(part(grill.toNonIndexed(), 0, 0, 0, SEA_D));
    // windows, side door, roof vent
    for (const dx of [-0.55, 0.55]) parts.push(box(0.9, 0.55, 0.06, CX + dx, gy + 1.45, CZ - 2.45, GLASS));
    parts.push(box(0.06, 0.9, 0.9, CX + 1.13, gy + 1.15, CZ + 0.4, GLASS));
    parts.push(box(0.06, 1.1, 0.8, CX + 1.13, gy + 1.0, CZ - 1.3, WALNUT));
    parts.push(box(1.2, 0.14, 1.2, CX, gy + 1.98, CZ + 0.2, SEA_D));
    // wheels
    for (const [dx, dz] of [[-1.1, -1.5], [1.1, -1.5], [-1.1, 1.5], [1.1, 1.5]] as const) {
      const w = new THREE.CylinderGeometry(0.38, 0.38, 0.24, 12);
      w.rotateZ(Math.PI / 2); w.translate(CX + dx, gy + 0.38, CZ + dz);
      parts.push(part(w.toNonIndexed(), 0, 0, 0, 0x22242a));
    }
    // awning out over the south side, striped
    for (let i = 0; i < 5; i++) parts.push(box(0.7, 0.05, 2.4, CX + 1.9 + i * 0.55, gy + 1.85 - i * 0.14, CZ + 0.2, i % 2 ? CREAM : 0xc8322f));
    // five shaped boards: three on the roof, two leaning on the side
    const boardCols = [0xff5a3a, 0x35c1c9, 0xffd23f, 0xf15bb5, 0x3f7a6b];
    const boardAt = (x: number, y: number, z: number, rx: number, rz: number, col: number) => {
      const b = new THREE.BoxGeometry(0.55, 0.05, 2.2); b.rotateX(rx); b.rotateZ(rz); b.translate(x, y, z);
      parts.push(part(b.toNonIndexed(), 0, 0, 0, col));
      const noseB = new THREE.SphereGeometry(0.27, 8, 6); noseB.scale(1, 0.09, 1); noseB.rotateX(rx); noseB.rotateZ(rz);
      // nose at the +z end of the board: approximate with a flat disc at the end
      noseB.translate(x, y, z + 1.1); parts.push(part(noseB.toNonIndexed(), 0, 0, 0, col));
      const stripe = new THREE.BoxGeometry(0.57, 0.02, 0.35); stripe.rotateX(rx); stripe.rotateZ(rz); stripe.translate(x, y + 0.04, z);
      parts.push(part(stripe.toNonIndexed(), 0, 0, 0, 0xefe4cc));
    };
    boardAt(CX - 0.6, gy + 2.15, CZ - 0.9, 0, 0.06, boardCols[0]);
    boardAt(CX + 0.1, gy + 2.2, CZ - 0.9, 0, -0.05, boardCols[1]);
    boardAt(CX + 0.8, gy + 2.15, CZ - 0.9, 0, 0.04, boardCols[2]);
    boardAt(CX + 1.35, gy + 1.1, CZ + 1.6, 0.15, 0, boardCols[3]);
    boardAt(CX + 1.35, gy + 1.1, CZ - 0.9, -0.15, 0, boardCols[4]);
    // skateboard ramp: bent plywood 4 m long, lip at the top
    parts.push(box(1.6, 0.08, 2.4, CX - 3.2, gy + 0.45, CZ + 1.2, WALNUT));
    parts.push(box(1.6, 0.08, 2.0, CX - 3.2, gy + 1.05, CZ - 0.6, WALNUT));
    parts.push(box(1.7, 0.5, 0.12, CX - 3.2, gy + 1.25, CZ - 1.55, 0x8a6a42));
    parts.push(box(1.6, 0.08, 4.4, CX - 3.2, gy + 0.06, CZ + 0.6, 0x5a3f26));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.name = 'surf-ladder-van'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnPeds() {
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('beach', i % 2 === 1, () => 0.25 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(CX - 5 + i * 3, this.ground(CX - 5 + i * 3, CZ + 2.5), CZ + 2.5);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private lanePos(i: number) { const r = REL[i]; return { x: CX + r[0], z: CZ + r[1] }; }

  private refreshHoops() {
    for (let i = 0; i < LANES; i++) {
      const g = this.lanePos(i);
      this._v.set(g.x, this.ground(g.x, g.z) + 1.4, g.z);
      this._m.compose(this._v, this._q.identity(), this._s);
      this.hoops.setMatrixAt(i, this._m);
      this.hoops.setColorAt(i, this._c.setHex(i < this.lane ? 0x3cdc5a : i === this.lane ? (this.wiped ? 0xff4444 : 0xffd23f) : 0x8a8f96));
    }
    const cur = this.active ? this.lanePos(this.lane) : null;
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = this.wiped ? '#ff4444' : '#ffd23f'; this.blip.size = 10;
      this.beam.set(cur.x, this.ground(cur.x, cur.z), cur.z, 1); this.beam.setVisible(true);
      const rider = this.peds[0];
      if (rider) { rider.object.position.set(cur.x, this.ground(cur.x, cur.z), cur.z + 1.6); rider.object.rotation.z = this.wiped ? 0.5 : 0; rider.object.visible = true; }
      this.board.position.set(cur.x + 1.2, this.ground(cur.x, cur.z) + 0.15 + Math.sin(this.game.time * 2) * 0.05, cur.z);
      this.board.rotation.set(0, this.wiped ? 0.7 : 0.2, 0); this.board.visible = true;
    } else {
      this.beam.setVisible(false); this.board.visible = false;
      for (const p of this.peds) p.object.visible = false;
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('SURF LADDER', 'Go to the beach first'); return; }
    if (!this.isOpen()) { this.game.hud.toast('SURF LADDER', `Beach runs ${OPEN}:00-${CLOSE}:00`); return; }
    if (this.shiftActive()) { this.game.hud.toast('LESSON BLOCK RUNNING', 'Finish the surf shift first'); return; }
    this.active = true; this.lane = 0; this.timeLeft = DURATION; this.wiped = false;
    this.rode = 0; this.lost = 0; this.barrels = 0;
    this.hoops.visible = true; this.refreshHoops();
    this.game.bus.emit('mission', { kind: 'start', id: 'surf-school-ladder', text: `Ride 5 wave lanes in 3 minutes${this.raining() ? ' - rough water, watch for wipeouts' : ''}` });
    this.game.hud.toast('SURF LADDER', `5 lanes - hold 1 s at each, finish pays ${PAY.score} dollars - stamina up`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private ride() {
    if (!this.active || this.wiped) return;
    if (this.lane === LANES_DONE || Math.random() < WIPE_CHANCE) {
      this.wiped = true; this.wipeTimer = WIPE_WINDOW;
      this.game.hud.toast('WIPEOUT!', `Dumped on lane ${this.lane + 1} - hold to paddle back within ${WIPE_WINDOW} seconds or lose the lane`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
      this.refreshHoops();
      return;
    }
    this.payLane(Math.random() < BARREL_CHANCE, false);
  }

  private paddleBack() {
    if (!this.active || !this.wiped) return;
    this.payLane(Math.random() < BARREL_CHANCE, true);
  }

  private payLane(barrel: boolean, paddled: boolean) {
    const pay = barrel ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'surf ladder lane' });
    this.rode++;
    if (barrel) this.barrels++;
    this.gainStamina(1);
    this.game.hud.toast(`LANE ${this.lane + 1}/${LANES} RIDDEN`, `${paddled ? 'Paddled back - ' : ''}${barrel ? 'BARREL RIDE! Double pay - ' : ''}+${pay} dollars, stamina +1`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.wiped = false;
    this.advance();
  }

  private loseLane() {
    this.lost++;
    this.game.hud.toast(`LANE ${this.lane + 1}/${LANES} LOST`, 'Washed past the break - next lane');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    this.wiped = false;
    this.advance();
  }

  private advance() {
    this.lane++;
    if (this.lane >= LANES) { this.finish(true); return; }
    this.refreshHoops();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'surf ladder complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'surf-school-ladder', text: `All 5 lanes: ${this.rode} ridden, ${this.barrels} barrels - +${PAY.score} dollars` });
      this.game.hud.toast('LADDER COMPLETE!', `+${PAY.score} dollars - stamina up - ${this.barrels} barrel${this.barrels === 1 ? '' : 's'}`);
      this.gainStamina(2);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'surf-school-ladder', text: `Run over: ${this.rode}/5 lanes, ${this.lost} lost` });
      this.game.hud.toast('RUN OVER', `${this.rode}/5 lanes banked, ${this.lost} lost - lane cash kept`);
    }
    this.end(ok);
  }

  private end(ok = false, why = '') {
    if (!this.active) { if (why) this.game.hud.toast('SURF LADDER', why); return; }
    this.active = false; this.wiped = false;
    this.hoops.visible = false; this.refreshHoops();
    this.setHud('');
    if (!ok && why) this.game.hud.toast('RUN OVER', why);
  }

  private poll() {
    const s = this.shiftActive();
    if (s !== this.prevShiftActive) this.prevShiftActive = s;
    if (this.active && !this.isOpen()) { this.game.hud.toast('BEACH CLOSED', 'Hours over - ladder run ends'); this.finish(false); }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.visible = camNear || this.active;
    this.group.visible = this.visible;
    this.pollAcc += dt;
    if (this.pollAcc >= 1) { this.pollAcc = 0; this.poll(); }
    const p = this.game.player.position;
    this.homeRing.setVisible(camNear && !this.active);
    if (camNear && !this.active) this.homeRing.set(CX, this.ground(CX, CZ) + 0.08, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      if (camNear && this.isOpen() && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'surf-ladder-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start surf ladder - 5 lanes, 3 minutes, finish pays ${PAY.score} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? (this.isOpen()
        ? `SURF LADDER - 5 lanes, each ${PAY.petty} dollars (barrel double), finish ${PAY.score} dollars - runs won ${this.wins}${this.raining() ? ' - rough water' : ''}`
        : `SURF LADDER - closed, runs ${String(OPEN).padStart(2, '0')}:00-${String(CLOSE).padStart(2, '0')}:00`) : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'surf-school-ladder', text: `Time up on lane ${this.lane + 1}/5` }); this.finish(false); return; }
    if (this.wiped) {
      this.wipeTimer -= dt;
      if (this.wipeTimer <= 0) this.loseLane();
      if (!this.active) return;
    }
    this.game.frameBlips.push(this.blip);
    const lp = this.lanePos(this.lane);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - lp.x) ** 2 + (p.z - lp.z) ** 2 < 20.25) {
      if (this.wiped) {
        (this.game as any).interact?.offer({
          id: `surf-ladder-paddle-${this.lane}`, x: lp.x, y: 1, z: lp.z, r: 4.5, priority: 6, hold: HOLD,
          label: `Paddle back - hold to work (+${PAY.petty} dollars, ${Math.ceil(this.wipeTimer)}s)`,
          act: () => this.paddleBack(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: `surf-ladder-ride-${this.lane}`, x: lp.x, y: 1, z: lp.z, r: 4.5, priority: 5, hold: HOLD,
          label: `Ride lane ${this.lane + 1}/${LANES} ${NAMES[this.lane]} - hold to pop up, +${PAY.petty} dollars`,
          act: () => this.ride(),
        });
      }
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      for (const m of this.peds) if (m.object.visible) { try { m.update(dt); } catch { /* not ready */ } }
      if (this.board.visible) this.board.position.y = this.ground(lp.x, lp.z) + 0.15 + Math.sin(this.game.time * 2) * 0.05;
    }
    const mmss = `${Math.floor(this.timeLeft / 60)}:${String(Math.floor(this.timeLeft % 60)).padStart(2, '0')}`;
    this.setHud(this.wiped
      ? `LANE ${this.lane + 1}/${LANES} - WIPEOUT! Paddle back now (${Math.ceil(this.wipeTimer)}s) - ${Math.round(Math.hypot(p.x - lp.x, p.z - lp.z))}m`
      : `LANE ${this.lane + 1}/${LANES} ${NAMES[this.lane]} - ${Math.round(Math.hypot(p.x - lp.x, p.z - lp.z))}m - ${mmss} left - ridden ${this.rode}, lost ${this.lost}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, lane: this.lane, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      wiped: this.wiped, rode: this.rode, lost: this.lost, barrels: this.barrels, wins: this.wins, open: this.isOpen(),
      raining: this.raining(), shiftActive: this.prevShiftActive, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.hoops.dispose(); this.beam.remove(); this.homeRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.boardMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).surfSchoolLadder;
  }
}
