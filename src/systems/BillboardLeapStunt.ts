import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

/** Billboard run: 4 boards on the north pavement of the street z = -164, there and back = 7 passes. A board counts when
 *  the car goes by on the street (15 m) faster than AIR_SPEED: no button. (They used to stand inside the multi-storey car
 *  park and wanted a hold of 1 s within 6 m at over 10 m/s, which nobody can do.) A rival drives the same street; being
 *  overtaken costs 10 s. 4 minutes, the finish pays PAY.score. */

const CX = 205;
const START_X = 284;
const START_Z = -148;
const BOARDS: readonly (readonly [number, number])[] = [[268, -175], [232, -175], [150, -175], [106, -175]];
const RUN = [0, 1, 2, 3, 2, 1, 0]; // there and back
const LANE_Z = -164;
const NEAR = 300;
const DURATION = 240;
const START_R = 7;
const WORK_R = 15;
const AIR_SPEED = 12;
const COST = 10;
const ADS: readonly (readonly [string, number])[] = [
  ['TIDE COLA - ICE COLD, BAY BOLD', 0x00c2a8],
  ['VOLT BURGER - 2 FOR 1 ALL NIGHT', 0xffb300],
  ['NEON NIGHTS CLUB - FRIDAY DJ', 0xff2ea6],
  ['HAVOC BAY - YOUR AD HERE', 0xffd23f],
];

const _rot = { x: 0, y: 0, z: 0, w: 1 };
const _pos = { x: 0, y: 0, z: 0 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class BillboardLeapStunt implements System {
  static anchor = { x: START_X, z: START_Z, r: 130 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private rampRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private faceMats: THREE.MeshBasicMaterial[] = [];
  private faces: THREE.Mesh[] = [];
  private rival: any = null;
  private rivalIdx = -1; // boards the rival has passed (-1 = at ramp)
  private rivalPause = 0;
  private rivalPenalized = -1; // highest rivalIdx already penalised
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private cooldown = 0;
  private best = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).billboardLeapStunt = this;
    this.group.name = 'billboard-leap-stunt';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildRamp();
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
    this.rampRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 4, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.load();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'billboard-leap', name: 'BOARDS', glyph: 'B', bg: '#8a4d00',
        rows: () => [
          { t: 'Billboard Leap Stunt', s: this.state === 'active' ? `Live - board ${this.idx + 1}/4, ${Math.ceil(this.timeLeft)}s left` : (this.hoursOpen() ? `Open 09:00-19:00 - finish pays ${PAY.score} dollars` : 'Closed 09:00-19:00'), c: '#ffd23f' },
          { t: 'Jump the boards', s: `4 boards, there and back, ${PAY.petty} dollars each, under 25 s pays double`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Leap over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      board: this.idx,
      boards: BOARDS.length,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      rivalIdx: this.rivalIdx,
      hoursOpen: this.hoursOpen(),
      best: this.best,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 19;
  }

  private groundY(x: number, z: number) {
    try { return this.game.city.heightAt(x, z); } catch { return 0; }
  }

  private buildKit() {
    // One merged mesh for all 4 poles, frames and trims (vertex colours).
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of BOARDS) {
      const gy = this.groundY(x, z);
      parts.push(tint(new THREE.CylinderGeometry(0.34, 0.46, 10.2, 10).toNonIndexed().translate(x, gy + 4.9, z), 0x39434e));
      parts.push(tint(new THREE.CylinderGeometry(1.1, 1.3, 0.4, 12).toNonIndexed().translate(x, gy + 0.2, z), 0x2b3a4a));
      parts.push(tint(new THREE.BoxGeometry(10.7, 4.6, 0.55).toNonIndexed().translate(x, gy + 7.6, z), 0x14181e));
      parts.push(tint(new THREE.BoxGeometry(10.9, 0.22, 0.7).toNonIndexed().translate(x, gy + 10.15, z), 0xd8a832));
      parts.push(tint(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6).toNonIndexed().rotateZ(Math.PI / 4).translate(x + 1.1, gy + 5.4, z + 1.1), 0x39434e));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // One face plane per board (own materials: they change colour on a clear).
    for (let i = 0; i < BOARDS.length; i++) {
      const [x, z] = BOARDS[i];
      const mat = mats.uniqueBasic({ color: ADS[i % ADS.length][1], toneMapped: false });
      this.faceMats.push(mat);
      const geo = new THREE.PlaneGeometry(10, 4);
      this.geos.push(geo);
      const face = new THREE.Mesh(geo, mat);
      face.position.set(x, this.groundY(x, z) + 7.6, z + 0.34);
      face.castShadow = false;
      face.userData.noBatch = true;
      this.group.add(face);
      this.faces.push(face);
    }
  }

  private buildRamp() {
    // One merged ramp mesh: sloped deck + two side rails + support legs.
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(4.4, 0.35, 9).toNonIndexed();
    deck.rotateX(-0.22); // lip up towards +z
    deck.translate(START_X, 1.0, START_Z + 1.5);
    parts.push(tint(deck, 0xc25a2e));
    for (const sx of [-2.1, 2.1]) {
      const rail = new THREE.BoxGeometry(0.3, 0.8, 9).toNonIndexed();
      rail.rotateX(-0.22);
      rail.translate(START_X + sx, 1.45, START_Z + 1.5);
      parts.push(tint(rail, 0xd8a832));
    }
    for (const [lx, lz, ly] of [[-1.9, START_Z - 2.5, 0.9], [1.9, START_Z - 2.5, 0.9], [-1.9, START_Z + 4.5, 0.45], [1.9, START_Z + 4.5, 0.45]] as const) {
      parts.push(tint(new THREE.BoxGeometry(0.4, ly * 2, 0.4).toNonIndexed().translate(START_X + lx, ly, lz), 0x39434e));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.7, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'billboard-leap-ramp';
    this.group.add(mesh);
  }

  private load() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-billboard-leap') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-billboard-leap', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('BOARDS CLOSED', 'Billboard leaps run 09:00-19:00'); return; }
    if (!this.game.player?.vehicle || this.game.dead) return;
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.elapsed = 0;
    this.rivalIdx = -1; this.rivalPause = 0; this.rivalPenalized = -1;
    for (const m of this.faceMats) m.color.setHex(0x1a3a6a);
    this.markBoard();
    this.spawnRival();
    try {
      this.game.bus.emit('crime', { kind: 'billboard-leap', heat: 15, position: this.game.player.position.clone() });
      this.game.wanted.addHeat(15);
    } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'billboard-leap-stunt', text: 'Race past the 4 boards on the street, there and back' });
    this.game.hud.toast('BILLBOARD LEAP', `Go past each board faster than ${Math.round(AIR_SPEED * 3.6)} km/h - there and back`);
    this.sound('bong_001.ogg');
  }

  private markBoard() {
    const b = BOARDS[RUN[this.idx]];
    if (!b) return;
    this.ring.set(b[0], 0.06, LANE_Z, 4);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.blip.x = b[0]; this.blip.z = LANE_Z;
  }

  private spawnRival() {
    if (this.rival) return;
    try {
      this.rival = this.game.spawnVehicle('sedan', new THREE.Vector3(START_X, 0.9, START_Z - 6), 0, 0xd8121f);
      this.rival.input.handbrake = true;
    } catch { this.rival = null; }
  }

  private clearBoard() {
    if (this.state !== 'active' || this.idx >= RUN.length) return;
    const i = this.idx;
    const quick = this.elapsed < 25;
    const pay = quick ? PAY.petty * 2 : PAY.petty;
    const mat = this.faceMats[RUN[i]];
    if (mat) mat.color.setHex(0x3cdc5a);
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'billboard leap clear' });
    this.game.hud.toast(`BOARD ${this.idx}/${RUN.length} PASSED`, `+${pay} dollars${quick ? ' (under 25 s - double)' : ''} - story landed`);
    this.sound('success_001.ogg');
    if (this.idx >= RUN.length) this.finish(true);
    else this.markBoard();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.best = Math.max(this.best, 4); this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'billboard leap complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'billboard-leap-stunt' });
      this.game.hud.toast('ALL BOARDS PASSED', `Finish bonus +${PAY.score} dollars`);
      this.sound('success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'billboard-leap-stunt' });
      this.game.hud.toast('LEAP FAILED', why || 'Out of time - the stories stay on the boards');
      this.sound('error_001.ogg');
    }
    this.ring.setVisible(false);
    this.dropRival();
    this.cooldown = 20;
    this.setHud('');
  }

  private dropRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed) return;
    // Rival path: ramp -> each board -> landing pad, pausing at each board.
    const targets: readonly (readonly [number, number])[] = [[START_X, START_Z - 6], ...RUN.map((k) => [BOARDS[k][0], LANE_Z - 3] as const), [START_X, LANE_Z - 3]];
    const want = Math.min(this.rivalIdx + 1, targets.length - 1);
    const t = targets[want];
    if (!t) return;
    const dx = t[0] - r.position.x, dz = t[1] - r.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 2.2) {
      this.rivalPause -= dt;
      if (this.rivalPause <= 0) {
        this.rivalPause = 1.4;
        this.rivalIdx = Math.min(this.rivalIdx + 1, targets.length - 2);
        if (this.rivalIdx > this.idx && this.rivalIdx > this.rivalPenalized) {
          this.rivalPenalized = this.rivalIdx;
          this.timeLeft = Math.max(0, this.timeLeft - COST);
          this.game.hud.toast('OVERTAKEN BY THE RIVAL', `-${COST} seconds - catch board ${this.rivalIdx + 1}`);
          this.sound('error_001.ogg');
        }
      }
      return;
    }
    const speed = 9;
    _pos.x = r.position.x + (dx / dist) * speed * dt;
    _pos.y = 0.9;
    _pos.z = r.position.z + (dz / dist) * speed * dt;
    try {
      r.body.setTranslation(_pos, true);
      r.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      r.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      _rot.y = Math.atan2(dx, dz);
      r.body.setRotation({ x: 0, y: Math.sin(_rot.y / 2), z: 0, w: Math.cos(_rot.y / 2) }, true);
    } catch { /* physics busy */ }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p) return;
    if (this.game.dead) { if (this.state === 'active') this.finish(false, 'Leap over'); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - START_X, cam.z - START_Z) > NEAR;
    if (camFar) {
      if (this.state === 'active') { /* keep timer/blip alive for phones cutting back */ }
      else { this.group.visible = false; this.setHud(''); this.rampRing.setVisible(false); }
      if (this.state !== 'active') return;
    }
    this.group.visible = true;
    const pv: any = this.game.player.vehicle ?? null;
    const inter = (this.game as any).interact;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.elapsed += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the stories stay on the boards'); return; }
      const b = BOARDS[RUN[this.idx]];
      if (!b) { this.finish(true); return; }
      this.updateRival(dt);
      if (!camFar) {
        this.game.frameBlips.push(this.blip);
        this.rampRing.setVisible(false);
        this.setHud(`BOARD ${this.idx + 1}/${RUN.length} - ${Math.ceil(this.timeLeft)}s - go past it over ${Math.round(AIR_SPEED * 3.6)} km/h${pv ? '' : ' - get in a car'}`);
        if (pv && Math.hypot(p.x - b[0], p.z - b[1]) < WORK_R && Math.abs(pv.speed) > AIR_SPEED) this.clearBoard();
      }
      return;
    }

    // Idle: show the ramp, offer the start (vehicle only, hours-gated).
    this.rampRing.setVisible(true);
    this.rampRing.set(START_X, 0.06, START_Z, 4);
    this.rampRing.setColor(this.hoursOpen() ? 0xffd23f : 0x888888);
    if (!this.hoursOpen()) {
      this.setHud('BILLBOARD LEAP 09:00-19:00 - finish pays 900 dollars');
      if (inter && pv && Math.hypot(p.x - START_X, p.z - START_Z) < START_R) {
        inter.offer({ id: 'billboard-leap-closed', x: START_X, y: 1, z: START_Z, r: START_R, priority: 3, vehicleOk: true, label: 'Billboard leaps 09:00-19:00', act: () => this.game.hud.toast('BOARDS CLOSED', 'Billboard leaps run 09:00-19:00') });
      }
      return;
    }
    if (this.cooldown > 0) {
      this.setHud(`BILLBOARD LEAP - ramp resetting (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.blip.x = START_X; this.blip.z = START_Z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`BILLBOARD LEAP - 4 boards, there and back, ${PAY.petty} dollars each, under 25 s double - finish ${PAY.score} dollars`);
    if (inter && pv && Math.hypot(p.x - START_X, p.z - START_Z) < START_R) {
      inter.offer({
        id: 'billboard-leap-start', x: START_X, y: 1, z: START_Z, r: START_R, priority: 6, vehicleOk: true,
        label: `Start billboard leap - finish ${PAY.score} dollars`, act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.dropRival();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.faceMats) m.dispose();
    this.ring.remove();
    this.rampRing.remove();
    this.hud?.remove();
    delete (this.game as any).billboardLeapStunt;
  }
}
