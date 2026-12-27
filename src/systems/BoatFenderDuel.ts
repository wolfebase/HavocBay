/**
 * S1639 Boat Fender Duel - push the rival, not the shore.
 * Shore arena centred (540, 580), 10:00-18:00: the stall, gantry and people
 * stand on dry sand on the north side, the duel itself runs on the real sea
 * to the south (+z). Heights come from game.city.heightAt / waterLevel.
 * One vehicleOk offer starts a 4-minute
 * duel: angle decides everything. A fendered bow (the orange bar at the front)
 * bounces off with no damage; a bare side or stern takes the hit. Ram
 * fender-first to push the rival (each clean fender push pays PAY.job) and
 * herd it into the shallows (PAY.gig); turn bow-first when the rival charges
 * so its fender bounces off yours. Speed above a closing threshold barely
 * matters - heading alignment does. Beaching yourself on the rocks costs 10 s
 * and +10 heat. game.feature('Boats') is probed first: if the player is in a
 * real boat its position drives the duel, otherwise a local boat (W/S + A/D,
 * phone stick via the same input axis) is used. No spawn API exists, so the
 * rival is always a local mesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 540, CZ = 618;
const NEAR = 300;
const BAY_R = 20, WALL_R = 22.5;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const PUSH_R = 4.6, CONTACT_R = 6;
const SHALLOW_X = 552, SHALLOW_Z = 628, SHALLOW_R = 7.5;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
interface BoatState { x: number; z: number; h: number; vx: number; vz: number; speed: number }

export class BoatFenderDuel implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rocks: InstBatch | null = null;
  private shallowRing: InstHandle | null = null;
  private shallowDisc: InstHandle | null = null;
  private playerBoat: THREE.Group | null = null;
  private rivalBoat: THREE.Group | null = null;
  private watchers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a8a', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private elapsed = 0;
  private pollT = 0;
  private paidContact = false;
  private beachGrace = 0;
  private pushes = 0;
  private fenderBounces = 0;
  private hullHits = 0;
  private playerHp = 100;
  private rivalHp = 100;
  private hitT = 0;
  private rAttackT = 0;
  private wins = 0;
  private mode: 'local' | 'real' = 'local';
  private player: BoatState = { x: CX - 10, z: CZ, h: Math.PI / 2, vx: 0, vz: 0, speed: 0 };
  private rival: BoatState = { x: CX + 10, z: CZ, h: -Math.PI / 2, vx: 0, vz: 0, speed: 4 };
  private rJukeT = 0;
  private rJukeSide = 1;
  private impX = 0;
  private impZ = 0;
  private prevRealX = 0; private prevRealZ = 0; private realSpeed = 0;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).boatFenderDuel = this;
    this.group.name = 'boat-fender-duel';
    this.dyn.name = 'boat-fender-duel-dyn';
    this.buildStatic();
    this.playerBoat = this.makeBoat(0xffd23f, 0x1d6fb8);
    this.rivalBoat = this.makeBoat(0xe23b2e, 0x22303c);
    this.dyn.add(this.playerBoat, this.rivalBoat);
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.shallowRing = inst.add('ring', { x: SHALLOW_X, y: this.gy(SHALLOW_X, SHALLOW_Z) + 0.07, z: SHALLOW_Z, scale: SHALLOW_R, color: 0x3cdc5a, owner: this.dyn });
    this.shallowDisc = inst.add('disc', { x: SHALLOW_X, y: this.gy(SHALLOW_X, SHALLOW_Z) + 0.06, z: SHALLOW_Z, scale: SHALLOW_R, color: 0xe8c766, owner: this.dyn });
    this.rocks = inst.batch('cone', 12, { owner: this.dyn });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const rx = CX + Math.cos(a) * 23, rz = CZ + Math.sin(a) * 23;
      this._m.makeScale(1.6, 2.2, 1.6); this._m.setPosition(rx, this.gy(rx, rz) + 0.1, rz);
      this.rocks.setMatrixAt(i, this._m);
      this.rocks.setColorAt(i, this._c.setHex(i % 2 ? 0x6b6f76 : 0x8a8f96));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'boat-fender-duel', name: 'FENDER DUEL', glyph: 'F', bg: '#2a7fb8',
        rows: () => [
          { t: 'Boat Fender Duel', s: this.state === 'active' ? `${this.pushes} pushes - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, herd the rival into the shallows`, c: '#ffd23f' },
          { t: 'Start a duel', s: this.state === 'active' ? 'Duel live' : `Shallows pay ${PAY.gig} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      pushes: this.pushes, wins: this.wins,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      playerHp: Math.round(this.playerHp), rivalHp: Math.round(this.rivalHp),
      fenderBounces: this.fenderBounces, hullHits: this.hullHits,
      mode: this.mode, hoursOpen: this.hoursOpen(),
      boatsFeature: !!this.game.feature('Boats'),
      playerX: Math.round(this.player.x), playerZ: Math.round(this.player.z),
      rivalX: Math.round(this.rival.x), rivalZ: Math.round(this.rival.z),
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* city not ready */ }
    return 0;
  }
  private wy(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* no water table */ }
    return -0.6;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStatic() {
    // No painted water/sand sheets: the duel runs on the real sea south of
    // the shore, so only floating buoys are merged here.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) { // buoys around the arena edge
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const bx = CX + Math.cos(a) * 19, bz = CZ + Math.sin(a) * 19;
      parts.push(part(new THREE.SphereGeometry(0.45, 8, 6), bx, this.wy(bx, bz) + 0.35, bz, i % 2 ? 0xff5a3c : 0xffd23f));
    }
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85 }));
    // Shore dressing on dry ground, north of the waterline (z < CZ - 27).
    props.add(this.group, 'stall', { x: CX - 7, y: this.gy(CX - 7, CZ - 31), z: CZ - 31, text: 'FENDER DUEL', color: 0xff5a8a });
    props.add(this.group, 'gantry', { x: CX, y: this.gy(CX, CZ - 37), z: CZ - 37, text: 'FENDER DUEL', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX + 14, y: this.gy(CX + 14, CZ - 32) + 4.2, z: CZ - 32, rotY: Math.PI, text: 'PUSH', color: 0xff5a8a });
    props.add(this.group, 'cones', { x: CX - 12, y: this.gy(CX - 12, CZ - 36), z: CZ - 36, rotY: 0.3, color: 0xff7a2a });
    props.add(this.group, 'crates', { x: CX - 18, y: this.gy(CX - 18, CZ - 30), z: CZ - 30, rotY: -0.4, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: CX + 18, y: this.gy(CX + 18, CZ - 30), z: CZ - 30, rotY: 0.5, color: 0xc0392b });
    props.add(this.group, 'lamp', { x: CX + 16, y: this.gy(CX + 16, CZ - 35), z: CZ - 35 });
    // Spectators on dry sand by the stall, facing the sea (+z).
    const spots: [number, number, number][] = [[CX - 4, CZ - 29, 0.1], [CX + 2, CZ - 28, -0.15], [CX + 5, CZ - 31, 0.2]];
    for (let i = 0; i < spots.length; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.11));
        m.object.position.set(spots[i][0], this.gy(spots[i][0], spots[i][1]), spots[i][1]);
        m.object.rotation.y = spots[i][2];
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.watchers.push(m);
      } catch { /* people are dressing only */ }
    }
  }

  private makeBoat(hull: number, trim: number): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(2.2, 0.55, 5.2), 0, 0.25, 0, hull));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.35, 1.2), 0, 0.55, -0.6, 0xffffff, 0, 0, 0.5)); // bow wedge trim
    parts.push(part(new THREE.BoxGeometry(1.7, 0.8, 2.0), 0, 0.8, -0.5, trim)); // cabin
    parts.push(part(new THREE.BoxGeometry(1.5, 0.35, 1.4), 0, 1.3, -0.5, 0xf2e9d8));
    parts.push(part(new THREE.BoxGeometry(2.3, 0.18, 0.5), 0, 0.5, 2.4, 0xffffff)); // fender bar
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 1.6, 6), 0, 1.1, -0.5, 0x39434e)); // mast
    parts.push(part(new THREE.BoxGeometry(1.0, 0.6, 0.08), 0, 1.55, -0.5, hull));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
      mesh.castShadow = false;
      g.add(mesh);
    } else {
      const fallback = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.6, 5.2), mats.std({ color: hull }));
      this.geos.push(fallback.geometry); fallback.castShadow = false; g.add(fallback);
    }
    const strip = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.12, 5.3), mats.basic({ color: 0xffd23f }));
    strip.position.y = 0.42; strip.castShadow = false; g.add(strip);
    // Fendered bow: orange bar + two round fenders at +z (the heading). Bare = side / stern.
    const fenderMat = mats.basic({ color: 0xff8c1a });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.34, 0.45), fenderMat);
    bar.position.set(0, 0.42, 2.72); bar.castShadow = false; this.geos.push(bar.geometry); g.add(bar);
    for (const sx of [-1.1, 1.1]) {
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.3, 10), fenderMat);
      tyre.rotation.z = Math.PI / 2; tyre.position.set(sx, 0.42, 2.55); tyre.castShadow = false;
      this.geos.push(tyre.geometry); g.add(tyre);
    }
    return g;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private realBoat(): { x: number; y: number; z: number; yaw?: number } | null {
    try {
      const b = (this.game as any).boating ?? (this.game as any).boats?.active ?? (this.game as any).feature('Boats')?.active;
      if (b && typeof b.position?.x === 'number') return b;
    } catch { /* boats not streamed in */ }
    return null;
  }

  private start() {
    if (this.state === 'active' || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SHORE CLOSED', `Fender duels run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const rb = this.realBoat();
    this.mode = rb ? 'real' : 'local';
    this.state = 'active';
    this.timeLeft = DURATION; this.elapsed = 0; this.pollT = 0; this.pushes = 0;
    this.playerHp = 100; this.rivalHp = 100; this.hitT = 0; this.rAttackT = 0;
    this.fenderBounces = 0; this.hullHits = 0;
    this.paidContact = false; this.beachGrace = 3; this.rJukeT = 0; this.impX = 0; this.impZ = 0;
    if (this.mode === 'real' && rb) {
      this.prevRealX = rb.x; this.prevRealZ = rb.z;
      this.player.x = rb.x; this.player.z = rb.z; this.player.h = rb.yaw ?? 0;
      this.player.vx = 0; this.player.vz = 0; this.player.speed = 0;
    } else {
      this.player = { x: CX - 10, z: CZ, h: Math.PI / 2, vx: 0, vz: 0, speed: 0 };
    }
    this.rival = { x: CX + 10, z: CZ, h: -Math.PI / 2, vx: 0, vz: 0, speed: 4 };
    if (this.playerBoat) this.playerBoat.visible = this.mode === 'local';
    this.game.bus.emit('mission', { kind: 'start', id: 'boat-fender-duel', text: 'Push the rival boat into the shallows - do not beach yourself' });
    this.game.hud.toast('FENDER DUEL!', this.mode === 'real' ? 'Ram the rival gently - herd it into the green shallows' : 'W/S throttle, A/D rudder - herd the rival into the green shallows');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(ok: boolean, why: string) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (this.playerBoat) this.playerBoat.visible = true;
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fender duel shallows' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'boat-fender-duel' });
      this.game.hud.toast('SHALLOWS!', `Rival grounded - +${PAY.gig} dollars (${this.pushes} pushes)`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'boat-fender-duel' });
      this.game.hud.toast('DUEL OVER', why);
    }
    this.setHud('');
  }

  private beachPlayer() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* wanted not ready */ }
    this.beachGrace = 4;
    this.game.hud.toast('BEACHED!', '-10 seconds and +10 heat - watch the rocks');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.mode === 'local') {
      this.player = { x: CX - 10, z: CZ, h: Math.PI / 2, vx: 0, vz: 0, speed: 0 };
    }
    if (this.timeLeft <= 0) this.finish(false, 'Beached out of time');
  }

  private syncBoat(mesh: THREE.Group | null, b: BoatState, t: number) {
    if (!mesh) return;
    mesh.position.set(b.x, Math.max(this.gy(b.x, b.z), this.wy(b.x, b.z)) + 0.12 + Math.sin(t * 2.1 + b.x * 0.4) * 0.07, b.z);
    mesh.rotation.set(Math.sin(t * 1.7 + b.x) * 0.03, b.h, 0);
  }

  private stepPlayer(d: number) {
    if (this.mode === 'real') {
      const rb = this.realBoat();
      if (!rb) { this.mode = 'local'; this.player = { x: CX - 10, z: CZ, h: Math.PI / 2, vx: 0, vz: 0, speed: 0 }; if (this.playerBoat) this.playerBoat.visible = true; return; }
      this.player.x = rb.x; this.player.z = rb.z; this.player.h = rb.yaw ?? this.player.h;
      this.realSpeed = Math.hypot(rb.x - this.prevRealX, rb.z - this.prevRealZ) / Math.max(d, 0.001);
      this.prevRealX = rb.x; this.prevRealZ = rb.z;
      this.player.speed = this.realSpeed;
      return;
    }
    const thr = this.game.input.axis('KeyS', 'KeyW');
    const steer = this.game.input.axis('KeyA', 'KeyD');
    this.player.speed += (thr * 8 - this.player.speed * 0.55) * d * (thr !== 0 ? 1 : 1);
    this.player.speed = Math.max(-3, Math.min(8.5, this.player.speed));
    if (Math.abs(this.player.speed) > 0.2) this.player.h += steer * 1.5 * Math.min(1, Math.abs(this.player.speed) / 4) * Math.sign(this.player.speed) * d;
    this.player.x += Math.sin(this.player.h) * this.player.speed * d;
    this.player.z += Math.cos(this.player.h) * this.player.speed * d;
  }

  private stepRival(d: number) {
    const r = this.rival;
    const dx = r.x - this.player.x, dz = r.z - this.player.z;
    const dist = Math.max(0.01, Math.hypot(dx, dz));
    let want = Math.atan2(dx, dz); // flee
    const ox = r.x - CX, oz = r.z - CZ;
    const od = Math.hypot(ox, oz);
    if (od > 18) want = Math.atan2(-ox, -oz); // stay in the bay
    this.rJukeT -= d; this.rAttackT -= d;
    if (dist < 7 && this.rJukeT <= 0) { this.rJukeT = 2.2; this.rJukeSide = -this.rJukeSide; }
    if (dist < 11 && dist > 4.5 && this.rAttackT <= 0 && this.rJukeT > 1.6 && Math.random() < d * 1.2) {
      this.rAttackT = 1.3; // charge bow-first: present the fender, make the player dodge bow-first
    }
    if (this.rAttackT > 0) want = Math.atan2(dx, dz); // bow at the player
    else if (dist < 7) want += this.rJukeSide * 0.9; // dodge sideways
    const off = angDiff(want, r.h);
    r.h += off * Math.min(1, d * 3.2);
    const chased = dist < 16;
    const targetSpeed = chased ? 4 + Math.min(2.2, (16 - dist) * 0.25) + (this.elapsed > 120 ? 0.7 : 0) : 2.2;
    r.speed += (targetSpeed - r.speed) * Math.min(1, d * 1.4);
    r.vx = Math.sin(r.h) * r.speed + this.impX; r.vz = Math.cos(r.h) * r.speed + this.impZ;
    this.impX *= Math.max(0, 1 - d * 1.8); this.impZ *= Math.max(0, 1 - d * 1.8);
    r.x += r.vx * d; r.z += r.vz * d;
    if (od > 21) { r.x = CX + (ox / od) * 21; r.z = CZ + (oz / od) * 21; }
  }

  // Local fwd comp of the contact point for a boat: >1.1 = fendered bow, else bare side/stern.
  private faceFwd(b: BoatState, mx: number, mz: number): number {
    const rx = mx - b.x, rz = mz - b.z;
    return rx * Math.sin(b.h) + rz * Math.cos(b.h);
  }

  private contact() {
    const dx = this.rival.x - this.player.x, dz = this.rival.z - this.player.z;
    const dist = Math.hypot(dx, dz);
    if (dist > PUSH_R || dist < 0.01) return;
    const nx = dx / dist, nz = dz / dist;
    const mx = (this.rival.x + this.player.x) / 2, mz = (this.rival.z + this.player.z) / 2;
    const pBow = this.faceFwd(this.player, mx, mz) > 1.1;
    const rBow = this.faceFwd(this.rival, mx, mz) > 1.1;
    // Separate the hulls every frame so they never interpenetrate.
    const over = PUSH_R + 0.25 - dist;
    this.rival.x += nx * over * 0.6; this.rival.z += nz * over * 0.6;
    if (this.mode === 'local') { this.player.x -= nx * over * 0.4; this.player.z -= nz * over * 0.4; }
    if (this.hitT > 0) return;
    const pvx = Math.sin(this.player.h) * this.player.speed, pvz = Math.cos(this.player.h) * this.player.speed;
    const closing = -((this.rival.vx - pvx) * nx + (this.rival.vz - pvz) * nz);
    if (closing < 1.0) return; // drifting together: no hit, angle must be earned at speed
    this.hitT = 0.45;
    // Angle, not speed: alignment squared dominates, closing speed is capped.
    const pAlign = Math.max(0, Math.sin(this.player.h) * nx + Math.cos(this.player.h) * nz);
    const rAlign = Math.max(0, -Math.sin(this.rival.h) * nx - Math.cos(this.rival.h) * nz);
    const spd = Math.min(1, closing / 5);
    const align = Math.max(pAlign, rAlign);
    const clean = pBow || rBow; // a fendered bow on either hull absorbs the hit
    if (!pBow) this.playerHp -= (6 + 12 * align * align) * (0.4 + 0.6 * spd);
    if (!rBow) this.rivalHp -= (6 + 12 * align * align) * (0.4 + 0.6 * spd);
    if (pBow && pAlign > 0.3) { // fender-first ram: push from angle, pay once per hit
      this.impX += nx * (3.0 + 3.5 * pAlign * pAlign); this.impZ += nz * (3.0 + 3.5 * pAlign * pAlign);
      this.pushes++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fender duel push' });
      this.game.hud.toast(`FENDER PUSH x${this.pushes}`, `+${PAY.job} dollars - angle, not speed`);
    } else if (rBow && rAlign > 0.3) { // rival fendered charge: player bounces, no hull damage from its bow
      this.impX -= nx * 1.2; this.impZ -= nz * 1.2;
      if (this.mode === 'local') this.player.speed *= 0.5;
    } else if (!pBow && pAlign > 0.3) { // bare bow/side ram: weak push, attacker rebounds
      this.impX += nx * (1.2 + 1.2 * pAlign * pAlign); this.impZ += nz * (1.2 + 1.2 * pAlign * pAlign);
      if (this.mode === 'local') this.player.speed = -Math.abs(this.player.speed) * 0.35;
    }
    if (clean) {
      this.fenderBounces++;
      if (this.mode === 'local') this.player.speed *= pBow ? 0.55 : 0.8;
      this.game.hud.toast('FENDER BOUNCE', pBow && !rBow ? 'Rival bare hull took it - keep the orange bow forward' : rBow && !pBow ? 'Your bare hull took it - dodge bow-first' : 'No damage - keep the orange bow forward');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.35 }); } catch { /* optional */ }
    } else {
      this.hullHits++;
      this.game.hud.toast('HULL HIT!', 'Bare bow - turn fender-first');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    }
    if (this.rivalHp <= 0) this.finish(true, 'Rival hull broken');
    else if (this.playerHp <= 0) this.finish(false, 'Your hull gave out - ram fender-first');
  }

  private poll() {
    // Pushes are paid in contact() only for fender-first hits; poll only beaches.
    const pd = Math.hypot(this.player.x - CX, this.player.z - CZ);
    if (pd > WALL_R && this.beachGrace <= 0) this.beachPlayer();
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }
    if (this.state !== 'active') {
      this.player.x = CX - 10 + Math.sin(this.game.time * 0.4) * 0.8;
      this.player.z = CZ + Math.cos(this.game.time * 0.3) * 0.5;
      this.rival.x = CX + 10 + Math.cos(this.game.time * 0.35) * 0.8;
      this.rival.z = CZ + Math.sin(this.game.time * 0.3) * 0.5;
      this.rival.h = -Math.PI / 2; this.player.h = Math.PI / 2;
      this.syncBoat(this.playerBoat, this.player, this.game.time);
      this.syncBoat(this.rivalBoat, this.rival, this.game.time);
      if (this.playerBoat) this.playerBoat.visible = true;
      this.shallowRing?.setColor(0x3cdc5a);
      this.setHud(this.hoursOpen()
        ? (this.game.dead ? '' : `FENDER DUEL - push the rival into the shallows, ${PAY.gig} dollars`)
        : `FENDER DUEL ${OPEN_H}:00-${CLOSE_H}:00`);
      const nearStart = p && Math.hypot(p.x - CX, p.z - CZ) < 14;
      const inter = (this.game as any).interact;
      for (const w of this.watchers) w.update(d);
      if (inter && nearStart && !this.game.dead) {
        inter.offer({
          id: 'boat-fender-duel-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 14, priority: 8, vehicleOk: true,
          label: this.hoursOpen() ? `Start a fender duel - shallows pay ${PAY.gig} dollars` : `Fender duels ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (this.game.dead) { this.finish(false, 'You went down'); return; }
    this.timeLeft -= d; this.elapsed += d;
    if (this.beachGrace > 0) this.beachGrace -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    if (this.hitT > 0) this.hitT -= d;
    this.stepPlayer(d);
    this.stepRival(d);
    this.contact();
    if (this.state !== 'active') return;
    this.pollT -= d;
    if (this.pollT <= 0) { this.pollT = 1; if (this.state === 'active') this.poll(); }
    if (this.state !== 'active') return;
    if ((this.rival.x - SHALLOW_X) ** 2 + (this.rival.z - SHALLOW_Z) ** 2 < SHALLOW_R * SHALLOW_R) {
      this.finish(true, ''); return;
    }
    this.syncBoat(this.playerBoat, this.player, this.elapsed);
    this.syncBoat(this.rivalBoat, this.rival, this.elapsed);
    this.shallowRing?.setColor(0xffd23f);
    this.blip.x = this.rival.x; this.blip.z = this.rival.z;
    this.game.frameBlips.push(this.blip);
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`FENDER DUEL ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - YOU ${Math.max(0, Math.round(this.playerHp))} RIVAL ${Math.max(0, Math.round(this.rivalHp))} - fender-first, dodge bow-first`);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.rocks?.dispose();
    this.shallowRing?.remove();
    this.shallowDisc?.remove();
    this.hud?.remove();
    delete (this.game as any).boatFenderDuel;
  }
}
